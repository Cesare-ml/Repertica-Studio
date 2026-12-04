use super::*;
use crate::{backup, db};
use std::fs;
use std::io::{BufRead, BufReader, Cursor, Read, Write};
use std::net::TcpListener;
use std::path::Path;
use std::thread;

fn row(id: i64, owner: i64, title: &str) -> Value {
    json!({"id":id, "id_utente_proprietario":owner, "titolo":title, "codice_archivio":format!("A-{id}"),
        "stato":"RISERVATA", "anno_realizzazione":"2025", "larghezza_cm":"25.5", "altezza_cm":50, "firma_presente":true})
}

fn image() -> Vec<u8> {
    let mut buffer = Cursor::new(Vec::new());
    image::DynamicImage::new_rgb8(2, 3)
        .write_to(&mut buffer, image::ImageFormat::Png)
        .unwrap();
    buffer.into_inner()
}

fn fixture() -> (tempfile::TempDir, Database) {
    let dir = tempfile::tempdir().unwrap();
    let db = db::open(dir.path().join("archive")).unwrap();
    db.conn.lock().unwrap().execute_batch(TABLE).unwrap();
    (dir, db)
}

fn save(db: &Database, value: &Value, owner: i64, cover: Option<&[u8]>) -> Result<Action, String> {
    let work = Work::read(value, owner).unwrap();
    apply(db, owner, &work, &work.digest().unwrap(), cover)
}

#[test]
fn sculpture_download_distinguishes_legacy_omission_from_explicit_false() {
    let (_directory, db) = fixture();
    let mut source = row(1, 11, "Studio");
    source["is_sculpture"] = json!(true);
    source["profondita_cm"] = json!(12.5);
    assert!(matches!(save(&db, &source, 11, None), Ok(Action::New)));
    let read = || db.conn.lock().unwrap().query_row("SELECT is_sculpture,depth_cm FROM artworks", [],
        |r| Ok((r.get::<_,bool>(0)?, r.get::<_,f64>(1)?))).unwrap();
    assert_eq!(read(), (true, 12.5));
    source.as_object_mut().unwrap().remove("is_sculpture");
    source["titolo"] = json!("Titolo rivisto");
    assert!(matches!(save(&db, &source, 11, None), Ok(Action::Update(..))));
    assert_eq!(read(), (true, 12.5));
    source["is_sculpture"] = json!(false);
    assert!(matches!(save(&db, &source, 11, None), Ok(Action::Update(..))));
    assert_eq!(read(), (false, 12.5));
}

#[test]
fn auction_identity_returns_only_existing_local_uuid_and_verified_download_mapping() {
    let (_dir,db)=fixture();
    save(&db,&row(42,11,"Opera"),11,None).unwrap();
    let conn=db.conn.lock().unwrap();
    let id:String=conn.query_row("SELECT artwork_id FROM studio_online_downloads WHERE owner_id=11 AND online_id=42",[],|r|r.get(0)).unwrap();
    let identity=resolve_auction_artwork_identity(&conn,&id).unwrap();
    assert_eq!(identity.local_id,id);
    assert_eq!(identity.online_id.as_deref(),Some("42"));
    assert!(resolve_auction_artwork_identity(&conn,"not-a-uuid").is_err());
    assert!(resolve_auction_artwork_identity(&conn,&Uuid::new_v4().to_string()).is_err());
}

#[test]
fn auction_identity_refuses_multiple_online_mappings_without_changing_them() {
    let (_dir,db)=fixture();
    save(&db,&row(42,11,"Opera"),11,None).unwrap();
    let conn=db.conn.lock().unwrap();
    let id:String=conn.query_row("SELECT artwork_id FROM studio_online_downloads WHERE owner_id=11 AND online_id=42",[],|r|r.get(0)).unwrap();
    // The standard schema has UNIQUE(artwork_id). Model an older or altered
    // archive lacking that constraint, without changing any real archive.
    conn.execute_batch("DROP TABLE studio_online_downloads; CREATE TABLE studio_online_downloads (owner_id INTEGER NOT NULL, online_id INTEGER NOT NULL, artwork_id TEXT NOT NULL, source_digest TEXT NOT NULL, local_stamp TEXT NOT NULL, local_image TEXT, PRIMARY KEY(owner_id,online_id));").unwrap();
    conn.execute("INSERT INTO studio_online_downloads(owner_id,online_id,artwork_id,source_digest,local_stamp) VALUES(11,42,?1,'digest','stamp')",[&id]).unwrap();
    conn.execute("INSERT INTO studio_online_downloads(owner_id,online_id,artwork_id,source_digest,local_stamp) VALUES(12,43,?1,'digest','stamp')",[&id]).unwrap();
    assert_eq!(resolve_auction_artwork_identity(&conn,&id).err().as_deref(),Some("artwork_mapping_ambiguous"));
    assert_eq!(conn.query_row("SELECT count(*) FROM studio_online_downloads WHERE artwork_id=?1",[&id],|r|r.get::<_,i64>(0)).unwrap(),2);
}

#[test]
fn legacy_text_artwork_ids_get_private_stable_aliases_that_survive_backup_restore() {
    let (dir,db)=fixture();
    {
        let conn=db.conn.lock().unwrap();
        conn.execute_batch("INSERT INTO artworks(id,code,title,created_at,updated_at) VALUES\
            ('legacy:17','A-17','Opera','t','t'),('legacy:18','A-18','Opera','t','t')").unwrap();
    }
    let backups=dir.path().join("backups"); fs::create_dir(&backups).unwrap();
    // Schema-30 backup predating the alias table remains restorable and can
    // subsequently provision an identity without changing the legacy key.
    let old_backup=backup::create_backup_core(&db,&backups).unwrap();
    let (first,second)={
        let conn=db.conn.lock().unwrap();
        let a=resolve_auction_artwork_identity(&conn,"legacy:17").unwrap().local_id;
        let b=resolve_auction_artwork_identity(&conn,"legacy:18").unwrap().local_id;
        assert_eq!(a,resolve_auction_artwork_identity(&conn,"legacy:17").unwrap().local_id);
        assert_ne!(a,b); assert_ne!(a,"legacy:17"); assert!(Uuid::parse_str(&a).is_ok());
        (a,b)
    };
    let saved=backup::create_backup_core(&db,&backups).unwrap();
    backup::restore_backup_core(&db,Path::new(&saved.directory)).unwrap();
    {
        let conn=db.conn.lock().unwrap();
        assert_eq!(resolve_auction_artwork_identity(&conn,"legacy:17").unwrap().local_id,first);
        assert_eq!(resolve_auction_artwork_identity(&conn,"legacy:18").unwrap().local_id,second);
    }
    backup::restore_backup_core(&db,Path::new(&old_backup.directory)).unwrap();
    let conn=db.conn.lock().unwrap();
    let restored=resolve_auction_artwork_identity(&conn,"legacy:17").unwrap().local_id;
    assert!(Uuid::parse_str(&restored).is_ok());
    assert_eq!(restored,resolve_auction_artwork_identity(&conn,"legacy:17").unwrap().local_id);
}

#[test]
fn aliases_for_same_legacy_key_are_separate_for_independent_archives() {
    let (_first_dir,first)=fixture(); let (_second_dir,second)=fixture();
    for db in [&first,&second] { db.conn.lock().unwrap().execute("INSERT INTO artworks(id,code,title,created_at,updated_at) VALUES('legacy','A','Opera','t','t')",[]).unwrap(); }
    let a=resolve_auction_artwork_identity(&first.conn.lock().unwrap(),"legacy").unwrap().local_id;
    let b=resolve_auction_artwork_identity(&second.conn.lock().unwrap(),"legacy").unwrap().local_id;
    assert_ne!(a,b);
}

#[test]
fn legacy_digests_and_new_english_fields_preserve_local_edits() {
    let (_dir, db) = fixture();
    let mut remote = row(9, 11, "Opera");
    let old_work = Work::read(&remote, 11).unwrap();
    let old_digest = old_work.legacy_digest().unwrap();
    assert!(matches!(apply(&db, 11, &old_work, &old_digest, None), Ok(Action::New)));
    remote["titolo_en"] = Value::Null;
    remote["descrizione_en"] = Value::Null;
    let work = Work::read(&remote, 11).unwrap();
    // This is the exact struct layout used by previous releases, with neither
    // multilingual field. It must hash identically even if JSON ordering changes.
    #[derive(Serialize)]
    struct PreviousWork<'a> {
        id: i64, code: &'a Option<String>, title: &'a String, year: &'a Option<String>,
        technique: &'a Option<String>, support: &'a Option<String>, description: &'a Option<String>,
        width: Option<f64>, height: Option<f64>, depth: Option<f64>, cover: Option<i64>,
        media_revision: &'a Option<String>, status: &'a String, signed: bool, framed: bool, varnish: bool,
    }
    let previous = PreviousWork { id: work.id, code: &work.code, title: &work.title, year: &work.year,
        technique: &work.technique, support: &work.support, description: &work.description,
        width: work.width, height: work.height, depth: work.depth, cover: work.cover,
        media_revision: &work.media_revision, status: &work.status, signed: work.signed, framed: work.framed, varnish: work.varnish };
    let previous_digest = format!("{:x}", Sha256::digest(serde_json::to_vec(&previous).unwrap()));
    assert_eq!(work.legacy_digest().unwrap(), previous_digest);
    assert!(matches!(apply(&db, 11, &work, &work.digest().unwrap(), None), Ok(Action::Same)));
    db.conn.lock().unwrap().execute("UPDATE artworks SET title_en='Local',updated_at='edited'", []).unwrap();
    assert!(matches!(apply(&db, 11, &work, &work.digest().unwrap(), None), Ok(Action::Conflict)));
    let title: Option<String> = db.conn.lock().unwrap().query_row("SELECT title_en FROM artworks", [], |r| r.get(0)).unwrap();
    assert_eq!(title.as_deref(), Some("Local"));
}

#[test]
fn download_imports_english_and_preserves_languages_unknown_to_online() {
    let (_dir, db) = fixture();
    let mut remote = row(10, 11, "Opera");
    remote["titolo_en"] = json!("Landscape");
    remote["descrizione_en"] = json!("Description");
    assert!(matches!(save(&db, &remote, 11, None), Ok(Action::New)));
    let conn = db.conn.lock().unwrap();
    let (id, title): (String,Option<String>) = conn.query_row("SELECT id,title_en FROM artworks", [], |r| Ok((r.get(0)?,r.get(1)?))).unwrap();
    assert_eq!(title.as_deref(), Some("Landscape"));
    conn.execute("INSERT INTO artwork_translations(artwork_id,language,title) VALUES(?1,'fr','Paysage')", [&id]).unwrap();
    drop(conn);
    remote["titolo"] = json!("Opera aggiornata");
    assert!(matches!(save(&db, &remote, 11, None), Ok(Action::Update(..))));
    let conn = db.conn.lock().unwrap();
    let title: String = conn.query_row("SELECT title FROM artwork_translations WHERE artwork_id=?1 AND language='fr'", [&id], |r| r.get(0)).unwrap();
    assert_eq!(title, "Paysage");
}

#[test]
fn imported_cover_and_mapping_survive_an_offline_backup_restore() {
    let (dir, db) = fixture();
    let remote = row(1, 11, "Paesaggio");
    let png = image();
    assert!(matches!(
        save(&db, &remote, 11, Some(&png)),
        Ok(Action::New)
    ));
    let (path, status, width): (String, String, f64) = db
        .conn
        .lock()
        .unwrap()
        .query_row("SELECT image_path,status,width_cm FROM artworks", [], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?))
        })
        .unwrap();
    assert_eq!(status, "reserved");
    assert_eq!(width, 25.5);
    assert_eq!(fs::read(db.directory.join(&path)).unwrap(), png);
    assert!(matches!(
        save(&db, &remote, 11, Some(&png)),
        Ok(Action::Same)
    ));
    let dest = dir.path().join("backups");
    fs::create_dir(&dest).unwrap();
    let snapshot = backup::create_backup_core(&db, &dest).unwrap();
    backup::inspect_backup_core(Path::new(&snapshot.directory)).unwrap();
    let restored = db::open(dir.path().join("restored")).unwrap();
    backup::restore_backup_core(&restored, Path::new(&snapshot.directory)).unwrap();
    assert_eq!(fs::read(restored.directory.join(&path)).unwrap(), png);
    assert!(matches!(
        save(&restored, &remote, 11, None),
        Ok(Action::Same)
    ));
}

#[test]
fn updates_keep_local_changes_and_disambiguate_accounts_and_codes() {
    let (_dir, db) = fixture();
    let mut value = row(1, 11, "First");
    let png = image();
    assert!(matches!(save(&db, &value, 11, Some(&png)), Ok(Action::New)));
    let id: String = db
        .conn
        .lock()
        .unwrap()
        .query_row("SELECT id FROM artworks", [], |r| r.get(0))
        .unwrap();
    value["titolo"] = json!("Second");
    value["codice_archivio"] = json!("renamed");
    value["stato"] = json!("VENDUTA");
    assert!(matches!(
        save(&db, &value, 11, None),
        Ok(Action::Update(..))
    ));
    let (code, title, status, cover): (String, String, String, Option<String>) = db
        .conn
        .lock()
        .unwrap()
        .query_row(
            "SELECT code,title,status,image_path FROM artworks WHERE id=?1",
            [&id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .unwrap();
    assert_eq!(
        (code.as_str(), title.as_str(), status.as_str()),
        ("renamed", "Second", "archived")
    );
    assert!(cover.is_none());
    assert_eq!(fs::read_dir(db.directory.join("media")).unwrap().count(), 0);
    db.conn
        .lock()
        .unwrap()
        .execute(
            "UPDATE artworks SET title='Edited locally', updated_at='local time' WHERE id=?1",
            [&id],
        )
        .unwrap();
    value["titolo"] = json!("Third");
    assert!(matches!(save(&db, &value, 11, None), Ok(Action::Conflict)));
    let mut other = row(1, 18, "Other account");
    other["codice_archivio"] = json!("renamed");
    assert!(matches!(save(&db, &other, 18, None), Ok(Action::Conflict)));
    other["codice_archivio"] = Value::Null;
    assert!(matches!(save(&db, &other, 18, None), Ok(Action::New)));
    let conn = db.conn.lock().unwrap();
    assert_eq!(
        conn.query_row("SELECT COUNT(*) FROM artworks", [], |r| r
            .get::<_, usize>(0))
            .unwrap(),
        2
    );
    assert_eq!(
        conn.query_row("SELECT title FROM artworks WHERE id=?1", [id], |r| r
            .get::<_, String>(0))
            .unwrap(),
        "Edited locally"
    );
}

#[test]
fn rejected_or_partially_written_works_can_be_retried_without_orphans() {
    let (_dir, db) = fixture();
    let data = row(7, 3, "Artwork");
    let png = image();
    assert!(save(&db, &data, 3, Some(b"bad picture")).is_err());
    db.conn.lock().unwrap().execute_batch("CREATE TRIGGER stop_mapping BEFORE INSERT ON studio_online_downloads BEGIN SELECT RAISE(ABORT,'busy'); END;").unwrap();
    assert!(save(&db, &data, 3, Some(&png)).is_err());
    assert_eq!(
        db.conn
            .lock()
            .unwrap()
            .query_row("SELECT COUNT(*) FROM artworks", [], |r| r
                .get::<_, usize>(0))
            .unwrap(),
        0
    );
    assert_eq!(fs::read_dir(db.directory.join("media")).unwrap().count(), 0);
    db.conn
        .lock()
        .unwrap()
        .execute_batch("DROP TRIGGER stop_mapping")
        .unwrap();
    assert!(matches!(save(&db, &data, 3, Some(&png)), Ok(Action::New)));
}

struct Reply {
    method: &'static str,
    path: &'static str,
    status: u16,
    content: Vec<u8>,
}
fn api_server(replies: Vec<Reply>) -> (String, thread::JoinHandle<()>) {
    let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
    let base = format!("http://{}/api", listener.local_addr().unwrap());
    let server = thread::spawn(move || {
        for reply in replies {
            let (mut stream, _) = listener.accept().unwrap();
            stream
                .set_read_timeout(Some(Duration::from_secs(5)))
                .unwrap();
            let mut reader = BufReader::new(&stream);
            let mut first = String::new();
            reader.read_line(&mut first).unwrap();
            assert!(first.starts_with(&format!("{} /api/{} ", reply.method, reply.path)));
            let mut headers = String::new();
            loop {
                let mut line = String::new();
                reader.read_line(&mut line).unwrap();
                if line == "\r\n" || line.is_empty() {
                    break;
                }
                headers.push_str(&line.to_lowercase());
            }
            if reply.method == "POST" {
                assert!(!headers.contains("authorization:"));
                let length: usize = headers
                    .lines()
                    .find_map(|s| s.strip_prefix("content-length: "))
                    .unwrap()
                    .trim()
                    .parse()
                    .unwrap();
                let mut payload = vec![0; length];
                reader.read_exact(&mut payload).unwrap();
                assert_eq!(
                    serde_json::from_slice::<Value>(&payload).unwrap(),
                    json!({"email":"artist@example.test","password":"fixture-password"})
                );
            } else {
                assert!(headers.contains("authorization: bearer fixture-session"));
            }
            write!(
                stream,
                "HTTP/1.1 {} response\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                reply.status,
                reply.content.len()
            )
            .unwrap();
            stream.write_all(&reply.content).unwrap();
        }
    });
    (base, server)
}
fn catalog_replies(rows: &Value) -> Vec<Reply> {
    vec![
        Reply {
            method: "POST",
            path: "auth/login",
            status: 200,
            content: br#"{"accessToken":"fixture-session"}"#.to_vec(),
        },
        Reply {
            method: "GET",
            path: "auth/user",
            status: 200,
            content: br#"{"id":11}"#.to_vec(),
        },
        Reply {
            method: "GET",
            path: "opere",
            status: 200,
            content: serde_json::to_vec(rows).unwrap(),
        },
    ]
}
fn fetch(db: &Database, replies: Vec<Reply>) -> Result<DownloadReport, String> {
    crate::auction_online::crypto_provider();
    let client = Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(5))
        .build()
        .unwrap();
    let (base, server) = api_server(replies);
    let result = tauri::async_runtime::block_on(download(
        db,
        &client,
        &base,
        "artist@example.test".into(),
        "fixture-password".into(),
        |_, _| {},
    ));
    server.join().unwrap();
    result
}
#[test]
fn authenticated_download_recovers_after_interruption_and_skips_foreign_artworks() {
    let (_dir, db) = fixture();
    let first = row(1, 11, "One");
    let mut second = row(2, 11, "Two");
    second["id_upload_immagine_principale"] = json!(52);
    let mut foreign = row(3, 19, "Hidden");
    foreign["id_upload_immagine_principale"] = json!(53);
    let catalog = json!([first, second, foreign]);
    let cover = |status, content| Reply {
        method: "GET",
        path: "media/52/download?version=current",
        status,
        content,
    };
    let mut interrupted = catalog_replies(&catalog);
    interrupted.push(cover(401, vec![]));
    let partial = fetch(&db, interrupted).unwrap();
    assert_eq!(partial.added, 1);
    assert!(partial.incomplete);
    let mut resumed = catalog_replies(&catalog);
    resumed.push(cover(200, image()));
    let complete = fetch(&db, resumed).unwrap();
    assert_eq!(
        (complete.added, complete.unchanged, complete.failed),
        (1, 1, 0)
    );
    assert!(!complete.incomplete);
    let repeat = fetch(&db, catalog_replies(&catalog)).unwrap();
    assert_eq!((repeat.added, repeat.updated, repeat.unchanged), (0, 0, 2));
    assert_eq!(
        db.conn
            .lock()
            .unwrap()
            .query_row("SELECT count(*) FROM artworks", [], |r| r.get::<_, i64>(0))
            .unwrap(),
        2
    );
}
