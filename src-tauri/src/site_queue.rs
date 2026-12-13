//! One desktop writer per catalog. All callers must first obtain a tester grant.
//! Every operation holds the archive mutex while it accesses a separate local
//! database. The archive backup never carries publication intent, and a restore
//! swaps the entire directory, invalidating both the link and in-flight work.
//! No key, source path, image bytes or full artwork record is saved here.

use crate::db::Database;
use base64::{engine::general_purpose::STANDARD, Engine as _};
use rusqlite::{params, Connection, OpenFlags, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use uuid::Uuid;

const FILE: &str = "site-pilot.sqlite";
const MAX_REVISION: i64 = 9_007_199_254_740_991;
const QUEUE_ERROR: &str = "site_queue_unavailable";
const LINK_CHANGED: &str = "site_link_changed";

#[derive(Default, Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Options {
    pub include_description: bool,
    pub include_gallery: bool,
    pub include_status: bool,
    pub include_translations: bool,
    pub include_price: bool,
    // Public membership is explicit per work and site. Older queue entries have no such field.
    #[serde(
        default,
        skip_serializing_if = "Vec::is_empty",
        deserialize_with = "collection_names"
    )]
    collections: Vec<String>,
}

fn collection_names<'de, D: serde::Deserializer<'de>>(de: D) -> Result<Vec<String>, D::Error> {
    let names = Vec::<String>::deserialize(de)?;
    if names.len() > 8 {
        return Err(serde::de::Error::custom("too many collections"));
    }
    for (index, name) in names.iter().enumerate() {
        if name.is_empty()
            || name.chars().count() > 80
            || name.trim_matches(|c: char| c.is_whitespace() || c == '\u{feff}') != name.as_str()
            || name
                .chars()
                .any(|c| c.is_control() || matches!(c, '\u{2028}' | '\u{2029}'))
            || names[..index].contains(name)
        {
            return Err(serde::de::Error::custom("invalid collection name"));
        }
    }
    Ok(names)
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Row {
    pub artwork_id: String,
    pub public_id: String,
    pub revision: i64,
    pub state: String,
    pub options: Options,
    pub visible: bool, // local intent only, not a server acknowledgement
    #[serde(skip)]
    fingerprint: String,
    #[serde(skip)]
    conflict_revision: i64,
}

pub struct Job {
    pub public_id: String,
    pub revision: i64,
    pub body: Option<String>,
}

fn storage_error(_: rusqlite::Error) -> String {
    QUEUE_ERROR.to_owned()
}
fn uuid() -> String {
    Uuid::new_v4().simple().to_string()
}
fn hex(value: &str, len: usize) -> bool {
    value.len() == len
        && value
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

// This connection is never kept open across a restore or network call.
fn open(db: &Database, create: bool) -> Result<Connection, String> {
    let path = db.directory.join(FILE);
    match std::fs::symlink_metadata(&path) {
        Ok(m) if m.file_type().is_file() => (),
        Err(e) if create && e.kind() == std::io::ErrorKind::NotFound => (),
        _ => return Err(QUEUE_ERROR.into()),
    }
    let mut flags = OpenFlags::SQLITE_OPEN_READ_WRITE;
    if create {
        flags |= OpenFlags::SQLITE_OPEN_CREATE;
    }
    Connection::open_with_flags(path, flags).map_err(storage_error)
}

fn identity(queue: &Connection) -> Result<String, String> {
    let id: String = queue
        .query_row("SELECT id FROM archive WHERE singleton=1", [], |r| r.get(0))
        .map_err(storage_error)?;
    if !hex(&id, 32) {
        return Err(QUEUE_ERROR.into());
    }
    Ok(id)
}

pub fn archive_id(db: &Database) -> Result<String, String> {
    let _archive = db.conn.lock().map_err(|_| QUEUE_ERROR)?;
    let mut queue = open(db, true)?;
    let tx = queue
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(storage_error)?;
    tx.execute_batch("
        CREATE TABLE IF NOT EXISTS archive (
            singleton INTEGER PRIMARY KEY CHECK(singleton=1), id TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS publications (
            scope TEXT NOT NULL, artwork TEXT NOT NULL, public_id TEXT NOT NULL UNIQUE,
            revision INTEGER NOT NULL CHECK(revision BETWEEN 1 AND 9007199254740991),
            visible INTEGER NOT NULL CHECK(visible IN (0,1)),
            state TEXT NOT NULL CHECK(state IN ('pending-publish','pending-remove','invalid','conflict','published','private')),
            options TEXT NOT NULL, fingerprint TEXT NOT NULL, conflict_revision INTEGER NOT NULL,
            PRIMARY KEY(scope,artwork)
        );").map_err(storage_error)?;
    tx.execute(
        "INSERT OR IGNORE INTO archive(singleton,id) VALUES(1,?)",
        [uuid()],
    )
    .map_err(storage_error)?;
    let id = identity(&tx)?;
    tx.commit().map_err(storage_error)?;
    Ok(id)
}

pub fn same_archive(db: &Database, expected: &str) -> Result<bool, String> {
    let _archive = db.conn.lock().map_err(|_| QUEUE_ERROR)?;
    Ok(identity(&open(db, false)?)? == expected)
}

pub(crate) fn with_queue<T>(
    db: &Database,
    scope: &str,
    action: impl FnOnce(&Connection, &Connection) -> Result<T, String>,
) -> Result<T, String> {
    let archive = db.conn.lock().map_err(|_| QUEUE_ERROR)?;
    let mut queue = open(db, false)?;
    let tx = queue
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(storage_error)?;
    let (id, key) = scope.split_once(':').ok_or(LINK_CHANGED)?;
    if !hex(key, 64) || identity(&tx)? != id {
        return Err(LINK_CHANGED.into());
    }
    let result = action(&archive, &tx)?;
    tx.commit().map_err(storage_error)?;
    Ok(result)
}

const COLUMNS: &str =
    "artwork,public_id,revision,visible,state,options,fingerprint,conflict_revision";

fn load(raw: &rusqlite::Row<'_>) -> rusqlite::Result<Row> {
    let public_id: String = raw.get(1)?;
    if !hex(&public_id, 32) {
        return Err(rusqlite::Error::InvalidQuery);
    }
    Ok(Row {
        artwork_id: raw.get(0)?,
        public_id,
        revision: raw.get(2)?,
        visible: raw.get(3)?,
        state: raw.get(4)?,
        options: serde_json::from_str(&raw.get::<_, String>(5)?)
            .map_err(|_| rusqlite::Error::InvalidQuery)?,
        fingerprint: raw.get(6)?,
        conflict_revision: raw.get(7)?,
    })
}

fn save(queue: &Connection, scope: &str, row: &Row) -> Result<(), String> {
    let options = serde_json::to_string(&row.options).map_err(|_| QUEUE_ERROR)?;
    queue.execute("
        INSERT INTO publications(scope,artwork,public_id,revision,visible,state,options,fingerprint,conflict_revision)
        VALUES(?,?,?,?,?,?,?,?,?)
        ON CONFLICT(scope,artwork) DO UPDATE SET
          revision=excluded.revision,visible=excluded.visible,state=excluded.state,options=excluded.options,
          fingerprint=excluded.fingerprint,conflict_revision=excluded.conflict_revision",
        params![scope,row.artwork_id,row.public_id,row.revision,row.visible,row.state,options,
                row.fingerprint,row.conflict_revision]).map_err(storage_error)?;
    Ok(())
}

fn advance(row: &mut Row) -> Result<(), String> {
    let previous = row.revision.max(row.conflict_revision);
    if !(0..MAX_REVISION).contains(&previous) {
        return Err("site_revision_exhausted".into());
    }
    row.revision = previous + 1;
    row.conflict_revision = 0;
    row.state = if row.visible {
        "pending-publish"
    } else {
        "pending-remove"
    }
    .into();
    Ok(())
}

// Fields are built individually from the local tables. Never serialize the
// archive model, raw imported records, private notes, or sales.
struct Projection {
    data: Value,
    files: Vec<(String, Option<String>)>,
}

impl Projection {
    fn fingerprint(&self) -> Result<String, String> {
        // Studio's media store is immutable: each change has its own file
        // name. Observe ordered references as well as the selected captions.
        let bytes = serde_json::to_vec(&(&self.data, &self.files)).map_err(|_| QUEUE_ERROR)?;
        Ok(format!("{:x}", Sha256::digest(bytes)))
    }

    // Descriptions in a local archive may reach 40,000 characters. Do not
    // send an oversized text or silently shorten the artist's words.
    fn check_descriptions(&self) -> Result<(), String> {
        let translated = self.data["translations"].as_array().into_iter().flatten();
        for item in std::iter::once(&self.data).chain(translated) {
            if item["description"]
                .as_str()
                .is_some_and(|value| value.chars().count() > 10_000)
            {
                return Err("site_description_too_long".into());
            }
        }
        Ok(())
    }
}

fn text(data: &mut Value, key: &str, s: Option<String>) {
    if let Some(value) = s.filter(|s| !s.trim().is_empty()) {
        data[key] = Value::String(value);
    }
}

fn projection(
    archive: &Connection,
    id: &str,
    options: &Options,
) -> Result<Option<Projection>, String> {
    let item = archive
        .query_row(
            "SELECT title,year,technique,support,width_cm,height_cm,depth_cm,image_path,
                description,status,fixed_price_cents FROM artworks WHERE id=?",
            [id],
            |r| {
                let mut data = json!({"title":r.get::<_, String>(0)?});
                for (column, name) in [(1, "year"), (2, "technique"), (3, "support")] {
                    text(&mut data, name, r.get(column)?);
                }
                for (column, name) in [(4, "widthCm"), (5, "heightCm"), (6, "depthCm")] {
                    if let Some(value) = r.get::<_, Option<f64>>(column)? {
                        data[name] = json!(value);
                    }
                }
                if options.include_description {
                    text(&mut data, "description", r.get(8)?);
                }
                if options.include_status {
                    let status: String = r.get(9)?;
                    data["status"] = json!(match status.as_str() {
                        "available" | "reserved" | "sold" => status.as_str(),
                        _ => "not_for_sale",
                    });
                }
                if options.include_price {
                    if let Some(cents) = r.get::<_, Option<i64>>(10)? {
                        data["priceCents"] = json!(cents);
                        data["currency"] = json!("EUR");
                    }
                }
                let cover = r.get::<_, Option<String>>(7)?.unwrap_or_default();
                Ok(Projection {
                    data,
                    files: vec![(cover, None)],
                })
            },
        )
        .optional()
        .map_err(storage_error)?;
    let Some(mut result) = item else {
        return Ok(None);
    };
    if !options.collections.is_empty() {
        result.data["collections"] = json!(options.collections);
    }
    if options.include_gallery {
        let mut stmt = archive.prepare(
            "SELECT image_path,caption FROM artwork_images WHERE artwork_id=? ORDER BY sort_order,id LIMIT 5"
        ).map_err(storage_error)?;
        let items = stmt
            .query_map([id], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?))
            })
            .map_err(storage_error)?;
        for item in items {
            result.files.push(item.map_err(storage_error)?);
        }
    }
    if options.include_translations {
        let mut stmt = archive
            .prepare(
                "SELECT 'en' AS language,title_en,description_en FROM artworks WHERE id=?1
             UNION ALL SELECT language,title,description FROM artwork_translations
             WHERE artwork_id=?1 AND language <> 'en' ORDER BY 1",
            )
            .map_err(storage_error)?;
        let translations = stmt
            .query_map([id], |r| {
                let mut translation = json!({});
                text(&mut translation, "title", r.get(1)?);
                if options.include_description {
                    text(&mut translation, "description", r.get(2)?);
                }
                if translation == json!({}) {
                    return Ok(None);
                }
                translation["language"] = Value::String(r.get(0)?);
                Ok(Some(translation))
            })
            .map_err(storage_error)?;
        let mut values = Vec::new();
        for item in translations {
            if let Some(value) = item.map_err(storage_error)? {
                values.push(value);
            }
            if values.len() == 20 {
                break;
            }
        }
        if !values.is_empty() {
            result.data["translations"] = Value::Array(values);
        }
    }
    Ok(Some(result))
}

/// Explicit consent binds the local artwork to an opaque, stable public ID.
/// Calling set again after a 409 explicitly chooses the local version.
pub fn set(
    db: &Database,
    scope: &str,
    artwork_id: &str,
    options: Option<Options>,
) -> Result<(), String> {
    with_queue(db, scope, |archive, queue| {
        let existing = queue
            .query_row(
                &format!("SELECT {COLUMNS} FROM publications WHERE scope=? AND artwork=?"),
                params![scope, artwork_id],
                load,
            )
            .optional()
            .map_err(storage_error)?;
        if existing.is_none() && options.is_none() {
            return Ok(());
        }
        let mut row = existing.unwrap_or_else(|| Row {
            artwork_id: artwork_id.into(),
            public_id: uuid(),
            revision: 0,
            state: "private".into(),
            visible: false,
            options: Options::default(),
            fingerprint: String::new(),
            conflict_revision: 0,
        });
        row.visible = options.is_some();
        if let Some(opts) = options {
            let selected = projection(archive, artwork_id, &opts)?.ok_or("artwork_not_found")?;
            row.options = opts;
            row.fingerprint = selected.fingerprint()?;
        } else {
            row.options.collections.clear();
            row.fingerprint.clear();
        }
        advance(&mut row)?;
        save(queue, scope, &row)
    })
}

// Every sweep derives changes from the current archive. Even if the process
// stopped after an edit or deletion, the next sweep observes the difference.
// Conflicts require a deliberate choice, never an automatic overwrite.
fn reconcile(
    archive: &Connection,
    queue: &Connection,
    scope: &str,
    row: &mut Row,
) -> Result<Option<Projection>, String> {
    if !row.visible || row.state == "conflict" {
        return Ok(None);
    }
    let selected = projection(archive, &row.artwork_id, &row.options)?;
    let fingerprint = match &selected {
        Some(item) => item.fingerprint()?,
        None => {
            row.visible = false;
            row.options.collections.clear();
            String::new()
        }
    };
    if row.fingerprint != fingerprint {
        row.fingerprint = fingerprint;
        advance(row)?;
        save(queue, scope, row)?;
    }
    Ok(selected)
}

pub fn snapshot(db: &Database, scope: &str) -> Result<Vec<Row>, String> {
    with_queue(db, scope, |archive, queue| {
        let mut stmt = queue
            .prepare(&format!(
                "SELECT {COLUMNS} FROM publications WHERE scope=? ORDER BY artwork"
            ))
            .map_err(storage_error)?;
        let mut rows = stmt
            .query_map([scope], load)
            .map_err(storage_error)?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(storage_error)?;
        for row in &mut rows {
            reconcile(archive, queue, scope, row)?;
        }
        Ok(rows)
    })
}

/// Called inside with_queue while the archive lock and the journal transaction
/// are held. Compare the current projection without scheduling a publication.
#[cfg(not(feature = "site-lab"))]
pub(crate) fn review_artwork(
    archive: &Connection,
    queue: &Connection,
    scope: &str,
    public_id: &str,
    revision: i64,
    original_unit: Option<i64>,
) -> Result<String, String> {
    const CHANGED: &str = "review_changed";
    if queue.is_autocommit() || !hex(public_id, 32) || !(1..=MAX_REVISION).contains(&revision) {
        return Err(CHANGED.into());
    }
    let mut statement = queue
        .prepare(&format!(
            "SELECT {COLUMNS} FROM publications WHERE scope=? AND public_id=? LIMIT 2"
        ))
        .map_err(storage_error)?;
    let rows = statement
        .query_map(params![scope, public_id], load)
        .map_err(storage_error)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(storage_error)?;
    let [row] = rows.as_slice() else {
        return Err(CHANGED.into());
    };
    if !row.visible || row.state != "published" || row.conflict_revision != 0
        || row.revision != revision
    {
        return Err(CHANGED.into());
    }
    let current = projection(archive, &row.artwork_id, &row.options)?.ok_or(CHANGED)?;
    if current.fingerprint()? != row.fingerprint {
        return Err(CHANGED.into());
    }
    // A print identifies its source only. A unique work must still be for
    // sale at the agreed price, even if the local status and sales disagree.
    if let Some(unit) = original_unit {
        if unit <= 0 || !row.options.include_status || !row.options.include_price
            || current.data["status"] != "available"
            || current.data["priceCents"].as_i64() != Some(unit)
        {
            return Err(CHANGED.into());
        }
        let sold: bool = archive
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM sales WHERE artwork_id=? AND current_sale=1)",
                [&row.artwork_id],
                |r| r.get(0),
            )
            .map_err(storage_error)?;
        if sold {
            return Err(CHANGED.into());
        }
    }
    Ok(row.artwork_id.clone())
}

// On a manual re-link, never guess ownership by title, filename or local ID.
// Unknown remote records require recovery. Known changes require a decision.
pub fn check_inventory(
    db: &Database,
    scope: &str,
    mut live: std::collections::BTreeMap<String, i64>,
) -> Result<(), String> {
    with_queue(db, scope, |_, queue| {
        let mut stmt = queue
            .prepare(&format!("SELECT {COLUMNS} FROM publications WHERE scope=?"))
            .map_err(storage_error)?;
        let rows = stmt
            .query_map([scope], load)
            .map_err(storage_error)?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(storage_error)?;
        for mut row in rows {
            let remote = live.remove(&row.public_id);
            let diverged = match row.state.as_str() {
                "published" => remote != Some(row.revision),
                "private" => remote.is_some(),
                _ => remote.is_some_and(|n| n > row.revision),
            };
            if diverged {
                row.state = "conflict".into();
                row.conflict_revision = row.conflict_revision.max(remote.unwrap_or(0));
                save(queue, scope, &row)?;
            }
        }
        if !live.is_empty() {
            return Err("site_recovery".into());
        }
        Ok(())
    })
}

// Queue rows carry no paths. Read only the files referenced by a selected
// artwork. Re-encode from pixels on the local device, dropping EXIF and GPS.
fn encode(db: &Database, mut projection: Projection) -> Result<String, String> {
    projection.check_descriptions()?;
    let mut photos = Vec::new();
    for (path, caption) in projection.files {
        let original = crate::media::read_media_file(&db.directory, &path)?;
        let mut jpeg = None;
        for (quality, side) in [(86, 2000), (76, 1800), (64, 1400), (55, 1000)] {
            let picture =
                crate::imaging::export(&original, false, quality, Some(side), Some(side))?;
            if picture.bytes.len() <= 1_572_864 {
                jpeg = Some(STANDARD.encode(picture.bytes));
                break;
            }
        }
        let mut photo = json!({"jpeg": jpeg.ok_or("site_image_too_large")?});
        text(&mut photo, "caption", caption);
        photos.push(photo);
    }
    projection.data["photos"] = Value::Array(photos);
    let body = serde_json::to_string(&projection.data).map_err(|_| QUEUE_ERROR)?;
    if body.len() > 14 * 1024 * 1024 {
        return Err("site_body_too_large".into());
    }
    Ok(body)
}

fn matches_job(row: &Row, job: &Job) -> bool {
    row.public_id == job.public_id
        && row.revision == job.revision
        && row.visible == job.body.is_some()
        && row.state
            == if row.visible {
                "pending-publish"
            } else {
                "pending-remove"
            }
}

/// Apply only to the exact revision. A local edit during encoding or a
/// delayed reply after withdrawal must not mark the newer intent as sent.
fn if_current(
    db: &Database,
    scope: &str,
    job: &Job,
    change: Option<(&str, i64)>,
) -> Result<bool, String> {
    with_queue(db, scope, |archive, queue| {
        let found = queue
            .query_row(
                &format!("SELECT {COLUMNS} FROM publications WHERE scope=? AND public_id=?"),
                params![scope, job.public_id],
                load,
            )
            .optional()
            .map_err(storage_error)?;
        let Some(mut row) = found else {
            return Ok(false);
        };
        reconcile(archive, queue, scope, &mut row)?;
        if !matches_job(&row, job) {
            return Ok(false);
        }
        if let Some((state, remote)) = change {
            row.state = state.into();
            row.conflict_revision = remote;
            save(queue, scope, &row)?;
        }
        Ok(true)
    })
}

pub fn current(db: &Database, scope: &str, job: &Job) -> Result<bool, String> {
    if_current(db, scope, job, None)
}

pub fn ack(db: &Database, scope: &str, job: &Job) -> Result<(), String> {
    let state = if job.body.is_some() {
        "published"
    } else {
        "private"
    };
    if_current(db, scope, job, Some((state, 0))).map(|_| ())
}

pub fn conflict(db: &Database, scope: &str, job: &Job, remote: i64) -> Result<(), String> {
    if !(1..=MAX_REVISION).contains(&remote) {
        return Err("site_invalid_response".into());
    }
    if_current(db, scope, job, Some(("conflict", remote))).map(|_| ())
}

pub fn invalid(db: &Database, scope: &str, job: &Job) -> Result<(), String> {
    if_current(db, scope, job, Some(("invalid", 0))).map(|_| ())
}

/// Call snapshot once before each batch to discover edits to already published
/// items. Withdrawals precede uploads. A bad image cannot block another item.
pub fn next(db: &Database, scope: &str, skip: &[String]) -> Result<Option<Job>, String> {
    loop {
        let candidate = with_queue(db, scope, |archive, queue| {
            let mut stmt = queue
                .prepare(&format!(
                    "SELECT {COLUMNS} FROM publications
                 WHERE scope=? AND state IN ('pending-remove','pending-publish')
                 ORDER BY visible, rowid"
                ))
                .map_err(storage_error)?;
            let mut candidates = stmt.query_map([scope], load).map_err(storage_error)?;
            let first = candidates
                .find(|result| match result {
                    Ok(row) => !skip.contains(&row.public_id),
                    Err(_) => true,
                })
                .transpose()
                .map_err(storage_error)?;
            drop(candidates);
            let Some(mut row) = first else {
                return Ok(None);
            };
            let selected = reconcile(archive, queue, scope, &mut row)?;
            Ok(Some((row, selected)))
        })?;
        let Some((row, selected)) = candidate else {
            return Ok(None);
        };
        let mut job = Job {
            public_id: row.public_id,
            revision: row.revision,
            body: None,
        };
        if let Some(item) = selected {
            job.body = match encode(db, item) {
                Ok(body) => Some(body),
                Err(_) => {
                    // Mark as a PUT for the intent check, but never return an
                    // empty body for transport or expose the failing path.
                    job.body = Some(String::new());
                    invalid(db, scope, &job)?;
                    continue;
                }
            };
        }
        if current(db, scope, &job)? {
            return Ok(Some(job));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture() -> (tempfile::TempDir, Database, String) {
        let root = tempfile::tempdir().unwrap();
        let db = crate::db::open(root.path().join("active")).unwrap();
        db.conn.lock().unwrap().execute_batch("
            INSERT INTO artworks(id,code,title,year,technique,support,width_cm,height_cm,depth_cm,
                 image_path,status,description,location,title_en,description_en,fixed_price_cents,created_at,updated_at)
            VALUES('local-1','private-code','Luce','2026','Olio','Tela',21.5,30,2,
                 'media/cover.jpg','available','Descrizione','private-location','Light','Text',34000,'t','t');
            INSERT INTO artwork_translations(artwork_id,language,title,description)
            VALUES('local-1','de','Licht','Beschreibung'),('local-1','fr',NULL,'Texte');
            INSERT INTO artwork_images(id,artwork_id,image_path,caption,created_at,sort_order)
            VALUES('photo-1','local-1','media/detail.jpg','Dettaglio','t',1);
        ").unwrap();
        let image = image::RgbImage::from_pixel(24, 10, image::Rgb([110, 60, 20]));
        let mut bytes = Vec::new();
        image::codecs::jpeg::JpegEncoder::new_with_quality(&mut bytes, 90)
            .encode_image(&image)
            .unwrap();
        let mut marked = vec![0xff, 0xd8, 0xff, 0xe1];
        let exif = b"Exif\0\0GPS-SECRET";
        marked.extend_from_slice(&((exif.len() + 2) as u16).to_be_bytes());
        marked.extend_from_slice(exif);
        marked.extend_from_slice(&bytes[2..]);
        for path in ["media/cover.jpg", "media/detail.jpg"] {
            std::fs::write(db.directory.join(path), &marked).unwrap();
        }
        let scope = format!("{}:{}", archive_id(&db).unwrap(), "a".repeat(64));
        (root, db, scope)
    }

    fn first(db: &Database, scope: &str) -> Job {
        next(db, scope, &[]).unwrap().expect("pending change")
    }

    fn state(db: &Database, scope: &str) -> Row {
        snapshot(db, scope).unwrap().remove(0)
    }

    #[cfg(not(feature = "site-lab"))]
    #[test]
    fn journal_requires_the_exact_confirmed_publication_without_modifying_it() {
        let (_root, db, scope) = fixture();
        let other = format!("{}:{}", archive_id(&db).unwrap(), "b".repeat(64));
        set(&db, &scope, "local-1", Some(Options::default())).unwrap();
        let initial = first(&db, &scope);
        let check = |site: &str, rev: i64, unit: Option<i64>| {
            with_queue(&db, site, |archive, queue| {
                review_artwork(archive, queue, site, &initial.public_id, rev, unit)
            })
        };
        assert_eq!(check(&scope, 1, None).unwrap_err(), "review_changed");
        ack(&db, &scope, &initial).unwrap();
        assert_eq!(check(&scope, 1, None).unwrap(), "local-1");
        assert_eq!(check(&scope, 1, Some(34000)).unwrap_err(), "review_changed");
        assert_eq!(check(&other, 1, None).unwrap_err(), "review_changed");
        assert_eq!(check(&scope, 2, None).unwrap_err(), "review_changed");
        db.conn.lock().unwrap().execute("UPDATE artworks SET title='Edited'", []).unwrap();
        assert_eq!(check(&scope, 1, None).unwrap_err(), "review_changed");
        // Reverting before any sync should leave the acknowledged revision valid.
        db.conn.lock().unwrap().execute("UPDATE artworks SET title='Luce', location='Moved'", []).unwrap();
        assert_eq!(check(&scope, 1, None).unwrap(), "local-1");
        with_queue(&db, &scope, |archive, queue| {
            // Simulate an old or damaged queue missing the public ID constraint.
            queue.execute_batch(
                "CREATE TEMP TABLE publications AS SELECT * FROM main.publications
                    UNION ALL SELECT * FROM main.publications;"
            ).unwrap();
            assert_eq!(
                review_artwork(archive, queue, &scope, &initial.public_id, 1, None).unwrap_err(),
                "review_changed"
            );
            Ok(())
        }).unwrap();
        set(&db, &scope, "local-1", None).unwrap();
        assert_eq!(check(&scope, 1, None).unwrap_err(), "review_changed");
        assert_eq!(check(&scope, 2, None).unwrap_err(), "review_changed");
    }

    #[cfg(not(feature = "site-lab"))]
    #[test]
    fn journal_rechecks_original_price_availability_and_current_sale_but_keeps_prints_independent() {
        let (_root, db, scope) = fixture();
        let opts = Options {
            include_price: true,
            include_status: true,
            ..Options::default()
        };
        set(&db, &scope, "local-1", Some(opts)).unwrap();
        let initial = first(&db, &scope);
        ack(&db, &scope, &initial).unwrap();
        let check = |job: &Job, unit: Option<i64>| {
            with_queue(&db, &scope, |archive, queue| {
                review_artwork(archive, queue, &scope, &job.public_id, job.revision, unit)
            })
        };
        assert_eq!(check(&initial, Some(34000)).unwrap(), "local-1");
        assert_eq!(check(&initial, Some(33999)).unwrap_err(), "review_changed");
        db.conn.lock().unwrap().execute_batch("
            INSERT INTO collectors(id,name,created_at,updated_at) VALUES('c','Sample','t','t');
            INSERT INTO sales(id,artwork_id,collector_id,amount_cents,sold_at,created_at)
            VALUES('s','local-1','c',34000,'2026-01-01','t');
        ").unwrap();
        assert_eq!(check(&initial, Some(34000)).unwrap_err(), "review_changed");
        assert_eq!(check(&initial, None).unwrap(), "local-1");
        db.conn.lock().unwrap().execute("UPDATE sales SET current_sale=0", []).unwrap();
        assert_eq!(check(&initial, Some(34000)).unwrap(), "local-1");
        db.conn.lock().unwrap().execute("UPDATE artworks SET status='sold'", []).unwrap();
        assert_eq!(check(&initial, None).unwrap_err(), "review_changed");
        snapshot(&db, &scope).unwrap();
        let sold = first(&db, &scope);
        ack(&db, &scope, &sold).unwrap();
        assert_eq!(check(&sold, Some(34000)).unwrap_err(), "review_changed");
        assert_eq!(check(&sold, None).unwrap(), "local-1");
    }

    #[test]
    fn public_collections_are_optional_and_validated_on_both_input_and_reload() {
        let mut raw = serde_json::to_value(Options::default()).unwrap();
        assert!(raw.get("collections").is_none());
        let legacy: Options = serde_json::from_value(raw.clone()).unwrap();
        assert!(legacy.collections.is_empty());
        for invalid in [
            Value::Null,
            json!("string"),
            json!([""]),
            json!(["Dipinti", "Dipinti"]),
            json!([" Roma"]),
            json!(["Luce\u{feff}"]),
            json!(["a\u{0085}b"]),
            json!(["a\u{2028}b"]),
            json!(["a\nb"]),
            json!(["🌊".repeat(81)]),
            json!(["1", "2", "3", "4", "5", "6", "7", "8", "9"]),
        ] {
            raw["collections"] = invalid;
            assert!(serde_json::from_value::<Options>(raw.clone()).is_err());
        }
        raw["collections"] = json!(["🌊".repeat(80), "Luce", "luce"]);
        assert!(serde_json::from_value::<Options>(raw).is_ok());
    }

    #[test]
    fn collection_changes_survive_retry_and_clear_without_withdrawing_the_work() {
        let (root, db, scope) = fixture();
        let options = Options {
            collections: vec!["Cieli".into(), "Estate".into()],
            ..Options::default()
        };
        set(&db, &scope, "local-1", Some(options)).unwrap();
        let initial = first(&db, &scope);
        let body: Value = serde_json::from_str(initial.body.as_ref().unwrap()).unwrap();
        assert_eq!(body["collections"], json!(["Cieli", "Estate"]));
        drop(db);
        let db = crate::db::open(root.path().join("active")).unwrap();
        let retry = first(&db, &scope);
        assert_eq!(retry.revision, initial.revision);
        assert_eq!(retry.body, initial.body);
        set(&db, &scope, "local-1", Some(Options::default())).unwrap();
        ack(&db, &scope, &initial).unwrap();
        let cleared = first(&db, &scope);
        assert_eq!(initial.public_id, cleared.public_id);
        assert!(cleared.revision > initial.revision);
        let data: Value = serde_json::from_str(cleared.body.as_ref().unwrap()).unwrap();
        assert!(data.get("collections").is_none());
        ack(&db, &scope, &cleared).unwrap();
        assert_eq!(state(&db, &scope).state, "published");
    }

    #[test]
    fn connecting_after_loss_of_the_queue_never_claims_existing_public_works() {
        let (_root, db, scope) = fixture();
        let remote = std::collections::BTreeMap::from([("b".repeat(32), 8)]);
        assert_eq!(
            check_inventory(&db, &scope, remote).unwrap_err(),
            "site_recovery"
        );
        assert!(snapshot(&db, &scope).unwrap().is_empty());
        set(&db, &scope, "local-1", Some(Options::default())).unwrap();
        let job = first(&db, &scope);
        ack(&db, &scope, &job).unwrap();
        let known = std::collections::BTreeMap::from([(job.public_id.clone(), job.revision)]);
        check_inventory(&db, &scope, known).unwrap();
        assert_eq!(state(&db, &scope).state, "published");
        check_inventory(&db, &scope, Default::default()).unwrap();
        assert_eq!(state(&db, &scope).state, "conflict");
        assert!(next(&db, &scope, &[]).unwrap().is_none());
        set(&db, &scope, "local-1", None).unwrap();
        let removal = first(&db, &scope);
        ack(&db, &scope, &removal).unwrap();
        check_inventory(&db, &scope, [(job.public_id, 81)].into()).unwrap();
        assert_eq!(state(&db, &scope).state, "conflict");
        set(&db, &scope, "local-1", None).unwrap();
        assert_eq!(first(&db, &scope).revision, 82);
    }

    #[test]
    fn only_public_fields_and_freshly_encoded_pixels_can_leave_the_archive() {
        let (_root, db, scope) = fixture();
        set(&db, &scope, "local-1", Some(Options::default())).unwrap();
        let job = first(&db, &scope);
        assert!(hex(&job.public_id, 32));
        let body = job.body.as_ref().unwrap();
        assert!(
            !body.contains("private-") && !body.contains("media/") && !body.contains("local-1")
        );
        let mut data: Value = serde_json::from_str(body).unwrap();
        let pictures = data.as_object_mut().unwrap().remove("photos").unwrap();
        assert_eq!(pictures.as_array().unwrap().len(), 1);
        let encoded = STANDARD
            .decode(pictures[0]["jpeg"].as_str().unwrap())
            .unwrap();
        assert!(image::load_from_memory(&encoded).is_ok());
        assert!(!encoded.windows(10).any(|w| w == b"GPS-SECRET"));
        assert_eq!(
            data,
            json!({
                "title":"Luce", "year":"2026", "technique":"Olio", "support":"Tela",
                "widthCm":21.5, "heightCm":30.0, "depthCm":2.0
            })
        );
        let mut options = Options {
            include_translations: true,
            ..Options::default()
        };
        set(&db, &scope, "local-1", Some(options.clone())).unwrap();
        let titles: Value = serde_json::from_str(&first(&db, &scope).body.unwrap()).unwrap();
        assert_eq!(
            titles["translations"],
            json!([
                {"language":"de","title":"Licht"}, {"language":"en","title":"Light"}
            ])
        );
        options.include_description = true;
        options.include_price = true;
        options.include_gallery = true;
        options.include_status = true;
        set(&db, &scope, "local-1", Some(options)).unwrap();
        let full: Value = serde_json::from_str(&first(&db, &scope).body.unwrap()).unwrap();
        assert_eq!(full["priceCents"], 34000);
        assert_eq!(full["currency"], "EUR");
        assert_eq!(full["description"], "Descrizione");
        assert_eq!(full["status"], "available");
        assert_eq!(
            full["translations"][2],
            json!({"language":"fr","description":"Texte"})
        );
        assert_eq!(full["photos"][1]["caption"], "Dettaglio");
    }

    #[test]
    fn latest_consent_survives_restart_and_late_replies_cannot_discard_it() {
        let (root, db, scope) = fixture();
        set(&db, &scope, "local-1", Some(Options::default())).unwrap();
        let publish = first(&db, &scope);
        let replay = first(&db, &scope);
        assert_eq!(publish.revision, replay.revision);
        assert_eq!(publish.body, replay.body);
        set(&db, &scope, "local-1", None).unwrap();
        assert!(!current(&db, &scope, &publish).unwrap());
        ack(&db, &scope, &publish).unwrap();
        drop(db);
        let db = crate::db::open(root.path().join("active")).unwrap();
        assert_eq!(state(&db, &scope).state, "pending-remove");
        let remove = first(&db, &scope);
        assert!(remove.body.is_none());
        assert_eq!(remove.public_id, publish.public_id);
        assert!(remove.revision > publish.revision);
        ack(&db, &scope, &remove).unwrap();
        assert_eq!(state(&db, &scope).state, "private");
        assert!(next(&db, &scope, &[]).unwrap().is_none());
    }

    #[test]
    fn edits_gallery_sale_and_deletion_are_reconciled_without_archiving_payloads() {
        let (_root, db, scope) = fixture();
        let options = Options {
            include_gallery: true,
            include_status: true,
            ..Options::default()
        };
        set(&db, &scope, "local-1", Some(options)).unwrap();
        let initial = first(&db, &scope);
        ack(&db, &scope, &initial).unwrap();
        db.conn
            .lock()
            .unwrap()
            .execute(
                "UPDATE artworks SET location='private-other',description='private-other'",
                [],
            )
            .unwrap();
        assert_eq!(state(&db, &scope).state, "published");
        db.conn
            .lock()
            .unwrap()
            .execute("UPDATE artwork_images SET caption='Lato'", [])
            .unwrap();
        assert_eq!(state(&db, &scope).state, "pending-publish");
        let gallery = first(&db, &scope);
        assert!(gallery.body.as_ref().unwrap().contains("Lato"));
        db.conn
            .lock()
            .unwrap()
            .execute("UPDATE artworks SET status='sold',title='Luce II'", [])
            .unwrap();
        ack(&db, &scope, &gallery).unwrap();
        let sold = first(&db, &scope);
        assert!(sold.revision > gallery.revision);
        let body = sold.body.as_ref().unwrap();
        assert!(
            body.contains("sold") && body.contains("Luce II") && !body.contains("private-other")
        );
        ack(&db, &scope, &sold).unwrap();
        db.conn
            .lock()
            .unwrap()
            .execute("DELETE FROM artworks", [])
            .unwrap();
        assert_eq!(state(&db, &scope).state, "pending-remove");
        assert!(first(&db, &scope).body.is_none());
    }

    #[test]
    fn conflicts_require_explicit_action_and_are_scoped_per_account_and_site() {
        let (_root, db, scope) = fixture();
        let other = format!("{}:{}", archive_id(&db).unwrap(), "b".repeat(64));
        set(&db, &scope, "local-1", Some(Options::default())).unwrap();
        let publish = first(&db, &scope);
        assert!(snapshot(&db, &other).unwrap().is_empty());
        assert!(!current(&db, &other, &publish).unwrap());
        conflict(&db, &scope, &publish, 12).unwrap();
        db.conn
            .lock()
            .unwrap()
            .execute("UPDATE artworks SET title='Altro'", [])
            .unwrap();
        assert_eq!(state(&db, &scope).state, "conflict");
        assert!(next(&db, &scope, &[]).unwrap().is_none());
        set(&db, &scope, "local-1", None).unwrap();
        assert_eq!(first(&db, &scope).revision, 13);
        set(&db, &other, "local-1", Some(Options::default())).unwrap();
        let second = first(&db, &other);
        assert_ne!(publish.public_id, second.public_id);
        assert_eq!(second.revision, 1);
        assert!(next(&db, &other, &[second.public_id]).unwrap().is_none());
    }

    #[test]
    fn bad_media_stays_local_and_does_not_starve_other_work() {
        let (_root, db, scope) = fixture();
        db.conn
            .lock()
            .unwrap()
            .execute_batch(
                "
            INSERT INTO artworks(id,code,title,image_path,created_at,updated_at)
            VALUES('missing','M','No cover','../unsafe.jpg','t','t');
        ",
            )
            .unwrap();
        for id in ["missing", "local-1"] {
            set(&db, &scope, id, Some(Options::default())).unwrap();
        }
        let good = first(&db, &scope);
        assert!(good.body.as_ref().unwrap().contains("Luce"));
        let rows = snapshot(&db, &scope).unwrap();
        assert_eq!(
            rows.iter()
                .find(|r| r.artwork_id == "missing")
                .unwrap()
                .state,
            "invalid"
        );
        set(&db, &scope, "missing", None).unwrap();
        assert!(
            first(&db, &scope).body.is_none(),
            "withdrawals have priority"
        );
    }

    #[test]
    fn oversized_selected_description_is_held_until_edited() {
        let (_root, db, scope) = fixture();
        let options = Options {
            include_description: true,
            include_translations: true,
            ..Options::default()
        };
        db.conn
            .lock()
            .unwrap()
            .execute("UPDATE artworks SET description_en=?", ["è".repeat(10_001)])
            .unwrap();
        set(&db, &scope, "local-1", Some(options)).unwrap();
        assert!(next(&db, &scope, &[]).unwrap().is_none());
        let waiting = state(&db, &scope);
        assert_eq!(waiting.state, "invalid");
        assert!(waiting.visible);
        db.conn
            .lock()
            .unwrap()
            .execute("UPDATE artworks SET description_en=?", ["è".repeat(10_000)])
            .unwrap();
        assert_eq!(state(&db, &scope).state, "pending-publish");
        let retry = first(&db, &scope);
        assert_eq!(retry.revision, waiting.revision + 1);
        assert!(retry.body.unwrap().contains(&"è".repeat(10_000)));
    }

    #[test]
    fn backup_and_restore_never_transfer_scheduled_publications() {
        let (root, db, scope) = fixture();
        set(&db, &scope, "local-1", Some(Options::default())).unwrap();
        let original = first(&db, &scope);
        let backup = crate::backup::create_backup_core(&db, root.path()).unwrap();
        let folder = std::path::Path::new(&backup.directory);
        assert!(!folder.join(FILE).exists());
        crate::backup::restore_backup_core(&db, folder).unwrap();
        let after = format!("{}:{}", archive_id(&db).unwrap(), "a".repeat(64));
        assert_ne!(scope, after);
        assert!(current(&db, &scope, &original).is_err());
        assert!(snapshot(&db, &after).unwrap().is_empty());
    }
}
