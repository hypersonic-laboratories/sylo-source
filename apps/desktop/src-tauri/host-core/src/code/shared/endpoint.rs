//! The delivery endpoint (rule 124, item 4): how Sylo RS, its dev build and this app hand words to one another's sessions.
//!
//! One unix socket per running program (`socket_path`, 0600), with a record `hosts/<host>.json` that names the process serving it. A request is one line of JSON from a client
//! that speaks first, one request per connection, answered with one line. It mirrors Sylo RS's endpoint frame for frame (`pod/internal/sharedsessions`), so each reads the
//! other's.
//!
//! Nothing but the owner's own side is reachable through it ([`Owner`]): its rule for words from another program, its loop brake and its queue at a turn boundary. There is no path
//! from a frame to a composer, a person-only operation or a spawn. A peer is believed only as the process its host's record names, still the one that wrote it, and a word that
//! says "person" is believed only of the host its record proves, and only at hop 0: it is the person's own typed turn (rule 124, item 4), which the owner takes bare and without its rule for words from another program. Any other frame is a model's words.
//!
//! Words and titles are [`Words`], which prints as its length: no log line or error that holds a frame carries them.

use std::collections::{HashMap, VecDeque};
use std::fs;
use std::io::{self, BufRead, Read, Write};
use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Condvar, Mutex, PoisonError};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

use super::index::{self, HOSTS};
use super::peer::{peer_cred, proc_start, uid as my_uid};
use super::{hosts_dir_in, open_private, socket_dir, socket_path, title};
use crate::ops::is_session;

/// The most a request may be, newline included.
pub const MAX_FRAME: usize = 64 << 10;
/// The most words one delivery may carry, in code points.
pub const MAX_TEXT: usize = 12_000;
/// The longest machine-to-machine chain a delivery may continue.
pub const MAX_HOPS: u32 = 3;
/// What one request may take from connect to reply.
pub const CONN_DEADLINE: Duration = Duration::from_secs(30);
const DEDUPE_KEEP: Duration = Duration::from_secs(600);
const DEDUPE_CAP: usize = 1024;
const HELD_CAP: usize = 50;
/// What a socket path holds on macOS, the smaller of the two systems'.
const MAX_SOCKET_PATH: usize = 103;

pub const QUEUED: &str = "queued";
pub const TAKEN: &str = "taken";
pub const HELD: &str = "held";
pub const REFUSED: &str = "refused";
pub const OK: &str = "ok";

pub const BAD_FRAME: &str = "bad_frame";
pub const PEER: &str = "peer";
pub const UNKNOWN_OP: &str = "unknown_op";
pub const ATTACHMENTS: &str = "attachments";
pub const INBOUND_REFUSED: &str = "inbound_refused";
pub const INBOUND_HELD: &str = "inbound_held";
/// Words the owner holds for its person's approval where it has no place to approve them: refused, so nothing is said to have been sent.
pub const NO_APPROVAL_PLACE: &str = "no_approval_place";
pub const LOOP: &str = "loop";
pub const UNKNOWN_SESSION: &str = "unknown_session";
pub const RUNNING_ELSEWHERE: &str = "running_elsewhere";
pub const FAILED: &str = "failed";
/// A release names a process the owner did not start (device-host change `host-session-move`): nothing was signalled.
pub const NOT_OURS: &str = "not_ours";
/// A release of a session with a turn or a background task under way, without `force`.
pub const BUSY: &str = "busy";

/// Words or a title in a frame: serialised as plain text, printed as its length.
#[derive(Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(transparent)]
pub struct Words(String);

impl Words {
    pub fn new(text: impl Into<String>) -> Self {
        Self(text.into())
    }

    /// The text itself: the one way to read it, so each use is a place to look at.
    pub fn reveal(&self) -> &str {
        &self.0
    }

    fn is_empty(&self) -> bool {
        self.0.is_empty()
    }
}

impl std::fmt::Debug for Words {
    fn fmt(&self, out: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(out, "[{} chars]", self.0.chars().count())
    }
}

/// One frame from a peer.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct Request {
    #[serde(default)]
    pub v: u32,
    #[serde(default)]
    pub op: String,
    #[serde(default)]
    pub from: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub id: String,
    #[serde(default)]
    pub session: String,
    #[serde(default, skip_serializing_if = "Words::is_empty")]
    pub text: Words,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub by: String,
    #[serde(default, skip_serializing_if = "is_zero")]
    pub hops: u32,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub attachments: Vec<serde_json::Value>,
    #[serde(default, skip_serializing_if = "Words::is_empty")]
    pub title: Words,
    /// A `release`: the process the sender read in the program's registry for the session. The owner ends it only if it is in the owner's own table of what it started.
    #[serde(default, skip_serializing_if = "is_zero")]
    pub pid: u32,
    /// A `release` of a session that is busy: the person chose to end its work, and the sender has written the takeover manifest.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub force: bool,
}

fn is_zero(hops: &u32) -> bool {
    *hops == 0
}

/// The answer to one frame.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Reply {
    #[serde(default)]
    pub v: u32,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub id: String,
    #[serde(default)]
    pub status: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub detail: String,
}

impl Reply {
    fn status(status: &str) -> Self {
        Self { v: 1, status: status.to_owned(), ..Self::default() }
    }

    fn refused(detail: &str) -> Self {
        Self { v: 1, status: REFUSED.to_owned(), detail: detail.to_owned(), ..Self::default() }
    }
}

/// What the owner is handed once a frame has passed the checks that do not depend on the owner's own rules.
#[derive(Clone, Debug)]
pub struct Delivery {
    pub from: String,
    pub id: String,
    pub session: String,
    pub text: Words,
    /// Who chose the words, as the peer says: it only changes how the owner shows them. A model's words (`sylo`) are counted into the loop brake.
    pub by: String,
    pub hops: u32,
}

/// The owner's rule for words from another program: `crossSessionInbound`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Policy {
    Accept,
    Hold,
    Refuse,
}

/// The loop brake's refusal: more words a model chose for one session than it takes in a minute.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct TooMany;

/// The owner's two refusals when it queues.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum QueueError {
    UnknownSession,
    RunningElsewhere,
    Failed,
}

/// The host's own side of delivery. The endpoint calls nothing else.
pub trait Owner: Send + Sync {
    /// The rule for words from another program into the session. Anything the owner cannot decide (a folder it does not know) is [`Policy::Hold`].
    fn inbound(&self, session: &str) -> Policy;
    /// Counts a delivery that continues a chain or that a model chose into the loop brake; `Err` refuses it as a loop. Paired with [`Owner::refund`] when it then did not land.
    fn admit(&self, delivery: &Delivery) -> Result<(), TooMany>;
    fn refund(&self, delivery: &Delivery);
    /// Puts the words in front of the session at its turn boundary and answers [`QUEUED`] (a turn is under way) or [`TAKEN`] (it is idle and has them now).
    fn queue(&self, delivery: &Delivery) -> Result<&'static str, QueueError>;
    /// Whether the owner keeps words it holds for its person's approval where they can be approved. One with no such place refuses them instead, so no word is held where nobody sees it.
    fn keeps_held(&self) -> bool {
        true
    }
    /// Ends the program the owner itself started for `session` (device-host change `host-session-move`): `pid` must be one in its own table of started programs, else
    /// `Err(NOT_OURS)` with nothing signalled; a turn or background task under way is `Err(BUSY)` unless `force`. The default owner starts nothing and takes no release.
    fn release(&self, _session: &str, _pid: u32, _force: bool) -> Result<(), &'static str> {
        Err(UNKNOWN_OP)
    }
}

// What a settled id answers when it comes again: the first answer, even while the first is still being decided.
struct Entry {
    at: Instant,
    reply: Mutex<Option<Reply>>,
    done: Condvar,
}

#[derive(Default)]
struct State {
    seen: HashMap<String, Arc<Entry>>,
    order: VecDeque<String>,
    held: VecDeque<Delivery>,
}

impl State {
    // Takes an id out of the kept answers and out of their order, so a later claim of it starts afresh and the order never names an answer that is not there.
    fn forget(&mut self, id: &str) {
        self.seen.remove(id);
        self.order.retain(|each| each != id);
    }
}

// Whether an answer is the owner's settled word for these words: taken, queued, or a refusal of its policy. A failure, or running elsewhere, may be different the next time.
fn is_final(reply: &Reply) -> bool {
    match reply.status.as_str() {
        TAKEN | QUEUED => true,
        REFUSED => !matches!(reply.detail.as_str(), FAILED | RUNNING_ELSEWHERE | UNKNOWN_SESSION),
        _ => false,
    }
}

/// One program's endpoint: what it serves on.
pub struct Server {
    root: PathBuf,
    config: PathBuf,
    host: &'static str,
    owner: Box<dyn Owner>,
    // Where a line of the log goes: ids, words of the host and status only, never a frame's words or title.
    log: Box<dyn Fn(String) + Send + Sync>,
    state: Mutex<State>,
}

impl Server {
    pub fn new(root: &Path, config: &Path, host: &'static str, owner: Box<dyn Owner>, log: Box<dyn Fn(String) + Send + Sync>) -> Arc<Self> {
        Arc::new(Self { root: root.to_owned(), config: config.to_owned(), host, owner, log, state: Mutex::default() })
    }

    /// The deliveries the owner held for its person, oldest first: what its own surface shows, so nothing is dropped silently.
    pub fn held(&self) -> Vec<Delivery> {
        self.lock().held.iter().cloned().collect()
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Serves `registration` on a thread of its own until it is dropped. Each request has its own thread and its own deadline.
    pub fn serve(self: &Arc<Self>, registration: Registration) -> Registration {
        let listener = registration.listener.try_clone().expect("a listener can be cloned");
        let server = Arc::clone(self);
        let _ = std::thread::Builder::new().name(String::from("sylo-shared-endpoint")).spawn(move || {
            for connection in listener.incoming() {
                let Ok(connection) = connection else { return };
                let server = Arc::clone(&server);
                let _ = std::thread::Builder::new().name(String::from("sylo-shared-request")).spawn(move || server.handle(connection));
            }
        });
        registration
    }

    /// One connection, from its first byte to its reply.
    pub fn handle(&self, mut connection: UnixStream) {
        let _ = connection.set_read_timeout(Some(CONN_DEADLINE));
        let _ = connection.set_write_timeout(Some(CONN_DEADLINE));
        let reply = self.respond(&connection);
        if let Ok(mut body) = serde_json::to_vec(&reply) {
            body.push(b'\n');
            let _ = connection.write_all(&body);
        }
    }

    fn respond(&self, connection: &UnixStream) -> Reply {
        let Some((pid, uid)) = peer_cred(connection) else { return Reply::refused(PEER) };
        if uid != my_uid() {
            return Reply::refused(PEER);
        }
        let Some(request) = read_frame(connection) else { return Reply::refused(BAD_FRAME) };
        if request.v != 1 {
            return Reply::refused(BAD_FRAME);
        }
        // The peer is believed only as the process its host's record names, still the one that wrote it.
        if !HOSTS.contains(&request.from.as_str()) || request.from == self.host {
            return Reply::refused(PEER);
        }
        match read_host(&self.root, &self.config, &request.from) {
            Some(record) if record.pid == pid && record.live() => {}
            _ => return Reply::refused(PEER),
        }
        if !is_session(&request.session) {
            return Reply::refused(BAD_FRAME);
        }
        match request.op.as_str() {
            "deliver" => self.deliver(request),
            "rename" => self.rename(&request),
            "release" => self.release(&request),
            _ => Reply::refused(UNKNOWN_OP),
        }
    }

    fn release(&self, request: &Request) -> Reply {
        if request.pid == 0 {
            return Reply::refused(BAD_FRAME);
        }
        let reply = match self.owner.release(&request.session, request.pid, request.force) {
            Ok(()) => Reply::status(OK),
            Err(detail @ (NOT_OURS | BUSY | UNKNOWN_OP | UNKNOWN_SESSION)) => Reply::refused(detail),
            Err(_) => Reply::refused(FAILED),
        };
        // Content-free: the session's id, who asked, and the outcome.
        (self.log)(format!("shared sessions: release session={} from={} status={} detail={}", request.session, request.from, reply.status, reply.detail));
        reply
    }

    fn rename(&self, request: &Request) -> Reply {
        let title = request.title.reveal();
        if title::clean_title(title).is_empty() || title.chars().count() > 4 * title::TITLE_MAX {
            return Reply::refused(BAD_FRAME);
        }
        // A rename of a session no host has touched is none: the index holds only what some program wrote.
        if index::read(&self.root, &self.config, &request.session).is_none() {
            return Reply::refused(UNKNOWN_SESSION);
        }
        match index::set_title(&self.root, &self.config, &request.session, &request.from, title, super::super::now_ms()) {
            Ok(_) => {
                (self.log)(format!("shared sessions: rename session={} from={} status={OK}", request.session, request.from));
                Reply::status(OK)
            }
            Err(_) => Reply::refused(FAILED),
        }
    }

    fn deliver(&self, request: Request) -> Reply {
        let words = request.text.reveal();
        let chars = words.chars().count();
        if !is_session(&request.id) || words.is_empty() || chars > MAX_TEXT || !matches!(request.by.as_str(), "person" | "sylo") {
            return Reply::refused(BAD_FRAME);
        }
        if !request.attachments.is_empty() {
            return Reply::refused(ATTACHMENTS);
        }
        let delivery = Delivery { from: request.from, id: request.id, session: request.session, text: request.text, by: request.by, hops: request.hops };
        // A resend of the same id is answered with the first answer, whatever it was.
        let (entry, first) = self.claim(&delivery.id);
        if !first {
            // A decision that never finishes (a panic in the owner) must not hold a resend for ever: it waits as long as a connection may live.
            let mut reply = entry.reply.lock().unwrap_or_else(PoisonError::into_inner);
            let deadline = Instant::now() + CONN_DEADLINE;
            while reply.is_none() {
                let Some(left) = deadline.checked_duration_since(Instant::now()) else { return Reply::refused(FAILED) };
                reply = entry.done.wait_timeout(reply, left).unwrap_or_else(PoisonError::into_inner).0;
            }
            return reply.clone().unwrap_or_default();
        }
        let mut reply = self.decide(&delivery);
        reply.id.clone_from(&delivery.id);
        if reply.status == HELD {
            // Held words wait for the person at the owner, once however often they are sent again; a resend after the policy changes is decided afresh.
            let mut state = self.lock();
            state.held.retain(|each| each.id != delivery.id);
            state.held.push_back(delivery.clone());
            while state.held.len() > HELD_CAP {
                state.held.pop_front();
            }
            state.forget(&delivery.id);
        } else if !is_final(&reply) {
            // A failure that may pass, or a session another program has for now, is no answer to keep: the same id sent again is tried again.
            self.lock().forget(&delivery.id);
        }
        *entry.reply.lock().unwrap_or_else(PoisonError::into_inner) = Some(reply.clone());
        entry.done.notify_all();
        (self.log)(format!(
            "shared sessions: deliver session={} from={} status={} detail={} chars={chars}",
            delivery.session, delivery.from, reply.status, reply.detail
        ));
        reply
    }

    // The whole of the owner's side: its inbound rule, then its loop brake for words a model chose or that continue a chain, then its queue.
    // Nothing reaches the queue without passing the first two.
    fn decide(&self, delivery: &Delivery) -> Reply {
        match self.owner.inbound(&delivery.session) {
            Policy::Accept => {}
            Policy::Refuse => return Reply::refused(INBOUND_REFUSED),
            Policy::Hold if !self.owner.keeps_held() => return Reply::refused(NO_APPROVAL_PLACE),
            Policy::Hold => return Reply { v: 1, status: HELD.to_owned(), detail: INBOUND_HELD.to_owned(), ..Reply::default() },
        }
        // Only `person` at hop 0 can be the person's own turn (a host sends it for the person-only typing op alone), so the hop limit and the brake apply to every frame that continues a chain.
        if delivery.hops > MAX_HOPS {
            return Reply::refused(LOOP);
        }
        let counted = delivery.hops > 0 || delivery.by == "sylo";
        if counted && self.owner.admit(delivery).is_err() {
            return Reply::refused(LOOP);
        }
        match self.owner.queue(delivery) {
            Ok(status) => Reply::status(if status == TAKEN { TAKEN } else { QUEUED }),
            Err(error) => {
                if counted {
                    self.owner.refund(delivery);
                }
                Reply::refused(match error {
                    QueueError::UnknownSession => UNKNOWN_SESSION,
                    QueueError::RunningElsewhere => RUNNING_ELSEWHERE,
                    QueueError::Failed => FAILED,
                })
            }
        }
    }

    fn claim(&self, id: &str) -> (Arc<Entry>, bool) {
        let mut state = self.lock();
        let now = Instant::now();
        while let Some(oldest) = state.order.front().cloned() {
            let fresh = state.seen.get(&oldest).is_some_and(|entry| now.duration_since(entry.at) < DEDUPE_KEEP);
            if fresh && state.order.len() <= DEDUPE_CAP {
                break;
            }
            state.order.pop_front();
            state.seen.remove(&oldest);
        }
        if let Some(entry) = state.seen.get(id) {
            return (Arc::clone(entry), false);
        }
        let entry = Arc::new(Entry { at: now, reply: Mutex::new(None), done: Condvar::new() });
        state.seen.insert(id.to_owned(), Arc::clone(&entry));
        state.order.push_back(id.to_owned());
        (entry, true)
    }
}

/// A loop brake for words a model chose: at most `most` a minute for one session. A delivery that did not land is given back.
pub struct Brake {
    most: usize,
    seen: Mutex<HashMap<String, VecDeque<Instant>>>,
}

impl Brake {
    pub fn new(most: usize) -> Self {
        Self { most, seen: Mutex::default() }
    }

    pub fn admit(&self, session: &str) -> Result<(), TooMany> {
        let mut seen = self.seen.lock().unwrap_or_else(PoisonError::into_inner);
        let now = Instant::now();
        let times = seen.entry(session.to_owned()).or_default();
        while times.front().is_some_and(|at| now.duration_since(*at) >= Duration::from_secs(60)) {
            times.pop_front();
        }
        if times.len() >= self.most {
            return Err(TooMany);
        }
        times.push_back(now);
        if seen.len() > 256 {
            seen.retain(|_, times| !times.is_empty());
        }
        Ok(())
    }

    pub fn refund(&self, session: &str) {
        if let Some(times) = self.seen.lock().unwrap_or_else(PoisonError::into_inner).get_mut(session) {
            times.pop_back();
        }
    }
}

/// `hosts/<host>.json`: the process that serves a host's endpoint.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct HostRecord {
    pub v: u32,
    pub host: String,
    pub pid: i32,
    #[serde(rename = "procStart")]
    pub proc_start: i64,
    pub endpoint: String,
    pub proto: u32,
    /// The ops beyond `deliver` and `rename` this host's endpoint takes (`release`, for a move of a session it owns). Absent from an older host's record.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub ops: Vec<String>,
}

impl HostRecord {
    /// Whether the record's process still exists as the one that wrote it.
    pub fn live(&self) -> bool {
        proc_start(self.pid).is_some_and(|start| start == self.proc_start)
    }
}

/// The record of a host word, when it is there, is the person's own private file and says what it should.
pub fn read_host(root: &Path, config: &Path, host: &str) -> Option<HostRecord> {
    if !HOSTS.contains(&host) {
        return None;
    }
    let dir = hosts_dir_in(root, config, false).ok()?;
    let mut file = open_private(&dir.join(format!("{host}.json")), false, false).ok()?;
    let mut bytes = Vec::new();
    (&mut file).take(4097).read_to_end(&mut bytes).ok()?;
    let record: HostRecord = serde_json::from_slice(&bytes).ok().filter(|_| bytes.len() <= 4096)?;
    (record.v == 1 && record.host == host && record.pid > 0).then_some(record)
}

/// A host's endpoint and its record, until dropped.
pub struct Registration {
    pub listener: UnixListener,
    root: PathBuf,
    config: PathBuf,
    host: &'static str,
    record: PathBuf,
    socket: PathBuf,
}

/// Makes the host's endpoint (`socket_path`, 0600) and writes its record. It refuses a folder wider than the person and a host that already answers on its socket.
pub fn listen(root: &Path, config: &Path, host: &'static str) -> io::Result<Registration> {
    listen_with(root, config, host, &[])
}

/// [`listen`] for a host that takes ops beyond `deliver` and `rename` (`ops`, written to its record: a peer reads them to know a move can be asked of it).
pub fn listen_with(root: &Path, config: &Path, host: &'static str, ops: &[&str]) -> io::Result<Registration> {
    if !HOSTS.contains(&host) {
        return Err(io::Error::other("not a host word"));
    }
    let dir = hosts_dir_in(root, config, true)?;
    socket_dir(true)?;
    let socket = socket_path(config, host);
    if socket.as_os_str().len() > MAX_SOCKET_PATH {
        return Err(io::Error::other("the endpoint's path is longer than a socket holds"));
    }
    if UnixStream::connect(&socket).is_ok() {
        return Err(io::Error::other("this host already serves its endpoint"));
    }
    let _ = fs::remove_file(&socket);
    let listener = UnixListener::bind(&socket)?;
    fs::set_permissions(&socket, fs::Permissions::from_mode(0o600))?;
    let pid = i32::try_from(std::process::id()).map_err(io::Error::other)?;
    let record = HostRecord {
        v: 1,
        host: host.to_owned(),
        pid,
        proc_start: proc_start(pid).unwrap_or(0),
        endpoint: socket.to_string_lossy().into_owned(),
        proto: 1,
        ops: ops.iter().map(|op| (*op).to_owned()).collect(),
    };
    let path = dir.join(format!("{host}.json"));
    let temporary = dir.join(format!("{host}.json.{pid}.tmp"));
    let written = (|| {
        let mut file = fs::OpenOptions::new().write(true).create(true).truncate(true).mode(0o600).custom_flags(libc::O_NOFOLLOW).open(&temporary)?;
        file.write_all(&serde_json::to_vec(&record).map_err(io::Error::other)?)?;
        file.sync_all()?;
        fs::rename(&temporary, &path)
    })();
    if let Err(error) = written {
        let _ = fs::remove_file(&temporary);
        return Err(error);
    }
    Ok(Registration { listener, root: root.to_owned(), config: config.to_owned(), host, record: path, socket })
}

impl Drop for Registration {
    // A successor that took the place over (its record names its own pid) keeps its record and socket: only what this process made is removed.
    fn drop(&mut self) {
        let mine = read_host(&self.root, &self.config, self.host).is_none_or(|record| u32::try_from(record.pid).is_ok_and(|pid| pid == std::process::id()));
        if mine {
            let _ = fs::remove_file(&self.record);
            let _ = fs::remove_file(&self.socket);
        }
    }
}

/// Asks the live host `to` to deliver or rename. It connects only to the socket in that host's record and believes it only when the process at the other end is the one the
/// record names.
pub fn send(root: &Path, config: &Path, from: &str, to: &str, mut request: Request) -> io::Result<Reply> {
    if !HOSTS.contains(&from) || !HOSTS.contains(&to) {
        return Err(io::Error::other("not a host word"));
    }
    let record = read_host(root, config, to).filter(HostRecord::live).ok_or_else(|| io::Error::other("that host is not running"))?;
    // The socket named by the record is only ever this host's own.
    if Path::new(&record.endpoint) != socket_path(config, to) {
        return Err(io::Error::other("the record names another endpoint"));
    }
    let mut connection = UnixStream::connect(&record.endpoint)?;
    connection.set_read_timeout(Some(CONN_DEADLINE))?;
    connection.set_write_timeout(Some(CONN_DEADLINE))?;
    let mine = peer_cred(&connection).is_some_and(|(pid, uid)| pid == record.pid && uid == my_uid());
    if !mine {
        return Err(io::Error::other("the endpoint is not that host's"));
    }
    request.v = 1;
    request.from = from.to_owned();
    let mut body = serde_json::to_vec(&request).map_err(io::Error::other)?;
    if body.len() >= MAX_FRAME {
        return Err(io::Error::other("request too large"));
    }
    body.push(b'\n');
    connection.write_all(&body)?;
    let mut line = Vec::new();
    io::BufReader::new((&connection).take(MAX_FRAME as u64)).read_until(b'\n', &mut line)?;
    serde_json::from_slice(&line).map_err(io::Error::other)
}

// One line of at most MAX_FRAME bytes, read as a request.
fn read_frame(connection: &UnixStream) -> Option<Request> {
    let mut line = Vec::new();
    io::BufReader::new(connection.take(MAX_FRAME as u64 + 1)).read_until(b'\n', &mut line).ok()?;
    if line.is_empty() || line.len() > MAX_FRAME {
        return None;
    }
    serde_json::from_slice(&line).ok()
}

// The settings files `crossSessionInbound` is read from, in Claude Code's own order: the managed file, which nothing below tightens; the person's, in the settings folder; and the
// session's folder's own, which may only tighten.
fn policy_of(path: &Path) -> Option<Policy> {
    fs::metadata(path).ok().filter(|meta| meta.is_file() && meta.len() <= (1 << 20))?;
    let bytes = fs::read(path).ok()?;
    let doc: serde_json::Value = serde_json::from_slice(&bytes).ok()?;
    match doc.get("crossSessionInbound")?.as_str()?.trim() {
        "accept" => Some(Policy::Accept),
        "hold" => Some(Policy::Hold),
        "refuse" => Some(Policy::Refuse),
        _ => None,
    }
}

/// The rule for words from another program into a session working in `folder`, from the managed settings, the person's `config` folder and the folder's own `.claude`. A folder
/// that is not known holds, and so does a rule that is not set or not understood: nothing is accepted that nobody said to accept.
pub fn inbound_policy(config: &Path, folder: Option<&str>, managed: &[PathBuf]) -> Policy {
    let Some(folder) = folder.filter(|folder| !folder.is_empty()) else { return Policy::Hold };
    if let Some(policy) = managed.iter().find_map(|path| policy_of(path)) {
        return policy;
    }
    let mut policy = policy_of(&config.join("settings.json")).unwrap_or(Policy::Hold);
    for name in ["settings.json", "settings.local.json"] {
        if let Some(tighter) = policy_of(&Path::new(folder).join(".claude").join(name)) {
            policy = policy.max(tighter);
        }
    }
    policy
}

/// Where Claude Code reads its managed settings from, on a system that has them.
pub fn managed_settings() -> Vec<PathBuf> {
    if cfg!(target_os = "macos") {
        vec![PathBuf::from("/Library/Application Support/ClaudeCode/managed-settings.json")]
    } else {
        vec![PathBuf::from("/etc/claude-code/managed-settings.json")]
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    // A folder under a short path: a socket's path is limited, and a test's temporary folder is longer.
    struct TempDir(PathBuf);

    impl TempDir {
        fn new(_: &str) -> Self {
            static N: AtomicUsize = AtomicUsize::new(0);
            let path = PathBuf::from(format!("/tmp/sse{}-{}", std::process::id(), N.fetch_add(1, Ordering::SeqCst)));
            fs::create_dir_all(&path).unwrap();
            Self(path)
        }

        fn path(&self) -> &Path {
            &self.0
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    const S: &str = "11111111-2222-4333-8444-555555555555";
    const ID: &str = "aaaaaaaa-2222-4333-8444-555555555555";

    struct Fake {
        policy: Mutex<Policy>,
        queued: Mutex<Vec<(String, String)>>,
        brake: Brake,
        folder_known: bool,
        admitted: AtomicUsize,
        // What the next queue answers when it is not a success, and whether this owner has a place to approve held words.
        fails: Mutex<Option<QueueError>>,
        keeps: bool,
    }

    impl Owner for Arc<Fake> {
        fn inbound(&self, _: &str) -> Policy {
            if self.folder_known { *self.policy.lock().unwrap() } else { Policy::Hold }
        }

        fn admit(&self, delivery: &Delivery) -> Result<(), TooMany> {
            self.admitted.fetch_add(1, Ordering::SeqCst);
            self.brake.admit(&delivery.session)
        }

        fn refund(&self, delivery: &Delivery) {
            self.brake.refund(&delivery.session);
        }

        fn queue(&self, delivery: &Delivery) -> Result<&'static str, QueueError> {
            if let Some(error) = self.fails.lock().unwrap().take() {
                return Err(error);
            }
            self.queued.lock().unwrap().push((delivery.id.clone(), delivery.text.reveal().to_owned()));
            Ok(QUEUED)
        }

        fn keeps_held(&self) -> bool {
            self.keeps
        }
    }

    fn fake(policy: Policy, folder_known: bool) -> Arc<Fake> {
        Arc::new(Fake {
            policy: Mutex::new(policy),
            queued: Mutex::default(),
            brake: Brake::new(2),
            folder_known,
            admitted: AtomicUsize::new(0),
            fails: Mutex::new(None),
            keeps: true,
        })
    }

    // A short place: a socket's path is limited and a test's temporary folder is long.
    struct Rig {
        _dir: TempDir,
        root: PathBuf,
        config: PathBuf,
        server: Arc<Server>,
        _registration: Registration,
        _client: Registration,
        logged: Arc<Mutex<String>>,
    }

    fn rig(owner: &Arc<Fake>) -> Rig {
        let dir = TempDir::new("ep");
        let root = dir.path().join("ss");
        let config = dir.path().join("c");
        fs::create_dir_all(&config).unwrap();
        let logged = Arc::new(Mutex::new(String::new()));
        let sink = Arc::clone(&logged);
        let server = Server::new(&root, &config, "remote-dev", Box::new(Arc::clone(owner)), Box::new(move |line| sink.lock().unwrap().push_str(&line)));
        let registration = server.serve(listen(&root, &config, "remote-dev").expect("listens"));
        // The peer is this process too: its record names the pid the kernel will report.
        let client = listen(&root, &config, "rs-dev").expect("the peer's own record");
        Rig { _dir: dir, root, config, server, _registration: registration, _client: client, logged }
    }

    fn deliver(rig: &Rig, id: &str, text: &str, by: &str, hops: u32) -> Reply {
        let request = Request { op: "deliver".into(), id: id.into(), session: S.into(), text: Words::new(text), by: by.into(), hops, ..Request::default() };
        send(&rig.root, &rig.config, "rs-dev", "remote-dev", request).expect("a reply")
    }

    #[test]
    fn a_failure_or_running_elsewhere_is_no_answer_to_keep_but_a_policy_refusal_is() {
        let owner = fake(Policy::Accept, true);
        let rig = rig(&owner);
        *owner.fails.lock().unwrap() = Some(QueueError::Failed);
        assert_eq!(deliver(&rig, ID, "again", "person", 0).detail, FAILED);
        // The same id sent again is tried again, and lands once.
        assert_eq!(deliver(&rig, ID, "again", "person", 0).status, QUEUED);
        assert_eq!(owner.queued.lock().unwrap().len(), 1);
        let other = "dddddddd-2222-4333-8444-555555555555";
        *owner.fails.lock().unwrap() = Some(QueueError::RunningElsewhere);
        assert_eq!(deliver(&rig, other, "x", "person", 0).detail, RUNNING_ELSEWHERE);
        assert_eq!(deliver(&rig, other, "x", "person", 0).status, QUEUED);
        // A refusal of the owner's rule is its word and stays.
        *owner.policy.lock().unwrap() = Policy::Refuse;
        let third = "eeeeeeee-2222-4333-8444-555555555555";
        assert_eq!(deliver(&rig, third, "x", "person", 0).detail, INBOUND_REFUSED);
        *owner.policy.lock().unwrap() = Policy::Accept;
        assert_eq!(deliver(&rig, third, "x", "person", 0).detail, INBOUND_REFUSED, "the first answer");
    }

    #[test]
    fn held_words_sent_again_are_held_once_and_decided_afresh() {
        let owner = fake(Policy::Hold, true);
        let rig = rig(&owner);
        assert_eq!(deliver(&rig, ID, "kept", "person", 0).status, HELD);
        assert_eq!(deliver(&rig, ID, "kept", "person", 0).status, HELD);
        assert_eq!(rig.server.held().len(), 1, "one held entry for one id");
        let state = rig.server.lock();
        assert!(state.order.iter().all(|id| state.seen.contains_key(id)), "the order names only answers kept");
        drop(state);
        *owner.policy.lock().unwrap() = Policy::Accept;
        assert_eq!(deliver(&rig, ID, "kept", "person", 0).status, QUEUED);
    }

    #[test]
    fn an_owner_with_no_place_to_approve_refuses_what_it_would_hold() {
        let owner = Arc::new(Fake { keeps: false, ..Arc::try_unwrap(fake(Policy::Hold, true)).unwrap_or_else(|_| unreachable!()) });
        let rig = rig(&owner);
        let reply = deliver(&rig, ID, "words", "person", 0);
        assert_eq!((reply.status.as_str(), reply.detail.as_str()), (REFUSED, NO_APPROVAL_PLACE), "{reply:?}");
        assert!(rig.server.held().is_empty() && owner.queued.lock().unwrap().is_empty());
    }

    #[test]
    fn peer_words_follow_the_owners_rule_and_are_queued_once_per_id() {
        let owner = fake(Policy::Accept, true);
        let rig = rig(&owner);
        let first = deliver(&rig, ID, "hello there", "person", 0);
        assert_eq!((first.status.as_str(), first.id.as_str()), (QUEUED, ID), "{first:?}");
        // A replay of the id is answered with the first answer and is not queued twice.
        assert_eq!(deliver(&rig, ID, "hello there", "person", 0), first);
        assert_eq!(owner.queued.lock().unwrap().len(), 1);
        *owner.policy.lock().unwrap() = Policy::Refuse;
        let refused = deliver(&rig, "bbbbbbbb-2222-4333-8444-555555555555", "x", "person", 0);
        assert_eq!((refused.status.as_str(), refused.detail.as_str()), (REFUSED, INBOUND_REFUSED));
        *owner.policy.lock().unwrap() = Policy::Hold;
        let held = deliver(&rig, "cccccccc-2222-4333-8444-555555555555", "kept words", "person", 0);
        assert_eq!((held.status.as_str(), held.detail.as_str()), (HELD, INBOUND_HELD));
        assert_eq!(owner.queued.lock().unwrap().len(), 1, "a held or refused frame reaches no queue");
        // Held words are kept for the person, and a resend after the rule changed is decided afresh.
        assert_eq!(rig.server.held().iter().map(|held| held.text.reveal().to_owned()).collect::<Vec<_>>(), ["kept words"]);
        let log = rig.logged.lock().unwrap().clone();
        assert!(log.contains("status=queued") && !log.contains("hello there") && !log.contains("kept words"), "the log carries no words: {log}");
        *owner.policy.lock().unwrap() = Policy::Accept;
        assert_eq!(deliver(&rig, "cccccccc-2222-4333-8444-555555555555", "kept words", "person", 0).status, QUEUED);
    }

    #[test]
    fn a_session_whose_folder_is_unknown_holds_and_nothing_is_queued() {
        let owner = fake(Policy::Accept, false);
        let rig = rig(&owner);
        assert_eq!(deliver(&rig, ID, "hi", "person", 0).status, HELD);
        assert!(owner.queued.lock().unwrap().is_empty());
    }

    #[test]
    fn the_hop_limit_and_the_brake_apply_to_every_frame_that_continues_a_chain() {
        let owner = fake(Policy::Accept, true);
        let rig = rig(&owner);
        let id = |n: u8| format!("{n:02x}000000-2222-4333-8444-555555555555");
        assert_eq!(deliver(&rig, &id(1), "a", "person", MAX_HOPS + 1).detail, LOOP, "too long a chain, whatever `by` says");
        assert_eq!(owner.admitted.load(Ordering::SeqCst), 0);
        // Words from a person with no hops are not counted; a model's are, and the brake (two a minute here) refuses the third.
        assert_eq!(deliver(&rig, &id(2), "a", "person", 0).status, QUEUED);
        assert_eq!(owner.admitted.load(Ordering::SeqCst), 0);
        assert_eq!(deliver(&rig, &id(3), "b", "sylo", 0).status, QUEUED);
        assert_eq!(deliver(&rig, &id(4), "c", "person", 1).status, QUEUED, "a person's words that continue a chain are counted");
        assert_eq!(deliver(&rig, &id(5), "d", "sylo", 0).detail, LOOP);
        assert_eq!(owner.queued.lock().unwrap().len(), 3);
    }

    #[test]
    fn a_host_that_takes_a_release_says_so_in_its_record() {
        let dir = TempDir::new("ops");
        let (root, config) = (dir.path().join("ss"), dir.path().join("c"));
        fs::create_dir_all(&config).unwrap();
        let _mine = listen_with(&root, &config, "remote-dev", &["release"]).expect("this host's record");
        assert_eq!(read_host(&root, &config, "remote-dev").expect("record").ops, ["release"]);
        let _peer = listen(&root, &config, "rs-dev").expect("a peer with none");
        assert!(read_host(&root, &config, "rs-dev").expect("record").ops.is_empty());
    }

    #[test]
    fn bad_frames_unknown_ops_and_peers_that_are_not_the_record_are_refused() {
        let owner = fake(Policy::Accept, true);
        let rig = rig(&owner);
        let ask = |request: Request| send(&rig.root, &rig.config, "rs-dev", "remote-dev", request).expect("a reply");
        let base = Request { op: "deliver".into(), id: ID.into(), session: S.into(), text: Words::new("x"), by: "person".into(), ..Request::default() };
        assert_eq!(ask(Request { op: "composer".into(), ..base.clone() }).detail, UNKNOWN_OP);
        assert_eq!(ask(Request { session: "../x".into(), ..base.clone() }).detail, BAD_FRAME);
        assert_eq!(ask(Request { id: "not-a-uuid".into(), ..base.clone() }).detail, BAD_FRAME);
        assert_eq!(ask(Request { text: Words::new("é".repeat(MAX_TEXT + 1)), ..base.clone() }).detail, BAD_FRAME);
        assert_eq!(ask(Request { by: "owner".into(), ..base.clone() }).detail, BAD_FRAME);
        assert_eq!(ask(Request { attachments: vec![serde_json::json!({"path": "/x"})], ..base.clone() }).detail, ATTACHMENTS);
        assert!(owner.queued.lock().unwrap().is_empty());
        // A frame that names a host whose record is not this process, or that names the server's own word, is no peer.
        let mut raw = UnixStream::connect(socket_path(&rig.config, "remote-dev")).unwrap();
        raw.write_all(b"{\"v\":1,\"op\":\"rename\",\"from\":\"remote-dev\",\"session\":\"11111111-2222-4333-8444-555555555555\",\"title\":\"x\"}\n").unwrap();
        let mut line = String::new();
        io::BufReader::new(raw).read_line(&mut line).unwrap();
        assert!(line.contains(PEER), "{line}");
        let mut raw = UnixStream::connect(socket_path(&rig.config, "remote-dev")).unwrap();
        // The server stops reading one byte past the limit and closes, so either write may meet a closed socket: a broken pipe here is the refusal too.
        let _ = raw.write_all(&vec![b'a'; MAX_FRAME + 10]);
        let _ = raw.write_all(b"\n");
        let mut line = String::new();
        let _ = io::BufReader::new(raw).read_line(&mut line);
        assert!(line.contains(BAD_FRAME) || line.is_empty(), "an oversize frame is refused: {line}");
        // A record naming another pid is not the peer.
        let dir = hosts_dir_in(&rig.root, &rig.config, false).unwrap();
        let path = dir.join("rs-dev.json");
        let mut record: HostRecord = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        record.pid = 1;
        fs::write(&path, serde_json::to_vec(&record).unwrap()).unwrap();
        assert!(send(&rig.root, &rig.config, "rs-dev", "remote-dev", base).map_or(true, |reply| reply.detail == PEER));
    }

    #[test]
    fn a_rename_writes_the_index_title_for_a_known_session_and_nothing_else() {
        let owner = fake(Policy::Accept, true);
        let rig = rig(&owner);
        let rename = |title: &str| {
            let request = Request { op: "rename".into(), session: S.into(), title: Words::new(title), ..Request::default() };
            send(&rig.root, &rig.config, "rs-dev", "remote-dev", request).expect("a reply")
        };
        assert_eq!(rename("Plan the move").detail, UNKNOWN_SESSION, "the index holds only what a program wrote");
        index::set_title(&rig.root, &rig.config, S, "remote-dev", "First", 1).unwrap();
        assert_eq!(rename("Plan the move").status, OK);
        assert_eq!(index::title_of(&rig.root, &rig.config, S).as_deref(), Some("Plan the move"));
        assert!(owner.queued.lock().unwrap().is_empty());
    }

    #[test]
    fn frames_and_replies_print_no_words_and_a_wide_folder_is_refused() {
        let request = Request { text: Words::new("secret plans"), title: Words::new("secret title"), ..Request::default() };
        let shown = format!(
            "{request:?} {:?}",
            Delivery { from: "rs".into(), id: ID.into(), session: S.into(), text: Words::new("secret"), by: "person".into(), hops: 0 }
        );
        assert!(!shown.contains("secret"), "{shown}");
        assert!(shown.contains("12 chars"));
        let dir = TempDir::new("ep");
        let (root, config) = (dir.path().join("ss"), dir.path().join("c"));
        fs::create_dir_all(&config).unwrap();
        let first = listen(&root, &config, "rs-dev").unwrap();
        let hosts = hosts_dir_in(&root, &config, false).unwrap();
        let mode = |path: &Path| fs::metadata(path).unwrap().permissions().mode() & 0o777;
        assert_eq!((mode(&hosts), mode(&socket_path(&config, "rs-dev")), mode(&hosts.join("rs-dev.json"))), (0o700, 0o600, 0o600));
        assert!(listen(&root, &config, "rs-dev").is_err(), "a host that serves already is not served twice");
        drop(first);
        assert!(!socket_path(&config, "rs-dev").exists() && !hosts.join("rs-dev.json").exists());
        fs::set_permissions(&hosts, fs::Permissions::from_mode(0o755)).unwrap();
        assert!(listen(&root, &config, "rs-dev").is_err(), "a folder open to others is refused");
        assert!(listen(&root, &config, "mac").is_err());
    }

    // The real Go endpoint of Sylo RS (host `rs-dev`), tried with this client: only when `SYLO_RS_ENDPOINT` names a binary that serves it with an owner that writes each delivery it lets
    // through to a file (built from sylo3-rs's `pod/internal/sharedsessions`). The owner is the rig's; the endpoint, its frames, its record and its socket path are Sylo RS's own.
    #[test]
    fn the_go_endpoint_of_sylo_rs_answers_the_frames_this_client_sends() {
        let Some(binary) = std::env::var_os("SYLO_RS_ENDPOINT") else { return };
        use std::process::{Command, Stdio};
        let dir = TempDir::new("go");
        let home = dir.path().join("h");
        let (root, config) = (super::super::root(&home), home.join("c"));
        fs::create_dir_all(&config).unwrap();
        let (log, policy) = (dir.path().join("log"), dir.path().join("policy"));
        fs::write(&policy, "accept").unwrap();
        let _mine = listen(&root, &config, "remote-dev").expect("this host's record");
        let mut child = Command::new(binary)
            .env("HOME", &home)
            .env_remove("XDG_STATE_HOME")
            .args([config.as_os_str(), log.as_os_str(), policy.as_os_str()])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .expect("the rig starts");
        let mut ready = String::new();
        io::BufReader::new(child.stdout.take().unwrap()).read_line(&mut ready).unwrap();
        assert_eq!(ready.trim(), "ready");
        let record = read_host(&root, &config, "rs-dev").expect("the endpoint's record");
        assert!(record.endpoint.len() <= MAX_SOCKET_PATH && Path::new(&record.endpoint) == socket_path(&config, "rs-dev"), "{record:?}");
        let ask = |id: &str, text: &str, by: &str, hops: u32| {
            let request = Request { op: "deliver".into(), id: id.into(), session: S.into(), text: Words::new(text), by: by.into(), hops, ..Request::default() };
            send(&root, &config, "remote-dev", "rs-dev", request).expect("a reply")
        };
        let lines = || fs::read_to_string(&log).unwrap_or_default().lines().map(String::from).collect::<Vec<_>>();
        let taken = ask(ID, "one turn later", "person", 0);
        assert_eq!((taken.status.as_str(), taken.id.as_str()), (TAKEN, ID), "{taken:?}");
        assert_eq!(lines(), [format!("{ID} {S} person one turn later")]);
        // The same id again is the first answer, and the owner heard it once.
        assert_eq!(ask(ID, "one turn later", "person", 0).status, TAKEN);
        assert_eq!(lines().len(), 1, "delivered exactly once");
        // The owner's rule decides: hold, then refuse; neither reaches its queue.
        fs::write(&policy, "hold").unwrap();
        let held = ask("bbbbbbbb-2222-4333-8444-555555555555", "wait", "sylo", 0);
        assert_eq!((held.status.as_str(), held.detail.as_str()), (HELD, INBOUND_HELD), "{held:?}");
        fs::write(&policy, "refuse").unwrap();
        let refused = ask("cccccccc-2222-4333-8444-555555555555", "no", "sylo", 0);
        assert_eq!((refused.status.as_str(), refused.detail.as_str()), (REFUSED, INBOUND_REFUSED), "{refused:?}");
        fs::write(&policy, "accept").unwrap();
        let looped = ask("dddddddd-2222-4333-8444-555555555555", "again", "sylo", MAX_HOPS + 1);
        assert_eq!((looped.status.as_str(), looped.detail.as_str()), (REFUSED, LOOP), "{looped:?}");
        assert_eq!(lines().len(), 1, "nothing but the first delivery reached the queue");
        drop(child.stdin.take());
        let _ = child.wait();
    }

    // A user name of any length: the index folder's own socket path would pass what a socket holds, and the endpoint is on the short path its record names.
    #[test]
    fn the_endpoint_listens_on_a_short_path_whatever_the_home_folder() {
        let dir = TempDir::new("ep");
        let root = dir.path().join("a-user-name-that-is-much-longer-than-a-socket-path-can-hold").join("Library/Application Support/Sylo/shared-sessions");
        let config = dir.path().join("c");
        fs::create_dir_all(&config).unwrap();
        let long = root.join(super::super::cfg_name(&config)).join("hosts").join("remote-dev.sock");
        assert!(long.as_os_str().len() > MAX_SOCKET_PATH, "the long path is long: {}", long.as_os_str().len());
        let registration = listen(&root, &config, "rs-dev").expect("a long home folder listens");
        let record = read_host(&root, &config, "rs-dev").expect("its record");
        assert!(record.endpoint.len() <= MAX_SOCKET_PATH && Path::new(&record.endpoint) == socket_path(&config, "rs-dev"), "{record:?}");
        drop(registration);
    }

    #[test]
    fn the_inbound_rule_is_read_from_settings_and_a_folder_may_only_tighten() {
        let dir = TempDir::new("ep");
        let (config, work, managed) = (dir.path().join("c"), dir.path().join("w"), dir.path().join("managed.json"));
        fs::create_dir_all(work.join(".claude")).unwrap();
        fs::create_dir_all(&config).unwrap();
        let work_text = work.to_str().unwrap();
        assert_eq!(inbound_policy(&config, None, &[]), Policy::Hold, "an unknown folder holds");
        assert_eq!(inbound_policy(&config, Some(work_text), &[]), Policy::Hold, "unset holds");
        fs::write(config.join("settings.json"), r#"{"crossSessionInbound":"accept"}"#).unwrap();
        assert_eq!(inbound_policy(&config, Some(work_text), &[]), Policy::Accept);
        fs::write(work.join(".claude/settings.local.json"), r#"{"crossSessionInbound":"refuse"}"#).unwrap();
        assert_eq!(inbound_policy(&config, Some(work_text), &[]), Policy::Refuse, "the folder tightens");
        fs::write(config.join("settings.json"), r#"{"crossSessionInbound":"hold"}"#).unwrap();
        fs::write(work.join(".claude/settings.local.json"), r#"{"crossSessionInbound":"accept"}"#).unwrap();
        assert_eq!(inbound_policy(&config, Some(work_text), &[]), Policy::Hold, "the folder never loosens");
        fs::write(&managed, r#"{"crossSessionInbound":"accept"}"#).unwrap();
        assert_eq!(inbound_policy(&config, Some(work_text), std::slice::from_ref(&managed)), Policy::Accept, "managed is not negotiable");
        fs::write(config.join("settings.json"), r#"{"crossSessionInbound":"maybe"}"#).unwrap();
        assert_eq!(inbound_policy(&config, Some(work_text), &[]), Policy::Hold, "an unreadable value is not accept");
    }

    #[test]
    fn this_process_started_when_the_kernel_says_and_a_dead_pid_has_no_start() {
        let pid = i32::try_from(std::process::id()).unwrap();
        assert!(proc_start(pid).is_some_and(|start| start > 0));
        assert_eq!(proc_start(pid), proc_start(pid));
        assert_eq!(proc_start(0), None);
        assert_eq!(proc_start(-5), None);
    }
}
