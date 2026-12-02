//! Opt-in migration rehearsal against a separate, consistent SQLite backup.
//! The live archive must never be supplied to the application under test.
use rusqlite::{types::ValueRef, Connection};
use sha2::{Digest, Sha256};

fn quoted(identifier: &str) -> String {
    format!("\"{}\"", identifier.replace('"', "\"\""))
}

fn table_digest(conn: &Connection, table: &str, columns: &[String]) -> (usize, Vec<u8>) {
    let sql = format!("SELECT {} FROM {}", columns.iter().map(|name| quoted(name)).collect::<Vec<_>>().join(","), quoted(table));
    let mut statement = conn.prepare(&sql).unwrap();
    let mut rows = statement.query([]).unwrap();
    let mut fingerprints = Vec::new();
    while let Some(row) = rows.next().unwrap() {
        let mut hash = Sha256::new();
        for index in 0..columns.len() {
            let (kind, bytes) = match row.get_ref(index).unwrap() {
                ValueRef::Null => (0u8, Vec::new()),
                ValueRef::Integer(value) => (1, value.to_le_bytes().to_vec()),
                ValueRef::Real(value) => (2, value.to_bits().to_le_bytes().to_vec()),
                ValueRef::Text(value) => (3, value.to_vec()),
                ValueRef::Blob(value) => (4, value.to_vec()),
            };
            hash.update([kind]);
            hash.update((bytes.len() as u64).to_le_bytes());
            hash.update(bytes);
        }
        fingerprints.push(hash.finalize().to_vec());
    }
    fingerprints.sort_unstable();
    let mut hash = Sha256::new();
    for row in &fingerprints { hash.update(row); }
    (fingerprints.len(), hash.finalize().to_vec())
}

#[test]
#[ignore = "requires REPERTICA_RELEASE_SNAPSHOT: a disposable, consistent SQLite backup, never the live archive"]
fn migrates_snapshot_without_changing_existing_data() {
    let source = std::env::var_os("REPERTICA_RELEASE_SNAPSHOT").expect("snapshot path missing");
    let source = std::path::Path::new(&source);
    assert!(source.is_file(), "snapshot must be a SQLite file");
    let temporary = tempfile::tempdir().unwrap();
    std::fs::copy(source, temporary.path().join("repertica.sqlite")).unwrap();
    let before = Connection::open(temporary.path().join("repertica.sqlite")).unwrap();
    let schema: i64 = before.pragma_query_value(None, "user_version", |r| r.get(0)).unwrap();
    assert!(schema <= repertica_studio_lib::db::SCHEMA_VERSION, "archive schema is newer than release");
    let tables = {
        let mut query = before.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").unwrap();
        let list = query.query_map([], |row| row.get::<_, String>(0)).unwrap().collect::<Result<Vec<_>, _>>().unwrap();
        list
    };
    let snapshots: Vec<_> = tables.into_iter().map(|table| {
        let mut query = before.prepare(&format!("PRAGMA table_info({})", quoted(&table))).unwrap();
        let columns = query.query_map([], |row| row.get::<_, String>(1)).unwrap().collect::<Result<Vec<_>, _>>().unwrap();
        let digest = table_digest(&before, &table, &columns);
        (table, columns, digest)
    }).collect();
    drop(before);
    let db = repertica_studio_lib::db::open(temporary.path().to_path_buf()).unwrap();
    let after = db.conn.lock().unwrap();
    assert_eq!(after.pragma_query_value(None, "user_version", |r| r.get::<_, i64>(0)).unwrap(), repertica_studio_lib::db::SCHEMA_VERSION);
    assert_eq!(after.query_row("PRAGMA integrity_check", [], |r| r.get::<_, String>(0)).unwrap(), "ok");
    assert!(after.prepare("PRAGMA foreign_key_check").unwrap().query([]).unwrap().next().unwrap().is_none());
    for (table, columns, digest) in snapshots {
        assert_eq!(table_digest(&after, &table, &columns), digest, "existing records changed in table {table}");
    }
}
