use super::automatic::Remote;
use crate::{commands, media, raw_files};
use chrono::Utc;
use reqwest::{RequestBuilder, StatusCode};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{Read, Seek, Write},
    path::{Path, PathBuf},
    time::Duration,
};
use tempfile::{Builder, NamedTempFile};
use uuid::Uuid;

const MAX_PHOTO_BYTES: u64 = 128 * 1024 * 1024;
const MAX_PREVIEW_BYTES: u64 = 12 * 1024 * 1024;
pub(super) const TABLE: &str = "
CREATE TABLE IF NOT EXISTS studio_archive_assets (
    artwork_id TEXT NOT NULL REFERENCES artworks(id) ON DELETE CASCADE,
    slot TEXT NOT NULL, version TEXT NOT NULL, media_path TEXT NOT NULL,
    original_path TEXT, gallery_id TEXT, caption TEXT, filename TEXT NOT NULL,
    PRIMARY KEY (artwork_id, slot)
);";

#[derive(Clone, Debug, Deserialize, Serialize)]
pub(super) struct Asset {
    slot: String,
    version: String,
    mime: String,
    filename: String,
    caption: Option<String>,
    kind: Option<String>,
    position: i64,
    size: Option<u64>,
    sha256: Option<String>,
}

impl Asset {
    fn is_cover(&self) -> bool { self.slot == "cover" }
    fn is_raw(&self) -> bool { self.slot == "raw" }

    fn validate(&self) -> bool {
        let gallery = self.slot.strip_prefix("gallery-").is_some_and(|id| {
            id.len() <= 10 && !id.starts_with('0') && id.parse::<i32>().is_ok_and(|n| n > 0) &&
                id.bytes().all(|b| b.is_ascii_digit())
        });
        (matches!(self.slot.as_str(), "cover" | "alternate" | "master" | "raw") || gallery)
            && hash_code(&self.version)
            && self.sha256.as_ref().is_none_or(|value| hash_code(value))
            && self.size.is_none_or(|size| size > 0 && size <= if self.is_raw() { raw_files::MAX_RAW_BYTES } else { MAX_PHOTO_BYTES })
            && self.filename.len() <= 1024
    }

    fn name(&self) -> String {
        self.filename.rsplit(['/', '\\']).next().unwrap_or(&self.filename).chars()
            .filter(|value| !value.is_control()).take(200).collect()
    }

    fn gallery_kind(&self) -> &'static str {
        match self.kind.as_deref() {
            Some("DETTAGLIO" | "DETAIL") => "DETAIL",
            Some("FIRMA" | "SIGNATURE") => "SIGNATURE",
            Some("AMBIENTAZIONE" | "IN_SITU" | "CONTESTO") => "IN_SITU",
            Some("MOCKUP" | "DIGITAL_MOCKUP") => "DIGITAL_MOCKUP",
            Some("CORNICE" | "FRAMED") => "FRAMED",
            Some("LAVORAZIONE" | "WORK_IN_PROGRESS") => "WORK_IN_PROGRESS",
            _ => "OTHER",
        }
    }
}

fn hash_code(value: &str) -> bool {
    value.len() == 64 && value.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

pub(super) fn validated(assets: &[Asset]) -> bool {
    let mut slots = std::collections::HashSet::new();
    assets.iter().all(|asset| asset.validate() && slots.insert(&asset.slot))
}

#[derive(Default)]
pub(super) struct Pending {
    pub assets: Vec<Asset>,
}

impl Pending {
    pub(super) fn include_cover(&mut self, manifest: &[Asset]) {
        if !self.assets.iter().any(Asset::is_cover) {
            self.assets.extend(manifest.iter().find(|asset| asset.is_cover()).cloned());
        }
    }
}
fn present(directory: &Path, path: &str) -> bool {
    let file = Path::new(path);
    file.parent().is_some_and(|parent| parent == Path::new("media")) &&
        fs::symlink_metadata(directory.join(file)).is_ok_and(|meta| meta.file_type().is_file() && meta.len() > 0)
}

pub(super) fn pending(conn: &Connection, directory: &Path, artwork: Option<&str>, assets: &[Asset]) -> Result<Pending, String> {
    let mut result = Pending::default();
    let mut stmt = conn.prepare("SELECT version,media_path,original_path FROM studio_archive_assets WHERE artwork_id=?1 AND slot=?2")
        .map_err(|_| "archive_read_failed")?;
    for asset in assets {
        let existing: Option<(String, String, Option<String>)> = stmt.query_row(params![artwork, asset.slot],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?))).optional().map_err(|_| "archive_read_failed")?;
        let already = existing.is_some_and(|(version, path, original)| version == asset.version &&
            present(directory, &path) && original.as_ref().is_none_or(|value| present(directory, value)));
        if !already { result.assets.push(asset.clone()); }
    }
    Ok(result)
}

struct StoredFile {
    relative: String,
    path: PathBuf,
    keep: bool,
}

impl StoredFile {
    fn from_temp(file: NamedTempFile, directory: &Path, extension: &str) -> Result<Self, String> {
        let media = fs::symlink_metadata(directory.join("media")).map_err(|_| "archive_write_failed")?;
        if !media.file_type().is_dir() { return Err("archive_write_failed".into()); }
        let relative = format!("media/studio-{}.{extension}", Uuid::new_v4());
        let path = directory.join(&relative);
        file.persist_noclobber(&path).map_err(|_| "archive_write_failed")?;
        Ok(Self { relative, path, keep: false })
    }
}

impl Drop for StoredFile {
    fn drop(&mut self) { if !self.keep { let _ = fs::remove_file(&self.path); } }
}

struct Download {
    file: NamedTempFile,
    extension: Option<&'static str>,
}

async fn download(request: RequestBuilder, directory: &Path, limit: u64, suffix: &str,
                  asset: Option<&Asset>) -> Result<Download, String> {
    let mut response = request.timeout(Duration::from_secs(600)).send().await.map_err(|_| "studio_network")?;
    match response.status() {
        StatusCode::NOT_FOUND | StatusCode::CONFLICT => return Err("studio_cover_unavailable".into()),
        StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN => return Err("studio_sign_in".into()),
        StatusCode::TOO_MANY_REQUESTS => return Err("studio_rate".into()),
        status if !status.is_success() => return Err("studio_unavailable".into()),
        _ => {}
    }
    let declared = response.content_length();
    if declared.is_some_and(|length| length == 0 || length > limit) { return Err("studio_size".into()); }
    let mut file = Builder::new().prefix("studio-transfer-").suffix(suffix).tempfile_in(directory)
        .map_err(|_| "archive_write_failed")?;
    let mut hash = Sha256::new();
    let mut received = 0u64;
    while let Some(chunk) = response.chunk().await.map_err(|_| "studio_network")? {
        received += chunk.len() as u64;
        if received > limit { return Err("studio_size".into()); }
        hash.update(&chunk);
        file.write_all(&chunk).map_err(|_| "archive_write_failed")?;
    }
    let digest = format!("{:x}", hash.finalize());
    if received == 0 || declared.is_some_and(|length| length != received) ||
        asset.is_some_and(|asset| asset.size.is_some_and(|size| size != received) ||
            asset.sha256.as_ref().is_some_and(|value| value != &digest)) {
        return Err("studio_cover_unavailable".into());
    }
    file.as_file().sync_all().map_err(|_| "archive_write_failed")?;
    file.rewind().map_err(|_| "archive_write_failed")?;
    let mut magic = [0; 16];
    let length = file.read(&mut magic).map_err(|_| "archive_write_failed")?;
    Ok(Download { file, extension: commands::image_type(&magic[..length]).map(|(ext, _)| ext) })
}

fn checked_photo(download: Download, directory: &Path, ext: &'static str) -> Result<StoredFile, String> {
    image::ImageReader::open(download.file.path()).and_then(|reader| reader.with_guessed_format())
        .map_err(|_| "studio_cover_unavailable")?.into_dimensions().map_err(|_| "studio_cover_unavailable")?;
    StoredFile::from_temp(download.file, directory, ext)
}

enum StagedContent {
    Photo { image: StoredFile, original: Option<StoredFile> },
    Raw { file: raw_files::StagedRaw, keep: bool },
}

impl Drop for StagedContent {
    fn drop(&mut self) { if let Self::Raw { file, keep: false } = self { file.discard(); } }
}

struct Staged {
    asset: Asset,
    content: StagedContent,
}

#[derive(Default)]
pub(super) struct Batch(Vec<Staged>);

impl Batch {
    pub(super) async fn download(remote: &Remote, directory: &Path, online_id: i64, pending: Pending) -> Result<Self, String> {
        let mut batch = Self::default();
        for asset in pending.assets {
            let suffix = format!("/{online_id}/assets/{}?version={}", asset.slot, asset.version);
            let name = asset.name();
            let safe_ext = Path::new(&name).extension().and_then(|value| value.to_str())
                .filter(|ext| !ext.is_empty() && ext.len() <= 8 && ext.bytes().all(|b| b.is_ascii_alphanumeric())).unwrap_or("bin");
            let extension_suffix = format!(".{safe_ext}");
            let limit = if asset.is_raw() { raw_files::MAX_RAW_BYTES } else { MAX_PHOTO_BYTES };
            let original = download(remote.get(&suffix), directory, limit, &extension_suffix, Some(&asset)).await?;
            let content = if asset.is_raw() {
                let mut file = raw_files::stage(directory, original.file.path(), limit).map_err(|_| "studio_cover_unavailable")?;
                file.original_name = name;
                StagedContent::Raw { file, keep: false }
            } else if let Some(ext) = original.extension {
                StagedContent::Photo { image: checked_photo(original, directory, ext)?, original: None }
            } else {
                let preview = download(remote.get(&format!("{suffix}&preview=1")), directory, MAX_PREVIEW_BYTES, ".webp", None).await?;
                let ext = preview.extension.ok_or("studio_cover_unavailable")?;
                let image = checked_photo(preview, directory, ext)?;
                let original = StoredFile::from_temp(original.file, directory, safe_ext)?;
                StagedContent::Photo { image, original: Some(original) }
            };
            batch.0.push(Staged { asset, content });
        }
        Ok(batch)
    }

    pub(super) fn cover(&self) -> Option<&str> {
        self.0.iter().find_map(|file| match &file.content {
            StagedContent::Photo { image, .. } if file.asset.is_cover() => Some(image.relative.as_str()),
            _ => None,
        })
    }

    pub(super) fn is_empty(&self) -> bool { self.0.is_empty() }

    pub(super) fn apply(&self, conn: &Connection, artwork_id: &str, primary: bool) -> Result<Vec<String>, String> {
        let mut retired = Vec::new();
        let err = |_| -> String { "archive_write_failed".into() };
        for staged in &self.0 {
            let asset = &staged.asset;
            let previous: Option<(String, Option<String>, Option<String>, Option<String>)> =
                conn.query_row("SELECT media_path,original_path,gallery_id,caption FROM studio_archive_assets WHERE artwork_id=?1 AND slot=?2",
                    params![artwork_id,asset.slot],|row| Ok((row.get(0)?,row.get(1)?,row.get(2)?,row.get(3)?)))
                    .optional().map_err(err)?;
            let previous_path = previous.as_ref().map(|old| old.0.as_str());
            let mut gallery_id = None;
            let (path, original) = match &staged.content {
                StagedContent::Raw { file, .. } => {
                    let local: Option<String> = conn.query_row("SELECT media_path FROM artwork_raw_files WHERE artwork_id=?1",
                        [artwork_id], |row| row.get(0)).optional().map_err(err)?;
                    if local.is_none() || local.as_deref() == previous_path {
                        raw_files::link(conn, artwork_id, file)?;
                    }
                    (file.relative.as_str(), None)
                }
                StagedContent::Photo { image, original } => {
                    if !(primary && asset.is_cover()) {
                        let stamp = Utc::now().to_rfc3339();
                        let caption: Option<String> = asset.caption.as_ref().map(|value| value.chars().take(300).collect());
                        let preserved = if let Some((old_path, _, Some(id), old_caption)) = &previous {
                            let updated = conn.execute("UPDATE artwork_images SET image_path=?1,media_id=NULL,
                                caption=CASE WHEN caption IS ?2 THEN ?3 ELSE caption END
                                WHERE id=?4 AND artwork_id=?5 AND image_path=?6",
                                params![image.relative,old_caption,caption,id,artwork_id,old_path]).map_err(err)?;
                            if updated == 1 { Some(id.clone()) } else { None }
                        } else { None };
                        gallery_id = Some(if let Some(id) = preserved { id } else {
                            let id = Uuid::new_v4().to_string();
                            conn.execute("INSERT INTO artwork_images(id,artwork_id,image_path,caption,created_at,sort_order,kind)
                                VALUES(?1,?2,?3,?4,?5,(SELECT COALESCE(MAX(sort_order)+1,0) FROM artwork_images WHERE artwork_id=?2),?6)",
                                params![id,artwork_id,image.relative,caption,stamp,asset.gallery_kind()]).map_err(err)?;
                            id
                        });
                    }
                    (image.relative.as_str(), original.as_ref().map(|file| file.relative.as_str()))
                }
            };
            conn.execute("INSERT INTO studio_archive_assets(artwork_id,slot,version,media_path,original_path,gallery_id,caption,filename)
                VALUES(?1,?2,?3,?4,?5,?6,?7,?8) ON CONFLICT(artwork_id,slot) DO UPDATE SET
                version=excluded.version,media_path=excluded.media_path,original_path=excluded.original_path,
                gallery_id=excluded.gallery_id,caption=excluded.caption,filename=excluded.filename",
                params![artwork_id,asset.slot,asset.version,path,original,gallery_id,asset.caption,asset.name()]).map_err(err)?;
            if let Some((old, original, _, _)) = previous { retired.push(old); retired.extend(original); }
        }
        Ok(retired)
    }

    pub(super) fn keep(mut self, conn: &Connection, directory: &Path, retired: Vec<String>) {
        for staged in &mut self.0 {
            match &mut staged.content {
                StagedContent::Photo { image, original } => {
                    image.keep = true;
                    if let Some(file) = original { file.keep = true; }
                }
                StagedContent::Raw { keep, .. } => *keep = true,
            }
        }
        for path in retired { media::remove_file_unless_catalogued(conn, directory, &path); }
    }
}

pub(crate) fn paths(conn: &Connection) -> rusqlite::Result<Vec<String>> {
    let exists: bool = conn.query_row("SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE name='studio_archive_assets' AND type='table')",
        [], |row| row.get(0))?;
    if !exists { return Ok(Vec::new()); }
    let mut stmt = conn.prepare("SELECT media_path FROM studio_archive_assets UNION SELECT original_path FROM studio_archive_assets WHERE original_path IS NOT NULL")?;
    let result = stmt.query_map([], |row| row.get(0))?.collect();
    result
}

pub(crate) fn references(conn: &Connection, path: &str) -> rusqlite::Result<bool> {
    let exists: bool = conn.query_row("SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE name='studio_archive_assets' AND type='table')",
        [], |row| row.get(0))?;
    if !exists { return Ok(false); }
    conn.query_row("SELECT EXISTS(SELECT 1 FROM studio_archive_assets WHERE media_path=?1 OR original_path=?1)",
        [path], |row| row.get(0))
}

