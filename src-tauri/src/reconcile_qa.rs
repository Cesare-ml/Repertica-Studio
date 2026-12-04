#![cfg(test)]
use rusqlite::Connection;
use std::path::Path;

fn quote(name: &str) -> String { format!("\"{}\"", name.replace('"', "\"\"")) }
fn list(conn: &Connection, sql: &str) -> Vec<String> {
    let mut stmt = conn.prepare(sql).unwrap();
    stmt.query_map([], |r| r.get(0)).unwrap().collect::<Result<_,_>>().unwrap()
}

fn exercise(dir: &Path, seed: &Connection, classified: bool) {
    seed.execute_batch("INSERT INTO artworks(id,code,title,depth_cm,created_at,updated_at)
        VALUES('A','QA01','Opera',4.5,'created','original');
        INSERT INTO artwork_translations(artwork_id,language,title) VALUES('A','fr','Oeuvre');
        INSERT INTO collectors(id,name,created_at,updated_at) VALUES('C','Cliente','created','original');
        INSERT INTO sales(id,artwork_id,collector_id,amount_cents,sold_at,created_at)
        VALUES('S','A','C',12300,'2026-11-10','created');").unwrap();
    let flags: i64=seed.query_row("SELECT count(*) FROM pragma_table_info('artworks') WHERE name='is_sculpture'", [], |r|r.get(0)).unwrap();
    assert_eq!(flags, classified as i64);
    if classified { seed.execute("UPDATE artworks SET is_sculpture=1", []).unwrap(); }
    let before=dir.parent().unwrap().join("before-reconcile.sqlite");
    seed.execute("VACUUM INTO ?1",[before.to_str().unwrap()]).unwrap();
    let reopened=crate::db::open(dir.into()).unwrap();
    let db=reopened.conn.lock().unwrap();
    db.execute("ATTACH DATABASE ?1 AS before",[before.to_str().unwrap()]).unwrap();
    assert_eq!(db.query_row("PRAGMA user_version",[],|r|r.get::<_,i64>(0)).unwrap(),30);
    assert_eq!(db.query_row("PRAGMA integrity_check",[],|r|r.get::<_,String>(0)).unwrap(),"ok");
    assert_eq!(db.query_row("SELECT count(*) FROM pragma_foreign_key_check",[],|r|r.get::<_,i64>(0)).unwrap(),0);
    assert_eq!(db.query_row("SELECT is_sculpture FROM artworks WHERE id='A'",[],|r|r.get::<_,bool>(0)).unwrap(),classified);
    let tables=list(&db,"SELECT name FROM before.sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name");
    assert_eq!(tables,list(&db,"SELECT name FROM main.sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name"));
    for name in tables {
        let table=quote(&name);
        let literal=name.replace('\'', "''");
        let old=list(&db,&format!("SELECT name FROM pragma_table_info('{literal}', 'before') ORDER BY cid"));
        let current=list(&db,&format!("SELECT name FROM pragma_table_info('{literal}', 'main') ORDER BY cid"));
        let mut expected=old.clone();
        if !classified && name=="artworks" { expected.push("is_sculpture".into()); }
        assert_eq!(current,expected,"{name}");
        let columns=old.iter().map(|x|quote(x)).collect::<Vec<_>>().join(",");
        for (l,r) in [("main","before"),("before","main")] {
            let sql=format!("SELECT count(*) FROM (SELECT {columns}, count(*) FROM {l}.{table} GROUP BY {columns} EXCEPT SELECT {columns}, count(*) FROM {r}.{table} GROUP BY {columns})");
            assert_eq!(db.query_row(&sql,[],|row|row.get::<_,i64>(0)).unwrap(),0,"{name} {l}");
        }
    }
}

#[test]
fn exact_v0_1_23_initializer_and_main_203_initializer_upgrade_losslessly() {
    let d=tempfile::tempdir().unwrap(); let p=d.path().join("release");
    let released=crate::released_0_1_23_db::open(p.clone()).unwrap();
    exercise(&p, &released.conn.lock().unwrap(), false);

    let d=tempfile::tempdir().unwrap(); let p=d.path().join("main");
    let main=crate::merged_203_db::open(p.clone()).unwrap();
    exercise(&p, &main.conn.lock().unwrap(), true);
}
