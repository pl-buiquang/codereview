# Glossary

Glossary of domain terms used in this app.

## Claude sessions

- **Session** — one Claude Code conversation, identified by its `sessionId`. A session outlives
  the process that ran it and can be resumed later. The Sessions view shows one row per session.
- **Live session** — a session currently held by a running Claude Code process. Live sessions
  are either *interactive* (attached to a terminal) or *background* (no terminal; read-only here).
- **Session history** — sessions that are no longer live but were active in the last few days.
- **Pane** — the tmux pane hosting a live interactive session.
- **Terminal host** — the GUI terminal application that displays a pane or a shell
  (iTerm2, Ghostty, Terminal.app, Terminator).
- **Focus** — bring the terminal host forward on the exact tab and pane of a live session.
  Only possible when a terminal host is attached to the session's terminal.
- **Detached** — a live session whose tmux session has no attached terminal host; it can't be
  focused.
- **Tmux target** — the tmux session a new terminal is added to as a window: the currently
  attached one, a shared named session, or one session per repository. The terminal host only
  attaches tmux when nothing shows that session yet.

## AI harness

- **Harness** — a way of running an AI agent or model (Claude Code, opencode or Codex, or the
  remote wrapper of one of them). Implements the `Harness` trait; every AI feature of the app calls it
  instead of a CLI.
- **Capabilities (Caps)** — what a harness supports (sessions, resume, fork, tools, streaming,
  cost reporting, access levels). Lets callers refuse an unsupported combination up front.
- **One-shot** — a blocking, non-interactive run that returns a result and records its usage
  (chat turns, theme suggestions, session summaries).
- **Streaming run** — a detached run of a routine whose output goes to files and is tailed; it
  can outlive the app and be re-adopted.
- **Access** — the neutral permission level of a run: default, read-only, edit, full. A routine
  stores `read_only`, `edit` or `full`; each harness translates it. Harness-native details (Claude's
  permission mode, allowed tools, extra args, system prompt mode) live in the routine's
  `harness_overrides`, keyed by harness id, and a native permission mode wins over the access.
- **Profile** — a named configuration of a harness: harness id, model, harness-specific settings
  and an optional host. Never holds a secret. One profile is the **default**.
- **Profile resolution** — which profile a run uses: the routine's own profile, else the profile
  mapped to its feature (chat, summaries, theme, sessions), else the default profile. A launch can
  override the model only. With no usable profile it is Claude Code with the legacy model
  fallback (`CODEREVIEW_CHAT_MODEL`, `ANTHROPIC_DEFAULT_OPUS_MODEL`).
- **Feature profile** — the profile mapped to one of the features that are not routines: review
  chat, live session summaries, theme suggestions, interactive sessions.
- **Pinned profile** — the profile a review chat started its session with. Picking another one
  starts a new session and replays the earlier messages once.
- **Routine kind** — `plain` (editable, user routines plus babysit and the issue routines) or
  `system` (every routine with a Rust handler: focus, AI review layers, board overview, issue plan,
  image diff report). System routines run locally and only their profile, model, timeout and
  enabled flag are editable.
- **Launch guard** — a rule in `routines/guards.rs` that refuses a routine launch because of what
  else is running (today: one Babysit per PR stack). Checked by the launch command for local and
  remote runs; its reason is shown in the launch modal.
- **Run engine** — the Tauri-free queue / process / event machinery behind routine runs
  (`run_engine/`). The host supplies a `RunStore` (where runs and events live) and an `EventSink`
  (what happens on events and when a run finishes); the app and `cr worker` each plug in their own.
- **Remote agent daemon (`cr worker`)** — a long-lived process that exposes the local harnesses of its
  machine over `/v1` HTTP+SSE on a unix socket or loopback port (reached through an SSH tunnel). A plain
  executor with its own run store; it never sees routine definitions or prompt templates (ADR 0007).
- **Host** — a machine running `cr worker`, reached over an SSH tunnel the app opens (an SSH alias plus
  the daemon's endpoint). A profile with a host runs its harness there. Connection states: not connected,
  connecting, connected, unreachable, protocol mismatch.
- **Remote profile / remote run** — a profile with a host, and a plain routine run it starts: the host
  executes it, the app owns the row and the transcript (see Run mirror). System routines, review chats and
  interactive sessions never use a remote profile.
- **Run mirror** — the local copy of a remote run: its `routine_run` row (with `host_id` and
  `remote_run_id`) and its events, copied by sequence number and resumed after a dropped connection, an
  app restart or a run that ended while the app was closed. Not to be confused with the GitHub mirror below.
- **Remote session** — a live agent session on a host, listed read-only in Sessions from the daemon's
  `/v1/sessions` (host badge, copy-ssh action; identity is host + harness + session id). Not a remote run.
- **Outbox** — the structured, idempotent ops (`board_meta_add`, `focus_set`, `notify`, ...) that `cr`
  records inside a remote run instead of writing to a database; the client applies them when it
  mirrors the run and acknowledges them. Reads inside a remote run come from the run's context snapshot.

- **Shadow run / shadow evaluation** — a second run of a routine, with the same prompt, on another profile in
  a throwaway clone with its side effects recorded instead of executed; the evaluation compares it with the
  **primary** (the run whose output is actually used). See `docs/features/shadow-eval.md`.
- **Oracle** — one of the two reviewers of a shadow evaluation; it compares the outputs blind, as A and B.
- **Merger** — the oracle profile that unblinds A and B and writes the evaluation's summary.
- **Would-have-done log** — `would-have-done.jsonl`: the writes the shadow's stand-ins recorded instead of running.

## Reviews

- **Target** — the thing being reviewed: a GitHub PR, or a pair of local branches (a virtual
  PR). Many reviews can share one target. A target names *what* is reviewed, never *which
  commits*.
- **Review** — the user's unit of work on a target: comments, body and verdict. A published
  review is locked.
- **Pin** — the base and head commits a review was written against. It belongs to the review,
  not the target, so opening the same PR again never moves an older review.
  _Avoid_: target SHA
- **Live head** — the current head of the target: the PR's head on GitHub, or the local branch
  tip. When it differs from a review's pin, the review shows "N new commits".
- **Update review** — move a draft review's pin to the live head and re-anchor its comments.
  Comments that can't follow are marked outdated. Published reviews never move.

## Sync

- **Mirror** — the app's local copy of GitHub facts (PRs, issues, users). It is disposable: it
  holds no user decisions and can be wiped and rebuilt from GitHub. Inbox, Board and Review
  read the mirror and keep only their own state.
- **Sync** — bring the mirror up to date. *Light* sync checks cheaply what changed and
  fetches only that; it runs automatically. A sync the user asks for is always fresh for
  everything on screen. *Full* sync ignores what it thinks is fresh and refetches everything.
  _Avoid_: refresh
- **Discovery** — finding PRs and issues the mirror doesn't know yet (review requests,
  mentions, team requests, newly authored PRs). Part of every sync the user asks for; otherwise
  it runs on its own slower schedule while the app is visible.
  _Avoid_: inbox refresh
- **Reset mirror** — wipe the mirror and let it rebuild. Never touches user state.
- **Fetch** — download a repository's remote branches (`git fetch`). Always explicit or
  opt-in, never a side effect of looking at a view.
  _Avoid_: refresh, sync
- **Reload** — re-read local git or disk state. No network.
  _Avoid_: refresh
- **Registered repository** — a repository the user added or linked. Only registered
  repositories appear in the Repositories view and on the Board.
- **Auto-added repository** — a repository the app knows about only because a mirrored PR or
  issue lives there (e.g. a review request from an unrelated repo). Hidden, and forgotten when
  nothing refers to it any more.
- **Watcher** — live tracking of a local clone's branches and HEAD, active only while a view
  that needs it is open. Unwatched repositories reload when a view opens or the window
  regains focus.

## Inbox

- **Inbox** — the triage queue for new GitHub items that need the user's attention (review
  requested, mentioned, assigned, a team's review requested, an issue they opened). It finds
  things; the Board is where tracked work is monitored.
- **Inbox entry** — the user's triage decision about one issue or PR. It is in exactly one state:
  **New** (untriaged), **Tracked** (put on the Board; out of the queue) or **Archived**.
  Not to be confused with an *activity event* (see below).
- **New** — the Inbox tab listing untriaged entries, most recently updated first. The user's own
  PRs never appear (they are tracked automatically); their own issues do.
- **Archive** — the Inbox tab listing everything triaged: entries archived by hand
  (*dismissed*), that closed or merged on GitHub (*closed*), or whose Board card was discarded
  (*discarded*), plus Tracked ones. Searchable, never capped. Distinct from the Board Done
  lane, which is derived from GitHub state.
  _Avoid_: untrack (it means archive; Track always means the Board)
- **Track** — put an item on the Board. Also what *Open as review* does. The entry leaves New.
- **Reason** — why GitHub surfaced an item: `assigned`, `direct_review`, `mention`, `team_review`
  or `author`. An archived entry returns to New only when it gains a reason it didn't have, or
  one that lapsed and came back (re-requested as reviewer). A reason lapses only when its own search
  fetched every match without it; a search that failed or hit its result cap proves nothing. Activity
  on the item never brings it back.
- **Stale** — a New entry whose every reason was missing from its search's last complete run (the
  review request was withdrawn, the user was unassigned). It stays in New, marked, until triaged.
- **Bot** — an item authored by a GitHub Bot account, or by a login in the Settings bot list.
  A filter on the Inbox, not a tab.
- **Activity event** _(future)_ — something that happened on a tracked item (CI changed, a
  comment thread opened or updated). Separate from an inbox entry's state, with its own
  seen/unseen flag, and shown in its own Inbox view. Not built yet.

## Board

- **Card session** — a live session that belongs to a PR card: either recorded on the card as a
  `claude_session` (or, for another harness, `ai_session`) metadata item, or running in a checkout of the card's head branch.
- **Chat worktree** — the checkout of a PR's head branch the app uses for chat and editing
  (an existing worktree on that branch, or one it creates). Looked up again on every chat turn:
  whichever checkout holds the branch now wins, including the main checkout (the chat shows a
  banner then). Moving to a different checkout starts a fresh Claude session. Deleting a review
  or clearing a chat never removes its worktree, since it may be shared with a Claude session.

## Worktrees

- **Worktree janitor** — scans every linked worktree of every repo with a local clone, only
  on demand from the Worktrees view. Scan is a dry run (it only fetches); Clean up applies the
  actions. It removes a worktree only when it is provably safe:
  - it is not the main checkout, not locked, and not used by a live Claude session, a tmux pane,
    or a local-diff chat;
  - `git status` is clean;
  - its commits exist elsewhere: the PR is merged or closed and HEAD is in the PR's final head
    (same commit, an ancestor, or patch-equal), or HEAD is already in trunk, or a detached HEAD
    is on a remote branch.

  Removal never uses `--force`. The local branch is deleted only in the PR case. Clean up
  fast-forwards clean worktrees that are only behind origin. When origin was rewritten (for
  example GitHub rebased a stack) and the local tip had been pushed before (it appears in the
  remote-tracking reflog), Clean up runs `git reset --keep @{u}`. Everything else is flagged
  in the Worktrees view, where each row can also open a terminal (tmux window), VSCode, or be
  removed.
