//! Test-only order inbox in the independent site's queue database. The caller
//! owns the scope and holds the queue transaction. Never open an archive here.
#[path = "shop_review.rs"]
pub(crate) mod review;
#[path = "shop_shipping.rs"]
pub(crate) mod shipping;
#[path = "shop_returns.rs"]
pub(crate) mod returns;

#[cfg(test)]
#[path = "shop_review_tests.rs"]
mod review_tests;

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};

const INVALID: &str = "shop_invalid";
const CONFLICT: &str = "shop_conflict";
const STORAGE: &str = "site_queue_unavailable";
const MAX_BYTES: usize = 256 * 1024;
const MAX_SAFE: i64 = 9_007_199_254_740_991;
const MAX_CENTS: i64 = 99_999_999;

const SCHEMA: &str = r#"
CREATE TABLE IF NOT EXISTS shop_orders (
    scope TEXT NOT NULL, seq INTEGER NOT NULL CHECK(seq > 0),
    order_id TEXT NOT NULL, payload TEXT NOT NULL,
    PRIMARY KEY(scope,seq), UNIQUE(scope,order_id)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS shop_products (
    scope TEXT NOT NULL, sku TEXT NOT NULL, kind TEXT NOT NULL,
    source TEXT NOT NULL, edition_size INTEGER NOT NULL,
    PRIMARY KEY(scope,sku)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS shop_units (
    scope TEXT NOT NULL, sku TEXT NOT NULL, serial INTEGER NOT NULL CHECK(serial > 0),
    PRIMARY KEY(scope,sku,serial)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS shop_resales (
    scope TEXT NOT NULL, sku TEXT NOT NULL, serial INTEGER NOT NULL,
    seq INTEGER NOT NULL, previous_seq INTEGER NOT NULL CHECK(previous_seq>0 AND previous_seq<seq),
    PRIMARY KEY(scope,seq,sku,serial), UNIQUE(scope,previous_seq,sku,serial)
) WITHOUT ROWID;
"#;

fn storage(_: rusqlite::Error) -> String {
    STORAGE.into()
}

fn require(condition: bool) -> Result<(), String> {
    if condition { Ok(()) } else { Err(INVALID.into()) }
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Page {
    version: u8,
    site_id: String,
    test: bool,
    events: Vec<Event>,
    next_cursor: i64,
    has_more: bool,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Event {
    seq: i64,
    created_at: i64,
    order_id: String,
    reference: String,
    currency: String,
    subtotal: i64,
    shipping: i64,
    total: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    vat_cents: Option<i64>,
    lines: Vec<Line>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    reuses: Vec<Reuse>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Reuse {
    sku: String,
    unit: i64,
    previous_seq: i64,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Publication {
    site_id: String,
    id: String,
    revision: i64,
}

#[derive(Deserialize, Serialize)]
#[serde(tag = "kind", rename_all = "lowercase", deny_unknown_fields)]
enum Line {
    Original {
        sku: String,
        unit: i64,
        qty: i64,
        numbers: Vec<i64>,
        #[serde(rename = "netUnit", default, skip_serializing_if = "Option::is_none")]
        net_unit: Option<i64>,
        #[serde(rename = "originalListUnit", default, skip_serializing_if = "Option::is_none")]
        original_list_unit: Option<i64>,
        #[serde(rename = "studioOriginal")]
        work: Publication,
    },
    Print {
        sku: String,
        unit: i64,
        qty: i64,
        numbers: Vec<i64>,
        #[serde(rename = "unitPrices", default, skip_serializing_if = "Option::is_none")]
        prices: Option<Vec<i64>>,
        #[serde(rename = "editionSize")]
        size: i64,
        #[serde(rename = "studioSource")]
        work: Publication,
    },
    Object {
        sku: String,
        unit: i64,
        qty: i64,
        numbers: Vec<i64>,
    },
}

fn valid_sku(sku: &str) -> bool {
    (2..=32).contains(&sku.len())
        && !sku.starts_with("ART-")
        && sku.bytes().enumerate().all(|(index, c)| {
            c.is_ascii_uppercase() || c.is_ascii_digit() || (index > 0 && matches!(c, b'-' | b'_'))
        })
}

impl Publication {
    fn valid(&self, site: &str) -> bool {
        self.site_id == site
            && self.id.len() == 32
            && self.id.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
            && (1..=MAX_SAFE).contains(&self.revision)
    }
}

struct Product<'a> {
    sku: &'a str,
    kind: &'static str,
    source: &'a str,
    size: i64,
    units: &'a [i64],
    amount: i64,
}

impl Line {
    fn validate(&self, site: &str) -> Result<Product<'_>, String> {
        let (sku, unit, qty, numbers) = match self {
            Self::Original { sku, unit, qty, numbers, .. }
            | Self::Print { sku, unit, qty, numbers, .. }
            | Self::Object { sku, unit, qty, numbers } => (sku.as_str(), *unit, *qty, numbers),
        };
        require((1..=MAX_CENTS).contains(&unit) && (1..=999).contains(&qty))?;
        let amount = qty * unit;
        Ok(match self {
            Self::Original { work, net_unit, original_list_unit, .. } => {
                require(net_unit.is_none_or(|net| (1..=unit).contains(&net)))?;
                require(original_list_unit.is_none_or(|price| price > net_unit.unwrap_or(unit) && price <= MAX_CENTS))?;
                require(work.valid(site) && sku.strip_prefix("ART-") == Some(work.id.as_str())
                    && qty == 1 && numbers.is_empty())?;
                Product { sku, kind: "original", source: &work.id, size: 1, units: &[1], amount }
            }
            Self::Print { work, size, prices, .. } => {
                let amount = if let Some(values) = prices {
                    require(values.len() == qty as usize && values.first() == Some(&unit)
                        && values.iter().all(|n| (1..=MAX_CENTS).contains(n)))?;
                    values.iter().sum::<i64>()
                } else { amount };
                require(work.valid(site) && valid_sku(sku) && (1..=999).contains(size)
                    && numbers.len() == qty as usize
                    && numbers.iter().all(|n| (1..=*size).contains(n))
                    && numbers.windows(2).all(|w| w[0] < w[1]))?;
                Product { sku, kind: "print", source: &work.id, size: *size, units: numbers, amount }
            }
            Self::Object { .. } => {
                require(valid_sku(sku) && numbers.is_empty())?;
                Product { sku, kind: "object", source: "", size: 0, units: &[], amount }
            }
        })
    }
}

impl Event {
    fn validate(&self, site: &str) -> Result<Vec<Product<'_>>, String> {
        let id = uuid::Uuid::parse_str(&self.order_id).map_err(|_| INVALID)?;
        require(id.to_string() == self.order_id && id.get_version_num() == 4
            && id.get_variant() == uuid::Variant::RFC4122
            && self.reference == format!("TEST-{id}")
            && (1..=MAX_SAFE).contains(&self.seq)
            && (1..=8_640_000_000_000_000).contains(&self.created_at)
            && self.currency == "EUR" && (1..=MAX_CENTS).contains(&self.total)
            && (1..=MAX_CENTS).contains(&self.subtotal)
            && (0..=MAX_CENTS).contains(&self.shipping)
            && self.total == self.subtotal + self.shipping
            && self.vat_cents.is_none_or(|n| (0..self.total).contains(&n))
            && self.lines.iter().all(|l| match l {
                Line::Original { net_unit, unit, .. } => match (net_unit, self.vat_cents) {
                    (None, None) => true,
                    (Some(net), Some(vat)) => *net>0 && *unit>=*net && *unit<=MAX_CENTS && unit-net<=vat,
                    _ => false,
                },
                _ => true,
            })
            && (1..=30).contains(&self.lines.len()))?;
        let mut seen = HashSet::new();
        let mut items = Vec::new();
        for line in &self.lines {
            let item = line.validate(site)?;
            require(seen.insert(item.sku))?;
            items.push(item);
        }
        require(items.iter().map(|line| line.amount).sum::<i64>() == self.subtotal)?;
        Ok(items)
    }
}

// The highest committed sequence *is* the cursor. The feed intentionally has
// gaps because only payment events are eligible for this inbox.
pub(crate) fn cursor(queue: &Connection, scope: &str) -> Result<i64, String> {
    queue.execute_batch(SCHEMA).map_err(storage)?;
    queue.query_row(
        "SELECT COALESCE(MAX(seq),0) FROM shop_orders WHERE scope=?",
        [scope], |r| r.get(0),
    ).map_err(storage)
}

pub(crate) fn last_order(queue: &Connection, scope: &str) -> Result<Option<String>, String> {
    queue.execute_batch(SCHEMA).map_err(storage)?;
    queue.query_row(
        "SELECT order_id FROM shop_orders WHERE scope=? ORDER BY seq DESC LIMIT 1",
        [scope], |r| r.get(0),
    ).optional().map_err(storage)
}

/// Always propagate errors to with_queue so the entire batch rolls back.
pub(crate) fn apply(
    queue: &Connection,
    scope: &str,
    site_id: &str,
    after: i64,
    body: &[u8],
) -> Result<bool, String> {
    require(!queue.is_autocommit() && body.len() <= MAX_BYTES && (0..=MAX_SAFE).contains(&after))?;
    let page: Page = serde_json::from_slice(body).map_err(|_| INVALID)?;
    // Also reject positional arrays where Serde could decode a struct.
    let raw: Value = serde_json::from_slice(body).map_err(|_| INVALID)?;
    require(serde_json::to_value(&page).map_err(|_| INVALID)? == raw)?;
    require(page.version == 1 && page.test && page.site_id == site_id
        && page.events.len() <= 20 && (!page.has_more || !page.events.is_empty())
        && page.next_cursor == page.events.last().map_or(after, |e| e.seq))?;
    if cursor(queue, scope)? != after {
        return Err(CONFLICT.into());
    }
    let mut allocate = queue.prepare(
        "INSERT OR IGNORE INTO shop_units(scope,sku,serial) VALUES(?,?,?)",
    ).map_err(storage)?;
    let mut previous = after;
    for mut event in page.events {
        require(event.seq > previous)?;
        previous = event.seq;
        // A resale proof is private feed metadata, not a change to a paid
        // line. Persist the chain separately and keep the WebView order shape.
        require(event.reuses.len() <= 1024)?;
        let mut reuses = HashMap::new();
        for proof in std::mem::take(&mut event.reuses) {
            require((1..event.seq).contains(&proof.previous_seq) &&
                reuses.insert((proof.sku, proof.unit), proof.previous_seq).is_none())?;
        }
        let items = event.validate(site_id)?;
        let payload = serde_json::to_string(&event).map_err(|_| INVALID)?;
        let written = queue.execute(
            "INSERT OR IGNORE INTO shop_orders(scope,seq,order_id,payload) VALUES(?,?,?,?)",
            params![scope, event.seq, event.order_id, payload],
        ).map_err(storage)?;
        if written != 1 {
            return Err(CONFLICT.into());
        }
        for p in items {
            // An edition may refer to newer revisions of its source, never
            // another source or a larger denominator. Objects have no serials.
            queue.execute(
                "INSERT OR IGNORE INTO shop_products(scope,sku,kind,source,edition_size)
                 VALUES(?,?,?,?,?)", params![scope, p.sku, p.kind, p.source, p.size],
            ).map_err(storage)?;
            let matches: bool = queue.query_row(
                "SELECT EXISTS(SELECT 1 FROM shop_products WHERE scope=? AND sku=?
                    AND kind=? AND source=? AND edition_size=?)",
                params![scope, p.sku, p.kind, p.source, p.size], |r| r.get(0),
            ).map_err(storage)?;
            if !matches {
                return Err(CONFLICT.into());
            }
            for serial in p.units {
                let first = allocate.execute(params![scope, p.sku, serial]).map_err(storage)? == 1;
                let proof = reuses.remove(&(p.sku.to_owned(), *serial));
                match (first, proof) {
                    (true, None) => (),
                    (false, Some(prior)) => {
                        // The previous payment must be known in this scope,
                        // contain the same unit and have no existing successor.
                        let raw: String = queue.query_row(
                            "SELECT payload FROM shop_orders WHERE scope=? AND seq=?",
                            params![scope, prior], |r| r.get(0),
                        ).optional().map_err(storage)?.ok_or(CONFLICT)?;
                        let parent: Event = serde_json::from_str(&raw).map_err(|_| STORAGE)?;
                        if parent.seq != prior || !parent.validate(site_id)?.iter().any(|line|
                            line.sku == p.sku && line.kind == p.kind && line.units.contains(serial)) {
                            return Err(CONFLICT.into());
                        }
                        if queue.execute(
                            "INSERT OR IGNORE INTO shop_resales(scope,sku,serial,seq,previous_seq)
                             VALUES(?,?,?,?,?)", params![scope,p.sku,serial,event.seq,prior],
                        ).map_err(storage)? != 1 {
                            return Err(CONFLICT.into());
                        }
                    }
                    _ => return Err(CONFLICT.into()),
                }
            }
        }
        require(reuses.is_empty())?;
    }
    Ok(page.has_more)
}

pub(crate) fn list(queue: &Connection, scope: &str, before: i64) -> Result<Value, String> {
    require((0..=MAX_SAFE).contains(&before))?;
    let latest = cursor(queue, scope)?;
    let mut statement = queue.prepare(
        "SELECT payload FROM shop_orders WHERE scope=? AND (?=0 OR seq<?)
         ORDER BY seq DESC LIMIT 21",
    ).map_err(storage)?;
    let mut rows = statement.query(params![scope, before, before]).map_err(storage)?;
    let mut events = Vec::new();
    let mut bytes = 128; // Envelope, separators and cursor.
    let mut older = false;
    while let Some(row) = rows.next().map_err(storage)? {
        let payload: String = row.get(0).map_err(storage)?;
        bytes += payload.len() + 1;
        if events.len() == 20 || bytes > MAX_BYTES {
            if events.is_empty() {
                return Err(STORAGE.into());
            }
            older = true;
            break;
        }
        let event: Event = serde_json::from_str(&payload).map_err(|_| STORAGE)?;
        events.push(event);
    }
    Ok(json!({"cursor":latest, "events":events, "hasOlder":older}))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn purchase(seq: i64, serial: i64) -> Value {
        let id = uuid::Uuid::new_v4().to_string();
        json!({
            "seq":seq, "createdAt":1_800_000_000_000_i64, "orderId":id,
            "reference":format!("TEST-{id}"), "currency":"EUR",
            "subtotal":2000,"shipping":500,"total":2500,
            "lines":[
                {"sku":"TEST-1","kind":"print","qty":1,"unit":1200,"numbers":[serial],
                 "studioSource":{"siteId":"sample","id":"a".repeat(32),"revision":3},
                 "editionSize":100},
                {"sku":"OBJ","kind":"object","qty":2,"unit":400,"numbers":[]}
            ]
        })
    }

    fn page(events: Vec<Value>) -> Value {
        json!({"version":1,"siteId":"sample","test":true,
            "nextCursor":events.last().unwrap()["seq"],"events":events,"hasMore":false})
    }

    fn ingest(db: &mut Connection, scope: &str, after: i64, data: Value) -> Result<bool, String> {
        let tx = db.transaction().unwrap();
        let more = apply(&tx, scope, "sample", after, &serde_json::to_vec(&data).unwrap())?;
        tx.commit().unwrap();
        Ok(more)
    }

    #[test]
    fn mixed_checkout_contract_matches_desktop_projection() {
        let bytes = include_bytes!("../../tests/fixtures/shop-paid.json");
        let feed: Value = serde_json::from_slice(bytes).unwrap();
        let mut db = Connection::open_in_memory().unwrap();
        let tx = db.transaction().unwrap();
        assert!(!apply(&tx, "review", "sample-site", 0, bytes).unwrap());
        tx.commit().unwrap();
        let page = list(&db, "review", 0).unwrap();
        assert_eq!(page["events"], feed["events"]);
        assert_eq!(page["cursor"], feed["nextCursor"]);
        assert_eq!(page["hasOlder"], false);
    }

    #[test]
    fn sparse_feed_scoped_cursor_and_reverse_pagination() {
        let mut db = Connection::open_in_memory().unwrap();
        assert_eq!(last_order(&db, "a").unwrap(), None);
        let mut first = page((1..=20).map(|i| purchase(i * 3, i)).collect());
        first["hasMore"] = json!(true);
        assert!(ingest(&mut db, "a", 0, first.clone()).unwrap());
        assert!(ingest(&mut db, "b", 0, first.clone()).unwrap());
        assert_eq!(ingest(&mut db, "a", 0, first).unwrap_err(), CONFLICT);
        let last = purchase(65, 21);
        let id = last["orderId"].as_str().unwrap().to_owned();
        assert!(!ingest(&mut db, "a", 60, page(vec![last])).unwrap());
        assert_eq!(cursor(&db, "b").unwrap(), 60);
        assert_eq!(last_order(&db, "a").unwrap(), Some(id));
        let batch = list(&db, "a", 0).unwrap();
        assert_eq!(batch["cursor"], 65);
        assert_eq!(batch["events"][0]["seq"], 65);
        assert_eq!(batch["events"][19]["seq"], 6);
        assert_eq!(batch["hasOlder"], true);
        let older = list(&db, "a", 6).unwrap();
        assert_eq!(older["events"][0]["seq"], 3);
        assert_eq!(older["hasOlder"], false);
        assert_eq!(older["cursor"], 65);
    }

    #[test]
    fn reused_serial_rolls_back_prior_events_and_cursor() {
        let mut db = Connection::open_in_memory().unwrap();
        let event = purchase(3, 1);
        ingest(&mut db, "a", 0, page(vec![event.clone()])).unwrap();
        let invalid = page(vec![purchase(8, 2), purchase(11, 1)]);
        assert_eq!(ingest(&mut db, "a", 3, invalid).unwrap_err(), CONFLICT);
        assert_eq!(cursor(&db, "a").unwrap(), 3);
        let mut retry = purchase(8, 2);
        retry["orderId"] = event["orderId"].clone();
        retry["reference"] = event["reference"].clone();
        assert_eq!(ingest(&mut db, "a", 3, page(vec![retry])).unwrap_err(), CONFLICT);
        let mut enlarged = purchase(8, 2);
        enlarged["lines"][0]["editionSize"] = json!(101);
        assert_eq!(ingest(&mut db, "a", 3, page(vec![enlarged])).unwrap_err(), CONFLICT);
        ingest(&mut db, "a", 3, page(vec![purchase(8, 2)])).unwrap();
    }

    #[test]
    fn verified_restock_chain_allows_one_successor_per_serial_and_payment() {
        let mut db = Connection::open_in_memory().unwrap();
        let resale = |seq: i64, previous: i64| {
            let mut e = purchase(seq, 4);
            e["reuses"] = json!([{"sku":"TEST-1","unit":4,"previousSeq":previous}]);
            e
        };
        // A new installation can receive the entire chain on its first page.
        ingest(&mut db, "a", 0, page(vec![purchase(1,4), resale(3,1)])).unwrap();
        assert!(list(&db,"a",0).unwrap()["events"][0].get("reuses").is_none());
        assert!(ingest(&mut db, "a", 3, page(vec![resale(7,1)])).is_err());
        assert!(ingest(&mut db, "a", 3, page(vec![resale(7,2)])).is_err());
        assert!(ingest(&mut db, "a", 3, page(vec![resale(7,7)])).is_err());
        assert!(ingest(&mut db, "b", 0, page(vec![resale(7,3)])).is_err());
        for invalid in [
            json!([]),
            json!([{"sku":"TEST-1","unit":5,"previousSeq":3}]),
            json!([{"sku":"TEST-1","unit":4,"previousSeq":3,"private":"hidden"}]),
            json!([{"sku":"TEST-1","unit":4,"previousSeq":3},{"sku":"OBJ","unit":1,"previousSeq":3}]),
            json!([{"sku":"TEST-1","unit":4,"previousSeq":3},{"sku":"TEST-1","unit":4,"previousSeq":3}]),
        ] {
            let mut bad = resale(7,3);
            bad["reuses"] = invalid;
            assert!(ingest(&mut db, "a", 3, page(vec![bad])).is_err());
        }
        // Even a valid successor must roll back with a bad later event.
        assert!(ingest(&mut db, "a", 3, page(vec![resale(7,3),purchase(8,4)])).is_err());
        assert_eq!(cursor(&db,"a").unwrap(),3);
        ingest(&mut db, "a", 3, page(vec![resale(7,3)])).unwrap();
        assert_eq!(cursor(&db,"a").unwrap(),7);
    }

    #[test]
    fn print_source_is_not_an_original_sale() {
        let mut db = Connection::open_in_memory().unwrap();
        ingest(&mut db, "a", 0, page(vec![purchase(4, 1)])).unwrap();
        for (after, seq) in [(4, 5), (5, 6)] {
            let mut event = purchase(seq, 2);
            event["lines"][0] = json!({"kind":"original","sku":format!("ART-{}", "a".repeat(32)),
                "unit":1200,"qty":1,"numbers":[],"studioOriginal":{
                    "siteId":"sample","id":"a".repeat(32),"revision":seq}});
            let result = ingest(&mut db, "a", after, page(vec![event]));
            if seq == 5 {
                assert!(result.is_ok());
            } else {
                assert_eq!(result.unwrap_err(), CONFLICT);
            }
        }
    }

    #[test]
    fn rejects_wrong_site_live_data_private_fields_and_invalid_sums() {
        let mut db = Connection::open_in_memory().unwrap();
        for (path, value) in [
            ("/version", json!(2)),
            ("/test", json!(false)),
            ("/siteId", json!("other")),
            ("/nextCursor", json!(7)),
            ("/events/0/currency", json!("USD")),
            ("/events/0/total", json!(1)),
            ("/events/0/reference", json!("other")),
            ("/events/0/lines/0/qty", json!(2)),
            ("/events/0/lines/0/numbers", json!([101])),
            ("/events/0/lines/0/studioSource/siteId", json!("other")),
            ("/events/0/lines/0/studioSource/revision", json!(0)),
            ("/events/0/lines/1/sku", json!("bad sku")),
        ] {
            let mut data = page(vec![purchase(6, 1)]);
            *data.pointer_mut(path).unwrap() = value;
            assert_eq!(ingest(&mut db, "a", 0, data).unwrap_err(), INVALID, "{path}");
        }
        let mut data = page(vec![purchase(6, 1)]);
        data["events"][0]["lines"][0]["recipient"] = json!("forbidden");
        assert_eq!(ingest(&mut db, "a", 0, data).unwrap_err(), INVALID);
        assert_eq!(cursor(&db, "a").unwrap(), 0);
    }
}
