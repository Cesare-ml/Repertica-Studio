//! Immutable local publication queue for the explicitly enabled personal-site pilot.
use crate::{auction_online::{self,AuctionSession},db::Database};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD,Engine as _};
use chrono::{SecondsFormat,Utc};
use ring::rand::{SecureRandom,SystemRandom};
use rusqlite::{params,Connection,OptionalExtension};
use serde::Serialize;
use serde_json::{json,Value};
use sha2::{Digest,Sha256};
use std::collections::BTreeMap;
use tauri::State;

#[derive(Clone,Serialize)]
#[serde(rename_all="camelCase")]
pub struct SiteCertificate { certificate_id:String,tenant_id:String,verification_url:String,verification_code:String,
    content_hash:String,state:String,created_at:String,published_at:Option<String> }
fn id_ok(v:&str)->bool{!v.is_empty()&&v.len()<=100&&v.bytes().all(|b|b.is_ascii_alphanumeric()||b==b'_'||b==b'-')}
fn read(conn:&Connection,id:&str)->Result<Option<SiteCertificate>,String>{
    conn.query_row("SELECT certificate_id,tenant_id,verification_url,verification_code,content_hash,state,created_at,published_at
        FROM site_certificate_publications WHERE certificate_id=?1",[id],|r|Ok(SiteCertificate{certificate_id:r.get(0)?,tenant_id:r.get(1)?,
        verification_url:r.get(2)?,verification_code:r.get(3)?,content_hash:r.get(4)?,state:r.get(5)?,created_at:r.get(6)?,published_at:r.get(7)?}))
        .optional().map_err(crate::util::friendly)
}
fn random_bytes(n:usize)->Result<Vec<u8>,String>{let mut b=vec![0u8;n];SystemRandom::new().fill(&mut b).map_err(|_|"certificate_unavailable".to_string())?;Ok(b)}
fn string_or_null(value:Option<&Value>)->Value { value.and_then(Value::as_str).filter(|v|!v.trim().is_empty()).map(|v|json!(v)).unwrap_or(Value::Null) }

/// Called within the issue transaction, so a certificate and its pending publication are committed together.
pub(crate) fn prepare(conn:&Connection,certificate_id:&str,tenant_id:&str)->Result<SiteCertificate,String>{
    if !id_ok(certificate_id)||!id_ok(tenant_id){return Err("invalid_certificate".into());}
    if conn.query_row("SELECT EXISTS(SELECT 1 FROM certificate_import_sources WHERE certificate_id=?1)",[certificate_id],|r|r.get::<_,bool>(0)).map_err(crate::util::friendly)? {
        return Err("certificate_already_imported".into());
    }
    if let Some(existing)=read(conn,certificate_id)? {
        return if existing.tenant_id==tenant_id {Ok(existing)} else {Err("tenant_changed".into())};
    }
    let (serial,issued_at,language,raw):(String,String,String,String)=conn.query_row(
        "SELECT serial,issued_at,language,snapshot_json FROM certificates WHERE id=?1",[certificate_id],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?)))
        .optional().map_err(crate::util::friendly)?.ok_or("certificate_not_found")?;
    let art:Value=serde_json::from_str(&raw).map_err(|_|"invalid_certificate".to_string())?;
    let title=art.get("title").and_then(Value::as_str).filter(|x|!x.trim().is_empty()&&x.len()<=500).ok_or("invalid_certificate")?;
    let year=art.get("year").and_then(Value::as_str).and_then(|s|s.parse::<u16>().ok()).filter(|y|(1..=9999).contains(y));
    let dims=["height_cm","width_cm","depth_cm"].iter().filter_map(|field|art.get(*field).and_then(Value::as_f64))
        .map(|x|x.to_string()).collect::<Vec<_>>();
    let dimensions=if dims.is_empty(){Value::Null}else{json!(format!("{} cm",dims.join(" × ")))};
    let token=URL_SAFE_NO_PAD.encode(random_bytes(32)?);
    let code=loop{let c=URL_SAFE_NO_PAD.encode(random_bytes(6)?).to_ascii_uppercase().chars().filter(|c|c.is_ascii_alphanumeric()).collect::<String>();if c.len()>=6{break format!("{}-{}",&c[..4],&c[4..]);}};
    let route=if language=="en" {"en/certificates"}else{"it/certificati"};
    let url=format!("https://www.mirkolancerotto.it/{route}/{token}");
    let created=Utc::now().to_rfc3339_opts(SecondsFormat::Millis,true);
    let mut snap=BTreeMap::<&str,Value>::new();
    snap.insert("verificationToken",json!(token));snap.insert("verificationCode",json!(code));snap.insert("certificateNumber",json!(serial));
    snap.insert("version",json!(1));snap.insert("status",json!("emesso"));snap.insert("title",json!(title));snap.insert("year",json!(year));
    snap.insert("technique",string_or_null(art.get("technique")));snap.insert("materials",string_or_null(art.get("materials")));snap.insert("support",string_or_null(art.get("support")));
    snap.insert("dimensions",dimensions);snap.insert("archiveCode",string_or_null(art.get("code")));snap.insert("artworkType",string_or_null(art.get("artwork_type")));
    snap.insert("signaturePosition",string_or_null(art.get("signature_position")));snap.insert("imageUrl",Value::Null);snap.insert("issuedAt",json!(issued_at));
    snap.insert("replacesToken",Value::Null);snap.insert("replacedByToken",Value::Null);snap.insert("updatedAt",json!(created));snap.insert("verificationUrl",json!(url));
    for (field,max) in [("certificateNumber",40),("title",500),("technique",1000),("materials",2000),("support",1000),("dimensions",255),("archiveCode",255),("artworkType",255),("signaturePosition",255)] {
        if snap.get(field).and_then(Value::as_str).is_some_and(|v|v.len()>max){return Err("invalid_certificate".into());}
    }
    let payload=serde_json::to_string(&snap).map_err(crate::util::friendly)?;
    let hash=format!("{:x}",Sha256::digest(payload.as_bytes()));
    conn.execute("INSERT INTO site_certificate_publications(certificate_id,tenant_id,verification_token,verification_url,verification_code,snapshot_json,content_hash,state,created_at)
        VALUES(?1,?2,?3,?4,?5,?6,?7,'pending',?8)",params![certificate_id,tenant_id,token,url,code,payload,hash,created]).map_err(crate::util::friendly)?;
    read(conn,certificate_id)?.ok_or_else(||"certificate_unavailable".into())
}

#[tauri::command]
pub fn site_certificate_prepare(db:State<'_,Database>,certificate_id:String,tenant_id:String)->Result<SiteCertificate,String>{
    let mut c=db.conn.lock().map_err(crate::util::friendly)?;let tx=c.transaction().map_err(crate::util::friendly)?;
    let value=prepare(&tx,&certificate_id,&tenant_id)?;tx.commit().map_err(crate::util::friendly)?;Ok(value)
}
#[tauri::command]
pub fn site_certificate_list(db:State<'_,Database>)->Result<Vec<SiteCertificate>,String>{
    let c=db.conn.lock().map_err(crate::util::friendly)?;
    let mut s=c.prepare("SELECT certificate_id FROM site_certificate_publications ORDER BY created_at DESC").map_err(crate::util::friendly)?;
    let ids=s.query_map([],|r|r.get::<_,String>(0)).map_err(crate::util::friendly)?.collect::<Result<Vec<_>,_>>().map_err(crate::util::friendly)?;
    ids.into_iter().map(|id|read(&c,&id)?.ok_or_else(||"certificate_unavailable".into())).collect()
}
#[tauri::command]
pub fn site_certificate_open(db:State<'_,Database>,certificate_id:String)->Result<(),String>{
    if !id_ok(&certificate_id){return Err("invalid_certificate".into());}
    let c=db.conn.lock().map_err(crate::util::friendly)?;let item=read(&c,&certificate_id)?.ok_or("certificate_not_found")?;
    let url=tauri::Url::parse(&item.verification_url).map_err(|_|"invalid_certificate".to_string())?;
    if url.scheme()!="https"||url.host_str()!=Some("www.mirkolancerotto.it")||url.port().is_some()
        ||!url.username().is_empty()||url.password().is_some()||url.query().is_some()||url.fragment().is_some()
        ||!(url.path().starts_with("/it/certificati/")||url.path().starts_with("/en/certificates/")){return Err("invalid_certificate".into());}
    crate::auction_online::open_browser(url.as_str())
}
#[tauri::command]
pub async fn site_certificate_publish(db:State<'_,Database>,session:State<'_,AuctionSession>,certificate_id:String)->Result<SiteCertificate,String>{
    if !id_ok(&certificate_id){return Err("invalid_certificate".into());}
    let (entry,raw)={let c=db.conn.lock().map_err(crate::util::friendly)?;
        let entry=read(&c,&certificate_id)?.ok_or("certificate_not_found")?;
        let raw:String=c.query_row("SELECT snapshot_json FROM site_certificate_publications WHERE certificate_id=?1",[&certificate_id],|r|r.get(0)).map_err(crate::util::friendly)?;
        (entry,raw)};
    if entry.state=="published"{return Ok(entry);}
    if format!("{:x}",Sha256::digest(raw.as_bytes()))!=entry.content_hash{return Err("invalid_certificate".into());}
    let snapshot:Value=serde_json::from_str(&raw).map_err(|_|"invalid_certificate".to_string())?;
    let body=json!({"tenantId":entry.tenant_id,"snapshot":snapshot,"contentHash":entry.content_hash}).to_string();
    let endpoints=auction_online::Endpoints::current().ok_or("auctions_not_available")?;
    let bearer=auction_online::refresh_if_needed(&session,&endpoints).await.ok_or("sign_in_required")?;
    let result=auction_online::send_api(&auction_online::http_client(&endpoints)?,&endpoints,&bearer,"POST","/api/artist/personal-certificates",Some(&body),Some(&certificate_id)).await?;
    if result.status==401 { session.forget(); return Err("sign_in_required".into()); }
    if result.status!=200{return Err(if result.status==403{"tenant_access_denied"}else if result.status==409{"certificate_conflict"}else{"certificate_service_unavailable"}.into());}
    if result.body.get("published")!=Some(&json!(true))||result.body.get("contentHash").and_then(Value::as_str)!=Some(entry.content_hash.as_str())
        ||result.body.get("verificationUrl").and_then(Value::as_str)!=Some(entry.verification_url.as_str()){return Err("certificate_unconfirmed".into());}
    let c=db.conn.lock().map_err(crate::util::friendly)?;
    let changed=c.execute("UPDATE site_certificate_publications SET state='published',published_at=?3 WHERE certificate_id=?1 AND content_hash=?2 AND state='pending'",
        params![certificate_id,entry.content_hash,Utc::now().to_rfc3339_opts(SecondsFormat::Millis,true)]).map_err(crate::util::friendly)?;
    let saved=read(&c,&certificate_id)?.ok_or("certificate_unconfirmed")?;
    if changed==0 && (saved.state!="published" || saved.content_hash!=entry.content_hash){return Err("certificate_unconfirmed".into());}
    Ok(saved)
}

#[cfg(test)] mod tests {
    use super::*;
    #[test] fn publication_is_frozen_local_and_idempotent_before_network() {
        let dir=tempfile::tempdir().unwrap();let db=crate::db::open(dir.path().into()).unwrap();
        let c=db.conn.lock().unwrap();
        c.execute("INSERT INTO artworks(id,code,title,created_at,updated_at) VALUES('art','T-1','Opera è','t','t')",[]).unwrap();
        c.execute("INSERT INTO certificates(id,artwork_id,serial,issued_at,artist_name,snapshot_json,created_at,language) VALUES('cert','art','RS-2026-000001','2026-11-28','Artista',?1,'t','it')",
          [r#"{"title":"Opera è","code":"T-1","year":"2026","technique":"Olio","support":"Tela","height_cm":30,"width_cm":40,"image_path":"media/private.jpg"}"#]).unwrap();
        let first=prepare(&c,"cert","artist").unwrap();let again=prepare(&c,"cert","artist").unwrap();
        assert_eq!(first.verification_url,again.verification_url);assert_eq!(first.state,"pending");
        let raw:String=c.query_row("SELECT snapshot_json FROM site_certificate_publications WHERE certificate_id='cert'",[],|r|r.get(0)).unwrap();
        assert!(!raw.contains("private.jpg"));assert!(!raw.contains("image_path"));
        assert_eq!(format!("{:x}",Sha256::digest(raw.as_bytes())),first.content_hash);
        assert!(prepare(&c,"cert","another").is_err());
        assert!(c.execute("DELETE FROM certificates WHERE id='cert'",[]).is_err(),"a published or pending certificate cannot be removed silently");
    }
    #[test] fn public_snapshot_hash_matches_server_canonicalization() {
        let mut s=BTreeMap::<&str,Value>::new();let token="x".repeat(43);
        s.insert("verificationToken",json!(token));s.insert("verificationCode",json!("ABCD-1234"));s.insert("certificateNumber",json!("RS-2026-000001"));
        s.insert("version",json!(1));s.insert("status",json!("emesso"));s.insert("title",json!("Opera è"));s.insert("year",json!(2026));
        s.insert("technique",json!("Olio"));s.insert("materials",Value::Null);s.insert("support",json!("Tela"));s.insert("dimensions",json!("30 × 40 cm"));
        s.insert("archiveCode",json!("TEST"));s.insert("artworkType",Value::Null);s.insert("signaturePosition",Value::Null);s.insert("imageUrl",Value::Null);
        s.insert("issuedAt",json!("2026-11-28"));s.insert("replacesToken",Value::Null);s.insert("replacedByToken",Value::Null);
        s.insert("updatedAt",json!("2026-11-28T10:00:00.000Z"));s.insert("verificationUrl",json!(format!("https://www.mirkolancerotto.it/it/certificati/{token}")));
        assert_eq!(format!("{:x}",Sha256::digest(serde_json::to_vec(&s).unwrap())),"0439e8af9b95c6528a731b73797ccd4f674db57cedf1557c9f04202cff545ebc");
    }
}
