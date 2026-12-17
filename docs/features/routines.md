# Routines

A routine is a named, unattended AI run with its own prompt, scoped to a PR, a review, an
issue or the board. Launch one from a card's **Routines…** menu; runs show up in Sessions →
Routines, and routines are edited in Sessions → Config. Plain built-in routines can be edited and
**Reset** to their shipped text.

Sessions → Config splits the list in two. **Routines** are plain: yours, plus Babysit and the issue
routines, fully editable. **System routines** (focus, explain changes, the two AI review levels, board overview, plan issue, image
diff report, address PR comments, PR explainer, plan explainer) have a Rust handler that owns their prompt and tools; each shows a short description and
only four controls: profile, model, timeout and enabled. Every app start puts their prompt and tools back to the shipped
ones, so a prompt change reaches them on the next launch.

A routine runs on its **profile** (empty: the default profile from Settings → AI) and its own **model**
when set, which a launch can override. **Access** (read only, edit files, full access) is the neutral
permission level every harness translates; the *Claude Code options* group (permission mode, system
prompt mode, allowed tools, extra args) appears when the resolved harness is Claude Code, and a
permission mode set there wins over the access. A launch is refused, naming the missing capability, when
the harness cannot give the access or tools a routine needs.

A plain routine can also run on another machine: give it a profile that runs on a **host** (Settings → AI →
Hosts, see [remote hosts](remote-hosts.md)). The run is executed there, with the host's checkout of the
repository, and mirrored here: same transcript, status and notification, a host badge in the runs list, a
*disconnected* badge while the connection is down. The context must have a GitHub repository (not the board,
not a local virtual-PR review). System routines are local only: the config offers them local profiles.

## Issue to PR: plan, refine, implement

Three built-ins turn an issue into a draft PR, with a plan file you review in between.

| Routine | Context | What it does |
|---|---|---|
| **Plan issue** (`issue_plan`) | issue | Reads the issue and the code (read-only, in the repo's main clone), writes a plan file and links it to the card with the `plan` tag. |
| *Agent session* (card menu) | issue | Opens Claude in the main clone with the card's notes, files and plan in its system prompt, to refine the plan with you. |
| **Implement plan** (`issue_implement`) | issue | Needs the plan's `status: ready-for-agent`. Creates the `pbq/issue-<n>` worktree, follows the plan with `tdd`, runs `code-review`, opens a draft PR (`Closes #n`, plan linked on the PR card), then `/local-review`. |
| **Draft PR (small issue)** (`address-small-issue`) | issue | The one-shot version for small issues: no plan, a scope guard instead. |

### The plan file

A ticket in the notes vault's tracker format: frontmatter (`type`,
`id`, `status`, `repo`, `branch`, `gh`, `pr`, `created`, `updated`, `tags`) and the sections
Problem, Analysis, Approach, Steps, Test seams, Risks / side effects, Open questions, Comments.

- Location: `<TRACKER_ROOT>/issues/NN-slug.md` when the repo's `CLAUDE.local.md` sets `TRACKER_ROOT`;
  `<Notes root>/projects/<repo>/issues/` for your own repos; else
  `<Plans directory>/<repo>/issue-<n>-slug.md`.
- Link: a `file` item tagged `plan` on the issue card (`cr board meta add <url> --kind file --tag plan`).
  Nothing is posted to GitHub. PR cards inherit it from their issue.
- Status: Plan writes `needs-info` (open questions) or `ready-for-human`. You set `ready-for-agent`
  when you are happy; Implement refuses anything else, then moves it to `in-progress` and fills `pr:`.
- Running **Plan issue** again revises the same file; the run's note is the revision brief.

### Agent session

Issue kebab menu → **Agent session**. Claude starts in the repo's main clone (it must be linked under
Repositories) with `--append-system-prompt-file` set to the *Issue agent session* prompt (Settings →
Prompts), rendered on every open from the card's metadata. The card's latest session is resumed when
its transcript exists. A live session is listed in the same menu ("Focus agent: …") so you can jump
to it instead of opening another; it is tied to the card by the session id the app records, so a
session you started by hand in the clone needs `cr board meta add <url> --kind claude_session --value <id>`.

The Sessions tabs carry a count: **Terminal sessions** shows sessions waiting for input, **Routines**
shows runs you haven't seen yet: every routine's runs that failed, timed out or need attention, plus
successful AI review runs (Explain changes, AI review, AI review: advanced). It is red when one failed or
timed out, amber when they only need attention. The sidebar's **Sessions** badge adds these unseen runs to
the waiting sessions (its tooltip lists both). A run stays unseen until you select it in the Routines tab
(unseen rows carry a dot), or until **Mark all seen**; opening the tab alone clears nothing.

### Settings (Sessions → Config)

- **Plans directory**: fallback location for plans, available to routines as `{{plans_dir}}`. Default
  `~/Documents/codereview/plans`.
- **Notes root**: the only tree outside the clone that **Plan issue** may write to, available as
  `{{notes_root}}`. Default `~/Documents/notes`.

## Babysit and stacked PRs

On a stacked PR, Babysit owns the CI of the whole stack, whichever PR of it you launch it from: its goal holds
only when every open PR of the stack is green, up to date and conflict-free. It works bottom first and fixes a
real failure in the PR whose changes caused it (the lowest PR where it fails), in a temporary checkout when that
is not the PR it was launched on. The board monitor leaves every PR of a babysat stack alone.
It restacks the whole stack after every update (the bottom behind its trunk, merge conflicts, a pushed fix) with
`cr stack restack`, the board's all-or-nothing *Rebase stack…*. When that
conflicts, or on a remote host, it rebases the branches by hand, resolving only simple conflicts, and pushes
them in one atomic push; otherwise it stops with NEEDS_ATTENTION.

Only one Babysit runs per stack: launching it on a PR whose stack already has one queued or running is
refused, and the launch modal shows why. These rules are **launch guards** (`routines/guards.rs`), checked
for local and remote runs alike.

A Babysit you edited, or one seeded before this change, keeps its old prompt: **Reset** it to get the
stack instructions.

## Address PR comments

**Address PR comments** (a PR's **Routines…** menu) works through the PR's unresolved review threads in its
worktree, the same checkout the review chat uses, even if it is dirty or ahead of origin. It fixes what is clear
with local commits on the PR branch and never pushes. It drafts one reply per thread in the PR's latest draft
review, ready for *Publish draft replies*. It also takes the AI findings of that review (`ai:review`,
`ai:codex`, `ai:coverage`): it acts on the critical and high ones, and on the medium and low ones whose fix is
clear, small and keeps the code simple, replying with a `local`-tagged comment and resolving the finding when it
committed a fix. Other medium and low findings, top-level comments and review bodies are only listed. When it
ends with new commits, the app creates a local review of `origin/<branch>...<branch>`, the commits not pushed
yet, with the run's summary (*Actions taken*, *Needs attention*) as its body, and switches to it. A run that
committed nothing creates no review.

That review keeps two links: the PR target (`target.source_target_id`) and the run (`review.routine_run_id`). In
its header:

- **Resume session** reopens the run's agent session in a terminal.
- **Original PR review** opens the PR's review, where the draft replies are.
- The chat works in the PR's worktree, so iterating there adds commits to the same diff.
- **Approve & merge** replaces Publish: `git push origin <branch>`, never forced. A rejected push shows git's error,
  and nothing is retried. Once pushed, the review is recorded as a publication and locked. The draft replies are
  published separately, from the PR review.

It refuses to start while Babysit runs on the same PR, since Babysit rebases and pushes that worktree. Only
branches pushed to `origin` are supported, so fork PRs are not.

## Explainers

Two system routines draw a change as one visual HTML page for a human reader: a TL;DR, a before/after
picture, 2–4 diagrams or wireframes (new, changed and removed parts highlighted), a change map, the steps
and the risks. Their prompts and page template are forks of a pair of Claude Code skills, kept in
`src-tauri/src/routines/builtin/explainer/`. Before it stops, the run renders the page in light and dark
with a headless Chromium (Playwright, installed under `~/.codereview/explainers/_assets/` on first use,
which needs `node` on `PATH`). It then reads the screenshots and fixes broken diagrams.

| Routine | Context | Page | Shown |
|---|---|---|---|
| **PR explainer** (`pr_explainer`) | `diff`: a PR card or any review | `~/.codereview/explainers/pr/<owner>/<repo>/<n>.html`, one per PR; a local review gets `review/<db>/<id>.html` | In the review: **Generate PR explainer**, then **View PR explainer**, opens it in a full-width pane. Also linked on the PR card as *PR explainer* (the card is tracked when missing). |
| **Plan explainer** (`plan_explainer`) | issue with a linked `plan` | `~/.codereview/explainers/plan/<owner>/<repo>/<plan stem>.html` | Linked on the issue card as *Explainer*; the done toast opens it in the browser. |

A sidecar `<page>.json` records the head the page was drawn for. When the PR's head moves (or a local
review is updated to new commits), the review's entry reads **View PR explainer (outdated)** and the pane offers
**Regenerate**. A local review's page is removed with the review; a PR's page stays with the PR. The run may
write only its page; it reads the diff with `gh` or `git` and never edits the clone.

A review's chat is told where its explainers and plans are: the review's PR explainer, and the `pr-explainer`,
`explainer` and `plan` files of the PR's card and of its linked issue (`cr --json board show <pr>`). It may read
their directories, so you can ask it about an explainer or the plan behind the change. A chat picks this up when it
starts (clear a chat for it to see one generated since).

The `diff` context type exists for routines like this one: offered on PR cards and on every review, a
GitHub PR's or a local virtual PR's.

## Prompt placeholders

`{{repo}} {{number}} {{url}} {{title}} {{head_ref}} {{base_ref}} {{stack}} {{worktree}} {{review_id}} {{plans_dir}} {{notes_root}} {{worktrees_root}}`.
`{{worktrees_root}}` is `~/.codereview/worktrees`, where the issue routines create their worktree (a shadow run gets its own, see [shadow evaluation](shadow-eval.md)).
`{{stack}}` lists a stacked PR's stack bottom first (`#11 feat-a (on main)`, one line per PR, this one
marked `(this PR)`); it is empty otherwise.
Unknown placeholders are left as written. Handler routines may add more.
