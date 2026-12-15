//! Local rehearsal of a paid order. The Studio archive is read only. Nothing
//! in this module initiates a payment, publishes a certificate or calls a site.
use super::{storage, Event, Line, MAX_CENTS, MAX_SAFE, STORAGE};
use rusqlite::{params, Connection, OptionalExtension};
use serde::Deserialize;
use serde_json::{json, Value};

const CONFLICT: &str = "review_conflict";
const COLLECTOR: &str = "review_collector";
const FAILED: &str = "review_failed";

// The inbox already owns the frozen paid lines, print numbers and exclusive
// inventory keys. Keep just the local allocation and actual costs here.
const SCHEMA: &str = r#"
CREATE TABLE IF NOT EXISTS shop_reviews (
    scope TEXT NOT NULL, order_id TEXT NOT NULL, seq INTEGER NOT NULL,
    collector_id TEXT, sample_id INTEGER CHECK(sample_id>0),
    created_sample INTEGER NOT NULL CHECK(created_sample IN (0,1)),
    fee INTEGER NOT NULL CHECK(fee BETWEEN 0 AND 99999999),
    postage INTEGER NOT NULL CHECK(postage BETWEEN 0 AND 99999999),
    recorded_at INTEGER NOT NULL, subtotal INTEGER NOT NULL, shipping INTEGER NOT NULL,
    originals INTEGER NOT NULL, prints INTEGER NOT NULL, objects INTEGER NOT NULL,
    PRIMARY KEY(scope,order_id), UNIQUE(scope,seq),
    CHECK((collector_id IS NULL) <> (sample_id IS NULL))
) WITHOUT ROWID;
CREATE UNIQUE INDEX IF NOT EXISTS shop_sample_origin
    ON shop_reviews(scope,sample_id) WHERE created_sample=1;
CREATE TABLE IF NOT EXISTS shop_review_lines (
    scope TEXT NOT NULL, order_id TEXT NOT NULL, sku TEXT NOT NULL,
    kind TEXT NOT NULL, artwork TEXT, qty INTEGER NOT NULL, unit INTEGER NOT NULL,
    PRIMARY KEY(scope,order_id,sku)
) WITHOUT ROWID;
CREATE UNIQUE INDEX IF NOT EXISTS shop_original_once
    ON shop_review_lines(scope,artwork) WHERE kind='original';
"#;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Input {
    collector_id: Option<String>,
    sample_id: Option<i64>,
    fee: i64,
    postage: i64,
    confirmed: bool,
}

pub(crate) fn record(
    archive: &Connection, q: &Connection, scope: &str, site: &str,
    order_id: &str, seq: i64, input: &Input,
) -> Result<(), String> {
    if q.is_autocommit() || !input.confirmed || !(1..=MAX_SAFE).contains(&seq) || order_id.len()!=36 {
        return Err(FAILED.into());
    }
    if !(0..=MAX_CENTS).contains(&input.fee) || !(0..=MAX_CENTS).contains(&input.postage) {
        return Err("review_cost".into());
    }
    q.execute_batch(SCHEMA).map_err(storage)?;
    // Read the committed event again under the writer lock. Callers cannot
    // supply a price, work, serial, shipping charge or payment state.
    let payload: String = q.query_row(
        "SELECT payload FROM shop_orders WHERE scope=? AND order_id=? AND seq=?",
        params![scope,order_id,seq], |r| r.get(0),
    ).optional().map_err(storage)?.ok_or(CONFLICT)?;
    let event: Event = serde_json::from_str(&payload).map_err(|_| STORAGE)?;
    if event.order_id != order_id || event.seq != seq {
        return Err(CONFLICT.into());
    }
    event.validate(site)?;
    let previous: Option<bool> = q.query_row(
        "SELECT seq=? AND fee=? AND postage=? AND collector_id IS ?
         AND (CASE WHEN created_sample=1 THEN 0 ELSE sample_id END) IS ?
         FROM shop_reviews WHERE scope=? AND order_id=?",
        params![seq,input.fee,input.postage,input.collector_id,input.sample_id,scope,order_id],
        |r| r.get(0),
    ).optional().map_err(storage)?;
    if let Some(same) = previous {
        return if same { Ok(()) } else { Err(CONFLICT.into()) };
    }
    let sample_id = match (&input.collector_id, input.sample_id) {
        (Some(id), None) if !id.trim().is_empty() && id.len()<=128 && !id.chars().any(char::is_control) => {
            let exists: bool = archive.query_row(
                "SELECT EXISTS(SELECT 1 FROM collectors WHERE id=?)", [id], |r| r.get(0),
            ).map_err(storage)?;
            if !exists { return Err(COLLECTOR.into()); }
            None
        }
        (None, Some(0)) => {
            let id: i64 = q.query_row(
                "SELECT COALESCE(MAX(sample_id),0)+1 FROM shop_reviews WHERE scope=? AND created_sample=1",
                [scope], |r| r.get(0),
            ).map_err(storage)?;
            if !(1..=MAX_SAFE).contains(&id) { return Err(COLLECTOR.into()); }
            Some(id)
        }
        (None, Some(id)) if (1..=MAX_SAFE).contains(&id) => {
            let exists: bool = q.query_row(
                "SELECT EXISTS(SELECT 1 FROM shop_reviews WHERE scope=? AND sample_id=? AND created_sample=1)",
                params![scope,id], |r| r.get(0),
            ).map_err(storage)?;
            if !exists { return Err(COLLECTOR.into()); }
            Some(id)
        }
        _ => return Err(COLLECTOR.into()),
    };
    let (mut originals,mut prints,mut objects)=(0_i64,0_i64,0_i64);
    for line in &event.lines {
        let (sku,kind,artwork,qty,unit) = match line {
            Line::Original {sku,work,qty,unit,net_unit,original_list_unit,..} => {
                originals+=*qty;
                // Verify the published list price while recording the amount actually paid.
                let listed = original_list_unit.or(*net_unit).unwrap_or(*unit);
                let id=crate::site_queue::review_artwork(archive,q,scope,&work.id,work.revision,Some(listed))?;
                // Preserve the unique index for first sales. Only the exact
                // successor validated by the inbox is a second journal line.
                // A different publication cannot inherit another work's proof.
                let (resale, clash): (bool, bool) = q.query_row(
                    "SELECT EXISTS(SELECT 1 FROM shop_resales WHERE scope=? AND seq=?
                         AND sku=? AND serial=1),
                     EXISTS(SELECT 1 FROM shop_review_lines WHERE scope=? AND artwork=?
                         AND kind IN ('original','resale') AND sku<>?)",
                    params![scope,seq,sku,scope,id,sku], |r| Ok((r.get(0)?,r.get(1)?)),
                ).map_err(storage)?;
                if clash { return Err(CONFLICT.into()); }
                (sku,if resale { "resale" } else { "original" },Some(id),qty,unit)
            }
            Line::Print {sku,work,qty,unit,..} => {
                prints+=*qty;
                let id=crate::site_queue::review_artwork(archive,q,scope,&work.id,work.revision,None)?;
                (sku,"print",Some(id),qty,unit)
            }
            Line::Object {sku,qty,unit,..} => {
                objects+=*qty;
                (sku,"object",None,qty,unit)
            }
        };
        if q.execute(
            "INSERT OR IGNORE INTO shop_review_lines(scope,order_id,sku,kind,artwork,qty,unit)
             VALUES(?,?,?,?,?,?,?)", params![scope,order_id,sku,kind,artwork,qty,unit],
        ).map_err(storage)? != 1 {
            return Err(CONFLICT.into());
        }
    }
    q.execute(
        "INSERT INTO shop_reviews(scope,order_id,seq,collector_id,sample_id,created_sample,
         fee,postage,recorded_at,subtotal,shipping,originals,prints,objects)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
        params![scope,order_id,seq,input.collector_id,sample_id,input.sample_id==Some(0),
            input.fee,input.postage,chrono::Utc::now().timestamp_millis(),event.subtotal,
            event.shipping,originals,prints,objects],
    ).map_err(storage)?;
    Ok(())
}

pub(crate) fn page(q:&Connection,scope:&str,before:i64)->Result<Value,String> {
    let mut page=super::list(q,scope,before)?;
    q.execute_batch(SCHEMA).map_err(storage)?;
    let mut entries=Vec::new();
    let mut get=q.prepare(
        "SELECT collector_id,sample_id,fee,postage,recorded_at FROM shop_reviews
         WHERE scope=? AND order_id=?",
    ).map_err(storage)?;
    for order in page["events"].as_array().ok_or(STORAGE)? {
        let id=order["orderId"].as_str().ok_or(STORAGE)?;
        let entry=get.query_row(params![scope,id], |r| Ok(json!({
            "orderId":id, "collectorId":r.get::<_,Option<String>>(0)?,
            "sampleId":r.get::<_,Option<i64>>(1)?, "fee":r.get::<_,i64>(2)?,
            "postage":r.get::<_,i64>(3)?, "recordedAt":r.get::<_,i64>(4)?
        }))).optional().map_err(storage)?;
        if let Some(row)=entry { entries.push(row); }
    }
    // Compute amounts over the whole scoped journal, never just the open page.
    let (samples,totals)=q.query_row(
        "SELECT COUNT(*),COALESCE(SUM(originals),0),COALESCE(SUM(prints),0),COALESCE(SUM(objects),0),
         COALESCE(SUM(subtotal),0),COALESCE(SUM(shipping),0),COALESCE(SUM(fee),0),
         COALESCE(SUM(postage),0),COALESCE(MAX(sample_id),0) FROM shop_reviews WHERE scope=?",
        [scope], |r| {
            let mut v=[0_i64;9];
            for (i,x) in v.iter_mut().enumerate() {
                *x=r.get(i)?;
                if !(0..=MAX_SAFE).contains(x) { return Err(rusqlite::Error::InvalidQuery); }
            }
            let [orders,originals,prints,objects,subtotal,shipping,fees,postage,samples]=v;
            let total=subtotal+shipping;
            if total>MAX_SAFE || fees+postage>MAX_SAFE { return Err(rusqlite::Error::InvalidQuery); }
            Ok((samples,json!({"orders":orders,"originals":originals,"prints":prints,
                "objects":objects,"subtotal":subtotal,"shipping":shipping,"fees":fees,
                "postage":postage,"total":total,"net":total-fees-postage})))
        },
    ).map_err(storage)?;
    let vat:i64=q.query_row(
        "SELECT COALESCE(SUM(json_extract(o.payload,'$.vatCents')),0)
         FROM shop_reviews r JOIN shop_orders o USING(scope,seq,order_id) WHERE r.scope=?",
        [scope], |r|r.get(0)
    ).map_err(storage)?;
    let mut totals=totals;
    if vat>0 {
        totals["vatCents"]=json!(vat);
        totals["net"]=json!(totals["net"].as_i64().ok_or(STORAGE)?.checked_sub(vat).ok_or(STORAGE)?);
    }
    page["reviews"]=json!({"entries":entries,"totals":totals,"samples":samples});
    Ok(page)
}
