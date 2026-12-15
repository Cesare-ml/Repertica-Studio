//! Puts a verified copy in place of the live archive, part by part.
//!
//! The data folder itself is never renamed: on Windows the web view keeps files open inside it
//! (`EBWebView`) while the application runs, and a folder holding an open file cannot be renamed.
//!
//! One rule makes an interruption harmless: as long as the folder of the previous archive is in
//! place, the restore has not happened, and the previous archive goes back where it was.

use chrono::Utc;
use std::{
    fs, io,
    path::{Path, PathBuf},
    thread,
    time::Duration,
};
use uuid::Uuid;

/// Where the previous archive waits until the new one has opened.
const PREVIOUS: &str = ".restore-previous";
/// The copy of the chosen backup, before it takes its place.
const INCOMING: &str = ".restore-incoming";
const LOCK: &str = ".restore-lock";

const DATABASE: &str = "repertica.sqlite";
const SQLITE_COMPANIONS: &[&str] = &["-wal", "-shm", "-journal"];

/// What belongs to an archive, each with the files SQLite keeps beside it. The database comes
/// first: if something else holds it open, nothing has been moved yet. The thumbnail cache and
/// the assistant permissions leave with their archive.
const PARTS: [(&str, &[&str]); 5] = [
    (DATABASE, SQLITE_COMPANIONS),
    ("media", &[]),
    ("thumbs", &[]),
    ("mcp-control.sqlite", SQLITE_COMPANIONS),
    // Queued publication decisions belong only to the archive that created them.
    ("site-pilot.sqlite", SQLITE_COMPANIONS),
];

fn error(e: impl std::fmt::Display) -> String {
    crate::util::friendly(e)
}

fn present(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok()
}

#[cfg(test)]
thread_local! {
    /// How many moves still succeed before the test pretends the application stopped.
    pub(crate) static MOVES_LEFT: std::cell::Cell<usize> = const { std::cell::Cell::new(usize::MAX) };
}

/// Rename, giving an antivirus or a preview that briefly holds the file the time to let go.
fn rename(from: &Path, to: &Path) -> Result<(), String> {
    #[cfg(test)]
    if MOVES_LEFT.with(|left| {
        let now = left.get();
        left.set(now.saturating_sub(1));
        now == 0
    }) {
        return Err("interrotto dal test".into());
    }
    let mut attempt = 0;
    loop {
        match fs::rename(from, to) {
            Ok(()) => return Ok(()),
            Err(e) if e.kind() == io::ErrorKind::PermissionDenied && attempt < 20 => {
                attempt += 1;
                thread::sleep(Duration::from_millis(100));
            }
            Err(e) => return Err(error(e)),
        }
    }
}

fn unique_name(prefix: &str) -> String {
    format!("{}-{}-{}", prefix, Utc::now().format("%Y%m%d-%H%M%S"), Uuid::new_v4().simple())
}

fn beside(data: &Path, name: &str) -> Result<PathBuf, String> {
    Ok(data.parent().ok_or("Cartella dati non valida")?.join(name))
}

pub(crate) fn incoming(data: &Path) -> PathBuf {
    data.join(INCOMING)
}

/// True when an earlier restore of this archive was not completed.
pub(crate) fn pending(data: &Path) -> bool {
    present(&data.join(PREVIOUS))
}

/// Held while a restore or its recovery moves files, so that a second window of the application
/// cannot undo the work of the first. The system releases it if the application stops.
pub(crate) struct Lock(#[allow(dead_code)] fs::File);

pub(crate) fn lock(data: &Path) -> Result<Lock, String> {
    let file = fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(data.join(LOCK))
        .map_err(error)?;
    file.try_lock().map_err(|_| {
        "Un ripristino è in corso in un'altra finestra di Repertica Studio: attendi che finisca e riprova".to_string()
    })?;
    Ok(Lock(file))
}

/// Move the live archive aside and the copy in `incoming` to its place. Not final until `commit`.
pub(crate) fn swap_in(data: &Path) -> Result<(), String> {
    let previous = data.join(PREVIOUS);
    fs::create_dir(&previous).map_err(error)?;
    for (name, companions) in PARTS {
        // Companions leave before their database, so that a database found among the previous
        // files means all of them are there too.
        for part in companions.iter().map(|suffix| format!("{name}{suffix}")).chain([name.to_string()]) {
            if present(&data.join(&part)) {
                rename(&data.join(&part), &previous.join(&part))?;
            }
        }
    }
    for name in [DATABASE, "media"] {
        rename(&incoming(data).join(name), &data.join(name))?;
    }
    Ok(())
}

/// The point of no return: once the previous archive is renamed, the new one stays.
/// Returns where the previous archive is kept.
pub(crate) fn commit(data: &Path) -> Result<PathBuf, String> {
    let previous = data.join(PREVIOUS);
    let name = unique_name("ReperticaStudio-before-restore");
    let outside = beside(data, &name)?;
    if rename(&previous, &outside).is_ok() {
        return Ok(outside);
    }
    let inside = data.join(&name);
    rename(&previous, &inside)?;
    Ok(inside)
}

/// Put the previous archive back. Whatever took one of its names meanwhile is moved to `spare`.
/// Safe to repeat after being interrupted at any point.
pub(crate) fn roll_back(data: &Path, spare: &Path) -> Result<(), String> {
    let previous = data.join(PREVIOUS);
    if !present(&previous) {
        return Ok(());
    }
    for (name, companions) in PARTS {
        let parts: Vec<String> = companions.iter().map(|suffix| format!("{name}{suffix}")).collect();
        if present(&previous.join(name)) {
            // Everything under these names arrived with the new archive.
            for part in parts.iter().map(String::as_str).chain([name]) {
                if present(&data.join(part)) {
                    fs::create_dir_all(spare).map_err(error)?;
                    rename(&data.join(part), &spare.join(part))?;
                }
            }
            // The database returns before its companions: the reverse of how they left.
            rename(&previous.join(name), &data.join(name))?;
        }
        for part in &parts {
            if present(&previous.join(part)) {
                rename(&previous.join(part), &data.join(part))?;
            }
        }
    }
    // Only an empty folder is removed; anything unexpected in it is kept.
    if fs::remove_dir(&previous).is_err() {
        fs::create_dir_all(spare).map_err(error)?;
        rename(&previous, &spare.join("leftovers"))?;
    }
    Ok(())
}

/// Undo an interrupted restore. Must run before the database is opened.
pub(crate) fn recover(data: &Path) -> Result<(), String> {
    let staged = incoming(data);
    if !pending(data) && !present(&staged) {
        return Ok(());
    }
    let _lock = lock(data)?;
    // What has to make way at startup is kept: it is not ours to delete.
    let kept = beside(data, &unique_name("ReperticaStudio-interrupted-restore"))?;
    roll_back(data, &kept)?;
    if present(&staged) {
        // Only a copy of the chosen backup, which is still where the user keeps it.
        fs::remove_dir_all(&staged).map_err(error)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeMap;

    type Tree = BTreeMap<String, Vec<u8>>;

    fn tree(root: &Path) -> Tree {
        fn walk(root: &Path, folder: &Path, found: &mut Tree) {
            for entry in fs::read_dir(folder).unwrap() {
                let path = entry.unwrap().path();
                let name = path.strip_prefix(root).unwrap().to_string_lossy().replace('\\', "/");
                if path.is_dir() {
                    walk(root, &path, found);
                } else if name != LOCK {
                    found.insert(name, fs::read(&path).unwrap());
                }
            }
        }
        let mut found = Tree::new();
        walk(root, root, &mut found);
        found
    }

    fn write(root: &Path, name: &str, content: &str) {
        let path = root.join(name);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, content).unwrap();
    }

    /// An archive with every part and companion present, and a copy waiting to replace it.
    fn archive(root: &Path) -> PathBuf {
        let data = root.join("data");
        for (name, content) in [
            ("repertica.sqlite", "old database"),
            ("repertica.sqlite-wal", "old write-ahead log"),
            ("repertica.sqlite-shm", "old index"),
            ("media/old.png", "old photo"),
            ("thumbs/old.jpg", "old thumbnail"),
            ("mcp-control.sqlite", "old permissions"),
            ("site-pilot.sqlite", "old publication queue"),
            ("site-pilot.sqlite-wal", "old pending changes"),
            ("EBWebView/state", "web view"),
        ] {
            write(&data, name, content);
        }
        data
    }

    fn stage_copy(data: &Path) {
        write(&incoming(data), "repertica.sqlite", "new database");
        write(&incoming(data), "media/new.png", "new photo");
    }

    /// What opening the new database, or another program, would leave behind.
    fn open_new_archive(data: &Path) {
        write(data, "repertica.sqlite-wal", "new write-ahead log");
        write(data, "repertica.sqlite-shm", "new index");
        write(data, "mcp-control.sqlite", "new permissions");
    }

    fn crash_after(moves: usize) {
        MOVES_LEFT.with(|left| left.set(moves));
    }

    fn no_more_crashes() {
        crash_after(usize::MAX);
    }

    /// The application stops after `moves` moves of a restore. False when it needed fewer.
    fn interrupted_restore(data: &Path, moves: usize) -> bool {
        stage_copy(data);
        crash_after(moves);
        let finished = swap_in(data).and_then(|()| {
            open_new_archive(data);
            commit(data)
        });
        no_more_crashes();
        finished.is_err()
    }

    #[test]
    fn a_restore_stopped_at_any_point_gives_back_the_previous_archive() {
        let mut moves = 0;
        loop {
            let tmp = tempfile::tempdir().unwrap();
            let data = archive(tmp.path());
            let before = tree(&data);
            if !interrupted_restore(&data, moves) {
                break;
            }
            recover(&data).unwrap();
            assert_eq!(tree(&data), before, "stopped after {moves} moves");
            assert!(!pending(&data) && !incoming(&data).exists());
            moves += 1;
        }
        // Database and its two companions, photos, thumbnails, permissions, two in, one commit.
        assert_eq!(moves, 11, "every move should have been interrupted");
    }

    #[test]
    fn a_recovery_stopped_at_any_point_can_be_run_again() {
        let mut moves = 0;
        loop {
            let mut recovery_moves = 0;
            let restore_finished = loop {
                let tmp = tempfile::tempdir().unwrap();
                let data = archive(tmp.path());
                let before = tree(&data);
                if !interrupted_restore(&data, moves) {
                    break true;
                }
                crash_after(recovery_moves);
                let first = recover(&data);
                no_more_crashes();
                recover(&data).unwrap();
                assert_eq!(tree(&data), before, "restore stopped after {moves}, recovery after {recovery_moves}");
                if first.is_ok() {
                    break false;
                }
                recovery_moves += 1;
            };
            if restore_finished {
                break;
            }
            moves += 1;
        }
    }

    #[test]
    fn a_committed_restore_keeps_the_new_archive_and_the_whole_previous_one() {
        let tmp = tempfile::tempdir().unwrap();
        let data = archive(tmp.path());
        let mut before = tree(&data);
        stage_copy(&data);
        swap_in(&data).unwrap();
        let previous = commit(&data).unwrap();
        recover(&data).unwrap();
        assert_eq!(fs::read(data.join("repertica.sqlite")).unwrap(), b"new database");
        assert!(data.join("media/new.png").is_file() && !data.join("media/old.png").exists());
        assert!(data.join("EBWebView/state").is_file());
        before.remove("EBWebView/state");
        assert_eq!(tree(&previous), before);
    }

    #[test]
    fn what_appeared_after_an_interruption_is_kept_not_deleted() {
        let tmp = tempfile::tempdir().unwrap();
        let data = archive(tmp.path());
        stage_copy(&data);
        swap_in(&data).unwrap();
        // For example an older version of the application used before this one starts again.
        write(&data, "media/added-later.png", "added later");
        recover(&data).unwrap();
        assert!(data.join("media/old.png").is_file());
        let kept = fs::read_dir(tmp.path())
            .unwrap()
            .map(|entry| entry.unwrap().path())
            .find(|path| path.file_name().unwrap().to_string_lossy().starts_with("ReperticaStudio-interrupted-restore"))
            .unwrap();
        assert_eq!(fs::read(kept.join("media/added-later.png")).unwrap(), b"added later");
    }

    #[test]
    fn a_second_window_cannot_undo_a_restore_in_progress() {
        let tmp = tempfile::tempdir().unwrap();
        let data = archive(tmp.path());
        stage_copy(&data);
        let held = lock(&data).unwrap();
        swap_in(&data).unwrap();
        assert!(recover(&data).unwrap_err().contains("in corso"));
        assert!(pending(&data), "nothing may be moved back while the restore is running");
        drop(held);
        recover(&data).unwrap();
        assert!(data.join("media/old.png").is_file());
    }
}
