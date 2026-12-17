//! Rust hooks of the built-in routines that feed app features (`routine.handler`): the board
//! overview, focus generation and the AI review layers. A handler can veto a launch and set up its
//! side effects (`pre_launch`), shape the run (`prepare`: prompt variables, working directory,
//! extra directories and tools) and post-process the result (`finish`). Plain routines have none.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Mutex;

use rusqlite::{params, Connection};
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};

use super::context::{ContextRef, Light};
use super::manager::{get_run, routine_settings, RoutineRun};
use super::Routine;
use crate::ai::profiles;
use crate::commands::focus::{begin_generation, finish_generation, review_local_path};
use crate::commands::{board, board::board_list_impl, overview, review, review::ensure_draft};
use crate::db::{Db, DbPath};
use crate::error::{AppError, AppResult};
use crate::explainer::{self, Sidecar, Source};
use crate::image_diff::{report, store};
use crate::run_usage::{RunTag, RunUsage};

const AI_REVIEW_PREFIX: &str = "ai_review_";
pub const IMAGE_DIFF_REPORT_EVENT: &str = "image-diff-report-updated";

/// What a handler adds to a run before it spawns.
#[derive(Default)]
pub struct Prep {
    /// Extra prompt template variables.
    pub vars: Vec<(String, String)>,
    /// Working directory, when the context's own doesn't fit.
    pub cwd: Option<PathBuf>,
    pub extra_dirs: Vec<PathBuf>,
    /// Allowed-tool rules added to the routine's.
    pub extra_tools: Vec<String>,
    /// System prompt used as-is instead of the routine's rendered one.
    pub system: Option<String>,
    pub system_suffix: String,
    /// Scratch directories removed once the process has ended.
    pub cleanup: Vec<PathBuf>,
}

#[derive(Clone, Serialize)]
struct AiReviewUpdated {
    review_id: i64,
    layer: String,
    status: &'static str,
    error: Option<String>,
    summary: Option<String>,
}

#[derive(Clone, Serialize)]
struct FocusUpdated {
    review_id: i64,
}

#[derive(Clone, Serialize)]
struct ImageDiffReportUpdated {
    review_id: i64,
    status: &'static str,
    error: Option<String>,
}

fn emit_report(app: &AppHandle, review_id: i64, status: &'static str, error: Option<String>) {
    let _ = app.emit(
        IMAGE_DIFF_REPORT_EVENT,
        ImageDiffReportUpdated {
            review_id,
            status,
            error,
        },
    );
}

#[derive(Clone, Serialize)]
struct ExplainerUpdated {
    kind: &'static str,
    review_id: Option<i64>,
    card_id: Option<String>,
    status: &'static str,
    error: Option<String>,
    path: Option<String>,
}

fn explainer_kind(routine: &Routine) -> &'static str {
    if routine.handler.as_deref() == Some(explainer::PLAN_HANDLER) {
        "plan"
    } else {
        "pr"
    }
}

fn emit_explainer(
    app: &AppHandle,
    kind: &'static str,
    ctx: &ContextRef,
    status: &'static str,
    error: Option<String>,
    path: Option<String>,
) {
    let (review_id, card_id) = match ctx.kind.as_str() {
        "review" => (review_id(ctx).ok(), None),
        _ => (None, Some(ctx.id.clone())),
    };
    let _ = app.emit(
        explainer::EVENT,
        ExplainerUpdated {
            kind,
            review_id,
            card_id,
            status,
            error,
            path,
        },
    );
}

/// What an explainer run explains and where its page is linked, worked out from the run's context
/// alone: a run adopted after an app restart finishes from the database like any other.
struct ExplainerTarget {
    source: Source,
    /// The card the page is linked on; `None` for a local review. A review of a GitHub PR
    /// resolves (and tracks) its PR card when the run ends.
    card_id: Option<String>,
    pr_ref: Option<String>,
    review: Option<i64>,
    /// The plan file, for a plan explainer.
    plan: Option<PathBuf>,
}

fn explainer_target(
    app: &AppHandle,
    routine: &Routine,
    run: &RoutineRun,
) -> AppResult<ExplainerTarget> {
    let db = app.state::<Db>();
    if routine.handler.as_deref() == Some(explainer::PLAN_HANDLER) {
        let conn = db.0.lock().unwrap();
        let card = board::card_row(&conn, &run.context.id)?;
        let plan = linked_plan_path(&conn, &card.id)?;
        let stem = plan
            .file_stem()
            .map(|s| s.to_string_lossy().into_owned())
            .unwrap_or_else(|| "plan".into());
        return Ok(ExplainerTarget {
            source: Source::Plan {
                repo: card.repo.clone(),
                stem,
            },
            card_id: Some(card.id),
            pr_ref: None,
            review: None,
            plan: Some(plan),
        });
    }
    let (source, review, card_id) = match run.context.kind.as_str() {
        "pr" => {
            let (owner, name, number) = board::pr_card_coords(&db, &run.context.id)?;
            (
                Source::Pr {
                    owner,
                    name,
                    number,
                },
                None,
                Some(run.context.id.clone()),
            )
        }
        _ => {
            let id = review_id(&run.context)?;
            let stem = explainer::db_stem(&app.state::<DbPath>().0);
            let source = explainer::review_source(&db.0.lock().unwrap(), &stem, id)?;
            (source, Some(id), None)
        }
    };
    let pr_ref = match &source {
        Source::Pr {
            owner,
            name,
            number,
        } => Some(format!("{owner}/{name}#{number}")),
        _ => None,
    };
    Ok(ExplainerTarget {
        source,
        card_id,
        pr_ref,
        review,
        plan: None,
    })
}

/// The plan file linked to an issue card.
pub(crate) fn linked_plan_path(conn: &Connection, card_id: &str) -> AppResult<PathBuf> {
    let meta = board::board_meta_list_impl(conn, card_id)?;
    let plan = crate::commands::issue_session::linked_plan(&meta).ok_or_else(|| {
        AppError::Other("no plan is linked to this issue: run Plan issue first".into())
    })?;
    let path = PathBuf::from(crate::commands::repo::expand_home(&plan.value));
    if !path.is_file() {
        return Err(AppError::Other(format!(
            "the linked plan {} does not exist",
            path.display()
        )));
    }
    Ok(path)
}

/// Link a page on a card once: a `file` meta with this path is never added twice.
fn link_explainer(
    conn: &Connection,
    card_id: &str,
    path: &str,
    tag: &str,
    label: &str,
) -> AppResult<()> {
    if board::board_meta_list_impl(conn, card_id)?
        .iter()
        .any(|m| m.kind == "file" && m.value == path)
    {
        return Ok(());
    }
    board::board_meta_add_impl(conn, card_id, "file", path, Some(tag), Some(label), None)?;
    Ok(())
}

fn explainer_root() -> AppResult<PathBuf> {
    let root = explainer::root()?;
    std::fs::create_dir_all(&root)?;
    Ok(root.canonicalize()?)
}

fn existing_dir(path: Option<String>) -> Option<PathBuf> {
    path.map(PathBuf::from).filter(|p| p.is_dir())
}

/// How a PR explainer run reads its diff.
fn diff_source(
    source: &Source,
    clone: Option<&std::path::Path>,
    local: Option<(&str, &str, &str, &str)>,
) -> String {
    match (source, local) {
        (
            Source::Pr {
                owner,
                name,
                number,
            },
            _,
        ) => {
            let repo = format!("{owner}/{name}");
            let files = match clone {
                Some(c) => format!(
                    "Full files: your working directory is the clone `{}`. Run `git fetch origin pull/{number}/head`, \
                     then `git show <headRefOid>:<path>` (the sha, never `FETCH_HEAD`), leaving the checkout as it is. \
                     For a diff `gh pr diff` refuses: `git diff $(git merge-base origin/<baseRefName> <headRefOid>) <headRefOid>`.",
                    c.display()
                ),
                None => format!(
                    "No clone is linked: read full files with `gh api repos/{repo}/contents/<path>?ref=<headRefName>`."
                ),
            };
            format!(
                "The source is GitHub PR {repo}#{number} (https://github.com/{repo}/pull/{number}).\n\n\
                 ```sh\n\
                 gh pr view {number} -R {repo} --json title,body,author,isDraft,state,baseRefName,headRefName,headRefOid,additions,deletions,files,commits,closingIssuesReferences\n\
                 gh pr diff {number} -R {repo}\n\
                 ```\n\n\
                 `gh pr diff` refuses PRs above 300 files (HTTP 406). {files}"
            )
        }
        (_, Some((base_ref, base, head_ref, head))) => format!(
            "The source is a local diff reviewed as a virtual PR, in the clone `{}` (your working directory): \
             base `{base_ref}` at `{base}`, head `{head_ref}` at `{head}`.\n\n\
             ```sh\n\
             git diff --shortstat {base}...{head}\n\
             git diff {base}...{head}\n\
             git log --no-merges --format=%s {base}..{head}\n\
             git show {head}:<path>\n\
             ```",
            clone.map(|c| c.display().to_string()).unwrap_or_default()
        ),
        _ => String::new(),
    }
}

/// The run directory of a PR explainer: how to read the diff, and the clone to start in.
fn prepare_pr_explainer(app: &AppHandle, t: &ExplainerTarget) -> AppResult<Prep> {
    let root = explainer_root()?;
    let db = app.state::<Db>();
    let conn = db.0.lock().unwrap();
    let (text, clone) = match &t.source {
        Source::Pr { owner, name, .. } => {
            let clone = existing_dir(super::context::repo_local_path(
                &conn,
                &format!("{owner}/{name}"),
            ));
            (diff_source(&t.source, clone.as_deref(), None), clone)
        }
        _ => {
            let detail = review::load_detail(&conn, t.review.unwrap_or_default())?;
            let clone = existing_dir(detail.local_path.clone()).ok_or_else(|| {
                AppError::Other(
                    "a local review needs its repository's clone: link it in Repositories".into(),
                )
            })?;
            let base = detail
                .review
                .base_sha
                .clone()
                .unwrap_or_else(|| detail.target.base_ref.clone());
            let head = detail
                .review
                .head_sha
                .clone()
                .unwrap_or_else(|| detail.target.head_ref.clone());
            let text = diff_source(
                &t.source,
                Some(&clone),
                Some((
                    &detail.target.base_ref,
                    &base,
                    &detail.target.head_ref,
                    &head,
                )),
            );
            (text, Some(clone))
        }
    };
    drop(conn);
    explainer_prep(
        &root,
        &t.source,
        vec![("diff_source".into(), text)],
        clone,
        vec![],
    )
}

fn prepare_plan_explainer(app: &AppHandle, t: &ExplainerTarget) -> AppResult<Prep> {
    let root = explainer_root()?;
    let repo = match &t.source {
        Source::Plan { repo, .. } => repo.clone(),
        _ => String::new(),
    };
    let clone = existing_dir(super::context::repo_local_path(
        &app.state::<Db>().0.lock().unwrap(),
        &repo,
    ));
    let plan = t
        .plan
        .as_ref()
        .ok_or_else(|| AppError::Other("no plan".into()))?
        .canonicalize()?;
    let plan_dir = plan.parent().map(PathBuf::from).into_iter().collect();
    explainer_prep(
        &root,
        &t.source,
        vec![("plan_path".into(), plan.display().to_string())],
        clone,
        plan_dir,
    )
}

/// The run directory shared by both explainers: the page is the only writable file.
fn explainer_prep(
    root: &std::path::Path,
    source: &Source,
    vars: Vec<(String, String)>,
    cwd: Option<PathBuf>,
    extra_dirs: Vec<PathBuf>,
) -> AppResult<Prep> {
    let assets = explainer::ensure_assets(root)?;
    let html = source.html(root);
    if let Some(parent) = html.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let shots = source.shots(root);
    let _ = std::fs::remove_dir_all(&shots);
    std::fs::create_dir_all(&shots)?;
    let mut prep = Prep {
        vars,
        cwd,
        ..Prep::default()
    };
    prep.vars.extend([
        ("output".into(), html.display().to_string()),
        ("assets".into(), assets.display().to_string()),
        ("shots".into(), shots.display().to_string()),
    ]);
    let a = assets.display();
    prep.extra_tools.extend([
        format!("Edit(/{})", html.display()),
        format!("Bash(npm install --prefix {a}:*)"),
        format!("Bash(npx --prefix {a} playwright install chromium:*)"),
        format!("Bash(node {a}/check.mjs:*)"),
    ]);
    prep.extra_dirs.push(root.to_path_buf());
    prep.extra_dirs.extend(extra_dirs);
    Ok(prep)
}

/// When the run started, from its row: the page must be newer than that.
fn run_started(run: &RoutineRun) -> Option<std::time::SystemTime> {
    let at = crate::clock::parse_rfc3339(run.started_at.as_deref()?)?;
    let ms = u64::try_from(crate::clock::millis(at)).ok()?;
    Some(std::time::UNIX_EPOCH + std::time::Duration::from_millis(ms))
}

fn finish_explainer(
    app: &AppHandle,
    routine: &Routine,
    run: &RoutineRun,
    outcome: Result<(), String>,
) {
    let kind = explainer_kind(routine);
    let result = outcome.and_then(|()| {
        let t = explainer_target(app, routine, run).map_err(|e| e.to_string())?;
        let root = explainer::root().map_err(|e| e.to_string())?;
        let html = t.source.html(&root);
        let modified = std::fs::metadata(&html).and_then(|m| m.modified()).ok();
        let written = match (modified, run_started(run)) {
            (Some(m), Some(started)) => m >= started,
            (Some(_), None) => true,
            (None, _) => false,
        };
        if !written {
            return Err("the run ended without writing the page".into());
        }
        let db = app.state::<Db>();
        let head = explainer::current_head(&db.0.lock().unwrap(), &t.source, t.review);
        explainer::write_sidecar(
            &html,
            &Sidecar {
                head_sha: head,
                generated_at: crate::clock::now_rfc3339(),
                run_id: run.id,
            },
        )
        .map_err(|e| e.to_string())?;
        let path = html.display().to_string();
        let card = match (&t.card_id, &t.pr_ref) {
            (Some(id), _) => Some(id.clone()),
            (None, Some(pr)) => board::resolve_or_track_card_id(&db, pr, true)
                .map_err(|e| log::warn!(target: "routines", "run {}: tracking {pr}: {e}", run.id))
                .ok(),
            _ => None,
        };
        if let Some(card) = card {
            let (tag, label) = match kind {
                "plan" => ("explainer", "Explainer"),
                _ => ("pr-explainer", "PR explainer"),
            };
            if let Err(e) = link_explainer(&db.0.lock().unwrap(), &card, &path, tag, label) {
                log::warn!(target: "routines", "run {}: linking the explainer: {e}", run.id);
            }
        }
        Ok(path)
    });
    if let Err(e) = &result {
        log::warn!(target: "routines", "run {}: explainer not recorded: {e}", run.id);
    }
    match result {
        Ok(path) => emit_explainer(app, kind, &run.context, "done", None, Some(path)),
        Err(e) => emit_explainer(app, kind, &run.context, "failed", Some(e), None),
    }
}

/// Open-card ids each overview run was generated from, until the run ends.
static OVERVIEW_IDS: Mutex<Option<HashMap<i64, Vec<String>>>> = Mutex::new(None);

/// The model a launch asks for: the launch override, else the routine's own, else its profile's
/// (the routine's, else the default profile), with the legacy env fallback for Claude Code.
pub fn launch_model(conn: &Connection, routine: &Routine, requested: &str) -> String {
    let requested = if requested.trim().is_empty() {
        routine.model.as_str()
    } else {
        requested
    };
    profiles::resolve_routine(conn, routine.profile_id).model_for(requested)
}

/// The model a run asks for.
pub fn effective_model(conn: &Connection, run: &RoutineRun, routine: &Routine) -> String {
    launch_model(conn, routine, &run.model)
}

fn review_id(ctx: &ContextRef) -> AppResult<i64> {
    ctx.id
        .parse()
        .map_err(|_| AppError::Other("bad review id".into()))
}

/// The GitHub PR target a `pr` routine runs on, from its card or from a review of the PR.
fn pr_target_id(db: &Db, ctx: &ContextRef) -> AppResult<i64> {
    match ctx.kind.as_str() {
        "pr" => {
            let (owner, name, number) = board::pr_card_coords(db, &ctx.id)?;
            Ok(
                review::create_review_for_pr_impl(db, &owner, &name, number, &ctx.base_paths)?
                    .target_id,
            )
        }
        "review" => {
            let detail = review::load_detail(&db.0.lock().unwrap(), review_id(ctx)?)?;
            if detail.target.kind != "github_pr" {
                return Err(AppError::Other("this routine runs on a GitHub PR".into()));
            }
            Ok(detail.target.id)
        }
        other => Err(AppError::Other(format!("not a PR context: `{other}`"))),
    }
}

/// The local review of what an address-comments run committed on the PR branch.
fn open_fixup_review(app: &AppHandle, run: &RoutineRun, summary: &str) -> AppResult<()> {
    let db = app.state::<Db>();
    let source_id = pr_target_id(&db, &run.context)?;
    let conn = db.0.lock().unwrap();
    let cwd = get_run(&conn, run.id)?.cwd;
    let source = review::get_target(&conn, source_id)?;
    let head = cwd
        .as_deref()
        .and_then(|p| crate::worktree::current_branch(std::path::Path::new(p)))
        .unwrap_or(source.head_ref);
    let dir = match cwd {
        Some(p) => PathBuf::from(p),
        None => review::get_repository(&conn, source.repo_id)?
            .local_path
            .map(PathBuf::from)
            .ok_or_else(|| AppError::Other("the PR's repository has no local clone".into()))?,
    };
    if commits_ahead(&dir, &head)? == 0 {
        log::info!(target: "routines", "run {}: no new commits on {head}, no fixup review", run.id);
        return Ok(());
    }
    let created = review::create_fixup_review_impl(&conn, source_id, &head, run.id, summary)?;
    drop(conn);
    let _ = app.emit(
        "deep-link-action",
        crate::deep_link::DeepLinkAction::OpenReview {
            review_id: created.id,
        },
    );
    Ok(())
}

fn commits_ahead(dir: &std::path::Path, head: &str) -> AppResult<i64> {
    let out = crate::git::run_git(
        dir,
        &[
            "rev-list",
            "--count",
            &format!("refs/remotes/origin/{head}..{head}"),
        ],
    )?;
    out.trim()
        .parse()
        .map_err(|_| AppError::Other(format!("unexpected `git rev-list --count` output: {out}")))
}

fn layer(routine: &Routine) -> String {
    routine
        .key
        .strip_prefix(AI_REVIEW_PREFIX)
        .unwrap_or(&routine.key)
        .to_string()
}

/// Usage-log tag: converted jobs keep the feature names they had before they ran as routines.
pub fn usage_tag(routine: &Routine, run: &RoutineRun, harness: &'static str) -> RunTag {
    let review = review_id(&run.context).ok();
    let tag = match routine.handler.as_deref() {
        Some("overview") => RunTag::new("board_overview").label("Board overview"),
        Some("focus") => RunTag::new("focus"),
        Some("ai_review") => RunTag::new("ai_review").variant(layer(routine)),
        Some("image_diff_report") => RunTag::new("image_diff_report").label("Image diff report"),
        Some(explainer::PR_HANDLER) => {
            RunTag::new("pr_explainer").label(format!("PR explainer · {}", run.context_label))
        }
        Some(explainer::PLAN_HANDLER) => {
            RunTag::new("plan_explainer").label(format!("Plan explainer · {}", run.context_label))
        }
        _ => {
            return RunTag::new("routine")
                .variant(routine.key.clone())
                .label(format!("{} · {}", routine.name, run.context_label))
                .harness(harness)
        }
    };
    let tag = tag.harness(harness);
    match review {
        Some(id) if routine.handler.as_deref() != Some("overview") => tag.review(id),
        _ => tag,
    }
}

/// Checks and side effects of a launch. Runs before the run row exists; `rollback` undoes it when
/// the launch then fails.
pub fn pre_launch(
    app: &AppHandle,
    routine: &Routine,
    ctx: &ContextRef,
    light: &Light,
    model: &str,
) -> AppResult<()> {
    let db = app.state::<Db>();
    match routine.handler.as_deref() {
        Some("overview") => {
            let conn = db.0.lock().unwrap();
            let (_, ids) = overview::build_snapshot(&board_list_impl(&conn)?, crate::clock::now());
            if ids.is_empty() {
                return Err(AppError::Other("no open cards on the board".into()));
            }
        }
        Some("focus") => {
            let id = review_id(ctx)?;
            let conn = db.0.lock().unwrap();
            let model = launch_model(&conn, routine, model);
            begin_generation(&conn, id, &model)?;
            drop(conn);
            let _ = app.emit("focus-updated", FocusUpdated { review_id: id });
        }
        Some("ai_review") => {
            let id = review_id(ctx)?;
            let conn = db.0.lock().unwrap();
            ensure_draft(&conn, id)?;
            // One layer per review at a time, whichever layer it is.
            let running: Option<String> = conn
                .query_row(
                    "SELECT ro.key FROM routine_run r JOIN routine ro ON ro.id = r.routine_id
                     WHERE ro.handler = 'ai_review' AND r.context_key = ?1 AND r.status IN ('queued', 'running')",
                    params![light.key],
                    |r| r.get(0),
                )
                .ok();
            if let Some(key) = running {
                let running = key
                    .strip_prefix(AI_REVIEW_PREFIX)
                    .unwrap_or(&key)
                    .to_string();
                return Err(AppError::Other(format!(
                    "an AI review ({running}) is already running for this review"
                )));
            }
            drop(conn);
            emit_ai_review(app, id, layer(routine), "running", None, None);
        }
        Some("image_diff_report") => {
            let id = review_id(ctx)?;
            let dir = image_diff_dir(app, id);
            let manifest = store::read_manifest(&dir)
                .ok_or_else(|| AppError::Other("generate the image diffs first".into()))?;
            if !manifest
                .files
                .iter()
                .any(|f| f.skipped.is_none() && f.mismatch_px > 0)
            {
                return Err(AppError::Other("no changed pixels to describe".into()));
            }
            if active_image_diff_report(&db.0.lock().unwrap(), id) {
                return Err(AppError::Other(
                    "an image diff report is already running for this review".into(),
                ));
            }
            emit_report(app, id, "running", None);
        }
        Some(explainer::PR_HANDLER) => {
            if ctx.kind == "review" {
                let detail = review::load_detail(&db.0.lock().unwrap(), review_id(ctx)?)?;
                if detail.target.kind != "github_pr" && existing_dir(detail.local_path).is_none() {
                    return Err(AppError::Other(
                        "a local review needs its repository's clone: link it in Repositories"
                            .into(),
                    ));
                }
            }
            emit_explainer(app, "pr", ctx, "running", None, None);
        }
        Some(explainer::PLAN_HANDLER) => {
            linked_plan_path(&db.0.lock().unwrap(), &ctx.id)?;
            emit_explainer(app, "plan", ctx, "running", None, None);
        }
        _ => {}
    }
    Ok(())
}

fn image_diff_dir(app: &AppHandle, review_id: i64) -> PathBuf {
    store::cache_dir(&app.state::<DbPath>().0, review_id)
}

/// The launch failed after `pre_launch` succeeded.
pub fn rollback(app: &AppHandle, routine: &Routine, ctx: &ContextRef, error: &str) {
    if matches!(
        routine.handler.as_deref(),
        Some(explainer::PR_HANDLER | explainer::PLAN_HANDLER)
    ) {
        let kind = explainer_kind(routine);
        emit_explainer(app, kind, ctx, "failed", Some(error.to_string()), None);
        return;
    }
    let Ok(id) = review_id(ctx) else { return };
    match routine.handler.as_deref() {
        Some("focus") => {
            let _ = finish_generation(
                &app.state::<Db>().0.lock().unwrap(),
                id,
                Some(error.to_string()),
            );
            let _ = app.emit("focus-updated", FocusUpdated { review_id: id });
        }
        Some("ai_review") => emit_ai_review(
            app,
            id,
            layer(routine),
            "failed",
            Some(error.to_string()),
            None,
        ),
        Some("image_diff_report") => emit_report(app, id, "failed", Some(error.to_string())),
        _ => {}
    }
}

fn emit_ai_review(
    app: &AppHandle,
    review_id: i64,
    layer: String,
    status: &'static str,
    error: Option<String>,
    summary: Option<String>,
) {
    let _ = app.emit(
        "ai-review-updated",
        AiReviewUpdated {
            review_id,
            layer,
            status,
            error,
            summary,
        },
    );
}

fn scratch_for(prefix: &str, id: i64) -> AppResult<PathBuf> {
    // Canonical so path rules match (macOS /var → /private/var).
    let dir = std::env::temp_dir()
        .canonicalize()?
        .join(format!("{prefix}-{id}"));
    std::fs::create_dir_all(&dir)?;
    Ok(dir)
}

/// Working directory of review-scoped jobs: the linked clone, else a throwaway directory.
fn review_cwd(app: &AppHandle, id: i64, tag: &str) -> AppResult<PathBuf> {
    let local = review_local_path(&app.state::<Db>().0.lock().unwrap(), id)?;
    match local {
        Some(p) if std::path::Path::new(&p).exists() => Ok(PathBuf::from(p)),
        _ => {
            let dir = std::env::temp_dir().join(format!("codereview_{tag}_{id}"));
            std::fs::create_dir_all(&dir)?;
            Ok(dir)
        }
    }
}

pub fn prepare(app: &AppHandle, routine: &Routine, run: &RoutineRun) -> AppResult<Prep> {
    let mut prep = Prep::default();
    match routine.handler.as_deref() {
        Some("overview") => {
            let (snapshot, ids) = {
                let db = app.state::<Db>();
                let conn = db.0.lock().unwrap();
                overview::build_snapshot(&board_list_impl(&conn)?, crate::clock::now())
            };
            if ids.is_empty() {
                return Err(AppError::Other("no open cards on the board".into()));
            }
            OVERVIEW_IDS
                .lock()
                .unwrap()
                .get_or_insert_with(HashMap::new)
                .insert(run.id, ids);
            prep.vars.push(("snapshot".into(), snapshot));
            prep.cwd = Some(std::env::temp_dir().join("codereview_overview"));
            std::fs::create_dir_all(prep.cwd.as_ref().unwrap())?;
        }
        Some("focus") => {
            let id = review_id(&run.context)?;
            // Plans go through a file: Claude Code refuses Bash commands that carry inline JSON.
            let scratch = scratch_for("codereview-focus", id)?;
            let plan = scratch.join("plan.json").display().to_string();
            prep.extra_tools
                .push(format!("Edit(/{}/**)", scratch.display()));
            prep.system_suffix = format!(
                "\n\n---\n\nApp mode. Review id = {id}. Do not create or open reviews. \
                 The `cr` CLI on PATH already points at the app's database. \
                 Write the plan with the Write tool to `{plan}` (the only writable path), then run \
                 `cr focus set {id} --file {plan}`."
            );
            prep.cwd = Some(review_cwd(app, id, "focus")?);
            prep.extra_dirs.push(scratch.clone());
            prep.cleanup.push(scratch);
        }
        Some("ai_review") => {
            let id = review_id(&run.context)?;
            prep.cwd = Some(review_cwd(app, id, "ai_review")?);
            prep.extra_dirs.push(scratch_for("cr", id)?);
            if let Some(home) = dirs::home_dir() {
                prep.extra_dirs
                    .push(home.join(".claude/skills/local-review"));
                prep.extra_dirs
                    .push(home.join(".claude/plugins/cache/openai-codex"));
            }
        }
        Some("image_diff_report") => {
            let id = review_id(&run.context)?;
            let dir = image_diff_dir(app, id).canonicalize()?;
            let report = dir.join(report::RAW);
            // The raw report may be rewritten by a previous run's leftovers: start clean.
            let _ = std::fs::remove_file(&report);
            prep.extra_tools
                .push(format!("Edit(/{})", report.display()));
            prep.system_suffix = format!(
                "\n\n---\n\nApp mode. Review id = {id}. The image diffs are in `{}` (your working directory). \
                 Write the report with the Write tool to `{}` (the only writable path).",
                dir.display(),
                report.display()
            );
            prep.cwd = Some(dir.clone());
            prep.extra_dirs.push(dir);
        }
        Some(h @ (explainer::PR_HANDLER | explainer::PLAN_HANDLER)) => {
            let target = explainer_target(app, routine, run)?;
            prep = if h == explainer::PR_HANDLER {
                prepare_pr_explainer(app, &target)?
            } else {
                prepare_plan_explainer(app, &target)?
            };
        }
        Some("address_pr_comments") => {
            let db = app.state::<Db>();
            let target_id = pr_target_id(&db, &run.context)?;
            let reply = review::latest_draft_or_new_review(&db, target_id)?;
            prep.vars
                .push(("reply_review_id".into(), reply.id.to_string()));
        }
        Some("issue_plan") => {
            // The plan lands in the notes vault, outside the clone the run starts in: grant exactly that tree.
            let s = routine_settings(&app.state::<Db>().0.lock().unwrap());
            let root = canonical_dir(&s.notes_root)?;
            let plans = canonical_dir(&s.plans_dir)?;
            for dir in [&root, &plans] {
                prep.extra_tools
                    .push(format!("Write(/{}/**)", dir.display()));
                prep.extra_tools
                    .push(format!("Edit(/{}/**)", dir.display()));
            }
            prep.extra_dirs.push(root.clone());
            if !plans.starts_with(&root) {
                prep.extra_dirs.push(plans);
            }
        }
        _ => {}
    }
    Ok(prep)
}

/// A configured directory (`~/` allowed), created when missing, in canonical form so path rules match.
fn canonical_dir(configured: &str) -> AppResult<PathBuf> {
    let dir = PathBuf::from(crate::commands::repo::expand_home(configured));
    std::fs::create_dir_all(&dir)?;
    Ok(dir.canonicalize()?)
}

/// Post-process a run that ended (not on app exit: the row is settled elsewhere).
pub fn finish(
    app: &AppHandle,
    routine: &Routine,
    run: &RoutineRun,
    status: &str,
    text: &str,
    error: Option<&str>,
    usage: &RunUsage,
) {
    let succeeded = matches!(status, "ok" | "needs_attention");
    let failure = || {
        error
            .map(str::to_string)
            .unwrap_or_else(|| format!("the run ended: {status}"))
    };
    match routine.handler.as_deref() {
        Some("overview") => {
            let ids = OVERVIEW_IDS
                .lock()
                .unwrap()
                .as_mut()
                .and_then(|m| m.remove(&run.id))
                .unwrap_or_default();
            if succeeded && !text.trim().is_empty() {
                let db = app.state::<Db>();
                let conn = db.0.lock().unwrap();
                let model = effective_model(&conn, run, routine);
                let saved = conn.execute(
                    "INSERT INTO board_overview (id, markdown, generated_at, model, card_count, input_tokens, output_tokens, cost_usd, card_ids)
                     VALUES (1, ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
                     ON CONFLICT(id) DO UPDATE SET markdown = excluded.markdown, generated_at = excluded.generated_at,
                       model = excluded.model, card_count = excluded.card_count, input_tokens = excluded.input_tokens,
                       output_tokens = excluded.output_tokens, cost_usd = excluded.cost_usd, card_ids = excluded.card_ids",
                    params![
                        text,
                        crate::clock::now_rfc3339(),
                        (!model.is_empty()).then_some(model),
                        ids.len() as i64,
                        usage.input_tokens,
                        usage.output_tokens,
                        usage.cost_usd,
                        serde_json::to_string(&ids).unwrap_or_else(|_| "[]".into())
                    ],
                );
                if let Err(e) = saved {
                    log::warn!(target: "routines", "run {}: storing the overview failed: {e}", run.id);
                }
            }
        }
        Some("focus") => {
            if let Ok(id) = review_id(&run.context) {
                // `cr focus set` already flipped the status to ready on success; a row still
                // `generating` means the run failed or never submitted a plan.
                let err = (!succeeded).then(failure);
                let _ = finish_generation(&app.state::<Db>().0.lock().unwrap(), id, err);
                let _ = app.emit("focus-updated", FocusUpdated { review_id: id });
            }
        }
        Some("ai_review") => {
            if let Ok(id) = review_id(&run.context) {
                if succeeded {
                    emit_ai_review(
                        app,
                        id,
                        layer(routine),
                        "done",
                        None,
                        Some(text.to_string()),
                    );
                } else {
                    emit_ai_review(app, id, layer(routine), "failed", Some(failure()), None);
                }
            }
        }
        Some("address_pr_comments") => {
            if succeeded && !text.trim().is_empty() {
                if let Err(e) = open_fixup_review(app, run, text.trim()) {
                    log::warn!(target: "routines", "run {}: opening the fixup review failed: {e}", run.id);
                }
            }
        }
        Some("image_diff_report") => {
            if let Ok(id) = review_id(&run.context) {
                let outcome = if succeeded {
                    report::finalize(&image_diff_dir(app, id))
                        .map(|_| ())
                        .map_err(|e| e.to_string())
                } else {
                    Err(failure())
                };
                match outcome {
                    Ok(()) => emit_report(app, id, "done", None),
                    Err(e) => emit_report(app, id, "failed", Some(e)),
                }
            }
        }
        Some(explainer::PR_HANDLER | explainer::PLAN_HANDLER) => {
            let outcome = if succeeded { Ok(()) } else { Err(failure()) };
            finish_explainer(app, routine, run, outcome);
        }
        _ => {}
    }
}

/// `finish` for a run that never reached `finalize` (a queued run dropped by Stop).
pub fn finish_dropped(app: &AppHandle, run_id: i64) {
    let loaded = {
        let db = app.state::<Db>();
        let conn = db.0.lock().unwrap();
        get_run(&conn, run_id).and_then(|run| super::get(&conn, run.routine_id).map(|r| (run, r)))
    };
    if let Ok((run, routine)) = loaded {
        finish(
            app,
            &routine,
            &run,
            "killed",
            "",
            Some("stopped before it started"),
            &RunUsage::default(),
        );
    }
}

/// Whether an image diff report run is queued or running for the review.
pub fn active_image_diff_report(conn: &rusqlite::Connection, review_id: i64) -> bool {
    conn.query_row(
        "SELECT 1 FROM routine_run r JOIN routine ro ON ro.id = r.routine_id
         WHERE ro.handler = 'image_diff_report' AND r.status IN ('queued', 'running')
           AND json_extract(r.context_json, '$.kind') = 'review'
           AND json_extract(r.context_json, '$.id') = ?1",
        params![review_id.to_string()],
        |_| Ok(()),
    )
    .is_ok()
}

/// The AI review layer running on a review, if any.
pub fn active_ai_review_layer(conn: &rusqlite::Connection, review_id: i64) -> Option<String> {
    conn.query_row(
        "SELECT ro.key FROM routine_run r JOIN routine ro ON ro.id = r.routine_id
         WHERE ro.handler = 'ai_review' AND r.status IN ('queued', 'running')
           AND json_extract(r.context_json, '$.kind') = 'review'
           AND json_extract(r.context_json, '$.id') = ?1",
        params![review_id.to_string()],
        |r| r.get::<_, String>(0),
    )
    .ok()
    .map(|k| k.strip_prefix(AI_REVIEW_PREFIX).unwrap_or(&k).to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ai::profiles::{save, AiProfileInput};
    use crate::db::open_memory;

    #[test]
    fn commits_ahead_counts_local_commits_past_origin() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();
        let git = |args: &[&str]| {
            let ok = std::process::Command::new("git")
                .args([
                    "-c",
                    "user.name=t",
                    "-c",
                    "user.email=t@t",
                    "-c",
                    "commit.gpgsign=false",
                ])
                .args(args)
                .current_dir(dir)
                .status()
                .unwrap()
                .success();
            assert!(ok, "git {args:?}");
        };
        git(&["init", "-q", "-b", "feat"]);
        git(&["commit", "-q", "--allow-empty", "-m", "base"]);
        git(&["update-ref", "refs/remotes/origin/feat", "HEAD"]);
        assert_eq!(commits_ahead(dir, "feat").unwrap(), 0);
        git(&["commit", "-q", "--allow-empty", "-m", "fix"]);
        git(&["commit", "-q", "--allow-empty", "-m", "fix 2"]);
        assert_eq!(commits_ahead(dir, "feat").unwrap(), 2);
        assert!(commits_ahead(dir, "missing").is_err());
    }

    fn profile(conn: &mut Connection, model: &str) -> i64 {
        let input = AiProfileInput {
            id: None,
            name: format!("p-{model}"),
            harness: "claude".into(),
            model: model.into(),
            settings: serde_json::json!({}),
            host_id: None,
            is_default: false,
        };
        save(conn, input).unwrap().id
    }

    fn routine(conn: &Connection, key: &str) -> Routine {
        crate::routines::seed(conn).unwrap();
        crate::routines::list(conn)
            .unwrap()
            .into_iter()
            .find(|r| r.key == key)
            .unwrap()
    }

    #[test]
    fn launch_model_order_is_launch_then_routine_then_profile_then_default_profile() {
        let mut conn = open_memory();
        let mut r = routine(&conn, "focus");
        conn.execute(
            "UPDATE ai_profile SET model = 'opus' WHERE is_default = 1",
            [],
        )
        .unwrap();

        // No profile of its own: the default profile's model.
        assert_eq!(launch_model(&conn, &r, ""), "opus");
        // Its own profile.
        r.profile_id = Some(profile(&mut conn, "haiku"));
        assert_eq!(launch_model(&conn, &r, ""), "haiku");
        // The routine's own model, then the launch override.
        r.model = "sonnet".into();
        assert_eq!(launch_model(&conn, &r, ""), "sonnet");
        assert_eq!(launch_model(&conn, &r, "fable"), "fable");
    }

    #[test]
    fn a_deleted_routine_profile_falls_back_to_the_default_profile() {
        let mut conn = open_memory();
        let mut r = routine(&conn, "focus");
        conn.execute(
            "UPDATE ai_profile SET model = 'opus' WHERE is_default = 1",
            [],
        )
        .unwrap();
        r.profile_id = Some(profile(&mut conn, "haiku"));
        conn.execute(
            "DELETE FROM ai_profile WHERE id = ?1",
            [r.profile_id.unwrap()],
        )
        .unwrap();
        assert_eq!(launch_model(&conn, &r, ""), "opus");
    }

    #[test]
    fn an_explainer_is_linked_on_its_card_once() {
        let conn = open_memory();
        conn.execute(
            "INSERT INTO board_card (id, type, tracked_at) VALUES ('c1', 'pr', 'now')",
            [],
        )
        .unwrap();
        for _ in 0..2 {
            link_explainer(&conn, "c1", "/x/1.html", "pr-explainer", "PR explainer").unwrap();
        }
        let meta = board::board_meta_list_impl(&conn, "c1").unwrap();
        assert_eq!(meta.len(), 1);
        assert_eq!(
            (meta[0].tag.as_deref(), meta[0].label.as_deref()),
            (Some("pr-explainer"), Some("PR explainer"))
        );
    }

    #[test]
    fn the_diff_source_names_gh_for_a_pr_and_pinned_shas_for_a_local_review() {
        let pr = Source::Pr {
            owner: "acme".into(),
            name: "widgets".into(),
            number: 4,
        };
        let text = diff_source(&pr, None, None);
        assert!(text.contains("gh pr diff 4 -R acme/widgets\n"));
        assert!(text.contains("gh api repos/acme/widgets/contents/"));
        let text = diff_source(&pr, Some(std::path::Path::new("/c")), None);
        assert!(text.contains("clone `/c`") && text.contains("git fetch origin pull/4/head"));
        let local = Source::Review {
            db_stem: "d".into(),
            id: 1,
        };
        let text = diff_source(
            &local,
            Some(std::path::Path::new("/c")),
            Some(("main", "b1", "feat", "h1")),
        );
        assert!(text.contains("git diff b1...h1\n") && text.contains("head `feat` at `h1`"));
    }

    #[test]
    fn explainer_prompts_fill_every_handler_variable() {
        let vars = [
            ("output", "/o.html"),
            ("assets", "/a"),
            ("shots", "/s"),
            ("diff_source", "SRC"),
            ("plan_path", "/p.md"),
            ("url", "u"),
            ("repo", "r"),
            ("number", "1"),
        ];
        for key in [explainer::PR_HANDLER, explainer::PLAN_HANDLER] {
            let d = super::super::DEFAULTS
                .iter()
                .find(|d| d.key == key)
                .unwrap();
            let text = crate::prompts::render(d.system_prompt, &vars);
            for name in [
                "output",
                "assets",
                "shots",
                "diff_source",
                "plan_path",
                "url",
                "repo",
                "number",
            ] {
                assert!(!text.contains(&format!("{{{{{name}}}}}")), "{key}: {name}");
            }
            assert!(text.contains("node /a/check.mjs /o.html /s"));
            assert!(text.contains("{{STEPS_TITLE}}"));
        }
    }

    #[test]
    fn an_adopted_run_dates_its_page_from_the_run_row() {
        let conn = open_memory();
        let r = routine(&conn, explainer::PR_HANDLER);
        conn.execute(
            "INSERT INTO routine_run (routine_id, context_type, context_key, context_json, status, queued_at, started_at)
             VALUES (?1, 'diff', 'review:1', '{\"kind\":\"review\",\"id\":\"1\",\"base_paths\":[]}', 'running', 'now', '2026-12-14T10:30:00Z')",
            params![r.id],
        )
        .unwrap();
        let run = get_run(&conn, conn.last_insert_rowid()).unwrap();
        let started = run_started(&run).unwrap();
        assert_eq!(
            started
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_secs(),
            1_797_244_200
        );
    }
}
