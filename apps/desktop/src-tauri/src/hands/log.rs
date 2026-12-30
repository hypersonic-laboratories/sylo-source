//! The host's log, content-free by type: an event is a name fixed in the program and named numbers (counts, codes' places, durations), so no
//! argument, result, label or name of an app or a person can reach it. There is no telemetry: it goes to the process's own standard error,
//! and the update's own events (`update.*`) are also kept in a small file on this computer (`keep_updates`), because an app the system opens
//! has no standard error anyone can read, and a failed update has to leave something to find. The home's agent keeps the move back's and the
//! wipe's events (`home.leave.*`, `home.agent.wipe*`) the same way, in the app's log folder (`keep_leave`), as its own log goes with the folder it wipes.
//!
//! A release build on Windows is a GUI app with no standard error at all, and a Mac app the system opens has none anyone reads, so on both the window's process
//! also keeps every event (`keep_all`) in the app's log folder (`%LOCALAPPDATA%\<identifier>\logs`, `~/Library/Logs/<identifier>`), as `app-<UTC date>.log`,
//! by the home agent's rules (`home::logs::Days`): a week of days at most, 10 MB in all, each day its share. `--remove-local-data` removes that folder with
//! the rest (`local_data`).
//!
//! ```
//! use sylo_desktop::hands::log;
//!
//! log::event("hands.call", &[("op", 7), ("ms", 412)]);
//! ```
//!
//! Text made at run time, such as a message's body, doesn't compile:
//!
//! ```compile_fail,E0308
//! use sylo_desktop::hands::log;
//!
//! let body = String::from("Hi Ana, the code is 4821");
//! log::event(&body, &[]);
//! ```
//!
//! nor as a field's name:
//!
//! ```compile_fail,E0597
//! use sylo_desktop::hands::log;
//!
//! let name = String::from("Ana Pérez");
//! log::event("hands.call", &[(name.as_str(), 1)]);
//! ```

use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use std::time::{SystemTime, UNIX_EPOCH};

/// The file the update's events are kept in, once the app knows where its logs go.
static KEPT: OnceLock<PathBuf> = OnceLock::new();
/// How large the kept file grows before it is moved aside (and the one aside replaced): the update's events are a few lines a day.
const KEPT_MAX: u64 = 64 * 1024;

/// From now on the update's events (names starting `update.`) are also appended to `file`, one line each, with the time in seconds. Set once.
pub fn keep_updates(file: PathBuf) {
    let _ = KEPT.set(file);
}

/// The file the move back's and the wipe's events are kept in, once the home's agent knows where the app's logs go.
static KEPT_LEAVE: OnceLock<PathBuf> = OnceLock::new();
/// What that file is called in the app's log folder.
pub const LEAVE_FILE: &str = "leave.log";

/// From now on the move back's and the wipe's events (`leaves`) are also appended to `file`, as the update's are to theirs. Set once, by the home's agent.
pub fn keep_leave(file: PathBuf) {
    let _ = KEPT_LEAVE.set(file);
}

/// Whether the event `name` is the move back's or the wipe's, which the home's agent keeps beside the app's log (`keep_leave`).
fn leaves(name: &str) -> bool {
    name.starts_with("home.leave.") || name.starts_with("home.agent.wipe")
}

/// The app's log folder for `identifier`, where the window keeps its own (Tauri's: `~/Library/Logs/<identifier>`, `%LOCALAPPDATA%\<identifier>\logs`),
/// found from the environment by a process with no window.
#[cfg(target_os = "macos")]
pub fn app_folder(identifier: &str) -> Option<PathBuf> {
    let home = std::env::var_os("HOME").map(PathBuf::from).filter(|path| path.is_absolute())?;
    crate::local_data::is_identifier(identifier).then(|| home.join("Library").join("Logs").join(identifier))
}

/// The app's log folder for `identifier`, where the window keeps its own (Tauri's: `~/Library/Logs/<identifier>`, `%LOCALAPPDATA%\<identifier>\logs`),
/// found from the environment by a process with no window.
#[cfg(target_os = "windows")]
pub fn app_folder(identifier: &str) -> Option<PathBuf> {
    let local = std::env::var_os("LOCALAPPDATA").map(PathBuf::from).filter(|path| path.is_absolute())?;
    crate::local_data::is_identifier(identifier).then(|| local.join(identifier).join("logs"))
}

/// Every event the window's process logs, kept in its own files on Windows and macOS (`keep_all`).
#[cfg(any(target_os = "windows", target_os = "macos"))]
static KEPT_ALL: OnceLock<crate::home::logs::Days> = OnceLock::new();
/// The name each of those files starts with.
#[cfg(any(target_os = "windows", target_os = "macos"))]
pub const APP_PREFIX: &str = "app-";

/// From now on every event is also kept in `folder`, made when it isn't there, one file a UTC day. Set once, by the window's process alone: another
/// process this program runs as (Chrome's host, a helper, the home's agent) keeps only what it kept before.
#[cfg(any(target_os = "windows", target_os = "macos"))]
pub fn keep_all(folder: &Path) {
    if fs::create_dir_all(folder).is_ok() {
        let _ = KEPT_ALL.set(crate::home::logs::Days::new(folder, APP_PREFIX, crate::home::logs::Dated::Date));
    }
}

/// A call, an exclusion check or a pump step that took less than this (ms), and did not fail, is not kept in the day's file: they are most of a day's
/// lines (the ~1.5 MB share was gone by early morning, leaving nothing for the data plane's opens), and only the slow or failed ones say anything.
#[cfg(any(target_os = "windows", target_os = "macos"))]
const SLOW_MS: u64 = 250;

/// Whether the day's file keeps this event: the frequent per-call lines only when slow (or, for a call, one that did not run).
#[cfg(any(target_os = "windows", target_os = "macos"))]
fn kept_in_day(name: &str, fields: &[(&'static str, u64)]) -> bool {
    let field = |wanted: &str| fields.iter().find(|(field, _)| *field == wanted).map(|(_, value)| *value);
    match name {
        "hands.call" => field("code").is_some_and(|code| code != 0) || field("ms").is_none_or(|ms| ms >= SLOW_MS),
        "harness.exclude" => field("ms").is_none_or(|ms| ms >= SLOW_MS),
        "hands.data.pump" | "hands.data.list" => field("work_ms").is_none_or(|ms| ms >= SLOW_MS),
        _ => true,
    }
}

// What this thread's events wrote, for a test that looks at what reached the log.
#[cfg(test)]
thread_local! {
    static WRITTEN: std::cell::RefCell<Vec<String>> = const { std::cell::RefCell::new(Vec::new()) };
}

/// The lines this thread's events wrote since it began (tests only).
#[cfg(test)]
pub(crate) fn written() -> Vec<String> {
    WRITTEN.with(|written| written.borrow().clone())
}

#[cfg(test)]
fn wrote(text: &str) {
    WRITTEN.with(|written| written.borrow_mut().push(text.to_owned()));
}

#[cfg(not(test))]
const fn wrote(_: &str) {}

/// Writes one event: `name` and each field's name, fixed in the program, and its number.
pub fn event(name: &'static str, fields: &[(&'static str, u64)]) {
    let text = line(name, fields);
    wrote(&text);
    // A pipe nobody reads any more fails the write, which `eprintln!` would make a panic: the log is never why something stops.
    let _ = writeln!(std::io::stderr(), "{text}");
    if name.starts_with("update.")
        && let Some(file) = KEPT.get()
    {
        keep(file, &text);
    }
    if leaves(name)
        && let Some(file) = KEPT_LEAVE.get()
    {
        keep(file, &text);
    }
    #[cfg(any(target_os = "windows", target_os = "macos"))]
    if let Some(days) = KEPT_ALL.get()
        && kept_in_day(name, fields)
    {
        kept_line(days, crate::home::logs::now_ms(), &text);
    }
}

/// Writes one event with words as well as numbers: each word's name and the word are fixed in the program (a kind of channel, a refusal's code), so a line
/// still holds nothing a person wrote.
pub fn event_words(name: &'static str, words: &[(&'static str, &'static str)], fields: &[(&'static str, u64)]) {
    let text = line_words(name, words, fields);
    wrote(&text);
    let _ = writeln!(std::io::stderr(), "{text}");
    #[cfg(any(target_os = "windows", target_os = "macos"))]
    if let Some(days) = KEPT_ALL.get()
        && kept_in_day(name, fields)
    {
        kept_line(days, crate::home::logs::now_ms(), &text);
    }
}

/// Writes one event with a fixed `reason` word and the first 8 characters of a session id: nothing else of the session reaches the line.
pub fn event_session(name: &'static str, reason: &'static str, session: &str) {
    let text = line_session(name, reason, session);
    wrote(&text);
    let _ = writeln!(std::io::stderr(), "{text}");
    #[cfg(any(target_os = "windows", target_os = "macos"))]
    if let Some(days) = KEPT_ALL.get() {
        kept_line(days, crate::home::logs::now_ms(), &text);
    }
}

/// A send's or check's event: the key's first 8 hex digits (a digest, never the words) and the answer's kind, a word fixed in the program.
pub fn event_key(name: &'static str, key: &str, answer: &'static str) {
    let text = line_key(name, key, answer);
    wrote(&text);
    let _ = writeln!(std::io::stderr(), "{text}");
    #[cfg(any(target_os = "windows", target_os = "macos"))]
    if let Some(days) = KEPT_ALL.get() {
        kept_line(days, crate::home::logs::now_ms(), &text);
    }
}

fn line_session(name: &'static str, reason: &'static str, session: &str) -> String {
    let short: String = session.chars().filter(char::is_ascii_hexdigit).take(8).collect();
    format!("{name} reason={reason} session={short}")
}

/// A key that is not 8 or more hex digits logs `00000000`, so nothing but hex ever reaches the line.
fn line_key(name: &'static str, key: &str, answer: &'static str) -> String {
    let head: String = key.chars().take(8).collect();
    let digits = if head.len() == 8 && head.chars().all(|digit| digit.is_ascii_hexdigit()) { head.to_ascii_lowercase() } else { "00000000".to_owned() };
    format!("{name} key={digits} answer={answer}")
}

fn line_words(name: &'static str, words: &[(&'static str, &'static str)], fields: &[(&'static str, u64)]) -> String {
    let named = words.iter().fold(String::from(name), |line, (field, word)| format!("{line} {field}={word}"));
    fields.iter().fold(named, |line, (field, value)| format!("{line} {field}={value}"))
}

/// Appends `text` to its day's file at `at` (in ms), with the time first, as the agent's own log writes a line; a day past its share says so once.
#[cfg(any(target_os = "windows", target_os = "macos"))]
fn kept_line(days: &crate::home::logs::Days, at: u64, text: &str) {
    days.append(at / crate::home::logs::MS_A_DAY, &format!("{at} {text}\n"), Some(&format!("{at} app.log.full\n")));
}

/// Appends `text` to `file`, private to the person; a failure to write is no one's business, and the log is never why something stops.
fn keep(file: &Path, text: &str) {
    if let Some(folder) = file.parent() {
        let _ = fs::create_dir_all(folder);
    }
    if fs::metadata(file).is_ok_and(|found| found.len() > KEPT_MAX) {
        let _ = fs::rename(file, file.with_extension("log.1"));
    }
    let mut options = fs::OpenOptions::new();
    options.create(true).append(true);
    // a link in the file's place is never followed, and the file is private to the person even if it was made wider before
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt as _;
        options.mode(0o600).custom_flags(libc::O_NOFOLLOW);
    }
    let at = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |since| since.as_secs());
    if let Ok(mut open) = options.open(file) {
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt as _;
            let _ = open.set_permissions(fs::Permissions::from_mode(0o600));
        }
        let _ = writeln!(open, "{at} {text}");
    }
}

fn line(name: &'static str, fields: &[(&'static str, u64)]) -> String {
    fields.iter().fold(String::from(name), |line, (field, value)| format!("{line} {field}={value}"))
}

#[cfg(test)]
mod tests {
    use super::{KEPT_MAX, keep, line, line_key, line_session, line_words};

    #[test]
    fn a_send_line_holds_only_eight_hex_digits_of_the_key_and_the_answer() {
        assert_eq!(line_key("code.send", "ABCDEF0123456789zz", "done"), "code.send key=abcdef01 answer=done");
        assert_eq!(line_key("code.check", "hello, this is the message", "not_sent"), "code.check key=00000000 answer=not_sent");
    }

    #[test]
    fn a_line_with_words_holds_only_the_words_and_numbers_it_is_given_in_order() {
        assert_eq!(
            line_words("hands.data.open", &[("kind", "session"), ("code", "not_found")], &[("ms", 7)]),
            "hands.data.open kind=session code=not_found ms=7"
        );
    }

    #[test]
    fn a_session_line_holds_the_reason_and_only_the_first_eight_characters_of_the_id() {
        assert_eq!(
            line_session("hands.send.not_found", "no_transcript_path", "0a1b2c3d-4e5f-6789-abcd-ef0123456789"),
            "hands.send.not_found reason=no_transcript_path session=0a1b2c3d"
        );
    }

    #[test]
    fn the_kept_file_holds_one_line_an_event_and_is_moved_aside_when_large() {
        let folder = std::env::temp_dir().join(format!("sylo-log-keep-{}", std::process::id()));
        let file = folder.join("logs").join("update.log");
        keep(&file, "update.ready");
        keep(&file, &line("update.failed.install", &[("issue", 2)]));
        let text = std::fs::read_to_string(&file).expect("the kept file");
        let lines: Vec<&str> = text.lines().collect();
        assert_eq!(lines.len(), 2);
        assert!(lines[0].ends_with(" update.ready") && lines[1].ends_with(" update.failed.install issue=2"), "{text}");
        std::fs::write(&file, vec![b'x'; usize::try_from(KEPT_MAX).unwrap_or(0) + 1]).expect("a large file");
        keep(&file, "update.ready");
        assert_eq!(std::fs::read_to_string(&file).expect("a fresh file").lines().count(), 1);
        assert!(file.with_extension("log.1").exists(), "what was there is kept aside");
        let _ = std::fs::remove_dir_all(&folder);
    }

    #[cfg(unix)]
    #[test]
    fn the_kept_file_is_made_private_and_a_link_in_its_place_is_never_followed() {
        use std::os::unix::fs::{PermissionsExt as _, symlink};
        let folder = std::env::temp_dir().join(format!("sylo-log-private-{}", std::process::id()));
        std::fs::create_dir_all(&folder).expect("a folder");
        let file = folder.join("update.log");
        std::fs::write(&file, "update.ready\n").expect("an older, wider file");
        std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o644)).expect("a mode");
        keep(&file, "update.ready");
        assert_eq!(std::fs::metadata(&file).expect("the file").permissions().mode() & 0o777, 0o600);
        let target = folder.join("elsewhere");
        std::fs::write(&target, "kept\n").expect("a target");
        let linked = folder.join("linked.log");
        symlink(&target, &linked).expect("a link");
        keep(&linked, "update.ready");
        assert_eq!(std::fs::read_to_string(&target).expect("the target"), "kept\n", "nothing is written through a link");
        let _ = std::fs::remove_dir_all(&folder);
    }

    #[cfg(any(target_os = "windows", target_os = "macos"))]
    #[test]
    fn the_apps_own_log_keeps_each_event_a_line_in_a_private_file_of_its_day_and_stops_at_its_share() {
        use crate::hands::testing::TempDir;
        use crate::home::logs::{Dated, Days, MS_A_DAY, date};

        let dir = TempDir::new("app-log");
        let days = Days::new(dir.path(), super::APP_PREFIX, Dated::Date);
        let at = 20_764 * MS_A_DAY + 1234;
        super::kept_line(&days, at, &line("update.ready", &[]));
        super::kept_line(&days, at + 1, &line("hands.call", &[("op", 7), ("ms", 412)]));
        let file = dir.path().join(format!("app-{}.log", date(20_764)));
        assert_eq!(std::fs::read_to_string(&file).expect("the day's file"), format!("{at} update.ready\n{} hands.call op=7 ms=412\n", at + 1));
        assert!(crate::home::private::look(&file).expect("there").private, "the person's alone");
        // A day past its share says so once and takes no more.
        let long = "x".repeat(400_000);
        let spammed = Days::new(dir.path(), super::APP_PREFIX, Dated::Date);
        for _ in 0..8 {
            super::kept_line(&spammed, at + 2, &long);
        }
        let text = std::fs::read_to_string(&file).expect("the day's file");
        assert_eq!(text.matches("app.log.full").count(), 1);
        assert!(text.len() < 1_500_000 + 64, "{}", text.len());
    }

    #[cfg(any(target_os = "windows", target_os = "macos"))]
    #[test]
    fn the_days_file_keeps_a_frequent_line_only_when_it_is_slow_or_failed() {
        use super::kept_in_day;
        assert!(!kept_in_day("hands.call", &[("op", 7), ("code", 0), ("ms", 19)]));
        assert!(kept_in_day("hands.call", &[("op", 7), ("code", 0), ("ms", 900)]));
        assert!(kept_in_day("hands.call", &[("op", 7), ("code", 3), ("ms", 1)]));
        assert!(!kept_in_day("harness.exclude", &[("runs", 61), ("live", 42), ("spawns", 0), ("ms", 19)]));
        assert!(kept_in_day("harness.exclude", &[("runs", 61), ("live", 42), ("spawns", 1), ("ms", 400)]));
        assert!(!kept_in_day("hands.data.pump", &[("lock_wait_ms", 0), ("work_ms", 3)]));
        assert!(!kept_in_day("hands.data.list", &[("lock_wait_ms", 0), ("work_ms", 3)]));
        assert!(kept_in_day("hands.data.list", &[("lock_wait_ms", 0), ("work_ms", 95_408)]));
        assert!(kept_in_day("hands.data.open", &[("ms", 1)]));
    }

    /// The move back's decisions and the wipe's outcome are kept beside the app's log by the agent, whose own log goes with the folder it wipes; nothing else is.
    #[test]
    fn the_leaves_events_and_only_they_are_kept_beside_the_apps_log() {
        for name in ["home.leave.wipe", "home.leave.kept", "home.leave.told", "home.leave.dropped", "home.agent.wiped", "home.agent.wipe_failed"] {
            assert!(super::leaves(name), "{name}");
        }
        for name in ["home.agent.started", "home.agent.not_home", "home.take_in.home", "update.ready", "hands.call"] {
            assert!(!super::leaves(name), "{name}");
        }
    }

    #[test]
    fn log_takes_only_static_names() {
        let event: fn(&'static str, &[(&'static str, u64)]) = super::event;
        event("hands.test", &[]);
        assert_eq!(line("hands.call", &[("op", 7), ("ms", 412)]), "hands.call op=7 ms=412");
        assert_eq!(line("hands.paused", &[]), "hands.paused");
    }
}
