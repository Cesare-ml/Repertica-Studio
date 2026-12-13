//! One-way import from the artist's authenticated Studio Online archive.
use crate::{archive_code, commands, db::Database, imaging};
use chrono::Utc;
use reqwest::{Response, StatusCode};
use rusqlite::{params, Connection, OptionalExtension, Transaction, TransactionBehavior};
use serde::Serialize;
use serde_json::Value;
use sha2::{Digest, Sha256};
use tauri::State;
use uuid::Uuid;

const MAX_COVER_BYTES: usize = 12 * 1024 * 1024;
const TABLE: &str = "CREATE TABLE IF NOT EXISTS studio_online_downloads (
    owner_id INTEGER NOT NULL, online_id INTEGER NOT NULL,
    artwork_id TEXT NOT NULL UNIQUE REFERENCES artworks(id) ON DELETE CASCADE,
    source_digest TEXT NOT NULL, local_stamp TEXT NOT NULL, local_image TEXT,
    PRIMARY KEY(owner_id,online_id))";

#[derive(Serialize)]
#[serde(rename_all="camelCase")]
pub struct AuctionArtworkIdentity { local_id:String, online_id:Option<String> }

pub(crate) fn resolve_auction_artwork_identity(conn:&Connection, artwork_id:&str)->Result<AuctionArtworkIdentity,String> {
    let exists:bool=conn.query_row("SELECT EXISTS(SELECT 1 FROM artworks WHERE id=?1)",[artwork_id],|row|row.get(0)).map_err(|_|"archive_unavailable")?;
    if !exists {return Err("artwork_not_found".into());}
    // Older archives allow any text artwork key. Never send that key to the
    // auction service; retain a stable random alias in the archive instead.
    // Lazy additive provisioning leaves schema-30 archives readable by older
    // builds and ensures ordinary database backups include the mapping.
    let local_id=match Uuid::parse_str(artwork_id).ok().filter(|id| {
        let b=id.as_bytes(); (1..=8).contains(&(b[6] >> 4)) && b[8] & 0xc0 == 0x80
    }) {
        Some(id)=>id.to_string(),
        None=>{
            conn.execute_batch("CREATE TABLE IF NOT EXISTS auction_local_artwork_identity (\
                artwork_id TEXT PRIMARY KEY REFERENCES artworks(id) ON DELETE CASCADE,\
                local_id TEXT NOT NULL UNIQUE)").map_err(|_|"archive_unavailable")?;
            conn.execute("INSERT INTO auction_local_artwork_identity(artwork_id,local_id) VALUES(?1,?2) ON CONFLICT(artwork_id) DO NOTHING",
                params![artwork_id, Uuid::new_v4().to_string()]).map_err(|_|"archive_unavailable")?;
            let value:String=conn.query_row("SELECT local_id FROM auction_local_artwork_identity WHERE artwork_id=?1",[artwork_id],|r|r.get(0)).map_err(|_|"archive_unavailable")?;
            let id=Uuid::parse_str(&value).map_err(|_|"archive_unavailable")?;
            let b=id.as_bytes();
            if !(1..=8).contains(&(b[6] >> 4)) || b[8] & 0xc0 != 0x80 { return Err("archive_unavailable".into()); }
            id.to_string()
        }
    };
    let has_table:bool=conn.query_row("SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name='studio_online_downloads')",[],|row|row.get(0)).map_err(|_|"archive_unavailable")?;
    let online_id=if has_table {
        // A legacy or damaged archive can contain more than one Online link for
        // the same local work. Choosing the first would bind an auction to an
        // arbitrary work, so require explicit reconciliation instead.
        let mut statement=conn.prepare("SELECT online_id FROM studio_online_downloads WHERE artwork_id=?1 LIMIT 2").map_err(|_|"archive_unavailable")?;
        let values=statement.query_map([artwork_id],|row|row.get::<_,i64>(0)).map_err(|_|"archive_unavailable")?
            .collect::<Result<Vec<_>,_>>().map_err(|_|"archive_unavailable")?;
        if values.len()>1 { return Err("artwork_mapping_ambiguous".into()); }
        values.first().map(|value|if (1..=2147483647).contains(value){Ok(value.to_string())}else{Err("archive_unavailable")}).transpose()?
    }else{None};
    Ok(AuctionArtworkIdentity{local_id,online_id})
}

#[tauri::command]
pub fn auction_artwork_identity(db:State<'_,Database>,artwork_id:String)->Result<AuctionArtworkIdentity,String>{
    let conn=db.conn.lock().map_err(|_|"archive_unavailable")?;
    resolve_auction_artwork_identity(&conn,&artwork_id)
}

pub(crate) mod automatic;

#[derive(Clone, Serialize)]
struct Work {
    id: i64,
    code: Option<String>,
    title: String,
    year: Option<String>,
    technique: Option<String>,
    support: Option<String>,
    description: Option<String>,
    width: Option<f64>,
    height: Option<f64>,
    depth: Option<f64>,
    cover: Option<i64>,
    media_revision: Option<String>,
    status: String,
    signed: bool,
    framed: bool,
    varnish: bool,
    // Missing means an older endpoint did not send the field; explicit null clears it.
    #[serde(skip_serializing_if = "Option::is_none")]
    title_en: Option<Option<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    description_en: Option<Option<String>>,
    // A legacy pilot omits this field, so its downloads must preserve a local classification.
    #[serde(skip_serializing_if = "Option::is_none")]
    is_sculpture: Option<bool>,
}
fn number(v: &Value) -> Option<i64> {
    v.as_i64()
        .or_else(|| v.as_str()?.parse().ok())
        .filter(|n| *n > 0)
}
fn field(v: &Value, max: usize) -> Option<String> {
    v.as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.chars().take(max).collect())
}
fn size(v: &Value) -> Option<f64> {
    v.as_f64()
        .or_else(|| v.as_str()?.parse().ok())
        .filter(|v| v.is_finite() && *v > 0.0)
}
impl Work {
    fn read(value: &Value, owner: i64) -> Option<Self> {
        // The native API can also return shared workspace rows. Only the signed-in artist's works belong here.
        if number(&value["id_utente_proprietario"])? != owner {
            return None;
        }
        Some(Self {
            id: number(&value["id"])?,
            code: field(&value["codice_archivio"], 80),
            title: field(&value["titolo"], 240)?,
            year: number(&value["anno_realizzazione"])
                .filter(|v| *v <= 9999)
                .map(|v| v.to_string()),
            technique: field(&value["tecnica"], 300),
            support: field(&value["supporto"], 300),
            description: field(&value["descrizione"], 40000),
            width: size(&value["larghezza_cm"]),
            height: size(&value["altezza_cm"]),
            depth: size(&value["profondita_cm"]),
            is_sculpture: value["is_sculpture"].as_bool(),
            cover: number(&value["id_upload_immagine_principale"])
                .or_else(|| number(&value["id_upload_cover"])),
            media_revision: field(&value["data_media_modifica"], 80)
                .or_else(|| field(&value["data_modifica"], 80)),
            status: match value["stato"].as_str() {
                Some("DISPONIBILE") => "available",
                Some("RISERVATA") => "reserved",
                _ => "archived",
            }
            .to_owned(),
            signed: value["firma_presente"] == true,
            framed: value["cornice_presente"] == true,
            varnish: value["vernice_finale"] == true,
            title_en: value.get("titolo_en").map(|v| field(v, 240)),
            description_en: value.get("descrizione_en").map(|v| field(v, 40_000)),
        })
    }
    fn digest(&self) -> Result<String, String> {
        Ok(format!(
            "{:x}",
            Sha256::digest(serde_json::to_vec(self).map_err(|_| "invalid_work")?)
        ))
    }
    fn legacy_digest(&self) -> Result<String, String> {
        let mut value = serde_json::to_value(self).map_err(|_| "invalid_work")?;
        let object = value.as_object_mut().ok_or("invalid_work")?;
        object.remove("title_en"); object.remove("description_en");
        Ok(format!("{:x}", Sha256::digest(serde_json::to_vec(&value).map_err(|_| "invalid_work")?)))
    }
}

enum Action {
    New,
    Update(String, Option<String>),
    Same,
    Conflict,
}
fn action(conn: &Connection, owner: i64, work: &Work, digest: &str) -> Result<Action, String> {
    let linked=conn.query_row("SELECT a.id,m.source_digest,m.local_stamp,a.updated_at,m.local_image,a.image_path,a.title_en,a.description_en
        FROM studio_online_downloads m JOIN artworks a ON a.id=m.artwork_id WHERE m.owner_id=?1 AND m.online_id=?2",
        params![owner,work.id],|r|Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?,r.get::<_,String>(2)?,
          r.get::<_,String>(3)?,r.get::<_,Option<String>>(4)?,r.get::<_,Option<String>>(5)?,r.get::<_,Option<String>>(6)?,r.get::<_,Option<String>>(7)?))).optional().map_err(|_|"archive_read_failed")?;
    let plan = match linked {
        Some((_, old_digest, _, _, _, _, _, _)) if old_digest == digest => return Ok(Action::Same),
        Some((_, old_digest, _, _, _, _, title, description)) if old_digest == work.legacy_digest()?
            && work.title_en.as_ref().is_none_or(|value| value == &title)
            && work.description_en.as_ref().is_none_or(|value| value == &description) => return Ok(Action::Same),
        Some((_, _, imported_stamp, stamp, imported_image, image, _, _))
            if imported_stamp != stamp || imported_image != image =>
        {
            return Ok(Action::Conflict)
        }
        Some((id, _, _, _, _, image, _, _)) => Action::Update(id, image),
        None => Action::New,
    };
    if let Some(code) = &work.code {
        let local_id = match &plan {
            Action::Update(id, _) => Some(id.as_str()),
            _ => None,
        };
        let occupied:bool=conn.query_row("SELECT EXISTS(SELECT 1 FROM artworks WHERE code=?1 COLLATE NOCASE AND id IS NOT ?2)",
            params![code,local_id],|r|r.get(0)).map_err(|_|"archive_read_failed")?;
        if occupied {
            return Ok(Action::Conflict);
        }
    }
    Ok(plan)
}

#[cfg(test)]
fn apply(
    db: &Database,
    owner: i64,
    work: &Work,
    digest: &str,
    cover: Option<&[u8]>,
) -> Result<Action, String> {
    let cover = Cover::downloaded(cover)?;
    let mut conn = db.conn.lock().map_err(|_| "archive_unavailable")?;
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|_| "archive_write_failed")?;
    let plan = action(&tx, owner, work, digest)?;
    let previous = retired_cover(&tx, &plan, &cover)?;
    let saved = save_linked_work(db, tx, owner, work, digest, plan, cover)?;
    if let Some(path) = previous {
        crate::media::remove_file_unless_catalogued(&conn, &db.directory, &path);
    }
    Ok(saved)
}

enum Cover<'a> {
    Local,
    Online(Option<(&'a [u8], &'static str)>),
}

impl<'a> Cover<'a> {
    fn downloaded(bytes: Option<&'a [u8]>) -> Result<Self, String> {
        let Some(bytes) = bytes else { return Ok(Self::Online(None)); };
        if bytes.is_empty() || bytes.len() > MAX_COVER_BYTES {
            return Err("invalid_cover".into());
        }
        let (extension, _) = commands::image_type(bytes).ok_or("invalid_cover")?;
        imaging::dimensions(bytes).map_err(|_| "invalid_cover")?;
        Ok(Self::Online(Some((bytes, extension))))
    }
}

fn retired_cover(conn: &Connection, plan: &Action, cover: &Cover<'_>) -> Result<Option<String>, String> {
    if let (Action::Update(id, Some(path)), Cover::Online(_)) = (plan, cover) {
        if !commands::image_used_by_certificate(conn, id, path)? {
            return Ok(Some(path.clone()));
        }
    }
    Ok(None)
}

fn save_linked_work(
    db: &Database,
    tx: Transaction<'_>,
    owner: i64,
    work: &Work,
    digest: &str,
    plan: Action,
    cover: Cover<'_>,
) -> Result<Action, String> {
    let (id, old) = match &plan {
        Action::New => (Uuid::new_v4().to_string(), None),
        Action::Update(id, old) => (id.clone(), old.clone()),
        Action::Same | Action::Conflict => return Ok(plan),
    };
    let keep_cover = matches!(cover, Cover::Local);
    let relative = match cover {
        Cover::Local => old.clone(),
        Cover::Online(Some((bytes, ext))) => Some(commands::store_media(&db.directory, bytes, ext)?),
        Cover::Online(None) => None,
    };
    let write = (|| -> Result<(), String> {
        let stamp = Utc::now().to_rfc3339();
        if matches!(plan, Action::New) {
            let code = match &work.code {
                Some(v) => v.clone(),
                None => archive_code::allocate(&tx, work.year.as_deref())?,
            };
            tx.execute("INSERT INTO artworks(id,code,title,status,created_at,updated_at) VALUES(?1,?2,?3,'available',?4,?4)",
                params![id,code,work.title,stamp]).map_err(|_|"archive_write_failed")?;
        }
        tx.execute("UPDATE artworks SET code=COALESCE(?16,code), status=CASE WHEN EXISTS(SELECT 1 FROM sales WHERE artwork_id=?1) THEN status ELSE ?15 END, title=?2,year=?3,technique=?4,support=?5,description=?6,width_cm=?7,height_cm=?8,
            depth_cm=?9,image_path=?10,image_media_id=CASE WHEN ?22 THEN image_media_id ELSE NULL END,signed=?11,framed=?12,final_varnish=?13,updated_at=?14,
            title_en=CASE WHEN ?17 THEN ?18 ELSE title_en END,description_en=CASE WHEN ?19 THEN ?20 ELSE description_en END,is_sculpture=COALESCE(?21,is_sculpture) WHERE id=?1",
            params![id,work.title,work.year,work.technique,work.support,work.description,work.width,work.height,work.depth,relative,work.signed,work.framed,work.varnish,stamp,work.status,work.code,work.title_en.is_some(),work.title_en.as_ref().and_then(|v| v.as_deref()),work.description_en.is_some(),work.description_en.as_ref().and_then(|v| v.as_deref()),work.is_sculpture,keep_cover]).map_err(|_|"archive_write_failed")?;
        tx.execute("INSERT INTO studio_online_downloads(owner_id,online_id,artwork_id,source_digest,local_stamp,local_image)
            VALUES(?1,?2,?3,?4,?5,?6) ON CONFLICT(owner_id,online_id) DO UPDATE SET
            source_digest=excluded.source_digest,local_stamp=excluded.local_stamp,local_image=excluded.local_image",
            params![owner,work.id,id,digest,stamp,relative]).map_err(|_|"archive_write_failed")?;
        crate::imported_details::sync_translations_from_artwork(&tx, &id)?;
        tx.commit().map_err(|_| "archive_write_failed")?;
        Ok(())
    })();
    if let Err(e) = write {
        if let Some(path) = relative.as_ref().filter(|_| !keep_cover) {
            let _ = std::fs::remove_file(db.directory.join(path));
        }
        return Err(e);
    }
    Ok(plan)
}

async fn body(mut response: Response, limit: usize) -> Result<Vec<u8>, String> {
    match response.status() {
        StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN => return Err("studio_sign_in".into()),
        StatusCode::TOO_MANY_REQUESTS => return Err("studio_rate".into()),
        status if !status.is_success() => return Err("studio_unavailable".into()),
        _ => {}
    }
    if response.content_length().is_some_and(|n| n > limit as u64) {
        return Err("studio_size".into());
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| "studio_network")? {
        if chunk.len() > limit.saturating_sub(bytes.len()) {
            return Err("studio_size".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}
async fn read_json(request: reqwest::RequestBuilder, limit: usize) -> Result<Value, String> {
    let response = request.send().await.map_err(|_| "studio_network")?;
    serde_json::from_slice(&body(response, limit).await?).map_err(|_| "studio_response".into())
}

#[cfg(test)]
mod tests;
