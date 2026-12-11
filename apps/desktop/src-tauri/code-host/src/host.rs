//! The box's code host as it runs (the device-host spec, rules 76 to 85; the browser-box spec, rules 167 to 170): supervisord starts it as
//! root, it reads its start's secret from the file the box's entry wrote, drops to the box's user, opens the coding runs' gate, and takes
//! your Sylo's connection on its port. One thread takes connections and one reads each; one runs the calls, one at a time in the order they
//! came (rule 3); one keeps time. What the connection says and when is `link`'s; what a call does is `ops`'.

use std::collections::HashMap;
use std::fs;
use std::io;
use std::net::{Shutdown, TcpListener, TcpStream};
use std::os::unix::fs::{DirBuilderExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{self, Receiver, Sender};
use std::sync::{Arc, Mutex, OnceLock, PoisonError, Weak};
use std::thread;
use std::time::Duration;

use sylo_host_core::code::seq::Sequencer;
use sylo_host_core::code::sessions::Watcher;
use sylo_host_core::code::{CodeEvent, Gate, Sink, now_ms};
use sylo_host_core::harness::Harness;
use sylo_host_core::wire::{HostCall, HostCode, HostResult, Label};

use super::link::{Identity, Link, Out};
use super::ops::{Machine, OPS};
use super::{system, ws};

/// The code host's port in the box (the browser-box spec, rule 168), beside the broker's 8790.
pub const PORT: u16 = 8791;
/// The box's one user, its home and its folder for work (rule 77).
const USER: &str = "neko";
const HOME: &str = "/home/neko";
const FOLDER: &str = "Sylo";
/// The host's own folder in the home: hidden, so no path a call names reaches it (rule 23), and the user's alone.
const OWN: &str = ".sylo-code-host";
/// Where the box's entry leaves the code host's id and secret, and the start's, readable by root alone.
const CODE_FILE: &str = "/run/sylo-box/code-host.env";
const START_FILE: &str = "/run/sylo-box/start.env";
const SECRET_ENV: &str = "SYLO_CODE_HOST_SECRET";
const ID_ENV: &str = "SYLO_CODE_HOST_ID";
const START_SECRET_ENV: &str = "SYLO_BOX_SECRET";
/// The name the host shows, which your Sylo also lists it by while the box is parked.
pub const LABEL: &str = "Your Sylo's computer";
/// The id a start that gave none goes by: a box in Docker, which the local runner starts.
const DEFAULT_ID: &str = "box";
/// How long an upgrade's head may take to arrive.
const HEAD_WITHIN: Duration = Duration::from_secs(10);

/// The host's identity from its start (rule 81): the secret your Sylo made for this start, and the id it lists the host by. A start that gave
/// no code host secret (the local runner's) gives the start's own, the broker's.
pub fn identity(code: Option<&str>, start: Option<&str>) -> Option<Identity> {
    let values = |text: Option<&str>| -> HashMap<String, String> {
        text.unwrap_or_default().lines().filter_map(|line| line.trim().split_once('=')).map(|(name, value)| (String::from(name), String::from(value))).collect()
    };
    let (code, start) = (values(code), values(start));
    let secret = code.get(SECRET_ENV).filter(|secret| is_secret(secret)).or_else(|| start.get(START_SECRET_ENV).filter(|secret| is_secret(secret)))?;
    let host_id = code.get(ID_ENV).filter(|id| is_id(id)).map_or(DEFAULT_ID, String::as_str);
    Some(Identity { host_id: String::from(host_id), secret: secret.clone(), label: Label::from_name(LABEL)? })
}

// A secret is 32 bytes in base64url, as your Sylo makes it; an id is the client protocol's.
fn is_secret(text: &str) -> bool {
    text.len() == 43 && text.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
}

fn is_id(text: &str) -> bool {
    (1..=64).contains(&text.len()) && text.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
}

struct Shared {
    link: Mutex<Link>,
    /// The writing side of each connection that is open, by its number.
    conns: Mutex<HashMap<u64, TcpStream>>,
    next_conn: AtomicU64,
    jobs: Sender<Job>,
    /// What stops each call handed on and not answered yet.
    pending: Mutex<HashMap<String, Arc<AtomicBool>>>,
    machine: OnceLock<Arc<Machine>>,
}

struct Job {
    call: HostCall,
    read_at: u64,
    cancelled: Arc<AtomicBool>,
}

/// Runs the host, and gives the process's exit code when it can't.
pub fn run() -> i32 {
    // Read as root, before the drop: the files are root's alone.
    let read = |path: &str| fs::read_to_string(path).ok();
    let Some(identity) = identity(read(CODE_FILE).as_deref(), read(START_FILE).as_deref()) else {
        log("box.code_host", "no_secret");
        return 1;
    };
    if system::is_root() && system::drop_to(USER).is_err() {
        log("box.code_host", "no_drop");
        return 1;
    }
    let Some((home, folder, own)) = folders() else {
        log("box.code_host", "no_folders");
        return 1;
    };
    let listener = match TcpListener::bind(("0.0.0.0", PORT)) {
        Ok(listener) => listener,
        Err(_) => {
            log("box.code_host", "no_port");
            return 1;
        }
    };
    let (jobs, inbox) = mpsc::channel();
    let shared = Arc::new(Shared {
        link: Mutex::new(Link::new(identity.clone(), &OPS)),
        conns: Mutex::default(),
        next_conn: AtomicU64::new(1),
        jobs,
        pending: Mutex::default(),
        machine: OnceLock::new(),
    });
    let sink: Arc<dyn Sink> = Arc::new(Reports { shared: Arc::downgrade(&shared), numbers: Mutex::new(Sequencer::open(&own.join("seq.json"))) });
    let harness = Arc::new(Harness::open(own.join("code")));
    let watcher = Arc::new(Watcher::new(Path::new(HOME).join(".claude"), vec![own.clone()], uid_of(&home)));
    // Only the host's own helper and bridge are heard on the socket, by the kernel's word on who connected (rule 80).
    let gate = std::env::current_exe().ok().and_then(|exe| {
        let runs = Arc::clone(&harness);
        Gate::open_in(&own, &own.join("code"), exe, Arc::clone(&sink), move |run: &str| runs.is_running(run), system::is_ours).ok()
    });
    if gate.is_none() {
        log("box.code_host", "no_gate");
    }
    sylo_host_core::code::watch::spawn(&harness, gate.clone(), None, Arc::clone(&sink), None);
    let machine = Arc::new(Machine::new(home.to_string_lossy().into_owned(), folder.to_string_lossy().into_owned(), harness, gate, watcher));
    let _ = shared.machine.set(Arc::clone(&machine));
    {
        let shared = Arc::clone(&shared);
        thread::spawn(move || work(&shared, &machine, &inbox));
    }
    {
        let shared = Arc::clone(&shared);
        thread::spawn(move || keep_time(&shared));
    }
    log("box.code_host", "listening");
    let secret: Arc<str> = Arc::from(identity.secret.as_str());
    for stream in listener.incoming().flatten() {
        let (shared, secret) = (Arc::clone(&shared), Arc::clone(&secret));
        thread::spawn(move || serve(&shared, stream, &secret));
    }
    0
}

// The home, `~/Sylo` and the host's own folder (mode 0700), each canonical: made when missing, the box's entry makes `~/Sylo` too.
fn folders() -> Option<(PathBuf, PathBuf, PathBuf)> {
    let home = fs::canonicalize(HOME).ok()?;
    let folder = home.join(FOLDER);
    fs::DirBuilder::new().recursive(true).mode(0o755).create(&folder).ok()?;
    let own = home.join(OWN);
    fs::DirBuilder::new().recursive(true).mode(0o700).create(&own).ok()?;
    fs::set_permissions(&own, fs::Permissions::from_mode(0o700)).ok()?;
    Some((home, fs::canonicalize(folder).ok()?, own))
}

fn uid_of(path: &Path) -> Option<u32> {
    use std::os::unix::fs::MetadataExt;
    fs::metadata(path).ok().map(|metadata| metadata.uid())
}

// One connection: its upgrade checked, then its messages read until it ends. Only your Sylo holds the secret its upgrade carries.
fn serve(shared: &Arc<Shared>, mut stream: TcpStream, secret: &str) {
    let _ = stream.set_read_timeout(Some(HEAD_WITHIN));
    let Some(request) = ws::read_request(&mut stream) else {
        let _ = stream.shutdown(Shutdown::Both);
        return;
    };
    let answer = ws::answer(&request, secret);
    if ws::send(&mut stream, &ws::answer_bytes(&request, answer)).is_err() || answer != ws::Answer::Switching {
        if answer != ws::Answer::Switching {
            log(
                "box.code_host_upgrade",
                match answer.status() {
                    404 => "not_found",
                    403 => "origin",
                    401 => "secret",
                    _ => "not_upgrade",
                },
            );
        }
        let _ = stream.shutdown(Shutdown::Both);
        return;
    }
    let _ = stream.set_read_timeout(None);
    let _ = stream.set_nodelay(true);
    let Ok(writer) = stream.try_clone() else { return };
    let conn = shared.next_conn.fetch_add(1, Ordering::SeqCst);
    held(&shared.conns).insert(conn, writer);
    log("box.code_host_link", "opened");
    let outs = held(&shared.link).opened(conn, now_ms());
    act(shared, outs);
    // Until the close, the stream's end or a frame that breaks the protocol.
    let ended = loop {
        match ws::read_message(&mut stream, &mut |payload| write(shared, conn, &ws::pong(payload))) {
            Ok(ws::Incoming::Text(text)) => {
                let outs = held(&shared.link).received(conn, &text, now_ms());
                act(shared, outs);
            }
            other => break other,
        }
    };
    held(&shared.link).closed(conn);
    if let Some(mut writer) = held(&shared.conns).remove(&conn) {
        // A close is answered with one (RFC 6455, section 5.5.1), so your Sylo's side ends cleanly.
        if matches!(ended, Ok(ws::Incoming::Closed)) {
            let _ = ws::send(&mut writer, &ws::close(1000));
        }
        let _ = writer.shutdown(Shutdown::Both);
    }
    log("box.code_host_link", "closed");
}

// What the link answered, done outside its lock: a write can wait on the socket, and a report from the gate's thread takes the lock too.
fn act(shared: &Arc<Shared>, outs: Vec<Out>) {
    for out in outs {
        match out {
            Out::Send { conn, text } => write(shared, conn, &ws::text(&text)),
            Out::Close { conn, code } => {
                if let Some(mut writer) = held(&shared.conns).remove(&conn) {
                    let _ = ws::send(&mut writer, &ws::close(code));
                    let _ = writer.shutdown(Shutdown::Both);
                }
            }
            Out::Call { call, read_at } => {
                let cancelled = Arc::new(AtomicBool::new(false));
                held(&shared.pending).insert(call.call_id.clone(), Arc::clone(&cancelled));
                let _ = shared.jobs.send(Job { call, read_at, cancelled });
            }
            Out::Cancel { call_id } => {
                if let Some(flag) = held(&shared.pending).get(&call_id) {
                    flag.store(true, Ordering::SeqCst);
                }
            }
            Out::Pause => {
                if let Some(machine) = shared.machine.get() {
                    machine.pause();
                }
                let outs = held(&shared.link).pause();
                act(shared, outs);
            }
        }
    }
}

fn write(shared: &Shared, conn: u64, bytes: &[u8]) {
    let mut conns = held(&shared.conns);
    if let Some(writer) = conns.get_mut(&conn)
        && ws::send(writer, bytes).is_err()
    {
        let _ = writer.shutdown(Shutdown::Both);
        conns.remove(&conn);
    }
}

// The calls, one at a time in the order they came (rule 3). A call cancelled while it waited ends `cancelled` without running.
fn work(shared: &Arc<Shared>, machine: &Machine, inbox: &Receiver<Job>) {
    for job in inbox {
        let result =
            if job.cancelled.load(Ordering::SeqCst) { HostResult::cancelled(&job.call.call_id) } else { machine.run(&job.call, job.read_at, &job.cancelled) };
        held(&shared.pending).remove(&job.call.call_id);
        let outs = held(&shared.link).result(result, now_ms());
        act(shared, outs);
    }
}

fn keep_time(shared: &Arc<Shared>) {
    loop {
        thread::sleep(Duration::from_secs(1));
        let outs = held(&shared.link).tick(now_ms());
        act(shared, outs);
    }
}

/// A report numbered in its stream (rule 74), except a `grew` (rule 65, change `host-follow`): it says the session and nothing else, and leaves the
/// stream's count where it was.
fn numbered(numbers: &mut Sequencer, mut report: HostCode) -> HostCode {
    if report.is_numbered()
        && let Some(stream) = report.stream()
    {
        report.seq = numbers.next(&stream);
    }
    report
}

/// What the coding runs tell: each report numbered where it is made, in its stream, and handed to the link in that order (rule 74).
struct Reports {
    shared: Weak<Shared>,
    numbers: Mutex<Sequencer>,
}

impl Sink for Reports {
    fn event(&self, event: CodeEvent) {
        let Some(shared) = self.shared.upgrade() else { return };
        // The lock is held until the link has the report: two reports of a stream reach it in the order they were numbered.
        let mut numbers = held(&self.numbers);
        let report = numbered(&mut numbers, HostCode::from(&event));
        let outs = held(&shared.link).code(report);
        drop(numbers);
        act(&shared, outs);
    }

    // The box lists no `code_command_result`: its runs' `sylo` calls (the main loop's tool) are for the Mac's host first (device-host spec, rule 56).
    fn takes_commands(&self) -> bool {
        false
    }
}

fn held<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

/// One content-free line on the host's log: an event and its outcome, never an argument, a result, a secret or a path.
fn log(event: &str, result: &str) {
    let line = serde_json::json!({"at": now_ms(), "event": event, "result": result});
    let _ = io::Write::write_all(&mut io::stdout(), format!("{line}\n").as_bytes());
}

#[cfg(test)]
mod tests {
    use sylo_host_core::code::seq::Sequencer;
    use sylo_host_core::wire::HostCode;

    use super::{LABEL, identity, numbered};

    const SECRET: &str = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFG";
    const OTHER: &str = "ZYXWVUTSRQPONMLKJIHGFEDCBAzyxwvutsrqponmlkj";

    #[test]
    fn the_identity_is_the_starts_own_and_the_brokers_secret_stands_in_for_none() {
        let code = format!("SYLO_CODE_HOST_ID=h_0123456789\nSYLO_CODE_HOST_SECRET={SECRET}\n");
        let start = format!("SYLO_BOX_START=0123456789abcdefghijkl\nSYLO_BOX_SECRET={OTHER}\n");
        let given = identity(Some(&code), Some(&start)).expect("an identity");
        assert_eq!((given.host_id.as_str(), given.secret.as_str(), given.label.as_str()), ("h_0123456789", SECRET, LABEL));
        let local = identity(None, Some(&start)).expect("the start's secret");
        assert_eq!((local.host_id.as_str(), local.secret.as_str()), ("box", OTHER), "a box the local runner started");
        assert!(identity(None, None).is_none());
        assert!(identity(Some("SYLO_CODE_HOST_SECRET=short\n"), None).is_none(), "a secret that isn't one");
        let bad_id = identity(Some(&format!("SYLO_CODE_HOST_ID=a b\nSYLO_CODE_HOST_SECRET={SECRET}\n")), None).expect("an identity");
        assert_eq!(bad_id.host_id, "box", "an id that isn't one is the default");
    }

    // Rule 65: a `grew` takes no number and leaves the session's count where it was; the reports around it are numbered one after the other.
    #[test]
    fn a_grew_is_not_numbered_and_the_reports_around_it_are() {
        let session = "1d3c0a52-7d2c-4a41-9a39-0d5a6f1f0c11";
        let mut numbers = Sequencer::memory();
        let state = || {
            HostCode::from(&sylo_host_core::code::CodeEvent::State {
                run: None,
                session: Some(String::from(session)),
                state: sylo_host_core::code::RunState::Running,
                cursor: 0,
                exit: None,
            })
        };
        let first = numbered(&mut numbers, state());
        let grew = numbered(&mut numbers, HostCode::grew(session));
        let second = numbered(&mut numbers, state());
        assert_eq!((first.seq, grew.seq, second.seq), (Some(1), None, Some(2)));
        assert!(grew == HostCode::grew(session), "and nothing else about it changed");
    }
}
