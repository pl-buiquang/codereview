use std::path::{Path, PathBuf};
use std::process::Command;

use crate::error::{AppError, AppResult};

const FILES: &[(&str, &str, bool)] = &[
    (
        "bin/_shadow_lib.sh",
        include_str!("../../../skills/shadow-eval/bin/_shadow_lib.sh"),
        false,
    ),
    (
        "bin/gh",
        include_str!("../../../skills/shadow-eval/bin/gh"),
        true,
    ),
    (
        "bin/cr",
        include_str!("../../../skills/shadow-eval/bin/cr"),
        true,
    ),
    (
        "bin/notify",
        include_str!("../../../skills/shadow-eval/bin/notify"),
        true,
    ),
    (
        "scripts/shadow-eval.sh",
        include_str!("../../../skills/shadow-eval/scripts/shadow-eval.sh"),
        true,
    ),
];

pub const ORACLE_PROMPT: &str = include_str!("../../../skills/shadow-eval/prompts/oracle.md");
pub const MERGE_PROMPT: &str = include_str!("../../../skills/shadow-eval/prompts/merge.md");

pub fn tools_dir(scratch: &Path) -> PathBuf {
    scratch.join(".tools")
}

pub fn install(scratch: &Path) -> AppResult<PathBuf> {
    let root = tools_dir(scratch);
    for (rel, body, exec) in FILES {
        let path = root.join(rel);
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        std::fs::write(&path, body)?;
        #[cfg(unix)]
        if *exec {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755))?;
        }
        #[cfg(not(unix))]
        let _ = exec;
    }
    Ok(root)
}

fn sh_path(p: &str) -> String {
    if cfg!(windows) {
        p.strip_prefix(r"\\?\").unwrap_or(p).replace('\\', "/")
    } else {
        p.to_string()
    }
}

pub fn script(scratch: &Path, args: &[&str]) -> AppResult<String> {
    let script = tools_dir(scratch).join("scripts/shadow-eval.sh");
    let mut cmd = Command::new("sh");
    cmd.arg(sh_path(&script.display().to_string()))
        .args(args.iter().map(|a| sh_path(a)))
        .env("GIT_OPTIONAL_LOCKS", "0");
    if let Some(path) = crate::commands::focus::child_path() {
        cmd.env("PATH", path);
    }
    let out = cmd
        .output()
        .map_err(|e| AppError::Other(format!("shadow-eval.sh: {e}")))?;
    if !out.status.success() {
        return Err(AppError::Other(format!(
            "shadow-eval.sh {}: {}",
            args.first().copied().unwrap_or(""),
            String::from_utf8_lossy(&out.stderr).trim()
        )));
    }
    Ok(String::from_utf8_lossy(&out.stdout).trim().to_string())
}

pub fn parse_env(text: &str) -> Vec<(String, String)> {
    text.lines()
        .filter_map(|l| l.split_once('='))
        .map(|(k, v)| (k.to_string(), v.to_string()))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn installs_executable_tools_and_runs_the_script() {
        let scratch = std::env::temp_dir().join(format!("cr-shadow-assets-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&scratch);
        std::fs::create_dir_all(&scratch).unwrap();
        let root = install(&scratch).unwrap();
        assert!(root.join("bin/gh").is_file());
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(root.join("bin/gh"))
                .unwrap()
                .permissions()
                .mode();
            assert_eq!(mode & 0o111, 0o111);
        }
        let out = script(&scratch, &["env", "--out", &scratch.display().to_string()]).unwrap();
        let env = parse_env(&out);
        let get = |k: &str| env.iter().find(|(key, _)| key == k).map(|(_, v)| v.clone());
        assert_eq!(
            get("GH_CONFIG_DIR").map(|v| v.replace('\\', "/")),
            Some(
                scratch
                    .join("gh-empty")
                    .display()
                    .to_string()
                    .replace('\\', "/")
            )
        );
        assert_eq!(get("GH_TOKEN"), Some(String::new()));
        let path = get("PATH").unwrap().replace('\\', "/");
        let marker = "/.tools/bin:";
        let head = &path[..path.find(marker).expect("tools bin leads PATH") + marker.len()];
        assert!(
            head.contains(&format!("cr-shadow-assets-{}", std::process::id())),
            "{head}"
        );
        assert!(head.matches(':').count() <= 2, "{head}");
        assert!(script(&scratch, &["nope"]).is_err());
        let _ = std::fs::remove_dir_all(&scratch);
    }

    #[test]
    fn the_prompts_name_their_sections() {
        assert!(ORACLE_PROMPT.contains("### Verdict"));
        assert!(MERGE_PROMPT.contains("### Reviewer disagreements"));
    }
}
