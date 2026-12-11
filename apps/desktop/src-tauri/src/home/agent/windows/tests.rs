//! The agent's run on Windows, the real `host` in a separate process of this test program, as an agent is one, under an identifier of its own and with its
//! local data folder in a test's own temporary one. Its runtime is this program again unless a test says otherwise. Nothing here registers anything, and
//! nothing here touches an app's own data folder, its keys or its events.

use std::ffi::OsString;
use std::fs;
use std::io::{BufRead as _, BufReader, Read as _, Write as _};
use std::net::{Ipv4Addr, SocketAddr, TcpListener, TcpStream};
use std::os::windows::io::{FromRawHandle as _, OwnedHandle};
use std::os::windows::process::CommandExt as _;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, PoisonError};
use std::time::{Duration, Instant};

use serde_json::json;

use windows::Win32::Foundation::{HWND, LPARAM, WPARAM};
use windows::Win32::System::Console::{CTRL_BREAK_EVENT, CTRL_C_EVENT, GenerateConsoleCtrlEvent};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::System::Threading::{CREATE_NEW_PROCESS_GROUP, CREATE_NO_WINDOW, CreateEventW, DETACHED_PROCESS};
use windows::Win32::UI::WindowsAndMessaging::{
    EnumWindows, GetClassNameW, GetWindowThreadProcessId, IsWindowVisible, PBT_APMRESUMEAUTOMATIC, PBT_APMRESUMESUSPEND, PBT_APMSUSPEND, PostMessageW,
    SMTO_ABORTIFHUNG, SendMessageTimeoutW, WM_CLOSE, WM_ENDSESSION, WM_QUERYENDSESSION,
};
use windows::core::{BOOL, HSTRING, w};

use super::super::leaving::ends_for_the_wipe;
use super::super::watch::import_move;
use super::super::{Ended, host, now_ms, run, take_in_every};
use super::{CLASS, Ending, Given, HOME_VERSION, Program, Refusal, Runs, Timing, Verified, ask_to_stop, free_bytes, stop_name, stops_the_agent};
use crate::hands::b64u;
use crate::hands::testing::TempDir;
use crate::home::Places;
use crate::home::bridge::{Answerer, Bridge};
use crate::home::keeper::core::{self, Core};
use crate::home::keeper::device::Hosted;
use crate::home::keeper::tests::on_device::at_the_import;
use crate::home::keeper::tests::{home as a_device, move_in_of};
use crate::home::keeper::{Answers, Local, system_keys};
use crate::home::leave::{self, Action, Wiped};
use crate::home::logs::{Recorded, Sink};
use crate::home::notice::Loopback;
use crate::home::private;
use crate::home::take_in::{self, Ready, Record, Signed, Step};
use crate::home::{move_in, place, supervise};
use crate::keys::cng;
// The restored folder's module by another name, so no line here reads like the settings' writers to `no_op_touches_policy`.
use crate::home::restore as home_folder;
use crate::home::sleep::hear_as_the_system_says;
use crate::home::state::{self, Code, Status};
use crate::home::supervise::tests::{get, pinned_workerd};
use crate::home::supervise::{Output, Report, Stop, Supervisor, alive};

/// The move's package a leave's record names, which the cloud's word must name too.
const LEFT_PACKAGE: [u8; 16] = [5; 16];

/// The cloud's word that it took the leave's package whole, as the window passes it on.
fn the_clouds_word() -> leave::Back {
    leave::Back { package: Some(b64u::encode(&LEFT_PACKAGE)), left: 0, aside: 0, partial: false }
}

/// The helper's flag: the identifier the agent runs for.
const AGENT: &str = "SYLO_TEST_AGENT";
/// What the helper's agent runs: `the-build`, as `run` finds it; `refused`, a program that is never vouched for; or a mode of the fake runtime.
const MODE: &str = "SYLO_TEST_AGENT_MODE";
/// The fake runtime's mode, in the empty environment its supervisor leaves it.
const RUNTIME: &str = "SYLO_TEST_AGENT_RUNTIME";
/// What the fake runtime writes in its folder, the home's: each notice's word, once told one.
const NOTICES: &str = "notices.txt";
/// And each step of a move it was asked, to which it says the move is done.
const MOVE_STEPS: &str = "move-steps.txt";
/// The fake runtime's mode for an agent whose system takes no registration for its power.
const NO_POWER: &str = "no-power";
/// A move statement's bytes, as far as anything on this side of the runtime reads them.
const STATEMENT: &str = "c3RhdGVtZW50";
/// How long anything here is given. Much longer than any of it takes, so a busy machine fails nothing.
const WAIT: Duration = Duration::from_secs(60);

/// A separate process of this test program, which runs the agent as `SYLO_TEST_AGENT_MODE` says and exits with what it gives, doing what its input says
/// meanwhile. Run as an ordinary test, it does nothing.
#[test]
fn agent_helper() {
    let Some(identifier) = std::env::var_os(AGENT) else { return };
    let identifier = identifier.to_string_lossy().into_owned();
    std::thread::spawn(|| {
        for line in std::io::stdin().lines().map_while(Result::ok) {
            match line.as_str() {
                // SAFETY: plain values; 0 is this console's processes, which is this one alone, as its runtime has a console of its own.
                "ctrl-c" => unsafe { GenerateConsoleCtrlEvent(CTRL_C_EVENT, 0) }.expect("sent"),
                // SAFETY: as above.
                "ctrl-break" => unsafe { GenerateConsoleCtrlEvent(CTRL_BREAK_EVENT, 0) }.expect("sent"),
                "suspend" => hear_as_the_system_says(PBT_APMSUSPEND),
                "resume" => hear_as_the_system_says(PBT_APMRESUMEAUTOMATIC),
                "resume-by-a-person" => hear_as_the_system_says(PBT_APMRESUMESUSPEND),
                _ => panic!("no such word"),
            }
        }
    });
    let mode = std::env::var(MODE).expect("a mode");
    let code = match mode.as_str() {
        "the-build" => run(&identifier, "0.0.0"),
        "refused" => host(&identifier, "0.0.0", &given(Box::new(|| Err(Refusal::NoSource)), mode.as_str())),
        // A component that takes its time to be ready, as a first start's download does.
        "slow-component" => {
            let program = std::env::current_exe().expect("this test program");
            let slow = move || {
                std::thread::sleep(Duration::from_secs(3));
                Ok(Verified::unchecked(&program, "0.0.0"))
            };
            host(&identifier, "0.0.0", &given(Box::new(slow), "listen"))
        }
        runtime => {
            let program = std::env::current_exe().expect("this test program");
            host(&identifier, "0.0.0", &given(Box::new(move || Ok(Verified::unchecked(&program, "0.0.0"))), runtime))
        }
    };
    std::process::exit(code);
}

/// This test program as the runtime, with waits short enough to see it fail.
/// Any build's runtime is told where SQLite makes its temporary files, with nothing else of the agent's environment.
#[test]
fn the_runtime_is_told_a_temp_folder_of_the_homes_own() {
    let dir = TempDir::new("home-temp-env");
    let places = Places::under(dir.path());
    let temp = places.temp().into_os_string();
    assert_eq!(Given { runs: None, config: None }.env(&places), vec![(OsString::from("TMP"), temp.clone()), (OsString::from("TEMP"), temp)]);
}

fn given(component: Box<dyn Fn() -> Result<Verified, Refusal> + Send + Sync>, runtime: &str) -> Given {
    let args = ["--exact", "home::agent::windows::tests::fake_runtime", "--nocapture", "--test-threads=1", "-q", "--skip=127.0.0.1:0"];
    let timing = Timing { first: Duration::from_millis(10), longest: Duration::from_millis(40), ..Timing::default() };
    let runs = Runs {
        program: Program::Given { component, path: std::env::current_exe().expect("this test program") },
        args: Some(args.map(OsString::from).to_vec()),
        env: vec![(OsString::from(RUNTIME), OsString::from(runtime))],
        timing,
        no_power: runtime == NO_POWER,
    };
    Given { runs: Some(runs), config: None }
}

/// The fake runtime: this test program, started by an agent's supervisor with `SYLO_TEST_AGENT_RUNTIME` set, answers its health check on the port it is told
/// of and writes down each notice it hears. Run as an ordinary test, it does nothing.
#[test]
fn fake_runtime() {
    let Some(mode) = std::env::var_os(RUNTIME) else { return };
    if mode == "exit" {
        std::process::exit(3);
    }
    let port: u16 = std::env::args().find_map(|arg| arg.strip_prefix("--skip=127.0.0.1:").and_then(|port| port.parse().ok())).expect("told its port");
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, port)).expect("its port");
    for stream in listener.incoming().flatten() {
        let mut reader = BufReader::new(stream);
        let (mut first, mut line, mut length, mut from_the_agent) = (String::new(), String::new(), 0_usize, false);
        let _ = reader.read_line(&mut first);
        while reader.read_line(&mut line).is_ok_and(|read| read > 2) {
            let lower = line.to_ascii_lowercase();
            if let Some(said) = lower.strip_prefix("content-length:") {
                length = said.trim().parse().unwrap_or(0);
            }
            from_the_agent |= lower.starts_with("sylo-agent:");
            line.clear();
        }
        let mut body = vec![0_u8; length];
        let _ = reader.read_exact(&mut body);
        let answer: &[u8] = if first.starts_with("POST /move ") {
            let said: serde_json::Value = serde_json::from_slice(&body).unwrap_or_default();
            let mut steps = fs::OpenOptions::new().append(true).create(true).open(MOVE_STEPS).expect("its file");
            writeln!(steps, "{}", said["step"].as_str().unwrap_or("nothing")).expect("written");
            b"HTTP/1.1 200 OK\r\ncontent-length: 15\r\nconnection: close\r\n\r\n{\"move\":\"done\"}"
        } else if first.starts_with("POST /notice ") {
            let said: serde_json::Value = serde_json::from_slice(&body).unwrap_or_default();
            let word = if from_the_agent { said["notice"].as_str().unwrap_or("nothing") } else { "from someone else" };
            let mut notices = fs::OpenOptions::new().append(true).create(true).open(NOTICES).expect("its file");
            writeln!(notices, "{word}").expect("written");
            b"HTTP/1.1 200 OK\r\ncontent-length: 2\r\nconnection: close\r\n\r\n{}"
        } else {
            b"HTTP/1.1 200 OK\r\ncontent-length: 11\r\nconnection: close\r\n\r\n{\"ok\":true}"
        };
        let _ = reader.into_inner().write_all(answer);
    }
}

/// A process a test started, ended when the test ends however it ends.
struct Started(Child);

impl Drop for Started {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

impl Started {
    fn says(&mut self, word: &str) {
        writeln!(self.0.stdin.as_mut().expect("its input"), "{word}").expect("said");
    }

    /// Its exit code, which it must reach in time.
    fn exits(&mut self) -> i32 {
        let until = Instant::now() + WAIT;
        loop {
            if let Some(status) = self.0.try_wait().expect("its state") {
                return status.code().expect("an exit code");
            }
            assert!(Instant::now() < until, "it didn't end");
            std::thread::sleep(Duration::from_millis(10));
        }
    }
}

/// A home of a test's own: its own data folder, and an identifier no other test or run uses.
struct Home {
    dir: TempDir,
    identifier: String,
    places: Places,
}

impl Home {
    fn new(name: &str) -> Self {
        Self::named(name, format!("example.home-agent-{name}-{}", std::process::id()))
    }

    fn named(name: &str, identifier: String) -> Self {
        let dir = TempDir::new(&format!("agent-{name}"));
        let places = Places::under(&dir.path().join(&identifier));
        Self { dir, identifier, places }
    }

    /// A home in a folder the person picked (`picked`, in the test's folder), with a note of it in the app's data folder, as a take-in that asked leaves it.
    fn chosen(name: &str) -> Self {
        let home = Self::new(name);
        let picked = home.dir.path().join("Picked");
        fs::create_dir_all(&picked).expect("the folder the person picked");
        let places = place::settle(home.places.data(), &picked, &place::System).expect("a place");
        Self { places, ..home }
    }

    /// The device's keys, beside the home's folder in the app's data folder, as the take-in left them.
    fn with_keys(&self) -> PathBuf {
        let key = self.places.data().join("keys").join("sylo.vault.tag-1.blob");
        fs::create_dir_all(key.parent().expect("the keys' folder")).expect("made");
        fs::write(&key, b"a sealed key").expect("a key");
        key
    }

    /// A leave's record at `step`, as the window and the agent leave it.
    fn leaving_at(&self, step: leave::Step, back: bool) {
        let mut record = leave::Record::new([7; 32], [3; 16], "TakeInTagAbc", now_ms());
        record.step = step;
        record.left_at = Some(now_ms());
        record.package = Some(b64u::encode(&LEFT_PACKAGE));
        record.back = back;
        leave::write(&self.places.root().join(leave::FILE), &record).expect("written");
    }

    /// The agent's command, with this folder as the person's data folders and no window.
    fn command(&self, mode: &str) -> Command {
        let mut command = Command::new(std::env::current_exe().expect("this test program"));
        command
            .args(["--exact", "home::agent::windows::tests::agent_helper", "--nocapture", "--test-threads=1", "-q"])
            .env(AGENT, &self.identifier)
            .env(MODE, mode)
            .env("LOCALAPPDATA", self.dir.path())
            .env("APPDATA", self.dir.path())
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .creation_flags(CREATE_NO_WINDOW.0 | CREATE_NEW_PROCESS_GROUP.0);
        command
    }

    fn start(&self, mode: &str) -> Started {
        Started(self.command(mode).spawn().expect("the agent"))
    }

    fn state(&self) -> Option<state::State> {
        state::read(&self.places.state())
    }

    fn status(&self) -> Option<Status> {
        self.state().map(|state| state.runtime.status)
    }

    fn log(&self) -> Vec<String> {
        let Ok(files) = fs::read_dir(self.places.logs()) else { return Vec::new() };
        let mut names: Vec<PathBuf> = files.flatten().map(|file| file.path()).collect();
        names.sort();
        names.iter().filter_map(|file| fs::read_to_string(file).ok()).flat_map(|text| text.lines().map(String::from).collect::<Vec<_>>()).collect()
    }

    fn logged(&self, name: &str) -> bool {
        self.log().iter().any(|line| line.split(' ').nth(1) == Some(name))
    }

    /// Waits for `what` of the agent `agent`, which mustn't end first, and says what it knows if it doesn't come.
    fn until(&self, agent: &mut Started, what: &str, done: impl Fn(&Self) -> bool) {
        let by = Instant::now() + WAIT;
        while !done(self) {
            let ended = agent.0.try_wait().expect("its state");
            assert!(ended.is_none() && Instant::now() < by, "{what}: ended {ended:?}, state {:?}, log {:?}", self.state(), self.log());
            std::thread::sleep(Duration::from_millis(10));
        }
    }

    fn until_running(&self, agent: &mut Started) {
        self.until(agent, "running", |home| home.status() == Some(Status::Running));
    }

    /// The runtime's number, as the agent wrote it down.
    fn runtime(&self) -> u32 {
        fs::read_to_string(self.places.started()).expect("written down").trim().parse().expect("a number")
    }

    /// Everything a clean end leaves: the runtime gone, nothing saying it still runs, the lock free, no panic, and a log of nothing but names and numbers.
    fn ended_cleanly(&self, runtime: u32) {
        assert!(!alive(runtime), "its runtime ended with it");
        assert_eq!(self.status(), Some(Status::Stopped), "{:?}", self.log());
        assert!(!self.places.started().exists(), "and none is written down");
        assert!(!self.places.root().join(crate::home::keeper::LOCAL_FILE).exists(), "and no port is told");
        assert!(private::lock(&self.places.lock()).is_some(), "the lock is free");
        assert!(self.logged("home.agent.stopped"), "{:?}", self.log());
        assert!(!self.dir.path().join(&self.identifier).join(crate::diagnostics::AGENT_PANICS_FILE).exists(), "no panic");
        for line in self.log() {
            let mut words = line.split(' ');
            assert!(words.next().is_some_and(|at| at.parse::<u64>().is_ok()), "{line}");
            assert!(
                words
                    .next()
                    .is_some_and(|name| name.starts_with("home.") && name.bytes().all(|byte| byte.is_ascii_lowercase() || byte == b'.' || byte == b'_')),
                "{line}"
            );
            assert!(words.all(|field| field.split_once('=').is_some_and(|(name, number)| !name.is_empty() && number.parse::<u64>().is_ok())), "{line}");
        }
    }

    /// `device.json` and the keeper's record of a device that took its account's Sylo in, or, when `hosting` isn't so, that the head that did is unknown to it.
    fn with_a_device(&self, hosting: bool) {
        self.places.make().expect("the home's folders");
        let device = a_device(&format!("agent-device-{}", std::process::id()));
        let (heads, pin) = if hosting {
            (device.heads.clone(), device.hosted.pin)
        } else {
            let genesis = device.heads[..1].to_vec();
            let core = Core::open("local").expect("a core");
            let opened =
                core.call("chain.open", vec![("heads", core::byte_list(&genesis)), ("pinned", sylo_crypto_wasm::tape::Tape::Null)]).expect("its chain");
            (genesis, (0, core::array(&opened, "head").expect("its head")))
        };
        // Not hosting: the head that took the Sylo in is unknown, and this device's id isn't one the chain lists, as a head that removed it leaves it (a chain
        // that still lists it and names no home is a drop, which keeps the folder until its package is stored, home spec rule 67).
        let unlisted = if hosting { device.hosted.device } else { [9; 16] };
        let hosted = Hosted { pin, device: unlisted, ..device.hosted };
        let record = serde_json::json!({
            "account": b64u::encode(&hosted.account),
            "device": b64u::encode(&hosted.device),
            "tag": hosted.tag,
            "environment": hosted.environment,
            "backend": hosted.backend,
            "pin": { "seq": hosted.pin.0, "head": b64u::encode(&hosted.pin.1) },
        });
        private::write_whole(&self.places.root().join("device.new"), &self.places.device(), record.to_string().as_bytes()).expect("written");
        let heads: Vec<String> = heads.iter().map(|head| b64u::encode(head)).collect();
        let kept = serde_json::json!({ "since": 1, "heads": heads, "cancels": [], "receipts": null, "roots": {}, "served": [], "stamps": {} });
        let fresh = self.places.root().join("keeper.new");
        private::write_whole(&fresh, &self.places.root().join(crate::home::keeper::RECORD_FILE), kept.to_string().as_bytes()).expect("written");
    }

    /// Each word the fake runtime was told, in order.
    fn notices(&self) -> Vec<String> {
        fs::read_to_string(self.places.root().join(NOTICES)).unwrap_or_default().lines().map(String::from).collect()
    }

    fn told(&self, word: &str) -> usize {
        self.notices().iter().filter(|notice| *notice == word).count()
    }

    /// Each step of a move the fake runtime was asked, in order.
    fn move_steps(&self) -> Vec<String> {
        fs::read_to_string(self.places.root().join(MOVE_STEPS)).unwrap_or_default().lines().map(String::from).collect()
    }

    /// A take-in's record with the cloud's package ready, as the window writes it, of the statement `STATEMENT`.
    fn package_ready(&self) -> Record {
        self.places.make().expect("the home's folders");
        let signed = Signed {
            statement: String::from(STATEMENT),
            exp: u64::MAX / 2,
            head: String::from("AQID"),
            seq: 1,
            id: b64u::encode(&[5; 32]),
            prev: b64u::encode(&[1; 32]),
        };
        let ready = Ready { statement: String::from("aWQ"), manifest: String::from("bWFuaWZlc3Q"), storage: 3, activation: String::from("YWN0aXZhdGlvbg") };
        let record = Record {
            version: 1,
            account: b64u::encode(&[7; 32]),
            device: b64u::encode(&[3; 16]),
            tag: String::from("TakeInTagAbc"),
            environment: String::from("local"),
            backend: String::from("http://127.0.0.1:1"),
            step: Step::Importing,
            at: 1,
            restored: false,
            signed: Some(signed),
            failed: None,
            moving: Some(take_in::MoveIn { ready: Some(ready), ..take_in::MoveIn::default() }),
        };
        take_in::write(&self.places.root().join(take_in::FILE), &record).expect("written");
        record
    }

    /// The move's record at `stage`, of that statement.
    fn move_at(&self, stage: move_in::Stage) -> move_in::Moving {
        let moving = move_in::Moving { stage, ..move_in::Moving::begun("acc", "dev", STATEMENT, "aWQ", u64::MAX / 2, 1) };
        move_in::write(&self.places.moving(), &moving).expect("written");
        moving
    }
}

/// `pid`'s top-level windows: each one's class, and whether it can be seen.
fn windows_of(pid: u32) -> Vec<(HWND, String, bool)> {
    struct Finding {
        pid: u32,
        found: Vec<(HWND, String, bool)>,
    }
    unsafe extern "system" fn each(window: HWND, finding: LPARAM) -> BOOL {
        // SAFETY: the address `windows_of` passed, of a value alive for the whole enumeration, reached by this callback alone.
        let finding = unsafe { &mut *(finding.0 as *mut Finding) };
        let mut owner = 0_u32;
        // SAFETY: a window the system just named, and a place for its owner.
        unsafe { GetWindowThreadProcessId(window, Some(&raw mut owner)) };
        if owner == finding.pid {
            let mut class = [0_u16; 128];
            // SAFETY: the same window, and a buffer the call is told the length of.
            let length = unsafe { GetClassNameW(window, &mut class) };
            // SAFETY: the same window.
            let visible = unsafe { IsWindowVisible(window) }.as_bool();
            finding.found.push((window, String::from_utf16_lossy(&class[..usize::try_from(length).expect("a length")]), visible));
        }
        true.into()
    }
    let mut finding = Finding { pid, found: Vec::new() };
    // SAFETY: a callback of the type the call takes, with the address of a value that outlives it.
    unsafe { EnumWindows(Some(each), LPARAM(std::ptr::from_mut(&mut finding) as isize)) }.expect("the windows");
    finding.found
}

fn agents_window(pid: u32) -> HWND {
    // SAFETY: the constant's own string, which is valid and ends in a NUL.
    let class = unsafe { CLASS.to_string() }.expect("its name");
    windows_of(pid).into_iter().find(|(_, found, _)| *found == class).expect("its window").0
}

/// What `window` answered `message`, or `None` if it didn't, as a process that ended meanwhile doesn't.
fn send(window: HWND, message: u32, ending_session: bool) -> Option<usize> {
    let mut answer = 0_usize;
    // SAFETY: a window handle, which at worst names nothing now and fails the call, plain values and a place for the answer.
    let sent = unsafe { SendMessageTimeoutW(window, message, WPARAM(usize::from(ending_session)), LPARAM(0), SMTO_ABORTIFHUNG, 20_000, Some(&raw mut answer)) };
    (sent.0 != 0).then_some(answer)
}

#[test]
fn the_stop_event_ends_a_running_agent_and_its_runtime_and_lets_the_lock_go() {
    let home = Home::new("stop");
    assert!(!ask_to_stop(&home.identifier), "none is there to ask");
    let mut agent = home.start("listen");
    home.until_running(&mut agent);
    let runtime = home.runtime();
    assert!(runtime != 0 && alive(runtime));
    assert_eq!(home.state().expect("a state").agent, agent.0.id(), "so a reader can tell its writer has gone");
    assert_eq!(home.state().expect("a state").runtime.version.as_deref(), Some("0.0.0"));
    assert!(private::lock(&home.places.lock()).is_none(), "it holds the lock");
    assert!(ask_to_stop(&home.identifier));
    assert_eq!(agent.exits(), 0, "nothing to do until the next login");
    home.ended_cleanly(runtime);
    assert!(!ask_to_stop(&home.identifier), "its event went with it");
    let mut again = home.start("listen");
    home.until_running(&mut again);
    assert!(ask_to_stop(&home.identifier));
    assert_eq!(again.exits(), 0, "and it starts and stops again, on the same folders");
}

#[test]
fn a_second_agent_ends_at_once_and_cleanly_and_leaves_the_first_as_it_was() {
    let home = Home::new("second");
    let mut first = home.start("listen");
    home.until_running(&mut first);
    let runtime = home.runtime();
    let mut second = home.start("listen");
    assert_eq!(second.exits(), 0, "clean: nothing to start again for");
    home.until(&mut first, "the log says so", |home| home.logged("home.agent.already_running"));
    assert_eq!(home.state().expect("a state").agent, first.0.id());
    assert_eq!(home.runtime(), runtime);
    assert!(alive(runtime), "it ended nothing of the first's");
    assert_eq!(home.status(), Some(Status::Running));
    assert!(ask_to_stop(&home.identifier), "and didn't take the first's event with it");
    assert_eq!(first.exits(), 0);
    home.ended_cleanly(runtime);
}

#[test]
fn an_agent_killed_leaves_no_runtime_and_the_next_one_starts() {
    let home = Home::new("killed");
    let mut agent = home.start("listen");
    home.until_running(&mut agent);
    let runtime = home.runtime();
    agent.0.kill().expect("killed");
    let _ = agent.0.wait();
    let until = Instant::now() + WAIT;
    while alive(runtime) {
        assert!(Instant::now() < until, "its job ended the runtime");
        std::thread::sleep(Duration::from_millis(10));
    }
    assert_eq!(home.status(), Some(Status::Running), "what it left says so, as nothing got to say otherwise");
    assert!(!alive(home.state().expect("a state").agent), "and a reader sees its writer has gone");
    let mut next = home.start("listen");
    let id = next.0.id();
    home.until(&mut next, "running as the new agent", |home| home.state().is_some_and(|state| state.agent == id && state.runtime.status == Status::Running));
    let second = home.runtime();
    assert_ne!(second, runtime);
    assert!(!home.logged("home.runtime.left_behind_ended"), "there was nothing to end: {:?}", home.log());
    assert!(ask_to_stop(&home.identifier));
    assert_eq!(next.exits(), 0);
    home.ended_cleanly(second);
}

#[test]
fn a_runtime_left_behind_is_ended_and_nothing_else_named_there_is() {
    let home = Home::new("left");
    home.places.make().expect("the home's folders");
    let left = Started(
        Command::new(std::env::current_exe().expect("this test program"))
            .args(["--exact", "home::agent::windows::tests::fake_runtime", "--nocapture", "--test-threads=1", "-q", "--skip=127.0.0.1:0"])
            .env(RUNTIME, "listen")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .creation_flags(CREATE_NO_WINDOW.0)
            .spawn()
            .expect("what an earlier agent left"),
    );
    fs::write(home.places.started(), format!("{}\n", left.0.id())).expect("written down");
    let mut agent = home.start("listen");
    home.until_running(&mut agent);
    assert!(!alive(left.0.id()), "the same program, as this home ran it, is ended");
    assert!(home.logged("home.runtime.left_behind_ended"));
    assert!(ask_to_stop(&home.identifier));
    assert_eq!(agent.exits(), 0);

    let system = PathBuf::from(std::env::var_os("SystemRoot").expect("the system's folder")).join("System32").join("cmd.exe");
    let other = Started(
        Command::new(system)
            .args(["/C", "pause"])
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .creation_flags(CREATE_NO_WINDOW.0)
            .spawn()
            .expect("another program"),
    );
    fs::write(home.places.started(), format!("{}\n", other.0.id())).expect("a number another program took");
    let mut again = home.start("listen");
    home.until_running(&mut again);
    assert!(alive(other.0.id()), "a number that went to another program ends nothing");
    assert!(ask_to_stop(&home.identifier));
    assert_eq!(again.exits(), 0);
    home.ended_cleanly(0);
}

#[test]
fn a_runtime_that_keeps_ending_moves_the_state_and_a_stop_still_ends_the_agent() {
    let home = Home::new("ending");
    let mut agent = home.start("exit");
    home.until(&mut agent, "failing", |home| home.status() == Some(Status::Failing));
    let state = home.state().expect("a state");
    assert_eq!(state.runtime.code, Some(Code::NoStart));
    assert!(state.runtime.restarts >= 5, "{state:?}");
    assert!(ask_to_stop(&home.identifier));
    assert_eq!(agent.exits(), 0);
    assert_eq!(home.status(), Some(Status::Stopped));
    assert!(home.logged("home.agent.stopped"));
}

#[test]
fn a_program_nobody_vouches_for_runs_nothing_and_says_so_with_a_clean_exit() {
    let home = Home::new("refused");
    let mut agent = home.start("refused");
    assert_eq!(agent.exits(), 0, "no restart would change that");
    let state = home.state().expect("a state");
    assert_eq!((state.runtime.status, state.runtime.code), (Status::Failed, Some(Code::NoComponent)));
    assert!(!home.places.started().exists());
    assert!(home.logged("home.agent.refused"), "{:?}", home.log());
}

/// With nothing given, this build's own way in: what any build but a developer's always finds, and a developer's that isn't told a program.
#[test]
fn a_build_with_no_program_given_hosts_nothing() {
    let home = Home::new("no-program");
    let mut command = home.command("the-build");
    command.env_remove("SYLO_DEV_HOME_PROGRAM").env_remove("SYLO_DEV_HOME_BUNDLE");
    let mut agent = Started(command.spawn().expect("the agent"));
    assert_eq!(agent.exits(), 0);
    let state = home.state().expect("a state");
    assert_eq!((state.runtime.status, state.runtime.code), (Status::Failed, Some(Code::NoComponent)));
    assert!(home.logged("home.agent.no_component"));
    assert!(!home.logged("home.runtime.running"));
}

/// A build with nothing to run, as every release build is, with a move's records on disk: a keeper of the take-in may be made, and nothing ever asks it. No
/// bridge, no runtime, no watch to end it, and the records as they were.
#[test]
fn a_build_with_no_program_given_does_nothing_of_a_move_on_disk() {
    let home = Home::new("no-program-move");
    let record = home.package_ready();
    let moving = home.move_at(move_in::Stage::Import);
    let mut command = home.command("the-build");
    command.env_remove("SYLO_DEV_HOME_PROGRAM").env_remove("SYLO_DEV_HOME_BUNDLE");
    assert_eq!(Started(command.spawn().expect("the agent")).exits(), 0);
    assert!(home.logged("home.agent.no_component"), "{:?}", home.log());
    assert!(!home.log().iter().any(|line| line.contains("home.bridge") || line.contains("home.runtime") || line.contains("moving_in")), "{:?}", home.log());
    assert_eq!(take_in::read(&home.places.root().join(take_in::FILE)), Some(record));
    assert_eq!(move_in::read(&home.places.moving()), Some(moving));
    let source = include_str!("../../agent.rs");
    assert!(
        source.find("given.pin()").expect("what it runs") < source.find("beside.watch_home(").expect("the watch"),
        "no watch before there is a runtime to watch"
    );
}

/// Only a developer's build reads what it's told: a release build's source holds neither name, nor the way to `component::given`. Any other build runs the
/// component it pins, and only where it can fetch one: its channel's, under its own identity.
#[test]
fn only_a_developers_build_is_told_a_program_and_any_other_runs_its_pin() {
    let source = include_str!("../windows.rs");
    let code = &source[..source.find("#[cfg(test)]\nmod tests;").expect("the tests")];
    for name in ["PROGRAM", "BUNDLE", "GIVEN_VERSION"] {
        let at = code.find(&format!("const {name}:")).expect(name);
        assert!(code[..at].rfind("#[cfg(").is_some_and(|guard| code[guard..].starts_with("#[cfg(debug_assertions)]")), "{name}");
    }
    let given = code.find("if let (Some(program), config) = told()").expect("the way in");
    assert!(code[..given].rfind("#[cfg(").is_some_and(|guard| code[guard..].starts_with("#[cfg(debug_assertions)]")));
    assert_eq!(code.matches("component::given(").count(), 1, "one way to a program nobody vouched for");
    // A test's own identifier is no channel's, so even a channel's build runs nothing under it.
    if std::env::var_os("SYLO_DEV_HOME_PROGRAM").is_none() {
        assert!(Given::of_this_build("example.home-given-test").pin().is_none());
    }
    if let Some(pin) = crate::home::component::PINNED {
        let made = Given { runs: Some(Runs::of(Program::Pinned(pin))), config: None };
        let places = Places::under(Path::new(r"C:\example\home"));
        assert_eq!(made.runtime_folder(&places), places.runtime(), "a runtime left behind is this home's when it runs from its own folder");
    }
}

/// Another user in this session could make the event's name first, DACL and all. This one holds the token's default, which lets more than this person in.
#[test]
fn a_stop_event_someone_else_can_reach_is_refused_and_a_start_again() {
    let home = Home::new("squatted");
    let name = HSTRING::from(stop_name(&home.identifier).expect("its name"));
    // SAFETY: no attributes, and a name that outlives the call; the handle is closed by the `OwnedHandle`.
    let _theirs = unsafe { OwnedHandle::from_raw_handle(CreateEventW(None, false, false, &name).expect("an event").0) };
    assert_eq!(home.start("listen").exits(), 1, "it can't be told to stop as it should be, and that may pass");
    assert!(home.logged("home.agent.no_stop"), "{:?}", home.log());
    assert!(!home.places.started().exists(), "no runtime started");
    assert!(private::lock(&home.places.lock()).is_some());
}

#[test]
fn folders_it_cant_make_or_no_folder_at_all_are_a_start_again() {
    let home = Home::new("no-places");
    let mut command = home.command("listen");
    command.env_remove("LOCALAPPDATA");
    assert_eq!(Started(command.spawn().expect("the agent")).exits(), 1, "no home to be had");
    fs::write(home.dir.path().join(&home.identifier), b"a file where the app's folder goes").expect("a file");
    assert_eq!(home.start("listen").exits(), 1, "folders it can't make");
}

#[test]
fn a_configuration_it_cant_write_is_said_and_a_start_again() {
    let home = Home::new("no-config");
    home.places.make().expect("the home's folders");
    fs::write(home.places.runtime().join(crate::home::supervise::FIXTURE), b"a file where its folder goes").expect("a file");
    assert_eq!(home.start("listen").exits(), 1);
    let state = home.state().expect("a state");
    assert_eq!((state.runtime.status, state.runtime.code), (Status::Failed, Some(Code::Config)));
    assert!(home.logged("home.agent.no_config"));
}

#[test]
fn ctrl_c_and_ctrl_break_stop_it_cleanly() {
    for word in ["ctrl-c", "ctrl-break"] {
        let home = Home::new(word);
        let mut agent = home.start("listen");
        home.until_running(&mut agent);
        let runtime = home.runtime();
        agent.says(word);
        assert_eq!(agent.exits(), 0, "{word}");
        home.ended_cleanly(runtime);
    }
}

#[test]
fn a_session_that_may_end_is_never_refused_and_only_one_that_does_stops_it() {
    let home = Home::new("session");
    let mut agent = home.start("listen");
    home.until_running(&mut agent);
    let runtime = home.runtime();
    let window = agents_window(agent.0.id());
    assert_eq!(send(window, WM_QUERYENDSESSION, false), Some(1), "yes, and nothing else follows from it");
    assert_eq!(send(window, WM_ENDSESSION, false), Some(0), "another program refused, so the session goes on");
    std::thread::sleep(Duration::from_millis(200));
    assert_eq!(home.status(), Some(Status::Running));
    assert!(alive(runtime));
    let _ = send(window, WM_ENDSESSION, true);
    assert_eq!(home.status(), Some(Status::Stopped), "said before the handler lets the session end: {:?}", home.log());
    assert_eq!(agent.exits(), 0);
    home.ended_cleanly(runtime);
}

#[test]
fn a_plain_close_stops_it_as_a_plain_taskkill_does() {
    let home = Home::new("close");
    let mut agent = home.start("listen");
    home.until_running(&mut agent);
    let runtime = home.runtime();
    // SAFETY: the agent's window, and a message of no arguments.
    unsafe { PostMessageW(Some(agents_window(agent.0.id())), WM_CLOSE, WPARAM(0), LPARAM(0)) }.expect("posted");
    assert_eq!(agent.exits(), 0);
    home.ended_cleanly(runtime);
}

/// The real program, which CI's runner's session refuses though the window above is there: it passes at a person's desktop.
#[test]
#[ignore = "taskkill fails on CI's runner: run by hand, at a person's desktop"]
fn on_device_a_plain_taskkill_stops_it() {
    let home = Home::new("taskkill");
    let mut agent = home.start("listen");
    home.until_running(&mut agent);
    let runtime = home.runtime();
    let told = Command::new("taskkill").args(["/PID", &agent.0.id().to_string()]).output().expect("taskkill runs");
    assert!(told.status.success(), "it has a window to ask: {}", String::from_utf8_lossy(&told.stderr));
    assert_eq!(agent.exits(), 0);
    home.ended_cleanly(runtime);
}

/// All a person could see of it: a window that is never shown is the only one it has, and its runtime has none.
#[test]
fn nothing_opens_a_window_anyone_can_see() {
    let home = Home::new("windows");
    let mut agent = home.start("listen");
    home.until_running(&mut agent);
    let runtime = home.runtime();
    let windows = windows_of(agent.0.id());
    // SAFETY: the constant's own string, which is valid and ends in a NUL.
    let class = unsafe { CLASS.to_string() }.expect("its name");
    assert!(windows.iter().any(|(_, found, _)| *found == class), "{windows:?}");
    assert!(windows.iter().all(|(_, _, visible)| !visible), "{windows:?}");
    assert!(windows_of(runtime).iter().all(|(_, _, visible)| !visible));
    assert!(ask_to_stop(&home.identifier));
    assert_eq!(agent.exits(), 0);
    let source = include_str!("../windows.rs");
    let code = &source[..source.find("#[cfg(test)]\nmod tests;").expect("the tests")];
    let watch = include_str!("../watch.rs");
    for shown in ["ShowWindow(", "WS_VISIBLE,", "| WS_VISIBLE", "MessageBox", "AllocConsole", "CreateProcess"] {
        assert!(!code.contains(shown) && !watch.contains(shown), "{shown}");
    }
}

/// A process with user32 or gdi32 loaded hears no console handler's sign-out or shutdown (`SetConsoleCtrlHandler`'s documentation), so this one needs its
/// window. This program links what the app links, whose imports hold both.
#[test]
fn this_program_is_one_the_console_handler_doesnt_hear_a_session_end_in() {
    // SAFETY: a constant name; the module, if loaded, stays loaded.
    assert!(unsafe { GetModuleHandleW(w!("user32.dll")) }.is_ok(), "the premise of the session's window");
}

#[test]
fn every_kind_of_stop_a_console_has_stops_it_and_nothing_else_does() {
    for kind in [CTRL_C_EVENT, CTRL_BREAK_EVENT, 2, 5, 6] {
        assert!(stops_the_agent(kind), "{kind}");
    }
    for kind in [3, 4, 7, u32::MAX] {
        assert!(!stops_the_agent(kind), "{kind}");
    }
}

/// How a build with no console runs: there is no console for any handler to hear, and nothing asks it, and it still hosts and still stops.
#[test]
fn with_no_console_at_all_it_hosts_and_stops_the_same() {
    let home = Home::new("no-console");
    let mut command = home.command("listen");
    command.creation_flags(DETACHED_PROCESS.0 | CREATE_NEW_PROCESS_GROUP.0);
    let mut agent = Started(command.spawn().expect("the agent"));
    home.until_running(&mut agent);
    let runtime = home.runtime();
    assert!(windows_of(agent.0.id()).iter().all(|(_, _, visible)| !visible));
    assert!(windows_of(runtime).iter().all(|(_, _, visible)| !visible), "its runtime gets no window, with no console to share");
    assert!(!home.logged("home.agent.no_console_handler") && !home.logged("home.agent.no_session_window"), "{:?}", home.log());
    assert!(ask_to_stop(&home.identifier));
    assert_eq!(agent.exits(), 0);
    home.ended_cleanly(runtime);
}

/// A build with no console has no standard error, and one with a pipe nobody reads any more mustn't end for it, which `eprintln!` would.
#[test]
fn a_standard_error_nobody_reads_ends_nothing() {
    let home = Home::new("stderr");
    let mut command = home.command("listen");
    command.stderr(Stdio::piped());
    let mut child = command.spawn().expect("the agent");
    drop(child.stderr.take());
    let mut agent = Started(child);
    home.until_running(&mut agent);
    let runtime = home.runtime();
    assert!(ask_to_stop(&home.identifier));
    assert_eq!(agent.exits(), 0);
    home.ended_cleanly(runtime);
}

#[test]
fn a_keepers_home_tells_its_runtime_its_starts_and_what_the_computer_does() {
    let home = Home::new("notices");
    home.with_a_device(true);
    let mut agent = home.start("listen");
    home.until_running(&mut agent);
    home.until(&mut agent, "start", |home| home.told("start") >= 1);
    assert!(!home.logged("home.agent.no_power"), "this computer took the registration: {:?}", home.log());
    agent.says("suspend");
    home.until(&mut agent, "sleep", |home| home.told("sleep") == 1);
    home.until(&mut agent, "its answer logged", |home| home.log().iter().any(|line| line.ends_with(" home.agent.notice sleep=1 status=200")));
    agent.says("resume");
    agent.says("resume-by-a-person");
    home.until(&mut agent, "wake", |home| home.told("wake") == 1);
    agent.says("suspend");
    home.until(&mut agent, "another sleep", |home| home.told("sleep") == 2);
    agent.says("resume-by-a-person");
    home.until(&mut agent, "another wake", |home| home.told("wake") == 2);
    assert_eq!(home.told("from someone else"), 0);
    let runtime = home.runtime();
    assert!(ask_to_stop(&home.identifier));
    assert_eq!(agent.exits(), 0);
    home.ended_cleanly(runtime);
    assert_eq!((home.told("sleep"), home.told("wake")), (2, 2), "one of each for each round: {:?}", home.notices());
}

/// With no registration the runtime has only its idle tail to drop its keys by (`sleep`): the agent says so and hosts on.
#[test]
fn with_no_way_to_hear_its_power_it_says_so_and_hosts_on() {
    let home = Home::new(NO_POWER);
    home.with_a_device(true);
    let mut agent = home.start(NO_POWER);
    home.until_running(&mut agent);
    home.until(&mut agent, "start", |home| home.told("start") >= 1);
    assert!(home.logged("home.agent.no_power"), "{:?}", home.log());
    let runtime = home.runtime();
    assert!(ask_to_stop(&home.identifier));
    assert_eq!(agent.exits(), 0);
    home.ended_cleanly(runtime);
}

#[test]
fn with_no_device_no_notice_goes_and_no_keeper_is_made() {
    let home = Home::new("no-device");
    let mut agent = home.start("listen");
    home.until_running(&mut agent);
    agent.says("suspend");
    std::thread::sleep(Duration::from_millis(200));
    assert!(home.notices().is_empty(), "{:?}", home.notices());
    assert!(!home.logged("home.agent.no_power"));
    let runtime = home.runtime();
    assert!(ask_to_stop(&home.identifier));
    assert_eq!(agent.exits(), 0);
    home.ended_cleanly(runtime);
}

/// A home whose chain removed this PC from the account (one moved back to the cloud with this PC still listed sends its copy first instead): wiped at its
/// start, before any runtime, its keys kept (home spec, rule 67). The login task goes with it, which a test's agent never touches.
#[test]
fn a_home_its_chain_no_longer_names_is_wiped_at_once_and_its_keys_stay() {
    let home = Home::new("not-home");
    home.with_a_device(false);
    let key = home.with_keys();
    let mut agent = home.start("listen");
    assert_eq!(agent.exits(), 0, "nothing to do until a new take-in");
    assert!(!home.places.root().exists(), "nothing of the home is left");
    assert!(key.is_file(), "the device's own keys stay: the PC is still one of the person's devices");
    assert!(!home.places.started().exists(), "no runtime started");
}

/// A PC that left keeps its folder while the move's package and it are two whole copies, its runtime holding; once the window says the cloud has the Sylo back,
/// the running agent ends its runtime and wipes the home.
#[test]
fn a_home_that_left_is_wiped_by_the_running_agent_once_the_cloud_has_it_back_and_not_before() {
    let home = Home::new("left-back");
    home.with_a_device(true);
    let key = home.with_keys();
    home.leaving_at(leave::Step::Left, false);
    let mut agent = home.start("listen");
    home.until_running(&mut agent);
    let runtime = home.runtime();
    // Past two of the leave's looks.
    std::thread::sleep(Duration::from_secs(5));
    assert!(agent.0.try_wait().expect("its state").is_none() && home.places.device().exists(), "kept, as nothing said the cloud has it");
    leave::tell(&home.places, Some(&the_clouds_word()), false, now_ms()).expect("told");
    assert_eq!(agent.exits(), 0);
    assert!(!alive(runtime), "its runtime ended first");
    assert!(!home.places.root().exists(), "nothing of the home is left");
    assert!(key.is_file());
}

/// A kill during the wipe leaves the records it deletes last: the next start goes on with it.
#[test]
fn a_wipe_a_kill_cut_short_is_finished_by_the_next_start() {
    let home = Home::new("wipe-cut");
    home.with_a_device(false);
    home.leaving_at(leave::Step::Wipe, true);
    let mut agent = home.start("listen");
    assert_eq!(agent.exits(), 0);
    assert!(!home.places.root().exists());
}

/// The home in a folder the person picked, left and told the cloud has it back: that folder's home and the `Sylo` folder made for it go, and the note with them,
/// so the next take-in asks again; the folder they picked, and what they keep there, stays.
#[test]
fn a_chosen_folder_is_wiped_with_its_note_and_the_folder_the_person_picked_stays() {
    let home = Home::chosen("wipe-chosen");
    let picked = home.dir.path().join("Picked");
    fs::write(picked.join("theirs.txt"), b"a person's own").expect("written");
    home.with_a_device(true);
    let key = home.with_keys();
    home.leaving_at(leave::Step::Left, false);
    let mut agent = home.start("listen");
    home.until_running(&mut agent);
    std::thread::sleep(Duration::from_secs(3));
    assert!(home.places.device().exists(), "nothing goes before the cloud's word");
    leave::tell(&home.places, Some(&the_clouds_word()), false, now_ms()).expect("told");
    assert_eq!(agent.exits(), 0);
    assert!(!picked.join("Sylo").exists(), "{:?}", fs::read_dir(&picked).map(|found| found.count()));
    assert!(!home.places.data().join(place::FILE).exists());
    assert!(picked.join("theirs.txt").exists() && key.is_file());
}

/// The window wrote `device.json`, and the agent read it only at its start: it ends with the exit that says to start it again, its runtime gone with it. The
/// run by hand starts it again on that exit, and then it is the home's keeper.
#[test]
fn a_take_in_the_window_finished_ends_the_agent_to_start_again_as_the_homes_keeper() {
    let home = Home::new("taken-in");
    let mut agent = home.start("listen");
    home.until_running(&mut agent);
    let runtime = home.runtime();
    assert_eq!(home.told("start"), 0, "no keeper: no home's notices");
    home.with_a_device(true);
    assert_eq!(agent.exits(), 1, "a start again, as a clean exit would stay down");
    assert!(home.logged("home.agent.taken_in"), "{:?}", home.log());
    assert!(!alive(runtime), "its runtime ended with it");
    assert_eq!(home.status(), Some(Status::Stopped));
    assert!(private::lock(&home.places.lock()).is_some(), "the lock is free for the next start");

    let mut next = home.start("listen");
    home.until_running(&mut next);
    home.until(&mut next, "start", |home| home.told("start") >= 1);
    assert!(ask_to_stop(&home.identifier));
    assert_eq!(next.exits(), 0, "and from then on it hosts, and no device record it read at its start ends it");
    assert!(!home.log().iter().skip_while(|line| !line.ends_with(" home.agent.stopped")).skip(1).any(|line| line.ends_with(" home.agent.taken_in")));
}

/// What the drive's notice and an import's refusal rest on (`system::free_bytes` is this on Windows), asked of the system for a real folder.
#[test]
fn the_system_says_what_is_free_where_the_store_is_and_nothing_of_a_place_it_cant_find() {
    let dir = TempDir::new("agent-free");
    let free = free_bytes(dir.path()).expect("a real folder's volume");
    assert!(free > 0, "this PC isn't full");
    assert_eq!(free_bytes(&dir.path().join("gone").join("gone")), None);
}

#[test]
fn it_reads_a_head_back_often_at_first_and_rarely_once_it_has_waited_long() {
    let minutes = |n: u64| Duration::from_secs(n * 60);
    assert_eq!(take_in_every(Duration::ZERO), Duration::from_secs(2));
    assert_eq!(take_in_every(minutes(2)), minutes(1));
    assert_eq!(take_in_every(minutes(59)), minutes(1));
    assert_eq!(take_in_every(minutes(60)), minutes(10));
}

/// The cloud's package ready: an agent with no keeper of the take-in ends to start again as it, which a person's command does on that exit, and the start after
/// takes the package in. Nothing goes to the runtime before, and a take-in's keeper keeps no home, so it tells its runtime nothing of a home's.
#[test]
fn a_package_ready_ends_an_agent_to_start_again_as_the_take_ins_keeper_and_that_one_asks_the_runtime() {
    let home = Home::new("moving-in");
    let mut agent = home.start("listen");
    home.until_running(&mut agent);
    let runtime = home.runtime();
    home.package_ready();
    home.move_at(move_in::Stage::Import);
    assert_eq!(agent.exits(), 1, "a start again");
    assert!(home.logged("home.agent.moving_in"), "{:?}", home.log());
    assert!(!alive(runtime), "its runtime ended with it");
    assert!(home.move_steps().is_empty(), "this start had no keeper to ask for keys");

    let mut next = home.start("listen");
    home.until(&mut next, "the import asked", |home| home.move_steps().first().is_some_and(|step| step == "import"));
    assert!(home.logged("home.keeper.take_in"), "{:?}", home.log());
    assert_eq!(home.told("start"), 0, "no home's notices, no tunnel");
    assert!(home.places.move_keeper().is_dir());
    assert!(ask_to_stop(&home.identifier));
    assert_eq!(next.exits(), 0);
}

/// A move done (home spec, rule 53) is settled once, with no backup made of it, and a later start asks the runtime nothing more of it.
#[test]
fn a_move_done_is_settled_once_and_stops_asking_the_runtime() {
    let home = Home::new("moved-in");
    home.with_a_device(true);
    home.move_at(move_in::Stage::Tail);
    let mut agent = home.start("listen");
    home.until(&mut agent, "the move's end", |home| home.logged("home.agent.moved_in"));
    let said = |home: &Home| home.log().iter().filter(|line| line.ends_with(" home.agent.moved_in")).count();
    assert_eq!(said(&home), 1, "{:?}", home.log());
    let record = move_in::read(&home.places.moving()).expect("the record");
    assert_eq!((record.stage, record.settled), (move_in::Stage::Done, true));
    assert!(home.move_steps().iter().all(|step| step == "state"), "{:?}", home.move_steps());
    let asked = home.move_steps().len();
    assert!(ask_to_stop(&home.identifier));
    assert_eq!(agent.exits(), 0);
    let mut again = home.start("listen");
    home.until_running(&mut again);
    home.until(&mut again, "start", |home| home.told("start") >= 1);
    std::thread::sleep(Duration::from_millis(200));
    assert_eq!(home.move_steps().len(), asked, "a done move asks the runtime nothing, at a later start included");
    assert_eq!(said(&home), 1);
    assert!(ask_to_stop(&home.identifier));
    assert_eq!(again.exits(), 0);
}

/// How a window tells an agent on a home's bundle from one on the fixture, with no file of its own to read.
#[test]
fn only_a_home_on_a_bundle_says_it_is_one() {
    assert_ne!(HOME_VERSION, "developer");
    let source = include_str!("../windows.rs");
    let code = &source[..source.find("#[cfg(test)]\nmod tests;").expect("the tests")];
    assert!(code.contains("let version = if config.is_some() { HOME_VERSION } else { GIVEN_VERSION };"), "from the same bundle it runs");
}

#[test]
fn while_it_hosts_only_a_wipe_the_leave_says_is_due_ends_the_runtime() {
    let (stop, ended, log) = (Stop::default(), Ended::default(), Recorded::default());
    assert!(!ends_for_the_wipe(Action::Nothing, &stop, &ended, &log));
    assert!(!stop.requested() && ended.wipe.load(Ordering::SeqCst) == 0);
    assert!(ends_for_the_wipe(Action::Wipe(Wiped::Removed), &stop, &ended, &log));
    assert!(stop.requested());
    assert_eq!(ended.wipe.load(Ordering::SeqCst), Wiped::Removed.number(), "for the agent's end to wipe, once the runtime stopped");
    assert_eq!(log.lines(), ["home.agent.not_home reason=3"]);
}

#[test]
fn a_stop_waits_as_long_as_the_agent_takes_and_no_longer_than_it_is_told() {
    let ending = Arc::new(Ending::new(Arc::new(Stop::default())));
    let began = Instant::now();
    ending.begin_and_wait(Duration::from_millis(50));
    assert!(began.elapsed() >= Duration::from_millis(50), "the session goes on regardless");
    assert!(ending.stop.requested());
    let finishing = Arc::clone(&ending);
    let finisher = std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(20));
        finishing.finish();
    });
    let began = Instant::now();
    ending.begin_and_wait(WAIT);
    assert!(began.elapsed() < WAIT, "and it returned as soon as the agent ended");
    finisher.join().expect("the agent's end");
}

#[test]
fn its_stop_event_is_this_persons_and_this_identifiers() {
    let sid = private::own_sid().expect("this person");
    assert_eq!(stop_name("example.one").expect("a name"), format!("Local\\example.one.home.stop.{sid}"));
    assert_ne!(stop_name("example.one").expect("a name"), stop_name("example.two").expect("a name"));
}

/// The real agent as a developer's build runs it, with the real runtime: `the-build`, as `run` finds both. `None` where nothing is installed to run.
fn real_agent(home: &Home, bundle: Option<&Path>) -> Option<Started> {
    let (workerd, _) = pinned_workerd()?;
    let mut command = home.command("the-build");
    command.env("SYLO_DEV_HOME_PROGRAM", workerd);
    match bundle {
        Some(bundle) => command.env("SYLO_DEV_HOME_BUNDLE", bundle),
        None => command.env_remove("SYLO_DEV_HOME_BUNDLE"),
    };
    Some(Started(command.spawn().expect("the agent")))
}

/// Its port, as it told the computer's host.
fn told_port(home: &Home) -> u16 {
    let told = fs::read(home.places.root().join(crate::home::keeper::LOCAL_FILE)).expect("its port is told");
    let told: serde_json::Value = serde_json::from_slice(&told).expect("json");
    u16::try_from(told["port"].as_u64().expect("a port")).expect("a port")
}

/// All of it against the real program. In a release build nothing is told a program: `a_build_with_no_program_given_hosts_nothing` holds there whatever it is.
#[test]
fn the_real_runtime_is_hosted_by_a_developers_build_and_ended_with_the_agent() {
    if !cfg!(debug_assertions) {
        return;
    }
    let home = Home::new("real");
    let Some(mut agent) = real_agent(&home, None) else {
        eprintln!("no pinned workerd installed (pnpm install --frozen-lockfile): the real runtime's test didn't run");
        return;
    };
    home.until_running(&mut agent);
    let (runtime, port) = (home.runtime(), told_port(&home));
    assert_eq!(home.state().expect("a state").runtime.version.as_deref(), Some("developer"), "the fixture, so no take-in goes on with it");
    assert!(get(port, "/health").ends_with(r#"{"ok":true}"#));
    assert!(get(port, "/bridge").ends_with(r#"{"ok":true}"#), "the agent's bridge answers it");
    assert!(home.logged("home.bridge.call"), "{:?}", home.log());
    assert!(home.log().iter().any(|line| line.ends_with(" home.agent.bundle bundled=0")));
    assert!(ask_to_stop(&home.identifier));
    assert_eq!(agent.exits(), 0);
    home.ended_cleanly(runtime);
    assert!(TcpStream::connect_timeout(&SocketAddr::from((Ipv4Addr::LOCALHOST, port)), Duration::from_millis(500)).is_err(), "and nothing listens");
}

/// The real agent, in full, against the real home's bundle, as `apps/home`'s build wrote it to the folder `SYLO_TEST_HOME_BUNDLE` names
/// (`node --conditions=@sylo/source src/build.ts --out <folder> --environment staging`, from `apps/home`). No `device.json`, so no keeper and no tunnel:
/// nothing leaves this PC. Run by hand:
/// `cargo test --frozen --lib home::agent::windows::tests::on_device_the -- --ignored --nocapture`.
#[test]
#[ignore = "needs apps/home's bundle built, named by SYLO_TEST_HOME_BUNDLE, and the pinned workerd"]
fn on_device_the_real_agent_hosts_the_homes_bundle_and_ends_with_nothing_left() {
    if !cfg!(debug_assertions) {
        panic!("only a developer's build runs a program it is given");
    }
    let bundle = PathBuf::from(std::env::var_os("SYLO_TEST_HOME_BUNDLE").expect("the bundle's folder"));
    let home = Home::named("on-device", String::from("example.home-agent-test"));
    let mut agent = real_agent(&home, Some(&bundle)).expect("the pinned workerd");
    let began = Instant::now();
    home.until_running(&mut agent);
    println!("running after {:?}", began.elapsed());
    let (runtime, port) = (home.runtime(), told_port(&home));
    let health = get(port, "/health");
    assert!(health.ends_with(r#"{"ok":true}"#), "{health}");
    println!("127.0.0.1:{port}/health answers {}", health.lines().next().unwrap_or("nothing"));
    let state = home.state().expect("a state");
    println!("state.json says {state:?}");
    assert_eq!(state.runtime.status, Status::Running);
    assert_eq!(state.runtime.version.as_deref(), Some(HOME_VERSION));
    assert_eq!(state.agent, agent.0.id());
    assert!(home.log().iter().any(|line| line.ends_with(" home.agent.bundle bundled=1")), "{:?}", home.log());
    assert!(windows_of(agent.0.id()).iter().all(|(_, _, visible)| !visible), "no window to see");
    assert!(windows_of(runtime).iter().all(|(_, _, visible)| !visible));
    let stopped = Instant::now();
    assert!(ask_to_stop(&home.identifier));
    assert_eq!(agent.exits(), 0);
    println!("stopped in {:?}, and workerd with it", stopped.elapsed());
    home.ended_cleanly(runtime);
    assert!(TcpStream::connect_timeout(&SocketAddr::from((Ipv4Addr::LOCALHOST, port)), Duration::from_millis(500)).is_err(), "nothing listens");
    // An agent started by hand runs before the take-in that finds its folder, which must read as a new home's and not as someone's storage.
    assert_eq!(home_folder::found(&home.places, &[1; 32], |_| false), home_folder::Found::Empty, "nothing stored");
    let files: Vec<String> =
        fs::read_dir(home.places.root()).expect("its folder").flatten().map(|file| file.file_name().to_string_lossy().into_owned()).collect();
    println!("its folder holds {files:?}");
    println!("its log:");
    for line in home.log() {
        println!("  {line}");
    }
    let (identifier, dir) = (home.identifier.clone(), PathBuf::from(home.dir.path()));
    drop(home);
    assert!(!dir.exists(), "all of {identifier}'s went, as nothing holds a file of it open");
}

/// A real runtime on a home's bundle, answering the bridge with `answers`, for as long as `work` takes: the supervisor and the bridge as the agent runs them,
/// with nothing else of it, so the test holds the keeper's way out and its clock.
fn with_the_real_runtime(places: &Places, bundle: &Path, answers: Arc<dyn Answerer>, local: &Arc<Local>, log: Arc<dyn Sink>, work: impl FnOnce() + Send) {
    let (workerd, _) = pinned_workerd().expect("the pinned workerd");
    let (peer, leaving, stop) = (Arc::new(AtomicU32::new(0)), Arc::new(AtomicBool::new(false)), Stop::default());
    let bridge = Bridge::bind().expect("the bridge's port");
    let args = supervise::args(&bundle.join("config.capnp"), &places.objects(), &places.blobs(), bridge.port());
    bridge.serve(Arc::clone(&peer), answers, Arc::clone(&log), Arc::clone(&leaving)).expect("the bridge answers");
    let component = || Ok(Verified::unchecked(&workerd, HOME_VERSION));
    let told = Arc::clone(local);
    let report = move |report: Report| match report {
        Report::Running { port, .. } => told.set_port(port),
        Report::Restarting { .. } | Report::Stopped => told.set_port(0),
        Report::Starting { .. } | Report::Refused(_) => {}
    };
    let supervisor = Supervisor {
        component: &component,
        args,
        env: Vec::new(),
        cwd: places.root().to_path_buf(),
        started: places.started(),
        peer: &peer,
        stop: &stop,
        report: &report,
        log: log.as_ref(),
        output: &Output::new(&places.logs(), Arc::clone(&log)),
        timing: Timing::default(),
    };
    std::thread::scope(|scope| {
        let running = scope.spawn(|| supervisor.run());
        let until = Instant::now() + WAIT;
        while local.port() == 0 {
            assert!(Instant::now() < until, "the runtime didn't start");
            std::thread::sleep(Duration::from_millis(20));
        }
        work();
        stop.request();
        running.join().expect("the supervisor").expect("no refusal");
    });
    leaving.store(true, Ordering::SeqCst);
}

/// A move's request as the agent makes one, as the runtime answered it: its status and JSON.
fn asked(local: &Local, body: &serde_json::Value) -> (u16, serde_json::Value) {
    let (status, answer) = Loopback { local }.post_within("/move", body, Duration::from_secs(90)).expect("answered");
    (status, serde_json::from_slice(&answer).unwrap_or_default())
}

/// The whole way a move's keys go, on the real runtime and the real bridge, with the keeper's backend a fake so nothing leaves this PC, and its keys in
/// software so nobody is asked anything: a take-in's keeper from a record at its import signs the runtime one intent, logged first; the runtime opens it and
/// reads the cloud's package through the bridge under the statement; a package that doesn't open is told to the take-in; and the same activation's second
/// request and a move ended are refused as the record says. Run by hand, with `apps/home`'s build as the README says: `cargo test --frozen --lib
/// home::agent::windows::tests::on_device_the -- --ignored --nocapture`.
#[test]
#[ignore = "needs apps/home's bundle built, named by SYLO_TEST_HOME_BUNDLE, and the pinned workerd"]
fn on_device_the_real_runtime_asks_the_take_ins_keeper_for_a_moves_keys_over_the_real_bridge() {
    let bundle = PathBuf::from(std::env::var_os("SYLO_TEST_HOME_BUNDLE").expect("the bundle's folder"));
    let device = a_device("agent-bridge-move");
    device.clock.store(now_ms(), Ordering::SeqCst);
    let places = Places::under(&device.dir.path().join("pc"));
    places.make().expect("the home's folders");
    let moving = move_in_of(device, places.moving());
    let (home, keeper, statement_bytes) = (moving.home, moving.keeper, moving.statement);
    let part = vec![9_u8; 4096];
    let cloud = home.cloud_package(&statement_bytes, &part);
    let held = move_in::read(&places.moving()).expect("the move's record");
    let signed = Signed {
        statement: held.statement.clone(),
        exp: held.exp,
        head: String::from("AQID"),
        seq: 1,
        id: b64u::encode(&[5; 32]),
        prev: b64u::encode(&[1; 32]),
    };
    let ready = Ready { statement: held.id.clone(), manifest: b64u::encode(&cloud.manifest), storage: 1, activation: b64u::encode(&cloud.activation) };
    let record = Record {
        version: 1,
        account: held.account.clone(),
        device: held.device.clone(),
        tag: home.hosted.tag.clone(),
        environment: home.hosted.environment.clone(),
        backend: home.hosted.backend.clone(),
        step: Step::Importing,
        at: 1,
        restored: false,
        signed: Some(signed),
        failed: None,
        moving: Some(take_in::MoveIn { ready: Some(ready), ..take_in::MoveIn::default() }),
    };
    take_in::write(&places.root().join(take_in::FILE), &record).expect("the take-in's record");
    let local = Arc::new(Local::new(places.root()).expect("a secret"));
    let answers: Arc<dyn Answerer> = Arc::new(Answers { keeper: Some(Arc::new(keeper)), local: Arc::clone(&local) });
    let log: Arc<dyn Sink> = Arc::clone(&home.log) as Arc<dyn Sink>;
    let account = home.hosted.account;
    let account_text = b64u::encode(&account);
    let ticking = Arc::clone(&home.clock);
    let (backend, recorded) = (Arc::clone(&home.backend), Arc::clone(&home.log));
    with_the_real_runtime(&places, &bundle, answers, &local, log, || {
        ticking.store(now_ms(), Ordering::SeqCst);
        let began = Instant::now();
        let state = asked(&local, &json!({ "account": account_text, "step": "state" }));
        println!("state answered {state:?} in {:?}", began.elapsed());
        assert_eq!(state, (200, json!({ "move": "none" })));
        assert!(began.elapsed() < Duration::from_secs(30), "an answer is read as far as its length, whatever workerd does with the connection after it");

        ticking.store(now_ms(), Ordering::SeqCst);
        import_move(&places, &local, &account, Some(u64::MAX), recorded.as_ref());
        let (imported, failed) = {
            let record = take_in::read(&places.root().join(take_in::FILE)).expect("the record");
            let moving = record.moving.expect("its move");
            (moving.imported, moving.failed)
        };
        println!("the import said {failed:?}");
        println!("the keeper's log: {:?}", recorded.lines());
        assert_eq!(imported, None, "a part that opens to nothing is taken for nothing");
        let code = failed.expect("told why, in the take-in's record");
        assert!(!matches!(code.as_str(), "unavailable" | "not_moving" | "already_issued"), "{code}: it got past the keys");
        assert!(recorded.lines().iter().any(|line| line == "home.keeper.move_keys purpose=0"), "one intent, signed: {:?}", recorded.lines());
        let sent = backend.sent.lock().unwrap_or_else(PoisonError::into_inner).clone();
        let paths: Vec<String> = sent.iter().map(|asked| asked.url.replacen("http://127.0.0.1:1", "", 1)).collect();
        println!("what the keeper sent the backend: {paths:?}");
        assert!(paths.iter().any(|path| path == "/v1/unlock-log"), "logged before it is given");
        assert!(paths.iter().any(|path| path == &format!("/v1/blobs/pkg-{}-0", b64u::encode(&cloud.package))), "the package read through the bridge");
        let under = b64u::encode(&statement_bytes);
        assert!(sent.iter().all(|asked| asked.headers.iter().any(|(name, value)| name == "sylo-move" && *value == under)), "each under the statement");
        assert_eq!(move_in::read(&places.moving()).map(|record| record.issued.len()), Some(1));

        let import = json!({
            "account": account_text,
            "step": "import",
            "statement": b64u::encode(&statement_bytes),
            "manifest": b64u::encode(&cloud.manifest),
            "activation": b64u::encode(&cloud.activation),
        });
        ticking.store(now_ms(), Ordering::SeqCst);
        assert_eq!(asked(&local, &import), (409, json!({ "error": "already_issued" })), "at most once for each activation and purpose");
        assert_eq!(move_in::read(&places.moving()).map(|record| record.issued.len()), Some(1));
        move_in::advance(&places.moving(), move_in::Stage::Ended, now_ms()).expect("ended");
        ticking.store(now_ms(), Ordering::SeqCst);
        let before = backend.sent.lock().unwrap_or_else(PoisonError::into_inner).len();
        assert_eq!(asked(&local, &import), (409, json!({ "error": "not_moving" })), "an end wins");
        assert_eq!(backend.sent.lock().unwrap_or_else(PoisonError::into_inner).len(), before, "and nothing more is sent under it");
        let no_secret = Local::new(&places.root().join("runtime")).expect("another secret");
        no_secret.set_port(local.port());
        assert_eq!(
            Loopback { local: &no_secret }.post_within("/move", &json!({ "account": account_text, "step": "state" }), WAIT),
            Ok((403, Vec::new())),
            "not the agent's secret"
        );
    });
}

/// The real agent as a developer's build runs it, with the real runtime, a bundle and this PC's own keys, in its own process with nothing but a take-in's
/// record and a move's at its import on disk: it comes up as the take-in's keeper, has the runtime ask, and tells the take-in what the keeper says of the move.
/// Nothing leaves this PC: the record's backend is one the system's way out refuses. Its keys go however the test ends. Run by hand, with `apps/home`'s build
/// as the README says.
#[test]
#[ignore = "needs apps/home's bundle built, named by SYLO_TEST_HOME_BUNDLE, the pinned workerd and a real PC's TPM"]
fn on_device_the_real_agent_comes_up_as_the_take_ins_keeper_and_tells_the_take_in_what_its_keeper_says() {
    if !cfg!(debug_assertions) {
        panic!("only a developer's build runs a program it is given");
    }
    struct KeysGo;
    impl Drop for KeysGo {
        fn drop(&mut self) {
            let _ = cng::remove_all(MOVE_TEST_IDENTIFIER);
        }
    }
    const MOVE_TEST_IDENTIFIER: &str = "example.home-agent-move-test";
    let bundle = PathBuf::from(std::env::var_os("SYLO_TEST_HOME_BUNDLE").expect("the bundle's folder"));
    let _keys_go = KeysGo;
    let home = Home::named("on-device-move", String::from(MOVE_TEST_IDENTIFIER));
    home.places.make().expect("the home's folders");
    {
        let keys = system_keys(&home.identifier, &home.places).expect("the keys' folder");
        at_the_import(keys.as_ref(), now_ms(), &home.places);
    }
    let mut agent = real_agent(&home, Some(&bundle)).expect("the pinned workerd");
    home.until_running(&mut agent);
    assert_eq!(home.state().expect("a state").runtime.version.as_deref(), Some(HOME_VERSION));
    assert!(home.logged("home.keeper.take_in"), "this start's keeper is the take-in's: {:?}", home.log());
    assert_eq!(home.told("start"), 0, "the take-in's keeper keeps no home: no notice, no tunnel");
    assert!(home.places.move_keeper().is_dir());
    let answered = |status: u64| move |home: &Home| home.log().iter().any(|line| line.ends_with(&format!(" home.keeper.answered op=12 status={status}")));
    home.until(&mut agent, "the keeper asked, over the bridge, and the backend out of reach", answered(503));
    let failed = |home: &Home| take_in::read(&home.places.root().join(take_in::FILE)).and_then(|record| record.moving).and_then(|moving| moving.failed);
    assert_eq!(failed(&home), None, "a runtime out of reach is asked again, with nothing told");
    move_in::advance(&home.places.moving(), move_in::Stage::Ended, now_ms()).expect("ended");
    home.until(&mut agent, "the keeper refusing a move that ended", answered(409));
    home.until(&mut agent, "the take-in told", |home| failed(home).is_some());
    assert_eq!(failed(&home).as_deref(), Some("not_moving"));
    println!("its log:");
    for line in home.log() {
        println!("  {line}");
    }
    let runtime = home.runtime();
    assert!(home.log().iter().any(|line| line.ends_with(" home.bridge.call op=12")), "over the real bridge");
    assert!(windows_of(agent.0.id()).iter().all(|(_, _, visible)| !visible), "no window to see");
    assert!(ask_to_stop(&home.identifier));
    assert_eq!(agent.exits(), 0);
    home.ended_cleanly(runtime);
    drop(_keys_go);
    assert!(cng::tests::names_under(MOVE_TEST_IDENTIFIER).is_empty(), "a key was left in its provider");
}

/// An agent the login task starts while an update's setup still installs over its build ends before anything else, and one started once it ended goes on.
#[test]
fn an_agent_started_while_its_builds_setup_runs_ends_at_once() {
    use crate::home::update::record::{Files, Pending, Record};
    let dir = TempDir::new("agent-setup-running");
    let places = Places::under(dir.path());
    places.make().expect("the home's folders");
    let files = Files::under(places.root());
    files.make().expect("the update folder");
    let staging = files.folder().join("bundle");
    private::folder(&staging).expect("the staging folder");
    let setup = staging.join("setup.exe");
    fs::copy(std::env::current_exe().expect("this test program"), &setup).expect("a setup");
    let pending = Pending {
        from: String::from("0.0.0-staging.7"),
        to: String::from("0.0.0-staging.8"),
        installed: dir.path().join("Sylo Staging"),
        previous: staging.join("previous"),
        snapshot: files.folder().join("snapshot"),
        at: 1,
        starts: 0,
        pressed: false,
    };
    files.put_record(&Record { pending: Some(pending), ..Record::default() }).expect("the record");
    let mut running = Command::new(&setup)
        .args(["--exact", "home::update::setup::tests::waiting_helper", "--nocapture", "-q"])
        .env("SYLO_TEST_UPDATE_WAIT_MS", "60000")
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .expect("the setup");
    let until = Instant::now() + WAIT;
    while fs::OpenOptions::new().write(true).open(&setup).is_ok() && Instant::now() < until {
        std::thread::sleep(Duration::from_millis(20));
    }
    let log = Recorded::default();
    assert!(super::Beside::begin(&places, "0.0.0-staging.7", &log).is_none(), "the old build's agent ends");
    assert_eq!(log.lines(), ["home.update.setup_running"]);
    assert!(files.record().pending.is_some(), "and touched nothing of the update");
    let _ = running.kill();
    let _ = running.wait();
    let log = Recorded::default();
    assert!(super::Beside::begin(&places, "0.0.0-staging.8", &log).is_some(), "the new build's agent, once its setup ended, is on probation");
    assert!(matches!(files.record().pending, Some(Pending { starts: 1, .. })));
}

/// A runtime whose component takes minutes to be ready (a first start's download): the agent says it is starting before it asks for it, so a take-in waiting on
/// it knows it came up and waits for the runtime, not for an agent it would take for gone.
#[test]
fn the_agent_says_it_is_starting_before_its_component_is_ready() {
    let home = Home::new("slow-component");
    let mut agent = home.start("slow-component");
    home.until(&mut agent, "starting", |home| home.state().is_some_and(|state| state.runtime.status == Status::Starting && state.runtime.version.is_none()));
    assert!(!home.places.started().exists(), "no runtime yet");
    home.until_running(&mut agent);
    assert!(ask_to_stop(&home.identifier));
    assert_eq!(agent.exits(), 0);
}

mod power_events;
