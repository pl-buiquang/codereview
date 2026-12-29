use std::collections::{HashMap, HashSet};

use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use tauri::State;

use std::path::Path;

use crate::ai::profiles::{self, Feature};
use crate::ai::{
    self, Access, Harness, OneShot, SessionMode, SystemPrompt, SystemPromptMode, ToolPolicy,
    TurnResult,
};
use crate::claude_sessions::{self, AgentSession};
use crate::db::Db;
use crate::error::{AppError, AppResult};
use crate::session_summaries::{self, SessionSummary};
use crate::terminal;

#[derive(Debug, Serialize)]
pub struct SessionsSnapshot {
    pub sessions: Vec<AgentSession>,
    pub card_sessions: Vec<CardSession>,
}

/// Live + history sessions and which board cards the live ones belong to,
/// from a single (expensive) live-session scan.
#[tauri::command]
pub async fn list_claude_sessions(
    history_days: u32,
    summary_dir: Option<String>,
    db: State<'_, Db>,
    db_path: State<'_, crate::db::DbPath>,
) -> AppResult<SessionsSnapshot> {
    let ((cards, meta), generated) = {
        let conn = db.0.lock().unwrap();
        (load_session_cards(&conn)?, load_generated_summaries(&conn)?)
    };
    let agents = claude_sessions::agents();
    let (mut sessions, mut exclude) = claude_sessions::live_sessions_and_hidden(&agents);
    let card_sessions = match_card_sessions(&cards, &meta, &sessions);
    // Other harnesses give the basics only (no history, summaries or card links).
    sessions.extend(ai::live_sessions_except("claude"));
    exclude.extend(sessions.iter().map(|s| s.session_id.clone()));
    let mut summaries = summary_dir
        .map(|d| d.trim().to_string())
        .filter(|d| !d.is_empty())
        .map(|d| {
            session_summaries::load(std::path::Path::new(&crate::commands::repo::expand_home(
                &d,
            )))
        })
        .unwrap_or_default();
    sessions.extend(claude_sessions::history_sessions(
        history_days,
        &exclude,
        &mut summaries,
        Some(&claude_sessions::transcript_cache_file(&db_path.0)),
    ));
    claude_sessions::apply_generated_summaries(&mut sessions, &generated);
    Ok(SessionsSnapshot {
        sessions,
        card_sessions,
    })
}

fn load_generated_summaries(conn: &Connection) -> AppResult<HashMap<String, SessionSummary>> {
    let mut stmt =
        conn.prepare("SELECT session_id, title, body, generated_at FROM live_session_summary")?;
    let rows = stmt
        .query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                SessionSummary {
                    title: r.get(1)?,
                    body: r.get(2)?,
                    date: Some(r.get(3)?),
                    generated: true,
                    cost: None,
                    path: None,
                },
            ))
        })?
        .collect::<Result<_, _>>()?;
    Ok(rows)
}

/// Forking reuses the live session's prompt cache only while it is still warm.
const FORK_MAX_AGE_MS: i64 = 5 * 60 * 1000;
const EXTRACT_MAX_BYTES: usize = 400_000;
const EXTRACT_MODEL: &str = "haiku";

fn session_tag(variant: &str, session: &AgentSession) -> crate::run_usage::RunTag {
    let project = session
        .cwd
        .trim_end_matches('/')
        .rsplit('/')
        .next()
        .unwrap_or("");
    let short: String = session.session_id.chars().take(8).collect();
    crate::run_usage::RunTag::new("session_summary")
        .variant(variant)
        .label(format!("{project} ({short})"))
}

fn fork_request<'a>(
    session: &'a AgentSession,
    prompt: &'a str,
    harness: &'static str,
) -> OneShot<'a> {
    OneShot {
        model: "",
        system_prompt: None,
        system_prompt_mode: SystemPromptMode::Append,
        file_tag: "fork_summary",
        prompt,
        cwd: Path::new(&session.cwd),
        extra_dirs: Vec::new(),
        tools: ToolPolicy::Allowlist(Vec::new()),
        access: Access::Default,
        session: SessionMode::Fork(&session.session_id),
        max_turns: Some(1),
        effort: None,
        env: vec![("CLAUDE_SUMMARY_RUNNING".into(), "1".into())],
        extra_args: Vec::new(),
        usage_tag: session_tag("fork", session).harness(harness),
        collect_skills: false,
    }
}

fn run_fork_summary(
    harness: &dyn Harness,
    session: &AgentSession,
    instructions: &str,
) -> AppResult<TurnResult> {
    let prompt =
        format!("{instructions}\n\nSummarize this conversation so far. Do not call any tools.");
    harness.one_shot(&fork_request(session, &prompt, harness.id()))
}

fn extract_request<'a>(
    session: &AgentSession,
    instructions: &'a str,
    file_tag: &'a str,
    cwd: &'a Path,
    prompt: &'a str,
    model: &'a str,
    harness: &'static str,
) -> OneShot<'a> {
    OneShot {
        model,
        system_prompt: Some(SystemPrompt::Text(instructions)),
        system_prompt_mode: SystemPromptMode::Replace,
        file_tag,
        prompt,
        cwd,
        extra_dirs: Vec::new(),
        tools: ToolPolicy::None,
        access: Access::Default,
        session: SessionMode::Ephemeral,
        max_turns: None,
        effort: Some("low"),
        env: vec![("CLAUDE_SUMMARY_RUNNING".into(), "1".into())],
        extra_args: Vec::new(),
        usage_tag: session_tag("extract", session).harness(harness),
        collect_skills: false,
    }
}

fn run_extract_summary(
    harness: &dyn Harness,
    settings: &serde_json::Value,
    session: &AgentSession,
    instructions: &str,
    model: &str,
) -> AppResult<TurnResult> {
    let transcript = claude_sessions::transcript_path(&session.session_id)
        .and_then(|p| session_summaries::transcript_extract(&p, EXTRACT_MAX_BYTES))
        .ok_or_else(|| AppError::Other("no conversation to summarize yet".into()))?;
    let cwd = std::env::temp_dir().join("codereview_live_summary");
    std::fs::create_dir_all(&cwd)?;
    let prompt =
        format!("<transcript>\n{transcript}</transcript>\nSummarize the transcript above.");
    let file_tag = format!("live_summary_{}", session.session_id);
    let mut req = extract_request(
        session,
        instructions,
        &file_tag,
        &cwd,
        &prompt,
        model,
        harness.id(),
    );
    req.extra_args.extend(harness.settings_args(settings));
    harness.one_shot(&req)
}

/// Summarize a running session and store it apart from the hook-written summaries. By default a
/// haiku run reads a text extract of the transcript. With `fork`, a recently active session is
/// forked instead to reuse its prompt cache; that is billed at the session's model, so a cache
/// miss costs far more than the extract.
#[tauri::command]
pub async fn generate_live_session_summary(
    session_id: String,
    fork: bool,
    db: State<'_, Db>,
) -> AppResult<SessionSummary> {
    crate::ai_gate::ensure_enabled()?;
    let (instructions, resolved) = {
        let conn = db.0.lock().unwrap();
        (
            crate::prompts::resolve(&conn, crate::prompts::SESSION_LIVE_SUMMARY)?,
            profiles::resolve_feature(&conn, Feature::Summaries),
        )
    };
    let harness = resolved.harness;
    if let Some(reason) = harness.unavailable_reason() {
        return Err(AppError::Other(reason));
    }
    let extract_model = resolved.model_or_builtin(EXTRACT_MODEL);
    let stored_model = extract_model.clone();
    let settings = resolved.settings.clone();
    let (turn, mode, session_id) = tauri::async_runtime::spawn_blocking(move || {
        let session = claude_sessions::live_sessions()
            .into_iter()
            .find(|s| s.session_id == session_id)
            .ok_or_else(|| AppError::Other("this session is not running".into()))?;
        let warm = crate::clock::millis(crate::clock::now()) - session.updated_at < FORK_MAX_AGE_MS;
        if fork && warm {
            if let Ok(turn) = run_fork_summary(harness, &session, &instructions) {
                return Ok((turn, "fork", session.session_id));
            }
        }
        run_extract_summary(harness, &settings, &session, &instructions, &extract_model)
            .map(|turn| (turn, "extract", session.session_id))
    })
    .await
    .map_err(|e| AppError::Other(format!("summary task failed: {e}")))??;
    let (title, body) = session_summaries::split_title(&turn.text);
    let generated_at = crate::clock::now_rfc3339();
    let model = (mode == "extract" && !stored_model.is_empty()).then_some(stored_model);
    let conn = db.0.lock().unwrap();
    conn.execute(
        "INSERT INTO live_session_summary (session_id, title, body, generated_at, model, mode, input_tokens, output_tokens, cost_usd)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
         ON CONFLICT(session_id) DO UPDATE SET title = excluded.title, body = excluded.body,
           generated_at = excluded.generated_at, model = excluded.model, mode = excluded.mode,
           input_tokens = excluded.input_tokens, output_tokens = excluded.output_tokens, cost_usd = excluded.cost_usd",
        params![session_id, title, body, generated_at, model, mode, turn.input_tokens, turn.output_tokens, turn.cost_usd],
    )?;
    Ok(SessionSummary {
        date: Some(generated_at),
        title,
        body,
        generated: true,
        cost: None,
        path: None,
    })
}

#[tauri::command]
pub async fn focus_claude_session(session_id: String) -> AppResult<()> {
    let session = claude_sessions::live_sessions()
        .into_iter()
        .find(|s| s.session_id == session_id)
        .ok_or_else(|| AppError::Other("this session is not running".into()))?;
    terminal::focus_session(&session)
}

/// Open an ended session in a new tmux window running `claude --resume`.
#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn resume_claude_session(
    session_id: String,
    cwd: String,
    repo: Option<String>,
    host: terminal::TerminalHost,
    tmux_target: terminal::TmuxTarget,
    tmux_session: String,
    harness: Option<String>,
    db: State<'_, Db>,
) -> AppResult<()> {
    if live_session_ids().contains(&session_id) {
        return Err(AppError::Other(
            "this session is already running — focus it instead".into(),
        ));
    }
    if !std::path::Path::new(&cwd).is_dir() {
        return Err(AppError::Other(format!("{cwd} no longer exists")));
    }
    let repo = repo.unwrap_or_else(|| {
        cwd.trim_end_matches('/')
            .rsplit('/')
            .next()
            .unwrap_or(&cwd)
            .to_string()
    });
    let window_name: String = session_id.chars().take(8).collect();
    // A session resumes on the harness that owns it (the session row's harness), else the profile default.
    let argv = ai::interactive_argv_with(
        &db,
        harness.as_deref(),
        &ai::Interactive {
            session: SessionMode::Resume(&session_id),
            system_prompt_file: None,
            system_prompt_mode: SystemPromptMode::Append,
        },
    )?;
    terminal::open_session(
        host,
        tmux_target,
        &tmux_session,
        &repo,
        &window_name,
        &cwd,
        &argv,
    )
}

/// Stop a background session via `claude stop <job id>`; its conversation is kept.
#[tauri::command]
pub async fn stop_claude_session(session_id: String) -> AppResult<()> {
    let job_id = claude_sessions::live_sessions()
        .into_iter()
        .find(|s| s.session_id == session_id)
        .and_then(|s| s.job_id)
        .ok_or_else(|| AppError::Other("not a running background session".into()))?;
    claude_sessions::stop_job(&job_id)
}

#[derive(Debug, Clone, Serialize)]
pub struct CardSession {
    pub card_id: String,
    pub repo: String,
    pub number: i64,
    pub session_id: String,
}

type SessionIdsByCard = HashMap<String, HashSet<String>>;

struct SessionCard {
    id: String,
    repo: String,
    number: i64,
    head_ref: Option<String>,
}

fn load_session_cards(conn: &Connection) -> AppResult<(Vec<SessionCard>, SessionIdsByCard)> {
    let mut stmt = conn.prepare(&format!(
        "SELECT id, repo, number, CASE WHEN type = 'pr' THEN head_ref END FROM {}
         WHERE archived_at IS NULL AND discarded_at IS NULL",
        crate::commands::board::CARD_VIEW
    ))?;
    let cards = stmt
        .query_map([], |r| {
            Ok(SessionCard {
                id: r.get(0)?,
                repo: r.get(1)?,
                number: r.get(2)?,
                head_ref: r.get(3)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    let mut meta = SessionIdsByCard::new();
    let mut stmt = conn.prepare(
        "SELECT card_id, value FROM board_meta WHERE kind IN ('claude_session', 'ai_session')",
    )?;
    for row in stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))? {
        let (card, value) = row?;
        meta.entry(card).or_default().insert(value);
    }
    Ok((cards, meta))
}

/// A live session belongs to a card when the card records it as `claude_session` metadata, or, for
/// a PR card, when it runs in a checkout of the card's head branch (issue cards have no branch). Sessions arrive most-recent first,
/// and that order is preserved per card.
fn match_card_sessions(
    cards: &[SessionCard],
    meta: &SessionIdsByCard,
    sessions: &[AgentSession],
) -> Vec<CardSession> {
    let mut out = Vec::new();
    for card in cards {
        let recorded = meta.get(&card.id);
        for s in sessions {
            let by_meta = recorded.is_some_and(|ids| ids.contains(&s.session_id));
            let by_branch = card.head_ref.is_some()
                && s.git_branch == card.head_ref
                && s.repo
                    .as_deref()
                    .is_some_and(|r| r.eq_ignore_ascii_case(&card.repo));
            if by_meta || by_branch {
                out.push(CardSession {
                    card_id: card.id.clone(),
                    repo: card.repo.clone(),
                    number: card.number,
                    session_id: s.session_id.clone(),
                });
            }
        }
    }
    out
}

/// The live sessions of every harness (Claude's rich source plus the other harnesses' basics).
pub(crate) fn all_live_sessions() -> Vec<AgentSession> {
    claude_sessions::live_sessions()
        .into_iter()
        .chain(ai::live_sessions_except("claude"))
        .collect()
}

/// Ids of the live sessions of every harness.
pub(crate) fn live_session_ids() -> HashSet<String> {
    all_live_sessions()
        .into_iter()
        .map(|s| s.session_id)
        .collect()
}

/// Most recent session of `harness` recorded on the card (`claude_session` rows are Claude's) that
/// isn't currently live (resuming a live session would put two writers on one transcript).
pub(crate) fn resumable_card_session(
    conn: &Connection,
    card_id: &str,
    live: &HashSet<String>,
    harness: &str,
) -> AppResult<Option<String>> {
    let mut stmt = conn.prepare(
        "SELECT value FROM board_meta WHERE card_id = ?1
           AND ((kind = 'claude_session' AND ?2 = 'claude')
             OR (kind = 'ai_session' AND COALESCE(harness, 'claude') = ?2))
         ORDER BY created_at DESC, id DESC",
    )?;
    let ids = stmt
        .query_map(params![card_id, harness], |r| r.get::<_, String>(0))?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(ids.into_iter().find(|id| !live.contains(id)))
}

fn is_focusable(s: &AgentSession) -> bool {
    s.focus == claude_sessions::FocusState::Ready
        || s.agent_view
            .as_ref()
            .is_some_and(|v| v.focus == claude_sessions::FocusState::Ready)
}

fn in_dir(cwd: &str, dir: &str) -> bool {
    let dir = dir.trim_end_matches('/');
    let cwd = cwd.trim_end_matches('/');
    cwd == dir
        || cwd
            .strip_prefix(dir)
            .is_some_and(|rest| rest.starts_with('/'))
}

/// Focusable live sessions for a review: those running inside its chat worktree, or belonging
/// to the review's PR board card.
fn match_review_sessions(
    worktree: Option<&str>,
    card: Option<&SessionCard>,
    meta: &SessionIdsByCard,
    sessions: Vec<AgentSession>,
) -> Vec<AgentSession> {
    let by_card: HashSet<String> = card
        .map(|c| match_card_sessions(std::slice::from_ref(c), meta, &sessions))
        .unwrap_or_default()
        .into_iter()
        .map(|c| c.session_id)
        .collect();
    sessions
        .into_iter()
        .filter(is_focusable)
        .filter(|s| by_card.contains(&s.session_id) || worktree.is_some_and(|w| in_dir(&s.cwd, w)))
        .collect()
}

struct ReviewSessionCtx {
    detail: crate::db::models::ReviewDetail,
    worktree: Option<String>,
    card: Option<SessionCard>,
}

fn review_session_ctx(conn: &Connection, review_id: i64) -> AppResult<ReviewSessionCtx> {
    let detail = crate::commands::review::load_detail(conn, review_id)?;
    let worktree: Option<String> = conn
        .query_row(
            "SELECT worktree_path FROM chat WHERE review_id = ?1",
            params![review_id],
            |r| r.get(0),
        )
        .optional()?
        .flatten();
    let card = match (&detail.remote_owner, &detail.remote_name, detail.target.github_pr_number) {
        (Some(owner), Some(name), Some(number)) if detail.target.kind == "github_pr" => conn
            .query_row(
                &format!(
                    "SELECT id, repo, number, head_ref FROM {} WHERE repo = ?1 COLLATE NOCASE AND number = ?2",
                    crate::commands::board::CARD_VIEW
                ),
                params![format!("{owner}/{name}"), number],
                |r| Ok(SessionCard { id: r.get(0)?, repo: r.get(1)?, number: r.get(2)?, head_ref: r.get(3)? }),
            )
            .optional()?,
        _ => None,
    };
    Ok(ReviewSessionCtx {
        detail,
        worktree,
        card,
    })
}

#[tauri::command]
pub async fn review_agent_sessions(
    review_id: i64,
    db: State<'_, Db>,
) -> AppResult<Vec<AgentSession>> {
    let (ctx, meta) = {
        let conn = db.0.lock().unwrap();
        let ctx = review_session_ctx(&conn, review_id)?;
        let (_, meta) = load_session_cards(&conn)?;
        (ctx, meta)
    };
    let sessions = claude_sessions::live_sessions();
    Ok(match_review_sessions(
        ctx.worktree.as_deref(),
        ctx.card.as_ref(),
        &meta,
        sessions,
    ))
}

/// Ensure the review's chat worktree exists, then open a tmux window there running Claude —
/// resuming the PR card's latest recorded session when it isn't already live.
#[tauri::command]
pub async fn review_open_agent(
    review_id: i64,
    host: terminal::TerminalHost,
    tmux_target: terminal::TmuxTarget,
    tmux_session: String,
    harness: Option<String>,
    db: State<'_, Db>,
) -> AppResult<()> {
    let worktree_path = crate::commands::chat::ensure_chat_worktree(review_id, db.clone()).await?;
    let live = live_session_ids();
    let harness = ai::sessions_harness(&db.0.lock().unwrap(), harness.as_deref())?;
    let (ctx, resume) = {
        let conn = db.0.lock().unwrap();
        let ctx = review_session_ctx(&conn, review_id)?;
        let resume = match &ctx.card {
            Some(card) => resumable_card_session(&conn, &card.id, &live, harness.id())?,
            None => None,
        };
        (ctx, resume)
    };
    let target = &ctx.detail.target;
    let repo = match (&ctx.detail.remote_owner, &ctx.detail.remote_name) {
        (Some(o), Some(n)) => format!("{o}/{n}"),
        _ => ctx.detail.local_path.clone().unwrap_or_default(),
    };
    let window_name = match target.github_pr_number {
        Some(n) => format!("#{n}"),
        None => target.head_ref.clone(),
    };
    let argv = ai::argv_of(
        harness,
        &ai::Interactive {
            session: resume
                .as_deref()
                .map_or(SessionMode::Ephemeral, SessionMode::Resume),
            system_prompt_file: None,
            system_prompt_mode: SystemPromptMode::Append,
        },
    )?;
    terminal::open_session(
        host,
        tmux_target,
        &tmux_session,
        &repo,
        &window_name,
        &worktree_path,
        &argv,
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::claude_sessions::FocusState;

    fn session(id: &str, repo: Option<&str>, branch: Option<&str>) -> AgentSession {
        AgentSession {
            harness: "claude".into(),
            session_id: id.into(),
            pid: Some(1),
            live: true,
            status: None,
            kind: Some("interactive".into()),
            attached: false,
            job_id: None,
            waiting_for: None,
            agent_view: None,
            name: None,
            cwd: "/x".into(),
            git_branch: branch.map(Into::into),
            repo: repo.map(Into::into),
            tmux: None,
            tty: None,
            updated_at: 0,
            focus: FocusState::Ready,
            summaries: Vec::new(),
            original_name: None,
            cache: None,
            entrypoint: None,
        }
    }

    fn card(id: &str, repo: &str, head_ref: Option<&str>) -> SessionCard {
        SessionCard {
            id: id.into(),
            repo: repo.into(),
            number: 1,
            head_ref: head_ref.map(Into::into),
        }
    }

    #[test]
    fn matches_by_meta_or_branch() {
        let cards = vec![
            card("a", "Org/Repo", Some("feat/x")),
            card("b", "org/other", Some("feat/x")),
        ];
        let meta = HashMap::from([("b".to_string(), HashSet::from(["s3".to_string()]))]);
        let sessions = vec![
            session("s1", Some("org/repo"), Some("feat/x")),
            session("s2", Some("org/repo"), Some("main")),
            session("s3", None, None),
            session("s4", Some("org/third"), Some("feat/x")),
        ];
        let got: Vec<_> = match_card_sessions(&cards, &meta, &sessions)
            .into_iter()
            .map(|c| (c.card_id, c.session_id))
            .collect();
        assert_eq!(
            got,
            vec![("a".into(), "s1".into()), ("b".into(), "s3".into())]
        );
    }

    #[test]
    fn card_without_head_ref_matches_meta_only() {
        let cards = vec![card("a", "org/repo", None)];
        let sessions = vec![session("s1", Some("org/repo"), None)];
        assert!(match_card_sessions(&cards, &HashMap::new(), &sessions).is_empty());
    }

    #[test]
    fn issue_card_matches_its_recorded_session_only() {
        // Same repo and a branch named like the issue's, yet only the recorded id counts.
        let cards = vec![card("i", "org/repo", None)];
        let meta = HashMap::from([("i".to_string(), HashSet::from(["s2".to_string()]))]);
        let sessions = vec![
            session("s1", Some("org/repo"), Some("pbq/issue-1")),
            session("s2", Some("org/repo"), Some("main")),
        ];
        let got: Vec<_> = match_card_sessions(&cards, &meta, &sessions)
            .into_iter()
            .map(|c| c.session_id)
            .collect();
        assert_eq!(got, vec!["s2".to_string()]);
    }

    #[test]
    fn resumable_skips_live_sessions() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE board_meta (id INTEGER PRIMARY KEY, card_id TEXT, kind TEXT, value TEXT, created_at TEXT, harness TEXT);
             INSERT INTO board_meta (card_id, kind, value, created_at, harness) VALUES
               ('c', 'claude_session', 'old', '2026-01-01', NULL),
               ('c', 'claude_session', 'new', '2026-01-02', NULL),
               ('c', 'ai_session', 'oc1', '2026-01-04', 'opencode'),
               ('c', 'note', 'x', '2026-01-03', NULL);",
        )
        .unwrap();
        assert_eq!(
            resumable_card_session(&conn, "c", &HashSet::new(), "claude")
                .unwrap()
                .as_deref(),
            Some("new")
        );
        assert_eq!(
            resumable_card_session(&conn, "c", &HashSet::new(), "opencode")
                .unwrap()
                .as_deref(),
            Some("oc1")
        );
        assert_eq!(
            resumable_card_session(&conn, "c", &HashSet::new(), "codex").unwrap(),
            None
        );
        let live = HashSet::from(["new".to_string()]);
        assert_eq!(
            resumable_card_session(&conn, "c", &live, "claude")
                .unwrap()
                .as_deref(),
            Some("old")
        );
        assert_eq!(
            resumable_card_session(&conn, "other", &live, "claude").unwrap(),
            None
        );
    }
    #[test]
    fn review_sessions_match_worktree_or_card() {
        let mut in_wt = session("s1", None, None);
        in_wt.cwd = "/wt/pr-1/sub".into();
        let mut prefix_only = session("s2", None, None);
        prefix_only.cwd = "/wt/pr-10".into();
        let by_branch = session("s3", Some("org/repo"), Some("feat/x"));
        let mut detached = session("s4", None, None);
        detached.cwd = "/wt/pr-1".into();
        detached.focus = FocusState::Detached;
        let c = card("a", "org/repo", Some("feat/x"));
        let got: Vec<_> = match_review_sessions(
            Some("/wt/pr-1/"),
            Some(&c),
            &HashMap::new(),
            vec![in_wt, prefix_only, by_branch, detached],
        )
        .into_iter()
        .map(|s| s.session_id)
        .collect();
        assert_eq!(got, vec!["s1", "s3"]);
    }

    #[test]
    fn review_sessions_without_worktree_or_card_is_empty() {
        assert!(match_review_sessions(
            None,
            None,
            &HashMap::new(),
            vec![session("s1", None, None)]
        )
        .is_empty());
    }

    #[test]
    fn extract_summary_argv_and_env() {
        use crate::test_support::{argv, envs, strs};
        let sess = session("abcdef123456", None, None);
        let cwd = std::path::Path::new("/tmp/codereview_live_summary");
        let req = extract_request(
            &sess,
            "instr",
            "live_summary_abcdef123456",
            cwd,
            "p",
            "haiku",
            "claude",
        );
        let cmd = crate::ai::claude::command(
            &req,
            false,
            Some(std::path::Path::new(
                "/tmp/codereview_live_summary_abcdef123456.txt",
            )),
        );
        assert_eq!(
            argv(&cmd),
            strs(&[
                "-p",
                "--output-format",
                "json",
                "--strict-mcp-config",
                "--permission-mode",
                "default",
                "--add-dir",
                "/tmp/codereview_live_summary",
                "--model",
                "haiku",
                "--tools",
                "",
                "--effort",
                "low",
                "--no-session-persistence",
                "--system-prompt-file",
                "/tmp/codereview_live_summary_abcdef123456.txt",
            ])
        );
        assert_eq!(
            envs(&cmd),
            vec![("CLAUDE_SUMMARY_RUNNING".to_string(), "1".to_string())]
        );
    }

    #[test]
    fn fork_summary_argv_and_env() {
        use crate::test_support::{argv, envs, strs};
        let sess = session("sid-1", None, None);
        let req = fork_request(&sess, "p", "claude");
        let cmd = crate::ai::claude::command(&req, false, None);
        assert_eq!(
            argv(&cmd),
            strs(&[
                "-p",
                "--output-format",
                "json",
                "--resume",
                "sid-1",
                "--fork-session",
                "--no-session-persistence",
                "--max-turns",
                "1"
            ])
        );
        assert_eq!(
            envs(&cmd),
            vec![("CLAUDE_SUMMARY_RUNNING".to_string(), "1".to_string())]
        );
        assert_eq!(cmd.get_current_dir(), Some(std::path::Path::new("/x")));
    }
}
