//! Tauri commands for the GitHub inbox: triage state on `inbox_entry`, read
//! through the mirror. Syncing it from GitHub lives in `crate::sync`.

use std::collections::HashMap;

use rusqlite::{params, params_from_iter, Connection, OptionalExtension};
use serde::Serialize;
use tauri::State;

use crate::db::models::{ItemReason, ItemRow, ItemWithReasons, Review};
use crate::db::Db;
use crate::error::AppResult;
use crate::inbox::{self, ViewerInfo};
use crate::mirror::Node;

fn now() -> String {
    crate::clock::now_rfc3339()
}

// ---------------------------------------------------------------------------
// meta key/value helpers
// ---------------------------------------------------------------------------

pub(crate) fn get_meta(conn: &Connection, key: &str) -> Option<String> {
    conn.query_row("SELECT value FROM meta WHERE key = ?1", params![key], |r| {
        r.get(0)
    })
    .optional()
    .ok()
    .flatten()
}

pub(crate) fn set_meta(conn: &Connection, key: &str, value: &str) -> AppResult<()> {
    conn.execute(
        "INSERT INTO meta (key, value) VALUES (?1, ?2)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        params![key, value],
    )?;
    Ok(())
}

// ---------------------------------------------------------------------------
// inbox_entry read/write helpers
// ---------------------------------------------------------------------------

macro_rules! lapse_misses {
    () => {
        5
    };
}

pub(crate) const LAPSE_MISSES: i64 = lapse_misses!();

/// An inbox entry joined with its mirrored facts, in the `ItemRow` shape. An
/// entry whose facts aren't mirrored yet renders as a placeholder until the
/// next sync fetches it. `stale` marks a New item whose every reason lapsed.
const ITEM_VIEW: &str = concat!(
    "(
    SELECT e.id, e.type,
        COALESCE(p.number, i.number, 0) AS number,
        COALESCE(r.remote_owner || '/' || r.remote_name, '') AS repo,
        COALESCE(p.title, i.title, '(not synced yet)') AS title,
        COALESCE(p.url, i.url, '') AS url,
        COALESCE(p.author_login, i.author_login) AS author_login,
        u.avatar_url AS author_avatar,
        COALESCE(p.state, i.state) AS state,
        COALESCE(p.is_draft, 0) AS is_draft,
        COALESCE(p.body_snippet, i.body_snippet) AS body,
        COALESCE(p.latest_comment, i.latest_comment) AS latest_comment,
        COALESCE(p.latest_actor, i.latest_actor) AS latest_actor,
        COALESCE(p.gh_updated_at, i.gh_updated_at, e.first_seen_at) AS updated_at,
        p.changed_files AS files_changed, p.additions, p.deletions,
        LOWER(s.ci_state) AS ci_state,
        p.review_decision,
        e.state AS inbox_state, e.archive_cause, COALESCE(e.state_at, e.first_seen_at) AS state_at,
        e.first_seen_at, e.viewed_at, e.forgotten_at, COALESCE(u.is_bot, 0) AS author_is_bot,
        CASE WHEN e.state = 'new'
              AND EXISTS (SELECT 1 FROM item_reasons x WHERE x.item_id = e.id AND x.reason != 'watch')
              AND NOT EXISTS (SELECT 1 FROM item_reasons x
                              WHERE x.item_id = e.id AND x.missed_runs < ",
    lapse_misses!(),
    ")
             THEN 1 ELSE 0 END AS stale,
        CASE WHEN EXISTS (SELECT 1 FROM item_reasons x WHERE x.item_id = e.id)
              AND NOT EXISTS (SELECT 1 FROM item_reasons x WHERE x.item_id = e.id AND x.reason != 'watch')
             THEN 1 ELSE 0 END AS unrequested,
        COALESCE(p.fetched_at, i.fetched_at, e.first_seen_at) AS last_refreshed,
        (SELECT COUNT(*) FROM gh_pr_artifact a WHERE a.pr_id = e.id) AS artifact_count
    FROM inbox_entry e
    LEFT JOIN gh_pr p ON p.node_id = e.id
    LEFT JOIN gh_issue i ON i.node_id = e.id
    LEFT JOIN repository r ON r.id = COALESCE(p.repo_id, i.repo_id)
    LEFT JOIN gh_user u ON u.login = COALESCE(p.author_login, i.author_login)
    LEFT JOIN gh_pr_status s ON s.pr_id = e.id
)"
);

/// My own PRs are on the Board already, so they are never queued.
const NOT_MY_PR: &str =
    "NOT (type = 'pr' AND id IN (SELECT item_id FROM item_reasons WHERE reason = 'author'))";

/// Has a reason to be listed: any reason but `watch` (a lapsed one shows as
/// stale), or a `watch` reason that hasn't lapsed. A watch-only item whose
/// search stopped finding it, or whose repo was unwatched, drops out.
const LISTABLE: &str = concat!(
    "id IN (SELECT item_id FROM item_reasons WHERE reason != 'watch' OR missed_runs < ",
    lapse_misses!(),
    ")"
);

/// Record a surfaced item. Its triage state is kept: a reopened item stays
/// where the user put it (only a new reason brings an archived one back).
pub(crate) fn upsert_entry(conn: &Connection, node: &Node, ts: &str) -> AppResult<()> {
    let typ = if node.is_pr() { "pr" } else { "issue" };
    conn.execute(
        "INSERT INTO inbox_entry (id, type, first_seen_at, state_at) VALUES (?1, ?2, ?3, ?3)
         ON CONFLICT(id) DO UPDATE SET type = excluded.type",
        params![node.id, typ, ts],
    )?;
    Ok(())
}

pub(crate) fn mark_search_complete(
    conn: &Connection,
    key: &inbox::SearchKey,
    ts: &str,
) -> AppResult<()> {
    conn.execute(
        "INSERT INTO inbox_search (reason, detail, item_type, last_complete_at) VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT(reason, detail, item_type) DO UPDATE SET last_complete_at = excluded.last_complete_at",
        params![key.reason, key.detail, key.item_type, ts],
    )?;
    conn.execute(
        "UPDATE item_reasons SET missed_runs = missed_runs + 1
         WHERE reason = ?1 AND detail = ?2
           AND (last_seen_at IS NULL OR last_seen_at < ?4)
           AND item_id IN (SELECT id FROM inbox_entry WHERE type = ?3)",
        params![key.reason, key.detail, key.item_type, ts],
    )?;
    Ok(())
}

/// Record the reasons a discovery found for an item. A reason that is new, or
/// that lapsed (missed by `LAPSE_MISSES` complete runs of its own search in a
/// row) and is back, brings an archived item back to New and makes it unviewed
/// again, unless it was archived and forgotten. A `watch` reason never does:
/// watching a repo must not bring back the PRs already triaged there. A search that failed or was cut
/// short proves nothing, so it never counts as a miss. Reasons that stop
/// matching are kept so the item can show as stale.
pub(crate) fn record_reasons(
    conn: &Connection,
    item_id: &str,
    reasons: &[inbox::Reason],
    ts: &str,
) -> AppResult<()> {
    let mut gained = false;
    for r in reasons {
        let missed: Option<i64> = conn
            .query_row(
                "SELECT missed_runs FROM item_reasons WHERE item_id = ?1 AND reason = ?2 AND detail = ?3",
                params![item_id, r.reason, r.detail],
                |row| row.get(0),
            )
            .optional()?;
        gained |= r.reason != "watch" && missed.is_none_or(|m| m >= LAPSE_MISSES);
        conn.execute(
            "INSERT INTO item_reasons (item_id, reason, detail, last_seen_at) VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT(item_id, reason, detail) DO UPDATE SET last_seen_at = excluded.last_seen_at, missed_runs = 0",
            params![item_id, r.reason, r.detail, ts],
        )?;
    }
    if gained {
        conn.execute(
            "UPDATE inbox_entry SET viewed_at = NULL WHERE id = ?1 AND forgotten_at IS NULL",
            params![item_id],
        )?;
        conn.execute(
            "UPDATE inbox_entry SET state = 'new', archive_cause = NULL, state_at = ?1
             WHERE id = ?2 AND state = 'archived' AND forgotten_at IS NULL",
            params![ts, item_id],
        )?;
    }
    Ok(())
}

/// Move an item between triage states; triaging it also counts as viewing it
/// and ends any "forgotten". A no-op for items the inbox never saw (board-only cards).
pub(crate) fn set_inbox_state(
    conn: &Connection,
    id: &str,
    state: &str,
    cause: Option<&str>,
) -> AppResult<()> {
    conn.execute(
        "UPDATE inbox_entry SET state = ?1, archive_cause = ?2, state_at = ?3, viewed_at = COALESCE(viewed_at, ?3),
             forgotten_at = NULL
         WHERE id = ?4",
        params![state, cause, now(), id],
    )?;
    Ok(())
}

/// Archive a New item the inbox saw close on GitHub. Returns whether it changed.
pub(crate) fn archive_closed_item(conn: &Connection, id: &str, ts: &str) -> AppResult<bool> {
    Ok(conn.execute(
        "UPDATE inbox_entry SET state = 'archived', archive_cause = 'closed', state_at = ?1
         WHERE id = ?2 AND state = 'new'",
        params![ts, id],
    )? > 0)
}

/// Ids in the New queue: the entities an inbox sync probes.
pub(crate) fn active_inbox_ids(conn: &Connection) -> AppResult<Vec<String>> {
    let mut stmt = conn.prepare(&format!(
        "SELECT id FROM inbox_entry WHERE state = 'new' AND {NOT_MY_PR} AND {LISTABLE}"
    ))?;
    let ids = stmt
        .query_map([], |r| r.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    Ok(ids)
}

/// Attach each item's reasons (one extra grouped query, like the TS layer).
fn attach_reasons(conn: &Connection, items: Vec<ItemRow>) -> AppResult<Vec<ItemWithReasons>> {
    if items.is_empty() {
        return Ok(Vec::new());
    }
    let ids: Vec<String> = items.iter().map(|i| i.id.clone()).collect();
    let placeholders = vec!["?"; ids.len()].join(",");
    let sql = format!(
        "SELECT item_id, reason, detail FROM item_reasons WHERE item_id IN ({placeholders})"
    );
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(params_from_iter(ids.iter()), |r| {
        Ok((
            r.get::<_, String>(0)?,
            ItemReason {
                reason: r.get(1)?,
                detail: r.get(2)?,
            },
        ))
    })?;
    let mut by_id: HashMap<String, Vec<ItemReason>> = HashMap::new();
    for row in rows {
        let (item_id, reason) = row?;
        by_id.entry(item_id).or_default().push(reason);
    }
    Ok(items
        .into_iter()
        .map(|item| {
            let reasons = by_id.remove(&item.id).unwrap_or_default();
            ItemWithReasons { item, reasons }
        })
        .collect())
}

/// `where_order` filters and orders the `ITEM_VIEW` columns.
fn query_items(
    conn: &Connection,
    where_order: &str,
    params: &[&dyn rusqlite::ToSql],
) -> AppResult<Vec<ItemWithReasons>> {
    let items: Vec<ItemRow> = {
        let mut stmt = conn.prepare(&format!("SELECT * FROM {ITEM_VIEW} {where_order}"))?;
        let rows = stmt
            .query_map(params, ItemRow::from_row)?
            .collect::<rusqlite::Result<_>>()?;
        rows
    };
    attach_reasons(conn, items)
}

// ---------------------------------------------------------------------------
// viewer cache
// ---------------------------------------------------------------------------

pub(crate) fn cached_viewer(conn: &Connection) -> Option<ViewerInfo> {
    let cached_at = get_meta(conn, "viewer_cached_at")?;
    let login = get_meta(conn, "viewer_login")?;
    let teams_json = get_meta(conn, "viewer_team_slugs_json")?;
    let cached_ms = crate::clock::millis(crate::clock::parse_rfc3339(&cached_at)?);
    let now_ms = crate::clock::millis(crate::clock::now());
    if now_ms - cached_ms < inbox::VIEWER_TTL_MS {
        let team_slugs: Vec<String> = serde_json::from_str(&teams_json).ok()?;
        Some(ViewerInfo { login, team_slugs })
    } else {
        None
    }
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

/// Cached viewer (24h TTL), fetching and persisting it on a cache miss. Shared
/// by every sync; the board only needs the login (not the team slugs).
pub(crate) fn cached_or_fetch_viewer(db: &Db) -> AppResult<ViewerInfo> {
    let cached = {
        let conn = db.0.lock().unwrap();
        cached_viewer(&conn)
    };
    match cached {
        Some(v) => Ok(v),
        None => {
            let v = inbox::fetch_viewer()?;
            let conn = db.0.lock().unwrap();
            set_meta(&conn, "viewer_login", &v.login)?;
            set_meta(
                &conn,
                "viewer_team_slugs_json",
                &serde_json::to_string(&v.team_slugs)?,
            )?;
            set_meta(&conn, "viewer_cached_at", &now())?;
            Ok(v)
        }
    }
}

pub fn list_inbox_impl(conn: &Connection) -> AppResult<Vec<ItemWithReasons>> {
    query_items(
        conn,
        &format!(
            "WHERE inbox_state = 'new'
               AND {NOT_MY_PR}
               AND {LISTABLE}
             ORDER BY updated_at DESC"
        ),
        &[],
    )
}

#[tauri::command]
pub fn list_inbox(db: State<Db>) -> AppResult<Vec<ItemWithReasons>> {
    let conn = db.0.lock().unwrap();
    let mut items = list_inbox_impl(&conn)?;
    let excluded = crate::sync::exclude::ExcludedRepos::load(&conn);
    if !excluded.is_empty() {
        items.retain(|i| !excluded.matches(&i.item.repo));
    }
    Ok(items)
}

/// Everything triaged: archived items and items put on the Board. `cause`
/// narrows to `dismissed` / `closed` / `discarded` / `tracked` / `forgotten`.
pub fn list_inbox_archive_impl(
    conn: &Connection,
    search: Option<&str>,
    cause: Option<&str>,
    limit: i64,
) -> AppResult<Vec<ItemWithReasons>> {
    let mut clauses = vec!["inbox_state IN ('archived', 'tracked')".to_string()];
    let mut args: Vec<String> = Vec::new();
    match cause {
        Some("tracked") => clauses.push("inbox_state = 'tracked'".into()),
        Some("forgotten") => clauses.push("forgotten_at IS NOT NULL".into()),
        Some(c) => {
            args.push(c.to_string());
            clauses.push(format!("archive_cause = ?{}", args.len()));
        }
        None => {}
    }
    if let Some(q) = search.map(str::trim).filter(|s| !s.is_empty()) {
        args.push(format!("%{}%", q.to_lowercase()));
        let n = args.len();
        clauses.push(format!(
            "(LOWER(title) LIKE ?{n} OR LOWER(repo) LIKE ?{n} OR LOWER(COALESCE(author_login, '')) LIKE ?{n})"
        ));
    }
    let sql = format!(
        "WHERE {} ORDER BY state_at DESC LIMIT {}",
        clauses.join(" AND "),
        limit.max(1)
    );
    let params: Vec<&dyn rusqlite::ToSql> =
        args.iter().map(|a| a as &dyn rusqlite::ToSql).collect();
    query_items(conn, &sql, &params)
}

#[tauri::command]
pub fn list_inbox_archive(
    search: Option<String>,
    cause: Option<String>,
    limit: Option<i64>,
    db: State<Db>,
) -> AppResult<Vec<ItemWithReasons>> {
    let conn = db.0.lock().unwrap();
    list_inbox_archive_impl(
        &conn,
        search.as_deref(),
        cause.as_deref(),
        limit.unwrap_or(100),
    )
}

/// The inbox entry id for `owner/name#number`, if the inbox has seen it.
pub fn find_item_id(
    conn: &Connection,
    owner: &str,
    name: &str,
    number: i64,
) -> AppResult<Option<String>> {
    let repo = format!("{owner}/{name}");
    conn.query_row(
        &format!("SELECT id FROM {ITEM_VIEW} WHERE repo = ?1 COLLATE NOCASE AND number = ?2"),
        params![repo, number],
        |r| r.get(0),
    )
    .optional()
    .map_err(Into::into)
}

pub fn archive_item_impl(conn: &Connection, id: &str) -> AppResult<()> {
    set_inbox_state(conn, id, "archived", Some("dismissed"))
}

/// Archive an item for good: unlike a plain archive, no new reason brings it back.
pub fn forget_item_impl(conn: &Connection, id: &str) -> AppResult<()> {
    set_inbox_state(conn, id, "archived", Some("dismissed"))?;
    conn.execute(
        "UPDATE inbox_entry SET forgotten_at = state_at WHERE id = ?1 AND state = 'archived'",
        params![id],
    )?;
    Ok(())
}

pub fn restore_item_impl(conn: &Connection, id: &str) -> AppResult<()> {
    set_inbox_state(conn, id, "new", None)
}

/// Mark a New item read: it stops counting in the badges and stays on the New tab.
pub fn mark_item_viewed_impl(conn: &Connection, id: &str) -> AppResult<()> {
    conn.execute(
        "UPDATE inbox_entry SET viewed_at = COALESCE(viewed_at, ?1) WHERE id = ?2",
        params![now(), id],
    )?;
    Ok(())
}

/// Count a New item in the badge again.
pub fn mark_item_unread_impl(conn: &Connection, id: &str) -> AppResult<()> {
    conn.execute(
        "UPDATE inbox_entry SET viewed_at = NULL WHERE id = ?1",
        params![id],
    )?;
    Ok(())
}

#[tauri::command]
pub fn mark_item_viewed(id: String, db: State<Db>) -> AppResult<()> {
    mark_item_viewed_impl(&db.0.lock().unwrap(), &id)
}

#[tauri::command]
pub fn mark_item_unread(id: String, db: State<Db>) -> AppResult<()> {
    mark_item_unread_impl(&db.0.lock().unwrap(), &id)
}

#[tauri::command]
pub fn archive_item(id: String, db: State<Db>) -> AppResult<()> {
    archive_item_impl(&db.0.lock().unwrap(), &id)
}

#[tauri::command]
pub fn forget_item(id: String, db: State<Db>) -> AppResult<()> {
    forget_item_impl(&db.0.lock().unwrap(), &id)
}

#[tauri::command]
pub fn restore_item(id: String, db: State<Db>) -> AppResult<()> {
    restore_item_impl(&db.0.lock().unwrap(), &id)
}

/// Open an inbox PR as a review: creates/reuses a review for the PR
/// (clone-less if the repo isn't added), then tracks the PR on the Board.
///
/// `async` so the `gh pr view` lookup runs off the UI thread.
#[tauri::command]
pub async fn open_pr_review(
    item_id: String,
    owner: String,
    name: String,
    number: i64,
    base_paths: Vec<String>,
    db: State<'_, Db>,
) -> AppResult<Review> {
    let review = crate::commands::review::create_review_for_pr_impl(
        &db,
        &owner,
        &name,
        number,
        &base_paths,
    )?;
    // Starting a review means working on it. Opening must not fail on this.
    // The review open just put this PR in the mirror, so track it by id instead of resolving again.
    let node_id: Option<String> =
        db.0.lock()
            .unwrap()
            .query_row(
                "SELECT gh_pr_id FROM target WHERE id = ?1",
                [review.target_id],
                |r| r.get(0),
            )
            .ok()
            .flatten();
    let tracked = match node_id {
        Some(id) => crate::commands::board::board_track_pr_cached(&db, &id),
        None => crate::commands::board::board_track_impl(&db, &format!("{owner}/{name}#{number}"))
            .map(|_| ()),
    };
    if let Err(e) = tracked {
        crate::logging::warn(&format!(
            "[inbox.open_pr_review] tracking {item_id} failed: {e}"
        ));
    }
    Ok(review)
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InboxMeta {
    pub last_refresh_at: Option<String>,
    pub viewer_login: Option<String>,
}

pub fn inbox_meta_impl(conn: &Connection) -> AppResult<InboxMeta> {
    Ok(InboxMeta {
        last_refresh_at: get_meta(conn, "last_refresh_at"),
        viewer_login: get_meta(conn, "viewer_login"),
    })
}

#[tauri::command]
pub fn inbox_meta(db: State<Db>) -> AppResult<InboxMeta> {
    let conn = db.0.lock().unwrap();
    inbox_meta_impl(&conn)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::open_memory;

    fn entry(conn: &Connection, id: &str, typ: &str) {
        conn.execute(
            "INSERT INTO inbox_entry (id, type, first_seen_at, state_at) VALUES (?1, ?2, 't0', 't0')",
            params![id, typ],
        )
        .unwrap();
    }

    fn reason(name: &str) -> inbox::Reason {
        inbox::Reason {
            reason: name.into(),
            detail: String::new(),
        }
    }

    fn key(reason: &str, item_type: &str) -> inbox::SearchKey {
        inbox::SearchKey {
            reason: reason.into(),
            detail: String::new(),
            item_type: item_type.into(),
        }
    }

    const SEARCH_REASONS: [&str; 6] = [
        "assigned",
        "direct_review",
        "mention",
        "author",
        "team_review",
        "watch",
    ];

    fn ts(n: usize) -> String {
        format!("t{n:03}")
    }

    /// An incomplete discovery that found `reasons` for `id`.
    fn seen(conn: &Connection, id: &str, reasons: &[inbox::Reason], ts: &str) -> AppResult<()> {
        record_reasons(conn, id, reasons, ts)
    }

    /// A discovery in which every search fetched all its matches and found
    /// exactly `found`.
    fn discover(conn: &Connection, found: &[(&str, &[inbox::Reason])], ts: &str) {
        for (id, reasons) in found {
            record_reasons(conn, id, reasons, ts).unwrap();
        }
        for r in SEARCH_REASONS {
            for t in ["pr", "issue"] {
                mark_search_complete(conn, &key(r, t), ts).unwrap();
            }
        }
    }

    fn state_of(conn: &Connection, id: &str) -> String {
        conn.query_row(
            "SELECT state FROM inbox_entry WHERE id = ?1",
            params![id],
            |r| r.get(0),
        )
        .unwrap()
    }

    fn new_ids(conn: &Connection) -> Vec<String> {
        list_inbox_impl(conn)
            .unwrap()
            .into_iter()
            .map(|i| i.item.id)
            .collect()
    }

    #[test]
    fn my_own_prs_are_never_queued_but_my_issues_are() {
        let conn = open_memory();
        entry(&conn, "PR_mine", "pr");
        entry(&conn, "I_mine", "issue");
        entry(&conn, "PR_review", "pr");
        seen(&conn, "PR_mine", &[reason("author")], "t1").unwrap();
        seen(&conn, "I_mine", &[reason("author")], "t1").unwrap();
        seen(&conn, "PR_review", &[reason("direct_review")], "t1").unwrap();
        let mut ids = new_ids(&conn);
        ids.sort();
        assert_eq!(ids, ["I_mine", "PR_review"]);
        assert_eq!(
            active_inbox_ids(&conn).unwrap().len(),
            2,
            "my PRs are not probed either"
        );
    }

    #[test]
    fn archived_item_returns_only_on_a_new_or_lapsed_reason() {
        let conn = open_memory();
        let mention = [reason("mention")];
        let review = [reason("direct_review")];
        let both = [reason("mention"), reason("direct_review")];
        entry(&conn, "PR_1", "pr");
        discover(&conn, &[("PR_1", &mention)], &ts(1));
        archive_item_impl(&conn, "PR_1").unwrap();
        assert_eq!(state_of(&conn, "PR_1"), "archived");

        discover(&conn, &[("PR_1", &mention)], &ts(2));
        assert_eq!(state_of(&conn, "PR_1"), "archived", "same reason again");

        discover(&conn, &[("PR_1", &both)], &ts(3));
        assert_eq!(state_of(&conn, "PR_1"), "new", "a reason it didn't have");

        archive_item_impl(&conn, "PR_1").unwrap();
        for n in 4..4 + LAPSE_MISSES as usize - 1 {
            discover(&conn, &[("PR_1", &review)], &ts(n));
        }
        discover(&conn, &[("PR_1", &both)], &ts(20));
        assert_eq!(
            state_of(&conn, "PR_1"),
            "archived",
            "mention missed fewer than LAPSE_MISSES times in a row"
        );

        for n in 21..21 + LAPSE_MISSES as usize {
            discover(&conn, &[("PR_1", &review)], &ts(n));
        }
        discover(&conn, &[("PR_1", &both)], &ts(40));
        assert_eq!(
            state_of(&conn, "PR_1"),
            "new",
            "mention lapsed after LAPSE_MISSES misses and came back"
        );
    }

    #[test]
    fn a_miss_streak_restarts_when_the_reason_is_seen() {
        let conn = open_memory();
        let mention = [reason("mention")];
        entry(&conn, "PR_1", "pr");
        discover(&conn, &[("PR_1", &mention)], &ts(1));
        archive_item_impl(&conn, "PR_1").unwrap();
        let mut n = 2;
        for _ in 0..3 {
            for _ in 0..LAPSE_MISSES - 1 {
                discover(&conn, &[], &ts(n));
                n += 1;
            }
            discover(&conn, &[("PR_1", &mention)], &ts(n));
            n += 1;
        }
        assert_eq!(state_of(&conn, "PR_1"), "archived");
    }

    fn viewed_at(conn: &Connection, id: &str) -> Option<String> {
        conn.query_row(
            "SELECT viewed_at FROM inbox_entry WHERE id = ?1",
            params![id],
            |r| r.get(0),
        )
        .unwrap()
    }

    #[test]
    fn viewed_item_stays_new_until_a_new_reason_unviews_it() {
        let conn = open_memory();
        entry(&conn, "PR_1", "pr");
        discover(&conn, &[("PR_1", &[reason("mention")])], &ts(1));
        assert!(viewed_at(&conn, "PR_1").is_none());
        mark_item_viewed_impl(&conn, "PR_1").unwrap();
        let first = viewed_at(&conn, "PR_1");
        assert!(first.is_some());
        mark_item_viewed_impl(&conn, "PR_1").unwrap();
        assert_eq!(
            viewed_at(&conn, "PR_1"),
            first,
            "marking again keeps the first time"
        );
        assert_eq!(new_ids(&conn), ["PR_1"], "viewed items stay on the New tab");

        discover(&conn, &[("PR_1", &[reason("mention")])], &ts(2));
        assert!(
            viewed_at(&conn, "PR_1").is_some(),
            "same reason again keeps it viewed"
        );
        discover(
            &conn,
            &[("PR_1", &[reason("mention"), reason("direct_review")])],
            &ts(3),
        );
        assert!(
            viewed_at(&conn, "PR_1").is_none(),
            "a new reason makes it unviewed"
        );
    }

    #[test]
    fn marking_unread_counts_the_item_again() {
        let conn = open_memory();
        entry(&conn, "PR_1", "pr");
        mark_item_viewed_impl(&conn, "PR_1").unwrap();
        assert!(viewed_at(&conn, "PR_1").is_some());
        mark_item_unread_impl(&conn, "PR_1").unwrap();
        assert!(viewed_at(&conn, "PR_1").is_none());
    }

    #[test]
    fn triaging_an_item_marks_it_viewed() {
        let conn = open_memory();
        entry(&conn, "PR_1", "pr");
        entry(&conn, "PR_2", "pr");
        archive_item_impl(&conn, "PR_1").unwrap();
        set_inbox_state(&conn, "PR_2", "tracked", None).unwrap();
        assert!(viewed_at(&conn, "PR_1").is_some());
        assert!(viewed_at(&conn, "PR_2").is_some());
        restore_item_impl(&conn, "PR_1").unwrap();
        assert!(
            viewed_at(&conn, "PR_1").is_some(),
            "a restored item doesn't count as unviewed"
        );
    }

    #[test]
    fn forgotten_item_stays_archived_on_a_new_reason_until_restored() {
        let conn = open_memory();
        entry(&conn, "PR_1", "pr");
        discover(&conn, &[("PR_1", &[reason("mention")])], &ts(1));
        forget_item_impl(&conn, "PR_1").unwrap();
        assert_eq!(state_of(&conn, "PR_1"), "archived");

        discover(
            &conn,
            &[("PR_1", &[reason("mention"), reason("direct_review")])],
            &ts(2),
        );
        assert_eq!(
            state_of(&conn, "PR_1"),
            "archived",
            "a new reason doesn't bring a forgotten item back"
        );
        assert!(viewed_at(&conn, "PR_1").is_some());
        assert_eq!(
            list_inbox_archive_impl(&conn, None, Some("forgotten"), 100)
                .unwrap()
                .len(),
            1
        );

        restore_item_impl(&conn, "PR_1").unwrap();
        assert_eq!(state_of(&conn, "PR_1"), "new");
        assert!(list_inbox_archive_impl(&conn, None, Some("forgotten"), 100)
            .unwrap()
            .is_empty());

        archive_item_impl(&conn, "PR_1").unwrap();
        discover(&conn, &[("PR_1", &[reason("team_review")])], &ts(3));
        assert_eq!(
            state_of(&conn, "PR_1"),
            "new",
            "a plain archive afterwards resurfaces again"
        );
    }

    #[test]
    fn tracked_items_are_not_resurfaced() {
        let conn = open_memory();
        entry(&conn, "PR_1", "pr");
        set_inbox_state(&conn, "PR_1", "tracked", None).unwrap();
        seen(&conn, "PR_1", &[reason("direct_review")], "t1").unwrap();
        assert_eq!(state_of(&conn, "PR_1"), "tracked");
        assert!(new_ids(&conn).is_empty());
    }

    #[test]
    fn closed_items_archive_with_a_cause_and_only_from_new() {
        let conn = open_memory();
        entry(&conn, "PR_1", "pr");
        entry(&conn, "PR_2", "pr");
        seen(&conn, "PR_1", &[reason("mention")], "t1").unwrap();
        seen(&conn, "PR_2", &[reason("mention")], "t1").unwrap();
        set_inbox_state(&conn, "PR_2", "tracked", None).unwrap();
        assert!(archive_closed_item(&conn, "PR_1", "t2").unwrap());
        assert!(!archive_closed_item(&conn, "PR_2", "t2").unwrap());
        let archived = list_inbox_archive_impl(&conn, None, Some("closed"), 100).unwrap();
        assert_eq!(archived.len(), 1);
        assert_eq!(archived[0].item.id, "PR_1");
        let tracked = list_inbox_archive_impl(&conn, None, Some("tracked"), 100).unwrap();
        assert_eq!(tracked.len(), 1);
        assert_eq!(tracked[0].item.id, "PR_2");
        assert_eq!(
            list_inbox_archive_impl(&conn, None, None, 100)
                .unwrap()
                .len(),
            2
        );
    }

    #[test]
    fn archive_has_no_hidden_cap() {
        let conn = open_memory();
        for i in 0..250 {
            let id = format!("I_{i}");
            entry(&conn, &id, "issue");
            archive_item_impl(&conn, &id).unwrap();
        }
        assert_eq!(
            list_inbox_archive_impl(&conn, None, None, 1000)
                .unwrap()
                .len(),
            250
        );
        assert_eq!(
            list_inbox_archive_impl(&conn, None, None, 100)
                .unwrap()
                .len(),
            100
        );
        assert!(list_inbox_archive_impl(&conn, Some("nomatch"), None, 100)
            .unwrap()
            .is_empty());
    }

    #[test]
    fn item_is_stale_once_every_reason_lapsed() {
        let conn = open_memory();
        let assigned = [reason("assigned")];
        entry(&conn, "I_1", "issue");
        entry(&conn, "I_2", "issue");
        seen(&conn, "I_1", &assigned, &ts(1)).unwrap();
        seen(&conn, "I_2", &assigned, &ts(1)).unwrap();
        let stale = |conn: &Connection| -> Vec<(String, bool)> {
            let mut v: Vec<_> = list_inbox_impl(conn)
                .unwrap()
                .into_iter()
                .map(|i| (i.item.id, i.item.stale))
                .collect();
            v.sort();
            v
        };
        assert_eq!(
            stale(&conn),
            [("I_1".into(), false), ("I_2".into(), false)],
            "no complete discovery yet"
        );

        for n in 2..2 + LAPSE_MISSES as usize - 1 {
            discover(&conn, &[("I_1", &assigned)], &ts(n));
        }
        assert_eq!(
            stale(&conn),
            [("I_1".into(), false), ("I_2".into(), false)],
            "I_2 missed fewer than LAPSE_MISSES times"
        );
        discover(&conn, &[("I_1", &assigned)], &ts(20));
        assert_eq!(stale(&conn), [("I_1".into(), false), ("I_2".into(), true)]);
    }

    #[test]
    fn only_a_completed_search_of_the_same_reason_and_type_counts_a_miss() {
        let conn = open_memory();
        entry(&conn, "I_1", "issue");
        seen(&conn, "I_1", &[reason("assigned")], &ts(1)).unwrap();
        archive_item_impl(&conn, "I_1").unwrap();

        for n in 2..2 + LAPSE_MISSES as usize {
            mark_search_complete(&conn, &key("assigned", "pr"), &ts(n)).unwrap();
            mark_search_complete(&conn, &key("mention", "issue"), &ts(n)).unwrap();
        }
        seen(&conn, "I_1", &[reason("assigned")], &ts(20)).unwrap();
        assert_eq!(
            state_of(&conn, "I_1"),
            "archived",
            "the issue assigned search never completed without I_1"
        );

        for n in 21..21 + LAPSE_MISSES as usize {
            mark_search_complete(&conn, &key("assigned", "issue"), &ts(n)).unwrap();
        }
        seen(&conn, "I_1", &[reason("assigned")], &ts(40)).unwrap();
        assert_eq!(state_of(&conn, "I_1"), "new");
    }

    #[test]
    fn an_incomplete_search_never_makes_an_item_stale() {
        let conn = open_memory();
        entry(&conn, "I_1", "issue");
        seen(
            &conn,
            "I_1",
            &[reason("assigned"), reason("author")],
            &ts(1),
        )
        .unwrap();
        for n in 2..2 + LAPSE_MISSES as usize {
            mark_search_complete(&conn, &key("assigned", "issue"), &ts(n)).unwrap();
        }
        assert!(
            !list_inbox_impl(&conn).unwrap()[0].item.stale,
            "the author search never completed, so author may still match"
        );
        for n in 2..2 + LAPSE_MISSES as usize {
            mark_search_complete(&conn, &key("author", "issue"), &ts(n)).unwrap();
        }
        assert!(list_inbox_impl(&conn).unwrap()[0].item.stale);
    }

    fn unrequested(conn: &Connection) -> Vec<(String, bool)> {
        let mut v: Vec<_> = list_inbox_impl(conn)
            .unwrap()
            .into_iter()
            .map(|i| (i.item.id, i.item.unrequested))
            .collect();
        v.sort();
        v
    }

    #[test]
    fn a_watch_only_item_is_unrequested_until_a_real_reason_appears() {
        let conn = open_memory();
        entry(&conn, "PR_1", "pr");
        discover(&conn, &[("PR_1", &[reason("watch")])], &ts(1));
        assert_eq!(unrequested(&conn), [("PR_1".into(), true)]);
        assert!(
            viewed_at(&conn, "PR_1").is_none(),
            "new watch items are unread"
        );

        discover(
            &conn,
            &[("PR_1", &[reason("watch"), reason("direct_review")])],
            &ts(2),
        );
        assert_eq!(unrequested(&conn), [("PR_1".into(), false)]);
    }

    #[test]
    fn a_watch_match_never_resurfaces_or_unviews_an_item() {
        let conn = open_memory();
        entry(&conn, "PR_1", "pr");
        entry(&conn, "PR_2", "pr");
        discover(&conn, &[("PR_1", &[reason("mention")])], &ts(1));
        archive_item_impl(&conn, "PR_1").unwrap();
        mark_item_viewed_impl(&conn, "PR_2").unwrap();

        discover(
            &conn,
            &[
                ("PR_1", &[reason("mention"), reason("watch")]),
                ("PR_2", &[reason("watch")]),
            ],
            &ts(2),
        );
        assert_eq!(state_of(&conn, "PR_1"), "archived");
        assert!(viewed_at(&conn, "PR_2").is_some());

        discover(
            &conn,
            &[(
                "PR_1",
                &[reason("mention"), reason("watch"), reason("direct_review")],
            )],
            &ts(3),
        );
        assert_eq!(
            state_of(&conn, "PR_1"),
            "new",
            "a real reason still resurfaces it"
        );
    }

    #[test]
    fn a_lapsed_watch_only_item_is_hidden_not_stale() {
        let conn = open_memory();
        let watch = [reason("watch")];
        let both = [reason("watch"), reason("mention")];
        entry(&conn, "PR_watch", "pr");
        entry(&conn, "PR_both", "pr");
        discover(&conn, &[("PR_watch", &watch), ("PR_both", &both)], &ts(1));
        for n in 2..2 + LAPSE_MISSES as usize {
            discover(&conn, &[], &ts(n));
        }
        let listed: Vec<(String, bool)> = list_inbox_impl(&conn)
            .unwrap()
            .into_iter()
            .map(|i| (i.item.id, i.item.stale))
            .collect();
        assert_eq!(listed, [("PR_both".into(), true)]);
        assert_eq!(active_inbox_ids(&conn).unwrap(), ["PR_both"]);
    }

    #[test]
    fn unwatching_a_repo_drops_its_watch_reasons() {
        let conn = open_memory();
        let repo = crate::mirror::store::ensure_repo(&conn, "acme", "widgets", "now").unwrap();
        conn.execute(
            "INSERT INTO gh_pr (node_id, repo_id, number, title, url, state, gh_updated_at, fetched_at)
             VALUES ('PR_1', ?1, 1, 't', 'u', 'open', 'now', 'now')",
            [repo],
        )
        .unwrap();
        entry(&conn, "PR_1", "pr");
        entry(&conn, "PR_2", "pr");
        discover(
            &conn,
            &[("PR_1", &[reason("watch")]), ("PR_2", &[reason("watch")])],
            &ts(1),
        );
        crate::commands::repo::set_repositories_watch_impl(&conn, &[repo], true).unwrap();
        crate::commands::repo::set_repositories_watch_impl(&conn, &[repo], false).unwrap();
        assert_eq!(new_ids(&conn), ["PR_2"]);
    }
}
