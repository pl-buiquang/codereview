use serde::Serialize;
use tauri::State;

use crate::db::Db;
use crate::error::AppResult;
use crate::routines;
use crate::shadow_eval::{self, settings, ShadowEval};

#[tauri::command]
pub fn shadow_eval_list(limit: Option<i64>, db: State<Db>) -> AppResult<Vec<ShadowEval>> {
    shadow_eval::list(&db.0.lock().unwrap(), limit.unwrap_or(200))
}

#[tauri::command]
pub fn shadow_eval_get(id: i64, db: State<Db>) -> AppResult<ShadowEval> {
    shadow_eval::get(&db.0.lock().unwrap(), id)
}

#[tauri::command]
pub fn shadow_eval_delete(id: i64, db: State<Db>) -> AppResult<()> {
    shadow_eval::delete(&db.0.lock().unwrap(), id)
}

#[derive(Serialize)]
pub struct EligibleRoutine {
    pub key: String,
    pub name: String,
}

#[derive(Serialize)]
pub struct ShadowEvalConfig {
    pub settings: settings::ShadowEvalSettings,
    pub routines: Vec<EligibleRoutine>,
    pub scratch_root: String,
}

#[tauri::command]
pub fn shadow_eval_settings_get(db: State<Db>) -> AppResult<ShadowEvalConfig> {
    let conn = db.0.lock().unwrap();
    Ok(ShadowEvalConfig {
        settings: settings::get(&conn),
        routines: routines::list(&conn)?
            .into_iter()
            .filter(shadow_eval::eligible)
            .map(|r| EligibleRoutine {
                key: r.key,
                name: r.name,
            })
            .collect(),
        scratch_root: shadow_eval::scratch_root()?.display().to_string(),
    })
}

#[tauri::command]
pub fn shadow_eval_settings_set(
    settings: settings::ShadowEvalSettings,
    db: State<Db>,
) -> AppResult<settings::ShadowEvalSettings> {
    settings::set(&mut db.0.lock().unwrap(), settings)
}
