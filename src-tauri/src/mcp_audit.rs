//! Idempotency and local history for MCP actions, written in the domain transaction.
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::Value;

pub(crate) fn previous(conn: &Connection, request_id: &str) -> Result<Option<Value>, String> {
    let result: Option<String> = conn.query_row("SELECT result_json FROM mcp_business_changes WHERE request_id=?1",
        [request_id], |r| r.get(0)).optional().map_err(|e| e.to_string())?;
    result.map(|s| serde_json::from_str(&s).map_err(|e| e.to_string())).transpose()
}

pub(crate) fn record(conn: &Connection, request_id: &str, category: &str, operation: &str,
    target_id: &str, before: Option<&Value>, after: &Value, result: &Value) -> Result<(), String> {
    conn.execute("INSERT INTO mcp_business_changes(request_id,category,operation,target_id,before_json,after_json,result_json,created_at)
        VALUES(?1,?2,?3,?4,?5,?6,?7,?8)",
        params![request_id,category,operation,target_id,before.map(Value::to_string),after.to_string(),
            result.to_string(),chrono::Utc::now().to_rfc3339()]).map_err(|e| e.to_string())?;
    Ok(())
}
