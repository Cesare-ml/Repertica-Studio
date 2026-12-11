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

fn valid_analysis(job:&str,artwork_id:u64)->Value {
    json!({"record":{
      "record_type":"analisi_curatoriale_opera","schema_version":"analisi_curatoriale_chatgpt_v1","batch_id":job,"record_id":format!("{job}:{artwork_id}"),
      "source_snapshot":{"id_opera":artwork_id,"codice_archivio":"RS-1","titolo":"Paesaggio","anno":2024,"tecnica_dichiarata":"Olio","supporto":null,
        "larghezza_cm":80,"altezza_cm":40,"profondita_cm":null,"orientamento":"ORIZZONTALE","rapporto_lati":2,"descrizione_esistente":null,
        "immagini":[{"image_ref":"opera:1:principale","tipo":"PRINCIPALE","pagina_dossier":2,"hash_sha256":"a".repeat(64)}],"input_hash":"b".repeat(64)},
      "analysis_request":{"profilo":"APPROFONDITA","modalita_analisi":"INDIPENDENTE","lingua":"it","includi_interpretazione_artista":false},
      "analysis_run":{"provider":"OPENAI_CHATGPT","prompt_version":"curatorial_batch_v1","modello_dichiarato":"test","data_completamento":"2026-12-08T10:00:00Z"},
      "assets":[{"asset_type":"ANALISI_VISIVA","asset_schema_version":"1.0","stato":"COMPLETO","sintesi":"Una forma","data":{"forme":["rettangolo"]},
        "affermazioni":[{"id":"c1","livello_epistemico":"OSSERVAZIONE_CERTA","affermazione":"Forma visibile","fonti":["IMAGE:opera:1:principale"],
          "evidenze":["contorno"],"evidenze_contrarie":[],"letture_alternative":[],"confidenza":0.9,"richiede_revisione_umana":false}],
        "confidenza":{"generale":0.9,"note":[]},"limiti":[]}],"revisione_trasversale":{"sintesi":"Analisi", "contraddizioni":[]}}})
}

#[test]
fn newly_requested_automatic_native_analysis_is_validated_and_saved_without_touching_older_runs(){
    let (_dir,db)=archive();
    let mut request=input("analysis","native");request.auto_apply=true;request.asset_types=Some(vec!["ANALISI_VISIVA".into()]);
    let conn=db.conn.lock().unwrap();
    let artwork_id=numeric_id(&conn,"native").unwrap();
    let old=Uuid::new_v4().to_string();let manual=input("analysis","native");create_run(&conn,&old,&manual).unwrap();
    let active=Uuid::new_v4().to_string();create_run(&conn,&active,&request).unwrap();
    assert_eq!(automatic_analysis_pending(&conn).unwrap(),vec![active.clone()]);
    set_state(&conn,&active,"failed",Some("interrupted")).unwrap();
    assert!(automatic_analysis_pending(&conn).unwrap().is_empty());
    for _ in 0..2 {
        let id=Uuid::new_v4().to_string();let job=Uuid::new_v4().to_string();
        create_run(&conn,&id,&request).unwrap();
        record_job(&conn,&id,&json!({"id":job,"status":"completed","result":valid_analysis(&job,artwork_id)})).unwrap();
        let run=run_by_id(&conn,&id).unwrap();
        assert_eq!(run.status,"completed");assert_eq!(run.review,"applied");
        assert_eq!(run.applied.unwrap()["automatic"],true);
    }
    assert_eq!(run_by_id(&conn,&old).unwrap().review,"pending");
    assert_eq!(conn.query_row("SELECT count(*) FROM artwork_ai_runs WHERE artwork_id='native' AND review='applied'",[],|r|r.get::<_,i64>(0)).unwrap(),2);
}

#[test]
fn automatic_native_analysis_rejects_malformed_or_wrong_artwork_results(){
    let (_dir,db)=archive();let mut request=input("analysis","native");request.auto_apply=true;request.asset_types=Some(vec!["ANALISI_VISIVA".into()]);
    let conn=db.conn.lock().unwrap();let artwork_id=numeric_id(&conn,"native").unwrap();
    for case in 0..5 {
        let id=Uuid::new_v4().to_string();let job=Uuid::new_v4().to_string();
        let mut result=valid_analysis(&job,artwork_id);
        match case {
            0=>result["record"]["assets"][0]["data"]["forme"]=json!(123),
            1=>result["record"]["assets"][0]["affermazioni"][0]["fonti"]=json!([42]),
            2=>result["record"]["source_snapshot"]["id_opera"]=json!(artwork_id+1),
            3=>result["record"]["schema_version"]=json!("other"),
            _=>result["record"]["assets"][0]["asset_type"]=json!("ANALISI_CROMATICA"),
        }
        create_run(&conn,&id,&request).unwrap();
        record_job(&conn,&id,&json!({"id":job,"status":"completed","result":result})).unwrap();
        let run=run_by_id(&conn,&id).unwrap();
        assert_eq!(run.status,"failed");assert_eq!(run.error_code.as_deref(),Some("invalid_model_output"));assert_eq!(run.review,"pending");assert!(run.applied.is_none());
    }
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
            if operation == "analysis" { request.auto_apply = true; request.asset_types=Some(vec!["ANALISI_VISIVA".into()]); }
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
                assert_eq!(run.review,"applied");
                assert_eq!(run.applied.unwrap()["automatic"],true);
            }
        }
    });
}
