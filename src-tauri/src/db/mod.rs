pub mod models;

use std::path::Path;
use std::sync::Mutex;

use rusqlite::Connection;

use crate::error::AppResult;

/// Tauri-managed database handle. rusqlite is synchronous, so a Mutex around a
/// single connection is sufficient for a desktop single-user app.
pub struct Db(pub Mutex<Connection>);

/// Where the app's database lives, so child processes (`cr`) can share it.
pub struct DbPath(pub std::path::PathBuf);

/// Ordered list of migration SQL scripts. The current schema version is stored
/// in SQLite's `user_version` pragma; on open we apply any scripts beyond it.
const MIGRATIONS: &[&str] = &[
    include_str!("migrations/0001_init.sql"),
    include_str!("migrations/0002_file_view_state.sql"),
    include_str!("migrations/0003_comment_subject_type.sql"),
    include_str!("migrations/0004_comment_origin.sql"),
    include_str!("migrations/0005_repo_remote_index.sql"),
    include_str!("migrations/0006_inbox.sql"),
    include_str!("migrations/0007_comment_resolved.sql"),
    include_str!("migrations/0008_comment_anchored_base_sha.sql"),
    include_str!("migrations/0009_review_status_pending.sql"),
    include_str!("migrations/0010_review_sidebar_collapsed.sql"),
    include_str!("migrations/0011_chat.sql"),
    include_str!("migrations/0012_unified_repository.sql"),
    include_str!("migrations/0013_panel_widths.sql"),
    include_str!("migrations/0014_comment_github_thread_root_id.sql"),
    include_str!("migrations/0015_avatar_cache.sql"),
    include_str!("migrations/0016_focus.sql"),
    include_str!("migrations/0017_comment_tag.sql"),
    include_str!("migrations/0018_board.sql"),
    include_str!("migrations/0019_repo_friendly_name.sql"),
    include_str!("migrations/0020_board_ci_mergeable.sql"),
    include_str!("migrations/0021_board_merge_state.sql"),
    include_str!("migrations/0022_prompts_overview.sql"),
    include_str!("migrations/0023_board_auto_merge.sql"),
    include_str!("migrations/0024_worktree_gc_report.sql"),
    include_str!("migrations/0025_repo_sync.sql"),
    include_str!("migrations/0026_review_pin.sql"),
    include_str!("migrations/0027_gh_mirror.sql"),
    include_str!("migrations/0028_gh_pr_closing.sql"),
    include_str!("migrations/0029_worktree_state.sql"),
    include_str!("migrations/0030_live_session_summary.sql"),
    include_str!("migrations/0031_board_monitor_log.sql"),
    include_str!("migrations/0032_comment_ai_subtags.sql"),
    include_str!("migrations/0033_ai_run.sql"),
    include_str!("migrations/0034_inbox_triage.sql"),
    include_str!("migrations/0035_conversations.sql"),
    include_str!("migrations/0036_review_pr_details_collapsed.sql"),
    include_str!("migrations/0037_routines.sql"),
    include_str!("migrations/0038_inbox_viewed.sql"),
    include_str!("migrations/0039_inbox_forget.sql"),
    include_str!("migrations/0040_routine_run_detach.sql"),
    include_str!("migrations/0041_review_sidebar_open.sql"),
    include_str!("migrations/0042_review_since.sql"),
    include_str!("migrations/0043_ai_profiles.sql"),
    include_str!("migrations/0044_run_event_norm.sql"),
    include_str!("migrations/0045_chat_session_harness.sql"),
    include_str!("migrations/0046_board_meta_ai_session.sql"),
    include_str!("migrations/0047_remote_hosts.sql"),
    include_str!("migrations/0048_gh_pr_created_at.sql"),
    include_str!("migrations/0049_comment_ai_coverage_tag.sql"),
    include_str!("migrations/0050_routine_run_seen.sql"),
    include_str!("migrations/0051_comment_publish.sql"),
    include_str!("migrations/0052_inbox_search.sql"),
    include_str!("migrations/0053_review_publication.sql"),
    include_str!("migrations/0054_routine_fixup.sql"),
    include_str!("migrations/0055_routine_diff_context.sql"),
    include_str!("migrations/0056_inbox_reason_misses.sql"),
    include_str!("migrations/0057_shadow_eval.sql"),
    include_str!("migrations/0058_repository_tag.sql"),
    include_str!("migrations/0059_pr_artifacts.sql"),
    include_str!("migrations/0060_workspace_chat.sql"),
    include_str!("migrations/0061_repo_watch.sql"),
];

pub fn open(path: &Path) -> AppResult<Connection> {
    let conn = Connection::open(path)?;
    // execute_batch tolerates the result row that `journal_mode` returns.
    conn.execute_batch("PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;")?;
    migrate(&conn)?;
    Ok(conn)
}

pub(crate) fn migrate(conn: &Connection) -> AppResult<()> {
    let current: i64 = conn.pragma_query_value(None, "user_version", |row| row.get(0))?;
    let mut version = current as usize;
    while version < MIGRATIONS.len() {
        conn.execute_batch(MIGRATIONS[version])?;
        version += 1;
        // Per script, so a later failure can't leave applied scripts unrecorded.
        conn.pragma_update(None, "user_version", version as i64)?;
    }
    Ok(())
}

/// Open an in-memory, fully-migrated database for tests. Foreign keys are
/// enabled (so cascade-delete behaviour matches production); WAL is skipped as
/// it is meaningless for `:memory:`.
#[cfg(test)]
pub(crate) fn open_memory() -> Connection {
    let conn = Connection::open_in_memory().expect("open in-memory db");
    conn.execute_batch("PRAGMA foreign_keys = ON;")
        .expect("enable foreign keys");
    migrate(&conn).expect("run migrations");
    conn
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn migrate_sets_user_version_and_is_idempotent() {
        let conn = Connection::open_in_memory().unwrap();
        let before: i64 = conn
            .pragma_query_value(None, "user_version", |r| r.get(0))
            .unwrap();
        assert_eq!(before, 0);

        migrate(&conn).unwrap();
        let after: i64 = conn
            .pragma_query_value(None, "user_version", |r| r.get(0))
            .unwrap();
        assert_eq!(after, MIGRATIONS.len() as i64);

        // Re-running migrate must be a no-op (no "table already exists" error).
        migrate(&conn).unwrap();
    }

    #[test]
    fn schema_creates_expected_tables() {
        let conn = open_memory();
        let mut stmt = conn
            .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
            .unwrap();
        let tables: Vec<String> = stmt
            .query_map([], |r| r.get(0))
            .unwrap()
            .collect::<rusqlite::Result<_>>()
            .unwrap();
        for expected in [
            "comment",
            "repository",
            "review",
            "target",
            "board_card",
            "board_link",
            "board_meta",
        ] {
            assert!(tables.contains(&expected.to_string()), "missing {expected}");
        }
    }

    #[test]
    fn migration_0045_keeps_claude_sessions_and_accepts_ai_sessions() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("PRAGMA foreign_keys = ON;").unwrap();
        for sql in &MIGRATIONS[..44] {
            conn.execute_batch(sql).unwrap();
        }
        conn.pragma_update(None, "user_version", 44i64).unwrap();
        conn.execute_batch(
            "INSERT INTO board_card (id, type, tracked_at) VALUES ('c', 'issue', 'now');
             INSERT INTO board_meta (card_id, kind, value, cwd, created_at) VALUES ('c', 'claude_session', 's1', '/x', 'now');",
        )
        .unwrap();
        migrate(&conn).unwrap();
        let row: (String, String, Option<String>) = conn
            .query_row("SELECT kind, value, harness FROM board_meta", [], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?))
            })
            .unwrap();
        assert_eq!(row, ("claude_session".into(), "s1".into(), None));
        conn.execute(
            "INSERT INTO board_meta (card_id, kind, value, created_at, harness) VALUES ('c', 'ai_session', 'o1', 'now', 'opencode')",
            [],
        )
        .unwrap();
        assert!(conn
            .execute("INSERT INTO board_meta (card_id, kind, value, created_at) VALUES ('c', 'bogus', 'x', 'now')", [])
            .is_err());
    }

    #[test]
    fn migration_0007_upgrades_an_existing_0006_database() {
        // Apply every migration except the last (simulating a DB created at 0006),
        // insert a pre-0007 comment, then run the full migrate and confirm the new
        // column applies cleanly with the old row defaulting to NULL.
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("PRAGMA foreign_keys = ON;").unwrap();
        for script in &MIGRATIONS[..MIGRATIONS.len() - 1] {
            conn.execute_batch(script).unwrap();
        }
        conn.pragma_update(None, "user_version", (MIGRATIONS.len() - 1) as i64)
            .unwrap();
        conn.execute(
            "INSERT INTO repository (local_path, default_branch, added_at) VALUES ('/r', 'main', 'now')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO target (repo_id, kind, title, base_ref, head_ref, created_at)
             VALUES (1, 'local', 't', 'a', 'b', 'now')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO review (target_id, body, status, created_at, updated_at)
             VALUES (1, '', 'draft', 'now', 'now')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO comment (review_id, file_path, side, line, body, created_at, updated_at)
             VALUES (1, 'a.rs', 'RIGHT', 1, 'old', 'now', 'now')",
            [],
        )
        .unwrap();

        migrate(&conn).unwrap();

        let resolved: Option<String> = conn
            .query_row("SELECT resolved_at FROM comment WHERE id = 1", [], |r| {
                r.get(0)
            })
            .unwrap();
        assert!(resolved.is_none(), "old comment defaults to unresolved");
    }

    #[test]
    fn migration_0008_upgrades_an_existing_0007_database() {
        // Apply every migration except the last (simulating a DB created at 0007),
        // insert a pre-0008 comment, then run the full migrate and confirm the new
        // anchored_base_sha column applies cleanly with the old row defaulting to NULL.
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("PRAGMA foreign_keys = ON;").unwrap();
        for script in &MIGRATIONS[..MIGRATIONS.len() - 1] {
            conn.execute_batch(script).unwrap();
        }
        conn.pragma_update(None, "user_version", (MIGRATIONS.len() - 1) as i64)
            .unwrap();
        conn.execute(
            "INSERT INTO repository (local_path, default_branch, added_at) VALUES ('/r', 'main', 'now')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO target (repo_id, kind, title, base_ref, head_ref, created_at)
             VALUES (1, 'local', 't', 'a', 'b', 'now')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO review (target_id, body, status, created_at, updated_at)
             VALUES (1, '', 'draft', 'now', 'now')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO comment (review_id, file_path, side, line, body, created_at, updated_at)
             VALUES (1, 'a.rs', 'LEFT', 1, 'old', 'now', 'now')",
            [],
        )
        .unwrap();

        migrate(&conn).unwrap();

        let base_sha: Option<String> = conn
            .query_row(
                "SELECT anchored_base_sha FROM comment WHERE id = 1",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert!(base_sha.is_none(), "old comment defaults to NULL base pin");
    }

    #[test]
    fn migration_0026_backfills_review_pins_from_their_target() {
        // A DB at schema 25: two reviews share a target that holds the SHAs.
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("PRAGMA foreign_keys = ON;").unwrap();
        for script in &MIGRATIONS[..25] {
            conn.execute_batch(script).unwrap();
        }
        conn.pragma_update(None, "user_version", 25_i64).unwrap();
        conn.execute(
            "INSERT INTO repository (local_path, default_branch, added_at) VALUES ('/r', 'main', 'now')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO target (repo_id, kind, title, base_ref, head_ref, base_sha, head_sha, created_at)
             VALUES (1, 'local', 't', 'a', 'b', 'base1', 'head1', 'now'),
                    (1, 'local', 'u', 'a', 'c', NULL, NULL, 'now')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO review (target_id, body, status, created_at, updated_at)
             VALUES (1, '', 'draft', 'now', 'now'), (1, '', 'published', 'now', 'now'),
                    (2, '', 'draft', 'now', 'now')",
            [],
        )
        .unwrap();

        migrate(&conn).unwrap();

        let pins: Vec<(Option<String>, Option<String>)> = conn
            .prepare("SELECT base_sha, head_sha FROM review ORDER BY id")
            .unwrap()
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
            .unwrap()
            .collect::<rusqlite::Result<_>>()
            .unwrap();
        let both = (Some("base1".to_string()), Some("head1".to_string()));
        assert_eq!(pins, vec![both.clone(), both, (None, None)]);
    }

    #[test]
    fn migration_0053_reopens_published_reviews_and_marks_what_they_sent() {
        let conn = Connection::open_in_memory().unwrap();
        for script in &MIGRATIONS[..52] {
            conn.execute_batch(script).unwrap();
        }
        conn.pragma_update(None, "user_version", 52_i64).unwrap();
        conn.execute_batch(
            "INSERT INTO repository (local_path, default_branch, added_at) VALUES ('/r', 'main', 'now');
             INSERT INTO target (repo_id, kind, title, base_ref, head_ref, created_at)
                 VALUES (1, 'github_pr', 't', 'a', 'b', 'now');
             INSERT INTO review (id, target_id, body, event, status, published_at, github_review_id, head_sha, created_at, updated_at)
                 VALUES (1, 1, 'sum', 'approve', 'published', 'p1', 77, 'h1', 'now', 'now'),
                        (2, 1, 'wip', NULL, 'draft', NULL, NULL, NULL, 'now', 'now');
             INSERT INTO comment (id, review_id, file_path, side, line, body, parent_id, tag, publish, created_at, updated_at) VALUES
                 (1, 1, 'a.rs', 'RIGHT', 1, 'mine', NULL, NULL, NULL, 'now', 'now'),
                 (2, 1, 'a.rs', 'RIGHT', 1, 'reply', 1, NULL, NULL, 'now', 'now'),
                 (3, 1, 'a.rs', 'RIGHT', 2, 'ai', NULL, 'ai', NULL, 'now', 'now'),
                 (4, 1, 'a.rs', 'RIGHT', 3, 'ai on', NULL, 'ai', 1, 'now', 'now'),
                 (5, 1, 'a.rs', 'RIGHT', 4, 'local', NULL, 'local', NULL, 'now', 'now'),
                 (6, 1, 'a.rs', 'RIGHT', 5, 'off', NULL, NULL, 0, 'now', 'now'),
                 (7, 2, 'a.rs', 'RIGHT', 1, 'draft', NULL, NULL, NULL, 'now', 'now');",
        )
        .unwrap();

        migrate(&conn).unwrap();

        let review: (String, String, Option<String>, Option<i64>, Option<String>) = conn
            .query_row(
                "SELECT status, body, event, github_review_id, published_at FROM review WHERE id = 1",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
            )
            .unwrap();
        assert_eq!(
            review,
            ("draft".into(), String::new(), None, None, Some("p1".into()))
        );
        let publication: (i64, i64, String, String, String, String) = conn
            .query_row(
                "SELECT id, github_review_id, event, body, head_sha, published_at FROM review_publication WHERE review_id = 1",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?)),
            )
            .unwrap();
        assert_eq!(publication.1, 77);
        assert_eq!(
            (
                publication.2.as_str(),
                publication.3.as_str(),
                publication.4.as_str(),
                publication.5.as_str()
            ),
            ("approve", "sum", "h1", "p1")
        );
        let sent: Vec<i64> = conn
            .prepare("SELECT id FROM comment WHERE publication_id = ?1 ORDER BY id")
            .unwrap()
            .query_map([publication.0], |r| r.get(0))
            .unwrap()
            .collect::<rusqlite::Result<_>>()
            .unwrap();
        assert_eq!(sent, [1, 2, 4]);
        let draft: (String, String) = conn
            .query_row("SELECT status, body FROM review WHERE id = 2", [], |r| {
                Ok((r.get(0)?, r.get(1)?))
            })
            .unwrap();
        assert_eq!(draft, ("draft".into(), "wip".into()));
    }

    #[test]
    fn migration_0052_replaces_the_global_discovery_marker_with_inbox_search() {
        let conn = Connection::open_in_memory().unwrap();
        for script in &MIGRATIONS[..51] {
            conn.execute_batch(script).unwrap();
        }
        conn.pragma_update(None, "user_version", 51_i64).unwrap();
        conn.execute_batch(
            "INSERT INTO meta (key, value) VALUES ('last_complete_discovery_at', 't1'), ('last_discovery_at', 't1');",
        )
        .unwrap();

        migrate(&conn).unwrap();

        let keys: Vec<String> = conn
            .prepare("SELECT key FROM meta WHERE key LIKE '%discovery_at' ORDER BY key")
            .unwrap()
            .query_map([], |r| r.get(0))
            .unwrap()
            .collect::<rusqlite::Result<_>>()
            .unwrap();
        assert_eq!(keys, ["last_discovery_at"]);
        let rows: i64 = conn
            .query_row("SELECT COUNT(*) FROM inbox_search", [], |r| r.get(0))
            .unwrap();
        assert_eq!(rows, 0);
    }

    #[test]
    fn migration_0056_counts_one_miss_for_reasons_missed_by_the_last_complete_search() {
        let conn = Connection::open_in_memory().unwrap();
        for script in &MIGRATIONS[..55] {
            conn.execute_batch(script).unwrap();
        }
        conn.pragma_update(None, "user_version", 55_i64).unwrap();
        conn.execute_batch(
            "INSERT INTO inbox_entry (id, type, first_seen_at) VALUES
                ('I_seen', 'issue', 's'), ('I_missed', 'issue', 's'), ('PR_other', 'pr', 's');
             INSERT INTO item_reasons (item_id, reason, detail, last_seen_at) VALUES
                ('I_seen', 'assigned', '', 't2'),
                ('I_missed', 'assigned', '', 't1'),
                ('PR_other', 'assigned', '', 't1');
             INSERT INTO inbox_search (reason, detail, item_type, last_complete_at) VALUES
                ('assigned', '', 'issue', 't2');",
        )
        .unwrap();

        migrate(&conn).unwrap();

        let misses: Vec<(String, i64)> = conn
            .prepare("SELECT item_id, missed_runs FROM item_reasons ORDER BY item_id")
            .unwrap()
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
            .unwrap()
            .collect::<rusqlite::Result<_>>()
            .unwrap();
        assert_eq!(
            misses,
            [
                ("I_missed".to_string(), 1),
                ("I_seen".to_string(), 0),
                ("PR_other".to_string(), 0)
            ]
        );
    }

    #[test]
    fn migration_0034_maps_old_inbox_timestamps_to_triage_state() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("PRAGMA foreign_keys = ON;").unwrap();
        for script in &MIGRATIONS[..33] {
            conn.execute_batch(script).unwrap();
        }
        conn.pragma_update(None, "user_version", 33_i64).unwrap();
        conn.execute_batch(
            "INSERT INTO inbox_entry (id, type, first_seen_at, untracked_at, engaged_at, closed_at) VALUES
                ('open', 'issue', 's', NULL, NULL, NULL),
                ('done', 'pr', 's', NULL, 'e', NULL),
                ('arch', 'pr', 's', 'a', NULL, NULL),
                ('closed', 'pr', 's', NULL, NULL, 'c'),
                ('mine', 'pr', 's', NULL, NULL, NULL),
                ('mine_issue', 'issue', 's', NULL, NULL, NULL),
                ('onboard', 'pr', 's', NULL, 'e', NULL),
                ('discarded', 'pr', 's', NULL, NULL, NULL);
             INSERT INTO item_reasons (item_id, reason, detail) VALUES
                ('open', 'mention', ''), ('mine', 'author', ''), ('mine_issue', 'author', '');
             INSERT INTO board_card (id, type, tracked_at, discarded_at) VALUES
                ('onboard', 'pr', 't', NULL), ('discarded', 'pr', 't', 'd');",
        )
        .unwrap();

        migrate(&conn).unwrap();

        let q = |id: &str| -> (String, Option<String>) {
            conn.query_row(
                "SELECT state, archive_cause FROM inbox_entry WHERE id = ?1",
                [id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap()
        };
        assert_eq!(q("open"), ("new".into(), None));
        assert_eq!(q("done"), ("archived".into(), Some("dismissed".into())));
        assert_eq!(q("arch"), ("archived".into(), Some("dismissed".into())));
        assert_eq!(q("closed"), ("archived".into(), Some("closed".into())));
        assert_eq!(
            q("mine"),
            ("archived".into(), Some("dismissed".into())),
            "own PRs leave the queue"
        );
        assert_eq!(q("mine_issue"), ("new".into(), None), "own issues stay");
        assert_eq!(
            q("onboard"),
            ("tracked".into(), None),
            "on the board beats done"
        );
        assert_eq!(q("discarded"), ("new".into(), None));
    }

    #[test]
    fn migration_0038_marks_items_seen_before_the_old_marker_viewed() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("PRAGMA foreign_keys = ON;").unwrap();
        for script in &MIGRATIONS[..37] {
            conn.execute_batch(script).unwrap();
        }
        conn.pragma_update(None, "user_version", 37_i64).unwrap();
        conn.execute_batch(
            "INSERT INTO meta (key, value) VALUES ('inbox_new_seen_at', '2026-01-02T00:00:00+00:00');
             INSERT INTO inbox_entry (id, type, first_seen_at, state) VALUES
                ('old', 'pr', '2026-01-01T00:00:00+00:00', 'new'),
                ('fresh', 'pr', '2026-01-03T00:00:00+00:00', 'new');",
        )
        .unwrap();

        migrate(&conn).unwrap();

        let viewed = |id: &str| -> Option<String> {
            conn.query_row(
                "SELECT viewed_at FROM inbox_entry WHERE id = ?1",
                [id],
                |r| r.get(0),
            )
            .unwrap()
        };
        assert_eq!(viewed("old").as_deref(), Some("2026-01-02T00:00:00+00:00"));
        assert_eq!(
            viewed("fresh"),
            None,
            "arrived after the marker: still counts"
        );
        let marker: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM meta WHERE key = 'inbox_new_seen_at'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(marker, 0);
    }

    #[test]
    fn migration_0027_moves_facts_into_the_mirror_and_keeps_user_state() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("PRAGMA foreign_keys = ON;").unwrap();
        for script in &MIGRATIONS[..26] {
            conn.execute_batch(script).unwrap();
        }
        conn.pragma_update(None, "user_version", 26_i64).unwrap();
        conn.execute_batch(
            "INSERT INTO repository (local_path, remote_owner, remote_name, added_at)
                 VALUES ('/r', 'acme', 'widget', 'added');
             INSERT INTO target (repo_id, kind, github_pr_number, title, base_ref, head_ref, base_sha, head_sha, created_at)
                 VALUES (1, 'github_pr', 7, 'old title', 'main', 'feat', 'b', 'h', 'now');
             INSERT INTO review (target_id, body, status, base_sha, head_sha, created_at, updated_at)
                 VALUES (1, '', 'draft', 'b', 'h', 'now', 'now');
             INSERT INTO items (id, type, number, repo, title, url, author_login, author_avatar, state,
                                body, updated_at, files_changed, top_files_json, ci_state,
                                untracked_at, engaged_at, first_seen_at, last_refreshed)
                 VALUES ('PR_7', 'pr', 7, 'Acme/Widget', 'inbox title', 'u7', 'octo', 'https://a/o.png', 'open',
                         'snippet', '2024-01-01', 3, '[{\"path\":\"a.rs\",\"additions\":2,\"deletions\":1,\"changes\":3}]',
                         'failure', NULL, 'engaged', 'seen', 'r1'),
                        ('I_9', 'issue', 9, 'other/repo', 'foreign issue', 'u9', NULL, NULL, 'open',
                         NULL, '2024-01-01', NULL, NULL, NULL, 'archived', NULL, 'seen', 'r1');
             INSERT INTO item_reasons (item_id, reason, detail) VALUES ('PR_7', 'direct_review', '');
             INSERT INTO board_card (id, type, repo, number, url, title, author_login, state, head_ref,
                                     has_reviews, pending_threads, updated_at, tracked_at, ci_status,
                                     mergeable, auto_merge)
                 VALUES ('PR_7', 'pr', 'acme/widget', 7, 'u7', 'board title', 'octo', 'open', 'feat',
                         1, 2, '2024-02-01', 'tracked', 'SUCCESS', 'MERGEABLE', 'SQUASH');
             INSERT INTO board_meta (card_id, kind, value, created_at) VALUES ('PR_7', 'note', 'n', 'now');",
        )
        .unwrap();

        migrate(&conn).unwrap();

        let q = |sql: &str| -> String {
            conn.query_row(&format!("SELECT CAST(({sql}) AS TEXT)"), [], |r| {
                r.get::<_, Option<String>>(0)
            })
            .unwrap()
            .unwrap_or_default()
        };
        assert_eq!(
            q("SELECT title FROM gh_pr WHERE node_id = 'PR_7'"),
            "board title",
            "newer updated_at wins"
        );
        assert_eq!(
            q("SELECT body_snippet FROM gh_pr WHERE node_id = 'PR_7'"),
            "snippet"
        );
        assert_eq!(
            q("SELECT head_ref || ' ' || base_ref FROM gh_pr WHERE node_id = 'PR_7'"),
            "feat main"
        );
        assert_eq!(q("SELECT ci_state || ' ' || auto_merge_method FROM gh_pr_status WHERE pr_id = 'PR_7'"), "SUCCESS SQUASH");
        assert_eq!(
            q("SELECT pending_count FROM gh_pr_threads WHERE pr_id = 'PR_7'"),
            "2"
        );
        assert_eq!(
            q("SELECT filename FROM gh_pr_file WHERE pr_id = 'PR_7'"),
            "a.rs"
        );
        assert_eq!(
            q("SELECT avatar_url FROM gh_user WHERE login = 'octo'"),
            "https://a/o.png"
        );
        assert_eq!(
            q("SELECT engaged_at FROM inbox_entry WHERE id = 'PR_7'"),
            "engaged"
        );
        assert_eq!(
            q("SELECT untracked_at FROM inbox_entry WHERE id = 'I_9'"),
            "archived"
        );
        assert_eq!(
            q("SELECT reason FROM item_reasons WHERE item_id = 'PR_7'"),
            "direct_review"
        );
        assert_eq!(
            q("SELECT tracked_at FROM board_card WHERE id = 'PR_7'"),
            "tracked"
        );
        assert_eq!(
            q("SELECT value FROM board_meta WHERE card_id = 'PR_7'"),
            "n"
        );
        assert_eq!(q("SELECT gh_pr_id FROM target WHERE id = 1"), "PR_7");
        assert_eq!(
            q("SELECT head_sha FROM review WHERE id = 1"),
            "h",
            "pins untouched"
        );
        assert_eq!(
            q("SELECT registered_at FROM repository WHERE id = 1"),
            "added"
        );
        assert_eq!(
            q("SELECT COALESCE(registered_at, 'auto') FROM repository WHERE remote_owner = 'other'"),
            "auto",
            "a repo only the inbox knew is auto-added"
        );
        assert_eq!(
            q("SELECT title FROM gh_issue WHERE node_id = 'I_9'"),
            "foreign issue"
        );
        assert_eq!(
            q("SELECT COUNT(*) FROM sqlite_master WHERE name = 'items'"),
            "0"
        );
        let violations: i64 = conn
            .query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |r| {
                r.get(0)
            })
            .unwrap();
        assert_eq!(violations, 0);
        conn.execute("DELETE FROM review", []).unwrap();
        conn.execute("DELETE FROM board_card WHERE id = 'PR_7'", [])
            .unwrap();
        assert_eq!(
            q("SELECT COUNT(*) FROM board_meta"),
            "0",
            "board_meta still cascades from the rebuilt card"
        );
    }

    /// A database at 0042 with one routine per permission mode, plus a handler routine.
    fn db_at_0042() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("PRAGMA foreign_keys = ON;").unwrap();
        for script in &MIGRATIONS[..42] {
            conn.execute_batch(script).unwrap();
        }
        conn.pragma_update(None, "user_version", 42i64).unwrap();
        let modes = [
            ("bypass", "bypassPermissions", None),
            ("edits", "acceptEdits", None),
            ("plain-default", "default", None),
            ("plan", "plan", None),
            ("auto", "auto", None),
            ("dont-ask", "dontAsk", None),
            ("focus", "default", Some("focus")),
            ("review", "acceptEdits", Some("ai_review")),
        ];
        for (key, mode, handler) in modes {
            conn.execute(
                "INSERT INTO routine (key, name, context_type, prompt_template, system_prompt_mode, permission_mode,
                   allowed_tools, extra_args, handler, created_at, updated_at)
                 VALUES (?1, ?1, 'pr', 'p', 'replace', ?2, '[\"Read\",\"Bash(git:*)\"]', '[\"--effort\",\"low\"]', ?3, 'now', 'now')",
                rusqlite::params![key, mode, handler],
            )
            .unwrap();
        }
        conn
    }

    #[test]
    fn migration_0043_maps_permission_mode_to_access() {
        let conn = db_at_0042();
        migrate(&conn).unwrap();
        let access = |key: &str| -> String {
            conn.query_row("SELECT access FROM routine WHERE key = ?1", [key], |r| {
                r.get(0)
            })
            .unwrap()
        };
        assert_eq!(access("bypass"), "full");
        assert_eq!(access("edits"), "edit");
        assert_eq!(access("review"), "edit");
        for key in ["plain-default", "plan", "auto", "dont-ask", "focus"] {
            assert_eq!(access(key), "read_only", "{key}");
        }
    }

    #[test]
    fn migration_0043_backfills_kind_from_handler() {
        let conn = db_at_0042();
        migrate(&conn).unwrap();
        let kind = |key: &str| -> String {
            conn.query_row("SELECT kind FROM routine WHERE key = ?1", [key], |r| {
                r.get(0)
            })
            .unwrap()
        };
        assert_eq!(kind("focus"), "system");
        assert_eq!(kind("review"), "system");
        assert_eq!(kind("bypass"), "plain");
        assert_eq!(kind("plan"), "plain");
    }

    #[test]
    fn migration_0043_moves_claude_fields_into_harness_overrides() {
        let conn = db_at_0042();
        migrate(&conn).unwrap();
        let raw: String = conn
            .query_row(
                "SELECT harness_overrides FROM routine WHERE key = 'plan'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        let v: serde_json::Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(
            v,
            serde_json::json!({ "claude": {
                "permission_mode": "plan",
                "allowed_tools": ["Read", "Bash(git:*)"],
                "extra_args": ["--effort", "low"],
                "system_prompt_mode": "replace",
            }})
        );
        // The old columns are left as they were.
        let (mode, tools): (String, String) = conn
            .query_row(
                "SELECT permission_mode, allowed_tools FROM routine WHERE key = 'plan'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!(mode, "plan");
        assert_eq!(tools, "[\"Read\",\"Bash(git:*)\"]");
    }

    #[test]
    fn migration_0043_seeds_one_default_claude_profile_and_keeps_existing_rows_unpinned() {
        let conn = db_at_0042();
        conn.execute("INSERT INTO repository (local_path, default_branch, added_at) VALUES ('/r', 'main', 'now')", []).unwrap();
        conn.execute("INSERT INTO target (repo_id, kind, title, base_ref, head_ref, created_at) VALUES (1, 'local', 't', 'a', 'b', 'now')", []).unwrap();
        conn.execute("INSERT INTO review (target_id, body, status, created_at, updated_at) VALUES (1, '', 'draft', 'now', 'now')", []).unwrap();
        conn.execute("INSERT INTO chat (review_id, model, created_at, updated_at) VALUES (1, 'opus', 'now', 'now')", []).unwrap();
        conn.execute("INSERT INTO ai_run (started_at, feature, status) VALUES ('2026-01-01T00:00:00.000Z', 'chat', 'ok')", []).unwrap();

        migrate(&conn).unwrap();

        let (name, harness, default): (String, String, i64) = conn
            .query_row(
                "SELECT name, harness, is_default FROM ai_profile",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .unwrap();
        assert_eq!(
            (name.as_str(), harness.as_str(), default),
            ("Claude Code", "claude", 1)
        );
        let pinned: Option<i64> = conn
            .query_row("SELECT profile_id FROM chat", [], |r| r.get(0))
            .unwrap();
        assert_eq!(pinned, None);
        let run_harness: String = conn
            .query_row("SELECT harness FROM ai_run", [], |r| r.get(0))
            .unwrap();
        assert_eq!(run_harness, "claude");
        let routine_profile: Option<i64> = conn
            .query_row(
                "SELECT profile_id FROM routine WHERE key = 'plan'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(routine_profile, None);
    }

    #[test]
    fn migration_0043_allows_a_single_default_profile_and_unpins_on_delete() {
        let conn = open_memory();
        let second = conn.execute(
            "INSERT INTO ai_profile (name, is_default, created_at, updated_at) VALUES ('b', 1, 'n', 'n')",
            [],
        );
        assert!(second.is_err(), "a second default profile is rejected");
        conn.execute(
            "INSERT INTO ai_profile (name, created_at, updated_at) VALUES ('b', 'n', 'n')",
            [],
        )
        .unwrap();
        let id = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO routine (key, name, context_type, prompt_template, profile_id, created_at, updated_at)
             VALUES ('k', 'k', 'pr', 'p', ?1, 'n', 'n')",
            [id],
        )
        .unwrap();
        conn.execute("DELETE FROM ai_profile WHERE id = ?1", [id])
            .unwrap();
        let pinned: Option<i64> = conn
            .query_row("SELECT profile_id FROM routine WHERE key = 'k'", [], |r| {
                r.get(0)
            })
            .unwrap();
        assert_eq!(pinned, None);
    }

    #[test]
    fn migration_0009_rebuilds_review_preserving_rows() {
        // Apply migrations through 0008 (a DB created at schema version 8), seed
        // a review + comment + file_view_state, then apply the 0009 table rebuild
        // and confirm the rebuild preserved every row and broke no FK.
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("PRAGMA foreign_keys = ON;").unwrap();
        for script in &MIGRATIONS[..8] {
            conn.execute_batch(script).unwrap();
        }
        conn.pragma_update(None, "user_version", 8_i64).unwrap();

        conn.execute(
            "INSERT INTO repository (path, default_branch, added_at) VALUES ('/r', 'main', 'now')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO target (repo_id, kind, title, base_ref, head_ref, created_at)
             VALUES (1, 'local', 't', 'a', 'b', 'now')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO review (id, target_id, body, status, created_at, updated_at)
             VALUES (42, 1, 'b', 'published', 'now', 'now')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO comment (review_id, file_path, side, line, body, created_at, updated_at)
             VALUES (42, 'a.rs', 'RIGHT', 1, 'c', 'now', 'now')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO file_view_state (review_id, file_path, viewed, updated_at)
             VALUES (42, 'a.rs', 1, 'now')",
            [],
        )
        .unwrap();

        conn.execute_batch(MIGRATIONS[8]).unwrap();

        let (id, status): (i64, String) = conn
            .query_row("SELECT id, status FROM review", [], |r| {
                Ok((r.get(0)?, r.get(1)?))
            })
            .unwrap();
        assert_eq!(id, 42, "review row keeps its id through the rebuild");
        assert_eq!(status, "published", "review status survives the rebuild");

        let comments: i64 = conn
            .query_row("SELECT COUNT(*) FROM comment", [], |r| r.get(0))
            .unwrap();
        assert_eq!(comments, 1, "comment rows are NOT cascade-deleted");
        let views: i64 = conn
            .query_row("SELECT COUNT(*) FROM file_view_state", [], |r| r.get(0))
            .unwrap();
        assert_eq!(views, 1, "file_view_state rows are NOT cascade-deleted");

        let violations: i64 = conn
            .query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |r| {
                r.get(0)
            })
            .unwrap();
        assert_eq!(violations, 0, "no dangling foreign keys after the rebuild");
    }

    #[test]
    fn migration_0009_check_accepts_pending_rejects_bogus() {
        let conn = open_memory();
        conn.execute(
            "INSERT INTO repository (local_path, default_branch, added_at) VALUES ('/r', 'main', 'now')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO target (repo_id, kind, title, base_ref, head_ref, created_at)
             VALUES (1, 'local', 't', 'a', 'b', 'now')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO review (target_id, body, status, created_at, updated_at)
             VALUES (1, '', 'published_pending', 'now', 'now')",
            [],
        )
        .expect("published_pending passes the rebuilt CHECK");
        let bogus = conn.execute(
            "INSERT INTO review (target_id, body, status, created_at, updated_at)
             VALUES (1, '', 'bogus', 'now', 'now')",
            [],
        );
        assert!(bogus.is_err(), "an unknown status fails the CHECK");
    }

    #[test]
    fn migration_0009_cascade_still_works() {
        let conn = open_memory();
        conn.execute(
            "INSERT INTO repository (local_path, default_branch, added_at) VALUES ('/r', 'main', 'now')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO target (repo_id, kind, title, base_ref, head_ref, created_at)
             VALUES (1, 'local', 't', 'a', 'b', 'now')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO review (id, target_id, body, status, created_at, updated_at)
             VALUES (7, 1, '', 'draft', 'now', 'now')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO comment (review_id, file_path, side, line, body, created_at, updated_at)
             VALUES (7, 'a.rs', 'RIGHT', 1, 'c', 'now', 'now')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO file_view_state (review_id, file_path, viewed, updated_at)
             VALUES (7, 'a.rs', 1, 'now')",
            [],
        )
        .unwrap();

        conn.execute("DELETE FROM review WHERE id = 7", []).unwrap();

        let comments: i64 = conn
            .query_row("SELECT COUNT(*) FROM comment", [], |r| r.get(0))
            .unwrap();
        assert_eq!(comments, 0, "deleting a review cascades to its comments");
        let views: i64 = conn
            .query_row("SELECT COUNT(*) FROM file_view_state", [], |r| r.get(0))
            .unwrap();
        assert_eq!(views, 0, "deleting a review cascades to file_view_state");
    }

    #[test]
    fn foreign_keys_are_enforced() {
        let conn = open_memory();
        // Inserting a target for a non-existent repo must fail the FK constraint.
        let err = conn.execute(
            "INSERT INTO target (repo_id, kind, title, base_ref, head_ref, created_at)
             VALUES (999, 'local', 't', 'a', 'b', 'now')",
            [],
        );
        assert!(err.is_err(), "expected foreign key violation");
    }

    #[test]
    fn migration_0054_links_a_virtual_review_and_unlinks_on_source_delete() {
        let conn = open_memory();
        conn.execute(
            "INSERT INTO repository (local_path, default_branch, added_at) VALUES ('/r', 'main', 'now')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO target (repo_id, kind, title, base_ref, head_ref, created_at)
             VALUES (1, 'github_pr', 'pr', 'main', 'feat', 'now')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO target (repo_id, kind, title, base_ref, head_ref, created_at, source_target_id)
             VALUES (1, 'local', 'fix', 'origin/feat', 'feat', 'now', 1)",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO review (target_id, body, status, created_at, updated_at, routine_run_id)
             VALUES (2, '', 'draft', 'now', 'now', 42)",
            [],
        )
        .unwrap();

        conn.execute("DELETE FROM target WHERE id = 1", []).unwrap();

        let source: Option<i64> = conn
            .query_row(
                "SELECT source_target_id FROM target WHERE id = 2",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(source, None);
        let run: Option<i64> = conn
            .query_row(
                "SELECT routine_run_id FROM review WHERE target_id = 2",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(run, Some(42));
    }

    #[test]
    fn migration_0055_keeps_routines_and_runs_and_allows_diff() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("PRAGMA foreign_keys = ON;").unwrap();
        for script in &MIGRATIONS[..54] {
            conn.execute_batch(script).unwrap();
        }
        conn.pragma_update(None, "user_version", 54).unwrap();
        conn.execute(
            "INSERT INTO routine (key, name, context_type, prompt_template, created_at, updated_at)
             VALUES ('k', 'K', 'issue', 'p', 'now', 'now')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO routine_run (routine_id, context_type, context_key, context_json, status, queued_at)
             VALUES (1, 'issue', 'issue:o/n#1', '{}', 'ok', 'now')",
            [],
        )
        .unwrap();
        migrate(&conn).unwrap();
        let (ctx, runs): (String, i64) = conn
            .query_row(
                "SELECT context_type, (SELECT COUNT(*) FROM routine_run WHERE routine_id = 1) FROM routine WHERE key = 'k'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!((ctx.as_str(), runs), ("issue", 1));
        conn.execute(
            "UPDATE routine SET context_type = 'diff' WHERE key = 'k'",
            [],
        )
        .unwrap();
        assert!(conn
            .execute(
                "UPDATE routine SET context_type = 'bogus' WHERE key = 'k'",
                []
            )
            .is_err());
    }
}
