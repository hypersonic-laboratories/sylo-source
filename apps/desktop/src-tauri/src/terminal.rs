//! The terminals beside a coding session (the desktop app's Terminal pane, apps/app/src/apps/code/TerminalPane.web.tsx): the person's own login shell on this
//! computer, in a pseudo-terminal, started in the session's folder when this computer has it (else the home folder). The page sends keys and the size, and reads
//! what the shell printed from a replay buffer by offset, so a pane drawn again (its tab shown, the panel reopened) rejoins a running shell with what it printed.
//!
//! Limits (as the shell beside a design in the person's other app has them): at most eight shells, 64,000 characters of input a call, a size of 20 to 500
//! columns and 5 to 200 rows, the last 200,000 bytes kept. The commands are the main window's alone (capabilities/terminal.json): no page in the built-in
//! browser reaches them. A Unix pseudo-terminal (macOS, Linux), or on Windows a pseudo console (`conpty`) running PowerShell (else cmd).
//!
//! The pseudo-terminal is libc's (openpty, setsid, TIOCSCTTY, TIOCSWINSZ, kill): each call has its SAFETY comment.

#![allow(unsafe_code)]

use std::collections::BTreeMap;
use std::sync::{Arc, Mutex, PoisonError};

use serde_json::{Value, json};
use tauri::{AppHandle, Manager};

#[cfg(windows)]
mod conpty;

/// The commands this module answers (build.rs lists them in the app manifest; capabilities/terminal.json allows them to the main window).
pub const COMMANDS: &[&str] = &["terminal_open", "terminal_write", "terminal_resize", "terminal_read", "terminal_close"];

/// The most shells at once.
const MAX_SESSIONS: usize = 8;
/// The most output kept to replay (bytes).
// Only a shell's reader fills the buffer: where no shell opens (neither Unix nor Windows), what feeds one is built but not called.
#[cfg_attr(not(any(unix, windows)), allow(dead_code))]
const REPLAY: usize = 200_000;
/// The most input a call carries (characters).
const MAX_INPUT: usize = 64_000;
/// The most output one read returns (bytes): a shell that printed a lot is read in a few calls.
const MAX_READ: usize = 256 * 1024;

/// What a shell printed: the last `REPLAY` bytes, `base` the offset of the first of them, and the shell's exit code once it ended.
#[derive(Default)]
struct Output {
    base: u64,
    bytes: Vec<u8>,
    exit: Option<i32>,
}

impl Output {
    #[cfg_attr(not(any(unix, windows)), allow(dead_code))]
    fn push(&mut self, chunk: &[u8]) {
        self.bytes.extend_from_slice(chunk);
        if self.bytes.len() > REPLAY {
            let drop = self.bytes.len() - REPLAY;
            self.bytes.drain(..drop);
            self.base += drop as u64;
        }
    }

    /// The text from `from` on, cut at the last whole character (one split by the read's end comes whole with the next), and where the next read starts.
    fn read(&self, from: u64) -> (String, u64, bool) {
        let reset = from < self.base;
        let start = usize::try_from(from.saturating_sub(self.base)).unwrap_or(usize::MAX).min(self.bytes.len());
        let end = (start + MAX_READ).min(self.bytes.len());
        let slice = &self.bytes[start..end];
        let whole = match std::str::from_utf8(slice) {
            Ok(_) => slice.len(),
            // an incomplete character at the end waits for the rest; anything else invalid is drawn as the replacement character
            Err(e) if e.error_len().is_none() => e.valid_up_to(),
            Err(_) => slice.len(),
        };
        let text = String::from_utf8_lossy(&slice[..whole]).into_owned();
        (text, self.base + (start + whole) as u64, reset)
    }
}

struct Session {
    #[cfg(unix)]
    master: Mutex<std::fs::File>,
    #[cfg(unix)]
    pid: i32,
    #[cfg(windows)]
    console: Arc<conpty::Console>,
    out: Arc<Mutex<Output>>,
}

/// The shells, by their number.
#[derive(Default)]
pub struct Terminals {
    #[cfg_attr(not(any(unix, windows)), allow(dead_code))]
    next: Mutex<u32>,
    sessions: Mutex<BTreeMap<u32, Arc<Session>>>,
}

impl Terminals {
    fn get(&self, id: u32) -> Option<Arc<Session>> {
        self.sessions.lock().unwrap_or_else(PoisonError::into_inner).get(&id).cloned()
    }
}

fn state(handle: &AppHandle) -> Option<tauri::State<'_, Terminals>> {
    handle.try_state::<Terminals>()
}

/// The folder a shell starts in: the session's when this computer has it (`~` is the home folder), else the home folder.
#[cfg_attr(not(any(unix, windows)), allow(dead_code))]
fn start_folder(asked: Option<&str>) -> std::path::PathBuf {
    // a PC's home folder is USERPROFILE (HOME there is a Unix tool's, when set at all), and its last resort the system drive's root
    let home = std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).map(std::path::PathBuf::from).unwrap_or_else(|| {
        if cfg!(windows) {
            std::path::PathBuf::from(format!("{}\\", std::env::var("SystemDrive").unwrap_or_else(|_| String::from("C:"))))
        } else {
            std::path::PathBuf::from("/")
        }
    });
    let Some(asked) = asked.map(str::trim).filter(|s| !s.is_empty() && !s.contains('\0')) else {
        return home;
    };
    let path = if asked == "~" {
        home.clone()
    } else if let Some(rest) = asked.strip_prefix("~/").or_else(|| if cfg!(windows) { asked.strip_prefix("~\\") } else { None }) {
        home.join(rest)
    } else {
        std::path::PathBuf::from(asked)
    };
    if path.is_absolute() && path.is_dir() { path } else { home }
}

fn clamp_size(cols: u64, rows: u64) -> (u16, u16) {
    (cols.clamp(20, 500) as u16, rows.clamp(5, 200) as u16)
}

#[cfg(unix)]
fn spawn(folder: &std::path::Path, cols: u16, rows: u16) -> std::io::Result<(std::fs::File, std::process::Child)> {
    use std::os::fd::{AsRawFd, FromRawFd, OwnedFd};
    use std::os::unix::process::CommandExt;
    use std::process::{Command, Stdio};

    let mut master: libc::c_int = -1;
    let mut slave: libc::c_int = -1;
    let mut size = libc::winsize { ws_row: rows, ws_col: cols, ws_xpixel: 0, ws_ypixel: 0 };
    // the size goes as a raw pointer: Linux's openpty reads it (`*const`), macOS's takes `*mut`, and `*mut` stands for both
    // SAFETY: openpty writes two descriptors it opened into the two ints and reads the size; the name and the terminal settings are not asked for.
    let opened = unsafe { libc::openpty(&mut master, &mut slave, std::ptr::null_mut(), std::ptr::null_mut(), std::ptr::addr_of_mut!(size)) };
    if opened != 0 {
        return Err(std::io::Error::last_os_error());
    }
    // SAFETY: both descriptors were just opened by openpty and are owned here alone.
    let (master, slave) = unsafe { (OwnedFd::from_raw_fd(master), OwnedFd::from_raw_fd(slave)) };
    // the shell never inherits the app's end of the terminal
    // SAFETY: setting FD_CLOEXEC on a descriptor this function owns.
    unsafe { libc::fcntl(master.as_raw_fd(), libc::F_SETFD, libc::FD_CLOEXEC) };

    let shell = std::env::var("SHELL").ok().filter(|s| s.starts_with('/')).unwrap_or_else(|| "/bin/zsh".to_string());
    let mut command = Command::new(shell);
    command.arg("-l").current_dir(folder);
    // the person's environment, less the app's own variables
    for (key, _) in std::env::vars_os() {
        let key = key.to_string_lossy();
        if key.starts_with("TAURI_") || key.starts_with("SYLO_") || key == "NODE_OPTIONS" {
            command.env_remove(key.as_ref());
        }
    }
    command.env("TERM", "xterm-256color").env("COLORTERM", "truecolor");
    command.stdin(Stdio::from(slave.try_clone()?)).stdout(Stdio::from(slave.try_clone()?)).stderr(Stdio::from(slave));
    // SAFETY: between fork and exec only async-signal-safe calls: a new session, and the terminal as its controlling terminal.
    unsafe {
        command.pre_exec(|| {
            if libc::setsid() < 0 {
                return Err(std::io::Error::last_os_error());
            }
            if libc::ioctl(0, libc::TIOCSCTTY as _, 0) < 0 {
                return Err(std::io::Error::last_os_error());
            }
            Ok(())
        });
    }
    let child = command.spawn()?;
    Ok((std::fs::File::from(master), child))
}

#[tauri::command]
async fn terminal_open(handle: AppHandle, folder: Option<String>, cols: u64, rows: u64) -> Value {
    let Some(state) = state(&handle) else {
        return json!({"ok": false, "code": "ERR_UNAVAILABLE"});
    };
    if state.sessions.lock().unwrap_or_else(PoisonError::into_inner).len() >= MAX_SESSIONS {
        return json!({"ok": false, "code": "ERR_FULL"});
    }
    open(&state, folder.as_deref(), cols, rows)
}

#[cfg(unix)]
fn open(state: &Terminals, folder: Option<&str>, cols: u64, rows: u64) -> Value {
    use std::io::Read;

    let (cols, rows) = clamp_size(cols, rows);
    let (master, mut child) = match spawn(&start_folder(folder), cols, rows) {
        Ok(made) => made,
        Err(_) => return json!({"ok": false, "code": "ERR_SPAWN"}),
    };
    let Ok(mut reader) = master.try_clone() else {
        let _ = child.kill();
        return json!({"ok": false, "code": "ERR_SPAWN"});
    };
    let pid = i32::try_from(child.id()).unwrap_or(0);
    let out = Arc::new(Mutex::new(Output::default()));
    let output = Arc::clone(&out);
    // what the shell prints, kept as it comes; once it ends, its exit code
    std::thread::spawn(move || {
        let mut buffer = [0u8; 16 * 1024];
        loop {
            match reader.read(&mut buffer) {
                Ok(0) | Err(_) => break,
                Ok(n) => output.lock().unwrap_or_else(PoisonError::into_inner).push(&buffer[..n]),
            }
        }
        let code = child.wait().ok().and_then(|status| status.code()).unwrap_or(-1);
        output.lock().unwrap_or_else(PoisonError::into_inner).exit = Some(code);
    });
    let id = {
        let mut next = state.next.lock().unwrap_or_else(PoisonError::into_inner);
        *next += 1;
        *next
    };
    state.sessions.lock().unwrap_or_else(PoisonError::into_inner).insert(id, Arc::new(Session { master: Mutex::new(master), pid, out }));
    json!({"ok": true, "id": id})
}

#[cfg(windows)]
fn open(state: &Terminals, folder: Option<&str>, cols: u64, rows: u64) -> Value {
    let (cols, rows) = clamp_size(cols, rows);
    let (program, line) = conpty::shell();
    let Ok((console, output)) = conpty::spawn(&program, &line, &start_folder(folder), cols, rows) else {
        return json!({"ok": false, "code": "ERR_SPAWN"});
    };
    let console = Arc::new(console);
    let out = Arc::new(Mutex::new(Output::default()));
    // the shell's end closes its console, which ends the output the reader below waits on (a console's output stays open while it lives)
    let ended = Arc::clone(&console);
    std::thread::spawn(move || {
        ended.wait();
        ended.close();
    });
    // what the shell prints, kept as it comes; once the console closed, the shell's exit code
    let (reader, written) = (Arc::clone(&console), Arc::clone(&out));
    std::thread::spawn(move || {
        conpty::read_all(output, |piece| written.lock().unwrap_or_else(PoisonError::into_inner).push(piece));
        // the console closes with the shell's end or a hang-up, which ends the shell: either way it has ended, or is ending, now
        let code = reader.wait();
        written.lock().unwrap_or_else(PoisonError::into_inner).exit = Some(code);
    });
    let id = {
        let mut next = state.next.lock().unwrap_or_else(PoisonError::into_inner);
        *next += 1;
        *next
    };
    state.sessions.lock().unwrap_or_else(PoisonError::into_inner).insert(id, Arc::new(Session { console, out }));
    json!({"ok": true, "id": id})
}

#[cfg(not(any(unix, windows)))]
fn open(_state: &Terminals, _folder: Option<&str>, _cols: u64, _rows: u64) -> Value {
    json!({"ok": false, "code": "ERR_UNSUPPORTED"})
}

#[tauri::command]
async fn terminal_write(handle: AppHandle, id: u32, data: String) -> Value {
    if data.chars().count() > MAX_INPUT {
        return json!({"ok": false, "code": "ERR_INVALID"});
    }
    let Some(session) = state(&handle).and_then(|s| s.get(id)) else {
        return json!({"ok": false, "code": "ERR_NOT_FOUND"});
    };
    json!({"ok": write(&session, data.as_bytes())})
}

#[cfg(unix)]
fn write(session: &Session, bytes: &[u8]) -> bool {
    use std::io::Write;
    session.master.lock().unwrap_or_else(PoisonError::into_inner).write_all(bytes).is_ok()
}

#[cfg(windows)]
fn write(session: &Session, bytes: &[u8]) -> bool {
    session.console.write(bytes)
}

#[cfg(not(any(unix, windows)))]
fn write(_session: &Session, _bytes: &[u8]) -> bool {
    false
}

#[tauri::command]
async fn terminal_resize(handle: AppHandle, id: u32, cols: u64, rows: u64) -> Value {
    let Some(session) = state(&handle).and_then(|s| s.get(id)) else {
        return json!({"ok": false, "code": "ERR_NOT_FOUND"});
    };
    let (cols, rows) = clamp_size(cols, rows);
    json!({"ok": resize(&session, cols, rows)})
}

#[cfg(unix)]
fn resize(session: &Session, cols: u16, rows: u16) -> bool {
    use std::os::fd::AsRawFd;
    let size = libc::winsize { ws_row: rows, ws_col: cols, ws_xpixel: 0, ws_ypixel: 0 };
    let master = session.master.lock().unwrap_or_else(PoisonError::into_inner);
    // SAFETY: TIOCSWINSZ reads one winsize from the pointer, which lives for the call.
    unsafe { libc::ioctl(master.as_raw_fd(), libc::TIOCSWINSZ as _, &size) == 0 }
}

#[cfg(windows)]
fn resize(session: &Session, cols: u16, rows: u16) -> bool {
    session.console.resize(cols, rows)
}

#[cfg(not(any(unix, windows)))]
fn resize(_session: &Session, _cols: u16, _rows: u16) -> bool {
    false
}

#[tauri::command]
async fn terminal_read(handle: AppHandle, id: u32, from: u64) -> Value {
    let Some(session) = state(&handle).and_then(|s| s.get(id)) else {
        return json!({"ok": false, "code": "ERR_NOT_FOUND"});
    };
    let out = session.out.lock().unwrap_or_else(PoisonError::into_inner);
    let (data, next, reset) = out.read(from);
    json!({"ok": true, "data": data, "next": next, "reset": reset, "exit": out.exit})
}

#[tauri::command]
async fn terminal_close(handle: AppHandle, id: u32) -> Value {
    let Some(session) = state(&handle).and_then(|s| s.sessions.lock().unwrap_or_else(PoisonError::into_inner).remove(&id)) else {
        return json!({"ok": false, "code": "ERR_NOT_FOUND"});
    };
    hang_up(&session);
    json!({"ok": true})
}

#[cfg(unix)]
fn hang_up(session: &Session) {
    if session.pid > 0 {
        // SAFETY: a signal to the shell's own process group, which setsid made it lead; it ends what it runs too.
        unsafe { libc::kill(-session.pid, libc::SIGHUP) };
    }
}

#[cfg(windows)]
fn hang_up(session: &Session) {
    session.console.hang_up();
}

#[cfg(not(any(unix, windows)))]
fn hang_up(_session: &Session) {}

/// Every shell ends with the app (the window closing).
pub fn close_all(handle: &AppHandle) {
    if let Some(state) = state(handle) {
        let all: Vec<Arc<Session>> = std::mem::take(&mut *state.sessions.lock().unwrap_or_else(PoisonError::into_inner)).into_values().collect();
        for session in all {
            hang_up(&session);
        }
    }
}

/// The commands' handler: exactly `COMMANDS`.
pub fn handler() -> impl Fn(tauri::ipc::Invoke) -> bool + Send + Sync + 'static {
    tauri::generate_handler![terminal_open, terminal_write, terminal_resize, terminal_read, terminal_close]
}

#[cfg(test)]
mod tests {
    use super::{Output, REPLAY, clamp_size};

    #[test]
    fn keeps_the_last_output_and_reads_it_by_offset() {
        let mut out = Output::default();
        out.push(b"hello ");
        out.push(b"world");
        assert_eq!(out.read(0), ("hello world".to_string(), 11, false));
        assert_eq!(out.read(6), ("world".to_string(), 11, false));
        out.push(&vec![b'x'; REPLAY]);
        let (_, next, reset) = out.read(0);
        assert!(reset, "a read from before what is kept says so");
        assert_eq!(next, 11 + REPLAY as u64);
    }

    #[test]
    fn never_splits_a_character_between_reads() {
        let mut out = Output::default();
        let snow = "☃".as_bytes();
        out.push(&snow[..2]);
        assert_eq!(out.read(0), (String::new(), 0, false));
        out.push(&snow[2..]);
        assert_eq!(out.read(0), ("☃".to_string(), 3, false));
    }

    // A shell's folder is a Unix path: off unix nothing opens a shell, and `/` is no absolute path there.
    #[cfg(unix)]
    #[test]
    fn starts_in_the_session_folder_or_home() {
        use super::start_folder;

        let home = std::env::var_os("HOME").map(std::path::PathBuf::from).expect("a home folder");
        assert_eq!(start_folder(None), home);
        assert_eq!(start_folder(Some("~")), home);
        assert_eq!(start_folder(Some("relative/path")), home, "only an absolute folder");
        assert_eq!(start_folder(Some("/no/such/folder/here")), home);
        assert_eq!(start_folder(Some("/")), std::path::PathBuf::from("/"));
    }

    #[test]
    fn keeps_the_size_in_bounds() {
        assert_eq!(clamp_size(1, 1), (20, 5));
        assert_eq!(clamp_size(10_000, 10_000), (500, 200));
        assert_eq!(clamp_size(80, 24), (80, 24));
    }
}
