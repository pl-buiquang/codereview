//! Explainer pages written by the `pr_explainer` and `plan_explainer` routines: where they live
//! (`~/.codereview/explainers/`), their sidecar (the head they were generated for), the forked check
//! assets, the status a review shows, and the `crexp://` resolver the review pane loads them through.

use std::path::{Component, Path, PathBuf};

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, State};

use crate::commands::review;
use crate::db::{Db, DbPath};
use crate::error::{AppError, AppResult};

pub const EVENT: &str = "explainer-updated";
pub const PR_HANDLER: &str = "pr_explainer";
pub const PLAN_HANDLER: &str = "plan_explainer";

const TEMPLATE: &str = include_str!("routines/builtin/explainer/template.html");
const CHECK: &str = include_str!("routines/builtin/explainer/check.mjs");
const PACKAGE: &str = include_str!("routines/builtin/explainer/package.json");

const ASSETS: &str = "_assets";
const SHOTS: &str = "_shots";

/// `~/.codereview/explainers`, shared by the dev and release builds.
pub fn root() -> AppResult<PathBuf> {
    dirs::home_dir()
        .map(|h| h.join(".codereview").join("explainers"))
        .ok_or_else(|| AppError::Other("no home directory".into()))
}

/// What an explainer page explains, which decides where it lives.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Source {
    /// A GitHub PR: one page per PR, shared by its card and every review of it.
    Pr {
        owner: String,
        name: String,
        number: i64,
    },
    /// A local virtual-PR review. Per database: the dev and release builds number reviews apart.
    Review { db_stem: String, id: i64 },
    /// A plan file linked to an issue of `repo` (`owner/name`).
    Plan { repo: String, stem: String },
}

fn segment(s: &str) -> String {
    let cleaned: String = s
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.') {
                c
            } else {
                '_'
            }
        })
        .collect();
    let cleaned = cleaned.trim_start_matches('.');
    if cleaned.is_empty() {
        "_".into()
    } else {
        cleaned.to_string()
    }
}

impl Source {
    /// Path of the page relative to the root.
    pub fn rel(&self) -> PathBuf {
        match self {
            Source::Pr {
                owner,
                name,
                number,
            } => Path::new("pr")
                .join(segment(&owner.to_lowercase()))
                .join(segment(&name.to_lowercase()))
                .join(format!("{number}.html")),
            Source::Review { db_stem, id } => Path::new("review")
                .join(segment(db_stem))
                .join(format!("{id}.html")),
            Source::Plan { repo, stem } => {
                let (owner, name) = repo.split_once('/').unwrap_or(("_", repo.as_str()));
                Path::new("plan")
                    .join(segment(&owner.to_lowercase()))
                    .join(segment(&name.to_lowercase()))
                    .join(format!("{}.html", segment(stem)))
            }
        }
    }

    pub fn html(&self, root: &Path) -> PathBuf {
        root.join(self.rel())
    }

    /// Where the check writes this page's screenshots.
    pub fn shots(&self, root: &Path) -> PathBuf {
        let flat = self
            .rel()
            .with_extension("")
            .components()
            .map(|c| c.as_os_str().to_string_lossy().into_owned())
            .collect::<Vec<_>>()
            .join("-");
        root.join(SHOTS).join(flat)
    }
}

/// What a page was generated for, next to it as `<page>.json`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Sidecar {
    pub head_sha: Option<String>,
    pub generated_at: String,
    pub run_id: i64,
}

fn sidecar_path(html: &Path) -> PathBuf {
    html.with_extension("json")
}

pub fn read_sidecar(html: &Path) -> Option<Sidecar> {
    serde_json::from_str(&std::fs::read_to_string(sidecar_path(html)).ok()?).ok()
}

pub fn write_sidecar(html: &Path, sidecar: &Sidecar) -> AppResult<()> {
    std::fs::write(
        sidecar_path(html),
        serde_json::to_string_pretty(sidecar).map_err(|e| AppError::Other(e.to_string()))?,
    )?;
    Ok(())
}

/// Write the template and the check script under `<root>/_assets` when they differ from the
/// shipped ones. `node_modules` (Playwright) is installed there by the run on first use.
pub fn ensure_assets(root: &Path) -> AppResult<PathBuf> {
    let dir = root.join(ASSETS);
    std::fs::create_dir_all(&dir)?;
    for (name, text) in [
        ("template.html", TEMPLATE),
        ("check.mjs", CHECK),
        ("package.json", PACKAGE),
    ] {
        let path = dir.join(name);
        if std::fs::read_to_string(&path).ok().as_deref() != Some(text) {
            std::fs::write(&path, text)?;
        }
    }
    Ok(dir)
}

/// The page a review shows: its PR's for a GitHub PR, its own for a local review.
pub fn review_source(conn: &Connection, db_stem: &str, review_id: i64) -> AppResult<Source> {
    let detail = review::load_detail(conn, review_id)?;
    Ok(
        match (
            detail.target.kind.as_str(),
            detail.remote_owner,
            detail.remote_name,
            detail.target.github_pr_number,
        ) {
            ("github_pr", Some(owner), Some(name), Some(number)) => Source::Pr {
                owner,
                name,
                number,
            },
            _ => Source::Review {
                db_stem: db_stem.to_string(),
                id: review_id,
            },
        },
    )
}

/// The live head of a PR in the mirror.
pub fn mirror_head(conn: &Connection, owner: &str, name: &str, number: i64) -> Option<String> {
    conn.query_row(
        "SELECT p.head_sha FROM gh_pr p JOIN repository r ON r.id = p.repo_id
         WHERE r.remote_owner = ?1 COLLATE NOCASE AND r.remote_name = ?2 COLLATE NOCASE AND p.number = ?3",
        params![owner, name, number],
        |r| r.get::<_, Option<String>>(0),
    )
    .optional()
    .ok()
    .flatten()
    .flatten()
}

/// The head a page of this source should match: the PR's live head, else the review's pin.
pub fn current_head(conn: &Connection, source: &Source, review_id: Option<i64>) -> Option<String> {
    let pinned = || {
        review_id.and_then(|id| {
            conn.query_row(
                "SELECT head_sha FROM review WHERE id = ?1",
                params![id],
                |r| r.get::<_, Option<String>>(0),
            )
            .ok()
            .flatten()
        })
    };
    match source {
        Source::Pr {
            owner,
            name,
            number,
        } => mirror_head(conn, owner, name, *number).or_else(pinned),
        Source::Review { .. } => pinned(),
        Source::Plan { .. } => None,
    }
}

pub fn db_stem(db_path: &Path) -> String {
    db_path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("codereview")
        .to_string()
}

#[derive(Debug, Serialize, PartialEq)]
pub struct ExplainerStatus {
    /// `none`, `running`, `ready` or `stale` (generated for another head).
    pub state: &'static str,
    pub generated_at: Option<String>,
    /// Absolute path of the page, when it exists.
    pub path: Option<String>,
    /// Path under the root, for `crexp://`.
    pub rel: Option<String>,
}

pub fn status_of(
    root: &Path,
    source: &Source,
    head: Option<&str>,
    running: bool,
) -> ExplainerStatus {
    let html = source.html(root);
    let exists = html.is_file();
    let sidecar = exists.then(|| read_sidecar(&html)).flatten();
    let state = if running {
        "running"
    } else if !exists {
        "none"
    } else {
        match (sidecar.as_ref().and_then(|s| s.head_sha.as_deref()), head) {
            (Some(a), Some(b)) if a != b => "stale",
            _ => "ready",
        }
    };
    ExplainerStatus {
        state,
        generated_at: sidecar.map(|s| s.generated_at),
        path: exists.then(|| html.display().to_string()),
        rel: exists.then(|| source.rel().to_string_lossy().replace('\\', "/")),
    }
}

/// Whether a run of `handler` is queued or running on a context key.
pub fn active_run(conn: &Connection, handler: &str, context_key: &str) -> bool {
    conn.query_row(
        "SELECT 1 FROM routine_run r JOIN routine ro ON ro.id = r.routine_id
         WHERE ro.handler = ?1 AND r.context_key = ?2 AND r.status IN ('queued', 'running')",
        params![handler, context_key],
        |_| Ok(()),
    )
    .is_ok()
}

/// The routine context key of a review: its PR's when it reviews a GitHub PR.
fn review_context_key(source: &Source, review_id: i64) -> String {
    match source {
        Source::Pr {
            owner,
            name,
            number,
        } => crate::routines::context::pr_key(owner, name, *number),
        _ => format!("review:{review_id}"),
    }
}

#[tauri::command(async)]
pub fn explainer_status(
    review_id: i64,
    db: State<Db>,
    db_path: State<DbPath>,
) -> AppResult<ExplainerStatus> {
    let conn = db.0.lock().unwrap();
    let source = review_source(&conn, &db_stem(&db_path.0), review_id)?;
    let head = current_head(&conn, &source, Some(review_id));
    let running = active_run(&conn, PR_HANDLER, &review_context_key(&source, review_id));
    Ok(status_of(&root()?, &source, head.as_deref(), running))
}

/// Start the PR explainer routine on a review (its PR's page, or its own for a local review).
#[tauri::command]
pub fn explainer_run(
    review_id: i64,
    model: Option<String>,
    app: AppHandle,
    db: State<Db>,
) -> AppResult<()> {
    let routine = crate::commands::routines::builtin(&db, PR_HANDLER)?;
    let ctx = crate::routines::context::ContextRef {
        kind: "review".into(),
        id: review_id.to_string(),
        base_paths: vec![],
    };
    crate::commands::routines::launch(&app, &routine, &ctx, "", model.as_deref().unwrap_or(""))?;
    Ok(())
}

/// Resolve a `crexp://` request path to a page under the root: `.html` only, never the assets.
pub fn resolve_asset(root: &Path, request_path: &str) -> Option<PathBuf> {
    let rel = request_path.trim_start_matches('/');
    let rel = percent_decode(rel)?;
    if !rel.to_ascii_lowercase().ends_with(".html") || rel.contains('\\') {
        return None;
    }
    let rel = Path::new(&rel);
    if !rel.components().all(|c| matches!(c, Component::Normal(_))) {
        return None;
    }
    if rel
        .components()
        .next()
        .is_some_and(|c| c.as_os_str().to_string_lossy().starts_with('_'))
    {
        return None;
    }
    let root = root.canonicalize().ok()?;
    let file = root.join(rel).canonicalize().ok()?;
    file.starts_with(&root).then_some(file)
}

fn percent_decode(s: &str) -> Option<String> {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            let hex = std::str::from_utf8(bytes.get(i + 1..i + 3)?).ok()?;
            out.push(u8::from_str_radix(hex, 16).ok()?);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

/// File metadata a review chat may read: explainer pages and plans.
const CHAT_TAGS: &[&str] = &["pr-explainer", "explainer", "plan"];

/// What a review chat should know about the explainers and plans of its review: a system prompt
/// section, and the directories it needs to read them.
pub fn chat_context(conn: &Connection, db_stem: &str, review_id: i64) -> (String, Vec<PathBuf>) {
    let Ok(source) = review_source(conn, db_stem, review_id) else {
        return (String::new(), Vec::new());
    };
    let mut lines = Vec::new();
    let mut files: Vec<PathBuf> = Vec::new();
    if let Ok(root) = root() {
        let head = current_head(conn, &source, Some(review_id));
        let status = status_of(&root, &source, head.as_deref(), false);
        if let Some(path) = status.path {
            let outdated = if status.state == "stale" {
                ", outdated: drawn for an earlier head"
            } else {
                ""
            };
            lines.push(format!(
                "- PR explainer of this review: `{path}` (generated {}{outdated})",
                status
                    .generated_at
                    .as_deref()
                    .unwrap_or("at an unknown time")
            ));
            files.push(PathBuf::from(path));
        }
    }
    let mut lookup = String::new();
    let mut artifacts = String::new();
    if let Source::Pr {
        owner,
        name,
        number,
    } = &source
    {
        let card = crate::commands::board::find_card_id(conn, owner, name, *number)
            .ok()
            .flatten();
        for meta in card.iter().flat_map(|id| card_and_issue_meta(conn, id)) {
            let tag = meta.tag.as_deref().unwrap_or_default();
            if meta.kind != "file" || !CHAT_TAGS.contains(&tag) {
                continue;
            }
            let path = PathBuf::from(crate::commands::repo::expand_home(&meta.value));
            if files.contains(&path) || !path.is_file() {
                continue;
            }
            lines.push(format!(
                "- {} (`{tag}`): `{}`",
                meta.label.as_deref().unwrap_or(tag),
                path.display()
            ));
            files.push(path);
        }
        lookup = format!(
            "\nThey come from the PR's board card: `cr --json board show {owner}/{name}#{number}` lists its `meta` \
             and the `inherited_meta` of its linked issue (`file` items tagged `pr-explainer`, `explainer` or `plan`). \
             Run it again when the user says one was added since this chat started.\n"
        );
        artifacts = crate::gh_artifacts::chat_section(conn, owner, name, *number);
    }
    if lines.is_empty() {
        lines.push("- None yet for this review.".into());
    }
    let section = format!(
        "\n## Explainers and plans\n\
         Visual explainers (HTML pages drawn for a human reviewer) and implementation plans of this review. \
         When the user asks about one, Read it first: in an explainer, read the text and the mermaid diagram \
         sources, skip the CSS and scripts.\n{}\n{lookup}{artifacts}",
        lines.join("\n")
    );
    let mut dirs: Vec<PathBuf> = Vec::new();
    for f in files {
        let dir = if f.is_dir() {
            Some(f)
        } else {
            f.parent().map(PathBuf::from)
        };
        if let Some(d) = dir.and_then(|d| d.canonicalize().ok()) {
            if !dirs.iter().any(|x| d.starts_with(x)) {
                dirs.retain(|x| !x.starts_with(&d));
                dirs.push(d);
            }
        }
    }
    (section, dirs)
}

/// A card's metadata, then that of the issues it is linked to.
fn card_and_issue_meta(conn: &Connection, card_id: &str) -> Vec<crate::db::models::BoardMetaRow> {
    let mut all = crate::commands::board::board_meta_list_impl(conn, card_id).unwrap_or_default();
    let issues: Vec<String> = conn
        .prepare("SELECT issue_id FROM board_link WHERE pr_id = ?1")
        .and_then(|mut stmt| {
            stmt.query_map(params![card_id], |r| r.get(0))?
                .collect::<rusqlite::Result<_>>()
        })
        .unwrap_or_default();
    for issue in issues {
        all.extend(crate::commands::board::board_meta_list_impl(conn, &issue).unwrap_or_default());
    }
    all
}

/// Remove a deleted local review's page. PR pages belong to the PR and stay.
pub fn forget_review(conn: &Connection, review_id: i64) {
    let Some(db_path) = conn.path().filter(|p| !p.is_empty()) else {
        return;
    };
    let Ok(root) = root() else { return };
    let source = Source::Review {
        db_stem: db_stem(Path::new(db_path)),
        id: review_id,
    };
    let html = source.html(&root);
    let static_copy = crate::gh_artifacts::publish::static_path(&html);
    for path in [sidecar_path(&html), static_copy, html] {
        if let Err(e) = std::fs::remove_file(&path) {
            if e.kind() != std::io::ErrorKind::NotFound {
                log::warn!(target: "explainer", "removing {}: {e}", path.display());
            }
        }
    }
    let _ = std::fs::remove_dir_all(source.shots(&root));
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("cr-explainer-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    fn pr() -> Source {
        Source::Pr {
            owner: "Acme".into(),
            name: "Widgets".into(),
            number: 12,
        }
    }

    #[test]
    fn pages_live_per_pr_per_local_review_and_per_plan() {
        assert_eq!(pr().rel(), Path::new("pr/acme/widgets/12.html"));
        assert_eq!(
            Source::Review {
                db_stem: "codereview-dev".into(),
                id: 7
            }
            .rel(),
            Path::new("review/codereview-dev/7.html")
        );
        assert_eq!(
            Source::Plan {
                repo: "acme/widgets".into(),
                stem: "01-add search".into()
            }
            .rel(),
            Path::new("plan/acme/widgets/01-add_search.html")
        );
        assert_eq!(
            pr().shots(Path::new("/r")),
            Path::new("/r/_shots/pr-acme-widgets-12")
        );
    }

    #[test]
    fn status_is_stale_once_the_head_moves() {
        let root = tmp("status");
        assert_eq!(status_of(&root, &pr(), Some("a"), false).state, "none");
        let html = pr().html(&root);
        std::fs::create_dir_all(html.parent().unwrap()).unwrap();
        std::fs::write(&html, "<html></html>").unwrap();
        write_sidecar(
            &html,
            &Sidecar {
                head_sha: Some("a".into()),
                generated_at: "t".into(),
                run_id: 1,
            },
        )
        .unwrap();
        let ready = status_of(&root, &pr(), Some("a"), false);
        assert_eq!(
            (
                ready.state,
                ready.rel.as_deref(),
                ready.generated_at.as_deref()
            ),
            ("ready", Some("pr/acme/widgets/12.html"), Some("t"))
        );
        assert_eq!(status_of(&root, &pr(), Some("b"), false).state, "stale");
        assert_eq!(status_of(&root, &pr(), None, false).state, "ready");
        assert_eq!(status_of(&root, &pr(), Some("a"), true).state, "running");
    }

    #[test]
    fn crexp_serves_only_pages_inside_the_root() {
        let root = tmp("resolve");
        let html = pr().html(&root);
        std::fs::create_dir_all(html.parent().unwrap()).unwrap();
        std::fs::write(&html, "x").unwrap();
        std::fs::create_dir_all(root.join("_assets")).unwrap();
        std::fs::write(root.join("_assets/template.html"), "x").unwrap();
        std::fs::write(root.join("pr/acme/widgets/12.json"), "{}").unwrap();
        assert!(resolve_asset(&root, "/pr/acme/widgets/12.html").is_some());
        assert!(resolve_asset(&root, "/pr%2Facme/widgets/12.html").is_some());
        assert!(resolve_asset(&root, "/pr/acme/widgets/12.json").is_none());
        assert!(resolve_asset(&root, "/_assets/template.html").is_none());
        assert!(resolve_asset(&root, "/pr/../pr/acme/widgets/12.html").is_none());
        assert!(resolve_asset(&root, "/pr/acme/widgets/13.html").is_none());
    }

    #[test]
    fn assets_are_written_once_and_refreshed_when_changed() {
        let root = tmp("assets");
        let dir = ensure_assets(&root).unwrap();
        assert_eq!(
            std::fs::read_to_string(dir.join("template.html")).unwrap(),
            TEMPLATE
        );
        std::fs::write(dir.join("check.mjs"), "old").unwrap();
        ensure_assets(&root).unwrap();
        assert_eq!(
            std::fs::read_to_string(dir.join("check.mjs")).unwrap(),
            CHECK
        );
    }

    #[test]
    fn a_pr_review_chat_is_told_where_the_linked_plan_is_and_may_read_it() {
        let conn = crate::db::open_memory();
        conn.execute(
            "INSERT INTO repository (local_path, remote_owner, remote_name, default_branch, added_at)
             VALUES ('/repo', 'acme-explainer-test', 'widgets', 'main', 'now')",
            [],
        )
        .unwrap();
        let repo = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO gh_pr (node_id, repo_id, number, title, url, head_sha, fetched_at)
             VALUES ('PR_x', ?1, 7, 't', 'u', 'h1', 'now')",
            params![repo],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO target (repo_id, kind, github_pr_number, title, base_ref, head_ref, created_at)
             VALUES (?1, 'github_pr', 7, 'pr', 'main', 'feat', 'now')",
            params![repo],
        )
        .unwrap();
        let target = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO review (target_id, body, status, base_sha, head_sha, created_at, updated_at)
             VALUES (?1, '', 'draft', 'b1', 'h1', 'now', 'now')",
            params![target],
        )
        .unwrap();
        let review = conn.last_insert_rowid();
        for (id, typ) in [("PR_x", "pr"), ("I_x", "issue")] {
            conn.execute(
                "INSERT INTO board_card (id, type, tracked_at) VALUES (?1, ?2, 'now')",
                params![id, typ],
            )
            .unwrap();
        }
        conn.execute(
            "INSERT INTO board_link (issue_id, pr_id, source) VALUES ('I_x', 'PR_x', 'manual')",
            [],
        )
        .unwrap();
        let dir = tmp("chat");
        let plan = dir.join("07-plan.md");
        std::fs::write(&plan, "# plan").unwrap();
        crate::commands::board::board_meta_add_impl(
            &conn,
            "I_x",
            "file",
            &plan.display().to_string(),
            Some("plan"),
            Some("Plan"),
            None,
        )
        .unwrap();

        let (section, dirs) = chat_context(&conn, "db", review);
        assert!(section.contains(&format!("- Plan (`plan`): `{}`", plan.display())));
        assert!(section.contains("cr --json board show acme-explainer-test/widgets#7"));
        assert_eq!(dirs, vec![dir.canonicalize().unwrap()]);
    }
}
