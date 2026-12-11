//! What the Mac does for Remote beyond starting a run (device-host spec 1.3): the person's own, unmodified `claude`, steered from their phone.
//!
//! - **Steering** (`steer`): a run started by `code_run` is fed from a named pipe in its run folder, which its wrapper holds open, so
//!   `code_send` says more to it, `code_interrupt` ends its turn, and the run goes on when the app quits and is found again when it opens.
//! - **Phone approvals** (`permission`, `mcp`, `helper`): a tool the run's mode doesn't allow is asked about on the person's device. The program
//!   starts a small helper of this very app as its `--permission-prompt-tool` server; the helper reaches the host over a unix socket in the
//!   host's private folder and nowhere else, the host sends the person's Sylo a request, and the answer comes back on the same connection. No
//!   answer, no host, too many asks, a cancel: denied. Nothing is ever allowed by default and no mode skips the program's permissions.
//! - **The `sylo` tool** (`mcp`, `helper`, `permission`): the same small server also serves the main loop's own tool, `sylo`, which takes one command
//!   line. The host does not run it. It tells your Sylo the line (`CodeEvent::Command`), which runs it as it runs a task's and gates it as it gates
//!   a task's, and the answer comes back as the op `code_command_result` (`Gate::deliver`).
//! - **Sessions the person started themselves** (`sessions`): the program's own registry and transcripts, read for sessions whose folder is
//!   inside one the person chose, and the program's documented inbox socket to say something to one. A permission prompt in such a session
//!   waits at the computer: no op answers it.
//! - **The program's state on this Mac** (`status`): installed, version, signed in, as the program itself says it.
//!
//! What this module holds to, as `harness` does: it reads no credential. Of the program's own folder it opens a registry record
//! (`sessions/<pid>.json`) and a transcript (`projects/<folder>/<session>.jsonl`) of a listed session, and nothing else: not a key, a
//! setting, a login or a token, which `sessions::Files` refuses by name before a file is opened.

pub mod allow;
pub mod attach;
pub mod carried;
pub mod codex;
pub mod deliver;
pub mod folders;
pub mod handover;
pub mod helper;
#[cfg(any(test, feature = "test-support"))]
pub mod mcp;
pub mod models;
pub mod permission;
pub mod preview;
pub mod readiness;
pub mod said_keys;
pub mod search;
pub mod seq;
pub mod sessions;
pub mod setup;
pub mod sha256;
pub mod shared;
pub mod status;
pub mod steer;
pub mod stream;
pub mod takeover;
pub mod watch;

#[cfg(all(any(test, feature = "test-support"), target_os = "macos"))]
pub mod rig;

/// The flags of `open(2)` that `std` has no name for, for opening a file the program's folder or a run's folder holds without following a link
/// and without waiting for a pipe's other end. The system's values: they differ between the systems.
#[cfg(unix)]
pub(crate) mod flags {
    #[cfg(any(target_os = "macos", target_os = "freebsd", target_os = "openbsd", target_os = "netbsd"))]
    pub const NOFOLLOW: i32 = 0x0100;
    #[cfg(any(target_os = "macos", target_os = "freebsd", target_os = "openbsd", target_os = "netbsd"))]
    pub const NONBLOCK: i32 = 0x0004;
    #[cfg(all(target_os = "linux", any(target_arch = "aarch64", target_arch = "arm")))]
    pub const NOFOLLOW: i32 = 0o100_000;
    #[cfg(all(target_os = "linux", not(any(target_arch = "aarch64", target_arch = "arm"))))]
    pub const NOFOLLOW: i32 = 0o400_000;
    #[cfg(target_os = "linux")]
    pub const NONBLOCK: i32 = 0o4_000;
    #[cfg(not(any(target_os = "macos", target_os = "freebsd", target_os = "openbsd", target_os = "netbsd", target_os = "linux")))]
    pub const NOFOLLOW: i32 = 0;
    #[cfg(not(any(target_os = "macos", target_os = "freebsd", target_os = "openbsd", target_os = "netbsd", target_os = "linux")))]
    pub const NONBLOCK: i32 = 0;
}

pub use permission::Gate;

/// The `--model` a Claude Code run is given, from the name the call carried (rule 67): the program's own names, as `models` lists them (rule 115),
/// and none for `default`, which is the program's own choice. The form of the name (`is_model_name`) keeps it from ever being an option.
pub fn claude_model(name: &str) -> Option<&str> {
    (name != "default").then_some(name)
}

/// What a steerable run is given beyond a plain run's.
#[derive(Clone, Copy)]
pub struct Steerable<'a> {
    pub model: Option<&'a str>,
    /// The gate that asks the person's device about a tool the mode doesn't allow. Without one, such a tool is denied by the program.
    pub gate: Option<&'a Gate>,
    /// Set when the program is the person's Codex rather than their Claude Code (spec 1.4, rule 67): the run is then the app's own bridge to the
    /// program's `app-server` (`codex`), and `model` above is none.
    pub codex: Option<CodexLaunch<'a>>,
    /// Sylo's own places (`changes::Reserved`: its settings and data, and where it is installed), which the program is told it may not read or write
    /// in the one mode that asks nothing (rule 43), since nothing else stands between a program steered by what it reads and the person's settings.
    /// That mode refuses to start without them.
    pub reserved: Option<&'a crate::changes::Reserved>,
    /// The pictures and files the first message holds, before the prompt: those of a send that carries a session on. A Codex run takes none.
    pub attached: &'a [attach::Attached],
}

/// What a Codex run is given beyond a Claude Code run's: the model, as a plain name.
#[derive(Clone, Copy)]
pub struct CodexLaunch<'a> {
    pub model: Option<&'a str>,
}

/// How a request that was shown to the person ended.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Outcome {
    Allowed,
    /// The person's own no.
    Denied,
    /// Every other end, all of them a no: nobody answered in time, the program withdrew it or ended, the helper went, the app closed.
    Lapsed,
}

/// Where a run, or a watched session, is, for the person's phone.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RunState {
    /// A turn is going.
    Running,
    /// The turn ended and the run waits for the next message.
    Waiting,
    /// A tool waits for a yes from the person's device.
    Asking,
    /// A session the person started waits at their computer: no op answers it from here.
    NeedsComputer,
    Ended,
}

impl RunState {
    /// The word the person's phone has for it: a run or a session `working`, `waiting`, `asking`, in need of the computer, or `ended`.
    pub const fn word(self) -> &'static str {
        match self {
            Self::Running => "working",
            Self::Waiting => "waiting",
            Self::Asking => "asking",
            Self::NeedsComputer => "needs_computer",
            Self::Ended => "ended",
        }
    }

    pub const fn name(self) -> &'static str {
        match self {
            Self::Running => "running",
            Self::Waiting => "waiting",
            Self::Asking => "asking",
            Self::NeedsComputer => "needs_computer",
            Self::Ended => "ended",
        }
    }
}

/// What the host tells your Sylo of the coding it supervises (the `host_code` frame); the connection to your Sylo turns each into one.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum CodeEvent {
    /// A tool wants a yes. `input` is the tool's input exactly as the program gave it (never cut: a longer one is denied before it is asked),
    /// `hash` its SHA-256 in hex, and `wait_ms` how long the host waits.
    Request { run: String, request: String, tool: String, input: String, hash: String, wait_ms: u64 },
    /// A request is over, however it ended.
    Settled { run: String, request: String, outcome: Outcome },
    /// A run's or a watched session's state changed; `cursor` is the last output line the host has, and `exit` the program's exit code, said
    /// only of a run that ended after the program reported one.
    State { run: Option<String>, session: Option<String>, state: RunState, cursor: u64, exit: Option<i64> },
    /// A run ended, and this is its outcome (rule 74 of the device-host spec): the last line it has, the program's exit code when it gave one,
    /// and the program's last words, already masked and cut. Sent once after the `State` `Ended`.
    Result { run: String, exit: Option<i64>, cursor: u64, text: Option<String> },
    /// The run's model called the `sylo` tool (rule 112, of the device-host spec): `command` is the command line it wrote, exactly as it
    /// gave it, and `call` the host's name for the call. Your Sylo runs it, and answers with `code_command_result`.
    Command { run: String, call: String, command: String },
    /// A command is over for the host, however it ended (your Sylo's answer, the model's withdrawal, no answer in time, the helper going): your
    /// Sylo drops the call if it still holds it.
    CommandOver { run: String, call: String },
    /// A followed session's transcript grew (rule 65, change `host-follow`). The session and nothing else; the connection sends it unnumbered.
    Grew { session: String },
}

/// Where the host's code events go.
pub trait Sink: Send + Sync {
    fn event(&self, event: CodeEvent);

    /// Whether a command the model of a run wrote can reach your Sylo now: it is connected and speaks the minor that takes `command`. A command
    /// asked when it cannot is answered at once, in fixed words, and not waited for.
    fn takes_commands(&self) -> bool {
        true
    }

    /// The outbox of finished sessions' digests (rule 118), which this sink's connection sends and whose answers it gives back. Told once, when the
    /// host starts watching; a sink that carries nothing to the person's Sylo ignores it.
    fn handover(&self, _outbox: std::sync::Arc<handover::Handover>) {}

    /// The socket the data plane (`stream`) sends on, when this sink's connection has one.
    fn data_port(&self) -> Option<std::sync::Arc<dyn stream::streams::Port>> {
        None
    }

    /// Hands the data plane to this sink's connection, which serves the server's `data_*` frames with it and says in `host_hello` that it does.
    fn data_plane(&self, _plane: stream::streams::Plane) {}

    /// Hands over how to make a second data plane on another port with the same gate, registry and keys, for the window of this computer's own app.
    fn data_local(&self, _make: stream::streams::MakePlane) {}
}

/// Milliseconds since the epoch, from the system's clock; the only clock this module reads, and only where a caller passes none.
pub fn now_ms() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |since| u64::try_from(since.as_millis()).unwrap_or(0))
}
