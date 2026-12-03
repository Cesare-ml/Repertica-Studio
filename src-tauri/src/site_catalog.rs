//! Reconciliation of historical archive identifiers with an authenticated
//! personal-site catalog. Read-only transport; no publication or local mutations.
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use crate::{auction_online::{self, AuctionSession}, db::Database};
use tauri::State;
use std::collections::{BTreeMap, BTreeSet};

const SOURCE: &str = "gestionale-opere";
const MAX_BATCH: usize = 100;

fn source_id(value: &str) -> bool {
    !value.is_empty() && value.len() <= 10 && !value.starts_with('0')
        && value.bytes().all(|b| b.is_ascii_digit())
        && value.parse::<i32>().is_ok_and(|n| n > 0)
}

/// The caller must obtain this owner from a verified server-side identity
/// mapping, not a local profile, tenant slug, or user-supplied ID.
#[derive(Debug, PartialEq, Eq)]
pub(crate) struct CatalogLink {
    pub artwork_id: String,
    pub source_id: String,
}

pub(crate) fn links_for_owner(conn: &Connection, verified_source_owner: &str)
    -> Result<Vec<CatalogLink>, String>
{
    if !source_id(verified_source_owner) { return Err("invalid_source_owner".into()); }
    let mut statement = conn.prepare(
        "SELECT a.id, d.source_id FROM imported_artwork_details d
         JOIN artworks a ON a.id = d.artwork_id
         WHERE d.source = ?1 AND d.source_owner = ?2 ORDER BY d.source_id"
    ).map_err(|_| "archive_unavailable")?;
    let rows = statement.query_map(params![SOURCE, verified_source_owner], |r| {
        Ok(CatalogLink { artwork_id: r.get(0)?, source_id: r.get(1)? })
    }).map_err(|_| "archive_unavailable")?;
    let mut result = Vec::new();
    let mut seen = BTreeSet::new();
    for row in rows {
        let link = row.map_err(|_| "archive_unavailable")?;
        if !source_id(&link.source_id) || !seen.insert(link.source_id.clone()) {
            return Err("ambiguous_catalog_mapping".into());
        }
        result.push(link);
    }
    Ok(result)
}

pub(crate) fn batches(links: &[CatalogLink]) -> impl Iterator<Item = &[CatalogLink]> {
    links.chunks(MAX_BATCH)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CatalogResponse {
    enabled: bool,
    source: String,
    live_observed_at: Option<String>,
    artworks: Vec<RemoteArtwork>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RemoteArtwork {
    source_id: String,
    selected_for_site: bool,
    has_main_image: bool,
    revision: Option<String>,
    live_present: Option<bool>,
}

/// Catalog intent is not proof of a live deployment. Missing records are
/// unknown rather than unpublished; no historical import flag is trusted.
#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "state", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub(crate) enum CatalogState {
    Unknown,
    NotSelected { revision: Option<String>, live_present: Option<bool>, live_observed_at: Option<String> },
    Selected { has_main_image: bool, revision: Option<String>, live_present: Option<bool>, live_observed_at: Option<String> },
}

pub(crate) fn reconcile_batch(
    links: &[CatalogLink], body: &[u8]
) -> Result<BTreeMap<String, CatalogState>, String> {
    if links.is_empty() || links.len() > MAX_BATCH || body.len() > 262_144 {
        return Err("invalid_catalog_response".into());
    }
    let response: CatalogResponse = serde_json::from_slice(body)
        .map_err(|_| "invalid_catalog_response")?;
    if !response.enabled || response.source != "catalog" {
        return Err("catalog_not_authorized".into());
    }
    // Presence is an observation of the public catalog, not proof of metadata parity.
    let observed = response.live_observed_at.filter(|value| value.len() <= 40 && chrono::DateTime::parse_from_rfc3339(value).is_ok());
    let mut by_source = BTreeMap::new();
    let mut states = BTreeMap::new();
    for link in links {
        if !source_id(&link.source_id)
            || by_source.insert(link.source_id.as_str(), link.artwork_id.as_str()).is_some()
            || states.insert(link.artwork_id.clone(), CatalogState::Unknown).is_some()
        {
            return Err("ambiguous_catalog_mapping".into());
        }
    }
    let mut seen = BTreeSet::new();
    for row in response.artworks {
        let local = by_source.get(row.source_id.as_str()).ok_or("invalid_catalog_response")?;
        if !seen.insert(row.source_id) ||
            row.revision.as_ref().is_some_and(|s| s.is_empty() || s.len() > 128 || s.chars().any(char::is_control))
        {
            return Err("invalid_catalog_response".into());
        }
        let live_present = row.live_present.filter(|_| observed.is_some());
        let live_observed_at = observed.clone().filter(|_| live_present.is_some());
        let state = if row.selected_for_site {
            CatalogState::Selected { has_main_image: row.has_main_image, revision: row.revision, live_present, live_observed_at }
        } else {
            CatalogState::NotSelected { revision: row.revision, live_present, live_observed_at }
        };
        states.insert((*local).to_owned(), state);
    }
    Ok(states)
}

// Same-origin routes reserved for the owner-only pilot. The server must
// explicitly route them to the historical archive; no fallback or token forwarding.
const CAPABILITY_PATH: &str = "/api/artist-site/desktop/repertica-capability";
const STATES_PATH: &str = "/api/artist-site/desktop/repertica-artwork-states";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Capability {
    enabled: bool,
    source: String,
    source_owner: String,
}

fn verified_owner(body: &[u8]) -> Result<String, String> {
    let grant: Capability = serde_json::from_slice(body).map_err(|_| "invalid_catalog_response")?;
    if !grant.enabled || grant.source != SOURCE || !source_id(&grant.source_owner) {
        return Err("catalog_not_authorized".into());
    }
    Ok(grant.source_owner)
}

fn check_batch_owner(body: &[u8], owner: &str) -> Result<(), String> {
    let parsed: serde_json::Value = serde_json::from_slice(body).map_err(|_| "invalid_catalog_response")?;
    if parsed.get("sourceOwner").and_then(serde_json::Value::as_str) != Some(owner) {
        return Err("catalog_not_authorized".into());
    }
    Ok(())
}

async fn get_catalog(client: &reqwest::Client, session: &AuctionSession, revision: u64,
    bearer: &str, path: &str, ids: Option<&str>) -> Result<Vec<u8>, String> {
    if !session.is_current(revision) { return Err("sign_in_required".into()); }
    let mut url = reqwest::Url::parse(&format!("{}{path}", auction_online::STUDIO_ORIGIN))
        .map_err(|_| "invalid_catalog_request")?;
    if let Some(ids) = ids { url.query_pairs_mut().append_pair("ids", ids); }
    let mut reply = client.get(url).bearer_auth(bearer).header("Accept", "application/json")
        .send().await.map_err(|_| "network_unavailable")?;
    if reply.status() != reqwest::StatusCode::OK
        || !reply.headers().get(reqwest::header::CONTENT_TYPE).and_then(|v| v.to_str().ok())
            .is_some_and(|v| v.split(';').next().is_some_and(|v| v.trim().eq_ignore_ascii_case("application/json"))) {
        return Err("catalog_not_authorized".into());
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = reply.chunk().await.map_err(|_| "network_unavailable")? {
        if chunk.len() > 262_144 - bytes.len() { return Err("invalid_catalog_response".into()); }
        bytes.extend_from_slice(&chunk);
    }
    if !session.is_current(revision) { return Err("sign_in_required".into()); }
    Ok(bytes)
}

#[derive(Serialize)]
pub struct SiteCatalogSnapshot {
    states: BTreeMap<String, CatalogState>,
}

/// No user ID, destination, credentials, or payload supplied by the webview.
/// No cached grant: every snapshot starts with a server capability check.
#[tauri::command]
pub async fn site_catalog_snapshot(session: State<'_, AuctionSession>, db: State<'_, Database>)
    -> Result<SiteCatalogSnapshot, String> {
    let endpoints = auction_online::Endpoints::current().ok_or("service_unavailable")?;
    // Debug tokens for loopback providers must never be sent to production.
    if endpoints.studio != auction_online::STUDIO_ORIGIN { return Err("service_unavailable".into()); }
    let revision = session.revision();
    let bearer = auction_online::refresh_if_needed(&session, &endpoints).await.ok_or("sign_in_required")?;
    let client = auction_online::http_client(&endpoints)?;
    let owner = verified_owner(&get_catalog(&client, &session, revision, &bearer, CAPABILITY_PATH, None).await?)?;
    let links = {
        let conn = db.conn.lock().map_err(|_| "archive_unavailable")?;
        links_for_owner(&conn, &owner)?
    };
    if links.len() > 10_000 { return Err("catalog_too_large".into()); }
    let mut states = BTreeMap::new();
    for batch in batches(&links) {
        let ids = batch.iter().map(|link| link.source_id.as_str()).collect::<Vec<_>>().join(",");
        let body = get_catalog(&client, &session, revision, &bearer, STATES_PATH, Some(&ids)).await?;
        check_batch_owner(&body, &owner)?;
        states.extend(reconcile_batch(batch, &body)?);
    }
    let fresh = verified_owner(&get_catalog(&client, &session, revision, &bearer, CAPABILITY_PATH, None).await?)?;
    if fresh != owner || !session.is_current(revision) { return Err("catalog_not_authorized".into()); }
    // A restore or concurrent import must not reuse states for a changed mapping.
    {
        let conn = db.conn.lock().map_err(|_| "archive_unavailable")?;
        if links_for_owner(&conn, &owner)? != links { return Err("archive_changed".into()); }
    }
    if !session.is_current(revision) { return Err("sign_in_required".into()); }
    Ok(SiteCatalogSnapshot { states })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn grant_and_batch_must_identify_the_same_historical_owner() {
        let grant = br#"{"enabled":true,"source":"gestionale-opere","sourceOwner":"42"}"#;
        assert_eq!(verified_owner(grant).unwrap(), "42");
        for bad in [br#"{"enabled":false,"source":"gestionale-opere","sourceOwner":"42"}"#.as_slice(),
            br#"{"enabled":true,"source":"studio-online","sourceOwner":"42"}"#.as_slice(),
            br#"{"enabled":true,"source":"gestionale-opere","sourceOwner":"042"}"#.as_slice()] {
            assert!(verified_owner(bad).is_err());
        }
        assert!(check_batch_owner(br#"{"sourceOwner":"42"}"#,"42").is_ok());
        assert!(check_batch_owner(br#"{"sourceOwner":"43"}"#,"42").is_err());
        assert!(check_batch_owner(br#"{}"#,"42").is_err());
    }

    fn archive() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("CREATE TABLE artworks(id TEXT PRIMARY KEY);
          CREATE TABLE imported_artwork_details(artwork_id TEXT,source TEXT,source_owner TEXT,source_id TEXT);
          INSERT INTO artworks VALUES('mine'),('other'),('online'),('native');
          INSERT INTO imported_artwork_details VALUES
            ('mine','gestionale-opere','42','9'),
            ('other','gestionale-opere','43','9'),
            ('online','studio-online','42','9');").unwrap();
        conn
    }

    #[test]
    fn only_exact_verified_owner_and_source_are_matched() {
        let conn = archive();
        assert_eq!(links_for_owner(&conn, "42").unwrap(),
            vec![CatalogLink { artwork_id:"mine".into(),source_id:"9".into() }]);
        assert!(links_for_owner(&conn, "99").unwrap().is_empty());
        assert!(links_for_owner(&conn, "042").is_err());
    }

    #[test]
    fn malformed_or_ambiguous_provenance_fails_closed() {
        let conn = archive();
        conn.execute("INSERT INTO imported_artwork_details VALUES('native','gestionale-opere','42','9')", []).unwrap();
        assert!(links_for_owner(&conn, "42").is_err());
        conn.execute("UPDATE imported_artwork_details SET source_id='9x' WHERE artwork_id='native'", []).unwrap();
        assert!(links_for_owner(&conn, "42").is_err());
    }

    fn response(rows: serde_json::Value) -> Vec<u8> {
        serde_json::to_vec(&json!({"enabled":true,"source":"catalog","artworks":rows})).unwrap()
    }
    fn row(id: &str, selected: bool) -> serde_json::Value {
        json!({"sourceId":id,"selectedForSite":selected,"hasMainImage":false,"revision":"2026-12-03 12:00:00.123456"})
    }

    #[test]
    fn selected_is_not_live_and_missing_is_unknown() {
        let links = links_for_owner(&archive(), "42").unwrap();
        let states = reconcile_batch(&links, &response(json!([row("9", true)]))).unwrap();
        assert_eq!(states["mine"], CatalogState::Selected { has_main_image:false, revision:Some("2026-12-03 12:00:00.123456".into()), live_present:None, live_observed_at:None });
        assert_eq!(reconcile_batch(&links, &response(json!([]))).unwrap()["mine"], CatalogState::Unknown);
        assert!(matches!(reconcile_batch(&links,&response(json!([row("9",false)]))).unwrap()["mine"], CatalogState::NotSelected { .. }));
    }

    #[test]
    fn unexpected_duplicate_or_unauthorized_responses_are_rejected() {
        let links = links_for_owner(&archive(), "42").unwrap();
        assert!(reconcile_batch(&links, &response(json!([row("10",true)]))).is_err());
        assert!(reconcile_batch(&links, &response(json!([row("9",true),row("9",false)]))).is_err());
        assert!(reconcile_batch(&links, br#"{"enabled":false}"#).is_err());
        assert!(reconcile_batch(&links, br#"{"enabled":true,"source":"live","artworks":[]}"#).is_err());
    }

    #[test]
    fn public_presence_is_independent_of_selection_and_requires_observation_time() {
        let links = links_for_owner(&archive(), "42").unwrap();
        let body = |selected: bool, present: bool, observed: serde_json::Value| serde_json::to_vec(&json!({
            "enabled":true, "source":"catalog", "liveObservedAt":observed,
            "artworks":[{"sourceId":"9","selectedForSite":selected,"hasMainImage":true,"revision":null,"livePresent":present}]
        })).unwrap();
        let states = reconcile_batch(&links, &body(false,true,json!("2026-12-03T12:00:00.000Z"))).unwrap();
        assert_eq!(states["mine"], CatalogState::NotSelected { revision:None,live_present:Some(true),live_observed_at:Some("2026-12-03T12:00:00.000Z".into()) });
        assert!(matches!(reconcile_batch(&links,&body(true,false,json!("2026-12-03T12:00:00Z"))).unwrap()["mine"],
            CatalogState::Selected {live_present:Some(false),..}));
        for timestamp in [json!(null),json!("invalid")] {
            assert!(matches!(reconcile_batch(&links,&body(true,true,timestamp)).unwrap()["mine"],
                CatalogState::Selected {live_present:None,live_observed_at:None,..}));
        }
        let serialized = serde_json::to_value(&states["mine"]).unwrap();
        assert_eq!(serialized["livePresent"],true);
        assert_eq!(serialized["liveObservedAt"],"2026-12-03T12:00:00.000Z");
    }

    #[test]
    fn batch_sizes_match_server_limit() {
        let links: Vec<_> = (1..=201).map(|i| CatalogLink { artwork_id:format!("local-{i}"),source_id:i.to_string() }).collect();
        assert_eq!(batches(&links).map(|b|b.len()).collect::<Vec<_>>(), vec![100,100,1]);
        assert!(reconcile_batch(&links, &response(json!([]))).is_err());
    }
}
