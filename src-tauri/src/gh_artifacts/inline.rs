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

fn is_remote(reference: &str) -> bool {
    let r = reference.trim().to_ascii_lowercase();
    r.is_empty()
        || r.starts_with('#')
        || r.starts_with('/')
        || r.contains("://")
        || ["data:", "mailto:", "javascript:", "blob:", "about:", "tel:"]
            .iter()
            .any(|p| r.starts_with(p))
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
        "svg" => "image/svg+xml",
        "ico" => "image/x-icon",
        "mp4" => "video/mp4",
        "webm" => "video/webm",
        "woff" => "font/woff",
        "woff2" => "font/woff2",
        "ttf" => "font/ttf",
        "css" => "text/css",
        "js" | "mjs" => "text/javascript",
        _ => return None,
    })
}

fn data_uri(path: &Path) -> Option<String> {
    let mime = mime(path)?;
    let bytes = std::fs::read(path).ok()?;
    Some(format!("data:{mime};base64,{}", STANDARD.encode(bytes)))
}

fn css_urls(css: &str, dir: &Path, base: &Path) -> String {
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
        match local(unquoted, dir, base).and_then(|p| data_uri(&p)) {
            Some(uri) => out.push_str(&uri),
            None => out.push_str(&css[open..close]),
        }
        pos = close;
    }
    out.push_str(&css[pos..]);
    out
}

pub fn inline_html(html: &str, base_dir: &Path) -> String {
    let base = base_dir
        .canonicalize()
        .unwrap_or_else(|_| base_dir.to_path_buf());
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
                if tag.name == "style" {
                    out.push_str(tag.text);
                    out.push_str(&css_urls(&html[end..body_end], &base, &base));
                    out.push_str(&html[body_end..close_end]);
                } else if let Some(js) = tag
                    .attr("src")
                    .and_then(|src| local(src, &base, &base))
                    .and_then(|p| std::fs::read_to_string(p).ok())
                {
                    out.push_str(&tag.without("src"));
                    out.push_str(&js.replace("</script", "<\\/script"));
                    out.push_str("</script>");
                } else {
                    out.push_str(&html[start..close_end]);
                }
                pos = close_end;
            }
            "link" => {
                let is_css = tag
                    .attr("rel")
                    .is_some_and(|r| r.to_ascii_lowercase().contains("stylesheet"));
                let file = tag.attr("href").and_then(|h| local(h, &base, &base));
                match (is_css, file) {
                    (true, Some(path)) => match std::fs::read_to_string(&path) {
                        Ok(css) => {
                            let dir = path.parent().unwrap_or(&base).to_path_buf();
                            out.push_str("<style>");
                            out.push_str(
                                &css_urls(&css, &dir, &base).replace("</style", "<\\/style"),
                            );
                            out.push_str("</style>");
                        }
                        Err(_) => out.push_str(tag.text),
                    },
                    (false, Some(path)) => out.push_str(
                        &tag.rewrite(|name, _| (name == "href").then(|| data_uri(&path)).flatten()),
                    ),
                    _ => out.push_str(tag.text),
                }
                pos = end;
            }
            _ => {
                out.push_str(&tag.rewrite(|name, value| match name {
                    "src" | "poster" => local(value, &base, &base).and_then(|p| data_uri(&p)),
                    "style" => Some(css_urls(value, &base, &base)),
                    _ => None,
                }));
                pos = end;
            }
        }
    }
    out.push_str(&html[pos..]);
    out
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

    #[test]
    fn local_assets_are_inlined() {
        let d = dir();
        let html = r#"<html><head><link rel="stylesheet" href="css/site.css"><script src="app.js" type="module"></script></head>
<body><img src="./shot.png" alt="x"><div style="background:url(shot.png)"></div></body></html>"#;
        let out = inline_html(html, &d);
        assert!(!out.contains("css/site.css"));
        assert!(out.contains("<style>body{background:url(data:image/png;base64,"));
        assert!(out.contains(r#"<script type="module">console.log('<\/script>')</script>"#));
        assert!(out.contains(r#"<img src="data:image/png;base64,iVBORw==" alt="x">"#));
        assert!(out.contains("background:url(data:image/png;base64,iVBORw==)"));
    }

    #[test]
    fn remote_and_outside_references_are_kept() {
        let d = dir();
        let outside = d
            .parent()
            .unwrap()
            .join(format!("cr-outside-{}.png", std::process::id()));
        std::fs::write(&outside, [1, 2, 3]).unwrap();
        let html = format!(
            r#"<img src="https://example.com/a.png"><img src="../{}"><script src="//cdn.example.com/x.js"></script><a href="x.html">x</a>"#,
            outside.file_name().unwrap().to_string_lossy()
        );
        let out = inline_html(&html, &d);
        assert_eq!(out, html);
    }

    #[test]
    fn inline_scripts_and_comments_pass_through() {
        let d = dir();
        let html = "<!-- <img src=\"shot.png\"> --><script type=\"module\">const a = '<img src=\"shot.png\">';</script>";
        assert_eq!(inline_html(html, &d), html);
    }

    #[test]
    fn counts_relative_markdown_images() {
        let md = "![a](./a.png) ![b](https://x/b.png) [link](c.md) <img src=\"d.png\"> ![e](data:image/png;base64,x)";
        assert_eq!(relative_md_images(md), 2);
    }
}
