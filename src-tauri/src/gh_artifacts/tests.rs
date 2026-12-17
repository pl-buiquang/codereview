use std::path::{Path, PathBuf};
use std::sync::Mutex;

use super::*;
use crate::db::open_memory;
use crate::mirror;

fn ts(s: &str) -> Timestamp {
    crate::clock::parse_rfc3339(s).unwrap()
}

fn seed_pr(conn: &Connection, id: &str, number: i64, state: &str) {
    let repo_id = mirror::store::ensure_repo(conn, "acme", "widgets", "now").unwrap();
    conn.execute(
        "INSERT INTO gh_pr (node_id, repo_id, number, title, url, head_sha, gh_updated_at, fetched_at, state)
         VALUES (?1, ?2, ?3, 't', 'u', 'head1', '2026-12-01T00:00:00Z', 'now', ?4)",
        params![id, repo_id, number, state],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO board_card (id, type, tracked_at) VALUES (?1, 'pr', 'now')",
        params![id],
    )
    .unwrap();
}

fn art(number: i64, name: &str, kind: &str, body: &str) -> PrArtifact {
    PrArtifact {
        number,
        name: name.into(),
        kind: kind.into(),
        body: body.into(),
        commit_oid: Some("abc".into()),
        author: Some("octo".into()),
        updated_by: Some("octo".into()),
        created_at: Some("2026-12-02T00:00:00Z".into()),
        updated_at: Some("2026-12-02T00:00:00Z".into()),
    }
}

fn enable(conn: &Connection) {
    settings::set(conn, settings::GhArtifactsSettings { enabled: true }).unwrap();
}

#[test]
fn parses_the_list_response() {
    let json = r#"[{"id":1,"number":4,"type":"generic","name":"Assessment","body":"Hi",
        "commit_oid":"969d","creator":{"login":"moraesc","id":1},"updated_by_actor":{"login":"bot","id":2},
        "created_at":"2026-12-14T19:42:00Z","updated_at":"2026-12-14T19:43:00Z"},
        {"id":2,"number":1,"type":"embedded_html","name":"Copilot","body":null,"commit_oid":null,
        "creator":null,"updated_by_actor":null,"created_at":null,"updated_at":null}]"#;
    let arts = parse_page(json).unwrap();
    assert_eq!(arts.len(), 2);
    assert_eq!(arts[0].name, "Assessment");
    assert_eq!(arts[0].author.as_deref(), Some("moraesc"));
    assert_eq!(arts[0].updated_by.as_deref(), Some("bot"));
    assert_eq!(arts[1].body, "");
    assert_eq!(arts[1].commit_oid, None);
}

#[test]
fn put_payload_and_name_encoding() {
    assert_eq!(
        put_payload("generic", Some("abc"), "x"),
        json!({"type": "generic", "body": "x", "commit_oid": "abc"})
    );
    assert_eq!(
        put_payload("embedded_html", None, "x"),
        json!({"type": "embedded_html", "body": "x"})
    );
    assert_eq!(encode_segment("Visual Diff/v2"), "Visual%20Diff%2Fv2");
}

#[test]
fn store_replaces_the_set_and_read_returns_it() {
    let mut conn = open_memory();
    seed_pr(&conn, "PR_1", 1, "open");
    let now = ts("2026-12-17T10:00:00Z");
    store(
        &mut conn,
        "PR_1",
        &Fetched::Available(vec![
            art(1, "A", "generic", "a"),
            art(2, "B", "embedded_html", "<b>"),
        ]),
        now,
    )
    .unwrap();
    store(
        &mut conn,
        "PR_1",
        &Fetched::Available(vec![art(2, "B", "embedded_html", "<b2>")]),
        now,
    )
    .unwrap();
    let arts = read_pr(&conn, "acme", "widgets", 1).unwrap();
    assert_eq!(arts.len(), 1);
    assert_eq!(arts[0].body, "<b2>");
    let state = read_state(&conn, "PR_1").unwrap().unwrap();
    assert_eq!(state.gh_updated_at.as_deref(), Some("2026-12-01T00:00:00Z"));
    assert_eq!(state.unavailable_until, None);
    let count: i64 = conn
        .query_row(
            &format!(
                "SELECT artifact_count FROM {} WHERE id = 'PR_1'",
                crate::commands::board::CARD_VIEW
            ),
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(count, 1);
}

#[test]
fn store_ignores_unmirrored_prs() {
    let mut conn = open_memory();
    store(
        &mut conn,
        "PR_X",
        &Fetched::Available(vec![]),
        crate::clock::now(),
    )
    .unwrap();
    assert!(read_state(&conn, "PR_X").unwrap().is_none());
}

#[test]
fn a_404_backs_off_for_a_day() {
    let mut conn = open_memory();
    seed_pr(&conn, "PR_1", 1, "open");
    let now = ts("2026-12-17T10:00:00Z");
    store(&mut conn, "PR_1", &Fetched::Unavailable, now).unwrap();
    let state = read_state(&conn, "PR_1").unwrap();
    assert!(is_unavailable(state.as_ref(), now));
    assert!(!need_fetch(state.as_ref(), Some("other"), now));
    let later = ts("2026-12-18T10:00:01Z");
    assert!(!is_unavailable(state.as_ref(), later));
    assert!(need_fetch(
        state.as_ref(),
        Some("2026-12-01T00:00:00Z"),
        later
    ));
}

#[test]
fn need_fetch_follows_updated_at_and_age() {
    let now = ts("2026-12-17T10:00:00Z");
    assert!(need_fetch(None, Some("u1"), now));
    let fresh = FacetState {
        gh_updated_at: Some("u1".into()),
        fetched_at: Some("2026-12-17T09:50:00Z".into()),
        unavailable_until: None,
    };
    assert!(!need_fetch(Some(&fresh), Some("u1"), now));
    assert!(need_fetch(Some(&fresh), Some("u2"), now));
    let old = FacetState {
        fetched_at: Some("2026-12-17T09:40:00Z".into()),
        ..fresh
    };
    assert!(need_fetch(Some(&old), Some("u1"), now));
}

#[test]
fn facet_and_push_are_no_ops_when_off() {
    let conn = open_memory();
    seed_pr(&conn, "PR_1", 1, "open");
    let db = Db(Mutex::new(conn));
    assert!(sync_facet(&db, true, &HashSet::new()).unwrap().is_empty());
    assert!(push_flagged(&db, None, true).unwrap().is_empty());
    assert!(refresh_pr(&db, "acme", "widgets", 1, true)
        .unwrap()
        .is_empty());
}

fn add_file(conn: &Connection, card: &str, path: &str, label: Option<&str>) -> i64 {
    crate::commands::board::board_meta_add_impl(conn, card, "file", path, None, label, None)
        .unwrap()
        .id
}

#[test]
fn flagging_checks_the_file_type_and_freezes_the_name() {
    let conn = open_memory();
    seed_pr(&conn, "PR_1", 1, "open");
    let md = add_file(&conn, "PR_1", "/tmp/notes/plan.md", None);
    let txt = add_file(&conn, "PR_1", "/tmp/notes/plan.txt", None);
    assert!(set_sync(&conn, md, true).is_err(), "off in settings");
    enable(&conn);
    assert!(set_sync(&conn, txt, true).is_err());
    set_sync(&conn, md, true).unwrap();
    conn.execute(
        "UPDATE board_meta SET label = 'Renamed' WHERE id = ?1",
        params![md],
    )
    .unwrap();
    set_sync(&conn, md, true).unwrap();
    let name: Option<String> = conn
        .query_row(
            "SELECT gh_artifact_name FROM board_meta WHERE id = ?1",
            params![md],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(name.as_deref(), Some("plan"));
    set_sync(&conn, md, false).unwrap();
    let name: Option<String> = conn
        .query_row(
            "SELECT gh_artifact_name FROM board_meta WHERE id = ?1",
            params![md],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(name, None);
}

#[test]
fn issue_card_rows_cannot_be_flagged() {
    let conn = open_memory();
    enable(&conn);
    conn.execute(
        "INSERT INTO board_card (id, type, tracked_at) VALUES ('I_1', 'issue', 'now')",
        [],
    )
    .unwrap();
    let id = add_file(&conn, "I_1", "/tmp/plan.md", None);
    assert!(set_sync(&conn, id, true).is_err());
}

#[test]
fn push_jobs_cover_flagged_files_of_open_prs_only() {
    let conn = open_memory();
    enable(&conn);
    seed_pr(&conn, "PR_1", 1, "open");
    seed_pr(&conn, "PR_2", 2, "merged");
    let a = add_file(&conn, "PR_1", "/tmp/a.md", Some("Plan"));
    let _unflagged = add_file(&conn, "PR_1", "/tmp/b.md", None);
    let c = add_file(&conn, "PR_2", "/tmp/c.md", None);
    set_sync(&conn, a, true).unwrap();
    set_sync(&conn, c, true).unwrap();
    let jobs = push_jobs(&conn, None).unwrap();
    assert_eq!(jobs.len(), 1);
    assert_eq!(jobs[0].meta_id, a);
    assert_eq!(jobs[0].art_name, "Plan");
    assert_eq!(jobs[0].head.as_deref(), Some("head1"));
    assert!(push_jobs(&conn, Some(c)).unwrap().is_empty());
}

fn tmp_dir(tag: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!(
        "cr-art-{tag}-{}-{}",
        std::process::id(),
        crate::clock::millis(crate::clock::now())
    ));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

fn no_render(_: &Path) -> AppResult<PathBuf> {
    panic!("must not render")
}

#[test]
fn select_picks_the_type_and_warns_about_relative_images() {
    let dir = tmp_dir("sel");
    let md = dir.join("r.md");
    std::fs::write(&md, "# R\n![x](./x.png)").unwrap();
    let src = publish::select_with(&md, true, &no_render).unwrap();
    assert_eq!(src.kind, "generic");
    assert!(src.text.starts_with("# R"));
    assert!(src.warnings[0].contains("1 relative image"));
    let html = dir.join("r.html");
    std::fs::write(&html, "<p>hi</p>").unwrap();
    let src = publish::select_with(&html, true, &no_render).unwrap();
    assert_eq!(src.kind, "embedded_html");
    assert!(src.warnings.is_empty());
    assert!(publish::select_with(&dir.join("missing.md"), true, &no_render).is_err());
    assert_ne!(
        content_hash("generic", "a"),
        content_hash("embedded_html", "a")
    );
    assert_eq!(content_hash("generic", "a"), content_hash("generic", "a"));
}

#[test]
fn a_fresh_static_copy_is_published_instead_of_the_page() {
    let dir = tmp_dir("static");
    let page = dir.join("5.html");
    std::fs::write(&page, "<pre class=\"mermaid\">flowchart LR</pre>").unwrap();
    std::thread::sleep(std::time::Duration::from_millis(20));
    std::fs::write(dir.join("5.static.html"), "<svg></svg>").unwrap();
    let src = publish::select_with(&page, false, &no_render).unwrap();
    assert_eq!(src.path, dir.join("5.static.html"));
    assert_eq!(src.text, "<svg></svg>");
    assert!(src.warnings.is_empty());
}

#[test]
fn a_page_with_diagrams_is_drawn_only_when_asked() {
    let dir = tmp_dir("render");
    let page = dir.join("6.html");
    std::fs::write(&page, "<pre class=\"mermaid\">flowchart LR</pre>").unwrap();
    std::fs::write(dir.join("6.static.html"), "<old/>").unwrap();
    std::thread::sleep(std::time::Duration::from_millis(20));
    std::fs::write(&page, "<pre class=\"mermaid\">flowchart TD</pre>").unwrap();

    let src = publish::select_with(&page, false, &no_render).unwrap();
    assert_eq!(src.path, page);
    assert!(src.warnings[0].contains("use Push now"));

    let render = |p: &Path| -> AppResult<PathBuf> {
        let s = publish::static_path(p);
        std::fs::write(&s, "<svg>drawn</svg>").unwrap();
        Ok(s)
    };
    let src = publish::select_with(&page, true, &render).unwrap();
    assert_eq!(src.text, "<svg>drawn</svg>");

    std::thread::sleep(std::time::Duration::from_millis(20));
    std::fs::write(&page, "<pre class=\"mermaid\">flowchart RL</pre>").unwrap();
    let failing = |_: &Path| -> AppResult<PathBuf> { Err(AppError::Other("no node".into())) };
    let src = publish::select_with(&page, true, &failing).unwrap();
    assert_eq!(src.path, page);
    assert!(src.warnings[0].contains("no node"));
}

#[test]
fn body_reports_what_github_will_block() {
    let dir = tmp_dir("body");
    let page = dir.join("b.html");
    let html = r#"<script type="module">import m from "https://cdn.jsdelivr.net/npm/m.mjs";</script><img src="https://x.test/a.png">"#;
    std::fs::write(&page, html).unwrap();
    let src = publish::select_with(&page, false, &no_render).unwrap();
    let mut offline = |_: &str| None;
    let (body, warnings) = publish::body_with(&src, &mut offline);
    assert_eq!(body, html);
    assert_eq!(warnings.len(), 1);
    assert!(warnings[0].contains("https://cdn.jsdelivr.net/npm/m.mjs"));
    assert!(warnings[0].contains("https://x.test/a.png"));
}

#[test]
fn explainer_publish_refuses_stale_pages_and_closed_prs() {
    assert!(check_publishable(Some("h1"), Some("h1"), Some("open")).is_ok());
    assert!(check_publishable(None, Some("h1"), None).is_ok());
    assert!(check_publishable(Some("h0"), Some("h1"), Some("open")).is_err());
    assert!(check_publishable(Some("h1"), Some("h1"), Some("merged")).is_err());
}

#[test]
fn chat_section_includes_markdown_bodies_only() {
    let mut conn = open_memory();
    seed_pr(&conn, "PR_1", 1, "open");
    store(
        &mut conn,
        "PR_1",
        &Fetched::Available(vec![
            art(1, "Assessment", "generic", "focus on auth"),
            art(2, "Visual Diff", "embedded_html", "<script>secret</script>"),
        ]),
        crate::clock::now(),
    )
    .unwrap();
    assert_eq!(chat_section(&conn, "acme", "widgets", 1), "");
    enable(&conn);
    let s = chat_section(&conn, "acme", "widgets", 1);
    assert!(s.contains("focus on auth"));
    assert!(s.contains("Visual Diff (HTML"));
    assert!(!s.contains("secret"));
}
