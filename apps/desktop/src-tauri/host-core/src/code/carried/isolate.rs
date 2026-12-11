//! A PDF or an Office file is read in a process of its own, which can do nothing but answer: the bytes go in at its standard input, and what comes out at
//! its standard output is the masked result and nothing else.
//!
//! The reading is done by code nobody here wrote (a PDF engine and its font, picture and filter crates) on bytes a stranger made, in a process that holds
//! the person's rights. Bounding it parser by parser did not hold: each review found one more decode path that allocates what a few bytes of header ask for
//! (a flate stream, a picture codec reached through a font, a font program a thousand times over), and each fix closed one. What bounds it whatever the
//! engine does is a bound on the process the engine runs in, and this is that:
//!
//! - **Memory** ([`cap`]): the worker's allocator ends it, at once, when it would hold more than [`HEAP`]. Nothing is read of what it was doing, and the
//!   host reads the end as a file that cannot be read.
//! - **Time**: the host ends the worker when it has run for [`HARD_TIME`] (and the worker's own budget, which asks for 10 seconds, has long said so when it
//!   can), and when the person's Pause says stop; on a system with limits for it, the worker is also given a limit of CPU time (a signal ends it).
//! - **What it can do**: it is given no files to open and nothing to say but its answer. It is started with an empty environment (nothing the host was
//!   given reaches the process that reads a stranger's bytes). On a Mac, before it reads a byte, the worker closes every descriptor but its input, its output and
//!   its error, gives up every right to send to a process that it holds (the system's library takes some, such as the notification center's, while it puts the
//!   profile on, and the sandbox does not look at a right already held: [`ports`]), and puts itself under the system's sandbox ([`LOCKDOWN`]) with a profile that
//!   allows no file, no process, no service, no setting, no device and no network, and lets it make only the system calls that act on what it already holds (reading its input, writing its output, its own memory and its own
//!   end); the host gives it the file only after the system confirms, for that process, that each of these is refused ([`admit`]) and it has seen, from outside, that the
//!   worker cannot set or post a notification ([`unreached`]), and a worker that cannot be locked or confirmed is not given the file, so a file is never read unsandboxed. So a worker that was taken over can learn nothing of the person's. What it
//!   is not kept from: what its own program and the system's libraries hold in its memory when the lock goes on (its environment is empty), the time,
//!   the number of processors and the size of memory, and that a notification it registered before the lock was posted by another process (notify's read-only
//!   page of post counters, mapped by the libraries before the lock: no name, no state value, no name it did not register; R19). On Linux it is ended with its parent, gains no privileges, may make no process or thread of its own, and
//!   its address space is limited; on Windows it runs in a job with a limit on its memory, no other process, and the end of everything in it when the host's
//!   handle closes; and where there are limits for it, it may write no file and leave no core.
//! - **What it says**: a verdict, or the masked text of a file (masked again by the host, which takes nothing the worker says as already masked: a worker
//!   that was taken over could say anything it can read as a page's text). A PDF that was understood and holds no secret is sent as itself, and the worker does not say
//!   those bytes (`ASIS`, with no body): the host hands out its own copy, so a worker that was taken over has no way to put other bytes in the PDF's place.
//!
//! The parent holds only the bytes it was given and what the worker says back (at most [`MAX_REPLY`]), so what a file makes the host hold is no more than
//! twice its own size, whatever is in it. The existing vetting of a PDF's streams (`pdf::vet`) runs in the worker, as the first and cheapest refusal; the
//! bound above does not depend on it being complete.
//!
//! The worker is the host's own program started again with [`FLAG`] (`run_if_asked`, which a program calls before it does anything else of its own).

use std::ffi::OsString;
use std::io::{self, Read, Write};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Condvar, Mutex, mpsc};
use std::thread;
use std::time::{Duration, Instant};

use super::{Kind, Prepared, cap};

/// The argument a program is started with to be a worker.
pub const FLAG: &str = "--sylo-carried-worker";

/// The most the worker may hold at once: the file's own copy (at most 4 MiB), the engine's reading of it and what that makes. The legitimate files measured
/// hold a fraction of it (the review's corpus peaked below 40 MiB).
const HEAP: usize = 256 << 20;
/// How long the host lets a worker run before it ends it, from the start of the process: the worker's budget (10 seconds) is inside this, so a file that
/// asks for too much is told so by the worker whenever the worker can, and ended here when it cannot (a decode that does not look at a clock).
// A test build's ceiling is far above what a loaded host takes (see `budget::TIME`).
const HARD_TIME: Duration = if cfg!(test) { Duration::from_secs(130) } else { Duration::from_secs(12) };
/// The CPU time the system gives the worker where it has a limit for it: a little under the hard time, so a loop that never looks at a clock ends itself.
#[cfg(unix)]
const CPU_SECONDS: u64 = if cfg!(test) { 125 } else { 11 };
/// How often the host looks at the Pause and the clock while the worker works.
const TICK: Duration = Duration::from_millis(20);
/// The most bytes of a file the worker is given (the preview's cap is 4 MiB).
const MAX_INPUT: usize = 16 << 20;
/// The most bytes the worker's answer may be: more is no answer.
const MAX_REPLY: usize = 16 << 20;
/// What a worker may say ahead of its answer and still be read (its [`MAGIC`] is found after whatever a test program says first; a Mac's `READY` before that).
const MAX_BEFORE: usize = 64 << 10;
/// The bytes ahead of a file at the worker's input: its format, its length and the host's process number (which a worker on Linux holds the host to).
const HEADER: usize = 13;
/// What starts the worker's answer. Anything before it (a test program's own lines) is not read.
const MAGIC: &[u8; 16] = b"\0sylo-carried-1\0";

/// How the worker's work ended.
#[derive(Debug, PartialEq, Eq)]
pub(super) enum Ended {
    /// It answered.
    Made(Prepared),
    /// It would have held more than [`HEAP`], and was ended for it.
    Capped,
    /// It ended any other way than by answering (a crash, a signal, a limit of the system's), or answered nothing that was read.
    Crashed,
    /// It ran for [`HARD_TIME`] and was ended by the host.
    TimedOut,
    /// The person's Pause or the call's budget said stop, and the host ended it.
    Stopped,
    /// The file is more than a worker is given.
    TooBig,
    /// No worker could be started.
    Unavailable,
}

/// What a worker did. The host reads `ended`; the rest says how it went, for the tests.
#[cfg_attr(not(test), allow(dead_code))]
pub(super) struct Ran {
    pub ended: Ended,
    /// The most the worker held, as it said (0 when it said nothing).
    pub peak: usize,
    /// The bytes of its answer the host read.
    pub reply: usize,
    /// Whether the host wrote anything to the worker (the file's header): on a Mac, never before the worker was confirmed locked.
    pub sent: bool,
}

impl Ran {
    fn of(ended: Ended) -> Self {
        Self { ended, peak: 0, reply: 0, sent: false }
    }
}

/// What a file asks to be made into, by format.
fn kind_byte(kind: Kind) -> u8 {
    match kind {
        Kind::Png => 0,
        Kind::Jpeg => 1,
        Kind::Gif => 2,
        Kind::Webp => 3,
        Kind::Pdf => 4,
        Kind::Docx => 5,
        Kind::Xlsx => 6,
        Kind::Pptx => 7,
    }
}

fn kind_of_byte(byte: u8) -> Option<Kind> {
    Some(match byte {
        0 => Kind::Png,
        1 => Kind::Jpeg,
        2 => Kind::Gif,
        3 => Kind::Webp,
        4 => Kind::Pdf,
        5 => Kind::Docx,
        6 => Kind::Xlsx,
        7 => Kind::Pptx,
        _ => return None,
    })
}

// What the worker's answer says of what was made: a tag, then the bytes.
const SAME: u8 = 1;
const TEXT: u8 = 2;
const UNREADABLE: u8 = 3;
const STOPPED: u8 = 4;
/// A PDF that was understood to the end and holds no secret: sent as it was, so the answer has no body and the host's own copy is what is handed out.
const ASIS: u8 = 5;

// What a Mac's worker holds in its port space, and what the host sees of it from outside.
#[cfg(target_os = "macos")]
#[path = "isolate_ports.rs"]
mod ports;

/// What a worker on a Mac says, once it holds nothing but its two pipes and is under [`LOCKDOWN`], and before it has read a byte: the host gives the file to
/// no worker that has not said it (and then been checked, [`admit`]).
#[cfg(target_os = "macos")]
const READY: &[u8] = b"\0sylo-locked-1\0";

/// The one profile a worker on a Mac puts itself under, from inside, after it has started and before it reads: it has **no `allow` of any file, path, name,
/// service or process**. The reasons it is not "everything allowed but a list of what is refused" are the three rounds of this rule's history: a profile that
/// starts from `(allow default)` is safe only if nobody forgot a class, and each review found one more (the home folder, then the clipboard and the temp
/// folders, then other programs' arguments and environment, extended attributes and the system's other volumes). And `(deny default)` alone is not enough: it
/// leaves a set of operations open unless they are denied by name (`process-info-*`, `iokit-get-properties`, `mach-bootstrap`, `nvram-*`, `file-link`,
/// `file-test-existence` ...) and a wildcard deny does not reach them (measured, on a worker that is alive: the first measurement of this was on a worker that had
/// already ended, which answers refused to everything), so those are denied by name, each guarded by `defined?` so that a system without the name still starts
/// the profile; the operation denies are the second layer. **The bound is the system-call allow-list**: the worker's calls are only
/// those that act on what it already holds, none of which takes a path, a process other than itself, a name, a key or the id of another object (the
/// admission rule, which `mac_tests::g4_the_profile_allows_no_file_or_name_and_its_system_calls_name_no_object_of_anyones` holds the list to). A call nobody listed is refused by default.
///
/// The list was made by measurement: the allocator's calls (`mmap`, `munmap`, `mprotect`, `madvise`), reading and writing the two pipes, closing, the
/// signal mask and handlers the runtime sets, its own process id, the locks and threads' wait calls, the process's end, and the system's own tracing
/// calls that every process's libraries make. The real corpus (`carried::`: the bombs, the leaks, the worker's tests) and the real application and code host
/// ran on it with the system's sandbox log open, and needed no other call. `syscall-mach` stays at the sandbox's default (the allocator's memory is made of
/// Mach traps). `syscall-mig` is **denied**, which the design did not plan and a measurement of a locked worker showed to be needed: a message to the
/// kernel is how a program walks the registry of the machine's devices (every display, disk and USB or Bluetooth device, by name and class: 3,000 entries on
/// the machine measured) and asks for `host_info`, and the worker was allowed both until it was denied; nothing it does needs one.
///
/// **A right held across the lock is not looked at by it** (found by the fourth review, measured with other processes watching): the system's library looks up
/// services of the system while it compiles and applies a profile, and keeps the send rights it is given (the notification center's, the logger's). After the
/// lock a lookup is refused, but a message to a right already held is a Mach trap, which the profile leaves alone, so a locked worker could read and set the state
/// of any notification and post any notification to every process, while `sandbox_check` answered "refused" for `darwin-notification-post`. So the worker
/// compiles the profile first, **gives up every right to send that it holds** except its own task, threads and host ([`ports::give_up`]: the bootstrap port
/// among them), and only then puts it on (`sandbox_apply`, which takes no right); and the host does not take the sandbox's answer for a right: it watches, from
/// outside, a name that the locked worker tries to set and to post ([`unreached`]).
///
/// What stays, and is pinned (R19): notify's page of post counters, a read-only shared mapping the system's libraries make before the lock (a plain process gets it
/// the first time it asks for a user's name) and a lock cannot unmap. A locked worker sees in it that another process posted a name **it registered before its
/// lock**, and nothing else: not the name's state (a read is a message to the notification center, and the right is gone), not a name it did not register (a
/// registration is one too), and not which name another slot is. It is not unmapped because the libraries touch it after the lock (a check of a token would fault).
///
/// The profile is applied by the worker to itself: a process already under `sandbox-exec` cannot tighten itself (nor can one be put under a second profile), and
/// a profile in force from `exec` would have to let the loader read the whole application, which is what made every earlier shape leak.
#[cfg(target_os = "macos")]
const LOCKDOWN: &str = r##"(version 1)
(deny default)
(deny process-info*)
(deny process-codesigning*)
(deny iokit*)
(deny mach*)
(deny nvram*)
(deny ipc*)
(deny network*)
(deny file*)
(deny sysctl*)
(deny system*)
(deny darwin-notification-post)
(deny distributed-notification-post)
(deny dynamic-code-generation)
(deny necp-client-open)
(if (defined? 'file-clone) (deny file-clone))
(if (defined? 'file-link) (deny file-link))
(if (defined? 'file-map-executable) (deny file-map-executable))
(if (defined? 'file-test-existence) (deny file-test-existence))
(if (defined? 'iokit-get-properties) (deny iokit-get-properties))
(if (defined? 'iokit-open-service) (deny iokit-open-service))
(if (defined? 'mach-bootstrap) (deny mach-bootstrap))
(if (defined? 'mach-cross-domain-lookup) (deny mach-cross-domain-lookup))
(if (defined? 'process-codesigning) (deny process-codesigning))
(if (defined? 'process-info-codesignature) (deny process-info-codesignature))
(if (defined? 'socket-ioctl) (deny socket-ioctl))
(if (defined? 'socket-option-get) (deny socket-option-get))
(if (defined? 'socket-option-set) (deny socket-option-set))
(if (defined? 'system-fcntl) (deny system-fcntl))
(if (defined? 'system-mac-syscall) (deny system-mac-syscall))
(if (defined? 'system-necp-client-action) (deny system-necp-client-action))
(if (defined? 'system-privilege) (deny system-privilege))
(deny syscall-mig)
(deny syscall-unix)
(allow syscall-unix (syscall-number
  SYS_read SYS_read_nocancel SYS_write SYS_write_nocancel SYS_exit
  SYS_mmap SYS_munmap SYS_mprotect SYS_madvise
  SYS_sigprocmask SYS_sigaction SYS_getpid
  SYS_close SYS_close_nocancel SYS_fstat64 SYS_issetugid
  SYS_psynch_mutexwait SYS_psynch_mutexdrop SYS_ulock_wait SYS_ulock_wake
  SYS_bsdthread_ctl SYS_kdebug_trace64 SYS_kdebug_typefilter))
"##;

/// What the host asks the system, about the worker's process and from outside it, before it gives the file: each of these must be refused (`sandbox_check`
/// answers `1`). A worker that answers `0` for any (a profile that is not [`LOCKDOWN`], none at all, or the shape of the earlier rounds) or `-1` (the system
/// cannot say) is not given the file. Each was measured as `1` for a worker under [`LOCKDOWN`], and `0` for the shapes that failed review.
#[cfg(target_os = "macos")]
const GATED_OPS: &[&str] = &[
    "file-read-data",
    "file-read-xattr",
    "file-read-metadata",
    "file-write-create",
    "file-write-data",
    "process-info-pidinfo",
    "process-info-listpids",
    "process-info-codesignature",
    "process-info-setcontrol",
    "process-fork",
    "sysctl-read",
    "mach-lookup",
    "mach-bootstrap",
    "iokit-open-user-client",
    "iokit-get-properties",
    "ipc-posix-shm-read-data",
    "ipc-sysv-shm",
    "network-outbound",
    "signal",
    "user-preference-read",
    "nvram-get",
    "system-fsctl",
    "darwin-notification-post",
    "syscall-mig",
];

/// A function the system's C library exports, found by name when it is asked for, so that a system without it is a refusal (a worker is not run, and a
/// worker is not given a file) and not a program that does not start.
#[cfg(target_os = "macos")]
fn libsystem(name: &std::ffi::CStr) -> Option<std::ptr::NonNull<libc::c_void>> {
    // SAFETY: `dlsym` takes the default search handle and a NUL-terminated name, and gives an address or null.
    #[allow(unsafe_code)]
    std::ptr::NonNull::new(unsafe { libc::dlsym(libc::RTLD_DEFAULT, name.as_ptr()) })
}

/// The system's sandbox library, which exports what compiles a profile and what puts the process under it as two calls (`sandbox_init` is the two together, and
/// the library takes services and ports of the system in the first, [`ports`]). Found by name when it is asked for, so that a system without it is a refusal.
#[cfg(target_os = "macos")]
fn libsandbox(name: &std::ffi::CStr) -> Option<std::ptr::NonNull<libc::c_void>> {
    // SAFETY: `dlopen` takes a NUL-terminated path and a mode, and `dlsym` the handle it gave and a NUL-terminated name; both give an address or null.
    #[allow(unsafe_code)]
    unsafe {
        let library = std::ptr::NonNull::new(libc::dlopen(c"/usr/lib/libsandbox.1.dylib".as_ptr(), libc::RTLD_NOW))?;
        std::ptr::NonNull::new(libc::dlsym(library.as_ptr(), name.as_ptr()))
    }
}

/// A profile, compiled by the system's library and not yet in force.
#[cfg(target_os = "macos")]
struct Compiled(std::ptr::NonNull<libc::c_void>);

/// `sandbox_compile_string(profile, no parameters, &error)`: the profile is a string of the sandbox's language.
#[cfg(target_os = "macos")]
fn compile(profile: &std::ffi::CStr) -> Option<Compiled> {
    type Compile = unsafe extern "C" fn(*const libc::c_char, *const libc::c_void, *mut *mut libc::c_char) -> *mut libc::c_void;
    let compile = libsandbox(c"sandbox_compile_string")?;
    // SAFETY: the symbol is `sandbox_compile_string`, whose signature this is; the profile is NUL-terminated and alive for the call, and the error pointer is
    // one pointer for the system to write (its text is not read, and the process ends soon).
    #[allow(unsafe_code)]
    unsafe {
        let compile: Compile = std::mem::transmute::<*mut libc::c_void, Compile>(compile.as_ptr());
        let mut error: *mut libc::c_char = std::ptr::null_mut();
        std::ptr::NonNull::new(compile(profile.as_ptr(), std::ptr::null(), &mut error)).map(Compiled)
    }
}

/// `sandbox_apply(profile)`: the process is under it for the rest of its life.
#[cfg(target_os = "macos")]
fn commit(compiled: &Compiled) -> bool {
    type Apply = unsafe extern "C" fn(*mut libc::c_void) -> libc::c_int;
    let Some(apply) = libsandbox(c"sandbox_apply") else { return false };
    // SAFETY: the symbol is `sandbox_apply`, whose signature this is; the profile is the one `compile` gave, alive for the call.
    #[allow(unsafe_code)]
    unsafe {
        let apply: Apply = std::mem::transmute::<*mut libc::c_void, Apply>(apply.as_ptr());
        apply(compiled.0.as_ptr()) == 0
    }
}

/// The flag that asks the system not to log the question as the process's denial (`SANDBOX_CHECK_NO_REPORT`).
#[cfg(target_os = "macos")]
const NO_REPORT: libc::c_int = 0x4000_0000;

/// `sandbox_check(pid, operation, NO_REPORT)` for the process `pid`: `Some(true)` when the operation is refused to it, `Some(false)` when it is not, and `None` when
/// the system cannot say (or has no such function).
#[cfg(target_os = "macos")]
fn refused(pid: u32, operation: &str) -> Option<bool> {
    type Check = unsafe extern "C" fn(libc::pid_t, *const libc::c_char, libc::c_int, ...) -> libc::c_int;
    let check = libsystem(c"sandbox_check")?;
    let operation = std::ffi::CString::new(operation).ok()?;
    let pid = libc::pid_t::try_from(pid).ok()?;
    // SAFETY: the symbol is `sandbox_check`, whose signature this is; the operation is NUL-terminated and alive for the call, and no filter is given, and the question is not reported as a denial.
    #[allow(unsafe_code)]
    let answer = unsafe {
        let check: Check = std::mem::transmute::<*mut libc::c_void, Check>(check.as_ptr());
        check(pid, operation.as_ptr(), NO_REPORT)
    };
    match answer {
        1 => Some(true),
        0 => Some(false),
        _ => None,
    }
}

/// The host's check of a worker it started, from outside and for that process (which is ours and unreaped, so its number cannot be another's): it is under the
/// system's sandbox, and each operation of [`GATED_OPS`] is refused to it. Anything else (an answer of `0`, or none) is false. The check tells the shapes
/// apart that matter: no sandbox at all, a profile that allows reading some files (the earlier rounds'), and `(deny default)` alone.
#[cfg(target_os = "macos")]
fn admit(pid: u32) -> bool {
    GATED_OPS.iter().all(|operation| refused(pid, operation) == Some(true))
}

/// The host's other check, for what the system's own answer does not cover: **a right the worker held when the lock went on** (`sandbox_check` says whether
/// an operation is refused; a message to a port the process already has is a Mach trap, which is not asked about). The worker, once locked, tries to set and
/// to post a notification whose name only the host watches ([`ports::try_to_reach`]); it is admitted only if neither arrived. The check is of what the
/// worker could do, as seen from outside it, and not of what it says.
#[cfg(target_os = "macos")]
fn unreached(watch: &ports::Watch) -> bool {
    watch.untouched()
}

/// In the worker, on a Mac, the first of the lock's steps: closes every descriptor above 2 (the system's sandbox does not check a descriptor already held: a
/// worker that was started with a file open would read it), and gives whether the process now holds nothing but 0, 1 and 2, by the system's own list.
#[cfg(target_os = "macos")]
fn close_descriptors() -> bool {
    let table = table_size().clamp(3, 1 << 16);
    for descriptor in 3..table {
        // SAFETY: `close` takes an integer, and a descriptor that is not open is an error that is not read.
        #[allow(unsafe_code)]
        let _ = unsafe { libc::close(descriptor) };
    }
    held_descriptors().is_some_and(|held| held.iter().all(|&descriptor| (0..=2).contains(&descriptor)))
}

#[cfg(target_os = "macos")]
fn table_size() -> libc::c_int {
    // SAFETY: `getdtablesize` takes nothing.
    #[allow(unsafe_code)]
    unsafe {
        libc::getdtablesize()
    }
}

/// The descriptors this process holds, by the system's own list (`proc_pidinfo` with `PROC_PIDLISTFDS`), so that one above the loop's end is found too.
#[cfg(target_os = "macos")]
fn held_descriptors() -> Option<Vec<libc::c_int>> {
    let pid = libc::pid_t::try_from(std::process::id()).ok()?;
    // SAFETY: with no buffer, `proc_pidinfo` gives the size a list needs.
    #[allow(unsafe_code)]
    let size = unsafe { libc::proc_pidinfo(pid, libc::PROC_PIDLISTFDS, 0, std::ptr::null_mut(), 0) };
    let size = usize::try_from(size).ok().filter(|&size| size > 0)?;
    // Room for a few more than it said: the list is read once, and a descriptor opened in between is a descriptor that is seen or the call is short.
    let mut list = vec![libc::proc_fdinfo { proc_fd: -1, proc_fdtype: 0 }; size / size_of::<libc::proc_fdinfo>() + 16];
    // SAFETY: the buffer is `list`, alive for the call, and the size given is its own in bytes.
    #[allow(unsafe_code)]
    let written =
        unsafe { libc::proc_pidinfo(pid, libc::PROC_PIDLISTFDS, 0, list.as_mut_ptr().cast(), (list.len() * size_of::<libc::proc_fdinfo>()) as libc::c_int) };
    let written = usize::try_from(written).ok().filter(|&written| written > 0)?;
    // A list that filled the buffer may be longer than it: not an answer.
    (written < list.len() * size_of::<libc::proc_fdinfo>()).then(|| list[..written / size_of::<libc::proc_fdinfo>()].iter().map(|fd| fd.proc_fd).collect())
}

/// In the worker, on a Mac: its input and its output must be pipes (a FIFO), and nothing else (a file, a device, a socket or a terminal is not what the host
/// gave it).
#[cfg(target_os = "macos")]
fn pipes() -> bool {
    [0, 1].into_iter().all(|descriptor| {
        // SAFETY: an all-zero `stat` is a valid one for `fstat` to fill, which writes only that.
        #[allow(unsafe_code)]
        let mut status: libc::stat = unsafe { std::mem::zeroed() };
        // SAFETY: `fstat` writes the one `stat` it is given, which is ours.
        #[allow(unsafe_code)]
        let done = unsafe { libc::fstat(descriptor, &mut status) };
        done == 0 && (status.st_mode & libc::S_IFMT) == libc::S_IFIFO
    })
}

/// In the worker, on a Mac: puts it under `profile`, for the rest of its life, and nothing else (the rights the system's library took in compiling it are
/// still held: [`lockdown`] gives them up first; this is for the tests' workers that are not the real lock).
#[cfg(all(test, target_os = "macos"))]
fn apply(profile: &str) -> bool {
    std::ffi::CString::new(profile).ok().and_then(|profile| compile(&profile)).is_some_and(|compiled| commit(&compiled))
}

/// In the worker, on a Mac: puts it under `profile` the way the lock does. The profile is compiled, **every right to send that the process holds is given up**
/// ([`ports::give_up`]: a right held across the lock is not looked at by it, as a descriptor is not), and only then is it put under the profile; and
/// once it is, it tries the one thing the host looks at from outside ([`ports::try_to_reach`]).
#[cfg(target_os = "macos")]
fn put_under(profile: &str) -> bool {
    let watch = ports::watch_name(std::process::id());
    let Some(compiled) = std::ffi::CString::new(profile).ok().and_then(|profile| compile(&profile)) else { return false };
    if !give_up_rights() || !commit(&compiled) {
        return false;
    }
    ports::try_to_reach(&watch);
    true
}

/// The giving up of the rights, apart so that the tests' workers can leave it out, and a test can show that the host sees the difference.
#[cfg(target_os = "macos")]
fn give_up_rights() -> bool {
    #[cfg(test)]
    if mac_tests::keeps_rights() {
        return true;
    }
    ports::give_up().is_some()
}

/// In the worker, on a Mac, the last of the lock's steps: says [`READY`] on its output, whole.
#[cfg(target_os = "macos")]
fn say_ready() -> bool {
    let mut out = io::stdout().lock();
    out.write_all(READY).and_then(|()| out.flush()).is_ok()
}

/// The worker's lock on a Mac, **before the first byte is read** (the order is the rule): every descriptor above 2 closed, its input and output pipes,
/// [`LOCKDOWN`] applied, and [`READY`] said. Gives whether the worker is locked and has said so; a worker for which it is false ends without an answer.
#[cfg(target_os = "macos")]
fn lockdown() -> bool {
    close_descriptors() && pipes() && put_under(LOCKDOWN) && {
        #[cfg(test)]
        mac_tests::locked_before_reading();
        say_ready()
    }
}

#[cfg(test)]
const TEST_ENV: &str = "SYLO_CARRIED_WORKER";
#[cfg(test)]
const TEST_ENTRY: &str = "code::carried::isolate::tests::worker_entry";

/// The command that starts a worker: this program again, with [`FLAG`], started directly (a Mac's worker puts itself under the system's sandbox once it runs,
/// [`lockdown`], which the host checks, [`admit`], before it gives it the file); without a window and with an empty environment. In the host's own tests the
/// program is the test binary, asked for the one test that is the worker (`tests::worker_entry`).
fn command(mode: &str) -> Option<Command> {
    let exe = std::env::current_exe().ok()?;
    #[cfg(test)]
    let args: Vec<OsString> = ["--exact", TEST_ENTRY, "--nocapture", "--test-threads=1"].iter().map(OsString::from).collect();
    #[cfg(not(test))]
    let args: Vec<OsString> = vec![OsString::from(FLAG)];
    let mut command = Command::new(&exe);
    command.args(&args);
    // Nothing of the host's environment (a developer's build is started from a shell that may hold keys) reaches the process that reads hostile bytes, as with
    // every other helper the app starts. Windows keeps `SystemRoot`, which its system libraries need to start; it is the system's own answer.
    command.env_clear();
    #[cfg(windows)]
    {
        if let Some(root) = std::env::var_os("SystemRoot") {
            command.current_dir(&root);
            command.env("SystemRoot", root);
        }
    }
    #[cfg(not(windows))]
    command.current_dir("/");
    #[cfg(test)]
    command.env(TEST_ENV, mode);
    #[cfg(not(test))]
    let _ = mode;
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // CREATE_NO_WINDOW: the worker is no console for the person to see.
        command.creation_flags(0x0800_0000);
    }
    Some(command)
}

/// In a worker on Linux, before it reads a byte of the file: the system ends it with a signal when its parent ends, and it ends now if the parent already has
/// (`parent` is the host's process, which the host says in the frame's header: the signal is cleared by the system when a program is started in some
/// ways, so the worker sets it itself, once it runs, and a parent that ended before that is told by its number). Where there is no such signal it is true.
#[cfg(target_os = "linux")]
fn bound_to_parent(parent: u32) -> bool {
    // SAFETY: `prctl` with `PR_SET_PDEATHSIG` takes only integers.
    #[allow(unsafe_code)]
    let set = unsafe { libc::prctl(libc::PR_SET_PDEATHSIG, libc::SIGKILL as libc::c_ulong, 0, 0, 0) };
    // SAFETY: `getppid` takes nothing.
    #[allow(unsafe_code)]
    let now = unsafe { libc::getppid() };
    set == 0 && u32::try_from(now) == Ok(parent)
}

#[cfg(not(target_os = "linux"))]
fn bound_to_parent(_parent: u32) -> bool {
    true
}

/// The worker, ended and waited for whenever this goes (so none is left running or unreaped, however the call ends). On Windows the worker is in a job that
/// ends everything in it when its last handle closes, which is this one.
struct Started {
    child: Child,
    #[cfg(windows)]
    _job: Option<job::Job>,
}

impl Started {
    /// On Windows a process is in its job only after this has run (`std` starts a process running, not suspended, and gives no thread handle or job list
    /// to start it in one), so the order of everything around it is the rule: **no byte of the file reaches the worker before it is in the job**, and the
    /// worker makes no process before it reads its input. The only code the worker runs before it is in the job is this program's own start, which ends
    /// at a read of its standard input; the writer thread in [`run_with`] starts after `new` has returned with the job, and the file is never in the
    /// arguments or the environment. A change that gives the worker the file by any other way, or starts the writer first, breaks this without a test saying so.
    fn new(child: Child) -> Option<Self> {
        #[cfg(windows)]
        let started = {
            let job = job::Job::containing(&child, HEAP * 4).ok();
            Self { child, _job: job }
        };
        #[cfg(not(windows))]
        let started = Self { child };
        // A worker that could not be contained (Windows) is not given a file: it is ended by the drop.
        #[cfg(windows)]
        started._job.as_ref()?;
        Some(started)
    }
}

impl Drop for Started {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

/// How many workers run at once in this process: each may hold [`HEAP`], so the memory all files' readings may hold together is bounded too, and a
/// third file waits for one of them (watching the Pause as it does).
const WORKERS: usize = 2;

static RUNNING: (Mutex<usize>, Condvar) = (Mutex::new(0), Condvar::new());

/// A place among the [`WORKERS`], given back when this is dropped.
struct Slot;

impl Slot {
    /// Waits for a place, and gives `None` when `stop` says so first.
    fn take(stop: &dyn Fn() -> bool) -> Option<Self> {
        let (count, freed) = &RUNNING;
        let mut running = count.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        while *running >= WORKERS {
            if stop() {
                return None;
            }
            running = freed.wait_timeout(running, TICK).unwrap_or_else(std::sync::PoisonError::into_inner).0;
        }
        *running += 1;
        Some(Self)
    }
}

impl Drop for Slot {
    fn drop(&mut self) {
        let (count, freed) = &RUNNING;
        *count.lock().unwrap_or_else(std::sync::PoisonError::into_inner) -= 1;
        freed.notify_one();
    }
}

/// Reads `bytes`, a file of `kind`, in a worker, and says how it went. `stop` is asked every [`TICK`].
pub(super) fn run(kind: Kind, bytes: &[u8], stop: &dyn Fn() -> bool) -> Ran {
    run_with(kind, bytes, stop, HARD_TIME, "1")
}

// As [`run`], ended by the host after `hard` (a test's shorter time), and, in the host's own tests, with `mode` as what the test worker is told to do.
fn run_with(kind: Kind, bytes: &[u8], stop: &dyn Fn() -> bool, hard: Duration, mode: &str) -> Ran {
    if bytes.len() > MAX_INPUT {
        return Ran::of(Ended::TooBig);
    }
    let Some(_slot) = Slot::take(stop) else { return Ran::of(Ended::Stopped) };
    let started = Instant::now();
    let Some(mut command) = command(mode) else { return Ran::of(Ended::Unavailable) };
    command.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null());
    let Ok(child) = command.spawn() else { return Ran::of(Ended::Unavailable) };
    // No byte of `bytes` is written before this has returned: on Windows the worker is in its job only after it (see [`Started::new`]).
    let Some(mut worker) = Started::new(child) else { return Ran::of(Ended::Unavailable) };
    let (Some(mut input), Some(mut output)) = (worker.child.stdin.take(), worker.child.stdout.take()) else { return Ran::of(Ended::Unavailable) };
    let pid = worker.child.id();
    // On a Mac the host watches the notification center for what the worker does to it once it is locked.
    #[cfg(target_os = "macos")]
    let Some(watch) = ports::Watch::arm(pid) else { return Ran::of(Ended::Unavailable) };
    let sent = AtomicBool::new(false);
    let ran = thread::scope(|scope| {
        // The answer out, to the end of what the worker writes or the most it may, as it comes.
        let (sender, receiver) = mpsc::channel::<Vec<u8>>();
        scope.spawn(move || {
            let mut chunk = vec![0u8; 64 << 10];
            let mut total = 0usize;
            while total <= MAX_REPLY + MAX_BEFORE {
                match output.read(&mut chunk) {
                    Ok(0) => break,
                    Ok(read) => {
                        total += read;
                        if sender.send(chunk[..read].to_vec()).is_err() {
                            break;
                        }
                    }
                    Err(error) if error.kind() == io::ErrorKind::Interrupted => {}
                    Err(_) => break,
                }
            }
        });
        #[allow(unused_mut)]
        let mut reply = Vec::new();
        // On a Mac **no byte of the file is written before this has returned**: the worker has said it is locked, and the system says, of that process, that it
        // is refused every operation of [`GATED_OPS`]. Anything else is a file that is not previewed, never one read without the lock.
        #[cfg(target_os = "macos")]
        match admitted(!cfg!(test), pid, &watch, &receiver, started, hard, stop) {
            Ok(rest) => reply.extend_from_slice(&rest),
            Err(ended) => {
                let _ = worker.child.kill();
                let _ = worker.child.wait();
                return Ran::of(ended);
            }
        }
        #[cfg(not(target_os = "macos"))]
        let _ = pid;
        // The bytes in, from a thread of its own: the worker may end, or stop reading, at any time, and then the write fails.
        let sent = &sent;
        scope.spawn(move || {
            sent.store(true, Ordering::SeqCst);
            let mut header = [0u8; HEADER];
            header[0] = kind_byte(kind);
            header[1..9].copy_from_slice(&(bytes.len() as u64).to_le_bytes());
            header[9..].copy_from_slice(&std::process::id().to_le_bytes());
            let _ = input.write_all(&header).and_then(|()| input.write_all(bytes));
        });
        let ran = loop {
            // The person's Pause is looked at before an answer is, so a worker that was quick is no reason to ignore it.
            if stop() {
                break Ran::of(Ended::Stopped);
            }
            match receiver.recv_timeout(TICK) {
                Ok(chunk) => reply.extend_from_slice(&chunk),
                Err(mpsc::RecvTimeoutError::Timeout) => {
                    if started.elapsed() >= hard {
                        break Ran::of(Ended::TimedOut);
                    }
                }
                // The worker has closed its output: it has ended or is about to.
                Err(mpsc::RecvTimeoutError::Disconnected) => break finish(&mut worker, &reply, (kind, bytes), started, hard, stop),
            }
        };
        // Ended before the scope waits for its two threads, which end when the worker's pipes do.
        let _ = worker.child.kill();
        let _ = worker.child.wait();
        ran
    });
    Ran { sent: sent.load(Ordering::SeqCst), ..ran }
}

/// On a Mac: waits for the worker's [`READY`], and then checks it from outside ([`admit`], [`unreached`]). `exact` is the framing a real worker is held to (`READY`
/// first and whole, and nothing after it before the file is given); the host's own tests, whose test program says a line or two first, run the others with it off. Gives what the worker said after it (nothing, from a worker that
/// does as it should: it says nothing more before it has read), or why it is not given the file. A worker that says anything but `READY` first (in the host's
/// own tests, what the test program says before its test: a line or two) or ends without it is `Unavailable`.
#[cfg(target_os = "macos")]
fn admitted(
    exact: bool,
    pid: u32,
    watch: &ports::Watch,
    receiver: &mpsc::Receiver<Vec<u8>>,
    started: Instant,
    hard: Duration,
    stop: &dyn Fn() -> bool,
) -> Result<Vec<u8>, Ended> {
    let mut said = Vec::new();
    let rest = loop {
        if stop() {
            return Err(Ended::Stopped);
        }
        // Only the start of what it says is looked at; the worker holds its answer until it has read the file.
        let found = if !exact { said.windows(READY.len()).position(|window| window == READY) } else { said.starts_with(READY).then_some(0) };
        if let Some(at) = found {
            break said.split_off(at + READY.len());
        }
        if exact && !READY.starts_with(&said) {
            return Err(Ended::Unavailable);
        }
        match receiver.recv_timeout(TICK) {
            Ok(chunk) => said.extend_from_slice(&chunk),
            Err(mpsc::RecvTimeoutError::Timeout) => {
                if started.elapsed() >= hard {
                    return Err(Ended::TimedOut);
                }
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => return Err(Ended::Unavailable),
        }
    };
    if exact && !rest.is_empty() {
        return Err(Ended::Unavailable);
    }
    if admit(pid) && unreached(watch) { Ok(rest) } else { Err(Ended::Unavailable) }
}

// The worker has closed its standard output: it has ended or is about to. Waits for it (the same clocks apply), then reads what it said by how it ended.
fn finish(worker: &mut Started, reply: &[u8], file: (Kind, &[u8]), started: Instant, hard: Duration, stop: &dyn Fn() -> bool) -> Ran {
    let status = loop {
        match worker.child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) => {}
            Err(_) => return Ran::of(Ended::Crashed),
        }
        if stop() {
            return Ran::of(Ended::Stopped);
        }
        if started.elapsed() >= hard {
            return Ran::of(Ended::TimedOut);
        }
        thread::sleep(Duration::from_millis(1));
    };
    let read = reply.len();
    if status.code() == Some(cap::EXIT) {
        return Ran { ended: Ended::Capped, peak: HEAP, reply: read, sent: false };
    }
    if !status.success() || read > MAX_REPLY {
        return Ran { ended: Ended::Crashed, peak: 0, reply: read, sent: false };
    }
    let Some((peak, made)) = answer(reply, file) else { return Ran { ended: Ended::Crashed, peak: 0, reply: read, sent: false } };
    Ran { ended: Ended::Made(made), peak, reply: read, sent: false }
}

// What the worker's answer says: its peak and what was made, when it is whole and nothing follows it (the worker is untrusted output: a text it says is
// masked here again, and what it says of a PDF's bytes is never the bytes). `file` is the file the worker was given: a PDF is
// only ever handed out as the host's own copy of it, so the worker has no way to say the bytes of one (`SAME` for a PDF is no answer, and `ASIS` is the
// only way to say it is sent as it was), and says nothing of the bytes of one.
fn answer(reply: &[u8], file: (Kind, &[u8])) -> Option<(usize, Prepared)> {
    let (kind, input) = file;
    let start = reply.windows(MAGIC.len()).position(|window| window == MAGIC)? + MAGIC.len();
    let rest = reply.get(start..)?;
    let (&tag, rest) = rest.split_first()?;
    let (peak, rest) = rest.split_at_checked(8)?;
    let (length, rest) = rest.split_at_checked(8)?;
    let peak = usize::try_from(u64::from_le_bytes(peak.try_into().ok()?)).ok()?;
    let length = usize::try_from(u64::from_le_bytes(length.try_into().ok()?)).ok()?;
    if rest.len() != length {
        return None;
    }
    let made = match tag {
        SAME if kind != Kind::Pdf => Prepared::Same(rest.to_vec()),
        ASIS if kind == Kind::Pdf && rest.is_empty() => Prepared::Same(input.to_vec()),
        // The worker is a process that read a stranger's bytes, and one that was taken over could read anything the person's rights reach (a key under
        // `~/.ssh`) and say it as a page's text. Its text is never taken as masked: the host masks every text it is given, with the masker it uses for
        // every other text, and a text that is not words at all is no answer. Only a PDF's pages are said as text (an Office file's words are in the file
        // the worker made, as `SAME`), so a text for any other kind is no answer, as bytes for a PDF are.
        TEXT if kind == Kind::Pdf => Prepared::Text(super::mask_text(std::str::from_utf8(rest).ok()?).into_bytes()),
        UNREADABLE => Prepared::Unreadable,
        STOPPED => Prepared::Stopped,
        _ => return None,
    };
    Some((peak, made))
}

/// Runs the worker when the program was started as one, and gives its exit code; `None` when it was not, and the program starts as usual. A program that
/// the host starts as a worker (the app, the code host) calls this before it does anything of its own.
pub fn run_if_asked(args: impl IntoIterator<Item = OsString>) -> Option<i32> {
    let args: Vec<OsString> = args.into_iter().collect();
    if args.get(1).and_then(|flag| flag.to_str()) != Some(FLAG) {
        return None;
    }
    // Nothing else is said with it.
    Some(if args.len() == 2 { work() } else { 2 })
}

// What the worker does: limits first, before a byte of the file is read, then the file in, the reading, and the answer out.
fn work() -> i32 {
    cap::limit(HEAP);
    // On a Mac the worker locks itself **here, before a byte is read**, and says so (the host gives it the file only then): the system's limits first (the
    // lock refuses the calls that set them), then every descriptor but its three closed and its two pipes checked, the profile applied, and `READY` said.
    #[cfg(target_os = "macos")]
    if !(limits() && lockdown()) {
        return 2;
    }
    let mut input = io::stdin().lock();
    let Some((kind, length)) = start(&mut input) else { return 2 };
    // The order guard's worker (`mac_tests`) says whether the lock came first; it is the real `work` up to here.
    #[cfg(all(test, target_os = "macos"))]
    if let Some(code) = mac_tests::order_report() {
        return code;
    }
    let mut bytes = vec![0u8; length];
    if input.read_exact(&mut bytes).is_err() {
        return 2;
    }
    // The person's Pause is the host's to say, and it ends this process; the call's own budget (work, 10 seconds) is the one in the reading.
    let prepared = {
        let _shown = super::AsWritten::begin();
        super::prepare_here(kind, &bytes, &|| false)
    };
    let (tag, body): (u8, &[u8]) = match &prepared {
        // A PDF sent as it was is not said back: the host has the bytes.
        Prepared::Same(_) if kind == Kind::Pdf => (ASIS, &[]),
        Prepared::Same(sent) => (SAME, sent),
        Prepared::Text(text) => (TEXT, text),
        Prepared::Unreadable => (UNREADABLE, &[]),
        Prepared::Stopped => (STOPPED, &[]),
    };
    say(tag, body)
}

// The worker's first steps, before a byte of the file is read: the system's limits on it, the file's header, and its hold on the host. Gives the format and
// the length the header says, when it is whole and sensible.
fn start(input: &mut impl Read) -> Option<(Kind, usize)> {
    // The limits come before the first byte is read (the header's too), and a worker that could not be given the ones that must hold reads nothing. On a
    // Mac they were set in `work`, ahead of the lock, which refuses the calls that set them.
    #[cfg(not(target_os = "macos"))]
    if !limits() {
        return None;
    }
    #[cfg(all(test, target_os = "macos"))]
    mac_tests::read_started();
    let mut header = [0u8; HEADER];
    input.read_exact(&mut header).ok()?;
    let kind = kind_of_byte(header[0])?;
    let length = usize::try_from(u64::from_le_bytes(header[1..9].try_into().ok()?)).ok()?;
    let parent = u32::from_le_bytes(header[9..].try_into().ok()?);
    (length <= MAX_INPUT && bound_to_parent(parent)).then_some((kind, length))
}

// The worker's answer, whole: the frame, the peak of its memory, the body. Gives the exit code of a worker that said it.
fn say(tag: u8, body: &[u8]) -> i32 {
    let mut out = io::stdout().lock();
    let mut header = Vec::with_capacity(MAGIC.len() + 17);
    header.extend_from_slice(MAGIC);
    header.push(tag);
    header.extend_from_slice(&(cap::peak() as u64).to_le_bytes());
    header.extend_from_slice(&(body.len() as u64).to_le_bytes());
    i32::from(out.write_all(&header).and_then(|()| out.write_all(body)).and_then(|()| out.flush()).is_err())
}

/// The limits the system gives a process, set on this one (where it has them): a limit of CPU time, so a loop that never looks at a clock ends itself with
/// a signal; no core file, which would hold the file's bytes; no file written; and on Linux a limit on its address space, which holds what a codec asks of
/// the system without the allocator ([`cap`] counts only what goes through it): what the program already maps (its libraries, which are many in an app that
/// draws windows) and [`ADDRESS`] more. Also on Linux, the last of these, and still before the first byte is read: no new privileges (nothing the worker runs can gain rights through a
/// setuid or file-capability program, or by any other exec), and no process or thread of its own beyond the one it is (a worker that was taken over can
/// fork no grandchild, which would outlive it holding the host's pipe open and would not have the signal at the parent's end). The worker starts no thread
/// of its own (the reading is on its first one), so the limit takes nothing from the legitimate work. Gives whether every limit that must hold does: on
/// Linux the two above (`setrlimit` to a lower limit does not fail, and no new privileges is the one that can), elsewhere true.
#[cfg(unix)]
fn limits() -> bool {
    let set = |what, soft: u64, hard: u64| {
        let limit = libc::rlimit { rlim_cur: soft as libc::rlim_t, rlim_max: hard as libc::rlim_t };
        // SAFETY: `setrlimit` reads the one `rlimit` it is given, which is on this stack and complete.
        #[allow(unsafe_code)]
        let _ = unsafe { libc::setrlimit(what, &limit) };
    };
    set(libc::RLIMIT_CPU, CPU_SECONDS, CPU_SECONDS + 1);
    set(libc::RLIMIT_CORE, 0, 0);
    set(libc::RLIMIT_FSIZE, 0, 0);
    // macOS answers `setrlimit` for the address space and does not hold to it, so it is Linux's alone.
    #[cfg(target_os = "linux")]
    if let Some(mapped) = mapped() {
        let total = mapped.saturating_add(ADDRESS as u64);
        set(libc::RLIMIT_AS, total, total);
    }
    // The number of processes (and threads) the person's account may have is what `RLIMIT_NPROC` is compared with when one is made, and this worker is
    // already one of them, so a limit of none refuses every new one (a process with `CAP_SYS_RESOURCE`, root, is not held by it, which is why no new
    // privileges is the other half and not the only one).
    #[cfg(target_os = "linux")]
    set(libc::RLIMIT_NPROC, 0, 0);
    no_new_privileges()
}

/// No new privileges for this process and everything it starts, on Linux. Gives whether it is set (elsewhere true: the Mac's sandbox is its bound).
#[cfg(target_os = "linux")]
fn no_new_privileges() -> bool {
    // SAFETY: `prctl` with `PR_SET_NO_NEW_PRIVS` takes only integers.
    #[allow(unsafe_code)]
    let set = unsafe { libc::prctl(libc::PR_SET_NO_NEW_PRIVS, 1 as libc::c_ulong, 0, 0, 0) };
    set == 0
}

#[cfg(all(unix, not(target_os = "linux")))]
fn no_new_privileges() -> bool {
    true
}

/// How much address space the worker may map beyond what it had when it started: the heap's cap, every thread's stack and the allocator's own slack are
/// inside it, and a decode that maps a gigabyte of its own (not through the allocator) is not.
#[cfg(target_os = "linux")]
const ADDRESS: usize = HEAP * 4;

/// The bytes of address space this process maps now, by the system's own count; `None` when it says nothing.
#[cfg(target_os = "linux")]
fn mapped() -> Option<u64> {
    let statm = std::fs::read_to_string("/proc/self/statm").ok()?;
    let pages: u64 = statm.split_whitespace().next()?.parse().ok()?;
    // SAFETY: `sysconf` takes an integer name.
    #[allow(unsafe_code)]
    let page = unsafe { libc::sysconf(libc::_SC_PAGESIZE) };
    pages.checked_mul(u64::try_from(page).ok()?)
}

// Windows has no `setrlimit`: the memory and the clock above, and the job the host puts the worker in (`job`), are what bound the worker there.
#[cfg(not(unix))]
fn limits() -> bool {
    true
}

/// The job a worker runs in on Windows, the system's own bound on a process and on everything it starts: a limit on the memory it commits (what
/// [`cap`] cannot count), no second process in it, and the end of every process in it when the host's handle to it closes, however that happens (a host
/// that crashes has its handles closed by the system, so no worker is left spinning).
#[cfg(windows)]
mod job {
    #![allow(unsafe_code)]

    use std::ffi::c_void;
    use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
    use std::process::Child;

    use windows::Win32::Foundation::HANDLE;
    use windows::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JOB_OBJECT_LIMIT_ACTIVE_PROCESS, JOB_OBJECT_LIMIT_DIE_ON_UNHANDLED_EXCEPTION,
        JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE, JOB_OBJECT_LIMIT_PROCESS_MEMORY, JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JobObjectExtendedLimitInformation,
        SetInformationJobObject,
    };
    use windows::core::PCWSTR;

    /// A job with a worker in it. Its handle has no name and is not inheritable, so nothing the worker starts can hold the job open.
    pub struct Job(#[allow(dead_code)] OwnedHandle);

    impl Job {
        /// A job that holds `child` and lets it commit at most `memory` bytes.
        pub fn containing(child: &Child, memory: usize) -> windows::core::Result<Self> {
            // SAFETY: no attributes and no name, so a handle nobody else can reach, closed by the `OwnedHandle`.
            let job = Self(unsafe { OwnedHandle::from_raw_handle(CreateJobObjectW(None, PCWSTR::null())?.0) });
            let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
            limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
                | JOB_OBJECT_LIMIT_DIE_ON_UNHANDLED_EXCEPTION
                | JOB_OBJECT_LIMIT_PROCESS_MEMORY
                | JOB_OBJECT_LIMIT_ACTIVE_PROCESS;
            limits.BasicLimitInformation.ActiveProcessLimit = 1;
            limits.ProcessMemoryLimit = memory;
            // SAFETY: an open job and the structure this class of information takes, of the size given, alive for the call.
            unsafe {
                SetInformationJobObject(
                    HANDLE(job.0.as_raw_handle()),
                    JobObjectExtendedLimitInformation,
                    (&raw const limits).cast::<c_void>(),
                    size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
                )
            }?;
            // SAFETY: an open job and the child's open process handle, for the call.
            unsafe { AssignProcessToJobObject(HANDLE(job.0.as_raw_handle()), HANDLE(child.as_raw_handle()))? };
            Ok(job)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The worker, in a test: the test binary is started by [`command`] for this one test with [`TEST_ENV`] set, and is the worker (it reads, answers and
    /// ends the process, or, told `hang`, never answers); run as one of the tests it is nothing.
    #[test]
    fn worker_entry() {
        // On a Mac a test worker that says an answer of its own is locked first, as the real one is (the modes of `mac_tests` choose their own lock).
        #[cfg(target_os = "macos")]
        if std::env::var(TEST_ENV).is_ok_and(|mode| super::mac_tests::locks_first(&mode)) && !(limits() && lockdown()) {
            std::process::exit(2);
        }
        match std::env::var(TEST_ENV).as_deref() {
            Ok("hang") => {
                // A locked worker may not sleep (the call a sleep makes is not on the list) and a park that is refused returns at once: it waits on a lock
                // it holds itself, which is a wait the list allows.
                #[cfg(target_os = "macos")]
                super::mac_tests::wait_for_the_host();
                #[cfg(not(target_os = "macos"))]
                loop {
                    thread::sleep(Duration::from_secs(60));
                }
            }
            // A worker that has been taken over and says a PDF's bytes of its own choosing.
            Ok("forge") => std::process::exit(say(SAME, b"%PDF-1.4 forged")),
            // A worker that says what the system gave it to hold it (Linux): its signal at its parent's end, and its limit of address space.
            #[cfg(target_os = "linux")]
            Ok("linux") => {
                assert!(start(&mut io::stdin().lock()).is_some(), "a header the host wrote");
                let mut signal: libc::c_int = -1;
                // SAFETY: `prctl` with `PR_GET_PDEATHSIG` writes one int to the pointer given.
                #[allow(unsafe_code)]
                let _ = unsafe { libc::prctl(libc::PR_GET_PDEATHSIG, &raw mut signal as libc::c_ulong, 0, 0, 0) };
                let mut space = libc::rlimit { rlim_cur: 0, rlim_max: 0 };
                // SAFETY: `getrlimit` writes the one `rlimit` it is given.
                #[allow(unsafe_code)]
                let _ = unsafe { libc::getrlimit(libc::RLIMIT_AS, &mut space) };
                let mut forks = libc::rlimit { rlim_cur: u64::MAX, rlim_max: u64::MAX };
                // SAFETY: `getrlimit` writes the one `rlimit` it is given.
                #[allow(unsafe_code)]
                let _ = unsafe { libc::getrlimit(libc::RLIMIT_NPROC, &mut forks) };
                // SAFETY: `prctl` with `PR_GET_NO_NEW_PRIVS` takes only integers and gives the flag.
                #[allow(unsafe_code)]
                let no_new_privs = unsafe { libc::prctl(libc::PR_GET_NO_NEW_PRIVS, 0, 0, 0, 0) };
                std::process::exit(say(
                    TEXT,
                    format!("{signal} {} {} {no_new_privs} {} {}", space.rlim_cur, space.rlim_max, forks.rlim_cur, forks.rlim_max).as_bytes(),
                ))
            }
            // A worker that has been taken over and says what it read under the person's rights as the text of a page.
            Ok("forge-text") => std::process::exit(say(TEXT, forged().as_bytes())),
            // A worker that says text that is not words.
            Ok("forge-bytes") => std::process::exit(say(TEXT, b"words \xff\xfe not words")),
            // A worker (Windows) that asks the system for committed memory of its own, outside the allocator: a small amount and one well past the job's limit.
            #[cfg(windows)]
            Ok("commit") => {
                use windows::Win32::System::Memory::{MEM_COMMIT, MEM_RELEASE, MEM_RESERVE, PAGE_READWRITE, VirtualAlloc, VirtualFree};
                let commit = |bytes: usize| {
                    // SAFETY: a fresh allocation of the size asked, which is released at once if it was given.
                    #[allow(unsafe_code)]
                    unsafe {
                        let at = VirtualAlloc(None, bytes, MEM_COMMIT | MEM_RESERVE, PAGE_READWRITE);
                        if !at.is_null() {
                            let _ = VirtualFree(at, 0, MEM_RELEASE);
                        }
                        !at.is_null()
                    }
                };
                let (small, large) = (commit(32 << 20), commit(HEAP * 8));
                std::process::exit(say(TEXT, format!("{small} {large}").as_bytes()))
            }
            #[cfg(target_os = "macos")]
            Ok(mode) if super::mac_tests::is_mac_mode(mode) => super::mac_tests::worker(mode),
            // A worker that says the names of the variables of its environment.
            Ok("env") => {
                let names: Vec<String> = std::env::vars_os().map(|(name, _)| name.to_string_lossy().into_owned()).collect();
                std::process::exit(say(TEXT, names.join("\n").as_bytes()))
            }
            Ok(_) => std::process::exit(work()),
            Err(_) => {}
        }
    }

    pub(super) const PDF: &[u8] = b"%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>\nendobj\n4 0 obj\n<< /Length 38 >>\nstream\nBT /F1 12 Tf 20 100 Td (hello) Tj ET\nendstream\nendobj\n5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n";

    #[test]
    fn a_file_is_read_in_a_worker_and_what_comes_back_is_what_reading_it_here_makes() {
        let ran = run(Kind::Pdf, PDF, &|| false);
        let here = super::super::prepare_here(Kind::Pdf, PDF, &|| false);
        assert_eq!(ran.ended, Ended::Made(here));
        assert!(ran.sent, "the worker was given the file");
        assert!(ran.peak > 0 && ran.peak < HEAP, "{}", ran.peak);
    }

    #[test]
    fn the_answer_is_found_after_whatever_a_test_program_says_first_and_only_when_it_is_whole() {
        let mut said = b"running 1 test\n".to_vec();
        said.extend_from_slice(MAGIC);
        said.push(TEXT);
        said.extend_from_slice(&7u64.to_le_bytes());
        said.extend_from_slice(&2u64.to_le_bytes());
        said.extend_from_slice(b"ok");
        assert_eq!(answer(&said, (Kind::Pdf, b"")), Some((7, Prepared::Text(b"ok".to_vec()))));
        said.push(b'!');
        assert_eq!(answer(&said, (Kind::Pdf, b"")), None, "something after it");
        said.truncate(said.len() - 3);
        assert_eq!(answer(&said, (Kind::Pdf, b"")), None, "cut short");
        assert_eq!(answer(b"test result: ok", (Kind::Pdf, b"")), None);
    }

    #[test]
    fn a_worker_is_ended_when_the_person_says_stop_and_when_it_runs_past_its_time() {
        // A worker takes longer than a tick to start, so the stop is said before it has answered.
        let started = Instant::now();
        assert_eq!(run(Kind::Pdf, PDF, &|| true).ended, Ended::Stopped);
        // A ceiling that matters only on failure (a loaded host is several times slower); the outcome asserted around it is the proof.
        assert!(started.elapsed() < Duration::from_secs(45), "{:?}", started.elapsed());
        // A worker that never answers is ended by the host at its time, and not waited for.
        let started = Instant::now();
        let ran = run_with(Kind::Pdf, PDF, &|| false, Duration::from_millis(400), "hang");
        assert_eq!(ran.ended, Ended::TimedOut);
        // A ceiling that matters only on failure (a loaded host is several times slower); the outcome asserted around it is the proof.
        assert!(started.elapsed() < Duration::from_secs(45), "{:?}", started.elapsed());
        assert_eq!(run(Kind::Pdf, &vec![0u8; MAX_INPUT + 1], &|| false).ended, Ended::TooBig);
    }

    #[test]
    fn a_third_worker_waits_for_a_place_and_gives_up_when_the_person_says_stop() {
        let first = Slot::take(&|| false).expect("a place");
        let second = Slot::take(&|| false).expect("a place");
        let started = Instant::now();
        assert!(Slot::take(&|| started.elapsed() > Duration::from_millis(100)).is_none());
        drop(first);
        assert!(Slot::take(&|| false).is_some(), "a place is given back");
        drop(second);
    }

    #[test]
    fn the_worker_starts_with_an_empty_environment_but_for_what_it_is_told_and_windows_needs() {
        let ran = run_with(Kind::Pdf, PDF, &|| false, HARD_TIME, "env");
        let Ended::Made(Prepared::Text(said)) = ran.ended else { panic!("{:?}", ran.ended) };
        let said = String::from_utf8(said).expect("names");
        let names: Vec<&str> = said.lines().collect();
        // The test binary is told what it is by one variable of its own; Windows also keeps `SystemRoot`.
        // (A Mac's CoreFoundation sets `__CF_USER_TEXT_ENCODING` in any program that links it, as the program starts; it is the system's, not the host's.)
        let allowed: &[&str] = if cfg!(windows) {
            &[TEST_ENV, "SystemRoot"]
        } else if cfg!(target_os = "macos") {
            &[TEST_ENV, "__CF_USER_TEXT_ENCODING"]
        } else {
            &[TEST_ENV]
        };
        assert!(names.iter().all(|name| allowed.contains(name)), "{names:?} held what the host's environment holds");
        assert!(std::env::var_os("PATH").is_some(), "this test has a host environment to leave out");
    }

    #[test]
    fn the_bytes_of_a_pdf_that_is_handed_out_are_the_hosts_own_and_never_the_workers() {
        // A worker that says a PDF's bytes is no answer, whatever it says.
        let ran = run_with(Kind::Pdf, PDF, &|| false, HARD_TIME, "forge");
        assert_eq!(ran.ended, Ended::Crashed, "{:?}", ran.ended);
        assert_eq!(answer(&frame(SAME, b"%PDF-1.4 forged"), (Kind::Pdf, PDF)), None);
        // A PDF the worker understood is the host's copy, from a verdict with no bytes in it; with bytes after it, it is no answer.
        assert_eq!(answer(&frame(ASIS, b""), (Kind::Pdf, PDF)), Some((0, Prepared::Same(PDF.to_vec()))));
        assert_eq!(answer(&frame(ASIS, b"%PDF-1.4 forged"), (Kind::Pdf, PDF)), None);
        // `ASIS` is a PDF's alone; an Office file's or a picture's bytes are what the worker made.
        assert_eq!(answer(&frame(ASIS, b""), (Kind::Docx, PDF)), None);
        assert_eq!(answer(&frame(SAME, b"made"), (Kind::Docx, PDF)), Some((0, Prepared::Same(b"made".to_vec()))));
        // And through a real worker, the PDF that comes back is the file.
        assert_eq!(run(Kind::Pdf, PDF, &|| false).ended, Ended::Made(Prepared::Same(PDF.to_vec())));
    }

    // What a worker that has read `~/.ssh` and an access token might say: a private key's block and a token.
    // Made up at run time from pieces, so that no secret-shaped text is in the source for a scanner to find.
    fn key() -> String {
        let (begin, end) = (["-----BEGIN", "OPENSSH", "PRIVATE KEY-----"].join(" "), ["-----END", "OPENSSH", "PRIVATE KEY-----"].join(" "));
        format!("{begin}\nb3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQAAAAAAAAABAAAAMwAAAAtzc2gtZWQyNTUxOQAAACD\n{end}")
    }
    fn token() -> String {
        ["ghp", "abcdefghijklmnopqrstuvwxyz0123456789"].join("_")
    }
    // A secret that only `detect::mask` finds: a random string under what says it is one, too short (20) for `redact`'s run of 32.
    fn word() -> String {
        ["password", ": ", "q7Rk2mXz9PvL4wNc8HdT"].concat()
    }
    fn forged() -> String {
        format!("page one\n{}\ntoken {} end\n{}", key(), token(), word())
    }

    #[test]
    fn the_host_masks_what_the_worker_says_and_never_takes_it_as_masked() {
        assert!(forged().contains(&key()) && forged().contains(&token()));
        // The pin is not vacuous: the host's other masker (`redact`, which it must not use alone) leaves this one, and the worker's masker (`detect`) finds it.
        assert!(crate::redact::mask(&forged()).contains("q7Rk2mXz9PvL4wNc8HdT"), "redact alone does not find the secret that pins the one masker");
        assert!(!super::super::mask_text(&forged()).contains("q7Rk2mXz9PvL4wNc8HdT"), "the one masker finds it");
        // A worker that was taken over and says secrets as a page's text: through a real worker, and as an answer read by itself, for each kind of file.
        let ran = run_with(Kind::Pdf, PDF, &|| false, HARD_TIME, "forge-text");
        let Ended::Made(Prepared::Text(said)) = ran.ended else { panic!("{:?}", ran.ended) };
        let said = String::from_utf8(said).expect("words");
        assert_eq!(said, super::super::mask_text(&forged()), "the host's text is the one masker's");
        assert!(!said.contains("PRIVATE KEY-----\nb3") && !said.contains(&token()) && !said.contains("b3BlbnNz"), "a secret left the host: {said}");
        assert!(!said.contains("q7Rk2mXz9PvL4wNc8HdT"), "a secret only the worker's masker finds left the host: {said}");
        assert!(said.contains("page one") && said.contains("end"), "the rest of the text is kept: {said}");
        let Some((_, Prepared::Text(said))) = answer(&frame(TEXT, forged().as_bytes()), (Kind::Pdf, b"")) else { panic!("no text") };
        let said = String::from_utf8(said).expect("words");
        assert!(!said.contains("b3BlbnNz") && !said.contains(&token()), "{said}");
        // What the host says is what the one masker makes of it (not a masker of the host's own), and what the worker masked is masked the same way again.
        let once = super::super::mask_text(&forged());
        assert_eq!(said, once);
        assert_eq!(super::super::mask_text(&once), once);
        // Only a PDF's pages are said as text: for an Office file the worker's words are in the file it made, so a text for one is no answer.
        for kind in [Kind::Docx, Kind::Xlsx, Kind::Pptx] {
            assert_eq!(answer(&frame(TEXT, forged().as_bytes()), (kind, b"")), None, "{kind:?}");
        }
    }

    #[test]
    fn a_text_from_the_worker_that_is_not_words_is_no_answer() {
        assert_eq!(answer(&frame(TEXT, b"words \xff\xfe not words"), (Kind::Pdf, b"")), None);
        assert_eq!(run_with(Kind::Pdf, PDF, &|| false, HARD_TIME, "forge-bytes").ended, Ended::Crashed);
    }

    // A worker's answer as the worker says it, with a peak of 0.
    fn frame(tag: u8, body: &[u8]) -> Vec<u8> {
        let mut said = MAGIC.to_vec();
        said.push(tag);
        said.extend_from_slice(&0u64.to_le_bytes());
        said.extend_from_slice(&(body.len() as u64).to_le_bytes());
        said.extend_from_slice(body);
        said
    }

    #[cfg(windows)]
    #[test]
    fn a_worker_on_windows_cannot_commit_more_than_its_job_allows() {
        // The job's limit is on what a process commits whoever asks (the allocator or the system's own calls), so the worker's own count is not the only bound:
        // 32 MiB is given, and twice the limit is refused (a worker with no limit is given it, on a runner with the memory).
        // This process, in no job, first commits the same amount and releases it: a refusal below can then only be the job's, not a runner without the memory.
        {
            use windows::Win32::System::Memory::{MEM_COMMIT, MEM_RELEASE, MEM_RESERVE, PAGE_READWRITE, VirtualAlloc, VirtualFree};
            // SAFETY: a fresh allocation of the size asked, released before the call ends.
            #[allow(unsafe_code)]
            unsafe {
                let at = VirtualAlloc(None, HEAP * 8, MEM_COMMIT | MEM_RESERVE, PAGE_READWRITE);
                assert!(!at.is_null(), "this runner can commit what the worker is refused");
                let _ = VirtualFree(at, 0, MEM_RELEASE);
            }
        }
        let ran = run_with(Kind::Pdf, PDF, &|| false, HARD_TIME, "commit");
        let Ended::Made(Prepared::Text(said)) = ran.ended else { panic!("{:?}", ran.ended) };
        assert_eq!(String::from_utf8(said).expect("words"), "true false");
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn a_worker_on_linux_is_ended_with_its_parent_has_a_limit_on_its_address_space_gains_no_privileges_and_makes_no_process() {
        // The worker inherits this process's no-new-privileges, so a runner that already has it set would show the worker's flag whether or not the worker sets it:
        // it is off here, and what the worker says is the worker's own.
        // SAFETY: `prctl` with `PR_GET_NO_NEW_PRIVS` takes only integers and gives the flag.
        #[allow(unsafe_code)]
        let here = unsafe { libc::prctl(libc::PR_GET_NO_NEW_PRIVS, 0, 0, 0, 0) };
        // A runner that sets it for every job (a container or a sandbox) cannot show the worker's own flag: the test stands down there and runs where it is off.
        if here != 0 {
            eprintln!("skipped: this process has no-new-privileges set already, so a worker's flag would prove nothing");
            return;
        }
        let ran = run_with(Kind::Pdf, PDF, &|| false, HARD_TIME, "linux");
        let Ended::Made(Prepared::Text(said)) = ran.ended else { panic!("{:?}", ran.ended) };
        let said = String::from_utf8(said).expect("numbers");
        let numbers: Vec<u64> = said.split_whitespace().map(|number| number.parse().expect("a number")).collect();
        assert_eq!(numbers[0], libc::SIGKILL as u64, "ended with its parent");
        // A limit that is the program's own mapping and a few times the heap's cap: finite, and well under what a codec's gigabytes would take.
        assert!(numbers[1] == numbers[2] && numbers[1] < (16u64 << 30), "{numbers:?}");
        // No new privileges, set before the file was read; and a limit of no process, soft and hard (so it cannot be raised again).
        assert_eq!(numbers[3], 1, "no new privileges: {numbers:?}");
        assert_eq!((numbers[4], numbers[5]), (0, 0), "no process or thread of its own: {numbers:?}");
    }
}

// What a Mac's worker is held to: the reach of a locked worker, the host's gate and the profile's own lint.
#[cfg(all(test, target_os = "macos"))]
#[path = "isolate_mac_tests.rs"]
mod mac_tests;
