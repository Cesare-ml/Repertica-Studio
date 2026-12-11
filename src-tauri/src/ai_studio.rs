//! Repertica AI: curatorial analysis, poetic texts and translations of one artwork.
//!
//! The OpenAI key lives only on the Repertica service (`/ai` on the Studio origin). This computer sends the
//! artwork's facts and re-encoded pictures (no metadata) with the Repertica sign-in already used by Auctions;
//! the service accepts only explicitly enabled accounts. New analyses may be saved automatically after local
//! validation; poems and translations still require a person to review and save them.
//!
//! The two tables are created on every open when missing and `PRAGMA user_version` is left alone, like the
//! working-time columns: older builds simply ignore them.
use crate::auction_online::{self, AuctionSession, Endpoints};
use crate::db::Database;
use base64::{engine::general_purpose::STANDARD, Engine as _};
use chrono::Utc;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};
use std::time::Duration;
use uuid::Uuid;

#[path = "ai_analysis_validation.rs"]
mod analysis_validation;

const TIMEOUT: Duration = Duration::from_secs(120);
const MAX_RESPONSE: usize = 4 * 1024 * 1024;
const IMAGE_SIDE: u32 = 2048;
const MAX_IMAGE: usize = 2 * 1024 * 1024;
const MAX_DETAILS: usize = 5;
const MAX_SOURCES: usize = 20_000;
const OPERATIONS: [&str; 3] = ["analysis", "poem", "translation"];

pub fn ensure_tables(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch("
        CREATE TABLE IF NOT EXISTS artwork_texts (
            artwork_id TEXT NOT NULL REFERENCES artworks(id) ON DELETE CASCADE,
            language TEXT NOT NULL COLLATE NOCASE,
            subtitle TEXT, poetic_text TEXT, updated_at TEXT NOT NULL,
            PRIMARY KEY (artwork_id, language)
        );
        CREATE TABLE IF NOT EXISTS artwork_ai_runs (
            id TEXT PRIMARY KEY,
            artwork_id TEXT NOT NULL REFERENCES artworks(id) ON DELETE CASCADE,
            operation TEXT NOT NULL, model TEXT NOT NULL, effort TEXT NOT NULL, language TEXT,
            status TEXT NOT NULL, job_id TEXT, error_code TEXT, result_json TEXT,
            cost_microusd INTEGER, usage_json TEXT,
            review TEXT NOT NULL DEFAULT 'pending' CHECK(review IN ('pending','applied','discarded')),
            applied_json TEXT, previous_json TEXT,
            created_at TEXT NOT NULL, updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS artwork_ai_runs_artwork ON artwork_ai_runs(artwork_id, created_at);")
}

fn err(error: impl std::fmt::Display) -> String { crate::util::friendly(error) }

// ---------------------------------------------------------------------------------------------------------
// Service

/// Production: `/ai` on the Studio origin. Debug builds on local services: `REPERTICA_DEV_AI_ORIGIN`.
fn service_base(endpoints: &Endpoints) -> Option<String> {
    if endpoints.studio == auction_online::STUDIO_ORIGIN {
        return Some(format!("{}/ai", endpoints.studio));
    }
    if !cfg!(debug_assertions) { return None; }
    std::env::var("REPERTICA_DEV_AI_ORIGIN").ok().filter(|v| auction_online::loopback_origin(v))
}

/// One call to the AI service. The bearer only ever goes to the fixed base address.
pub(crate) async fn call_service(base: &str, bearer: &str, method: &str, path: &str, body: Option<&Value>) -> Result<(u16, Value), String> {
    auction_online::crypto_provider();
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(TIMEOUT)
        .https_only(base.starts_with("https://"))
        .user_agent(concat!("ReperticaStudio/", env!("CARGO_PKG_VERSION")))
        .build().map_err(|_| "network_unavailable".to_string())?;
    let url = format!("{base}{path}");
    let mut request = if method == "POST" { client.post(url) } else { client.get(url) };
    request = request.header("Accept", "application/json").header("Authorization", format!("Bearer {bearer}"));
    if let Some(body) = body {
        request = request.header("Content-Type", "application/json").body(body.to_string());
    }
    let mut response = request.send().await.map_err(|_| "network_unavailable".to_string())?;
    let status = response.status().as_u16();
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| "network_unavailable".to_string())? {
        bytes.extend_from_slice(&chunk);
        if bytes.len() > MAX_RESPONSE { return Err("invalid_response".into()); }
    }
    Ok((status, serde_json::from_slice(&bytes).unwrap_or(Value::Null)))
}

async fn send(session: &AuctionSession, method: &str, path: &str, body: Option<&Value>) -> Result<(u16, Value), String> {
    let endpoints = Endpoints::current().ok_or("ai_unavailable")?;
    let base = service_base(&endpoints).ok_or("ai_unavailable")?;
    let Some(bearer) = auction_online::refresh_if_needed(session, &endpoints).await else {
        return Ok((401, json!({ "error": "sign_in_required" })));
    };
    // The session is shared with Auctions: whatever this service answers, it is never signed out from here.
    call_service(&base, &bearer, method, path, body).await
}

fn service_error(status: u16, body: &Value) -> String {
    if status == 401 { return "sign_in_required".into(); }
    body.get("error").and_then(Value::as_str)
        .filter(|code| code.len() <= 60 && code.bytes().all(|b| b.is_ascii_lowercase() || b == b'_'))
        .unwrap_or("ai_unavailable").to_string()
}

// ---------------------------------------------------------------------------------------------------------
// Archive reading

struct Facts {
    code: String, title: String, year: Option<String>, technique: Option<String>, support: Option<String>,
    width: Option<f64>, height: Option<f64>, depth: Option<f64>, description: Option<String>,
    title_en: Option<String>, description_en: Option<String>, image_path: Option<String>,
}

fn facts(conn: &Connection, id: &str) -> Result<Facts, String> {
    conn.query_row("SELECT code,title,year,technique,support,width_cm,height_cm,depth_cm,description,title_en,description_en,image_path FROM artworks WHERE id=?1",
        [id], |r| Ok(Facts { code: r.get(0)?, title: r.get(1)?, year: r.get(2)?, technique: r.get(3)?, support: r.get(4)?,
            width: r.get(5)?, height: r.get(6)?, depth: r.get(7)?, description: r.get(8)?, title_en: r.get(9)?,
            description_en: r.get(10)?, image_path: r.get(11)? }))
        .optional().map_err(err)?.ok_or_else(|| "artwork_not_found".to_string())
}

fn imported_payload(conn: &Connection, id: &str) -> Result<Option<(Option<String>, Value)>, String> {
    let row: Option<(String, String)> = conn.query_row(
        "SELECT CAST(source_id AS TEXT),payload_json FROM imported_artwork_details WHERE artwork_id=?1", [id],
        |r| Ok((r.get(0)?, r.get(1)?))).optional().map_err(err)?;
    Ok(row.map(|(source, payload)| (Some(source), serde_json::from_str(&payload).unwrap_or(Value::Null))))
}

fn non_empty(value: Option<&Value>) -> Option<String> {
    value.and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()).map(str::to_string)
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ArtworkText { language: String, subtitle: Option<String>, poetic_text: Option<String> }

/// Subtitle and poetic text per language. For artworks imported from Gestionale Opere, Italian and English stay in
/// the imported record (where they already are and can be edited); everything else lives in `artwork_texts`.
pub(crate) fn texts(conn: &Connection, id: &str) -> Result<Vec<ArtworkText>, String> {
    let mut statement = conn.prepare("SELECT language,subtitle,poetic_text FROM artwork_texts WHERE artwork_id=?1 ORDER BY language").map_err(err)?;
    let mut rows: Vec<ArtworkText> = statement
        .query_map([id], |r| Ok(ArtworkText { language: r.get(0)?, subtitle: r.get(1)?, poetic_text: r.get(2)? }))
        .map_err(err)?.collect::<Result<_, _>>().map_err(err)?;
    if let Some((_, data)) = imported_payload(conn, id)? {
        if let Some(opera) = data.get("opera").filter(|o| o.is_object()) {
            for (language, subtitle, poem) in [("it", "sottotitolo", "testo_poetico"), ("en", "sottotitolo_en", "testo_poetico_en")] {
                rows.retain(|r| !r.language.eq_ignore_ascii_case(language));
                let (subtitle, poetic_text) = (non_empty(opera.get(subtitle)), non_empty(opera.get(poem)));
                if subtitle.is_some() || poetic_text.is_some() {
                    rows.push(ArtworkText { language: language.into(), subtitle, poetic_text });
                }
            }
            rows.sort_by(|a, b| a.language.cmp(&b.language));
        }
    }
    Ok(rows)
}

fn text_of(rows: &[ArtworkText], language: &str) -> (Option<String>, Option<String>) {
    rows.iter().find(|r| r.language.eq_ignore_ascii_case(language))
        .map(|r| (r.subtitle.clone(), r.poetic_text.clone())).unwrap_or((None, None))
}

/// `None` leaves a value as it is; `Some(None)` clears it.
pub(crate) fn write_text(conn: &Connection, id: &str, language: &str, subtitle: Option<Option<&str>>, poem: Option<Option<&str>>) -> Result<(), String> {
    if subtitle.is_none() && poem.is_none() { return Ok(()); }
    let keys = match language { "it" => Some(("sottotitolo", "testo_poetico")), "en" => Some(("sottotitolo_en", "testo_poetico_en")), _ => None };
    if let Some((subtitle_key, poem_key)) = keys {
        let mut patch = Map::new();
        if let Some(v) = subtitle { patch.insert(subtitle_key.into(), json!(v)); }
        if let Some(v) = poem { patch.insert(poem_key.into(), json!(v)); }
        if crate::imported_details::patch_opera(conn, id, patch)? { return Ok(()); }
    }
    let (old_subtitle, old_poem) = text_of(&texts(conn, id)?, language);
    let subtitle = subtitle.map(|v| v.map(str::to_string)).unwrap_or(old_subtitle);
    let poem = poem.map(|v| v.map(str::to_string)).unwrap_or(old_poem);
    if subtitle.is_none() && poem.is_none() {
        conn.execute("DELETE FROM artwork_texts WHERE artwork_id=?1 AND language=?2", params![id, language]).map_err(err)?;
    } else {
        conn.execute("INSERT INTO artwork_texts(artwork_id,language,subtitle,poetic_text,updated_at) VALUES(?1,?2,?3,?4,?5)
            ON CONFLICT(artwork_id,language) DO UPDATE SET subtitle=excluded.subtitle,poetic_text=excluded.poetic_text,updated_at=excluded.updated_at",
            params![id, language, subtitle, poem, Utc::now().to_rfc3339()]).map_err(err)?;
    }
    Ok(())
}

/// The artist's current statement about the work, as imported from Gestionale Opere (never the private notes).
fn interpretation(conn: &Connection, id: &str) -> Result<Option<Value>, String> {
    let Some((_, data)) = imported_payload(conn, id)? else { return Ok(None) };
    let Some(entries) = data.get("interpretazioni").and_then(Value::as_array) else { return Ok(None) };
    let current = entries.iter().rev().find(|e| e.get("asset_corrente").and_then(Value::as_bool) == Some(true)).or_else(|| entries.last());
    let Some(entry) = current else { return Ok(None) };
    let mut out = Map::new();
    for key in ["titolo", "significato_personale", "intenzione_opera", "contesto_personale", "contesto_serie"] {
        if let Some(v) = non_empty(entry.get(key)) { out.insert(key.into(), Value::String(v)); }
    }
    for key in ["simboli_spiegati", "temi_dichiarati"] {
        if let Some(v) = entry.get(key).filter(|v| !v.is_null()) { out.insert(key.into(), v.clone()); }
    }
    Ok((!out.is_empty()).then_some(Value::Object(out)))
}

/// First lines of the Italian poems of the other artworks, so that a new one does not repeat them.
fn other_openings(conn: &Connection, except: &str) -> Result<Vec<String>, String> {
    let mut statement = conn.prepare("
        SELECT poetic_text FROM artwork_texts WHERE language='it' AND artwork_id<>?1 AND poetic_text IS NOT NULL
        UNION ALL
        SELECT CASE WHEN json_valid(payload_json) THEN json_extract(payload_json,'$.opera.testo_poetico') END
          FROM imported_artwork_details WHERE artwork_id<>?1").map_err(err)?;
    let poems = statement.query_map([except], |r| r.get::<_, Option<String>>(0)).map_err(err)?
        .collect::<Result<Vec<_>, _>>().map_err(err)?;
    Ok(poems.into_iter().flatten()
        .filter_map(|p| p.lines().map(str::trim).find(|l| !l.is_empty()).map(|l| l.chars().take(120).collect::<String>()))
        .take(40).collect())
}

/// Gestionale Opere identifies artworks with a positive integer; imported ones keep theirs.
fn numeric_id(conn: &Connection, id: &str) -> Result<u64, String> {
    if let Some((Some(source), _)) = imported_payload(conn, id)? {
        if let Ok(n) = source.parse::<u64>() { if n > 0 && n <= i32::MAX as u64 { return Ok(n); } }
    }
    let digest = Sha256::digest(id.as_bytes());
    Ok(u64::from(u32::from_be_bytes([digest[0], digest[1], digest[2], digest[3]]) & 0x7fff_ffff).max(1))
}

fn detail_paths(conn: &Connection, id: &str) -> Result<Vec<(String, Option<String>)>, String> {
    let mut statement = conn.prepare("SELECT image_path,caption FROM artwork_images WHERE artwork_id=?1 ORDER BY sort_order,id").map_err(err)?;
    let rows = statement.query_map([id], |r| Ok((r.get(0)?, r.get(1)?))).map_err(err)?.collect::<Result<_, _>>().map_err(err)?;
    Ok(rows)
}

/// Re-encoded on this computer: only pixels leave it, without EXIF, GPS or other metadata.
fn picture(db: &Database, relative: &str) -> Result<String, String> {
    let original = crate::media::read_media_file(&db.directory, relative).map_err(|_| "artwork_image_missing".to_string())?;
    for quality in [85, 70, 55] {
        let encoded = crate::imaging::export(&original, false, quality, Some(IMAGE_SIDE), Some(IMAGE_SIDE))
            .map_err(|_| "artwork_image_invalid".to_string())?;
        if encoded.bytes.len() <= MAX_IMAGE { return Ok(STANDARD.encode(encoded.bytes)); }
    }
    Err("artwork_image_too_large".into())
}

// ---------------------------------------------------------------------------------------------------------
// Request

#[derive(Deserialize, Debug, Default)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct StartInput {
    artwork_id: String, operation: String, model: String, effort: String,
    #[serde(default)] auto_apply: bool,
    #[serde(default)] include_details: bool,
    #[serde(default)] include_interpretation: bool,
    #[serde(default)] asset_types: Option<Vec<String>>,
    #[serde(default)] artist_note: Option<String>,
    #[serde(default)] sources: Option<String>,
    #[serde(default)] direction: Option<String>,
    #[serde(default)] target_language: Option<String>,
}

fn language_code(value: &str) -> bool {
    let mut parts = value.split('-');
    let first = parts.next().unwrap_or("");
    (2..=3).contains(&first.len()) && first.bytes().all(|b| b.is_ascii_lowercase())
        && parts.next().is_none_or(|p| (2..=8).contains(&p.len()) && p.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit()))
        && parts.next().is_none()
}

fn trimmed(value: &Option<String>) -> Option<String> {
    value.as_deref().map(str::trim).filter(|s| !s.is_empty()).map(str::to_string)
}

fn build_request(db: &Database, input: &StartInput, request_id: &str) -> Result<Value, String> {
    if !OPERATIONS.contains(&input.operation.as_str()) { return Err("invalid_request".into()); }
    if input.auto_apply && input.operation != "analysis" { return Err("invalid_request".into()); }
    if trimmed(&input.sources).is_some_and(|s| s.chars().count() > MAX_SOURCES) { return Err("sources_too_long".into()); }
    let (artwork, pictures, options) = {
        let conn = db.conn.lock().map_err(err)?;
        let f = facts(&conn, &input.artwork_id)?;
        let rows = texts(&conn, &input.artwork_id)?;
        let (subtitle_it, poem_it) = text_of(&rows, "it");
        let artwork = json!({
            "ref": input.artwork_id.chars().take(64).collect::<String>(), "numericId": numeric_id(&conn, &input.artwork_id)?,
            "code": f.code, "title": f.title, "year": f.year, "technique": f.technique, "support": f.support,
            "widthCm": f.width, "heightCm": f.height, "depthCm": f.depth, "description": f.description });
        let mut pictures: Vec<(String, &'static str, Option<String>)> = Vec::new();
        if input.operation != "translation" {
            let main = f.image_path.clone().filter(|p| !p.is_empty()).ok_or("artwork_image_missing")?;
            pictures.push((main, "PRINCIPALE", None));
            if input.operation == "analysis" && input.include_details {
                for (path, caption) in detail_paths(&conn, &input.artwork_id)?.into_iter().take(MAX_DETAILS) {
                    pictures.push((path, "DETTAGLIO", caption.map(|c| c.chars().take(200).collect())));
                }
            }
        }
        let mut options = Map::new();
        match input.operation.as_str() {
            "analysis" => {
                if let Some(types) = &input.asset_types { options.insert("assetTypes".into(), json!(types)); }
                let mut statement = if input.include_interpretation { interpretation(&conn, &input.artwork_id)? } else { None };
                if let Some(note) = trimmed(&input.artist_note) {
                    let mut object = statement.and_then(|v| v.as_object().cloned()).unwrap_or_default();
                    object.insert("intenzione_opera".into(), Value::String(note));
                    statement = Some(Value::Object(object));
                }
                if let Some(statement) = statement { options.insert("artistInterpretation".into(), statement); }
            }
            "poem" => {
                options.insert("currentIt".into(), json!(poem_it));
                options.insert("currentEn".into(), json!(text_of(&rows, "en").1));
                options.insert("sources".into(), json!(trimmed(&input.sources)));
                options.insert("direction".into(), json!(trimmed(&input.direction)));
                options.insert("otherOpenings".into(), json!(other_openings(&conn, &input.artwork_id)?));
            }
            _ => {
                let target = input.target_language.as_deref().filter(|l| language_code(l) && *l != "it").ok_or("invalid_language")?;
                options.insert("sourceLanguage".into(), json!("it"));
                options.insert("targetLanguage".into(), json!(target));
                options.insert("subtitle".into(), json!(subtitle_it));
                options.insert("poeticText".into(), json!(poem_it));
            }
        }
        (artwork, pictures, options)
    };
    // Encoding runs without holding the archive lock.
    let images = pictures.into_iter().map(|(path, kind, label)| Ok(json!({ "kind": kind, "label": label, "jpegBase64": picture(db, &path)? })))
        .collect::<Result<Vec<_>, String>>()?;
    Ok(json!({ "requestId": request_id, "operation": input.operation, "model": input.model, "effort": input.effort,
        "artwork": artwork, "images": images, "options": options }))
}

// ---------------------------------------------------------------------------------------------------------
// Runs

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Run {
    id: String, artwork_id: String, operation: String, model: String, effort: String, language: Option<String>,
    status: String, job_id: Option<String>, error_code: Option<String>, result: Option<Value>, cost_micro_usd: Option<i64>,
    usage: Option<Value>, review: String, applied: Option<Value>, created_at: String,
}

const RUN_COLUMNS: &str = "id,artwork_id,operation,model,effort,language,status,job_id,error_code,result_json,cost_microusd,usage_json,review,applied_json,created_at";

fn run_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<Run> {
    let json = |i: usize| -> rusqlite::Result<Option<Value>> { Ok(r.get::<_, Option<String>>(i)?.and_then(|s| serde_json::from_str(&s).ok())) };
    Ok(Run { id: r.get(0)?, artwork_id: r.get(1)?, operation: r.get(2)?, model: r.get(3)?, effort: r.get(4)?, language: r.get(5)?,
        status: r.get(6)?, job_id: r.get(7)?, error_code: r.get(8)?, result: json(9)?, cost_micro_usd: r.get(10)?,
        usage: json(11)?, review: r.get(12)?, applied: json(13)?, created_at: r.get(14)? })
}

fn run_by_id(conn: &Connection, id: &str) -> Result<Run, String> {
    conn.query_row(&format!("SELECT {RUN_COLUMNS} FROM artwork_ai_runs WHERE id=?1"), [id], run_row)
        .optional().map_err(err)?.ok_or_else(|| "run_not_found".to_string())
}

fn runs_of(conn: &Connection, artwork_id: &str) -> Result<Vec<Run>, String> {
    let mut statement = conn.prepare(&format!("SELECT {RUN_COLUMNS} FROM artwork_ai_runs WHERE artwork_id=?1 ORDER BY created_at DESC, id LIMIT 100")).map_err(err)?;
    let rows = statement.query_map([artwork_id], run_row).map_err(err)?.collect::<Result<_, _>>().map_err(err)?;
    Ok(rows)
}

fn create_run(conn: &Connection, id: &str, input: &StartInput) -> Result<(), String> {
    let now = Utc::now().to_rfc3339();
    let language = (input.operation == "translation").then(|| input.target_language.clone()).flatten();
    let auto=(input.operation=="analysis" && input.auto_apply).then(||json!({"autoApplyRequested":true,"assetTypes":input.asset_types}).to_string());
    conn.execute("INSERT INTO artwork_ai_runs(id,artwork_id,operation,model,effort,language,status,previous_json,created_at,updated_at) VALUES(?1,?2,?3,?4,?5,?6,'sending',?7,?8,?8)",
        params![id, input.artwork_id, input.operation, input.model, input.effort, language, auto, now]).map_err(err)?;
    Ok(())
}

fn set_state(conn: &Connection, run_id: &str, status: &str, error: Option<&str>) -> Result<(), String> {
    conn.execute("UPDATE artwork_ai_runs SET status=?2,error_code=?3,updated_at=?4 WHERE id=?1",
        params![run_id, status, error, Utc::now().to_rfc3339()]).map_err(err)?;
    Ok(())
}

/// Copies the service's job into the local run. A completed result is kept here even after the service drops it.
fn record_job(conn: &Connection, run_id: &str, job: &Value) -> Result<(), String> {
    let id = job.get("id").and_then(Value::as_str).filter(|s| Uuid::parse_str(s).is_ok()).ok_or("invalid_response")?;
    let status = match job.get("status").and_then(Value::as_str) {
        Some(s @ ("queued" | "running" | "completed")) => s,
        Some("failed" | "unknown") => "failed",
        _ => return Err("invalid_response".into()),
    };
    let result = job.get("result").filter(|v| v.is_object()).map(Value::to_string);
    // The list of recent jobs has no result; an explicitly absent result has expired and cannot be saved.
    let completed_without_result=status=="completed" && result.is_none();
    let mut status=if completed_without_result {if job.get("result").is_none(){"running"}else{"failed"}} else {status};
    let mut error=job.get("errorCode").and_then(Value::as_str).or_else(||(completed_without_result&&job.get("result").is_some()).then_some("result_expired"));
    let mut automatic=None;
    if status=="completed" && result.is_some() {
        let (operation,review,artwork,previous):(String,String,String,Option<String>)=conn.query_row(
            "SELECT operation,review,artwork_id,previous_json FROM artwork_ai_runs WHERE id=?1",[run_id],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?))).map_err(err)?;
        let marker=previous.and_then(|v|serde_json::from_str::<Value>(&v).ok());
        if operation=="analysis" && review=="pending" && marker.as_ref().and_then(|v|v.get("autoApplyRequested")).and_then(Value::as_bool)==Some(true) {
            let wanted=marker.as_ref().and_then(|v|v.get("assetTypes")).and_then(Value::as_array);
            let valid=numeric_id(conn,&artwork).ok().and_then(|artwork_id|
                analysis_validation::asset_types(&job["result"],id,artwork_id,wanted));
            match valid {
                Some(types)=>automatic=Some(json!({"assetTypes":types,"automatic":true,"origin":"studio","approvedAt":Utc::now().to_rfc3339()}).to_string()),
                None=>{status="failed";error=Some("invalid_model_output");}
            }
        }
    }
    let usage = job.get("usage").filter(|v| v.is_object()).map(Value::to_string);
    conn.execute("UPDATE artwork_ai_runs SET job_id=?2,status=?3,error_code=?4,result_json=COALESCE(?5,result_json),cost_microusd=?6,usage_json=?7,updated_at=?8,
        review=CASE WHEN ?9 IS NULL THEN review ELSE 'applied' END,applied_json=COALESCE(?9,applied_json),previous_json=CASE WHEN ?9 IS NULL THEN previous_json ELSE NULL END WHERE id=?1",
        params![run_id, id, status, error, result, job.get("costMicroUsd").and_then(Value::as_i64), usage, Utc::now().to_rfc3339(),automatic]).map_err(err)?;
    Ok(())
}

fn still_sending(created_at: &str) -> bool {
    chrono::DateTime::parse_from_rfc3339(created_at)
        .is_ok_and(|at| Utc::now().signed_duration_since(at).num_seconds() < (TIMEOUT.as_secs() as i64) + 30)
}

// ---------------------------------------------------------------------------------------------------------
// Review

#[derive(Deserialize, Debug, Default)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ApplyInput {
    #[serde(default)] title: Option<String>,
    #[serde(default)] subtitle: Option<String>,
    #[serde(default)] description: Option<String>,
    #[serde(default)] poetic_text: Option<String>,
    #[serde(default)] poem_it: Option<String>,
    #[serde(default)] poem_en: Option<String>,
    #[serde(default)] asset_types: Option<Vec<String>>,
}

fn bounded(value: &Option<String>, max: usize) -> Result<Option<String>, String> {
    let value = trimmed(value);
    if value.as_ref().is_some_and(|v| v.chars().count() > max) { return Err("text_too_long".into()); }
    Ok(value)
}

fn write_translation(conn: &Connection, artwork_id: &str, language: &str, title: Option<&str>, description: Option<&str>) -> Result<(), String> {
    if title.is_none() && description.is_none() { return Ok(()); }
    let now = Utc::now().to_rfc3339();
    if language == "en" {
        conn.execute("UPDATE artworks SET title_en=COALESCE(?2,title_en),description_en=COALESCE(?3,description_en),updated_at=?4 WHERE id=?1",
            params![artwork_id, title, description, now]).map_err(err)?;
        return crate::imported_details::sync_translations_from_artwork(conn, artwork_id);
    }
    conn.execute("INSERT INTO artwork_translations(artwork_id,language,title,description) VALUES(?1,?2,?3,?4)
        ON CONFLICT(artwork_id,language) DO UPDATE SET title=COALESCE(excluded.title,title),description=COALESCE(excluded.description,description)",
        params![artwork_id, language, title, description]).map_err(err)?;
    conn.execute("UPDATE artworks SET updated_at=?2 WHERE id=?1", params![artwork_id, now]).map_err(err)?;
    Ok(())
}

fn snapshot(conn: &Connection, artwork_id: &str, language: &str) -> Result<Value, String> {
    let f = facts(conn, artwork_id)?;
    let (title, description): (Option<String>, Option<String>) = if language == "en" { (f.title_en, f.description_en) } else {
        conn.query_row("SELECT title,description FROM artwork_translations WHERE artwork_id=?1 AND language=?2",
            params![artwork_id, language], |r| Ok((r.get(0)?, r.get(1)?))).optional().map_err(err)?.unwrap_or((None, None))
    };
    let (subtitle, poem) = text_of(&texts(conn, artwork_id)?, language);
    Ok(json!({ "language": language, "title": title, "description": description, "subtitle": subtitle, "poeticText": poem }))
}

/// Saves the reviewed result. Empty fields change nothing, and the previous values are kept with the run.
fn apply_run(db: &Database, run_id: &str, input: &ApplyInput) -> Result<Run, String> {
    let mut conn = db.conn.lock().map_err(err)?;
    let tx = conn.transaction().map_err(err)?;
    let run = run_by_id(&tx, run_id)?;
    if run.status != "completed" || run.result.is_none() { return Err("result_not_ready".into()); }
    if run.review != "pending" { return Err("already_reviewed".into()); }
    let id = run.artwork_id.as_str();
    let (applied, previous) = match run.operation.as_str() {
        "poem" => {
            let (it, en) = (bounded(&input.poem_it, 8000)?, bounded(&input.poem_en, 8000)?);
            if it.is_none() && en.is_none() { return Err("nothing_to_save".into()); }
            let previous = json!([snapshot(&tx, id, "it")?, snapshot(&tx, id, "en")?]);
            if let Some(v) = &it { write_text(&tx, id, "it", None, Some(Some(v.as_str())))?; }
            if let Some(v) = &en { write_text(&tx, id, "en", None, Some(Some(v.as_str())))?; }
            (json!({ "poemIt": it, "poemEn": en }), previous)
        }
        "translation" => {
            let language = run.language.as_deref().filter(|l| language_code(l)).ok_or("invalid_language")?;
            let title = bounded(&input.title, 240)?;
            let subtitle = bounded(&input.subtitle, 400)?;
            let description = bounded(&input.description, 40_000)?;
            let poem = bounded(&input.poetic_text, 8000)?;
            if title.is_none() && subtitle.is_none() && description.is_none() && poem.is_none() { return Err("nothing_to_save".into()); }
            let previous = snapshot(&tx, id, language)?;
            write_translation(&tx, id, language, title.as_deref(), description.as_deref())?;
            write_text(&tx, id, language, subtitle.as_deref().map(Some), poem.as_deref().map(Some))?;
            (json!({ "title": title, "subtitle": subtitle, "description": description, "poeticText": poem }), previous)
        }
        _ => {
            let assets = run.result.as_ref().and_then(|r| r.pointer("/record/assets")).and_then(Value::as_array).ok_or("invalid_response")?;
            let available: Vec<&str> = assets.iter().filter_map(|a| a.get("asset_type").and_then(Value::as_str)).collect();
            let chosen = input.asset_types.clone().unwrap_or_else(|| available.iter().map(|s| s.to_string()).collect());
            if chosen.is_empty() || chosen.iter().any(|t| !available.contains(&t.as_str())) { return Err("nothing_to_save".into()); }
            (json!({ "assetTypes": chosen }), Value::Null)
        }
    };
    tx.execute("UPDATE artwork_ai_runs SET review='applied',applied_json=?2,previous_json=?3,updated_at=?4 WHERE id=?1",
        params![run_id, applied.to_string(), (!previous.is_null()).then(|| previous.to_string()), Utc::now().to_rfc3339()]).map_err(err)?;
    let saved = run_by_id(&tx, run_id)?;
    tx.commit().map_err(err)?;
    Ok(saved)
}

/// The analysis record as one JSON line, in the Gestionale Opere format.
fn export_record(db: &Database, run_id: &str, destination: &std::path::Path) -> Result<(), String> {
    if !destination.extension().is_some_and(|e| e.eq_ignore_ascii_case("jsonl")) { return Err("invalid_destination".into()); }
    let run = run_by_id(&*db.conn.lock().map_err(err)?, run_id)?;
    let record = run.result.as_ref().and_then(|r| r.get("record")).filter(|r| r.is_object()).ok_or("result_not_ready")?;
    std::fs::write(destination, format!("{record}\n")).map_err(|_| "export_failed".to_string())
}

// ---------------------------------------------------------------------------------------------------------
// Commands

#[derive(Serialize)]
pub struct Status { state: &'static str, status: Option<Value> }

/// All experimental native operations require a fresh, affirmative grant for this session.
pub(crate) async fn require_ai_access(session: &AuctionSession) -> Result<(), String> {
    let revision = session.revision();
    let (status, body) = send(session, "GET", "/v1/status", None).await?;
    if !session.is_current(revision) { return Err("sign_in_required".into()); }
    if status != 200 || body.get("enabled").and_then(Value::as_bool) != Some(true) {
        return Err("ai_not_enabled".into());
    }
    Ok(())
}

#[tauri::command]
pub async fn ai_status(session: tauri::State<'_, AuctionSession>) -> Result<Status, String> {
    let revision = session.revision();
    let state = match send(&session, "GET", "/v1/status", None).await {
        Ok((200, body)) if session.is_current(revision) && body.get("enabled").and_then(Value::as_bool) == Some(true) => return Ok(Status { state: "ready", status: Some(body) }),
        Ok((401, _)) => "signed_out",
        Ok((403, _)) => "not_enabled",
        _ => "unavailable",
    };
    Ok(Status { state, status: None })
}

#[tauri::command]
pub async fn ai_usage(session: tauri::State<'_, AuctionSession>) -> Result<Value, String> {
    let (status, body) = send(&session, "GET", "/v1/usage", None).await?;
    if status == 200 { Ok(body) } else { Err(service_error(status, &body)) }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArtworkAi {
    texts: Vec<ArtworkText>, has_image: bool, detail_images: usize, has_interpretation: bool, runs: Vec<Run>,
}

fn artwork_ai(db: &Database, artwork_id: &str) -> Result<ArtworkAi, String> {
    let conn = db.conn.lock().map_err(err)?;
    let f = facts(&conn, artwork_id)?;
    Ok(ArtworkAi {
        texts: texts(&conn, artwork_id)?,
        has_image: f.image_path.is_some_and(|p| !p.is_empty()),
        detail_images: detail_paths(&conn, artwork_id)?.len().min(MAX_DETAILS),
        has_interpretation: interpretation(&conn, artwork_id)?.is_some(),
        runs: runs_of(&conn, artwork_id)?,
    })
}

#[tauri::command]
pub async fn ai_artwork(session: tauri::State<'_, AuctionSession>, db: tauri::State<'_, Database>, artwork_id: String) -> Result<ArtworkAi, String> {
    require_ai_access(&session).await?;
    artwork_ai(&db, &artwork_id)
}

#[tauri::command]
pub async fn ai_start(session: tauri::State<'_, AuctionSession>, db: tauri::State<'_, Database>, input: StartInput) -> Result<Run, String> {
    require_ai_access(&session).await?;
    let request_id = Uuid::new_v4().to_string();
    let body = build_request(&db, &input, &request_id)?;
    create_run(&*db.conn.lock().map_err(err)?, &request_id, &input)?;
    let answer = send(&session, "POST", "/v1/jobs", Some(&body)).await;
    let conn = db.conn.lock().map_err(err)?;
    match answer {
        Ok((200 | 202, response)) => {
            if record_job(&conn, &request_id, &response["job"]).is_err() { set_state(&conn, &request_id, "uncertain", Some("invalid_response"))?; }
        }
        // A refusal by the service itself: nothing was sent to OpenAI.
        Ok((status @ 400..=499, response)) => set_state(&conn, &request_id, "failed", Some(&service_error(status, &response)))?,
        Ok((503, response)) => set_state(&conn, &request_id, "failed", Some(&service_error(503, &response)))?,
        // The answer was lost: the next refresh asks the service whether it received the request.
        Ok(_) => set_state(&conn, &request_id, "uncertain", Some("network_unavailable"))?,
        Err(error) if error == "ai_unavailable" => set_state(&conn, &request_id, "failed", Some("ai_unavailable"))?,
        Err(_) => set_state(&conn, &request_id, "uncertain", Some("network_unavailable"))?,
    }
    run_by_id(&conn, &request_id)
}

#[tauri::command]
pub async fn ai_refresh(session: tauri::State<'_, AuctionSession>, db: tauri::State<'_, Database>, run_id: String) -> Result<Run, String> {
    require_ai_access(&session).await?;
    refresh_run(&session,&db,&run_id).await
}

async fn refresh_run(session:&AuctionSession,db:&Database,run_id:&str)->Result<Run,String>{
    let run = run_by_id(&*db.conn.lock().map_err(err)?, &run_id)?;
    if !["sending", "uncertain", "queued", "running"].contains(&run.status.as_str()) { return Ok(run); }
    let job_id = match run.job_id.clone() {
        Some(id) => id,
        None => {
            let (status, body) = send(session, "GET", "/v1/usage", None).await?;
            if status != 200 { return Err(service_error(status, &body)); }
            let found = body["recent"].as_array().and_then(|jobs| jobs.iter().find(|j| j["requestId"].as_str() == Some(run_id)));
            match found.and_then(|j| j["id"].as_str()) {
                Some(id) => id.to_string(),
                // A request still on its way has not been lost yet.
                None if run.status == "sending" && still_sending(&run.created_at) => return Ok(run),
                None => {
                    let conn = db.conn.lock().map_err(err)?;
                    set_state(&conn, &run_id, "failed", Some("not_received"))?;
                    return run_by_id(&conn, &run_id);
                }
            }
        }
    };
    if Uuid::parse_str(&job_id).is_err() { return Err("invalid_response".into()); }
    let (status, body) = send(session, "GET", &format!("/v1/jobs/{job_id}"), None).await?;
    let conn = db.conn.lock().map_err(err)?;
    match status {
        200 => record_job(&conn, &run_id, &body["job"])?,
        404 => set_state(&conn, &run_id, "failed", Some("job_not_found"))?,
        _ => return Err(service_error(status, &body)),
    }
    run_by_id(&conn, &run_id)
}

fn automatic_analysis_pending(conn:&Connection)->Result<Vec<String>,String>{
    let mut statement=conn.prepare("SELECT id FROM artwork_ai_runs WHERE operation='analysis' AND status IN ('sending','uncertain','queued','running') AND review='pending' AND json_valid(previous_json) AND json_type(previous_json,'$.autoApplyRequested')='true' ORDER BY created_at LIMIT 5").map_err(err)?;
    let rows=statement.query_map([],|row|row.get(0)).map_err(err)?;
    rows.collect::<Result<Vec<_>,_>>().map_err(err)
}

/// Continue explicitly requested automatic analyses while Studio is open, even if the dialog is closed.
pub(crate) fn start_automatic_analysis(app:tauri::AppHandle) {
    use tauri::Manager;
    std::thread::spawn(move||loop {
        let db=app.state::<Database>();
        let pending=(||->Result<Vec<String>,String>{
            let conn=db.conn.lock().map_err(err)?;
            automatic_analysis_pending(&conn)
        })().unwrap_or_default();
        if !pending.is_empty() {
            let session=app.state::<AuctionSession>();
            if tauri::async_runtime::block_on(require_ai_access(&session)).is_ok() {
                let mut failed=false;
                for id in pending {if tauri::async_runtime::block_on(refresh_run(&session,&db,&id)).is_err(){failed=true;}}
                std::thread::sleep(Duration::from_secs(if failed {30}else{3}));
                continue;
            }
            std::thread::sleep(Duration::from_secs(30));
        } else {std::thread::sleep(Duration::from_secs(3));}
    });
}

#[tauri::command]
pub async fn ai_apply(session: tauri::State<'_, AuctionSession>, db: tauri::State<'_, Database>, run_id: String, input: ApplyInput) -> Result<Run, String> {
    require_ai_access(&session).await?;
    apply_run(&db, &run_id, &input)
}

#[tauri::command]
pub async fn ai_discard(session: tauri::State<'_, AuctionSession>, db: tauri::State<'_, Database>, run_id: String) -> Result<Run, String> {
    require_ai_access(&session).await?;
    let conn = db.conn.lock().map_err(err)?;
    conn.execute("UPDATE artwork_ai_runs SET review='discarded',updated_at=?2 WHERE id=?1 AND review='pending'",
        params![run_id, Utc::now().to_rfc3339()]).map_err(err)?;
    run_by_id(&conn, &run_id)
}

/// Direct correction of a subtitle and poetic text, without any AI call.
#[tauri::command]
pub async fn ai_save_text(session: tauri::State<'_, AuctionSession>, db: tauri::State<'_, Database>, artwork_id: String, language: String, subtitle: Option<String>, poetic_text: Option<String>)
    -> Result<(), String> {
    require_ai_access(&session).await?;
    if !language_code(&language) { return Err("invalid_language".into()); }
    let subtitle = bounded(&subtitle, 400)?;
    let poem = bounded(&poetic_text, 8000)?;
    let mut conn = db.conn.lock().map_err(err)?;
    let tx = conn.transaction().map_err(err)?;
    facts(&tx, &artwork_id)?;
    write_text(&tx, &artwork_id, &language, Some(subtitle.as_deref()), Some(poem.as_deref()))?;
    tx.commit().map_err(err)
}

#[tauri::command]
pub async fn ai_export_analysis(session: tauri::State<'_, AuctionSession>, db: tauri::State<'_, Database>, run_id: String, destination: String) -> Result<(), String> {
    require_ai_access(&session).await?;
    export_record(&db, &run_id, std::path::Path::new(&destination))
}

#[cfg(test)]
#[path = "ai_studio_tests.rs"]
mod tests;
