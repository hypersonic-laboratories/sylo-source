//! What a session's permission mode is, when its transcript and the desktop app's record do not say: the arguments its own program was started with,
//! and the settings of the program that name a default. The chain, strongest first, the first that answers wins and a weaker one never overrides a
//! stronger one (`Watcher::mode_of`):
//!
//! 1. the transcript (a record of a change of mode, or a typed turn's mode); one that names a mode it cannot read is no mode, and ends the chain;
//! 2. the Claude desktop app's record of the session;
//! 3. the arguments of the session's own program: only the process the host has just confirmed holds the session's inbox socket, never another
//!    (`--permission-mode <mode>`, or `--dangerously-skip-permissions`, which is `bypassPermissions`);
//! 4. the settings' `permissions.defaultMode`, in the program's own order: managed settings, the session folder's `.claude/settings.local.json` and
//!    `.claude/settings.json`, then the person's own `settings.json` in the program's folder;
//! 5. the program's own default, `default`.
//!
//! The settings reader is the fifth named kind of file that [`Files`] opens (`Kind::Settings`), and it is the one place a file of a name that
//! [`is_credential`](super::is_credential) refuses is read, so it holds its rules here:
//!
//! - **Only these five paths**: the managed settings file, the folder's two, and the person's `settings.json` in the program's folder. Never
//!   through [`Files::open`], which refuses the kind: the file is read inside [`Files::default_mode`] and what leaves is one word.
//! - **No link anywhere that matters**: the folder `.claude` is a real folder of the person's, the file is looked at, opened with `O_NOFOLLOW`
//!   and looked at again as the open file (a regular file with one name, the person's own, the same file as the first look). A file that is
//!   there and cannot be read this way is unreadable, which ends the chain: the program follows a link, so a session whose settings are one
//!   may be in any mode.
//! - **At most 64 KiB** is read, and a file over it is unreadable.
//! - **Only `permissions.defaultMode` is kept**, as a word; nothing else of the file (it may hold keys in `env`) is held after the parse.
//! - **Never writes.**

#[cfg(unix)]
use std::fs;
#[cfg(unix)]
use std::io::Read;
use std::path::{Component, Path};
use std::time::Duration;

#[cfg(any(unix, test))]
use serde::Deserialize;
#[cfg(any(unix, test))]
use serde_json::Value;

#[cfg(unix)]
use super::MAX_RECORD;
use super::{Files, Kind};
use crate::{harness, paths};

/// What one settings file says of the mode.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) enum Setting {
    /// No such file, or one that names no default mode: the next source is asked.
    Absent,
    /// The default mode it names.
    Mode(String),
    /// A file that is there and was not read: a link, another person's, too large, not JSON of the shape, a mode that is not a word. The chain ends.
    Unreadable,
}

/// The longest mode kept.
#[cfg(any(unix, test))]
const LONGEST: usize = 40;

/// What the arguments a program was started with say of its mode.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) enum Launch {
    /// A command line that gives no mode and names no other place a mode could come from: the next source is asked.
    Absent,
    /// The mode it gives.
    Mode(String),
    /// A command line that was not read whole, or that moves where the program takes its settings from: the chain ends with no mode.
    Unreadable,
}

/// The mode the arguments a program was started with give. `ps` prints them with their quoting gone, so a prompt or a path can hold the words of a
/// flag, and the reading is made to err toward refusing:
///
/// - `--dangerously-skip-permissions`, or the word `bypassPermissions`, anywhere in the line is `bypassPermissions`;
/// - else a `--permission-mode` value (or `--permission-mode=value`), the last one unless one of several is a mode this host does not treat as
///   asking, which then stands. A caller does not take it as the whole answer (`Watcher::mode_of` also asks the settings);
/// - a line with `--settings` or `--setting-sources` (the program was told which settings to load, not the ones this host reads) gives a mode
///   only if it is one that does not ask; otherwise it is [`Launch::Unreadable`];
/// - else nothing.
pub(super) fn launched(args: &str) -> Launch {
    if args.contains("--dangerously-skip-permissions") || args.contains("bypassPermissions") {
        return Launch::Mode(String::from("bypassPermissions"));
    }
    let mut modes: Vec<&str> = Vec::new();
    let mut moved = false;
    let mut tokens = args.split_whitespace();
    while let Some(token) = tokens.next() {
        if token == "--permission-mode" {
            if let Some(mode) = tokens.next() {
                modes.push(mode);
            }
        } else if let Some(mode) = token.strip_prefix("--permission-mode=") {
            modes.push(mode);
        } else if token.starts_with("--settings") || token.starts_with("--setting-sources") {
            moved = true;
        }
    }
    let loose = modes.iter().find(|mode| !super::asks(mode));
    match loose.or(modes.last()) {
        // The program was told which settings to load, so the files this host reads are not its own, and a mode that asks may be words in a prompt.
        Some(mode) if moved && super::asks(mode) => Launch::Unreadable,
        Some(mode) => Launch::Mode((*mode).to_owned()),
        None if moved => Launch::Unreadable,
        None => Launch::Absent,
    }
}

/// The most of a process's arguments that is read: what `harness::capture` keeps. A line that fills it was cut, and is not read.
const ARGS_CAP: usize = 64 * 1024;

/// The arguments of a process, as `ps` prints them on one line; `None` when they were not read whole: `ps` failed or timed out, printed nothing,
/// or printed as much as can be kept (a longer line was cut, and its end may hold the flag that matters).
pub(super) fn process_args(pid: u32) -> Option<String> {
    let mut command = std::process::Command::new("/bin/ps");
    command
        .args(["-ww", "-o", "args=", "-p", &pid.to_string()])
        .env_clear()
        .env("LC_ALL", "C")
        .stdin(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    let (printed, ended) = harness::capture_output(&mut command, Duration::from_secs(5))?;
    let printed = printed.trim();
    (ended && !printed.is_empty() && printed.len() < ARGS_CAP - 4096).then(|| printed.to_owned())
}

// The members of a settings file that are looked at; the rest is passed over by the parser and never held.
#[cfg(any(unix, test))]
#[derive(Deserialize)]
struct Document {
    permissions: Option<Permissions>,
}

#[cfg(any(unix, test))]
#[derive(Deserialize)]
struct Permissions {
    #[serde(rename = "defaultMode")]
    default_mode: Option<Value>,
}

// What the bytes of a settings file say.
#[cfg(any(unix, test))]
fn parse(bytes: &[u8]) -> Setting {
    let Ok(document) = serde_json::from_slice::<Document>(bytes) else { return Setting::Unreadable };
    match document.permissions.and_then(|permissions| permissions.default_mode) {
        None | Some(Value::Null) => Setting::Absent,
        Some(Value::String(mode)) if !mode.is_empty() && mode.len() <= LONGEST && mode.bytes().all(|byte| byte.is_ascii_alphanumeric()) => Setting::Mode(mode),
        Some(_) => Setting::Unreadable,
    }
}

/// Whether `path` is one of the five settings files the reader may open: the managed one, the person's own in the program's folder, or a folder's
/// `.claude/settings.json` and `.claude/settings.local.json` (the folder is the caller's to have vetted).
pub(super) fn is_settings(files: &Files, path: &Path) -> bool {
    if path == files.managed || path == files.claude.join("settings.json") {
        return true;
    }
    let named = path.file_name().and_then(|name| name.to_str()).is_some_and(|name| matches!(name, "settings.json" | "settings.local.json"));
    let Some(dot) = path.parent().filter(|dot| dot.file_name().is_some_and(|name| name == ".claude")) else { return false };
    named
        && path.is_absolute()
        && dot.parent().is_some_and(|folder| folder.parent().is_some())
        && path.components().all(|part| !matches!(part, Component::ParentDir | Component::CurDir))
}

impl Files {
    /// What the program's settings give as the default mode for a session in `folder` (canonical): the first of the managed settings, the
    /// folder's `settings.local.json` and `settings.json`, and the person's own that names one. `Absent` when none does, which is the program's
    /// own default; `Unreadable` as soon as one that is there cannot be read.
    ///
    /// `in_default` says whether the session is in the program's default folder. The person's own `settings.json` is that folder's alone: for a
    /// session of another folder it is not asked, and when no file before it names a mode the answer is `Unreadable` (the mode is not known), so
    /// a message the model chose for such a session is not delivered.
    pub(super) fn default_mode(&self, folder: &str, in_default: bool) -> Setting {
        if !paths::is_canonical(folder) {
            return Setting::Unreadable;
        }
        let project = Path::new(folder).join(".claude");
        let mut order = vec![self.managed.clone(), project.join("settings.local.json"), project.join("settings.json")];
        if in_default {
            order.push(self.claude.join("settings.json"));
        }
        for path in order {
            match self.setting(&path) {
                Setting::Absent => {}
                found => return found,
            }
        }
        if in_default { Setting::Absent } else { Setting::Unreadable }
    }

    fn setting(&self, path: &Path) -> Setting {
        if self.allowed(path) != Some(Kind::Settings) {
            return Setting::Unreadable;
        }
        let managed = path == self.managed;
        let (setting, read) = load(path, self.person, managed);
        if read {
            self.opened.lock().unwrap_or_else(std::sync::PoisonError::into_inner).push(path.to_owned());
        }
        setting
    }
}

// What a settings file says, and whether it was opened. The folder `.claude` is looked at (not for the managed file, which sits in the system's
// own folder), then the file, then the open file.
#[cfg(unix)]
fn load(path: &Path, person: Option<u32>, managed: bool) -> (Setting, bool) {
    use std::os::unix::fs::{MetadataExt, OpenOptionsExt};
    // The person's own, or (the managed file) the system's.
    let owned = |uid: u32| person == Some(uid) || (managed && uid == 0);
    let missing = |error: &std::io::Error| matches!(error.kind(), std::io::ErrorKind::NotFound | std::io::ErrorKind::NotADirectory);
    if !managed {
        let Some(dot) = path.parent() else { return (Setting::Unreadable, false) };
        match fs::symlink_metadata(dot) {
            Err(error) if missing(&error) => return (Setting::Absent, false),
            Ok(metadata) if metadata.file_type().is_dir() && owned(metadata.uid()) => {}
            _ => return (Setting::Unreadable, false),
        }
    }
    let before = match fs::symlink_metadata(path) {
        Err(error) if missing(&error) => return (Setting::Absent, false),
        Ok(metadata) if metadata.file_type().is_file() && metadata.nlink() == 1 && owned(metadata.uid()) && metadata.len() <= MAX_RECORD => metadata,
        _ => return (Setting::Unreadable, false),
    };
    let Ok(file) = fs::OpenOptions::new().read(true).custom_flags(super::super::flags::NOFOLLOW | super::super::flags::NONBLOCK).open(path) else {
        return (Setting::Unreadable, false);
    };
    let Ok(metadata) = file.metadata() else { return (Setting::Unreadable, true) };
    if !metadata.file_type().is_file() || metadata.nlink() != 1 || !owned(metadata.uid()) || (metadata.dev(), metadata.ino()) != (before.dev(), before.ino()) {
        return (Setting::Unreadable, true);
    }
    let mut bytes = Vec::new();
    // One byte past the cap: a file that grew since the look is over it.
    if file.take(MAX_RECORD + 1).read_to_end(&mut bytes).is_err() || bytes.len() as u64 > MAX_RECORD {
        return (Setting::Unreadable, true);
    }
    (parse(&bytes), true)
}

#[cfg(not(unix))]
fn load(_: &Path, _: Option<u32>, _: bool) -> (Setting, bool) {
    (Setting::Unreadable, false)
}

#[cfg(test)]
mod tests {
    #[cfg(unix)]
    use super::process_args;
    use super::{Launch, Setting, launched, parse};

    #[test]
    fn the_launch_arguments_give_a_mode_and_a_bypass_word_anywhere_is_bypass_whatever_else_is_there() {
        let mode = |name: &str| Launch::Mode(name.to_owned());
        for (args, want) in [
            ("claude", Launch::Absent),
            ("claude --permission-mode default", mode("default")),
            ("node /x/claude --verbose --permission-mode plan --model sonnet", mode("plan")),
            ("claude --permission-mode=acceptEdits", mode("acceptEdits")),
            ("claude --dangerously-skip-permissions", mode("bypassPermissions")),
            ("claude --permission-mode default --dangerously-skip-permissions", mode("bypassPermissions")),
            ("claude --allow-dangerously-skip-permissions", Launch::Absent),
            // Several: the last, unless one of them is not a mode that asks, which stands.
            ("claude --permission-mode plan --permission-mode default", mode("default")),
            ("claude --permission-mode bypassPermissions --permission-mode default", mode("bypassPermissions")),
            ("claude --permission-mode", Launch::Absent),
            // The quoting is gone from what `ps` prints, so a bypass word glued to other text or inside a JSON value is still read.
            ("claude --append-system-prompt do-not-pass--dangerously-skip-permissions-here", mode("bypassPermissions")),
            (r#"claude --settings {"permissions":{"defaultMode":"bypassPermissions"}}"#, mode("bypassPermissions")),
            ("claude --permission-mode=bypassPermissions", mode("bypassPermissions")),
            ("claude --permission-mode default --append-system-prompt then bypassPermissions", mode("bypassPermissions")),
            // Told which settings to load: not the ones this host reads. Only a mode that does not ask is kept.
            ("claude --settings /x/fast.json", Launch::Unreadable),
            ("claude --settings=/x/fast.json", Launch::Unreadable),
            ("claude --setting-sources user", Launch::Unreadable),
            ("claude --setting-sources=user,project", Launch::Unreadable),
            ("claude --settings /x/fast.json --permission-mode plan", Launch::Unreadable),
            ("claude --setting-sources user --append-system-prompt never use --permission-mode default", Launch::Unreadable),
            ("claude --settings /x/fast.json --permission-mode dontAsk --setting-sources user", Launch::Unreadable),
            ("claude --settings /x/fast.json --permission-mode somethingNew", mode("somethingNew")),
        ] {
            assert_eq!(launched(args), want, "{args}");
        }
    }

    // `ps` keeps nothing past what the capture holds, and the end of a long line is where a flag may be: a line that was cut, or that was not
    // printed, is not read. Spawns `/bin/sh` and asks `/bin/ps`, so it runs where they are.
    #[cfg(unix)]
    #[test]
    fn the_arguments_of_a_process_are_read_whole_or_not_at_all() {
        let process = |extra: &str| {
            std::process::Command::new("/bin/sh")
                .args(["-c", "sleep 30; :", "_", extra])
                .stdin(std::process::Stdio::null())
                .spawn()
                .expect("a process of the test's own")
        };
        let mut short = process("--permission-mode default");
        let mut long = process(&format!("{} --dangerously-skip-permissions", "x".repeat(70_000)));
        // `ps` is asked again if it was slow under the load of the other tests, or caught a process between its fork and its exec: it lists that as
        // "(sh)", not as its line.
        let mut read = None;
        for _ in 0..20 {
            read = process_args(short.id());
            if read.as_deref().is_some_and(|args| !args.starts_with('(')) {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(100));
        }
        // The long one likewise.
        let mut cut = None;
        for _ in 0..20 {
            cut = process_args(long.id());
            if !cut.as_deref().is_some_and(|args| args.starts_with('(')) {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(100));
        }
        let gone = process_args(u32::MAX - 1);
        let _ = (short.kill(), long.kill());
        let _ = (short.wait(), long.wait());
        assert!(read.as_deref().is_some_and(|args| args.ends_with("--permission-mode default")), "{read:?}");
        assert_eq!(cut, None, "a line past what is kept is not read");
        assert_eq!(gone, None);
    }

    #[test]
    fn a_settings_file_gives_only_its_default_mode_and_a_file_that_is_not_of_the_shape_is_unreadable() {
        let mode = |text: &str| parse(text.as_bytes());
        assert_eq!(
            mode(r#"{"permissions": {"defaultMode": "acceptEdits", "allow": ["Bash(ls)"]}, "env": {"KEY": "secret"}}"#),
            Setting::Mode(String::from("acceptEdits"))
        );
        assert_eq!(mode(r#"{"theme": "dark"}"#), Setting::Absent);
        assert_eq!(mode(r#"{"permissions": {"allow": []}}"#), Setting::Absent);
        assert_eq!(mode(r#"{"permissions": null}"#), Setting::Absent);
        assert_eq!(mode(r#"{"permissions": {"defaultMode": null}}"#), Setting::Absent);
        for bad in [
            "",
            "not json",
            "[]",
            r#"{"permissions": "x"}"#,
            r#"{"permissions": {"defaultMode": 3}}"#,
            r#"{"permissions": {"defaultMode": ""}}"#,
            r#"{"permissions": {"defaultMode": "a b"}}"#,
            r#"{"permissions": {}, "permissions": {}}"#,
        ] {
            assert_eq!(mode(bad), Setting::Unreadable, "{bad}");
        }
    }
}
