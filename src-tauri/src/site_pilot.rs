//! Account-bound catalog and local shop commands. The two publishers use separate
//! grants, queues and credentials. Only the local shop accepts order operations.
use crate::shop_inbox::{returns, shipping};
use crate::{
    auction_online::{self, AuctionSession, Endpoints},
    db::Database,
    site_queue::{self as queue, Job, Options, Row},
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    net::{IpAddr, ToSocketAddrs},
    time::{Duration, Instant},
};
use tauri::Manager;

const DENIED: &str = "pilot_denied";
const CHANGED: &str = "session_changed";
const INVALID: &str = "invalid_site";
const STORAGE: &str = "storage_unavailable";
const NETWORK: &str = "network_unavailable";
const LEASE: Duration = Duration::from_secs(300);

// Serializes link changes and sends. No archive lock survives an await.
// Log-out is independent of this lock and invalidates the native generation.
static PILOT: tokio::sync::Mutex<Option<Grant>> = tokio::sync::Mutex::const_new(None);

// A Studio session may run both publishers. Their grants and storage must not overlap.
static SHOP: tokio::sync::Mutex<Option<Grant>> = tokio::sync::Mutex::const_new(None);

fn database_for(app: &tauri::AppHandle, shop: bool) -> Result<&Database, String> {
    if shop {
        return crate::studio_shop::database(app);
    }
    Ok(app.state::<Database>().inner())
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase", deny_unknown_fields)]
pub enum Request {
    Status {},
    Orders {
        session: String,
        command: OrderCommand,
    },
    Connect {
        session: String,
        origin: String,
        token: String,
    },
    Disconnect {
        session: String,
    },
    Sync {
        session: String,
    },
    Set {
        session: String,
        #[serde(rename = "artworkId")]
        artwork_id: String,
        // Required. Only an explicit JSON null means "take offline".
        options: Value,
    },
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    session: String,
    origin: Option<String>,
    site_id: Option<String>,
    rows: Vec<Row>,
    error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    shop: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    shop_domain: Option<String>,
}

struct Grant {
    session: String,
    revision: u64,
    account: String,
    archive: String,
    checked: Instant,
    destination: Option<String>,
}

impl Grant {
    fn active(&self, auth: &AuctionSession) -> bool {
        self.checked.elapsed() < LEASE && auth.matches_pilot_account(self.revision, &self.account)
    }

    fn verify(&self, auth: &AuctionSession, db: &Database) -> Result<(), String> {
        if !self.active(auth) || !queue::same_archive(db, &self.archive)? {
            return Err(CHANGED.into());
        }
        Ok(())
    }

    fn vault(&self) -> Result<keyring::Entry, String> {
        keyring::Entry::new(
            "repertica-studio-site-pilot-v1",
            &digest(&[&self.account, &self.archive]),
        )
        .map_err(|_| STORAGE.into())
    }
}

fn digest(parts: &[&str]) -> String {
    format!("{:x}", Sha256::digest(parts.join("\0")))
}

fn permitted(status: u16, response: &Value) -> bool {
    status == 200 && response.get("canTestAuctions").and_then(Value::as_bool) == Some(true)
}

// Match the pinned installation to the account of the verified token. Match the immutable subject of
// the same bearer the production service just verified. Never trust a
// profile address, editable artist name, or a flag from the WebView.
fn shop_owner(status: u16, response: &Value, bearer: &str, owner: &str) -> bool {
    permitted(status, response) && auction_online::account_binding(bearer).as_deref() == Some(owner)
}

async fn authorize(auth: &AuctionSession, shop: bool) -> Result<(u64, String), String> {
    let revision = auth.revision();
    let endpoints = Endpoints::current()
        .filter(|e| e.studio == auction_online::STUDIO_ORIGIN)
        .ok_or(DENIED)?;
    let bearer = auction_online::refresh_if_needed(auth, &endpoints)
        .await
        .ok_or(DENIED)?;
    if !auth.is_current(revision) {
        return Err(CHANGED.into());
    }
    let client = auction_online::http_client(&endpoints)?;
    let response = auction_online::send_api(
        &client,
        &endpoints,
        &bearer,
        "GET",
        "/api/artist/test-capability",
        None,
        None,
    )
    .await?;
    let allowed = if shop {
        let pack = crate::studio_shop::runtime::installed().ok_or(DENIED)?;
        shop_owner(response.status, &response.body, &bearer, &pack.manifest.owner)
    } else {
        permitted(response.status, &response.body)
    };
    if !auth.is_current(revision) || !allowed {
        return Err(DENIED.into());
    }
    let account = auction_online::account_binding(&bearer).ok_or(DENIED)?;
    if !auth.matches_pilot_account(revision, &account) { return Err(CHANGED.into()); }
    Ok((revision, account))
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Link {
    origin: String,
    site_id: String,
    token: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    orders_key: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    shipping_key: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    returns_key: Option<String>,
}

impl Link {
    fn scope(&self, grant: &Grant) -> String {
        format!(
            "{}:{}",
            grant.archive,
            digest(&[&grant.account, &self.origin, &self.site_id])
        )
    }

    fn load(grant: &Grant) -> Result<Option<Self>, String> {
        let raw = match grant.vault()?.get_password() {
            Ok(value) => value,
            Err(keyring::Error::NoEntry) => return Ok(None),
            Err(_) => return Err(STORAGE.into()),
        };
        let site: Self = serde_json::from_str(&raw).map_err(|_| STORAGE)?;
        host_of(&site.origin)?;
        if !valid_id(&site.site_id) || !valid_key(&site.token) {
            return Err(STORAGE.into());
        }
        Ok(Some(site))
    }
}

fn valid_id(value: &str) -> bool {
    (1..=80).contains(&value.len())
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
}
fn valid_key(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

// Require a canonical HTTPS origin, no path, port, encoded labels or credentials.
fn host_of(origin: &str) -> Result<&str, String> {
    let host = origin.strip_prefix("https://").ok_or(INVALID)?;
    let valid_label = |s: &str| {
        (1..=63).contains(&s.len())
            && !s.starts_with('-')
            && !s.ends_with('-')
            && s.bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
    };
    if host.len() > 253
        || !host.contains('.')
        || !host.split('.').all(valid_label)
        || [
            "localhost",
            "local",
            "internal",
            "home.arpa",
            "repertica.com",
        ]
        .iter()
        .any(|x| host == *x || host.ends_with(&format!(".{x}")))
    {
        return Err(INVALID.into());
    }
    let url = reqwest::Url::parse(origin).map_err(|_| INVALID)?;
    if url.domain() != Some(host) {
        return Err(INVALID.into());
    }
    Ok(host)
}

fn public_address(address: IpAddr) -> bool {
    match address {
        IpAddr::V4(ip) => {
            let [a, b, c, _] = ip.octets();
            a != 0
                && a < 224
                && !ip.is_private()
                && !ip.is_loopback()
                && !ip.is_link_local()
                && !ip.is_documentation()
                && !(a == 100 && (64..=127).contains(&b))
                && !(a == 198 && (18..=19).contains(&b))
                && !(a == 192 && ((b == 0 && c == 0) || (b == 88 && c == 99)))
        }
        IpAddr::V6(ip) => {
            let [a, b, ..] = ip.segments();
            (0x2000..0x4000).contains(&a)
                && a != 0x2002
                && !(a == 0x2001 && (b < 0x200 || b == 0xdb8))
                && !(a == 0x3fff && b < 0x1000)
        }
    }
}

async fn transport(origin: &str) -> Result<reqwest::Client, String> {
    if origin == crate::studio_shop::ORIGIN {
        if !crate::studio_shop::running() {
            return Err(INVALID.into());
        }
        return reqwest::Client::builder().no_proxy().redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(30)).build().map_err(|_| NETWORK.into());
    }
    {
    let host = host_of(origin)?.to_owned();
    tauri::async_runtime::spawn_blocking(move || {
        let addresses: Vec<_> = (host.as_str(), 443)
            .to_socket_addrs()
            .map_err(|_| NETWORK)?
            .collect();
        if addresses.is_empty() {
            return Err(NETWORK.into());
        }
        if !addresses.iter().all(|addr| public_address(addr.ip())) {
            return Err(INVALID.into());
        }
        reqwest::Client::builder()
            .https_only(true)
            .redirect(reqwest::redirect::Policy::none())
            .no_proxy()
            .resolve_to_addrs(&host, &addresses)
            .connect_timeout(Duration::from_secs(8))
            .timeout(Duration::from_secs(45))
            .build()
            .map_err(|_| NETWORK.into())
    })
    .await
    .map_err(|_| NETWORK)?
    }
}

async fn exchange(request: reqwest::RequestBuilder, key: &str) -> Result<(u16, Value), String> {
    let mut reply = request
        .bearer_auth(key)
        .header("Accept", "application/json")
        .send()
        .await
        .map_err(|_| NETWORK)?;
    let status = reply.status().as_u16();
    match status {
        401 | 403 => return Err("site_unauthorized".into()),
        422 => return Ok((status, Value::Null)),
        200 | 409 => (),
        429 | 500..=599 => return Err(NETWORK.into()),
        _ => return Err(INVALID.into()),
    }
    let mut data = Vec::new();
    while let Some(chunk) = reply.chunk().await.map_err(|_| NETWORK)? {
        if data.len() + chunk.len() > 4096 {
            return Err(INVALID.into());
        }
        data.extend_from_slice(&chunk);
    }
    Ok((status, serde_json::from_slice(&data).map_err(|_| INVALID)?))
}

async fn identify(client: &reqwest::Client, origin: &str, key: &str) -> Result<String, String> {
    let (code, data) = exchange(client.get(format!("{origin}/v1/publisher/info")), key).await?;
    let id = data["siteId"]
        .as_str()
        .filter(|s| valid_id(s))
        .ok_or(INVALID)?;
    if code != 200 || data["version"].as_u64() != Some(1) {
        return Err(INVALID.into());
    }
    Ok(id.to_owned())
}

fn accept_page(data: &Value, site: &str, live: &mut BTreeMap<String, i64>) -> Result<bool, String> {
    if data["siteId"] != site || data.get("next").is_none() {
        return Err(INVALID.into());
    }
    let items = data["items"]
        .as_array()
        .filter(|items| items.len() <= 25)
        .ok_or(INVALID)?;
    for row in items {
        let id = row["id"].as_str().ok_or(INVALID)?;
        let rev = row["revision"]
            .as_i64()
            .filter(|n| (1..=9_007_199_254_740_991).contains(n))
            .ok_or(INVALID)?;
        if id.len() != 32
            || !id
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
            || live
                .last_key_value()
                .is_some_and(|(last, _)| last.as_str() >= id)
        {
            return Err(INVALID.into());
        }
        live.insert(id.to_owned(), rev);
    }
    if data["next"].is_null() {
        return Ok(false);
    }
    if items.len() != 25 || data["next"] != items[24]["id"] {
        return Err(INVALID.into());
    }
    Ok(true)
}

async fn reconcile_link(
    client: &reqwest::Client,
    link: &Link,
    grant: &Grant,
    auth: &AuctionSession,
    db: &Database,
) -> Result<(), String> {
    let mut live = BTreeMap::new();
    let base = format!("{}/v1/publisher/inventory", link.origin);
    // Bound even a malicious server returning an endless chain of valid cursors.
    for _ in 0..400 {
        grant.verify(auth, db)?;
        let url = match live.last_key_value() {
            None => base.clone(),
            Some((after, _)) => format!("{base}?after={after}"),
        };
        let request = client.get(url).header("X-Catalog-Site", &link.site_id);
        let (status, page) = exchange(request, &link.token).await?;
        if status != 200 {
            return Err(INVALID.into());
        }
        if !accept_page(&page, &link.site_id, &mut live)? {
            grant.verify(auth, db)?;
            return queue::check_inventory(db, &link.scope(grant), live);
        }
    }
    Err("site_recovery".into())
}

fn acknowledged(data: &Value, site: &str, job: &Job) -> bool {
    data["siteId"] == site
        && data["id"] == job.public_id
        && data["revision"].as_i64() == Some(job.revision)
        && data["visible"].as_bool() == Some(job.body.is_some())
}

async fn drain(
    app: &tauri::AppHandle,
    private: bool,
    grant: &Grant,
    link: &Link,
    scope: &str,
) -> Result<(), String> {
    let auth = app.state::<AuctionSession>();
    let db = database_for(app, private)?;
    let client = transport(&link.origin).await?;
    grant.verify(&auth, &db)?;
    if identify(&client, &link.origin, &link.token).await? != link.site_id {
        return Err(INVALID.into());
    }
    let mut issue = None;
    for _ in 0..5 {
        grant.verify(&auth, &db)?;
        let handle = app.clone();
        let partition = scope.to_owned();
        let next = tauri::async_runtime::spawn_blocking(move || {
            queue::next(database_for(&handle, private)?, &partition, &[])
        })
        .await
        .map_err(|_| STORAGE)??;
        let Some(job) = next else { break };
        if !queue::current(&db, scope, &job)? {
            continue;
        }
        let url = format!("{}/v1/publisher/artworks/{}", link.origin, job.public_id);
        let request = match job.body.as_ref() {
            Some(body) => client
                .put(url)
                .header("Content-Type", "application/json")
                .body(body.clone()),
            None => client.delete(url),
        }
        .header("X-Catalog-Site", &link.site_id)
        .header("X-Catalog-Revision", job.revision.to_string());
        grant.verify(&auth, &db)?;
        let (code, response) = exchange(request, &link.token).await?;
        grant.verify(&auth, &db)?;
        match code {
            200 if acknowledged(&response, &link.site_id, &job) => queue::ack(&db, scope, &job)?,
            409 => {
                let remote = response["revision"]
                    .as_i64()
                    .filter(|n| *n >= job.revision)
                    .ok_or(INVALID)?;
                queue::conflict(&db, scope, &job, remote)?;
                issue = Some("site_conflict");
            }
            422 if job.body.is_some() => {
                queue::invalid(&db, scope, &job)?;
                issue = Some("invalid_artwork");
            }
            _ => return Err(INVALID.into()),
        }
    }
    issue.map_or(Ok(()), |e| Err(e.into()))
}

// Credentials for the local service stay in the native process.
#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "camelCase", deny_unknown_fields)]
pub enum OrderCommand {
    Connect { key: String },
    Refresh {},
    Page { before: i64 },
    ShippingConnect {
        #[serde(rename = "orderId")]
        order_id: String,
        before: i64,
        key: String,
    },
    ShippingDisconnect {
        #[serde(rename = "orderId")]
        order_id: String,
        before: i64,
    },
    Shipment {
        #[serde(rename = "orderId")]
        order_id: String,
        before: i64,
        request: shipping::Action,
    },
    ReturnsConnect {
        #[serde(rename = "orderId")]
        order_id: String,
        before: i64,
        key: String,
    },
    ReturnsDisconnect {
        #[serde(rename = "orderId")]
        order_id: String,
        before: i64,
    },
    Aftercare {
        #[serde(rename = "orderId")]
        order_id: String,
        before: i64,
        request: returns::Action,
    },
    Record {
        before: i64,
        seq: i64,
        #[serde(rename = "orderId")]
        order_id: String,
        input: crate::shop_inbox::review::Input,
    },
    Disconnect {},
}

fn inbox_page(
    db: &Database,
    scope: &str,
    site: &Link,
    before: i64,
    fetched: Option<bool>,
) -> Result<Value, String> {
    let mut page = queue::with_queue(db, scope, |_, q| {
        crate::shop_inbox::review::page(q, scope, before)
    })?;
    page["test"] = Value::Bool(true);
    page["connected"] = Value::Bool(true);
    page["shippingConnected"] = Value::Bool(site.shipping_key.is_some());
    page["returnsConnected"] = Value::Bool(site.returns_key.is_some());
    page["siteId"] = Value::String(site.site_id.clone());
    page["before"] = Value::from(before);
    page["hasMore"] = Value::Bool(fetched.unwrap_or(false));
    page["syncedAt"] = fetched
        .map(|_| Value::from(chrono::Utc::now().timestamp_millis()))
        .unwrap_or(Value::Null);
    Ok(page)
}

async fn receive_orders(
    site: &Link,
    key: &str,
    grant: &Grant,
    auth: &AuctionSession,
    db: &Database,
) -> Result<Value, String> {
    use crate::shop_inbox as inbox;
    if !valid_key(key) || key == site.token || site.shipping_key.as_deref() == Some(key)
        || site.returns_key.as_deref() == Some(key) {
        return Err("shop_key".into());
    }
    let scope = site.scope(grant);
    let (after, last) = queue::with_queue(db, &scope, |_, q| {
        Ok((inbox::cursor(q, &scope)?, inbox::last_order(q, &scope)?))
    })?;
    let client = transport(&site.origin).await?;
    grant.verify(auth, db)?;
    // A replaced site must never receive the separate orders credential.
    if identify(&client, &site.origin, &site.token).await? != site.site_id {
        return Err("shop_conflict".into());
    }
    grant.verify(auth, db)?;
    let url = format!("{}/v1/studio/orders?cursor={after}", site.origin);
    let mut request = client
        .get(url)
        .bearer_auth(key)
        .header("Accept", "application/json")
        .header("X-Catalog-Site", &site.site_id);
    if let Some(order_id) = last {
        request = request.header("X-Last-Order", order_id);
    }
    let mut reply = request.send().await.map_err(|_| NETWORK)?;
    grant.verify(auth, db)?;
    match reply.status().as_u16() {
        200 => (),
        401 | 403 | 404 => return Err("shop_key".into()),
        409 => return Err("shop_conflict".into()),
        429 | 500..=599 => return Err(NETWORK.into()),
        _ => return Err("shop_invalid".into()),
    }
    let mut data = Vec::new();
    while let Some(chunk) = reply.chunk().await.map_err(|_| NETWORK)? {
        if data.len() + chunk.len() > 256 * 1024 {
            return Err("shop_invalid".into());
        }
        data.extend_from_slice(&chunk);
    }
    grant.verify(auth, db)?;
    // No archive connection or transaction is held across a network await.
    // The cursor moves only with a fully validated and committed page.
    let more = queue::with_queue(db, &scope, |_, q| {
        if !grant.active(auth) {
            return Err(CHANGED.into());
        }
        let more = inbox::apply(q, &scope, &site.site_id, after, &data)?;
        if !grant.active(auth) {
            return Err(CHANGED.into());
        }
        Ok(more)
    })?;
    grant.verify(auth, db)?;
    inbox_page(db, &scope, site, 0, Some(more))
}

// Both endpoints require a reviewed order on the paired site. Select the
// path, method, credential and error set here, never from a WebView URL.
#[derive(Clone, Copy)]
enum Operation<'a> {
    Parcel(&'a shipping::Action),
    Return(&'a returns::Action),
}

async fn order_exchange(
    site: &Link,
    key: &str,
    grant: &Grant,
    auth: &AuctionSession,
    db: &Database,
    order_id: &str,
    action: Operation<'_>,
) -> Result<Value, String> {
    let (path, other_key, key_error, conflict, invalid) = match action {
        Operation::Parcel(_) => ("shipping", site.returns_key.as_deref(),
            "ship_key", "ship_conflict", "ship_invalid"),
        Operation::Return(_) => ("returns", site.shipping_key.as_deref(),
            "return_key", "return_conflict", "return_invalid"),
    };
    if !valid_key(key) || key==site.token || other_key == Some(key)
        || site.orders_key.as_deref().is_none_or(|read| read==key) {
        return Err(key_error.into());
    }
    let scope=site.scope(grant);
    let validate=|| queue::with_queue(db,&scope,|_,q| {
        match action {
            Operation::Parcel(a) => shipping::validate_request(q, &scope, &site.site_id, order_id, a),
            Operation::Return(a) => returns::validate_request(q, &scope, &site.site_id, order_id, a),
        }
    });
    validate()?;
    let client=transport(&site.origin).await?;
    grant.verify(auth,db)?;
    if identify(&client,&site.origin,&site.token).await? != site.site_id {
        return Err(conflict.into());
    }
    let url = format!("{}/v1/studio/{path}/{order_id}", site.origin);
    let body = match action {
        Operation::Parcel(shipping::Action::Read {}) | Operation::Return(returns::Action::Read {}) => None,
        Operation::Parcel(a) => Some(serde_json::to_vec(a).map_err(|_| invalid)?),
        Operation::Return(a) => Some(serde_json::to_vec(a).map_err(|_| invalid)?),
    };
    let request = if let Some(bytes) = body {
        if bytes.len() > 256*1024 { return Err(invalid.into()); }
        client.post(url).header("Content-Type","application/json").body(bytes)
    } else {
        client.get(url)
    };
    grant.verify(auth,db)?;
    validate()?;
    grant.verify(auth,db)?;
    let mut reply=request.bearer_auth(key)
        .header("Accept","application/json")
        .header("X-Catalog-Site",&site.site_id)
        .send().await.map_err(|_| NETWORK)?;
    grant.verify(auth,db)?;
    match reply.status().as_u16() {
        200=>(),
        401|403|404=>return Err(key_error.into()),
        409=>return Err(conflict.into()),
        429|500..=599=>return Err(NETWORK.into()),
        _=>return Err(invalid.into()),
    }
    let mut data=Vec::new();
    while let Some(chunk)=reply.chunk().await.map_err(|_| NETWORK)? {
        if data.len()+chunk.len()>256*1024 { return Err(invalid.into()); }
        data.extend_from_slice(&chunk);
    }
    grant.verify(auth,db)?;
    queue::with_queue(db,&scope,|_,q| {
        match action {
            Operation::Parcel(a) => shipping::validate_reply(q, &scope, &site.site_id, order_id, a, &data),
            Operation::Return(a) => returns::validate_reply(q, &scope, &site.site_id, order_id, a, &data),
        }
    })
}

async fn handle_orders(
    command: OrderCommand,
    site: &mut Link,
    grant: &Grant,
    auth: &AuctionSession,
    db: &Database,
) -> Result<Option<Value>, String> {
    let reviewed_page=|site:&Link,before:i64,id:&str,conflict:&str| -> Result<Value,String> {
        let view=inbox_page(db,&site.scope(grant),site,before,None)?;
        let visible=view["reviews"]["entries"].as_array().is_some_and(|rows|
            rows.iter().any(|row| row["orderId"].as_str()==Some(id)));
        if !visible { return Err(conflict.to_string()); }
        Ok(view)
    };
    let page = match command {
        OrderCommand::Connect { key } => {
            if site.orders_key.is_some() {
                return Err("shop_conflict".into());
            }
            let page = receive_orders(site, &key, grant, auth, db).await?;
            site.orders_key = Some(key);
            Some(page)
        }
        OrderCommand::Disconnect {} => {
            site.shipping_key = None;
            site.returns_key = None;
            site.orders_key = None;
            None
        }
        OrderCommand::Refresh {} => {
            let key = site.orders_key.as_deref().ok_or("shop_key")?;
            return receive_orders(site, key, grant, auth, db).await.map(Some);
        }
        OrderCommand::ShippingConnect { before, order_id, key } => {
            if site.shipping_key.is_some() { return Err("ship_conflict".into()); }
            let mut view=reviewed_page(site,before,&order_id,"ship_conflict")?;
            let state=order_exchange(site,&key,grant,auth,db,&order_id,Operation::Parcel(&shipping::Action::Read {})).await?;
            site.shipping_key=Some(key);
            view["shippingConnected"]=Value::Bool(true);
            view["shipment"]=state;
            Some(view)
        }
        OrderCommand::ShippingDisconnect { before, order_id } => {
            // Removing a local key never calls the remote service.
            if order_id.len()!=36 { return Err("ship_invalid".into()); }
            site.shipping_key=None;
            Some(inbox_page(db,&site.scope(grant),site,before,None)?)
        }
        OrderCommand::Shipment { before, order_id, request } => {
            let key=site.shipping_key.as_deref().ok_or("ship_key")?;
            let mut view=reviewed_page(site,before,&order_id,"ship_conflict")?;
            view["shipment"]=order_exchange(site,key,grant,auth,db,&order_id,Operation::Parcel(&request)).await?;
            return Ok(Some(view));
        }
        OrderCommand::ReturnsConnect { before, order_id, key } => {
            if site.returns_key.is_some() { return Err("return_conflict".into()); }
            let mut view = reviewed_page(site, before, &order_id, "return_conflict")?;
            let state = order_exchange(site, &key, grant, auth, db, &order_id,
                Operation::Return(&returns::Action::Read {})).await?;
            site.returns_key = Some(key);
            view["returnsConnected"] = Value::Bool(true);
            view["aftercare"] = state;
            Some(view)
        }
        OrderCommand::ReturnsDisconnect { before, order_id } => {
            if order_id.len() != 36 { return Err("return_invalid".into()); }
            site.returns_key = None;
            Some(inbox_page(db, &site.scope(grant), site, before, None)?)
        }
        OrderCommand::Aftercare { before, order_id, request } => {
            let key = site.returns_key.as_deref().ok_or("return_key")?;
            let mut view = reviewed_page(site, before, &order_id, "return_conflict")?;
            view["aftercare"] = order_exchange(site, key, grant, auth, db, &order_id,
                Operation::Return(&request)).await?;
            return Ok(Some(view));
        }
        OrderCommand::Record { before, seq, order_id, input } => {
            if site.orders_key.is_none() { return Err("shop_key".into()); }
            let scope=site.scope(grant);
            grant.verify(auth,db)?;
            queue::with_queue(db,&scope,|archive,q| {
                if !grant.active(auth) { return Err(CHANGED.into()); }
                let page=crate::shop_inbox::list(q,&scope,before)?;
                let visible=page["events"].as_array().is_some_and(|events| events.iter().any(|e|
                    e["orderId"].as_str()==Some(order_id.as_str()) && e["seq"].as_i64()==Some(seq)));
                if !visible { return Err("review_conflict".into()); }
                crate::shop_inbox::review::record(archive,q,&scope,&site.site_id,&order_id,seq,&input)?;
                if !grant.active(auth) { return Err(CHANGED.into()); }
                Ok(())
            })?;
            grant.verify(auth,db)?;
            return inbox_page(db,&scope,site,before,None).map(Some);
        }
        OrderCommand::Page { before } => {
            if site.orders_key.is_none() {
                return Err("shop_key".into());
            }
            return inbox_page(db, &site.scope(grant), site, before, None).map(Some);
        }
    };
    grant.verify(auth, db)?;
    let json = serde_json::to_string(site).map_err(|_| STORAGE)?;
    grant.vault()?.set_password(&json).map_err(|_| STORAGE)?;
    Ok(page)
}

fn nonce() -> String {
    uuid::Uuid::new_v4().simple().to_string()
}

pub(crate) async fn shop_access(session: &str, auth: &AuctionSession, db: &Database) -> Result<(), String> {
    let state = SHOP.lock().await;
    state.as_ref().filter(|g| g.session == session).ok_or(CHANGED)?.verify(auth, db)
}

#[tauri::command]
pub async fn private_shop_close(app: tauri::AppHandle, window: tauri::WebviewWindow) {
    if !crate::studio_shop::primary(window.label()) { return; }
    crate::studio_shop::revoke(&app);
    let mut state = SHOP.lock().await;
    *state = None;
    crate::studio_shop::revoke(&app);
}

#[tauri::command]
pub async fn private_shop_available(app: tauri::AppHandle, window: tauri::WebviewWindow) -> bool {
    if !crate::studio_shop::primary(window.label()) { return false; }
    let auth = app.state::<AuctionSession>();
    let revision = auth.revision();
    if !crate::studio_shop::eligible(&app) || !auth.is_current(revision) { crate::studio_shop::revoke(&app); return false; }
    let permitted = authorize(&auth, true).await.is_ok_and(|(rev, binding)|
        revision == rev && auth.matches_pilot_account(rev, &binding));
    if !permitted && auth.revision() == revision { crate::studio_shop::revoke(&app); }
    permitted && crate::studio_shop::eligible(&app)
}

#[tauri::command]
pub async fn private_shop_pilot(app: tauri::AppHandle, window: tauri::WebviewWindow, request: Request) -> Result<Snapshot, String> {
    if !crate::studio_shop::primary(window.label()) { return Err(DENIED.into()); }
    dispatch(app, request, true).await
}

#[tauri::command]
pub async fn site_pilot(app: tauri::AppHandle, window: tauri::WebviewWindow, request: Request) -> Result<Snapshot, String> {
    if !crate::studio_shop::primary(window.label()) {return Err(DENIED.into());}
    dispatch(app, request, false).await
}

fn approved_operation(request: &Request, private: bool) -> bool {
    match request {
        Request::Status{} | Request::Set{..} | Request::Sync{..} => true,
        Request::Orders { command: OrderCommand::Refresh{} | OrderCommand::Page{..} | OrderCommand::Record{..}
            | OrderCommand::Shipment{..} | OrderCommand::Aftercare{..}, .. } => private,
        Request::Connect{..} | Request::Disconnect{..} => !private,
        Request::Orders{..} => false,
    }
}

async fn dispatch(app: tauri::AppHandle, request: Request, private: bool) -> Result<Snapshot, String> {
    if !approved_operation(&request, private) { return Err(DENIED.into()); }
    let mut state = if private { SHOP.lock().await } else { PILOT.lock().await };
    let auth = app.state::<AuctionSession>();
    if !crate::studio_shop::eligible(&app) { return Err(DENIED.into()); }
    let pack = crate::studio_shop::runtime::installed().ok_or(DENIED)?;
    let initial = if private && matches!(&request, Request::Status{}) {
        let verified = authorize(&auth, true).await.inspect_err(|_| crate::studio_shop::revoke(&app))?;
        if !auth.matches_pilot_account(verified.0, &verified.1) { return Err(DENIED.into()); }
        crate::studio_shop::ensure_store(&app)?;
        Some(verified)
    } else { None };
    let db = database_for(&app, private)?;
    if state.as_ref().is_some_and(|grant| !grant.active(&auth)) {
        *state = None;
    }
    let expected = match &request {
        Request::Status {} => None,
        Request::Orders { session, .. } => Some(session),
        Request::Sync { session }
        | Request::Connect { session, .. }
        | Request::Disconnect { session }
        | Request::Set { session, .. } => Some(session),
    };
    if let Some(session) = expected {
        let grant = state
            .as_ref()
            .filter(|g| &g.session == session)
            .ok_or(CHANGED)?;
        grant.verify(&auth, &db)?;
    }
    // Local intent and local disconnection are available briefly while offline.
    // Never transfer anything under a cached tester grant alone.
    let remote = matches!(
        request,
        Request::Status {} | Request::Sync { .. } | Request::Connect { .. }
    );
    let remote = remote || matches!(
        &request,
        Request::Orders { command: OrderCommand::Connect { .. } | OrderCommand::Refresh {} | OrderCommand::Record { .. }
            | OrderCommand::ShippingConnect { .. } | OrderCommand::Shipment { .. }
            | OrderCommand::ReturnsConnect { .. } | OrderCommand::Aftercare { .. }, .. }
    );
    if remote {
        let verified = match initial { Some(v) => Ok(v), None => authorize(&auth, private).await };
        let (revision, account) = match verified {
            Ok(verified) => verified,
            Err(error) => {
                if private { crate::studio_shop::revoke(&app); }
                if error != NETWORK {
                    *state = None;
                }
                return Err(error);
            }
        };
        let archive = queue::archive_id(&db)?;
        if expected.is_none() {
            *state = Some(Grant {
                session: nonce(),
                revision,
                account,
                archive,
                checked: Instant::now(),
                destination: None,
            });
        } else {
            let current = state.as_mut().ok_or(CHANGED)?;
            if (current.revision, &current.account, &current.archive)
                != (revision, &account, &archive)
            {
                *state = None;
                return Err(CHANGED.into());
            }
            current.checked = Instant::now();
        }
    }
    let grant = state.as_mut().ok_or(DENIED)?;
    grant.verify(&auth, &db)?;
    let mut link = if !private { Link::load(grant)? } else {
        let mut site = Link {
            origin: crate::studio_shop::ORIGIN.into(), site_id: pack.manifest.site.clone(),
            token: String::new(), orders_key: None, shipping_key: None, returns_key: None,
        };
        let scope = site.scope(grant);
        let sample = crate::studio_shop::prepare(&db, &scope)?;
        let [publish, orders, shipping, returns] =
            crate::studio_shop::start(&db.directory, sample, remote)?;
        if !grant.active(&auth) { crate::studio_shop::stop(); return Err(CHANGED.into()); }
        site.token = publish;
        site.orders_key = Some(orders);
        site.shipping_key = Some(shipping);
        site.returns_key = Some(returns);
        Some(site)
    };
    let destination = link.as_ref().map(|s| s.scope(grant));
    if expected.is_some() && grant.destination != destination {
        return Err(CHANGED.into());
    }
    grant.verify(&auth, &db)?;
    let syncing = matches!(request, Request::Sync { .. });
    let shop = match (&request, &link, destination.as_deref()) {
        (Request::Status {}, Some(site), Some(scope)) if private && site.orders_key.is_some() => {
            // A damaged local inbox must not hide publication or withdrawal.
            // Only the order view handles this marker. Never forward raw errors.
            Some(inbox_page(&db, scope, site, 0, None).unwrap_or_else(|_| {
                serde_json::json!({"error":"storage_unavailable"})
            }))
        }
        _ => None,
    };
    let mut response_shop = shop;
    match request {
        Request::Orders { command, .. } => {
            response_shop = handle_orders(command, link.as_mut().ok_or(CHANGED)?, grant, &auth, &db).await?;
        }
        Request::Connect { origin, token, .. } => {
            if link.is_some() || !valid_key(&token) {
                return Err(INVALID.into());
            }
            let client = transport(&origin).await?;
            grant.verify(&auth, &db)?;
            let site_id = identify(&client, &origin, &token).await?;
            let new = Link {
                origin,
                site_id,
                token,
                orders_key: None,
                shipping_key: None,
                returns_key: None,
            };
            reconcile_link(&client, &new, grant, &auth, &db).await?;
            let json = serde_json::to_string(&new).map_err(|_| STORAGE)?;
            grant.verify(&auth, &db)?;
            grant.vault()?.set_password(&json).map_err(|_| STORAGE)?;
            link = Some(new);
            grant.session = nonce();
        }
        Request::Disconnect { .. } => {
            match grant.vault()?.delete_credential() {
                Ok(()) | Err(keyring::Error::NoEntry) => (),
                Err(_) => return Err(STORAGE.into()),
            }
            link = None;
            grant.session = nonce();
        }
        Request::Set {
            artwork_id,
            options,
            ..
        } => {
            let scope = destination.as_deref().ok_or(CHANGED)?;
            let options: Option<Options> =
                serde_json::from_value(options).map_err(|_| "invalid_artwork")?;
            queue::set(&db, scope, &artwork_id, options)?;
        }
        Request::Sync { .. } | Request::Status {} => (),
    }
    grant.destination = link.as_ref().map(|s| s.scope(grant));
    let mut rows = Vec::new();
    let mut error = None;
    if let (Some(site), Some(scope)) = (&link, &grant.destination) {
        rows = queue::snapshot(&db, scope)?;
        if syncing && rows.iter().any(|r| r.state.starts_with("pending-")) {
            error = drain(&app, private, grant, site, scope).await.err();
            grant.verify(&auth, &db)?;
            rows = queue::snapshot(&db, scope)?;
        }
    }
    grant.verify(&auth, &db)?;
    Ok(Snapshot {
        session: grant.session.clone(),
        origin: link.as_ref().map(|l| l.origin.clone()),
        site_id: link.map(|l| l.site_id),
        rows,
        error,
        shop: response_shop,
        shop_domain: if private { Some(pack.manifest.domain.clone()) } else { None },
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn orders_require_a_session_and_never_take_an_origin_or_caller_selected_cursor() {
        for data in [
            json!({"action":"orders","command":{"op":"refresh"}}),
            json!({"action":"orders","session":"x","command":{"op":"refresh","cursor":17}}),
            json!({"action":"orders","session":"x","command":{"op":"refresh","origin":"other"}}),
            json!({"action":"orders","session":"x","command":{"op":"connect"}}),
            json!({"action":"orders","session":"x","command":{"op":"record","before":0,"seq":1,
                "orderId":"a","input":{"sampleId":0,"postage":0,"fee":0,"confirmed":true,"total":5}}}),
            json!({"action":"orders","session":"x","command":{"op":"record","before":0,"seq":1,
                "orderId":"a","input":{"sampleId":0,"postage":0,"fee":0}}}),
        ] {
            assert!(serde_json::from_value::<Request>(data).is_err());
        }
        assert!(serde_json::from_value::<Request>(
            json!({"action":"orders","session":"x","command":{"op":"page","before":0}})
        ).is_ok());
        let old = json!({"origin":"https://store.example","siteId":"abc","token":"a".repeat(64)});
        let link: Link = serde_json::from_value(old.clone()).unwrap();
        assert!(link.orders_key.is_none() && link.shipping_key.is_none() && link.returns_key.is_none());
        assert_eq!(serde_json::to_value(link).unwrap(), old);
    }

    #[test]
    fn studio_publisher_cannot_open_an_inbox_and_the_shop_cannot_set_an_endpoint() {
        let session = String::from("verified-session");
        let read = Request::Orders { session: session.clone(), command: OrderCommand::Refresh{} };
        assert!(!approved_operation(&read, false));
        assert!(approved_operation(&read, true));
        let change = Request::Connect { session: session.clone(), origin: "https://example.test".into(), token: "x".into() };
        assert!(!approved_operation(&change, true));
        let key = Request::Orders { session, command: OrderCommand::Connect { key: "chosen".into() } };
        assert!(!approved_operation(&key, true));
        assert!(!approved_operation(&key, false));
    }

    #[test]
    fn shop_requires_the_verified_artist_even_for_other_testers() {
        use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
        let proof = json!({"canTestAuctions":true});
        let token = |sub: &str| format!("h.{}.s", URL_SAFE_NO_PAD.encode(json!({"sub":sub}).to_string()));
        let owner = auction_online::account_binding(&token("repertica:42")).unwrap();
        assert!(shop_owner(200, &proof, &token("repertica:42"), &owner));
        assert!(!shop_owner(401, &proof, &token("repertica:42"), &owner));
        assert!(!shop_owner(200, &json!({"canTestAuctions":false}), &token("repertica:42"), &owner));
        for sub in ["repertica:2", "repertica:042", "repertica:420", "42", ""] {
            assert!(!shop_owner(200, &proof, &token(sub), &owner));
        }
    }

    #[test]
    fn only_verified_tester_capability_can_grant_access() {
        let allow = json!({"canTestAuctions":true, "currencies":["EUR"]});
        assert!(permitted(200, &allow));
        for code in [201, 204, 302, 401, 403, 503] {
            assert!(!permitted(code, &allow));
        }
        for value in [
            json!(true),
            json!({}),
            json!({"canTestAuctions":"true"}),
            json!({"canTestAuctions":false}),
            json!({"canTestAuctions":1}),
        ] {
            assert!(!permitted(200, &value));
        }
        assert!(serde_json::from_value::<Request>(json!({"action":"sync"})).is_err());
        assert!(serde_json::from_value::<Request>(json!({"action":"status"})).is_ok());
        assert!(
            serde_json::from_value::<Request>(json!({"action":"status","tester":true})).is_err()
        );
    }

    #[test]
    fn origin_and_dns_are_both_constrained() {
        assert_eq!(
            host_of("https://artists.example.org").unwrap(),
            "artists.example.org"
        );
        for bad in [
            "https://repertica.com",
            "https://studio.repertica.com",
            "https://home.local",
            "http://artist.org",
            "https://artist.org:443",
            "https://artist.org?key=x",
            "https://artist.org/",
            "https://user@artist.org",
            "https://artist.org#x",
            "https://artist.org/..",
            "https://artist.org.",
            "https://127.0.0.1",
            "https://127.1",
            "https://[::1]",
            "https://192.168.0.2",
            "https://a..org",
            "https://a-.org",
            "https://x.%61.org",
        ] {
            assert!(host_of(bad).is_err(), "{bad}");
        }
        for bad in [
            "0.0.0.0",
            "127.0.0.1",
            "10.0.0.1",
            "169.254.169.254",
            "192.168.1.2",
            "172.16.0.4",
            "100.64.0.1",
            "203.0.113.99",
            "198.19.255.255",
            "224.0.0.1",
            "::1",
            "::ffff:127.0.0.1",
            "fd12::1",
            "fe80::2",
            "2001:db8::1",
            "2002:7f00:1::",
        ] {
            assert!(!public_address(bad.parse().unwrap()), "{bad}");
        }
        for valid in ["1.1.1.1", "2606:4700:4700::1111"] {
            assert!(public_address(valid.parse().unwrap()));
        }
    }

    #[test]
    fn set_requires_explicit_consent_or_explicit_null() {
        let value = json!({"action":"set","session":"opaque","artworkId":"a"});
        assert!(serde_json::from_value::<Request>(value.clone()).is_err());
        let mut withdrawal = value;
        withdrawal["options"] = Value::Null;
        let Request::Set { options, .. } = serde_json::from_value::<Request>(withdrawal).unwrap()
        else {
            panic!()
        };
        assert!(serde_json::from_value::<Option<Options>>(options)
            .unwrap()
            .is_none());
        assert!(serde_json::from_value::<Options>(json!({"includePrice":true})).is_err());
        assert!(serde_json::from_value::<Options>(
            json!({"includePrice":false,"includeDescription":false,
            "includeStatus":false,"includeGallery":false,"includeTranslations":false})
        )
        .is_ok());
    }

    #[test]
    fn ack_requires_exact_destination_revision_id_and_visibility() {
        let job = Job {
            public_id: "a".repeat(32),
            revision: 13,
            body: None,
        };
        let ack = json!({"siteId":"east","id":job.public_id,"revision":13,"visible":false});
        assert!(acknowledged(&ack, "east", &job));
        for (key, value) in [
            ("id", json!("x")),
            ("siteId", json!("west")),
            ("revision", json!(12)),
            ("visible", json!(true)),
            ("visible", Value::Null),
        ] {
            let mut bad = ack.clone();
            bad[key] = value;
            assert!(!acknowledged(&bad, "east", &job));
        }
    }

    #[test]
    fn inventory_rejects_unknown_site_bad_revision_repeated_ids_and_cursors() {
        let rows: Vec<_> = (1..=25)
            .map(|n| json!({"id":format!("{n:032x}"),"revision":n}))
            .collect();
        let page = json!({"siteId":"east","items":rows,"next":rows[24]["id"]});
        let mut live = BTreeMap::new();
        assert!(accept_page(&page, "west", &mut live).is_err());
        assert!(accept_page(&page, "east", &mut live).unwrap());
        assert_eq!(live.len(), 25);
        assert!(accept_page(&page, "east", &mut live).is_err());
        for bad in [
            json!({"siteId":"east","items":[]}),
            json!({"siteId":"east","items":[],"next":"?a"}),
            json!({"siteId":"east","items":[{"id":"a".repeat(32),"revision":0}],"next":null}),
            json!({"siteId":"east","items":[{"id":"invalid","revision":2}],"next":null}),
        ] {
            assert!(accept_page(&bad, "east", &mut live).is_err());
        }
        let end = json!({"siteId":"east","items":[],"next":null});
        assert!(!accept_page(&end, "east", &mut live).unwrap());
    }

    #[test]
    fn shipping_does_not_accept_a_target_or_a_credential_from_a_write_request() {
        let mut command=json!({"op":"shipment","before":0,"orderId":"00000000-0000-4000-8000-000000000001",
            "request":{"op":"prepare","revision":0,"seq":6}});
        let valid=|cmd:&Value| serde_json::from_value::<Request>(
            json!({"action":"orders","command":cmd,"session":"abc"})).is_ok();
        assert!(valid(&command));
        for key in ["key","origin","url","recipient","method"] {
            let mut extra=command.clone();
            extra[key]=json!("other");
            assert!(!valid(&extra));
        }
        command["request"]["customer"]=json!("forbidden");
        assert!(!valid(&command));
        command["request"]=json!({"op":"read"});
        assert!(valid(&command));
        command["op"]=json!("aftercare");
        assert!(valid(&command));
        command["request"]=json!({"op":"refund","seq":6,"revision":0,"shippingRevision":0,
            "sku":"ED-3","unit":1,"cents":10});
        assert!(valid(&command));
        for key in ["key","origin","url","recipient","method"] {
            let mut extra=command.clone();
            extra[key]=json!("other");
            assert!(!valid(&extra));
            let mut nested=command.clone();
            nested["request"][key]=json!("other");
            assert!(!valid(&nested));
        }
    }

    #[test]
    fn the_vault_secret_never_appears_in_a_snapshot_or_queue_scope() {
        let grant = Grant {
            archive: "a".repeat(32),
            account: "tester".into(),
            revision: 7,
            session: nonce(),
            checked: Instant::now(),
            destination: None,
        };
        let mut site = Link {
            origin: "https://atelier.example".into(),
            site_id: "one".into(),
            token: "f".repeat(64),
            orders_key: Some("9".repeat(64)),
            shipping_key: Some("8".repeat(64)),
            returns_key: Some("7".repeat(64)),
        };
        let scope = site.scope(&grant);
        assert!(!scope.contains(&site.token));
        site.token = "d".repeat(64);
        assert_eq!(scope, site.scope(&grant));
        site.site_id = "two".into();
        assert_ne!(scope, site.scope(&grant));
        let snapshot = Snapshot {
            session: grant.session,
            origin: Some(site.origin),
            site_id: Some(site.site_id),
            rows: Vec::new(),
            error: None,
            shop: None,
            shop_domain: None,
        };
        let data = serde_json::to_string(&snapshot).unwrap();
        assert!(!data.contains(&site.token) && !data.contains("tester") && !data.contains("token"));
        assert!(data.contains("siteId"));
        assert!(!data.contains(&"7".repeat(64)));
        assert!(!data.contains(&"8".repeat(64)) && !data.contains(&"9".repeat(64)));
    }
}
