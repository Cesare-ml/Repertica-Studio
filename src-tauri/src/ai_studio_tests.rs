use super::*;

fn archive() -> (tempfile::TempDir, Database) {
    let dir = tempfile::tempdir().unwrap();
    let db = crate::db::open(dir.path().to_path_buf()).unwrap();
    std::fs::create_dir_all(dir.path().join("media")).unwrap();
    image::RgbImage::from_pixel(3000, 1500, image::Rgb([30, 60, 120])).save(dir.path().join("media/opera.jpg")).unwrap();
    {
        let conn = db.conn.lock().unwrap();
        conn.execute("INSERT INTO artworks(id,code,title,year,technique,width_cm,height_cm,description,image_path,created_at,updated_at)
            VALUES('native','RS-1','Paesaggio','2024','Olio',80,40,'Una scena','media/opera.jpg','t','t')", []).unwrap();
        conn.execute("INSERT INTO artworks(id,code,title,created_at,updated_at) VALUES('imported','RS-2','Notte','t','t')", []).unwrap();
        conn.execute("INSERT INTO imported_artwork_details(artwork_id,source,source_owner,source_id,source_status,payload_json,imported_at)
            VALUES('imported','gestionale','u','412','x',?1,'t')",
            [r#"{"opera":{"id":412,"sottotitolo":"Sera","testo_poetico":"La notte apre.\nSecondo verso"},
                 "interpretazioni":[{"id":1,"asset_corrente":true,"intenzione_opera":"Silenzio","note_private":"segreto"}]}"#]).unwrap();
    }
    (dir, db)
}

fn input(operation: &str, artwork: &str) -> StartInput {
    StartInput { artwork_id: artwork.into(), operation: operation.into(), model: "gpt-6.2-sol".into(), effort: "low".into(), ..Default::default() }
}

fn completed(db: &Database, request: &StartInput, result: Value) -> String {
    let id = Uuid::new_v4().to_string();
    let conn = db.conn.lock().unwrap();
    create_run(&conn, &id, request).unwrap();
    record_job(&conn, &id, &json!({ "id": Uuid::new_v4().to_string(), "status": "completed", "result": result, "costMicroUsd": 1200 })).unwrap();
    id
}

#[test]
fn the_request_carries_reencoded_pictures_and_only_the_needed_text() {
    let (_dir, db) = archive();
    let body = build_request(&db, &input("poem", "native"), "r").unwrap();
    let bytes = STANDARD.decode(body["images"][0]["jpegBase64"].as_str().unwrap()).unwrap();
    let sent = image::load_from_memory(&bytes).unwrap();
    assert_eq!((sent.width(), sent.height()), (2048, 1024));
    assert_eq!(body["options"]["otherOpenings"], json!(["La notte apre."]));
    assert!(body["artwork"]["numericId"].as_u64().unwrap() >= 1);
    assert_eq!(build_request(&db, &input("poem", "imported"), "r").unwrap_err(), "artwork_image_missing");

    let mut translation = input("translation", "imported");
    translation.target_language = Some("fr".into());
    let body = build_request(&db, &translation, "r").unwrap();
    assert_eq!(body["artwork"]["numericId"], json!(412));
    assert_eq!(body["options"]["poeticText"], json!("La notte apre.\nSecondo verso"));
    assert_eq!(body["images"], json!([]));
    translation.target_language = Some("it".into());
    assert_eq!(build_request(&db, &translation, "r").unwrap_err(), "invalid_language");

    let conn = db.conn.lock().unwrap();
    assert_eq!(interpretation(&conn, "imported").unwrap(), Some(json!({ "intenzione_opera": "Silenzio" })), "private notes stay here");
}

#[test]
fn a_reviewed_poem_goes_where_the_artwork_keeps_its_texts() {
    let (_dir, db) = archive();
    for artwork in ["native", "imported"] {
        let run = completed(&db, &input("poem", artwork), json!({ "testo_poetico_it": "x", "testo_poetico_en": "y" }));
        let saved = apply_run(&db, &run, &ApplyInput { poem_it: Some("Luce nuova".into()), poem_en: Some("New light".into()), ..Default::default() }).unwrap();
        assert_eq!(saved.review, "applied");
        let rows = texts(&db.conn.lock().unwrap(), artwork).unwrap();
        assert_eq!(text_of(&rows, "it").1.as_deref(), Some("Luce nuova"));
        assert_eq!(text_of(&rows, "en").1.as_deref(), Some("New light"));
        assert_eq!(apply_run(&db, &run, &ApplyInput::default()).unwrap_err(), "already_reviewed");
    }
    let conn = db.conn.lock().unwrap();
    let native_rows: i64 = conn.query_row("SELECT count(*) FROM artwork_texts WHERE artwork_id='imported'", [], |r| r.get(0)).unwrap();
    assert_eq!(native_rows, 0, "the imported record stays the only place for Italian and English");
    let history: i64 = conn.query_row("SELECT count(*) FROM imported_artwork_revisions WHERE artwork_id='imported'", [], |r| r.get(0)).unwrap();
    assert!(history >= 1);
    let previous: String = conn.query_row("SELECT previous_json FROM artwork_ai_runs WHERE artwork_id='imported'", [], |r| r.get(0)).unwrap();
    assert!(previous.contains("La notte apre."));
}

#[test]
fn a_reviewed_translation_fills_the_language_and_leaves_empty_fields_alone() {
    let (_dir, db) = archive();
    for (language, title) in [("en", "Landscape"), ("fr", "Paysage")] {
        let mut request = input("translation", "native");
        request.target_language = Some(language.into());
        let run = completed(&db, &request, json!({ "fields": {} }));
        apply_run(&db, &run, &ApplyInput { title: Some(title.into()), poetic_text: Some("vers".into()), ..Default::default() }).unwrap();
        let conn = db.conn.lock().unwrap();
        assert_eq!(snapshot(&conn, "native", language).unwrap()["title"], json!(title));
        assert_eq!(snapshot(&conn, "native", language).unwrap()["poeticText"], json!("vers"));
    }
    let conn = db.conn.lock().unwrap();
    let original: (String, Option<String>) = conn.query_row("SELECT title,description_en FROM artworks WHERE id='native'", [], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
    assert_eq!(original, ("Paesaggio".into(), None));
}

#[test]
fn an_analysis_is_approved_per_asset_and_exported_as_one_json_line() {
    let (dir, db) = archive();
    let result = json!({ "record": { "assets": [{ "asset_type": "ANALISI_VISIVA" }, { "asset_type": "ANALISI_CROMATICA" }] } });
    let run = completed(&db, &input("analysis", "native"), result);
    assert_eq!(apply_run(&db, &run, &ApplyInput { asset_types: Some(vec!["ANALISI_EMOTIVA".into()]), ..Default::default() }).unwrap_err(), "nothing_to_save");
    let saved = apply_run(&db, &run, &ApplyInput { asset_types: Some(vec!["ANALISI_VISIVA".into()]), ..Default::default() }).unwrap();
    assert_eq!(saved.applied, Some(json!({ "assetTypes": ["ANALISI_VISIVA"] })));
    let file = dir.path().join("analisi.jsonl");
    export_record(&db, &run, &file).unwrap();
    let text = std::fs::read_to_string(&file).unwrap();
    assert!(text.ends_with('\n') && text.lines().count() == 1);
    assert_eq!(export_record(&db, &run, &dir.path().join("x.exe")).unwrap_err(), "invalid_destination");
}

#[test]
fn job_states_and_deletion() {
    let (_dir, db) = archive();
    let conn = db.conn.lock().unwrap();
    ensure_tables(&conn).unwrap();
    create_run(&conn, "run", &input("poem", "native")).unwrap();
    assert!(still_sending(&run_by_id(&conn, "run").unwrap().created_at));
    assert!(!still_sending("2020-01-01T00:00:00+00:00"));
    let job = Uuid::new_v4().to_string();
    // The list of recent jobs carries no result: the run must still fetch it.
    record_job(&conn, "run", &json!({ "id": job, "status": "completed" })).unwrap();
    assert_eq!(run_by_id(&conn, "run").unwrap().status, "running");
    record_job(&conn, "run", &json!({ "id": job, "status": "unknown", "errorCode": "openai_timeout", "costMicroUsd": 5, "result": null })).unwrap();
    let run = run_by_id(&conn, "run").unwrap();
    assert_eq!((run.status.as_str(), run.error_code.as_deref(), run.cost_micro_usd), ("failed", Some("openai_timeout"), Some(5)));
    conn.execute("DELETE FROM artworks WHERE id='native'", []).unwrap();
    assert!(run_by_id(&conn, "run").is_err());
}

/// Desktop against a locally running AI service with a fake OpenAI (`ai/scripts/fake-stack.mjs` in
/// Repertica-Studio-Online): `REPERTICA_AI_E2E_URL=http://127.0.0.1:<port> cargo test ai_service_roundtrip -- --ignored`.
#[test]
#[ignore = "needs the local fake AI service"]
fn ai_service_roundtrip() {
    let base = std::env::var("REPERTICA_AI_E2E_URL").unwrap();
    assert!(auction_online::loopback_origin(&base));
    let (dir, db) = archive();
    tauri::async_runtime::block_on(async {
        for operation in ["analysis", "poem", "translation"] {
            let mut request = input(operation, "native");
            if operation == "translation" { request.target_language = Some("en".into()); }
            let id = Uuid::new_v4().to_string();
            let body = build_request(&db, &request, &id).unwrap();
            create_run(&db.conn.lock().unwrap(), &id, &request).unwrap();
            let (status, answer) = call_service(&base, "a.b.c", "POST", "/v1/jobs", Some(&body)).await.unwrap();
            assert_eq!(status, 202, "{answer}");
            record_job(&db.conn.lock().unwrap(), &id, &answer["job"]).unwrap();
            let job = answer["job"]["id"].as_str().unwrap().to_string();
            for _ in 0..50 {
                std::thread::sleep(Duration::from_millis(100));
                let (_, answer) = call_service(&base, "a.b.c", "GET", &format!("/v1/jobs/{job}"), None).await.unwrap();
                record_job(&db.conn.lock().unwrap(), &id, &answer["job"]).unwrap();
                if run_by_id(&db.conn.lock().unwrap(), &id).unwrap().status == "completed" { break; }
            }
            let run = run_by_id(&db.conn.lock().unwrap(), &id).unwrap();
            assert_eq!(run.status, "completed", "{:?}", run.error_code);
            assert!(run.cost_micro_usd.unwrap() > 0);
            if operation == "analysis" {
                export_record(&db, &id, &dir.path().join("r.jsonl")).unwrap();
                apply_run(&db, &id, &ApplyInput::default()).unwrap();
            }
        }
    });
}
