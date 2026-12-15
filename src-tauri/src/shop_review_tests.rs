use super::*;
use crate::site_queue as queue;

#[test]
fn mixed_review_is_atomic_replayable_and_separate_from_the_artist_archive() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("active");
    let db = crate::db::open(path.clone()).unwrap();
    db.conn.lock().unwrap().execute_batch("
        INSERT INTO collectors(id,name,created_at,updated_at) VALUES('c','Sample buyer','t','t');
        INSERT INTO artworks(id,code,title,status,fixed_price_cents,created_at,updated_at)
          VALUES('work','W1','Sample work','available',32000,'t','t');
    ").unwrap();
    let scope = format!("{}:{}", queue::archive_id(&db).unwrap(), "a".repeat(64));
    let mut options = queue::Options::default();
    options.include_price = true;
    options.include_status = true;
    queue::set(&db, &scope, "work", Some(options)).unwrap();
    let row = queue::snapshot(&db, &scope).unwrap().remove(0);
    let job = queue::Job {
        public_id: row.public_id,
        revision: row.revision,
        body: Some("{}".into()),
    };
    queue::ack(&db, &scope, &job).unwrap();
    let mut feed: Value =
        serde_json::from_slice(include_bytes!("../../tests/fixtures/shop-paid.json")).unwrap();
    let lines = &mut feed["events"][0]["lines"];
    lines[0]["sku"] = json!(format!("ART-{}", job.public_id));
    lines[0]["studioOriginal"]["id"] = json!(job.public_id);
    lines[1]["studioSource"]["id"] = json!(job.public_id);
    let site = feed["siteId"].as_str().unwrap();
    let order = feed["events"][0]["orderId"].as_str().unwrap();
    let seq = feed["events"][0]["seq"].as_i64().unwrap();
    let body = serde_json::to_vec(&feed).unwrap();
    assert!(!queue::with_queue(&db, &scope, |_, q| apply(q, &scope, site, 0, &body)).unwrap());

    let record = |db: &crate::db::Database, fee: i64| {
        let input: review::Input = serde_json::from_value(json!({
            "collectorId":"c", "sampleId":null, "fee":fee, "postage":1500, "confirmed":true
        })).unwrap();
        queue::with_queue(db, &scope, |archive, q| {
            review::record(archive, q, &scope, site, order, seq, &input)
        })
    };
    let read = |db: &crate::db::Database| {
        queue::with_queue(db, &scope, |_, q| review::page(q, &scope, 0)).unwrap()
    };
    let before = read(&db);
    // Edits after the order was displayed must block the entire mixed sale.
    db.conn.lock().unwrap().execute("UPDATE artworks SET fixed_price_cents=33000", []).unwrap();
    assert_eq!(record(&db, 990).unwrap_err(), "review_changed");
    assert_eq!(read(&db), before);
    db.conn.lock().unwrap().execute_batch("
        UPDATE artworks SET fixed_price_cents=32000;
        INSERT INTO sales(id,artwork_id,collector_id,amount_cents,sold_at,created_at)
          VALUES('s','work','c',32000,'2026-01-01','t');
    ").unwrap();
    assert_eq!(record(&db, 990).unwrap_err(), "review_changed");
    assert_eq!(read(&db), before);
    db.conn.lock().unwrap().execute("DELETE FROM sales WHERE id='s'", []).unwrap();
    let changes = |db: &crate::db::Database| {
        db.conn.lock().unwrap().query_row("SELECT total_changes()", [], |r| r.get::<_, i64>(0)).unwrap()
    };
    let archive_writes = changes(&db);
    record(&db, 990).unwrap();
    let saved = read(&db);
    assert_eq!(saved["events"], feed["events"]);
    let journal = &saved["reviews"];
    assert_eq!(journal["entries"].as_array().unwrap().len(), 1);
    assert_eq!(journal["entries"][0]["orderId"], order);
    assert_eq!(journal["entries"][0]["collectorId"], "c");
    assert_eq!(journal["samples"], 0);
    assert!(!saved.to_string().contains("Sample buyer"));
    assert_eq!(journal["totals"], json!({
        "orders":1, "originals":1, "prints":2, "objects":1, "subtotal":34100,
        "shipping":2500, "fees":990, "postage":1500, "total":36600, "net":34110
    }));
    assert_eq!(changes(&db), archive_writes);
    drop(db);

    let reopened = crate::db::open(path).unwrap();
    let archive_writes = changes(&reopened);
    assert_eq!(read(&reopened), saved);
    record(&reopened, 990).unwrap();
    assert_eq!(record(&reopened, 991).unwrap_err(), "review_conflict");
    assert_eq!(read(&reopened), saved);
    assert_eq!(changes(&reopened), archive_writes);

    // A shop-confirmed resale can be recorded without erasing the first
    // review. Both journal entries leave the archive and its sales untouched.
    let mut resale = feed.clone();
    let second = &mut resale["events"][0];
    let id2 = "00000000-0000-4000-8000-000000000002";
    second["orderId"] = json!(id2);
    second["reference"] = json!(format!("TEST-{id2}"));
    second["seq"] = json!(seq + 1);
    // The discounted resale still matches the publication at the full list price.
    second["lines"][0]["originalListUnit"] = json!(32000);
    second["lines"][0]["unit"] = json!(28800);
    second["subtotal"] = json!(30900);
    second["total"] = json!(33400);
    second["reuses"] = json!([
        {"sku":second["lines"][0]["sku"],"unit":1,"previousSeq":seq},
        {"sku":"ED-3","unit":1,"previousSeq":seq},
        {"sku":"ED-3","unit":2,"previousSeq":seq}
    ]);
    resale["nextCursor"] = json!(seq + 1);
    queue::with_queue(&reopened, &scope, |archive, q| {
        apply(q, &scope, site, seq, &serde_json::to_vec(&resale).unwrap())?;
        let input = serde_json::from_value(json!({
            "collectorId":"c", "sampleId":null, "fee":990, "postage":1500, "confirmed":true
        })).unwrap();
        review::record(archive, q, &scope, site, id2, seq + 1, &input)
    }).unwrap();
    assert_eq!(read(&reopened)["reviews"]["totals"]["originals"],2);
    assert_eq!(read(&reopened)["reviews"]["totals"]["total"],70000);
    assert_eq!(changes(&reopened), archive_writes);
    let unchanged: bool = reopened.conn.lock().unwrap().query_row("
        SELECT (SELECT count(*) FROM collectors)=1
            AND (SELECT status FROM artworks WHERE id='work')='available'
            AND NOT EXISTS(SELECT 1 FROM sales)
            AND NOT EXISTS(SELECT 1 FROM sale_receipts)
            AND NOT EXISTS(SELECT 1 FROM certificates)
    ", [], |r| r.get(0)).unwrap();
    assert!(unchanged);
}

#[test]
fn numbered_test_collectors_are_local_and_costs_can_exceed_receipts() {
    let archive=Connection::open_in_memory().unwrap();
    archive.execute_batch("CREATE TABLE collectors(id TEXT PRIMARY KEY);").unwrap();
    let mut db=Connection::open_in_memory().unwrap();
    let mut feed: Value =
        serde_json::from_slice(include_bytes!("../../tests/fixtures/shop-paid.json")).unwrap();
    let e=&mut feed["events"][0];
    e["lines"]=json!([e["lines"][2].clone()]);
    e["subtotal"]=json!(700);
    e["shipping"]=json!(0);
    e["total"]=json!(700);
    let mut other=e.clone();
    other["orderId"]=json!("00000000-0000-4000-8000-000000000002");
    other["reference"]=json!("TEST-00000000-0000-4000-8000-000000000002");
    other["seq"]=json!(9);
    feed["events"].as_array_mut().unwrap().push(other);
    feed["nextCursor"]=json!(9);
    let data=serde_json::to_vec(&feed).unwrap();
    for scope in ["a","b"] {
        let tx=db.transaction().unwrap();
        apply(&tx,scope,"sample-site",0,&data).unwrap();
        tx.commit().unwrap();
    }
    let record=|db:&mut Connection,scope:&str,n:usize,fields:Value|->Result<(),String>{
        let tx=db.transaction().unwrap();
        let event=&feed["events"][n];
        let input:review::Input=serde_json::from_value(fields).unwrap();
        review::record(&archive,&tx,scope,"sample-site",event["orderId"].as_str().unwrap(),
            event["seq"].as_i64().unwrap(),&input)?;
        tx.commit().unwrap();
        Ok(())
    };
    let create=json!({"sampleId":0,"fee":15,"postage":750,"confirmed":true});
    let reuse=json!({"sampleId":1,"fee":0,"postage":0,"confirmed":true});
    for (field,bad) in [
        ("fee",json!(-1)),("postage",json!(100000000)),("confirmed",json!(false)),
        ("sampleId",json!(7)),("collectorId",json!("unknown")),
    ] {
        let mut invalid=create.clone();
        invalid[field]=bad;
        assert!(record(&mut db,"a",0,invalid).is_err());
    }
    assert!(record(&mut db,"a",0,json!({"collectorId":"absent","fee":0,"postage":0,"confirmed":true})).is_err());
    record(&mut db,"a",0,create.clone()).unwrap();
    record(&mut db,"a",0,create).unwrap();
    let journal=review::page(&db,"a",0).unwrap();
    assert_eq!(journal["reviews"]["totals"]["net"],-65);
    assert_eq!(journal["reviews"]["samples"],1);
    assert!(record(&mut db,"b",1,reuse.clone()).is_err());
    record(&mut db,"a",1,reuse).unwrap();
    let old=review::page(&db,"a",9).unwrap();
    assert_eq!(old["reviews"]["entries"].as_array().unwrap().len(),1);
    assert_eq!(old["reviews"]["entries"][0]["sampleId"],1);
    assert_eq!(old["reviews"]["totals"]["orders"],2);
    assert_eq!(old["reviews"]["totals"]["objects"],2);
    assert_eq!(old["reviews"]["totals"]["net"],635);
    assert_eq!(review::page(&db,"b",0).unwrap()["reviews"]["samples"],0);
}
