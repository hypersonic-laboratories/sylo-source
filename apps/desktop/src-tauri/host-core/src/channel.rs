//! The fixed posture of a coding session that a message from Slack started (change `host-channel-origin`, Slack gateway spec 2.5 and rule 3.5).
//!
//! The posture is the host's, not the caller's: nothing in a call's arguments reaches it (`policy::channel_call` refuses the arguments that could try). A
//! session whose folder is one of this host's channel copies is a channel session wherever the call came from, so a later resume of it keeps the posture
//! (fail closed: the place is the test, never a flag a caller could leave out).
//!
//! - **Permission mode `dontAsk`**: anything not allowed below is refused, since nobody is at this Mac to answer a prompt.
//! - **Sandboxed Bash** (Claude Code's own OS sandbox): home unreadable except the working copy, the source repository's git directory and the toolchains;
//!   writes only in the copy and that git directory; the package registry the only host reached, and no command outside the sandbox but `git` and `gh`'s
//!   network commands.
//! - **Deny rules** for `.env` files and credentials.
//! - **A per-thread working copy**: a `git worktree` of the folder the person allowed, under the host's own folder; the person's checkout is never the
//!   session's working directory.
//! - **A 60-minute cap** on each program the host starts for it (`CAP_MS`, watched in `code::steer`).
//! - **Only the host's own settings load** (`--setting-sources ""`; the copy's `.claude` is also denied for writes) and no MCP server of the person's does (`--strict-mcp-config`).

use std::fs;
use std::io;
use std::path::{Component, Path, PathBuf};
use std::process::{Command, Stdio};

use serde_json::{Value, json};

/// How long a program started for a channel session may run, in milliseconds.
pub const CAP_MS: u64 = 60 * 60 * 1000;

/// The tools a channel session may use without asking; everything else is refused.
///
/// No `WebFetch` or `WebSearch`: a URL a session fetches carries what it read to any host (the sandbox's network limit covers Bash alone), and Slack's text is the one
/// input nobody at this Mac has seen. They come back only behind a domain list.
const ALLOWED_TOOLS: [&str; 5] = ["Bash", "TodoWrite", "Task", "Agent", "Skill"];

/// The files and commands a channel session may never read or run.
/// The last six keep a git or gh command from naming a program to run (`--upload-pack`, `--receive-pack`, `--exec` and their shortened forms, which git accepts, and
/// `-c key=value`, which can name `core.sshCommand`); they run in the sandbox as well, so this is a second lock.
const PRIVATE_FILE_RULES: [&str; 14] = [
    "Read(**/.env)",
    "Read(**/.env.*)",
    "Read(**/.dev.vars)",
    "Bash(env)",
    "Bash(printenv*)",
    "Bash(security *)",
    "Bash(gh auth *)",
    "Bash(gh gist *)",
    "Bash(git * --upl*)",
    "Bash(git * --rece*)",
    "Bash(git * --exe*)",
    "Bash(git * -c *)",
    "Bash(git -c *)",
    "Bash(gh * --exe*)",
];

/// Toolchains a build reads, under the home folder; none holds personal data.
const TOOLCHAIN_HOME_PATHS: [&str; 15] = [
    ".local/bin",
    ".local/share/mise",
    ".local/share/fnm",
    ".nvm/versions",
    ".volta",
    ".cargo/bin",
    ".rustup",
    "go/pkg/mod",
    ".bun/bin",
    ".deno/bin",
    ".cache/pnpm",
    ".cache/yarn",
    ".npm/_cacache",
    "Library/Caches/pnpm",
    ".gitconfig",
];

/// The one network host a sandboxed Bash reaches: the package registry a fresh copy installs from.
const ALLOWED_DOMAINS: [&str; 1] = ["registry.npmjs.org"];

// No command runs outside the sandbox (`excludedCommands` is empty): `git push` or `gh` there would run with the person's credentials and a glob rule can't say what
// they may be given. A push or a pull request from a channel session is the host's own act, if it is ever wanted.

/// Where the host keeps the working copies of channel sessions: beside the runs (which are pruned), never inside them.
pub fn root_of(runs_dir: &Path) -> PathBuf {
    runs_dir.parent().unwrap_or(runs_dir).join("channel")
}

/// Whether `path` is `root` or below it, by whole path components (`/a/channel-x` is not under `/a/channel`).
pub fn under(root: &Path, path: &str) -> bool {
    let path = Path::new(path);
    path.is_absolute() && !path.components().any(|part| part == Component::ParentDir) && path.starts_with(root)
}

/// Whether `path` names a place of the copies by a spelling `under` doesn't take (a `..` in it, or the root's name in other letters: macOS's folders are case-blind), so
/// a program given it would run with no posture. Such a folder is refused, never passed over.
pub fn resembles(root: &Path, path: &str) -> bool {
    let place = Path::new(path);
    if !place.is_absolute() || under(root, path) {
        return false;
    }
    let (lower, root) = (path.to_lowercase(), root.to_string_lossy().to_lowercase());
    place.components().any(|part| part == Component::ParentDir) || Path::new(&lower).starts_with(Path::new(&root))
}

/// The most copies the host keeps at once: a message a minute from a hijacked account can't fill the disk with work trees.
pub const MAX_COPIES: usize = 20;

/// How many copies are kept under `root`.
pub fn count(root: &Path) -> usize {
    fs::read_dir(root).map_or(0, |entries| entries.flatten().filter(|entry| entry.path().is_dir()).count())
}

/// Removes the copy of `session` (a start that failed leaves none), by its own recorded git directory. Best effort.
pub fn remove(root: &Path, session: &str) {
    if !plain_session(session) {
        return;
    }
    let git_dir = fs::read_to_string(record_path(root, session))
        .ok()
        .and_then(|text| serde_json::from_str::<Value>(&text).ok())
        .and_then(|value| value.get("gitDir").and_then(Value::as_str).map(str::to_owned));
    if let Some(git_dir) = git_dir {
        let _ = Command::new("git")
            .arg("--git-dir")
            .arg(git_dir)
            .args(["worktree", "remove", "--force"])
            .arg(root.join(session))
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }
    let _ = fs::remove_dir_all(root.join(session));
    let _ = fs::remove_file(record_path(root, session));
}

/// The environment a channel session's program is given: the short one a program needs to run and be signed in (its folders, `PATH`, locale, its own `CLAUDE_*` and
/// `ANTHROPIC_*`) and nothing else of the person's session, whose keys and cloud credentials are not Slack's.
pub fn minimal_env(full: Vec<(String, String)>) -> Vec<(String, String)> {
    const KEPT: [&str; 10] = ["HOME", "USER", "LOGNAME", "PATH", "SHELL", "LANG", "TERM", "TMPDIR", "TZ", "__CF_USER_TEXT_ENCODING"];
    full.into_iter()
        .filter(|(name, _)| KEPT.contains(&name.as_str()) || name.starts_with("LC_") || name.starts_with("CLAUDE_") || name.starts_with("ANTHROPIC_"))
        .collect()
}

/// A working copy made for one session.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Copy {
    /// The copy's own folder, the program's working directory.
    pub dir: PathBuf,
    /// The git directories behind it (a commit in a worktree writes to its source repository's).
    pub git_dirs: Vec<String>,
}

fn record_path(root: &Path, session: &str) -> PathBuf {
    root.join(format!("{session}.json"))
}

fn plain_session(session: &str) -> bool {
    !session.is_empty() && session.len() <= 64 && session.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
}

fn git(folder: &Path, args: &[&str]) -> io::Result<String> {
    let out = Command::new("git")
        .arg("-C")
        .arg(folder)
        .args(args)
        .env_clear()
        .env("PATH", "/usr/bin:/bin:/usr/local/bin:/opt/homebrew/bin")
        .env("GIT_TERMINAL_PROMPT", "0")
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()?;
    if !out.status.success() {
        return Err(io::Error::other("git refused"));
    }
    Ok(String::from_utf8_lossy(&out.stdout).trim().to_owned())
}

/// Makes the working copy of `folder` (a git work tree the person allowed) for `session`, under `root`, and records which folder it came from. A folder that is
/// no git work tree, or a session name that is not plain, makes nothing.
pub fn make(root: &Path, folder: &Path, session: &str) -> io::Result<Copy> {
    if !plain_session(session) {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "session"));
    }
    let top = git(folder, &["rev-parse", "--show-toplevel"])?;
    // A copy is of a whole checkout: a folder inside one is the checkout's own, whose copy is made of the checkout and works in the same subfolder.
    let common = git(folder, &["rev-parse", "--path-format=absolute", "--git-common-dir"])?;
    let canonical_folder = fs::canonicalize(folder)?;
    let canonical_top = fs::canonicalize(&top)?;
    let inside = canonical_folder.strip_prefix(&canonical_top).map_err(|_| io::Error::other("outside"))?.to_path_buf();
    fs::DirBuilder::new().recursive(true).create(root)?;
    let root = &fs::canonicalize(root)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(root, fs::Permissions::from_mode(0o700));
    }
    let base = root.join(session);
    git(&canonical_top, &["worktree", "add", "--detach", "--quiet", &base.to_string_lossy()])?;
    let dir = base.join(&inside);
    let record = json!({"folder": canonical_folder.to_string_lossy(), "gitDir": common});
    if fs::write(record_path(root, session), record.to_string()).is_err() {
        let _ = git(&canonical_top, &["worktree", "remove", "--force", &base.to_string_lossy()]);
        return Err(io::Error::other("record"));
    }
    Ok(Copy { dir, git_dirs: vec![common] })
}

/// How long a copy is kept after its folder was last touched: a session older than this has been quiet for days.
pub const KEEP_MS: u64 = 7 * 24 * 60 * 60 * 1000;

/// Removes the copies under `root` that nothing has touched for `KEEP_MS` (best effort, each by its own recorded git directory), so copies do not pile up.
pub fn prune(root: &Path, now_ms: u64) {
    let Ok(entries) = fs::read_dir(root) else { return };
    for entry in entries.flatten() {
        let path = entry.path();
        let (Some(name), true) = (path.file_name().and_then(|name| name.to_str()), path.is_dir()) else { continue };
        let age = entry.metadata().and_then(|meta| meta.modified()).ok().and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok());
        let Some(age) = age.map(|age| u64::try_from(age.as_millis()).unwrap_or(u64::MAX)) else { continue };
        if now_ms.saturating_sub(age) < KEEP_MS || !plain_session(name) {
            continue;
        }
        let record = record_path(root, name);
        let git_dir = fs::read_to_string(&record)
            .ok()
            .and_then(|text| serde_json::from_str::<Value>(&text).ok())
            .and_then(|value| value.get("gitDir").and_then(Value::as_str).map(str::to_owned));
        if let Some(git_dir) = git_dir {
            let _ = Command::new("git")
                .arg("--git-dir")
                .arg(&git_dir)
                .args(["worktree", "remove", "--force"])
                .arg(&path)
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status();
        }
        let _ = fs::remove_dir_all(&path);
        let _ = fs::remove_file(&record);
    }
}

/// The folder the person allowed that `session`'s copy was made from, as recorded when it was made: what a later call must name to reach the session.
pub fn origin_folder(root: &Path, session: &str) -> Option<String> {
    if !plain_session(session) {
        return None;
    }
    let record: Value = serde_json::from_str(&fs::read_to_string(record_path(root, session)).ok()?).ok()?;
    record.get("folder").and_then(Value::as_str).map(str::to_owned)
}

/// The folder the person allowed that the copy at `dir` was made from, when `dir` is one of the host's copies under `root`.
pub fn origin_of_dir(root: &Path, dir: &str) -> Option<String> {
    if !under(root, dir) {
        return None;
    }
    let session = Path::new(dir).strip_prefix(root).ok()?.components().next()?.as_os_str().to_str()?.to_owned();
    let folder = origin_folder(root, &session)?;
    // A copy of a folder inside a checkout works in the same subfolder (`make`): the folder it came from is the recorded one whatever the depth.
    Some(folder)
}

/// The git directories recorded for the session whose copy is `dir`, if `dir` is one of the host's copies under `root`.
pub fn git_dirs_of(root: &Path, dir: &str) -> Option<Vec<String>> {
    if !under(root, dir) {
        return None;
    }
    let session = Path::new(dir).strip_prefix(root).ok()?.components().next()?.as_os_str().to_str()?.to_owned();
    let record: Value = serde_json::from_str(&fs::read_to_string(record_path(root, &session)).ok()?).ok()?;
    Some(vec![record.get("gitDir").and_then(Value::as_str)?.to_owned()])
}

/// An absolute path as a permission rule's path: `//abs/**` (a single leading slash would be relative to the settings).
fn absolute_rule(path: &str) -> String {
    format!("/{path}/**")
}

/// The settings a channel session's program is given with `--settings`: what `dontAsk` mode lets it use, and its sandbox.
pub fn settings(copy: &str, git_dirs: &[String], home: &str) -> Value {
    let mut allow: Vec<String> = ALLOWED_TOOLS.iter().map(|tool| (*tool).to_owned()).collect();
    allow.push(format!("Edit({})", absolute_rule(copy)));
    let mut read = vec![copy.to_owned()];
    read.extend(git_dirs.iter().cloned());
    read.extend(TOOLCHAIN_HOME_PATHS.iter().map(|path| format!("{home}/{path}")));
    let mut write = vec![copy.to_owned()];
    write.extend(git_dirs.iter().cloned());
    let mut deny_write: Vec<String> = git_dirs.iter().flat_map(|dir| [format!("{dir}/hooks"), format!("{dir}/config")]).collect();
    // The copy's own `.claude` folder is the program's project settings: nothing the session writes there may widen what it is allowed (none is loaded either, see
    // `arguments`; this is the second lock).
    deny_write.push(format!("{copy}/.claude"));
    let mut deny: Vec<String> = PRIVATE_FILE_RULES.iter().map(|rule| (*rule).to_owned()).collect();
    deny.extend(["Edit", "Write", "MultiEdit", "NotebookEdit"].iter().map(|tool| format!("{tool}({})", absolute_rule(&format!("{copy}/.claude")))));
    json!({
        "permissions": {"allow": allow, "deny": deny, "additionalDirectories": [copy]},
        "sandbox": {
            "enabled": true,
            "autoAllowBashIfSandboxed": true,
            "allowUnsandboxedCommands": false,
            "filesystem": {"denyRead": [format!("{home}/")], "allowRead": read, "allowWrite": write, "denyWrite": deny_write},
            "network": {"allowedDomains": ALLOWED_DOMAINS},
            "excludedCommands": [],
        },
    })
}

/// The arguments that make a program's posture the channel's. They replace the mode flag of a person's own run.
pub fn arguments(copy: &str, git_dirs: &[String], home: &str) -> Vec<String> {
    vec![
        "--permission-mode".to_owned(),
        "dontAsk".to_owned(),
        // No settings file is loaded but the one given below: the copy's own `.claude/settings*.json` is written by the session, so it can't be trusted.
        "--setting-sources".to_owned(),
        String::new(),
        "--strict-mcp-config".to_owned(),
        "--settings".to_owned(),
        settings(copy, git_dirs, home).to_string(),
    ]
}

/// Gives a program's `arguments` the channel's posture when its working folder `folder` is one of the host's copies under `root` (the place is the test, so a resume
/// of a channel session keeps it): the mode a person's run is given gives way to `dontAsk`, and the settings are added. Gives `false` when the folder is a copy and its
/// record can't be read, so a start that can't have the posture does not start.
pub fn apply_posture(arguments: &mut Vec<String>, root: &Path, folder: &str, home: &str) -> bool {
    if !under(root, folder) {
        // A spelling of a copy's place `under` doesn't take would run with no posture: it does not start.
        return !resembles(root, folder);
    }
    let Some(git_dirs) = git_dirs_of(root, folder) else { return false };
    // The copy is in use again: its folder's age is what `prune` reads, and a session resumed after days is not one that has been quiet.
    if let Some(session) = Path::new(folder).strip_prefix(root).ok().and_then(|rest| rest.components().next()) {
        let _ = fs::File::open(root.join(session)).and_then(|dir| dir.set_modified(std::time::SystemTime::now()));
    }
    while let Some(at) = arguments.iter().position(|argument| argument == "--permission-mode") {
        arguments.drain(at..(at + 2).min(arguments.len()));
    }
    arguments.extend(self::arguments(folder, &git_dirs, home));
    true
}

/// Whether a run's record (`meta.json`) is a channel run past the cap at `now_ms`: its copy is under `root` and its program started `CAP_MS` or more ago.
pub fn over_cap(meta: &Value, root: &Path, now_ms: u64) -> bool {
    let folder = meta.get("folder").and_then(Value::as_str).unwrap_or_default();
    let started = meta.get("startedMs").and_then(Value::as_u64).unwrap_or(u64::MAX);
    under(root, folder) && now_ms.saturating_sub(started) >= CAP_MS
}

// The copies are a macOS and Linux feature: these tests use `/h/...` paths (not absolute on Windows) and `git` under the unix PATH `git()` sets.
#[cfg(all(test, unix))]
mod tests {
    use super::*;

    /// A fixture's absolute path as this system spells one: on Windows a path is absolute only with a drive.
    fn abs(path: &str) -> String {
        if cfg!(windows) { format!("C:{path}") } else { path.to_owned() }
    }

    #[cfg(unix)]
    fn temp(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("sylo-channel-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).expect("a temp folder");
        fs::canonicalize(&dir).expect("canonical")
    }

    #[cfg(unix)]
    fn repo(dir: &Path) {
        for args in [&["init", "-q"][..], &["config", "user.email", "a@b.c"], &["config", "user.name", "a"], &["commit", "-q", "--allow-empty", "-m", "x"]] {
            assert!(Command::new("git").arg("-C").arg(dir).args(args).status().expect("git").success());
        }
    }

    #[test]
    fn the_posture_is_dont_ask_in_a_sandbox_that_denies_secrets() {
        let args = arguments("/h/channel/s1", &["/p/.git".to_owned()], "/Users/ana");
        assert_eq!(&args[..2], ["--permission-mode", "dontAsk"]);
        assert!(!args.iter().any(|arg| arg == "bypassPermissions"));
        assert!(
            args.iter().any(|arg| arg == "--strict-mcp-config") && args.windows(2).any(|pair| pair[0] == "--setting-sources" && pair[1].is_empty()),
            "no settings file of the copy is read"
        );
        let json: Value = serde_json::from_str(args.last().expect("settings")).expect("json");
        assert_eq!(json["sandbox"]["enabled"], true);
        assert_eq!(json["sandbox"]["allowUnsandboxedCommands"], false);
        assert_eq!(json["sandbox"]["filesystem"]["denyRead"], json!(["/Users/ana/"]));
        assert_eq!(json["sandbox"]["filesystem"]["allowWrite"], json!(["/h/channel/s1", "/p/.git"]));
        assert_eq!(json["sandbox"]["filesystem"]["denyWrite"], json!(["/p/.git/hooks", "/p/.git/config", "/h/channel/s1/.claude"]));
        assert_eq!(json["sandbox"]["network"]["allowedDomains"], json!(["registry.npmjs.org"]));
        let deny = json["permissions"]["deny"].as_array().expect("deny");
        assert!(deny.contains(&json!("Read(**/.env)")) && deny.contains(&json!("Bash(gh auth *)")));
        let allow = json["permissions"]["allow"].as_array().expect("allow");
        assert!(!allow.iter().any(|rule| rule.as_str().is_some_and(|rule| rule.starts_with("Web"))), "no tool reaches a URL: {allow:?}");
        assert_eq!(json["sandbox"]["excludedCommands"], json!([]), "nothing runs outside the sandbox with the person's credentials");
        assert!(allow.contains(&json!("Edit(//h/channel/s1/**)")), "edits only in the copy: {allow:?}");
        assert!(!allow.iter().any(|rule| rule == "Read" || rule == "Edit" || rule == "Write"), "no tool is allowed whole");
        // The session can't write its own posture: the copy's `.claude` is denied to the tools and the sandbox.
        assert!(deny.contains(&json!("Edit(//h/channel/s1/.claude/**)")) && deny.contains(&json!("Write(//h/channel/s1/.claude/**)")), "{deny:?}");
        assert!(json["sandbox"]["filesystem"]["denyWrite"].as_array().expect("denyWrite").contains(&json!("/h/channel/s1/.claude")));
        // A command outside the sandbox can't be given a program to run.
        for rule in ["Bash(git * --upl*)", "Bash(git * --rece*)", "Bash(git * --exe*)", "Bash(git * -c *)"] {
            assert!(deny.contains(&json!(rule)), "{rule}");
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_copy_is_made_of_a_git_folder_only_and_remembers_where_from() {
        let scratch = temp("copy");
        let (checkout, root) = (scratch.join("proj"), scratch.join("channel"));
        fs::create_dir_all(checkout.join("sub")).expect("folder");
        repo(&checkout);
        let made = make(&root, &checkout, "1d3c0a52-7d2c-4a41-9a39-0d5a6f1f0c11").expect("a copy");
        assert!(under(&root, &made.dir.to_string_lossy()) && made.dir.join(".git").exists());
        assert_eq!(origin_folder(&root, "1d3c0a52-7d2c-4a41-9a39-0d5a6f1f0c11"), Some(checkout.to_string_lossy().into_owned()));
        assert_eq!(git_dirs_of(&root, &made.dir.to_string_lossy()), Some(made.git_dirs.clone()));
        let sub = make(&root, &checkout.join("sub"), "2d3c0a52-7d2c-4a41-9a39-0d5a6f1f0c11").expect("a copy of a subfolder");
        assert!(sub.dir.ends_with("sub"), "{:?}", sub.dir);
        let plain = scratch.join("plain");
        fs::create_dir_all(&plain).expect("folder");
        assert!(make(&root, &plain, "3d3c0a52-7d2c-4a41-9a39-0d5a6f1f0c11").is_err(), "no git, no copy");
        assert!(make(&root, &checkout, "../x").is_err() && make(&root, &checkout, "").is_err(), "a session name is plain");
        assert_eq!(origin_folder(&root, "../x"), None);
        let _ = fs::remove_dir_all(&scratch);
    }

    #[cfg(unix)]
    #[test]
    fn a_start_in_a_copy_gets_the_posture_in_place_of_its_mode_and_one_elsewhere_gets_nothing() {
        let scratch = temp("apply");
        let (checkout, root) = (scratch.join("proj"), scratch.join("channel"));
        fs::create_dir_all(&checkout).expect("folder");
        repo(&checkout);
        let made = make(&root, &checkout, "1d3c0a52-7d2c-4a41-9a39-0d5a6f1f0c11").expect("a copy");
        let root = fs::canonicalize(&root).expect("canonical");
        let person = || vec!["-p".to_owned(), "--permission-mode".to_owned(), "bypassPermissions".to_owned(), "--model".to_owned(), "m".to_owned()];
        let mut own = person();
        assert!(apply_posture(&mut own, &root, &checkout.to_string_lossy(), "/Users/ana"));
        assert_eq!(own, person(), "a person's own folder is untouched");
        let mut channel = person();
        assert!(apply_posture(&mut channel, &root, &made.dir.to_string_lossy(), "/Users/ana"));
        assert!(!channel.iter().any(|argument| argument == "bypassPermissions"), "{channel:?}");
        assert_eq!(channel.iter().filter(|argument| *argument == "--permission-mode").count(), 1);
        let at = channel.iter().position(|argument| argument == "--permission-mode").expect("a mode");
        assert_eq!(channel[at + 1], "dontAsk");
        assert!(channel.iter().any(|argument| argument == "--settings") && channel.contains(&"--model".to_owned()));
        let lost = root.join("1d3c0a52-0000-4000-8000-000000000000");
        let mut none = person();
        assert!(!apply_posture(&mut none, &root, &lost.to_string_lossy(), "/Users/ana"), "a copy with no record does not start");
        let _ = fs::remove_dir_all(&scratch);
    }

    #[test]
    fn under_is_by_whole_components_and_never_through_dots() {
        let root = &PathBuf::from(abs("/h/channel"));
        assert!(under(root, &abs("/h/channel/s1")) && under(root, &abs("/h/channel")));
        assert!(!under(root, &abs("/h/channel-x/s1")) && !under(root, &abs("/h/channel/../x")) && !under(root, "channel/s1") && !under(root, &abs("/h")));
    }

    #[test]
    fn a_spelling_of_a_copys_place_that_under_does_not_take_is_refused_and_no_other_folder_is() {
        let root = &PathBuf::from(abs("/h/channel"));
        assert!(resembles(root, &abs("/h/channel/../channel/s1")) && resembles(root, &abs("/h/Channel/s1")) && resembles(root, &abs("/H/CHANNEL")));
        assert!(!resembles(root, &abs("/h/channel/s1")) && !resembles(root, &abs("/p/proj")) && !resembles(root, &abs("/h/channel-x/s1")));
        let mut args = vec!["-p".to_owned()];
        assert!(!apply_posture(&mut args, root, &abs("/h/Channel/s1"), "/Users/ana"), "a copy by another spelling does not start unconfined");
        assert!(apply_posture(&mut args, root, &abs("/p/proj"), "/Users/ana"));
    }

    #[test]
    fn a_session_gets_the_short_environment_and_none_of_the_persons_keys() {
        let pair = |name: &str| (name.to_owned(), "x".to_owned());
        let kept = minimal_env(
            ["HOME", "PATH", "LC_ALL", "CLAUDE_CONFIG_DIR", "ANTHROPIC_BASE_URL", "AWS_SECRET_ACCESS_KEY", "GITHUB_TOKEN", "OPENAI_API_KEY", "SSH_AUTH_SOCK"]
                .map(pair)
                .to_vec(),
        );
        let names: Vec<&str> = kept.iter().map(|(name, _)| name.as_str()).collect();
        assert_eq!(names, ["HOME", "PATH", "LC_ALL", "CLAUDE_CONFIG_DIR", "ANTHROPIC_BASE_URL"]);
    }

    #[cfg(unix)]
    #[test]
    fn a_copy_is_removed_with_its_record() {
        let scratch = temp("remove");
        let (checkout, root) = (scratch.join("proj"), scratch.join("channel"));
        fs::create_dir_all(&checkout).expect("folder");
        repo(&checkout);
        let session = "1d3c0a52-7d2c-4a41-9a39-0d5a6f1f0c11";
        let made = make(&root, &checkout, session).expect("a copy");
        assert_eq!(count(&root), 1);
        remove(&root, session);
        assert!(!made.dir.exists() && !record_path(&root, session).exists() && count(&root) == 0);
        let _ = fs::remove_dir_all(&scratch);
    }

    #[test]
    fn the_cap_is_for_a_channel_run_past_an_hour() {
        let root = &PathBuf::from(abs("/h/channel"));
        let meta = |folder: &str, started: u64| json!({"folder": abs(folder), "startedMs": started});
        assert!(!over_cap(&meta("/h/channel/s1", 1000), root, 1000 + CAP_MS - 1));
        assert!(over_cap(&meta("/h/channel/s1", 1000), root, 1000 + CAP_MS));
        assert!(!over_cap(&meta("/p/proj", 1000), root, 1000 + CAP_MS * 5), "a person's own run has no cap");
        assert!(!over_cap(&json!({"folder": abs("/h/channel/s1")}), root, u64::MAX - 1), "no start time, no cap decision");
    }
}
