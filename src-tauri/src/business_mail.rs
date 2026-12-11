//! Personal/business correspondence for Repertica Studio.
//! Ports concepts from Gestionale-Opere/backend/modules/business-mail:
//! independent accounts, guarded IMAP UIDVALIDITY, read-only mailbox access,
//! local optimistic drafts, explicit SMTP submission and a native secret vault.
//!
//! Incoming message bodies are not cached by Studio. An optional MCP send proposal
//! lives in the local approval queue only until it is rejected or claimed for sending.
//! Passwords go to the OS credential store, never to SQLite, JSON results or logs.
use crate::db::Database;
use chrono::Utc;
use imap::{types::{Fetch, StatusAttribute, ZeroCopy}, Session};
use keyring::Entry;
use lettre::{
    message::{header::{ContentTransferEncoding, ContentType}, Attachment, Body, Mailbox, MultiPart, SinglePart},
    transport::smtp::{
        authentication::{Credentials, DEFAULT_MECHANISMS},
        client::{SmtpConnection, TlsParameters},
        extension::ClientId,
        Error as SmtpError,
    },
    Message,
};
use mailparse::MailHeaderMap;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Serialize, Deserialize};
use std::{
    collections::{HashMap, HashSet},
    fs,
    io::{Read, Write},
    net::{TcpStream, ToSocketAddrs},
    path::Path,
    sync::{Arc, Mutex, OnceLock},
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter, Manager, State};
use uuid::Uuid;

mod content;
mod search;
use content::MessageContent;

const KEYRING_SERVICE: &str = "repertica-studio-mail";
const HEADER_FETCH: &str = "(UID FLAGS RFC822.SIZE BODY.PEEK[HEADER.FIELDS (FROM SUBJECT DATE)])";
const DETAIL_HEADERS: &str = "BODY.PEEK[HEADER.FIELDS (FROM TO SUBJECT DATE REPLY-TO MESSAGE-ID REFERENCES IN-REPLY-TO)]";
const MESSAGE_STRUCTURE: &str = "(UID FLAGS RFC822.SIZE BODY.PEEK[HEADER.FIELDS (FROM TO SUBJECT DATE REPLY-TO MESSAGE-ID REFERENCES IN-REPLY-TO)] BODYSTRUCTURE)";
const MAIL_PAGE_SIZE: u32 = 40;
const MAX_DRAFT_BODY: usize = 320_000;
const MAX_ATTACHMENTS: usize = 5;
const MAX_ATTACHMENT_BYTES: usize = 5 * 1024 * 1024;
const MAX_TOTAL_ATTACHMENT_BYTES: usize = 15 * 1024 * 1024;
fn db_error(e: impl std::fmt::Display) -> String { crate::util::friendly(e) }
fn remote_error() -> String { "mail_imap_connection".into() }
fn credentials_error() -> String { "mail_credentials".into() }
fn valid_host(host:&str)->bool {
    let h=host.trim();
    h.len()>=4 && h.len()<=253 && h.contains('.') && !h.ends_with('.')
        && h.split('.').all(|part| !part.is_empty() && part.len()<=63
            && !part.starts_with('-') && !part.ends_with('-')
            && part.bytes().all(|b| b.is_ascii_alphanumeric() || b==b'-'))
        && !h.eq_ignore_ascii_case("localhost")
        && h.parse::<std::net::IpAddr>().is_err()
}
fn valid_email(email:&str)->bool {
    email.len()<=254 && email.len()>4 && !email.chars().any(|c| c.is_whitespace() || c.is_control())
        && email.split_once('@').is_some_and(|(local,domain)|
            !local.is_empty() && !local.starts_with('.') && !local.ends_with('.')
                && valid_host(domain) && local.len()<=64)
}
fn header_text(text:&str,max:usize)->bool{
    text.chars().count()<=max && !text.chars().any(char::is_control)
}
fn safe_text(text:&str, max:usize)->bool {
    text.chars().count()<=max && !text.chars().any(|c| c=='\0' || (c.is_control() && c!='\n' && c!='\t' && c!='\r'))
}
fn valid_folder(value:&str)->bool {
    !value.trim().is_empty() && value.len()<=240 &&
    !value.chars().any(|c| c.is_control() || ['"', '\\', '{', '}'].contains(&c))
}
fn clean_preview(input:&str,max:usize)->String {
    input.chars().filter(|c|!c.is_control() || *c=='\t').take(max).collect::<String>()
}
#[derive(Clone,Debug,Serialize,Deserialize)]
pub struct MailAccount {
    pub id:String, pub email:String, pub display_name:String,
    pub imap_host:String, pub imap_port:u16, pub imap_username:String,
    pub smtp_host:String, pub smtp_port:u16, pub smtp_username:String,
    pub sent_folder:String, pub signature:String,
    pub created_at:String, pub updated_at:String,
}
#[derive(Debug,Deserialize)]
pub struct MailAccountInput {
    pub id:Option<String>, pub email:String, pub display_name:String,
    pub imap_host:String, pub imap_port:u16, pub imap_username:String,
    pub smtp_host:String, pub smtp_port:u16, pub smtp_username:String,
    pub sent_folder:String, pub signature:String,
    pub imap_password:Option<String>, pub smtp_password:Option<String>,
}
impl MailAccountInput {
    fn validate(&self)->Result<(),String>{
        if !valid_email(&self.email) || !valid_host(&self.imap_host) || !valid_host(&self.smtp_host) {
            return Err("Indirizzo email o server non valido".into());
        }
        if self.imap_port!=993 || ![465,587].contains(&self.smtp_port) {
            return Err("Sono supportati solo IMAP TLS (993), SMTP TLS (465) e SMTP STARTTLS (587)".into());
        }
        if !header_text(&self.display_name,120) || !safe_text(&self.signature,3000)
            || !header_text(&self.imap_username,254) || !header_text(&self.smtp_username,254)
            || self.imap_username.trim().is_empty() || self.smtp_username.trim().is_empty()
            || (!self.sent_folder.is_empty() && !valid_folder(&self.sent_folder))
            || self.imap_password.as_ref().is_some_and(|s|s.len()>2048 || s.contains('\0'))
            || self.smtp_password.as_ref().is_some_and(|s|s.len()>2048 || s.contains('\0')) {
            return Err("Impostazioni email non valide".into());
        }
        Ok(())
    }
}
pub(crate) fn account_by_id(db:&Database,id:&str)->Result<MailAccount,String>{
    let conn=db.conn.lock().map_err(db_error)?;
    account_from_conn(&conn,id)
}
pub(crate) fn account_from_conn(conn:&Connection,id:&str)->Result<MailAccount,String>{
    let json=conn.query_row("SELECT config_json FROM mail_accounts WHERE id=?1",[id],
        |r|r.get::<_,String>(0)).optional().map_err(db_error)?
        .ok_or_else(|| "Account email non trovato".to_string())?;
    serde_json::from_str(&json).map_err(db_error)
}
fn key(id:&str,protocol:&str)->Result<Entry,String>{
    Entry::new(KEYRING_SERVICE,&format!("{id}:{protocol}")).map_err(|_|credentials_error())
}
fn read_key(id:&str,protocol:&str)->Result<String,String>{
    key(id,protocol)?.get_password().map_err(|_|credentials_error())
}
fn set_key(id:&str,protocol:&str,secret:&str)->Result<(),String>{
    key(id,protocol)?.set_password(secret).map_err(|_|credentials_error())
}
fn remove_key(id:&str,protocol:&str)->Result<(),String>{
    let k=key(id,protocol)?;
    match k.delete_credential(){
        Ok(())|Err(keyring::Error::NoEntry)=>Ok(()),
        Err(_)=>Err(credentials_error())
    }
}
#[tauri::command]
pub fn mail_list_accounts(db:State<'_,Database>)->Result<Vec<MailAccount>,String>{
    accounts(&db)
}
/// Repertica Studio connects a single mailbox: a second one can only be added after removing the first.
pub(crate) fn one_mailbox_only(existing:usize,is_new:bool)->Result<(),String>{
    if is_new && existing>=1 {
        Err("È possibile collegare una sola casella di posta: rimuovi quella attuale per usarne un'altra".into())
    } else { Ok(()) }
}
pub(crate) fn accounts(db:&Database)->Result<Vec<MailAccount>,String>{
    let conn=db.conn.lock().map_err(db_error)?;
    accounts_from_conn(&conn)
}
pub(crate) fn accounts_from_conn(conn:&Connection)->Result<Vec<MailAccount>,String>{
    let mut stmt=conn.prepare("SELECT config_json FROM mail_accounts ORDER BY email COLLATE NOCASE").map_err(db_error)?;
    let result=stmt.query_map([],|r|r.get::<_,String>(0)).map_err(db_error)?
        .map(|v|serde_json::from_str(&v.map_err(db_error)?).map_err(db_error)).collect();
    result
}
#[tauri::command]
pub fn mail_save_account(db:State<'_,Database>,input:MailAccountInput)->Result<MailAccount,String>{
    input.validate()?;
    one_mailbox_only(accounts(&db)?.len(),input.id.is_none())?;
    let id=input.id.clone().unwrap_or_else(||Uuid::new_v4().to_string());
    if Uuid::parse_str(&id).is_err(){return Err("ID account non valido".into());}
    let existing=account_by_id(&db,&id).ok();
    if input.id.is_some() && existing.is_none(){return Err("Account non trovato".into());}
    if existing.is_none() && input.imap_password.as_ref().is_none_or(String::is_empty){
        return Err("Inserisci la password IMAP o la password per le app del provider".into());
    }
    let now=Utc::now().to_rfc3339();
    let account=MailAccount {
        id:id.clone(),email:input.email.trim().into(),display_name:input.display_name.trim().into(),
        imap_host:input.imap_host.trim().to_ascii_lowercase(),imap_port:input.imap_port,
        imap_username:input.imap_username.trim().into(),
        smtp_host:input.smtp_host.trim().to_ascii_lowercase(),smtp_port:input.smtp_port,
        smtp_username:input.smtp_username.trim().into(),
        sent_folder:input.sent_folder.trim().into(),signature:input.signature,
        created_at:existing.as_ref().map(|v|v.created_at.clone()).unwrap_or_else(||now.clone()),
        updated_at:now
    };
    if let Some(password)=input.imap_password.as_deref().filter(|s|!s.is_empty()) {
        set_key(&id,"imap",password)?;
    }
    if let Some(password)=input.smtp_password.as_deref().filter(|s|!s.is_empty()){
        set_key(&id,"smtp",password)?;
    }
    let json=serde_json::to_string(&account).map_err(db_error)?;
    let conn=db.conn.lock().map_err(db_error)?;
    conn.execute("INSERT INTO mail_accounts(id,email,config_json,created_at,updated_at) VALUES(?1,?2,?3,?4,?5)
       ON CONFLICT(id) DO UPDATE SET email=excluded.email, config_json=excluded.config_json,
       updated_at=excluded.updated_at",
       params![account.id,account.email,json,account.created_at,account.updated_at]).map_err(db_error)?;
    // New password or server settings: the kept connection must not be reused.
    forget_session(&id);
    Ok(account)
}
#[tauri::command]
pub fn mail_remove_account(db:State<'_,Database>,account_id:String)->Result<(),String>{
    account_by_id(&db,&account_id)?;
    // Removing credentials first avoids leaving a usable orphaned secret after removal.
    remove_key(&account_id,"imap")?;
    remove_key(&account_id,"smtp")?;
    forget_session(&account_id);
    let conn=db.conn.lock().map_err(db_error)?;
    conn.execute("DELETE FROM mail_accounts WHERE id=?1",[account_id]).map_err(db_error)?;
    Ok(())
}
type TlsSession = Session<native_tls::TlsStream<TcpStream>>;
const IDLE_LIMIT: Duration = Duration::from_secs(4 * 60);
const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
const IO_TIMEOUT: Duration = Duration::from_secs(12);
const FOLDER_CACHE_AGE: Duration = Duration::from_secs(5 * 60);

struct KeptSession {
    session: TlsSession,
    used: Instant,
    account_version: String,
    folders: Option<(Instant, Vec<MailFolder>)>,
    supports_inbox_status: bool,
}

#[derive(Clone, Copy, PartialEq, Eq, Hash)]
enum ImapUse {
    Interactive,
    Background,
    Attachment,
    Search,
    Mcp,
}

type SessionSlot = Arc<Mutex<Option<KeptSession>>>;
type SessionMap = HashMap<(String, ImapUse), SessionSlot>;

fn kept_sessions() -> &'static Mutex<SessionMap> {
    static SESSIONS: OnceLock<Mutex<SessionMap>> = OnceLock::new();
    SESSIONS.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Forget the connection of a mailbox (after its password or server settings change, or when it is removed).
pub(crate) fn forget_session(id: &str) {
    if let Ok(mut map) = kept_sessions().lock() {
        map.retain(|(account_id, _), _| account_id != id);
    }
}

fn connect_session(account: &MailAccount) -> Result<TlsSession, String> {
    let password = read_key(&account.id, "imap")?;
    connect_imap(account, password)
}

fn connect_imap(account: &MailAccount, password: String) -> Result<TlsSession, String> {
    let tls = native_tls::TlsConnector::builder().build().map_err(|_| remote_error())?;
    let addresses: Vec<_> = (account.imap_host.as_str(), account.imap_port)
        .to_socket_addrs().map_err(|_| remote_error())?.collect();
    let deadline = Instant::now() + CONNECT_TIMEOUT;
    let stream = addresses.iter().enumerate().find_map(|(index, address)| {
        let remaining = deadline.checked_duration_since(Instant::now())?;
        // A slow first address must leave time for the other IPv4/IPv6 endpoints.
        let budget = remaining / (addresses.len() - index) as u32;
        TcpStream::connect_timeout(address, budget).ok()
    }).ok_or_else(remote_error)?;
    stream.set_read_timeout(Some(IO_TIMEOUT)).map_err(|_|remote_error())?;
    stream.set_write_timeout(Some(IO_TIMEOUT)).map_err(|_|remote_error())?;
    let _=stream.set_nodelay(true);
    let secured=tls.connect(account.imap_host.as_str(),stream).map_err(|_|remote_error())?;
    let mut client=imap::Client::new(secured);
    client.read_greeting().map_err(|_|remote_error())?;
    client.login(&account.imap_username, password).map_err(|(error, _)| match error {
        imap::Error::No(_) => "mail_imap_auth".into(),
        _ => remote_error(),
    })
}

#[derive(Debug)]
enum ImapFailure {
    Disconnected,
    Rejected,
    Local(String),
}

impl From<imap::Error> for ImapFailure {
    fn from(error: imap::Error) -> Self {
        match error {
            imap::Error::Io(_) | imap::Error::ConnectionLost | imap::Error::Parse(_) => Self::Disconnected,
            _ => Self::Rejected,
        }
    }
}

impl From<String> for ImapFailure {
    fn from(error: String) -> Self { Self::Local(error) }
}

impl From<ImapFailure> for String {
    fn from(error: ImapFailure) -> Self {
        match error {
            ImapFailure::Disconnected => remote_error(),
            ImapFailure::Rejected => "mail_imap_rejected".into(),
            ImapFailure::Local(message) => message,
        }
    }
}

/// Keep one connection per mailbox and use. The watcher may be slow without delaying the reader.
/// Only retry a disconnected reused session, and only for reads or idempotent flag changes.
fn with_imap<T>(
    account: &MailAccount,
    usage: ImapUse,
    action: impl Fn(&mut KeptSession) -> Result<T, ImapFailure>,
) -> Result<T, String> {
    let slot = kept_sessions().lock().map_err(|_| remote_error())?
        .entry((account.id.clone(), usage)).or_default().clone();
    let mut kept = slot.lock().map_err(|_| remote_error())?;

    if let Some(mut existing) = kept.take().filter(|s| {
        s.account_version == account.updated_at && s.used.elapsed() < IDLE_LIMIT
    }) {
        let result = action(&mut existing);
        if !matches!(result, Err(ImapFailure::Disconnected)) {
            existing.session.unsolicited_responses.try_iter().for_each(drop);
            existing.used = Instant::now();
            *kept = Some(existing);
            return result.map_err(String::from);
        }
    }

    let mut connected = KeptSession {
        session: connect_session(account)?,
        used: Instant::now(),
        account_version: account.updated_at.clone(),
        folders: None,
        supports_inbox_status: true,
    };
    let result = action(&mut connected);
    if !matches!(result, Err(ImapFailure::Disconnected)) {
        connected.session.unsolicited_responses.try_iter().for_each(drop);
        connected.used = Instant::now();
        *kept = Some(connected);
    }
    result.map_err(String::from)
}
#[derive(Clone,Debug,Serialize)]
pub struct MailFolder {
    /// Name on the server (what the commands take), e.g. `INBOX.Sent`.
    pub name:String,
    /// `inbox`, `sent`, `drafts`, `trash`, `junk`, `archive` or `other`.
    pub role:String,
    /// Readable name without prefixes or encoding, e.g. `Sent`; the interface translates well-known roles.
    pub display:String,
    /// Unread messages (only asked for the inbox and the spam folder).
    pub unread:Option<u32>,
}
/// Decode the modified UTF-7 used by IMAP for folder names (`&AOk-` is `é`).
pub(crate) fn imap_utf7_decode(input:&str)->String {
    use base64::Engine;
    let mut out=String::new();
    let mut rest=input;
    while let Some(start)=rest.find('&') {
        out.push_str(&rest[..start]);
        let after=&rest[start+1..];
        let Some(end)=after.find('-') else { out.push('&'); out.push_str(after); return out; };
        let chunk=&after[..end];
        if chunk.is_empty() { out.push('&'); }
        else {
            match base64::engine::general_purpose::STANDARD_NO_PAD.decode(chunk.replace(',',"/").as_bytes()) {
                Ok(bytes)=>{
                    let units:Vec<u16>=bytes.chunks_exact(2).map(|c|u16::from_be_bytes([c[0],c[1]])).collect();
                    out.push_str(&String::from_utf16_lossy(&units));
                }
                Err(_)=>{ out.push('&'); out.push_str(chunk); out.push('-'); }
            }
        }
        rest=&after[end+1..];
    }
    out.push_str(rest);
    out
}
/// Name shown to people: decoded, without the `INBOX.` / `[Gmail]/` prefix, sub-folders joined with " / ".
fn folder_display(name:&str,delimiter:Option<&str>)->String {
    let decoded=imap_utf7_decode(name);
    let separator=delimiter.and_then(|d|d.chars().next()).unwrap_or('/');
    let mut parts:Vec<&str>=decoded.split(separator).filter(|p|!p.is_empty()).collect();
    if parts.len()>1 && (parts[0].eq_ignore_ascii_case("INBOX") || parts[0].starts_with('[')) { parts.remove(0); }
    if parts.is_empty() { decoded } else { parts.join(" / ") }
}
/// Role of a folder: the server's special-use flags first (`\Sent`, `\Trash`...), then well-known names.
fn folder_role(name:&str,display:&str,attributes:&[String])->String {
    for attribute in attributes {
        match attribute.to_ascii_lowercase().as_str() {
            "\\sent"=>return "sent".into(), "\\drafts"=>return "drafts".into(), "\\trash"=>return "trash".into(),
            "\\junk"=>return "junk".into(), "\\archive"|"\\all"=>return "archive".into(),
            _=>{}
        }
    }
    let low=display.to_lowercase();
    if name.eq_ignore_ascii_case("inbox"){"inbox".into()}
    else if ["sent","inviat","envoy","gesendet","enviado"].iter().any(|k|low.contains(k)){"sent".into()}
    else if ["draft","bozz","brouillon","entwür","entwur","borrador"].iter().any(|k|low.contains(k)){"drafts".into()}
    else if ["trash","cestin","deleted","corbeille","papierkorb","papelera","bin"].iter().any(|k|low==*k||low.contains(k)&&*k!="bin"){"trash".into()}
    else if ["spam","junk","indesiderat","indésirable","indesirable"].iter().any(|k|low.contains(k)){"junk".into()}
    else if ["archive","archivi","archiv"].iter().any(|k|low.contains(k)){"archive".into()}
    else {"other".into()}
}
fn folders(session: &mut TlsSession) -> Result<Vec<MailFolder>, ImapFailure> {
    let listed = session.list(None, Some("*"))?;
    if listed.len() > 300 {
        return Err(ImapFailure::Local("Troppi nomi di cartelle restituiti dal server".into()));
    }
    let mut rows=listed.iter().filter(|n|valid_folder(n.name()))
        .filter(|n|!n.attributes().iter().any(|a|matches!(a,imap::types::NameAttribute::NoSelect)))
        .map(|n|{
            let attributes:Vec<String>=n.attributes().iter().filter_map(|a|match a{
                imap::types::NameAttribute::Custom(text)=>Some(text.to_string()), _=>None}).collect();
            let display=folder_display(n.name(),n.delimiter());
            MailFolder{name:n.name().into(),role:folder_role(n.name(),&display,&attributes),display,unread:None}
        }).collect::<Vec<_>>();
    rows.sort_by(|a,b| {
        let r=|s:&str|match s{"inbox"=>0,"drafts"=>1,"sent"=>2,"archive"=>3,"other"=>4,"junk"=>5,_=>6};
        r(&a.role).cmp(&r(&b.role)).then_with(||a.display.to_lowercase().cmp(&b.display.to_lowercase()))
    });
    Ok(rows)
}

fn folder_status<T: Read + Write>(
    session: &mut Session<T>,
    folder: &str,
    query: &str,
) -> Result<Vec<StatusAttribute>, ImapFailure> {
    // With imap 2.4 the STATUS attributes are exposed through this receiver, not through Mailbox.
    session.unsolicited_responses.try_iter().for_each(drop);
    session.status(folder, query)?;
    session.unsolicited_responses.try_iter().filter_map(|response| match response {
        imap::types::UnsolicitedResponse::Status { mailbox, attributes }
            if mailbox == folder || (folder == "INBOX" && mailbox.eq_ignore_ascii_case(folder)) => Some(attributes),
        _ => None,
    }).last().ok_or(ImapFailure::Rejected)
}

fn load_folder_counts(session: &mut TlsSession, rows: &mut [MailFolder]) {
    for row in rows.iter_mut().filter(|folder| folder.role == "junk" || folder.role == "inbox") {
        row.unread = folder_status(session, &row.name, "(UNSEEN)").ok().and_then(|attrs| {
            attrs.into_iter().find_map(|attr| match attr {
                StatusAttribute::Unseen(count) => Some(count),
                _ => None,
            })
        });
    }
}

fn overview_folders(kept: &mut KeptSession) -> Result<Vec<MailFolder>, ImapFailure> {
    if let Some((loaded, rows)) = &kept.folders {
        if loaded.elapsed() < FOLDER_CACHE_AGE {
            return Ok(rows.clone());
        }
    }
    // Keep STATUS requests off the critical path. The background watcher supplies the Inbox count.
    let rows = folders(&mut kept.session)?;
    kept.folders = Some((Instant::now(), rows.clone()));
    Ok(rows)
}
fn require_folder(folder:&str)->Result<(),String>{
    if !valid_folder(folder){Err("Cartella IMAP non valida".into())}else{Ok(())}
}
fn require_uid_validity(value:u32,actual:Option<u32>)->Result<(),String>{
    if value==0 || actual!=Some(value) {
        Err("La cartella è stata modificata sul server. Aggiorna l'elenco dei messaggi.".into())
    } else {Ok(())}
}
#[tauri::command]
pub async fn mail_list_folders(db:State<'_,Database>,account_id:String)->Result<Vec<MailFolder>,String>{
    let account=account_by_id(&db,&account_id)?;
    tauri::async_runtime::spawn_blocking(move || with_imap(&account, ImapUse::Interactive, |kept| {
        let mut rows = folders(&mut kept.session)?;
        load_folder_counts(&mut kept.session, &mut rows);
        Ok(rows)
    }))
        .await.map_err(|_|remote_error())?
}
#[derive(Debug,Serialize)]
pub struct MailConnectionCheck {
    pub ok: bool,
    pub folders: usize,
    pub imap_error: Option<String>,
    pub smtp_error: Option<String>,
}
#[tauri::command]
pub async fn mail_test_account(db:State<'_,Database>,account_id:String)->Result<MailConnectionCheck,String>{
    let account=account_by_id(&db,&account_id)?;
    let incoming = account.clone();
    let imap = tauri::async_runtime::spawn_blocking(move || {
        let mut session = connect_session(&incoming)?;
        Ok::<usize, String>(folders(&mut session)?.len())
    });
    let smtp = tauri::async_runtime::spawn_blocking(move || {
        let mut connection = connect_smtp(&account)?;
        finish_smtp(&mut connection);
        Ok::<(), String>(())
    });
    let imap = imap.await.unwrap_or_else(|_| Err(remote_error()));
    let smtp = smtp.await.unwrap_or_else(|_| Err("mail_smtp_connection".into()));
    Ok(MailConnectionCheck {
        ok: imap.is_ok() && smtp.is_ok(),
        folders: imap.as_ref().copied().unwrap_or_default(),
        imap_error: imap.err(),
        smtp_error: smtp.err(),
    })
}
#[derive(Clone,Debug,Serialize)]
pub struct MailHeader {
    pub uid:u32,pub uid_validity:u32,pub folder:String,
    pub subject:String,pub from:String,pub date:String,
    pub seen:bool,pub flagged:bool,pub size:u32
}
#[derive(Debug,Serialize)]
pub struct MailList {
    pub folder: String,
    pub uid_validity: u32,
    pub exists: u32,
    pub has_older: bool,
    pub items: Vec<MailHeader>,
}

#[derive(Debug, Deserialize)]
pub struct MailPageCursor {
    before_uid: u32,
    uid_validity: u32,
}

#[derive(Debug,Serialize)]
pub(crate) struct MailPage { #[serde(flatten)] listing:MailList,pub offset:u32,pub next_offset:Option<u32> }
#[derive(Debug,Clone,Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct MailSearch {
    #[serde(default)] pub from:Option<String>, #[serde(default)] pub to:Option<String>,
    #[serde(default)] pub subject:Option<String>, #[serde(default)] pub text:Option<String>,
    #[serde(default)] pub since:Option<String>, #[serde(default)] pub unread:bool,
    #[serde(default)] pub before_uid:Option<u32>, #[serde(default)] pub uid_validity:Option<u32>,
    #[serde(default="default_search_limit")] pub limit:u32,
}
fn default_search_limit()->u32{40}
#[derive(Debug,Serialize)]
pub(crate) struct MailSearchPage {pub folder:String,pub uid_validity:u32,pub items:Vec<MailHeader>,pub next_before_uid:Option<u32>}
fn headers_from_raw(raw:&[u8])->(String,String,String){
    match mailparse::parse_headers(raw){
        Ok((headers,_))=>{
            let subject=headers.get_first_value("Subject").unwrap_or_default();
            let from=headers.get_first_value("From").unwrap_or_default();
            let date=headers.get_first_value("Date").unwrap_or_default();
            (clean_preview(&subject,300),clean_preview(&from,300),clean_preview(&date,120))
        },
        Err(_)=>(String::new(),String::new(),String::new())
    }
}
fn message_header(fetch:&imap::types::Fetch,folder:&str,uid_validity:u32)->Option<MailHeader>{
    let uid=fetch.uid?;
    let (subject,from,date)=fetch.header().map(headers_from_raw).unwrap_or_default();
    let flags=fetch.flags();
    Some(MailHeader{uid,uid_validity,folder:folder.into(),subject,from,date,
        seen:flags.iter().any(|f|matches!(f,imap::types::Flag::Seen)),
        flagged:flags.iter().any(|f|matches!(f,imap::types::Flag::Flagged)),
        size:fetch.size.unwrap_or(0)})
}
/// Resolve the client cursor to a fresh sequence number. New mail and expunges can change sequence
/// numbers between requests, while a UID remains stable for the current UIDVALIDITY.
fn list_in_session<T: Read + Write>(
    session: &mut Session<T>, folder: &str, cursor: Option<&MailPageCursor>,
) -> Result<MailList, ImapFailure> {
    let selected = session.examine(folder)?;
    let validity = selected.uid_validity.filter(|value| *value != 0).ok_or(ImapFailure::Rejected)?;
    let history_changed = || ImapFailure::Local("mail_history_changed".to_string());
    let end = if let Some(cursor) = cursor {
        if cursor.uid_validity != validity || cursor.before_uid == 0 {
            return Err(history_changed());
        }
        let anchor = session.uid_fetch(cursor.before_uid.to_string(), "(UID)")?;
        let sequence = anchor.iter().find(|item| item.uid == Some(cursor.before_uid))
            .map(|item| item.message).filter(|number| *number > 0).ok_or_else(history_changed)?;
        sequence - 1
    } else {
        selected.exists
    };

    let mut listing = MailList {
        folder: folder.to_string(),
        uid_validity: validity,
        exists: selected.exists,
        has_older: false,
        items: Vec::new(),
    };
    if end == 0 {
        return Ok(listing);
    }

    let start = end.saturating_sub(MAIL_PAGE_SIZE - 1).max(1);
    let messages = session.fetch(format!("{start}:{end}"), HEADER_FETCH)?;
    listing.items = messages.iter()
        .filter_map(|item| message_header(item, folder, validity))
        .filter(|item| cursor.is_none_or(|cursor| item.uid < cursor.before_uid))
        .collect();
    listing.items.sort_unstable_by(|a, b| b.uid.cmp(&a.uid));
    listing.items.dedup_by_key(|item| item.uid);
    listing.has_older = start > 1;
    if cursor.is_some() && listing.items.is_empty() && listing.has_older {
        return Err(history_changed());
    }
    Ok(listing)
}

fn list_page_in_session<T:std::io::Read+std::io::Write>(session:&mut Session<T>,folder:&str,offset:u32,limit:u32,expected_validity:Option<u32>)->Result<MailPage,ImapFailure>{
    let selected=session.examine(folder)?;
    let validity=selected.uid_validity.filter(|value| *value != 0).ok_or(ImapFailure::Rejected)?;
    if let Some(expected)=expected_validity {require_uid_validity(expected,Some(validity))?;}
    let exists=selected.exists;
    if offset>=exists{return Ok(MailPage{listing:MailList{folder:folder.to_string(),uid_validity:validity,exists,has_older:false,items:vec![]},offset,next_offset:None});}
    let end=exists-offset;
    let start=end.saturating_sub(limit.saturating_sub(1)).max(1);
    let messages=session.fetch(format!("{start}:{end}"),HEADER_FETCH)?;
    let mut rows=messages.iter().filter_map(|item|message_header(item,folder,validity)).collect::<Vec<_>>();
    rows.sort_by(|a,b|b.uid.cmp(&a.uid));
    let next_offset=(start>1).then_some(offset+end-start+1);
    Ok(MailPage{listing:MailList{folder:folder.to_string(),uid_validity:validity,exists,has_older:next_offset.is_some(),items:rows},offset,next_offset})
}
pub(crate) fn folders_for(account:&MailAccount)->Result<Vec<MailFolder>,String>{
    with_imap(account, ImapUse::Mcp, |kept| folders(&mut kept.session))
}
pub(crate) fn messages_for(account:&MailAccount,folder:&str,offset:u32,limit:u32,expected_validity:Option<u32>)->Result<MailPage,String>{
    require_folder(folder)?;
    if limit==0||limit>100||offset>1_000_000{return Err("Paginazione della posta non valida".into());}
    if offset>0&&expected_validity.is_none(){return Err("Indica uid_validity della pagina precedente".into());}
    with_imap(account, ImapUse::Mcp, |kept| list_page_in_session(&mut kept.session, folder, offset, limit, expected_validity))
}
fn search_query(input:&MailSearch)->Result<(String,bool),String>{
    if input.limit==0 || input.limit>100 || input.before_uid==Some(0) || input.uid_validity==Some(0)
        || (input.before_uid.is_some() && input.uid_validity.is_none()) {return Err("Paginazione della ricerca non valida".into());}
    let mut keys=Vec::new(); let mut utf8=false;
    for (name,value) in [("FROM",&input.from),("TO",&input.to),("SUBJECT",&input.subject),("TEXT",&input.text)] {
        if let Some(value)=value {
            let value=value.trim();
            if value.is_empty() || value.chars().count()>120 || value.chars().any(char::is_control) {return Err("Testo di ricerca non valido".into());}
            utf8|=!value.is_ascii();
            let quoted=value.replace('\\',"\\\\").replace('"',"\\\"");
            keys.push(format!("{name} \"{quoted}\""));
        }
    }
    if let Some(value)=&input.since {
        let date=chrono::NaiveDate::parse_from_str(value,"%Y-%m-%d").map_err(|_|"Data di ricerca non valida: usa AAAA-MM-GG")?;
        keys.push(format!("SINCE {}",date.format("%d-%b-%Y")));
    }
    if input.unread {keys.push("UNSEEN".into());}
    if keys.is_empty(){keys.push("ALL".into());}
    Ok((keys.join(" "),utf8))
}
fn search_in_session<T:std::io::Read+std::io::Write>(session:&mut Session<T>,folder:&str,input:&MailSearch,query:&str)->Result<MailSearchPage,ImapFailure>{
    let selected=session.examine(folder)?;
    let validity=selected.uid_validity.filter(|value| *value != 0).ok_or(ImapFailure::Rejected)?;
    if let Some(expected)=input.uid_validity {require_uid_validity(expected,Some(validity))?;}
    let mut uids=session.uid_search(query)?.into_iter()
        .filter(|uid|input.before_uid.is_none_or(|before|*uid<before)).collect::<Vec<_>>();
    uids.sort_unstable_by(|a,b|b.cmp(a));
    let more=uids.len()>input.limit as usize; uids.truncate(input.limit as usize);
    let next_before_uid=if more {uids.last().copied()} else {None};
    if uids.is_empty(){return Ok(MailSearchPage{folder:folder.into(),uid_validity:validity,items:vec![],next_before_uid});}
    let sequence=uids.iter().map(u32::to_string).collect::<Vec<_>>().join(",");
    let fetched=session.uid_fetch(sequence,HEADER_FETCH)?;
    let mut items=fetched.iter().filter_map(|row|message_header(row,folder,validity)).collect::<Vec<_>>();
    items.sort_by(|a,b|b.uid.cmp(&a.uid));
    Ok(MailSearchPage{folder:folder.into(),uid_validity:validity,items,next_before_uid})
}
pub(crate) fn search_for(account:&MailAccount,folder:&str,input:&MailSearch)->Result<MailSearchPage,String>{
    require_folder(folder)?;
    let (query,utf8)=search_query(input)?;
    if utf8 {
        // ENABLE must be sent in authenticated state, so use a fresh connection.
        let mut session=connect_session(account)?;
        session.run_command_and_check_ok("ENABLE UTF8=ACCEPT").map_err(|_|"Il server non supporta la ricerca con caratteri non ASCII: prova senza accenti".to_string())?;
        search_in_session(&mut session, folder, input, &query).map_err(String::from)
    }else{with_imap(account, ImapUse::Mcp, |kept| search_in_session(&mut kept.session, folder, input, &query))}
}
#[tauri::command]
pub async fn mail_list_messages(
    db: State<'_, Database>, account_id: String, folder: String, cursor: Option<MailPageCursor>,
) -> Result<MailList, String> {
    require_folder(&folder)?;
    let account=account_by_id(&db,&account_id)?;
    tauri::async_runtime::spawn_blocking(move||with_imap(&account, ImapUse::Interactive, |kept| {
        list_in_session(&mut kept.session, &folder, cursor.as_ref())
    }))
        .await.map_err(|_|remote_error())?
}
#[tauri::command]
pub async fn mail_search_messages(
    db: State<'_, Database>, account_id: String, folder: String, query: String, cursor: Option<MailPageCursor>,
) -> Result<MailList, String> {
    require_folder(&folder)?;
    let account = account_by_id(&db, &account_id)?;
    tauri::async_runtime::spawn_blocking(move || with_imap(&account, ImapUse::Search, |kept| {
        search::page(&mut kept.session, &folder, &query, cursor.as_ref())
    })).await.map_err(|_| remote_error())?
}
/// Folders and the messages of one of them in a single command (and a single connection): what the section
/// needs when it opens or refreshes. Without a folder, or if it no longer exists, the inbox is shown.
#[derive(Debug,Serialize)]
pub struct MailOverview { pub folders:Vec<MailFolder>, pub listing:Option<MailList> }
#[tauri::command]
pub async fn mail_overview(db:State<'_,Database>,account_id:String,folder:Option<String>)->Result<MailOverview,String>{
    if let Some(name)=&folder { require_folder(name)?; }
    let account=account_by_id(&db,&account_id)?;
    tauri::async_runtime::spawn_blocking(move||with_imap(&account, ImapUse::Interactive, |kept| {
        let mut rows = overview_folders(kept)?;
        let list = |kept: &mut KeptSession, rows: &[MailFolder]| {
            folder.as_ref().and_then(|name| rows.iter().find(|f| &f.name == name))
                .or_else(|| rows.iter().find(|f| f.role == "inbox")).or(rows.first())
                .map(|chosen| list_in_session(&mut kept.session, &chosen.name, None)).transpose()
        };
        let listing = match list(kept, &rows) {
            Err(ImapFailure::Rejected) if folder.is_some() => {
                // A folder may have been renamed or removed since the cached LIST.
                kept.folders = None;
                rows = overview_folders(kept)?;
                list(kept, &rows)?
            }
            result => result?,
        };
        Ok(MailOverview { folders: rows, listing })
    })).await.map_err(|_|remote_error())?
}
fn set_seen_in_session<T: Read + Write>(
    session: &mut Session<T>, folder: &str, uid: u32, uid_validity: u32, seen: bool,
) -> Result<(), ImapFailure> {
    let mailbox = session.select(folder)?;
    require_uid_validity(uid_validity, mailbox.uid_validity)?;
    let flags = if seen { "+FLAGS (\\Seen)" } else { "-FLAGS (\\Seen)" };
    let updates = session.uid_store(uid.to_string(), flags)?;
    // IMAP can return OK for a UID that was deleted between opening and marking the message.
    let result = updates.iter().filter(|update| update.uid == Some(uid)).last()
        .ok_or_else(|| "mail_message_missing".to_string())?;
    let stored = result.flags().iter().any(|flag| matches!(flag, imap::types::Flag::Seen));
    if stored != seen {
        return Err("mail_seen_not_updated".to_string().into());
    }
    Ok(())
}
/// Mark a message as read or unread on the server. Opening a message in the interface does this, so
/// the unread counter and the other devices stay in step; reading itself never changes anything.
#[tauri::command]
pub async fn mail_set_seen(db:State<'_,Database>,account_id:String,folder:String,uid:u32,uid_validity:u32,seen:bool)->Result<(),String>{
    require_folder(&folder)?;
    if uid==0{return Err("UID IMAP non valido".into());}
    let account=account_by_id(&db,&account_id)?;
    tauri::async_runtime::spawn_blocking(move||with_imap(&account, ImapUse::Interactive, |kept| {
        set_seen_in_session(&mut kept.session, &folder, uid, uid_validity, seen)
    })).await.map_err(|_|remote_error())?
}
/// What the background watcher needs to know about an inbox.
pub(crate) struct InboxSnapshot { pub uid_validity:u32, pub uid_next:u32, pub exists:u32, pub unseen:u32, pub fresh:Vec<MailHeader> }
/// Unread UIDs that arrived since the previous check: those from the previous `UIDNEXT` on, newest first,
/// and none at all when there is no previous check or the mailbox was renumbered (`UIDVALIDITY` changed).
pub(crate) fn fresh_unseen(baseline:Option<(u32,u32)>,uid_validity:u32,unseen:&[u32])->Vec<u32> {
    let Some((validity,next))=baseline else { return vec![] };
    if validity!=uid_validity || next==0 {return vec![]}
    let mut fresh:Vec<u32>=unseen.iter().copied().filter(|uid|*uid>=next).collect();
    fresh.sort_unstable_by(|a,b|b.cmp(a));
    fresh.truncate(5);
    fresh
}
pub(crate) fn inbox_snapshot(account:&MailAccount,baseline:Option<(u32,u32)>)->Result<InboxSnapshot,String>{
    with_imap(account, ImapUse::Background, |kept| {
        inbox_snapshot_in_session(&mut kept.session, &mut kept.supports_inbox_status, baseline)
    })
}

fn inbox_status<T: Read + Write>(session: &mut Session<T>) -> Result<Option<InboxSnapshot>, ImapFailure> {
    let attrs = match folder_status(session, "INBOX", "(MESSAGES UNSEEN UIDVALIDITY UIDNEXT)") {
        Err(ImapFailure::Rejected) => return Ok(None),
        result => result?,
    };
    let (mut exists, mut unseen, mut validity, mut next) = (None, None, None, None);
    for attr in attrs {
        match attr {
            StatusAttribute::Messages(value) => exists = Some(value),
            StatusAttribute::Unseen(value) => unseen = Some(value),
            StatusAttribute::UidValidity(value) => validity = Some(value),
            StatusAttribute::UidNext(value) => next = Some(value),
            _ => {}
        }
    }
    Ok(match (exists, unseen, validity, next) {
        (Some(exists), Some(unseen), Some(uid_validity), Some(uid_next)) if uid_validity != 0 && uid_next != 0 =>
            Some(InboxSnapshot { uid_validity, uid_next, exists, unseen, fresh: Vec::new() }),
        _ => None,
    })
}

fn new_inbox_headers<T: Read + Write>(
    session: &mut Session<T>, uid_validity: u32, baseline: Option<(u32, u32)>, unseen: &[u32],
) -> Result<Vec<MailHeader>, ImapFailure> {
    let wanted = fresh_unseen(baseline, uid_validity, unseen);
    if wanted.is_empty() {
        return Ok(Vec::new());
    }
    let list = wanted.iter().map(u32::to_string).collect::<Vec<_>>().join(",");
    let fetched = session.uid_fetch(list, HEADER_FETCH)?;
    let mut fresh: Vec<_> = fetched.iter()
        .filter(|item| item.uid.is_some_and(|uid| wanted.contains(&uid)))
        .filter_map(|item| message_header(item, "INBOX", uid_validity)).collect();
    fresh.sort_by(|a, b| b.uid.cmp(&a.uid));
    fresh.dedup_by_key(|header| header.uid);
    Ok(fresh)
}

fn inbox_snapshot_in_session<T: Read + Write>(
    session: &mut Session<T>, supports_status: &mut bool, baseline: Option<(u32, u32)>,
) -> Result<InboxSnapshot, ImapFailure> {
    if *supports_status {
        if let Some(mut snapshot) = inbox_status(session)? {
            if let Some((validity, previous_next)) = baseline.filter(|&(validity, previous_next)| {
                validity == snapshot.uid_validity && previous_next > 0 && previous_next < snapshot.uid_next && snapshot.unseen > 0
            }) {
                let mailbox = session.examine("INBOX")?;
                if mailbox.uid_validity == Some(validity) {
                    let unseen: Vec<_> = session.uid_search(format!("UID {previous_next}:{} UNSEEN", snapshot.uid_next - 1))?
                        .into_iter().collect();
                    snapshot.fresh = new_inbox_headers(session, validity, baseline, &unseen)?;
                }
                // EXAMINE opens a read-only mailbox. If the server refuses CLOSE, continue with EXAMINE
                // on later polls because STATUS is intended for mailboxes that are not selected.
                match session.close() {
                    Err(imap::Error::Bad(_) | imap::Error::No(_)) => *supports_status = false,
                    result => result?,
                }
            }
            return Ok(snapshot);
        }
        *supports_status = false;
    }
    let mailbox = session.examine("INBOX")?;
    let uid_validity = mailbox.uid_validity.filter(|value| *value != 0).ok_or(ImapFailure::Rejected)?;
    let unseen: Vec<_> = session.uid_search("UNSEEN")?.into_iter().collect();
    let fresh = new_inbox_headers(session, uid_validity, baseline, &unseen)?;
    Ok(InboxSnapshot {
        uid_validity,
        uid_next: mailbox.uid_next.unwrap_or_default(),
        exists: mailbox.exists,
        unseen: unseen.len() as u32,
        fresh,
    })
}
/// Name of the sender for a notification: `"Ada Lovelace" <ada@x.org>` gives `Ada Lovelace`.
pub(crate) fn sender_name(from:&str)->String {
    let from=from.trim();
    let name=from.split('<').next().unwrap_or("").trim().trim_matches('"').trim();
    if !name.is_empty() { return name.to_string(); }
    from.trim_start_matches('<').trim_end_matches('>').trim().to_string()
}
#[derive(Debug,Serialize)]
pub struct MailDetail {
    pub header: MailHeader,
    pub reply_to: Vec<String>,
    pub to_addresses: Vec<String>,
    pub message_id: Option<String>,
    pub references: Vec<String>,
    #[serde(flatten)]
    content: MessageContent,
}

fn valid_message_id(value: &str) -> bool {
    let Some(inner) = value.strip_prefix('<').and_then(|value| value.strip_suffix('>')) else { return false };
    inner.len() <= 250 && inner.contains('@') && inner.bytes().all(|byte|
        (33..=126).contains(&byte) && !matches!(byte, b'<' | b'>' | b'"' | b'\\'))
}

fn message_ids(value: &str) -> Vec<String> {
    value.split_whitespace().filter(|value| valid_message_id(value))
        .map(str::to_string).collect()
}

fn reply_metadata(raw: &[u8]) -> (Vec<String>, Vec<String>, Option<String>, Vec<String>) {
    let Ok((headers, _)) = mailparse::parse_headers(raw) else { return (Vec::new(), Vec::new(), None, Vec::new()) };
    let addresses = |name| -> Vec<String> {
        let Some(header) = headers.get_first_header(name) else { return Vec::new() };
        let Ok(parsed) = mailparse::addrparse_header(header) else { return Vec::new() };
        let mut result = Vec::new();
        for address in parsed.iter() {
            let items: Vec<&mailparse::SingleInfo> = match address {
                mailparse::MailAddr::Single(single) => vec![single],
                mailparse::MailAddr::Group(group) => group.addrs.iter().collect(),
            };
            for item in items {
                if valid_email(&item.addr) && item.addr.parse::<lettre::Address>().is_ok()
                    && !result.iter().any(|existing: &String| existing.eq_ignore_ascii_case(&item.addr)) {
                    result.push(item.addr.clone());
                }
            }
        }
        result
    };
    let reply_to = addresses("Reply-To");
    let reply_to = if reply_to.is_empty() { addresses("From") } else { reply_to };
    let message_id = headers.get_first_value("Message-ID").and_then(|value| message_ids(&value).into_iter().next());
    let mut references = headers.get_first_value("References").map(|value| message_ids(&value)).unwrap_or_default();
    if references.is_empty() {
        references = headers.get_first_value("In-Reply-To").map(|value| message_ids(&value)).unwrap_or_default();
    }
    if let Some(id) = &message_id {
        if !references.iter().any(|value| value == id) { references.push(id.clone()); }
    }
    // Keep the most recent chain entries when a long thread would exceed a reasonable header size.
    while references.len() > 20 || references.iter().map(|value| value.len() + 1).sum::<usize>() > 900 {
        references.remove(0);
    }
    (reply_to, addresses("To"), message_id, references)
}

fn fetch_message_metadata<T: Read + Write>(
    session: &mut Session<T>, folder: &str, uid: u32, uid_validity: u32,
) -> Result<ZeroCopy<Vec<Fetch>>, ImapFailure> {
    let mailbox = session.examine(&folder)?;
    require_uid_validity(uid_validity, mailbox.uid_validity)?;
    let uid = uid.to_string();
    match session.uid_fetch(&uid, MESSAGE_STRUCTURE) {
        Err(imap::Error::Bad(_) | imap::Error::No(_)) =>
            Ok(session.uid_fetch(&uid, format!("(UID FLAGS RFC822.SIZE {DETAIL_HEADERS})"))?),
        result => Ok(result?),
    }
}

fn requested_message(metadata: &[Fetch], uid: u32) -> Result<&Fetch, ImapFailure> {
    metadata.iter().find(|fetch| fetch.uid == Some(uid) && fetch.size.is_some())
        .ok_or_else(|| "mail_message_missing".to_string().into())
}

fn read_message_in_session<T: Read + Write>(
    session: &mut Session<T>, folder: &str, uid: u32, uid_validity: u32,
) -> Result<MailDetail, ImapFailure> {
    let metadata = fetch_message_metadata(session, folder, uid, uid_validity)?;
    let fetch = requested_message(&metadata, uid)?;
    let header = message_header(fetch, folder, uid_validity).ok_or(ImapFailure::Rejected)?;
    let (reply_to, to_addresses, message_id, references) = fetch.header().map(reply_metadata).unwrap_or_default();
    let content = match fetch.bodystructure() {
        Some(structure) => content::read_preview(session, uid, structure)?,
        None => content::read_raw_preview(session, uid, header.size)?,
    };
    Ok(MailDetail { header, reply_to, to_addresses, message_id, references, content })
}

#[tauri::command]
pub async fn mail_read_message(db:State<'_,Database>,account_id:String,folder:String,uid:u32,uid_validity:u32)
    ->Result<MailDetail,String>{
    let account=account_by_id(&db,&account_id)?;
    tauri::async_runtime::spawn_blocking(move||read_message_for(&account,&folder,uid,uid_validity,ImapUse::Interactive))
        .await.map_err(|_|remote_error())?
}
fn read_message_for(account:&MailAccount,folder:&str,uid:u32,uid_validity:u32,usage:ImapUse)->Result<MailDetail,String>{
    require_folder(&folder)?;
    if uid==0{return Err("UID IMAP non valido".into());}
    with_imap(account, usage, |kept| read_message_in_session(&mut kept.session, folder, uid, uid_validity))
}

#[derive(Debug, Serialize)]
pub(crate) struct McpMailDetail {
    pub header: MailHeader,
    pub body: String,
    pub html_only: bool,
    pub attachment_count: usize,
    pub preview_limited: bool,
    pub reply_to: Option<String>,
    pub message_id: Option<String>,
    pub references: Option<String>,
}

pub(crate) fn read_mcp_mail_for(account: &MailAccount, folder: &str, uid: u32, uid_validity: u32) -> Result<McpMailDetail, String> {
    let detail = read_message_for(account, folder, uid, uid_validity, ImapUse::Mcp)?;
    let (body, html_only, attachment_count, preview_limited) = detail.content.into_plain_preview();
    Ok(McpMailDetail {
        header: detail.header, body, html_only, attachment_count, preview_limited,
        reply_to: (!detail.reply_to.is_empty()).then(|| detail.reply_to.join(", ")),
        message_id: detail.message_id,
        references: (!detail.references.is_empty()).then(|| detail.references.join(" ")),
    })
}

#[derive(Debug, Deserialize)]
pub struct MailAttachmentDownload {
    account_id: String,
    folder: String,
    uid: u32,
    uid_validity: u32,
    part: Vec<u32>,
    destination: String,
}

#[tauri::command]
pub async fn mail_save_attachment(db: State<'_, Database>, input: MailAttachmentDownload) -> Result<String, String> {
    require_folder(&input.folder)?;
    if input.uid == 0 || input.uid_validity == 0 {
        return Err("mail_message_missing".into());
    }
    let account = account_by_id(&db, &input.account_id)?;
    let archive = db.directory.clone();
    tauri::async_runtime::spawn_blocking(move || with_imap(&account, ImapUse::Attachment, |kept| {
        let session = &mut kept.session;
        let metadata = fetch_message_metadata(session, &input.folder, input.uid, input.uid_validity)?;
        let fetch = requested_message(&metadata, input.uid)?;
        content::save_attachment(session, input.uid, fetch.size.unwrap_or_default(), fetch.bodystructure(),
            &input.part, &archive, Path::new(&input.destination))
    })).await.map_err(|_| remote_error())?
}

fn mail_web_url(value: &str) -> Option<tauri::Url> {
    if value.len() > 4096 || value.chars().any(char::is_control) { return None; }
    let url = tauri::Url::parse(value).ok()?;
    (matches!(url.scheme(), "https" | "http") && url.has_host()
        && url.username().is_empty() && url.password().is_none()).then_some(url)
}

#[tauri::command]
pub fn mail_open_link(url: String) -> Result<(), String> {
    let url = mail_web_url(&url).ok_or_else(|| "mail_invalid_link".to_string())?;
    crate::auction_online::open_browser(url.as_str()).map_err(|_| "mail_browser_unavailable".into())
}
#[derive(Debug,Clone,PartialEq,Eq,Serialize,Deserialize)]
pub struct ForwardAttachment {
    pub folder: String,
    pub uid: u32,
    pub uid_validity: u32,
    pub part: Vec<u32>,
    pub name: String,
}

#[derive(Debug,Clone,PartialEq,Eq,Serialize,Deserialize)]
pub struct MailDraft {
    pub id:String,pub account_id:String,pub to:String,pub cc:String,pub bcc:String,
    pub subject:String,pub body:String,pub revision:u32,pub updated_at:String,
    #[serde(default)] pub attachments:Vec<String>,
    #[serde(default)] pub forwarded_attachments: Vec<ForwardAttachment>,
    #[serde(default)] pub in_reply_to: Option<String>,
    #[serde(default)] pub references: Vec<String>,
    #[serde(default)] pub source_preview_limited: bool,
    #[serde(default)] pub delivery_uncertain: bool,
}
#[derive(Debug,Deserialize)]
pub struct MailDraftInput {
    pub id:Option<String>,pub account_id:String,pub to:String,pub cc:String,
    pub bcc:String,pub subject:String,pub body:String,pub revision:Option<u32>,
    #[serde(default)] pub attachments:Vec<String>,
    #[serde(default)] pub forwarded_attachments: Vec<ForwardAttachment>,
    #[serde(default)] pub in_reply_to: Option<String>,
    #[serde(default)] pub references: Vec<String>,
    #[serde(default)] pub source_preview_limited: bool,
}
fn validate_draft(input:&MailDraftInput)->Result<(),String>{
    if !safe_text(&input.to,1024) || !safe_text(&input.cc,1024) || !safe_text(&input.bcc,1024)
        || !header_text(&input.subject,255) || !safe_text(&input.body,MAX_DRAFT_BODY)
        || input.attachments.len()>MAX_ATTACHMENTS || input.attachments.iter().any(|p|p.len()>4096 || p.contains('\0'))
        || input.forwarded_attachments.len() > 100
        || input.forwarded_attachments.iter().any(|part| !valid_folder(&part.folder) || part.uid == 0
            || part.uid_validity == 0 || part.part.len() > 16 || part.part.contains(&0)
            || part.name.len() > 512 || part.name.chars().any(char::is_control))
        || input.in_reply_to.as_ref().is_some_and(|id| !valid_message_id(id))
        || input.references.len() > 20 || input.references.iter().any(|id| !valid_message_id(id))
        || input.references.iter().map(|id| id.len() + 1).sum::<usize>() > 900 {
        return Err("La bozza contiene campi non validi o troppo lunghi".into());
    }
    Ok(())
}

const DRAFT_CONFLICT: &str = "mail_draft_conflict";

fn decode_draft(account_id: &str, id: &str, revision: u32, payload: &str) -> Result<MailDraft, String> {
    let draft: MailDraft = serde_json::from_str(payload).map_err(db_error)?;
    if draft.id != id || draft.account_id != account_id || draft.revision != revision {
        return Err(DRAFT_CONFLICT.into());
    }
    Ok(draft)
}

fn load_draft(conn: &Connection, account_id: &str, id: &str) -> Result<Option<MailDraft>, String> {
    let row = conn.query_row(
        "SELECT revision, payload_json FROM mail_drafts WHERE id=?1 AND account_id=?2",
        params![id, account_id],
        |r| Ok((r.get::<_, u32>(0)?, r.get::<_, String>(1)?)),
    ).optional().map_err(db_error)?;
    row.map(|(revision, payload)| decode_draft(account_id, id, revision, &payload)).transpose()
}

fn next_draft_revision(revision: u32) -> Result<u32, String> {
    revision.checked_add(1).ok_or_else(|| DRAFT_CONFLICT.to_string())
}

#[tauri::command]
pub fn mail_list_drafts(db:State<'_,Database>,account_id:String)->Result<Vec<MailDraft>,String>{
    account_by_id(&db,&account_id)?;
    let conn=db.conn.lock().map_err(db_error)?;
    let mut stmt = conn.prepare(
        "SELECT id, revision, payload_json FROM mail_drafts WHERE account_id=?1 ORDER BY updated_at DESC",
    ).map_err(db_error)?;
    let result = stmt.query_map([&account_id], |r| Ok((r.get::<_, String>(0)?, r.get::<_, u32>(1)?, r.get::<_, String>(2)?)))
        .map_err(db_error)?.map(|row| {
            let (id, revision, payload) = row.map_err(db_error)?;
            decode_draft(&account_id, &id, revision, &payload)
        }).collect();
    result
}
#[tauri::command]
pub fn mail_save_draft(db:State<'_,Database>,input:MailDraftInput)->Result<MailDraft,String>{
    validate_draft(&input)?;
    account_by_id(&db,&input.account_id)?;
    let id=input.id.clone().unwrap_or_else(||Uuid::new_v4().to_string());
    if Uuid::parse_str(&id).is_err(){return Err("ID bozza non valido".into());}
    let _draft = ActiveDraftSend::claim(&id)?;
    let mut conn=db.conn.lock().map_err(db_error)?;
    save_draft(&mut conn, id, input)
}

fn save_draft(conn: &mut Connection, id: String, input: MailDraftInput) -> Result<MailDraft, String> {
    let tx=conn.transaction().map_err(db_error)?;
    let previous = load_draft(&tx, &input.account_id, &id)?;
    let revision = previous.as_ref().map(|draft| draft.revision);
    if (input.id.is_some() && revision.is_none()) || revision != input.revision {
        return Err(DRAFT_CONFLICT.into());
    }
    let draft=MailDraft{id,account_id:input.account_id,to:input.to,cc:input.cc,bcc:input.bcc,
        subject:input.subject,body:input.body,revision:next_draft_revision(revision.unwrap_or(0))?,
        updated_at:Utc::now().to_rfc3339(),attachments:input.attachments,
        forwarded_attachments: input.forwarded_attachments, in_reply_to: input.in_reply_to, references: input.references,
        source_preview_limited: input.source_preview_limited,
        delivery_uncertain: previous.is_some_and(|draft| draft.delivery_uncertain)};
    let json=serde_json::to_string(&draft).map_err(db_error)?;
    let count = tx.execute("INSERT INTO mail_drafts(id,account_id,payload_json,revision,updated_at) VALUES(?1,?2,?3,?4,?5)
        ON CONFLICT(id) DO UPDATE SET payload_json=excluded.payload_json,
         revision=excluded.revision,updated_at=excluded.updated_at WHERE mail_drafts.account_id=excluded.account_id",
        params![draft.id,draft.account_id,json,draft.revision,draft.updated_at]).map_err(db_error)?;
    if count != 1 || load_draft(&tx, &draft.account_id, &draft.id)?.as_ref() != Some(&draft) {
        return Err(DRAFT_CONFLICT.into());
    }
    tx.commit().map_err(db_error)?;
    Ok(draft)
}
#[tauri::command]
pub fn mail_remove_draft(db:State<'_,Database>,account_id:String,draft_id:String,revision:u32)->Result<(),String>{
    let _draft = ActiveDraftSend::claim(&draft_id)?;
    let mut conn = db.conn.lock().map_err(db_error)?;
    delete_draft(&mut conn, &account_id, &draft_id, revision)
}

fn delete_draft(conn: &mut Connection, account_id: &str, draft_id: &str, revision: u32) -> Result<(), String> {
    let tx = conn.transaction().map_err(db_error)?;
    let count=tx.execute("DELETE FROM mail_drafts WHERE id=?1 AND account_id=?2 AND revision=?3",
        params![draft_id,account_id,revision]).map_err(db_error)?;
    if count != 1 || load_draft(&tx, account_id, draft_id)?.is_some() {
        return Err(DRAFT_CONFLICT.into());
    }
    tx.commit().map_err(db_error)
}

fn update_delivery_flag(conn: &mut Connection, draft: &MailDraft, uncertain: bool) -> Result<MailDraft, String> {
    let tx = conn.transaction().map_err(db_error)?;
    let old = load_draft(&tx, &draft.account_id, &draft.id)?;
    if old.as_ref() != Some(draft) {
        return Err(DRAFT_CONFLICT.into());
    }
    let mut updated = draft.clone();
    updated.delivery_uncertain = uncertain;
    updated.revision = next_draft_revision(draft.revision)?;
    updated.updated_at = Utc::now().to_rfc3339();
    let json = serde_json::to_string(&updated).map_err(db_error)?;
    let count = tx.execute(
        "UPDATE mail_drafts SET payload_json=?1, revision=?2, updated_at=?3 WHERE id=?4 AND account_id=?5 AND revision=?6",
        params![json, updated.revision, updated.updated_at, draft.id, draft.account_id, draft.revision],
    ).map_err(db_error)?;
    if count != 1 || load_draft(&tx, &draft.account_id, &draft.id)?.as_ref() != Some(&updated) {
        return Err(DRAFT_CONFLICT.into());
    }
    tx.commit().map_err(db_error)?;
    Ok(updated)
}

fn active_draft_sends() -> &'static Mutex<HashSet<String>> {
    static ACTIVE_DRAFTS: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
    ACTIVE_DRAFTS.get_or_init(|| Mutex::new(HashSet::new()))
}

struct ActiveDraftSend(String);

impl ActiveDraftSend {
    fn claim(draft_id: &str) -> Result<Self, String> {
        let mut active = active_draft_sends().lock().map_err(db_error)?;
        if !active.insert(draft_id.to_string()) {
            return Err("mail_draft_sending".into());
        }
        Ok(Self(draft_id.to_string()))
    }
}

impl Drop for ActiveDraftSend {
    fn drop(&mut self) {
        if let Ok(mut active) = active_draft_sends().lock() {
            active.remove(&self.0);
        }
    }
}
fn recipients(value:&str)->Result<Vec<String>,String>{
    if value.trim().is_empty(){return Ok(vec![]);}
    let items=value.split([',',';']).map(str::trim).filter(|item| !item.is_empty())
        .map(str::to_string).collect::<Vec<_>>();
    if items.iter().any(|s|!valid_email(s)){return Err("Uno degli indirizzi destinatari non è valido".into());}
    Ok(items)
}
#[derive(Debug,Deserialize)]
pub struct MailSendInput {
    pub account_id: String,
    pub draft_id: String,
    pub draft_revision: u32,
    pub confirm: bool,
    #[serde(default)]
    pub confirm_uncertain: bool,
    pub request_id: Option<String>,
}
fn load_outbound_attachments(paths:&[String])->Result<Vec<(String,Vec<u8>,ContentType)>,String>{
    if paths.len()>MAX_ATTACHMENTS{return Err("Massimo cinque allegati per messaggio".into());}
    let mut result=Vec::new();
    let mut seen=HashSet::new();
    let mut total=0u64;
    for path in paths{
        if !seen.insert(path){return Err("Allegati duplicati".into());}
        let file=Path::new(path);
        let meta=fs::symlink_metadata(file).map_err(|_|"Allegato non disponibile".to_string())?;
        if !meta.file_type().is_file() || meta.file_type().is_symlink() || meta.len()==0 || meta.len()>MAX_ATTACHMENT_BYTES as u64{
            return Err("Allegato non valido: consentiti file ordinari fino a 5 MiB".into());
        }
        total+=meta.len();
        if total>MAX_TOTAL_ATTACHMENT_BYTES as u64{return Err("Allegati troppo grandi (limite 15 MiB)".into());}
        let name=file.file_name().and_then(|s|s.to_str())
            .ok_or_else(||"Nome allegato non valido".to_string())?.to_string();
        if name.len()>180 || name.chars().any(|c|c.is_control() || ['/', '\\','<','>'].contains(&c)){
            return Err("Nome allegato non valido".into());
        }
        let bytes=fs::read(file).map_err(|_|"Allegato non leggibile".to_string())?;
        if bytes.len() as u64 != meta.len(){return Err("Allegato modificato durante la lettura".into());}
        let mime=match file.extension().and_then(|x|x.to_str()).unwrap_or("").to_ascii_lowercase().as_str(){
            "jpg"|"jpeg"=>"image/jpeg",
            "png"=>"image/png","webp"=>"image/webp","gif"=>"image/gif",
            "pdf"=>"application/pdf","txt"=>"text/plain","csv"=>"text/csv",
            "zip"=>"application/zip","docx"=>"application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            "xlsx"=>"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            "pptx"=>"application/vnd.openxmlformats-officedocument.presentationml.presentation",
            _=>"application/octet-stream"
        };
        let kind=mime.parse::<ContentType>().map_err(|_|"Tipo allegato non valido".to_string())?;
        result.push((name,bytes,kind));
    }
    Ok(result)
}

pub(crate) struct McpMailSendInput {
    pub account_id: String,
    pub to: String,
    pub cc: String,
    pub bcc: String,
    pub subject: String,
    pub body: String,
    pub in_reply_to: Option<String>,
    pub references: Option<String>,
}

type MailRecipients = (Vec<String>, Vec<String>, Vec<String>);
fn validated_recipients(to: &str, cc: &str, bcc: &str) -> Result<MailRecipients, String> {
    let (to, cc, bcc) = (recipients(to)?, recipients(cc)?, recipients(bcc)?);
    let all: Vec<_> = to.iter().chain(&cc).chain(&bcc).map(|address| address.to_ascii_lowercase()).collect();
    if all.is_empty() || all.len() > 10 || all.iter().collect::<HashSet<_>>().len() != all.len() {
        return Err("Indica da 1 a 10 destinatari, senza duplicati".into());
    }
    Ok((to, cc, bcc))
}

fn mcp_mail_recipients(input: &McpMailSendInput) -> Result<MailRecipients, String> {
    if !header_text(&input.subject, 255) || input.subject.trim().is_empty()
        || !safe_text(&input.body, 100_000) || input.body.trim().is_empty() {
        return Err("Oggetto e testo del messaggio sono obbligatori".into());
    }
    if input.in_reply_to.as_deref().is_some_and(|id| !valid_message_id(id))
        || input.references.as_deref().is_some_and(|references| {
            references.len() > 900 || references.split_whitespace().next().is_none()
                || references.chars().any(char::is_control)
                || references.split_whitespace().any(|id| !valid_message_id(id))
        }) {
        return Err("mail_invalid_thread".into());
    }
    validated_recipients(&input.to, &input.cc, &input.bcc)
}

pub(crate) fn validate_mail_send(input: &McpMailSendInput) -> Result<(), String> {
    mcp_mail_recipients(input).map(drop)
}

fn outgoing_message(
    account: &MailAccount,
    draft: &MailDraft,
    to: Vec<String>,
    cc: Vec<String>,
    bcc: Vec<String>,
    attachments: Vec<(String, Vec<u8>, ContentType)>,
) -> Result<Message, String> {
    let address = account.email.parse().map_err(|_| "Mittente non valido".to_string())?;
    let name = (!account.display_name.trim().is_empty()).then(|| account.display_name.clone());
    let mailbox = Mailbox::new(name, address);
    let mut builder = Message::builder().from(mailbox).subject(&draft.subject);
    if let Some(id) = &draft.in_reply_to { builder = builder.in_reply_to(id.clone()); }
    if !draft.references.is_empty() { builder = builder.references(draft.references.join(" ")); }
    for address in to { builder = builder.to(address.parse().map_err(|_| "Destinatario non valido".to_string())?); }
    for address in cc { builder = builder.cc(address.parse().map_err(|_| "Destinatario CC non valido".to_string())?); }
    for address in bcc { builder = builder.bcc(address.parse().map_err(|_| "Destinatario CCN non valido".to_string())?); }
    let body = SinglePart::builder()
        .header(ContentType::TEXT_PLAIN)
        .header(ContentTransferEncoding::QuotedPrintable)
        .body(draft.body.clone());
    if attachments.is_empty() {
        builder.singlepart(body)
    } else {
        let mut multipart = MultiPart::mixed().singlepart(body);
        for (name, bytes, content_type) in attachments {
            let encoded = Body::new_with_encoding(bytes, ContentTransferEncoding::Base64)
                .map_err(|_| "Impossibile preparare l'allegato".to_string())?;
            multipart = multipart.singlepart(Attachment::new(name).body(encoded, content_type));
        }
        builder.multipart(multipart)
    }.map_err(|_| "Impossibile preparare il messaggio".to_string())
}
const SMTP_CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
const SMTP_SEND_TIMEOUT: Duration = Duration::from_secs(60);

fn smtp_failure(error: &SmtpError, fallback: &str) -> String {
    let status = error.status().map(u16::from);
    let kind = match status {
        Some(530 | 534 | 535 | 538) => "mail_smtp_auth",
        Some(_) if error.is_transient() => "mail_smtp_temporary",
        Some(_) if error.is_permanent() => "mail_smtp_rejected",
        _ if error.is_tls() => "mail_smtp_tls",
        _ if error.is_client() && fallback == "mail_smtp_uncertain" => "mail_smtp_incompatible",
        _ => fallback,
    };
    match status {
        Some(code) => format!("{kind}:{code}"),
        None => kind.to_string(),
    }
}

fn connect_smtp(account: &MailAccount) -> Result<SmtpConnection, String> {
    let password = match key(&account.id, "smtp")?.get_password() {
        Ok(password) => password,
        Err(keyring::Error::NoEntry) => read_key(&account.id, "imap")?,
        Err(_) => return Err(credentials_error()),
    };
    let credentials = Credentials::new(account.smtp_username.clone(), password);
    let hello = ClientId::default();
    let tls = TlsParameters::new(account.smtp_host.clone()).map_err(|_| "mail_smtp_tls".to_string())?;
    let mut connection = SmtpConnection::connect(
        (account.smtp_host.as_str(), account.smtp_port),
        Some(SMTP_CONNECT_TIMEOUT),
        &hello,
        (account.smtp_port == 465).then_some(&tls),
        None,
    ).map_err(|error| smtp_failure(&error, "mail_smtp_connection"))?;
    if account.smtp_port == 587 {
        connection.starttls(&tls, &hello).map_err(|_| "mail_smtp_tls".to_string())?;
    }
    if !connection.is_encrypted() {
        return Err("mail_smtp_tls".into());
    }
    connection.auth(DEFAULT_MECHANISMS, &credentials).map_err(|error| {
        let fallback = if error.is_client() { "mail_smtp_auth" } else { "mail_smtp_connection" };
        smtp_failure(&error, fallback)
    })?;
    Ok(connection)
}

fn finish_smtp(connection: &mut SmtpConnection) {
    if connection.set_timeout(Some(Duration::from_secs(2))).is_ok() {
        connection.abort();
    }
}

fn submit_smtp(connection: &mut SmtpConnection, message: &Message) -> Result<Vec<u8>, String> {
    let raw = message.formatted();
    // A non-SMTP error during submission can mean the server's receipt was lost.
    // Never repeat the transaction automatically.
    connection.send(message.envelope(), &raw)
        .map_err(|error| smtp_failure(&error, "mail_smtp_uncertain"))?;
    Ok(raw)
}

#[derive(Clone, Copy, Debug, Serialize)]
#[serde(rename_all = "snake_case")]
enum SentCopy { Pending, Saved, NotSaved, NotConfigured }

#[derive(Clone, Serialize)]
struct MailSentCopy { request_id: String, status: SentCopy }

#[derive(Debug, Serialize)]
pub struct MailSendResult {
    pub delivery: &'static str,
    sent_copy: SentCopy,
    draft_cleanup_failed: bool,
}

#[derive(Debug, Serialize)]
pub(crate) struct McpMailSendResult {
    pub delivery: &'static str,
    pub sent_copy: &'static str,
}

/// Submit a request already claimed by the local MCP approval queue.
pub(crate) fn send_mail_for(app: &AppHandle, account: &MailAccount, input: McpMailSendInput) -> Result<McpMailSendResult, String> {
    let (to, cc, bcc) = mcp_mail_recipients(&input)?;
    let draft = MailDraft {
        id: String::new(), account_id: input.account_id, to: input.to, cc: input.cc, bcc: input.bcc,
        subject: input.subject, body: input.body, revision: 0, updated_at: String::new(),
        attachments: vec![], forwarded_attachments: vec![], in_reply_to: input.in_reply_to,
        references: input.references.as_deref().unwrap_or("").split_whitespace().map(str::to_string).collect(),
        source_preview_limited: false, delivery_uncertain: false,
    };
    let message = outgoing_message(account, &draft, to, cc, bcc, vec![])?;
    let archive_password = (!account.sent_folder.is_empty()).then(|| read_key(&account.id, "imap").ok()).flatten();
    let mut connection = connect_smtp(account)?;
    connection.set_timeout(Some(SMTP_SEND_TIMEOUT)).map_err(|_| "mail_smtp_connection".to_string())?;
    if account_by_id(&app.state::<Database>(), &account.id)?.updated_at != account.updated_at {
        return Err("mail_account_changed".into());
    }
    let raw = submit_smtp(&mut connection, &message)?;
    finish_smtp(&mut connection);
    let sent_copy = if account.sent_folder.is_empty() { "not_configured" }
        else if archive_password.is_some_and(|password| connect_imap(account, password).is_ok_and(|mut session|
            session.append_with_flags(&account.sent_folder, raw, &[imap::types::Flag::Seen]).is_ok())) { "saved" }
        else { "not_saved" };
    Ok(McpMailSendResult { delivery: "accepted", sent_copy })
}

fn draft_for_submission(conn: &Connection, input: &MailSendInput) -> Result<MailDraft, String> {
    let draft = load_draft(conn, &input.account_id, &input.draft_id)?
        .filter(|draft| draft.revision == input.draft_revision).ok_or_else(|| DRAFT_CONFLICT.to_string())?;
    if draft.delivery_uncertain && !input.confirm_uncertain {
        return Err("mail_verify_previous_send".into());
    }
    Ok(draft)
}

fn submit_prepared_draft(
    database: &Database, draft: &MailDraft, submit: impl FnOnce() -> Result<Vec<u8>, String>,
) -> Result<(Vec<u8>, bool), String> {
    // After this commit, a stopped process or a lost SMTP receipt leaves a recoverable draft
    // that requires explicit verification before another submission.
    let reservation = {
        let mut conn = database.conn.lock().map_err(db_error)?;
        update_delivery_flag(&mut conn, draft, true)?
    };
    match submit() {
        Ok(raw) => {
            let cleanup_failed = database.conn.lock().map_or(true, |mut conn| {
                delete_draft(&mut conn, &reservation.account_id, &reservation.id, reservation.revision).is_err()
            });
            Ok((raw, cleanup_failed))
        }
        Err(error) => {
            if error.split(':').next() != Some("mail_smtp_uncertain") {
                if let Ok(mut conn) = database.conn.lock() {
                    let _ = update_delivery_flag(&mut conn, &reservation, draft.delivery_uncertain);
                }
            }
            Err(error)
        }
    }
}

#[tauri::command]
pub async fn mail_send(app: AppHandle, db: State<'_, Database>, input: MailSendInput) -> Result<MailSendResult, String> {
    if !input.confirm{return Err("L'invio richiede una conferma esplicita".into());}
    let sending = ActiveDraftSend::claim(&input.draft_id)?;
    let account = account_by_id(&db, &input.account_id)?;
    let draft = {
        let conn = db.conn.lock().map_err(db_error)?;
        draft_for_submission(&conn, &input)?
    };
    if !header_text(&draft.subject,255)||draft.subject.trim().is_empty()
        || !safe_text(&draft.body,MAX_DRAFT_BODY)||draft.body.trim().is_empty(){
        return Err("Oggetto e testo del messaggio sono obbligatori".into());
    }
    let (to, cc, bcc) = validated_recipients(&draft.to, &draft.cc, &draft.bcc)?;
    if draft.attachments.len() + draft.forwarded_attachments.len() > MAX_ATTACHMENTS {
        return Err("mail_too_many_attachments".into());
    }
    if draft.in_reply_to.as_ref().is_some_and(|id| !valid_message_id(id))
        || draft.references.len() > 20 || draft.references.iter().any(|id| !valid_message_id(id))
        || draft.references.iter().map(|id| id.len() + 1).sum::<usize>() > 900 {
        return Err("mail_invalid_thread".into());
    }
    let request_id = match input.request_id {
        Some(id) if Uuid::parse_str(&id).is_ok() => id,
        Some(_) => return Err("ID invio non valido".into()),
        None => Uuid::new_v4().to_string(),
    };
    tauri::async_runtime::spawn_blocking(move|| {
        let _sending = sending;
        // Perform all local file checks before connecting or submitting SMTP DATA.
        let mut attachments=load_outbound_attachments(&draft.attachments)?;
        if !draft.forwarded_attachments.is_empty() {
            let forwarded = with_imap(&account, ImapUse::Attachment, |kept| {
                let mut result = Vec::new();
                for source in &draft.forwarded_attachments {
                    require_folder(&source.folder)?;
                    if source.uid == 0 || source.uid_validity == 0 {
                        return Err("mail_attachment_missing".to_string().into());
                    }
                    let metadata = fetch_message_metadata(&mut kept.session, &source.folder, source.uid, source.uid_validity)?;
                    let message = requested_message(&metadata, source.uid)?;
                    let (name, bytes, mime) = content::forward_attachment(
                        &mut kept.session, source.uid, message.size.unwrap_or_default(), message.bodystructure(), &source.part,
                    )?;
                    let kind = mime.parse::<ContentType>().unwrap_or_else(|_| ContentType::parse("application/octet-stream").expect("valid MIME type"));
                    result.push((name, bytes, kind));
                }
                Ok(result)
            })?;
            attachments.extend(forwarded);
        }
        if attachments.iter().map(|(_, bytes, _)| bytes.len()).sum::<usize>() > MAX_TOTAL_ATTACHMENT_BYTES {
            return Err("mail_forward_total_too_large".into());
        }
        let message = outgoing_message(&account, &draft, to, cc, bcc, attachments)?;
        // Use the IMAP credential from this send, even if the account is edited while filing the copy.
        let archive_password = (!account.sent_folder.is_empty())
            .then(|| read_key(&account.id, "imap").ok()).flatten();
        let mut connection = connect_smtp(&account)?;
        connection.set_timeout(Some(SMTP_SEND_TIMEOUT)).map_err(|_| "mail_smtp_connection".to_string())?;
        let database = app.state::<Database>();
        if account_by_id(&database, &account.id)?.updated_at != account.updated_at {
            return Err("mail_account_changed".into());
        }
        let (raw, draft_cleanup_failed) = submit_prepared_draft(&database, &draft, || submit_smtp(&mut connection, &message))?;
        drop(database);

        let sent_copy = if account.sent_folder.is_empty() { SentCopy::NotConfigured } else { SentCopy::Pending };
        // The final DATA reply is authoritative. QUIT and filing a copy can finish afterwards.
        tauri::async_runtime::spawn_blocking(move || {
            finish_smtp(&mut connection);
            if matches!(sent_copy, SentCopy::Pending) {
                // APPEND can have succeeded even if its acknowledgement was lost, so attempt it once.
                let saved = archive_password.is_some_and(|password| {
                    connect_imap(&account, password).is_ok_and(|mut session| {
                        session.append_with_flags(&account.sent_folder, raw, &[imap::types::Flag::Seen]).is_ok()
                    })
                });
                let status = if saved { SentCopy::Saved } else { SentCopy::NotSaved };
                let _ = app.emit("mail-sent-copy", MailSentCopy { request_id, status });
            }
        });
        Ok(MailSendResult { delivery: "accepted", sent_copy, draft_cleanup_failed })
    }).await.map_err(|_| "mail_smtp_uncertain".to_string())?
}
#[cfg(test)]
mod tests{
    use super::*;
    use std::{io::{self, BufRead, BufReader, Cursor}, net::TcpListener, thread};

    struct ImapReplies {
        replies: Cursor<Vec<u8>>,
        commands: Arc<Mutex<Vec<u8>>>,
    }

    impl Read for ImapReplies {
        fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> { self.replies.read(buf) }
    }
    impl Write for ImapReplies {
        fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
            self.commands.lock().unwrap().extend_from_slice(buf);
            Ok(buf.len())
        }
        fn flush(&mut self) -> io::Result<()> { Ok(()) }
    }

    fn imap_fixture(replies: &str) -> (Session<ImapReplies>, Arc<Mutex<Vec<u8>>>) {
        let commands = Arc::new(Mutex::new(Vec::new()));
        let replies = format!("* OK ready\r\na1 OK LOGIN completed\r\n{replies}").into_bytes();
        let mut client = imap::Client::new(ImapReplies { replies: Cursor::new(replies), commands: commands.clone() });
        client.read_greeting().unwrap();
        (client.login("tester", "fixture").ok().unwrap(), commands)
    }

    #[test]
    fn mcp_search_quotes_input_and_uses_read_only_uid_pagination(){
        use std::{io::{self,Cursor,Read,Write},sync::{Arc,Mutex}};
        let query:MailSearch=serde_json::from_value(serde_json::json!({"from":r#"Mario "Art""#,"subject":"catalogo","since":"2024-01-02","unread":true,"limit":2})).unwrap();
        let (search,utf8)=search_query(&query).unwrap();
        assert!(!utf8); assert!(search.contains("SINCE 02-Jan-2024 UNSEEN"));
        assert!(search.contains("\\\"Art\\\""));
        let bad:MailSearch=serde_json::from_value(serde_json::json!({"text":"x\r\nLOGOUT"})).unwrap();
        assert!(search_query(&bad).is_err());
        let unicode:MailSearch=serde_json::from_value(serde_json::json!({"text":"caffè"})).unwrap();
        assert!(search_query(&unicode).unwrap().1);
        let without_validity:MailSearch=serde_json::from_value(serde_json::json!({"before_uid":9})).unwrap();
        assert!(search_query(&without_validity).is_err());

        #[derive(Debug)] struct Mock{input:Cursor<Vec<u8>>,written:Arc<Mutex<Vec<u8>>>}
        impl Read for Mock{fn read(&mut self,buf:&mut[u8])->io::Result<usize>{self.input.read(buf)}}
        impl Write for Mock{fn write(&mut self,buf:&[u8])->io::Result<usize>{self.written.lock().unwrap().extend_from_slice(buf);Ok(buf.len())} fn flush(&mut self)->io::Result<()>{Ok(())}}
        let header="From: sender@example.org\r\nSubject: catalogo\r\n\r\n";
        let responses=format!("a1 OK logged in\r\n* 3 EXISTS\r\n* OK [UIDVALIDITY 44] valid\r\na2 OK [READ-ONLY] examined\r\n* SEARCH 5 7 9\r\na3 OK search\r\n* 3 FETCH (UID 9 FLAGS () RFC822.SIZE 60 RFC822.HEADER {{{}}}\r\n{})\r\n* 2 FETCH (UID 7 FLAGS () RFC822.SIZE 60 RFC822.HEADER {{{}}}\r\n{})\r\na4 OK fetched\r\n",header.len(),header,header.len(),header);
        let written=Arc::new(Mutex::new(Vec::new()));
        let mut session=imap::Client::new(Mock{input:Cursor::new(responses.into_bytes()),written:written.clone()}).login("test","test").unwrap();
        let page=search_in_session(&mut session,"INBOX",&query,&search).unwrap();
        assert_eq!(page.items.iter().map(|item|item.uid).collect::<Vec<_>>(),vec![9,7]);
        assert_eq!(page.next_before_uid,Some(7)); assert_eq!(page.uid_validity,44);
        let wire=String::from_utf8(written.lock().unwrap().clone()).unwrap();
        assert!(wire.contains("EXAMINE")&&wire.contains("UID SEARCH")&&wire.contains("UID FETCH"));
        assert!(!wire.contains("STORE"));
    }

    #[test]
    fn mcp_mail_listing_pages_old_messages_without_changing_flags(){
        use std::{io::{self,Cursor,Read,Write},sync::{Arc,Mutex}};
        #[derive(Debug)] struct Mock { input:Cursor<Vec<u8>>, written:Arc<Mutex<Vec<u8>>> }
        impl Read for Mock { fn read(&mut self,buf:&mut [u8])->io::Result<usize>{self.input.read(buf)} }
        impl Write for Mock {
            fn write(&mut self,buf:&[u8])->io::Result<usize>{self.written.lock().unwrap().extend_from_slice(buf);Ok(buf.len())}
            fn flush(&mut self)->io::Result<()>{Ok(())}
        }
        let response=b"a1 OK logged in\r\n* 100 EXISTS\r\n* OK [UIDVALIDITY 44] valid\r\na2 OK [READ-ONLY] examined\r\n* 59 FETCH (UID 59 FLAGS () RFC822.SIZE 12)\r\n* 60 FETCH (UID 60 FLAGS () RFC822.SIZE 12)\r\na3 OK fetched\r\n";
        let written=Arc::new(Mutex::new(Vec::new()));
        let client=imap::Client::new(Mock{input:Cursor::new(response.to_vec()),written:written.clone()});
        let mut session=client.login("test","test").unwrap();
        let page=list_page_in_session(&mut session,"INBOX",40,2,Some(44)).unwrap();
        assert_eq!(page.listing.uid_validity,44);
        assert_eq!(page.listing.items.iter().map(|m|m.uid).collect::<Vec<_>>(),[60,59]);
        assert_eq!(page.next_offset,Some(42));
        let commands=String::from_utf8(written.lock().unwrap().clone()).unwrap();
        assert!(commands.contains("EXAMINE \"INBOX\""),"{commands}");
        assert!(commands.contains("FETCH 59:60"),"{commands}");
        assert!(!commands.contains(" STORE "),"{commands}");
    }
    #[test] fn rejects_insecure_hosts_and_ports(){
        assert!(!valid_host("localhost"));assert!(!valid_host("127.0.0.1"));
        assert!(!valid_host("example.com\nINJECT"));assert!(valid_host("mail.example.com"));
        assert!(valid_email("hello@example.com"));assert!(!valid_email("hello@localhost"));
        assert!(!header_text("subject\r\nBcc:other@example.com",255));
    }
    #[test] fn folder_and_recipient_validation(){
        assert!(!valid_folder("INBOX\r\nDELETE"));
        assert!(valid_folder("INBOX/Sent"));
        assert!(recipients("x@example.com,y@example.com").is_ok());
        assert_eq!(recipients("x@example.com; y@example.com, ").unwrap(), ["x@example.com", "y@example.com"]);
        assert!(recipients("bad input").is_err());
        assert!(require_uid_validity(44,Some(44)).is_ok());
        assert!(require_uid_validity(44,Some(43)).is_err());
    }
    #[test]
    fn reply_uses_reply_to_and_keeps_a_safe_conversation_chain() {
        let raw = concat!(
            "From: \"Rossi, Ada\" <ada@example.test>\r\n",
            "Reply-To: Ufficio <ufficio@example.test>, support@example.test\r\n",
            "To: destinatario@example.test\r\n",
            "Message-ID: <message@example.test>\r\n",
            "References: <first@example.test> <previous@example.test>\r\n",
            "\r\n",
        );
        let (addresses, to, message_id, refs) = reply_metadata(raw.as_bytes());
        assert_eq!(addresses, ["ufficio@example.test", "support@example.test"]);
        assert_eq!(to, ["destinatario@example.test"]);
        assert_eq!(message_id.as_deref(), Some("<message@example.test>"));
        assert_eq!(refs, ["<first@example.test>", "<previous@example.test>", "<message@example.test>"]);
        assert!(!valid_message_id("<message@example.test>\r\nBcc: other@example.test"));
        assert!(!valid_message_id("<invalid>"));

        let (fallback, _, _, _) = reply_metadata(b"From: \"Rossi, Ada\" <ada@example.test>\r\n\r\n");
        assert_eq!(fallback, ["ada@example.test"]);
    }

    #[test]
    fn outgoing_reply_retains_thread_and_attachments_without_exposing_bcc() {
        let mut draft: MailDraft = serde_json::from_value(serde_json::json!({
            "id": "draft", "account_id": "account", "to": "ufficio@example.test",
            "cc": "", "bcc": "hidden@example.test", "subject": "Re: Catalogo", "body": "Testo della risposta",
            "revision": 1, "updated_at": "now", "attachments": []
        })).unwrap();
        assert!(draft.forwarded_attachments.is_empty());
        draft.in_reply_to = Some("<message@example.test>".into());
        draft.references = vec!["<first@example.test>".into(), "<message@example.test>".into()];
        let account = MailAccount {
            id:"account".into(), email:"studio@example.test".into(), display_name:"Studio".into(),
            imap_host:"imap.example.test".into(), imap_port:993, imap_username:"studio".into(),
            smtp_host:"smtp.example.test".into(), smtp_port:465, smtp_username:"studio".into(),
            sent_folder:String::new(), signature:String::new(), created_at:String::new(), updated_at:String::new(),
        };
        let email = outgoing_message(&account, &draft, recipients(&draft.to).unwrap(), vec![],
            recipients(&draft.bcc).unwrap(), vec![("catalogo.pdf".into(), b"pdf fixture".to_vec(),
            ContentType::parse("application/pdf").unwrap())]).unwrap();
        assert!(email.envelope().to().iter().any(|address| address.to_string() == "hidden@example.test"));
        let formatted = email.formatted();
        let parsed = mailparse::parse_mail(&formatted).unwrap();
        assert_eq!(parsed.headers.get_first_value("In-Reply-To").as_deref(), Some("<message@example.test>"));
        assert_eq!(parsed.headers.get_first_value("References").as_deref(),
            Some("<first@example.test> <message@example.test>"));
        assert!(parsed.headers.get_first_value("Bcc").is_none());
        assert_eq!(parsed.subparts[1].get_body_raw().unwrap(), b"pdf fixture");
    }

    #[test] fn drafts_enforce_length_limits(){
        let draft=MailDraftInput{id:None,account_id:"x".into(),to:"a@example.com".into(),
            cc:String::new(),bcc:String::new(),subject:"Hello".into(),body:"ok".into(),revision:None,attachments:vec![],
            forwarded_attachments: vec![], in_reply_to: None, references: vec![], source_preview_limited: false};
        assert!(validate_draft(&draft).is_ok());
    }

    #[test]
    fn inbox_status_reads_counters_from_the_status_response() {
        let (mut session, _) = imap_fixture(
            "* STATUS INBOX (MESSAGES 5000 UNSEEN 338 UIDVALIDITY 72 UIDNEXT 9012)\r\na2 OK STATUS completed\r\n"
        );
        let status = folder_status(&mut session, "INBOX", "(MESSAGES UNSEEN UIDVALIDITY UIDNEXT)").ok().unwrap();
        assert_eq!(status, [
            StatusAttribute::Messages(5000), StatusAttribute::Unseen(338),
            StatusAttribute::UidValidity(72), StatusAttribute::UidNext(9012),
        ]);
    }

    #[test]
    fn older_mail_uses_a_fresh_uid_anchor_and_bounds_the_fetch() {
        let (mut session, commands) = imap_fixture(concat!(
            "* 150 EXISTS\r\n* OK [UIDVALIDITY 72] valid\r\na2 OK [READ-ONLY] selected\r\n",
            "* 95 FETCH (UID 502)\r\na3 OK FETCH completed\r\n",
            "* 54 FETCH (UID 380 FLAGS ())\r\n* 94 FETCH (UID 501 FLAGS (\\Seen))\r\n",
            "* 95 FETCH (UID 502 FLAGS ())\r\na4 OK FETCH completed\r\n",
        ));
        let cursor = MailPageCursor { before_uid: 502, uid_validity: 72 };
        let page = list_in_session(&mut session, "INBOX", Some(&cursor)).map_err(String::from).unwrap();
        assert_eq!(page.exists, 150);
        assert!(page.has_older);
        assert_eq!(page.items.iter().map(|message| message.uid).collect::<Vec<_>>(), [501, 380]);
        let wire = commands.lock().unwrap();
        let commands = String::from_utf8_lossy(&wire);
        assert!(commands.contains("UID FETCH 502 (UID)"));
        assert!(commands.contains("FETCH 55:94 (UID FLAGS"));
    }

    #[test]
    fn older_mail_rejects_a_cursor_after_the_folder_is_recreated() {
        let (mut session, commands) = imap_fixture(
            "* 3 EXISTS\r\n* OK [UIDVALIDITY 91] valid\r\na2 OK [READ-ONLY] selected\r\n",
        );
        let cursor = MailPageCursor { before_uid: 35, uid_validity: 72 };
        let result = list_in_session(&mut session, "INBOX", Some(&cursor)).map_err(String::from);
        assert_eq!(result.unwrap_err(), "mail_history_changed");
        assert!(!String::from_utf8_lossy(&commands.lock().unwrap()).contains("FETCH"));
    }

    #[test]
    fn rejected_or_interrupted_submissions_leave_a_recoverable_local_draft() {
        let directory = tempfile::tempdir().unwrap();
        let db = crate::db::open(directory.path().to_path_buf()).unwrap();
        let account_id = Uuid::new_v4().to_string();
        let draft_id = Uuid::new_v4().to_string();
        let write_input = MailDraftInput {
            id: None,
            account_id: account_id.clone(),
            revision: None,
            to: "collector@example.test".into(),
            cc: String::new(),
            bcc: String::new(),
            subject: "Catalogo".into(),
            body: "Il testo rimane disponibile.".into(),
            attachments: vec!["catalogo.pdf".into()],
            forwarded_attachments: vec![],
            in_reply_to: None,
            references: vec![],
            source_preview_limited: false,
        };
        let draft = {
            let mut conn = db.conn.lock().unwrap();
            conn.execute(
                "INSERT INTO mail_accounts(id,email,config_json,created_at,updated_at) VALUES(?1,'studio@example.test','{}','now','now')",
                [&account_id],
            ).unwrap();
            save_draft(&mut conn, draft_id.clone(), write_input).unwrap()
        };
        let read = |database: &Database| {
            load_draft(&database.conn.lock().unwrap(), &account_id, &draft_id).unwrap().unwrap()
        };
        let rejection = submit_prepared_draft(&db, &draft, || {
            assert!(read(&db).delivery_uncertain, "attempt must be stored before SMTP");
            Err("mail_smtp_rejected:554".into())
        });
        assert_eq!(rejection.unwrap_err(), "mail_smtp_rejected:554");
        let after_rejection = read(&db);
        assert!(!after_rejection.delivery_uncertain);
        assert!(after_rejection.revision > draft.revision);

        assert_eq!(submit_prepared_draft(&db, &after_rejection, || Err("mail_smtp_uncertain".into())).unwrap_err(), "mail_smtp_uncertain");
        drop(db);
        let restored_db = crate::db::open(directory.path().to_path_buf()).unwrap();
        let recovered = read(&restored_db);
        assert!(recovered.delivery_uncertain);
        assert_eq!(recovered.body, draft.body);
        assert_eq!(recovered.attachments, draft.attachments);
        let input = MailSendInput {
            account_id, draft_id, draft_revision: recovered.revision, confirm: true,
            confirm_uncertain: false, request_id: None,
        };
        {
            let conn = restored_db.conn.lock().unwrap();
            assert_eq!(draft_for_submission(&conn, &input).unwrap_err(), "mail_verify_previous_send");
            let approved = MailSendInput { confirm_uncertain: true, ..input };
            assert_eq!(draft_for_submission(&conn, &approved).unwrap(), recovered);
        }
        let (raw, cleanup_failed) = submit_prepared_draft(&restored_db, &recovered, || Ok(b"accepted".to_vec())).unwrap();
        assert_eq!(raw, b"accepted");
        assert!(!cleanup_failed);
        assert!(load_draft(&restored_db.conn.lock().unwrap(), &recovered.account_id, &recovered.id).unwrap().is_none());
    }

    #[test]
    fn an_active_draft_operation_excludes_another_submission() {
        let id = Uuid::new_v4().to_string();
        let first = ActiveDraftSend::claim(&id).unwrap();
        assert!(ActiveDraftSend::claim(&id).is_err());
        drop(first);
        assert!(ActiveDraftSend::claim(&id).is_ok());
    }

    #[test]
    fn incomplete_status_falls_back_to_read_only_inbox_search() {
        let (mut session, commands) = imap_fixture(concat!(
            "* STATUS INBOX (MESSAGES 4)\r\na2 OK STATUS completed\r\n",
            "* 4 EXISTS\r\n* OK [UIDVALIDITY 72] valid\r\n* OK [UIDNEXT 88] next\r\na3 OK [READ-ONLY] selected\r\n",
            "* SEARCH 83 86\r\na4 OK SEARCH completed\r\n",
        ));
        let mut prefer_status = true;
        let snapshot = inbox_snapshot_in_session(&mut session, &mut prefer_status, None).ok().unwrap();
        assert_eq!((snapshot.exists, snapshot.unseen, snapshot.uid_next), (4, 2, 88));
        assert!(!prefer_status);
        assert!(String::from_utf8_lossy(&commands.lock().unwrap()).contains("UID SEARCH UNSEEN"));
    }

    #[test]
    fn marking_read_requires_a_response_for_the_requested_uid() {
        for (fetch, expected) in [
            ("* 1 FETCH (UID 88 FLAGS (\\Seen))\r\n", Ok(())),
            ("* 1 FETCH (UID 87 FLAGS (\\Seen))\r\n", Err("mail_message_missing")),
            ("* 1 FETCH (UID 88 FLAGS ())\r\n", Err("mail_seen_not_updated")),
        ] {
            let (mut session, _) = imap_fixture(&format!(
                "* 1 EXISTS\r\n* OK [UIDVALIDITY 72] valid\r\na2 OK [READ-WRITE] selected\r\n{fetch}a3 OK STORE completed\r\n",
            ));
            let result = set_seen_in_session(&mut session, "INBOX", 88, 72, true).map_err(String::from);
            assert_eq!(result.as_ref().map_err(String::as_str).copied(), expected);
        }
    }

    #[test]
    fn opens_html_and_inline_images_in_a_message_with_a_large_attachment() {
        fn literal(section: &str, body: &str) -> String {
            format!("BODY[{section}]<0> {{{}}}\r\n{body}", body.len())
        }
        let headers = "From: Sender <sender@example.test>\r\nSubject: Catalogo\r\n\r\n";
        let text = "Versione semplice";
        let html = "<table><tr><td>Versione HTML<img src='cid:LOGO@EXAMPLE.TEST'></td></tr></table>";
        let logo = "iVBORw0KGgo=";
        let text_header = "Content-Type: text/plain; charset=utf-8\r\n\r\n";
        let html_header = "Content-Type: text/html; charset=utf-8\r\n\r\n";
        let logo_header = "Content-Type: image/png\r\nContent-Transfer-Encoding: base64\r\n\r\n";
        let metadata = format!(concat!(
            "* 1 FETCH (UID 88 FLAGS () RFC822.SIZE 5000000 BODY[HEADER.FIELDS (FROM SUBJECT DATE)] {{{}}}\r\n{} ",
            "BODYSTRUCTURE (((\"TEXT\" \"PLAIN\" (\"CHARSET\" \"UTF-8\") NIL NIL \"7BIT\" {} 1)",
            "(\"TEXT\" \"HTML\" (\"CHARSET\" \"UTF-8\") NIL NIL \"7BIT\" {} 1) \"ALTERNATIVE\")",
            "(\"IMAGE\" \"PNG\" NIL \"<logo@example.test>\" NIL \"BASE64\" {} NIL (\"INLINE\" NIL))",
            "(\"APPLICATION\" \"PDF\" (\"NAME\" \"catalogo.pdf\") NIL NIL \"BASE64\" 4900000 NIL (\"ATTACHMENT\" (\"FILENAME\" \"catalogo.pdf\")))",
            " \"MIXED\"))\r\na3 OK FETCH completed\r\n",
        ), headers.len(), headers, text.len(), html.len(), logo.len());
        let bodies = format!("* 1 FETCH (UID 88 {} {} {} {})\r\na4 OK FETCH completed\r\n",
            literal("1.1.MIME", text_header), literal("1.1", text), literal("1.2.MIME", html_header), literal("1.2", html));
        let images = format!("* 1 FETCH (UID 88 {} {})\r\na5 OK FETCH completed\r\n",
            literal("2.MIME", logo_header), literal("2", logo));
        let (mut session, commands) = imap_fixture(&format!(concat!(
            "* 4 EXISTS\r\n* OK [UIDVALIDITY 72] valid\r\na2 OK [READ-ONLY] selected\r\n",
            "* 4 FETCH (UID 109 FLAGS (\\Seen) RFC822.SIZE 16)\r\n{}{}{}",
        ), metadata, bodies, images));
        let detail = read_message_in_session(&mut session, "INBOX", 88, 72)
            .map_err(String::from).unwrap();
        let result = serde_json::to_value(detail).unwrap();
        assert_eq!(result["header"]["uid"], 88);
        assert_eq!(result["header"]["subject"], "Catalogo");
        assert_eq!(result["body"], text);
        assert_eq!(result["html"], html);
        assert_eq!(result["attachment_count"], 1);
        assert_eq!(result["attachments"][0]["part"], serde_json::json!([3]));
        assert_eq!(result["attachments"][0]["name"], "catalogo.pdf");
        assert_eq!(result["inline_images"][0]["content_id"], "logo@example.test");
        assert_eq!(result["preview_limited"], false);
        let sent = commands.lock().unwrap();
        let wire = String::from_utf8_lossy(&sent);
        assert!(wire.contains("BODY.PEEK[1.2]") && wire.contains("BODY.PEEK[2]"));
        assert!(!wire.contains("BODY.PEEK[]") && !wire.contains("BODY.PEEK[3"));
    }

    #[test]
    fn saves_an_attachment_in_chunks_after_matching_the_message_and_section() {
        use base64::{engine::general_purpose::STANDARD, Engine};
        let expected = (0_u8..=250).cycle().take(210_000).collect::<Vec<_>>();
        let encoded = STANDARD.encode(&expected);
        let (first, last) = encoded.split_at(256 * 1024);
        let replies = format!(concat!(
            "* 1 EXISTS\r\n* OK [UIDVALIDITY 72] valid\r\na2 OK [READ-ONLY] selected\r\n",
            "* 1 FETCH (UID 88 RFC822.SIZE 5000000 BODYSTRUCTURE (",
            "(\"TEXT\" \"PLAIN\" NIL NIL NIL \"7BIT\" 12 1)",
            "(\"APPLICATION\" \"PDF\" (\"NAME\" \"Catalogo.pdf\") NIL NIL \"BASE64\" {} NIL (\"ATTACHMENT\" (\"FILENAME\" \"Catalogo.pdf\")))",
            " \"MIXED\"))\r\na3 OK FETCH completed\r\n",
            "* 1 FETCH (UID 88 BODY[2]<0> {{{}}}\r\n{})\r\na4 OK FETCH completed\r\n",
            "* 1 FETCH (UID 88 BODY[2]<262144> {{{}}}\r\n{})\r\na5 OK FETCH completed\r\n",
        ), encoded.len(), first.len(), first, last.len(), last);
        let (mut session, commands) = imap_fixture(&replies);
        let metadata = fetch_message_metadata(&mut session, "INBOX", 88, 72).ok().unwrap();
        let message = requested_message(&metadata, 88).ok().unwrap();
        let directory = tempfile::tempdir().unwrap();
        let archive = directory.path().join("archive");
        fs::create_dir(&archive).unwrap();
        let file = directory.path().join("Catalogo.pdf");
        content::save_attachment(&mut session, 88, message.size.unwrap(), message.bodystructure(), &[2], &archive, &file)
            .map_err(String::from).unwrap();
        assert_eq!(fs::read(&file).unwrap(), expected);
        let wire = commands.lock().unwrap();
        let sent = String::from_utf8_lossy(&wire);
        assert!(sent.contains("BODY.PEEK[2]<0.262144>"));
        assert!(sent.contains("BODY.PEEK[2]<262144."));
        assert!(!sent.contains("BODY.PEEK[]"));
        drop(wire);

        let (mut second, _) = imap_fixture(&replies);
        let metadata = fetch_message_metadata(&mut second, "INBOX", 88, 72).ok().unwrap();
        let message = requested_message(&metadata, 88).ok().unwrap();
        let (name, bytes, mime) = content::forward_attachment(
            &mut second, 88, message.size.unwrap(), message.bodystructure(), &[2],
        ).map_err(String::from).unwrap();
        assert_eq!(name, "Catalogo.pdf");
        assert_eq!(mime, "application/pdf");
        assert_eq!(bytes, expected);
    }

    #[test]
    fn imap_search_uses_the_folder_even_for_results_outside_the_recent_page() {
        let (mut session, commands) = imap_fixture(concat!(
            "* 160 EXISTS\r\n* OK [UIDVALIDITY 72] valid\r\na2 OK [READ-ONLY] selected\r\n",
            "a3 NO [BADCHARSET (US-ASCII)] UTF-8 is unavailable\r\n",
            "* SEARCH 501 3 28\r\na4 OK SEARCH completed\r\n",
            "* 2 FETCH (UID 3 FLAGS ())\r\n* 12 FETCH (UID 28 FLAGS (\\Seen))\r\na5 OK FETCH completed\r\n",
        ));
        let cursor = MailPageCursor { before_uid: 50, uid_validity: 72 };
        let result = search::page(&mut session, "INBOX", "Studio \"Rossi\"", Some(&cursor)).map_err(String::from).unwrap();
        assert_eq!(result.exists, 2);
        assert_eq!(result.items.iter().map(|message| message.uid).collect::<Vec<_>>(), [28, 3]);
        let wire = commands.lock().unwrap();
        let sent = String::from_utf8_lossy(&wire);
        assert!(sent.contains("UID SEARCH UID 1:49 OR FROM \"Studio \\\"Rossi\\\"\" SUBJECT \"Studio \\\"Rossi\\\"\""));
        assert!(!sent.contains("UID FETCH 501"));
    }

    #[test]
    fn imap_search_sends_non_ascii_terms_as_length_counted_literals() {
        let term = "Città di Roma";
        let (mut session, commands) = imap_fixture(concat!(
            "* 10 EXISTS\r\n* OK [UIDVALIDITY 72] valid\r\na2 OK [READ-ONLY] selected\r\n",
            "* CAPABILITY IMAP4rev1 LITERAL-\r\na3 OK CAPABILITY completed\r\n",
            "* SEARCH 21\r\na4 OK SEARCH completed\r\n",
            "* 1 FETCH (UID 21 FLAGS ())\r\na5 OK FETCH completed\r\n",
        ));
        let result = search::page(&mut session, "INBOX", term, None).map_err(String::from).unwrap();
        assert_eq!(result.items[0].uid, 21);
        let wire = commands.lock().unwrap();
        let sent = String::from_utf8_lossy(&wire);
        assert!(sent.contains(&format!("UID SEARCH CHARSET UTF-8 OR FROM {{{}+}}\r\n{term} SUBJECT {{{}+}}\r\n{term}", term.len(), term.len())));
    }

    #[test]
    fn decodes_single_part_html_with_and_without_bodystructure() {
        let body = "<strong>Saldo =E8 pronto</strong>";
        let mime = "Subject: Saldo\r\nContent-Type: text/html; charset=iso-8859-1\r\nContent-Transfer-Encoding: quoted-printable\r\n\r\n";
        for use_bodystructure in [true, false] {
            let reply = if use_bodystructure {
                format!(concat!(
                    "* 1 FETCH (UID 88 FLAGS () RFC822.SIZE {} ",
                    "BODYSTRUCTURE (\"TEXT\" \"HTML\" (\"CHARSET\" \"ISO-8859-1\") NIL NIL \"QUOTED-PRINTABLE\" {} 1))\r\n",
                    "a3 OK FETCH completed\r\n",
                    "* 1 FETCH (UID 88 BODY[HEADER]<0> {{{}}}\r\n{} BODY[TEXT]<0> {{{}}}\r\n{})\r\n",
                    "a4 OK FETCH completed\r\n",
                ), mime.len() + body.len(), body.len(), mime.len(), mime, body.len(), body)
            } else {
                format!(concat!(
                    "a3 BAD unsupported form\r\n* 1 FETCH (UID 88 FLAGS () RFC822.SIZE {})\r\na4 OK FETCH completed\r\n",
                    "* 1 FETCH (UID 88 BODY[]<0> {{{}}}\r\n{}{})\r\na5 OK FETCH completed\r\n",
                ), mime.len() + body.len(), mime.len() + body.len(), mime, body)
            };
            let (mut session, _) = imap_fixture(&format!(
                "* 1 EXISTS\r\n* OK [UIDVALIDITY 72] valid\r\na2 OK [READ-ONLY] selected\r\n{reply}",
            ));
            let rendered = read_message_in_session(&mut session, "INBOX", 88, 72).map_err(String::from).unwrap();
            let result = serde_json::to_value(rendered).unwrap();
            assert_eq!(result["html"], "<strong>Saldo è pronto</strong>");
            assert!(result["body"].as_str().unwrap().contains("Saldo è pronto"));
            assert_eq!(result["preview_limited"], false);
        }
    }

    #[test]
    fn browser_links_only_accept_web_urls_without_credentials() {
        assert!(mail_web_url("https://example.test/a?b=c#d").is_some());
        assert!(mail_web_url("file:///example").is_none());
        assert!(mail_web_url("https://user:pass@example.test").is_none());
        assert!(mail_web_url("data:text/plain,example").is_none());
    }

    #[test]
    fn smtp_distinguishes_acceptance_refusal_and_a_lost_receipt() {
        let message = Message::builder()
            .from("sender@example.test".parse().unwrap())
            .to("recipient@example.test".parse().unwrap())
            .subject("Test message")
            .body("Preview".to_string()).unwrap();

        for (reply, expected) in [
            ("250 message queued\r\n", Ok(())),
            ("451 temporarily unavailable\r\n", Err("mail_smtp_temporary:451")),
            ("554 message refused\r\n", Err("mail_smtp_rejected:554")),
            ("", Err("mail_smtp_uncertain")),
        ] {
            let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
            let address = listener.local_addr().unwrap();
            let server = thread::spawn(move || {
                let (mut socket, _) = listener.accept().unwrap();
                socket.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
                let mut reader = BufReader::new(socket.try_clone().unwrap());
                socket.write_all(b"220 fixture ready\r\n").unwrap();
                for (command, response) in [
                    ("EHLO ", "250 fixture\r\n"),
                    ("MAIL FROM:", "250 sender ok\r\n"),
                    ("RCPT TO:", "250 recipient ok\r\n"),
                    ("DATA", "354 start mail input\r\n"),
                ] {
                    let mut line = String::new();
                    reader.read_line(&mut line).unwrap();
                    assert!(line.starts_with(command), "{line:?}");
                    socket.write_all(response.as_bytes()).unwrap();
                }
                loop {
                    let mut line = Vec::new();
                    assert_ne!(reader.read_until(b'\n', &mut line).unwrap(), 0);
                    if line == b".\r\n" { break; }
                }
                socket.write_all(reply.as_bytes()).unwrap();
                // Close without answering QUIT, including after an acknowledged send.
            });
            let mut connection = SmtpConnection::connect(
                address, Some(Duration::from_secs(2)), &ClientId::default(), None, None,
            ).unwrap();
            let result = submit_smtp(&mut connection, &message).map(|_| ());
            finish_smtp(&mut connection);
            server.join().unwrap();
            assert_eq!(result.as_ref().map_err(String::as_str).copied(), expected);
        }
    }
}


#[cfg(test)]
mod folder_tests {
    use super::*;

    #[test]
    fn folder_names_are_decoded_and_shown_without_technical_prefixes() {
        assert_eq!(imap_utf7_decode("Posta &AOk-"), "Posta é");
        assert_eq!(imap_utf7_decode("Caf&AOk-s &- co"), "Cafés & co");
        assert_eq!(imap_utf7_decode("&2D3eAA-"), "\u{1F600}", "surrogate pairs");
        assert_eq!(imap_utf7_decode("Sent"), "Sent");
        assert_eq!(imap_utf7_decode("rotto &AOk"), "rotto &AOk", "an unterminated sequence is left as it is");
        assert_eq!(folder_display("INBOX.Sent", Some(".")), "Sent");
        assert_eq!(folder_display("INBOX/Clienti/Roma", Some("/")), "Clienti / Roma");
        assert_eq!(folder_display("[Gmail]/Sent Mail", Some("/")), "Sent Mail");
        assert_eq!(folder_display("INBOX", Some("/")), "INBOX");
        assert_eq!(folder_display("&AMk-l&AOk-ments envoy&AOk-s", None), "Éléments envoyés");
    }

    #[test]
    fn roles_come_from_special_use_flags_then_from_names() {
        let none: Vec<String> = vec![];
        assert_eq!(folder_role("INBOX", "INBOX", &none), "inbox");
        assert_eq!(folder_role("X", "Qualunque", &["\\Sent".into()]), "sent", "flags win over names");
        assert_eq!(folder_role("X", "Bozze", &["\\HasNoChildren".into(), "\\Drafts".into()]), "drafts");
        for (display, role) in [("Sent", "sent"), ("Posta inviata", "sent"), ("Elementi inviati", "sent"), ("Bozze", "drafts"), ("Drafts", "drafts"),
            ("Cestino", "trash"), ("Trash", "trash"), ("Deleted Items", "trash"), ("Spam", "junk"), ("Posta indesiderata", "junk"),
            ("Archivio", "archive"), ("Archive", "archive"), ("Clienti", "other"), ("Binario", "other")] {
            assert_eq!(folder_role("INBOX.X", display, &none), role, "{display}");
        }
    }

    #[test]
    fn only_one_mailbox_can_be_connected() {
        assert!(one_mailbox_only(0, true).is_ok(), "the first mailbox");
        assert!(one_mailbox_only(1, false).is_ok(), "editing the connected mailbox");
        let refused = one_mailbox_only(1, true).unwrap_err();
        assert!(refused.contains("una sola casella"), "{refused}");
    }

    #[test]
    fn only_unread_mail_that_arrived_since_the_last_check_is_new() {
        assert!(fresh_unseen(None, 7, &[1, 2, 3]).is_empty(), "the first check only sets the baseline");
        assert!(fresh_unseen(Some((7, 10)), 8, &[11, 12]).is_empty(), "a renumbered mailbox never notifies");
        assert_eq!(fresh_unseen(Some((7, 10)), 7, &[3, 9, 10, 12, 11]), vec![12, 11, 10], "old unread mail is not new; newest first");
        assert_eq!(fresh_unseen(Some((7, 10)), 7, &(10..30).collect::<Vec<_>>()).len(), 5, "a burst is capped");
        assert!(fresh_unseen(Some((7, 10)), 7, &[]).is_empty());
    }

    #[test]
    fn the_sender_is_shown_by_name_when_there_is_one() {
        assert_eq!(sender_name("\"Ada Lovelace\" <ada@example.org>"), "Ada Lovelace");
        assert_eq!(sender_name("Ada <ada@example.org>"), "Ada");
        assert_eq!(sender_name("<ada@example.org>"), "ada@example.org");
        assert_eq!(sender_name("ada@example.org"), "ada@example.org");
        assert_eq!(sender_name(""), "");
    }
}
