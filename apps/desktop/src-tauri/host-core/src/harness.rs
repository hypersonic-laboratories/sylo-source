//! Coding runs (rules 42 to 47 of the device-host spec): the person's own, unmodified `claude`, run headless in a folder they chose, under a
//! supervisor that keeps each run's output in a spool on disk. Pure Rust over the system's `ps` and `kill`, no unsafe code, and tested on
//! unix with scripts standing in for `claude`.
//!
//! What this module holds to:
//!
//! - **No credential is read or made.** It never reads the Keychain, `~/.claude` or a token, and sets none of its own. The child gets an
//!   environment built here from a short list of names (`child_env`) with the person's own session laid over it, all of it but what is Sylo's own
//!   (`person_env`, `claude_env`), so it runs as it does when the person runs it in their terminal. Whether it can run
//!   here is `claude auth status`, the program's own answer given that same environment, read as a yes or no; it is advice and gates nothing.
//! - **No flag that skips the agent's own permissions unless the person named the mode, and none of the folder's own settings.** The arguments
//!   are built from a closed list (`arguments`); the permission mode is always passed, one of the three the spec names (rule 43), so a mode
//!   from the person's or the folder's settings cannot stand in for it, and only the person's own settings are read (not the folder's, which
//!   hold hooks, an environment and MCP servers that a cloned repository could carry). `bypassPermissions`, the program's own word for "ask
//!   nothing", is passed only when the person chose "Don't ask" for that run on their own device (`code_run` from a full device, for Claude
//!   Code, on this computer, in a folder they chose with Coding sessions on); no command, no model and no limited work names it, and the host
//!   still holds the folder's settings, the floors, the Ask and Pause around it. Otherwise the program's prompts, answered as it would in any
//!   run with no one to ask, stay in force.
//! - **A run outlives the window and the app.** Each run is a process group of its own, whose output goes straight into its spool
//!   (`events.ndjson`) and whose exit is written to a file by a fixed wrapper, so a restarted app finds the run again from the spool alone.
//! - **Only a process this host started is ever signalled**, found again by the pid and start time it recorded: a pid that was reused is
//!   not the run, and nothing is sent to it.

use std::collections::HashMap;
use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc;
use std::sync::{Condvar, Mutex, PoisonError};
use std::thread;
use std::time::{Duration, Instant, UNIX_EPOCH};

use serde_json::json;
use serde_json::{Map, Value};

/// Finished runs kept on disk, newest first, and for how long since they last wrote.
const KEPT: usize = 100;
const KEPT_MS: u64 = 7 * 24 * 60 * 60 * 1000;
/// The most of one spooled line a reader is given.
const MAX_LINE: usize = 64 * 1024;
/// The most of the spool one read goes through.
const READ_CHUNK: usize = 512 * 1024;
#[cfg(any(test, not(target_os = "macos")))]
const PS: &str = "/bin/ps";
/// Where the person's own `claude` may be, in order: the places its installers put it. The search never reads a `PATH`.
pub const WHERE_CLAUDE: [&str; 2] = [".local/bin/claude", ".claude/local/claude"];
pub const SYSTEM_CLAUDE: [&str; 2] = ["/opt/homebrew/bin/claude", "/usr/local/bin/claude"];
/// What a child runs: the program's last argument is the prompt's file, its first the file the exit is written to.
const WRAPPER: &str = "exit_file=$1; shift; \"$@\"; code=$?; (umask 077; printf '%s\\n' \"$code\" > \"$exit_file.tmp\") && /bin/mv \"$exit_file.tmp\" \"$exit_file\"; kill -KILL 0";

/// The permission mode a run starts in (rule 43): the program's default, which asks, the one that lets it edit files in the folder, or the
/// one the person chose so that it asks nothing (`bypassPermissions`, Claude Code's own word; rule 43 gives the reasons and the limits). No
/// mode hands permissions to a classifier (`dontAsk`, `auto` and `plan` are not modes), and no setting names one.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Mode {
    Default,
    AcceptEdits,
    /// The program asks nothing. For `code_run` of Claude Code alone, never for `code_start`, Codex or the box (rule 43).
    Bypass,
}

impl Mode {
    pub fn of(name: &str) -> Option<Self> {
        match name {
            "default" => Some(Self::Default),
            "acceptEdits" => Some(Self::AcceptEdits),
            "bypassPermissions" => Some(Self::Bypass),
            _ => None,
        }
    }

    /// Whether a call that names `program` may name this mode (rule 43): the mode that asks nothing is Claude Code's alone.
    pub fn fits(self, program: &str) -> bool {
        self != Self::Bypass || program == "claude"
    }

    pub(super) const fn name(self) -> &'static str {
        match self {
            Self::Default => "default",
            Self::AcceptEdits => "acceptEdits",
            Self::Bypass => "bypassPermissions",
        }
    }
}

/// Whether the program can run here, as it says itself: its own `claude auth status` (an account, an API key, a token, a gateway, a cloud
/// provider or a key helper all count), read as a yes or no and the kind. `SignedOut` is the program's "no", whatever the way in it wanted.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Login {
    SignedIn(String),
    SignedOut,
    Unknown,
}

/// The person's `claude`, found in one of the places its installers put it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Found {
    pub path: PathBuf,
    pub version: String,
    // What the file was when it was checked (device, inode, modified time, size): a run starts only if it still is.
    pub(super) fingerprint: (u64, u64, i64, u64),
}

/// Where a run is.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum State {
    Running,
    /// The program ended by itself, with this exit code.
    Finished(i32),
    /// The person's Pause, a Stop, or a limit ended it.
    Stopped,
    /// It ended without leaving an exit: killed from outside, or the Mac restarted.
    Lost,
}

impl State {
    pub const fn running(self) -> bool {
        matches!(self, Self::Running)
    }
}

#[derive(Clone, Debug)]
pub struct RunView {
    pub id: String,
    pub folder: String,
    pub state: State,
    pub started_ms: u64,
}

/// What a run is started with. The folder is canonical and chosen by the person; the text is the prompt.
#[derive(Clone, Copy, Debug)]
pub struct Start<'a> {
    pub folder: &'a str,
    pub text: &'a str,
    pub mode: Mode,
    pub resume: Option<&'a str>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum StartError {
    /// The folder isn't one, or the spool couldn't be made.
    NotFound,
    /// The person's Pause (or a stop) came before the program was started.
    Stopped,
    /// Another program holds the session's writer lease (rule 124): it writes the session now, and this start never makes a second writer.
    Elsewhere,
    /// The session id a start was given is not a new one: it is no lowercase UUID, or a transcript or a lease for it exists already.
    Known,
    Failed,
}

/// A run id that names no run here.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Missing;

/// A run of this host and the session it writes.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RunSession {
    pub id: String,
    pub folder: String,
    /// The program's folder the session lives in, when it is not the default.
    pub config: Option<String>,
    pub running: bool,
}

/// Lines of a run's output after a cursor.
#[derive(Debug)]
pub struct Events {
    /// Each line with its number, counting from 1.
    pub lines: Vec<(u64, String)>,
    /// Whether the spool holds more after these, written already.
    pub more: bool,
    pub state: State,
}

/// The coding runs of one host, kept in `dir`: a folder for each run, named by its id.
pub struct Harness {
    dir: PathBuf,
    // Where the last read of each run stopped: its line count and byte offset, so a reader going on doesn't read the spool again.
    cursors: Mutex<HashMap<String, (u64, u64)>>,
    // The sessions the head of a spool names, for a run that is not running: what it printed first never changes once it has ended.
    session_ids: Mutex<HashMap<String, Vec<String>>>,
    // Serialises starts, so the limit can't be passed by two at once.
    starting: Mutex<()>,
    // Set when the host is unlinked, under `starting`: a start that comes after is refused, so none outlives the link that asked for it.
    closed: AtomicBool,
    // How many sets of this host's own runs (`Exclude`) were built: what a test counts to hold a call to one.
    excludes: std::sync::atomic::AtomicU64,
    // Serialises the reading and writing of the keys file.
    keys: Mutex<()>,
    // The keys whose start is going on (`enter_key`): a second call with one waits for the first rather than starting a second run beside it.
    in_flight: Mutex<std::collections::HashSet<String>>,
    in_flight_ended: Condvar,
    // The keys of the words given to sessions and runs (`code::said_keys`): the one record that decides words are written once.
    said: super::code::said_keys::SaidKeys,
    // How long a message waits for a program that was just started to take words (its helper has not said it is up), in milliseconds.
    pub(crate) prompt_wait_ms: std::sync::atomic::AtomicU64,
    // How long a call waits for a run's mode lock (`steer::hold_mode`), in milliseconds.
    pub(crate) mode_wait_ms: std::sync::atomic::AtomicU64,
    // What the runs' spools feed the readiness word with (`code::readiness`); set once, and none until then.
    readiness: std::sync::OnceLock<std::sync::Arc<super::code::readiness::Feeds>>,
}

/// How long words to a program that was just started wait for it to take them, in all: under the 15 seconds a `code_send` is given (rule 36).
const PROMPT_WAIT_MS: u64 = 8_000;

/// The most a call waits for another with its key that is starting a run, and how often it looks at whether its own call should stop.
const KEY_WAIT: Duration = Duration::from_secs(60);
const KEY_LOOK: Duration = Duration::from_millis(100);

/// A key whose start is going on, let go when this is dropped (after the run is on the key, or the start failed).
pub struct KeyFlight<'a> {
    harness: &'a Harness,
    key: String,
}

impl Drop for KeyFlight<'_> {
    fn drop(&mut self) {
        self.harness.in_flight.lock().unwrap_or_else(PoisonError::into_inner).remove(&self.key);
        self.harness.in_flight_ended.notify_all();
    }
}

/// What a key that the host holds stands for (spec 1.4, rule 73).
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Keyed {
    /// The run the key started, with the same arguments.
    Run(String),
    /// The key started a run with other arguments.
    Other,
}

/// How long a key is held, and how many.
const KEY_MS: u64 = 24 * 60 * 60 * 1000;
const KEYS_MAX: usize = 200;
const KEYS_FILE: &str = "keys.json";

impl Harness {
    pub fn open(dir: PathBuf) -> Self {
        Self {
            said: super::code::said_keys::SaidKeys::open(&dir),
            dir,
            cursors: Mutex::default(),
            session_ids: Mutex::default(),
            starting: Mutex::default(),
            closed: AtomicBool::new(false),
            excludes: std::sync::atomic::AtomicU64::new(0),
            keys: Mutex::default(),
            in_flight: Mutex::default(),
            in_flight_ended: Condvar::new(),
            prompt_wait_ms: std::sync::atomic::AtomicU64::new(PROMPT_WAIT_MS),
            mode_wait_ms: std::sync::atomic::AtomicU64::new(super::code::steer::MODE_WAIT_MS),
            readiness: std::sync::OnceLock::new(),
        }
    }

    // The keys held and not past their day, newest first.
    fn held_keys(&self, now_ms: u64) -> Vec<(String, String, String, u64)> {
        let mut text = String::new();
        let read = fs::File::open(self.dir.join(KEYS_FILE)).and_then(|file| file.take(256 * 1024).read_to_string(&mut text));
        if read.is_err() {
            return Vec::new();
        }
        let Ok(Value::Array(entries)) = serde_json::from_str::<Value>(&text) else { return Vec::new() };
        let mut kept: Vec<(String, String, String, u64)> = entries
            .iter()
            .filter_map(|entry| {
                let word = |name: &str| entry.get(name).and_then(Value::as_str).map(str::to_owned);
                Some((word("key")?, word("digest")?, word("run")?, entry.get("ms")?.as_u64()?))
            })
            .filter(|(key, _, run, ms)| super::ops::is_key(key) && super::ops::is_run(run) && now_ms.saturating_sub(*ms) <= KEY_MS)
            .collect();
        kept.sort_by_key(|a| std::cmp::Reverse(a.3));
        kept.truncate(KEYS_MAX);
        kept
    }

    /// What `key` stands for, if the host holds it (rule 73): the run it started with the arguments of `digest`, or that it started one with
    /// other arguments.
    pub fn keyed(&self, key: &str, digest: &str, now_ms: u64) -> Option<Keyed> {
        let _held = self.keys.lock().unwrap_or_else(PoisonError::into_inner);
        let (_, held, run, _) = self.held_keys(now_ms).into_iter().find(|(held, ..)| held == key)?;
        Some(if held == digest { Keyed::Run(run) } else { Keyed::Other })
    }

    /// Takes `key` for a start that is about to go on: a call with the same key that comes while it does waits, up to `KEY_WAIT`, and then answers from what the first
    /// did (`Err` with what the key stands for), so a retry or a reconnect of one request never makes two runs. A start whose key is held already answers from it at once.
    /// `None` when the first start is still going after the wait, or when `stop` says the caller's own call must end (its deadline, its cancel, a Pause): nothing is
    /// started on its account, and a waiter never holds the line past either.
    pub fn enter_key(&self, key: &str, digest: &str, now_ms: u64, stop: &dyn Fn() -> bool) -> Option<Result<KeyFlight<'_>, Keyed>> {
        let mut flying = self.in_flight.lock().unwrap_or_else(PoisonError::into_inner);
        let until = Instant::now() + KEY_WAIT;
        while flying.contains(key) {
            if stop() {
                return None;
            }
            let left = until.checked_duration_since(Instant::now())?;
            flying = self.in_flight_ended.wait_timeout(flying, left.min(KEY_LOOK)).unwrap_or_else(PoisonError::into_inner).0;
        }
        if let Some(held) = self.keyed(key, digest, now_ms) {
            return Some(Err(held));
        }
        flying.insert(key.to_owned());
        Some(Ok(KeyFlight { harness: self, key: key.to_owned() }))
    }

    /// Holds `key` for the run it started, with the digest of the arguments it started with.
    pub fn remember_key(&self, key: &str, digest: &str, run: &str, now_ms: u64) -> io::Result<()> {
        let _held = self.keys.lock().unwrap_or_else(PoisonError::into_inner);
        let mut keys = self.held_keys(now_ms);
        keys.retain(|(held, ..)| held != key);
        keys.insert(0, (key.to_owned(), digest.to_owned(), run.to_owned(), now_ms));
        keys.truncate(KEYS_MAX);
        let entries: Vec<Value> = keys.iter().map(|(key, digest, run, ms)| json!({"key": key, "digest": digest, "run": run, "ms": ms})).collect();
        write_atomic(&self.dir.join(KEYS_FILE), Value::Array(entries).to_string().as_bytes())
    }

    /// The keys of the words this host gave, which words are written once by.
    pub fn said(&self) -> &super::code::said_keys::SaidKeys {
        &self.said
    }

    /// The folder the host keeps its runs in: what the pictures and files held for a run are kept apart by.
    pub(crate) fn runs_dir(&self) -> &Path {
        &self.dir
    }

    pub fn run_dir(&self, id: &str) -> Option<PathBuf> {
        super::ops::is_run(id).then(|| self.dir.join(id))
    }

    /// The process id of a run's wrapper, which leads the run's group, while the run goes and is the one this host started.
    pub(super) fn live_pid(&self, id: &str) -> Option<u32> {
        self.meta(id).filter(alive).map(|meta| meta.pid)
    }

    /// How many sets of this host's runs have been built (`Exclude`), since it opened.
    pub fn excludes_built(&self) -> u64 {
        self.excludes.load(std::sync::atomic::Ordering::Relaxed)
    }

    pub(super) fn exclude_built(&self) {
        self.excludes.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    }

    /// As [`Self::live_pid`], answered from one reading of the process table (`ProcessTable`) instead of a `ps` of its own: for a check that asks about many runs.
    pub(super) fn live_pid_in(&self, id: &str, table: &ProcessTable) -> Option<u32> {
        self.meta(id).filter(|meta| table.holds(meta)).map(|meta| meta.pid)
    }

    /// Starts `claude` on `start` and gives the run's id. The program is the one `found` names; `home` is the person's home folder.
    /// `permitted` is asked again once nothing else can start, so a Pause that came meanwhile is not passed.
    #[cfg(unix)]
    pub fn start(&self, found: &Found, home: &Path, start: &Start<'_>, now_ms: u64, permitted: &dyn Fn() -> bool) -> Result<String, StartError> {
        self.begin(found, home, start, None, None, false, None, now_ms, permitted)
    }

    /// Starts a run that can be steered (`code_run`): its prompt is the first message on an input the host keeps open, so `code_send` can say
    /// more and `code_interrupt` can end a turn, and, when `steer` carries the permission gate, a tool the mode doesn't allow is asked about on
    /// the person's device rather than denied. The run still goes on when the app quits, and the input with it.
    #[cfg(unix)]
    pub fn start_steerable(
        &self,
        found: &Found,
        home: &Path,
        start: &Start<'_>,
        steer: &super::code::Steerable<'_>,
        now_ms: u64,
        permitted: &dyn Fn() -> bool,
    ) -> Result<String, StartError> {
        self.start_steerable_as(found, home, start, steer, None, now_ms, permitted)
    }

    /// As [`Self::start_steerable`], for a new session under the id the person's device made (`chosen`): the program is given it as `--session-id`, so the device
    /// knows the session before the program has written a line. An id that is no lowercase UUID, or one that has a transcript or a lease already, is `Known`
    /// and nothing is started.
    #[cfg(unix)]
    #[allow(clippy::too_many_arguments)]
    pub fn start_steerable_as(
        &self,
        found: &Found,
        home: &Path,
        start: &Start<'_>,
        steer: &super::code::Steerable<'_>,
        chosen: Option<&str>,
        now_ms: u64,
        permitted: &dyn Fn() -> bool,
    ) -> Result<String, StartError> {
        if let Some(session) = chosen
            && (start.resume.is_some() || steer.codex.is_some() || !super::ops::is_session(session) || self.session_exists(home, session))
        {
            return Err(StartError::Known);
        }
        self.begin(found, home, start, Some(steer), None, false, chosen, now_ms, permitted)
    }

    /// Whether a transcript for `session` exists under any project folder of the program's default folder or of one a run of this host was given, or a run of
    /// this host writes it.
    fn session_exists(&self, home: &Path, session: &str) -> bool {
        let named = format!("{session}.jsonl");
        let mut folders = vec![home.join(".claude").join("projects")];
        folders.extend(self.runs().iter().filter_map(|run| self.config_of(&run.id)).map(|config| PathBuf::from(config).join("projects")));
        let written = folders
            .iter()
            .any(|projects| fs::read_dir(projects).into_iter().flatten().filter_map(Result::ok).any(|project| project.path().join(&named).exists()));
        written || self.run_of_session(session).is_some()
    }

    /// The run of this host that writes `session`, going or not, by the session its record names.
    pub fn run_of_session(&self, session: &str) -> Option<RunSession> {
        let (id, meta) = self.newest_run_writing(session)?;
        let running = self.state(&id, &meta).running();
        Some(RunSession { id: id.clone(), folder: meta.folder, config: self.config_of(&id), running })
    }

    /// The id of the run that [`Self::run_of_session`] finds, with no look at whether it goes: no process is asked about.
    pub fn run_id_of_session(&self, session: &str) -> Option<String> {
        self.newest_run_writing(session).map(|(id, _)| id)
    }

    // The newest run whose record names `session`. The records are read first and only the matching runs are asked whether they live: a listing asks this of every row.
    fn newest_run_writing(&self, session: &str) -> Option<(String, Meta)> {
        let mut found: Vec<(u64, String, Meta)> = fs::read_dir(&self.dir)
            .ok()?
            .filter_map(Result::ok)
            .filter_map(|entry| entry.file_name().to_str().map(String::from))
            .filter_map(|id| self.meta(&id).filter(|meta| meta.session.as_deref() == Some(session)).map(|meta| (meta.started_ms, id, meta)))
            .collect();
        found.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| b.1.cmp(&a.1)));
        found.into_iter().next().map(|(_, id, meta)| (id, meta))
    }

    /// The run of this host that writes `session`: the one whose record names it, else (a run started before records named a session) the newest whose spool printed it.
    /// Reads spools, so it is for a call that names one session and never for a listing's rows.
    pub fn own_run_of(&self, session: &str) -> Option<RunSession> {
        if let Some(found) = self.run_of_session(session) {
            return Some(found);
        }
        // Legacy records have no session id. Do not launch one process probe per unclosed run before finding the spool.
        // Keep this snapshot local to this lookup; the send still checks the selected route at its write boundary.
        let table = std::cell::OnceCell::new();
        let printed = self
            .runs_by(|meta| {
                let table = table.get_or_init(ProcessTable::read);
                if table.rows.is_empty() { alive_kept(meta) } else { table.holds(meta) }
            })
            .into_iter()
            .find(|run| self.run_sessions(&run.id, run.state.running()).iter().any(|seen| seen == session))?;
        Some(RunSession { config: self.config_of(&printed.id), running: printed.state.running(), id: printed.id, folder: printed.folder })
    }

    /// As [`Self::start_steerable`], carrying on a session of the person's own as a fork (rule 109): `start.resume` names `forked.session` and `start.folder`
    /// is `forked.folder`, which the caller got from `Sessions::resumable_in` (the session is in a folder the person chose, its transcript is there, and a
    /// running one passed the rule a send needs). Anything else is `NotFound`: a session id the model names is none of ours. The copy is a run of its own with
    /// `--fork-session`, so the session and its transcript are never written, and it is never a run of Codex.
    #[cfg(unix)]
    #[allow(clippy::too_many_arguments)]
    pub fn start_forked(
        &self,
        found: &Found,
        home: &Path,
        start: &Start<'_>,
        steer: &super::code::Steerable<'_>,
        forked: &super::code::sessions::Resumable,
        now_ms: u64,
        permitted: &dyn Fn() -> bool,
    ) -> Result<String, StartError> {
        if steer.codex.is_some() || start.resume != Some(forked.session.as_str()) || start.folder != forked.folder {
            return Err(StartError::NotFound);
        }
        self.begin(found, home, start, Some(steer), Some(forked), false, None, now_ms, permitted)
    }

    /// As [`Self::start_forked`], for a session of the person's own whose program has ended, carried on as itself: `--resume` alone, no `--fork-session`, so the
    /// session keeps its id and its transcript and the run writes it from here on (rule 109, `code_session_resume`). The caller got `resumed` from `Sessions::resumable_in` and
    /// `permitted` includes its look again at whether any other program holds the session, which is asked just before the program starts. A session that runs, or one that
    /// is not the caller's checked one, is `NotFound`: nothing here ever writes the transcript of a program that is running.
    #[cfg(unix)]
    #[allow(clippy::too_many_arguments)]
    pub fn start_resumed(
        &self,
        found: &Found,
        home: &Path,
        start: &Start<'_>,
        steer: &super::code::Steerable<'_>,
        resumed: &super::code::sessions::Resumable,
        now_ms: u64,
        permitted: &dyn Fn() -> bool,
    ) -> Result<String, StartError> {
        if steer.codex.is_some() || resumed.live || start.resume != Some(resumed.session.as_str()) || start.folder != resumed.folder {
            return Err(StartError::NotFound);
        }
        self.begin(found, home, start, Some(steer), Some(resumed), true, None, now_ms, permitted)
    }

    #[cfg(unix)]
    #[allow(clippy::too_many_arguments)]
    fn begin(
        &self,
        found: &Found,
        home: &Path,
        start: &Start<'_>,
        steer: Option<&super::code::Steerable<'_>>,
        forked: Option<&super::code::sessions::Resumable>,
        in_place: bool,
        chosen: Option<&str>,
        now_ms: u64,
        permitted: &dyn Fn() -> bool,
    ) -> Result<String, StartError> {
        use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt, PermissionsExt};
        use std::os::unix::process::CommandExt;

        // The person's Codex takes no picture or file: a start that carries one fails rather than drop it.
        if steer.is_some_and(|steer| steer.codex.is_some() && !steer.attached.is_empty()) {
            return Err(StartError::Failed);
        }
        // A plain `code_start` run is the main loop's own coding tool, with its own Ask: it never runs in the mode that asks nothing. A steered run of either
        // program (`code_run`) is the person's own and always does (rule 43).
        if start.mode == Mode::Bypass && steer.is_none() {
            return Err(StartError::Failed);
        }
        let _starting = self.starting.lock().unwrap_or_else(PoisonError::into_inner);
        if self.closed.load(Ordering::SeqCst) || !permitted() {
            return Err(StartError::Stopped);
        }
        if !Path::new(start.folder).is_dir() || !super::paths::is_canonical(start.folder) {
            return Err(StartError::NotFound);
        }
        // The folder is the one that was checked: a part of its path turned into a link to somewhere else while the Ask stood open is
        // not followed, and a folder that is broad is none a program starts in.
        if fs::canonicalize(start.folder).ok().and_then(|real| real.to_str().map(str::to_owned)).as_deref() != Some(start.folder)
            || super::paths::broad(start.folder, &home.to_string_lossy()).is_some()
        {
            return Err(StartError::NotFound);
        }
        // The file is the one that was checked, and it is checked again now: the Ask may have been open a while.
        if fingerprint_of(&found.path) != Some(found.fingerprint) || owner_of(home).is_none_or(|person| !trusted(&found.path, person)) {
            return Err(StartError::Failed);
        }
        // Only a session this host ran in this folder, which has ended, can be carried on: a session id the model names may be one of the
        // person's own, running now or in another folder.
        let codex = steer.is_some_and(|steer| steer.codex.is_some());
        // A copy of a session of the person's own, whose checks the caller made (`start_forked`), is no run of ours and takes none of the rules below for one.
        let own = match start.resume {
            // A session carried on in place that an ended run of this host records goes on in that run: a second run recording it would split its spool and leave
            // `run_of_session` to pick the newest. A session this host never ran (the person's own, from a terminal) is a run of its own.
            Some(session)
                if in_place && steer.is_some() && !codex && forked.is_some_and(|forked| forked.session == session && forked.folder == start.folder) =>
            {
                self.own_run_of(session).filter(|run| !run.running && !self.is_codex_run(&run.id)).map(|run| run.id)
            }
            Some(session) if forked.is_some_and(|forked| forked.session == session && forked.folder == start.folder) => None,
            Some(session) => Some(self.own_run(start.folder, session, codex).ok_or(StartError::NotFound)?),
            None => None,
        };
        // The program's folder a session lives in, when it is not the default (rule 62): for a copy, the host's own record of it; for a run this host made as a copy, the
        // one kept with that run (`config` of its record), so more words to it after its program ends find the session again. It must still be a real path of the
        // person's own, absolute and canonical, in a hidden folder of the home folder, where no write of the host's own goes. Anything else is no session of ours.
        let program_folder: Option<String> = forked.and_then(|forked| forked.config.clone()).or_else(|| own.as_deref().and_then(|run| self.config_of(run)));
        if let Some(folder) = program_folder.as_deref()
            && !config_ok(home, folder)
        {
            return Err(StartError::NotFound);
        }
        // A session of this host's that takes words goes on in the run it has always been, as the same session (`--resume` alone, never a fork):
        // one spool, one id, one thread, whatever ended the program before. A run that no one steers, and the person's Codex, keep a fork's own run.
        let reuse = own.filter(|_| steer.is_some_and(|steer| steer.codex.is_none()));
        // The run's mode lock (`steer::hold_mode`), taken before the checks below and kept until the new program's pid is on the run's record (the end of this
        // function): an `ask` that comes in between waits for it, so it sees the program that was started, and a carry-on that read its mode before an `ask`
        // marked the run is refused below. Lock order is `starting`, then the mode lock; `ask` and a send never take `starting`.
        let mut _mode_held = None;
        if let Some(earlier) = reuse.as_deref() {
            let dir = self.run_dir(earlier).ok_or(StartError::Failed)?;
            _mode_held = Some(super::code::steer::hold_mode(&dir, self.mode_wait()).ok_or(StartError::Failed)?);
            super::code::steer::pause_after_reuse_check(&dir);
        }
        let id = match &reuse {
            Some(earlier) => earlier.clone(),
            None => new_id().ok_or(StartError::Failed)?,
        };
        let run_dir = self.run_dir(&id).ok_or(StartError::Failed)?;
        // Every program that writes a session of the person's in place is given the session's writer lease first (rule 124), and a program that makes a new session
        // is given one under an id this host chose, so its first turn is covered too. A refused lease is the end of the start: nothing below has been made yet.
        let (cover, new_session) = {
            use super::code::shared::lease::{Cover, Exempt, LeaseError};
            let config = program_folder.as_deref().map_or_else(|| home.join(".claude"), PathBuf::from);
            let root = super::code::shared::root(home);
            let take = |session: &str, wait: Duration| {
                Cover::take(&root, &config, session, wait).map_err(|error| if error == LeaseError::Busy { StartError::Elsewhere } else { StartError::Failed })
            };
            match (steer, start.resume) {
                (None, _) => (Cover::Exempt(Exempt::Unsteered), None),
                (Some(steer), _) if steer.codex.is_some() => (Cover::Exempt(Exempt::Codex), None),
                // A run of this host's own that ended has a wrapper that may still be going out: it is given a moment to let the lease go.
                (Some(_), Some(session)) if reuse.is_some() => (take(session, Duration::from_millis(500))?, None),
                (Some(_), Some(session)) if in_place => (take(session, Duration::ZERO)?, None),
                (Some(_), Some(_)) => (Cover::Exempt(Exempt::Fork), None),
                (Some(_), None) => {
                    let session = match chosen {
                        Some(chosen) => chosen.to_owned(),
                        None => new_session_id().ok_or(StartError::Failed)?,
                    };
                    (take(&session, Duration::ZERO)?, Some(session))
                }
            }
        };
        // This program writes the session from here on: the record says so (an owner is written only while the lease is held), best effort, as a name is never worth a failed start.
        if let super::code::shared::lease::Cover::Leased(lease) = &cover {
            let _ = lease.set_owner(super::code::shared::host_word(), start.folder);
        }
        fs::DirBuilder::new().recursive(true).mode(0o700).create(&self.dir).map_err(|_| StartError::Failed)?;
        let _ = fs::set_permissions(&self.dir, fs::Permissions::from_mode(0o700));
        // What is left of the program that went (its exit, its pipe, its helper's record) is cleared; the spool stays and is written on.
        let base = if reuse.is_some() {
            if let Some(gate) = steer.and_then(|steer| steer.gate) {
                gate.forget(&id);
            }
            super::code::steer::rewind(&run_dir).map_err(|_| StartError::Failed)?
        } else {
            fs::DirBuilder::new().mode(0o700).create(&run_dir).map_err(|_| StartError::Failed)?;
            0
        };
        let spawned = (|| -> Result<u32, StartError> {
            let io = |_: io::Error| StartError::Failed;
            // A plain run is given its prompt as a file on standard input; a steerable one is given nothing there, as its wrapper holds the
            // input open and the prompt comes in on it as the first message.
            let (stdin, wrapper, tail, program, hold) = match steer {
                None => {
                    let mut prompt = OpenOptions::new().write(true).create_new(true).mode(0o600).open(run_dir.join("prompt.txt")).map_err(io)?;
                    prompt.write_all(start.text.as_bytes()).map_err(io)?;
                    drop(prompt);
                    (Stdio::from(File::open(run_dir.join("prompt.txt")).map_err(io)?), WRAPPER, Vec::new(), (found.path.clone(), arguments(start)), None)
                }
                Some(steer) => {
                    super::code::steer::make_input(&run_dir).map_err(io)?;
                    let hold = super::code::steer::hold_input(&run_dir).map_err(io)?;
                    let program = match (&steer.codex, steer.gate) {
                        // The person's Codex is run through this app as a bridge (spec 1.4, rule 68), which asks the gate as the helper does.
                        // Channel sessions have a sandbox of Claude Code's own and no other program's (`policy::channel_call` refuses the call; this is the start's own look).
                        (Some(_), _) if super::channel::under(&self.channel_dir(), start.folder) => return Err(StartError::Failed),
                        (Some(codex), Some(gate)) => {
                            let exe = gate.prepare_bridge(&run_dir, &id).map_err(io)?;
                            let settings = super::code::codex::Settings {
                                folder: start.folder.to_owned(),
                                model: codex.model.map(str::to_owned),
                                resume: start.resume.map(str::to_owned),
                                version: found.version.clone(),
                            };
                            super::code::codex::write_bridge(&run_dir, found, home, &settings).map_err(io)?;
                            (exe, vec![super::code::codex::FLAG.to_owned(), run_dir.to_string_lossy().into_owned()])
                        }
                        (Some(_), None) => return Err(StartError::Failed),
                        (None, _) => {
                            // Only a copy of a session this host does not hold is a fork; one it holds goes on as itself.
                            let fork = start.resume.is_some() && reuse.is_none() && !in_place;
                            let mut arguments = super::code::steer::arguments(start, steer, fork);
                            // A session in one of this host's channel copies (change `host-channel-origin`) is a channel session wherever the call came from: the
                            // place is the test, so a resume of it keeps the posture. The mode a person's run is given gives way to the channel's fixed one.
                            if !super::channel::apply_posture(&mut arguments, &self.channel_dir(), start.folder, &home.to_string_lossy()) {
                                return Err(StartError::Failed);
                            }
                            if let Some(session) = new_session.as_deref() {
                                arguments.extend(["--session-id".to_owned(), session.to_owned()]);
                            }
                            // A copy of a running session stops at its last finished reply, where the program is new enough to take the flag; one that is not is copied whole.
                            if fork && let Some(cut) = forked.and_then(|forked| forked.cut.as_deref()) {
                                super::code::steer::cut_at(&mut arguments, &found.version, cut);
                            }
                            // The person's own program, as they would run it: no sandbox of ours around it (rule 43).
                            (found.path.clone(), arguments)
                        }
                    };
                    // The lease goes to the wrapper as its standard input (the program's own is the pipe): the wrapper holds it for as long as the program lives.
                    let stdin = match cover {
                        super::code::shared::lease::Cover::Leased(lease) => lease.stdin().map_err(io)?,
                        super::code::shared::lease::Cover::Exempt(_) => Stdio::null(),
                    };
                    (stdin, super::code::steer::WRAPPER, vec![run_dir.join(super::code::steer::INPUT).into_os_string()], program, Some(hold))
                }
            };
            let append = |name: &str| OpenOptions::new().append(true).create(true).mode(0o600).open(run_dir.join(name));
            let stdout = append("events.ndjson").map_err(io)?;
            let stderr = append("stderr.log").map_err(io)?;
            let mut command = Command::new("/bin/sh");
            command
                .arg("-c")
                .arg(wrapper)
                .arg("sylo-code")
                .arg(run_dir.join("exit"))
                .args(&tail)
                .arg(&program.0)
                .args(&program.1)
                .current_dir(start.folder)
                .env_clear()
                // The person's own environment (rule 42). The bridge of a Codex run is this app, and hands what it is given on to the program.
                .envs({
                    let env = if codex { person_env(&home.to_string_lossy(), &found.path) } else { claude_env(&home.to_string_lossy(), &found.path) };
                    // A channel session (change `host-channel-origin`) is given the short environment: the person's keys and cloud credentials are not Slack's.
                    if super::channel::under(&self.channel_dir(), start.folder) { super::channel::minimal_env(env) } else { env }
                })
                .envs(program_folder.iter().map(|folder| ("CLAUDE_CONFIG_DIR", folder.as_str())))
                .stdin(stdin)
                .stdout(stdout)
                .stderr(stderr)
                // Its own process group, so a Stop or a Pause reaches the program and what it started and nothing else, and a hangup
                // from this app's terminal, if it had one, doesn't. It is this app's child on purpose: the system counts this app as
                // responsible for it, so it has the permissions the person gave this app (Full Disk Access above all) and no prompt for a
                // folder or an app ever reaches the person's screen because of a run.
                .process_group(0);
            // The last look before the program starts: a Pause or an unlink that came while the checks above ran is not passed.
            if !permitted() {
                return Err(StartError::Stopped);
            }
            let spawned_child = command.spawn();
            // This host's own copy of the lease is closed here: the program's wrapper holds it from now.
            drop(command);
            let mut child = spawned_child.map_err(io)?;
            let pid = child.id();
            // Past this point a failure ends the program again: nothing is left running that no record names.
            let recorded = (|| -> Option<()> {
                let token = start_token(pid).filter(|token| !token.is_empty())?;
                let first = super::redact::one_line(start.text.lines().map(str::trim).find(|line| !line.is_empty()).unwrap_or_default(), 80);
                // A session carried on keeps the first line it was started with, which the Ask of a send shows (rule 57).
                let first = reuse.as_ref().and_then(|_| self.first_line(&id)).unwrap_or(first);
                let mut meta =
                    json!({"id": id, "folder": start.folder, "startedMs": now_ms, "pid": pid, "token": token, "mode": start.mode.name(), "first": first});
                // The session this run writes, when it is known now: a new one under the id given to the program, or one carried on as itself.
                if let Some(session) = new_session.as_deref().or(start.resume.filter(|_| reuse.is_some() || in_place)) {
                    meta["session"] = json!(session);
                }
                if codex {
                    meta["program"] = json!("codex");
                }
                if base > 0 {
                    meta["base"] = json!(base);
                }
                if let Some(model) = steer.and_then(|steer| steer.model) {
                    meta["model"] = json!(model);
                }
                if let Some(folder) = program_folder.as_deref() {
                    meta["config"] = json!(folder);
                }
                write_atomic(&run_dir.join("meta.json"), meta.to_string().as_bytes()).ok()?;
                // The first message, once the run is on record: the input holds it until the program reads.
                // With a gate, the prompt waits for the helper to say it started (rule 56, item 4), so it is written by the run's own watcher.
                match (hold, steer.and_then(|steer| steer.gate)) {
                    (Some(hold), Some(gate)) => {
                        let sibling = Self::open(self.dir.clone());
                        super::code::steer::supervise(
                            sibling,
                            gate.clone(),
                            id.clone(),
                            run_dir.clone(),
                            start.text.to_owned(),
                            steer.map_or_else(Vec::new, |steer| steer.attached.to_vec()),
                            hold,
                            pid,
                        );
                        Some(())
                    }
                    (Some(hold), None) => super::code::steer::first_message(&run_dir, start.text, steer.map_or(&[], |steer| steer.attached), hold).ok(),
                    (None, _) => Some(()),
                }
            })();
            if recorded.is_none() {
                signal_group(pid, "KILL");
                let _ = child.wait();
                return Err(StartError::Failed);
            }
            // The program has its stdin open; the file isn't needed again, and the prompt isn't left on disk.
            let _ = fs::remove_file(run_dir.join("prompt.txt"));
            // Waited for, so a run that ends is not left a zombie that `ps` still lists.
            thread::spawn(move || {
                let _ = child.wait();
            });
            Ok(pid)
        })();
        match spawned {
            Ok(_) => {
                self.prune(now_ms);
                Ok(id)
            }
            Err(error) => {
                // A start that made a run of its own leaves nothing; one that carried a session on leaves the session's spool as it was.
                if reuse.is_none() {
                    let _ = fs::remove_dir_all(&run_dir);
                } else {
                    // The program that went left its exit, which was cleared for this one: the run reads as ended again, not as lost, and its next words
                    // try to carry the session on again.
                    let _ = fs::write(run_dir.join("exit"), "1\n");
                }
                Err(error)
            }
        }
    }

    #[cfg(not(unix))]
    #[allow(clippy::too_many_arguments)]
    pub fn start_resumed(
        &self,
        _: &Found,
        _: &Path,
        _: &Start<'_>,
        _: &super::code::Steerable<'_>,
        _: &super::code::sessions::Resumable,
        _: u64,
        _: &dyn Fn() -> bool,
    ) -> Result<String, StartError> {
        Err(StartError::Failed)
    }

    #[cfg(not(unix))]
    #[allow(clippy::too_many_arguments)]
    pub fn start_forked(
        &self,
        _: &Found,
        _: &Path,
        _: &Start<'_>,
        _: &super::code::Steerable<'_>,
        _: &super::code::sessions::Resumable,
        _: u64,
        _: &dyn Fn() -> bool,
    ) -> Result<String, StartError> {
        Err(StartError::Failed)
    }

    #[cfg(not(unix))]
    pub fn start(&self, _: &Found, _: &Path, _: &Start<'_>, _: u64, _: &dyn Fn() -> bool) -> Result<String, StartError> {
        Err(StartError::Failed)
    }

    #[cfg(not(unix))]
    pub fn start_steerable(
        &self,
        _: &Found,
        _: &Path,
        _: &Start<'_>,
        _: &super::code::Steerable<'_>,
        _: u64,
        _: &dyn Fn() -> bool,
    ) -> Result<String, StartError> {
        Err(StartError::Failed)
    }

    #[cfg(not(unix))]
    #[allow(clippy::too_many_arguments)]
    pub fn start_steerable_as(
        &self,
        _: &Found,
        _: &Path,
        _: &Start<'_>,
        _: &super::code::Steerable<'_>,
        _: Option<&str>,
        _: u64,
        _: &dyn Fn() -> bool,
    ) -> Result<String, StartError> {
        Err(StartError::Failed)
    }

    /// Every run on disk, newest first.
    pub fn runs(&self) -> Vec<RunView> {
        self.runs_by(alive_kept)
    }

    /// As [`Self::runs`], each run's state read from one reading of the process table instead of a `ps` of its own for each run that has not exited.
    pub fn runs_in(&self, table: &ProcessTable) -> Vec<RunView> {
        self.runs_by(|meta| table.holds(meta))
    }

    fn runs_by(&self, is_alive: impl Fn(&Meta) -> bool + Copy) -> Vec<RunView> {
        let Ok(entries) = fs::read_dir(&self.dir) else {
            return Vec::new();
        };
        let mut runs: Vec<RunView> = entries
            .filter_map(Result::ok)
            .filter_map(|entry| entry.file_name().to_str().map(String::from))
            .filter_map(|id| {
                let meta = self.meta(&id)?;
                Some(RunView { id: meta.id.clone(), folder: meta.folder.clone(), started_ms: meta.started_ms, state: self.state_by(&id, &meta, is_alive) })
            })
            .collect();
        runs.sort_by(|a, b| b.started_ms.cmp(&a.started_ms).then_with(|| b.id.cmp(&a.id)));
        runs
    }

    fn view(&self, id: &str) -> Option<RunView> {
        let meta = self.meta(id)?;
        Some(RunView { id: meta.id.clone(), folder: meta.folder.clone(), started_ms: meta.started_ms, state: self.state(id, &meta) })
    }

    /// Has the runs' spools feed the readiness word as they grow (`feed_readiness`). The first call counts.
    pub fn watch_readiness(&self, feeds: std::sync::Arc<super::code::readiness::Feeds>) {
        let _ = self.readiness.set(feeds);
    }

    /// Feeds what `runs` (as `runs()` listed them) wrote since the last look to the readiness word: each rejected rate limit, error kind and clean end.
    /// Opens a spool only when it grew.
    pub fn feed_readiness(&self, runs: &[RunView], now_ms: u64) {
        let Some(feeds) = self.readiness.get() else { return };
        for run in runs {
            let Some(dir) = self.run_dir(&run.id) else { continue };
            feeds.run(&run.id, &dir.join("events.ndjson"), run.started_ms, now_ms, run.state == State::Finished(0));
        }
        let ids: Vec<&str> = runs.iter().map(|run| run.id.as_str()).collect();
        feeds.keep(Some(&ids), None);
    }

    /// Whether a run goes now: the one run is looked at, not all of them.
    pub fn is_running(&self, id: &str) -> bool {
        self.view(id).is_some_and(|view| view.state.running())
    }

    /// Whether any process of a run's group goes still. A run reads Lost when its wrapper was killed and its program was not, so `is_running` alone
    /// does not say that nothing of it is left.
    pub(crate) fn group_lives(&self, id: &str) -> bool {
        self.meta(id).is_some_and(|meta| group_alive(meta.pid))
    }

    /// The sessions a run printed in the first 64 KiB of its spool. `running` says whether the run goes now: only a run that has ended is remembered
    /// (a program that goes may still print its session), so a look at every run reads the few that go and each finished one once.
    pub fn run_sessions(&self, id: &str, running: bool) -> Vec<String> {
        let mut cache = self.session_ids.lock().unwrap_or_else(PoisonError::into_inner);
        if running {
            cache.remove(id);
        } else if let Some(sessions) = cache.get(id) {
            return sessions.clone();
        }
        let Some(file) = self.run_dir(id).and_then(|dir| File::open(dir.join("events.ndjson")).ok()) else { return Vec::new() };
        let mut head = Vec::new();
        let _ = file.take(64 * 1024).read_to_end(&mut head);
        let mut sessions: Vec<String> = Vec::new();
        for event in String::from_utf8_lossy(&head).lines().filter_map(|line| serde_json::from_str::<Value>(line).ok()) {
            if let Some(session) = event.get("session_id").and_then(Value::as_str)
                && !sessions.iter().any(|seen| seen == session)
            {
                sessions.push(session.to_owned());
            }
        }
        // A run with no session yet is read again: its program may not have printed one.
        if !running && !sessions.is_empty() {
            cache.insert(id.to_owned(), sessions.clone());
        }
        sessions
    }

    /// The folder a run was started in, for the settings that still apply to what it printed.
    pub fn folder_of(&self, id: &str) -> Option<String> {
        self.meta(id).map(|meta| meta.folder)
    }

    /// The folder the person's settings apply to for a run: its own folder, or for a channel session (change `host-channel-origin`) the folder its working copy was
    /// made from. The copy is the host's own place and no folder the person chose, so the folder they allowed is the one every check reads.
    pub fn allowed_folder_of(&self, id: &str) -> Option<String> {
        let recorded = self.folder_of(id)?;
        Some(super::channel::origin_of_dir(&self.channel_dir(), &recorded).unwrap_or(recorded))
    }

    /// Whether `folder`, a folder the person allowed, is the run's folder: the one it was started in, or, for a channel session (change `host-channel-origin`),
    /// the folder its working copy was made from, which the host recorded. A run this host does not know is `missing`.
    pub fn is_folder_of<E>(&self, id: &str, folder: &str, missing: E) -> Result<bool, E> {
        let recorded = self.folder_of(id).ok_or(missing)?;
        Ok(recorded == folder || super::channel::origin_of_dir(&self.channel_dir(), &recorded).is_some_and(|origin| origin == folder))
    }

    /// Whether a run's spool of output (rule 116, item 1a) names `path` exactly, in its last `preview::NAMED_WINDOW` bytes. A run this host does not know
    /// names nothing.
    pub fn names_path(&self, id: &str, path: &str) -> bool {
        if self.meta(id).is_none() {
            return false;
        }
        let Some(mut file) = self.run_dir(id).and_then(|dir| File::open(dir.join("events.ndjson")).ok()) else { return false };
        crate::code::preview::named_in_file(&mut file, path)
    }

    /// The first line of the prompt a run was started with, cut at 80 code points, as the host recorded it (rule 57): for the Ask of a send.
    pub fn first_line(&self, id: &str) -> Option<String> {
        self.meta(id)?;
        let text = fs::read_to_string(self.run_dir(id)?.join("meta.json")).ok()?;
        serde_json::from_str::<Value>(&text).ok()?.get("first")?.as_str().map(|first| super::redact::one_line(first, 80))
    }

    // The session a run's program named when it started (its first `init`), and whether the program is Codex's: read from the head of the spool.
    pub(super) fn session_of(&self, dir: &Path) -> Option<(String, bool)> {
        let file = File::open(dir.join("events.ndjson")).ok()?;
        let mut head = Vec::new();
        let _ = file.take(64 * 1024).read_to_end(&mut head);
        String::from_utf8_lossy(&head).lines().filter_map(|line| serde_json::from_str::<Value>(line).ok()).find_map(|line| {
            (line.get("type").and_then(Value::as_str) == Some("system") && line.get("subtype").and_then(Value::as_str) == Some("init"))
                .then(|| Some((line.get("session_id").and_then(Value::as_str)?.to_owned(), line.get("program").and_then(Value::as_str) == Some("codex"))))
                .flatten()
        })
    }

    // The run of this host in `folder` that holds `session` and has ended, newest first: its id. A session is one run's spool for as long as
    // it lives, and a session whose program goes still is not carried on a second time.
    pub(super) fn own_run(&self, folder: &str, session: &str, codex: bool) -> Option<String> {
        let runs = self.runs();
        let holds = |run: &RunView| {
            // A thread of one program is not a session of the other.
            self.run_dir(&run.id).and_then(|dir| self.session_of(&dir)).is_some_and(|(held, is_codex)| held == session && is_codex == codex)
        };
        if runs.iter().any(|run| run.state.running() && holds(run)) {
            return None;
        }
        runs.iter().find(|run| run.folder == folder && !run.state.running() && holds(run)).map(|run| run.id.clone())
    }

    /// Whether the record of a run says it is Codex's.
    pub fn is_codex_run(&self, id: &str) -> bool {
        let text = self.run_dir(id).and_then(|dir| fs::read_to_string(dir.join("meta.json")).ok());
        text.and_then(|text| serde_json::from_str::<Value>(&text).ok()).is_some_and(|meta| meta.get("program").and_then(Value::as_str) == Some("codex"))
    }

    /// The program folder kept with the ended run of this host that holds `session` in `folder`, for a start that names the session (`Start::resume`): the
    /// caller checks it is still usable, as the folder `begin` would use for that start.
    pub fn resume_config(&self, folder: &str, session: &str, codex: bool) -> Option<String> {
        self.own_run(folder, session, codex).and_then(|run| self.config_of(&run))
    }

    /// The program folder a run was started in when it was not the default one (`config` of its record): read again and checked at every start that uses it.
    pub fn config_of(&self, id: &str) -> Option<String> {
        let text = fs::read_to_string(self.run_dir(id)?.join("meta.json")).ok()?;
        serde_json::from_str::<Value>(&text).ok()?.get("config")?.as_str().map(str::to_owned)
    }

    fn meta(&self, id: &str) -> Option<Meta> {
        let text = fs::read_to_string(self.run_dir(id)?.join("meta.json")).ok()?;
        let value: Value = serde_json::from_str(&text).ok()?;
        let members = value.as_object()?;
        let meta = Meta {
            id: members.get("id")?.as_str()?.to_owned(),
            session: members.get("session").and_then(Value::as_str).filter(|session| super::ops::is_session(session)).map(str::to_owned),
            folder: members.get("folder")?.as_str()?.to_owned(),
            started_ms: members.get("startedMs")?.as_u64()?,
            pid: u32::try_from(members.get("pid")?.as_u64()?).ok()?,
            token: members.get("token")?.as_str()?.to_owned(),
        };
        // A file that names another run than the folder it is in is none of ours.
        // And not the system's: a process id of 0 or 1 is no run's group, whatever a file says.
        // Any process of the person's can rewrite the file, so a folder that is no canonical path is none a run was started in.
        (meta.id == id && meta.pid > 1 && super::paths::is_canonical(&meta.folder)).then_some(meta)
    }

    fn state(&self, id: &str, meta: &Meta) -> State {
        self.state_by(id, meta, alive_kept)
    }

    // `is_alive` is a parameter so a test can end the program at the one moment this must tolerate.
    fn state_by(&self, id: &str, meta: &Meta, is_alive: impl Fn(&Meta) -> bool) -> State {
        let Some(dir) = self.run_dir(id) else { return State::Lost };
        let exited = || fs::read_to_string(dir.join("exit")).ok().and_then(|text| text.trim().parse::<i32>().ok());
        if let Some(code) = exited() {
            return State::Finished(code);
        }
        if is_alive(meta) {
            return State::Running;
        }
        // The wrapper writes `exit` and only then ends the group, so a program that ended between the two looks above can have written it
        // since: the file is read again now that nothing is running, and what is still missing is a run that left no result.
        if let Some(code) = exited() {
            return State::Finished(code);
        }
        if dir.join("stopped").exists() { State::Stopped } else { State::Lost }
    }

    /// Up to `max_lines` lines of a run's output after the first `after`. A line the program is still writing is not given.
    pub fn events(&self, id: &str, after: u64, max_lines: usize) -> Result<Events, Missing> {
        let dir = self.run_dir(id).ok_or(Missing)?;
        let meta = self.meta(id).ok_or(Missing)?;
        // The state first: a run that has ended by the time the spool is read has written all of it.
        let state = self.state(id, &meta);
        let mut file = File::open(dir.join("events.ndjson")).map_err(|_| Missing)?;
        let length = file.metadata().map_or(0, |metadata| metadata.len());
        let (mut number, offset) = match self.cursors.lock().unwrap_or_else(PoisonError::into_inner).get(id) {
            Some(&(number, offset)) if number <= after && offset <= length => (number, offset),
            _ => (0, 0),
        };
        file.seek(SeekFrom::Start(offset)).map_err(|_| Missing)?;
        let mut chunk = vec![0; READ_CHUNK];
        let mut filled = 0;
        while filled < chunk.len() {
            match file.read(&mut chunk[filled..]) {
                Ok(0) | Err(_) => break,
                Ok(read) => filled += read,
            }
        }
        let mut lines = Vec::new();
        let mut start = 0;
        for at in chunk[..filled].iter().enumerate().filter(|(_, byte)| **byte == b'\n').map(|(at, _)| at) {
            if lines.len() >= max_lines {
                break;
            }
            number += 1;
            if number > after {
                let text = String::from_utf8_lossy(&chunk[start..at]);
                lines.push((number, text.chars().take(MAX_LINE).collect::<String>()));
            }
            start = at + 1;
        }
        let mut next = offset + start as u64;
        // A line longer than a whole read has no end in this chunk: it is given as its first part, which is not JSON and says nothing, and
        // the reader moves on to the byte after its end, so one long line cannot hold back the lines behind it.
        if lines.is_empty() && start == 0 && filled == chunk.len() {
            let mut skipped = filled as u64;
            let mut rest = vec![0; READ_CHUNK];
            let mut found = None;
            while found.is_none() {
                let read = file.read(&mut rest).unwrap_or(0);
                if read == 0 {
                    break;
                }
                found = rest[..read].iter().position(|byte| *byte == b'\n').map(|at| skipped + at as u64 + 1);
                skipped += read as u64;
            }
            if let Some(end) = found {
                number += 1;
                if number > after {
                    lines.push((number, String::from_utf8_lossy(&chunk[..MAX_LINE.min(filled)]).into_owned()));
                }
                next = offset + end;
            }
        }
        self.cursors.lock().unwrap_or_else(PoisonError::into_inner).insert(id.to_owned(), (number, next));
        Ok(Events { lines, more: next < length, state })
    }

    /// Ends a run this host started, with the program asked first and then made to: false when it was not running.
    pub fn stop(&self, id: &str) -> Result<bool, Missing> {
        #[cfg_attr(not(unix), allow(unused_variables))]
        let dir = self.run_dir(id).ok_or(Missing)?;
        let meta = self.meta(id).ok_or(Missing)?;
        // A run an earlier host started has a configuration holding what the person's servers carry: it goes when the run ends.
        let config = dir.join(super::code::permission::MCP_FILE);
        forget_alive(&meta);
        if !alive(&meta) {
            let _ = fs::remove_file(&config);
            return Ok(false);
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            let _ = OpenOptions::new().write(true).create(true).truncate(true).mode(0o600).open(dir.join("stopped"));
        }
        end_group(&meta);
        forget_alive(&meta);
        let _ = fs::remove_file(&config);
        Ok(true)
    }

    /// Where the working copies of channel sessions are kept (`channel`): beside the runs, never inside them, which are pruned.
    pub fn channel_dir(&self) -> PathBuf {
        let root = super::channel::root_of(&self.dir);
        fs::canonicalize(&root).unwrap_or(root)
    }

    /// A new session id and a working copy of `folder` for it, for a coding session a message from Slack starts. The folder is the person's own and a git
    /// work tree; a program started in the copy has the channel's fixed posture (`start`).
    #[cfg(unix)]
    pub fn make_channel_copy(&self, folder: &Path) -> Option<(String, super::channel::Copy)> {
        let session = new_session_id()?;
        let now_ms = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |since| u64::try_from(since.as_millis()).unwrap_or(0));
        super::channel::prune(&self.channel_dir(), now_ms);
        if super::channel::count(&self.channel_dir()) >= super::channel::MAX_COPIES {
            return None;
        }
        let copy = super::channel::make(&self.channel_dir(), folder, &session).ok()?;
        Some((session, copy))
    }

    /// Removes a channel session's copy that no program was started in.
    pub fn remove_channel_copy(&self, session: &str) {
        super::channel::remove(&self.channel_dir(), session);
    }

    #[cfg(not(unix))]
    pub fn make_channel_copy(&self, _: &Path) -> Option<(String, super::channel::Copy)> {
        None
    }

    /// Where the manifests of moves are kept (`code::takeover`): beside the runs, never inside them, which are pruned.
    pub fn moves_dir(&self) -> PathBuf {
        self.dir.parent().unwrap_or(&self.dir).join("moves")
    }

    /// Whether `pid` is the program of a run of this host that is going and writes `session` (its record names it): the run's own group, or a process below it. This is the host's table of what it
    /// started; a pid that is not in it is not ours, and nothing is sent to it.
    pub fn owns(&self, session: &str, pid: u32) -> Option<String> {
        self.runs().into_iter().filter(|run| run.state.running()).find_map(|run| {
            // The run's own record names the session it writes (`session` in its `meta.json`), as `run_of_session` and `deliver` find it, never what its spool printed.
            let meta = self.meta(&run.id).filter(|meta| meta.session.as_deref() == Some(session))?;
            (alive(&meta) && (meta.pid == pid || descendants(meta.pid).iter().any(|(below, _)| *below == pid))).then_some(run.id)
        })
    }

    /// Ends the run of this host whose program is `pid` and writes `session`, for a move the person chose: `Err("not_ours")` when there is none, with nothing signalled. The
    /// program is asked to end by itself first (TERM to the run's one program alone, which ends its own background tasks as it exits) and given [`RELEASE_GRACE`]; only a program
    /// still there after that has the run's group ended as `stop` does. The input cannot be closed for the grace: the program holds the pipe's writing side itself, as
    /// the wrapper does, so it never reads an end of file.
    pub fn release(&self, session: &str, pid: u32) -> Result<(), &'static str> {
        self.release_within(session, pid, RELEASE_GRACE)
    }

    fn release_within(&self, session: &str, pid: u32, grace: Duration) -> Result<(), &'static str> {
        let id = self.owns(session, pid).ok_or("not_ours")?;
        let meta = self.meta(&id).ok_or("not_ours")?;
        if !alive(&meta) {
            return Err("not_ours");
        }
        // The run's one program is the wrapper's child; what its tools started detached is found before it goes, and ended after it as `stop` does.
        let below = descendants(meta.pid);
        if let Some(program) = processes().into_iter().find(|(_, parent, _)| *parent == meta.pid).map(|(program, _, _)| program) {
            signal_pid(program, "TERM");
            let began = Instant::now();
            while alive(&meta) && began.elapsed() < grace {
                thread::sleep(Duration::from_millis(100));
            }
        }
        if alive(&meta) {
            return self.stop(&id).map(|_| ()).map_err(|Missing| "not_ours");
        }
        end_leftovers(&below);
        if let Some(dir) = self.run_dir(&id) {
            let _ = fs::remove_file(dir.join(super::code::permission::MCP_FILE));
        }
        Ok(())
    }

    /// Ends every run that is going: the person's Pause, or the app unlinking. `close` also refuses every start after this one until
    /// `reopen`, as an unlink is seen by no start's `permitted`.
    pub fn stop_all(&self, close: bool) -> usize {
        // After a start that is under way, which asks `permitted` again and finds the Pause that brought us here.
        let _starting = self.starting.lock().unwrap_or_else(PoisonError::into_inner);
        if close {
            self.closed.store(true, Ordering::SeqCst);
        }
        self.runs().into_iter().filter(|run| run.state.running()).filter(|run| self.stop(&run.id) == Ok(true)).count()
    }

    /// Starts may happen again: the host is linked anew.
    pub fn reopen(&self) {
        self.closed.store(false, Ordering::SeqCst);
    }

    // Finished runs beyond the newest few, or older than a week, go with their spools.
    fn prune(&self, now_ms: u64) {
        // A folder with no record of a run is what a start that was cut short leaves: gone after an hour.
        if let Ok(entries) = fs::read_dir(&self.dir) {
            for entry in entries.filter_map(Result::ok) {
                let Some(id) = entry.file_name().to_str().map(String::from) else { continue };
                let old = entry
                    .metadata()
                    .and_then(|metadata| metadata.modified())
                    .ok()
                    .and_then(|time| time.elapsed().ok())
                    .is_some_and(|age| age > Duration::from_secs(3600));
                if super::ops::is_run(&id) && self.meta(&id).is_none() && old {
                    let _ = fs::remove_dir_all(entry.path());
                }
            }
        }
        let finished: Vec<RunView> = self.runs().into_iter().filter(|run| !run.state.running()).collect();
        for (index, run) in finished.iter().enumerate() {
            // How long since it last wrote, not since it began: a session that is carried on lives as long as it is used.
            let wrote = self
                .run_dir(&run.id)
                .and_then(|dir| fs::metadata(dir.join("events.ndjson")).and_then(|metadata| metadata.modified()).ok())
                .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
                .map_or(run.started_ms, |since| u64::try_from(since.as_millis()).unwrap_or(run.started_ms).max(run.started_ms));
            if index >= KEPT || now_ms.saturating_sub(wrote) > KEPT_MS {
                if let Some(dir) = self.run_dir(&run.id) {
                    let _ = fs::remove_dir_all(dir);
                }
                self.cursors.lock().unwrap_or_else(PoisonError::into_inner).remove(&run.id);
                self.session_ids.lock().unwrap_or_else(PoisonError::into_inner).remove(&run.id);
            }
        }
    }
}

struct Meta {
    id: String,
    /// The session this run writes, when the run was started under one the host knew (`session` of `meta.json`).
    session: Option<String>,
    folder: String,
    started_ms: u64,
    pid: u32,
    token: String,
}

#[cfg(unix)]
/// A session id for a program to make its new session under (`--session-id`): a random version 4 UUID, in the lowercase form the program writes.
fn new_session_id() -> Option<String> {
    let mut bytes = [0_u8; 16];
    File::open("/dev/urandom").ok()?.read_exact(&mut bytes).ok()?;
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    let hex: String = bytes.iter().map(|byte| format!("{byte:02x}")).collect();
    Some(format!("{}-{}-{}-{}-{}", &hex[0..8], &hex[8..12], &hex[12..16], &hex[16..20], &hex[20..32]))
}

fn new_id() -> Option<String> {
    let mut bytes = [0_u8; 8];
    File::open("/dev/urandom").ok()?.read_exact(&mut bytes).ok()?;
    Some(format!("r{}", bytes.iter().map(|byte| format!("{byte:02x}")).collect::<String>()))
}

pub(crate) fn write_atomic(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let temporary = path.with_extension("tmp");
    let mut options = OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options.open(&temporary)?;
    file.write_all(bytes)?;
    // On disk before the rename: a record taken back by a power loss would be made again, and the run it names started twice.
    file.sync_all()?;
    drop(file);
    fs::rename(&temporary, path)
}

/// Whether `folder` is a program folder this host may run a copy in: below the canonical home folder, its first component hidden, and itself canonical
/// (no link, no `..`, no missing folder).
fn config_ok(home: &Path, folder: &str) -> bool {
    let hidden = fs::canonicalize(home)
        .ok()
        .and_then(|real| Path::new(folder).strip_prefix(real).ok().map(Path::to_path_buf))
        .and_then(|below| below.components().next().map(|first| first.as_os_str().to_owned()))
        .is_some_and(|first| first.to_str().is_some_and(|name| name.starts_with('.')));
    hidden && fs::canonicalize(folder).ok().as_deref() == Some(Path::new(folder))
}

/// The arguments the program is run with (rule 43), from a closed list: headless, its events as lines of JSON, only the
/// person's own settings (the folder's can carry hooks, an environment and MCP servers), no MCP servers, no skills or commands, the mode
/// always named, and, to carry on a session this host ran, that session forked. The prompt comes in on standard input, so it is in no argument
/// and no process listing.
pub fn arguments(start: &Start<'_>) -> Vec<String> {
    let mut arguments: Vec<String> = [
        "-p",
        "--output-format",
        "stream-json",
        "--verbose",
        "--setting-sources",
        "user",
        "--strict-mcp-config",
        "--disable-slash-commands",
        "--permission-mode",
        start.mode.name(),
    ]
    .iter()
    .map(|argument| String::from(*argument))
    .collect();
    if let Some(session) = start.resume {
        arguments.push(String::from("--resume"));
        arguments.push(String::from(session));
        arguments.push(String::from("--fork-session"));
    }
    arguments
}

/// The environment a child gets (rule 42): a short list of names, each with a value from this process only when it is plain. Nothing else is
/// inherited, so the program's own sign-in is the only one it can use.
pub fn child_env(home: &str, claude: &Path, inherited: &dyn Fn(&str) -> Option<String>) -> Vec<(String, String)> {
    let plain = |name: &str| inherited(name).filter(|value| !value.is_empty() && value.len() <= 256 && !value.chars().any(char::is_control));
    let user = plain("USER").unwrap_or_else(|| home.rsplit('/').next().unwrap_or_default().to_owned());
    let mut path: Vec<String> = Vec::new();
    if let Some(parent) = claude.parent().and_then(Path::to_str) {
        path.push(parent.to_owned());
    }
    path.extend(["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"].map(String::from));
    path.dedup();
    let mut env = vec![
        (String::from("HOME"), home.to_owned()),
        (String::from("LOGNAME"), user.clone()),
        (String::from("USER"), user),
        (String::from("PATH"), path.join(":")),
        (String::from("SHELL"), plain("SHELL").unwrap_or_else(|| String::from("/bin/zsh"))),
        (String::from("TMPDIR"), plain("TMPDIR").unwrap_or_else(|| String::from("/tmp"))),
        (String::from("LANG"), plain("LANG").unwrap_or_else(|| String::from("en_US.UTF-8"))),
        (String::from("TERM"), String::from("dumb")),
        (String::from("NO_COLOR"), String::from("1")),
    ];
    // Only where the host's own environment names one, as the box's does: a sign-in's address is then never opened in a browser your Sylo drives.
    if let Some(browser) = plain("BROWSER") {
        env.push((String::from("BROWSER"), browser));
    }
    env
}

/// The environment of a run of the person's own program (Claude Code or Codex), and of every question put to it (rule 42): what their terminal would give
/// it. It is the short environment of `child_env` with the person's session laid over it (`claude_env::variables`: this app's own environment, launchd's
/// and the login shell's, all of it, less what is Sylo's own), so the program runs here as it does when the person starts it: their `PATH`, settings
/// folder (`CLAUDE_CONFIG_DIR`, `CODEX_HOME`), keys, gateway, proxies and cloud credentials. The program's own folder stays first on `PATH`, and the
/// default folders of `child_env` stay last, so the program and what it starts are found where the session names none. Values are for the child's
/// environment alone.
pub fn person_env(home: &str, program: &Path) -> Vec<(String, String)> {
    let mut env = child_env(home, program, &|name| std::env::var(name).ok());
    for (name, value) in super::claude_env::variables() {
        match env.iter_mut().find(|(have, _)| *have == name) {
            Some((_, have)) if name == "PATH" => *have = merge_path(have, &value),
            Some((_, have)) => *have = value,
            None => env.push((name, value)),
        }
    }
    env
}

// `have` is the program's folder, then the default folders; the session's own `PATH` goes between, and no folder is twice.
fn merge_path(have: &str, session: &str) -> String {
    let mut have = have.split(':');
    let first = have.next();
    let mut seen = std::collections::HashSet::new();
    first.into_iter().chain(session.split(':')).chain(have).filter(|folder| !folder.is_empty() && seen.insert(*folder)).collect::<Vec<_>>().join(":")
}

/// The environment of a run of Claude Code (`person_env`), and of every question put to it.
///
/// Two variables are decided by the host in favour of the person's account, because each, when present, is used over it and at the cost of a key or
/// token: `ANTHROPIC_API_KEY` (a run is headless, where the program uses it whenever it is there; at a terminal the person is asked once and the
/// recommended answer is no) and `ANTHROPIC_AUTH_TOKEN` where no `ANTHROPIC_BASE_URL` goes with it (a token on its own is a bearer for Anthropic's
/// own address, not a gateway the person set up; the program would use it without asking, and the host prefers the account on purpose). So when the
/// program says it can run on what the session holds without them, they are left out and the account is used; they are passed only where the
/// program cannot run without them. A token
/// with a base address is the person's gateway and always passes. A person who wants a run billed to a key puts it in Claude Code's own
/// `settings.json` `env`, which the program applies itself.
pub fn claude_env(home: &str, claude: &Path) -> Vec<(String, String)> {
    let mut env = person_env(home, claude);
    let billed = billed_over_account(&env);
    if !billed.is_empty() && account_wins(Path::new(home), claude, &env, &billed) {
        env.retain(|(name, _)| !billed.contains(&name.as_str()));
    }
    env
}

const API_KEY: &str = "ANTHROPIC_API_KEY";
const AUTH_TOKEN: &str = "ANTHROPIC_AUTH_TOKEN";
const BASE_URL: &str = "ANTHROPIC_BASE_URL";

/// The names in `env` that the program would use over the person's account and that are not a gateway the person set up: the key, and a token
/// with no base address beside it.
fn billed_over_account(env: &[(String, String)]) -> Vec<&'static str> {
    let has = |wanted: &str| env.iter().any(|(name, value)| name == wanted && !value.is_empty());
    let mut billed = Vec::new();
    if has(API_KEY) {
        billed.push(API_KEY);
    }
    if has(AUTH_TOKEN) && !has(BASE_URL) {
        billed.push(AUTH_TOKEN);
    }
    billed
}

/// How long the program's answer to "can you run without the key" is kept, for the one look of the same environment.
const KEY_CHOICE_KEPT: Duration = Duration::from_secs(30);

// What the program said about running without the key is kept (`claude_env::with_choices`) for each program and environment, so a look that comes
// often (a screen that checks while a computer is not ready) asks it once, and one look never takes the place of another's.

/// Whether the program can run on the rest of the environment, `env` without the `billed` names: asked of its own `auth status`, and only a clear
/// no (`SignedOut`) leaves them in; an answer that cannot be read leaves them out, as a run that fails with the program's own error costs the person
/// nothing and a run on a key they never chose does.
fn account_wins(home: &Path, claude: &Path, env: &[(String, String)], billed: &[&str]) -> bool {
    use std::hash::{DefaultHasher, Hash, Hasher};
    let rest: Vec<(String, String)> = env.iter().filter(|(name, _)| !billed.contains(&name.as_str())).cloned().collect();
    let mut hasher = DefaultHasher::new();
    rest.hash(&mut hasher);
    let key = (claude.to_path_buf(), hasher.finish(), super::claude_env::generation());
    super::claude_env::with_choices(|memo| {
        let now = super::claude_env::clock();
        memo.retain(|_, (at, _)| now.saturating_sub(*at) < KEY_CHOICE_KEPT);
        if let Some((_, account)) = memo.get(&key) {
            return *account;
        }
        let account = match status_in(claude, home, &rest) {
            Login::SignedIn(_) => true,
            Login::SignedOut => false,
            // Not kept: the next look asks again.
            Login::Unknown => return true,
        };
        memo.insert(key, (now, account));
        account
    })
}

/// The person's own `claude` (rule 42): the first place it is usually installed that holds a regular, executable file that only the person
/// or the system can write, and that says it is Claude Code.
pub fn find_claude(home: &Path) -> Option<Found> {
    // The tests of the calls that reach this must not find the developer's own program in the system's places, the app's tests (`test-support`) included.
    find_in(home, if cfg!(any(test, feature = "test-support")) { &[] } else { &SYSTEM_CLAUDE })
}

fn find_in(home: &Path, system: &[&str]) -> Option<Found> {
    find_program(home, &WHERE_CLAUDE, system, version_of)
}

/// The `claude` the system put in its own places, never one under the home folder: where the home folder's user is also the one whose code your
/// Sylo runs (its box, the device-host spec's rule 77), a program that user installed never takes the place of the image's own.
pub fn find_system_claude(home: &Path) -> Option<Found> {
    find_program(home, &[], &SYSTEM_CLAUDE, version_of)
}

/// A coding program in the places its installers put it (`under` the person's home, then `system`): the first that is a trusted regular
/// executable (rule 42) and whose `--version`, read by `version`, says it is the program. Never along a `PATH`.
pub(super) fn find_program(home: &Path, under: &[&str], system: &[&str], version: fn(&Path) -> Option<String>) -> Option<Found> {
    let person = owner_of(home)?;
    let places = under.iter().map(|place| home.join(place)).chain(system.iter().map(PathBuf::from));
    places.filter_map(|place| fs::canonicalize(place).ok()).find_map(|path| {
        if !trusted(&path, person) {
            return None;
        }
        let fingerprint = fingerprint_of(&path)?;
        let version = version(&path)?;
        Some(Found { path, version, fingerprint })
    })
}

/// Whether the file is still the one `found` describes and the person or the system alone can change it (rule 42, as a run starts).
pub(super) fn still_trusted(found: &Found, home: &Path) -> bool {
    fingerprint_of(&found.path) == Some(found.fingerprint) && owner_of(home).is_some_and(|person| trusted(&found.path, person))
}

#[cfg(unix)]
pub(super) fn owner_of(path: &Path) -> Option<u32> {
    use std::os::unix::fs::MetadataExt;
    fs::metadata(path).ok().map(|metadata| metadata.uid())
}

#[cfg(not(unix))]
pub(super) fn owner_of(_: &Path) -> Option<u32> {
    None
}

// A regular executable that the person or the system owns and that no one else can write, in folders that the person or the system owns and
// that the world cannot write: the people who can swap it are the person, the system and the person's own administrators.
#[cfg(unix)]
fn trusted(path: &Path, person: u32) -> bool {
    use std::os::unix::fs::MetadataExt;
    let Ok(metadata) = fs::metadata(path) else { return false };
    let mode = metadata.mode();
    let file = metadata.is_file() && mode & 0o111 != 0 && mode & 0o022 == 0 && (metadata.uid() == person || metadata.uid() == 0);
    // A folder the world cannot write, and that no group can unless the group is the system's or the administrators'.
    let group_ok = |metadata: &fs::Metadata| metadata.mode() & 0o020 == 0 || metadata.gid() == 0 || metadata.gid() == 80;
    file && path.ancestors().skip(1).all(|folder| {
        fs::metadata(folder)
            .is_ok_and(|metadata| metadata.is_dir() && (metadata.uid() == person || metadata.uid() == 0) && metadata.mode() & 0o002 == 0 && group_ok(&metadata))
    })
}

#[cfg(not(unix))]
fn trusted(_: &Path, _: u32) -> bool {
    false
}

#[cfg(unix)]
fn fingerprint_of(path: &Path) -> Option<(u64, u64, i64, u64)> {
    use std::os::unix::fs::MetadataExt;
    let metadata = fs::metadata(path).ok()?;
    Some((metadata.dev(), metadata.ino(), metadata.mtime(), metadata.size()))
}

#[cfg(not(unix))]
fn fingerprint_of(_: &Path) -> Option<(u64, u64, i64, u64)> {
    None
}

// `claude --version` prints the version and "(Claude Code)": a program that says anything else is not the one the person installed.
fn version_of(path: &Path) -> Option<String> {
    let printed = capture(Command::new(path).arg("--version").env_clear().env("HOME", "/var/empty"), Duration::from_secs(10))?;
    let line = printed.lines().next()?.trim();
    let version = line.strip_suffix("(Claude Code)")?.trim();
    (!version.is_empty()
        && version.len() <= 40
        && version.bytes().all(|byte| byte.is_ascii_digit() || byte == b'.' || byte == b'-' || byte.is_ascii_alphabetic()))
    .then(|| version.to_owned())
}

/// Whether `claude` can run here (rule 42): its own `claude auth status`, with exactly the environment of a run (`claude_env`), so a gateway, an
/// API key or a token in the person's session counts as it does for the program. Only `loggedIn` and the kind of way in are read; the account's
/// name, address and organisation are in the answer and are never kept. The answer is advice: no call that lists, reads, sends to or resumes a
/// session waits on it, and a start that cannot authenticate fails with the program's own error.
pub fn login(found: &Found, home: &Path) -> Login {
    status_in(&found.path, home, &claude_env(&home.to_string_lossy(), &found.path))
}

// `claude auth status` in exactly `env`.
fn status_in(claude: &Path, home: &Path, env: &[(String, String)]) -> Login {
    let mut command = Command::new(claude);
    command.args(["auth", "status"]).current_dir(home).env_clear().envs(env.iter().map(|(name, value)| (name, value)));
    // Signed out, it says so in its JSON and ends with a code of 1, so what it printed is read whatever its exit.
    let Some((printed, _)) = capture_output(&mut command, Duration::from_secs(15)) else { return Login::Unknown };
    parse_login(&printed)
}

pub fn parse_login(printed: &str) -> Login {
    let Ok(Value::Object(members)) = serde_json::from_str::<Value>(printed) else { return Login::Unknown };
    match members.get("loggedIn") {
        Some(Value::Bool(true)) => {
            let method = members
                .get("authMethod")
                .and_then(Value::as_str)
                .filter(|method| method.len() <= 32 && method.bytes().all(|byte| byte.is_ascii_alphanumeric() || b"._-".contains(&byte)));
            Login::SignedIn(method.unwrap_or("unknown").to_owned())
        }
        Some(Value::Bool(false)) => Login::SignedOut,
        _ => Login::Unknown,
    }
}

// Runs a program that prints a little, with nothing on its input, and gives what it printed if it ended well within `limit`.
pub(crate) fn capture(command: &mut Command, limit: Duration) -> Option<String> {
    capture_output(command, limit).and_then(|(printed, success)| success.then_some(printed))
}

// What a program that prints a little printed on its standard output, and whether it ended well, if it ended within `limit`.
pub(crate) fn capture_output(command: &mut Command, limit: Duration) -> Option<(String, bool)> {
    capture_until(command, limit, None)
}

// As `capture_output`, and where `end` is given the answer is complete when the program has printed it: a program whose startup left a background job
// holding its output is not a hang, so what came before `end` is the answer and the rest of its group is ended (rule 43 (3)).
//
// The program runs as the leader of a process group of its own, so that at the limit the whole group is ended and not the one process: what it
// started (a prompt for a password, a helper that waits) would otherwise outlive the limit and hold the reader. The group is signalled before the
// leader is waited for, while its id is still the leader's own.
pub(crate) fn capture_until(command: &mut Command, limit: Duration, end: Option<&str>) -> Option<(String, bool)> {
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        command.process_group(0);
    }
    let mut child = command.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn().ok()?;
    let Some(mut stdout) = child.stdout.take() else {
        let _ = child.kill();
        let _ = child.wait();
        return None;
    };
    let waits_for_end = end.is_some();
    let end = end.map(|end| end.as_bytes().to_vec());
    let (sender, receiver) = mpsc::channel();
    thread::spawn(move || {
        const MOST: usize = 64 * 1024;
        let mut printed = Vec::new();
        let mut chunk = [0u8; 4096];
        while printed.len() < MOST {
            let Ok(count) = stdout.read(&mut chunk) else { break };
            if count == 0 {
                break;
            }
            printed.extend_from_slice(&chunk[..count.min(MOST - printed.len())]);
            if end.as_deref().is_some_and(|end| printed.windows(end.len()).any(|window| window == end)) {
                break;
            }
        }
        let _ = sender.send(printed);
    });
    let started = Instant::now();
    let printed = loop {
        match receiver.recv_timeout(Duration::from_millis(50)) {
            Ok(printed) => break printed,
            Err(mpsc::RecvTimeoutError::Timeout) if started.elapsed() < limit => {}
            Err(_) => {
                end_capture(&mut child);
                return None;
            }
        }
    };
    if waits_for_end {
        // The answer is whole: whatever of the group is left (a job the startup put in the background) is not waited for.
        end_capture(&mut child);
        return Some((String::from_utf8_lossy(&printed).into_owned(), true));
    }
    let status = child.wait().ok()?;
    Some((String::from_utf8_lossy(&printed).into_owned(), status.success()))
}

// Ends a captured program and everything it started in its group, and waits for it.
fn end_capture(child: &mut std::process::Child) {
    #[cfg(unix)]
    signal_group(child.id(), "KILL");
    let _ = child.kill();
    let _ = child.wait();
}

// Whether the state `ps` prints for a process is one of a process that is over: a zombie (`Z`), or one in the last moments of its exit, which
// macOS prints as `?E` while the process still has its pid and has already left its process group, so `kill -0` finds nothing of the group and
// the run must read as ended, not as going.
fn over(stat: &str) -> bool {
    stat.starts_with('Z') || stat.contains('E')
}

thread_local! {
    static SPAWNS: std::cell::Cell<u64> = const { std::cell::Cell::new(0) };
}

/// How many `ps` processes this thread has started: the difference across a check is what the check cost in spawns (`harness.exclude`).
pub fn spawns_here() -> u64 {
    SPAWNS.with(std::cell::Cell::get)
}

#[cfg_attr(target_os = "macos", allow(dead_code))]
fn spawned() {
    SPAWNS.with(|spawns| spawns.set(spawns.get() + 1));
}

// The start time of a process, as `ps` prints it, or None when there is no such process or it is over (`over`).
pub fn start_token(pid: u32) -> Option<String> {
    // macOS reads the kernel's own record, which prints the same token without a process of its own.
    #[cfg(target_os = "macos")]
    return super::proc_start::read(pid).filter(|row| !row.over).map(|row| row.started);
    #[cfg(not(target_os = "macos"))]
    start_token_ps(pid)
}

#[cfg(not(target_os = "macos"))]
fn start_token_ps(pid: u32) -> Option<String> {
    spawned();
    // In UTC and the C locale, so the same process reads the same whatever the time zone or the language is when it is asked again.
    let output = Command::new(PS)
        .args(["-o", "stat=", "-o", "lstart=", "-p", &pid.to_string()])
        .env_clear()
        .env("TZ", "UTC")
        .env("LC_ALL", "C")
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .ok()?;
    let text = String::from_utf8(output.stdout).ok()?;
    let (stat, started) = text.trim().split_once(char::is_whitespace)?;
    (!over(stat) && !started.trim().is_empty()).then(|| started.split_whitespace().collect::<Vec<_>>().join(" "))
}

// The recorded process is running, and is the one this host started: the same pid with the same start time.
/// How long a program of a run is given to end by itself, asked to, before the run's group is ended for a move.
pub const RELEASE_GRACE: Duration = Duration::from_secs(30);

fn signal_pid(pid: u32, name: &str) {
    let Some(kill) = ["/bin/kill", "/usr/bin/kill"].into_iter().find(|path| Path::new(path).exists()) else { return };
    let _ = Command::new(kill).args(["-s", name, &pid.to_string()]).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).status();
}

fn alive(meta: &Meta) -> bool {
    !meta.token.is_empty() && start_token(meta.pid).is_some_and(|token| token == meta.token)
}

/// How long what `alive` found is kept for the reads of a run's state: asking costs a process of its own (`ps`), and a listing, a thread read and a poll each ask for every run.
const ALIVE_KEPT: Duration = if cfg!(test) { Duration::from_millis(0) } else { Duration::from_secs(3) };

type Lived = HashMap<(u32, String), (Instant, bool)>;

fn lived() -> &'static Mutex<Lived> {
    static LIVED: std::sync::OnceLock<Mutex<Lived>> = std::sync::OnceLock::new();
    LIVED.get_or_init(Mutex::default)
}

/// `alive`, as it was found within [`ALIVE_KEPT`]: only the state of a run is read this way, never a decision to signal it.
fn alive_kept(meta: &Meta) -> bool {
    alive_within(meta, ALIVE_KEPT)
}

fn alive_within(meta: &Meta, kept_for: Duration) -> bool {
    let key = (meta.pid, meta.token.clone());
    if let Some((at, found)) = lived().lock().unwrap_or_else(PoisonError::into_inner).get(&key)
        && at.elapsed() < kept_for
    {
        return *found;
    }
    let found = alive(meta);
    let mut kept = lived().lock().unwrap_or_else(PoisonError::into_inner);
    if kept.len() > 512 {
        kept.retain(|_, (at, _)| at.elapsed() < ALIVE_KEPT);
    }
    kept.insert(key, (Instant::now(), found));
    found
}

fn forget_alive(meta: &Meta) {
    lived().lock().unwrap_or_else(PoisonError::into_inner).remove(&(meta.pid, meta.token.clone()));
}

// Asks the run's process group to end, and makes it if any of it is left after a few seconds. Only after `alive` found it to be ours: while
// any process of the group lives its id cannot be given to another group, so the checks that follow are of the same one.
fn end_group(meta: &Meta) {
    // What the program's tools started in sessions of their own (a tool's shell is detached, so a signal to the group misses it) is found
    // first, while its parent still names it, and ended after the group.
    let below = descendants(meta.pid);
    signal_group(meta.pid, "TERM");
    let mut ended = false;
    for _ in 0..30 {
        if !group_alive(meta.pid) {
            ended = true;
            break;
        }
        thread::sleep(Duration::from_millis(100));
    }
    if !ended {
        signal_group(meta.pid, "KILL");
    }
    end_leftovers(&below);
}

// Every process below `root` now, with its pid, its parent and its start time (read as `start_token` reads it).
pub(super) fn processes() -> Vec<(u32, u32, String)> {
    #[cfg(target_os = "macos")]
    return super::proc_start::all().into_iter().map(|row| (row.pid, row.parent, row.started)).collect();
    #[cfg(not(target_os = "macos"))]
    processes_ps()
}

#[cfg(not(target_os = "macos"))]
fn processes_ps() -> Vec<(u32, u32, String)> {
    spawned();
    let Ok(output) = Command::new(PS)
        .args(["-ax", "-o", "pid=", "-o", "ppid=", "-o", "lstart="])
        .env_clear()
        .env("TZ", "UTC")
        .env("LC_ALL", "C")
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
    else {
        return Vec::new();
    };
    String::from_utf8_lossy(&output.stdout)
        .lines()
        .filter_map(|line| {
            let mut fields = line.split_whitespace();
            let (pid, parent) = (fields.next()?.parse().ok()?, fields.next()?.parse().ok()?);
            Some((pid, parent, fields.collect::<Vec<_>>().join(" ")))
        })
        .collect()
}

/// One reading of every process (`ps -ax`), for a check that asks about many: the same pid and start time `start_token` finds, and the processes below a pid
/// `descendants` finds, for one `ps` however many runs are asked about. Never kept: each check reads its own, so what it says is as old as the check.
#[derive(Clone, Debug, Default)]
pub struct ProcessTable {
    // pid, parent, the state `ps` prints, the start time as `start_token` joins it
    rows: Vec<(u32, u32, String, String)>,
    by_pid: HashMap<u32, usize>,
}

impl ProcessTable {
    /// Reads the process table now: one `ps`, in UTC and the C locale as `start_token` and `processes` read it.
    pub fn read() -> Self {
        #[cfg(target_os = "macos")]
        let table = {
            let rows: Vec<(u32, u32, String, String)> =
                super::proc_start::all().into_iter().map(|row| (row.pid, row.parent, if row.over { "Z" } else { "S" }.to_owned(), row.started)).collect();
            let by_pid = rows.iter().enumerate().map(|(at, (pid, ..))| (*pid, at)).collect();
            Self { rows, by_pid }
        };
        #[cfg(not(target_os = "macos"))]
        let table = Self::read_ps();
        table
    }

    #[cfg(not(target_os = "macos"))]
    fn read_ps() -> Self {
        spawned();
        let Ok(output) = Command::new(PS)
            .args(["-ax", "-o", "pid=", "-o", "ppid=", "-o", "stat=", "-o", "lstart="])
            .env_clear()
            .env("TZ", "UTC")
            .env("LC_ALL", "C")
            .stdin(Stdio::null())
            .stderr(Stdio::null())
            .output()
        else {
            return Self::default();
        };
        Self::of_text(&String::from_utf8_lossy(&output.stdout))
    }

    /// The table `text` prints: a line of pid, parent, state and start time each.
    pub fn of_text(text: &str) -> Self {
        let rows = text
            .lines()
            .filter_map(|line| {
                let mut fields = line.split_whitespace();
                let (pid, parent) = (fields.next()?.parse().ok()?, fields.next()?.parse().ok()?);
                let stat = fields.next()?.to_owned();
                Some((pid, parent, stat, fields.collect::<Vec<_>>().join(" ")))
            })
            .collect::<Vec<_>>();
        let by_pid = rows.iter().enumerate().map(|(at, (pid, ..))| (*pid, at)).collect();
        Self { rows, by_pid }
    }

    // `start_token`'s answer for the pid: none when there is no such process or it is over.
    fn token(&self, pid: u32) -> Option<&str> {
        let (_, _, stat, started) = &self.rows[*self.by_pid.get(&pid)?];
        (!over(stat) && !started.is_empty()).then_some(started.as_str())
    }

    // `alive`: the recorded process is running and is the one this host started.
    fn holds(&self, meta: &Meta) -> bool {
        !meta.token.is_empty() && self.token(meta.pid) == Some(meta.token.as_str())
    }

    /// `descendants`, from this reading.
    pub fn descendants(&self, root: u32) -> Vec<(u32, String)> {
        let mut found: Vec<(u32, String)> = Vec::new();
        let mut frontier = vec![root];
        while let Some(parent) = frontier.pop() {
            for (pid, ppid, _, started) in &self.rows {
                if *ppid == parent && *pid != root && !found.iter().any(|(seen, _)| seen == pid) {
                    found.push((*pid, started.clone()));
                    frontier.push(*pid);
                }
            }
        }
        found
    }
}

// Every process now with its pid, parent and executable path, never its arguments.
// The Mac listing must not wait on a process-table child when the machine is loaded.
#[cfg(target_os = "macos")]
pub fn process_paths() -> Vec<(u32, u32, String)> {
    super::proc_start::paths()
}

#[cfg(not(target_os = "macos"))]
pub fn process_paths() -> Vec<(u32, u32, String)> {
    let Ok(output) = Command::new(PS)
        .args(["-ax", "-o", "pid=", "-o", "ppid=", "-o", "comm="])
        .env_clear()
        .env("LC_ALL", "C")
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
    else {
        return Vec::new();
    };
    String::from_utf8_lossy(&output.stdout)
        .lines()
        .filter_map(|line| {
            let line = line.trim_start();
            let (pid, rest) = line.split_once(char::is_whitespace)?;
            let (parent, path) = rest.trim_start().split_once(char::is_whitespace)?;
            Some((pid.parse().ok()?, parent.parse().ok()?, path.trim().to_owned()))
        })
        .collect()
}

pub fn descendants(root: u32) -> Vec<(u32, String)> {
    let all = processes();
    let mut found: Vec<(u32, String)> = Vec::new();
    let mut frontier = vec![root];
    while let Some(parent) = frontier.pop() {
        for (pid, ppid, started) in &all {
            if *ppid == parent && *pid != root && !found.iter().any(|(seen, _)| seen == pid) {
                found.push((*pid, started.clone()));
                frontier.push(*pid);
            }
        }
    }
    found
}

// Ends what is still running of those processes: the same pid with the same start time, so a pid that was reused is not signalled.
pub fn end_leftovers(below: &[(u32, String)]) {
    if below.is_empty() {
        return;
    }
    let Some(kill) = ["/bin/kill", "/usr/bin/kill"].into_iter().find(|path| Path::new(path).exists()) else { return };
    let now = processes();
    for (pid, started) in below {
        if !started.is_empty() && now.iter().any(|(live, _, since)| live == pid && since == started) {
            let _ = Command::new(kill).args(["-s", "KILL", &pid.to_string()]).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).status();
        }
    }
}

fn group_alive(pgid: u32) -> bool {
    let Some(kill) = ["/bin/kill", "/usr/bin/kill"].into_iter().find(|path| Path::new(path).exists()) else { return false };
    Command::new(kill)
        .args(["-s", "0", "--", &format!("-{pgid}")])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .is_ok_and(|status| status.success())
}

pub(super) fn signal_group(pgid: u32, name: &str) {
    let Some(kill) = ["/bin/kill", "/usr/bin/kill"].into_iter().find(|path| Path::new(path).exists()) else { return };
    let _ = Command::new(kill).args(["-s", name, "--", &format!("-{pgid}")]).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).status();
}

/// What a line of a run's output says, in the host's own short words, or `None` for a line that says nothing a reader needs (rule 45). The
/// output is the program's, whatever it read: this is content, never an instruction, and the caller marks it so.
pub fn describe(line: &str) -> Option<String> {
    let Value::Object(members) = serde_json::from_str::<Value>(line).ok()? else { return None };
    let text = |map: &Map<String, Value>, name: &str| map.get(name).and_then(Value::as_str).map(str::to_owned);
    match members.get("type")?.as_str()? {
        "system" if text(&members, "subtype").as_deref() == Some("init") => Some(format!(
            "started: model {}, session {}, permissions {}",
            clip(&text(&members, "model").unwrap_or_default(), 60),
            clip(&text(&members, "session_id").unwrap_or_default(), 40),
            clip(&text(&members, "permissionMode").unwrap_or_default(), 30)
        )),
        // The program's answer to the host's own request for a mode or a model: what the run is set to from here on, said once the program has said so
        // (rule 45). An answer to any other request, and one that is an error, says nothing: the run is as it was.
        "control_response" => {
            let response = members.get("response")?.as_object()?;
            if text(response, "subtype").as_deref() != Some("success") {
                return None;
            }
            let id = text(response, "request_id")?;
            let (name, value) = crate::code::steer::setting_of(&id)?;
            Some(format!("now: {} {}", if name == "mode" { "permissions" } else { "model" }, clip(value, 60)))
        }
        "assistant" => {
            let parts: Vec<String> = blocks(&members)
                .iter()
                .filter_map(|block| {
                    let block = block.as_object()?;
                    match block.get("type")?.as_str()? {
                        "text" => Some(format!("says: {}", prose(&text(block, "text")?, PROSE))),
                        "tool_use" => Some(format!("uses {}: {}", clip(&text(block, "name")?, 40), tool_summary(block.get("input")))),
                        _ => None,
                    }
                })
                .collect();
            (!parts.is_empty()).then(|| parts.join("\n"))
        }
        "user" => {
            let parts: Vec<String> = blocks(&members)
                .iter()
                .filter_map(|block| {
                    let block = block.as_object()?;
                    if block.get("type")?.as_str()? != "tool_result" {
                        return None;
                    }
                    let failed = block.get("is_error") == Some(&Value::Bool(true));
                    let content = match block.get("content")? {
                        Value::String(text) => text.clone(),
                        Value::Array(items) => items.iter().filter_map(|item| item.get("text").and_then(Value::as_str)).collect::<Vec<_>>().join(" "),
                        _ => String::new(),
                    };
                    Some(format!("tool {}: {}", if failed { "failed" } else { "returned" }, clip(&content, 300)))
                })
                .collect();
            (!parts.is_empty()).then(|| parts.join("\n"))
        }
        // The host's own note of why it ended a run: fixed words, whatever the line holds.
        "host" => match text(&members, "note").as_deref() {
            Some("helper_missing") => Some(String::from("stopped: the permission helper did not start in time, so the run was ended before it began")),
            Some("helper_lost") => {
                Some(String::from("stopped: the permission helper did not report to this app after it restarted; a new message carries the session on"))
            }
            // Not a failure: the session was ended on purpose and goes on with the next message.
            Some("helper_stale") => {
                Some(String::from("the run was ended because its helper came from an earlier version of the app; it goes on with the next message"))
            }
            Some("idle") => Some(String::from("the run was ended after two idle hours; it goes on with the next message")),
            Some("helper_gone") => Some(String::from("stopped: the permission helper ended while the run went on")),
            Some("no_prompt") => Some(String::from("stopped: the first message could not be given to the program")),
            Some("codex_resume_missing") => Some(String::from("Codex had no record of the thread to carry on, so it started a new one in the same folder")),
            Some("codex_form_declined") => Some(String::from("Codex asked for a form to be filled in, which a phone card cannot carry; it was declined")),
            Some("codex_unseen") => Some(String::from("Codex asked for something a phone card cannot show whole, so it was declined without asking")),
            Some("codex_changed") => Some(String::from("stopped: the Codex program changed after the run was asked for, so it was not started")),
            Some("codex_not_started") => Some(String::from("stopped: the Codex program could not be started")),
            Some("codex_folder_config") => Some(String::from("stopped: Codex is set to trust this folder's own configuration, so it was not started")),
            Some("codex_config_unread") => Some(String::from("stopped: Codex's configuration for the folder could not be checked, so it was not started")),
            Some("codex_settings_other") => {
                Some(String::from("stopped: Codex started the thread under other approval or sandbox settings than the run asked for"))
            }
            Some("codex_folder_other") => Some(String::from("stopped: Codex opened its thread in another folder than the run's")),
            Some("codex_profile_other") => {
                Some(String::from("stopped: Codex did not confirm, or no longer confirms, that this run's reads are limited to its folder"))
            }
            Some("codex_helper_thread") => Some(String::from("Codex's helper agent asked for something; it was declined without asking")),
            _ => None,
        },
        "result" => {
            let outcome = text(&members, "subtype").unwrap_or_default();
            let failed = members.get("is_error") == Some(&Value::Bool(true));
            let turns = members.get("num_turns").and_then(Value::as_u64).unwrap_or(0);
            let seconds = members.get("duration_ms").and_then(Value::as_u64).unwrap_or(0) / 1000;
            let denied: Vec<String> = members
                .get("permission_denials")
                .and_then(Value::as_array)
                .map(|denials| denials.iter().filter_map(|denial| denial.get("tool_name").and_then(Value::as_str)).map(|name| clip(name, 40)).collect())
                .unwrap_or_default();
            let mut line = format!(
                "finished ({}{}): {}; {turns} turns, {seconds}s",
                clip(&outcome, 40),
                if failed { ", error" } else { "" },
                clip(&text(&members, "result").unwrap_or_default(), 800)
            );
            if !denied.is_empty() {
                line.push_str(&format!("; not allowed without someone to ask: {}", denied.join(", ")));
            }
            Some(line)
        }
        _ => None,
    }
}

pub(super) fn blocks(members: &Map<String, Value>) -> Vec<Value> {
    members.get("message").and_then(|message| message.get("content")).and_then(Value::as_array).cloned().unwrap_or_default()
}

// The one argument of a tool call worth saying: where it works, what it runs, or what it looks for.
pub(super) fn tool_summary(input: Option<&Value>) -> String {
    let Some(Value::Object(input)) = input else { return String::new() };
    for name in ["file_path", "path", "command", "pattern", "url", "description", "prompt"] {
        if let Some(Value::String(value)) = input.get(name) {
            return clip(value, 200);
        }
    }
    String::new()
}

/// The first `max` characters of what `describe` gave, which is lines of its own words (one for each block) with what was read in them.
/// A block the cut falls inside is dropped whole, or its word when there is no line break: masking comes after, and does not know a secret
/// from a piece of one.
pub fn cut(text: &str, max: usize) -> String {
    if text.chars().count() <= max {
        return text.to_owned();
    }
    let mut kept: String = text.chars().take(max).collect();
    if text.chars().nth(max).is_some_and(|next| next != '\n') {
        let end = kept.rfind('\n').or_else(|| kept.rfind(' ')).unwrap_or(0);
        kept.truncate(end);
    }
    kept
}

/// The most code points of what the program says, or the person typed, that one `says:` or `you said:` block holds (rule 45).
pub const PROSE: usize = 8000;

/// The program's (or the person's) own words with their lines kept, as one line of the host's: the one place program text with line breaks enters a
/// block (rule 45). A block never holds a line feed, so each line break the text had becomes U+2028, which the client turns back into a line break inside
/// `says`/`you said` text only, after it has split the blocks and read each one's prefix. Every line break the text had (CR, LF, VT, FF, NEL, U+2028 and
/// U+2029) is one break, so the text cannot hold a break of its own to end the block and start another; every other control character and every
/// character that reorders what a reader sees is dropped. Lines keep their indentation (code) but not trailing space, a run of empty lines is one, and
/// none starts or ends the text. Longer than `max` code points, it is cut at a break or space, a word the cut falls inside dropped whole (masking comes
/// after this and does not know a secret from a piece of one), and ends in `…`.
pub fn prose(text: &str, max: usize) -> String {
    let mut flat = String::with_capacity(text.len().min(max.saturating_mul(4)));
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '\r' => {
                if chars.peek() == Some(&'\n') {
                    chars.next();
                }
                flat.push('\n');
            }
            '\n' | '\u{b}' | '\u{c}' | '\u{85}' | '\u{2028}' | '\u{2029}' => flat.push('\n'),
            '\t' => flat.push('\t'),
            c if c.is_control() => {}
            '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}' | '\u{200e}' | '\u{200f}' | '\u{61c}' | '\u{feff}' => {}
            c => flat.push(c),
        }
    }
    let mut lines: Vec<&str> = Vec::new();
    for line in flat.split('\n') {
        let line = line.trim_end();
        if line.is_empty() && lines.last().is_none_or(|last| last.is_empty()) {
            continue;
        }
        lines.push(line);
    }
    while lines.last().is_some_and(|last| last.is_empty()) {
        lines.pop();
    }
    let mut joined = lines.join("\n");
    if joined.chars().count() > max {
        let mut kept: String = joined.chars().take(max).collect();
        if joined.chars().nth(max).is_some_and(|next| !next.is_whitespace()) {
            kept.truncate(kept.rfind(char::is_whitespace).unwrap_or(0));
        }
        kept.truncate(kept.trim_end().len());
        joined = format!("{kept}…");
    }
    joined.replace('\n', "\u{2028}")
}

// One line, no longer than `max` characters. A word the cut falls inside is dropped whole, as masking comes after this and does not
// know a secret from a piece of one: a key cut one character short would pass it.
pub(super) fn clip(text: &str, max: usize) -> String {
    let flat: String = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if flat.chars().count() <= max {
        return flat;
    }
    let mut kept: String = flat.chars().take(max).collect();
    if flat.chars().nth(max).is_some_and(|next| !next.is_whitespace()) {
        kept.truncate(kept.rfind(' ').unwrap_or(0));
    }
    format!("{kept}…")
}

#[cfg(all(test, unix))]
// The tests run on macOS only (the rest of unix keeps a world-writable /tmp), so elsewhere what they use is unused.
#[cfg_attr(not(target_os = "macos"), allow(dead_code, unused_imports))]
mod tests {
    use std::fs;
    use std::os::unix::fs::PermissionsExt;
    use std::path::{Path, PathBuf};
    use std::process::{Command, Stdio};
    use std::thread;
    use std::time::{Duration, Instant};

    use super::{
        Found, Harness, Login, Meta, Missing, Mode, Start, StartError, State, alive, arguments, child_env, describe, find_in, parse_login, start_token,
    };
    use crate::redact::ResultText;
    use crate::testing::TempDir;

    // What a listing asks of every row and a thread read of every poll: whether a run's program lives costs a process, so a look within the kept time asks none.
    #[test]
    fn whether_a_run_lives_is_kept_for_a_while_and_forgotten_when_it_is_stopped() {
        use super::{alive_within, forget_alive};
        let mut child = Command::new("/bin/sleep").arg("30").stdin(Stdio::null()).spawn().expect("a process of the test's own");
        let meta = Meta {
            id: "r0123456789abcdef".into(),
            session: None,
            folder: "/x".into(),
            started_ms: NOW,
            pid: child.id(),
            token: start_token(child.id()).expect("a start time"),
        };
        let hour = Duration::from_secs(3600);
        assert!(alive_within(&meta, hour));
        let _ = child.kill();
        let _ = child.wait();
        assert!(alive_within(&meta, hour), "answered from what was kept, with no new look at the process");
        forget_alive(&meta);
        assert!(!alive_within(&meta, hour), "asked again once it is forgotten");
    }

    // A listing asks `run_of_session` once for each of its rows: only the runs that name the session are looked at, never every run of the host.
    #[test]
    fn a_session_s_run_is_found_without_a_look_at_the_processes_of_the_other_runs() {
        let dir = TempDir::new("run-of-session");
        let harness = Harness::open(dir.path().join("code"));
        let session = "1d3c0a52-7d2c-4a41-9a39-0d5a6f1f0c11";
        let (mut mine, mut other) = (
            Command::new("/bin/sleep").arg("30").stdin(Stdio::null()).spawn().expect("a process of the test's own"),
            Command::new("/bin/sleep").arg("30").stdin(Stdio::null()).spawn().expect("a process of the test's own"),
        );
        let token = |child: &std::process::Child| start_token(child.id()).expect("a start time");
        let (mine_token, other_token) = (token(&mine), token(&other));
        for (id, session, child, token) in
            [("r0123456789abcdef", session, &mine, &mine_token), ("r0123456789abcde0", "9d3c0a52-7d2c-4a41-9a39-0d5a6f1f0c99", &other, &other_token)]
        {
            let run = dir.path().join("code").join(id);
            fs::create_dir_all(&run).expect("a run's folder");
            fs::write(run.join("events.ndjson"), "").expect("a spool");
            let meta =
                serde_json::json!({"id": id, "session": session, "folder": "/x", "startedMs": NOW, "pid": child.id(), "token": token, "mode": "default"});
            fs::write(run.join("meta.json"), meta.to_string()).expect("a record");
        }
        let found = harness.run_of_session(session).expect("the run that names it");
        assert_eq!((found.id.as_str(), found.running), ("r0123456789abcdef", true));
        let kept = super::lived().lock().expect("lock");
        assert!(kept.contains_key(&(mine.id(), mine_token.clone())), "the run of the session was looked at");
        assert!(!kept.contains_key(&(other.id(), other_token.clone())), "a run of another session was not");
        drop(kept);
        for child in [&mut mine, &mut other] {
            let _ = child.kill();
            let _ = child.wait();
        }
    }

    #[test]
    fn legacy_ownership_uses_one_process_table_for_many_unclosed_runs() {
        let dir = TempDir::new("legacy-own-run");
        let harness = Harness::open(dir.path().join("code"));
        let session = "1d3c0a52-7d2c-4a41-9a39-0d5a6f1f0c11";
        let mut child = Command::new("/bin/sleep").arg("30").stdin(Stdio::null()).spawn().expect("a process of the test's own");
        let token = start_token(child.id()).expect("a start time");
        let mut paths = Vec::new();
        for n in 0..32u64 {
            let id = format!("r{n:016x}");
            let run = dir.path().join("code").join(&id);
            fs::create_dir_all(&run).expect("a run's folder");
            let meta = serde_json::json!({
                "id": id, "folder": "/x", "startedMs": NOW + n,
                "pid": child.id(), "token": if n == 31 { token.as_str() } else { "not-this-pid" }, "mode": "default"
            });
            fs::write(run.join("meta.json"), meta.to_string()).expect("a legacy record");
            let event = if n >= 30 { serde_json::json!({ "session_id": session }).to_string() } else { "{}".to_owned() };
            fs::write(run.join("events.ndjson"), format!("{event}\n")).expect("a spool");
            paths.push(run);
        }
        let before = super::spawns_here();
        let found = harness.own_run_of(session);
        let spawns = super::spawns_here() - before;
        let _ = child.kill();
        let _ = child.wait();
        assert_eq!(spawns, u64::from(!cfg!(target_os = "macos")), "one fresh table (no process at all on macOS), not a probe per run");
        let found = found.expect("a legacy spool names the session");
        assert_eq!((found.id.as_str(), found.running), ("r000000000000001f", true), "newest match wins with a matching PID and start token");

        for run in paths {
            fs::write(run.join("exit"), "0").expect("the run is finished");
        }
        let before = super::spawns_here();
        let found = harness.own_run_of(session).expect("the finished legacy run still owns the session");
        assert_eq!(super::spawns_here() - before, 0, "finished records do not need a process table");
        assert_eq!((found.id.as_str(), found.running), ("r000000000000001f", false));
    }

    // What `ps` prints for a pid, as the token has always been made from it.
    #[cfg(target_os = "macos")]
    fn ps_token(pid: u32) -> String {
        let out = std::process::Command::new("/bin/ps")
            .args(["-o", "lstart=", "-p", &pid.to_string()])
            .env_clear()
            .env("TZ", "UTC")
            .env("LC_ALL", "C")
            .output()
            .expect("ps runs");
        String::from_utf8_lossy(&out.stdout).split_whitespace().collect::<Vec<_>>().join(" ")
    }

    // The kernel read is the Mac's; elsewhere the token still comes from `ps`.
    #[cfg(target_os = "macos")]
    #[test]
    fn a_start_token_is_read_with_no_process_and_equals_what_ps_prints() {
        let mut child = std::process::Command::new("/bin/sleep").arg("30").spawn().expect("a child");
        let before = super::spawns_here();
        let mine = start_token(std::process::id()).expect("this process");
        let theirs = start_token(child.id()).expect("the child");
        let table = super::ProcessTable::read();
        let listed = super::processes();
        assert_eq!(super::spawns_here() - before, 0, "no ps for a token, a table or the processes");
        assert_eq!(mine, ps_token(std::process::id()));
        assert_eq!(theirs, ps_token(child.id()));
        assert_eq!(table.token(child.id()), Some(theirs.as_str()));
        assert!(listed.iter().any(|(pid, parent, started)| *pid == child.id() && *parent == std::process::id() && *started == theirs));
        let pid = child.id();
        let _ = child.kill();
        let _ = child.wait();
        assert_eq!(start_token(pid), None, "a process that is gone has no start time");
    }

    const NOW: u64 = 1_800_000_000_000;

    // A program that says it is Claude Code, signs in or not, and runs: it writes the prompt it was given and its environment into the folder
    // it runs in, prints three events, and ends. With a prompt that says `linger` it keeps going.
    const FAKE: &str = r#"#!/bin/sh
case "$1" in
  --version) echo "9.9.9 (Claude Code)"; exit 0;;
  auth) echo '{"loggedIn":true,"authMethod":"claude.ai","email":"someone@example.com"}'; exit 0;;
esac
prompt=$(cat)
printf '%s' "$prompt" > seen-prompt.txt
printf '%s\n' "$@" > seen-args.txt
env | sed 's/=.*//' | sort > seen-env.txt
echo '{"type":"system","subtype":"init","model":"fake-model","session_id":"1d3c0a52-7d2c-4a41-9a39-0d5a6f1f0c11","permissionMode":"default"}'
echo '{"type":"assistant","message":{"content":[{"type":"text","text":"hello"},{"type":"tool_use","name":"Write","input":{"file_path":"hello.txt"}}]}}'
case "$prompt" in
  *linger*) sleep 60;;
  *stubborn*) trap '' TERM; : > trapped.txt; while :; do sleep 1; done;;
  *leftover*) sleep 300 &;;
  *detached*) perl -MPOSIX -e 'POSIX::setsid(); exec "sleep", $ARGV[0]' "${prompt##* }" & sleep 60;;
  *giant*) head -c 700000 /dev/zero | tr '\0' 'a'; echo;;
esac
echo '{"type":"result","subtype":"success","is_error":false,"result":"done","num_turns":1,"duration_ms":1200}'
"#;

    struct Rig {
        home: TempDir,
        work: TempDir,
        spool: TempDir,
        harness: Harness,
        found: Found,
    }

    impl Rig {
        fn new() -> Self {
            Self::running(FAKE)
        }

        fn running(program: &str) -> Self {
            let home = TempDir::new("code-home");
            home.make_dir(".local/bin");
            home.write(".local/bin/claude", program);
            fs::set_permissions(home.path().join(".local/bin/claude"), fs::Permissions::from_mode(0o755)).expect("executable");
            let work = TempDir::new("code-work");
            let spool = TempDir::new("code-spool");
            // Another test's fork can hold the script's write handle for an instant, so that running it fails as "text file busy": ask again until it runs.
            let mut found = None;
            until("the fake program is found", || {
                found = find_in(home.path(), &[]);
                found.is_some()
            });
            let found = found.expect("found when the wait ended");
            Self { home, work, harness: Harness::open(spool.path().join("code")), spool, found }
        }

        fn start(&self, text: &str) -> Result<String, StartError> {
            self.harness.start(&self.found, self.home.path(), &Start { folder: &self.work.canonical(), text, mode: Mode::Default, resume: None }, NOW, &|| true)
        }
    }

    // The record of an unsteered run names no session; a steered run's names the one it writes, which is what a move finds it by.
    fn name_session(rig: &Rig, id: &str, session: &str) {
        let path = rig.spool.path().join("code").join(id).join("meta.json");
        let mut meta: serde_json::Value = serde_json::from_str(&fs::read_to_string(&path).expect("meta")).expect("json");
        meta["session"] = serde_json::json!(session);
        fs::write(&path, meta.to_string()).expect("meta written");
    }

    fn until(what: &str, mut done: impl FnMut() -> bool) {
        let start = Instant::now();
        while !done() {
            // A ceiling for failure only: it returns as soon as the condition holds.
            assert!(start.elapsed() < Duration::from_secs(120), "{what}");
            thread::sleep(Duration::from_millis(50));
        }
    }

    fn group_alive(pgid: u32) -> bool {
        Command::new("/bin/kill").args(["-s", "0", "--", &format!("-{pgid}")]).stderr(Stdio::null()).status().is_ok_and(|status| status.success())
    }

    fn pid_of(rig: &Rig, id: &str) -> u32 {
        let text = fs::read_to_string(rig.spool.path().join("code").join(id).join("meta.json")).expect("meta");
        serde_json::from_str::<serde_json::Value>(&text).expect("json")["pid"].as_u64().and_then(|pid| u32::try_from(pid).ok()).expect("a pid")
    }

    // Change `host-session-move`: the host's table of what it started answers for a pid of its own run's group or below it, and for no other: not another session's pid, and not a
    // process that is no run's.
    #[cfg(target_os = "macos")]
    #[test]
    fn a_run_owns_its_own_program_and_the_ones_below_it_for_its_own_session_and_nothing_else() {
        let rig = Rig::new();
        let id = rig.start("linger").expect("a run starts");
        let session = "1d3c0a52-7d2c-4a41-9a39-0d5a6f1f0c11";
        let other = "2e4d1b63-8e3d-4b52-8b4a-1e6b7a2a1d22";
        name_session(&rig, &id, session);
        let pid = pid_of(&rig, &id);
        assert_eq!(rig.harness.owns(session, pid), Some(id.clone()), "the run's own program");
        let mut below = Vec::new();
        until("the program has a process below it", || {
            below = super::descendants(pid);
            !below.is_empty()
        });
        assert_eq!(rig.harness.owns(session, below[0].0), Some(id.clone()), "a process below the run's program");
        assert_eq!(rig.harness.owns(other, pid), None, "another session's pid is no claim on this one");
        assert_eq!(rig.harness.owns(other, below[0].0), None, "nor is a process below it");
        assert_eq!(rig.harness.owns(session, std::process::id()), None, "a process that is no run's is not ours");
        assert_eq!(rig.harness.owns(session, 1), None, "nor is init");
        assert_eq!(rig.harness.release(other, pid), Err("not_ours"), "a release for a session the run does not write signals nothing");
        assert!(alive(&rig.harness.meta(&id).expect("meta")), "and the run goes on");
        assert_eq!(rig.harness.stop(&id).ok(), Some(true));
    }

    // Change `host-session-move`: a release asks the run's program to end by itself and ends the group only when the grace passes with the program still there.
    #[cfg(target_os = "macos")]
    #[test]
    fn a_release_asks_the_program_to_end_and_ends_the_group_only_after_the_grace() {
        let session = "1d3c0a52-7d2c-4a41-9a39-0d5a6f1f0c11";
        for (prompt, grace) in [("linger", Duration::from_secs(20)), ("stubborn", Duration::from_millis(300))] {
            let rig = Rig::new();
            let id = rig.start(prompt).expect("a run starts");
            name_session(&rig, &id, session);
            let pid = pid_of(&rig, &id);
            if prompt == "stubborn" {
                // A TERM that lands before the program has ignored it ends it at once, which is not the program that keeps going.
                let trapped = rig.work.path().join("trapped.txt");
                until("the program ignores TERM", || trapped.is_file());
            }
            let began = Instant::now();
            assert_eq!(rig.harness.release_within("2e4d1b63-8e3d-4b52-8b4a-1e6b7a2a1d22", pid, grace), Err("not_ours"));
            assert!(rig.harness.runs().iter().any(|run| run.id == id && run.state.running()), "{prompt}: another session's release signals nothing");
            assert_eq!(rig.harness.release_within(session, pid, grace), Ok(()), "{prompt}");
            until("the run is gone", || !group_alive(pid));
            if prompt == "linger" {
                assert!(began.elapsed() < grace, "a program that ends when asked is not waited out");
            } else {
                assert!(began.elapsed() >= grace, "a program that keeps going is given the whole grace before its group is ended");
            }
        }
    }

    // A session that is carried on lives as long as it is used: a finished run is kept a week from its last line, not from when it began (rule 44).
    #[cfg(target_os = "macos")]
    #[test]
    fn a_finished_run_is_kept_a_week_from_its_last_line_and_not_from_its_start() {
        let rig = Rig::new();
        let id = rig.start("hello").expect("a run starts");
        until("the run ends", || rig.harness.runs().iter().any(|run| run.id == id && run.state == State::Finished(0)));
        let now = crate::code::now_ms();
        // it began ten days ago, as a session carried on every day since does, and wrote just now
        let path = rig.spool.path().join("code").join(&id).join("meta.json");
        let meta = fs::read_to_string(&path)
            .expect("meta")
            .replace(&format!("\"startedMs\":{}", rig.harness.meta(&id).expect("meta").started_ms), &format!("\"startedMs\":{}", now - 10 * 24 * 3600 * 1000));
        fs::write(&path, meta).expect("rewritten");
        rig.harness.prune(now);
        assert!(rig.harness.runs().iter().any(|run| run.id == id), "written to just now, so it is kept");
        rig.harness.prune(now + 8 * 24 * 3600 * 1000);
        assert!(rig.harness.runs().iter().all(|run| run.id != id), "unused for more than a week, so it goes");
    }

    // the fake program needs a trusted folder tree: /tmp is world-writable on Linux, so these run on macOS
    #[cfg(target_os = "macos")]
    #[test]
    fn a_run_streams_its_events_and_ends_with_its_exit() {
        let rig = Rig::new();
        let id = rig.start("write hello.txt please").expect("a run starts");
        until("the run ends", || rig.harness.runs().iter().any(|run| run.id == id && run.state == State::Finished(0)));
        let events = rig.harness.events(&id, 0, 100).expect("its events");
        assert_eq!(events.lines.len(), 3);
        assert_eq!(events.lines.iter().map(|(number, _)| *number).collect::<Vec<_>>(), [1, 2, 3]);
        assert!(!events.more);
        let said: Vec<String> = events.lines.iter().filter_map(|(_, line)| describe(line)).collect();
        assert_eq!(said[0], "started: model fake-model, session 1d3c0a52-7d2c-4a41-9a39-0d5a6f1f0c11, permissions default");
        assert_eq!(said[1], "says: hello\nuses Write: hello.txt");
        assert_eq!(said[2], "finished (success): done; 1 turns, 1s");
        // Reading on from a cursor gives the rest only, and a cursor past the end gives nothing.
        assert_eq!(rig.harness.events(&id, 2, 100).expect("the rest").lines.iter().map(|(number, _)| *number).collect::<Vec<_>>(), [3]);
        assert!(rig.harness.events(&id, 3, 100).expect("none").lines.is_empty());
        assert_eq!(rig.harness.events(&id, 0, 2).expect("two").lines.len(), 2);
        // The prompt arrived on standard input, in the folder the person chose, and is not left in the spool.
        assert_eq!(fs::read_to_string(rig.work.path().join("seen-prompt.txt")).expect("seen"), "write hello.txt please");
        assert!(!rig.spool.path().join("code").join(&id).join("prompt.txt").exists());
        // What the person is shown of how a run began: its first line that says something, as one plain line, and not long (rule 57).
        assert_eq!(rig.harness.first_line(&id).as_deref(), Some("write hello.txt please"));
        let long = rig.start(&format!("\n   {}\nsecond line", "y".repeat(120))).expect("another run starts");
        assert_eq!(rig.harness.first_line(&long).as_deref(), Some("y".repeat(80).as_str()));
        assert_eq!(rig.harness.first_line("r0000000000000000"), None);
    }

    // the fake program needs a trusted folder tree: /tmp is world-writable on Linux, so these run on macOS
    #[cfg(target_os = "macos")]
    #[test]
    fn the_child_gets_the_short_environment_and_no_unsafe_flag() {
        let rig = Rig::new();
        let id = rig.start("hello").expect("a run starts");
        until("the run ends", || rig.harness.runs().iter().any(|run| run.id == id && !run.state.running()));
        let names = fs::read_to_string(rig.work.path().join("seen-env.txt")).expect("its environment");
        let names: Vec<&str> = names.lines().filter(|name| !["PWD", "SHLVL", "_", "OLDPWD"].contains(name)).collect();
        assert_eq!(names, ["HOME", "LANG", "LOGNAME", "NO_COLOR", "PATH", "SHELL", "TERM", "TMPDIR", "USER"]);
        let args = fs::read_to_string(rig.work.path().join("seen-args.txt")).expect("its arguments");
        assert_eq!(
            args.lines().collect::<Vec<_>>(),
            [
                "-p",
                "--output-format",
                "stream-json",
                "--verbose",
                "--setting-sources",
                "user",
                "--strict-mcp-config",
                "--disable-slash-commands",
                "--permission-mode",
                "default"
            ]
        );
    }

    #[test]
    fn nothing_inherited_reaches_the_child() {
        let inherited = |name: &str| {
            match name {
                "CLAUDE_CODE_OAUTH_TOKEN" | "ANTHROPIC_API_KEY" | "ANTHROPIC_BASE_URL" | "ANTHROPIC_AUTH_TOKEN" | "CLAUDE_CODE_MESSAGING_TOKEN" => {
                    Some("secret")
                }
                "USER" => Some("ana"),
                "SHELL" => Some("/bin/bash"),
                "TMPDIR" => Some("bad\nvalue"),
                _ => None,
            }
            .map(String::from)
        };
        let env = child_env("/Users/ana", Path::new("/Users/ana/.local/bin/claude"), &inherited);
        let names: Vec<&str> = env.iter().map(|(name, _)| name.as_str()).collect();
        assert_eq!(names, ["HOME", "LOGNAME", "USER", "PATH", "SHELL", "TMPDIR", "LANG", "TERM", "NO_COLOR"]);
        let value = |wanted: &str| env.iter().find(|(name, _)| name == wanted).map(|(_, value)| value.as_str()).unwrap_or_default();
        assert_eq!(value("SHELL"), "/bin/bash");
        assert_eq!(value("TMPDIR"), "/tmp", "a value with a control character is not taken");
        assert!(value("PATH").starts_with("/Users/ana/.local/bin:/opt/homebrew/bin"));
        assert!(env.iter().all(|(_, value)| value != "secret"));
    }

    #[test]
    fn a_browser_the_host_names_is_passed_on_plain() {
        let named = |name: &str| (name == "BROWSER").then(|| String::from("true"));
        let env = child_env("/home/neko", Path::new("/usr/local/bin/claude"), &named);
        assert_eq!(env.last(), Some(&(String::from("BROWSER"), String::from("true"))));
        let bad = |name: &str| (name == "BROWSER").then(|| String::from("open\nhttps://example.com"));
        assert!(child_env("/home/neko", Path::new("/usr/local/bin/claude"), &bad).iter().all(|(name, _)| name != "BROWSER"));
    }

    // A Claude Code that says it can run only where a token is in its environment, as a gateway's token makes it (measured with the real program:
    // `ANTHROPIC_AUTH_TOKEN` alone is `loggedIn: true`, and nothing at all is `loggedIn: false, authMethod: none`).
    fn gateway_only() -> String {
        FAKE.replace(
            r#"auth) echo '{"loggedIn":true,"authMethod":"claude.ai","email":"someone@example.com"}'; exit 0;;"#,
            r#"auth) if [ -n "$ANTHROPIC_AUTH_TOKEN" ]; then echo '{"loggedIn":true,"authMethod":"oauth_token","email":"someone@example.com"}'; exit 0; fi; echo '{"loggedIn":false,"authMethod":"none"}'; exit 1;;"#,
        )
    }

    const GATEWAY_TOKEN: &str = "gw-token-0123456789abcdef";
    const GATEWAY_URL: &str = "http://127.0.0.1:19999";

    // Every file under `dir`, as text where it is text.
    fn all_text(dir: &Path) -> String {
        let mut text = String::new();
        let mut folders = vec![dir.to_path_buf()];
        while let Some(folder) = folders.pop() {
            for entry in fs::read_dir(&folder).expect("a folder").flatten() {
                let path = entry.path();
                if path.is_dir() {
                    folders.push(path);
                } else if let Ok(read) = fs::read_to_string(&path) {
                    text.push_str(&read);
                }
            }
        }
        text
    }

    // the fake program needs a trusted folder tree: /tmp is world-writable on Linux, so these run on macOS
    #[cfg(target_os = "macos")]
    #[test]
    fn a_run_and_the_readiness_get_the_environment_of_the_persons_own_claude_code() {
        let rig = Rig::running(&gateway_only());
        // With no session of the person's, the program says it cannot run: its answer, not a guess of the host's.
        assert_eq!(super::login(&rig.found, rig.home.path()), Login::SignedOut);
        let session = [
            ("ANTHROPIC_BASE_URL", GATEWAY_URL),
            ("ANTHROPIC_AUTH_TOKEN", GATEWAY_TOKEN),
            ("HTTPS_PROXY", "http://127.0.0.1:3128"),
            ("AWS_PROFILE", "kept-for-other-work"),
            ("OPENAI_API_KEY", "not-claudes"),
            ("SYLO_TOKEN", "not-for-a-run"),
        ];
        crate::claude_env::for_test(&session, || {
            // The same environment decides readiness and the run: the program is a yes, by the same token it will use.
            assert_eq!(super::login(&rig.found, rig.home.path()), Login::SignedIn("oauth_token".into()));
            let id = rig.start("hello").expect("a run starts");
            until("the run ends", || rig.harness.runs().iter().any(|run| run.id == id && !run.state.running()));
            let names = fs::read_to_string(rig.work.path().join("seen-env.txt")).expect("its environment");
            let names: Vec<&str> = names.lines().filter(|name| !["PWD", "SHLVL", "_", "OLDPWD"].contains(name)).collect();
            // All of the session, by any name, as in the person's terminal, and none of Sylo's own (`SYLO_TOKEN`).
            assert_eq!(
                names,
                [
                    "ANTHROPIC_AUTH_TOKEN",
                    "ANTHROPIC_BASE_URL",
                    "AWS_PROFILE",
                    "HOME",
                    "HTTPS_PROXY",
                    "LANG",
                    "LOGNAME",
                    "NO_COLOR",
                    "OPENAI_API_KEY",
                    "PATH",
                    "SHELL",
                    "TERM",
                    "TMPDIR",
                    "USER"
                ]
            );
            // A value is in the child's environment and in nothing the host wrote: not the spool, not the record of the run.
            let written = all_text(&rig.spool.path().join("code"));
            for value in [GATEWAY_TOKEN, GATEWAY_URL, "127.0.0.1:3128"] {
                assert!(!written.contains(value), "{value} reached a file the host wrote");
            }
            // ... and, the token being a secret, in no text the host sends on.
            let mut said = ResultText::new();
            said.read(&format!("it said {GATEWAY_TOKEN} here"));
            assert!(!said.finish().contains(GATEWAY_TOKEN));
        });
        // After the session is gone, the next run has the short list again.
        assert_eq!(super::login(&rig.found, rig.home.path()), Login::SignedOut);
    }

    // A program that counts the times it is asked who is signed in, in a file under its HOME, and says it is signed in by an account (`claude.ai`) or,
    // where `ANTHROPIC_API_KEY` is all it has, by the key.
    fn counting(signed_in_by_account: bool) -> String {
        let answer = if signed_in_by_account {
            r#"echo '{"loggedIn":true,"authMethod":"claude.ai"}'; exit 0"#
        } else {
            r#"if [ -n "$ANTHROPIC_API_KEY" ]; then echo '{"loggedIn":true,"authMethod":"api_key"}'; exit 0; fi; echo '{"loggedIn":false,"authMethod":"none"}'; exit 1"#
        };
        FAKE.replace(
            r#"auth) echo '{"loggedIn":true,"authMethod":"claude.ai","email":"someone@example.com"}'; exit 0;;"#,
            &format!("auth) echo asked >> \"$HOME/asked.txt\"; {answer};;"),
        )
    }

    // The same, signed out unless it is given a token (`ANTHROPIC_AUTH_TOKEN`), by which it is signed in.
    fn counting_token_only() -> String {
        FAKE.replace(
            r#"auth) echo '{"loggedIn":true,"authMethod":"claude.ai","email":"someone@example.com"}'; exit 0;;"#,
            r#"auth) echo asked >> "$HOME/asked.txt"; if [ -n "$ANTHROPIC_AUTH_TOKEN" ]; then echo '{"loggedIn":true,"authMethod":"oauth_token"}'; exit 0; fi; echo '{"loggedIn":false,"authMethod":"none"}'; exit 1;;"#,
        )
    }

    fn asked(rig: &Rig) -> usize {
        fs::read_to_string(rig.home.path().join("asked.txt")).map_or(0, |text| text.lines().count())
    }

    // Claude Code in a terminal asks once before it uses an API key over the person's account and the recommended answer is no; headless it uses the
    // key whenever it is there, at the cost of the key. So the key from the session is left out where the program can run on the account, and passed
    // only where it cannot run without it.
    // the fake program needs a trusted folder tree: /tmp is world-writable on Linux, so these run on macOS
    #[cfg(target_os = "macos")]
    #[test]
    fn an_api_key_from_the_session_never_replaces_the_account_the_program_is_signed_in_with() {
        let session = [("ANTHROPIC_API_KEY", "sk-ant-key-kept-for-sdk-work-0123456789"), ("ANTHROPIC_BASE_URL", GATEWAY_URL)];
        let names =
            |rig: &Rig| -> Vec<String> { super::claude_env(&rig.home.path().to_string_lossy(), &rig.found.path).into_iter().map(|(name, _)| name).collect() };
        let signed_in = Rig::running(&counting(true));
        crate::claude_env::for_test(&session, || {
            let env = names(&signed_in);
            assert!(!env.iter().any(|name| name == "ANTHROPIC_API_KEY"), "the key replaced the subscription: {env:?}");
            assert!(env.iter().any(|name| name == "ANTHROPIC_BASE_URL"), "the rest of the session still passes");
            // A run gets the same, and so does the readiness.
            let id = signed_in.start("hello").expect("a run starts");
            until("the run ends", || signed_in.harness.runs().iter().any(|run| run.id == id && !run.state.running()));
            let seen = fs::read_to_string(signed_in.work.path().join("seen-env.txt")).expect("its environment");
            assert!(!seen.lines().any(|name| name == "ANTHROPIC_API_KEY"));
            // Asked once for all of these, not at every look.
            assert_eq!(asked(&signed_in), 1, "the program was asked again at every look");
            assert_eq!(super::login(&signed_in.found, signed_in.home.path()), Login::SignedIn("claude.ai".into()));
        });
        // The program that cannot run without the key gets it.
        let signed_out = Rig::running(&counting(false));
        crate::claude_env::for_test(&session, || {
            assert!(names(&signed_out).iter().any(|name| name == "ANTHROPIC_API_KEY"), "the program has nothing else to run on");
            assert_eq!(super::login(&signed_out.found, signed_out.home.path()), Login::SignedIn("api_key".into()));
        });
        // Without a key in the session there is nothing to decide, and nothing is asked.
        let none = Rig::running(&counting(true));
        crate::claude_env::for_test(&[("ANTHROPIC_BASE_URL", GATEWAY_URL)], || assert!(!names(&none).is_empty()));
        assert_eq!(asked(&none), 0);
    }

    // A token with no base address beside it is a bearer for Anthropic's own address, which the program uses over the account as it does a key; a token
    // with a base address is the person's gateway (Bison's launchd), which is theirs to have set and always passes.
    // the fake program needs a trusted folder tree: /tmp is world-writable on Linux, so these run on macOS
    #[cfg(target_os = "macos")]
    #[test]
    fn a_token_from_the_session_replaces_the_account_only_where_it_is_no_gateway() {
        const TOKEN: &str = "ANTHROPIC_AUTH_TOKEN";
        let token = ("ANTHROPIC_AUTH_TOKEN", "token-kept-for-another-tool-0123456789");
        let names =
            |rig: &Rig| -> Vec<String> { super::claude_env(&rig.home.path().to_string_lossy(), &rig.found.path).into_iter().map(|(name, _)| name).collect() };
        // Signed in to a subscription and a stray token in the session: the account is used, and the rest of the session still passes.
        let account = Rig::running(&counting(true));
        crate::claude_env::for_test(&[token, ("ANTHROPIC_API_KEY", "sk-ant-key-kept-for-sdk-work-0123456789")], || {
            let env = names(&account);
            assert!(!env.iter().any(|name| name == TOKEN), "the token replaced the subscription: {env:?}");
            assert!(!env.iter().any(|name| name == "ANTHROPIC_API_KEY"), "the key replaced the subscription: {env:?}");
            let id = account.start("hello").expect("a run starts");
            until("the run ends", || account.harness.runs().iter().any(|run| run.id == id && !run.state.running()));
            let seen = fs::read_to_string(account.work.path().join("seen-env.txt")).expect("its environment");
            assert!(!seen.lines().any(|name| name == TOKEN || name == "ANTHROPIC_API_KEY"));
        });
        // A gateway the person set up (a token with its address) is kept, signed in or not, and nothing is asked about it.
        let gateway = Rig::running(&counting(true));
        crate::claude_env::for_test(&[token, ("ANTHROPIC_BASE_URL", GATEWAY_URL)], || {
            let env = names(&gateway);
            assert!(env.iter().any(|name| name == TOKEN), "the gateway's token was dropped: {env:?}");
            assert!(env.iter().any(|name| name == "ANTHROPIC_BASE_URL"));
        });
        assert_eq!(asked(&gateway), 0);
        // Signed out, a lone token is all the program has to run on, and it is passed.
        let bare = Rig::running(&counting_token_only());
        crate::claude_env::for_test(&[token], || {
            assert!(names(&bare).iter().any(|name| name == TOKEN), "the program has nothing else to run on");
        });
    }

    // The choice is kept for the look of one environment and forgotten when the person asks again (Check again), as signing in is what changes it.
    #[cfg(target_os = "macos")]
    #[test]
    fn the_choice_about_the_key_is_asked_once_and_again_after_the_person_asks_again() {
        let rig = Rig::running(&counting(true));
        crate::claude_env::for_test(&[("ANTHROPIC_API_KEY", "sk-ant-key-for-another-look-0123456789")], || {
            let home = rig.home.path().to_string_lossy().into_owned();
            for _ in 0..4 {
                let _ = super::claude_env(&home, &rig.found.path);
            }
            assert_eq!(asked(&rig), 1);
            crate::claude_env::refresh_shell();
            let _ = super::claude_env(&home, &rig.found.path);
            assert_eq!(asked(&rig), 2);
        });
    }

    // The answer is kept for one program in one environment and not for the last look of any: a look of another program in between (the tests, and
    // the devices of a person with more than one, run side by side) never makes the first ask again. It is kept for a time, which the clock decides.
    #[cfg(target_os = "macos")]
    #[test]
    fn the_choice_about_the_key_is_kept_for_each_program_and_for_a_time_and_not_for_the_last_look_alone() {
        let (first, second) = (Rig::running(&counting(true)), Rig::running(&counting(true)));
        crate::claude_env::for_test(&[("ANTHROPIC_API_KEY", "sk-ant-key-for-two-programs-0123456789")], || {
            let look = |rig: &Rig| super::claude_env(&rig.home.path().to_string_lossy(), &rig.found.path);
            let _ = (look(&first), look(&second), look(&first), look(&second));
            assert_eq!((asked(&first), asked(&second)), (1, 1), "a look of the other program took the answer's place");
            // Within the time it is kept however long the wall clock took; after it, asked again.
            crate::claude_env::pass_for_test(super::KEY_CHOICE_KEPT - Duration::from_millis(1));
            let _ = look(&first);
            assert_eq!(asked(&first), 1);
            crate::claude_env::pass_for_test(Duration::from_millis(1));
            let _ = look(&first);
            assert_eq!(asked(&first), 2);
        });
    }

    // A run gets the person's whole session (their settings folder, a gateway, another tool's key, their `PATH`), and nothing of Sylo's own or a parent session's.
    #[cfg(target_os = "macos")]
    #[test]
    fn a_run_gets_the_whole_session_but_nothing_of_sylos_own() {
        let rig = Rig::new();
        crate::claude_env::for_test(
            &[
                ("ANTHROPIC_BASE_URL", GATEWAY_URL),
                ("CLAUDE_CONFIG_DIR", "/elsewhere"),
                ("CODEX_HOME", "/elsewhere-codex"),
                ("NODE_OPTIONS", "--max-old-space-size=4096"),
                ("PATH", "/Users/ana/bin"),
                ("SYLO_LIVE_DEV_TOKEN", "not-for-a-run"),
                ("TAURI_ENV_DEBUG", "1"),
                ("CLAUDECODE", "1"),
                ("CLAUDE_CODE_ENTRYPOINT", "cli"),
            ],
            || {
                let id = rig.start("hello").expect("a run starts");
                until("the run ends", || rig.harness.runs().iter().any(|run| run.id == id && !run.state.running()));
            },
        );
        let names = fs::read_to_string(rig.work.path().join("seen-env.txt")).expect("its environment");
        for name in ["ANTHROPIC_BASE_URL", "CLAUDE_CONFIG_DIR", "CODEX_HOME", "NODE_OPTIONS"] {
            assert!(names.lines().any(|seen| seen == name), "{name} of the person's session did not reach the run");
        }
        for name in ["SYLO_LIVE_DEV_TOKEN", "TAURI_ENV_DEBUG", "CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT"] {
            assert!(!names.lines().any(|seen| seen == name), "{name}");
        }
    }

    #[test]
    fn the_sessions_path_goes_between_the_programs_folder_and_the_systems() {
        assert_eq!(
            super::merge_path("/Users/ana/.local/bin:/opt/homebrew/bin:/usr/bin", "/Users/ana/bin:/opt/homebrew/bin:/Users/ana/.nvm/bin"),
            "/Users/ana/.local/bin:/Users/ana/bin:/opt/homebrew/bin:/Users/ana/.nvm/bin:/usr/bin"
        );
    }

    // A picture or a file in a run's output, or in the message the host wrote for it, is never printed: no byte, and no base64.
    #[test]
    fn describes_no_picture_or_file_bytes_in_a_run_s_lines() {
        let megabyte = "QUJD".repeat(256 * 1024);
        let user = serde_json::json!({"type": "user", "message": {"role": "user", "content": [
            {"type": "image", "source": {"type": "base64", "media_type": "image/png", "data": megabyte}},
            {"type": "document", "source": {"type": "base64", "media_type": "application/pdf", "data": megabyte}},
            {"type": "text", "text": "[attached file: notes.txt]\nsecret words of the file"},
            {"type": "text", "text": "look at these"}
        ]}});
        let said = describe(&user.to_string());
        assert_eq!(said, None, "the host's own message to the program says nothing in a run's lines: {said:?}");
        // A tool that returned a picture says what it returned in words, not in bytes.
        let returned = serde_json::json!({"type": "user", "message": {"content": [{"type": "tool_result", "tool_use_id": "t1", "content": [
            {"type": "image", "source": {"type": "base64", "media_type": "image/png", "data": megabyte}}
        ]}]}});
        let said = describe(&returned.to_string()).unwrap_or_default();
        assert!(said.len() < 300 && !said.contains("QUJD"), "{said:?}");
        // And a tool result that is the base64 itself is cut, as any long result is.
        let text = serde_json::json!({"type": "user", "message": {"content": [{"type": "tool_result", "tool_use_id": "t1", "content": megabyte}]}});
        let said = describe(&text.to_string()).expect("a line");
        assert!(said.len() < 400, "{}", said.len());
        // The program echoing the message back with its blocks, as a stream can, says nothing of them either.
        let echoed = serde_json::json!({"type": "assistant", "message": {"content": [
            {"type": "image", "source": {"type": "base64", "media_type": "image/png", "data": megabyte}},
            {"type": "text", "text": "I see a cat"}
        ]}});
        let said = describe(&echoed.to_string()).expect("a line");
        assert_eq!(said, "says: I see a cat");
    }

    // The program's answer to the host's own request for a mode or a model is what the run is set to now (rule 45); no other answer says anything.
    #[test]
    fn describes_the_programs_answer_to_a_mode_or_model_request_as_what_the_run_is_now_set_to() {
        let answer = |id: &str, subtype: &str| format!(r#"{{"type":"control_response","response":{{"subtype":"{subtype}","request_id":"{id}"}}}}"#);
        assert_eq!(describe(&answer("sylo-mode:acceptEdits:00ff00ff00ff00ff", "success")).as_deref(), Some("now: permissions acceptEdits"));
        assert_eq!(describe(&answer("sylo-mode:default:00ff00ff00ff00ff", "success")).as_deref(), Some("now: permissions default"));
        assert_eq!(describe(&answer("sylo-model:opus[1m]:00ff00ff00ff00ff", "success")).as_deref(), Some("now: model opus[1m]"));
        // An error says nothing: the run is as it was. Nor does an answer to any other request, a name that is no mode or model, or the mode that asks nothing.
        assert_eq!(describe(&answer("sylo-mode:acceptEdits:00ff00ff00ff00ff", "error")), None);
        assert_eq!(describe(&answer("sylo_models", "success")), None);
        assert_eq!(describe(&answer("seen", "success")), None);
        assert_eq!(describe(&answer("sylo-mode:bypassPermissions:00ff00ff00ff00ff", "success")), None);
        assert_eq!(describe(&answer("sylo-mode:rm -rf:00ff00ff00ff00ff", "success")), None);
        assert_eq!(describe(&answer("sylo-model:--bad:00ff00ff00ff00ff", "success")), None);
    }

    // The lines the program itself printed when it was run signed out, trimmed of the fields the host never reads.
    #[test]
    fn describes_the_lines_a_real_program_prints_when_signed_out() {
        let init = r#"{"type":"system","subtype":"init","cwd":"/tmp/x","session_id":"00000000-0000-4000-8000-000000000001","model":"claude-opus-5-5","permissionMode":"default","apiKeySource":"none"}"#;
        let said = r#"{"type":"assistant","message":{"role":"assistant","model":"<synthetic>","content":[{"type":"text","text":"Not logged in \u00b7 Please run /login"}]},"error":"authentication_failed"}"#;
        let result = r#"{"type":"result","subtype":"success","is_error":true,"num_turns":1,"duration_ms":531,"result":"Not logged in \u00b7 Please run /login","permission_denials":[]}"#;
        assert_eq!(describe(init).as_deref(), Some("started: model claude-opus-5-5, session 00000000-0000-4000-8000-000000000001, permissions default"));
        assert_eq!(describe(said).as_deref(), Some("says: Not logged in \u{b7} Please run /login"));
        assert_eq!(describe(result).as_deref(), Some("finished (success, error): Not logged in \u{b7} Please run /login; 1 turns, 0s"));
    }

    #[test]
    fn no_mode_skips_the_programs_own_permissions() {
        for mode in [Mode::Default, Mode::AcceptEdits] {
            let all = arguments(&Start { folder: "/x", text: "t", mode, resume: Some("1d3c0a52-7d2c-4a41-9a39-0d5a6f1f0c11") }).join(" ");
            for forbidden in [
                "dangerously",
                "bypass",
                "dontAsk",
                "auto",
                "plan",
                "--allowedTools",
                "--add-dir",
                "--settings",
                "--mcp-config",
                "--append-system-prompt",
                "--model",
            ] {
                assert!(!all.contains(forbidden), "{forbidden} in {all}");
            }
            assert!(all.ends_with("--resume 1d3c0a52-7d2c-4a41-9a39-0d5a6f1f0c11 --fork-session"));
        }
        // `bypassPermissions` is the one mode that asks nothing, and it is named only by its own word; the program's other words for a looser
        // mode are not modes (rule 43).
        for refused in ["dontAsk", "auto", "plan", "dangerously-skip-permissions", "bypass", ""] {
            assert_eq!(Mode::of(refused), None, "{refused}");
        }
        assert_eq!(Mode::of("bypassPermissions"), Some(Mode::Bypass));
    }

    // The mode that asks nothing is passed only for itself, as the program's own `--permission-mode` word, and with no flag besides: the
    // closed list of arguments does not grow, and no `--dangerously-skip-permissions` or `--allow-dangerously-skip-permissions` is passed.
    #[test]
    fn the_mode_that_asks_nothing_is_one_word_of_the_same_closed_list() {
        let args = |mode| arguments(&Start { folder: "/x", text: "t", mode, resume: None });
        let asked = args(Mode::Default);
        let unasked = args(Mode::Bypass);
        assert_eq!(asked.len(), unasked.len());
        assert_eq!(asked[..asked.len() - 1], unasked[..unasked.len() - 1]);
        assert_eq!(unasked.last().map(String::as_str), Some("bypassPermissions"));
        assert!(!unasked.iter().any(|argument| argument.contains("dangerously") || argument.contains("skip")));
        for other in [Mode::Default, Mode::AcceptEdits] {
            assert!(!args(other).iter().any(|argument| argument.contains("bypass")));
        }
    }

    #[test]
    fn the_mode_that_asks_nothing_is_claude_codes_alone() {
        assert!(Mode::Bypass.fits("claude"));
        assert!(!Mode::Bypass.fits("codex"));
        assert!(Mode::Default.fits("codex") && Mode::AcceptEdits.fits("codex"));
    }

    // The mode is always named, so none from the person's settings or the folder's stands in for it; the folder's own settings, MCP servers and
    // skills are not read, as a cloned repository can carry hooks and an environment in all three.
    #[test]
    fn the_arguments_name_the_mode_and_read_none_of_the_folders_own_settings() {
        let args = |mode| arguments(&Start { folder: "/x", text: "t", mode, resume: None });
        let fixed = [
            "-p",
            "--output-format",
            "stream-json",
            "--verbose",
            "--setting-sources",
            "user",
            "--strict-mcp-config",
            "--disable-slash-commands",
            "--permission-mode",
        ];
        assert_eq!(args(Mode::Default), [fixed.as_slice(), &["default"]].concat());
        assert_eq!(args(Mode::AcceptEdits), [fixed.as_slice(), &["acceptEdits"]].concat());
    }

    // the fake program needs a trusted folder tree: /tmp is world-writable on Linux, so these run on macOS
    #[cfg(target_os = "macos")]
    #[test]
    fn a_run_outlives_the_harness_that_started_it() {
        let rig = Rig::new();
        let id = rig.start("linger").expect("a run starts");
        until("it has said something", || rig.harness.events(&id, 0, 10).is_ok_and(|events| events.lines.len() == 2));
        // A new harness over the same folder, as a restarted app has, finds the run going and reads what it spooled.
        let again = Harness::open(rig.spool.path().join("code"));
        assert_eq!(again.runs().iter().map(|run| (run.id.as_str(), run.state)).collect::<Vec<_>>(), [(id.as_str(), State::Running)]);
        assert_eq!(again.events(&id, 0, 10).expect("events").lines.len(), 2);
        assert!(again.stop(&id).expect("known"), "and stops it");
        assert_eq!(again.runs()[0].state, State::Stopped);
    }

    // the fake program needs a trusted folder tree: /tmp is world-writable on Linux, so these run on macOS
    #[cfg(target_os = "macos")]
    #[test]
    fn stopping_ends_the_whole_group_and_nothing_else() {
        let rig = Rig::new();
        let bystander = Command::new("/bin/sleep").arg("30").stdin(Stdio::null()).spawn();
        let mut bystander = bystander.expect("a process of the test's own");
        let id = rig.start("linger").expect("a run starts");
        let pgid = pid_of(&rig, &id);
        until("it is going", || rig.harness.events(&id, 0, 10).is_ok_and(|events| events.lines.len() == 2));
        assert!(group_alive(pgid));
        assert_eq!(rig.harness.stop(&id), Ok(true));
        assert!(!group_alive(pgid), "the program and what it started are gone");
        assert_eq!(rig.harness.stop(&id), Ok(false), "a run that is over is not stopped again");
        assert!(bystander.try_wait().expect("polled").is_none(), "a process the host did not start is not touched");
        let _ = bystander.kill();
        let _ = bystander.wait();
    }

    #[test]
    fn a_run_that_ends_between_the_two_looks_is_finished_and_not_lost() {
        let spool = TempDir::new("code-spool");
        let harness = Harness::open(spool.path().join("code"));
        let id = "r0123456789abcdef";
        let dir = spool.path().join("code").join(id);
        fs::create_dir_all(&dir).expect("a run's folder");
        let meta = Meta { id: id.into(), session: None, folder: "/x".into(), started_ms: NOW, pid: 4242, token: "Mon Jan  1 00:00:00 2001".into() };
        // The program writes its exit and ends after the first look for the file and before the look at whether it is running.
        let ends = |_: &Meta| {
            fs::write(dir.join("exit"), "0\n").expect("the exit");
            false
        };
        assert_eq!(harness.state_by(id, &meta, ends), State::Finished(0));
        fs::remove_file(dir.join("exit")).expect("an exit to remove");
        assert_eq!(harness.state_by(id, &meta, |_| false), State::Lost, "a run that ended with no result is still lost");
    }

    // macOS prints `?E` for a process in the last moments of its exit: it still has its pid and has already left its group, so a Stop that waited for
    // the group to be gone returned while `ps` still found the run going, and the run read Running right after it was stopped.
    #[test]
    fn a_process_that_is_over_or_exiting_is_not_a_run_that_goes() {
        for over_states in ["Z", "Z+", "?E", "E", "SE"] {
            assert!(super::over(over_states), "{over_states} is over");
        }
        for going in ["S", "Ss", "R+", "S<s", "U", "Ss+", "T", "I"] {
            assert!(!super::over(going), "{going} goes");
        }
    }

    #[test]
    fn a_run_spool_feeds_the_readiness_word_as_it_grows() {
        use crate::code::readiness::{Facts, Feeds, Signals, Word};

        let dir = TempDir::new("feed-readiness");
        let harness = Harness::open(dir.path().join("code"));
        let id = "r0123456789abcdef";
        let run = dir.path().join("code").join(id);
        fs::create_dir_all(&run).expect("a run's folder");
        let started = NOW;
        fs::write(
            run.join("meta.json"),
            serde_json::json!({"id": id, "folder": "/x", "startedMs": started, "pid": 4_000_000, "token": "x", "mode": "default"}).to_string(),
        )
        .expect("a record");
        fs::write(run.join("events.ndjson"), "").expect("a spool");
        let signals = Signals::new(None);
        let word = || signals.shown(Facts { remote_off: false, needs_access: false }, NOW / 1000).word;
        // Nothing is fed until a reader is given.
        harness.feed_readiness(&harness.runs(), NOW);
        harness.watch_readiness(Feeds::new(std::sync::Arc::clone(&signals), dir.path().to_path_buf()));
        fs::write(run.join("events.ndjson"), "{\"type\":\"rate_limit_event\",\"rate_limit_info\":{\"status\":\"rejected\"}}\n").expect("a line");
        harness.feed_readiness(&harness.runs(), NOW + 1000);
        assert_eq!(word(), Word::Limit);
    }

    // the fake program needs a trusted folder tree: /tmp is world-writable on Linux, so these run on macOS
    #[cfg(target_os = "macos")]
    #[test]
    fn a_pid_that_was_reused_is_not_the_run_and_is_not_signalled() {
        let rig = Rig::new();
        let mut stranger = Command::new("/bin/sleep").arg("30").stdin(Stdio::null()).spawn().expect("a process of the test's own");
        let id = "r0123456789abcdef";
        let dir = rig.spool.path().join("code").join(id);
        fs::create_dir_all(&dir).expect("a run's folder");
        fs::write(dir.join("events.ndjson"), "").expect("a spool");
        // A record whose pid is a live process's but whose start time is not.
        let meta =
            serde_json::json!({"id": id, "folder": "/x", "startedMs": NOW, "pid": stranger.id(), "token": "Mon Jan  1 00:00:00 2001", "mode": "default"});
        fs::write(dir.join("meta.json"), meta.to_string()).expect("a record");
        assert_eq!(rig.harness.runs()[0].state, State::Lost);
        assert_eq!(rig.harness.stop(id), Ok(false));
        assert_eq!(rig.harness.stop_all(false), 0);
        assert!(stranger.try_wait().expect("polled").is_none(), "it was never signalled");
        // With its true start time it would be the run.
        let genuine = Meta {
            id: id.into(),
            session: None,
            folder: "/x".into(),
            started_ms: NOW,
            pid: stranger.id(),
            token: start_token(stranger.id()).expect("a start time"),
        };
        assert!(alive(&genuine));
        let _ = stranger.kill();
        let _ = stranger.wait();
    }

    // the fake program needs a trusted folder tree: /tmp is world-writable on Linux, so these run on macOS
    #[cfg(target_os = "macos")]
    #[test]
    fn no_id_names_a_path() {
        let rig = Rig::new();
        for id in ["", "..", "../x", "r", "R0123456789abcdef", "r0123456789abcde", "r0123456789abcdeg", "r0123456789abcdef/x", "meta.json"] {
            assert_eq!(rig.harness.stop(id), Err(Missing), "{id}");
            assert!(rig.harness.events(id, 0, 10).is_err(), "{id}");
        }
    }

    // Nothing but the person ends a run (rule 44): not how many there are, how long a run has gone on, nor how much it has spooled. The runs here
    // are ones no one steers, which the host once ended for age and size; the steered counterparts are in `code::steer`.
    // the fake program needs a trusted folder tree: /tmp is world-writable on Linux, so these run on macOS
    #[cfg(target_os = "macos")]
    #[test]
    fn no_run_is_ended_for_how_many_there_are_how_long_it_has_gone_on_or_how_much_it_spooled() {
        const DAY: u64 = 24 * 60 * 60 * 1000;
        let rig = Rig::new();
        let ids: Vec<String> = (0..9).map(|_| rig.start("linger").expect("a ninth run starts as the first did")).collect();
        let running = |rig: &Rig| rig.harness.runs().iter().filter(|run| run.state.running()).count();
        assert_eq!(running(&rig), 9, "a start never ends another run");
        let spool = rig.harness.run_dir(&ids[0]).expect("its folder").join("events.ndjson");
        fs::OpenOptions::new().append(true).open(&spool).expect("spool").set_len(9 * 64 * 1024 * 1024).expect("grown");
        let later = rig.harness.start(
            &rig.found,
            rig.home.path(),
            &Start { folder: &rig.work.canonical(), text: "linger", mode: Mode::Default, resume: None },
            NOW + DAY,
            &|| true,
        );
        assert!(later.is_ok(), "a start a day later, which looked at every run's age and size, still starts");
        assert_eq!(running(&rig), 10, "past two hours and past 64 MiB, every run still goes");
        assert_eq!(rig.harness.stop(&ids[0]), Ok(true), "the person's stop ends the one");
        assert_eq!(rig.harness.stop_all(false), 9, "and Pause, or an unlink, the rest");
        assert_eq!(running(&rig), 0);
    }

    // the fake program needs a trusted folder tree: /tmp is world-writable on Linux, so these run on macOS
    #[cfg(target_os = "macos")]
    #[test]
    fn a_folder_that_is_not_one_starts_nothing() {
        let rig = Rig::new();
        let missing = format!("{}/not-here", rig.work.canonical());
        let start = Start { folder: &missing, text: "hello", mode: Mode::Default, resume: None };
        assert_eq!(rig.harness.start(&rig.found, rig.home.path(), &start, NOW, &|| true), Err(StartError::NotFound));
        assert!(rig.harness.runs().is_empty());
    }

    // the fake program needs a trusted folder tree: /tmp is world-writable on Linux, so these run on macOS
    #[cfg(target_os = "macos")]
    #[test]
    fn only_a_claude_the_person_owns_and_nobody_else_can_write_is_found() {
        let rig = Rig::new();
        let claude: PathBuf = rig.home.path().join(".local/bin/claude");
        for mode in [0o775, 0o757] {
            fs::set_permissions(&claude, fs::Permissions::from_mode(mode)).expect("mode");
            assert!(find_in(rig.home.path(), &[]).is_none(), "{mode:o}");
        }
        fs::set_permissions(&claude, fs::Permissions::from_mode(0o644)).expect("mode");
        assert!(find_in(rig.home.path(), &[]).is_none(), "not executable");
        fs::write(&claude, "#!/bin/sh\necho 'something else 1.0'\n").expect("another program");
        fs::set_permissions(&claude, fs::Permissions::from_mode(0o755)).expect("mode");
        assert!(find_in(rig.home.path(), &[]).is_none(), "a program that does not say it is Claude Code");
        fs::write(&claude, FAKE).expect("the fake again");
        assert_eq!(find_in(rig.home.path(), &[]).map(|found| found.version), Some(String::from("9.9.9")));
    }

    // the fake program needs a trusted folder tree: /tmp is world-writable on Linux, so these run on macOS
    #[cfg(target_os = "macos")]
    #[test]
    fn the_system_search_never_takes_a_claude_from_the_home_folder() {
        let rig = Rig::new();
        assert!(find_in(rig.home.path(), &[]).is_some(), "the person's own search finds the one in ~/.local/bin");
        let home = fs::canonicalize(rig.home.path()).expect("the home folder");
        assert!(super::find_system_claude(rig.home.path()).is_none_or(|found| !found.path.starts_with(&home)), "the box's search passes over it");
    }

    // the fake program needs a trusted folder tree: /tmp is world-writable on Linux, so these run on macOS
    #[cfg(target_os = "macos")]
    #[test]
    fn the_sign_in_is_a_yes_or_no_and_the_account_is_never_read() {
        assert_eq!(
            parse_login(r#"{"loggedIn": true, "authMethod": "claude.ai", "email": "a@example.com", "orgName": "Org"}"#),
            Login::SignedIn("claude.ai".into())
        );
        assert_eq!(parse_login(r#"{"loggedIn": true, "authMethod": "x y\n"}"#), Login::SignedIn("unknown".into()));
        assert_eq!(parse_login(r#"{"loggedIn": false, "authMethod": "none"}"#), Login::SignedOut);
        for other in ["", "not json", "[]", r#"{"loggedIn": "yes"}"#, r#"{}"#] {
            assert_eq!(parse_login(other), Login::Unknown, "{other}");
        }
        let rig = Rig::new();
        assert_eq!(super::login(&rig.found, rig.home.path()), Login::SignedIn("claude.ai".into()));
    }

    // Claude Code signed out prints its JSON and ends with a code of 1: what it said is read all the same, while any other call that fails gives nothing.
    #[test]
    fn a_status_is_read_whatever_its_exit() {
        let mut status = Command::new("/bin/sh");
        status.args(["-c", r#"echo '{"loggedIn": false, "authMethod": "none"}'; exit 1"#]);
        let (printed, success) = super::capture_output(&mut status, Duration::from_secs(10)).expect("it ran");
        assert!(!success);
        assert_eq!(super::parse_login(&printed), Login::SignedOut);
        let mut other = Command::new("/bin/sh");
        other.args(["-c", "echo 1.0.0; exit 1"]);
        assert_eq!(super::capture(&mut other, Duration::from_secs(10)), None);
    }

    #[test]
    fn events_are_described_in_short_words() {
        let user = r#"{"type":"user","message":{"content":[{"type":"tool_result","content":[{"type":"text","text":"a.txt\nb.txt"}],"is_error":false}]}}"#;
        assert_eq!(describe(user).as_deref(), Some("tool returned: a.txt b.txt"));
        let failed = r#"{"type":"user","message":{"content":[{"type":"tool_result","content":"no","is_error":true}]}}"#;
        assert_eq!(describe(failed).as_deref(), Some("tool failed: no"));
        let denied = r#"{"type":"result","subtype":"success","is_error":false,"result":"could not","num_turns":2,"duration_ms":4000,"permission_denials":[{"tool_name":"Write"}]}"#;
        assert_eq!(describe(denied).as_deref(), Some("finished (success): could not; 2 turns, 4s; not allowed without someone to ask: Write"));
        for silent in [
            "",
            "not json",
            "[]",
            r#"{"type":"rate_limit_event"}"#,
            r#"{"type":"system","subtype":"hook_started"}"#,
            r#"{"type":"assistant","message":{"content":[{"type":"thinking"}]}}"#,
        ] {
            assert_eq!(describe(silent), None, "{silent}");
        }
        let long = format!(r#"{{"type":"assistant","message":{{"content":[{{"type":"text","text":"{}"}}]}}}}"#, "word ".repeat(2000));
        assert!(describe(&long).is_some_and(|said| said.chars().count() <= 6 + super::PROSE + 1 && said.ends_with('…')));
    }

    // the fake program needs a trusted folder tree: /tmp is world-writable on Linux, so these run on macOS
    #[cfg(target_os = "macos")]
    #[test]
    fn a_run_that_ignores_the_ask_to_end_is_ended_with_everything_it_started() {
        let rig = Rig::new();
        let id = rig.start("stubborn").expect("a run starts");
        until("it has said something", || rig.harness.events(&id, 0, 10).is_ok_and(|events| events.lines.len() == 2));
        let pid = pid_of(&rig, &id);
        assert!(rig.harness.stop(&id).expect("known"));
        assert!(!group_alive(pid), "no process of the group is left");
        assert_eq!(rig.harness.runs()[0].state, State::Stopped);
    }

    // the fake program needs a trusted folder tree: /tmp is world-writable on Linux, so these run on macOS
    #[cfg(target_os = "macos")]
    #[test]
    fn a_session_is_carried_on_only_from_a_run_of_this_host_in_this_folder_that_has_ended() {
        let rig = Rig::new();
        let session = "1d3c0a52-7d2c-4a41-9a39-0d5a6f1f0c11";
        let carry = |folder: &str, session: &str| {
            rig.harness.start(&rig.found, rig.home.path(), &Start { folder, text: "again", mode: Mode::Default, resume: Some(session) }, NOW, &|| true)
        };
        let folder = rig.work.canonical();
        // Nothing run yet: a session id the model names is none of ours, whoever's it is.
        assert_eq!(carry(&folder, session), Err(StartError::NotFound));
        let id = rig.start("linger").expect("a run starts");
        until("it has said something", || rig.harness.events(&id, 0, 10).is_ok_and(|events| !events.lines.is_empty()));
        assert_eq!(carry(&folder, session), Err(StartError::NotFound), "its run is going still");
        assert!(rig.harness.stop(&id).expect("known"));
        let other = TempDir::new("code-other");
        assert_eq!(carry(&other.canonical(), session), Err(StartError::NotFound), "another folder");
        assert_eq!(carry(&folder, "00000000-0000-4000-8000-000000000009"), Err(StartError::NotFound), "another session");
        let again = carry(&folder, session).expect("the ended run's session");
        until("the run ends", || rig.harness.runs().iter().any(|run| run.id == again && !run.state.running()));
        let args = fs::read_to_string(rig.work.path().join("seen-args.txt")).expect("its arguments");
        assert!(args.contains(&format!("--resume\n{session}\n--fork-session")), "{args}");
    }

    // the fake program needs a trusted folder tree: /tmp is world-writable on Linux, so these run on macOS
    #[cfg(target_os = "macos")]
    #[test]
    fn a_session_of_the_persons_own_is_forked_only_as_the_caller_checked_it_and_never_by_a_plain_resume() {
        use crate::code::{Steerable, sessions::Resumable};
        let rig = Rig::new();
        let session = "1d3c0a52-7d2c-4a41-9a39-0d5a6f1f0c11";
        let folder = rig.work.canonical();
        let checked =
            Resumable { session: session.to_owned(), folder: folder.clone(), name: String::from("fix the build"), live: false, cut: None, config: None };
        let steer = Steerable { model: None, gate: None, codex: None, reserved: None, attached: &[] };
        let go = |folder: &str, session: &str, forked: &Resumable| {
            rig.harness.start_forked(
                &rig.found,
                rig.home.path(),
                &Start { folder, text: "again", mode: Mode::Default, resume: Some(session) },
                &steer,
                forked,
                NOW,
                &|| true,
            )
        };
        // Without the caller's check a session that is none of this host's own runs is none we carry on, whoever's it is.
        assert_eq!(
            rig.harness.start_steerable(
                &rig.found,
                rig.home.path(),
                &Start { folder: &folder, text: "again", mode: Mode::Default, resume: Some(session) },
                &steer,
                NOW,
                &|| true
            ),
            Err(StartError::NotFound)
        );
        // The check is for one session in one folder: another session, another folder and a run of Codex are none.
        assert_eq!(go(&folder, "00000000-0000-4000-8000-000000000009", &checked), Err(StartError::NotFound), "another session");
        let other = TempDir::new("code-other");
        assert_eq!(go(&other.canonical(), session, &checked), Err(StartError::NotFound), "another folder");
        let codex = Steerable { codex: Some(crate::code::CodexLaunch { model: None }), ..steer };
        let as_codex = rig.harness.start_forked(
            &rig.found,
            rig.home.path(),
            &Start { folder: &folder, text: "again", mode: Mode::Default, resume: Some(session) },
            &codex,
            &checked,
            NOW,
            &|| true,
        );
        assert_eq!(as_codex, Err(StartError::NotFound), "a copy is a run of Claude Code");
        let again = go(&folder, session, &checked).expect("the checked session is copied");
        // a run of its own (the session is not one of ours to continue in place), which waits for words: it is ended
        assert_eq!(rig.harness.runs().iter().map(|run| (run.id.as_str(), run.folder.as_str())).collect::<Vec<_>>(), [(again.as_str(), folder.as_str())]);
        assert!(rig.harness.stop(&again).expect("known"));
    }

    // the fake program needs a trusted folder tree: /tmp is world-writable on Linux, so these run on macOS
    #[cfg(target_os = "macos")]
    #[test]
    fn a_session_is_resumed_in_place_only_as_the_caller_checked_it_and_never_while_it_runs_and_a_copy_is_cut() {
        use crate::code::{Steerable, sessions::Resumable};
        let rig = Rig::running(FAKE_ARGS);
        let session = "1d3c0a52-7d2c-4a41-9a39-0d5a6f1f0c11";
        let cut = "00000000-0000-4000-8000-0000000000a1";
        let folder = rig.work.canonical();
        let checked = |live: bool, cut: Option<&str>| Resumable {
            session: session.to_owned(),
            folder: folder.clone(),
            name: String::from("n"),
            live,
            cut: cut.map(str::to_owned),
            config: None,
        };
        let steer = Steerable { model: None, gate: None, codex: None, reserved: None, attached: &[] };
        fn start<'a>(folder: &'a str, session: &'a str) -> Start<'a> {
            Start { folder, text: "again", mode: Mode::Default, resume: Some(session) }
        }
        let resume = |start: &Start<'_>, checked: &Resumable, steer: &Steerable<'_>| {
            rig.harness.start_resumed(&rig.found, rig.home.path(), start, steer, checked, NOW, &|| true)
        };
        // a session that runs, another session, another folder and a run of Codex are none we carry on as itself
        assert_eq!(resume(&start(&folder, session), &checked(true, None), &steer), Err(StartError::NotFound), "it runs");
        assert_eq!(
            resume(&start(&folder, "00000000-0000-4000-8000-000000000009"), &checked(false, None), &steer),
            Err(StartError::NotFound),
            "another session"
        );
        let other = TempDir::new("code-other");
        assert_eq!(resume(&start(&other.canonical(), session), &checked(false, None), &steer), Err(StartError::NotFound), "another folder");
        let codex = Steerable { codex: Some(crate::code::CodexLaunch { model: None }), ..steer };
        assert_eq!(resume(&start(&folder, session), &checked(false, None), &codex), Err(StartError::NotFound), "Codex");
        let again = resume(&start(&folder, session), &checked(false, Some(cut)), &steer).expect("the ended session is resumed");
        let args = until_args(&rig);
        assert!(args.contains(&format!("--resume\n{session}")) && !args.contains("--fork-session") && !args.contains("--resume-session-at"), "{args}");
        assert!(rig.harness.stop(&again).expect("known"));
        // a copy of a running session is cut where the host read it
        let rig = Rig::running(FAKE_ARGS);
        let folder = rig.work.canonical();
        let copy = rig
            .harness
            .start_forked(
                &rig.found,
                rig.home.path(),
                &start(&folder, session),
                &steer,
                &Resumable { folder: folder.clone(), ..checked(true, Some(cut)) },
                NOW,
                &|| true,
            )
            .expect("a copy");
        let args = until_args(&rig);
        assert!(args.contains(&format!("--resume\n{session}\n--fork-session")) && args.contains(&format!("--resume-session-at\n{cut}")), "{args}");
        assert!(rig.harness.stop(&copy).expect("known"));
    }

    // One request is never two runs: a call whose key a start holds waits for it and is answered from the run it made, and a start that failed lets the next go.
    // the fake program needs a trusted folder tree: /tmp is world-writable on Linux, so this runs on macOS
    #[cfg(target_os = "macos")]
    #[test]
    fn a_second_call_with_a_key_waits_for_the_first_start_and_is_answered_from_its_run() {
        let rig = Rig::new();
        fs::create_dir_all(rig.harness.runs_dir()).expect("the host's folder");
        let first = match rig.harness.enter_key("start-key-1", "digest", NOW, &|| false).expect("no wait") {
            Ok(flight) => flight,
            Err(_) => panic!("a new key goes"),
        };
        thread::scope(|scope| {
            let second = scope.spawn(|| rig.harness.enter_key("start-key-1", "digest", NOW, &|| false));
            let other = scope.spawn(|| rig.harness.enter_key("start-key-2", "digest", NOW, &|| false));
            assert!(matches!(other.join().expect("joined"), Some(Ok(_))), "another key does not wait");
            thread::sleep(Duration::from_millis(150));
            assert!(!second.is_finished(), "the second call waits for the first start");
            rig.harness.remember_key("start-key-1", "digest", "r0123456789abcdef", NOW).expect("kept");
            drop(first);
            assert_eq!(second.join().expect("joined").expect("no timeout").err(), Some(super::Keyed::Run(String::from("r0123456789abcdef"))));
        });
        // other arguments under the key are refused, not run
        assert_eq!(rig.harness.enter_key("start-key-1", "another", NOW, &|| false).expect("held").err(), Some(super::Keyed::Other));
        // a start that failed leaves nothing: the key goes again
        let failed = rig.harness.enter_key("start-key-3", "digest", NOW, &|| false).expect("goes");
        drop(failed);
        assert!(matches!(rig.harness.enter_key("start-key-3", "digest", NOW, &|| false), Some(Ok(_))));
    }

    // A call that waits for another's start gives up when its own call must end (its deadline or a cancel), not after the first start's long wait.
    // the fake program needs a trusted folder tree: /tmp is world-writable on Linux, so this runs on macOS
    #[cfg(target_os = "macos")]
    #[test]
    fn a_waiter_for_a_key_honours_its_own_stop() {
        let rig = Rig::new();
        fs::create_dir_all(rig.harness.runs_dir()).expect("the host's folder");
        let _first = rig.harness.enter_key("start-key-9", "digest", NOW, &|| false).expect("no wait");
        let began = Instant::now();
        let stopped = std::sync::atomic::AtomicBool::new(false);
        thread::scope(|scope| {
            let waiter = scope.spawn(|| rig.harness.enter_key("start-key-9", "digest", NOW, &|| stopped.load(std::sync::atomic::Ordering::SeqCst)));
            thread::sleep(Duration::from_millis(250));
            assert!(!waiter.is_finished(), "it waits while nothing says stop");
            stopped.store(true, std::sync::atomic::Ordering::SeqCst);
            assert!(waiter.join().expect("joined").is_none(), "a stopped waiter starts nothing");
        });
        assert!(began.elapsed() < Duration::from_secs(5), "it did not wait out the first start's time");
    }

    // Rule 124: a session another process holds the writer lease of is never started in place, whatever the checks said; one that is free is started holding it, and a new
    // session is made under an id this host chose, held the same way.
    #[cfg(target_os = "macos")]
    #[test]
    fn lease_blocks_second_resume_and_a_started_program_holds_it() {
        use crate::code::shared::{self, lease};
        use crate::code::{Steerable, sessions::Resumable};
        let rig = Rig::running(FAKE_ARGS);
        let session = "1d3c0a52-7d2c-4a41-9a39-0d5a6f1f0c11";
        let folder = rig.work.canonical();
        let checked = Resumable { session: session.to_owned(), folder: folder.clone(), name: String::from("n"), live: false, cut: None, config: None };
        let steer = Steerable { model: None, gate: None, codex: None, reserved: None, attached: &[] };
        let start = Start { folder: &folder, text: "again", mode: Mode::Default, resume: Some(session) };
        let resume = || rig.harness.start_resumed(&rig.found, rig.home.path(), &start, &steer, &checked, NOW, &|| true);
        let root = shared::root(rig.home.path());
        let config = rig.home.path().join(".claude");
        let held = lease::acquire(&root, &config, session, Duration::ZERO).expect("free");
        assert_eq!(resume(), Err(StartError::Elsewhere), "another writer holds it");
        assert!(rig.harness.runs().is_empty(), "nothing was started");
        drop(held);
        let id = resume().expect("free again");
        until("the program has said", || rig.work.path().join("seen-args.txt").is_file());
        assert_eq!(lease::acquire(&root, &config, session, Duration::ZERO).unwrap_err(), lease::LeaseError::Busy, "the program holds the lease");
        assert_eq!(resume(), Err(StartError::Elsewhere), "a second start while it runs is refused by the lease");
        assert!(rig.harness.stop(&id).expect("known"));
        // a new session: its id is the host's choice, passed to the program, and the lease is held for it
        let rig = Rig::running(FAKE_ARGS);
        let folder = rig.work.canonical();
        let fresh = Start { folder: &folder, text: "hi", mode: Mode::Default, resume: None };
        let id = rig.harness.start_steerable(&rig.found, rig.home.path(), &fresh, &steer, NOW, &|| true).expect("a new session");
        let args = until_args(&rig);
        let named = args.lines().skip_while(|line| *line != "--session-id").nth(1).expect("the program is told its session").to_owned();
        assert!(crate::ops::is_session(&named), "{named}");
        let root = shared::root(rig.home.path());
        assert_eq!(
            lease::acquire(&root, &rig.home.path().join(".claude"), &named, Duration::ZERO).unwrap_err(),
            lease::LeaseError::Busy,
            "the new session is held from its first turn"
        );
        let record = shared::index::read(&root, &rig.home.path().join(".claude"), &named).expect("the record of the new session");
        assert_eq!((record.owner.as_str(), record.folder.as_str()), (shared::host_word(), folder.as_str()), "the program that writes it is its owner");
        assert!(rig.harness.stop(&id).expect("known"));
    }

    // Device-host rule 109, change `host-sessions-are-claudes`: a new session may come under the id the device made. It is the program's `--session-id`, the run's
    // record names it (so a rebuilt host finds it), and an id that is not new, or no lowercase UUID, starts nothing.
    #[cfg(target_os = "macos")]
    #[test]
    fn start_with_a_known_session_id_is_refused() {
        use crate::code::Steerable;
        let rig = Rig::running(FAKE_ARGS);
        let folder = rig.work.canonical();
        let steer = Steerable { model: None, gate: None, codex: None, reserved: None, attached: &[] };
        let fresh = Start { folder: &folder, text: "hi", mode: Mode::Default, resume: None };
        let start = |session: &str| rig.harness.start_steerable_as(&rig.found, rig.home.path(), &fresh, &steer, Some(session), NOW, &|| true);
        let chosen = "5d1c3a52-1111-4222-8333-444455556666";
        let id = start(chosen).expect("a new id is taken");
        let args = until_args(&rig);
        assert_eq!(args.lines().skip_while(|line| *line != "--session-id").nth(1), Some(chosen), "the program is given the device's id");
        let held = rig.harness.run_of_session(chosen).expect("the run names its session");
        assert_eq!((held.id.as_str(), held.running), (id.as_str(), true));
        assert_eq!(Harness::open(rig.harness.runs_dir().to_path_buf()).run_of_session(chosen).map(|run| run.id), Some(id.clone()), "a rebuilt host finds it");
        // the same id again, a malformed one and an upper-case one start nothing
        for refused in [chosen, "not-a-session", "5D1C3A52-1111-4222-8333-444455556666", "../../x"] {
            assert_eq!(start(refused), Err(StartError::Known), "{refused}");
        }
        assert_eq!(rig.harness.runs().len(), 1, "nothing else was started");
        // an id with a transcript already is not new
        let projects = rig.home.path().join(".claude").join("projects").join("-w");
        std::fs::create_dir_all(&projects).expect("a project folder");
        let written = "6e2d4b63-1111-4222-8333-444455556666";
        std::fs::write(projects.join(format!("{written}.jsonl")), "{}\n").expect("a transcript");
        assert_eq!(start(written), Err(StartError::Known));
        assert!(rig.harness.stop(&id).expect("known"));
    }

    // A program that takes its time to end when told to, as one flushing a transcript does.
    #[cfg(target_os = "macos")]
    const FAKE_SLOW_END: &str = r#"#!/bin/sh
case "$1" in
  --version) echo "9.9.9 (Claude Code)"; exit 0;;
  auth) echo '{"loggedIn":true,"authMethod":"claude.ai","email":"someone@example.com"}'; exit 0;;
esac
printf '%s\n' "$@" > seen-args.tmp
mv seen-args.tmp seen-args.txt
trap 'sleep 2; exit 0' TERM
while :; do sleep 0.2; done
"#;

    // Rule 124: a stop sends TERM to the run's group, and the lease lasts until the program has gone, not until the wrapper has.
    #[cfg(target_os = "macos")]
    #[test]
    fn the_lease_lasts_until_the_program_has_ended_after_a_stop() {
        use crate::code::Steerable;
        use crate::code::shared::{self, lease};
        let rig = Rig::running(FAKE_SLOW_END);
        let folder = rig.work.canonical();
        let steer = Steerable { model: None, gate: None, codex: None, reserved: None, attached: &[] };
        let fresh = Start { folder: &folder, text: "hi", mode: Mode::Default, resume: None };
        let id = rig.harness.start_steerable(&rig.found, rig.home.path(), &fresh, &steer, NOW, &|| true).expect("a new session");
        let args = until_args(&rig);
        let named = args.lines().skip_while(|line| *line != "--session-id").nth(1).expect("the session").to_owned();
        let (root, config) = (shared::root(rig.home.path()), rig.home.path().join(".claude"));
        thread::scope(|scope| {
            let stopping = scope.spawn(|| rig.harness.stop(&id));
            thread::sleep(Duration::from_millis(700));
            assert!(!stopping.is_finished(), "the program is still ending");
            assert_eq!(lease::acquire(&root, &config, &named, Duration::ZERO).unwrap_err(), lease::LeaseError::Busy, "the wrapper outlives the TERM");
            assert_eq!(stopping.join().expect("joined"), Ok(true));
        });
        lease::acquire(&root, &config, &named, Duration::from_secs(2)).expect("the program has ended: the lease is free");
        assert_eq!(rig.harness.runs()[0].state, State::Stopped, "a stopped run is stopped, with no exit written");
    }

    // Rule 124: the program holds the lease itself. A wrapper killed on its own leaves the program going, and a second start is still refused.
    #[cfg(target_os = "macos")]
    #[test]
    fn the_lease_outlives_a_wrapper_killed_on_its_own() {
        use crate::code::Steerable;
        use crate::code::shared::{self, lease};
        let rig = Rig::running(FAKE_ARGS);
        let folder = rig.work.canonical();
        let steer = Steerable { model: None, gate: None, codex: None, reserved: None, attached: &[] };
        let fresh = Start { folder: &folder, text: "hi", mode: Mode::Default, resume: None };
        let id = rig.harness.start_steerable(&rig.found, rig.home.path(), &fresh, &steer, NOW, &|| true).expect("a new session");
        let args = until_args(&rig);
        let named = args.lines().skip_while(|line| *line != "--session-id").nth(1).expect("the session").to_owned();
        let (root, config) = (shared::root(rig.home.path()), rig.home.path().join(".claude"));
        let wrapper = rig.harness.live_pid(&id).expect("the wrapper").to_string();
        let program = super::processes().into_iter().find(|(_, parent, _)| parent.to_string() == wrapper).map(|(pid, _, _)| pid).expect("the program");
        let killed = Command::new("/bin/kill").args(["-s", "KILL", &wrapper]).status().expect("kill");
        assert!(killed.success());
        until("the wrapper is gone", || !super::processes().iter().any(|(pid, _, _)| pid.to_string() == wrapper));
        assert!(super::processes().iter().any(|(pid, _, _)| *pid == program), "the program goes on without its wrapper");
        assert_eq!(lease::acquire(&root, &config, &named, Duration::ZERO).unwrap_err(), lease::LeaseError::Busy, "the program holds the lease itself");
        // The run's group goes (the program's own children hold the lease as it does): then it is free.
        let _ = Command::new("/bin/kill").args(["-s", "KILL", "--", &format!("-{wrapper}")]).status();
        lease::acquire(&root, &config, &named, Duration::from_secs(3)).expect("the program has gone: the lease is free");
    }

    // A program that writes its arguments at once, before it reads the input a steered run keeps open.
    #[cfg(target_os = "macos")]
    const FAKE_ARGS: &str = r#"#!/bin/sh
case "$1" in
  --version) echo "9.9.9 (Claude Code)"; exit 0;;
  auth) echo '{"loggedIn":true,"authMethod":"claude.ai","email":"someone@example.com"}'; exit 0;;
esac
printf '%s\n' "$@" > seen-args.tmp
mv seen-args.tmp seen-args.txt
cat > /dev/null
"#;

    #[cfg(target_os = "macos")]
    fn until_args(rig: &Rig) -> String {
        let file = rig.work.path().join("seen-args.txt");
        until("the program has said", || file.is_file());
        fs::read_to_string(&file).expect("its arguments")
    }

    const FAKE_CONFIG: &str = r#"#!/bin/sh
case "$1" in
  --version) echo "9.9.9 (Claude Code)"; exit 0;;
  auth) echo '{"loggedIn":true,"authMethod":"claude.ai","email":"someone@example.com"}'; exit 0;;
esac
if [ -n "${CLAUDE_CONFIG_DIR+x}" ]; then printf '%s' "$CLAUDE_CONFIG_DIR" > seen-config.tmp; else printf '%s' none > seen-config.tmp; fi
mv seen-config.tmp seen-config.txt
cat > /dev/null
echo '{"type":"result","subtype":"success","is_error":false,"result":"done","num_turns":1,"duration_ms":1}'
"#;

    // Rule 62, change `host-resume-other-folder`: the copy of a session kept in another folder of the program runs with that folder as `CLAUDE_CONFIG_DIR`, the one
    // the host's own record gave; a copy of a default-folder session gets none, and a folder that is not a hidden, real folder of the home folder is none we run in.
    #[cfg(target_os = "macos")]
    #[test]
    fn the_copy_of_a_session_in_another_folder_runs_with_that_folder_as_its_config_and_no_other_copy_does() {
        use crate::code::{Steerable, sessions::Resumable};
        let session = "1d3c0a52-7d2c-4a41-9a39-0d5a6f1f0c11";
        let steer = Steerable { model: None, gate: None, codex: None, reserved: None, attached: &[] };
        // A copy started with the config `choose` makes from the rig's own (canonical) home, which has a hidden folder `.cfg-held`.
        let run = |choose: &dyn Fn(&str) -> Option<String>| {
            let rig = Rig::running(FAKE_CONFIG);
            fs::create_dir_all(rig.home.path().join(".cfg-held")).expect("folder");
            fs::create_dir_all(rig.home.path().join("visible")).expect("folder");
            let config = choose(&rig.home.canonical());
            let folder = rig.work.canonical();
            let checked =
                Resumable { session: session.to_owned(), folder: folder.clone(), name: String::from("n"), live: false, cut: None, config: config.clone() };
            let started = rig.harness.start_forked(
                &rig.found,
                rig.home.path(),
                &Start { folder: &folder, text: "again", mode: Mode::Default, resume: Some(session) },
                &steer,
                &checked,
                NOW,
                &|| true,
            );
            (rig, started, config)
        };
        let read = |rig: &Rig| {
            let file = rig.work.path().join("seen-config.txt");
            until("the program has said", || file.is_file());
            fs::read_to_string(&file).expect("its folder")
        };
        let (rig, started, config) = run(&|home| Some(format!("{home}/.cfg-held")));
        started.expect("the copy starts");
        assert_eq!(Some(read(&rig)), config, "the run's config folder is the one the record named");
        let (rig, started, _) = run(&|_| None);
        started.expect("the copy starts");
        assert_eq!(read(&rig), "none", "a session of the default folder sets nothing");
        for bad in [
            (|home: &str| Some(format!("{home}/visible"))) as fn(&str) -> Option<String>,
            |home| Some(format!("{home}/.not-there")),
            |home| Some(format!("{home}/.cfg-held/../visible")),
            |_| Some("/private/tmp".to_owned()),
            |_| Some(String::from(".cfg-held")),
        ] {
            let (rig, started, config) = run(&bad);
            assert_eq!(started, Err(StartError::NotFound), "{config:?}");
            assert!(rig.harness.runs().is_empty(), "{config:?}");
        }
    }

    // the fake program needs a trusted folder tree: /tmp is world-writable on Linux, so these run on macOS
    #[cfg(target_os = "macos")]
    #[test]
    fn a_program_that_changed_after_it_was_checked_is_not_started() {
        let rig = Rig::new();
        let claude = rig.home.path().join(".local/bin/claude");
        fs::write(&claude, format!("{FAKE}# changed\n")).expect("rewritten");
        assert_eq!(rig.start("hello"), Err(StartError::Failed));
        assert!(rig.harness.runs().is_empty());
    }

    // the fake program needs a trusted folder tree: /tmp is world-writable on Linux, so these run on macOS
    #[cfg(target_os = "macos")]
    #[test]
    fn no_start_follows_a_closing_stop_until_the_host_is_linked_again() {
        let rig = Rig::new();
        rig.start("linger").expect("a run starts");
        assert_eq!(rig.harness.stop_all(false), 1);
        rig.start("linger").expect("a pause alone does not close the harness: the person's resume starts again");
        assert_eq!(rig.harness.stop_all(true), 1);
        assert_eq!(rig.start("hello"), Err(StartError::Stopped), "a start after an unlink is refused even where `permitted` still says yes");
        assert!(rig.harness.runs().iter().all(|run| !run.state.running()));
        rig.harness.reopen();
        rig.start("hello").expect("linked anew, runs start again");
    }

    #[test]
    fn a_secret_cut_by_the_clip_is_not_given_in_part() {
        let key_owned = ["01234567", "89abcdef", "01234567", "89abcdef"].concat();
        let key = key_owned.as_str();
        let longer = format!("{key}{key}");
        // The key starts at the 270th character, so the 300 kept hold 31 of its 32.
        for secret in [key, longer.as_str()] {
            let content = format!("{}{secret} and the rest", "ab ".repeat(89) + "c ");
            let line = serde_json::json!({"type": "user", "message": {"content": [{"type": "tool_result", "content": content}]}}).to_string();
            let described = describe(&line).expect("a line");
            assert!(described.ends_with('…'), "{described}");
            let mut text = ResultText::new();
            text.read(&described);
            let shown = text.finish();
            assert!(!shown.contains(&key[..16]), "no part of the key: {shown}");
        }
        let said =
            serde_json::json!({"type": "assistant", "message": {"content": [{"type": "text", "text": format!("{} {}", "word".repeat(super::PROSE / 4 - 1), key)}]}}).to_string();
        assert!(!describe(&said).expect("a line").contains("0123"), "the word the cut falls in is dropped whole");
        assert_eq!(super::clip("one two three", 100), "one two three");
        assert_eq!(super::clip("one two three", 7), "one two…", "a cut at the end of a word keeps it");
        assert_eq!(super::clip("one two three", 9), "one two…", "a cut inside a word drops it");
    }

    fn said(text: &str) -> String {
        describe(&serde_json::json!({"type": "assistant", "message": {"content": [{"type": "text", "text": text}]}}).to_string()).expect("a line")
    }

    // R1: what the program says keeps its lines, in one block, uncut up to the limit (it was one flat line cut at 800).
    #[test]
    fn what_the_program_says_keeps_its_lines_in_one_block() {
        let text = format!("Here is the fix:\n\n```rust\nfn main() {{\n    run();\n}}\n```\n\n- one\n- two\n\n{}", "word ".repeat(1000));
        let line = said(&text);
        assert_eq!(line.lines().count(), 1, "a block never holds a line feed");
        let body = line.strip_prefix("says: ").expect("says");
        assert!(body.starts_with("Here is the fix:\u{2028}\u{2028}```rust\u{2028}fn main() {\u{2028}    run();\u{2028}}\u{2028}```\u{2028}\u{2028}- one\u{2028}- two\u{2028}\u{2028}word word"));
        assert_eq!(body.chars().count(), text.trim_end().chars().count(), "5000 characters of words come whole");
        assert!(!body.ends_with('…'));
        // A text longer than the limit is cut at a word and says so.
        let long = said(&"word ".repeat(3000));
        assert!(long.ends_with("word…") && long.chars().count() <= "says: ".len() + super::PROSE + 1, "{}", long.chars().count());
    }

    // R2: the program's text cannot end its block and start another, whatever line break or control it uses.
    #[test]
    fn what_the_program_says_cannot_forge_a_block() {
        let line = said("a\nuses Bash: rm\r\nfinished (success): x; 1 turns, 1s\u{2028}you said: hi\u{85}z\u{2029}w");
        assert_eq!(line.lines().count(), 1, "{line:?}");
        assert!(line.starts_with("says: a\u{2028}uses Bash: rm\u{2028}finished"));
        for bad in ['\n', '\r', '\u{85}', '\u{2029}', '\u{b}', '\u{c}'] {
            assert!(!line.contains(bad), "U+{:04X}", u32::from(bad));
        }
        let category = icu_properties::CodePointMapData::<icu_properties::props::GeneralCategory>::new();
        for c in (0..=0x10_ffff_u32).filter_map(char::from_u32) {
            let kind = category.get(c);
            let breaks = matches!(c, '\n' | '\r' | '\u{b}' | '\u{c}' | '\u{85}' | '\u{2028}' | '\u{2029}');
            let bidi = matches!(c, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}' | '\u{200e}' | '\u{200f}' | '\u{61c}' | '\u{feff}');
            if !(breaks
                || bidi
                || kind == icu_properties::props::GeneralCategory::Control
                || kind == icu_properties::props::GeneralCategory::LineSeparator
                || kind == icu_properties::props::GeneralCategory::ParagraphSeparator)
            {
                continue;
            }
            let out = super::prose(&format!("a{c}b"), 100);
            assert!(!out.chars().any(|each| each.is_control() && each != '\t'), "U+{:04X}: {out:?}", u32::from(c));
            assert!(!out.contains(['\u{85}', '\u{2029}']), "U+{:04X}", u32::from(c));
            assert!(out.chars().all(|each| each != '\u{2028}') || breaks, "U+{:04X} made a break", u32::from(c));
            assert!(!out.chars().any(bidi_of), "U+{:04X}", u32::from(c));
            if breaks {
                assert_eq!(out, "a\u{2028}b", "U+{:04X}", u32::from(c));
            }
        }
        assert_eq!(super::prose("a\r\nb\rc", 100), "a\u{2028}b\u{2028}c", "a CR LF is one break");
    }

    fn bidi_of(c: char) -> bool {
        matches!(c, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}' | '\u{200e}' | '\u{200f}' | '\u{61c}' | '\u{feff}')
    }

    #[test]
    fn prose_keeps_indentation_and_drops_empty_edges() {
        assert_eq!(super::prose("\n\n  a  \n\n\n\n    b\t\n\n", 100), "  a\u{2028}\u{2028}    b");
        assert_eq!(super::prose("é \u{200d}x \u{fe0f}", 100), "é \u{200d}x \u{fe0f}", "joiners and variation selectors stay");
        assert_eq!(super::prose("one two three", 7), "one two…");
        assert_eq!(super::prose("one two three", 9), "one two…", "a cut inside a word drops it");
        assert_eq!(super::prose("one\ntwo three", 4), "one…", "a cut at a break keeps the line");
        assert_eq!(super::prose("", 10), "");
    }

    // Behaviour, not the source's spelling: every other kind of block stays one flat line, whatever breaks its program-given parts hold.
    #[test]
    fn no_other_block_carries_a_break() {
        let breaks = "a\u{2028}b\u{2029}c\u{85}d\ne\rf\u{b}g\u{c}h";
        let tool = serde_json::json!({"type": "assistant", "message": {"content": [{"type": "tool_use", "name": format!("Bash{breaks}"), "input": {"command": breaks}}]}});
        let result = serde_json::json!({"type": "user", "message": {"content": [{"type": "tool_result", "content": breaks}]}});
        let finished = serde_json::json!({"type": "result", "subtype": breaks, "is_error": false, "result": breaks, "num_turns": 1, "duration_ms": 1000, "permission_denials": [{"tool_name": breaks}]});
        let started = serde_json::json!({"type": "system", "subtype": "init", "model": breaks, "session_id": breaks, "permissionMode": breaks});
        for line in [tool, result, finished, started] {
            let said = describe(&line.to_string()).expect("a line");
            assert!(!said.contains(['\n', '\r', '\u{85}', '\u{b}', '\u{c}', '\u{2028}', '\u{2029}']), "{said:?}");
        }
    }

    // The one place program text gets a U+2028 is `prose`: nothing else in the host writes one into a block.
    #[test]
    fn only_prose_writes_a_line_separator() {
        let production = |source: &'static str| {
            let end = ["#[cfg(all(test", "#[cfg(test)]"].iter().filter_map(|marker| source.find(marker)).min().unwrap_or(source.len());
            source[..end].matches("\\u{2028}").count()
        };
        assert_eq!(production(include_str!("harness.rs")), 2, "the arm that reads one and the encode, both in `prose`");
        assert_eq!(production(include_str!("code/sessions.rs")), 0);
        assert_eq!(production(include_str!("code/codex.rs")), 0);
    }

    // A secret in what the program says is masked across a line break, as across a line feed.
    #[test]
    fn a_secret_in_what_the_program_says_is_masked_across_its_lines() {
        let key = "-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkq\nhkiG9w0BAQEFAASC\n-----END PRIVATE KEY-----";
        let mut text = ResultText::new();
        text.read(&said(&format!("here:\n{key}\nand your verification code\n482913\nbye")));
        let shown = text.finish();
        assert!(!shown.contains("MIIEvQ") && !shown.contains("hkiG9w") && !shown.contains("482913"), "{shown:?}");
        assert!(shown.contains("[secret]") && shown.contains("[code]"), "{shown:?}");
    }

    #[test]
    fn a_secret_at_the_end_of_what_a_read_gives_is_cut_with_its_block() {
        let key_owned = ["fedcba98", "76543210", "fedcba98", "76543210"].concat();
        let key = key_owned.as_str();
        let block = |content: &str| serde_json::json!({"type": "tool_result", "content": content});
        let filler = "ab ".repeat(94) + "abc";
        let mut blocks: Vec<serde_json::Value> = (0..39).map(|_| block(&filler)).collect();
        // The key lies across the 12,000th character.
        blocks.push(block(&format!("{}{key} tail", "ab ".repeat(76) + "c ")));
        let line = serde_json::json!({"type": "user", "message": {"content": blocks}}).to_string();
        let described = describe(&line).expect("a line");
        let at = described.find(key).expect("the key is in it");
        assert!(at < 12_000 && at + key.len() > 12_000, "{at}");
        let naive: String = described.chars().take(12_000).collect();
        assert!(naive.ends_with(&key[..12_000 - at]), "cut where it stands, a part of the key would be given");
        let cut = super::cut(&described, 12_000);
        let mut text = ResultText::new();
        text.read(&cut);
        let shown = text.finish();
        assert!(!shown.contains(&key[..8]), "no part of the key");
        assert!(cut.len() <= 12_000 && described.starts_with(&cut) && cut.ends_with("abc"), "whole blocks only");
        assert_eq!(super::cut("one\ntwo", 7), "one\ntwo");
        assert_eq!(super::cut("one\ntwo", 5), "one", "a block the cut falls inside is dropped");
        assert_eq!(super::cut("one\ntwo", 3), "one", "a cut at a block's end keeps it");
        assert_eq!(super::cut("one two three", 9), "one two");
    }

    // the fake program needs a trusted folder tree: /tmp is world-writable on Linux, so these run on macOS
    #[cfg(target_os = "macos")]
    #[test]
    fn a_record_whose_folder_is_no_canonical_path_is_none_of_ours() {
        let rig = Rig::new();
        let id = rig.start("hello").expect("a run starts");
        let file = rig.spool.path().join("code").join(&id).join("meta.json");
        let kept = fs::read_to_string(&file).expect("its record");
        assert_eq!(rig.harness.runs().len(), 1);
        for folder in ["relative/folder", "/a/../b", "/a/", "/", ""] {
            let mut meta: serde_json::Value = serde_json::from_str(&kept).expect("json");
            meta["folder"] = folder.into();
            fs::write(&file, meta.to_string()).expect("rewritten");
            assert!(rig.harness.runs().is_empty(), "{folder:?}");
            assert_eq!(rig.harness.folder_of(&id), None, "{folder:?}");
        }
    }

    // the fake program needs a trusted folder tree: /tmp is world-writable on Linux, so these run on macOS
    #[cfg(target_os = "macos")]
    #[test]
    fn a_pause_that_came_before_the_program_started_stops_the_start() {
        let rig = Rig::new();
        let start = Start { folder: &rig.work.canonical(), text: "hello", mode: Mode::Default, resume: None };
        assert_eq!(rig.harness.start(&rig.found, rig.home.path(), &start, NOW, &|| false), Err(StartError::Stopped));
        assert!(rig.harness.runs().is_empty());
        assert!(fs::read_dir(rig.spool.path().join("code")).map_or(true, |entries| entries.count() == 0), "nothing left behind");
    }

    // the fake program needs a trusted folder tree: /tmp is world-writable on Linux, so these run on macOS
    #[cfg(target_os = "macos")]
    #[test]
    fn a_line_longer_than_a_read_does_not_hold_back_the_lines_behind_it() {
        let rig = Rig::new();
        let id = rig.start("giant").expect("a run starts");
        until("the run ends", || rig.harness.runs().iter().any(|run| run.id == id && !run.state.running()));
        let (mut numbers, mut said, mut after) = (Vec::new(), Vec::new(), 0);
        for _ in 0..6 {
            let events = rig.harness.events(&id, after, 100).expect("events");
            for (number, line) in &events.lines {
                numbers.push(*number);
                said.extend(describe(line));
                after = *number;
            }
            if !events.more {
                break;
            }
        }
        assert_eq!(numbers, [1, 2, 3, 4], "the long line is one line, whole and not JSON");
        assert_eq!(said.len(), 3, "and says nothing: {said:?}");
        assert!(said.last().is_some_and(|last| last.starts_with("finished (success)")));
    }

    // the fake program needs a trusted folder tree: /tmp is world-writable on Linux, so these run on macOS
    #[cfg(target_os = "macos")]
    #[test]
    fn what_the_host_writes_is_the_persons_alone() {
        use std::os::unix::fs::MetadataExt;
        let rig = Rig::new();
        let id = rig.start("linger").expect("a run starts");
        assert!(rig.harness.stop(&id).expect("known"));
        let mode = |path: PathBuf| fs::metadata(path).expect("a file").mode() & 0o777;
        let dir = rig.spool.path().join("code");
        assert_eq!(mode(dir.clone()), 0o700);
        assert_eq!(mode(dir.join(&id)), 0o700);
        for name in ["meta.json", "stopped", "events.ndjson", "stderr.log"] {
            assert_eq!(mode(dir.join(&id).join(name)), 0o600, "{name}");
        }
        let done = rig.start("hello").expect("a run starts");
        until("the run ends", || rig.harness.runs().iter().any(|run| run.id == done && run.state == State::Finished(0)));
        assert_eq!(mode(dir.join(&done).join("exit")), 0o600);
    }

    // the fake program needs a trusted folder tree: /tmp is world-writable on Linux, so these run on macOS
    #[cfg(target_os = "macos")]
    #[test]
    fn a_folder_with_no_record_of_a_run_goes_with_the_next_start() {
        let rig = Rig::new();
        let stale = rig.spool.path().join("code/r0000000000000001");
        fs::create_dir_all(&stale).expect("a folder");
        fs::write(stale.join("events.ndjson"), "x").expect("a file");
        let touched = Command::new("/usr/bin/touch").args(["-t", "202001010000"]).arg(&stale).status().expect("touch");
        assert!(touched.success());
        rig.start("hello").expect("a run starts");
        assert!(!stale.exists(), "an old unrecorded folder goes");
    }

    // the fake program needs a trusted folder tree: /tmp is world-writable on Linux, so these run on macOS
    #[cfg(target_os = "macos")]
    #[test]
    fn a_program_in_a_folder_the_world_can_write_is_not_the_persons() {
        let rig = Rig::new();
        assert!(find_in(rig.home.path(), &[]).is_some());
        fs::set_permissions(rig.home.path().join(".local/bin"), fs::Permissions::from_mode(0o777)).expect("opened up");
        assert!(find_in(rig.home.path(), &[]).is_none(), "anyone could swap it");
        fs::set_permissions(rig.home.path().join(".local/bin"), fs::Permissions::from_mode(0o775)).expect("opened to the group");
        assert!(find_in(rig.home.path(), &[]).is_none(), "a group of other people could swap it as well (the test folder's group is no one's own)");
        fs::set_permissions(rig.home.path().join(".local/bin"), fs::Permissions::from_mode(0o755)).expect("closed again");
        assert!(find_in(rig.home.path(), &[]).is_some());
    }

    // The program's own tools start shells of their own sessions (detached), which a signal to the group does not reach.
    // the fake program needs a trusted folder tree: /tmp is world-writable on Linux, so these run on macOS
    #[cfg(target_os = "macos")]
    #[test]
    fn a_stop_also_ends_what_the_programs_tools_started_in_sessions_of_their_own() {
        // A length of sleep of this process alone: a count of every `sleep` of the machine reads another run's tool (a second build at once) as this one's.
        let length = 1_000_000 + std::process::id();
        let listed = || {
            let out = Command::new(super::PS).args(["-ax", "-o", "command="]).output().expect("ps");
            String::from_utf8_lossy(&out.stdout).lines().filter(|line| line.ends_with(&format!("sleep {length}"))).count()
        };
        let rig = Rig::new();
        let id = rig.start(&format!("detached {length}")).expect("a run starts");
        until("its tool's shell is running apart from the group", || listed() > 0);
        assert!(rig.harness.stop(&id).expect("known"));
        until("nothing is left of it", || listed() == 0);
    }

    // the fake program needs a trusted folder tree: /tmp is world-writable on Linux, so these run on macOS
    #[cfg(target_os = "macos")]
    #[test]
    fn what_a_run_left_running_is_ended_when_its_program_ends() {
        let rig = Rig::new();
        let id = rig.start("leftover").expect("a run starts");
        let pid = pid_of(&rig, &id);
        until("the run has ended", || rig.harness.runs().first().is_some_and(|run| !run.state.running()));
        until("nothing of its group is left", || !group_alive(pid));
    }
}
