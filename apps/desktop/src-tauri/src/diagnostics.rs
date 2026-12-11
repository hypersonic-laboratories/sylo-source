//! The app's own error reports, content-free, for the page to send to our GlitchTip as it sends its own (`apps/app/src/core/errors`):
//!
//! - **A panic** of the native side writes `last-panic.json` in the app's data folder from a hook installed before anything of the app runs:
//!   the file and line it happened at (with the build machine's paths remapped, and only the part from the crate's own folder kept), a fixed
//!   category named from where that file lives, the app's version, the time, and how many panics this run had. **Never the panic's message**,
//!   which can quote anything the code held: a message's words, a path, a token. The next launch, the page takes it (`diagnostics_take`,
//!   which gives it once and removes it) and sends one `component: desktop-native` event with the category as its code.
//! - **A crash** the hook can't see (a fault in the system's C or Objective-C, a kill) leaves the running marker behind: written at start with
//!   this run's process id, removed at a clean exit (and before the app restarts itself or an installer ends it). Found at the next start
//!   naming another process, it becomes one count-only event, `desktop.unclean_exit`. No crash dump leaves the computer, and the system's own
//!   reports (macOS's `.ips`) stay where the system keeps them.
//! - **The home's agent** (`sylo-desktop --home`) keeps its panics apart, in `agent-panics.json` beside the window's record, the newest
//!   `MAX_AGENT_PANICS` of them, which the agent's next start takes and reports itself (`home::keeper::report::own`), as no page runs beside it.
//!
//! Nothing here reads, keeps or sends anything the person wrote.

use std::ffi::OsString;
use std::fs;
use std::io;
use std::panic::PanicHookInfo;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use serde_json::{Value, json};

use crate::hands::log;
use crate::local_data::{self, System};

/// The last panic's record, in the app's data folder.
pub const PANIC_FILE: &str = "last-panic.json";
/// The home's agent's panics, beside it: a list, as one run of the agent can panic on more than one thread.
pub const AGENT_PANICS_FILE: &str = "agent-panics.json";
/// The most of the agent's panics kept until its next start.
const MAX_AGENT_PANICS: usize = 8;
/// The most of that file read: its records, with room to spare.
const MAX_AGENT_PANICS_BYTES: u64 = 64 * 1024;
/// The running marker, beside it.
pub const RUNNING_FILE: &str = "running";
/// The longest file a record names; a longer one is cut from its start, which keeps its name.
const MAX_FILE: usize = 160;

/// Panics in this run, for the record's count.
static PANICS: AtomicU64 = AtomicU64::new(0);

/// Where a panic happened, by the part of the program it is in: a fixed list, so a record's category is never text from the file's path.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Category {
    /// The device host (`src/hands`).
    Hands,
    Updates,
    Notify,
    /// The rest of the app's own code.
    App,
    /// The device host's portable core, and the code host.
    HostCore,
    Crypto,
    /// Rust's own library.
    Std,
    /// A crate the app depends on (Tauri, the web view's, the system's bindings).
    Dependency,
    Unknown,
}

impl Category {
    pub const fn name(self) -> &'static str {
        match self {
            Self::Hands => "hands",
            Self::Updates => "updates",
            Self::Notify => "notify",
            Self::App => "app",
            Self::HostCore => "host_core",
            Self::Crypto => "crypto",
            Self::Std => "std",
            Self::Dependency => "dependency",
            Self::Unknown => "unknown",
        }
    }

    /// The category of `file`, as a panic's location names it. A dependency's file is under Cargo's registry (remapped to `cargo-home`) or
    /// its git checkouts; Rust's own under `/rustc/` (or `rustup-home` for a toolchain's source); the app's own is relative to the crate.
    pub fn of(file: &str) -> Self {
        let file = file.replace('\\', "/");
        let has = |part: &str| file.starts_with(part) || file.contains(&format!("/{part}"));
        if file.starts_with("/rustc/") || has("rustup-home/") || has("library/std/") || has("library/core/") || has("library/alloc/") {
            Self::Std
        } else if has("registry/src/") || has("git/checkouts/") || file.starts_with("cargo-home/") {
            Self::Dependency
        } else if has("crypto/") {
            Self::Crypto
        } else if has("host-core/") || has("code-host/") {
            Self::HostCore
        } else if has("src/hands/") {
            Self::Hands
        } else if has("src/updates/") {
            Self::Updates
        } else if has("src/notify/") {
            Self::Notify
        } else if has("src/") {
            Self::App
        } else {
            Self::Unknown
        }
    }
}

/// The part of `file` a record keeps: from the crate's own folder on (`src/hands/exec.rs`, `host-core/src/policy.rs`, `tauri-2.12.1/src/app.rs`),
/// so no build machine's folders, a person's name in them included, are in it even where the build didn't remap them. Only the characters a
/// path of the source holds, and at most `MAX_FILE` of them.
pub fn kept_file(file: &str) -> String {
    let parts: Vec<&str> = file.split(['/', '\\']).filter(|part| !part.is_empty()).collect();
    // The crate's folder is the one before `src` (none when `src` comes first: the app's own files, relative to the crate); a file outside any
    // `src` keeps its name alone.
    let from = parts.iter().rposition(|part| *part == "src").map_or(parts.len().saturating_sub(1), |src| src.saturating_sub(1));
    let kept: String = parts[from.min(parts.len())..].join("/").chars().filter(|c| c.is_ascii_alphanumeric() || matches!(c, '/' | '.' | '_' | '-')).collect();
    let cut = kept.len().saturating_sub(MAX_FILE);
    kept[cut..].to_owned()
}

/// What a panic's record says.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Record {
    pub file: String,
    pub line: u32,
    pub category: Category,
    pub version: String,
    /// Milliseconds since 1970.
    pub at: u64,
    /// The panics this run had by then.
    pub count: u64,
}

impl Record {
    /// The record of a panic at `file`:`line`, which is all of the panic that is read.
    pub fn at_location(file: &str, line: u32, version: &str, at: u64, count: u64) -> Self {
        Self { file: kept_file(file), line, category: Category::of(file), version: version_of(version), at, count }
    }

    pub fn json(&self) -> Value {
        json!({
            "file": self.file,
            "line": self.line,
            "category": self.category.name(),
            "version": self.version,
            "at": self.at,
            "count": self.count,
        })
    }

    /// A record as the file holds it, read strictly: anything else in its place is no record, and is dropped with the file.
    pub fn read(value: &Value) -> Option<Self> {
        let file = value.get("file")?.as_str()?;
        let category = value.get("category")?.as_str()?;
        let category = [
            Category::Hands,
            Category::Updates,
            Category::Notify,
            Category::App,
            Category::HostCore,
            Category::Crypto,
            Category::Std,
            Category::Dependency,
            Category::Unknown,
        ]
        .into_iter()
        .find(|known| known.name() == category)?;
        let line = u32::try_from(value.get("line")?.as_u64()?).ok()?;
        let version = value.get("version")?.as_str()?;
        Some(Self { file: kept_file(file), line, category, version: version_of(version), at: value.get("at")?.as_u64()?, count: value.get("count")?.as_u64()? })
    }
}

// A version as semver writes it (`1.4.0`, `0.0.0-staging.57`), or nothing.
fn version_of(version: &str) -> String {
    let fine = version.len() <= 64 && version.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '+'));
    if fine { version.to_owned() } else { String::new() }
}

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|since| u64::try_from(since.as_millis()).unwrap_or(u64::MAX)).unwrap_or_default()
}

/// The app's data folder for `identifier` (Tauri's own: `~/Library/Application Support/<id>`, `%APPDATA%\<id>`, `$XDG_DATA_HOME/<id>`),
/// found from the environment before Tauri runs, as `local_data` finds it.
pub fn folder(identifier: &str) -> Option<PathBuf> {
    local_data::folders(System::this(), identifier, |name| std::env::var_os(name)).ok()?.into_iter().next()
}

/// Writes `text` to `path` whole: a new file in the same folder, renamed over the old one, so a reader never finds half of it.
fn write_whole(path: &Path, text: &[u8]) -> io::Result<()> {
    let (Some(dir), Some(name)) = (path.parent(), path.file_name()) else {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "not a file's path"));
    };
    fs::create_dir_all(dir)?;
    let mut temp = OsString::from(".");
    temp.push(name);
    temp.push(format!(".{}.tmp", std::process::id()));
    let temp = dir.join(temp);
    let written = fs::write(&temp, text).and_then(|()| fs::rename(&temp, path));
    if written.is_err() {
        let _ = fs::remove_file(&temp);
    }
    written
}

/// Writes `record` as the folder's last panic.
pub fn write_panic(dir: &Path, record: &Record) -> io::Result<()> {
    write_whole(&dir.join(PANIC_FILE), record.json().to_string().as_bytes())
}

/// The agent's panics `dir` holds, read strictly: anything else in their place is dropped.
fn agent_panics(dir: &Path) -> Vec<Record> {
    let mut text = Vec::new();
    let read = fs::File::open(dir.join(AGENT_PANICS_FILE)).and_then(|file| io::Read::read_to_end(&mut io::Read::take(file, MAX_AGENT_PANICS_BYTES), &mut text));
    let listed = read.ok().and_then(|_| serde_json::from_slice::<Value>(&text).ok());
    listed.as_ref().and_then(Value::as_array).map(|records| records.iter().filter_map(Record::read).collect()).unwrap_or_default()
}

/// Adds `record` to the agent's panics in `dir`, keeping the newest `MAX_AGENT_PANICS`.
pub fn add_agent_panic(dir: &Path, record: &Record) -> io::Result<()> {
    let mut records = agent_panics(dir);
    records.push(record.clone());
    let newest = records.len().saturating_sub(MAX_AGENT_PANICS);
    let list: Vec<Value> = records.iter().skip(newest).map(Record::json).collect();
    write_whole(&dir.join(AGENT_PANICS_FILE), Value::from(list).to_string().as_bytes())
}

/// The agent's panics `dir` holds, once: the file goes whether or not it read.
pub fn take_agent_panics(dir: &Path) -> Vec<Record> {
    let records = agent_panics(dir);
    let _ = fs::remove_file(dir.join(AGENT_PANICS_FILE));
    records
}

/// The record a panic described by `info` leaves: its location alone.
fn record_of(info: &PanicHookInfo<'_>, version: &str) -> Record {
    let count = PANICS.fetch_add(1, Ordering::Relaxed).saturating_add(1);
    match info.location() {
        Some(location) => Record::at_location(location.file(), location.line(), version, now_ms(), count),
        None => Record::at_location("", 0, version, now_ms(), count),
    }
}

/// A panic hook, as `std::panic::take_hook` gives one.
pub type Hook = Box<dyn Fn(&PanicHookInfo<'_>) + Send + Sync + 'static>;
/// How a hook keeps a record in its folder: the window's `write_panic`, or the agent's `add_agent_panic`.
pub type Keep = fn(&Path, &Record) -> io::Result<()>;

/// The hook that keeps a panic's record in `dir` as `keep` does: its location, never its payload. It takes the place of `printed`, Rust's own, which
/// would print the message on standard error, our log; a debug build still prints it there for whoever runs it.
pub fn hook(dir: PathBuf, version: String, keep: Keep, printed: Hook) -> impl Fn(&PanicHookInfo<'_>) + Send + Sync + 'static {
    move |info| {
        let record = record_of(info, &version);
        // Nothing here may panic again: a panic in the hook aborts the app.
        let _ = keep(&dir, &record);
        log::event("app.panic", &[("line", u64::from(record.line)), ("count", record.count)]);
        if cfg!(debug_assertions) {
            printed(info);
        }
    }
}

/// Installs the window's hook for the app `identifier` at `version`, before anything else of it runs. Without a data folder (no home folder) there
/// is nowhere to keep a record, and Rust's own hook stays.
pub fn install(identifier: &str, version: &str) {
    install_keeping(identifier, version, write_panic);
}

/// The same for the home's agent, whose records are its own (`add_agent_panic`).
pub fn install_for_agent(identifier: &str, version: &str) {
    install_keeping(identifier, version, add_agent_panic);
}

fn install_keeping(identifier: &str, version: &str, keep: Keep) {
    if let Some(dir) = folder(identifier) {
        let printed = std::panic::take_hook();
        std::panic::set_hook(Box::new(hook(dir, version.to_owned(), keep, printed)));
    }
}

/// The marker's text for the process `pid`.
fn marker(pid: u32) -> String {
    json!({ "pid": pid }).to_string()
}

/// The process a marker names, or `None` for one that names none.
fn marked(text: &str) -> Option<u32> {
    serde_json::from_str::<Value>(text).ok()?.get("pid")?.as_u64().and_then(|pid| u32::try_from(pid).ok())
}

/// This run's reports, as the app holds them for the page.
pub struct Diagnostics {
    dir: PathBuf,
    pid: u32,
    /// The run before this one ended without its clean exit, until the page takes it.
    unclean: AtomicBool,
}

impl Diagnostics {
    /// Begins this run in `dir`, as process `pid`: a marker another process left means that run didn't end cleanly. The marker is then this
    /// run's. Called once the app knows it is the one instance, so a second launch on its way out never takes another's marker.
    pub fn begin(dir: PathBuf, pid: u32) -> Self {
        let path = dir.join(RUNNING_FILE);
        let unclean = match fs::read_to_string(&path) {
            Ok(text) => marked(&text) != Some(pid),
            Err(_) => false,
        };
        if write_whole(&path, marker(pid).as_bytes()).is_err() {
            log::event("app.marker_unwritten", &[]);
        }
        if unclean {
            log::event("app.unclean_exit", &[]);
        }
        Self { dir, pid, unclean: AtomicBool::new(unclean) }
    }

    /// This run is ending as it should: its marker goes, if it is still this run's (a new run that already started keeps its own).
    pub fn leaving(&self) {
        let path = self.dir.join(RUNNING_FILE);
        if fs::read_to_string(&path).ok().and_then(|text| marked(&text)) == Some(self.pid) {
            let _ = fs::remove_file(&path);
        }
    }

    /// The run goes on after all (a restart that couldn't start the new one): its marker is written again.
    pub fn staying(&self) {
        let _ = write_whole(&self.dir.join(RUNNING_FILE), marker(self.pid).as_bytes());
    }

    /// What there is to report, once: the last panic's record (its file removed, whether or not it read) and whether the last run ended
    /// without its clean exit.
    pub fn take(&self) -> (Option<Record>, bool) {
        let path = self.dir.join(PANIC_FILE);
        let record = fs::read_to_string(&path).ok().and_then(|text| serde_json::from_str::<Value>(&text).ok()).and_then(|value| Record::read(&value));
        let _ = fs::remove_file(&path);
        (record, self.unclean.swap(false, Ordering::SeqCst))
    }

    /// `diagnostics_take`'s answer: the record and the flag, and this build's system and version for the event's tags.
    pub fn answer(&self, version: &str) -> Value {
        let (record, unclean) = self.take();
        json!({
            "supported": true,
            "ok": true,
            "panic": record.map(|record| record.json()),
            "uncleanExit": unclean,
            "system": system_name(),
            "version": version_of(version),
        })
    }
}

/// This build's system, as the page's events tag it.
pub const fn system_name() -> &'static str {
    match System::this() {
        System::MacOs => "macos",
        System::Windows => "windows",
        System::Linux => "linux",
    }
}

/// Ends this run's marker before the app ends itself some other way than its event loop's exit (a restart, an installer).
pub fn leaving(handle: &tauri::AppHandle) {
    use tauri::Manager;
    if let Some(diagnostics) = handle.try_state::<std::sync::Arc<Diagnostics>>() {
        diagnostics.leaving();
    }
}

/// Writes this run's marker again, when the app didn't end after `leaving` after all.
pub fn staying(handle: &tauri::AppHandle) {
    use tauri::Manager;
    if let Some(diagnostics) = handle.try_state::<std::sync::Arc<Diagnostics>>() {
        diagnostics.staying();
    }
}

/// `diagnostics_take`: the last panic's record and whether the last run ended uncleanly, each given once, for the page to report.
#[tauri::command]
pub async fn diagnostics_take(handle: tauri::AppHandle) -> Value {
    use tauri::Manager;
    let version = handle.package_info().version.to_string();
    match handle.try_state::<std::sync::Arc<Diagnostics>>() {
        Some(diagnostics) => diagnostics.answer(&version),
        None => json!({"supported": true, "ok": false, "code": "unavailable"}),
    }
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::sync::{Arc, Mutex, PoisonError};

    use serde_json::{Value, json};

    use super::{AGENT_PANICS_FILE, Category, Diagnostics, Hook, PANIC_FILE, RUNNING_FILE, Record, hook, kept_file, marker};
    use crate::hands::testing::TempDir;

    #[test]
    fn a_files_category_comes_from_where_it_lives() {
        assert_eq!(Category::of("src/hands/exec.rs"), Category::Hands);
        assert_eq!(Category::of("src/updates/feed.rs"), Category::Updates);
        assert_eq!(Category::of("src/notify/mod.rs"), Category::Notify);
        assert_eq!(Category::of("src/main.rs"), Category::App);
        assert_eq!(Category::of("host-core/src/policy.rs"), Category::HostCore);
        assert_eq!(Category::of("sylo/crypto/native/src/lib.rs"), Category::Crypto);
        assert_eq!(Category::of("../../../crypto/core/src/seal.rs"), Category::Crypto);
        assert_eq!(Category::of("cargo-home/registry/src/index.crates.io-1949cf8c6b5b557f/tauri-2.12.1/src/app.rs"), Category::Dependency);
        assert_eq!(Category::of("C:\\Users\\ana\\.cargo\\registry\\src\\index\\wry-0.53.0\\src\\lib.rs"), Category::Dependency);
        assert_eq!(Category::of("/rustc/abc123/library/core/src/option.rs"), Category::Std);
        assert_eq!(Category::of(""), Category::Unknown);
    }

    #[test]
    fn a_record_keeps_the_file_from_its_crate_on() {
        assert_eq!(kept_file("src/hands/exec.rs"), "src/hands/exec.rs");
        assert_eq!(kept_file("host-core/src/policy.rs"), "host-core/src/policy.rs");
        assert_eq!(kept_file("/Users/ana/sylo/apps/desktop/src-tauri/src/main.rs"), "src-tauri/src/main.rs");
        assert_eq!(kept_file("cargo-home/registry/src/index.crates.io-1949cf8c6b5b557f/tauri-2.12.1/src/app.rs"), "tauri-2.12.1/src/app.rs");
        assert_eq!(kept_file("C:\\Users\\ana\\sylo\\apps\\desktop\\src-tauri\\src\\hands\\x.rs"), "src-tauri/src/hands/x.rs");
        assert_eq!(kept_file("/home/ana pérez/notes.rs"), "notes.rs");
        assert_eq!(kept_file("/home/ana/a b.rs"), "ab.rs", "only a source path's characters");
        assert_eq!(kept_file(""), "");
        assert!(kept_file(&format!("src/{}.rs", "a".repeat(400))).len() <= 160);
    }

    #[test]
    fn a_record_reads_back_and_refuses_anything_else() {
        let record = Record::at_location("src/hands/exec.rs", 12, "1.4.0", 1_700_000_000_000, 1);
        assert_eq!(Record::read(&record.json()), Some(record.clone()));
        let mut odd = record.json();
        odd["category"] = json!("Ana's notes");
        assert_eq!(Record::read(&odd), None);
        assert_eq!(Record::read(&json!({"file": "src/main.rs"})), None);
        let mut long = record.json();
        long["version"] = json!("1.4.0 with words in it");
        assert_eq!(Record::read(&long).map(|record| record.version), Some(String::new()));
    }

    // The record's members are its place and its clock, and nothing else. The payload's words are looked for in the members that could carry
    // text, never in the whole record: the clock and the counters are numbers that spell any digits by chance (a millisecond clock holds "4111"
    // some of every ten thousand times), which says nothing about a leak.
    fn assert_holds_no_payload(value: &Value, text: &str) {
        let members: Vec<&String> = value.as_object().expect("an object").keys().collect();
        assert_eq!(members, ["at", "category", "count", "file", "line", "version"], "these and nothing else");
        for number in ["at", "count", "line"] {
            assert!(value[number].is_u64(), "{number} is a number, so it holds no text: {text}");
        }
        for word in ["4111", "482913", "sk-live", "token", "card", "code"] {
            for member in ["category", "file", "version"] {
                let held = value[member].as_str().expect("a string");
                assert!(!held.contains(word), "the record's {member} holds {word}: {text}");
            }
        }
    }

    // The same check on a record whose clock reads a time with "4111" in it: it must not mistake the clock for the payload.
    #[test]
    fn a_clock_that_spells_a_card_number_is_not_a_leak() {
        let dir = TempDir::new("clock");
        let record = Record::at_location("src/main.rs", 3, "1.4.0", 1_784_111_000_000, 4111);
        super::write_panic(dir.path(), &record).expect("written");
        let text = fs::read_to_string(dir.path().join(PANIC_FILE)).expect("the record");
        assert!(text.contains("4111"), "the case under test: {text}");
        let value: Value = serde_json::from_str(&text).expect("JSON");
        assert_holds_no_payload(&value, &text);
    }

    // And the check still catches a payload that got into a member that holds text.
    #[test]
    #[should_panic(expected = "holds 4111")]
    fn a_card_number_in_the_file_is_still_caught() {
        let value = json!({"at": 1, "category": "app", "count": 1, "file": "card 4111 1111", "line": 3, "version": "1.4.0"});
        assert_holds_no_payload(&value, "");
    }

    /// What the tests below panic with.
    const SECRET: &str = "card 4111 1111 1111 1111, code 482913, token sk-live-abcdef123456";
    /// Held while a test has the process's hook, which is one for all its threads.
    static HOOKED: Mutex<()> = Mutex::new(());

    /// Runs `panics` with `ours` as the hook for this thread's panics, every other thread's going to the hook before, as the hook is the process's own.
    fn hooked(ours: impl Fn(&std::panic::PanicHookInfo<'_>) + Send + Sync + 'static, panics: impl FnOnce()) {
        let _held = HOOKED.lock().unwrap_or_else(PoisonError::into_inner);
        let mine = std::thread::current().id();
        let before: Arc<Mutex<Option<Hook>>> = Arc::new(Mutex::new(Some(std::panic::take_hook())));
        let others = Arc::clone(&before);
        std::panic::set_hook(Box::new(move |info| {
            if std::thread::current().id() == mine {
                ours(info);
            } else if let Some(other) = others.lock().unwrap_or_else(PoisonError::into_inner).as_ref() {
                other(info);
            }
        }));
        panics();
        let restored = before.lock().unwrap_or_else(PoisonError::into_inner).take();
        if let Some(restored) = restored {
            std::panic::set_hook(restored);
        }
    }

    #[test]
    fn a_panic_leaves_its_place_and_never_its_message() {
        let dir = TempDir::new("panic");
        let line = line!() + 3;
        let mut caught = None;
        hooked(hook(dir.path().to_path_buf(), String::from("1.4.0"), super::write_panic, Box::new(|_| {})), || {
            caught = Some(std::panic::catch_unwind(|| panic!("{SECRET}")));
        });
        assert!(caught.is_some_and(|caught| caught.is_err()));
        let text = fs::read_to_string(dir.path().join(PANIC_FILE)).expect("the record");
        let value: Value = serde_json::from_str(&text).expect("JSON");
        assert_holds_no_payload(&value, &text);
        assert_eq!(value["file"], json!(kept_file(file!())));
        assert!(text.contains("diagnostics.rs"));
        assert_eq!(value["line"], json!(line));
        assert_eq!(value["category"], json!("app"));
        assert_eq!(value["version"], json!("1.4.0"));
    }

    #[test]
    fn the_page_takes_a_record_once() {
        let dir = TempDir::new("take");
        let diagnostics = Diagnostics::begin(dir.path().to_path_buf(), 7);
        assert_eq!(diagnostics.take(), (None, false));
        super::write_panic(dir.path(), &Record::at_location("src/main.rs", 3, "1.4.0", 5, 1)).expect("written");
        let answer = diagnostics.answer("1.4.0");
        assert_eq!(answer["panic"]["line"], json!(3));
        assert_eq!(answer["uncleanExit"], json!(false));
        assert!(!dir.path().join(PANIC_FILE).exists(), "taken, the record goes");
        assert_eq!(diagnostics.answer("1.4.0")["panic"], Value::Null);
        fs::write(dir.path().join(PANIC_FILE), "{\"file\": \"Ana's words\"}").expect("written");
        assert_eq!(diagnostics.take(), (None, false), "a record that doesn't read is dropped");
        assert!(!dir.path().join(PANIC_FILE).exists());
    }

    #[test]
    fn the_agents_panics_are_a_list_of_its_own_the_newest_kept_and_taken_once() {
        let dir = TempDir::new("agent-panics");
        for line in 1..=10 {
            super::add_agent_panic(dir.path(), &Record::at_location("src/home/keeper.rs", line, "1.4.0", 5, u64::from(line))).expect("written");
        }
        assert!(!dir.path().join(PANIC_FILE).exists(), "never the window's record, which its page would take");
        let taken = super::take_agent_panics(dir.path());
        assert_eq!(taken.iter().map(|record| record.line).collect::<Vec<_>>(), (3..=10).collect::<Vec<_>>(), "the newest eight");
        assert!(!dir.path().join(AGENT_PANICS_FILE).exists());
        assert!(super::take_agent_panics(dir.path()).is_empty(), "taken once");
        fs::write(dir.path().join(AGENT_PANICS_FILE), r#"[{"file": "Ana's words"}, 7]"#).expect("written");
        assert!(super::take_agent_panics(dir.path()).is_empty(), "what doesn't read is dropped");
        assert!(!dir.path().join(AGENT_PANICS_FILE).exists());
        fs::write(dir.path().join(AGENT_PANICS_FILE), "not a list").expect("written");
        super::add_agent_panic(dir.path(), &Record::at_location("src/main.rs", 3, "1.4.0", 5, 1)).expect("written over");
        assert_eq!(super::take_agent_panics(dir.path()).len(), 1);
    }

    #[test]
    fn an_agents_panic_leaves_its_place_in_its_own_list_and_never_its_message() {
        let dir = TempDir::new("agent-panic-hook");
        let line = line!() + 3;
        let mut caught = Vec::new();
        hooked(hook(dir.path().to_path_buf(), String::from("1.4.0"), super::add_agent_panic, Box::new(|_| {})), || {
            caught = (0..2).map(|_| std::panic::catch_unwind(|| panic!("{SECRET}"))).collect();
        });
        assert!(caught.len() == 2 && caught.iter().all(Result::is_err));
        let text = fs::read_to_string(dir.path().join(AGENT_PANICS_FILE)).expect("the records");
        let listed: Value = serde_json::from_str(&text).expect("JSON");
        let records = listed.as_array().expect("a list");
        assert_eq!(records.len(), 2, "one for each");
        for record in records {
            assert_holds_no_payload(record, &text);
            assert_eq!((record["file"].clone(), record["line"].clone()), (json!(kept_file(file!())), json!(line)));
        }
        assert!(!dir.path().join(PANIC_FILE).exists());
    }

    #[test]
    fn a_marker_left_behind_is_an_unclean_exit() {
        let dir = TempDir::new("marker");
        let first = Diagnostics::begin(dir.path().to_path_buf(), 100);
        assert!(!first.take().1, "no run before it");
        // The run ended without its exit: the next one finds its marker.
        let second = Diagnostics::begin(dir.path().to_path_buf(), 200);
        assert!(second.take().1);
        assert!(!second.take().1, "told once");
        assert_eq!(fs::read_to_string(dir.path().join(RUNNING_FILE)).expect("the marker"), marker(200));
        second.leaving();
        assert!(!dir.path().join(RUNNING_FILE).exists());
        let third = Diagnostics::begin(dir.path().to_path_buf(), 300);
        assert!(!third.take().1, "the run before left cleanly");
    }

    #[test]
    fn an_old_run_leaving_late_keeps_the_new_ones_marker() {
        let dir = TempDir::new("marker-late");
        let old = Diagnostics::begin(dir.path().to_path_buf(), 100);
        old.leaving();
        let new = Diagnostics::begin(dir.path().to_path_buf(), 200);
        old.leaving();
        assert_eq!(fs::read_to_string(dir.path().join(RUNNING_FILE)).expect("the marker"), marker(200), "the new run's marker stays");
        new.leaving();
        new.staying();
        assert!(dir.path().join(RUNNING_FILE).exists(), "written again when the run goes on");
        fs::write(dir.path().join(RUNNING_FILE), "not a marker").expect("written");
        assert!(Diagnostics::begin(dir.path().to_path_buf(), 300).take().1, "a marker that doesn't read counts as left behind");
    }
}
