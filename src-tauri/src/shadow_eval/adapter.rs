use std::path::{Path, PathBuf};

use rusqlite::Connection;

use crate::commands::board::card_row;
use crate::routines::context::{ContextRef, WORKTREES_ROOT};
use crate::routines::handlers::linked_plan_path;

#[derive(Debug, Default, PartialEq)]
pub struct Collected {
    pub dir: Option<PathBuf>,
    pub plan_file: Option<PathBuf>,
}

pub struct Layout<'a> {
    pub scratch: &'a Path,
    pub main_clone: &'a Path,
    pub number: &'a str,
}

impl Layout<'_> {
    pub fn clone_dir(&self) -> PathBuf {
        self.scratch.join("clone")
    }

    pub fn notes_dir(&self) -> PathBuf {
        self.scratch.join("inputs").join("notes")
    }
}

pub trait EvalAdapter: Sync {
    fn name(&self) -> &'static str;

    fn plan_snapshot(&self, _conn: &Connection, _ctx: &ContextRef) -> Option<PathBuf> {
        None
    }

    fn primary(&self, _conn: &Connection, _ctx: &ContextRef, _l: &Layout) -> Collected {
        Collected::default()
    }

    fn shadow(&self, _l: &Layout) -> Collected {
        Collected::default()
    }
}

fn issue_plan(conn: &Connection, ctx: &ContextRef) -> Option<PathBuf> {
    let card = card_row(conn, &ctx.id).ok()?;
    linked_plan_path(conn, &card.id).ok()
}

pub struct DiffAdapter;

impl EvalAdapter for DiffAdapter {
    fn name(&self) -> &'static str {
        "diff"
    }

    fn plan_snapshot(&self, conn: &Connection, ctx: &ContextRef) -> Option<PathBuf> {
        issue_plan(conn, ctx)
    }

    fn primary(&self, _conn: &Connection, _ctx: &ContextRef, l: &Layout) -> Collected {
        let root = PathBuf::from(crate::commands::repo::expand_home(WORKTREES_ROOT));
        let dir = l
            .main_clone
            .file_name()
            .map(|base| root.join(base).join(format!("pbq-issue-{}", l.number)))
            .filter(|d| d.join(".git").exists());
        Collected {
            dir,
            plan_file: None,
        }
    }

    fn shadow(&self, l: &Layout) -> Collected {
        Collected {
            dir: Some(l.clone_dir()).filter(|d| d.join(".git").exists()),
            plan_file: None,
        }
    }
}

pub struct PlanFileAdapter;

impl EvalAdapter for PlanFileAdapter {
    fn name(&self) -> &'static str {
        "plan_file"
    }

    fn plan_snapshot(&self, conn: &Connection, ctx: &ContextRef) -> Option<PathBuf> {
        issue_plan(conn, ctx)
    }

    fn primary(&self, conn: &Connection, ctx: &ContextRef, _l: &Layout) -> Collected {
        Collected {
            dir: None,
            plan_file: issue_plan(conn, ctx),
        }
    }

    fn shadow(&self, l: &Layout) -> Collected {
        Collected {
            dir: None,
            plan_file: newest_markdown(&l.notes_dir()),
        }
    }
}

pub struct FinalTextAdapter;

impl EvalAdapter for FinalTextAdapter {
    fn name(&self) -> &'static str {
        "final_text"
    }
}

pub fn for_routine(key: &str) -> &'static dyn EvalAdapter {
    match key {
        "issue_implement" | "address-small-issue" => &DiffAdapter,
        "issue_plan" => &PlanFileAdapter,
        _ => &FinalTextAdapter,
    }
}

pub fn by_name(name: &str) -> &'static dyn EvalAdapter {
    match name {
        "diff" => &DiffAdapter,
        "plan_file" => &PlanFileAdapter,
        _ => &FinalTextAdapter,
    }
}

fn newest_markdown(dir: &Path) -> Option<PathBuf> {
    let mut best: Option<(std::time::SystemTime, PathBuf)> = None;
    let mut stack = vec![dir.to_path_buf()];
    while let Some(d) = stack.pop() {
        let Ok(entries) = std::fs::read_dir(&d) else {
            continue;
        };
        for e in entries.flatten() {
            let path = e.path();
            let Ok(meta) = e.metadata() else { continue };
            if meta.is_dir() {
                stack.push(path);
            } else if path.extension().is_some_and(|x| x == "md") {
                let modified = meta.modified().unwrap_or(std::time::UNIX_EPOCH);
                if best.as_ref().is_none_or(|(t, _)| modified > *t) {
                    best = Some((modified, path));
                }
            }
        }
    }
    best.map(|(_, p)| p)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp(name: &str) -> PathBuf {
        let d =
            std::env::temp_dir().join(format!("cr-shadow-adapter-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn routines_map_to_their_adapter_and_back_by_name() {
        assert_eq!(for_routine("issue_implement").name(), "diff");
        assert_eq!(for_routine("address-small-issue").name(), "diff");
        assert_eq!(for_routine("issue_plan").name(), "plan_file");
        assert_eq!(for_routine("my_routine").name(), "final_text");
        for a in ["diff", "plan_file", "final_text"] {
            assert_eq!(by_name(a).name(), a);
        }
    }

    #[test]
    fn the_shadow_plan_is_the_newest_markdown_under_its_notes() {
        let scratch = tmp("plan");
        let notes = scratch.join("inputs/notes/projects/widgets/issues");
        std::fs::create_dir_all(&notes).unwrap();
        std::fs::write(scratch.join("inputs/notes/old.md"), "old").unwrap();
        std::thread::sleep(std::time::Duration::from_millis(20));
        std::fs::write(notes.join("07-fix.md"), "new").unwrap();
        std::fs::write(notes.join("note.txt"), "x").unwrap();
        let l = Layout {
            scratch: &scratch,
            main_clone: Path::new("/r/widgets"),
            number: "7",
        };
        assert_eq!(
            PlanFileAdapter.shadow(&l).plan_file,
            Some(notes.join("07-fix.md"))
        );
        let _ = std::fs::remove_dir_all(&scratch);
    }

    #[test]
    fn the_diff_adapter_needs_a_checkout_on_each_side() {
        let scratch = tmp("diff");
        let l = Layout {
            scratch: &scratch,
            main_clone: Path::new("/nonexistent/widgets"),
            number: "7",
        };
        assert_eq!(DiffAdapter.shadow(&l).dir, None);
        std::fs::create_dir_all(scratch.join("clone/.git")).unwrap();
        assert_eq!(DiffAdapter.shadow(&l).dir, Some(scratch.join("clone")));
        let _ = std::fs::remove_dir_all(&scratch);
    }
}
