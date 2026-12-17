use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

use crate::error::{AppError, AppResult};

const KEY: &str = "gh_artifacts_settings";

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct GhArtifactsSettings {
    pub enabled: bool,
}

pub fn get(conn: &Connection) -> GhArtifactsSettings {
    conn.query_row("SELECT value FROM meta WHERE key = ?1", params![KEY], |r| {
        r.get::<_, String>(0)
    })
    .optional()
    .ok()
    .flatten()
    .and_then(|v| serde_json::from_str(&v).ok())
    .unwrap_or_default()
}

pub fn set(conn: &Connection, s: GhArtifactsSettings) -> AppResult<GhArtifactsSettings> {
    conn.execute(
        "INSERT INTO meta (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        params![KEY, serde_json::to_string(&s).unwrap_or_default()],
    )?;
    Ok(s)
}

pub fn enabled(conn: &Connection) -> bool {
    get(conn).enabled
}

pub fn ensure_enabled(conn: &Connection) -> AppResult<()> {
    if enabled(conn) {
        Ok(())
    } else {
        Err(AppError::Other(
            "GitHub PR artifacts are turned off (Settings → GitHub PR artifacts)".into(),
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn off_by_default_and_round_trips() {
        let c = Connection::open_in_memory().unwrap();
        crate::db::migrate(&c).unwrap();
        assert!(!enabled(&c));
        assert!(ensure_enabled(&c).is_err());
        set(&c, GhArtifactsSettings { enabled: true }).unwrap();
        assert!(enabled(&c));
        assert!(ensure_enabled(&c).is_ok());
    }
}
