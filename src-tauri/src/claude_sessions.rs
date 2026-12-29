//! Discovery of Claude Code sessions on this machine.
//!
//! Live sessions come from `~/.claude/sessions/<pid>.json` (written by Claude Code itself, an
//! undocumented format — parse leniently), which is the only source for the tmux pane. Status,
//! waiting state and job ids are overlaid from `claude agents --json`, the documented interface. Session history comes from the transcripts in
//! `~/.claude/projects/<encoded-cwd>/<sessionId>.jsonl`.

use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

pub use crate::ai::{AgentSession, SessionCache};
use crate::error::{AppError, AppResult};
use crate::session_summaries::SessionSummary;

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct TmuxLoc {
    pub session: String,
    pub window: String,
    pub pane: String,
    /// `session:window_index`, as shown by tmux; `None` if the pane is gone.
    pub label: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum FocusState {
    Ready,
    Detached,
    Background,
    NoTerminal,
    NotLive,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SessionFile {
    pid: i64,
    session_id: String,
    cwd: String,
    kind: Option<String>,
    status: Option<String>,
    name: Option<String>,
    tmux: Option<String>,
    updated_at: Option<i64>,
    status_updated_at: Option<i64>,
    started_at: Option<i64>,
    /// Pre-started process Claude Code keeps ready for the next background session.
    spare: Option<bool>,
    job_id: Option<String>,
    waiting_for: Option<String>,
    entrypoint: Option<String>,
}

/// One row of `claude agents --json`.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentEntry {
    id: Option<String>,
    session_id: String,
    status: Option<String>,
    waiting_for: Option<String>,
}

/// `claude agents --json`; empty if the CLI is missing or fails.
pub fn agents() -> Vec<AgentEntry> {
    Command::new(crate::tools::claude_bin())
        .args(["agents", "--json"])
        .stdin(std::process::Stdio::null())
        .output()
        .ok()
        .filter(|o| o.status.success())
        .and_then(|o| serde_json::from_slice(&o.stdout).ok())
        .unwrap_or_default()
}

/// `claude stop <job id>`: stops a background session, keeping its conversation.
pub fn stop_job(job_id: &str) -> AppResult<()> {
    let out = Command::new(crate::tools::claude_bin())
        .args(["stop", job_id])
        .output()
        .map_err(|e| AppError::Other(format!("failed to run claude stop: {e}")))?;
    if !out.status.success() {
        let msg = String::from_utf8_lossy(&out.stderr);
        let msg = if msg.trim().is_empty() {
            String::from_utf8_lossy(&out.stdout)
        } else {
            msg
        };
        return Err(AppError::Other(format!("claude stop: {}", msg.trim())));
    }
    Ok(())
}

fn claude_dir() -> Option<PathBuf> {
    dirs::home_dir().map(|h| h.join(".claude"))
}

/// Parses tmux's `"<session>:@<window>.%<pane>"` locator.
pub fn parse_tmux_loc(s: &str) -> Option<TmuxLoc> {
    let (session, rest) = s.rsplit_once(':')?;
    let (window, pane) = rest.split_once('.')?;
    if session.is_empty() || !window.starts_with('@') || !pane.starts_with('%') {
        return None;
    }
    Some(TmuxLoc {
        session: session.into(),
        window: window.into(),
        pane: pane.into(),
        label: None,
    })
}

fn read_session_files(dir: &Path) -> Vec<SessionFile> {
    let Ok(entries) = fs::read_dir(dir) else {
        return Vec::new();
    };
    entries
        .flatten()
        .filter(|e| e.path().extension().is_some_and(|x| x == "json"))
        .filter_map(|e| fs::read_to_string(e.path()).ok())
        .filter_map(|s| serde_json::from_str::<SessionFile>(&s).ok())
        .collect()
}

/// pid → tty (`None` when the process has no controlling terminal) for every live pid.
fn live_pids(pids: &[i64]) -> HashMap<i64, Option<String>> {
    if pids.is_empty() {
        return HashMap::new();
    }
    let list = pids
        .iter()
        .map(|p| p.to_string())
        .collect::<Vec<_>>()
        .join(",");
    let Ok(out) = Command::new("ps")
        .args(["-o", "pid=,tty=", "-p", &list])
        .output()
    else {
        return HashMap::new();
    };
    parse_ps(&String::from_utf8_lossy(&out.stdout))
}

fn parse_ps(out: &str) -> HashMap<i64, Option<String>> {
    out.lines()
        .filter_map(|l| {
            let mut it = l.split_whitespace();
            let pid = it.next()?.parse().ok()?;
            let tty = it
                .next()
                .filter(|t| !t.starts_with('?') && *t != "??")
                .map(|t| format!("/dev/{t}"));
            Some((pid, tty))
        })
        .collect()
}

struct Pane {
    session: String,
    window: String,
    /// `session:window_index`
    label: String,
    tty: String,
}

#[derive(Default)]
struct TmuxState {
    panes: HashMap<String, Pane>,
    /// tmux session name → attached client ttys
    clients: HashMap<String, Vec<String>>,
}

fn tmux_state() -> TmuxState {
    let tmux = crate::tools::tmux_bin();
    let run = |args: &[&str]| -> String {
        Command::new(&tmux)
            .args(args)
            .output()
            .ok()
            .filter(|o| o.status.success())
            .map(|o| String::from_utf8_lossy(&o.stdout).into_owned())
            .unwrap_or_default()
    };
    let mut state = TmuxState::default();
    let format = "#{pane_id}\t#{session_name}\t#{window_id}\t#{window_index}\t#{pane_tty}";
    for line in run(&["list-panes", "-a", "-F", format]).lines() {
        if let [pane, session, window, index, tty] = line.split('\t').collect::<Vec<_>>()[..] {
            state.panes.insert(
                pane.into(),
                Pane {
                    session: session.into(),
                    window: window.into(),
                    label: format!("{session}:{index}"),
                    tty: tty.into(),
                },
            );
        }
    }
    for line in run(&["list-clients", "-F", "#{session_name}\t#{client_tty}"]).lines() {
        if let Some((session, tty)) = line.split_once('\t') {
            state
                .clients
                .entry(session.into())
                .or_default()
                .push(tty.into());
        }
    }
    state
}

type GitInfo = (Option<String>, Option<String>);

/// Branch and `owner/name` per cwd, valid while the checkout's HEAD file is unchanged.
static GIT_INFO_CACHE: Mutex<Option<HashMap<String, (SystemTime, GitInfo)>>> = Mutex::new(None);

fn git_info(cwd: &str) -> GitInfo {
    let Some(mtime) = head_mtime(Path::new(cwd)) else {
        return read_git_info(cwd);
    };
    if let Some((cached_mtime, info)) = GIT_INFO_CACHE
        .lock()
        .unwrap()
        .as_ref()
        .and_then(|c| c.get(cwd))
    {
        if *cached_mtime == mtime {
            return info.clone();
        }
    }
    let info = read_git_info(cwd);
    GIT_INFO_CACHE
        .lock()
        .unwrap()
        .get_or_insert_with(HashMap::new)
        .insert(cwd.to_string(), (mtime, info.clone()));
    info
}

/// mtime of the HEAD file of the checkout containing `dir` (walking up; `.git`
/// may be a directory or, in a linked worktree, a `gitdir:` pointer file).
fn head_mtime(dir: &Path) -> Option<SystemTime> {
    let dot_git = dir
        .ancestors()
        .map(|d| d.join(".git"))
        .find(|p| p.exists())?;
    let git_dir = if dot_git.is_dir() {
        dot_git
    } else {
        let pointer = fs::read_to_string(&dot_git).ok()?;
        let target = PathBuf::from(pointer.strip_prefix("gitdir:")?.trim());
        if target.is_absolute() {
            target
        } else {
            dot_git.parent()?.join(target)
        }
    };
    fs::metadata(git_dir.join("HEAD")).ok()?.modified().ok()
}

fn read_git_info(cwd: &str) -> GitInfo {
    let path = Path::new(cwd);
    let branch = crate::git::run_git(path, &["rev-parse", "--abbrev-ref", "HEAD"])
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|b| !b.is_empty() && b != "HEAD");
    let remote = crate::git::remote_info(path);
    let repo = remote
        .owner
        .zip(remote.name)
        .map(|(o, n)| format!("{o}/{n}"));
    (branch, repo)
}

impl TmuxState {
    fn pane_on_tty(&self, tty: &str) -> Option<TmuxLoc> {
        self.panes
            .iter()
            .find(|(_, p)| p.tty == tty)
            .map(|(id, p)| TmuxLoc {
                session: p.session.clone(),
                window: p.window.clone(),
                pane: id.clone(),
                label: Some(p.label.clone()),
            })
    }
}

/// A running `claude agents` view (the TUI listing background sessions).
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct AgentView {
    pub pid: i64,
    pub cwd: Option<String>,
    /// `--cwd` filter: the view only lists sessions started under this path.
    pub filter_cwd: Option<String>,
    pub tmux: Option<TmuxLoc>,
    pub tty: String,
    pub focus: FocusState,
}

#[derive(Debug, Default, PartialEq)]
struct Clients {
    /// `(session id prefix, tty)` for every `claude attach <id>`.
    attach: Vec<(String, String)>,
    /// `(pid, tty, --cwd filter)` for every interactive `claude agents`.
    views: Vec<(i64, String, Option<String>)>,
}

fn claude_subcommand<'a>(args: &'a [&'a str], sub: &str) -> Option<&'a [&'a str]> {
    let i = args
        .windows(2)
        .position(|w| (w[0] == "claude" || w[0].ends_with("/claude")) && w[1] == sub)?;
    Some(&args[i + 2..])
}

fn parse_clients(out: &str) -> Clients {
    let mut clients = Clients::default();
    for l in out.lines() {
        let mut it = l.split_whitespace();
        let (Some(pid), Some(tty)) = (it.next().and_then(|p| p.parse::<i64>().ok()), it.next())
        else {
            continue;
        };
        if tty.starts_with('?') {
            continue;
        }
        let tty = format!("/dev/{tty}");
        let args: Vec<&str> = it.collect();
        if let Some(rest) = claude_subcommand(&args, "attach") {
            if let Some(id) = rest.first().filter(|a| !a.starts_with('-') && a.len() >= 4) {
                clients.attach.push((id.to_string(), tty));
            }
        } else if let Some(rest) = claude_subcommand(&args, "agents") {
            if rest
                .iter()
                .any(|a| *a == "--json" || *a == "--help" || *a == "-h")
            {
                continue;
            }
            let filter = rest
                .iter()
                .enumerate()
                .find_map(|(i, a)| match a.strip_prefix("--cwd") {
                    Some("") => rest.get(i + 1).map(|v| v.to_string()),
                    Some(v) => v.strip_prefix('=').map(str::to_string),
                    None => None,
                });
            clients.views.push((pid, tty, filter));
        }
    }
    clients
}

fn claude_clients() -> Clients {
    let Ok(out) = Command::new("ps")
        .args(["-axo", "pid=,tty=,command="])
        .output()
    else {
        return Clients::default();
    };
    parse_clients(&String::from_utf8_lossy(&out.stdout))
}

pub(crate) fn find_transcript(projects: &Path, session_id: &str) -> Option<PathBuf> {
    let name = format!("{session_id}.jsonl");
    fs::read_dir(projects)
        .ok()?
        .flatten()
        .map(|d| d.path().join(&name))
        .find(|p| p.exists())
}

fn continued_in_from_line(line: &str) -> Option<String> {
    if !line.contains("\"continued-in\"") {
        return None;
    }
    let v: serde_json::Value = serde_json::from_str(line).ok()?;
    (v.get("type")?.as_str()? == "continued-in")
        .then(|| v.get("continuedInSessionId")?.as_str().map(str::to_string))
        .flatten()
}

#[derive(Debug, Clone, Default, PartialEq)]
struct TranscriptTail {
    continued_in: Option<String>,
    cache: Option<SessionCache>,
}

/// The session a transcript was handed over to (`continued-in` marker, written when a session
/// is moved to the background) and its prompt-cache state. Both sit near the end, so only the
/// tail is read.
static TAIL_CACHE: Mutex<Option<HashMap<PathBuf, (SystemTime, TranscriptTail)>>> = Mutex::new(None);

fn transcript_tail(path: &Path) -> TranscriptTail {
    use std::io::{Read, Seek, SeekFrom};
    const TAIL: u64 = 64 * 1024;
    let Ok(mut f) = fs::File::open(path) else {
        return TranscriptTail::default();
    };
    let Ok(meta) = f.metadata() else {
        return TranscriptTail::default();
    };
    let mtime = meta.modified().ok();
    if let Some(m) = mtime {
        let guard = TAIL_CACHE.lock().unwrap();
        if let Some((cached, tail)) = guard.as_ref().and_then(|c| c.get(path)) {
            if *cached == m {
                return tail.clone();
            }
        }
    }
    let mut buf = Vec::new();
    if f.seek(SeekFrom::Start(meta.len().saturating_sub(TAIL)))
        .is_err()
        || f.read_to_end(&mut buf).is_err()
    {
        return TranscriptTail::default();
    }
    let text = String::from_utf8_lossy(&buf);
    let tail = TranscriptTail {
        continued_in: text.lines().rev().find_map(continued_in_from_line),
        cache: cache_from_lines(text.lines().rev()),
    };
    if let Some(m) = mtime {
        TAIL_CACHE
            .lock()
            .unwrap()
            .get_or_insert_with(HashMap::new)
            .insert(path.to_path_buf(), (m, tail.clone()));
    }
    tail
}

fn cache_from_lines<'a>(lines: impl Iterator<Item = &'a str>) -> Option<SessionCache> {
    let mut last: Option<(i64, i64)> = None;
    for line in lines {
        if !line.contains("\"usage\"") || line.contains("\"isSidechain\":true") {
            continue;
        }
        let Ok(v) = serde_json::from_str::<serde_json::Value>(line) else {
            continue;
        };
        if v.get("type").and_then(|t| t.as_str()) != Some("assistant") {
            continue;
        }
        let msg = &v["message"];
        if msg.get("model").and_then(|m| m.as_str()) == Some("<synthetic>") {
            continue;
        }
        let usage = &msg["usage"];
        let n = |u: &serde_json::Value, k: &str| u.get(k).and_then(|x| x.as_i64()).unwrap_or(0);
        if last.is_none() {
            let Some(ts) = v
                .get("timestamp")
                .and_then(|t| t.as_str())
                .and_then(crate::clock::parse_rfc3339)
            else {
                continue;
            };
            let read = n(usage, "cache_read_input_tokens");
            let written = n(usage, "cache_creation_input_tokens");
            if read + written == 0 {
                return None;
            }
            last = Some((
                ts.as_millisecond(),
                n(usage, "input_tokens") + read + written,
            ));
        }
        let created = &usage["cache_creation"];
        let ttl = if n(created, "ephemeral_1h_input_tokens") > 0 {
            "1h"
        } else if n(created, "ephemeral_5m_input_tokens") > 0 {
            "5m"
        } else {
            continue;
        };
        return last.map(|(at, tokens)| session_cache(at, tokens, ttl));
    }
    last.map(|(at, tokens)| session_cache(at, tokens, "5m"))
}

fn session_cache(at: i64, tokens: i64, ttl: &str) -> SessionCache {
    let ttl_ms = if ttl == "1h" { 3_600_000 } else { 300_000 };
    SessionCache {
        expires_at: at + ttl_ms,
        tokens,
        ttl: ttl.to_string(),
    }
}

pub(crate) fn process_cwd(pid: i64) -> Option<String> {
    if let Ok(p) = fs::read_link(format!("/proc/{pid}/cwd")) {
        return Some(p.to_string_lossy().into_owned());
    }
    let out = Command::new("lsof")
        .args(["-a", "-p", &pid.to_string(), "-d", "cwd", "-Fn"])
        .output()
        .ok()?;
    String::from_utf8_lossy(&out.stdout)
        .lines()
        .find_map(|l| l.strip_prefix('n').map(str::to_string))
}

/// All running agent views.
pub fn agent_views() -> Vec<AgentView> {
    let views = claude_clients().views;
    if views.is_empty() {
        return Vec::new();
    }
    let tmux = tmux_state();
    views
        .into_iter()
        .map(|(pid, tty, filter_cwd)| {
            let loc = tmux.pane_on_tty(&tty);
            let focus = focus_state(None, loc.as_ref(), Some(&tty), &tmux);
            AgentView {
                pid,
                cwd: process_cwd(pid),
                filter_cwd,
                tmux: loc,
                tty,
                focus,
            }
        })
        .collect()
}

/// The agent view to open a background session from: it must list the session (its `--cwd`
/// filter, if any, contains the session's cwd); focusable views first, then the one whose own cwd
/// is the deepest ancestor of the session's cwd.
pub fn pick_agent_view(views: &[AgentView], session_cwd: &str) -> Option<AgentView> {
    let session = Path::new(session_cwd);
    views
        .iter()
        .rev() // max_by_key keeps the last maximum; reversed, the first listed view wins ties
        .filter(|v| {
            v.filter_cwd
                .as_deref()
                .is_none_or(|f| session.starts_with(f))
        })
        .max_by_key(|v| {
            let depth = v
                .cwd
                .as_deref()
                .filter(|c| session.starts_with(c))
                .map_or(0, |c| Path::new(c).components().count());
            (v.focus == FocusState::Ready, depth)
        })
        .cloned()
}

/// All live sessions, most recently active first.
pub fn live_sessions() -> Vec<AgentSession> {
    live_sessions_from(&agents())
}

/// Live sessions, plus the ids of stale fork parents that were left out of them.
pub fn live_sessions_and_hidden(agents: &[AgentEntry]) -> (Vec<AgentSession>, HashSet<String>) {
    let Some(dir) = claude_dir() else {
        return (Vec::new(), HashSet::new());
    };
    let by_session: HashMap<&str, &AgentEntry> =
        agents.iter().map(|a| (a.session_id.as_str(), a)).collect();
    let files = read_session_files(&dir.join("sessions"));
    let alive = live_pids(&files.iter().map(|f| f.pid).collect::<Vec<_>>());
    let tmux = tmux_state();
    let has_bg = files.iter().any(|f| f.kind.as_deref() == Some("bg"));
    let attach = if has_bg {
        claude_clients().attach
    } else {
        Vec::new()
    };
    let mut views = if has_bg { agent_views() } else { Vec::new() };

    let mut seen = HashSet::new();
    let mut files: Vec<_> = files
        .into_iter()
        .filter(|f| alive.contains_key(&f.pid) && f.spare != Some(true))
        .collect();
    // A process whose session was handed off (moved to the background) has switched to the agent
    // view, showing the continuation; its session file still describes the old session.
    let projects = dir.join("projects");
    let mut stale = HashSet::new();
    let mut handoff_views: HashMap<String, AgentView> = HashMap::new();
    let tails: HashMap<String, TranscriptTail> = files
        .iter()
        .map(|f| {
            let tail = find_transcript(&projects, &f.session_id)
                .map(|p| transcript_tail(&p))
                .unwrap_or_default();
            (f.session_id.clone(), tail)
        })
        .collect();
    for f in &files {
        let Some(next) = tails
            .get(&f.session_id)
            .and_then(|t| t.continued_in.clone())
        else {
            continue;
        };
        if next == f.session_id {
            continue;
        }
        stale.insert(f.session_id.clone());
        let tty = alive.get(&f.pid).cloned().flatten();
        let loc = f.tmux.as_deref().and_then(parse_tmux_loc).map(|mut loc| {
            loc.label = tmux.panes.get(&loc.pane).map(|p| p.label.clone());
            loc
        });
        let focus = focus_state(None, loc.as_ref(), tty.as_deref(), &tmux);
        let view = AgentView {
            pid: f.pid,
            cwd: Some(f.cwd.clone()),
            filter_cwd: None,
            tmux: loc,
            tty: tty.unwrap_or_default(),
            focus,
        };
        views.push(view.clone());
        handoff_views.insert(next, view);
    }
    files.retain(|f| !stale.contains(&f.session_id));
    files.sort_by_key(|f| std::cmp::Reverse(updated_ms(f)));

    let sessions = files
        .into_iter()
        .filter(|f| seen.insert(f.session_id.clone()))
        .map(|f| {
            let mut tty = alive.get(&f.pid).cloned().flatten();
            let mut tmux_loc = f.tmux.as_deref().and_then(parse_tmux_loc).map(|mut loc| {
                loc.label = tmux.panes.get(&loc.pane).map(|p| p.label.clone());
                loc
            });
            let client_tty = (f.kind.as_deref() == Some("bg"))
                .then(|| {
                    attach
                        .iter()
                        .find(|(prefix, _)| f.session_id.starts_with(prefix.as_str()))
                })
                .flatten()
                .map(|(_, t)| t.clone());
            let attached = client_tty.is_some();
            if let Some(t) = client_tty {
                tmux_loc = tmux.pane_on_tty(&t);
                tty = Some(t);
            }
            let kind = if attached { None } else { f.kind.as_deref() };
            let agent_view = (kind == Some("bg"))
                .then(|| {
                    handoff_views
                        .get(&f.session_id)
                        .cloned()
                        .or_else(|| pick_agent_view(&views, &f.cwd))
                })
                .flatten();
            let focus = focus_state(kind, tmux_loc.as_ref(), tty.as_deref(), &tmux);
            let (git_branch, repo) = git_info(&f.cwd);
            let agent = by_session.get(f.session_id.as_str());
            let cache = tails.get(&f.session_id).and_then(|t| t.cache.clone());
            AgentSession {
                harness: "claude".into(),
                updated_at: updated_ms(&f),
                pid: Some(f.pid),
                live: true,
                status: agent.and_then(|a| a.status.clone()).or(f.status),
                kind: f.kind,
                attached,
                job_id: agent.and_then(|a| a.id.clone()).or(f.job_id),
                waiting_for: agent
                    .and_then(|a| a.waiting_for.clone())
                    .or(f.waiting_for)
                    .filter(|w| !w.is_empty()),
                agent_view,
                session_id: f.session_id,
                name: f.name,
                cwd: f.cwd,
                git_branch,
                repo,
                tmux: tmux_loc,
                tty,
                focus,
                summaries: Vec::new(),
                original_name: None,
                cache,
                entrypoint: f.entrypoint,
            }
        })
        .collect();
    (sessions, stale)
}

pub fn live_sessions_from(agents: &[AgentEntry]) -> Vec<AgentSession> {
    live_sessions_and_hidden(agents).0
}

fn updated_ms(f: &SessionFile) -> i64 {
    f.status_updated_at
        .or(f.updated_at)
        .or(f.started_at)
        .unwrap_or(0)
}

fn focus_state(
    kind: Option<&str>,
    tmux_loc: Option<&TmuxLoc>,
    tty: Option<&str>,
    tmux: &TmuxState,
) -> FocusState {
    if kind == Some("bg") {
        return FocusState::Background;
    }
    match tmux_loc {
        Some(loc)
            if tmux
                .clients
                .get(&loc.session)
                .is_some_and(|c| !c.is_empty()) =>
        {
            FocusState::Ready
        }
        Some(_) => FocusState::Detached,
        None if tty.is_some() => FocusState::Ready,
        None => FocusState::NoTerminal,
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
struct TranscriptInfo {
    custom_title: Option<String>,
    agent_name: Option<String>,
    ai_title: Option<String>,
    last_prompt: Option<String>,
    cwd: Option<String>,
    git_branch: Option<String>,
    continued_in: Option<String>,
}

impl TranscriptInfo {
    fn name(&self, summary_title: Option<&str>) -> Option<String> {
        summary_title
            .map(str::to_string)
            .or_else(|| self.custom_title.clone())
            .or_else(|| self.agent_name.clone())
            .or_else(|| self.ai_title.clone())
            .or_else(|| self.last_prompt.as_ref().map(|p| truncate(p, 80)))
    }
}

fn truncate(s: &str, max: usize) -> String {
    let s = s.trim().replace('\n', " ");
    if s.chars().count() <= max {
        s
    } else {
        format!("{}…", s.chars().take(max - 1).collect::<String>())
    }
}

/// Transcripts are append-only and can be several MB, so only lines that can carry a field we
/// need are JSON-parsed. Later title entries win.
#[cfg(test)]
fn parse_transcript(reader: impl BufRead) -> TranscriptInfo {
    let mut info = TranscriptInfo::default();
    let (_, partial) = parse_lines(&mut info, reader);
    if let Some(line) = partial {
        apply_line(&mut info, &line);
    }
    info
}

/// Folds every complete line into `info`; returns the bytes they span and the trailing line
/// still missing its newline, which a later read picks up once it is finished.
fn parse_lines(info: &mut TranscriptInfo, mut reader: impl BufRead) -> (u64, Option<String>) {
    let mut consumed = 0u64;
    let mut buf = Vec::new();
    loop {
        buf.clear();
        match reader.read_until(b'\n', &mut buf) {
            Ok(0) | Err(_) => return (consumed, None),
            Ok(_) if buf.last() != Some(&b'\n') => {
                return (consumed, Some(String::from_utf8_lossy(&buf).into_owned()));
            }
            Ok(n) => {
                consumed += n as u64;
                apply_line(info, &String::from_utf8_lossy(&buf));
            }
        }
    }
}

fn apply_line(info: &mut TranscriptInfo, line: &str) {
    if let Some(next) = continued_in_from_line(line) {
        info.continued_in = Some(next);
        return;
    }
    let wanted = [
        "\"custom-title\"",
        "\"agent-name\"",
        "\"ai-title\"",
        "\"last-prompt\"",
    ]
    .iter()
    .any(|t| line.contains(t))
        || (info.cwd.is_none() && line.contains("\"cwd\""));
    if !wanted {
        return;
    }
    let Ok(v) = serde_json::from_str::<serde_json::Value>(line) else {
        return;
    };
    let s = |k: &str| v.get(k).and_then(|x| x.as_str()).map(str::to_string);
    match v.get("type").and_then(|t| t.as_str()) {
        Some("custom-title") => info.custom_title = s("customTitle").or(info.custom_title.take()),
        Some("agent-name") => info.agent_name = s("agentName").or(info.agent_name.take()),
        Some("ai-title") => info.ai_title = s("aiTitle").or(info.ai_title.take()),
        Some("last-prompt") => info.last_prompt = s("lastPrompt").or(info.last_prompt.take()),
        _ => {}
    }
    if info.cwd.is_none() {
        if let Some(cwd) = s("cwd") {
            info.cwd = Some(cwd);
            info.git_branch = s("gitBranch").filter(|b| !b.is_empty() && b != "HEAD");
        }
    }
}

/// What a transcript held up to `offset` (the end of its last complete line) when it had
/// `mtime_ms`. Transcripts only grow, so a newer mtime means reading on from `offset`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
struct CachedTranscript {
    mtime_ms: i64,
    offset: u64,
    info: TranscriptInfo,
}

#[derive(Default)]
struct TranscriptCache {
    entries: HashMap<PathBuf, CachedTranscript>,
    loaded_from: Option<PathBuf>,
    dirty: bool,
}

static TRANSCRIPT_CACHE: Mutex<Option<TranscriptCache>> = Mutex::new(None);

fn millis(t: SystemTime) -> i64 {
    t.duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// Where the history cache sits for the database at `db_path`: next to it, per DB stem, so the
/// dev and release builds keep separate caches.
pub fn transcript_cache_file(db_path: &Path) -> PathBuf {
    let stem = db_path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("codereview");
    db_path.with_file_name(format!("{stem}-transcripts.json"))
}

fn load_cache_file(path: &Path) -> HashMap<PathBuf, CachedTranscript> {
    fs::read(path)
        .ok()
        .and_then(|b| serde_json::from_slice::<HashMap<PathBuf, CachedTranscript>>(&b).ok())
        .unwrap_or_default()
}

fn save_cache_file(path: &Path, entries: &HashMap<PathBuf, CachedTranscript>) {
    let Ok(json) = serde_json::to_vec(entries) else {
        return;
    };
    let tmp = path.with_extension("json.tmp");
    if fs::write(&tmp, json).is_ok() {
        let _ = fs::rename(&tmp, path);
    }
}

fn refresh_entry(
    path: &Path,
    mtime_ms: i64,
    len: u64,
    prev: Option<&CachedTranscript>,
) -> Option<CachedTranscript> {
    use std::io::{Seek, SeekFrom};
    let (mut info, start) = match prev {
        Some(p) if p.offset <= len => (p.info.clone(), p.offset),
        _ => (TranscriptInfo::default(), 0),
    };
    let mut file = fs::File::open(path).ok()?;
    file.seek(SeekFrom::Start(start)).ok()?;
    let (consumed, _) = parse_lines(&mut info, BufReader::new(file));
    Some(CachedTranscript {
        mtime_ms,
        offset: start + consumed,
        info,
    })
}

fn transcript_info(
    cache: &mut TranscriptCache,
    path: &Path,
    mtime: SystemTime,
    len: u64,
) -> Option<TranscriptInfo> {
    let mtime_ms = millis(mtime);
    let prev = cache.entries.get(path);
    if let Some(p) = prev.filter(|p| p.mtime_ms == mtime_ms) {
        return Some(p.info.clone());
    }
    let entry = refresh_entry(path, mtime_ms, len, prev)?;
    let info = entry.info.clone();
    cache.entries.insert(path.to_path_buf(), entry);
    cache.dirty = true;
    Some(info)
}

pub(crate) fn transcript_path(session_id: &str) -> Option<PathBuf> {
    find_transcript(&claude_dir()?.join("projects"), session_id)
}

/// Attach app-generated summaries to sessions the SessionEnd hook wrote none for; a generated
/// title replaces the session's name.
pub fn apply_generated_summaries(
    sessions: &mut [AgentSession],
    generated: &HashMap<String, SessionSummary>,
) {
    for s in sessions.iter_mut().filter(|s| s.summaries.is_empty()) {
        let Some(g) = generated.get(&s.session_id) else {
            continue;
        };
        if let Some(title) = &g.title {
            s.original_name = s.name.take().filter(|n| n != title);
            s.name = Some(title.clone());
        }
        s.summaries = vec![g.clone()];
    }
}

/// Non-live sessions whose transcript was written within the last `days` days.
pub fn history_sessions(
    days: u32,
    exclude: &HashSet<String>,
    summaries: &mut HashMap<String, Vec<SessionSummary>>,
    cache_file: Option<&Path>,
) -> Vec<AgentSession> {
    if days == 0 {
        return Vec::new();
    }
    let Some(dir) = claude_dir() else {
        return Vec::new();
    };
    let cutoff = SystemTime::now() - Duration::from_secs(u64::from(days) * 86_400);
    let Ok(projects) = fs::read_dir(dir.join("projects")) else {
        return Vec::new();
    };

    let mut guard = TRANSCRIPT_CACHE.lock().unwrap();
    let cache = guard.get_or_insert_with(TranscriptCache::default);
    if let Some(file) = cache_file.filter(|f| cache.loaded_from.as_deref() != Some(*f)) {
        cache.entries = load_cache_file(file);
        cache.loaded_from = Some(file.to_path_buf());
        cache.dirty = false;
    }
    let mut seen = HashSet::new();

    let mut out = Vec::new();
    for project in projects.flatten() {
        let Ok(files) = fs::read_dir(project.path()) else {
            continue;
        };
        for f in files.flatten() {
            let path = f.path();
            if path.extension().is_none_or(|x| x != "jsonl") {
                continue;
            }
            let Some(session_id) = path
                .file_stem()
                .and_then(|s| s.to_str())
                .map(str::to_string)
            else {
                continue;
            };
            if exclude.contains(&session_id) {
                seen.insert(path);
                continue;
            }
            let Some((mtime, len)) = f
                .metadata()
                .ok()
                .and_then(|m| Some((m.modified().ok()?, m.len())))
            else {
                continue;
            };
            if mtime < cutoff {
                continue;
            }
            seen.insert(path.clone());
            let Some(info) = transcript_info(cache, &path, mtime, len) else {
                continue;
            };
            if info.continued_in.is_some() {
                continue;
            }
            let Some(cwd) = info.cwd.clone() else {
                continue;
            };
            let summaries = summaries.remove(&session_id).unwrap_or_default();
            let summary_title = summaries.iter().find_map(|s| s.title.as_deref());
            let name = info.name(summary_title);
            let original_name = info.name(None).filter(|n| Some(n) != name.as_ref());
            out.push(AgentSession {
                harness: "claude".into(),
                session_id,
                pid: None,
                live: false,
                status: None,
                kind: None,
                attached: false,
                job_id: None,
                waiting_for: None,
                agent_view: None,
                name,
                cwd,
                git_branch: info.git_branch,
                repo: None,
                tmux: None,
                tty: None,
                updated_at: mtime
                    .duration_since(UNIX_EPOCH)
                    .map(|d| d.as_millis() as i64)
                    .unwrap_or(0),
                focus: FocusState::NotLive,
                summaries,
                original_name,
                cache: None,
                entrypoint: None,
            });
        }
    }
    let before = cache.entries.len();
    cache.entries.retain(|p, _| seen.contains(p));
    if cache.dirty || cache.entries.len() != before {
        if let Some(file) = cache_file {
            save_cache_file(file, &cache.entries);
        }
        cache.dirty = false;
    }
    drop(guard);
    out.sort_by_key(|s| std::cmp::Reverse(s.updated_at));
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn generated_summaries_fill_in_only_when_the_hook_wrote_none() {
        let gen = |title: Option<&str>| SessionSummary {
            date: None,
            title: title.map(Into::into),
            body: "generated".into(),
            generated: true,
            cost: None,
            path: None,
        };
        let mut hooked = SessionSummary {
            generated: false,
            ..gen(Some("Hook title"))
        };
        hooked.body = "hook".into();
        let session = |id: &str, name: &str, summaries: Vec<SessionSummary>| AgentSession {
            harness: "claude".into(),
            session_id: id.into(),
            pid: None,
            live: false,
            status: None,
            kind: None,
            attached: false,
            job_id: None,
            waiting_for: None,
            agent_view: None,
            name: Some(name.into()),
            cwd: "/x".into(),
            git_branch: None,
            repo: None,
            tmux: None,
            tty: None,
            updated_at: 0,
            focus: FocusState::NotLive,
            summaries,
            original_name: None,
            cache: None,
            entrypoint: None,
        };
        let mut sessions = vec![
            session("a", "Old", vec![]),
            session("b", "Kept", vec![hooked]),
            session("c", "Same", vec![]),
        ];
        let generated = HashMap::from([
            ("a".to_string(), gen(Some("New title"))),
            ("b".to_string(), gen(Some("Ignored"))),
            ("c".to_string(), gen(Some("Same"))),
        ]);
        apply_generated_summaries(&mut sessions, &generated);
        assert_eq!(sessions[0].name.as_deref(), Some("New title"));
        assert_eq!(sessions[0].original_name.as_deref(), Some("Old"));
        assert_eq!(sessions[0].summaries[0].body, "generated");
        assert_eq!(sessions[1].name.as_deref(), Some("Kept"));
        assert_eq!(sessions[1].summaries[0].body, "hook");
        assert_eq!(sessions[2].name.as_deref(), Some("Same"));
        assert_eq!(sessions[2].original_name, None);
    }

    #[test]
    fn head_mtime_follows_main_and_linked_worktree_checkouts() {
        let root = tempfile::tempdir().unwrap();
        let main = root.path().join("main");
        fs::create_dir_all(main.join(".git/worktrees/wt")).unwrap();
        fs::create_dir_all(main.join("src/deep")).unwrap();
        fs::write(main.join(".git/HEAD"), "ref: refs/heads/main\n").unwrap();
        fs::write(
            main.join(".git/worktrees/wt/HEAD"),
            "ref: refs/heads/feat\n",
        )
        .unwrap();
        let wt = root.path().join("wt");
        fs::create_dir_all(&wt).unwrap();
        fs::write(
            wt.join(".git"),
            format!("gitdir: {}\n", main.join(".git/worktrees/wt").display()),
        )
        .unwrap();

        let main_head = fs::metadata(main.join(".git/HEAD"))
            .unwrap()
            .modified()
            .unwrap();
        let wt_head = fs::metadata(main.join(".git/worktrees/wt/HEAD"))
            .unwrap()
            .modified()
            .unwrap();
        assert_eq!(head_mtime(&main.join("src/deep")), Some(main_head));
        assert_eq!(head_mtime(&wt), Some(wt_head));
        assert_eq!(head_mtime(&root.path().join("nowhere")), None);
    }

    #[test]
    fn parses_tmux_locator() {
        let loc = parse_tmux_loc("0:@7.%7").unwrap();
        assert_eq!(
            (loc.session.as_str(), loc.window.as_str(), loc.pane.as_str()),
            ("0", "@7", "%7")
        );
        assert_eq!(
            parse_tmux_loc("my:sess:@12.%30").unwrap().session,
            "my:sess"
        );
        assert!(parse_tmux_loc("garbage").is_none());
        assert!(parse_tmux_loc("0:7.7").is_none());
    }

    #[test]
    fn parses_ps_output() {
        let m = parse_ps("  123 ttys000\n  456 ??\n 789 pts/3\n");
        assert_eq!(m[&123].as_deref(), Some("/dev/ttys000"));
        assert_eq!(m[&456], None);
        assert_eq!(m[&789].as_deref(), Some("/dev/pts/3"));
    }

    #[test]
    fn parses_agents() {
        let agents: Vec<AgentEntry> = serde_json::from_str(
            r#"[{"id":"84c6c6c4","cwd":"/f","kind":"background","startedAt":5,"sessionId":"s-parked","state":"blocked"},
                {"pid":1,"id":"a3f9e7bf","cwd":"/a","kind":"background","sessionId":"s-live","status":"waiting","waitingFor":"permission prompt"}]"#,
        )
        .unwrap();
        assert_eq!(agents[0].id.as_deref(), Some("84c6c6c4"));
        assert_eq!(agents[1].status.as_deref(), Some("waiting"));
        assert_eq!(agents[1].waiting_for.as_deref(), Some("permission prompt"));
    }

    #[test]
    fn parses_attach_clients_and_agent_views() {
        let ps = "1 ttys003  /Users/me/.local/bin/claude attach fa14b19c\n\
                  2 ttys004  -zsh\n\
                  3 ??       claude attach abcd1234\n\
                  4 ttys005  claude attach --help\n\
                  5 ttys006  vim claude attach.md\n\
                  6 ttys007  /Users/me/.local/bin/claude agents\n\
                  7 ttys008  claude agents --cwd /a/b\n\
                  8 ttys009  claude agents --cwd=/c\n\
                  9 ttys010  claude agents --json\n\
                  10 ??      claude agents\n";
        let c = parse_clients(ps);
        assert_eq!(
            c.attach,
            vec![("fa14b19c".to_string(), "/dev/ttys003".to_string())]
        );
        assert_eq!(
            c.views,
            vec![
                (6, "/dev/ttys007".to_string(), None),
                (7, "/dev/ttys008".to_string(), Some("/a/b".to_string())),
                (8, "/dev/ttys009".to_string(), Some("/c".to_string())),
            ]
        );
    }

    #[test]
    fn reads_continued_in_marker() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("old.jsonl");
        let filler = format!(
            "{{\"type\":\"user\",\"cwd\":\"/x\",\"pad\":\"{}\"}}\n",
            "a".repeat(100_000)
        );
        let tail = concat!(
            r#"{"type":"system","content":"Backgrounding after the current tool finishes…"}"#,
            "\n",
            r#"{"type":"continued-in","sessionId":"old","continuedInSessionId":"new"}"#,
            "\n",
            r#"{"type":"cost-state"}"#,
            "\n",
        );
        fs::write(&path, format!("{filler}{tail}")).unwrap();
        assert_eq!(transcript_tail(&path).continued_in.as_deref(), Some("new"));

        let plain = dir.path().join("plain.jsonl");
        fs::write(&plain, r#"{"type":"user","cwd":"/x"}"#).unwrap();
        assert_eq!(transcript_tail(&plain).continued_in, None);

        let info = parse_transcript(format!("{filler}{tail}").as_bytes());
        assert_eq!(info.continued_in.as_deref(), Some("new"));
        assert_eq!(info.cwd.as_deref(), Some("/x"));
    }

    fn view(pid: i64, cwd: &str, filter: Option<&str>, focus: FocusState) -> AgentView {
        AgentView {
            pid,
            cwd: Some(cwd.into()),
            filter_cwd: filter.map(Into::into),
            tmux: None,
            tty: "/dev/x".into(),
            focus,
        }
    }

    #[test]
    fn picks_agent_view() {
        let views = vec![
            view(1, "/home/me", None, FocusState::Ready),
            view(2, "/home/me/projects", None, FocusState::Ready),
            view(3, "/home/me/projects/app", None, FocusState::Detached),
            view(4, "/elsewhere", Some("/other"), FocusState::Ready),
        ];
        assert_eq!(
            pick_agent_view(&views, "/home/me/projects/app/sub")
                .unwrap()
                .pid,
            2
        );
        assert_eq!(pick_agent_view(&views, "/tmp").unwrap().pid, 1);
        assert_eq!(pick_agent_view(&views[3..], "/tmp"), None);
        assert_eq!(pick_agent_view(&views[3..], "/other/x").unwrap().pid, 4);
        assert!(pick_agent_view(&[], "/x").is_none());
    }

    #[test]
    fn parses_session_file() {
        let f: SessionFile = serde_json::from_str(
            r#"{"pid":27907,"sessionId":"abc","cwd":"/x","kind":"interactive","tmux":"0:@7.%7",
                "name":"n","status":"busy","updatedAt":2,"statusUpdatedAt":3,"extra":true,
                "spare":true,"jobId":"abc12345","waitingFor":"input needed"}"#,
        )
        .unwrap();
        assert_eq!(f.spare, Some(true));
        assert_eq!(f.job_id.as_deref(), Some("abc12345"));
        assert_eq!(f.waiting_for.as_deref(), Some("input needed"));
        assert_eq!(updated_ms(&f), 3);
        assert_eq!(f.tmux.as_deref(), Some("0:@7.%7"));
    }

    #[test]
    fn focus_states() {
        let mut tmux = TmuxState::default();
        let loc = parse_tmux_loc("0:@1.%1").unwrap();
        assert_eq!(
            focus_state(Some("bg"), None, None, &tmux),
            FocusState::Background
        );
        assert_eq!(
            focus_state(Some("interactive"), Some(&loc), None, &tmux),
            FocusState::Detached
        );
        tmux.clients.insert("0".into(), vec!["/dev/ttys000".into()]);
        assert_eq!(
            focus_state(Some("interactive"), Some(&loc), None, &tmux),
            FocusState::Ready
        );
        assert_eq!(
            focus_state(None, None, Some("/dev/ttys001"), &tmux),
            FocusState::Ready
        );
        assert_eq!(focus_state(None, None, None, &tmux), FocusState::NoTerminal);
    }

    #[test]
    fn transcript_title_priority_and_cwd() {
        let jsonl = [
            r#"{"type":"user","cwd":"/repo","gitBranch":"feat/x","message":{}}"#,
            r#"{"type":"user","cwd":"/other","gitBranch":"main"}"#,
            r#"{"type":"ai-title","aiTitle":"AI"}"#,
            r#"{"type":"agent-name","agentName":"old"}"#,
            r#"{"type":"agent-name","agentName":"new"}"#,
            r#"{"type":"last-prompt","lastPrompt":"do it"}"#,
        ]
        .join("\n");
        let info = parse_transcript(jsonl.as_bytes());
        assert_eq!(info.cwd.as_deref(), Some("/repo"));
        assert_eq!(info.git_branch.as_deref(), Some("feat/x"));
        assert_eq!(info.name(None).as_deref(), Some("new"));
        assert_eq!(info.name(Some("Summary")).as_deref(), Some("Summary"));

        let only_prompt =
            parse_transcript(r#"{"type":"last-prompt","lastPrompt":"hello\nworld"}"#.as_bytes());
        assert_eq!(only_prompt.name(None).as_deref(), Some("hello world"));
    }

    fn cached(cache: &mut TranscriptCache, path: &Path) -> TranscriptInfo {
        let len = fs::metadata(path).unwrap().len();
        let next = cache.entries.get(path).map_or(1, |e| e.mtime_ms + 1);
        let mtime = UNIX_EPOCH + Duration::from_millis(next as u64);
        transcript_info(cache, path, mtime, len).unwrap()
    }

    #[test]
    fn incremental_parse_matches_full_parse() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("s.jsonl");
        let first = concat!(
            r#"{"type":"user","cwd":"/repo","gitBranch":"feat/x"}"#,
            "\n",
            r#"{"type":"ai-title","aiTitle":"one"}"#,
            "\n",
        );
        fs::write(&path, first).unwrap();
        let mut cache = TranscriptCache::default();
        assert_eq!(cached(&mut cache, &path).name(None).as_deref(), Some("one"));

        let more = concat!(
            r#"{"type":"user","cwd":"/other"}"#,
            "\n",
            r#"{"type":"custom-title","customTitle":"two"}"#,
            "\n",
            r#"{"type":"continued-in","continuedInSessionId":"next"}"#,
            "\n",
        );
        fs::write(&path, format!("{first}{more}")).unwrap();
        let incremental = cached(&mut cache, &path);
        assert_eq!(
            incremental,
            parse_transcript(format!("{first}{more}").as_bytes())
        );
        assert_eq!(incremental.cwd.as_deref(), Some("/repo"));
        assert_eq!(incremental.continued_in.as_deref(), Some("next"));
    }

    #[test]
    fn partial_last_line_waits_for_its_newline() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("s.jsonl");
        let done = concat!(r#"{"type":"user","cwd":"/repo"}"#, "\n");
        let title = r#"{"type":"ai-title","aiTitle":"late"}"#;
        fs::write(&path, format!("{done}{}", &title[..10])).unwrap();
        let mut cache = TranscriptCache::default();
        assert_eq!(cached(&mut cache, &path).ai_title, None);
        assert_eq!(cache.entries[&path].offset, done.len() as u64);

        fs::write(&path, format!("{done}{title}\n")).unwrap();
        assert_eq!(cached(&mut cache, &path).ai_title.as_deref(), Some("late"));
    }

    #[test]
    fn shrunk_transcript_is_parsed_again() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("s.jsonl");
        fs::write(
            &path,
            concat!(
                r#"{"type":"user","cwd":"/old"}"#,
                "\n",
                r#"{"type":"ai-title","aiTitle":"a long old title"}"#,
                "\n"
            ),
        )
        .unwrap();
        let mut cache = TranscriptCache::default();
        cached(&mut cache, &path);
        fs::write(&path, concat!(r#"{"type":"user","cwd":"/new"}"#, "\n")).unwrap();
        let info = cached(&mut cache, &path);
        assert_eq!(info.cwd.as_deref(), Some("/new"));
        assert_eq!(info.ai_title, None);
    }

    #[test]
    fn cache_file_round_trips() {
        let dir = tempfile::tempdir().unwrap();
        let file = transcript_cache_file(&dir.path().join("codereview.db"));
        assert!(file.ends_with("codereview-transcripts.json"));
        let mut entries = HashMap::new();
        entries.insert(
            PathBuf::from("/t/s.jsonl"),
            CachedTranscript {
                mtime_ms: 42,
                offset: 7,
                info: TranscriptInfo {
                    cwd: Some("/repo".into()),
                    ai_title: Some("t".into()),
                    ..Default::default()
                },
            },
        );
        save_cache_file(&file, &entries);
        assert_eq!(load_cache_file(&file), entries);
        assert!(load_cache_file(&dir.path().join("missing.json")).is_empty());
    }

    fn assistant(ts: &str, read: i64, h1: i64, m5: i64, extra: &str) -> String {
        format!(
            r#"{{"type":"assistant"{extra},"timestamp":"{ts}","message":{{"model":"claude-opus-5-5","usage":{{"input_tokens":2,"cache_read_input_tokens":{read},"cache_creation_input_tokens":{},"cache_creation":{{"ephemeral_1h_input_tokens":{h1},"ephemeral_5m_input_tokens":{m5}}}}}}}}}"#,
            h1 + m5
        )
    }

    fn cache_of(lines: &[String]) -> Option<SessionCache> {
        cache_from_lines(lines.iter().rev().map(String::as_str))
    }

    const T0_MS: i64 = 1_796_896_800_000;

    #[test]
    fn cache_keeps_ttl_of_last_write() {
        let lines = [
            assistant("2026-12-10T09:00:00Z", 1000, 500, 0, ""),
            r#"{"type":"user","message":{"content":"next"}}"#.to_string(),
            assistant("2026-12-10T10:00:00Z", 180_000, 0, 0, ""),
        ];
        let cache = cache_of(&lines).unwrap();
        assert_eq!(cache.ttl, "1h");
        assert_eq!(cache.tokens, 180_002);
        assert_eq!(cache.expires_at, T0_MS + 3_600_000);
    }

    #[test]
    fn cache_five_minute_write() {
        let lines = [assistant("2026-12-10T10:00:00Z", 100, 0, 50, "")];
        let cache = cache_of(&lines).unwrap();
        assert_eq!(cache.ttl, "5m");
        assert_eq!(cache.tokens, 152);
        assert_eq!(cache.expires_at, T0_MS + 300_000);
    }

    #[test]
    fn cache_skips_sidechain_and_synthetic() {
        let lines = [
            assistant("2026-12-10T10:00:00Z", 100, 10, 0, ""),
            assistant("2026-12-10T10:30:00Z", 900, 0, 50, r#","isSidechain":true"#),
            r#"{"type":"assistant","timestamp":"2026-12-10T10:40:00Z","message":{"model":"<synthetic>","usage":{"input_tokens":0}}}"#.to_string(),
        ];
        let cache = cache_of(&lines).unwrap();
        assert_eq!(cache.ttl, "1h");
        assert_eq!(cache.expires_at, T0_MS + 3_600_000);
    }

    #[test]
    fn cache_none_without_cache_tokens() {
        assert_eq!(
            cache_of(&[assistant("2026-12-10T10:00:00Z", 0, 0, 0, "")]),
            None
        );
        assert_eq!(
            cache_of(&[r#"{"type":"user","cwd":"/x"}"#.to_string()]),
            None
        );
    }
}
