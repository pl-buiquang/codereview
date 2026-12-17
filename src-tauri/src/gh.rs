use base64::{engine::general_purpose::STANDARD, Engine};
use std::collections::HashMap;
use std::io::Write;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::time::Duration;

use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};

use crate::error::{AppError, AppResult};

/// How a `gh` invocation resolves its repository. `Local` runs `gh` with the
/// clone as the working directory (so `gh` reads the repo from `origin`);
/// `Remote` runs clone-less by passing `--repo owner/name` and using a neutral
/// working directory. Absolute `gh api repos/{owner}/{name}/...` endpoints ignore
/// the cwd, so they work under either variant.
pub enum GhRepo {
    Local(PathBuf),
    Remote { owner: String, name: String },
}

impl GhRepo {
    /// Working directory for the `gh` process. A real clone for `Local`; a
    /// neutral temp dir for `Remote` (never read when `--repo`/an absolute
    /// endpoint is given).
    fn cwd(&self) -> PathBuf {
        match self {
            GhRepo::Local(p) => p.clone(),
            GhRepo::Remote { .. } => std::env::temp_dir(),
        }
    }

    /// Args appended to `gh pr ...` subcommands so they target the right repo
    /// when there is no local clone. Centralized here so no `pr` call can forget
    /// it.
    fn pr_args_suffix(&self) -> Vec<String> {
        match self {
            GhRepo::Local(_) => Vec::new(),
            GhRepo::Remote { owner, name } => {
                vec!["--repo".into(), format!("{owner}/{name}")]
            }
        }
    }
}

fn failure_message(stderr: &[u8], stdout: &[u8]) -> String {
    let stderr = String::from_utf8_lossy(stderr).trim().to_string();
    match api_error_details(stdout) {
        Some(details) => format!("{stderr}: {details}"),
        None => stderr,
    }
}

fn api_error_details(stdout: &[u8]) -> Option<String> {
    let body: serde_json::Value = serde_json::from_slice(stdout).ok()?;
    let str_of =
        |v: &serde_json::Value, k: &str| v.get(k).and_then(|x| x.as_str()).map(str::to_string);
    let mut parts: Vec<String> = str_of(&body, "message").into_iter().collect();
    for e in body
        .get("errors")
        .and_then(|e| e.as_array())
        .into_iter()
        .flatten()
    {
        let text = match e.as_str() {
            Some(s) => s.to_string(),
            None => [
                str_of(e, "field"),
                str_of(e, "message").or_else(|| str_of(e, "code")),
            ]
            .into_iter()
            .flatten()
            .collect::<Vec<_>>()
            .join(" "),
        };
        if !text.is_empty() {
            parts.push(text);
        }
    }
    (!parts.is_empty()).then(|| parts.join("; "))
}

/// Run a `gh` command in the given repo context. Returns stdout on success.
pub fn run_gh(ctx: &GhRepo, args: &[&str]) -> AppResult<String> {
    let started = std::time::Instant::now();
    let output = crate::cmd_deadline::output(
        Command::new(crate::tools::gh_bin())
            .current_dir(ctx.cwd())
            .args(args),
    )
    .map_err(|e| {
        if crate::cmd_deadline::is_timeout(&e) {
            AppError::Gh(format!("`gh {}` {e}", args.first().copied().unwrap_or("")))
        } else {
            AppError::Gh(format!("failed to spawn gh: {e}"))
        }
    })?;

    if !output.status.success() {
        let stderr = failure_message(&output.stderr, &output.stdout);
        crate::logging::warn(&format!("[gh] `gh {}` failed: {stderr}", args.join(" ")));
        return Err(AppError::Gh(stderr));
    }
    log::debug!(
        target: "gh",
        "`gh {}` ({:?}) ok in {}ms ({} bytes)",
        args.join(" "),
        ctx.cwd(),
        started.elapsed().as_millis(),
        output.stdout.len()
    );
    Ok(String::from_utf8_lossy(&output.stdout).into_owned())
}

/// Run a `gh` command feeding `input` to its stdin (used for `gh api --input -`).
pub fn run_gh_stdin(ctx: &GhRepo, args: &[&str], input: &str) -> AppResult<String> {
    let started = std::time::Instant::now();
    let mut child = Command::new(crate::tools::gh_bin())
        .current_dir(ctx.cwd())
        .args(args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| AppError::Gh(format!("failed to spawn gh: {e}")))?;

    {
        let mut stdin = child
            .stdin
            .take()
            .ok_or_else(|| AppError::Gh("failed to open gh stdin".into()))?;
        stdin.write_all(input.as_bytes())?;
    } // stdin dropped here -> EOF

    let output = child
        .wait_with_output()
        .map_err(|e| AppError::Gh(format!("gh failed: {e}")))?;
    if !output.status.success() {
        let stderr = failure_message(&output.stderr, &output.stdout);
        crate::logging::warn(&format!("[gh] `gh {}` failed: {stderr}", args.join(" ")));
        return Err(AppError::Gh(stderr));
    }
    log::debug!(
        target: "gh",
        "`gh {}` (stdin {} bytes) ok in {}ms",
        args.join(" "),
        input.len(),
        started.elapsed().as_millis()
    );
    Ok(String::from_utf8_lossy(&output.stdout).into_owned())
}

/// Envelope returned by GitHub's GraphQL API. Field-level failures arrive as a
/// 200 response carrying both `data` and `errors`, so we must inspect the body
/// rather than trust `gh`'s exit code.
#[derive(Deserialize)]
struct GraphQlEnvelope<T> {
    data: Option<T>,
    errors: Option<serde_json::Value>,
}

/// Run a GraphQL query through `gh api graphql`. The `{query, variables}` body is
/// piped via stdin (`--input -`) so the multi-line query needs no shell quoting
/// and array variables pass as real JSON. Tolerates partial responses: if `data`
/// is present alongside `errors`, the data is returned and the errors are logged.
pub fn graphql<T: DeserializeOwned>(query: &str, variables: serde_json::Value) -> AppResult<T> {
    let body = serde_json::json!({ "query": query, "variables": variables }).to_string();
    // Absolute endpoint; cwd is irrelevant, so a throwaway Remote ctx is fine.
    let ctx = GhRepo::Remote {
        owner: String::new(),
        name: String::new(),
    };
    let out = run_gh_stdin(&ctx, &["api", "graphql", "--input", "-"], &body)?;
    let env: GraphQlEnvelope<T> = serde_json::from_str(&out)
        .map_err(|e| AppError::Gh(format!("failed to parse graphql response: {e}")))?;
    match (env.data, env.errors) {
        (Some(data), errors) => {
            if let Some(errors) = errors {
                crate::logging::warn(&format!("[gh.graphql] partial errors: {errors}"));
            }
            Ok(data)
        }
        (None, Some(errors)) => Err(AppError::Gh(format!("graphql errors: {errors}"))),
        (None, None) => Err(AppError::Gh("graphql returned no data".into())),
    }
}

/// POST a review (body + verdict + inline comments) to a PR. Returns the new
/// GitHub review id. Uses an absolute endpoint, so it works without a local clone.
pub fn post_review(owner: &str, name: &str, number: i64, payload_json: &str) -> AppResult<i64> {
    let endpoint = format!("repos/{owner}/{name}/pulls/{number}/reviews");
    let ctx = GhRepo::Remote {
        owner: owner.to_string(),
        name: name.to_string(),
    };
    let out = run_gh_stdin(
        &ctx,
        &["api", &endpoint, "--method", "POST", "--input", "-"],
        payload_json,
    )?;
    parse_rest_id(&out, "review")
}

/// Submit a PENDING review with the given event (APPROVE | REQUEST_CHANGES | COMMENT).
/// Body/comments were attached at creation, so the payload carries only the event.
pub fn submit_pending_review(
    owner: &str,
    name: &str,
    number: i64,
    review_id: i64,
    event: &str,
) -> AppResult<()> {
    let endpoint = format!("repos/{owner}/{name}/pulls/{number}/reviews/{review_id}/events");
    let ctx = GhRepo::Remote {
        owner: owner.to_string(),
        name: name.to_string(),
    };
    let payload = serde_json::json!({ "event": event }).to_string();
    run_gh_stdin(
        &ctx,
        &["api", &endpoint, "--method", "POST", "--input", "-"],
        &payload,
    )?;
    Ok(())
}

/// Delete a PENDING (never-submitted) review. GitHub rejects this for submitted reviews.
pub fn delete_pending_review(
    owner: &str,
    name: &str,
    number: i64,
    review_id: i64,
) -> AppResult<()> {
    let endpoint = format!("repos/{owner}/{name}/pulls/{number}/reviews/{review_id}");
    let ctx = GhRepo::Remote {
        owner: owner.to_string(),
        name: name.to_string(),
    };
    run_gh(&ctx, &["api", &endpoint, "--method", "DELETE"])?;
    Ok(())
}

/// Shared by post_review and reply_to_thread: pull the integer `id` out of a
/// REST creation response.
fn parse_rest_id(out: &str, what: &str) -> AppResult<i64> {
    let value: serde_json::Value = serde_json::from_str(out)
        .map_err(|e| AppError::Gh(format!("failed to parse {what} response: {e}")))?;
    Ok(value.get("id").and_then(|v| v.as_i64()).unwrap_or_default())
}

/// One inline comment of a submitted review, from the REST
/// `pulls/{n}/reviews/{review_id}/comments` API. Anchor fields are Option-typed
/// defensively: the matcher skips items missing side/line rather than erroring.
#[derive(Debug, Deserialize)]
pub struct ReviewComment {
    pub id: i64,
    pub path: String,
    #[serde(default)]
    pub side: Option<String>, // "LEFT" | "RIGHT"
    #[serde(default)]
    pub line: Option<i64>,
    #[serde(default)]
    pub start_line: Option<i64>, // null for single-line comments
    #[serde(default)]
    pub body: String,
}

/// All inline comments belonging to one review. Explicit per_page/page loop;
/// stops when a page returns fewer than 100 items (mirrors `pr_review_threads`'
/// house style rather than relying on `gh api --paginate`). Clone-less.
pub fn review_comments(
    owner: &str,
    name: &str,
    number: i64,
    review_id: i64,
) -> AppResult<Vec<ReviewComment>> {
    let ctx = GhRepo::Remote {
        owner: owner.to_string(),
        name: name.to_string(),
    };
    let mut all = Vec::new();
    let mut page = 1u32;
    loop {
        let endpoint = format!(
            "repos/{owner}/{name}/pulls/{number}/reviews/{review_id}/comments?per_page=100&page={page}"
        );
        let out = run_gh(&ctx, &["api", &endpoint])?;
        let batch: Vec<ReviewComment> = serde_json::from_str(&out)
            .map_err(|e| AppError::Gh(format!("failed to parse review comments: {e}")))?;
        let n = batch.len();
        all.extend(batch);
        if n < 100 {
            break;
        }
        page += 1;
    }
    Ok(all)
}

/// Full contents of `file_path` at `git_ref` via the GitHub contents API,
/// requesting the raw media type so the body is the file itself (not base64 JSON).
/// Used as a fallback when a PR's commit isn't present in the local clone, and as
/// the primary source for remote-only (clone-less) PR targets.
pub fn file_at_ref(owner: &str, name: &str, file_path: &str, git_ref: &str) -> AppResult<String> {
    let endpoint = format!("repos/{owner}/{name}/contents/{file_path}?ref={git_ref}");
    let ctx = GhRepo::Remote {
        owner: owner.to_string(),
        name: name.to_string(),
    };
    run_gh(
        &ctx,
        &["api", &endpoint, "-H", "Accept: application/vnd.github.raw"],
    )
}

/// [`file_at_ref`] as raw bytes, for binary files (images).
pub fn file_bytes_at_ref(
    owner: &str,
    name: &str,
    file_path: &str,
    git_ref: &str,
) -> AppResult<Vec<u8>> {
    let endpoint = format!("repos/{owner}/{name}/contents/{file_path}?ref={git_ref}");
    let output = Command::new(crate::tools::gh_bin())
        .args(["api", &endpoint, "-H", "Accept: application/vnd.github.raw"])
        .output()
        .map_err(|e| AppError::Gh(format!("failed to spawn gh: {e}")))?;
    if !output.status.success() {
        return Err(AppError::Gh(
            String::from_utf8_lossy(&output.stderr).trim().to_string(),
        ));
    }
    Ok(output.stdout)
}

pub fn auth_status() -> bool {
    Command::new(crate::tools::gh_bin())
        .args(["auth", "status"])
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false)
}

pub fn auth_token() -> AppResult<String> {
    let output = Command::new(crate::tools::gh_bin())
        .args(["auth", "token", "--hostname", "github.com"])
        .output()
        .map_err(|e| AppError::Gh(format!("failed to spawn gh: {e}")))?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(AppError::Gh(format!(
            "gh auth token failed: {}",
            stderr.trim()
        )));
    }
    Ok(String::from_utf8_lossy(&output.stdout).trim().to_string())
}

const MAX_IMAGE_BYTES: usize = 10 * 1024 * 1024;
const MAX_IMAGE_REDIRECTS: usize = 5;

fn validate_image_url(url: &url::Url) -> AppResult<()> {
    let allowed_host = match url.host_str() {
        Some("github.com") => {
            let parts: Vec<_> = url.path().trim_start_matches('/').split('/').collect();
            url.path().starts_with("/user-attachments/")
                || (parts.len() >= 4 && parts[2] == "assets")
        }
        Some(
            "user-images.githubusercontent.com"
            | "avatars.githubusercontent.com"
            | "private-user-images.githubusercontent.com"
            | "github-production-user-asset-6210df.s3.amazonaws.com"
            | "github-production-repository-image-32fea6.s3.amazonaws.com",
        ) => true,
        _ => false,
    };
    if url.scheme() != "https"
        || url.port_or_known_default() != Some(443)
        || !url.username().is_empty()
        || url.password().is_some()
        || !allowed_host
    {
        return Err(AppError::Gh(
            "image URL is not an allowed GitHub HTTPS attachment".into(),
        ));
    }
    Ok(())
}

fn image_redirect(
    current: &url::Url,
    location: &str,
    token: &mut Option<String>,
) -> AppResult<url::Url> {
    let next = current
        .join(location)
        .map_err(|_| AppError::Gh("invalid image redirect".into()))?;
    validate_image_url(&next)?;
    if next.origin() != current.origin() {
        *token = None;
    }
    Ok(next)
}

fn image_request(
    client: &reqwest::Client,
    url: &url::Url,
    token: Option<&str>,
) -> AppResult<reqwest::Request> {
    validate_image_url(url)?;
    let mut request = client.get(url.clone());
    if url.host_str() == Some("github.com") {
        if let Some(token) = token {
            let mut value = reqwest::header::HeaderValue::from_str(&format!("token {token}"))
                .map_err(|_| AppError::Gh("invalid GitHub authorization header".into()))?;
            value.set_sensitive(true);
            request = request.header(reqwest::header::AUTHORIZATION, value);
        }
    }
    request.build().map_err(image_http_error)
}

fn image_http_error(error: reqwest::Error) -> AppError {
    AppError::Gh(format!("image request failed: {}", error.without_url()))
}

fn append_image_chunk(bytes: &mut Vec<u8>, chunk: &[u8]) -> AppResult<()> {
    if chunk.len() > MAX_IMAGE_BYTES.saturating_sub(bytes.len()) {
        return Err(AppError::Gh("image exceeds the 10 MiB limit".into()));
    }
    bytes.extend_from_slice(chunk);
    Ok(())
}

pub async fn fetch_authenticated_url(raw_url: &str) -> AppResult<Vec<u8>> {
    let mut url = url::Url::parse(raw_url).map_err(|_| AppError::Gh("invalid image URL".into()))?;
    validate_image_url(&url)?;
    let mut token = if url.host_str() == Some("github.com") {
        Some(auth_token()?)
    } else {
        None
    };
    let client = reqwest::Client::builder()
        .https_only(true)
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(30))
        .user_agent("CodeReview")
        .build()
        .map_err(image_http_error)?;
    for redirects in 0..=MAX_IMAGE_REDIRECTS {
        let request = image_request(&client, &url, token.as_deref())?;
        let mut response = client.execute(request).await.map_err(image_http_error)?;
        if response.status().is_redirection() {
            if redirects == MAX_IMAGE_REDIRECTS {
                return Err(AppError::Gh("too many image redirects".into()));
            }
            let location = response
                .headers()
                .get(reqwest::header::LOCATION)
                .and_then(|v| v.to_str().ok())
                .ok_or_else(|| AppError::Gh("invalid image redirect".into()))?;
            url = image_redirect(&url, location, &mut token)?;
            continue;
        }
        response.error_for_status_ref().map_err(image_http_error)?;
        if response
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .is_some_and(|t| t.starts_with("text/html"))
        {
            return Err(AppError::Gh(
                "image URL returned HTML (sign-in page?)".into(),
            ));
        }
        if response
            .content_length()
            .is_some_and(|len| len > MAX_IMAGE_BYTES as u64)
        {
            return Err(AppError::Gh("image exceeds the 10 MiB limit".into()));
        }
        let mut bytes = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(image_http_error)? {
            append_image_chunk(&mut bytes, &chunk)?;
        }
        return Ok(bytes);
    }
    unreachable!()
}

pub fn image_data_url(bytes: &[u8]) -> String {
    let mime = match () {
        _ if bytes.starts_with(&[0x89, b'P', b'N', b'G']) => "image/png",
        _ if bytes.starts_with(&[0xFF, 0xD8]) => "image/jpeg",
        _ if bytes.starts_with(b"GIF") => "image/gif",
        _ if bytes.starts_with(b"RIFF") && bytes.len() > 12 && &bytes[8..12] == b"WEBP" => {
            "image/webp"
        }
        _ if bytes.starts_with(b"<svg") || bytes.starts_with(b"<?xml") => "image/svg+xml",
        _ => "application/octet-stream",
    };
    format!("data:{mime};base64,{}", STANDARD.encode(bytes))
}

#[derive(Debug, Serialize, Deserialize)]
pub struct PrAuthor {
    pub login: Option<String>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct PrSummary {
    pub number: i64,
    pub title: String,
    #[serde(default)]
    pub author: Option<PrAuthor>,
    #[serde(rename = "headRefName")]
    pub head_ref_name: String,
    #[serde(rename = "baseRefName")]
    pub base_ref_name: String,
    #[serde(rename = "createdAt")]
    pub created_at: String,
    pub url: String,
}

pub fn list_prs(ctx: &GhRepo) -> AppResult<Vec<PrSummary>> {
    let mut args = vec![
        "pr",
        "list",
        "--state",
        "open",
        "--limit",
        "100",
        "--json",
        "number,title,author,headRefName,baseRefName,createdAt,url",
    ];
    let suffix = ctx.pr_args_suffix();
    args.extend(suffix.iter().map(String::as_str));
    let out = run_gh(ctx, &args)?;
    serde_json::from_str(&out).map_err(|e| AppError::Gh(format!("failed to parse pr list: {e}")))
}

/// One entry of a PR's changed-file list, from the REST `pulls/{n}/files` API.
#[derive(Debug, Deserialize, Serialize)]
pub struct ChangedFile {
    pub filename: String,
    pub additions: i64,
    pub deletions: i64,
    pub changes: i64,
}

/// The changed files of a PR (first page, up to 100) via the REST API. Used to
/// enrich inbox PR rows with a top-changed-files preview. Works clone-less.
pub fn pr_files(owner: &str, name: &str, number: i64) -> AppResult<Vec<ChangedFile>> {
    let endpoint = format!("repos/{owner}/{name}/pulls/{number}/files?per_page=100");
    let ctx = GhRepo::Remote {
        owner: owner.to_string(),
        name: name.to_string(),
    };
    let out = run_gh(&ctx, &["api", &endpoint])?;
    serde_json::from_str(&out).map_err(|e| AppError::Gh(format!("failed to parse pr files: {e}")))
}

/// One changed file from the REST `compare/{base}...{head}` API, carrying its
/// per-file unified-diff `patch` (absent for binary/large files).
#[derive(Debug, Deserialize)]
pub struct ComparedFile {
    pub filename: String,
    #[serde(default)]
    pub patch: Option<String>,
    // Part of the compare contract (Spec 01 §2); surfaced for callers/tests even
    // though the re-anchor helper keys only on filename + patch.
    #[allow(dead_code)]
    pub status: String,
}

/// The merge-base commit reference embedded in a REST compare response.
#[derive(Debug, Deserialize)]
struct CommitRef {
    sha: String,
}

#[derive(Debug, Deserialize)]
struct CompareRaw {
    #[serde(default)]
    merge_base_commit: Option<CommitRef>,
    files: Vec<ComparedFile>,
}

/// `gh api repos/{owner}/{name}/compare/{base}...{head}` → changed files with
/// per-file patches. Three-dot compare semantics (GitHub's own "files changed").
/// Clone-less; ignores `files` pagination (compare returns up to 300 per page).
pub fn compare(owner: &str, name: &str, base: &str, head: &str) -> AppResult<Vec<ComparedFile>> {
    let endpoint = format!("repos/{owner}/{name}/compare/{base}...{head}");
    let ctx = GhRepo::Remote {
        owner: owner.to_string(),
        name: name.to_string(),
    };
    let out = run_gh(&ctx, &["api", &endpoint])?;
    let raw: CompareRaw = serde_json::from_str(&out)
        .map_err(|e| AppError::Gh(format!("failed to parse compare: {e}")))?;
    Ok(raw.files)
}

/// Merge-base of `base` and `head` via the REST compare API (clone-less).
/// `?per_page=1` caps the commits payload; only `merge_base_commit.sha` is read.
/// This is the LEFT side of GitHub's three-dot PR diff — NOT the base-branch tip.
pub fn merge_base_sha(owner: &str, name: &str, base: &str, head: &str) -> AppResult<String> {
    let endpoint = format!("repos/{owner}/{name}/compare/{base}...{head}?per_page=1");
    let ctx = GhRepo::Remote {
        owner: owner.to_string(),
        name: name.to_string(),
    };
    let out = run_gh(&ctx, &["api", &endpoint])?;
    let raw: CompareRaw = serde_json::from_str(&out)
        .map_err(|e| AppError::Gh(format!("failed to parse compare: {e}")))?;
    raw.merge_base_commit
        .map(|c| c.sha)
        .ok_or_else(|| AppError::Gh("compare response missing merge_base_commit".into()))
}

/// Unified diff of `base...head` via the compare API's diff media type: a PR's
/// diff at a pinned head, with no clone needed.
pub fn compare_diff(owner: &str, name: &str, base: &str, head: &str) -> AppResult<String> {
    let endpoint = format!("repos/{owner}/{name}/compare/{base}...{head}");
    let ctx = GhRepo::Remote {
        owner: owner.to_string(),
        name: name.to_string(),
    };
    run_gh(
        &ctx,
        &[
            "api",
            &endpoint,
            "-H",
            "Accept: application/vnd.github.diff",
        ],
    )
}

pub fn pr_diff(ctx: &GhRepo, number: i64) -> AppResult<String> {
    let num = number.to_string();
    let mut args = vec!["pr", "diff", num.as_str()];
    let suffix = ctx.pr_args_suffix();
    args.extend(suffix.iter().map(String::as_str));
    run_gh(ctx, &args)
}

/// What a review target needs from its PR: label refs and the live head.
#[derive(Debug)]
pub struct PrInfo {
    pub title: String,
    pub base_ref: String,
    pub head_ref: String,
    pub head_sha: String,
}

impl PrInfo {
    pub fn from_node(node: &crate::mirror::Node) -> AppResult<Self> {
        let missing = || AppError::Gh(format!("PR {} is missing its refs", node.url));
        Ok(Self {
            title: node.title.clone(),
            base_ref: node.base_ref_name.clone().ok_or_else(missing)?,
            head_ref: node.head_ref_name.clone().ok_or_else(missing)?,
            head_sha: node.head_ref_oid.clone().ok_or_else(missing)?,
        })
    }
}

// ---------------------------------------------------------------------------
// PR metadata (clone-less, for the review header)
// ---------------------------------------------------------------------------

const PR_META_QUERY: &str = r#"
query PrMeta($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    defaultBranchRef { name }
    pullRequest(number: $number) {
      __typename
      ...PrCore
      body
      bodyHTML
      baseRefOid
      baseRef {
        associatedPullRequests(first: 1, orderBy: {field: CREATED_AT, direction: DESC}) {
          nodes { number title url state }
        }
      }
      stack { entries(first: 50) { nodes { pullRequest { __typename ...PrCore } } } }
      labels(first: 50) { nodes { name color } }
      latestReviews(first: 20) { nodes { author { login avatarUrl } state } }
      reviewRequests(first: 30) {
        nodes {
          requestedReviewer {
            __typename
            ... on User { login avatarUrl }
            ... on Team { slug name avatarUrl }
          }
        }
      }
      timelineItems(last: 5, itemTypes: [ISSUE_COMMENT, PULL_REQUEST_REVIEW]) {
        nodes {
          __typename
          ... on IssueComment { createdAt author { login avatarUrl } }
          ... on PullRequestReview { state submittedAt createdAt author { login avatarUrl } }
        }
      }
      commits(last: 1) {
        nodes {
          commit {
            committedDate
            statusCheckRollup {
              state
              contexts(first: 100) {
                nodes {
                  __typename
                  ... on CheckRun { name conclusion status detailsUrl }
                  ... on StatusContext { context state targetUrl }
                }
              }
            }
          }
        }
      }
    }
  }
}
"#;

/// PR metadata for the review header, fetched live or rebuilt from the mirror.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PrMeta {
    pub number: i64,
    pub title: String,
    pub url: String,
    pub body: String,
    /// Asset UUID → signed `private-user-images` URL, from `bodyHTML`. SSO orgs
    /// reject token-authenticated `user-attachments` fetches. Live fetch only.
    pub body_images: HashMap<String, String>,
    pub state: String,
    pub is_draft: bool,
    /// The PR's live head, compared with a review's pin for "head moved".
    pub head_ref_oid: Option<String>,
    pub mergeable: Option<String>,
    pub merge_state_status: Option<String>,
    pub viewer_can_update_branch: bool,
    pub review_decision: Option<String>,
    pub auto_merge: Option<PrAutoMerge>,
    pub additions: i64,
    pub deletions: i64,
    pub changed_files: i64,
    pub author: Option<PrActor>,
    pub labels: Vec<PrLabel>,
    pub reviews: Vec<PrReviewer>,
    /// Pending review requests. Live fetch only: the mirror has no copy.
    pub review_requests: Vec<PrReviewRequest>,
    pub ci_state: Option<String>,
    pub checks: Vec<PrCheck>,
    /// The base branch, when it isn't the repo's default (a stacked PR). Live fetch only.
    pub base: Option<PrBase>,
    /// When the PR was opened.
    pub created_at: Option<String>,
    /// `committedDate` of the head commit (moves on rebase). Live fetch only.
    pub last_commit_at: Option<String>,
    /// Latest conversation comment or submitted review. Live fetch only.
    pub last_comment: Option<PrActivity>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PrActivity {
    pub at: String,
    pub author: Option<PrActor>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PrBase {
    pub ref_name: String,
    pub oid: Option<String>,
    /// The PR whose head is the base branch, if any.
    pub pr: Option<PrBasePr>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct PrBasePr {
    pub number: i64,
    pub title: String,
    pub url: String,
    pub state: String,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct PrActor {
    pub login: Option<String>,
    pub avatar_url: Option<String>,
    /// GraphQL `__typename` (`User`, `Bot`, …); only the threads/discussion
    /// queries select it. Used to tell bot comments from human ones.
    #[serde(
        default,
        rename = "__typename",
        skip_serializing_if = "Option::is_none"
    )]
    pub typename: Option<String>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PrAutoMerge {
    #[serde(default)]
    pub merge_method: Option<String>,
    #[serde(default)]
    pub enabled_by: Option<PrActor>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct PrLabel {
    pub name: String,
    pub color: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PrReviewer {
    pub author: Option<PrActor>,
    pub state: String,
}

/// A pending review request: a user (`login`) or a team (`login` = its slug).
#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PrReviewRequest {
    pub login: String,
    pub avatar_url: Option<String>,
    pub is_team: bool,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct PrCheck {
    pub name: String,
    pub state: Option<String>,
    pub url: Option<String>,
}

#[cfg(test)]
#[derive(Debug, Deserialize)]
struct PrMetaData {
    repository: Option<PrMetaRepo>,
}

#[cfg(test)]
#[derive(Debug, Deserialize)]
struct PrMetaRepo {
    #[serde(rename = "pullRequest")]
    pull_request: Option<PrMetaPr>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PrMetaPr {
    number: i64,
    title: String,
    url: String,
    #[serde(default)]
    body: Option<String>,
    #[serde(default, rename = "bodyHTML")]
    body_html: Option<String>,
    state: String,
    #[serde(default)]
    is_draft: bool,
    #[serde(default)]
    head_ref_oid: Option<String>,
    #[serde(default)]
    mergeable: Option<String>,
    #[serde(default)]
    merge_state_status: Option<String>,
    #[serde(default)]
    viewer_can_update_branch: bool,
    #[serde(default)]
    review_decision: Option<String>,
    #[serde(default)]
    auto_merge_request: Option<PrAutoMerge>,
    additions: i64,
    deletions: i64,
    changed_files: i64,
    #[serde(default)]
    author: Option<PrActor>,
    #[serde(default)]
    labels: LabelConn,
    #[serde(default)]
    latest_reviews: ReviewConn,
    #[serde(default)]
    review_requests: ReviewRequestConn,
    #[serde(default)]
    commits: CommitMetaConn,
    #[serde(default)]
    base_ref_name: Option<String>,
    #[serde(default)]
    base_ref_oid: Option<String>,
    #[serde(default)]
    base_ref: Option<BaseRefNode>,
    #[serde(default)]
    created_at: Option<String>,
    #[serde(default)]
    timeline_items: TimelineConn,
}

#[derive(Debug, Default, Deserialize)]
struct TimelineConn {
    #[serde(default)]
    nodes: Vec<TimelineNode>,
}

/// An `IssueComment` or `PullRequestReview` from `timelineItems`.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct TimelineNode {
    #[serde(default)]
    state: Option<String>,
    #[serde(default)]
    submitted_at: Option<String>,
    #[serde(default)]
    created_at: Option<String>,
    #[serde(default)]
    author: Option<PrActor>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BaseRefNode {
    #[serde(default)]
    associated_pull_requests: BasePrConn,
}

#[derive(Debug, Default, Deserialize)]
struct BasePrConn {
    #[serde(default)]
    nodes: Vec<PrBasePr>,
}

#[derive(Debug, Default, Deserialize)]
struct LabelConn {
    #[serde(default)]
    nodes: Vec<LabelNode>,
}

#[derive(Debug, Deserialize)]
struct LabelNode {
    name: String,
    color: String,
}

#[derive(Debug, Default, Deserialize)]
struct ReviewConn {
    #[serde(default)]
    nodes: Vec<ReviewNode>,
}

#[derive(Debug, Deserialize)]
struct ReviewNode {
    #[serde(default)]
    author: Option<PrActor>,
    state: String,
}

#[derive(Debug, Default, Deserialize)]
struct ReviewRequestConn {
    #[serde(default)]
    nodes: Vec<ReviewRequestNode>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ReviewRequestNode {
    #[serde(default)]
    requested_reviewer: Option<RequestedReviewer>,
}

/// `User`/`Team` union member; bots and mannequins have neither field and are dropped.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RequestedReviewer {
    #[serde(rename = "__typename")]
    typename: String,
    #[serde(default)]
    login: Option<String>,
    #[serde(default)]
    slug: Option<String>,
    #[serde(default)]
    avatar_url: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
struct CommitMetaConn {
    #[serde(default)]
    nodes: Vec<CommitMetaNode>,
}

#[derive(Debug, Deserialize)]
struct CommitMetaNode {
    commit: CommitMetaInner,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CommitMetaInner {
    #[serde(default)]
    committed_date: Option<String>,
    #[serde(default)]
    status_check_rollup: Option<RollupNode>,
}

#[derive(Debug, Deserialize)]
struct RollupNode {
    #[serde(default)]
    state: Option<String>,
    #[serde(default)]
    contexts: ContextConn,
}

#[derive(Debug, Default, Deserialize)]
struct ContextConn {
    #[serde(default)]
    nodes: Vec<ContextNode>,
}

/// A union node from `statusCheckRollup.contexts`: either a `CheckRun` (GitHub
/// Actions / app checks) or a legacy `StatusContext` (commit statuses).
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ContextNode {
    #[serde(rename = "__typename")]
    typename: String,
    // CheckRun
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    conclusion: Option<String>,
    #[serde(default)]
    status: Option<String>,
    #[serde(default)]
    details_url: Option<String>,
    // StatusContext
    #[serde(default)]
    context: Option<String>,
    #[serde(default)]
    state: Option<String>,
    #[serde(default)]
    target_url: Option<String>,
    // CheckRun, only selected by `FAILING_RUNS_QUERY`
    #[serde(default)]
    check_suite: Option<CheckSuiteNode>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CheckSuiteNode {
    #[serde(default)]
    workflow_run: Option<WorkflowRunNode>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct WorkflowRunNode {
    database_id: i64,
    #[serde(default)]
    workflow: Option<WorkflowNode>,
}

#[derive(Debug, Deserialize)]
struct WorkflowNode {
    name: String,
}

fn map_pr_meta(pr: PrMetaPr, default_branch: Option<&str>) -> PrMeta {
    let base = pr
        .base_ref_name
        .filter(|b| Some(b.as_str()) != default_branch)
        .map(|ref_name| PrBase {
            ref_name,
            oid: pr.base_ref_oid,
            pr: pr
                .base_ref
                .and_then(|b| b.associated_pull_requests.nodes.into_iter().next()),
        });
    let labels = pr
        .labels
        .nodes
        .into_iter()
        .map(|l| PrLabel {
            name: l.name,
            color: l.color,
        })
        .collect();
    let reviews = pr
        .latest_reviews
        .nodes
        .into_iter()
        .map(|r| PrReviewer {
            author: r.author,
            state: r.state,
        })
        .collect();
    let review_requests = pr
        .review_requests
        .nodes
        .into_iter()
        .filter_map(|n| n.requested_reviewer)
        .filter_map(|r| {
            let is_team = r.typename == "Team";
            let login = if is_team { r.slug } else { r.login }?;
            Some(PrReviewRequest {
                login,
                avatar_url: r.avatar_url,
                is_team,
            })
        })
        .collect();
    // A pending (unsubmitted) review isn't activity yet.
    let last_comment = pr
        .timeline_items
        .nodes
        .into_iter()
        .rev()
        .filter(|n| n.state.as_deref() != Some("PENDING"))
        .find_map(|n| {
            let at = n.submitted_at.or(n.created_at)?;
            Some(PrActivity {
                at,
                author: n.author,
            })
        });
    let last_commit = pr.commits.nodes.into_iter().next().map(|c| c.commit);
    let last_commit_at = last_commit.as_ref().and_then(|c| c.committed_date.clone());
    let rollup = last_commit.and_then(|c| c.status_check_rollup);
    let ci_state = rollup.as_ref().and_then(|r| r.state.clone());
    let checks = rollup
        .map(|r| {
            r.contexts
                .nodes
                .into_iter()
                .map(|c| {
                    if c.typename == "CheckRun" {
                        PrCheck {
                            name: c.name.unwrap_or_default(),
                            // A finished CheckRun reports `conclusion`; an in-flight
                            // one only has `status`.
                            state: c.conclusion.or(c.status),
                            url: c.details_url,
                        }
                    } else {
                        PrCheck {
                            name: c.context.unwrap_or_default(),
                            state: c.state,
                            url: c.target_url,
                        }
                    }
                })
                .collect()
        })
        .unwrap_or_default();
    PrMeta {
        number: pr.number,
        title: pr.title,
        url: pr.url,
        body: pr.body.unwrap_or_default(),
        body_images: pr
            .body_html
            .as_deref()
            .map(signed_image_urls)
            .unwrap_or_default(),
        state: pr.state,
        is_draft: pr.is_draft,
        head_ref_oid: pr.head_ref_oid,
        mergeable: pr.mergeable,
        merge_state_status: pr.merge_state_status,
        viewer_can_update_branch: pr.viewer_can_update_branch,
        review_decision: pr.review_decision,
        auto_merge: pr.auto_merge_request,
        additions: pr.additions,
        deletions: pr.deletions,
        changed_files: pr.changed_files,
        author: pr.author,
        labels,
        reviews,
        review_requests,
        ci_state,
        checks,
        base,
        created_at: pr.created_at,
        last_commit_at,
        last_comment,
    }
}

/// Signed image URLs in GitHub-rendered HTML, keyed by asset UUID (the id in
/// the original `user-attachments/assets/<uuid>` markdown URL).
pub fn signed_image_urls(html: &str) -> HashMap<String, String> {
    const PREFIX: &str = "src=\"https://private-user-images.githubusercontent.com/";
    let mut out = HashMap::new();
    let mut rest = html;
    while let Some(i) = rest.find(PREFIX) {
        rest = &rest[i + 5..];
        let Some(end) = rest.find('"') else { break };
        let url = rest[..end].replace("&amp;", "&");
        rest = &rest[end..];
        let path = url.split('?').next().unwrap_or("");
        let file = path.rsplit('/').next().unwrap_or("");
        let stem = file.split('.').next().unwrap_or("");
        // `<id>-<uuid>`: the UUID is the last 36 chars.
        if let Some(uuid) = stem
            .get(stem.len().saturating_sub(36)..)
            .filter(|u| is_uuid(u))
        {
            out.insert(uuid.to_string(), url.clone());
        }
    }
    out
}

fn is_uuid(s: &str) -> bool {
    s.len() == 36
        && s.char_indices().all(|(i, c)| match i {
            8 | 13 | 18 | 23 => c == '-',
            _ => c.is_ascii_hexdigit(),
        })
}

/// Signed image URLs (asset UUID → URL) for any GitHub `Comment` node (PR, issue,
/// comment, review, review comment), from its rendered `bodyHTML`.
pub fn node_body_images(node_id: &str) -> AppResult<HashMap<String, String>> {
    let data: serde_json::Value = graphql(
        "query BodyImages($id: ID!) { node(id: $id) { ... on Comment { bodyHTML } } }",
        serde_json::json!({ "id": node_id }),
    )?;
    Ok(data
        .pointer("/node/bodyHTML")
        .and_then(|v| v.as_str())
        .map(signed_image_urls)
        .unwrap_or_default())
}

/// A PR's header metadata plus the mirror node of the same response.
pub struct PrDetail {
    pub node: crate::mirror::Node,
    pub meta: PrMeta,
    pub stack_siblings: Vec<crate::mirror::Node>,
}

/// Fetch a PR's metadata for the review header. Clone-less (owner/name/number).
pub fn pr_detail(owner: &str, name: &str, number: i64) -> AppResult<PrDetail> {
    let vars = serde_json::json!({ "owner": owner, "name": name, "number": number });
    let query = format!("{PR_META_QUERY}\n{}", crate::mirror::PR_FRAGMENT);
    let data: serde_json::Value = graphql(&query, vars)?;
    let pr = data
        .pointer("/repository/pullRequest")
        .filter(|v| !v.is_null())
        .ok_or_else(|| AppError::Gh(format!("PR {owner}/{name}#{number} not found")))?;
    let parse_err = |e: serde_json::Error| {
        AppError::Gh(format!("failed to parse PR {owner}/{name}#{number}: {e}"))
    };
    let node: crate::mirror::Node = serde_json::from_value(pr.clone()).map_err(parse_err)?;
    let raw: PrMetaPr = serde_json::from_value(pr.clone()).map_err(parse_err)?;
    let default_branch = data
        .pointer("/repository/defaultBranchRef/name")
        .and_then(|v| v.as_str());
    let stack_siblings = stack_siblings(pr, &node.id);
    Ok(PrDetail {
        node,
        meta: map_pr_meta(raw, default_branch),
        stack_siblings,
    })
}

fn stack_siblings(pr: &serde_json::Value, own_id: &str) -> Vec<crate::mirror::Node> {
    pr.pointer("/stack/entries/nodes")
        .and_then(|v| v.as_array())
        .into_iter()
        .flatten()
        .filter_map(|e| e.get("pullRequest").filter(|v| !v.is_null()))
        .filter_map(|v| serde_json::from_value::<crate::mirror::Node>(v.clone()).ok())
        .filter(|n| n.id != own_id)
        .collect()
}

/// Flip a PR's draft status. Clone-less (owner/name/number), like `pr_meta`.
pub fn set_pr_draft(owner: &str, name: &str, number: i64, draft: bool) -> AppResult<()> {
    let ctx = GhRepo::Remote {
        owner: owner.to_string(),
        name: name.to_string(),
    };
    let num = number.to_string();
    let mut args = vec!["pr", "ready", num.as_str()];
    if draft {
        args.push("--undo");
    }
    let suffix = ctx.pr_args_suffix();
    args.extend(suffix.iter().map(String::as_str));
    run_gh(&ctx, &args)?;
    Ok(())
}

pub fn reopen_pr(owner: &str, name: &str, number: i64) -> AppResult<()> {
    let ctx = GhRepo::Remote {
        owner: owner.to_string(),
        name: name.to_string(),
    };
    let num = number.to_string();
    let mut args = vec!["pr", "reopen", num.as_str()];
    let suffix = ctx.pr_args_suffix();
    args.extend(suffix.iter().map(String::as_str));
    run_gh(&ctx, &args)?;
    Ok(())
}

/// `gh pr merge` args to enable (squash, delete branch) or disable auto-merge.
pub fn auto_merge_args(enable: bool) -> &'static [&'static str] {
    if enable {
        &["merge", "--auto", "--squash", "--delete-branch"]
    } else {
        &["merge", "--disable-auto"]
    }
}

pub fn set_pr_auto_merge(owner: &str, name: &str, number: i64, enable: bool) -> AppResult<()> {
    let ctx = GhRepo::Remote {
        owner: owner.to_string(),
        name: name.to_string(),
    };
    let args = auto_merge_args(enable);
    let num = number.to_string();
    let mut full = vec!["pr", args[0], num.as_str()];
    full.extend_from_slice(&args[1..]);
    let suffix = ctx.pr_args_suffix();
    full.extend(suffix.iter().map(String::as_str));
    run_gh(&ctx, &full)?;
    Ok(())
}

/// Approve a PR with a bare approving review. Clone-less, like `set_pr_draft`.
pub fn approve_pr(owner: &str, name: &str, number: i64) -> AppResult<()> {
    let ctx = GhRepo::Remote {
        owner: owner.to_string(),
        name: name.to_string(),
    };
    let num = number.to_string();
    let mut args = vec!["pr", "review", num.as_str(), "--approve"];
    let suffix = ctx.pr_args_suffix();
    args.extend(suffix.iter().map(String::as_str));
    run_gh(&ctx, &args)?;
    Ok(())
}

/// Bring a PR's head branch up to date with its base (merge, or rebase when `rebase`).
pub fn update_pr_branch(owner: &str, name: &str, number: i64, rebase: bool) -> AppResult<()> {
    let ctx = GhRepo::Remote {
        owner: owner.to_string(),
        name: name.to_string(),
    };
    let num = number.to_string();
    let mut args = vec!["pr", "update-branch", num.as_str()];
    if rebase {
        args.push("--rebase");
    }
    let suffix = ctx.pr_args_suffix();
    args.extend(suffix.iter().map(String::as_str));
    run_gh(&ctx, &args)?;
    Ok(())
}

// ---------------------------------------------------------------------------
// PR labels / reviewers (review header pickers). REST, not `gh pr edit`, which
// trips over the projects-classic deprecation on some gh versions.
// ---------------------------------------------------------------------------

/// One percent-encoded path segment (label names may hold spaces, `/`, emoji).
fn path_segment(s: &str) -> String {
    let mut u = url::Url::parse("https://x/").expect("static url");
    u.path_segments_mut().expect("base url").push(s);
    u.path()[1..].to_string()
}

/// Add (`on`) or remove a label on a PR.
pub fn set_pr_label(owner: &str, name: &str, number: i64, label: &str, on: bool) -> AppResult<()> {
    let ctx = remote_ctx(&format!("{owner}/{name}"));
    if on {
        let endpoint = format!("repos/{owner}/{name}/issues/{number}/labels");
        let payload = serde_json::json!({ "labels": [label] }).to_string();
        run_gh_stdin(
            &ctx,
            &["api", &endpoint, "--method", "POST", "--input", "-"],
            &payload,
        )?;
    } else {
        let endpoint = format!(
            "repos/{owner}/{name}/issues/{number}/labels/{}",
            path_segment(label)
        );
        run_gh(&ctx, &["api", &endpoint, "--method", "DELETE"])?;
    }
    Ok(())
}

/// Request (`on`) or withdraw a review request. A team is passed as its slug.
/// Requesting someone who already reviewed re-requests their review.
pub fn set_pr_reviewer(
    owner: &str,
    name: &str,
    number: i64,
    reviewer: &str,
    team: bool,
    on: bool,
) -> AppResult<()> {
    let endpoint = format!("repos/{owner}/{name}/pulls/{number}/requested_reviewers");
    let key = if team { "team_reviewers" } else { "reviewers" };
    let payload = serde_json::json!({ key: [reviewer] }).to_string();
    let method = if on { "POST" } else { "DELETE" };
    run_gh_stdin(
        &remote_ctx(&format!("{owner}/{name}")),
        &["api", &endpoint, "--method", method, "--input", "-"],
        &payload,
    )?;
    Ok(())
}

/// Every label defined on the repo, for the label picker.
pub fn repo_labels(owner: &str, name: &str) -> AppResult<Vec<PrLabel>> {
    let endpoint = format!("repos/{owner}/{name}/labels?per_page=100");
    let out = run_gh(
        &remote_ctx(&format!("{owner}/{name}")),
        &[
            "api",
            &endpoint,
            "--paginate",
            "--jq",
            ".[] | {name, color}",
        ],
    )?;
    out.lines()
        .filter(|l| !l.trim().is_empty())
        .map(|l| {
            serde_json::from_str(l)
                .map_err(|e| AppError::Gh(format!("failed to parse labels: {e}")))
        })
        .collect()
}

const ASSIGNABLE_USERS_QUERY: &str = r#"
query AssignableUsers($owner: String!, $name: String!, $query: String) {
  repository(owner: $owner, name: $name) {
    assignableUsers(first: 20, query: $query) { nodes { login avatarUrl } }
  }
}
"#;

/// Up to 20 users matching `query` (login or name) who can be requested as
/// reviewers. The reviewer picker searches as you type: big orgs have too many
/// users to list up front.
pub fn repo_assignable_users(owner: &str, name: &str, query: &str) -> AppResult<Vec<PrActor>> {
    let vars = serde_json::json!({ "owner": owner, "name": name, "query": query });
    let data: serde_json::Value = graphql(ASSIGNABLE_USERS_QUERY, vars)?;
    let nodes = data
        .pointer("/repository/assignableUsers/nodes")
        .cloned()
        .unwrap_or(serde_json::Value::Array(vec![]));
    serde_json::from_value(nodes)
        .map_err(|e| AppError::Gh(format!("failed to parse assignable users: {e}")))
}

// ---------------------------------------------------------------------------
// Failing workflow runs / rerun (board auto-merge monitor, card CI actions)
// ---------------------------------------------------------------------------

const FAILING_RUNS_QUERY: &str = r#"
query FailingRuns($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      commits(last: 1) {
        nodes {
          commit {
            statusCheckRollup {
              contexts(first: 100) {
                nodes {
                  __typename
                  ... on CheckRun {
                    conclusion
                    status
                    checkSuite { workflowRun { databaseId workflow { name } } }
                  }
                }
              }
            }
          }
        }
      }
    }
  }
}
"#;

#[derive(Debug, Deserialize)]
struct FailingRunsData {
    repository: Option<FailingRunsRepo>,
}

#[derive(Debug, Deserialize)]
struct FailingRunsRepo {
    #[serde(rename = "pullRequest")]
    pull_request: Option<FailingRunsPr>,
}

#[derive(Debug, Deserialize)]
struct FailingRunsPr {
    #[serde(default)]
    commits: CommitMetaConn,
}

/// A workflow run of the PR's head commit with at least one failing check.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FailingRun {
    pub run_id: i64,
    pub workflow: String,
}

const FAILING_CONCLUSIONS: [&str; 4] = ["FAILURE", "TIMED_OUT", "CANCELLED", "STARTUP_FAILURE"];

fn failing_runs_from(pr: FailingRunsPr) -> Vec<FailingRun> {
    let mut out: Vec<FailingRun> = Vec::new();
    let contexts = pr
        .commits
        .nodes
        .into_iter()
        .filter_map(|c| c.commit.status_check_rollup)
        .flat_map(|r| r.contexts.nodes);
    for node in contexts {
        let failed = node.typename == "CheckRun"
            && node
                .conclusion
                .as_deref()
                .is_some_and(|c| FAILING_CONCLUSIONS.contains(&c));
        let Some(run) = node
            .check_suite
            .and_then(|s| s.workflow_run)
            .filter(|_| failed)
        else {
            continue;
        };
        if out.iter().all(|r| r.run_id != run.database_id) {
            out.push(FailingRun {
                run_id: run.database_id,
                workflow: run.workflow.map(|w| w.name).unwrap_or_default(),
            });
        }
    }
    out
}

pub fn failing_workflow_runs(owner: &str, name: &str, number: i64) -> AppResult<Vec<FailingRun>> {
    let data: FailingRunsData = graphql(
        FAILING_RUNS_QUERY,
        serde_json::json!({ "owner": owner, "name": name, "number": number }),
    )?;
    let pr = data
        .repository
        .and_then(|r| r.pull_request)
        .ok_or_else(|| AppError::Gh(format!("{owner}/{name}#{number} not found")))?;
    Ok(failing_runs_from(pr))
}

// ---------------------------------------------------------------------------
// Checks detail (the CI badge popover: GitHub's "Checks" tab, rebuilt)
// ---------------------------------------------------------------------------

const PR_CHECKS_QUERY: &str = r#"
query PrChecks($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      url
      commits(last: 1) {
        nodes {
          commit {
            statusCheckRollup {
              state
              contexts(first: 100) {
                nodes {
                  __typename
                  ... on CheckRun {
                    id databaseId name status conclusion detailsUrl startedAt completedAt
                    isRequired(pullRequestNumber: $number)
                    annotations(first: 10) { nodes { path message annotationLevel } }
                    checkSuite { workflowRun { databaseId workflow { name } } }
                  }
                  ... on StatusContext {
                    context state description targetUrl
                    isRequired(pullRequestNumber: $number)
                  }
                }
              }
            }
          }
        }
      }
    }
  }
}
"#;

#[derive(Debug, Deserialize)]
struct ChecksData {
    repository: Option<ChecksRepo>,
}

#[derive(Debug, Deserialize)]
struct ChecksRepo {
    #[serde(rename = "pullRequest")]
    pull_request: Option<ChecksPr>,
}

#[derive(Debug, Deserialize)]
struct ChecksPr {
    url: String,
    #[serde(default)]
    commits: ChecksCommits,
}

#[derive(Debug, Default, Deserialize)]
struct ChecksCommits {
    #[serde(default)]
    nodes: Vec<ChecksCommitNode>,
}

#[derive(Debug, Deserialize)]
struct ChecksCommitNode {
    commit: ChecksCommit,
}

#[derive(Debug, Deserialize)]
struct ChecksCommit {
    #[serde(default, rename = "statusCheckRollup")]
    status_check_rollup: Option<ChecksRollup>,
}

#[derive(Debug, Deserialize)]
struct ChecksRollup {
    #[serde(default)]
    state: Option<String>,
    #[serde(default)]
    contexts: ChecksContexts,
}

#[derive(Debug, Default, Deserialize)]
struct ChecksContexts {
    /// GitHub nulls an element it failed to resolve (a partial error), e.g. a
    /// run being rerun; skip those rather than failing the whole popover.
    #[serde(default)]
    nodes: Vec<Option<ChecksContext>>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ChecksContext {
    #[serde(rename = "__typename")]
    typename: String,
    #[serde(default)]
    is_required: bool,
    // CheckRun
    #[serde(default)]
    id: Option<String>,
    #[serde(default)]
    database_id: Option<i64>,
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    status: Option<String>,
    #[serde(default)]
    conclusion: Option<String>,
    #[serde(default)]
    details_url: Option<String>,
    #[serde(default)]
    started_at: Option<String>,
    #[serde(default)]
    completed_at: Option<String>,
    #[serde(default)]
    annotations: Option<AnnotationConn>,
    #[serde(default)]
    check_suite: Option<CheckSuiteNode>,
    // StatusContext
    #[serde(default)]
    context: Option<String>,
    #[serde(default)]
    state: Option<String>,
    #[serde(default)]
    description: Option<String>,
    #[serde(default)]
    target_url: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
struct StepConn {
    #[serde(default)]
    nodes: Vec<StepNode>,
}

#[derive(Debug, Deserialize)]
struct StepNode {
    name: String,
    #[serde(default)]
    conclusion: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
struct AnnotationConn {
    #[serde(default)]
    nodes: Vec<AnnotationNode>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AnnotationNode {
    #[serde(default)]
    path: Option<String>,
    #[serde(default)]
    message: Option<String>,
    #[serde(default)]
    annotation_level: Option<String>,
}

/// Where a check sits in the popover: failures first, then in-flight, then the
/// collapsed passing ones.
#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq, PartialOrd, Ord)]
#[serde(rename_all = "lowercase")]
pub enum CheckBucket {
    Failed,
    Pending,
    Passed,
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CiAnnotation {
    pub path: Option<String>,
    pub message: String,
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CiCheck {
    pub name: String,
    pub node_id: Option<String>,
    /// The Actions job id (a CheckRun's `databaseId`), for rerunning just this job.
    pub job_id: Option<i64>,
    /// The workflow run the job belongs to; `None` for app checks and commit statuses.
    pub run_id: Option<i64>,
    /// The workflow a CheckRun belongs to; `None` for app checks and commit statuses.
    pub workflow: Option<String>,
    /// `conclusion` of a finished run, else its `status`; a StatusContext's `state`.
    pub state: Option<String>,
    pub bucket: CheckBucket,
    pub url: Option<String>,
    pub required: bool,
    pub duration_secs: Option<i64>,
    /// FAILURE-level annotations, or the StatusContext description when it failed.
    pub annotations: Vec<CiAnnotation>,
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PrChecks {
    pub state: Option<String>,
    /// The PR's web URL; the full checks page is `{pr_url}/checks`.
    pub pr_url: String,
    pub checks: Vec<CiCheck>,
}

fn check_bucket(state: Option<&str>) -> CheckBucket {
    match state {
        Some(s)
            if FAILING_CONCLUSIONS.contains(&s)
                || matches!(s, "ACTION_REQUIRED" | "FAILURE" | "ERROR") =>
        {
            CheckBucket::Failed
        }
        Some("SUCCESS" | "NEUTRAL" | "SKIPPED" | "COMPLETED") => CheckBucket::Passed,
        _ => CheckBucket::Pending,
    }
}

fn duration_secs(start: Option<&str>, end: Option<&str>) -> Option<i64> {
    let parse = crate::clock::parse_rfc3339;
    let secs = parse(end?)?.duration_since(parse(start?)?).as_secs();
    (secs >= 0).then_some(secs)
}

fn checks_from(pr: ChecksPr) -> PrChecks {
    let rollup = pr
        .commits
        .nodes
        .into_iter()
        .next()
        .and_then(|c| c.commit.status_check_rollup);
    let state = rollup.as_ref().and_then(|r| r.state.clone());
    let mut checks: Vec<CiCheck> = rollup
        .map(|r| r.contexts.nodes)
        .unwrap_or_default()
        .into_iter()
        .flatten()
        .map(|c| {
            if c.typename == "CheckRun" {
                let state = c.conclusion.or(c.status);
                let bucket = check_bucket(state.as_deref());
                let annotations = c
                    .annotations
                    .map(|a| a.nodes)
                    .unwrap_or_default()
                    .into_iter()
                    .filter(|a| a.annotation_level.as_deref() == Some("FAILURE"))
                    .filter_map(|a| {
                        Some(CiAnnotation {
                            path: a.path,
                            message: a.message?,
                        })
                    })
                    .collect();
                let run = c.check_suite.and_then(|s| s.workflow_run);
                CiCheck {
                    name: c.name.unwrap_or_default(),
                    node_id: c.id,
                    job_id: run.as_ref().and(c.database_id),
                    run_id: run.as_ref().map(|r| r.database_id),
                    workflow: run.and_then(|r| r.workflow).map(|w| w.name),
                    state,
                    bucket,
                    url: c.details_url,
                    required: c.is_required,
                    duration_secs: duration_secs(
                        c.started_at.as_deref(),
                        c.completed_at.as_deref(),
                    ),
                    annotations,
                }
            } else {
                let bucket = check_bucket(c.state.as_deref());
                let annotations = c
                    .description
                    .filter(|_| bucket == CheckBucket::Failed)
                    .map(|message| CiAnnotation {
                        path: None,
                        message,
                    })
                    .into_iter()
                    .collect();
                CiCheck {
                    name: c.context.unwrap_or_default(),
                    node_id: None,
                    job_id: None,
                    run_id: None,
                    workflow: None,
                    state: c.state,
                    bucket,
                    url: c.target_url,
                    required: c.is_required,
                    duration_secs: None,
                    annotations,
                }
            }
        })
        .collect();
    // Stable: keeps GitHub's order within a bucket.
    checks.sort_by_key(|c| c.bucket);
    PrChecks {
        state,
        pr_url: pr.url,
        checks,
    }
}

pub fn pr_checks(owner: &str, name: &str, number: i64) -> AppResult<PrChecks> {
    let data: ChecksData = graphql(
        PR_CHECKS_QUERY,
        serde_json::json!({ "owner": owner, "name": name, "number": number }),
    )?;
    let pr = data
        .repository
        .and_then(|r| r.pull_request)
        .ok_or_else(|| AppError::Gh(format!("{owner}/{name}#{number} not found")))?;
    Ok(checks_from(pr))
}

const PR_CHECK_STEPS_QUERY: &str = r#"
query CheckSteps($ids: [ID!]!) {
  nodes(ids: $ids) {
    ... on CheckRun {
      id
      steps(first: 100) { nodes { name conclusion } }
    }
  }
}
"#;

#[derive(Debug, Deserialize)]
struct CheckStepsData {
    #[serde(default)]
    nodes: Vec<Option<CheckStepsNode>>,
}

#[derive(Debug, Deserialize)]
struct CheckStepsNode {
    #[serde(default)]
    id: Option<String>,
    #[serde(default)]
    steps: Option<StepConn>,
}

fn failed_steps_from(data: CheckStepsData) -> HashMap<String, Vec<String>> {
    data.nodes
        .into_iter()
        .flatten()
        .filter_map(|n| {
            let failed = n
                .steps
                .map(|s| s.nodes)
                .unwrap_or_default()
                .into_iter()
                .filter(|s| {
                    s.conclusion
                        .as_deref()
                        .is_some_and(|c| check_bucket(Some(c)) == CheckBucket::Failed)
                })
                .map(|s| s.name)
                .collect();
            Some((n.id?, failed))
        })
        .collect()
}

pub fn check_failed_steps(ids: &[String]) -> AppResult<HashMap<String, Vec<String>>> {
    if ids.is_empty() {
        return Ok(HashMap::new());
    }
    let data: CheckStepsData = graphql(PR_CHECK_STEPS_QUERY, serde_json::json!({ "ids": ids }))?;
    Ok(failed_steps_from(data))
}

fn remote_ctx(repo: &str) -> GhRepo {
    let (owner, name) = repo.split_once('/').unwrap_or((repo, ""));
    GhRepo::Remote {
        owner: owner.to_string(),
        name: name.to_string(),
    }
}

/// The run's attempt number (1 for the first run, +1 per rerun).
pub fn run_attempt(repo: &str, run_id: i64) -> AppResult<i64> {
    let id = run_id.to_string();
    let out = run_gh(
        &remote_ctx(repo),
        &["run", "view", &id, "--repo", repo, "--json", "attempt"],
    )?;
    let v: serde_json::Value = serde_json::from_str(&out)
        .map_err(|e| AppError::Gh(format!("failed to parse gh run view: {e}")))?;
    v["attempt"]
        .as_i64()
        .ok_or_else(|| AppError::Gh("gh run view returned no attempt".into()))
}

/// Rerun a workflow run: only its failed jobs when `failed_only`, else all jobs.
/// Rerun a single Actions job (`gh run rerun --job`), not its whole run.
pub fn rerun_job(repo: &str, job_id: i64) -> AppResult<()> {
    let id = job_id.to_string();
    run_gh(
        &remote_ctx(repo),
        &["run", "rerun", "--job", &id, "--repo", repo],
    )?;
    Ok(())
}

pub fn rerun_run(repo: &str, run_id: i64, failed_only: bool) -> AppResult<()> {
    let id = run_id.to_string();
    let mut args = vec!["run", "rerun", id.as_str(), "--repo", repo];
    if failed_only {
        args.push("--failed");
    }
    run_gh(&remote_ctx(repo), &args)?;
    Ok(())
}

// ---------------------------------------------------------------------------
// Batch PR state lookup (clone-less, read-only, ephemeral)
// ---------------------------------------------------------------------------

/// Look up the current state (`OPEN` | `CLOSED` | `MERGED`) of a batch of PRs in
/// as few GraphQL round-trips as possible, via aliased sub-queries. Keyed by
/// `(owner, name, number)`; PRs that fail to resolve (deleted repo, bad
/// number, ...) are simply absent from the map, since `graphql()` tolerates
/// partial errors.
pub fn pr_states(
    prs: &[(String, String, i64)],
) -> AppResult<HashMap<(String, String, i64), String>> {
    let mut out = HashMap::new();
    for chunk in prs.chunks(50) {
        let mut fields = String::new();
        let mut var_decls = Vec::new();
        let mut variables = serde_json::Map::new();
        for (i, (owner, name, number)) in chunk.iter().enumerate() {
            fields.push_str(&format!(
                "  r{i}: repository(owner: $o{i}, name: $n{i}) {{ pullRequest(number: $p{i}) {{ state }} }}\n"
            ));
            var_decls.push(format!("$o{i}: String!, $n{i}: String!, $p{i}: Int!"));
            variables.insert(format!("o{i}"), serde_json::json!(owner));
            variables.insert(format!("n{i}"), serde_json::json!(name));
            variables.insert(format!("p{i}"), serde_json::json!(number));
        }
        let query = format!("query PrStates({}) {{\n{fields}}}", var_decls.join(", "));
        let data: serde_json::Value = graphql(&query, serde_json::Value::Object(variables))?;
        for (i, (owner, name, number)) in chunk.iter().enumerate() {
            let state = data
                .get(format!("r{i}"))
                .and_then(|r| r.get("pullRequest"))
                .and_then(|p| p.get("state"))
                .and_then(|s| s.as_str());
            if let Some(state) = state {
                out.insert((owner.clone(), name.clone(), *number), state.to_string());
            }
        }
    }
    Ok(out)
}

// ---------------------------------------------------------------------------
// PR review threads (clone-less, read-only, ephemeral)
// ---------------------------------------------------------------------------

const PR_THREADS_QUERY: &str = r#"
query PrThreads($owner: String!, $name: String!, $number: Int!, $cursor: String) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      reviewThreads(first: 50, after: $cursor) {
        pageInfo { hasNextPage endCursor }
        nodes {
          id
          isResolved
          isOutdated
          isCollapsed
          path
          line
          startLine
          originalLine
          diffSide
          startDiffSide
          subjectType
          comments(first: 100) {
            pageInfo { hasNextPage endCursor }
            nodes {
              id
              databaseId
              author { __typename login avatarUrl }
              body
              createdAt
              url
              diffHunk
              outdated
              reactionGroups { content viewerHasReacted reactors { totalCount } }
            }
          }
        }
      }
    }
  }
}
"#;

/// An existing GitHub review thread on a PR's diff, mirrored in `gh_pr_threads`.
#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct PrThread {
    pub id: String,
    pub is_resolved: bool,
    pub is_outdated: bool,
    pub is_collapsed: bool,
    pub path: Option<String>,
    pub line: Option<i64>,
    pub start_line: Option<i64>,
    pub original_line: Option<i64>,
    pub diff_side: Option<String>,
    pub start_diff_side: Option<String>,
    pub subject_type: Option<String>,
    pub comments: Vec<PrThreadComment>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct PrThreadComment {
    pub id: String,
    pub database_id: Option<i64>,
    pub author: Option<PrActor>,
    pub body: String,
    pub created_at: String,
    pub url: String,
    pub diff_hunk: Option<String>,
    pub outdated: bool,
    #[serde(default)]
    pub reactions: Vec<ReactionGroup>,
}

/// One emoji reaction on a comment: how many people reacted and whether I did.
/// `content` is GitHub's `ReactionContent` enum (`THUMBS_UP`, `HEART`, …).
#[derive(Debug, Serialize, Deserialize, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ReactionGroup {
    pub content: String,
    pub count: i64,
    pub viewer_has_reacted: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RawReactionGroup {
    content: String,
    #[serde(default)]
    viewer_has_reacted: bool,
    #[serde(default)]
    reactors: RawReactors,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawReactors {
    #[serde(default)]
    total_count: i64,
}

/// GitHub returns all eight groups, empty ones included; keep the used ones.
pub fn map_reactions(raw: Vec<RawReactionGroup>) -> Vec<ReactionGroup> {
    raw.into_iter()
        .filter(|g| g.reactors.total_count > 0)
        .map(|g| ReactionGroup {
            content: g.content,
            count: g.reactors.total_count,
            viewer_has_reacted: g.viewer_has_reacted,
        })
        .collect()
}

#[derive(Debug, Deserialize)]
struct PrThreadsData {
    repository: Option<PrThreadsRepo>,
}

#[derive(Debug, Deserialize)]
struct PrThreadsRepo {
    #[serde(rename = "pullRequest")]
    pull_request: Option<PrThreadsPr>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PrThreadsPr {
    review_threads: ThreadConn,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ThreadConn {
    page_info: PageInfo,
    nodes: Vec<ThreadNode>,
}

#[derive(Debug, Deserialize)]
struct PageInfo {
    #[serde(rename = "hasNextPage")]
    has_next_page: bool,
    #[serde(rename = "endCursor")]
    end_cursor: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ThreadNode {
    id: String,
    is_resolved: bool,
    is_outdated: bool,
    is_collapsed: bool,
    #[serde(default)]
    path: Option<String>,
    #[serde(default)]
    line: Option<i64>,
    #[serde(default)]
    start_line: Option<i64>,
    #[serde(default)]
    original_line: Option<i64>,
    #[serde(default)]
    diff_side: Option<String>,
    #[serde(default)]
    start_diff_side: Option<String>,
    #[serde(default)]
    subject_type: Option<String>,
    #[serde(default)]
    comments: ThreadCommentConn,
}

#[derive(Debug, Default, Deserialize)]
struct ThreadCommentConn {
    #[serde(default)]
    nodes: Vec<ThreadCommentNode>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ThreadCommentNode {
    id: String,
    #[serde(default)]
    database_id: Option<i64>,
    #[serde(default)]
    author: Option<PrActor>,
    #[serde(default)]
    body: Option<String>,
    created_at: String,
    url: String,
    #[serde(default)]
    diff_hunk: Option<String>,
    #[serde(default)]
    outdated: bool,
    #[serde(default)]
    reaction_groups: Vec<RawReactionGroup>,
}

fn map_thread(t: ThreadNode) -> PrThread {
    // We take the first 100 comments per thread; threads longer than that are
    // vanishingly rare and replies beyond the cap are dropped rather than paginated.
    let comments = t
        .comments
        .nodes
        .into_iter()
        .map(|c| PrThreadComment {
            id: c.id,
            database_id: c.database_id,
            author: c.author,
            body: c.body.unwrap_or_default(),
            created_at: c.created_at,
            url: c.url,
            diff_hunk: c.diff_hunk,
            outdated: c.outdated,
            reactions: map_reactions(c.reaction_groups),
        })
        .collect();
    PrThread {
        id: t.id,
        is_resolved: t.is_resolved,
        is_outdated: t.is_outdated,
        is_collapsed: t.is_collapsed,
        path: t.path,
        line: t.line,
        start_line: t.start_line,
        original_line: t.original_line,
        diff_side: t.diff_side,
        start_diff_side: t.start_diff_side,
        subject_type: t.subject_type,
        comments,
    }
}

/// Fetch a PR's existing review threads (inline diff comment threads). Clone-less
/// (owner/name/number), read-only, ephemeral — nothing is written to SQLite.
/// Paginates `reviewThreads` to completion so large PRs aren't silently truncated.
pub fn pr_review_threads(owner: &str, name: &str, number: i64) -> AppResult<Vec<PrThread>> {
    let mut threads = Vec::new();
    let mut cursor: Option<String> = None;
    loop {
        let vars =
            serde_json::json!({ "owner": owner, "name": name, "number": number, "cursor": cursor });
        let data: PrThreadsData = graphql(PR_THREADS_QUERY, vars)?;
        let conn = data
            .repository
            .and_then(|r| r.pull_request)
            .map(|pr| pr.review_threads)
            .ok_or_else(|| AppError::Gh(format!("PR {owner}/{name}#{number} not found")))?;
        threads.extend(conn.nodes.into_iter().map(map_thread));
        if conn.page_info.has_next_page {
            match conn.page_info.end_cursor {
                Some(c) => cursor = Some(c),
                None => break,
            }
        } else {
            break;
        }
    }
    Ok(threads)
}

// ---------------------------------------------------------------------------
// PR review-thread mutations (reply, resolve/unresolve)
// ---------------------------------------------------------------------------

/// Reply to an existing PR review thread. `comment_id` is the REST databaseId of
/// the thread's FIRST (root) comment — GitHub attaches the reply to that
/// comment's thread. Clone-less; returns the new reply's database id.
pub fn reply_to_thread(
    owner: &str,
    name: &str,
    number: i64,
    comment_id: i64,
    body: &str,
) -> AppResult<i64> {
    let endpoint = format!("repos/{owner}/{name}/pulls/{number}/comments/{comment_id}/replies");
    let ctx = GhRepo::Remote {
        owner: owner.to_string(),
        name: name.to_string(),
    };
    let payload = serde_json::json!({ "body": body }).to_string();
    let out = run_gh_stdin(
        &ctx,
        &["api", &endpoint, "--method", "POST", "--input", "-"],
        &payload,
    )?;
    parse_rest_id(&out, "reply")
}

/// Post a top-level comment on a PR or issue (the issues API serves both).
pub fn comment_on_issue(owner: &str, name: &str, number: i64, body: &str) -> AppResult<i64> {
    let endpoint = format!("repos/{owner}/{name}/issues/{number}/comments");
    let ctx = GhRepo::Remote {
        owner: owner.to_string(),
        name: name.to_string(),
    };
    let payload = serde_json::json!({ "body": body }).to_string();
    let out = run_gh_stdin(
        &ctx,
        &["api", &endpoint, "--method", "POST", "--input", "-"],
        &payload,
    )?;
    parse_rest_id(&out, "comment")
}

// Both mutations alias their payload object to `result` so one deserializer
// (ThreadMutationData) serves resolve and unresolve alike.
const RESOLVE_THREAD_MUTATION: &str = r#"
mutation ResolveThread($threadId: ID!) {
  result: resolveReviewThread(input: { threadId: $threadId }) {
    thread { id isResolved }
  }
}
"#;

const UNRESOLVE_THREAD_MUTATION: &str = r#"
mutation UnresolveThread($threadId: ID!) {
  result: unresolveReviewThread(input: { threadId: $threadId }) {
    thread { id isResolved }
  }
}
"#;

#[derive(Debug, Deserialize)]
struct ThreadMutationData {
    result: Option<ThreadMutationResult>,
}

#[derive(Debug, Deserialize)]
struct ThreadMutationResult {
    thread: Option<ThreadStateNode>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ThreadStateNode {
    #[allow(dead_code)]
    id: String,
    is_resolved: bool,
}

/// Resolve or unresolve a PR review thread by its GraphQL node id (PrThread.id).
/// Requires push access to the repository. Returns the thread's new isResolved.
pub fn set_thread_resolved(thread_id: &str, resolved: bool) -> AppResult<bool> {
    let query = if resolved {
        RESOLVE_THREAD_MUTATION
    } else {
        UNRESOLVE_THREAD_MUTATION
    };
    let data: ThreadMutationData = graphql(query, serde_json::json!({ "threadId": thread_id }))?;
    data.result
        .and_then(|r| r.thread)
        .map(|t| t.is_resolved)
        .ok_or_else(|| AppError::Gh("thread mutation returned no thread".into()))
}

const REACTION_CONTENTS: [&str; 8] = [
    "THUMBS_UP",
    "THUMBS_DOWN",
    "LAUGH",
    "HOORAY",
    "CONFUSED",
    "HEART",
    "ROCKET",
    "EYES",
];

// Both mutations alias their payload to `result` so one deserializer serves add and remove.
const ADD_REACTION_MUTATION: &str = r#"
mutation AddReaction($id: ID!, $content: ReactionContent!) {
  result: addReaction(input: { subjectId: $id, content: $content }) {
    subject { reactionGroups { content viewerHasReacted reactors { totalCount } } }
  }
}
"#;

const REMOVE_REACTION_MUTATION: &str = r#"
mutation RemoveReaction($id: ID!, $content: ReactionContent!) {
  result: removeReaction(input: { subjectId: $id, content: $content }) {
    subject { reactionGroups { content viewerHasReacted reactors { totalCount } } }
  }
}
"#;

#[derive(Debug, Deserialize)]
struct ReactionMutationData {
    result: Option<ReactionMutationResult>,
}

#[derive(Debug, Deserialize)]
struct ReactionMutationResult {
    subject: Option<ReactionSubject>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ReactionSubject {
    #[serde(default)]
    reaction_groups: Vec<RawReactionGroup>,
}

/// Add or remove my `content` reaction on a comment/review by GraphQL node id.
/// Returns the comment's new reaction groups.
pub fn set_reaction(subject_id: &str, content: &str, on: bool) -> AppResult<Vec<ReactionGroup>> {
    if !REACTION_CONTENTS.contains(&content) {
        return Err(AppError::Other(format!("unsupported reaction: {content}")));
    }
    let query = if on {
        ADD_REACTION_MUTATION
    } else {
        REMOVE_REACTION_MUTATION
    };
    let data: ReactionMutationData = graphql(
        query,
        serde_json::json!({ "id": subject_id, "content": content }),
    )?;
    data.result
        .and_then(|r| r.subject)
        .map(|s| map_reactions(s.reaction_groups))
        .ok_or_else(|| AppError::Gh("reaction mutation returned no subject".into()))
}

/// Outcome of a conditional `GET /notifications`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum NotificationsPoll {
    NotModified,
    Changed {
        last_modified: Option<String>,
        poll_interval: Option<u64>,
    },
}

/// Parse `gh api -i` output: the status code and the lower-cased headers.
fn parse_http_head(out: &str) -> Option<(u16, HashMap<String, String>)> {
    let mut lines = out.lines();
    let status = lines.next()?.split_whitespace().nth(1)?.parse().ok()?;
    let headers = lines
        .take_while(|l| !l.trim().is_empty())
        .filter_map(|l| l.split_once(':'))
        .map(|(k, v)| (k.trim().to_ascii_lowercase(), v.trim().to_string()))
        .collect();
    Some((status, headers))
}

fn notifications_poll_from(out: &str) -> AppResult<NotificationsPoll> {
    let (status, headers) = parse_http_head(out).ok_or_else(|| {
        AppError::Gh(format!(
            "unreadable notifications response: {}",
            out.lines().next().unwrap_or("")
        ))
    })?;
    match status {
        304 => Ok(NotificationsPoll::NotModified),
        200..=299 => Ok(NotificationsPoll::Changed {
            last_modified: headers.get("last-modified").cloned(),
            poll_interval: headers.get("x-poll-interval").and_then(|v| v.parse().ok()),
        }),
        s => Err(AppError::Gh(format!("notifications returned HTTP {s}"))),
    }
}

/// One cheap `GET /notifications?per_page=1`, conditional on `if_modified_since`
/// (a `Last-Modified` value from the previous poll). `gh` exits non-zero on a
/// 304 but still prints the headers with `-i`, so stdout is read regardless of
/// the exit status; `run_gh` would log a warning every minute.
pub fn poll_notifications(if_modified_since: Option<&str>) -> AppResult<NotificationsPoll> {
    let mut args = vec!["api", "-i", "notifications?per_page=1"];
    let header;
    if let Some(since) = if_modified_since {
        header = format!("If-Modified-Since: {since}");
        args.extend(["-H", &header]);
    }
    let output = Command::new(crate::tools::gh_bin())
        .args(&args)
        .output()
        .map_err(|e| AppError::Gh(format!("failed to spawn gh: {e}")))?;
    let stdout = String::from_utf8_lossy(&output.stdout);
    if stdout.trim().is_empty() {
        return Err(AppError::Gh(
            String::from_utf8_lossy(&output.stderr).trim().to_string(),
        ));
    }
    notifications_poll_from(&stdout)
}

/// A PR/issue GitHub notified me about (one row per subject).
#[derive(Debug, Clone, PartialEq)]
pub struct Notification {
    pub id: String,
    pub owner: String,
    pub name: String,
    pub number: i64,
    pub subject_type: String,
    pub title: String,
    pub reason: Option<String>,
    pub unread: bool,
    pub updated_at: String,
    pub last_read_at: Option<String>,
}

#[derive(Debug, Deserialize)]
struct RawNotification {
    id: String,
    #[serde(default)]
    reason: Option<String>,
    #[serde(default)]
    unread: bool,
    updated_at: String,
    #[serde(default)]
    last_read_at: Option<String>,
    subject: RawNotificationSubject,
}

#[derive(Debug, Deserialize)]
struct RawNotificationSubject {
    title: String,
    #[serde(default)]
    url: Option<String>,
    #[serde(rename = "type")]
    kind: String,
}

/// `(owner, name, number)` of a notification subject's API url
/// (`…/repos/o/n/pulls/42` or `…/issues/42`).
pub fn parse_subject_url(url: &str) -> Option<(String, String, i64)> {
    let rest = url.split("/repos/").nth(1)?;
    let mut parts = rest.split('/');
    let (owner, name, kind, number) = (parts.next()?, parts.next()?, parts.next()?, parts.next()?);
    if kind != "pulls" && kind != "issues" {
        return None;
    }
    Some((owner.to_string(), name.to_string(), number.parse().ok()?))
}

fn notifications_from(json: &str) -> AppResult<Vec<Notification>> {
    let raw: Vec<RawNotification> = serde_json::from_str(json)
        .map_err(|e| AppError::Gh(format!("failed to parse notifications: {e}")))?;
    Ok(raw
        .into_iter()
        .filter(|n| n.subject.kind == "PullRequest" || n.subject.kind == "Issue")
        .filter_map(|n| {
            let (owner, name, number) = parse_subject_url(n.subject.url.as_deref()?)?;
            Some(Notification {
                id: n.id,
                owner,
                name,
                number,
                subject_type: n.subject.kind,
                title: n.subject.title,
                reason: n.reason,
                unread: n.unread,
                updated_at: n.updated_at,
                last_read_at: n.last_read_at,
            })
        })
        .collect())
}

const NOTIFICATIONS_PAGE: usize = 50;
const NOTIFICATIONS_MAX_PAGES: usize = 6;

/// PR/issue notifications (read ones included) updated since `since`, newest
/// first. Pages until a short page or [`NOTIFICATIONS_MAX_PAGES`].
pub fn fetch_notifications(since: &str) -> AppResult<Vec<Notification>> {
    let ctx = GhRepo::Remote {
        owner: String::new(),
        name: String::new(),
    };
    let mut out = Vec::new();
    for page in 1..=NOTIFICATIONS_MAX_PAGES {
        let endpoint = format!(
            "notifications?all=true&per_page={NOTIFICATIONS_PAGE}&since={since}&page={page}"
        );
        let raw = run_gh(&ctx, &["api", &endpoint])?;
        let count = serde_json::from_str::<Vec<serde_json::Value>>(&raw)
            .map(|v| v.len())
            .unwrap_or(0);
        out.extend(notifications_from(&raw)?);
        if count < NOTIFICATIONS_PAGE {
            break;
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    #[test]
    fn api_error_details_reads_github_422_body() {
        let body = br#"{"message":"Unprocessable Entity","errors":["Line could not be resolved",{"resource":"PullRequestReviewComment","field":"pull_request_review_thread.line","code":"custom","message":"must be part of the diff"}],"status":"422"}"#;
        assert_eq!(
            super::failure_message(b"gh: Unprocessable Entity (HTTP 422)\n", body),
            "gh: Unprocessable Entity (HTTP 422): Unprocessable Entity; Line could not be resolved; pull_request_review_thread.line must be part of the diff"
        );
    }

    #[test]
    fn failure_message_keeps_stderr_when_stdout_is_not_json() {
        assert_eq!(super::failure_message(b"boom\n", b"plain text"), "boom");
        assert_eq!(super::failure_message(b"boom", b""), "boom");
    }

    #[test]
    fn mirrored_comments_without_reactions_still_deserialize() {
        let json = r#"{"id":"C","databaseId":1,"author":null,"body":"b","createdAt":"t","url":"u","diffHunk":null,"outdated":false}"#;
        let c: super::PrThreadComment = serde_json::from_str(json).unwrap();
        assert!(c.reactions.is_empty());
    }

    #[test]
    fn set_reaction_rejects_unknown_content() {
        assert!(super::set_reaction("id", "SMILE", true).is_err());
    }

    use super::*;
    #[test]
    fn parses_notification_subject_urls() {
        assert_eq!(
            parse_subject_url("https://api.github.com/repos/acme/widget/pulls/42"),
            Some(("acme".into(), "widget".into(), 42))
        );
        assert_eq!(
            parse_subject_url("https://api.github.com/repos/acme/widget/issues/7"),
            Some(("acme".into(), "widget".into(), 7))
        );
        assert_eq!(
            parse_subject_url("https://api.github.com/repos/acme/widget/commits/abc"),
            None
        );
    }

    #[test]
    fn notifications_keep_only_prs_and_issues() {
        let json = r#"[
          {"id":"1","reason":"author","unread":true,"updated_at":"2026-10-21T13:41:21Z","last_read_at":null,
           "subject":{"title":"t","url":"https://api.github.com/repos/a/b/pulls/5","latest_comment_url":null,"type":"PullRequest"}},
          {"id":"2","reason":"subscribed","unread":false,"updated_at":"2026-10-21T13:41:21Z",
           "subject":{"title":"rel","url":"https://api.github.com/repos/a/b/releases/9","type":"Release"}},
          {"id":"3","reason":"mention","unread":true,"updated_at":"2026-10-21T13:41:21Z",
           "subject":{"title":"i","url":"https://api.github.com/repos/a/b/issues/6","type":"Issue"}}]"#;
        let got = notifications_from(json).unwrap();
        assert_eq!(
            got.iter()
                .map(|n| (n.id.as_str(), n.number))
                .collect::<Vec<_>>(),
            vec![("1", 5), ("3", 6)]
        );
    }

    #[test]
    fn notifications_200_carries_last_modified_and_poll_interval() {
        let out = "HTTP/2.0 200 OK\r\nX-Poll-Interval: 60\r\nLast-Modified: Wed, 21 Oct 2026 13:16:20 GMT\r\n\r\n[]";
        assert_eq!(
            notifications_poll_from(out).unwrap(),
            NotificationsPoll::Changed {
                last_modified: Some("Wed, 21 Oct 2026 13:16:20 GMT".into()),
                poll_interval: Some(60)
            }
        );
    }

    #[test]
    fn notifications_304_is_not_modified() {
        let out = "HTTP/2.0 304 Not Modified\nX-Poll-Interval: 60\n\n";
        assert_eq!(
            notifications_poll_from(out).unwrap(),
            NotificationsPoll::NotModified
        );
    }

    #[test]
    fn notifications_errors_and_garbage_are_errors() {
        assert!(notifications_poll_from("HTTP/2.0 403 Forbidden\n\n{}").is_err());
        assert!(notifications_poll_from("gh: not logged in").is_err());
    }

    #[test]
    fn pr_meta_query_sends_only_the_fragment_it_uses() {
        assert!(PR_META_QUERY.contains("...PrCore") && !PR_META_QUERY.contains("...IssueCore"));
        assert!(
            !crate::mirror::PR_FRAGMENT.contains("IssueCore"),
            "GitHub rejects unused fragments"
        );
    }

    #[test]
    fn stack_siblings_skip_the_pr_itself_and_empty_entries() {
        let pr = serde_json::json!({
            "id": "PR_2",
            "stack": { "number": 4, "entries": { "nodes": [
                { "pullRequest": { "__typename": "PullRequest", "id": "PR_1", "number": 1, "title": "a",
                    "url": "u", "updatedAt": "2024-01-01T00:00:00Z" } },
                { "pullRequest": { "__typename": "PullRequest", "id": "PR_2", "number": 2, "title": "b",
                    "url": "u", "updatedAt": "2024-01-01T00:00:00Z" } },
                { "pullRequest": null }
            ] } }
        });
        let siblings = stack_siblings(&pr, "PR_2");
        assert_eq!(siblings.len(), 1);
        assert_eq!(siblings[0].number, 1);
        assert!(stack_siblings(&serde_json::json!({ "stack": null }), "PR_2").is_empty());
    }

    #[test]
    #[ignore = "live: needs gh auth"]
    fn pr_detail_live() {
        let d = pr_detail("pl-buiquang", "codereview", 21).unwrap();
        assert_eq!(d.node.number, 21);
    }

    #[test]
    fn attachment_urls_require_trusted_https_origins() {
        for raw in [
            "https://github.com/user-attachments/assets/image-id",
            "https://github.com/owner/repo/assets/123/image-id",
            "https://user-images.githubusercontent.com/123/image.png",
            "https://private-user-images.githubusercontent.com/123/image.png?signature=value",
            "https://github-production-user-asset-6210df.s3.amazonaws.com/image.png",
        ] {
            assert!(
                validate_image_url(&url::Url::parse(raw).unwrap()).is_ok(),
                "{raw}"
            );
        }
        for raw in [
            "http://github.com/user-attachments/assets/image-id",
            "file:///etc/passwd",
            "https://127.0.0.1/image.png",
            "https://github.com.evil.example/user-attachments/assets/image-id",
            "https://github.com@evil.example/image.png",
            "https://attacker:password@github.com/user-attachments/assets/image-id",
            "https://github.com:444/user-attachments/assets/image-id",
            "https://github.com/login?return_to=https://evil.example",
            "https://github.com/user-attachments/../../login",
            "https://attacker.githubusercontent.com/image.png",
            "https://attacker.s3.amazonaws.com/image.png",
        ] {
            assert!(
                validate_image_url(&url::Url::parse(raw).unwrap()).is_err(),
                "{raw}"
            );
        }
    }

    #[test]
    fn redirects_validate_destination_and_drop_auth_permanently() {
        let github = url::Url::parse("https://github.com/user-attachments/assets/id").unwrap();
        let mut token = Some("dummy-test-credential".to_string());
        let same = image_redirect(&github, "next", &mut token).unwrap();
        assert!(token.is_some());
        for destination in [
            "https://evil.example/image.png",
            "http://github.com/user-attachments/assets/id",
            "file:///etc/passwd",
        ] {
            assert!(image_redirect(&same, destination, &mut token).is_err());
        }
        let cdn = image_redirect(
            &same,
            "https://private-user-images.githubusercontent.com/image.png",
            &mut token,
        )
        .unwrap();
        assert!(token.is_none());
        let back = image_redirect(&cdn, github.as_str(), &mut token).unwrap();
        assert!(token.is_none());
        let client = reqwest::Client::new();
        assert!(!image_request(&client, &back, token.as_deref())
            .unwrap()
            .headers()
            .contains_key(reqwest::header::AUTHORIZATION));
    }

    #[test]
    fn only_github_attachment_requests_receive_sensitive_auth() {
        let client = reqwest::Client::new();
        let github = url::Url::parse("https://github.com/user-attachments/assets/id").unwrap();
        let request = image_request(&client, &github, Some("dummy-test-credential")).unwrap();
        assert!(request.headers()[reqwest::header::AUTHORIZATION].is_sensitive());
        let cdn = url::Url::parse("https://user-images.githubusercontent.com/image.png").unwrap();
        assert!(!image_request(&client, &cdn, Some("dummy-test-credential"))
            .unwrap()
            .headers()
            .contains_key(reqwest::header::AUTHORIZATION));
        let untrusted = url::Url::parse("https://evil.example/image.png").unwrap();
        assert!(image_request(&client, &untrusted, Some("dummy-test-credential")).is_err());
    }

    #[test]
    fn image_size_limit_applies_to_streamed_chunks() {
        let mut bytes = vec![0; MAX_IMAGE_BYTES - 2];
        append_image_chunk(&mut bytes, &[1, 2]).unwrap();
        assert_eq!(bytes.len(), MAX_IMAGE_BYTES);
        assert!(append_image_chunk(&mut bytes, &[3]).is_err());
        assert_eq!(bytes.len(), MAX_IMAGE_BYTES);
    }

    const FIXTURE: &str = r#"{
      "repository": {
        "pullRequest": {
          "number": 42,
          "baseRefName": "feat/parent",
          "baseRefOid": "abcdef1234567890",
          "baseRef": { "associatedPullRequests": { "nodes": [
            { "number": 41, "title": "Parent", "url": "https://github.com/acme/widget/pull/41", "state": "OPEN" }
          ] } },
          "title": "Add widgets",
          "url": "https://github.com/acme/widget/pull/42",
          "body": "Summary line.\nDoes a thing.",
          "state": "OPEN",
          "isDraft": false,
          "mergeable": "MERGEABLE",
          "reviewDecision": null,
          "additions": 120,
          "deletions": 7,
          "changedFiles": 5,
          "author": { "login": "octocat", "avatarUrl": "https://example.com/a.png" },
          "labels": { "nodes": [
            { "name": "bug", "color": "d73a4a" },
            { "name": "wip", "color": "ededed" }
          ] },
          "latestReviews": { "nodes": [
            { "author": { "login": "rev1", "avatarUrl": "https://example.com/r1.png" }, "state": "APPROVED" },
            { "author": { "login": "rev2", "avatarUrl": null }, "state": "CHANGES_REQUESTED" }
          ] },
          "reviewRequests": { "nodes": [
            { "requestedReviewer": { "__typename": "User", "login": "rev3", "avatarUrl": "https://example.com/r3.png" } },
            { "requestedReviewer": { "__typename": "Team", "slug": "core", "name": "Core", "avatarUrl": null } },
            { "requestedReviewer": { "__typename": "Mannequin" } },
            { "requestedReviewer": null }
          ] },
          "commits": { "nodes": [
            { "commit": { "statusCheckRollup": {
              "state": "FAILURE",
              "contexts": { "nodes": [
                { "__typename": "CheckRun", "name": "build", "conclusion": "SUCCESS", "status": "COMPLETED", "detailsUrl": "https://ci/build" },
                { "__typename": "CheckRun", "name": "test", "conclusion": null, "status": "IN_PROGRESS", "detailsUrl": "https://ci/test" },
                { "__typename": "StatusContext", "context": "legacy/lint", "state": "FAILURE", "targetUrl": "https://ci/lint" }
              ] }
            } } }
          ] }
        }
      }
    }"#;

    #[test]
    fn path_segment_percent_encodes_label_names() {
        assert_eq!(path_segment("good first issue"), "good%20first%20issue");
        assert_eq!(path_segment("area/ui"), "area%2Fui");
    }

    #[test]
    fn pr_meta_maps_fixture() {
        let data: PrMetaData = serde_json::from_str(FIXTURE).expect("fixture parses");
        let pr = data.repository.unwrap().pull_request.unwrap();
        let meta = map_pr_meta(pr, Some("main"));

        assert_eq!(meta.number, 42);
        assert!(meta.body_images.is_empty());
        assert_eq!(meta.state, "OPEN");
        assert!(!meta.is_draft);
        assert_eq!(meta.mergeable.as_deref(), Some("MERGEABLE"));
        assert_eq!(meta.review_decision, None);
        assert_eq!(meta.additions, 120);
        assert_eq!(meta.changed_files, 5);
        let requests: Vec<_> = meta
            .review_requests
            .iter()
            .map(|r| (r.login.as_str(), r.is_team))
            .collect();
        assert_eq!(requests, [("rev3", false), ("core", true)]);
        assert_eq!(
            meta.author.as_ref().and_then(|a| a.login.as_deref()),
            Some("octocat")
        );

        let labels: Vec<&str> = meta.labels.iter().map(|l| l.name.as_str()).collect();
        assert_eq!(labels, vec!["bug", "wip"]);

        assert_eq!(meta.reviews.len(), 2);
        assert_eq!(meta.reviews[0].state, "APPROVED");

        assert_eq!(meta.ci_state.as_deref(), Some("FAILURE"));
        assert_eq!(meta.checks.len(), 3);
        // Finished CheckRun -> conclusion.
        assert_eq!(meta.checks[0].name, "build");
        assert_eq!(meta.checks[0].state.as_deref(), Some("SUCCESS"));
        // In-flight CheckRun -> falls back to status.
        assert_eq!(meta.checks[1].name, "test");
        assert_eq!(meta.checks[1].state.as_deref(), Some("IN_PROGRESS"));
        // Legacy StatusContext -> context/state/targetUrl.
        assert_eq!(meta.checks[2].name, "legacy/lint");
        assert_eq!(meta.checks[2].state.as_deref(), Some("FAILURE"));
        assert_eq!(meta.checks[2].url.as_deref(), Some("https://ci/lint"));

        let base = meta.base.expect("non-default base is reported");
        assert_eq!(base.ref_name, "feat/parent");
        assert_eq!(base.oid.as_deref(), Some("abcdef1234567890"));
        assert_eq!(base.pr.map(|p| p.number), Some(41));
    }

    #[test]
    fn pr_meta_reads_dates_and_skips_pending_reviews() {
        let json = r#"{
          "repository": {
            "pullRequest": {
              "number": 1, "title": "t", "url": "u", "state": "OPEN",
              "additions": 0, "deletions": 0, "changedFiles": 0,
              "createdAt": "2026-01-01T00:00:00Z",
              "timelineItems": { "nodes": [
                { "__typename": "IssueComment", "createdAt": "2026-01-02T00:00:00Z", "author": { "login": "a" } },
                { "__typename": "PullRequestReview", "state": "COMMENTED", "submittedAt": "2026-01-03T00:00:00Z", "createdAt": "2026-01-02T12:00:00Z", "author": { "login": "b" } },
                { "__typename": "PullRequestReview", "state": "PENDING", "submittedAt": null, "createdAt": "2026-01-04T00:00:00Z", "author": { "login": "me" } }
              ] },
              "commits": { "nodes": [ { "commit": { "committedDate": "2026-01-05T00:00:00Z", "statusCheckRollup": null } } ] }
            }
          }
        }"#;
        let data: PrMetaData = serde_json::from_str(json).expect("parses");
        let meta = map_pr_meta(data.repository.unwrap().pull_request.unwrap(), None);
        assert_eq!(meta.created_at.as_deref(), Some("2026-01-01T00:00:00Z"));
        assert_eq!(meta.last_commit_at.as_deref(), Some("2026-01-05T00:00:00Z"));
        let c = meta.last_comment.unwrap();
        assert_eq!(c.at, "2026-01-03T00:00:00Z");
        assert_eq!(c.author.and_then(|a| a.login).as_deref(), Some("b"));
    }

    #[test]
    fn pr_meta_omits_base_on_default_branch() {
        let json = FIXTURE.replace(
            "\"baseRefName\": \"feat/parent\"",
            "\"baseRefName\": \"main\"",
        );
        let data: PrMetaData = serde_json::from_str(&json).expect("parses");
        let meta = map_pr_meta(data.repository.unwrap().pull_request.unwrap(), Some("main"));
        assert!(meta.base.is_none());
    }

    #[test]
    fn signed_image_urls_keys_by_asset_uuid() {
        let html = r#"<p><img src="https://private-user-images.githubusercontent.com/1/687-40c62b64-7e5b-48e4-b488-c3417a123a9c.png?jwt=a&amp;b=c" alt="x"></p>
<img src="https://example.com/other.png">
<img src="https://private-user-images.githubusercontent.com/1/688-ab485b28-f3b2-41c2-91c9-47acc2f02a8e.png?jwt=d">"#;
        let m = signed_image_urls(html);
        assert_eq!(m.len(), 2);
        assert_eq!(
            m["40c62b64-7e5b-48e4-b488-c3417a123a9c"],
            "https://private-user-images.githubusercontent.com/1/687-40c62b64-7e5b-48e4-b488-c3417a123a9c.png?jwt=a&b=c"
        );
        assert!(m.contains_key("ab485b28-f3b2-41c2-91c9-47acc2f02a8e"));
    }

    #[test]
    fn pr_meta_handles_nulls_and_empties() {
        let json = r#"{
          "repository": {
            "pullRequest": {
              "number": 1,
              "title": "t",
              "url": "u",
              "body": null,
              "state": "CLOSED",
              "isDraft": true,
              "mergeable": "UNKNOWN",
              "reviewDecision": null,
              "additions": 0,
              "deletions": 0,
              "changedFiles": 0,
              "author": null,
              "labels": { "nodes": [] },
              "latestReviews": { "nodes": [] },
              "commits": { "nodes": [] }
            }
          }
        }"#;
        let data: PrMetaData = serde_json::from_str(json).expect("parses");
        let meta = map_pr_meta(data.repository.unwrap().pull_request.unwrap(), None);
        assert_eq!(meta.body, "");
        assert!(meta.is_draft);
        assert_eq!(meta.mergeable.as_deref(), Some("UNKNOWN"));
        assert!(meta.author.is_none());
        assert!(meta.labels.is_empty());
        assert!(meta.reviews.is_empty());
        assert_eq!(meta.ci_state, None);
        assert!(meta.checks.is_empty());
    }

    #[test]
    fn pr_checks_sort_failed_first_and_keep_failure_detail() {
        let json = r#"{
          "url": "https://github.com/o/r/pull/7",
          "commits": { "nodes": [ { "commit": { "statusCheckRollup": { "state": "FAILURE",
            "contexts": { "nodes": [
              { "__typename": "CheckRun", "name": "lint", "status": "COMPLETED", "conclusion": "SUCCESS",
                "isRequired": true, "startedAt": "2026-10-21T10:00:00Z", "completedAt": "2026-10-21T10:01:05Z",
                "annotations": { "nodes": [] },
                "checkSuite": { "workflowRun": { "databaseId": 1, "workflow": { "name": "CI" } } } },
              { "__typename": "CheckRun", "id": "CR_e2e", "databaseId": 99, "name": "e2e", "status": "COMPLETED", "conclusion": "FAILURE",
                "isRequired": false,
                "annotations": { "nodes": [
                  { "path": ".github", "message": "exit code 1", "annotationLevel": "FAILURE" },
                  { "path": ".github", "message": "deprecated", "annotationLevel": "WARNING" } ] },
                "checkSuite": { "workflowRun": { "databaseId": 1, "workflow": { "name": "CI" } } } },
              { "__typename": "CheckRun", "name": "build", "status": "IN_PROGRESS", "conclusion": null,
                "annotations": { "nodes": [] }, "checkSuite": { "workflowRun": null } },
              null,
              { "__typename": "CheckRun", "name": "queued", "status": "QUEUED", "conclusion": null, "startedAt": null,
                "completedAt": null, "annotations": null, "checkSuite": null, "detailsUrl": null },
              { "__typename": "StatusContext", "context": "sonar", "state": "ERROR", "description": "Quality gate failed",
                "targetUrl": "https://sonar/x", "isRequired": true }
            ] } } } } ] }
        }"#;
        let pr: ChecksPr = serde_json::from_str(json).expect("parses");
        let out = checks_from(pr);
        assert_eq!(out.state.as_deref(), Some("FAILURE"));
        assert_eq!(out.pr_url, "https://github.com/o/r/pull/7");
        let names: Vec<_> = out.checks.iter().map(|c| c.name.as_str()).collect();
        assert_eq!(names, ["e2e", "sonar", "build", "queued", "lint"]);
        let e2e = &out.checks[0];
        assert_eq!(e2e.node_id.as_deref(), Some("CR_e2e"));
        assert_eq!(out.checks[1].node_id, None);
        assert_eq!(
            e2e.annotations,
            [CiAnnotation {
                path: Some(".github".into()),
                message: "exit code 1".into()
            }]
        );
        assert_eq!(e2e.workflow.as_deref(), Some("CI"));
        assert_eq!((e2e.job_id, e2e.run_id), (Some(99), Some(1)));
        assert_eq!((out.checks[1].job_id, out.checks[1].run_id), (None, None));
        assert_eq!(out.checks[1].annotations[0].message, "Quality gate failed");
        assert_eq!(out.checks[2].bucket, CheckBucket::Pending);
        assert_eq!(out.checks[3].bucket, CheckBucket::Pending);
        assert_eq!(out.checks[4].duration_secs, Some(65));
        assert!(out.checks[4].required);
    }

    #[test]
    fn check_steps_keep_only_failed_names_and_skip_null_nodes() {
        let json = r#"{ "nodes": [
          { "id": "CR_e2e", "steps": { "nodes": [
            { "name": "Set up", "conclusion": "SUCCESS" },
            { "name": "Run e2e", "conclusion": "FAILURE" },
            { "name": "Upload", "conclusion": "SKIPPED" } ] } },
          null,
          { "id": "CR_lint", "steps": null }
        ] }"#;
        let data: CheckStepsData = serde_json::from_str(json).expect("parses");
        let out = failed_steps_from(data);
        assert_eq!(out.len(), 2);
        assert_eq!(out["CR_e2e"], ["Run e2e"]);
        assert!(out["CR_lint"].is_empty());
    }

    #[test]
    fn failing_runs_are_distinct_and_only_failed_check_runs() {
        let json = r#"{
          "repository": { "pullRequest": { "commits": { "nodes": [ { "commit": { "statusCheckRollup": {
            "contexts": { "nodes": [
              { "__typename": "CheckRun", "conclusion": "FAILURE", "status": "COMPLETED",
                "checkSuite": { "workflowRun": { "databaseId": 11, "workflow": { "name": "CI" } } } },
              { "__typename": "CheckRun", "conclusion": "TIMED_OUT", "status": "COMPLETED",
                "checkSuite": { "workflowRun": { "databaseId": 11, "workflow": { "name": "CI" } } } },
              { "__typename": "CheckRun", "conclusion": "SUCCESS", "status": "COMPLETED",
                "checkSuite": { "workflowRun": { "databaseId": 12, "workflow": { "name": "Lint" } } } },
              { "__typename": "CheckRun", "conclusion": "CANCELLED", "status": "COMPLETED",
                "checkSuite": { "workflowRun": { "databaseId": 13, "workflow": { "name": "E2E" } } } },
              { "__typename": "CheckRun", "conclusion": "FAILURE", "status": "COMPLETED",
                "checkSuite": { "workflowRun": null } },
              { "__typename": "StatusContext" }
            ] }
          } } } ] } } }
        }"#;
        let data: FailingRunsData = serde_json::from_str(json).expect("parses");
        let runs = failing_runs_from(data.repository.unwrap().pull_request.unwrap());
        assert_eq!(
            runs,
            vec![
                FailingRun {
                    run_id: 11,
                    workflow: "CI".into()
                },
                FailingRun {
                    run_id: 13,
                    workflow: "E2E".into()
                },
            ]
        );
    }

    const THREADS_FIXTURE: &str = r#"{
      "repository": {
        "pullRequest": {
          "reviewThreads": {
            "pageInfo": { "hasNextPage": false, "endCursor": null },
            "nodes": [
              {
                "id": "T_resolved",
                "isResolved": true,
                "isOutdated": false,
                "isCollapsed": true,
                "path": "src/a.rs",
                "line": 12,
                "startLine": null,
                "originalLine": 12,
                "diffSide": "RIGHT",
                "startDiffSide": null,
                "subjectType": "LINE",
                "comments": { "pageInfo": { "hasNextPage": false, "endCursor": null }, "nodes": [
                  {
                    "id": "C1",
                    "databaseId": 1001,
                    "author": { "login": "rev1", "avatarUrl": "https://example.com/r1.png" },
                    "body": "Looks good to **me**.",
                    "createdAt": "2024-03-01T00:00:00Z",
                    "url": "https://github.com/acme/widget/pull/1#discussion_r1001",
                    "diffHunk": "@@ -1 +1 @@",
                    "outdated": false
                  }
                ] }
              },
              {
                "id": "T_outdated",
                "isResolved": false,
                "isOutdated": true,
                "isCollapsed": false,
                "path": "src/b.rs",
                "line": null,
                "startLine": null,
                "originalLine": 7,
                "diffSide": "RIGHT",
                "startDiffSide": null,
                "subjectType": "LINE",
                "comments": { "pageInfo": { "hasNextPage": false, "endCursor": null }, "nodes": [
                  {
                    "id": "C2",
                    "databaseId": 1002,
                    "author": { "login": "rev2", "avatarUrl": null },
                    "body": "This moved.",
                    "createdAt": "2024-03-02T00:00:00Z",
                    "url": "https://github.com/acme/widget/pull/1#discussion_r1002",
                    "diffHunk": null,
                    "outdated": true
                  },
                  {
                    "id": "C3",
                    "databaseId": 1003,
                    "author": null,
                    "body": "Agreed.",
                    "createdAt": "2024-03-03T00:00:00Z",
                    "url": "https://github.com/acme/widget/pull/1#discussion_r1003",
                    "diffHunk": null,
                    "outdated": true
                  }
                ] }
              }
            ]
          }
        }
      }
    }"#;

    #[test]
    fn pr_threads_maps_fixture() {
        let data: PrThreadsData = serde_json::from_str(THREADS_FIXTURE).expect("fixture parses");
        let conn = data
            .repository
            .unwrap()
            .pull_request
            .unwrap()
            .review_threads;
        assert!(!conn.page_info.has_next_page);
        let threads: Vec<PrThread> = conn.nodes.into_iter().map(map_thread).collect();

        assert_eq!(threads.len(), 2);

        let resolved = &threads[0];
        assert!(resolved.is_resolved);
        assert!(!resolved.is_outdated);
        assert_eq!(resolved.path.as_deref(), Some("src/a.rs"));
        assert_eq!(resolved.line, Some(12));
        assert_eq!(resolved.diff_side.as_deref(), Some("RIGHT"));
        assert_eq!(resolved.comments.len(), 1);
        assert_eq!(resolved.comments[0].body, "Looks good to **me**.");
        assert_eq!(resolved.comments[0].database_id, Some(1001));
        assert_eq!(
            resolved.comments[0]
                .author
                .as_ref()
                .and_then(|a| a.login.as_deref()),
            Some("rev1")
        );

        let outdated = &threads[1];
        assert!(outdated.is_outdated);
        assert!(!outdated.is_resolved);
        assert_eq!(outdated.line, None);
        assert_eq!(outdated.original_line, Some(7));
        // root + reply preserved in order.
        assert_eq!(outdated.comments.len(), 2);
        assert_eq!(outdated.comments[0].id, "C2");
        assert!(outdated.comments[0].outdated);
        assert_eq!(outdated.comments[1].id, "C3");
        assert!(outdated.comments[1].author.is_none());
    }

    #[test]
    fn parse_rest_id_extracts_id() {
        let id = parse_rest_id(r#"{"id": 12345, "body": "x"}"#, "reply").expect("parses");
        assert_eq!(id, 12345);

        let err = parse_rest_id("not json", "reply").expect_err("garbage errors");
        match err {
            AppError::Gh(msg) => assert!(msg.contains("reply"), "message names the label: {msg}"),
            other => panic!("expected AppError::Gh, got {other:?}"),
        }
    }

    #[test]
    fn thread_mutation_parses_resolved() {
        let data: ThreadMutationData =
            serde_json::from_str(r#"{"result":{"thread":{"id":"T1","isResolved":true}}}"#)
                .expect("parses");
        let resolved = data.result.unwrap().thread.unwrap().is_resolved;
        assert!(resolved);
    }

    #[test]
    fn thread_mutation_parses_unresolved() {
        let data: ThreadMutationData =
            serde_json::from_str(r#"{"result":{"thread":{"id":"T1","isResolved":false}}}"#)
                .expect("parses");
        let resolved = data.result.unwrap().thread.unwrap().is_resolved;
        assert!(!resolved);
    }

    #[test]
    fn thread_mutation_null_result_is_none() {
        let data: ThreadMutationData = serde_json::from_str(r#"{"result": null}"#).expect("parses");
        assert!(data.result.is_none());
    }

    const COMPARE_FIXTURE: &str = r#"{
      "status": "ahead",
      "ahead_by": 2,
      "merge_base_commit": { "sha": "abc123" },
      "files": [
        {
          "filename": "src/a.rs",
          "status": "modified",
          "additions": 3,
          "deletions": 1,
          "changes": 4,
          "patch": "@@ -1,2 +1,4 @@\n alpha\n+INSERTED\n beta\n-gamma\n+GAMMA"
        },
        {
          "filename": "assets/logo.png",
          "status": "added"
        }
      ]
    }"#;

    #[test]
    fn compare_parses_fixture() {
        let raw: CompareRaw = serde_json::from_str(COMPARE_FIXTURE).expect("fixture parses");
        assert_eq!(raw.files.len(), 2);

        let a = &raw.files[0];
        assert_eq!(a.filename, "src/a.rs");
        assert_eq!(a.status, "modified");
        assert!(a.patch.as_deref().unwrap().contains("+INSERTED"));

        // Binary/added file with no patch -> None via #[serde(default)].
        let logo = &raw.files[1];
        assert_eq!(logo.filename, "assets/logo.png");
        assert_eq!(logo.status, "added");
        assert!(logo.patch.is_none());
    }

    #[test]
    fn compare_fixture_parses_merge_base() {
        let raw: CompareRaw = serde_json::from_str(COMPARE_FIXTURE).expect("fixture parses");
        assert_eq!(raw.merge_base_commit.unwrap().sha, "abc123");
        // `files` still parse exactly as before alongside the new field.
        assert_eq!(raw.files.len(), 2);
        assert_eq!(raw.files[0].filename, "src/a.rs");
    }

    #[test]
    fn compare_fixture_without_merge_base_is_none() {
        // The #[serde(default)] contract compare() relies on: older/partial
        // responses without merge_base_commit still deserialize.
        let json = r#"{
          "status": "ahead",
          "files": [
            { "filename": "src/a.rs", "status": "modified" }
          ]
        }"#;
        let raw: CompareRaw = serde_json::from_str(json).expect("parses");
        assert!(raw.merge_base_commit.is_none());
        assert_eq!(raw.files.len(), 1);
    }

    const REVIEW_COMMENTS_FIXTURE: &str = r#"[
      {
        "id": 9001,
        "path": "src/lib.rs",
        "side": "RIGHT",
        "line": 5,
        "start_line": 3,
        "body": "ranged note"
      },
      {
        "id": 9002,
        "path": "src/lib.rs",
        "side": null,
        "line": null,
        "start_line": null,
        "body": ""
      }
    ]"#;

    #[test]
    fn review_comments_parse_fixture() {
        let comments: Vec<ReviewComment> =
            serde_json::from_str(REVIEW_COMMENTS_FIXTURE).expect("fixture parses");
        assert_eq!(comments.len(), 2);

        let full = &comments[0];
        assert_eq!(full.id, 9001);
        assert_eq!(full.path, "src/lib.rs");
        assert_eq!(full.side.as_deref(), Some("RIGHT"));
        assert_eq!(full.line, Some(5));
        assert_eq!(full.start_line, Some(3));
        assert_eq!(full.body, "ranged note");

        // Minimal item: null anchor fields land as None, body defaults to "".
        let minimal = &comments[1];
        assert_eq!(minimal.id, 9002);
        assert!(minimal.side.is_none());
        assert!(minimal.line.is_none());
        assert!(minimal.start_line.is_none());
        assert_eq!(minimal.body, "");
    }
}
