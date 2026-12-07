use rusqlite::{params, Connection};
use serde::Serialize;
use serde_json::Value;
use tauri::State;
use uuid::Uuid;

use crate::db::Database;

#[derive(Serialize)]
pub struct PhotoPreset { id: String, name: String, settings: Value }

fn ensure_table(conn: &Connection) -> Result<(), String> {
    conn.execute_batch("CREATE TABLE IF NOT EXISTS photo_presets (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL UNIQUE COLLATE NOCASE CHECK(length(name) BETWEEN 1 AND 80),
        settings_json TEXT NOT NULL CHECK(json_valid(settings_json))
    );").map_err(|error| error.to_string())
}

#[tauri::command]
pub fn photo_preset_list(db: State<'_, Database>) -> Result<Vec<PhotoPreset>, String> {
    let conn = db.conn.lock().map_err(|error| error.to_string())?;
    list_core(&conn)
}

fn list_core(conn: &Connection) -> Result<Vec<PhotoPreset>, String> {
    ensure_table(&conn)?;
    let mut statement = conn.prepare("SELECT id,name,settings_json FROM photo_presets ORDER BY name COLLATE NOCASE").map_err(|error| error.to_string())?;
    let rows = statement.query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?, row.get::<_, String>(2)?)))
        .map_err(|error| error.to_string())?;
    rows.map(|row| {
        let (id, name, json) = row.map_err(|error| error.to_string())?;
        let settings = serde_json::from_str(&json).map_err(|error| error.to_string())?;
        Ok(PhotoPreset { id, name, settings })
    }).collect()
}

#[tauri::command]
pub fn photo_preset_save(db: State<'_, Database>, name: String, settings: Value) -> Result<(), String> {
    let conn = db.conn.lock().map_err(|error| error.to_string())?;
    save_core(&conn, &name, &settings)
}

fn save_core(conn: &Connection, name: &str, settings: &Value) -> Result<(), String> {
    let name = name.trim();
    if name.is_empty() || name.chars().count() > 80 || !settings.is_object() {
        return Err("Inserisci un nome valido per il profilo".into());
    }
    let json = serde_json::to_string(&settings).map_err(|error| error.to_string())?;
    if json.len() > 64_000 { return Err("Profilo troppo grande".into()); }
    ensure_table(conn)?;
    let exists: bool = conn.query_row("SELECT EXISTS(SELECT 1 FROM photo_presets WHERE name=?1 COLLATE NOCASE)", params![name], |row| row.get(0)).map_err(|error| error.to_string())?;
    if exists { return Err("Esiste già un profilo con questo nome".into()); }
    conn.execute("INSERT INTO photo_presets(id,name,settings_json) VALUES(?1,?2,?3)", params![Uuid::new_v4().to_string(), name, json])
        .map_err(|error| error.to_string())?;
    Ok(())
}

#[tauri::command]
pub fn photo_preset_delete(db: State<'_, Database>, id: String) -> Result<(), String> {
    let conn = db.conn.lock().map_err(|error| error.to_string())?;
    delete_core(&conn, &id)
}

fn delete_core(conn: &Connection, id: &str) -> Result<(), String> {
    ensure_table(conn)?;
    conn.execute("DELETE FROM photo_presets WHERE id=?1", params![id]).map_err(|error| error.to_string())?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn presets_persist_and_duplicate_names_do_not_overwrite() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("presets.sqlite");
        let conn = Connection::open(&path).unwrap();
        save_core(&conn, "  Studio  ", &serde_json::json!({"effects":{"clarity":35}})).unwrap();
        assert!(save_core(&conn, "studio", &serde_json::json!({"effects":{}})).is_err());
        drop(conn);
        let conn = Connection::open(&path).unwrap();
        let saved = list_core(&conn).unwrap();
        assert_eq!(saved.len(), 1);
        assert_eq!(saved[0].name, "Studio");
        assert_eq!(saved[0].settings["effects"]["clarity"], 35);
        delete_core(&conn, &saved[0].id).unwrap();
        assert!(list_core(&conn).unwrap().is_empty());
    }
}
