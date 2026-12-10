use std::collections::HashMap;
use std::path::PathBuf;

use rusqlite::Connection;
use tauri::State;

use crate::commands::worktree::resolve_checkout;
use crate::db::Db;
use crate::error::{AppError, AppResult};
use crate::git;
use crate::graph::blame::{self, BlameResult, HistoryEntry};

const MAX_HISTORY_PAGE: u32 = 500;

async fn on_checkout<T: Send + 'static>(
    db: &Db,
    repo_id: i64,
    sha: String,
    run: impl FnOnce(PathBuf, String) -> AppResult<T> + Send + 'static,
) -> AppResult<T> {
    git::validate_commit_ref(&sha)?;
    let checkout = resolve_checkout(db, repo_id, None)?;
    tauri::async_runtime::spawn_blocking(move || {
        git::ensure_commit(&checkout, &sha)?;
        run(checkout, sha)
    })
    .await
    .map_err(|e| AppError::Other(format!("git task failed: {e}")))?
}

fn mirror_pr_numbers(
    conn: &Connection,
    repo_id: i64,
    shas: &[&str],
) -> AppResult<HashMap<String, i64>> {
    if shas.is_empty() {
        return Ok(HashMap::new());
    }
    let placeholders = vec!["?"; shas.len()].join(",");
    let sql = format!(
        "SELECT head_sha, number FROM gh_pr WHERE repo_id = ? AND head_sha IN ({placeholders})"
    );
    let mut stmt = conn.prepare(&sql)?;
    let mut params: Vec<&dyn rusqlite::ToSql> = vec![&repo_id];
    params.extend(shas.iter().map(|s| s as &dyn rusqlite::ToSql));
    let rows = stmt.query_map(params.as_slice(), |r| {
        Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?))
    })?;
    let mut out = HashMap::new();
    for row in rows {
        let (sha, number) = row?;
        out.insert(sha, number);
    }
    Ok(out)
}

pub(crate) fn fill_blame_prs(
    conn: &Connection,
    repo_id: i64,
    result: &mut BlameResult,
) -> AppResult<()> {
    let missing: Vec<&str> = result
        .commits
        .iter()
        .filter(|c| c.pr_number.is_none())
        .map(|c| c.sha.as_str())
        .collect();
    let found = mirror_pr_numbers(conn, repo_id, &missing)?;
    for c in &mut result.commits {
        if c.pr_number.is_none() {
            c.pr_number = found.get(&c.sha).copied();
        }
    }
    Ok(())
}

pub(crate) fn fill_history_prs(
    conn: &Connection,
    repo_id: i64,
    entries: &mut [HistoryEntry],
) -> AppResult<()> {
    let missing: Vec<&str> = entries
        .iter()
        .filter(|e| e.pr_number.is_none())
        .map(|e| e.commit.sha.as_str())
        .collect();
    let found = mirror_pr_numbers(conn, repo_id, &missing)?;
    for e in entries {
        if e.pr_number.is_none() {
            e.pr_number = found.get(&e.commit.sha).copied();
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn file_blame(
    repo_id: i64,
    sha: String,
    path: String,
    db: State<'_, Db>,
) -> AppResult<BlameResult> {
    let mut result = on_checkout(&db, repo_id, sha, move |checkout, sha| {
        blame::blame(&checkout, &sha, &path)
    })
    .await?;
    let conn = db.0.lock().unwrap();
    fill_blame_prs(&conn, repo_id, &mut result)?;
    Ok(result)
}

#[tauri::command]
pub async fn file_history(
    repo_id: i64,
    sha: String,
    path: String,
    skip: u32,
    limit: u32,
    db: State<'_, Db>,
) -> AppResult<Vec<HistoryEntry>> {
    let limit = limit.clamp(1, MAX_HISTORY_PAGE);
    let mut entries = on_checkout(&db, repo_id, sha, move |checkout, sha| {
        blame::file_history(&checkout, &sha, &path, skip, limit)
    })
    .await?;
    let conn = db.0.lock().unwrap();
    fill_history_prs(&conn, repo_id, &mut entries)?;
    Ok(entries)
}

#[tauri::command]
pub async fn file_at_commit(
    repo_id: i64,
    sha: String,
    path: String,
    db: State<'_, Db>,
) -> AppResult<String> {
    on_checkout(&db, repo_id, sha, move |checkout, sha| {
        git::show_file(&checkout, &sha, &path)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::graph::blame::{BlameCommit, BlameRun};

    fn conn() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE gh_pr (repo_id INTEGER, number INTEGER, head_sha TEXT);
             INSERT INTO gh_pr VALUES (1, 42, 'aaa'), (2, 99, 'bbb');",
        )
        .unwrap();
        conn
    }

    fn commit(sha: &str, pr: Option<i64>) -> BlameCommit {
        BlameCommit {
            sha: sha.into(),
            author_name: String::new(),
            author_email: String::new(),
            author_time: 0,
            summary: String::new(),
            path: String::new(),
            pr_number: pr,
        }
    }

    #[test]
    fn mirror_fills_only_missing_and_same_repo() {
        let conn = conn();
        let mut r = BlameResult {
            commits: vec![
                commit("aaa", None),
                commit("bbb", None),
                commit("ccc", Some(5)),
            ],
            runs: vec![BlameRun {
                start_line: 1,
                count: 1,
                sha: "aaa".into(),
            }],
        };
        fill_blame_prs(&conn, 1, &mut r).unwrap();
        let prs: Vec<Option<i64>> = r.commits.iter().map(|c| c.pr_number).collect();
        assert_eq!(prs, vec![Some(42), None, Some(5)]);
    }
}
