//! End-to-end check of `repertica-studio --mcp`: the real executable, real pipes, no window.
use serde_json::{json, Value};
use std::{
    io::{BufRead, BufReader, Write},
    process::{Command, Stdio},
};

fn archive() -> tempfile::TempDir {
    let dir = tempfile::tempdir().unwrap();
    let db = repertica_studio_lib::db::open(dir.path().to_path_buf()).unwrap();
    db.conn.lock().unwrap().execute_batch(
        "INSERT INTO artworks(id,code,title,status,created_at,updated_at)
         VALUES('a','OP-1','Prima opera','available','t','t');",
    ).unwrap();
    drop(db);
    dir
}

#[test]
fn executable_speaks_mcp_over_stdio_and_stops_when_input_closes() {
    let dir = archive();
    let mut child = Command::new(env!("CARGO_BIN_EXE_repertica-studio"))
        .args(["--mcp", "--data-dir"])
        .arg(dir.path())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    let mut stdin = child.stdin.take().unwrap();
    let mut stdout = BufReader::new(child.stdout.take().unwrap());
    let mut ask = |request: Value| -> Value {
        writeln!(stdin, "{request}").unwrap();
        stdin.flush().unwrap();
        let mut line = String::new();
        stdout.read_line(&mut line).unwrap();
        serde_json::from_str(&line).unwrap_or_else(|_| panic!("not JSON: {line:?}"))
    };
    let init = ask(json!({"jsonrpc": "2.0", "id": 1, "method": "initialize",
        "params": {"protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name": "test", "version": "0"}}}));
    assert_eq!(init["result"]["serverInfo"]["name"], "repertica-studio");
    let found = ask(json!({"jsonrpc": "2.0", "id": 2, "method": "tools/call",
        "params": {"name": "search_artworks", "arguments": {"query": "prima"}}}));
    let text = found["result"]["content"][0]["text"].as_str().unwrap();
    assert!(text.contains("OP-1"), "{text}");
    drop(ask);
    drop(stdin); // closing stdin ends the session
    let status = child.wait().unwrap();
    assert!(status.success());
}

#[test]
fn missing_archive_is_a_clear_startup_error_not_a_hang() {
    let empty = tempfile::tempdir().unwrap();
    let output = Command::new(env!("CARGO_BIN_EXE_repertica-studio"))
        .args(["--mcp", "--data-dir"])
        .arg(empty.path())
        .stdin(Stdio::null())
        .output()
        .unwrap();
    assert_eq!(output.status.code(), Some(1));
    assert!(String::from_utf8_lossy(&output.stderr).contains("Nessun archivio"));
    assert!(output.stdout.is_empty(), "stdout is reserved for protocol messages");
}

#[test]
fn permission_changes_notify_initialized_clients_without_restarting(){
    let dir=archive();
    let control=rusqlite::Connection::open(dir.path().join("mcp-control.sqlite")).unwrap();
    control.execute_batch("CREATE TABLE permissions(singleton INTEGER PRIMARY KEY,mode TEXT,allow_artworks INTEGER,
        allow_collectors INTEGER,allow_contacts INTEGER,allow_sales INTEGER,allow_certificates INTEGER,allow_photos INTEGER);
        INSERT INTO permissions VALUES(1,'review',0,0,0,0,0,0);").unwrap();
    let mut child=Command::new(env!("CARGO_BIN_EXE_repertica-studio")).args(["--mcp","--data-dir"]).arg(dir.path())
        .stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().unwrap();
    let mut stdin=child.stdin.take().unwrap();
    let mut stdout=BufReader::new(child.stdout.take().unwrap());
    writeln!(stdin,"{}",json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18"}})).unwrap(); stdin.flush().unwrap();
    let mut line=String::new(); stdout.read_line(&mut line).unwrap();
    assert_eq!(serde_json::from_str::<Value>(&line).unwrap()["result"]["capabilities"]["tools"]["listChanged"],true);
    writeln!(stdin,"{}",json!({"jsonrpc":"2.0","method":"notifications/initialized"})).unwrap();
    writeln!(stdin,"{}",json!({"jsonrpc":"2.0","id":2,"method":"ping"})).unwrap(); stdin.flush().unwrap();
    line.clear();stdout.read_line(&mut line).unwrap();assert_eq!(serde_json::from_str::<Value>(&line).unwrap()["id"],2);
    control.execute("UPDATE permissions SET allow_artworks=1 WHERE singleton=1",[]).unwrap();
    let (send,recv)=std::sync::mpsc::channel();
    let reader=std::thread::spawn(move||{let mut line=String::new(); let result=stdout.read_line(&mut line).map(|_|line);let _=send.send(result);});
    let notification=recv.recv_timeout(std::time::Duration::from_secs(8));
    if notification.is_err(){let _=child.kill();}
    let line=notification.expect("permission change notification missing").unwrap();
    assert_eq!(serde_json::from_str::<Value>(&line).unwrap()["method"],"notifications/tools/list_changed");
    drop(stdin);assert!(child.wait().unwrap().success());reader.join().unwrap();
}

#[test]
fn enabled_write_requests_use_the_queue_and_revocation_applies_to_the_same_session() {
    let dir = archive();
    let control = rusqlite::Connection::open(dir.path().join("mcp-control.sqlite")).unwrap();
    control.execute_batch("CREATE TABLE permissions(singleton INTEGER PRIMARY KEY,mode TEXT,allow_artworks INTEGER,
        allow_collectors INTEGER,allow_contacts INTEGER,allow_sales INTEGER,allow_certificates INTEGER,allow_photos INTEGER);
        INSERT INTO permissions VALUES(1,'review',1,0,0,0,0,0);
        CREATE TABLE requests(id TEXT PRIMARY KEY,request_key TEXT UNIQUE,operation TEXT,target_id TEXT,expected_revision TEXT,
        changes_json TEXT,submitted_mode TEXT,status TEXT,result_json TEXT,error TEXT,created_at TEXT,updated_at TEXT);").unwrap();
    let mut child = Command::new(env!("CARGO_BIN_EXE_repertica-studio"))
        .args(["--mcp", "--data-dir"]).arg(dir.path())
        .stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().unwrap();
    let mut stdin = child.stdin.take().unwrap();
    let mut stdout = BufReader::new(child.stdout.take().unwrap());
    let mut ask = |request: Value| -> Value {
        writeln!(stdin, "{request}").unwrap();
        stdin.flush().unwrap();
        let mut line = String::new();
        stdout.read_line(&mut line).unwrap();
        serde_json::from_str(&line).unwrap()
    };
    let tools = ask(json!({"jsonrpc":"2.0","id":1,"method":"tools/list"}));
    assert!(tools["result"]["tools"].as_array().unwrap().iter().any(|t|t["name"]=="create_artwork_request"));
    let queued = ask(json!({"jsonrpc":"2.0","id":2,"method":"tools/call","params":{
        "name":"create_artwork_request","arguments":{"request_key":"stdio-one","changes":{"title":"Da approvare"}}}}));
    let body: Value = serde_json::from_str(queued["result"]["content"][0]["text"].as_str().unwrap()).unwrap();
    assert_eq!(body["status"],"pending");
    let archive=rusqlite::Connection::open(dir.path().join("repertica.sqlite")).unwrap();
    assert_eq!(archive.query_row("SELECT count(*) FROM artworks",[],|r|r.get::<_,i64>(0)).unwrap(),1);
    assert_eq!(control.query_row("SELECT count(*) FROM requests",[],|r|r.get::<_,i64>(0)).unwrap(),1);
    control.execute("UPDATE permissions SET mode='read_only' WHERE singleton=1",[]).unwrap();
    let denied = ask(json!({"jsonrpc":"2.0","id":3,"method":"tools/call","params":{
        "name":"create_artwork_request","arguments":{"request_key":"stdio-two","changes":{"title":"Negata"}}}}));
    assert_eq!(denied["result"]["isError"],true);
    assert_eq!(control.query_row("SELECT count(*) FROM requests",[],|r|r.get::<_,i64>(0)).unwrap(),1);
    drop(ask);
    drop(stdin);
    assert!(child.wait().unwrap().success());
}

#[test]
fn email_tools_use_the_configured_queue_and_revocation_without_sending() {
    let dir=archive();
    let archive=rusqlite::Connection::open(dir.path().join("repertica.sqlite")).unwrap();
    let account=json!({"id":"mail-1","email":"sender@example.org","display_name":"Artist",
        "imap_host":"imap.example.org","imap_port":993,"imap_username":"user",
        "smtp_host":"smtp.example.org","smtp_port":465,"smtp_username":"user",
        "sent_folder":"Sent","signature":"","created_at":"t","updated_at":"rev1"});
    archive.execute("INSERT INTO mail_accounts(id,email,config_json,created_at,updated_at) VALUES('mail-1','sender@example.org',?1,'t','rev1')",[account.to_string()]).unwrap();
    let control=rusqlite::Connection::open(dir.path().join("mcp-control.sqlite")).unwrap();
    control.execute_batch("CREATE TABLE permissions(singleton INTEGER PRIMARY KEY,mode TEXT,allow_artworks INTEGER,
        allow_collectors INTEGER,allow_contacts INTEGER,allow_sales INTEGER,allow_certificates INTEGER,allow_photos INTEGER);
        INSERT INTO permissions VALUES(1,'review',0,0,0,0,0,0);
        CREATE TABLE mail_permissions(singleton INTEGER PRIMARY KEY,allow_read INTEGER,allow_send INTEGER);
        INSERT INTO mail_permissions VALUES(1,1,1);
        CREATE TABLE requests(id TEXT PRIMARY KEY,request_key TEXT UNIQUE,operation TEXT,target_id TEXT,expected_revision TEXT,
            changes_json TEXT,submitted_mode TEXT,status TEXT,result_json TEXT,error TEXT,created_at TEXT,updated_at TEXT);
        CREATE TABLE mail_requests(id TEXT PRIMARY KEY,request_key TEXT UNIQUE,account_id TEXT,account_revision TEXT,payload_hash TEXT,
            payload_json TEXT,status TEXT,result_json TEXT,error TEXT,created_at TEXT,updated_at TEXT);").unwrap();
    let mut child=Command::new(env!("CARGO_BIN_EXE_repertica-studio")).args(["--mcp","--data-dir"]).arg(dir.path())
        .stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().unwrap();
    let mut stdin=child.stdin.take().unwrap();let mut stdout=BufReader::new(child.stdout.take().unwrap());
    let mut ask=|request:Value|->Value{writeln!(stdin,"{request}").unwrap();stdin.flush().unwrap();let mut line=String::new();
        stdout.read_line(&mut line).unwrap();serde_json::from_str(&line).unwrap()};
    let tools=ask(json!({"jsonrpc":"2.0","id":1,"method":"tools/list"}));
    let names=tools["result"]["tools"].as_array().unwrap().iter().map(|t|t["name"].as_str().unwrap()).collect::<Vec<_>>();
    assert!(names.contains(&"read_mail_message")&&names.contains(&"send_mail_request"));
    let queued=ask(json!({"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"send_mail_request","arguments":{
        "request_key":"email-stdio","account_id":"mail-1","expected_revision":"rev1",
        "message":{"to":"recipient@example.org","subject":"Saluto","body":"Ciao"}}}}));
    let body:Value=serde_json::from_str(queued["result"]["content"][0]["text"].as_str().unwrap()).unwrap();
    assert_eq!(body["status"],"pending");
    assert_eq!(control.query_row("SELECT count(*) FROM mail_requests WHERE status='pending'",[],|r|r.get::<_,i64>(0)).unwrap(),1);
    control.execute("UPDATE mail_permissions SET allow_read=0,allow_send=0 WHERE singleton=1",[]).unwrap();
    let denied=ask(json!({"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"send_mail_request","arguments":{
        "request_key":"denied","account_id":"mail-1","expected_revision":"rev1","message":{"to":"recipient@example.org","subject":"S","body":"B"}}}}));
    assert_eq!(denied["result"]["isError"],true);
    let read=ask(json!({"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"read_mail_message","arguments":{
        "account_id":"mail-1","folder":"INBOX","uid":1,"uid_validity":1}}}));
    assert_eq!(read["result"]["isError"],true);
    drop(ask);drop(stdin);assert!(child.wait().unwrap().success());
}
