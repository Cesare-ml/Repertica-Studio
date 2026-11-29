//! Offline purchase-document storage, intentionally independent of SQLite.
//! Reuses the format/size policy of receipt_attachments.rs. Callers must hold
//! the archive mutation lock when publishing a staged file and its DB link.
//! No IPC or migration is registered here. Header checks are not a PDF/image
//! parser or malware scan; never embed a PDF in the WebView.
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File, OpenOptions},
    io::{self, Read, Write},
    path::Path,
};
use uuid::Uuid;

const MAX_BYTES: usize = 12 * 1024 * 1024;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PurchaseDocument {
    pub media_path: String,
    pub original_name: String,
    pub mime_type: String,
    pub size_bytes: u64,
    pub sha256: String,
}

fn invalid(message: &'static str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, message)
}

fn format(bytes: &[u8]) -> Option<(&'static str, &'static str)> {
    if bytes.starts_with(b"%PDF-") { Some(("pdf", "application/pdf")) }
    else if bytes.starts_with(&[0xff, 0xd8, 0xff]) { Some(("jpg", "image/jpeg")) }
    else if bytes.starts_with(&[137, 80, 78, 71, 13, 10, 26, 10]) { Some(("png", "image/png")) }
    else if bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        Some(("webp", "image/webp"))
    } else { None }
}

fn valid_name(name: &str) -> bool {
    !name.is_empty() && name != "." && name != ".."
        && name.chars().count() <= 240
        && !name.chars().any(|c| c.is_control() || c == '/' || c == '\\')
}

// A dedicated namespace prevents confusing expense documents with receipt
// evidence. Require an exact canonical UUID basename, no platform-dependent
// separators, traversal, alternate streams or arbitrary paths.
fn extension(path: &str) -> Option<&str> {
    let name = path.strip_prefix("media/purchase-")?;
    let (id, ext) = name.split_once('.')?;
    let uuid = Uuid::parse_str(id).ok()?;
    if uuid.to_string() != id || uuid.get_version_num() != 4 { return None; }
    match ext { "pdf" | "jpg" | "png" | "webp" => Some(ext), _ => None }
}

fn media_directory(root: &Path) -> io::Result<()> {
    for path in [root.to_path_buf(), root.join("media")] {
        let meta = fs::symlink_metadata(path)?;
        if !meta.is_dir() || meta.file_type().is_symlink() {
            return Err(invalid("Purchase document directory is not a regular directory"));
        }
    }
    Ok(())
}

fn read_bounded(path: &Path) -> io::Result<Vec<u8>> {
    let metadata = fs::symlink_metadata(path)?;
    if !metadata.is_file() || metadata.file_type().is_symlink() {
        return Err(invalid("Purchase document is not a regular file"));
    }
    if metadata.len() == 0 || metadata.len() > MAX_BYTES as u64 {
        return Err(invalid("Purchase document is empty or exceeds 12 MiB"));
    }
    let file = File::open(path)?;
    let opened = file.metadata()?;
    if !opened.is_file() || opened.len() != metadata.len() {
        return Err(invalid("Purchase document changed while opening"));
    }
    let mut bytes = Vec::new();
    file.take(MAX_BYTES as u64 + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 != opened.len() || bytes.len() > MAX_BYTES {
        return Err(invalid("Purchase document changed size while reading"));
    }
    Ok(bytes)
}

/// Copy validated bytes into the local media directory without overwriting.
/// The returned metadata describes the copied bytes, not the external path.
/// A future DB caller must commit the link atomically and clean up a rejected
/// staged copy only after checking ownership and integrity.
pub fn stage(root: &Path, source: &Path) -> io::Result<PurchaseDocument> {
    if !source.is_absolute() { return Err(invalid("Select an absolute purchase document path")); }
    let original_name = source.file_name().and_then(|v| v.to_str())
        .filter(|v| valid_name(v)).ok_or_else(|| invalid("Invalid purchase document name"))?;
    let bytes = read_bounded(source)?;
    let (ext, mime_type) = format(&bytes).ok_or_else(|| invalid("Unsupported purchase document format"))?;
    media_directory(root)?;
    let media_path = format!("media/purchase-{}.{}", Uuid::new_v4(), ext);
    let target = root.join(&media_path);
    write_new(&target, &bytes)?;
    Ok(PurchaseDocument {
        media_path, original_name: original_name.into(), mime_type: mime_type.into(),
        size_bytes: bytes.len() as u64, sha256: format!("{:x}", Sha256::digest(&bytes)),
    })
}

/// Verify metadata, path, size, MIME, extension and SHA-256 before viewing,
/// exporting or authorizing deletion. No repair, overwrite or unlink occurs.
pub fn verified_bytes(root: &Path, document: &PurchaseDocument) -> io::Result<Vec<u8>> {
    let ext = extension(&document.media_path).ok_or_else(|| invalid("Unsafe purchase document path"))?;
    if !valid_name(&document.original_name)
        || document.size_bytes == 0 || document.size_bytes > MAX_BYTES as u64
        || document.sha256.len() != 64
        || !document.sha256.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    {
        return Err(invalid("Invalid purchase document metadata"));
    }
    media_directory(root)?;
    let bytes = read_bounded(&root.join(&document.media_path))?;
    if bytes.len() as u64 != document.size_bytes
        || format(&bytes) != Some((ext, document.mime_type.as_str()))
        || format!("{:x}", Sha256::digest(&bytes)) != document.sha256
    {
        return Err(invalid("Purchase document integrity check failed"));
    }
    Ok(bytes)
}

/// Write a new file only. Never delete an existing target when create_new fails.
/// Assumes the selected parent is not being concurrently replaced by an
/// external process; the caller holds the archive mutation lock.
fn write_new(target: &Path, bytes: &[u8]) -> io::Result<()> {
    let mut output = OpenOptions::new().write(true).create_new(true).open(target)?;
    let written = output.write_all(bytes).and_then(|_| output.sync_all());
    drop(output);
    if let Err(error) = written {
        return match fs::remove_file(target) {
            Ok(()) => Err(error),
            Err(cleanup) => Err(io::Error::other(format!(
                "Purchase document write failed ({error}); partial file cleanup failed ({cleanup})"
            ))),
        };
    }
    Ok(())
}

/// Export a verified copy to an explicitly selected external destination.
/// A future IPC caller must obtain the document from the local expense record,
/// hold the archive lock, and use a native save dialog. No DB changes occur.
/// The output extension must match the verified content; existing files and
/// destinations within the active archive are refused.
pub fn export_copy(root: &Path, document: &PurchaseDocument, destination: &Path)
    -> io::Result<std::path::PathBuf>
{
    let bytes = verified_bytes(root, document)?;
    let ext = extension(&document.media_path).ok_or_else(|| invalid("Unsafe purchase document path"))?;
    if !destination.is_absolute()
        || !destination.extension().and_then(|v| v.to_str())
            .is_some_and(|v| v.eq_ignore_ascii_case(ext) || (ext == "jpg" && v.eq_ignore_ascii_case("jpeg")))
    {
        return Err(invalid("Select an absolute destination with the matching document extension"));
    }
    let name = destination.file_name().and_then(|v| v.to_str())
        .filter(|v| valid_name(v) && !v.contains(':'))
        .ok_or_else(|| invalid("Invalid export filename"))?;
    let parent = destination.parent().ok_or_else(|| invalid("Invalid export directory"))?.canonicalize()?;
    let archive = root.canonicalize()?;
    if !parent.is_dir() || parent.starts_with(&archive) {
        return Err(invalid("Export outside the active archive into an existing directory"));
    }
    let target = parent.join(name);
    write_new(&target, &bytes)?;
    Ok(target)
}

/// Verify purchase documents in an already structurally checked backup.
/// The caller supplies document rows from the read-only SQLite snapshot and
/// manifest records (path, size, SHA-256). This checks their agreement AND the
/// actual bytes, including format. A re-hashed manifest alone cannot hide
/// damage to a document whose original digest remains in SQLite.
/// Neither files nor metadata are changed. Unreferenced files are not removed.
/// Hold the archive lock for live snapshots; use an isolated root for restore.
pub fn verify_backup_documents<'a>(
    root: &Path,
    documents: impl IntoIterator<Item = &'a PurchaseDocument>,
    manifest: impl IntoIterator<Item = (&'a str, u64, &'a str)>,
) -> io::Result<()> {
    let mut by_path = std::collections::HashMap::new();
    for (path, size, digest) in manifest {
        if by_path.insert(path, (size, digest)).is_some() {
            return Err(invalid("Duplicate backup manifest path"));
        }
    }
    for document in documents {
        let expected = (document.size_bytes, document.sha256.as_str());
        if by_path.get(document.media_path.as_str()).copied() != Some(expected) {
            return Err(invalid("Purchase document missing from backup or manifest metadata differs"));
        }
        // Verify one file at a time, never accumulate all document bytes.
        verified_bytes(root, document)?;
    }
    Ok(())
}

/// Outcome of post-transaction cleanup. A retained file is not a failed
/// database mutation: another record still owns it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CleanupOutcome {
    Removed,
    AlreadyMissing,
    StillReferenced,
}

/// Remove a staged copy after a confirmed rollback, or an attachment after a
/// confirmed unlink commit. Never call before the transaction outcome is known.
/// The caller must hold the archive mutation lock across the DB outcome,
/// reference lookup and cleanup; its lookup must include every media owner
/// (including historical certificates), and return Err if uncertain.
/// This helper does not guess ownership from the filename. Changed bytes,
/// unsafe directories and query errors leave the file intact. An I/O error
/// after a successful unlink must be reported as a retained orphan, not as
/// a rolled-back database transaction.
pub fn cleanup_unreferenced(
    root: &Path,
    document: &PurchaseDocument,
    is_referenced: impl FnOnce(&str) -> io::Result<bool>,
) -> io::Result<CleanupOutcome> {
    extension(&document.media_path).ok_or_else(|| invalid("Unsafe purchase document path"))?;
    media_directory(root)?;
    if is_referenced(&document.media_path)? {
        return Ok(CleanupOutcome::StillReferenced);
    }
    let target = root.join(&document.media_path);
    match fs::symlink_metadata(&target) {
        Ok(_) => {},
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            return Ok(CleanupOutcome::AlreadyMissing);
        }
        Err(error) => return Err(error),
    }
    // Do not unlink a replaced file or a symlink even if its pathname belongs
    // to the purchase namespace. As with staging, the lock cannot protect
    // against a hostile external process racing a filesystem operation.
    verified_bytes(root, document)?;
    fs::remove_file(target)?;
    Ok(CleanupOutcome::Removed)
}
