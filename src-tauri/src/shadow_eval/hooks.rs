use rusqlite::params;
use tauri::{AppHandle, Manager};

use super::{
    cancel_for_run, on_run_finished, record_task, review_request, EvalHost, ShadowPrep, ROLE_SHADOW,
};
use crate::ai::profiles;
use crate::commands::chat::new_session_id;
use crate::db::DbPath;
use crate::error::AppResult;
use crate::routines::handlers;
use crate::routines::manager::{self, build_prepared, RoutineManager, RoutineRun};
use crate::routines::Routine;
use crate::run_engine::{Finished, Prepared};

type Prepare = Result<Option<Prepared>, String>;

pub fn prepare(
    app: &AppHandle,
    run: &RoutineRun,
    routine: &Routine,
    stopped: &dyn Fn() -> bool,
    normal: impl FnOnce() -> Prepare,
) -> Prepare {
    match run.eval_role.as_deref() {
        None => {
            let out = normal()?;
            if let Some(p) = &out {
                record_task(&app.db().lock().unwrap(), run, &p.system_prompt, &p.prompt);
            }
            Ok(out)
        }
        Some(ROLE_SHADOW) => {
            let shadow = {
                let conn = app.db().lock().unwrap();
                ShadowPrep::load(&conn, run).map_err(|e| e.to_string())?
            }
            .ok_or("the shadow run lost its evaluation")?;
            match normal()? {
                Some(p) => shadow
                    .adapt(app, run, routine, p)
                    .map(Some)
                    .map_err(|e| e.to_string()),
                None => Ok(None),
            }
        }
        Some(_) => review(app, run, routine, stopped).map_err(|e| e.to_string()),
    }
}

impl ShadowPrep {
    fn adapt(
        &self,
        app: &AppHandle,
        run: &RoutineRun,
        routine: &Routine,
        p: Prepared,
    ) -> AppResult<Prepared> {
        let pairs = {
            let conn = app.db().lock().unwrap();
            self.replacements(&p.cwd, &manager::routine_settings(&conn))
        };
        let system = super::apply(&p.system_prompt, &pairs);
        let prompt = super::apply(&p.prompt, &pairs);
        let (harness, settings, model) = {
            let conn = app.db().lock().unwrap();
            let resolved = profiles::resolve_routine(&conn, self.profile_id);
            conn.execute(
                "UPDATE routine_run SET harness = ?1 WHERE id = ?2",
                params![resolved.harness.id(), run.id],
            )?;
            (
                resolved.harness,
                resolved.settings.clone(),
                resolved.model_for(&run.model),
            )
        };
        let mut shadow = build_prepared(
            harness,
            harness.settings_args(&settings),
            routine,
            &handlers::Prep::default(),
            self.cwd(),
            model,
            p.session_id,
            system,
            prompt,
            &app.state::<DbPath>().0,
            handlers::usage_tag(routine, run, harness.id()),
        );
        self.harden(&mut shadow)?;
        Ok(shadow)
    }
}

fn review(
    app: &AppHandle,
    run: &RoutineRun,
    routine: &Routine,
    stopped: &dyn Fn() -> bool,
) -> AppResult<Option<Prepared>> {
    let (req, resolved) = {
        let conn = app.db().lock().unwrap();
        let req = review_request(&conn, run)?
            .ok_or_else(|| crate::error::AppError::Other("not an evaluation review run".into()))?;
        let resolved = profiles::resolve(&conn, &[req.profile_id]);
        conn.execute(
            "UPDATE routine_run SET harness = ?1 WHERE id = ?2",
            params![resolved.harness.id(), run.id],
        )?;
        (req, resolved)
    };
    if stopped() {
        return Ok(None);
    }
    let harness = resolved.harness;
    let mut prepared = build_prepared(
        harness,
        harness.settings_args(&resolved.settings),
        routine,
        &handlers::Prep::default(),
        req.cwd,
        resolved.model_for(&run.model),
        new_session_id(),
        String::new(),
        req.prompt,
        &app.state::<DbPath>().0,
        handlers::usage_tag(routine, run, harness.id()),
    );
    prepared.access = crate::ai::Access::ReadOnly;
    log::info!(target: "shadow_eval", "run {}: starting {} ({})", run.id, routine.key, run.eval_role.as_deref().unwrap_or(""));
    Ok(Some(prepared))
}

pub fn finished(app: &AppHandle, run: Option<&RoutineRun>, fin: &Finished) -> bool {
    let Some(run) = run else { return false };
    let settled = manager::get_run(&app.db().lock().unwrap(), run.id);
    if let Ok(settled) = settled {
        on_run_finished(app, &settled, fin);
    }
    run.eval_role.is_some()
}

pub fn stop(app: &AppHandle, run_id: i64) -> Vec<i64> {
    cancel_for_run(app, run_id)
}

pub fn launch_run(
    app: &AppHandle,
    routine: &Routine,
    primary: &RoutineRun,
    model: &str,
    eval_id: i64,
    role: &str,
) -> AppResult<i64> {
    let id = {
        let conn = app.db().lock().unwrap();
        conn.execute(
            "INSERT INTO routine_run
               (routine_id, context_type, context_key, context_label, context_json, status, note, model, queued_at, eval_id, eval_role)
             VALUES (?1, ?2, ?3, ?4, ?5, 'queued', ?6, ?7, ?8, ?9, ?10)",
            params![
                routine.id,
                primary.context_type,
                primary.context_key,
                primary.context_label,
                serde_json::to_string(&primary.context).unwrap_or_default(),
                if role == ROLE_SHADOW { primary.note.as_str() } else { "" },
                model,
                crate::clock::now_rfc3339(),
                eval_id,
                role
            ],
        )?;
        conn.last_insert_rowid()
    };
    app.state::<RoutineManager>().submit(app, id);
    Ok(id)
}
