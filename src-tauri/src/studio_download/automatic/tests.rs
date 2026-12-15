use super::*;
use crate::{db, studio_download::resolve_auction_artwork_identity};
use std::{
    io::{BufRead, BufReader, Cursor, Write},
    net::TcpListener,
    time::Duration,
};

fn fixture() -> (tempfile::TempDir, Database) {
    let dir = tempfile::tempdir().unwrap();
    let db = db::open(dir.path().join("archive")).unwrap();
    {
        let conn = db.conn.lock().unwrap();
        initialize(&conn).unwrap();
        conn.execute("INSERT INTO studio_archive_preferences(singleton,receive,revision) VALUES(1,1,'r1')", []).unwrap();
    }
    (dir, db)
}

fn row(id: i64, owner: i64, title: &str) -> Value {
    json!({"id":id,"id_utente_proprietario":owner,"titolo":title,"codice_archivio":format!("A-{id}"),
        "anno_realizzazione":2024,"tecnica":"Acrilico","larghezza_cm":25.5,"altezza_cm":50,"stato":"DISPONIBILE"})
}

fn png() -> Vec<u8> {
    let mut buffer = Cursor::new(Vec::new());
    image::DynamicImage::new_rgb8(2, 3).write_to(&mut buffer, image::ImageFormat::Png).unwrap();
    buffer.into_inner()
}

fn page(items: Vec<Value>, next: Option<i64>) -> Vec<u8> {
    serde_json::to_vec(&json!({"accountId":700,"ownerId":11,"items":items,"nextCursor":next})).unwrap()
}

fn fetch(db: &Database, replies: Vec<(String, u16, Vec<u8>)>) -> (usize, Result<(), String>) {
    let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
    let base = format!("http://{}/api/desktop/archive/v1/artworks", listener.local_addr().unwrap());
    let server = std::thread::spawn(move || {
        for (path, status, content) in replies {
            let (mut stream, _) = listener.accept().unwrap();
            stream.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
            let mut reader = BufReader::new(&stream);
            let mut request = String::new();
            reader.read_line(&mut request).unwrap();
            assert!(request.starts_with(&format!("GET /api/desktop/archive/v1/artworks{path} ")));
            let mut authorized = false;
            loop {
                let mut header = String::new();
                reader.read_line(&mut header).unwrap();
                if header == "\r\n" || header.is_empty() { break; }
                authorized |= header.eq_ignore_ascii_case("Authorization: Bearer fixture-session\r\n");
            }
            assert!(authorized);
            write!(stream, "HTTP/1.1 {status} response\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", content.len()).unwrap();
            stream.write_all(&content).unwrap();
        }
    });
    auction_online::crypto_provider();
    let remote = Remote {
        base, client: Client::builder().no_proxy().timeout(Duration::from_secs(5)).build().unwrap(),
        bearer: "fixture-session".into(), account: 700, session_revision: 0,
    };
    let session = AuctionSession::test_session(remote.bearer.clone());
    let mut changed = 0;
    let result = tauri::async_runtime::block_on(receive_from(db, &session, "r1", &mut changed, &remote));
    server.join().unwrap();
    (changed, result)
}

#[test]
fn background_receive_checks_page_owner_resumes_after_interruption_and_reuses_preexisting_links() {
    let (_directory, db) = fixture();
    let one = row(9, 11, "First page");
    let mut two = row(8, 11, "Second page");
    let version = "7".repeat(64);
    two["id_upload_immagine_principale"] = json!(28);
    two["data_media_modifica"] = json!(version);
    assert_eq!(fetch(&db, vec![("".into(), 200, page(vec![row(99, 12, "Other archive")], None))]),
        (0, Err("studio_response".into())));
    let covers = format!("/8/cover?version={version}");
    let send = |cover: Option<u16>| {
        let mut replies = vec![
            ("".into(), 200, page(vec![one.clone()], Some(9))),
            ("?cursor=9".into(), 200, page(vec![two.clone()], None)),
        ];
        if let Some(status) = cover { replies.push((covers.clone(), status, if status == 200 { png() } else { Vec::new() })); }
        replies
    };
    assert_eq!(fetch(&db, send(Some(401))), (1, Err("studio_sign_in".into())));
    assert_eq!(fetch(&db, send(Some(200))), (1, Ok(())));
    assert_eq!(fetch(&db, send(None)), (0, Ok(())));
    let conn = db.conn.lock().unwrap();
    assert_eq!(state(&conn, true, 0, None).unwrap().linked_ids.len(), 2);
}

#[test]
fn complete_archive_import_preserves_sculpture_details_photos_and_raw_offline() {
    let (_directory, db) = fixture();
    let photo = png();
    let raw_file = b"II*\x00camera data".to_vec();
    let manifest_item = |slot: &str, version: &str, name: &str, bytes: &[u8], position: i64| json!({
        "slot":slot, "version":version, "filename":name, "mime":"application/octet-stream",
        "caption":"Vista laterale","kind":"DETTAGLIO","position":position,"size":bytes.len(),
        "sha256":format!("{:x}", Sha256::digest(bytes))
    });
    let cover_version = "1".repeat(64);
    let gallery_version = "2".repeat(64);
    let raw_version = "3".repeat(64);
    let mut sculpture = row(1, 11, "Scultura di bronzo");
    sculpture["is_sculpture"] = json!(true);
    sculpture["profondita_cm"] = json!(13.5);
    sculpture["vernice_finale"] = json!("SATINATA");
    sculpture["desktop_details"] = json!({
        "materiale":"Bronzo","testo_poetico":"Testo completo","note_private":"Una nota",
        "prezzo_personalizzato":125.75
    });
    sculpture["desktop_assets"] = json!([
        manifest_item("cover", &cover_version, "front.png", &photo, 0),
        manifest_item("gallery-5", &gallery_version, "side.png", &photo, 1),
        manifest_item("raw", &raw_version, "original.dng", &raw_file, 2)
    ]);
    let first = page((2..=21).rev().map(|id| row(id,11,&format!("Opera {id}"))).collect(), Some(2));
    let second = page(vec![sculpture], None);
    let pages = || vec![("".into(),200,first.clone()),("?cursor=2".into(),200,second.clone())];
    let cover = (format!("/1/assets/cover?version={cover_version}"),200,photo.clone());
    let gallery = (format!("/1/assets/gallery-5?version={gallery_version}"),200,photo.clone());
    let raw = (format!("/1/assets/raw?version={raw_version}"),200,raw_file.clone());
    let mut interrupted = pages();
    interrupted.extend([cover.clone(), (gallery.0.clone(), 404, Vec::new())]);
    assert_eq!(fetch(&db, interrupted), (20, Err("studio_cover_unavailable".into())));
    assert_eq!(std::fs::read_dir(db.directory.join("media")).unwrap().count(), 0);
    let mut complete = pages();
    complete.extend([cover, gallery, raw]);
    assert_eq!(fetch(&db, complete), (1, Ok(())));
    assert_eq!(fetch(&db, pages()), (0, Ok(())));

    let conn = db.conn.lock().unwrap();
    let (id, path, support, depth, is_sculpture, varnish, cents): (String,String,String,f64,bool,String,i64) = conn.query_row(
        "SELECT id,image_path,support,depth_cm,is_sculpture,varnish_finish,fixed_price_cents FROM artworks WHERE code='A-1'",
        [], |r| Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?,r.get(5)?,r.get(6)?))).unwrap();
    assert_eq!((support.as_str(),depth,is_sculpture,varnish.as_str(),cents), ("Bronzo",13.5,true,"SATINATA",12575));
    assert_eq!(std::fs::read(db.directory.join(path)).unwrap(), photo);
    let (gallery, caption, kind): (String,String,String) = conn.query_row(
        "SELECT image_path,caption,kind FROM artwork_images WHERE artwork_id=?1", [&id],
        |r| Ok((r.get(0)?,r.get(1)?,r.get(2)?))).unwrap();
    assert_eq!(std::fs::read(db.directory.join(gallery)).unwrap(), photo);
    assert_eq!((caption.as_str(),kind.as_str()), ("Vista laterale","DETAIL"));
    let (raw, original): (String,String) = conn.query_row("SELECT media_path,original_name FROM artwork_raw_files WHERE artwork_id=?1",
        [&id], |r| Ok((r.get(0)?,r.get(1)?))).unwrap();
    assert_eq!(std::fs::read(db.directory.join(raw)).unwrap(), raw_file);
    assert_eq!(original, "original.dng");
    assert_eq!(conn.query_row("SELECT json_extract(payload_json,'$.opera.testo_poetico') FROM imported_artwork_details WHERE artwork_id=?1",
        [&id], |r| r.get::<_,String>(0)).unwrap(), "Testo completo");
    assert_eq!(state(&conn, true, 0, None).unwrap().linked_ids.len(), 21);
}


#[test]
fn choosing_fields_keeps_the_local_id_and_binds_the_original_online_work() {
    let (_directory, db) = fixture();
    let raw = row(42, 11, "Online title");
    let version = {
        let conn = db.conn.lock().unwrap();
        bind_archive(&conn, "r1", 700, 11).unwrap();
        conn.execute("INSERT INTO artworks(id,code,title,year,created_at,updated_at)
            VALUES('legacy:art','A-42','Local title','2023','t','t')", []).unwrap();
        let work = Work::read(&raw, 11).unwrap();
        assert!(matches!(plan_work(&conn, 11, &work, &raw, &work.digest().unwrap()).unwrap(), Action::Conflict));
        read_review(&conn, 11, 42).unwrap().version()
    };
    let original_alias = {
        let conn = db.conn.lock().unwrap();
        resolve_auction_artwork_identity(&conn, "legacy:art").unwrap().local_id
    };
    let review = read_review(&db.conn.lock().unwrap(), 11, 42).unwrap();
    let result = commit_review(&db, "r1", 700, 11, review, &version, false, &["title".into()], Cover::Local, None, || Ok(())).unwrap();
    assert!(result.reviews.is_empty());
    let conn = db.conn.lock().unwrap();
    let artwork = commands::artwork_by_id(&conn, "legacy:art").unwrap();
    assert_eq!(artwork.year.as_deref(), Some("2023"));
    assert_eq!(artwork.title, "Online title");
    let identity = resolve_auction_artwork_identity(&conn, "legacy:art").unwrap();
    assert_eq!(identity.local_id, original_alias);
    assert_eq!(identity.online_id.as_deref(), Some("42"));

    let updated = row(42, 11, "Revised online title");
    let work = Work::read(&updated, 11).unwrap();
    assert!(matches!(plan_work(&conn, 11, &work, &updated, &work.digest().unwrap()).unwrap(), Action::Conflict));
    assert_eq!(commands::artwork_by_id(&conn, "legacy:art").unwrap().year.as_deref(), Some("2023"));
}

#[test]
fn leaving_duplicate_apart_allocates_a_noncolliding_local_code_and_refuses_a_stale_choice() {
    let (_directory, db) = fixture();
    let raw = row(42, 11, "Online title");
    let version = {
        let conn = db.conn.lock().unwrap();
        bind_archive(&conn, "r1", 700, 11).unwrap();
        conn.execute("INSERT INTO artworks(id,code,title,created_at,updated_at)
            VALUES('legacy:art','A-42','Local title','t','t')", []).unwrap();
        let work = Work::read(&raw, 11).unwrap();
        plan_work(&conn, 11, &work, &raw, &work.digest().unwrap()).unwrap();
        read_review(&conn, 11, 42).unwrap().version()
    };
    let review = read_review(&db.conn.lock().unwrap(), 11, 42).unwrap();
    assert!(commit_review(&db, "r1", 700, 11, review, "older", true, &[], Cover::Online(None), None, || Ok(())).is_err());
    let review = read_review(&db.conn.lock().unwrap(), 11, 42).unwrap();
    commit_review(&db, "r1", 700, 11, review, &version, true, &[], Cover::Online(None), None, || Ok(())).unwrap();
    let conn = db.conn.lock().unwrap();
    let online_id = linked_work(&conn, 11, 42).unwrap().unwrap();
    assert_ne!(online_id, "legacy:art");
    assert_ne!(commands::artwork_by_id(&conn, &online_id).unwrap().code, "A-42");
    assert_eq!(commands::artwork_by_id(&conn, "legacy:art").unwrap().title, "Local title");
}
