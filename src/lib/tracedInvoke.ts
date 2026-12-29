import { invoke as rawInvoke, type InvokeArgs, type InvokeOptions } from "@tauri-apps/api/core";
import { activityArgs, activityEnabled, track } from "./activity";
import { brief, log, logEnabled } from "./log";

/** Commands that must not trace themselves: the Settings log viewer polls them. */
const UNTRACED = new Set([
  "read_app_log",
  "log_path",
  "frontend_log",
  "get_log_level",
  "activity_record",
  "activity_status",
]);

/**
 * User-initiated actions that change state (local DB, git, GitHub, agents): logged at info.
 * Everything else — reads, polling, autosaves, UI prefs — stays at debug, so a new command is
 * quiet by default.
 */
export const MAJOR_ACTIONS = new Set([
  // repositories
  "add_repository",
  "remove_repository",
  "link_local_path",
  "auto_link_repos",
  "set_repository_friendly_name",
  "add_repository_tag",
  "remove_repository_tag",
  // reviews and comments
  "create_review",
  "new_review_on_target",
  "create_review_for_pr",
  "delete_review",
  "delete_reviews",
  "refresh_review",
  "update_review_pin",
  "reanchor_comments",
  "import_review",
  "export_review",
  "export_vscode_review",
  "add_comment",
  "add_file_comment",
  "add_file_view_comment",
  "delete_comment",
  "set_comment_resolved",
  "set_comment_publish",
  "add_draft_reply",
  "delete_draft_reply",
  "publish_draft_reply",
  "publish_draft_replies",
  "publish_review",
  "publish_review_pending",
  "submit_pending_review",
  "discard_pending_review",
  "set_comment_reaction",
  "set_comment_tag",
  "set_file_viewed",
  "import_comments",
  "new_review_since",
  // AI
  "generate_focus",
  "clear_focus",
  "set_focus_plan",
  "run_ai_review",
  "my_voice_rewrite",
  "chat_send",
  "chat_clear",
  "board_overview_generate",
  "generate_live_session_summary",
  "explainer_run",
  "image_diff_generate",
  "prompt_set",
  "cr_reinstall",
  "prompt_reset",
  // GitHub
  "set_pr_draft",
  "update_pr_branch",
  "set_pr_auto_merge",
  "reply_to_thread",
  "set_pr_thread_resolved",
  "approve_pr",
  "approve_merge_review",
  "reopen_pr",
  "set_pr_label",
  "set_pr_reviewer",
  "reply_to_discussion",
  "rerun_ci_job",
  "rerun_ci_runs",
  // inbox and board
  "engage_item",
  "unengage_item",
  "untrack_item",
  "retrack_item",
  "archive_item",
  "forget_item",
  "restore_item",
  "mark_item_viewed",
  "mark_item_unread",
  "set_conversation_pinned",
  "set_conversation_seen",
  "open_pr_review",
  "board_track",
  "board_track_pr",
  "board_discard",
  "board_pr_set_auto_merge",
  "board_pr_squash_merge",
  "board_pr_set_draft",
  "board_pr_update_branch",
  "board_pr_rerun_ci",
  "board_link_pr",
  "board_unlink",
  "board_archive_done",
  "board_open_review",
  "board_open_vscode",
  "board_open_shell",
  "board_open_agent",
  "board_open_issue_agent",
  "board_stack_rebase",
  "board_meta_add",
  "board_meta_delete",
  "board_meta_update",
  "board_meta_set_artifact_sync",
  "board_meta_push_artifact",
  "gh_artifacts_settings_set",
  "explainer_publish",
  // agent sessions, worktrees, terminals
  "review_open_agent",
  "resume_claude_session",
  "stop_claude_session",
  "focus_claude_session",
  "routine_launch",
  "routine_run_stop",
  "routine_run_relaunch",
  "routine_save",
  "routine_delete",
  "worktree_gc_run",
  "worktree_sync",
  "worktree_open_terminal",
  "checkout_open_claude",
  "ensure_chat_worktree",
  "remove_worktree",
  "prune_worktrees",
  "open_in_vscode",
  // sync
  "sync_now",
  "reset_mirror",
  "fetch_repo",
  // git
  "delete_gone_branches",
  "git_checkout_branch",
  "git_checkout_remote_branch",
  "git_checkout_detached",
  "git_create_branch",
  "git_delete_branch",
  "git_rename_branch",
  "git_create_tag",
  "git_delete_tag",
  "git_stage",
  "git_unstage",
  "git_discard",
  "git_commit",
  "git_pull",
  "git_push",
  "git_stash_push",
  "git_stash_apply",
  "git_stash_pop",
  "git_stash_drop",
]);

const inFlight = new Map<number, string>();
let nextCallId = 0;

/** Commands awaiting their backend reply, oldest first. */
export function inFlightCommands(): string[] {
  return [...inFlight.values()];
}

/** Drop-in for `@tauri-apps/api/core::invoke` that logs every backend call: major actions at
 *  info (command and args), the outcome and duration of every call at debug, failures at warn. */
export async function invoke<T>(cmd: string, args?: InvokeArgs, options?: InvokeOptions): Promise<T> {
  const call = () => (options ? rawInvoke<T>(cmd, args, options) : args === undefined ? rawInvoke<T>(cmd) : rawInvoke<T>(cmd, args));
  if (UNTRACED.has(cmd)) return call();
  const major = MAJOR_ACTIONS.has(cmd);
  const tracked = major && activityEnabled();
  if (!tracked && !logEnabled("warn")) return call();
  const traceCall = logEnabled(major ? "info" : "debug");
  const traceResult = logEnabled("debug");
  const started = performance.now();
  const callId = nextCallId++;
  if (traceResult) inFlight.set(callId, cmd);
  if (traceCall) {
    const line = `→ ${cmd} ${args === undefined ? "" : brief(args)}`;
    if (major) log.info("invoke", line);
    else log.debug("invoke", line);
  }
  try {
    const result = await call();
    const ms = Math.round(performance.now() - started);
    if (traceResult) log.debug("invoke", `← ${cmd} ok in ${ms}ms`);
    if (tracked) track("action", { cmd, ok: true, ms, args: activityArgs(args) });
    return result;
  } catch (e) {
    const ms = Math.round(performance.now() - started);
    log.warn("invoke", `← ${cmd} FAILED in ${ms}ms: ${brief(e)}`);
    if (tracked) track("action", { cmd, ok: false, ms, error: brief(e, 200), args: activityArgs(args) });
    throw e;
  } finally {
    inFlight.delete(callId);
  }
}
