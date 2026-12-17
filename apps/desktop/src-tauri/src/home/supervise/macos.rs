//! The Mac's side of the supervisor: started with descriptor 3 for its control messages, where workerd writes the port it listens on as one JSON
//! line, and the bridge's unix socket as the `keeper` service. Stopped gracefully: SIGTERM, which workerd answers by finishing the requests in flight, then
//! SIGKILL after ten seconds.
//!
//! The process's end is waited for on a thread of its own without taking it (`waitid` with `WNOWAIT`), so a signal is only ever sent to a
//! process that is still this supervisor's child, never to one that took its number after.

#![allow(unsafe_code)]

use std::ffi::{OsStr, OsString};
use std::fs::{self, File};
use std::io::{BufRead, BufReader, Read, Write};
use std::os::fd::{FromRawFd, RawFd};
use std::os::unix::ffi::OsStrExt;
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::Ordering;
use std::sync::mpsc::Sender;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};

use super::super::component::Verified;
use super::super::logs::Sink;
use super::{BLOBS, Heard, KEEPER, OBJECTS, SOCKET, Supervisor, healthy};

/// A process's number here.
pub(super) type Pid = libc::pid_t;

/// The descriptor workerd writes its control messages to.
pub const CONTROL_FD: RawFd = 3;
/// The arguments to `workerd serve` for a home, as `apps/home`'s `homeArgs` writes them: the folders and the bridge's socket the agent made,
/// a loopback port the system picks, and descriptor 3 for the port.
pub fn args(config: &Path, objects: &Path, blobs: &Path, keeper: &Path) -> Vec<OsString> {
    let named = |flag: &str, name: &str, path: &Path| {
        let mut arg = OsString::from(format!("{flag}={name}="));
        arg.push(path);
        arg
    };
    let mut keeper_arg = OsString::from(format!("--external-addr={KEEPER}=unix:"));
    keeper_arg.push(keeper);
    vec![
        OsString::from("serve"),
        OsString::from("--experimental"),
        named("--directory-path", OBJECTS, objects),
        named("--directory-path", BLOBS, blobs),
        keeper_arg,
        OsString::from(format!("--socket-addr={SOCKET}=127.0.0.1:0")),
        OsString::from(format!("--control-fd={CONTROL_FD}")),
        config.as_os_str().to_owned(),
    ]
}

/// Writes `text` to the temporary `temp` (0600), flushed, and renames it over `path`.
pub(super) fn put_whole(temp: &Path, path: &Path, text: &[u8]) -> std::io::Result<()> {
    let mut file = fs::OpenOptions::new().write(true).create(true).truncate(true).open(temp)?;
    fs::set_permissions(temp, std::os::unix::fs::PermissionsExt::from_mode(0o600))?;
    file.write_all(text)?;
    file.sync_all()?;
    fs::rename(temp, path)
}

/// Whether the process `pid` is running (or is a child not yet waited for).
pub fn alive(pid: u32) -> bool {
    let Ok(pid) = libc::pid_t::try_from(pid) else { return false };
    if pid <= 0 {
        return false;
    }
    // SAFETY: signal 0 only asks whether the process exists; no signal is sent.
    let answered = unsafe { libc::kill(pid, 0) };
    answered == 0 || std::io::Error::last_os_error().raw_os_error() == Some(libc::EPERM)
}

/// When the process `pid` started, in microseconds since the epoch, as the system says: `None` for a process that isn't there or can't be
/// read. With the number, it names one process: a number used again later starts at another time.
pub fn started(pid: u32) -> Option<u64> {
    let pid = libc::c_int::try_from(pid).ok().filter(|pid| *pid > 0)?;
    // SAFETY: a plain struct of numbers, which all-zero bytes make a valid value of.
    let mut info: libc::proc_bsdinfo = unsafe { std::mem::zeroed() };
    let size = libc::c_int::try_from(std::mem::size_of::<libc::proc_bsdinfo>()).ok()?;
    // SAFETY: `info` is writable memory of the size given, which outlives the call.
    let read = unsafe { libc::proc_pidinfo(pid, libc::PROC_PIDTBSDINFO, 0, (&raw mut info).cast(), size) };
    (read == size).then(|| info.pbi_start_tvsec.saturating_mul(1_000_000).saturating_add(info.pbi_start_tvusec))
}

/// The program the process `pid` runs, as the system knows it.
fn program_of(pid: libc::pid_t) -> Option<PathBuf> {
    let mut buffer = vec![0_u8; usize::try_from(libc::PROC_PIDPATHINFO_MAXSIZE).ok()?];
    // SAFETY: `buffer` is writable memory of the size given, which outlives the call.
    let length = unsafe { libc::proc_pidpath(pid, buffer.as_mut_ptr().cast(), u32::try_from(buffer.len()).ok()?) };
    let length = usize::try_from(length).ok().filter(|length| *length > 0)?;
    buffer.truncate(length);
    Some(PathBuf::from(OsStr::from_bytes(&buffer)))
}

/// Ends a runtime an earlier agent left running, as `started` names it: only a process whose program is under `runtime`, so a number another
/// process took since is never signalled. Waits up to five seconds for it to go.
pub fn end_left_behind(started: &Path, runtime: &Path, log: &dyn Sink) {
    let Some(pid) = fs::read_to_string(started).ok().and_then(|text| text.trim().parse::<libc::pid_t>().ok()).filter(|pid| *pid > 0) else {
        let _ = fs::remove_file(started);
        return;
    };
    let runtime = fs::canonicalize(runtime).unwrap_or_else(|_| runtime.to_path_buf());
    if program_of(pid).is_some_and(|program| program.starts_with(&runtime)) {
        // SAFETY: a plain signal to a process this home's agent started, as its program shows.
        unsafe { libc::kill(pid, libc::SIGKILL) };
        let until = Instant::now() + Duration::from_secs(5);
        while alive(pid.unsigned_abs()) && Instant::now() < until {
            std::thread::sleep(Duration::from_millis(50));
        }
        log.event("home.runtime.left_behind_ended", &[]);
    }
    let _ = fs::remove_file(started);
}

/// A started runtime: its process number, and whether its end was seen (after which no signal is sent to that number).
pub(super) struct Started {
    pub(super) pid: Pid,
    gone: Arc<Mutex<bool>>,
}

impl Started {
    fn signal(&self, signal: libc::c_int) {
        let gone = self.gone.lock().unwrap_or_else(PoisonError::into_inner);
        if !*gone {
            // SAFETY: the process is this supervisor's child and hasn't been waited for (`gone` is false under the lock), so the number is still
            // its own.
            unsafe { libc::kill(self.pid, signal) };
        }
    }

    pub(super) fn gone(&self) -> bool {
        *self.gone.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// SIGTERM, which workerd answers by finishing the requests in flight.
    pub(super) fn ask_to_end(&self) {
        self.signal(libc::SIGTERM);
    }

    pub(super) fn kill(&self) {
        self.signal(libc::SIGKILL);
    }

    pub(super) fn healthy(&self, port: u16, timeout: Duration) -> bool {
        healthy(port, timeout)
    }
}

/// Waits on a thread of its own for `child` to end: first without taking its status, so the number stays its own until `gone` says so, then
/// for good. Tells `heard` once it has.
fn wait_for(mut child: Child, gone: Arc<Mutex<bool>>, heard: Sender<Heard>) -> bool {
    let pid = child.id();
    let waiting = std::thread::Builder::new().name(String::from("sylo-home-runtime")).spawn(move || {
        loop {
            // SAFETY: an all-zero `siginfo_t` is a valid value of the plain C struct the call fills.
            let mut info: libc::siginfo_t = unsafe { std::mem::zeroed() };
            // SAFETY: `info` is writable memory of the struct's size; WNOWAIT leaves the child to be waited for below.
            let waited = unsafe { libc::waitid(libc::P_PID, pid, &mut info, libc::WEXITED | libc::WNOWAIT) };
            if waited == 0 || std::io::Error::last_os_error().raw_os_error() != Some(libc::EINTR) {
                break;
            }
        }
        let mut gone = gone.lock().unwrap_or_else(PoisonError::into_inner);
        *gone = true;
        let _ = child.wait();
        drop(gone);
        let _ = heard.send(Heard::Exited(libc::pid_t::try_from(pid).unwrap_or_default()));
    });
    waiting.is_ok()
}

/// A pipe whose ends are both closed on exec: the child gets the write end as descriptor 3 alone.
fn control_pipe() -> std::io::Result<(File, RawFd)> {
    let mut fds = [0 as RawFd; 2];
    // SAFETY: `fds` is room for the two descriptors pipe() writes.
    if unsafe { libc::pipe(fds.as_mut_ptr()) } != 0 {
        return Err(std::io::Error::last_os_error());
    }
    for fd in fds {
        // SAFETY: a descriptor pipe() just made, which this process owns.
        unsafe { libc::fcntl(fd, libc::F_SETFD, libc::FD_CLOEXEC) };
    }
    // SAFETY: the read end is this process's own, and the File takes it over.
    Ok((unsafe { File::from_raw_fd(fds[0]) }, fds[1]))
}

/// Reads workerd's control messages on a thread of its own, telling `heard` the port its `http` socket listens on.
fn read_control(control: File, pid: libc::pid_t, heard: Sender<Heard>) -> bool {
    let reading = std::thread::Builder::new().name(String::from("sylo-home-control")).spawn(move || {
        for line in BufReader::new(control.take(64 * 1024)).lines() {
            let Ok(line) = line else { break };
            let Ok(message) = serde_json::from_str::<serde_json::Value>(&line) else { continue };
            if message["event"] == "listen"
                && message["socket"] == SOCKET
                && let Some(port) = message["port"].as_u64().and_then(|port| u16::try_from(port).ok()).filter(|port| *port > 0)
            {
                let _ = heard.send(Heard::Port(pid, port));
            }
        }
    });
    reading.is_ok()
}

impl Supervisor<'_> {
    /// Starts `component`, with descriptor 3 its control pipe, and its end and port told to `heard`. `None` if it couldn't be started.
    pub(super) fn start(&self, component: &Verified, heard: &Sender<Heard>) -> Option<Started> {
        let (control, write_end) = control_pipe().ok()?;
        let mut command = Command::new(component.path());
        command
            .args(&self.args)
            .env_clear()
            .envs(self.env.iter().map(|(name, value)| (name, value)))
            .current_dir(&self.cwd)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        // SAFETY: between fork and exec only async-signal-safe calls run: dup2 and fcntl on descriptors this process owns, and sigfillset
        // and pthread_sigmask on a set on the child's own stack.
        unsafe {
            command.pre_exec(move || {
                if write_end == CONTROL_FD {
                    if libc::fcntl(CONTROL_FD, libc::F_SETFD, 0) != 0 {
                        return Err(std::io::Error::last_os_error());
                    }
                } else if libc::dup2(write_end, CONTROL_FD) != CONTROL_FD {
                    return Err(std::io::Error::last_os_error());
                }
                // The agent waits for its signals on a thread of its own, with them blocked everywhere else; the runtime takes its own.
                let mut all: libc::sigset_t = std::mem::zeroed();
                libc::sigfillset(&mut all);
                libc::pthread_sigmask(libc::SIG_UNBLOCK, &all, std::ptr::null_mut());
                Ok(())
            });
        }
        let spawned = command.spawn();
        // SAFETY: the write end is this process's own, and the child holds its copy now.
        unsafe { libc::close(write_end) };
        let mut child = match spawned {
            Ok(child) => child,
            Err(_) => {
                self.log.event("home.runtime.unstarted", &[]);
                return None;
            }
        };
        let streams = super::output::streams_of(&mut child);
        let pid = libc::pid_t::try_from(child.id()).ok()?;
        let _ = fs::write(&self.started, format!("{pid}\n"));
        self.peer.store(child.id(), Ordering::SeqCst);
        let gone = Arc::new(Mutex::new(false));
        // Without these threads its port or its end would go unheard, or its output would fill and stall it: it is ended at once, and counted as a
        // start that didn't listen.
        let read = read_control(control, pid, heard.clone()) && self.output.read(streams);
        if !wait_for(child, Arc::clone(&gone), heard.clone()) {
            // SAFETY: the process was just started by this supervisor and nothing has waited for it.
            unsafe { libc::kill(pid, libc::SIGKILL) };
            self.log.event("home.runtime.unwatched", &[]);
            return None;
        }
        let started = Started { pid, gone };
        if !read {
            self.log.event("home.runtime.unwatched", &[]);
            started.signal(libc::SIGKILL);
        }
        Some(started)
    }
}

#[cfg(test)]
pub(super) mod tests {
    use std::ffi::OsString;
    use std::fs;
    use std::io::Write;
    use std::net::TcpListener;
    use std::os::fd::FromRawFd;
    use std::path::Path;
    use std::process::{Command, Stdio};
    use std::sync::Arc;
    use std::sync::atomic::{AtomicU32, Ordering};
    use std::time::{Duration, Instant};

    use super::{alive, args, end_left_behind};
    use crate::hands::testing::TempDir;
    use crate::home::bridge::{self, Bridge, Unkept};
    use crate::home::component::{Refusal, Verified};
    use crate::home::logs::{Discard, Recorded, Sink};
    use crate::home::state::Code;
    use crate::home::supervise::tests::{Reports, get, pinned_workerd, quick, supervise};
    use crate::home::supervise::{FIXTURE, Output, Report, Stop, Supervisor, Timing, write_fixture};

    /// Anything the fake runtime in `mode` does before it listens: ignoring SIGTERM, as a runtime stuck on its requests in flight would.
    pub(in crate::home::supervise) fn before_listening(mode: &str) {
        if mode == "stubborn" {
            // SAFETY: ignoring SIGTERM in this process alone, as a runtime stuck on its requests in flight would.
            unsafe { libc::signal(libc::SIGTERM, libc::SIG_IGN) };
        }
    }

    /// The fake runtime's listener, on a port the system picks, told to the supervisor on the control descriptor as workerd tells it.
    pub(in crate::home::supervise) fn listen_as_told() -> TcpListener {
        let listener = TcpListener::bind("127.0.0.1:0").expect("a port");
        let port = listener.local_addr().expect("its address").port();
        // SAFETY: descriptor 3 is the control pipe the supervisor gave this process, owned by it alone.
        let mut control = unsafe { fs::File::from_raw_fd(super::CONTROL_FD) };
        writeln!(control, r#"{{"event":"listen","socket":"http","port":{port}}}"#).expect("the port told");
        listener
    }

    /// A Mac's runtime learns nothing from its arguments.
    pub(in crate::home::supervise) const fn fake_port_args() -> Vec<OsString> {
        Vec::new()
    }

    pub(in crate::home::supervise) fn kill_from_outside(pid: u32) {
        let killed = Command::new("/bin/kill").args(["-9", &pid.to_string()]).status().expect("kill runs");
        assert!(killed.success());
    }

    /// Where the pinned program is, from the root of the workspace.
    pub(in crate::home::supervise) fn pinned_program(version: &str) -> String {
        let arch = if cfg!(target_arch = "aarch64") { "arm64" } else { "64" };
        format!("node_modules/.pnpm/@cloudflare+workerd-darwin-{arch}@{version}/node_modules/@cloudflare/workerd-darwin-{arch}/bin/workerd")
    }

    #[test]
    fn a_stop_asks_first_and_ends_a_runtime_that_doesnt_listen() {
        let stubborn = Timing { grace: Duration::from_millis(300), ..quick() };
        let mut pid = 0;
        let (reports, log, _) = supervise("stubborn", stubborn, |reports, peer, _| {
            assert!(reports.wait(1, |report| matches!(report, Report::Running { .. })));
            pid = peer.load(Ordering::SeqCst);
        });
        assert!(log.contains(&String::from("home.runtime.killed")), "SIGKILL after the grace period: {log:?}");
        assert!(!alive(pid));
        assert_eq!(reports.last(), Some(&Report::Stopped));
        let (_, log, _) = supervise("listen", quick(), |reports, _, _| {
            assert!(reports.wait(1, |report| matches!(report, Report::Running { .. })));
        });
        assert!(!log.contains(&String::from("home.runtime.killed")), "a runtime that ends on SIGTERM isn't killed");
    }

    #[test]
    fn a_component_that_fails_its_check_is_never_run_and_a_failed_download_is_tried_again() {
        let dir = TempDir::new("home-refused");
        let asked = AtomicU32::new(0);
        let component = || {
            if asked.fetch_add(1, Ordering::SeqCst) < 2 { Err(Refusal::Download) } else { Err(Refusal::Team) }
        };
        let (reports, peer, stop, log) = (Reports::default(), AtomicU32::new(0), Stop::default(), Recorded::default());
        let report = |report: Report| reports.push(report);
        let supervisor = Supervisor {
            component: &component,
            args: Vec::new(),
            env: Vec::new(),
            cwd: dir.path().to_path_buf(),
            started: dir.path().join("runtime.pid"),
            peer: &peer,
            stop: &stop,
            report: &report,
            log: &log,
            output: &Output::new(dir.path(), Arc::new(Discard)),
            timing: quick(),
        };
        assert_eq!(supervisor.run(), Err(Refusal::Team));
        assert_eq!(
            reports.all(),
            [
                Report::Restarting { restarts: 1, code: Code::DownloadFailed, failing: false },
                Report::Restarting { restarts: 2, code: Code::DownloadFailed, failing: false },
                Report::Refused(Refusal::Team),
            ]
        );
        assert!(log.has("home.runtime.refused"));
        assert_eq!(asked.load(Ordering::SeqCst), 3, "checked before every start");
    }

    #[test]
    fn a_runtime_an_earlier_agent_left_is_ended_and_no_other_process() {
        let dir = TempDir::new("home-left");
        let runtime = dir.path().join("runtime");
        fs::create_dir_all(runtime.join("1.2.3")).expect("a folder");
        // A copy of this test program as the runtime (a copy of one of the system's own wouldn't run), the fake runtime staying silent.
        let copy = runtime.join("1.2.3").join("workerd");
        fs::copy(std::env::current_exe().expect("this test program"), &copy).expect("a program in the runtime's folder");
        // Started in the background by a shell that ends, as a killed agent's runtime is left: its parent is the system now.
        let started = |program: &Path, args: &str| -> u32 {
            let script = format!("SYLO_TEST_FAKE_RUNTIME=silent \"$0\" {args} >/dev/null 2>&1 & echo $!");
            let out = Command::new("/bin/sh").args(["-c", &script]).arg(program).stdin(Stdio::null()).output().expect("sh runs");
            String::from_utf8_lossy(&out.stdout).trim().parse().expect("its pid")
        };
        let left = started(&copy, "--exact home::supervise::tests::fake_runtime --test-threads=1 -q");
        let until = Instant::now() + Duration::from_secs(10);
        while !super::program_of(libc::pid_t::try_from(left).expect("a pid")).is_some_and(|program| program.ends_with("1.2.3/workerd")) {
            assert!(Instant::now() < until, "the left-behind runtime started");
            std::thread::sleep(Duration::from_millis(20));
        }
        let pid_file = dir.path().join("runtime.pid");
        fs::write(&pid_file, format!("{left}\n")).expect("written down");
        let log = Recorded::default();
        end_left_behind(&pid_file, &runtime, &log);
        assert!(!alive(left), "ended");
        assert!(log.has("home.runtime.left_behind_ended") && !pid_file.exists());
        // A number that names another program now is never signalled.
        let other = started(Path::new("/bin/sleep"), "60");
        fs::write(&pid_file, format!("{other}\n")).expect("written down");
        end_left_behind(&pid_file, &runtime, &log);
        assert!(alive(other), "not this home's runtime");
        let _ = Command::new("/bin/kill").args(["-9", &other.to_string()]).status();
    }

    #[test]
    fn the_runtime_is_started_as_apps_home_starts_it() {
        let made = args(Path::new("/h/runtime/fixture/config.capnp"), Path::new("/h/do"), Path::new("/h/blobs"), Path::new("/t/bridge.sock"));
        let made: Vec<String> = made.iter().map(|arg| arg.to_string_lossy().into_owned()).collect();
        assert_eq!(
            made,
            [
                "serve",
                "--experimental",
                "--directory-path=do=/h/do",
                "--directory-path=blobs=/h/blobs",
                "--external-addr=keeper=unix:/t/bridge.sock",
                "--socket-addr=http=127.0.0.1:0",
                "--control-fd=3",
                "/h/runtime/fixture/config.capnp",
            ]
        );
        // The same service names as apps/home's generated configuration, so the same command line serves both; the real runtime's test
        // below starts workerd with it.
        let fixture = include_str!("../fixture/config.capnp");
        for service in [
            "(name = \"do\", disk",
            "(name = \"blobs\", disk",
            "(name = \"keeper\", external",
            "network = (allow = [\"public\"]",
            "sockets = [(name = \"http\"",
        ] {
            assert!(fixture.contains(service), "{service}");
        }
    }

    // The real runtime: the lockfile's workerd with the fixture configuration, its bridge answered, killed and started again. The desktop
    // jobs build without the workspace's packages, so there it says it was skipped; every run with them installed runs it.
    #[test]
    fn workerd_runs_reaches_the_bridge_and_is_started_again_when_killed() {
        let Some((workerd, version)) = pinned_workerd() else {
            eprintln!("no pinned workerd installed (pnpm install --frozen-lockfile): the real runtime's test didn't run");
            return;
        };
        let dir = TempDir::new("hw");
        let places = crate::home::Places::under(dir.path());
        places.make().expect("the home's folders");
        let socket = bridge::place(&dir.path().join("b")).expect("the bridge's place");
        let (peer, log, leaving) = (Arc::new(AtomicU32::new(0)), Arc::new(Recorded::default()), Arc::new(std::sync::atomic::AtomicBool::new(false)));
        let sink: Arc<dyn Sink> = Arc::clone(&log) as Arc<dyn Sink>;
        Bridge::bind(&socket).expect("bound").serve(Arc::clone(&peer), Arc::new(Unkept), sink, Arc::clone(&leaving)).expect("serving");
        let config = write_fixture(&places.runtime().join(FIXTURE)).expect("the configuration");
        let component = || Ok(Verified::unchecked(&workerd, &version));
        let (reports, stop) = (Reports::default(), Stop::default());
        let report = |report: Report| reports.push(report);
        let supervisor = Supervisor {
            component: &component,
            args: args(&config, &places.objects(), &places.blobs(), &socket),
            env: Vec::new(),
            cwd: places.root().to_path_buf(),
            started: places.started(),
            peer: &peer,
            stop: &stop,
            report: &report,
            log: log.as_ref(),
            output: &Output::new(&places.logs(), Arc::new(Discard)),
            timing: Timing { first: Duration::from_millis(100), ..Timing::default() },
        };
        let running = |restarts: u32| -> u16 {
            assert!(reports.wait(1, |report| matches!(report, Report::Running { restarts: r, .. } if *r == restarts)), "{:?}", reports.all());
            reports.all().iter().rev().find_map(|report| if let Report::Running { port, .. } = report { Some(*port) } else { None }).expect("a port")
        };
        std::thread::scope(|scope| {
            let ran = scope.spawn(|| supervisor.run());
            let port = running(0);
            assert!(get(port, "/health").ends_with(r#"{"ok":true}"#));
            let bridged = get(port, "/bridge");
            assert!(bridged.ends_with(r#"{"ok":true}"#), "the bridge answers the runtime: {bridged} {:?}", log.lines());
            let first = peer.load(Ordering::SeqCst);
            assert_eq!(fs::read_to_string(places.started()).expect("written down").trim(), first.to_string());
            assert!(Command::new("/bin/kill").args(["-9", &first.to_string()]).status().expect("kill runs").success());
            let port = running(1);
            assert!(get(port, "/health").ends_with(r#"{"ok":true}"#));
            let second = peer.load(Ordering::SeqCst);
            assert!(second != first && !alive(first));
            stop.request();
            assert_eq!(ran.join().expect("the supervisor's thread"), Ok(()));
            assert!(!alive(second), "stopped with SIGTERM");
        });
        leaving.store(true, Ordering::SeqCst);
        assert!(log.lines().contains(&String::from("home.bridge.call op=1")), "{:?}", log.lines());
        assert!(!log.lines().contains(&String::from("home.runtime.killed")), "workerd ends on SIGTERM, within the grace period");
        assert!(!places.started().exists());
    }
}
