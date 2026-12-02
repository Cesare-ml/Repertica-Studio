//! Reconcile historical monetary sales with the native sales ledger, retaining
//! non-monetary transfers as first-class movements rather than inventing revenue.
use ring::digest::{digest, SHA1_FOR_LEGACY_USE_ONLY};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::Value;
use sha2::{Digest,Sha256};
use uuid::Uuid;

type AnyError=Box<dyn std::error::Error>;

// Matches the deterministic identifiers used in the original import, so an
// already-integrated sale or receipt is never duplicated.
fn source_id(kind:&str,id:&str)->Result<String,AnyError> {
    let namespace=Uuid::parse_str("f4d13cb0-a6ea-48dc-91c6-55f478bc15dd")?;
    let name=format!("gestionale:1:{kind}:{id}");
    let mut input=namespace.as_bytes().to_vec();input.extend_from_slice(name.as_bytes());
    let hash=digest(&SHA1_FOR_LEGACY_USE_ONLY,&input);
    let mut bytes=[0u8;16];bytes.copy_from_slice(&hash.as_ref()[..16]);
    bytes[6]=(bytes[6]&0x0f)|0x50;bytes[8]=(bytes[8]&0x3f)|0x80;
    Ok(Uuid::from_bytes(bytes).to_string())
}
fn required_id(v:&Value,key:&str)->Result<String,AnyError> {
    let n=v.get(key).and_then(Value::as_i64).filter(|n|*n>0).ok_or("Identificativo storico non valido")?;
    Ok(n.to_string())
}
pub(crate) fn money(v:Option<&Value>)->Result<i64,AnyError> {
    let s=match v {None|Some(Value::Null)=>return Ok(0),Some(Value::String(s))=>s.clone(),Some(Value::Number(n))=>n.to_string(),_=>return Err("Importo storico non valido".into())};
    let (whole,frac)=s.split_once('.').unwrap_or((&s,""));
    if whole.is_empty()||!whole.bytes().all(|b|b.is_ascii_digit())||frac.len()>2||!frac.bytes().all(|b|b.is_ascii_digit()) {return Err("Importo storico non rappresentabile in centesimi".into());}
    let base:i64=whole.parse()?;let minor:i64=match frac.len(){0=>0,1=>frac.parse::<i64>()?*10,_=>frac.parse()?};
    let value=base.checked_mul(100).and_then(|x|x.checked_add(minor)).ok_or("Importo storico troppo grande")?;
    if value>100_000_000_000{return Err("Importo storico troppo grande".into());} Ok(value)
}
fn day(v:Option<&Value>)->Result<String,AnyError> {
    let s=v.and_then(Value::as_str).and_then(|s|s.get(..10)).filter(|s|crate::commands::canonical_date(s)).ok_or("Data storica non valida")?;
    Ok(s.to_string())
}
fn text<'a>(v:&'a Value,key:&str)->Option<&'a str>{v.get(key).and_then(Value::as_str).filter(|s|!s.trim().is_empty())}

pub(crate) fn migrate(conn:&Connection)->Result<(),AnyError> {
    // SQLite requires FK enforcement to be disabled *before* replacing a parent
    // table. Check every link inside the transaction before committing and turn
    // enforcement straight back on in both success and failure paths.
    if conn.query_row("SELECT EXISTS(SELECT 1 FROM pragma_foreign_key_check)",[],|r|r.get::<_,bool>(0))? {return Err("Collegamenti SQLite non validi prima della migrazione".into());}
    let already:bool=conn.query_row("SELECT EXISTS(SELECT 1 FROM pragma_table_info('sales') WHERE name='current_sale')",[],|r|r.get(0))?;
    if already {
        let required:i64=conn.query_row("SELECT COUNT(*) FROM sqlite_schema WHERE type='table' AND name IN ('sale_import_details','artwork_transfers','sale_receipt_import_details')",[],|r|r.get(0))?;
        if required!=3{return Err("Schema movimenti incompleto".into());}
        let missing:bool=conn.query_row("SELECT EXISTS(SELECT 1 FROM imported_business_history h WHERE h.kind='sale' AND NOT EXISTS(SELECT 1 FROM sale_import_details d WHERE d.source=h.source AND d.source_owner=h.source_owner AND d.source_id=h.source_id) AND NOT EXISTS(SELECT 1 FROM artwork_transfers t WHERE t.source=h.source AND t.source_owner=h.source_owner AND t.source_id=h.source_id))",[],|r|r.get(0))?;
        if missing{return Err("Movimenti importati non riconciliati".into());}
        conn.execute_batch("PRAGMA user_version=27;")?;return Ok(());
    }
    conn.execute_batch("PRAGMA foreign_keys=OFF; PRAGMA legacy_alter_table=ON;")?;
    let result=(|| -> Result<(),AnyError> {
        let tx=conn.unchecked_transaction()?;
        let objects={let mut q=tx.prepare("SELECT sql FROM sqlite_schema WHERE tbl_name='sales' AND type IN ('index','trigger') AND sql IS NOT NULL ORDER BY type,name")?;
            let items=q.query_map([],|r|r.get::<_,String>(0))?.collect::<Result<Vec<_>,_>>()?;items};
        tx.execute_batch("CREATE TABLE sales_v27 (
          id TEXT PRIMARY KEY,artwork_id TEXT NOT NULL REFERENCES artworks(id) ON DELETE RESTRICT,
          collector_id TEXT REFERENCES collectors(id) ON DELETE RESTRICT,
          amount_cents INTEGER NOT NULL CHECK(amount_cents>0),currency TEXT NOT NULL DEFAULT 'EUR' CHECK(currency='EUR'),
          sold_at TEXT NOT NULL,notes TEXT,created_at TEXT NOT NULL,current_sale INTEGER NOT NULL DEFAULT 1 CHECK(current_sale IN (0,1))
        );
        INSERT INTO sales_v27(id,artwork_id,collector_id,amount_cents,currency,sold_at,notes,created_at)
          SELECT id,artwork_id,collector_id,amount_cents,currency,sold_at,notes,created_at FROM sales;
        DROP TABLE sales;
        ALTER TABLE sales_v27 RENAME TO sales;")?;
        for sql in objects {tx.execute_batch(&sql)?;}
        tx.execute_batch("CREATE UNIQUE INDEX idx_sales_current_artwork ON sales(artwork_id) WHERE current_sale=1;
          CREATE TABLE sale_import_details (
            sale_id TEXT PRIMARY KEY REFERENCES sales(id) ON DELETE CASCADE,
            source TEXT NOT NULL,source_owner TEXT NOT NULL,source_id TEXT NOT NULL,
            occurred_at TEXT NOT NULL,time_known INTEGER NOT NULL CHECK(time_known IN (0,1)),
            payment_method TEXT,channel TEXT,campaign TEXT,UNIQUE(source,source_owner,source_id)
          );
          CREATE TABLE artwork_transfers (
            id TEXT PRIMARY KEY,artwork_id TEXT NOT NULL REFERENCES artworks(id) ON DELETE RESTRICT,
            collector_id TEXT REFERENCES collectors(id) ON DELETE RESTRICT,
            kind TEXT NOT NULL CHECK(kind IN ('donation','exchange')),
            occurred_at TEXT NOT NULL,time_known INTEGER NOT NULL CHECK(time_known IN (0,1)),
            notes TEXT,channel TEXT,campaign TEXT,source TEXT NOT NULL,source_owner TEXT NOT NULL,source_id TEXT NOT NULL,
            UNIQUE(source,source_owner,source_id)
          );
          CREATE TABLE sale_receipt_import_details (
            receipt_id TEXT PRIMARY KEY REFERENCES sale_receipts(id) ON DELETE CASCADE,
            source_id TEXT NOT NULL,original_method TEXT
          );")?;
        let settings:(i64,i64,i64)=tx.query_row("SELECT personal_bp,activity_bp,savings_bp FROM studio_settings WHERE singleton=1",[],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?)))?;
        let rows={let mut q=tx.prepare("SELECT source,source_owner,source_id,artwork_id,collector_id,payload_json,payload_sha256,imported_at FROM imported_business_history WHERE kind='sale' ORDER BY source,source_owner,source_id")?;
          let x=q.query_map([],|r|Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?,r.get::<_,String>(2)?,r.get::<_,Option<String>>(3)?,r.get::<_,Option<String>>(4)?,r.get::<_,String>(5)?,r.get::<_,String>(6)?,r.get::<_,String>(7)?)))?.collect::<Result<Vec<_>,_>>()?;x};
        for (source,owner,sid,artwork,collector,raw,hash,imported_at) in rows {
          if source!="gestionale-opere"||owner!="1"||sid.is_empty()||!sid.bytes().all(|b|b.is_ascii_digit()) {return Err("Provenienza movimento non supportata".into());}
          if format!("{:x}",Sha256::digest(raw.as_bytes()))!=hash{return Err("Impronta movimento non valida".into());}
          let obj:Value=serde_json::from_str(&raw)?;let sale=obj.get("sale").filter(|v|v.is_object()).ok_or("Movimento incompleto")?;
          if obj.get("installments").and_then(Value::as_array).is_none_or(|items|!items.is_empty()) {
              return Err("Piano rate storico da integrare prima della migrazione".into());
          }
          if required_id(sale,"id")?!=sid{return Err("Identificativo movimento incoerente".into());}
          let art=artwork.ok_or("Opera del movimento non disponibile")?;
          let time=text(sale,"data_ora_vendita").ok_or("Data movimento mancante")?;
          let date=day(Some(&Value::String(time.to_string())))?;
          let known=sale.get("orario_vendita_conosciuto").and_then(Value::as_bool).ok_or("Indicazione orario mancante")?;
          let amount=money(sale.get("prezzo_vendita"))?;
          let kind=text(sale,"tipo_movimento").ok_or("Tipo movimento mancante")?;
          let id=source_id("sale",&sid)?;
          if kind=="VENDITA" {
            if amount<=0{return Err("Vendita storica priva di importo positivo".into());}
            let previous:Option<String>=tx.query_row("SELECT artwork_id FROM sales WHERE id=?1",[&id],|r|r.get(0)).optional()?;
            if previous.as_deref().is_some_and(|x|x!=art){return Err("Vendita già presente associata a un'altra opera".into());}
            if previous.is_none() {
              let taxes=money(sale.get("tasse"))?;let shipping=money(sale.get("costi_spedizione"))?;
              if taxes.checked_add(shipping).is_none_or(|v|v>amount){return Err("Costi della vendita superiori all'importo".into());}
              tx.execute("INSERT INTO sales(id,artwork_id,collector_id,amount_cents,currency,sold_at,notes,created_at,current_sale) VALUES(?1,?2,?3,?4,'EUR',?5,?6,?7,0)",params![id,art,collector,amount,date,text(sale,"note"),imported_at])?;
              tx.execute("INSERT INTO sale_finances(sale_id,tax_cents,shipping_cents,personal_bp,activity_bp,savings_bp) VALUES(?1,?2,?3,?4,?5,?6)",params![id,taxes,shipping,settings.0,settings.1,settings.2])?;
            }
            let receipts=obj.get("receipts").and_then(Value::as_array).ok_or("Incassi storici non validi")?;
            for receipt in receipts {
              let rid_source=required_id(receipt,"id")?;let rid=source_id("receipt",&rid_source)?;
              if previous.is_none() {
                let amount=money(receipt.get("importo"))?;
                if amount<=0{return Err("Incasso storico non valido".into());}
                let method=match text(receipt,"metodo_pagamento").unwrap_or("").to_lowercase().as_str(){"bonifico"=>"bank_transfer","contante"=>"cash","carta"=>"card",_=>"other"};
                tx.execute("INSERT INTO sale_receipts(id,sale_id,received_at,amount_cents,method,reference,notes,created_at) VALUES(?1,?2,?3,?4,?5,NULL,?6,?7)",params![rid,id,day(receipt.get("data_incasso"))?,amount,method,text(receipt,"note"),text(receipt,"created_at").unwrap_or(&imported_at)])?;
              }
              // Respect receipts deliberately removed after the first import: do
              // not resurrect them, but retain source detail for those present.
              if tx.query_row("SELECT EXISTS(SELECT 1 FROM sale_receipts WHERE id=?1 AND sale_id=?2)",params![rid,id],|r|r.get::<_,bool>(0))? {
                tx.execute("INSERT INTO sale_receipt_import_details(receipt_id,source_id,original_method) VALUES(?1,?2,?3)",params![rid,rid_source,text(receipt,"metodo_pagamento")])?;
              }
            }
            tx.execute("INSERT INTO sale_import_details(sale_id,source,source_owner,source_id,occurred_at,time_known,payment_method,channel,campaign) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9)",params![id,source,owner,sid,time,known,text(sale,"metodo_pagamento"),text(sale,"canale_vendita"),text(sale,"campagna")])?;
          } else {
            let typ=match kind {"DONAZIONE"=>"donation","SCAMBIO"=>"exchange",_=>return Err("Tipo movimento non supportato".into())};
            if amount!=0{return Err("Movimento non monetario con valore da riconciliare".into());}
            tx.execute("INSERT INTO artwork_transfers(id,artwork_id,collector_id,kind,occurred_at,time_known,notes,channel,campaign,source,source_owner,source_id) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12)",params![id,art,collector,typ,time,known,text(sale,"note"),text(sale,"canale_vendita"),text(sale,"campagna"),source,owner,sid])?;
          }
        }
        if tx.query_row("SELECT EXISTS(SELECT 1 FROM pragma_foreign_key_check)",[],|r|r.get::<_,bool>(0))? {return Err("Collegamenti SQLite non validi dopo la migrazione".into());}
        tx.execute_batch("PRAGMA user_version=27;")?;tx.commit()?;Ok(())
    })();
    conn.execute_batch("PRAGMA legacy_alter_table=OFF; PRAGMA foreign_keys=ON;")?;
    result
}

#[cfg(test)] mod tests {
    use super::*;
    #[test] fn source_identifiers_match_original_importer() {
        assert_eq!(source_id("sale","1").unwrap(),"9d66e1c2-9c47-5fce-9d4d-8823e866128a");
    }
    #[test] fn monetary_conversion_is_exact_and_rejects_fractional_cents(){
        assert_eq!(money(Some(&serde_json::json!("12.30"))).unwrap(),1230);
        assert_eq!(money(Some(&serde_json::json!(0.0))).unwrap(),0);
        assert!(money(Some(&serde_json::json!("1.001"))).is_err());
    }
}
