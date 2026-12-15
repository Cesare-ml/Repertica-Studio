//! Private desktop shop. The WebView never receives the account token,
//! manager credentials or a file picker. Paths and destinations are fixed.
use crate::{
    auction_online::AuctionSession,
    db::Database,
    site_pilot, site_queue,
};
use serde_json::{json, Value};
use std::{
    fs::{self, File, OpenOptions},
    io::{self, BufRead, BufReader, Write},
    path::Path,
    process::{Child, Command, Stdio},
    sync::Mutex,
    time::Duration,
};
use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};

pub(crate) mod artworks;
pub(crate) mod runtime;
const PROFILE: &str = "it.repertica.studio.shoplab";
pub(crate) const ORIGIN: &str = "http://127.0.0.1:13781";
const ERROR: &str = "preview_unavailable";
const LAGOON: &str = "studio-lab-laguna";
const HILLS: &str = "studio-lab-colli";

struct Server {
    process: Child,
    keys: [String; 4],
}
impl Drop for Server {
    fn drop(&mut self) {
        self.process.stdin.take();
        // Normally the pipe closing shuts down the child and its SQLite
        // connection. Do not leave a listener behind on user sign-out.
        for _ in 0..15 {
            if matches!(self.process.try_wait(), Ok(Some(_))) {
                return;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        let _ = self.process.kill();
        let _ = self.process.wait();
    }
}
impl Server {
    fn send(&mut self, value: Value) -> Result<(), String> {
        writeln!(self.process.stdin.as_mut().ok_or(ERROR)?, "{value}").map_err(|_| ERROR.into())
    }
    fn alive(&mut self) -> bool {
        matches!(self.process.try_wait(), Ok(None))
    }
}
static SERVER: Mutex<Option<Server>> = Mutex::new(None);

pub(crate) fn stop() {
    if let Ok(mut server) = SERVER.lock() {
        *server = None;
    }
}
pub(crate) fn running() -> bool {
    SERVER
        .lock()
        .is_ok_and(|mut server| server.as_mut().is_some_and(Server::alive))
}

fn random_key() -> String {
    format!(
        "{}{}",
        uuid::Uuid::new_v4().simple(),
        uuid::Uuid::new_v4().simple()
    )
}

fn link_key(site: &str) -> Result<String, String> {
    let entry = keyring::Entry::new("repertica-studio-shop-links-v1", site).map_err(|_| ERROR)?;
    match entry.get_password() {
        Ok(value) if value.len() == 64 && value.bytes().all(|b| b.is_ascii_hexdigit()) => Ok(value),
        Err(keyring::Error::NoEntry) => {
            let value = random_key();
            entry.set_password(&value).map_err(|_| ERROR)?;
            Ok(value)
        }
        _ => Err(ERROR.into()),
    }
}

pub(crate) fn prepare(db: &Database, scope: &str) -> Result<Option<String>, String> {
    let mut rows = site_queue::snapshot(db, scope)?;
    for id in [LAGOON, HILLS] {
        if rows.iter().any(|r| r.artwork_id == id) {
            continue;
        }
        let mut options = site_queue::Options::default();
        options.include_price = true;
        options.include_status = true;
        site_queue::set(db, scope, id, Some(options))?;
        rows = site_queue::snapshot(db, scope)?;
    }
    Ok(rows
        .into_iter()
        .find(|r| r.artwork_id == LAGOON)
        .map(|r| r.public_id))
}

// Never accept a command, binary, port, path or key from the UI.
pub(crate) fn start(
    dir: &Path,
    sample: Option<String>,
    verified: bool,
) -> Result<[String; 4], String> {
    let mut slot = SERVER.lock().map_err(|_| ERROR)?;
    if let Some(server) = slot.as_mut() {
        if server.alive() {
            if verified {
                server.send(json!({"action":"renew"}))?;
            }
            return Ok(server.keys.clone());
        }
    }
    if !verified {
        return Err(ERROR.into());
    }
    let pack = runtime::installed().ok_or(ERROR)?;
    let worker = launch(pack.verified_folder()?, dir, sample, link_key(&pack.manifest.site)?)?;
    let result = worker.keys.clone();
    *slot = Some(worker);
    Ok(result)
}

fn launch(
    folder: &Path,
    dir: &Path,
    sample: Option<String>,
    links: String,
) -> Result<Server, String> {
    let mut command = Command::new(folder.join("node.exe"));
    command
        .arg("--disable-warning=ExperimentalWarning")
        .arg(folder.join("scripts/desktop-preview.mjs"))
        .current_dir(&folder)
        .env_remove("NODE_OPTIONS")
        .env_remove("NODE_PATH")
        .env_remove("NODE_COMPILE_CACHE")
        .env_remove("NODE_REDIRECT_WARNINGS")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000);
    }
    let mut worker = Server {
        process: command.spawn().map_err(|_| ERROR)?,
        keys: std::array::from_fn(|_| random_key()),
    };
    let mut keys = worker.keys.to_vec();
    keys.push(links);
    worker.send(json!({"db":dir.join("shop-test.sqlite"),"keys":keys,"sampleId":sample}))?;
    let stdout = worker.process.stdout.take().ok_or(ERROR)?;
    let (writer, reader) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let mut ready = String::new();
        let _ = BufReader::new(stdout).read_line(&mut ready);
        let _ = writer.send(ready);
    });
    if reader.recv_timeout(Duration::from_secs(12)).as_deref() != Ok("ready\n") {
        return Err(ERROR.into());
    }
    Ok(worker)
}

fn allowed(url: &tauri::Url) -> bool {
    url.scheme() == "http"
        && url.host_str() == Some("127.0.0.1")
        && matches!(url.port(), Some(4301 | 14302))
        && url.username().is_empty()
        && url.password().is_none()
}

#[tauri::command]
pub(crate) async fn shop_window(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    session: String,
    desk: bool,
) -> Result<(), String> {
    if !primary(window.label()) || !eligible(&app) {
        return Err(ERROR.into());
    }
    let auth = app.state::<AuctionSession>();
    let db = database(&app)?;
    site_pilot::shop_access(&session, &auth, db).await?;
    let (port, label, title) = if desk {
        (14302, "shop-desk", "Gestione negozio")
    } else {
        (4301, "shop-guest", "Vetrina di prova")
    };
    let ticket = random_key();
    let url = tauri::Url::parse(&format!("http://127.0.0.1:{port}/access#{ticket}"))
        .map_err(|_| ERROR)?;
    SERVER
        .lock()
        .map_err(|_| ERROR)?
        .as_mut()
        .ok_or(ERROR)?
        .send(json!({"action":"open","port":port,"ticket":ticket}))?;
    if let Some(existing) = app.get_webview_window(label) {
        existing.navigate(url).map_err(|_| ERROR)?;
        existing.set_focus().map_err(|_| ERROR)?;
    } else {
        WebviewWindowBuilder::new(&app, label, WebviewUrl::External(url))
            .title(format!("Repertica Studio · {title}"))
            .inner_size(1190., 820.)
            .min_inner_size(370., 520.)
            .devtools(false)
            .disable_drag_drop_handler()
            .on_navigation(allowed)
            .build()
            .map_err(|_| ERROR)?;
    }
    if !eligible(&app) || site_pilot::shop_access(&session, &auth, db).await.is_err() {
        revoke(&app);
        return Err(ERROR.into());
    }
    Ok(())
}

pub(crate) fn revoke(app: &tauri::AppHandle) {
    stop();
    close_windows(app);
}

pub(crate) fn primary(label: &str) -> bool {
    label == "main"
}

fn profile_permits(primary: bool, locked: bool, owner: bool, archive_matches: bool) -> bool {
    primary && !locked && owner && archive_matches
}

pub(crate) fn eligible(app: &tauri::AppHandle) -> bool {
    let accounts = app.state::<crate::accounts::Accounts>();
    let auth = app.state::<AuctionSession>();
    // The existing private demo store belongs to the original local artist.
    // A different local artist must never inherit it by switching profiles.
    if accounts.is_locked() || !accounts.is_primary() || !auth.shop_candidate() {
        return false;
    }
    let bound = crate::studio_download::automatic::bound_account(&app.state::<Database>().directory);
    profile_permits(accounts.is_primary(), accounts.is_locked(), auth.shop_candidate(),
        bound.is_none_or(|id| auth.signed_in_as(id)))
}

// In the ordinary Studio process the managed Database is the artist's archive.
// The shop must never seed it, write orders to it, or reuse its publishing queue.
struct PrivateStore {
    db: Database,
    _lock: File,
}

pub(crate) fn ensure_store(app: &tauri::AppHandle) -> Result<(), String> {
    if app.try_state::<PrivateStore>().is_some() { return Ok(()); }
    let root = app.path().local_data_dir().map_err(|_| ERROR)?.join(PROFILE);
    let lock = reserve(&root).map_err(|_| "shop_busy")?;
    let db = crate::db::open(root.join("preview-v1")).map_err(|_| ERROR)?;
    seed(&db)?;
    if !app.manage(PrivateStore { db, _lock: lock }) { return Err(ERROR.into()); }
    Ok(())
}

pub(crate) fn database(app: &tauri::AppHandle) -> Result<&Database, String> {
    Ok(&app.try_state::<PrivateStore>().ok_or(ERROR)?.inner().db)
}

pub(crate) fn close_windows(app: &tauri::AppHandle) {
    for label in ["shop-guest", "shop-desk"] {
        if let Some(view) = app.get_webview_window(label) {
            let _ = view.destroy();
        }
    }
}

fn reserve(root: &Path) -> io::Result<File> {
    if root.file_name() != Some(std::ffi::OsStr::new(PROFILE)) || !root.is_absolute() {
        return Err(io::Error::other("Invalid shop profile"));
    }
    fs::create_dir_all(root)?;
    let dir = root.join("preview-v1");
    fs::create_dir_all(&dir)?;
    for path in [root.to_owned(), dir.clone()].into_iter().chain(
        fs::read_dir(&dir)?
            .map(|e| e.map(|entry| entry.path()))
            .collect::<io::Result<Vec<_>>>()?,
    ) {
        let info = fs::symlink_metadata(path)?;
        if info.is_symlink() {
            return Err(io::Error::other("Invalid shop path"));
        }
        #[cfg(windows)]
        {
            use std::os::windows::fs::MetadataExt;
            if info.file_attributes() & 0x400 != 0 {
                return Err(io::Error::other("Invalid shop junction"));
            }
        }
    }
    let lock = OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(dir.join("shop.lock"))?;
    lock.try_lock()
        .map_err(|_| io::Error::other("Shop is already open"))?;
    Ok(lock)
}

fn seed(db: &Database) -> Result<(), String> {
    let count: i64 = db
        .conn
        .lock()
        .map_err(|_| ERROR)?
        .query_row("SELECT COUNT(*) FROM artworks", [], |row| row.get(0))
        .map_err(|_| ERROR)?;
    if count == 0 {
        crate::lab_samples::seed(db)?;
    }
    db.conn
        .lock()
        .map_err(|_| ERROR)?
        .execute(
            "UPDATE artworks SET fixed_price_cents=CASE id WHEN ?1 THEN 34000 ELSE 28000 END
         WHERE id IN (?1,?2) AND fixed_price_cents IS NULL",
            [LAGOON, HILLS],
        )
        .map_err(|_| ERROR)?;
    Ok(())
}

#[cfg(test)]
mod tests;
