//! Private, read-only copies of historic auctions; they are never treated as live auctions.
use crate::db::Database;
use serde::Serialize;
use serde_json::Value;
use tauri::State;

#[derive(Serialize)]
pub struct HistoricalAuction {
    artwork_id: Option<String>,
    artwork_title: Option<String>,
    artwork_code: Option<String>,
    imported_at: String,
    data: Value,
}

fn load(db: &Database) -> Result<Vec<HistoricalAuction>,String> {
    let conn=db.conn.lock().map_err(crate::util::friendly)?;
    let mut statement=conn.prepare("SELECT h.artwork_id,a.title,a.code,h.imported_at,h.payload_json FROM imported_auction_history h LEFT JOIN artworks a ON a.id=h.artwork_id ORDER BY h.imported_at DESC,h.source_id").map_err(crate::util::friendly)?;
    let mut rows=statement.query([]).map_err(crate::util::friendly)?;
    let mut result=Vec::new();
    while let Some(row)=rows.next().map_err(crate::util::friendly)? {
        let raw:String=row.get(4).map_err(crate::util::friendly)?;
        let data=serde_json::from_str(&raw).map_err(|_| "Lo storico aste importato non è leggibile".to_string())?;
        result.push(HistoricalAuction { artwork_id:row.get(0).map_err(crate::util::friendly)?, artwork_title:row.get(1).map_err(crate::util::friendly)?,
            artwork_code:row.get(2).map_err(crate::util::friendly)?, imported_at:row.get(3).map_err(crate::util::friendly)?, data });
    }
    Ok(result)
}

#[tauri::command]
pub fn imported_auction_history(db: State<'_, Database>) -> Result<Vec<HistoricalAuction>,String> { load(&db) }

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn loads_imported_history_and_keeps_it_if_artwork_is_deleted() {
        let temp=tempfile::tempdir().unwrap(); let db=crate::db::open(temp.path().into()).unwrap();
        { let c=db.conn.lock().unwrap();
          c.execute("INSERT INTO artworks(id,code,title,created_at,updated_at) VALUES('a','A','Opera','t','t')",[]).unwrap();
          c.execute("INSERT INTO imported_auction_history VALUES('gestionale-opere','1','3','a','{\"auction\":{\"id\":3}}','hash','t')",[]).unwrap(); }
        assert_eq!(load(&db).unwrap()[0].artwork_title.as_deref(),Some("Opera"));
        db.conn.lock().unwrap().execute("DELETE FROM artworks WHERE id='a'",[]).unwrap();
        let rows=load(&db).unwrap(); assert_eq!(rows.len(),1); assert_eq!(rows[0].artwork_id,None);
    }
}
