use std::path::{Path, PathBuf};

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager, State};

use super::chat::{
    earlier_messages_in, new_session_id, replay_block, session_profile, ChatTurnResult, CHAT_TOOLS,
    REPLAY_CAP_BYTES,
};
use crate::ai::profiles::{self, Feature};
use crate::ai::{Access, OneShot, SessionMode, SystemPrompt, SystemPromptMode, ToolPolicy};
use crate::db::models::{skills_value, ChatMessage};
use crate::db::{Db, DbPath};
use crate::error::{AppError, AppResult};
use crate::run_usage::RunTag;

pub const SCOPES: [&str; 3] = ["board", "inbox_new", "inbox_conversations"];

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SnapshotRef {
    pub key: String,
    pub kind: String,
    #[serde(rename = "ref")]
    pub reference: String,
    pub title: String,
    pub url: String,
    #[serde(default)]
    pub selected: bool,
    #[serde(default)]
    pub detail: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    pub state: Value,
    pub filters_text: String,
    pub refs: Vec<SnapshotRef>,
    pub total: i64,
    pub hash: String,
}

#[derive(Debug, Serialize)]
pub struct WorkspaceChat {
    pub id: i64,
    pub scope: String,
    pub title: Option<String>,
    pub snapshot: Value,
    pub snapshot_hash: String,
    pub item_count: i64,
    pub message_count: i64,
    pub created_at: String,
    pub updated_at: String,
}

struct ChatRow {
    id: i64,
    scope: String,
    snapshot: Snapshot,
    session_id: Option<String>,
    session_harness: Option<String>,
    profile_id: Option<i64>,
}

fn now() -> String {
    crate::clock::now_rfc3339()
}

fn ensure_scope(scope: &str) -> AppResult<()> {
    if SCOPES.contains(&scope) {
        Ok(())
    } else {
        Err(AppError::Other(format!("unknown chat scope: {scope}")))
    }
}

fn list(conn: &Connection, scope: &str) -> AppResult<Vec<WorkspaceChat>> {
    let mut stmt = conn.prepare(
        "SELECT c.id, c.scope, c.title, c.snapshot_json, c.snapshot_hash, c.item_count,
                (SELECT COUNT(*) FROM workspace_chat_message m WHERE m.chat_id = c.id),
                c.created_at, c.updated_at
           FROM workspace_chat c WHERE c.scope = ?1 ORDER BY c.id",
    )?;
    let rows = stmt
        .query_map(params![scope], |r| {
            let raw: String = r.get(3)?;
            Ok(WorkspaceChat {
                id: r.get(0)?,
                scope: r.get(1)?,
                title: r.get(2)?,
                snapshot: serde_json::from_str(&raw).unwrap_or(Value::Null),
                snapshot_hash: r.get(4)?,
                item_count: r.get(5)?,
                message_count: r.get(6)?,
                created_at: r.get(7)?,
                updated_at: r.get(8)?,
            })
        })?
        .collect::<rusqlite::Result<_>>()?;
    Ok(rows)
}

fn get(conn: &Connection, id: i64) -> AppResult<WorkspaceChat> {
    let scope: String = conn
        .query_row(
            "SELECT scope FROM workspace_chat WHERE id = ?1",
            params![id],
            |r| r.get(0),
        )
        .optional()?
        .ok_or_else(|| AppError::Other(format!("chat {id} not found")))?;
    list(conn, &scope)?
        .into_iter()
        .find(|c| c.id == id)
        .ok_or_else(|| AppError::Other(format!("chat {id} not found")))
}

fn load_row(conn: &Connection, id: i64) -> AppResult<ChatRow> {
    let row = conn
        .query_row(
            "SELECT id, scope, snapshot_json, session_id, session_harness, profile_id
               FROM workspace_chat WHERE id = ?1",
            params![id],
            |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, Option<String>>(3)?,
                    r.get::<_, Option<String>>(4)?,
                    r.get::<_, Option<i64>>(5)?,
                ))
            },
        )
        .optional()?
        .ok_or_else(|| AppError::Other(format!("chat {id} not found")))?;
    let snapshot = serde_json::from_str(&row.2)
        .map_err(|e| AppError::Other(format!("chat {id} has an unreadable snapshot: {e}")))?;
    Ok(ChatRow {
        id: row.0,
        scope: row.1,
        snapshot,
        session_id: row.3,
        session_harness: row.4,
        profile_id: row.5,
    })
}

fn insert(conn: &Connection, scope: &str, snapshot: &Snapshot) -> AppResult<i64> {
    ensure_scope(scope)?;
    let ts = now();
    conn.execute(
        "INSERT INTO workspace_chat (scope, snapshot_json, snapshot_hash, item_count, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?5)",
        params![
            scope,
            serde_json::to_string(snapshot).map_err(|e| AppError::Other(e.to_string()))?,
            snapshot.hash,
            snapshot.total,
            ts
        ],
    )?;
    Ok(conn.last_insert_rowid())
}

fn scope_label(scope: &str) -> &'static str {
    match scope {
        "board" => "Board (kanban of tracked PRs and issues)",
        "inbox_new" => "Inbox, New tab (PRs and issues that need their attention)",
        _ => "Inbox, Conversations tab (review threads and discussions they take part in)",
    }
}

fn kind_label(kind: &str) -> &str {
    match kind {
        "pr" => "PR",
        "issue" => "issue",
        "thread" => "review thread",
        "discussion" => "discussion comment",
        other => other,
    }
}

fn items_block(refs: &[SnapshotRef]) -> String {
    if refs.is_empty() {
        return "- None: the view was empty.".into();
    }
    let mut ordered: Vec<&SnapshotRef> = refs.iter().filter(|r| r.selected).collect();
    ordered.extend(refs.iter().filter(|r| !r.selected));
    ordered
        .iter()
        .map(|r| {
            let selected = if r.selected { "[selected] " } else { "" };
            let detail = r
                .detail
                .as_deref()
                .filter(|d| !d.is_empty())
                .map(|d| format!(" ({d})"))
                .unwrap_or_default();
            format!(
                "- {selected}{} {} \"{}\"{detail} {}",
                kind_label(&r.kind),
                r.reference,
                r.title.replace('\n', " "),
                r.url
            )
        })
        .collect::<Vec<_>>()
        .join("\n")
}

fn system_prompt(template: &str, scope: &str, snapshot: &Snapshot, workdir: &Path) -> String {
    let left_out = snapshot.total - snapshot.refs.len() as i64;
    let omitted = if left_out > 0 {
        format!("\n({left_out} more items in view were left out: ask the user to filter if they matter.)")
    } else {
        String::new()
    };
    let filters = if snapshot.filters_text.trim().is_empty() {
        "none".to_string()
    } else {
        snapshot.filters_text.clone()
    };
    crate::prompts::render(
        template,
        &[
            ("scope", scope_label(scope)),
            ("filters", &filters),
            ("items", &items_block(&snapshot.refs)),
            ("omitted", &omitted),
            ("workdir", &workdir.display().to_string()),
        ],
    )
}

pub fn default_workdir(db_path: &Path) -> PathBuf {
    db_path
        .parent()
        .map(Path::to_path_buf)
        .unwrap_or_else(std::env::temp_dir)
        .join("chat")
}

fn resolve_workdir(requested: Option<&str>, db_path: &Path) -> AppResult<PathBuf> {
    let dir = match requested.map(str::trim).filter(|s| !s.is_empty()) {
        Some(p) => PathBuf::from(crate::commands::repo::expand_home(p)),
        None => default_workdir(db_path),
    };
    std::fs::create_dir_all(&dir).map_err(|e| {
        AppError::Chat(format!(
            "can't create the chat directory {}: {e}",
            dir.display()
        ))
    })?;
    Ok(dir)
}

#[allow(clippy::too_many_arguments)]
fn turn_request<'a>(
    chat_id: i64,
    session_id: &'a str,
    file_tag: &'a str,
    is_first_turn: bool,
    model: &'a str,
    system_prompt: Option<&'a str>,
    workdir: &'a Path,
    text: &'a str,
) -> OneShot<'a> {
    OneShot {
        model,
        system_prompt: system_prompt
            .filter(|_| is_first_turn)
            .map(SystemPrompt::Text),
        system_prompt_mode: SystemPromptMode::Append,
        file_tag,
        prompt: text,
        cwd: workdir,
        extra_dirs: Vec::new(),
        tools: ToolPolicy::Allowlist(CHAT_TOOLS.map(String::from).to_vec()),
        access: Access::Edit,
        session: if is_first_turn {
            SessionMode::New(session_id)
        } else {
            SessionMode::Resume(session_id)
        },
        max_turns: None,
        effort: None,
        env: Vec::new(),
        extra_args: Vec::new(),
        usage_tag: RunTag::new("workspace_chat").variant(chat_id.to_string()),
        collect_skills: true,
    }
}

fn clean_title(reply: &str) -> Option<String> {
    let line = reply.lines().map(str::trim).find(|l| !l.is_empty())?;
    let line =
        line.trim_matches(|c: char| c == '"' || c == '\'' || c == '`' || c == '.' || c == '*');
    let words: Vec<&str> = line.split_whitespace().take(3).collect();
    let title: String = words.join(" ").chars().take(28).collect();
    (!title.is_empty()).then_some(title)
}

fn name_chat(app: &AppHandle, chat_id: i64, filters_text: String, workdir: PathBuf) {
    let db = app.state::<Db>();
    let (template, resolved) = {
        let conn = db.0.lock().unwrap();
        (
            crate::prompts::resolve(&conn, crate::prompts::WORKSPACE_CHAT_TITLE),
            profiles::resolve_feature(&conn, Feature::Chat),
        )
    };
    let title = template.ok().and_then(|system| {
        let model = resolved.model_or_builtin("haiku");
        let prompt = format!(
            "Filters: {}",
            if filters_text.trim().is_empty() {
                "none (everything)"
            } else {
                filters_text.as_str()
            }
        );
        let file_tag = format!("workspace_chat_title_{chat_id}");
        let mut req = OneShot {
            model: &model,
            system_prompt: Some(SystemPrompt::Text(&system)),
            system_prompt_mode: SystemPromptMode::Replace,
            file_tag: &file_tag,
            prompt: &prompt,
            cwd: &workdir,
            extra_dirs: Vec::new(),
            tools: ToolPolicy::None,
            access: Access::Default,
            session: SessionMode::Ephemeral,
            max_turns: Some(1),
            effort: Some("low"),
            env: vec![("CLAUDE_SUMMARY_RUNNING".into(), "1".into())],
            extra_args: Vec::new(),
            usage_tag: RunTag::new("workspace_chat_title").harness(resolved.harness.id()),
            collect_skills: false,
        };
        req.extra_args
            .extend(resolved.harness.settings_args(&resolved.settings));
        match resolved.harness.one_shot(&req) {
            Ok(turn) => clean_title(&turn.text),
            Err(e) => {
                log::warn!(target: "ai", "naming chat {chat_id} failed: {e}");
                None
            }
        }
    });
    let title = title.unwrap_or_else(|| "Chat".into());
    let conn = db.0.lock().unwrap();
    let _ = conn.execute(
        "UPDATE workspace_chat SET title = ?1 WHERE id = ?2 AND title IS NULL",
        params![title, chat_id],
    );
    drop(conn);
    let _ = app.emit("workspace-chat-updated", chat_id);
}

#[tauri::command]
pub fn workspace_chat_list(scope: String, db: State<Db>) -> AppResult<Vec<WorkspaceChat>> {
    ensure_scope(&scope)?;
    list(&db.0.lock().unwrap(), &scope)
}

#[tauri::command]
pub fn workspace_chat_create(
    scope: String,
    snapshot: Snapshot,
    workdir: Option<String>,
    app: AppHandle,
    db: State<Db>,
    db_path: State<DbPath>,
) -> AppResult<WorkspaceChat> {
    let chat = {
        let conn = db.0.lock().unwrap();
        let id = insert(&conn, &scope, &snapshot)?;
        get(&conn, id)?
    };
    if crate::ai_gate::is_enabled() {
        if let Ok(dir) = resolve_workdir(workdir.as_deref(), &db_path.0) {
            let app = app.clone();
            let filters = snapshot.filters_text.clone();
            let id = chat.id;
            tauri::async_runtime::spawn_blocking(move || name_chat(&app, id, filters, dir));
        }
    }
    Ok(chat)
}

#[tauri::command]
pub fn workspace_chat_messages(chat_id: i64, db: State<Db>) -> AppResult<Vec<ChatMessage>> {
    let conn = db.0.lock().unwrap();
    let mut stmt =
        conn.prepare("SELECT * FROM workspace_chat_message WHERE chat_id = ?1 ORDER BY id")?;
    let messages = stmt
        .query_map(params![chat_id], ChatMessage::from_row)?
        .collect::<rusqlite::Result<_>>()?;
    Ok(messages)
}

#[tauri::command]
pub fn workspace_chat_delete(chat_id: i64, db: State<Db>) -> AppResult<()> {
    db.0.lock()
        .unwrap()
        .execute("DELETE FROM workspace_chat WHERE id = ?1", params![chat_id])?;
    Ok(())
}

#[tauri::command]
pub fn workspace_chat_profile_id(chat_id: i64, db: State<Db>) -> AppResult<Option<i64>> {
    let conn = db.0.lock().unwrap();
    let row = load_row(&conn, chat_id)?;
    Ok(session_profile(
        &conn,
        row.profile_id,
        row.session_id.as_deref(),
        row.session_harness.as_deref(),
        None,
    )
    .0
    .profile_id)
}

#[tauri::command]
pub fn workspace_chat_default_dir(db_path: State<DbPath>) -> String {
    default_workdir(&db_path.0).display().to_string()
}

#[tauri::command]
pub async fn workspace_chat_send(
    chat_id: i64,
    text: String,
    profile_id: Option<i64>,
    workdir: Option<String>,
    snapshot: Option<Snapshot>,
    db: State<'_, Db>,
    db_path: State<'_, DbPath>,
) -> AppResult<ChatTurnResult> {
    crate::ai_gate::ensure_enabled()?;
    let (row, template, resolved, switched, replay) = {
        let conn = db.0.lock().unwrap();
        let template = crate::prompts::resolve(&conn, crate::prompts::WORKSPACE_CHAT_SYSTEM)?;
        let row = load_row(&conn, chat_id)?;
        let (resolved, switched) = session_profile(
            &conn,
            row.profile_id,
            row.session_id.as_deref(),
            row.session_harness.as_deref(),
            profile_id,
        );
        resolved.ensure_local("A Board or Inbox chat")?;
        let replay = if switched {
            replay_block(
                &earlier_messages_in(&conn, "workspace_chat_message", row.id)?,
                REPLAY_CAP_BYTES,
            )
        } else {
            None
        };
        (row, template, resolved, switched, replay)
    };
    let workdir = resolve_workdir(workdir.as_deref(), &db_path.0)?;

    let existing_session = row.session_id.clone().filter(|_| !switched);
    let is_first_turn = existing_session.is_none();
    let session_id = existing_session.unwrap_or_else(new_session_id);
    let model = resolved.model_for("");
    let system = is_first_turn.then(|| {
        let mut prompt = system_prompt(&template, &row.scope, &row.snapshot, &workdir);
        if let Some(replay) = &replay {
            prompt.push_str("\n\n");
            prompt.push_str(replay);
        }
        prompt
    });

    let harness_id = resolved.harness.id();
    let resolved_profile = resolved.profile_id;
    let turn = {
        let session_id = session_id.clone();
        let model = model.clone();
        let workdir = workdir.clone();
        let text = text.clone();
        tauri::async_runtime::spawn_blocking(move || {
            let file_tag = format!("workspace_chat_{session_id}");
            let mut req = turn_request(
                chat_id,
                &session_id,
                &file_tag,
                is_first_turn,
                &model,
                system.as_deref(),
                &workdir,
                &text,
            );
            req.usage_tag = req.usage_tag.harness(resolved.harness.id());
            req.extra_args
                .extend(resolved.harness.settings_args(&resolved.settings));
            resolved.harness.one_shot(&req)
        })
        .await
        .map_err(|e| AppError::Other(format!("chat task failed: {e}")))??
    };
    let session_id = turn.session_id.clone().unwrap_or(session_id);

    {
        let conn = db.0.lock().unwrap();
        let ts = now();
        conn.execute(
            "UPDATE workspace_chat SET
                session_id = ?1,
                session_harness = ?2,
                profile_id = ?3,
                model = ?4,
                total_input_tokens = total_input_tokens + ?5,
                total_output_tokens = total_output_tokens + ?6,
                total_cost_usd = total_cost_usd + ?7,
                updated_at = ?8
             WHERE id = ?9",
            params![
                session_id,
                harness_id,
                resolved_profile,
                model,
                turn.input_tokens,
                turn.output_tokens,
                turn.cost_usd,
                ts,
                chat_id
            ],
        )?;
        if let Some(snapshot) = &snapshot {
            conn.execute(
                "UPDATE workspace_chat SET snapshot_json = ?1, snapshot_hash = ?2, item_count = ?3
                 WHERE id = ?4",
                params![
                    serde_json::to_string(snapshot).map_err(|e| AppError::Other(e.to_string()))?,
                    snapshot.hash,
                    snapshot.total,
                    chat_id
                ],
            )?;
        }
        conn.execute(
            "INSERT INTO workspace_chat_message (chat_id, role, content, created_at) VALUES (?1, 'user', ?2, ?3)",
            params![chat_id, text, ts],
        )?;
        conn.execute(
            "INSERT INTO workspace_chat_message
               (chat_id, role, content, skills, input_tokens, output_tokens, cost_usd, created_at)
             VALUES (?1, 'assistant', ?2, ?3, ?4, ?5, ?6, ?7)",
            params![
                chat_id,
                turn.text,
                skills_value(&turn.skills),
                turn.input_tokens,
                turn.output_tokens,
                turn.cost_usd,
                ts
            ],
        )?;
    }

    Ok(ChatTurnResult {
        text: turn.text,
        input_tokens: turn.input_tokens,
        output_tokens: turn.output_tokens,
        cost_usd: turn.cost_usd,
        skills: turn.skills,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ai::claude;
    use crate::test_support::{argv, strs};

    fn r(kind: &str, reference: &str, selected: bool) -> SnapshotRef {
        SnapshotRef {
            key: format!("{kind}:{reference}"),
            kind: kind.into(),
            reference: reference.into(),
            title: format!("t {reference}"),
            url: format!("https://github.com/{reference}"),
            selected,
            detail: None,
        }
    }

    fn snap(refs: Vec<SnapshotRef>, total: i64) -> Snapshot {
        Snapshot {
            state: serde_json::json!({ "repos": ["acme/widgets"] }),
            filters_text: "repo acme/widgets".into(),
            refs,
            total,
            hash: "h1".into(),
        }
    }

    #[test]
    fn items_list_selected_first_with_kind_and_url() {
        let block = items_block(&[
            r("pr", "acme/widgets#1", false),
            r("issue", "acme/widgets#2", true),
        ]);
        let lines: Vec<&str> = block.lines().collect();
        assert_eq!(
            lines[0],
            "- [selected] issue acme/widgets#2 \"t acme/widgets#2\" https://github.com/acme/widgets#2"
        );
        assert!(lines[1].starts_with("- PR acme/widgets#1"));
    }

    #[test]
    fn the_system_prompt_carries_the_view_and_notes_left_out_items() {
        let s = snap(vec![r("pr", "acme/widgets#1", false)], 3);
        let p = system_prompt(
            "{{scope}}|{{filters}}|{{items}}|{{omitted}}|{{workdir}}",
            "board",
            &s,
            Path::new("/w"),
        );
        assert!(p.starts_with("Board"));
        assert!(p.contains("|repo acme/widgets|- PR acme/widgets#1"));
        assert!(p.contains("2 more items in view were left out"));
        assert!(p.ends_with("|/w"));
        let full = snap(vec![r("pr", "acme/widgets#1", false)], 1);
        assert!(
            !system_prompt("{{omitted}}", "board", &full, Path::new("/w")).contains("left out")
        );
    }

    #[test]
    fn titles_are_cleaned_to_a_few_words() {
        assert_eq!(clean_title("\"Widgets CI\".\n"), Some("Widgets CI".into()));
        assert_eq!(clean_title("\n  **Alice**  "), Some("Alice".into()));
        assert_eq!(
            clean_title("one two three four five"),
            Some("one two three".into())
        );
        assert_eq!(clean_title("   "), None);
    }

    #[test]
    fn chats_are_listed_per_scope_and_keep_their_snapshot() {
        let conn = crate::db::open_memory();
        let s = snap(vec![r("pr", "acme/widgets#1", true)], 1);
        let a = insert(&conn, "board", &s).unwrap();
        insert(&conn, "inbox_new", &s).unwrap();
        assert!(insert(&conn, "nope", &s).is_err());
        let board = list(&conn, "board").unwrap();
        assert_eq!(board.len(), 1);
        assert_eq!(board[0].id, a);
        assert_eq!(board[0].snapshot_hash, "h1");
        assert_eq!(board[0].snapshot["refs"][0]["ref"], "acme/widgets#1");
        assert_eq!(board[0].snapshot["filtersText"], "repo acme/widgets");
        let row = load_row(&conn, a).unwrap();
        assert!(row.snapshot.refs[0].selected);
        assert!(row.session_id.is_none());
    }

    #[test]
    fn deleting_a_chat_deletes_its_messages() {
        let conn = crate::db::open_memory();
        let id = insert(&conn, "board", &snap(vec![], 0)).unwrap();
        conn.execute(
            "INSERT INTO workspace_chat_message (chat_id, role, content, skills, created_at) VALUES (?1, 'assistant', 'x', '[\"my-voice\"]', 'n')",
            params![id],
        )
        .unwrap();
        let skills: String = conn
            .query_row("SELECT skills FROM workspace_chat_message", [], |r| {
                r.get(0)
            })
            .unwrap();
        assert_eq!(
            crate::db::models::skills_column(Some(skills)),
            vec!["my-voice"]
        );
        conn.execute("DELETE FROM workspace_chat WHERE id = ?1", params![id])
            .unwrap();
        let n: i64 = conn
            .query_row("SELECT COUNT(*) FROM workspace_chat_message", [], |r| {
                r.get(0)
            })
            .unwrap();
        assert_eq!(n, 0);
    }

    #[test]
    fn a_turn_runs_in_the_workdir_with_skills_and_pins_its_session() {
        let wd = Path::new("/data/chat");
        let req = turn_request(4, "sid", "tag", true, "", Some("sys"), wd, "hi");
        let cmd = claude::command(&req, false, Some(Path::new("/p.txt")));
        let a = argv(&cmd);
        assert_eq!(
            &a[..4],
            &strs(&["-p", "--output-format", "stream-json", "--verbose"])[..]
        );
        assert!(a.contains(&"Skill".to_string()));
        assert_eq!(
            &a[a.len() - 4..],
            &strs(&[
                "--session-id",
                "sid",
                "--append-system-prompt-file",
                "/p.txt"
            ])[..]
        );
        assert_eq!(cmd.get_current_dir(), Some(wd));
        let next = turn_request(4, "sid", "tag", false, "", Some("sys"), wd, "again");
        assert!(next.system_prompt.is_none());
    }

    #[test]
    fn the_default_workdir_sits_next_to_the_database() {
        assert_eq!(
            default_workdir(Path::new("/data/codereview.db")),
            PathBuf::from("/data/chat")
        );
    }
}
