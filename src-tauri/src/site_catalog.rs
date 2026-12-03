//! Reconciliation of historical archive identifiers with an authenticated
//! personal-site catalog. No network, no IPC, no mutations or publication.
use rusqlite::{params, Connection};
use serde::Deserialize;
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
    artworks: Vec<RemoteArtwork>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RemoteArtwork {
    source_id: String,
    selected_for_site: bool,
    has_main_image: bool,
    revision: Option<String>,
}

/// Catalog intent is not proof of a live deployment. Missing records are
/// unknown rather than unpublished; no historical import flag is trusted.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum CatalogState {
    Unknown,
    NotSelected { revision: Option<String> },
    Selected { has_main_image: bool, revision: Option<String> },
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
        let state = if row.selected_for_site {
            CatalogState::Selected { has_main_image: row.has_main_image, revision: row.revision }
        } else {
            CatalogState::NotSelected { revision: row.revision }
        };
        states.insert((*local).to_owned(), state);
    }
    Ok(states)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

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
        assert_eq!(states["mine"], CatalogState::Selected { has_main_image:false, revision:Some("2026-12-03 12:00:00.123456".into()) });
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
    fn batch_sizes_match_server_limit() {
        let links: Vec<_> = (1..=201).map(|i| CatalogLink { artwork_id:format!("local-{i}"),source_id:i.to_string() }).collect();
        assert_eq!(batches(&links).map(|b|b.len()).collect::<Vec<_>>(), vec![100,100,1]);
        assert!(reconcile_batch(&links, &response(json!([]))).is_err());
    }
}
