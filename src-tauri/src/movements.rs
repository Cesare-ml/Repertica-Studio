//! Non-monetary artwork transfers share the business register with sales but
//! must never be counted as cash, turnover, or outstanding receipts.
use crate::db::Database;
use serde::{Serialize,Deserialize};
use rusqlite::{params,OptionalExtension};
use tauri::State;

#[derive(Serialize)]
pub struct ArtworkTransfer {
    id:String,artwork_id:String,artwork_title:String,collector_id:Option<String>,collector_name:Option<String>,
    kind:String,occurred_at:String,time_known:bool,notes:Option<String>,channel:Option<String>,campaign:Option<String>,
}

#[tauri::command]
pub fn list_artwork_transfers(db:State<'_,Database>)->Result<Vec<ArtworkTransfer>,String> {
    let c=db.conn.lock().map_err(crate::util::friendly)?;
    let mut q=c.prepare("SELECT t.id,t.artwork_id,a.title,t.collector_id,c.name,t.kind,t.occurred_at,t.time_known,t.notes,t.channel,t.campaign
      FROM artwork_transfers t JOIN artworks a ON a.id=t.artwork_id LEFT JOIN collectors c ON c.id=t.collector_id ORDER BY t.occurred_at DESC,t.id")
      .map_err(crate::util::friendly)?;
    let rows=q.query_map([],|r|Ok(ArtworkTransfer{id:r.get(0)?,artwork_id:r.get(1)?,artwork_title:r.get(2)?,collector_id:r.get(3)?,
      collector_name:r.get(4)?,kind:r.get(5)?,occurred_at:r.get(6)?,time_known:r.get(7)?,notes:r.get(8)?,channel:r.get(9)?,campaign:r.get(10)?}))
      .map_err(crate::util::friendly)?.collect::<Result<Vec<_>,_>>().map_err(crate::util::friendly)?;
    Ok(rows)
}

#[derive(Deserialize)]
pub struct MovementEdit {
    id:String, kind:String, date:String, time:Option<String>, collector_id:Option<String>,
    notes:Option<String>, channel:Option<String>, campaign:Option<String>,payment_method:Option<String>,
    amount_cents:Option<i64>,tax_cents:Option<i64>,shipping_cents:Option<i64>,
}

fn save_core(db:&Database,mut input:MovementEdit)->Result<(),String>{
    if !crate::commands::canonical_date(&input.date){return Err("Data non valida".into());}
    let time=input.time.as_deref().filter(|s|!s.is_empty());
    if time.is_some_and(|v|chrono::NaiveTime::parse_from_str(v,"%H:%M:%S").or_else(|_|chrono::NaiveTime::parse_from_str(v,"%H:%M")).is_err()){return Err("Orario non valido".into());}
    let normalized=time.map(|v|if v.len()==5 {format!("{v}:00")}else{v.to_string()}).unwrap_or_else(||"00:00:00".to_string());
    let occurred=format!("{}T{}",input.date,normalized);
    input.collector_id=input.collector_id.filter(|s|!s.is_empty());
    let notes=crate::commands::clean(input.notes,15000)?;
    let channel=crate::commands::clean(input.channel,240)?;
    let campaign=crate::commands::clean(input.campaign,240)?;
    let method=crate::commands::clean(input.payment_method,240)?;
    let mut c=db.conn.lock().map_err(crate::util::friendly)?;let tx=c.transaction().map_err(crate::util::friendly)?;
    if let Some(id)=input.collector_id.as_deref() {
        if !tx.query_row("SELECT EXISTS(SELECT 1 FROM collectors WHERE id=?1)",[id],|r|r.get::<_,bool>(0)).map_err(crate::util::friendly)? {return Err("Collezionista non trovato".into());}
    }
    if input.kind=="sale" {
        let amount=input.amount_cents.ok_or("Importo mancante")?;let tax=input.tax_cents.ok_or("Tasse mancanti")?;let shipping=input.shipping_cents.ok_or("Spedizione mancante")?;
        if !(1..=100_000_000_000).contains(&amount)||tax<0||shipping<0||tax.checked_add(shipping).is_none_or(|v|v>amount){return Err("Importi non validi".into());}
        let old:Option<i64>=tx.query_row("SELECT amount_cents FROM sales WHERE id=?1",[&input.id],|r|r.get(0)).optional().map_err(crate::util::friendly)?;
        let old=old.ok_or("Vendita non trovata")?;
        if old!=amount && tx.query_row("SELECT EXISTS(SELECT 1 FROM sale_installments WHERE sale_id=?1)",[&input.id],|r|r.get::<_,bool>(0)).map_err(crate::util::friendly)? {
            return Err("Rimuovi prima il piano rateale per modificare l'importo".into());
        }
        let received:i64=tx.query_row("SELECT COALESCE(SUM(amount_cents),0) FROM sale_receipts WHERE sale_id=?1",[&input.id],|r|r.get(0)).map_err(crate::util::friendly)?;
        if received>amount{return Err("L'importo non può essere inferiore agli incassi registrati".into());}
        if tx.execute("UPDATE sales SET collector_id=?2,amount_cents=?3,sold_at=?4,notes=?5 WHERE id=?1",params![input.id,input.collector_id,amount,input.date,notes]).map_err(crate::util::friendly)?!=1{return Err("Vendita non salvata".into());}
        if tx.execute("UPDATE sale_finances SET tax_cents=?2,shipping_cents=?3 WHERE sale_id=?1",params![input.id,tax,shipping]).map_err(crate::util::friendly)?!=1{return Err("Dettagli economici mancanti".into());}
        if tx.execute("INSERT INTO sale_import_details(sale_id,source,source_owner,source_id,occurred_at,time_known,payment_method,channel,campaign)
           VALUES(?1,'studio','local',?1,?2,?3,?4,?5,?6)
           ON CONFLICT(sale_id) DO UPDATE SET occurred_at=excluded.occurred_at,time_known=excluded.time_known,payment_method=excluded.payment_method,channel=excluded.channel,campaign=excluded.campaign",
           params![input.id,occurred,time.is_some(),method,channel,campaign]).map_err(crate::util::friendly)?!=1{return Err("Dettagli movimento mancanti".into());}
        let saved=tx.query_row("SELECT s.collector_id,s.amount_cents,s.sold_at,s.notes,f.tax_cents,f.shipping_cents,d.occurred_at,d.time_known,d.payment_method,d.channel,d.campaign FROM sales s JOIN sale_finances f ON f.sale_id=s.id JOIN sale_import_details d ON d.sale_id=s.id WHERE s.id=?1",[&input.id],|r|
          Ok((r.get::<_,Option<String>>(0)?,r.get::<_,i64>(1)?,r.get::<_,String>(2)?,r.get::<_,Option<String>>(3)?,r.get::<_,i64>(4)?,r.get::<_,i64>(5)?,r.get::<_,String>(6)?,r.get::<_,bool>(7)?,r.get::<_,Option<String>>(8)?,r.get::<_,Option<String>>(9)?,r.get::<_,Option<String>>(10)?))).map_err(crate::util::friendly)?;
        if saved!=(input.collector_id,amount,input.date,notes,tax,shipping,occurred,time.is_some(),method,channel,campaign){return Err("Impossibile verificare i dati del movimento".into());}
    } else if matches!(input.kind.as_str(),"donation"|"exchange") {
        if tx.execute("UPDATE artwork_transfers SET collector_id=?2,occurred_at=?3,time_known=?4,notes=?5,channel=?6,campaign=?7 WHERE id=?1 AND kind=?8",params![input.id,input.collector_id,occurred,time.is_some(),notes,channel,campaign,input.kind]).map_err(crate::util::friendly)?!=1{return Err("Movimento non trovato".into());}
        let saved=tx.query_row("SELECT collector_id,occurred_at,time_known,notes,channel,campaign FROM artwork_transfers WHERE id=?1",[&input.id],|r|Ok((r.get::<_,Option<String>>(0)?,r.get::<_,String>(1)?,r.get::<_,bool>(2)?,r.get::<_,Option<String>>(3)?,r.get::<_,Option<String>>(4)?,r.get::<_,Option<String>>(5)?))).map_err(crate::util::friendly)?;
        if saved!=(input.collector_id,occurred,time.is_some(),notes,channel,campaign){return Err("Impossibile verificare i dati del movimento".into());}
    } else {return Err("Tipo movimento non valido".into());}
    tx.commit().map_err(crate::util::friendly)
}
#[tauri::command]
pub fn save_imported_movement(db:State<'_,Database>,input:MovementEdit)->Result<(),String>{save_core(&db,input)}

#[cfg(test)] mod tests {
    use super::*;
    fn edit()->MovementEdit {MovementEdit{id:"s".into(),kind:"sale".into(),date:"2026-11-28".into(),time:Some("10:20:30".into()),collector_id:None,
      notes:Some("Aggiornata".into()),channel:Some("Sito".into()),campaign:None,payment_method:Some("PayPal".into()),
      amount_cents:Some(12000),tax_cents:Some(1000),shipping_cents:Some(200)}}
    #[test] fn editing_preserves_receipts_and_validates_financial_invariants() {
        let d=tempfile::tempdir().unwrap();let db=crate::db::open(d.path().into()).unwrap();
        {let c=db.conn.lock().unwrap();c.execute_batch("INSERT INTO artworks(id,code,title,created_at,updated_at) VALUES('a','A','Opera','t','t');
          INSERT INTO sales(id,artwork_id,amount_cents,sold_at,created_at,current_sale) VALUES('s','a',10000,'2026-11-01','t',0);
          INSERT INTO sale_finances(sale_id,tax_cents,shipping_cents,personal_bp,activity_bp,savings_bp) VALUES('s',0,0,3334,3333,3333);
          INSERT INTO sale_import_details(sale_id,source,source_owner,source_id,occurred_at,time_known) VALUES('s','gestionale-opere','1','1','2026-11-01T00:00:00',0);
          INSERT INTO sale_receipts(id,sale_id,received_at,amount_cents,method,created_at) VALUES('r','s','2026-11-01',9000,'other','t');").unwrap();}
        let mut invalid=edit();invalid.amount_cents=Some(8000);assert!(save_core(&db,invalid).is_err());
        {let c=db.conn.lock().unwrap();c.execute_batch("CREATE TRIGGER change_amount AFTER UPDATE OF amount_cents ON sales BEGIN UPDATE sales SET amount_cents=10000 WHERE id=NEW.id; END;").unwrap();}
        assert!(save_core(&db,edit()).is_err());
        {let c=db.conn.lock().unwrap();assert_eq!(c.query_row("SELECT amount_cents FROM sales WHERE id='s'",[],|r|r.get::<_,i64>(0)).unwrap(),10000);c.execute_batch("DROP TRIGGER change_amount").unwrap();}
        save_core(&db,edit()).unwrap();
        let c=db.conn.lock().unwrap();let row:(i64,String,i64,i64)=c.query_row("SELECT s.amount_cents,s.sold_at,f.tax_cents,f.shipping_cents FROM sales s JOIN sale_finances f ON f.sale_id=s.id WHERE s.id='s'",[],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?))).unwrap();
        assert_eq!(row,(12000,"2026-11-28".into(),1000,200));
        assert_eq!(c.query_row("SELECT occurred_at FROM sale_import_details WHERE sale_id='s'",[],|r|r.get::<_,String>(0)).unwrap(),"2026-11-28T10:20:30");
        assert_eq!(c.query_row("SELECT amount_cents FROM sale_receipts WHERE id='r'",[],|r|r.get::<_,i64>(0)).unwrap(),9000);
    }
    #[test] fn editing_a_donation_never_creates_a_sale_or_cash() {
        let d=tempfile::tempdir().unwrap();let db=crate::db::open(d.path().into()).unwrap();
        {let c=db.conn.lock().unwrap();c.execute_batch("INSERT INTO artworks(id,code,title,created_at,updated_at) VALUES('a','A','Opera','t','t');
          INSERT INTO artwork_transfers(id,artwork_id,kind,occurred_at,time_known,source,source_owner,source_id) VALUES('gift','a','donation','2026-11-01T00:00:00',0,'gestionale-opere','1','1');").unwrap();}
        let mut item=edit();item.id="gift".into();item.kind="donation".into();item.amount_cents=None;item.tax_cents=None;item.shipping_cents=None;
        save_core(&db,item).unwrap();let c=db.conn.lock().unwrap();
        assert_eq!(c.query_row("SELECT COUNT(*) FROM sales",[],|r|r.get::<_,i64>(0)).unwrap(),0);
        assert_eq!(c.query_row("SELECT COUNT(*) FROM sale_receipts",[],|r|r.get::<_,i64>(0)).unwrap(),0);
        assert_eq!(c.query_row("SELECT channel FROM artwork_transfers WHERE id='gift'",[],|r|r.get::<_,String>(0)).unwrap(),"Sito");
    }
}
