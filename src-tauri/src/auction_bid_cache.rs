//! Last verified private bid lists. They live in the user's local archive and backups,
//! never in logs or in the public website. A stale response cannot replace a newer one.
use crate::db::Database;
use chrono::Utc;
use rusqlite::{params, OptionalExtension};
use serde::Serialize;
use serde_json::Value;
use tauri::State;

#[derive(Debug,Serialize)]
#[serde(rename_all="camelCase")]
pub struct BidSnapshot { tenant_id:String, auction_id:String, auction_version:i64, checked_at:String, bids:Value }

fn valid_id(v:&str)->bool { !v.is_empty() && v.len()<=100 && v.bytes().all(|b| b.is_ascii_alphanumeric() || b==b'_' || b==b'-') }

fn save(db:&Database, tenant_id:&str, auction_id:&str, auction_version:i64, bids:Value)->Result<(),String> {
    if !valid_id(tenant_id) || !valid_id(auction_id) || !(0..=9_007_199_254_740_991).contains(&auction_version) { return Err("invalid_snapshot".into()); }
    let items=bids.as_array().ok_or("invalid_snapshot")?;
    if items.len()>10_000 || items.iter().any(|v|!v.is_object()) { return Err("invalid_snapshot".into()); }
    let json=serde_json::to_string(&bids).map_err(crate::util::friendly)?;
    if json.len()>4_000_000 { return Err("snapshot_too_large".into()); }
    let conn=db.conn.lock().map_err(crate::util::friendly)?;
    conn.execute("INSERT INTO auction_bid_snapshots(tenant_id,auction_id,auction_version,checked_at,bids_json) VALUES(?1,?2,?3,?4,?5)
        ON CONFLICT(tenant_id,auction_id) DO UPDATE SET auction_version=excluded.auction_version,checked_at=excluded.checked_at,bids_json=excluded.bids_json
        WHERE excluded.auction_version>=auction_bid_snapshots.auction_version",
        params![tenant_id,auction_id,auction_version,Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis,true),json]).map_err(crate::util::friendly)?;
    Ok(())
}

fn get(db:&Database,tenant_id:&str,auction_id:&str)->Result<Option<BidSnapshot>,String> {
    if !valid_id(tenant_id) || !valid_id(auction_id) { return Err("invalid_snapshot".into()); }
    let conn=db.conn.lock().map_err(crate::util::friendly)?;
    let row:Option<(i64,String,String)>=conn.query_row("SELECT auction_version,checked_at,bids_json FROM auction_bid_snapshots WHERE tenant_id=?1 AND auction_id=?2",
        params![tenant_id,auction_id],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?))).optional().map_err(crate::util::friendly)?;
    row.map(|(auction_version,checked_at,json)|Ok(BidSnapshot { tenant_id:tenant_id.into(),auction_id:auction_id.into(),auction_version,checked_at,
        bids:serde_json::from_str(&json).map_err(|_|"invalid_snapshot".to_string())? })).transpose()
}

#[tauri::command]
pub fn auction_bid_snapshot_save(db:State<'_,Database>,tenant_id:String,auction_id:String,auction_version:i64,bids:Value)->Result<(),String> {
    save(&db,&tenant_id,&auction_id,auction_version,bids)
}
#[tauri::command]
pub fn auction_bid_snapshot_get(db:State<'_,Database>,tenant_id:String,auction_id:String)->Result<Option<BidSnapshot>,String> { get(&db,&tenant_id,&auction_id) }

#[cfg(test)]
mod tests {
    use super::*;
    #[test] fn complete_bid_details_survive_archive_reopening() {
        let dir=tempfile::tempdir().unwrap();
        let expected=serde_json::json!([{
            "bidId":"test-bid", "amount":15000, "placedAt":"2026-11-28T18:00:00.000Z",
            "bidderLabel":"#1", "bidderName":"Persona di prova", "bidderEmail":"test@example.test",
            "state":"cancelled", "isLeading":false, "cancelledAt":"2026-11-28T18:05:00.000Z",
            "cancelReason":"other", "cancelNote":"Nota di prova"
        }]);
        { let db=crate::db::open(dir.path().into()).unwrap();
          save(&db,"artist","auction",1,expected.clone()).unwrap(); }
        let db=crate::db::open(dir.path().into()).unwrap();
        assert_eq!(get(&db,"artist","auction").unwrap().unwrap().bids,expected);
    }
    #[test] fn snapshots_survive_reopening_and_older_responses_do_not_replace_newer_bids() {
        let dir=tempfile::tempdir().unwrap();
        { let db=crate::db::open(dir.path().into()).unwrap();
          save(&db,"artist","auction",4,serde_json::json!([{"bidId":"b2","amount":200}])).unwrap();
          save(&db,"artist","auction",3,serde_json::json!([{"bidId":"b1","amount":100}])).unwrap();
          assert!(save(&db,"../artist","auction",5,serde_json::json!([])).is_err()); }
        let db=crate::db::open(dir.path().into()).unwrap();
        let value=get(&db,"artist","auction").unwrap().unwrap();
        assert_eq!(value.auction_version,4); assert_eq!(value.bids[0]["bidId"],"b2");
        assert!(get(&db,"other","auction").unwrap().is_none());
    }
}
