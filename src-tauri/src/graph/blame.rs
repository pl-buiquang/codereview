use std::collections::HashMap;
use std::path::Path;

use serde::Serialize;

use crate::error::{AppError, AppResult};
use crate::git::{rev_parse, run_git};

use super::log::parse_commit;
use super::GraphCommit;

const HISTORY_FORMAT: &str = "--format=%x1e%H%x1f%P%x1f%an%x1f%ae%x1f%at%x1f%ct%x1f%s%x1f%b%x1d";

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct BlameCommit {
    pub sha: String,
    pub author_name: String,
    pub author_email: String,
    pub author_time: i64,
    pub summary: String,
    pub path: String,
    pub pr_number: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct BlameRun {
    pub start_line: u32,
    pub count: u32,
    pub sha: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct BlameResult {
    pub commits: Vec<BlameCommit>,
    pub runs: Vec<BlameRun>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct HistoryEntry {
    pub commit: GraphCommit,
    pub path: String,
    pub pr_number: Option<i64>,
}

pub fn pr_number_from_subject(subject: &str) -> Option<i64> {
    let s = subject.trim();
    if let Some(rest) = s.strip_prefix("Merge pull request #") {
        let digits: String = rest.chars().take_while(char::is_ascii_digit).collect();
        return digits.parse().ok();
    }
    let inner = s.strip_suffix(')')?;
    let start = inner.rfind("(#")?;
    let digits = &inner[start + 2..];
    if digits.is_empty() || !digits.chars().all(|c| c.is_ascii_digit()) {
        return None;
    }
    digits.parse().ok()
}

pub fn blame(checkout: &Path, sha: &str, path: &str) -> AppResult<BlameResult> {
    let sha = rev_parse(checkout, sha)?;
    let out = run_git(checkout, &["blame", "--porcelain", &sha, "--", path])?;
    parse_porcelain(&out)
}

fn is_header(line: &str) -> Option<(&str, u32)> {
    let mut parts = line.split(' ');
    let sha = parts.next()?;
    if sha.len() < 40 || !sha.chars().all(|c| c.is_ascii_hexdigit()) {
        return None;
    }
    parts.next()?.parse::<u32>().ok()?;
    let final_line = parts.next()?.parse::<u32>().ok()?;
    Some((sha, final_line))
}

fn parse_porcelain(out: &str) -> AppResult<BlameResult> {
    let mut commits: Vec<BlameCommit> = Vec::new();
    let mut index: HashMap<String, usize> = HashMap::new();
    let mut runs: Vec<BlameRun> = Vec::new();
    let mut current: Option<(String, u32)> = None;

    for line in out.lines() {
        if line.starts_with('\t') {
            let (sha, final_line) = current
                .take()
                .ok_or_else(|| AppError::Git("malformed git blame output".into()))?;
            match runs.last_mut() {
                Some(run) if run.sha == sha && run.start_line + run.count == final_line => {
                    run.count += 1
                }
                _ => runs.push(BlameRun {
                    start_line: final_line,
                    count: 1,
                    sha,
                }),
            }
            continue;
        }
        if let Some((sha, final_line)) = is_header(line) {
            if !index.contains_key(sha) {
                index.insert(sha.to_string(), commits.len());
                commits.push(BlameCommit {
                    sha: sha.to_string(),
                    author_name: String::new(),
                    author_email: String::new(),
                    author_time: 0,
                    summary: String::new(),
                    path: String::new(),
                    pr_number: None,
                });
            }
            current = Some((sha.to_string(), final_line));
            continue;
        }
        let Some((sha, _)) = current.as_ref() else {
            continue;
        };
        let commit = &mut commits[index[sha.as_str()]];
        let (key, value) = line.split_once(' ').unwrap_or((line, ""));
        match key {
            "author" => commit.author_name = value.to_string(),
            "author-mail" => {
                commit.author_email = value
                    .trim_start_matches('<')
                    .trim_end_matches('>')
                    .to_string()
            }
            "author-time" => commit.author_time = value.parse().unwrap_or(0),
            "summary" => {
                commit.summary = value.to_string();
                commit.pr_number = pr_number_from_subject(value);
            }
            "filename" => {
                if commit.path.is_empty() {
                    commit.path = value.to_string();
                }
            }
            _ => {}
        }
    }
    Ok(BlameResult { commits, runs })
}

pub fn file_history(
    checkout: &Path,
    sha: &str,
    path: &str,
    skip: u32,
    limit: u32,
) -> AppResult<Vec<HistoryEntry>> {
    let sha = rev_parse(checkout, sha)?;
    let skip_arg = format!("--skip={skip}");
    let limit_arg = format!("--max-count={limit}");
    let out = run_git(
        checkout,
        &[
            "log",
            "--follow",
            "--no-color",
            "--name-only",
            HISTORY_FORMAT,
            &skip_arg,
            &limit_arg,
            "--end-of-options",
            &sha,
            "--",
            path,
        ],
    )?;
    let mut last_path = path.to_string();
    let mut entries = Vec::new();
    for rec in out.split('\x1e').filter(|r| !r.trim().is_empty()) {
        let (fields, names) = rec.split_once('\x1d').unwrap_or((rec, ""));
        let commit = parse_commit(fields)?;
        if let Some(name) = names.lines().map(str::trim).find(|l| !l.is_empty()) {
            last_path = name.to_string();
        }
        let pr_number = pr_number_from_subject(&commit.subject);
        entries.push(HistoryEntry {
            commit,
            path: last_path.clone(),
            pr_number,
        });
    }
    Ok(entries)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::process::Command;
    use tempfile::TempDir;

    fn git(dir: &Path, args: &[&str]) -> String {
        let out = Command::new("git")
            .arg("-C")
            .arg(dir)
            .args(args)
            .env("GIT_AUTHOR_DATE", "@1700000000 +0000")
            .env("GIT_COMMITTER_DATE", "@1700000000 +0000")
            .output()
            .expect("spawn git");
        assert!(
            out.status.success(),
            "git {args:?} failed: {}",
            String::from_utf8_lossy(&out.stderr)
        );
        String::from_utf8_lossy(&out.stdout).trim().to_string()
    }

    fn repo() -> TempDir {
        let dir = TempDir::new().unwrap();
        git(dir.path(), &["init", "-q", "-b", "main"]);
        git(dir.path(), &["config", "user.email", "test@example.com"]);
        git(dir.path(), &["config", "user.name", "Test"]);
        git(dir.path(), &["config", "commit.gpgSign", "false"]);
        dir
    }

    fn commit(dir: &Path, file: &str, content: &str, msg: &str) -> String {
        fs::write(dir.join(file), content).unwrap();
        git(dir, &["add", "-A"]);
        git(dir, &["commit", "-q", "-m", msg]);
        git(dir, &["rev-parse", "HEAD"])
    }

    #[test]
    fn pr_number_from_both_subject_forms() {
        assert_eq!(pr_number_from_subject("feat: thing (#123)"), Some(123));
        assert_eq!(
            pr_number_from_subject("Merge pull request #45 from acme/branch"),
            Some(45)
        );
        assert_eq!(pr_number_from_subject("fix: no pr"), None);
        assert_eq!(pr_number_from_subject("fix (#abc)"), None);
        assert_eq!(pr_number_from_subject("fix (#)"), None);
    }

    #[test]
    fn blame_groups_runs_and_reuses_commits() {
        let d = repo();
        let p = d.path();
        let c1 = commit(p, "a.txt", "one\ntwo\nthree\nfour\n", "first (#7)");
        let c2 = commit(p, "a.txt", "one\nTWO\nthree\nfour\n", "second");
        let c3 = commit(p, "a.txt", "one\nTWO\nthree\nFOUR\n", "third");

        let b = blame(p, &c3, "a.txt").unwrap();
        let runs: Vec<(u32, u32, &str)> = b
            .runs
            .iter()
            .map(|r| (r.start_line, r.count, r.sha.as_str()))
            .collect();
        assert_eq!(
            runs,
            vec![
                (1, 1, c1.as_str()),
                (2, 1, c2.as_str()),
                (3, 1, c1.as_str()),
                (4, 1, c3.as_str()),
            ]
        );
        assert_eq!(b.commits.len(), 3);
        let first = b.commits.iter().find(|c| c.sha == c1).unwrap();
        assert_eq!(first.summary, "first (#7)");
        assert_eq!(first.pr_number, Some(7));
        assert_eq!(first.author_name, "Test");
        assert_eq!(first.author_email, "test@example.com");
        assert_eq!(first.author_time, 1_700_000_000);
        assert_eq!(first.path, "a.txt");
    }

    #[test]
    fn blame_contiguous_lines_form_one_run() {
        let d = repo();
        let p = d.path();
        let c1 = commit(p, "a.txt", "a\nb\nc\n", "first");
        let b = blame(p, &c1, "a.txt").unwrap();
        assert_eq!(b.runs.len(), 1);
        assert_eq!(b.runs[0].count, 3);
    }

    #[test]
    fn blame_reports_path_before_rename() {
        let d = repo();
        let p = d.path();
        let c1 = commit(p, "old.txt", "a\nb\nc\nd\ne\n", "first");
        git(p, &["mv", "old.txt", "new.txt"]);
        git(p, &["commit", "-q", "-m", "rename"]);
        let head = git(p, &["rev-parse", "HEAD"]);
        let b = blame(p, &head, "new.txt").unwrap();
        let first = b.commits.iter().find(|c| c.sha == c1).unwrap();
        assert_eq!(first.path, "old.txt");
    }

    #[test]
    fn history_follows_renames_with_per_commit_paths() {
        let d = repo();
        let p = d.path();
        let c1 = commit(p, "old.txt", "a\nb\nc\nd\ne\n", "first (#1)");
        commit(p, "other.txt", "x", "unrelated");
        git(p, &["mv", "old.txt", "new.txt"]);
        git(p, &["commit", "-q", "-m", "rename"]);
        let c3 = git(p, &["rev-parse", "HEAD"]);
        let c4 = commit(p, "new.txt", "a\nb\nc\nd\nE\n", "edit\n\nbody");

        let h = file_history(p, &c4, "new.txt", 0, 100).unwrap();
        let got: Vec<(&str, &str)> = h
            .iter()
            .map(|e| (e.commit.sha.as_str(), e.path.as_str()))
            .collect();
        assert_eq!(
            got,
            vec![
                (c4.as_str(), "new.txt"),
                (c3.as_str(), "new.txt"),
                (c1.as_str(), "old.txt"),
            ]
        );
        assert_eq!(h[0].commit.body_preview, "body");
        assert_eq!(h[2].pr_number, Some(1));

        let page = file_history(p, &c4, "new.txt", 1, 1).unwrap();
        assert_eq!(page.len(), 1);
        assert_eq!(page[0].commit.sha, c3);
    }

    #[test]
    fn rejects_option_like_refs() {
        let d = repo();
        commit(d.path(), "a.txt", "a", "first");
        assert!(blame(d.path(), "--output=x", "a.txt").is_err());
        assert!(file_history(d.path(), "--output=x", "a.txt", 0, 10).is_err());
    }
}
