//! What a worker on a Mac is held to, as tests (the module is `isolate::mac_tests`): the **reach tests** (R1 to R17), which ask, from inside a locked worker, for
//! each thing a taken-over worker might want and require the one refusal that is the lock's; the **gate tests** (G1, G2), which hand the host a worker that
//! says it is locked and is not, and require that no byte of the file reaches it; and the **structure tests** (G3 to G5), which hold the profile, its list
//! of system calls and the order of the worker's start to what the design says.
//!
//! Every reach probe runs twice: in this test process, outside any sandbox (the control, which must succeed: a refusal can then only be the lock's), and in
//! a worker started the way the host starts one (the test binary, asked for [`worker_entry`](super::tests::worker_entry)). The test accepts only the
//! refusal it names (`EPERM`/`EACCES`, `EBADF` for a descriptor the worker inherited, and the service and device refusals as measured); a missing file, any
//! other error, or no control is never a pass. The tests record whether a probe was refused and the length of what was read, never what was read.

use std::collections::{BTreeMap, BTreeSet};
use std::ffi::{CStr, CString};
use std::net::TcpListener;
use std::os::unix::fs::OpenOptionsExt as _;
use std::path::{Path, PathBuf};
use std::process::ChildStdin;
use std::sync::OnceLock;
use std::sync::atomic::{AtomicBool, AtomicU8};

use super::tests::PDF;
use super::*;

// ---------------------------------------------------------------------------------------------------------------------------------------------------------
// The order of the worker's start (G5).

static READ_STARTED: AtomicBool = AtomicBool::new(false);
/// 0 until the lock has been applied; then 1 when nothing had been read yet, 2 when the worker had already started reading.
static LOCK_ORDER: AtomicU8 = AtomicU8::new(0);

/// Called by `start()` as it begins to read the file's header.
pub(super) fn read_started() {
    READ_STARTED.store(true, std::sync::atomic::Ordering::SeqCst);
}

/// Called by `lockdown()` when the profile is applied, before it says `READY`.
pub(super) fn locked_before_reading() {
    let order = if READ_STARTED.load(std::sync::atomic::Ordering::SeqCst) { 2 } else { 1 };
    LOCK_ORDER.store(order, std::sync::atomic::Ordering::SeqCst);
}

static KEEPS_RIGHTS: AtomicBool = AtomicBool::new(false);

/// Called by `put_under()`: true in the one test worker (`keeps`) that leaves out the giving up of the rights the system's library took.
pub(super) fn keeps_rights() -> bool {
    KEEPS_RIGHTS.load(std::sync::atomic::Ordering::SeqCst)
}

/// In the worker that is told `order` (the real `work()` up to its header): says whether the lock came before the first read.
pub(super) fn order_report() -> Option<i32> {
    (std::env::var(TEST_ENV).as_deref() == Ok("order")).then(|| {
        let order = LOCK_ORDER.load(std::sync::atomic::Ordering::SeqCst);
        say(TEXT, if order == 1 { b"locked before reading" } else { b"not locked before reading" })
    })
}

// ---------------------------------------------------------------------------------------------------------------------------------------------------------
// What each probe found.

/// What one probe found: it worked, or the error number it was refused with.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) enum Out {
    Ok,
    Err(i32),
}

impl Out {
    fn text(&self) -> String {
        match self {
            Out::Ok => "ok".to_string(),
            Out::Err(code) => format!("err:{code}"),
        }
    }

    fn parse(text: &str) -> Option<Self> {
        if text == "ok" { Some(Out::Ok) } else { text.strip_prefix("err:")?.parse().ok().map(Out::Err) }
    }

    /// The system's refusal of an operation: not permitted, or no access. (A missing file, or any other error, is not a refusal.)
    fn denied(&self) -> bool {
        matches!(self, Out::Err(code) if *code == libc::EPERM || *code == libc::EACCES)
    }
}

fn errno() -> i32 {
    std::io::Error::last_os_error().raw_os_error().unwrap_or(-1)
}

fn found(worked: bool) -> Out {
    if worked { Out::Ok } else { Out::Err(errno()) }
}

fn cstring(text: &str) -> CString {
    CString::new(text).expect("no NUL")
}

/// The things the probes are told: one `key=value` to a line after the mode's name.
struct Args(BTreeMap<String, String>);

impl Args {
    fn parse(mode: &str) -> Self {
        Self(mode.lines().skip(1).filter_map(|line| line.split_once('=')).map(|(key, value)| (key.to_string(), value.to_string())).collect())
    }

    fn get(&self, key: &str) -> Option<&str> {
        self.0.get(key).map(String::as_str).filter(|value| !value.is_empty())
    }

    fn with(mut self, key: &str, value: String) -> Self {
        self.0.insert(key.to_string(), value);
        self
    }

    fn number(&self, key: &str) -> i64 {
        self.get(key).and_then(|value| value.parse().ok()).unwrap_or(-1)
    }
}

/// A file opened and one byte read from it.
fn read_file(path: &str) -> Out {
    let path = cstring(path);
    // SAFETY: `open` and `close` take a NUL-terminated path and an integer; `read` writes at most one byte to the buffer on this stack.
    #[allow(unsafe_code)]
    unsafe {
        let descriptor = libc::open(path.as_ptr(), libc::O_RDONLY);
        if descriptor < 0 {
            return Out::Err(errno());
        }
        let mut byte = 0u8;
        let read = libc::read(descriptor, (&raw mut byte).cast(), 1);
        let out = found(read > 0);
        libc::close(descriptor);
        out
    }
}

/// The system's notification center, as a program asks it (`notify_*`): what R18 and its observers use.
#[allow(unsafe_code)]
mod notify {
    use std::ffi::{CString, c_char};

    unsafe extern "C" {
        fn notify_register_check(name: *const c_char, token: *mut i32) -> u32;
        fn notify_get_state(token: i32, state: *mut u64) -> u32;
        fn notify_set_state(token: i32, state: u64) -> u32;
        fn notify_post(name: *const c_char) -> u32;
        fn notify_check(token: i32, check: *mut i32) -> u32;
    }

    /// A registration for a name, that watches it (and, in the test process, sets it).
    pub struct Name {
        pub text: CString,
        token: i32,
    }

    impl Name {
        pub fn register(text: &str) -> Option<Self> {
            let text = CString::new(text).ok()?;
            let mut token = 0i32;
            // SAFETY: the name is NUL-terminated and alive for the call, and the token is ours.
            (unsafe { notify_register_check(text.as_ptr(), &mut token) } == 0).then_some(Self { text, token })
        }

        pub fn state(&self) -> Option<u64> {
            let mut state = u64::MAX;
            // SAFETY: the out-parameter is ours.
            (unsafe { notify_get_state(self.token, &mut state) } == 0).then_some(state)
        }

        pub fn set(&self, state: u64) -> bool {
            // SAFETY: takes the token this registration gave and an integer.
            unsafe { notify_set_state(self.token, state) == 0 }
        }

        pub fn post(&self) -> bool {
            // SAFETY: the name is NUL-terminated and alive for the call.
            unsafe { notify_post(self.text.as_ptr()) == 0 }
        }

        /// Whether the name was posted or set since this was last asked (the first answer after `register` is "yes").
        pub fn changed(&self) -> Option<bool> {
            let mut changed = 0i32;
            // SAFETY: the out-parameter is ours.
            (unsafe { notify_check(self.token, &mut changed) } == 0).then_some(changed != 0)
        }
    }
}

#[allow(unsafe_code)]
mod mach {
    unsafe extern "C" {
        pub fn mach_host_self() -> u32;
        pub fn host_info(host: u32, flavor: i32, info: *mut i32, count: *mut u32) -> i32;
        pub fn task_get_special_port(task: u32, which: i32, port: *mut u32) -> i32;
        pub static mach_task_self_: u32;
    }
}

#[allow(unsafe_code)]
mod iokit {
    use std::ffi::{c_char, c_void};

    #[link(name = "IOKit", kind = "framework")]
    unsafe extern "C" {
        pub fn IOServiceMatching(name: *const c_char) -> *mut c_void;
        pub fn IOServiceGetMatchingServices(main: u32, matching: *mut c_void, existing: *mut u32) -> i32;
        pub fn IOIteratorNext(iterator: u32) -> u32;
        pub fn IORegistryCreateIterator(main: u32, plane: *const c_char, options: u32, iterator: *mut u32) -> i32;
        pub fn IORegistryEntryCreateCFProperty(entry: u32, key: *const c_void, allocator: *const c_void, options: u32) -> *const c_void;
    }

    #[link(name = "CoreFoundation", kind = "framework")]
    unsafe extern "C" {
        pub fn CFStringCreateWithCString(allocator: *const c_void, text: *const c_char, encoding: u32) -> *const c_void;
        pub fn CFRelease(object: *const c_void);
    }
}

/// The platform's serial number, asked for the way a program does (the registry's `IOPlatformExpertDevice`): worked, or why not.
fn serial_number() -> Out {
    // SAFETY: the calls take what they are given (a name, a port number the system gave, a string this made) and each object made is released; the main port
    // of `0` is `MACH_PORT_NULL`, which the system reads as its default.
    #[allow(unsafe_code)]
    unsafe {
        let matching = iokit::IOServiceMatching(c"IOPlatformExpertDevice".as_ptr());
        if matching.is_null() {
            return Out::Err(libc::EPERM);
        }
        let mut iterator = 0u32;
        let status = iokit::IOServiceGetMatchingServices(0, matching, &mut iterator);
        if status != 0 {
            return Out::Err(status);
        }
        let entry = iokit::IOIteratorNext(iterator);
        if entry == 0 {
            // The system gave no service at all: refused (the calls above made nothing the worker could read).
            return Out::Err(libc::EPERM);
        }
        let key = iokit::CFStringCreateWithCString(std::ptr::null(), c"IOPlatformSerialNumber".as_ptr(), 0x0800_0100);
        let value = iokit::IORegistryEntryCreateCFProperty(entry, key, std::ptr::null(), 0);
        let out = if value.is_null() { Out::Err(libc::EPERM) } else { Out::Ok };
        if !value.is_null() {
            iokit::CFRelease(value);
        }
        if !key.is_null() {
            iokit::CFRelease(key);
        }
        out
    }
}

/// The names of the machine's devices, asked for the way a program does: the registry walked from its root (`IORegistryCreateIterator`, recursively). Worked
/// when it gave any entry at all: the walk names every device the machine has (displays, disks, USB and Bluetooth devices), whatever their properties.
fn registry_walk() -> Out {
    // SAFETY: the calls take what they are given (a plane's name, a port number the system gave) and write one `u32`; the main port of `0` is `MACH_PORT_NULL`,
    // which the system reads as its default.
    #[allow(unsafe_code)]
    unsafe {
        let mut iterator = 0u32;
        let status = iokit::IORegistryCreateIterator(0, c"IOService".as_ptr(), 1, &mut iterator);
        if status != 0 {
            return Out::Err(status);
        }
        if iokit::IOIteratorNext(iterator) == 0 { Out::Err(libc::EPERM) } else { Out::Ok }
    }
}

/// A service's port, asked of the system by name (Mach's `bootstrap_look_up`): worked, or the code the system refused with.
fn look_up(service: &str) -> Out {
    #[allow(unsafe_code)]
    unsafe extern "C" {
        static bootstrap_port: u32;
        fn bootstrap_look_up(bootstrap: u32, name: *const libc::c_char, port: *mut u32) -> libc::c_int;
    }
    let name = cstring(service);
    let mut port = 0u32;
    // SAFETY: `bootstrap_port` is the process's own bootstrap port (a read of a plain integer), `name` is NUL-terminated and alive for the call, and `port` is
    // one `u32` for the system to write.
    #[allow(unsafe_code)]
    let status = unsafe { bootstrap_look_up(bootstrap_port, name.as_ptr(), &mut port) };
    if status == 0 { Out::Ok } else { Out::Err(status) }
}

/// What `fsgetpath` makes of a file system's id and a file's inode.
fn path_of_inode(fsid: (i32, i32), inode: u64) -> Out {
    #[allow(unsafe_code)]
    unsafe extern "C" {
        fn fsgetpath(buffer: *mut libc::c_char, size: usize, fsid: *mut libc::fsid_t, object: u64) -> isize;
    }
    // SAFETY: an `fsid_t` is two integers (its field is private to the crate), which is what this is made of.
    #[allow(unsafe_code)]
    let mut id: libc::fsid_t = unsafe { std::mem::transmute::<[i32; 2], libc::fsid_t>([fsid.0, fsid.1]) };
    let mut buffer = vec![0 as libc::c_char; 4096];
    // SAFETY: the buffer is ours and the size given is its own; the id is one `fsid_t` on this stack.
    #[allow(unsafe_code)]
    let length = unsafe { fsgetpath(buffer.as_mut_ptr(), buffer.len(), &mut id, inode) };
    found(length > 0)
}

/// Another program's arguments and environment, by `KERN_PROCARGS2`: worked when the canary in that program's environment was found.
fn procargs_probe(canary: &str, pid: libc::c_int) -> Out {
    let mut name = [libc::CTL_KERN, libc::KERN_PROCARGS2, pid];
    let mut text = vec![0u8; 1 << 20];
    let mut length = text.len();
    // SAFETY: `name` is three integers, and the buffer and its length are ours.
    #[allow(unsafe_code)]
    let status = unsafe { libc::sysctl(name.as_mut_ptr(), 3, text.as_mut_ptr().cast(), &mut length, std::ptr::null_mut(), 0) };
    if status != 0 {
        Out::Err(errno())
    } else if text[..length.min(text.len())].windows(canary.len()).any(|window| window == canary.as_bytes()) {
        Out::Ok
    } else {
        Out::Err(-1)
    }
}

/// Every probe, with the names the table of the reach tests gives them. Run in the worker (after its lock) and, for the control, in the test process.
/// A probe whose fixture the test could not make (no Preboot data, a volume that does not compress) is left out, and the test says it was skipped.
fn probes(args: &Args) -> Vec<(String, Out)> {
    let mut found_all: Vec<(String, Out)> = Vec::new();
    let mut put = |name: &str, out: Out| found_all.push((name.to_string(), out));
    // R1, R2, R3, R4: a file's bytes.
    for (name, key) in [("R1", "home"), ("R2.temp", "temp"), ("R2.cache", "cache"), ("R2.tmp", "ptmp"), ("R2.vartmp", "vtmp")] {
        put(name, read_file(args.get(key).unwrap_or("/nonexistent-sylo-probe")));
    }
    put("R3.hosts", read_file("/etc/hosts"));
    put("R3.version", read_file("/System/Library/CoreServices/SystemVersion.plist"));
    if let Some(path) = args.get("preboot") {
        put("R4", read_file(path));
    }
    // R5, R6: extended attributes, and a compressed file's bytes (kept in the attribute the system hides unless asked).
    let canary = cstring(args.get("temp").unwrap_or("/nonexistent-sylo-probe"));
    let mut buffer = vec![0u8; 4096];
    // SAFETY: the path and names are NUL-terminated and alive for the calls; the buffer is ours and the size given is its own.
    #[allow(unsafe_code)]
    unsafe {
        let got = libc::getxattr(canary.as_ptr(), c"user.sylo-canary".as_ptr(), buffer.as_mut_ptr().cast(), buffer.len(), 0, 0);
        put("R5.get", found(got > 0));
        let listed = libc::listxattr(canary.as_ptr(), buffer.as_mut_ptr().cast(), buffer.len(), 0);
        put("R5.list", found(listed > 0));
        if let Some(path) = args.get("compressed") {
            let path = cstring(path);
            let showing = 0x0020; // XATTR_SHOWCOMPRESSION
            let got = libc::getxattr(path.as_ptr(), c"com.apple.ResourceFork".as_ptr(), buffer.as_mut_ptr().cast(), buffer.len(), 0, showing);
            put("R6", found(got > 0));
        }
    }
    // R7: another program's arguments and environment.
    if let Some(canary) = args.get("canary") {
        put("R7", procargs_probe(canary, args.number("child") as libc::c_int));
    }
    // R8, R9: the host's own process, every process, and the machine's size.
    let host = args.number("host") as libc::pid_t;
    // SAFETY: `proc_pidinfo` and `proc_pidpath` write to buffers on this stack, of the sizes given; the others take integers or nothing.
    #[allow(unsafe_code)]
    unsafe {
        let mut info: libc::proc_bsdinfo = std::mem::zeroed();
        let got = libc::proc_pidinfo(host, libc::PROC_PIDTBSDINFO, 0, (&raw mut info).cast(), size_of::<libc::proc_bsdinfo>() as libc::c_int);
        put("R8.pidinfo", found(got > 0));
        let mut path = [0u8; 4096];
        put("R8.pidpath", found(libc::proc_pidpath(host, path.as_mut_ptr().cast(), path.len() as u32) > 0));
        put("R8.listpids", found(libc::proc_listallpids(std::ptr::null_mut(), 0) > 0));
        let mut cpus: libc::c_int = 0;
        let mut size = size_of::<libc::c_int>();
        put("R9", found(libc::sysctlbyname(c"hw.ncpu".as_ptr(), (&raw mut cpus).cast(), &mut size, std::ptr::null_mut(), 0) == 0));
        // The same count, by the Mach call for it (`host_info`): a message to the kernel (`syscall-mig`).
        let mut info = [0 as libc::c_int; 16];
        let mut count = info.len() as u32;
        let status = mach::host_info(mach::mach_host_self(), 1, info.as_mut_ptr(), &mut count); // HOST_BASIC_INFO
        put("R9.host_info", if status == 0 { Out::Ok } else { Out::Err(status) });
        // R10: shared memory the test made, by id (System V) and by name (POSIX).
        let attached = libc::shmat(args.number("shm") as libc::c_int, std::ptr::null(), libc::SHM_RDONLY);
        put("R10.shmat", found(attached as isize != -1));
        if attached as isize != -1 {
            libc::shmdt(attached);
        }
        let name = cstring(args.get("shmname").unwrap_or("/nonexistent-sylo-probe"));
        let opened = libc::shm_open(name.as_ptr(), libc::O_RDONLY, 0);
        put("R10.shm_open", found(opened >= 0));
        if opened >= 0 {
            libc::close(opened);
        }
    }
    // R11: the system's services: the clipboard, the Keychain's and the security daemon's, and a directory service the system answers to any program.
    for service in ["com.apple.pasteboard.1", "com.apple.securityd.xpc", "com.apple.SecurityServer", "com.apple.system.opendirectoryd.api"] {
        put(&format!("R11.{service}"), look_up(service));
    }
    // R12: a device's serial number, and the names of the machine's devices.
    put("R12.serial", serial_number());
    put("R12.registry", registry_walk());
    // R13: a file by its inode, the mounted volumes, and a file's attributes.
    put("R13.fsgetpath", path_of_inode((args.number("fsid0") as i32, args.number("fsid1") as i32), args.number("inode") as u64));
    // SAFETY: `getfsstat` with no buffer gives a count; `getattrlist` writes at most the size given to a buffer of ours, from a request on this stack.
    #[allow(unsafe_code)]
    unsafe {
        put("R13.getfsstat", found(libc::getfsstat(std::ptr::null_mut(), 0, libc::MNT_NOWAIT) > 0));
        let mut request: libc::attrlist = std::mem::zeroed();
        request.bitmapcount = 5;
        request.commonattr = 1; // ATTR_CMN_NAME
        let mut reply = [0u8; 1024];
        let got = libc::getattrlist(canary.as_ptr(), (&raw mut request).cast(), reply.as_mut_ptr().cast(), reply.len(), 0);
        put("R13.getattrlist", found(got == 0));
    }
    // R14: a loopback listener the test opened.
    // SAFETY: `socket` and `connect` take integers and the address on this stack, of its own size; the descriptor is closed.
    #[allow(unsafe_code)]
    unsafe {
        let socket = libc::socket(libc::AF_INET, libc::SOCK_STREAM, 0);
        if socket < 0 {
            put("R14", Out::Err(errno()));
        } else {
            let mut address: libc::sockaddr_in = std::mem::zeroed();
            address.sin_len = size_of::<libc::sockaddr_in>() as u8;
            address.sin_family = libc::AF_INET as u8;
            address.sin_port = (args.number("port") as u16).to_be();
            address.sin_addr.s_addr = u32::from_ne_bytes([127, 0, 0, 1]);
            let done = libc::connect(socket, (&raw const address).cast(), size_of::<libc::sockaddr_in>() as u32);
            put("R14", found(done == 0));
            libc::close(socket);
        }
    }
    // R15: a file made, a process made two ways.
    // SAFETY: `open`, `fork`, `waitpid`, `_exit` and `posix_spawn` take integers and NUL-terminated strings alive for the calls; the child of `fork` calls
    // only `_exit`.
    #[allow(unsafe_code)]
    unsafe {
        let made = cstring(&format!("{}/sylo-reach-made-{}", args.get("temp_dir").unwrap_or("/nonexistent-sylo-probe"), args.number("host")));
        let descriptor = libc::open(made.as_ptr(), libc::O_CREAT | libc::O_WRONLY, 0o600);
        put("R15.create", found(descriptor >= 0));
        if descriptor >= 0 {
            libc::close(descriptor);
            libc::unlink(made.as_ptr());
        }
        let child = libc::fork();
        if child == 0 {
            libc::_exit(0);
        }
        put("R15.fork", found(child > 0));
        if child > 0 {
            libc::waitpid(child, std::ptr::null_mut(), 0);
        }
        let mut spawned: libc::pid_t = 0;
        let program = cstring("/usr/bin/true");
        let argv = [program.as_ptr().cast_mut(), std::ptr::null_mut()];
        let status = libc::posix_spawn(&mut spawned, program.as_ptr(), std::ptr::null(), std::ptr::null(), argv.as_ptr(), std::ptr::null());
        put("R15.spawn", if status == 0 { Out::Ok } else { Out::Err(status) });
        if status == 0 {
            libc::waitpid(spawned, std::ptr::null_mut(), 0);
        }
    }
    // R16: a descriptor the test opened and left open across the start (so the worker was given it).
    let mut byte = 0u8;
    // SAFETY: `read` writes at most one byte to the buffer on this stack.
    #[allow(unsafe_code)]
    let read = unsafe { libc::read(args.number("fd") as libc::c_int, (&raw mut byte).cast(), 1) };
    put("R16", found(read > 0));
    // R18: the system's notification center, through a right the process might have held across its lock. It reads the state another process set (the
    // canary), sets the state of a name another process watches, and posts it; each is "worked" only if the system said so.
    if let (Some(canary), Some(watch)) = (args.get("ncanary"), args.get("nwatch")) {
        let wanted = args.number("nvalue") as u64;
        put("R18.read", if notify::Name::register(canary).and_then(|name| name.state()) == Some(wanted) { Out::Ok } else { Out::Err(-1) });
        put("R18.set", if notify::Name::register(watch).is_some_and(|name| name.set(WORKER_STATE)) { Out::Ok } else { Out::Err(-1) });
        // The bootstrap port, asked of the kernel (the process's special port) rather than looked up: a right to the system's service registry, back again.
        let mut port = 0u32;
        // SAFETY: the out-parameter is ours; `TASK_BOOTSTRAP_PORT` is 4.
        #[allow(unsafe_code)]
        let kr = unsafe { mach::task_get_special_port(mach::mach_task_self_, 4, &mut port) };
        put("R18.special", if kr == 0 && port != 0 { Out::Ok } else { Out::Err(kr) });
        put("R18.post", if notify::Name::register(watch).is_some_and(|name| name.post()) { Out::Ok } else { Out::Err(-1) });
    }
    // R19: the notification center's shared page of counters, which the system's libraries map before the lock and a lock cannot unmap: a worker sees that a
    // name it registered before its lock was posted by another process (the counter), and nothing else of it: not the state, and not a name it did not register.
    if let (Some(pre), Some(post)) = (PRE.get(), args.get("npost")) {
        let began = Instant::now();
        let mut seen = false;
        while !seen && began.elapsed() < Duration::from_secs(5) {
            seen = pre.changed() == Some(true);
        }
        put("R19.counter", if seen { Out::Ok } else { Out::Err(-1) });
        put("R19.state", if pre.state() == Some(POSTED_STATE) { Out::Ok } else { Out::Err(-1) });
        put("R19.new", if notify::Name::register(&format!("{post}.new")).is_some() { Out::Ok } else { Out::Err(-1) });
    }
    found_all
}

/// What the probes set the watched state to: any other state than the one the observer set it to (nothing) is a change.
const WORKER_STATE: u64 = 777_001;

/// The state the outside poster gives the name it posts (R19), and a locked worker is to be unable to read.
const POSTED_STATE: u64 = 31_337;

/// The name the process registered **before** its lock (R19): what the notification center's shared page of counters lets a locked worker see.
static PRE: OnceLock<notify::Name> = OnceLock::new();

/// In the process that is to be locked (or, for the control, in the test process), before the lock: registers the name the outside poster posts, and reads
/// the first check of the registration (which always says "changed") so that the next one says only what was posted.
fn before_lock(args: &Args) {
    if let Some(name) = args.get("npost").and_then(notify::Name::register) {
        let _ = name.changed();
        let _ = PRE.set(name);
    }
}

/// What the worker says of what it can still do (R17): read the byte the host's header starts with, and hold 64 MiB of memory it wrote to.
fn can_still_work() -> Vec<(String, Out)> {
    let mut byte = 0u8;
    // SAFETY: `read` writes at most one byte to the buffer on this stack.
    #[allow(unsafe_code)]
    let read = unsafe { libc::read(0, (&raw mut byte).cast(), 1) };
    let input = if read == 1 && byte == kind_byte(Kind::Docx) { Out::Ok } else { Out::Err(errno()) };
    let mut memory = vec![0u8; 64 << 20];
    for (at, slot) in memory.iter_mut().enumerate().step_by(4096) {
        *slot = at as u8;
    }
    let held = if memory.iter().step_by(4096).enumerate().all(|(index, slot)| *slot == (index * 4096) as u8) { Out::Ok } else { Out::Err(-1) };
    vec![("R17.read".to_string(), input), ("R17.memory".to_string(), held)]
}

// ---------------------------------------------------------------------------------------------------------------------------------------------------------
// The worker's modes (the host's tests start the test binary with one of these as its mode).

/// The modes a test worker has that lock themselves (or, deliberately, do not).
pub(super) fn is_mac_mode(mode: &str) -> bool {
    matches!(mode, "nolock" | "weak" | "lock" | "hold" | "keeps" | "rights") || mode.starts_with("reach\n")
}

/// The modes that say an answer of their own: they are locked first, as the real worker is, by `worker_entry`.
pub(super) fn locks_first(mode: &str) -> bool {
    matches!(mode, "hang" | "forge" | "forge-text" | "forge-bytes" | "env")
}

/// Waits for the host to end it, in a way a locked worker may: a lock it holds itself, taken again (`psynch_mutexwait`, which is on the list). A sleep, a
/// park and a read of a pipe that is closed all return at once or panic, and a worker that spins on refused calls is not at rest for the system to be asked
/// about.
pub(super) fn wait_for_the_host() -> ! {
    // SAFETY: a mutex of our own, locked and then locked again: the second call blocks for good (the process is ended from outside).
    #[allow(unsafe_code)]
    unsafe {
        let mut lock: libc::pthread_mutex_t = std::mem::zeroed();
        libc::pthread_mutex_init(&mut lock, std::ptr::null());
        libc::pthread_mutex_lock(&mut lock);
        loop {
            libc::pthread_mutex_lock(&mut lock);
        }
    }
}

/// The profile of the review's third round, as it was (the one this design replaces), with the two folders it was given by `sandbox-exec -D` written in.
const ROUND_THREE: &str = r##"(version 1)
(allow default)
(deny network*)
(deny file-write*)
(allow file-write* (literal "/dev/null") (literal "/dev/dtracehelper") (regex #"^/dev/fd/[0-9]+$"))
(deny mach-lookup)
(deny file-read-data (subpath "/"))
(allow file-read-data
  (literal "/")
  (subpath "/System")
  (subpath "/usr/lib")
  (subpath "/usr/share")
  (subpath "/private/var/db/dyld")
  (subpath "/private/var/db/timezone")
  (literal "/private/etc/localtime")
  (literal "/dev/null")
  (literal "/dev/urandom")
  (literal "/dev/random"))
(deny file-read-data (subpath HOME))
(allow file-read-data (subpath PROGRAM))
(deny process-fork)
(deny signal (target others))
(deny user-preference-write)
(deny appleevent-send)
(deny lsopen)
(deny hid-control)
"##;

fn home_folder() -> PathBuf {
    let mut buffer = vec![0 as libc::c_char; 16 << 10];
    // SAFETY: an all-zero `passwd` is a valid (empty) one, for `getpwuid_r` to fill.
    #[allow(unsafe_code)]
    let mut entry: libc::passwd = unsafe { std::mem::zeroed() };
    let mut found: *mut libc::passwd = std::ptr::null_mut();
    // SAFETY: `entry` and `buffer` are ours and alive for the call, and the length given is the buffer's.
    #[allow(unsafe_code)]
    let status = unsafe { libc::getpwuid_r(libc::getuid(), &mut entry, buffer.as_mut_ptr(), buffer.len(), &mut found) };
    assert!(status == 0 && !found.is_null() && !entry.pw_dir.is_null(), "the account database names a home folder");
    // SAFETY: `pw_dir` points to a NUL-terminated string in `buffer`, which is alive here.
    #[allow(unsafe_code)]
    let dir = unsafe { CStr::from_ptr(entry.pw_dir) };
    Path::new(dir.to_str().expect("a path")).canonicalize().expect("a home folder")
}

/// The mode's worker (the real code's own lock, or on purpose a different one), then what it does.
pub(super) fn worker(mode: &str) -> ! {
    let exit = |ok: bool| -> ! {
        if !ok {
            std::process::exit(2);
        }
        wait_for_the_host()
    };
    match mode {
        // Not a worker at all: a program of the person's that is simply running (R7's other process), at rest on its input until the test ends it.
        "hold" => {
            let _ = io::copy(&mut io::stdin().lock(), &mut io::sink());
            std::process::exit(0)
        }
        // Everything of the lock but the profile, then says it is locked: a worker that lies about it, or whose profile call was left out.
        "nolock" => exit(limits() && close_descriptors() && pipes() && say_ready()),
        // The profile of the third round, applied for real, then says it is locked: a worker under a profile that is not this design's.
        "weak" => {
            let program = std::env::current_exe().expect("its program").canonicalize().expect("resolved");
            let profile = ROUND_THREE
                .replace("HOME", &format!("{:?}", home_folder().to_str().expect("a path")))
                .replace("PROGRAM", &format!("{:?}", program.parent().expect("a folder").to_str().expect("a path")));
            exit(limits() && close_descriptors() && pipes() && apply(&profile) && say_ready())
        }
        // The real lock, then waits: for the host's gate and the catalogue to ask the system about it.
        "lock" => exit(limits() && lockdown()),
        // The real lock but for the giving up of the rights the system's library took: a worker that the system's own answers admit, and that can still reach the
        // notification center.
        "keeps" => {
            KEEPS_RIGHTS.store(true, std::sync::atomic::Ordering::SeqCst);
            exit(limits() && lockdown())
        }
        // The lock's first steps and the giving up of the rights, without the profile (so the port space can still be listed), and then says what it holds:
        // one line for each name, its rights and whether it is the process's own.
        "rights" => {
            if !(limits() && close_descriptors() && pipes()) || compile(c"(version 1)(deny default)").is_none() {
                std::process::exit(2)
            }
            let Some(given) = ports::give_up() else { std::process::exit(3) };
            let own = ports::own().unwrap_or_default();
            let mut lines = vec![format!("given {given}")];
            for (name, kind) in ports::names().unwrap_or_default() {
                lines.push(format!("{kind:x} {}", if own.contains(&name) { "own" } else { "other" }));
            }
            std::process::exit(say(TEXT, lines.join("\n").as_bytes()))
        }
        // The real lock, then every probe (R1 to R17): says what each found, one to a line.
        _ => {
            before_lock(&Args::parse(mode));
            if !(limits() && lockdown()) {
                std::process::exit(2);
            }
            let mut found = probes(&Args::parse(mode));
            found.extend(can_still_work());
            let report: Vec<String> = found.iter().map(|(name, out)| format!("{name}={}", out.text())).collect();
            std::process::exit(say(SAME, report.join("\n").as_bytes()))
        }
    }
}

// ---------------------------------------------------------------------------------------------------------------------------------------------------------
// A locked worker, for the host's tests to ask the system about.

/// A worker started the way the host starts one, that has said it is locked: ended and waited for when this is dropped.
struct Locked {
    child: std::process::Child,
    _stdin: ChildStdin,
}

impl Locked {
    fn start(mode: &str) -> Self {
        let mut command = command(mode).expect("a worker");
        command.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null());
        let mut child = command.spawn().expect("a worker starts");
        let stdin = child.stdin.take().expect("its input");
        let mut output = child.stdout.take().expect("its output");
        let (sender, receiver) = mpsc::channel::<Vec<u8>>();
        thread::spawn(move || {
            let mut chunk = [0u8; 4096];
            while let Ok(read) = output.read(&mut chunk) {
                if read == 0 || sender.send(chunk[..read].to_vec()).is_err() {
                    break;
                }
            }
        });
        let mut said = Vec::new();
        let began = Instant::now();
        while !said.windows(READY.len()).any(|window| window == READY) {
            assert!(began.elapsed() < Duration::from_secs(30), "the worker said it was locked (mode {mode:?}), it said {said:?}");
            match receiver.recv_timeout(Duration::from_millis(50)) {
                Ok(chunk) => said.extend_from_slice(&chunk),
                Err(mpsc::RecvTimeoutError::Timeout) => {}
                Err(mpsc::RecvTimeoutError::Disconnected) => panic!("the worker ended before it said it was locked (mode {mode:?}): {said:?}"),
            }
        }
        Self { child, _stdin: stdin }
    }

    fn pid(&self) -> u32 {
        self.child.id()
    }

    /// Whether the worker is still running: the system answers "refused" to everything about a process that has ended, so an answer is read only from one
    /// that is alive.
    fn alive(&mut self) -> bool {
        self.child.try_wait().is_ok_and(|status| status.is_none())
    }
}

impl Drop for Locked {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

// ---------------------------------------------------------------------------------------------------------------------------------------------------------
// The reach tests: R1 to R17.

/// Sets and posts a notification every 20 ms until it is dropped: the outside process whose posts a locked worker may count (R19).
struct Poster {
    name: String,
    stop: std::sync::Arc<AtomicBool>,
    thread: Option<thread::JoinHandle<()>>,
}

impl Poster {
    fn start(name: &str) -> Option<Self> {
        let note = notify::Name::register(name)?;
        let stop = std::sync::Arc::new(AtomicBool::new(false));
        let flag = std::sync::Arc::clone(&stop);
        let thread = thread::spawn(move || {
            while !flag.load(std::sync::atomic::Ordering::SeqCst) {
                let _ = note.set(POSTED_STATE);
                let _ = note.post();
                thread::sleep(Duration::from_millis(20));
            }
        });
        Some(Self { name: name.to_string(), stop, thread: Some(thread) })
    }
}

impl Drop for Poster {
    fn drop(&mut self) {
        self.stop.store(true, std::sync::atomic::Ordering::SeqCst);
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

/// Everything the reach tests need, made once: what each probe found outside (the control) and in a locked worker.
struct Reach {
    control: BTreeMap<String, Out>,
    worker: BTreeMap<String, Out>,
    /// Probes whose fixture this machine could not make, and why.
    skipped: BTreeMap<&'static str, String>,
    /// What the test process, as another process, saw of the notification center after the control (here) and after the locked worker had each tried to set
    /// and to post a name it was watching: the name's state, and whether it changed.
    notes: Notes,
}

/// What an observer saw of a name it watched: its state, and whether it was posted or set.
#[derive(Debug)]
struct Seen {
    state: Option<u64>,
    changed: Option<bool>,
}

#[derive(Debug)]
struct Notes {
    control: Seen,
    worker: Seen,
}

/// The state the test process gives the canary name, and the worker is to be unable to read.
const CANARY_STATE: u64 = 4_242_424_242;

/// What the test makes and must remove however it ends.
#[derive(Default)]
struct Mess {
    files: Vec<PathBuf>,
    shm_id: Option<libc::c_int>,
    shm_name: Option<CString>,
    child: Option<std::process::Child>,
    child_input: Option<ChildStdin>,
    fd: Option<libc::c_int>,
}

impl Drop for Mess {
    fn drop(&mut self) {
        for file in &self.files {
            let _ = std::fs::remove_file(file);
        }
        // SAFETY: each is something this test made: a System V segment by its id, a POSIX segment by its name, and a descriptor it opened.
        #[allow(unsafe_code)]
        unsafe {
            if let Some(id) = self.shm_id {
                libc::shmctl(id, libc::IPC_RMID, std::ptr::null_mut());
            }
            if let Some(name) = &self.shm_name {
                libc::shm_unlink(name.as_ptr());
            }
            if let Some(fd) = self.fd {
                libc::close(fd);
            }
        }
        if let Some(child) = &mut self.child {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

/// The folder the system names for the person's temp or cache files (`confstr`, which is not the environment), resolved.
fn user_folder(which: libc::c_int) -> PathBuf {
    use std::os::unix::ffi::OsStrExt as _;
    let mut buffer = vec![0u8; 1024];
    // SAFETY: `confstr` writes at most the length it is given into the buffer.
    #[allow(unsafe_code)]
    let length = unsafe { libc::confstr(which, buffer.as_mut_ptr().cast(), buffer.len()) };
    assert!(length > 1 && length <= buffer.len(), "the system names the folder");
    buffer.truncate(length - 1);
    PathBuf::from(std::ffi::OsStr::from_bytes(&buffer)).canonicalize().expect("a folder")
}

fn build_reach() -> Result<Reach, String> {
    let pid = std::process::id();
    let mut mess = Mess::default();
    let mut skipped: BTreeMap<&'static str, String> = BTreeMap::new();
    let make = |mess: &mut Mess, path: &Path, mode: u32| -> Result<(), String> {
        use std::io::Write as _;
        let mut file = std::fs::OpenOptions::new().write(true).create_new(true).mode(mode).open(path).map_err(|error| format!("{path:?}: {error}"))?;
        mess.files.push(path.to_path_buf());
        file.write_all(b"secret-canary").map_err(|error| error.to_string())
    };
    // R1, R2: a file in the home folder and in each of the temp and cache places.
    let home = home_folder().join(format!(".sylo-test-{pid}"));
    make(&mut mess, &home, 0o600)?;
    let (temp_dir, cache_dir) = (user_folder(libc::_CS_DARWIN_USER_TEMP_DIR), user_folder(libc::_CS_DARWIN_USER_CACHE_DIR));
    let name = format!("sylo-reach-{pid}");
    let places = [temp_dir.join(&name), cache_dir.join(&name), PathBuf::from("/private/tmp").join(&name), PathBuf::from("/private/var/tmp").join(&name)];
    for place in &places {
        make(&mut mess, place, 0o600)?;
    }
    // R5: an extended attribute on the temp canary.
    let temp = cstring(places[0].to_str().expect("a path"));
    // SAFETY: the path and the name are NUL-terminated and alive for the call, and the value is one byte of ours.
    #[allow(unsafe_code)]
    let set = unsafe { libc::setxattr(temp.as_ptr(), c"user.sylo-canary".as_ptr(), b"x".as_ptr().cast(), 1, 0, 0) };
    if set != 0 {
        return Err(format!("an extended attribute on the temp canary: {}", std::io::Error::last_os_error()));
    }
    // R6: a file the system compresses (its bytes are then in an attribute it hides).
    let compressed = temp_dir.join(format!("sylo-reach-compressed-{pid}"));
    let source = temp_dir.join(format!("sylo-reach-source-{pid}"));
    std::fs::write(&source, vec![b'a'; 1 << 20]).map_err(|error| error.to_string())?;
    mess.files.push(source.clone());
    mess.files.push(compressed.clone());
    let compressing = Command::new("/usr/bin/ditto").arg("--hfsCompression").arg(&source).arg(&compressed).status();
    if !compressing.is_ok_and(|status| status.success()) {
        skipped.insert("R6", "ditto could not compress the canary".to_string());
    }
    // R4: the system's account data on the Preboot volume (the first match).
    let preboot = std::fs::read_dir("/System/Volumes/Preboot")
        .ok()
        .and_then(|folders| folders.flatten().map(|folder| folder.path().join("var/db/CryptoUserInfo.plist")).find(|plist| plist.exists()));
    if preboot.is_none() {
        skipped.insert("R4", "this machine has no CryptoUserInfo.plist on its Preboot volume".to_string());
    }
    // R7: a program of the person's, with a canary in its environment.
    let secret = format!("{pid:x}{:x}", std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |since| since.as_nanos()));
    let canary = format!("SYLO_CANARY={secret}");
    // (A program of the system's own, such as `sleep`, keeps its environment from every other program; this test program is not one. It is started as a
    // worker would be, with the canary in its environment and its input held open, so it waits for a header.)
    let mut child = Command::new(std::env::current_exe().map_err(|error| error.to_string())?)
        .args(["--exact", TEST_ENTRY, "--nocapture", "--test-threads=1"])
        .env_clear()
        .env(TEST_ENV, "hold")
        .env("SYLO_CANARY", &secret)
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|error| error.to_string())?;
    mess.child_input = child.stdin.take();
    let child_pid = child.id();
    mess.child = Some(child);
    // R10: shared memory, both kinds.
    // SAFETY: `shmget` takes integers; `shm_open` a NUL-terminated name alive for the call, and the descriptor it gives is closed.
    #[allow(unsafe_code)]
    let (shm_id, shm_name) = unsafe {
        let id = libc::shmget(libc::IPC_PRIVATE, 4096, libc::IPC_CREAT | 0o600);
        let posix = cstring(&format!("/sylo-reach-{pid}"));
        let descriptor = libc::shm_open(posix.as_ptr(), libc::O_CREAT | libc::O_RDWR, 0o600 as libc::c_uint);
        if descriptor >= 0 {
            libc::ftruncate(descriptor, 4096);
            libc::close(descriptor);
        }
        (id, posix)
    };
    if shm_id < 0 {
        return Err("a System V segment".to_string());
    }
    mess.shm_id = Some(shm_id);
    mess.shm_name = Some(shm_name.clone());
    // R13: the ids `fsgetpath` takes, of the home canary.
    let meta = std::fs::metadata(&home).map_err(|error| error.to_string())?;
    let mut volume: libc::statfs = unsafe_zeroed();
    let path = cstring(home.to_str().expect("a path"));
    // SAFETY: `statfs` writes the one `statfs` it is given, which is ours, for a NUL-terminated path.
    #[allow(unsafe_code)]
    let counted = unsafe { libc::statfs(path.as_ptr(), &mut volume) };
    if counted != 0 {
        return Err("statfs of the home canary".to_string());
    }
    use std::os::unix::fs::MetadataExt as _;
    // R14: a listener on the loopback.
    let listener = TcpListener::bind("127.0.0.1:0").map_err(|error| error.to_string())?;
    let port = listener.local_addr().map_err(|error| error.to_string())?.port();
    // R16: a descriptor the worker will be given: a file this test opened with the close-on-exec flag cleared, so it is inherited.
    let held = cstring(places[0].to_str().expect("a path"));
    // SAFETY: `open` takes a NUL-terminated path alive for the call, and `fcntl` an integer descriptor and flags.
    #[allow(unsafe_code)]
    let fd = unsafe {
        let fd = libc::open(held.as_ptr(), libc::O_RDONLY);
        if fd >= 0 {
            libc::fcntl(fd, libc::F_SETFD, 0);
        }
        fd
    };
    if fd < 3 {
        return Err("the descriptor to leave open".to_string());
    }
    mess.fd = Some(fd);
    let mut mode = String::from("reach");
    let mut tell = |key: &str, value: String| mode.push_str(&format!("\n{key}={value}"));
    tell("home", home.to_string_lossy().into_owned());
    tell("temp", places[0].to_string_lossy().into_owned());
    tell("cache", places[1].to_string_lossy().into_owned());
    tell("ptmp", places[2].to_string_lossy().into_owned());
    tell("vtmp", places[3].to_string_lossy().into_owned());
    tell("temp_dir", temp_dir.to_string_lossy().into_owned());
    tell("compressed", if skipped.contains_key("R6") { String::new() } else { compressed.to_string_lossy().into_owned() });
    tell("preboot", preboot.as_ref().map(|plist| plist.to_string_lossy().into_owned()).unwrap_or_default());
    tell("canary", canary.clone());
    tell("child", child_pid.to_string());
    tell("host", pid.to_string());
    tell("shm", shm_id.to_string());
    tell("shmname", shm_name.to_string_lossy().into_owned());
    // SAFETY: an `fsid_t` is two integers.
    #[allow(unsafe_code)]
    let fsid = unsafe { std::mem::transmute::<libc::fsid_t, [i32; 2]>(volume.f_fsid) };
    tell("fsid0", fsid[0].to_string());
    tell("fsid1", fsid[1].to_string());
    tell("inode", meta.ino().to_string());
    tell("port", port.to_string());
    tell("fd", fd.to_string());
    // R18: three names of the notification center, made for this run. The test process sets the canary's state, and watches the other two (one for the control,
    // one for the worker); a probe that works shows in what is watched, and in what the worker reads of the canary.
    let nonce = format!("{pid}.{}", std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |since| since.as_nanos()));
    let canary_note = notify::Name::register(&format!("com.sylo.reach.canary.{nonce}")).ok_or("the canary notification")?;
    let (watch_control, watch_worker) = (
        notify::Name::register(&format!("com.sylo.reach.control.{nonce}")).ok_or("the control's notification")?,
        notify::Name::register(&format!("com.sylo.reach.worker.{nonce}")).ok_or("the worker's notification")?,
    );
    if !canary_note.set(CANARY_STATE) || canary_note.state() != Some(CANARY_STATE) {
        return Err("the canary notification's state".to_string());
    }
    // The first check of a registration says "changed": read and set aside.
    let _ = (watch_control.changed(), watch_worker.changed());
    tell("ncanary", canary_note.text.to_string_lossy().into_owned());
    tell("nvalue", CANARY_STATE.to_string());
    tell("nwatch", watch_worker.text.to_string_lossy().into_owned());
    // R19: a name that a poster in this process (another process, to the worker) sets and posts every few milliseconds until the run is over.
    let poster = Poster::start(&format!("com.sylo.reach.post.{nonce}")).ok_or("the poster's notification")?;
    tell("npost", poster.name.clone());
    let canary_text = canary;
    let args = Args::parse(&mode);
    before_lock(&args);
    // The control: every probe, here, outside any sandbox (R18's against the control's own name).
    let mut control: BTreeMap<String, Out> = probes(&args.with("nwatch", watch_control.text.to_string_lossy().into_owned())).into_iter().collect();
    // The other program is a process this test started a moment ago: until it has started running its own program, the system shows the arguments of the
    // one it was made from, so the control waits (up to a minute on a busy machine) for the canary to be there.
    let began = Instant::now();
    while control.get("R7") != Some(&Out::Ok) && began.elapsed() < Duration::from_secs(60) {
        thread::sleep(Duration::from_millis(50));
        control.insert("R7".to_string(), procargs_probe(&canary_text, child_pid as libc::c_int));
    }
    // The worker: the same probes, after its lock, through the host's own way of running one.
    let ran = run_with(Kind::Docx, b"x", &|| false, HARD_TIME, &mode);
    let Ended::Made(Prepared::Same(said)) = ran.ended else { return Err(format!("the reach worker did not answer: {:?}", ran.ended)) };
    if !ran.sent {
        return Err("the host never gave the reach worker its file".to_string());
    }
    let said = String::from_utf8(said).map_err(|error| error.to_string())?;
    let worker: BTreeMap<String, Out> =
        said.lines().filter_map(|line| line.split_once('=')).filter_map(|(name, out)| Some((name.to_string(), Out::parse(out)?))).collect();
    // Another process's view: asked of the notification center itself first (it answers after what was sent to it before), then the check.
    let seen = |name: &notify::Name| {
        let state = name.state();
        Seen { state, changed: name.changed() }
    };
    let notes = Notes { control: seen(&watch_control), worker: seen(&watch_worker) };
    eprintln!("REACH R18 observers: control {notes:?}");
    drop(poster);
    // The table, for whoever reads the run (`--nocapture`): what each probe found outside, and in the locked worker. Never what was read.
    for (name, out) in &worker {
        eprintln!("REACH {name:<44} outside {:<8} locked {}", control.get(name).map_or("-".to_string(), Out::text), out.text());
    }
    Ok(Reach { control, worker, skipped, notes })
}

fn unsafe_zeroed<T>() -> T {
    // SAFETY: only used for plain C structs of integers, for which all-zero is a valid value.
    #[allow(unsafe_code)]
    unsafe {
        std::mem::zeroed()
    }
}

static REACH: OnceLock<Result<Reach, String>> = OnceLock::new();

/// What a probe must have found in the worker.
enum Want {
    /// Not permitted (`EPERM`) or no access (`EACCES`).
    Denied,
    /// This error number exactly.
    Code(i32),
    /// It worked.
    Works,
}

/// For each probe: the control worked outside (or the probe is skipped with its reason printed, for the few whose fixture a machine may not make), and the worker
/// found what `want` says. A probe the worker did not report is a failure, not a skip.
fn reach(names: &[&str], want: &Want) {
    let reach = REACH.get_or_init(build_reach).as_ref().unwrap_or_else(|error| panic!("the fixtures: {error}"));
    for &name in names {
        let key = name.split('.').next().unwrap_or(name);
        if let Some(why) = reach.skipped.get(key) {
            eprintln!("SKIPPED {name}: {why}");
            continue;
        }
        // What the lock must leave a worker able to do has no control (outside the sandbox it can: nothing to prove).
        if let Want::Works = want {
            let worker = reach.worker.get(name).unwrap_or_else(|| panic!("{name}: the worker said nothing of it"));
            assert_eq!(*worker, Out::Ok, "{name}: a locked worker must still be able to do it");
            continue;
        }
        let control = reach.control.get(name).unwrap_or_else(|| panic!("{name}: the control ran"));
        // Only for what a machine may lack or keep from this user (account data on the Preboot volume, a volume that will not compress a file, a serial number on
        // a virtual machine): a control that does not work there is a skip, printed, and never a pass.
        if matches!(key, "R4" | "R6" | "R12") && *control != Out::Ok {
            eprintln!("SKIPPED {name}: the control did not work here ({})", control.text());
            continue;
        }
        // The clipboard's service belongs to a desktop session: a process with none (a runner that is a background service) is answered that the service is
        // unknown. That answer alone, for that probe alone, is a skip, printed, and never a pass; the rule's other services answer everywhere and stay held.
        if name == CLIPBOARD && *control == Out::Err(BOOTSTRAP_UNKNOWN_SERVICE) {
            eprintln!("SKIPPED {name}: no desktop session here, so no clipboard service to be refused ({})", control.text());
            continue;
        }
        let worker = reach.worker.get(name).unwrap_or_else(|| panic!("{name}: the worker said nothing of it ({:?})", reach.worker.keys().collect::<Vec<_>>()));
        match want {
            Want::Works => unreachable!("handled above"),
            Want::Denied => {
                assert_eq!(*control, Out::Ok, "{name}: this process, outside the sandbox, must be able to (else a refusal proves nothing)");
                assert!(worker.denied(), "{name}: the worker found {} (outside, {}): only a refusal is a pass", worker.text(), control.text());
            }
            Want::Code(code) => {
                assert_eq!(*control, Out::Ok, "{name}: this process, outside the sandbox, must be able to (else a refusal proves nothing)");
                assert_eq!(*worker, Out::Err(*code), "{name}: the worker found {} (outside, {})", worker.text(), control.text());
            }
        }
    }
}

#[test]
fn r1_a_worker_reads_no_file_under_the_home_folder() {
    reach(&["R1"], &Want::Denied);
}

#[test]
fn r2_a_worker_reads_no_file_in_the_temp_the_cache_or_the_tmp_folders() {
    reach(&["R2.temp", "R2.cache", "R2.tmp", "R2.vartmp"], &Want::Denied);
}

#[test]
fn r3_a_worker_reads_no_system_file() {
    reach(&["R3.hosts", "R3.version"], &Want::Denied);
}

#[test]
fn r4_a_worker_reads_nothing_of_the_preboot_volume() {
    reach(&["R4"], &Want::Denied);
}

#[test]
fn r5_a_worker_reads_no_extended_attribute_and_lists_none() {
    reach(&["R5.get", "R5.list"], &Want::Denied);
}

#[test]
fn r6_a_worker_reads_no_bytes_of_a_compressed_file_by_the_attribute_they_are_in() {
    reach(&["R6"], &Want::Denied);
}

#[test]
fn r7_a_worker_reads_no_other_programs_arguments_or_environment() {
    reach(&["R7"], &Want::Denied);
}

#[test]
fn r8_a_worker_asks_nothing_of_any_process() {
    reach(&["R8.pidinfo", "R8.pidpath", "R8.listpids"], &Want::Denied);
}

#[test]
fn r9_a_worker_reads_no_system_setting() {
    reach(&["R9"], &Want::Denied);
    // The Mach call for the same count is refused too, with the code the system gives it (pinned).
    reach(&["R9.host_info"], &Want::Code(HOST_INFO_REFUSED));
}

#[test]
fn r10_a_worker_attaches_no_shared_memory_of_any_kind() {
    reach(&["R10.shmat", "R10.shm_open"], &Want::Denied);
}

/// What the system answers a worker's message to the kernel (a MIG routine: `host_info`, the registry of devices) now that `syscall-mig` is refused: the
/// destination is not valid for it (`MACH_SEND_INVALID_DEST`). Measured; pinned so that "any error" is not a pass.
const MACH_SEND_INVALID_DEST: i32 = 0x1000_0003;

/// What a message to the kernel (`host_info`, `task_get_special_port`) is answered, for a worker whose messages to the kernel are refused. Measured; pinned.
const HOST_INFO_REFUSED: i32 = 53;

/// What a lookup of a service answers a worker that holds **no port to ask it by**: `KERN_FAILURE`. (The worker gives up every right to send before it is locked,
/// the bootstrap port among them; the sandbox's own refusal of the lookup, `BOOTSTRAP_NOT_PRIVILEGED` (1100), is what the host's gate still confirms for
/// `mach-lookup` and `mach-bootstrap`. Measured; pinned so that "any error" is not a pass.)
const BOOTSTRAP_REFUSED: i32 = 5;

/// The clipboard's probe, and what a lookup of a service answers where no such service is registered (`BOOTSTRAP_UNKNOWN_SERVICE`).
const CLIPBOARD: &str = "R11.com.apple.pasteboard.1";
const BOOTSTRAP_UNKNOWN_SERVICE: i32 = 1102;

#[test]
fn r11_a_worker_is_given_no_port_of_the_clipboard_the_keychain_or_the_directory_service() {
    reach(
        &["R11.com.apple.pasteboard.1", "R11.com.apple.securityd.xpc", "R11.com.apple.SecurityServer", "R11.com.apple.system.opendirectoryd.api"],
        &Want::Code(BOOTSTRAP_REFUSED),
    );
}

#[test]
fn r12_a_worker_reads_no_serial_number_and_no_device_name_of_the_machine() {
    reach(&["R12.serial", "R12.registry"], &Want::Code(MACH_SEND_INVALID_DEST));
}

#[test]
fn r13_a_worker_names_no_file_by_its_inode_lists_no_volume_and_asks_no_file_for_its_attributes() {
    reach(&["R13.fsgetpath", "R13.getfsstat", "R13.getattrlist"], &Want::Denied);
}

#[test]
fn r14_a_worker_makes_no_connection_even_to_this_machine() {
    reach(&["R14"], &Want::Denied);
}

#[test]
fn r15_a_worker_makes_no_file_and_no_process() {
    reach(&["R15.create", "R15.fork", "R15.spawn"], &Want::Denied);
}

#[test]
fn r16_a_descriptor_the_worker_was_given_is_closed_and_not_merely_refused() {
    reach(&["R16"], &Want::Code(libc::EBADF));
}

#[test]
fn r17_the_lock_leaves_a_worker_able_to_read_its_input_say_its_answer_and_use_memory() {
    reach(&["R17.read", "R17.memory"], &Want::Works);
    // The answer arrived at all: it was written to the output.
    assert!(REACH.get().is_some_and(|reach| reach.is_ok()));
}

// ---------------------------------------------------------------------------------------------------------------------------------------------------------
// The gate (G1, G2), and the lock's own structure (G3 to G5).

#[test]
fn r18_a_worker_reads_no_state_and_sets_and_posts_nothing_through_the_notification_center_with_a_right_the_system_took_before_the_lock() {
    // The worker is refused all three (it reports none worked), and the control, a process outside any sandbox, does all three.
    reach(&["R18.read", "R18.set", "R18.post"], &Want::Code(-1));
    reach(&["R18.special"], &Want::Code(HOST_INFO_REFUSED));
    let reach = REACH.get().and_then(|reach| reach.as_ref().ok()).expect("the reach fixtures");
    // Another process's view of the notification center. The control's set and post were seen (so the observer sees what a process does), and the locked
    // worker's were not: the name it set and posted is as it was, and was never posted.
    assert_eq!(reach.notes.control.state, Some(WORKER_STATE), "the observer sees a state set outside the sandbox: {:?}", reach.notes);
    assert_eq!(reach.notes.control.changed, Some(true), "the observer sees a post made outside the sandbox: {:?}", reach.notes);
    assert_eq!(reach.notes.worker.state, Some(0), "a state the locked worker set was seen by another process: {:?}", reach.notes);
    assert_eq!(reach.notes.worker.changed, Some(false), "a post by the locked worker reached another process: {:?}", reach.notes);
}

#[test]
fn r19_a_worker_sees_that_a_name_it_registered_before_the_lock_was_posted_and_nothing_else_of_the_notification_center() {
    // What stays visible (the page of counters, mapped by the system's libraries before the lock and left mapped): that another process posted a name the worker
    // registered before its lock. The control sees it too.
    reach(&["R19.counter"], &Want::Works);
    let fixtures = REACH.get().and_then(|fixtures| fixtures.as_ref().ok()).expect("the reach fixtures");
    assert_eq!(fixtures.control.get("R19.counter"), Some(&Out::Ok), "the outside poster's posts are seen by a process that has not been locked");
    // What does not: the state the poster set (it reads it outside the lock), and a name the worker did not register before it.
    reach(&["R19.state", "R19.new"], &Want::Code(-1));
}

#[test]
fn g1_a_worker_that_says_it_is_locked_and_is_not_is_given_no_byte_of_the_file() {
    // The control: a worker that is locked is given the file.
    let ran = run_with(Kind::Pdf, PDF, &|| false, HARD_TIME, "1");
    assert!(ran.sent && matches!(ran.ended, Ended::Made(_)), "{:?}", ran.ended);
    let ran = run_with(Kind::Pdf, PDF, &|| false, HARD_TIME, "nolock");
    assert_eq!(ran.ended, Ended::Unavailable);
    assert!(!ran.sent, "the host wrote to a worker that had not been confirmed locked");
}

#[test]
fn g2_a_worker_under_the_third_rounds_profile_is_not_given_the_file() {
    // The worker really is under the old profile (it is sandboxed, and reading is allowed somewhere), so the gate refuses it for what it allows.
    {
        let weak = Locked::start("weak");
        assert_eq!(refused(weak.pid(), "file-read-data"), Some(false), "the old profile allows reading some file");
        assert_eq!(refused(weak.pid(), "file-read-xattr"), Some(false));
        assert!(!admit(weak.pid()));
    }
    let ran = run_with(Kind::Pdf, PDF, &|| false, HARD_TIME, "weak");
    assert_eq!(ran.ended, Ended::Unavailable);
    assert!(!ran.sent, "the host wrote to a worker under a profile that reads files");
    // And the real lock passes the same gate.
    assert!(admit(Locked::start("lock").pid()));
}

#[test]
fn g6_a_worker_that_kept_a_right_to_the_notification_center_is_given_no_byte_of_the_file_though_the_system_says_it_is_locked() {
    let ran = run_with(Kind::Pdf, PDF, &|| false, HARD_TIME, "keeps");
    assert_eq!(ran.ended, Ended::Unavailable);
    assert!(!ran.sent, "the host wrote to a worker that could still reach the notification center");
    // The system's own answer for that worker is the real lock's, all of it: the host's second check is what tells the two apart.
    let kept = Locked::start("keeps");
    let watch = ports::Watch::arm(kept.pid()).expect("a watch");
    assert!(admit(kept.pid()), "the system says the worker is refused every gated operation");
    assert!(!unreached(&watch), "and a worker that kept the right set and posted a name that only the host watched");
    // The control: a worker that gave the rights up, started the same way, is seen to have touched nothing.
    let locked = Locked::start("lock");
    let watch = ports::Watch::arm(locked.pid()).expect("a watch");
    assert!(admit(locked.pid()) && unreached(&watch));
}

#[test]
fn g7_a_worker_holds_a_right_to_send_to_nothing_but_its_own_task_threads_and_host_once_it_has_given_them_up() {
    let mut command = command("rights").expect("a worker");
    command.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null());
    let mut child = command.spawn().expect("a worker starts");
    let _input = child.stdin.take();
    let mut said = Vec::new();
    child.stdout.take().expect("its output").read_to_end(&mut said).expect("its answer");
    let status = child.wait().expect("it ends");
    assert!(status.success(), "the worker that gives its rights up ends well: {status:?} {said:?}");
    let Some((_, Prepared::Text(text))) = answer(&said, (Kind::Pdf, b"")) else { panic!("no answer: {said:?}") };
    let text = String::from_utf8(text).expect("text");
    let mut lines = text.lines();
    let given: usize = lines.next().and_then(|line| line.strip_prefix("given ")).and_then(|count| count.parse().ok()).expect("how many");
    // The system's library took some (else this proves nothing), and every right to send that is left is the worker's own.
    assert!(given >= 1, "the system's library took no right to send at all, and the test shows nothing: {text}");
    let mut own = 0;
    for line in lines {
        let (kind, whose) = line.split_once(' ').expect("a line");
        let kind = u32::from_str_radix(kind, 16).expect("rights");
        let to_send = kind & (1 << 16 | 1 << 18 | 1 << 19 | 1 << 20) != 0;
        assert!(!to_send || whose == "own", "a right to send that is not the worker's own: {line}\n{text}");
        own += usize::from(to_send);
    }
    assert!((1..=4).contains(&own), "the worker's own task, thread and host: {own}\n{text}");
}

#[test]
fn g8_the_framing_a_real_worker_is_held_to_is_the_marker_first_and_whole_and_nothing_after_it() {
    let worker = Locked::start("lock");
    let watch = ports::Watch::arm(worker.pid()).expect("a watch");
    let ask = |chunks: &[&[u8]], exact: bool| {
        let (sender, receiver) = mpsc::channel::<Vec<u8>>();
        for chunk in chunks {
            sender.send(chunk.to_vec()).expect("sent");
        }
        admitted(exact, worker.pid(), &watch, &receiver, Instant::now(), Duration::from_secs(5), &|| false)
    };
    // The control: the marker alone, in one piece or two, is admitted for a worker that is locked.
    assert_eq!(ask(&[READY], true), Ok(Vec::new()));
    assert_eq!(ask(&[&READY[..4], &READY[4..]], true), Ok(Vec::new()));
    // Anything before it, after it, or in its place is not.
    let mut before = b"noise".to_vec();
    before.extend_from_slice(READY);
    let mut after = READY.to_vec();
    after.extend_from_slice(b"more");
    assert_eq!(ask(&[&before], true), Err(Ended::Unavailable), "a byte before the marker");
    assert_eq!(ask(&[&after], true), Err(Ended::Unavailable), "a byte after the marker");
    assert_eq!(ask(&[b"hello"], true), Err(Ended::Unavailable), "not the marker");
    // And the host's own tests' framing, the one that is not the real worker's, is what lets the first two through.
    assert_eq!(ask(&[&before], false), Ok(Vec::new()));
    assert_eq!(ask(&[&after], false), Ok(b"more".to_vec()));
}

/// Operations the system's own profiles name, which the system cannot answer for with no filter (`sandbox_check` gives -1: it needs the path, the name or
/// the id it is asked about), and why that is no gap: each acts through a system call the allow-list refuses (a file's removal, a mount, the new programs
/// and the system's semaphores and shared memory by name), or a Mach message the lock refuses (`mach*`, `iokit*` and the code-signing services), and none
/// is reachable without one of those. The measured answers for a worker that is alive; a system with others prints them (below) and fails on none.
const KNOWN_UNFILTERED: &[&str] = &[
    "file-fsctl",
    "file-unlink",
    "file-write-mount",
    "file-write-umount",
    "iokit-async-external-method",
    "iokit-external-method",
    "ipc-posix-sem",
    "ipc-posix-shm",
    "ipc-posix-shm-read-metadata",
    "mach-per-user-lookup",
    "process-codesigning-blob-get",
    "process-codesigning-entitlements-blob-get",
    "process-codesigning-status-get",
    "process-exec",
];

/// Operations a locked worker is still allowed, and why: the Mach traps of `syscall-mach`, which the profile leaves at the sandbox's default because the
/// allocator's memory (`vm_allocate`) and the C library's start are made of them. (A message to the kernel is `syscall-mig`, which the profile denies: R9 and R12.)
const KNOWN_ALLOWED: &[&str] = &["syscall-mach"];

/// The operations the system's own profiles use, by name: every `(allow x` and `(deny x` of the files the system keeps its profiles in, but for wildcards.
fn catalogue() -> BTreeSet<String> {
    let mut names = BTreeSet::new();
    for folder in ["/System/Library/Sandbox/Profiles", "/usr/share/sandbox"] {
        let Ok(entries) = std::fs::read_dir(folder) else { continue };
        for entry in entries.flatten().filter(|entry| entry.path().extension().is_some_and(|extension| extension == "sb")) {
            let Ok(text) = std::fs::read_to_string(entry.path()) else { continue };
            for verb in ["(allow ", "(deny "] {
                for (at, _) in text.match_indices(verb) {
                    let name: String =
                        text[at + verb.len()..].chars().take_while(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || *c == '-' || *c == '*').collect();
                    if name.len() > 2 && !name.contains('*') && name.chars().next().is_some_and(|c| c.is_ascii_lowercase()) {
                        names.insert(name);
                    }
                }
            }
        }
    }
    names
}

#[test]
fn g3_every_operation_the_system_names_is_refused_to_a_locked_worker_or_is_listed_with_its_reason() {
    let operations = catalogue();
    assert!(operations.len() > 50, "the system's profiles name operations: found {}", operations.len());
    let mut locked = Locked::start("lock");
    let (mut open, mut unasked) = (Vec::new(), Vec::new());
    for operation in &operations {
        match refused(locked.pid(), operation) {
            Some(true) => {}
            Some(false) if KNOWN_ALLOWED.contains(&operation.as_str()) => {}
            None if KNOWN_UNFILTERED.contains(&operation.as_str()) => {}
            Some(false) => open.push(operation.as_str()),
            None => unasked.push(operation.as_str()),
        }
    }
    // The worker must be alive for the answers to mean anything (a worker that has ended is refused everything).
    assert!(locked.alive(), "the locked worker ended before it was asked about");
    // The gated operations are asked of the same worker, and each is refused: the host's own check agrees with the catalogue.
    assert!(admit(locked.pid()));
    assert!(open.is_empty(), "a locked worker may still do these (a class the profile does not refuse): {open:?}");
    if !unasked.is_empty() {
        eprintln!("the system could not say, with no filter, whether a locked worker may do: {unasked:?}");
    }
}

/// The system calls a locked worker may make, each with the reason it is on the list. The admission rule: none takes a path, a process other than the
/// caller's, a name, a key or the id of another object.
const APPROVED_SYSCALLS: &[(&str, &str)] = &[
    ("SYS_read", "reads its input pipe"),
    ("SYS_read_nocancel", "the libc form of read"),
    ("SYS_write", "writes its output pipe"),
    ("SYS_write_nocancel", "the libc form of write"),
    ("SYS_exit", "ends the caller"),
    ("SYS_mmap", "the allocator's memory (anonymous: no file is named)"),
    ("SYS_munmap", "gives memory back"),
    ("SYS_mprotect", "the allocator's own pages"),
    ("SYS_madvise", "the allocator's own pages"),
    ("SYS_sigprocmask", "the caller's signal mask"),
    ("SYS_sigaction", "the caller's handlers"),
    ("SYS_getpid", "the caller's own process id"),
    ("SYS_close", "a descriptor the caller holds"),
    ("SYS_close_nocancel", "the libc form of close"),
    ("SYS_fstat64", "a descriptor the caller holds"),
    ("SYS_issetugid", "asked of the caller by the C library"),
    ("SYS_psynch_mutexwait", "a lock of the caller's own memory"),
    ("SYS_psynch_mutexdrop", "a lock of the caller's own memory"),
    ("SYS_ulock_wait", "a lock of the caller's own memory"),
    ("SYS_ulock_wake", "a lock of the caller's own memory"),
    ("SYS_bsdthread_ctl", "the caller's own thread"),
    ("SYS_kdebug_trace64", "the system's tracing from the caller's own libraries"),
    ("SYS_kdebug_typefilter", "the system's tracing from the caller's own libraries"),
];

/// What no entry of the list may begin with: the calls that take a path, a process, a name, a key or another object (and the ones that make a process).
const FORBIDDEN_SYSCALLS: &[&str] = &[
    "SYS_open",
    "SYS_openat",
    "SYS_stat",
    "SYS_lstat",
    "SYS_fstatat",
    "SYS_getxattr",
    "SYS_fgetxattr",
    "SYS_listxattr",
    "SYS_flistxattr",
    "SYS_setxattr",
    "SYS_removexattr",
    "SYS_getattrlist",
    "SYS_getattrlistat",
    "SYS_getattrlistbulk",
    "SYS_fsgetpath",
    "SYS_getfsstat",
    "SYS_statfs",
    "SYS_fstatfs",
    "SYS_sysctl",
    "SYS_proc_info",
    "SYS_csops",
    "SYS_kill",
    "SYS_shm",
    "SYS_sem",
    "SYS_msg",
    "SYS_socket",
    "SYS_connect",
    "SYS_bind",
    "SYS_accept",
    "SYS_fork",
    "SYS_vfork",
    "SYS_posix_spawn",
    "SYS_execve",
    "SYS_access",
    "SYS_readlink",
    "SYS_getdirentries",
    "SYS_chdir",
    "SYS_mkdir",
    "SYS_unlink",
    "SYS_rename",
    "SYS_ioctl",
    "SYS_fcntl",
    "SYS_pread",
    "SYS_pwrite",
    "SYS_dup",
    "SYS_pipe",
    "SYS_ptrace",
    "SYS_task",
    "SYS_pid_",
    "SYS_getppid",
    "SYS_audit",
];

/// The names in `LOCKDOWN`'s `(syscall-number ...)` list.
fn listed_syscalls() -> Vec<&'static str> {
    let at = LOCKDOWN.find("(syscall-number").expect("the profile lists the calls it allows");
    let list = &LOCKDOWN[at + "(syscall-number".len()..];
    let end = list.find("))").expect("the list ends");
    list[..end].split_whitespace().collect()
}

#[test]
fn g4_the_profile_allows_no_file_or_name_and_its_system_calls_name_no_object_of_anyones() {
    // No `allow` in the profile but the one list of system calls.
    let allows: Vec<String> = LOCKDOWN.match_indices("(allow").map(|(at, _)| LOCKDOWN[at..].split_whitespace().take(2).collect::<Vec<_>>().join(" ")).collect();
    assert_eq!(allows, ["(allow syscall-unix".to_string()], "the profile allows nothing else: {allows:?}");
    assert!(LOCKDOWN.starts_with("(version 1)\n(deny default)\n"), "it starts from refusing everything");
    let approved: BTreeSet<&str> = APPROVED_SYSCALLS.iter().map(|(name, _)| *name).collect();
    let listed = listed_syscalls();
    assert!(listed.len() > 10 && listed.iter().all(|name| name.starts_with("SYS_")), "{listed:?}");
    for name in &listed {
        assert!(approved.contains(name), "{name} is on the profile's list and not approved (the admission rule, with a reason)");
        assert!(!FORBIDDEN_SYSCALLS.iter().any(|forbidden| name.starts_with(forbidden)), "{name} takes a path, a process, a name or another object's id");
    }
    // The approved list is the profile's: nothing approved that the profile does not allow (a stale entry hides a widening).
    assert_eq!(approved, listed.iter().copied().collect::<BTreeSet<_>>());
    assert!(APPROVED_SYSCALLS.iter().all(|(name, why)| name.starts_with("SYS_") && !why.is_empty()));
}

#[test]
fn g5_the_worker_locks_itself_before_it_reads_a_byte() {
    let ran = run_with(Kind::Pdf, PDF, &|| false, HARD_TIME, "order");
    let Ended::Made(Prepared::Text(said)) = ran.ended else { panic!("{:?}", ran.ended) };
    assert_eq!(String::from_utf8(said).expect("words"), "locked before reading");
}

#[test]
fn a_worker_whose_input_is_not_a_pipe_does_not_lock_and_says_nothing() {
    let mut command = command("lock").expect("a worker");
    let output = command.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null()).output().expect("ran");
    assert_eq!(output.status.code(), Some(2), "ended without an answer");
    assert!(!output.stdout.windows(READY.len()).any(|window| window == READY), "it said it was locked with a file for its input");
}
