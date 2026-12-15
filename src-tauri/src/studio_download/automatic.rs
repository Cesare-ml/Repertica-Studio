use super::{action, assets, body, read_json, retired_cover, save_linked_work, save_linked_work_with_assets,
    save_online_details, Action, Cover, Sha256, Digest, Work, MAX_COVER_BYTES, TABLE};
use crate::{
    auction_online::{self, AuctionSession, Endpoints},
    commands,
    db::Database, media,
    models::Artwork,
};
use reqwest::Client;
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::State;
use uuid::Uuid;

const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS studio_archive_preferences (
    singleton INTEGER PRIMARY KEY CHECK(singleton=1), receive INTEGER NOT NULL,
    revision TEXT NOT NULL, account_id INTEGER, owner_id INTEGER
);
CREATE TABLE IF NOT EXISTS studio_archive_reviews (
    owner_id INTEGER NOT NULL, online_id INTEGER NOT NULL,
    local_id TEXT NOT NULL REFERENCES artworks(id) ON DELETE CASCADE,
    remote TEXT NOT NULL, digest TEXT NOT NULL, local_stamp TEXT NOT NULL, local_image TEXT,
    already_linked INTEGER NOT NULL, PRIMARY KEY(owner_id,online_id)
);
CREATE TABLE IF NOT EXISTS studio_archive_versions (
    owner_id INTEGER NOT NULL, online_id INTEGER NOT NULL,
    cover_version TEXT, local_choices INTEGER NOT NULL,
    PRIMARY KEY(owner_id,online_id),
    FOREIGN KEY(owner_id,online_id) REFERENCES studio_online_downloads(owner_id,online_id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED
);";

#[derive(Default)]
pub(crate) struct ArchiveSync(tokio::sync::Mutex<()>);

struct Preferences {
    receive: bool,
    revision: String,
    account: Option<i64>,
    owner: Option<i64>,
}

fn preferences(conn: &Connection) -> Result<Option<Preferences>, String> {
    conn.query_row(
        "SELECT receive,revision,account_id,owner_id FROM studio_archive_preferences WHERE singleton=1",
        [],
        |r| Ok(Preferences { receive: r.get(0)?, revision: r.get(1)?, account: r.get(2)?, owner: r.get(3)? }),
    ).optional().map_err(db_error)
}

/// The online account an archive receives works from, read without changing that archive.
pub(crate) fn bound_account(directory: &std::path::Path) -> Option<i64> {
    let conn = Connection::open_with_flags(directory.join("repertica.sqlite"), rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY).ok()?;
    preferences(&conn).ok()??.account
}

fn db_error(_: rusqlite::Error) -> String {
    "archive_unavailable".into()
}

pub(crate) fn initialize(conn: &Connection) -> Result<(), String> {
    conn.execute_batch(TABLE).map_err(db_error)?;
    conn.execute_batch(assets::TABLE).map_err(db_error)?;
    conn.execute_batch(SCHEMA).map_err(db_error)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ArchiveState {
    receive: Option<bool>,
    linked_ids: Vec<String>,
    reviews: Vec<ReviewSummary>,
    changed: usize,
    issue: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ReviewSummary {
    online_id: i64,
    local_title: String,
    online_title: String,
}

fn state(conn: &Connection, visible: bool, changed: usize, issue: Option<String>) -> Result<ArchiveState, String> {
    let prefs = preferences(conn)?;
    let mut result = ArchiveState {
        receive: prefs.as_ref().map(|p| p.receive),
        linked_ids: Vec::new(), reviews: Vec::new(), changed, issue,
    };
    let Some(owner) = prefs.filter(|p| p.receive).and_then(|p| p.owner) else { return Ok(result) };
    if visible {
        let mut linked = conn.prepare("SELECT artwork_id FROM studio_online_downloads WHERE owner_id=?1").map_err(db_error)?;
        result.linked_ids = linked.query_map([owner], |r| r.get(0)).map_err(db_error)?
            .collect::<Result<Vec<_>, _>>().map_err(db_error)?;
        let mut reviews = conn.prepare("SELECT r.online_id,a.title,json_extract(r.remote,'$.titolo')
            FROM studio_archive_reviews r JOIN artworks a ON a.id=r.local_id WHERE r.owner_id=?1 ORDER BY r.online_id DESC")
            .map_err(db_error)?;
        result.reviews = reviews.query_map([owner], |r| Ok(ReviewSummary {
            online_id: r.get(0)?, local_title: r.get(1)?, online_title: r.get(2)?,
        })).map_err(db_error)?.collect::<Result<Vec<_>, _>>().map_err(db_error)?;
    }
    Ok(result)
}

#[tauri::command]
pub(crate) fn archive_receive_preference(db: State<'_, Database>) -> Result<Option<bool>, String> {
    let conn = db.conn.lock().map_err(|_| "archive_unavailable")?;
    initialize(&conn)?;
    Ok(preferences(&conn)?.map(|p| p.receive))
}

#[tauri::command]
pub(crate) fn archive_set_receive(db: State<'_, Database>, receive: bool) -> Result<(), String> {
    let conn = db.conn.lock().map_err(|_| "archive_unavailable")?;
    initialize(&conn)?;
    conn.execute("INSERT INTO studio_archive_preferences(singleton,receive,revision) VALUES(1,?1,?2)
        ON CONFLICT(singleton) DO UPDATE SET receive=excluded.receive,revision=excluded.revision",
        params![receive, Uuid::new_v4().to_string()]).map_err(db_error)?;
    Ok(())
}

pub(super) struct Remote {
    base: String,
    client: Client,
    bearer: String,
    account: i64,
    session_revision: u64,
}

impl Remote {
    async fn connect(session: &AuctionSession) -> Result<Self, String> {
        let endpoints = Endpoints::current().ok_or("studio_unavailable")?;
        let session_revision = session.revision();
        let bearer = auction_online::refresh_if_needed(session, &endpoints).await.ok_or("studio_sign_in")?;
        let account = auction_online::account_id(&bearer).ok_or("studio_sign_in")?;
        if !session.is_current(session_revision) { return Err("studio_sign_in".into()); }
        let prefix = if endpoints.studio == auction_online::STUDIO_ORIGIN { "/id" } else { "" };
        Ok(Self {
            base: format!("{}{prefix}/api/desktop/archive/v1/artworks", endpoints.studio),
            client: auction_online::http_client(&endpoints)?,
            bearer, account, session_revision,
        })
    }

    pub(super) fn get(&self, suffix: &str) -> reqwest::RequestBuilder {
        self.client.get(format!("{}{suffix}", self.base)).bearer_auth(&self.bearer)
    }

    async fn page(&self, cursor: Option<i64>) -> Result<Page, String> {
        let suffix = cursor.map(|id| format!("?cursor={id}")).unwrap_or_default();
        let page: Page = serde_json::from_value(read_json(self.get(&suffix), 8 * 1024 * 1024).await?)
            .map_err(|_| "studio_response")?;
        page.validate(self.account, cursor)?;
        Ok(page)
    }

    async fn cover(&self, work: &Work) -> Result<Option<Vec<u8>>, String> {
        if work.cover.is_none() { return Ok(None); }
        let version = work.media_revision.as_deref().filter(|v| v.len() == 64 &&
            v.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))).ok_or("studio_response")?;
        let response = self.get(&format!("/{}/cover?version={version}", work.id))
            .send().await.map_err(|_| "studio_network")?;
        if matches!(response.status().as_u16(), 404 | 409) { return Err("studio_cover_unavailable".into()); }
        Ok(Some(body(response, MAX_COVER_BYTES).await?))
    }

    async fn artwork(&self, owner: i64, id: i64) -> Result<Work, String> {
        let response = read_json(self.get(&format!("/{id}")), 1024 * 1024).await?;
        Work::read(&response, owner).filter(|work| work.id == id).ok_or("archive_review_changed".into())
    }

    fn current(&self, session: &AuctionSession) -> Result<(), String> {
        if session.is_current(self.session_revision) { Ok(()) } else { Err("studio_sign_in".into()) }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Page {
    account_id: i64,
    owner_id: Option<i64>,
    items: Vec<Value>,
    next_cursor: Option<i64>,
}

impl Page {
    fn validate(&self, account: i64, cursor: Option<i64>) -> Result<(), String> {
        if self.account_id != account || self.items.len() > 20 {
            return Err("studio_response".into());
        }
        let Some(owner) = self.owner_id.filter(|n| (1..=i32::MAX as i64).contains(n)) else {
            return if self.owner_id.is_none() && self.items.is_empty() && self.next_cursor.is_none() {
                Ok(())
            } else { Err("studio_response".into()) };
        };
        let mut last = cursor.unwrap_or(i64::MAX);
        for item in &self.items {
            let work = Work::read(item, owner).ok_or("studio_response")?;
            if work.id >= last || work.id > i32::MAX as i64 { return Err("studio_response".into()); }
            last = work.id;
        }
        if self.next_cursor.is_some_and(|next| self.items.is_empty() || next != last) {
            return Err("studio_response".into());
        }
        Ok(())
    }
}

fn check_preferences(conn: &Connection, revision: &str, account: i64) -> Result<Preferences, String> {
    let prefs = preferences(conn)?.filter(|p| p.receive && p.revision == revision).ok_or("archive_paused")?;
    if prefs.account.is_some_and(|id| id != account) { return Err("archive_account_mismatch".into()); }
    Ok(prefs)
}

fn bind_archive(conn: &Connection, revision: &str, account: i64, owner: i64) -> Result<(), String> {
    let prefs = check_preferences(conn, revision, account)?;
    if prefs.owner.is_some_and(|id| id != owner) { return Err("archive_account_mismatch".into()); }
    conn.execute(
        "UPDATE studio_archive_preferences SET account_id=?1,owner_id=?2 WHERE singleton=1 AND revision=?3",
        params![account, owner, revision],
    ).map_err(db_error)?;
    Ok(())
}

fn linked_work(conn: &Connection, owner: i64, online_id: i64) -> Result<Option<String>, String> {
    conn.query_row("SELECT artwork_id FROM studio_online_downloads WHERE owner_id=?1 AND online_id=?2",
        params![owner, online_id], |r| r.get(0)).optional().map_err(db_error)
}

fn possible_duplicate(conn: &Connection, online: &Work) -> Result<Option<String>, String> {
    conn.query_row(
        "SELECT a.id FROM artworks a
         WHERE NOT EXISTS (SELECT 1 FROM studio_online_downloads d WHERE d.artwork_id=a.id)
           AND (a.code=?1 COLLATE NOCASE OR (a.title=?2 COLLATE NOCASE AND
             ((?3 IS NOT NULL AND a.year=?3) OR (?4 IS NOT NULL AND ?5 IS NOT NULL
               AND abs(a.width_cm-?4)<0.2 AND abs(a.height_cm-?5)<0.2))))
         ORDER BY (a.code = ?1 COLLATE NOCASE) DESC, a.id LIMIT 1",
        params![online.code, online.title, online.year, online.width, online.height],
        |r| r.get(0),
    ).optional().map_err(db_error)
}

fn plan_work(conn: &Connection, owner: i64, work: &Work, raw: &Value, digest: &str) -> Result<Action, String> {
    let plan = action(conn, owner, work, digest)?;
    if matches!(plan, Action::Same) {
        conn.execute("DELETE FROM studio_archive_reviews WHERE owner_id=?1 AND online_id=?2", params![owner, work.id]).map_err(db_error)?;
        return Ok(plan);
    }
    let existing = linked_work(conn, owner, work.id)?;
    let local_choices = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM studio_archive_versions WHERE owner_id=?1 AND online_id=?2 AND local_choices=1)",
        params![owner, work.id], |r| r.get::<_, bool>(0),
    ).map_err(db_error)?;
    let candidate = match &existing {
        Some(id) if matches!(plan, Action::Conflict) || local_choices => Some(id.clone()),
        Some(_) => None,
        None => possible_duplicate(conn, work)?,
    };
    if let Some(id) = candidate {
        let local = commands::artwork_by_id(conn, &id)?;
        conn.execute("INSERT INTO studio_archive_reviews(owner_id,online_id,local_id,remote,digest,local_stamp,local_image,already_linked)
            VALUES(?1,?2,?3,?4,?5,?6,?7,?8)
            ON CONFLICT(owner_id,online_id) DO UPDATE SET local_id=excluded.local_id,remote=excluded.remote,
               digest=excluded.digest,local_stamp=excluded.local_stamp,local_image=excluded.local_image,already_linked=excluded.already_linked",
            params![owner, work.id, id, raw.to_string(), digest, local.updated_at, local.image_path, existing.is_some()]).map_err(db_error)?;
        return Ok(Action::Conflict);
    }
    if existing.is_none() && matches!(plan, Action::Conflict) {
        // A code claimed by another verified Online identity cannot identify this artwork.
        return Ok(Action::New);
    }
    Ok(plan)
}

fn record_version(conn: &Connection, owner: i64, source: &Work, local_choices: bool) -> Result<(), String> {
    conn.execute("INSERT INTO studio_archive_versions(owner_id,online_id,cover_version,local_choices) VALUES(?1,?2,?3,?4)
        ON CONFLICT(owner_id,online_id) DO UPDATE SET cover_version=excluded.cover_version,local_choices=excluded.local_choices",
        params![owner, source.id, source.media_revision, local_choices]).map_err(db_error)?;
    Ok(())
}

fn already_downloaded_cover(conn: &Connection, owner: i64, work: &Work, plan: &Action) -> Result<bool, String> {
    if matches!(plan, Action::Update(_, _)) {
        return conn.query_row("SELECT EXISTS(SELECT 1 FROM studio_archive_versions
            WHERE owner_id=?1 AND online_id=?2 AND cover_version IS ?3)",
            params![owner, work.id, work.media_revision], |r| r.get(0)).map_err(db_error);
    }
    Ok(false)
}

fn with_available_code(conn: &Connection, mut work: Work) -> Result<Work, String> {
    let occupied = conn.query_row("SELECT EXISTS(SELECT 1 FROM artworks WHERE code=?1 COLLATE NOCASE)",
        [work.code.as_deref()], |r| r.get::<_, bool>(0)).map_err(db_error)?;
    if occupied { work.code = None; }
    Ok(work)
}

async fn receive(db: &Database, session: &AuctionSession, revision: &str, changed: &mut usize) -> Result<(), String> {
    let remote = Remote::connect(session).await?;
    receive_from(db, session, revision, changed, &remote).await
}

async fn receive_from(db: &Database, session: &AuctionSession, revision: &str, changed: &mut usize, remote: &Remote) -> Result<(), String> {
    let mut cursor = None;
    let mut image_issue = false;
    loop {
        remote.current(session)?;
        let page = remote.page(cursor).await?;
        let Some(owner) = page.owner_id else {
            // A new Repertica account has no private workspace until its first online work is saved.
            return Ok(());
        };
        {
            let conn = db.conn.lock().map_err(|_| "archive_unavailable")?;
            remote.current(session)?;
            bind_archive(&conn, revision, remote.account, owner)?;
        }
        for raw in page.items {
            let work = Work::read(&raw, owner).ok_or("studio_response")?;
            let digest = work.digest()?;
            if let Some(manifest) = &work.assets {
                match receive_complete_work(db, session, revision, owner, remote, &raw, &work, &digest, manifest).await {
                    Ok(true) => *changed += 1,
                    Ok(false) => {},
                    Err(error) if error == "studio_cover_unavailable" || error == "studio_size" => image_issue = true,
                    Err(error) => return Err(error),
                }
                continue;
            }
            let keep_cover = {
                let conn = db.conn.lock().map_err(|_| "archive_unavailable")?;
                remote.current(session)?;
                check_preferences(&conn, revision, remote.account)?;
                let plan = plan_work(&conn, owner, &work, &raw, &digest)?;
                if matches!(plan, Action::Same | Action::Conflict) { continue; }
                already_downloaded_cover(&conn, owner, &work, &plan)?
            };
            let bytes = if keep_cover {
                None
            } else {
                match remote.cover(&work).await {
                    Err(error) if error == "studio_cover_unavailable" => { image_issue = true; continue; }
                    result => result?,
                }
            };
            let cover = if keep_cover { Cover::Local } else {
                match Cover::downloaded(bytes.as_deref()) {
                    Ok(cover) => cover,
                    Err(_) => { image_issue = true; continue; }
                }
            };
            let mut conn = db.conn.lock().map_err(|_| "archive_unavailable")?;
            let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate).map_err(db_error)?;
            remote.current(session)?;
            check_preferences(&tx, revision, remote.account)?;
            let plan = plan_work(&tx, owner, &work, &raw, &digest)?;
            if matches!(plan, Action::Same | Action::Conflict) {
                tx.commit().map_err(db_error)?;
            } else {
                tx.execute("DELETE FROM studio_archive_reviews WHERE owner_id=?1 AND online_id=?2", params![owner, work.id]).map_err(db_error)?;
                record_version(&tx, owner, &work, false)?;
                let old_cover = retired_cover(&tx, &plan, &cover)?;
                let work = if matches!(plan, Action::New) { with_available_code(&tx, work)? } else { work };
                remote.current(session)?;
                save_linked_work(db, tx, owner, &work, &digest, plan, cover)?;
                if let Some(path) = old_cover { media::remove_file_unless_catalogued(&conn, &db.directory, &path); }
                *changed += 1;
            }
        }
        cursor = page.next_cursor;
        if cursor.is_none() {
            return if image_issue { Err("studio_cover_unavailable".into()) } else { Ok(()) };
        }
    }
}

async fn receive_complete_work(
    db: &Database, session: &AuctionSession, revision: &str, owner: i64, remote: &Remote,
    raw: &Value, work: &Work, digest: &str, manifest: &[assets::Asset],
) -> Result<bool, String> {
    let pending = {
        let conn = db.conn.lock().map_err(|_| "archive_unavailable")?;
        remote.current(session)?;
        check_preferences(&conn, revision, remote.account)?;
        if matches!(plan_work(&conn, owner, work, raw, digest)?, Action::Conflict) { return Ok(false); }
        let local = linked_work(&conn, owner, work.id)?;
        assets::pending(&conn, &db.directory, local.as_deref(), manifest)?
    };
    let batch = assets::Batch::download(remote, &db.directory, work.id, pending).await?;
    let mut conn = db.conn.lock().map_err(|_| "archive_unavailable")?;
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate).map_err(db_error)?;
    remote.current(session)?;
    check_preferences(&tx, revision, remote.account)?;
    let plan = plan_work(&tx, owner, work, raw, digest)?;
    let mut retired = Vec::new();
    match plan {
        Action::Conflict => { tx.commit().map_err(db_error)?; return Ok(false); }
        Action::Same if batch.is_empty() => { tx.commit().map_err(db_error)?; return Ok(false); }
        Action::Same => {
            let local = linked_work(&tx, owner, work.id)?.ok_or("archive_read_failed")?;
            let mut primary = false;
            if let Some(path) = batch.cover() {
                primary = tx.execute("UPDATE artworks SET image_path=?2,image_media_id=NULL
                    WHERE id=?1 AND image_path IS (SELECT local_image FROM studio_online_downloads WHERE artwork_id=?1)",
                    params![local,path]).map_err(db_error)? == 1;
                if primary {
                    tx.execute("UPDATE studio_online_downloads SET local_image=?2 WHERE artwork_id=?1",params![local,path]).map_err(db_error)?;
                }
            }
            retired.extend(batch.apply(&tx, &local, primary)?);
            tx.commit().map_err(db_error)?;
        }
        _ => {
            tx.execute("DELETE FROM studio_archive_reviews WHERE owner_id=?1 AND online_id=?2", params![owner, work.id]).map_err(db_error)?;
            record_version(&tx, owner, work, false)?;
            let cover = batch.cover().map(|path| Cover::Stored(path.to_owned())).unwrap_or(Cover::Local);
            retired.extend(retired_cover(&tx, &plan, &cover)?);
            let work = if matches!(plan, Action::New) { with_available_code(&tx, work.clone())? } else { work.clone() };
            let primary = batch.cover().is_some();
            save_linked_work_with_assets(db, tx, owner, &work, digest, plan, cover, |conn, local| {
                save_online_details(conn, local, owner, &work, true)?;
                retired.extend(batch.apply(conn, local, primary)?);
                Ok(())
            })?;
        }
    }
    batch.keep(&conn, &db.directory, retired);
    Ok(true)
}

#[tauri::command]
pub(crate) async fn archive_receive_online(
    db: State<'_, Database>, session: State<'_, AuctionSession>, sync: State<'_, ArchiveSync>,
) -> Result<ArchiveState, String> {
    let _operation = sync.0.lock().await;
    let revision = {
        let conn = db.conn.lock().map_err(|_| "archive_unavailable")?;
        initialize(&conn)?;
        preferences(&conn)?.filter(|p| p.receive).map(|p| p.revision)
    };
    let mut changed = 0;
    let issue = match revision {
        Some(revision) => receive(&db, &session, &revision, &mut changed).await.err(),
        None => None,
    };
    let visible = issue.as_deref().is_none_or(|e| !matches!(e, "studio_sign_in" | "archive_account_mismatch" | "archive_paused"));
    let conn = db.conn.lock().map_err(|_| "archive_unavailable")?;
    state(&conn, visible, changed, issue)
}

struct Review {
    work: Work,
    local: Artwork,
    digest: String,
    already_linked: bool,
}

impl Review {
    fn version(&self) -> String {
        let version = json!([self.digest, self.local.id, self.local.updated_at, self.local.image_path]);
        format!("{:x}", Sha256::digest(version.to_string()))
    }
}

fn read_review(conn: &Connection, owner: i64, online_id: i64) -> Result<Review, String> {
    let (id, raw, digest, stamp, image, already_linked): (String, String, String, String, Option<String>, bool) = conn.query_row(
        "SELECT local_id,remote,digest,local_stamp,local_image,already_linked FROM studio_archive_reviews WHERE owner_id=?1 AND online_id=?2",
        params![owner, online_id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?)),
    ).optional().map_err(db_error)?.ok_or("archive_review_changed")?;
    let local = commands::artwork_by_id(conn, &id)?;
    if local.updated_at != stamp || local.image_path != image { return Err("archive_review_changed".into()); }
    let data = serde_json::from_str(&raw).map_err(|_| "archive_review_changed")?;
    let work = Work::read(&data, owner).filter(|work| work.id == online_id).ok_or("archive_review_changed")?;
    Ok(Review { work, local, digest, already_linked })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ReviewDetails {
    version: String,
    online_title: String,
    local_title: String,
    can_keep_separate: bool,
    fields: Vec<Field>,
}

#[derive(Serialize)]
struct Field { name: &'static str, local: Value, online: Value }

fn local_values(review: &Review) -> Work {
    let a = &review.local;
    Work {
        code: Some(a.code.clone()), title: a.title.clone(), year: a.year.clone(), technique: a.technique.clone(),
        support: a.support.clone(), description: a.description.clone(), width: a.width_cm, height: a.height_cm,
        depth: a.depth_cm, status: a.status.clone(), signed: a.signed, framed: a.framed, varnish: a.final_varnish,
        title_en: Some(a.title_en.clone()), description_en: Some(a.description_en.clone()), is_sculpture: Some(a.is_sculpture),
        ..review.work.clone()
    }
}

fn differences(review: &Review) -> Vec<Field> {
    let a = local_values(review);
    let b = &review.work;
    let mut fields = Vec::new();
    macro_rules! field {
        ($key:ident) => {
            if a.$key != b.$key {
                fields.push(Field { name: stringify!($key), local: json!(a.$key), online: json!(b.$key) });
            }
        };
    }
    if b.code.is_some() { field!(code); }
    field!(title); field!(year); field!(technique); field!(support); field!(description);
    field!(width); field!(height); field!(depth); field!(signed); field!(framed); field!(varnish);
    if b.title_en.is_some() { field!(title_en); }
    if b.description_en.is_some() { field!(description_en); }
    if b.is_sculpture.is_some() { field!(is_sculpture); }
    if review.local.image_path.is_some() || b.cover.is_some() {
        fields.push(Field { name: "cover", local: json!(review.local.image_path.is_some()), online: json!(b.cover.is_some()) });
    }
    fields
}

fn merge_values(review: &Review, online_fields: &[String]) -> Work {
    let mut result = local_values(review);
    macro_rules! take {
        ($key:ident) => {
            if online_fields.iter().any(|name| name == stringify!($key)) { result.$key = review.work.$key.clone(); }
        };
    }
    take!(code); take!(title); take!(year); take!(technique); take!(support); take!(description);
    take!(width); take!(height); take!(depth); take!(signed); take!(framed); take!(varnish);
    take!(title_en); take!(description_en); take!(is_sculpture);
    result
}

fn review_context(conn: &Connection, account: i64) -> Result<(String, i64), String> {
    let p = preferences(conn)?.filter(|p| p.receive && p.account == Some(account)).ok_or("archive_paused")?;
    Ok((p.revision, p.owner.ok_or("archive_paused")?))
}

#[tauri::command]
pub(crate) async fn archive_review_details(
    db: State<'_, Database>, session: State<'_, AuctionSession>, online_id: i64,
) -> Result<ReviewDetails, String> {
    let remote = Remote::connect(&session).await?;
    let conn = db.conn.lock().map_err(|_| "archive_unavailable")?;
    let (_, owner) = review_context(&conn, remote.account)?;
    remote.current(&session)?;
    let review = read_review(&conn, owner, online_id)?;
    Ok(ReviewDetails {
        version: review.version(),
        online_title: review.work.title.clone(),
        local_title: review.local.title.clone(),
        can_keep_separate: !review.already_linked,
        fields: differences(&review),
    })
}

#[tauri::command]
pub(crate) async fn archive_resolve_review(
    db: State<'_, Database>, session: State<'_, AuctionSession>, sync: State<'_, ArchiveSync>,
    online_id: i64, version: String, keep_separate: bool, online_fields: Vec<String>,
) -> Result<ArchiveState, String> {
    let _operation = sync.0.lock().await;
    let remote = Remote::connect(&session).await?;
    let (revision, owner, review) = {
        let conn = db.conn.lock().map_err(|_| "archive_unavailable")?;
        let (revision, owner) = review_context(&conn, remote.account)?;
        (revision, owner, read_review(&conn, owner, online_id)?)
    };
    if review.version() != version || (keep_separate && review.already_linked) {
        return Err("archive_review_changed".into());
    }
    let differences = differences(&review);
    if online_fields.iter().any(|name| !differences.iter().any(|field| field.name == name)) {
        return Err("archive_review_changed".into());
    }
    if remote.artwork(owner, online_id).await?.digest()? != review.digest {
        return Err("archive_review_changed".into());
    }
    let online_cover = keep_separate || online_fields.iter().any(|name| name == "cover");
    let batch = if let Some(manifest) = &review.work.assets {
        let pending = {
            let conn = db.conn.lock().map_err(|_| "archive_unavailable")?;
            let existing = (!keep_separate).then_some(review.local.id.as_str());
            let mut pending = assets::pending(&conn, &db.directory, existing, manifest)?;
            if online_cover { pending.include_cover(manifest); }
            pending
        };
        Some(assets::Batch::download(&remote, &db.directory, online_id, pending).await?)
    } else { None };
    let bytes = if online_cover && batch.is_none() { remote.cover(&review.work).await? } else { None };
    let cover = if online_cover {
        match &batch {
            Some(batch) => batch.cover().map(|path| Cover::Stored(path.to_owned())).unwrap_or(Cover::Local),
            None => Cover::downloaded(bytes.as_deref())?,
        }
    } else { Cover::Local };
    commit_review(&db, &revision, remote.account, owner, review, &version, keep_separate, &online_fields, cover,
        batch, || remote.current(&session))
}

fn commit_review(
    db: &Database, revision: &str, account: i64, owner: i64, review: Review, version: &str,
    keep_separate: bool, online_fields: &[String], cover: Cover<'_>, batch: Option<assets::Batch>,
    assert_session: impl FnOnce() -> Result<(), String>,
) -> Result<ArchiveState, String> {
    let online_id = review.work.id;
    let differences = differences(&review);
    let mut conn = db.conn.lock().map_err(|_| "archive_unavailable")?;
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate).map_err(db_error)?;
    check_preferences(&tx, revision, account)?;
    let current = read_review(&tx, owner, online_id)?;
    if current.version() != version {
        return Err("archive_review_changed".into());
    }
    let linked = linked_work(&tx, owner, online_id)?;
    if linked.as_deref() != review.already_linked.then_some(review.local.id.as_str()) {
        return Err("archive_review_changed".into());
    }
    let (work, plan, local_choices) = if keep_separate {
        let separate = with_available_code(&tx, review.work.clone())?;
        (separate, Action::New, false)
    } else {
        let merged = merge_values(&review, online_fields);
        let linked_elsewhere: bool = tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM studio_online_downloads WHERE artwork_id=?1 AND (owner_id!=?2 OR online_id!=?3))",
            params![review.local.id, owner, online_id], |r| r.get(0),
        ).map_err(db_error)?;
        if linked_elsewhere { return Err("archive_review_changed".into()); }
        let local_choices = differences.iter().any(|field| !online_fields.iter().any(|name| name == field.name));
        (merged, Action::Update(review.local.id, review.local.image_path), local_choices)
    };
    tx.execute("DELETE FROM studio_archive_reviews WHERE owner_id=?1 AND online_id=?2", params![owner, online_id]).map_err(db_error)?;
    record_version(&tx, owner, &review.work, local_choices)?;
    assert_session()?;
    let mut retired: Vec<String> = retired_cover(&tx, &plan, &cover)?.into_iter().collect();
    let primary = matches!(cover, Cover::Stored(_));
    save_linked_work_with_assets(db, tx, owner, &work, &review.digest, plan, cover, |conn, local| {
        save_online_details(conn, local, owner, &review.work, keep_separate)?;
        if let Some(batch) = &batch { retired.extend(batch.apply(conn, local, primary)?); }
        Ok(())
    })?;
    if let Some(batch) = batch { batch.keep(&conn, &db.directory, retired); }
    else { for path in retired { media::remove_file_unless_catalogued(&conn, &db.directory, &path); } }
    state(&conn, true, 1, None)
}

#[cfg(test)]
mod tests;
