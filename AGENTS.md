# AGENTS.md

This file provides guidance to Codex (Codex.ai/code) when working with code in this repository.

## What this is

A Tauri v2 desktop app for reviewing code locally, GitHub-PR style. It diffs either a real
GitHub PR (via the `gh` CLI) or a "virtual PR" between two local branches, lets you leave inline
comments + a verdict (all autosaved to SQLite), then either **exports** the review as Markdown/JSON
or **publishes** it to GitHub. Read `README.md` for the feature tour (detail in `docs/features/`)
and `docs/adr/` for the design decisions.

## Commands

Use **pnpm** (the lockfile is committed). The Rust backend needs a stable Rust toolchain on `PATH`.

```bash
pnpm install
pnpm tauri dev                                   # launch the app with hot-reload (Vite + Rust)
pnpm tauri build                                 # release binary + macOS .app/.dmg under src-tauri/target/release/
pnpm build                                       # frontend only: tsc && vite build (fast TS-error check)
pnpm exec tsc --noEmit                           # typecheck the frontend without emitting
cargo clippy --manifest-path src-tauri/Cargo.toml
pnpm test                                        # frontend tests (vitest)
cargo test   --manifest-path src-tauri/Cargo.toml [test_name]   # Rust tests
```

There is **no JS linter/formatter configured**; `tsc`, `cargo clippy`, `pnpm test` and `cargo test`
are the automated checks (CI runs all four). The GitHub features require `gh`
authenticated (`gh auth login`); local virtual-PR review needs only `git`.

## Architecture

Frontend (React/TS, `src/`) talks to the Rust backend (`src-tauri/src/`) exclusively through Tauri
`invoke` calls. **`src/lib/api.ts` is the single typed boundary** — every backend command is wrapped
there, and it's the fastest way to see the full command surface. Tauri auto-converts JS camelCase
args ↔ Rust snake_case params, so `invoke("add_comment", { filePath })` maps to a `file_path` param.

**Data model (SQLite):** `repository → target → review → comment`, defined in
`src-tauri/src/db/migrations/0001_init.sql`. Key relationships:
- A **target** is the *thing being reviewed* — either `kind = 'github_pr'` or `kind = 'local'` (a
  virtual PR between two refs). It is **reused** across reviews: opening the same PR or same
  base/head pair finds-or-creates one target and refreshes its resolved SHAs
  (`get_or_create_*_target` in `commands/review.rs`).
- A **review** is the user-managed unit (body + verdict `event` + `status`). Many reviews can share
  one target. Everything **autosaves** — there is no save button; each comment/body/verdict edit
  hits the DB immediately, so closing and reopening reconstructs the review from `get_review`.
- Publishing never locks a review: each submission is a `review_publication` row and the comments
  it sent get `publication_id`. Sent comments are read-only (`ensure_comment_editable`), skipped by
  the next publish (`is_publishable`) and hidden in the diff, where the GitHub thread shows them.
  The review returns to an empty `draft` for the next round. Only `published_pending` locks it.

**Two diff sources, one code path:** `review_diff` branches on `target.kind` — GitHub PRs call
`gh pr diff`, local targets call `git diff`. Local diffs default to **three-dot** (`base...head`,
merge-base — GitHub PR semantics); the `three_dot` flag toggles to plain two-dot. See `git.rs::diff`.

**All git/GitHub access shells out to the `git` and `gh` CLIs** from Rust (`git.rs`, `gh.rs`) —
there is no git library and **no token is ever stored**; auth is entirely delegated to `gh`.

**All AI calls go through `ai::Harness`** (`src-tauri/src/ai/`) — chat, theme suggestions, session
summaries, routine runs and interactive-session argv. It is an object-safe, synchronous trait like
`provider.rs`; **profiles** select the harness (`ai::profiles`: routine profile, then feature profile
for chat / summaries / theme / sessions, then the default; `ai::harness_by_id()` is the registry,
Claude Code, opencode and Codex exist) and `ai/claude.rs` / `ai/opencode.rs` / `ai/codex.rs` are the
only places that build a `claude` / `opencode` / `codex` command line or parse its output. `Harness::models()` feeds the
profile editor's model picker (`ai_harness_models`, cached in `ai/models.rs`); opencode reports
usage per step, so `Harness::accumulates` + `RunAcc` fold the final text and usage over the stream.
Codex assigns its own session ids (`pins_session_id` false): `TurnResult.session_id` and
`Harness::session_of_line` carry the id back, and `"allow_full"` in the profile settings gates its no-sandbox mode.
Requests are neutral (`OneShot`, `ToolPolicy`, `Access`, `SessionMode`, `SystemPromptMode`) and
each harness translates them; `Caps` says what a harness supports and `ai::check_caps` refuses a
launch that exceeds them. Never shell out to `claude` from a feature: add a field to the request
type instead. Resolve the profile (`profiles::resolve_feature` / `resolve_routine`) rather than
calling `harness_for()`, which is only the run engine's default/fallback harness. Each run names its own harness (`Prepared.harness`; re-adoption reads `routine_run.harness`). Routines carry a
`kind` (`plain` / `system`), a neutral `access` and per-harness `harness_overrides`; the old
Claude columns on `routine` are written but no longer read (drop them in a later migration).
Chats pin `chat.profile_id`; a switch starts a new session and replays earlier messages once. Auth stays in the CLI, no token is stored. See
`docs/adr/0006-ai-harness-and-profiles.md`.

**Routine runs go through the run engine** (`src-tauri/src/run_engine/`, no Tauri import, a test
enforces it): FIFO queue under `routine_max_concurrency`, per-run directory with stdout/stderr
files (runs outlive the app), process groups, stop/timeout, tailing into numbered events, detach and
re-adopt. The host plugs in a `RunStore` and an `EventSink`; `routines/manager.rs` is the app's
adapter (SQLite store, Tauri events, handlers, notifications, usage log, and the preparation of a
run). Launch processes only through `Harness`; keep Tauri out of the engine.
Every stored run event keeps the raw line (`routine_run_event.json`, the source of truth) and a
harness-neutral `norm` (`{"v":1,"events":[..]}` of `ai::Event`: text, tool_call, tool_result, final,
other), written by `Harness::normalize`. The engine takes a run's status, text and usage from the
`Final` event; the transcript UI (`buildTranscript`) reads `norm` and falls back to the Claude
parser for rows without one. A new harness implements `normalize` and ships fixtures; unknown
lines map to `Other`, never fail.

**`cr worker`** (`src-tauri/src/worker/`, ADR 0007) is a daemon of the `cr` binary that exposes the local
harnesses over `/v1` HTTP+SSE (axum, behind the default `worker` cargo feature; the store, wire types,
workspace resolver, outbox and systemd helpers are plain Rust). It is a plain executor: it gets rendered
prompts and neutral options, runs them on the shared run engine (one `RunEngine` for all harnesses, each run naming its own, a
`WorkerStore` over the daemon's own SQLite, `WorkerSink` as the sink) and listens on a unix socket
or loopback only (SSH tunnel; no token). Workspaces come from the repo registry of the app DB
(`unknown_repo` otherwise; no auto-clone). Inside a remote run (`CODEREVIEW_REMOTE_RUN` set) `cr` writes
board/focus/notify as outbox ops and answers reads from `context.json`; see `worker/remote.rs` for the op
list. The worker DB has its own append-only migration list in `worker/store.rs`. A run row is `preparing` until its attachments are written (the engine ignores it), and `WorkerStore::prune` is time-based (14 days) so idempotency keys outlive a client outage. `http.rs::guard` holds the TCP browser defences (Origin, Host, JSON content type); workspace resolution is serialised and validates branches (`workspace.rs`). Keep the wire types
(`worker/request.rs`) and the endpoint list backward compatible within a `PROTOCOL`; bump it otherwise.
The run types the engine and harnesses share (`RunTag`, `RunUsage`, `now_stamp`) live in `run_usage.rs`,
not in the Tauri-bound `ai_usage.rs`.

**Remote hosts** (`src-tauri/src/remote/`, ADR 0008, `docs/features/remote-hosts.md`) are the app side of
`cr worker`: `host.rs` (the `host` table, an SSH alias + the daemon's endpoint), `tunnel.rs` (the system
`ssh -N -L`, health checks, backoff, the per-host `ConnState`; `HostSpec`/`Health` keep it testable with a fake
`ssh`), `http.rs`/`client.rs` (a blocking HTTP/SSE client of `/v1` over the tunnel's local end; errors are
`RemoteError` strings `<code>: <message>` with the API's codes plus `host_unreachable`, `protocol_mismatch`,
`host_disabled`), `harness.rs` (`RemoteHarness`, one-shots only; `for_host` caches one instance per host and
harness), `runtime.rs` (the global tunnels + cached `/v1/info`), `launch.rs` (the run request of a plain routine),
`mirror.rs` (follows a remote run into `routine_run` / `routine_run_event`, resuming `after_seq`; Tauri-free,
plugged in through `MirrorHooks`) and `outbox.rs` (applies the run's outbox ops once, `remote_applied_op`) and `sessions.rs` (the read-only sessions of every enabled host for the Sessions view, via `commands::hosts::list_remote_sessions`; kept out of `list_claude_sessions` so local counts and GC never see them; the UI is `SessionsView` with `lib/remoteSessions.ts`).
`routines/remote_run.rs` is the app's glue: a profile with a `host_id` makes `commands::routines::launch` take
`launch_remote` instead of the local engine, and every local-engine query ignores rows with a `host_id`. Local-only
work (chat, interactive sessions, system routines) calls `Resolved::ensure_local`; a new feature that cannot run
remotely must do the same. A harness' availability message comes from `Harness::unavailable_reason`. Tests use
`remote::test_server` (an in-process `cr worker` on a unix socket, a TCP `Proxy` that cuts connections, a fake `ssh`
script): never a real host.

**Comment anchoring contract** (the subtle cross-layer piece): a comment is identified by
`(file_path, side, line)` where `side ∈ {LEFT, RIGHT}`. This same triple is the bridge across three
places and must stay consistent:
1. `src/lib/diff.ts::indexFile` maps clicked diff lines ↔ `"SIDE:line"` keys (LEFT=old line,
   RIGHT=new line; multi-line ranges add `start_line`).
2. The DB `comment` row stores `side`/`line`/`start_line`/`diff_hunk`/`anchored_head_sha`.
3. `publish_review` translates those into the GitHub reviews API payload (`path`/`side`/`line`,
   plus `start_line`/`start_side` for ranges). The multi-line publish path is **not yet verified
   live**.

## Conventions & gotchas

- **Migrations are append-only.** `db/mod.rs` runs each script in the `MIGRATIONS` array past the
  stored `user_version` pragma. Never edit an already-applied migration — add a new
  `NNNN_*.sql` file and push it onto the `MIGRATIONS` slice.
- **Image diffs** (`src-tauri/src/image_diff/`, `docs/features/image-diffs.md`) are generated by a
  background job into `<db dir>/image_diffs/<db stem>/<review id>/`, not into the DB. The webview
  reads them through the private `crimg://` URI scheme registered in `lib.rs` (`store::resolve_asset`
  refuses anything but a `.png` inside that directory), so there is no asset-protocol scope to widen.
  The cache is removed in `delete_review_impl`; any new path that deletes reviews must go through it.
- **DB concurrency:** the backend holds a single `Mutex<Connection>` (`Db`); rusqlite is synchronous
  and this is a single-user desktop app. WAL is enabled. Don't add async DB access expecting a pool.
- **Errors:** commands return `AppResult<T>` (`error.rs`); the `AppError` variants serialize to the
  frontend as the rejected `invoke` value.
- **The DB lives in the OS app-data dir** (`com.codereview.app`), created in the Tauri `setup` hook
  in `lib.rs` — not in the project tree.
- **GUI-launch PATH:** packaged apps launched from Finder/Dock inherit launchd's minimal `PATH`, so
  Homebrew tools like `gh` (`/opt/homebrew/bin`) won't resolve. `path_env::ensure_login_path()` runs
  first in `run()` to recover the login-shell `PATH`. Keep new external-CLI calls working under this
  (they go through `git.rs`/`gh.rs`, which is why it's centralized there).
- **Git reads must be lock-free:** `run_git` sets `GIT_OPTIONAL_LOCKS=0`. Repo watchers
  (`watch.rs`) react to `.git` changes, so a `git status` that refreshes the index would retrigger
  itself in a loop. Spawn git through `run_git` (or set the same env).
- **GitHub sync is backend-scheduled** (`src-tauri/src/sync/`, ADR 0003): views don't poll. They
  send `sync_hint` and invalidate mirror-backed queries on `mirror-updated` (`src/lib/sync.ts`).
  Never invalidate the Review's live `["pr-meta"]`/`["pr-threads"]` queries from that event — they
  emit it themselves, so it would loop.

## Contributing

This is a solo/personal repo. **You do not need to open a pull request here — commit and push
directly to `main`.** No feature branch, no PR, no review gate required. (This overrides the
default branch-and-PR workflow from any global guidance.)
