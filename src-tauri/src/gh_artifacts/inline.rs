use std::path::{Path, PathBuf};

use base64::{engine::general_purpose::STANDARD, Engine};

struct Attr {
    name: String,
    span: (usize, usize),
    value: Option<(usize, usize)>,
}

struct Tag<'a> {
    text: &'a str,
    name: String,
    attrs: Vec<Attr>,
}

impl Tag<'_> {
    fn attr(&self, name: &str) -> Option<&str> {
        self.attrs
            .iter()
            .find(|a| a.name == name)
            .and_then(|a| a.value.map(|(s, e)| &self.text[s..e]))
    }

    fn rewrite(&self, f: impl Fn(&str, &str) -> Option<String>) -> String {
        let mut out = String::with_capacity(self.text.len());
        let mut pos = 0;
        for a in &self.attrs {
            let Some((s, e)) = a.value else { continue };
            if let Some(new) = f(&a.name, &self.text[s..e]) {
                out.push_str(&self.text[pos..s]);
                out.push_str(&new);
                pos = e;
            }
        }
        out.push_str(&self.text[pos..]);
        out
    }

    fn without(&self, name: &str) -> String {
        let mut out = String::with_capacity(self.text.len());
        let mut pos = 0;
        for a in self.attrs.iter().filter(|a| a.name == name) {
            out.push_str(&self.text[pos..a.span.0]);
            pos = a.span.1;
            while self
                .text
                .as_bytes()
                .get(pos)
                .is_some_and(u8::is_ascii_whitespace)
            {
                pos += 1;
            }
        }
        out.push_str(&self.text[pos..]);
        out
    }
}

fn parse_tag(s: &str) -> Option<Tag<'_>> {
    let b = s.as_bytes();
    if b.first() != Some(&b'<') {
        return None;
    }
    let mut i = 1;
    while i < b.len() && (b[i].is_ascii_alphanumeric() || b[i] == b'-') {
        i += 1;
    }
    if i == 1 {
        return None;
    }
    let name = s[1..i].to_ascii_lowercase();
    let mut attrs = Vec::new();
    loop {
        while i < b.len() && b[i].is_ascii_whitespace() {
            i += 1;
        }
        if i >= b.len() {
            return None;
        }
        if b[i] == b'>' {
            i += 1;
            break;
        }
        if b[i] == b'/' {
            i += 1;
            continue;
        }
        let start = i;
        while i < b.len() && !b[i].is_ascii_whitespace() && !matches!(b[i], b'=' | b'>' | b'/') {
            i += 1;
        }
        let attr_name = s[start..i].to_ascii_lowercase();
        while i < b.len() && b[i].is_ascii_whitespace() {
            i += 1;
        }
        let mut value = None;
        if i < b.len() && b[i] == b'=' {
            i += 1;
            while i < b.len() && b[i].is_ascii_whitespace() {
                i += 1;
            }
            if i < b.len() && matches!(b[i], b'"' | b'\'') {
                let q = b[i];
                let vs = i + 1;
                let ve = vs + s[vs..].bytes().position(|c| c == q)?;
                value = Some((vs, ve));
                i = ve + 1;
            } else {
                let vs = i;
                while i < b.len() && !b[i].is_ascii_whitespace() && b[i] != b'>' {
                    i += 1;
                }
                value = Some((vs, i));
            }
        }
        if attr_name.is_empty() {
            i += 1;
            continue;
        }
        attrs.push(Attr {
            name: attr_name,
            span: (start, i),
            value,
        });
    }
    Some(Tag {
        text: &s[..i],
        name,
        attrs,
    })
}

fn find_ci(hay: &str, needle: &str) -> Option<usize> {
    hay.to_ascii_lowercase().find(needle)
}

fn is_skippable(reference: &str) -> bool {
    let r = reference.trim().to_ascii_lowercase();
    r.is_empty()
        || r.starts_with('#')
        || ["data:", "mailto:", "javascript:", "blob:", "about:", "tel:"]
            .iter()
            .any(|p| r.starts_with(p))
}

fn is_remote(reference: &str) -> bool {
    let r = reference.trim().to_ascii_lowercase();
    is_skippable(&r) || r.starts_with('/') || r.contains("://")
}

fn remote_url(reference: &str, page: Option<&url::Url>) -> Option<url::Url> {
    let r = reference.trim();
    let parsed = if r.starts_with("//") {
        url::Url::parse(&format!("https:{r}")).ok()
    } else if r.contains("://") {
        url::Url::parse(r).ok()
    } else {
        page.and_then(|p| p.join(r).ok())
    }?;
    matches!(parsed.scheme(), "http" | "https").then_some(parsed)
}

fn local(reference: &str, dir: &Path, base: &Path) -> Option<PathBuf> {
    if is_remote(reference) {
        return None;
    }
    let clean = reference.trim().split(['?', '#']).next()?;
    let path = dir.join(clean).canonicalize().ok()?;
    (path.starts_with(base) && path.is_file()).then_some(path)
}

fn mime(path: &Path) -> Option<&'static str> {
    let ext = path.extension()?.to_str()?.to_ascii_lowercase();
    Some(match ext.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "avif" => "image/avif",
        "svg" => "image/svg+xml",
        "ico" => "image/x-icon",
        "mp4" => "video/mp4",
        "webm" => "video/webm",
        "woff" => "font/woff",
        "woff2" => "font/woff2",
        "ttf" => "font/ttf",
        "otf" => "font/otf",
        "css" => "text/css",
        "js" | "mjs" => "text/javascript",
        _ => return None,
    })
}

fn encode(mime: &str, bytes: &[u8]) -> String {
    format!("data:{mime};base64,{}", STANDARD.encode(bytes))
}

fn data_uri(path: &Path) -> Option<String> {
    let mime = mime(path)?;
    let bytes = std::fs::read(path).ok()?;
    Some(encode(mime, &bytes))
}

pub struct Remote {
    pub mime: String,
    pub bytes: Vec<u8>,
}

pub type Fetch<'a> = dyn FnMut(&str) -> Option<Remote> + 'a;

#[derive(Debug, Default, PartialEq)]
pub struct Inlined {
    pub html: String,
    pub fetched: usize,
    pub blocked: Vec<String>,
}

pub const REMOTE_BUDGET: usize = 25 * 1024 * 1024;

fn asset_mime(remote: &Remote, url: &url::Url) -> Option<String> {
    let declared = remote
        .mime
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    if declared.starts_with("image/") || declared.starts_with("font/") || declared.contains("font")
    {
        return Some(declared);
    }
    mime(Path::new(url.path()))
        .filter(|m| m.starts_with("image/") || m.starts_with("font/"))
        .map(String::from)
}

struct Ctx<'f, 'a> {
    base: PathBuf,
    fetch: &'f mut Fetch<'a>,
    budget: usize,
    fetched: usize,
    blocked: Vec<String>,
}

impl Ctx<'_, '_> {
    fn block(&mut self, what: String) {
        if !self.blocked.contains(&what) {
            self.blocked.push(what);
        }
    }

    fn download(&mut self, url: &url::Url) -> Option<Remote> {
        if self.budget == 0 {
            self.block(url.to_string());
            return None;
        }
        match (self.fetch)(url.as_str()) {
            Some(r) if r.bytes.len() <= self.budget => {
                self.budget -= r.bytes.len();
                self.fetched += 1;
                Some(r)
            }
            _ => {
                self.block(url.to_string());
                None
            }
        }
    }

    fn asset(&mut self, reference: &str, dir: &Path, page: Option<&url::Url>) -> Option<String> {
        if is_skippable(reference) {
            return None;
        }
        if let Some(url) = remote_url(reference, page) {
            let remote = self.download(&url)?;
            return match asset_mime(&remote, &url) {
                Some(m) => Some(encode(&m, &remote.bytes)),
                None => {
                    self.block(url.to_string());
                    None
                }
            };
        }
        if page.is_some() {
            return None;
        }
        let base = self.base.clone();
        local(reference, dir, &base).and_then(|p| data_uri(&p))
    }

    fn css_urls(&mut self, css: &str, dir: &Path, page: Option<&url::Url>) -> String {
        let mut out = String::with_capacity(css.len());
        let mut pos = 0;
        while let Some(off) = find_ci(&css[pos..], "url(") {
            let open = pos + off + 4;
            let Some(close) = css[open..].find(')').map(|o| open + o) else {
                break;
            };
            let raw = css[open..close].trim();
            let unquoted = raw.trim_matches(|c| c == '"' || c == '\'');
            out.push_str(&css[pos..open]);
            match self.asset(unquoted, dir, page) {
                Some(uri) => out.push_str(&uri),
                None => out.push_str(&css[open..close]),
            }
            pos = close;
        }
        out.push_str(&css[pos..]);
        out
    }

    fn stylesheet(&mut self, href: &str) -> Option<String> {
        if let Some(url) = remote_url(href, None) {
            let remote = self.download(&url)?;
            let css = String::from_utf8_lossy(&remote.bytes).into_owned();
            let base = self.base.clone();
            return Some(self.css_urls(&css, &base, Some(&url)));
        }
        let base = self.base.clone();
        let path = local(href, &base, &base)?;
        let css = std::fs::read_to_string(&path).ok()?;
        let dir = path.parent().unwrap_or(&base).to_path_buf();
        Some(self.css_urls(&css, &dir, None))
    }

    fn remote_imports(&mut self, js: &str) {
        for pat in [
            "from \"",
            "from '",
            "import(\"",
            "import('",
            "import \"",
            "import '",
        ] {
            let mut rest = js;
            while let Some(i) = rest.find(pat) {
                let after = &rest[i + pat.len()..];
                let quote = pat.chars().last().unwrap_or('"');
                let target = after.split(quote).next().unwrap_or("");
                if remote_url(target, None).is_some() {
                    self.block(target.to_string());
                }
                rest = &after[target.len().min(after.len())..];
            }
        }
    }
}

pub fn inline_html(html: &str, base_dir: &Path, fetch: &mut Fetch<'_>) -> Inlined {
    let base = base_dir
        .canonicalize()
        .unwrap_or_else(|_| base_dir.to_path_buf());
    let mut cx = Ctx {
        base: base.clone(),
        fetch,
        budget: REMOTE_BUDGET,
        fetched: 0,
        blocked: Vec::new(),
    };
    let mut out = String::with_capacity(html.len());
    let mut pos = 0;
    while let Some(off) = html[pos..].find('<') {
        let start = pos + off;
        out.push_str(&html[pos..start]);
        if html[start..].starts_with("<!--") {
            let end = html[start..]
                .find("-->")
                .map(|o| start + o + 3)
                .unwrap_or(html.len());
            out.push_str(&html[start..end]);
            pos = end;
            continue;
        }
        let Some(tag) = parse_tag(&html[start..]) else {
            out.push('<');
            pos = start + 1;
            continue;
        };
        let end = start + tag.text.len();
        match tag.name.as_str() {
            "script" | "style" => {
                let closing = format!("</{}", tag.name);
                let close = find_ci(&html[end..], &closing).map(|o| end + o);
                let close_end = close
                    .and_then(|c| html[c..].find('>').map(|o| c + o + 1))
                    .unwrap_or(html.len());
                let body_end = close.unwrap_or(html.len());
                let body = &html[end..body_end];
                if tag.name == "style" {
                    out.push_str(tag.text);
                    out.push_str(&cx.css_urls(body, &base, None));
                    out.push_str(&html[body_end..close_end]);
                } else if let Some(src) = tag.attr("src") {
                    match local(src, &base, &base).and_then(|p| std::fs::read_to_string(p).ok()) {
                        Some(js) => {
                            cx.remote_imports(&js);
                            out.push_str(&tag.without("src"));
                            out.push_str(&js.replace("</script", "<\\/script"));
                            out.push_str("</script>");
                        }
                        None => {
                            if remote_url(src, None).is_some() {
                                cx.block(src.trim().to_string());
                            }
                            out.push_str(&html[start..close_end]);
                        }
                    }
                } else {
                    cx.remote_imports(body);
                    out.push_str(&html[start..close_end]);
                }
                pos = close_end;
            }
            "link" => {
                let is_css = tag
                    .attr("rel")
                    .is_some_and(|r| r.to_ascii_lowercase().contains("stylesheet"));
                let href = tag.attr("href").unwrap_or("").to_string();
                if is_css {
                    match cx.stylesheet(&href) {
                        Some(css) => {
                            out.push_str("<style>");
                            out.push_str(&css.replace("</style", "<\\/style"));
                            out.push_str("</style>");
                        }
                        None => out.push_str(tag.text),
                    }
                } else {
                    let uri = cx.asset(&href, &base, None);
                    out.push_str(
                        &tag.rewrite(|name, _| (name == "href").then(|| uri.clone()).flatten()),
                    );
                }
                pos = end;
            }
            _ => {
                let mut replaced: Vec<(String, String)> = Vec::new();
                for attr in ["src", "poster", "style"] {
                    if let Some(v) = tag.attr(attr) {
                        let new = if attr == "style" {
                            Some(cx.css_urls(v, &base, None))
                        } else {
                            cx.asset(v, &base, None)
                        };
                        if let Some(n) = new {
                            replaced.push((attr.to_string(), n));
                        }
                    }
                }
                out.push_str(&tag.rewrite(|name, _| {
                    replaced
                        .iter()
                        .find(|(a, _)| a == name)
                        .map(|(_, v)| v.clone())
                }));
                pos = end;
            }
        }
    }
    out.push_str(&html[pos..]);
    Inlined {
        html: out,
        fetched: cx.fetched,
        blocked: cx.blocked,
    }
}

pub fn relative_md_images(md: &str) -> usize {
    let mut n = 0;
    let mut pos = 0;
    while let Some(off) = md[pos..].find("](") {
        let at = pos + off;
        let open = at + 2;
        let close = md[open..].find(')').map_or(md.len(), |o| open + o);
        let is_image = md[..at]
            .rfind('[')
            .is_some_and(|b| b > 0 && md.as_bytes()[b - 1] == b'!');
        let target = md[open..close].split_whitespace().next().unwrap_or("");
        if is_image && !is_remote(target) {
            n += 1;
        }
        pos = open;
    }
    let mut rest = md;
    while let Some(i) = find_ci(rest, "<img") {
        rest = &rest[i..];
        match parse_tag(rest) {
            Some(tag) => {
                if tag.attr("src").is_some_and(|s| !is_remote(s)) {
                    n += 1;
                }
                rest = &rest[tag.text.len()..];
            }
            None => rest = &rest[1..],
        }
    }
    n
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dir() -> PathBuf {
        let d = std::env::temp_dir().join(format!(
            "cr-inline-{}-{}",
            std::process::id(),
            crate::clock::millis(crate::clock::now())
        ));
        std::fs::create_dir_all(d.join("css")).unwrap();
        std::fs::write(d.join("shot.png"), [0x89, b'P', b'N', b'G']).unwrap();
        std::fs::write(d.join("app.js"), "console.log('</script>')").unwrap();
        std::fs::write(
            d.join("css/site.css"),
            "body{background:url('../shot.png')}",
        )
        .unwrap();
        d
    }

    fn offline(_: &str) -> Option<Remote> {
        None
    }

    fn run(html: &str, d: &Path) -> Inlined {
        inline_html(html, d, &mut offline)
    }

    #[test]
    fn local_assets_are_inlined() {
        let d = dir();
        let html = r#"<html><head><link rel="stylesheet" href="css/site.css"><script src="app.js" type="module"></script></head>
<body><img src="./shot.png" alt="x"><div style="background:url(shot.png)"></div></body></html>"#;
        let out = run(html, &d);
        assert!(!out.html.contains("css/site.css"));
        assert!(out
            .html
            .contains("<style>body{background:url(data:image/png;base64,"));
        assert!(out
            .html
            .contains(r#"<script type="module">console.log('<\/script>')</script>"#));
        assert!(out
            .html
            .contains(r#"<img src="data:image/png;base64,iVBORw==" alt="x">"#));
        assert!(out
            .html
            .contains("background:url(data:image/png;base64,iVBORw==)"));
        assert!(out.blocked.is_empty());
    }

    #[test]
    fn remote_images_fonts_and_stylesheets_are_downloaded() {
        let d = dir();
        let mut seen = Vec::new();
        let mut fetch = |u: &str| {
            seen.push(u.to_string());
            Some(match u {
                "https://cdn.example.com/site.css" => Remote {
                    mime: "text/css".into(),
                    bytes: b"@font-face{src:url(fonts/a.woff2)}".to_vec(),
                },
                "https://cdn.example.com/fonts/a.woff2" => Remote {
                    mime: "application/octet-stream".into(),
                    bytes: vec![1, 2],
                },
                _ => Remote {
                    mime: "image/png; charset=binary".into(),
                    bytes: vec![3],
                },
            })
        };
        let html = r#"<link rel="stylesheet" href="https://cdn.example.com/site.css"><img src="//img.example.com/a.png">"#;
        let out = inline_html(html, &d, &mut fetch);
        assert_eq!(
            out.html,
            r#"<style>@font-face{src:url(data:font/woff2;base64,AQI=)}</style><img src="data:image/png;base64,Aw==">"#
        );
        assert_eq!(out.fetched, 3);
        assert!(out.blocked.is_empty());
        assert_eq!(seen.len(), 3);
    }

    #[test]
    fn remote_scripts_and_failed_downloads_are_reported() {
        let d = dir();
        let html = r#"<img src="https://example.com/a.png"><script src="//cdn.example.com/x.js"></script><script type="module">import m from "https://cdn.jsdelivr.net/npm/m.mjs";</script>"#;
        let out = run(html, &d);
        assert_eq!(out.html, html);
        assert_eq!(
            out.blocked,
            vec![
                "https://example.com/a.png".to_string(),
                "//cdn.example.com/x.js".to_string(),
                "https://cdn.jsdelivr.net/npm/m.mjs".to_string(),
            ]
        );
    }

    #[test]
    fn non_assets_and_outside_files_are_kept() {
        let d = dir();
        let outside = d
            .parent()
            .unwrap()
            .join(format!("cr-outside-{}.png", std::process::id()));
        std::fs::write(&outside, [1, 2, 3]).unwrap();
        let mut fetch = |_: &str| {
            Some(Remote {
                mime: "text/html".into(),
                bytes: b"<html>".to_vec(),
            })
        };
        let html = format!(
            r#"<img src="../{}"><a href="https://example.com/x.html">x</a><img src="https://example.com/page">"#,
            outside.file_name().unwrap().to_string_lossy()
        );
        let out = inline_html(&html, &d, &mut fetch);
        assert_eq!(out.html, html);
        assert_eq!(out.blocked, vec!["https://example.com/page".to_string()]);
    }

    #[test]
    fn inline_scripts_and_comments_pass_through() {
        let d = dir();
        let html = "<!-- <img src=\"shot.png\"> --><script type=\"module\">const a = '<img src=\"shot.png\">';</script>";
        let out = run(html, &d);
        assert_eq!(out.html, html);
        assert!(out.blocked.is_empty());
    }

    #[test]
    fn counts_relative_markdown_images() {
        let md = "![a](./a.png) ![b](https://x/b.png) [link](c.md) <img src=\"d.png\"> ![e](data:image/png;base64,x)";
        assert_eq!(relative_md_images(md), 2);
    }
}
