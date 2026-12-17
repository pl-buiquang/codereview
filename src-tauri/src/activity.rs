use std::fs::{File, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

use serde::Serialize;
use serde_json::{Map, Value};

const ENABLED_FILE: &str = "activity-enabled";
const DIR_NAME: &str = "activity";

pub struct ActivityLog {
    dir: PathBuf,
    flag_file: PathBuf,
    enabled: AtomicBool,
    session: String,
    file: Mutex<Option<(String, File)>>,
}

#[derive(Serialize)]
pub struct ActivityStatus {
    pub enabled: bool,
    pub dir: String,
    pub bytes: u64,
}

fn month_of(ts: jiff::Timestamp) -> String {
    ts.strftime("%Y-%m").to_string()
}

impl ActivityLog {
    pub fn new(app_data: &Path) -> Self {
        let flag_file = app_data.join(ENABLED_FILE);
        let enabled = std::fs::read_to_string(&flag_file)
            .map(|s| s.trim() == "1")
            .unwrap_or(false);
        let session = format!(
            "{:x}-{:x}",
            crate::clock::millis(crate::clock::now()),
            std::process::id()
        );
        ActivityLog {
            dir: app_data.join(DIR_NAME),
            flag_file,
            enabled: AtomicBool::new(enabled),
            session,
            file: Mutex::new(None),
        }
    }

    pub fn enabled(&self) -> bool {
        self.enabled.load(Ordering::Relaxed)
    }

    pub fn set_enabled(&self, enabled: bool) -> std::io::Result<bool> {
        if self.enabled.swap(enabled, Ordering::Relaxed) == enabled {
            return Ok(false);
        }
        std::fs::write(&self.flag_file, if enabled { "1" } else { "0" })?;
        if !enabled {
            if let Ok(mut file) = self.file.lock() {
                *file = None;
            }
        }
        Ok(true)
    }

    pub fn record(&self, kind: &str, fields: Value) {
        let mut event = match fields {
            Value::Object(map) => map,
            _ => Map::new(),
        };
        event.insert("kind".into(), Value::String(kind.into()));
        self.record_all(vec![Value::Object(event)]);
    }

    pub fn record_all(&self, events: Vec<Value>) {
        if !self.enabled() || events.is_empty() {
            return;
        }
        let now = crate::clock::now();
        let month = month_of(now);
        let Ok(mut slot) = self.file.lock() else {
            return;
        };
        if slot.as_ref().map(|(m, _)| m != &month).unwrap_or(true) {
            *slot = self.open(&month).ok().map(|f| (month.clone(), f));
        }
        let Some((_, file)) = slot.as_mut() else {
            return;
        };
        let ts = crate::clock::rfc3339(now);
        let mut buf = String::new();
        for event in events {
            let Value::Object(fields) = event else {
                continue;
            };
            let mut line = Map::new();
            line.insert(
                "ts".into(),
                fields
                    .get("ts")
                    .cloned()
                    .unwrap_or_else(|| Value::String(ts.clone())),
            );
            line.insert("session".into(), Value::String(self.session.clone()));
            for (k, v) in fields {
                if k != "ts" && k != "session" {
                    line.insert(k, v);
                }
            }
            if let Ok(text) = serde_json::to_string(&Value::Object(line)) {
                buf.push_str(&text);
                buf.push('\n');
            }
        }
        let _ = file.write_all(buf.as_bytes());
    }

    fn open(&self, month: &str) -> std::io::Result<File> {
        std::fs::create_dir_all(&self.dir)?;
        OpenOptions::new()
            .create(true)
            .append(true)
            .open(self.dir.join(format!("{month}.jsonl")))
    }

    pub fn status(&self) -> ActivityStatus {
        let bytes = std::fs::read_dir(&self.dir)
            .map(|entries| {
                entries
                    .flatten()
                    .filter_map(|e| e.metadata().ok())
                    .map(|m| m.len())
                    .sum()
            })
            .unwrap_or(0);
        ActivityStatus {
            enabled: self.enabled(),
            dir: self.dir.display().to_string(),
            bytes,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use tempfile::TempDir;

    fn lines(dir: &TempDir) -> Vec<Value> {
        let month = month_of(crate::clock::now());
        let path = dir.path().join(DIR_NAME).join(format!("{month}.jsonl"));
        std::fs::read_to_string(path)
            .unwrap_or_default()
            .lines()
            .map(|l| serde_json::from_str(l).unwrap())
            .collect()
    }

    #[test]
    fn writes_nothing_until_enabled() {
        let dir = TempDir::new().unwrap();
        let log = ActivityLog::new(dir.path());
        log.record("app_start", json!({}));
        assert!(lines(&dir).is_empty());
        assert!(!dir.path().join(DIR_NAME).exists());
    }

    #[test]
    fn appends_events_to_the_month_file_with_session_and_ts() {
        let dir = TempDir::new().unwrap();
        let log = ActivityLog::new(dir.path());
        log.set_enabled(true).unwrap();
        log.record("app_start", json!({ "version": "1.2.3" }));
        log.record_all(vec![
            json!({ "kind": "view", "tab": "home", "ts": "2026-12-01T10:00:00Z", "session": "spoofed" }),
            json!("not an object"),
        ]);
        let got = lines(&dir);
        assert_eq!(got.len(), 2);
        assert_eq!(got[0]["kind"], "app_start");
        assert_eq!(got[0]["version"], "1.2.3");
        assert!(got[0]["ts"].as_str().unwrap().ends_with("+00:00"));
        assert_eq!(got[1]["ts"], "2026-12-01T10:00:00Z");
        assert_eq!(got[1]["session"], got[0]["session"]);
        assert_eq!(got[1]["tab"], "home");
    }

    #[test]
    fn the_switch_survives_a_restart_and_stops_writes() {
        let dir = TempDir::new().unwrap();
        assert!(ActivityLog::new(dir.path()).set_enabled(true).unwrap());
        let log = ActivityLog::new(dir.path());
        assert!(log.enabled());
        assert!(!log.set_enabled(true).unwrap());
        log.record("a", json!({}));
        log.set_enabled(false).unwrap();
        log.record("b", json!({}));
        assert_eq!(lines(&dir).len(), 1);
        assert!(!ActivityLog::new(dir.path()).enabled());
        assert_eq!(
            log.status().bytes,
            std::fs::metadata(
                dir.path()
                    .join(DIR_NAME)
                    .join(format!("{}.jsonl", month_of(crate::clock::now())))
            )
            .unwrap()
            .len()
        );
    }
}
