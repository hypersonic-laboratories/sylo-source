//! The Changes pane beside a coding session (apps/app/src/apps/code/ChangesPane.web.tsx): what git says changed in the session's folder on this computer, and
//! one file's diff. The git command-line tool runs with fixed arguments only (the page names a folder and a path, never an argument): hooks, the file-system
//! monitor, external diff drivers and text conversion are off, pathspecs are literal, no prompt is shown, 30 seconds and 8 MB at most. The page parses what
//! git printed (apps/app/src/apps/code/changes-parse.ts). The commands are the main window's alone (capabilities/changes.json).

use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use serde_json::{Value, json};

/// The commands this module answers.
pub const COMMANDS: &[&str] = &["changes_review", "changes_diff"];

const TIMEOUT: Duration = Duration::from_secs(30);
const MAX_OUTPUT: usize = 8 * 1024 * 1024;
/// Git's empty tree: what a repository with no commit yet is compared with.
const EMPTY_TREE: &str = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

/// What one run of git came back with: its exit code and what it printed (cut at `MAX_OUTPUT`), or None when git could not run (not installed) or took too long.
fn git(folder: &Path, args: &[&str]) -> Option<(i32, String)> {
    let mut child = Command::new("git")
        .args(["-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", "--literal-pathspecs"])
        .args(args)
        .current_dir(folder)
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_OPTIONAL_LOCKS", "0")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let mut stdout = child.stdout.take()?;
    let reader = std::thread::spawn(move || {
        let mut out = Vec::new();
        let _ = (&mut stdout).take(MAX_OUTPUT as u64).read_to_end(&mut out);
        out
    });
    let started = Instant::now();
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if started.elapsed() > TIMEOUT => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
            Ok(None) => std::thread::sleep(Duration::from_millis(10)),
            Err(_) => return None,
        }
    };
    let out = reader.join().ok()?;
    Some((status.code().unwrap_or(-1), String::from_utf8_lossy(&out).into_owned()))
}

/// The session's folder on this computer (`~` is the home folder): None when it is not an absolute folder here.
fn folder_of(asked: &str) -> Option<PathBuf> {
    let home = std::env::var_os("HOME").map(PathBuf::from)?;
    let asked = asked.trim();
    if asked.is_empty() || asked.contains('\0') {
        return None;
    }
    let path = if asked == "~" {
        home
    } else if let Some(rest) = asked.strip_prefix("~/") {
        home.join(rest)
    } else {
        PathBuf::from(asked)
    };
    (path.is_absolute() && path.is_dir()).then_some(path)
}

/// A path the page asked about: relative to the repository, no `..`, no NUL, never absolute.
fn safe_path(path: &str) -> bool {
    !path.is_empty() && !path.contains('\0') && !path.starts_with('/') && !path.split('/').any(|part| part == "..")
}

/// What is compared with: HEAD, or the empty tree before the first commit.
fn against(root: &Path) -> &'static str {
    match git(root, &["rev-parse", "--verify", "--quiet", "HEAD"]) {
        Some((0, _)) => "HEAD",
        _ => EMPTY_TREE,
    }
}

#[tauri::command]
async fn changes_review(folder: String) -> Value {
    let Some(folder) = folder_of(&folder) else {
        return json!({"ok": true, "repo": false, "installed": true});
    };
    let Some((code, top)) = git(&folder, &["rev-parse", "--show-toplevel"]) else {
        return json!({"ok": true, "repo": false, "installed": false});
    };
    if code != 0 {
        return json!({"ok": true, "repo": false, "installed": true});
    }
    let root = PathBuf::from(top.trim());
    let prefix = git(&folder, &["rev-parse", "--show-prefix"]).map(|(_, p)| p.trim().to_string()).unwrap_or_default();
    // the session's folder alone when it is inside a bigger repository
    let scope = if prefix.is_empty() { ".".to_string() } else { prefix.clone() };
    let status = git(&root, &["status", "--porcelain=v2", "-z", "--branch", "--untracked-files=all", "--ignore-submodules=dirty", "--", &scope])
        .map(|(_, s)| s)
        .unwrap_or_default();
    let base = against(&root);
    let numstat = git(&root, &["diff", base, "--numstat", "-z", "--no-ext-diff", "--no-textconv", "--no-color", "--no-renames", "--", &scope])
        .map(|(_, s)| s)
        .unwrap_or_default();
    json!({"ok": true, "repo": true, "installed": true, "root": root.to_string_lossy(), "prefix": prefix, "status": status, "numstat": numstat})
}

#[tauri::command]
async fn changes_diff(folder: String, path: String, untracked: bool) -> Value {
    if !safe_path(&path) {
        return json!({"ok": false, "code": "ERR_INVALID"});
    }
    let Some(folder) = folder_of(&folder) else {
        return json!({"ok": false, "code": "ERR_NOT_FOUND"});
    };
    let Some((0, top)) = git(&folder, &["rev-parse", "--show-toplevel"]) else {
        return json!({"ok": false, "code": "ERR_NOT_FOUND"});
    };
    let root = PathBuf::from(top.trim());
    // the whole file as context, so the pane folds what did not change itself
    let out = if untracked {
        // a new file against nothing: git exits 1 when the two differ, which a new file always does
        git(&root, &["diff", "--no-index", "--no-ext-diff", "--no-textconv", "--no-color", "-U100000", "--", "/dev/null", &path])
    } else {
        let base = against(&root);
        git(
            &root,
            &["-c", "diff.suppressBlankEmpty=false", "diff", base, "--no-ext-diff", "--no-textconv", "--no-color", "--no-renames", "-U100000", "--", &path],
        )
    };
    match out {
        Some((code, diff)) if code == 0 || code == 1 => json!({"ok": true, "diff": diff}),
        _ => json!({"ok": false, "code": "ERR_GIT"}),
    }
}

/// The commands' handler: exactly `COMMANDS`.
pub fn handler() -> impl Fn(tauri::ipc::Invoke) -> bool + Send + Sync + 'static {
    tauri::generate_handler![changes_review, changes_diff]
}

#[cfg(test)]
mod tests {
    use super::{folder_of, safe_path};

    #[test]
    fn takes_only_a_relative_path_inside_the_repository() {
        assert!(safe_path("src/main.rs"));
        assert!(safe_path("a b/c.txt"));
        assert!(!safe_path(""));
        assert!(!safe_path("/etc/passwd"));
        assert!(!safe_path("../outside"));
        assert!(!safe_path("src/../../outside"));
        assert!(!safe_path("nul\0byte"));
    }

    #[test]
    fn reads_the_session_folder_only_where_this_computer_has_it() {
        assert!(folder_of("~").is_some());
        assert!(folder_of("relative").is_none());
        assert!(folder_of("/no/such/folder/here").is_none());
        assert!(folder_of("").is_none());
    }
}
