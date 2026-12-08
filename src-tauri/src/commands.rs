use crate::{db::Database, models::*};
use base64::{engine::general_purpose::STANDARD, Engine};
use chrono::{Datelike, Local, NaiveDate, Utc};
use rusqlite::{params, Connection, OptionalExtension, Row};use std::{fs, path::Component};
use tauri::{Manager, State};
use uuid::Uuid;

fn err(e: impl std::fmt::Display) -> String { crate::util::friendly(e) }
fn now() -> String { Utc::now().to_rfc3339() }
pub(crate) fn clean(value: Option<String>, max: usize) -> Result<Option<String>, String> {
    match value {
        None => Ok(None),
        Some(v) if v.trim().is_empty() => Ok(None),
        Some(v) if v.chars().count() <= max => Ok(Some(v.trim().to_string())),
        Some(_) => Err(format!("Testo troppo lungo (massimo {max} caratteri)")),
    }
}
pub(crate) fn required(v: String, max: usize, label: &str) -> Result<String, String> {
    clean(Some(v), max)?.ok_or_else(|| format!("{label} obbligatorio"))
}
fn dim(value: Option<f64>) -> Result<Option<f64>, String> {
    if value.is_some_and(|v| !v.is_finite() || v <= 0.0 || v > 100_000.0) {
        return Err("Le dimensioni devono essere valori positivi validi".into());
    }
    Ok(value)
}
fn artwork_language(value: &str) -> Result<String, String> {
    let language = value.trim().to_ascii_lowercase();
    let mut parts = language.split('-');
    let first = parts.next().unwrap_or("");
    let valid_first = (matches!(first, "x" | "i") || (2..=8).contains(&first.len()))
        && first.bytes().all(|c| c.is_ascii_alphabetic());
    if language.len() > 63 || !valid_first || matches!(language.as_str(), "x" | "i")
        || !parts.all(|p| !p.is_empty() && p.len() <= 8 && p.bytes().all(|c| c.is_ascii_alphanumeric())) {
        return Err("Codice lingua non valido".into());
    }
    Ok(language)
}

fn normalize_translations(values: &[ArtworkTranslation]) -> Result<Vec<ArtworkTranslation>, String> {
    if values.len() > 100 { return Err("Sono consentite al massimo 100 lingue aggiuntive".into()); }
    let mut seen = std::collections::HashSet::new();
    let mut result = Vec::new();
    for value in values {
        let language = artwork_language(&value.language)?;
        if language == "en" { return Err("Usa i campi inglesi dedicati per la lingua en".into()); }
        if !seen.insert(language.clone()) { return Err("La stessa lingua è presente più volte".into()); }
        let title = clean(value.title.clone(), 240)?;
        let description = clean(value.description.clone(), 40_000)?;
        if title.is_some() || description.is_some() { result.push(ArtworkTranslation { language, title, description }); }
    }
    Ok(result)
}
fn replace_translations(conn: &Connection, artwork_id: &str, values: Option<&[ArtworkTranslation]>) -> Result<(), String> {
    let Some(values) = values else { return Ok(()); };
    conn.execute("DELETE FROM artwork_translations WHERE artwork_id=?1", [artwork_id]).map_err(err)?;
    for value in values {
        conn.execute("INSERT INTO artwork_translations(artwork_id,language,title,description) VALUES(?1,?2,?3,?4)",
            params![artwork_id,value.language,value.title,value.description]).map_err(err)?;
    }
    Ok(())
}

fn apply_artwork_text_edits(conn: &Connection, artwork_id: &str, edits: &[ArtworkTextEdit]) -> Result<(), String> {
    if edits.len() > 102 { return Err("Sono consentite al massimo 100 lingue aggiuntive".into()); }
    let mut seen = std::collections::HashSet::new();
    for edit in edits {
        let language = artwork_language(&edit.language)?;
        if !seen.insert(language.clone()) { return Err("La stessa lingua è presente più volte".into()); }
        let subtitle = edit.subtitle.as_ref().map(|value| clean(value.clone(), 400)).transpose()?;
        let poem = edit.poetic_text.as_ref().map(|value| clean(value.clone(), 8_000)).transpose()?;
        crate::ai_studio::write_text(conn, artwork_id, &language,
            subtitle.as_ref().map(|value| value.as_deref()), poem.as_ref().map(|value| value.as_deref()))?;
    }
    Ok(())
}

fn artwork_row(row: &Row<'_>) -> rusqlite::Result<Artwork> {
    let final_varnish = row.get(16)?;
    let framed = row.get(17)?;
    Ok(Artwork {
        is_sculpture: row.get(28)?,
        id: row.get(0)?, code: row.get(1)?, title: row.get(2)?, year: row.get(3)?,
        technique: row.get(4)?, support: row.get(5)?, width_cm: row.get(6)?,
        height_cm: row.get(7)?, depth_cm: row.get(8)?, description: row.get(9)?,
        location: row.get(10)?, status: row.get(11)?, image_path: row.get(12)?,
        created_at: row.get(13)?, updated_at: row.get(14)?,
        signed: row.get(15)?, final_varnish, framed,
        varnish_finish: if final_varnish { row.get(29)? } else { None },
        frame_details: if framed {
            ArtworkFrame {
                height_cm: row.get(30)?, width_cm: row.get(31)?, depth_cm: row.get(32)?,
                color: row.get(33)?, gilded: row.get(34)?,
            }
        } else {
            ArtworkFrame::default()
        },
        artist_coefficient_override: row.get(18)?, fixed_price_cents: row.get(19)?,
        source_status: row.get(20)?,
        local_status: row.get(21)?,
        title_en: row.get(22)?, description_en: row.get(23)?,
        translations: serde_json::from_str(&row.get::<_, String>(24)?).map_err(|e| rusqlite::Error::FromSqlConversionFailure(24, rusqlite::types::Type::Text, Box::new(e)))?,
        work_hours: row.get(25)?, hourly_rate_override_cents: row.get(26)?, price_method: row.get(27)?,
        original_language: row.get(35)?, technique_en: row.get(36)?, support_en: row.get(37)?,
    })
}
const ARTWORK_FIELDS: &str =
    "id,code,title,year,technique,support,width_cm,height_cm,depth_cm,description,location,status,image_path,created_at,updated_at,signed,final_varnish,framed,artist_coefficient_override,fixed_price_cents,(SELECT source_status FROM imported_artwork_details WHERE artwork_id=artworks.id),(SELECT local_status FROM imported_artwork_details WHERE artwork_id=artworks.id),title_en,description_en,COALESCE((SELECT json_group_array(json_object('language',t.language,'title',t.title,'description',t.description)) FROM artwork_translations t WHERE t.artwork_id=artworks.id),'[]'),work_hours,hourly_rate_override_cents,price_method,is_sculpture,varnish_finish,frame_height_cm,frame_width_cm,frame_depth_cm,frame_color,frame_gilded,original_language,technique_en,support_en";
pub(crate) fn artwork_by_id(conn: &Connection, id: &str) -> Result<Artwork, String> {
    conn.query_row(
        &format!("SELECT {ARTWORK_FIELDS} FROM artworks WHERE id=?1"),
        params![id], artwork_row,
    ).optional().map_err(err)?.ok_or_else(|| "Opera non trovata".to_string())
}
#[tauri::command]
pub fn list_artworks(db: State<'_, Database>) -> Result<Vec<Artwork>, String> {
    let conn = db.conn.lock().map_err(err)?;
    let mut statement = conn.prepare(&format!("SELECT {ARTWORK_FIELDS} FROM artworks ORDER BY updated_at DESC, title COLLATE NOCASE")).map_err(err)?;
    let items = statement.query_map([], artwork_row).map_err(err)?.collect::<Result<Vec<_>,_>>().map_err(err)?;
    Ok(items)
}
#[tauri::command]
pub fn get_artwork_texts(db: State<'_, Database>, artwork_id: String) -> Result<Vec<crate::ai_studio::ArtworkText>, String> {
    let conn = db.conn.lock().map_err(err)?;
    crate::ai_studio::texts(&conn, &artwork_id)
}

struct ArtworkFields {
    code: Option<String>, title: String, year: Option<String>, technique: Option<String>,
    support: Option<String>, width: Option<f64>, height: Option<f64>, depth: Option<f64>,
    description: Option<String>, title_en: Option<Option<String>>, description_en: Option<Option<String>>, translations: Option<Vec<ArtworkTranslation>>, location: Option<String>, status: String,
    original_language: Option<Option<String>>,
    technique_en: Option<Option<String>>, support_en: Option<Option<String>>,
    signed: bool, final_varnish: bool, framed: bool,
    varnish_finish: Option<Option<String>>,
    frame_details: Option<ArtworkFrame>,
    coefficient: Option<f64>, fixed_price: Option<i64>,
    work_hours: Option<f64>, hourly_rate: Option<i64>, price_method: Option<String>,
}
fn normalize_artwork(input: &ArtworkInput) -> Result<ArtworkFields, String> {
    if !["available", "reserved", "sold", "archived"].contains(&input.status.as_str()) {
        return Err("Stato opera non valido".into());
    }
    let varnish_finish = if input.final_varnish {
        match input.varnish_finish.as_ref() {
            Some(Some(finish)) if !matches!(finish.as_str(), "LUCIDA" | "OPACA" | "SATINATA") =>
                return Err("Tipo di vernice non valido".into()),
            finish => finish.cloned(),
        }
    } else {
        Some(None)
    };
    let frame_details = match (input.framed, input.frame_details.as_ref()) {
        (false, _) => Some(ArtworkFrame::default()),
        (true, Some(frame)) => Some(ArtworkFrame {
            height_cm: dim(frame.height_cm)?,
            width_cm: dim(frame.width_cm)?,
            depth_cm: dim(frame.depth_cm)?,
            color: clean(frame.color.clone(), 120)?,
            gilded: frame.gilded,
        }),
        (true, None) => None,
    };
    Ok(ArtworkFields {
        code: clean(input.code.clone(), 80)?,
        title: required(input.title.clone(), 240, "Titolo")?,
        year: clean(input.year.clone(), 40)?,
        technique: clean(input.technique.clone(), 300)?,
        support: clean(input.support.clone(), 300)?,
        width: dim(input.width_cm)?, height: dim(input.height_cm)?, depth: dim(input.depth_cm)?,
        description: clean(input.description.clone(), 40_000)?,
        title_en: input.title_en.as_ref().map(|value| clean(value.clone(), 240)).transpose()?,
        description_en: input.description_en.as_ref().map(|value| clean(value.clone(), 40_000)).transpose()?,
        original_language: input.original_language.as_ref()
            .map(|language| language.as_deref().map(artwork_language).transpose()).transpose()?,
        technique_en: input.technique_en.as_ref().map(|value| clean(value.clone(), 300)).transpose()?,
        support_en: input.support_en.as_ref().map(|value| clean(value.clone(), 300)).transpose()?,
        translations: input.translations.as_ref().map(|values| normalize_translations(values)).transpose()?,
        location: clean(input.location.clone(), 300)?,
        status: input.status.clone(),
        signed: input.signed, final_varnish: input.final_varnish, framed: input.framed,
        varnish_finish, frame_details,
        coefficient: match input.artist_coefficient_override {
            Some(c) if !c.is_finite() || c <= 0.0 || c > 100_000.0 => return Err("Il coefficiente dell'opera deve essere un numero positivo".into()),
            other => other,
        },
        fixed_price: match input.fixed_price_cents {
            Some(p) if !(0..=100_000_000_000).contains(&p) => return Err("Prezzo non valido".into()),
            other => other,
        },
        work_hours: match input.work_hours {
            Some(h) if !h.is_finite() || h <= 0.0 || h > crate::labor_time::MAX_HOURS => return Err("Le ore di lavoro devono essere un numero positivo".into()),
            other => other,
        },
        hourly_rate: match input.hourly_rate_override_cents {
            Some(r) if !(1..=crate::labor_time::MAX_HOURLY_RATE_CENTS).contains(&r) => return Err("Il valore di un'ora di lavoro deve essere maggiore di zero".into()),
            other => other,
        },
        price_method: match input.price_method.as_deref() {
            None => None,
            // A price set by hand or an own coefficient already says how the price is made.
            Some(crate::labor_time::METHOD_COEFFICIENT | crate::labor_time::METHOD_TIME)
                if input.fixed_price_cents.is_some() || input.artist_coefficient_override.is_some() => None,
            Some(m @ (crate::labor_time::METHOD_COEFFICIENT | crate::labor_time::METHOD_TIME)) => Some(m.to_string()),
            Some(_) => return Err("Metodo di calcolo del prezzo non valido".into()),
        },
    })
}
fn save_artwork_finishing(
    conn: &Connection,
    artwork_id: &str,
    varnish_finish: Option<&Option<String>>,
    frame_details: Option<&ArtworkFrame>,
) -> Result<(), String> {
    if let Some(finish) = varnish_finish {
        conn.execute(
            "UPDATE artworks SET varnish_finish=?2 WHERE id=?1 AND varnish_finish IS NOT ?2",
            params![artwork_id, finish],
        ).map_err(err)?;
    }
    if let Some(frame) = frame_details {
        conn.execute(
            "UPDATE artworks SET frame_height_cm=?2,frame_width_cm=?3,frame_depth_cm=?4,frame_color=?5,frame_gilded=?6
             WHERE id=?1 AND (frame_height_cm IS NOT ?2 OR frame_width_cm IS NOT ?3 OR frame_depth_cm IS NOT ?4
                             OR frame_color IS NOT ?5 OR frame_gilded IS NOT ?6)",
            params![artwork_id, frame.height_cm, frame.width_cm, frame.depth_cm, frame.color, frame.gilded],
        ).map_err(err)?;
    }
    Ok(())
}
fn code_in_use(conn: &Connection, code: &str, except_id: &str) -> Result<bool, String> {
    conn.query_row("SELECT EXISTS(SELECT 1 FROM artworks WHERE code=?1 COLLATE NOCASE AND id<>?2)",
        params![code, except_id], |r| r.get(0)).map_err(err)
}
fn save_artwork_core(db: &Database, input: ArtworkInput) -> Result<Artwork, String> {
    save_artwork_checked(db, input, None, None)
}
struct McpArtworkChange<'a> {
    request_id: &'a str,
    changes: &'a serde_json::Map<String, serde_json::Value>,
}
fn save_artwork_checked(db: &Database, input: ArtworkInput, expected_revision: Option<&str>,
    mcp: Option<McpArtworkChange<'_>>) -> Result<Artwork, String> {
    let fields = normalize_artwork(&input)?;
    let mut conn = db.conn.lock().map_err(err)?;
    let tx = conn.transaction().map_err(err)?;
    let editing = input.id.is_some();
    let id = input.id.unwrap_or_else(|| Uuid::new_v4().to_string());
    let existing: bool = tx.query_row("SELECT EXISTS(SELECT 1 FROM artworks WHERE id=?1)",params![id],|r|r.get(0)).map_err(err)?;
    if editing && !existing { return Err("Opera da modificare non trovata".into()); }
    let before = if existing { Some(artwork_by_id(&tx, &id)?) } else { None };
    if let Some(expected) = expected_revision {
        if before.as_ref().is_none_or(|artwork| artwork.updated_at != expected) {
            return Err("L'opera è cambiata dopo la proposta: rileggila e prepara una nuova richiesta".into());
        }
    }
    let old_status = before.as_ref().map(|artwork| artwork.status.clone());
    let sale_exists: bool = tx.query_row("SELECT EXISTS(SELECT 1 FROM sales WHERE artwork_id=?1 AND current_sale=1)",params![id],|r|r.get(0)).map_err(err)?;
    if fields.status == "sold" && !sale_exists { return Err("Registra una vendita per indicare l'opera come venduta".into()); }
    if fields.status != "sold" && sale_exists { return Err("L'opera ha una vendita registrata e deve restare venduta".into()); }
    let code = match fields.code {
        Some(code) => code,
        None if existing => artwork_by_id(&tx, &id)?.code,
        None => crate::archive_code::allocate(&tx, fields.year.as_deref())?,
    };
    if code_in_use(&tx, &code, &id)? { return Err("Esiste già un'opera con questo codice".into()); }
    let stamp = now();
    let (title, year, technique, support, description, location) =
        (fields.title, fields.year, fields.technique, fields.support, fields.description, fields.location);
    if existing {
        tx.execute("UPDATE artworks SET code=?2,title=?3,year=?4,technique=?5,support=?6,width_cm=?7,height_cm=?8,depth_cm=?9,description=?10,location=?11,status=?12,updated_at=?13,signed=?14,final_varnish=?15,framed=?16,artist_coefficient_override=?17,fixed_price_cents=?18,title_en=CASE WHEN ?19 THEN ?20 ELSE title_en END,description_en=CASE WHEN ?21 THEN ?22 ELSE description_en END,work_hours=?23,hourly_rate_override_cents=?24,price_method=?25,is_sculpture=COALESCE(?26,is_sculpture),
            original_language=CASE WHEN ?27 THEN ?28 ELSE original_language END,
            technique_en=CASE WHEN ?29 THEN ?30 ELSE technique_en END,
            support_en=CASE WHEN ?31 THEN ?32 ELSE support_en END WHERE id=?1",
            params![id,code,title,year,technique,support,fields.width,fields.height,fields.depth,description,location,fields.status,stamp,fields.signed,fields.final_varnish,fields.framed,fields.coefficient,fields.fixed_price,fields.title_en.is_some(),fields.title_en.as_ref().and_then(|v| v.as_deref()),fields.description_en.is_some(),fields.description_en.as_ref().and_then(|v| v.as_deref()),fields.work_hours,fields.hourly_rate,fields.price_method, input.is_sculpture,
                fields.original_language.is_some(), fields.original_language.flatten(),
                fields.technique_en.is_some(), fields.technique_en.flatten(),
                fields.support_en.is_some(), fields.support_en.flatten()]).map_err(err)?;
        if old_status.as_deref() != Some(fields.status.as_str()) {
            let local = match fields.status.as_str() { "available" => "DISPONIBILE", "reserved" => "RISERVATA", "sold" => "VENDUTA", _ => "ARCHIVIATA" };
            tx.execute("UPDATE imported_artwork_details SET local_status=?2 WHERE artwork_id=?1", params![id,local]).map_err(err)?;
        }
    } else {
        tx.execute("INSERT INTO artworks(id,code,title,year,technique,support,width_cm,height_cm,depth_cm,description,location,status,created_at,updated_at,signed,final_varnish,framed,artist_coefficient_override,fixed_price_cents,title_en,description_en,work_hours,hourly_rate_override_cents,price_method,is_sculpture,original_language,technique_en,support_en)
            VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?13,?14,?15,?16,?17,?18,?19,?20,?21,?22,?23,?24,?25,?26,?27)",
            params![id,code,title,year,technique,support,fields.width,fields.height,fields.depth,description,location,fields.status,stamp,fields.signed,fields.final_varnish,fields.framed,fields.coefficient,fields.fixed_price,fields.title_en.as_ref().and_then(|v| v.as_deref()),fields.description_en.as_ref().and_then(|v| v.as_deref()),fields.work_hours,fields.hourly_rate,fields.price_method, input.is_sculpture.unwrap_or(false),
                fields.original_language.flatten(), fields.technique_en.flatten(), fields.support_en.flatten()]).map_err(err)?;
    }
    save_artwork_finishing(&tx, &id, fields.varnish_finish.as_ref(), fields.frame_details.as_ref())?;
    replace_translations(&tx, &id, fields.translations.as_deref())?;
    crate::imported_details::sync_translations_from_artwork(&tx, &id)?;
    apply_artwork_text_edits(&tx, &id, &input.text_edits)?;
    let saved = artwork_by_id(&tx, &id)?;
    if let Some(mcp) = mcp {
        let before = before.as_ref().map(serde_json::to_value).transpose().map_err(err)?;
        let after = serde_json::to_value(&saved).map_err(err)?;
        let select = |value: &serde_json::Value| -> serde_json::Value {
            let mut selected = serde_json::Map::new();
            for key in mcp.changes.keys() {
                if let Some(field) = value.get(key) { selected.insert(key.clone(), field.clone()); }
            }
            selected.insert("code".into(), value["code"].clone());
            serde_json::Value::Object(selected)
        };
        let before_json = before.as_ref().map(|value| select(value).to_string());
        let after_json = select(&after).to_string();
        let result = serde_json::json!({"artwork_id": saved.id, "code": saved.code,
            "title": saved.title, "updated_at": saved.updated_at});
        tx.execute("INSERT INTO mcp_artwork_changes(request_id,operation,artwork_id,before_json,after_json,result_json,created_at)
                    VALUES(?1,?2,?3,?4,?5,?6,?7)",
            params![mcp.request_id, if existing { "update" } else { "create" }, id,
                before_json, after_json, result.to_string(), stamp]).map_err(err)?;
    }
    tx.commit().map_err(err)?;
    Ok(saved)
}
pub(crate) fn validate_mcp_artwork_changes(changes: &serde_json::Map<String, serde_json::Value>, create: bool)
    -> Result<(), String> {
    if changes.is_empty() { return Err("Indica almeno un campo da modificare".into()); }
    const ALLOWED: &[&str] = &["code", "title", "title_en", "description_en", "year", "technique",
        "support", "width_cm", "height_cm", "depth_cm", "description", "location", "status",
        "signed", "final_varnish", "framed", "artist_coefficient_override", "fixed_price_cents",
        "work_hours", "hourly_rate_override_cents", "price_method", "translations"];
    if changes.keys().any(|key| !ALLOWED.contains(&key.as_str())) {
        return Err("La richiesta contiene un campo opera non consentito".into());
    }
    if create && !changes.get("title").and_then(|v| v.as_str()).is_some_and(|s| !s.trim().is_empty()) {
        return Err("Il titolo della nuova opera è obbligatorio".into());
    }
    if serde_json::Value::Object(changes.clone()).to_string().len() > 64_000 {
        return Err("La richiesta supera la dimensione consentita".into());
    }
    Ok(())
}

pub(crate) fn apply_mcp_artwork(db: &Database, request_id: &str, artwork_id: Option<&str>,
    expected_revision: Option<&str>, changes: &serde_json::Map<String, serde_json::Value>)
    -> Result<serde_json::Value, String> {
    validate_mcp_artwork_changes(changes, artwork_id.is_none())?;
    let mut input = {
        let conn = db.conn.lock().map_err(err)?;
        let previous: Option<String> = conn.query_row("SELECT result_json FROM mcp_artwork_changes WHERE request_id=?1",
            [request_id], |r| r.get(0)).optional().map_err(err)?;
        if let Some(previous) = previous {
            return serde_json::from_str(&previous).map_err(err);
        }
        match artwork_id {
            Some(id) => {
                if expected_revision.is_none() { return Err("È necessaria la revisione dell'opera".into()); }
                serde_json::to_value(artwork_by_id(&conn, id)?).map_err(err)?
            },
            None => serde_json::json!({"title": "", "status": "available"}),
        }
    };
    let object = input.as_object_mut().ok_or("Dati opera non validi")?;
    for (key, value) in changes { object.insert(key.clone(), value.clone()); }
    let input: ArtworkInput = serde_json::from_value(input).map_err(|e| format!("Dati opera non validi: {e}"))?;
    save_artwork_checked(db, input, expected_revision,
        Some(McpArtworkChange { request_id, changes }))?;
    let conn = db.conn.lock().map_err(err)?;
    let result: String = conn.query_row("SELECT result_json FROM mcp_artwork_changes WHERE request_id=?1",
        [request_id], |r| r.get(0)).map_err(err)?;
    serde_json::from_str(&result).map_err(err)
}
/// Refuse a symlinked media directory before accessing local artwork files.
fn require_regular_media_dir(directory: &std::path::Path) -> Result<(), String> {
    let kind=fs::symlink_metadata(directory.join("media")).map_err(err)?.file_type();
    if !kind.is_dir() || kind.is_symlink() {
        return Err("La cartella media non è una directory locale regolare".into());
    }
    Ok(())
}
/// Write a picture into the media store (temporary file, then rename) and return its relative path.
/// The injected writer makes a short/disk-full write testable without filling an actual drive.
fn store_media_with_writer<F>(
    directory: &std::path::Path, bytes: &[u8], extension: &str, write: F,
) -> Result<String, String>
where
    F: FnOnce(&std::path::Path, &[u8]) -> std::io::Result<()>,
{
    require_regular_media_dir(directory)?;
    let name = format!("{}.{extension}", Uuid::new_v4());
    let relative = format!("media/{name}");
    let temporary = directory.join(format!("media/{name}.tmp"));
    // A failing fs::write may leave a partially written .tmp file behind.
    // Clean it even when the rename was never attempted, keeping backups tidy.
    if let Err(e) = write(temporary.as_path(), bytes) {
        let _ = fs::remove_file(&temporary);
        return Err(err(e));
    }
    if let Err(e) = fs::rename(&temporary, directory.join(&relative)) {
        let _ = fs::remove_file(&temporary);
        return Err(err(e));
    }
    Ok(relative)
}

pub(crate) fn store_media(directory: &std::path::Path, bytes: &[u8], extension: &str) -> Result<String, String> {
    store_media_with_writer(directory, bytes, extension, |path, data| fs::write(path, data))
}
/// Create an artwork with an automatic archive code, its photographs and an optional sale in
/// a single transaction. Every picture is validated before anything is written, and files
/// written during a failed attempt are removed, so nothing is left half-created.
fn create_artwork_full_core(db: &Database, input: NewArtworkInput) -> Result<Artwork, String> {
    if input.artwork.id.is_some() { return Err("Questa operazione crea una nuova opera".into()); }
    let mut fields = normalize_artwork(&input.artwork)?;
    // Pictures from disk are read and checked before anything is written.
    let load = |source: &crate::media::PhotoSource| -> Result<Option<(Vec<u8>, String)>, String> {
        match (&source.path, &source.media_id) {
            (Some(path), None) => {
                let bytes = read_image_file(path)?;
                image_type(&bytes).ok_or_else(|| "Sono consentite solo immagini JPEG, PNG e WebP".to_string())?;
                crate::imaging::dimensions(&bytes)?;
                if !source.operations.is_empty() { crate::imaging::validate(&source.operations)?; }
                let name = std::path::Path::new(path).file_name().and_then(|n| n.to_str()).unwrap_or("immagine").to_string();
                Ok(Some((bytes, name)))
            }
            (None, Some(_)) if source.operations.is_empty() => Ok(None),
            (None, Some(_)) => Err("Le modifiche si applicano alle fotografie da file: modifica prima l'immagine nel media center".into()),
            _ => Err("Fotografia non valida".into()),
        }
    };
    // Validate one at a time instead of holding the entire gallery in memory.
    for source in input.cover.iter().chain(input.gallery.iter()) { load(source)?; }
    let gallery_kinds = input.gallery.iter().map(|s| crate::gallery::normalize_kind(s.kind.as_deref())).collect::<Result<Vec<_>, _>>()?;
    match &input.sale {
        Some(sale) => {
            if sale.amount_cents <= 0 || sale.amount_cents > 100_000_000_000 { return Err("Importo non valido".into()); }
            if !canonical_date(&sale.sold_at) { return Err("Data di vendita non valida".into()); }
            fields.status = "sold".into();
        }
        None if fields.status == "sold" => return Err("Registra una vendita per indicare l'opera come venduta".into()),
        None => {}
    }
    let sale_notes = match &input.sale { Some(s) => clean(s.notes.clone(), 15_000)?, None => None };
    let new_collector = match &input.sale {
        Some(s) if s.collector_id.as_deref().is_none_or(|v| v.trim().is_empty()) =>
            Some(required(s.new_collector_name.clone().unwrap_or_default(), 240, "Nome del collezionista")?),
        _ => None,
    };

    // The (possibly large) RAW file is copied before the archive is locked.
    let staged_raw = input.raw_path.as_ref()
        .map(|path| crate::raw_files::stage(&db.directory, std::path::Path::new(path), crate::raw_files::MAX_RAW_BYTES))
        .transpose()?;
    let outcome = (|| -> Result<Artwork, String> {
        let mut conn = db.conn.lock().map_err(err)?;
        // Files created by a failed attempt are the ones that were not there before.
        let existing: std::collections::HashSet<std::ffi::OsString> = fs::read_dir(db.directory.join("media"))
            .map(|entries| entries.flatten().map(|e| e.file_name()).collect()).unwrap_or_default();
        let attempt = (|| -> Result<Artwork, String> {
        let tx = conn.transaction().map_err(err)?;
        let id = Uuid::new_v4().to_string();
        let code = match fields.code.clone() {
            Some(code) => code,
            None => crate::archive_code::allocate(&tx, fields.year.as_deref())?,
        };
        if code_in_use(&tx, &code, &id)? { return Err("Esiste già un'opera con questo codice".into()); }
        let mut cover_ref: Option<(String, String)> = None;
        if let Some(source) = &input.cover {
            let loaded = load(source)?;
            cover_ref = Some(crate::media::materialize(&tx, &db.directory, source, loaded.as_ref().map(|(b, _)| b.as_slice()), loaded.as_ref().map(|(_, n)| n.as_str()).unwrap_or("immagine"))?);
        }
        let stamp = now();
        tx.execute("INSERT INTO artworks(id,code,title,year,technique,support,width_cm,height_cm,depth_cm,description,location,status,image_path,image_media_id,created_at,updated_at,signed,final_varnish,framed,artist_coefficient_override,fixed_price_cents,title_en,description_en,work_hours,hourly_rate_override_cents,price_method,is_sculpture,original_language,technique_en,support_en)
            VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?15,?16,?17,?18,?19,?20,?21,?22,?23,?24,?25,?26,?27,?28,?29)",
            params![id, code, fields.title, fields.year, fields.technique, fields.support, fields.width, fields.height,
                fields.depth, fields.description, fields.location, fields.status,
                cover_ref.as_ref().map(|r| r.1.clone()), cover_ref.as_ref().map(|r| r.0.clone()), stamp,
                fields.signed, fields.final_varnish, fields.framed, fields.coefficient, fields.fixed_price, fields.title_en.as_ref().and_then(|v| v.as_deref()), fields.description_en.as_ref().and_then(|v| v.as_deref()), fields.work_hours, fields.hourly_rate, fields.price_method, input.artwork.is_sculpture.unwrap_or(false),
                fields.original_language.as_ref().and_then(|value| value.as_deref()),
                fields.technique_en.as_ref().and_then(|value| value.as_deref()),
                fields.support_en.as_ref().and_then(|value| value.as_deref())]).map_err(err)?;
        save_artwork_finishing(&tx, &id, fields.varnish_finish.as_ref(), fields.frame_details.as_ref())?;
        replace_translations(&tx, &id, fields.translations.as_deref())?;
        apply_artwork_text_edits(&tx, &id, &input.artwork.text_edits)?;
        for (position, source) in input.gallery.iter().enumerate() {
            let loaded = load(source)?;
            let (media_id, relative) = crate::media::materialize(&tx, &db.directory, source, loaded.as_ref().map(|(b, _)| b.as_slice()), loaded.as_ref().map(|(_, n)| n.as_str()).unwrap_or("immagine"))?;
            tx.execute("INSERT INTO artwork_images(id,artwork_id,image_path,caption,created_at,sort_order,media_id,kind) VALUES(?1,?2,?3,NULL,?4,?5,?6,?7)",
                params![Uuid::new_v4().to_string(), id, relative, stamp, position as i64 + 1, media_id, gallery_kinds[position]]).map_err(err)?;
        }
        if let Some(sale) = &input.sale {
            let collector_id = match &new_collector {
                Some(name) => {
                    let collector_id = Uuid::new_v4().to_string();
                    tx.execute("INSERT INTO collectors(id,name,first_name,created_at,updated_at) VALUES(?1,?2,?2,?3,?3)",
                        params![collector_id, name, stamp]).map_err(err)?;
                    collector_id
                }
                None => sale.collector_id.clone().unwrap_or_default(),
            };
            let sale_id = Uuid::new_v4().to_string();
            tx.execute("INSERT INTO sales(id,artwork_id,collector_id,amount_cents,currency,sold_at,notes,created_at) VALUES(?1,?2,?3,?4,'EUR',?5,?6,?7)",
                params![sale_id, id, collector_id, sale.amount_cents, sale.sold_at, sale_notes, stamp])
                .map_err(|_| "Vendita non registrata: verifica il collezionista scelto".to_string())?;
            crate::finance::attach_sale_finances(&tx, &sale_id, sale.amount_cents, sale.tax_cents, sale.shipping_cents)?;
            if let Some(payment) = &sale.payment { crate::installments::apply_payment(&tx, &sale_id, sale.amount_cents, payment)?; }
        }
        if let Some(staged) = &staged_raw { crate::raw_files::link(&tx, &id, staged)?; }
        let saved = artwork_by_id(&tx, &id)?;
        tx.commit().map_err(err)?;
        Ok(saved)
        })();
        if attempt.is_err() {
            if let Ok(entries) = fs::read_dir(db.directory.join("media")) {
                for entry in entries.flatten() {
                    if !existing.contains(&entry.file_name()) && staged_raw.as_ref().is_none_or(|s| !s.relative.ends_with(&*entry.file_name().to_string_lossy())) {
                        let _ = fs::remove_file(entry.path());
                    }
                }
            }
        }
        attempt
    })();
    if outcome.is_err() { if let Some(staged) = &staged_raw { staged.discard(); } }
    outcome
}
#[tauri::command]
pub async fn create_artwork_full(app: tauri::AppHandle, input: NewArtworkInput) -> Result<Artwork, String> {
    // Off the UI thread: copying a large RAW file can take a moment.
    tauri::async_runtime::spawn_blocking(move || {
        let db = app.state::<Database>();
        create_artwork_full_core(&db, input)
    }).await.map_err(err)?
}
#[tauri::command]
pub fn save_artwork(db: State<'_, Database>, input: ArtworkInput) -> Result<Artwork, String> {
    save_artwork_core(&db, input)
}
#[tauri::command]
pub fn delete_artwork(db: State<'_, Database>, id: String, cascade: Option<bool>, expected_revision: String) -> Result<(), String> {
    delete_artwork_checked(&db, &id, cascade.unwrap_or(false), Some(&expected_revision))
}
/// With `cascade` the certificates and the sale of the artwork (receipts and attached documents included) are
/// deleted with it; without it an artwork that has any of them is refused.
pub(crate) fn delete_artwork_core(db: &Database, id: &str, cascade: bool) -> Result<(), String> {
    delete_artwork_checked(db, id, cascade, None)
}
pub(crate) fn delete_artwork_checked(db: &Database, id: &str, cascade: bool, expected: Option<&str>) -> Result<(), String> {
    let mut conn = db.conn.lock().map_err(err)?;
    let id = id.to_string();
    // Keep the media references, cascading DELETE and final-state check in one
    // transaction. Imported archives may have SQLite triggers that ignore or
    // undo a DELETE without reporting an SQL error.
    let tx = conn.transaction().map_err(err)?;
    let old_image = artwork_by_id(&tx, &id)?.image_path;
    let raw_path: Option<String> = tx.query_row("SELECT media_path FROM artwork_raw_files WHERE artwork_id=?1", params![id], |r| r.get(0)).optional().map_err(err)?;
    let gallery_paths: Vec<String> = {
        let mut statement = tx.prepare("SELECT image_path FROM artwork_images WHERE artwork_id=?1").map_err(err)?;
        let paths = statement.query_map(params![id], |r| r.get(0)).map_err(err)?
            .collect::<Result<Vec<_>,_>>().map_err(err)?;
        paths
    };
    // Do not delete DB rows if a swapped media directory could redirect cleanup.
    let impact = crate::cascade::artwork_impact(&tx, &id)?;
    crate::cascade::verify_revision(&impact, expected)?;
    if !impact.is_empty() && !cascade {
        return Err("Non puoi eliminare un'opera collegata a vendite o certificati".into());
    }
    if old_image.is_some() || raw_path.is_some() || !gallery_paths.is_empty() || impact.attachments > 0 || !impact.certificates.is_empty() {
        require_regular_media_dir(&db.directory)?;
    }
    let mut leftovers = crate::cascade::remove_sales(&tx, "artwork_id", &id)?;
    leftovers.extend(crate::cascade::remove_certificates(&tx, &id)?);
    let affected = tx.execute("DELETE FROM artworks WHERE id=?1", params![id])
        .map_err(|_| "Non puoi eliminare un'opera collegata a vendite o certificati".to_string())?;
    if affected != 1 {
        return Err("Opera non eliminata: verifica l'archivio SQLite".into());
    }
    let still_exists: bool = tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM artworks WHERE id=?1)", params![id], |row| row.get(0),
    ).map_err(err)?;
    if still_exists {
        // Also roll back the cascaded deletion of gallery and RAW references.
        return Err("Opera non eliminata completamente: verifica l'archivio SQLite".into());
    }
    tx.commit().map_err(err)?;
    // Never unlink local files until the row deletion has actually committed.
    if let Some(path) = raw_path { crate::raw_files::remove_file(&db.directory, &path); }
    if let Some(path) = old_image { crate::media::remove_file_unless_catalogued(&conn, &db.directory, &path); }
    for path in gallery_paths { crate::media::remove_file_unless_catalogued(&conn, &db.directory, &path); }
    crate::cascade::clean_files(&conn, db, &leftovers);
    Ok(())
}

fn sale_row(row: &Row<'_>) -> rusqlite::Result<Sale> {
    Ok(Sale { id:row.get(0)?, artwork_id:row.get(1)?, collector_id:row.get(2)?,
        amount_cents:row.get(3)?,currency:row.get(4)?,sold_at:row.get(5)?, notes:row.get(6)?,
        artwork_title:row.get(7)?,collector_name:row.get(8)?,created_at:row.get(9)?,current_sale:row.get(10)?,
        imported_source_id:row.get(11)?,occurred_at:row.get(12)?,time_known:row.get(13)?,payment_method:row.get(14)?,channel:row.get(15)?,campaign:row.get(16)?,tax_cents:row.get(17)?,shipping_cents:row.get(18)? })
}
#[tauri::command]
pub fn list_sales(db: State<'_, Database>) -> Result<Vec<Sale>, String> {
    let conn=db.conn.lock().map_err(err)?;
    let mut statement=conn.prepare("SELECT s.id,s.artwork_id,s.collector_id,s.amount_cents,s.currency,s.sold_at,s.notes,a.title,c.name,s.created_at,
        s.current_sale,CASE WHEN d.source='gestionale-opere' THEN d.source_id END,d.occurred_at,d.time_known,d.payment_method,d.channel,d.campaign,f.tax_cents,f.shipping_cents
        FROM sales s JOIN artworks a ON a.id=s.artwork_id LEFT JOIN collectors c ON c.id=s.collector_id
        LEFT JOIN sale_finances f ON f.sale_id=s.id LEFT JOIN sale_import_details d ON d.sale_id=s.id ORDER BY s.sold_at DESC, s.created_at DESC").map_err(err)?;
    let items = statement.query_map([], sale_row).map_err(err)?.collect::<Result<Vec<_>,_>>().map_err(err)?;
    Ok(items)
}
// Dates are stored as text and sorted/grouped lexicographically: accept only canonical YYYY-MM-DD.
pub(crate) fn canonical_date(value: &str) -> bool {
    NaiveDate::parse_from_str(value, "%Y-%m-%d")
        .map(|d| d.format("%Y-%m-%d").to_string() == value)
        .unwrap_or(false)
}
#[tauri::command]
pub fn record_sale(db: State<'_, Database>, input: SaleInput) -> Result<(), String> {
    record_sale_core(&db, input)
}
fn record_sale_core(db: &Database, input: SaleInput) -> Result<(), String> {
    record_sale_checked(db,input,None,None,None)
}
fn record_sale_checked(db: &Database, input: SaleInput, expected_revision: Option<&str>,
    expected_collector_revision: Option<&str>,
    mcp: Option<(&str, &serde_json::Map<String, serde_json::Value>)>) -> Result<(), String> {
    if input.amount_cents<=0 || input.amount_cents>100_000_000_000 { return Err("Importo non valido".into()); }
    if !canonical_date(&input.sold_at) { return Err("Data di vendita non valida".into()); }
    let notes=clean(input.notes,15_000)?;
    let payment_method=clean(input.payment_method,240)?;
    let channel=clean(input.channel,240)?;
    let campaign=clean(input.campaign,240)?;
    let mut conn=db.conn.lock().map_err(err)?;
    let tx=conn.transaction().map_err(err)?;
    let artwork:Option<(String,String)>=tx.query_row("SELECT status,updated_at FROM artworks WHERE id=?1",params![input.artwork_id],|r|Ok((r.get(0)?,r.get(1)?))).optional().map_err(err)?;
    let (status,revision)=artwork.ok_or_else(||"Opera non trovata".to_string())?;
    if expected_revision.is_some_and(|expected| expected != revision) {
        return Err("L'opera è cambiata dopo la proposta: rileggila e prepara una nuova richiesta".into());
    }
    if let Some(expected)=expected_collector_revision {
        let current:Option<String>=tx.query_row("SELECT updated_at FROM collectors WHERE id=?1",[&input.collector_id],|r|r.get(0))
            .optional().map_err(err)?;
        if current.as_deref()!=Some(expected) {
            return Err("Il collezionista è cambiato dopo la proposta: rileggilo e prepara una nuova richiesta".into());
        }
    }
    if status=="sold" || status=="archived" { return Err("Quest'opera non è disponibile per una vendita".into()); }
    tx.execute("UPDATE sales SET current_sale=0 WHERE artwork_id=?1 AND current_sale=1",params![input.artwork_id]).map_err(err)?;
    let sale_id=Uuid::new_v4().to_string();
    tx.execute("INSERT INTO sales(id,artwork_id,collector_id,amount_cents,currency,sold_at,notes,created_at) VALUES(?1,?2,?3,?4,'EUR',?5,?6,?7)",
        params![sale_id, input.artwork_id, input.collector_id,input.amount_cents,input.sold_at,notes,now()])
        .map_err(|_|"Vendita non registrata: verifica cliente, opera e vendite esistenti".to_string())?;
    crate::finance::attach_sale_finances(&tx,&sale_id,input.amount_cents,input.tax_cents,input.shipping_cents)?;
    tx.execute("INSERT INTO sale_import_details(sale_id,source,source_owner,source_id,occurred_at,time_known,payment_method,channel,campaign) VALUES(?1,'studio','local',?1,?2,0,?3,?4,?5)",
        params![sale_id,format!("{}T00:00:00",input.sold_at),payment_method,channel,campaign]).map_err(err)?;
    if let Some(payment)=&input.payment { crate::installments::apply_payment(&tx,&sale_id,input.amount_cents,payment)?; }
    tx.execute("UPDATE artworks SET status='sold',updated_at=?2 WHERE id=?1",params![input.artwork_id,now()]).map_err(err)?;
    if let Some((request_id,changes))=mcp {
        let mut after=changes.clone();
        after.insert("artwork_id".into(),serde_json::json!(input.artwork_id));
        let result=serde_json::json!({"sale_id":sale_id,"artwork_id":input.artwork_id,
            "collector_id":input.collector_id,"amount_cents":input.amount_cents,"sold_at":input.sold_at});
        crate::mcp_audit::record(&tx,request_id,"sale","create",&sale_id,None,
            &serde_json::Value::Object(after),&result)?;
    }
    tx.commit().map_err(err)
}

pub(crate) fn apply_mcp_sale(db: &Database, request_id: &str, artwork_id: &str, expected: &str,
    changes: &serde_json::Map<String, serde_json::Value>) -> Result<serde_json::Value,String> {
    const ALLOWED: &[&str] = &["collector_id","collector_revision","amount_cents","sold_at","tax_cents","shipping_cents","payment_method","channel","campaign"];
    if changes.keys().any(|key| !ALLOWED.contains(&key.as_str())) || changes.is_empty() {
        return Err("La richiesta contiene campi vendita non consentiti".into());
    }
    {
        let conn=db.conn.lock().map_err(err)?;
        if let Some(previous)=crate::mcp_audit::previous(&conn,request_id)? { return Ok(previous); }
    }
    let mut fields=changes.clone();
    let collector_revision=fields.remove("collector_revision").and_then(|v|v.as_str().map(str::to_string))
        .filter(|s|!s.trim().is_empty()).ok_or("Indica la revisione del collezionista")?;
    fields.insert("artwork_id".into(),serde_json::json!(artwork_id));
    let input: SaleInput=serde_json::from_value(serde_json::Value::Object(fields)).map_err(|e|format!("Dati vendita non validi: {e}"))?;
    record_sale_checked(db,input,Some(expected),Some(&collector_revision),Some((request_id,changes)))?;
    let conn=db.conn.lock().map_err(err)?;
    crate::mcp_audit::previous(&conn,request_id)?.ok_or_else(||"Cronologia MCP non disponibile".into())
}
#[tauri::command]
pub fn delete_sale(db: State<'_, Database>, id: String) -> Result<(), String> {
    delete_sale_core(&db, &id)
}
fn delete_sale_core(db: &Database, id: &str) -> Result<(), String> {
    let mut conn=db.conn.lock().map_err(err)?;
    let tx=conn.transaction().map_err(err)?;
    let sale:Option<(String,bool)>=tx.query_row("SELECT artwork_id,current_sale FROM sales WHERE id=?1",params![id],|r|Ok((r.get(0)?,r.get(1)?))).optional().map_err(err)?;
    let (artwork,current)=sale.ok_or_else(||"Vendita non trovata".to_string())?;
    // Registered collections are financial records: never cascade-hide them behind a raw FK error.
    let receipts:i64=tx.query_row("SELECT count(*) FROM sale_receipts WHERE sale_id=?1",params![id],|r|r.get(0)).map_err(err)?;
    if receipts>0 {
        return Err("La vendita ha incassi registrati: elimina prima gli incassi (e i relativi allegati)".into());
    }
    tx.execute("DELETE FROM sales WHERE id=?1",params![id]).map_err(err)?;
    if current {tx.execute("UPDATE artworks SET status='available',updated_at=?2 WHERE id=?1 AND status='sold'",params![artwork,now()]).map_err(err)?;}
    tx.commit().map_err(err)
}
fn certificate_row(row: &Row<'_>) -> rusqlite::Result<Certificate> {
    Ok(Certificate { id:row.get(0)?,artwork_id:row.get(1)?,serial:row.get(2)?,issued_at:row.get(3)?,
        artist_name:row.get(4)?,collector_name:row.get(5)?,notes:row.get(6)?,
        snapshot_json:row.get(7)?,artwork_title:row.get(8)?,created_at:row.get(9)?,
        language:row.get(10)?,issued_place:row.get(11)?,declarant_name:row.get(12)?,
        imported_source_id:row.get(13)?,original_pdf_available:row.get(14)?,public_verification:row.get(15)?,imported_status:row.get(16)? })
}
#[tauri::command]
pub fn list_certificates(db: State<'_, Database>) -> Result<Vec<Certificate>, String> {
    let conn=db.conn.lock().map_err(err)?;
    let mut statement=conn.prepare("SELECT c.id,c.artwork_id,COALESCE(x.serial,c.serial),COALESCE(x.issued_at,c.issued_at),COALESCE(x.artist_name,c.artist_name),CASE WHEN x.certificate_id IS NULL THEN c.collector_name ELSE x.collector_name END,CASE WHEN x.certificate_id IS NULL THEN c.notes ELSE x.notes END,COALESCE(x.snapshot_json,c.snapshot_json),a.title,c.created_at,COALESCE(x.language,c.language),CASE WHEN x.certificate_id IS NULL THEN c.issued_place ELSE x.issued_place END,c.declarant_name,
        l.source_id, h.original_pdf IS NOT NULL, COALESCE(json_extract(h.payload_json,'$.certificate.verifica_pubblica_attiva'),0), json_extract(h.payload_json,'$.certificate.stato')
        FROM certificates c JOIN artworks a ON a.id=c.artwork_id
        LEFT JOIN certificate_import_sources l ON l.certificate_id=c.id
        LEFT JOIN certificate_local_corrections x ON x.certificate_id=c.id
        LEFT JOIN imported_business_history h ON h.source=l.source AND h.source_owner=l.source_owner AND h.source_id=l.source_id AND h.kind='certificate'
        ORDER BY COALESCE(x.issued_at,c.issued_at) DESC,c.created_at DESC").map_err(err)?;
    let items = statement.query_map([], certificate_row).map_err(err)?.collect::<Result<Vec<_>,_>>().map_err(err)?;
    Ok(items)
}
#[tauri::command]
pub fn issue_certificate(db: State<'_, Database>, input: CertificateInput) -> Result<Certificate, String> {
    issue_certificate_core(&db, input)
}
fn issue_certificate_core(db: &Database, input: CertificateInput) -> Result<Certificate, String> {
    issue_certificate_checked(db,input,None,None,None)
}
fn issue_certificate_checked(db: &Database, input: CertificateInput, expected_revision: Option<&str>,
    mcp: Option<(&str, &serde_json::Map<String, serde_json::Value>)>, expected_artist: Option<Option<&str>>) -> Result<Certificate, String> {
    let collector_name=clean(input.collector_name,240)?;
    let notes=clean(input.notes,10_000)?;
    let place=clean(input.place,240)?;
    let materials=clean(input.materials,2000)?;
    let artwork_type=clean(input.artwork_type,255)?;
    let signature_position=clean(input.signature_position,255)?;
    let language=match input.language.as_deref().map(str::trim).filter(|l| !l.is_empty()).unwrap_or("it") {
        l @ ("it"|"en"|"bilingual") => l.to_string(),
        _ => return Err("Lingua del certificato non valida".into()),
    };
    let typed_artist=clean(input.artist_name,240)?;
    let mut conn=db.conn.lock().map_err(err)?;
    let tx=conn.transaction().map_err(err)?;
    // The names are set once in the settings; a name given explicitly wins. The certificate shows the
    // stage name when there is one, while the declaration is signed with the full name.
    let (stored_name,stored_alias):(Option<String>,Option<String>)=tx.query_row(
        "SELECT artist_name,artist_alias FROM studio_settings WHERE singleton=1",[],|r|Ok((r.get(0)?,r.get(1)?))).map_err(err)?;
    let (artist_name,declarant_name)=match typed_artist {
        Some(name)=>(name.clone(),Some(name)),
        None=>{
            let display=stored_alias.clone().or_else(||stored_name.clone())
                .ok_or_else(||"Imposta il nome dell'artista in Impostazioni prima di emettere un certificato".to_string())?;
            (display,stored_name.or(stored_alias))
        }
    };
    if expected_artist.is_some_and(|expected|expected!=Some(artist_name.as_str())) {
        return Err("Il nome dell'artista è cambiato: controlla di nuovo la richiesta".into());
    }
    let artwork=artwork_by_id(&tx,&input.artwork_id)?;
    if expected_revision.is_some_and(|expected| expected != artwork.updated_at) {
        return Err("L'opera è cambiata dopo la proposta: rileggila e prepara una nuova richiesta".into());
    }
    let mut snapshot=serde_json::to_value(&artwork).map_err(err)?;
    let fields=snapshot.as_object_mut().ok_or("Dati opera non validi")?;
    fields.insert("materials".into(),serde_json::json!(materials));
    let artwork_type = artwork_type.or_else(|| artwork.is_sculpture.then(|| {
        String::from(if language == "en" { "Sculpture" } else { "Scultura" })
    }));
    fields.insert("artwork_type".into(),serde_json::json!(artwork_type));
    fields.insert("signature_position".into(),serde_json::json!(signature_position));
    // Work time and its value are private studio economics, not certificate data.
    for private in ["work_hours", "hourly_rate_override_cents", "price_method"] { fields.remove(private); }
    let snapshot_json=serde_json::to_string(&snapshot).map_err(err)?;
    // Check both the frozen serial and the current correction. Imported records
    // do not advance this counter; keep allocation and issue in one transaction.
    let mut number:i64=tx.query_row("SELECT last_number FROM certificate_counter WHERE singleton=1",[],|r|r.get(0)).map_err(err)?;
    // Use the artist's local calendar, including on New Year's Eve.
    let today=Local::now();
    let serial=loop {
        number=number.checked_add(1).ok_or("Numerazione certificati esaurita")?;
        let candidate=format!("RS-{}-{number:06}",today.year());
        let taken:bool=tx.query_row("SELECT EXISTS(SELECT 1 FROM certificates WHERE serial=?1 COLLATE NOCASE UNION ALL SELECT 1 FROM certificate_local_corrections WHERE serial=?1 COLLATE NOCASE)",params![candidate],|r|r.get(0)).map_err(err)?;
        if !taken { break candidate; }
    };
    tx.execute("UPDATE certificate_counter SET last_number=?1 WHERE singleton=1",params![number]).map_err(err)?;
    let id=Uuid::new_v4().to_string();
    let stamp=now();
    let issued_at=today.format("%Y-%m-%d").to_string();
    tx.execute("INSERT INTO certificates(id,artwork_id,serial,issued_at,artist_name,collector_name,notes,snapshot_json,created_at,language,issued_place,declarant_name)
        VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12)",
        params![id,input.artwork_id,serial,issued_at,artist_name,collector_name,notes,snapshot_json,stamp,language,place,declarant_name]).map_err(err)?;
    if let Some(tenant)=input.site_tenant_id.as_deref(){crate::site_certificates::prepare(&tx,&id,tenant)?;}
    let cert=tx.query_row("SELECT c.id,c.artwork_id,c.serial,c.issued_at,c.artist_name,c.collector_name,c.notes,c.snapshot_json,a.title,c.created_at,c.language,c.issued_place,c.declarant_name,NULL,0,0,NULL FROM certificates c JOIN artworks a ON a.id=c.artwork_id WHERE c.id=?1",
        params![id],certificate_row).map_err(err)?;
    if let Some((request_id,changes))=mcp {
        let mut after=changes.clone();
        after.insert("artwork_id".into(),serde_json::json!(input.artwork_id));
        let result=serde_json::json!({"certificate_id":cert.id,"artwork_id":cert.artwork_id,
            "serial":cert.serial,"issued_at":cert.issued_at});
        crate::mcp_audit::record(&tx,request_id,"certificate","issue",&id,None,
            &serde_json::Value::Object(after),&result)?;
    }
    tx.commit().map_err(err)?;
    Ok(cert)
}

pub(crate) fn apply_mcp_certificate(db: &Database, request_id: &str, artwork_id: &str, expected: &str,
    changes: &serde_json::Map<String, serde_json::Value>, expected_artist: Option<Option<&str>>) -> Result<serde_json::Value,String> {
    const ALLOWED: &[&str] = &["artist_name","collector_name","notes","language","place","materials","artwork_type","signature_position"];
    if changes.keys().any(|key| !ALLOWED.contains(&key.as_str())) {
        return Err("La richiesta contiene campi certificato non consentiti".into());
    }
    {
        let conn=db.conn.lock().map_err(err)?;
        if let Some(previous)=crate::mcp_audit::previous(&conn,request_id)? { return Ok(previous); }
    }
    let mut fields=changes.clone();
    fields.insert("artwork_id".into(),serde_json::json!(artwork_id));
    let input: CertificateInput=serde_json::from_value(serde_json::Value::Object(fields)).map_err(|e|format!("Dati certificato non validi: {e}"))?;
    issue_certificate_checked(db,input,Some(expected),Some((request_id,changes)),expected_artist)?;
    let conn=db.conn.lock().map_err(err)?;
    crate::mcp_audit::previous(&conn,request_id)?.ok_or_else(||"Cronologia MCP non disponibile".into())
}
#[tauri::command]
pub fn overview(db: State<'_, Database>) -> Result<Overview, String> {
    let conn=db.conn.lock().map_err(err)?;
    let count=|table:&str| -> Result<i64,String> {
        conn.query_row(&format!("SELECT count(*) FROM {table}"),[],|r|r.get(0)).map_err(err)
    };
    let revenue_cents=conn.query_row("SELECT COALESCE(SUM(amount_cents),0) FROM sales",[],|r|r.get(0)).map_err(err)?;
    Ok(Overview { artworks:count("artworks")?,collectors:count("collectors")?,sales:count("sales")?,
        certificates:count("certificates")?,revenue_cents })
}
#[tauri::command]
pub fn data_directory(db: State<'_, Database>) -> String {
    db.directory.to_string_lossy().into_owned()
}
// Certificates freeze the artwork's image_path in snapshot_json. A later cover
// replacement must not destroy that historical photograph. Malformed legacy
// snapshots are treated conservatively: retain the file instead of risking loss.
pub(crate) fn image_used_by_certificate(conn: &Connection, artwork_id: &str, image_path: &str) -> Result<bool, String> {
    let mut statement = conn.prepare("SELECT snapshot_json FROM certificates WHERE artwork_id=?1").map_err(err)?;
    let snapshots = statement.query_map(params![artwork_id], |row| row.get::<_, String>(0)).map_err(err)?;
    for snapshot in snapshots {
        let snapshot = snapshot.map_err(err)?;
        match serde_json::from_str::<serde_json::Value>(&snapshot) {
            Ok(value) if value.get("image_path").and_then(|path| path.as_str()) == Some(image_path) => {
                return Ok(true);
            }
            Err(_) => return Ok(true),
            _ => {}
        }
    }
    Ok(false)
}

/// Read a picture chosen with the native file dialog.
pub(crate) fn read_image_file(source: &str) -> Result<Vec<u8>, String> {
    let path = std::path::Path::new(source);
    if !path.is_absolute() { return Err("Seleziona la fotografia tramite il dialogo di sistema".into()); }
    let metadata = fs::symlink_metadata(path).map_err(err)?;
    if !metadata.is_file() || metadata.file_type().is_symlink() {
        return Err("La fotografia non è un file regolare".into());
    }
    if metadata.len() == 0 { return Err("Immagine vuota".into()); }
    let bytes = fs::read(path).map_err(err)?;
    if bytes.is_empty() { return Err("Immagine vuota".into()); }
    Ok(bytes)
}
fn save_artwork_image_core(db: &Database, artwork_id: &str, data_base64: &str) -> Result<(), String> {
    let bytes=STANDARD.decode(data_base64).map_err(|_|"Immagine non valida".to_string())?;
    save_artwork_image_bytes(db, artwork_id, &bytes)
}
fn save_artwork_image_bytes(db: &Database, artwork_id: &str, bytes: &[u8]) -> Result<(), String> {
    if bytes.is_empty() { return Err("Immagine vuota".into()); }
    let (ext,_mime)=image_type(bytes).ok_or_else(||"Sono consentite solo immagini JPEG, PNG e WebP".to_string())?;
    require_regular_media_dir(&db.directory)?;
    let conn=db.conn.lock().map_err(err)?;
    let old=artwork_by_id(&conn,artwork_id)?.image_path;
    // Resolve historical dependencies before touching SQLite or the filesystem.
    let preserve_old = match old.as_deref() {
        Some(path) => image_used_by_certificate(&conn, artwork_id, path)?,
        None => false,
    };
    let relative=store_media(&db.directory, bytes, ext)?;
    if let Err(e)=conn.execute("UPDATE artworks SET image_path=?2,image_media_id=NULL,updated_at=?3 WHERE id=?1",params![artwork_id,relative,now()]) {
        let _=fs::remove_file(db.directory.join(&relative)); return Err(err(e));
    }
    if let Some(old_path)=old {
        if !preserve_old { crate::media::remove_file_unless_catalogued(&conn, &db.directory, &old_path); }
    }
    Ok(())
}
#[tauri::command]
pub fn save_artwork_image(db: State<'_, Database>, artwork_id: String, data_base64: String) -> Result<(), String> {
    save_artwork_image_core(&db, &artwork_id, &data_base64)
}
#[tauri::command]
pub fn save_artwork_image_from_path(db: State<'_, Database>, artwork_id: String, source_path: String) -> Result<(), String> {
    let bytes = read_image_file(&source_path)?;
    save_artwork_image_bytes(&db, &artwork_id, &bytes)
}
pub(crate) fn safe_relative(path: &str) -> bool {
    // Only flat paths inside media/. Never an absolute, nested or cross-platform path.
    let mut parts=std::path::Path::new(path).components();
    matches!(parts.next(), Some(Component::Normal(folder)) if folder == "media")
        && matches!(parts.next(), Some(Component::Normal(_)))
        && parts.next().is_none() && !path.contains('\\')
}
pub(crate) fn image_type(bytes:&[u8])->Option<(&'static str,&'static str)> {
    if bytes.starts_with(&[0xff,0xd8,0xff]) { return Some(("jpg","image/jpeg")); }
    if bytes.starts_with(&[137,80,78,71,13,10,26,10]) { return Some(("png","image/png")); }
    if bytes.len()>=12 && &bytes[0..4]==b"RIFF" && &bytes[8..12]==b"WEBP" { return Some(("webp","image/webp")); }
    None
}
// Validate the stored cover path and file before returning its contents.
fn artwork_image_data_core(db: &Database, artwork_id: &str) -> Result<Option<String>, String> {
    let relative={
        let conn=db.conn.lock().map_err(err)?;
        let Some(relative)=artwork_by_id(&conn,artwork_id)?.image_path else {return Ok(None);};
        relative
    };
    if !safe_relative(&relative) { return Err("Percorso media non valido".into()); }
    require_regular_media_dir(&db.directory)?;
    let path=db.directory.join(relative);
    let metadata=fs::symlink_metadata(&path).map_err(err)?;
    if !metadata.file_type().is_file() || metadata.file_type().is_symlink() {
        return Err("File media non valido".into());
    }
    if metadata.len()==0 { return Err("Immagine vuota".into()); }
    let bytes=fs::read(&path).map_err(err)?;
    if bytes.is_empty() { return Err("Immagine vuota".into()); }
    let (_ext,mime)=image_type(&bytes).ok_or_else(||"Formato file non valido".to_string())?;
    Ok(Some(format!("data:{mime};base64,{}",STANDARD.encode(bytes))))
}
#[tauri::command]
pub fn artwork_image_data(db: State<'_, Database>, artwork_id: String) -> Result<Option<String>, String> {
    artwork_image_data_core(&db, &artwork_id)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn validates_images_and_paths() {
        assert!(image_type(b"not an image").is_none());
        assert_eq!(image_type(&[0xff,0xd8,0xff,0]),Some(("jpg","image/jpeg")));
        assert!(!safe_relative("media/../secret"));
        assert!(!safe_relative("/tmp/secret"));
        assert!(!safe_relative("media"));
        assert!(!safe_relative("media/subdir/abc.png"));
        assert!(!safe_relative("media\\abc.png"));
        assert!(safe_relative("media/abc.png"));
        assert!(dim(Some(f64::NAN)).is_err());
    }

    fn artwork_with_cover() -> (tempfile::TempDir, Database) {
        let dir = tempfile::tempdir().unwrap();
        let db = crate::db::open(dir.path().to_path_buf()).unwrap();
        db.conn.lock().unwrap().execute(
            "INSERT INTO artworks(id,code,title,created_at,updated_at) VALUES('a','A-1','Test','t','t')",
            [],
        ).unwrap();
        let first = STANDARD.encode([0xff, 0xd8, 0xff, 0x01]);
        save_artwork_image_core(&db, "a", &first).unwrap();
        (dir, db)
    }

    fn cover_path(db: &Database) -> String {
        let conn = db.conn.lock().unwrap();
        artwork_by_id(&conn, "a").unwrap().image_path.unwrap()
    }

    #[test]
    fn delete_artwork_is_atomic_when_imported_sqlite_triggers_ignore_or_restore_the_row() {
        let (_temp, db) = artwork_with_cover();
        let cover = db.directory.join(cover_path(&db));
        let gallery = "media/deletion-gallery.jpg";
        let raw = "media/raw-deletion-fixture.dng";
        fs::write(db.directory.join(gallery), [0xff, 0xd8, 0xff, 0x02]).unwrap();
        fs::write(db.directory.join(raw), b"II*\\0raw").unwrap();
        {
            let conn = db.conn.lock().unwrap();
            conn.execute(
                "INSERT INTO artwork_images(id,artwork_id,image_path,created_at,sort_order)
                 VALUES('photo','a',?1,'t',1)",
                params![gallery],
            ).unwrap();
            conn.execute(
                "INSERT INTO artwork_raw_files(artwork_id,media_path,original_name,size_bytes,sha256,created_at)
                 VALUES('a',?1,'original.dng',7,?2,'t')",
                params![raw, "a".repeat(64)],
            ).unwrap();
            conn.execute_batch(
                "CREATE TRIGGER ignore_artwork_delete BEFORE DELETE ON artworks
                 BEGIN SELECT RAISE(IGNORE); END;",
            ).unwrap();
        }

        let error = delete_artwork_core(&db, "a", false).unwrap_err();
        assert!(error.contains("non eliminata"), "{error}");
        assert!(cover.exists());
        assert!(db.directory.join(gallery).exists());
        assert!(db.directory.join(raw).exists());
        {
            let conn = db.conn.lock().unwrap();
            conn.execute_batch(
                "DROP TRIGGER ignore_artwork_delete;
                 CREATE TRIGGER restore_artwork_delete AFTER DELETE ON artworks
                 BEGIN
                     INSERT INTO artworks(id,code,title,status,created_at,updated_at)
                     VALUES(OLD.id,OLD.code,OLD.title,OLD.status,OLD.created_at,OLD.updated_at);
                 END;",
            ).unwrap();
        }

        // DELETE reports one row, but the trigger recreates it after SQLite
        // cascades gallery/RAW records. The rollback must restore those links.
        let error = delete_artwork_core(&db, "a", false).unwrap_err();
        assert!(error.contains("non eliminata completamente"), "{error}");
        assert!(cover.exists());
        assert!(db.directory.join(gallery).exists());
        assert!(db.directory.join(raw).exists());
        {
            let conn = db.conn.lock().unwrap();
            assert!(artwork_by_id(&conn, "a").is_ok());
            for (table, column) in [
                ("artwork_images", "artwork_id"),
                ("artwork_raw_files", "artwork_id"),
            ] {
                let sql = format!("SELECT count(*) FROM {table} WHERE {column}='a'");
                let count: i64 = conn.query_row(&sql, [], |row| row.get(0)).unwrap();
                assert_eq!(count, 1, "{table} must be restored by rollback");
            }
            conn.execute_batch("DROP TRIGGER restore_artwork_delete;").unwrap();
        }

        delete_artwork_core(&db, "a", false).unwrap();
        assert!(!cover.exists());
        assert!(!db.directory.join(gallery).exists());
        assert!(!db.directory.join(raw).exists());
        assert!(artwork_by_id(&db.conn.lock().unwrap(), "a").is_err());
    }

    #[test]
    fn replacement_preserves_historical_certificate_photo_and_snapshot() {
        let (_dir, db) = artwork_with_cover();
        let original = cover_path(&db);
        let snapshot = {
            let conn = db.conn.lock().unwrap();
            serde_json::to_string(&artwork_by_id(&conn, "a").unwrap()).unwrap()
        };
        {
            let conn = db.conn.lock().unwrap();
            conn.execute(
                "INSERT INTO certificates(id,artwork_id,serial,issued_at,artist_name,snapshot_json,created_at)
                 VALUES('cert','a','RS-1','2026-11-21','Artist',?1,'t')",
                params![snapshot],
            ).unwrap();
        }
        save_artwork_image_core(&db, "a", &STANDARD.encode([0xff, 0xd8, 0xff, 0x02])).unwrap();
        assert_ne!(cover_path(&db), original);
        assert!(db.directory.join(&original).is_file(), "historical file must survive");
        let conn = db.conn.lock().unwrap();
        let stored: String = conn.query_row(
            "SELECT snapshot_json FROM certificates WHERE id='cert'", [], |row| row.get(0)
        ).unwrap();
        assert_eq!(stored, snapshot);
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&stored).unwrap()["image_path"].as_str(),
            Some(original.as_str())
        );
        drop(conn);
        // Backups copy the complete local media store, including historical photos
        // no longer referenced by the active artwork or gallery.
        let destination = tempfile::tempdir().unwrap();
        let backup = crate::backup::create_backup_core(&db, destination.path()).unwrap();
        let value = serde_json::to_value(backup).unwrap();
        let backup_dir = value["directory"].as_str().unwrap();
        assert!(std::path::Path::new(backup_dir).join(original).is_file());
    }

    #[test]
    fn replacement_removes_unreferenced_previous_photo() {
        let (_dir, db) = artwork_with_cover();
        let original = cover_path(&db);
        save_artwork_image_core(&db, "a", &STANDARD.encode([0xff, 0xd8, 0xff, 0x03])).unwrap();
        assert_ne!(cover_path(&db), original);
        assert!(!db.directory.join(original).exists());
    }

    #[test]
    fn primary_preview_preserves_corrupted_file_references() {
        let (_temp,db)=artwork_with_cover();
        let relative=cover_path(&db);
        let path=db.directory.join(&relative);
        assert_eq!(artwork_image_data_core(&db, "a").unwrap(),
            Some(format!("data:image/jpeg;base64,{}",STANDARD.encode([0xff,0xd8,0xff,0x01]))));
        fs::write(&path, []).unwrap();
        assert!(artwork_image_data_core(&db, "a").is_err());
        fs::write(&path, b"invalid image").unwrap();
        assert!(artwork_image_data_core(&db, "a").unwrap_err().contains("Formato"));
        fs::remove_file(&path).unwrap();
        assert!(artwork_image_data_core(&db, "a").is_err());
        assert_eq!(cover_path(&db), relative, "broken cover does not erase SQLite reference");
    }

    #[cfg(unix)]
    #[test]
    fn primary_cover_symlink_cannot_read_external_file() {
        use std::os::unix::fs::symlink;
        let (_temp,db)=artwork_with_cover();
        let file=db.directory.join(cover_path(&db));
        let outside=tempfile::NamedTempFile::new().unwrap();
        fs::write(outside.path(), [0xff,0xd8,0xff,0x03]).unwrap();
        fs::remove_file(&file).unwrap();
        symlink(outside.path(), &file).unwrap();
        assert!(artwork_image_data_core(&db, "a").unwrap_err().contains("non valido"));
        assert_eq!(fs::read(outside.path()).unwrap(), [0xff,0xd8,0xff,0x03]);
    }

    #[cfg(unix)]
    #[test]
    fn symlinked_media_directory_blocks_cover_reads_and_writes_without_mutating_database() {
        use std::os::unix::fs::symlink;
        let (_temp,db)=artwork_with_cover();
        let original=cover_path(&db);
        let outside=tempfile::tempdir().unwrap();
        fs::write(outside.path().join("untouched.jpg"), [0xff,0xd8,0xff]).unwrap();
        fs::rename(db.directory.join("media"), db.directory.join("old-media")).unwrap();
        symlink(outside.path(), db.directory.join("media")).unwrap();
        assert!(artwork_image_data_core(&db, "a").is_err());
        assert!(save_artwork_image_bytes(&db, "a", &[0xff,0xd8,0xff,0x02]).is_err());
        assert!(store_media(&db.directory, &[0xff,0xd8,0xff], "jpg").is_err());
        assert_eq!(cover_path(&db), original);
        assert_eq!(fs::read_dir(outside.path()).unwrap().count(), 1);
    }

    #[test]
    fn malformed_historical_snapshot_does_not_trigger_photo_deletion() {
        let (_dir, db) = artwork_with_cover();
        let original = cover_path(&db);
        db.conn.lock().unwrap().execute(
            "INSERT INTO certificates(id,artwork_id,serial,issued_at,artist_name,snapshot_json,created_at)
             VALUES('bad','a','RS-2','2026-11-21','Artist','{invalid','t')",
            [],
        ).unwrap();
        save_artwork_image_core(&db, "a", &STANDARD.encode([0xff, 0xd8, 0xff, 0x04])).unwrap();
        assert!(db.directory.join(original).is_file());
    }

    fn artwork_edit_input(id: Option<String>, title: &str) -> ArtworkInput {
        ArtworkInput {
            is_sculpture: None,
            id, code: Some("WORK-STALE-01".into()), title: title.into(), year: None,
            technique: None, support: None, width_cm: None, height_cm: None,
            depth_cm: None, description: None, title_en: None, description_en: None, translations: None, location: None,
            original_language: None, technique_en: None, support_en: None, text_edits: vec![],
            status: "available".into(), signed: false, final_varnish: false, varnish_finish: None,
            framed: false, frame_details: None,
            artist_coefficient_override: None, fixed_price_cents: None,
            work_hours: None, hourly_rate_override_cents: None, price_method: None,
        }
    }

    #[test]
    fn artwork_finishing_round_trips_and_optional_fields_can_be_cleared() {
        let dir = tempfile::tempdir().unwrap();
        let db = crate::db::open(dir.path().to_path_buf()).unwrap();
        let mut input = new_artwork("Opera con cornice", None);
        input.artwork.height_cm = Some(40.0);
        input.artwork.final_varnish = true;
        input.artwork.varnish_finish = Some(Some("SATINATA".into()));
        input.artwork.framed = true;
        input.artwork.frame_details = Some(ArtworkFrame {
            height_cm: Some(50.25), width_cm: Some(32.75), depth_cm: None,
            color: Some(" Noce ".into()), gilded: true,
        });
        let saved = create_artwork_full_core(&db, input).unwrap();
        assert_eq!(saved.varnish_finish.as_deref(), Some("SATINATA"));
        assert_eq!(saved.frame_details.color.as_deref(), Some("Noce"));
        assert_eq!(saved.height_cm, Some(40.0));
        assert_eq!(saved.frame_details.height_cm, Some(50.25));
        assert_eq!(saved.frame_details.width_cm, Some(32.75));
        assert_eq!(saved.frame_details.depth_cm, None);
        assert!(saved.frame_details.gilded);

        drop(db);
        let db = crate::db::open(dir.path().to_path_buf()).unwrap();
        let mut edit = artwork_edit_input(Some(saved.id.clone()), "Titolo aggiornato");
        edit.final_varnish = true;
        edit.framed = true;
        let preserved = save_artwork_core(&db, edit).unwrap();
        assert_eq!(preserved.varnish_finish, saved.varnish_finish);
        assert_eq!(preserved.frame_details, saved.frame_details);

        let mut invalid = artwork_edit_input(Some(saved.id.clone()), "Non valido");
        invalid.final_varnish = true;
        invalid.varnish_finish = Some(Some("UNKNOWN".into()));
        assert!(save_artwork_core(&db, invalid).is_err());
        let mut invalid = artwork_edit_input(Some(saved.id.clone()), "Non valido");
        invalid.framed = true;
        invalid.frame_details = Some(ArtworkFrame { width_cm: Some(-1.0), ..Default::default() });
        assert!(save_artwork_core(&db, invalid).is_err());

        let mut cleared = artwork_edit_input(Some(saved.id.clone()), "Senza finitura specificata");
        cleared.final_varnish = true;
        cleared.varnish_finish = Some(None);
        cleared.framed = true;
        cleared.frame_details = Some(ArtworkFrame { depth_cm: Some(1.75), ..Default::default() });
        let cleared = save_artwork_core(&db, cleared).unwrap();
        assert!(cleared.final_varnish && cleared.framed);
        assert!(cleared.varnish_finish.is_none());
        assert_eq!(cleared.frame_details, ArtworkFrame { depth_cm: Some(1.75), ..Default::default() });

        let mut removed = artwork_edit_input(Some(saved.id.clone()), "Senza cornice");
        removed.varnish_finish = Some(Some("LUCIDA".into()));
        removed.frame_details = Some(saved.frame_details);
        save_artwork_core(&db, removed).unwrap();
        let mut reenabled = artwork_edit_input(Some(saved.id), "Cornice da misurare");
        reenabled.framed = true;
        reenabled.final_varnish = true;
        let reenabled = save_artwork_core(&db, reenabled).unwrap();
        assert!(reenabled.varnish_finish.is_none());
        assert_eq!(reenabled.frame_details, ArtworkFrame::default());
    }

    #[test]
    fn artwork_translations_round_trip_and_legacy_updates_preserve_them() {
        let dir = tempfile::tempdir().unwrap();
        let db = crate::db::open(dir.path().to_path_buf()).unwrap();
        let mut input = artwork_edit_input(None, "Opera");
        input.original_language = Some(Some(" IT ".into()));
        input.technique_en = Some(Some(" Oil ".into()));
        input.support_en = Some(Some("Canvas".into()));
        input.title_en = Some(Some(" Landscape ".into()));
        input.description_en = Some(Some("English description".into()));
        input.translations = Some(vec![ArtworkTranslation { language: "FR".into(), title: Some(" Paysage ".into()), description: None },
            ArtworkTranslation { language: "pt-BR".into(), title: None, description: Some("Descrição".into()) }]);
        let created = save_artwork_core(&db, input).unwrap();
        assert_eq!(created.title_en.as_deref(), Some("Landscape"));
        assert_eq!(created.translations.len(), 2);
        assert!(created.translations.iter().any(|t| t.language == "fr" && t.title.as_deref() == Some("Paysage")));
        let unchanged = save_artwork_core(&db, artwork_edit_input(Some(created.id.clone()), "Changed")).unwrap();
        assert_eq!(unchanged.title_en.as_deref(), Some("Landscape"));
        assert_eq!(unchanged.original_language.as_deref(), Some("it"));
        assert_eq!(unchanged.technique_en.as_deref(), Some("Oil"));
        assert_eq!(unchanged.support_en.as_deref(), Some("Canvas"));
        assert_eq!(unchanged.translations.len(), 2);
        let mut clear = artwork_edit_input(Some(created.id.clone()), "Changed");
        clear.title_en = Some(None); clear.translations = Some(vec![]);
        clear.technique_en = Some(None);
        let cleared = save_artwork_core(&db, clear).unwrap();
        assert_eq!(cleared.title_en, None);
        assert_eq!(cleared.technique_en, None);
        assert_eq!(cleared.support_en.as_deref(), Some("Canvas"));
        assert_eq!(cleared.description_en.as_deref(), Some("English description"));
        assert!(cleared.translations.is_empty());

        let mut invalid = artwork_edit_input(Some(created.id.clone()), "Changed");
        invalid.translations = Some(vec![ArtworkTranslation { language: "fr".into(), title: Some("a".into()), description: None },
            ArtworkTranslation { language: "FR".into(), title: Some("b".into()), description: None }]);
        assert!(save_artwork_core(&db, invalid).is_err());
        let mut invalid = artwork_edit_input(Some(created.id), "Changed");
        invalid.translations = Some(vec![ArtworkTranslation { language: "en".into(), title: Some("a".into()), description: None }]);
        assert!(save_artwork_core(&db, invalid).is_err());
    }

    #[test]
    fn optional_translation_fields_distinguish_omission_from_null() {
        let base = serde_json::json!({"title":"Opera", "status":"available"});
        let missing: ArtworkInput = serde_json::from_value(base.clone()).unwrap();
        assert!(missing.title_en.is_none());
        let mut with_null = base;
        with_null["title_en"] = serde_json::Value::Null;
        let present: ArtworkInput = serde_json::from_value(with_null).unwrap();
        assert_eq!(present.title_en, Some(None));
    }

    #[test]
    fn editing_imported_artwork_updates_the_imported_copy_in_same_transaction() {
        let dir = tempfile::tempdir().unwrap();
        let db = crate::db::open(dir.path().to_path_buf()).unwrap();
        let created = save_artwork_core(&db, artwork_edit_input(None, "Opera")).unwrap();
        db.conn.lock().unwrap().execute("INSERT INTO imported_artwork_details(artwork_id,source,source_owner,source_id,payload_json,imported_at) VALUES(?1,'gestionale','u','42',?2,'t')",
            params![created.id, r#"{"opera":{"id":42}}"#]).unwrap();
        let mut edit = artwork_edit_input(Some(created.id.clone()), "Opera");
        edit.title_en = Some(Some("Landscape".into()));
        edit.description_en = Some(Some("A scene".into()));
        save_artwork_core(&db, edit).unwrap();
        let conn = db.conn.lock().unwrap();
        let payload: String = conn.query_row("SELECT payload_json FROM imported_artwork_details WHERE artwork_id=?1", [&created.id], |r| r.get(0)).unwrap();
        let data: serde_json::Value = serde_json::from_str(&payload).unwrap();
        assert_eq!(data["opera"]["titolo_en"], "Landscape");
        assert_eq!(data["opera"]["descrizione_en"], "A scene");
        assert_eq!(conn.query_row("SELECT COUNT(*) FROM imported_artwork_revisions WHERE artwork_id=?1", [&created.id], |r| r.get::<_,i64>(0)).unwrap(), 1);
    }

    fn collector_edit_input(id: Option<String>, name: &str) -> crate::collectors::CollectorInput {
        crate::collectors::CollectorInput {
            id, first_name: name.into(), last_name: None, email: None, phone: None, address: None,
            notes: None, birth_date: None, birth_time: None, birth_place: None, instagram: None,
            facebook: None, tiktok: None, website: None, linkedin: None,
        }
    }

    #[test]
    fn artwork_edit_never_recreates_a_deleted_record() {
        let dir = tempfile::tempdir().unwrap();
        let db = crate::db::open(dir.path().to_path_buf()).unwrap();
        let created = save_artwork_core(&db, artwork_edit_input(None, "Original")).unwrap();
        let changed = save_artwork_core(&db,
            artwork_edit_input(Some(created.id.clone()), "Edited")).unwrap();
        assert_eq!(changed.id, created.id);
        assert_eq!(changed.title, "Edited");
        db.conn.lock().unwrap().execute("DELETE FROM artworks WHERE id=?1",
            params![created.id]).unwrap();
        let error = save_artwork_core(&db,
            artwork_edit_input(Some(created.id.clone()), "Resurrected")).unwrap_err();
        assert!(error.contains("non trovata"));
        let count: i64 = db.conn.lock().unwrap().query_row(
            "SELECT count(*) FROM artworks", [], |row| row.get(0)).unwrap();
        assert_eq!(count, 0, "a stale editor must not silently insert an artwork");
    }

    fn sale_fixture() -> (tempfile::TempDir, Database, String, String) {
        let dir = tempfile::tempdir().unwrap();
        let db = crate::db::open(dir.path().to_path_buf()).unwrap();
        let artwork = save_artwork_core(&db, artwork_edit_input(None, "Opera")).unwrap();
        let collector = crate::collectors::save_collector_core(&db, collector_edit_input(None, "Persona")).unwrap();
        (dir, db, artwork.id, collector.id)
    }

    fn sale_input(artwork: &str, collector: &str, date: &str) -> SaleInput {
        SaleInput {
            artwork_id: artwork.into(), collector_id: collector.into(), amount_cents: 10_000,
            sold_at: date.into(), notes: None, tax_cents: 0, shipping_cents: 0, payment: None,payment_method:None,channel:None,campaign:None,
        }
    }

    #[test]
    fn duplicate_artwork_code_gets_a_clear_message_for_new_and_edited_records() {
        let dir = tempfile::tempdir().unwrap();
        let db = crate::db::open(dir.path().to_path_buf()).unwrap();
        let first = save_artwork_core(&db, artwork_edit_input(None, "Prima")).unwrap();
        let error = save_artwork_core(&db, artwork_edit_input(None, "Seconda")).unwrap_err();
        assert!(error.contains("codice"), "{error}");
        let mut other = artwork_edit_input(None, "Altra");
        other.code = Some("WORK-OTHER".into());
        let other = save_artwork_core(&db, other).unwrap();
        let mut clash = artwork_edit_input(Some(other.id.clone()), "Altra");
        clash.code = Some(first.code.to_lowercase());
        assert!(save_artwork_core(&db, clash).unwrap_err().contains("codice"));
        // Re-saving a record with its own code is not a conflict.
        let mut same = artwork_edit_input(Some(first.id.clone()), "Prima modificata");
        same.code = Some(first.code.clone());
        assert_eq!(save_artwork_core(&db, same).unwrap().title, "Prima modificata");
    }

    #[test]
    fn sale_dates_must_be_canonical_iso_dates() {
        let (_dir, db, artwork, collector) = sale_fixture();
        for bad in ["2026-1-5", "2026-02-30", "21/11/2026", "2026-11-21T10:00:00", " 2026-11-21", ""] {
            let error = record_sale_core(&db, sale_input(&artwork, &collector, bad)).unwrap_err();
            assert!(error.contains("Data"), "{bad}: {error}");
        }
        record_sale_core(&db, sale_input(&artwork, &collector, "2026-11-21")).unwrap();
        let conn = db.conn.lock().unwrap();
        let status: String = conn.query_row("SELECT status FROM artworks WHERE id=?1",
            params![artwork], |r| r.get(0)).unwrap();
        assert_eq!(status, "sold");
    }

    #[test]
    fn sale_with_recorded_receipts_cannot_be_cancelled_and_stays_intact() {
        let (_dir, db, artwork, collector) = sale_fixture();
        record_sale_core(&db, sale_input(&artwork, &collector, "2026-11-21")).unwrap();
        let sale_id: String = db.conn.lock().unwrap()
            .query_row("SELECT id FROM sales", [], |r| r.get(0)).unwrap();
        db.conn.lock().unwrap().execute(
            "INSERT INTO sale_receipts(id,sale_id,received_at,amount_cents,method,created_at)
             VALUES('r',?1,'2026-11-21',500,'cash','t')", params![sale_id]).unwrap();
        let error = delete_sale_core(&db, &sale_id).unwrap_err();
        assert!(error.contains("incassi"), "{error}");
        let conn = db.conn.lock().unwrap();
        let sales: i64 = conn.query_row("SELECT count(*) FROM sales", [], |r| r.get(0)).unwrap();
        let status: String = conn.query_row("SELECT status FROM artworks WHERE id=?1",
            params![artwork], |r| r.get(0)).unwrap();
        assert_eq!((sales, status.as_str()), (1, "sold"));
        conn.execute("DELETE FROM sale_receipts WHERE id='r'", []).unwrap();
        drop(conn);
        delete_sale_core(&db, &sale_id).unwrap();
        let conn = db.conn.lock().unwrap();
        let status: String = conn.query_row("SELECT status FROM artworks WHERE id=?1",
            params![artwork], |r| r.get(0)).unwrap();
        assert_eq!(status, "available");
    }

    #[test]
    fn photos_chosen_from_disk_are_checked_before_being_read_and_stored() {
        let (dir, db, artwork, _collector) = sale_fixture();
        let picture = dir.path().join("foto.jpg");
        fs::write(&picture, [0xff, 0xd8, 0xff, 0x09]).unwrap();
        assert!(read_image_file("foto.jpg").unwrap_err().contains("dialogo"));
        assert!(read_image_file(dir.path().to_str().unwrap()).unwrap_err().contains("regolare"));
        let empty = dir.path().join("vuota.png");
        fs::write(&empty, []).unwrap();
        assert!(read_image_file(empty.to_str().unwrap()).unwrap_err().contains("vuota"));
        let bytes = read_image_file(picture.to_str().unwrap()).unwrap();
        save_artwork_image_bytes(&db, &artwork, &bytes).unwrap();
        let stored = {
            let conn = db.conn.lock().unwrap();
            artwork_by_id(&conn, &artwork).unwrap().image_path.unwrap()
        };
        assert_eq!(fs::read(db.directory.join(stored)).unwrap(), bytes);
        let text = dir.path().join("note.jpg");
        fs::write(&text, b"not an image").unwrap();
        let wrong = read_image_file(text.to_str().unwrap()).unwrap();
        assert!(save_artwork_image_bytes(&db, &artwork, &wrong).unwrap_err().contains("JPEG"));
    }

    fn new_artwork(title: &str, year: Option<&str>) -> NewArtworkInput {
        let mut artwork = artwork_edit_input(None, title);
        artwork.code = None;
        artwork.year = year.map(String::from);
        NewArtworkInput { artwork, cover: None, gallery: vec![], raw_path: None, sale: None }
    }
    #[test]
    fn full_artwork_form_saves_bilingual_texts_and_updates_them_atomically() {
        let directory = tempfile::tempdir().unwrap();
        let db = crate::db::open(directory.path().into()).unwrap();
        let mut input = new_artwork("Sous le ciel", None);
        input.artwork.original_language = Some(Some(" FR-CA ".into()));
        input.artwork.title_en = Some(Some("Under the sky".into()));
        input.artwork.description = Some("Une œuvre".into());
        input.artwork.description_en = Some(Some("An artwork".into()));
        input.artwork.technique_en = Some(Some("Oil".into()));
        input.artwork.support_en = Some(Some("Canvas".into()));
        input.artwork.text_edits = serde_json::from_value(serde_json::json!([
            {"language":" FR-ca ", "subtitle":"Crépuscule", "poeticText":"Un ciel clair"},
            {"language":"en", "subtitle":"Twilight", "poeticText":"A clear sky"}
        ])).unwrap();
        let saved = create_artwork_full_core(&db, input).unwrap();
        drop(db);
        let db = crate::db::open(directory.path().into()).unwrap();
        let read = || {
            let conn = db.conn.lock().unwrap();
            let work = artwork_by_id(&conn, &saved.id).unwrap();
            let texts = serde_json::to_value(crate::ai_studio::texts(&conn, &saved.id).unwrap()).unwrap();
            (work, texts)
        };
        let (work, texts) = read();
        assert_eq!(work.original_language.as_deref(), Some("fr-ca"));
        assert_eq!(work.title, "Sous le ciel");
        assert_eq!(work.description.as_deref(), Some("Une œuvre"));
        assert_eq!(work.title_en.as_deref(), Some("Under the sky"));
        assert_eq!(work.description_en.as_deref(), Some("An artwork"));
        assert_eq!(work.technique_en.as_deref(), Some("Oil"));
        assert_eq!(work.support_en.as_deref(), Some("Canvas"));
        assert_eq!(texts, serde_json::json!([
            {"language":"en", "subtitle":"Twilight", "poeticText":"A clear sky"},
            {"language":"fr-ca", "subtitle":"Crépuscule", "poeticText":"Un ciel clair"}
        ]));

        let mut edit = artwork_edit_input(Some(work.id.clone()), "Changed");
        edit.text_edits = serde_json::from_value(serde_json::json!([
            {"language":"en", "poeticText":null},
            {"language":"fr_CA", "subtitle":"Invalid code"}
        ])).unwrap();
        assert!(save_artwork_core(&db, edit).is_err());
        let (unchanged, unchanged_texts) = read();
        assert_eq!(unchanged.title, work.title);
        assert_eq!(unchanged_texts, texts);

        let mut edit = artwork_edit_input(Some(work.id), "Sous le ciel");
        edit.text_edits = serde_json::from_value(serde_json::json!([
            {"language":"en", "poeticText":null}
        ])).unwrap();
        save_artwork_core(&db, edit).unwrap();
        let (_, edited_texts) = read();
        assert_eq!(edited_texts[0]["subtitle"], "Twilight");
        assert!(edited_texts[0]["poeticText"].is_null());
        assert_eq!(edited_texts[1], texts[1]);
    }

    #[test]
    fn classification_survives_reopening_and_edits_from_older_clients() {
        let directory = tempfile::tempdir().unwrap();
        let db = crate::db::open(directory.path().into()).unwrap();
        let mut input = new_artwork("Bronzo", None);
        input.artwork.is_sculpture = Some(true);
        input.artwork.depth_cm = Some(12.5);
        let work = create_artwork_full_core(&db, input).unwrap();
        assert!(work.is_sculpture);
        drop(db);

        let reopened = crate::db::open(directory.path().into()).unwrap();
        let restored = artwork_by_id(&reopened.conn.lock().unwrap(), &work.id).unwrap();
        assert!(restored.is_sculpture);
        assert_eq!(restored.depth_cm, Some(12.5));
        let legacy = artwork_edit_input(Some(work.id.clone()), "Edizione");
        assert!(save_artwork_core(&reopened, legacy).unwrap().is_sculpture);
        let mut explicit = artwork_edit_input(Some(work.id), "Rilievo");
        explicit.is_sculpture = Some(false);
        explicit.depth_cm = Some(23.0);
        assert!(!save_artwork_core(&reopened, explicit).unwrap().is_sculpture);
    }

    /// A small real JPEG (the colour depends on `marker`, so different markers give different files).
    fn picture(dir: &std::path::Path, name: &str, marker: u8) -> String {
        let path = dir.join(name);
        let image = image::RgbImage::from_pixel(16, 12, image::Rgb([marker.wrapping_mul(40), 120, 200u8.wrapping_sub(marker)]));
        let mut bytes = Vec::new();
        image::codecs::jpeg::JpegEncoder::new_with_quality(&mut bytes, 90)
            .encode_image(&image).unwrap();
        fs::write(&path, bytes).unwrap();
        path.to_string_lossy().into_owned()
    }
    fn src(path: String) -> crate::media::PhotoSource { crate::media::PhotoSource { path: Some(path), ..Default::default() } }
    fn media_files(db: &Database) -> usize {
        fs::read_dir(db.directory.join("media")).unwrap().count()
    }
    fn count(db: &Database, table: &str) -> i64 {
        db.conn.lock().unwrap().query_row(&format!("SELECT count(*) FROM {table}"), [], |r| r.get(0)).unwrap()
    }

    #[test]
    fn an_artwork_can_have_its_own_coefficient_or_a_fixed_price_and_both_are_validated() {
        let dir = tempfile::tempdir().unwrap();
        let db = crate::db::open(dir.path().to_path_buf()).unwrap();
        let mut input = new_artwork("Con coefficiente", None);
        input.artwork.artist_coefficient_override = Some(1.5);
        let created = create_artwork_full_core(&db, input).unwrap();
        assert_eq!((created.artist_coefficient_override, created.fixed_price_cents), (Some(1.5), None));
        let mut edit = artwork_edit_input(Some(created.id.clone()), "Con coefficiente");
        edit.code = None;
        edit.fixed_price_cents = Some(250_000);
        let fixed = save_artwork_core(&db, edit).unwrap();
        assert_eq!((fixed.artist_coefficient_override, fixed.fixed_price_cents), (None, Some(250_000)), "saving replaces both settings");
        for bad in [Some(0.0), Some(-1.0), Some(f64::NAN), Some(1e9)] {
            let mut e = artwork_edit_input(Some(created.id.clone()), "x");
            e.code = None; e.artist_coefficient_override = bad;
            assert!(save_artwork_core(&db, e).is_err(), "{bad:?}");
        }
        let mut negative = artwork_edit_input(Some(created.id.clone()), "x");
        negative.code = None; negative.fixed_price_cents = Some(-5);
        assert!(save_artwork_core(&db, negative).is_err());
        let mut free = artwork_edit_input(Some(created.id.clone()), "x");
        free.code = None; free.fixed_price_cents = Some(0);
        assert_eq!(save_artwork_core(&db, free).unwrap().fixed_price_cents, Some(0), "a price of zero is allowed");
    }

    #[test]
    fn working_time_is_saved_with_the_artwork_validated_and_kept_out_of_certificates() {
        let dir = tempfile::tempdir().unwrap();
        let db = crate::db::open(dir.path().to_path_buf()).unwrap();
        let mut input = new_artwork("A ore", None);
        input.artwork.work_hours = Some(12.5);
        input.artwork.hourly_rate_override_cents = Some(3_000);
        input.artwork.price_method = Some("time".into());
        let created = create_artwork_full_core(&db, input).unwrap();
        assert_eq!((created.work_hours, created.hourly_rate_override_cents, created.price_method.as_deref()),
            (Some(12.5), Some(3_000), Some("time")));
        // A price set by hand keeps the hours and the artwork's value per hour; it replaces the method.
        let mut edit = artwork_edit_input(Some(created.id.clone()), "A ore");
        edit.code = None; edit.fixed_price_cents = Some(90_000); edit.price_method = Some("time".into());
        edit.work_hours = Some(20.0); edit.hourly_rate_override_cents = Some(3_000);
        let fixed = save_artwork_core(&db, edit).unwrap();
        assert_eq!((fixed.fixed_price_cents, fixed.work_hours, fixed.hourly_rate_override_cents, fixed.price_method),
            (Some(90_000), Some(20.0), Some(3_000), None));
        for hours in [0.0, -1.0, f64::NAN, 100_000.5] {
            let mut e = artwork_edit_input(Some(created.id.clone()), "x");
            e.code = None; e.work_hours = Some(hours);
            assert!(save_artwork_core(&db, e).is_err(), "{hours}");
        }
        for rate in [0, -1, 100_000_001] {
            let mut e = artwork_edit_input(Some(created.id.clone()), "x");
            e.code = None; e.hourly_rate_override_cents = Some(rate);
            assert!(save_artwork_core(&db, e).is_err(), "{rate}");
        }
        let mut e = artwork_edit_input(Some(created.id.clone()), "x");
        e.code = None; e.price_method = Some("surface".into());
        assert!(save_artwork_core(&db, e).is_err());
        assert_eq!(artwork_by_id(&db.conn.lock().unwrap(), &created.id).unwrap().work_hours, Some(20.0), "refused saves change nothing");

        let certificate = issue_certificate_core(&db, CertificateInput {
            artwork_id: created.id, artist_name: Some("Artista".into()), collector_name: None, notes: None, language: None, place: None,
            site_tenant_id: None, materials: None, artwork_type: None, signature_position: None,
        }).unwrap();
        let snapshot: serde_json::Value = serde_json::from_str(&certificate.snapshot_json).unwrap();
        for private in ["work_hours", "hourly_rate_override_cents", "price_method"] {
            assert!(snapshot.get(private).is_none(), "{private}: {snapshot}");
        }
        assert_eq!(snapshot["title"], "A ore");
    }

    #[test]
    fn artwork_flags_and_photo_kinds_are_saved_edited_and_validated() {
        let dir = tempfile::tempdir().unwrap();
        let db = crate::db::open(dir.path().to_path_buf()).unwrap();
        let plain = create_artwork_full_core(&db, new_artwork("Senza", None)).unwrap();
        assert!(!plain.signed && !plain.final_varnish && !plain.framed, "flags default to off");

        let mut input = new_artwork("Con", None);
        input.artwork.signed = true;
        input.artwork.framed = true;
        input.gallery = vec![
            crate::media::PhotoSource { kind: Some("SIGNATURE".into()), ..src(picture(dir.path(), "a.jpg", 1)) },
            src(picture(dir.path(), "b.jpg", 2)),
        ];
        let created = create_artwork_full_core(&db, input).unwrap();
        assert!(created.signed && created.framed && !created.final_varnish);
        let kinds: Vec<String> = db.conn.lock().unwrap().prepare("SELECT kind FROM artwork_images WHERE artwork_id=?1 ORDER BY sort_order").unwrap()
            .query_map(params![created.id], |r| r.get(0)).unwrap().collect::<Result<_, _>>().unwrap();
        assert_eq!(kinds, ["SIGNATURE", "OTHER"], "a missing kind means 'other'");

        // The flags can be changed afterwards.
        let mut edit = artwork_edit_input(Some(created.id.clone()), "Con");
        edit.code = None;
        edit.final_varnish = true;
        let saved = save_artwork_core(&db, edit).unwrap();
        assert!(saved.final_varnish && !saved.signed && !saved.framed);

        // An unknown kind is rejected and leaves nothing behind.
        let before = (count(&db, "artworks"), media_files(&db));
        let mut bad = new_artwork("Errata", None);
        bad.gallery = vec![crate::media::PhotoSource { kind: Some("PAESAGGIO".into()), ..src(picture(dir.path(), "c.jpg", 3)) }];
        assert!(create_artwork_full_core(&db, bad).unwrap_err().contains("Tipo di fotografia"));
        assert_eq!(before, (count(&db, "artworks"), media_files(&db)));
    }

    #[test]
    fn create_artwork_accepts_more_than_twenty_photos_and_large_originals() {
        let dir = tempfile::tempdir().unwrap();
        let db = crate::db::open(dir.path().join("archive")).unwrap();
        let large_path = picture(dir.path(), "large.jpg", 1);
        let mut original = fs::read(&large_path).unwrap();
        original.resize(12 * 1024 * 1024 + 1, 0);
        fs::write(&large_path, &original).unwrap();
        let mut input = new_artwork("Galleria estesa", None);
        input.cover = Some(src(large_path));
        input.gallery = (0..21).map(|i| src(picture(dir.path(), &format!("photo-{i}.jpg"), i as u8))).collect();
        let saved = create_artwork_full_core(&db, input).unwrap();
        assert_eq!(fs::read(db.directory.join(saved.image_path.unwrap())).unwrap(), original);
        let count: i64 = db.conn.lock().unwrap().query_row(
            "SELECT COUNT(*) FROM artwork_images WHERE artwork_id=?1", params![saved.id], |r| r.get(0)).unwrap();
        assert_eq!(count, 21);
        assert!(artwork_image_data_core(&db, &saved.id).unwrap().unwrap().starts_with("data:image/jpeg;base64,"));
    }

    #[test]
    fn new_artworks_get_automatic_sequential_codes() {
        let dir = tempfile::tempdir().unwrap();
        let db = crate::db::open(dir.path().to_path_buf()).unwrap();
        let first = create_artwork_full_core(&db, new_artwork("Uno", None)).unwrap();
        let second = save_artwork_core(&db, { let mut a = artwork_edit_input(None, "Due"); a.code = None; a }).unwrap();
        assert_eq!((first.code.as_str(), second.code.as_str()), ("ART-0001", "ART-0002"));
        let mut edit = artwork_edit_input(Some(second.id.clone()), "Due modificata");
        edit.code = None;
        assert_eq!(save_artwork_core(&db, edit).unwrap().code, "ART-0002", "editing keeps the assigned code");
        let mut manual = new_artwork("Manuale", None);
        manual.artwork.code = Some("art-0001".into());
        assert!(create_artwork_full_core(&db, manual).unwrap_err().contains("codice"));
        assert_eq!(create_artwork_full_core(&db, new_artwork("Tre", None)).unwrap().code, "ART-0003");
    }

    #[test]
    fn creating_with_photos_and_a_sale_stores_everything_in_one_step() {
        let (dir, db, _artwork, collector) = sale_fixture();
        let mut input = new_artwork("Con foto e vendita", Some("2025"));
        input.cover = Some(src(picture(dir.path(), "copertina.jpg", 1)));
        input.gallery = vec![src(picture(dir.path(), "a.jpg", 2)), src(picture(dir.path(), "b.jpg", 3))];
        input.artwork.status = "available".into();
        input.sale = Some(NewSaleInput {
            collector_id: Some(collector.clone()), new_collector_name: None, amount_cents: 250_000,
            sold_at: "2026-11-21".into(), notes: Some(" Consegna a mano ".into()), tax_cents: 0, shipping_cents: 5_000, payment: None,
        });
        let saved = create_artwork_full_core(&db, input).unwrap();
        assert_eq!(saved.status, "sold", "a sale makes the artwork sold");
        assert!(saved.image_path.is_some());
        let conn = db.conn.lock().unwrap();
        let rows: Vec<(i64, String)> = conn.prepare("SELECT sort_order,image_path FROM artwork_images WHERE artwork_id=?1 ORDER BY sort_order").unwrap()
            .query_map(params![saved.id], |r| Ok((r.get(0)?, r.get(1)?))).unwrap().map(Result::unwrap).collect();
        assert_eq!(rows.iter().map(|r| r.0).collect::<Vec<_>>(), vec![1, 2]);
        for (_, path) in &rows { assert!(db.directory.join(path).is_file()); }
        assert!(db.directory.join(saved.image_path.unwrap()).is_file());
        let (amount, shipping, notes): (i64, i64, String) = conn.query_row(
            "SELECT s.amount_cents,f.shipping_cents,s.notes FROM sales s JOIN sale_finances f ON f.sale_id=s.id WHERE s.artwork_id=?1",
            params![saved.id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).unwrap();
        assert_eq!((amount, shipping, notes.as_str()), (250_000, 5_000, "Consegna a mano"));
    }

    #[test]
    fn a_new_collector_can_be_created_together_with_the_sale() {
        let dir = tempfile::tempdir().unwrap();
        let db = crate::db::open(dir.path().to_path_buf()).unwrap();
        let mut input = new_artwork("Venduta subito", None);
        input.sale = Some(NewSaleInput {
            collector_id: None, new_collector_name: Some("  Anna Rossi ".into()), amount_cents: 90_000,
            sold_at: "2026-11-21".into(), notes: None, tax_cents: 0, shipping_cents: 0, payment: None,
        });
        create_artwork_full_core(&db, input).unwrap();
        let name: String = db.conn.lock().unwrap().query_row("SELECT name FROM collectors", [], |r| r.get(0)).unwrap();
        assert_eq!(name, "Anna Rossi");
        let mut anonymous = new_artwork("Senza acquirente", None);
        anonymous.sale = Some(NewSaleInput {
            collector_id: None, new_collector_name: None, amount_cents: 1, sold_at: "2026-11-21".into(),
            notes: None, tax_cents: 0, shipping_cents: 0, payment: None,
        });
        assert!(create_artwork_full_core(&db, anonymous).unwrap_err().contains("collezionista"));
        assert_eq!((count(&db, "artworks"), count(&db, "collectors")), (1, 1));
    }

    #[test]
    fn a_failed_creation_leaves_no_artwork_sale_collector_file_or_used_code() {
        let dir = tempfile::tempdir().unwrap();
        let db = crate::db::open(dir.path().to_path_buf()).unwrap();
        // Invalid pictures are rejected before anything is written.
        let mut wrong_type = new_artwork("Tipo errato", None);
        let text = dir.path().join("testo.jpg");
        fs::write(&text, b"not an image").unwrap();
        wrong_type.gallery = vec![src(text.to_string_lossy().into_owned())];
        assert!(create_artwork_full_core(&db, wrong_type).is_err());
        // A failure after the files were written (the sale breaks a rule) is rolled back and cleaned up.
        let mut bad_sale = new_artwork("Vendita errata", None);
        bad_sale.cover = Some(src(picture(dir.path(), "c.jpg", 4)));
        bad_sale.gallery = vec![src(picture(dir.path(), "g.jpg", 5))];
        bad_sale.sale = Some(NewSaleInput {
            collector_id: Some("inesistente".into()), new_collector_name: None, amount_cents: 1_000,
            sold_at: "2026-11-21".into(), notes: None, tax_cents: 0, shipping_cents: 0, payment: None,
        });
        assert!(create_artwork_full_core(&db, bad_sale).is_err());
        let mut too_much = new_artwork("Spese eccessive", None);
        too_much.cover = Some(src(picture(dir.path(), "c2.jpg", 6)));
        too_much.sale = Some(NewSaleInput {
            collector_id: None, new_collector_name: Some("Chi".into()), amount_cents: 1_000,
            sold_at: "2026-11-21".into(), notes: None, tax_cents: 900, shipping_cents: 900, payment: None,
        });
        assert!(create_artwork_full_core(&db, too_much).is_err());
        assert_eq!((count(&db, "artworks"), count(&db, "artwork_images"), count(&db, "sales"), count(&db, "collectors")), (0, 0, 0, 0));
        assert_eq!(media_files(&db), 0, "no orphan files");
        assert_eq!(create_artwork_full_core(&db, new_artwork("Prima vera", None)).unwrap().code, "ART-0001",
            "failed attempts must not consume archive numbers");
        let mut sold_without_sale = new_artwork("Venduta senza vendita", None);
        sold_without_sale.artwork.status = "sold".into();
        assert!(create_artwork_full_core(&db, sold_without_sale).is_err());
    }

    #[test]
    fn a_sale_can_be_registered_with_an_instant_payment_or_an_installment_plan() {
        use crate::installments::{InstallmentInput, PaymentInput};
        let (_dir, db, artwork, collector) = sale_fixture();
        let mut input = sale_input(&artwork, &collector, "2026-11-21");
        input.payment = Some(PaymentInput { mode: "INSTALLMENTS".into(), received_cents: Some(2_000), received_at: Some("2026-11-21".into()),
            method: Some("bank_transfer".into()), reference: Some(" Acconto ".into()), installments: vec![
                InstallmentInput { due_date: "2026-12-21".into(), amount_cents: 4_000, notes: None },
                InstallmentInput { due_date: "2027-01-21".into(), amount_cents: 6_000, notes: Some("Saldo".into()) }] });
        record_sale_core(&db, input).unwrap();
        let conn = db.conn.lock().unwrap();
        let received: (i64, String) = conn.query_row("SELECT amount_cents,reference FROM sale_receipts", [], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
        assert_eq!(received, (2_000, "Acconto".to_string()));
        let plan: i64 = conn.query_row("SELECT count(*) FROM sale_installments", [], |r| r.get(0)).unwrap();
        assert_eq!(plan, 2);
    }

    #[test]
    fn an_invalid_payment_cancels_the_whole_sale() {
        use crate::installments::{InstallmentInput, PaymentInput};
        let (_dir, db, artwork, collector) = sale_fixture();
        let mut input = sale_input(&artwork, &collector, "2026-11-21");
        input.payment = Some(PaymentInput { mode: "INSTALLMENTS".into(), received_cents: None, received_at: None, method: None, reference: None,
            installments: vec![InstallmentInput { due_date: "2026-12-21".into(), amount_cents: 4_000, notes: None },
                InstallmentInput { due_date: "2027-01-21".into(), amount_cents: 5_000, notes: None }] });
        assert!(record_sale_core(&db, input).unwrap_err().contains("sommare"));
        let conn = db.conn.lock().unwrap();
        let (sales, status): (i64, String) = (
            conn.query_row("SELECT count(*) FROM sales", [], |r| r.get(0)).unwrap(),
            conn.query_row("SELECT status FROM artworks WHERE id=?1", params![artwork], |r| r.get(0)).unwrap());
        assert_eq!((sales, status.as_str()), (0, "available"), "no half-registered sale remains");
    }

    #[test]
    fn a_raw_file_can_be_attached_at_creation_and_disappears_with_the_artwork() {
        let dir = tempfile::tempdir().unwrap();
        let db = crate::db::open(dir.path().join("archive")).unwrap();
        let source = dir.path().join("scatto.NEF");
        fs::write(&source, [b'I', b'I', b'*', 0, 1, 2, 3]).unwrap();
        let mut input = new_artwork("Con RAW", None);
        input.raw_path = Some(source.to_string_lossy().into_owned());
        let saved = create_artwork_full_core(&db, input).unwrap();
        let path: String = db.conn.lock().unwrap().query_row("SELECT media_path FROM artwork_raw_files WHERE artwork_id=?1", params![saved.id], |r| r.get(0)).unwrap();
        assert!(db.directory.join(&path).is_file());
        // A failing creation leaves no RAW copy behind.
        let mut failing = new_artwork("Fallita", None);
        failing.raw_path = Some(source.to_string_lossy().into_owned());
        failing.artwork.status = "sold".into();
        assert!(create_artwork_full_core(&db, failing).is_err());
        assert_eq!(fs::read_dir(db.directory.join("media")).unwrap().count(), 1);
        delete_artwork_core(&db, &saved.id, false).unwrap();
        assert!(!db.directory.join(&path).exists(), "the RAW file is removed with its artwork");
    }
    #[test]
    fn photographs_can_be_edited_while_the_artwork_is_created_and_the_original_is_kept() {
        let dir = tempfile::tempdir().unwrap();
        let db = crate::db::open(dir.path().join("archive")).unwrap();
        let mut input = new_artwork("Con modifiche", None);
        let mut cover = src(picture(dir.path(), "copertina.jpg", 3));
        cover.operations = vec![crate::imaging::Operation::Rotate { degrees: 90 }];
        input.cover = Some(cover);
        let mut gallery = src(picture(dir.path(), "extra.jpg", 4));
        gallery.operations = vec![crate::imaging::Operation::Flip { horizontal: true, vertical: false }];
        input.gallery = vec![gallery, src(picture(dir.path(), "senza.jpg", 5))];
        let saved = create_artwork_full_core(&db, input).unwrap();
        let conn = db.conn.lock().unwrap();
        let (revisions, edits): (i64, i64) = conn.query_row("SELECT count(*),sum(kind='EDIT') FROM media_revisions", [], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
        assert_eq!((revisions, edits), (5, 2), "three originals plus two edited versions");
        let cover_path = saved.image_path.clone().unwrap();
        let (width, height) = crate::imaging::dimensions(&fs::read(db.directory.join(&cover_path)).unwrap()).unwrap();
        assert_eq!((width, height), (12, 16), "the artwork shows the rotated version (the source was 16x12)");
        let current: String = conn.query_row("SELECT r.image_path FROM artworks a JOIN media_items i ON i.id=a.image_media_id JOIN media_revisions r ON r.id=i.current_revision_id", [], |r| r.get(0)).unwrap();
        assert_eq!(current, cover_path);
        let original_exists: i64 = conn.query_row("SELECT count(*) FROM media_revisions WHERE kind='ORIGINAL'", [], |r| r.get(0)).unwrap();
        assert_eq!(original_exists, 3);
        let linked: i64 = conn.query_row("SELECT count(*) FROM artwork_images WHERE media_id IS NOT NULL", [], |r| r.get(0)).unwrap();
        assert_eq!(linked, 2);
    }

    #[test]
    fn a_library_picture_can_be_used_for_a_new_artwork_but_not_edited_there() {
        let dir = tempfile::tempdir().unwrap();
        let db = crate::db::open(dir.path().join("archive")).unwrap();
        let file = picture(dir.path(), "libreria.jpg", 6);
        let item = crate::media::import_core(&db, &[file]).unwrap().imported.remove(0);
        let mut input = new_artwork("Dalla libreria", None);
        input.cover = Some(crate::media::PhotoSource { media_id: Some(item.id.clone()), ..Default::default() });
        let saved = create_artwork_full_core(&db, input).unwrap();
        assert_eq!(saved.image_path.as_deref(), Some(item.image_path.as_str()));
        let revisions: i64 = db.conn.lock().unwrap().query_row("SELECT count(*) FROM media_revisions", [], |r| r.get(0)).unwrap();
        assert_eq!(revisions, 1, "no copy is made");
        let mut editing = new_artwork("Con modifica", None);
        editing.cover = Some(crate::media::PhotoSource { media_id: Some(item.id.clone()),
            operations: vec![crate::imaging::Operation::Rotate { degrees: 90 }], ..Default::default() });
        assert!(create_artwork_full_core(&db, editing).unwrap_err().contains("media center"));
        let mut missing = new_artwork("Mancante", None);
        missing.cover = Some(crate::media::PhotoSource { media_id: Some("sconosciuta".into()), ..Default::default() });
        assert!(create_artwork_full_core(&db, missing).is_err());
        let mut both = new_artwork("Ambigua", None);
        both.cover = Some(crate::media::PhotoSource { media_id: Some(item.id), path: Some("x".into()), ..Default::default() });
        assert!(create_artwork_full_core(&db, both).is_err());
    }

    #[test]
    fn a_failure_after_editing_removes_every_new_file_original_and_edited() {
        let dir = tempfile::tempdir().unwrap();
        let db = crate::db::open(dir.path().join("archive")).unwrap();
        let mut input = new_artwork("Fallirà", None);
        let mut cover = src(picture(dir.path(), "c.jpg", 2));
        cover.operations = vec![crate::imaging::Operation::Rotate { degrees: 90 }];
        input.cover = Some(cover);
        input.sale = Some(NewSaleInput { collector_id: Some("inesistente".into()), new_collector_name: None, amount_cents: 100,
            sold_at: "2026-11-21".into(), notes: None, tax_cents: 0, shipping_cents: 0, payment: None });
        assert!(create_artwork_full_core(&db, input).is_err());
        assert_eq!(fs::read_dir(db.directory.join("media")).unwrap().count(), 0);
        let items: i64 = db.conn.lock().unwrap().query_row("SELECT count(*) FROM media_items", [], |r| r.get(0)).unwrap();
        assert_eq!(items, 0, "the catalogue rolled back with the artwork");
    }

    #[test]
    fn certificates_take_the_artist_from_the_settings_and_record_language_and_place() {
        let (_dir, db, artwork, _collector) = sale_fixture();
        let plain = |artist: Option<&str>, language: Option<&str>| CertificateInput {
            artwork_id: artwork.clone(), artist_name: artist.map(String::from), collector_name: None, notes: None,
            language: language.map(String::from), place: Some("  Verona ".into()), site_tenant_id: None, materials:None,artwork_type:None,signature_position:None,
        };
        // No artist in the settings and none typed: refused, and no number is consumed.
        let error = issue_certificate_core(&db, plain(None, None)).unwrap_err();
        assert!(error.contains("nome dell'artista"), "{error}");
        db.conn.lock().unwrap().execute("UPDATE studio_settings SET artist_name='Maria Rossi' WHERE singleton=1", []).unwrap();
        let from_settings = issue_certificate_core(&db, plain(Some("  "), Some("bilingual"))).unwrap();
        assert_eq!(from_settings.artist_name, "Maria Rossi");
        assert_eq!((from_settings.language.as_str(), from_settings.issued_place.as_deref()), ("bilingual", Some("Verona")));
        let typed = issue_certificate_core(&db, plain(Some("Altro Nome"), None)).unwrap();
        assert_eq!((typed.artist_name.as_str(), typed.language.as_str()), ("Altro Nome", "it"));
        assert!(issue_certificate_core(&db, plain(None, Some("fr"))).unwrap_err().contains("Lingua"));
        assert!(from_settings.serial.ends_with("000001") && typed.serial.ends_with("000002"));
    }

    #[test]
    fn a_stage_name_is_shown_while_the_full_name_signs_the_declaration() {
        let (_dir, db, artwork, _collector) = sale_fixture();
        let input = || CertificateInput { artwork_id: artwork.clone(), artist_name: None, collector_name: None, notes: None, language: None, place: None, site_tenant_id: None,materials:None,artwork_type:None,signature_position:None };
        db.conn.lock().unwrap().execute("UPDATE studio_settings SET artist_name='Maria Rossi',artist_alias='Mara R.' WHERE singleton=1", []).unwrap();
        let certificate = issue_certificate_core(&db, input()).unwrap();
        assert_eq!((certificate.artist_name.as_str(), certificate.declarant_name.as_deref()), ("Mara R.", Some("Maria Rossi")));
        // Only a stage name: it is both the display and the signing name.
        db.conn.lock().unwrap().execute("UPDATE studio_settings SET artist_name=NULL WHERE singleton=1", []).unwrap();
        let alias_only = issue_certificate_core(&db, input()).unwrap();
        assert_eq!((alias_only.artist_name.as_str(), alias_only.declarant_name.as_deref()), ("Mara R.", Some("Mara R.")));
    }

    #[test]
    fn issue_skips_original_and_corrected_serials_without_modifying_them() {
        let (_dir, db, artwork, _collector) = sale_fixture();
        let year = Local::now().year();
        let first = format!("rs-{year}-000001");
        let second = format!("RS-{year}-000002");
        {
            let c = db.conn.lock().unwrap();
            c.execute("INSERT INTO certificates(id,artwork_id,serial,issued_at,artist_name,snapshot_json,created_at) VALUES('import',?1,?2,'2026-01-01','A','{}','t')", params![artwork,first]).unwrap();
            c.execute("INSERT INTO certificate_local_corrections(certificate_id,serial,issued_at,artist_name,language,snapshot_json) VALUES('import',?1,'2026-01-01','A','it','{}')",params![second]).unwrap();
        }
        let input = || CertificateInput { artwork_id: artwork.clone(), artist_name: Some("A".into()), collector_name: None, notes: None, language: None, place: None, site_tenant_id: None, materials: None, artwork_type: None, signature_position: None };
        let mut bad = input();
        bad.site_tenant_id = Some("bad/tenant".into());
        assert!(issue_certificate_core(&db,bad).is_err());
        assert_eq!(db.conn.lock().unwrap().query_row("SELECT last_number FROM certificate_counter",[],|r|r.get::<_,i64>(0)).unwrap(),0);
        let issued = issue_certificate_core(&db,input()).unwrap();
        assert_eq!(issued.serial,format!("RS-{year}-000003"));
        let c = db.conn.lock().unwrap();
        let (original, snapshot):(String,String)=c.query_row("SELECT serial,snapshot_json FROM certificates WHERE id='import'",[],|r|Ok((r.get(0)?,r.get(1)?))).unwrap();
        assert_eq!(original,first);
        assert_eq!(snapshot,"{}");
        assert_eq!(c.query_row("SELECT serial FROM certificate_local_corrections WHERE certificate_id='import'",[],|r|r.get::<_,String>(0)).unwrap(),second);
        assert_eq!(c.query_row("SELECT last_number FROM certificate_counter",[],|r|r.get::<_,i64>(0)).unwrap(),3);
        c.execute("DELETE FROM certificates WHERE id=?1",params![issued.id]).unwrap();
        drop(c);
        assert_eq!(issue_certificate_core(&db,input()).unwrap().serial,format!("RS-{year}-000004"));
    }

    #[test]
    fn certificates_use_the_local_calendar_and_unique_increasing_serials() {
        let (_dir, db, artwork, _collector) = sale_fixture();
        let input = || CertificateInput {
            artwork_id: artwork.clone(), artist_name: Some("Artista".into()),
            collector_name: None, notes: None, language: None, place: None, site_tenant_id: None,materials:None,artwork_type:None,signature_position:None,
        };
        let first = issue_certificate_core(&db, input()).unwrap();
        let second = issue_certificate_core(&db, input()).unwrap();
        let today = Local::now();
        assert_eq!(first.issued_at, today.format("%Y-%m-%d").to_string());
        assert!(first.serial.starts_with(&format!("RS-{}-", today.year())), "{}", first.serial);
        assert!(first.serial.ends_with("000001") && second.serial.ends_with("000002"));
        assert!(issue_certificate_core(&db, CertificateInput {
            artwork_id: "missing".into(), artist_name: Some("A".into()), collector_name: None, notes: None, language: None, place: None, site_tenant_id: None,materials:None,artwork_type:None,signature_position:None,
        }).is_err());
        let counter: i64 = db.conn.lock().unwrap()
            .query_row("SELECT last_number FROM certificate_counter", [], |r| r.get(0)).unwrap();
        assert_eq!(counter, 2, "a rejected certificate must not consume a number");
    }

    #[test]
    fn certificate_and_website_queue_commit_together() {
        let (_dir,db,artwork,_collector)=sale_fixture();
        let input=|tenant:&str|CertificateInput { artwork_id:artwork.clone(),artist_name:Some("Artista".into()),
            collector_name:None,notes:None,language:None,place:None,site_tenant_id:Some(tenant.into()),materials:None,artwork_type:None,signature_position:None };
        assert!(issue_certificate_core(&db,input("bad/tenant")).is_err());
        { let c=db.conn.lock().unwrap();
          assert_eq!(c.query_row("SELECT count(*) FROM certificates",[],|r|r.get::<_,i64>(0)).unwrap(),0);
          assert_eq!(c.query_row("SELECT last_number FROM certificate_counter",[],|r|r.get::<_,i64>(0)).unwrap(),0); }
        let cert=issue_certificate_core(&db,input("artist")).unwrap();
        let c=db.conn.lock().unwrap();
        assert_eq!(c.query_row("SELECT state FROM site_certificate_publications WHERE certificate_id=?1",[&cert.id],|r|r.get::<_,String>(0)).unwrap(),"pending");
    }

    #[test]
    fn certificate_extra_fields_are_frozen_and_sent_to_site_queue() {
        let (_dir,db,artwork,_collector)=sale_fixture();
        let cert=issue_certificate_core(&db,CertificateInput {artwork_id:artwork,artist_name:Some("Artista".into()),collector_name:None,
          notes:None,language:None,place:None,site_tenant_id:Some("artist".into()),materials:Some("Pigmenti".into()),
          artwork_type:Some("Dipinto".into()),signature_position:Some("In basso".into())}).unwrap();
        let snapshot:serde_json::Value=serde_json::from_str(&cert.snapshot_json).unwrap();
        assert_eq!(snapshot["materials"],"Pigmenti");
        let c=db.conn.lock().unwrap();let raw:String=c.query_row("SELECT snapshot_json FROM site_certificate_publications WHERE certificate_id=?1",[&cert.id],|r|r.get(0)).unwrap();
        let online:serde_json::Value=serde_json::from_str(&raw).unwrap();
        assert_eq!(online["materials"],"Pigmenti");assert_eq!(online["artworkType"],"Dipinto");assert_eq!(online["signaturePosition"],"In basso");
    }

    #[test]
    fn partial_media_write_failure_cleans_temp_and_preserves_existing_photos() {
        let dir = tempfile::tempdir().unwrap();
        let media = dir.path().join("media");
        fs::create_dir(&media).unwrap();
        fs::write(media.join("existing.png"), b"untouched").unwrap();

        // Simulate a disk that fills after part of the photo has been written.
        // The helper must not leak a .tmp file into future archive backups.
        let failure = store_media_with_writer(dir.path(), b"abcdefgh", "png", |temp, bytes| {
            fs::write(temp, &bytes[..4])?;
            Err(std::io::Error::from_raw_os_error(if cfg!(windows) { 112 } else { 28 }))
        }).unwrap_err();
        assert!(failure.contains("Spazio su disco"), "{failure}");
        let remaining = fs::read_dir(&media).unwrap()
            .map(|item| item.unwrap().file_name()).collect::<Vec<_>>();
        assert_eq!(remaining, vec![std::ffi::OsString::from("existing.png")]);
        assert_eq!(fs::read(media.join("existing.png")).unwrap(), b"untouched");

        let relative = store_media(dir.path(), b"valid-image-bytes", "png").unwrap();
        assert_eq!(fs::read(dir.path().join(relative)).unwrap(), b"valid-image-bytes");
    }

    #[test]
    fn collector_edit_never_recreates_a_deleted_record() {
        let dir = tempfile::tempdir().unwrap();
        let db = crate::db::open(dir.path().to_path_buf()).unwrap();
        let created = crate::collectors::save_collector_core(&db, collector_edit_input(None, "Original")).unwrap();
        let changed = crate::collectors::save_collector_core(&db,
            collector_edit_input(Some(created.id.clone()), "Edited")).unwrap();
        assert_eq!(changed.id, created.id);
        assert_eq!(changed.name, "Edited");
        db.conn.lock().unwrap().execute("DELETE FROM collectors WHERE id=?1",
            params![created.id]).unwrap();
        let error = crate::collectors::save_collector_core(&db,
            collector_edit_input(Some(created.id.clone()), "Resurrected")).unwrap_err();
        assert!(error.contains("non trovato"));
        let count: i64 = db.conn.lock().unwrap().query_row(
            "SELECT count(*) FROM collectors", [], |row| row.get(0)).unwrap();
        assert_eq!(count, 0, "a stale editor must not silently insert a collector");
    }
}
