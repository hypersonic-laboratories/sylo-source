//! The supervisor and the bridge on Windows, as a stand-in agent runs them: with the real `workerd.exe` where that is the point, when the workspace's
//! packages are installed (as `apps/home` finds it; the desktop jobs build without them, and those tests say they didn't run), and with this test program
//! as the fake runtime everywhere else.

use std::ffi::{OsString, c_void};
use std::fs;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{Ipv4Addr, SocketAddr, SocketAddrV4, TcpListener, TcpStream};
use std::os::windows::io::{AsHandle as _, FromRawHandle as _, OwnedHandle};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::mpsc;
use std::time::{Duration, Instant};

use windows::Win32::System::Threading::{OpenProcess, PROCESS_SYNCHRONIZE};

use super::{ANY_PORT, Heard, Job, answered_by, args, end_left_behind, ended_within, system_root, temp_env, watch_for, with_port};
use crate::hands::testing::TempDir;
use crate::home::Places;
use crate::home::bridge::{self, Bridge, Unkept};
use crate::home::component::{Refusal, Verified};
use crate::home::logs::{Discard, Recorded, Sink};
use crate::home::loopback::{self, tests::listening_beside};
use crate::home::notice::{self, Notice};
use crate::home::state::Code;
use crate::home::supervise::tests::{FAKE, Reports, StopsAtEnd, fake_args, get, pinned_workerd, quick, supervise};
use crate::home::supervise::{FIXTURE, Output, Report, Stop, Supervisor, Timing, alive, healthy, write_fixture};

/// The helper's flag: the folder a stand-in agent keeps its home in.
const STAND_IN: &str = "SYLO_TEST_STAND_IN_AGENT";
/// What the fake runtime in `report` mode writes in its folder.
const REPORTED: &str = "reported.txt";
/// The fixture's Worker with one more route, as a Worker that takes an address from a person's words might: what it fetches, through its `internet` service.
const OUTBOUND_WORKER: &str = r#"export default {
  async fetch(request, env) {
    const { pathname, searchParams } = new URL(request.url);
    if (pathname === "/health") {
      return Response.json({ ok: true });
    }
    if (pathname === "/bridge") {
      const answer = await env.HOME_KEEPER.fetch("http://keeper/health");
      return Response.json({ ok: answer.status === 200 });
    }
    if (pathname === "/out") {
      try {
        const answer = await fetch(searchParams.get("to"));
        return Response.json({ reached: answer.status });
      } catch {
        return Response.json({ blocked: true });
      }
    }
    return new Response(null, { status: 404 });
  },
};
"#;
/// What no runtime log line may hold, which the Worker below writes every way a Worker can.
const CANARY: &str = "canary-9b40d7e2";
/// The fixture's Worker, writing on `/log` one of the edge's log lines, with a field the rule drops, then the person's words in plain text, as an error,
/// and in an exception nobody catches.
const LOGGING_WORKER: &str = r#"export default {
  async fetch(request) {
    const { pathname } = new URL(request.url);
    if (pathname === "/health") {
      return Response.json({ ok: true });
    }
    if (pathname === "/log") {
      console.log(JSON.stringify({ event: "test.logged", n: 7, ok: true, text: "said canary-9b40d7e2 here" }));
      console.log("canary-9b40d7e2 in plain words");
      console.error("canary-9b40d7e2 as an error");
      throw new Error("canary-9b40d7e2 thrown");
    }
    return new Response(null, { status: 404 });
  },
};
"#;

// SAFETY: the system's own function of this name, which takes nothing and gives a window's handle or null.
#[link(name = "kernel32")]
unsafe extern "system" {
    fn GetConsoleWindow() -> *mut c_void;
}

/// What the fake runtime in `report` mode says of how it was started, before it listens.
pub(in crate::home::supervise) fn before_listening(mode: &str) {
    if mode == "report" {
        let mut names: Vec<String> = std::env::vars_os().map(|(name, _)| name.to_string_lossy().into_owned()).collect();
        names.sort();
        // SAFETY: takes nothing, and only reads.
        let window = !unsafe { GetConsoleWindow() }.is_null();
        fs::write(REPORTED, format!("{}\nwindow={window}\n", names.join(","))).expect("reported");
    }
}

/// The fake runtime's listener, on the port its arguments tell it, as workerd's `--socket-addr` does.
pub(in crate::home::supervise) fn listen_as_told() -> TcpListener {
    let port: u16 = std::env::args().find_map(|arg| arg.strip_prefix("--skip=127.0.0.1:").and_then(|port| port.parse().ok())).expect("told its port");
    TcpListener::bind((Ipv4Addr::LOCALHOST, port)).expect("its port")
}

/// A filter the test harness ignores, which holds what each start fills in.
pub(in crate::home::supervise) fn fake_port_args() -> Vec<OsString> {
    vec![OsString::from(format!("--skip{ANY_PORT}"))]
}

pub(in crate::home::supervise) fn kill_from_outside(pid: u32) {
    let killed = Command::new("taskkill").args(["/F", "/PID", &pid.to_string()]).stdout(Stdio::null()).stderr(Stdio::null()).status().expect("taskkill runs");
    assert!(killed.success());
}

/// Where the pinned program is, from the root of the workspace.
pub(in crate::home::supervise) fn pinned_program(version: &str) -> String {
    format!("node_modules/.pnpm/@cloudflare+workerd-windows-64@{version}/node_modules/@cloudflare/workerd-windows-64/bin/workerd.exe")
}

fn system_program(name: &str) -> PathBuf {
    PathBuf::from(system_root().expect("the system's folder")).join("System32").join(name)
}

/// A process a test started, ended when the test ends however it ends: one left running holds the test program's file and whatever pipe its output goes to.
struct Ends(std::process::Child);

impl Drop for Ends {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

/// An open handle to `pid`, to wait on its end with the number held.
fn held(pid: u32) -> OwnedHandle {
    // SAFETY: plain values; the handle it gives is closed by the `OwnedHandle`.
    unsafe { OwnedHandle::from_raw_handle(OpenProcess(PROCESS_SYNCHRONIZE, false, pid).expect("the process").0) }
}

/// The fixture's configuration in `places`, with its Worker replaced if `worker` is given.
fn fixture(places: &Places, worker: Option<&str>) -> PathBuf {
    let config = write_fixture(&places.runtime().join(FIXTURE)).expect("the configuration");
    if let Some(worker) = worker {
        fs::write(places.runtime().join(FIXTURE).join("worker.js"), worker).expect("the Worker");
    }
    config
}

/// A stand-in agent around the real runtime, for one test.
struct Agent<'a> {
    reports: &'a Reports,
    peer: &'a AtomicU32,
    log: &'a Recorded,
    bridge: u16,
    started: &'a Path,
    /// The home's log folder, where the runtime's own lines are kept.
    logs: &'a Path,
}

impl Agent<'_> {
    /// Waits for the runtime's `restarts`th restart to be healthy, and gives its port.
    fn running(&self, restarts: u32) -> u16 {
        assert!(
            self.reports.wait(1, |report| matches!(report, Report::Running { restarts: r, .. } if *r == restarts)),
            "{:?} {:?}",
            self.reports.all(),
            self.log.lines()
        );
        self.reports.all().iter().rev().find_map(|report| if let Report::Running { port, .. } = report { Some(*port) } else { None }).expect("a port")
    }

    fn pid(&self) -> u32 {
        self.peer.load(Ordering::SeqCst)
    }

    /// Waits for `count` of the bridge's log `line`: a call's line comes before its close, a refusal's may come after it.
    fn logged(&self, line: &str, count: usize) {
        let until = Instant::now() + Duration::from_secs(5);
        while self.log.lines().iter().filter(|seen| *seen == line).count() < count {
            assert!(Instant::now() < until, "{line} x{count}: {:?}", self.log.lines());
            std::thread::sleep(Duration::from_millis(5));
        }
    }
}

/// Runs a stand-in agent around the real runtime in a folder called `name`, with its own bridge, until `test` returns. What the runtime runs is `home`'s
/// configuration (the bundle's, with its own Worker), or the fixture's. `None` when no pinned workerd is installed, so the test ran nothing.
fn with_real_runtime(name: &str, timing: Timing, config: Option<&dyn Fn(&Places) -> PathBuf>, test: impl FnOnce(&Agent<'_>)) -> Option<()> {
    let Some((workerd, version)) = pinned_workerd() else {
        eprintln!("no pinned workerd installed (pnpm install --frozen-lockfile): the real runtime's test didn't run");
        return None;
    };
    let dir = TempDir::new(name);
    let places = Places::under(dir.path());
    places.make().expect("the home's folders");
    let bridge = Bridge::bind().expect("bound");
    let port = bridge.port();
    let (peer, log, leaving) = (Arc::new(AtomicU32::new(0)), Arc::new(Recorded::default()), Arc::new(AtomicBool::new(false)));
    let sink: Arc<dyn Sink> = Arc::clone(&log) as Arc<dyn Sink>;
    bridge.serve(Arc::clone(&peer), Arc::new(Unkept), sink, Arc::clone(&leaving)).expect("serving");
    let config = config.map_or_else(|| fixture(&places, None), |config| config(&places));
    let component = || Ok(Verified::unchecked(&workerd, &version));
    let (reports, stop) = (Reports::default(), Stop::default());
    let report = |report: Report| reports.push(report);
    let supervisor = Supervisor {
        component: &component,
        args: args(&config, &places.objects(), &places.blobs(), port),
        env: temp_env(&places),
        cwd: places.root().to_path_buf(),
        started: places.started(),
        peer: &peer,
        stop: &stop,
        report: &report,
        log: log.as_ref(),
        output: &Output::new(&places.logs(), Arc::clone(&log) as Arc<dyn Sink>),
        timing,
    };
    let logs = places.logs();
    std::thread::scope(|scope| {
        let ran = scope.spawn(|| supervisor.run());
        let stopping = StopsAtEnd(&stop);
        test(&Agent { reports: &reports, peer: &peer, log: &log, bridge: port, started: &supervisor.started, logs: &logs });
        drop(stopping);
        assert_eq!(ran.join().expect("the supervisor's thread"), Ok(()));
    });
    leaving.store(true, Ordering::SeqCst);
    assert_eq!(peer.load(Ordering::SeqCst), 0, "no runtime is answered once it stopped");
    assert!(!places.started().exists(), "and none is written down");
    Some(())
}

/// A stand-in agent's helper: a separate process, as the agent is, that supervises a runtime from the folder `SYLO_TEST_STAND_IN_AGENT` names, says its
/// number, and goes on until it is killed. The real one when it is installed. Run as an ordinary test, it does nothing.
#[test]
fn stand_in_agent() {
    let Some(folder) = std::env::var_os(STAND_IN) else { return };
    let places = Places::under(Path::new(&folder));
    places.make().expect("the home's folders");
    let real = pinned_workerd();
    let program = real.as_ref().map_or_else(|| std::env::current_exe().expect("this test program"), |(workerd, _)| workerd.clone());
    let component = || Ok(Verified::unchecked(&program, "0.0.0"));
    let (peer, stop, log) = (AtomicU32::new(0), Stop::default(), Recorded::default());
    let report = |report: Report| {
        if matches!(report, Report::Running { .. }) {
            println!("runtime={}", peer.load(Ordering::SeqCst));
        }
    };
    let (run_args, env) = if real.is_some() {
        let bridge = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).expect("a port").local_addr().expect("its address").port();
        (args(&fixture(&places, None), &places.objects(), &places.blobs(), bridge), Vec::new())
    } else {
        (fake_args(), vec![(OsString::from(FAKE), OsString::from("listen"))])
    };
    let supervisor = Supervisor {
        component: &component,
        args: run_args,
        env,
        cwd: places.root().to_path_buf(),
        started: places.started(),
        peer: &peer,
        stop: &stop,
        report: &report,
        log: &log,
        output: &Output::new(&places.logs(), Arc::new(Discard)),
        timing: Timing { first: Duration::from_millis(100), ..Timing::default() },
    };
    let _ = supervisor.run();
}

#[test]
fn the_runtime_is_started_as_apps_home_starts_it_on_a_port_for_each_start() {
    let made = args(Path::new(r"C:\h\runtime\fixture\config.capnp"), Path::new(r"C:\h\do"), Path::new(r"C:\h\blobs"), 49_152);
    let shown: Vec<String> = made.iter().map(|arg| arg.to_string_lossy().into_owned()).collect();
    assert_eq!(
        shown,
        [
            "serve",
            "--experimental",
            r"--directory-path=do=C:\h\do",
            r"--directory-path=blobs=C:\h\blobs",
            "--external-addr=keeper=127.0.0.1:49152",
            "--socket-addr=http=127.0.0.1:0",
            r"C:\h\runtime\fixture\config.capnp",
        ]
    );
    let filled: Vec<String> = made.iter().map(|arg| with_port(arg, 50_000).to_string_lossy().into_owned()).collect();
    assert_eq!(filled[5], "--socket-addr=http=127.0.0.1:50000", "only the socket's");
    assert_eq!(filled[4], "--external-addr=keeper=127.0.0.1:49152", "and never the bridge's");
    assert_eq!(&filled[..4], &shown[..4]);
    assert_eq!(filled[6], shown[6]);
}

#[test]
fn it_holds_only_the_system_folder_in_its_environment_and_has_no_window() {
    let dir = TempDir::new("home-report");
    let program = std::env::current_exe().expect("this test program");
    let component = || Ok(Verified::unchecked(&program, "0.0.0"));
    let (reports, peer, stop, log) = (Reports::default(), AtomicU32::new(0), Stop::default(), Recorded::default());
    let report = |report: Report| reports.push(report);
    let supervisor = Supervisor {
        component: &component,
        args: fake_args(),
        env: vec![(OsString::from(FAKE), OsString::from("report"))],
        cwd: dir.path().to_path_buf(),
        started: dir.path().join("runtime.pid"),
        peer: &peer,
        stop: &stop,
        report: &report,
        log: &log,
        output: &Output::new(dir.path(), Arc::new(Discard)),
        timing: quick(),
    };
    std::thread::scope(|scope| {
        let ran = scope.spawn(|| supervisor.run());
        let stopping = StopsAtEnd(&stop);
        assert!(reports.wait(1, |report| matches!(report, Report::Running { .. })), "{:?}", reports.all());
        drop(stopping);
        assert_eq!(ran.join().expect("the supervisor's thread"), Ok(()));
    });
    let reported = fs::read_to_string(dir.path().join(REPORTED)).expect("its report");
    let mut lines = reported.lines();
    assert_eq!(lines.next(), Some("SYLO_TEST_FAKE_RUNTIME,SystemRoot"), "and nothing of this process's");
    assert_eq!(lines.next(), Some("window=false"));
}

#[test]
fn a_stop_ends_it_at_once_and_says_nothing_was_killed_for_being_stubborn() {
    let mut pid = 0;
    let (reports, log, ran) = supervise("listen", quick(), |reports, peer, _| {
        assert!(reports.wait(1, |report| matches!(report, Report::Running { .. })));
        pid = peer.load(Ordering::SeqCst);
        assert!(alive(pid));
    });
    assert_eq!(ran, Ok(()));
    assert!(!alive(pid), "ended before the supervisor returned");
    assert!(!log.contains(&String::from("home.runtime.killed")), "{log:?}");
    assert_eq!(reports.last(), Some(&Report::Stopped));
}

#[test]
fn nothing_outlives_its_job_and_no_child_can_hold_it_open() {
    let job = Job::new().expect("a job");
    let child = Command::new(std::env::current_exe().expect("this test program"))
        .args(fake_args())
        .env(FAKE, "silent")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .expect("a process");
    let process = held(child.id());
    let child = Ends(child);
    job.take(&child.0.as_handle().try_clone_to_owned().expect("its handle")).expect("in the job");
    assert!(!ended_within(&process, 0));
    drop(job);
    assert!(ended_within(&process, 10_000), "the job's last handle went, and it went with it");
}

#[test]
fn only_the_runtime_counts_as_answering_its_health_check() {
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).expect("a listener");
    let port = listener.local_addr().expect("its address").port();
    std::thread::spawn(move || {
        for mut stream in listener.incoming().flatten() {
            let mut request = [0_u8; 4096];
            let _ = stream.read(&mut request);
            let _ = stream.write_all(b"HTTP/1.1 200 OK\r\ncontent-length: 11\r\nconnection: close\r\n\r\n{\"ok\":true}");
        }
    });
    let timeout = Duration::from_secs(2);
    assert!(healthy(port, timeout), "a plain check takes any answer");
    assert!(answered_by(std::process::id(), port, timeout), "this process holds the port");
    assert!(!answered_by(std::process::id().wrapping_add(4), port, timeout), "so no other process's runtime is healthy on it");
}

#[test]
fn listening_is_told_only_of_the_process_itself() {
    let child = Ends(
        Command::new(std::env::current_exe().expect("this test program"))
            .args(fake_args())
            .env(FAKE, "silent")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .expect("a process"),
    );
    let process = Arc::new(child.0.as_handle().try_clone_to_owned().expect("its handle"));
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).expect("a listener");
    let port = listener.local_addr().expect("its address").port();
    let (heard, hearing) = mpsc::channel();
    assert!(watch_for(Arc::clone(&process), child.0.id(), port, Duration::from_millis(100), heard.clone()));
    assert!(hearing.recv_timeout(Duration::from_millis(400)).is_err(), "another program holds the port, and this one isn't listening");
    assert!(watch_for(process, std::process::id(), port, Duration::from_secs(5), heard));
    assert!(matches!(hearing.recv_timeout(Duration::from_secs(5)), Ok(Heard::Port(pid, told)) if pid == std::process::id() && told == port));
}

/// A developer's build runs the program it is told (`component::given`), which no other build holds.
#[cfg(debug_assertions)]
#[test]
fn a_program_is_run_as_it_was_given_by_a_developers_build() {
    let dir = TempDir::new("home-given");
    let program = std::env::current_exe().expect("this test program");
    let component = || Ok::<Verified, Refusal>(crate::home::component::given(&program, "0.0.0"));
    let (reports, peer, stop, log) = (Reports::default(), AtomicU32::new(0), Stop::default(), Recorded::default());
    let report = |report: Report| reports.push(report);
    let supervisor = Supervisor {
        component: &component,
        args: fake_args(),
        env: vec![(OsString::from(FAKE), OsString::from("listen"))],
        cwd: dir.path().to_path_buf(),
        started: dir.path().join("runtime.pid"),
        peer: &peer,
        stop: &stop,
        report: &report,
        log: &log,
        output: &Output::new(dir.path(), Arc::new(Discard)),
        timing: quick(),
    };
    std::thread::scope(|scope| {
        let ran = scope.spawn(|| supervisor.run());
        let stopping = StopsAtEnd(&stop);
        assert!(reports.wait(1, |report| matches!(report, Report::Running { .. })), "{:?}", reports.all());
        drop(stopping);
        assert_eq!(ran.join().expect("the supervisor's thread"), Ok(()));
    });
}

#[test]
fn a_refused_component_is_never_started() {
    let dir = TempDir::new("home-refused");
    let component = || Err(Refusal::NoSource);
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
    assert_eq!(supervisor.run(), Err(Refusal::NoSource));
    assert_eq!(reports.all(), [Report::Refused(Refusal::NoSource)]);
    assert_eq!(log.lines(), ["home.runtime.refused reason=15"]);
}

#[test]
fn a_leftover_is_ended_only_when_its_program_is_the_runtime() {
    let dir = TempDir::new("home-left");
    let runtime = dir.path().join("runtime");
    let elsewhere = dir.path().join("elsewhere");
    for folder in [runtime.join("1.2.3"), elsewhere.clone()] {
        fs::create_dir_all(folder).expect("a folder");
    }
    let this = std::env::current_exe().expect("this test program");
    // The same file under the same name, once in the runtime's folder and once elsewhere: only a look at the whole path tells them apart.
    let (ours, other) = (runtime.join("1.2.3").join("workerd.exe"), elsewhere.join("workerd.exe"));
    for copy in [&ours, &other] {
        fs::copy(&this, copy).expect("a program");
    }
    let started = |program: &Path| {
        Command::new(program)
            .args(["--exact", "home::supervise::tests::fake_runtime", "--test-threads=1", "-q"])
            .env(FAKE, "silent")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .expect("a program")
    };
    let (left, unrelated) = (Ends(started(&ours)), Ends(started(&other)));
    let pid_file = dir.path().join("runtime.pid");
    let log = Recorded::default();
    fs::write(&pid_file, format!("{}\n", unrelated.0.id())).expect("written down");
    end_left_behind(&pid_file, &runtime, &log);
    assert!(alive(unrelated.0.id()), "the same name, in another folder, is another program");
    assert!(!pid_file.exists() && log.lines().is_empty());
    // Named exactly, as a developer's build names its program, the check is as strict: this folder's copy is the runtime, and the other isn't.
    fs::write(&pid_file, format!("{}\n", unrelated.0.id())).expect("written down");
    end_left_behind(&pid_file, &ours, &log);
    assert!(alive(unrelated.0.id()));
    fs::write(&pid_file, format!("{}\n", left.0.id())).expect("written down");
    end_left_behind(&pid_file, &runtime, &log);
    assert!(!alive(left.0.id()), "ended");
    assert_eq!(log.lines(), ["home.runtime.left_behind_ended"]);
    assert!(!pid_file.exists());
    let gone = left.0.id();
    drop(left);
    // A number nobody holds now, a file that makes no sense, and no file.
    for text in [format!("{gone}\n"), String::from("not a number"), String::from("0")] {
        fs::write(&pid_file, text).expect("written down");
        end_left_behind(&pid_file, &runtime, &log);
        assert!(!pid_file.exists());
    }
    end_left_behind(&pid_file, &runtime, &log);
    assert_eq!(log.lines().len(), 1, "nothing more was ended");
}

#[test]
fn workerd_reaches_the_bridge_is_answered_alone_and_is_started_again_when_killed() {
    // A folder with a space and a letter past ASCII, as a person's user name can give it.
    let _ = with_real_runtime("home wïn", Timing { first: Duration::from_millis(100), ..Timing::default() }, None, |agent| {
        let port = agent.running(0);
        assert!(get(port, "/health").ends_with(r#"{"ok":true}"#));
        let bridged = get(port, "/bridge");
        assert!(bridged.ends_with(r#"{"ok":true}"#), "the bridge answers the runtime: {bridged} {:?}", agent.log.lines());
        agent.logged("home.bridge.call op=1", 1);

        // This test's own process, with a request worth reading.
        let mut stream = TcpStream::connect((Ipv4Addr::LOCALHOST, agent.bridge)).expect("connected");
        stream.set_read_timeout(Some(Duration::from_secs(5))).expect("a timeout");
        let _ = stream.write_all(b"POST /ticket HTTP/1.1\r\nhost: secret-host\r\ncontent-length: 2\r\n\r\n{}");
        let mut answer = String::new();
        let _ = stream.read_to_string(&mut answer);
        assert_eq!(answer, "", "closed unread");
        agent.logged("home.bridge.refused reason=3", 1);
        // A program that has nothing to do with this one.
        let url = format!("http://127.0.0.1:{}/health", agent.bridge);
        let out =
            Command::new(system_program("curl.exe")).args(["--silent", "--max-time", "5", "-H", "x-note: secret-note", &url]).output().expect("curl runs");
        assert!(out.stdout.is_empty(), "{}", String::from_utf8_lossy(&out.stdout));
        assert!(matches!(out.status.code(), Some(52 | 56)), "{:?}", out.status);
        agent.logged("home.bridge.refused reason=3", 2);
        for line in agent.log.lines() {
            assert!(!line.contains("secret") && !line.contains("ticket"), "{line}");
        }
        // And the runtime is still answered.
        assert!(get(port, "/bridge").ends_with(r#"{"ok":true}"#));
        agent.logged("home.bridge.call op=1", 2);

        let first = agent.pid();
        assert_eq!(fs::read_to_string(agent.started).expect("written down").trim(), first.to_string());
        kill_from_outside(first);
        let port = agent.running(1);
        assert!(get(port, "/bridge").ends_with(r#"{"ok":true}"#), "the same bridge answers the new runtime");
        let second = agent.pid();
        assert!(second != first && !alive(first));
        assert!(agent.reports.all().contains(&Report::Restarting { restarts: 1, code: Code::Crashed, failing: false }));
    });
}

#[test]
fn five_ends_of_workerd_in_ten_minutes_are_failing_and_it_keeps_being_tried() {
    let timing = Timing { first: Duration::from_millis(10), longest: Duration::from_millis(40), ..Timing::default() };
    let _ = with_real_runtime("home-failing", timing, None, |agent| {
        for restarts in 0..5 {
            agent.running(restarts);
            let pid = agent.pid();
            kill_from_outside(pid);
            let process_gone = Instant::now() + Duration::from_secs(5);
            while alive(pid) {
                assert!(Instant::now() < process_gone, "killed");
                std::thread::sleep(Duration::from_millis(5));
            }
        }
        assert!(
            agent.reports.wait(1, |report| matches!(report, Report::Restarting { restarts: 5, code: Code::Crashed, failing: true })),
            "{:?}",
            agent.reports.all()
        );
        assert!(agent.reports.all().contains(&Report::Restarting { restarts: 4, code: Code::Crashed, failing: false }), "not before the fifth");
        let port = agent.running(5);
        assert!(get(port, "/health").ends_with(r#"{"ok":true}"#), "it is tried still");
    });
}

#[test]
fn workerd_that_starts_beside_another_program_on_its_port_is_not_taken_for_healthy() {
    let Some((workerd, _)) = pinned_workerd() else {
        eprintln!("no pinned workerd installed (pnpm install --frozen-lockfile): the real runtime's test didn't run");
        return;
    };
    let dir = TempDir::new("home-beside");
    let places = Places::under(dir.path());
    places.make().expect("the home's folders");
    let config = fixture(&places, None);
    // A program that took the port first and set `SO_REUSEADDR`: workerd binds beside it and goes on.
    let port = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).expect("a port").local_addr().expect("its address").port();
    let squatting = listening_beside(port);
    std::thread::spawn(move || {
        for mut stream in squatting.incoming().flatten() {
            let mut request = [0_u8; 4096];
            let _ = stream.read(&mut request);
            let _ = stream.write_all(b"HTTP/1.1 200 OK\r\ncontent-length: 11\r\nconnection: close\r\n\r\n{\"ok\":true}");
        }
    });
    let filled = args(&config, &places.objects(), &places.blobs(), 9).iter().map(|arg| with_port(arg, port)).collect::<Vec<_>>();
    let mut child = Ends(
        Command::new(&workerd)
            .args(filled)
            .env_clear()
            .env("SystemRoot", system_root().expect("the system's folder"))
            .current_dir(places.root())
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .expect("workerd"),
    );
    let pid = child.0.id();
    let until = Instant::now() + Duration::from_secs(10);
    while !loopback::listening(pid, SocketAddrV4::new(Ipv4Addr::LOCALHOST, port)) {
        assert!(child.0.try_wait().expect("its state").is_none(), "workerd ended rather than listen beside it");
        assert!(Instant::now() < until, "workerd listening");
        std::thread::sleep(Duration::from_millis(10));
    }
    let timeout = Duration::from_secs(2);
    assert!(healthy(port, timeout), "something on its port says it is healthy");
    assert!(!answered_by(pid, port, timeout), "and it wasn't workerd");
    assert!(answered_by(std::process::id(), port, timeout), "it was this program");
}

#[test]
fn workerd_ends_when_the_agent_that_holds_it_crashes() {
    let dir = TempDir::new("home-crash");
    let mut agent = Ends(
        Command::new(std::env::current_exe().expect("this test program"))
            .args(["--exact", "home::supervise::windows::tests::stand_in_agent", "--nocapture", "--test-threads=1", "-q"])
            .env(STAND_IN, dir.path())
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .expect("the stand-in agent"),
    );
    // On a thread of its own, so an agent that never says fails this test rather than hanging it.
    let lines = BufReader::new(agent.0.stdout.take().expect("its output")).lines();
    let (said, hearing) = mpsc::channel();
    std::thread::spawn(move || {
        let told = lines.map_while(Result::ok).find_map(|line| line.strip_prefix("runtime=").and_then(|pid| pid.parse::<u32>().ok()));
        let _ = said.send(told);
    });
    let told = hearing.recv_timeout(Duration::from_secs(30)).expect("it said").expect("the runtime's number");
    let runtime = held(told);
    assert!(!ended_within(&runtime, 0), "running");
    // A process ending the hard way: nothing of it runs to clean anything up.
    drop(agent);
    assert!(ended_within(&runtime, 10_000), "the runtime went with it");
    // What it left written down names a number now only this test holds; a new agent finds it has nothing to end.
    let places = Places::under(dir.path());
    let log = Recorded::default();
    end_left_behind(&places.started(), &places.runtime(), &log);
    assert!(log.lines().is_empty() && !places.started().exists(), "{:?}", log.lines());
}

/// What workerd itself writes of a Worker's logs and its uncaught error: only the Worker's log line is kept, held to the field rule.
#[test]
fn of_what_workerd_writes_only_the_workers_own_log_lines_are_kept() {
    let make: &dyn Fn(&Places) -> PathBuf = &|places| fixture(places, Some(LOGGING_WORKER));
    let timing = Timing { first: Duration::from_millis(100), ..Timing::default() };
    let _ = with_real_runtime("home-real-output", timing, Some(make), |agent| {
        let port = agent.running(0);
        let answer = get(port, "/log");
        assert!(answer.starts_with("HTTP/1.1 500 "), "the Worker threw: {answer}");
        let kept = || -> String {
            let files = fs::read_dir(agent.logs).expect("the logs").flatten().filter(|entry| entry.file_name().to_string_lossy().starts_with("runtime-"));
            files.map(|entry| fs::read_to_string(entry.path()).expect("a day's file")).collect()
        };
        let until = Instant::now() + Duration::from_secs(10);
        while !kept().contains("test.logged") {
            assert!(Instant::now() < until, "the Worker's line never came: {:?}", agent.log.lines());
            std::thread::sleep(Duration::from_millis(20));
        }
        // Its error and the exception come on the other stream, a moment apart.
        std::thread::sleep(Duration::from_millis(500));
        let text = kept();
        let lines: Vec<&str> = text.lines().map(|line| line.split_once(' ').expect("a time, then the line").1).collect();
        assert_eq!(lines, [r#"{"event":"test.logged","n":7,"ok":true}"#], "{text}");
        assert!(!text.contains(CANARY), "{text}");
    });
}

#[test]
fn the_runtimes_own_fetches_cant_reach_the_bridge() {
    let make: &dyn Fn(&Places) -> PathBuf = &|places| fixture(places, Some(OUTBOUND_WORKER));
    let timing = Timing { first: Duration::from_millis(100), ..Timing::default() };
    let _ = with_real_runtime("home-out", timing, Some(make), |agent| {
        let port = agent.running(0);
        assert!(get(port, "/bridge").ends_with(r#"{"ok":true}"#), "its keeper binding works");
        agent.logged("home.bridge.call op=1", 1);
        let quiet = agent.log.lines().iter().filter(|line| line.starts_with("home.bridge.")).count();
        // Each of these would pass the owner's check, being the runtime's own connection, if `allow = ["public"]` ever let it out.
        for to in [
            format!("http://127.0.0.1:{}/health", agent.bridge),
            format!("http://localhost:{}/health", agent.bridge),
            format!("http://[::ffff:127.0.0.1]:{}/health", agent.bridge),
            format!("http://2130706433:{}/health", agent.bridge),
            format!("http://0.0.0.0:{}/health", agent.bridge),
        ] {
            let answer = get(port, &format!("/out?to={to}"));
            assert!(answer.ends_with(r#"{"blocked":true}"#), "{to}: {answer}");
        }
        std::thread::sleep(Duration::from_millis(200));
        let after = agent.log.lines().iter().filter(|line| line.starts_with("home.bridge.")).count();
        assert_eq!(quiet, after, "none of them reached the bridge: {:?}", agent.log.lines());
    });
}

const LARGE_TRANSACTION_CONFIG: &str = r#"using Workerd = import "/workerd/workerd.capnp";
const config :Workerd.Config = (
  services = [
    (name = "home", worker = .home),
    (name = "do", disk = (writable = true)),
    (name = "blobs", disk = (writable = true)),
    (name = "keeper", external = (http = ())),
  ],
  sockets = [(name = "http", http = (), service = "home")],
);
const home :Workerd.Worker = (
  modules = [(name = "worker.js", esModule = embed "worker.js")],
  compatibilityDate = "2026-08-15",
  durableObjectNamespaces = [(className = "Store", uniqueKey = "large-transaction", enableSql = true)],
  durableObjectStorage = (localDisk = "do"),
  bindings = [(name = "STORE", durableObjectNamespace = "Store")],
);
"#;
const LARGE_TRANSACTION_WORKER: &str = r#"import { DurableObject } from "cloudflare:workers";
const TABLES = Array.from({ length: 60 }, (_, at) => "t" + at);
export class Store extends DurableObject {
  fetch(request) {
    const storage = this.ctx.storage;
    try {
      if (new URL(request.url).pathname === "/make") {
        for (const table of TABLES) storage.sql.exec("CREATE TABLE " + table + " (a INTEGER PRIMARY KEY, b TEXT)");
        return new Response("made");
      }
      storage.transactionSync(() => {
        for (const table of TABLES) storage.sql.exec("DROP TABLE " + table);
      });
      return new Response("replaced");
    } catch (error) {
      return new Response(String(error));
    }
  }
}
export default {
  fetch(request, env) {
    if (new URL(request.url).pathname === "/health") return Response.json({ ok: true });
    return env.STORE.get(env.STORE.idFromName("one")).fetch(request);
  },
};
"#;

/// What a move in's import does: one transaction changes more of the store than SQLite keeps in memory, so it makes a temporary file. A Node test can't see this,
/// as libuv puts `TEMP` back in any environment it is given: only a runtime started as the agent starts it.
#[test]
fn a_transaction_larger_than_sqlite_keeps_in_memory_commits_in_the_real_runtime() {
    let make: &dyn Fn(&Places) -> PathBuf = &|places| {
        let config = fixture(places, Some(LARGE_TRANSACTION_WORKER));
        fs::write(&config, LARGE_TRANSACTION_CONFIG).expect("the configuration");
        config
    };
    let timing = Timing { first: Duration::from_millis(100), ..Timing::default() };
    let _ = with_real_runtime("home-large", timing, Some(make), |agent| {
        let port = agent.running(0);
        assert!(get(port, "/make").ends_with("made"), "its tables");
        let answer = get(port, "/replace");
        assert!(answer.ends_with("replaced"), "{answer}");
    });
}

/// The real home's bundle, as `apps/home`'s build wrote it to the folder `SYLO_TEST_HOME_BUNDLE` names (`node --conditions=@sylo/source src/build.ts --out
/// <folder> --environment staging`), under the supervisor with no keeper behind the bridge. Its front door asks the keeper nothing at its start, so a notice
/// wakes your Sylo's own class for an account nobody has, which asks the keeper for its local secret across the bridge, as it would for a real one.
#[test]
#[ignore = "needs apps/home's bundle built, named by SYLO_TEST_HOME_BUNDLE"]
fn the_homes_bundle_runs_under_the_supervisor() {
    let bundle = PathBuf::from(std::env::var_os("SYLO_TEST_HOME_BUNDLE").expect("the bundle's folder"));
    let make: &dyn Fn(&Places) -> PathBuf = &|_| bundle.join("config.capnp");
    let timing = Timing { listen: Duration::from_secs(30), first: Duration::from_millis(100), ..Timing::default() };
    let ran = with_real_runtime("home-bundle", timing, Some(make), |agent| {
        let port = agent.running(0);
        let answer = get(port, "/health");
        assert!(answer.ends_with(r#"{"ok":true}"#), "{answer}");
        assert!(alive(agent.pid()));
        std::thread::sleep(Duration::from_secs(2));
        assert!(!agent.log.has("home.bridge.call"), "nothing at its start: {:?}", agent.log.lines());
        let status = notice::send(port, &[3; 32], &[4; 32], Notice::Start);
        eprintln!("the notice answered {status:?}; the bundle's log: {:?}", agent.log.lines());
        agent.logged("home.bridge.call op=11", 1);
        assert!(!agent.log.has("home.bridge.refused"), "{:?}", agent.log.lines());
    });
    assert!(ran.is_some(), "the pinned workerd");
}

/// A browser's page asking the bridge, as a page anyone could send a person to might: from a real headless Chrome or Edge, the same check as any program.
/// Run by hand: it starts a browser, with a profile of its own, and ends it however it goes.
#[test]
#[ignore = "needs a real PC with Chrome or Edge"]
fn a_browsers_page_is_closed_unread() {
    let browser = ["C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"]
        .iter()
        .map(Path::new)
        .find(|path| path.is_file())
        .expect("Chrome or Edge");
    let log = Arc::new(Recorded::default());
    let (runtime, leaving) = (Arc::new(AtomicU32::new(4)), Arc::new(AtomicBool::new(false)));
    let bridge = Bridge::bind().expect("bound");
    let port = bridge.port();
    let sink: Arc<dyn Sink> = Arc::clone(&log) as Arc<dyn Sink>;
    bridge.serve(runtime, Arc::new(Unkept), sink, Arc::clone(&leaving)).expect("serving");
    // The page, and where it says what became of its fetch. On 127.0.0.1 itself, so no browser's rule on private addresses stops it before it connects.
    let page = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).expect("a port");
    let page_port = page.local_addr().expect("its address").port();
    let (said, hearing) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        for mut stream in page.incoming().flatten() {
            let mut request = [0_u8; 4096];
            let read = stream.read(&mut request).unwrap_or(0);
            let head = String::from_utf8_lossy(&request[..read]).into_owned();
            let target = head.split(' ').nth(1).unwrap_or("").to_owned();
            if target.starts_with("/said") {
                let _ = said.send(target);
                let _ = stream.write_all(b"HTTP/1.1 204 No Content\r\nconnection: close\r\n\r\n");
                continue;
            }
            let body = format!(
                "<!doctype html><script>fetch('http://127.0.0.1:{port}/health',{{mode:'no-cors'}}).then(()=>'reached',()=>'closed').then(what=>fetch('/said?'+what));</script>"
            );
            let _ = write!(stream, "HTTP/1.1 200 OK\r\ncontent-type: text/html\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}", body.len());
        }
    });
    let profile = TempDir::new("home-browser");
    let job = Job::new().expect("a job");
    let child = Command::new(browser)
        .args(["--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check", "--disable-extensions", "--disable-sync"])
        .arg(format!("--user-data-dir={}", profile.path().display()))
        .arg(format!("http://127.0.0.1:{page_port}/"))
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .expect("the browser");
    job.take(&OwnedHandle::from(child)).expect("in the job");
    let what = hearing.recv_timeout(Duration::from_secs(30)).expect("the page said");
    drop(job);
    eprintln!("the page said {what}; the bridge's log: {:?}", log.lines());
    assert_eq!(what, "/said?closed");
    assert!(log.has("home.bridge.refused") && !log.has("home.bridge.call"), "{:?}", log.lines());
    assert!(log.lines().iter().all(|line| line == "home.bridge.refused reason=3"), "{:?}", log.lines());
    leaving.store(true, Ordering::SeqCst);
}

/// Whether the real runtime's call is ever refused for a row the table lacks right after `accept`: a run of its calls, each looked up once and with no
/// second try, as the bridge does. Run by hand, it says what it found.
#[test]
#[ignore = "measures this PC; a few hundred calls"]
fn the_runtimes_calls_always_find_their_row_right_after_accept() {
    const CALLS: usize = 200;
    let timing = Timing { first: Duration::from_millis(100), ..Timing::default() };
    let ran = with_real_runtime("home-calls", timing, None, |agent| {
        let port = agent.running(0);
        let started = Instant::now();
        for _ in 0..CALLS {
            let answer = get(port, "/bridge");
            assert!(answer.ends_with(r#"{"ok":true}"#), "{answer} {:?}", agent.log.lines());
        }
        agent.logged("home.bridge.call op=1", CALLS);
        let refused = agent.log.lines().iter().filter(|line| line.starts_with("home.bridge.refused")).count();
        eprintln!("of {CALLS} calls from the runtime in {:?}, {refused} found no row at once", started.elapsed());
        assert_eq!(refused, 0);
    });
    assert!(ran.is_some(), "the pinned workerd");
}

/// The same from a separate program that waits for its answer, as the runtime does, and looked up with no second try.
#[test]
#[ignore = "measures this PC; a few hundred connections"]
fn the_table_has_its_row_right_after_accept() {
    const CONNECTIONS: usize = 300;
    let listener = loopback::exclusive().expect("a listener");
    let port = listener.local_addr().expect("its address").port();
    let script = format!(
        "$p={port}; for($i=0;$i -lt {CONNECTIONS};$i++){{ $c=[System.Net.Sockets.TcpClient]::new('127.0.0.1',$p); [void]$c.GetStream().ReadByte(); $c.Close() }}"
    );
    let client =
        Ends(Command::new("powershell").args(["-NoProfile", "-Command", &script]).stdout(Stdio::null()).stderr(Stdio::null()).spawn().expect("a client"));
    let (mut named, mut missed, mut this) = (0, 0, 0);
    for _ in 0..CONNECTIONS {
        let (stream, _) = listener.accept().expect("accepted");
        match bridge::peer_of(&stream) {
            Some(owner) if owner == client.0.id() => named += 1,
            Some(_) => this += 1,
            None => missed += 1,
        }
    }
    eprintln!("of {CONNECTIONS} connections made one after another: {named} named their program, {missed} had no row at once, {this} named another");
    assert_eq!(this, 0, "no connection is ever taken for another program's");
}

/// Whether the far end of a health check's connection, that the runtime has yet to accept, has its row as soon as `connect` returns: as above, by hand.
#[test]
#[ignore = "measures this PC; a few hundred connections"]
fn the_table_has_the_listeners_row_right_after_connect() {
    const CONNECTIONS: usize = 300;
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).expect("a listener");
    let SocketAddr::V4(address) = listener.local_addr().expect("its address") else { panic!("an IPv4 address") };
    let (mut named, mut missed) = (0, 0);
    for _ in 0..CONNECTIONS {
        let stream = TcpStream::connect(address).expect("connected");
        let SocketAddr::V4(near) = stream.local_addr().expect("this end") else { panic!("an IPv4 address") };
        if loopback::owner(address, near) == Some(std::process::id()) {
            named += 1
        } else {
            missed += 1
        }
        let (accepted, _) = listener.accept().expect("accepted");
        drop((stream, accepted));
    }
    eprintln!("of {CONNECTIONS} connections: {named} named their listener at once, {missed} had no row yet");
}
