//! Integrate issued source certificates into the normal certificate register while
//! retaining the original frozen document and verification record unchanged.
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::Value;
use sha2::{Digest, Sha256};
use serde::Deserialize;
use tauri::State;
use crate::db::Database;

pub(crate) fn migrate(conn: &Connection) -> Result<(), Box<dyn std::error::Error>> {
    let tx=conn.unchecked_transaction()?;
    tx.execute_batch("CREATE TABLE IF NOT EXISTS certificate_import_sources (
        certificate_id TEXT PRIMARY KEY REFERENCES certificates(id) ON DELETE RESTRICT,
        source TEXT NOT NULL, source_owner TEXT NOT NULL, source_id TEXT NOT NULL,
        UNIQUE(source,source_owner,source_id)
    );")?;
    let rows = {
        let mut s=tx.prepare("SELECT source,source_owner,source_id,artwork_id,payload_json,payload_sha256,imported_at FROM imported_business_history WHERE kind='certificate' ORDER BY source,source_owner,source_id")?;
        let result=s.query_map([],|r|Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?,r.get::<_,String>(2)?,
            r.get::<_,Option<String>>(3)?,r.get::<_,String>(4)?,r.get::<_,String>(5)?,r.get::<_,String>(6)?)))?
            .collect::<Result<Vec<_>,_>>()?;
        result
    };
    for (source,owner,source_id,artwork,raw,checksum,imported_at) in rows {
        if source!="gestionale-opere" || owner!="1" || source_id.is_empty() || !source_id.bytes().all(|b|b.is_ascii_digit()) {
            return Err("Provenienza certificato importato non supportata".into());
        }
        if format!("{:x}",Sha256::digest(raw.as_bytes()))!=checksum { return Err("Impronta del certificato importato non valida".into()); }
        let v:Value=serde_json::from_str(&raw)?;
        let cert=v.get("certificate").and_then(Value::as_object).ok_or("Certificato importato incompleto")?;
        let snapshot=cert.get("snapshot_json").and_then(Value::as_object).ok_or("Dati originali certificato mancanti")?;
        let serial=cert.get("numero_certificato").and_then(Value::as_str).filter(|v|!v.is_empty()).ok_or("Numero certificato mancante")?;
        let artist=snapshot.get("artist").and_then(Value::as_str).filter(|v|!v.trim().is_empty()).ok_or("Artista del certificato mancante")?;
        let issued=cert.get("data_emissione").and_then(Value::as_str).map(|v|v.get(..10).unwrap_or(""))
            .filter(|v|crate::commands::canonical_date(v)).ok_or("Data certificato non valida")?;
        let language=cert.get("lingua").and_then(Value::as_str).filter(|v|matches!(*v,"it"|"en"|"bilingual")).ok_or("Lingua certificato non valida")?;
        let artwork=artwork.ok_or("Opera collegata al certificato non disponibile")?;
        let existing:Option<(String,String)>=tx.query_row("SELECT c.serial,c.artwork_id FROM certificate_import_sources l JOIN certificates c ON c.id=l.certificate_id WHERE l.source=?1 AND l.source_owner=?2 AND l.source_id=?3",params![source,owner,source_id],|r|Ok((r.get(0)?,r.get(1)?))).optional()?;
        if let Some((existing_serial,existing_artwork))=existing {
            if existing_serial!=serial||existing_artwork!=artwork{return Err("Certificato già integrato con dati incompatibili".into());}
            continue;
        }
        let exists:bool=tx.query_row("SELECT EXISTS(SELECT 1 FROM certificates WHERE serial=?1)",[serial],|r|r.get(0))?;
        if exists {return Err("Numero certificato già presente: riconciliazione necessaria".into());}
        let identity=format!("{}\0{}\0{}",source,owner,source_id);
        let id=format!("imported-{:x}",Sha256::digest(identity.as_bytes()));
        let original_snapshot=serde_json::to_string(snapshot)?;
        let place=cert.get("luogo_emissione").and_then(Value::as_str);
        tx.execute("INSERT INTO certificates(id,artwork_id,serial,issued_at,artist_name,collector_name,notes,snapshot_json,created_at,language,issued_place,declarant_name)
            VALUES(?1,?2,?3,?4,?5,NULL,NULL,?6,?7,?8,?9,?5)",params![id,artwork,serial,issued,artist,original_snapshot,imported_at,language,place])?;
        tx.execute("INSERT INTO certificate_import_sources(certificate_id,source,source_owner,source_id) VALUES(?1,?2,?3,?4)",params![id,source,owner,source_id])?;
    }
    let missing:Option<i64>=tx.query_row("SELECT 1 FROM certificate_import_sources l LEFT JOIN certificates c ON c.id=l.certificate_id WHERE c.id IS NULL LIMIT 1",[],|r|r.get(0)).optional()?;
    if missing.is_some(){return Err("Collegamento certificato non valido".into());}
    tx.execute_batch("PRAGMA user_version=26;")?;
    tx.commit()?;
    Ok(())
}

#[derive(Debug,Deserialize)]
pub struct CertificateCorrection {
    serial:String, issued_at:String, artist_name:String, collector_name:Option<String>, notes:Option<String>,
    language:String, issued_place:Option<String>, fields:std::collections::HashMap<String,String>,
}
fn update_imported_certificate_core(conn:&mut Connection,certificate_id:String,input:CertificateCorrection)->Result<(),String>{
    let serial=crate::commands::clean(Some(input.serial),200)?.ok_or("Numero obbligatorio")?;
    let artist=crate::commands::clean(Some(input.artist_name),240)?.ok_or("Artista obbligatorio")?;
    if !crate::commands::canonical_date(&input.issued_at){return Err("Data non valida".into());}
    if !matches!(input.language.as_str(),"it"|"en"|"bilingual"){return Err("Lingua non valida".into());}
    let collector=crate::commands::clean(input.collector_name,240)?;
    let notes=crate::commands::clean(input.notes,10000)?;let place=crate::commands::clean(input.issued_place,240)?;
    let tx=conn.transaction().map_err(crate::util::friendly)?;
    let snapshot:String=tx.query_row("SELECT COALESCE(x.snapshot_json,c.snapshot_json) FROM certificates c JOIN certificate_import_sources s ON s.certificate_id=c.id LEFT JOIN certificate_local_corrections x ON x.certificate_id=c.id WHERE c.id=?1",[&certificate_id],|r|r.get(0)).map_err(|_|"Certificato importato non trovato".to_string())?;
    let mut snapshot:Value=serde_json::from_str(&snapshot).map_err(crate::util::friendly)?;
    let fields=snapshot.as_object_mut().ok_or("Dati certificato non leggibili")?;
    const ALLOWED:&[&str]=&["title","year","technique","materials","support","dimensions","artworkType","signaturePosition","declarationIt","declarationEn"];
    for (key,value) in input.fields {
        if !ALLOWED.contains(&key.as_str()){return Err("Campo certificato non modificabile".into());}
        let value=crate::commands::clean(Some(value),if key.starts_with("declaration"){10000}else{1000})?;
        fields.insert(key,serde_json::json!(value));
    }
    let corrected=serde_json::to_string(&snapshot).map_err(crate::util::friendly)?;
    let duplicate:bool=tx.query_row("SELECT EXISTS(SELECT 1 FROM certificates c LEFT JOIN certificate_local_corrections x ON x.certificate_id=c.id WHERE c.id<>?1 AND (c.serial=?2 COLLATE NOCASE OR x.serial=?2 COLLATE NOCASE))",params![certificate_id,serial],|r|r.get(0)).map_err(crate::util::friendly)?;
    if duplicate{return Err("Numero certificato già presente".into());}
    tx.execute("INSERT INTO certificate_local_corrections(certificate_id,serial,issued_at,artist_name,collector_name,notes,language,issued_place,snapshot_json) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9) ON CONFLICT(certificate_id) DO UPDATE SET serial=excluded.serial,issued_at=excluded.issued_at,artist_name=excluded.artist_name,collector_name=excluded.collector_name,notes=excluded.notes,language=excluded.language,issued_place=excluded.issued_place,snapshot_json=excluded.snapshot_json",params![certificate_id,serial,input.issued_at,artist,collector,notes,input.language,place,corrected]).map_err(crate::util::friendly)?;
    tx.commit().map_err(crate::util::friendly)
}
#[tauri::command]
pub fn update_imported_certificate(db:State<'_,Database>,certificate_id:String,input:CertificateCorrection)->Result<(),String>{
    let mut conn=db.conn.lock().map_err(crate::util::friendly)?;
    update_imported_certificate_core(&mut conn,certificate_id,input)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn source(db:&crate::db::Database, valid_hash:bool) {
        let c=db.conn.lock().unwrap();
        c.execute_batch("DROP TABLE certificate_import_sources; PRAGMA user_version=25;
            INSERT INTO artworks(id,code,title,created_at,updated_at) VALUES('a','A-1','Opera','t','t');").unwrap();
        let raw=r#"{"certificate":{"numero_certificato":"COA-1-V1","data_emissione":"2026-11-01","lingua":"it","stato":"emesso","verifica_pubblica_attiva":true,"snapshot_json":{"artist":"Artista","title":"Opera originale","verificationToken":"abc"}}}"#;
        let hash=if valid_hash {format!("{:x}",Sha256::digest(raw.as_bytes()))}else{"invalid".to_string()};
        c.execute("INSERT INTO imported_business_history(source,source_owner,kind,source_id,artwork_id,payload_json,payload_sha256,original_pdf,original_pdf_sha256,imported_at) VALUES('gestionale-opere','1','certificate','1','a',?1,?2,'media/example.pdf','hash','t')",params![raw,hash]).unwrap();
    }
    #[test] fn imported_certificates_become_native_records_without_changing_the_original() {
        let dir=tempfile::tempdir().unwrap();let db=crate::db::open(dir.path().into()).unwrap();source(&db,true);drop(db);
        let db=crate::db::open(dir.path().into()).unwrap();let c=db.conn.lock().unwrap();
        let (serial,snapshot):(String,String)=c.query_row("SELECT serial,snapshot_json FROM certificates",[],|r|Ok((r.get(0)?,r.get(1)?))).unwrap();
        assert_eq!(serial,"COA-1-V1");assert_eq!(serde_json::from_str::<Value>(&snapshot).unwrap()["title"],"Opera originale");
        assert_eq!(c.query_row("SELECT count(*) FROM certificate_import_sources",[],|r|r.get::<_,i64>(0)).unwrap(),1);
        assert!(c.execute("DELETE FROM certificates WHERE serial=?1",[serial]).is_err());
        assert_eq!(c.query_row("PRAGMA user_version",[],|r|r.get::<_,i64>(0)).unwrap(),crate::db::SCHEMA_VERSION);
    }
    #[test] fn corrupt_source_rolls_back_the_entire_migration() {
        let dir=tempfile::tempdir().unwrap();let db=crate::db::open(dir.path().into()).unwrap();source(&db,false);drop(db);
        assert!(crate::db::open(dir.path().into()).is_err());
        let c=Connection::open(dir.path().join("repertica.sqlite")).unwrap();
        assert_eq!(c.query_row("PRAGMA user_version",[],|r|r.get::<_,i64>(0)).unwrap(),25);
        assert_eq!(c.query_row("SELECT count(*) FROM certificates",[],|r|r.get::<_,i64>(0)).unwrap(),0);
        assert_eq!(c.query_row("SELECT count(*) FROM sqlite_schema WHERE name='certificate_import_sources'",[],|r|r.get::<_,i64>(0)).unwrap(),0);
    }
    #[test] fn local_correction_preserves_signed_original_and_is_atomic() {
        let dir=tempfile::tempdir().unwrap();let db=crate::db::open(dir.path().into()).unwrap();source(&db,true);drop(db);
        let db=crate::db::open(dir.path().into()).unwrap();let mut c=db.conn.lock().unwrap();
        let (id,original):(String,String)=c.query_row("SELECT id,snapshot_json FROM certificates",[],|r|Ok((r.get(0)?,r.get(1)?))).unwrap();
        let input=|key:&str|CertificateCorrection {serial:"COA-corretta".into(),issued_at:"2026-11-02".into(),artist_name:"Artista".into(),collector_name:None,notes:Some("Nota".into()),language:"it".into(),issued_place:None,fields:std::collections::HashMap::from([(key.into(),"Nuova tecnica".into())])};
        assert!(update_imported_certificate_core(&mut c,id.clone(),input("contentHash")).is_err());
        assert_eq!(c.query_row("SELECT serial FROM certificates WHERE id=?1",[&id],|r|r.get::<_,String>(0)).unwrap(),"COA-1-V1");
        update_imported_certificate_core(&mut c,id.clone(),input("technique")).unwrap();
        let (saved,edited):(String,String)=c.query_row("SELECT c.snapshot_json,x.snapshot_json FROM certificates c JOIN certificate_local_corrections x ON x.certificate_id=c.id WHERE c.id=?1",[&id],|r|Ok((r.get(0)?,r.get(1)?))).unwrap();
        assert_eq!(saved,original);assert_eq!(serde_json::from_str::<Value>(&edited).unwrap()["technique"],"Nuova tecnica");
        assert_eq!(c.query_row("SELECT count(*) FROM imported_business_history WHERE kind='certificate'",[],|r|r.get::<_,i64>(0)).unwrap(),1);
    }
}
