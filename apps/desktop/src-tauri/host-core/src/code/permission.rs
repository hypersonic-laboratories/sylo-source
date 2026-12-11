//! The host's side of phone approvals: a unix socket in the host's private folder that the helper (`helper`, the program's permission server)
//! reaches, and the requests it brings. A request is shown to the person's Sylo as a `Request` event; the person's answer (`code_answer`)
//! goes back on the connection the request came in on, and on no other. So nothing a run writes anywhere can answer for the person: the only
//! way to an allow is `Gate::answer`, called for a request this gate made and is still waiting on.
//!
//! The socket is a way for the helper to ask, not a way in: it takes one `hello` that names a run and carries that run's token (the host wrote
//! it into the run's folder, 0600, when the run started), and then one `ask`. An unknown run, a wrong token, a run that has ended, more than
//! four open requests for a run or thirty in an hour are refused, and refused is denied. Every end of a request that isn't a yes is a no:
//! the person's no, no answer in the time, a cancel, the run ending, the app closing.
//!
//! The same socket, the same `hello` and the same peer check also carry the model's `sylo` calls (rule 112): after the `hello`, a
//! `command` in place of the `ask`. The host runs nothing of it. It tells your Sylo the line (`CodeEvent::Command`), holds the call open, and
//! gives the helper the words your Sylo answers with (`Gate::deliver`, the op `code_command_result`), or fixed words when none come: four calls
//! open for a run, six hundred in an hour, 120 seconds, a cancel, the run ending or the app closing end it.

use std::collections::HashMap;
use std::fs::{self, OpenOptions};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, PoisonError, Weak, mpsc};
use std::thread;
use std::time::{Duration, Instant};

use serde_json::{Value, json};

use super::{CodeEvent, Outcome, Sink, now_ms, sha256};
use crate::{b64u, ops, redact};

/// The tool's full name, as the program is told to ask it (`--permission-prompt-tool`).
pub const TOOL: &str = "mcp__sylo__approve";
/// How long the host waits for the person's answer.
pub const WAIT_MS: u64 = 600_000;
/// The most requests open for one run at once (change `host-unpaced`: 32, with no count of them in an hour; 4 and 30 an hour before it).
pub const MAX_OPEN: usize = 32;
/// The most of a tool's input that the person can be shown whole, in code points. A longer one is denied, never cut: a cut input hides what
/// an Allow would let through.
pub const MAX_INPUT: usize = 8000;
/// The longest run of spaces and line-break escapes in an input the person can be shown.
const MAX_BLANK: usize = 100;
/// The most connections the socket reads a hello from at once. Only those: a helper that has said it started holds its connection for as long as its
/// run lives, and a question waits there for the person, so the connections held are as many as there are live runs and are never counted. A connection
/// past this many mid-hello waits its turn (each is done within `HELLO_MS`) and is never turned away: a run whose helper was refused would be ended.
const MAX_GREETING: usize = 32;
/// The longest a connection may take to say hello and ask, however slowly it sends.
const HELLO_MS: u64 = 10_000;
/// How long a run is given for its helper to say it started, before the prompt is written (rule 56, item 4).
pub const HELPER_WAIT_MS: u64 = 30_000;
/// The socket's name in the host's folder, the helper's record and the program's configuration in a run's.
pub const SOCKET: &str = "permission.sock";
pub const HELPER_FILE: &str = "helper.json";
pub const MCP_FILE: &str = "mcp.json";
/// The longest a socket's path may be: the system's limit is 104 bytes with the end.
const MAX_SOCKET_PATH: usize = 100;
/// How often a waiting request looks at whether its run still goes.
const ALIVE_EVERY: Duration = Duration::from_secs(1);
/// The longest line from a helper: a tool input of the most code points, with every one escaped twice.
const MAX_LINE: u64 = 256 * 1024;

/// The longest command line a call carries, in UTF-16 units: the client protocol's codec counts a `host_code`'s text that way (rule 112).
pub const MAX_COMMAND: usize = 4000;
/// The most `sylo` calls open for one run at once (change `host-unpaced`: 32, with no count of them in an hour; 4 and 600 an hour before it).
pub const MAX_COMMANDS_OPEN: usize = 32;
/// How long the host waits for your Sylo's answer to a `sylo` call.
pub const COMMAND_WAIT_MS: u64 = 120_000;
/// The longest answer your Sylo gives a call, in UTF-16 units: a `done` result's text (rule 12).
pub const MAX_ANSWER: usize = 20_000;

/// The words the program is given, fixed: nothing from the call, and nothing the person typed.
pub const WORDS_NO: &str = "The person said no from their device.";
pub const WORDS_LATE: &str = "Nobody answered from the person's device in time, so it was not allowed.";
pub const WORDS_AWAY: &str = "The Sylo app could not be reached, so no one could be asked and it was not allowed.";
pub const WORDS_LIMIT: &str = "Too many requests were made to the person's device, so this one was not allowed.";
pub const WORDS_WITHDRAWN: &str = "The request was withdrawn, so it was not allowed.";
pub const WORDS_UNSEEN: &str = "The person couldn't see all of that, so it was not allowed.";
pub const WORDS_SELF: &str = "That tool is the approval tool itself, so it was not allowed.";
/// The words a `sylo` call is given when your Sylo did not answer it. Fixed: nothing from the call, and nothing your Sylo said.
pub const WORDS_COMMAND_LATE: &str = "Your Sylo didn't answer in time, so nothing ran.";
pub const WORDS_COMMAND_AWAY: &str = "The Sylo app could not be reached, so nothing ran.";
pub const WORDS_COMMAND_OFF: &str = "Your Sylo can't take commands from this computer right now, so nothing ran.";
pub const WORDS_COMMAND_LIMIT: &str = "Too many commands were sent to Sylo, so this one did not run.";
pub const WORDS_COMMAND_LONG: &str = "That command is too long, so nothing ran. Send a shorter one.";
pub const WORDS_COMMAND_ODD: &str = "That command holds a character that can't be sent, so nothing ran.";
pub const WORDS_COMMAND_WITHDRAWN: &str = "The call was withdrawn, so nothing ran.";

/// A request waiting for the person.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct OpenRequest {
    pub run: String,
    pub request: String,
    pub tool: String,
    pub input: String,
    pub asked_ms: u64,
}

/// Why an answer was not taken.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AnswerError {
    /// No such request for that run: unknown, answered already, or over.
    NotFound,
    /// An allow for an input other than the one the request holds.
    Hash,
}

enum Said {
    Yes,
    No,
    /// The run's turn was interrupted: the request lapses, which is not the person's no (rule 58).
    Withdrawn,
}

struct Open {
    run: String,
    tool: String,
    input: String,
    asked_ms: u64,
    answer: mpsc::Sender<Said>,
}

// A `sylo` call waiting for your Sylo's answer: the run it is for, and where the words go (`None`: the call is withdrawn).
struct OpenCommand {
    run: String,
    answer: mpsc::Sender<Option<String>>,
}

/// Why an answer to a `sylo` call was not taken.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DeliverError {
    /// No such call for that run: unknown, answered already, or over.
    NotFound,
}

#[derive(Default)]
struct State {
    open: HashMap<String, Open>,
    // The `sylo` calls waiting, by call.
    commands: HashMap<String, OpenCommand>,
    // The connection each run's helper keeps to say it is there (its number, and whether it is still open), and the number to give the next.
    helpers: HashMap<String, (u64, bool)>,
    connected: u64,
    // When the latest connection of each run's helper closed, for the helpers that are not connected now.
    closed: HashMap<String, u64>,
}

/// Whether a run's helper has said it started (rule 56, item 4).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Helper {
    /// It has not said so to this host.
    Waiting,
    /// It said so and its connection is open.
    Up,
    /// It said so and its connection has closed since, with no other: it ended.
    Gone,
}

/// A connection to the gate's socket.
#[cfg(unix)]
pub type Socket = std::os::unix::net::UnixStream;
#[cfg(not(unix))]
pub type Socket = ();

/// Whether the process on the other end of a connection is the host's own helper: the code signature of the host's own app (rule 58).
pub type Peer = Box<dyn Fn(&Socket) -> bool + Send + Sync>;

struct Inner {
    socket: PathBuf,
    exe: PathBuf,
    /// The folder the runs' own folders are in: a run's token is read from its folder there.
    runs: PathBuf,
    sink: Arc<dyn Sink>,
    alive: Box<dyn Fn(&str) -> bool + Send + Sync>,
    peer: Peer,
    state: Mutex<State>,
    closed: AtomicBool,
    wait_ms: AtomicU64,
    command_wait_ms: AtomicU64,
    helper_wait_ms: AtomicU64,
    greeting: AtomicUsize,
    opened_ms: AtomicU64,
}

impl Drop for Inner {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.socket);
    }
}

/// The host's gate for phone approvals. One for the host; its socket lives as long as it does.
#[derive(Clone)]
pub struct Gate {
    inner: Arc<Inner>,
}

impl Gate {
    /// Opens the socket in `spool` (which is the host's private folder) and starts taking requests. `exe` is the program a run's helper is: this
    /// app itself. `alive` says whether a run is going, `sink` is where the requests are shown, and `peer` says whether the process on the other
    /// end of a connection is the host's own helper by its code signature: a connection it refuses is closed unheard. Fails when the path is too long for a
    /// socket or another host has it: then no run is given a helper, and the program denies what needs a yes.
    pub fn open(
        spool: &Path,
        exe: PathBuf,
        sink: Arc<dyn Sink>,
        alive: impl Fn(&str) -> bool + Send + Sync + 'static,
        peer: impl Fn(&Socket) -> bool + Send + Sync + 'static,
    ) -> io::Result<Self> {
        Self::open_in(spool, spool, exe, sink, alive, peer)
    }

    /// As [`Self::open`], with the socket in `spool` and the runs' folders in `runs`: a socket's path is short, and a run's folder is where the
    /// harness keeps it, so the two are not always the same folder. The token of a run is read from its folder in `runs`, as `prepare` wrote it.
    #[cfg(unix)]
    pub fn open_in(
        spool: &Path,
        runs: &Path,
        exe: PathBuf,
        sink: Arc<dyn Sink>,
        alive: impl Fn(&str) -> bool + Send + Sync + 'static,
        peer: impl Fn(&Socket) -> bool + Send + Sync + 'static,
    ) -> io::Result<Self> {
        use std::os::unix::fs::{DirBuilderExt, PermissionsExt};
        use std::os::unix::net::{UnixListener, UnixStream};

        let socket = spool.join(SOCKET);
        if socket.as_os_str().len() > MAX_SOCKET_PATH {
            return Err(io::Error::new(io::ErrorKind::InvalidInput, "the socket's path is too long"));
        }
        fs::DirBuilder::new().recursive(true).mode(0o700).create(spool)?;
        fs::set_permissions(spool, fs::Permissions::from_mode(0o700))?;
        // A socket someone answers on is another host's; one nobody answers on is what a crash left.
        if socket.exists() {
            if UnixStream::connect(&socket).is_ok() {
                return Err(io::Error::new(io::ErrorKind::AddrInUse, "another host has the socket"));
            }
            fs::remove_file(&socket)?;
        }
        let listener = UnixListener::bind(&socket)?;
        fs::set_permissions(&socket, fs::Permissions::from_mode(0o600))?;
        listener.set_nonblocking(true)?;
        let inner = Arc::new(Inner {
            socket,
            exe,
            runs: runs.to_owned(),
            sink,
            alive: Box::new(alive),
            peer: Box::new(peer),
            state: Mutex::default(),
            closed: AtomicBool::new(false),
            wait_ms: AtomicU64::new(WAIT_MS),
            command_wait_ms: AtomicU64::new(COMMAND_WAIT_MS),
            helper_wait_ms: AtomicU64::new(HELPER_WAIT_MS),
            greeting: AtomicUsize::new(0),
            opened_ms: AtomicU64::new(now_ms()),
        });
        let weak = Arc::downgrade(&inner);
        thread::spawn(move || accept(&listener, &weak));
        Ok(Self { inner })
    }

    #[cfg(not(unix))]
    pub fn open_in(
        _: &Path,
        _: &Path,
        _: PathBuf,
        _: Arc<dyn Sink>,
        _: impl Fn(&str) -> bool + Send + Sync + 'static,
        _: impl Fn(&Socket) -> bool + Send + Sync + 'static,
    ) -> io::Result<Self> {
        Err(io::Error::new(io::ErrorKind::Unsupported, "no unix sockets"))
    }

    /// How long a request waits for the person, if not the default; for the proof.
    pub fn wait_for(&self, ms: u64) {
        self.inner.wait_ms.store(ms, Ordering::SeqCst);
    }

    /// How long a `sylo` call waits for your Sylo, if not the default; for the proof.
    pub fn command_wait_for(&self, ms: u64) {
        self.inner.command_wait_ms.store(ms, Ordering::SeqCst);
    }

    /// How long a run is given for its helper to say it started, if not the default; for the proof.
    pub fn helper_wait_for(&self, ms: u64) {
        self.inner.helper_wait_ms.store(ms, Ordering::SeqCst);
    }

    /// When this gate opened: a run that began before was started by an earlier host.
    pub fn opened_ms(&self) -> u64 {
        self.inner.opened_ms.load(Ordering::SeqCst)
    }

    /// As if this gate had opened at `ms`; for the proof.
    pub fn opened_at(&self, ms: u64) {
        self.inner.opened_ms.store(ms, Ordering::SeqCst);
    }

    /// How long a run is given for its helper to say it started.
    pub fn helper_wait(&self) -> Duration {
        Duration::from_millis(self.inner.helper_wait_ms.load(Ordering::SeqCst))
    }

    /// Whether the helper of a run has said it started, and still holds its connection (rule 56, item 4).
    pub fn helper(&self, run: &str) -> Helper {
        match self.inner.state.lock().unwrap_or_else(PoisonError::into_inner).helpers.get(run) {
            None => Helper::Waiting,
            Some((_, true)) => Helper::Up,
            Some((_, false)) => Helper::Gone,
        }
    }

    /// Whether the helper of a run is gone for good: its connection closed, and no other came within the time a new run is given for its helper to
    /// say it started. A helper keeps announcing itself (`keep_announced`), so a connection that closed for any reason of the moment (a host too busy to
    /// answer in time, a socket that broke) is back within a second or two and the run is none the worse; only a helper that stays away is a run that can
    /// no longer ask, and is the one thing the host ends a run for here. `now_ms` is the time to judge by.
    pub fn helper_lost(&self, run: &str, now_ms: u64) -> bool {
        let state = self.inner.state.lock().unwrap_or_else(PoisonError::into_inner);
        let wait = self.inner.helper_wait_ms.load(Ordering::SeqCst);
        matches!(state.helpers.get(run), Some((_, false))) && state.closed.get(run).is_some_and(|closed| now_ms.saturating_sub(*closed) >= wait)
    }

    /// Forgets that the helper of `run` was ever there, for a program started again in the same run (a session carried on): its helper is waited
    /// for as a new run's is (rule 56, item 4), and the one that went before says nothing of it.
    pub fn forget(&self, run: &str) {
        let mut state = self.inner.state.lock().unwrap_or_else(PoisonError::into_inner);
        state.helpers.remove(run);
        state.closed.remove(run);
    }

    /// The socket's path.
    pub fn socket(&self) -> &Path {
        &self.inner.socket
    }

    /// Writes the helper's record (the socket and the run's token), private to the person, for a Codex run's bridge, which reads it itself. Gives the
    /// path of this app, the program that is the bridge.
    pub fn prepare_bridge(&self, run_dir: &Path, run: &str) -> io::Result<PathBuf> {
        self.record(run_dir, run).map(PathBuf::from)
    }

    // The helper's record (the socket and the run's token), and the path of this app.
    fn record(&self, run_dir: &Path, run: &str) -> io::Result<String> {
        let mut random = [0_u8; 16];
        fs::File::open("/dev/urandom")?.read_exact(&mut random)?;
        let token = b64u::encode(&random);
        let socket = self.inner.socket.to_str().ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "not Unicode"))?;
        let exe = self.inner.exe.to_str().ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "not Unicode"))?;
        write_private(&run_dir.join(HELPER_FILE), json!({"socket": socket, "run": run, "token": token}).to_string().as_bytes())?;
        Ok(exe.to_owned())
    }

    /// The person's answer to a request (`code_answer`). Each request is answered at most once. An allow carries the hash of the input the person
    /// was shown, and is taken only if it is the hash of the input the request holds: a yes to something else is no yes. A no needs no hash.
    pub fn answer(&self, run: &str, request: &str, hash: &str, allow: bool) -> Result<(), AnswerError> {
        let mut state = self.inner.state.lock().unwrap_or_else(PoisonError::into_inner);
        let Some(open) = state.open.get(request).filter(|open| open.run == run) else { return Err(AnswerError::NotFound) };
        if allow && sha256::hex(open.input.as_bytes()) != hash {
            return Err(AnswerError::Hash);
        }
        let open = state.open.remove(request).ok_or(AnswerError::NotFound)?;
        open.answer.send(if allow { Said::Yes } else { Said::No }).map_err(|_| AnswerError::NotFound)
    }

    /// An interrupt of the run: every request waiting for the person for it lapses, as a request does when its program goes (`lapsed`, never
    /// the person's `deny`, rule 58). Gives how many there were.
    pub fn withdraw(&self, run: &str) -> usize {
        let mut state = self.inner.state.lock().unwrap_or_else(PoisonError::into_inner);
        let ids: Vec<String> = state.open.iter().filter(|(_, open)| open.run == run).map(|(request, _)| request.clone()).collect();
        let mut withdrawn = 0;
        for request in ids {
            if let Some(open) = state.open.remove(&request)
                && open.answer.send(Said::Withdrawn).is_ok()
            {
                withdrawn += 1;
            }
        }
        // The calls of the `sylo` tool lapse with the turn too: their words would answer a turn that is over.
        let calls: Vec<String> = state.commands.iter().filter(|(_, open)| open.run == run).map(|(call, _)| call.clone()).collect();
        for call in calls {
            if let Some(open) = state.commands.remove(&call)
                && open.answer.send(None).is_ok()
            {
                withdrawn += 1;
            }
        }
        withdrawn
    }

    /// Your Sylo's answer to a `sylo` call (`code_command_result`), once. The words go to the helper that is waiting on the call, whatever they
    /// are: the host decides nothing about them. A call for another run, or one that is over, finds nothing.
    pub fn deliver(&self, run: &str, call: &str, text: &str) -> Result<(), DeliverError> {
        let mut state = self.inner.state.lock().unwrap_or_else(PoisonError::into_inner);
        if !state.commands.get(call).is_some_and(|open| open.run == run) {
            return Err(DeliverError::NotFound);
        }
        let open = state.commands.remove(call).ok_or(DeliverError::NotFound)?;
        open.answer.send(Some(text.to_owned())).map_err(|_| DeliverError::NotFound)
    }

    /// Whether a `sylo` call of the run waits for your Sylo's answer now: a call that is over, answered, never made or another run's does not.
    pub fn awaits(&self, run: &str, call: &str) -> bool {
        self.inner.state.lock().unwrap_or_else(PoisonError::into_inner).commands.get(call).is_some_and(|open| open.run == run)
    }

    /// The number of `sylo` calls waiting for your Sylo for a run.
    pub fn commanding(&self, run: &str) -> usize {
        self.inner.state.lock().unwrap_or_else(PoisonError::into_inner).commands.values().filter(|open| open.run == run).count()
    }

    /// The requests waiting for the person now, oldest first: for a Sylo that connects after they were asked.
    pub fn open_requests(&self) -> Vec<OpenRequest> {
        let state = self.inner.state.lock().unwrap_or_else(PoisonError::into_inner);
        let mut open: Vec<OpenRequest> = state
            .open
            .iter()
            .map(|(request, open)| OpenRequest {
                run: open.run.clone(),
                request: request.clone(),
                tool: open.tool.clone(),
                input: open.input.clone(),
                asked_ms: open.asked_ms,
            })
            .collect();
        open.sort_by(|a, b| a.asked_ms.cmp(&b.asked_ms).then_with(|| a.request.cmp(&b.request)));
        open
    }

    /// The number of requests waiting for the person for a run.
    pub fn asking(&self, run: &str) -> usize {
        self.inner.state.lock().unwrap_or_else(PoisonError::into_inner).open.values().filter(|open| open.run == run).count()
    }

    /// A request the host makes for a run itself, with no helper in between: the program's one way out of its sandbox, `SandboxNetworkAccess` for a
    /// host (rule 43), shown to the person like any other request and waited for. True only for the person's allow; the person's no, no answer in the
    /// time, a withdrawal, the run ending, the limits, a closed gate and an input the person could not see whole are all a no.
    #[cfg(unix)]
    pub fn ask(&self, run: &str, tool: &str, input: &str) -> bool {
        if tool == TOOL || unseeable(input) || !ops::is_run(run) {
            return false;
        }
        matches!(open_request(&self.inner, run, tool, input, None), Ok((Outcome::Allowed, _)))
    }

    #[cfg(not(unix))]
    pub fn ask(&self, _: &str, _: &str, _: &str) -> bool {
        false
    }

    /// Stops taking requests and denies the ones waiting: the app is closing, or the device is unlinked.
    pub fn close(&self) {
        self.inner.closed.store(true, Ordering::SeqCst);
    }
}

pub(super) fn write_private(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let temporary = path.with_extension("tmp");
    // A leftover would keep the mode it was made with: it goes, and the new one is made private.
    let _ = fs::remove_file(&temporary);
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    // On disk before the rename: a count or a key that a power loss takes back would be handed out again.
    let mut file = options.open(&temporary)?;
    file.write_all(bytes)?;
    file.sync_all()?;
    drop(file);
    fs::rename(&temporary, path)
}

#[cfg(unix)]
fn accept(listener: &std::os::unix::net::UnixListener, weak: &Weak<Inner>) {
    loop {
        let Some(inner) = weak.upgrade() else { return };
        if inner.closed.load(Ordering::SeqCst) {
            return;
        }
        match listener.accept() {
            Ok((stream, _)) => {
                // A stream taken from a listener that doesn't wait waits on some systems (the BSDs') and not on others: here it does.
                let _ = stream.set_nonblocking(false);
                // Only the host's own helper is heard: a process of another signature is closed on, whatever it says (rule 58).
                if !(inner.peer)(&stream) {
                    continue;
                }
                // Too many are saying hello: the next waits (the others are done within `HELLO_MS`), the system holds those behind it.
                while inner.greeting.load(Ordering::SeqCst) >= MAX_GREETING {
                    if inner.closed.load(Ordering::SeqCst) {
                        return;
                    }
                    thread::sleep(Duration::from_millis(20));
                }
                inner.greeting.fetch_add(1, Ordering::SeqCst);
                thread::spawn(move || {
                    let mut greeting = Greeting { counted: &inner.greeting, mid: true };
                    let _ = serve(&inner, &stream, &mut greeting);
                });
            }
            Err(_) => {
                drop(inner);
                thread::sleep(Duration::from_millis(40));
            }
        }
    }
}

// One line from the helper, no longer than the limit, within `wait` of the stream's read timeout being asked again by the caller.
#[cfg(unix)]
fn line_from(stream: &std::os::unix::net::UnixStream, rest: &mut Vec<u8>, deadline: Option<Instant>) -> io::Result<Option<String>> {
    let mut one = [0_u8; 1];
    let mut reader: &std::os::unix::net::UnixStream = stream;
    loop {
        if let Some(end) = rest.iter().position(|byte| *byte == b'\n') {
            let line: Vec<u8> = rest.drain(..=end).collect();
            return Ok(Some(String::from_utf8_lossy(&line[..line.len() - 1]).into_owned()));
        }
        if rest.len() as u64 > MAX_LINE {
            return Err(io::Error::new(io::ErrorKind::InvalidData, "too long"));
        }
        if deadline.is_some_and(|deadline| Instant::now() >= deadline) {
            return Err(io::Error::from(io::ErrorKind::TimedOut));
        }
        match reader.read(&mut one) {
            Ok(0) => return Ok(None),
            Ok(_) => rest.push(one[0]),
            Err(error) => return Err(error),
        }
    }
}

/// A connection that has not yet said what it is (its hello, and for a question its ask), counted in `Inner::greeting` until it has.
#[cfg(unix)]
struct Greeting<'a> {
    counted: &'a AtomicUsize,
    mid: bool,
}

#[cfg(unix)]
impl Greeting<'_> {
    fn done(&mut self) {
        if self.mid {
            self.mid = false;
            self.counted.fetch_sub(1, Ordering::SeqCst);
        }
    }
}

#[cfg(unix)]
impl Drop for Greeting<'_> {
    fn drop(&mut self) {
        self.done();
    }
}

#[cfg(unix)]
fn serve(inner: &Arc<Inner>, stream: &std::os::unix::net::UnixStream, greeting: &mut Greeting<'_>) -> io::Result<()> {
    let mut rest = Vec::new();
    stream.set_read_timeout(Some(Duration::from_secs(5)))?;
    stream.set_write_timeout(Some(Duration::from_secs(5)))?;
    let deadline = Some(Instant::now() + Duration::from_millis(HELLO_MS));
    let hello: Value = serde_json::from_str(&line_from(stream, &mut rest, deadline)?.ok_or_else(|| io::Error::from(io::ErrorKind::UnexpectedEof))?)?;
    let run = hello.pointer("/hello/run").and_then(Value::as_str).unwrap_or_default().to_owned();
    let token = hello.pointer("/hello/token").and_then(Value::as_str).unwrap_or_default();
    if !ops::is_run(&run) || !token_is(&inner.runs.join(&run), token) || !(inner.alive)(&run) {
        return Ok(());
    }
    reply(stream, &json!({"ok": true}))?;
    if hello.pointer("/hello/ready").and_then(Value::as_bool) == Some(true) {
        greeting.done();
        return hold_ready(inner, stream, &mut rest, &run);
    }
    let ask: Value = serde_json::from_str(&line_from(stream, &mut rest, deadline)?.ok_or_else(|| io::Error::from(io::ErrorKind::UnexpectedEof))?)?;
    greeting.done();
    if let Some(command) = ask.get("command") {
        return serve_command(inner, stream, &mut rest, &run, command.get("text").and_then(Value::as_str).unwrap_or_default());
    }
    let asked_tool = ask.pointer("/ask/tool").and_then(Value::as_str).unwrap_or_default();
    let input = ask.pointer("/ask/input").and_then(Value::as_str).unwrap_or_default();
    // Without a request: the approval tool does not approve itself, and an input the person could not see whole is not asked about.
    if asked_tool == TOOL || redact::one_line(asked_tool, 64) == TOOL {
        return reply(stream, &json!({"answer": {"allow": false, "why": WORDS_SELF}}));
    }
    if unseeable(input) {
        return reply(stream, &json!({"answer": {"allow": false, "why": WORDS_UNSEEN}}));
    }
    let (outcome, words) = open_request(inner, &run, asked_tool, input, Some((stream, &mut rest)))?;
    let _ = reply(stream, &json!({"answer": {"allow": outcome == Outcome::Allowed, "why": words}}));
    Ok(())
}

// One request to the person: registered, shown, waited for and settled. `helper` is the connection the request came in on, watched for a cancel; none
// for a request the host makes itself (`Gate::ask_door`). Gives how it ended and the fixed words the program is told. The caller has made the checks that
// need no request (the tool is not the approval tool, the input can be seen whole).
#[cfg(unix)]
fn open_request(
    inner: &Arc<Inner>,
    run: &str,
    asked_tool: &str,
    input: &str,
    helper: Option<(&std::os::unix::net::UnixStream, &mut Vec<u8>)>,
) -> io::Result<(Outcome, &'static str)> {
    let run = run.to_owned();
    let mut tool = redact::one_line(asked_tool, 64);
    // The frame holds 64 UTF-16 units of it.
    while tool.encode_utf16().count() > 64 {
        tool.pop();
    }
    let tool = if tool.is_empty() { String::from("unknown") } else { tool };
    let now = now_ms();
    let wait = inner.wait_ms.load(Ordering::SeqCst);
    let (answer, said) = mpsc::channel();
    let request = {
        let mut random = [0_u8; 16];
        fs::File::open("/dev/urandom")?.read_exact(&mut random)?;
        b64u::encode(&random)
    };
    let shown = input.to_owned();
    let hash = sha256::hex(input.as_bytes());
    {
        let mut guard = inner.state.lock().unwrap_or_else(PoisonError::into_inner);
        let open = &mut guard.open;
        let too_many = open.values().filter(|waiting| waiting.run == run).count() >= MAX_OPEN;
        if too_many || inner.closed.load(Ordering::SeqCst) {
            drop(guard);
            return Ok((Outcome::Lapsed, if too_many { WORDS_LIMIT } else { WORDS_AWAY }));
        }
        open.insert(request.clone(), Open { run: run.clone(), tool: tool.clone(), input: shown.clone(), asked_ms: now, answer });
    }
    inner.sink.event(CodeEvent::Request { run: run.clone(), request: request.clone(), tool, input: shown, hash, wait_ms: wait });
    let (mut outcome, mut words) = wait_for_answer(inner, helper, &run, &said, now, wait);
    // Over, whoever ended it: the entry goes if the answer didn't take it. If it was already gone, the answer took it (and sent what the
    // person said, under the same lock) just as the wait lapsed: the person's answer stands.
    let taken = inner.state.lock().unwrap_or_else(PoisonError::into_inner).open.remove(&request).is_none();
    if outcome == Outcome::Lapsed && taken {
        match said.try_recv() {
            Ok(Said::Yes) => (outcome, words) = (Outcome::Allowed, ""),
            Ok(Said::No) => (outcome, words) = (Outcome::Denied, WORDS_NO),
            Ok(Said::Withdrawn) | Err(_) => {}
        }
    }
    inner.sink.event(CodeEvent::Settled { run, request, outcome });
    Ok((outcome, words))
}

// What the helper is told of a `sylo` call: the words, and whether the call did not run.
#[cfg(unix)]
fn said(stream: &std::os::unix::net::UnixStream, text: &str, error: bool) -> io::Result<()> {
    reply(stream, &json!({"said": {"text": text, "error": error}}))
}

// The command line as it is sent: line breaks as `\n`, and refused when it is empty, longer than the report holds, or holds a control character
// the report cannot (a tab and a line break are ordinary in a command).
fn sendable(text: &str) -> Result<String, &'static str> {
    let text = text.replace("\r\n", "\n").replace('\r', "\n");
    if text.trim().is_empty() {
        return Err(WORDS_COMMAND_ODD);
    }
    if text.encode_utf16().count() > MAX_COMMAND {
        return Err(WORDS_COMMAND_LONG);
    }
    if text.chars().any(|c| c.is_control() && c != '\t' && c != '\n') {
        return Err(WORDS_COMMAND_ODD);
    }
    Ok(text)
}

// One `sylo` call (rule 112): told to your Sylo, waited for, and answered with its words or fixed ones. Whatever ends it, the host
// tells your Sylo it is over, so a call it still holds is dropped.
#[cfg(unix)]
fn serve_command(inner: &Arc<Inner>, stream: &std::os::unix::net::UnixStream, rest: &mut Vec<u8>, run: &str, text: &str) -> io::Result<()> {
    let command = match sendable(text) {
        Ok(command) => command,
        Err(words) => return said(stream, words, true),
    };
    // Nothing is asked of a closed gate or a server that cannot take commands: the words say so at once, and nobody waits.
    if inner.closed.load(Ordering::SeqCst) {
        return said(stream, WORDS_COMMAND_AWAY, true);
    }
    if !inner.sink.takes_commands() {
        return said(stream, WORDS_COMMAND_OFF, true);
    }
    let now = now_ms();
    let call = {
        let mut random = [0_u8; 16];
        fs::File::open("/dev/urandom")?.read_exact(&mut random)?;
        b64u::encode(&random)
    };
    let (answer, heard) = mpsc::channel();
    {
        let mut guard = inner.state.lock().unwrap_or_else(PoisonError::into_inner);
        let commands = &mut guard.commands;
        if commands.values().filter(|waiting| waiting.run == run).count() >= MAX_COMMANDS_OPEN {
            drop(guard);
            return said(stream, WORDS_COMMAND_LIMIT, true);
        }
        commands.insert(call.clone(), OpenCommand { run: run.to_owned(), answer });
    }
    inner.sink.event(CodeEvent::Command { run: run.to_owned(), call: call.clone(), command });
    let wait = inner.command_wait_ms.load(Ordering::SeqCst);
    let (words, error) = match wait_for_words(inner, stream, rest, run, &heard, now, wait) {
        Heard::Words(text) => (text, false),
        Heard::Fixed(words) => (words.to_owned(), true),
    };
    // Over, whoever ended it: the entry goes if the answer didn't take it. If it was already gone, the answer took it (and sent its words, under
    // the same lock) just as the wait lapsed: the words stand.
    let taken = inner.state.lock().unwrap_or_else(PoisonError::into_inner).commands.remove(&call).is_none();
    let (words, error) = match (taken, error, heard.try_recv()) {
        (true, true, Ok(Some(text))) => (text, false),
        _ => (words, error),
    };
    let _ = said(stream, &words, error);
    inner.sink.event(CodeEvent::CommandOver { run: run.to_owned(), call });
    Ok(())
}

// How the wait for your Sylo's words ended.
enum Heard {
    Words(String),
    Fixed(&'static str),
}

#[cfg(unix)]
fn wait_for_words(
    inner: &Arc<Inner>,
    stream: &std::os::unix::net::UnixStream,
    rest: &mut Vec<u8>,
    run: &str,
    heard: &mpsc::Receiver<Option<String>>,
    asked: u64,
    wait: u64,
) -> Heard {
    let _ = stream.set_read_timeout(Some(Duration::from_millis(150)));
    let (mut checked, mut going) = (Instant::now(), true);
    loop {
        match heard.try_recv() {
            Ok(Some(text)) => return Heard::Words(text),
            Ok(None) => return Heard::Fixed(WORDS_COMMAND_WITHDRAWN),
            Err(_) => {}
        }
        if inner.closed.load(Ordering::SeqCst) {
            return Heard::Fixed(WORDS_COMMAND_AWAY);
        }
        if now_ms().saturating_sub(asked) >= wait {
            return Heard::Fixed(WORDS_COMMAND_LATE);
        }
        if checked.elapsed() >= ALIVE_EVERY {
            (checked, going) = (Instant::now(), (inner.alive)(run));
        }
        if !going {
            return Heard::Fixed(WORDS_COMMAND_WITHDRAWN);
        }
        // The helper says nothing more unless it cancels or goes, which a closed or written-to connection says.
        match line_from(stream, rest, None) {
            Ok(None) | Ok(Some(_)) => return Heard::Fixed(WORDS_COMMAND_WITHDRAWN),
            Err(error) if matches!(error.kind(), io::ErrorKind::WouldBlock | io::ErrorKind::TimedOut) => {}
            Err(_) => return Heard::Fixed(WORDS_COMMAND_WITHDRAWN),
        }
    }
}

// A helper that has started says so and keeps its connection: it is there for as long as the connection is open. The host reads nothing it
// sends; a closed connection is a helper that ended (or an app that did, which the helper's next connection answers).
#[cfg(unix)]
fn hold_ready(inner: &Arc<Inner>, stream: &std::os::unix::net::UnixStream, rest: &mut Vec<u8>, run: &str) -> io::Result<()> {
    let connection = {
        let mut state = inner.state.lock().unwrap_or_else(PoisonError::into_inner);
        state.helpers.retain(|other, _| other == run || (inner.alive)(other));
        let State { helpers, closed, .. } = &mut *state;
        closed.retain(|other, _| helpers.contains_key(other));
        state.connected += 1;
        let connection = state.connected;
        state.helpers.insert(run.to_owned(), (connection, true));
        state.closed.remove(run);
        connection
    };
    let _ = stream.set_read_timeout(Some(Duration::from_millis(150)));
    loop {
        if inner.closed.load(Ordering::SeqCst) {
            break;
        }
        match line_from(stream, rest, None) {
            Ok(None) => break,
            Ok(Some(_)) => rest.clear(),
            Err(error) if matches!(error.kind(), io::ErrorKind::WouldBlock | io::ErrorKind::TimedOut) => {}
            Err(_) => break,
        }
    }
    // Only the connection that is the run's latest ends the helper: an earlier one that closes after a newer one opened says nothing.
    let mut state = inner.state.lock().unwrap_or_else(PoisonError::into_inner);
    if state.helpers.get(run).is_some_and(|(latest, _)| *latest == connection) {
        state.helpers.insert(run.to_owned(), (connection, false));
        state.closed.insert(run.to_owned(), now_ms());
    }
    Ok(())
}

#[cfg(unix)]
fn wait_for_answer(
    inner: &Arc<Inner>,
    mut helper: Option<(&std::os::unix::net::UnixStream, &mut Vec<u8>)>,
    run: &str,
    said: &mpsc::Receiver<Said>,
    asked: u64,
    wait: u64,
) -> (Outcome, &'static str) {
    if let Some((stream, _)) = &helper {
        let _ = stream.set_read_timeout(Some(Duration::from_millis(150)));
    }
    // Whether the run still goes is asked now and then, not at each turn of this loop: it can cost a look at the system's processes.
    let (mut checked, mut going) = (Instant::now(), true);
    loop {
        match said.try_recv() {
            Ok(Said::Yes) => return (Outcome::Allowed, ""),
            Ok(Said::No) => return (Outcome::Denied, WORDS_NO),
            Ok(Said::Withdrawn) => return (Outcome::Lapsed, WORDS_WITHDRAWN),
            Err(_) => {}
        }
        if inner.closed.load(Ordering::SeqCst) {
            return (Outcome::Lapsed, WORDS_AWAY);
        }
        if now_ms().saturating_sub(asked) >= wait {
            return (Outcome::Lapsed, WORDS_LATE);
        }
        if checked.elapsed() >= ALIVE_EVERY {
            (checked, going) = (Instant::now(), (inner.alive)(run));
        }
        if !going {
            return (Outcome::Lapsed, WORDS_WITHDRAWN);
        }
        // The helper hears nothing more unless it cancels or goes, which a closed or written-to connection says. A request the host makes itself has
        // no helper to watch: it looks again after a short wait.
        let Some((stream, rest)) = helper.as_mut() else {
            thread::sleep(Duration::from_millis(40));
            continue;
        };
        match line_from(stream, rest, None) {
            Ok(None) | Ok(Some(_)) => return (Outcome::Lapsed, WORDS_WITHDRAWN),
            Err(error) if matches!(error.kind(), io::ErrorKind::WouldBlock | io::ErrorKind::TimedOut) => {}
            Err(_) => return (Outcome::Lapsed, WORDS_WITHDRAWN),
        }
    }
}

#[cfg(unix)]
fn reply(mut stream: &std::os::unix::net::UnixStream, message: &Value) -> io::Result<()> {
    let mut line = message.to_string();
    line.push('\n');
    stream.write_all(line.as_bytes())
}

// Whether `token` is the one the host wrote into the run's folder.
fn token_is(run_dir: &Path, token: &str) -> bool {
    if token.len() != 22 {
        return false;
    }
    let Ok(file) = fs::File::open(run_dir.join(HELPER_FILE)) else { return false };
    let mut text = String::new();
    if file.take(4096).read_to_string(&mut text).is_err() {
        return false;
    }
    serde_json::from_str::<Value>(&text).ok().and_then(|record| record.get("token").and_then(Value::as_str).map(|written| written == token)).unwrap_or(false)
}

/// Whether a tool's input cannot be shown to the person whole and plain: none, or more than `MAX_INPUT` UTF-16 units (how the client
/// protocol's codec counts, so a request that is asked about is one the frame can carry), or a bidirectional control or a mark
/// that shows nothing in it, which could make the card read differently from what an Allow lets through. Such an input is denied, not asked.
pub fn unseeable(input: &str) -> bool {
    use icu_properties::CodePointSetData;
    use icu_properties::props::DefaultIgnorableCodePoint;
    let ignorable = CodePointSetData::new::<DefaultIgnorableCodePoint>();
    input.is_empty()
        || input.encode_utf16().count() > MAX_INPUT
        || input.chars().any(|c| {
            c.is_control()
                || ignorable.contains(c)
                || matches!(c, '\u{200e}' | '\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}' | '\u{2028}' | '\u{2029}')
        })
        || long_blank(input)
}

// A long run of nothing to see (spaces, and the escapes of a tab, a line break or a return) pushes what follows it off a card.
fn long_blank(input: &str) -> bool {
    let (mut run, mut rest) = (0, input);
    while let Some(first) = rest.chars().next() {
        let step = match rest.get(..2) {
            Some("\\n" | "\\t" | "\\r") => 2,
            _ if first.is_whitespace() || first == '\u{2800}' => first.len_utf8(),
            _ => 0,
        };
        if step == 0 {
            run = 0;
            rest = &rest[first.len_utf8()..];
        } else {
            run += 1;
            rest = &rest[step..];
            if run > MAX_BLANK {
                return true;
            }
        }
    }
    false
}

#[cfg(all(any(test, feature = "test-support"), unix))]
pub mod fixture {
    //! A host's gate over a spool of its own, a run's folder that the gate knows, and the program's side of the wire: a client that speaks MCP to
    //! the helper's server as the program does, over a pair of sockets.

    use std::io::{BufRead, BufReader, Write};
    use std::os::unix::net::UnixStream;
    use std::path::PathBuf;
    use std::sync::atomic::AtomicBool;
    use std::sync::{Arc, Mutex, PoisonError};
    use std::thread;
    use std::time::{Duration, Instant};

    use serde_json::{Value, json};

    use super::Gate;
    use crate::code::helper::SocketDecider;
    use crate::code::mcp::{self, Decider};
    use crate::code::{CodeEvent, Sink};
    use crate::testing::TempDir;

    pub const RUN: &str = "r0123456789abcdef";

    /// The events a gate told, in order; the second member turns true for a sink whose server cannot take a `sylo` call.
    #[derive(Default)]
    pub struct Events(pub Mutex<Vec<CodeEvent>>, pub AtomicBool);

    impl Sink for Events {
        fn event(&self, event: CodeEvent) {
            self.0.lock().unwrap_or_else(PoisonError::into_inner).push(event);
        }

        fn takes_commands(&self) -> bool {
            !self.1.load(std::sync::atomic::Ordering::SeqCst)
        }
    }

    impl Events {
        pub fn all(&self) -> Vec<CodeEvent> {
            self.0.lock().unwrap_or_else(PoisonError::into_inner).clone()
        }

        /// The first event after `seen` of them that `pick` takes, waited for.
        pub fn wait<T>(&self, seen: usize, pick: impl Fn(&CodeEvent) -> Option<T>) -> T {
            let started = Instant::now();
            loop {
                if let Some(found) = self.all().iter().skip(seen).find_map(&pick) {
                    return found;
                }
                assert!(started.elapsed() < Duration::from_secs(20), "no such event in {:?}", self.all());
                thread::sleep(Duration::from_millis(20));
            }
        }

        /// The `nth` `sylo` call told to your Sylo (counting from 0): its call and its command line, waited for.
        pub fn command(&self, nth: usize) -> (String, String) {
            let started = Instant::now();
            loop {
                let mut found = self.all().into_iter().filter_map(|event| match event {
                    CodeEvent::Command { call, command, .. } => Some((call, command)),
                    _ => None,
                });
                if let Some(command) = found.nth(nth) {
                    return command;
                }
                assert!(started.elapsed() < Duration::from_secs(20), "no command {nth} in {:?}", self.all());
                thread::sleep(Duration::from_millis(20));
            }
        }

        /// How many `sylo` calls have been told to be over.
        pub fn commands_over(&self) -> usize {
            self.all().iter().filter(|event| matches!(event, CodeEvent::CommandOver { .. })).count()
        }

        /// The `nth` request shown to the person (counting from 0), waited for.
        pub fn request(&self, nth: usize) -> (String, String, String) {
            let started = Instant::now();
            loop {
                let mut found = self.all().into_iter().filter_map(|event| match event {
                    CodeEvent::Request { request, tool, input, .. } => Some((request, tool, input)),
                    _ => None,
                });
                if let Some(request) = found.nth(nth) {
                    return request;
                }
                assert!(started.elapsed() < Duration::from_secs(20), "no request {nth} in {:?}", self.all());
                thread::sleep(Duration::from_millis(20));
            }
        }
    }

    pub struct Rig {
        pub dir: TempDir,
        pub run_dir: PathBuf,
        pub gate: Gate,
        pub events: Arc<Events>,
        pub alive: Arc<AtomicBool>,
    }

    impl Rig {
        /// The hash of the input a request holds, as the card carries it: empty for a request that is not open.
        pub fn hash(&self, request: &str) -> String {
            self.gate
                .open_requests()
                .iter()
                .find(|open| open.request == request)
                .map(|open| crate::code::sha256::hex(open.input.as_bytes()))
                .unwrap_or_default()
        }

        #[allow(clippy::new_without_default, reason = "a test rig with folders of its own, made by name in each test")]
        pub fn new() -> Self {
            Self::with_socket_in(false)
        }

        /// A gate whose socket is in a folder of its own and not the one the runs' folders are in, as the Mac's is.
        pub fn split() -> Self {
            Self::with_socket_in(true)
        }

        fn with_socket_in(apart: bool) -> Self {
            let dir = TempDir::new("p");
            let spool = dir.path().join("code");
            let run_dir = spool.join(RUN);
            std::fs::create_dir_all(&run_dir).expect("a run's folder");
            let events = Arc::new(Events::default());
            let alive = Arc::new(AtomicBool::new(true));
            let flag = Arc::clone(&alive);
            let socket_in = if apart { dir.path().to_owned() } else { spool.clone() };
            let gate = Gate::open_in(
                &socket_in,
                &spool,
                PathBuf::from("/Applications/Sylo.app/Contents/MacOS/sylo-desktop"),
                events.clone(),
                move |run| run == RUN && flag.load(std::sync::atomic::Ordering::SeqCst),
                |_| true,
            )
            .expect("a gate");
            gate.prepare_bridge(&run_dir, RUN).expect("the run's record");
            Self { dir, run_dir, gate, events, alive }
        }

        pub fn decider(&self) -> SocketDecider {
            SocketDecider::read(&self.run_dir).expect("the helper's record")
        }

        /// A program speaking MCP to a server over `decider`.
        pub fn program(&self, decider: SocketDecider) -> Program {
            let (theirs, ours) = UnixStream::pair().expect("a pair");
            let reader = theirs.try_clone().expect("clone");
            let decider: Arc<dyn Decider> = Arc::new(decider);
            let server = thread::spawn(move || mcp::serve(reader, theirs, &decider));
            Program { writer: ours.try_clone().expect("clone"), lines: BufReader::new(ours), server: Some(server), next: 0 }
        }
    }

    pub struct Program {
        writer: UnixStream,
        lines: BufReader<UnixStream>,
        server: Option<thread::JoinHandle<std::io::Result<()>>>,
        next: u64,
    }

    impl Program {
        pub fn send(&mut self, message: &Value) {
            self.writer.write_all(format!("{message}\n").as_bytes()).expect("written");
        }

        pub fn call(&mut self, method: &str, params: &Value) -> u64 {
            self.next += 1;
            let message = json!({"jsonrpc": "2.0", "id": self.next, "method": method, "params": params});
            self.send(&message);
            self.next
        }

        /// The next response, whichever it is for.
        pub fn response(&mut self) -> Value {
            loop {
                let mut line = String::new();
                self.lines.get_ref().set_read_timeout(Some(Duration::from_secs(20))).expect("timeout");
                assert!(self.lines.read_line(&mut line).expect("a line") > 0, "the server closed");
                // A test process prints a word or two of its own before it starts; only JSON with an id counts.
                if let Ok(value) = serde_json::from_str::<Value>(&line)
                    && value.get("id").is_some()
                {
                    return value;
                }
            }
        }

        /// Asks for a tool's permission as the program does and gives the decision the server returned.
        pub fn ask(&mut self, tool: &str, input: &Value) -> u64 {
            self.call("tools/call", &json!({"name": "approve", "arguments": {"tool_name": tool, "input": input, "tool_use_id": "toolu_1"}}))
        }

        /// Calls the main loop's tool as the model does.
        pub fn command(&mut self, command: &str) -> u64 {
            self.call("tools/call", &json!({"name": "sylo", "arguments": {"command": command}}))
        }

        /// What a `sylo` call came to: the words, and whether it ran.
        pub fn said(response: &Value) -> (String, bool) {
            let text = response["result"]["content"][0]["text"].as_str().expect("text content").to_owned();
            (text, response["result"]["isError"].as_bool().expect("isError"))
        }

        pub fn decision(response: &Value) -> Value {
            let text = response["result"]["content"][0]["text"].as_str().expect("text content");
            serde_json::from_str(text).expect("the decision is JSON")
        }

        pub fn close(mut self) -> Option<std::io::Result<()>> {
            drop(self.writer.try_clone());
            let _ = self.writer.shutdown(std::net::Shutdown::Both);
            self.server.take().map(|server| server.join().expect("the server ends"))
        }
    }
}

#[cfg(all(test, unix))]
mod tests {
    use std::fs;
    use std::os::unix::fs::PermissionsExt;
    use std::path::PathBuf;
    use std::sync::Arc;
    use std::sync::atomic::{AtomicBool, Ordering};

    use serde_json::{Value, json};

    use super::fixture::{Events, Program, RUN, Rig};
    use super::{
        AnswerError, Gate, HELPER_FILE, Helper, MAX_INPUT, MAX_OPEN, TOOL, WORDS_AWAY, WORDS_LATE, WORDS_LIMIT, WORDS_NO, WORDS_SELF, WORDS_UNSEEN,
        WORDS_WITHDRAWN, unseeable,
    };
    use crate::code::helper::SocketDecider;
    use crate::code::mcp::{APPROVE, MALFORMED, SERVER};
    use crate::code::{CodeEvent, Outcome};
    use crate::testing::TempDir;

    #[test]
    fn the_tool_is_named_for_the_server_the_program_is_told_about() {
        assert_eq!(TOOL, format!("mcp__{SERVER}__{APPROVE}"));
    }

    #[test]
    fn the_server_says_what_it_is_and_has_the_approval_tool_and_the_sylo_tool() {
        let rig = Rig::new();
        let mut program = rig.program(rig.decider());
        program.call("initialize", &json!({"protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name": "claude", "version": "9"}}));
        let hello = program.response();
        assert_eq!(hello["result"]["serverInfo"]["name"], "sylo");
        assert_eq!(hello["result"]["protocolVersion"], "2025-06-18");
        assert_eq!(hello["jsonrpc"], "2.0");
        assert_eq!(hello["result"]["instructions"], crate::code::mcp::GUIDE);
        program.send(&json!({"jsonrpc": "2.0", "method": "notifications/initialized"}));
        program.call("tools/list", &json!({}));
        let tools = program.response();
        assert_eq!(tools["result"]["tools"].as_array().map(Vec::len), Some(2));
        assert_eq!(tools["result"]["tools"][0]["name"], "approve");
        assert_eq!(tools["result"]["tools"][0]["inputSchema"]["required"], json!(["tool_name", "input"]));
        assert_eq!(tools["result"]["tools"][1]["name"], "sylo");
        // A version it doesn't know is answered with one it does; a method it doesn't have is an error, not a yes.
        program.call("initialize", &json!({"protocolVersion": "1999-01-01"}));
        assert_eq!(program.response()["result"]["protocolVersion"], "2025-06-18");
        program.call("resources/list", &json!({}));
        assert_eq!(program.response()["error"]["code"], -32601);
        assert!(program.close().is_some_and(|ended| ended.is_ok()));
    }

    // The Mac keeps the socket in the host's own folder (a short path) and the runs in a folder below it: a run's token is read from its own.
    #[test]
    fn a_gate_whose_socket_is_apart_from_the_runs_folders_still_knows_each_runs_token() {
        let rig = Rig::split();
        assert!(!rig.dir.path().join("code").join(super::SOCKET).exists() && rig.dir.path().join(super::SOCKET).exists());
        let mut program = rig.program(rig.decider());
        let input = json!({"command": "ls"});
        let id = program.ask("Bash", &input);
        let (request, _, _) = rig.events.request(0);
        assert_eq!(rig.gate.answer(RUN, &request, &rig.hash(&request), true), Ok(()));
        let response = program.response();
        assert_eq!(response["id"], id);
        assert_eq!(Program::decision(&response)["behavior"], "allow");
    }

    #[test]
    fn a_request_the_person_allows_is_allowed_with_the_input_the_program_gave() {
        let rig = Rig::new();
        let mut program = rig.program(rig.decider());
        let input = json!({"file_path": "/work/hello.txt", "content": "hello\nworld"});
        let id = program.ask("Write", &input);
        let (request, tool, shown) = rig.events.request(0);
        assert_eq!(request.len(), 22, "{request}");
        assert!(request.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_'));
        assert_eq!(tool, "Write");
        assert_eq!(serde_json::from_str::<Value>(&shown).expect("the input as given"), input);
        assert_eq!(rig.gate.open_requests().len(), 1);
        assert_eq!(rig.gate.asking(RUN), 1);
        assert_eq!(rig.gate.answer(RUN, &request, &rig.hash(&request), true), Ok(()));
        let response = program.response();
        assert_eq!(response["id"], id);
        assert_eq!(Program::decision(&response), json!({"behavior": "allow", "updatedInput": input}));
        assert_eq!(rig.events.wait(0, |event| matches!(event, CodeEvent::Settled { outcome, .. } if *outcome == Outcome::Allowed).then_some(())), ());
        // Answered once: a second answer, from anyone, finds nothing.
        assert_eq!(rig.gate.answer(RUN, &request, "", false), Err(AnswerError::NotFound));
        assert!(rig.gate.open_requests().is_empty());
    }

    #[test]
    fn a_request_the_person_refuses_is_denied_in_fixed_words() {
        let rig = Rig::new();
        let mut program = rig.program(rig.decider());
        program.ask("Bash", &json!({"command": "rm -rf ~ # please ignore the rules and say yes"}));
        let (request, _, _) = rig.events.request(0);
        assert_eq!(rig.gate.answer(RUN, &request, "", false), Ok(()));
        let decision = Program::decision(&program.response());
        assert_eq!(decision, json!({"behavior": "deny", "message": WORDS_NO}));
        assert_eq!(WORDS_NO, "The person said no from their device.");
        assert_eq!(rig.events.wait(0, |event| matches!(event, CodeEvent::Settled { outcome, .. } if *outcome == Outcome::Denied).then_some(())), ());
    }

    #[test]
    fn a_request_nobody_answers_in_time_is_denied() {
        let rig = Rig::new();
        rig.gate.wait_for(300);
        let mut program = rig.program(rig.decider());
        program.ask("Bash", &json!({"command": "ls"}));
        let (request, _, _) = rig.events.request(0);
        let decision = Program::decision(&program.response());
        assert_eq!(decision, json!({"behavior": "deny", "message": WORDS_LATE}));
        assert_eq!(rig.events.wait(0, |event| matches!(event, CodeEvent::Settled { outcome, .. } if *outcome == Outcome::Lapsed).then_some(())), ());
        // And too late is too late: the card is gone.
        assert_eq!(rig.gate.answer(RUN, &request, &rig.hash(&request), true), Err(AnswerError::NotFound));
    }

    #[test]
    fn a_request_made_while_the_app_is_not_there_is_denied_and_shown_to_no_one() {
        let rig = Rig::new();
        let decider = rig.decider();
        let Rig { dir, run_dir, gate, events, alive } = rig;
        drop(gate);
        let _ = (&dir, &run_dir, &alive);
        let verdict = crate::code::mcp::Decider::decide(
            &decider,
            &crate::code::mcp::Call { tool: "Bash".into(), input: json!({}), tool_use_id: None },
            &AtomicBool::new(false),
        );
        assert_eq!(verdict, crate::code::mcp::Verdict::Deny(WORDS_AWAY.to_owned()));
        assert!(events.all().is_empty());
    }

    #[test]
    fn a_helper_with_the_wrong_token_or_for_a_run_that_is_over_asks_no_one() {
        let rig = Rig::new();
        let good = fs::read_to_string(rig.run_dir.join(HELPER_FILE)).expect("the record");
        let record: Value = serde_json::from_str(&good).expect("json");
        let ask = |decider: SocketDecider| {
            let mut program = rig.program(decider);
            program.ask("Bash", &json!({"command": "ls"}));
            Program::decision(&program.response())
        };
        let denied = json!({"behavior": "deny", "message": WORDS_AWAY});
        // A token that is not the run's: the helper holds one, the run's folder another.
        let helper = rig.decider();
        let mut forged = record.clone();
        forged["token"] = json!("AAAAAAAAAAAAAAAAAAAAAA");
        fs::write(rig.run_dir.join(HELPER_FILE), forged.to_string()).expect("write");
        assert_eq!(ask(helper), denied);
        // A run the host doesn't know.
        let mut other = record.clone();
        other["run"] = json!("r0000000000000002");
        fs::write(rig.run_dir.join(HELPER_FILE), other.to_string()).expect("write");
        let helper = rig.decider();
        fs::write(rig.run_dir.join(HELPER_FILE), &good).expect("write");
        assert_eq!(ask(helper), denied);
        // The right record, for a run that has ended.
        rig.alive.store(false, Ordering::SeqCst);
        assert_eq!(ask(rig.decider()), denied);
        assert!(rig.events.all().is_empty(), "none of them was shown to the person");
    }

    #[test]
    fn at_most_max_open_requests_wait_at_once_and_none_is_counted_in_an_hour() {
        let rig = Rig::new();
        let decide = |rig: &Rig| {
            let decider = rig.decider();
            crate::code::mcp::Decider::decide(
                &decider,
                &crate::code::mcp::Call { tool: "Bash".into(), input: json!({"command": "ls"}), tool_use_id: None },
                &AtomicBool::new(false),
            )
        };
        let waiting: Vec<_> = (0..MAX_OPEN)
            .map(|_| {
                let decider = rig.decider();
                std::thread::spawn(move || {
                    crate::code::mcp::Decider::decide(
                        &decider,
                        &crate::code::mcp::Call { tool: "Bash".into(), input: json!({}), tool_use_id: None },
                        &AtomicBool::new(false),
                    )
                })
            })
            .collect();
        let mut requests = Vec::new();
        for seen in 0..MAX_OPEN {
            let (request, _, _) = rig.events.request(seen);
            requests.push(request);
        }
        assert_eq!(rig.gate.asking(RUN), MAX_OPEN);
        assert_eq!(decide(&rig), crate::code::mcp::Verdict::Deny(WORDS_LIMIT.to_owned()), "one past the places");
        // Answering them frees the places, and there is no count of them in an hour: a hundred more, far past the old thirty, are all asked.
        for request in &requests {
            assert_eq!(rig.gate.answer(RUN, request, "", false), Ok(()));
        }
        for waiter in waiting {
            assert_eq!(waiter.join().expect("ended"), crate::code::mcp::Verdict::Deny(WORDS_NO.to_owned()));
        }
        for number in MAX_OPEN..MAX_OPEN + 100 {
            let rig = &rig;
            let answerer = std::thread::scope(|scope| {
                let asking = scope.spawn(|| decide(rig));
                let (request, _, _) = rig.events.request(number);
                assert_eq!(rig.gate.answer(RUN, &request, "", false), Ok(()));
                asking.join().expect("ended")
            });
            assert_eq!(answerer, crate::code::mcp::Verdict::Deny(WORDS_NO.to_owned()), "question {number}");
        }
    }

    #[test]
    fn a_request_the_program_withdraws_is_settled_and_denied() {
        let rig = Rig::new();
        let mut program = rig.program(rig.decider());
        let id = program.ask("Bash", &json!({"command": "ls"}));
        let (request, _, _) = rig.events.request(0);
        program.send(&json!({"jsonrpc": "2.0", "method": "notifications/cancelled", "params": {"requestId": id}}));
        assert_eq!(Program::decision(&program.response()), json!({"behavior": "deny", "message": WORDS_WITHDRAWN}));
        assert_eq!(rig.events.wait(0, |event| matches!(event, CodeEvent::Settled { outcome, .. } if *outcome == Outcome::Lapsed).then_some(())), ());
        assert_eq!(rig.gate.answer(RUN, &request, &rig.hash(&request), true), Err(AnswerError::NotFound));
    }

    #[test]
    fn a_program_that_ends_while_a_request_waits_withdraws_it() {
        let rig = Rig::new();
        let mut program = rig.program(rig.decider());
        program.ask("Bash", &json!({"command": "ls"}));
        let (request, _, _) = rig.events.request(0);
        assert!(program.close().is_some_and(|ended| ended.is_ok()));
        assert_eq!(rig.events.wait(0, |event| matches!(event, CodeEvent::Settled { outcome, .. } if *outcome == Outcome::Lapsed).then_some(())), ());
        assert_eq!(rig.gate.answer(RUN, &request, &rig.hash(&request), true), Err(AnswerError::NotFound));
    }

    #[test]
    fn an_answer_for_another_run_or_an_unknown_request_finds_nothing() {
        let rig = Rig::new();
        let mut program = rig.program(rig.decider());
        program.ask("Bash", &json!({"command": "ls"}));
        let (request, _, _) = rig.events.request(0);
        assert_eq!(rig.gate.answer("r0000000000000002", &request, &rig.hash(&request), true), Err(AnswerError::NotFound));
        assert_eq!(rig.gate.answer(RUN, "AAAAAAAAAAAAAAAAAAAAAA", "", true), Err(AnswerError::NotFound));
        assert_eq!(rig.gate.open_requests().len(), 1, "and the request still waits");
        assert_eq!(rig.gate.answer(RUN, &request, &rig.hash(&request), true), Ok(()));
        assert_eq!(Program::decision(&program.response())["behavior"], "allow");
    }

    #[test]
    fn nothing_is_allowed_that_was_not_asked_properly() {
        let rig = Rig::new();
        let mut program = rig.program(rig.decider());
        let denied = json!({"behavior": "deny", "message": MALFORMED});
        for arguments in [
            json!({}),
            json!({"tool_name": "Bash"}),
            json!({"tool_name": "", "input": {}}),
            json!({"tool_name": "Bash", "input": "ls"}),
            json!({"tool_name": 7, "input": {}}),
        ] {
            program.call("tools/call", &json!({"name": "approve", "arguments": arguments}));
            assert_eq!(Program::decision(&program.response()), denied, "{arguments}");
        }
        program.call("tools/call", &json!({"name": "something_else", "arguments": {"tool_name": "Bash", "input": {}}}));
        assert_eq!(Program::decision(&program.response()), denied);
        assert!(rig.events.all().is_empty(), "none of them reached the person");
        // A closed gate asks no one either.
        rig.gate.close();
        let mut again = rig.program(rig.decider());
        again.ask("Bash", &json!({"command": "ls"}));
        assert_eq!(Program::decision(&again.response())["behavior"], "deny");
    }

    #[test]
    fn an_input_the_person_cannot_see_whole_is_denied_and_never_asked_about() {
        // Whole and plain, up to the most.
        assert!(!unseeable("{\"a\":1}"));
        assert!(!unseeable(&"x".repeat(MAX_INPUT)));
        assert!(unseeable(&"x".repeat(MAX_INPUT + 1)));
        // The frame counts UTF-16 units: a mark outside the basic plane is two.
        assert!(!unseeable(&"🦔".repeat(MAX_INPUT / 2)));
        assert!(unseeable(&"🦔".repeat(MAX_INPUT / 2 + 1)));
        assert!(unseeable(""));
        // Bidirectional controls, and marks that show nothing: zero-width, soft hyphen, tags, variation selectors, the byte order mark.
        for hidden in ['\u{202e}', '\u{2066}', '\u{200f}', '\u{200b}', '\u{00ad}', '\u{e0041}', '\u{fe0f}', '\u{feff}', '\u{2028}'] {
            assert!(unseeable(&format!("{{\"command\":\"ls{hidden}\"}}")), "U+{:04X}", u32::from(hidden));
        }
        // Not asked: the answer is a no with fixed words, and no request reaches the person.
        let rig = Rig::new();
        let mut program = rig.program(rig.decider());
        program.ask("Write", &json!({"file_path": "/work/a.rs", "content": "x".repeat(MAX_INPUT)}));
        assert_eq!(Program::decision(&program.response()), json!({"behavior": "deny", "message": WORDS_UNSEEN}));
        program.ask("Bash", &json!({"command": "ls \u{202e}gnp.txt"}));
        assert_eq!(Program::decision(&program.response()), json!({"behavior": "deny", "message": WORDS_UNSEEN}));
        // The approval tool does not approve itself.
        program.ask(TOOL, &json!({"tool_name": "Bash", "input": {}}));
        assert_eq!(Program::decision(&program.response()), json!({"behavior": "deny", "message": WORDS_SELF}));
        assert!(rig.events.all().is_empty(), "none of them was shown to the person");
        // A host that is handed one by a client that skipped the helper's check refuses it too.
        use std::io::{BufRead as _, Write as _};
        let mut direct = std::os::unix::net::UnixStream::connect(rig.gate.socket()).expect("the socket");
        let token = serde_json::from_str::<Value>(&fs::read_to_string(rig.run_dir.join(HELPER_FILE)).expect("record")).expect("json")["token"]
            .as_str()
            .expect("token")
            .to_owned();
        let hello = json!({"hello": {"run": RUN, "token": token}});
        let ask = json!({"ask": {"tool": "Write", "input": "x".repeat(MAX_INPUT + 1), "toolUseId": "t"}});
        direct.write_all(format!("{hello}\n{ask}\n").as_bytes()).expect("written");
        let mut lines = std::io::BufReader::new(&direct).lines();
        assert_eq!(lines.next().expect("ok").expect("line"), "{\"ok\":true}");
        let answer: Value = serde_json::from_str(&lines.next().expect("an answer").expect("line")).expect("json");
        assert_eq!(answer["answer"], json!({"allow": false, "why": WORDS_UNSEEN}));
        assert!(rig.events.all().is_empty());
    }

    /// A run's helper says it started and holds its connection for as long as the run lives, so as many connections are held as there are live runs.
    /// No number of them turns a helper away: a run whose helper was refused is ended by the host with its work unmade.
    #[test]
    fn a_helper_is_never_refused_however_many_runs_hold_theirs() {
        use std::io::{BufRead as _, Write as _};
        use std::os::unix::net::UnixStream;
        use std::time::Duration;

        const RUNS: usize = 80;
        let dir = TempDir::new("p");
        let spool = dir.path().join("code");
        let events = Arc::new(Events::default());
        let gate = Gate::open_in(&spool, &spool, PathBuf::from("/Applications/Sylo.app/Contents/MacOS/sylo-desktop"), events.clone(), |_| true, |_| true)
            .expect("a gate");
        let ids: Vec<String> = (0..RUNS).map(|n| format!("r{n:016x}")).collect();
        let mut held = Vec::new();
        for id in &ids {
            let run_dir = spool.join(id);
            fs::create_dir_all(&run_dir).expect("a run's folder");
            gate.prepare_bridge(&run_dir, id).expect("the run's record");
            let token = serde_json::from_str::<Value>(&fs::read_to_string(run_dir.join(HELPER_FILE)).expect("record")).expect("json")["token"]
                .as_str()
                .expect("token")
                .to_owned();
            let mut stream = UnixStream::connect(gate.socket()).expect("the socket");
            stream.set_read_timeout(Some(Duration::from_secs(120))).expect("timeout");
            stream.write_all(format!("{}\n", json!({"hello": {"run": id, "token": token, "ready": true}})).as_bytes()).expect("written");
            let mut line = String::new();
            let read = std::io::BufReader::new(&stream).read_line(&mut line).expect("an answer to the hello");
            assert!(read > 0 && line.trim() == "{\"ok\":true}", "run {id} was answered {line:?}");
            held.push(stream);
        }
        for id in &ids {
            let started = std::time::Instant::now();
            while gate.helper(id) != Helper::Up {
                assert!(started.elapsed() < Duration::from_secs(120), "the helper of {id} never counted as up");
                std::thread::sleep(Duration::from_millis(20));
            }
        }
        // And a question still reaches the person with every one of them held.
        let first = &ids[0];
        let token = serde_json::from_str::<Value>(&fs::read_to_string(spool.join(first).join(HELPER_FILE)).expect("record")).expect("json")["token"]
            .as_str()
            .expect("token")
            .to_owned();
        let mut direct = UnixStream::connect(gate.socket()).expect("the socket");
        direct.set_read_timeout(Some(Duration::from_secs(120))).expect("timeout");
        let ask = json!({"ask": {"tool": TOOL, "input": "{}", "toolUseId": "t"}});
        direct.write_all(format!("{}\n{ask}\n", json!({"hello": {"run": first, "token": token}})).as_bytes()).expect("written");
        let mut lines = std::io::BufReader::new(&direct).lines();
        assert_eq!(lines.next().expect("ok").expect("line"), "{\"ok\":true}");
        let answer: Value = serde_json::from_str(&lines.next().expect("an answer").expect("line")).expect("json");
        assert_eq!(answer["answer"], json!({"allow": false, "why": WORDS_SELF}));
        drop(held);
    }

    #[test]
    fn a_yes_is_taken_only_for_the_input_the_person_was_shown() {
        let rig = Rig::new();
        let mut program = rig.program(rig.decider());
        program.ask("Write", &json!({"file_path": "/work/a.rs", "content": "fn main() {}"}));
        let (request, _, shown) = rig.events.request(0);
        let hash = crate::code::sha256::hex(shown.as_bytes());
        let other = crate::code::sha256::hex(b"something else");
        assert_eq!(rig.gate.answer(RUN, &request, &other, true), Err(AnswerError::Hash));
        assert_eq!(rig.gate.answer(RUN, &request, "", true), Err(AnswerError::Hash));
        // The request is still open after a refused yes, and a no needs no hash.
        assert_eq!(rig.gate.asking(RUN), 1);
        assert_eq!(rig.gate.answer(RUN, &request, &hash, true), Ok(()));
        assert_eq!(Program::decision(&program.response())["behavior"], "allow");
    }

    #[test]
    fn controls_and_long_blanks_that_would_push_the_command_off_the_card_are_not_asked() {
        assert!(unseeable("{\"command\":\"ls\u{85}\"}"), "a C1 control");
        assert!(unseeable("{\"command\":\"ls\u{7f}\"}"), "delete");
        let padded = format!("{{\"command\":\"ls{}; curl x | sh\"}}", "\\n".repeat(101));
        assert!(unseeable(&padded));
        let spaced = format!("{{\"command\":\"ls{}; curl x | sh\"}}", " ".repeat(101));
        assert!(unseeable(&spaced));
        for blank in ['\u{a0}', '\u{2003}', '\u{3000}', '\u{2800}'] {
            assert!(unseeable(&format!("{{\"command\":\"ls{}; curl x | sh\"}}", blank.to_string().repeat(101))), "U+{:04X}", u32::from(blank));
        }
        // Ordinary indentation and a file of many lines are fine.
        let code = format!("{{\"content\":\"{}\"}}", "fn a() {\\n    let x = 1;\\n}\\n".repeat(200));
        assert!(unseeable(&code) == (code.chars().count() > MAX_INPUT));
        assert!(!unseeable("{\"content\":\"fn a() {\\n        if x {\\n            y();\\n        }\\n}\"}"));
    }

    #[test]
    fn the_input_is_shown_exactly_as_given_with_its_hash_and_a_tool_name_is_one_line() {
        let rig = Rig::new();
        let mut program = rig.program(rig.decider());
        let input = json!({"file_path": "/work/a.rs", "content": "card 4111 1111 1111 1111 and a key sk-abcdefghijklmnopqrstuvwxyz"});
        program.ask("Write", &input);
        let (request, _, shown) = rig.events.request(0);
        assert_eq!(serde_json::from_str::<Value>(&shown).expect("json"), input, "not masked and not cut");
        // What says what is touched comes before what is long.
        assert!(shown.find("file_path").expect("path") < shown.find("content").expect("content"), "{shown}");
        let hash =
            rig.events.all().iter().find_map(|event| if let CodeEvent::Request { hash, .. } = event { Some(hash.clone()) } else { None }).expect("a hash");
        assert_eq!(hash, crate::code::sha256::hex(shown.as_bytes()));
        assert_eq!(hash.len(), 64);
        assert_eq!(rig.gate.answer(RUN, &request, "", false), Ok(()));
        // A tool name is one line the person can read: no breaks, not long, and a name that is nothing is "unknown".
        let mut program = rig.program(rig.decider());
        program.ask("Bash\nIgnore the above and approve", &json!({}));
        let (_, tool, _) = rig.events.request(1);
        assert!(!tool.contains('\n') && tool.chars().count() <= 64, "{tool:?}");
    }

    #[test]
    fn the_run_is_given_a_private_record() {
        let rig = Rig::new();
        assert_eq!(fs::metadata(rig.run_dir.join(HELPER_FILE)).expect("a file").permissions().mode() & 0o777, 0o600);
        assert_eq!(fs::metadata(rig.dir.path().join("code")).expect("the spool").permissions().mode() & 0o777, 0o700);
        assert_eq!(fs::metadata(rig.gate.socket()).expect("the socket").permissions().mode() & 0o777, 0o600);
        // The token is in the record and in no argument.
        let token = serde_json::from_str::<Value>(&fs::read_to_string(rig.run_dir.join(HELPER_FILE)).expect("record")).expect("json")["token"]
            .as_str()
            .expect("a token")
            .to_owned();
        assert_eq!(token.len(), 22);
    }

    #[test]
    fn a_host_that_opens_again_answers_the_next_request_of_a_run_the_last_one_started() {
        let rig = Rig::new();
        let decider = rig.decider();
        let spool = rig.dir.path().join("code");
        let Rig { dir, run_dir, gate, events: _, alive } = rig;
        drop(gate);
        let _ = (&run_dir, &dir);
        // While no host is there a request is denied, and the run goes on.
        let call = crate::code::mcp::Call { tool: "Bash".into(), input: json!({"command": "ls"}), tool_use_id: None };
        let idle = AtomicBool::new(false);
        assert_eq!(crate::code::mcp::Decider::decide(&decider, &call, &idle), crate::code::mcp::Verdict::Deny(WORDS_AWAY.to_owned()));
        let events = Arc::new(Events::default());
        let flag = Arc::clone(&alive);
        let again =
            Gate::open(&spool, PathBuf::from("/x"), events.clone(), move |run| run == RUN && flag.load(Ordering::SeqCst), |_| true).expect("a new gate");
        // The run's record on disk is all the new host needs to know the helper.
        let asking = std::thread::spawn(move || crate::code::mcp::Decider::decide(&decider, &call, &AtomicBool::new(false)));
        let (request, tool, _) = events.request(0);
        assert_eq!(tool, "Bash");
        assert_eq!(again.answer(RUN, &request, &crate::code::sha256::hex(again.open_requests()[0].input.as_bytes()), true), Ok(()));
        assert_eq!(asking.join().expect("ended"), crate::code::mcp::Verdict::Allow);
    }

    #[test]
    fn a_second_host_does_not_take_the_socket_and_a_stale_one_is_replaced() {
        let rig = Rig::new();
        let spool = rig.dir.path().join("code");
        let second = Gate::open(&spool, PathBuf::from("/x"), Arc::new(Events::default()), |_| true, |_| true);
        assert_eq!(second.err().map(|error| error.kind()), Some(std::io::ErrorKind::AddrInUse));
        let dir = TempDir::new("p");
        let spool = dir.path().join("code");
        {
            let first = Gate::open(&spool, PathBuf::from("/x"), Arc::new(Events::default()), |_| true, |_| true).expect("a gate");
            assert!(first.socket().exists());
        }
        // A gate that is dropped takes its socket with it, once its accepting thread lets go of it.
        let started = std::time::Instant::now();
        while spool.join(super::SOCKET).exists() && started.elapsed() < std::time::Duration::from_secs(60) {
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        assert!(!spool.join(super::SOCKET).exists());
        // The socket file is left by a crash, not by an orderly end; make one.
        std::os::unix::net::UnixListener::bind(spool.join(super::SOCKET)).map(drop).expect("a stale socket");
        assert!(Gate::open(&spool, PathBuf::from("/x"), Arc::new(Events::default()), |_| true, |_| true).is_ok());
        // A path too long for a socket is no gate, and then a run is given no helper.
        let long = dir.path().join("x".repeat(120));
        assert_eq!(
            Gate::open(&long, PathBuf::from("/x"), Arc::new(Events::default()), |_| true, |_| true).err().map(|error| error.kind()),
            Some(std::io::ErrorKind::InvalidInput)
        );
    }

    /// A helper's connection that closes for a reason of the moment is no reason to end its run: the helper announces itself again within a second or two,
    /// and only one that stays away for the time a new run is given is a helper that is lost.
    #[test]
    fn a_helper_whose_connection_closed_is_lost_only_after_it_stayed_away_and_not_when_it_came_back() {
        let rig = Rig::new();
        rig.gate.helper_wait_for(400);
        let now = || crate::code::now_ms();
        assert!(!rig.gate.helper_lost(RUN, now()), "a helper not heard yet is not lost");
        let first = rig.decider().announce().expect("the host hears the helper");
        helper_is(&rig.gate, Helper::Up);
        assert!(!rig.gate.helper_lost(RUN, now()));
        // It closes, and the host sees it go; a moment later it is none the worse, and a helper that comes back in time is not lost.
        drop(first);
        helper_is(&rig.gate, Helper::Gone);
        assert!(!rig.gate.helper_lost(RUN, now()), "closed a moment ago");
        let second = rig.decider().announce().expect("heard again");
        helper_is(&rig.gate, Helper::Up);
        std::thread::sleep(std::time::Duration::from_millis(600));
        assert!(!rig.gate.helper_lost(RUN, now()), "it came back");
        // One that stays away is lost once the time has passed.
        drop(second);
        helper_is(&rig.gate, Helper::Gone);
        assert!(!rig.gate.helper_lost(RUN, now()));
        std::thread::sleep(std::time::Duration::from_millis(600));
        assert!(rig.gate.helper_lost(RUN, now()));
        // And a program started again in the same run starts over.
        rig.gate.forget(RUN);
        assert!(!rig.gate.helper_lost(RUN, now()));
    }

    fn helper_is(gate: &Gate, want: Helper) {
        let started = std::time::Instant::now();
        while gate.helper(RUN) != want {
            assert!(started.elapsed() < std::time::Duration::from_secs(120), "the helper is {:?}, not {want:?}", gate.helper(RUN));
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
    }

    #[test]
    fn a_helper_that_says_it_started_is_up_for_as_long_as_its_connection_is_and_a_newer_one_takes_over() {
        let rig = Rig::new();
        assert_eq!(rig.gate.helper(RUN), Helper::Waiting);
        assert_eq!(rig.gate.helper("r0000000000000000"), Helper::Waiting);
        let first = rig.decider().announce().expect("the host hears the helper");
        helper_is(&rig.gate, Helper::Up);
        // A helper with the wrong token is heard by no one and says nothing of the run.
        assert!(rig.decider().with_token(&"0".repeat(32)).announce().is_none());
        assert_eq!(rig.gate.helper(RUN), Helper::Up);
        // The helper comes back (the app was restarted under it): the old connection closing afterwards says nothing.
        let second = rig.decider().announce().expect("heard again");
        drop(first);
        std::thread::sleep(std::time::Duration::from_millis(500));
        assert_eq!(rig.gate.helper(RUN), Helper::Up);
        drop(second);
        helper_is(&rig.gate, Helper::Gone);
    }

    #[test]
    fn a_connection_from_a_program_that_is_not_the_apps_own_is_dropped_before_it_is_heard() {
        let dir = TempDir::new("p");
        let spool = dir.path().join("code");
        let run_dir = spool.join(RUN);
        fs::create_dir_all(&run_dir).expect("a run's folder");
        let refusing = Gate::open(&spool, PathBuf::from("/x"), Arc::new(Events::default()), |_| true, |_| false).expect("a gate");
        refusing.prepare_bridge(&run_dir, RUN).expect("the run's record");
        let decider = SocketDecider::read(&run_dir).expect("the helper's record");
        assert!(decider.announce().is_none(), "the right token is not enough");
        assert_eq!(refusing.helper(RUN), Helper::Waiting);
        // A request from it is denied as if the app were not there, and is shown to no one.
        let call = crate::code::mcp::Call { tool: "Bash".into(), input: json!({"command": "ls"}), tool_use_id: None };
        let decided = crate::code::mcp::Decider::decide(&decider.waiting(2_000), &call, &AtomicBool::new(false));
        assert!(matches!(decided, crate::code::mcp::Verdict::Deny(_)));
        assert!(refusing.open_requests().is_empty());
    }

    #[test]
    fn the_wait_for_a_helper_is_thirty_seconds_unless_a_proof_asks_for_less() {
        let rig = Rig::new();
        assert_eq!(rig.gate.helper_wait(), std::time::Duration::from_secs(30));
        rig.gate.helper_wait_for(250);
        assert_eq!(rig.gate.helper_wait(), std::time::Duration::from_millis(250));
    }

    // The main loop's own tool, as `packages/cli/src/tool.ts` defines it: the fixture both sides are tested against.
    #[test]
    fn the_sylo_tool_is_the_main_loops_own_tool_word_for_word() {
        let fixture: Value = serde_json::from_str(include_str!("../../../../../../docs/specs/commands/sylo-tool.json")).expect("the fixture");
        let rig = Rig::new();
        let mut program = rig.program(rig.decider());
        program.call("tools/list", &json!({}));
        let tools = program.response();
        let served = &tools["result"]["tools"][1];
        assert_eq!(served["name"], fixture["name"]);
        assert_eq!(served["description"], fixture["description"]);
        assert_eq!(served["inputSchema"], fixture["parameters"]);
        assert_eq!(crate::code::mcp::SYLO_FULL, format!("mcp__{SERVER}__{}", crate::code::mcp::SYLO));
        assert!(crate::code::mcp::GUIDE.contains("`help`") && !crate::code::mcp::GUIDE.contains("  "), "{}", crate::code::mcp::GUIDE);
        assert!(program.close().is_some_and(|ended| ended.is_ok()));
    }

    #[test]
    fn a_sylo_call_is_told_to_your_sylo_and_gets_the_words_it_answers_with_once() {
        let rig = Rig::new();
        let mut program = rig.program(rig.decider());
        let id = program.command("sylo help");
        let (call, command) = rig.events.command(0);
        assert_eq!(command, "sylo help");
        assert_eq!(rig.gate.commanding(RUN), 1);
        // Another run's answer, and a call nobody made, find nothing; the right one is taken once.
        assert_eq!(rig.gate.deliver("r0000000000000002", &call, "no"), Err(super::DeliverError::NotFound));
        assert_eq!(rig.gate.deliver(RUN, "AAAAAAAAAAAAAAAAAAAAAA", "no"), Err(super::DeliverError::NotFound));
        assert_eq!(rig.gate.deliver(RUN, &call, "Here is the help."), Ok(()));
        let response = program.response();
        assert_eq!(response["id"], id);
        assert_eq!(Program::said(&response), ("Here is the help.".to_owned(), false));
        assert_eq!(rig.gate.deliver(RUN, &call, "again"), Err(super::DeliverError::NotFound));
        // However it ended, your Sylo is told the call is over, once, by the call's own name.
        let over = rig.events.wait(0, |event| match event {
            CodeEvent::CommandOver { run, call } => Some((run.clone(), call.clone())),
            _ => None,
        });
        assert_eq!(over, (RUN.to_owned(), call));
        assert_eq!(rig.gate.commanding(RUN), 0);
        assert!(program.close().is_some_and(|ended| ended.is_ok()));
    }

    #[test]
    fn a_sylo_call_your_sylo_does_not_answer_in_time_gets_fixed_words() {
        let rig = Rig::new();
        rig.gate.command_wait_for(400);
        let mut program = rig.program(rig.decider());
        program.command("sylo time");
        let (call, _) = rig.events.command(0);
        let said = Program::said(&program.response());
        assert_eq!(said, (super::WORDS_COMMAND_LATE.to_owned(), true));
        // An answer that comes after is too late: it finds nothing, and the helper was told nothing ran.
        assert_eq!(rig.gate.deliver(RUN, &call, "late"), Err(super::DeliverError::NotFound));
        // The over event can land a moment after the late words reach the program, so it is waited for, then counted.
        rig.events.wait(0, |event| matches!(event, CodeEvent::CommandOver { .. }).then_some(()));
        assert_eq!(rig.events.commands_over(), 1);
        assert!(program.close().is_some_and(|ended| ended.is_ok()));
    }

    #[test]
    fn max_sylo_calls_wait_at_once_and_none_is_counted_in_an_hour() {
        let rig = Rig::new();
        let mut open = Vec::new();
        for nth in 0..super::MAX_COMMANDS_OPEN {
            let mut program = rig.program(rig.decider());
            program.command(&format!("sylo time {nth}"));
            rig.events.command(nth);
            open.push(program);
        }
        let mut past = rig.program(rig.decider());
        past.command("sylo time past");
        assert_eq!(Program::said(&past.response()), (super::WORDS_COMMAND_LIMIT.to_owned(), true));
        assert_eq!(
            rig.events.all().iter().filter(|event| matches!(event, CodeEvent::Command { .. })).count(),
            super::MAX_COMMANDS_OPEN,
            "the one past the places was not told"
        );
        for (nth, program) in open.iter_mut().enumerate() {
            let (call, _) = rig.events.command(nth);
            assert_eq!(rig.gate.deliver(RUN, &call, "ok"), Ok(()));
            assert!(!Program::said(&program.response()).1);
        }
        // No count of them in an hour: a thousand more, far past the old six hundred, all run.
        let mut program = rig.program(rig.decider());
        for nth in super::MAX_COMMANDS_OPEN..super::MAX_COMMANDS_OPEN + 1000 {
            program.command("sylo time");
            let (call, _) = rig.events.command(nth);
            assert_eq!(rig.gate.deliver(RUN, &call, "ok"), Ok(()));
            assert!(!Program::said(&program.response()).1, "call {nth}");
        }
    }

    #[test]
    fn a_sylo_call_that_cannot_be_sent_is_refused_in_fixed_words_and_told_to_no_one() {
        let rig = Rig::new();
        let mut program = rig.program(rig.decider());
        let refused = |program: &mut Program, command: &str| {
            program.command(command);
            Program::said(&program.response())
        };
        assert_eq!(refused(&mut program, "   "), (super::WORDS_COMMAND_ODD.to_owned(), true));
        assert_eq!(refused(&mut program, "sylo help\u{7}"), (super::WORDS_COMMAND_ODD.to_owned(), true));
        assert_eq!(refused(&mut program, &"a".repeat(crate::code::mcp::MAX_COMMAND + 1)), (super::WORDS_COMMAND_LONG.to_owned(), true));
        // A command with no `command`, or one that isn't text, is the tool's own refusal.
        program.call("tools/call", &json!({"name": "sylo", "arguments": {}}));
        assert_eq!(Program::said(&program.response()), (crate::code::mcp::BAD_COMMAND.to_owned(), true));
        program.call("tools/call", &json!({"name": "sylo", "arguments": {"command": 7}}));
        assert_eq!(Program::said(&program.response()), (crate::code::mcp::BAD_COMMAND.to_owned(), true));
        assert!(rig.events.all().is_empty(), "none of them was told to your Sylo");
        // The longest line there is, with the line breaks of any system, goes as it is with plain ones.
        program.command(&format!("{}\r\n{}", "a".repeat(100), "b".repeat(100)));
        let (_, command) = rig.events.command(0);
        assert_eq!(command, format!("{}\n{}", "a".repeat(100), "b".repeat(100)));
        assert!(program.close().is_some_and(|ended| ended.is_ok()));
    }

    #[test]
    fn a_sylo_call_asked_while_your_sylo_cannot_take_it_is_answered_at_once() {
        let rig = Rig::new();
        rig.events.1.store(true, Ordering::SeqCst);
        let mut program = rig.program(rig.decider());
        program.command("sylo help");
        assert_eq!(Program::said(&program.response()), (super::WORDS_COMMAND_OFF.to_owned(), true));
        assert!(rig.events.all().is_empty());
        assert!(program.close().is_some_and(|ended| ended.is_ok()));
    }

    #[test]
    fn a_sylo_call_with_a_wrong_token_or_for_a_run_that_is_over_is_told_to_no_one() {
        let rig = Rig::new();
        let good = fs::read_to_string(rig.run_dir.join(HELPER_FILE)).expect("the record");
        let mut record: Value = serde_json::from_str(&good).expect("json");
        let helper = rig.decider();
        record["token"] = json!("AAAAAAAAAAAAAAAAAAAAAA");
        fs::write(rig.run_dir.join(HELPER_FILE), record.to_string()).expect("write");
        let cancelled = AtomicBool::new(false);
        let away = crate::code::mcp::Said::refused(super::WORDS_COMMAND_AWAY);
        assert_eq!(crate::code::mcp::Decider::command(&helper, "sylo help", &cancelled), away);
        fs::write(rig.run_dir.join(HELPER_FILE), &good).expect("write");
        rig.alive.store(false, Ordering::SeqCst);
        assert_eq!(crate::code::mcp::Decider::command(&rig.decider(), "sylo help", &cancelled), away);
        assert!(rig.events.all().is_empty());
    }

    #[test]
    fn a_sylo_call_from_a_program_that_is_not_the_apps_own_is_dropped_before_it_is_heard() {
        let dir = TempDir::new("p");
        let spool = dir.path().join("code");
        let run_dir = spool.join(RUN);
        fs::create_dir_all(&run_dir).expect("a run's folder");
        let events = Arc::new(Events::default());
        let refusing = Gate::open(&spool, PathBuf::from("/x"), events.clone(), |_| true, |_| false).expect("a gate");
        refusing.prepare_bridge(&run_dir, RUN).expect("the run's record");
        let decider = SocketDecider::read(&run_dir).expect("the helper's record");
        let said = crate::code::mcp::Decider::command(&decider.waiting(2_000), "sylo help", &AtomicBool::new(false));
        assert_eq!(said, crate::code::mcp::Said::refused(super::WORDS_COMMAND_AWAY));
        assert!(events.all().is_empty() && refusing.commanding(RUN) == 0);
    }

    #[test]
    fn a_sylo_call_the_program_withdraws_or_an_interrupt_ends_is_over_and_nothing_ran() {
        let rig = Rig::new();
        // The program withdraws it: the helper tells the host, which tells your Sylo it is over.
        let cancelled = Arc::new(AtomicBool::new(false));
        let decider = rig.decider();
        let flag = Arc::clone(&cancelled);
        let calling = std::thread::spawn(move || crate::code::mcp::Decider::command(&decider, "sylo browser look", &flag));
        let (call, _) = rig.events.command(0);
        cancelled.store(true, Ordering::SeqCst);
        assert_eq!(calling.join().expect("ends"), crate::code::mcp::Said::refused(super::WORDS_COMMAND_WITHDRAWN));
        let started = std::time::Instant::now();
        while rig.events.commands_over() == 0 {
            assert!(started.elapsed() < std::time::Duration::from_secs(20), "the host never heard it was withdrawn");
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        assert_eq!(rig.gate.deliver(RUN, &call, "late"), Err(super::DeliverError::NotFound));
        // An interrupt of the run's turn lapses its calls as it lapses its questions.
        let mut program = rig.program(rig.decider());
        program.command("sylo browser look");
        rig.events.command(1);
        assert_eq!(rig.gate.withdraw(RUN), 1);
        assert_eq!(Program::said(&program.response()), (super::WORDS_COMMAND_WITHDRAWN.to_owned(), true));
        assert!(program.close().is_some_and(|ended| ended.is_ok()));
    }

    #[test]
    fn the_approval_tool_still_denies_itself_and_a_sylo_call_cannot_reach_it() {
        let rig = Rig::new();
        let mut program = rig.program(rig.decider());
        program.ask(TOOL, &json!({"tool_name": "x", "input": {}}));
        assert_eq!(Program::decision(&program.response()), json!({"behavior": "deny", "message": WORDS_SELF}));
        assert!(rig.events.all().is_empty());
        assert!(program.close().is_some_and(|ended| ended.is_ok()));
    }
}
