//! Editable local copies of imported data. Source identity and provenance remain intact.
use crate::db::Database;
use chrono::{NaiveDate, Utc};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use sha2::{Digest, Sha256};
use tauri::State;
use uuid::Uuid;

fn err(e: impl std::fmt::Display) -> String { crate::util::friendly(e) }

#[derive(Clone, Debug, Serialize)]
pub struct ImportedDetails {
    pub source_status: Option<String>,
    pub local_status: Option<String>,
    pub native_status: String,
    pub revision: String,
    pub data: Value,
}

#[derive(Debug, Deserialize)]
pub struct ImportedEdit {
    expected_revision: String,
    section: String,
    item_id: Option<String>,
    patch: Map<String, Value>,
}

#[derive(Debug, Serialize)]
pub struct ImportedRevision {
    pub id: String,
    pub section: String,
    pub item_id: Option<String>,
    pub saved_at: String,
}

struct StateRow {
    source_status: Option<String>, local_status: Option<String>, native_status: String, payload: String,
}
impl StateRow {
    fn revision(&self) -> String {
        let mut hash = Sha256::new();
        for s in [&self.payload, self.local_status.as_deref().unwrap_or(""), &self.native_status] {
            hash.update((s.len() as u64).to_be_bytes()); hash.update(s.as_bytes());
        }
        format!("{:x}", hash.finalize())
    }
    fn details(&self) -> Result<ImportedDetails, String> {
        Ok(ImportedDetails { source_status: self.source_status.clone(), local_status: self.local_status.clone(), native_status: self.native_status.clone(),
            revision: self.revision(), data: serde_json::from_str(&self.payload).map_err(|_| "Dati importati non leggibili".to_string())? })
    }
}
fn state(conn: &Connection, artwork_id: &str) -> Result<Option<StateRow>, String> {
    conn.query_row("SELECT d.source_status,d.local_status,a.status,d.payload_json FROM imported_artwork_details d JOIN artworks a ON a.id=d.artwork_id WHERE d.artwork_id=?1",
        params![artwork_id], |r| Ok(StateRow { source_status:r.get(0)?, local_status:r.get(1)?, native_status:r.get(2)?, payload:r.get(3)? }))
        .optional().map_err(err)
}
fn read(db: &Database, artwork_id: &str) -> Result<Option<ImportedDetails>, String> {
    let conn = db.conn.lock().map_err(err)?;
    state(&conn, artwork_id)?.map(|row| row.details()).transpose()
}

fn editable(section: &str, field: &str) -> bool {
    let fields: &[&str] = match section {
        "opera" => &["sottotitolo","titolo_en","sottotitolo_en","descrizione_en","testo_poetico","testo_poetico_en",
            "data_inizio_realizzazione","data_fine_realizzazione","mese_realizzazione","giorno_realizzazione",
            "supporto_dettaglio","note_private","opera_unica","cornice_descrizione","vernice_finale",
            "pubblica_sul_sito","video_tipo","video_url","video_embed_url","video_mostra_sul_sito"],
        "asset" => &["titolo","descrizione","contenuto_testo","contenuto_json"],
        "analisi" => &["sintesi_breve","testo_ricerca","parole_chiave","tag_archivio","analisi_corrente_json"],
        "interpretazioni" => &["titolo","significato_personale","intenzione_opera","contesto_personale","contesto_serie","simboli_spiegati","temi_dichiarati","note_private"],
        "sintesi" => &["titolo","sintesi_breve","testo_catalogo","testo_collezionista","testo_social","testo_tecnico","testo_poetico_curatoriale","contenuto_json"],
        "dna" => &["dna_json","figurazione","astrazione","simbolismo","narrativita","spiritualita","tensione_emotiva","luminosita","contrasto","calore_cromatico","densita_compositiva","complessita_tecnica","matericita","monumentalita","intimita","forza_curatoriale","confidenza_generale"],
        "bozze" => &["rationale","proposed_changes","change_summary","visual_evidence"],
        "eventi" | "cronologia" => &["titolo","descrizione","dati_evento"],
        "tag" => &["nome","tipo"],
        _ => &[],
    };
    fields.contains(&field)
}
fn json_field(field: &str) -> bool {
    matches!(field, "contenuto_json" | "analisi_corrente_json" | "parole_chiave" | "tag_archivio" |
        "simboli_spiegati" | "temi_dichiarati" | "dna_json" | "proposed_changes" | "change_summary" | "visual_evidence" | "dati_evento")
}
fn number_field(field: &str) -> bool {
    matches!(field, "mese_realizzazione" | "giorno_realizzazione" | "figurazione" | "astrazione" | "simbolismo" | "narrativita" |
        "spiritualita" | "tensione_emotiva" | "luminosita" | "contrasto" | "calore_cromatico" | "densita_compositiva" |
        "complessita_tecnica" | "matericita" | "monumentalita" | "intimita" | "forza_curatoriale" | "confidenza_generale")
}
fn validate_field(field: &str, value: &Value) -> Result<(), String> {
    if value.is_null() { return Ok(()); }
    if json_field(field) {
        if !value.is_object() && !value.is_array() { return Err(format!("{field}: inserisci un oggetto o un elenco valido")); }
    } else if number_field(field) {
        let number = value.as_f64().filter(|n| n.is_finite()).ok_or_else(|| format!("{field}: numero non valido"))?;
        if field == "mese_realizzazione" && (number.fract() != 0.0 || !(1.0..=12.0).contains(&number)) { return Err("Mese non valido".into()); }
        if field == "giorno_realizzazione" && (number.fract() != 0.0 || !(1.0..=31.0).contains(&number)) { return Err("Giorno non valido".into()); }
    } else if matches!(field, "opera_unica" | "pubblica_sul_sito" | "video_mostra_sul_sito") {
        if !value.is_boolean() { return Err(format!("{field}: valore non valido")); }
    } else {
        let text = value.as_str().ok_or_else(|| format!("{field}: testo non valido"))?;
        if text.chars().count() > 200_000 { return Err(format!("{field}: testo troppo lungo")); }
        if matches!(field,"data_inizio_realizzazione" | "data_fine_realizzazione") && NaiveDate::parse_from_str(text, "%Y-%m-%d").is_err() {
            return Err("Data non valida: usa AAAA-MM-GG".into());
        }
        if field == "vernice_finale" && !["OPACA","LUCIDA","SATINATA"].contains(&text) { return Err("Tipo di vernice non valido".into()); }
    }
    Ok(())
}
fn identity(value: &Value) -> Option<String> {
    match value { Value::String(s) => Some(s.clone()), Value::Number(n) => Some(n.to_string()), _ => None }
}
fn target<'a>(data: &'a mut Value, section: &str, item_id: Option<&str>) -> Result<&'a mut Map<String, Value>, String> {
    if section == "opera" {
        if item_id.is_some() { return Err("Identificativo non valido".into()); }
        return data.get_mut("opera").and_then(Value::as_object_mut).ok_or_else(|| "Dati dell'opera non disponibili".into());
    }
    let id = item_id.ok_or("Elemento da modificare non specificato")?;
    let entries = data.get_mut(section).and_then(Value::as_array_mut).ok_or("Sezione non disponibile")?;
    let mut matches = entries.iter_mut().filter(|v| v.get("id").and_then(identity).as_deref() == Some(id));
    let entry = matches.next().ok_or("Elemento importato non trovato")?;
    if matches.next().is_some() { return Err("Identificativo importato ambiguo".into()); }
    entry.as_object_mut().ok_or_else(|| "Elemento importato non valido".into())
}
fn preserve_provenance(old: &Value, new: &Value) -> Result<(), String> {
    for key in ["_external_analysis","asset_type","asset_schema_version","id_opera","id_job","id_mission"] {
        if old.get(key) != new.get(key) { return Err(format!("Il dato di provenienza {key} non può essere modificato")); }
    }
    Ok(())
}
fn edit_data(data: &mut Value, edit: &ImportedEdit) -> Result<Option<String>, String> {
    let obj = target(data, &edit.section, edit.item_id.as_deref())?;
    let old_text = obj.get("contenuto_testo").cloned().unwrap_or(Value::Null);
    let old_json = obj.get("contenuto_json").cloned().unwrap_or(Value::Null);
    let mut local_status = None;
    for (field, value) in &edit.patch {
        if edit.section == "opera" && field == "stato_locale" {
            let status = value.as_str().filter(|s| ["DISPONIBILE","RISERVATA","VENDUTA","DONATA","COLLEZIONE_PRIVATA","IN_LAVORAZIONE","ARCHIVIATA"].contains(s))
                .ok_or("Stato locale non valido")?;
            local_status = Some(status.to_string()); continue;
        }
        if !editable(&edit.section, field) { return Err(format!("Il campo {field} non è modificabile")); }
        validate_field(field, value)?;
        if edit.section == "asset" && field == "contenuto_json" && old_json.is_object() { preserve_provenance(&old_json, value)?; }
        obj.insert(field.clone(), value.clone());
    }
    // Most source assets store the same summary twice. Keep the two copies in
    // sync only where they originally matched; never infer a relationship otherwise.
    if edit.section == "asset" && !old_text.is_null() && old_json.get("sintesi") == Some(&old_text) {
        let new_text = obj.get("contenuto_testo").cloned().unwrap_or(Value::Null);
        let new_summary = obj.get("contenuto_json").and_then(|j| j.get("sintesi")).cloned().unwrap_or(Value::Null);
        let text_changed = new_text != old_text;
        let summary_changed = new_summary != old_text;
        if text_changed && summary_changed && new_text != new_summary { return Err("Il testo e la sintesi strutturata non coincidono".into()); }
        if text_changed && !summary_changed {
            if let Some(json) = obj.get_mut("contenuto_json").and_then(Value::as_object_mut) { json.insert("sintesi".into(),new_text); }
        } else if summary_changed && !text_changed { obj.insert("contenuto_testo".into(),new_summary); }
    }
    Ok(local_status)
}
fn native_for_status(conn: &Connection, artwork_id: &str, status: &str) -> Result<&'static str, String> {
    let sale: bool = conn.query_row("SELECT EXISTS(SELECT 1 FROM sales WHERE artwork_id=?1)",params![artwork_id],|r|r.get(0)).map_err(err)?;
    if sale && status != "VENDUTA" { return Err("L'opera ha una vendita registrata: modifica prima la vendita".into()); }
    Ok(match status { "DISPONIBILE" => "available", "RISERVATA" => "reserved", "VENDUTA" if sale => "sold", _ => "archived" })
}
fn record_previous(conn: &Connection, artwork_id: &str, old: &StateRow, section: &str, item_id: Option<&str>) -> Result<(), String> {
    let id = Uuid::new_v4().to_string();
    let changed = conn.execute("INSERT INTO imported_artwork_revisions(id,artwork_id,previous_payload_json,previous_local_status,previous_native_status,section,item_id,saved_at) VALUES(?1,?2,?3,?4,?5,?6,?7,?8)",
        params![id,artwork_id,old.payload,old.local_status,old.native_status,section,item_id,Utc::now().to_rfc3339()]).map_err(err)?;
    if changed != 1 { return Err("Impossibile conservare la versione precedente".into()); }
    let exists: bool = conn.query_row("SELECT EXISTS(SELECT 1 FROM imported_artwork_revisions WHERE id=?1 AND artwork_id=?2 AND previous_payload_json=?3 AND previous_native_status=?4 AND previous_local_status IS ?5)",
        params![id,artwork_id,old.payload,old.native_status,old.local_status],|r|r.get(0)).map_err(err)?;
    if !exists { return Err("Impossibile verificare la versione precedente".into()); }
    Ok(())
}

/// Keep the editable imported payload in step with the main artwork form.
/// It participates in the same transaction and revision history as other edits.
pub(crate) fn sync_translations_from_artwork(conn: &Connection, artwork_id: &str) -> Result<(), String> {
    let Some(old) = state(conn, artwork_id)? else { return Ok(()); };
    let (title, description): (Option<String>, Option<String>) = conn.query_row(
        "SELECT title_en,description_en FROM artworks WHERE id=?1", [artwork_id], |r| Ok((r.get(0)?,r.get(1)?))
    ).map_err(err)?;
    let mut data: Value = serde_json::from_str(&old.payload).map_err(|_| "Dati importati non leggibili".to_string())?;
    let Some(opera) = data.get_mut("opera").and_then(Value::as_object_mut) else { return Ok(()); };
    let title = title.map(Value::String).unwrap_or(Value::Null);
    let description = description.map(Value::String).unwrap_or(Value::Null);
    if opera.get("titolo_en").unwrap_or(&Value::Null) == &title && opera.get("descrizione_en").unwrap_or(&Value::Null) == &description { return Ok(()); }
    opera.insert("titolo_en".into(), title);
    opera.insert("descrizione_en".into(), description);
    let payload = serde_json::to_string(&data).map_err(err)?;
    record_previous(conn, artwork_id, &old, "opera", None)?;
    persist(conn, artwork_id, &old, &payload, old.local_status.as_deref(), &old.native_status)?;
    Ok(())
}

/// Subtitle and poetic texts written outside the imported-data editor (AI review), with the same revision history.
/// Returns false when the artwork has no imported record to keep them in.
pub(crate) fn patch_opera(conn: &Connection, artwork_id: &str, patch: Map<String, Value>) -> Result<bool, String> {
    let Some(old) = state(conn, artwork_id)? else { return Ok(false); };
    let mut data: Value = serde_json::from_str(&old.payload).map_err(|_| "Dati importati non leggibili".to_string())?;
    let Some(opera) = data.get_mut("opera").and_then(Value::as_object_mut) else { return Ok(false); };
    let mut changed = false;
    for (field, value) in patch {
        if !editable("opera", &field) { return Err(format!("Il campo {field} non è modificabile")); }
        validate_field(&field, &value)?;
        if opera.get(&field).unwrap_or(&Value::Null) != &value { opera.insert(field, value); changed = true; }
    }
    if !changed { return Ok(true); }
    let payload = serde_json::to_string(&data).map_err(err)?;
    record_previous(conn, artwork_id, &old, "opera", None)?;
    persist(conn, artwork_id, &old, &payload, old.local_status.as_deref(), &old.native_status)?;
    Ok(true)
}

fn persist(conn: &Connection, artwork_id: &str, old: &StateRow, payload: &str, local_status: Option<&str>, native_status: &str) -> Result<ImportedDetails, String> {
    if payload.len() > 16 * 1024 * 1024 { return Err("Dati importati troppo grandi".into()); }
    let updated = conn.execute("UPDATE imported_artwork_details SET payload_json=?2,local_status=?3 WHERE artwork_id=?1 AND payload_json=?4 AND local_status IS ?5",
        params![artwork_id,payload,local_status,old.payload,old.local_status]).map_err(err)?;
    if updated != 1 { return Err("I dati sono cambiati: riapri la scheda e riprova".into()); }
    let data: Value = serde_json::from_str(payload).map_err(err)?;
    if let Some(opera) = data.get("opera").and_then(Value::as_object) {
        let parse = |key: &str| -> Option<Option<&str>> { match opera.get(key) {
            Some(Value::String(value)) => Some(Some(value.as_str())), Some(Value::Null) => Some(None), _ => None,
        }};
        let title = parse("titolo_en"); let description = parse("descrizione_en");
        if title.is_some() || description.is_some() {
            conn.execute("UPDATE artworks SET title_en=CASE WHEN ?2 THEN ?3 ELSE title_en END,description_en=CASE WHEN ?4 THEN ?5 ELSE description_en END,
                updated_at=CASE WHEN (?2 AND title_en IS NOT ?3) OR (?4 AND description_en IS NOT ?5) THEN ?6 ELSE updated_at END WHERE id=?1",
                params![artwork_id,title.is_some(),title.flatten(),description.is_some(),description.flatten(),Utc::now().to_rfc3339()]).map_err(err)?;
        }
    }
    if native_status != old.native_status {
        let n = conn.execute("UPDATE artworks SET status=?2,updated_at=?3 WHERE id=?1 AND status=?4",
            params![artwork_id,native_status,Utc::now().to_rfc3339(),old.native_status]).map_err(err)?;
        if n != 1 { return Err("Lo stato dell'opera è cambiato: riapri la scheda".into()); }
    }
    let final_row = state(conn,artwork_id)?.ok_or("Opera non trovata")?;
    if final_row.payload != payload || final_row.local_status.as_deref() != local_status || final_row.native_status != native_status || final_row.source_status != old.source_status {
        return Err("Impossibile verificare i dati salvati".into());
    }
    final_row.details()
}
fn save_core(db: &Database, artwork_id: &str, edit: ImportedEdit) -> Result<ImportedDetails, String> {
    if edit.patch.is_empty() { return Err("Nessuna modifica da salvare".into()); }
    let mut conn = db.conn.lock().map_err(err)?;
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate).map_err(err)?;
    let old = state(&tx,artwork_id)?.ok_or("Dati importati non trovati")?;
    if old.revision() != edit.expected_revision { return Err("I dati sono cambiati: riapri la scheda e riprova".into()); }
    let mut data: Value = serde_json::from_str(&old.payload).map_err(|_| "Dati importati non leggibili")?;
    let status = edit_data(&mut data,&edit)?;
    let native = match status.as_deref() { Some(s) => native_for_status(&tx,artwork_id,s)?, None => old.native_status.as_str() };
    let local = status.as_deref().or(old.local_status.as_deref());
    let payload = serde_json::to_string(&data).map_err(err)?;
    let result = if payload == old.payload && local == old.local_status.as_deref() && native == old.native_status { old.details()? }
    else {
        record_previous(&tx,artwork_id,&old,&edit.section,edit.item_id.as_deref())?;
        persist(&tx,artwork_id,&old,&payload,local,native)?
    };
    tx.commit().map_err(err)?;
    Ok(result)
}
fn history_core(db: &Database, artwork_id: &str) -> Result<Vec<ImportedRevision>, String> {
    let conn = db.conn.lock().map_err(err)?;
    let mut query = conn.prepare("SELECT id,section,item_id,saved_at FROM imported_artwork_revisions WHERE artwork_id=?1 ORDER BY saved_at DESC,id DESC").map_err(err)?;
    let rows = query.query_map(params![artwork_id], |r| Ok(ImportedRevision {id:r.get(0)?,section:r.get(1)?,item_id:r.get(2)?,saved_at:r.get(3)?})).map_err(err)?;
    rows.collect::<Result<Vec<_>,_>>().map_err(err)
}
fn restore_core(db: &Database, artwork_id: &str, revision_id: &str, expected: &str) -> Result<ImportedDetails, String> {
    let mut conn = db.conn.lock().map_err(err)?;
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate).map_err(err)?;
    let old = state(&tx,artwork_id)?.ok_or("Dati importati non trovati")?;
    if old.revision() != expected { return Err("I dati sono cambiati: riapri la scheda e riprova".into()); }
    let (payload,local,native): (String,Option<String>,String) = tx.query_row("SELECT previous_payload_json,previous_local_status,previous_native_status FROM imported_artwork_revisions WHERE id=?1 AND artwork_id=?2",
        params![revision_id,artwork_id],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?))).optional().map_err(err)?.ok_or("Versione precedente non trovata")?;
    let _: Value = serde_json::from_str(&payload).map_err(|_| "Versione precedente non leggibile")?;
    let sale: bool = tx.query_row("SELECT EXISTS(SELECT 1 FROM sales WHERE artwork_id=?1)",params![artwork_id],|r|r.get(0)).map_err(err)?;
    if (native == "sold") != sale { return Err("La vendita dell'opera è cambiata: impossibile ripristinare automaticamente questa versione".into()); }
    record_previous(&tx,artwork_id,&old,"restore",Some(revision_id))?;
    let result = persist(&tx,artwork_id,&old,&payload,local.as_deref(),&native)?;
    tx.commit().map_err(err)?;
    Ok(result)
}

#[tauri::command]
pub fn imported_artwork_details(db: State<'_, Database>, artwork_id: String) -> Result<Option<ImportedDetails>, String> { read(&db, &artwork_id) }
#[tauri::command]
pub fn save_imported_artwork_details(db: State<'_, Database>, artwork_id: String, edit: ImportedEdit) -> Result<ImportedDetails, String> { save_core(&db,&artwork_id,edit) }
#[tauri::command]
pub fn imported_artwork_history(db: State<'_, Database>, artwork_id: String) -> Result<Vec<ImportedRevision>, String> { history_core(&db,&artwork_id) }
#[tauri::command]
pub fn restore_imported_artwork_revision(db: State<'_, Database>, artwork_id: String, revision_id: String, expected_revision: String) -> Result<ImportedDetails, String> { restore_core(&db,&artwork_id,&revision_id,&expected_revision) }

#[cfg(test)]
mod tests {
    use super::*;
    fn fixture() -> (tempfile::TempDir, Database) {
        let temp = tempfile::tempdir().unwrap(); let db = crate::db::open(temp.path().to_path_buf()).unwrap();
        {
            let c=db.conn.lock().unwrap();
            c.execute("INSERT INTO artworks(id,code,title,created_at,updated_at) VALUES('a','A','Opera','t','t')",[]).unwrap();
            c.execute("INSERT INTO imported_artwork_details(artwork_id,source,source_owner,source_id,source_status,payload_json,imported_at) VALUES('a','gestionale','1','42','DISPONIBILE',?1,'t')",params![r#"{"opera":{"sottotitolo":"Prima","id":42},"asset":[{"id":7,"tipo_asset":"ANALISI_VISIVA","contenuto_testo":"Inizio","contenuto_json":{"sintesi":"Inizio","asset_type":"ANALISI_VISIVA","_external_analysis":{"source":"x"}}}]}"#]).unwrap();
        }
        (temp,db)
    }
    fn edit(db:&Database, section:&str, id:Option<&str>, patch:Value) -> Result<ImportedDetails,String> {
        let revision=read(db,"a").unwrap().unwrap().revision;
        save_core(db,"a",ImportedEdit {expected_revision:revision,section:section.into(),item_id:id.map(str::to_owned),patch:patch.as_object().unwrap().clone()})
    }
    #[test]
    fn translated_details_stay_in_sync_and_restore() {
        let (_tmp,db)=fixture();
        let first = edit(&db,"opera",None,serde_json::json!({"titolo_en":"First","descrizione_en":"Description"})).unwrap();
        let before = read(&db,"a").unwrap().unwrap();
        assert_eq!(first.revision,before.revision);
        let previous = history_core(&db,"a").unwrap();
        let after = edit(&db,"opera",None,serde_json::json!({"titolo_en":"Second"})).unwrap();
        let c = db.conn.lock().unwrap();
        let title: Option<String> = c.query_row("SELECT title_en FROM artworks WHERE id='a'", [], |r| r.get(0)).unwrap();
        assert_eq!(title.as_deref(), Some("Second"));
        drop(c);
        let history = history_core(&db,"a").unwrap();
        let revision = history.iter().find(|h| h.id != previous[0].id).unwrap();
        restore_core(&db,"a",&revision.id,&after.revision).unwrap();
        let c = db.conn.lock().unwrap();
        let title: Option<String> = c.query_row("SELECT title_en FROM artworks WHERE id='a'", [], |r| r.get(0)).unwrap();
        assert_eq!(title.as_deref(), Some("First"));
    }
    #[test]
    fn edits_preserve_provenance_and_can_restore_previous_versions() {
        let (_tmp,db)=fixture();
        let after=edit(&db,"opera",None,serde_json::json!({"sottotitolo":"Dopo"})).unwrap();
        assert_eq!(after.data["opera"]["sottotitolo"],"Dopo");
        let after=edit(&db,"asset",Some("7"),serde_json::json!({"contenuto_testo":"Corretto"})).unwrap();
        assert_eq!(after.data["asset"][0]["contenuto_json"]["sintesi"],"Corretto");
        assert_eq!(after.data["asset"][0]["contenuto_json"]["_external_analysis"]["source"],"x");
        let hist=history_core(&db,"a").unwrap(); assert_eq!(hist.len(),2);
        let restored=restore_core(&db,"a",&hist[0].id,&after.revision).unwrap();
        assert_eq!(restored.data["asset"][0]["contenuto_testo"],"Inizio");
        assert_eq!(restored.data["opera"]["sottotitolo"],"Dopo");
        assert_eq!(history_core(&db,"a").unwrap().len(),3);
    }
    #[test]
    fn stale_or_unapproved_patches_do_not_change_data() {
        let (_tmp,db)=fixture(); let before=read(&db,"a").unwrap().unwrap();
        assert!(save_core(&db,"a",ImportedEdit {expected_revision:"old".into(),section:"opera".into(),item_id:None,patch:serde_json::json!({"sottotitolo":"x"}).as_object().unwrap().clone()}).is_err());
        assert!(edit(&db,"opera",None,serde_json::json!({"id":99})).is_err());
        assert!(edit(&db,"asset",Some("7"),serde_json::json!({"contenuto_json":{"sintesi":"x","asset_type":"other"}})).is_err());
        assert_eq!(read(&db,"a").unwrap().unwrap().revision,before.revision);
        assert!(history_core(&db,"a").unwrap().is_empty());
    }
    #[test]
    fn historical_status_can_change_without_inventing_a_sale() {
        let (_tmp,db)=fixture();
        let updated=edit(&db,"opera",None,serde_json::json!({"stato_locale":"VENDUTA"})).unwrap();
        assert_eq!(updated.source_status.as_deref(),Some("DISPONIBILE"));
        assert_eq!(updated.local_status.as_deref(),Some("VENDUTA"));
        let c=db.conn.lock().unwrap();
        assert_eq!(c.query_row("SELECT status FROM artworks WHERE id='a'",[],|r|r.get::<_,String>(0)).unwrap(),"archived");
        assert_eq!(c.query_row("SELECT count(*) FROM sales",[],|r|r.get::<_,i64>(0)).unwrap(),0);
    }
    #[test]
    fn structured_summary_stays_consistent_and_conflicts_roll_back() {
        let (_tmp,db)=fixture();
        let after=edit(&db,"asset",Some("7"),serde_json::json!({"contenuto_json":{"sintesi":"Nuova","asset_type":"ANALISI_VISIVA","_external_analysis":{"source":"x"}}})).unwrap();
        assert_eq!(after.data["asset"][0]["contenuto_testo"],"Nuova");
        let count=history_core(&db,"a").unwrap().len();
        assert!(edit(&db,"asset",Some("7"),serde_json::json!({"contenuto_testo":"A","contenuto_json":{"sintesi":"B","asset_type":"ANALISI_VISIVA","_external_analysis":{"source":"x"}}})).is_err());
        assert_eq!(read(&db,"a").unwrap().unwrap().revision,after.revision);
        assert_eq!(history_core(&db,"a").unwrap().len(),count);
    }
    #[test]
    fn failed_write_does_not_leave_a_history_entry() {
        let (_tmp,db)=fixture();
        let before=read(&db,"a").unwrap().unwrap();
        db.conn.lock().unwrap().execute_batch("CREATE TRIGGER ignore_import_update BEFORE UPDATE ON imported_artwork_details BEGIN SELECT RAISE(IGNORE); END;").unwrap();
        assert!(edit(&db,"opera",None,serde_json::json!({"sottotitolo":"Non salvato"})).is_err());
        assert_eq!(read(&db,"a").unwrap().unwrap().revision,before.revision);
        assert!(history_core(&db,"a").unwrap().is_empty());
    }
}
