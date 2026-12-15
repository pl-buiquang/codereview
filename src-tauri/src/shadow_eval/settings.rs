use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::json;

use crate::ai::profiles::{self, AiProfileInput};
use crate::error::{AppError, AppResult};

const KEY: &str = "shadow_eval_settings";
pub const DEFAULT_MODEL: &str = "gpt-6.3-astra";
pub const SHADOW_PROFILE_NAME: &str = "Shadow (Codex)";
pub const DEFAULT_ROUTINES: &[&str] = &["issue_plan", "issue_implement", "address-small-issue"];

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct ShadowEvalSettings {
    pub enabled: bool,
    pub shadow_profile_id: Option<i64>,
    pub shadow_model: String,
    pub oracle_a_profile_id: Option<i64>,
    pub oracle_b_profile_id: Option<i64>,
    pub merger: String,
    pub routine_keys: Vec<String>,
}

impl Default for ShadowEvalSettings {
    fn default() -> Self {
        Self {
            enabled: false,
            shadow_profile_id: None,
            shadow_model: String::new(),
            oracle_a_profile_id: None,
            oracle_b_profile_id: None,
            merger: "a".into(),
            routine_keys: DEFAULT_ROUTINES.iter().map(|k| k.to_string()).collect(),
        }
    }
}

pub fn get(conn: &Connection) -> ShadowEvalSettings {
    conn.query_row("SELECT value FROM meta WHERE key = ?1", params![KEY], |r| {
        r.get::<_, String>(0)
    })
    .optional()
    .ok()
    .flatten()
    .and_then(|v| serde_json::from_str(&v).ok())
    .unwrap_or_default()
}

pub fn set(conn: &mut Connection, mut s: ShadowEvalSettings) -> AppResult<ShadowEvalSettings> {
    if !matches!(s.merger.as_str(), "a" | "b") {
        return Err(AppError::Other("the merger is oracle `a` or `b`".into()));
    }
    s.shadow_model = s.shadow_model.trim().to_string();
    s.routine_keys.retain(|k| !k.trim().is_empty());
    s.routine_keys.dedup();
    for id in [
        s.shadow_profile_id,
        s.oracle_a_profile_id,
        s.oracle_b_profile_id,
    ]
    .into_iter()
    .flatten()
    {
        let p = profiles::get(conn, id)?
            .ok_or_else(|| AppError::Other(format!("profile {id} not found")))?;
        if p.host_id.is_some() {
            return Err(AppError::Other(format!(
                "profile “{}” runs on a remote host: shadow evaluation runs on this machine",
                p.name
            )));
        }
    }
    if s.enabled && s.shadow_profile_id.is_none() {
        s.shadow_profile_id = Some(ensure_shadow_profile(conn)?);
    }
    conn.execute(
        "INSERT INTO meta (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        params![KEY, serde_json::to_string(&s).unwrap_or_default()],
    )?;
    Ok(s)
}

pub fn ensure_shadow_profile(conn: &mut Connection) -> AppResult<i64> {
    if let Some(p) = profiles::list(conn)?
        .into_iter()
        .find(|p| p.name == SHADOW_PROFILE_NAME && p.harness == "codex" && p.host_id.is_none())
    {
        return Ok(p.id);
    }
    let created = profiles::save(
        conn,
        AiProfileInput {
            id: None,
            name: SHADOW_PROFILE_NAME.into(),
            harness: "codex".into(),
            model: DEFAULT_MODEL.into(),
            settings: json!({ "allow_full": true }),
            host_id: None,
            is_default: false,
        },
    )?;
    Ok(created.id)
}

pub fn is_selected(s: &ShadowEvalSettings, routine_key: &str) -> bool {
    s.enabled && s.routine_keys.iter().any(|k| k == routine_key)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn conn() -> Connection {
        let mut c = Connection::open_in_memory().unwrap();
        crate::db::migrate(&c).unwrap();
        profiles::save(
            &mut c,
            AiProfileInput {
                id: None,
                name: "Claude".into(),
                harness: "claude".into(),
                model: String::new(),
                settings: json!({}),
                host_id: None,
                is_default: true,
            },
        )
        .unwrap();
        c
    }

    #[test]
    fn defaults_are_off_with_the_three_issue_routines() {
        let c = conn();
        let s = get(&c);
        assert!(!s.enabled);
        assert_eq!(s.merger, "a");
        assert_eq!(s.routine_keys, DEFAULT_ROUTINES);
        assert!(!is_selected(&s, "issue_plan"));
    }

    #[test]
    fn enabling_creates_one_codex_shadow_profile_with_full_access() {
        let mut c = conn();
        let on = ShadowEvalSettings {
            enabled: true,
            ..Default::default()
        };
        let saved = set(&mut c, on.clone()).unwrap();
        let id = saved.shadow_profile_id.unwrap();
        let p = profiles::get(&c, id).unwrap().unwrap();
        assert_eq!(p.harness, "codex");
        assert_eq!(p.model, DEFAULT_MODEL);
        assert_eq!(p.settings["allow_full"], json!(true));
        let again = set(&mut c, on).unwrap();
        assert_eq!(again.shadow_profile_id, Some(id));
        assert_eq!(get(&c), again);
        assert!(is_selected(&again, "issue_implement"));
        assert!(!is_selected(&again, "babysit"));
    }

    #[test]
    fn a_bad_merger_or_missing_profile_is_refused() {
        let mut c = conn();
        let bad = ShadowEvalSettings {
            merger: "c".into(),
            ..Default::default()
        };
        assert!(set(&mut c, bad).is_err());
        let missing = ShadowEvalSettings {
            oracle_a_profile_id: Some(999),
            ..Default::default()
        };
        assert!(set(&mut c, missing).is_err());
    }
}
