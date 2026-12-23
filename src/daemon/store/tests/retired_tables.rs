//! Databases holding tables the daemon no longer reads.

use rusqlite::Connection;

use super::Store;

#[test]
fn a_database_with_the_planner_config_opens_and_keeps_it() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("warpforge.db");
    let old = Connection::open(&path).unwrap();
    old.execute_batch(
        r#"CREATE TABLE orchestrator_config (
               id INTEGER PRIMARY KEY CHECK (id = 1),
               config_json TEXT NOT NULL
           );
           INSERT INTO orchestrator_config VALUES (1, '{"planner_agent":"codex"}');"#,
    )
    .unwrap();
    drop(old);

    let store = Store::open_at(&path).unwrap();
    assert!(store.load_tasks().unwrap().is_empty());
    drop(store);

    let kept: String = Connection::open(&path)
        .unwrap()
        .query_row("SELECT config_json FROM orchestrator_config", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(kept, r#"{"planner_agent":"codex"}"#);
}
