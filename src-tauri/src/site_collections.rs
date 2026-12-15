//! The WebView never receives the Studio access token or the short-lived
//! collection grant. No local archive data is sent to the artist website.
use crate::auction_online::{self, AuctionSession, Endpoints};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::State;

const SERVICE: &str = "https://www.mirkolancerotto.it/api/studio/collections";
const GRANT_PATH: &str = "/id/api/desktop/archive/v1/site-collections";
const UNAVAILABLE: &str = "unavailable";
const DENIED: &str = "denied";

#[derive(Deserialize, Serialize)]
#[serde(tag = "action", rename_all = "camelCase", deny_unknown_fields)]
pub enum Request {
    List {},
    Save {
        id: Option<u32>,
        revision: u32,
        draft: Value,
    },
    Publish {
        id: Option<u32>,
        revision: u32,
        draft: Value,
    },
    Withdraw {
        id: u32,
        revision: u32,
    },
    Delete {
        id: u32,
        revision: u32,
    },
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Grant {
    enabled: bool,
    grant: String,
}

fn extract_grant(body: &[u8], bearer: &str) -> Result<String, String> {
    let reply: Grant = serde_json::from_slice(body).map_err(|_| DENIED)?;
    if !reply.enabled
        || reply.grant == bearer
        || reply.grant.split('.').count() != 3
        || !reply.grant.split('.').all(|part| {
            !part.is_empty()
                && part
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-'))
        })
    {
        return Err(DENIED.into());
    }
    Ok(reply.grant)
}

async fn read_body(mut reply: reqwest::Response, limit: usize) -> Result<Vec<u8>, String> {
    if !reply
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|s| {
            s.split(';')
                .next()
                .is_some_and(|s| s.trim().eq_ignore_ascii_case("application/json"))
        })
    {
        return Err(UNAVAILABLE.into());
    }
    let mut body = Vec::new();
    while let Some(chunk) = reply.chunk().await.map_err(|_| UNAVAILABLE)? {
        if chunk.len() > limit - body.len() {
            return Err(UNAVAILABLE.into());
        }
        body.extend_from_slice(&chunk);
    }
    Ok(body)
}

struct Access {
    client: reqwest::Client,
    revision: u64,
    grant: String,
}

async fn authorize(session: &AuctionSession) -> Result<Access, String> {
    let endpoints = Endpoints::current()
        .filter(|e| e.studio == auction_online::STUDIO_ORIGIN)
        .ok_or(DENIED)?;
    let revision = session.revision();
    let bearer = auction_online::refresh_if_needed(session, &endpoints)
        .await
        .ok_or(DENIED)?;
    if !session.is_current(revision) {
        return Err(DENIED.into());
    }
    let client = auction_online::http_client(&endpoints).map_err(|_| UNAVAILABLE)?;
    let reply = client
        .get(format!("{}{GRANT_PATH}", auction_online::STUDIO_ORIGIN))
        .bearer_auth(&bearer)
        .header("Accept", "application/json")
        .send()
        .await
        .map_err(|_| UNAVAILABLE)?;
    match reply.status().as_u16() {
        200 => (),
        401 | 403 => return Err(DENIED.into()),
        _ => return Err(UNAVAILABLE.into()),
    }
    let grant = extract_grant(&read_body(reply, 8192).await?, &bearer)?;
    if !session.is_current(revision) {
        return Err(DENIED.into());
    }
    Ok(Access {
        client,
        revision,
        grant,
    })
}

#[tauri::command]
pub async fn site_collections_available(
    session: State<'_, AuctionSession>,
) -> Result<bool, String> {
    Ok(authorize(&session).await.is_ok())
}

#[tauri::command]
pub async fn site_collections(
    session: State<'_, AuctionSession>,
    request: Request,
) -> Result<Value, String> {
    let payload = serde_json::to_vec(&request).map_err(|_| "invalid")?;
    if payload.len() > 65536 {
        return Err("invalid".into());
    }
    let Access {
        client,
        revision,
        grant,
    } = authorize(&session).await?;
    if !session.is_current(revision) {
        return Err(DENIED.into());
    }
    let reply = client
        .post(SERVICE)
        .bearer_auth(grant)
        .header("Content-Type", "application/json")
        .header("Accept", "application/json")
        .body(payload)
        .send()
        .await
        .map_err(|_| UNAVAILABLE)?;
    let status = reply.status().as_u16();
    if matches!(status, 401 | 403) {
        return Err(DENIED.into());
    }
    let result: Value =
        serde_json::from_slice(&read_body(reply, 4_194_304).await?).map_err(|_| UNAVAILABLE)?;
    if !session.is_current(revision) {
        return Err(DENIED.into());
    }
    if status != 200 {
        return Err(match result.get("error").and_then(Value::as_str) {
            Some(code @ ("conflict" | "slug_taken" | "invalid" | "missing_work" | "denied")) => {
                code
            }
            _ => UNAVAILABLE,
        }
        .into());
    }
    if !result["works"].is_array() || !result["collections"].is_array() {
        return Err(UNAVAILABLE.into());
    }
    Ok(serde_json::json!({"works": result["works"], "collections": result["collections"]}))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn only_a_separate_scoped_grant_can_leave_studio() {
        let bearer = "native.access.token";
        for bad in [
            json!({"grant":bearer,"enabled":true}),
            json!({"grant":"a.b.c","enabled":false}),
            json!({"grant":"a.\nb.c","enabled":true}),
            json!({"grant":"a.b.c","enabled":true,"email":"other"}),
        ] {
            assert!(extract_grant(&serde_json::to_vec(&bad).unwrap(), bearer).is_err());
        }
        assert_eq!(
            extract_grant(br#"{"enabled":true,"grant":"a.b.c"}"#, bearer).unwrap(),
            "a.b.c"
        );
    }

    #[test]
    fn callers_cannot_supply_a_destination_or_credentials() {
        for bad in [
            json!({"action":"list","origin":"evil"}),
            json!({"action":"list","grant":"a.b.c"}),
            json!({"action":"delete","id":1}),
            json!({"action":"reset"}),
        ] {
            assert!(serde_json::from_value::<Request>(bad).is_err());
        }
        let create = json!({"action":"save","id":null,"revision":0,"draft":{"artworkIds":[7,3]}});
        assert_eq!(
            serde_json::to_value(serde_json::from_value::<Request>(create.clone()).unwrap())
                .unwrap(),
            create
        );
    }
}
