//! File events for the stream: the operating system says a transcript changed, instead of this host asking every 100 ms.
//!
//! macOS: kqueue `EVFILT_VNODE` on each streamed file (`NOTE_WRITE | NOTE_EXTEND | NOTE_DELETE | NOTE_RENAME`) and on the registry folder. Linux:
//! inotify. Both through the `libc` this crate already links. One thread; a burst is gathered for 10 ms and told once. A file the system would not
//! register is looked at with `metadata` on a fallback tick, that file only. Windows has no event source here yet and every file takes the tick
//! (the module is built there and tested only for the fallback).
//!
//! A deleted or renamed file's watch is dropped and its path opened again at once, so a file written anew under the same name keeps being told.

#![cfg_attr(unix, allow(unsafe_code, reason = "kqueue and inotify are system calls, each with its safety stated"))]

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

/// A burst of events is told once, this long after its first. It is the floor of a live line's lag on the Mac, so it is short: a line is one append and a burst
/// of lines is read in one pass anyway, from the cursor.
pub const BATCH_MS: u64 = 10;
/// How often a file the system would not register is looked at.
pub const TICK_MS: u64 = 250;

/// What was watched: the id [`Watch::file`] or [`Watch::folder`] gave.
pub type Token = u64;

/// What a path looked like when it was asked to be watched: a change made before the system registered it is told as soon as it is.
type Stamp = Option<(u64, std::time::SystemTime)>;

enum Command {
    File(Token, PathBuf, Stamp),
    Folder(Token, PathBuf, Stamp),
    Drop(Token),
}

#[derive(Default)]
struct Shared {
    commands: Mutex<Vec<Command>>,
    stop: AtomicBool,
}

/// The watcher thread and the way to it.
pub struct Watch {
    shared: Arc<Shared>,
    next: Mutex<Token>,
    wake: Wake,
    thread: Option<JoinHandle<()>>,
    /// Whether the system's events are in use (false on Windows, and where registration could not be made at all).
    pub events: bool,
}

impl Watch {
    /// Starts the thread. `told` is called, off the caller's thread, with the tokens that changed in a burst. `tick_ms` is the fallback tick.
    pub fn start(told: impl Fn(Vec<Token>) + Send + 'static, tick_ms: u64) -> Self {
        let shared = Arc::new(Shared::default());
        let (wake, waker) = Wake::pair();
        let backend = Backend::new(&waker);
        let events = backend.is_some();
        let thread = {
            let shared = Arc::clone(&shared);
            std::thread::Builder::new().name(String::from("stream-watch")).spawn(move || run(&shared, backend, &waker, &told, tick_ms)).ok()
        };
        Self { shared, next: Mutex::new(1), wake, thread, events }
    }

    fn token(&self) -> Token {
        let mut next = self.next.lock().unwrap_or_else(PoisonError::into_inner);
        let token = *next;
        *next += 1;
        token
    }

    fn send(&self, command: Command) {
        self.shared.commands.lock().unwrap_or_else(PoisonError::into_inner).push(command);
        self.wake.poke();
    }

    /// Watches a file for writes, growth, deletion and renaming.
    pub fn file(&self, path: &Path) -> Token {
        let token = self.token();
        self.send(Command::File(token, path.to_owned(), stamp(path, false)));
        token
    }

    /// Watches a folder for entries made, removed and changed in it.
    pub fn folder(&self, path: &Path) -> Token {
        let token = self.token();
        self.send(Command::Folder(token, path.to_owned(), stamp(path, true)));
        token
    }

    pub fn forget(&self, token: Token) {
        self.send(Command::Drop(token));
    }
}

impl Drop for Watch {
    fn drop(&mut self) {
        self.shared.stop.store(true, Ordering::SeqCst);
        self.wake.poke();
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

// A thing being watched, and how: by an event registration, or by the tick alone.
struct Item {
    path: PathBuf,
    folder: bool,
    ticking: bool,
    seen: Option<(u64, std::time::SystemTime)>,
}

fn stamp(path: &Path, folder: bool) -> Option<(u64, std::time::SystemTime)> {
    let meta = std::fs::metadata(path).ok()?;
    Some((if folder { 0 } else { meta.len() }, meta.modified().ok()?))
}

fn run(shared: &Shared, mut backend: Option<Backend>, waker: &Waker, told: &(impl Fn(Vec<Token>) + Send), tick_ms: u64) {
    let mut items: HashMap<Token, Item> = HashMap::new();
    let tick = Duration::from_millis(tick_ms.max(1));
    let mut last_tick = Instant::now();
    // Tokens whose path changed between the ask to watch it and its registration (the system tells only what happens after): told at once.
    let mut late: Vec<Token> = Vec::new();
    while !shared.stop.load(Ordering::SeqCst) {
        let commands = std::mem::take(&mut *shared.commands.lock().unwrap_or_else(PoisonError::into_inner));
        for command in commands {
            match command {
                Command::File(token, path, asked) | Command::Folder(token, path, asked) if !path.as_os_str().is_empty() => {
                    let folder = path.is_dir();
                    let registered = backend.as_mut().is_some_and(|b| b.add(token, &path, folder));
                    let seen = stamp(&path, folder);
                    if registered && seen != asked {
                        late.push(token);
                    }
                    items.insert(token, Item { seen, path, folder, ticking: !registered });
                }
                Command::Drop(token) => {
                    if let Some(backend) = backend.as_mut() {
                        backend.remove(token);
                    }
                    items.remove(&token);
                }
                _ => {}
            }
        }
        let timeout = if !late.is_empty() {
            Duration::ZERO
        } else if items.values().any(|i| i.ticking) {
            tick
        } else {
            Duration::from_secs(3600)
        };
        let mut changed: Vec<Token> = backend.as_mut().map_or_else(
            || {
                waker.wait(timeout);
                Vec::new()
            },
            |b| b.wait(waker, timeout),
        );
        changed.append(&mut late);
        if backend.is_some() {
            // Gather the rest of a burst, then tell it once.
            if !changed.is_empty() {
                std::thread::sleep(Duration::from_millis(BATCH_MS));
                if let Some(b) = backend.as_mut() {
                    changed.extend(b.wait(waker, Duration::ZERO));
                }
            }
        }
        // A deleted or renamed file is opened again under its name.
        for token in &changed {
            if let (Some(item), Some(b)) = (items.get_mut(token), backend.as_mut())
                && b.renewed(*token)
            {
                b.remove(*token);
                item.ticking = !b.add(*token, &item.path, item.folder);
            }
        }
        if last_tick.elapsed() >= tick {
            last_tick = Instant::now();
            for (token, item) in &mut items {
                if item.ticking {
                    let now = stamp(&item.path, item.folder);
                    if now != item.seen {
                        item.seen = now;
                        changed.push(*token);
                    }
                }
            }
        }
        changed.sort_unstable();
        changed.dedup();
        if !changed.is_empty() {
            told(changed);
        }
    }
}

// ---------------------------------------------------------------------------------------------------------------------------------------
// The wake-up pipe: how a command, or the end, reaches a thread that is waiting for the system.

#[cfg(unix)]
struct Wake(std::os::fd::OwnedFd);
#[cfg(unix)]
struct Waker(std::os::fd::OwnedFd);

#[cfg(unix)]
impl Wake {
    fn pair() -> (Self, Waker) {
        use std::os::fd::FromRawFd;
        let mut fds = [0i32; 2];
        // SAFETY: `pipe` fills the two-element array it is given with two new descriptors, or fails and leaves it alone.
        let ok = unsafe { libc::pipe(fds.as_mut_ptr()) } == 0;
        assert!(ok, "a pipe for the file watcher");
        for fd in fds {
            // SAFETY: `fcntl` on a descriptor just made; the flags are the system's own constants.
            unsafe {
                libc::fcntl(fd, libc::F_SETFL, libc::O_NONBLOCK);
                libc::fcntl(fd, libc::F_SETFD, libc::FD_CLOEXEC);
            }
        }
        // SAFETY: each descriptor was just made, is open, and is owned by nothing else.
        let (read, write) = unsafe { (std::os::fd::OwnedFd::from_raw_fd(fds[0]), std::os::fd::OwnedFd::from_raw_fd(fds[1])) };
        (Self(write), Waker(read))
    }

    fn poke(&self) {
        use std::os::fd::AsRawFd;
        // SAFETY: one byte from a live buffer into the pipe's write end, which this value owns; a full pipe is already a wake-up.
        unsafe { libc::write(self.0.as_raw_fd(), [1u8].as_ptr().cast(), 1) };
    }
}

#[cfg(unix)]
impl Waker {
    fn fd(&self) -> i32 {
        std::os::fd::AsRawFd::as_raw_fd(&self.0)
    }

    fn drain(&self) {
        let mut buffer = [0u8; 64];
        // SAFETY: reads into a live buffer of that length from the pipe's read end, which is non-blocking.
        while unsafe { libc::read(self.fd(), buffer.as_mut_ptr().cast(), buffer.len()) } > 0 {}
    }

    // Waits for a poke or the timeout, where there is no event source.
    fn wait(&self, timeout: Duration) {
        let mut poll = libc::pollfd { fd: self.fd(), events: libc::POLLIN, revents: 0 };
        // SAFETY: one `pollfd` that lives through the call; the timeout is milliseconds, cut to what an `i32` holds.
        unsafe { libc::poll(&raw mut poll, 1, i32::try_from(timeout.as_millis()).unwrap_or(i32::MAX)) };
        self.drain();
    }
}

#[cfg(not(unix))]
struct Wake(Arc<(Mutex<bool>, std::sync::Condvar)>);
#[cfg(not(unix))]
struct Waker(Arc<(Mutex<bool>, std::sync::Condvar)>);

#[cfg(not(unix))]
impl Wake {
    fn pair() -> (Self, Waker) {
        let shared = Arc::new((Mutex::new(false), std::sync::Condvar::new()));
        (Self(Arc::clone(&shared)), Waker(shared))
    }

    fn poke(&self) {
        *self.0.0.lock().unwrap_or_else(PoisonError::into_inner) = true;
        self.0.1.notify_all();
    }
}

#[cfg(not(unix))]
impl Waker {
    fn wait(&self, timeout: Duration) {
        let mut poked = self.0.0.lock().unwrap_or_else(PoisonError::into_inner);
        if !*poked {
            poked = self.0.1.wait_timeout(poked, timeout).unwrap_or_else(PoisonError::into_inner).0;
        }
        *poked = false;
    }
}

// ---------------------------------------------------------------------------------------------------------------------------------------
// The system's event source.

#[cfg(not(any(target_os = "macos", target_os = "linux")))]
struct Backend;

#[cfg(not(any(target_os = "macos", target_os = "linux")))]
impl Backend {
    fn new(_: &Waker) -> Option<Self> {
        None
    }
    fn add(&mut self, _: Token, _: &Path, _: bool) -> bool {
        false
    }
    fn remove(&mut self, _: Token) {}
    fn renewed(&mut self, _: Token) -> bool {
        false
    }
    fn wait(&mut self, _: &Waker, _: Duration) -> Vec<Token> {
        Vec::new()
    }
}

#[cfg(target_os = "macos")]
struct Backend {
    queue: i32,
    // The open descriptor of each watched path, which is also its identity in the queue.
    fds: HashMap<Token, i32>,
    gone: Vec<Token>,
}

#[cfg(target_os = "macos")]
impl Backend {
    fn new(waker: &Waker) -> Option<Self> {
        // SAFETY: `kqueue` takes nothing and gives a descriptor or -1.
        let queue = unsafe { libc::kqueue() };
        if queue < 0 {
            return None;
        }
        let backend = Self { queue, fds: HashMap::new(), gone: Vec::new() };
        let change = libc::kevent {
            ident: waker.fd() as usize,
            filter: libc::EVFILT_READ,
            flags: libc::EV_ADD | libc::EV_CLEAR,
            fflags: 0,
            data: 0,
            udata: std::ptr::null_mut(),
        };
        // SAFETY: one change from a live struct; no events asked for; the queue is open.
        let ok = unsafe { libc::kevent(queue, &raw const change, 1, std::ptr::null_mut(), 0, std::ptr::null()) } >= 0;
        ok.then_some(backend)
    }

    fn add(&mut self, token: Token, path: &Path, _folder: bool) -> bool {
        use std::os::unix::ffi::OsStrExt;
        let Ok(c_path) = std::ffi::CString::new(path.as_os_str().as_bytes()) else { return false };
        // `O_EVTONLY` (0x8000): the descriptor is for events alone and does not keep a volume from being unmounted.
        // SAFETY: a NUL-terminated path and the system's flags.
        let fd = unsafe { libc::open(c_path.as_ptr(), 0x8000 | libc::O_CLOEXEC) };
        if fd < 0 {
            return false;
        }
        let fflags = libc::NOTE_WRITE | libc::NOTE_EXTEND | libc::NOTE_DELETE | libc::NOTE_RENAME | libc::NOTE_ATTRIB;
        let change = libc::kevent {
            ident: fd as usize,
            filter: libc::EVFILT_VNODE,
            flags: libc::EV_ADD | libc::EV_CLEAR,
            fflags,
            data: 0,
            udata: token as usize as *mut _,
        };
        // SAFETY: one change from a live struct; no events asked for; the queue is open.
        let ok = unsafe { libc::kevent(self.queue, &raw const change, 1, std::ptr::null_mut(), 0, std::ptr::null()) } >= 0;
        if ok {
            self.fds.insert(token, fd);
        } else {
            // SAFETY: closes the descriptor just opened, which nothing else holds.
            unsafe { libc::close(fd) };
        }
        ok
    }

    fn remove(&mut self, token: Token) {
        if let Some(fd) = self.fds.remove(&token) {
            // SAFETY: closing the descriptor removes its registration; it is this value's own.
            unsafe { libc::close(fd) };
        }
    }

    fn renewed(&mut self, token: Token) -> bool {
        let at = self.gone.iter().position(|gone| *gone == token);
        at.is_some_and(|at| self.gone.swap_remove(at) == token)
    }

    fn wait(&mut self, waker: &Waker, timeout: Duration) -> Vec<Token> {
        let mut events = [libc::kevent { ident: 0, filter: 0, flags: 0, fflags: 0, data: 0, udata: std::ptr::null_mut() }; 64];
        let wait = libc::timespec { tv_sec: timeout.as_secs() as libc::time_t, tv_nsec: libc::c_long::from(timeout.subsec_nanos() as i32) };
        // SAFETY: an array of 64 events the call may fill, a live timeout, and an open queue.
        let n = unsafe { libc::kevent(self.queue, std::ptr::null(), 0, events.as_mut_ptr(), 64, &raw const wait) };
        let mut changed = Vec::new();
        for event in events.iter().take(usize::try_from(n).unwrap_or(0)) {
            if event.filter == libc::EVFILT_READ {
                waker.drain();
            } else if event.filter == libc::EVFILT_VNODE {
                let token = event.udata as usize as Token;
                if event.fflags & (libc::NOTE_DELETE | libc::NOTE_RENAME) != 0 {
                    self.gone.push(token);
                }
                changed.push(token);
            }
        }
        changed
    }
}

#[cfg(target_os = "macos")]
impl Drop for Backend {
    fn drop(&mut self) {
        for fd in self.fds.values() {
            // SAFETY: closes a descriptor this value opened.
            unsafe { libc::close(*fd) };
        }
        // SAFETY: closes the queue this value made.
        unsafe { libc::close(self.queue) };
    }
}

#[cfg(target_os = "linux")]
struct Backend {
    inotify: i32,
    watches: HashMap<i32, Token>,
    by_token: HashMap<Token, i32>,
    gone: Vec<Token>,
}

#[cfg(target_os = "linux")]
impl Backend {
    fn new(_: &Waker) -> Option<Self> {
        // SAFETY: takes flags and gives a descriptor or -1.
        let inotify = unsafe { libc::inotify_init1(libc::IN_NONBLOCK | libc::IN_CLOEXEC) };
        (inotify >= 0).then(|| Self { inotify, watches: HashMap::new(), by_token: HashMap::new(), gone: Vec::new() })
    }

    fn add(&mut self, token: Token, path: &Path, folder: bool) -> bool {
        use std::os::unix::ffi::OsStrExt;
        let Ok(c_path) = std::ffi::CString::new(path.as_os_str().as_bytes()) else { return false };
        let mask = if folder {
            libc::IN_CREATE | libc::IN_DELETE | libc::IN_MODIFY | libc::IN_MOVED_FROM | libc::IN_MOVED_TO | libc::IN_ATTRIB
        } else {
            libc::IN_MODIFY | libc::IN_ATTRIB | libc::IN_DELETE_SELF | libc::IN_MOVE_SELF
        };
        // SAFETY: an open inotify descriptor, a NUL-terminated path and the system's mask.
        let wd = unsafe { libc::inotify_add_watch(self.inotify, c_path.as_ptr(), mask) };
        if wd < 0 {
            return false;
        }
        self.watches.insert(wd, token);
        self.by_token.insert(token, wd);
        true
    }

    fn remove(&mut self, token: Token) {
        if let Some(wd) = self.by_token.remove(&token) {
            self.watches.remove(&wd);
            // SAFETY: an open inotify descriptor and a watch it gave.
            unsafe { libc::inotify_rm_watch(self.inotify, wd) };
        }
    }

    fn renewed(&mut self, token: Token) -> bool {
        let at = self.gone.iter().position(|gone| *gone == token);
        at.is_some_and(|at| self.gone.swap_remove(at) == token)
    }

    fn wait(&mut self, waker: &Waker, timeout: Duration) -> Vec<Token> {
        let mut polls =
            [libc::pollfd { fd: self.inotify, events: libc::POLLIN, revents: 0 }, libc::pollfd { fd: waker.fd(), events: libc::POLLIN, revents: 0 }];
        // SAFETY: two `pollfd`s that live through the call; the timeout is milliseconds, cut to what an `i32` holds.
        unsafe { libc::poll(polls.as_mut_ptr(), 2, i32::try_from(timeout.as_millis()).unwrap_or(i32::MAX)) };
        if polls[1].revents != 0 {
            waker.drain();
        }
        let mut changed = Vec::new();
        if polls[0].revents == 0 {
            return changed;
        }
        let mut buffer = [0u8; 8192];
        loop {
            // SAFETY: reads into a live buffer of that length from the non-blocking inotify descriptor.
            let n = unsafe { libc::read(self.inotify, buffer.as_mut_ptr().cast(), buffer.len()) };
            let Ok(n) = usize::try_from(n) else { break };
            if n == 0 {
                break;
            }
            let mut at = 0;
            while at + std::mem::size_of::<libc::inotify_event>() <= n {
                // SAFETY: `at` is where an event starts in what the kernel wrote; the header is read unaligned, as the buffer has no alignment.
                let event: libc::inotify_event = unsafe { std::ptr::read_unaligned(buffer.as_ptr().add(at).cast()) };
                if let Some(token) = self.watches.get(&event.wd).copied() {
                    if event.mask & (libc::IN_DELETE_SELF | libc::IN_MOVE_SELF | libc::IN_IGNORED) != 0 {
                        self.gone.push(token);
                    }
                    changed.push(token);
                }
                at += std::mem::size_of::<libc::inotify_event>() + event.len as usize;
            }
        }
        changed
    }
}

#[cfg(target_os = "linux")]
impl Drop for Backend {
    fn drop(&mut self) {
        // SAFETY: closes the descriptor this value made, which removes its watches.
        unsafe { libc::close(self.inotify) };
    }
}

#[cfg(test)]
mod tests {
    use std::io::Write;
    use std::sync::mpsc;

    use super::*;
    use crate::testing::TempDir;

    #[cfg(unix)]
    #[test]
    fn timed_an_append_is_told_within_100_ms_with_the_fallback_tick_at_ten_seconds() {
        let dir = TempDir::new("watch");
        let path = dir.path().join("t.jsonl");
        std::fs::write(&path, "{}\n").unwrap();
        let (sender, receiver) = mpsc::channel();
        let watch = Watch::start(move |tokens| drop(sender.send((Instant::now(), tokens))), 10_000);
        assert!(watch.events, "the system gave an event source");
        let token = watch.file(&path);
        std::thread::sleep(Duration::from_millis(200));
        let mut file = std::fs::OpenOptions::new().append(true).open(&path).unwrap();
        let wrote = Instant::now();
        writeln!(file, "{{}}").unwrap();
        let (at, tokens) = receiver.recv_timeout(Duration::from_secs(60)).expect("the append was told");
        assert_eq!(tokens, vec![token]);
        assert!(at.duration_since(wrote) < Duration::from_millis(100), "told after {:?}", at.duration_since(wrote));
    }

    #[cfg(unix)]
    #[test]
    fn timed_the_median_append_is_told_within_30_ms() {
        let dir = TempDir::new("watch-lag");
        let path = dir.path().join("t.jsonl");
        std::fs::write(&path, "{}\n").unwrap();
        let (sender, receiver) = mpsc::channel();
        let watch = Watch::start(
            move |_| {
                let _ = sender.send(Instant::now());
            },
            10_000,
        );
        let _token = watch.file(&path);
        std::thread::sleep(Duration::from_millis(200));
        let mut file = std::fs::OpenOptions::new().append(true).open(&path).unwrap();
        // A thread that sleeps the batch and wakes, measured between appends, is the box's own scheduling delay: on a runner busy with the rest of the
        // suite it was 40 to 90 ms, and only what the watch adds beyond it is this module's.
        let mut lags = Vec::new();
        let mut wakes = Vec::new();
        for _ in 0..25 {
            let wrote = Instant::now();
            writeln!(file, "{{}}").unwrap();
            let at = receiver.recv_timeout(Duration::from_secs(60)).expect("the append was told");
            lags.push(at.duration_since(wrote));
            let (woke, wake) = mpsc::channel();
            let slept = Instant::now();
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_millis(BATCH_MS));
                let _ = woke.send(Instant::now());
            });
            wakes.push(wake.recv_timeout(Duration::from_secs(60)).expect("the thread woke").duration_since(slept));
            std::thread::sleep(Duration::from_millis(60));
        }
        lags.sort();
        wakes.sort();
        // Capped so a box that slow cannot widen the bar until a watch that fell back to its tick passes.
        let noise = wakes[12].saturating_sub(Duration::from_millis(BATCH_MS)).min(Duration::from_millis(100));
        assert!(lags[12] < Duration::from_millis(30) + noise, "median {:?} with {noise:?} of scheduling, all {lags:?}", lags[12]);
    }

    #[test]
    fn a_file_the_system_cannot_register_is_looked_at_on_the_tick_and_a_new_file_of_the_same_name_is_followed() {
        let dir = TempDir::new("watch-tick");
        let (sender, receiver) = mpsc::channel();
        let watch = Watch::start(move |tokens| drop(sender.send(tokens)), 30);
        let path = dir.path().join("late.jsonl");
        let token = watch.file(&path);
        std::thread::sleep(Duration::from_millis(100));
        std::fs::write(&path, "{}\n").unwrap();
        assert_eq!(receiver.recv_timeout(Duration::from_secs(60)).expect("the tick found the file"), vec![token]);
    }
}
