//! The data plane's channels on the host (device-host change `host-data-plane`): `session` (a live stream), `page`, `blob` and `list`.
//!
//! The table of channels is **host state, not link state**: a dropped link leaves every channel and its cursor where they are, [`Plane::announce`]
//! lists them in the next `host_hello`, and the server resumes each from `(epoch, seq)` with no backfill. A channel lives while the server renews it
//! (any `data_credit`, even of zero bytes, or the link coming back) within 90 s. Each channel has a byte credit the server tops up; at zero the
//! channel's frames are held, never dropped. At most 64 session channels and 16 page or blob channels at once; past that `busy`.
//!
//! The plane's lock is held to read or store state and to send, never over a file, a scan or the gate. An open is two steps, [`Plane::begin`] in the order the
//! frames came and [`Opening::finish`] on any thread, and the plane keeps what comes for the channel in between, so its callers need keep no order of their own.
//!
//! Admission is the host's own read check, once per open, through [`Gate`]. Nothing on the plane carries a scope: an argument the frame does not
//! list is refused by the codec before it reaches here.

use std::collections::{HashMap, VecDeque};
use std::path::PathBuf;
use std::sync::{Arc, Mutex, PoisonError, Weak, mpsc};
use std::time::{Duration, Instant};

use serde_json::{Value, json};

use super::super::attach::{self, Inflight, Kind, Opened, Refusal};
use super::backfill;
use super::blocks::{Block, StreamState};
use super::cursor::{self, Cursor, Fit};
use super::emit::{Emitter, KeyOf};
use super::index::{self, LineIndex, Side};
use super::notes;
use super::registry::{Entry, Registry};
use super::watch::{Token, Watch};
use crate::wire::{DATA_CREDIT, DataClose, DataCredit, DataOpen, DataStream, PING};

pub const MAX_SESSIONS: usize = 64;
pub const MAX_ONE_SHOTS: usize = 16;
pub const LEASE_MS: u64 = 90_000;
/// The most `attach_put` channels open at once, past which `busy`.
pub const MAX_PUTS: usize = 8;
/// The most a session or list channel holds while it cannot send.
const HELD_MAX: usize = 8 * 1024 * 1024;
pub const HEARTBEAT_MS: u64 = 30_000;
/// How often an open channel is judged again: what the person turns off or denies ends its channels within this long.
pub const RECHECK_MS: u64 = 5_000;
/// A byte part of a blob is at most this long.
pub const PART_MAX: usize = 900 * 1024;
/// The most sessions a list channel carries: R1's frame holds 500 upserts.
pub const MAX_LIST_ROWS: usize = 500;

/// The state of a session this host started whose transcript is not written yet.
pub const STARTING: &str = "starting";

/// What the host admitted: where the transcript is and how to read it.
pub struct Admitted {
    pub path: PathBuf,
    pub codex: bool,
    pub title: String,
    pub state: String,
    pub model: Option<String>,
}

/// The host's own checks, which the plane never makes itself: whether a session may be read (rule 36), what a file named by a transcript is.
pub trait Gate: Send + Sync {
    /// Refusal codes: `not_found`, `denied`.
    fn admit(&self, session: &str, task: Option<&str>) -> Result<Admitted, &'static str>;
    /// Whether a registry record's session is listed.
    fn listable(&self, entry: &Entry) -> bool;
    /// Whether `admit` would still admit it: asked for every open channel at each recheck, so a gate may skip the work of a title.
    fn permits(&self, session: &str, task: Option<&str>) -> bool {
        self.admit(session, task).is_ok()
    }
    /// The sessions a list channel carries, when the gate knows them itself (every folder of the program, record or not); none leaves the registry's.
    fn listing(&self) -> Option<Vec<Entry>> {
        None
    }
    /// Where a session is now, when the gate knows it; none leaves the registry's word.
    fn state_of(&self, _session: &str) -> Option<String> {
        None
    }
    /// Whether anything may be read now (the host is linked, not paused, Remote on). Asked while channels are open, so a pause or Remote off ends them.
    fn serving(&self) -> bool {
        true
    }
    /// The checks the opening part of `code_session_attach` makes, once, for an `attach_put` (device-host change `host-attach-put`): the session is one of the person's own
    /// inside the folder they approved, the host keeps a place for files, Remote is on and the host is not paused. Gives the session's own folder (canonical) the file is held
    /// for. Refusal codes: `not_found`, `outside_folders`, `denied`, `unsupported`.
    fn attach_check(&self, _session: &str, _folder: &str) -> Result<String, &'static str> {
        Err("unsupported")
    }
    /// Opens the file `admit` located, for reading. The default is a plain open; a gate that is a read's own opens as a read does.
    fn open(&self, path: &std::path::Path) -> std::io::Result<std::fs::File> {
        std::fs::File::open(path)
    }
    /// The folders the session works in, when the gate knows them: the only places a kept text file of a note is read from (`notes::read_kept`).
    fn session_folders(&self, _session: &str) -> Vec<String> {
        Vec::new()
    }
    /// A file a transcript names, read under the same check as `code_file_read`: its bytes and media type.
    fn open_path(&self, _session: &str, _path: &str) -> Result<(Vec<u8>, String), &'static str> {
        Err("denied")
    }
}

/// Where frames go: the host's link.
pub trait Port: Send + Sync {
    fn up(&self) -> bool;
    fn text(&self, frame: String);
    /// One byte part: the 12-byte header (version 1, flags bit 0 = last, two zero bytes, channel and part, big-endian) is made by the caller.
    fn binary(&self, message: Vec<u8>);
}

enum Out {
    Text(String),
    Part { part: u32, last: bool, bytes: Vec<u8> },
}

impl Out {
    fn weight(&self) -> i64 {
        match self {
            Self::Text(text) => text.len() as i64,
            Self::Part { bytes, .. } => bytes.len() as i64,
        }
    }
}

struct Sess {
    key: String,
    session: String,
    task: Option<String>,
    path: PathBuf,
    agent: Option<String>,
    codex: bool,
    token: Token,
    emitter: Emitter,
    cur: Cursor,
    last_state: String,
    /// A pump of this channel is reading outside the plane's lock; a file event that comes meanwhile sets `again`, so the reader goes round once more.
    pumping: bool,
    again: bool,
}

/// A file the server is handing the host in binary parts (`attach_put`): held here, in memory, until the last part makes it whole.
struct Put {
    session: String,
    attach: String,
    kind: Kind,
    name: String,
    total: usize,
    folder: String,
    /// The session's own folder as `attach_check` found it.
    canonical: String,
    bytes: Vec<u8>,
    /// The part number the next part must carry.
    next: u32,
}

enum Role {
    Session(Box<Sess>),
    OneShot,
    Put(Box<Put>),
    List { sent: HashMap<String, Value>, dirty: bool, last_ms: u64 },
}

struct Chan {
    role: Role,
    credit: i64,
    held: VecDeque<Out>,
    lease_until: u64,
}

/// An open that is reading outside the plane's lock, and what came for its channel meanwhile: a credit is added and a renewal kept for the moment it is seated;
/// a close, a pause or the end of everything is why it will not be (`over`).
struct Waiting {
    /// Which open of this number it is: one that was closed gives the number to the next, and must not take what came for that one.
    serial: u64,
    credit: i64,
    renewed: u64,
    over: Option<&'static str>,
}

/// The code of an open whose channel the server closed, or the link ended, while it read: it is told nothing.
pub const CLOSED: &str = "closed";

struct St {
    chans: HashMap<u32, Chan>,
    /// The channels being opened: taken in the order the frames came ([`Plane::begin`]), so a credit or a close is never ahead of its open on whatever thread reads.
    opening: HashMap<u32, Waiting>,
    opened: u64,
    store: cursor::Store,
    indexes: HashMap<PathBuf, LineIndex>,
    tokens: HashMap<Token, Vec<u32>>,
    list_token: Option<Token>,
    last_beat: u64,
    last_check: u64,
}

struct Inner {
    port: Arc<dyn Port>,
    gate: Arc<dyn Gate>,
    registry: Arc<Registry>,
    keys: Option<Arc<dyn KeyOf>>,
    watch: Mutex<Option<Watch>>,
    st: Mutex<St>,
    /// Held by the one list pass that builds the rows outside `st`, so two passes never apply their rows out of order.
    lists: Mutex<()>,
    pumped: Mutex<Option<PumpTold>>,
    /// Where a plane that runs its own threads asks for a list pass: the scan of the sessions is that thread's alone, so no open, file event or tick waits for it.
    lister: Option<mpsc::Sender<u64>>,
    /// Told what each list pass that scanned cost.
    listed: Mutex<Option<PumpTold>>,
    /// Told, in milliseconds, how long a batch that raised the person's words to `read` took from the file event to the port: the timing log of the receipt.
    timing: Mutex<Option<ReadLag>>,
}

/// Told the lag, in milliseconds, of a receipt raised to `read`.
pub type ReadLag = Arc<dyn Fn(u64) + Send + Sync>;

/// What one plane operation cost: the time it waited for the plane's lock, and the time it worked (reads, scans) outside it. Numbers only, for the timing log.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Timed {
    pub lock_wait_ms: u64,
    pub work_ms: u64,
}

/// Told the cost of each file-event push that sent frames.
pub type PumpTold = Arc<dyn Fn(Timed) + Send + Sync>;

fn since_ms(began: Instant) -> u64 {
    u64::try_from(began.elapsed().as_millis()).unwrap_or(u64::MAX)
}

/// A session channel's session and task, as the gate is asked about them.
type Seat = (String, Option<String>);

/// What a pump read outside the lock, to be applied under it.
struct Read {
    cur: Cursor,
    reset: bool,
    seq_before: u64,
    blocks: Vec<Block>,
    len: u64,
    state_now: String,
}

/// Makes a plane on another port that serves with this host's own gate, registry and keys (the window's own path to its host); it keeps no cursor file.
pub type MakePlane = Arc<dyn Fn(Arc<dyn Port>) -> Plane + Send + Sync>;

/// The data plane of one host.
#[derive(Clone)]
pub struct Plane {
    inner: Arc<Inner>,
}

/// A `data_open` whose channel the plane has taken ([`Plane::begin`]) and not yet read for. Dropped unfinished, it gives the channel back.
pub struct Opening {
    plane: Plane,
    open: DataOpen,
    serial: u64,
    now: u64,
    waited: Timed,
    done: bool,
}

impl Opening {
    /// Reads and answers: `ok`, the code it was refused with, or [`CLOSED`]. The slow part of an open, on whatever thread calls it.
    pub fn finish(mut self) -> (&'static str, Timed) {
        let mut t = self.waited;
        let began = Instant::now();
        let code = self.plane.open_with(&self.open, self.serial, self.now, &mut t);
        self.done = true;
        t.work_ms = since_ms(began).saturating_sub(t.lock_wait_ms.saturating_sub(self.waited.lock_wait_ms));
        (code, t)
    }
}

impl Drop for Opening {
    fn drop(&mut self) {
        if !self.done {
            Plane::leave(&mut self.plane.st(), self.open.chan, self.serial);
        }
    }
}

pub struct Config {
    pub port: Arc<dyn Port>,
    pub gate: Arc<dyn Gate>,
    pub registry: Arc<Registry>,
    pub keys: Option<Arc<dyn KeyOf>>,
    /// `stream-cursors.json`; none keeps cursors in memory only.
    pub cursors: Option<PathBuf>,
    /// The fallback tick of a file the system would not register.
    pub tick_ms: u64,
    /// Whether a thread makes the once-a-second tick (tests call [`Plane::tick`] themselves).
    pub timer: bool,
}

fn refused(chan: u32, code: &str) -> String {
    json!({"v":1,"type":"data_refused","chan":chan,"code":code}).to_string()
}

fn header(chan: u32, part: u32, last: bool) -> Vec<u8> {
    let mut out = vec![1u8, u8::from(last), 0, 0];
    out.extend_from_slice(&chan.to_be_bytes());
    out.extend_from_slice(&part.to_be_bytes());
    out
}

#[cfg(unix)]
fn identity(meta: &std::fs::Metadata) -> (u64, u64) {
    use std::os::unix::fs::MetadataExt;
    (meta.dev(), meta.ino())
}
#[cfg(not(unix))]
fn identity(_: &std::fs::Metadata) -> (u64, u64) {
    (0, 0)
}

fn state_frame_of(title: &str, state: &str, model: Option<&String>) -> StreamState {
    StreamState { state: state.to_owned(), model: model.cloned(), mode: None, title: title.to_owned() }
}

impl Plane {
    pub fn new(config: Config) -> Self {
        let store = config.cursors.as_deref().map_or_else(cursor::Store::memory, cursor::Store::open);
        let (lister, asked) = if config.timer { Some(mpsc::channel::<u64>()).unzip() } else { (None, None) };
        let inner = Arc::new(Inner {
            port: config.port,
            gate: config.gate,
            registry: config.registry,
            keys: config.keys,
            watch: Mutex::new(None),
            timing: Mutex::new(None),
            lists: Mutex::new(()),
            pumped: Mutex::new(None),
            lister,
            listed: Mutex::new(None),
            st: Mutex::new(St {
                chans: HashMap::new(),
                opening: HashMap::new(),
                opened: 0,
                store,
                indexes: HashMap::new(),
                tokens: HashMap::new(),
                list_token: None,
                last_beat: 0,
                last_check: 0,
            }),
        });
        let weak: Weak<Inner> = Arc::downgrade(&inner);
        let watch = Watch::start(
            move |tokens| {
                if let Some(inner) = weak.upgrade() {
                    Plane { inner }.on_changed(&tokens, crate::code::now_ms());
                }
            },
            config.tick_ms,
        );
        *inner.watch.lock().unwrap_or_else(PoisonError::into_inner) = Some(watch);
        let plane = Self { inner };
        if let Some(asked) = asked {
            let weak = Arc::downgrade(&plane.inner);
            // A thread that does not start leaves `asked` dropped, and each pass to whoever asks for it, as on a plane with no threads.
            let _ = std::thread::Builder::new().name(String::from("stream-lists")).spawn(move || {
                while let Ok(mut now) = asked.recv() {
                    // One pass answers everything asked while the last one scanned.
                    while let Ok(later) = asked.try_recv() {
                        now = now.max(later);
                    }
                    let Some(inner) = weak.upgrade() else { return };
                    let plane = Plane { inner };
                    let mut t = Timed::default();
                    let scanned = plane.pump_lists_timed(now, false, &mut t);
                    if scanned && let Some(told) = plane.inner.listed.lock().unwrap_or_else(PoisonError::into_inner).as_ref() {
                        told(t);
                    }
                }
            });
        }
        if config.timer {
            let weak = Arc::downgrade(&plane.inner);
            let _ = std::thread::Builder::new().name(String::from("stream-tick")).spawn(move || {
                while let Some(inner) = weak.upgrade() {
                    Plane { inner }.tick(crate::code::now_ms());
                    std::thread::sleep(Duration::from_secs(1));
                }
            });
        }
        plane
    }

    fn st(&self) -> std::sync::MutexGuard<'_, St> {
        self.inner.st.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn lock(&self, t: &mut Timed) -> std::sync::MutexGuard<'_, St> {
        let began = Instant::now();
        let st = self.st();
        t.lock_wait_ms += since_ms(began);
        st
    }

    fn watch_file(&self, path: &std::path::Path) -> Token {
        self.inner.watch.lock().unwrap_or_else(PoisonError::into_inner).as_ref().map_or(0, |w| w.file(path))
    }

    // ---- sending -------------------------------------------------------------------------------------------------------------------

    fn send(&self, st: &mut St, chan: u32, out: Out) {
        let up = self.inner.port.up();
        let Some(channel) = st.chans.get_mut(&chan) else { return };
        if up && channel.credit > 0 && channel.held.is_empty() {
            channel.credit -= out.weight();
            self.emit(chan, out);
        } else {
            // A session or list channel that cannot send (no credit, or the link is down) holds only so much, then ends: the server opens it again.
            let held: usize = channel.held.iter().map(Out::weight).sum::<i64>().try_into().unwrap_or(usize::MAX);
            if !matches!(channel.role, Role::OneShot) && held.saturating_add(out.weight().try_into().unwrap_or(usize::MAX)) > HELD_MAX {
                self.drop_chan(st, chan);
                if up {
                    self.inner.port.text(json!({"v":1,"type":"data_end","chan":chan}).to_string());
                }
                return;
            }
            channel.held.push_back(out);
        }
    }

    fn emit(&self, chan: u32, out: Out) {
        match out {
            Out::Text(text) => self.inner.port.text(text),
            Out::Part { part, last, mut bytes } => {
                let mut message = header(chan, part, last);
                message.append(&mut bytes);
                self.inner.port.binary(message);
            }
        }
    }

    fn flush(&self, st: &mut St, chan: u32) {
        while self.inner.port.up() {
            let Some(channel) = st.chans.get_mut(&chan) else { return };
            if channel.credit <= 0 {
                return;
            }
            let Some(out) = channel.held.pop_front() else { return };
            channel.credit -= out.weight();
            self.emit(chan, out);
        }
    }

    // ---- the frames the server sends -----------------------------------------------------------------------------------------------

    pub fn credit(&self, frame: &DataCredit, now: u64) {
        let mut st = self.st();
        let bytes = i64::try_from(frame.bytes).unwrap_or(i64::MAX);
        let Some(channel) = st.chans.get_mut(&frame.chan) else {
            // Its open is still reading: the credit and the renewal are the channel's when it is seated.
            if let Some(waiting) = st.opening.get_mut(&frame.chan) {
                waiting.credit = waiting.credit.saturating_add(bytes);
                waiting.renewed = now;
            }
            return;
        };
        channel.credit = channel.credit.saturating_add(bytes);
        channel.lease_until = now + LEASE_MS;
        self.flush(&mut st, frame.chan);
        self.finish_blob_if_done(&mut st, frame.chan);
    }

    pub fn close(&self, frame: &DataClose) {
        let mut st = self.st();
        // Its open is still reading: it is never seated, and nothing is sent on it.
        if let Some(waiting) = st.opening.get_mut(&frame.chan) {
            waiting.over = Some(CLOSED);
            return;
        }
        self.drop_chan(&mut st, frame.chan);
    }

    // The open takes its channel, with what the server sent it while it read. Refused when the channel was closed or everything ended meanwhile: the one place
    // a channel is made, so no open that read through a close, a pause or the link's end is ever seated or sends.
    fn seat(st: &mut St, chan: u32, serial: u64, role: Role, credit: i64, now: u64) -> Result<(), &'static str> {
        let waited = Self::leave(st, chan, serial).ok_or(CLOSED)?;
        if let Some(code) = waited.over {
            return Err(code);
        }
        let lease_until = now.max(waited.renewed) + LEASE_MS;
        st.chans.insert(chan, Chan { role, credit: credit.saturating_add(waited.credit), held: VecDeque::new(), lease_until });
        Ok(())
    }

    // The open's own place among those still reading, given up: none when the number has gone to a later open, whose place it is not.
    fn leave(st: &mut St, chan: u32, serial: u64) -> Option<Waiting> {
        if st.opening.get(&chan).is_some_and(|waiting| waiting.serial == serial) { st.opening.remove(&chan) } else { None }
    }

    fn forget(&self, token: Token) {
        if let Some(w) = self.inner.watch.lock().unwrap_or_else(PoisonError::into_inner).as_ref() {
            w.forget(token);
        }
    }

    fn drop_chan(&self, st: &mut St, chan: u32) {
        let Some(channel) = st.chans.remove(&chan) else { return };
        if let Role::Session(sess) = channel.role {
            if let Some(tokens) = st.tokens.get_mut(&sess.token) {
                tokens.retain(|c| *c != chan);
            }
            if st.tokens.get(&sess.token).is_some_and(Vec::is_empty) {
                st.tokens.remove(&sess.token);
                if let Some(w) = self.inner.watch.lock().unwrap_or_else(PoisonError::into_inner).as_ref() {
                    w.forget(sess.token);
                }
            }
            st.store.put(&sess.key, sess.cur, crate::code::now_ms());
            st.store.flush(crate::code::now_ms(), true);
        }
    }

    /// Serves one `data_open`: `ok`, or the code it was refused with.
    pub fn open(&self, open: &DataOpen, now: u64) -> &'static str {
        self.open_timed(open, now).0
    }

    /// [`Plane::open`], with what it cost: the wait for the plane's lock and the work done outside it. Files, scans and the registry are read before the lock is taken.
    pub fn open_timed(&self, open: &DataOpen, now: u64) -> (&'static str, Timed) {
        match self.begin(open, now) {
            Ok(opening) => opening.finish(),
            Err(refused) => refused,
        }
    }

    /// Takes a `data_open`'s channel number, or refuses it `invalid_args` when the number is in use: quick, and called in the order the frames came.
    /// [`Opening::finish`] then reads and answers on any thread, while a credit or a close for the channel that comes meanwhile is kept for it.
    pub fn begin(&self, open: &DataOpen, now: u64) -> Result<Opening, (&'static str, Timed)> {
        let mut t = Timed::default();
        let chan = open.chan;
        let mut st = self.lock(&mut t);
        // A number whose open was closed while it still reads is free, as it was once that open had been served and closed in its turn.
        if st.chans.contains_key(&chan) || st.opening.get(&chan).is_some_and(|waiting| waiting.over != Some(CLOSED)) {
            self.inner.port.text(refused(chan, "invalid_args"));
            return Err(("invalid_args", t));
        }
        st.opened += 1;
        let serial = st.opened;
        st.opening.insert(chan, Waiting { serial, credit: 0, renewed: 0, over: None });
        drop(st);
        Ok(Opening { plane: self.clone(), open: open.clone(), serial, now, waited: t, done: false })
    }

    fn open_with(&self, open: &DataOpen, serial: u64, now: u64, t: &mut Timed) -> &'static str {
        let chan = open.chan;
        let credit = i64::try_from(open.credit.unwrap_or(DATA_CREDIT)).unwrap_or(i64::MAX);
        let ready = {
            let st = self.lock(t);
            let count = |of: fn(&Role) -> bool| st.chans.values().filter(|c| of(&c.role)).count();
            match st.opening.get(&chan).filter(|waiting| waiting.serial == serial).map(|waiting| waiting.over) {
                // Closed while it waited its turn, or its number has gone to a later open: nothing is read for it.
                None => Err(CLOSED),
                Some(Some(code)) => Err(code),
                Some(None) => {
                    let busy = match open.kind.as_str() {
                        "session" => count(|role| matches!(role, Role::Session(_))) >= MAX_SESSIONS,
                        "page" | "blob" => count(|role| matches!(role, Role::OneShot)) >= MAX_ONE_SHOTS,
                        "attach_put" => count(|role| matches!(role, Role::Put(_))) >= MAX_PUTS,
                        _ => false,
                    };
                    if busy { Err("busy") } else { Ok(()) }
                }
            }
        };
        let result = ready.and_then(|()| match open.kind.as_str() {
            "session" => self.open_session(open, serial, credit, now, t),
            "page" => self.open_page(open, serial, credit, now, t),
            "blob" => self.open_blob(open, serial, credit, now, t),
            "list" => self.open_list(open, serial, credit, now, t),
            "attach_put" => self.open_put(open, serial, now, t),
            _ => Err("unsupported"),
        });
        let Err(code) = result else { return "ok" };
        // Refused before it was seated: its place is given up, and a channel that was closed meanwhile is told nothing, whatever the read found.
        let over = Self::leave(&mut self.lock(t), chan, serial).and_then(|waited| waited.over);
        let code = over.unwrap_or(code);
        if code != CLOSED {
            self.inner.port.text(refused(chan, code));
        }
        code
    }

    // ---- session -------------------------------------------------------------------------------------------------------------------

    fn open_session(&self, open: &DataOpen, serial: u64, credit: i64, now: u64, t: &mut Timed) -> Result<(), &'static str> {
        let session = open.session.as_deref().ok_or("invalid_args")?;
        let admitted = self.inner.gate.admit(session, open.task.as_deref())?;
        // A session this host just started has no transcript yet: the open says so (`starting`), with nothing to read, and the blocks follow once the program
        // writes the first line. It is never `not_found` (device-host rule 120).
        let file = match self.inner.gate.open(&admitted.path) {
            Ok(file) => file,
            Err(_) if admitted.state == STARTING && open.task.is_none() => return self.open_starting(open, serial, credit, now, &admitted, t),
            Err(_) => return Err("not_found"),
        };
        let meta = file.metadata().map_err(|_| "not_found")?;
        let (dev, inode) = identity(&meta);
        let key = open.task.as_deref().map_or_else(|| session.to_owned(), |t| format!("{session}#{t}"));
        let agent = open.task.clone();
        let stored = self.lock(t).store.get(&key).cloned().filter(|c| c.fit(dev, inode, meta.len()) == Fit::Continues);
        let resume = open.since.zip(stored.as_ref()).and_then(|(since, c)| c.resume_from(since.epoch, since.seq).map(|off| (since, off)));
        let token = self.watch_file(&admitted.path);
        let mut sess = Sess {
            key: key.clone(),
            session: session.to_owned(),
            task: open.task.clone(),
            path: admitted.path.clone(),
            agent,
            codex: admitted.codex,
            token,
            emitter: Emitter::new(self.inner.keys.clone()),
            cur: Cursor::fresh(dev, inode, now / 1000),
            last_state: admitted.state.clone(),
            pumping: false,
            again: false,
        };
        let state = state_frame_of(&admitted.title, &admitted.state, admitted.model.as_ref());
        let (seq_before, reset, mut blocks);
        if let (Some((since, offset)), Some(c)) = (resume, stored.as_ref()) {
            sess.cur = c.clone();
            sess.cur.positions.retain(|(s, _)| *s <= since.seq);
            sess.cur.seq = since.seq;
            sess.cur.offset = offset;
            seq_before = since.seq;
            reset = false;
            blocks = Self::read_forward(&mut sess.cur, sess.agent.as_deref(), sess.codex, &file);
        } else {
            if let Some(c) = stored {
                sess.cur = c;
            }
            let mut file = file;
            let opened =
                backfill::open_tail(&mut file, sess.agent.as_deref(), sess.codex, open.tail.map_or(backfill::WANT, |t| t as usize)).map_err(|_| "not_found")?;
            seq_before = sess.cur.seq;
            sess.cur.offset = opened.end;
            reset = true;
            blocks = opened.blocks;
        }
        sess.emitter.prepare(&mut blocks);
        sess.cur.advance(blocks.len() as u64, sess.cur.offset, meta.len(), now);
        let (epoch, seq) = (sess.cur.epoch, sess.cur.seq);
        let frames = Emitter::frames(open.chan, epoch, seq_before, reset, Some(&state), &blocks, false);
        let cur = sess.cur.clone();
        let mut st = self.lock(t);
        if let Err(code) = Self::seat(&mut st, open.chan, serial, Role::Session(Box::new(sess)), credit, now) {
            drop(st);
            self.forget(token);
            return Err(code);
        }
        st.store.put(&key, cur, now);
        st.tokens.entry(token).or_default().push(open.chan);
        self.send(&mut st, open.chan, Out::Text(json!({"v":1,"type":"data_ok","chan":open.chan,"epoch":epoch,"seq":seq}).to_string()));
        for frame in frames {
            self.send(&mut st, open.chan, Out::Text(frame));
        }
        Ok(())
    }

    // A session channel on a transcript that does not exist yet: a fresh cursor with no file identity, which `pump` reads from the start once the file is there.
    fn open_starting(&self, open: &DataOpen, serial: u64, credit: i64, now: u64, admitted: &Admitted, t: &mut Timed) -> Result<(), &'static str> {
        let session = open.session.as_deref().ok_or("invalid_args")?;
        let token = self.watch_file(&admitted.path);
        let cur = Cursor::fresh(0, 0, now / 1000);
        let (epoch, seq) = (cur.epoch, cur.seq);
        let sess = Sess {
            key: session.to_owned(),
            session: session.to_owned(),
            task: None,
            path: admitted.path.clone(),
            agent: None,
            codex: admitted.codex,
            token,
            emitter: Emitter::new(self.inner.keys.clone()),
            cur,
            last_state: admitted.state.clone(),
            pumping: false,
            again: false,
        };
        let state = state_frame_of(&admitted.title, &admitted.state, admitted.model.as_ref());
        let mut st = self.lock(t);
        if let Err(code) = Self::seat(&mut st, open.chan, serial, Role::Session(Box::new(sess)), credit, now) {
            drop(st);
            self.forget(token);
            return Err(code);
        }
        st.tokens.entry(token).or_default().push(open.chan);
        self.send(&mut st, open.chan, Out::Text(json!({"v":1,"type":"data_ok","chan":open.chan,"epoch":epoch,"seq":seq}).to_string()));
        self.send(&mut st, open.chan, Out::Text(Emitter::state_frame(open.chan, epoch, seq, &state)));
        Ok(())
    }

    // The blocks past the cursor's offset, parsed; the cursor's offset is moved to the end of the last whole line.
    fn read_forward(cur: &mut Cursor, agent: Option<&str>, codex: bool, file: &std::fs::File) -> Vec<Block> {
        let Ok(mut file) = file.try_clone() else { return Vec::new() };
        let Ok((lines, end)) = backfill::read_lines(&mut file, cur.offset, None) else { return Vec::new() };
        cur.offset = end;
        let mut blocks = Vec::new();
        for line in &lines {
            blocks.extend(backfill::parse_line(line, agent, codex));
        }
        blocks
    }

    // A file event, or the link coming back: read on from the cursor and push. The file and the registry are read outside the plane's lock; the lock is taken to apply the
    // read and send. A channel is read by one pump at a time, and an event that comes meanwhile has it go round again.
    fn pump(&self, chan: u32, now: u64) {
        let mut t = Timed::default();
        let mut pushed = false;
        loop {
            let snap = {
                let mut st = self.lock(&mut t);
                if !self.inner.port.up() {
                    break;
                }
                let Some(Chan { role: Role::Session(sess), .. }) = st.chans.get_mut(&chan) else { break };
                if sess.pumping {
                    sess.again = true;
                    break;
                }
                sess.pumping = true;
                (sess.path.clone(), sess.agent.clone(), sess.codex, sess.session.clone(), sess.cur.clone())
            };
            let began = Instant::now();
            let read = self.pump_read(&snap.0, snap.1.as_deref(), snap.2, &snap.3, &snap.4, now);
            t.work_ms += since_ms(began);
            let mut st = self.lock(&mut t);
            let (sent, again) = self.pump_apply(&mut st, chan, &snap.4, read, now);
            pushed |= sent;
            if !again {
                break;
            }
        }
        if pushed && let Some(told) = self.inner.pumped.lock().unwrap_or_else(PoisonError::into_inner).as_ref() {
            told(t);
        }
    }

    fn pump_read(&self, path: &std::path::Path, agent: Option<&str>, codex: bool, session: &str, before: &Cursor, now: u64) -> Option<Read> {
        let file = self.inner.gate.open(path).ok()?;
        let meta = file.metadata().ok()?;
        let (dev, inode) = identity(&meta);
        let mut cur = before.clone();
        let (reset, blocks, seq_before);
        if cur.fit(dev, inode, meta.len()) == Fit::Replaced {
            // Truncated, rotated or replaced: a new epoch, and the phone replaces what it holds.
            let epoch = (cur.epoch + 1).max(now / 1000);
            cur = Cursor::fresh(dev, inode, epoch);
            let mut file = file;
            let opened = backfill::open_tail(&mut file, agent, codex, backfill::WANT).ok()?;
            cur.offset = opened.end;
            blocks = opened.blocks;
            reset = true;
            seq_before = 0;
        } else {
            seq_before = cur.seq;
            // A session that was starting learns the file it reads now.
            if cur.inode == 0 {
                (cur.dev, cur.inode) = (dev, inode);
            }
            blocks = Self::read_forward(&mut cur, agent, codex, &file);
            reset = false;
        }
        let state_now =
            self.inner.gate.state_of(session).unwrap_or_else(|| self.inner.registry.find(session).map_or_else(|| String::from("ended"), |e| state_word(&e)));
        Some(Read { cur, reset, seq_before, blocks, len: meta.len(), state_now })
    }

    // Under the lock: whether it sent anything, and whether an event came while it read.
    fn pump_apply(&self, st: &mut St, chan: u32, before: &Cursor, read: Option<Read>, now: u64) -> (bool, bool) {
        let Some(Chan { role: Role::Session(sess), .. }) = st.chans.get_mut(&chan) else { return (false, false) };
        // A channel closed and opened again while this one read is another channel: what was read is not its.
        if !sess.pumping || sess.cur != *before {
            return (false, false);
        }
        sess.pumping = false;
        let again = std::mem::take(&mut sess.again);
        let Some(Read { cur, mut reset, seq_before, mut blocks, len, state_now }) = read else { return (false, again) };
        sess.cur = cur;
        let state_changed = state_now != sess.last_state;
        if blocks.is_empty() && !reset && !state_changed {
            return (false, again);
        }
        sess.emitter.prepare(&mut blocks);
        let raised = blocks.iter().any(|b| b.role == "user" && b.receipt.as_deref() == Some("read"));
        sess.cur.advance(blocks.len() as u64, sess.cur.offset, len, now);
        let (epoch, seq) = (sess.cur.epoch, sess.cur.seq);
        let state = state_changed.then(|| StreamState { state: state_now.clone(), ..StreamState::default() });
        sess.last_state = state_now;
        let (key, cur) = (sess.key.clone(), sess.cur.clone());
        let frames = if blocks.is_empty() && !reset {
            vec![Emitter::state_frame(chan, epoch, seq, state.as_ref().unwrap_or(&StreamState::default()))]
        } else {
            Emitter::frames(chan, epoch, seq_before, std::mem::take(&mut reset), state.as_ref(), &blocks, false)
        };
        st.store.put(&key, cur, now);
        for frame in frames {
            self.send(st, chan, Out::Text(frame));
        }
        if raised && let Some(told) = self.inner.timing.lock().unwrap_or_else(PoisonError::into_inner).as_ref() {
            told(crate::code::now_ms().saturating_sub(now));
        }
        // The list tells a session's activity too.
        for channel in st.chans.values_mut() {
            if let Role::List { dirty, .. } = &mut channel.role {
                *dirty = true;
            }
        }
        (true, again)
    }

    pub fn on_changed(&self, tokens: &[Token], now: u64) {
        let mut work = Vec::new();
        {
            let mut st = self.st();
            for token in tokens {
                if Some(*token) == st.list_token {
                    for channel in st.chans.values_mut() {
                        if let Role::List { dirty, .. } = &mut channel.role {
                            *dirty = true;
                        }
                    }
                }
                work.extend(st.tokens.get(token).cloned().unwrap_or_default());
            }
        }
        work.sort_unstable();
        work.dedup();
        for chan in work {
            self.pump(chan, now);
        }
        self.pump_lists(now, false);
        self.st().store.flush(now, false);
    }

    // ---- attach_put ----------------------------------------------------------------------------------------------------------------

    // The checks of `code_session_attach`'s opening part are the gate's, made once here; the bytes come after the `data_ok`.
    fn open_put(&self, open: &DataOpen, serial: u64, now: u64, t: &mut Timed) -> Result<(), &'static str> {
        let (Some(session), Some(folder), Some(attach), Some(what), Some(name), Some(total)) =
            (open.session.as_deref(), open.folder.as_deref(), open.attach.as_deref(), open.what.as_deref(), open.name.as_deref(), open.total)
        else {
            return Err("invalid_args");
        };
        let kind = Kind::of(what).ok_or("invalid_args")?;
        let total = usize::try_from(total).map_err(|_| "invalid_args")?;
        if total == 0 {
            return Err("invalid_args");
        }
        if total > kind.max_bytes() {
            return Err("too_large");
        }
        let canonical = self.inner.gate.attach_check(session, folder)?;
        let scope = format!("session:{session}");
        let mut st = self.lock(t);
        let mut coming = Inflight::default();
        for put in st.chans.values().filter_map(|c| if let Role::Put(put) = &c.role { Some(put) } else { None }) {
            coming.host += put.total;
            if put.session == session {
                coming.run += put.total;
            }
        }
        attach::fits_whole(&scope, attach, total, coming, now).map_err(|refusal| if refusal == Refusal::TooLarge { "busy" } else { "invalid_args" })?;
        let put = Put {
            session: session.to_owned(),
            attach: attach.to_owned(),
            kind,
            name: name.to_owned(),
            total,
            folder: folder.to_owned(),
            canonical,
            bytes: Vec::with_capacity(total.min(PART_MAX)),
            next: 1,
        };
        Self::seat(&mut st, open.chan, serial, Role::Put(Box::new(put)), 0, now)?;
        self.inner.port.text(json!({"v":1,"type":"data_ok","chan":open.chan}).to_string());
        Ok(())
    }

    /// One binary message the server sent (device-host rule 121.4: the 12-byte header, then the bytes). A part of a channel this link did not open as an `attach_put`, a
    /// part after the last and a bad header are `dropped`, never an answer; a part out of order, past `total` or too long refuses its channel `invalid_args`. The last
    /// part makes the file whole in the attachment store (`ok`, answered `data_end`), or refuses the channel with the store's word.
    pub fn part(&self, message: &[u8], now: u64) -> &'static str {
        let [1, flags, 0, 0, c0, c1, c2, c3, p0, p1, p2, p3, payload @ ..] = message else { return "dropped" };
        if *flags > 1 {
            return "dropped";
        }
        let (chan, number, last) = (u32::from_be_bytes([*c0, *c1, *c2, *c3]), u32::from_be_bytes([*p0, *p1, *p2, *p3]), *flags == 1);
        let whole = {
            let mut st = self.st();
            let Some(Chan { role: Role::Put(put), lease_until, .. }) = st.chans.get_mut(&chan) else { return "dropped" };
            *lease_until = now + LEASE_MS;
            let after = put.bytes.len() + payload.len();
            if number != put.next || payload.len() > PART_MAX || after > put.total || (last != (after == put.total)) {
                self.inner.port.text(refused(chan, "invalid_args"));
                st.chans.remove(&chan);
                return "invalid_args";
            }
            put.bytes.extend_from_slice(payload);
            put.next += 1;
            if !last {
                return "held";
            }
            let Some(Chan { role: Role::Put(put), .. }) = st.chans.remove(&chan) else { return "dropped" };
            put
        };
        let put = *whole;
        let scope = format!("session:{}", put.session);
        let (folder, canonical) = (put.folder, put.canonical);
        match attach::hold_whole(&scope, &put.attach, put.kind, &put.name, put.bytes, now) {
            Ok(_) => {
                attach::open(&scope, &put.attach, &Opened { folder: &folder, link: attach::link() }, &canonical, now);
                self.inner.port.text(json!({"v":1,"type":"data_end","chan":chan}).to_string());
                "ok"
            }
            Err(refusal) => {
                let code = match refusal {
                    Refusal::TooLarge => "busy",
                    Refusal::Invalid | Refusal::Type | Refusal::Missing => "invalid_args",
                };
                self.inner.port.text(refused(chan, code));
                code
            }
        }
    }

    // ---- page ----------------------------------------------------------------------------------------------------------------------

    fn open_page(&self, open: &DataOpen, serial: u64, credit: i64, now: u64, t: &mut Timed) -> Result<(), &'static str> {
        let session = open.session.as_deref().ok_or("invalid_args")?;
        let admitted = self.inner.gate.admit(session, open.task.as_deref())?;
        let (side, anchor) = match (&open.before, &open.after, &open.around) {
            (Some(id), None, None) => (Side::Before, id),
            (None, Some(id), None) => (Side::After, id),
            (None, None, Some(id)) => (Side::Around, id),
            _ => return Err("invalid_args"),
        };
        let mut file = self.inner.gate.open(&admitted.path).map_err(|_| "not_found")?;
        let (_, inode) = identity(&file.metadata().map_err(|_| "not_found")?);
        let key = open.task.as_deref().map_or_else(|| session.to_owned(), |t| format!("{session}#{t}"));
        // The line index is taken out of the plane while the file is read through it, and put back after.
        let (mut index, (epoch, seq)) = {
            let mut st = self.lock(t);
            (st.indexes.remove(&admitted.path).unwrap_or_default(), st.store.get(&key).map_or((0, 0), |c| (c.epoch, c.seq)))
        };
        let paged = index.extend(&mut file, inode).map_err(|_| "not_found").and_then(|()| {
            index
                .page(&mut file, open.task.as_deref(), admitted.codex, side, anchor, open.limit.map_or(index::DEFAULT_LIMIT, |l| l as usize))
                .map_err(|_| "not_found")
        });
        {
            let mut st = self.lock(t);
            if st.indexes.len() >= 8
                && !st.indexes.contains_key(&admitted.path)
                && let Some(oldest) = st.indexes.keys().next().cloned()
            {
                st.indexes.remove(&oldest);
            }
            st.indexes.insert(admitted.path.clone(), index);
        }
        let page = paged?.ok_or("not_found")?;
        let mut blocks = page.blocks;
        Emitter::new(self.inner.keys.clone()).prepare(&mut blocks);
        let mut frames = Emitter::frames(open.chan, epoch, seq, false, None, &blocks, false);
        if let Some(last) = frames.last_mut() {
            // The page's place in the file: whether older or newer blocks exist.
            let tail = format!(r#","hasMoreBefore":{},"hasMoreAfter":{}}}"#, page.more_before, page.more_after);
            last.truncate(last.len() - 1);
            last.push_str(&tail);
        }
        let mut st = self.lock(t);
        Self::seat(&mut st, open.chan, serial, Role::OneShot, credit, now)?;
        self.send(&mut st, open.chan, Out::Text(json!({"v":1,"type":"data_ok","chan":open.chan,"epoch":epoch,"seq":seq}).to_string()));
        for frame in frames {
            self.send(&mut st, open.chan, Out::Text(frame));
        }
        self.send(&mut st, open.chan, Out::Text(json!({"v":1,"type":"data_end","chan":open.chan}).to_string()));
        self.finish_blob_if_done(&mut st, open.chan);
        Ok(())
    }

    // ---- blob ----------------------------------------------------------------------------------------------------------------------

    fn open_blob(&self, open: &DataOpen, serial: u64, credit: i64, now: u64, t: &mut Timed) -> Result<(), &'static str> {
        let session = open.session.as_deref().ok_or("invalid_args")?;
        let reference = open.reference.as_deref().ok_or("invalid_args")?;
        let (bytes, media_type) = if let Some(path) = reference.strip_prefix("path:") {
            self.inner.gate.admit(session, None)?;
            self.inner.gate.open_path(session, path)?
        } else {
            self.read_ref(session, reference)?
        };
        // an empty type is a video of a path: the answer names none
        if !media_type.is_empty() && !super::blocks::MEDIA_TYPES.contains(&media_type.as_str()) {
            return Err("unsupported");
        }
        let total = bytes.len();
        let mut st = self.lock(t);
        Self::seat(&mut st, open.chan, serial, Role::OneShot, credit, now)?;
        let ok = if media_type.is_empty() {
            json!({"v":1,"type":"data_ok","chan":open.chan,"bytes":total})
        } else {
            json!({"v":1,"type":"data_ok","chan":open.chan,"bytes":total,"mediaType":media_type})
        };
        self.send(&mut st, open.chan, Out::Text(ok.to_string()));
        let parts: Vec<&[u8]> = if bytes.is_empty() { vec![&[][..]] } else { bytes.chunks(PART_MAX).collect() };
        let count = parts.len();
        for (n, part) in parts.into_iter().enumerate() {
            self.send(&mut st, open.chan, Out::Part { part: n as u32 + 1, last: n + 1 == count, bytes: part.to_vec() });
        }
        self.send(&mut st, open.chan, Out::Text(json!({"v":1,"type":"data_end","chan":open.chan}).to_string()));
        self.finish_blob_if_done(&mut st, open.chan);
        Ok(())
    }

    // A one-shot channel with nothing left to send is over.
    fn finish_blob_if_done(&self, st: &mut St, chan: u32) {
        if st.chans.get(&chan).is_some_and(|c| matches!(c.role, Role::OneShot) && c.held.is_empty()) {
            st.chans.remove(&chan);
        }
    }

    // `file.offset.index.slot`: the record at that offset, read again, and the picture it holds decoded.
    fn read_ref(&self, session: &str, reference: &str) -> Result<(Vec<u8>, String), &'static str> {
        let mut it = reference.splitn(4, '.');
        let (file_key, offset, index, slot) =
            (it.next().ok_or("not_found")?, it.next().ok_or("not_found")?, it.next().ok_or("not_found")?, it.next().ok_or("not_found")?);
        let (offset, index): (u64, usize) = (offset.parse().map_err(|_| "not_found")?, index.parse().map_err(|_| "not_found")?);
        let task = (file_key != "m").then_some(file_key);
        let admitted = self.inner.gate.admit(session, task)?;
        let mut file = self.inner.gate.open(&admitted.path).map_err(|_| "not_found")?;
        let (lines, _) = backfill::read_lines(&mut file, offset, Some(backfill::LINE_MAX as u64 + 1)).map_err(|_| "not_found")?;
        let line = lines.into_iter().next().filter(|l| l.offset == offset).ok_or("not_found")?;
        let blocks = super::emit::blocks_of_line(&line.bytes, task, admitted.codex);
        // A picture note's chip has no data: the file the note names is the picture (./notes.rs), the one of the record's notes that is this chip's turn.
        let chip = |b: &super::blocks::Block| b.image.as_ref().is_some_and(|m| m.data_url.is_none() && m.reference.is_none());
        if slot == "image" && blocks.get(index).is_some_and(chip) {
            let turn = blocks[..index].iter().filter(|b| chip(b)).count();
            let path = notes::paths_of(&line.bytes).into_iter().nth(turn).ok_or("not_found")?;
            return notes::read_noted(&self.inner.gate.session_folders(session), session, &path);
        }
        // A text file's note chip likewise: the kept file the note lists, read only where the keeper writes it, inside the session's own folders
        let file_chip = |b: &super::blocks::Block| b.file.as_ref().is_some_and(|m| m.data_url.is_none() && m.reference.is_none());
        if slot == "file" && blocks.get(index).is_some_and(file_chip) {
            let turn = blocks[..index].iter().filter(|b| file_chip(b)).count();
            let path = notes::kept_files_of(&line.bytes).into_iter().nth(turn).ok_or("not_found")?;
            return notes::read_kept(&self.inner.gate.session_folders(session), session, &path);
        }
        let block = blocks.into_iter().nth(index).ok_or("not_found")?;
        let media = match slot {
            "image" => block.image,
            "file" => block.file,
            other => other.strip_prefix('r').and_then(|n| n.parse::<usize>().ok()).and_then(|n| block.result.and_then(|r| r.images.into_iter().nth(n))),
        }
        .ok_or("not_found")?;
        let url = media.data_url.ok_or("not_found")?;
        let data = url.split_once("base64,").map(|(_, d)| d).ok_or("not_found")?;
        if !super::blocks::is_data_url_of(&media.media_type, &url) {
            return Err("unsupported");
        }
        Ok((decode_base64(data).ok_or("not_found")?, media.media_type))
    }

    // ---- list ----------------------------------------------------------------------------------------------------------------------

    fn open_list(&self, open: &DataOpen, serial: u64, credit: i64, now: u64, t: &mut Timed) -> Result<(), &'static str> {
        let watched = self.lock(t).list_token.is_some();
        let token = if watched {
            None
        } else {
            let dir = self.inner.registry.sessions_dir();
            self.inner.watch.lock().unwrap_or_else(PoisonError::into_inner).as_ref().map(|w| w.folder(&dir))
        };
        {
            let mut st = self.lock(t);
            // The folder's watch is the plane's, kept whether or not this channel is seated: the next list channel finds it.
            if st.list_token.is_none() {
                st.list_token = token;
            }
            Self::seat(&mut st, open.chan, serial, Role::List { sent: HashMap::new(), dirty: true, last_ms: 0 }, credit, now)?;
            self.send(&mut st, open.chan, Out::Text(json!({"v":1,"type":"data_ok","chan":open.chan}).to_string()));
        }
        self.pump_lists(now, true);
        Ok(())
    }

    // The newest `MAX_LIST_ROWS` sessions the gate lists, as R1's `sessionEntry` has them: one line each, `attention` for a session waiting on the person.
    fn rows(&self) -> HashMap<String, Value> {
        let mut entries: Vec<Entry> =
            self.inner.gate.listing().unwrap_or_else(|| self.inner.registry.entries().into_iter().filter(|e| self.inner.gate.listable(e)).collect());
        entries.sort_by(|a, b| b.updated_ms.cmp(&a.updated_ms).then_with(|| a.session.cmp(&b.session)));
        entries.truncate(MAX_LIST_ROWS);
        let mut rows = HashMap::new();
        for entry in &entries {
            let named = if entry.name.is_empty() { entry.cwd.rsplit('/').next().unwrap_or_default() } else { entry.name.as_str() };
            let mut title = one_line(named, 80);
            if title.is_empty() {
                title = String::from("Session");
            }
            let state = state_word(entry);
            let mut row = json!({"session": entry.session, "title": title, "folder": one_line(&entry.cwd, 256), "state": state, "lastActivityAt": entry.updated_ms, "program": "claude", "startedMs": entry.started_ms});
            if !entry.writer.is_empty() {
                row["writer"] = json!(entry.writer);
            }
            if state == "needs_you" {
                row["attention"] = json!(true);
            }
            rows.insert(entry.session.clone(), row);
        }
        rows
    }

    // A list pass is asked for by an open, a file event and the tick, and none of them waits for the scan: a plane that runs its own threads has one for it. A plane
    // with none (`timer` off) makes the pass where it was asked.
    fn pump_lists(&self, now: u64, first: bool) {
        if self.inner.lister.as_ref().is_some_and(|lister| lister.send(now).is_ok()) {
            return;
        }
        self.pump_lists_timed(now, first, &mut Timed::default());
    }

    // At most one frame a second per list channel; a session changes once in that frame whatever happened to it. The rows are built outside the plane's lock; a pass that
    // finds another building them leaves its channels dirty for the next one (the tick comes each second), except an open, which waits its turn. Whether it scanned.
    fn pump_lists_timed(&self, now: u64, first: bool, t: &mut Timed) -> bool {
        let _building = if first {
            self.inner.lists.lock().unwrap_or_else(PoisonError::into_inner)
        } else {
            match self.inner.lists.try_lock() {
                Ok(guard) => guard,
                Err(std::sync::TryLockError::Poisoned(poisoned)) => poisoned.into_inner(),
                Err(std::sync::TryLockError::WouldBlock) => return false,
            }
        };
        let ids: Vec<u32> = {
            let mut st = self.lock(t);
            let ids: Vec<u32> = st
                .chans
                .iter()
                .filter(|(_, c)| matches!(&c.role, Role::List { dirty, last_ms, .. } if *dirty && (first || now.saturating_sub(*last_ms) >= 1000)))
                .map(|(id, _)| *id)
                .collect();
            // Cleared now, so a change that comes while the rows are built marks the channel again.
            for id in &ids {
                if let Some(Chan { role: Role::List { dirty, .. }, .. }) = st.chans.get_mut(id) {
                    *dirty = false;
                }
            }
            ids
        };
        if ids.is_empty() {
            return false;
        }
        let began = Instant::now();
        let rows = self.rows();
        t.work_ms += since_ms(began);
        let mut st = self.lock(t);
        for id in ids {
            let Some(Chan { role: Role::List { sent, last_ms, .. }, .. }) = st.chans.get_mut(&id) else { continue };
            let upserts: Vec<Value> = rows.iter().filter(|(k, v)| sent.get(*k) != Some(*v)).map(|(_, v)| v.clone()).collect();
            let removes: Vec<String> = sent.keys().filter(|k| !rows.contains_key(*k)).cloned().collect();
            // Never sent on yet: this frame is the whole list.
            let whole = *last_ms == 0;
            *sent = rows.clone();
            *last_ms = now.max(1);
            if !upserts.is_empty() || !removes.is_empty() || whole {
                // The first frame of a channel is the whole list (`full`, which removes nothing); the rest are changes.
                let mut frame = json!({"v":1,"type":"data_sessions","chan":id,"upserts":upserts,"removes":removes});
                if whole {
                    frame["full"] = json!(true);
                    frame["removes"] = json!([]);
                }
                let frame = frame.to_string();
                self.send(&mut st, id, Out::Text(frame));
            }
        }
        true
    }

    // ---- time and the link ---------------------------------------------------------------------------------------------------------

    /// Once a second: leases, the heartbeat while a session channel is open, the lists, and the cursor file.
    pub fn tick(&self, now: u64) {
        let due = {
            let mut st = self.st();
            let expired: Vec<u32> = st.chans.iter().filter(|(_, c)| now > c.lease_until).map(|(id, _)| *id).collect();
            for chan in expired {
                self.inner.port.text(Self::ending(&st, chan));
                self.drop_chan(&mut st, chan);
            }
            let due = now.saturating_sub(st.last_check) >= RECHECK_MS;
            if due {
                st.last_check = now;
            }
            due
        };
        if due {
            self.recheck();
        }
        let starting = {
            let mut st = self.st();
            let open_sessions = st.chans.values().any(|c| matches!(c.role, Role::Session(_)));
            if open_sessions && self.inner.port.up() && now.saturating_sub(st.last_beat) >= HEARTBEAT_MS {
                st.last_beat = now;
                self.inner.port.text(String::from(PING));
            }
            // A session still starting is looked at each second: the file watch may have nothing to report for a file that was not there when it began.
            let starting: Vec<u32> =
                st.chans.iter().filter(|(_, c)| matches!(&c.role, Role::Session(s) if s.cur.inode == 0 && s.cur.seq == 0)).map(|(id, _)| *id).collect();
            starting
        };
        for chan in starting {
            self.pump(chan, now);
        }
        {
            let mut st = self.st();
            for channel in st.chans.values_mut() {
                if let Role::List { dirty, .. } = &mut channel.role {
                    *dirty = true;
                }
            }
        }
        self.pump_lists(now, false);
        self.st().store.flush(now, false);
    }

    // What tells a channel it is over: `data_end`, which for an `attach_put` would read as "held", so it is refused `unavailable` instead.
    fn ending(st: &St, chan: u32) -> String {
        if st.chans.get(&chan).is_some_and(|c| matches!(c.role, Role::Put(_))) {
            refused(chan, "unavailable")
        } else {
            json!({"v":1,"type":"data_end","chan":chan}).to_string()
        }
    }

    // A channel is judged at its open and again here: the host paused, Remote off, or a session's folder no longer allowed ends it with a `data_end`, which every
    // device reads as the end of the channel. The lease alone would not: a watching device renews it. The gate is asked outside the plane's lock.
    fn recheck(&self) {
        let asked: Vec<(u32, Option<Seat>)> = self
            .st()
            .chans
            .iter()
            .map(|(id, c)| (*id, if let Role::Session(s) = &c.role { Some((s.session.clone(), s.task.clone())) } else { None }))
            .collect();
        let serving = self.inner.gate.serving();
        let denied: Vec<u32> = asked
            .into_iter()
            .filter(|(_, session)| !serving || session.as_ref().is_some_and(|(session, task)| !self.inner.gate.permits(session, task.as_deref())))
            .map(|(id, _)| id)
            .collect();
        let mut st = self.st();
        for chan in denied {
            if st.chans.contains_key(&chan) {
                self.inner.port.text(Self::ending(&st, chan));
                self.drop_chan(&mut st, chan);
            }
        }
    }

    /// Every channel ends with a `data_end` (the person paused the host).
    pub fn end_all(&self) {
        let mut st = self.st();
        // An open still reading was admitted before the pause: it is refused as one that came after it would be, never seated.
        for waiting in st.opening.values_mut() {
            waiting.over.get_or_insert("denied");
        }
        let ids: Vec<u32> = st.chans.keys().copied().collect();
        for id in ids {
            self.inner.port.text(Self::ending(&st, id));
            self.drop_chan(&mut st, id);
        }
    }

    /// The channels to tell in `host_hello.streams` after a reconnect.
    pub fn announce(&self) -> Vec<DataStream> {
        let st = self.st();
        let mut out: Vec<DataStream> = st
            .chans
            .iter()
            .filter_map(|(chan, c)| match &c.role {
                Role::Session(s) => Some(DataStream { chan: *chan, session: s.session.clone(), task: s.task.clone(), epoch: s.cur.epoch, seq: s.cur.seq }),
                _ => None,
            })
            .collect();
        out.sort_by_key(|s| s.chan);
        out
    }

    /// The link came back: a lease counts from now, and each channel reads on from its own cursor (no backfill) and sends what it held.
    pub fn link_back(&self, now: u64) {
        let ids: Vec<u32> = {
            let mut st = self.st();
            let ids: Vec<u32> = st.chans.keys().copied().collect();
            for id in &ids {
                if let Some(c) = st.chans.get_mut(id) {
                    c.lease_until = now + LEASE_MS;
                }
                self.flush(&mut st, *id);
            }
            ids
        };
        for id in ids {
            self.pump(id, now);
        }
    }

    /// Every channel is over (the host is leaving, or unlinked).
    pub fn close_all(&self) {
        let mut st = self.st();
        for waiting in st.opening.values_mut() {
            waiting.over = Some(CLOSED);
        }
        let ids: Vec<u32> = st.chans.keys().copied().collect();
        for id in ids {
            self.drop_chan(&mut st, id);
        }
    }

    /// Asks to be told the lag of each `read` this plane pushes (the file event to the port), for the host's content-free timing log.
    pub fn on_read_lag(&self, told: ReadLag) {
        *self.inner.timing.lock().unwrap_or_else(PoisonError::into_inner) = Some(told);
    }

    /// Asks to be told what each file-event push cost (the wait for the plane's lock, the work outside it), for the host's content-free timing log.
    pub fn on_pump(&self, told: PumpTold) {
        *self.inner.pumped.lock().unwrap_or_else(PoisonError::into_inner) = Some(told);
    }

    /// Asks to be told what each scan for the lists cost, on a plane that runs its own threads, for the host's content-free timing log.
    pub fn on_list(&self, told: PumpTold) {
        *self.inner.listed.lock().unwrap_or_else(PoisonError::into_inner) = Some(told);
    }

    pub fn open_count(&self) -> usize {
        self.st().chans.len()
    }
}

fn state_word(entry: &Entry) -> String {
    match entry.status.as_str() {
        "ended" => "ended",
        "busy" | "running" | "working" => "working",
        "waiting" | "needs_input" | "blocked" => "needs_you",
        _ => "idle",
    }
    .to_owned()
}

// A line the person sees: no control character or line separator, at most `max` characters, trimmed.
fn one_line(text: &str, max: usize) -> String {
    let clean: String = text
        .chars()
        .map(|c| if c.is_control() || matches!(c, '\u{2028}' | '\u{2029}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}') { ' ' } else { c })
        .collect();
    clean.trim().chars().take(max).collect()
}

pub fn decode_base64(text: &str) -> Option<Vec<u8>> {
    let mut out = Vec::with_capacity(text.len() / 4 * 3);
    let (mut acc, mut bits) = (0u32, 0u32);
    for byte in text.bytes() {
        let value = match byte {
            b'A'..=b'Z' => byte - b'A',
            b'a'..=b'z' => byte - b'a' + 26,
            b'0'..=b'9' => byte - b'0' + 52,
            b'+' | b'-' => 62,
            b'/' | b'_' => 63,
            b'=' | b'\n' | b'\r' => continue,
            _ => return None,
        };
        acc = (acc << 6) | u32::from(value);
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((acc >> bits) as u8);
            acc &= (1 << bits) - 1;
        }
    }
    Some(out)
}

/// A gate over the registry and a scope: the folders the build reaches, by the host's own rule. `holds` is asked of a session's folder, once per open.
pub struct RegistryGate {
    pub registry: Arc<Registry>,
    pub holds: Box<dyn Fn(&str) -> bool + Send + Sync>,
}

impl Gate for RegistryGate {
    fn admit(&self, session: &str, task: Option<&str>) -> Result<Admitted, &'static str> {
        if !crate::ops::is_session(session) {
            return Err("not_found");
        }
        let entry = self.registry.find(session);
        let path = self.registry.transcript(session, entry.as_ref()).ok_or("not_found")?;
        let folder = entry.as_ref().map(|e| e.cwd.clone());
        // A session with no record is known by its transcript alone; its folder is the project folder's dashed name, which is none to hold.
        if let Some(folder) = &folder {
            if !(self.holds)(folder) {
                return Err("denied");
            }
        } else if !(self.holds)("") {
            return Err("denied");
        }
        let path = match task {
            None => path,
            Some(task) => {
                if task.is_empty() || !task.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-') {
                    return Err("not_found");
                }
                path.with_extension("").join("subagents").join(format!("agent-{task}.jsonl"))
            }
        };
        let title = entry.as_ref().map(|e| if e.name.is_empty() { e.cwd.clone() } else { e.name.clone() }).unwrap_or_default();
        let state = entry.as_ref().map_or_else(|| String::from("ended"), state_word);
        Ok(Admitted { path, codex: false, title, state, model: None })
    }

    fn listable(&self, entry: &Entry) -> bool {
        (self.holds)(&entry.cwd)
    }
}

#[cfg(test)]
mod tests {
    use std::io::Write;

    use super::*;
    use crate::testing::TempDir;

    #[derive(Default)]
    struct Mock {
        texts: Mutex<Vec<Value>>,
        parts: Mutex<Vec<Vec<u8>>>,
        down: std::sync::atomic::AtomicBool,
    }

    impl Port for Mock {
        fn up(&self) -> bool {
            !self.down.load(std::sync::atomic::Ordering::SeqCst)
        }
        fn text(&self, frame: String) {
            self.texts.lock().unwrap().push(serde_json::from_str(&frame).unwrap());
        }
        fn binary(&self, message: Vec<u8>) {
            self.parts.lock().unwrap().push(message);
        }
    }

    impl Mock {
        fn of(&self, kind: &str) -> Vec<Value> {
            self.texts.lock().unwrap().iter().filter(|v| v["type"] == kind).cloned().collect()
        }
    }

    const ID: &str = "00000001-0000-4000-8000-000000000001";

    fn record(i: usize) -> String {
        format!(
            r#"{{"type":"user","uuid":"u{i:04}","timestamp":"2026-01-01T00:00:{i:02}.000Z","message":{{"role":"user","content":"hello {i}"}},"origin":{{"kind":"human"}}}}"#
        )
    }

    struct Rig {
        _dir: TempDir,
        mock: Arc<Mock>,
        plane: Plane,
        transcript: PathBuf,
        cursors: PathBuf,
    }

    fn rig_in(dir: TempDir, existing: Option<(Arc<Mock>, PathBuf)>) -> Rig {
        rig_holding(dir, existing, Box::new(|_| true))
    }

    fn rig_holding(dir: TempDir, existing: Option<(Arc<Mock>, PathBuf)>, holds: Box<dyn Fn(&str) -> bool + Send + Sync>) -> Rig {
        let claude = dir.path().join(".claude");
        std::fs::create_dir_all(claude.join("sessions")).unwrap();
        let folder = "/work/p";
        let transcript =
            existing.as_ref().map_or_else(|| claude.join("projects").join(super::super::registry::slug(folder)).join(format!("{ID}.jsonl")), |e| e.1.clone());
        std::fs::create_dir_all(transcript.parent().unwrap()).unwrap();
        std::fs::write(claude.join("sessions/1.json"), json!({"pid":1,"sessionId":ID,"cwd":folder,"name":"p","status":"busy","updatedAt":5}).to_string())
            .unwrap();
        let registry = Arc::new(Registry::new(claude));
        let mock = existing.map_or_else(|| Arc::new(Mock::default()), |e| e.0);
        let gate = Arc::new(RegistryGate { registry: Arc::clone(&registry), holds });
        let cursors = dir.path().join("stream-cursors.json");
        let plane = Plane::new(Config { port: mock.clone(), gate, registry, keys: None, cursors: Some(cursors.clone()), tick_ms: 10_000, timer: false });
        Rig { _dir: dir, mock, plane, transcript, cursors }
    }

    fn open(chan: u32, since: Option<(u64, u64)>) -> DataOpen {
        DataOpen {
            chan,
            kind: "session".into(),
            session: Some(ID.into()),
            task: None,
            since: since.map(|(epoch, seq)| crate::wire::DataSince { epoch, seq }),
            tail: None,
            before: None,
            after: None,
            around: None,
            limit: None,
            reference: None,
            credit: None,
            folder: None,
            attach: None,
            what: None,
            name: None,
            total: None,
        }
    }

    // Returns the moment the frames are there; the 60 s ceiling only matters on failure (a loaded host took over 2 s to deliver a file event).
    fn wait_for(mock: &Mock, kind: &str, count: usize) -> bool {
        for _ in 0..6000 {
            if mock.of(kind).len() >= count {
                return true;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        false
    }

    // Windows has no file events yet (a stat tick only, and a file held open reports its old size), so a push on the event cannot be seen there.
    #[cfg_attr(windows, ignore = "no file events on Windows yet")]
    #[test]
    fn open_backfills_then_an_append_is_pushed_by_the_file_event_and_a_credit_of_zero_renews() {
        let rig = rig_in(TempDir::new("plane"), None);
        let mut file = std::fs::File::create(&rig.transcript).unwrap();
        for i in 0..5 {
            writeln!(file, "{}", record(i)).unwrap();
        }
        rig.plane.open(&open(3, None), 1_000);
        let ok = rig.mock.of("data_ok");
        assert_eq!(ok.len(), 1);
        let first = rig.mock.of("data_blocks");
        assert_eq!(first[0]["blocks"].as_array().unwrap().len(), 5);
        assert_eq!(first[0]["reset"], true);
        // One write for the line and its end: `writeln!` makes two, and the file event of the first can have the reader look at a line with no end yet.
        file.write_all(format!("{}\n", record(5)).as_bytes()).unwrap();
        assert!(wait_for(&rig.mock, "data_blocks", 2), "the append was pushed on the file event");
        let delta = &rig.mock.of("data_blocks")[1];
        assert_eq!(delta["blocks"][0]["text"], "hello 5");
        assert_eq!(delta["seq"], 6);
        assert!(delta.get("reset").is_none());
        rig.plane.credit(&DataCredit { chan: 3, bytes: 0 }, 50_000);
        rig.plane.tick(100_000);
        assert_eq!(rig.plane.open_count(), 1, "renewed at 50 s, so alive at 100 s");
        rig.plane.tick(200_000);
        assert_eq!(rig.plane.open_count(), 0, "90 s without a renew ends it");
    }

    // Close and open again: the newest own block, now drawn from backfill, has the `by` and the `receipt` it had live. Backfill that does not tag leaves a reopened page with a
    // message that never shows Delivered or Read.
    #[cfg_attr(windows, ignore = "no file events on Windows yet")]
    #[test]
    fn reopen_keeps_receipts() {
        let rig = rig_in(TempDir::new("plane-reopen"), None);
        let mut file = std::fs::File::create(&rig.transcript).unwrap();
        writeln!(file, "{}", record(0)).unwrap();
        rig.plane.open(&open(8, None), 1_000);
        std::thread::sleep(Duration::from_millis(50)); // the watcher is armed
        writeln!(file, "{}", record(1)).unwrap();
        assert!(wait_for(&rig.mock, "data_blocks", 2), "the append was pushed");
        let live = rig.mock.of("data_blocks")[1]["blocks"].as_array().unwrap().last().cloned().unwrap();
        assert_eq!(live["by"], "person", "{live}");
        assert_eq!(live["receipt"], "read", "{live}");
        rig.plane.close(&DataClose { chan: 8 });
        rig.plane.open(&open(9, None), 2_000);
        let reopened = rig.mock.of("data_blocks").into_iter().rev().find(|frame| frame["chan"] == 9).expect("a backfill on the new channel");
        let newest = reopened["blocks"].as_array().unwrap().last().cloned().unwrap();
        assert_eq!(newest["text"], live["text"], "the newest block is the same message");
        assert_eq!((&newest["by"], &newest["receipt"]), (&live["by"], &live["receipt"]), "backfill keeps what the live path told: {newest}");
    }

    // Read is the person's words taken in, not a reply: a user record of an idle session reaches the port as `read` straight off the file event, with no debounce on top.
    #[cfg_attr(windows, ignore = "no file events on Windows yet")]
    #[test]
    fn timed_an_appended_user_record_reaches_the_port_as_read_on_the_file_event_not_the_tick_and_the_plane_takes_under_100_ms() {
        let rig = rig_in(TempDir::new("plane-read"), None);
        let mut file = std::fs::File::create(&rig.transcript).unwrap();
        writeln!(file, "{}", record(0)).unwrap();
        rig.plane.open(&open(5, None), 1_000);
        assert_eq!(rig.mock.of("data_blocks").len(), 1);
        let lags = Arc::new(Mutex::new(Vec::new()));
        let told = Arc::clone(&lags);
        rig.plane.on_read_lag(Arc::new(move |ms| told.lock().unwrap().push(ms)));
        std::thread::sleep(Duration::from_millis(50)); // the watcher is armed
        let started = std::time::Instant::now();
        writeln!(file, "{}", record(1)).unwrap();
        assert!(wait_for(&rig.mock, "data_blocks", 2), "the append was pushed");
        assert_eq!(lags.lock().unwrap().len(), 1, "the timing log is told once for the receipt it pushed");
        let lag = lags.lock().unwrap()[0];
        assert!(lag < 100, "the plane's own lag, file event to port: {lag} ms");
        let took = started.elapsed();
        let delta = &rig.mock.of("data_blocks")[1];
        assert_eq!(delta["blocks"][0]["receipt"], "read");
        eprintln!("append to port, receipt read: {took:?} (the plane's own part: {lag} ms)");
        // The rig's fallback tick is 10 s, so under 1 s means the file event told it. This clock also holds the kernel's event and this thread's
        // scheduling and 10 ms polls, so it proves the event beat the tick, not that the machine was idle; the plane's own 100 ms is `lag`, above.
        assert!(took < Duration::from_secs(1), "told on the file event, not the 10 s tick: {took:?}");
    }

    #[test]
    fn a_link_drop_keeps_the_streams_and_the_reconnect_resumes_from_the_same_epoch_and_seq_with_no_backfill() {
        let rig = rig_in(TempDir::new("plane-link"), None);
        let mut file = std::fs::File::create(&rig.transcript).unwrap();
        for i in 0..5 {
            writeln!(file, "{}", record(i)).unwrap();
        }
        rig.plane.open(&open(9, None), 1_000);
        rig.mock.down.store(true, std::sync::atomic::Ordering::SeqCst);
        rig.plane.link_back(1_001); // nothing is sent while down
        writeln!(file, "{}", record(5)).unwrap();
        std::thread::sleep(Duration::from_millis(100));
        let announced = rig.plane.announce();
        assert_eq!(announced.len(), 1, "the table survives the link");
        assert_eq!((announced[0].chan, announced[0].seq), (9, 5));
        let before = rig.mock.of("data_blocks").len();
        rig.mock.down.store(false, std::sync::atomic::Ordering::SeqCst);
        rig.plane.link_back(3_500);
        let frames = rig.mock.of("data_blocks");
        assert_eq!(frames.len(), before + 1);
        let last = frames.last().unwrap();
        assert_eq!(last["blocks"].as_array().unwrap().len(), 1, "only the block written while away, not a backfill");
        assert!(last.get("reset").is_none());
        assert_eq!(last["epoch"], announced[0].epoch);
        assert_eq!(last["seq"], 6);

        // The host restarts too: a new plane on the same cursor file resumes the client's (epoch, seq) and re-sends nothing.
        rig.plane.close_all();
        let again = rig_in(TempDir::new("unused"), Some((Arc::new(Mock::default()), rig.transcript.clone())));
        std::fs::copy(&rig.cursors, &again.cursors).unwrap();
        let again = rig_in_with_cursors(&rig, &again.cursors);
        again.plane.open(&open(11, Some((announced[0].epoch, 6))), 9_000);
        let frames = again.mock.of("data_blocks");
        assert!(frames.iter().all(|f| f["blocks"].as_array().unwrap().is_empty()), "a restart re-sends nothing");
        assert!(frames.iter().all(|f| f.get("reset").is_none()));
    }

    fn rig_in_with_cursors(old: &Rig, cursors: &std::path::Path) -> Rig {
        let claude = old.transcript.ancestors().nth(3).unwrap().to_owned();
        let registry = Arc::new(Registry::new(claude));
        let mock = Arc::new(Mock::default());
        let gate = Arc::new(RegistryGate { registry: Arc::clone(&registry), holds: Box::new(|_| true) });
        let plane = Plane::new(Config { port: mock.clone(), gate, registry, keys: None, cursors: Some(cursors.to_owned()), tick_ms: 10_000, timer: false });
        Rig { _dir: TempDir::new("keep"), mock, plane, transcript: old.transcript.clone(), cursors: cursors.to_owned() }
    }

    #[test]
    fn a_channel_past_credit_holds_its_frames_and_sends_them_when_credit_comes() {
        let rig = rig_in(TempDir::new("plane-credit"), None);
        let mut file = std::fs::File::create(&rig.transcript).unwrap();
        for i in 0..5 {
            writeln!(file, "{}", record(i)).unwrap();
        }
        let mut o = open(4, None);
        o.credit = Some(1);
        rig.plane.open(&o, 1_000);
        // The first frame (data_ok) spent the credit; the blocks wait.
        assert_eq!(rig.mock.of("data_blocks").len(), 0);
        rig.plane.credit(&DataCredit { chan: 4, bytes: 1 << 20 }, 2_000);
        assert_eq!(rig.mock.of("data_blocks").len(), 1);
    }

    #[test]
    fn a_blob_goes_in_binary_parts_of_at_most_900_kib_back_to_back_and_a_ref_that_is_not_there_is_refused() {
        let rig = rig_in(TempDir::new("plane-blob"), None);
        let payload = vec![7u8; 2 * 1024 * 1024];
        let mut b64 = String::new();
        {
            const A: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
            for c in payload.chunks(3) {
                let n = (u32::from(c[0]) << 16) | (u32::from(*c.get(1).unwrap_or(&0)) << 8) | u32::from(*c.get(2).unwrap_or(&0));
                b64.push(A[(n >> 18) as usize & 63] as char);
                b64.push(A[(n >> 12) as usize & 63] as char);
                b64.push(if c.len() > 1 { A[(n >> 6) as usize & 63] as char } else { '=' });
                b64.push(if c.len() > 2 { A[n as usize & 63] as char } else { '=' });
            }
        }
        let line = json!({"type":"user","uuid":"p1","timestamp":"2026-01-01T00:00:00.000Z","message":{"role":"user","content":[{"type":"image","source":{"type":"base64","media_type":"image/png","data":b64}}]}});
        std::fs::write(&rig.transcript, format!("{line}\n")).unwrap();
        let mut o = open(5, None);
        o.kind = "blob".into();
        o.reference = Some("m.0.0.image".into());
        o.credit = Some(64 << 20);
        rig.plane.open(&o, 1_000);
        let parts = rig.mock.parts.lock().unwrap().clone();
        assert_eq!(parts.len(), 3, "2 MiB in parts of at most 900 KiB");
        assert!(parts.iter().all(|p| p.len() <= PART_MAX + 12));
        assert_eq!(&parts[0][..4], &[1, 0, 0, 0]);
        assert_eq!(parts[2][1], 1, "the last part says so");
        assert_eq!(parts.iter().map(|p| u32::from_be_bytes([p[8], p[9], p[10], p[11]])).collect::<Vec<_>>(), [1, 2, 3], "parts count from 1");
        assert_eq!(parts.iter().map(|p| p.len() - 12).sum::<usize>(), payload.len());
        assert_eq!(rig.mock.of("data_ok")[0]["bytes"], payload.len());
        o.chan = 6;
        o.reference = Some("m.0.9.image".into());
        rig.plane.open(&o, 1_000);
        assert_eq!(rig.mock.of("data_refused")[0]["code"], "not_found");
    }

    #[test]
    fn a_ref_to_a_picture_of_a_type_the_edge_does_not_take_is_refused_unsupported() {
        let rig = rig_in(TempDir::new("plane-svg"), None);
        let line = json!({"type":"user","uuid":"p1","timestamp":"2026-01-01T00:00:00.000Z","message":{"role":"user","content":[{"type":"image","source":{"type":"base64","media_type":"image/svg+xml","data":"AAAA"}}]}});
        std::fs::write(&rig.transcript, format!("{line}\n")).unwrap();
        let mut o = open(5, None);
        o.kind = "blob".into();
        o.reference = Some("m.0.0.image".into());
        rig.plane.open(&o, 1_000);
        assert_eq!(rig.mock.of("data_refused")[0]["code"], "unsupported");
        assert!(rig.mock.of("data_ok").is_empty());
    }

    // A picture note's file in the program's own temporary folder: its bytes are served, by their own type; anything else it names is refused.
    #[cfg(unix)]
    #[test]
    fn a_picture_notes_file_is_served_from_the_programs_folder_and_nothing_else() {
        let rig = rig_in(TempDir::new("plane-note"), None);
        let uid = notes::own_uid();
        let folder = format!("/tmp/claude-{uid}/plane-note-{}", std::process::id());
        let _ = std::fs::remove_dir_all(&folder);
        std::fs::create_dir_all(&folder).unwrap();
        let png = format!("{folder}/1.png");
        let mut bytes = vec![0x89, b'P', b'N', b'G', 13, 10, 26, 10];
        bytes.extend_from_slice(&[7u8; 2000]);
        std::fs::write(&png, &bytes).unwrap();
        let fake = format!("{folder}/2.png");
        std::fs::write(&fake, b"<svg xmlns='http://www.w3.org/2000/svg'><script>1</script></svg>").unwrap();
        let link = format!("{folder}/3.png");
        let _ = std::fs::remove_file(&link);
        std::os::unix::fs::symlink(&png, &link).unwrap();
        let big = format!("{folder}/5.png");
        let mut big_file = std::fs::File::create(&big).unwrap();
        big_file.write_all(&bytes).unwrap();
        big_file.set_len(super::notes::MAX_BYTES + 1).unwrap();
        let fifo = format!("{folder}/6.png");
        assert!(std::process::Command::new("/usr/bin/mkfifo").arg(&fifo).status().expect("mkfifo").success());
        std::fs::create_dir(format!("{folder}/real")).unwrap();
        std::fs::write(format!("{folder}/real/7.png"), &bytes).unwrap();
        std::os::unix::fs::symlink(format!("{folder}/real"), format!("{folder}/via")).unwrap();
        let through = format!("{folder}/via/7.png");
        let foreign = format!("/tmp/claude-{}/8.png", uid + 1);
        let outside = rig._dir.path().join("4.png");
        std::fs::write(&outside, &bytes).unwrap();
        let note = |path: &str| format!("[Image: source: {path}]");
        let record = |id: &str, paths: &[&str]| {
            let parts: Vec<Value> = paths.iter().map(|p| json!({"type":"text","text":note(p)})).collect();
            json!({"type":"user","uuid":id,"isMeta":true,"timestamp":"2026-01-01T00:00:00.000Z","message":{"role":"user","content":parts}}).to_string()
        };
        let outside = outside.to_string_lossy().to_string();
        let lines = [
            record("n1", &[&png, &png]),
            record("n2", &[&fake]),
            record("n3", &[&link]),
            record("n4", &[&outside]),
            record("n5", &[&format!("{folder}/gone.png")]),
            record("n6", &[&big]),
            record("n7", &[&fifo]),
            record("n8", &[&through]),
            record("n9", &[&foreign]),
        ];
        std::fs::write(&rig.transcript, lines.clone().map(|l| format!("{l}\n")).concat()).unwrap();
        let offsets: Vec<usize> = lines
            .iter()
            .scan(0, |at, l| {
                let o = *at;
                *at += l.len() + 1;
                Some(o)
            })
            .collect();
        let ask = |chan: u32, offset: usize, index: usize| {
            let mut o = open(chan, None);
            o.kind = "blob".into();
            o.reference = Some(format!("m.{offset}.{index}.image"));
            o.credit = Some(64 << 20);
            rig.plane.open(&o, 1_000);
        };
        ask(5, offsets[0], 0);
        ask(6, offsets[0], 1);
        assert_eq!(
            rig.mock.of("data_ok").iter().map(|ok| (ok["bytes"].clone(), ok["mediaType"].clone())).collect::<Vec<_>>(),
            vec![(json!(bytes.len()), json!("image/png")); 2]
        );
        for (chan, record) in [(7, 1), (8, 2), (9, 3), (10, 4), (11, 5), (12, 6), (13, 7), (14, 8)] {
            ask(chan, offsets[record], 0);
        }
        let refused: Vec<String> = rig.mock.of("data_refused").iter().map(|r| r["code"].as_str().unwrap().to_owned()).collect();
        assert_eq!(refused, ["unsupported", "not_found", "outside_folders", "not_found", "too_large", "not_found", "not_found", "outside_folders"]);
        std::fs::remove_dir_all(&folder).unwrap();
    }

    // A gate whose registry scan for the list is slow.
    struct SlowList {
        inner: RegistryGate,
        wait: Duration,
    }

    impl Gate for SlowList {
        fn admit(&self, session: &str, task: Option<&str>) -> Result<Admitted, &'static str> {
            self.inner.admit(session, task)
        }
        fn listable(&self, entry: &Entry) -> bool {
            self.inner.listable(entry)
        }
        fn listing(&self) -> Option<Vec<Entry>> {
            std::thread::sleep(self.wait);
            None
        }
    }

    // The plane's lock is held for the diff and the send only: a list open that scans the registry for 2 s never holds back a file event on a session channel.
    #[cfg_attr(windows, ignore = "no file events on Windows yet")]
    #[test]
    fn timed_plane_push_not_behind_list() {
        let dir = TempDir::new("plane-behind-list");
        let rig = rig_in(dir, None);
        let mut file = std::fs::File::create(&rig.transcript).unwrap();
        writeln!(file, "{}", record(0)).unwrap();
        let registry = Arc::new(Registry::new(rig._dir.path().join(".claude")));
        let gate = Arc::new(SlowList { inner: RegistryGate { registry: Arc::clone(&registry), holds: Box::new(|_| true) }, wait: Duration::from_secs(2) });
        let plane = Plane::new(Config { port: rig.mock.clone(), gate, registry, keys: None, cursors: None, tick_ms: 10_000, timer: false });
        plane.open(&open(5, None), 1_000);
        assert_eq!(rig.mock.of("data_blocks").len(), 1);
        std::thread::sleep(Duration::from_millis(50)); // the watcher is armed
        let listing = {
            let plane = plane.clone();
            std::thread::spawn(move || {
                let mut list = open(6, None);
                list.kind = "list".into();
                plane.open(&list, 2_000)
            })
        };
        std::thread::sleep(Duration::from_millis(200)); // the list open is inside its 2 s scan
        let started = std::time::Instant::now();
        file.write_all(format!("{}\n", record(1)).as_bytes()).unwrap();
        assert!(wait_for(&rig.mock, "data_blocks", 2), "the append was pushed");
        let took = started.elapsed();
        assert!(!listing.is_finished(), "the list open was still scanning when the push arrived");
        assert!(took < Duration::from_millis(200), "the push waited behind the list: {took:?}");
        assert_eq!(listing.join().unwrap(), "ok");
        assert_eq!(rig.mock.of("data_sessions").len(), 1);
    }

    // A gate whose scan for the list stays inside it until it is let go, and whose admission of the task `held` does too.
    struct HeldGate {
        inner: RegistryGate,
        inside: Arc<std::sync::atomic::AtomicBool>,
        held: Mutex<std::sync::mpsc::Receiver<()>>,
        admitting: Arc<std::sync::atomic::AtomicBool>,
        admit: Mutex<std::sync::mpsc::Receiver<()>>,
    }

    impl Gate for HeldGate {
        fn admit(&self, session: &str, task: Option<&str>) -> Result<Admitted, &'static str> {
            if task == Some("held") {
                self.admitting.store(true, std::sync::atomic::Ordering::SeqCst);
                let _ = self.admit.lock().unwrap().recv_timeout(Duration::from_secs(10));
            }
            self.inner.admit(session, task)
        }
        fn listable(&self, entry: &Entry) -> bool {
            self.inner.listable(entry)
        }
        fn listing(&self) -> Option<Vec<Entry>> {
            self.inside.store(true, std::sync::atomic::Ordering::SeqCst);
            let _ = self.held.lock().unwrap().recv_timeout(Duration::from_secs(10));
            None
        }
    }

    struct Held {
        rig: Rig,
        plane: Plane,
        /// A scan for the list is under way, and what lets one go (dropped, it lets every later one go).
        inside: Arc<std::sync::atomic::AtomicBool>,
        release: std::sync::mpsc::Sender<()>,
        /// The same for the admission of the task `held`.
        admitting: Arc<std::sync::atomic::AtomicBool>,
        admit: std::sync::mpsc::Sender<()>,
    }

    // A plane over a transcript of one small picture, behind a `HeldGate`. `threads` gives it its own, as the host's planes have.
    fn held_rig(name: &str, threads: bool) -> Held {
        let rig = rig_in(TempDir::new(name), None);
        let line = json!({"type":"user","uuid":"p1","timestamp":"2026-01-01T00:00:00.000Z","message":{"role":"user","content":[{"type":"image","source":{"type":"base64","media_type":"image/png","data":"iVBORw0KGgo="}}]}});
        std::fs::write(&rig.transcript, format!("{line}\n")).unwrap();
        let registry = Arc::new(Registry::new(rig._dir.path().join(".claude")));
        let (inside, admitting) = (Arc::new(std::sync::atomic::AtomicBool::new(false)), Arc::new(std::sync::atomic::AtomicBool::new(false)));
        let ((release, held), (admit, admits)) = (std::sync::mpsc::channel(), std::sync::mpsc::channel());
        let inner = RegistryGate { registry: Arc::clone(&registry), holds: Box::new(|_| true) };
        let gate =
            Arc::new(HeldGate { inner, inside: Arc::clone(&inside), held: Mutex::new(held), admitting: Arc::clone(&admitting), admit: Mutex::new(admits) });
        let plane = Plane::new(Config { port: rig.mock.clone(), gate, registry, keys: None, cursors: None, tick_ms: 10_000, timer: threads });
        Held { rig, plane, inside, release, admitting, admit }
    }

    fn of_kind(chan: u32, kind: &str) -> DataOpen {
        let mut o = open(chan, None);
        o.kind = kind.into();
        if kind == "blob" {
            o.reference = Some("m.0.0.image".into());
        }
        o
    }

    // Up to 6 s, which is less than a held scan stays held (10 s).
    fn wait_until(what: impl Fn() -> bool) -> bool {
        let began = Instant::now();
        while began.elapsed() < Duration::from_secs(6) {
            if what() {
                return true;
            }
            std::thread::sleep(Duration::from_millis(2));
        }
        false
    }

    // The plane's lock is never held over a scan: a picture opened on another thread is whole on the port while a list open is still inside its scan.
    #[test]
    fn a_picture_opened_on_another_thread_is_whole_while_a_list_open_is_still_scanning() {
        let Held { rig, plane, inside, release, .. } = held_rig("plane-blob-beside-list", false);
        let listing = {
            let plane = plane.clone();
            std::thread::spawn(move || plane.open(&of_kind(6, "list"), 1_000))
        };
        assert!(wait_until(|| inside.load(std::sync::atomic::Ordering::SeqCst)), "the list open is inside its scan");
        let started = Instant::now();
        assert_eq!(plane.open(&of_kind(7, "blob"), 1_000), "ok");
        let took = started.elapsed();
        assert!(!listing.is_finished(), "the list open was still scanning when the picture was whole");
        assert_eq!(rig.mock.parts.lock().unwrap().len(), 1);
        assert!(took < Duration::from_secs(1), "the picture waited behind the list: {took:?}");
        println!("measured: blob open beside a held list open, two threads on one plane: {took:?}");
        release.send(()).unwrap();
        assert_eq!(listing.join().unwrap(), "ok");
    }

    fn kinds_on(mock: &Mock, chan: u32) -> Vec<String> {
        mock.texts.lock().unwrap().iter().filter(|v| v["chan"] == chan).map(|v| v["type"].as_str().unwrap_or_default().to_owned()).collect()
    }

    // The serving thread hands the reading of an open to another: with a session open still inside its admission, the picture opened after it is whole on the
    // port, its frames in their order and once.
    #[test]
    fn served_in_order_a_picture_is_whole_while_the_session_opened_before_it_is_still_reading() {
        let Held { rig, plane, admitting, admit, .. } = held_rig("plane-lanes-beside-session", false);
        let lanes = super::super::lanes::Lanes::start("test-data").unwrap();
        let ended = Arc::new(Mutex::new(Vec::new()));
        let told = |chan: u32| {
            let ended = Arc::clone(&ended);
            move |code: &'static str, _: Timed| ended.lock().unwrap().push((chan, code))
        };
        let mut slow = open(8, None);
        slow.task = Some("held".into());
        // The serving thread: the frames in the order they came, as the link's and the window's threads serve them.
        let started = Instant::now();
        let serving = {
            let (plane, slow_told, quick_told) = (plane.clone(), told(8), told(7));
            std::thread::spawn(move || {
                lanes.open(&plane, &slow, 1_000, slow_told);
                lanes.open(&plane, &of_kind(7, "blob"), 1_000, quick_told);
                lanes
            })
        };
        assert!(wait_until(|| admitting.load(std::sync::atomic::Ordering::SeqCst)), "the session open is inside its admission");
        let whole = wait_until(|| ended.lock().unwrap().len() == 1);
        let took = started.elapsed();
        println!("measured: blob open served behind a held session open: {took:?} (whole: {whole})");
        assert!(whole, "the picture waited behind the session's open: nothing of it after {took:?}");
        assert_eq!(*ended.lock().unwrap(), [(7, "ok")]);
        assert_eq!(kinds_on(&rig.mock, 7), ["data_ok", "data_end"]);
        assert_eq!(rig.mock.parts.lock().unwrap().len(), 1);
        assert!(kinds_on(&rig.mock, 8).is_empty(), "the session open is still reading");
        admit.send(()).unwrap();
        let _lanes = serving.join().unwrap();
        assert!(wait_until(|| ended.lock().unwrap().len() == 2), "the session open ended");
        assert_eq!(kinds_on(&rig.mock, 8), ["data_refused"], "the task has no transcript");
    }

    // The parts of an `attach_put` follow its open at once: its open is answered on the serving thread, never behind another open's reading.
    #[test]
    fn served_in_order_an_attach_put_is_answered_where_it_came_while_a_session_open_is_still_reading() {
        let Held { rig, plane, admitting, admit, .. } = held_rig("plane-lanes-put", false);
        let lanes = super::super::lanes::Lanes::start("test-put").unwrap();
        let mut slow = open(8, None);
        slow.task = Some("held".into());
        lanes.open(&plane, &slow, 1_000, |_, _| {});
        assert!(wait_until(|| admitting.load(std::sync::atomic::Ordering::SeqCst)), "the session open is inside its admission");
        let answered = Arc::new(Mutex::new(None));
        let told = {
            let answered = Arc::clone(&answered);
            move |code: &'static str, _: Timed| *answered.lock().unwrap() = Some(code)
        };
        lanes.open(&plane, &put_open(9, ID, "put-1", 8), 1_000, told);
        // This gate keeps no place for files: the answer is its refusal, and it is there when the call returns.
        assert_eq!(*answered.lock().unwrap(), Some("unsupported"));
        assert_eq!(kinds_on(&rig.mock, 9), ["data_refused"]);
        admit.send(()).unwrap();
    }

    // The scan for the lists is a thread of the plane's own: with it held, the list open is answered, and a session's append is pushed on its file event.
    #[cfg_attr(windows, ignore = "no file events on Windows yet")]
    #[test]
    fn a_scan_for_the_lists_holds_back_neither_the_open_that_asked_for_it_nor_a_push() {
        let Held { rig, plane, inside, release, .. } = held_rig("plane-lister", true);
        let now = crate::code::now_ms();
        let mut file = std::fs::OpenOptions::new().append(true).open(&rig.transcript).unwrap();
        assert_eq!(plane.open(&open(5, None), now), "ok");
        std::thread::sleep(Duration::from_millis(50)); // the watcher is armed
        let started = Instant::now();
        assert_eq!(plane.open(&of_kind(6, "list"), now), "ok");
        let opened = started.elapsed();
        assert!(wait_until(|| inside.load(std::sync::atomic::Ordering::SeqCst)), "the scan is under way");
        let pushed = Instant::now();
        writeln!(file, "{}", record(1)).unwrap();
        assert!(wait_until(|| kinds_on(&rig.mock, 5).len() == 3), "the append was pushed while the scan was held");
        println!("measured: list open {opened:?} and a push {:?}, with the scan for the lists held", pushed.elapsed());
        assert!(opened < Duration::from_secs(1), "the list open waited for its scan: {opened:?}");
        assert_eq!(kinds_on(&rig.mock, 6), ["data_ok"], "the scan is not over");
        release.send(()).unwrap();
        assert!(wait_until(|| kinds_on(&rig.mock, 6).len() == 2), "the rows follow the scan");
        assert_eq!(kinds_on(&rig.mock, 6), ["data_ok", "data_sessions"]);
        assert_eq!(rig.mock.of("data_sessions")[0]["full"], true);
    }

    // A list closed while its scan is still going sends nothing more, and a picture queued behind another that is closed before its turn is never read.
    #[test]
    fn a_list_closed_inside_its_scan_sends_no_rows_and_an_open_closed_before_its_turn_is_told_nothing() {
        let Held { rig, plane, inside, release, .. } = held_rig("plane-lanes-closed", false);
        let lanes = super::super::lanes::Lanes::start("test-closed").unwrap();
        let ended = Arc::new(Mutex::new(Vec::new()));
        let told = |chan: u32| {
            let ended = Arc::clone(&ended);
            move |code: &'static str, _: Timed| ended.lock().unwrap().push((chan, code))
        };
        lanes.open(&plane, &of_kind(6, "list"), 1_000, told(6));
        assert!(wait_until(|| inside.load(std::sync::atomic::Ordering::SeqCst)));
        // A second list waits its turn behind the first; the server closes both.
        lanes.open(&plane, &of_kind(9, "list"), 1_000, told(9));
        plane.close(&DataClose { chan: 6 });
        plane.close(&DataClose { chan: 9 });
        release.send(()).unwrap();
        assert!(wait_until(|| ended.lock().unwrap().len() == 2));
        assert_eq!(kinds_on(&rig.mock, 6), ["data_ok"], "no rows after the close");
        assert!(kinds_on(&rig.mock, 9).is_empty(), "closed before its turn: not a frame");
        assert!(ended.lock().unwrap().contains(&(9, CLOSED)));
        assert_eq!(plane.open_count(), 0);
    }

    fn five_records(rig: &Rig) {
        let mut file = std::fs::File::create(&rig.transcript).unwrap();
        for i in 0..5 {
            writeln!(file, "{}", record(i)).unwrap();
        }
    }

    // A credit is never ahead of its open: one that comes while the open still reads is the channel's when it is seated, and so is the renewal it carries.
    #[test]
    fn a_credit_that_comes_while_an_open_still_reads_is_the_channels_when_it_is_seated() {
        let rig = rig_in(TempDir::new("plane-credit-early"), None);
        five_records(&rig);
        let mut o = open(4, None);
        o.credit = Some(1);
        let opening = rig.plane.begin(&o, 1_000).ok().unwrap();
        rig.plane.credit(&DataCredit { chan: 4, bytes: 1 << 20 }, 50_000);
        assert_eq!(opening.finish().0, "ok");
        assert_eq!(kinds_on(&rig.mock, 4), ["data_ok", "data_blocks"], "the blocks were not held for a credit that had come");
        // The lease counts from the credit, not from the frame the open came in.
        rig.plane.tick(1_000 + LEASE_MS + 1);
        assert_eq!(rig.plane.open_count(), 1);
        rig.plane.tick(50_000 + LEASE_MS + 1);
        assert_eq!(rig.plane.open_count(), 0);
    }

    // A close is never ahead of its open either: the open that was reading is not seated and sends nothing, and the number is free again.
    #[test]
    fn a_channel_closed_while_its_open_still_reads_is_never_seated_and_is_told_nothing() {
        let rig = rig_in(TempDir::new("plane-close-early"), None);
        five_records(&rig);
        for kind in ["session", "list"] {
            let opening = rig.plane.begin(&of_kind(4, kind), 1_000).ok().unwrap();
            rig.plane.close(&DataClose { chan: 4 });
            assert_eq!(opening.finish().0, CLOSED, "{kind}");
            assert!(rig.mock.texts.lock().unwrap().is_empty(), "{kind}: a closed channel was sent a frame");
            assert_eq!(rig.plane.open_count(), 0, "{kind}");
        }
        // A refusal the read would have made is not told either.
        let mut gone = of_kind(4, "blob");
        gone.reference = Some("m.0.9.image".into());
        let opening = rig.plane.begin(&gone, 1_000).ok().unwrap();
        rig.plane.close(&DataClose { chan: 4 });
        assert_eq!(opening.finish().0, CLOSED);
        assert!(rig.mock.texts.lock().unwrap().is_empty());
        assert_eq!(rig.plane.open(&open(4, None), 2_000), "ok", "the number is free again");
    }

    // A pause ends what is open and refuses what is still reading, as it would an open that came after it; the link's end tells it nothing.
    #[test]
    fn an_open_still_reading_at_a_pause_is_refused_denied_and_at_the_links_end_is_dropped() {
        let rig = rig_in(TempDir::new("plane-pause-early"), None);
        five_records(&rig);
        let opening = rig.plane.begin(&open(4, None), 1_000).ok().unwrap();
        rig.plane.end_all();
        assert_eq!(opening.finish().0, "denied");
        assert_eq!(kinds_on(&rig.mock, 4), ["data_refused"]);
        assert_eq!(rig.mock.of("data_refused")[0]["code"], "denied");
        let opening = rig.plane.begin(&open(5, None), 1_000).ok().unwrap();
        rig.plane.close_all();
        assert_eq!(opening.finish().0, CLOSED);
        assert!(kinds_on(&rig.mock, 5).is_empty());
        assert_eq!(rig.plane.open_count(), 0);
    }

    // An open that is still reading holds its number until it is closed; then the number is the next open's, and what the first one read is nobody's.
    #[test]
    fn a_number_closed_while_its_open_still_reads_goes_to_the_next_open_which_the_first_never_disturbs() {
        let rig = rig_in(TempDir::new("plane-opening-number"), None);
        five_records(&rig);
        let first = rig.plane.begin(&open(1, None), 1_000).ok().unwrap();
        assert_eq!(rig.plane.begin(&open(1, None), 1_000).err().map(|refused| refused.0), Some("invalid_args"));
        assert_eq!(kinds_on(&rig.mock, 1), ["data_refused"]);
        rig.plane.close(&DataClose { chan: 1 });
        let mut small = open(1, None);
        small.credit = Some(1);
        let second = rig.plane.begin(&small, 2_000).ok().unwrap();
        // The first open ends after the second took the number: it is told nothing, and the credit that came is the second's.
        rig.plane.credit(&DataCredit { chan: 1, bytes: 1 << 20 }, 2_000);
        assert_eq!(first.finish().0, CLOSED);
        assert_eq!(kinds_on(&rig.mock, 1), ["data_refused"]);
        assert_eq!(second.finish().0, "ok");
        assert_eq!(kinds_on(&rig.mock, 1), ["data_refused", "data_ok", "data_blocks"]);
        assert_eq!(rig.plane.open_count(), 1);
    }

    // Opens that wait their turn hold no place in a limit: a viewer that asks for more pictures at once than may be open together is served each in its turn.
    #[test]
    fn more_pictures_asked_for_at_once_than_may_be_open_together_are_each_served_in_their_turn() {
        let Held { rig, plane, .. } = held_rig("plane-opening-burst", false);
        let asked = MAX_ONE_SHOTS as u32 + 4;
        let reading: Vec<Opening> = (0..asked).map(|n| plane.begin(&of_kind(100 + n, "blob"), 1_000).ok().unwrap()).collect();
        for opening in reading {
            assert_eq!(opening.finish().0, "ok");
        }
        assert_eq!(rig.mock.of("data_end").len(), asked as usize);
        assert!(rig.mock.of("data_refused").is_empty());
        // One given up before it read gives its number back.
        drop(plane.begin(&of_kind(7, "blob"), 1_000).ok().unwrap());
        assert_eq!(plane.open(&of_kind(7, "blob"), 1_000), "ok");
    }

    // A gate that names the session's folders, so a kept file of a note is readable (`notes::read_kept`).
    #[cfg(unix)]
    struct FoldersGate {
        inner: RegistryGate,
        folders: Vec<String>,
    }

    #[cfg(unix)]
    impl Gate for FoldersGate {
        fn admit(&self, session: &str, task: Option<&str>) -> Result<Admitted, &'static str> {
            self.inner.admit(session, task)
        }
        fn listable(&self, entry: &Entry) -> bool {
            self.inner.listable(entry)
        }
        fn session_folders(&self, _session: &str) -> Vec<String> {
            self.folders.clone()
        }
    }

    /// A rig whose session's folders are `folder`, over a transcript that holds a live attach's record (the host's note of a kept picture and a kept text file) at a non-zero offset,
    /// then newer words. Returns the rig, the record's offset and the id of the newest block.
    #[cfg(unix)]
    fn kept_rig(dir: TempDir) -> (Rig, u64, String) {
        let folder = dir.path().join("work");
        let place = folder.join(".sylo-attachments").join(ID);
        std::fs::create_dir_all(&place).unwrap();
        let folder = folder.canonicalize().unwrap().to_string_lossy().into_owned();
        let (picture, file) =
            (format!("{folder}/.sylo-attachments/{ID}/0123456789abcdef-picture.webp"), format!("{folder}/.sylo-attachments/{ID}/fedcba9876543210-note.txt"));
        std::fs::write(&picture, b"RIFF....WEBPxx").unwrap();
        std::fs::write(&file, "fruit: kiwi\n").unwrap();
        let claude = dir.path().join(".claude");
        std::fs::create_dir_all(claude.join("sessions")).unwrap();
        let cwd = "/work/p";
        let transcript = claude.join("projects").join(super::super::registry::slug(cwd)).join(format!("{ID}.jsonl"));
        std::fs::create_dir_all(transcript.parent().unwrap()).unwrap();
        std::fs::write(claude.join("sessions/1.json"), json!({"pid":1,"sessionId":ID,"cwd":cwd,"name":"p","status":"busy","updatedAt":5}).to_string()).unwrap();
        let kept = [
            crate::code::attach::Kept { path: PathBuf::from(&picture), kind: crate::code::attach::Kind::Image },
            crate::code::attach::Kept { path: PathBuf::from(&file), kind: crate::code::attach::Kind::Text },
        ];
        let said = format!("look at these{}", crate::code::attach::words(&kept));
        let attach =
            json!({"type":"user","uuid":"a0001","timestamp":"2026-01-01T00:00:10.000Z","message":{"role":"user","content":said},"origin":{"kind":"human"}})
                .to_string();
        let mut body = format!("{}\n{}\n", record(0), record(1));
        let offset = body.len() as u64;
        body.push_str(&format!("{attach}\n"));
        for i in 11..15 {
            body.push_str(&format!("{}\n", record(i)));
        }
        std::fs::write(&transcript, body).unwrap();
        let registry = Arc::new(Registry::new(claude));
        let mock = Arc::new(Mock::default());
        let gate = Arc::new(FoldersGate { inner: RegistryGate { registry: Arc::clone(&registry), holds: Box::new(|_| true) }, folders: vec![folder] });
        let cursors = dir.path().join("stream-cursors.json");
        let plane = Plane::new(Config { port: mock.clone(), gate, registry, keys: None, cursors: Some(cursors.clone()), tick_ms: 10_000, timer: false });
        (Rig { _dir: dir, mock, plane, transcript, cursors }, offset, String::from("u0014#0"))
    }

    /// The blocks of every `data_blocks` frame of a channel, in order.
    #[cfg(unix)]
    fn blocks_of(mock: &Mock, chan: u32) -> Vec<Value> {
        mock.of("data_blocks").into_iter().filter(|f| f["chan"] == chan).flat_map(|f| f["blocks"].as_array().cloned().unwrap_or_default()).collect()
    }

    /// The bytes and media type a blob open answers on `chan`.
    #[cfg(unix)]
    fn blob(rig: &Rig, chan: u32, reference: &str) -> Result<(usize, String), String> {
        let mut o = open(chan, None);
        o.kind = "blob".into();
        o.reference = Some(reference.to_owned());
        o.credit = Some(64 << 20);
        rig.plane.open(&o, 1_000);
        if let Some(ok) = rig.mock.of("data_ok").into_iter().find(|f| f["chan"] == chan) {
            return Ok((ok["bytes"].as_u64().unwrap() as usize, ok["mediaType"].as_str().unwrap().to_owned()));
        }
        Err(rig
            .mock
            .of("data_refused")
            .into_iter()
            .find(|f| f["chan"] == chan)
            .map_or_else(|| String::from("no answer"), |f| f["code"].as_str().unwrap().to_owned()))
    }

    /// The attach record's chips, as a frame carries them: a picture then a text file, each a reference to this record and its place in it, which the blob open reads back.
    #[cfg(unix)]
    fn assert_kept_chips(rig: &Rig, chan: u32, blocks: &[Value], offset: u64, what: &str) {
        let of = |kind: &str| blocks.iter().find(|b| b["id"].as_str().is_some_and(|id| id.contains("#a0001#")) && b["kind"] == kind);
        let (image, file) = (of("image").and_then(|b| b["image"]["ref"].as_str()), of("file").and_then(|b| b["file"]["ref"].as_str()));
        assert!(of("text").is_some() && image.is_some() && file.is_some(), "{what}: the words, the picture and the file: {blocks:?}");
        assert_eq!(image, Some(format!("m.{offset}.1.image").as_str()), "{what}");
        assert_eq!(file, Some(format!("m.{offset}.2.file").as_str()), "{what}");
        assert_eq!(blob(rig, chan * 10 + 1, image.unwrap()), Ok((14, String::from("image/webp"))), "{what}: the picture");
        assert_eq!(blob(rig, chan * 10 + 2, file.unwrap()), Ok((12, String::from("text/plain"))), "{what}: the file");
        let drawn = serde_json::to_string(blocks).unwrap();
        assert!(!drawn.contains("cannot show here") && !drawn.contains(", a text file") && !drawn.contains("sylo-attachments"), "{what}: {drawn}");
    }

    // A live attach's chips hold no data: they are sendable only through the position their record gave them. A reset open and a page must give the same chips the live tail does,
    // each a reference that reads back its own record (the owner's thread showed "cannot show here" on a later reload, and a thumbnail that never loaded).
    #[cfg(unix)]
    #[test]
    fn a_live_attach_note_keeps_its_chips_on_a_reset_open_and_a_page() {
        let (rig, offset, newest) = kept_rig(TempDir::new("plane-kept"));
        // (a) no position: the whole tail again
        rig.plane.open(&open(3, None), 1_000);
        assert_kept_chips(&rig, 3, &blocks_of(&rig.mock, 3), offset, "a reset open");
        // (b) a position of another epoch: the same
        rig.plane.open(&open(4, Some((7, 3))), 1_000);
        assert_kept_chips(&rig, 4, &blocks_of(&rig.mock, 4), offset, "an open from another epoch");
        // (c) a page above the newest block
        let mut page = open(5, None);
        page.kind = "page".into();
        page.before = Some(newest);
        rig.plane.open(&page, 1_000);
        assert_kept_chips(&rig, 5, &blocks_of(&rig.mock, 5), offset, "a page");
    }

    // A reference a frame carries names its own record: no page puts offset 0 and a batch index on a block, so no blob open of a page answers `not_found`.
    #[cfg(unix)]
    #[test]
    fn a_page_never_names_another_records_blob() {
        let (rig, _, newest) = kept_rig(TempDir::new("plane-page-refs"));
        let mut page = open(5, None);
        page.kind = "page".into();
        page.before = Some(newest);
        rig.plane.open(&page, 1_000);
        let refs: Vec<String> = blocks_of(&rig.mock, 5)
            .iter()
            .flat_map(|b| [b["image"]["ref"].clone(), b["file"]["ref"].clone()])
            .filter_map(|r| r.as_str().map(str::to_owned))
            .collect();
        assert_eq!(refs.len(), 2, "the page holds the attach record's two chips: {refs:?}");
        for (n, reference) in refs.iter().enumerate() {
            assert!(blob(&rig, 100 + n as u32, reference).is_ok(), "{reference} resolves to its own record");
        }
    }

    #[test]
    fn a_session_channel_that_cannot_send_holds_at_most_8_mib_and_then_ends() {
        let rig = rig_in(TempDir::new("plane-held"), None);
        std::fs::write(&rig.transcript, format!("{}\n", record(0))).unwrap();
        let mut o = open(3, None);
        o.credit = Some(0);
        rig.plane.open(&o, 1_000);
        assert_eq!(rig.plane.open_count(), 1);
        let ends = |rig: &Rig| rig.mock.of("data_end").len();
        for _ in 0..7 {
            let mut st = rig.plane.st();
            rig.plane.send(&mut st, 3, Out::Text("x".repeat(1024 * 1024 - 8)));
        }
        assert_eq!((rig.plane.open_count(), ends(&rig)), (1, 0), "7 MiB is held");
        {
            let mut st = rig.plane.st();
            rig.plane.send(&mut st, 3, Out::Text("x".repeat(1024 * 1024)));
        }
        assert_eq!((rig.plane.open_count(), ends(&rig)), (0, 1), "past 8 MiB the channel ends");
    }

    #[test]
    fn a_kind_a_later_lane_adds_is_unsupported_and_a_session_out_of_scope_is_denied_and_the_sixty_fifth_is_busy() {
        let rig = rig_in(TempDir::new("plane-limits"), None);
        std::fs::write(&rig.transcript, format!("{}\n", record(0))).unwrap();
        let mut o = open(1, None);
        o.kind = "file".into();
        rig.plane.open(&o, 1);
        assert_eq!(rig.mock.of("data_refused")[0]["code"], "unsupported");
        for chan in 100..164 {
            rig.plane.open(&open(chan, None), 1);
        }
        rig.plane.open(&open(200, None), 1);
        assert_eq!(rig.mock.of("data_refused").last().unwrap()["code"], "busy");
    }

    #[test]
    fn a_folder_that_stops_being_allowed_ends_its_open_channels_even_while_the_viewer_keeps_the_lease_alive() {
        let allowed = Arc::new(std::sync::atomic::AtomicBool::new(true));
        let holds = Arc::clone(&allowed);
        let rig = rig_holding(TempDir::new("plane-recheck"), None, Box::new(move |_| holds.load(std::sync::atomic::Ordering::SeqCst)));
        std::fs::write(&rig.transcript, format!("{}\n", record(0))).unwrap();
        rig.plane.open(&open(3, None), 1_000);
        assert_eq!(rig.plane.open_count(), 1);
        rig.plane.tick(10_000);
        assert_eq!((rig.plane.open_count(), rig.mock.of("data_end").len()), (1, 0), "still allowed");
        rig.plane.credit(&DataCredit { chan: 3, bytes: 1024 }, 14_000);
        allowed.store(false, std::sync::atomic::Ordering::SeqCst);
        rig.plane.tick(16_000);
        assert_eq!((rig.plane.open_count(), rig.mock.of("data_end").len()), (0, 1), "the folder is denied now");
    }

    struct Closed(Arc<std::sync::atomic::AtomicBool>);
    impl Gate for Closed {
        fn admit(&self, _: &str, _: Option<&str>) -> Result<Admitted, &'static str> {
            Err("denied")
        }
        fn listable(&self, _: &Entry) -> bool {
            true
        }
        fn serving(&self) -> bool {
            self.0.load(std::sync::atomic::Ordering::SeqCst)
        }
    }

    #[test]
    fn a_host_that_is_paused_or_has_remote_off_ends_every_open_channel_and_end_all_ends_them_at_once() {
        let rig = rig_in(TempDir::new("plane-pause"), None);
        std::fs::write(&rig.transcript, format!("{}\n", record(0))).unwrap();
        rig.plane.open(&open(3, None), 1_000);
        let mut list = open(4, None);
        list.kind = "list".into();
        rig.plane.open(&list, 1_000);
        assert_eq!(rig.plane.open_count(), 2);
        rig.plane.end_all();
        assert_eq!((rig.plane.open_count(), rig.mock.of("data_end").len()), (0, 2));
        // The gate saying the host serves nothing ends them on the next check, whatever admit would say of a session.
        let serving = Arc::new(std::sync::atomic::AtomicBool::new(true));
        let gate = Arc::new(Closed(Arc::clone(&serving)));
        let mock = Arc::new(Mock::default());
        let registry = Arc::new(Registry::new(rig._dir.path().join(".claude")));
        let plane = Plane::new(Config { port: mock.clone(), gate, registry, keys: None, cursors: None, tick_ms: 10_000, timer: false });
        let mut list = open(5, None);
        list.kind = "list".into();
        plane.open(&list, 1_000);
        plane.tick(10_000);
        assert_eq!(plane.open_count(), 1, "serving: a list stays");
        serving.store(false, std::sync::atomic::Ordering::SeqCst);
        plane.tick(16_000);
        assert_eq!((plane.open_count(), mock.of("data_end").len()), (0, 1), "paused or Remote off: it ends");
    }

    #[test]
    fn the_codec_refuses_an_argument_that_would_widen_scope() {
        for extra in ["scope", "folders", "all", "unread"] {
            let text = format!(r#"{{"v":1,"type":"data_open","chan":1,"kind":"session","session":"{ID}","credit":4194304,"{extra}":true}}"#);
            assert!(crate::wire::ToHost::decode(crate::wire::Message::Text(&text)).is_err(), "{extra}");
        }
        let ok = format!(r#"{{"v":1,"type":"data_open","chan":1,"kind":"session","session":"{ID}","credit":4194304}}"#);
        assert!(crate::wire::ToHost::decode(crate::wire::Message::Text(&ok)).is_ok());
    }

    // ---- attach_put (device-host change `host-attach-put`) ----

    const PUT_FOLDER: &str = "~/work";
    const PUT_CANONICAL: &str = "/home/p/work";

    // A gate that finds one session in one folder, as `code_session_attach`'s opening checks do for the person's own.
    struct PutGate {
        session: &'static str,
        serving: bool,
    }

    impl Gate for PutGate {
        fn admit(&self, _: &str, _: Option<&str>) -> Result<Admitted, &'static str> {
            Err("not_found")
        }
        fn listable(&self, _: &Entry) -> bool {
            true
        }
        fn attach_check(&self, session: &str, folder: &str) -> Result<String, &'static str> {
            if !self.serving {
                Err("denied")
            } else if session != self.session {
                Err("not_found")
            } else if folder != PUT_FOLDER {
                Err("outside_folders")
            } else {
                Ok(PUT_CANONICAL.to_owned())
            }
        }
    }

    fn put_plane(session: &'static str, serving: bool) -> (Arc<Mock>, Plane, TempDir) {
        let dir = TempDir::new("put");
        let mock = Arc::new(Mock::default());
        let registry = Arc::new(Registry::new(dir.path().join(".claude")));
        let plane = Plane::new(Config {
            port: mock.clone(),
            gate: Arc::new(PutGate { session, serving }),
            registry,
            keys: None,
            cursors: None,
            tick_ms: 10_000,
            timer: false,
        });
        (mock, plane, dir)
    }

    fn put_open(chan: u32, session: &str, attach: &str, total: u64) -> DataOpen {
        DataOpen {
            kind: "attach_put".into(),
            session: Some(session.into()),
            credit: Some(0),
            folder: Some(PUT_FOLDER.into()),
            attach: Some(attach.into()),
            what: Some("image".into()),
            name: Some("shot.png".into()),
            total: Some(total),
            ..open(chan, None)
        }
    }

    fn put_part(chan: u32, part: u32, last: bool, bytes: &[u8]) -> Vec<u8> {
        let mut message = header(chan, part, last);
        message.extend_from_slice(bytes);
        message
    }

    fn png_of(size: usize) -> Vec<u8> {
        let mut bytes = vec![0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a];
        bytes.resize(size, 7);
        bytes
    }

    const NOW: u64 = 1_000;

    #[test]
    fn attach_put_once() {
        let session = "0000000a-0000-4000-8000-00000000a001";
        let (mock, plane, _dir) = put_plane(session, true);
        let file = png_of(30_000);
        assert_eq!(plane.open(&put_open(5, session, "pic1", 30_000), NOW), "ok");
        assert_eq!(mock.of("data_ok").len(), 1, "answered at the open, before any bytes");
        assert!(mock.of("data_end").is_empty());
        // A part for a channel nobody opened is dropped, with no answer.
        assert_eq!(plane.part(&put_part(9, 1, true, &file), NOW), "dropped");
        assert_eq!(plane.part(&put_part(5, 1, false, &file[..20_000]), NOW), "held");
        assert!(mock.of("data_end").is_empty() && mock.of("data_refused").is_empty());
        assert_eq!(plane.part(&put_part(5, 2, true, &file[20_000..]), NOW), "ok");
        assert_eq!(mock.of("data_end").len(), 1);
        assert_eq!(plane.open_count(), 0);
        // After the last, a part is dropped again.
        assert_eq!(plane.part(&put_part(5, 3, true, &file), NOW), "dropped");
        // Held for the session on this connection, and taken once, as the parts of `code_session_attach` are.
        let scope = format!("session:{session}");
        let bound = |link| attach::opened(&scope, "pic1", &Opened { folder: PUT_FOLDER, link }, NOW);
        assert!(bound(attach::link()), "this connection's");
        assert!(!bound(attach::link() + 1), "a later connection's is not it");
        let taken = attach::claim(&scope, &["pic1"], NOW).expect("held");
        assert_eq!((taken[0].bytes.clone(), taken[0].media, taken[0].name.as_str()), (file, Some("image/png"), "shot.png"));
        assert!(matches!(attach::claim(&scope, &["pic1"], NOW), Err(Refusal::Missing)), "taken once");
        // Another session cannot take what was held for this one.
        assert_eq!(plane.open(&put_open(6, session, "pic2", 9_000), NOW), "ok");
        assert_eq!(plane.part(&put_part(6, 1, true, &png_of(9_000)), NOW), "ok");
        assert!(attach::claim("session:0000000a-0000-4000-8000-00000000a002", &["pic2"], NOW).is_err());
        assert!(attach::claim(&scope, &["pic2"], NOW).is_ok());
    }

    #[test]
    fn attach_put_refuses_at_the_open_what_code_session_attach_refuses() {
        let session = "0000000a-0000-4000-8000-00000000b001";
        let (mock, plane, _dir) = put_plane(session, true);
        let mut elsewhere = put_open(1, session, "pic1", 100);
        elsewhere.folder = Some("~/other".into());
        let mut unknown = put_open(2, "0000000a-0000-4000-8000-00000000b002", "pic1", 100);
        unknown.session = Some("0000000a-0000-4000-8000-00000000b002".into());
        let mut text_too_long = put_open(3, session, "pic1", 1024 * 1024 + 1);
        text_too_long.what = Some("text".into());
        let mut no_total = put_open(4, session, "pic1", 100);
        no_total.total = None;
        for (frame, code) in [(elsewhere, "outside_folders"), (unknown, "not_found"), (text_too_long, "too_large"), (no_total, "invalid_args")] {
            assert_eq!(plane.open(&frame, NOW), code, "{code}");
        }
        assert_eq!(plane.open_count(), 0, "nothing is open and nothing is held");
        assert_eq!(mock.of("data_refused").len(), 4);
        assert!(mock.of("data_ok").is_empty());
        let (mock, plane, _dir) = put_plane(session, false);
        assert_eq!(plane.open(&put_open(1, session, "pic1", 100), NOW), "denied", "paused or Remote off");
        assert_eq!(mock.of("data_refused")[0]["code"], "denied");
    }

    #[test]
    fn attach_put_refuses_bytes_that_are_not_the_file_it_said() {
        let session = "0000000a-0000-4000-8000-00000000c001";
        let (mock, plane, _dir) = put_plane(session, true);
        let scope = format!("session:{session}");
        // Past `total`: refused at once.
        assert_eq!(plane.open(&put_open(1, session, "over", 100), NOW), "ok");
        assert_eq!(plane.part(&put_part(1, 1, false, &png_of(101)), NOW), "invalid_args");
        // The last part short of `total`, and a part out of order.
        assert_eq!(plane.open(&put_open(2, session, "short", 100), NOW), "ok");
        assert_eq!(plane.part(&put_part(2, 1, true, &png_of(60)), NOW), "invalid_args");
        assert_eq!(plane.open(&put_open(3, session, "order", 100), NOW), "ok");
        assert_eq!(plane.part(&put_part(3, 2, false, &png_of(50)), NOW), "invalid_args");
        // Bytes that are not a picture are refused when whole, and nothing is held.
        assert_eq!(plane.open(&put_open(4, session, "text", 100), NOW), "ok");
        assert_eq!(plane.part(&put_part(4, 1, true, &[b'a'; 100]), NOW), "invalid_args");
        assert_eq!(mock.of("data_refused").len(), 4);
        assert!(mock.of("data_end").is_empty(), "a refusal never reads as done");
        assert_eq!(plane.open_count(), 0);
        for id in ["over", "short", "order", "text"] {
            assert!(attach::claim(&scope, &[id], NOW).is_err(), "{id}");
        }
        // A bad header is dropped and closes nothing.
        assert_eq!(plane.open(&put_open(5, session, "head", 100), NOW), "ok");
        for bad in [
            vec![2, 1, 0, 0, 0, 0, 0, 5, 0, 0, 0, 1, 7],
            vec![1, 3, 0, 0, 0, 0, 0, 5, 0, 0, 0, 1, 7],
            vec![1, 1, 0, 9, 0, 0, 0, 5, 0, 0, 0, 1, 7],
            vec![1, 1, 0],
        ] {
            assert_eq!(plane.part(&bad, NOW), "dropped");
        }
        assert_eq!(plane.open_count(), 1);
        // A channel left without parts ends refused, never `data_end`.
        plane.tick(NOW + LEASE_MS + 1);
        assert_eq!(plane.open_count(), 0);
        assert!(mock.of("data_end").is_empty());
        assert_eq!(mock.of("data_refused").last().map(|frame| frame["code"].clone()), Some(json!("unavailable")));
    }

    #[test]
    fn attach_put_is_not_a_blob_channel() {
        let session = "0000000a-0000-4000-8000-00000000d001";
        let (_mock, plane, _dir) = put_plane(session, true);
        // A part for a channel of another kind is dropped.
        let mut list = open(7, None);
        list.kind = "list".into();
        plane.open(&list, NOW);
        assert_eq!(plane.part(&put_part(7, 1, true, &png_of(10)), NOW), "dropped");
        assert_eq!(plane.open_count(), 1);
    }
}
