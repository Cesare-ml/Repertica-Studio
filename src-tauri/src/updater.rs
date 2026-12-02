//! Updates from the project's GitHub Releases: check, download, verify, install and restart.
//!
//! * The feed address is fixed in the program: nothing coming from the interface can change it.
//! * Packages are signed with the project's key (minisign). The public key is compiled in from the
//!   build environment (`REPERTICA_UPDATER_PUBLIC_KEY`); a build without it simply reports that
//!   updates are not configured, so development builds never install anything.
//! * An update is only installed after the user asks for it. If the automatic backup is switched on,
//!   a fresh copy of the archive is made first.
use base64::{engine::general_purpose::STANDARD, Engine as _};
use minisign_verify::{PublicKey, Signature};
use serde::Serialize;
use serde_json::Value;
use std::sync::Mutex;
use std::time::Duration;
use tauri::{ipc::Channel, AppHandle, Manager};
use tauri_plugin_updater::{Update, UpdaterExt};

use crate::db::Database;

const FEED: &str = "https://github.com/Cesare-ml/Repertica-Studio/releases/latest/download/latest.json";
const DOWNLOAD_PREFIX: &str = "/Cesare-ml/Repertica-Studio/releases/download/";
/// Public key of the project's update signature, set when the release is built.
pub const PUBLIC_KEY: &str = match option_env!("REPERTICA_UPDATER_PUBLIC_KEY") { Some(key) => key, None => "" };

#[derive(Default)]
pub struct UpdateState(Mutex<Inner>);
#[derive(Default)]
struct Inner { busy: bool, pending: Option<Update> }

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateReply {
    /// `available`, `current`, `not_configured`, `check_failed`, `invalid_release`, `busy`, `stale`,
    /// `backup_failed`, `download_failed`, `signature_invalid`, `install_failed`, `installing`.
    pub status: &'static str,
    pub current_version: String,
    pub version: Option<String>,
    pub notes: Option<String>,
    pub date: Option<String>,
}
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadProgress { downloaded: u64, total: Option<u64> }

fn reply(app: &AppHandle, status: &'static str) -> UpdateReply {
    UpdateReply { status, current_version: app.package_info().version.to_string(), version: None, notes: None, date: None }
}
/// Only packages published in this project's own releases, over HTTPS, are accepted.
fn allowed_artifact(url: &tauri::Url) -> bool {
    url.scheme() == "https" && url.host_str() == Some("github.com") && url.path().starts_with(DOWNLOAD_PREFIX)
}
/// Pre-releases (`1.2.0-beta.1`) never reach people using the normal feed.
fn is_stable(version: &str) -> bool { !version.contains('-') }
fn is_configured() -> bool { !PUBLIC_KEY.trim().is_empty() }
// Published binaries up to 0.1.11 predate signed schema metadata. These limits
// come from their source tags; never accept feed metadata that contradicts them.
fn historical_schema(version: &str) -> Option<i64> {
    match version.trim_start_matches('v') {
        "0.1.3" | "0.1.4" | "0.1.5" | "0.1.6" | "0.1.7" | "0.1.8" | "0.1.9" | "0.1.10" | "0.1.11" => Some(19),
        "0.1.2" => Some(18),
        _ => None,
    }
}

/// Canonical bytes shared with scripts/update-schema-manifest.mjs. Bind the
/// compatibility assertion to the version and *every* platform URL/signature:
/// an unsigned feed cannot relabel a valid older package as a newer release.
fn schema_manifest(version: &str, schema: i64, raw: &Value) -> Option<Vec<u8>> {
    let announced = raw.get("version")?.as_str()?;
    if schema < 1 || schema > 1_000_000 || announced.trim_start_matches('v') != version.trim_start_matches('v') { return None; }
    let platforms = raw.get("platforms")?.as_object()?;
    if platforms.is_empty() || platforms.len() > 32 { return None; }
    let safe = |s: &str| !s.is_empty() && s.len() <= 16_384 && !s.contains(['\n', '\r', '\t']);
    if !safe(announced) { return None; }
    let mut keys: Vec<&String> = platforms.keys().collect();
    keys.sort();
    let mut message = format!("repertica-update-schema-v1\n{announced}\n{schema}\n");
    for key in keys {
        let platform = platforms.get(key)?;
        let url = platform.get("url")?.as_str()?;
        let signature = platform.get("signature")?.as_str()?;
        if !safe(key) || !key.bytes().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-' || c == b'_') || !safe(url) || !safe(signature) { return None; }
        message.push_str(&format!("{key}\t{url}\t{signature}\n"));
    }
    Some(message.into_bytes())
}

fn verified_schema(version: &str, raw: &Value, key: &str) -> Option<i64> {
    if let Some(schema) = historical_schema(version) { return Some(schema); }
    let schema = raw.get("repertica_schema_version")?.as_i64()?;
    let signature = raw.get("repertica_schema_signature")?.as_str()?;
    let bytes = schema_manifest(version, schema, raw)?;
    let public = String::from_utf8(STANDARD.decode(key.trim()).ok()?).ok()?;
    let signature = String::from_utf8(STANDARD.decode(signature.trim()).ok()?).ok()?;
    let public = PublicKey::decode(&public).ok()?;
    let signature = Signature::decode(&signature).ok()?;
    public.verify(&bytes, &signature, true).ok()?;
    Some(schema)
}

fn schema_status(current: i64, version: &str, raw: &Value, key: &str) -> Option<&'static str> {
    let Some(target) = verified_schema(version, raw, key) else { return Some("unverified_archive"); };
    if current <= target { None } else { Some("incompatible_archive") }
}
fn archive_status(app: &AppHandle, update: &Update) -> Option<&'static str> {
    let db = app.state::<Database>();
    let Ok(conn) = db.conn.lock() else { return Some("unverified_archive"); };
    match conn.pragma_query_value(None, "user_version", |r| r.get::<_,i64>(0)) {
        Ok(schema) => schema_status(schema, &update.version, &update.raw_json, PUBLIC_KEY),
        Err(_) => Some("unverified_archive"),
    }
}
fn limit_notes(notes: &str) -> String { notes.chars().take(4000).collect() }
fn failure_status(error: &str) -> &'static str {
    let error = error.to_lowercase();
    if error.contains("signature") || error.contains("minisign") { "signature_invalid" } else { "download_failed" }
}

async fn find_update(app: &AppHandle) -> Result<Option<Update>, ()> {
    let updater = app.updater_builder()
        .endpoints(vec![FEED.parse().map_err(|_| ())?]).map_err(|_| ())?
        .timeout(Duration::from_secs(20))
        .build().map_err(|_| ())?;
    updater.check().await.map_err(|_| ())
}

#[tauri::command]
pub async fn check_for_update(app: AppHandle) -> UpdateReply {
    if !is_configured() { return reply(&app, "not_configured"); }
    let state = app.state::<UpdateState>();
    {
        let Ok(mut inner) = state.0.lock() else { return reply(&app, "check_failed") };
        if inner.busy { return reply(&app, "busy"); }
        inner.busy = true;
        inner.pending = None;
    }
    let result = find_update(&app).await;
    let Ok(mut inner) = state.0.lock() else { return reply(&app, "check_failed") };
    inner.busy = false;
    match result {
        Ok(Some(update)) if is_stable(&update.version) && allowed_artifact(&update.download_url) => {
            if let Some(status) = archive_status(&app, &update) {
                let mut out = reply(&app, status); out.version = Some(update.version); return out;
            }
            let mut out = reply(&app, "available");
            out.version = Some(update.version.clone());
            out.notes = update.body.as_deref().map(limit_notes);
            out.date = update.date.map(|d| d.to_string());
            inner.pending = Some(update);
            out
        }
        Ok(Some(_)) => reply(&app, "invalid_release"),
        Ok(None) => reply(&app, "current"),
        Err(()) => reply(&app, "check_failed"),
    }
}

/// Make a fresh backup first when the automatic backup is on. Returns `false` if that failed.
fn backup_before_update(app: &AppHandle) -> bool {
    backup_before_update_core(&app.state::<Database>())
}
fn backup_before_update_core(db: &Database) -> bool {
    // A poisoned lock, unreadable schedule or invalid destination cannot be
    // interpreted as "backup disabled". This decision happens before the
    // installer starts, while the current archive is still untouched.
    let status = {
        let Ok(conn) = db.conn.lock() else { return false; };
        match crate::auto_backup::status(&conn, chrono::Local::now().naive_local()) {
            Ok(status) => status,
            Err(_) => return false,
        }
    };
    if !status.enabled { return true; }
    let Some(destination) = status.destination.as_deref().map(str::trim).filter(|v| !v.is_empty()) else { return false; };
    if !std::path::Path::new(destination).is_absolute() { return false; }
    crate::auto_backup::run_core(db, chrono::Local::now().naive_local())
        .map(|status| status.last_status.as_deref() == Some("OK")).unwrap_or(false)
}

/// Download the update announced by the last check, verify its signature and install it.
/// The application restarts by itself (on Windows the installer relaunches it).
#[tauri::command]
pub async fn install_update(app: AppHandle, version: String, skip_backup: bool, progress: Channel<DownloadProgress>) -> UpdateReply {
    let state = app.state::<UpdateState>();
    let update = {
        let Ok(mut inner) = state.0.lock() else { return reply(&app, "install_failed") };
        if inner.busy { return reply(&app, "busy"); }
        match inner.pending.take() {
            Some(update) if update.version == version => { inner.busy = true; update }
            other => { inner.pending = other; return reply(&app, "stale"); }
        }
    };
    if let Some(status) = archive_status(&app, &update) {
        if let Ok(mut inner) = state.0.lock() { inner.busy = false; }
        return reply(&app, status);
    }
    let finish = |status: &'static str, keep: Option<Update>| {
        if let Ok(mut inner) = state.0.lock() { inner.busy = false; if keep.is_some() { inner.pending = keep; } }
        reply(&app, status)
    };
    if !skip_backup {
        let handle = app.clone();
        let saved = tauri::async_runtime::spawn_blocking(move || backup_before_update(&handle)).await.unwrap_or(false);
        if !saved { return finish("backup_failed", Some(update)); }
    }
    let mut downloaded: u64 = 0;
    let bytes = match update.download(
        |chunk, total| { downloaded += chunk as u64; let _ = progress.send(DownloadProgress { downloaded, total }); },
        || {},
    ).await {
        Ok(bytes) => bytes,
        Err(error) => return finish(failure_status(&error.to_string()), Some(update)),
    };
    match update.install(bytes) {
        Ok(()) => {
            // On Windows the installer has taken over and this process is already ending.
            if let Ok(mut inner) = state.0.lock() { inner.busy = false; }
            #[cfg(not(target_os = "windows"))]
            app.restart();
            #[cfg(target_os = "windows")]
            reply(&app, "installing")
        }
        Err(_) => finish("install_failed", Some(update)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_https_packages_from_this_projects_releases_are_accepted() {
        let ok = |u: &str| allowed_artifact(&u.parse().unwrap());
        assert!(ok("https://github.com/Cesare-ml/Repertica-Studio/releases/download/v1.2.0/Repertica-Studio_1.2.0_x64-setup.exe"));
        assert!(!ok("http://github.com/Cesare-ml/Repertica-Studio/releases/download/v1.2.0/a.exe"));
        assert!(!ok("https://github.com/someone-else/Repertica-Studio/releases/download/v1.2.0/a.exe"));
        assert!(!ok("https://github.com/Cesare-ml/Repertica-Studio/archive/main.zip"));
        assert!(!ok("https://github.com.evil.test/Cesare-ml/Repertica-Studio/releases/download/v1/a.exe"));
        assert!(!ok("https://evil.test/Cesare-ml/Repertica-Studio/releases/download/v1/a.exe"));
    }
    #[test]
    fn prereleases_are_not_offered_and_notes_are_bounded() {
        assert!(is_stable("1.2.0") && !is_stable("1.2.0-beta.1") && !is_stable("2.0.0-rc.2"));
        assert_eq!(limit_notes(&"è".repeat(5000)).chars().count(), 4000);
    }
    #[test]
    fn known_older_release_cannot_open_newer_archive() {
        for version in ["0.1.3", "0.1.4", "v0.1.5", "0.1.6", "0.1.7", "0.1.8", "0.1.9", "0.1.10", "0.1.11"] {
            assert_eq!(historical_schema(version), Some(19));
        }
        assert_eq!(historical_schema("0.1.2"), Some(18));
        assert_eq!(historical_schema("0.1.12"), None);
    }
    #[test]
    fn unknown_release_requires_valid_signed_compatibility() {
        let feed = serde_json::json!({"version":"0.1.12", "repertica_schema_version":30,
            "platforms":{"windows-x86_64":{"url":"https://github.com/x","signature":"sig"}}});
        assert!(verified_schema("0.1.12", &feed, "invalid-key").is_none());
        assert!(schema_manifest("0.1.12", 0, &feed).is_none());
        assert!(schema_manifest("0.1.13", 30, &feed).is_none());
        assert_eq!(String::from_utf8(schema_manifest("0.1.12", 30, &feed).unwrap()).unwrap(),
            "repertica-update-schema-v1\n0.1.12\n30\nwindows-x86_64\thttps://github.com/x\tsig\n");
    }
    #[test]
    fn signed_schema_binds_all_platforms_version_and_artifact_signatures() {
        let fixture: Value = serde_json::from_str(include_str!("../../tests/fixtures/update-schema-signed.json")).unwrap();
        let key = fixture["publicKey"].as_str().unwrap();
        let feed = &fixture["feed"];
        assert_eq!(verified_schema("0.1.12", feed, key), Some(30));
        assert_eq!(schema_status(29, "0.1.12", feed, key), None);
        assert_eq!(schema_status(31, "0.1.12", feed, key), Some("incompatible_archive"));
        for field in ["schema", "version", "url", "signature", "extra_platform"] {
            let mut altered = feed.clone();
            match field {
                "schema" => altered["repertica_schema_version"] = 31.into(),
                "version" => altered["version"] = "0.1.13".into(),
                "url" => altered["platforms"]["windows-x86_64"]["url"] = "https://github.com/other".into(),
                "signature" => altered["platforms"]["windows-x86_64"]["signature"] = "different".into(),
                _ => altered["platforms"]["darwin-aarch64"] = serde_json::json!({"url":"https://github.com/other","signature":"other"}),
            }
            let version = altered["version"].as_str().unwrap();
            assert!(verified_schema(version, &altered, key).is_none(), "{field}");
            assert_eq!(schema_status(29, version, &altered, key), Some("unverified_archive"));
        }
        // Previously published releases are bounded by source tags, not unsigned feed claims.
        assert_eq!(verified_schema("0.1.11", &serde_json::json!({"repertica_schema_version":100}), key), Some(19));
    }
    #[test]
    fn backup_check_does_not_skip_unreadable_or_invalid_schedules() {
        let dir = tempfile::tempdir().unwrap();
        let db = crate::db::open(dir.path().into()).unwrap();
        assert!(backup_before_update_core(&db)); // Explicitly disabled.
        {
            let conn = db.conn.lock().unwrap();
            conn.execute("UPDATE backup_schedule SET enabled=1,destination=NULL WHERE singleton=1", []).unwrap();
        }
        assert!(!backup_before_update_core(&db));
        {
            let conn = db.conn.lock().unwrap();
            conn.execute("UPDATE backup_schedule SET destination='relative-path' WHERE singleton=1", []).unwrap();
        }
        assert!(!backup_before_update_core(&db));
        db.conn.lock().unwrap().execute("DELETE FROM backup_schedule", []).unwrap();
        assert!(!backup_before_update_core(&db));
    }
    #[test]
    fn backup_check_does_not_skip_a_poisoned_database_lock() {
        let dir = tempfile::tempdir().unwrap();
        let db = crate::db::open(dir.path().into()).unwrap();
        let _ = std::panic::catch_unwind(|| {
            let _guard = db.conn.lock().unwrap();
            panic!("simulate a failed archive lock");
        });
        assert!(!backup_before_update_core(&db));
    }
    #[test]
    fn failures_are_told_apart() {
        assert_eq!(failure_status("Signature verification failed"), "signature_invalid");
        assert_eq!(failure_status("minisign: bad key"), "signature_invalid");
        assert_eq!(failure_status("connection reset"), "download_failed");
    }
    #[test]
    fn the_feed_is_fixed_https_and_in_this_repository() {
        assert!(FEED.starts_with("https://github.com/Cesare-ml/Repertica-Studio/releases/latest/download/"));
        assert!(FEED.parse::<tauri::Url>().is_ok());
    }
}
