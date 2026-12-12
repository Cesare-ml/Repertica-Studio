//! Local request queue between the read-only MCP process and the running desktop app.
//! The assistant can enqueue only specifically allowed requests. The app alone applies
//! them through its normal validation, with each request id recorded in the archive.
use crate::{collectors, commands, db::Database};
use chrono::{DateTime, Utc};
use rusqlite::{params, Connection, OpenFlags, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};
use std::{fs, path::Path, time::{Duration, Instant}};
use tauri::{Emitter, Manager, State};
use uuid::Uuid;

const CONTROL_FILE: &str = "mcp-control.sqlite";
const REQUEST_TTL_MINUTES: i64 = 30;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct McpPermissions {
    pub mode: String,
    pub allow_artworks: bool,
    pub allow_collectors: bool,
    pub allow_contacts: bool,
    pub allow_sales: bool,
    pub allow_certificates: bool,
    pub allow_photos: bool,
    #[serde(default)] pub allow_mail_read: bool,
    #[serde(default)] pub allow_mail_send: bool,
    #[serde(default)] pub allow_analysis_save: bool,
}
impl Default for McpPermissions {
    fn default() -> Self {
        Self { mode: "read_only".into(), allow_artworks: false, allow_collectors: false,
            allow_contacts: false, allow_sales: false, allow_certificates: false, allow_photos: false,
            allow_mail_read: false, allow_mail_send: false, allow_analysis_save: false }
    }
}

pub(crate) fn control(directory: &Path, write: bool, create: bool) -> Result<Option<Connection>, String> {
    let path = directory.join(CONTROL_FILE);
    match fs::symlink_metadata(&path) {
        Ok(metadata) if !metadata.file_type().is_file() || metadata.file_type().is_symlink() =>
            return Err("Il file dei permessi MCP non è un file locale regolare".into()),
        Ok(_) => {},
        Err(e) if e.kind() == std::io::ErrorKind::NotFound && !create => return Ok(None),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {},
        Err(e) => return Err(e.to_string()),
    }
    let flags = if create { OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_CREATE }
        else if write { OpenFlags::SQLITE_OPEN_READ_WRITE } else { OpenFlags::SQLITE_OPEN_READ_ONLY };
    let conn = Connection::open_with_flags(path, flags).map_err(|e| e.to_string())?;
    conn.busy_timeout(Duration::from_secs(5)).map_err(|e| e.to_string())?;
    if create {
        conn.execute_batch("BEGIN IMMEDIATE;
            CREATE TABLE IF NOT EXISTS permissions (
                singleton INTEGER PRIMARY KEY CHECK(singleton=1),
                mode TEXT NOT NULL CHECK(mode IN ('read_only','review','direct')),
                allow_artworks INTEGER NOT NULL CHECK(allow_artworks IN (0,1)),
                allow_collectors INTEGER NOT NULL CHECK(allow_collectors IN (0,1)),
                allow_contacts INTEGER NOT NULL CHECK(allow_contacts IN (0,1)),
                allow_sales INTEGER NOT NULL CHECK(allow_sales IN (0,1)),
                allow_certificates INTEGER NOT NULL CHECK(allow_certificates IN (0,1)),
                allow_photos INTEGER NOT NULL CHECK(allow_photos IN (0,1))
            );
            INSERT OR IGNORE INTO permissions VALUES(1,'read_only',0,0,0,0,0,0);
            CREATE TABLE IF NOT EXISTS requests (
                id TEXT PRIMARY KEY, request_key TEXT NOT NULL UNIQUE,
                operation TEXT NOT NULL CHECK(operation IN ('create','update','collector_create','collector_update','sale','receipt','certificate')),
                target_id TEXT, expected_revision TEXT,
                changes_json TEXT NOT NULL CHECK(json_valid(changes_json)),
                submitted_mode TEXT NOT NULL CHECK(submitted_mode IN ('review','direct')),
                status TEXT NOT NULL CHECK(status IN ('pending','applied','rejected','failed')),
                result_json TEXT CHECK(result_json IS NULL OR json_valid(result_json)),
                error TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS mail_permissions (
                singleton INTEGER PRIMARY KEY CHECK(singleton=1),
                allow_read INTEGER NOT NULL CHECK(allow_read IN (0,1)),
                allow_send INTEGER NOT NULL CHECK(allow_send IN (0,1))
            );
            INSERT OR IGNORE INTO mail_permissions VALUES(1,0,0);
            CREATE TABLE IF NOT EXISTS analysis_permissions (
                singleton INTEGER PRIMARY KEY CHECK(singleton=1),
                allow_save INTEGER NOT NULL CHECK(allow_save IN (0,1))
            );
            INSERT OR IGNORE INTO analysis_permissions VALUES(1,0);
            CREATE TABLE IF NOT EXISTS analysis_requests (
                id TEXT PRIMARY KEY, artwork_id TEXT NOT NULL, artwork_revision TEXT NOT NULL,
                input_hash TEXT NOT NULL, payload_json TEXT NOT NULL CHECK(json_valid(payload_json)),
                submitted_mode TEXT NOT NULL CHECK(submitted_mode IN ('review','direct')),
                status TEXT NOT NULL CHECK(status IN ('pending','applied','rejected','failed')),
                result_json TEXT CHECK(result_json IS NULL OR json_valid(result_json)),
                error TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS mail_requests (
                id TEXT PRIMARY KEY, request_key TEXT NOT NULL UNIQUE,
                account_id TEXT NOT NULL, account_revision TEXT NOT NULL,
                payload_hash TEXT NOT NULL, payload_json TEXT NOT NULL CHECK(json_valid(payload_json)),
                status TEXT NOT NULL CHECK(status IN ('pending','sending','applied','rejected','failed')),
                result_json TEXT CHECK(result_json IS NULL OR json_valid(result_json)),
                error TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
            );
            COMMIT;").map_err(|e| e.to_string())?;
    }
    Ok(Some(conn))
}

pub(crate) fn read_permissions(conn: &Connection) -> Result<McpPermissions, String> {
    let mut p = conn.query_row("SELECT mode,allow_artworks,allow_collectors,allow_contacts,allow_sales,allow_certificates,allow_photos FROM permissions WHERE singleton=1", [],
        |r| Ok(McpPermissions { mode: r.get(0)?, allow_artworks: r.get(1)?, allow_collectors: r.get(2)?,
            allow_contacts: r.get(3)?, allow_sales: r.get(4)?, allow_certificates: r.get(5)?, allow_photos: r.get(6)?,
            allow_mail_read: false, allow_mail_send: false, allow_analysis_save: false }))
        .map_err(|e| format!("Impossibile leggere i permessi MCP: {e}"))?;
    if crate::mcp_mail::table_exists(conn,"mail_permissions")? {
        (p.allow_mail_read,p.allow_mail_send)=conn.query_row("SELECT allow_read,allow_send FROM mail_permissions WHERE singleton=1",[],|r|Ok((r.get(0)?,r.get(1)?)))
            .map_err(|e|format!("Impossibile leggere i permessi della posta: {e}"))?;
    }
    if crate::mcp_mail::table_exists(conn,"analysis_permissions")? {
        p.allow_analysis_save=conn.query_row("SELECT allow_save FROM analysis_permissions WHERE singleton=1",[],|r|r.get(0))
            .map_err(|e|format!("Impossibile leggere i permessi delle analisi: {e}"))?;
    }
    if !["read_only", "review", "direct"].contains(&p.mode.as_str()) {
        return Err("Modalità MCP non valida".into());
    }
    Ok(p)
}

pub(crate) fn permissions(directory: &Path) -> Result<McpPermissions, String> {
    match control(directory, false, false)? {
        Some(conn) => read_permissions(&conn),
        None => Ok(McpPermissions::default()),
    }
}

pub(crate) fn save_permissions(directory: &Path, input: &McpPermissions) -> Result<McpPermissions, String> {
    if !["read_only", "review", "direct"].contains(&input.mode.as_str()) {
        return Err("Modalità MCP non valida".into());
    }
    let mut conn = control(directory, true, true)?.ok_or("Permessi MCP non disponibili")?;
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate).map_err(|e| e.to_string())?;
    tx.execute("UPDATE permissions SET mode=?1,allow_artworks=?2,allow_collectors=?3,allow_contacts=?4,
        allow_sales=?5,allow_certificates=?6,allow_photos=?7 WHERE singleton=1",
        params![input.mode, input.allow_artworks, input.allow_collectors, input.allow_contacts,
            input.allow_sales, input.allow_certificates, input.allow_photos]).map_err(|e| e.to_string())?;
    tx.execute("UPDATE mail_permissions SET allow_read=?1,allow_send=?2 WHERE singleton=1",
        params![input.allow_mail_read,input.allow_mail_send]).map_err(|e|e.to_string())?;
    tx.execute("UPDATE analysis_permissions SET allow_save=?1 WHERE singleton=1",[input.allow_analysis_save]).map_err(|e|e.to_string())?;
    tx.execute("UPDATE analysis_requests SET status='rejected',payload_json='{}',error='Autorizzazione alle analisi revocata',updated_at=?1
        WHERE status='pending' AND (?2='read_only' OR ?3=0 OR ?4=0 OR (submitted_mode='direct' AND ?2!='direct'))",
        params![Utc::now().to_rfc3339(),input.mode,input.allow_analysis_save,input.allow_photos]).map_err(|e|e.to_string())?;
    if input.mode == "read_only" || !input.allow_mail_send {
        tx.execute("UPDATE mail_requests SET status='rejected',payload_json='{}',error='Autorizzazione all’invio revocata',updated_at=?1 WHERE status='pending'",
            [Utc::now().to_rfc3339()]).map_err(|e|e.to_string())?;
    }
    // Revoked direct requests must never wake up and execute after a later re-enable.
    tx.execute("UPDATE requests SET status='rejected',error='Autorizzazione alla scrittura diretta revocata',updated_at=?1
        WHERE status='pending' AND submitted_mode='direct' AND
          (?2!='direct' OR (operation IN ('create','update') AND ?3=0)
           OR (operation IN ('collector_create','collector_update') AND (?4=0 OR
              (?5=0 AND (json_type(changes_json,'$.email') IS NOT NULL OR json_type(changes_json,'$.phone') IS NOT NULL OR json_type(changes_json,'$.address') IS NOT NULL)))))",
        params![Utc::now().to_rfc3339(),input.mode,input.allow_artworks,input.allow_collectors,input.allow_contacts])
        .map_err(|e| e.to_string())?;
    tx.commit().map_err(|e| e.to_string())?;
    Ok(input.clone())
}

#[derive(Debug, Clone, Serialize)]
pub struct McpRequest {
    pub id: String,
    pub operation: String,
    pub target_id: Option<String>,
    pub expected_revision: Option<String>,
    pub changes: Value,
    pub submitted_mode: String,
    pub status: String,
    pub result: Option<Value>,
    pub error: Option<String>,
    pub created_at: String,
    pub updated_at: String,
    /// Current values for the changed fields, shown only in the desktop app.
    pub before: Option<Value>,
    pub conflict: bool,
    pub target_label: Option<String>,
    pub related_label: Option<String>,
    pub outstanding_cents: Option<i64>,
    pub preview_hash: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct McpHistory {
    pub request_id: String,
    pub category: String,
    pub operation: String,
    pub target_id: String,
    pub before: Option<Value>,
    pub after: Value,
    pub result: Value,
    pub created_at: String,
}

fn history(db: &Database) -> Result<Vec<McpHistory>, String> {
    let conn = db.conn.lock().map_err(|e| e.to_string())?;
    let mut statement = conn.prepare("SELECT request_id,'artwork' AS category,operation,artwork_id AS target_id,before_json,after_json,result_json,created_at
        FROM mcp_artwork_changes UNION ALL
        SELECT request_id,category,operation,target_id,before_json,after_json,result_json,created_at FROM mcp_business_changes
        ORDER BY created_at DESC,request_id DESC LIMIT 50").map_err(|e| e.to_string())?;
    let rows = statement.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?,r.get::<_, String>(3)?,
        r.get::<_, Option<String>>(4)?, r.get::<_, String>(5)?, r.get::<_, String>(6)?, r.get::<_, String>(7)?)))
        .map_err(|e| e.to_string())?.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())?;
    rows.into_iter().map(|(request_id,category,operation,target_id,before,after,result,created_at)| Ok(McpHistory {
        request_id, category, operation, target_id,
        before: before.map(|v| serde_json::from_str(&v).map_err(|e| e.to_string())).transpose()?,
        after: serde_json::from_str(&after).map_err(|e| e.to_string())?,
        result: serde_json::from_str(&result).map_err(|e| e.to_string())?, created_at,
    })).collect()
}

fn row(r: &rusqlite::Row<'_>) -> rusqlite::Result<McpRequest> {
    let changes: String = r.get(4)?;
    let result: Option<String> = r.get(7)?;
    let parse = |text: String, col| serde_json::from_str(&text).map_err(|e|
        rusqlite::Error::FromSqlConversionFailure(col, rusqlite::types::Type::Text, Box::new(e)));
    let mut request = McpRequest { id: r.get(0)?, operation: r.get(1)?, target_id: r.get(2)?,
        expected_revision: r.get(3)?, changes: parse(changes, 4)?, submitted_mode: r.get(5)?,
        status: r.get(6)?, result: result.map(|v| parse(v, 7)).transpose()?, error: r.get(8)?,
        created_at: r.get(9)?, updated_at: r.get(10)?, before: None, conflict: false, target_label: None,
        related_label: None, outstanding_cents: None, preview_hash: String::new() };
    let approved_payload=json!({"id":request.id,"operation":request.operation,"target_id":request.target_id,
        "expected_revision":request.expected_revision,"changes":request.changes,
        "submitted_mode":request.submitted_mode,"created_at":request.created_at});
    request.preview_hash=format!("{:x}",Sha256::digest(approved_payload.to_string().as_bytes()));
    Ok(request)
}
const REQUEST_FIELDS: &str = "id,operation,target_id,expected_revision,changes_json,submitted_mode,status,result_json,error,created_at,updated_at";

fn allowed(p: &McpPermissions, operation: &str, changes: &Map<String, Value>) -> bool {
    if p.mode == "read_only" { return false; }
    match operation {
        "create" | "update" => p.allow_artworks,
        "collector_create" | "collector_update" => p.allow_collectors &&
            (p.allow_contacts || !["email", "phone", "address"].iter().any(|key| changes.contains_key(*key))),
        "sale" | "receipt" => p.allow_sales,
        "certificate" => p.allow_certificates,
        _ => false,
    }
}

fn validate_business_fields(operation: &str, target: Option<&str>, changes: &Map<String, Value>) -> Result<(), String> {
    if Value::Object(changes.clone()).to_string().len() > 64_000 { return Err("La richiesta supera la dimensione consentita".into()); }
    let allowed_fields: &[&str] = match operation {
        "sale" => &["collector_id","collector_revision","amount_cents","sold_at","tax_cents","shipping_cents","payment_method","channel","campaign"],
        "receipt" => &["received_at","amount_cents","method","reference"],
        "certificate" => &["artist_name","collector_name","notes","language","place","materials","artwork_type","signature_position"],
        _ => return Err("Operazione non valida".into()),
    };
    if changes.keys().any(|key| !allowed_fields.contains(&key.as_str())) { return Err("La richiesta contiene campi non consentiti".into()); }
    let mut fields = changes.clone();
    if operation == "sale" && !fields.remove("collector_revision").and_then(|v|v.as_str().map(str::to_string))
        .is_some_and(|s|!s.trim().is_empty()) { return Err("Indica la revisione del collezionista".into()); }
    fields.insert(if operation == "receipt" { "sale_id" } else { "artwork_id" }.into(), json!(target.ok_or("Identificativo mancante")?));
    let value = Value::Object(fields);
    match operation {
        "sale" => { serde_json::from_value::<crate::models::SaleInput>(value).map_err(|e| format!("Dati vendita non validi: {e}"))?; },
        "receipt" => { serde_json::from_value::<crate::receipts::SaleReceiptInput>(value).map_err(|e| format!("Dati incasso non validi: {e}"))?; },
        "certificate" => { serde_json::from_value::<crate::models::CertificateInput>(value).map_err(|e| format!("Dati certificato non validi: {e}"))?; },
        _ => unreachable!(),
    }
    Ok(())
}

/// Enqueue a request in the separate control database; never write the archive.
pub(crate) fn enqueue(directory: &Path, archive: &Connection, operation: &str, args: &Value) -> Result<Value, String> {
    let object = args.as_object().ok_or("Argomenti non validi")?;
    let target_key = match operation {
        "create" | "collector_create" => None,
        "update" | "sale" | "certificate" => Some("artwork_id"),
        "collector_update" => Some("collector_id"),
        "receipt" => Some("sale_id"),
        _ => return Err("Operazione non valida".into()),
    };
    if object.keys().any(|key| !["request_key", "expected_revision", "changes"].contains(&key.as_str())
        && Some(key.as_str()) != target_key) {
        return Err("La richiesta contiene argomenti non consentiti".into());
    }
    let key = args.get("request_key").and_then(Value::as_str).filter(|s| !s.is_empty() && s.len() <= 128
        && s.bytes().all(|c| c.is_ascii_alphanumeric() || b"-_: .".contains(&c)))
        .ok_or("request_key deve identificare la richiesta in modo stabile (1–128 caratteri)")?;
    let changes = args.get("changes").and_then(Value::as_object).ok_or("Indica i campi della richiesta")?;
    let target = target_key.and_then(|key| args.get(key)).and_then(Value::as_str).filter(|s| !s.trim().is_empty());
    let expected = args.get("expected_revision").and_then(Value::as_str).filter(|s| !s.trim().is_empty());
    match operation {
        "create" | "update" => commands::validate_mcp_artwork_changes(changes, operation == "create")?,
        "collector_create" | "collector_update" => collectors::validate_mcp_collector_changes(changes, operation == "collector_create")?,
        _ => validate_business_fields(operation, target, changes)?,
    }
    if target_key.is_none() && expected.is_some() { return Err("La creazione non richiede una revisione".into()); }
    if target_key.is_some() && target.is_none() { return Err(format!("Indica {}", target_key.unwrap())); }
    if ["update", "collector_update", "sale", "certificate"].contains(&operation) && expected.is_none() {
        return Err("Indica expected_revision dalla scheda corrente".into());
    }
    if operation == "receipt" && expected.is_some() {
        return Err("L'incasso non richiede una revisione dell'opera".into());
    }
    let mut conn = control(directory, true, false)?.ok_or("Scrittura MCP disattivata nelle impostazioni di Repertica Studio")?;
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate).map_err(|e| e.to_string())?;
    let p = read_permissions(&tx)?;
    if !allowed(&p, operation, changes) {
        return Err("Questa categoria o i dati di contatto non sono autorizzati nelle impostazioni MCP".into());
    }
    if crate::mcp_mail::key_exists(&tx,key)? {
        return Err("request_key già usata per una richiesta diversa".into());
    }
    let existing: Option<(String, String, Option<String>, Option<String>, String, String)> = tx.query_row(
        "SELECT id,operation,target_id,expected_revision,changes_json,status FROM requests WHERE request_key=?1", [key],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?)))
        .optional().map_err(|e| e.to_string())?;
    if let Some((id, old_operation, old_target, old_expected, old_changes, status)) = existing {
        let old_changes: Value = serde_json::from_str(&old_changes).map_err(|e| e.to_string())?;
        if old_operation != operation || old_target.as_deref() != target || old_expected.as_deref() != expected
            || old_changes != Value::Object(changes.clone()) {
            return Err("request_key già usata per una richiesta diversa".into());
        }
        return Ok(json!({"request_id": id, "status": status, "already_submitted": true}));
    }
    if let (Some(target), Some(expected)) = (target, expected) {
        let query = if operation == "collector_update" { "SELECT updated_at FROM collectors WHERE id=?1" }
            else { "SELECT updated_at FROM artworks WHERE id=?1" };
        let current: Option<String> = archive.query_row(query, [target], |r| r.get(0))
            .optional().map_err(|e| e.to_string())?;
        if current.as_deref() != Some(expected) {
            return Err("Scheda non trovata o già modificata: rileggila prima di proporre la modifica".into());
        }
    }
    if operation == "receipt" {
        let exists: bool = archive.query_row("SELECT EXISTS(SELECT 1 FROM sales WHERE id=?1)", [target.unwrap_or("")], |r| r.get(0))
            .map_err(|e| e.to_string())?;
        if !exists { return Err("Vendita non trovata".into()); }
    }
    if operation == "sale" {
        let collector = changes.get("collector_id").and_then(Value::as_str).unwrap_or("");
        let revision: Option<String> = archive.query_row("SELECT updated_at FROM collectors WHERE id=?1", [collector], |r| r.get(0))
            .optional().map_err(|e| e.to_string())?;
        if revision.as_deref()!=changes.get("collector_revision").and_then(Value::as_str) {
            return Err("Collezionista non trovato o già modificato: rileggi la scheda".into());
        }
    }
    let id = Uuid::new_v4().to_string();
    let now = Utc::now().to_rfc3339();
    // Financial and certificate actions always wait for a human, even in direct mode.
    let submitted_mode = if ["sale","receipt","certificate"].contains(&operation) { "review" } else { p.mode.as_str() };
    tx.execute("INSERT INTO requests(id,request_key,operation,target_id,expected_revision,changes_json,submitted_mode,status,created_at,updated_at)
        VALUES(?1,?2,?3,?4,?5,?6,?7,'pending',?8,?8)",
        params![id,key,operation,target,expected,Value::Object(changes.clone()).to_string(),submitted_mode,now])
        .map_err(|e| e.to_string())?;
    tx.commit().map_err(|e| e.to_string())?;
    Ok(json!({"request_id": id, "status": "pending", "mode": submitted_mode,
        "message": "Richiesta in attesa di Repertica Studio: l'archivio non è ancora stato modificato"}))
}

pub(crate) fn request_status(directory: &Path, id: &str) -> Result<Value, String> {
    let conn = control(directory, false, false)?.ok_or("Richiesta non trovata")?;
    if let Some(status)=crate::mcp_mail::request_status(&conn,id)? { return Ok(status); }
    if let Some(status)=crate::mcp_analysis::request_status(&conn,id)? { return Ok(status); }
    let request = conn.query_row(&format!("SELECT {REQUEST_FIELDS} FROM requests WHERE id=?1"), [id], row)
        .optional().map_err(|e| e.to_string())?.ok_or("Richiesta non trovata")?;
    Ok(json!({"request_id": request.id, "status": request.status, "result": request.result,
        "error": request.error, "updated_at": request.updated_at}))
}

fn list_requests(db: &Database) -> Result<Vec<McpRequest>, String> {
    let Some(conn) = control(&db.directory, false, false)? else { return Ok(Vec::new()); };
    let mut stmt = conn.prepare(&format!("SELECT {REQUEST_FIELDS} FROM requests
        ORDER BY CASE WHEN status='pending' THEN 0 ELSE 1 END,created_at DESC,id DESC LIMIT 200"))
        .map_err(|e| e.to_string())?;
    let mut requests = stmt.query_map([], row).map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())?;
    drop(stmt);
    requests.extend(crate::mcp_mail::list_requests(&conn)?);
    requests.extend(crate::mcp_analysis::list_requests(&conn)?);
    requests.sort_by(|a,b| (a.status!="pending").cmp(&(b.status!="pending"))
        .then_with(||b.created_at.cmp(&a.created_at)).then_with(||b.id.cmp(&a.id)));
    requests.truncate(200);
    drop(conn);
    let archive = db.conn.lock().map_err(|e| e.to_string())?;
    for request in &mut requests {
        if request.status != "pending" { continue; }
        if let Some(id) = &request.target_id {
            let current = match request.operation.as_str() {
                "mail_send" => {
                    match crate::business_mail::account_from_conn(&archive,id) {
                        Ok(account) => {
                            let sender=crate::mcp_mail::sender_label(&account);
                            request.target_label=Some(sender.clone());
                            request.related_label=Some(sender);
                            request.conflict=request.expected_revision.as_deref()!=Some(account.updated_at.as_str());
                        },
                        Err(_) => request.conflict=true,
                    }
                    continue;
                },
                "collector_update" => collectors::by_id(&archive,id).map(|collector| {
                    request.target_label = Some(collector.name.clone());
                    (collector.updated_at.clone(), serde_json::to_value(collector).unwrap_or(Value::Null))
                }),
                "update" | "sale" | "certificate" | "analysis_save" => commands::artwork_by_id(&archive,id).map(|artwork| {
                    request.target_label = Some(format!("{} · {}",artwork.code,artwork.title));
                    (artwork.updated_at.clone(), serde_json::to_value(artwork).unwrap_or(Value::Null))
                }),
                "receipt" => {
                    let label: Result<(String,Option<String>,i64),_> = archive.query_row("SELECT a.code || ' · ' || a.title,c.name,
                        s.amount_cents-(SELECT COALESCE(SUM(amount_cents),0) FROM sale_receipts WHERE sale_id=s.id)
                        FROM sales s JOIN artworks a ON a.id=s.artwork_id LEFT JOIN collectors c ON c.id=s.collector_id
                        WHERE s.id=?1",[id],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?)));
                    match label {
                        Ok((label,collector,outstanding)) => { request.target_label=Some(label); request.related_label=collector;
                            request.outstanding_cents=Some(outstanding); continue; },
                        Err(_) => { request.conflict=true; continue; },
                    }
                },
                _ => continue,
            };
            match current {
                Ok((revision,value)) => {
                    request.conflict = request.expected_revision.as_deref() != Some(revision.as_str());
                    if request.operation == "sale" {
                        let collector = request.changes.get("collector_id").and_then(Value::as_str).unwrap_or("");
                        let related:Option<(String,String)> = archive.query_row("SELECT name,updated_at FROM collectors WHERE id=?1",[collector],|r|Ok((r.get(0)?,r.get(1)?)))
                            .optional().map_err(|e| e.to_string())?;
                        if let Some((name,revision))=related {
                            request.related_label=Some(name);
                            if request.changes.get("collector_revision").and_then(Value::as_str)!=Some(revision.as_str()) { request.conflict=true; }
                        } else { request.conflict=true; }
                    }
                    if request.operation == "certificate" {
                        request.related_label = request.changes.get("artist_name").and_then(Value::as_str).map(str::trim)
                            .filter(|value|!value.is_empty()).map(str::to_string);
                        if request.related_label.is_none() {
                            request.related_label = archive.query_row("SELECT COALESCE(artist_alias,artist_name) FROM studio_settings WHERE singleton=1",
                                [],|r|r.get(0)).map_err(|e|e.to_string())?;
                        }
                    }
                    let mut before = Map::new();
                    if ["update","collector_update"].contains(&request.operation.as_str()) {
                      if let Some(fields) = request.changes.as_object() {
                        for key in fields.keys() {
                            if let Some(value) = value.get(key) { before.insert(key.clone(), value.clone()); }
                        }
                      }
                    }
                    request.before = Some(Value::Object(before));
                },
                Err(_) => request.conflict = true,
            }
        }
    }
    Ok(requests)
}

fn applied_result(conn: &Connection, id: &str) -> Result<Option<String>, String> {
    conn.query_row("SELECT result_json FROM mcp_artwork_changes WHERE request_id=?1
        UNION ALL SELECT result_json FROM mcp_business_changes WHERE request_id=?1 LIMIT 1",
        [id], |r|r.get(0)).optional().map_err(|e|e.to_string())
}

/// If the app stopped after committing the archive but before acknowledging the
/// queue, recover the original result without executing or asking approval again.
fn reconcile_completed(db: &Database) -> Result<bool, String> {
    let Some(mut control) = control(&db.directory,true,false)? else { return Ok(false); };
    let tx=control.transaction_with_behavior(TransactionBehavior::Immediate).map_err(|e|e.to_string())?;
    let ids = {
        let mut stmt=tx.prepare("SELECT id FROM requests WHERE status='pending'").map_err(|e|e.to_string())?;
        let rows=stmt.query_map([],|r|r.get::<_,String>(0)).map_err(|e|e.to_string())?;
        rows.collect::<Result<Vec<_>,_>>().map_err(|e|e.to_string())?
    };
    if ids.is_empty() { tx.commit().map_err(|e|e.to_string())?; return Ok(false); }
    let archive=db.conn.lock().map_err(|e|e.to_string())?;
    let mut changed=false;
    for id in ids {
        if let Some(result)=applied_result(&archive,&id)? {
            tx.execute("UPDATE requests SET status='applied',result_json=?2,error=NULL,updated_at=?3 WHERE id=?1 AND status='pending'",
                params![id,result,Utc::now().to_rfc3339()]).map_err(|e|e.to_string())?;
            changed=true;
        }
    }
    drop(archive);
    tx.commit().map_err(|e|e.to_string())?;
    Ok(changed)
}

fn process_request(db: &Database, id: &str, approve: bool, automatic: bool) -> Result<(), String> {
    process_request_checked(db,id,approve,automatic,None,None,None)
}
fn process_request_checked(db: &Database, id: &str, approve: bool, automatic: bool,
    expected_preview: Option<&str>, expected_artist: Option<Option<&str>>, expected_outstanding: Option<i64>) -> Result<(), String> {
    let mut conn = control(&db.directory, true, false)?.ok_or("Richiesta non trovata")?;
    // Hold this lock through the archive commit. Settings revocation and two app
    // instances therefore cannot race an already-authorized application.
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate).map_err(|e| e.to_string())?;
    let request = tx.query_row(&format!("SELECT {REQUEST_FIELDS} FROM requests WHERE id=?1"), [id], row)
        .optional().map_err(|e| e.to_string())?.ok_or("Richiesta non trovata")?;
    if request.status != "pending" { return Ok(()); }
    if expected_preview.is_some_and(|expected| expected != request.preview_hash) {
        return Err("La richiesta è cambiata: aggiorna l'anteprima prima di approvarla".into());
    }
    if approve && request.operation == "receipt" && expected_preview.is_some() && expected_outstanding.is_none() {
        return Err("Saldo mancante: aggiorna l'anteprima prima di approvare".into());
    }
    let applied = {
        let archive=db.conn.lock().map_err(|e|e.to_string())?;
        applied_result(&archive,id)?
    };
    if let Some(result)=applied {
        tx.execute("UPDATE requests SET status='applied',result_json=?2,error=NULL,updated_at=?3 WHERE id=?1",
            params![id,result,Utc::now().to_rfc3339()]).map_err(|e|e.to_string())?;
        tx.commit().map_err(|e|e.to_string())?;
        return Ok(());
    }
    let now = Utc::now();
    let ttl = if request.submitted_mode == "direct" { REQUEST_TTL_MINUTES } else { 7 * 24 * 60 };
    let expired = DateTime::parse_from_rfc3339(&request.created_at).map_or(true, |created|
        now.signed_duration_since(created.with_timezone(&Utc)).num_minutes() >= ttl);
    let p = read_permissions(&tx)?;
    let (status, result, error) = if !approve {
        ("rejected", None, Some("Richiesta rifiutata".to_string()))
    } else if expired {
        ("rejected", None, Some("Richiesta scaduta: preparane una nuova".to_string()))
    } else if !allowed(&p, &request.operation, request.changes.as_object().ok_or("Dati della richiesta non validi")?) {
        ("rejected", None, Some("Autorizzazione alla scrittura revocata".to_string()))
    } else if automatic && (p.mode != "direct" || request.submitted_mode != "direct"
        || !["create","update","collector_create","collector_update"].contains(&request.operation.as_str())) {
        return Ok(());
    } else {
        let changes = request.changes.as_object().ok_or("Dati della richiesta non validi")?;
        let target = request.target_id.as_deref().unwrap_or("");
        let expected = request.expected_revision.as_deref().unwrap_or("");
        let outcome = match request.operation.as_str() {
            "create" | "update" => commands::apply_mcp_artwork(db, &request.id, request.target_id.as_deref(),
                request.expected_revision.as_deref(), changes),
            "collector_create" | "collector_update" => collectors::apply_mcp_collector(db,&request.id,request.target_id.as_deref(),
                request.expected_revision.as_deref(),changes),
            "sale" => commands::apply_mcp_sale(db,&request.id,target,expected,changes),
            "receipt" => crate::receipts::apply_mcp_receipt(db,&request.id,target,changes,expected_outstanding),
            "certificate" => commands::apply_mcp_certificate(db,&request.id,target,expected,changes,expected_artist),
            _ => Err("Operazione non valida".into()),
        };
        match outcome {
            Ok(value) => ("applied", Some(value.to_string()), None),
            Err(error) => ("failed", None, Some(error)),
        }
    };
    tx.execute("UPDATE requests SET status=?2,result_json=?3,error=?4,updated_at=?5 WHERE id=?1 AND status='pending'",
        params![id,status,result,error,now.to_rfc3339()]).map_err(|e| e.to_string())?;
    tx.commit().map_err(|e| e.to_string())?;
    Ok(())
}

fn process_automatic(db: &Database) -> Result<bool, String> {
    let Some(conn) = control(&db.directory, false, false)? else { return Ok(false); };
    let p = read_permissions(&conn)?;
    if p.mode != "direct" || (!p.allow_artworks && !p.allow_collectors) { return Ok(false); }
    let id: Option<String> = conn.query_row("SELECT id FROM requests WHERE status='pending' AND submitted_mode='direct'
        AND operation IN ('create','update','collector_create','collector_update')
        ORDER BY created_at,id LIMIT 1", [], |r| r.get(0)).optional().map_err(|e| e.to_string())?;
    drop(conn);
    if let Some(id) = id { process_request(db, &id, true, true)?; Ok(true) } else { Ok(false) }
}

// Avoid a network check when there is no direct request to apply.
fn has_automatic_pending(db: &Database) -> Result<bool, String> {
    let Some(conn) = control(&db.directory, false, false)? else { return Ok(false); };
    let p = read_permissions(&conn)?;
    if p.mode != "direct" || (!p.allow_artworks && !p.allow_collectors) { return Ok(false); }
    conn.query_row("SELECT EXISTS(SELECT 1 FROM requests WHERE status='pending' AND submitted_mode='direct'
        AND operation IN ('create','update','collector_create','collector_update'))", [], |r| r.get(0))
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn mcp_permissions(db: State<'_, Database>, session: State<'_, crate::auction_online::AuctionSession>) -> Result<McpPermissions, String> {
    crate::ai_studio::require_ai_access(&session).await?;
    permissions(&db.directory)
}
#[tauri::command]
pub async fn mcp_save_permissions(db: State<'_, Database>, session: State<'_, crate::auction_online::AuctionSession>, input: McpPermissions) -> Result<McpPermissions, String> {
    crate::ai_studio::require_ai_access(&session).await?;
    reconcile_completed(&db)?;
    crate::mcp_analysis::reconcile(&db)?;
    save_permissions(&db.directory, &input)
}
#[tauri::command]
pub async fn mcp_list_requests(db: State<'_, Database>, session: State<'_, crate::auction_online::AuctionSession>) -> Result<Vec<McpRequest>, String> {
    crate::ai_studio::require_ai_access(&session).await?;
    list_requests(&db)
}
#[tauri::command]
pub async fn mcp_history(db: State<'_, Database>, session: State<'_, crate::auction_online::AuctionSession>) -> Result<Vec<McpHistory>, String> {
    crate::ai_studio::require_ai_access(&session).await?;
    history(&db)
}
#[tauri::command]
pub async fn mcp_decide_request(app: tauri::AppHandle, db: State<'_, Database>, session: State<'_, crate::auction_online::AuctionSession>, request_id: String, approve: bool, preview_hash: String,
    preview_related: Option<String>, preview_outstanding: Option<i64>) -> Result<Vec<McpRequest>, String> {
    crate::ai_studio::require_ai_access(&session).await?;
    if preview_hash.is_empty() { return Err("Anteprima della richiesta mancante".into()); }
    if crate::mcp_mail::is_mail_request(&db.directory,&request_id)? {
        let claim=crate::mcp_mail::decide(&db,&request_id,approve,&preview_hash,preview_related.as_deref())?;
        if let Some((account,input))=claim {
            let result=tauri::async_runtime::spawn_blocking(move||crate::business_mail::send_mail_for(&app,&account,input)).await;
            crate::mcp_mail::finish(&db.directory,&request_id,result.unwrap_or_else(|_|Err("Esito dell’invio non confermato: controlla la posta inviata prima di riprovare".into())))?;
        }
        return list_requests(&db);
    }
    if crate::mcp_analysis::is_analysis_request(&db.directory,&request_id)? {
        crate::mcp_analysis::decide(&db,&request_id,approve,false,Some(&preview_hash))?;
        return list_requests(&db);
    }
    process_request_checked(&db, &request_id, approve, false, Some(&preview_hash),
        Some(preview_related.as_deref()),preview_outstanding)?;
    list_requests(&db)
}

/// The desktop app, not the MCP server, processes direct requests while open.
pub fn start(app: tauri::AppHandle) {
    std::thread::spawn(move || {
        let mut last_signature = String::new();
        let mut retry_at = Instant::now();
        let mut last_revision = None;
        loop {
            let db = app.state::<Database>();
            let _ = reconcile_completed(&db);
            let _ = crate::mcp_analysis::reconcile(&db);
            let session = app.state::<crate::auction_online::AuctionSession>();
            let revision = session.revision();
            if (has_automatic_pending(&db).unwrap_or(false) || crate::mcp_analysis::has_automatic_pending(&db.directory).unwrap_or(false))
                && (Instant::now() >= retry_at || last_revision != Some(revision)) {
                last_revision = Some(revision);
                // Require a fresh grant for every automatic operation, just as for
                // the other experimental AI commands. Retry offline failures slowly.
                if tauri::async_runtime::block_on(crate::ai_studio::require_ai_access(&session)).is_ok() {
                    let _ = process_automatic(&db);
                    let _ = crate::mcp_analysis::process_automatic(&db);
                    retry_at = Instant::now();
                } else {
                    retry_at = Instant::now() + Duration::from_secs(30);
                }
            }
            if let Ok(requests) = list_requests(&db) {
                let signature = requests.iter().map(|r| format!("{}:{}:{}:{}:{}:{:?}:{:?}:{:?}",
                    r.id,r.status,r.updated_at,r.preview_hash,r.conflict,r.target_label,r.related_label,r.outstanding_cents)).collect::<String>();
                if signature != last_signature {
                    last_signature = signature;
                    let _ = app.emit("mcp-requests-changed", ());
                }
            }
            std::thread::sleep(Duration::from_secs(2));
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn setup() -> (tempfile::TempDir, Database, Connection) {
        let dir = tempfile::tempdir().unwrap();
        let db = crate::db::open(dir.path().into()).unwrap();
        let read = Connection::open_with_flags(dir.path().join("repertica.sqlite"), OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
        (dir, db, read)
    }
    fn permit(dir: &Path, mode: &str) {
        save_permissions(dir, &McpPermissions { mode: mode.into(), allow_artworks: true, ..McpPermissions::default() }).unwrap();
    }
    fn count(db: &Database) -> i64 {
        db.conn.lock().unwrap().query_row("SELECT count(*) FROM artworks", [], |r| r.get(0)).unwrap()
    }

    #[test]
    fn review_requires_approval_and_retries_do_not_duplicate_artworks() {
        let (dir, db, archive) = setup();
        let args = json!({"request_key":"create-1", "changes":{"title":"Prima opera", "year":"2026"}});
        assert!(enqueue(dir.path(), &archive, "create", &args).is_err());
        permit(dir.path(), "review");
        let queued = enqueue(dir.path(), &archive, "create", &args).unwrap();
        let id = queued["request_id"].as_str().unwrap();
        assert_eq!(queued["status"], "pending");
        assert_eq!(count(&db), 0);
        assert!(!process_automatic(&db).unwrap());
        process_request(&db, id, true, false).unwrap();
        assert_eq!(count(&db), 1);
        assert_eq!(request_status(dir.path(), id).unwrap()["status"], "applied");
        assert_eq!(enqueue(dir.path(), &archive, "create", &args).unwrap()["request_id"], id);
        assert!(enqueue(dir.path(), &archive, "create", &json!({"request_key":"create-1", "changes":{"title":"Diversa"}})).is_err());
        // Simulate interruption after the archive commit but before the queue acknowledgement.
        let control = control(dir.path(), true, false).unwrap().unwrap();
        control.execute("UPDATE requests SET status='pending',result_json=NULL WHERE id=?1", [id]).unwrap();
        drop(control);
        process_request(&db, id, true, false).unwrap();
        assert_eq!(count(&db), 1);
        assert_eq!(request_status(dir.path(), id).unwrap()["status"], "applied");
    }

    #[test]
    fn update_rechecks_revision_and_preserves_unmentioned_fields() {
        let (dir, db, archive) = setup();
        {
            let c = db.conn.lock().unwrap();
            c.execute("INSERT INTO artworks(id,code,title,technique,created_at,updated_at) VALUES('a','A','Originale','Olio','t','v1')", []).unwrap();
        }
        permit(dir.path(), "review");
        let args = json!({"request_key":"edit-1","artwork_id":"a","expected_revision":"v1","changes":{"title":"Nuovo"}});
        let id = enqueue(dir.path(), &archive, "update", &args).unwrap()["request_id"].as_str().unwrap().to_string();
        let views = list_requests(&db).unwrap();
        assert_eq!(views[0].before.as_ref().unwrap()["title"], "Originale");
        {
            let c = db.conn.lock().unwrap();
            c.execute("UPDATE artworks SET title='Modificato a mano',updated_at='v2' WHERE id='a'", []).unwrap();
        }
        assert!(list_requests(&db).unwrap()[0].conflict);
        process_request(&db, &id, true, false).unwrap();
        assert_eq!(request_status(dir.path(), &id).unwrap()["status"], "failed");
        let c = db.conn.lock().unwrap();
        let (title, technique): (String, String) = c.query_row("SELECT title,technique FROM artworks WHERE id='a'", [], |r| Ok((r.get(0)?,r.get(1)?))).unwrap();
        assert_eq!((title.as_str(), technique.as_str()), ("Modificato a mano", "Olio"));
    }

    #[test]
    fn mcp_edit_preserves_current_artwork_details_and_sculpture_certificate() {
        let (dir, db, archive) = setup();
        {
            let c = db.conn.lock().unwrap();
            c.execute("INSERT INTO artworks(id,code,title,status,created_at,updated_at,is_sculpture,final_varnish,varnish_finish,framed,frame_height_cm,frame_width_cm,frame_depth_cm,frame_color,frame_gilded)
                VALUES('a','A','Originale','available','t','v1',1,1,'OPACA',1,40,30,3,'oro',1)", []).unwrap();
            c.execute("UPDATE studio_settings SET artist_name='Artista' WHERE singleton=1", []).unwrap();
        }
        let p = McpPermissions { mode:"review".into(), allow_artworks:true, allow_certificates:true, ..McpPermissions::default() };
        save_permissions(dir.path(), &p).unwrap();
        let edit = enqueue(dir.path(), &archive, "update", &json!({"request_key":"edit-current","artwork_id":"a",
            "expected_revision":"v1","changes":{"title":"Aggiornata"}})).unwrap();
        let edit_id = edit["request_id"].as_str().unwrap();
        process_request(&db, edit_id, true, false).unwrap();
        assert_eq!(request_status(dir.path(), edit_id).unwrap()["status"], "applied");
        let (sculpture, finish, height, width, depth, color, gilded, revision): (bool,String,f64,f64,f64,String,bool,String) =
            archive.query_row("SELECT is_sculpture,varnish_finish,frame_height_cm,frame_width_cm,frame_depth_cm,frame_color,frame_gilded,updated_at FROM artworks WHERE id='a'", [],
                |r| Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?,r.get(5)?,r.get(6)?,r.get(7)?))).unwrap();
        assert_eq!((sculpture,finish.as_str(),height,width,depth,color.as_str(),gilded), (true,"OPACA",40.0,30.0,3.0,"oro",true));
        let cert = enqueue(dir.path(), &archive, "certificate", &json!({"request_key":"sculpture-cert","artwork_id":"a",
            "expected_revision":revision,"changes":{"language":"it"}})).unwrap();
        let cert_id = cert["request_id"].as_str().unwrap();
        process_request(&db, cert_id, true, false).unwrap();
        assert_eq!(request_status(dir.path(), cert_id).unwrap()["status"], "applied");
        let snapshot: String = archive.query_row("SELECT snapshot_json FROM certificates WHERE artwork_id='a'", [], |r| r.get(0)).unwrap();
        assert_eq!(serde_json::from_str::<Value>(&snapshot).unwrap()["artwork_type"], "Scultura");
    }

    #[test]
    fn direct_permission_does_not_promote_review_requests_and_revocation_cancels_direct_queue() {
        let (dir, db, archive) = setup();
        assert!(!has_automatic_pending(&db).unwrap());
        permit(dir.path(), "review");
        let review = enqueue(dir.path(), &archive, "create", &json!({"request_key":"review","changes":{"title":"Da rivedere"}})).unwrap();
        permit(dir.path(), "direct");
        assert!(!has_automatic_pending(&db).unwrap());
        assert!(!process_automatic(&db).unwrap());
        let direct = enqueue(dir.path(), &archive, "create", &json!({"request_key":"direct","changes":{"title":"Diretta"}})).unwrap();
        assert!(has_automatic_pending(&db).unwrap());
        assert!(process_automatic(&db).unwrap());
        assert!(!has_automatic_pending(&db).unwrap());
        assert_eq!(count(&db), 1);
        assert_eq!(request_status(dir.path(), direct["request_id"].as_str().unwrap()).unwrap()["status"], "applied");
        assert_eq!(request_status(dir.path(), review["request_id"].as_str().unwrap()).unwrap()["status"], "pending");
        let revoked = enqueue(dir.path(), &archive, "create", &json!({"request_key":"revoked","changes":{"title":"Revocata"}})).unwrap();
        save_permissions(dir.path(), &McpPermissions::default()).unwrap();
        permit(dir.path(), "direct");
        assert!(!process_automatic(&db).unwrap());
        assert_eq!(count(&db), 1);
        assert_eq!(request_status(dir.path(), revoked["request_id"].as_str().unwrap()).unwrap()["status"], "rejected");
    }

    #[test]
    fn collectors_sales_receipts_and_certificates_follow_their_permissions_and_confirmations() {
        let (dir, db, archive) = setup();
        {
            let c = db.conn.lock().unwrap();
            c.execute("INSERT INTO artworks(id,code,title,status,created_at,updated_at) VALUES('a','A','Opera','available','t','v1')", []).unwrap();
            c.execute("UPDATE studio_settings SET artist_name='Artista' WHERE singleton=1", []).unwrap();
        }
        let mut p = McpPermissions { mode:"direct".into(), allow_collectors:true, allow_sales:true,
            allow_certificates:true, ..McpPermissions::default() };
        save_permissions(dir.path(),&p).unwrap();
        assert!(enqueue(dir.path(),&archive,"collector_create",&json!({"request_key":"no-contact",
            "changes":{"first_name":"Anna","email":"anna@example.org"}})).is_err());
        p.allow_contacts=true;
        save_permissions(dir.path(),&p).unwrap();
        let collector=enqueue(dir.path(),&archive,"collector_create",&json!({"request_key":"collector",
            "changes":{"first_name":"Anna","email":"anna@example.org"}})).unwrap();
        let collector_request=collector["request_id"].as_str().unwrap();
        assert!(process_automatic(&db).unwrap());
        let collector_status=request_status(dir.path(),collector_request).unwrap();
        assert_eq!(collector_status["status"],"applied");
        assert!(!collector_status.to_string().contains("anna@example.org"));
        let collector_id=collector_status["result"]["collector_id"].as_str().unwrap();
        let collector_revision=collector_status["result"]["updated_at"].as_str().unwrap();
        let sale=enqueue(dir.path(),&archive,"sale",&json!({"request_key":"sale","artwork_id":"a","expected_revision":"v1",
            "changes":{"collector_id":collector_id,"collector_revision":collector_revision,"amount_cents":12000,"sold_at":"2026-12-01"}})).unwrap();
        assert_eq!(sale["mode"],"review");
        assert!(!process_automatic(&db).unwrap());
        let sale_id=sale["request_id"].as_str().unwrap();
        let preview=list_requests(&db).unwrap().into_iter().find(|r|r.id==sale_id).unwrap();
        assert_eq!(preview.target_label.as_deref(),Some("A · Opera"));
        assert_eq!(preview.related_label.as_deref(),Some("Anna"));
        process_request(&db,sale_id,true,false).unwrap();
        let sale_status=request_status(dir.path(),sale_id).unwrap();
        assert_eq!(sale_status["status"],"applied");
        let sale_record=sale_status["result"]["sale_id"].as_str().unwrap();
        let receipt=enqueue(dir.path(),&archive,"receipt",&json!({"request_key":"receipt","sale_id":sale_record,
            "changes":{"received_at":"2026-12-02","amount_cents":5000,"method":"cash"}})).unwrap();
        assert_eq!(receipt["mode"],"review");
        let receipt_id=receipt["request_id"].as_str().unwrap();
        process_request(&db,receipt_id,true,false).unwrap();
        assert_eq!(request_status(dir.path(),receipt_id).unwrap()["status"],"applied");
        let excess=enqueue(dir.path(),&archive,"receipt",&json!({"request_key":"excess","sale_id":sale_record,
            "changes":{"received_at":"2026-12-03","amount_cents":8000,"method":"cash"}})).unwrap();
        let excess_id=excess["request_id"].as_str().unwrap();
        process_request(&db,excess_id,true,false).unwrap();
        assert_eq!(request_status(dir.path(),excess_id).unwrap()["status"],"failed");
        let revision:String=archive.query_row("SELECT updated_at FROM artworks WHERE id='a'",[],|r|r.get(0)).unwrap();
        let certificate=enqueue(dir.path(),&archive,"certificate",&json!({"request_key":"certificate","artwork_id":"a",
            "expected_revision":revision,"changes":{"language":"it"}})).unwrap();
        assert_eq!(certificate["mode"],"review");
        let cert_id=certificate["request_id"].as_str().unwrap();
        process_request(&db,cert_id,true,false).unwrap();
        assert_eq!(request_status(dir.path(),cert_id).unwrap()["status"],"applied");
        // An interrupted acknowledgement is reconciled from the committed audit
        // even after write permissions have been revoked.
        let control=control(dir.path(),true,false).unwrap().unwrap();
        control.execute("UPDATE requests SET status='pending',result_json=NULL WHERE id=?1",[receipt_id]).unwrap();
        drop(control);
        save_permissions(dir.path(),&McpPermissions::default()).unwrap();
        assert!(reconcile_completed(&db).unwrap());
        assert_eq!(request_status(dir.path(),receipt_id).unwrap()["status"],"applied");
        let c=db.conn.lock().unwrap();
        assert_eq!(c.query_row("SELECT count(*) FROM sales",[],|r|r.get::<_,i64>(0)).unwrap(),1);
        assert_eq!(c.query_row("SELECT count(*) FROM sale_receipts",[],|r|r.get::<_,i64>(0)).unwrap(),1);
        assert_eq!(c.query_row("SELECT count(*) FROM certificates",[],|r|r.get::<_,i64>(0)).unwrap(),1);
        drop(c);
        assert_eq!(history(&db).unwrap().len(),4);
    }

    #[test]
    fn collector_edits_preserve_unmentioned_contacts_and_revoked_sales_cannot_execute() {
        let (dir, db, archive) = setup();
        {
            let c = db.conn.lock().unwrap();
            c.execute("INSERT INTO artworks(id,code,title,status,created_at,updated_at) VALUES('a','A','Opera','available','t','v1')", []).unwrap();
            c.execute("INSERT INTO collectors(id,name,first_name,email,notes,created_at,updated_at) VALUES('c','Anna','Anna','private@example.org','nota','t','v1')", []).unwrap();
        }
        let mut p = McpPermissions { mode:"review".into(), allow_collectors:true, allow_sales:true, ..McpPermissions::default() };
        save_permissions(dir.path(),&p).unwrap();
        let edit=enqueue(dir.path(),&archive,"collector_update",&json!({"request_key":"edit-collector","collector_id":"c",
            "expected_revision":"v1","changes":{"last_name":"Rossi"}})).unwrap();
        process_request(&db,edit["request_id"].as_str().unwrap(),true,false).unwrap();
        assert_eq!(request_status(dir.path(),edit["request_id"].as_str().unwrap()).unwrap()["status"],"applied");
        let (name,email,notes,collector_revision):(String,String,String,String)=archive.query_row("SELECT name,email,notes,updated_at FROM collectors WHERE id='c'",[],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?))).unwrap();
        assert_eq!((name.as_str(),email.as_str(),notes.as_str()),("Anna Rossi","private@example.org","nota"));
        let sale=enqueue(dir.path(),&archive,"sale",&json!({"request_key":"revoked-sale","artwork_id":"a","expected_revision":"v1",
            "changes":{"collector_id":"c","collector_revision":collector_revision,"amount_cents":1000,"sold_at":"2026-12-01"}})).unwrap();
        p.allow_sales=false;
        save_permissions(dir.path(),&p).unwrap();
        let request_id=sale["request_id"].as_str().unwrap();
        process_request(&db,request_id,true,false).unwrap();
        assert_eq!(request_status(dir.path(),request_id).unwrap()["status"],"rejected");
        assert_eq!(archive.query_row("SELECT count(*) FROM sales",[],|r|r.get::<_,i64>(0)).unwrap(),0);
    }

    #[test]
    fn approval_is_bound_to_the_exact_previewed_request() {
        let (dir, db, archive)=setup();
        permit(dir.path(),"review");
        let request=enqueue(dir.path(),&archive,"create",&json!({"request_key":"preview","changes":{"title":"Prima"}})).unwrap();
        let id=request["request_id"].as_str().unwrap();
        let preview=list_requests(&db).unwrap().into_iter().find(|r|r.id==id).unwrap().preview_hash;
        let conn=control(dir.path(),true,false).unwrap().unwrap();
        conn.execute("UPDATE requests SET changes_json=?2 WHERE id=?1",params![id,json!({"title":"Alterata"}).to_string()]).unwrap();
        drop(conn);
        assert!(process_request_checked(&db,id,true,false,Some(&preview),None,None).is_err());
        assert_eq!(count(&db),0);
        let updated=list_requests(&db).unwrap().into_iter().find(|r|r.id==id).unwrap().preview_hash;
        assert_ne!(preview,updated);
        process_request_checked(&db,id,true,false,Some(&updated),None,None).unwrap();
        assert_eq!(count(&db),1);
    }

    #[test]
    fn a_sale_does_not_use_a_collector_changed_after_the_proposal() {
        let (dir,db,archive)=setup();
        {
            let c=db.conn.lock().unwrap();
            c.execute("INSERT INTO artworks(id,code,title,status,created_at,updated_at) VALUES('a','A','Opera','available','t','v1')",[]).unwrap();
            c.execute("INSERT INTO collectors(id,name,first_name,created_at,updated_at) VALUES('c','Anna','Anna','t','c1')",[]).unwrap();
        }
        save_permissions(dir.path(),&McpPermissions{mode:"review".into(),allow_sales:true,..McpPermissions::default()}).unwrap();
        let request=enqueue(dir.path(),&archive,"sale",&json!({"request_key":"stale-sale","artwork_id":"a","expected_revision":"v1",
            "changes":{"collector_id":"c","collector_revision":"c1","amount_cents":1000,"sold_at":"2026-12-01"}})).unwrap();
        let id=request["request_id"].as_str().unwrap();
        {
            let c=db.conn.lock().unwrap();
            c.execute("UPDATE collectors SET name='Diverso',updated_at='c2' WHERE id='c'",[]).unwrap();
        }
        assert!(list_requests(&db).unwrap().into_iter().find(|r|r.id==id).unwrap().conflict);
        process_request(&db,id,true,false).unwrap();
        assert_eq!(request_status(dir.path(),id).unwrap()["status"],"failed");
        assert_eq!(archive.query_row("SELECT count(*) FROM sales",[],|r|r.get::<_,i64>(0)).unwrap(),0);
    }

    #[test]
    fn receipt_and_certificate_approval_refuse_changed_preview_context() {
        let (dir,db,archive)=setup();
        {
            let c=db.conn.lock().unwrap();
            c.execute("INSERT INTO artworks(id,code,title,status,created_at,updated_at) VALUES('a','A','Opera','sold','t','v1')",[]).unwrap();
            c.execute("INSERT INTO collectors(id,name,first_name,created_at,updated_at) VALUES('c','Anna','Anna','t','c1')",[]).unwrap();
            c.execute("INSERT INTO sales(id,artwork_id,collector_id,amount_cents,sold_at,created_at) VALUES('s','a','c',10000,'2026-12-01','t')",[]).unwrap();
            c.execute("UPDATE studio_settings SET artist_name='Artista' WHERE singleton=1",[]).unwrap();
        }
        save_permissions(dir.path(),&McpPermissions{mode:"review".into(),allow_sales:true,allow_certificates:true,..McpPermissions::default()}).unwrap();
        let receipt=enqueue(dir.path(),&archive,"receipt",&json!({"request_key":"receipt-preview","sale_id":"s",
            "changes":{"received_at":"2026-12-02","amount_cents":3000,"method":"cash"}})).unwrap();
        let receipt_id=receipt["request_id"].as_str().unwrap();
        let preview=list_requests(&db).unwrap().into_iter().find(|r|r.id==receipt_id).unwrap();
        assert_eq!(preview.outstanding_cents,Some(10000));
        {
            let c=db.conn.lock().unwrap();
            c.execute("INSERT INTO sale_receipts(id,sale_id,received_at,amount_cents,method,created_at) VALUES('r','s','2026-12-02',1000,'cash','t')",[]).unwrap();
        }
        process_request_checked(&db,receipt_id,true,false,Some(&preview.preview_hash),None,preview.outstanding_cents).unwrap();
        assert_eq!(request_status(dir.path(),receipt_id).unwrap()["status"],"failed");
        assert_eq!(archive.query_row("SELECT count(*) FROM sale_receipts",[],|r|r.get::<_,i64>(0)).unwrap(),1);
        let cert=enqueue(dir.path(),&archive,"certificate",&json!({"request_key":"artist-preview","artwork_id":"a",
            "expected_revision":"v1","changes":{"language":"it"}})).unwrap();
        let cert_id=cert["request_id"].as_str().unwrap();
        let preview=list_requests(&db).unwrap().into_iter().find(|r|r.id==cert_id).unwrap();
        assert_eq!(preview.related_label.as_deref(),Some("Artista"));
        db.conn.lock().unwrap().execute("UPDATE studio_settings SET artist_name='Diverso' WHERE singleton=1",[]).unwrap();
        process_request_checked(&db,cert_id,true,false,Some(&preview.preview_hash),Some(preview.related_label.as_deref()),None).unwrap();
        assert_eq!(request_status(dir.path(),cert_id).unwrap()["status"],"failed");
        assert_eq!(archive.query_row("SELECT count(*) FROM certificates",[],|r|r.get::<_,i64>(0)).unwrap(),0);
    }
}
