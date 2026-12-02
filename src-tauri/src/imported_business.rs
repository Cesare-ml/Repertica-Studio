//! Read-only historical records from the artist's own Gestionale archive.
use crate::db::Database;
use serde::Serialize;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{fs, path::Path};
use tauri::State;

#[derive(Serialize)]
pub struct ImportedBusinessRecord {
    kind: String, source_id: String, artwork_title: Option<String>, collector_name: Option<String>,
    imported_at: String, data: Value, original_pdf_available: bool, public_verification: bool,
}

fn load(db: &Database, kind: &str) -> Result<Vec<ImportedBusinessRecord>, String> {
    if !matches!(kind, "sale" | "certificate") { return Err("Tipo storico non valido".into()); }
    let conn=db.conn.lock().map_err(crate::util::friendly)?;
    let mut s=conn.prepare("SELECT h.kind,h.source_id,a.title,c.name,h.imported_at,h.payload_json,h.original_pdf
        FROM imported_business_history h LEFT JOIN artworks a ON a.id=h.artwork_id LEFT JOIN collectors c ON c.id=h.collector_id
        WHERE h.kind=?1 ORDER BY h.source_id DESC").map_err(crate::util::friendly)?;
    let mut rows=s.query([kind]).map_err(crate::util::friendly)?;
    let mut items=Vec::new();
    while let Some(r)=rows.next().map_err(crate::util::friendly)? {
        let raw:String=r.get(5).map_err(crate::util::friendly)?;
        let mut data:Value=serde_json::from_str(&raw).map_err(|_| "Storico importato non leggibile".to_string())?;
        let cert=data.get("certificate");
        let public_verification=cert.and_then(|c|c.get("verifica_pubblica_attiva")).and_then(Value::as_bool)==Some(true)
            && cert.and_then(|c|c.get("verification_token")).and_then(Value::as_str).is_some();
        if let Some(obj)=data.get_mut("certificate").and_then(Value::as_object_mut) {
            obj.remove("verification_token"); obj.remove("snapshot_json"); obj.remove("pdf_path"); obj.remove("firma_file_path");
        }
        items.push(ImportedBusinessRecord { kind:r.get(0).map_err(crate::util::friendly)?,source_id:r.get(1).map_err(crate::util::friendly)?,
            artwork_title:r.get(2).map_err(crate::util::friendly)?,collector_name:r.get(3).map_err(crate::util::friendly)?,
            imported_at:r.get(4).map_err(crate::util::friendly)?,data,original_pdf_available:r.get::<_,Option<String>>(6).map_err(crate::util::friendly)?.is_some(),public_verification });
    }
    Ok(items)
}

#[tauri::command]
pub fn imported_business_history(db: State<'_, Database>, kind: String) -> Result<Vec<ImportedBusinessRecord>,String> { load(&db,&kind) }

fn certificate_url(data: &Value) -> Option<String> {
    let c=data.get("certificate")?;
    if c.get("verifica_pubblica_attiva")?.as_bool()? != true { return None; }
    let token=c.get("verification_token")?.as_str()?;
    if token.is_empty() || token.len()>192 || !token.bytes().all(|x|x.is_ascii_alphanumeric() || x==b'-' || x==b'_') { return None; }
    if let Some(url)=c.get("snapshot_json").and_then(|s|s.get("verificationUrl")).and_then(Value::as_str) {
        if let Ok(u)=tauri::Url::parse(url) {
            if u.scheme()=="https" && matches!(u.host_str(), Some("www.mirkolancerotto.it" | "mirkolancerotto.it"))
                && u.port().is_none() && u.username().is_empty() && u.password().is_none()
                && u.query().is_none() && u.fragment().is_none() && u.path_segments().and_then(|mut x|x.next_back())==Some(token) {
                return Some(u.into());
            }
        }
    }
    let route=if c.get("lingua").and_then(Value::as_str)==Some("en") { "en/certificates" } else { "it/certificati" };
    Some(format!("https://www.mirkolancerotto.it/{route}/{token}"))
}

#[tauri::command]
pub fn open_imported_certificate(db:State<'_,Database>, source_id:String, public:bool)->Result<(),String> {
    if source_id.is_empty() || !source_id.bytes().all(|b|b.is_ascii_digit()) || source_id.len()>20 { return Err("Certificato non valido".into()); }
    let (raw,pdf,sha):(String,Option<String>,Option<String>)={
        let c=db.conn.lock().map_err(crate::util::friendly)?;
        c.query_row("SELECT payload_json,original_pdf,original_pdf_sha256 FROM imported_business_history
            WHERE source='gestionale-opere' AND source_owner='1' AND kind='certificate' AND source_id=?1",
            [&source_id],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?))).map_err(crate::util::friendly)?
    };
    if public {
        let data:Value=serde_json::from_str(&raw).map_err(crate::util::friendly)?;
        let url=certificate_url(&data).ok_or("Verifica pubblica non disponibile")?;
        return crate::auction_online::open_browser(&url);
    }
    let rel=pdf.ok_or("PDF originale non disponibile")?;
    let filename=rel.strip_prefix("media/certificate-").and_then(|v|v.strip_suffix(".pdf")).ok_or("Percorso PDF non valido")?;
    if filename.len()!=64 || !filename.bytes().all(|b|b.is_ascii_hexdigit() && !b.is_ascii_uppercase()) || sha.as_deref()!=Some(filename) { return Err("Percorso PDF non valido".into()); }
    let media=db.directory.join("media");
    let media_meta=fs::symlink_metadata(&media).map_err(crate::util::friendly)?;
    if !media_meta.is_dir() || media_meta.file_type().is_symlink() { return Err("Cartella documenti non valida".into()); }
    let path=db.directory.join(Path::new(&rel));
    let meta=fs::symlink_metadata(&path).map_err(crate::util::friendly)?;
    if !meta.is_file() || meta.file_type().is_symlink() { return Err("PDF originale non disponibile".into()); }
    let data=fs::read(&path).map_err(crate::util::friendly)?;
    if !data.starts_with(b"%PDF-") || format!("{:x}",Sha256::digest(&data))!=filename { return Err("Il PDF originale non supera la verifica di integrità".into()); }
    crate::auction_online::open_browser(&crate::util::display_path(&path))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test] fn public_link_is_only_for_the_artist_and_keeps_the_existing_address() {
        let data=serde_json::json!({"certificate":{"verifica_pubblica_attiva":true,"verification_token":"abc_123","lingua":"it","snapshot_json":{"verificationUrl":"https://www.mirkolancerotto.it/it/certificati/abc_123"}}});
        assert_eq!(certificate_url(&data).unwrap(),"https://www.mirkolancerotto.it/it/certificati/abc_123");
        let forged=serde_json::json!({"certificate":{"verifica_pubblica_attiva":true,"verification_token":"abc_123","snapshot_json":{"verificationUrl":"https://evil.example/abc_123"}}});
        assert_eq!(certificate_url(&forged).unwrap(),"https://www.mirkolancerotto.it/it/certificati/abc_123");
        assert!(certificate_url(&serde_json::json!({"certificate":{"verifica_pubblica_attiva":false,"verification_token":"abc"}})).is_none());
    }
}
