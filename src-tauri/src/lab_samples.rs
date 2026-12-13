//! Two synthetic works for the isolated site lab. No import, file picker or free-form edits.
use crate::{auction_online::AuctionSession, db::Database};
use base64::{engine::general_purpose::STANDARD, Engine as _};
use rusqlite::{params, Connection, TransactionBehavior};
use serde::Serialize;
use std::{fs, io::Write, sync::OnceLock};

const INVALID: &str = "lab_archive_invalid";
fn invalid<T>(_: T) -> String { INVALID.to_owned() }

struct Work {
    id: &'static str,
    code: &'static str,
    titles: [&'static str; 2],
    file: &'static str,
}

const WORKS: [Work; 2] = [
    Work { id: "studio-lab-laguna", code: "LAB-01", titles: ["Laguna I", "Laguna II"], file: "media/lab-laguna.jpg" },
    Work { id: "studio-lab-colli", code: "LAB-02", titles: ["Colli I", "Colli II"], file: "media/lab-colli.jpg" },
];

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Sample {
    id: &'static str,
    title: String,
    year: &'static str,
    technique: &'static str,
    support: &'static str,
    width_cm: u32,
    height_cm: u32,
    image: String,
}

// Stable integer geometry and bristle texture, drawn from scratch in memory.
fn landscape(lagoon: bool) -> Result<Vec<u8>, String> {
    let noise = |x: i32, y: i32| {
        let n = (x as u32).wrapping_mul(73856093) ^ (y as u32).wrapping_mul(19349663);
        (((n ^ (n >> 13)).wrapping_mul(0x9e3779b9)) >> 24) as i32 - 128
    };
    let pixels = image::RgbImage::from_fn(720, 480, |x, y| {
        let (x, y) = (x as i32, y as i32);
        let stroke = noise(x / 23, y / 4);
        let grain = noise(x, y) / 10 + stroke / 16 + noise(x / 8, y) / 12;
        let v = y + noise(x / 5, y / 6) / 70;
        let color: [i32; 3] = if lagoon {
            let reflection = (x - 469 + stroke / 5).abs() < 27 + (v - 255) / 8;
            if v > 418 - x / 8 { [26, 57, 59] }
            else if v > 307 + x / 3 { [49, 93, 91] }
            else if v > 260 && reflection && stroke > -43 { [250, 203, 139] }
            else if v > 260 { [72 - (v - 260) / 7, 139 - (v - 260) / 5, 141 - (v - 260) / 6] }
            else if v > 193 + (x - 104).abs() / 5 { [62, 91, 101] }
            else if v > 207 + (x - 632).abs() / 5 { [140, 143, 139] }
            else if (x - 469).pow(2) + (v - 150).pow(2) < 59 * 59 { [255, 239, 177] }
            else { [229 + v / 13, 139 + v / 4, 118 + v / 6] }
        } else if v > 488 - x / 5 { [104, 52, 40] }
        else if v > 335 + (x - 137).abs() / 4 { [182, 79, 48] }
        else if v > 278 + (x - 567).abs() / 6 { [227, 161, 71] }
        else if (x - 506).abs() * 6 < (v - 153).clamp(0, 104) && v < 307 { [42, 63, 51] }
        else if v > 244 + (x - 213).abs() / 7 { [117, 124, 71] }
        else if v > 157 + (x - 591).abs() / 3 { [162, 136, 105] }
        else if v > 187 + (x - 65).abs() / 5 { [203, 171, 122] }
        else if (x - 204).pow(2) + (v - 133).pow(2) < 68 * 68 { [209, 84, 48] }
        else { [241, 217 + v / 18, 175 + v / 12] };
        image::Rgb(color.map(|channel| (channel + grain).clamp(0, 255) as u8))
    });
    let mut jpeg = Vec::new();
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpeg, 90)
        .encode_image(&pixels).map_err(invalid)?;
    Ok(jpeg)
}

fn pictures() -> Result<&'static [Vec<u8>; 2], String> {
    static BYTES: OnceLock<Result<[Vec<u8>; 2], String>> = OnceLock::new();
    BYTES.get_or_init(|| Ok([landscape(true)?, landscape(false)?])).as_ref().map_err(invalid)
}

fn check_rows(conn: &Connection, db: &Database, empty_allowed: bool) -> Result<Vec<String>, String> {
    let (count, clean): (usize, bool) = conn.query_row(
        "SELECT (SELECT count(*) FROM artworks),
         NOT EXISTS(SELECT 1 FROM collectors) AND NOT EXISTS(SELECT 1 FROM artwork_images)
         AND NOT EXISTS(SELECT 1 FROM artwork_translations)",
        [], |r| Ok((r.get(0)?, r.get(1)?)),
    ).map_err(invalid)?;
    if !clean { return Err(INVALID.into()); }
    if empty_allowed && count == 0 { return Ok(vec![]); }
    if count != WORKS.len() { return Err(INVALID.into()); }
    let mut titles = Vec::new();
    for (work, picture) in WORKS.iter().zip(pictures()?) {
        let title: String = conn.query_row(
            "SELECT title FROM artworks WHERE id=? AND code=? AND image_path=? AND title IN (?,?)
             AND year='2026' AND technique='Studio digitale' AND support='Carta'
             AND width_cm=60 AND height_cm=40 AND depth_cm IS NULL AND status='available'
             AND description IS NULL AND title_en IS NULL AND description_en IS NULL
             AND fixed_price_cents IS NULL",
            params![work.id,work.code,work.file,work.titles[0],work.titles[1]], |r| r.get(0),
        ).map_err(invalid)?;
        check_picture(db, work, picture)?;
        titles.push(title);
    }
    Ok(titles)
}

fn check_picture(db: &Database, work: &Work, picture: &[u8]) -> Result<(), String> {
    let meta = fs::symlink_metadata(db.directory.join(work.file)).map_err(invalid)?;
    if !meta.is_file() || meta.len() != picture.len() as u64 ||
        crate::media::read_media_file(&db.directory, work.file).map_err(invalid)?.as_slice() != picture {
        return Err(INVALID.into());
    }
    Ok(())
}

pub fn validate(db: &Database) -> Result<(), String> {
    let conn = db.conn.lock().map_err(invalid)?;
    check_rows(&conn, db, false).map(|_| ())
}

pub fn seed(db: &Database) -> Result<(), String> {
    let mut conn = db.conn.lock().map_err(invalid)?;
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate).map_err(invalid)?;
    if !check_rows(&tx, db, true)?.is_empty() { return Ok(()); }
    let media = db.directory.join("media");
    if !fs::symlink_metadata(&media).map_err(invalid)?.is_dir() { return Err(INVALID.into()); }
    // A crash can leave a completed JPEG before the SQLite commit. Reuse only exact matches.
    for (work, picture) in WORKS.iter().zip(pictures()?) {
        match fs::symlink_metadata(db.directory.join(work.file)) {
            Ok(_) => check_picture(db, work, picture)?,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => (),
            Err(_) => return Err(INVALID.into()),
        }
    }
    for (work, picture) in WORKS.iter().zip(pictures()?) {
        let dest = db.directory.join(work.file);
        if !dest.try_exists().map_err(invalid)? {
            let mut temp = tempfile::NamedTempFile::new_in(&media).map_err(invalid)?;
            temp.write_all(picture).map_err(invalid)?;
            temp.persist_noclobber(dest).map_err(invalid)?;
        }
        tx.execute("INSERT INTO artworks
            (id,code,title,year,technique,support,width_cm,height_cm,image_path,created_at,updated_at)
            VALUES (?,?,?,'2026','Studio digitale','Carta',60,40,?,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)",
            params![work.id,work.code,work.titles[0],work.file]).map_err(invalid)?;
    }
    check_rows(&tx, db, false)?;
    tx.commit().map_err(invalid)
}

fn samples(db: &Database, change: Option<&str>) -> Result<Vec<Sample>, String> {
    let mut conn = db.conn.lock().map_err(invalid)?;
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate).map_err(invalid)?;
    let mut titles = check_rows(&tx, db, false)?;
    if let Some(id) = change {
        let index = WORKS.iter().position(|work| work.id == id).ok_or(INVALID)?;
        let work = &WORKS[index];
        let next = if titles[index] == work.titles[0] { work.titles[1] } else { work.titles[0] };
        tx.execute("UPDATE artworks SET title=?, updated_at=CURRENT_TIMESTAMP WHERE id=?",
            params![next,work.id]).map_err(invalid)?;
        titles[index] = next.to_owned();
    }
    tx.commit().map_err(invalid)?;
    Ok(WORKS.iter().zip(titles).zip(pictures()?).map(|((work,title), picture)| Sample {
        id: work.id, title, year: "2026", technique: "Studio digitale", support: "Carta",
        width_cm: 60, height_cm: 40, image: format!("data:image/jpeg;base64,{}", STANDARD.encode(picture)),
    }).collect())
}

#[tauri::command]
pub async fn lab_samples(session: String, auth: tauri::State<'_, AuctionSession>,
    db: tauri::State<'_, Database>) -> Result<Vec<Sample>, String> {
    crate::site_pilot::lab_access(&session, &auth, &db).await?;
    samples(&db, None)
}

#[tauri::command]
pub async fn lab_variation(session: String, artwork_id: String, auth: tauri::State<'_, AuctionSession>,
    db: tauri::State<'_, Database>) -> Result<Vec<Sample>, String> {
    crate::site_pilot::lab_access(&session, &auth, &db).await?;
    samples(&db, Some(&artwork_id))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::site_queue;

    #[test]
    fn only_synthetic_work_changes_and_the_real_queue_can_republish_it() {
        let home = tempfile::tempdir().unwrap();
        let db = crate::db::open(home.path().to_owned()).unwrap();
        seed(&db).unwrap();
        let before = samples(&db, None).unwrap();
        assert_eq!(before.len(), 2);
        assert_ne!(before[0].image, before[1].image);
        for sample in &before {
            let jpeg = STANDARD.decode(sample.image.strip_prefix("data:image/jpeg;base64,").unwrap()).unwrap();
            assert_eq!(image::load_from_memory(&jpeg).unwrap().width(), 720);
        }
        let scope = format!("{}:{}", site_queue::archive_id(&db).unwrap(), "1".repeat(64));
        site_queue::set(&db, &scope, before[0].id, Some(Default::default())).unwrap();
        let publish = site_queue::next(&db, &scope, &[]).unwrap().unwrap();
        site_queue::ack(&db, &scope, &publish).unwrap();
        assert!(samples(&db, Some("unknown")).is_err());
        samples(&db, Some(before[0].id)).unwrap();
        seed(&db).unwrap();
        let after = samples(&db, None).unwrap();
        assert_eq!(after[0].title, "Laguna II");
        assert_eq!(before[1].title, after[1].title);
        assert_eq!(site_queue::snapshot(&db, &scope).unwrap()[0].state, "pending-publish");
        let update = site_queue::next(&db, &scope, &[]).unwrap().unwrap();
        assert_eq!(publish.public_id, update.public_id);
        assert!(update.revision > publish.revision);
        assert!(update.body.unwrap().contains("Laguna II"));
        assert_eq!(samples(&db, Some(before[0].id)).unwrap()[0].title, "Laguna I");
    }

    #[test]
    fn existing_files_and_foreign_rows_are_never_overwritten() {
        let home = tempfile::tempdir().unwrap();
        let db = crate::db::open(home.path().to_owned()).unwrap();
        let file = db.directory.join(WORKS[0].file);
        fs::write(&file, b"existing").unwrap();
        assert!(seed(&db).is_err());
        assert_eq!(fs::read(file).unwrap(), b"existing");
        assert!(!db.directory.join(WORKS[1].file).exists());
        db.conn.lock().unwrap().execute_batch(
            "INSERT INTO artworks(id,code,title,created_at,updated_at) VALUES('other','X','Other','t','t')"
        ).unwrap();
        assert!(seed(&db).is_err());
        assert!(samples(&db, Some(WORKS[0].id)).is_err());
        assert_eq!(db.conn.lock().unwrap().query_row("SELECT title FROM artworks", [], |r| r.get::<_, String>(0)).unwrap(), "Other");
    }
}
