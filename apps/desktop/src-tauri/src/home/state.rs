//! Where the home stands, as the agent says and `home_status` reads: one small file, `home/state.json`, written whole by the agent alone
//! (a new file, flushed, renamed over the old one, 0600) each time the runtime's status changes. It holds what the window may show and
//! nothing else: a status, a count, a time, the runtime's version and a fixed code, never a path, a port, an address or anything of the
//! person's.
//!
//! The file can outlive the agent that wrote it (a kill, a crash, a logout), so a reader believes a running status only while the process
//! that wrote it is alive; anything it can't read is "stopped", the plainer reading.
//!
//! Beside it, `home/carries.json`, written once by each agent as it starts: its process, when that process started as the system says, and
//! what its build carries that a window must not assume (home spec, rule 49: the window can update before the agent restarts onto the same
//! build). A reader takes a word from it only while the agent that wrote `state.json` is alive, is the process that wrote it, and started
//! when the file says, so neither a rollback's older agent nor another process given the same number later carries anything a newer agent
//! wrote. Its own file, so a window older than the agent still reads `state.json`, whose form takes no new member.

use std::fs;
use std::io::{self, Read};
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

/// The state's file, in the home's folder.
pub const FILE: &str = "state.json";
/// The file's form; a reader takes no other.
const VERSION: u32 = 1;
/// The most a reader takes: the file is a few hundred bytes.
const MAX_BYTES: u64 = 16 * 1024;
/// What the running agent carries, in the home's folder.
pub const CARRIES_FILE: &str = "carries.json";
/// The keeper takes a rotation made on this computer, which keeps it, as its own (the crypto objects spec's change `rotate-from-home`; home
/// spec, rules 42 and 67): the window offers "Remove and lock out" here only once the running agent says so.
pub const ROTATION_AT_HOME: &str = "rotation_at_home";
/// What this build's agent carries: the only words a reader passes on.
pub const CARRIED: [&str; 1] = [ROTATION_AT_HOME];

/// Where the runtime stands.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Status {
    /// Started, and not listening yet.
    Starting,
    /// Listening and healthy.
    Running,
    /// It ended, and starts again after a wait.
    Restarting,
    /// It crashed again and again (five times in ten minutes): still tried, at the longest wait, until it stays up.
    Failing,
    /// The agent stopped it, or isn't running.
    Stopped,
    /// It can't be run at all, for the reason `code` gives: nothing starts until that changes.
    Failed,
}

/// Why the runtime isn't running, as the window and the log name it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Code {
    /// This build pins no runtime component for this Mac.
    NoComponent,
    /// The component failed its check (its digest, its signature, its place on disk), and the one download that replaced it did too.
    ComponentRefused,
    /// The component couldn't be downloaded.
    DownloadFailed,
    /// The home's folders couldn't be made, or aren't this person's.
    Places,
    /// The bridge's socket couldn't be made.
    Bridge,
    /// The runtime's configuration couldn't be written.
    Config,
    /// The runtime ended before it listened, or didn't listen in time.
    NoStart,
    /// The runtime stopped answering its health check.
    Unhealthy,
    /// The runtime ended unasked.
    Crashed,
    /// The account's chain no longer names this Mac as its home: the agent stopped the runtime, and starts it again only after a new take-in.
    NotHome,
}

impl Code {
    /// The code as the log and the window name it.
    pub const fn name(self) -> &'static str {
        match self {
            Self::NoComponent => "no_component",
            Self::ComponentRefused => "component_refused",
            Self::DownloadFailed => "download_failed",
            Self::Places => "places",
            Self::Bridge => "bridge",
            Self::Config => "config",
            Self::NoStart => "no_start",
            Self::Unhealthy => "unhealthy",
            Self::Crashed => "crashed",
            Self::NotHome => "not_home",
        }
    }
}

/// The runtime's part of the state.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Runtime {
    pub status: Status,
    /// How many times it was started again since the agent started.
    pub restarts: u32,
    /// When the status was last written, in milliseconds since the epoch.
    pub at: u64,
    /// The component's version, once one was vouched for.
    pub version: Option<String>,
    pub code: Option<Code>,
}

/// The whole file.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct State {
    pub version: u32,
    /// The agent's process, so a reader can tell a state whose writer is gone.
    pub agent: u32,
    pub runtime: Runtime,
}

impl State {
    pub const fn new(agent: u32, runtime: Runtime) -> Self {
        Self { version: VERSION, agent, runtime }
    }
}

/// What an agent carries: its process, when it started (`supervise::started`, which with the number names one process), and the words of
/// `CARRIED` its build has.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Carries {
    pub agent: u32,
    pub started: u64,
    pub carries: Vec<String>,
}

impl Carries {
    /// What this build's agent, process `agent` started at `started`, carries.
    pub fn this_build(agent: u32, started: u64) -> Self {
        Self { agent, started, carries: CARRIED.iter().map(|word| String::from(*word)).collect() }
    }
}

static NEXT_TEMP: AtomicU64 = AtomicU64::new(0);

/// Writes `state` to `path` whole: a new 0600 file beside it, flushed and renamed over the old one, so a reader never finds half of it.
pub fn write(path: &Path, state: &State) -> io::Result<()> {
    write_json(path, state)
}

/// Writes what the agent carries to `path`, whole, as `write` does the state.
pub fn write_carries(path: &Path, carries: &Carries) -> io::Result<()> {
    write_json(path, carries)
}

fn write_json(path: &Path, value: &impl Serialize) -> io::Result<()> {
    let (Some(dir), Some(name)) = (path.parent(), path.file_name()) else {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "not a file's path"));
    };
    let text = serde_json::to_vec(value).map_err(io::Error::other)?;
    let temp = dir.join(format!(".{}.{}.{}.tmp", name.to_string_lossy(), std::process::id(), NEXT_TEMP.fetch_add(1, Ordering::Relaxed)));
    let written = super::private::write_whole(&temp, path, &text);
    if written.is_err() {
        let _ = fs::remove_file(&temp);
    }
    written
}

/// The state at `path`, when it is one this build wrote: `None` for a missing, oversized, unreadable or other file.
pub fn read(path: &Path) -> Option<State> {
    serde_json::from_slice::<State>(&small(path)?).ok().filter(|state| state.version == VERSION)
}

/// What an agent wrote it carries at `path`: `None` for a missing, oversized or unreadable file.
pub fn read_carries(path: &Path) -> Option<Carries> {
    serde_json::from_slice::<Carries>(&small(path)?).ok()
}

fn small(path: &Path) -> Option<Vec<u8>> {
    let mut text = Vec::new();
    fs::File::open(path).ok()?.take(MAX_BYTES + 1).read_to_end(&mut text).ok()?;
    (u64::try_from(text.len()).ok()? <= MAX_BYTES).then_some(text)
}

/// The words of `CARRIED` the running agent carries: what `carries` says, only when the agent that wrote the state `found` is alive, wrote
/// it, and started when it says (`started` gives a process's start, `None` when it can't be read). Nothing for a stopped agent, another
/// process's file, a number the system gave another process since, or a word this build doesn't know.
pub fn carried(found: Option<&State>, carries: Option<&Carries>, alive: impl Fn(u32) -> bool, started: impl Fn(u32) -> Option<u64>) -> Vec<&'static str> {
    match (found, carries) {
        (Some(state), Some(carries)) if state.agent == carries.agent && alive(state.agent) && started(state.agent) == Some(carries.started) => {
            CARRIED.iter().copied().filter(|word| carries.carries.iter().any(|said| said == word)).collect()
        }
        _ => Vec::new(),
    }
}

/// What `home_status` answers for the state `found`, where `alive` says whether a process still runs. Until a Sylo has moved to this Mac
/// (`state` stays `none`), it says how the runtime stands, for a developer's page to show.
pub fn status(found: Option<State>, alive: impl Fn(u32) -> bool) -> Value {
    let runtime = match found {
        Some(state) if matches!(state.runtime.status, Status::Stopped | Status::Failed) || alive(state.agent) => state.runtime,
        Some(state) => Runtime { status: Status::Stopped, code: None, ..state.runtime },
        None => Runtime { status: Status::Stopped, restarts: 0, at: 0, version: None, code: None },
    };
    let mut answer = json!({ "status": runtime.status, "restarts": runtime.restarts, "at": runtime.at });
    if let Some(version) = runtime.version {
        answer["version"] = Value::from(version);
    }
    if let Some(code) = runtime.code {
        answer["code"] = Value::from(code.name());
    }
    json!({ "ok": true, "state": "none", "runtime": answer })
}

#[cfg(test)]
mod tests {
    use std::fs;

    use serde_json::json;

    use super::{CARRIES_FILE, Carries, Code, FILE, ROTATION_AT_HOME, Runtime, State, Status, carried, read, read_carries, status, write, write_carries};
    use crate::hands::testing::TempDir;

    fn running() -> State {
        State::new(4242, Runtime { status: Status::Running, restarts: 2, at: 1_700_000_000_000, version: Some(String::from("1.20260926.1")), code: None })
    }

    #[test]
    fn the_state_is_written_whole_and_read_back() {
        let dir = TempDir::new("home-state");
        let path = dir.path().join(FILE);
        assert_eq!(read(&path), None);
        write(&path, &running()).expect("written");
        assert_eq!(read(&path), Some(running()));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(fs::metadata(&path).expect("there").permissions().mode() & 0o777, 0o600);
        }
        #[cfg(windows)]
        assert!(super::super::private::look(&path).expect("there").private, "the person's alone");
        assert_eq!(fs::read_dir(dir.path()).expect("the folder").count(), 1, "no temporary file left behind");
        for text in [r#"{"version":2,"agent":1,"runtime":{"status":"running","restarts":0,"at":0,"version":null,"code":null}}"#, "{}", "", "[]"] {
            fs::write(&path, text).expect("written by hand");
            assert_eq!(read(&path), None, "{text}");
        }
        fs::write(&path, vec![b' '; 17 * 1024]).expect("written by hand");
        assert_eq!(read(&path), None, "too large");
    }

    #[test]
    fn the_window_is_told_how_the_runtime_stands_and_nothing_else() {
        assert_eq!(
            status(Some(running()), |pid| pid == 4242),
            json!({"ok": true, "state": "none", "runtime": {"status": "running", "restarts": 2, "at": 1_700_000_000_000_u64, "version": "1.20260926.1"}})
        );
        let failed = State::new(1, Runtime { status: Status::Failed, restarts: 0, at: 5, version: None, code: Some(Code::NoComponent) });
        assert_eq!(
            status(Some(failed), |_| false),
            json!({"ok": true, "state": "none", "runtime": {"status": "failed", "restarts": 0, "at": 5, "code": "no_component"}})
        );
        assert_eq!(status(None, |_| true), json!({"ok": true, "state": "none", "runtime": {"status": "stopped", "restarts": 0, "at": 0}}));
    }

    #[test]
    fn a_state_whose_agent_is_gone_reads_as_stopped() {
        let answer = status(Some(running()), |_| false);
        assert_eq!(answer["runtime"]["status"], json!("stopped"));
        let crashing = State::new(9, Runtime { status: Status::Failing, restarts: 7, at: 9, version: None, code: Some(Code::Crashed) });
        assert_eq!(status(Some(crashing), |_| false)["runtime"], json!({"status": "stopped", "restarts": 7, "at": 9}));
    }

    #[test]
    fn what_the_agent_carries_is_read_only_from_the_live_agent_that_wrote_the_state() {
        let dir = TempDir::new("home-carries");
        let path = dir.path().join(CARRIES_FILE);
        assert_eq!(read_carries(&path), None);
        write_carries(&path, &Carries::this_build(4242, 77)).expect("written");
        let carries = read_carries(&path).expect("read back");
        assert_eq!(carries, Carries { agent: 4242, started: 77, carries: vec![String::from(ROTATION_AT_HOME)] });
        let state = running();
        let at = |_| Some(77);
        assert_eq!(carried(Some(&state), Some(&carries), |pid| pid == 4242, at), vec![ROTATION_AT_HOME]);
        // the agent that wrote the state is gone, or another one wrote it (a rollback's older build), or nothing was written
        assert!(carried(Some(&state), Some(&carries), |_| false, at).is_empty());
        let other = Carries { agent: 7, ..carries.clone() };
        assert!(carried(Some(&state), Some(&other), |_| true, at).is_empty());
        assert!(carried(None, Some(&carries), |_| true, at).is_empty());
        assert!(carried(Some(&state), None, |_| true, at).is_empty());
        // the number given to another process since (it started at another time), or a start that can't be read: nothing is carried
        assert!(carried(Some(&state), Some(&carries), |_| true, |_| Some(78)).is_empty());
        assert!(carried(Some(&state), Some(&carries), |_| true, |_| None).is_empty());
        // a word this build doesn't know is never passed on
        let unknown = Carries { agent: 4242, started: 77, carries: vec![String::from("anything_else")] };
        assert!(carried(Some(&state), Some(&unknown), |_| true, at).is_empty());
        for text in [r#"{"agent":1,"started":1,"carries":[],"more":1}"#, r#"{"agent":1,"carries":[]}"#, "{}", "", "[]"] {
            fs::write(&path, text).expect("written by hand");
            assert_eq!(read_carries(&path), None, "{text}");
        }
    }

    // The live start of this very process names it, and reads the same each time; a number no process has reads as none.
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    #[test]
    fn a_process_is_named_by_its_number_and_its_start() {
        let me = std::process::id();
        let start = crate::home::supervise::started(me).expect("this process's start");
        assert_eq!(crate::home::supervise::started(me), Some(start));
        let state = State::new(me, running().runtime);
        let carries = Carries::this_build(me, start);
        let read = carried(Some(&state), Some(&carries), crate::home::supervise::alive, crate::home::supervise::started);
        assert_eq!(read, vec![ROTATION_AT_HOME]);
        let reused = Carries { started: start.wrapping_add(1), ..carries };
        assert!(carried(Some(&state), Some(&reused), crate::home::supervise::alive, crate::home::supervise::started).is_empty());
    }

    #[test]
    fn every_code_has_its_name() {
        for code in [
            Code::NoComponent,
            Code::ComponentRefused,
            Code::DownloadFailed,
            Code::Places,
            Code::Bridge,
            Code::Config,
            Code::NoStart,
            Code::Unhealthy,
            Code::Crashed,
            Code::NotHome,
        ] {
            assert_eq!(serde_json::to_value(code).expect("a code"), json!(code.name()));
        }
    }
}
