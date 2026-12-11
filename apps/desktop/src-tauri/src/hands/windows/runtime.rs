//! The runtime the home's background process started on this PC, as the host knows it before its socket reaches the runtime's door (the device-host
//! spec, rule 89), so no other program on this PC, another Windows user's included, can take the per-boot secret or pose as the person's Sylo:
//!
//! - **Its number** is the one the agent's supervisor writes to `runtime.pid` in the home's folder at each start of the runtime, before it lets it run,
//!   read only as the person's own private file, as the door's own is (`private::read_private`).
//! - **That number stays that process's while this holds its handle**, from the first look until the socket's request has gone out, so no other
//!   process can take it meanwhile. One another process took before, as from a file an agent that ended left behind, is refused twice over: the
//!   process must run the runtime's own program, from the runtime's folder (as `supervise::end_left_behind` knows it), and must have been made no
//!   later than a second after the file was last written, where one that took the number was made after the runtime that had it ended.
//! - **The TCP table** must name it the only listener at the door's address before anything is sent, and the holder of the connection's other end
//!   before the secret goes out (`socket::Runtime`, `home::loopback`).
//!
//! Every call below is the `windows` crate's binding of the Win32 function of that name, with the arguments its declaration takes.

#![allow(unsafe_code)]

use std::ffi::OsString;
use std::io::Read as _;
use std::net::SocketAddrV4;
use std::os::windows::ffi::OsStringExt as _;
use std::os::windows::fs::MetadataExt as _;
use std::os::windows::io::{AsRawHandle as _, FromRawHandle as _, OwnedHandle};
use std::path::{Path, PathBuf};
use std::time::Duration;

use windows::Win32::Foundation::{FILETIME, HANDLE, WAIT_TIMEOUT};
use windows::Win32::System::Threading::{
    GetProcessTimes, OpenProcess, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SYNCHRONIZE, QueryFullProcessImageNameW, WaitForSingleObject,
};
use windows::core::PWSTR;

use super::socket::Runtime;
use crate::home::{Places, loopback, private};

/// The most `runtime.pid` holds: a number and a line feed.
const MAX_FILE: u64 = 16;
/// How long the system may take to name the far end of a connection just made, as the supervisor waits for its own health check's.
const SETTLE: Duration = Duration::from_millis(100);
/// How much later than the file's last write the runtime may seem to have been made, in the system's 100 ns units: a second. A file's write time is
/// kept at the clock's coarse tick, measured up to about 15 ms behind a process's creation time, which is exact, so the runtime the supervisor writes
/// down a millisecond after starting it often seems made after the file. A process that took the number since was made after the runtime ended.
const SLACK: u64 = 10_000_000;

/// The runtime's process, held open.
pub struct Started {
    pid: u32,
    _process: OwnedHandle,
}

impl Started {
    /// The runtime the agent started for the home in `places`, if that process still runs, still has its number and runs a program in or at `runtime`
    /// (`folder`); none for anything else, as for a lookup that fails.
    pub fn of(places: &Places, runtime: &Path) -> Option<Self> {
        let mut file = private::read_private(&places.started()).ok()?;
        let found = file.metadata().ok()?;
        if found.len() > MAX_FILE {
            return None;
        }
        let mut text = String::new();
        file.by_ref().take(MAX_FILE).read_to_string(&mut text).ok()?;
        let pid = pid_in(&text)?;
        // SAFETY: plain values; the handle it gives is closed by the `OwnedHandle`.
        let handle = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SYNCHRONIZE, false, pid) }.ok()?;
        // SAFETY: the handle OpenProcess just gave, which nothing else owns.
        let process = unsafe { OwnedHandle::from_raw_handle(handle.0) };
        let made_then = created(&process).is_some_and(|created| made_by_then(created, found.last_write_time()));
        (running(&process) && made_then && runs_from(&process, runtime)).then_some(Self { pid, _process: process })
    }
}

/// Where the runtime's program is for the home in `places`, as the agent's supervisor runs it: the component in the home's `runtime` folder, or for a
/// developer's build the program it is told (`agent::told`), as `agent::windows` decides it.
pub fn folder(places: &Places) -> PathBuf {
    #[cfg(debug_assertions)]
    if let (Some(program), _) = crate::home::agent::told() {
        return program;
    }
    places.runtime()
}

impl Runtime for Started {
    fn listens_alone(&self, at: SocketAddrV4) -> bool {
        loopback::listening_alone(self.pid, at)
    }

    fn holds(&self, far: SocketAddrV4, near: SocketAddrV4) -> bool {
        loopback::settled_owner(far, near, SETTLE) == Some(self.pid)
    }
}

/// The number `runtime.pid` holds, as the supervisor writes it: digits and a line feed, and nothing else.
fn pid_in(text: &str) -> Option<u32> {
    let digits = text.strip_suffix('\n').unwrap_or(text);
    if digits.is_empty() || !digits.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    digits.parse().ok().filter(|pid| *pid != 0)
}

/// Whether a process made at `created` can be the one a file last written at `written` names, both in the system's time (100 ns since 1601), with the
/// file's coarse time allowed `SLACK`, and never against the time now. A clock stepped back by more than that between the runtime's start and the write
/// refuses that start until the runtime starts again: it fails closed, and the program's check stands either way.
const fn made_by_then(created: u64, written: u64) -> bool {
    created <= written.saturating_add(SLACK)
}

/// A system time as one number.
const fn time_of(time: FILETIME) -> u64 {
    ((time.dwHighDateTime as u64) << 32) | time.dwLowDateTime as u64
}

/// When `process` was made, as the system says.
fn created(process: &OwnedHandle) -> Option<u64> {
    let (mut creation, mut exit, mut kernel, mut user) = (FILETIME::default(), FILETIME::default(), FILETIME::default(), FILETIME::default());
    // SAFETY: an open handle with PROCESS_QUERY_LIMITED_INFORMATION and four places for the times.
    unsafe { GetProcessTimes(HANDLE(process.as_raw_handle()), &raw mut creation, &raw mut exit, &raw mut kernel, &raw mut user) }.ok()?;
    Some(time_of(creation))
}

/// Whether `process` runs a program in or at `runtime`, both with their links and short names resolved, as `supervise::end_left_behind` compares them; a
/// `runtime` that doesn't resolve is nobody's.
fn runs_from(process: &OwnedHandle, runtime: &Path) -> bool {
    let Ok(runtime) = std::fs::canonicalize(runtime) else { return false };
    program_of(process).is_some_and(|program| program.starts_with(runtime))
}

/// The program `process` runs, as the system knows it, resolved.
fn program_of(process: &OwnedHandle) -> Option<PathBuf> {
    let mut buffer = vec![0_u16; 32 * 1024];
    let mut length = buffer.len() as u32;
    // SAFETY: an open handle with PROCESS_QUERY_LIMITED_INFORMATION, and writable memory of the length given, which the call shortens to what it wrote.
    unsafe { QueryFullProcessImageNameW(HANDLE(process.as_raw_handle()), PROCESS_NAME_WIN32, PWSTR(buffer.as_mut_ptr()), &raw mut length) }.ok()?;
    std::fs::canonicalize(OsString::from_wide(buffer.get(..length as usize)?)).ok()
}

/// Whether `process` hasn't ended.
fn running(process: &OwnedHandle) -> bool {
    // SAFETY: an open handle with SYNCHRONIZE; no wait.
    unsafe { WaitForSingleObject(HANDLE(process.as_raw_handle()), 0) == WAIT_TIMEOUT }
}

#[cfg(test)]
mod tests {
    use std::fs::File;
    use std::net::{Ipv4Addr, SocketAddr, SocketAddrV4, TcpListener, TcpStream};
    use std::os::windows::process::CommandExt as _;
    use std::path::PathBuf;
    use std::process::{Command, Stdio};
    use std::time::{Duration, SystemTime};

    use windows::Win32::Foundation::FILETIME;
    use windows::Win32::System::Threading::{CREATE_NO_WINDOW, CREATE_SUSPENDED};

    use super::{MAX_FILE, SLACK, Started, made_by_then, pid_in, time_of};
    use crate::hands::testing::TempDir;
    use crate::hands::windows::socket::Runtime as _;
    use crate::home::Places;
    use crate::home::private::{self, tests::opened_up};

    fn v4(address: SocketAddr) -> SocketAddrV4 {
        match address {
            SocketAddr::V4(address) => address,
            SocketAddr::V6(_) => panic!("a loopback address of IPv4"),
        }
    }

    /// The system's shell, which stands in for the runtime's program: its folder is where the check looks for it.
    fn shell() -> PathBuf {
        std::env::var_os("ComSpec").map(PathBuf::from).expect("the system's shell")
    }

    fn shells_folder() -> PathBuf {
        shell().parent().expect("its folder").to_path_buf()
    }

    /// The folder of this test's own program, for this process standing in for the runtime.
    fn own_folder() -> PathBuf {
        std::env::current_exe().expect("this program").parent().expect("its folder").to_path_buf()
    }

    /// The system's shell started as the supervisor starts the runtime, suspended and with no window, so it runs nothing and shows nothing; ended when
    /// dropped.
    struct Child(std::process::Child);

    impl Child {
        fn start() -> Self {
            let child = Command::new(shell())
                .args(["/C", "exit"])
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .creation_flags(CREATE_NO_WINDOW.0 | CREATE_SUSPENDED.0)
                .spawn()
                .expect("started");
            Self(child)
        }
    }

    impl Drop for Child {
        fn drop(&mut self) {
            let _ = self.0.kill();
            let _ = self.0.wait();
        }
    }

    /// A home under `dir`, its folder made.
    fn home_in(dir: &TempDir) -> Places {
        let places = Places::under(dir.path());
        private::folder(places.root()).expect("the home's folder");
        places
    }

    /// Writes `pid` down as the supervisor does: a plain file in the home's private folder, whose DACL it takes, written as soon as the process is made.
    fn write_down(places: &Places, pid: u32) {
        std::fs::write(places.started(), format!("{pid}\n")).expect("written");
    }

    /// A home whose `runtime.pid` says `text`, written now as the supervisor writes it, with the file kept open to change its time.
    fn home_saying(dir: &TempDir, text: &str) -> (Places, File) {
        let places = home_in(dir);
        std::fs::write(places.started(), text).expect("written");
        let file = File::options().write(true).open(places.started()).expect("opened again");
        (places, file)
    }

    #[test]
    fn the_number_is_digits_and_a_line_feed_and_nothing_else() {
        assert_eq!(pid_in("4120\n"), Some(4120));
        assert_eq!(pid_in("4120"), Some(4120));
        for refused in ["", "\n", "0\n", "-4\n", "+4\n", " 4\n", "4 \n", "4\r\n", "4\n\n", "0x10\n", "99999999999\n", "4120\nmore"] {
            assert_eq!(pid_in(refused), None, "{refused:?}");
        }
        assert!(u64::try_from("4294967295\n".len()).expect("a length") <= MAX_FILE, "the largest number fits the file's bound");
    }

    #[test]
    fn a_process_made_more_than_a_second_after_its_number_was_written_down_is_not_the_one_named() {
        let written = 1_000_000_000;
        assert!(made_by_then(written - 1, written));
        assert!(made_by_then(written + 150_000, written), "15 ms after, where the file's coarse time lags the process's");
        assert!(made_by_then(written + SLACK, written));
        assert!(!made_by_then(written + SLACK + 1, written), "a process that took the number since");
        assert!(made_by_then(u64::MAX, u64::MAX), "no overflow");
        assert_eq!(time_of(FILETIME { dwLowDateTime: 0xFFFF_FFFF, dwHighDateTime: 1 }), 0x1_FFFF_FFFF);
        assert!(time_of(FILETIME { dwLowDateTime: 0, dwHighDateTime: 2 }) > time_of(FILETIME { dwLowDateTime: 0xFFFF_FFFF, dwHighDateTime: 1 }));
    }

    // The supervisor writes the number down about a millisecond after the process is made, and the file's time is the clock's coarse tick, measured up to
    // about 15 ms behind the process's own: the runtime so written down is taken, every time.
    #[test]
    fn a_runtime_written_down_the_moment_it_starts_is_taken() {
        let dir = TempDir::new("runtime-at-once");
        let places = home_in(&dir);
        for start in 0..8 {
            let child = Child::start();
            write_down(&places, child.0.id());
            let started = Started::of(&places, &shells_folder());
            assert_eq!(started.map(|started| started.pid), Some(child.0.id()), "start {start}");
        }
    }

    #[test]
    fn a_process_running_another_program_than_the_runtimes_is_refused() {
        let dir = TempDir::new("runtime-other-program");
        let places = home_in(&dir);
        let child = Child::start();
        write_down(&places, child.0.id());
        assert!(Started::of(&places, &shells_folder()).is_some(), "the program the folder holds");
        let elsewhere = TempDir::new("runtime-elsewhere");
        assert!(Started::of(&places, elsewhere.path()).is_none(), "a program from any other folder");
        assert!(Started::of(&places, &elsewhere.path().join("missing")).is_none(), "a folder that isn't there");
        assert!(Started::of(&places, &shell().with_file_name("other.exe")).is_none(), "another program beside it");
        assert!(Started::of(&places, &shell()).is_some(), "the very program, as a developer's build names it");
    }

    #[test]
    fn a_process_made_well_after_its_number_was_written_down_is_refused() {
        let dir = TempDir::new("runtime-reused");
        let child = Child::start();
        let (places, file) = home_saying(&dir, &format!("{}\n", child.0.id()));
        // As if the file had been written a day after 1970, long before this process was made: the number has passed to it since.
        file.set_modified(SystemTime::UNIX_EPOCH + Duration::from_secs(86_400)).expect("its time set back");
        drop(file);
        assert!(Started::of(&places, &shells_folder()).is_none());
    }

    // This process stands in for the runtime: it listens, and holds the far end of a connection to itself.
    #[test]
    fn the_runtime_written_down_is_found_and_checked_by_the_tcp_table() {
        let dir = TempDir::new("runtime-found");
        let places = home_in(&dir);
        write_down(&places, std::process::id());
        let started = Started::of(&places, &own_folder()).expect("this process, which runs this folder's program and was made before the file was written");
        assert_eq!(started.pid, std::process::id());
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).expect("a listener");
        let at = v4(listener.local_addr().expect("its address"));
        assert!(started.listens_alone(at));
        let client = TcpStream::connect(at).expect("connected");
        let near = v4(client.local_addr().expect("this end"));
        assert!(started.holds(at, near));
        assert!(!started.holds(at, SocketAddrV4::new(Ipv4Addr::LOCALHOST, near.port().wrapping_add(1))), "a connection that isn't there");
        drop(listener);
        assert!(!started.listens_alone(at), "not once it stopped listening");
    }

    #[test]
    fn no_file_a_process_that_is_gone_and_a_file_others_may_write_find_no_runtime() {
        let dir = TempDir::new("runtime-none");
        let places = home_in(&dir);
        assert!(Started::of(&places, &own_folder()).is_none(), "no file: the runtime isn't running");
        // Numbers are multiples of four and run nowhere near this one.
        let gone = TempDir::new("runtime-gone");
        let (places, file) = home_saying(&gone, "4294967292\n");
        drop(file);
        assert!(Started::of(&places, &own_folder()).is_none(), "no such process");
        let open = TempDir::new("runtime-open");
        let (places, file) = home_saying(&open, &format!("{}\n", std::process::id()));
        drop(file);
        opened_up(&places.started());
        assert!(Started::of(&places, &own_folder()).is_none(), "a file others may write could name anyone");
        let long = TempDir::new("runtime-long");
        let (places, file) = home_saying(&long, &format!("{}\n{}", std::process::id(), " ".repeat(32)));
        drop(file);
        assert!(Started::of(&places, &own_folder()).is_none(), "more than a number");
    }
}
