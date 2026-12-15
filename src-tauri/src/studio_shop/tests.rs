
use super::*;
use crate::auction_online;
#[test]
#[ignore = "requires the assembled local shop and unused loopback ports"]
fn packaged_shop_to_native_journal() {
    use crate::shop_inbox as inbox;
    let package = std::env::var_os("REPERTICA_PRIVATE_SHOP_TEST_PACKAGE").unwrap();
    let profile = std::path::PathBuf::from(&package);
    let pack = runtime::Runtime::from_profile(&profile).unwrap();
    let release = &pack.manifest;
    let site = release.site.as_str();
    let tmp = tempfile::tempdir().unwrap();
    let db = crate::db::open(tmp.path().to_owned()).unwrap();
    seed(&db).unwrap();
    let scope = format!(
        "{}:{}",
        site_queue::archive_id(&db).unwrap(),
        "b".repeat(64)
    );
    let sample = prepare(&db, &scope).unwrap();
    let mut server = launch(
        pack.verified_folder().unwrap(),
        tmp.path(),
        sample,
        random_key(),
    )
    .unwrap();
    let ticket = random_key();
    server
        .send(json!({"action":"open","port":4301,"ticket":ticket}))
        .unwrap();
    auction_online::crypto_provider();
    let client = reqwest::Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(8))
        .build()
        .unwrap();
    let shop = "http://127.0.0.1:4301";
    async fn read(request: reqwest::RequestBuilder) -> Value {
        let response = request.send().await.unwrap();
        let status = response.status();
        let body = response.text().await.unwrap();
        assert!(
            status.is_success(),
            "HTTP {status}, {}",
            body.chars().take(80).collect::<String>()
        );
        serde_json::from_str(&body).unwrap()
    }
    tauri::async_runtime::block_on(async {
        assert_eq!(
            client
                .get(format!("{shop}/v1/catalog"))
                .send()
                .await
                .unwrap()
                .status(),
            403
        );
        while let Some(job) = site_queue::next(&db, &scope, &[]).unwrap() {
            let result = read(
                client
                    .put(format!("{ORIGIN}/v1/publisher/artworks/{}", job.public_id))
                    .header("X-Catalog-Revision", job.revision.to_string())
                    .header("X-Catalog-Site", site)
                    .header("Content-Type", "application/json")
                    .bearer_auth(&server.keys[0])
                    .body(job.body.clone().unwrap()),
            )
            .await;
            assert_eq!(result["visible"], true);
            assert_eq!(result["id"], job.public_id);
            site_queue::ack(&db, &scope, &job).unwrap();
        }
        let visit = client
            .post(format!("{shop}/access"))
            .header("origin", shop)
            .header("X-Desktop-Visit", ticket)
            .send()
            .await
            .unwrap();
        let cookie = visit.headers()["Set-Cookie"]
            .to_str()
            .unwrap()
            .split(';')
            .next()
            .unwrap();
        let catalog = read(
            client
                .get(format!("{shop}/v1/catalog"))
                .header("cookie", cookie),
        )
        .await;
        assert_eq!(catalog["mode"], "mock");
        let desk = "http://127.0.0.1:14302";
        let configure = |route:&str, data:Value| client.post(format!("{desk}/api/{route}"))
            .header("X-Studio-Desk","1").header("origin",desk).header("cookie",cookie)
            .header("Content-Type","application/json").body(data.to_string());
        read(configure("print-prices",json!({"sku":"LAGUNA-10","revision":1,
            "bands":[{"from":2,"to":1,"unit":7000,"step":500}]}))).await;
        read(configure("vat",json!({"revision":0,"mode":"threshold","external":[],
            "rates":[{"country":"IT","product":"print","rateBps":1000}]}))).await;
        let post = |path: &str, data: Value| {
            client
                .post(format!("{shop}/v1/{path}"))
                .header("origin", shop)
                .header("cookie", cookie)
                .header("Content-Type", "application/json")
                .body(data.to_string())
        };
        let quote = read(post(
            "quotes",
            json!({"country":"IT","language":"it","lines":[{"sku":"LAGUNA-10","qty":2,"numbers":[1,2]}]}),
        ))
        .await;
        let reservation=read(post("orders",json!({"quoteId":quote["quoteId"],"termsVersion":catalog["terms"]["version"],
                "customer":{"email":"sample@example.test","shipping":{"firstName":"Lina","lastName":"Prova","country":"IT",
                    "city":"Roma","postalCode":"00100","line1":"Via Esempio 2"}}}))
                .header("Idempotency-Key",uuid::Uuid::new_v4().to_string())).await;
        let id = reservation["orderId"].as_str().unwrap();
        let token = reservation["token"].as_str().unwrap();
        read(post(&format!("orders/{id}/checkout"), json!({})).bearer_auth(token)).await;
        let paid = read(
            post(&format!("orders/{id}/simulate"), json!({"result":"paid"})).bearer_auth(token),
        )
        .await;
        assert_eq!(paid["lines"][0]["numbers"], json!([1, 2]));
        let feed = read(
            client
                .get(format!("{ORIGIN}/v1/studio/orders?cursor=0"))
                .header("X-Catalog-Site", site)
                .bearer_auth(&server.keys[1]),
        )
        .await;
        assert!(!feed.to_string().contains("example.test"));
        let seq = feed["events"][0]["seq"].as_i64().unwrap();
        assert_eq!(paid["lines"][0]["unitPrices"], json!([7500,7000]));
        assert_eq!(feed["events"][0]["lines"][0]["unitPrices"], json!([8250,7700]));
        assert_eq!(feed["events"][0]["vatCents"], paid["vat"]["tax"]);
        let input = serde_json::from_value(
            json!({"sampleId":0,"collectorId":null,"fee":100,"postage":850,"confirmed":true}),
        )
        .unwrap();
        site_queue::with_queue(&db, &scope, |archive, q| {
            inbox::apply(q, &scope, site, 0, &serde_json::to_vec(&feed).unwrap())?;
            inbox::review::record(archive, q, &scope, site, id, seq, &input)?;
            let page = inbox::review::page(q, &scope, 0)?;
            assert_eq!(page["reviews"]["totals"]["prints"], 2);
            assert_eq!(
                page["reviews"]["totals"]["net"],
                paid["total"].as_i64().unwrap() - paid["vat"]["tax"].as_i64().unwrap() - 950
            );
            Ok(())
        })
        .unwrap();
        let shipment = read(
            client
                .post(format!("{ORIGIN}/v1/studio/shipping/{id}"))
                .bearer_auth(&server.keys[2])
                .header("X-Catalog-Site", site)
                .header("Content-Type", "application/json")
                .body(json!({"op":"prepare","seq":seq,"revision":0}).to_string()),
        )
        .await;
        assert_eq!(shipment["stage"], "preparing");
        assert_eq!(
            db.conn
                .lock()
                .unwrap()
                .query_row("SELECT count(*) FROM sales", [], |row| row
                    .get::<_, usize>(0))
                .unwrap(),
            0
        );
    });
}
#[test]
fn integrated_shop_accepts_only_the_existing_main_window() {
    assert!(primary("main"));
    for label in ["shop-studio", "shop-guest", "shop-desk", "preview", ""] {
        assert!(!primary(label));
    }
}

#[test]
fn private_store_is_hidden_from_other_artists_locked_sessions_and_mismatched_archives() {
    assert!(profile_permits(true, false, true, true));
    assert!(!profile_permits(false, false, true, true));
    assert!(!profile_permits(true, true, true, true));
    assert!(!profile_permits(true, false, false, true));
    assert!(!profile_permits(true, false, true, false));
}

#[test]
fn only_fixed_local_views_and_isolated_storage() {
    for s in [
        "https://127.0.0.1:4301/",
        "http://localhost:4301/",
        "http://127.0.0.1:13781/",
        "http://a@127.0.0.1:4301/",
    ] {
        assert!(!allowed(&s.parse().unwrap()));
    }
    assert!(allowed(&"http://127.0.0.1:14302/".parse().unwrap()));
    let tmp = tempfile::tempdir().unwrap();
    assert!(reserve(&tmp.path().join("it.repertica.studio")).is_err());
    let root = tmp.path().join(PROFILE);
    let _lock = reserve(&root).unwrap();
    assert!(reserve(&root).is_err());
    let db = crate::db::open(root.join("preview-v1")).unwrap();
    seed(&db).unwrap();
    let scope = format!(
        "{}:{}",
        site_queue::archive_id(&db).unwrap(),
        "a".repeat(64)
    );
    let sample = prepare(&db, &scope).unwrap().unwrap();
    assert_eq!(site_queue::snapshot(&db, &scope).unwrap().len(), 2);
    site_queue::set(&db, &scope, LAGOON, None).unwrap();
    assert_eq!(prepare(&db, &scope).unwrap().unwrap(), sample);
    assert!(site_queue::snapshot(&db, &scope)
        .unwrap()
        .iter()
        .any(|r| r.artwork_id == LAGOON && !r.visible));
}
