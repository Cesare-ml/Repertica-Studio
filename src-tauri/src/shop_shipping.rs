//! Validate the test site's shipping protocol against a locally recorded
//! payment. The remote shop owns shipment revisions and transitions. There is
//! no tracking, recipient, or shipment state in the Studio archive.
use super::{Event, Line, MAX_BYTES, MAX_SAFE};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashSet;

const INVALID: &str = "ship_invalid";
const CONFLICT: &str = "ship_conflict";
const MAX_DATE: i64 = 8_640_000_000_000_000;
const MAX_PARCELS: usize = 20;

#[derive(Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
struct Item {
    sku: String,
    qty: i64,
    numbers: Vec<i64>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Package {
    items: Vec<Item>,
}

#[derive(Deserialize, Serialize)]
#[serde(tag = "op", rename_all = "lowercase", deny_unknown_fields)]
pub enum Action {
    Read {},
    Prepare { seq: i64, revision: i64 },
    Pack { seq: i64, revision: i64, parcels: Vec<Package>, checked: bool },
    Ship {
        seq: i64,
        revision: i64,
        id: i64,
        carrier: String,
        #[serde(rename = "trackingCode")]
        tracking_code: String,
    },
    Deliver { seq: i64, revision: i64, id: i64 },
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Parcel {
    id: i64,
    items: Vec<Item>,
    carrier: String,
    tracking_code: String,
    shipped_at: Option<i64>,
    delivered_at: Option<i64>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Reply {
    version: u8,
    test: bool,
    site_id: String,
    order_id: String,
    seq: i64,
    revision: i64,
    stage: String,
    parcels: Vec<Parcel>,
}

fn require(ok: bool) -> Result<(), String> {
    if ok { Ok(()) } else { Err(INVALID.into()) }
}

fn matches(ok: bool) -> Result<(), String> {
    if ok { Ok(()) } else { Err(CONFLICT.into()) }
}

pub(super) fn reviewed(q: &Connection, scope: &str, site: &str, order_id: &str) -> Result<Event, String> {
    require(order_id.len() == 36)?;
    let (seq, payload): (i64, String) = q.query_row(
        "SELECT o.seq, o.payload FROM shop_orders o
         JOIN shop_reviews r USING(scope,order_id,seq)
         WHERE o.scope=? AND o.order_id=?",
        params![scope,order_id], |r| Ok((r.get(0)?,r.get(1)?)),
    ).optional().map_err(|_| CONFLICT)?.ok_or(CONFLICT)?;
    let event: Event = serde_json::from_str(&payload).map_err(|_| INVALID)?;
    matches(event.order_id == order_id && event.seq == seq)?;
    event.validate(site).map_err(|_| INVALID)?;
    Ok(event)
}

fn valid_tracking(carrier: &str, code: &str) -> bool {
    (1..=80).contains(&carrier.chars().count())
        && carrier.trim() == carrier
        && !carrier.starts_with('\u{feff}') && !carrier.ends_with('\u{feff}')
        && !carrier.chars().any(|c| c.is_control() || matches!(c, '\u{2028}' | '\u{2029}'))
        && (1..=80).contains(&code.len()) && code.trim() == code
        && code.bytes().enumerate().all(|(i,c)| c.is_ascii_alphanumeric()
            || (i > 0 && matches!(c, b'.' | b'_' | b' ' | b'-')))
}

// Consume the exact multiset of purchased pieces. A print may be split
// between boxes, but a number may appear only once within its own edition.
fn manifest<'a>(event: &Event, boxes: impl ExactSizeIterator<Item = &'a [Item]>) -> Result<(), String> {
    require((1..=MAX_PARCELS).contains(&boxes.len()))?;
    let mut left: Vec<_> = event.lines.iter().map(|line| match line {
        Line::Original { sku, qty, .. } | Line::Object { sku, qty, .. } =>
            (sku.as_str(), *qty, false, HashSet::<i64>::new()),
        Line::Print { sku, qty, numbers, .. } =>
            (sku.as_str(), *qty, true, numbers.iter().copied().collect()),
    }).collect();
    for items in boxes {
        require((1..=left.len()).contains(&items.len()))?;
        let mut seen = HashSet::new();
        for item in items {
            require(seen.insert(item.sku.as_str()))?;
            let (_, remaining, numbered, copies) = left.iter_mut()
                .find(|row| row.0 == item.sku.as_str()).ok_or(INVALID)?;
            require((1..=*remaining).contains(&item.qty))?;
            if *numbered {
                require(item.numbers.len() == item.qty as usize
                    && item.numbers.windows(2).all(|w| w[0] < w[1])
                    && item.numbers.iter().all(|n| copies.remove(n)))?;
            } else {
                require(item.numbers.is_empty())?;
            }
            *remaining -= item.qty;
        }
    }
    require(left.iter().all(|(_,n,_,copies)| *n == 0 && copies.is_empty()))
}

impl Action {
    fn validate(&self, event: &Event) -> Result<Option<i64>, String> {
        let (seq, revision) = match self {
            Self::Read {} => return Ok(None),
            Self::Prepare { seq, revision } | Self::Pack { seq, revision, .. }
            | Self::Ship { seq, revision, .. } | Self::Deliver { seq, revision, .. } =>
                (*seq, *revision),
        };
        matches(seq == event.seq)?;
        require((0..MAX_SAFE).contains(&revision))?;
        match self {
            Self::Read {} => unreachable!(),
            Self::Prepare { .. } => require(revision == 0)?,
            Self::Pack { parcels, checked, .. } => {
                require(*checked && revision >= 1)?;
                manifest(event, parcels.iter().map(|p| p.items.as_slice()))?;
            }
            Self::Ship { id, carrier, tracking_code, .. } => {
                require(revision >= 2 && (1..=MAX_PARCELS as i64).contains(id)
                    && valid_tracking(carrier, tracking_code))?;
            }
            Self::Deliver { id, .. } =>
                require(revision >= 3 && (1..=MAX_PARCELS as i64).contains(id))?,
        }
        require(serde_json::to_vec(self).map_err(|_| INVALID)?.len() <= MAX_BYTES)?;
        Ok(Some(revision + 1))
    }
}

pub(crate) fn validate_request(
    q: &Connection, scope: &str, site: &str, order_id: &str, action: &Action,
) -> Result<(), String> {
    action.validate(&reviewed(q, scope, site, order_id)?)?;
    Ok(())
}

impl Reply {
    fn validate(&self, event: &Event, site: &str) -> Result<(), String> {
        require(self.version == 1 && self.test && (0..=MAX_SAFE).contains(&self.revision))?;
        matches(self.site_id == site && self.order_id == event.order_id && self.seq == event.seq)?;
        if self.revision < 2 {
            let expected = if self.revision == 0 { "paid" } else { "preparing" };
            return require(self.stage == expected && self.parcels.is_empty());
        }
        manifest(event, self.parcels.iter().map(|p| p.items.as_slice()))?;
        let mut tracking = HashSet::new();
        let mut delivered = 0;
        for (i,p) in self.parcels.iter().enumerate() {
            require(p.id == (i+1) as i64)?;
            if let Some(sent) = p.shipped_at {
                require((event.created_at..=MAX_DATE).contains(&sent)
                    && valid_tracking(&p.carrier, &p.tracking_code)
                    && tracking.insert(p.tracking_code.to_ascii_lowercase()))?;
                if let Some(received) = p.delivered_at {
                    require((sent..=MAX_DATE).contains(&received))?;
                    delivered += 1;
                }
            } else {
                require(p.carrier.is_empty() && p.tracking_code.is_empty() && p.delivered_at.is_none())?;
            }
        }
        let sent = tracking.len();
        let count = self.parcels.len();
        let expected = if sent == 0 { "packed" }
            else if sent < count { "partial" }
            else if delivered < count { "shipped" }
            else { "delivered" };
        // Repacking before the first dispatch can increase the revision.
        require(self.stage == expected && self.revision >= (2 + sent + delivered) as i64)
    }

    fn acknowledges(&self, action: &Action) -> bool {
        match action {
            Action::Read {} => true,
            Action::Prepare { .. } => self.stage == "preparing",
            Action::Pack { parcels, .. } => self.stage == "packed"
                && self.parcels.len() == parcels.len()
                && self.parcels.iter().zip(parcels).all(|(a,b)| a.items == b.items),
            Action::Ship { id, carrier, tracking_code, .. } => self.parcels.iter().any(|p|
                p.id == *id && p.shipped_at.is_some() && p.delivered_at.is_none()
                && p.carrier == *carrier && p.tracking_code == *tracking_code),
            Action::Deliver { id, .. } => self.parcels.iter().any(|p|
                p.id == *id && p.delivered_at.is_some()),
        }
    }
}

pub(crate) fn validate_reply(
    q: &Connection, scope: &str, site: &str, order_id: &str, action: &Action, body: &[u8],
) -> Result<Value, String> {
    require(body.len() <= MAX_BYTES)?;
    let event = reviewed(q, scope, site, order_id)?;
    let next = action.validate(&event)?;
    let reply: Reply = serde_json::from_slice(body).map_err(|_| INVALID)?;
    let raw: Value = serde_json::from_slice(body).map_err(|_| INVALID)?;
    // Require explicit nulls for dates and named objects, including items.
    require(serde_json::to_value(&reply).map_err(|_| INVALID)? == raw)?;
    reply.validate(&event, site)?;
    if let Some(revision) = next {
        matches(revision == reply.revision && reply.acknowledges(action))?;
    }
    Ok(raw)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::shop_inbox::{apply, review};
    use serde_json::json;

    const SITE: &str = "sample-site";
    const ID: &str = "00000000-0000-4000-8000-000000000001";
    const SCOPE: &str = "one";
    const PAID: i64 = 1_750_000_000_000;

    fn fixture() -> (Connection, Value) {
        let raw = include_bytes!("../../tests/fixtures/shop-paid.json");
        let mut db = Connection::open_in_memory().unwrap();
        let tx = db.transaction().unwrap();
        for scope in [SCOPE, "other"] {
            apply(&tx, scope, SITE, 0, raw).unwrap();
            review::page(&tx, scope, 0).unwrap();
        }
        // Both archives have an identical paid event. Only one has been reviewed.
        tx.execute(
            "INSERT INTO shop_reviews(scope,order_id,seq,sample_id,created_sample,fee,postage,
                recorded_at,subtotal,shipping,originals,prints,objects)
             VALUES(?,?,6,1,1,0,0,?,34100,2500,1,2,1)", params![SCOPE,ID,PAID],
        ).unwrap();
        tx.commit().unwrap();
        let feed: Value = serde_json::from_slice(raw).unwrap();
        let sku = &feed["events"][0]["lines"][0]["sku"];
        let pack = json!({"op":"pack","seq":6,"revision":1,"checked":true,"parcels":[
            {"items":[{"sku":sku,"qty":1,"numbers":[]},{"sku":"ED-3","qty":1,"numbers":[1]}]},
            {"items":[{"sku":"ED-3","qty":1,"numbers":[2]},{"sku":"3D","qty":1,"numbers":[]}]}
        ]});
        (db,pack)
    }

    fn act(data: &Value) -> Action {
        serde_json::from_value(data.clone()).unwrap()
    }

    fn response(pack: &Value) -> Value {
        let parcels: Vec<_> = pack["parcels"].as_array().unwrap().iter().enumerate().map(|(i,p)|
            json!({"id":i+1,"items":p["items"],"carrier":"","trackingCode":"",
                "shippedAt":null,"deliveredAt":null})).collect();
        json!({"version":1,"test":true,"siteId":SITE,"orderId":ID,"seq":6,
            "revision":2,"stage":"packed","parcels":parcels})
    }

    fn check(db:&Connection, action:&Action, state:&Value) -> Result<Value,String> {
        validate_reply(db,SCOPE,SITE,ID,action,&serde_json::to_vec(state).unwrap())
    }

    #[test]
    fn shipping_requires_the_scoped_local_journal_and_exact_test_order() {
        let (db,pack)=fixture();
        let read=Action::Read {};
        validate_request(&db,SCOPE,SITE,ID,&read).unwrap();
        assert_eq!(validate_request(&db,"other",SITE,ID,&read).unwrap_err(),CONFLICT);
        assert!(validate_request(&db,SCOPE,"different",ID,&read).is_err());
        assert!(validate_request(&db,SCOPE,SITE,"../",&read).is_err());
        assert!(serde_json::from_value::<Action>(json!({"op":"read","orderId":ID})).is_err());
        let mut bad=pack.clone();
        bad["parcels"][0]["recipient"]=json!("private");
        assert!(serde_json::from_value::<Action>(bad).is_err());
        let mut state=response(&pack);
        state["revision"]=json!(0);
        state["stage"]=json!("paid");
        state["parcels"]=json!([]);
        check(&db,&read,&state).unwrap();
        state["revision"]=json!(1);
        state["stage"]=json!("preparing");
        let prepare=Action::Prepare{seq:6,revision:0};
        check(&db,&prepare,&state).unwrap();
        assert!(validate_request(&db,SCOPE,SITE,ID,&Action::Prepare{seq:7,revision:0}).is_err());
        for (key,value) in [
            ("siteId",json!("different")),("version",json!(2)),("test",json!(false)),
            ("orderId",json!("other")),("seq",json!(7)),("stage",json!("shipped")),
            ("recipient",json!({"email":"private"})),
        ] {
            let mut bad=state.clone();
            bad[key]=value;
            assert!(check(&db,&read,&bad).is_err(),"{key}");
        }
        assert!(validate_reply(&db,SCOPE,SITE,ID,&read,&vec![0;MAX_BYTES+1]).is_err());
    }

    #[test]
    fn split_copies_and_objects_must_cover_the_payment_exactly_once() {
        let (db,pack)=fixture();
        validate_request(&db,SCOPE,SITE,ID,&act(&pack)).unwrap();
        let state=response(&pack);
        check(&db,&act(&pack),&state).unwrap();
        let mut swapped=state.clone();
        swapped["parcels"][0]["items"][1]["numbers"]=json!([2]);
        swapped["parcels"][1]["items"][0]["numbers"]=json!([1]);
        assert!(check(&db,&act(&pack),&swapped).is_err());
        for (path,bad) in [
            ("/checked",json!(false)),("/revision",json!(0)),("/seq",json!(5)),
            ("/parcels/1/items",json!([])),
            ("/parcels/1/items/0/numbers",json!([1])),
            ("/parcels/1/items/0/numbers",json!([3])),
            ("/parcels/0/items/0/qty",json!(2)),
            ("/parcels/1/items/1/qty",json!(0)),
            ("/parcels/1/items/1/numbers",json!([1])),
            ("/parcels/1/items/1/sku",json!("OTHER")),
        ] {
            let mut draft=pack.clone();
            *draft.pointer_mut(path).unwrap()=bad;
            assert!(validate_request(&db,SCOPE,SITE,ID,&act(&draft)).is_err(),"{path}");
        }
        let mut order=reviewed(&db,SCOPE,SITE,ID).unwrap();
        if let Line::Object {qty,..}=&mut order.lines[2] { *qty=2; }
        let mut split=pack.clone();
        split["parcels"][0]["items"].as_array_mut().unwrap()
            .push(pack["parcels"][1]["items"][1].clone());
        act(&split).validate(&order).unwrap();
        let mut duplicate=pack.clone();
        duplicate["parcels"][1]["items"].as_array_mut().unwrap()
            .push(pack["parcels"][1]["items"][1].clone());
        assert!(act(&duplicate).validate(&order).is_err());
    }

    #[test]
    fn parcel_status_tracks_dispatch_and_delivery_independently() {
        let (db,pack)=fixture();
        let read=Action::Read {};
        let ship=json!({"op":"ship","seq":6,"revision":2,"id":1,
            "carrier":"Corriere","trackingCode":"ABC-1"});
        let mut state=response(&pack);
        state["revision"]=json!(3);
        state["stage"]=json!("partial");
        state["parcels"][0]["carrier"]=json!("Corriere");
        state["parcels"][0]["trackingCode"]=json!("ABC-1");
        state["parcels"][0]["shippedAt"]=json!(PAID+1);
        check(&db,&act(&ship),&state).unwrap();
        for (field,bad) in [
            ("id",json!(0)),("id",json!(21)),("carrier",json!("One\nTwo")),
            ("trackingCode",json!("https://invalid")),("trackingCode",json!(" ABC-1")),
        ] {
            let mut draft=ship.clone();
            draft[field]=bad;
            assert!(validate_request(&db,SCOPE,SITE,ID,&act(&draft)).is_err());
        }
        for (path,bad) in [
            ("/stage",json!("delivered")),("/revision",json!(4)),
            ("/parcels/1/id",json!(1)),("/parcels/0/trackingCode",json!("ABC-2")),
            ("/parcels/0/shippedAt",json!(PAID-1)),("/parcels/1/deliveredAt",json!(PAID+1)),
        ] {
            let mut changed=state.clone();
            *changed.pointer_mut(path).unwrap()=bad;
            assert!(check(&db,&act(&ship),&changed).is_err(),"{path}");
        }
        let mut missing=state.clone();
        missing["parcels"][1].as_object_mut().unwrap().remove("deliveredAt");
        assert!(check(&db,&read,&missing).is_err());
        state["parcels"][0]["deliveredAt"]=json!(PAID+2);
        state["revision"]=json!(4);
        check(&db,&Action::Deliver{seq:6,revision:3,id:1},&state).unwrap();
        state["parcels"][1]["carrier"]=json!("Other");
        state["parcels"][1]["trackingCode"]=json!("abc-1");
        state["parcels"][1]["shippedAt"]=json!(PAID+3);
        state["revision"]=json!(5);
        state["stage"]=json!("shipped");
        assert!(check(&db,&read,&state).is_err());
        state["parcels"][1]["trackingCode"]=json!("ABC-2");
        check(&db,&read,&state).unwrap();
        state["parcels"][1]["deliveredAt"]=json!(PAID+2);
        state["revision"]=json!(6);
        state["stage"]=json!("delivered");
        let delivered=Action::Deliver{seq:6,revision:5,id:2};
        assert!(check(&db,&delivered,&state).is_err());
        state["parcels"][1]["deliveredAt"]=json!(PAID+4);
        check(&db,&delivered,&state).unwrap();
    }
}
