use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Mutex;

use rusqlite::{params, Connection};

use super::*;
use crate::db::open_memory;
use crate::run_usage::RunUsage;

struct Fake {
    db: Mutex<Connection>,
    launched: Mutex<Vec<(String, String, i64)>>,
    events: Mutex<Vec<String>>,
    notified: Mutex<Vec<String>>,
}

impl EvalHost for Fake {
    fn db(&self) -> &Mutex<Connection> {
        &self.db
    }

    fn emit(&self, _id: i64, status: &str) {
        self.events.lock().unwrap().push(status.to_string());
    }

    fn launch(
        &self,
        routine: &Routine,
        primary: &RoutineRun,
        eval_id: i64,
        role: &str,
    ) -> AppResult<i64> {
        let id = insert_run(
            &self.db.lock().unwrap(),
            routine.id,
            primary,
            Some((eval_id, role)),
        );
        self.launched
            .lock()
            .unwrap()
            .push((routine.key.clone(), role.to_string(), id));
        Ok(id)
    }

    fn notify(&self, title: &str, _body: &str) {
        self.notified.lock().unwrap().push(title.to_string());
    }
}

fn insert_run(
    conn: &Connection,
    routine_id: i64,
    like: &RoutineRun,
    eval: Option<(i64, &str)>,
) -> i64 {
    conn.execute(
        "INSERT INTO routine_run (routine_id, context_type, context_key, context_label, context_json, status, queued_at, eval_id, eval_role)
         VALUES (?1, ?2, ?3, ?4, ?5, 'queued', 'now', ?6, ?7)",
        params![
            routine_id,
            like.context_type,
            like.context_key,
            like.context_label,
            serde_json::to_string(&like.context).unwrap(),
            eval.map(|e| e.0),
            eval.map(|e| e.1),
        ],
    )
    .unwrap();
    conn.last_insert_rowid()
}

fn seeded() -> Connection {
    let conn = open_memory();
    routines::seed(&conn).unwrap();
    conn
}

fn primary_run(conn: &Connection, key: &str) -> RoutineRun {
    let routine = routines::by_key(conn, key).unwrap();
    conn.execute(
        "INSERT INTO routine_run (routine_id, context_type, context_key, context_label, context_json, status, queued_at)
         VALUES (?1, 'issue', 'issue:acme/widgets#7', 'acme/widgets#7', '{\"kind\":\"issue\",\"id\":\"card-7\"}', 'running', 'now')",
        params![routine.id],
    )
    .unwrap();
    manager::get_run(conn, conn.last_insert_rowid()).unwrap()
}

fn tmp(name: &str) -> PathBuf {
    let d = std::env::temp_dir().join(format!("cr-shadow-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&d);
    std::fs::create_dir_all(&d).unwrap();
    super::plain_path(d.canonicalize().unwrap())
}

fn git(dir: &Path, args: &[&str]) {
    let ok = Command::new("git")
        .current_dir(dir)
        .args(["-c", "user.email=t@example.com", "-c", "user.name=t"])
        .args(args)
        .output()
        .unwrap();
    assert!(
        ok.status.success(),
        "git {args:?}: {}",
        String::from_utf8_lossy(&ok.stderr)
    );
}

fn insert_eval(conn: &Connection, primary: &RoutineRun, scratch: &Path, adapter: &str) -> i64 {
    conn.execute(
        "INSERT INTO shadow_eval (primary_run_id, routine_key, context_label, adapter, status, scratch_dir, merger, created_at)
         VALUES (?1, ?2, ?3, ?4, 'running', ?5, 'a', 'now')",
        params![primary.id, primary.routine_key, primary.context_label, adapter, scratch.display().to_string()],
    )
    .unwrap();
    conn.last_insert_rowid()
}

fn outcome(status: &str, text: &str) -> Outcome {
    Outcome {
        status: status.into(),
        text: text.into(),
        error: (status != "ok").then(|| "it broke".to_string()),
        usage: RunUsage::default(),
        elapsed_s: 3,
    }
}

#[test]
fn a_shadow_and_its_reviews_run_beside_the_primary_on_the_same_context() {
    let conn = seeded();
    let primary = primary_run(&conn, "issue_implement");
    let scratch = tmp("index");
    let id = insert_eval(&conn, &primary, &scratch, "diff");
    let again = |eval: Option<(i64, &str)>| {
        conn.execute(
            "INSERT INTO routine_run (routine_id, context_type, context_key, context_json, status, queued_at, eval_id, eval_role)
             VALUES (?1, 'issue', ?2, '{}', 'queued', 'now', ?3, ?4)",
            params![primary.routine_id, primary.context_key, eval.map(|e| e.0), eval.map(|e| e.1)],
        )
    };
    assert!(again(Some((id, ROLE_SHADOW))).is_ok());
    let active = manager::active_run(&conn, primary.routine_id, &primary.context_key)
        .unwrap()
        .unwrap();
    assert_eq!(
        active.id, primary.id,
        "the card sees its primary, not the shadow"
    );
    assert!(again(None).is_err(), "a second primary is still refused");
    let unseen = manager::unseen_runs(&conn).unwrap();
    assert!(unseen.iter().all(|r| r.eval_role.is_none()));
    let listed = manager::list_runs(&conn, &manager::RunFilter::default()).unwrap();
    assert!(listed.iter().all(|r| r.eval_role.is_none()));
    let all = manager::list_runs(
        &conn,
        &manager::RunFilter {
            include_eval: true,
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(all.len(), 2);
    let _ = std::fs::remove_dir_all(&scratch);
}

#[test]
fn the_review_routines_are_seeded_on_the_eval_context() {
    let conn = seeded();
    for key in [ORACLE_KEY, MERGE_KEY] {
        let r = routines::by_key(&conn, key).unwrap();
        assert_eq!(r.context_type, "eval");
        assert!(!eligible(&r));
    }
}

#[test]
fn only_plain_routines_and_plan_issue_can_be_shadowed() {
    let conn = seeded();
    for (key, ok) in [
        ("issue_plan", true),
        ("issue_implement", true),
        ("address-small-issue", true),
        ("babysit", false),
        ("focus", false),
        (crate::explainer::PR_HANDLER, false),
    ] {
        let r = routines::by_key(&conn, key).unwrap();
        assert_eq!(eligible(&r), ok, "{key}");
    }
}

#[test]
fn an_edited_routine_with_the_old_worktree_path_is_flagged() {
    let conn = seeded();
    let mut r = routines::by_key(&conn, "issue_implement").unwrap();
    assert!(!stale_worktree_prompt(&r));
    r.system_prompt = r
        .system_prompt
        .replace("{{worktrees_root}}", WORKTREES_ROOT);
    assert!(stale_worktree_prompt(&r));
}

#[test]
fn the_verdict_is_the_first_line_under_its_heading() {
    let md = "intro\n\n### Verdict\n\n`shadow`, high: it tested the edge case.\nReviewers: A, B\n\n### What";
    assert_eq!(
        verdict_line(md).as_deref(),
        Some("`shadow`, high: it tested the edge case.")
    );
    assert_eq!(verdict_line("no heading"), None);
}

#[test]
fn the_shadow_sees_scratch_paths_and_its_clone() {
    let p = ShadowPrep {
        eval_id: 1,
        scratch: PathBuf::from("/s/e1"),
        profile_id: Some(3),
    };
    let settings = manager::RoutineSettings {
        plans_dir: "/n/notes/plans".into(),
        notes_root: "/n/notes".into(),
    };
    let pairs = p.replacements(Path::new("/r/widgets"), &settings);
    let text =
        "cwd /r/widgets, file /r/widgets/a.rs, wt ~/.codereview/worktrees/widgets/pbq-issue-7, \
                plans /n/notes/plans/widgets, notes /n/notes/projects";
    assert_eq!(
        apply(text, &pairs).replace('\\', "/"),
        "cwd /s/e1/clone, file /s/e1/clone/a.rs, wt /s/e1/clone-worktrees/widgets/pbq-issue-7, \
         plans /s/e1/inputs/notes/widgets, notes /s/e1/inputs/notes/projects"
    );
    let root = p.replacements(Path::new("/"), &settings);
    assert!(root.iter().all(|(from, _)| from != "/"));
    assert_eq!(apply("/s/e1/clone stays", &pairs), "/s/e1/clone stays");
}

#[test]
fn each_review_runs_on_its_profile_and_the_merge_on_the_merger() {
    let conn = seeded();
    let primary = primary_run(&conn, "issue_plan");
    let scratch = tmp("profiles");
    let id = insert_eval(&conn, &primary, &scratch, "plan_file");
    conn.execute(
        "UPDATE shadow_eval SET shadow_profile_id = 5, oracle_a_profile_id = 7, oracle_b_profile_id = NULL, merger = 'b' WHERE id = ?1",
        params![id],
    )
    .unwrap();
    std::fs::write(scratch.join("oracle-input.md"), "INPUT").unwrap();
    std::fs::write(scratch.join("merge-input.md"), "MERGE").unwrap();
    let oracle = routines::by_key(&conn, ORACLE_KEY).unwrap();
    let merge = routines::by_key(&conn, MERGE_KEY).unwrap();
    let req = |routine: i64, role: &str| {
        let run_id = insert_run(&conn, routine, &primary, Some((id, role)));
        review_request(&conn, &manager::get_run(&conn, run_id).unwrap())
            .unwrap()
            .unwrap()
    };
    let a = req(oracle.id, ROLE_ORACLE_A);
    assert_eq!(a.profile_id, Some(7));
    assert!(a.prompt.starts_with(assets::ORACLE_PROMPT) && a.prompt.ends_with("INPUT"));
    assert_eq!(a.cwd, scratch);
    assert_eq!(req(oracle.id, ROLE_ORACLE_B).profile_id, Some(5));
    let m = req(merge.id, ROLE_MERGE);
    assert_eq!(m.profile_id, Some(5));
    assert!(m.prompt.starts_with(assets::MERGE_PROMPT) && m.prompt.ends_with("MERGE"));
    assert!(review_request(&conn, &primary).unwrap().is_none());
    let _ = std::fs::remove_dir_all(&scratch);
}

#[test]
fn the_primary_records_its_task_and_the_shadow_does_not() {
    let conn = seeded();
    let primary = primary_run(&conn, "issue_plan");
    let scratch = tmp("task");
    let id = insert_eval(&conn, &primary, &scratch, "plan_file");
    let shadow = manager::get_run(
        &conn,
        insert_run(&conn, primary.routine_id, &primary, Some((id, ROLE_SHADOW))),
    )
    .unwrap();
    record_task(&conn, &shadow, "SHADOW", "x");
    assert!(!scratch.join("task.md").exists());
    record_task(&conn, &primary, "SYSTEM", "PROMPT");
    let task = std::fs::read_to_string(scratch.join("task.md")).unwrap();
    assert!(task.contains("SYSTEM") && task.contains("PROMPT"));
    let _ = std::fs::remove_dir_all(&scratch);
}

#[test]
fn an_interrupted_evaluation_fails_only_once_none_of_its_runs_is_active() {
    let conn = seeded();
    let primary = primary_run(&conn, "issue_implement");
    let scratch = tmp("interrupted");
    let id = insert_eval(&conn, &primary, &scratch, "diff");
    let shadow = insert_run(&conn, primary.routine_id, &primary, Some((id, ROLE_SHADOW)));
    conn.execute(
        "UPDATE shadow_eval SET shadow_run_id = ?2 WHERE id = ?1",
        params![id, shadow],
    )
    .unwrap();
    assert_eq!(settle_interrupted(&conn).unwrap(), 0);
    conn.execute("UPDATE routine_run SET status = 'interrupted'", [])
        .unwrap();
    assert_eq!(settle_interrupted(&conn).unwrap(), 1);
    assert_eq!(get(&conn, id).unwrap().status, "failed");
    let _ = std::fs::remove_dir_all(&scratch);
}

#[test]
fn stopping_any_run_of_an_evaluation_cancels_it_and_names_the_runs_to_stop() {
    let conn = seeded();
    let primary = primary_run(&conn, "issue_implement");
    let scratch = tmp("cancel");
    let id = insert_eval(&conn, &primary, &scratch, "diff");
    let shadow = insert_run(&conn, primary.routine_id, &primary, Some((id, ROLE_SHADOW)));
    let host = fake(conn);
    assert_eq!(cancel_for_run(&host, primary.id), vec![shadow]);
    assert_eq!(
        get(&host.db.lock().unwrap(), id).unwrap().status,
        "cancelled"
    );
    assert!(
        cancel_for_run(&host, shadow).is_empty(),
        "already cancelled"
    );
    let _ = std::fs::remove_dir_all(&scratch);
}

fn fake(conn: Connection) -> Fake {
    Fake {
        db: Mutex::new(conn),
        launched: Mutex::new(vec![]),
        events: Mutex::new(vec![]),
        notified: Mutex::new(vec![]),
    }
}

#[test]
fn primary_and_shadow_go_through_two_blind_reviews_and_one_merge() {
    let root = tmp("pipeline");
    git(&root, &["init", "--quiet", "--bare", "origin.git"]);
    git(&root, &["clone", "--quiet", "origin.git", "main"]);
    let main = root.join("main");
    std::fs::write(main.join("a.rs"), "fn a() {}\n").unwrap();
    git(&main, &["add", "a.rs"]);
    git(&main, &["commit", "--quiet", "-m", "init"]);
    git(&main, &["push", "--quiet", "origin", "HEAD:main"]);
    git(
        &main,
        &[
            "symbolic-ref",
            "refs/remotes/origin/HEAD",
            "refs/remotes/origin/main",
        ],
    );

    let scratch = root.join("eval");
    std::fs::create_dir_all(scratch.join("inputs")).unwrap();
    assets::install(&scratch).unwrap();
    let (out, main_s) = (scratch.display().to_string(), main.display().to_string());
    assets::script(
        &scratch,
        &[
            "prepare",
            "--repo",
            &main_s,
            "--base",
            "origin/HEAD",
            "--out",
            &out,
        ],
    )
    .unwrap();
    std::fs::write(scratch.join("inputs/main_clone"), &main_s).unwrap();
    std::fs::write(scratch.join("inputs/number"), "7").unwrap();
    std::fs::write(scratch.join("task.md"), "Implement issue 7").unwrap();
    let base = std::fs::read_to_string(scratch.join("inputs/base_sha")).unwrap();

    let conn = seeded();
    let primary = primary_run(&conn, "issue_implement");
    let id = insert_eval(&conn, &primary, &scratch, "diff");
    conn.execute(
        "UPDATE shadow_eval SET base_sha = ?2 WHERE id = ?1",
        params![id, base.trim()],
    )
    .unwrap();
    let shadow_id = insert_run(&conn, primary.routine_id, &primary, Some((id, ROLE_SHADOW)));
    let shadow = manager::get_run(&conn, shadow_id).unwrap();
    let host = fake(conn);

    let wt = scratch.join("clone-worktrees/wt");
    git(
        &scratch.join("clone"),
        &[
            "worktree",
            "add",
            "--quiet",
            &wt.display().to_string(),
            "-b",
            "pbq/issue-7",
        ],
    );
    std::fs::write(wt.join("a.rs"), "fn a() { shadow() }\n").unwrap();
    git(&wt, &["commit", "--quiet", "-am", "feat: shadow"]);

    step(
        &host,
        id,
        ROLE_SHADOW,
        &shadow,
        &outcome("ok", "shadow done"),
    );
    assert_eq!(get(&host.db.lock().unwrap(), id).unwrap().status, "running");
    assert!(
        host.launched.lock().unwrap().is_empty(),
        "waits for the primary"
    );

    step(&host, id, "primary", &primary, &outcome("error", ""));
    let e = get(&host.db.lock().unwrap(), id).unwrap();
    assert_eq!(e.status, "evaluating");
    let labels = e.labels.clone().unwrap();
    assert_ne!(labels["A"], labels["B"]);
    let launched: Vec<(String, String)> = host
        .launched
        .lock()
        .unwrap()
        .iter()
        .map(|(k, r, _)| (k.clone(), r.clone()))
        .collect();
    assert_eq!(
        launched,
        vec![
            (ORACLE_KEY.to_string(), ROLE_ORACLE_A.to_string()),
            (ORACLE_KEY.to_string(), ROLE_ORACLE_B.to_string())
        ]
    );
    let input = std::fs::read_to_string(scratch.join("oracle-input.md")).unwrap();
    assert!(input.contains("Implement issue 7"));
    assert!(input.contains("+fn a() { shadow() }"));
    assert!(input.contains("error (it broke)"));
    assert!(
        !input.contains(&out),
        "scratch paths stay out of the blind input"
    );

    let oracle_run = |role: &str| {
        let conn = host.db.lock().unwrap();
        let id = host
            .launched
            .lock()
            .unwrap()
            .iter()
            .find(|(_, r, _)| r == role)
            .unwrap()
            .2;
        manager::get_run(&conn, id).unwrap()
    };
    step(
        &host,
        id,
        ROLE_ORACLE_A,
        &oracle_run(ROLE_ORACLE_A),
        &outcome("ok", "### Verdict\nA, high"),
    );
    assert_eq!(
        get(&host.db.lock().unwrap(), id).unwrap().status,
        "evaluating"
    );
    step(
        &host,
        id,
        ROLE_ORACLE_B,
        &oracle_run(ROLE_ORACLE_B),
        &outcome("timeout", ""),
    );
    assert_eq!(get(&host.db.lock().unwrap(), id).unwrap().status, "merging");
    let merge_input = std::fs::read_to_string(scratch.join("merge-input.md")).unwrap();
    assert!(merge_input.contains("A, high") && merge_input.contains("This review is missing"));

    step(
        &host,
        id,
        ROLE_MERGE,
        &oracle_run(ROLE_MERGE),
        &outcome("ok", "### Verdict\n`shadow`, medium: tests.\n"),
    );
    let e = get(&host.db.lock().unwrap(), id).unwrap();
    assert_eq!(e.status, "done");
    assert_eq!(e.verdict.as_deref(), Some("`shadow`, medium: tests."));
    assert!(e.finished_at.is_some());
    assert!(scratch.join("summary.md").is_file());
    assert!(!scratch.join("clone").exists(), "the clone is dropped");
    assert!(
        scratch.join("shadow/diff.patch").is_file(),
        "artifacts are kept"
    );
    assert_eq!(host.notified.lock().unwrap().len(), 1);
    assert_eq!(e.runs.len(), 5);

    step(
        &host,
        id,
        ROLE_MERGE,
        &oracle_run(ROLE_MERGE),
        &outcome("ok", "again"),
    );
    assert_eq!(
        host.notified.lock().unwrap().len(),
        1,
        "a finished evaluation ignores late runs"
    );
    let _ = std::fs::remove_dir_all(&root);
}

#[test]
fn a_failed_merge_still_leaves_both_reviews_as_the_summary() {
    let scratch = tmp("fallback");
    std::fs::write(
        scratch.join("labels.json"),
        "{\"A\":\"shadow\",\"B\":\"primary\"}",
    )
    .unwrap();
    std::fs::write(scratch.join("oracle-a.md"), "REVIEW ONE").unwrap();
    std::fs::write(scratch.join("oracle-b.md"), "REVIEW TWO").unwrap();
    let s = fallback_summary(&scratch, "error");
    assert!(s.contains("REVIEW ONE") && s.contains("REVIEW TWO") && s.contains("\"A\":\"shadow\""));
    assert!(verdict_line(&s).unwrap().starts_with("No merged verdict"));
    let _ = std::fs::remove_dir_all(&scratch);
}
