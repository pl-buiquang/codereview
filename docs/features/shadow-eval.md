# Shadow evaluation

Shadow evaluation runs a second agent on the same task as a routine, with no side effects, then has two
reviewers compare both outputs and writes one summary. It is how you compare Claude Code with another
harness or model (by default Codex with `gpt-6.3-astra`) on your real work. Off by default; turn it on in
Settings → AI → **Shadow evaluation**. While it is off, nothing runs and the Evaluations tab is hidden.

## What runs

For each run of a selected routine (default: **Plan issue**, **Implement plan** and **Draft PR (small issue)**):

1. **Primary**: the routine runs as usual, on its own profile.
2. **Shadow**: the same routine, with the same prompt, starts at the same time on the shadow profile, in a
   throwaway clone of the repository at the same base commit.
3. **Oracles**: once both have ended (whatever their status: a failed or bailed run is an output too), two
   reviewers compare them **blind**, as A and B in random order. Reviewer A defaults to the default
   profile, reviewer B to the shadow profile.
4. **Merge**: the reviewer picked as merger unblinds A and B and writes one summary: verdict, what each did,
   what is better in each (with `path:line` and code snippets), correctness and test risks, scope, omissions,
   the points where the reviewers disagreed, and the cost of each run.

The summary appears in Sessions → **Evaluations**, with links to the transcript of each of the five runs. A
notification tells you when it is ready. The runs themselves are listed in Sessions → Routines when
**Evaluation runs** is ticked, with a role badge; they never count as unseen runs.

Only routines on an issue card can be shadowed: their work starts from the default branch, so both sides
start from the same commit. System routines other than Plan issue are not offered (their handlers write app
state when a run ends). Remote runs get no shadow.

**Stop** on the primary stops its shadow and cancels the evaluation; stopping any run of an evaluation
cancels it too. Run again on the primary starts a new evaluation.

## Isolation

The shadow gets the primary's prompt unchanged, so the comparison is fair; the sandbox is enforced around it:

- **Clone**: `git clone --shared` of the main clone under `~/scratch/shadow-eval/<time>-run<id>/clone`, with
  `origin` mirroring the main clone's remote-tracking branches and pushes disabled. Its worktrees go under
  `clone-worktrees/` (the prompt's `{{worktrees_root}}`), the plan and notes folders under `inputs/notes/`
  (`{{notes_root}}`, `{{plans_dir}}`). A plan linked to the card is copied there at launch, so the
  shadow reads it as it was before the primary moved it to `in-progress`.
- **Logged-out credentials**: `GH_CONFIG_DIR` points at an empty folder and `GH_TOKEN` is empty, so the real
  `gh` and git's GitHub credential helper are logged out. `CODEREVIEW_DB` points at a file in the scratch
  folder.
- **Stand-ins first on `PATH`**: `gh`, `cr` and `notify`. Reads (`gh issue view`, `gh pr list`, `gh api` GETs,
  `cr --json board show` …) go through with the real credentials; `cr` output has the plan path rewritten to
  the scratch copy. Writes (`gh pr create`, comments, `cr board meta add`, `notify` …) are recorded in
  `would-have-done.jsonl` and report success. Anything else is refused.
- Codex runs its commands without a login shell for the shadow (`allow_login_shell=false`), because macOS'
  login shell reorders `PATH` and would put the real `gh` first.

Limits: a Codex shadow runs with full access (its profile needs `"allow_full": true`, which the default
**Shadow (Codex)** profile has), so it can still write outside the clone if it goes looking, or call a binary
by absolute path. The logged-out credentials keep that from reaching GitHub. The prompts name Claude Code
skills (`tdd`, `code-review`, `/local-review`) that Codex does not have; the summary shows the difference
rather than hiding it. A clone has no untracked files of the main clone, such as `CLAUDE.local.md`.

## Artifacts

`~/scratch/shadow-eval/<time>-run<id>/` keeps, after the evaluation: `task.md` (the primary's rendered
instructions), `primary/` and `shadow/` (`diff.patch`, `final.md`, `plan.md`, `status`, `usage.txt`),
`would-have-done.jsonl`, `oracle-input.md`, `oracle-a.md`, `oracle-b.md`, `labels.json`, `merge-input.md`
and `summary.md`. The clone is removed when the evaluation is done. **Delete** in the Evaluations tab removes
the row and the folder.

The reviewers' input never contains a scratch path: the shadow's paths are mapped back to the real ones,
and both diffs have the same headers.

## Adapters

What is compared depends on the routine (`src-tauri/src/shadow_eval/adapter.rs`):

| Adapter | Routines | Compared |
|---|---|---|
| `diff` | Implement plan, Draft PR (small issue) | the diff against the base commit (primary: `<worktrees_root>/<repo>/pbq-issue-<n>`; shadow: every worktree of the clone), plus the final message |
| `plan_file` | Plan issue | the plan file (primary: the one linked to the card; shadow: the newest `.md` under its notes folder), plus the final message |
| `final_text` | any other issue routine you tick | the final message only |

An adapter snapshots the inputs at launch and collects one side when its run ends. Adding one is a new
`EvalAdapter` implementation and a line in `for_routine`.

An issue routine you edited before `{{worktrees_root}}` existed still names `~/.codereview/worktrees`; its
evaluation fails with a message asking you to Reset it, so the shadow can never use the primary's worktree.

## The skill

The same machinery ships as the `shadow-eval` Claude Code skill in `skills/shadow-eval/` (symlink it into
`~/.claude/skills/`, like `local-review`). It needs neither the app nor `cr`. Type
`/shadow-eval [--harness codex|opencode] [--model <id>] [--merger claude|codex]` after Claude finishes a
task: the task this session did is the primary, Codex or opencode re-runs it in a scratch clone, a Claude
subagent and Codex review blind, and the merger writes `summary.md`. The app embeds the skill's stand-ins,
script and prompts, so both use one copy. Disable the skill entirely with `"Skill(shadow-eval)"` in
`permissions.deny`, or by removing the symlink.

Tests: `sh skills/shadow-eval/tests/standins.sh` and `sh skills/shadow-eval/tests/pipeline.sh` (no model
calls), and `cargo test shadow_eval`.
