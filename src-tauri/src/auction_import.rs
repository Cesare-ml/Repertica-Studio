//! Materialize imported auction history as native, queryable records. The source
//! evidence is retained separately and is never treated as a live server state.
use rusqlite::{params,Connection};
use serde::{Deserialize,Serialize};
use serde_json::Value;
use sha2::{Digest,Sha256};
use tauri::State;
use crate::db::Database;

fn text<'a>(v:&'a Value,key:&str)->Option<&'a str>{v.get(key).and_then(Value::as_str).filter(|s|!s.is_empty())}
fn id(v:&Value,key:&str)->Result<String,Box<dyn std::error::Error>> {Ok(v.get(key).and_then(Value::as_i64).filter(|v|*v>0).ok_or("Identificativo asta non valido")?.to_string())}
fn list<'a>(v:&'a Value,key:&str)->Result<&'a Vec<Value>,Box<dyn std::error::Error>>{Ok(v.get(key).and_then(Value::as_array).ok_or("Dettagli asta incompleti")?)}

pub(crate) fn migrate(conn:&Connection)->Result<(),Box<dyn std::error::Error>>{
    let exists:bool=conn.query_row("SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name='studio_auctions')",[],|r|r.get(0))?;
    if exists {
        let n:i64=conn.query_row("SELECT COUNT(*) FROM sqlite_schema WHERE type='table' AND name IN ('studio_auctions','studio_auction_participants','studio_auction_bids','studio_auction_events')",[],|r|r.get(0))?;
        if n!=4{return Err("Schema aste incompleto".into());}
        let missing:bool=conn.query_row("SELECT EXISTS(SELECT 1 FROM imported_auction_history h WHERE NOT EXISTS(SELECT 1 FROM studio_auctions a WHERE a.source=h.source AND a.source_owner=h.source_owner AND a.source_id=h.source_id))",[],|r|r.get(0))?;
        if missing{return Err("Aste importate non riconciliate".into());}
        conn.execute_batch("PRAGMA user_version=28;")?;return Ok(());
    }
    let tx=conn.unchecked_transaction()?;
    tx.execute_batch("CREATE TABLE studio_auctions (
       id TEXT PRIMARY KEY,source TEXT NOT NULL,source_owner TEXT NOT NULL,source_id TEXT NOT NULL,
       artwork_id TEXT REFERENCES artworks(id) ON DELETE RESTRICT,title TEXT NOT NULL,
       source_status TEXT NOT NULL,observed_status TEXT,observed_at TEXT,remote_id TEXT,observed_current_cents INTEGER,
       starts_at TEXT,ends_at TEXT,starting_cents INTEGER NOT NULL,increment_cents INTEGER NOT NULL,
       reserve_cents INTEGER,shipping_cents INTEGER NOT NULL,internal_notes TEXT,imported_at TEXT NOT NULL,
       UNIQUE(source,source_owner,source_id)
    );
    CREATE TABLE studio_auction_participants (
       auction_id TEXT NOT NULL REFERENCES studio_auctions(id) ON DELETE RESTRICT,source_id TEXT NOT NULL,
       name TEXT,email TEXT,phone TEXT,status TEXT,details_json TEXT NOT NULL,PRIMARY KEY(auction_id,source_id)
    );
    CREATE TABLE studio_auction_bids (
       auction_id TEXT NOT NULL REFERENCES studio_auctions(id) ON DELETE RESTRICT,source_id TEXT NOT NULL,
       participant_id TEXT,amount_cents INTEGER NOT NULL,accepted_at TEXT,status TEXT,invalid_reason TEXT,details_json TEXT NOT NULL,
       PRIMARY KEY(auction_id,source_id),FOREIGN KEY(auction_id,participant_id) REFERENCES studio_auction_participants(auction_id,source_id) ON DELETE RESTRICT
    );
    CREATE TABLE studio_auction_events (
       auction_id TEXT NOT NULL REFERENCES studio_auctions(id) ON DELETE RESTRICT,source_id TEXT NOT NULL,
       event_type TEXT,occurred_at TEXT,details_json TEXT NOT NULL,PRIMARY KEY(auction_id,source_id)
    );")?;
    let rows={let mut q=tx.prepare("SELECT source,source_owner,source_id,artwork_id,payload_json,payload_sha256,imported_at FROM imported_auction_history ORDER BY source,source_owner,source_id")?;
      let result=q.query_map([],|r|Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?,r.get::<_,String>(2)?,r.get::<_,Option<String>>(3)?,r.get::<_,String>(4)?,r.get::<_,String>(5)?,r.get::<_,String>(6)?)))?.collect::<Result<Vec<_>,_>>()?;result};
    for (source,owner,sid,artwork,raw,hash,imported_at) in rows {
       if source!="gestionale-opere"||owner!="1"||sid.is_empty()||!sid.bytes().all(|b|b.is_ascii_digit()){return Err("Provenienza asta non supportata".into());}
       if format!("{:x}",Sha256::digest(raw.as_bytes()))!=hash{return Err("Impronta asta importata non valida".into());}
       let v:Value=serde_json::from_str(&raw)?;let a=v.get("auction").filter(|x|x.is_object()).ok_or("Asta incompleta")?;
       if id(a,"id")?!=sid{return Err("Identificativo asta incoerente".into());}
       let o=v.get("observation").filter(|x|x.is_object()).ok_or("Osservazione asta mancante")?;
       let key=format!("{}\0{}\0{}",source,owner,sid);let aid=format!("imported-{:x}",Sha256::digest(key.as_bytes()));
       let title=text(a,"titolo_pubblico").ok_or("Titolo asta mancante")?;
       let current=match o.get("current_bid_amount") {None|Some(Value::Null)=>None,Some(v)=>Some(v.as_i64().filter(|x|(0..=100_000_000_000).contains(x)).ok_or("Offerta osservata non valida")?)};
       let reserve=match a.get("prezzo_riserva") {None|Some(Value::Null)=>None,v=>Some(crate::sales_import::money(v)?)};
       tx.execute("INSERT INTO studio_auctions(id,source,source_owner,source_id,artwork_id,title,source_status,observed_status,observed_at,remote_id,observed_current_cents,starts_at,ends_at,starting_cents,increment_cents,reserve_cents,shipping_cents,internal_notes,imported_at)
         VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18,?19)",params![aid,source,owner,sid,artwork,title,text(a,"stato").ok_or("Stato asta mancante")?,text(o,"status"),text(o,"observed_at"),text(a,"remote_auction_id"),current,text(a,"apertura_at"),text(a,"chiusura_at"),crate::sales_import::money(a.get("importo_partenza"))?,crate::sales_import::money(a.get("importo_incremento_minimo"))?,reserve,crate::sales_import::money(a.get("costo_spedizione_italia"))?,text(a,"note_interne"),imported_at])?;
       for p in list(&v,"participants")? {
          tx.execute("INSERT INTO studio_auction_participants(auction_id,source_id,name,email,phone,status,details_json) VALUES(?1,?2,?3,?4,?5,?6,?7)",params![aid,id(p,"id")?,text(p,"nome_dichiarato"),text(p,"email_normalizzata"),text(p,"telefono_dichiarato"),text(p,"stato"),serde_json::to_string(p)?])?;
       }
       for b in list(&v,"bids")? {
          let participant=match b.get("id_partecipante") {None|Some(Value::Null)=>None,_=>Some(id(b,"id_partecipante")?)};
          tx.execute("INSERT INTO studio_auction_bids(auction_id,source_id,participant_id,amount_cents,accepted_at,status,invalid_reason,details_json) VALUES(?1,?2,?3,?4,?5,?6,?7,?8)",params![aid,id(b,"id")?,participant,crate::sales_import::money(b.get("importo"))?,text(b,"accepted_at_server").or_else(||text(b,"data_creazione")),text(b,"stato"),text(b,"invalidation_reason"),serde_json::to_string(b)?])?;
       }
       for e in list(&v,"events")? {
          tx.execute("INSERT INTO studio_auction_events(auction_id,source_id,event_type,occurred_at,details_json) VALUES(?1,?2,?3,?4,?5)",params![aid,id(e,"id")?,text(e,"event_type"),text(e,"occurred_at"),serde_json::to_string(e)?])?;
       }
    }
    if tx.query_row("SELECT EXISTS(SELECT 1 FROM pragma_foreign_key_check)",[],|r|r.get::<_,bool>(0))?{return Err("Collegamenti asta non validi".into());}
    tx.execute_batch("PRAGMA user_version=28;")?;tx.commit()?;Ok(())
}

#[derive(Serialize)]
pub struct StudioAuction {id:String,artwork_id:Option<String>,artwork_title:Option<String>,artwork_code:Option<String>,title:String,
  source_status:String,observed_status:Option<String>,observed_at:Option<String>,remote_id:Option<String>,observed_current_cents:Option<i64>,starts_at:Option<String>,ends_at:Option<String>,
  starting_cents:i64,increment_cents:i64,reserve_cents:Option<i64>,shipping_cents:i64,internal_notes:Option<String>,bid_count:i64,participant_count:i64}
#[tauri::command]
pub fn list_studio_auctions(db:State<'_,Database>)->Result<Vec<StudioAuction>,String>{
 let c=db.conn.lock().map_err(crate::util::friendly)?;
 let mut q=c.prepare("SELECT s.id,s.artwork_id,a.title,a.code,s.title,s.source_status,s.observed_status,s.observed_at,s.remote_id,s.observed_current_cents,s.starts_at,s.ends_at,
   s.starting_cents,s.increment_cents,s.reserve_cents,s.shipping_cents,s.internal_notes,
   (SELECT COUNT(*) FROM studio_auction_bids b WHERE b.auction_id=s.id),
   (SELECT COUNT(*) FROM studio_auction_participants p WHERE p.auction_id=s.id)
   FROM studio_auctions s LEFT JOIN artworks a ON a.id=s.artwork_id ORDER BY s.ends_at DESC,s.id").map_err(crate::util::friendly)?;
 let rows=q.query_map([],|r|Ok(StudioAuction{id:r.get(0)?,artwork_id:r.get(1)?,artwork_title:r.get(2)?,artwork_code:r.get(3)?,title:r.get(4)?,source_status:r.get(5)?,observed_status:r.get(6)?,observed_at:r.get(7)?,remote_id:r.get(8)?,observed_current_cents:r.get(9)?,starts_at:r.get(10)?,ends_at:r.get(11)?,starting_cents:r.get(12)?,increment_cents:r.get(13)?,reserve_cents:r.get(14)?,shipping_cents:r.get(15)?,internal_notes:r.get(16)?,bid_count:r.get(17)?,participant_count:r.get(18)?})).map_err(crate::util::friendly)?.collect::<Result<Vec<_>,_>>().map_err(crate::util::friendly)?;
 Ok(rows)
}

#[tauri::command]
pub fn studio_auction_evidence(db:State<'_,Database>,auction_id:String)->Result<Value,String>{
 let c=db.conn.lock().map_err(crate::util::friendly)?;
 let (raw,title,notes,starts,ends,starting,increment,reserve,shipping,status,payment,contact,corrected):(String,String,Option<String>,Option<String>,Option<String>,i64,i64,Option<i64>,i64,String,Option<String>,Option<String>,bool)=c.query_row("SELECT h.payload_json,a.title,a.internal_notes,a.starts_at,a.ends_at,a.starting_cents,a.increment_cents,a.reserve_cents,a.shipping_cents,a.source_status,x.payment_status,x.winner_contact_status,x.auction_id IS NOT NULL FROM studio_auctions a JOIN imported_auction_history h ON h.source=a.source AND h.source_owner=a.source_owner AND h.source_id=a.source_id LEFT JOIN studio_auction_corrections x ON x.auction_id=a.id WHERE a.id=?1",[&auction_id],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?,r.get(5)?,r.get(6)?,r.get(7)?,r.get(8)?,r.get(9)?,r.get(10)?,r.get(11)?,r.get(12)?))).map_err(crate::util::friendly)?;
 let mut data:Value=serde_json::from_str(&raw).map_err(crate::util::friendly)?;
 let a=data.get_mut("auction").and_then(Value::as_object_mut).ok_or("Asta non leggibile")?;
 a.insert("titolo_pubblico".into(),Value::String(title));a.insert("note_interne".into(),notes.map(Value::String).unwrap_or(Value::Null));
 a.insert("apertura_at".into(),serde_json::json!(starts)); a.insert("chiusura_at".into(),serde_json::json!(ends));
 a.insert("importo_partenza".into(),serde_json::json!(starting as f64/100.)); a.insert("importo_incremento_minimo".into(),serde_json::json!(increment as f64/100.));
 a.insert("prezzo_riserva".into(),serde_json::json!(reserve.map(|n|n as f64/100.))); a.insert("costo_spedizione_italia".into(),serde_json::json!(shipping as f64/100.));
 a.insert("stato".into(),serde_json::json!(status));
 if corrected {a.insert("stato_pagamento".into(),serde_json::json!(payment));a.insert("stato_contatto_vincitore".into(),serde_json::json!(contact));}
 if let Some(entries)=data.get_mut("participants").and_then(Value::as_array_mut){
  for entry in entries {if let Ok(sid)=id(entry,"id") {let row=c.query_row("SELECT name,email,phone,status FROM studio_auction_participants WHERE auction_id=?1 AND source_id=?2",params![auction_id,sid],|r|Ok((r.get::<_,Option<String>>(0)?,r.get::<_,Option<String>>(1)?,r.get::<_,Option<String>>(2)?,r.get::<_,Option<String>>(3)?))).map_err(crate::util::friendly)?;
    if let Some(e)=entry.as_object_mut(){e.insert("nome_dichiarato".into(),serde_json::json!(row.0));e.insert("email_normalizzata".into(),serde_json::json!(row.1));e.insert("telefono_dichiarato".into(),serde_json::json!(row.2));e.insert("stato".into(),serde_json::json!(row.3));}
  }}
 }
 if let Some(entries)=data.get_mut("bids").and_then(Value::as_array_mut){
  for entry in entries {if let Ok(sid)=id(entry,"id") {let row=c.query_row("SELECT amount_cents,accepted_at,status,invalid_reason FROM studio_auction_bids WHERE auction_id=?1 AND source_id=?2",params![auction_id,sid],|r|Ok((r.get::<_,i64>(0)?,r.get::<_,Option<String>>(1)?,r.get::<_,Option<String>>(2)?,r.get::<_,Option<String>>(3)?))).map_err(crate::util::friendly)?;
    if let Some(e)=entry.as_object_mut(){e.insert("importo".into(),serde_json::json!(row.0 as f64/100.));e.insert("accepted_at_server".into(),serde_json::json!(row.1));e.insert("stato".into(),serde_json::json!(row.2));e.insert("invalidation_reason".into(),serde_json::json!(row.3));}
  }}
 }
 Ok(data)
}

#[derive(Debug,Deserialize)]
pub struct AuctionCorrection {
 title:String, notes:Option<String>, starts_at:Option<String>, ends_at:Option<String>,
 starting_cents:i64, increment_cents:i64, reserve_cents:Option<i64>, shipping_cents:i64,
 source_status:String, payment_status:Option<String>, winner_contact_status:Option<String>,
}
fn valid_datetime(value:&str)->bool {
 chrono::DateTime::parse_from_rfc3339(value).is_ok() || chrono::NaiveDateTime::parse_from_str(value,"%Y-%m-%dT%H:%M:%S").is_ok() || chrono::NaiveDateTime::parse_from_str(value,"%Y-%m-%dT%H:%M").is_ok()
}
fn update_studio_auction_core(c:&mut Connection,auction_id:String,input:AuctionCorrection)->Result<(),String>{
 let title=crate::commands::clean(Some(input.title),160)?.ok_or("Titolo obbligatorio")?;
 let notes=crate::commands::clean(input.notes,15000)?;
 let starts=crate::commands::clean(input.starts_at,64)?;let ends=crate::commands::clean(input.ends_at,64)?;
 if starts.as_deref().is_some_and(|v|!valid_datetime(v))||ends.as_deref().is_some_and(|v|!valid_datetime(v)){return Err("Data e ora non valide".into());}
 for v in [Some(input.starting_cents),Some(input.increment_cents),input.reserve_cents,Some(input.shipping_cents)].into_iter().flatten() {if !(0..=100_000_000_000).contains(&v){return Err("Importo non valido".into());}}
 let status=crate::commands::clean(Some(input.source_status),80)?.ok_or("Stato obbligatorio")?;
 let payment=crate::commands::clean(input.payment_status,120)?;let contact=crate::commands::clean(input.winner_contact_status,120)?;
 let tx=c.transaction().map_err(crate::util::friendly)?;
 if tx.execute("UPDATE studio_auctions SET title=?2,internal_notes=?3,starts_at=?4,ends_at=?5,starting_cents=?6,increment_cents=?7,reserve_cents=?8,shipping_cents=?9,source_status=?10 WHERE id=?1",params![auction_id,title,notes,starts,ends,input.starting_cents,input.increment_cents,input.reserve_cents,input.shipping_cents,status]).map_err(crate::util::friendly)?!=1{return Err("Asta non trovata".into());}
 tx.execute("INSERT INTO studio_auction_corrections(auction_id,payment_status,winner_contact_status) VALUES(?1,?2,?3) ON CONFLICT(auction_id) DO UPDATE SET payment_status=excluded.payment_status,winner_contact_status=excluded.winner_contact_status",params![auction_id,payment,contact]).map_err(crate::util::friendly)?;
 tx.commit().map_err(crate::util::friendly)
}
#[tauri::command]
pub fn update_studio_auction(db:State<'_,Database>,auction_id:String,input:AuctionCorrection)->Result<(),String>{
 let mut c=db.conn.lock().map_err(crate::util::friendly)?;update_studio_auction_core(&mut c,auction_id,input)
}

#[derive(Debug,Deserialize)]
#[serde(tag="kind",rename_all="snake_case")]
pub enum AuctionEntryCorrection {
 Participant {name:Option<String>,email:Option<String>,phone:Option<String>,status:Option<String>},
 Bid {amount_cents:i64,accepted_at:Option<String>,status:Option<String>,invalid_reason:Option<String>},
}
fn update_entry_core(c:&Connection,auction_id:String,source_id:String,input:AuctionEntryCorrection)->Result<(),String>{
 let changed=match input {
  AuctionEntryCorrection::Participant{name,email,phone,status}=>c.execute("UPDATE studio_auction_participants SET name=?3,email=?4,phone=?5,status=?6 WHERE auction_id=?1 AND source_id=?2",params![auction_id,source_id,crate::commands::clean(name,240)?,crate::commands::clean(email,320)?,crate::commands::clean(phone,100)?,crate::commands::clean(status,120)?]),
  AuctionEntryCorrection::Bid{amount_cents,accepted_at,status,invalid_reason}=>{
   if !(0..=100_000_000_000).contains(&amount_cents){return Err("Importo non valido".into());}
   let accepted=crate::commands::clean(accepted_at,64)?;if accepted.as_deref().is_some_and(|v|!valid_datetime(v)){return Err("Data e ora non valide".into());}
   c.execute("UPDATE studio_auction_bids SET amount_cents=?3,accepted_at=?4,status=?5,invalid_reason=?6 WHERE auction_id=?1 AND source_id=?2",params![auction_id,source_id,amount_cents,accepted,crate::commands::clean(status,120)?,crate::commands::clean(invalid_reason,1000)?])
  }
 }.map_err(crate::util::friendly)?;
 if changed!=1{return Err("Voce asta non trovata".into());}Ok(())
}
#[tauri::command]
pub fn update_studio_auction_entry(db:State<'_,Database>,auction_id:String,source_id:String,input:AuctionEntryCorrection)->Result<(),String>{
 let c=db.conn.lock().map_err(crate::util::friendly)?;update_entry_core(&c,auction_id,source_id,input)
}

#[cfg(test)]
mod tests {
 use super::*;
 #[test] fn corrections_change_local_records_without_changing_source_evidence(){
  let dir=tempfile::tempdir().unwrap();let db=crate::db::open(dir.path().into()).unwrap();let mut c=db.conn.lock().unwrap();
  c.execute_batch("INSERT INTO studio_auctions(id,source,source_owner,source_id,title,source_status,starting_cents,increment_cents,shipping_cents,imported_at) VALUES('a','gestionale-opere','1','1','Titolo','chiusa',1000,100,0,'t');
   INSERT INTO studio_auction_participants(auction_id,source_id,name,details_json) VALUES('a','2','Nome originale','{\"nome\":\"originale\"}');
   INSERT INTO studio_auction_bids(auction_id,source_id,participant_id,amount_cents,details_json) VALUES('a','3','2',1200,'{\"importo\":12}');").unwrap();
  let make=|amount|AuctionCorrection {title:"Titolo corretto".into(),notes:None,starts_at:Some("2026-07-23T16:30:00+00:00".into()),ends_at:None,starting_cents:amount,increment_cents:200,reserve_cents:Some(3000),shipping_cents:500,source_status:"chiusa".into(),payment_status:Some("pagato".into()),winner_contact_status:None};
  assert!(update_studio_auction_core(&mut c,"a".into(),make(-1)).is_err());
  assert_eq!(c.query_row("SELECT title FROM studio_auctions",[],|r|r.get::<_,String>(0)).unwrap(),"Titolo");
  update_studio_auction_core(&mut c,"a".into(),make(1500)).unwrap();
  update_entry_core(&c,"a".into(),"2".into(),AuctionEntryCorrection::Participant{name:Some("Nome corretto".into()),email:None,phone:None,status:None}).unwrap();
  update_entry_core(&c,"a".into(),"3".into(),AuctionEntryCorrection::Bid{amount_cents:1300,accepted_at:None,status:None,invalid_reason:None}).unwrap();
  assert_eq!(c.query_row("SELECT starting_cents FROM studio_auctions",[],|r|r.get::<_,i64>(0)).unwrap(),1500);
  assert_eq!(c.query_row("SELECT name FROM studio_auction_participants",[],|r|r.get::<_,String>(0)).unwrap(),"Nome corretto");
  assert_eq!(c.query_row("SELECT details_json FROM studio_auction_bids",[],|r|r.get::<_,String>(0)).unwrap(),"{\"importo\":12}");
  assert_eq!(c.query_row("SELECT amount_cents FROM studio_auction_bids",[],|r|r.get::<_,i64>(0)).unwrap(),1300);
 }
}
