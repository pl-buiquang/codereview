use rusqlite::Row;
use serde::{Deserialize, Serialize};

#[derive(Debug, Serialize, Deserialize)]
pub struct Repository {
    pub id: i64,
    pub local_path: Option<String>,
    pub remote_owner: Option<String>,
    pub remote_name: Option<String>,
    pub default_branch: Option<String>,
    pub added_at: String,
    /// User-set display name, shown instead of owner/name wherever the repo is listed.
    pub friendly_name: Option<String>,
    /// When the user added or linked it; NULL for a repo the mirror auto-added.
    pub registered_at: Option<String>,
    pub watch_open_prs: bool,
    /// User-set free-form tags, sorted. Not a column: filled by `list_repositories_impl`.
    #[serde(default)]
    pub tags: Vec<String>,
}

impl Repository {
    pub fn from_row(row: &Row) -> rusqlite::Result<Self> {
        Ok(Self {
            id: row.get("id")?,
            local_path: row.get("local_path")?,
            remote_owner: row.get("remote_owner")?,
            remote_name: row.get("remote_name")?,
            default_branch: row.get("default_branch")?,
            added_at: row.get("added_at")?,
            friendly_name: row.get("friendly_name")?,
            registered_at: row.get("registered_at")?,
            watch_open_prs: row.get::<_, i64>("watch_open_prs")? != 0,
            tags: Vec::new(),
        })
    }

    pub fn has_local_clone(&self) -> bool {
        self.local_path.is_some()
    }
}

#[derive(Debug, Serialize, Deserialize)]
pub struct Target {
    pub id: i64,
    pub repo_id: i64,
    pub kind: String,
    pub github_pr_number: Option<i64>,
    /// The mirrored PR's node id (soft ref to `gh_pr`).
    pub gh_pr_id: Option<String>,
    pub title: String,
    pub base_ref: String,
    pub head_ref: String,
    pub three_dot: bool,
    pub created_at: String,
    pub source_target_id: Option<i64>,
    pub is_mine: Option<bool>,
}

impl Target {
    pub fn from_row(row: &Row) -> rusqlite::Result<Self> {
        Ok(Self {
            id: row.get("id")?,
            repo_id: row.get("repo_id")?,
            kind: row.get("kind")?,
            github_pr_number: row.get("github_pr_number")?,
            gh_pr_id: row.get("gh_pr_id")?,
            title: row.get("title")?,
            base_ref: row.get("base_ref")?,
            head_ref: row.get("head_ref")?,
            three_dot: row.get::<_, i64>("three_dot")? != 0,
            created_at: row.get("created_at")?,
            source_target_id: row.get("source_target_id")?,
            is_mine: row.get("is_mine")?,
        })
    }
}

#[derive(Debug, Serialize, Deserialize)]
pub struct Review {
    pub id: i64,
    pub target_id: i64,
    pub body: String,
    pub event: Option<String>,
    pub status: String,
    /// The pin: the merge-base (or two-dot base tip) and head this review was
    /// written against. None when unresolved at creation.
    pub base_sha: Option<String>,
    pub head_sha: Option<String>,
    /// The earlier pin this review's diff starts from (an interdiff of what
    /// changed since that review). None = the whole PR.
    pub since_base_sha: Option<String>,
    pub since_head_sha: Option<String>,
    pub published_at: Option<String>,
    pub github_review_id: Option<i64>,
    pub last_exported_at: Option<String>,
    pub created_at: String,
    pub updated_at: String,
    pub sidebar_collapsed: bool,
    pub chat_collapsed: bool,
    pub pr_details_collapsed: bool,
    pub left_panel_width: i64,
    pub right_panel_width: i64,
    pub routine_run_id: Option<i64>,
}

impl Review {
    pub fn from_row(row: &Row) -> rusqlite::Result<Self> {
        Ok(Self {
            id: row.get("id")?,
            target_id: row.get("target_id")?,
            body: row.get("body")?,
            event: row.get("event")?,
            status: row.get("status")?,
            base_sha: row.get("base_sha")?,
            head_sha: row.get("head_sha")?,
            since_base_sha: row.get("since_base_sha")?,
            since_head_sha: row.get("since_head_sha")?,
            published_at: row.get("published_at")?,
            github_review_id: row.get("github_review_id")?,
            last_exported_at: row.get("last_exported_at")?,
            created_at: row.get("created_at")?,
            updated_at: row.get("updated_at")?,
            sidebar_collapsed: row.get::<_, i64>("sidebar_collapsed")? != 0,
            chat_collapsed: row.get::<_, i64>("chat_collapsed")? != 0,
            pr_details_collapsed: row.get::<_, i64>("pr_details_collapsed")? != 0,
            left_panel_width: row.get("left_panel_width")?,
            right_panel_width: row.get("right_panel_width")?,
            routine_run_id: row.get("routine_run_id")?,
        })
    }
}

#[derive(Debug, Serialize, Deserialize)]
pub struct Chat {
    pub id: i64,
    pub review_id: i64,
    pub model: String,
    pub session_id: Option<String>,
    pub total_input_tokens: i64,
    pub total_output_tokens: i64,
    pub total_cost_usd: f64,
    pub worktree_path: Option<String>,
    /// The profile the session was started with.
    pub profile_id: Option<i64>,
    /// The harness the session lives in; `None` is Claude Code (chats from before harnesses).
    pub session_harness: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

impl Chat {
    pub fn from_row(row: &Row) -> rusqlite::Result<Self> {
        Ok(Self {
            id: row.get("id")?,
            review_id: row.get("review_id")?,
            model: row.get("model")?,
            session_id: row.get("session_id")?,
            total_input_tokens: row.get("total_input_tokens")?,
            total_output_tokens: row.get("total_output_tokens")?,
            total_cost_usd: row.get("total_cost_usd")?,
            worktree_path: row.get("worktree_path")?,
            profile_id: row.get("profile_id")?,
            session_harness: row.get("session_harness")?,
            created_at: row.get("created_at")?,
            updated_at: row.get("updated_at")?,
        })
    }
}

#[derive(Debug, Serialize, Deserialize)]
pub struct ChatMessage {
    pub id: i64,
    pub chat_id: i64,
    pub role: String,
    pub content: String,
    pub input_tokens: Option<i64>,
    pub output_tokens: Option<i64>,
    pub cost_usd: Option<f64>,
    pub skills: Vec<String>,
    pub created_at: String,
}

impl ChatMessage {
    pub fn from_row(row: &Row) -> rusqlite::Result<Self> {
        Ok(Self {
            id: row.get("id")?,
            chat_id: row.get("chat_id")?,
            role: row.get("role")?,
            content: row.get("content")?,
            input_tokens: row.get("input_tokens")?,
            output_tokens: row.get("output_tokens")?,
            cost_usd: row.get("cost_usd")?,
            skills: skills_column(row.get("skills")?),
            created_at: row.get("created_at")?,
        })
    }
}

pub fn skills_column(raw: Option<String>) -> Vec<String> {
    raw.and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

pub fn skills_value(skills: &[String]) -> Option<String> {
    (!skills.is_empty()).then(|| serde_json::to_string(skills).unwrap_or_default())
}

#[derive(Debug, Serialize, Deserialize)]
pub struct Comment {
    pub id: i64,
    pub review_id: i64,
    pub file_path: String,
    /// 'line' (anchored to side/line) or 'file' (attached to the whole file).
    pub subject_type: String,
    /// 'diff' (authored against a diff hunk; publishable inline) or 'file_view'
    /// (authored in the full-file pane; folded into the review body on publish).
    pub origin: String,
    pub side: String,
    pub line: i64,
    pub start_line: Option<i64>,
    pub diff_hunk: Option<String>,
    pub body: String,
    pub parent_id: Option<i64>,
    pub anchored_head_sha: Option<String>,
    pub anchored_base_sha: Option<String>,
    pub github_comment_id: Option<i64>,
    pub resolved_at: Option<String>,
    /// databaseId of the GitHub thread's root comment this draft reply targets.
    /// NULL for normal local comments.
    pub github_thread_root_id: Option<i64>,
    /// 'ai', 'ai:explain', 'ai:review', 'ai:codex', 'ai:coverage' or 'local', or NULL. Tagged comments are not published unless `publish` says so, and don't
    /// pin a focus-hidden hunk/file visible.
    pub tag: Option<String>,
    /// Publish override: `None` follows the tag (untagged published, AI not), `Some(true)`
    /// publishes an AI comment, `Some(false)` keeps an untagged one local. `local` always wins.
    #[serde(default)]
    pub publish: Option<bool>,
    #[serde(default)]
    pub publication_id: Option<i64>,
    pub created_at: String,
    pub updated_at: String,
}

impl Comment {
    pub fn from_row(row: &Row) -> rusqlite::Result<Self> {
        Ok(Self {
            id: row.get("id")?,
            review_id: row.get("review_id")?,
            file_path: row.get("file_path")?,
            subject_type: row.get("subject_type")?,
            origin: row.get("origin")?,
            side: row.get("side")?,
            line: row.get("line")?,
            start_line: row.get("start_line")?,
            diff_hunk: row.get("diff_hunk")?,
            body: row.get("body")?,
            parent_id: row.get("parent_id")?,
            anchored_head_sha: row.get("anchored_head_sha")?,
            anchored_base_sha: row.get("anchored_base_sha")?,
            github_comment_id: row.get("github_comment_id")?,
            resolved_at: row.get("resolved_at")?,
            github_thread_root_id: row.get("github_thread_root_id")?,
            tag: row.get("tag")?,
            publish: row.get("publish")?,
            publication_id: row.get("publication_id")?,
            created_at: row.get("created_at")?,
            updated_at: row.get("updated_at")?,
        })
    }
}

/// A review plus its target/repo context and inline comments — the payload the
/// Review screen loads to reconstruct full state.
#[derive(Debug, Serialize)]
pub struct ReviewDetail {
    pub review: Review,
    pub target: Target,
    pub local_path: Option<String>,
    /// GitHub `owner`/`name` of the target's repo, if it has a remote — used to
    /// build the PR's web URL for the "Open PR" action.
    pub remote_owner: Option<String>,
    pub remote_name: Option<String>,
    /// User-set display name for the repo, if any — preferred over owner/name.
    pub friendly_name: Option<String>,
    pub comments: Vec<Comment>,
    /// File paths the user has marked "viewed" (collapsed) for this review.
    pub viewed_files: Vec<String>,
    #[serde(skip)]
    pub outside_diff: std::collections::HashSet<i64>,
}

/// Row for the global Reviews list.
#[derive(Debug, Serialize)]
pub struct ReviewSummary {
    pub review: Review,
    pub target: Target,
    pub repo_id: i64,
    pub repo_label: String,
    /// `owner/name` on GitHub, when known: unlike the label, a friendly name never replaces it.
    pub repo_remote: Option<String>,
    pub comment_count: i64,
}

/// A GitHub inbox item (PR or issue needing attention): an `inbox_entry`
/// joined with its mirrored facts, serialized with the historical column names.
#[derive(Debug, Serialize, Deserialize)]
pub struct ItemRow {
    pub id: String,
    #[serde(rename = "type")]
    pub typ: String,
    pub number: i64,
    pub repo: String,
    pub title: String,
    pub url: String,
    pub author_login: Option<String>,
    pub author_avatar: Option<String>,
    pub state: Option<String>,
    pub is_draft: bool,
    pub body: Option<String>,
    pub latest_comment: Option<String>,
    pub latest_actor: Option<String>,
    pub updated_at: String,
    pub files_changed: Option<i64>,
    pub additions: Option<i64>,
    pub deletions: Option<i64>,
    pub ci_state: Option<String>,
    pub review_decision: Option<String>,
    /// Triage state: `new` / `tracked` / `archived` (`state` is GitHub's).
    pub inbox_state: String,
    /// Why it was archived: `dismissed` / `closed` / `discarded`.
    pub archive_cause: Option<String>,
    pub state_at: String,
    pub author_is_bot: bool,
    /// A New item whose every reason was missing from its search's last complete run.
    pub stale: bool,
    pub unrequested: bool,
    /// When it was marked viewed or triaged; a New item without it counts in the badge.
    pub viewed_at: Option<String>,
    /// Archived and forgotten: a new reason doesn't bring it back to New.
    pub forgotten_at: Option<String>,
    pub first_seen_at: String,
    pub last_refreshed: String,
    #[serde(default)]
    pub artifact_count: i64,
}

impl ItemRow {
    pub fn from_row(row: &Row) -> rusqlite::Result<Self> {
        Ok(Self {
            id: row.get("id")?,
            typ: row.get("type")?,
            number: row.get("number")?,
            repo: row.get("repo")?,
            title: row.get("title")?,
            url: row.get("url")?,
            author_login: row.get("author_login")?,
            author_avatar: row.get("author_avatar")?,
            state: row.get("state")?,
            is_draft: row.get::<_, i64>("is_draft")? != 0,
            body: row.get("body")?,
            latest_comment: row.get("latest_comment")?,
            latest_actor: row.get("latest_actor")?,
            updated_at: row.get("updated_at")?,
            files_changed: row.get("files_changed")?,
            additions: row.get("additions")?,
            deletions: row.get("deletions")?,
            ci_state: row.get("ci_state")?,
            review_decision: row.get("review_decision")?,
            inbox_state: row.get("inbox_state")?,
            archive_cause: row.get("archive_cause")?,
            state_at: row.get("state_at")?,
            author_is_bot: row.get::<_, i64>("author_is_bot")? != 0,
            stale: row.get::<_, i64>("stale")? != 0,
            unrequested: row.get::<_, i64>("unrequested")? != 0,
            viewed_at: row.get("viewed_at")?,
            forgotten_at: row.get("forgotten_at")?,
            first_seen_at: row.get("first_seen_at")?,
            last_refreshed: row.get("last_refreshed")?,
            artifact_count: row.get("artifact_count")?,
        })
    }
}

/// One reason an item is in the inbox (e.g. `assigned`, `team_review` with a
/// `org/team` detail).
#[derive(Debug, Serialize)]
pub struct ItemReason {
    pub reason: String,
    pub detail: String,
}

/// An inbox item plus the reasons it surfaced; the frontend buckets on these.
#[derive(Debug, Serialize)]
pub struct ItemWithReasons {
    #[serde(flatten)]
    pub item: ItemRow,
    pub reasons: Vec<ItemReason>,
}

// ---------------------------------------------------------------------------
// Board (kanban work tracker)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BoardCardRow {
    pub id: String,
    #[serde(rename = "type")]
    pub typ: String,
    pub repo: String,
    pub number: i64,
    pub url: String,
    pub title: String,
    pub author_login: Option<String>,
    pub state: Option<String>,
    pub is_draft: bool,
    pub review_decision: Option<String>,
    pub has_reviews: bool,
    pub head_ref: Option<String>,
    pub is_mine: bool,
    pub pending_threads: Option<i64>,
    pub updated_at: String,
    pub closed_at: Option<String>,
    pub tracked_at: String,
    pub discarded_at: Option<String>,
    pub archived_at: Option<String>,
    pub last_refreshed: Option<String>,
    pub ci_status: Option<String>,
    pub mergeable: Option<String>,
    pub merge_state_status: Option<String>,
    pub stack_number: Option<i64>,
    pub stack_position: Option<i64>,
    pub viewer_can_update_branch: bool,
    pub auto_merge: Option<String>,
    pub reviewers: Vec<CardReviewer>,
    pub artifact_count: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct CardReviewer {
    pub login: String,
    pub state: String,
}

fn card_reviewers(json: Option<String>, author: Option<&str>) -> Vec<CardReviewer> {
    #[derive(Deserialize)]
    struct Stored {
        author: Option<StoredActor>,
        state: String,
    }
    #[derive(Deserialize)]
    struct StoredActor {
        login: Option<String>,
    }
    let stored: Vec<Stored> = json
        .and_then(|j| serde_json::from_str(&j).ok())
        .unwrap_or_default();
    stored
        .into_iter()
        .filter(|r| {
            matches!(
                r.state.as_str(),
                "APPROVED" | "CHANGES_REQUESTED" | "COMMENTED"
            )
        })
        .filter_map(|r| {
            let login = r.author?.login?;
            (Some(login.as_str()) != author).then_some(CardReviewer {
                login,
                state: r.state,
            })
        })
        .collect()
}

impl BoardCardRow {
    pub fn from_row(row: &Row) -> rusqlite::Result<Self> {
        Ok(Self {
            id: row.get("id")?,
            typ: row.get("type")?,
            repo: row.get("repo")?,
            number: row.get("number")?,
            url: row.get("url")?,
            title: row.get("title")?,
            author_login: row.get("author_login")?,
            state: row.get("state")?,
            is_draft: row.get::<_, i64>("is_draft")? != 0,
            review_decision: row.get("review_decision")?,
            has_reviews: row.get::<_, i64>("has_reviews")? != 0,
            head_ref: row.get("head_ref")?,
            is_mine: row.get::<_, i64>("is_mine")? != 0,
            pending_threads: row.get("pending_threads")?,
            updated_at: row.get("updated_at")?,
            closed_at: row.get("closed_at")?,
            tracked_at: row.get("tracked_at")?,
            discarded_at: row.get("discarded_at")?,
            archived_at: row.get("archived_at")?,
            last_refreshed: row.get("last_refreshed")?,
            ci_status: row.get("ci_status")?,
            mergeable: row.get("mergeable")?,
            merge_state_status: row.get("merge_state_status")?,
            stack_number: row.get("stack_number")?,
            stack_position: row.get("stack_position")?,
            viewer_can_update_branch: row.get::<_, i64>("viewer_can_update_branch")? != 0,
            auto_merge: row.get("auto_merge")?,
            artifact_count: row.get("artifact_count")?,
            reviewers: card_reviewers(
                row.get("latest_reviews_json")?,
                row.get::<_, Option<String>>("author_login")?.as_deref(),
            ),
        })
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct BoardLinkRow {
    pub issue_id: String,
    pub pr_id: String,
    pub source: String,
}

impl BoardLinkRow {
    pub fn from_row(row: &Row) -> rusqlite::Result<Self> {
        Ok(Self {
            issue_id: row.get("issue_id")?,
            pr_id: row.get("pr_id")?,
            source: row.get("source")?,
        })
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct BoardMetaRow {
    pub id: i64,
    pub card_id: String,
    pub kind: String,
    pub value: String,
    pub tag: Option<String>,
    pub label: Option<String>,
    pub cwd: Option<String>,
    pub created_at: String,
    /// Harness of an `ai_session` row.
    pub harness: Option<String>,
    pub gh_artifact_name: Option<String>,
    pub gh_artifact_hash: Option<String>,
    pub gh_artifact_pushed_at: Option<String>,
    pub gh_artifact_error: Option<String>,
}

impl BoardMetaRow {
    /// Whether this row points at an AI session (`claude_session` or `ai_session`).
    pub fn is_session(&self) -> bool {
        matches!(self.kind.as_str(), "claude_session" | "ai_session")
    }

    /// The harness of a session row: `claude_session` rows (and untagged ones) are Claude's.
    pub fn session_harness(&self) -> Option<&str> {
        match self.kind.as_str() {
            "claude_session" => Some("claude"),
            "ai_session" => Some(self.harness.as_deref().unwrap_or("claude")),
            _ => None,
        }
    }

    pub fn from_row(row: &Row) -> rusqlite::Result<Self> {
        Ok(Self {
            id: row.get("id")?,
            card_id: row.get("card_id")?,
            kind: row.get("kind")?,
            value: row.get("value")?,
            tag: row.get("tag")?,
            label: row.get("label")?,
            cwd: row.get("cwd")?,
            created_at: row.get("created_at")?,
            harness: row.get("harness")?,
            gh_artifact_name: row.get("gh_artifact_name")?,
            gh_artifact_hash: row.get("gh_artifact_hash")?,
            gh_artifact_pushed_at: row.get("gh_artifact_pushed_at")?,
            gh_artifact_error: row.get("gh_artifact_error")?,
        })
    }
}

/// A board card plus everything the frontend needs to render it: its computed
/// lane, its own metadata, metadata inherited from a linked issue (labelled by
/// that issue's id), and the raw links for the Unlink UI.
#[derive(Debug, Clone, Serialize)]
pub struct BoardCardWithExtras {
    #[serde(flatten)]
    pub card: BoardCardRow,
    pub lane: Option<String>,
    pub meta: Vec<BoardMetaRow>,
    pub inherited_meta: Vec<BoardMetaRow>,
    pub linked_issue_ids: Vec<String>,
    pub linked_pr_ids: Vec<String>,
    pub existing_review_id: Option<i64>,
}
