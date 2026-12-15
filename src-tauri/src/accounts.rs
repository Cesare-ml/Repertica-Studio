//! Artist accounts: separate archives in one installation, each with an optional access PIN.
//!
//! Compatibility contract: the archive that existed before accounts is the *primary* account. It stays in the
//! application data folder with the same files, schema, stored sign-in and interface preferences. Nothing new is
//! written until a second account or a PIN is asked for. The other accounts live in a sibling folder
//! (`<data folder>.accounts`), never inside the primary archive, so backing up or restoring one touches no other.
//!
//! The application works on one account per run: switching restarts it, so no open connection, online session,
//! mailbox figure or cached picture of one artist can reach another.
//!
//! The PIN closes the window and the assistants (MCP). It does not encrypt the files on disk.
use crate::{backup, db, db::Database, studio_download::automatic};
use base64::{engine::general_purpose::STANDARD, Engine as _};
use chrono::Utc;
use ring::{pbkdf2, rand::SecureRandom};
use serde::{Deserialize, Serialize};
use std::{
    error::Error,
    fs,
    io::Write,
    num::NonZeroU32,
    path::{Path, PathBuf},
    sync::{atomic::{AtomicBool, Ordering}, Mutex, Once},
};
use tauri::{AppHandle, Manager, State};
use uuid::Uuid;

pub const PRIMARY: &str = "primary";
const ROOT_SUFFIX: &str = ".accounts";
const REGISTRY_FILE: &str = "accounts.json";
const REGISTRY_COPY: &str = "accounts.json.bak";
const ARCHIVE_FOLDER: &str = "archive";
const ARCHIVE_DATABASE: &str = "repertica.sqlite";
const PIN_ITERATIONS: u32 = if cfg!(test) { 1_000 } else { 600_000 };
const FREE_ATTEMPTS: u32 = 5;
const FIRST_DELAY_SECONDS: i64 = 30;
const MAX_DELAY_SECONDS: i64 = 900;
const RECOVERY_ALPHABET: &[u8; 32] = b"0123456789ABCDEFGHJKMNPQRSTVWXYZ";

fn text(error: impl std::fmt::Display) -> String {
    crate::util::friendly(error)
}

#[derive(Clone, Debug, Serialize, Deserialize)]
struct PinRecord {
    iterations: u32,
    salt: String,
    hash: String,
    recovery_salt: String,
    recovery_hash: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Account {
    pub id: String,
    pub name: String,
    pub created_at: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pin: Option<PinRecord>,
    #[serde(default)]
    failed_attempts: u32,
    /// Unix seconds before which no further attempt is checked.
    #[serde(default)]
    retry_after: i64,
}
impl Account {
    fn new(id: &str, name: &str) -> Self {
        Self { id: id.into(), name: name.into(), created_at: Utc::now().to_rfc3339(), pin: None, failed_attempts: 0, retry_after: 0 }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Registry {
    version: u32,
    pub active: String,
    pub accounts: Vec<Account>,
}
impl Default for Registry {
    fn default() -> Self {
        Self { version: 1, active: PRIMARY.into(), accounts: vec![Account::new(PRIMARY, "")] }
    }
}
impl Registry {
    fn account(&self, id: &str) -> Option<&Account> {
        self.accounts.iter().find(|a| a.id == id)
    }
    fn account_mut(&mut self, id: &str) -> Result<&mut Account, String> {
        self.accounts.iter_mut().find(|a| a.id == id).ok_or_else(|| "account_unknown".into())
    }
    fn name_taken(&self, name: &str, except: &str) -> bool {
        let wanted = name.to_lowercase();
        self.accounts.iter().any(|a| a.id != except && a.name.to_lowercase() == wanted)
    }
}

/// Ids are folder names: only the primary marker or a generated identifier is accepted.
fn valid_id(id: &str) -> bool {
    id == PRIMARY || (id.len() == 32 && id.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)))
}

fn clean_name(name: &str) -> Result<String, String> {
    let name = name.trim();
    if name.is_empty() || name.chars().count() > 80 || name.chars().any(char::is_control) {
        return Err("account_name_invalid".into());
    }
    Ok(name.into())
}

#[derive(Clone, Debug)]
pub struct Store {
    base: PathBuf,
    root: PathBuf,
}

impl Store {
    pub fn new(base: PathBuf) -> Self {
        let mut name = base.file_name().map(|n| n.to_os_string()).unwrap_or_else(|| "repertica".into());
        name.push(ROOT_SUFFIX);
        let root = base.with_file_name(name);
        Self { base, root }
    }

    /// The store and account an archive folder belongs to (used by the assistants' server, which only has a path).
    fn locate(directory: &Path) -> (Self, String) {
        let file_name = |p: &Path| p.file_name().and_then(|n| n.to_str()).map(str::to_owned);
        if file_name(directory).is_some_and(|n| n.eq_ignore_ascii_case(ARCHIVE_FOLDER)) {
            if let Some((id, root)) = directory.parent().and_then(|p| Some((file_name(p)?, p.parent()?))) {
                if let Some(base) = file_name(root).and_then(|n| n.strip_suffix(ROOT_SUFFIX).map(str::to_owned)) {
                    return (Self::new(root.with_file_name(base)), id);
                }
            }
        }
        (Self::new(directory.to_path_buf()), PRIMARY.into())
    }

    pub fn archive(&self, id: &str) -> PathBuf {
        if id == PRIMARY { self.base.clone() } else { self.root.join(id).join(ARCHIVE_FOLDER) }
    }

    fn read(path: &Path) -> Result<Option<Registry>, ()> {
        let bytes = match fs::read(path) {
            Ok(bytes) => bytes,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(_) => return Err(()),
        };
        let registry: Registry = serde_json::from_slice(&bytes).map_err(|_| ())?;
        let sound = registry.version == 1
            && registry.account(PRIMARY).is_some()
            && registry.accounts.iter().all(|a| valid_id(&a.id));
        if sound { Ok(Some(registry)) } else { Err(()) }
    }

    /// The accounts of this installation. A missing registry means just the primary one; an unreadable registry
    /// is an error, never silently replaced, so that no account or PIN can disappear.
    pub fn load(&self) -> Result<Registry, String> {
        match Self::read(&self.root.join(REGISTRY_FILE)) {
            Ok(Some(registry)) => Ok(registry),
            primary => match (primary, Self::read(&self.root.join(REGISTRY_COPY))) {
                (_, Ok(Some(registry))) => Ok(registry),
                (Ok(None), Ok(None)) => Ok(Registry::default()),
                _ => Err("registry_unreadable".into()),
            },
        }
    }

    fn save(&self, registry: &Registry) -> Result<(), String> {
        fs::create_dir_all(&self.root).map_err(text)?;
        let path = self.root.join(REGISTRY_FILE);
        if matches!(Self::read(&path), Ok(Some(_))) {
            fs::copy(&path, self.root.join(REGISTRY_COPY)).map_err(text)?;
        }
        let temporary = self.root.join(format!(".accounts-{}.tmp", Uuid::new_v4().simple()));
        let written = (|| -> std::io::Result<()> {
            let mut file = fs::File::create_new(&temporary)?;
            file.write_all(&serde_json::to_vec_pretty(registry)?)?;
            file.sync_all()?;
            drop(file);
            fs::rename(&temporary, &path)
        })();
        if written.is_err() {
            let _ = fs::remove_file(&temporary);
        }
        written.map_err(text)
    }

    /// Read, change and write the registry; nothing is written when the change fails.
    fn update<T>(&self, change: impl FnOnce(&mut Registry) -> Result<T, String>) -> Result<T, String> {
        static EDITING: Mutex<()> = Mutex::new(());
        let _editing = EDITING.lock().map_err(text)?;
        let mut registry = self.load()?;
        let value = change(&mut registry)?;
        self.save(&registry)?;
        Ok(value)
    }

    /// Check a PIN or recovery code. Failed attempts are recorded, and after a few they must wait.
    fn guarded<T>(&self, id: &str, now: i64, matches: impl FnOnce(&PinRecord) -> bool, then: impl FnOnce(&mut Account) -> T) -> Result<T, String> {
        self.update(|registry| {
            let account = registry.account_mut(id)?;
            let pin = account.pin.clone().ok_or("pin_not_set")?;
            let wait = account.retry_after - now;
            // A wait longer than the longest one means the computer's clock moved: do not stay shut for that.
            if wait > 0 && wait <= MAX_DELAY_SECONDS {
                return Ok(Err(format!("pin_wait:{wait}")));
            }
            if !matches(&pin) {
                account.failed_attempts = account.failed_attempts.saturating_add(1);
                let delay = delay_after(account.failed_attempts);
                account.retry_after = now + delay;
                return Ok(Err(if delay > 0 { format!("pin_wait:{delay}") } else { "pin_wrong".into() }));
            }
            account.failed_attempts = 0;
            account.retry_after = 0;
            Ok(Ok(then(account)))
        })?
    }
}

fn delay_after(failed: u32) -> i64 {
    if failed < FREE_ATTEMPTS {
        0
    } else {
        (FIRST_DELAY_SECONDS << (failed - FREE_ATTEMPTS).min(10)).min(MAX_DELAY_SECONDS)
    }
}

fn random<const N: usize>() -> Result<[u8; N], String> {
    let mut bytes = [0u8; N];
    ring::rand::SystemRandom::new().fill(&mut bytes).map_err(|_| "pin_unavailable".to_string())?;
    Ok(bytes)
}

fn derive(secret: &str, iterations: u32) -> Result<(String, String), String> {
    let salt = random::<16>()?;
    let mut hash = [0u8; 32];
    let rounds = NonZeroU32::new(iterations).ok_or("pin_unavailable")?;
    pbkdf2::derive(pbkdf2::PBKDF2_HMAC_SHA256, rounds, &salt, secret.as_bytes(), &mut hash);
    Ok((STANDARD.encode(salt), STANDARD.encode(hash)))
}

fn verify(secret: &str, salt: &str, hash: &str, iterations: u32) -> bool {
    let (Ok(salt), Ok(hash), Some(rounds)) = (STANDARD.decode(salt), STANDARD.decode(hash), NonZeroU32::new(iterations)) else {
        return false;
    };
    pbkdf2::verify(pbkdf2::PBKDF2_HMAC_SHA256, rounds, &salt, secret.as_bytes(), &hash).is_ok()
}

fn valid_pin(pin: &str) -> bool {
    (4..=8).contains(&pin.len()) && pin.bytes().all(|b| b.is_ascii_digit())
}

/// The recovery code as typed by a person: case, separators and look-alike letters do not matter.
fn normal_code(code: &str) -> String {
    code.chars()
        .filter(|c| !c.is_whitespace() && *c != '-')
        .map(|c| match c.to_ascii_uppercase() {
            'O' => '0',
            'I' | 'L' => '1',
            other => other,
        })
        .collect()
}

fn new_pin_record(pin: &str) -> Result<(PinRecord, String), String> {
    if !valid_pin(pin) {
        return Err("pin_invalid".into());
    }
    let code: String = random::<12>()?.iter().map(|b| char::from(RECOVERY_ALPHABET[usize::from(b & 31)])).collect();
    let (salt, hash) = derive(pin, PIN_ITERATIONS)?;
    let (recovery_salt, recovery_hash) = derive(&code, PIN_ITERATIONS)?;
    let shown = format!("{}-{}-{}", &code[..4], &code[4..8], &code[8..]);
    Ok((PinRecord { iterations: PIN_ITERATIONS, salt, hash, recovery_salt, recovery_hash }, shown))
}

/// Why the assistants' server may not read this archive, if it may not.
pub fn assistant_refusal(directory: &Path) -> Option<&'static str> {
    let (store, id) = Store::locate(directory);
    match store.load() {
        Err(_) => Some("Il file degli account di Repertica Studio non è leggibile: l'accesso degli assistenti è sospeso."),
        Ok(registry) => match registry.account(&id) {
            Some(account) if account.pin.is_some() => Some("Questo account è protetto da un PIN: gli assistenti non possono accedervi. Per consentirlo, togli il PIN in Repertica Studio."),
            None if id != PRIMARY => Some("Questo account non è più presente in Repertica Studio."),
            _ => None,
        },
    }
}

/// The account this run of the application works on.
pub struct Accounts {
    store: Store,
    current: String,
    locked: AtomicBool,
    problem: Option<&'static str>,
    pub(crate) services: Once,
}

fn open_archive(directory: PathBuf) -> Result<Database, Box<dyn Error>> {
    backup::recover_interrupted_restore(&directory).map_err(std::io::Error::other)?;
    db::open(directory)
}

fn ui_language(database: &Database) -> Option<String> {
    let conn = database.conn.lock().ok()?;
    conn.query_row("SELECT ui_language FROM studio_settings WHERE singleton=1", [], |r| r.get(0)).ok()?
}

/// The artist name already written in an archive's settings, used to label the account.
fn artist_label(database: &Database) -> Option<String> {
    let conn = database.conn.lock().ok()?;
    let (alias, name): (Option<String>, Option<String>) = conn
        .query_row("SELECT artist_alias,artist_name FROM studio_settings WHERE singleton=1", [], |r| Ok((r.get(0)?, r.get(1)?)))
        .ok()?;
    let chosen = alias.filter(|v| !v.trim().is_empty()).or(name)?;
    clean_name(&chosen.chars().take(80).collect::<String>()).ok()
}

/// A short, file-name-safe mark so that backups of different artists can be told apart.
fn backup_tag(name: &str) -> String {
    let mut tag = String::new();
    for c in name.chars() {
        if c.is_ascii_alphanumeric() {
            tag.push(c.to_ascii_lowercase());
        } else if !tag.is_empty() && !tag.ends_with('-') {
            tag.push('-');
        }
        if tag.len() >= 30 {
            break;
        }
    }
    let tag = tag.trim_end_matches('-').to_string();
    if tag.is_empty() { "account".into() } else { tag }
}

/// Choose and open the archive for this run.
pub fn boot(base: PathBuf) -> Result<(Accounts, Database), Box<dyn Error>> {
    let store = Store::new(base);
    let (registry, mut problem) = match store.load() {
        Ok(registry) => (registry, None),
        Err(_) => (Registry::default(), Some("registry_unreadable")),
    };
    let mut current = registry.account(&registry.active).map(|a| a.id.clone()).unwrap_or_else(|| PRIMARY.into());
    let mut database = None;
    if current != PRIMARY {
        let directory = store.archive(&current);
        // A missing archive must not be replaced by an empty one.
        let opened = backup::recover_interrupted_restore(&directory).ok()
            .filter(|_| directory.join(ARCHIVE_DATABASE).is_file())
            .and_then(|_| db::open(directory).ok());
        match opened {
            Some(found) => database = Some(found),
            None => {
                problem = Some("account_unavailable");
                current = PRIMARY.into();
            }
        }
    }
    let mut database = match database {
        Some(database) => database,
        None => open_archive(store.archive(PRIMARY))?,
    };
    let account = registry.account(&current);
    if registry.accounts.len() > 1 {
        let name = account.map(|a| a.name.as_str()).unwrap_or_default();
        database.backup_tag = Some(backup_tag(if name.is_empty() { "principale" } else { name }));
    }
    let locked = problem == Some("registry_unreadable") || account.is_some_and(|a| a.pin.is_some());
    Ok((Accounts { store, current, locked: AtomicBool::new(locked), problem, services: Once::new() }, database))
}

#[derive(Debug, Serialize)]
pub struct AccountSummary {
    pub id: String,
    pub name: String,
    pub has_pin: bool,
    pub active: bool,
    pub primary: bool,
}

#[derive(Debug, Serialize)]
pub struct Overview {
    pub locked: bool,
    pub language: Option<String>,
    pub problem: Option<&'static str>,
    pub accounts: Vec<AccountSummary>,
}

impl Accounts {
    pub fn current(&self) -> &str {
        &self.current
    }
    pub fn is_primary(&self) -> bool {
        self.current == PRIMARY
    }
    pub fn is_locked(&self) -> bool {
        self.locked.load(Ordering::SeqCst)
    }
    /// Commands the window may call: while locked only those of the lock screen.
    pub fn permits(&self, command: &str) -> bool {
        !self.is_locked() || matches!(command, "account_overview" | "account_unlock" | "account_recover" | "account_switch")
    }
    pub fn several(&self) -> bool {
        self.store.load().is_ok_and(|r| r.accounts.len() > 1)
    }
    /// One Repertica account belongs to one artist. Refuses an account another artist on this computer is signed in
    /// with, or whose works another archive receives. `signed_in` reads an artist's stored sign-in: `None` is the
    /// first account, as for the system vault.
    pub(crate) fn claim_online_account(&self, online: i64, signed_in: impl Fn(Option<&str>) -> Option<i64>) -> Result<(), String> {
        let registry = self.store.load()?;
        for other in registry.accounts.iter().filter(|a| a.id != self.current) {
            let scope = (other.id != PRIMARY).then_some(other.id.as_str());
            if signed_in(scope) == Some(online) || automatic::bound_account(&self.store.archive(&other.id)) == Some(online) {
                return Err(format!("online_account_taken:{}", other.name));
            }
        }
        Ok(())
    }
    /// Name to show in the window title when there is more than one account.
    pub fn title_name(&self) -> Option<String> {
        let registry = self.store.load().ok()?;
        (registry.accounts.len() > 1).then(|| registry.account(&self.current).map(|a| a.name.clone()))?.filter(|n| !n.is_empty())
    }

    pub fn overview(&self, database: &Database) -> Overview {
        let registry = self.store.load().unwrap_or_default();
        let accounts = registry.accounts.iter().map(|a| {
            let active = a.id == self.current;
            let name = if a.name.is_empty() && active && !self.is_locked() { artist_label(database).unwrap_or_default() } else { a.name.clone() };
            AccountSummary { id: a.id.clone(), name, has_pin: a.pin.is_some(), active, primary: a.id == PRIMARY }
        }).collect();
        Overview { locked: self.is_locked(), language: ui_language(database), problem: self.problem, accounts }
    }

    /// The first time something is written, the account in use takes the artist name from its own settings.
    fn label_current(&self, registry: &mut Registry, database: &Database) {
        if let Ok(account) = registry.account_mut(&self.current) {
            if account.name.is_empty() {
                account.name = artist_label(database).unwrap_or_default();
            }
        }
    }

    pub fn unlock(&self, pin: &str, now: i64) -> Result<(), String> {
        self.store.guarded(&self.current, now, |record| verify(pin, &record.salt, &record.hash, record.iterations), |_| ())?;
        self.locked.store(false, Ordering::SeqCst);
        Ok(())
    }

    /// Open a locked account with its recovery code; the PIN is removed so a new one can be chosen.
    pub fn recover(&self, code: &str, now: i64) -> Result<(), String> {
        let code = normal_code(code);
        self.store.guarded(&self.current, now, |record| verify(&code, &record.recovery_salt, &record.recovery_hash, record.iterations), |account| account.pin = None)?;
        self.locked.store(false, Ordering::SeqCst);
        Ok(())
    }

    /// Make another account the one the next run opens.
    pub fn activate(&self, id: &str) -> Result<(), String> {
        self.store.update(|registry| {
            registry.account_mut(id)?;
            registry.active = id.into();
            Ok(())
        })
    }

    /// Create an empty archive for a new artist and make it the next one opened.
    pub fn add(&self, name: &str, database: &Database) -> Result<(), String> {
        let name = clean_name(name)?;
        let language = ui_language(database);
        let id = Uuid::new_v4().simple().to_string();
        self.store.update(|registry| {
            self.label_current(registry, database);
            if registry.name_taken(&name, "") {
                return Err("account_name_taken".into());
            }
            let created = db::open(self.store.archive(&id)).map_err(text)?;
            created.conn.lock().map_err(text)?
                .execute("UPDATE studio_settings SET ui_language=?1 WHERE singleton=1", [&language])
                .map_err(text)?;
            registry.accounts.push(Account::new(&id, &name));
            registry.active = id.clone();
            Ok(())
        })
    }

    pub fn rename(&self, name: &str) -> Result<(), String> {
        let name = clean_name(name)?;
        self.store.update(|registry| {
            if registry.name_taken(&name, &self.current) {
                return Err("account_name_taken".into());
            }
            registry.account_mut(&self.current)?.name = name;
            Ok(())
        })
    }

    /// Set or change the PIN of the account in use; returns the recovery code, shown only now.
    pub fn set_pin(&self, pin: &str, current: Option<&str>, database: &Database, now: i64) -> Result<String, String> {
        let (record, code) = new_pin_record(pin)?;
        let protected = self.store.load()?.account(&self.current).is_some_and(|a| a.pin.is_some());
        if protected {
            let current = current.unwrap_or_default();
            self.store.guarded(&self.current, now, |r| verify(current, &r.salt, &r.hash, r.iterations), |account| account.pin = Some(record))?;
        } else {
            self.store.update(|registry| {
                self.label_current(registry, database);
                registry.account_mut(&self.current)?.pin = Some(record);
                Ok(())
            })?;
        }
        Ok(code)
    }

    pub fn remove_pin(&self, current: &str, now: i64) -> Result<(), String> {
        self.store.guarded(&self.current, now, |r| verify(current, &r.salt, &r.hash, r.iterations), |account| account.pin = None)
    }

    /// Take another account off the list. Its archive stays on disk; returns its folder.
    pub fn remove(&self, id: &str, pin: Option<&str>, now: i64) -> Result<PathBuf, String> {
        if id == PRIMARY {
            return Err("account_primary".into());
        }
        if id == self.current {
            return Err("account_in_use".into());
        }
        let registry = self.store.load()?;
        let account = registry.account(id).ok_or("account_unknown")?;
        if account.pin.is_some() {
            let pin = pin.unwrap_or_default();
            self.store.guarded(id, now, |r| verify(pin, &r.salt, &r.hash, r.iterations), |_| ())?;
        }
        self.store.update(|registry| {
            registry.accounts.retain(|a| a.id != id);
            if registry.active == id {
                registry.active = self.current.clone();
            }
            Ok(())
        })?;
        Ok(self.store.archive(id))
    }
}

/// Start again on the chosen account, once any write or restore in progress has finished.
fn restart(app: &AppHandle) -> Result<(), String> {
    drop(app.state::<Database>().conn.lock().map_err(text)?);
    // Requested, not forced: the event loop ends the process, so no command can be left waiting on it.
    // A restart ends the in-memory session, leaving the artist’s own vault entry intact.
    app.state::<Accounts>().locked.store(true, Ordering::SeqCst);
    app.state::<crate::auction_online::AuctionSession>().sign_out();
    crate::studio_shop::revoke(app);
    app.request_restart();
    Ok(())
}

fn now() -> i64 {
    Utc::now().timestamp()
}

#[tauri::command]
pub fn account_overview(accounts: State<'_, Accounts>, db: State<'_, Database>) -> Overview {
    accounts.overview(&db)
}

#[tauri::command]
pub async fn account_unlock(app: AppHandle, pin: String) -> Result<(), String> {
    app.state::<Accounts>().unlock(&pin, now())?;
    crate::start_services(&app);
    Ok(())
}

#[tauri::command]
pub async fn account_recover(app: AppHandle, code: String) -> Result<(), String> {
    app.state::<Accounts>().recover(&code, now())?;
    crate::start_services(&app);
    Ok(())
}

#[tauri::command]
pub async fn account_switch(app: AppHandle, id: String) -> Result<(), String> {
    app.state::<Accounts>().activate(&id)?;
    restart(&app)
}

/// Lock the account in use: it starts again on the lock screen.
#[tauri::command]
pub async fn account_lock(app: AppHandle) -> Result<(), String> {
    let accounts = app.state::<Accounts>();
    let registry = accounts.store.load()?;
    if !registry.account(&accounts.current).is_some_and(|a| a.pin.is_some()) {
        return Err("pin_not_set".into());
    }
    // Another window may have chosen a different account meanwhile: lock this one.
    accounts.activate(&accounts.current)?;
    restart(&app)
}

#[tauri::command]
pub async fn account_add(app: AppHandle, name: String) -> Result<(), String> {
    app.state::<Accounts>().add(&name, &app.state::<Database>())?;
    restart(&app)
}

#[tauri::command]
pub async fn account_rename(app: AppHandle, name: String) -> Result<(), String> {
    app.state::<Accounts>().rename(&name)
}

#[tauri::command]
pub async fn account_set_pin(app: AppHandle, pin: String, current: Option<String>) -> Result<String, String> {
    app.state::<Accounts>().set_pin(&pin, current.as_deref(), &app.state::<Database>(), now())
}

#[tauri::command]
pub async fn account_remove_pin(app: AppHandle, current: String) -> Result<(), String> {
    app.state::<Accounts>().remove_pin(&current, now())
}

#[tauri::command]
pub async fn account_remove(app: AppHandle, id: String, pin: Option<String>) -> Result<String, String> {
    let folder = app.state::<Accounts>().remove(&id, pin.as_deref(), now())?;
    Ok(crate::util::display_path(&folder))
}

#[cfg(test)]
#[path = "accounts_tests.rs"]
mod tests;
