//! The program's other folders (rule 62, change `host-program-folders`): a person who runs Claude Code with `CLAUDE_CONFIG_DIR` (one folder per account,
//! or a program that starts it with its own) has registry records and transcripts in that folder and not in `~/.claude`. This is the one place that
//! says which other folders are the program's, and so which the host reads.
//!
//! - **Learned from a live program.** While Remote is on, a listing asks (at most every ten seconds) which processes of the person's run Claude Code
//!   and what folder each names as its own in its environment (`CLAUDE_CONFIG_DIR`, and no other variable: the parser copies no other value). That is
//!   a sighting; it is not yet a folder.
//! - **Admitted only with proof.** [`admit`] holds a folder only when it is a real folder of the person's own in a place the host may read (not the
//!   home folder, the `Library`, the default folder, a folder of Sylo's own state itself, or one that holds any of them), reached by no link, and a
//!   live Claude Code of the person's wrote its own registry record `sessions/<pid>.json` in it. Anyone of the person's user id can set the variable;
//!   it only widens which folder's files of the two fixed shapes (record, transcript) are read, and the reader of those (`Files`) is unchanged.
//! - **Remembered.** The folders are kept in a private file of the host's own (at most eight, 16 KiB), so the sessions of a folder are listed when no
//!   process of it runs. A folder not seen for a week goes, and each folder passes the place checks again before every listing.

use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, PoisonError};

use super::{ENDED_MS, Files};
#[cfg(unix)]
use crate::{own_config, paths};

/// The most other folders held.
pub const MOST: usize = 8;
/// How often the running programs are looked at, in milliseconds.
const EVERY_MS: u64 = 10_000;
/// The longest folder path held, in bytes.
const LONGEST: usize = 1024;
/// The most of the memory file that is read.
const MEMORY_BYTES: u64 = 16 * 1024;
/// How much a folder's last-seen time may move before the memory file is written again.
const SAVE_EVERY_MS: u64 = 60 * 60 * 1000;
/// The most sightings one look gives.
const MOST_SIGHTINGS: usize = 64;

/// Processes of the person's that run the program, with the folder each names as its own: `(pid, CLAUDE_CONFIG_DIR)`.
pub type Sighting = dyn Fn() -> Vec<(u32, PathBuf)> + Send + Sync;

#[derive(Clone, Debug, PartialEq, Eq)]
struct Entry {
    path: PathBuf,
    // When a program was last seen in it, or a listing last found a session of the week in it, in milliseconds.
    seen: u64,
    // What the memory file says of `seen`.
    saved: u64,
}

#[derive(Default)]
struct State {
    entries: Vec<Entry>,
    looked_ms: Option<u64>,
}

/// How the program's other folders are learned and kept.
#[derive(Default)]
pub struct Program {
    sight: Option<Box<Sighting>>,
    memory: Option<PathBuf>,
    state: Mutex<State>,
}

impl Program {
    pub(super) fn seeing(mut self, sight: Box<Sighting>) -> Self {
        self.sight = Some(sight);
        // A new way to look is used at the next listing, not ten seconds on.
        self.state.get_mut().unwrap_or_else(PoisonError::into_inner).looked_ms = None;
        self
    }

    /// Keeps the folders in `file` for the listings to check.
    pub(super) fn remember(&mut self, file: PathBuf, _files: &Files, _now_ms: u64) {
        let entries = load(&file);
        self.memory = Some(file);
        // Nothing is looked at here: the folders are checked and held at a listing, which is while Remote is on.
        self.state.lock().unwrap_or_else(PoisonError::into_inner).entries = entries;
    }

    /// Lets go of every folder held (Remote is off): they are kept in the memory and held again at the next listing.
    pub(super) fn release(&self, files: &Files) {
        files.hold(Vec::new());
    }

    /// Looks at the folders held (each passes the place checks again, and one not seen for a week goes) and, when it is time, at the running programs.
    /// A listing calls this and only while Remote is on.
    pub(super) fn learn(&self, files: &Files, now_ms: u64) {
        if self.sight.is_none() && self.memory.is_none() {
            return;
        }
        let due = {
            let mut state = self.state.lock().unwrap_or_else(PoisonError::into_inner);
            self.settle(files, &mut state, now_ms);
            let due = self.sight.is_some() && state.looked_ms.is_none_or(|at| now_ms.saturating_sub(at) >= EVERY_MS);
            if due {
                state.looked_ms = Some(now_ms);
            }
            due
        };
        let Some(look) = self.sight.as_ref().filter(|_| due) else { return };
        // Asked with no lock held: a look reads other processes and has its own bound.
        let sighted = look();
        let mut admitted: Vec<PathBuf> = Vec::new();
        for (pid, path) in sighted.into_iter().take(MOST_SIGHTINGS) {
            let Some(path) = path.to_str().and_then(|text| admit(files, text, Some(pid))) else { continue };
            // A folder is looked in once: not one that holds, or is held by, another admitted in this look.
            if admitted.iter().any(|had| *had != path && (had.starts_with(&path) || path.starts_with(had))) {
                continue;
            }
            if !admitted.contains(&path) {
                admitted.push(path);
            }
        }
        if admitted.is_empty() {
            return;
        }
        let mut state = self.state.lock().unwrap_or_else(PoisonError::into_inner);
        for path in admitted {
            match state.entries.iter_mut().find(|entry| entry.path == path) {
                Some(entry) => entry.seen = now_ms,
                None => state.entries.push(Entry { path, seen: now_ms, saved: 0 }),
            }
        }
        self.settle(files, &mut state, now_ms);
    }

    /// The folders held pass the place checks again (a listing that looks at no process calls this).
    pub(super) fn recheck(&self, files: &Files, now_ms: u64) {
        if self.memory.is_none() && self.sight.is_none() {
            return;
        }
        let mut state = self.state.lock().unwrap_or_else(PoisonError::into_inner);
        self.settle(files, &mut state, now_ms);
    }

    /// A listing found a session of the week in each of `folders`: they are in use, and kept for another week.
    pub(super) fn used(&self, files: &Files, folders: &HashSet<PathBuf>, now_ms: u64) {
        let mut state = self.state.lock().unwrap_or_else(PoisonError::into_inner);
        let mut touched = false;
        for entry in state.entries.iter_mut().filter(|entry| folders.contains(&entry.path)) {
            entry.seen = now_ms;
            touched = true;
        }
        if touched {
            self.settle(files, &mut state, now_ms);
        }
    }

    // Drops what is past its week or no longer passes the place checks, keeps the newest eight, hands the folders to the reader and writes the memory
    // when the set changed or a time moved by an hour.
    fn settle(&self, files: &Files, state: &mut State, now_ms: u64) {
        let before: Vec<PathBuf> = state.entries.iter().map(|entry| entry.path.clone()).collect();
        state.entries.retain(|entry| now_ms.saturating_sub(entry.seen) <= ENDED_MS && still(files, &entry.path));
        state.entries.sort_by(|a, b| b.seen.cmp(&a.seen).then_with(|| a.path.cmp(&b.path)));
        state.entries.dedup_by(|later, earlier| later.path == earlier.path);
        state.entries.truncate(MOST);
        let held: Vec<PathBuf> = state.entries.iter().map(|entry| entry.path.clone()).collect();
        files.hold(held.clone());
        let mut after = held;
        after.sort();
        let mut was = before;
        was.sort();
        let moved = state.entries.iter().any(|entry| entry.seen.saturating_sub(entry.saved) >= SAVE_EVERY_MS);
        if let Some(file) = &self.memory
            && (after != was || moved)
            && save(file, &state.entries)
        {
            for entry in &mut state.entries {
                entry.saved = entry.seen;
            }
        }
    }
}

// Whether `path` still passes the place checks and has a real `projects` or `sessions` folder of the person's own: the checks of a remembered folder,
// whose program has gone (so there is no process to show it).
fn still(files: &Files, path: &Path) -> bool {
    let Some(text) = path.to_str() else { return false };
    place(files, text).is_some() && ["projects", "sessions"].iter().any(|name| real(files, &path.join(name)))
}

#[cfg(unix)]
fn real(files: &Files, path: &Path) -> bool {
    use std::os::unix::fs::MetadataExt;
    fs::symlink_metadata(path).is_ok_and(|metadata| metadata.file_type().is_dir() && files.person().is_some_and(|person| metadata.uid() == person))
}

#[cfg(not(unix))]
fn real(_: &Files, _: &Path) -> bool {
    false
}

/// A folder a program named as its own, if the host may hold it (see the module): `Some(pid)` is the process that named it, whose own registry record in
/// the folder is the proof that it is the program's. The path it is held as is returned.
pub(super) fn admit(files: &Files, text: &str, pid: Option<u32>) -> Option<PathBuf> {
    let path = place(files, text)?;
    if let Some(pid) = pid
        && !registered(files, &path, pid)
    {
        return None;
    }
    Some(path)
}

// Every check of a place, whoever shows it.
#[cfg(unix)]
fn place(files: &Files, text: &str) -> Option<PathBuf> {
    use std::os::unix::fs::MetadataExt;
    let trimmed = text.trim_end_matches('/');
    if trimmed.len() > LONGEST || !paths::is_canonical(trimmed) {
        return None;
    }
    let path = PathBuf::from(trimmed);
    // Not a link, and none on the way to it.
    if fs::canonicalize(&path).ok()? != path {
        return None;
    }
    let home = files.home()?;
    let default = files.folders(false).into_iter().next()?;
    // Strictly inside the home folder, and not in the `Library`.
    if path == home || !path.starts_with(home) || path.starts_with(home.join("Library")) {
        return None;
    }
    // A hidden folder: the first part below the home folder starts with a dot, as `.claude` and `.sylo3-development` do. A path with a hidden segment is
    // protected (rule 23), so the host's own change ops can never write in it; a folder they could write is one a model could forge a record in.
    if !path.strip_prefix(home).ok()?.components().next().and_then(|part| part.as_os_str().to_str()).is_some_and(|name| name.starts_with('.')) {
        return None;
    }
    // Not the default folder or inside it (its files are read already, as they always were) and not one that holds it.
    if path.starts_with(&default) || default.starts_with(&path) {
        return None;
    }
    // Not another folder held, nor one that holds or is held by one (a folder is looked in once).
    if files.others().iter().any(|held| *held != path && (held.starts_with(&path) || path.starts_with(held))) {
        return None;
    }
    // Sylo's own state: a folder of its own is never read as a whole (its top level is Sylo's files), and a folder that holds one is not either. A
    // folder strictly inside one of the state folders is the program's, as the registry and transcripts are read by shape.
    for folder in own_config::FOLDERS {
        let own = home.join(folder);
        if path == own || own.starts_with(&path) {
            return None;
        }
    }
    let state: Vec<PathBuf> = own_config::FOLDERS.iter().map(|folder| home.join(folder)).collect();
    // The family (`~/.config/sylo`, `~/.config/sylo-<name>`) holds nothing of the program's: not inside one, not one, not above one.
    for own in own_config::places(home).into_iter().map(PathBuf::from).filter(|own| !state.contains(own)) {
        if path.starts_with(&own) || own.starts_with(&path) {
            return None;
        }
    }
    if path == home.join(own_config::CONFIG_FOLDER) {
        return None;
    }
    // No place where a program keeps a login.
    if path.components().any(|part| part.as_os_str().to_str().is_none_or(|name| super::CREDENTIAL_FOLDERS.contains(&name))) {
        return None;
    }
    // A real folder, the person's own.
    let metadata = fs::symlink_metadata(&path).ok()?;
    (metadata.file_type().is_dir() && files.person().is_some_and(|person| metadata.uid() == person)).then_some(path)
}

#[cfg(not(unix))]
fn place(_: &Files, _: &str) -> Option<PathBuf> {
    None
}

// Whether `folder` holds a registry record `sessions/<pid>.json` that a live program of that number wrote: opened as any record is, and the process it
// names runs and started when the record says.
#[cfg(unix)]
fn registered(files: &Files, folder: &Path, pid: u32) -> bool {
    use std::io::Read;
    let record = folder.join("sessions").join(format!("{pid}.json"));
    let Ok(file) = super::open_private(folder, &record, files.person()) else { return false };
    let mut text = String::new();
    if file.take(super::MAX_RECORD).read_to_string(&mut text).is_err() {
        return false;
    }
    super::parse_record(&text, 0).is_some_and(|record| record.pid == pid && super::process_is(&record))
}

#[cfg(not(unix))]
fn registered(_: &Files, _: &Path, _: u32) -> bool {
    false
}

// The memory file: `{"v":1,"folders":[{"path":..,"seen":ms}]}`. A file that cannot be read whole, is over 16 KiB or is not of this shape is empty.
fn load(file: &Path) -> Vec<Entry> {
    use std::io::Read;
    let Ok(mut open) = fs::File::open(file) else { return Vec::new() };
    let mut bytes = Vec::new();
    if open.by_ref().take(MEMORY_BYTES + 1).read_to_end(&mut bytes).is_err() || bytes.len() as u64 > MEMORY_BYTES {
        return Vec::new();
    }
    let Ok(serde_json::Value::Object(document)) = serde_json::from_slice::<serde_json::Value>(&bytes) else { return Vec::new() };
    if document.get("v").and_then(serde_json::Value::as_u64) != Some(1) {
        return Vec::new();
    }
    let Some(list) = document.get("folders").and_then(serde_json::Value::as_array) else { return Vec::new() };
    list.iter()
        .filter_map(|each| {
            let path = each.get("path")?.as_str().filter(|path| path.len() <= LONGEST)?;
            let seen = each.get("seen")?.as_u64()?;
            Some(Entry { path: PathBuf::from(path), seen, saved: seen })
        })
        .take(MOST)
        .collect()
}

// Writes the memory file, private, by a temporary file and a rename. Whether it was written.
#[cfg(unix)]
fn save(file: &Path, entries: &[Entry]) -> bool {
    use std::io::Write;
    use std::os::unix::fs::OpenOptionsExt;
    let list: Vec<serde_json::Value> = entries.iter().filter_map(|entry| Some(serde_json::json!({"path": entry.path.to_str()?, "seen": entry.seen}))).collect();
    let text = serde_json::json!({"v": 1, "folders": list}).to_string();
    let temporary = file.with_extension("json.tmp");
    let _ = fs::remove_file(&temporary);
    let written = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(&temporary)
        .and_then(|mut open| open.write_all(text.as_bytes()))
        .and_then(|()| fs::rename(&temporary, file));
    if written.is_err() {
        let _ = fs::remove_file(&temporary);
    }
    written.is_ok()
}

#[cfg(not(unix))]
fn save(_: &Path, _: &[Entry]) -> bool {
    false
}

/// The environment a program was started with, read as the kernel hands it over (`KERN_PROCARGS2`): the number of arguments, the path it ran, the
/// arguments, then the environment as `NAME=value` entries, each ended by a NUL. Gives the folder the process names as its own when it is Claude Code
/// (its first argument is named `claude`, its path is a Claude Code install, or it is a runtime run on Claude Code's `cli.js`), and nothing otherwise.
///
/// Only the value of an entry whose name is exactly `CLAUDE_CONFIG_DIR` is taken: no other variable's value is copied, kept or compared, and an
/// argument that looks like one is no variable.
pub fn config_dir_of(block: &[u8]) -> Option<String> {
    let argc = usize::try_from(u32::from_ne_bytes(block.get(..4)?.try_into().ok()?)).ok()?;
    if argc == 0 || argc > 4096 {
        return None;
    }
    let mut rest = block.get(4..)?;
    let (ran, after) = until_nul(rest)?;
    // The padding the kernel puts between the path and the arguments.
    rest = after;
    while let Some((&0, tail)) = rest.split_first() {
        rest = tail;
    }
    let mut arguments: Vec<&[u8]> = Vec::with_capacity(argc.min(8));
    for index in 0..argc {
        let (argument, after) = until_nul(rest)?;
        if index < 2 {
            arguments.push(argument);
        }
        rest = after;
    }
    if !is_claude_code(ran, &arguments) {
        return None;
    }
    let mut found = None;
    while let Some((entry, after)) = until_nul(rest) {
        if entry.is_empty() {
            break;
        }
        if let Some(value) = entry.strip_prefix(b"CLAUDE_CONFIG_DIR=") {
            // The first, as `getenv` finds it.
            found = std::str::from_utf8(value).ok().map(str::to_owned);
            break;
        }
        rest = after;
    }
    found
}

// The arguments of a block of a process's arguments and environment (`KERN_PROCARGS2`) when the process is Claude Code, and none otherwise. The environment is never read.
fn claude_arguments(block: &[u8]) -> Option<Vec<&[u8]>> {
    let argc = block.get(..4).and_then(|head| head.try_into().ok()).map(u32::from_ne_bytes).and_then(|argc| usize::try_from(argc).ok())?;
    if argc == 0 || argc > 4096 {
        return None;
    }
    let (ran, mut rest) = block.get(4..).and_then(until_nul)?;
    while let Some((&0, tail)) = rest.split_first() {
        rest = tail;
    }
    let mut arguments: Vec<&[u8]> = Vec::new();
    for _ in 0..argc {
        let (argument, after) = until_nul(rest)?;
        arguments.push(argument);
        rest = after;
    }
    let head: Vec<&[u8]> = arguments.iter().take(2).copied().collect();
    is_claude_code(ran, &head).then_some(arguments)
}

/// Whether a block of a process's arguments and environment (`KERN_PROCARGS2`) is Claude Code running `session` as its own: one of its arguments is the id, alone
/// or as the value of `--resume=` or `--session-id=`. A copy (`--fork-session`) writes a session of its own and is none. Only the arguments are read, never
/// the environment.
pub fn names_session(block: &[u8], session: &str) -> bool {
    let Some(arguments) = claude_arguments(block) else { return false };
    let id = session.as_bytes();
    let named = |argument: &&[u8]| {
        *argument == id
            || argument.strip_prefix(b"--resume=").is_some_and(|value| value == id)
            || argument.strip_prefix(b"--session-id=").is_some_and(|value| value == id)
    };
    !arguments.contains(&&b"--fork-session"[..]) && arguments.iter().skip(1).any(named)
}

/// Whether a block is Claude Code continuing the latest session of the folder it runs in (`-c`, `--continue`, or `c` among short flags such as `-pc`) and not as a
/// copy: it names no id, and the host does not read which session is the latest, so it is a possible writer of any session of its program folder. Gives that
/// folder: `Some(None)` is the default one, `Some(Some(folder))` the one `CLAUDE_CONFIG_DIR` names (the only variable read), none when it is no such process.
pub fn continues(block: &[u8]) -> Option<Option<String>> {
    let arguments = claude_arguments(block)?;
    let short = |argument: &&[u8]| {
        argument.len() > 1 && argument[0] == b'-' && argument[1] != b'-' && argument[1..].iter().all(u8::is_ascii_alphabetic) && argument.contains(&b'c')
    };
    let continuing = arguments.iter().skip(1).any(|argument| *argument == b"--continue" || short(argument));
    (continuing && !arguments.contains(&&b"--fork-session"[..])).then(|| config_dir_of(block))
}

/// Whether one program of the person's writes a session of `config` (its program folder, `default` being the folder a program with no `CLAUDE_CONFIG_DIR` uses).
fn writes(block: &[u8], session: &str, config: &Path, default: &Path) -> bool {
    names_session(block, session) || continues(block).is_some_and(|folder| same_folder(folder.as_deref().map_or(default, Path::new), config))
}

// Whether two paths name one folder: each is made canonical when it can be (a trailing slash, a link or a `..` in a `CLAUDE_CONFIG_DIR` is the same folder), else read as written.
fn same_folder(one: &Path, other: &Path) -> bool {
    let real = |path: &Path| std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    one == other || real(one) == real(other)
}

/// What a look at one process found.
pub enum Seen {
    /// Not the person's, not Claude Code's kind of program, or gone since it was listed.
    Other,
    /// A program that may be Claude Code, of the person's, alive, whose arguments could not be read: a look that cannot be made whole.
    Unreadable,
    /// The arguments and environment block of a program that may be Claude Code.
    Block(Vec<u8>),
}

/// Whether a live Claude Code of the person's writes `session` (of program folder `config`) over the programs `pids` lists: `Some(true)` when one does,
/// `Some(false)` when none does, and `None` when the look could not be made whole, which is a writer: an empty list (no system lists none), a program that
/// is alive and could not be read, more than `limit` reads, or `over` saying time is up.
pub fn scan_writers(
    pids: &[i32],
    limit: usize,
    over: &dyn Fn() -> bool,
    mut inspect: impl FnMut(i32) -> Seen,
    session: &str,
    config: &Path,
    default: &Path,
) -> Option<bool> {
    if pids.is_empty() {
        return None;
    }
    let mut read = 0;
    for pid in pids {
        if over() {
            return None;
        }
        match inspect(*pid) {
            Seen::Other => {}
            Seen::Unreadable => return None,
            Seen::Block(block) => {
                read += 1;
                if read > limit {
                    return None;
                }
                if writes(&block, session, config, default) {
                    return Some(true);
                }
            }
        }
    }
    Some(false)
}

/// How many times a look at who writes a session is made again when it could not be made whole (a busy machine with thousands of programs ends one by time, and a
/// program that exits mid-look is unreadable): a session the person's own words cannot reach for that alone is a session that never resumes.
pub const WRITER_LOOKS: usize = 4;

/// The first whole answer of up to `attempts` looks, none when every one fell short.
pub fn whole_look(attempts: usize, mut look: impl FnMut() -> Option<bool>) -> Option<bool> {
    (0..attempts).find_map(|_| look())
}

// The bytes up to the first NUL, and what follows it.
fn until_nul(bytes: &[u8]) -> Option<(&[u8], &[u8])> {
    let end = bytes.iter().position(|byte| *byte == 0)?;
    Some((&bytes[..end], &bytes[end + 1..]))
}

fn basename(path: &[u8]) -> &[u8] {
    path.rsplit(|byte| *byte == b'/').next().unwrap_or(path)
}

// Whether a process is Claude Code: its first argument is named `claude`, the path it ran is a Claude Code install (`.../claude/versions/<version>`), or
// it is a runtime started on Claude Code's `cli.js` (`.../@anthropic-ai/claude-code/cli.js` as its first argument after its own name).
fn is_claude_code(ran: &[u8], arguments: &[&[u8]]) -> bool {
    let named = arguments.first().is_some_and(|first| basename(first) == b"claude");
    // Claude Code runs its bundled `find` and `grep` by starting its own install under another name (`bfs`, `ugrep`): those are helpers, not Claude Code.
    let install = installed(ran) && arguments.first().is_none_or(|first| basename(first) == b"claude" || basename(first) == basename(ran));
    let script = arguments.get(1).is_some_and(|script| script.ends_with(b"/@anthropic-ai/claude-code/cli.js"));
    named || install || script
}

// Whether a path is `.../claude/versions/<version>`.
fn installed(path: &[u8]) -> bool {
    let mut parts = path.rsplit(|byte| *byte == b'/');
    let (Some(version), Some(versions), Some(program)) = (parts.next(), parts.next(), parts.next()) else { return false };
    !version.is_empty() && versions == b"versions" && program == b"claude"
}

/// The processes of the person's own that run Claude Code, with the folder each names as its own (`config_dir_of`): the look a listing makes while
/// Remote is on. Where the system gives a process's environment to a process of the same user only (macOS); none elsewhere.
pub fn live(person: u32) -> Vec<(u32, PathBuf)> {
    #[cfg(target_os = "macos")]
    {
        mac::sightings(person)
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = person;
        Vec::new()
    }
}

/// Whether a live Claude Code of the person's runs `session` as its own, which its registry record may not show (`claude -p` writes none): `Some(false)` when
/// none does, `None` when the look could not be made whole (too many programs, too slow, or not a system that gives the arguments), which the caller takes as a
/// writer. The arguments are read; of the environment only `CLAUDE_CONFIG_DIR`, of a program that continues the latest session (`continues`), and its value is never logged or sent.
pub fn writing(person: u32, session: &str, config: &Path, default: &Path) -> Option<bool> {
    #[cfg(target_os = "macos")]
    {
        mac::writing(person, session, config, default)
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (person, session, config, default);
        None
    }
}

#[cfg(target_os = "macos")]
#[allow(unsafe_code)]
mod mac {
    use std::ffi::c_void;
    use std::path::{Path, PathBuf};
    use std::time::{Duration, Instant};

    use super::{Seen, basename, claude_arguments, config_dir_of, installed};

    /// The most processes whose arguments are read, and how long a look may take.
    const READS: usize = 64;
    const STOP: Duration = Duration::from_millis(250);
    /// The most of one process's arguments and environment that is read.
    const BLOCK: usize = 1 << 20;

    fn all_pids() -> Vec<i32> {
        // SAFETY: with no buffer, proc_listallpids only counts the processes.
        let counted = unsafe { libc::proc_listallpids(std::ptr::null_mut(), 0) };
        let Some(room) = usize::try_from(counted).ok().filter(|counted| *counted > 0).map(|counted| counted.saturating_mul(2).saturating_add(64)) else {
            return Vec::new();
        };
        let mut pids = vec![0_i32; room];
        let Ok(bytes) = i32::try_from(room.saturating_mul(std::mem::size_of::<i32>())) else { return Vec::new() };
        // SAFETY: `pids` is writable memory of exactly `bytes` bytes, which outlives the call.
        let listed = unsafe { libc::proc_listallpids(pids.as_mut_ptr().cast::<c_void>(), bytes) };
        pids.truncate(usize::try_from(listed).unwrap_or(0).min(room));
        pids.into_iter().filter(|pid| *pid > 1).collect()
    }

    fn owner(pid: i32) -> Option<u32> {
        // SAFETY: `info` is writable memory of the size given, which outlives the call; the call writes at most that many bytes.
        let (got, info) = unsafe {
            let mut info: libc::proc_bsdinfo = std::mem::zeroed();
            let size = i32::try_from(std::mem::size_of::<libc::proc_bsdinfo>()).ok()?;
            let got = libc::proc_pidinfo(pid, libc::PROC_PIDTBSDINFO, 0, (&raw mut info).cast::<c_void>(), size);
            (got, info)
        };
        // A process that has exited and not yet been waited for (SZOMB) has no arguments to read and is no program.
        (got > 0 && info.pbi_status != libc::SZOMB).then_some(info.pbi_uid)
    }

    fn program_of(pid: i32) -> Option<Vec<u8>> {
        let mut buffer = vec![0_u8; usize::try_from(libc::PROC_PIDPATHINFO_MAXSIZE).ok()?];
        // SAFETY: `buffer` is writable memory of the size given, which outlives the call.
        let length = unsafe { libc::proc_pidpath(pid, buffer.as_mut_ptr().cast::<c_void>(), u32::try_from(buffer.len()).ok()?) };
        let length = usize::try_from(length).ok().filter(|length| *length > 0)?;
        buffer.truncate(length);
        Some(buffer)
    }

    fn arguments_of(pid: i32, block: &mut Vec<u8>) -> bool {
        let mut name = [libc::CTL_KERN, libc::KERN_PROCARGS2, pid];
        block.resize(BLOCK, 0);
        let mut length = block.len();
        // SAFETY: `name` is three integers, and the buffer and its length are ours.
        let status = unsafe { libc::sysctl(name.as_mut_ptr(), 3, block.as_mut_ptr().cast::<c_void>(), &raw mut length, std::ptr::null_mut(), 0) };
        block.truncate(if status == 0 { length.min(BLOCK) } else { 0 });
        status == 0
    }

    /// A look at who names a session may read more programs and take longer than the look for folders, and says so when it was cut short.
    const WRITER_READS: usize = 512;
    const WRITER_STOP: Duration = Duration::from_millis(3000);

    pub(super) fn writing(person: u32, session: &str, config: &Path, default: &Path) -> Option<bool> {
        super::whole_look(super::WRITER_LOOKS, || {
            let began = Instant::now();
            let pids = all_pids();
            let mut block = Vec::new();
            let inspect = |pid: i32| look(pid, person, &mut block);
            super::scan_writers(&pids, WRITER_READS, &|| began.elapsed() >= WRITER_STOP, inspect, session, config, default)
        })
    }

    /// A look at one process for `writing`.
    pub(super) fn look(pid: i32, person: u32, block: &mut Vec<u8>) -> Seen {
        if owner(pid) != Some(person) {
            return Seen::Other;
        }
        // Alive and the person's own, so a failure to look is a look not made whole; one that has exited since the list is no program.
        let unreadable = || if owner(pid) == Some(person) { Seen::Unreadable } else { Seen::Other };
        // The program's file may have been replaced or removed while it runs (an app updated in place): its path is then unknown, and its arguments, which
        // carry the path it ran, say whether it is Claude Code. Only a program whose arguments cannot be read either is a look not made whole.
        let Some(program) = program_of(pid) else {
            return if !arguments_of(pid, block) {
                unreadable()
            } else if claude_arguments(block).is_some() {
                Seen::Block(block.clone())
            } else {
                Seen::Other
            };
        };
        let name = basename(&program);
        if !(name == b"claude" || installed(&program) || matches!(name, b"node" | b"bun" | b"nodejs")) {
            return Seen::Other;
        }
        // A runtime that runs something else (a tool server, of which a busy machine has hundreds) writes no session: it is no program of the look, and none of its reads.
        if !arguments_of(pid, block) {
            unreadable()
        } else if claude_arguments(block).is_some() {
            Seen::Block(block.clone())
        } else {
            Seen::Other
        }
    }

    pub(super) fn sightings(person: u32) -> Vec<(u32, PathBuf)> {
        let began = Instant::now();
        // The programs that run as `claude`, or from a Claude Code install, first; then the runtimes, whose first argument says whether they run it.
        let (mut direct, mut runtimes) = (Vec::new(), Vec::new());
        for pid in all_pids() {
            if began.elapsed() >= STOP {
                return Vec::new();
            }
            let Some(program) = program_of(pid) else { continue };
            let name = basename(&program);
            if name == b"claude" || installed(&program) {
                direct.push(pid);
            } else if matches!(name, b"node" | b"bun" | b"nodejs") {
                runtimes.push(pid);
            }
        }
        let mut found = Vec::new();
        let mut block = Vec::new();
        for pid in direct.into_iter().chain(runtimes).filter(|pid| owner(*pid) == Some(person)).take(READS) {
            if began.elapsed() >= STOP {
                break;
            }
            if arguments_of(pid, &mut block)
                && let Some(dir) = config_dir_of(&block)
                && let Ok(pid) = u32::try_from(pid)
            {
                found.push((pid, PathBuf::from(dir)));
            }
        }
        found
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::super::Files;
    use super::{Entry, Seen, admit, config_dir_of, continues, installed, load, names_session, save, scan_writers, whole_look};

    // The block the kernel gives for a process: the number of arguments, the path it ran, a padding of NULs, the arguments, the environment.
    fn block(ran: &str, arguments: &[&str], environment: &[&str]) -> Vec<u8> {
        let mut bytes = u32::try_from(arguments.len()).expect("a few").to_ne_bytes().to_vec();
        bytes.extend_from_slice(ran.as_bytes());
        bytes.extend_from_slice(&[0, 0, 0]);
        for each in arguments.iter().chain(environment) {
            bytes.extend_from_slice(each.as_bytes());
            bytes.push(0);
        }
        bytes.push(0);
        bytes
    }

    #[test]
    fn the_folder_a_claude_code_process_names_is_read_from_its_environment_and_nothing_else_of_it() {
        let ran = "/Users/a/.local/share/claude/versions/2.1.322";
        let env = ["HOME=/Users/a", "SECRET_TOKEN=abc", "CLAUDE_CONFIG_DIR=/Users/a/Work Cfg/two words", "PATH=/bin"];
        assert_eq!(config_dir_of(&block(ran, &["claude", "-p"], &env)).as_deref(), Some("/Users/a/Work Cfg/two words"));
        // A relative value is read as written; `admit` is what refuses it.
        assert_eq!(config_dir_of(&block(ran, &["claude"], &["CLAUDE_CONFIG_DIR=rel/x"])).as_deref(), Some("rel/x"));
        // The variable named among the arguments is no variable.
        assert_eq!(config_dir_of(&block(ran, &["claude", "CLAUDE_CONFIG_DIR=/x"], &["HOME=/Users/a"])), None);
        // Another variable that ends in the name, or begins with it, is not it.
        assert_eq!(config_dir_of(&block(ran, &["claude"], &["MY_CLAUDE_CONFIG_DIR=/x", "CLAUDE_CONFIG_DIRS=/y"])), None);
        // Not Claude Code: nothing is read of its environment.
        assert_eq!(config_dir_of(&block("/bin/zsh", &["zsh"], &["CLAUDE_CONFIG_DIR=/x"])), None);
        // A runtime on Claude Code's script is.
        let script = "/Users/a/.nvm/lib/node_modules/@anthropic-ai/claude-code/cli.js";
        assert_eq!(config_dir_of(&block("/usr/local/bin/node", &["node", script], &["CLAUDE_CONFIG_DIR=/Users/a/c"])).as_deref(), Some("/Users/a/c"));
        assert_eq!(config_dir_of(&block("/usr/local/bin/node", &["node", "/x/other.js"], &["CLAUDE_CONFIG_DIR=/Users/a/c"])), None);
        // The first entry of that name is the one, as `getenv` finds it.
        assert_eq!(config_dir_of(&block(ran, &["claude"], &["CLAUDE_CONFIG_DIR=/first", "CLAUDE_CONFIG_DIR=/second"])).as_deref(), Some("/first"));
        // A block cut short or with no arguments is nothing.
        assert_eq!(config_dir_of(&[1, 0]), None);
        assert_eq!(config_dir_of(&block(ran, &[], &["CLAUDE_CONFIG_DIR=/x"])), None);
        assert!(installed(b"/a/claude/versions/2.1.1") && !installed(b"/a/other/versions/2.1.1") && !installed(b"/versions/2.1.1"));
    }

    // The system's reader, on a real process: a program that runs from a Claude Code install path with `CLAUDE_CONFIG_DIR` in its environment is seen with
    // that folder and nothing else of its environment; one that is not Claude Code, or belongs to no one asking, is not.
    #[cfg(target_os = "macos")]
    #[test]
    fn the_systems_reader_sees_the_folder_a_claude_code_process_names_and_no_other_process() {
        use std::os::unix::fs::MetadataExt;
        let dir = crate::testing::TempDir::new("live");
        let installed = dir.path().join("claude/versions/9.9.9");
        let elsewhere = dir.path().join("tools/sleeper");
        for program in [&installed, &elsewhere] {
            std::fs::create_dir_all(program.parent().expect("a parent")).expect("a folder");
            std::fs::copy("/bin/sleep", program).expect("a copy");
        }
        let start = |program: &std::path::Path, folder: &str| {
            std::process::Command::new(program)
                .arg("60")
                .env("CLAUDE_CONFIG_DIR", folder)
                .env("SYLO_TEST_OTHER", "not-this")
                .stdin(std::process::Stdio::null())
                .spawn()
                .expect("a process")
        };
        let (mut claude, mut other) = (start(&installed, "/tmp/the-folder-it-names"), start(&elsewhere, "/tmp/not-claude-code"));
        let person = std::fs::metadata(dir.path()).expect("a folder").uid();
        let seen = super::live(person);
        let (named, unnamed) = (seen.iter().find(|(pid, _)| *pid == claude.id()), seen.iter().find(|(pid, _)| *pid == other.id()));
        let named = named.map(|(_, folder)| folder.clone());
        let nobody = super::live(person.wrapping_add(1));
        let _ = (claude.kill(), other.kill(), claude.wait(), other.wait());
        assert_eq!(named, Some(std::path::PathBuf::from("/tmp/the-folder-it-names")));
        assert_eq!(unnamed, None);
        assert!(nobody.iter().all(|(pid, _)| *pid != claude.id()), "a process of another user is not read");
    }

    // A program of our own that only sleeps (a copy of a system program may be killed by the system).
    #[cfg(target_os = "macos")]
    fn sleeper(dir: &std::path::Path) -> std::path::PathBuf {
        let source = dir.join("sleeper.c");
        std::fs::write(&source, "#include <stdio.h>\n#include <stdlib.h>\n#include <unistd.h>\nint main(void) { const char *ready = getenv(\"SLEEPER_READY\"); FILE *f = ready ? fopen(ready, \"w\") : NULL; if (f) fclose(f); sleep(60); return 0; }\n").expect("a source");
        let built = dir.join("sleeper");
        assert!(std::process::Command::new("cc").arg(&source).arg("-o").arg(&built).status().expect("a compiler").success());
        built
    }

    // A program of the person's whose file was deleted while it runs has no path the system can give: it is told by its arguments, and is a writer only when it is
    // Claude Code and names the session. One that is not Claude Code is no writer and no look that cannot be made whole.
    #[cfg(target_os = "macos")]
    #[test]
    fn a_program_whose_file_was_deleted_while_it_runs_is_told_by_its_arguments() {
        use std::os::unix::fs::MetadataExt;
        let dir = crate::testing::TempDir::new("deleted");
        let person = std::fs::metadata(dir.path()).expect("a folder").uid();
        // Its argument stands for the session id here.
        let session = "a-session";
        let built = sleeper(dir.path());
        let spawn = |path: &str| {
            let program = dir.path().join(path);
            std::fs::create_dir_all(program.parent().expect("a parent")).expect("a folder");
            std::fs::copy(&built, &program).expect("a copy");
            let ready = program.with_extension("ready");
            let child =
                std::process::Command::new(&program).arg(session).env("SLEEPER_READY", &ready).stdin(std::process::Stdio::null()).spawn().expect("a process");
            // Deleted once the program is running its own code, not while the system is still mapping it in (a loaded host can take far longer than any fixed wait,
            // and a program whose file goes mid-start is killed by the system).
            let began = std::time::Instant::now();
            while !ready.exists() {
                assert!(began.elapsed() < std::time::Duration::from_secs(120), "the program never started");
                std::thread::sleep(std::time::Duration::from_millis(20));
            }
            std::fs::remove_file(&program).expect("deleted");
            child
        };
        let (mut claude, mut other) = (spawn("claude/versions/9.9.9"), spawn("tools/sleeper"));
        let (first, second) = (claude.try_wait().expect("a status"), other.try_wait().expect("a status"));
        assert!(first.is_none() && second.is_none(), "both still run: {first:?} {second:?}");
        let (mut block, mut cut) = (Vec::new(), Vec::new());
        let pid = |child: &std::process::Child| i32::try_from(child.id()).expect("a pid");
        let (a, b) = (super::mac::look(pid(&claude), person, &mut block), super::mac::look(pid(&other), person, &mut cut));
        let _ = (claude.kill(), other.kill(), claude.wait(), other.wait());
        let kind = |seen: &Seen| match seen {
            Seen::Other => "other",
            Seen::Unreadable => "unreadable",
            Seen::Block(_) => "block",
        };
        let Seen::Block(found) = a else { panic!("a deleted Claude Code is seen by its arguments: {}", kind(&a)) };
        assert!(names_session(&found, session), "and it is a writer of the session it names");
        assert!(!names_session(&found, "another-session"));
        assert!(matches!(b, Seen::Other), "a deleted program that is not Claude Code is no writer and no look that cannot be made whole: {}", kind(&b));
    }

    // A busy machine runs hundreds of tool servers under `node`: one that is not Claude Code is told by its arguments and is none of the programs a look may read, or their
    // number alone would end every look and no ended session could be carried on.
    #[cfg(target_os = "macos")]
    #[test]
    fn a_runtime_that_runs_something_else_is_none_of_a_looks_reads() {
        use std::os::unix::fs::MetadataExt;
        let dir = crate::testing::TempDir::new("runtime");
        let person = std::fs::metadata(dir.path()).expect("a folder").uid();
        let node = dir.path().join("node");
        std::fs::copy(sleeper(dir.path()), &node).expect("a copy");
        let start = |arguments: &[&str]| std::process::Command::new(&node).args(arguments).stdin(std::process::Stdio::null()).spawn().expect("a process");
        let mut server = start(&["/x/mcp/server.js", "--resume", "a-session"]);
        let mut claude = start(&["/x/node_modules/@anthropic-ai/claude-code/cli.js", "--resume", "a-session"]);
        let mut block = Vec::new();
        let mut look = |child: &std::process::Child| super::mac::look(i32::try_from(child.id()).expect("a pid"), person, &mut block);
        let (other, own) = (look(&server), look(&claude));
        let _ = (server.kill(), claude.kill(), server.wait(), claude.wait());
        assert!(matches!(other, Seen::Other), "a tool server is no program that may write a session");
        assert!(matches!(own, Seen::Block(found) if names_session(&found, "a-session")), "Claude Code under the same runtime still is");
    }

    #[test]
    fn a_program_folder_is_the_same_whatever_form_a_variable_names_it_in() {
        let dir = crate::testing::TempDir::new("same");
        let real = std::fs::canonicalize(dir.path()).expect("a folder");
        let folder = real.join("cfg");
        std::fs::create_dir_all(&folder).expect("a folder");
        std::os::unix::fs::symlink(&folder, real.join("link")).expect("a link");
        std::fs::create_dir_all(real.join("up")).expect("a folder");
        let slashed = std::path::PathBuf::from(format!("{}/", folder.display()));
        assert!(
            super::same_folder(&slashed, &folder) && super::same_folder(&real.join("link"), &folder) && super::same_folder(&real.join("up/../cfg"), &folder)
        );
        assert!(!super::same_folder(&real, &folder));
    }

    #[test]
    fn the_memory_is_a_small_private_file_and_one_that_is_not_of_its_shape_is_empty() {
        let dir = crate::testing::TempDir::new("memory");
        let file = dir.path().join("program-folders.json");
        let entries = vec![Entry { path: "/a/b".into(), seen: 5, saved: 0 }, Entry { path: "/a/c".into(), seen: 9, saved: 0 }];
        assert!(save(&file, &entries));
        let loaded = load(&file);
        assert_eq!(loaded.iter().map(|each| (each.path.to_str().expect("utf8"), each.seen)).collect::<Vec<_>>(), [("/a/b", 5), ("/a/c", 9)]);
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(std::fs::metadata(&file).expect("a file").permissions().mode() & 0o777, 0o600);
        }
        for bad in ["not json", r#"{"v":2,"folders":[]}"#, r#"{"v":1}"#, r#"[]"#] {
            std::fs::write(&file, bad).expect("a file");
            assert!(load(&file).is_empty(), "{bad}");
        }
        std::fs::write(&file, format!(r#"{{"v":1,"folders":[],"pad":"{}"}}"#, "x".repeat(17 * 1024))).expect("a file");
        assert!(load(&file).is_empty());
        assert!(load(&dir.path().join("none.json")).is_empty());
    }

    #[test]
    fn a_folder_with_no_proof_of_a_program_in_it_is_not_admitted() {
        let dir = crate::testing::TempDir::new("admit");
        let home = std::path::PathBuf::from(dir.canonical());
        let files = Files::new(home.join(".claude"), std::fs::metadata(&home).ok().map(|metadata| std::os::unix::fs::MetadataExt::uid(&metadata)));
        let there = home.join(".cfg");
        std::fs::create_dir_all(there.join("sessions")).expect("a folder");
        // A place that passes, with nothing that a program wrote in it.
        assert_eq!(admit(&files, there.to_str().expect("utf8"), None), Some(there.clone()));
        assert_eq!(admit(&files, &format!("{}/", there.display()), None), Some(there.clone()));
        assert_eq!(admit(&files, there.to_str().expect("utf8"), Some(std::process::id())), None);
        assert_eq!(admit(&files, "relative/path", None), None);
        // A folder that is not hidden is one the host's own change ops could write in: not a place, with any proof.
        let visible = home.join("cfg");
        std::fs::create_dir_all(visible.join("sessions")).expect("a folder");
        let nested = home.join("proj/.cfg");
        std::fs::create_dir_all(nested.join("sessions")).expect("a folder");
        assert_eq!(admit(&files, visible.to_str().expect("utf8"), None), None);
        assert_eq!(admit(&files, nested.to_str().expect("utf8"), None), None);
    }

    // The code rig's host runs with a home of its own (`HOME` a folder under the real one). A program of the real person's, whose config folder is the real
    // home's `.claude`, is outside that home, so a sighting of it is never held: the rig never reads another person's sessions.
    #[test]
    fn a_program_of_the_real_home_is_not_admitted_by_a_host_whose_home_is_a_folder_in_it() {
        let dir = crate::testing::TempDir::new("rig-home");
        let real = std::path::PathBuf::from(dir.canonical());
        let rig = real.join("sylo-rig/user/home");
        std::fs::create_dir_all(rig.join(".cfg/sessions")).expect("a folder");
        std::fs::create_dir_all(real.join(".cfg/sessions")).expect("a folder");
        let files = Files::new(rig.join(".claude"), std::fs::metadata(&rig).ok().map(|metadata| std::os::unix::fs::MetadataExt::uid(&metadata)));
        assert_eq!(admit(&files, rig.join(".cfg").to_str().expect("utf8"), None), Some(rig.join(".cfg")), "a program's folder in the rig's home is a place");
        assert_eq!(admit(&files, real.join(".cfg").to_str().expect("utf8"), None), None, "the same in the real home is not");
    }

    #[test]
    fn a_live_program_that_runs_a_session_is_found_by_its_arguments_and_a_copy_or_another_program_is_not() {
        let id = "46d1ad93-c3e5-4c0f-bdc7-11e85d76e669";
        let named = |arguments: &[&str]| names_session(&block("/Users/x/.local/share/claude/versions/2.1.0", arguments, &["CLAUDE_CONFIG_DIR=/x"]), id);
        assert!(named(&["claude", "-p", "--session-id", id]));
        assert!(named(&["claude", "--resume", id]));
        assert!(named(&["claude", "--resume=46d1ad93-c3e5-4c0f-bdc7-11e85d76e669"]));
        assert!(!named(&["claude", "--resume", id, "--fork-session"]), "a copy writes a session of its own");
        assert!(!named(&["claude", "-p", "--session-id", "00000000-0000-4000-8000-000000000001"]));
        // an environment value or another program's argument is no sign of it
        assert!(!names_session(&block("/bin/cat", &["cat", id], &[]), id));
        assert!(!names_session(&block("/Users/x/.local/share/claude/versions/2.1.0", &["claude"], &[id]), id));
    }

    const CLAUDE: &str = "/Users/x/.local/share/claude/versions/2.1.0";

    #[test]
    fn a_program_that_continues_the_latest_session_is_a_possible_writer_of_its_program_folder() {
        let plain = |arguments: &[&str]| continues(&block(CLAUDE, arguments, &[]));
        assert_eq!(plain(&["claude", "-c"]), Some(None));
        assert_eq!(plain(&["claude", "--continue"]), Some(None));
        assert_eq!(plain(&["claude", "-p", "-c", "more"]), Some(None));
        assert_eq!(plain(&["claude", "-pc", "more"]), Some(None), "c among short flags");
        // the folder it names as its own is the one it may write
        assert_eq!(
            continues(&block(CLAUDE, &["claude", "--continue"], &["CLAUDE_CONFIG_DIR=/Users/x/.cfg-held"])),
            Some(Some(String::from("/Users/x/.cfg-held")))
        );
        // a copy writes a session of its own; a plain program, a plain start and an argument of another program are none
        assert_eq!(plain(&["claude", "--continue", "--fork-session"]), None);
        assert_eq!(plain(&["claude", "-p", "hello"]), None);
        assert_eq!(plain(&["claude", "--model", "opus"]), None);
        assert_eq!(continues(&block("/bin/cat", &["cat", "-c"], &[])), None);
    }

    #[test]
    fn claude_codes_bundled_find_and_grep_are_not_a_writer() {
        use std::path::Path;
        let id = "46d1ad93-c3e5-4c0f-bdc7-11e85d76e669";
        let default = Path::new("/Users/x/.claude");
        let never = || false;
        let scan = |blocks: Vec<Vec<u8>>, config: &Path| {
            let mut blocks = blocks.into_iter();
            scan_writers(&[10, 11], 8, &never, move |_| blocks.next().map_or(Seen::Other, Seen::Block), id, config, default)
        };
        let find = block(CLAUDE, &["bfs", "-H", "/Users/x/p", "-exclude", "-name", "x"], &[]);
        let grep = block(CLAUDE, &["ugrep", "-rIn", "-exclude", "x"], &[]);
        assert_eq!(continues(&find), None);
        assert_eq!(continues(&grep), None);
        assert_eq!(scan(vec![find.clone(), grep], default), Some(false), "helpers beside no writer");
        // a real `claude -c` on the session's folder is still a writer, also beside a helper, and one started by its version path
        let real = block(CLAUDE, &["claude", "-c"], &[]);
        assert_eq!(scan(vec![find.clone(), real], default), Some(true));
        assert_eq!(scan(vec![block(CLAUDE, &[CLAUDE, "--continue"], &[])], default), Some(true));
        // a `claude -c` in another folder is not
        let other = block(CLAUDE, &["claude", "-c"], &["CLAUDE_CONFIG_DIR=/Users/x/.cfg-held"]);
        assert_eq!(scan(vec![find, other], default), Some(false));
    }

    #[test]
    fn a_look_that_cannot_be_made_whole_counts_as_a_writer() {
        use std::path::Path;
        let id = "46d1ad93-c3e5-4c0f-bdc7-11e85d76e669";
        let (held, default) = (Path::new("/Users/x/.cfg-held"), Path::new("/Users/x/.claude"));
        let never = || false;
        let reads = |blocks: Vec<Seen>| {
            let mut blocks = blocks.into_iter();
            move |_pid: i32| blocks.next().unwrap_or(Seen::Other)
        };
        let named = || Seen::Block(block(CLAUDE, &["claude", "--resume", id], &[]));
        let quiet = || Seen::Block(block(CLAUDE, &["claude", "-p", "hello"], &[]));
        // no program listed at all: the system gave nothing, which is no proof that none runs
        assert_eq!(scan_writers(&[], 8, &never, reads(vec![]), id, default, default), None);
        // a program of the person's that is alive and could not be read
        assert_eq!(scan_writers(&[10, 11], 8, &never, reads(vec![quiet(), Seen::Unreadable]), id, default, default), None);
        // more reads than allowed, and time up
        assert_eq!(scan_writers(&[10, 11, 12], 2, &never, reads(vec![quiet(), quiet(), quiet()]), id, default, default), None);
        assert_eq!(scan_writers(&[10], 8, &|| true, reads(vec![quiet()]), id, default, default), None);
        // whole looks: a program that names it, one that continues in its folder; and none
        assert_eq!(scan_writers(&[10, 11], 8, &never, reads(vec![quiet(), named()]), id, default, default), Some(true));
        let continuing = || Seen::Block(block(CLAUDE, &["claude", "-c"], &[]));
        assert_eq!(scan_writers(&[10], 8, &never, reads(vec![continuing()]), id, default, default), Some(true), "`claude -c` runs in the default folder");
        assert_eq!(scan_writers(&[10], 8, &never, reads(vec![continuing()]), id, held, default), Some(false), "but a session of another folder is not its");
        let continuing_held = || Seen::Block(block(CLAUDE, &["claude", "--continue"], &["CLAUDE_CONFIG_DIR=/Users/x/.cfg-held"]));
        assert_eq!(scan_writers(&[10], 8, &never, reads(vec![continuing_held()]), id, held, default), Some(true));
        assert_eq!(scan_writers(&[10], 8, &never, reads(vec![continuing_held()]), id, default, default), Some(false));
        assert_eq!(scan_writers(&[10, 11], 8, &never, reads(vec![quiet(), Seen::Other]), id, default, default), Some(false));
    }

    #[test]
    fn a_look_that_fell_short_is_made_again_before_it_counts_as_a_writer() {
        let mut answers = vec![None, None, Some(false)].into_iter();
        assert_eq!(whole_look(4, || answers.next().flatten()), Some(false), "a busy machine's first looks ran out of time; the third was whole");
        let mut answers = vec![None, Some(true)].into_iter();
        assert_eq!(whole_look(4, || answers.next().flatten()), Some(true), "a writer found is a writer");
        let mut tried = 0;
        assert_eq!(
            whole_look(4, || {
                tried += 1;
                None
            }),
            None,
            "looks that never come whole stay a writer"
        );
        assert_eq!(tried, 4);
    }
}
