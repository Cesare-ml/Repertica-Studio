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

// Read the artwork and the artist's rates in one SQLite snapshot. Only the
// resulting cents belong in the shop, never the artist's private price rules.
fn snapshot_price(row: &rusqlite::Row<'_>) -> rusqlite::Result<Option<i64>> {
    let method: Option<String> = row.get("artwork_method")?;
    let default_method: String = row.get("default_method")?;
    let (price, _) = crate::labor_time::price(&crate::labor_time::PriceInput {
        width_cm: row.get("width_cm")?,
        height_cm: row.get("height_cm")?,
        rate_cm2_cents: row.get("base_price_cm2_cents")?,
        artist_coefficient: row.get("artist_coefficient")?,
        own_coefficient: row.get("artist_coefficient_override")?,
        fixed_price_cents: row.get("fixed_price_cents")?,
        work_hours: row.get("work_hours")?,
        hourly_rate_override_cents: row.get("hourly_rate_override_cents")?,
        method: method.as_deref(),
        hourly_rate_cents: row.get("hourly_rate_cents")?,
        default_method: &default_method,
    });
    Ok(price)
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
        THEN 'sold' ELSE status END,fixed_price_cents,image_path,title_en,
        artist_coefficient_override,work_hours,hourly_rate_override_cents,
        artworks.price_method AS artwork_method,s.price_method AS default_method,
        s.base_price_cm2_cents,s.artist_coefficient,s.hourly_rate_cents
        FROM artworks JOIN studio_settings s ON s.singleton=1 WHERE artworks.id=?",
        )
        .map_err(|_| BAD)?;
    let mut cursor = stmt.query([id]).map_err(|_| BAD)?;
    let row = cursor.next().map_err(|_| BAD)?.ok_or(BAD)?;
    let price = snapshot_price(row).map_err(|_| BAD)?;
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
            field(8)?,price,file,field(11)?]).map_err(|_|BAD)?;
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
    fn selected_price_uses_source_rules_and_changes_only_on_a_new_copy() {
        let src = tempfile::tempdir().unwrap();
        let dst = tempfile::tempdir().unwrap();
        let archive = crate::db::open(src.path().to_owned()).unwrap();
        let shop = crate::db::open(dst.path().to_owned()).unwrap();
        crate::lab_samples::seed(&archive).unwrap();
        let id = super::super::LAGOON;
        let select = || copy(src.path(), &shop, id).unwrap();
        let copied_price = || list(&shop).unwrap()[0]["fixed_price_cents"].as_i64();
        let source = archive.conn.lock().unwrap();
        source.execute_batch(
            "UPDATE studio_settings SET base_price_cm2_cents=20,artist_coefficient=1.5;
             UPDATE artworks SET width_cm=30,height_cm=40,fixed_price_cents=NULL;",
        ).unwrap();
        select();
        assert_eq!(copied_price(), Some(36_000));
        let fixed: Option<i64> = source.query_row(
            "SELECT fixed_price_cents FROM artworks WHERE id=?", [id], |r| r.get(0),
        ).unwrap();
        assert_eq!(fixed, None);
        source.execute("UPDATE artworks SET artist_coefficient_override=2 WHERE id=?", [id]).unwrap();
        assert_eq!(copied_price(), Some(36_000));
        select();
        assert_eq!(copied_price(), Some(48_000));
        source.execute("UPDATE artworks SET fixed_price_cents=12345 WHERE id=?", [id]).unwrap();
        select();
        assert_eq!(copied_price(), Some(12_345));
        source.execute(
            "UPDATE artworks SET fixed_price_cents=NULL,artist_coefficient_override=NULL,
             price_method='time',work_hours=2.5,hourly_rate_override_cents=1800 WHERE id=?", [id],
        ).unwrap();
        select();
        assert_eq!(copied_price(), Some(4_500));
        source.execute("UPDATE artworks SET work_hours=NULL WHERE id=?", [id]).unwrap();
        select();
        assert_eq!(copied_price(), None);
        assert_eq!(list(&shop).unwrap().as_array().unwrap().len(), 1);
    }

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
