use std::time::Duration;

use rusqlite::Connection;
use tauri::{AppHandle, Emitter, Manager};

use crate::db::Db;

pub const DB_CHANGED_EXTERNALLY_EVENT: &str = "db-changed-externally";

const TICK: Duration = Duration::from_secs(1);

fn data_version(conn: &Connection) -> Option<i64> {
    conn.query_row("PRAGMA data_version", [], |r| r.get(0)).ok()
}

fn changed(conn: &Connection, last: &mut Option<i64>) -> bool {
    let Some(v) = data_version(conn) else {
        return false;
    };
    let moved = last.is_some_and(|prev| prev != v);
    *last = Some(v);
    moved
}

pub fn start(app: AppHandle) {
    std::thread::Builder::new()
        .name("db-watch".into())
        .spawn(move || {
            let mut last = None;
            loop {
                std::thread::sleep(TICK);
                let db = app.state::<Db>();
                let Ok(conn) = db.0.try_lock() else {
                    continue;
                };
                let moved = changed(&conn, &mut last);
                drop(conn);
                if moved {
                    log::debug!(target: "db_watch", "external write detected");
                    let _ = app.emit(DB_CHANGED_EXTERNALLY_EVENT, ());
                }
            }
        })
        .expect("spawn db-watch thread");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_writes_from_other_connections_count() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("app.db");
        let app = crate::db::open(&path).unwrap();
        let other = crate::db::open(&path).unwrap();
        app.execute_batch("CREATE TABLE t (x INTEGER)").unwrap();

        let mut last = None;
        assert!(!changed(&app, &mut last));

        app.execute("INSERT INTO t VALUES (1)", []).unwrap();
        assert!(!changed(&app, &mut last));

        other.execute("INSERT INTO t VALUES (2)", []).unwrap();
        assert!(changed(&app, &mut last));
        assert!(!changed(&app, &mut last));
    }
}
