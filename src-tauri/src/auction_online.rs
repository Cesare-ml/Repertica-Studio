//! Optional connection to Repertica Auctions (MVP 2, contract `artist-v1`).
//!
//! * Sign-in: OAuth 2.0 Authorization Code + PKCE S256 in the **system browser**, with a one-shot loopback
//!   redirect `http://127.0.0.1:<port>/repertica/oauth/callback` (RFC 8252), for the native client
//!   `repertica-desktop-auctions` registered in the Studio provider. No secret is embedded in the app.
//! * Artist API: a native HTTP port restricted to the fixed Auctions origin and to the artist-v1 paths.
//!
//! Access tokens live only in process memory. The device-bound refresh credential and its private key are
//! stored in the OS credential vault; neither is returned to the webview or logged. Nothing is reachable
//! until `ONLINE_ENABLED` is switched on (production provider and service deployed) or, in debug builds
//! only, loopback development origins are configured (`REPERTICA_DEV_STUDIO_ORIGIN`,
//! `REPERTICA_DEV_AUCTIONS_ORIGIN`). Debug builds can also hand the login page to a test browser through
//! `REPERTICA_DEV_LOGIN_URL_FILE` instead of the system browser (manual end-to-end runs).
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::io::{ErrorKind, Read, Write};
use std::net::{Ipv4Addr, TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

/// On since 27 November 2026: the identity provider (studio.repertica.com, page under /id/) and the Auctions
/// service (auctions.repertica.com) are deployed.
pub const ONLINE_ENABLED: bool = true;
pub(crate) const STUDIO_ORIGIN: &str = "https://studio.repertica.com";
const AUCTIONS_ORIGIN: &str = "https://auctions.repertica.com";
const CLIENT_ID: &str = "repertica-desktop-auctions";
const CALLBACK_PATH: &str = "/repertica/oauth/callback";
const LOGIN_TIMEOUT: Duration = Duration::from_secs(300);
const HTTP_TIMEOUT: Duration = Duration::from_secs(15);
const IMAGE_UPLOAD_TIMEOUT: Duration = Duration::from_secs(90);
const MAX_RESPONSE: usize = 262_144;
const MAX_BODY: usize = 8_192;
const MAX_TOKEN_SECONDS: u64 = 900;
/// Artwork image sent for an auction: re-encoded here (JPEG, longest side 2400 px, no metadata).
const IMAGE_MAX_SIDE: u32 = 2400;
const MAX_IMAGE_UPLOAD: usize = 10 * 1024 * 1024;

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Endpoints {
    pub(crate) studio: String,
    pub(crate) auctions: String,
}

pub(crate) fn loopback_origin(value: &str) -> bool {
    let Some(port) = value.strip_prefix("http://127.0.0.1:") else { return false };
    !port.is_empty() && port.len() <= 5 && port.bytes().all(|b| b.is_ascii_digit()) && !port.starts_with('0')
        && port.parse::<u32>().map(|p| (1024..=65_535).contains(&p)).unwrap_or(false)
}

impl Endpoints {
    fn production() -> Self {
        Self { studio: STUDIO_ORIGIN.into(), auctions: AUCTIONS_ORIGIN.into() }
    }

    /// Debug builds only: loopback origins of local synthetic services. Release builds ignore the variables.
    fn development() -> Option<Self> {
        if !cfg!(debug_assertions) {
            return None;
        }
        let studio = std::env::var("REPERTICA_DEV_STUDIO_ORIGIN").ok()?;
        let auctions = std::env::var("REPERTICA_DEV_AUCTIONS_ORIGIN").ok()?;
        (loopback_origin(&studio) && loopback_origin(&auctions)).then_some(Self { studio, auctions })
    }

    pub(crate) fn current() -> Option<Self> {
        if cfg!(feature = "preview") {
            return Self::development();
        }
        // Debug builds pointed at local services use them; otherwise the production services, when enabled.
        Self::development().or_else(|| ONLINE_ENABLED.then(Self::production))
    }

    fn secure(&self) -> bool {
        self.studio.starts_with("https://") && self.auctions.starts_with("https://")
    }
}

pub(crate) struct Token {
    value: String,
    expires_at: Instant,
}

/// In-memory session. `generation` changes on every sign-out so that a late sign-in result is discarded.
#[derive(Default)]
pub struct AuctionSession {
    token: Mutex<Option<Token>>,
    generation: Arc<AtomicU64>,
    signing_in: Arc<AtomicBool>,
    refresh_lock: tokio::sync::Mutex<()>,
}

impl AuctionSession {
    #[cfg(test)]
    pub(crate) fn test_session(bearer: String) -> Self {
        let session = Self::default();
        session.store(0, Token { value: bearer, expires_at: Instant::now() + Duration::from_secs(60) });
        session
    }

    pub(crate) fn matches_pilot_account(&self, revision: u64, account: &str) -> bool {
        self.revision() == revision && self.bearer().and_then(|b| account_binding(&b)).as_deref() == Some(account)
            && self.revision() == revision
    }

    pub(crate) fn signed_in_as(&self, id: i64) -> bool {
        self.bearer().as_deref().and_then(account_id) == Some(id)
    }

    pub(crate) fn shop_candidate(&self) -> bool {
        crate::studio_shop::runtime::installed().is_some_and(|pack|
            self.matches_pilot_account(self.revision(), &pack.manifest.owner))
    }

    pub(crate) fn revision(&self) -> u64 { self.generation.load(Ordering::SeqCst) }
    pub(crate) fn is_current(&self, revision: u64) -> bool {
        self.revision() == revision && self.bearer().is_some() && self.revision() == revision
    }

    fn bearer(&self) -> Option<String> {
        let mut guard = self.token.lock().ok()?;
        match guard.as_ref() {
            Some(token) if token.expires_at > Instant::now() + Duration::from_secs(5) => Some(token.value.clone()),
            _ => {
                *guard = None;
                None
            }
        }
    }

    fn remaining(&self) -> Option<u64> {
        let guard = self.token.lock().ok()?;
        guard.as_ref().and_then(|t| t.expires_at.checked_duration_since(Instant::now())).map(|d| d.as_secs())
    }

    fn store(&self, generation: u64, token: Token) -> bool {
        match self.token.lock() {
            Ok(mut guard) => {
                if self.generation.load(Ordering::SeqCst) != generation {
                    return false;
                }
                *guard = Some(token);
                true
            }
            Err(_) => false,
        }
    }

    pub(crate) fn forget(&self) {
        if let Ok(mut guard) = self.token.lock() {
            *guard = None;
        }
    }

    // An old response must not clear a newer account or a refreshed token.
    fn forget_if_matches(&self, revision: u64, bearer: &str) {
        if let Ok(mut guard) = self.token.lock() {
            if self.revision() == revision && guard.as_ref().is_some_and(|token| token.value == bearer) {
                *guard = None;
            }
        }
    }

    pub(crate) fn sign_out(&self) {
        self.generation.fetch_add(1, Ordering::SeqCst);
        self.forget();
    }

    fn store_login(&self,generation:u64,token:Token,origin:&str,key:&crate::auction_device_session::DeviceKey,refresh:Option<&str>)->Result<bool,String> {
        let mut guard=self.token.lock().map_err(|_|"oauth_unavailable".to_string())?;
        if self.generation.load(Ordering::SeqCst)!=generation {return Ok(false);}
        if let Some(value)=refresh {crate::auction_device_session::save(origin,key,value)?;}
        else if origin==STUDIO_ORIGIN {crate::auction_device_session::clear(origin)?;}
        *guard=Some(token);Ok(true)
    }

    fn end_and_remove_credential(&self,origin:&str)->Result<Option<crate::auction_device_session::Credential>,String> {
        self.generation.fetch_add(1,Ordering::SeqCst);
        let mut guard=self.token.lock().map_err(|_|"oauth_unavailable".to_string())?;
        *guard=None;
        let previous=crate::auction_device_session::load(origin)?;
        crate::auction_device_session::clear(origin)?;
        Ok(previous)
    }
}

fn account_subject(bearer: &str) -> Option<String> {
    let mut parts=bearer.split('.');
    let (Some(_header),Some(payload),Some(_signature),None)=(parts.next(),parts.next(),parts.next(),parts.next()) else {return None};
    let bytes=URL_SAFE_NO_PAD.decode(payload).ok()?;
    if bytes.len()>16_384 {return None;}
    let value:serde_json::Value=serde_json::from_slice(&bytes).ok()?;
    let sub=value.get("sub")?.as_str()?;
    let id=sub.strip_prefix("repertica:")?;
    if id.is_empty() || id.len()>10 || !matches!(id.as_bytes()[0],b'1'..=b'9') || !id.bytes().all(|b|b.is_ascii_digit()) {return None;}
    Some(sub.to_owned())
}

pub(crate) fn account_id(bearer: &str) -> Option<i64> {
    let subject = account_subject(bearer)?;
    let id = subject.strip_prefix("repertica:")?.parse::<i32>().ok()?;
    (id > 0).then_some(i64::from(id))
}

/// Keep the token native and expose only a stable binding to its account.
pub(crate) fn account_binding(bearer: &str) -> Option<String> {
    let sub = account_subject(bearer)?;
    let mut hash=Sha256::new();
    hash.update(b"repertica-desktop-gallery-account-v1\0");
    hash.update(sub.as_bytes());
    Some(format!("{:x}",hash.finalize()))
}

#[derive(Serialize)]
#[serde(rename_all="camelCase")]
pub struct GallerySessionContext { revision:u64, account_binding:String }

#[derive(Serialize, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionStatus {
    /// The online service can be reached from this build.
    available: bool,
    signed_in: bool,
    expires_in_seconds: Option<u64>,
    /// Debug build pointed at local synthetic services.
    development: bool,
    signing_in: bool,
}

fn status_of(session: &AuctionSession) -> ConnectionStatus {
    let endpoints = Endpoints::current();
    let signed_in = endpoints.is_some() && session.bearer().is_some();
    ConnectionStatus {
        available: endpoints.is_some(),
        signed_in,
        expires_in_seconds: if signed_in { session.remaining() } else { None },
        development: endpoints.as_ref().is_some_and(|e| e.studio != STUDIO_ORIGIN),
        signing_in: session.signing_in.load(Ordering::SeqCst),
    }
}

// ---------------------------------------------------------------------------------------------------------
// PKCE and authorization request

pub(crate) struct Pkce {
    pub(crate) verifier: String,
    pub(crate) challenge: String,
    pub(crate) state: String,
}

pub(crate) fn crypto_provider() {
    if rustls::crypto::CryptoProvider::get_default().is_none() {
        // Fails only if another provider was installed concurrently, which is equally fine.
        let _ = rustls::crypto::ring::default_provider().install_default();
    }
}

fn random_token() -> Result<String, String> {
    crypto_provider();
    let mut bytes = [0u8; 32];
    rustls::crypto::ring::default_provider().secure_random.fill(&mut bytes).map_err(|_| "random_unavailable".to_string())?;
    Ok(URL_SAFE_NO_PAD.encode(bytes))
}

pub(crate) fn challenge_for(verifier: &str) -> String {
    URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()))
}

fn new_pkce() -> Result<Pkce, String> {
    let verifier = random_token()?;
    Ok(Pkce { challenge: challenge_for(&verifier), verifier, state: random_token()? })
}

pub(crate) fn redirect_uri(port: u16) -> String {
    format!("http://127.0.0.1:{port}{CALLBACK_PATH}")
}

/// The provider's login page: under /id/ on studio.repertica.com, where it lives beside the historical Studio pilot
/// (same issuer); at /login on local development providers.
pub(crate) fn login_page(endpoints: &Endpoints) -> String {
    if endpoints.studio == STUDIO_ORIGIN { format!("{STUDIO_ORIGIN}/id/login") } else { format!("{}/login", endpoints.studio) }
}

/// The Studio login page: it authenticates the person and then redirects the browser to the loopback URI.
pub(crate) fn login_url(endpoints: &Endpoints, redirect: &str, pkce: &Pkce, choose_account: bool) -> Result<String, String> {
    let mut url = tauri::Url::parse(&login_page(endpoints)).map_err(|_| "oauth_unavailable".to_string())?;
    url.query_pairs_mut()
        .append_pair("client_id", CLIENT_ID)
        .append_pair("redirect_uri", redirect)
        .append_pair("state", &pkce.state)
        .append_pair("code_challenge", &pkce.challenge)
        .append_pair("code_challenge_method", "S256");
    if choose_account {
        // The page must not carry on by itself with whoever is already signed in there.
        url.query_pairs_mut().append_pair("prompt", "select_account");
    }
    Ok(url.into())
}

pub(crate) fn open_browser(url: &str) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    let mut command = {
        use std::os::windows::process::CommandExt;
        let mut c = std::process::Command::new("rundll32");
        c.args(["url.dll,FileProtocolHandler", url]).creation_flags(0x0800_0000);
        c
    };
    #[cfg(target_os = "macos")]
    let mut command = {
        let mut c = std::process::Command::new("open");
        c.arg(url);
        c
    };
    #[cfg(all(unix, not(target_os = "macos")))]
    let mut command = {
        let mut c = std::process::Command::new("xdg-open");
        c.arg(url);
        c
    };
    command.spawn().map(|_| ()).map_err(|_| "browser_unavailable".to_string())
}

/// The system browser. Debug builds only: when `REPERTICA_DEV_LOGIN_URL_FILE` names a file, the login page
/// address is written there for a test browser instead (it carries only the public PKCE challenge and state).
fn open_login(url: &str) -> Result<(), String> {
    if cfg!(debug_assertions) {
        if let Some(file) = std::env::var_os("REPERTICA_DEV_LOGIN_URL_FILE").filter(|v| !v.is_empty()) {
            return std::fs::write(file, url).map_err(|_| "browser_unavailable".to_string());
        }
    }
    open_browser(url)
}

// ---------------------------------------------------------------------------------------------------------
// Loopback callback

fn page(status: &str, title: &str, text: &str) -> String {
    let html = format!(
        "<!doctype html><html lang=\"it\"><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width\">\
         <title>Repertica Studio</title><body style=\"font:16px system-ui,sans-serif;max-width:520px;margin:12vh auto;padding:0 20px;color:#1d2527\">\
         <h1 style=\"font:400 28px Georgia,serif\">{title}</h1><p>{text}</p></body></html>"
    );
    format!(
        "HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\n\
         X-Content-Type-Options: nosniff\r\nContent-Security-Policy: default-src 'none'; style-src 'unsafe-inline'\r\n\
         Content-Length: {}\r\nConnection: close\r\n\r\n{html}",
        html.len()
    )
}

fn reply(stream: &mut TcpStream, response: &str) {
    let _ = stream.write_all(response.as_bytes());
    let _ = stream.flush();
}

fn read_request_head(stream: &mut TcpStream) -> Option<String> {
    stream.set_read_timeout(Some(Duration::from_secs(5))).ok()?;
    let mut buffer = Vec::with_capacity(1024);
    let mut chunk = [0u8; 1024];
    while buffer.len() < 8_192 {
        let read = stream.read(&mut chunk).ok()?;
        if read == 0 {
            break;
        }
        buffer.extend_from_slice(&chunk[..read]);
        if buffer.windows(4).any(|w| w == b"\r\n\r\n") {
            break;
        }
    }
    let text = String::from_utf8(buffer).ok()?;
    text.lines().next().map(str::to_string)
}

fn valid_code(value: &str) -> bool {
    (32..=192).contains(&value.len()) && value.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

fn constant_time_eq(a: &str, b: &str) -> bool {
    a.len() == b.len() && a.bytes().zip(b.bytes()).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

enum Callback {
    Code(String),
    Denied,
    Ignore,
}

fn handle_callback(stream: &mut TcpStream, expected_state: &str) -> Callback {
    let Some(line) = read_request_head(stream) else { return Callback::Ignore };
    let mut parts = line.split(' ');
    let (Some(method), Some(target), Some(version)) = (parts.next(), parts.next(), parts.next()) else {
        reply(stream, &page("400 Bad Request", "Richiesta non valida", "Torna a Repertica Studio."));
        return Callback::Ignore;
    };
    if method != "GET" || !version.starts_with("HTTP/1.") {
        reply(stream, &page("405 Method Not Allowed", "Richiesta non valida", "Torna a Repertica Studio."));
        return Callback::Ignore;
    }
    let Ok(url) = tauri::Url::parse(&format!("http://127.0.0.1{target}")) else {
        reply(stream, &page("400 Bad Request", "Richiesta non valida", "Torna a Repertica Studio."));
        return Callback::Ignore;
    };
    if url.path() != CALLBACK_PATH {
        reply(stream, &page("404 Not Found", "Pagina non trovata", "Torna a Repertica Studio."));
        return Callback::Ignore;
    }
    let pairs: Vec<(String, String)> = url.query_pairs().map(|(k, v)| (k.into_owned(), v.into_owned())).collect();
    let single = |name: &str| {
        let found: Vec<&String> = pairs.iter().filter(|(k, _)| k == name).map(|(_, v)| v).collect();
        (found.len() == 1).then(|| found[0].clone())
    };
    let unknown = pairs.iter().any(|(k, _)| !["code", "state", "error", "error_description"].contains(&k.as_str()));
    let state_ok = single("state").map(|s| constant_time_eq(&s, expected_state)).unwrap_or(false);
    if unknown || !state_ok {
        // Possibly a stale tab or a forged request: refuse it and keep waiting for the genuine redirect.
        reply(stream, &page("400 Bad Request", "Accesso non riconosciuto",
            "Questa risposta non corrisponde all'accesso avviato da Repertica Studio. / This response does not match the sign-in started by Repertica Studio."));
        return Callback::Ignore;
    }
    if single("error").is_some() {
        reply(stream, &page("200 OK", "Accesso annullato", "Puoi chiudere questa finestra e tornare a Repertica Studio. / You can close this window."));
        return Callback::Denied;
    }
    match single("code") {
        Some(code) if valid_code(&code) => {
            reply(stream, &page("200 OK", "Accesso completato",
                "Puoi chiudere questa finestra e tornare a Repertica Studio. / Signed in: you can close this window and return to Repertica Studio."));
            Callback::Code(code)
        }
        _ => {
            reply(stream, &page("400 Bad Request", "Accesso non riuscito", "Torna a Repertica Studio e riprova."));
            Callback::Ignore
        }
    }
}

/// Waits for the single genuine redirect on the loopback listener (or deadline / cancellation).
pub(crate) fn await_callback(listener: &TcpListener, expected_state: &str, deadline: Instant, cancelled: &dyn Fn() -> bool)
    -> Result<String, String> {
    listener.set_nonblocking(true).map_err(|_| "oauth_unavailable".to_string())?;
    loop {
        if cancelled() {
            return Err("sign_in_cancelled".into());
        }
        if Instant::now() >= deadline {
            return Err("sign_in_timeout".into());
        }
        match listener.accept() {
            Ok((mut stream, peer)) => {
                if !peer.ip().is_loopback() {
                    continue;
                }
                let _ = stream.set_nonblocking(false);
                match handle_callback(&mut stream, expected_state) {
                    Callback::Code(code) => return Ok(code),
                    Callback::Denied => return Err("oauth_denied".into()),
                    Callback::Ignore => {}
                }
            }
            Err(error) if error.kind() == ErrorKind::WouldBlock => std::thread::sleep(Duration::from_millis(100)),
            Err(_) => std::thread::sleep(Duration::from_millis(100)),
        }
    }
}

// ---------------------------------------------------------------------------------------------------------
// HTTP

pub(crate) fn http_client(endpoints: &Endpoints) -> Result<reqwest::Client, String> {
    crypto_provider();
    reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(HTTP_TIMEOUT)
        .https_only(endpoints.secure())
        .user_agent(concat!("ReperticaStudio/", env!("CARGO_PKG_VERSION")))
        .build()
        .map_err(|_| "network_unavailable".to_string())
}

async fn bounded_body(mut response: reqwest::Response) -> Result<Vec<u8>, String> {
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| "network_unavailable".to_string())? {
        body.extend_from_slice(&chunk);
        if body.len() > MAX_RESPONSE {
            return Err("invalid_response".into());
        }
    }
    Ok(body)
}

pub(crate) fn jwt_shaped(value: &str) -> bool {
    value.len() <= 8_192
        && value.split('.').count() == 3
        && value.split('.').all(|p| !p.is_empty() && p.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_'))
}

/// Strict reading of the token endpoint answer (same rules as the web client).
pub(crate) fn parse_token_response(body: &[u8], now: Instant) -> Result<Token, String> {
    let bad = || "oauth_exchange_failed".to_string();
    let value: serde_json::Value = serde_json::from_slice(body).map_err(|_| bad())?;
    let object = value.as_object().ok_or_else(bad)?;
    if object.keys().any(|k| !["access_token", "token_type", "expires_in", "scope", "refresh_token"].contains(&k.as_str())) {
        return Err(bad());
    }
    if let Some(v)=object.get("refresh_token") {
        if !v.as_str().is_some_and(jwt_shaped) {return Err(bad());}
    }
    let token = object.get("access_token").and_then(|v| v.as_str()).filter(|t| jwt_shaped(t)).ok_or_else(bad)?;
    let seconds = object.get("expires_in").and_then(|v| v.as_u64()).filter(|s| (1..=MAX_TOKEN_SECONDS).contains(s)).ok_or_else(bad)?;
    if object.get("token_type").and_then(|v| v.as_str()) != Some("Bearer") || object.get("scope").and_then(|v| v.as_str()) != Some("profile") {
        return Err(bad());
    }
    Ok(Token { value: token.to_string(), expires_at: now + Duration::from_secs(seconds) })
}

async fn exchange_code(client: &reqwest::Client, endpoints: &Endpoints, code: &str, redirect: &str, verifier: &str, proof:&str)
    -> Result<(Token,Option<String>), String> {
    // No Origin header: the provider accepts native clients only without one.
    let response = client
        .post(format!("{}/api/identity/token", endpoints.studio))
        .header("Content-Type", "application/json")
        .header("Accept", "application/json")
        .header("DPoP",proof)
        .body(serde_json::json!({ "grant_type": "authorization_code", "client_id": CLIENT_ID,
            "redirect_uri": redirect, "code": code, "code_verifier": verifier }).to_string())
        .send()
        .await
        .map_err(|_| "oauth_exchange_failed".to_string())?;
    if response.status() != reqwest::StatusCode::OK {
        return Err("oauth_exchange_failed".into());
    }
    let started = Instant::now();
    let body=bounded_body(response).await.map_err(|_| "oauth_exchange_failed".to_string())?;
    let token=parse_token_response(&body,started)?;
    let value:serde_json::Value=serde_json::from_slice(&body).map_err(|_|"oauth_exchange_failed".to_string())?;
    let refresh=match value.get("refresh_token") {
        None=>None,
        Some(v)=>Some(v.as_str().filter(|v|jwt_shaped(v)).ok_or_else(||"oauth_exchange_failed".to_string())?.to_string()),
    };
    Ok((token,refresh))
}

async fn device_grant(client:&reqwest::Client,endpoints:&Endpoints,credential:&crate::auction_device_session::Credential,revoke:bool)->Result<Option<Token>,String> {
    let endpoint=format!("{}/api/identity/token",endpoints.studio);
    let proof=credential.key.proof(&endpoint)?;
    let response=client.post(endpoint).header("Content-Type","application/json").header("Accept","application/json").header("DPoP",proof)
        .body(serde_json::json!({"grant_type":if revoke {"revoke"} else {"refresh_token"},"client_id":CLIENT_ID,"refresh_token":credential.refresh_token}).to_string())
        .send().await.map_err(|_|"network_unavailable".to_string())?;
    if matches!(response.status().as_u16(),400|401|403){return Err("sign_in_required".into());}
    if !response.status().is_success(){return Err("service_unavailable".into());}
    if revoke {return Ok(None);}
    let started=Instant::now();let body=bounded_body(response).await?;
    Ok(Some(parse_token_response(&body,started)?))
}

pub(crate) async fn refresh_if_needed(session:&AuctionSession,endpoints:&Endpoints)->Option<String> {
    if let Some(token)=session.bearer(){return Some(token);}
    let _lock=session.refresh_lock.lock().await;
    if let Some(token)=session.bearer(){return Some(token);}
    let generation=session.generation.load(Ordering::SeqCst);
    let credential=crate::auction_device_session::load(&endpoints.studio).ok().flatten()?;
    let client=http_client(endpoints).ok()?;
    match device_grant(&client,endpoints,&credential,false).await {
        Ok(Some(token))=>{if session.store(generation,token){session.bearer()}else{None}}
        Err(error) if error=="sign_in_required"=>{
            if let Ok(_guard)=session.token.lock(){
                if session.generation.load(Ordering::SeqCst)==generation {let _=crate::auction_device_session::clear(&endpoints.studio);}
            }
            None
        },
        _=>None,
    }
}

fn identifier(value: &str) -> bool {
    (1..=100).contains(&value.len()) && value.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

// Archive keys are SQL parameters, not URLs or paths; legacy databases can
// contain characters such as ':' that are not valid in remote identifiers.
fn local_artwork_key(value: &str) -> bool {
    (1..=1024).contains(&value.len()) && !value.chars().any(char::is_control)
}

fn digits(value: &str, max: usize) -> bool {
    (1..=max).contains(&value.len()) && value.bytes().all(|b| b.is_ascii_digit()) && !value.starts_with('0')
}

/// Only the artist-v1 operations, with strictly shaped parameters. The webview never chooses the origin.
pub(crate) fn allowed_request(method: &str, target: &str) -> bool {
    let (path, query) = match target.split_once('?') {
        Some((p, q)) => (p, Some(q)),
        None => (target, None),
    };
    let segments: Vec<&str> = path.strip_prefix("/api/artist/").map(|rest| rest.split('/').collect()).unwrap_or_default();
    match (method, segments.as_slice(), query) {
        ("GET", ["tenants"], None) => true,
        ("GET", ["test-capability"], None) => true,
        ("GET", ["telegram"], None) => true,
        ("POST", ["telegram", action], None) => matches!(*action, "link" | "confirm" | "disconnect"),
        ("POST", ["personal-certificates"], None) => true,
        ("GET", ["auctions"], Some(q)) => {
            let pairs: Vec<(&str, &str)> = q.split('&').filter_map(|p| p.split_once('=')).collect();
            pairs.len() == q.split('&').count() && pairs.len() == 2
                && pairs[0].0 == "tenantId" && identifier(pairs[0].1) && pairs[1].0 == "page" && digits(pairs[1].1, 3)
        }
        ("GET", ["auctions", id], None) => identifier(id),
        ("GET", ["auctions", id, "bids"], q) => {
            identifier(id) && q.map(|q| q.strip_prefix("cursor=").map(|c| digits(c, 16)).unwrap_or(false)).unwrap_or(true)
        }
        ("GET", ["auctions", id, "participants"], None) => identifier(id),
        ("GET", ["auctions", id, "terms"], None) => identifier(id),
        ("GET", ["auctions", id, "analytics"], Some(q)) => identifier(id) && matches!(q, "days=7" | "days=30" | "days=90"),
        ("GET", ["email-policy"], Some(q)) => q.strip_prefix("tenantId=").map(identifier).unwrap_or(false),
        ("POST", ["email-policy", "blocks"], None) => true,
        ("POST", ["email-policy", "blocks", id, "removal"], None) => {
            id.len() == 24 && id.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        }
        ("POST", ["publications"], None) => true,
        ("POST", ["auctions", id, "payment"], None) => identifier(id),
        ("POST", ["auctions", id, "removal"], None) => identifier(id),
        ("GET", ["profile"], Some(q)) => q.strip_prefix("tenantId=").map(identifier).unwrap_or(false),
        ("POST", ["profile"], None) => true,
        ("POST", ["auctions", id, "edit"], None) => identifier(id),
        ("POST", ["auctions", id, "video"], None) => identifier(id),
        ("POST", ["auctions", id, "visibility"], None) => identifier(id),
        ("POST", ["auctions", id, "gallery"], None) => identifier(id),
        ("GET", ["auctions", id, "gallery"], None) => identifier(id),
        ("POST", ["auctions", id, "gallery", "edit"], None) => identifier(id),
        ("POST", ["auctions", id, "artwork-reference"], None) => identifier(id),
        ("POST", ["auctions", id, "fictional-test"], None) => identifier(id),
        ("POST", ["auctions", id, "close-without-award"], None) => identifier(id),
        ("POST", ["auctions", id, "bids", bid, "cancellation"], None) => identifier(id) && identifier(bid),
        _ => false,
    }
}

fn idempotency_key(value: &str) -> bool {
    (16..=96).contains(&value.len()) && value.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

#[derive(Serialize, Debug)]
pub struct ApiResponse {
    pub(crate) status: u16,
    pub(crate) body: serde_json::Value,
}

/// One artist API call. A transport failure is an error (the caller treats the outcome as uncertain);
/// any HTTP answer, including refusals, is returned as data.
pub(crate) async fn send_api(client: &reqwest::Client, endpoints: &Endpoints, bearer: &str, method: &str, target: &str,
    body: Option<&str>, key: Option<&str>) -> Result<ApiResponse, String> {
    if !allowed_request(method, target) {
        return Err("request_not_allowed".into());
    }
    let mut request = match method {
        "GET" => {
            if body.is_some() || key.is_some() {
                return Err("request_not_allowed".into());
            }
            client.get(format!("{}{target}", endpoints.auctions))
        }
        _ => {
            let body = body.filter(|b| b.len() <= MAX_BODY && serde_json::from_str::<serde_json::Value>(b).map(|v| v.is_object()).unwrap_or(false))
                .ok_or_else(|| "request_not_allowed".to_string())?;
            let key = key.filter(|k| idempotency_key(k)).ok_or_else(|| "request_not_allowed".to_string())?;
            client.post(format!("{}{target}", endpoints.auctions))
                .header("Content-Type", "application/json")
                .header("Idempotency-Key", key)
                .body(body.to_string())
        }
    };
    request = request.header("Accept", "application/json").header("Authorization", format!("Bearer {bearer}"));
    let response = request.send().await.map_err(|_| "network_unavailable".to_string())?;
    let status = response.status().as_u16();
    let bytes = bounded_body(response).await?;
    let body = if bytes.is_empty() { serde_json::Value::Null } else { serde_json::from_slice(&bytes).unwrap_or(serde_json::Value::Null) };
    Ok(ApiResponse { status, body })
}

/// The artwork's main image from the local archive, re-encoded on this computer so that only pixels leave it:
/// JPEG, longest side at most 2400 px, without EXIF/GPS or other metadata. The original stays in the archive.
pub(crate) fn artwork_image_for_upload(db: &crate::db::Database, artwork_id: &str, expected: Option<&str>) -> Result<Vec<u8>, String> {
    if !local_artwork_key(artwork_id) {
        return Err("artwork_not_found".into());
    }
    let relative: Option<String> = {
        let conn = db.conn.lock().map_err(|_| "archive_unavailable".to_string())?;
        match conn.query_row("SELECT image_path FROM artworks WHERE id = ?1", [artwork_id], |row| row.get::<_, Option<String>>(0)) {
            Ok(path) => path,
            Err(rusqlite::Error::QueryReturnedNoRows) => return Err("artwork_not_found".into()),
            Err(_) => return Err("archive_unavailable".into()),
        }
    };
    let relative = relative.filter(|p| !p.is_empty()).ok_or_else(|| "artwork_image_missing".to_string())?;
    reencode_archive_image(db, &relative, expected)
}

fn reencode_archive_image(db: &crate::db::Database, relative: &str, expected: Option<&str>) -> Result<Vec<u8>, String> {
    let original = crate::media::read_media_file(&db.directory, &relative).map_err(|_| "artwork_image_missing".to_string())?;
    if expected.is_some_and(|digest| format!("{:x}", Sha256::digest(&original)) != digest) {
        return Err("review_changed".into());
    }
    let encoded = crate::imaging::export(&original, false, 90, Some(IMAGE_MAX_SIDE), Some(IMAGE_MAX_SIDE))
        .map_err(|_| "artwork_image_invalid".to_string())?;
    if encoded.bytes.len() > MAX_IMAGE_UPLOAD {
        return Err("artwork_image_too_large".into());
    }
    Ok(encoded.bytes)
}

/// A secondary image must belong to the selected artwork; callers never supply paths.
pub(crate) fn gallery_image_for_upload(db: &crate::db::Database, artwork_id: &str, image_id: &str, expected: &str) -> Result<Vec<u8>, String> {
    if !local_artwork_key(artwork_id) || !local_artwork_key(image_id) { return Err("artwork_image_missing".into()); }
    let relative: String = {
        let conn = db.conn.lock().map_err(|_| "archive_unavailable".to_string())?;
        conn.query_row("SELECT image_path FROM artwork_images WHERE id=?1 AND artwork_id=?2", [image_id,artwork_id], |row| row.get(0))
            .map_err(|error| match error { rusqlite::Error::QueryReturnedNoRows => "artwork_image_missing".to_string(), _ => "archive_unavailable".to_string() })?
    };
    reencode_archive_image(db, &relative, Some(expected))
}

/// Uploads one image to the artist's private staging area (POST /api/artist/images).
pub(crate) async fn send_image(client: &reqwest::Client, endpoints: &Endpoints, bearer: &str, jpeg: Vec<u8>) -> Result<ApiResponse, String> {
    if jpeg.is_empty() || jpeg.len() > MAX_IMAGE_UPLOAD {
        return Err("artwork_image_too_large".into());
    }
    let response = client.post(format!("{}/api/artist/images", endpoints.auctions))
        .timeout(IMAGE_UPLOAD_TIMEOUT)
        .header("Content-Type", "image/jpeg")
        .header("Accept", "application/json")
        .header("Authorization", format!("Bearer {bearer}"))
        .body(jpeg)
        .send().await.map_err(|_| "network_unavailable".to_string())?;
    let status = response.status().as_u16();
    let bytes = bounded_body(response).await?;
    let body = if bytes.is_empty() { serde_json::Value::Null } else { serde_json::from_slice(&bytes).unwrap_or(serde_json::Value::Null) };
    Ok(ApiResponse { status, body })
}

// ---------------------------------------------------------------------------------------------------------
// Commands

#[tauri::command]
pub async fn auction_connection_status(app: tauri::AppHandle, session: tauri::State<'_, AuctionSession>) -> Result<ConnectionStatus,String> {
    if let Some(endpoints)=Endpoints::current(){let _=refresh_if_needed(&session,&endpoints).await;}
    if !session.shop_candidate() { crate::studio_shop::revoke(&app); }
    Ok(status_of(&session))
}

#[tauri::command]
pub async fn auction_sign_out(app: tauri::AppHandle, session: tauri::State<'_, AuctionSession>) -> Result<ConnectionStatus,String> {
    let endpoints=Endpoints::current().ok_or_else(||"auctions_not_available".to_string())?;
    let previous=session.end_and_remove_credential(&endpoints.studio);
    crate::studio_shop::revoke(&app);
    let previous=previous?;
    if let (Some(credential),Ok(client))=(previous,http_client(&endpoints)) {
        // Local logout is immediate even when the service is offline; revoke remotely when reachable.
        let _=device_grant(&client,&endpoints,&credential,true).await;
    }
    Ok(status_of(&session))
}

struct SigningIn(Arc<AtomicBool>);
impl Drop for SigningIn {
    fn drop(&mut self) {
        self.0.store(false, Ordering::SeqCst);
    }
}

/// The whole sign-in: loopback listener, PKCE, browser, single callback, code exchange, in-memory token.
/// `open` shows the login page to the person (the system browser in the app, a simulated browser in tests).
/// `claim` is given when there are several artists: it may refuse the online account that came back.
pub(crate) async fn sign_in_flow(session: &AuctionSession, endpoints: &Endpoints, open: &(dyn Fn(&str) -> Result<(), String> + Sync),
    timeout: Duration, claim: Option<&(dyn Fn(i64) -> Result<(), String> + Sync)>) -> Result<(), String> {
    if session.signing_in.swap(true, Ordering::SeqCst) {
        return Err("sign_in_in_progress".into());
    }
    let _guard = SigningIn(session.signing_in.clone());
    let generation = session.generation.fetch_add(1,Ordering::SeqCst)+1;
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).map_err(|_| "oauth_unavailable".to_string())?;
    let port = listener.local_addr().map_err(|_| "oauth_unavailable".to_string())?.port();
    let redirect = redirect_uri(port);
    let pkce = new_pkce()?;
    let key=crate::auction_device_session::DeviceKey::generate()?;
    open(&login_url(endpoints, &redirect, &pkce, claim.is_some())?)?;
    let state = pkce.state.clone();
    let generations = session.generation.clone();
    let code = tauri::async_runtime::spawn_blocking(move || {
        await_callback(&listener, &state, Instant::now() + timeout, &|| generations.load(Ordering::SeqCst) != generation)
    })
    .await
    .map_err(|_| "oauth_unavailable".to_string())??;
    let client = http_client(endpoints)?;
    let proof=key.proof(&format!("{}/api/identity/token",endpoints.studio))?;
    let (token,refresh) = exchange_code(&client, endpoints, &code, &redirect, &pkce.verifier,&proof).await?;
    if let (Some(claim), Some(online)) = (claim, account_id(&token.value)) {
        if let Err(refused) = claim(online) {
            // Nothing is kept here; end the grant just created on the service as well.
            if let Some(refresh_token) = refresh {
                let credential = crate::auction_device_session::Credential { key, refresh_token };
                let _ = device_grant(&client, endpoints, &credential, true).await;
            }
            return Err(refused);
        }
    }
    if !session.store_login(generation,token,&endpoints.studio,&key,refresh.as_deref())? {
        return Err("sign_in_cancelled".into());
    }
    Ok(())
}

#[tauri::command]
pub async fn auction_sign_in(app: tauri::AppHandle, session: tauri::State<'_, AuctionSession>, accounts: tauri::State<'_, crate::accounts::Accounts>)
    -> Result<ConnectionStatus, String> {
    let endpoints = Endpoints::current().ok_or_else(|| "auctions_not_available".to_string())?;
    crate::studio_shop::revoke(&app);
    let claim = |online: i64| accounts.claim_online_account(online, |artist| {
        let stored = crate::auction_device_session::load_for(&endpoints.studio, artist).ok().flatten()?;
        account_id(&stored.refresh_token)
    });
    let claim = accounts.several().then_some(&claim as &(dyn Fn(i64) -> Result<(), String> + Sync));
    sign_in_flow(&session, &endpoints, &open_login, LOGIN_TIMEOUT, claim).await?;
    Ok(status_of(&session))
}

/// Open the fixed management console, where the artist authenticates in the browser and obtains
/// a private, HttpOnly test-session cookie. No access token or secret is placed in the URL.
#[tauri::command]
pub fn auction_open_management() -> Result<(), String> {
    let endpoints = Endpoints::current().ok_or_else(|| "auctions_not_available".to_string())?;
    open_browser(&management_url(&endpoints))
}

#[tauri::command]
pub fn auction_open_sharing(auction_id:String) -> Result<(), String> {
    if !identifier(&auction_id) { return Err("invalid_auction".into()); }
    let endpoints = Endpoints::current().ok_or_else(|| "auctions_not_available".to_string())?;
    open_browser(&format!("{}/manage/#aste/{}/condividi",endpoints.auctions,auction_id))
}

fn safe_telegram_link(value:&str) -> Option<String> {
    let url=tauri::Url::parse(value).ok()?;
    if url.scheme()!="https" || url.host_str()!=Some("t.me") || !url.username().is_empty() || url.password().is_some()
        || url.port().is_some() || url.fragment().is_some() { return None; }
    let bot=url.path().strip_prefix('/')?;
    if !(5..=32).contains(&bot.len()) || !bot.bytes().all(|b| b.is_ascii_alphanumeric() || b==b'_') { return None; }
    let mut query=url.query_pairs();
    let (name,token)=query.next()?;
    if name!="start" || query.next().is_some() || token.is_empty() || token.len()>64
        || !token.bytes().all(|b| b.is_ascii_alphanumeric() || b==b'_' || b==b'-') { return None; }
    Some(format!("https://t.me/{bot}?start={token}"))
}

#[tauri::command]
pub fn auction_open_telegram(url:String) -> Result<(), String> {
    let safe=safe_telegram_link(&url).ok_or_else(|| "invalid_telegram_link".to_string())?;
    open_browser(&safe)
}

fn management_url(endpoints: &Endpoints) -> String { format!("{}/manage/", endpoints.auctions) }

/// Uploads the main image of one archive artwork for an auction; the answer carries the staged image id.
#[tauri::command]
pub async fn auction_upload_artwork_image(session: tauri::State<'_, AuctionSession>, db: tauri::State<'_, crate::db::Database>,
    artwork_id: String, expected_digest: Option<String>, expected_session_revision: Option<u64>,
    expected_account_binding: Option<String>) -> Result<ApiResponse, String> {
    if expected_session_revision.is_some() != expected_account_binding.is_some() { return Err("sign_in_required".into()); }
    let revision=expected_session_revision.unwrap_or_else(|| session.revision());
    if session.revision()!=revision { return Err("sign_in_required".into()); }
    let endpoints = Endpoints::current().ok_or_else(|| "auctions_not_available".to_string())?;
    let Some(bearer) = refresh_if_needed(&session,&endpoints).await else {
        return Ok(ApiResponse { status: 401, body: serde_json::json!({ "error": "sign_in_required" }) });
    };
    if !session.is_current(revision) || expected_account_binding.as_ref().is_some_and(|binding| account_binding(&bearer).as_deref()!=Some(binding.as_str())) { return Err("sign_in_required".into()); }
    let jpeg = artwork_image_for_upload(&db, &artwork_id, expected_digest.as_deref())?;
    if !session.is_current(revision) { return Err("sign_in_required".into()); }
    let client = http_client(&endpoints)?;
    let response = send_image(&client, &endpoints, &bearer, jpeg).await?;
    if response.status == 401 {
        session.forget_if_matches(revision,&bearer);
    }
    if session.revision()!=revision { return Err("sign_in_required".into()); }
    Ok(response)
}

#[tauri::command]
pub async fn auction_upload_gallery_image(session: tauri::State<'_, AuctionSession>, db: tauri::State<'_, crate::db::Database>,
    artwork_id: String, image_id: String, expected_digest: String, expected_session_revision:u64,
    expected_account_binding:String) -> Result<ApiResponse, String> {
    let revision=expected_session_revision;
    if session.revision()!=revision {return Err("sign_in_required".into());}
    let endpoints = Endpoints::current().ok_or_else(|| "auctions_not_available".to_string())?;
    let Some(bearer) = refresh_if_needed(&session,&endpoints).await else {
        return Ok(ApiResponse { status: 401, body: serde_json::json!({ "error": "sign_in_required" }) });
    };
    if !session.is_current(revision) || account_binding(&bearer).as_deref()!=Some(expected_account_binding.as_str()) {return Err("sign_in_required".into());}
    let jpeg = gallery_image_for_upload(&db, &artwork_id, &image_id, &expected_digest)?;
    if !session.is_current(revision) {return Err("sign_in_required".into());}
    let client = http_client(&endpoints)?;
    let response=send_image(&client, &endpoints, &bearer, jpeg).await?;
    if response.status==401 {session.forget_if_matches(revision,&bearer);}
    if session.revision()!=revision {return Err("sign_in_required".into());}
    Ok(response)
}

/// Authenticated preview of an image already attached to this artist's auction.
/// The webview never supplies an origin or sees a token, including for private test auctions.
#[tauri::command]
pub async fn auction_gallery_session(session: tauri::State<'_, AuctionSession>) -> Result<GallerySessionContext,String> {
    let revision=session.revision();
    let endpoints=Endpoints::current().ok_or_else(||"auctions_not_available".to_string())?;
    let bearer=refresh_if_needed(&session,&endpoints).await.ok_or_else(||"sign_in_required".to_string())?;
    if !session.is_current(revision) { return Err("sign_in_required".into()); }
    let account_binding=account_binding(&bearer).ok_or_else(||"sign_in_required".to_string())?;
    if !session.is_current(revision) { return Err("sign_in_required".into()); }
    Ok(GallerySessionContext{revision,account_binding})
}

#[tauri::command]
pub async fn auction_published_image(session: tauri::State<'_, AuctionSession>, auction_id: String,
    image_id: String, expected_session_revision: u64, expected_account_binding: String) -> Result<String, String> {
    if !identifier(&auction_id) || image_id.len() != 64 || !image_id.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)) {
        return Err("request_not_allowed".into());
    }
    let revision = expected_session_revision;
    if session.revision() != revision { return Err("sign_in_required".into()); }
    let endpoints = Endpoints::current().ok_or_else(|| "auctions_not_available".to_string())?;
    let bearer = refresh_if_needed(&session, &endpoints).await.ok_or_else(|| "sign_in_required".to_string())?;
    if !session.is_current(revision) || account_binding(&bearer).as_deref()!=Some(expected_account_binding.as_str()) { return Err("sign_in_required".into()); }
    let client = http_client(&endpoints)?;
    let mut response = client.get(format!("{}/api/artist/auctions/{}/gallery/{}", endpoints.auctions, auction_id, image_id))
        .header("Authorization", format!("Bearer {bearer}"))
        .header("Accept", "image/webp").send().await.map_err(|_| "network_unavailable".to_string())?;
    if response.status().as_u16() == 401 { session.forget_if_matches(revision, &bearer); return Err("sign_in_required".into()); }
    if !session.is_current(revision) { return Err("sign_in_required".into()); }
    if !response.status().is_success() || !response.headers().get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok()).is_some_and(|v| v.split(';').next() == Some("image/webp")) {
        return Err("invalid_response".into());
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| "network_unavailable".to_string())? {
        if bytes.len().saturating_add(chunk.len()) > MAX_IMAGE_UPLOAD { return Err("invalid_response".into()); }
        bytes.extend_from_slice(&chunk);
    }
    if !session.is_current(revision) { return Err("sign_in_required".into()); }
    if bytes.len() < 12 || &bytes[..4] != b"RIFF" || &bytes[8..12] != b"WEBP" { return Err("invalid_response".into()); }
    Ok(format!("data:image/webp;base64,{}", base64::engine::general_purpose::STANDARD.encode(bytes)))
}

#[tauri::command]
pub async fn auction_api_request(session: tauri::State<'_, AuctionSession>, method: String, path: String,
    body: Option<String>, idempotency_key: Option<String>, expected_session_revision: Option<u64>, expected_account_binding: Option<String>) -> Result<ApiResponse, String> {
    let endpoints = Endpoints::current().ok_or_else(|| "auctions_not_available".to_string())?;
    session_api_request(&session, &endpoints, &method, &path, body.as_deref(), idempotency_key.as_deref(), expected_session_revision, expected_account_binding.as_deref()).await
}

/// Bind the whole request to the session that initiated it. A response after
/// account switch is uncertain, so callers must retain their idempotent journal.
async fn session_api_request(session: &AuctionSession, endpoints: &Endpoints, method: &str, path: &str,
    body: Option<&str>, idempotency_key: Option<&str>, expected_session_revision: Option<u64>, expected_account_binding: Option<&str>) -> Result<ApiResponse, String> {
    if !allowed_request(&method, &path) {
        return Err("request_not_allowed".into());
    }
    let revision = session.revision();
    let gallery_binding = path.starts_with("/api/artist/auctions/") &&
        ((method == "GET" && path.ends_with("/gallery")) ||
         (method == "POST" && (path.ends_with("/gallery") || path.ends_with("/gallery/edit"))));
    if (gallery_binding && (expected_session_revision.is_none() || expected_account_binding.is_none())) || expected_session_revision.is_some_and(|expected| expected != revision) {
        return Err("sign_in_required".into());
    }
    let Some(bearer) = refresh_if_needed(session,endpoints).await else {
        // Not a lost answer: the person must sign in, nothing was sent.
        return Ok(ApiResponse { status: 401, body: serde_json::json!({ "error": "sign_in_required" }) });
    };
    if !session.is_current(revision) || (expected_account_binding.is_some() && account_binding(&bearer).as_deref()!=expected_account_binding) { return Err("sign_in_required".into()); }
    let client = http_client(endpoints)?;
    let response = send_api(&client, endpoints, &bearer, method, path, body, idempotency_key).await?;
    if response.status == 401 {
        session.forget_if_matches(revision, &bearer);
    }
    if session.revision() != revision { return Err("sign_in_required".into()); }
    Ok(response)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::thread;

    fn account_token(id:u32) -> String {
        let payload=serde_json::json!({"sub":format!("repertica:{id}")}).to_string();
        format!("aaa.{}.ccc",URL_SAFE_NO_PAD.encode(payload.as_bytes()))
    }

    fn local() -> Endpoints {
        Endpoints { studio: "http://127.0.0.1:1".into(), auctions: "http://127.0.0.1:2".into() }
    }

    #[test]
    fn pkce_matches_the_rfc_7636_vector_and_tokens_are_fresh() {
        assert_eq!(challenge_for("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"), "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
        let a = new_pkce().unwrap();
        let b = new_pkce().unwrap();
        assert_eq!(a.verifier.len(), 43);
        assert_eq!(a.state.len(), 43);
        assert_ne!(a.verifier, b.verifier);
        assert_ne!(a.state, a.verifier);
        assert_eq!(a.challenge, challenge_for(&a.verifier));
    }

    #[test]
    fn login_url_carries_exactly_the_provider_parameters() {
        let pkce = Pkce { verifier: "v".repeat(43), challenge: "c".repeat(43), state: "s".repeat(43) };
        let url = tauri::Url::parse(&login_url(&Endpoints::production(), &redirect_uri(49152), &pkce, false).unwrap()).unwrap();
        assert_eq!(url.origin().ascii_serialization(), STUDIO_ORIGIN);
        assert_eq!(url.path(), "/id/login", "the provider page beside the Studio pilot");
        let pairs: Vec<(String, String)> = url.query_pairs().map(|(k, v)| (k.into(), v.into())).collect();
        assert_eq!(pairs, vec![
            ("client_id".into(), "repertica-desktop-auctions".into()),
            ("redirect_uri".into(), "http://127.0.0.1:49152/repertica/oauth/callback".into()),
            ("state".into(), "s".repeat(43)),
            ("code_challenge".into(), "c".repeat(43)),
            ("code_challenge_method".into(), "S256".into()),
        ]);
        assert!(!url.as_str().contains(&"v".repeat(43)), "the verifier never leaves the process");
    }

    #[test]
    fn only_loopback_development_origins_are_accepted() {
        assert!(loopback_origin("http://127.0.0.1:4173"));
        for bad in ["https://127.0.0.1:4173", "http://localhost:4173", "http://127.0.0.1", "http://127.0.0.1:80",
            "http://127.0.0.1:04173", "http://127.0.0.1:4173/", "http://127.0.0.1:99999", "http://10.0.0.1:4173"] {
            assert!(!loopback_origin(bad), "{bad}");
        }
        assert!(Endpoints::production().secure());
        assert!(!local().secure());
        assert!(ONLINE_ENABLED, "the services are deployed");
        assert_eq!(login_page(&Endpoints::production()), "https://studio.repertica.com/id/login");
        assert_eq!(management_url(&Endpoints::production()), "https://auctions.repertica.com/manage/");
        assert_eq!(management_url(&local()), format!("{}/manage/", local().auctions));
        assert_eq!(login_page(&local()), "http://127.0.0.1:1/login");
        assert_eq!(Endpoints::current(), Some(Endpoints::production()), "tests run without development origins");
    }

    #[test]
    fn artist_api_allowlist() {
        for ok in [("GET", "/api/artist/tenants"), ("GET", "/api/artist/test-capability"), ("GET", "/api/artist/auctions?tenantId=artist-a&page=1"),
            ("GET", "/api/artist/telegram"), ("POST", "/api/artist/telegram/link"), ("POST", "/api/artist/telegram/confirm"), ("POST", "/api/artist/telegram/disconnect"),
            ("GET", "/api/artist/auctions/lot_1"), ("GET", "/api/artist/auctions/lot-1/bids"),
            ("GET", "/api/artist/auctions/lot-1/bids?cursor=105"), ("POST", "/api/artist/publications"),
            ("GET", "/api/artist/auctions/lot-1/participants"), ("GET", "/api/artist/auctions/lot_1/terms"),
            ("GET", "/api/artist/auctions/lot-1/analytics?days=7"), ("GET", "/api/artist/auctions/lot-1/analytics?days=90"),
            ("GET", "/api/artist/email-policy?tenantId=artist-a"), ("POST", "/api/artist/email-policy/blocks"),
            ("POST", "/api/artist/email-policy/blocks/0123456789abcdef01234567/removal"),
            ("POST", "/api/artist/auctions/lot-1/payment"), ("POST", "/api/artist/auctions/lot-1/removal"),
            ("GET", "/api/artist/profile?tenantId=artist-a"), ("POST", "/api/artist/profile"),
            ("POST", "/api/artist/auctions/lot-1/edit"), ("POST", "/api/artist/auctions/lot-1/close-without-award"),
            ("POST", "/api/artist/auctions/lot-1/video"), ("POST", "/api/artist/auctions/lot-1/visibility"),
            ("GET", "/api/artist/auctions/lot-1/gallery"), ("POST", "/api/artist/auctions/lot-1/gallery/edit"),
            ("POST", "/api/artist/auctions/lot-1/artwork-reference"),
            ("POST", "/api/artist/auctions/lot-1/fictional-test"),
            ("POST", "/api/artist/auctions/lot-1/bids/0a52304b-27e4-4744-9c16-46976bae9284/cancellation")] {
            assert!(allowed_request(ok.0, ok.1), "{ok:?}");
        }
        for bad in [("POST", "/api/artist/tenants"), ("POST", "/api/artist/test-capability"), ("GET", "/api/artist/test-capability?x=1"), ("GET", "/api/artist/auctions"), ("GET", "/api/artist/auctions?page=1&tenantId=a"),
            ("GET", "/api/artist/telegram?x=1"), ("POST", "/api/artist/telegram/other"), ("POST", "/api/artist/telegram/link?x=1"),
            ("GET", "/api/artist/auctions?tenantId=a&page=0"), ("GET", "/api/artist/auctions?tenantId=a&page=1&x=1"),
            ("GET", "/api/artist/auctions/../tenants"), ("GET", "/api/artist/auctions/a/bids?cursor=0"),
            ("GET", "/api/artist/auctions/a/bids?cursor=1&x=2"), ("GET", "/api/catalog/auctions"), ("GET", "https://evil.test/api/artist/tenants"),
            ("DELETE", "/api/artist/auctions/a"), ("POST", "/api/artist/auctions/a/bids/b/cancellation?x=1"),
            ("GET", "//evil.test/api/artist/tenants"), ("GET", "/api/artist/auctions/a%2Fb"),
            ("GET", "/api/artist/auctions/a/participants?x=1"), ("POST", "/api/artist/auctions/a/participants"),
            ("GET", "/api/artist/auctions/a/analytics?days=8"), ("GET", "/api/artist/auctions/a/analytics?days=7&x=1"),
            ("GET", "/api/artist/auctions/a/edit"), ("POST", "/api/artist/auctions/a/edit?x=1"),
            ("GET", "/api/artist/auctions/a/video"), ("POST", "/api/artist/auctions/a/video?x=1"),
            ("GET", "/api/artist/auctions/a/visibility"), ("POST", "/api/artist/auctions/a/visibility?x=1"),
            ("GET", "/api/artist/auctions/a/gallery/edit"), ("POST", "/api/artist/auctions/a/gallery/edit?x=1"),
            ("GET", "/api/artist/auctions/a/artwork-reference"), ("POST", "/api/artist/auctions/a/artwork-reference?x=1"),
            ("POST", "/api/artist/auctions/a%2Fb/artwork-reference"),
            ("GET", "/api/artist/auctions/a/fictional-test"), ("POST", "/api/artist/auctions/a/fictional-test?x=1"),
            ("POST", "/api/artist/auctions/a%2Fb/fictional-test"),
            ("POST", "/api/artist/auctions/a%2Fb/close-without-award"),
            ("GET", "/api/artist/auctions/a/terms?x=1"), ("GET", "/api/artist/email-policy"),
            ("GET", "/api/artist/email-policy?tenantId=a&x=1"), ("GET", "/api/artist/email-policy?tenantId=a/b"),
            ("DELETE", "/api/artist/email-policy/blocks/0123456789abcdef01234567"), ("POST", "/api/artist/email-policy/blocks?x=1"),
            ("POST", "/api/artist/email-policy/blocks/0123456789ABCDEF01234567/removal"),
            ("POST", "/api/artist/email-policy/blocks/short/removal"), ("GET", "/api/artist/email-policy/blocks"),
            ("GET", "/api/artist/auctions/a/payment"), ("POST", "/api/artist/auctions/a/payment?x=1"),
            ("POST", "/api/artist/auctions/a%2Fb/payment"), ("POST", "/api/artist/auctions/payment"),
            ("GET", "/api/artist/auctions/a/removal"), ("POST", "/api/artist/auctions/a/removal?x=1"),
            ("POST", "/api/artist/auctions/a%2Fb/removal"), ("POST", "/api/artist/auctions/removal"),
            ("GET", "/api/artist/profile"), ("GET", "/api/artist/profile?tenantId=a&x=1"),
            ("GET", "/api/artist/profile?tenantId=a/b"), ("POST", "/api/artist/profile?x=1"),
            ("DELETE", "/api/artist/profile")] {
            assert!(!allowed_request(bad.0, bad.1), "{bad:?}");
        }
    }

    #[test]
    fn telegram_link_opener_accepts_only_the_expected_bot_start_url() {
        assert_eq!(safe_telegram_link("https://t.me/ReperticaBot?start=abc_123-X").as_deref(), Some("https://t.me/ReperticaBot?start=abc_123-X"));
        for bad in ["https://t.me.evil.test/ReperticaBot?start=abc", "https://user@t.me/ReperticaBot?start=abc",
            "https://t.me/ReperticaBot?start=x&other=y", "https://t.me/ReperticaBot/extra?start=x",
            "https://t.me/ReperticaBot?start=x#fragment", "http://t.me/ReperticaBot?start=x", "https://t.me/ReperticaBot?start=%0A"] {
            assert!(safe_telegram_link(bad).is_none());
        }
    }

    #[test]
    fn token_answers_are_read_strictly() {
        let now = Instant::now();
        let good = br#"{"access_token":"aaa.bbb.ccc","token_type":"Bearer","expires_in":900,"scope":"profile"}"#;
        let token = parse_token_response(good, now).unwrap();
        assert_eq!(token.value, "aaa.bbb.ccc");
        assert_eq!(token.expires_at, now + Duration::from_secs(900));
        for bad in [r#"{"access_token":"aaa.bbb.ccc","token_type":"Bearer","expires_in":901,"scope":"profile"}"#,
            r#"{"access_token":"aaa.bbb.ccc","token_type":"bearer","expires_in":900,"scope":"profile"}"#,
            r#"{"access_token":"aaa.bbb.ccc","token_type":"Bearer","expires_in":900,"scope":"artworks:create"}"#,
            r#"{"access_token":"not a jwt","token_type":"Bearer","expires_in":900,"scope":"profile"}"#,
            r#"{"access_token":"aaa.bbb.ccc","token_type":"Bearer","expires_in":900,"scope":"profile","refresh_token":"x"}"#,
            r#"[]"#, "not json"] {
            assert!(parse_token_response(bad.as_bytes(), now).is_err(), "{bad}");
        }
    }

    #[test]
    fn session_forgets_tokens_and_discards_late_sign_ins() {
        let session = AuctionSession::default();
        let generation = session.generation.load(Ordering::SeqCst);
        assert!(session.store(generation, Token { value: "aaa.bbb.ccc".into(), expires_at: Instant::now() + Duration::from_secs(600) }));
        assert_eq!(session.bearer().as_deref(), Some("aaa.bbb.ccc"));
        session.sign_out();
        assert!(session.bearer().is_none());
        assert!(!session.store(generation, Token { value: "late.late.late".into(), expires_at: Instant::now() + Duration::from_secs(600) }),
            "a sign-in finishing after sign-out is discarded");
        let current = session.generation.load(Ordering::SeqCst);
        session.store(current, Token { value: "old.old.old".into(), expires_at: Instant::now() + Duration::from_secs(2) });
        assert!(session.bearer().is_none(), "a token about to expire is not used");
        let json = serde_json::to_string(&status_of(&session)).unwrap();
        assert!(!json.contains("old.old.old") && !json.contains("aaa.bbb.ccc"), "the token never reaches the webview");
    }

    #[test]
    fn late_image_denial_does_not_forget_a_new_session_or_refreshed_token() {
        let session = AuctionSession::default();
        let original = session.revision();
        let token = |value: &str| Token { value: value.into(), expires_at: Instant::now() + Duration::from_secs(600) };
        assert!(session.store(original, token("first")));
        assert!(session.store(original, token("refreshed")));
        session.forget_if_matches(original, "first");
        assert_eq!(session.bearer().as_deref(), Some("refreshed"));
        session.sign_out();
        let current = session.revision();
        assert!(session.store(current, token("new-account")));
        session.forget_if_matches(original, "refreshed");
        assert_eq!(session.bearer().as_deref(), Some("new-account"));
        session.forget_if_matches(current, "new-account");
        assert!(session.bearer().is_none());
    }

    #[test]
    fn pending_refresh_cannot_send_a_new_accounts_bearer() {
        use std::{future::Future, task::Poll};
        let listener=TcpListener::bind((Ipv4Addr::LOCALHOST,0)).unwrap();
        listener.set_nonblocking(true).unwrap();
        let endpoints=Endpoints { studio:"http://127.0.0.1:1".into(), auctions:format!("http://127.0.0.1:{}",listener.local_addr().unwrap().port()) };
        let session=AuctionSession::default();
        tauri::async_runtime::block_on(async {
            // Hold refresh so the request captures the old session and waits.
            let lock=session.refresh_lock.lock().await;
            let mut request=Box::pin(session_api_request(&session,&endpoints,"POST","/api/artist/auctions/lot-1/gallery/edit",Some("{}"),Some("gallery-key-00000001"),Some(0),Some("binding")));
            std::future::poll_fn(|cx| {
                assert!(matches!(request.as_mut().poll(cx),Poll::Pending));
                Poll::Ready(())
            }).await;
            session.sign_out();
            assert!(session.store(session.revision(),Token{value:"new.account.token".into(),expires_at:Instant::now()+Duration::from_secs(600)}));
            drop(lock);
            assert_eq!(request.await.unwrap_err(),"sign_in_required");
        });
        assert_eq!(listener.accept().unwrap_err().kind(),std::io::ErrorKind::WouldBlock,"no request was sent using the new account");
        assert_eq!(session.bearer().as_deref(),Some("new.account.token"));
    }

    #[test]
    fn queued_gallery_command_requires_the_session_that_started_the_choice() {
        let listener=TcpListener::bind((Ipv4Addr::LOCALHOST,0)).unwrap();
        listener.set_nonblocking(true).unwrap();
        let endpoints=Endpoints{studio:"http://127.0.0.1:1".into(),auctions:format!("http://127.0.0.1:{}",listener.local_addr().unwrap().port())};
        let session=AuctionSession::default();
        let selected_revision=session.revision();
        session.sign_out();
        assert!(session.store(session.revision(),Token{value:"new.account.token".into(),expires_at:Instant::now()+Duration::from_secs(600)}));
        for path in ["/api/artist/auctions/lot-1/gallery", "/api/artist/auctions/lot-1/gallery/edit"] {
            for expected in [Some(selected_revision),None] {
                let result=tauri::async_runtime::block_on(session_api_request(&session,&endpoints,"POST",path,Some("{}"),Some("gallery-key-00000001"),expected,Some("binding")));
                assert_eq!(result.unwrap_err(),"sign_in_required");
            }
        }
        assert_eq!(listener.accept().unwrap_err().kind(),std::io::ErrorKind::WouldBlock,"stale or unbound gallery command sent a request");
        assert_eq!(session.bearer().as_deref(),Some("new.account.token"));
    }

    #[test]
    fn pending_gallery_retry_is_bound_to_the_same_account_across_sessions() {
        let token_a=account_token(1);
        let binding_a=account_binding(&token_a).unwrap();
        let renewed_a=format!("other.{}.signature",URL_SAFE_NO_PAD.encode(br#"{"sub":"repertica:1","exp":123}"#));
        assert_eq!(account_binding(&renewed_a).as_deref(),Some(binding_a.as_str()));
        assert_ne!(account_binding(&account_token(2)).as_deref(),Some(binding_a.as_str()));
        for bad in ["aaa.bbb.ccc","aaa.e30.ccc","aaa.eyJzdWIiOiJyZXBlcnRpY2E6MDAxIn0.ccc"] { assert!(account_binding(bad).is_none()); }
        let listener=TcpListener::bind((Ipv4Addr::LOCALHOST,0)).unwrap(); listener.set_nonblocking(true).unwrap();
        let endpoints=Endpoints{studio:"http://127.0.0.1:1".into(),auctions:format!("http://127.0.0.1:{}",listener.local_addr().unwrap().port())};
        let session=AuctionSession::default();
        assert!(session.store(session.revision(),Token{value:account_token(2),expires_at:Instant::now()+Duration::from_secs(600)}));
        for path in ["/api/artist/auctions/lot-1/gallery", "/api/artist/auctions/lot-1/gallery/edit", "/api/artist/auctions/lot-1/edit", "/api/artist/auctions/lot-1/video", "/api/artist/auctions/lot-1/visibility"] {
            let result=tauri::async_runtime::block_on(session_api_request(&session,&endpoints,"POST",path,Some("{}"),Some("gallery-key-00000001"),Some(session.revision()),Some(&binding_a)));
            assert_eq!(result.unwrap_err(),"sign_in_required");
        }
        assert_eq!(listener.accept().unwrap_err().kind(),std::io::ErrorKind::WouldBlock,"another account cannot replay the pending edit");
    }

    #[test]
    fn late_api_401_does_not_clear_a_new_account() {
        use std::sync::mpsc;
        let listener=TcpListener::bind((Ipv4Addr::LOCALHOST,0)).unwrap();
        let port=listener.local_addr().unwrap().port();
        let (seen_tx,seen_rx)=mpsc::channel();
        let (release_tx,release_rx)=mpsc::channel();
        let server=thread::spawn(move || {
            let (mut stream,_)=listener.accept().unwrap();
            stream.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
            let mut request=Vec::new(); let mut buf=[0u8;1024];
            while !request.windows(4).any(|w| w==b"\r\n\r\n") {
                let n=stream.read(&mut buf).unwrap(); assert!(n>0); request.extend_from_slice(&buf[..n]);
            }
            seen_tx.send(String::from_utf8(request).unwrap()).unwrap();
            release_rx.recv_timeout(Duration::from_secs(5)).unwrap();
            stream.write_all(b"HTTP/1.1 401 Unauthorized\r\nContent-Type: application/json\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}").unwrap();
        });
        let session=Arc::new(AuctionSession::default());
        let old_token=account_token(1); let old_binding=account_binding(&old_token).unwrap();
        assert!(session.store(session.revision(),Token{value:old_token.clone(),expires_at:Instant::now()+Duration::from_secs(600)}));
        let requester=session.clone();
        let worker=thread::spawn(move || {
            let endpoints=Endpoints{studio:"http://127.0.0.1:1".into(),auctions:format!("http://127.0.0.1:{port}")};
            tauri::async_runtime::block_on(session_api_request(&requester,&endpoints,"GET","/api/artist/auctions/lot-1/gallery",None,None,Some(0),Some(&old_binding)))
        });
        let request=seen_rx.recv_timeout(Duration::from_secs(5)).unwrap();
        assert!(request.to_ascii_lowercase().contains(&format!("authorization: bearer {}",old_token.to_ascii_lowercase())));
        session.sign_out();
        assert!(session.store(session.revision(),Token{value:"new.account.token".into(),expires_at:Instant::now()+Duration::from_secs(600)}));
        release_tx.send(()).unwrap();
        assert_eq!(worker.join().unwrap().unwrap_err(),"sign_in_required");
        assert_eq!(session.bearer().as_deref(),Some("new.account.token"));
        server.join().unwrap();
    }

    fn get(port: u16, target: &str) -> String {
        let mut stream = TcpStream::connect((Ipv4Addr::LOCALHOST, port)).unwrap();
        write!(stream, "GET {target} HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n").unwrap();
        let mut answer = String::new();
        stream.read_to_string(&mut answer).unwrap();
        answer
    }

    #[test]
    fn loopback_callback_accepts_only_the_genuine_redirect() {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        let state = "s".repeat(43);
        let code = "c".repeat(40);
        let expected = (state.clone(), code.clone());
        let browser = thread::spawn(move || {
            let (state, code) = expected;
            assert!(get(port, "/favicon.ico").starts_with("HTTP/1.1 404"));
            assert!(get(port, &format!("{CALLBACK_PATH}?code={code}&state=forged-state-0123456789")).starts_with("HTTP/1.1 400"));
            assert!(get(port, &format!("{CALLBACK_PATH}?code={code}&state={state}&state={state}")).starts_with("HTTP/1.1 400"));
            assert!(get(port, &format!("{CALLBACK_PATH}?code={code}&state={state}&next=https://evil.test")).starts_with("HTTP/1.1 400"));
            let ok = get(port, &format!("{CALLBACK_PATH}?code={code}&state={state}"));
            assert!(ok.starts_with("HTTP/1.1 200") && ok.contains("Accesso completato") && !ok.contains(&code));
        });
        let received = await_callback(&listener, &state, Instant::now() + Duration::from_secs(10), &|| false).unwrap();
        browser.join().unwrap();
        assert_eq!(received, code);
    }

    #[test]
    fn loopback_callback_reports_denial_timeout_and_cancellation() {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        let state = "s".repeat(43);
        let target = format!("{CALLBACK_PATH}?error=access_denied&state={state}");
        let browser = thread::spawn(move || get(port, &target));
        assert_eq!(await_callback(&listener, &state, Instant::now() + Duration::from_secs(10), &|| false).unwrap_err(), "oauth_denied");
        browser.join().unwrap();
        assert_eq!(await_callback(&listener, &state, Instant::now() + Duration::from_millis(200), &|| false).unwrap_err(), "sign_in_timeout");
        assert_eq!(await_callback(&listener, &state, Instant::now() + Duration::from_secs(10), &|| true).unwrap_err(), "sign_in_cancelled");
    }

    /// One-request HTTP server returning `answer`; hands back the raw request it received.
    fn serve_once(answer: &'static str) -> (u16, thread::JoinHandle<String>) {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        let handle = thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            stream.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
            let mut request = Vec::new();
            let mut chunk = [0u8; 4096];
            loop {
                let read = stream.read(&mut chunk).unwrap();
                request.extend_from_slice(&chunk[..read]);
                let text = String::from_utf8_lossy(&request).to_string();
                if let Some(head_end) = text.find("\r\n\r\n") {
                    let length = text.lines().find_map(|l| l.to_ascii_lowercase().strip_prefix("content-length: ").map(|v| v.trim().parse::<usize>().unwrap())).unwrap_or(0);
                    if request.len() >= head_end + 4 + length { break; }
                }
                if read == 0 { break; }
            }
            stream.write_all(answer.as_bytes()).unwrap();
            String::from_utf8(request).unwrap()
        });
        (port, handle)
    }

    #[test]
    fn code_exchange_posts_the_pkce_grant_without_origin() {
        let (port, server) = serve_once("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 87\r\nConnection: close\r\n\r\n{\"access_token\":\"aaa.bbb.ccc\",\"token_type\":\"Bearer\",\"expires_in\":900,\"scope\":\"profile\"}");
        let endpoints = Endpoints { studio: format!("http://127.0.0.1:{port}"), auctions: "http://127.0.0.1:2".into() };
        let token = tauri::async_runtime::block_on(async {
            let client = http_client(&endpoints).unwrap();
            exchange_code(&client, &endpoints, &"c".repeat(40), &redirect_uri(49152), &"v".repeat(43),"test-proof").await
        }).unwrap();
        assert_eq!(token.0.value, "aaa.bbb.ccc");
        let request = server.join().unwrap();
        assert!(request.starts_with("POST /api/identity/token HTTP/1.1"));
        assert!(!request.to_ascii_lowercase().contains("\r\norigin:"), "native exchange never sends Origin");
        let body: serde_json::Value = serde_json::from_str(request.split("\r\n\r\n").nth(1).unwrap()).unwrap();
        assert_eq!(body["client_id"], "repertica-desktop-auctions");
        assert_eq!(body["code_verifier"], "v".repeat(43));
        assert_eq!(body["redirect_uri"], "http://127.0.0.1:49152/repertica/oauth/callback");
    }

    #[test]
    fn device_refresh_sends_a_fresh_proof_only_to_the_fixed_identity_endpoint() {
        let (port,server)=serve_once("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 87\r\nConnection: close\r\n\r\n{\"access_token\":\"aaa.bbb.ccc\",\"token_type\":\"Bearer\",\"expires_in\":900,\"scope\":\"profile\"}");
        let endpoints=Endpoints{studio:format!("http://127.0.0.1:{port}"),auctions:"http://127.0.0.1:2".into()};
        let credential=crate::auction_device_session::Credential{key:crate::auction_device_session::DeviceKey::generate().unwrap(),refresh_token:"ref.resh.jwt".into()};
        let token=tauri::async_runtime::block_on(device_grant(&http_client(&endpoints).unwrap(),&endpoints,&credential,false)).unwrap().unwrap();
        assert_eq!(token.value,"aaa.bbb.ccc");
        let request=server.join().unwrap();let lower=request.to_ascii_lowercase();
        assert!(request.starts_with("POST /api/identity/token HTTP/1.1"));
        assert!(lower.contains("\r\ndpop: "));assert!(!lower.contains("\r\norigin:"));
        let body:serde_json::Value=serde_json::from_str(request.split("\r\n\r\n").nth(1).unwrap()).unwrap();
        assert_eq!(body["grant_type"],"refresh_token");assert_eq!(body["client_id"],CLIENT_ID);
        assert_eq!(body["refresh_token"],"ref.resh.jwt");
    }

    #[test]
    fn api_requests_carry_the_token_only_to_the_fixed_origin() {
        let (port, server) = serve_once("HTTP/1.1 201 Created\r\nContent-Type: application/json\r\nContent-Length: 23\r\nConnection: close\r\n\r\n{\"outcome\":\"cancelled\"}");
        let endpoints = Endpoints { studio: "http://127.0.0.1:1".into(), auctions: format!("http://127.0.0.1:{port}") };
        let path = "/api/artist/auctions/lot-1/bids/bid-1/cancellation";
        let response = tauri::async_runtime::block_on(async {
            let client = http_client(&endpoints).unwrap();
            assert_eq!(send_api(&client, &endpoints, "aaa.bbb.ccc", "POST", path, Some("[]"), Some("cancel-key-0000000001")).await.unwrap_err(),
                "request_not_allowed", "a non-object body is refused before sending");
            assert_eq!(send_api(&client, &endpoints, "aaa.bbb.ccc", "POST", path, Some("{}"), Some("short")).await.unwrap_err(), "request_not_allowed");
            assert_eq!(send_api(&client, &endpoints, "aaa.bbb.ccc", "GET", "https://evil.test/api/artist/tenants", None, None).await.unwrap_err(), "request_not_allowed");
            send_api(&client, &endpoints, "aaa.bbb.ccc", "POST", path, Some(r#"{"reason":"Offerente fittizio"}"#), Some("cancel-key-0000000001")).await
        }).unwrap();
        assert_eq!(response.status, 201);
        assert_eq!(response.body["outcome"], "cancelled");
        let request = server.join().unwrap();
        assert!(request.starts_with(&format!("POST {path} HTTP/1.1")));
        assert!(request.contains("authorization: Bearer aaa.bbb.ccc") || request.contains("Authorization: Bearer aaa.bbb.ccc"));
        assert!(request.to_ascii_lowercase().contains("idempotency-key: cancel-key-0000000001"));
        assert!(request.ends_with(r#"{"reason":"Offerente fittizio"}"#));
    }

    #[test]
    fn with_several_artists_the_page_is_asked_which_account_to_use() {
        let pkce = Pkce { verifier: "v".repeat(43), challenge: "c".repeat(43), state: "s".repeat(43) };
        let url = login_url(&Endpoints::production(), &redirect_uri(49152), &pkce, true).unwrap();
        assert!(url.ends_with("&prompt=select_account"), "{url}");
    }

    #[test]
    fn an_account_refused_for_this_artist_leaves_no_session() {
        let token = format!("aaa.{}.ccc", URL_SAFE_NO_PAD.encode(br#"{"sub":"repertica:7"}"#));
        let body = format!(r#"{{"access_token":"{token}","token_type":"Bearer","expires_in":900,"scope":"profile"}}"#);
        let answer = format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
        let (port, studio) = serve_once(Box::leak(answer.into_boxed_str()));
        let endpoints = Endpoints { studio: format!("http://127.0.0.1:{port}"), auctions: "http://127.0.0.1:1".into() };
        let browser = |login: &str| -> Result<(), String> {
            let url = tauri::Url::parse(login).map_err(|e| e.to_string())?;
            let query: std::collections::HashMap<String, String> = url.query_pairs().map(|(k, v)| (k.into(), v.into())).collect();
            assert_eq!(query["prompt"], "select_account");
            let redirect = tauri::Url::parse(&query["redirect_uri"]).unwrap();
            let target = format!("{}?code={}&state={}", redirect.path(), "c".repeat(40), query["state"]);
            let port = redirect.port().unwrap();
            thread::spawn(move || get(port, &target));
            Ok(())
        };
        let asked = Mutex::new(Vec::new());
        let claim = |online: i64| {
            asked.lock().unwrap().push(online);
            Err("online_account_taken:Ada".to_string())
        };
        let session = AuctionSession::default();
        let refused = tauri::async_runtime::block_on(sign_in_flow(&session, &endpoints, &browser, Duration::from_secs(10), Some(&claim)));
        studio.join().unwrap();
        assert_eq!(refused, Err("online_account_taken:Ada".into()));
        assert_eq!(*asked.lock().unwrap(), [7]);
        assert_eq!(session.bearer(), None);
    }

    #[test]
    fn full_sign_in_with_a_simulated_browser_then_an_artist_call() {
        let token_json = "{\"access_token\":\"aaa.bbb.ccc\",\"token_type\":\"Bearer\",\"expires_in\":900,\"scope\":\"profile\"}";
        assert_eq!(token_json.len(), 87);
        let (studio_port, studio) = serve_once("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 87\r\nConnection: close\r\n\r\n{\"access_token\":\"aaa.bbb.ccc\",\"token_type\":\"Bearer\",\"expires_in\":900,\"scope\":\"profile\"}");
        let (auctions_port, auctions) = serve_once("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 14\r\nConnection: close\r\n\r\n{\"tenants\":[]}");
        let endpoints = Endpoints { studio: format!("http://127.0.0.1:{studio_port}"), auctions: format!("http://127.0.0.1:{auctions_port}") };
        let seen = Arc::new(Mutex::new(None::<(String, String)>));
        let record = seen.clone();
        // The "browser": after a successful login the provider redirects to the loopback URI with code and state.
        let browser = move |login: &str| -> Result<(), String> {
            let url = tauri::Url::parse(login).map_err(|e| e.to_string())?;
            let query: std::collections::HashMap<String, String> = url.query_pairs().map(|(k, v)| (k.into(), v.into())).collect();
            assert_eq!(url.path(), "/login");
            assert_eq!(query["client_id"], CLIENT_ID);
            assert_eq!(query["code_challenge_method"], "S256");
            *record.lock().unwrap() = Some((query["code_challenge"].clone(), query["redirect_uri"].clone()));
            let redirect = tauri::Url::parse(&query["redirect_uri"]).unwrap();
            let target = format!("{}?code={}&state={}", redirect.path(), "c".repeat(40), query["state"]);
            let port = redirect.port().unwrap();
            thread::spawn(move || get(port, &target));
            Ok(())
        };
        let session = AuctionSession::default();
        tauri::async_runtime::block_on(sign_in_flow(&session, &endpoints, &browser, Duration::from_secs(10), None)).unwrap();
        assert_eq!(session.bearer().as_deref(), Some("aaa.bbb.ccc"));
        assert_eq!(status_of(&session).signed_in, ONLINE_ENABLED, "the connection is usable only when the services are enabled");

        let exchange = studio.join().unwrap();
        let body: serde_json::Value = serde_json::from_str(exchange.split("\r\n\r\n").nth(1).unwrap()).unwrap();
        let (challenge, redirect) = seen.lock().unwrap().clone().unwrap();
        assert_eq!(challenge_for(body["code_verifier"].as_str().unwrap()), challenge, "the verifier matches the S256 challenge");
        assert_eq!(body["redirect_uri"], redirect);
        assert_eq!(body["code"], "c".repeat(40));

        let bearer = session.bearer().unwrap();
        let response = tauri::async_runtime::block_on(async {
            send_api(&http_client(&endpoints).unwrap(), &endpoints, &bearer, "GET", "/api/artist/tenants", None, None).await
        }).unwrap();
        assert_eq!(response.status, 200);
        assert!(auctions.join().unwrap().to_ascii_lowercase().contains("authorization: bearer aaa.bbb.ccc"));
        // A second concurrent sign-in is refused while one is running; after it ends the flag is released.
        assert!(!session.signing_in.load(Ordering::SeqCst));
    }

    /// Cross-process check against the REAL Auctions server running its synthetic preview (docs/AUCTIONS_DESKTOP_HANDOFF.md):
    /// * with the synthetic Studio provider: REPERTICA_E2E_STUDIO + REPERTICA_E2E_AUCTIONS;
    /// * with the REAL Studio provider in its isolated test runtime: also REPERTICA_E2E_BROWSER, a helper that does what
    ///   the provider's /login page does after sign-in (authorize, then follow the loopback redirect).
    /// Run with `cargo test -- --ignored live_`.
    #[test]
    #[ignore = "needs the local synthetic Auctions and Studio services"]
    fn live_synthetic_services_sign_in_list_and_cancel() {
        let studio = std::env::var("REPERTICA_E2E_STUDIO").expect("REPERTICA_E2E_STUDIO");
        let auctions = std::env::var("REPERTICA_E2E_AUCTIONS").expect("REPERTICA_E2E_AUCTIONS");
        assert!(loopback_origin(&studio) && loopback_origin(&auctions));
        let endpoints = Endpoints { studio, auctions };
        let helper = std::env::var("REPERTICA_E2E_BROWSER").ok();
        // The "browser": open the provider login page and follow its redirect to the loopback listener.
        let browser = move |login: &str| -> Result<(), String> {
            if let Some(helper) = helper.as_deref() {
                assert!(loopback_origin(helper));
                let port: u16 = helper.rsplit(':').next().unwrap().parse().unwrap();
                let mut simulate = tauri::Url::parse("http://127.0.0.1/simulate").unwrap();
                simulate.query_pairs_mut().append_pair("login", login);
                let target = format!("{}?{}", simulate.path(), simulate.query().unwrap());
                thread::spawn(move || {
                    let answer = get(port, &target);
                    assert!(answer.starts_with("HTTP/1.1 200"), "browser helper: {answer}");
                });
                return Ok(());
            }
            let url = tauri::Url::parse(login).map_err(|e| e.to_string())?;
            let target = format!("{}?{}", url.path(), url.query().unwrap_or(""));
            let port = url.port().unwrap();
            thread::spawn(move || {
                let answer = get(port, &target);
                let location = answer.lines().find_map(|l| l.strip_prefix("Location: ").or_else(|| l.strip_prefix("location: ")))
                    .expect("provider redirect").trim().to_string();
                let redirect = tauri::Url::parse(&location).unwrap();
                get(redirect.port().unwrap(), &format!("{}?{}", redirect.path(), redirect.query().unwrap()))
            });
            Ok(())
        };
        let session = AuctionSession::default();
        tauri::async_runtime::block_on(sign_in_flow(&session, &endpoints, &browser, Duration::from_secs(20), None)).unwrap();
        let bearer = session.bearer().expect("signed in");
        tauri::async_runtime::block_on(async {
            let client = http_client(&endpoints).unwrap();
            let call = |method: &'static str, path: String, body: Option<String>, key: Option<String>| {
                let (client, endpoints, bearer) = (client.clone(), endpoints.clone(), bearer.clone());
                async move { send_api(&client, &endpoints, &bearer, method, &path, body.as_deref(), key.as_deref()).await.unwrap() }
            };
            let tenants = call("GET", "/api/artist/tenants".into(), None, None).await;
            assert_eq!(tenants.status, 200);
            let tenant = tenants.body["tenants"][0]["id"].as_str().unwrap().to_string();
            let listed = call("GET", format!("/api/artist/auctions?tenantId={tenant}&page=1"), None, None).await;
            assert_eq!(listed.status, 200);
            let auction = listed.body["items"][0]["auctionId"].as_str().unwrap().to_string();
            // Real synthetic server + native session binding: stage and append a generated photo,
            // then read it back. The preview runs only on loopback with an in-memory database.
            let binding=account_binding(&bearer).expect("synthetic account subject");
            let revision=session.revision();
            let gallery_path=format!("/api/artist/auctions/{auction}/gallery");
            let before=session_api_request(&session,&endpoints,"GET",&gallery_path,None,None,Some(revision),Some(&binding)).await.unwrap();
            assert_eq!(before.status,200);
            let version=before.body["version"].as_u64().unwrap();
            let picture=image::RgbImage::from_pixel(100,100,image::Rgb([17u8,89,145]));
            let mut jpeg=Vec::new();
            image::codecs::jpeg::JpegEncoder::new(&mut jpeg).encode_image(&picture).unwrap();
            let uploaded=send_image(&client,&endpoints,&bearer,jpeg).await.unwrap();
            assert_eq!(uploaded.status,201);
            let photo=uploaded.body["imageId"].as_str().unwrap();
            let payload=serde_json::json!({"expectedVersion":version,"gallery":[photo]}).to_string();
            let appended=session_api_request(&session,&endpoints,"POST",&gallery_path,Some(&payload),Some("synthetic-gallery-test-00001"),Some(revision),Some(&binding)).await.unwrap();
            assert_eq!(appended.status,201);
            let after_gallery=session_api_request(&session,&endpoints,"GET",&gallery_path,None,None,Some(revision),Some(&binding)).await.unwrap();
            assert!(after_gallery.body["images"].as_array().unwrap().iter().any(|entry|entry["imageId"]==photo));
            let bids = call("GET", format!("/api/artist/auctions/{auction}/bids"), None, None).await;
            let target = bids.body["items"].as_array().unwrap().iter()
                .find(|b| b["state"] == "valid" && b["isLeading"] == false).expect("a valid bid")["bidId"].as_str().unwrap().to_string();
            assert!(bids.body["items"][0]["bidderEmail"].as_str().unwrap().ends_with("@example.test"));
            let key = format!("cancel-e2e-{}", URL_SAFE_NO_PAD.encode(Sha256::digest(target.as_bytes()))[..20].to_string());
            let path = format!("/api/artist/auctions/{auction}/bids/{target}/cancellation");
            let first = call("POST", path.clone(), Some(r#"{"reason":"obvious_test_or_troll","note":"Prova end-to-end dal Desktop"}"#.into()), Some(key.clone())).await;
            assert!(first.status == 201 || first.status == 200, "status {}", first.status);
            let replay = call("POST", path, Some(r#"{"reason":"obvious_test_or_troll","note":"Prova end-to-end dal Desktop"}"#.into()), Some(key)).await;
            assert_eq!(replay.status, 200, "idempotent replay");
            let after = call("GET", format!("/api/artist/auctions/{auction}/bids"), None, None).await;
            let cancelled = after.body["items"].as_array().unwrap().iter().find(|b| b["bidId"] == target.as_str()).unwrap();
            assert_eq!(cancelled["state"], "cancelled");
            let forged = send_api(&client, &endpoints, "aaa.bbb.ccc", "GET", "/api/artist/tenants", None, None).await.unwrap();
            assert_eq!(forged.status, 401, "the server refuses a token it did not issue");
        });
    }

    #[test]
    fn a_lost_connection_is_an_error_not_an_answer() {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        let closer = thread::spawn(move || { let (stream, _) = listener.accept().unwrap(); drop(stream); });
        let endpoints = Endpoints { studio: "http://127.0.0.1:1".into(), auctions: format!("http://127.0.0.1:{port}") };
        let result = tauri::async_runtime::block_on(async {
            let client = http_client(&endpoints).unwrap();
            send_api(&client, &endpoints, "aaa.bbb.ccc", "GET", "/api/artist/tenants", None, None).await
        });
        closer.join().unwrap();
        assert_eq!(result.unwrap_err(), "network_unavailable");
    }
    #[test]
    fn artwork_image_is_reencoded_locally_without_metadata() {
        let dir = tempfile::tempdir().unwrap();
        let db = crate::db::open(dir.path().join("archive")).unwrap();
        let picture = image::RgbImage::from_pixel(3000, 1500, image::Rgb([120, 80, 40]));
        let mut jpeg = Vec::new();
        image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpeg, 90).encode_image(&picture).unwrap();
        // An EXIF segment right after SOI, as cameras and phones write it (here with a fake GPS marker).
        let exif: &[u8] = b"Exif\0\0GPS-SECRET-COORDINATES";
        let mut original = vec![0xFF, 0xD8, 0xFF, 0xE1];
        original.extend_from_slice(&((exif.len() + 2) as u16).to_be_bytes());
        original.extend_from_slice(exif);
        original.extend_from_slice(&jpeg[2..]);
        std::fs::write(dir.path().join("archive").join("media").join("opera.jpg"), &original).unwrap();
        db.conn.lock().unwrap().execute("INSERT INTO artworks(id,code,title,image_path,created_at,updated_at)
            VALUES('art-1','A-1','Opera','media/opera.jpg','t','t')", []).unwrap();
        let sent = artwork_image_for_upload(&db, "art-1", None).unwrap();
        let decoded = image::load_from_memory(&sent).unwrap();
        assert_eq!((decoded.width(), decoded.height()), (2400, 1200), "longest side 2400 px");
        assert!(!sent.windows(10).any(|w| w == b"GPS-SECRET"), "no metadata leaves the computer");
        assert_eq!(std::fs::read(dir.path().join("archive").join("media").join("opera.jpg")).unwrap(), original, "the original is untouched");
        assert_eq!(artwork_image_for_upload(&db, "missing", None).unwrap_err(), "artwork_not_found");
        assert_eq!(artwork_image_for_upload(&db, "../art-1", None).unwrap_err(), "artwork_not_found");
        db.conn.lock().unwrap().execute("INSERT INTO artworks(id,code,title,created_at,updated_at)
            VALUES('art-2','A-2','Senza foto','t','t')", []).unwrap();
        assert_eq!(artwork_image_for_upload(&db, "art-2", None).unwrap_err(), "artwork_image_missing");
        db.conn.lock().unwrap().execute("INSERT INTO artwork_images(id,artwork_id,image_path,created_at) VALUES('photo-1','art-1','media/opera.jpg','t')", []).unwrap();
        let digest = format!("{:x}", Sha256::digest(&original));
        assert_eq!(artwork_image_for_upload(&db, "art-1", Some(&digest)).unwrap(), sent);
        assert_eq!(artwork_image_for_upload(&db, "art-1", Some(&"0".repeat(64))).unwrap_err(), "review_changed");
        let gallery = gallery_image_for_upload(&db, "art-1", "photo-1", &digest).unwrap();
        assert!(!gallery.windows(10).any(|w| w == b"GPS-SECRET"));
        assert_eq!(gallery_image_for_upload(&db, "art-1", "photo-1", &"0".repeat(64)).unwrap_err(), "review_changed");
        assert_eq!(gallery_image_for_upload(&db, "art-2", "photo-1", &digest).unwrap_err(), "artwork_image_missing");
        assert_eq!(gallery_image_for_upload(&db, "art-1", "../photo-1", &digest).unwrap_err(), "artwork_image_missing");
        // Legacy local keys may contain ':'; they never become paths or URL components.
        db.conn.lock().unwrap().execute("INSERT INTO artworks(id,code,title,image_path,created_at,updated_at) VALUES('legacy:17','A-17','Opera','media/opera.jpg','t','t')", []).unwrap();
        std::fs::write(dir.path().join("archive").join("media").join("legacy.jpg"), &original).unwrap();
        db.conn.lock().unwrap().execute("INSERT INTO artwork_images(id,artwork_id,image_path,created_at) VALUES('photo-legacy','legacy:17','media/legacy.jpg','t')", []).unwrap();
        assert!(artwork_image_for_upload(&db, "legacy:17", None).is_ok());
        assert!(gallery_image_for_upload(&db, "legacy:17", "photo-legacy", &digest).is_ok());
        assert_eq!(gallery_image_for_upload(&db, "legacy:18", "photo-legacy", &digest).unwrap_err(), "artwork_image_missing");
        std::fs::write(dir.path().join("archive").join("media").join("legacy-detail.jpg"), &original).unwrap();
        db.conn.lock().unwrap().execute("INSERT INTO artwork_images(id,artwork_id,image_path,created_at) VALUES('foto:particolare-é','legacy:17','media/legacy-detail.jpg','t')", []).unwrap();
        let legacy_gallery = gallery_image_for_upload(&db, "legacy:17", "foto:particolare-é", &digest).unwrap();
        assert!(!legacy_gallery.windows(10).any(|w| w == b"GPS-SECRET"));
        assert_eq!(gallery_image_for_upload(&db, "art-1", "foto:particolare-é", &digest).unwrap_err(), "artwork_image_missing");
        assert_eq!(gallery_image_for_upload(&db, "legacy:17", "foto:particolare-é", &"0".repeat(64)).unwrap_err(), "review_changed");
        assert_eq!(gallery_image_for_upload(&db, "legacy:17", "foto:\0id", &digest).unwrap_err(), "artwork_image_missing");
        assert_eq!(artwork_image_for_upload(&db, "legacy:\0id", None).unwrap_err(), "artwork_not_found");
    }

    #[test]
    fn image_upload_posts_the_jpeg_bytes_with_the_bearer_and_a_longer_timeout() {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            stream.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
            let mut request = Vec::new();
            let mut chunk = [0u8; 4096];
            loop {
                let read = stream.read(&mut chunk).unwrap();
                request.extend_from_slice(&chunk[..read]);
                if let Some(end) = request.windows(4).position(|w| w == b"\r\n\r\n") {
                    let head = String::from_utf8_lossy(&request[..end]).to_ascii_lowercase();
                    let length = head.lines().find_map(|l| l.strip_prefix("content-length: ").map(|v| v.trim().parse::<usize>().unwrap())).unwrap_or(0);
                    if request.len() >= end + 4 + length { break; }
                }
                if read == 0 { break; }
            }
            thread::sleep(Duration::from_millis(75));
            let body = format!("{{\"imageId\":\"{}\",\"width\":4,\"height\":3}}", "a".repeat(64));
            stream.write_all(format!("HTTP/1.1 201 Created\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).as_bytes()).unwrap();
            request
        });
        let endpoints = Endpoints { studio: format!("http://127.0.0.1:{port}"), auctions: format!("http://127.0.0.1:{port}") };
        crypto_provider();
        let client = reqwest::Client::builder().timeout(Duration::from_millis(25)).build().unwrap();
        let jpeg = vec![0xFF, 0xD8, 0xFF, 0x00, 0x01, 0x02, 0xFF, 0xD9];
        let response = tauri::async_runtime::block_on(send_image(&client, &endpoints, "aaa.bbb.ccc", jpeg.clone())).unwrap();
        assert_eq!(response.status, 201);
        assert_eq!(response.body["imageId"], "a".repeat(64));
        let request = server.join().unwrap();
        let end = request.windows(4).position(|w| w == b"\r\n\r\n").unwrap();
        let head = String::from_utf8_lossy(&request[..end]).to_ascii_lowercase();
        assert!(head.starts_with("post /api/artist/images http/1.1"));
        assert!(head.contains("content-type: image/jpeg"));
        assert!(head.contains("authorization: bearer aaa.bbb.ccc"));
        assert_eq!(&request[end + 4..], &jpeg[..]);
        assert_eq!(tauri::async_runtime::block_on(send_image(&client, &endpoints, "aaa.bbb.ccc", Vec::new())).unwrap_err(), "artwork_image_too_large");
    }
}
