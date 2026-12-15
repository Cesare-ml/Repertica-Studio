//! Only the unlocked artist archive can supply a shop snapshot.
//! Never open the source with db::open, which would run migrations.
use crate::{auction_online::AuctionSession, db::Database, site_pilot};
use base64::{engine::general_purpose::STANDARD, Engine as _};
use rusqlite::{params, Connection, OpenFlags};
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{io::Write, path::Path};
use tauri::Manager;

const BAD: &str = "private_archive_unavailable";

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "camelCase", deny_unknown_fields)]
pub enum Selection {
    List,
    Find { query: String },
    Copy { id: String },
    Thumbnail { id: String },
}

fn source(dir: &Path) -> Result<Connection, String> {
    let path = dir.join("repertica.sqlite");
    if !path
        .symlink_metadata()
        .is_ok_and(|f| f.file_type().is_file())
    {
        return Err(BAD.into());
    }
    let db = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .map_err(|_| BAD)?;
    db.execute_batch("PRAGMA query_only=ON;PRAGMA trusted_schema=OFF;")
        .map_err(|_| BAD)?;
    Ok(db)
}

fn find(dir: &Path, query: &str) -> Result<Value, String> {
    let query = query.trim();
    if query.is_empty() || query.len() > 180 {
        return Err(BAD.into());
    }
    let db = source(dir)?;
    let mut statement = db
        .prepare(
            "SELECT id,code,title,year FROM artworks WHERE image_path IS NOT NULL AND
        (instr(lower(title),lower(?1))>0 OR instr(lower(code),lower(?1))>0)
        ORDER BY code COLLATE NOCASE LIMIT 24",
        )
        .map_err(|_| BAD)?;
    let results = statement
        .query_map([query], |row| {
            Ok(json!({
                "id":row.get::<_,String>(0)?,"code":row.get::<_,String>(1)?,
                "title":row.get::<_,String>(2)?,"year":row.get::<_,Option<String>>(3)?
            }))
        })
        .map_err(|_| BAD)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|_| BAD)?;
    Ok(json!(results))
}

fn copy(dir: &Path, db: &Database, id: &str) -> Result<(), String> {
    if id.is_empty() || id.len() > 200 {
        return Err(BAD.into());
    }
    let original = source(dir)?;
    let mut stmt = original
        .prepare(
            "SELECT code,title,year,technique,support,width_cm,height_cm,depth_cm,
        CASE WHEN EXISTS(SELECT 1 FROM sales WHERE artwork_id=artworks.id AND current_sale=1)
        THEN 'sold' ELSE status END,fixed_price_cents,image_path,title_en
        FROM artworks WHERE id=?",
        )
        .map_err(|_| BAD)?;
    let mut cursor = stmt.query([id]).map_err(|_| BAD)?;
    let row = cursor.next().map_err(|_| BAD)?.ok_or(BAD)?;
    let media: String = row.get(10).map_err(|_| BAD)?;
    let raw = crate::media::read_media_file(dir, &media).map_err(|_| BAD)?;
    let picture =
        crate::imaging::export(&raw, false, 89, Some(2000), Some(2000)).map_err(|_| BAD)?;
    let key = format!("snapshot-{:x}", Sha256::digest(id.as_bytes()));
    let file = format!("media/{:x}.jpg", Sha256::digest(&picture.bytes));
    let dest = db.directory.join(&file);
    if !dest.exists() {
        let mut temp =
            tempfile::NamedTempFile::new_in(db.directory.join("media")).map_err(|_| BAD)?;
        temp.write_all(&picture.bytes).map_err(|_| BAD)?;
        temp.persist_noclobber(&dest).map_err(|_| BAD)?;
    }
    let field = |i: usize| row.get::<_, rusqlite::types::Value>(i).map_err(|_| BAD);
    db.conn.lock().map_err(|_|BAD)?.execute("INSERT INTO artworks
        (id,code,title,year,technique,support,width_cm,height_cm,depth_cm,status,fixed_price_cents,
         image_path,title_en,created_at,updated_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)
        ON CONFLICT(id) DO UPDATE SET code=excluded.code,title=excluded.title,year=excluded.year,
        technique=excluded.technique,support=excluded.support,width_cm=excluded.width_cm,height_cm=excluded.height_cm,
        depth_cm=excluded.depth_cm,status=excluded.status,fixed_price_cents=excluded.fixed_price_cents,
        image_path=excluded.image_path,title_en=excluded.title_en,updated_at=CURRENT_TIMESTAMP",
        params![key,field(0)?,field(1)?,field(2)?,field(3)?,field(4)?,field(5)?,field(6)?,field(7)?,
            field(8)?,field(9)?,file,field(11)?]).map_err(|_|BAD)?;
    Ok(())
}

fn list(db: &Database) -> Result<Value, String> {
    let conn = db.conn.lock().map_err(|_| BAD)?;
    let mut stmt=conn.prepare("SELECT id,code,title,year,status,fixed_price_cents FROM artworks ORDER BY updated_at DESC,code")
        .map_err(|_|BAD)?;
    let rows = stmt
        .query_map([], |r| {
            Ok(
                json!({"id":r.get::<_,String>(0)?,"code":r.get::<_,String>(1)?,
        "title":r.get::<_,String>(2)?,"year":r.get::<_,Option<String>>(3)?,
        "status":r.get::<_,String>(4)?,"fixed_price_cents":r.get::<_,Option<i64>>(5)?}),
            )
        })
        .map_err(|_| BAD)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|_| BAD)?;
    Ok(json!(rows))
}

fn thumbnail(db: &Database, id: &str) -> Result<Value, String> {
    let file: String = db
        .conn
        .lock()
        .map_err(|_| BAD)?
        .query_row("SELECT image_path FROM artworks WHERE id=?", [id], |r| {
            r.get(0)
        })
        .map_err(|_| BAD)?;
    let bytes = crate::media::read_media_file(&db.directory, &file).map_err(|_| BAD)?;
    let photo = crate::imaging::thumbnail(&bytes, 360).map_err(|_| BAD)?;
    Ok(json!(format!(
        "data:image/jpeg;base64,{}",
        STANDARD.encode(photo.bytes)
    )))
}

#[tauri::command]
pub async fn shop_artworks(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    session: String,
    selection: Selection,
) -> Result<Value, String> {
    if !super::primary(window.label()) || !super::eligible(&app) {
        return Err(BAD.into());
    }
    let db = super::database(&app)?;
    let auth = app.state::<AuctionSession>();
    site_pilot::shop_access(&session, &auth, db).await?;
    let task = app.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        if !super::eligible(&task) { return Err(BAD.into()); }
        let db = super::database(&task)?;
        let directory = task.state::<Database>().directory.clone();
        match selection {
            Selection::List => list(&db),
            Selection::Thumbnail { id } => thumbnail(&db, &id),
            Selection::Find { query } => find(&directory, &query),
            Selection::Copy { id } => {
                copy(&directory, &db, &id)?;
                list(&db)
            }
        }
    })
    .await
    .map_err(|_| BAD)??;
    site_pilot::shop_access(&session, &auth, db).await?;
    if !super::eligible(&app) { return Err(BAD.into()); }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_a_selected_image_and_public_fields_are_copied() {
        let tmp = tempfile::tempdir().unwrap();
        let other = tempfile::tempdir().unwrap();
        let archive = crate::db::open(tmp.path().to_owned()).unwrap();
        let private = crate::db::open(other.path().to_owned()).unwrap();
        crate::lab_samples::seed(&archive).unwrap();
        archive
            .conn
            .lock()
            .unwrap()
            .execute(
                "UPDATE artworks SET description='personal',location='home'",
                [],
            )
            .unwrap();
        assert!(source(tmp.path())
            .unwrap()
            .execute("UPDATE artworks SET title='X'", [])
            .is_err());
        assert_eq!(
            find(tmp.path(), "Laguna")
                .unwrap()
                .as_array()
                .unwrap()
                .len(),
            1
        );
        for _ in 0..2 {
            copy(tmp.path(), &private, super::super::LAGOON).unwrap();
        }
        let copied = list(&private).unwrap();
        assert_eq!(copied.as_array().unwrap().len(), 1);
        assert!(thumbnail(&private, copied[0]["id"].as_str().unwrap()).is_ok());
        assert!(!copied.to_string().contains("personal"));
        assert_eq!(private.conn.lock().unwrap().query_row("SELECT COUNT(*) FROM artworks WHERE description IS NOT NULL OR location IS NOT NULL",[],|row|row.get::<_,usize>(0)).unwrap(),0);
        assert_eq!(list(&archive).unwrap().as_array().unwrap().len(), 2);
    }
}
