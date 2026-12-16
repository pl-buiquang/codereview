pub mod adapter;
pub mod assets;
pub mod hooks;
pub mod settings;

use std::path::{Path, PathBuf};
use std::sync::Mutex;

use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_notification::NotificationExt;

use crate::db::Db;
use crate::error::{AppError, AppResult};
use crate::routines::context::{self, ContextRef, WORKTREES_ROOT};
use crate::routines::manager::{self, RoutineRun};
use crate::routines::{self, Routine};
use crate::run_engine::Finished;
use crate::run_usage::RunUsage;

use adapter::{Collected, Layout};

pub const EVENT: &str = "shadow-eval-updated";
pub const ORACLE_KEY: &str = "eval_oracle";
pub const MERGE_KEY: &str = "eval_merge";
pub const ROLE_SHADOW: &str = "shadow";
pub const ROLE_ORACLE_A: &str = "oracle_a";
pub const ROLE_ORACLE_B: &str = "oracle_b";
pub const ROLE_MERGE: &str = "merge";
const ROLE_PRIMARY: &str = "primary";
const TERMINAL: &[&str] = &["done", "failed", "cancelled"];

static ADVANCE: Mutex<()> = Mutex::new(());

pub trait EvalHost {
    fn db(&self) -> &Mutex<Connection>;
    fn emit(&self, id: i64, status: &str);
    fn launch(
        &self,
        routine: &Routine,
        primary: &RoutineRun,
        eval_id: i64,
        role: &str,
    ) -> AppResult<i64>;
    fn notify(&self, title: &str, body: &str);
}

impl EvalHost for AppHandle {
    fn db(&self) -> &Mutex<Connection> {
        &self.state::<Db>().inner().0
    }

    fn emit(&self, id: i64, status: &str) {
        let _ = Emitter::emit(
            self,
            EVENT,
            serde_json::json!({ "id": id, "status": status }),
        );
    }

    fn launch(
        &self,
        routine: &Routine,
        primary: &RoutineRun,
        eval_id: i64,
        role: &str,
    ) -> AppResult<i64> {
        let model = if role == ROLE_SHADOW {
            get(&self.db().lock().unwrap(), eval_id)?.shadow_model
        } else {
            String::new()
        };
        hooks::launch_run(self, routine, primary, &model, eval_id, role)
    }

    fn notify(&self, title: &str, body: &str) {
        let _ = self.notification().builder().title(title).body(body).show();
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct EvalRunRef {
    pub role: String,
    pub run_id: i64,
    pub status: String,
    pub harness: String,
    pub model: String,
    pub cost_usd: f64,
    pub started_at: Option<String>,
    pub ended_at: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ShadowEval {
    pub id: i64,
    pub primary_run_id: i64,
    pub shadow_run_id: Option<i64>,
    pub routine_key: String,
    pub context_label: String,
    pub adapter: String,
    pub status: String,
    pub error: Option<String>,
    pub labels: Option<Value>,
    pub scratch_dir: String,
    pub base_sha: Option<String>,
    pub shadow_profile_id: Option<i64>,
    pub shadow_model: String,
    pub oracle_a_profile_id: Option<i64>,
    pub oracle_b_profile_id: Option<i64>,
    pub merger: String,
    pub summary_md: Option<String>,
    pub verdict: Option<String>,
    pub created_at: String,
    pub finished_at: Option<String>,
    pub runs: Vec<EvalRunRef>,
}

impl ShadowEval {
    fn from_row(row: &Row) -> rusqlite::Result<Self> {
        let labels: Option<String> = row.get("labels_json")?;
        let summary: Option<String> = row.get("summary_md")?;
        Ok(Self {
            id: row.get("id")?,
            primary_run_id: row.get("primary_run_id")?,
            shadow_run_id: row.get("shadow_run_id")?,
            routine_key: row.get("routine_key")?,
            context_label: row.get("context_label")?,
            adapter: row.get("adapter")?,
            status: row.get("status")?,
            error: row.get("error")?,
            labels: labels.and_then(|l| serde_json::from_str(&l).ok()),
            scratch_dir: row.get("scratch_dir")?,
            base_sha: row.get("base_sha")?,
            shadow_profile_id: row.get("shadow_profile_id")?,
            shadow_model: row.get("shadow_model")?,
            oracle_a_profile_id: row.get("oracle_a_profile_id")?,
            oracle_b_profile_id: row.get("oracle_b_profile_id")?,
            merger: row.get("merger")?,
            verdict: summary.as_deref().and_then(verdict_line),
            summary_md: summary,
            created_at: row.get("created_at")?,
            finished_at: row.get("finished_at")?,
            runs: Vec::new(),
        })
    }

    fn scratch(&self) -> PathBuf {
        PathBuf::from(&self.scratch_dir)
    }

    fn is_terminal(&self) -> bool {
        TERMINAL.contains(&self.status.as_str())
    }
}

pub fn verdict_line(summary: &str) -> Option<String> {
    let mut lines = summary.lines();
    lines.find(|l| l.trim_start().starts_with('#') && l.to_lowercase().contains("verdict"))?;
    lines
        .map(str::trim)
        .find(|l| !l.is_empty())
        .map(|l| l.chars().take(240).collect())
}

fn runs_of(conn: &Connection, e: &ShadowEval) -> AppResult<Vec<EvalRunRef>> {
    let mut stmt = conn.prepare(
        "SELECT id, COALESCE(eval_role, 'primary') AS role, status, harness, model, cost_usd, started_at, ended_at
           FROM routine_run WHERE eval_id = ?1 OR id = ?2 ORDER BY id",
    )?;
    let rows = stmt
        .query_map(params![e.id, e.primary_run_id], |r| {
            Ok(EvalRunRef {
                run_id: r.get("id")?,
                role: r.get("role")?,
                status: r.get("status")?,
                harness: r.get("harness")?,
                model: r.get("model")?,
                cost_usd: r.get("cost_usd")?,
                started_at: r.get("started_at")?,
                ended_at: r.get("ended_at")?,
            })
        })?
        .collect::<rusqlite::Result<_>>()?;
    Ok(rows)
}

pub fn get(conn: &Connection, id: i64) -> AppResult<ShadowEval> {
    let mut e = conn
        .query_row(
            "SELECT * FROM shadow_eval WHERE id = ?1",
            params![id],
            ShadowEval::from_row,
        )
        .optional()?
        .ok_or_else(|| AppError::Other(format!("evaluation {id} not found")))?;
    e.runs = runs_of(conn, &e)?;
    Ok(e)
}

pub fn list(conn: &Connection, limit: i64) -> AppResult<Vec<ShadowEval>> {
    let mut stmt = conn.prepare("SELECT * FROM shadow_eval ORDER BY id DESC LIMIT ?1")?;
    let mut rows: Vec<ShadowEval> = stmt
        .query_map(params![limit.clamp(1, 500)], ShadowEval::from_row)?
        .collect::<rusqlite::Result<_>>()?;
    for e in &mut rows {
        e.runs = runs_of(conn, e)?;
    }
    Ok(rows)
}

pub fn delete(conn: &Connection, id: i64) -> AppResult<()> {
    let e = get(conn, id)?;
    if !e.is_terminal() {
        return Err(AppError::Other(
            "the evaluation is still running: stop its runs first".into(),
        ));
    }
    let dir = e.scratch();
    if dir.starts_with(scratch_root()?) && dir.is_dir() {
        std::fs::remove_dir_all(&dir)?;
    }
    conn.execute("DELETE FROM shadow_eval WHERE id = ?1", params![id])?;
    Ok(())
}

pub fn scratch_root() -> AppResult<PathBuf> {
    dirs::home_dir()
        .map(|h| h.join("scratch").join("shadow-eval"))
        .ok_or_else(|| AppError::Other("no home directory".into()))
}

pub fn eligible(routine: &Routine) -> bool {
    routine.context_type == "issue"
        && matches!(routine.handler.as_deref(), None | Some("issue_plan"))
}

pub fn stale_worktree_prompt(routine: &Routine) -> bool {
    routine.system_prompt.contains(WORKTREES_ROOT)
        || routine.prompt_template.contains(WORKTREES_ROOT)
}

fn set_status(conn: &Connection, id: i64, from: &[&str], to: &str) -> AppResult<bool> {
    let marks = from
        .iter()
        .map(|s| format!("'{s}'"))
        .collect::<Vec<_>>()
        .join(",");
    let finished = TERMINAL.contains(&to).then(crate::clock::now_rfc3339);
    let n = conn.execute(
        &format!(
            "UPDATE shadow_eval SET status = ?2, finished_at = COALESCE(?3, finished_at) WHERE id = ?1 AND status IN ({marks})"
        ),
        params![id, to, finished],
    )?;
    Ok(n == 1)
}

fn fail(host: &dyn EvalHost, id: i64, error: &str) {
    log::warn!(target: "shadow_eval", "evaluation {id} failed: {error}");
    {
        let conn = host.db().lock().unwrap();
        let _ = conn.execute(
            "UPDATE shadow_eval SET status = 'failed', error = ?2, finished_at = ?3
              WHERE id = ?1 AND status NOT IN ('done', 'failed', 'cancelled')",
            params![id, error, crate::clock::now_rfc3339()],
        );
    }
    host.emit(id, "failed");
}

pub fn on_launch(app: &AppHandle, routine: &Routine, ctx: &ContextRef, primary: &RoutineRun) {
    if primary.eval_role.is_some() || primary.host_id.is_some() || !eligible(routine) {
        return;
    }
    let s = {
        let db = app.state::<Db>();
        let conn = db.0.lock().unwrap();
        settings::get(&conn)
    };
    if !settings::is_selected(&s, &routine.key) {
        return;
    }
    if let Err(e) = start(app, routine, ctx, primary, &s) {
        log::warn!(target: "shadow_eval", "run {}: no shadow evaluation: {e}", primary.id);
    }
}

pub(crate) fn plain_path(p: PathBuf) -> PathBuf {
    match p.to_str().and_then(|s| s.strip_prefix(r"\\?\")) {
        Some(rest) if !rest.starts_with("UNC") => PathBuf::from(rest),
        _ => p,
    }
}

fn start(
    app: &AppHandle,
    routine: &Routine,
    ctx: &ContextRef,
    primary: &RoutineRun,
    s: &settings::ShadowEvalSettings,
) -> AppResult<i64> {
    let adapter = adapter::for_routine(&routine.key);
    let stamp = crate::clock::now().strftime("%Y%m%d-%H%M%S").to_string();
    let scratch = scratch_root()?.join(format!("{stamp}-run{}", primary.id));
    std::fs::create_dir_all(scratch.join("inputs"))?;
    let scratch = plain_path(scratch.canonicalize()?);
    let (id, plan) = {
        let db = app.state::<Db>();
        let mut conn = db.0.lock().unwrap();
        let shadow_profile = match s.shadow_profile_id {
            Some(id) => id,
            None => settings::ensure_shadow_profile(&mut conn)?,
        };
        conn.execute(
            "INSERT INTO shadow_eval (primary_run_id, routine_key, context_label, adapter, status, scratch_dir,
                 shadow_profile_id, shadow_model, oracle_a_profile_id, oracle_b_profile_id, merger, created_at)
             VALUES (?1, ?2, ?3, ?4, 'running', ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
            params![
                primary.id,
                routine.key,
                primary.context_label,
                adapter.name(),
                scratch.display().to_string(),
                shadow_profile,
                s.shadow_model,
                s.oracle_a_profile_id,
                s.oracle_b_profile_id.or(Some(shadow_profile)),
                s.merger,
                crate::clock::now_rfc3339(),
            ],
        )?;
        let id = conn.last_insert_rowid();
        (id, adapter.plan_snapshot(&conn, ctx))
    };
    EvalHost::emit(app, id, "running");
    if stale_worktree_prompt(routine) {
        fail(
            app,
            id,
            &format!(
                "“{}” still names {WORKTREES_ROOT} in its prompt: Reset the routine to enable shadow evaluation",
                routine.name
            ),
        );
        return Ok(id);
    }
    let snapshot = match &plan {
        Some(p) => {
            let copy = scratch.join("inputs").join("plan-snapshot.md");
            std::fs::copy(p, &copy)?;
            Some((p.clone(), copy))
        }
        None => None,
    };
    let (app, routine, ctx, primary) = (app.clone(), routine.clone(), ctx.clone(), primary.clone());
    std::thread::spawn(move || {
        if let Err(e) = prepare_shadow(&app, id, &routine, &ctx, &primary, &scratch, snapshot) {
            fail(&app, id, &e.to_string());
        }
    });
    Ok(id)
}

fn var<'a>(vars: &'a [(String, String)], key: &str) -> &'a str {
    vars.iter()
        .find(|(k, _)| k == key)
        .map(|(_, v)| v.as_str())
        .unwrap_or("")
}

fn base_ref(main: &Path) -> &'static str {
    let ok = std::process::Command::new(crate::tools::git_bin())
        .current_dir(main)
        .env("GIT_OPTIONAL_LOCKS", "0")
        .args([
            "rev-parse",
            "--verify",
            "--quiet",
            "refs/remotes/origin/HEAD",
        ])
        .output()
        .is_ok_and(|o| o.status.success());
    if ok {
        "origin/HEAD"
    } else {
        "HEAD"
    }
}

fn prepare_shadow(
    app: &AppHandle,
    id: i64,
    routine: &Routine,
    ctx: &ContextRef,
    primary: &RoutineRun,
    scratch: &Path,
    plan: Option<(PathBuf, PathBuf)>,
) -> AppResult<()> {
    assets::install(scratch)?;
    let resolved = context::resolve(app, routine, ctx)?;
    let main = plain_path(resolved.cwd.canonicalize().unwrap_or(resolved.cwd.clone()));
    let inputs = scratch.join("inputs");
    std::fs::write(inputs.join("main_clone"), main.display().to_string())?;
    std::fs::write(inputs.join("number"), var(&resolved.vars, "number"))?;
    let worktrees = crate::commands::repo::expand_home(WORKTREES_ROOT);
    let notes = var(&resolved.vars, "notes_root").to_string();
    let out = scratch.display().to_string();
    let main_s = main.display().to_string();
    let mut args = vec![
        "prepare",
        "--repo",
        &main_s,
        "--base",
        base_ref(&main),
        "--out",
        &out,
        "--worktrees-root",
        &worktrees,
        "--notes-root",
        &notes,
    ];
    let plan_s = plan.as_ref().map(|(p, _)| p.display().to_string());
    if let Some(p) = &plan_s {
        args.extend(["--plan", p.as_str()]);
    }
    assets::script(scratch, &args)?;
    if let Some((original, copy)) = &plan {
        if let Some(name) = original.file_name() {
            std::fs::copy(copy, inputs.join("notes").join(name))?;
        }
        std::fs::copy(copy, inputs.join("plan-at-launch.md"))?;
    }
    let base = std::fs::read_to_string(inputs.join("base_sha"))?
        .trim()
        .to_string();
    let db = app.state::<Db>();
    let e = {
        let conn = db.0.lock().unwrap();
        conn.execute(
            "UPDATE shadow_eval SET base_sha = ?2 WHERE id = ?1",
            params![id, base],
        )?;
        get(&conn, id)?
    };
    if e.is_terminal() {
        return Ok(());
    }
    let run_id = EvalHost::launch(app, routine, primary, id, ROLE_SHADOW)?;
    db.0.lock().unwrap().execute(
        "UPDATE shadow_eval SET shadow_run_id = ?2 WHERE id = ?1",
        params![id, run_id],
    )?;
    EvalHost::emit(app, id, "running");
    Ok(())
}

pub struct ShadowPrep {
    pub eval_id: i64,
    pub scratch: PathBuf,
    pub profile_id: Option<i64>,
}

impl ShadowPrep {
    pub fn load(conn: &Connection, run: &RoutineRun) -> AppResult<Option<Self>> {
        if run.eval_role.as_deref() != Some(ROLE_SHADOW) {
            return Ok(None);
        }
        let id = run
            .eval_id
            .ok_or_else(|| AppError::Other("the shadow run lost its evaluation".into()))?;
        let e = get(conn, id)?;
        if e.is_terminal() {
            return Err(AppError::Other(format!("the evaluation was {}", e.status)));
        }
        Ok(Some(Self {
            eval_id: id,
            scratch: e.scratch(),
            profile_id: e.shadow_profile_id,
        }))
    }

    pub fn cwd(&self) -> PathBuf {
        self.scratch.join("clone")
    }

    pub fn replacements(
        &self,
        main_cwd: &Path,
        routine_settings: &manager::RoutineSettings,
    ) -> Vec<(String, String)> {
        let expand = |p: &str| crate::commands::repo::expand_home(p);
        let notes = self
            .scratch
            .join("inputs")
            .join("notes")
            .display()
            .to_string();
        let mut pairs = vec![
            (
                main_cwd.display().to_string(),
                self.cwd().display().to_string(),
            ),
            (
                WORKTREES_ROOT.to_string(),
                self.scratch.join("clone-worktrees").display().to_string(),
            ),
            (
                expand(WORKTREES_ROOT),
                self.scratch.join("clone-worktrees").display().to_string(),
            ),
            (expand(&routine_settings.notes_root), notes.clone()),
            (expand(&routine_settings.plans_dir), notes),
        ];
        pairs.retain(|(from, _)| from.len() > 1);
        pairs.sort_by_key(|(from, _)| std::cmp::Reverse(from.len()));
        pairs
    }

    pub fn harden(&self, p: &mut crate::run_engine::Prepared) -> AppResult<()> {
        let env = assets::parse_env(&assets::script(
            &self.scratch,
            &["env", "--out", &self.scratch.display().to_string()],
        )?);
        p.env.retain(|(k, _)| !env.iter().any(|(e, _)| e == k));
        p.env.extend(
            env.into_iter()
                .map(|(k, v)| (k, std::ffi::OsString::from(v))),
        );
        p.access = crate::ai::Access::Full;
        p.extra_dirs.clear();
        if p.harness.id() == "codex" {
            p.extra_args.push(crate::ai::codex::mark_plain_shell());
        }
        Ok(())
    }
}

pub fn record_task(conn: &Connection, run: &RoutineRun, system: &str, prompt: &str) {
    if run.eval_role.is_some() {
        return;
    }
    let Ok(Some(dir)) = conn
        .query_row(
            "SELECT scratch_dir FROM shadow_eval WHERE primary_run_id = ?1",
            params![run.id],
            |r| r.get::<_, String>(0),
        )
        .optional()
    else {
        return;
    };
    let body = format!("## System instructions\n\n{system}\n\n## Prompt\n\n{prompt}\n");
    let _ = std::fs::write(Path::new(&dir).join("task.md"), body);
}

pub fn apply(text: &str, pairs: &[(String, String)]) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    'scan: while !rest.is_empty() {
        for (from, to) in pairs {
            if let Some(tail) = rest.strip_prefix(from.as_str()) {
                out.push_str(to);
                rest = tail;
                continue 'scan;
            }
        }
        let ch = rest.chars().next().unwrap();
        out.push(ch);
        rest = &rest[ch.len_utf8()..];
    }
    out
}

pub struct ReviewRequest {
    pub prompt: String,
    pub cwd: PathBuf,
    pub profile_id: Option<i64>,
}

pub fn review_request(conn: &Connection, run: &RoutineRun) -> AppResult<Option<ReviewRequest>> {
    let role = match run.eval_role.as_deref() {
        Some(r @ (ROLE_ORACLE_A | ROLE_ORACLE_B | ROLE_MERGE)) => r,
        _ => return Ok(None),
    };
    let e = get(
        conn,
        run.eval_id
            .ok_or_else(|| AppError::Other("the review run lost its evaluation".into()))?,
    )?;
    let scratch = e.scratch();
    let (head, input) = if role == ROLE_MERGE {
        (assets::MERGE_PROMPT, "merge-input.md")
    } else {
        (assets::ORACLE_PROMPT, "oracle-input.md")
    };
    let body = std::fs::read_to_string(scratch.join(input))?;
    Ok(Some(ReviewRequest {
        prompt: format!("{head}\n\n---\n\n{body}"),
        cwd: scratch,
        profile_id: review_profile(&e, role),
    }))
}

fn review_profile(e: &ShadowEval, role: &str) -> Option<i64> {
    let side = match role {
        ROLE_MERGE => e.merger.as_str(),
        ROLE_ORACLE_B => "b",
        _ => "a",
    };
    if side == "b" {
        e.oracle_b_profile_id.or(e.shadow_profile_id)
    } else {
        e.oracle_a_profile_id
    }
}

fn eval_of(conn: &Connection, run: &RoutineRun) -> AppResult<Option<(i64, String)>> {
    if let (Some(id), Some(role)) = (run.eval_id, run.eval_role.clone()) {
        return Ok(Some((id, role)));
    }
    Ok(conn
        .query_row(
            "SELECT id FROM shadow_eval WHERE primary_run_id = ?1",
            params![run.id],
            |r| r.get::<_, i64>(0),
        )
        .optional()?
        .map(|id| (id, ROLE_PRIMARY.to_string())))
}

pub fn cancel_for_run(host: &dyn EvalHost, run_id: i64) -> Vec<i64> {
    let conn = host.db().lock().unwrap();
    let Ok(run) = manager::get_run(&conn, run_id) else {
        return vec![];
    };
    let Ok(Some((id, _))) = eval_of(&conn, &run) else {
        return vec![];
    };
    if !set_status(
        &conn,
        id,
        &["running", "evaluating", "merging"],
        "cancelled",
    )
    .unwrap_or(false)
    {
        return vec![];
    }
    let _ = conn.execute(
        "UPDATE shadow_eval SET error = 'stopped' WHERE id = ?1",
        params![id],
    );
    let mut stmt = match conn.prepare(
        "SELECT id FROM routine_run WHERE eval_id = ?1 AND id != ?2 AND status IN ('queued', 'running')",
    ) {
        Ok(s) => s,
        Err(_) => return vec![],
    };
    let ids = stmt
        .query_map(params![id, run_id], |r| r.get::<_, i64>(0))
        .map(|rows| rows.flatten().collect())
        .unwrap_or_default();
    drop(stmt);
    drop(conn);
    host.emit(id, "cancelled");
    ids
}

pub fn settle_interrupted(conn: &Connection) -> AppResult<usize> {
    Ok(conn.execute(
        "UPDATE shadow_eval SET status = 'failed', error = 'interrupted by an app restart', finished_at = ?1
          WHERE status IN ('running', 'evaluating', 'merging')
            AND NOT EXISTS (SELECT 1 FROM routine_run r
                             WHERE (r.eval_id = shadow_eval.id OR r.id = shadow_eval.primary_run_id)
                               AND r.status IN ('queued', 'running'))
            AND (shadow_run_id IS NOT NULL OR status != 'running')",
        params![crate::clock::now_rfc3339()],
    )?)
}

pub fn on_run_finished(app: &AppHandle, run: &RoutineRun, fin: &Finished) {
    let found = eval_of(&app.db().lock().unwrap(), run);
    let Ok(Some((id, role))) = found else { return };
    let app = app.clone();
    let run = run.clone();
    let outcome = Outcome {
        status: fin.status.to_string(),
        text: fin.text.clone(),
        error: fin.error.clone(),
        usage: fin.usage.clone(),
        elapsed_s: fin.elapsed.as_secs(),
    };
    std::thread::spawn(move || step(&app, id, &role, &run, &outcome));
}

pub fn step(host: &dyn EvalHost, id: i64, role: &str, run: &RoutineRun, outcome: &Outcome) {
    let _guard = ADVANCE.lock().unwrap_or_else(|e| e.into_inner());
    if let Err(e) = advance(host, id, role, run, outcome) {
        fail(host, id, &e.to_string());
    }
}

pub struct Outcome {
    pub status: String,
    pub text: String,
    pub error: Option<String>,
    pub usage: RunUsage,
    pub elapsed_s: u64,
}

impl Outcome {
    fn succeeded(&self) -> bool {
        matches!(self.status.as_str(), "ok" | "needs_attention")
    }

    fn status_line(&self) -> String {
        match &self.error {
            Some(e) if !self.succeeded() => {
                format!("{} ({})", self.status, e.lines().next().unwrap_or(""))
            }
            _ => self.status.clone(),
        }
    }

    fn figures(&self, run: &RoutineRun) -> String {
        let u = &self.usage;
        format!(
            "harness: {}\nmodel: {}\nduration_s: {}\nturns: {}\ninput_tokens: {}\noutput_tokens: {}\ncache_read_tokens: {}\ncost_usd: {}",
            run.harness,
            if run.model.is_empty() { "(profile default)" } else { &run.model },
            self.elapsed_s,
            u.num_turns,
            u.input_tokens,
            u.output_tokens,
            u.cache_read_tokens,
            if u.cost_usd > 0.0 { format!("{:.4}", u.cost_usd) } else { "not reported".into() },
        )
    }
}

fn advance(
    host: &dyn EvalHost,
    id: i64,
    role: &str,
    run: &RoutineRun,
    o: &Outcome,
) -> AppResult<()> {
    let db = host.db();
    let e = get(&db.lock().unwrap(), id)?;
    if e.is_terminal() {
        return Ok(());
    }
    let scratch = e.scratch();
    match role {
        ROLE_PRIMARY | ROLE_SHADOW => {
            collect(host, &e, role, run, o)?;
            let both = ["primary", "shadow"]
                .iter()
                .all(|s| scratch.join(s).join("status").is_file());
            if both && set_status(&db.lock().unwrap(), id, &["running"], "evaluating")? {
                host.emit(id, "evaluating");
                start_oracles(host, &e)?;
            }
        }
        ROLE_ORACLE_A | ROLE_ORACLE_B => {
            let file = if role == ROLE_ORACLE_A {
                "oracle-a.md"
            } else {
                "oracle-b.md"
            };
            let body = if o.succeeded() && !o.text.trim().is_empty() {
                o.text.clone()
            } else {
                format!(
                    "(This review is missing: the reviewer run ended {}.)",
                    o.status_line()
                )
            };
            std::fs::write(scratch.join(file), body)?;
            let ok_marker = scratch.join(format!("{file}.ok"));
            if o.succeeded() && !o.text.trim().is_empty() {
                std::fs::write(&ok_marker, "")?;
            }
            let both = ["oracle-a.md", "oracle-b.md"]
                .iter()
                .all(|f| scratch.join(f).is_file());
            if !both {
                return Ok(());
            }
            let any_ok = ["oracle-a.md.ok", "oracle-b.md.ok"]
                .iter()
                .any(|f| scratch.join(f).is_file());
            if !any_ok {
                return Err(AppError::Other("both reviewers failed".into()));
            }
            if set_status(&db.lock().unwrap(), id, &["evaluating"], "merging")? {
                host.emit(id, "merging");
                let task = scratch.join("task.md").display().to_string();
                let out = scratch.display().to_string();
                assets::script(
                    &scratch,
                    &["merge-input", "--out", &out, "--task-file", &task],
                )?;
                let merge = routines::by_key(&db.lock().unwrap(), MERGE_KEY)?;
                let primary = manager::get_run(&db.lock().unwrap(), e.primary_run_id)?;
                host.launch(&merge, &primary, id, ROLE_MERGE)?;
            }
        }
        ROLE_MERGE => {
            let summary = if o.succeeded() && !o.text.trim().is_empty() {
                o.text.clone()
            } else {
                fallback_summary(&scratch, &o.status_line())
            };
            std::fs::write(scratch.join("summary.md"), &summary)?;
            {
                let conn = db.lock().unwrap();
                conn.execute(
                    "UPDATE shadow_eval SET summary_md = ?2, error = ?3 WHERE id = ?1",
                    params![
                        id,
                        summary,
                        (!o.succeeded()).then(|| format!("the merge ended {}", o.status_line()))
                    ],
                )?;
                set_status(&conn, id, &["merging"], "done")?;
            }
            let out = scratch.display().to_string();
            if let Err(err) = assets::script(&scratch, &["cleanup", "--out", &out]) {
                log::warn!(target: "shadow_eval", "evaluation {id}: cleanup failed: {err}");
            }
            host.emit(id, "done");
            host.notify(
                &format!("Shadow evaluation ready · {}", e.context_label),
                &verdict_line(&summary).unwrap_or_default(),
            );
        }
        _ => {}
    }
    Ok(())
}

fn fallback_summary(scratch: &Path, why: &str) -> String {
    let read =
        |f: &str| std::fs::read_to_string(scratch.join(f)).unwrap_or_else(|_| "(missing)".into());
    format!(
        "### Verdict\nNo merged verdict: the merge run ended {why}. The two blind reviews follow; the label map is {}.\n\n## Review 1\n\n{}\n\n## Review 2\n\n{}\n",
        read("labels.json").trim(),
        read("oracle-a.md"),
        read("oracle-b.md"),
    )
}

fn collect(
    host: &dyn EvalHost,
    e: &ShadowEval,
    side: &str,
    run: &RoutineRun,
    o: &Outcome,
) -> AppResult<()> {
    let scratch = e.scratch();
    let read = |f: &str| {
        std::fs::read_to_string(scratch.join("inputs").join(f))
            .map(|s| s.trim().to_string())
            .unwrap_or_default()
    };
    let main = PathBuf::from(read("main_clone"));
    let number = read("number");
    let layout = Layout {
        scratch: &scratch,
        main_clone: &main,
        number: &number,
    };
    let adapter = adapter::by_name(&e.adapter);
    let found: Collected = if side == ROLE_PRIMARY {
        let conn = host.db().lock().unwrap();
        adapter.primary(&conn, &run.context, &layout)
    } else {
        adapter.shadow(&layout)
    };
    let final_file = scratch.join(format!("{side}-final.md"));
    std::fs::write(
        &final_file,
        if o.text.is_empty() {
            o.error.clone().unwrap_or_default()
        } else {
            o.text.clone()
        },
    )?;
    let out = scratch.display().to_string();
    let final_s = final_file.display().to_string();
    let status = o.status_line();
    let figures = o.figures(run);
    let mut args = vec![
        "collect",
        "--out",
        &out,
        "--side",
        side,
        "--final-file",
        &final_s,
        "--status",
        &status,
        "--usage",
        &figures,
    ];
    let dir_s = found.dir.as_ref().map(|d| d.display().to_string());
    let base = e.base_sha.clone().unwrap_or_default();
    if let (Some(d), false) = (&dir_s, base.is_empty()) {
        args.extend(["--dir", d.as_str(), "--base", base.as_str()]);
    }
    let plan_s = found.plan_file.as_ref().map(|p| p.display().to_string());
    if let Some(p) = &plan_s {
        args.extend(["--plan-file", p.as_str()]);
    }
    if !scratch.join(".tools").is_dir() {
        assets::install(&scratch)?;
    }
    assets::script(&scratch, &args)?;
    Ok(())
}

fn start_oracles(host: &dyn EvalHost, e: &ShadowEval) -> AppResult<()> {
    let scratch = e.scratch();
    let task = scratch.join("task.md");
    if !task.is_file() {
        std::fs::write(
            &task,
            "(The task text was not recorded: the primary run ended before it started.)\n",
        )?;
    }
    let out = scratch.display().to_string();
    let task_s = task.display().to_string();
    assets::script(
        &scratch,
        &["oracle-input", "--out", &out, "--task-file", &task_s],
    )?;
    let labels = std::fs::read_to_string(scratch.join("labels.json"))?;
    let (oracle, primary) = {
        let conn = host.db().lock().unwrap();
        conn.execute(
            "UPDATE shadow_eval SET labels_json = ?2 WHERE id = ?1",
            params![e.id, labels.trim()],
        )?;
        (
            routines::by_key(&conn, ORACLE_KEY)?,
            manager::get_run(&conn, e.primary_run_id)?,
        )
    };
    for role in [ROLE_ORACLE_A, ROLE_ORACLE_B] {
        host.launch(&oracle, &primary, e.id, role)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests;
