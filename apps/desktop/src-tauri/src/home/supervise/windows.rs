//! Windows' side of the supervisor: workerd started there with a port it is told of, as a process held for as long as the bridge answers its number, in
//! a job that ends it with the agent however the agent ends.
//!
//! - **Its port** is picked here and put on its command line, as workerd's `--control-fd` takes only a descriptor of the C runtime's, which
//!   `std::process::Command` has no way to pass (`lpReserved2` would mean writing process creation by hand), and `--socket-fd` fails on Windows before
//!   workerd has started Winsock. Closing the socket that picked it leaves a moment in which another program could bind the port, and workerd's bind
//!   doesn't always stop it: a plain listener makes workerd end, but workerd sets `SO_REUSEADDR` itself, so one that set it too has workerd listen
//!   beside it, and gets the connections. Windows lets such a program in beside workerd after it started as well, and calls who then gets a connection
//!   undefined. So nothing is taken from the port alone: it counts as listening only when the table names the runtime as listening there, and a
//!   health check counts only when the table names the runtime at the other end of that connection (`answered_by`). A health check that lands on
//!   another program is a missed one, three of those end the runtime, and the next start picks another port.
//! - **Its number** can't go to another process while the handle of its process is open, however it ended. `Started` holds that handle, and the
//!   shared supervisor lets it go only after clearing the number the bridge answers, which is what the bridge's check rests on.
//! - **Its job** ends it when the job's last handle closes, which the agent's end does whatever kind of end it was: the job's handle is the agent's alone,
//!   as it isn't inheritable and has no name. It is suspended until it is in that job, so there is no moment at which an agent that crashes leaves it
//!   behind (`std` gives no stable way to start it in the job, or to its first thread: `resume`).
//! - **Its environment** is empty, as on a Mac, but for `SystemRoot`: without it workerd can't start the system's crypto provider and ends at once.
//!   It is the system's own answer (`GetSystemWindowsDirectoryW`), not the agent's environment, so nothing the agent was started with reaches it. And for
//!   `TMP` and `TEMP` (`temp_env`): SQLite makes a temporary file once a transaction outgrows what it keeps in memory, and with neither of them Windows names
//!   its own folder, where a person's program can't write, so a move in's import, which replaces the whole store in one transaction, failed `SQLITE_CANTOPEN`.
//! - **It has no window** (`CREATE_NO_WINDOW`), being a console program started by one with none. Its output and errors are pipes the agent reads
//!   (`output`), so they never reach the agent's console, which only a developer's build passes them on to.
//! - **Its end** is hard: nothing on Windows asks a console program with no console to finish its requests, and its storage survives it. A crash ends it
//!   as well rather than waiting on a dialog nobody sees (`JOB_OBJECT_LIMIT_DIE_ON_UNHANDLED_EXCEPTION`), so the supervisor hears it at once.
//!
//! Every call below is the `windows` crate's binding of the Win32 function of that name, with the arguments its declaration takes.

#![allow(unsafe_code)]

use std::ffi::{OsStr, OsString, c_void};
use std::fs;
use std::io::Read as _;
use std::net::{Ipv4Addr, SocketAddr, SocketAddrV4, TcpListener, TcpStream};
use std::os::windows::ffi::OsStringExt as _;
use std::os::windows::io::{AsRawHandle as _, FromRawHandle as _, OwnedHandle};
use std::os::windows::process::CommandExt as _;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Arc;
use std::sync::atomic::Ordering;
use std::sync::mpsc::Sender;
use std::time::{Duration, Instant};

use windows::Win32::Foundation::{ERROR_ACCESS_DENIED, FILETIME, HANDLE, MAX_PATH, WAIT_TIMEOUT};
use windows::Win32::System::Diagnostics::ToolHelp::{CreateToolhelp32Snapshot, TH32CS_SNAPTHREAD, THREADENTRY32, Thread32First, Thread32Next};
use windows::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, JOB_OBJECT_LIMIT_DIE_ON_UNHANDLED_EXCEPTION, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JobObjectExtendedLimitInformation, SetInformationJobObject, TerminateJobObject,
};
use windows::Win32::System::SystemInformation::GetSystemWindowsDirectoryW;
use windows::Win32::System::Threading::{
    CREATE_NO_WINDOW, CREATE_SUSPENDED, GetProcessTimes, INFINITE, OpenProcess, OpenThread, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION,
    PROCESS_SYNCHRONIZE, PROCESS_TERMINATE, QueryFullProcessImageNameW, ResumeThread, THREAD_SUSPEND_RESUME, TerminateProcess, WaitForSingleObject,
};
use windows::core::{PCWSTR, PWSTR};

use super::super::component::Verified;
use super::super::logs::Sink;
use super::super::loopback;
use super::super::private;
use super::{BLOBS, Heard, KEEPER, MAX_HEALTH, OBJECTS, SOCKET, Supervisor, asks_health, says_healthy};

/// A process's number here.
pub(super) type Pid = u32;

/// How long the system may take to name the far end of a connection just made: its row turns established when this end's last ACK gets there, which can
/// be a moment after `connect` returned here. A miss would cost the first health check, and the runtime its next half a minute as `starting`.
const SETTLE: Duration = Duration::from_millis(100);
/// How often, while it starts, the table is read for its listening.
const LOOK_EVERY_MS: u32 = 25;
/// What a process ended by this file exits with.
const ENDED: u32 = 1;
/// The ending of an argument that names loopback's port 0: the socket's, which each start gives a port of its own.
const ANY_PORT: &str = "=127.0.0.1:0";

/// The arguments to `workerd serve` for a home, as `apps/home`'s `homeArgs` writes them but for the bridge, on the port `keeper` where a Mac names a socket:
/// the folders the agent made, and a loopback port, which each start fills in (`with_port`).
pub fn args(config: &Path, objects: &Path, blobs: &Path, keeper: u16) -> Vec<OsString> {
    let named = |flag: &str, name: &str, path: &Path| {
        let mut arg = OsString::from(format!("{flag}={name}="));
        arg.push(path);
        arg
    };
    vec![
        OsString::from("serve"),
        OsString::from("--experimental"),
        named("--directory-path", OBJECTS, objects),
        named("--directory-path", BLOBS, blobs),
        OsString::from(format!("--external-addr={KEEPER}=127.0.0.1:{keeper}")),
        OsString::from(format!("--socket-addr={SOCKET}{ANY_PORT}")),
        config.as_os_str().to_owned(),
    ]
}

/// `arg`, with `port` in it if it names loopback's port 0.
fn with_port(arg: &OsStr, port: u16) -> OsString {
    match arg.to_str().and_then(|text| text.strip_suffix(ANY_PORT)) {
        Some(before) => OsString::from(format!("{before}=127.0.0.1:{port}")),
        None => arg.to_owned(),
    }
}

/// Writes `text` to the temporary `temp`, the person's alone, flushed, and renames it over `path`. A crash's leftover at `temp` is cleared first.
pub(super) fn put_whole(temp: &Path, path: &Path, text: &[u8]) -> std::io::Result<()> {
    let _ = fs::remove_file(temp);
    private::write_whole(temp, path, text)
}

/// A process of this number that hasn't ended, and one this user may not even ask about is one that hasn't.
pub fn alive(pid: u32) -> bool {
    if pid == 0 {
        return false;
    }
    // SAFETY: plain values; the handle it gives is closed by the `OwnedHandle`.
    match unsafe { OpenProcess(PROCESS_SYNCHRONIZE, false, pid) } {
        // SAFETY: the handle OpenProcess just gave, which nothing else owns.
        Ok(handle) => !ended_within(&unsafe { OwnedHandle::from_raw_handle(handle.0) }, 0),
        Err(error) => error.code() == ERROR_ACCESS_DENIED.to_hresult(),
    }
}

/// When the process `pid` was made, in the system's time (100 ns since 1601): `None` for a process that isn't there or can't be read. With
/// the number, it names one process: a number used again later was made at another time.
pub fn started(pid: u32) -> Option<u64> {
    if pid == 0 {
        return None;
    }
    // SAFETY: plain values; the handle it gives is closed by the `OwnedHandle`.
    let handle = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) }.ok()?;
    // SAFETY: the handle OpenProcess just gave, which nothing else owns.
    let process = unsafe { OwnedHandle::from_raw_handle(handle.0) };
    let (mut creation, mut exit, mut kernel, mut user) = (FILETIME::default(), FILETIME::default(), FILETIME::default(), FILETIME::default());
    // SAFETY: an open handle with PROCESS_QUERY_LIMITED_INFORMATION and four places for the times.
    unsafe { GetProcessTimes(HANDLE(process.as_raw_handle()), &raw mut creation, &raw mut exit, &raw mut kernel, &raw mut user) }.ok()?;
    Some((u64::from(creation.dwHighDateTime) << 32) | u64::from(creation.dwLowDateTime))
}

/// Whether the process `process` has ended, waiting up to `wait_ms` for that. A wait that fails says it has, so the runtime is started again, rather than
/// being watched by a wait that doesn't work.
fn ended_within(process: &OwnedHandle, wait_ms: u32) -> bool {
    // SAFETY: an open process handle, for the call.
    unsafe { WaitForSingleObject(HANDLE(process.as_raw_handle()), wait_ms) != WAIT_TIMEOUT }
}

/// The program `process` runs, as the system knows it, with its link and short names resolved so that two paths to one file compare equal.
fn program_of(process: &OwnedHandle) -> Option<PathBuf> {
    let mut buffer = vec![0_u16; 32 * 1024];
    let mut length = buffer.len() as u32;
    // SAFETY: an open handle with PROCESS_QUERY_LIMITED_INFORMATION, and writable memory of the length given, which the call shortens to what it wrote.
    unsafe { QueryFullProcessImageNameW(HANDLE(process.as_raw_handle()), PROCESS_NAME_WIN32, PWSTR(buffer.as_mut_ptr()), &raw mut length) }.ok()?;
    fs::canonicalize(OsString::from_wide(buffer.get(..length as usize)?)).ok()
}

/// Ends a runtime an earlier agent left running, as `started` names it: only a process whose program is `runtime` or under it, so a number another
/// process took since is never ended. The check and the end are on one handle, which holds the number the whole time. Waits up to five seconds for it to go.
pub fn end_left_behind(started: &Path, runtime: &Path, log: &dyn Sink) {
    let Some(pid) = fs::read_to_string(started).ok().and_then(|text| text.trim().parse::<u32>().ok()).filter(|pid| *pid > 0) else {
        let _ = fs::remove_file(started);
        return;
    };
    let runtime = fs::canonicalize(runtime).unwrap_or_else(|_| runtime.to_path_buf());
    // SAFETY: plain values; the handle it gives is closed by the `OwnedHandle`.
    if let Ok(handle) = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_TERMINATE | PROCESS_SYNCHRONIZE, false, pid) } {
        // SAFETY: the handle OpenProcess just gave, which nothing else owns.
        let process = unsafe { OwnedHandle::from_raw_handle(handle.0) };
        if program_of(&process).is_some_and(|program| program.starts_with(&runtime)) {
            terminate(&process);
            let _ = ended_within(&process, 5000);
            log.event("home.runtime.left_behind_ended", &[]);
        }
    }
    let _ = fs::remove_file(started);
}

fn terminate(process: &OwnedHandle) {
    // SAFETY: an open process handle with the right to end it. A process that already ended answers an error, which nothing here needs.
    let _ = unsafe { TerminateProcess(HANDLE(process.as_raw_handle()), ENDED) };
}

/// A job that ends what is in it when its last handle closes. It has no name and its handle isn't inheritable: a child holding one would keep the job
/// open past the agent's end, and with it the runtime.
struct Job(OwnedHandle);

impl Job {
    fn new() -> windows::core::Result<Self> {
        // SAFETY: no attributes and no name, so a handle nobody else can reach, closed by the `OwnedHandle`.
        let job = Self(unsafe { OwnedHandle::from_raw_handle(CreateJobObjectW(None, PCWSTR::null())?.0) });
        let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_DIE_ON_UNHANDLED_EXCEPTION;
        // SAFETY: an open job and the structure this class of information takes, of the size given, alive for the call.
        unsafe {
            SetInformationJobObject(
                HANDLE(job.0.as_raw_handle()),
                JobObjectExtendedLimitInformation,
                (&raw const limits).cast::<c_void>(),
                size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
            )
        }?;
        Ok(job)
    }

    fn take(&self, process: &OwnedHandle) -> windows::core::Result<()> {
        // SAFETY: an open job and an open process handle, for the call.
        unsafe { AssignProcessToJobObject(HANDLE(self.0.as_raw_handle()), HANDLE(process.as_raw_handle())) }
    }

    fn end(&self) {
        // SAFETY: an open job. A job with nothing left in it answers without an error, or with one nothing here needs.
        let _ = unsafe { TerminateJobObject(HANDLE(self.0.as_raw_handle()), ENDED) };
    }
}

/// Starts the threads of the suspended process `pid`, which has one, the first. `std` has no stable way to the handle `CreateProcessW` gave it for that thread,
/// so it is found by its owner; the number is held by the caller's handle, so whatever this finds is that process's.
fn resume(pid: u32) -> windows::core::Result<()> {
    // SAFETY: plain values; the handle it gives is closed by the `OwnedHandle`.
    let snapshot = unsafe { OwnedHandle::from_raw_handle(CreateToolhelp32Snapshot(TH32CS_SNAPTHREAD, 0)?.0) };
    let snapshot = HANDLE(snapshot.as_raw_handle());
    let mut entry = THREADENTRY32 { dwSize: size_of::<THREADENTRY32>() as u32, ..Default::default() };
    // SAFETY: an open snapshot, and a place of the size its `dwSize` says.
    unsafe { Thread32First(snapshot, &raw mut entry) }?;
    let mut resumed = false;
    loop {
        if entry.th32OwnerProcessID == pid {
            // SAFETY: plain values; the handle it gives is closed by the `OwnedHandle`.
            let thread = unsafe { OwnedHandle::from_raw_handle(OpenThread(THREAD_SUSPEND_RESUME, false, entry.th32ThreadID)?.0) };
            // SAFETY: an open thread handle with the right to resume it. Only the count this suspended it by is taken away.
            if unsafe { ResumeThread(HANDLE(thread.as_raw_handle())) } == u32::MAX {
                return Err(windows::core::Error::from_thread());
            }
            resumed = true;
        }
        // SAFETY: as Thread32First above. It answers an error at the snapshot's end.
        if unsafe { Thread32Next(snapshot, &raw mut entry) }.is_err() {
            return if resumed { Ok(()) } else { Err(windows::core::Error::from_thread()) };
        }
    }
}

/// What the runtime's environment holds beside the system's folder: where SQLite makes a transaction's temporary files, which hold what the store holds, in a
/// folder of the person's alone.
pub fn temp_env(places: &crate::home::Places) -> Vec<(OsString, OsString)> {
    ["TMP", "TEMP"].map(|name| (OsString::from(name), places.temp().into_os_string())).to_vec()
}

/// The system's own folder, whatever the agent's environment says.
pub fn system_root() -> Option<OsString> {
    let mut buffer = [0_u16; MAX_PATH as usize + 1];
    // SAFETY: a buffer the call is told the length of, and writes no further than.
    let length = unsafe { GetSystemWindowsDirectoryW(Some(&mut buffer)) } as usize;
    (length > 0).then(|| buffer.get(..length).map(OsString::from_wide)).flatten()
}

/// A loopback port nothing listens on now. It is only free until something takes it, which `answered_by` is there for.
fn free_port() -> Option<u16> {
    Some(TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).ok()?.local_addr().ok()?.port())
}

/// Whether the process `pid` itself answers its health check on `port`: the table is read before anything is sent, so another program holding the port is
/// never told or believed anything. The answer is read as far as it says it goes, as workerd holds a connection open here for five seconds after its last.
fn answered_by(pid: Pid, port: u16, timeout: Duration) -> bool {
    let address = SocketAddrV4::new(Ipv4Addr::LOCALHOST, port);
    let Ok(mut stream) = TcpStream::connect_timeout(&SocketAddr::V4(address), timeout) else { return false };
    let Ok(SocketAddr::V4(near)) = stream.local_addr() else { return false };
    if loopback::settled_owner(address, near, SETTLE) != Some(pid) || !asks_health(&mut stream, timeout) {
        return false;
    }
    let mut answer = Vec::new();
    let mut chunk = [0_u8; 512];
    while answer.len() < MAX_HEALTH as usize {
        match stream.read(&mut chunk) {
            Ok(read) if read > 0 => answer.extend_from_slice(chunk.get(..read).unwrap_or_default()),
            _ => return false,
        }
        if says_healthy(&answer) {
            return true;
        }
    }
    false
}

/// A started runtime, and the job it dies with.
pub(super) struct Started {
    pub(super) pid: Pid,
    /// While this is open `pid` is this process's number, even once it has ended, and the bridge's check of who is calling rests on that.
    process: Arc<OwnedHandle>,
    job: Job,
}

impl Started {
    pub(super) fn gone(&self) -> bool {
        ended_within(&self.process, 0)
    }

    /// Nothing can be asked of it here, so this ends it.
    pub(super) fn ask_to_end(&self) {
        self.kill();
    }

    pub(super) fn kill(&self) {
        self.job.end();
    }

    pub(super) fn healthy(&self, port: u16, timeout: Duration) -> bool {
        answered_by(self.pid, port, timeout)
    }
}

/// Watches `process` on a thread of its own: tells `heard` once the process itself listens on `port`, looking until `within` passes, and tells it when
/// the process ends.
fn watch_for(process: Arc<OwnedHandle>, pid: Pid, port: u16, within: Duration, heard: Sender<Heard>) -> bool {
    let at = SocketAddrV4::new(Ipv4Addr::LOCALHOST, port);
    let watching = std::thread::Builder::new().name(String::from("sylo-home-runtime")).spawn(move || {
        let until = Instant::now() + within;
        while Instant::now() < until {
            if loopback::listening(pid, at) {
                let _ = heard.send(Heard::Port(pid, port));
                break;
            }
            if ended_within(&process, LOOK_EVERY_MS) {
                break;
            }
        }
        let _ = ended_within(&process, INFINITE);
        let _ = heard.send(Heard::Exited(pid));
    });
    watching.is_ok()
}

impl Supervisor<'_> {
    /// Starts `component` on a port of its own, its port and its end told to `heard`. `None` if it couldn't be started.
    pub(super) fn start(&self, component: &Verified, heard: &Sender<Heard>) -> Option<Started> {
        let ready = Job::new().ok().zip(free_port()).zip(system_root());
        let Some(((job, port), root)) = ready else {
            self.log.event("home.runtime.unstarted", &[]);
            return None;
        };
        let mut command = Command::new(component.path());
        command
            .args(self.args.iter().map(|arg| with_port(arg, port)))
            .env_clear()
            .env("SystemRoot", root)
            .envs(self.env.iter().map(|(name, value)| (name, value)))
            .current_dir(&self.cwd)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .creation_flags(CREATE_NO_WINDOW.0 | CREATE_SUSPENDED.0);
        let Ok(mut child) = command.spawn() else {
            self.log.event("home.runtime.unstarted", &[]);
            return None;
        };
        let streams = super::output::streams_of(&mut child);
        let pid = child.id();
        let process = Arc::new(OwnedHandle::from(child));
        // A runtime that couldn't be tied to the agent's life, or whose end or output would go unheard, isn't run at all: not one instruction of it has
        // run yet.
        let watched = job.take(&process).is_ok() && watch_for(Arc::clone(&process), pid, port, self.timing.listen, heard.clone());
        if !watched || !self.output.read(streams) {
            terminate(&process);
            self.log.event("home.runtime.unwatched", &[]);
            return None;
        }
        let started = Started { pid, process, job };
        let _ = fs::write(&self.started, format!("{pid}\n"));
        // Before it can run, so its first call isn't refused.
        self.peer.store(pid, Ordering::SeqCst);
        if resume(pid).is_err() {
            self.log.event("home.runtime.unwatched", &[]);
            started.kill();
        }
        Some(started)
    }
}

#[cfg(test)]
pub(super) mod tests;
