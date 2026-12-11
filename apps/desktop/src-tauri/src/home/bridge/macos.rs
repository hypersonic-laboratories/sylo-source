//! The Mac's side of the bridge, workerd's `external` service on a unix socket. No network address listens; the socket is a file in a private folder.
//!
//! - **Where:** a unix socket's path holds at most 103 bytes on macOS, which `~/Library/Application Support/<identifier>/home/` can pass with
//!   a long user name. So the socket lives in the person's own temporary folder (`confstr(_CS_DARWIN_USER_TEMP_DIR)`, `/var/folders/…/T/`,
//!   0700, named by a hash, never by the user name), in a folder of its own, `<identifier>.home/`; when even that is too long, in
//!   `/tmp/sylo-<uid>-<identifier>/`. Either folder is made 0700 and must be the person's own and no link, or the agent refuses to bind; a
//!   folder someone else made first is never used. The socket itself is 0600, and the system cleaning the temporary folder is survived: the
//!   bridge looks at its socket every half a minute and binds it again if it went.
//! - **Who:** a connection is taken only from a process of the same user (`getpeereid`) whose process id is the runtime's the supervisor
//!   started (`LOCAL_PEERPID`); any other is closed unread.

#![allow(unsafe_code)]

use std::ffi::CStr;
use std::fs;
use std::io;
use std::os::fd::AsRawFd;
use std::os::unix::ffi::OsStrExt;
use std::os::unix::fs::{FileTypeExt, MetadataExt, PermissionsExt};
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicUsize, Ordering};
use std::time::Duration;

use super::super::logs::Sink;
use super::{Answerer, Connection, Refused, answer};

/// The socket's name in its folder.
pub const SOCKET: &str = "bridge.sock";
/// The longest path `sockaddr_un` holds on macOS: 104 bytes with the terminating NUL.
pub const MAX_PATH: usize = 103;
/// How often, in milliseconds, the bridge looks at its socket when nothing connects.
const LOOK_EVERY_MS: libc::c_int = 30_000;

/// The person's own temporary folder, as the system gives it to this process (`/var/folders/…/T/`).
pub fn user_temp() -> Option<PathBuf> {
    let mut buffer = vec![0_u8; 1024];
    // SAFETY: `buffer` is writable memory of the length given, which outlives the call.
    let length = unsafe { libc::confstr(libc::_CS_DARWIN_USER_TEMP_DIR, buffer.as_mut_ptr().cast(), buffer.len()) };
    if length == 0 || length > buffer.len() {
        return None;
    }
    let text = CStr::from_bytes_until_nul(&buffer).ok()?;
    let path = PathBuf::from(std::ffi::OsStr::from_bytes(text.to_bytes()));
    path.is_absolute().then_some(path)
}

/// The bridge's folder for the app `identifier`: in the person's temporary folder `temp` when its socket's path fits, else in `/tmp`, named
/// by the user `uid`; `None` when neither fits.
pub fn folder_for(identifier: &str, temp: Option<&Path>, uid: u32) -> Option<PathBuf> {
    if !crate::hands::login::is_bundle_id(identifier) {
        return None;
    }
    let fits = |folder: &Path| folder.join(SOCKET).as_os_str().len() <= MAX_PATH;
    temp.map(|temp| temp.join(format!("{identifier}.home")))
        .filter(|folder| fits(folder))
        .or_else(|| Some(PathBuf::from(format!("/tmp/sylo-{uid}-{identifier}"))).filter(|folder| fits(folder)))
}

/// The socket's path in `folder`, made ready to bind: the folder 0700 and the person's own, and an old socket left there removed.
pub fn place(folder: &Path) -> io::Result<PathBuf> {
    super::super::private_folder(folder)?;
    let path = folder.join(SOCKET);
    match fs::symlink_metadata(&path) {
        Ok(found) if found.file_type().is_socket() && found.uid() == super::super::own_uid() => fs::remove_file(&path)?,
        Ok(_) => return Err(io::Error::new(io::ErrorKind::AlreadyExists, "something else holds the bridge's place")),
        Err(_) => {}
    }
    Ok(path)
}

/// Who is at the other end of a connection, as the system says.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Peer {
    pub uid: u32,
    pub pid: i32,
}

/// The peer of `stream`: its effective user and its process.
pub fn peer_of(stream: &UnixStream) -> Option<Peer> {
    let fd = stream.as_raw_fd();
    let (mut uid, mut gid): (libc::uid_t, libc::gid_t) = (0, 0);
    // SAFETY: `uid` and `gid` are places for the two ids, and the descriptor is the stream's own, open for the call.
    if unsafe { libc::getpeereid(fd, &mut uid, &mut gid) } != 0 {
        return None;
    }
    let mut pid: libc::pid_t = 0;
    let mut length = libc::socklen_t::try_from(std::mem::size_of::<libc::pid_t>()).ok()?;
    // SAFETY: `pid` is `length` bytes of writable memory that outlives the call, and the descriptor is the stream's own.
    let status = unsafe { libc::getsockopt(fd, libc::SOL_LOCAL, libc::LOCAL_PEERPID, (&raw mut pid).cast(), &mut length) };
    (status == 0 && pid > 0).then_some(Peer { uid, pid })
}

/// Whether `peer` is taken: this person's (`uid`) runtime (`runtime`, 0 while none runs).
pub fn admits(peer: Option<Peer>, uid: u32, runtime: u32) -> Result<(), Refused> {
    let peer = peer.ok_or(Refused::Unknown)?;
    if peer.uid != uid {
        return Err(Refused::Uid);
    }
    if runtime == 0 || u32::try_from(peer.pid) != Ok(runtime) {
        return Err(Refused::Pid);
    }
    Ok(())
}

/// The bridge's socket, bound.
pub struct Bridge {
    listener: UnixListener,
    path: PathBuf,
    inode: u64,
    peer: fn(&UnixStream) -> Option<Peer>,
    /// The longest one call of the person's own model may take.
    total: Duration,
}

fn bind_at(path: &Path) -> io::Result<(UnixListener, u64)> {
    let listener = UnixListener::bind(path)?;
    fs::set_permissions(path, fs::Permissions::from_mode(0o600))?;
    Ok((listener, fs::symlink_metadata(path)?.ino()))
}

impl Bridge {
    /// Binds the socket at `path` (`place` made it ready).
    pub fn bind(path: &Path) -> io::Result<Self> {
        Self::bind_with(path, peer_of)
    }

    fn bind_with(path: &Path, peer: fn(&UnixStream) -> Option<Peer>) -> io::Result<Self> {
        let (listener, inode) = bind_at(path)?;
        Ok(Self { listener, path: path.to_path_buf(), inode, peer, total: super::super::model::TOTAL })
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    /// Answers connections on a thread of its own until `leaving` is set, from the runtime `runtime` names alone, with `answers` for every
    /// operation but the health check; then removes its socket.
    pub fn serve(
        mut self,
        runtime: Arc<AtomicU32>,
        answers: Arc<dyn Answerer>,
        log: Arc<dyn Sink>,
        leaving: Arc<AtomicBool>,
    ) -> io::Result<std::thread::JoinHandle<()>> {
        let open = Arc::new(AtomicUsize::new(0));
        let models = Arc::new(super::Models::new(self.total));
        let uid = super::super::own_uid();
        std::thread::Builder::new().name(String::from("sylo-home-bridge")).spawn(move || {
            while !leaving.load(Ordering::SeqCst) {
                let mut waiting = libc::pollfd { fd: self.listener.as_raw_fd(), events: libc::POLLIN, revents: 0 };
                // SAFETY: one pollfd of this process's own listener, for the call.
                let ready = unsafe { libc::poll(&mut waiting, 1, LOOK_EVERY_MS) };
                if leaving.load(Ordering::SeqCst) {
                    break;
                }
                if ready <= 0 {
                    self.look(log.as_ref());
                    continue;
                }
                let Ok((stream, _)) = self.listener.accept() else { continue };
                if let Err(refused) = admits((self.peer)(&stream), uid, runtime.load(Ordering::SeqCst)) {
                    log.event("home.bridge.refused", &[("reason", refused.number())]);
                    continue;
                }
                answer(stream, &open, &models, &answers, &log);
            }
            if fs::symlink_metadata(&self.path).is_ok_and(|found| found.ino() == self.inode) {
                let _ = fs::remove_file(&self.path);
            }
        })
    }

    /// Binds the socket again if its file went (the system cleaning the temporary folder) or was replaced.
    fn look(&mut self, log: &dyn Sink) {
        if fs::symlink_metadata(&self.path).is_ok_and(|found| found.ino() == self.inode) {
            return;
        }
        let Some(folder) = self.path.parent() else { return };
        if let Ok((listener, inode)) = place(folder).and_then(|path| bind_at(&path)) {
            self.listener = listener;
            self.inode = inode;
            log.event("home.bridge.bound_again", &[]);
        }
    }
}

impl Connection for UnixStream {
    fn set_waits(&self, wait: Duration) -> io::Result<()> {
        self.set_read_timeout(Some(wait))?;
        self.set_write_timeout(Some(wait))
    }

    fn watch_hangup(&self) -> io::Result<Box<dyn Fn() -> bool + Send>> {
        let copy = self.try_clone()?;
        Ok(Box::new(move || {
            let mut byte = 0_u8;
            // SAFETY: `byte` is one writable byte for the call and the descriptor is the clone's own, open for it; MSG_PEEK leaves what it sees to be read and
            // MSG_DONTWAIT makes this one call non-blocking without changing the socket the answer is written to.
            let seen = unsafe { libc::recv(copy.as_raw_fd(), (&raw mut byte).cast(), 1, libc::MSG_PEEK | libc::MSG_DONTWAIT) };
            // 0 is the other end closed; a byte, or nothing to read yet, is it still there.
            seen == 0 || (seen < 0 && !matches!(io::Error::last_os_error().kind(), io::ErrorKind::WouldBlock | io::ErrorKind::Interrupted))
        }))
    }
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::io::{Read, Write};
    use std::os::unix::fs::{MetadataExt, PermissionsExt};
    use std::os::unix::net::UnixStream;
    use std::path::{Path, PathBuf};
    use std::sync::Arc;
    use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
    use std::time::Duration;

    use super::{Bridge, MAX_PATH, Peer, Refused, admits, folder_for, peer_of, place, user_temp};
    use crate::hands::testing::TempDir;
    use crate::home::bridge::tests::Echo;
    use crate::home::logs::{Recorded, Sink};
    use crate::home::own_uid;

    /// Bounds the reads on `stream`. The Mac refuses to set it (EINVAL) once the other end has already closed, as it has when the bridge refused the
    /// connection unread; then every read returns at once, so there is nothing left to bound.
    fn bound_reads(stream: &UnixStream, wait: Duration) {
        let _ = stream.set_read_timeout(Some(wait));
    }

    #[test]
    fn a_peer_that_closed_first_leaves_nothing_to_wait_for() {
        let (ours, theirs) = UnixStream::pair().expect("a pair");
        drop(theirs);
        bound_reads(&ours, Duration::from_secs(5));
        let mut answer = String::new();
        assert_eq!(std::io::Read::read_to_string(&mut &ours, &mut answer).expect("an end"), 0);
    }

    fn ask(path: &Path, request: &[u8]) -> String {
        let mut stream = UnixStream::connect(path).expect("connected");
        bound_reads(&stream, Duration::from_secs(5));
        let _ = stream.write_all(request);
        let mut answer = String::new();
        let _ = stream.read_to_string(&mut answer);
        answer
    }

    struct Serving {
        path: PathBuf,
        runtime: Arc<AtomicU32>,
        log: Arc<Recorded>,
        leaving: Arc<AtomicBool>,
        _dir: TempDir,
    }

    impl Drop for Serving {
        fn drop(&mut self) {
            self.leaving.store(true, Ordering::SeqCst);
            let _ = UnixStream::connect(&self.path);
        }
    }

    fn serving(name: &str, peer: fn(&UnixStream) -> Option<Peer>) -> Serving {
        let dir = TempDir::new(name);
        let path = place(&dir.path().join("b")).expect("a place");
        let bridge = Bridge::bind_with(&path, peer).expect("bound");
        let (runtime, log, leaving) = (Arc::new(AtomicU32::new(std::process::id())), Arc::new(Recorded::default()), Arc::new(AtomicBool::new(false)));
        let sink: Arc<dyn Sink> = Arc::clone(&log) as Arc<dyn Sink>;
        bridge.serve(Arc::clone(&runtime), Arc::new(Echo), sink, Arc::clone(&leaving)).expect("serving");
        Serving { path, runtime, log, leaving, _dir: dir }
    }

    #[test]
    fn only_this_persons_runtime_is_admitted() {
        let uid = own_uid();
        assert_eq!(admits(Some(Peer { uid, pid: 77 }), uid, 77), Ok(()));
        assert_eq!(admits(Some(Peer { uid: uid + 1, pid: 77 }), uid, 77), Err(Refused::Uid), "another user, even as the runtime's number");
        assert_eq!(admits(Some(Peer { uid, pid: 78 }), uid, 77), Err(Refused::Pid), "another of this person's programs");
        assert_eq!(admits(Some(Peer { uid, pid: 77 }), uid, 0), Err(Refused::Pid), "no runtime runs");
        assert_eq!(admits(None, uid, 77), Err(Refused::Unknown));
    }

    #[test]
    fn the_system_names_the_peer_of_a_connection() {
        let (one, _other) = UnixStream::pair().expect("a pair");
        assert_eq!(peer_of(&one), Some(Peer { uid: own_uid(), pid: i32::try_from(std::process::id()).expect("a pid") }));
    }

    #[test]
    fn the_runtime_is_answered_and_its_requests_read_whole() {
        let bridge = serving("hb-ok", peer_of);
        assert_eq!(fs::metadata(&bridge.path).expect("the socket").permissions().mode() & 0o777, 0o600);
        assert_eq!(fs::metadata(bridge.path.parent().expect("its folder")).expect("there").permissions().mode() & 0o777, 0o700);
        let health = ask(&bridge.path, b"GET /health HTTP/1.1\r\nhost: keeper\r\n\r\n");
        assert!(health.starts_with("HTTP/1.1 200 OK\r\n") && health.ends_with("\r\n\r\n{\"ok\":true}"), "{health}");
        let backend = ask(&bridge.path, b"POST /backend/v1/changesets HTTP/1.1\r\nhost: keeper\r\ncontent-length: 5\r\n\r\nhello");
        assert!(backend.starts_with("HTTP/1.1 503 ") && backend.ends_with(r#"{"error":"unavailable"}"#), "{backend}");
        let unknown = ask(&bridge.path, b"GET /release HTTP/1.1\r\nhost: keeper\r\n\r\n");
        assert!(unknown.starts_with("HTTP/1.1 404 ") && unknown.ends_with(r#"{"error":"unknown_operation"}"#), "{unknown}");
        let chunked = ask(&bridge.path, b"POST /backend/v1/x HTTP/1.1\r\ntransfer-encoding: chunked\r\n\r\n");
        assert!(chunked.starts_with("HTTP/1.1 411 "), "{chunked}");
        let huge = ask(&bridge.path, b"POST /backend/v1/x HTTP/1.1\r\ncontent-length: 99999999\r\n\r\n");
        assert!(huge.starts_with("HTTP/1.1 413 ") && huge.ends_with(r#"{"error":"too_large"}"#), "a body past any route's is refused unread: {huge}");
        let redeem = ask(&bridge.path, b"POST /release/v1/redeem/a HTTP/1.1\r\ncontent-length: 16385\r\n\r\n");
        assert!(redeem.starts_with("HTTP/1.1 413 "), "each operation has its route's limit: {redeem}");
        let ticket = ask(&bridge.path, b"POST /ticket HTTP/1.1\r\nhost: keeper\r\ncontent-length: 2\r\n\r\n{}");
        assert!(ticket.starts_with("HTTP/1.1 200 ") && ticket.ends_with(r#"{"body":2,"headers":2,"op":8}"#), "handed to the keeper whole: {ticket}");
        assert!(bridge.log.lines().contains(&String::from("home.bridge.call op=1")));
        assert!(bridge.log.lines().contains(&String::from("home.bridge.call op=8")));
    }

    /// The bridge with the real answerer, which forwards the model's calls to a stand-in app, and a folder holding the person's choice.
    fn serving_model(name: &str, port: u16) -> (Serving, crate::hands::testing::TempDir) {
        serving_model_for(name, port, crate::home::model::TOTAL)
    }

    /// `serving_model`, with `total` the longest a call may take.
    fn serving_model_for(name: &str, port: u16, total: Duration) -> (Serving, crate::hands::testing::TempDir) {
        use crate::home::keeper::{Answers, Local};
        use crate::local_model::App;
        use crate::local_model::choice::{Choice, Files};
        use crate::local_model::target::Target;

        let home = crate::hands::testing::TempDir::new(&format!("{name}-home"));
        let choice = Choice { app: App::Ollama, target: Target::loopback(port), model: String::from("m"), context: 32_768, keyed: false };
        Files::under(home.path()).write(&choice, None).expect("a choice");
        let dir = TempDir::new(name);
        let path = place(&dir.path().join("b")).expect("a place");
        let mut bridge = Bridge::bind_with(&path, peer_of).expect("bound");
        bridge.total = total;
        let (runtime, log, leaving) = (Arc::new(AtomicU32::new(std::process::id())), Arc::new(Recorded::default()), Arc::new(AtomicBool::new(false)));
        let sink: Arc<dyn Sink> = Arc::clone(&log) as Arc<dyn Sink>;
        let local = Arc::new(Local::new(home.path()).expect("a local secret").with_model(crate::local_model::choice::Files::under(home.path())));
        let answers = Arc::new(Answers { keeper: None, local });
        bridge.serve(Arc::clone(&runtime), answers, sink, Arc::clone(&leaving)).expect("serving");
        (Serving { path, runtime, log, leaving, _dir: dir }, home)
    }

    #[test]
    fn the_model_is_streamed_through_the_bridge_while_the_app_is_still_writing() {
        use crate::local_model::stub::{Gate, Piece, Stub, chunk, chunked_head, last_chunk};

        let gate = Gate::default();
        let held = gate.clone();
        let app =
            Stub::start(move |_| vec![chunked_head(200, "application/x-ndjson"), chunk("one\n"), Piece::Wait(held.clone()), chunk("two\n"), last_chunk()]);
        let (bridge, _home) = serving_model("hb-model", app.port());
        let mut stream = UnixStream::connect(&bridge.path).expect("connected");
        stream.set_read_timeout(Some(Duration::from_secs(10))).expect("a timeout");
        stream
            .write_all(
                b"POST /model HTTP/1.1\r\nhost: keeper\r\nx-local-app: ollama\r\ncontent-type: application/json\r\ncontent-length: 13\r\n\r\n{\"model\":\"m\"}",
            )
            .expect("sent");
        let mut seen = Vec::new();
        let mut piece = [0_u8; 256];
        while !String::from_utf8_lossy(&seen).contains("one\n") {
            let read = stream.read(&mut piece).expect("the first piece, with the app unfinished");
            assert!(read > 0, "the connection stays open while the app writes");
            seen.extend_from_slice(&piece[..read]);
        }
        let head = String::from_utf8_lossy(&seen).into_owned();
        assert!(head.starts_with("HTTP/1.1 200 OK\r\n") && head.contains("content-type: application/x-ndjson\r\n"), "{head}");
        assert!(head.contains("connection: close\r\n") && !head.contains("content-length") && !head.contains("transfer-encoding"), "{head}");
        gate.open();
        let mut rest = String::new();
        stream.read_to_string(&mut rest).expect("the rest, to the close");
        assert_eq!(rest, "two\n");
        assert!(bridge.log.lines().contains(&String::from("home.bridge.call op=13")));
        assert!(bridge.log.lines().iter().all(|line| !line.contains("ollama") && !line.contains("one")), "nothing of the call is logged");
    }

    const MODEL_CALL: &[u8] =
        b"POST /model HTTP/1.1\r\nhost: keeper\r\nx-local-app: ollama\r\ncontent-type: application/json\r\ncontent-length: 13\r\n\r\n{\"model\":\"m\"}";

    /// Calls the model through the bridge and leaves the connection open for the caller to hold or drop.
    fn call_model(path: &Path) -> UnixStream {
        let mut stream = UnixStream::connect(path).expect("connected");
        stream.write_all(MODEL_CALL).expect("sent");
        stream
    }

    /// Waits (at most five seconds) until `done` holds.
    fn until(what: &str, done: impl Fn() -> bool) {
        let by = std::time::Instant::now() + Duration::from_secs(5);
        while !done() {
            assert!(std::time::Instant::now() < by, "gave up waiting for {what}");
            std::thread::sleep(Duration::from_millis(20));
        }
    }

    #[test]
    fn calls_to_a_silent_app_have_a_small_budget_of_their_own_and_never_starve_the_keeper() {
        use crate::local_model::stub::{Closed, Piece, Stub};

        let closed = Closed::default();
        let held = closed.clone();
        let app = Stub::start(move |_| vec![Piece::UntilClosed(held.clone())]);
        let (bridge, _home) = serving_model("hb-model-budget", app.port());
        // three calls take the model's places and wait on an app that never answers
        let waiting: Vec<UnixStream> = (0..3).map(|_| call_model(&bridge.path)).collect();
        until("the app to have all three", || app.requests().len() == 3);
        // far more than the bridge's sixteen come after them: each is told busy at once, so none holds a place
        for _ in 0..24 {
            let busy = ask(&bridge.path, MODEL_CALL);
            assert!(busy.starts_with("HTTP/1.1 503 ") && busy.ends_with(r#"{"error":"busy"}"#), "{busy}");
        }
        assert_eq!(app.requests().len(), 3, "the busy ones never reached the app");
        // and the keeper's own operations are answered all the while
        for _ in 0..4 {
            let health = ask(&bridge.path, b"GET /health HTTP/1.1\r\nhost: keeper\r\n\r\n");
            assert!(health.starts_with("HTTP/1.1 200 OK\r\n") && health.ends_with("{\"ok\":true}"), "{health}");
        }
        // the runtime gives up on them: each place is freed and the app sees its connection close
        drop(waiting);
        until("the app to see all three connections close", || closed.count() == 3);
        let again = call_model(&bridge.path);
        until("a place to be free again", || app.requests().len() == 4);
        drop(again);
        until("the fourth to close too", || closed.count() == 4);
    }

    #[test]
    fn a_call_that_outlives_its_time_is_ended_and_its_connection_to_the_app_closed() {
        use crate::local_model::stub::{Closed, Piece, Stub};

        let closed = Closed::default();
        let held = closed.clone();
        let app = Stub::start(move |_| vec![Piece::UntilClosed(held.clone())]);
        let (bridge, _home) = serving_model_for("hb-model-total", app.port(), Duration::from_millis(400));
        let mut caller = call_model(&bridge.path);
        caller.set_read_timeout(Some(Duration::from_secs(5))).expect("a timeout");
        let mut answer = String::new();
        let _ = caller.read_to_string(&mut answer);
        assert!(answer.starts_with("HTTP/1.1 504 ") && answer.ends_with(r#"{"error":"timeout"}"#), "{answer}");
        until("the app to see the connection close", || closed.count() == 1);
    }

    #[test]
    fn the_model_is_refused_over_eight_mebibytes_and_when_the_app_changed_or_no_app_is_set() {
        let (bridge, home) = serving_model("hb-model-limits", crate::local_model::stub::unused_port());
        let huge = ask(&bridge.path, b"POST /model HTTP/1.1\r\nx-local-app: ollama\r\ncontent-length: 8388609\r\n\r\n");
        assert!(huge.starts_with("HTTP/1.1 413 ") && huge.ends_with(r#"{"error":"too_large"}"#), "{huge}");
        let off = ask(&bridge.path, b"POST /model HTTP/1.1\r\nx-local-app: ollama\r\ncontent-length: 13\r\n\r\n{\"model\":\"m\"}");
        assert!(off.starts_with("HTTP/1.1 503 ") && off.ends_with(r#"{"error":"not_running"}"#), "{off}");
        let changed = ask(&bridge.path, b"POST /model HTTP/1.1\r\nx-local-app: lmstudio\r\ncontent-length: 13\r\n\r\n{\"model\":\"m\"}");
        assert!(changed.starts_with("HTTP/1.1 409 ") && changed.ends_with(r#"{"error":"changed"}"#), "{changed}");
        crate::local_model::choice::Files::under(home.path()).forget().expect("forgotten");
        let unset = ask(&bridge.path, b"POST /model HTTP/1.1\r\nx-local-app: ollama\r\ncontent-length: 13\r\n\r\n{\"model\":\"m\"}");
        assert!(unset.starts_with("HTTP/1.1 503 ") && unset.ends_with(r#"{"error":"not_set"}"#), "{unset}");
    }

    #[test]
    fn another_users_process_is_closed_unread() {
        let bridge = serving("hb-uid", |stream| peer_of(stream).map(|peer| Peer { uid: peer.uid + 1, ..peer }));
        assert_eq!(ask(&bridge.path, b"GET /health HTTP/1.1\r\n\r\n"), "");
        assert!(bridge.log.lines().contains(&String::from("home.bridge.refused reason=2")));
    }

    #[test]
    fn this_persons_other_programs_are_closed_unread() {
        let bridge = serving("hb-pid", peer_of);
        bridge.runtime.store(1, Ordering::SeqCst);
        assert_eq!(ask(&bridge.path, b"GET /health HTTP/1.1\r\n\r\n"), "");
        bridge.runtime.store(0, Ordering::SeqCst);
        assert_eq!(ask(&bridge.path, b"GET /health HTTP/1.1\r\n\r\n"), "", "nor anyone while no runtime runs");
        assert_eq!(bridge.log.lines().iter().filter(|line| *line == "home.bridge.refused reason=3").count(), 2);
    }

    #[test]
    fn its_place_fits_a_socket_whatever_the_user_is_called() {
        let temp = user_temp().expect("this person's temporary folder");
        assert!(temp.is_absolute());
        let folder = folder_for("im.sylo.desktop.staging", Some(&temp), 501).expect("a folder");
        assert_eq!(folder, temp.join("im.sylo.desktop.staging.home"), "in the person's own temporary folder");
        assert!(folder.join("bridge.sock").as_os_str().len() <= MAX_PATH);
        // A temporary folder that would be too long (a home folder named after a very long user name, say) gives way to /tmp.
        let long = PathBuf::from(format!("/Users/{}/Library/Caches/T", "a".repeat(120)));
        assert_eq!(folder_for("im.sylo.desktop", Some(&long), 501), Some(PathBuf::from("/tmp/sylo-501-im.sylo.desktop")));
        assert_eq!(folder_for("im.sylo.desktop", None, 501), Some(PathBuf::from("/tmp/sylo-501-im.sylo.desktop")));
        assert_eq!(folder_for(&format!("im.sylo.{}", "x".repeat(100)), Some(&long), 501), None, "nothing fits: no bridge");
        assert_eq!(folder_for("../x", Some(&temp), 501), None);
    }

    #[test]
    fn a_folder_someone_else_made_or_a_link_is_never_used() {
        let dir = TempDir::new("hb-place");
        let elsewhere = dir.path().join("elsewhere");
        fs::create_dir(&elsewhere).expect("a folder");
        std::os::unix::fs::symlink(&elsewhere, dir.path().join("linked")).expect("a link");
        assert!(place(&dir.path().join("linked")).is_err());
        // Something that isn't a socket in the socket's place stays, and the bridge doesn't bind.
        let folder = dir.path().join("b");
        fs::create_dir(&folder).expect("a folder");
        fs::write(folder.join("bridge.sock"), b"x").expect("a file");
        assert!(place(&folder).is_err());
        // A socket left by an earlier agent is removed.
        fs::remove_file(folder.join("bridge.sock")).expect("removed");
        let path = place(&folder).expect("a place");
        drop(std::os::unix::net::UnixListener::bind(&path).expect("an old socket"));
        assert_eq!(place(&folder).expect("a place again"), path);
        assert!(!path.exists());
        assert_eq!(fs::metadata(&folder).expect("there").uid(), own_uid());
    }

    #[test]
    fn a_socket_the_system_removed_is_bound_again() {
        let dir = TempDir::new("hb-again");
        let path = place(&dir.path().join("b")).expect("a place");
        let mut bridge = Bridge::bind(&path).expect("bound");
        let log = Recorded::default();
        fs::remove_file(&path).expect("cleaned away");
        bridge.look(&log);
        assert!(path.exists() && log.has("home.bridge.bound_again"));
        bridge.look(&log);
        assert_eq!(log.lines().len(), 1, "once");
    }
}
