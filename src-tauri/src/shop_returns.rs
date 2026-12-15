//! Aftercare in the private test shop. The signed-in pilot can only reference
//! payments already reviewed in this archive. Replay the shop's bounded history
//! to verify amounts and transitions without writing to the sales archive.
use super::{shipping, Event, Line, MAX_BYTES, MAX_SAFE};
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;

const INVALID: &str = "return_invalid";
const CONFLICT: &str = "return_conflict";
const MAX_EVENTS: i64 = 512;
const MAX_DATE: i64 = 8_640_000_000_000_000;

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Change {
    seq: i64,
    revision: i64,
    shipping_revision: i64,
    sku: String,
    unit: i64,
    cents: i64,
}

#[derive(Deserialize, Serialize)]
#[serde(tag = "op", rename_all = "lowercase", deny_unknown_fields)]
pub enum Action {
    Read {},
    Return(Change),
    Lost(Change),
    Intact(Change),
    Damaged(Change),
    Retire(Change),
    Restock(Change),
    Refund(Change),
    Cancel(Change),
}

#[derive(Deserialize, Serialize, Copy, Clone, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
enum Op { Return, Lost, Intact, Damaged, Retire, Restock, Refund, Cancel }

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Entry {
    op: Op,
    sku: String,
    unit: i64,
    cents: i64,
    at: i64,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Dispatch {
    sku: String,
    units: Vec<i64>,
    delivered: bool,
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
    shipping_revision: i64,
    cancelled: bool,
    refunded: i64,
    events: Vec<Entry>,
    dispatch: Vec<Dispatch>,
}

fn require(ok: bool) -> Result<(), String> {
    if ok { Ok(()) } else { Err(INVALID.into()) }
}

fn reviewed(q: &Connection, scope: &str, site: &str, id: &str) -> Result<Event, String> {
    shipping::reviewed(q, scope, site, id).map_err(|_| CONFLICT.to_owned())
}

// The public unit identifier is the paid print number, never an offset into
// the edition. Objects use their one-based order position. Unit zero is
// reserved for shipping credits and whole-order cancellations.
fn price(order: &Event, sku: &str, unit: i64) -> Result<i64, String> {
    order.lines.iter().find_map(|line| match line {
        Line::Original { sku: key, unit: cents, qty, .. }
        | Line::Object { sku: key, unit: cents, qty, .. }
            if key == sku && (1..=*qty).contains(&unit) => Some(*cents),
        Line::Print { sku: key, unit: cents, numbers, prices, .. } if key == sku =>
            numbers.binary_search(&unit).ok().and_then(|i| match prices {
                Some(values) => values.get(i).copied(),
                None => Some(*cents),
            }),
        _ => None,
    }).ok_or_else(|| INVALID.into())
}

fn validate_amount(order: &Event, op: Op, sku: &str, unit: i64, cents: i64) -> Result<i64, String> {
    if op == Op::Cancel {
        require(sku.is_empty() && unit == 0 && (0..=order.total).contains(&cents))?;
        return Ok(order.total);
    }
    let cap = if op == Op::Refund && sku.is_empty() && unit == 0 {
        order.shipping
    } else {
        price(order, sku, unit)?
    };
    require(if op == Op::Refund { (1..=cap).contains(&cents) } else { cents == 0 })?;
    Ok(cap)
}

impl Action {
    fn change(&self) -> Option<(Op, &Change)> {
        Some(match self {
            Self::Read {} => return None,
            Self::Return(c) => (Op::Return,c),
            Self::Lost(c) => (Op::Lost,c),
            Self::Intact(c) => (Op::Intact,c),
            Self::Damaged(c) => (Op::Damaged,c),
            Self::Retire(c) => (Op::Retire,c),
            Self::Restock(c) => (Op::Restock,c),
            Self::Refund(c) => (Op::Refund,c),
            Self::Cancel(c) => (Op::Cancel,c),
        })
    }

    fn validate(&self, order: &Event) -> Result<(), String> {
        let Some((op, c)) = self.change() else { return Ok(()) };
        if c.seq != order.seq { return Err(CONFLICT.into()); }
        require((0..MAX_EVENTS).contains(&c.revision) && (0..=MAX_SAFE).contains(&c.shipping_revision))?;
        validate_amount(order, op, &c.sku, c.unit, c.cents)?;
        Ok(())
    }
}

pub(crate) fn validate_request(
    q: &Connection, scope: &str, site: &str, id: &str, action: &Action,
) -> Result<(), String> {
    action.validate(&reviewed(q, scope, site, id)?)
}

impl Reply {
    fn validate(&self, order: &Event, site: &str, action: &Action) -> Result<(), String> {
        require(self.version == 1 && self.test && self.site_id == site &&
            self.order_id == order.order_id && self.seq == order.seq &&
            self.revision == self.events.len() as i64 && self.revision <= MAX_EVENTS &&
            (0..=MAX_SAFE).contains(&self.shipping_revision) && self.dispatch.len() <= 600)?;
        let mut dispatch = HashMap::new();
        for item in &self.dispatch {
            require((1..=999).contains(&item.units.len()) &&
                self.shipping_revision >= if item.delivered { 4 } else { 3 })?;
            for &unit in &item.units {
                price(order, &item.sku, unit)?;
                require(dispatch.insert((item.sku.as_str(), unit), item.delivered).is_none())?;
            }
        }
        let mut states = HashMap::new();
        let mut credits = HashMap::new();
        let mut refunded = 0;
        let mut cancelled = false;
        let mut at = order.created_at;
        for e in &self.events {
            require((at..=MAX_DATE).contains(&e.at))?;
            at = e.at;
            let cap = validate_amount(order, e.op, &e.sku, e.unit, e.cents)?;
            let key = (e.sku.as_str(), e.unit);
            let state = states.get(&key).copied().or(cancelled.then_some(Op::Intact));
            match e.op {
                Op::Cancel => {
                    require(!cancelled && dispatch.is_empty() && e.cents == order.total - refunded)?;
                    cancelled = true;
                }
                Op::Refund => {
                    let credited = credits.entry(key).or_insert(0_i64);
                    *credited += e.cents;
                    require(!cancelled && *credited <= cap)?;
                }
                op => {
                    require(match op {
                        Op::Return => state.is_none() && dispatch.get(&key) == Some(&true),
                        // A delayed delivery may have occurred since the loss was reported.
                        Op::Lost => state.is_none() && dispatch.contains_key(&key),
                        Op::Intact | Op::Damaged => matches!(state, Some(Op::Lost | Op::Return)),
                        Op::Retire => matches!(state, Some(Op::Lost | Op::Intact | Op::Damaged)),
                        Op::Restock => state == Some(Op::Intact)
                            && (cancelled || credits.get(&key) == Some(&cap)),
                        _ => false,
                    })?;
                    states.insert(key, op);
                }
            }
            refunded += e.cents;
            require(refunded <= order.total)?;
        }
        require(refunded == self.refunded && self.cancelled == cancelled)?;
        if let Some((op, c)) = action.change() {
            let ack = self.events.last().ok_or(CONFLICT)?;
            if c.revision + 1 != self.revision || c.shipping_revision != self.shipping_revision ||
                ack.op != op || ack.sku != c.sku || ack.unit != c.unit || ack.cents != c.cents ||
                (op == Op::Lost && dispatch.get(&(c.sku.as_str(), c.unit)) != Some(&false)) {
                return Err(CONFLICT.into());
            }
        }
        Ok(())
    }
}

pub(crate) fn validate_reply(
    q: &Connection, scope: &str, site: &str, id: &str, action: &Action, body: &[u8],
) -> Result<Value, String> {
    require(body.len() <= MAX_BYTES)?;
    let order = reviewed(q, scope, site, id)?;
    action.validate(&order)?;
    let reply: Reply = serde_json::from_slice(body).map_err(|_| INVALID)?;
    let raw: Value = serde_json::from_slice(body).map_err(|_| INVALID)?;
    require(serde_json::to_value(&reply).map_err(|_| INVALID)? == raw)?;
    reply.validate(&order, site, action)?;
    Ok(raw)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::shop_inbox::{apply, review};
    use rusqlite::params;
    use serde_json::json;

    const SITE: &str = "sample-site";
    const ID: &str = "00000000-0000-4000-8000-000000000001";
    const AT: i64 = 1_750_000_000_100;

    fn fixture() -> Connection {
        let mut db = Connection::open_in_memory().unwrap();
        let tx = db.transaction().unwrap();
        for scope in ["a", "b"] {
            apply(&tx, scope, SITE, 0, include_bytes!("../../tests/fixtures/shop-paid.json")).unwrap();
            review::page(&tx, scope, 0).unwrap();
        }
        tx.execute(
            "INSERT INTO shop_reviews(scope,order_id,seq,sample_id,created_sample,fee,postage,
                recorded_at,subtotal,shipping,originals,prints,objects)
             VALUES('a',?,6,1,1,0,0,?,34100,2500,1,2,1)", params![ID,AT],
        ).unwrap();
        tx.commit().unwrap();
        db
    }

    fn entry(op: &str, amount: i64) -> Value {
        json!({"op":op,"sku":"ED-3","unit":2,"cents":amount,"at":AT})
    }

    fn state(events: Vec<Value>) -> Value {
        let total = events.iter().map(|e| e["cents"].as_i64().unwrap()).sum::<i64>();
        json!({"version":1,"test":true,"siteId":SITE,"orderId":ID,"seq":6,
            "revision":events.len(),"shippingRevision":4,"cancelled":false,
            "refunded":total,"events":events,
            "dispatch":[{"sku":"ED-3","units":[2],"delivered":true}]})
    }

    fn check(db: &Connection, action: &Action, data: &Value) -> Result<Value,String> {
        validate_reply(db,"a",SITE,ID,action,&serde_json::to_vec(data).unwrap())
    }

    #[test]
    fn aftercare_binds_each_credit_and_inspection_to_a_reviewed_copy() {
        let db = fixture();
        let read = Action::Read {};
        assert!(validate_request(&db,"b",SITE,ID,&read).is_err());
        assert!(validate_request(&db,"a","different",ID,&read).is_err());
        assert!(validate_request(&db,"a",SITE,"../",&read).is_err());
        let command = json!({"op":"restock","seq":6,"revision":4,"shippingRevision":4,
            "sku":"ED-3","unit":2,"cents":0});
        let action: Action = serde_json::from_value(command.clone()).unwrap();
        assert_eq!(serde_json::to_value(&action).unwrap(),command);
        validate_request(&db,"a",SITE,ID,&action).unwrap();
        let data = state(vec![entry("return",0),entry("refund",300),entry("intact",0),
            entry("refund",400),entry("restock",0)]);
        check(&db,&action,&data).unwrap();
        for (path,bad) in [
            ("/events/0/unit",json!(1)), ("/events/0/at",json!(AT+1)),
            ("/events/2/op",json!("damaged")), ("/events/1/cents",json!(301)),
            ("/dispatch/0/units",json!([2,2])), ("/dispatch/0/delivered",json!(false)),
            ("/test",json!(false)), ("/cancelled",json!(true)), ("/refunded",json!(699)),
            ("/revision",json!(6)), ("/shippingRevision",json!(5)),
        ] {
            let mut raw=data.clone();
            *raw.pointer_mut(path).unwrap()=bad;
            assert!(check(&db,&action,&raw).is_err(),"{path}");
        }
        let mut private=data.clone();
        private["events"][0]["recipient"]=json!("hidden");
        assert!(check(&db,&read,&private).is_err());
        for (field, bad) in [("unit",3), ("seq",7), ("cents",1), ("revision",512)] {
            let mut raw=command.clone();
            raw[field]=json!(bad);
            let bad_action: Action = serde_json::from_value(raw).unwrap();
            assert!(validate_request(&db,"a",SITE,ID,&bad_action).is_err(),"{field}");
        }
        for events in [
            vec![entry("refund",700),entry("restock",0)],
            vec![entry("return",0),entry("intact",0),entry("refund",699),entry("restock",0)],
            vec![entry("refund",700),entry("refund",1)],
            vec![entry("return",0),entry("damaged",0),entry("retire",0),entry("intact",0)],
        ] {
            assert!(check(&db,&read,&state(events)).is_err());
        }
    }

    #[test]
    fn loss_can_precede_a_late_delivery_but_cannot_be_reported_after_it() {
        let db = fixture();
        let mut data = state(vec![entry("lost",0)]);
        let action = serde_json::from_value(json!({"op":"lost","seq":6,"revision":0,
            "shippingRevision":4,"sku":"ED-3","unit":2,"cents":0})).unwrap();
        assert!(check(&db,&action,&data).is_err());
        data["dispatch"][0]["delivered"]=json!(false);
        check(&db,&action,&data).unwrap();
        let later = state(vec![entry("lost",0),entry("damaged",0),entry("retire",0)]);
        check(&db,&Action::Read {},&later).unwrap();
    }

    #[test]
    fn cancellation_credits_only_the_remainder_before_first_dispatch() {
        let db = fixture();
        let read = Action::Read {};
        let mut cancelled = state(vec![
            json!({"op":"refund","sku":"","unit":0,"cents":500,"at":AT}),
            entry("refund",400),
            json!({"op":"cancel","sku":"","unit":0,"cents":35700,"at":AT}),
            entry("restock",0),
        ]);
        cancelled["cancelled"]=json!(true);
        assert!(check(&db,&read,&cancelled).is_err());
        cancelled["dispatch"]=json!([]);
        cancelled["shippingRevision"]=json!(0);
        check(&db,&read,&cancelled).unwrap();
        cancelled["events"][2]["cents"]=json!(35699);
        cancelled["refunded"]=json!(36599);
        assert!(check(&db,&read,&cancelled).is_err());
    }
}
