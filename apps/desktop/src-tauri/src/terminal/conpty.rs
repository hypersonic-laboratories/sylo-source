//! A PC's shell in a pseudo console (ConPTY, Windows 10 1809 and later): the console reads the keys from one pipe and writes what the shell draws,
//! as the VT sequences xterm.js reads, to another. Closing the terminal (`hang_up`) closes the console, whose programs hear CTRL_CLOSE_EVENT and
//! end, then ends the shell, as Windows Terminal does; an app the shell started outside the console (`code .`, `start chrome`) keeps running, as
//! one started with `open` does on a Mac.
//!
//! Each Windows call has its SAFETY comment; every handle is owned (`OwnedHandle`) the moment it is made, so an early return closes it.

#![allow(unsafe_code)]

use std::io::{Read, Write};
use std::os::windows::ffi::OsStrExt;
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use std::path::Path;
use std::sync::{Mutex, PoisonError};

use std::path::PathBuf;

use windows::Win32::Foundation::{HANDLE, INVALID_HANDLE_VALUE, WAIT_OBJECT_0, WAIT_TIMEOUT};
use windows::Win32::System::Console::{COORD, ClosePseudoConsole, CreatePseudoConsole, HPCON, ResizePseudoConsole};
use windows::Win32::System::Pipes::CreatePipe;
use windows::Win32::System::Threading::{
    CREATE_UNICODE_ENVIRONMENT, CreateProcessW, DeleteProcThreadAttributeList, EXTENDED_STARTUPINFO_PRESENT, GetExitCodeProcess, INFINITE,
    InitializeProcThreadAttributeList, LPPROC_THREAD_ATTRIBUTE_LIST, PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE, PROCESS_INFORMATION, STARTF_USESTDHANDLES,
    STARTUPINFOEXW, TerminateProcess, UpdateProcThreadAttribute, WaitForSingleObject,
};
use windows::core::{PCWSTR, PWSTR};

/// A PC's shell: its pseudo console, the pipe its keys go in by, and its process.
pub struct Console {
    /// None once closed: closing ends the console's programs (CTRL_CLOSE_EVENT) and the output, so the reader sees its end.
    pty: Mutex<Option<HPCON>>,
    input: Mutex<std::fs::File>,
    process: OwnedHandle,
}

impl Console {
    /// Sends the keys to the shell.
    pub fn write(&self, bytes: &[u8]) -> bool {
        self.input.lock().unwrap_or_else(PoisonError::into_inner).write_all(bytes).is_ok()
    }

    /// Tells the console its new size; false once it is closed.
    pub fn resize(&self, cols: u16, rows: u16) -> bool {
        let pty = self.pty.lock().unwrap_or_else(PoisonError::into_inner);
        // SAFETY: a pseudo console this one made and has not closed (it is under the lock that closing takes).
        pty.is_some_and(|pty| unsafe { ResizePseudoConsole(pty, size(cols, rows)) }.is_ok())
    }

    /// Waits for the shell to end and gives its exit code (-1 when Windows can't say).
    pub fn wait(&self) -> i32 {
        let process = HANDLE(self.process.as_raw_handle());
        // SAFETY: the shell's own process handle, which this console holds open.
        if unsafe { WaitForSingleObject(process, INFINITE) } != WAIT_OBJECT_0 {
            return -1;
        }
        let mut code = 0u32;
        // SAFETY: as above; the code is written into the local.
        match unsafe { GetExitCodeProcess(process, &mut code) } {
            // an exit code is a DWORD; one past i32's range reads as its two's complement, as a Mac's `$?` would not but cmd's %ERRORLEVEL% does
            Ok(()) => code as i32,
            Err(_) => -1,
        }
    }

    /// Closes the pseudo console once, from whichever of the hang-up and the shell's end comes first.
    pub fn close(&self) {
        if let Some(pty) = self.pty.lock().unwrap_or_else(PoisonError::into_inner).take() {
            // SAFETY: a pseudo console this one made; taken out of its Option, so it is closed once.
            unsafe { ClosePseudoConsole(pty) };
        }
    }

    /// Ends the shell and what runs in its console: the console closed first (its programs hear CTRL_CLOSE_EVENT and have a moment to end), then
    /// the shell, if it still runs.
    pub fn hang_up(&self) {
        self.close();
        let process = HANDLE(self.process.as_raw_handle());
        // SAFETY: the shell's own process handle, which this console holds open; ending a process that already ended does nothing.
        unsafe {
            if WaitForSingleObject(process, 2000) == WAIT_TIMEOUT {
                let _ = TerminateProcess(process, 1);
            }
        }
    }
}

fn size(cols: u16, rows: u16) -> COORD {
    // clamp_size keeps both within 500, well inside an i16
    COORD { X: i16::try_from(cols).unwrap_or(i16::MAX), Y: i16::try_from(rows).unwrap_or(i16::MAX) }
}

fn owned(handle: HANDLE) -> OwnedHandle {
    // SAFETY: a handle a Windows call has just opened for this process and nothing else owns.
    unsafe { OwnedHandle::from_raw_handle(handle.0) }
}

/// The program a PC's terminal starts and its command line: PowerShell 7 (`pwsh.exe`) where it is on the PATH, else Windows PowerShell, else
/// `%ComSpec%` (cmd.exe). Always a full path, run as itself: CreateProcessW's own search would try the app's folder and the current one first.
pub fn shell() -> (PathBuf, String) {
    let on_path = |name: &str| {
        std::env::var_os("PATH")
            .and_then(|path| std::env::split_paths(&path).map(|folder| folder.join(name)).find(|found| found.is_absolute() && found.is_file()))
    };
    let system = || std::env::var_os("SystemRoot").map_or_else(|| PathBuf::from(r"C:\Windows"), PathBuf::from).join(r"System32\cmd.exe");
    let quoted = |program: &Path| format!("\"{}\"", program.display());
    if let Some(program) = on_path("pwsh.exe").or_else(|| on_path("powershell.exe")) {
        let line = format!("{} -NoLogo", quoted(&program));
        return (program, line);
    }
    let program = std::env::var_os("ComSpec").map(PathBuf::from).filter(|found| found.is_absolute() && found.is_file()).unwrap_or_else(system);
    let line = quoted(&program);
    (program, line)
}

/// The shell's environment block: the person's environment less the app's own variables (as on a Mac), sorted by name with case ignored as
/// CreateProcessW asks, each `name=value` in UTF-16 and the block ended by an empty one. Windows' own `=C:` drive entries are kept.
pub fn environment_block(vars: impl IntoIterator<Item = (std::ffi::OsString, std::ffi::OsString)>) -> Vec<u16> {
    let mut vars: Vec<_> = vars
        .into_iter()
        .filter(|(key, _)| {
            let key = key.to_string_lossy();
            !key.is_empty() && !key.starts_with("TAURI_") && !key.starts_with("SYLO_") && !key.eq_ignore_ascii_case("NODE_OPTIONS")
        })
        .collect();
    vars.sort_by_cached_key(|(key, _)| key.to_string_lossy().to_uppercase());
    let mut block = Vec::new();
    for (key, value) in vars {
        block.extend(key.encode_wide());
        block.push(u16::from(b'='));
        block.extend(value.encode_wide());
        block.push(0);
    }
    if block.is_empty() {
        block.push(0);
    }
    block.push(0);
    block
}

/// Starts `program` with the command line `line` in a new pseudo console of `cols` by `rows`, in `folder`. Returns the console and the shell's
/// output to read.
pub fn spawn(program: &Path, line: &str, folder: &Path, cols: u16, rows: u16) -> windows::core::Result<(Console, std::fs::File)> {
    let (mut input_read, mut input_write) = (HANDLE::default(), HANDLE::default());
    // SAFETY: CreatePipe writes the two ends it opened into the locals; neither is inheritable (no security attributes).
    unsafe { CreatePipe(&mut input_read, &mut input_write, None, 0)? };
    let (input_read, input_write) = (owned(input_read), owned(input_write));
    let (mut output_read, mut output_write) = (HANDLE::default(), HANDLE::default());
    // SAFETY: as above.
    unsafe { CreatePipe(&mut output_read, &mut output_write, None, 0)? };
    let (output_read, output_write) = (owned(output_read), owned(output_write));

    // SAFETY: the console reads keys from the input's read end and writes to the output's write end, both open; it keeps its own copies.
    let pty = unsafe { CreatePseudoConsole(size(cols, rows), HANDLE(input_read.as_raw_handle()), HANDLE(output_write.as_raw_handle()), 0)? };
    // the console's own copies are all that's left of these two ends, so the output ends when the console does
    drop((input_read, output_write));
    match start(pty, program, line, folder) {
        Ok(process) => {
            Ok((Console { pty: Mutex::new(Some(pty)), input: Mutex::new(std::fs::File::from(input_write)), process }, std::fs::File::from(output_read)))
        }
        Err(error) => {
            // our ends go first: closing waits for the console to flush its output, which nothing would read
            drop((input_write, output_read));
            // SAFETY: the pseudo console made above, which nothing else holds; closed once, here.
            unsafe { ClosePseudoConsole(pty) };
            Err(error)
        }
    }
}

/// Starts the shell on `pty`; its process.
fn start(pty: HPCON, program: &Path, line: &str, folder: &Path) -> windows::core::Result<OwnedHandle> {
    // the attribute list that gives the shell the pseudo console, in words so its alignment is the pointer's
    let mut bytes = 0usize;
    // SAFETY: the first call only reports the size one attribute needs; it fails by design, with the size written.
    let _ = unsafe { InitializeProcThreadAttributeList(None, 1, None, &mut bytes) };
    let mut list = vec![0usize; bytes.div_ceil(std::mem::size_of::<usize>()).max(1)];
    let attributes = LPPROC_THREAD_ATTRIBUTE_LIST(list.as_mut_ptr().cast());
    // SAFETY: a buffer at least the size just reported, for one attribute.
    unsafe { InitializeProcThreadAttributeList(Some(attributes), 1, None, &mut bytes)? };
    // SAFETY: the attribute's value is the pseudo console's handle itself, as the attribute asks; it outlives the CreateProcessW below.
    let updated = unsafe {
        UpdateProcThreadAttribute(
            attributes,
            0,
            PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE as usize,
            Some(pty.0 as *const _),
            std::mem::size_of::<HPCON>(),
            None,
            None,
        )
    };
    let mut startup = STARTUPINFOEXW::default();
    startup.StartupInfo.cb = u32::try_from(std::mem::size_of::<STARTUPINFOEXW>()).unwrap_or(u32::MAX);
    startup.lpAttributeList = attributes;
    // No standard handles of the app's: without this, Windows hands a console program the app's own stdout and stderr when those are a pipe or
    // a file (a test run, a launcher that captures output), and the shell writes there, not to the console.
    startup.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
    startup.StartupInfo.hStdInput = INVALID_HANDLE_VALUE;
    startup.StartupInfo.hStdOutput = INVALID_HANDLE_VALUE;
    startup.StartupInfo.hStdError = INVALID_HANDLE_VALUE;
    let program: Vec<u16> = program.as_os_str().encode_wide().chain(Some(0)).collect();
    let mut line: Vec<u16> = std::ffi::OsStr::new(line).encode_wide().chain(Some(0)).collect();
    let folder: Vec<u16> = folder.as_os_str().encode_wide().chain(Some(0)).collect();
    let environment = environment_block(std::env::vars_os());
    let mut info = PROCESS_INFORMATION::default();
    let made = updated.and_then(|()| {
        // SAFETY: every buffer lives for the call and the command line is writable, as CreateProcessW asks; no handle is inherited (the
        // console reaches the shell through the attribute).
        unsafe {
            CreateProcessW(
                PCWSTR(program.as_ptr()),
                Some(PWSTR(line.as_mut_ptr())),
                None,
                None,
                false,
                EXTENDED_STARTUPINFO_PRESENT | CREATE_UNICODE_ENVIRONMENT,
                Some(environment.as_ptr().cast()),
                PCWSTR(folder.as_ptr()),
                &startup.StartupInfo,
                &mut info,
            )
        }
    });
    // SAFETY: the list initialised above, read by nothing after CreateProcessW.
    unsafe { DeleteProcThreadAttributeList(attributes) };
    made?;
    drop(owned(info.hThread));
    Ok(owned(info.hProcess))
}

impl Drop for Console {
    fn drop(&mut self) {
        self.close();
    }
}

/// Reads what the shell draws until the console closes, handing each piece to `push`.
pub fn read_all(mut output: std::fs::File, mut push: impl FnMut(&[u8])) {
    let mut buffer = [0u8; 16 * 1024];
    loop {
        match output.read(&mut buffer) {
            Ok(0) | Err(_) => break,
            Ok(n) => push(&buffer[..n]),
        }
    }
}

#[cfg(test)]
mod tests {
    use std::ffi::OsString;
    use std::sync::Arc;
    use std::sync::mpsc;
    use std::time::Duration;

    use super::{environment_block, read_all, shell, spawn};

    fn cmd() -> std::path::PathBuf {
        std::path::PathBuf::from(std::env::var_os("SystemRoot").expect("SystemRoot")).join(r"System32\cmd.exe")
    }

    fn text(block: &[u16]) -> String {
        String::from_utf16_lossy(block)
    }

    #[test]
    fn the_environment_block_leaves_out_the_apps_variables_and_is_sorted_with_case_ignored() {
        let vars = [("Path", "C:\\x"), ("SYLO_EDGE_URL", "e"), ("TAURI_ENV", "t"), ("node_options", "n"), ("ALPHA", "a"), ("=C:", "C:\\")]
            .map(|(k, v)| (OsString::from(k), OsString::from(v)));
        let block = environment_block(vars);
        assert_eq!(text(&block), "=C:=C:\\\0ALPHA=a\0Path=C:\\x\0\0");
        assert_eq!(text(&environment_block([])), "\0\0", "an empty environment is still a block");
    }

    // A real pseudo console: the shell's output comes back through the console, and its exit code once it ended.
    #[test]
    fn a_command_in_a_pseudo_console_prints_through_it_and_its_exit_code_is_read() {
        let folder = std::env::temp_dir();
        let (console, output) = spawn(&cmd(), "cmd.exe /d /c echo sylo-conpty-test& exit 3", &folder, 80, 24).expect("a pseudo console");
        let console = Arc::new(console);
        let (send, receive) = mpsc::channel();
        std::thread::spawn(move || {
            let mut all = Vec::new();
            read_all(output, |piece| all.extend_from_slice(piece));
            let _ = send.send(String::from_utf8_lossy(&all).into_owned());
        });
        let ended = Arc::clone(&console);
        let (code_send, code) = mpsc::channel();
        std::thread::spawn(move || {
            let _ = code_send.send(ended.wait());
            ended.close();
        });
        assert_eq!(code.recv_timeout(Duration::from_secs(30)).expect("the command ends"), 3);
        let printed = receive.recv_timeout(Duration::from_secs(30)).expect("the output ends once the console closes");
        assert!(printed.contains("sylo-conpty-test"), "{printed:?}");
    }

    // The shell is always a full path to a program that is there, run as itself, never a name Windows searches for.
    #[test]
    fn the_shell_is_a_program_by_its_full_path() {
        let (program, line) = shell();
        assert!(program.is_absolute() && program.is_file(), "{program:?}");
        assert!(line.starts_with(&format!("\"{}\"", program.display())), "{line}");
    }

    // Closing the terminal ends a shell that would otherwise run on, and what runs in its console.
    #[test]
    fn a_hang_up_ends_a_shell_that_would_run_on() {
        let folder = std::env::temp_dir();
        let (console, output) = spawn(&cmd(), "cmd.exe /d /k", &folder, 80, 24).expect("a pseudo console");
        let console = Arc::new(console);
        std::thread::spawn(move || read_all(output, |_| {}));
        assert!(console.resize(120, 40), "a live console takes a new size");
        let ended = Arc::clone(&console);
        let (send, receive) = mpsc::channel();
        std::thread::spawn(move || {
            let _ = send.send(ended.wait());
        });
        assert!(receive.recv_timeout(Duration::from_millis(500)).is_err(), "the shell runs on until hung up");
        console.hang_up();
        receive.recv_timeout(Duration::from_secs(30)).expect("the shell ends once hung up");
        assert!(!console.resize(80, 24), "a closed console takes no size");
    }
}
