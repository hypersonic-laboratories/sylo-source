//! Where the home stands, as the agent says and `home_status` reads: one small file, `home/state.json`, written whole by the agent alone
//! (a new file, flushed, renamed over the old one, 0600) each time the runtime's status changes. It holds what the window may show and
//! nothing else: a status, a count, a time, the runtime's version and a fixed code, never a path, a port, an address or anything of the
//! person's.
//!
//! The file can outlive the agent that wrote it (a kill, a crash, a logout), so a reader believes a running status only while the process
//! that wrote it is alive; anything it can't read is "stopped", the plainer reading.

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

static NEXT_TEMP: AtomicU64 = AtomicU64::new(0);

/// Writes `state` to `path` whole: a new 0600 file beside it, flushed and renamed over the old one, so a reader never finds half of it.
pub fn write(path: &Path, state: &State) -> io::Result<()> {
    let (Some(dir), Some(name)) = (path.parent(), path.file_name()) else {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "not a file's path"));
    };
    let text = serde_json::to_vec(state).map_err(io::Error::other)?;
    let temp = dir.join(format!(".{}.{}.{}.tmp", name.to_string_lossy(), std::process::id(), NEXT_TEMP.fetch_add(1, Ordering::Relaxed)));
    let written = super::private::write_whole(&temp, path, &text);
    if written.is_err() {
        let _ = fs::remove_file(&temp);
    }
    written
}

/// The state at `path`, when it is one this build wrote: `None` for a missing, oversized, unreadable or other file.
pub fn read(path: &Path) -> Option<State> {
    let mut text = Vec::new();
    fs::File::open(path).ok()?.take(MAX_BYTES + 1).read_to_end(&mut text).ok()?;
    if u64::try_from(text.len()).ok()? > MAX_BYTES {
        return None;
    }
    serde_json::from_slice::<State>(&text).ok().filter(|state| state.version == VERSION)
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

    use super::{Code, FILE, Runtime, State, Status, read, status, write};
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
