use super::*;

const NOW: i64 = 1_000_000;

/// An installation as it is before this feature: one archive with a work in it.
fn existing() -> (tempfile::TempDir, PathBuf) {
    let tmp = tempfile::tempdir().unwrap();
    let base = tmp.path().join("it.repertica.studio");
    let db = db::open(base.clone()).unwrap();
    insert_work(&db, "a", "Notte");
    db.conn.lock().unwrap()
        .execute("UPDATE studio_settings SET artist_name='Ada Rossi',ui_language='fr' WHERE singleton=1", [])
        .unwrap();
    std::fs::write(base.join("media/foto.jpg"), [1u8, 2, 3]).unwrap();
    (tmp, base)
}
fn insert_work(db: &Database, id: &str, title: &str) {
    db.conn.lock().unwrap()
        .execute("INSERT INTO artworks(id,code,title,status,created_at,updated_at) VALUES(?1,?1,?2,'available','t','t')", [id, title])
        .unwrap();
}
fn titles(db: &Database) -> Vec<String> {
    let conn = db.conn.lock().unwrap();
    let mut statement = conn.prepare("SELECT title FROM artworks ORDER BY title").unwrap();
    let rows = statement.query_map([], |r| r.get(0)).unwrap();
    rows.map(Result::unwrap).collect()
}
fn root(base: &Path) -> PathBuf {
    base.with_file_name("it.repertica.studio.accounts")
}
fn names(accounts: &Accounts, db: &Database) -> Vec<String> {
    accounts.overview(db).accounts.into_iter().map(|a| a.name).collect()
}
fn id_of(accounts: &Accounts, db: &Database, name: &str) -> String {
    accounts.overview(db).accounts.into_iter().find(|a| a.name == name).unwrap().id
}

#[test]
fn an_existing_archive_opens_as_before_and_nothing_new_is_written() {
    let (_tmp, base) = existing();
    let (accounts, db) = boot(base.clone()).unwrap();
    assert!(accounts.is_primary() && !accounts.is_locked());
    assert_eq!(db.directory, base);
    assert_eq!(titles(&db), ["Notte"]);
    assert_eq!(db.backup_tag, None);
    assert!(accounts.title_name().is_none());
    let overview = accounts.overview(&db);
    assert_eq!(overview.accounts.len(), 1);
    assert_eq!(overview.accounts[0].name, "Ada Rossi");
    assert!(!root(&base).exists(), "no registry until an account or a PIN is asked for");
}

#[test]
fn each_account_has_its_own_archive_beside_the_first_one() {
    let (_tmp, base) = existing();
    let (accounts, db) = boot(base.clone()).unwrap();
    accounts.add("  Bruno Neri ", &db).unwrap();
    assert_eq!(accounts.add("bruno neri", &db), Err("account_name_taken".into()));
    assert_eq!(accounts.add("   ", &db), Err("account_name_invalid".into()));
    drop(db);

    let (accounts, db) = boot(base.clone()).unwrap();
    assert!(!accounts.is_primary());
    assert!(titles(&db).is_empty());
    assert!(!db.directory.starts_with(&base), "a restore of the first account must not move the others");
    assert!(db.directory.starts_with(root(&base)));
    assert_eq!(db.backup_tag.as_deref(), Some("bruno-neri"));
    assert_eq!(ui_language(&db).as_deref(), Some("fr"));
    assert_eq!(accounts.title_name().as_deref(), Some("Bruno Neri"));
    assert_eq!(names(&accounts, &db), ["Ada Rossi", "Bruno Neri"]);
    insert_work(&db, "b", "Mattino");

    accounts.activate(PRIMARY).unwrap();
    drop(db);
    let (accounts, db) = boot(base.clone()).unwrap();
    assert!(accounts.is_primary());
    assert_eq!(titles(&db), ["Notte"]);
    assert_eq!(std::fs::read(base.join("media/foto.jpg")).unwrap(), [1, 2, 3]);
    assert_eq!(accounts.activate("../altrove"), Err("account_unknown".into()));
}

#[test]
fn a_pin_closes_the_account_until_it_is_entered() {
    let (_tmp, base) = existing();
    let (accounts, db) = boot(base.clone()).unwrap();
    assert_eq!(accounts.set_pin("12", None, &db, NOW), Err("pin_invalid".into()));
    assert_eq!(accounts.set_pin("abcd", None, &db, NOW), Err("pin_invalid".into()));
    accounts.set_pin("4821", None, &db, NOW).unwrap();
    assert!(!accounts.is_locked(), "setting a PIN does not throw the artist out");
    let stored = std::fs::read_to_string(root(&base).join(REGISTRY_FILE)).unwrap();
    assert!(!stored.contains("4821"));
    drop(db);

    let (accounts, db) = boot(base.clone()).unwrap();
    assert!(accounts.is_locked());
    assert!(!accounts.permits("list_artworks") && !accounts.permits("account_add") && !accounts.permits("account_set_pin"));
    assert!(accounts.permits("account_overview") && accounts.permits("account_unlock") && accounts.permits("account_switch"));
    assert_eq!(accounts.overview(&db).accounts[0].name, "Ada Rossi");

    for _ in 1..FREE_ATTEMPTS {
        assert_eq!(accounts.unlock("0000", NOW), Err("pin_wrong".into()));
    }
    assert_eq!(accounts.unlock("0000", NOW), Err("pin_wait:30".into()));
    assert_eq!(accounts.unlock("4821", NOW + 10), Err("pin_wait:20".into()), "waiting applies to the right PIN too");
    assert_eq!(accounts.unlock("0000", NOW + 30), Err("pin_wait:60".into()));
    assert!(accounts.is_locked());
    accounts.unlock("4821", NOW + 90).unwrap();
    assert!(!accounts.is_locked() && accounts.permits("list_artworks"));
}

#[test]
fn a_clock_moved_back_does_not_shut_the_account_for_good() {
    let (_tmp, base) = existing();
    let (accounts, db) = boot(base).unwrap();
    accounts.set_pin("4821", None, &db, NOW).unwrap();
    for _ in 0..FREE_ATTEMPTS {
        let _ = accounts.unlock("0000", NOW);
    }
    accounts.unlock("4821", NOW - 100_000).unwrap();
}

#[test]
fn the_recovery_code_replaces_a_forgotten_pin() {
    let (_tmp, base) = existing();
    let (accounts, db) = boot(base.clone()).unwrap();
    let code = accounts.set_pin("4821", None, &db, NOW).unwrap();
    assert_eq!(code.len(), 14);
    drop(db);
    let (accounts, db) = boot(base.clone()).unwrap();
    assert_eq!(accounts.recover("AAAA-AAAA-AAAA", NOW), Err("pin_wrong".into()));
    accounts.recover(&format!(" {} ", code.to_lowercase().replace('-', " ")), NOW).unwrap();
    assert!(!accounts.is_locked());
    drop(db);
    let (accounts, db) = boot(base).unwrap();
    assert!(!accounts.is_locked());
    assert!(!accounts.overview(&db).accounts[0].has_pin);
    assert_eq!(titles(&db), ["Notte"]);
}

#[test]
fn changing_or_removing_the_pin_needs_the_current_one() {
    let (_tmp, base) = existing();
    let (accounts, db) = boot(base).unwrap();
    accounts.set_pin("4821", None, &db, NOW).unwrap();
    assert_eq!(accounts.set_pin("9999", None, &db, NOW), Err("pin_wrong".into()));
    assert_eq!(accounts.remove_pin("1111", NOW), Err("pin_wrong".into()));
    accounts.set_pin("9999", Some("4821"), &db, NOW).unwrap();
    assert_eq!(accounts.remove_pin("4821", NOW), Err("pin_wrong".into()));
    accounts.remove_pin("9999", NOW).unwrap();
    assert!(!accounts.overview(&db).accounts[0].has_pin);
}

#[test]
fn assistants_cannot_read_a_protected_account() {
    let (_tmp, base) = existing();
    assert_eq!(assistant_refusal(&base), None);
    let (accounts, db) = boot(base.clone()).unwrap();
    accounts.add("Bruno", &db).unwrap();
    let bruno = accounts.store.archive(&id_of(&accounts, &db, "Bruno"));
    accounts.set_pin("4821", None, &db, NOW).unwrap();
    assert!(assistant_refusal(&base).is_some());
    assert_eq!(assistant_refusal(&bruno), None);
    drop(db);

    accounts.activate(&id_of_registry(&accounts, "Bruno")).unwrap();
    let (other, db) = boot(base.clone()).unwrap();
    other.set_pin("7777", None, &db, NOW).unwrap();
    assert!(assistant_refusal(&bruno).is_some());
}
fn id_of_registry(accounts: &Accounts, name: &str) -> String {
    accounts.store.load().unwrap().accounts.into_iter().find(|a| a.name == name).unwrap().id
}

#[test]
fn a_damaged_registry_is_never_silently_replaced() {
    let (_tmp, base) = existing();
    let (accounts, db) = boot(base.clone()).unwrap();
    accounts.set_pin("4821", None, &db, NOW).unwrap();
    accounts.add("Bruno", &db).unwrap();
    drop(db);
    let main = root(&base).join(REGISTRY_FILE);
    let copy = root(&base).join(REGISTRY_COPY);

    std::fs::write(&main, "rotto").unwrap();
    assert!(accounts.store.load().unwrap().accounts[0].pin.is_some(), "the previous copy still protects");

    std::fs::write(&copy, "rotto").unwrap();
    let (broken, db) = boot(base.clone()).unwrap();
    assert!(broken.is_locked() && broken.is_primary());
    assert_eq!(broken.overview(&db).problem, Some("registry_unreadable"));
    assert!(broken.unlock("4821", NOW).is_err());
    assert!(broken.activate(PRIMARY).is_err());
    assert!(assistant_refusal(&base).is_some());
    assert_eq!(std::fs::read_to_string(&main).unwrap(), "rotto");
    assert_eq!(titles(&db), ["Notte"]);
}

#[test]
fn removing_an_account_takes_it_off_the_list_and_keeps_its_files() {
    let (_tmp, base) = existing();
    let (accounts, db) = boot(base.clone()).unwrap();
    accounts.add("Bruno", &db).unwrap();
    drop(db);
    let (accounts, db) = boot(base.clone()).unwrap();
    accounts.set_pin("7777", None, &db, NOW).unwrap();
    insert_work(&db, "b", "Mattino");
    let bruno = accounts.current().to_string();
    assert_eq!(accounts.remove(PRIMARY, None, NOW), Err("account_primary".into()));
    assert_eq!(accounts.remove(&bruno, Some("7777"), NOW), Err("account_in_use".into()));
    accounts.activate(PRIMARY).unwrap();
    drop(db);

    let (accounts, db) = boot(base).unwrap();
    assert_eq!(accounts.remove(&bruno, None, NOW), Err("pin_wrong".into()));
    let folder = accounts.remove(&bruno, Some("7777"), NOW).unwrap();
    assert_eq!(names(&accounts, &db), ["Ada Rossi"]);
    assert_eq!(titles(&db::open(folder.clone()).unwrap()), ["Mattino"]);
    assert!(assistant_refusal(&folder).is_some());
}

#[test]
fn an_account_whose_folder_is_gone_falls_back_without_creating_an_empty_one() {
    let (_tmp, base) = existing();
    let (accounts, db) = boot(base.clone()).unwrap();
    accounts.add("Bruno", &db).unwrap();
    let archive = accounts.store.archive(&id_of_registry(&accounts, "Bruno"));
    std::fs::remove_dir_all(&archive).unwrap();
    drop(db);
    let (accounts, db) = boot(base).unwrap();
    assert!(accounts.is_primary());
    assert_eq!(accounts.overview(&db).problem, Some("account_unavailable"));
    assert_eq!(titles(&db), ["Notte"]);
    assert!(!archive.exists());
}

#[test]
fn restoring_the_first_account_leaves_the_others_where_they_are() {
    let (tmp, base) = existing();
    std::fs::remove_file(base.join("media/foto.jpg")).unwrap();
    let (accounts, db) = boot(base.clone()).unwrap();
    accounts.add("Bruno", &db).unwrap();
    let bruno = accounts.store.archive(&id_of_registry(&accounts, "Bruno"));
    insert_work(&db::open(bruno.clone()).unwrap(), "b", "Mattino");
    let destination = tmp.path().join("copie");
    std::fs::create_dir(&destination).unwrap();
    backup::create_backup_core(&db, &destination).unwrap();
    let copy = std::fs::read_dir(&destination).unwrap().next().unwrap().unwrap().path();
    insert_work(&db, "c", "Sera");

    backup::restore_backup_core(&db, &copy).unwrap();

    assert_eq!(titles(&db), ["Notte"]);
    assert_eq!(titles(&db::open(bruno).unwrap()), ["Mattino"]);
    assert_eq!(accounts.store.load().unwrap().accounts.len(), 2);
}

#[test]
fn a_repertica_account_belongs_to_one_artist() {
    let (_tmp, base) = existing();
    let (accounts, db) = boot(base.clone()).unwrap();
    accounts.add("Bruno Neri", &db).unwrap();
    drop(db);
    let (accounts, db) = boot(base.clone()).unwrap();
    let bruno = accounts.current().to_string();

    // On Bruno: Ada, the first account, is signed in with online account 7.
    let ada_signed_in = |artist: Option<&str>| artist.is_none().then_some(7);
    assert_eq!(accounts.claim_online_account(7, ada_signed_in), Err("online_account_taken:Ada Rossi".into()));
    assert_eq!(accounts.claim_online_account(8, ada_signed_in), Ok(()));

    // Signed out, but her archive still receives its works from account 7.
    let first = rusqlite::Connection::open(base.join(ARCHIVE_DATABASE)).unwrap();
    assert_eq!(accounts.claim_online_account(7, |_| None), Ok(()), "an archive never connected keeps no account");
    crate::studio_download::automatic::initialize(&first).unwrap();
    first.execute("INSERT INTO studio_archive_preferences VALUES(1,1,'r',7,70)", []).unwrap();
    drop(first);
    assert_eq!(accounts.claim_online_account(7, |_| None), Err("online_account_taken:Ada Rossi".into()));
    drop(db);

    // On Ada: her own account is hers, Bruno's is not.
    accounts.activate(PRIMARY).unwrap();
    let (accounts, _db) = boot(base).unwrap();
    let bruno_signed_in = |artist: Option<&str>| (artist == Some(bruno.as_str())).then_some(9);
    assert_eq!(accounts.claim_online_account(7, bruno_signed_in), Ok(()));
    assert_eq!(accounts.claim_online_account(9, bruno_signed_in), Err("online_account_taken:Bruno Neri".into()));
}
