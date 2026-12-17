use tauri::State;

use crate::db::models::BoardMetaRow;
use crate::db::{Db, DbPath};
use crate::error::{AppError, AppResult};
use crate::gh_artifacts::{self, settings, PrArtifact};

#[tauri::command]
pub fn gh_artifacts_settings_get(db: State<Db>) -> AppResult<settings::GhArtifactsSettings> {
    Ok(settings::get(&db.0.lock().unwrap()))
}

#[tauri::command]
pub fn gh_artifacts_settings_set(
    settings: settings::GhArtifactsSettings,
    db: State<Db>,
) -> AppResult<settings::GhArtifactsSettings> {
    settings::set(&db.0.lock().unwrap(), settings)
}

#[tauri::command]
pub fn pr_artifacts_list(
    owner: String,
    name: String,
    number: i64,
    db: State<Db>,
) -> AppResult<Vec<PrArtifact>> {
    let conn = db.0.lock().unwrap();
    if !settings::enabled(&conn) {
        return Ok(Vec::new());
    }
    gh_artifacts::read_pr(&conn, &owner, &name, number)
}

#[tauri::command(async)]
pub fn pr_artifacts_refresh(
    owner: String,
    name: String,
    number: i64,
    force: bool,
    db: State<'_, Db>,
) -> AppResult<Vec<PrArtifact>> {
    gh_artifacts::refresh_pr(&db, &owner, &name, number, force)
}

fn meta_row(db: &Db, id: i64) -> AppResult<BoardMetaRow> {
    db.0.lock()
        .unwrap()
        .query_row(
            "SELECT * FROM board_meta WHERE id = ?1",
            rusqlite::params![id],
            BoardMetaRow::from_row,
        )
        .map_err(AppError::from)
}

#[tauri::command(async)]
pub fn board_meta_set_artifact_sync(
    id: i64,
    enabled: bool,
    db: State<'_, Db>,
) -> AppResult<BoardMetaRow> {
    gh_artifacts::set_sync(&db.0.lock().unwrap(), id, enabled)?;
    if enabled {
        let pushed = gh_artifacts::push_flagged(&db, Some(id), false)?;
        gh_artifacts::refetch(&db, &pushed)?;
    }
    meta_row(&db, id)
}

#[tauri::command(async)]
pub fn board_meta_push_artifact(id: i64, db: State<'_, Db>) -> AppResult<BoardMetaRow> {
    settings::ensure_enabled(&db.0.lock().unwrap())?;
    let pushed = gh_artifacts::push_flagged(&db, Some(id), true)?;
    gh_artifacts::refetch(&db, &pushed)?;
    meta_row(&db, id)
}

#[tauri::command(async)]
pub fn explainer_publish(
    review_id: i64,
    db: State<'_, Db>,
    db_path: State<'_, DbPath>,
) -> AppResult<Vec<String>> {
    gh_artifacts::publish_explainer(&db, &crate::explainer::db_stem(&db_path.0), review_id)
}
