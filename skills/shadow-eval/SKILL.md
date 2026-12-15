---
name: shadow-eval
description: Re-run the task this session just did with Codex or opencode in a sandboxed scratch clone, then have Claude and Codex compare both outputs blind and merge one summary into ~/scratch/shadow-eval/.
disable-model-invocation: true
argument-hint: "[--harness codex|opencode] [--model <id>] [--merger claude|codex] [task text]"
---

# Shadow evaluation

A **shadow** run does the same task as the **primary** (the work this session did) without side effects. Two **oracles** (a fresh Claude subagent and Codex) compare the two outputs **blind**, as A and B. A **merger** unblinds and writes one summary.

`$S` below is `<skill dir>/scripts/shadow-eval.sh`; every subcommand prints `usage` on a bad call. Every path you pass is absolute.

## Arguments

- `--harness`: `codex` (default) or `opencode`.
- `--model`: default `gpt-6.3-astra` (codex). For opencode pass `provider/model`.
- `--merger`: `claude` (default) or `codex`.
- Remaining text: the task. Without it, the task is the user's original request in this session, verbatim, plus any follow-up instructions that changed it.

## Steps

1. **Workspace.** `OUT=~/scratch/shadow-eval/$(date +%Y%m%d-%H%M%S)-<repo name>`. Write the task to `$OUT/task.md`, exactly as the primary received it: the same instructions, no hint that it is a comparison. Write your own last substantive message of the primary work (what you reported as done) to `$OUT/primary-final.md`.
2. **Primary.** `$S capture --repo <current worktree> --out $OUT --final-file $OUT/primary-final.md` (add `--base <sha>` when the work did not start from the default branch's merge-base). It prints the base SHA; note it as `BASE`. Done when `$OUT/primary/diff.patch` holds the primary's change.
3. **Shadow.** `$S prepare --repo <main clone of the repo> --base $BASE --out $OUT` (`--plan <file>` when the task was driven by a plan file), then `$S run --out $OUT --task-file $OUT/task.md --harness <h> --model <m>` in the background. It can take as long as the primary did; wait for its exit notification. Done when `$OUT/shadow/status` exists. A failed shadow is still an output: carry on.
4. **Oracles**, both at once, on the same blind input: `$S oracle-input --out $OUT --task-file $OUT/task.md`.
   - Oracle A: an `Agent` subagent (general-purpose, fresh context) told to read `<skill dir>/prompts/oracle.md` and follow it on `$OUT/oracle-input.md`, writing the review to `$OUT/oracle-a.md`. Pass it only those paths: your own view of the work stays out of its prompt.
   - Oracle B: `$S codex-review --out $OUT --prompt oracle --input $OUT/oracle-input.md --dest $OUT/oracle-b.md`.
   - Leave `$OUT/labels.json` unread until both reviews exist.
5. **Merge.** `$S merge-input --out $OUT --task-file $OUT/task.md`, then the merger on `prompts/merge.md` + `$OUT/merge-input.md` writing `$OUT/summary.md`: a fresh subagent for `claude`, `$S codex-review --prompt merge --input $OUT/merge-input.md --dest $OUT/summary.md` for `codex`.
6. **Clean up.** `$S cleanup --out $OUT` (removes the clone, keeps every artifact).
7. **Report**: the verdict line of `summary.md`, its path, and the shadow's status. The full summary stays in the file.

## Isolation

The shadow gets the same prompt as the primary; the sandbox is enforced around it:

- A `git clone --shared` at `BASE` under `$OUT/clone`, pushes disabled.
- `GH_CONFIG_DIR` empty and `GH_TOKEN` unset, so the real `gh` and git's GitHub credentials are logged out.
- `bin/gh`, `bin/cr` and `bin/notify` first on `PATH`: reads pass through with the real credentials, writes (PR, comments, board, notifications) land in `$OUT/would-have-done.jsonl`, anything unknown is refused.

It runs with full access, so it can still write outside the clone if it goes looking. Read `would-have-done.jsonl` when the summary mentions anything odd.

## Disabling

Add `"Skill(shadow-eval)"` to `permissions.deny` in `~/.claude/settings.json`, or remove the `~/.claude/skills/shadow-eval` symlink.
