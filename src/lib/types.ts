import type { CommentTag } from "./commentTag";

export interface Repository {
  id: number;
  local_path: string | null;
  remote_owner: string | null;
  remote_name: string | null;
  default_branch: string | null;
  added_at: string;
  friendly_name: string | null;
  /** NULL for a repo the GitHub mirror auto-added (never listed). */
  registered_at: string | null;
  /** Discovery searches its open PRs for the Inbox's unrequested items. */
  watch_open_prs: boolean;
  tags: string[];
}

export interface Branch {
  name: string;
  is_remote: boolean;
  sha: string;
}

export type ReviewEvent = "comment" | "approve" | "request_changes";
export type Side = "LEFT" | "RIGHT";
/** A declaration found by the diff view's go-to-definition (`find_definition`). */
export interface DefinitionHit {
  path: string;
  /** 1-based line of the declaration. */
  line: number;
  /** `class`, `method`, ... (`declaration` when only a regex matched). */
  kind: string;
  /** ~20 source lines starting at `line`. */
  snippet: string;
}
export type AiReviewLayer = "explain" | "normal" | "advanced";
export interface AiReviewUpdated {
  review_id: number;
  layer: AiReviewLayer;
  status: "running" | "done" | "failed";
  error: string | null;
  summary: string | null;
}

export type ImageDiffState = "none" | "running" | "ready" | "stale" | "interrupted" | "failed";
export interface ImageDiffStatus {
  state: ImageDiffState;
  done: number;
  total: number;
  error: string | null;
  generated_at: string | null;
  /** Started without a click. */
  auto: boolean;
  /** The pin the cache was generated for. */
  base_sha: string | null;
  head_sha: string | null;
  /** An AI report was written for these image diffs. */
  has_report: boolean;
  report_running: boolean;
}
export type ImageDiffReportKind = "layout" | "text" | "color" | "content" | "noise";
export interface ImageDiffFinding {
  /** Its crops are `report/<n>-{before,after,diff}.png`. */
  n: number;
  file: string;
  file_index: number;
  /** x, y, w, h in the compared image. */
  bbox: [number, number, number, number];
  region_ids: number[];
  title: string;
  description: string;
  kind: ImageDiffReportKind;
}
export interface ImageDiffReport {
  summary: string;
  generated_at: string;
  findings: ImageDiffFinding[];
  /** Findings left out because they named an unknown file or no compared pair. */
  dropped: number;
}
export interface ImageDiffReportUpdated {
  review_id: number;
  status: "running" | "done" | "failed";
  error: string | null;
}
/** A routine-generated explainer page of a review (its PR's, or its own for a local review). */
export interface ExplainerStatus {
  state: "none" | "running" | "ready" | "stale";
  generated_at: string | null;
  path: string | null;
  /** Path under the explainers root, for `crexp://`. */
  rel: string | null;
}
export interface ExplainerUpdated {
  kind: "pr" | "plan";
  review_id: number | null;
  card_id: string | null;
  status: "running" | "done" | "failed";
  error: string | null;
  path: string | null;
}
export type ImageChange = "added" | "deleted" | "modified" | "renamed";
export interface ImageDiffDim {
  width: number;
  height: number;
}
export interface ImageDiffRegion {
  id: number;
  x: number;
  y: number;
  w: number;
  h: number;
  changed_px: number;
}
export interface ImageDiffFile {
  /** The cache subdirectory is `f<index>`. */
  index: number;
  path: string;
  old_path: string | null;
  change: ImageChange;
  before: ImageDiffDim | null;
  after: ImageDiffDim | null;
  /** Real differences; anti-aliasing is counted apart. */
  mismatch_px: number;
  aa_px: number;
  diff_pct: number;
  regions: ImageDiffRegion[];
  other_regions: number;
  /** Why there is no diff for this file. */
  skipped: string | null;
}
export interface ImageDiffManifest {
  version: number;
  review_id: number;
  pin: string;
  base_sha: string | null;
  head_sha: string | null;
  generated_at: string;
  /** Images wider than this have `preview-*.png` next to the full-size ones. */
  preview_width: number;
  auto: boolean;
  files: ImageDiffFile[];
}
export interface ImageDiffUpdated {
  review_id: number;
  state: "running" | "ready" | "failed" | "none";
  done: number;
  total: number;
  error: string | null;
  auto: boolean;
}

export type UsageRange = "today" | "7d" | "30d" | "all";

export interface UsageTotals {
  runs: number;
  errors: number;
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  cache_creation_tokens: number;
  cost_usd: number;
  duration_ms: number;
}

export interface FeatureUsage extends UsageTotals {
  feature: string;
  variant: string | null;
}

export interface ModelUsageRow extends UsageTotals {
  model: string;
}

export interface AiUsageSummary {
  totals: UsageTotals;
  by_feature: FeatureUsage[];
  by_model: ModelUsageRow[];
}

/** Terminal sessions priced by the SessionEnd hook; `runs` counts sessions. */
export interface SessionUsageSummary {
  totals: UsageTotals;
  main_usd: number;
  subagents_usd: number;
  by_model: ModelUsageRow[];
}

export interface AiRun {
  id: number;
  started_at: string;
  duration_ms: number;
  feature: string;
  variant: string | null;
  /** Set only while the review still exists. */
  review_id: number | null;
  label: string;
  requested_model: string;
  models: string[];
  status: "ok" | "error";
  error: string | null;
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  cache_creation_tokens: number;
  cost_usd: number;
  repo: string | null;
  pr_number: number | null;
  target_title: string | null;
  base_ref: string | null;
  head_ref: string | null;
  /** Id of the harness that ran it. */
  harness: string;
  /** Name of the remote host that ran it; null for this machine. */
  host: string | null;
}

export interface Target {
  id: number;
  repo_id: number;
  kind: "github_pr" | "local";
  github_pr_number: number | null;
  /** Node id of the mirrored PR, when the mirror has it. */
  gh_pr_id: string | null;
  title: string;
  base_ref: string;
  head_ref: string;
  three_dot: boolean;
  created_at: string;
  /** The GitHub PR target a routine's virtual PR fixes: its branch, worktree and push target. */
  source_target_id: number | null;
  is_mine: boolean | null;
}

export interface Review {
  id: number;
  target_id: number;
  body: string;
  event: ReviewEvent | null;
  status: "draft" | "published_pending" | "published";
  /** The pin: the merge-base (or two-dot base tip) and head this review was written against. */
  base_sha: string | null;
  head_sha: string | null;
  /** Set on a "changes since" review: the earlier pin its diff starts from (null = the whole PR). */
  since_base_sha: string | null;
  since_head_sha: string | null;
  published_at: string | null;
  github_review_id: number | null;
  last_exported_at: string | null;
  created_at: string;
  updated_at: string;
  sidebar_collapsed: boolean;
  chat_collapsed: boolean;
  pr_details_collapsed: boolean;
  left_panel_width: number;
  right_panel_width: number;
  /** The routine run that produced this review, for resuming its session. */
  routine_run_id: number | null;
}

export interface Comment {
  id: number;
  review_id: number;
  file_path: string;
  subject_type: "line" | "file";
  origin: "diff" | "file_view";
  side: Side;
  line: number;
  start_line: number | null;
  diff_hunk: string | null;
  body: string;
  parent_id: number | null;
  anchored_head_sha: string | null;
  anchored_base_sha: string | null;
  github_comment_id: number | null;
  resolved_at: string | null;
  /** databaseId of the GitHub thread's root comment this draft reply targets. */
  github_thread_root_id: number | null;
  /** `ai`/`ai:*`/`local`/none. Tagged comments are never published and don't pin a
   *  focus-hidden hunk/file visible. Editing an AI comment clears the tag. */
  tag: CommentTag | null;
  /** Publish override: null follows the tag (untagged published, AI not); true publishes an
   *  AI comment, false keeps an untagged one local. A `local` tag always wins. */
  publish: boolean | null;
  publication_id: number | null;
  created_at: string;
  updated_at: string;
}

export interface PublishDraftRepliesResult {
  published: number;
  failed: number;
  errors: string[];
}

export interface ReviewDetail {
  review: Review;
  target: Target;
  local_path: string | null;
  remote_owner: string | null;
  remote_name: string | null;
  friendly_name: string | null;
  comments: Comment[];
  viewed_files: string[];
}

export interface ReviewSummary {
  review: Review;
  target: Target;
  repo_id: number;
  repo_label: string;
  /** `owner/name` on GitHub, when known (a friendly name only changes `repo_label`). */
  repo_remote: string | null;
  comment_count: number;
}

export interface ChatMessage {
  id: number;
  chat_id: number;
  role: "user" | "assistant";
  content: string;
  input_tokens: number | null;
  output_tokens: number | null;
  cost_usd: number | null;
  skills: string[];
  created_at: string;
}

export interface ChatTurnResult {
  text: string;
  input_tokens: number;
  output_tokens: number;
  cost_usd: number;
  skills: string[];
}

export type WorkspaceChatScope = "board" | "inbox_new" | "inbox_conversations";

export interface SnapshotRef {
  key: string;
  kind: "pr" | "issue" | "thread" | "discussion";
  ref: string;
  title: string;
  url: string;
  selected?: boolean;
  detail?: string | null;
}

export interface WorkspaceSnapshot {
  state: Record<string, unknown>;
  filtersText: string;
  refs: SnapshotRef[];
  total: number;
  hash: string;
}

export interface WorkspaceChat {
  id: number;
  scope: WorkspaceChatScope;
  title: string | null;
  snapshot: WorkspaceSnapshot;
  snapshot_hash: string;
  item_count: number;
  message_count: number;
  created_at: string;
  updated_at: string;
}

export interface PrSummary {
  number: number;
  title: string;
  author: { login: string | null } | null;
  headRefName: string;
  baseRefName: string;
  createdAt: string;
  url: string;
}

export interface ToolEnv {
  git: string | null;
  gh: string | null;
  gh_authed: boolean;
  claude: string | null;
  opencode: string | null;
  codex: string | null;
  /** The user's `my-voice` Claude skill directory, when installed (not shipped with the app). */
  my_voice_skill: string | null;
}

// --- Settings → CLI ---

export interface CrBinary {
  path: string;
  version: string | null;
}

/** `cr info --json` of the installed cr (null when it predates `cr info`). */
export interface CrInfo {
  version: string;
  build: "debug" | "release";
  db: string;
  db_source: "--db" | "CODEREVIEW_DB" | "default";
  db_exists: boolean;
}

export interface CliStatus {
  app_version: string;
  debug_build: boolean;
  sidecar: CrBinary | null;
  installed: CrBinary | null;
  installed_info: CrInfo | null;
  install_dest: string | null;
  app_db: string;
  env_db: string | null;
}

export interface MyVoiceResult {
  comment: Comment;
  /** The skill's Changes list; may be empty. */
  changes: string;
}

// --- GitHub PR metadata (review header; read-only, ephemeral) ---

export interface PrActor {
  login: string | null;
  avatarUrl: string | null;
  /** GraphQL __typename (User | Bot | …); only on thread / discussion authors. */
  __typename?: string | null;
}

export interface PrLabel {
  name: string;
  color: string; // hex without '#'
}

export interface PrReviewer {
  author: PrActor | null;
  state: string; // APPROVED | CHANGES_REQUESTED | COMMENTED | DISMISSED | PENDING
}

/** A pending review request: a user, or a team (`login` = its slug). */
export interface PrReviewRequest {
  login: string;
  avatarUrl: string | null;
  isTeam: boolean;
}

export interface PrCheck {
  name: string;
  state: string | null; // conclusion/status or StatusContext.state
  url: string | null;
}

export interface StackNeighbor {
  number: number;
  title: string;
  isDraft: boolean;
}

export interface StackNeighbors {
  prev: StackNeighbor | null;
  next: StackNeighbor | null;
}

export interface PrMeta {
  number: number;
  title: string;
  url: string;
  body: string; // Markdown source
  /** Asset uuid → signed image URL (SSO orgs); live fetch only. */
  bodyImages: Record<string, string>;
  state: string; // OPEN | CLOSED | MERGED
  isDraft: boolean;
  headRefOid: string | null;
  mergeable: string | null; // MERGEABLE | CONFLICTING | UNKNOWN
  mergeStateStatus: string | null; // BEHIND | CLEAN | DIRTY | BLOCKED | ...
  viewerCanUpdateBranch: boolean;
  reviewDecision: string | null; // APPROVED | CHANGES_REQUESTED | REVIEW_REQUIRED | null
  autoMerge: { mergeMethod: string | null; enabledBy: PrActor | null } | null;
  additions: number;
  deletions: number;
  changedFiles: number;
  author: PrActor | null;
  labels: PrLabel[];
  reviews: PrReviewer[];
  /** Live fetch only; empty in the mirrored placeholder. */
  reviewRequests: PrReviewRequest[];
  ciState: string | null;
  checks: PrCheck[];
  /** Set only when the base isn't the repo's default branch (stacked PR); live fetch only. */
  base: PrBase | null;
  /** When the PR was opened; null until the mirror row is re-synced. */
  createdAt: string | null;
  /** Head commit's `committedDate` (moves on rebase); live fetch only. */
  lastCommitAt: string | null;
  /** Latest conversation comment or submitted review; live fetch only. */
  lastComment: { at: string; author: PrActor | null } | null;
}

export interface PrBase {
  refName: string;
  oid: string | null;
  /** The PR whose head is the base branch, if any. */
  pr: { number: number; title: string; url: string; state: string } | null;
}

export interface CiAnnotation {
  path: string | null;
  message: string;
}

export interface CiCheck {
  name: string;
  nodeId: string | null;
  jobId: number | null; // Actions job id; null for app checks / commit statuses
  runId: number | null;
  workflow: string | null;
  state: string | null;
  bucket: "failed" | "pending" | "passed";
  url: string | null;
  required: boolean;
  durationSecs: number | null;
  annotations: CiAnnotation[];
}

/** Per-check detail of a PR's head commit (the CI badge popover). Failed first. */
export interface PrChecks {
  state: string | null;
  prUrl: string;
  checks: CiCheck[];
}

// --- GitHub PR review threads (read-only, ephemeral; not persisted) ---

/** GitHub's fixed set of reactions (GraphQL `ReactionContent`). */
export type ReactionContent =
  | "THUMBS_UP"
  | "THUMBS_DOWN"
  | "LAUGH"
  | "HOORAY"
  | "CONFUSED"
  | "HEART"
  | "ROCKET"
  | "EYES";

export interface ReactionGroup {
  content: ReactionContent;
  count: number;
  viewerHasReacted: boolean;
}

export interface PrThreadComment {
  id: string;
  databaseId: number | null;
  author: PrActor | null;
  body: string; // Markdown source
  createdAt: string;
  url: string;
  diffHunk: string | null;
  outdated: boolean;
  reactions?: ReactionGroup[];
}

/** Which PR a GitHub thread belongs to — needed by thread mutations and for
 *  invalidating the ["pr-threads", owner, name, number] query. */
export interface PrThreadCtx {
  owner: string;
  name: string;
  number: number;
}

export interface PrThread {
  id: string;
  isResolved: boolean;
  isOutdated: boolean;
  isCollapsed: boolean;
  path: string | null;
  line: number | null;
  startLine: number | null;
  originalLine: number | null;
  diffSide: string | null; // LEFT | RIGHT
  startDiffSide: string | null;
  subjectType: string | null; // LINE | FILE
  comments: PrThreadComment[];
}

// --- GitHub inbox ---

export type ItemReasonKind =
  | "assigned"
  | "mention"
  | "direct_review"
  | "team_review"
  | "author"
  | "watch";

export interface ItemReason {
  reason: ItemReasonKind;
  detail: string;
}

/** Triage state of an inbox entry (`state` on the item is GitHub's). */
export type InboxState = "new" | "tracked" | "archived";
export type ArchiveCause = "dismissed" | "closed" | "discarded";

/** One inbox item (PR or issue): an inbox entry joined with its mirrored
 *  facts, flattened with its `reasons`. */
export interface InboxItem {
  id: string;
  type: "pr" | "issue";
  number: number;
  repo: string; // "owner/name"
  title: string;
  url: string;
  author_login: string | null;
  author_avatar: string | null;
  state: string | null;
  is_draft: boolean;
  body: string | null;
  latest_comment: string | null;
  latest_actor: string | null;
  updated_at: string;
  files_changed: number | null;
  additions: number | null;
  deletions: number | null;
  ci_state: string | null;
  review_decision: string | null;
  inbox_state: InboxState;
  archive_cause: ArchiveCause | null;
  /** When it last changed inbox state. */
  state_at: string;
  /** GitHub reports the author as a Bot. */
  author_is_bot: boolean;
  /** A New item whose every reason was missing from its search's last complete run. */
  stale: boolean;
  /** Only in the inbox because its repo is watched: nobody requested you on it. */
  unrequested: boolean;
  /** When it was marked read or triaged; a New item without it is unread and counts in the badge. */
  viewed_at: string | null;
  /** Archived and forgotten: a new reason doesn't bring it back to New. */
  forgotten_at: string | null;
  first_seen_at: string;
  last_refreshed: string;
  artifact_count?: number;
  reasons: ItemReason[];
}

export type SyncScope = "inbox" | "board" | "all";
/** light: probe + changed only; forced: a Sync click; full: refetch everything. */
export type SyncMode = "light" | "forced" | "full";
export type AutoSync = "off" | "on_focus" | "periodic";

export interface SyncReport {
  discovered: boolean;
  viewerLogin: string;
  itemCount: number;
  cardCount: number;
  closedCount: number;
  autoTracked: number;
  probed: number;
  changed: number;
  threads: number;
  files: number;
  durationMs: number;
}

export interface SyncStatus {
  running: SyncScope[];
  discovering: boolean;
  full: boolean;
  lastDiscoveryAt: string | null;
  lastInboxAt: string | null;
  lastBoardAt: string | null;
  lastError: string | null;
  lastErrorAt: string | null;
}

export interface MonitorAction {
  card_id: string;
  repo: string;
  number: number;
  kind: "updated" | "reran" | "gave_up" | "error";
  detail: string;
}

export interface MonitorLogEntry {
  id: number;
  at: string;
  card_id: string;
  repo: string;
  number: number;
  kind: MonitorAction["kind"];
  detail: string;
}

export interface BoardMonitorPayload {
  actions: MonitorAction[];
  error: string | null;
  /** The last watched PR is gone or given up on: the monitor turns itself off. */
  idle?: boolean;
}

export interface MirrorUpdatedPayload {
  scopes: SyncScope[];
  ids: string[];
}

/** A review's pin compared with its target's live head. */
/** Preview of a "changes since" review: its diff and the commits it would pin. */
export interface QuickInterdiff extends InterdiffMeta {
  diff: string;
  baseSha: string;
  headSha: string;
}

/** How a "changes since" review's diff was derived. */
export interface InterdiffMeta {
  /** The PR's merge-base moved since the earlier pin. */
  rebased: boolean;
  /** The rebase could not be replayed cleanly (or no clone): the diff may be inexact. */
  approximate: boolean;
}

export interface FreshnessResult {
  moved: boolean;
  pinnedHeadSha: string | null;
  liveHeadSha: string | null;
  liveBaseSha: string | null;
  /** Commits on the live head the pinned head lacks; local targets only. */
  newCommits: number | null;
}

export interface UpdateReviewResult {
  moved: boolean;
  reanchor: ReanchorResult;
}

export interface ReanchorResult {
  reanchored: number;
  lost: number;
  skippedNoChange: number;
  relocated: number;
}

export interface ImportCommentsResult {
  imported: number;
  skipped: number;
  reanchor: ReanchorResult | null;
  reanchorError: string | null;
}

export interface InboxMeta {
  lastRefreshAt: string | null;
  viewerLogin: string | null;
}

export type WorktreeSource = "claude" | "codex" | "codereview" | "manual";

export interface WorktreeInfo {
  path: string;
  display_path: string;
  head_sha: string;
  branch: string | null;
  is_main: boolean;
  is_prunable: boolean;
  prunable_reason: string | null;
  is_locked: boolean;
  source: WorktreeSource;
}

// Git graph (spec 22)
export type GraphScope = "all" | "local" | "tracked";

export type WipKind = "staged" | "unstaged" | "untracked";

export type RefKind = "local" | "remote" | "tag";

export type ChangeStatus = "A" | "M" | "D" | "R" | "C" | "T";

export interface GraphCommit {
  sha: string;
  parents: string[];
  subject: string;
  body_preview: string;
  author_name: string;
  author_email: string;
  author_time: number;
  committer_time: number;
}

export interface BlameCommit {
  sha: string;
  author_name: string;
  author_email: string;
  author_time: number;
  summary: string;
  path: string;
  pr_number: number | null;
}

export interface BlameRun {
  start_line: number;
  count: number;
  sha: string;
}

export interface BlameResult {
  commits: BlameCommit[];
  runs: BlameRun[];
}

export interface FileHistoryEntry {
  commit: GraphCommit;
  path: string;
  pr_number: number | null;
}

export interface RefInfo {
  name: string;
  kind: RefKind;
  sha: string;
  is_head: boolean;
  /** Unix seconds: tip commit date, or tagger date for annotated tags. */
  updated_at: number;
}

export interface DeleteGoneOutcome {
  deleted: string[];
  failed: { name: string; error: string }[];
}

export interface ChangedFile {
  path: string;
  old_path: string | null;
  status: ChangeStatus;
  additions: number | null;
  deletions: number | null;
}

export interface CommitDetail {
  sha: string;
  parents: string[];
  subject: string;
  body: string;
  author_name: string;
  author_email: string;
  author_time: number;
  committer_name: string;
  committer_email: string;
  committer_time: number;
  files: ChangedFile[];
}

export interface WipStatus {
  head_sha: string;
  staged: ChangedFile[];
  unstaged: ChangedFile[];
  untracked: string[];
}

export interface StashEntry {
  /** Position in `git stash list`, the N of `stash@{N}`. */
  index: number;
  sha: string;
  message: string;
  /** Unix seconds. */
  created_at: number;
}

// --- Focus review (spec 10) ---

export type FocusLevel = "off" | "thorough" | "focus" | "critical";
export type FocusTier = "trivial" | "skim" | "review" | "critical";
export type FocusOverride = "show" | "hide";

export interface Focus {
  id: number;
  review_id: number;
  head_sha: string | null;
  base_sha: string | null;
  level: FocusLevel;
  summary: string | null;
  model: string | null;
  status: "generating" | "ready" | "failed";
  error: string | null;
  planned_at: string | null;
  created_at: string;
}

export interface FocusEntry {
  hunk_id: string;
  file_path: string;
  old_start: number;
  new_start: number;
  /** Empty for a whole-file pseudo-hunk (rename-only, binary, mode change). */
  header: string;
  additions: number;
  deletions: number;
  tier: FocusTier;
  source: "rule" | "ai" | "default" | null;
  reason: string | null;
  override: FocusOverride | null;
  is_new: boolean;
}

export interface FocusView {
  focus: Focus;
  stale: boolean;
  hunks: FocusEntry[];
  file_overrides: { file_path: string; override: FocusOverride }[];
}

// Kanban board (work tracker)

export type BoardLane = "backlog" | "in_progress" | "submitted" | "reviews" | "done";

export type BoardMetaKind = "file" | "link" | "note" | "claude_session" | "ai_session";

export interface BoardMeta {
  id: number;
  card_id: string;
  kind: BoardMetaKind;
  value: string;
  tag: string | null;
  label: string | null;
  cwd: string | null;
  created_at: string;
  /** Harness of an `ai_session` row; `claude_session` rows are Claude's. */
  harness?: string | null;
  gh_artifact_name?: string | null;
  gh_artifact_hash?: string | null;
  gh_artifact_pushed_at?: string | null;
  gh_artifact_error?: string | null;
}

export interface PrArtifact {
  number: number;
  name: string;
  type: string;
  body: string;
  commit_oid: string | null;
  author: string | null;
  updated_by: string | null;
  created_at: string | null;
  updated_at: string | null;
}

export interface GhArtifactsSettings {
  enabled: boolean;
}

/** One board card (an issue or PR). Mirrors the backend `board_card` row. */
export interface CardReviewer {
  login: string;
  state: "APPROVED" | "CHANGES_REQUESTED" | "COMMENTED";
}

export interface BoardCard {
  id: string;
  type: "pr" | "issue";
  repo: string; // "owner/name"
  number: number;
  url: string;
  title: string;
  author_login: string | null;
  state: string | null;
  is_draft: boolean;
  review_decision: string | null;
  has_reviews: boolean;
  head_ref: string | null;
  is_mine: boolean;
  pending_threads: number | null;
  updated_at: string;
  closed_at: string | null;
  tracked_at: string;
  discarded_at: string | null;
  archived_at: string | null;
  last_refreshed: string | null;
  ci_status: string | null; // SUCCESS | FAILURE | PENDING | ERROR | EXPECTED, from the head commit's statusCheckRollup
  mergeable: string | null; // MERGEABLE | CONFLICTING | UNKNOWN
  merge_state_status: string | null; // CLEAN | BEHIND | BLOCKED | DIRTY | UNSTABLE | HAS_HOOKS | UNKNOWN
  stack_number: number | null; // GitHub native stack id, null when not stacked
  stack_position: number | null;
  viewer_can_update_branch: boolean;
  auto_merge: string | null; // SQUASH | MERGE | REBASE when auto-merge is enabled
  reviewers: CardReviewer[];
  artifact_count?: number;
  // Computed/enriched by board_list, flattened alongside the row above.
  lane: BoardLane | null;
  meta: BoardMeta[];
  inherited_meta: BoardMeta[];
  linked_issue_ids: string[];
  linked_pr_ids: string[];
  existing_review_id: number | null;
}

// Claude Code sessions

export type SessionFocusState = "ready" | "detached" | "background" | "no_terminal" | "not_live";

/** A running `claude agents` view. */
export interface AgentView {
  pid: number;
  cwd: string | null;
  filter_cwd: string | null;
  tmux: { session: string; window: string; pane: string; label: string | null } | null;
  tty: string;
  focus: SessionFocusState;
}

export interface AgentSession {
  harness: string; // id of the AI harness ("claude", ...)
  session_id: string;
  pid: number | null;
  live: boolean;
  status: string | null; // busy | idle
  kind: string | null; // interactive | bg
  attached: boolean; // bg session viewed through `claude attach`
  job_id: string | null; // background job id for `claude attach|stop|logs`
  waiting_for: string | null; // e.g. "input needed", "dialog open"
  agent_view: AgentView | null; // agent view to open an unattached background session from
  name: string | null;
  cwd: string;
  git_branch: string | null;
  repo: string | null; // "owner/name" of the cwd's origin (live only)
  tmux: { session: string; window: string; pane: string; label: string | null } | null;
  tty: string | null;
  updated_at: number; // epoch ms
  focus: SessionFocusState;
  summaries: SessionSummary[]; // newest first; live sessions only carry an app-generated one
  original_name: string | null; // transcript name when a summary title replaced it
  cache?: SessionCache | null;
  entrypoint?: string | null; // what started the session ("cli", "claude-desktop"); live sessions only
}

export interface SessionCache {
  expires_at: number;
  tokens: number;
  ttl: string;
}

/** Estimated cost of a whole session, from the SessionEnd hook's frontmatter (cumulative per transcript). */
export interface SessionCost {
  total_usd: number;
  main_usd: number;
  subagents_usd: number;
  subagents: number;
  by_agent_type: Record<string, { n: number; usd: number }>;
  by_model: Record<string, { msgs: number; usd: number; in: number; out: number; cache_read: number; cache_write: number }>;
  unpriced_msgs: number;
}

export interface SessionSummary {
  date: string | null;
  title: string | null;
  body: string;
  generated: boolean; // made by the app's Generate button, not the SessionEnd hook
  cost: SessionCost | null; // hook-written summaries only
  path: string | null;
}

/** A live session matched to a PR card (via claude_session meta or head-branch checkout). */
export interface CardSession {
  card_id: string;
  repo: string;
  number: number;
  session_id: string;
}

/** A session of a remote host (read-only): the local shape, with fields needing local access inert. */
export interface RemoteSession extends AgentSession {
  host_id: number;
  host_name: string;
  host_ssh_target: string;
}

export type HostSessionsStatus = "ok" | "unreachable" | "protocol_mismatch" | "disabled" | "error";

/** One host's answer to the sessions lookup; a host that is down has a status and no sessions. */
export interface HostSessions {
  host_id: number;
  host_name: string;
  status: HostSessionsStatus;
  error: string | null;
  sessions: RemoteSession[];
}

export interface SessionsSnapshot {
  sessions: AgentSession[];
  card_sessions: CardSession[];
}

export interface ChatWorktree {
  path: string;
  branch: string | null;
  is_main: boolean;
}

export interface WorktreePr {
  number: number;
  state: "OPEN" | "MERGED" | "CLOSED";
  headRefOid: string;
  headRefName: string;
}

export type WorktreeUpstream =
  | { kind: "none" }
  | { kind: "gone" }
  | { kind: "tracking"; ahead: number; behind: number; head_was_pushed: boolean };

export type WorktreeVerdict =
  | { kind: "remove"; reason: string; delete_branch: boolean }
  | { kind: "prune"; reason: string }
  | { kind: "fast_forward"; reason: string }
  | { kind: "resync"; reason: string }
  | { kind: "flag"; reason: string }
  | { kind: "keep"; reason: string }
  | { kind: "in_use"; reason: string };

export interface WorktreeRow {
  path: string;
  display_path: string;
  branch: string | null;
  head_sha: string;
  source: WorktreeSource;
  is_main: boolean;
  pr: WorktreePr | null;
  upstream: WorktreeUpstream;
  last_commit_at: string | null;
  verdict: WorktreeVerdict;
  /** Review tied to this worktree (its chat, else its PR's latest review). */
  review_id?: number | null;
}

export interface WorktreeRepoReport {
  repo_id: number;
  path: string;
  slug: string | null;
  error: string | null;
  worktrees: WorktreeRow[];
}

export interface WorktreeGcAction {
  repo_id: number;
  path: string;
  action: string;
  ok: boolean;
  message: string | null;
}

export interface WorktreeGcReport {
  ran_at: string;
  repos: WorktreeRepoReport[];
  actions: WorktreeGcAction[];
}

export interface BoardOverview {
  markdown: string;
  generated_at: string;
  model: string | null;
  card_count: number;
  card_ids: string[];
  input_tokens: number | null;
  output_tokens: number | null;
  cost_usd: number | null;
}

export interface PromptInfo {
  key: string;
  label: string;
  description: string;
  placeholders: string[];
  default: string;
  override: string | null;
}

/** Fetch / local-change bookkeeping for one repository (`repo_sync`). */
export interface RepoSyncState {
  last_fetch_at: string | null;
  last_fetch_error: string | null;
  last_local_change_at: string | null;
}

export interface FetchResult {
  /** false when skipped because the last successful fetch was recent enough. */
  fetched: boolean;
  state: RepoSyncState;
}

export type GitChangeKind = "head" | "refs" | "index" | "fetch";

// --- Inbox conversations (review threads + discussions of notified / tracked PRs) ---

export interface DiscussionComment {
  id: string;
  databaseId: number | null;
  kind: "comment" | "review";
  reviewState: string | null;
  author: PrActor | null;
  body: string;
  createdAt: string;
  url: string;
  reactions?: ReactionGroup[];
}

export interface ReviewDiscussionComment extends DiscussionComment {
  /** `bot` and/or the ids of the enabled ignore rules hiding it. */
  hiddenBy: string[];
}

export interface ConversationSubject {
  id: string;
  kind: "pr" | "issue";
  owner: string;
  name: string;
  number: number;
  title: string;
  url: string;
  state: string | null;
  reason: string | null;
  onBoard: boolean;
}

export interface Conversation {
  id: string;
  kind: "thread" | "discussion";
  subject: ConversationSubject;
  thread: PrThread | null;
  comments: DiscussionComment[];
  path: string | null;
  line: number | null;
  diffHunk: string | null;
  isResolved: boolean;
  isOutdated: boolean;
  lastCommentAt: string;
  url: string;
  lastAuthor: string | null;
  commentCount: number;
  unreadCount: number;
  pinned: boolean;
  isBot: boolean;
  /** Ids of the enabled ignore rules matching this conversation. */
  ignoredBy: string[];
}

export interface ConversationFacets {
  subjects: { subject: ConversationSubject; count: number; unread: number }[];
  repos: [string, number][];
  pinned: number;
  unread: number;
  unresolved: number;
  bots: number;
  ignored: number;
  /** Conversations each rule matches (enabled or not), by rule id. */
  ruleHits: Record<string, number>;
}

export interface ConversationList {
  items: Conversation[];
  total: number;
  facets: ConversationFacets;
}

/** A user rule hiding Inbox conversations. Every condition that is set must
 *  hold; a rule without conditions matches nothing. */
export interface IgnoreRule {
  id: string;
  name: string;
  enabled: boolean;
  kind?: "thread" | "discussion";
  resolved?: boolean;
  outdated?: boolean;
  /** Author of the latest comment. */
  lastAuthor?: "me" | "bot" | "other";
  /** The PR / issue is closed or merged. */
  subjectClosed?: boolean;
  /** The latest comment is at least this many days old. */
  olderThanDays?: number;
  subjectMine?: boolean;
  /** I wrote a comment in the conversation. */
  iCommented?: boolean;
  /** I'm involved in the PR / issue: author, direct reviewer, assignee, mentioned, commented in it, or on my Board. */
  involved?: boolean;
  /** Case-insensitive text found in the latest comment. */
  bodyContains?: string;
  /** Logins of the latest comment's author. */
  authors?: string[];
  /** Discussion whose human comments are all approving reviews. */
  approvalsOnly?: boolean;
}

export interface ConversationFilters {
  subjectIds: string[];
  showIgnored: boolean;
  repos: string[];
  pinned: boolean;
  unread: boolean;
  unresolved: boolean;
  showBots: boolean;
}

// --- Routines ---------------------------------------------------------------

export type RoutineContextKind = "pr" | "review" | "issue" | "board";

/** What a routine runs on: a context kind, or `diff` (a PR card or any review). */
export type RoutineContextType = RoutineContextKind | "diff";

/** What a menu launches a routine on: a board card id, a review id (as a string), or nothing. */
export interface RoutineContextRef {
  kind: RoutineContextKind;
  id: string;
  base_paths: string[];
}

/** `plain` routines are editable; `system` ones have a Rust handler and expose four fields. */
export type RoutineKind = "plain" | "system";

/** The neutral permission level of a routine; each harness translates it. */
export type RoutineAccess = "read_only" | "edit" | "full";

/** Claude Code's own routine options (`harness_overrides.claude`). */
export interface ClaudeOverrides {
  /** A native `--permission-mode`; empty derives it from the access. */
  permission_mode: string;
  allowed_tools: string[];
  extra_args: string[];
  system_prompt_mode: "append" | "replace";
}

/** Per-harness details of a routine, keyed by harness id. */
export type HarnessOverrides = { claude?: Partial<ClaudeOverrides> } & Record<string, unknown>;

export interface Routine {
  id: number;
  key: string;
  name: string;
  description: string;
  context_type: RoutineContextType;
  prompt_template: string;
  system_prompt: string;
  kind: RoutineKind;
  needs_worktree: boolean;
  access: RoutineAccess;
  harness_overrides: HarnessOverrides;
  /** Null: the default profile. */
  profile_id: number | null;
  model: string;
  timeout_min: number;
  builtin: boolean;
  handler: string | null;
  enabled: boolean;
}

export type RoutineInput = Omit<Routine, "id" | "key" | "builtin" | "handler" | "kind"> & { id: number | null };

export type RoutineRunStatus =
  | "queued"
  | "running"
  | "ok"
  | "needs_attention"
  | "error"
  | "killed"
  | "timeout"
  | "interrupted";

export interface RoutineRun {
  id: number;
  routine_id: number;
  routine_key: string;
  routine_name: string;
  context_type: string;
  /** Canonical key: `pr:owner/name#12`, `issue:owner/name#3`, `review:7` or `board`. */
  context_key: string;
  context_label: string;
  context: RoutineContextRef;
  status: RoutineRunStatus;
  note: string;
  model: string;
  session_id: string | null;
  cwd: string | null;
  result_text: string | null;
  error: string | null;
  cost_usd: number;
  num_turns: number;
  /** Id of the harness the run is on. */
  harness: string;
  /** The remote host the run lives on; null for a run on this machine. */
  host_id: number | null;
  queued_at: string;
  started_at: string | null;
  ended_at: string | null;
  /** When the user looked at the finished run; null while unseen. */
  seen_at: string | null;
  eval_id: number | null;
  eval_role: EvalRole | null;
}

export type EvalRole = "shadow" | "oracle_a" | "oracle_b" | "merge";

export type ShadowEvalStatus = "running" | "evaluating" | "merging" | "done" | "failed" | "cancelled";

export interface EvalRunRef {
  role: EvalRole | "primary";
  run_id: number;
  status: RoutineRunStatus;
  harness: string;
  model: string;
  cost_usd: number;
  started_at: string | null;
  ended_at: string | null;
}

export interface ShadowEval {
  id: number;
  primary_run_id: number;
  shadow_run_id: number | null;
  routine_key: string;
  context_label: string;
  adapter: "diff" | "plan_file" | "final_text";
  status: ShadowEvalStatus;
  error: string | null;
  labels: { A: "primary" | "shadow"; B: "primary" | "shadow" } | null;
  scratch_dir: string;
  base_sha: string | null;
  shadow_profile_id: number | null;
  shadow_model: string;
  oracle_a_profile_id: number | null;
  oracle_b_profile_id: number | null;
  merger: "a" | "b";
  summary_md: string | null;
  verdict: string | null;
  created_at: string;
  finished_at: string | null;
  runs: EvalRunRef[];
}

export interface ShadowEvalSettings {
  enabled: boolean;
  shadow_profile_id: number | null;
  shadow_model: string;
  oracle_a_profile_id: number | null;
  oracle_b_profile_id: number | null;
  merger: "a" | "b";
  routine_keys: string[];
}

export interface ShadowEvalConfig {
  settings: ShadowEvalSettings;
  routines: { key: string; name: string }[];
  scratch_root: string;
}

export interface RoutineOption {
  routine: Routine;
  active_run: RoutineRun | null;
  blocked: string | null;
}

/** Where the Plan routine writes plans for repos without a tracker root, and the vault tree it may write to. */
export interface RoutineSettings {
  plans_dir: string;
  notes_root: string;
}

export interface RoutineRunFilter {
  statuses?: RoutineRunStatus[];
  routine_id?: number;
  context_key?: string;
  limit?: number;
  include_eval?: boolean;
}

/** One stream line of a run; `json` is the raw line, `norm` its harness-neutral form (null for runs recorded before it existed). */
export interface RoutineRunEvent {
  seq: number;
  ts: string;
  kind: string;
  json: string;
  norm: string | null;
}

/** The harness-neutral events of one raw line (`norm` of a {@link RoutineRunEvent}, version 1). */
export type NormEvent =
  | { type: "text"; text: string }
  | { type: "tool_call"; id: string; name: string; input: unknown }
  | { type: "tool_result"; id: string; ok: boolean; text: string }
  | {
      type: "final";
      ok: boolean;
      text: string;
      usage: { num_turns: number; input_tokens: number; output_tokens: number; cost_usd: number };
    }
  | { type: "other"; kind: string; raw: unknown };

export interface RoutineRunUpdated {
  run_id: number;
  status: RoutineRunStatus;
}

export type StackLocalCopy =
  | { kind: "none" }
  | { kind: "branch"; sha: string }
  | { kind: "worktree"; path: string; sha: string };

export interface StackRebasePreview {
  ok: boolean;
  reasons: string[];
  noop: boolean;
  trunk: string | null;
  branches: { number: number; branch: string; commits: number; changed: boolean; local: StackLocalCopy }[];
}

export interface StackRebaseResult {
  report: { pushed: string[]; moved_local: string[]; skipped_local: string[] };
}

/** What a harness can do; the profile editor shows only the fields it supports. */
export interface HarnessCaps {
  sessions: boolean;
  resume: boolean;
  fork: boolean;
  tools: boolean;
  tool_allowlist: boolean;
  streaming: boolean;
  interactive_tui: boolean;
  reports_cost: boolean;
  replaces_system_prompt: boolean;
  access_levels: string[];
  pins_session_id: boolean;
}

/** The models of one provider (the part of the id before the first `/`; empty for bare names). */
export interface ModelGroup {
  provider: string;
  models: string[];
}

export interface HarnessInfo {
  id: string;
  name: string;
  caps: HarnessCaps;
  /** The harness' binary was found. */
  available: boolean;
  version: string | null;
}

/** A named harness + model + settings that features and routines select. */
export interface AiProfile {
  id: number;
  name: string;
  harness: string;
  /** Empty: the harness picks its own default. */
  model: string;
  settings: Record<string, unknown>;
  host_id: number | null;
  is_default: boolean;
}

export type AiProfileInput = Omit<AiProfile, "id"> & { id: number | null };

/** Features that pick a profile; null falls back to the default profile. */
export interface FeatureProfiles {
  chat: number | null;
  summaries: number | null;
  theme: number | null;
  sessions: number | null;
}

/** A machine running `cr worker`, reached over an SSH tunnel. */
export interface Host {
  id: number;
  name: string;
  type: "ssh" | "direct";
  /** Alias from ~/.ssh/config. */
  ssh_target: string;
  /** Absolute socket path, or a loopback port, of the daemon on the host. */
  remote_endpoint: string;
  enabled: boolean;
  last_seen: string | null;
  last_protocol: number | null;
  last_version: string | null;
}

export interface HostInput {
  id: number | null;
  name: string;
  ssh_target: string;
  remote_endpoint: string;
  enabled: boolean;
}

/** The connection state of a host (pushed as the `host-state` event). */
export type ConnState =
  | { state: "disconnected" }
  | { state: "connecting" }
  | { state: "connected"; protocol: number; version: string }
  | { state: "unreachable"; error: string }
  | { state: "protocol_mismatch"; remote_protocol: number; remote_version: string; local_protocol: number };

export interface HostState {
  host_id: number;
  state: ConnState;
}

/** What "Test connection" learned from the host. */
export interface HostTest {
  protocol: number;
  version: string;
  host: string;
  harnesses: string[];
  running: number;
  queued: number;
  max_concurrency: number;
}
