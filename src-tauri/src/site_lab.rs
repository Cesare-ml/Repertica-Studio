//! Isolated desktop harness. No updater, background services, import, MCP,
//! arbitrary files, user archive selection or Auctions management commands.
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File, OpenOptions},
    io::{self, Write},
    path::{Path, PathBuf},
};

const ID: &str = "it.repertica.studio.sitelab";
const MARKER: &[u8] = b"Repertica Studio Lab / synthetic portfolio / v1\n";
const ORIGIN_SHA256: &str = "ca81cdf3a3900a26757892e6fde3f72f9389c0e2da2be998d1b318c9e419d01d";

// Pin the assigned pilot origin before DNS or transfer of a publisher key.
// This digest is a destination check. Only the server can authorize a tester.
pub(crate) fn destination(origin: &str, site: Option<&str>) -> Result<(), String> {
    if !origin.starts_with("https://stage-portfolio.")
        || format!("{:x}", Sha256::digest(origin.as_bytes())) != ORIGIN_SHA256
        || site.is_some_and(|s| s != "portfolio-pilot")
    {
        return Err("invalid_site".into());
    }
    Ok(())
}

fn invalid() -> io::Error {
    io::Error::other("Unexpected Studio Lab data directory")
}

fn inspect(path: &Path, directory: bool) -> io::Result<()> {
    let m = fs::symlink_metadata(path)?;
    if m.file_type().is_symlink() || (directory && !m.is_dir()) || (!directory && !m.is_file()) {
        return Err(invalid());
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if m.file_attributes() & 0x400 != 0 { return Err(invalid()); } // also junctions
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if !directory && m.nlink() != 1 { return Err(invalid()); }
    }
    Ok(())
}

// Do not adopt an existing folder, even an empty one. The marker also holds
// an exclusive process lock until the database and window are shut down.
fn reserve(root: &Path) -> io::Result<(PathBuf, File)> {
    if !root.is_absolute() || root.file_name() != Some(std::ffi::OsStr::new(ID)) {
        return Err(invalid());
    }
    fs::create_dir_all(root)?;
    inspect(root, true)?;
    let directory = root.join("samples-v1");
    let fresh = match fs::create_dir(&directory) {
        Ok(()) => true,
        Err(e) if e.kind() == io::ErrorKind::AlreadyExists => false,
        Err(e) => return Err(e),
    };
    inspect(&directory, true)?;
    let stamp = directory.join("lab-profile");
    if !fresh {
        inspect(&stamp, false)?;
        if fs::read(&stamp)? != MARKER { return Err(invalid()); }
    }
    let mut lock = OpenOptions::new().read(true).write(true).create_new(fresh).open(stamp)?;
    lock.try_lock().map_err(|_| io::Error::other("Studio Lab is already running"))?;
    if fresh {
        lock.write_all(MARKER)?;
        lock.sync_all()?;
    }
    for item in fs::read_dir(&directory)? {
        let entry = item?;
        let file = entry.path();
        let media = entry.file_name() == "media";
        inspect(&file, media)?;
        if media {
            for child in fs::read_dir(&file)? { inspect(&child?.path(), false)?; }
        }
    }
    Ok((directory, lock))
}

#[cfg(feature = "site-lab")]
pub fn run() {
    use crate::{auction_online, db, lab_samples, site_pilot};
    use tauri::Manager;
    let context = tauri::generate_context!();
    let config = context.config();
    // A plain cargo build without the dedicated overlay must fail closed.
    assert!(config.identifier == ID && !config.bundle.active && config.build.dev_url.is_none()
        && config.app.windows.len() == 1 && config.app.windows[0].label == "site-lab");
    tauri::Builder::default()
        .manage(auction_online::AuctionSession::default())
        .setup(|app| {
            let (dir, guard) = reserve(&app.path().app_local_data_dir()?)?;
            app.manage(guard);
            let database = db::open(dir)?;
            lab_samples::seed(&database).map_err(io::Error::other)?;
            app.manage(database);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            auction_online::auction_connection_status,
            auction_online::auction_sign_in,
            auction_online::auction_sign_out,
            site_pilot::site_pilot,
            lab_samples::lab_samples,
            lab_samples::lab_variation
        ])
        .run(context)
        .expect("Unable to open Studio Lab");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn never_adopt_the_standard_archive_or_an_unmarked_directory() {
        let temp = tempfile::tempdir().unwrap();
        let original = temp.path().join("it.repertica.studio");
        assert!(reserve(&original).is_err());
        assert!(!original.exists());
        let root = temp.path().join(ID);
        let foreign = root.join("samples-v1");
        fs::create_dir_all(&foreign).unwrap();
        let file = foreign.join("repertica.sqlite");
        fs::write(&file, b"not studio lab").unwrap();
        assert!(reserve(&root).is_err());
        assert_eq!(fs::read(&file).unwrap(), b"not studio lab");
        assert!(!foreign.join("lab-profile").exists());
    }

    #[test]
    fn lab_profile_reopens_and_refuses_a_second_writer() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join(ID);
        let (dir, guard) = reserve(&root).unwrap();
        assert!(reserve(&root).is_err());
        drop(guard);
        assert_eq!(reserve(&root).unwrap().0, dir);
    }

    #[cfg(unix)]
    #[test]
    fn a_link_must_not_redirect_initialization_into_a_real_archive() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join(ID);
        let (dir, guard) = reserve(&root).unwrap();
        drop(guard);
        std::os::unix::fs::symlink(temp.path(), dir.join("media")).unwrap();
        assert!(reserve(&root).is_err());
    }

    #[test]
    fn a_similar_stage_name_is_not_a_valid_recipient() {
        for host in ["https://stage-portfolio.example.org","https://stage-portfolio.example.org/other",
            "http://stage-portfolio.example.org","https://auctions.repertica.com"] {
            assert!(destination(host, None).is_err());
        }
    }
}
