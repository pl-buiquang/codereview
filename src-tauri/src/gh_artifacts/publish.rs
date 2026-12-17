use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};

use super::inline::{self, Remote};
use crate::error::{AppError, AppResult};

pub const MAX_ASSET_BYTES: u64 = 10 * 1024 * 1024;
const BLOCKED_SHOWN: usize = 3;

pub fn kind_for(path: &Path) -> Option<&'static str> {
    match path.extension()?.to_str()?.to_ascii_lowercase().as_str() {
        "md" | "markdown" => Some("generic"),
        "html" | "htm" => Some("embedded_html"),
        _ => None,
    }
}

pub fn static_path(page: &Path) -> PathBuf {
    let stem = page
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_default();
    page.with_file_name(format!("{stem}.static.html"))
}

fn modified(p: &Path) -> Option<std::time::SystemTime> {
    std::fs::metadata(p).and_then(|m| m.modified()).ok()
}

pub fn fresh_static(page: &Path) -> Option<PathBuf> {
    let s = static_path(page);
    match (modified(&s), modified(page)) {
        (Some(a), Some(b)) if a >= b => Some(s),
        _ => None,
    }
}

pub fn needs_render(html: &str) -> bool {
    html.contains("class=\"mermaid\"")
}

fn tail(s: &str, n: usize) -> String {
    let t = s.trim();
    let start = t.char_indices().rev().nth(n).map_or(0, |(i, _)| i);
    t[start..].to_string()
}

pub fn render_static(page: &Path) -> AppResult<PathBuf> {
    let assets = crate::explainer::ensure_assets(&crate::explainer::root()?)?;
    if !assets.join("node_modules").join("playwright").is_dir() {
        return Err(AppError::Other(format!(
            "drawing the diagrams needs Playwright: run `npm install --prefix {}` (generating an explainer installs it)",
            assets.display()
        )));
    }
    let out = Command::new(crate::tools::node_bin())
        .arg(assets.join("check.mjs"))
        .arg("--static-only")
        .arg(page)
        .current_dir(&assets)
        .output()
        .map_err(|e| AppError::Other(format!("can't run node: {e}")))?;
    match fresh_static(page) {
        Some(p) if out.status.success() => Ok(p),
        _ => {
            let log = format!(
                "{}\n{}",
                String::from_utf8_lossy(&out.stdout),
                String::from_utf8_lossy(&out.stderr)
            );
            Err(AppError::Other(format!(
                "couldn't draw the diagrams: {}",
                tail(&log, 300)
            )))
        }
    }
}

static TMP: AtomicU64 = AtomicU64::new(0);

pub fn curl_fetch(url: &str) -> Option<Remote> {
    let tmp = std::env::temp_dir().join(format!(
        "cr-asset-{}-{}",
        std::process::id(),
        TMP.fetch_add(1, Ordering::Relaxed)
    ));
    let out = Command::new(crate::tools::curl_bin())
        .args([
            "-fsSL",
            "--proto",
            "=http,https",
            "--proto-redir",
            "=https",
            "--max-time",
            "20",
            "--max-filesize",
            &MAX_ASSET_BYTES.to_string(),
            "-w",
            "%{content_type}",
            "-o",
        ])
        .arg(&tmp)
        .arg("--")
        .arg(url)
        .output()
        .ok();
    let bytes = std::fs::read(&tmp).ok();
    let _ = std::fs::remove_file(&tmp);
    let out = out.filter(|o| o.status.success())?;
    Some(Remote {
        mime: String::from_utf8_lossy(&out.stdout).trim().to_string(),
        bytes: bytes?,
    })
}

#[derive(Debug)]
pub struct Source {
    pub kind: &'static str,
    pub path: PathBuf,
    pub text: String,
    pub warnings: Vec<String>,
}

fn read(path: &Path) -> AppResult<String> {
    std::fs::read_to_string(path)
        .map_err(|e| AppError::Other(format!("can't read {}: {e}", path.display())))
}

pub fn select(path: &Path, render: bool) -> AppResult<Source> {
    select_with(path, render, &render_static)
}

pub fn select_with(
    path: &Path,
    render: bool,
    renderer: &dyn Fn(&Path) -> AppResult<PathBuf>,
) -> AppResult<Source> {
    let kind = kind_for(path).ok_or_else(|| {
        AppError::Other("only .md and .html files can be published as PR artifacts".into())
    })?;
    let text = read(path)?;
    let mut warnings = Vec::new();
    if kind == "generic" {
        let n = inline::relative_md_images(&text);
        if n > 0 {
            warnings.push(format!(
                "{n} relative image reference(s) won't resolve on GitHub; use an HTML file to embed them"
            ));
        }
        return Ok(Source {
            kind,
            path: path.to_path_buf(),
            text,
            warnings,
        });
    }
    if let Some(s) = fresh_static(path) {
        return Ok(Source {
            kind,
            text: read(&s)?,
            path: s,
            warnings,
        });
    }
    if needs_render(&text) {
        if render {
            match renderer(path) {
                Ok(s) => {
                    return Ok(Source {
                        kind,
                        text: read(&s)?,
                        path: s,
                        warnings,
                    })
                }
                Err(e) => warnings.push(format!("mermaid diagrams won't render on GitHub: {e}")),
            }
        } else {
            warnings.push(
                "mermaid diagrams won't render on GitHub until they are drawn: use Push now".into(),
            );
        }
    }
    Ok(Source {
        kind,
        path: path.to_path_buf(),
        text,
        warnings,
    })
}

pub fn body(src: &Source) -> (String, Vec<String>) {
    body_with(src, &mut curl_fetch)
}

pub fn body_with(src: &Source, fetch: &mut inline::Fetch<'_>) -> (String, Vec<String>) {
    let mut warnings = src.warnings.clone();
    if src.kind == "generic" {
        return (src.text.clone(), warnings);
    }
    let dir = src.path.parent().unwrap_or(Path::new("."));
    let out = inline::inline_html(&src.text, dir, fetch);
    if !out.blocked.is_empty() {
        let shown: Vec<&str> = out
            .blocked
            .iter()
            .take(BLOCKED_SHOWN)
            .map(String::as_str)
            .collect();
        let more = out.blocked.len().saturating_sub(BLOCKED_SHOWN);
        warnings.push(format!(
            "GitHub blocks remote scripts and resources it couldn't embed: {}{}",
            shown.join(", "),
            if more > 0 {
                format!(" (+{more} more)")
            } else {
                String::new()
            }
        ));
    }
    (out.html, warnings)
}
