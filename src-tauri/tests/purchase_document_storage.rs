// Compile the independent storage module without mounting IPC or changing
// lib.rs, schema, backup semantics or any other agent's integration branch.
#[path = "../src/purchase_document_storage.rs"]
mod storage;
use std::fs;
use tempfile::TempDir;

fn fixture() -> TempDir {
    let root = tempfile::tempdir().unwrap();
    fs::create_dir(root.path().join("media")).unwrap();
    root
}
const PDF: &[u8] = b"%PDF-1.7\nsynthetic fixture\n%%EOF";

#[test]
fn supported_headers_are_copied_and_verified_without_original() {
    let root = fixture();
    let cases: &[(&[u8], &str, &str)] = &[
        (PDF, "pdf", "application/pdf"),
        (&[255,216,255,1], "jpg", "image/jpeg"),
        (&[137,80,78,71,13,10,26,10,1], "png", "image/png"),
        (b"RIFF0000WEBPfixture", "webp", "image/webp"),
    ];
    for &(bytes, ext, mime) in cases {
        let source = root.path().join("purchase.bin");
        fs::write(&source, bytes).unwrap();
        let doc = storage::stage(root.path(), &source).unwrap();
        assert!(doc.media_path.ends_with(format!(".{ext}").as_str()));
        assert_eq!(doc.original_name, "purchase.bin");
        assert_eq!(doc.mime_type.as_str(), mime);
        assert_eq!(doc.size_bytes, bytes.len() as u64);
        fs::remove_file(source).unwrap();
        assert_eq!(storage::verified_bytes(root.path(), &doc).unwrap().as_slice(), bytes);
    }
    assert_eq!(fs::read_dir(root.path().join("media")).unwrap().count(), 4);
}

#[test]
fn rejects_unsupported_empty_oversized_and_relative_sources_without_writes() {
    let root = fixture();
    let source = root.path().join("input.pdf");
    assert!(storage::stage(root.path(), &source).is_err());
    for bytes in [b"not a PDF".as_slice(), b"".as_slice()] {
        fs::write(&source, bytes).unwrap();
        assert!(storage::stage(root.path(), &source).is_err());
    }
    fs::File::create(&source).unwrap().set_len(12 * 1024 * 1024 + 1).unwrap();
    assert!(storage::stage(root.path(), &source).is_err());
    assert!(storage::stage(root.path(), std::path::Path::new("input.pdf")).is_err());
    assert_eq!(fs::read_dir(root.path().join("media")).unwrap().count(), 0);
}

#[test]
fn same_source_twice_keeps_both_copies_and_tampering_does_not_delete() {
    let root = fixture();
    let source = root.path().join("bill.pdf");
    fs::write(&source, PDF).unwrap();
    let first = storage::stage(root.path(), &source).unwrap();
    let second = storage::stage(root.path(), &source).unwrap();
    assert_ne!(first.media_path, second.media_path);
    let path = root.path().join(&first.media_path);
    let mut changed = PDF.to_vec();
    changed[10] ^= 1;
    fs::write(&path, &changed).unwrap();
    assert!(storage::verified_bytes(root.path(), &first).is_err());
    assert_eq!(fs::read(path).unwrap(), changed);
    assert_eq!(storage::verified_bytes(root.path(), &second).unwrap().as_slice(), PDF);
}

#[test]
fn metadata_and_namespace_are_checked_before_reading() {
    let root = fixture();
    let source = root.path().join("bill.pdf");
    fs::write(&source, PDF).unwrap();
    let doc = storage::stage(root.path(), &source).unwrap();
    for path in ["../bill.pdf", "media/../bill.pdf", "media\\purchase.pdf",
        "media/receipt-123.pdf", "media/purchase-123.pdf", "/tmp/bill.pdf"] {
        let mut invalid = doc.clone();
        invalid.media_path = path.into();
        assert!(storage::verified_bytes(root.path(), &invalid).is_err(), "{path}");
    }
    let mut invalid = doc.clone();
    invalid.media_path = doc.media_path.replace(".pdf", ".png");
    fs::copy(root.path().join(&doc.media_path), root.path().join(&invalid.media_path)).unwrap();
    assert!(storage::verified_bytes(root.path(), &invalid).is_err());
    let mut invalid = doc.clone();
    invalid.size_bytes += 1;
    assert!(storage::verified_bytes(root.path(), &invalid).is_err());
    let mut invalid = doc.clone();
    invalid.mime_type = "image/png".into();
    assert!(storage::verified_bytes(root.path(), &invalid).is_err());
    let mut invalid = doc.clone();
    invalid.sha256 = "0".repeat(64);
    assert!(storage::verified_bytes(root.path(), &invalid).is_err());
    let mut invalid = doc.clone();
    invalid.original_name = "../bill.pdf".into();
    assert!(storage::verified_bytes(root.path(), &invalid).is_err());
    fs::remove_file(root.path().join(&doc.media_path)).unwrap();
    assert!(storage::verified_bytes(root.path(), &doc).is_err());
}

#[cfg(unix)]
#[test]
fn rejects_symlink_source_stored_file_and_media_directory() {
    use std::os::unix::fs::symlink;
    let root = fixture();
    let outside = tempfile::tempdir().unwrap();
    let source = outside.path().join("bill.pdf");
    fs::write(&source, PDF).unwrap();
    let alias = root.path().join("alias.pdf");
    symlink(&source, &alias).unwrap();
    assert!(storage::stage(root.path(), &alias).is_err());
    let doc = storage::stage(root.path(), &source).unwrap();
    let path = root.path().join(&doc.media_path);
    fs::remove_file(&path).unwrap();
    symlink(&source, &path).unwrap();
    assert!(storage::verified_bytes(root.path(), &doc).is_err());
    fs::rename(root.path().join("media"), root.path().join("old-media")).unwrap();
    symlink(outside.path(), root.path().join("media")).unwrap();
    assert!(storage::stage(root.path(), &source).is_err());
    assert_eq!(fs::read_dir(outside.path()).unwrap().count(), 1);
    assert_eq!(fs::read(source).unwrap().as_slice(), PDF);
}

#[test]
fn accepts_exact_size_limit_and_refuses_over_limit_without_new_file() {
    let root = fixture();
    let source = root.path().join("large.pdf");
    let mut bytes = vec![0; 12 * 1024 * 1024];
    bytes[..PDF.len()].copy_from_slice(PDF);
    fs::write(&source, &bytes).unwrap();
    let document = storage::stage(root.path(), &source).unwrap();
    assert_eq!(storage::verified_bytes(root.path(), &document).unwrap(), bytes);
    fs::OpenOptions::new().write(true).open(&source).unwrap()
        .set_len(12 * 1024 * 1024 + 1).unwrap();
    assert!(storage::stage(root.path(), &source).is_err());
    assert_eq!(fs::read_dir(root.path().join("media")).unwrap().count(), 1);
}

#[test]
fn export_verified_copy_preserves_original_and_existing_destination() {
    let root = fixture();
    let outside = tempfile::tempdir().unwrap();
    let source = root.path().join("bill.pdf");
    fs::write(&source, PDF).unwrap();
    let doc = storage::stage(root.path(), &source).unwrap();
    fs::remove_file(&source).unwrap();
    let output = outside.path().join("document.PDF");
    let written = storage::export_copy(root.path(), &doc, &output).unwrap();
    assert_eq!(fs::read(written).unwrap().as_slice(), PDF);
    fs::write(&output, b"existing external file").unwrap();
    assert_eq!(storage::export_copy(root.path(), &doc, &output).unwrap_err().kind(),
        std::io::ErrorKind::AlreadyExists);
    assert_eq!(fs::read(&output).unwrap().as_slice(), b"existing external file");
    assert_eq!(storage::verified_bytes(root.path(), &doc).unwrap().as_slice(), PDF);
}

#[test]
fn export_rejects_corruption_wrong_extension_and_archive_destinations() {
    let root = fixture();
    let outside = tempfile::tempdir().unwrap();
    let source = root.path().join("bill.pdf");
    fs::write(&source, PDF).unwrap();
    let doc = storage::stage(root.path(), &source).unwrap();
    for output in [root.path().join("copy.pdf"), root.path().join("media/copy.pdf"),
        outside.path().join("wrong.jpg"), outside.path().join("missing/copy.pdf"),
        std::path::PathBuf::from("relative.pdf")] {
        assert!(storage::export_copy(root.path(), &doc, &output).is_err(), "{output:?}");
    }
    let output = outside.path().join("corrupt.pdf");
    let mut changed = PDF.to_vec();
    changed[10] ^= 1;
    fs::write(root.path().join(&doc.media_path), &changed).unwrap();
    assert!(storage::export_copy(root.path(), &doc, &output).is_err());
    assert!(!output.exists());
    assert_eq!(fs::read_dir(outside.path()).unwrap().count(), 0);
    assert_eq!(fs::read_dir(root.path().join("media")).unwrap().count(), 1);
    assert_eq!(fs::read(root.path().join(&doc.media_path)).unwrap(), changed);
}

#[test]
fn export_accepts_jpeg_extension_alias() {
    let root = fixture();
    let outside = tempfile::tempdir().unwrap();
    let source = root.path().join("bill.jpg");
    let bytes = [255, 216, 255, 1];
    fs::write(&source, bytes).unwrap();
    let doc = storage::stage(root.path(), &source).unwrap();
    let output = outside.path().join("bill.JPEG");
    storage::export_copy(root.path(), &doc, &output).unwrap();
    assert_eq!(fs::read(output).unwrap().as_slice(), bytes.as_slice());
}

#[cfg(unix)]
#[test]
fn export_rejects_symlink_to_archive_and_existing_symlink_target() {
    use std::os::unix::fs::symlink;
    let root = fixture();
    let outside = tempfile::tempdir().unwrap();
    let source = root.path().join("bill.pdf");
    fs::write(&source, PDF).unwrap();
    let doc = storage::stage(root.path(), &source).unwrap();
    let alias = outside.path().join("archive");
    symlink(root.path(), &alias).unwrap();
    assert!(storage::export_copy(root.path(), &doc, &alias.join("copy.pdf")).is_err());
    assert!(!root.path().join("copy.pdf").exists());
    let existing = outside.path().join("existing.pdf");
    fs::write(&existing, b"keep").unwrap();
    let target = outside.path().join("alias.pdf");
    symlink(&existing, &target).unwrap();
    assert!(storage::export_copy(root.path(), &doc, &target).is_err());
    assert_eq!(fs::read(existing).unwrap().as_slice(), b"keep");
    assert!(fs::symlink_metadata(target).unwrap().file_type().is_symlink());
}

fn manifest_entry(doc: &storage::PurchaseDocument) -> (&str, u64, &str) {
    (&doc.media_path, doc.size_bytes, &doc.sha256)
}

#[test]
fn backup_verifies_multiple_documents_and_preserves_unreferenced_media() {
    let root = fixture();
    let source = root.path().join("bill.pdf");
    fs::write(&source, PDF).unwrap();
    let first = storage::stage(root.path(), &source).unwrap();
    let second = storage::stage(root.path(), &source).unwrap();
    let unreferenced = storage::stage(root.path(), &source).unwrap();
    fs::remove_file(&source).unwrap();
    let manifest = [manifest_entry(&first), manifest_entry(&second), manifest_entry(&unreferenced)];
    storage::verify_backup_documents(root.path(), [&first, &second], manifest).unwrap();
    assert_eq!(fs::read_dir(root.path().join("media")).unwrap().count(), 3);
    assert_eq!(storage::verified_bytes(root.path(), &unreferenced).unwrap(), PDF);
}

#[test]
fn backup_rejects_missing_duplicate_and_inconsistent_manifest_records() {
    let root = fixture();
    let source = root.path().join("bill.pdf");
    fs::write(&source, PDF).unwrap();
    let doc = storage::stage(root.path(), &source).unwrap();
    let entry = manifest_entry(&doc);
    assert!(storage::verify_backup_documents(root.path(), [&doc], []).is_err());
    assert!(storage::verify_backup_documents(root.path(), [&doc], [entry, entry]).is_err());
    assert!(storage::verify_backup_documents(root.path(), [&doc],
        [(entry.0, entry.1 + 1, entry.2)]).is_err());
    let wrong = "0".repeat(64);
    assert!(storage::verify_backup_documents(root.path(), [&doc],
        [(entry.0, entry.1, wrong.as_str())]).is_err());
    assert_eq!(storage::verified_bytes(root.path(), &doc).unwrap(), PDF);
}

#[test]
fn backup_rejects_changed_bytes_even_if_manifest_is_rehashed() {
    use sha2::{Digest, Sha256};
    let root = fixture();
    let source = root.path().join("bill.pdf");
    fs::write(&source, PDF).unwrap();
    let doc = storage::stage(root.path(), &source).unwrap();
    let target = root.path().join(&doc.media_path);
    let mut changed = PDF.to_vec();
    changed[10] ^= 1;
    fs::write(&target, &changed).unwrap();
    let rehashed = format!("{:x}", Sha256::digest(&changed));
    assert!(storage::verify_backup_documents(root.path(), [&doc],
        [manifest_entry(&doc)]).is_err());
    assert!(storage::verify_backup_documents(root.path(), [&doc],
        [(&doc.media_path[..], doc.size_bytes, rehashed.as_str())]).is_err());
    assert_eq!(fs::read(&target).unwrap(), changed);
}

#[test]
fn backup_rejects_missing_file_and_invalid_snapshot_metadata() {
    let root = fixture();
    let source = root.path().join("bill.pdf");
    fs::write(&source, PDF).unwrap();
    let doc = storage::stage(root.path(), &source).unwrap();
    let mut malformed = doc.clone();
    malformed.mime_type = "image/png".into();
    assert!(storage::verify_backup_documents(root.path(), [&malformed],
        [manifest_entry(&doc)]).is_err());
    fs::remove_file(root.path().join(&doc.media_path)).unwrap();
    assert!(storage::verify_backup_documents(root.path(), [&doc],
        [manifest_entry(&doc)]).is_err());
}


#[test]
fn cleanup_removes_only_verified_unreferenced_copy_and_is_idempotent() {
    let root = fixture();
    let source = root.path().join("bill.pdf");
    fs::write(&source, PDF).unwrap();
    let document = storage::stage(root.path(), &source).unwrap();
    let other = storage::stage(root.path(), &source).unwrap();
    assert_eq!(storage::cleanup_unreferenced(root.path(), &document, |path| {
        assert_eq!(path, document.media_path.as_str());
        Ok(false)
    }).unwrap(), storage::CleanupOutcome::Removed);
    assert_eq!(storage::cleanup_unreferenced(root.path(), &document, |_| Ok(false)).unwrap(),
        storage::CleanupOutcome::AlreadyMissing);
    assert_eq!(storage::verified_bytes(root.path(), &other).unwrap().as_slice(), PDF);
    assert_eq!(fs::read(&source).unwrap().as_slice(), PDF);
    assert_eq!(fs::read_dir(root.path().join("media")).unwrap().count(), 1);
}

#[test]
fn cleanup_preserves_shared_file_and_fails_closed_on_reference_query_error() {
    let root = fixture();
    let source = root.path().join("bill.pdf");
    fs::write(&source, PDF).unwrap();
    let doc = storage::stage(root.path(), &source).unwrap();
    let db = rusqlite::Connection::open_in_memory().unwrap();
    db.execute_batch("CREATE TABLE media_owners(path TEXT NOT NULL)").unwrap();
    db.execute("INSERT INTO media_owners VALUES (?1)", [&doc.media_path]).unwrap();
    let lookup = |path: &str| -> std::io::Result<bool> {
        db.query_row("SELECT EXISTS(SELECT 1 FROM media_owners WHERE path=?1)", [path], |row| row.get(0))
            .map_err(std::io::Error::other)
    };
    assert_eq!(storage::cleanup_unreferenced(root.path(), &doc, lookup).unwrap(),
        storage::CleanupOutcome::StillReferenced);
    assert_eq!(storage::verified_bytes(root.path(), &doc).unwrap().as_slice(), PDF);
    db.execute_batch("DROP TABLE media_owners").unwrap();
    assert!(storage::cleanup_unreferenced(root.path(), &doc, lookup).is_err());
    assert_eq!(storage::verified_bytes(root.path(), &doc).unwrap().as_slice(), PDF);
}

#[test]
fn cleanup_never_unlinks_corrupt_bytes_or_an_unsafe_path() {
    let root = fixture();
    let source = root.path().join("bill.pdf");
    fs::write(&source, PDF).unwrap();
    let doc = storage::stage(root.path(), &source).unwrap();
    let target = root.path().join(&doc.media_path);
    let mut changed = PDF.to_vec();
    changed[10] ^= 1;
    fs::write(&target, &changed).unwrap();
    assert!(storage::cleanup_unreferenced(root.path(), &doc, |_| Ok(false)).is_err());
    assert_eq!(fs::read(target).unwrap(), changed);
    let mut unsafe_doc = doc.clone();
    unsafe_doc.media_path = "../bill.pdf".into();
    assert!(storage::cleanup_unreferenced(root.path(), &unsafe_doc, |_| {
        panic!("unsafe path must be rejected before lookup")
    }).is_err());
    assert_eq!(fs::read(source).unwrap().as_slice(), PDF);
}

#[cfg(unix)]
#[test]
fn cleanup_refuses_dangling_symlink_and_replaced_media_directory() {
    use std::os::unix::fs::symlink;
    let root = fixture();
    let outside = tempfile::tempdir().unwrap();
    let source = outside.path().join("bill.pdf");
    fs::write(&source, PDF).unwrap();
    let doc = storage::stage(root.path(), &source).unwrap();
    let target = root.path().join(&doc.media_path);
    fs::remove_file(&target).unwrap();
    symlink(outside.path().join("missing.pdf"), &target).unwrap();
    assert!(storage::cleanup_unreferenced(root.path(), &doc, |_| Ok(false)).is_err());
    assert!(fs::symlink_metadata(&target).unwrap().file_type().is_symlink());
    fs::rename(root.path().join("media"), root.path().join("old-media")).unwrap();
    symlink(outside.path(), root.path().join("media")).unwrap();
    assert!(storage::cleanup_unreferenced(root.path(), &doc, |_| Ok(false)).is_err());
    assert_eq!(fs::read(source).unwrap().as_slice(), PDF);
}
