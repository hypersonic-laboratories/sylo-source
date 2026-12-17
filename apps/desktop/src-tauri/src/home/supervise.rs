//! The runtime's supervisor: it starts the vouched component, keeps it running and stops it, the way a home needs it run off Cloudflare.
//!
//! - **Started as `apps/home`'s `homeArgs` start it** (`args`): `workerd serve --experimental` (what `localDisk` needs), the objects' and
//!   blobs' folders (made beforehand), the bridge as the `keeper` service, and a loopback socket on a port it is told of (`macos`, `windows`). Its
//!   environment is empty but for what the system needs to start a program, its input is nothing, its output and errors are read by the agent, which
//!   keeps only the runtime's own log lines (`output`), and it runs in the home's folder.
//! - **Checked before every start** (`Supervisor::component`): what runs is a `component::Verified`, made only by the component's check, so
//!   a restart runs nothing that wasn't vouched for just then (on Windows, a developer's build may run a program it is told: `component::given`).
//! - **Watched**: it must listen within 30 seconds, then answer `GET /health` on its port; one that ends, doesn't listen, or misses three
//!   health checks in a row is ended and started again after a wait that doubles from one second to a minute (`Backoff`). Five ends in ten
//!   minutes make it `failing`, which the window shows, while it is still tried at the longest wait.
//! - **Stopped** as its system allows: gracefully on a Mac, at once on Windows, where it has no way to be asked and its storage survives that.
//! - **One at a time**: the process it starts is written down (`runtime.pid`), so a new agent ends one an agent that was killed left
//!   running on the same storage, after checking the process is the component from this home's `runtime/` folder.
//!
//! This file is what the two systems share, the supervisor's states above all; how a process is started, watched, signalled and known is each
//! system's own.

use std::collections::VecDeque;
use std::ffi::OsString;
use std::fs;
use std::io::{Read, Write};
use std::net::{Ipv4Addr, SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};

use super::component::{Refusal, Verified};
use super::logs::Sink;
use super::state::Code;

#[cfg(target_os = "macos")]
mod macos;
mod output;
#[cfg(target_os = "windows")]
mod windows;

#[cfg(target_os = "macos")]
use macos as system;
#[cfg(target_os = "windows")]
use windows as system;

#[cfg(target_os = "macos")]
pub use macos::CONTROL_FD;
pub use output::Output;
use system::{Pid, Started};
pub use system::{alive, args, end_left_behind, started};
#[cfg(target_os = "windows")]
pub use windows::{system_root, temp_env};

/// The services the configuration names, which the command line points at the agent's folders and bridge (as `apps/home`'s `HOME_SERVICES`).
const OBJECTS: &str = "do";
const BLOBS: &str = "blobs";
const KEEPER: &str = "keeper";
const SOCKET: &str = "http";
/// The most of a health check's answer that is read.
const MAX_HEALTH: u64 = 4096;
/// The fixture configuration and its Worker, run until the home's own bundle ships inside the app.
pub const FIXTURE: &str = "fixture";
const FIXTURE_CONFIG: &str = include_str!("fixture/config.capnp");
// The Worker as JavaScript text, written beside the configuration: its health check, as the home's front door answers it, and whether the
// agent's bridge answers this runtime. Nothing else.
const FIXTURE_WORKER: &str = r#"export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    if (request.method === "GET" && pathname === "/health") {
      return Response.json({ ok: true });
    }
    if (request.method === "GET" && pathname === "/bridge") {
      const answer = await env.HOME_KEEPER.fetch("http://keeper/health");
      return Response.json({ ok: answer.status === 200 });
    }
    return new Response(null, { status: 404 });
  },
};
"#;

/// Writes the fixture configuration and its Worker into `folder` (the person's alone, as its files are), and gives the configuration's path.
pub fn write_fixture(folder: &Path) -> std::io::Result<PathBuf> {
    super::private::folder(folder)?;
    for (name, text) in [("config.capnp", FIXTURE_CONFIG), ("worker.js", FIXTURE_WORKER)] {
        system::put_whole(&folder.join(format!(".{name}.tmp")), &folder.join(name), text.as_bytes())?;
    }
    Ok(folder.join("config.capnp"))
}

/// The waits the supervisor keeps; shorter in the tests.
#[derive(Clone, Copy, Debug)]
pub struct Timing {
    /// How long a start may take to listen.
    pub listen: Duration,
    /// How often its health is checked, and how long a check may take.
    pub health_every: Duration,
    pub health_timeout: Duration,
    /// How many checks in a row may fail before it is ended.
    pub unhealthy_after: u32,
    /// How long it is given to end when asked, before it is ended.
    pub grace: Duration,
    /// The first wait after an end, doubled each time up to `longest`.
    pub first: Duration,
    pub longest: Duration,
    /// How many ends within `window` make it `failing`.
    pub failing_after: usize,
    pub window: Duration,
}

impl Default for Timing {
    fn default() -> Self {
        Self {
            listen: Duration::from_secs(30),
            health_every: Duration::from_secs(30),
            health_timeout: Duration::from_secs(5),
            unhealthy_after: 3,
            grace: Duration::from_secs(10),
            first: Duration::from_secs(1),
            longest: Duration::from_secs(60),
            failing_after: 5,
            window: Duration::from_secs(10 * 60),
        }
    }
}

/// The wait before each start after an end, and whether the ends have come too often.
pub struct Backoff {
    timing: Timing,
    ends: VecDeque<Instant>,
}

impl Backoff {
    pub const fn new(timing: Timing) -> Self {
        Self { timing, ends: VecDeque::new() }
    }

    /// An end at `now`: the wait before the next start (`first` doubled for each end in the window, at most `longest`), and whether it is
    /// failing (`failing_after` ends in the window).
    pub fn ended(&mut self, now: Instant) -> (Duration, bool) {
        while self.ends.front().is_some_and(|end| now.saturating_duration_since(*end) >= self.timing.window) {
            self.ends.pop_front();
        }
        self.ends.push_back(now);
        let count = self.ends.len();
        let doubled = u32::try_from(count.saturating_sub(1)).ok().and_then(|times| 2_u32.checked_pow(times)).unwrap_or(u32::MAX);
        let wait = self.timing.first.checked_mul(doubled).map_or(self.timing.longest, |wait| wait.min(self.timing.longest));
        (wait, count >= self.timing.failing_after)
    }
}

/// What the supervisor tells the agent, which writes it down and logs it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Report {
    /// A start of `version`, after `restarts` restarts.
    Starting { version: String, restarts: u32 },
    /// It listens on `port` and is healthy.
    Running { restarts: u32, port: u16 },
    /// It ended for `code`; it starts again after a wait, `failing` when that happened too often.
    Restarting { restarts: u32, code: Code, failing: bool },
    /// The component can't be run: nothing starts.
    Refused(Refusal),
    /// The supervisor stopped it.
    Stopped,
}

/// What the supervisor hears while it waits: a port or an end names the process it is of, so one heard late from an earlier start is never
/// taken for the current one's.
enum Heard {
    Port(Pid, u16),
    Exited(Pid),
    Stop,
}

/// Asks a supervisor to stop, from a signal's thread or a test: it wakes at once wherever it waits.
#[derive(Default)]
pub struct Stop {
    asked: AtomicBool,
    listening: Mutex<Vec<Sender<Heard>>>,
    /// Asked too whenever this one is: the agent's stop is its runtime's, while the runtime's alone leaves the agent running.
    also: Mutex<Vec<Arc<Self>>>,
}

impl Stop {
    pub fn request(&self) {
        self.asked.store(true, Ordering::SeqCst);
        for listener in self.listening.lock().unwrap_or_else(PoisonError::into_inner).iter() {
            let _ = listener.send(Heard::Stop);
        }
        for also in self.also.lock().unwrap_or_else(PoisonError::into_inner).iter() {
            also.request();
        }
    }

    /// Has `other` asked whenever this one is, at once if it was already.
    pub fn also(&self, other: &Arc<Self>) {
        self.also.lock().unwrap_or_else(PoisonError::into_inner).push(Arc::clone(other));
        if self.requested() {
            other.request();
        }
    }

    pub fn requested(&self) -> bool {
        self.asked.load(Ordering::SeqCst)
    }

    fn listen(&self, sender: Sender<Heard>) {
        self.listening.lock().unwrap_or_else(PoisonError::into_inner).push(sender);
    }
}

/// Whether the runtime on `port` answers its health check: `GET /health` with a 200 and `{"ok":true}`, within `timeout`.
pub fn healthy(port: u16, timeout: Duration) -> bool {
    let address = SocketAddr::from((Ipv4Addr::LOCALHOST, port));
    let Ok(mut stream) = TcpStream::connect_timeout(&address, timeout) else { return false };
    if !asks_health(&mut stream, timeout) {
        return false;
    }
    let mut answer = Vec::new();
    let _ = stream.take(MAX_HEALTH).read_to_end(&mut answer);
    says_healthy(&answer)
}

/// Sends the health check on `stream`, connected to the runtime's port, and sets how long its answer may take.
fn asks_health(stream: &mut TcpStream, timeout: Duration) -> bool {
    if stream.set_read_timeout(Some(timeout)).is_err() || stream.set_write_timeout(Some(timeout)).is_err() {
        return false;
    }
    stream.write_all(b"GET /health HTTP/1.1\r\nhost: localhost\r\nconnection: close\r\n\r\n").is_ok()
}

/// Whether `answer` is a health check's: a 200 and `{"ok":true}`.
fn says_healthy(answer: &[u8]) -> bool {
    let answer = String::from_utf8_lossy(answer);
    answer.starts_with("HTTP/1.1 200 ") && answer.split("\r\n\r\n").nth(1).is_some_and(|body| body.trim() == r#"{"ok":true}"#)
}

/// How a run of the runtime ended.
enum Ended {
    Stopped,
    Ended(Code),
}

/// Keeps the runtime running until stopped.
pub struct Supervisor<'a> {
    /// The component, checked just now: called before every start.
    pub component: &'a (dyn Fn() -> Result<Verified, Refusal> + Sync),
    pub args: Vec<OsString>,
    /// Added to its otherwise empty environment: where SQLite makes its temporary files on Windows, a test's fake runtime's instructions in the tests.
    pub env: Vec<(OsString, OsString)>,
    pub cwd: PathBuf,
    /// Where the running process's number is written.
    pub started: PathBuf,
    /// The runtime's process, which the bridge alone answers; 0 while none runs.
    pub peer: &'a AtomicU32,
    pub stop: &'a Stop,
    pub report: &'a (dyn Fn(Report) + Sync),
    pub log: &'a dyn Sink,
    /// Where each start's standard output and error are read, and its own log lines kept.
    pub output: &'a Output,
    pub timing: Timing,
}

impl Supervisor<'_> {
    /// Runs the runtime until `stop` is requested, or until the component can't be run. Gives the refusal in that case.
    pub fn run(&self) -> Result<(), Refusal> {
        let (heard, hearing) = mpsc::channel();
        self.stop.listen(heard.clone());
        let mut backoff = Backoff::new(self.timing);
        let mut restarts: u32 = 0;
        loop {
            if self.stop.requested() {
                (self.report)(Report::Stopped);
                return Ok(());
            }
            let component = match (self.component)() {
                Ok(component) => component,
                // A download that didn't complete is tried again, as an end is; a component that fails its check is never run.
                Err(refusal) if refusal.is_download() => {
                    restarts = restarts.saturating_add(1);
                    let (wait, failing) = backoff.ended(Instant::now());
                    self.log.event("home.runtime.download_failed", &[("failing", u64::from(failing))]);
                    (self.report)(Report::Restarting { restarts, code: Code::DownloadFailed, failing });
                    if self.wait_unless_stopped(&hearing, wait) {
                        (self.report)(Report::Stopped);
                        return Ok(());
                    }
                    continue;
                }
                Err(refusal) => {
                    self.log.event("home.runtime.refused", &[("reason", refusal.number())]);
                    (self.report)(Report::Refused(refusal));
                    return Err(refusal);
                }
            };
            (self.report)(Report::Starting { version: String::from(component.version()), restarts });
            let started = Instant::now();
            let running = self.start(&component, &heard);
            let ended = match &running {
                Some(running) => {
                    let ended = self.watch(running, &hearing, restarts);
                    self.end(running, &hearing);
                    ended
                }
                None => Ended::Ended(Code::NoStart),
            };
            let _ = fs::remove_file(&self.started);
            self.peer.store(0, Ordering::SeqCst);
            // Only after the bridge stopped taking its number: on Windows what `running` holds is all that keeps that number from another process.
            drop(running);
            let code = match ended {
                Ended::Stopped => {
                    self.log.event("home.runtime.stopped", &[("ms", millis(started.elapsed()))]);
                    (self.report)(Report::Stopped);
                    return Ok(());
                }
                Ended::Ended(code) => code,
            };
            restarts = restarts.saturating_add(1);
            let (wait, failing) = backoff.ended(Instant::now());
            self.log.event("home.runtime.ended", &[("code", code_number(code)), ("ms", millis(started.elapsed())), ("failing", u64::from(failing))]);
            (self.report)(Report::Restarting { restarts, code, failing });
            if self.wait_unless_stopped(&hearing, wait) {
                (self.report)(Report::Stopped);
                return Ok(());
            }
        }
    }

    /// Watches a started runtime until it ends, misses its checks or is stopped.
    fn watch(&self, running: &Started, hearing: &Receiver<Heard>, restarts: u32) -> Ended {
        let until = Instant::now() + self.timing.listen;
        let port = loop {
            match hearing.recv_timeout(until.saturating_duration_since(Instant::now())) {
                Ok(Heard::Port(pid, port)) if pid == running.pid => break port,
                Ok(Heard::Stop) => return Ended::Stopped,
                Ok(Heard::Exited(pid)) if pid == running.pid => return Ended::Ended(Code::NoStart),
                Ok(Heard::Port(..) | Heard::Exited(_)) => {}
                Err(RecvTimeoutError::Timeout | RecvTimeoutError::Disconnected) => return Ended::Ended(Code::NoStart),
            }
        };
        let mut missed: u32 = 0;
        let mut reported = false;
        loop {
            if running.healthy(port, self.timing.health_timeout) {
                missed = 0;
                if !reported {
                    reported = true;
                    self.log.event("home.runtime.running", &[("restarts", u64::from(restarts))]);
                    (self.report)(Report::Running { restarts, port });
                }
            } else {
                missed = missed.saturating_add(1);
                if missed >= self.timing.unhealthy_after {
                    running.kill();
                    return Ended::Ended(Code::Unhealthy);
                }
            }
            match hearing.recv_timeout(self.timing.health_every) {
                Ok(Heard::Stop) => return Ended::Stopped,
                Ok(Heard::Exited(pid)) if pid == running.pid => return Ended::Ended(Code::Crashed),
                Ok(Heard::Port(..) | Heard::Exited(_)) | Err(RecvTimeoutError::Timeout) => {}
                Err(RecvTimeoutError::Disconnected) => return Ended::Ended(Code::Crashed),
            }
        }
    }

    /// Ends `running` if it still runs: asked first, then ended after the grace period; returns once its end was seen.
    fn end(&self, running: &Started, hearing: &Receiver<Heard>) {
        if running.gone() {
            return;
        }
        running.ask_to_end();
        if !self.heard_exit(hearing, running.pid, self.timing.grace) {
            self.log.event("home.runtime.killed", &[]);
            running.kill();
            let _ = self.heard_exit(hearing, running.pid, Duration::from_secs(5));
        }
    }

    /// Whether the runtime's end is heard within `wait`; a stop asked meanwhile is kept for the loop.
    fn heard_exit(&self, hearing: &Receiver<Heard>, pid: Pid, wait: Duration) -> bool {
        let until = Instant::now() + wait;
        loop {
            match hearing.recv_timeout(until.saturating_duration_since(Instant::now())) {
                Ok(Heard::Exited(ended)) if ended == pid => return true,
                Ok(Heard::Port(..) | Heard::Exited(_) | Heard::Stop) => {}
                Err(_) => return false,
            }
        }
    }

    /// Waits `wait` before the next start; true if a stop was asked meanwhile.
    fn wait_unless_stopped(&self, hearing: &Receiver<Heard>, wait: Duration) -> bool {
        let until = Instant::now() + wait;
        loop {
            if self.stop.requested() {
                return true;
            }
            match hearing.recv_timeout(until.saturating_duration_since(Instant::now())) {
                Ok(Heard::Stop) => return true,
                Ok(Heard::Port(..) | Heard::Exited(_)) => {}
                Err(_) => return self.stop.requested(),
            }
        }
    }
}

fn millis(duration: Duration) -> u64 {
    u64::try_from(duration.as_millis()).unwrap_or(u64::MAX)
}

/// A code's number, for the log's fields.
const fn code_number(code: Code) -> u64 {
    match code {
        Code::NoComponent => 1,
        Code::ComponentRefused => 2,
        Code::DownloadFailed => 3,
        Code::Places => 4,
        Code::Bridge => 5,
        Code::Config => 6,
        Code::NoStart => 7,
        Code::Unhealthy => 8,
        Code::Crashed => 9,
        Code::NotHome => 10,
    }
}

#[cfg(test)]
pub(in crate::home) mod tests {
    use std::ffi::OsString;
    use std::fs;
    use std::io::{BufRead, BufReader, Read, Write};
    use std::net::{Ipv4Addr, SocketAddr, TcpStream};
    use std::path::{Path, PathBuf};
    use std::sync::atomic::{AtomicU32, Ordering};
    use std::sync::{Arc, Condvar, Mutex, PoisonError, mpsc};
    use std::time::{Duration, Instant};

    use super::output::{Keep, Output};
    use super::{Backoff, Refusal, Report, Stop, Supervisor, Timing, Verified, alive, system};
    use crate::hands::testing::TempDir;
    use crate::home::logs::{self, Discard, MS_A_DAY, Recorded, Sink};
    use crate::home::state::Code;

    pub(super) const FAKE: &str = "SYLO_TEST_FAKE_RUNTIME";
    /// What the fake runtime in `chatty` mode writes that is the person's, which no file may hold.
    const CANARY: &str = "canary-3e8b51f0";
    /// How much the fake runtime in `flood` mode writes on each stream before it listens: far more than a pipe holds.
    const FLOOD: usize = 2 * 1024 * 1024;
    const FLOOD_LINE: &str = "{\"event\":\"turn.end\",\"ms\":12}\n";

    /// The fake runtime: this test program, started again by a supervisor with `SYLO_TEST_FAKE_RUNTIME` set, behaves as workerd does as far as
    /// a supervisor can see. Run as an ordinary test, it does nothing.
    #[test]
    fn fake_runtime() {
        let Some(mode) = std::env::var_os(FAKE) else { return };
        let mode = mode.to_string_lossy().into_owned();
        match mode.as_str() {
            "exit" => std::process::exit(3),
            "silent" => loop {
                std::thread::sleep(Duration::from_secs(60));
            },
            "chatty" => say_as_workerd_does(),
            "flood" => {
                for mut stream in [Box::new(std::io::stdout()) as Box<dyn Write>, Box::new(std::io::stderr())] {
                    for _ in 0..FLOOD / FLOOD_LINE.len() {
                        stream.write_all(FLOOD_LINE.as_bytes()).expect("written");
                    }
                }
            }
            _ => {}
        }
        system::tests::before_listening(&mode);
        let listener = system::tests::listen_as_told();
        for stream in listener.incoming().flatten() {
            let mut reader = BufReader::new(stream);
            let mut line = String::new();
            while reader.read_line(&mut line).is_ok_and(|read| read > 2) {
                line.clear();
            }
            let answer = if mode == "sick" {
                "HTTP/1.1 500 Internal Server Error\r\ncontent-length: 0\r\n\r\n"
            } else {
                "HTTP/1.1 200 OK\r\ncontent-length: 11\r\n\r\n{\"ok\":true}"
            };
            let _ = reader.into_inner().write_all(answer.as_bytes());
        }
    }

    /// What a runtime writes, as workerd writes it: its Worker's log lines on standard output, its own messages and an uncaught error on standard error.
    fn say_as_workerd_does() {
        let mut out = std::io::stdout();
        writeln!(out, r#"{{"event":"turn.end","ms":1250,"code":"model.timeout"}}"#).expect("written");
        writeln!(out, r#"{{"event":"command.failed","reason":"failed on {CANARY}","n":2}}"#).expect("written");
        writeln!(out, "{CANARY} said in a console.log").expect("written");
        out.flush().expect("flushed");
        let mut err = std::io::stderr();
        writeln!(err, "workerd/server/server.c++:4139: info: uncaught exception; source = Uncaught (in promise); stack = Error: {CANARY}").expect("written");
        writeln!(err, "    at Sylo.alarm (worker.js:12:3)").expect("written");
        writeln!(err, r#"{{"event":"alarm.failed","step":3}}"#).expect("written");
    }

    /// What a supervisor reported, which a test waits on.
    #[derive(Default)]
    pub(super) struct Reports {
        seen: Mutex<Vec<Report>>,
        changed: Condvar,
    }

    impl Reports {
        pub(super) fn push(&self, report: Report) {
            self.seen.lock().unwrap_or_else(PoisonError::into_inner).push(report);
            self.changed.notify_all();
        }

        pub(super) fn all(&self) -> Vec<Report> {
            self.seen.lock().unwrap_or_else(PoisonError::into_inner).clone()
        }

        /// Waits until `count` reports satisfy `wanted`.
        pub(super) fn wait(&self, count: usize, wanted: impl Fn(&Report) -> bool) -> bool {
            let until = Instant::now() + Duration::from_secs(30);
            let mut seen = self.seen.lock().unwrap_or_else(PoisonError::into_inner);
            while seen.iter().filter(|report| wanted(report)).count() < count {
                let left = until.saturating_duration_since(Instant::now());
                if left.is_zero() {
                    return false;
                }
                seen = self.changed.wait_timeout(seen, left).unwrap_or_else(PoisonError::into_inner).0;
            }
            true
        }
    }

    /// Asks a supervisor to stop however a test ends: a failed assertion would otherwise leave its scope waiting for a thread nothing ever stops.
    pub(super) struct StopsAtEnd<'a>(pub(super) &'a Stop);

    impl Drop for StopsAtEnd<'_> {
        fn drop(&mut self) {
            self.0.request();
        }
    }

    pub(super) fn quick() -> Timing {
        Timing {
            listen: Duration::from_secs(10),
            health_every: Duration::from_millis(100),
            health_timeout: Duration::from_secs(2),
            unhealthy_after: 3,
            grace: Duration::from_secs(5),
            first: Duration::from_millis(10),
            longest: Duration::from_millis(80),
            failing_after: 5,
            window: Duration::from_secs(600),
        }
    }

    /// Runs a supervisor of this test program as the fake runtime in `mode` on a thread, until `test` returns; then stops it and gives what it
    /// reported and logged.
    pub(super) fn supervise(mode: &str, timing: Timing, test: impl FnOnce(&Reports, &AtomicU32, &Stop)) -> (Vec<Report>, Vec<String>, Result<(), Refusal>) {
        let dir = TempDir::new("home-supervise");
        supervise_in(&dir, mode, timing, &Output::new(dir.path(), Arc::new(Discard)), test)
    }

    /// As `supervise`, in `dir`, with the runtime's output read by `output`.
    fn supervise_in(
        dir: &TempDir,
        mode: &str,
        timing: Timing,
        output: &Output,
        test: impl FnOnce(&Reports, &AtomicU32, &Stop),
    ) -> (Vec<Report>, Vec<String>, Result<(), Refusal>) {
        let program = std::env::current_exe().expect("this test program");
        let component = || Ok(Verified::unchecked(&program, "0.0.0"));
        let (reports, peer, stop, log) = (Reports::default(), AtomicU32::new(0), Stop::default(), Recorded::default());
        let report = |report: Report| reports.push(report);
        let supervisor = Supervisor {
            component: &component,
            args: fake_args(),
            env: vec![(OsString::from(FAKE), OsString::from(mode))],
            cwd: dir.path().to_path_buf(),
            started: dir.path().join("runtime.pid"),
            peer: &peer,
            stop: &stop,
            report: &report,
            log: &log,
            output,
            timing,
        };
        let ran = std::thread::scope(|scope| {
            let running = scope.spawn(|| supervisor.run());
            let stopping = StopsAtEnd(&stop);
            test(&reports, &peer, &stop);
            drop(stopping);
            running.join().expect("the supervisor's thread")
        });
        assert_eq!(peer.load(Ordering::SeqCst), 0, "no runtime is answered once it stopped");
        assert!(!dir.path().join("runtime.pid").exists(), "and none is written down");
        (reports.all(), log.lines(), ran)
    }

    /// This test program's arguments as the fake runtime, and what the system adds to tell it its port.
    pub(super) fn fake_args() -> Vec<OsString> {
        let mut args = ["--exact", "home::supervise::tests::fake_runtime", "--nocapture", "--test-threads=1", "-q"].map(OsString::from).to_vec();
        args.extend(system::tests::fake_port_args());
        args
    }

    /// The agent's stop ends its runtime too, while the runtime's alone (a leave past its head) leaves the agent running.
    #[test]
    fn a_stop_asks_the_ones_it_was_told_of_and_never_the_other_way() {
        let (agent, runtime) = (Stop::default(), Arc::new(Stop::default()));
        agent.also(&runtime);
        runtime.request();
        assert!(runtime.requested() && !agent.requested());
        let (agent, runtime, later) = (Stop::default(), Arc::new(Stop::default()), Arc::new(Stop::default()));
        agent.also(&runtime);
        agent.request();
        assert!(runtime.requested());
        agent.also(&later);
        assert!(later.requested(), "told after the agent's stop, it is asked at once");
    }

    #[test]
    fn the_wait_doubles_to_a_minute_and_five_ends_in_ten_minutes_are_failing() {
        let mut backoff = Backoff::new(Timing::default());
        let start = Instant::now();
        let ends: Vec<(u64, bool)> = (0..8)
            .map(|end| {
                let (wait, failing) = backoff.ended(start + Duration::from_secs(end));
                (wait.as_secs(), failing)
            })
            .collect();
        assert_eq!(ends, [(1, false), (2, false), (4, false), (8, false), (16, true), (32, true), (60, true), (60, true)]);
        // Ten quiet minutes later, the count starts again.
        assert_eq!(backoff.ended(start + Duration::from_secs(8 + 600)), (Duration::from_secs(1), false));
    }

    #[test]
    fn a_runtime_that_keeps_ending_is_restarted_with_a_wait_and_said_to_be_failing() {
        let (reports, log, ran) = supervise("exit", quick(), |reports, _, _| {
            assert!(reports.wait(1, |report| matches!(report, Report::Restarting { failing: true, .. })), "failing");
        });
        assert_eq!(ran, Ok(()));
        let ends: Vec<(u32, Code, bool)> = reports
            .iter()
            .filter_map(|report| match report {
                Report::Restarting { restarts, code, failing } => Some((*restarts, *code, *failing)),
                _ => None,
            })
            .take(5)
            .collect();
        assert_eq!(
            ends,
            [(1, Code::NoStart, false), (2, Code::NoStart, false), (3, Code::NoStart, false), (4, Code::NoStart, false), (5, Code::NoStart, true)]
        );
        assert!(matches!(reports.first(), Some(Report::Starting { restarts: 0, .. })));
        assert_eq!(reports.last(), Some(&Report::Stopped));
        assert!(log.iter().any(|line| line.starts_with("home.runtime.ended code=7 ") && line.ends_with(" failing=1")), "{log:?}");
    }

    #[test]
    fn a_runtime_killed_from_outside_is_started_again() {
        let (reports, _, ran) = supervise("listen", quick(), |reports, peer, _| {
            assert!(reports.wait(1, |report| matches!(report, Report::Running { restarts: 0, .. })));
            let first = peer.load(Ordering::SeqCst);
            assert!(first > 0 && alive(first));
            system::tests::kill_from_outside(first);
            assert!(reports.wait(1, |report| matches!(report, Report::Running { restarts: 1, .. })), "started again");
            let second = peer.load(Ordering::SeqCst);
            assert!(second > 0 && second != first && !alive(first));
        });
        assert_eq!(ran, Ok(()));
        assert!(reports.contains(&Report::Restarting { restarts: 1, code: Code::Crashed, failing: false }));
        assert_eq!(reports.last(), Some(&Report::Stopped));
    }

    #[test]
    fn a_runtime_that_never_listens_or_stops_answering_is_ended() {
        let silent = Timing { listen: Duration::from_millis(300), ..quick() };
        let (reports, _, _) = supervise("silent", silent, |reports, _, _| {
            assert!(reports.wait(1, |report| matches!(report, Report::Restarting { code: Code::NoStart, .. })));
        });
        assert!(!reports.iter().any(|report| matches!(report, Report::Running { .. })));
        let (reports, _, _) = supervise("sick", quick(), |reports, _, _| {
            assert!(reports.wait(1, |report| matches!(report, Report::Restarting { code: Code::Unhealthy, .. })));
        });
        assert!(!reports.iter().any(|report| matches!(report, Report::Running { .. })), "never healthy, never running");
    }

    /// Waits for the counts an output logs once the runtime's streams have ended, and gives them by name.
    fn counted(log: &Recorded) -> Vec<(String, u64)> {
        let until = Instant::now() + Duration::from_secs(30);
        loop {
            if let Some(line) = log.lines().into_iter().find(|line| line.starts_with("home.runtime.output ")) {
                let fields = line.split(' ').skip(1).filter_map(|field| field.split_once('='));
                return fields.map(|(name, count)| (String::from(name), count.parse().expect("a number"))).collect();
            }
            assert!(Instant::now() < until, "no counts: {:?}", log.lines());
            std::thread::sleep(Duration::from_millis(10));
        }
    }

    fn count(counts: &[(String, u64)], name: &str) -> u64 {
        counts.iter().find(|(named, _)| named == name).map(|(_, count)| *count).expect(name)
    }

    #[test]
    fn of_what_a_runtime_writes_only_its_own_log_lines_are_kept_held_to_the_field_rule() {
        let dir = TempDir::new("home-supervise-output");
        let began = logs::now_ms() / MS_A_DAY;
        let log = Arc::new(Recorded::default());
        let output = Output::new(dir.path(), Arc::clone(&log) as Arc<dyn Sink>);
        let (_, _, ran) = supervise_in(&dir, "chatty", quick(), &output, |reports, _, _| {
            assert!(reports.wait(1, |report| matches!(report, Report::Running { .. })), "{:?}", reports.all());
        });
        assert_eq!(ran, Ok(()));
        let counts = counted(&log);
        assert_eq!((count(&counts, "kept"), count(&counts, "fields"), count(&counts, "lost")), (3, 1, 0), "{counts:?}");
        // The test program's own lines, as it runs as the fake runtime, are dropped with the rest.
        assert!(count(&counts, "dropped") >= 3, "{counts:?}");
        let files: Vec<PathBuf> = fs::read_dir(dir.path())
            .expect("the folder")
            .flatten()
            .map(|entry| entry.path())
            .filter(|path| path.file_name().and_then(|name| name.to_str()).is_some_and(|name| name.starts_with("runtime-")))
            .collect();
        let days = [began, logs::now_ms() / MS_A_DAY].map(|day| format!("runtime-{}.log", logs::date(day)));
        assert!(!files.is_empty() && files.iter().all(|file| days.iter().any(|day| file.ends_with(day))), "the UTC day's: {files:?}");
        let text: String = files.iter().map(|file| fs::read_to_string(file).expect("the day's file")).collect();
        let mut kept: Vec<&str> = text.lines().map(|line| line.split_once(' ').expect("a time, then the line").1).collect();
        kept.sort_unstable();
        assert_eq!(
            kept,
            [r#"{"code":"model.timeout","event":"turn.end","ms":1250}"#, r#"{"event":"alarm.failed","step":3}"#, r#"{"event":"command.failed","n":2}"#]
        );
        assert!(!text.contains(CANARY) && !text.contains("workerd") && !text.contains("Sylo.alarm"), "{text}");
    }

    /// Kept lines that never reach the disk until a test lets them: a disk that is stuck.
    struct Stuck(Mutex<Option<mpsc::Receiver<()>>>);

    impl Keep for Stuck {
        fn keep(&self, _: u64, _: &str) -> bool {
            if let Some(gate) = self.0.lock().unwrap_or_else(PoisonError::into_inner).take() {
                let _ = gate.recv();
            }
            true
        }
    }

    /// The fake runtime writes far more than its pipes hold before it listens, and listens all the same: what the stuck disk has no room for is lost.
    #[test]
    fn a_runtime_that_writes_more_than_its_pipes_hold_runs_while_the_disk_is_stuck() {
        let dir = TempDir::new("home-supervise-flood");
        let (open, gate) = mpsc::channel();
        let log = Arc::new(Recorded::default());
        let output = Output::with(Arc::new(Stuck(Mutex::new(Some(gate)))), Arc::new(logs::now_ms), Arc::clone(&log) as Arc<dyn Sink>);
        let (reports, _, _) = supervise_in(&dir, "flood", quick(), &output, |reports, _, _| {
            let running = reports.wait(1, |report| matches!(report, Report::Running { .. }));
            let _ = open.send(());
            assert!(running, "{:?}", reports.all());
        });
        assert!(!reports.iter().any(|report| matches!(report, Report::Restarting { .. })), "never stalled into a restart: {reports:?}");
        let counts = counted(&log);
        assert!(count(&counts, "lost") > 0, "{counts:?}");
        assert!(count(&counts, "kept") + count(&counts, "lost") >= 2 * (FLOOD / FLOOD_LINE.len()) as u64, "{counts:?}");
    }

    /// The workerd a home runs, as `apps/home` finds it (wrangler's, in the lockfile), when the workspace's packages are installed.
    pub(in crate::home) fn pinned_workerd() -> Option<(PathBuf, String)> {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../..");
        let wrangler = fs::canonicalize(root.join("apps/home/node_modules/wrangler")).ok()?;
        let package: serde_json::Value = serde_json::from_slice(&fs::read(wrangler.parent()?.join("workerd/package.json")).ok()?).ok()?;
        let version = package["version"].as_str()?.to_owned();
        let binary = root.join(system::tests::pinned_program(&version));
        binary.is_file().then_some((binary, version))
    }

    /// An answer as far as its length says, as workerd on Windows holds a connection open for seconds after the answer it said was its last.
    pub(in crate::home) fn get(port: u16, path: &str) -> String {
        let mut stream = TcpStream::connect(SocketAddr::from((Ipv4Addr::LOCALHOST, port))).expect("connected");
        stream.set_read_timeout(Some(Duration::from_secs(10))).expect("a timeout");
        write!(stream, "GET {path} HTTP/1.1\r\nhost: localhost\r\nconnection: close\r\n\r\n").expect("asked");
        let mut answer = Vec::new();
        let mut chunk = [0_u8; 1024];
        while let Ok(read) = stream.read(&mut chunk) {
            answer.extend_from_slice(chunk.get(..read).unwrap_or_default());
            let text = String::from_utf8_lossy(&answer);
            let whole = text.split_once("\r\n\r\n").is_some_and(|(head, body)| {
                let length =
                    head.lines().find_map(|line| line.to_ascii_lowercase().strip_prefix("content-length:").map(|length| length.trim().parse::<usize>()));
                length.is_some_and(|length| length.is_ok_and(|length| body.len() >= length))
            });
            if read == 0 || whole {
                break;
            }
        }
        String::from_utf8_lossy(&answer).into_owned()
    }
}
