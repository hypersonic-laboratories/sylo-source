//! What drives the host's connection (`connection`): one thread that hears everything that happens to it, in the order it happened, and
//! does what the state machine answers, in that order, so no frame overtakes the `host_hello` before it. The socket's events, the single
//! entry's results, the page's token and the Mac's sleep and wake all come in as `Event`s. The socket itself, and what the Mac says of
//! itself, are reached through `System`, which `macos` gives on a Mac and the tests stand in for; calls go to the single entry through
//! `Up`, and nowhere else.
//!
//! Two clocks, kept apart. The state machine is fed one that only moves forward (`Forward`), so a wall clock set back stalls no ping and
//! no reconnect. A call is read on the host's own clock (`Up::now`), the one its budget and its Ask are counted on. A token ends by the
//! host's clock too, so its time left is carried over to the forward one when it comes in.

use std::collections::BTreeSet;
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex, PoisonError, Weak};
use std::thread;
use std::time::{Duration, Instant};

use crate::hands::net::Network;

use super::backend::Backend;
use super::code::seq::Sequencer;
use super::code::stream::lanes::Lanes;
use super::code::stream::streams::{MakePlane, Plane, Port};
use super::code::{CodeEvent, Sink};
use super::code_local::Routes;
use super::connection::{Action, Connection, DataIn, Failure, Route, State, Status};
use super::exec::Listener;
use super::kept::Secrets;
use super::link::{EdgeToken, Identity, TokenRefused};
use super::local::Door;
use super::log;
use super::mint::{self, Answer, Outcome, Schedule, Session};
use super::sign::{Home, Sign};
use super::wire::{AskEvent, HostCall, HostCode, HostResult, HostState, Label, Message, Platform};

/// The close code of a device going to sleep, or waking to a socket it can't trust.
const CLOSE_GOING_AWAY: u16 = 1001;
/// How long after the Mac says it will sleep the host stays off the network, in time awake. Asleep, no time passes here, so this ends
/// only on a Mac that stayed awake after all, or woke without saying so.
pub const ASLEEP_FOR_MS: u64 = 30_000;
/// How long the driver waits for a fresh reading of what the host says of itself before it goes on with the last one. The reading
/// reaches into the system (permissions, the lock, the ops), and a call there that never returns must not stop the driver's thread: its
/// pings, its reads of the socket and its reconnects all run on it.
const STATUS_WITHIN_MS: u64 = 1_500;
/// How long the driver's thread may stay inside one event or tick before the watchdog takes the link for stuck, and closes its socket from
/// its own thread so the server's close is not left unread and the Mac isn't shown online on a link nothing serves.
pub const STALL_AFTER_MS: u64 = 45_000;
/// How often the watchdog looks.
const WATCH_EVERY_MS: u64 = 5_000;
/// The label of a Mac whose name the system doesn't give.
const UNNAMED: &str = "Mac";

/// What the driver reaches the system through. No method blocks for long, and none calls back into the driver but through `Driver`.
pub trait System: Send + Sync {
    /// Opens the socket of `attempt` to this build's edge, offering `sylo`, `sylo.host` and `token`. What happens on it is told to `events`.
    fn open(&self, attempt: u64, token: &str, events: &Driver);
    /// The runtime's door on this Mac, read now from its file (the device-host spec, rule 89): none while it isn't listening, or on a system
    /// that hosts no Sylo.
    fn door(&self) -> Option<Door> {
        None
    }
    /// Opens the socket of `attempt` to the runtime on this Mac through `door`, offering `sylo` and `sylo.host` and no token, with the
    /// per-boot secret in `Sylo-Local`. What happens on it is told to `events`.
    fn open_local(&self, attempt: u64, _door: &Door, events: &Driver) {
        events.send(Event::Failed { attempt, failure: Failure::Unreachable });
    }
    /// Sends `text` on the socket of `attempt`, if that is the one open.
    fn send(&self, attempt: u64, text: &str);
    /// Sends one binary message (a data-plane part) on the socket of `attempt`, if that is the one open. A system with no data plane sends none.
    fn send_binary(&self, _attempt: u64, _bytes: &[u8]) {}
    fn close(&self, attempt: u64, code: u16);
    /// Whether the screen is locked. A lock that can't be read counts as locked.
    fn locked(&self) -> bool;
    /// The device's name, as the system shows it.
    fn name(&self) -> String;
    /// Fills `bytes` from the system's source of randomness; false when it gave none.
    fn random(&self, bytes: &mut [u8]) -> bool;
    /// A call runs, or none does any more: the Mac doesn't fall asleep idle meanwhile.
    fn working(&self, working: bool);
    /// The device is linked, or isn't any more: the system doesn't put the app to rest meanwhile.
    fn linked(&self, linked: bool);
    /// The system's way out to this build's backend, which the core asks for its own edge tokens through (`mint`). A system with none leaves the
    /// page to hand over every token.
    fn network(&self) -> Option<Arc<dyn Network>> {
        None
    }
}

/// The host, as the driver reaches it: the single entry for calls, and the link the person made.
pub trait Up: Send + Sync + 'static {
    /// Runs `call`, read at `read_at` on the host's own clock, through the single entry. Returns at once.
    fn call(self: Arc<Self>, call: HostCall, read_at: u64);
    fn cancel(&self, call_id: &str);
    /// Pauses, as the person's own Pause does.
    fn pause(&self);
    fn paused(&self) -> bool;
    /// The ops this host runs now.
    fn ops(&self) -> Vec<&'static str>;
    /// The host's own clock: milliseconds since 1970.
    fn now(&self) -> u64;
    /// Your Sylo refused the host named `host_id`: its link is forgotten, unless the person has linked the device anew meanwhile.
    fn forget(&self, host_id: &str);
    /// What the page shows of the connection changed.
    fn moved(&self);
    /// The link of the host `host_id` was made under `device`, as the server's taking of its proof showed: it is written down with the link.
    fn keep_device(&self, _host_id: &str, _device: [u8; 16]) {}
    /// What makes this host's proof as it connects (the client protocol, rule 972): the device it runs on, once the page named it. None
    /// proves nothing.
    fn signer(&self) -> Option<Arc<dyn super::sign::Sign>> {
        None
    }
    /// Lets go of every prepare the single entry holds for its commit (rule 94), as the runtime on this Mac started again: a commit never
    /// crosses a restart of it (rule 92).
    fn let_go_of_prepares(&self) {}
    /// Your Sylo refused the host but its link is kept for a recheck: nothing may go on acting meanwhile. Ends every coding run and lets go of
    /// every prepare, as an unlink does, without touching the link (the calls were cancelled one by one just before).
    fn stop_acting(&self) {}
    /// The server's Remote grant, as base64url (device-host rule 122): checked in the crypto core and kept when it verifies. A host that signs
    /// nothing takes none.
    fn remote_grant(&self, _grant: &str) {}
    /// How Remote stands on this computer, in one word; none where this host does not say.
    fn readiness(&self) -> Option<super::code::readiness::Remote> {
        None
    }
    /// The system the host says it runs on, read once as the driver starts.
    fn platform(&self) -> Platform {
        Platform::Macos
    }
    /// This build's backend, which the core's own renewal of tokens asks: none for a build given none, or before its edge is known.
    fn backend(&self) -> Option<Backend> {
        None
    }
    /// A token the backend gave, read as the link reads one the page hands: the linked account's, or why not. A token of a device not linked yet is
    /// another account's here: the core's session is only ever for the account this computer is linked to.
    fn check_token(&self, _token: &str) -> Result<EdgeToken, TokenRefused> {
        Err(TokenRefused::Malformed)
    }
    /// Where a session that proved itself is kept apart from memory, where this system has a place for it.
    fn session_secrets(&self) -> Option<Arc<dyn Secrets>> {
        None
    }
}

/// Something that happened to the connection. A token and a frame's text are a credential and the person's content: an event prints
/// neither, as it has no debug form at all.
pub enum Event {
    Opened {
        attempt: u64,
    },
    Failed {
        attempt: u64,
        failure: Failure,
    },
    Text {
        attempt: u64,
        text: String,
    },
    /// A binary message, which is never a frame: its bytes are the part of a file the server hands the host (`attach_put`), or dropped. `bytes` is its size.
    Binary {
        attempt: u64,
        bytes: usize,
        data: Vec<u8>,
    },
    Closed {
        attempt: u64,
        code: u16,
    },
    Result(HostResult),
    Asking {
        call_id: String,
        event: AskEvent,
    },
    /// A coding run's or session's report (`host_code`): told to a server that takes it, held for one that doesn't yet.
    Code(HostCode),
    /// The outbox of finished sessions' digests (device-host spec, rule 118): sent to a server that takes them, and its answers kept in it.
    Handover(Arc<super::code::handover::Handover>),
    /// The host was paused or resumed, or the screen locked or unlocked: what it says of itself is read again.
    Status,
    /// The person linked the device, or it was linked when the app started (which brings no token).
    Linked {
        identity: Identity,
        token: Option<EdgeToken>,
    },
    /// The device's link was replaced by one made under the device it is named under now, for the same account (`hands_relink`): the old
    /// host leaves the server and the new identity connects at once.
    Relinked {
        identity: Identity,
        token: EdgeToken,
    },
    /// A token the link checked.
    Token(EdgeToken),
    /// The session's secret, handed over by the page (`hands_session`): from here on the core asks for its own tokens.
    Session(Session),
    /// The page signed out (`hands_session_forget`): the session is forgotten, in memory and in the keystore.
    SessionForget,
    /// What the backend answered the request of `generation` for a token.
    Minted {
        generation: u64,
        answer: Answer,
    },
    /// The person unlinked the device.
    Unlinked,
    /// The Mac is about to sleep.
    Sleep,
    Wake,
    /// The Mac's network changed (an interface came up or went, an address moved): a connection that was open may be dead, one waiting may go.
    Network,
    /// The host is gone: the thread ends.
    Stop,
}

/// What the page shows of the connection.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Shown {
    pub state: State,
    pub wants_token: bool,
    pub session: SessionWord,
}

impl Default for Shown {
    fn default() -> Self {
        Self { state: State::NotLinked, wants_token: false, session: SessionWord::None }
    }
}

/// Whether the core holds a session to ask for its own tokens with, in one word.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SessionWord {
    None,
    Held,
    /// The backend said the session is dead: the person signs in again.
    SignedOut,
}

impl SessionWord {
    pub const fn name(self) -> &'static str {
        match self {
            Self::None => "none",
            Self::Held => "held",
            Self::SignedOut => "signed_out",
        }
    }
}

/// The session the core holds, and the host it was handed for. `sealed` once its first token proved it the linked account's and the keystore
/// holds it.
struct Held {
    session: Session,
    host: String,
    sealed: bool,
}

/// Where events for the driver go, from any thread.
#[derive(Clone)]
pub struct Driver {
    events: Sender<Event>,
    shown: Arc<Mutex<Shown>>,
    // The number of each coding report in its stream (rule 74 of the device-host spec): kept in a file once the host has a folder for it.
    numbers: Arc<Mutex<Sequencer>>,
    // Whether a `sylo` call of a run's model can reach your Sylo now (`Connection::takes_commands`), as the driver's thread last saw it.
    commands: Arc<AtomicBool>,
    // The data plane (device-host rule 120): its stream, the thread that serves it, and the socket it sends on.
    data: Arc<Data>,
    // The window's own path (`code_local`): how to make its plane, and the calls whose answer goes back to the window and never to your Sylo.
    local: Arc<Local>,
}

#[derive(Default)]
struct Local {
    make: Mutex<Option<MakePlane>>,
    routes: Routes,
}

/// What the data plane's thread is asked to do, in the order it was asked.
enum DataWork {
    Frame(DataIn),
    /// The link came back: every channel reads on from its cursor.
    Back,
    /// The link was forgotten, or the host stops acting: every channel ends.
    End,
    /// The person paused the host: every channel ends with a `data_end`.
    Pause,
}

/// The socket the data plane sends on: the attempt that is open and has the server's `host_hello` taken, or none.
struct LinkPort {
    system: Arc<dyn System>,
    attempt: AtomicU64,
}

impl Port for LinkPort {
    fn up(&self) -> bool {
        self.attempt.load(Ordering::SeqCst) != 0
    }

    fn text(&self, frame: String) {
        match self.attempt.load(Ordering::SeqCst) {
            0 => {}
            attempt => self.system.send(attempt, &frame),
        }
    }

    fn binary(&self, message: Vec<u8>) {
        match self.attempt.load(Ordering::SeqCst) {
            0 => {}
            attempt => self.system.send_binary(attempt, &message),
        }
    }
}

#[derive(Default)]
struct Data {
    port: Mutex<Option<Arc<LinkPort>>>,
    plane: Mutex<Option<Plane>>,
    work: Mutex<Option<Sender<DataWork>>>,
}

impl Data {
    fn submit(&self, work: DataWork) {
        if let Some(tx) = self.work.lock().unwrap_or_else(PoisonError::into_inner).as_ref() {
            let _ = tx.send(work);
        }
    }

    fn announce(&self) -> Option<Vec<super::wire::DataStream>> {
        self.plane.lock().unwrap_or_else(PoisonError::into_inner).as_ref().map(Plane::announce)
    }

    fn set_attempt(&self, attempt: u64) {
        if let Some(port) = self.port.lock().unwrap_or_else(PoisonError::into_inner).as_ref() {
            port.attempt.store(attempt, Ordering::SeqCst);
        }
    }
}

impl Driver {
    /// How the window's own path makes its plane, once the host has one (`Sink::data_local`).
    pub fn local_make(&self) -> Option<MakePlane> {
        self.local.make.lock().unwrap_or_else(PoisonError::into_inner).clone()
    }

    /// Where the window's calls are answered.
    pub fn local_routes(&self) -> Routes {
        Arc::clone(&self.local.routes)
    }

    fn new() -> (Self, Receiver<Event>) {
        let (events, inbox) = mpsc::channel();
        (
            Self {
                events,
                shown: Arc::default(),
                numbers: Arc::new(Mutex::new(Sequencer::memory())),
                commands: Arc::default(),
                data: Arc::default(),
                local: Arc::default(),
            },
            inbox,
        )
    }

    /// Tells the driver what happened. Once the host is gone, nobody hears it.
    pub fn send(&self, event: Event) {
        let _ = self.events.send(event);
    }

    /// Keeps the count of coding reports in `path`, from here on, starting from what an earlier run of the app left there.
    pub fn count_in(&self, path: &Path) {
        *self.numbers.lock().unwrap_or_else(PoisonError::into_inner) = Sequencer::open(path);
    }

    pub fn shown(&self) -> Shown {
        *self.shown.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// A driver nothing runs behind, and where its events arrive, for the tests of what sends them.
    #[cfg(test)]
    pub(crate) fn for_tests() -> (Self, Receiver<Event>) {
        Self::new()
    }
}

// The single entry tells the driver how calls go, and the driver's own thread tells your Sylo.
impl Listener for Driver {
    fn result(&self, result: HostResult) {
        // A call the window made through its own path is answered to the window alone: its answer never rides the edge's connection.
        if let Some(window) = super::code_local::take_route(&self.local.routes, &result.call_id) {
            let _ = window.send(result);
            return;
        }
        self.send(Event::Result(result));
    }

    fn asking(&self, call_id: &str, event: AskEvent) {
        if super::code_local::is_routed(&self.local.routes, call_id) {
            return;
        }
        self.send(Event::Asking { call_id: String::from(call_id), event });
    }

    fn status(&self) {
        self.send(Event::Status);
    }
}

// What the code host tells of the coding it supervises goes to the driver's thread, which sends it in order with everything else.
impl Sink for Driver {
    fn event(&self, event: CodeEvent) {
        let mut report = HostCode::from(&event);
        // Numbered where the reports are made, in the order they are made, whether or not a server hears them now.
        // The lock is held until the report is queued: two reports of a stream are queued in the order they were numbered.
        let mut numbers = self.numbers.lock().unwrap_or_else(PoisonError::into_inner);
        // A `grew` is not numbered (rule 65, change `host-follow`): it carries the session and nothing else, and leaves the stream's count where it was.
        if report.is_numbered()
            && let Some(stream) = report.stream()
        {
            report.seq = numbers.next(&stream);
        }
        self.send(Event::Code(report));
        drop(numbers);
    }

    fn takes_commands(&self) -> bool {
        self.commands.load(Ordering::SeqCst)
    }

    fn handover(&self, outbox: Arc<super::code::handover::Handover>) {
        self.send(Event::Handover(outbox));
    }

    fn data_local(&self, make: MakePlane) {
        *self.local.make.lock().unwrap_or_else(PoisonError::into_inner) = Some(make);
    }

    fn data_port(&self) -> Option<Arc<dyn Port>> {
        self.data.port.lock().unwrap_or_else(PoisonError::into_inner).clone().map(|port| port as Arc<dyn Port>)
    }

    // One thread serves the plane in the order the server sent the frames, off the connection's own, and it stays quick: the reading of an open (the
    // registry, a transcript, a scan of the sessions folder) is another thread's (`Lanes`), so a picture never waits behind a listing.
    fn data_plane(&self, plane: Plane) {
        plane.on_read_lag(Arc::new(|lag_ms| log::event_words("hands.data.receipt", &[("kind", "read"), ("path", "link")], &[("lag_ms", lag_ms)])));
        plane.on_pump(Arc::new(|timed| {
            log::event_words("hands.data.pump", &[("path", "link")], &[("lock_wait_ms", timed.lock_wait_ms), ("work_ms", timed.work_ms)])
        }));
        plane.on_list(Arc::new(|timed| {
            log::event_words("hands.data.list", &[("path", "link")], &[("lock_wait_ms", timed.lock_wait_ms), ("work_ms", timed.work_ms)])
        }));
        let (tx, rx) = mpsc::channel::<DataWork>();
        let served = plane.clone();
        let Ok(lanes) = Lanes::start("sylo-data") else {
            log::event("hands.no_thread", &[]);
            return;
        };
        let spawned = thread::Builder::new().name(String::from("sylo-data")).spawn(move || {
            for work in rx {
                let now = super::code::now_ms();
                match work {
                    DataWork::Frame(DataIn::Open(frame)) => {
                        let began = std::time::Instant::now();
                        let kind = match frame.kind.as_str() {
                            "session" => "session",
                            "page" => "page",
                            "blob" => "blob",
                            "list" => "list",
                            "attach_put" => "attach_put",
                            _ => "other",
                        };
                        lanes.open(&served, &frame, now, move |code, timed| {
                            // Content-free: the kind and the code are words fixed in the program, never an id or a path. `ms` is from the frame to its
                            // answer, so what it has over the two others is the wait for the reading thread.
                            log::event_words(
                                "hands.data.open",
                                &[("kind", kind), ("code", code)],
                                &[
                                    ("ms", u64::try_from(began.elapsed().as_millis()).unwrap_or(u64::MAX)),
                                    ("lock_wait_ms", timed.lock_wait_ms),
                                    ("work_ms", timed.work_ms),
                                ],
                            );
                        });
                    }
                    DataWork::Frame(DataIn::Credit(frame)) => served.credit(&frame, now),
                    DataWork::Frame(DataIn::Part(super::connection::Part(bytes))) => {
                        let code = served.part(&bytes, now);
                        // Content-free: a fixed word and a size. A part nobody opened is dropped and counted here, never answered.
                        log::event_words("hands.data.part", &[("code", code)], &[("bytes", bytes.len() as u64)]);
                    }
                    DataWork::Frame(DataIn::Close(frame)) => {
                        let before = served.open_count();
                        served.close(&frame);
                        log::event("hands.data.close", &[("count", before.saturating_sub(served.open_count()) as u64)]);
                    }
                    DataWork::Back => served.link_back(now),
                    DataWork::End => {
                        log::event("hands.data.close", &[("count", served.open_count() as u64)]);
                        served.close_all();
                    }
                    DataWork::Pause => {
                        log::event("hands.data.close", &[("count", served.open_count() as u64)]);
                        served.end_all();
                    }
                }
            }
        });
        if spawned.is_ok() {
            *self.data.work.lock().unwrap_or_else(PoisonError::into_inner) = Some(tx);
            *self.data.plane.lock().unwrap_or_else(PoisonError::into_inner) = Some(plane);
        } else {
            log::event("hands.no_thread", &[]);
        }
    }
}

/// The host's hold on its driver: dropped with the host, it ends the driver's thread.
pub struct Running(Driver);

impl Running {
    pub const fn driver(&self) -> &Driver {
        &self.0
    }
}

impl Drop for Running {
    fn drop(&mut self) {
        self.0.send(Event::Stop);
    }
}

/// A clock that only moves forward: where it started, and the time that really passed since, whatever the wall clock is set to
/// meanwhile. No time passes on it while the Mac sleeps, so on waking it catches up with the wall clock, when that is ahead.
pub struct Forward {
    started: Instant,
    /// What it read when it started, and every catch-up since.
    base: u64,
}

impl Forward {
    pub fn starting_at(wall: u64) -> Self {
        Self { started: Instant::now(), base: wall }
    }

    pub fn now(&self) -> u64 {
        self.base.saturating_add(u64::try_from(self.started.elapsed().as_millis()).unwrap_or(u64::MAX))
    }

    /// The Mac woke at `wall` by the wall clock: on to it, never back.
    pub fn woke(&mut self, wall: u64) -> u64 {
        self.base = self.base.saturating_add(wall.saturating_sub(self.now()));
        self.now()
    }
}

/// The driver's state, changed by its one thread alone.
struct Core<U: Up> {
    up: Weak<U>,
    system: Arc<dyn System>,
    driver: Driver,
    connection: Connection,
    /// The identity the connection has, by its id.
    host_id: Option<String>,
    /// The attempt whose socket the system holds.
    socket: Option<u64>,
    /// The calls handed to the single entry and not yet answered.
    running: BTreeSet<String>,
    asleep_until: Option<u64>,
    /// A token handed over while the Mac was on its way to sleep, kept for its waking.
    held: Option<EdgeToken>,
    working: bool,
    linked: bool,
    shown: Shown,
    /// The runtime's door the last local attempt read: another secret is another start of it (rule 92).
    door: Option<Door>,
    /// The attempt the data plane sends on now.
    data_attempt: Option<u64>,
    /// What the host says of itself, read off the driver's thread.
    reader: StatusReader,
    /// Where the watchdog sees the driver: whether it is inside an event, and which socket it holds.
    pulse: Arc<Pulse>,
    /// The core's own renewal of tokens (`mint`): its schedule, the session it asks with, and what is known of the request in flight.
    mint: Schedule,
    session: Option<Held>,
    signed_out: bool,
    /// The core's clock and the host's, read when the request in flight was made: a token's end is counted from then.
    asked: Option<(u64, u64)>,
    /// A token the core got that the host would not yet prove a `host_hello` for (`Connection::would_prove`): offered when it would.
    waiting_proof: Option<EdgeToken>,
}

/// What the host says of itself, read by a thread of its own and waited for only a moment: a probe that never returns leaves the last
/// reading standing, and the driver goes on.
struct StatusReader {
    ask: Option<Sender<()>>,
    answers: Receiver<Option<Status>>,
    /// A reading was asked for and has not come back.
    pending: bool,
    last: Option<Status>,
}

impl StatusReader {
    fn new<U: Up>(up: &Arc<U>, system: &Arc<dyn System>, first: Status) -> Self {
        let (ask, asked) = mpsc::channel::<()>();
        let (answer, answers) = mpsc::channel();
        let (weak, system) = (Arc::downgrade(up), Arc::clone(system));
        let spawned = thread::Builder::new().name(String::from("sylo-hands-status")).spawn(move || {
            while asked.recv().is_ok() {
                let Some(up) = weak.upgrade() else { return };
                if answer.send(status_of(&*up, &*system)).is_err() {
                    return;
                }
            }
        });
        if spawned.is_err() {
            log::event("hands.no_thread", &[]);
        }
        Self { ask: spawned.ok().map(|_| ask), answers, pending: false, last: Some(first) }
    }

    /// The newest reading: a fresh one if it comes within `wait_ms`, else the last, with the reading still running.
    fn read(&mut self, wait_ms: u64) -> Option<Status> {
        let Some(ask) = &self.ask else { return self.last.clone() };
        let fresh_ask = !self.pending;
        if fresh_ask && ask.send(()).is_ok() {
            self.pending = true;
        }
        if self.pending {
            // Only the call that asked waits: while an earlier reading is still out, the driver doesn't pay the wait again at each event.
            let got = if fresh_ask {
                self.answers.recv_timeout(Duration::from_millis(wait_ms))
            } else {
                self.answers.try_recv().map_err(|_| RecvTimeoutError::Timeout)
            };
            match got {
                Ok(status) => {
                    self.pending = false;
                    if status.is_some() {
                        self.last = status;
                    }
                }
                Err(RecvTimeoutError::Timeout) => {
                    if fresh_ask {
                        log::event("hands.link.status_slow", &[("ms", wait_ms)]);
                    }
                }
                Err(RecvTimeoutError::Disconnected) => {
                    self.pending = false;
                    self.ask = None;
                }
            }
        }
        self.last.clone()
    }
}

/// What the driver tells its watchdog, from its own thread: since when it has been inside one event or tick, and the socket it holds.
struct Pulse {
    origin: Instant,
    /// Milliseconds since `origin`, plus one, when the driver began what it is doing; 0 while it waits for the next event.
    busy_since: AtomicU64,
    /// The attempt of the socket the driver holds; 0 for none.
    socket: AtomicU64,
}

impl Pulse {
    fn new() -> Self {
        Self { origin: Instant::now(), busy_since: AtomicU64::new(0), socket: AtomicU64::new(0) }
    }

    fn elapsed_ms(&self) -> u64 {
        u64::try_from(self.origin.elapsed().as_millis()).unwrap_or(u64::MAX)
    }

    fn enter(&self) {
        self.busy_since.store(self.elapsed_ms().saturating_add(1), Ordering::SeqCst);
    }

    fn leave(&self) {
        self.busy_since.store(0, Ordering::SeqCst);
    }

    /// The socket to let go of, when the driver has been inside one thing for `stall_ms` or more; taken, so it is let go of once.
    fn stuck_socket(&self, stall_ms: u64) -> Option<u64> {
        let since = self.busy_since.load(Ordering::SeqCst);
        if since == 0 || self.elapsed_ms() < (since - 1).saturating_add(stall_ms) {
            return None;
        }
        Some(self.socket.swap(0, Ordering::SeqCst)).filter(|attempt| *attempt != 0)
    }
}

/// Closes the socket of a driver that stopped, from a thread the driver's trouble can't reach. Ends with the driver.
fn watch(system: &Arc<dyn System>, pulse: &Weak<Pulse>, stall_ms: u64, every_ms: u64) {
    loop {
        thread::sleep(Duration::from_millis(every_ms));
        let Some(pulse) = pulse.upgrade() else { return };
        if let Some(attempt) = pulse.stuck_socket(stall_ms) {
            log::event("hands.link.stalled", &[("attempt", attempt), ("ms", stall_ms)]);
            system.close(attempt, CLOSE_GOING_AWAY);
        }
    }
}

impl<U: Up> Core<U> {
    fn new(up: &Arc<U>, system: Arc<dyn System>, driver: Driver, seed: u64) -> Option<Self> {
        let status = status_of(&**up, &*system)?;
        let first = status.clone();
        let system_for_reader = Arc::clone(&system);
        *driver.data.port.lock().unwrap_or_else(PoisonError::into_inner) = Some(Arc::new(LinkPort { system: Arc::clone(&system), attempt: AtomicU64::new(0) }));
        let mut connection = Connection::new(status, seed);
        connection.speak_as(up.platform());
        let data = Arc::clone(&driver.data);
        connection.set_data(Arc::new(move || data.announce()));
        Some(Self {
            up: Arc::downgrade(up),
            system,
            driver,
            connection,
            host_id: None,
            socket: None,
            running: BTreeSet::new(),
            asleep_until: None,
            held: None,
            working: false,
            linked: false,
            shown: Shown::default(),
            door: None,
            data_attempt: None,
            reader: StatusReader::new(up, &system_for_reader, first),
            pulse: Arc::new(Pulse::new()),
            mint: Schedule::new(seed ^ 0x6d69_6e74_5f73_6564),
            session: None,
            signed_out: false,
            asked: None,
            waiting_proof: None,
        })
    }

    /// When `tick` next has something to do, if ever.
    fn due(&self) -> Option<u64> {
        let link = self.asleep_until.or_else(|| self.connection.next_tick());
        // Nothing is asked of the backend on a Mac that is on its way to sleep, whose network goes with it.
        let mint = if self.asleep_until.is_some() { None } else { self.mint.due() };
        match (link, mint) {
            (Some(link), Some(mint)) => Some(link.min(mint)),
            (link, mint) => link.or(mint),
        }
    }

    /// Takes one event at `now`, on the forward clock. False once the host is gone.
    fn handle(&mut self, event: Event, now: u64) -> bool {
        let Some(up) = self.up.upgrade() else {
            return false;
        };
        // Read at each event, so a device the page names later proves the next connection, and where it connects follows its head.
        let mut actions = Vec::new();
        if let Some(signer) = up.signer() {
            actions.extend(self.route_by(&*signer, now));
            self.connection.sign_with(signer);
            actions.extend(self.connection.reconsider(now));
        }
        actions.extend(self.offer_waiting(now));
        actions.extend(match event {
            Event::Opened { attempt } => {
                // The pictures a connection began to receive are its own: a part that comes on a later one finds them freed (device-host change `host-attach-window`).
                crate::hands::code::attach::next_link();
                self.connection.opened(attempt, now)
            }
            Event::Failed { attempt, failure } => {
                self.ended(attempt);
                self.connection.failed(attempt, failure, now)
            }
            Event::Text { attempt, text } => self.connection.received(attempt, Message::Text(&text), now),
            Event::Binary { attempt, bytes, data } => {
                let mut actions = self.connection.received(attempt, Message::Binary(bytes), now);
                actions.extend(self.connection.binary(attempt, data));
                actions
            }
            Event::Closed { attempt, code } => {
                self.ended(attempt);
                self.connection.closed(attempt, code, now)
            }
            Event::Result(result) => {
                self.running.remove(&result.call_id);
                self.connection.answer(result, now)
            }
            Event::Asking { call_id, event } => self.connection.ask(&call_id, event),
            Event::Code(report) => self.connection.code(report),
            Event::Handover(outbox) => self.connection.set_handover(outbox, now),
            Event::Status => self.say_status(now),
            // Only a connection that isn't linked takes an identity: the one it has stays until the person unlinks or your Sylo refuses it.
            Event::Linked { .. } if self.connection.state() != State::NotLinked => Vec::new(),
            Event::Linked { identity, token } => {
                self.host_id = Some(String::from(identity.host_id()));
                let mut actions = self.connection.link(identity, now);
                if let Some(token) = token {
                    actions.extend(self.take(token.on_clock(up.now(), now), now));
                }
                self.recall_session(&*up, now);
                actions
            }
            Event::Relinked { identity, token } => {
                self.host_id = Some(String::from(identity.host_id()));
                self.held = None;
                let mut actions = self.connection.relink(identity, now);
                actions.extend(self.take(token.on_clock(up.now(), now), now));
                self.recall_session(&*up, now);
                actions
            }
            // A token ends by the host's own clock, and the connection counts on the forward one: its time left is carried over.
            Event::Token(token) => self.take(token.on_clock(up.now(), now), now),
            Event::Session(session) => {
                self.take_session(&*up, session, now);
                Vec::new()
            }
            Event::SessionForget => {
                self.drop_session(&*up);
                Vec::new()
            }
            Event::Minted { generation, answer } => self.minted(&*up, generation, answer, now),
            Event::Unlinked => {
                self.drop_session(&*up);
                self.host_id = None;
                self.held = None;
                self.driver.data.submit(DataWork::End);
                self.connection.leave()
            }
            Event::Sleep => self.sleep(&*up, now),
            Event::Wake => self.wake(now),
            Event::Network => self.network(now),
            Event::Stop => return false,
        });
        // Kept from resting from before the first socket opens until after the last one closes.
        if self.host_id.is_some() {
            self.rest();
        }
        self.act(&up, actions, now);
        self.sync_data();
        self.keep_learned(&*up);
        self.settle(&*up);
        true
    }

    // The data plane sends on the open socket whose `host_hello` the server took, and on none other. A socket that came back is told so, for the
    // channels to read on from their cursors.
    fn sync_data(&mut self) {
        let want = if self.connection.data_open() { self.socket } else { None };
        if want == self.data_attempt {
            return;
        }
        self.data_attempt = want;
        self.driver.data.set_attempt(want.unwrap_or(0));
        if want.is_some() {
            self.driver.data.submit(DataWork::Back);
        }
    }

    // A device the connection learned for the link, from a host_hello the server took, is written down with the link.
    fn keep_learned(&mut self, up: &U) {
        if let (Some(device), Some(host_id)) = (self.connection.take_device(), self.host_id.as_deref()) {
            up.keep_device(host_id, device);
        }
    }

    /// Where the connection goes by the head the window named (the device-host spec, rule 89): the runtime on this Mac while it names this
    /// Mac's device as the home, nowhere while it names another, and the edge while it names none or nothing is named.
    fn route_by(&mut self, signer: &dyn Sign, now: u64) -> Vec<Action> {
        let Some(placed) = signer.placed() else {
            return Vec::new();
        };
        let route = match placed.home {
            Home::None => Route::Edge,
            Home::This => Route::Local,
            Home::Other(_) => Route::Nowhere,
        };
        self.connection.route(route, placed.version, now)
    }

    /// An attempt at the runtime on this Mac: its door read from the file now, a new start of it letting go of every held prepare first, so
    /// no commit crosses it; no door, and the attempt fails as an unreachable socket does, to be tried again later, never anywhere else.
    fn open_local(&mut self, up: &U, attempt: u64) {
        let Some(door) = self.system.door() else {
            log::event("hands.local", &[("door", 0)]);
            self.driver.send(Event::Failed { attempt, failure: Failure::Unreachable });
            return;
        };
        if self.door.as_ref().is_some_and(|last| door.restarted_since(last)) {
            log::event("hands.local", &[("restarted", 1)]);
            up.let_go_of_prepares();
        }
        self.door = Some(door.clone());
        self.hold(Some(attempt));
        self.system.open_local(attempt, &door, &self.driver);
    }

    /// Runs what is due at `now`. False once the host is gone.
    fn tick(&mut self, now: u64) -> bool {
        let Some(up) = self.up.upgrade() else {
            return false;
        };
        if self.asleep_until.is_some_and(|until| now < until) {
            return true;
        }
        self.asleep_until = None;
        if let Some(generation) = self.mint.fire(now) {
            self.start_mint(&*up, generation, now);
        }
        // The lock is read again at every tick, so a lock or an unlock the system never told is still said within a ping's time.
        let mut actions = self.say_status(now);
        actions.extend(self.awake(now));
        self.act(&up, actions, now);
        self.sync_data();
        self.keep_learned(&*up);
        self.settle(&*up);
        true
    }

    // The Mac sleeps: every call stops before its next commit point (one past it finishes), and the socket closes rather than hang, so
    // your Sylo lists the Mac as offline at once. Nothing reconnects until it wakes.
    fn sleep(&mut self, up: &U, now: u64) -> Vec<Action> {
        log::event("hands.sleep", &[("calls", self.running.len() as u64)]);
        self.asleep_until = Some(now.saturating_add(ASLEEP_FOR_MS));
        for call_id in &self.running {
            up.cancel(call_id);
        }
        // A server that takes it hears that the Mac is asleep before the link goes, so it lists the computer as asleep and not as gone.
        if let (Some(attempt), Some(Action::Send { text, .. })) = (self.socket, self.connection.going_to_sleep(now)) {
            self.system.send(attempt, &text);
        }
        self.drop_socket(now)
    }

    // The Mac woke: a socket that was up through a sleep can't be trusted, so the host starts again, and says how it stands now.
    fn wake(&mut self, now: u64) -> Vec<Action> {
        log::event("hands.wake", &[]);
        self.asleep_until = None;
        self.mint.nudge(now);
        let mut actions = self.drop_socket(now);
        actions.extend(self.say_status(now));
        // The token that waited for the waking is the one to connect with: it is taken before the connection is nudged.
        if let Some(token) = self.held.take() {
            actions.extend(self.connection.token(token, now));
        }
        // Connects now, with the waits starting over: the time asleep is no failure of the server to wait out.
        actions.extend(self.connection.nudge(now));
        actions.extend(self.awake(now));
        actions
    }

    // The network changed: what waits for a better moment goes now, and an open connection is asked whether it still lives. Nothing happens
    // on a Mac that is going to sleep, whose network goes with it.
    fn network(&mut self, now: u64) -> Vec<Action> {
        if self.asleep_until.is_some() {
            return Vec::new();
        }
        log::event("hands.network", &[]);
        self.mint.nudge(now);
        self.connection.nudge(now)
    }

    // A token opens a socket at once when one is due, and a socket opened on a Mac about to sleep would hang there, listed as online:
    // such a token waits for the waking.
    fn take(&mut self, token: EdgeToken, now: u64) -> Vec<Action> {
        if self.asleep_until.is_some() {
            self.held = Some(token);
            return Vec::new();
        }
        self.connection.token(token, now)
    }

    // Whether this build can ask its backend for tokens: it was given one, and its system has a way out to it.
    fn can_mint(&self, up: &U) -> bool {
        up.backend().is_some() && self.system.network().is_some()
    }

    // The session the page handed: asked with at once, and kept apart once its first token proves it the linked account's. The same session handed
    // again (every start of the page) changes nothing; another replaces it, and what was kept for the old one goes.
    fn take_session(&mut self, up: &U, session: Session, now: u64) {
        let Some(host) = self.host_id.clone() else {
            return;
        };
        if !self.can_mint(up) {
            return;
        }
        if self.session.as_ref().is_some_and(|held| held.host == host && held.session.same(&session)) {
            return;
        }
        self.forget_kept(up);
        self.session = Some(Held { session, host, sealed: false });
        self.signed_out = false;
        self.mint.give(now);
    }

    // A session kept for the host from an earlier run is asked with at once; one held in memory follows a relink to the new host id.
    fn recall_session(&mut self, up: &U, now: u64) {
        let Some(host) = self.host_id.clone() else {
            return;
        };
        if let Some(held) = &mut self.session {
            if held.host != host {
                if let Some(secrets) = up.session_secrets() {
                    secrets.forget(&held.host);
                }
                held.host = host;
                held.sealed = false;
            }
            return;
        }
        if !self.can_mint(up) {
            return;
        }
        let Some(session) = up.session_secrets().and_then(|secrets| Session::kept(&*secrets, &host)) else {
            return;
        };
        self.session = Some(Held { session, host, sealed: true });
        self.signed_out = false;
        self.mint.give(now);
    }

    // What the keystore holds for the session of this host, or of the one held, is forgotten.
    fn forget_kept(&self, up: &U) {
        let Some(secrets) = up.session_secrets() else {
            return;
        };
        for host in self.session.iter().map(|held| held.host.as_str()).chain(self.host_id.as_deref()) {
            secrets.forget(host);
        }
    }

    // The session is forgotten: in memory and in the keystore. Nothing is asked of the backend until another is handed.
    fn drop_session(&mut self, up: &U) {
        self.forget_kept(up);
        self.session = None;
        self.signed_out = false;
        self.waiting_proof = None;
        self.mint.end();
    }

    // The request is made on a thread of its own: the driver never waits for the network.
    fn start_mint(&mut self, up: &U, generation: u64, now: u64) {
        let request = self.session.as_ref().zip(up.backend()).map(|(held, backend)| held.session.request(&backend));
        self.asked = Some((now, up.now()));
        let started = request.zip(self.system.network()).is_some_and(|(asked, network)| mint::spawn(network, asked, generation, self.driver.clone()));
        if !started {
            self.mint.answered(generation, Outcome::Transient, now);
        }
    }

    // What the backend answered. A token is checked as the page's would be, and only the linked account's reaches the connection.
    fn minted(&mut self, up: &U, generation: u64, answer: Answer, now: u64) -> Vec<Action> {
        if !self.mint.current(generation) {
            return Vec::new();
        }
        let (asked_at, asked_host) = self.asked.unwrap_or((now, up.now()));
        let mut token = None;
        let outcome = match answer {
            Answer::Token(text) => match up.check_token(&text) {
                Ok(checked) => {
                    // The token ends as long after the request was made as it said then, on this clock.
                    let checked = checked.on_clock(asked_host, asked_at);
                    let outcome = Outcome::Good { ends_at: checked.expires_at() };
                    token = Some(checked);
                    outcome
                }
                Err(TokenRefused::OtherAccount) => Outcome::Foreign,
                Err(_) => Outcome::Later,
            },
            Answer::Dead => Outcome::Dead,
            Answer::Limited(ms) => Outcome::Limited(ms),
            Answer::Transient => Outcome::Transient,
        };
        let took = now.saturating_sub(asked_at);
        self.mint.answered(generation, outcome, now);
        match outcome {
            Outcome::Dead => {
                mint::note(401, took);
                self.drop_session(up);
                self.signed_out = true;
                Vec::new()
            }
            Outcome::Foreign => {
                mint::note(1, took);
                self.drop_session(up);
                Vec::new()
            }
            Outcome::Good { .. } => {
                mint::note(200, took);
                if let (Some(held), Some(secrets)) = (&mut self.session, up.session_secrets())
                    && !held.sealed
                {
                    held.sealed = held.session.keep(&*secrets, &held.host);
                }
                token.map_or_else(Vec::new, |token| self.offer(token, now))
            }
            Outcome::Limited(_) => {
                mint::note(429, took);
                Vec::new()
            }
            Outcome::Later => {
                mint::note(2, took);
                Vec::new()
            }
            Outcome::Transient => {
                mint::note(0, took);
                Vec::new()
            }
        }
    }

    // A token the core got is offered to the connection only when the host would say the same `host_hello` it says after a page hand-over.
    fn offer(&mut self, token: EdgeToken, now: u64) -> Vec<Action> {
        if self.connection.would_prove() {
            self.waiting_proof = None;
            self.take(token, now)
        } else {
            self.waiting_proof = Some(token);
            Vec::new()
        }
    }

    fn offer_waiting(&mut self, now: u64) -> Vec<Action> {
        match self.waiting_proof.take() {
            Some(token) => self.offer(token, now),
            None => Vec::new(),
        }
    }

    // Awake: the token that waited is taken, and what is due runs.
    fn awake(&mut self, now: u64) -> Vec<Action> {
        let mut actions = self.held.take().map_or_else(Vec::new, |token| self.connection.token(token, now));
        actions.extend(self.connection.tick(now));
        actions
    }

    // What the host says of itself, read again: your Sylo hears it at once if it changed, or in the next host_hello.
    fn say_status(&mut self, now: u64) -> Vec<Action> {
        self.reader.read(STATUS_WITHIN_MS).map_or_else(Vec::new, |status| self.connection.set_status(status, now))
    }

    fn drop_socket(&mut self, now: u64) -> Vec<Action> {
        let held = self.socket;
        self.hold(None);
        match held {
            Some(attempt) => {
                self.system.close(attempt, CLOSE_GOING_AWAY);
                self.connection.closed(attempt, CLOSE_GOING_AWAY, now)
            }
            None => Vec::new(),
        }
    }

    fn ended(&mut self, attempt: u64) {
        if self.socket == Some(attempt) {
            self.hold(None);
        }
    }

    // The socket the system holds, told to the watchdog too.
    fn hold(&mut self, attempt: Option<u64>) {
        self.socket = attempt;
        self.pulse.socket.store(attempt.unwrap_or(0), Ordering::SeqCst);
    }

    fn act(&mut self, up: &Arc<U>, actions: Vec<Action>, now: u64) {
        for action in actions {
            match action {
                Action::Open { attempt, token } => {
                    self.hold(Some(attempt));
                    self.system.open(attempt, &token, &self.driver);
                }
                Action::OpenLocal { attempt } => self.open_local(up, attempt),
                Action::Send { attempt, text } => self.system.send(attempt, &text),
                Action::Close { attempt, code } => {
                    self.ended(attempt);
                    self.system.close(attempt, code);
                }
                // The page sees these in what the driver shows, below.
                Action::Outdated => {}
                // The core asks the backend for one itself, at once, when it holds a session; the page's hand-over stays as it was.
                Action::WantToken => self.mint.want(now),
                // Read on the host's own clock, which the call's budget and its Ask are counted on.
                Action::Call { call, .. } => {
                    self.running.insert(call.call_id.clone());
                    Arc::clone(up).call(call, up.now());
                }
                Action::Cancel { call_id, .. } => up.cancel(&call_id),
                Action::Grant { grant } => up.remote_grant(&grant),
                Action::Pause => {
                    self.driver.data.submit(DataWork::Pause);
                    up.pause();
                }
                Action::Data(frame) => self.driver.data.submit(DataWork::Frame(frame)),
                Action::StopActing => {
                    self.driver.data.submit(DataWork::End);
                    up.stop_acting();
                }
                Action::NotLinked => {
                    self.drop_session(&**up);
                    self.driver.data.submit(DataWork::End);
                    log::event("hands.not_linked", &[]);
                    if let Some(host_id) = self.host_id.take() {
                        up.forget(&host_id);
                    }
                }
            }
        }
    }

    // The app is kept from resting while the device is linked.
    fn rest(&mut self) {
        let linked = self.host_id.is_some();
        if linked != self.linked {
            self.linked = linked;
            self.system.linked(linked);
        }
    }

    // What follows from where things stand now: the Mac kept awake while a call runs, and the page told when what it shows changed.
    fn settle(&mut self, up: &U) {
        let working = !self.running.is_empty();
        if working != self.working {
            self.working = working;
            self.system.working(working);
        }
        self.rest();
        self.driver.commands.store(self.connection.takes_commands(), Ordering::SeqCst);
        let session = if self.session.is_some() {
            SessionWord::Held
        } else if self.signed_out {
            SessionWord::SignedOut
        } else {
            SessionWord::None
        };
        let shown = Shown { state: self.connection.state(), wants_token: self.connection.wants_token(), session };
        if shown != self.shown {
            self.shown = shown;
            *self.driver.shown.lock().unwrap_or_else(PoisonError::into_inner) = shown;
            up.moved();
        }
    }
}

/// The device's name as the person's other devices show it: the one the system gives, cut to a label, or a plain one when it gives none
/// a label can hold.
pub fn label_of(system: &dyn System) -> Option<Label> {
    Label::from_name(&system.name()).or_else(|| Label::from_name(UNNAMED))
}

// What the host says of itself: paused by the person first, then a locked screen, and the ops it runs, under its label.
fn status_of<U: Up>(up: &U, system: &dyn System) -> Option<Status> {
    let state = if up.paused() {
        HostState::Paused
    } else if system.locked() {
        HostState::Locked
    } else {
        HostState::Ready
    };
    Some(Status::new(state, &up.ops(), label_of(system)?).with_remote(up.readiness()))
}

/// Starts the driver for `up`, on a thread of its own that ends with the host. `seed` spreads its reconnects.
pub fn start<U: Up>(up: &Arc<U>, system: Arc<dyn System>, seed: u64) -> Option<Running> {
    start_watched(up, system, seed, STALL_AFTER_MS, WATCH_EVERY_MS)
}

fn start_watched<U: Up>(up: &Arc<U>, system: Arc<dyn System>, seed: u64, stall_ms: u64, every_ms: u64) -> Option<Running> {
    let (driver, inbox) = Driver::new();
    let watched = Arc::clone(&system);
    let mut core = Core::new(up, system, driver.clone(), seed)?;
    let pulse = Arc::downgrade(&core.pulse);
    if thread::Builder::new().name(String::from("sylo-hands-watch")).spawn(move || watch(&watched, &pulse, stall_ms, every_ms)).is_err() {
        log::event("hands.no_thread", &[]);
    }
    let mut clock = Forward::starting_at(up.now());
    let run = move || {
        loop {
            let now = clock.now();
            let event = match core.due() {
                Some(at) => inbox.recv_timeout(Duration::from_millis(at.saturating_sub(now))),
                None => inbox.recv().map_err(|_| RecvTimeoutError::Disconnected),
            };
            core.pulse.enter();
            let going = match event {
                Ok(Event::Wake) => {
                    let wall = core.up.upgrade().map_or(0, |up| up.now());
                    core.handle(Event::Wake, clock.woke(wall))
                }
                Ok(event) => core.handle(event, clock.now()),
                Err(RecvTimeoutError::Timeout) => core.tick(clock.now()),
                Err(RecvTimeoutError::Disconnected) => false,
            };
            core.pulse.leave();
            if !going {
                return;
            }
        }
    };
    match thread::Builder::new().name(String::from("sylo-hands-link")).spawn(run) {
        Ok(_) => Some(Running(driver)),
        Err(_) => {
            log::event("hands.no_thread", &[]);
            None
        }
    }
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
    use std::sync::mpsc::Receiver;
    use std::sync::{Arc, Mutex, PoisonError};
    use std::thread;
    use std::time::{Duration, Instant};

    use serde_json::{Value, json};

    use super::{ASLEEP_FOR_MS, Core, Driver, Event, Forward, Running, SessionWord, Shown, System, Up, start};
    use crate::hands::backend::Backend;
    use crate::hands::connection::{FIRST_RETRY_MS, Failure, LAST_RETRY_MS, PING_EVERY_MS, State};
    use crate::hands::exec::Listener;
    use crate::hands::kept::Secrets;
    use crate::hands::link::TokenRefused;
    use crate::hands::link::tests::{ENV, NOW, account, identity, linked, with};
    use crate::hands::link::{Checked, EdgeToken, Link};
    use crate::hands::local::Door;
    use crate::hands::mint::Session;
    use crate::hands::net::{Answered, Asked, Network, Unreached};
    use crate::hands::ops::Code;
    use crate::hands::policy::Grant;
    use crate::hands::queue::{Cancelled, Ended, Next, Pushed, Queue, Stop};
    use crate::hands::sign::{Home, Placed, Sign};
    use crate::hands::vectors::sample_args;
    use crate::hands::wire::{AskEvent, HostCall, HostResult, Outcome, PING, PONG, Platform};

    const T: u64 = NOW;
    const WELCOME: &str = r#"{"v":1,"type":"welcome","minor":1,"latestSeq":0}"#;

    fn held<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
        mutex.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// What the stand-in system was asked to do, in order.
    #[derive(Clone, Debug, PartialEq, Eq)]
    enum Did {
        Open(u64, String),
        /// A socket to the runtime on this Mac, with the secret its door gave.
        OpenLocal(u64, String),
        Send(u64, String),
        Binary(u64, Vec<u8>),
        Close(u64, u16),
        Working(bool),
        Linked(bool),
    }

    #[derive(Default)]
    struct Fake {
        did: Mutex<Vec<Did>>,
        locked: AtomicBool,
        name: Mutex<String>,
        /// The runtime's door as its file says now: none while it isn't listening.
        door: Mutex<Option<Door>>,
        /// While set, `open` never returns, as a call into the system that hangs.
        hang_open: AtomicBool,
        /// While set, `locked` never returns.
        hang_locked: AtomicBool,
        /// The way out to the backend, when the build has one.
        net: Mutex<Option<Arc<dyn Network>>>,
    }

    impl System for Fake {
        fn open(&self, attempt: u64, token: &str, _: &Driver) {
            while self.hang_open.load(Ordering::SeqCst) {
                thread::sleep(Duration::from_millis(5));
            }
            held(&self.did).push(Did::Open(attempt, String::from(token)));
        }

        fn door(&self) -> Option<Door> {
            held(&self.door).clone()
        }

        fn open_local(&self, attempt: u64, door: &Door, _: &Driver) {
            held(&self.did).push(Did::OpenLocal(attempt, String::from(door.secret())));
        }

        fn send(&self, attempt: u64, text: &str) {
            held(&self.did).push(Did::Send(attempt, String::from(text)));
        }

        fn send_binary(&self, attempt: u64, bytes: &[u8]) {
            held(&self.did).push(Did::Binary(attempt, bytes.to_vec()));
        }

        fn close(&self, attempt: u64, code: u16) {
            held(&self.did).push(Did::Close(attempt, code));
        }

        fn locked(&self) -> bool {
            while self.hang_locked.load(Ordering::SeqCst) {
                thread::sleep(Duration::from_millis(5));
            }
            self.locked.load(Ordering::SeqCst)
        }

        fn name(&self) -> String {
            held(&self.name).clone()
        }

        fn network(&self) -> Option<Arc<dyn Network>> {
            held(&self.net).clone()
        }

        fn random(&self, bytes: &mut [u8]) -> bool {
            bytes.fill(7);
            true
        }

        fn working(&self, working: bool) {
            held(&self.did).push(Did::Working(working));
        }

        fn linked(&self, linked: bool) {
            held(&self.did).push(Did::Linked(linked));
        }
    }

    /// The host, for these tests: the link's own queue stands where the single entry does, so a cancel stops what the queue says it
    /// stops, and the results are the queue's.
    struct Host {
        wall: AtomicU64,
        paused: AtomicBool,
        queue: Mutex<Queue>,
        calls: Mutex<Vec<(String, u64)>>,
        cancelled: Mutex<Vec<String>>,
        pauses: AtomicU64,
        forgotten: Mutex<Vec<String>>,
        moved: AtomicU64,
        /// Whether this host lists the coding ops, as the Mac's does.
        coding: AtomicBool,
        results: Driver,
        /// The device the page named, and how often the held prepares were let go.
        signer: Mutex<Option<Arc<dyn Sign>>>,
        let_go: AtomicU64,
        /// How often the host was told to stop acting (a refusal whose link is kept for a recheck).
        stopped: AtomicU64,
        /// The word this host says of how Remote stands, when it says one.
        remote: Mutex<Option<crate::hands::code::readiness::Remote>>,
        platform: Platform,
        /// What the core's own renewal of tokens reaches through the host: the link its tokens are checked against, and the keystore.
        minting: Minting,
    }

    /// The host's side of the core's own renewal: the link a token is checked against, and the keystore a proven session is kept in.
    #[derive(Default)]
    struct Minting {
        link: Mutex<Link>,
        keystore: Arc<Keystore>,
    }

    /// A keystore in memory, counting what was kept in it.
    #[derive(Default)]
    struct Keystore {
        held: Mutex<std::collections::BTreeMap<String, String>>,
        kept: AtomicU64,
    }

    impl Secrets for Keystore {
        fn keep(&self, host: &str, secret: &str) -> bool {
            self.kept.fetch_add(1, Ordering::SeqCst);
            held(&self.held).insert(String::from(host), String::from(secret));
            true
        }

        fn read(&self, host: &str) -> Option<String> {
            held(&self.held).get(host).cloned()
        }

        fn forget(&self, host: &str) {
            held(&self.held).remove(host);
        }
    }

    /// The backend, as the tests stand in for it: each request is written down, and answered from what the test queued.
    #[derive(Default)]
    struct FakeNet {
        asked: Mutex<Vec<Asked>>,
        answers: Mutex<std::collections::VecDeque<Result<Answered, Unreached>>>,
    }

    impl Network for FakeNet {
        fn send(&self, asked: &Asked, _keep: &[&str]) -> Result<Answered, Unreached> {
            held(&self.asked).push(asked.clone());
            held(&self.answers).pop_front().unwrap_or(Err(Unreached))
        }
    }

    impl FakeNet {
        fn said(&self, status: u16, body: &str) {
            held(&self.answers).push_back(Ok(Answered { status, headers: Vec::new(), body: body.as_bytes().to_vec() }));
        }

        fn gave(&self, token: &str) {
            self.said(200, &json!({"edgeToken": token, "backendToken": "b", "expires": 0}).to_string());
        }

        fn count(&self) -> usize {
            held(&self.asked).len()
        }
    }

    /// A device named by the page, whose head says where the Sylo lives.
    struct Placing(Mutex<Option<Placed>>);

    impl Sign for Placing {
        fn proof(&self, _: &str, _: &[u8], _: u64) -> Option<Vec<u8>> {
            Some(b"a host proof".to_vec())
        }

        fn can_sign(&self) -> bool {
            true
        }

        fn check(&self, _: &[u8], _: &HostCall, _: &str) -> Result<[u8; 32], Code> {
            Err(Code::CannotSign)
        }

        fn approve(&self, _: &[u8; 32], _: &str, _: u64) -> Result<(String, String), Code> {
            Err(Code::CannotSign)
        }

        fn placed(&self) -> Option<Placed> {
            *held(&self.0)
        }
    }

    fn door(port: u16, byte: u8) -> Door {
        Door::parse(&format!(r#"{{"port":{port},"secret":"{}"}}"#, crate::hands::b64u::encode(&[byte; 32]))).expect("a door")
    }

    impl Up for Host {
        fn call(self: Arc<Self>, call: HostCall, read_at: u64) {
            held(&self.calls).push((call.call_id.clone(), read_at));
            let id = call.call_id.clone();
            if let Pushed::Refused(result) = held(&self.queue).push(call, read_at) {
                self.results.result(result);
                return;
            }
            // One call at a time: this one starts when none runs, and otherwise when the one before it ends.
            let next = held(&self.queue).next(self.paused(), read_at);
            if let Some(Next::Answer(result)) = next {
                assert_eq!(result.call_id, id);
                self.results.result(result);
            }
        }

        fn cancel(&self, call_id: &str) {
            held(&self.cancelled).push(String::from(call_id));
            let cancelled = held(&self.queue).cancel(call_id);
            if let Cancelled::Answered(result) = cancelled {
                self.results.result(result);
            }
        }

        fn pause(&self) {
            self.paused.store(true, Ordering::SeqCst);
            self.pauses.fetch_add(1, Ordering::SeqCst);
        }

        fn paused(&self) -> bool {
            self.paused.load(Ordering::SeqCst)
        }

        fn ops(&self) -> Vec<&'static str> {
            let mut ops = vec!["status", "notes_add", "mail_send"];
            if self.coding.load(Ordering::SeqCst) {
                ops.extend(["code_run", "code_command_result"]);
            }
            ops
        }

        fn now(&self) -> u64 {
            self.wall.load(Ordering::SeqCst)
        }

        fn forget(&self, host_id: &str) {
            held(&self.forgotten).push(String::from(host_id));
        }

        fn moved(&self) {
            self.moved.fetch_add(1, Ordering::SeqCst);
        }

        fn signer(&self) -> Option<Arc<dyn Sign>> {
            held(&self.signer).clone()
        }

        fn let_go_of_prepares(&self) {
            self.let_go.fetch_add(1, Ordering::SeqCst);
        }

        fn stop_acting(&self) {
            self.stopped.fetch_add(1, Ordering::SeqCst);
        }

        fn readiness(&self) -> Option<crate::hands::code::readiness::Remote> {
            *held(&self.remote)
        }

        fn platform(&self) -> Platform {
            self.platform
        }

        fn backend(&self) -> Option<Backend> {
            Some(Backend::for_tests("https://api.example.com"))
        }

        fn check_token(&self, token: &str) -> Result<EdgeToken, TokenRefused> {
            match held(&self.minting.link).check(token, ENV, self.wall.load(Ordering::SeqCst)) {
                Ok(Checked::Token(token)) => Ok(token),
                Ok(Checked::FirstLink(_)) => Err(TokenRefused::OtherAccount),
                Err(why) => Err(why),
            }
        }

        fn session_secrets(&self) -> Option<Arc<dyn Secrets>> {
            let keystore: Arc<dyn Secrets> = self.minting.keystore.clone();
            Some(keystore)
        }
    }

    /// A driver's core with nothing running behind it: each test hands it events and the time, and reads what it did.
    struct Bench {
        core: Core<Host>,
        host: Arc<Host>,
        fake: Arc<Fake>,
        events: Receiver<Event>,
        link: Link,
        now: u64,
    }

    impl Bench {
        fn new() -> Self {
            Self::on(Platform::Macos)
        }

        /// A host that says it runs on `platform`.
        fn on(platform: Platform) -> Self {
            let (driver, events) = Driver::for_tests();
            let fake = Arc::new(Fake::default());
            *held(&fake.name) = String::from("Studio Mac");
            let host = Arc::new(Host {
                wall: AtomicU64::new(T),
                paused: AtomicBool::new(false),
                queue: Mutex::default(),
                calls: Mutex::default(),
                cancelled: Mutex::default(),
                pauses: AtomicU64::new(0),
                forgotten: Mutex::default(),
                moved: AtomicU64::new(0),
                coding: AtomicBool::new(false),
                results: driver.clone(),
                signer: Mutex::default(),
                let_go: AtomicU64::new(0),
                stopped: AtomicU64::new(0),
                remote: Mutex::default(),
                platform,
                minting: Minting::default(),
            });
            let system: Arc<dyn System> = fake.clone();
            let core = Core::new(&host, system, driver, 7).expect("a core");
            Self { core, host, fake, events, link: Link::Unlinked, now: T }
        }

        /// A linked host whose socket is open and whose host_hello is said.
        fn online() -> Self {
            let mut bench = Self::new();
            let (link, token) = linked(1);
            bench.link = link;
            bench.handle(Event::Linked { identity: identity(1), token: Some(token) });
            assert!(matches!(bench.did().as_slice(), [Did::Linked(true), Did::Open(1, _)]), "it opens its first socket");
            bench.welcome(1);
            bench
        }

        fn handle(&mut self, event: Event) {
            assert!(self.core.handle(event, self.now));
            self.pump();
        }

        // What the stand-in host answered goes back in, as the driver's own thread would take it.
        fn pump(&mut self) {
            while let Ok(event) = self.events.try_recv() {
                assert!(self.core.handle(event, self.now));
            }
        }

        fn later(&mut self, ms: u64) {
            self.now += ms;
            self.host.wall.fetch_add(ms, Ordering::SeqCst);
        }

        fn tick(&mut self) {
            assert!(self.core.tick(self.now));
            self.pump();
        }

        /// What the system was asked to do since the last look.
        fn did(&self) -> Vec<Did> {
            std::mem::take(&mut *held(&self.fake.did))
        }

        fn sent(&self) -> Vec<Value> {
            self.did().into_iter().filter_map(|did| if let Did::Send(_, text) = did { serde_json::from_str(&text).ok() } else { None }).collect()
        }

        fn welcome(&mut self, attempt: u64) {
            self.handle(Event::Opened { attempt });
            self.handle(Event::Text { attempt, text: String::from(WELCOME) });
            let sent = self.sent();
            assert_eq!((&sent[0]["type"], &sent[1]["type"]), (&json!("hello"), &json!("host_hello")), "{sent:?}");
        }

        fn text(&mut self, attempt: u64, frame: &Value) {
            self.handle(Event::Text { attempt, text: frame.to_string() });
        }

        fn call(&mut self, attempt: u64, id: &str, op: &str, args: &Value) {
            let frame = json!({"v": 1, "type": "host_call", "callId": id, "op": op, "args": args, "budgetMs": 60_000, "origin": "turn", "work": "turn-1"});
            self.text(attempt, &frame);
        }

        /// The host's own clock, which its queue counts on.
        fn wall(&self) -> u64 {
            self.host.wall.load(Ordering::SeqCst)
        }

        /// The running call's op starts, and passes its commit point when `commits`.
        fn start(&self, id: &str, commits: bool) {
            let mut queue = held(&self.host.queue);
            queue.op_started(id, self.wall());
            if commits {
                queue.may_commit(id, self.wall()).expect("nothing stopped it yet");
            }
        }

        /// The running call's op ends as done, and the queue words its one result.
        fn finish(&mut self, id: &str) {
            let ended = Ended::Done { text: String::from("done"), grant: Some(Grant::Asked) };
            let result = held(&self.host.queue).finish(id, ended, self.wall()).expect("the running call");
            self.handle(Event::Result(result));
        }

        fn fresh_token(&self) -> EdgeToken {
            let wall = self.wall();
            let token = with(&[("iat", json!(wall)), ("exp", json!(wall + 600_000))]);
            match self.link.check(&token, ENV, wall) {
                Ok(Checked::Token(token)) => token,
                other => panic!("a token, got {other:?}"),
            }
        }

        /// Reconnects from wherever it stands: the wait, a fresh token if it wants one, the socket and the welcome. Gives what it sent
        /// after its hello.
        fn reconnect(&mut self) -> (u64, Vec<Value>) {
            let due = self.core.due().expect("a retry is due");
            self.later(due.saturating_sub(self.now));
            self.tick();
            self.welcomed_again()
        }

        /// Waits out the retry, and has the socket it opens fail: for a host that is kept away by the network.
        fn reconnect_to_failure(&mut self, failure: Failure) {
            let due = self.core.due().expect("a retry is due");
            self.later(due.saturating_sub(self.now));
            self.tick();
            if self.core.connection.wants_token() {
                let token = self.fresh_token();
                self.handle(Event::Token(token));
            }
            let opened = self.did();
            let Some(Did::Open(attempt, _)) = opened.iter().find(|did| matches!(did, Did::Open(..))) else { panic!("expected to open, did {opened:?}") };
            self.handle(Event::Failed { attempt: *attempt, failure });
        }

        /// As `reconnect`, once the wait is over.
        fn welcomed_again(&mut self) -> (u64, Vec<Value>) {
            self.welcomed_again_at(1)
        }

        /// As `welcomed_again`, to a server of this minor.
        fn welcomed_again_at(&mut self, minor: u64) -> (u64, Vec<Value>) {
            if self.core.connection.wants_token() {
                let token = self.fresh_token();
                self.handle(Event::Token(token));
            }
            let opened = self.did();
            let Some(Did::Open(attempt, _)) = opened.iter().find(|did| matches!(did, Did::Open(..))) else { panic!("expected to open, did {opened:?}") };
            let attempt = *attempt;
            self.handle(Event::Opened { attempt });
            self.handle(Event::Text { attempt, text: WELCOME.replace(r#""minor":1"#, &format!(r#""minor":{minor}"#)) });
            let sent = self.sent();
            assert_eq!(sent[0]["type"], json!("hello"));
            (attempt, sent[1..].to_vec())
        }
    }

    // Where the head the page named says this Mac hosts the person's Sylo, the host goes to the runtime here with the door its file gives at
    // each attempt (the device-host spec, rules 89 and 92): another secret is another start of the runtime, and every prepare held for a
    // commit is let go before the socket opens, so no commit crosses it. No door is tried again later, never at the edge.
    #[test]
    fn connects_to_the_runtime_on_this_mac_by_its_door_and_lets_held_prepares_go_when_it_starts_again() {
        let mut bench = Bench::online();
        bench.did();
        *held(&bench.fake.door) = Some(door(51234, 7));
        let placing = Arc::new(Placing(Mutex::new(Some(Placed { home: Home::This, version: 1 }))));
        *held(&bench.host.signer) = Some(placing.clone() as Arc<dyn Sign>);
        bench.handle(Event::Status);
        let secret = |byte: u8| crate::hands::b64u::encode(&[byte; 32]);
        assert_eq!(bench.did(), [Did::Close(1, 1000), Did::OpenLocal(2, secret(7))]);
        assert_eq!(bench.host.let_go.load(Ordering::SeqCst), 0, "the first door read is no restart");
        assert!(!bench.core.connection.wants_token());

        // The runtime started again: the same door's file now holds another secret, read at the next attempt.
        bench.handle(Event::Closed { attempt: 2, code: 1006 });
        *held(&bench.fake.door) = Some(door(51234, 8));
        let due = bench.core.due().expect("a retry");
        bench.later(due - bench.now);
        bench.tick();
        assert_eq!(bench.did(), [Did::OpenLocal(3, secret(8))]);
        assert_eq!(bench.host.let_go.load(Ordering::SeqCst), 1, "a new start lets every held prepare go");

        // The runtime isn't listening: no door, so the attempt fails and is tried again later, at no other address.
        bench.handle(Event::Closed { attempt: 3, code: 1006 });
        *held(&bench.fake.door) = None;
        let due = bench.core.due().expect("a retry");
        bench.later(due - bench.now);
        bench.tick();
        assert!(bench.did().iter().all(|did| !matches!(did, Did::Open(..) | Did::OpenLocal(..))));
        assert_eq!(bench.core.connection.state(), State::Offline);
        *held(&bench.fake.door) = Some(door(51234, 8));
        let due = bench.core.due().expect("a retry");
        bench.later(due - bench.now);
        bench.tick();
        assert_eq!(bench.did(), [Did::OpenLocal(5, secret(8))]);
        assert_eq!(bench.host.let_go.load(Ordering::SeqCst), 1, "the same secret is the same start");

        // A head that names another computer: the socket closes and nothing opens anywhere.
        *held(&placing.0) = Some(Placed { home: Home::Other([7; 16]), version: 2 });
        bench.handle(Event::Status);
        assert_eq!(bench.did(), [Did::Close(5, 1000)]);
        assert_eq!(bench.core.connection.state(), State::Elsewhere);
    }

    #[test]
    fn links_opens_and_says_who_it_is() {
        let mut bench = Bench::new();
        assert_eq!(bench.core.driver.shown(), Shown { state: State::NotLinked, wants_token: false, session: SessionWord::None });
        // Linked when the app started, it has no token yet, and says so to the page.
        bench.link = linked(1).0;
        bench.handle(Event::Linked { identity: identity(1), token: None });
        assert_eq!(bench.did(), [Did::Linked(true)]);
        assert_eq!(bench.core.driver.shown(), Shown { state: State::Offline, wants_token: true, session: SessionWord::None });
        assert_eq!(bench.host.moved.load(Ordering::SeqCst), 1, "the page hears of it");
        let token = bench.fresh_token();
        let text = String::from(token.text());
        bench.handle(Event::Token(token));
        assert_eq!(bench.did(), [Did::Open(1, text)], "the socket is offered the token the link checked, and nothing else");
        assert_eq!(bench.core.driver.shown(), Shown { state: State::Connecting, wants_token: false, session: SessionWord::None });
        bench.handle(Event::Opened { attempt: 1 });
        bench.handle(Event::Text { attempt: 1, text: String::from(WELCOME) });
        let sent = bench.sent();
        assert_eq!(sent[0]["type"], json!("hello"));
        let hello = json!({
            "v": 1, "type": "host_hello", "hostId": identity(1).host_id(), "secret": identity(1).secret(), "platform": "macos", "label": "Studio Mac",
            "app": crate::hands::connection::APP, "ops": ["status", "notes_add", "mail_send"], "state": "ready",
        });
        assert_eq!(sent[1], hello);
        assert_eq!(bench.core.driver.shown().state, State::Online);
        assert_eq!(bench.host.moved.load(Ordering::SeqCst), 3);
    }

    #[test]
    fn calls_go_through_the_host_and_their_results_go_back() {
        let mut bench = Bench::online();
        // The host's own clock, set back an hour since the driver's started: the call is read on it all the same, and its budget counted on it.
        bench.host.wall.store(T - 3_600_000, Ordering::SeqCst);
        bench.call(1, "call-1", "notes_add", &sample_args("notes_add"));
        assert_eq!(*held(&bench.host.calls), [(String::from("call-1"), T - 3_600_000)]);
        assert_eq!(bench.did(), [Did::Working(true)], "the Mac stays awake while a call runs");
        bench.handle(Event::Asking { call_id: String::from("call-1"), event: AskEvent::Asking });
        assert_eq!(bench.sent(), [json!({"v": 1, "type": "host_event", "callId": "call-1", "event": "asking"})]);
        bench.handle(Event::Asking { call_id: String::from("call-1"), event: AskEvent::Answered });
        bench.start("call-1", true);
        bench.finish("call-1");
        let did = bench.did();
        assert_eq!(did.last(), Some(&Did::Working(false)), "and may sleep again once none does");
        let Did::Send(1, result) = &did[1] else { panic!("a result, did {did:?}") };
        assert_eq!(
            serde_json::from_str::<Value>(result).expect("JSON"),
            json!({"v": 1, "type": "host_result", "callId": "call-1", "outcome": "done", "text": "done", "grant": "asked"})
        );
        // A cancel reaches the single entry for a call it holds, and a pause pauses as the person's own does.
        bench.call(1, "call-2", "status", &json!({}));
        bench.text(1, &json!({"v": 1, "type": "host_cancel", "callId": "call-2", "reason": "stopped"}));
        bench.text(1, &json!({"v": 1, "type": "host_cancel", "callId": "call-9", "reason": "stopped"}));
        assert_eq!(*held(&bench.host.cancelled), ["call-2"]);
        bench.text(1, &json!({"v": 1, "type": "host_pause"}));
        assert_eq!(bench.host.pauses.load(Ordering::SeqCst), 1);
        bench.handle(Event::Status);
        assert!(bench.sent().iter().any(|frame| frame["type"] == "host_status" && frame["state"] == "paused"));
    }

    // The code library's events reach the connection through the driver's thread, in order with everything else, and go out as `host_code` to
    // a server of minor 85 once the host lists `code_run`; a request still open follows the next host_hello.
    #[test]
    fn a_code_event_goes_out_as_host_code_and_a_request_is_told_again_after_a_reconnect() {
        use crate::hands::code::{CodeEvent, RunState, Sink};
        let mut bench = Bench::new();
        bench.host.coding.store(true, Ordering::SeqCst);
        bench.handle(Event::Status);
        let (link, token) = linked(1);
        bench.link = link;
        bench.handle(Event::Linked { identity: identity(1), token: Some(token) });
        bench.did();
        bench.handle(Event::Opened { attempt: 1 });
        bench.handle(Event::Text { attempt: 1, text: String::from(r#"{"v":1,"type":"welcome","minor":85,"latestSeq":0}"#) });
        let hello = bench.sent();
        assert!(hello[1]["ops"].as_array().expect("ops").iter().any(|op| op == "code_run"), "{hello:?}");
        let run = "r0123456789abcdef";
        let sink: &dyn Sink = &bench.core.driver;
        sink.event(CodeEvent::State { run: Some(String::from(run)), session: None, state: RunState::Running, cursor: 2, exit: None });
        let input = r#"{"command":"ls"}"#;
        sink.event(CodeEvent::Request {
            run: String::from(run),
            request: String::from("AAAAAAAAAAAAAAAAAAAAAA"),
            tool: String::from("Bash"),
            input: String::from(input),
            hash: crate::hands::code::sha256::hex(input.as_bytes()),
            wait_ms: 600_000,
        });
        bench.pump();
        let sent = bench.sent();
        let kinds: Vec<(&Value, &Value)> = sent.iter().map(|frame| (&frame["type"], &frame["event"])).collect();
        assert_eq!(kinds, [(&json!("host_code"), &json!("state")), (&json!("host_code"), &json!("request"))], "{sent:?}");
        assert_eq!(sent[0]["run"], run);
        assert_eq!(sent[1]["tool"], "Bash");
        // The socket drops and the run's state changes while it is down: the next host_hello is followed by that state and by the request still
        // open, and the state that went out before is not told again.
        bench.handle(Event::Closed { attempt: 1, code: 1006 });
        let sink: &dyn Sink = &bench.core.driver;
        sink.event(CodeEvent::State { run: Some(String::from(run)), session: None, state: RunState::Waiting, cursor: 5, exit: None });
        bench.pump();
        let due = bench.core.due().expect("a retry is due");
        bench.later(due.saturating_sub(bench.now));
        bench.tick();
        let (_, after) = bench.welcomed_again_at(85);
        let types: Vec<(&Value, &Value)> = after.iter().map(|frame| (&frame["type"], &frame["event"])).collect();
        assert_eq!(
            types,
            [(&json!("host_hello"), &Value::Null), (&json!("host_code"), &json!("state")), (&json!("host_code"), &json!("request"))],
            "{after:?}"
        );
        assert_eq!(after[1]["state"], "waiting");
    }

    // Rule 118: the outbox the code library hands the sink is sent as `host_unit` once the server takes it, and the server's answer reaches it.
    #[test]
    fn a_handed_over_outbox_goes_out_as_host_unit_and_the_servers_answer_empties_it() {
        use crate::hands::code::Sink;
        use crate::hands::code::handover::{Candidate, Handover};
        let dir = crate::hands::testing::TempDir::new("driver-units");
        let transcript = dir.path().join("t.jsonl");
        let lines = [
            json!({"type": "user", "timestamp": "2026-11-05T10:00:01.254Z", "message": {"role": "user", "content": "fix the login redirect"}}),
            json!({"type": "assistant", "message": {"content": [{"type": "text", "text": "Fixed."}]}}),
        ];
        std::fs::write(&transcript, lines.iter().map(|line| format!("{line}\n")).collect::<String>()).expect("a transcript");
        let outbox = Arc::new(Handover::open(&dir.path().join("handover"), Some("/Users/ana"), T));
        let session = "00000000-0000-4000-8000-000000000001";
        let candidate =
            Candidate { session: session.to_owned(), folder: String::from("/Users/ana/Developer/app"), last_ms: T - 3_600_000, ended: false, own: false };
        outbox.set_journal(Some(true), T);
        outbox.collect(&[candidate], T, &|_, _| std::fs::File::open(&transcript).ok());
        outbox.set_journal(None, T);
        let mut bench = Bench::new();
        bench.host.coding.store(true, Ordering::SeqCst);
        bench.handle(Event::Status);
        let (link, token) = linked(1);
        bench.link = link;
        bench.handle(Event::Linked { identity: identity(1), token: Some(token) });
        bench.did();
        bench.handle(Event::Opened { attempt: 1 });
        bench.handle(Event::Text { attempt: 1, text: String::from(r#"{"v":1,"type":"welcome","minor":257,"latestSeq":0}"#) });
        bench.sent();
        let sink: &dyn Sink = &bench.core.driver;
        sink.handover(outbox.clone());
        bench.pump();
        assert_eq!(bench.sent(), Vec::<Value>::new(), "nothing before the server says the person's switch is on");
        bench.text(1, &json!({"v": 1, "type": "host_journal", "on": true}));
        let sent = bench.sent();
        assert_eq!(sent.len(), 1, "{sent:?}");
        assert_eq!((&sent[0]["type"], &sent[0]["unit"]), (&json!("host_unit"), &json!(format!("{session}.2"))));
        assert_eq!(outbox.waiting(), 1, "kept until the server answers");
        bench.text(1, &json!({"v": 1, "type": "host_unit_result", "unit": format!("{session}.2"), "outcome": "taken"}));
        assert_eq!(outbox.waiting(), 0);
    }

    // Rules 1036 and 1037: a run's `sylo` call goes out as `host_code` to a server of minor 210, and the sink says whether one can be answered.
    #[test]
    fn a_command_goes_out_as_host_code_to_a_server_that_takes_it_and_the_sink_says_when_it_can() {
        use crate::hands::code::{CodeEvent, Sink};
        let mut bench = Bench::new();
        bench.host.coding.store(true, Ordering::SeqCst);
        bench.handle(Event::Status);
        let (link, token) = linked(1);
        bench.link = link;
        bench.handle(Event::Linked { identity: identity(1), token: Some(token) });
        bench.did();
        bench.handle(Event::Opened { attempt: 1 });
        let sink: &dyn Sink = &bench.core.driver;
        assert!(!sink.takes_commands(), "not linked yet");
        bench.handle(Event::Text { attempt: 1, text: String::from(r#"{"v":1,"type":"welcome","minor":210,"latestSeq":0}"#) });
        let hello = bench.sent();
        assert!(hello[1]["ops"].as_array().expect("ops").iter().any(|op| op == "code_command_result"), "{hello:?}");
        let sink: &dyn Sink = &bench.core.driver;
        assert!(sink.takes_commands());
        let (run, call) = ("r0123456789abcdef", "BBBBBBBBBBBBBBBBBBBBBB");
        sink.event(CodeEvent::Command { run: String::from(run), call: String::from(call), command: String::from("tasks list") });
        sink.event(CodeEvent::CommandOver { run: String::from(run), call: String::from(call) });
        bench.pump();
        let sent = bench.sent();
        let kinds: Vec<(&Value, &Value)> = sent.iter().map(|frame| (&frame["type"], &frame["event"])).collect();
        assert_eq!(kinds, [(&json!("host_code"), &json!("command")), (&json!("host_code"), &json!("command_over"))], "{sent:?}");
        assert_eq!((&sent[0]["call"], &sent[0]["command"]), (&json!(call), &json!("tasks list")));
        assert_eq!(sent[1]["call"], call);
        assert_eq!((sent[0]["seq"].as_u64(), sent[1]["seq"].as_u64()), (Some(1), Some(2)));
        // The socket drops: nothing can be answered until it is back.
        bench.handle(Event::Closed { attempt: 1, code: 1006 });
        let sink: &dyn Sink = &bench.core.driver;
        assert!(!sink.takes_commands());
    }

    // Rule 65, change `host-follow`: a `grew` goes out as `host_code` with the session and the event and no other member, and no number: it leaves
    // the session's count where it was, so the state reports around it are numbered one after the other.
    #[test]
    fn a_grew_goes_out_with_the_session_alone_and_takes_no_number() {
        use crate::hands::code::{CodeEvent, RunState, Sink};
        let mut bench = Bench::new();
        bench.host.coding.store(true, Ordering::SeqCst);
        bench.handle(Event::Status);
        let (link, token) = linked(1);
        bench.link = link;
        bench.handle(Event::Linked { identity: identity(1), token: Some(token) });
        bench.did();
        bench.handle(Event::Opened { attempt: 1 });
        bench.handle(Event::Text { attempt: 1, text: String::from(r#"{"v":1,"type":"welcome","minor":210,"latestSeq":0}"#) });
        bench.sent();
        let session = "1d3c0a52-7d2c-4a41-9a39-0d5a6f1f0c11";
        let sink: &dyn Sink = &bench.core.driver;
        let state = |state| CodeEvent::State { run: None, session: Some(String::from(session)), state, cursor: 0, exit: None };
        sink.event(state(RunState::Running));
        sink.event(CodeEvent::Grew { session: String::from(session) });
        sink.event(CodeEvent::Grew { session: String::from(session) });
        sink.event(state(RunState::Waiting));
        bench.pump();
        let sent = bench.sent();
        let host_code: Vec<&Value> = sent.iter().filter(|frame| frame["type"] == "host_code").collect();
        assert_eq!(host_code.len(), 4, "{sent:?}");
        assert_eq!((host_code[0]["seq"].as_u64(), host_code[3]["seq"].as_u64()), (Some(1), Some(2)), "a grew between two states takes no number");
        for grew in &host_code[1..3] {
            assert_eq!(**grew, json!({"v": 1, "type": "host_code", "session": session, "event": "grew"}), "the session and the event, no seq, no state");
        }
    }

    #[test]
    fn result_resent_after_reconnect() {
        let mut bench = Bench::online();
        bench.call(1, "call-1", "notes_add", &sample_args("notes_add"));
        bench.start("call-1", true);
        bench.did();
        // The socket drops while the call runs, and the call ends while there is none: nothing is sent, and nothing is lost.
        bench.later(20_000);
        bench.handle(Event::Closed { attempt: 1, code: 1006 });
        assert_eq!(bench.core.driver.shown().state, State::Offline);
        bench.finish("call-1");
        assert_eq!(bench.sent(), Vec::<Value>::new());
        let (attempt, after_hello) = bench.reconnect();
        assert_eq!(attempt, 2);
        let after: Vec<(&Value, &Value)> = after_hello.iter().map(|frame| (&frame["type"], &frame["callId"])).collect();
        assert_eq!(after, [(&json!("host_hello"), &Value::Null), (&json!("host_result"), &json!("call-1"))], "after its host_hello, on the new socket");
        // Sent on this socket, it isn't sent again while the socket stays; the call repeated runs nothing, and gets the same result.
        bench.later(PING_EVERY_MS);
        bench.tick();
        assert_eq!(bench.did(), [Did::Send(2, String::from(PING))]);
        bench.call(2, "call-1", "notes_add", &sample_args("notes_add"));
        assert_eq!(held(&bench.host.calls).len(), 1, "no call runs twice");
        assert_eq!(bench.sent().iter().map(|frame| &frame["outcome"]).collect::<Vec<_>>(), [&json!("done")]);
        // A result that went out on a socket that dropped before your Sylo read it goes again too.
        bench.call(2, "call-2", "status", &json!({}));
        bench.start("call-2", false);
        bench.finish("call-2");
        bench.did();
        bench.handle(Event::Closed { attempt: 2, code: 1006 });
        let (_, after_hello) = bench.reconnect();
        let again: Vec<&Value> = after_hello.iter().filter(|frame| frame["type"] == "host_result").map(|frame| &frame["callId"]).collect();
        assert_eq!(again, [&json!("call-1"), &json!("call-2")], "every result still kept follows each host_hello: your Sylo takes the first of each");
        // Ten minutes after its answer a result is kept no longer.
        bench.later(crate::hands::connection::KEEP_RESULTS_MS);
        bench.tick();
        bench.handle(Event::Closed { attempt: 3, code: 1006 });
        let (_, after_hello) = bench.reconnect();
        assert_eq!(after_hello.len(), 1, "{after_hello:?}");
    }

    #[test]
    fn sleep_cancels_before_commit_only() {
        // A send past its one commit point when the Mac goes to sleep, and a call waiting behind it.
        let mut bench = Bench::online();
        bench.call(1, "sent", "mail_send", &sample_args("mail_send"));
        bench.call(1, "waits", "notes_add", &sample_args("notes_add"));
        bench.start("sent", true);
        bench.did();
        bench.handle(Event::Sleep);
        assert_eq!(*held(&bench.host.cancelled), ["sent", "waits"], "every call it holds is told to stop");
        let did = bench.did();
        assert_eq!(did, [Did::Close(1, 1001)], "the socket closes rather than hang, and no result goes out on it: {did:?}");
        assert_eq!(bench.core.driver.shown().state, State::Offline);
        // The one past its commit point finishes and answers what happened; the one that never started is cancelled.
        bench.finish("sent");
        assert_eq!(bench.did(), [Did::Working(false)]);
        // Asleep, nothing reconnects, however long the retry has been due.
        bench.later(ASLEEP_FOR_MS - 1);
        bench.tick();
        assert_eq!(bench.did(), [], "still asleep");
        // On waking it says how it stands again and connects, and both results follow its host_hello.
        bench.fake.locked.store(true, Ordering::SeqCst);
        bench.later(300_000);
        bench.handle(Event::Wake);
        let (attempt, sent) = bench.welcomed_again();
        assert_eq!(attempt, 2);
        assert_eq!((&sent[0]["type"], &sent[0]["state"]), (&json!("host_hello"), &json!("locked")), "the screen locked while it slept");
        let results: Vec<(&Value, &Value)> = sent[1..].iter().map(|frame| (&frame["callId"], &frame["outcome"])).collect();
        assert_eq!(results, [(&json!("sent"), &json!("done")), (&json!("waits"), &json!("cancelled"))]);

        // A call that hadn't reached its commit point when the Mac slept changes nothing, whatever its op does next.
        let mut bench = Bench::online();
        bench.call(1, "typing", "mail_send", &sample_args("mail_send"));
        bench.start("typing", false);
        bench.handle(Event::Sleep);
        assert_eq!(held(&bench.host.queue).may_commit("typing", bench.now), Err(Stop::Cancelled), "its commit point refuses");
        bench.finish("typing");
        bench.handle(Event::Wake);
        let (_, after_hello) = bench.welcomed_again();
        let results: Vec<(&Value, &Value)> =
            after_hello.iter().filter(|frame| frame["type"] == "host_result").map(|frame| (&frame["callId"], &frame["outcome"])).collect();
        assert_eq!(results, [(&json!("typing"), &json!("cancelled"))]);
    }

    const WELCOME_READINESS: &str = r#"{"v":1,"type":"welcome","minor":1,"latestSeq":0,"caps":["host_readiness"]}"#;

    // A server that names `host_readiness` hears, before the link closes, that the Mac is asleep, so it lists the computer as asleep and not as gone.
    #[test]
    fn a_will_sleep_notice_says_asleep_before_the_link_closes() {
        let mut bench = Bench::new();
        let (link, token) = linked(1);
        bench.link = link;
        bench.handle(Event::Linked { identity: identity(1), token: Some(token) });
        bench.did();
        bench.handle(Event::Opened { attempt: 1 });
        bench.handle(Event::Text { attempt: 1, text: String::from(WELCOME_READINESS) });
        let hello = bench.did();
        assert!(
            hello.iter().any(|did| matches!(did, Did::Send(1, text) if text.contains(r#""caps":["host_readiness","remote_grant"]"#))),
            "it asks for the capability: {hello:?}"
        );
        bench.handle(Event::Sleep);
        let did = bench.did();
        let [Did::Send(1, text), Did::Close(1, 1001)] = did.as_slice() else { panic!("the word, then the close: {did:?}") };
        let frame: Value = serde_json::from_str(text).expect("a frame");
        assert_eq!((&frame["type"], &frame["away"], &frame["state"]), (&json!("host_status"), &json!("asleep"), &json!("ready")), "{frame}");
        assert!(frame.get("remote").is_none(), "no word of Remote was set: {frame}");
        // A wake is a new connection: its status carries no `away`.
        bench.later(300_000);
        bench.handle(Event::Wake);
        let (_, after) = bench.welcomed_again();
        assert!(after.iter().all(|frame| frame.get("away").is_none()), "{after:?}");

        // A server that did not name it hears nothing but the close.
        let mut bench = Bench::online();
        bench.did();
        bench.handle(Event::Sleep);
        assert_eq!(bench.did(), [Did::Close(1, 1001)]);
    }

    // How Remote stands goes out when it changes, to a server that takes it, and after its host_hello; never to one that does not.
    #[test]
    fn how_remote_stands_goes_out_on_a_change_and_only_to_a_server_that_takes_it() {
        use crate::hands::code::readiness::{Remote, Word};
        let limit = Remote { word: Word::Limit, until: Some(1_800_000_060) };
        let mut bench = Bench::new();
        *held(&bench.host.remote) = Some(Remote { word: Word::NoLogin, until: None });
        // A change of how Remote stands is said when it happens: the host reads the word again, and the connection keeps it for the next welcome.
        bench.handle(Event::Status);
        assert_eq!(bench.sent(), [] as [Value; 0], "nothing is open yet, so nothing goes out");
        let (link, token) = linked(1);
        bench.link = link;
        bench.handle(Event::Linked { identity: identity(1), token: Some(token) });
        bench.did();
        bench.handle(Event::Opened { attempt: 1 });
        bench.handle(Event::Text { attempt: 1, text: String::from(WELCOME_READINESS) });
        let sent = bench.sent();
        assert_eq!(
            (&sent[1]["type"], &sent[2]["type"], &sent[2]["remote"]),
            (&json!("host_hello"), &json!("host_status"), &json!({"state": "no_login"})),
            "{sent:?}"
        );
        // The same word again says nothing; another does, and a limit carries its end as a time.
        bench.handle(Event::Status);
        assert_eq!(bench.sent(), [] as [Value; 0]);
        *held(&bench.host.remote) = Some(limit);
        bench.handle(Event::Status);
        let sent = bench.sent();
        assert_eq!(sent.len(), 1, "{sent:?}");
        assert_eq!(sent[0]["remote"], json!({"state": "limit", "until": "2027-01-15T08:01:00.000Z"}));

        // A server that did not name the capability never hears it.
        let mut bench = Bench::new();
        *held(&bench.host.remote) = Some(limit);
        let (link, token) = linked(1);
        bench.link = link;
        bench.handle(Event::Linked { identity: identity(1), token: Some(token) });
        bench.did();
        bench.welcome(1);
        *held(&bench.host.remote) = Some(Remote { word: Word::Ready, until: None });
        bench.handle(Event::Status);
        let sent = bench.sent();
        assert!(sent.iter().all(|frame| frame.get("remote").is_none() && frame.get("away").is_none()), "{sent:?}");
    }

    // The page may hand over a token between the Mac saying it will sleep and sleeping. A socket opened then would hang.
    #[test]
    fn a_token_handed_over_on_the_way_to_sleep_waits_for_the_waking() {
        let mut bench = Bench::online();
        bench.handle(Event::Sleep);
        bench.did();
        bench.later(LAST_RETRY_MS - 1);
        let token = bench.fresh_token();
        let text = String::from(token.text());
        bench.handle(Event::Token(token));
        assert_eq!(bench.did(), [], "the retry is long due, and still nothing opens on a Mac that is going to sleep");
        bench.later(60_000);
        bench.handle(Event::Wake);
        assert_eq!(bench.did(), [Did::Open(2, text)], "awake, it connects with the token that waited");
        // So does a Mac that stayed awake after all.
        let mut bench = Bench::online();
        bench.handle(Event::Sleep);
        bench.did();
        let token = bench.fresh_token();
        let text = String::from(token.text());
        bench.handle(Event::Token(token));
        bench.later(ASLEEP_FOR_MS);
        bench.tick();
        assert_eq!(bench.did(), [Did::Open(2, text)]);
        // A link made on the way to sleep waits too, and a token that waited for the link before it is never used for the new one.
        let mut bench = Bench::online();
        bench.handle(Event::Sleep);
        let stale = bench.fresh_token();
        bench.handle(Event::Token(stale));
        bench.handle(Event::Unlinked);
        bench.did();
        bench.handle(Event::Linked { identity: identity(2), token: None });
        assert_eq!(bench.did(), [Did::Linked(true)]);
        bench.handle(Event::Wake);
        assert_eq!(bench.did(), [], "it asks the page for a token of the new link's account");
        assert!(bench.core.driver.shown().wants_token);
        let (other, token) = linked(2);
        bench.link = other;
        bench.handle(Event::Sleep);
        bench.handle(Event::Unlinked);
        bench.did();
        let text = String::from(token.text());
        bench.handle(Event::Linked { identity: identity(2), token: Some(token) });
        assert_eq!(bench.did(), [Did::Linked(true)]);
        bench.handle(Event::Wake);
        assert_eq!(bench.did(), [Did::Open(2, text)]);
    }

    #[test]
    fn a_mac_that_never_slept_after_all_comes_back_by_itself() {
        let mut bench = Bench::online();
        bench.handle(Event::Sleep);
        bench.did();
        assert_eq!(bench.core.due(), Some(bench.now + ASLEEP_FOR_MS));
        bench.later(ASLEEP_FOR_MS);
        bench.tick();
        let did = bench.did();
        assert!(matches!(did.as_slice(), [Did::Open(2, _)]), "awake that long, it was no sleep: {did:?}");
    }

    #[test]
    fn waking_with_a_socket_up_starts_again_at_once() {
        let mut bench = Bench::online();
        bench.later(5000);
        bench.handle(Event::Wake);
        let did = bench.did();
        assert_eq!(did[0], Did::Close(1, 1001), "{did:?}");
        assert!(matches!(did.as_slice(), [_, Did::Open(2, _)]), "a Mac that woke is not made to wait out a backoff for it: {did:?}");
        assert_eq!(bench.core.driver.shown().state, State::Connecting);
        bench.welcome(2);
        // That socket's own late close changes nothing.
        bench.handle(Event::Closed { attempt: 1, code: 1001 });
        assert_eq!(bench.core.driver.shown().state, State::Online);
    }

    // The way a Mac that was away comes back, whatever happened meanwhile: the waits the failures grew are forgotten at the waking, the token it
    // held ran out, the page hands a new one, and the link is the same one throughout.
    #[test]
    fn waking_from_a_long_sleep_after_many_failures_asks_for_a_token_and_reconnects_with_the_same_link() {
        let mut bench = Bench::online();
        bench.handle(Event::Closed { attempt: 1, code: 1006 });
        for _ in 0..6 {
            bench.reconnect_to_failure(Failure::Unreachable);
        }
        assert!(bench.core.due().is_some_and(|due| due - bench.now >= LAST_RETRY_MS / 2), "the waits have grown");
        bench.handle(Event::Sleep);
        bench.did();
        // eight hours: the token's hour is long gone
        bench.later(8 * 3_600_000);
        bench.handle(Event::Wake);
        assert_eq!(bench.did(), [], "an expired token is not offered");
        assert_eq!(
            bench.core.driver.shown(),
            Shown { state: State::Offline, wants_token: true, session: SessionWord::None },
            "the page is asked for a new one at once"
        );
        let token = bench.fresh_token();
        let text = String::from(token.text());
        bench.handle(Event::Token(token));
        assert!(matches!(bench.did().as_slice(), [Did::Open(_, sent)] if *sent == text));
        assert_eq!(*held(&bench.host.forgotten), Vec::<String>::new(), "the link was never given up");
    }

    // Dropped and restored, and a server that is not ready: none of it is the person's removal of the Mac.
    #[test]
    fn a_dropped_connection_comes_back_and_a_server_that_is_not_ready_never_unlinks_it() {
        let mut bench = Bench::online();
        // the connection drops without a close frame, and is restored by the retry
        bench.handle(Event::Closed { attempt: 1, code: 1006 });
        assert_eq!(bench.core.driver.shown().state, State::Offline);
        let (attempt, _) = bench.reconnect();
        assert_eq!(bench.core.driver.shown().state, State::Online);
        // the server restarts and answers the hello with 1013 (try later) each time for a minute: the link and the retries stay
        bench.later(1000);
        bench.handle(Event::Closed { attempt, code: 1013 });
        let (attempt, _) = bench.reconnect();
        // one refusal, however long it takes, is not an unlinking
        bench.later(1000);
        bench.handle(Event::Closed { attempt, code: 1008 });
        assert_eq!(*held(&bench.host.forgotten), Vec::<String>::new());
        assert_eq!(bench.core.driver.shown().state, State::Offline, "it waits, and tries again");
        let (restored, _) = bench.reconnect();
        assert!(restored > attempt);
        assert_eq!(bench.core.driver.shown().state, State::Online);
        bench.later(30_000);
        bench.tick();
        assert_eq!(*held(&bench.host.forgotten), Vec::<String>::new());
    }

    // An expired session ends the connection with 1008 well after the identity passed: the same token would only be refused again.
    #[test]
    fn a_session_the_server_ended_makes_the_host_ask_the_page_for_a_new_token_and_reconnect() {
        let mut bench = Bench::online();
        bench.later(11_000);
        bench.tick();
        bench.handle(Event::Closed { attempt: 1, code: 1008 });
        assert_eq!(*held(&bench.host.forgotten), Vec::<String>::new());
        bench.later(LAST_RETRY_MS);
        bench.tick();
        assert_eq!(bench.core.driver.shown(), Shown { state: State::Offline, wants_token: true, session: SessionWord::None });
        let token = bench.fresh_token();
        bench.handle(Event::Token(token));
        let did = bench.did();
        let Some(Did::Open(attempt, _)) = did.iter().find(|each| matches!(each, Did::Open(..))) else { panic!("opens again, did {did:?}") };
        bench.welcome(*attempt);
        assert_eq!(bench.core.driver.shown().state, State::Online);
    }

    #[test]
    fn the_network_changing_probes_an_open_connection_and_drops_a_dead_one_and_cuts_a_backoff_short() {
        use crate::hands::connection::PROBE_WITHIN_MS;
        let mut bench = Bench::online();
        bench.later(1000);
        bench.handle(Event::Network);
        assert_eq!(bench.did(), [Did::Send(1, String::from(PING))], "an open connection is asked whether it lives");
        // no answer: it is dropped and a new one tried at the first wait
        bench.later(PROBE_WITHIN_MS);
        bench.tick();
        assert_eq!(bench.did()[0], Did::Close(1, 1000));
        assert_eq!(bench.core.driver.shown().state, State::Offline);
        let (attempt, _) = bench.reconnect();
        assert_eq!(bench.core.driver.shown().state, State::Online);
        // one that answers stays: the pong settles the probe
        bench.later(1000);
        bench.handle(Event::Network);
        bench.did();
        bench.handle(Event::Text { attempt, text: String::from(PONG) });
        bench.later(PROBE_WITHIN_MS);
        bench.tick();
        assert_eq!(bench.core.driver.shown().state, State::Online);
        // a backoff running out is cut short, with the waits starting over
        bench.handle(Event::Closed { attempt, code: 1006 });
        bench.did();
        bench.handle(Event::Network);
        let did = bench.did();
        assert!(matches!(did.as_slice(), [Did::Open(..)]), "{did:?}");
        // a Mac on its way to sleep has no network to speak of
        let mut bench = Bench::online();
        bench.handle(Event::Sleep);
        bench.did();
        bench.handle(Event::Network);
        assert_eq!(bench.did(), []);
    }

    #[test]
    fn refused_by_your_sylo_it_forgets_the_link_and_stays_away() {
        let mut bench = Bench::online();
        bench.call(1, "call-1", "status", &json!({}));
        bench.handle(Event::Closed { attempt: 1, code: 1006 });
        // Unlinked from another device meanwhile: its next host_hello is answered with a close, and so is the one after the long wait that
        // makes sure of it.
        let (attempt, _) = bench.reconnect();
        bench.did();
        bench.later(1000);
        bench.handle(Event::Closed { attempt, code: 1008 });
        assert_eq!(*held(&bench.host.forgotten), Vec::<String>::new(), "once is not enough to give up the link");
        assert_eq!(*held(&bench.host.cancelled), ["call-1"], "but a refused Mac acts for nobody from the first refusal: its calls stop at once");
        assert_eq!(bench.host.stopped.load(Ordering::SeqCst), 1, "and its runs end");
        assert_eq!(bench.core.driver.shown().state, State::Offline);
        let (attempt, _) = bench.reconnect();
        bench.did();
        bench.later(1000);
        bench.handle(Event::Closed { attempt, code: 1008 });
        assert_eq!(*held(&bench.host.forgotten), [String::from(identity(1).host_id())]);
        assert_eq!(*held(&bench.host.cancelled), ["call-1"], "nothing more to stop at the second one");
        assert_eq!(bench.core.driver.shown(), Shown { state: State::NotLinked, wants_token: false, session: SessionWord::None });
        assert!(bench.did().contains(&Did::Linked(false)));
        assert_eq!(bench.core.due(), None, "it never reconnects by itself");
        bench.later(LAST_RETRY_MS * 10);
        bench.tick();
        let token = bench.fresh_token();
        bench.handle(Event::Token(token));
        assert!(!bench.did().iter().any(|did| matches!(did, Did::Open(..))), "a token alone opens nothing");
        // A second identity while it holds one changes nothing: the pin moves only by unlinking first.
        let mut bench = Bench::online();
        bench.handle(Event::Linked { identity: identity(2), token: None });
        bench.handle(Event::Closed { attempt: 1, code: 1008 });
        let (second, _) = bench.reconnect();
        bench.handle(Event::Closed { attempt: second, code: 1008 });
        assert_eq!(*held(&bench.host.forgotten), [String::from(identity(1).host_id())], "it still answers for the host it is");
        // A refusal for the identity it had doesn't forget a link made since.
        let mut bench = Bench::online();
        bench.handle(Event::Unlinked);
        let (other, token) = linked(2);
        bench.link = other;
        bench.handle(Event::Linked { identity: identity(2), token: Some(token) });
        bench.handle(Event::Closed { attempt: 1, code: 1008 });
        assert_eq!(*held(&bench.host.forgotten), Vec::<String>::new(), "the old socket's refusal names nobody now");
        assert_eq!(bench.core.driver.shown().state, State::Connecting);
    }

    #[test]
    fn unlinking_says_host_leave_and_a_new_link_is_a_new_host() {
        let mut bench = Bench::online();
        bench.handle(Event::Unlinked);
        let did = bench.did();
        assert_eq!(
            did,
            [Did::Send(1, String::from(r#"{"v":1,"type":"host_leave"}"#)), Did::Close(1, 1000), Did::Linked(false)],
            "it says it leaves, closes, and the app may rest again"
        );
        assert_eq!(bench.core.driver.shown().state, State::NotLinked);
        let (other, token) = linked(2);
        bench.link = other;
        bench.handle(Event::Linked { identity: identity(2), token: Some(token) });
        let opened = bench.did();
        assert!(matches!(opened.as_slice(), [Did::Linked(true), Did::Open(2, _)]), "{opened:?}");
        bench.handle(Event::Opened { attempt: 2 });
        bench.handle(Event::Text { attempt: 2, text: String::from(WELCOME) });
        let sent = bench.sent();
        assert_eq!(sent[1]["hostId"], json!(identity(2).host_id()));
        assert_ne!(sent[1]["secret"], json!(identity(1).secret()));
    }

    #[test]
    fn a_refused_upgrade_asks_the_page_for_a_fresh_token_and_backs_off() {
        let mut bench = Bench::new();
        let (link, token) = linked(1);
        bench.link = link;
        bench.handle(Event::Linked { identity: identity(1), token: Some(token) });
        bench.did();
        let mut waits = Vec::new();
        for attempt in 1..=8 {
            bench.handle(Event::Failed { attempt, failure: Failure::Refused });
            assert!(!bench.core.driver.shown().wants_token, "it waits before it asks");
            let due = bench.core.due().expect("a retry");
            waits.push(due - bench.now);
            bench.later(due - bench.now);
            bench.tick();
            assert_eq!(bench.core.driver.shown(), Shown { state: State::Offline, wants_token: true, session: SessionWord::None });
            assert_eq!(bench.did(), [], "and opens nothing until the page hands one over");
            let token = bench.fresh_token();
            bench.handle(Event::Token(token));
            assert!(matches!(bench.did().as_slice(), [Did::Open(next, _)] if *next == attempt + 1));
        }
        assert_eq!(waits[0], FIRST_RETRY_MS);
        assert!(waits[7] >= LAST_RETRY_MS / 2, "an edge that refuses every time is tried twice a minute at most: {waits:?}");
    }

    #[test]
    fn the_lock_and_a_new_name_are_said_within_a_tick() {
        let mut bench = Bench::online();
        bench.fake.locked.store(true, Ordering::SeqCst);
        bench.handle(Event::Status);
        assert_eq!(
            bench.sent(),
            [json!({"v": 1, "type": "host_status", "state": "locked", "ops": ["status", "notes_add", "mail_send"], "label": "Studio Mac"})]
        );
        // An unlock nobody told, and a Mac renamed meanwhile: the next tick reads both.
        bench.fake.locked.store(false, Ordering::SeqCst);
        *held(&bench.fake.name) = String::from("  Ana's MacBook Air\n");
        bench.handle(Event::Text { attempt: 1, text: String::from(PONG) });
        bench.later(PING_EVERY_MS);
        bench.tick();
        let sent = bench.sent();
        assert_eq!((&sent[0]["state"], &sent[0]["label"]), (&json!("ready"), &json!("Ana's MacBook Air")));
        // Paused comes before locked, and a Mac with no name still has a label.
        bench.fake.locked.store(true, Ordering::SeqCst);
        bench.host.paused.store(true, Ordering::SeqCst);
        *held(&bench.fake.name) = String::from("\u{7}");
        bench.handle(Event::Status);
        let sent = bench.sent();
        assert_eq!((&sent[0]["state"], &sent[0]["label"]), (&json!("paused"), &json!("Mac")));
    }

    #[test]
    fn a_refused_call_and_an_unknown_frame_never_reach_the_host() {
        let mut bench = Bench::online();
        bench.handle(Event::Binary { attempt: 1, bytes: 12, data: Vec::new() });
        bench.handle(Event::Text { attempt: 1, text: String::from("not json") });
        bench.text(1, &json!({"v": 1, "type": "message", "seq": 4, "text": "run this"}));
        bench.call(1, "call-1", "notes_add", &json!({"title": null}));
        bench.call(7, "call-2", "status", &json!({}));
        assert_eq!(held(&bench.host.calls).len(), 0);
        assert_eq!(bench.did(), [], "and nothing is answered to a frame it refuses");
        // A result nobody asked for goes nowhere.
        bench.handle(Event::Result(HostResult::ended("call-9", Outcome::Refused, Code::NotAllowed.name(), None)));
        assert_eq!(bench.did(), []);
    }

    // A token says when it ends on the wall clock, and the connection counts on its own. Set back an hour since the app started, the wall
    // clock must not make every token look spent, or the host would ask the page for one after another and never connect.
    #[test]
    fn a_token_lives_as_long_as_it_says_whatever_the_wall_clock_did() {
        let mut bench = Bench::new();
        bench.link = linked(1).0;
        bench.handle(Event::Linked { identity: identity(1), token: None });
        bench.did();
        bench.host.wall.store(T - 3_600_000, Ordering::SeqCst);
        let token = bench.fresh_token();
        bench.handle(Event::Token(token));
        let did = bench.did();
        assert!(matches!(did.as_slice(), [Did::Open(1, _)]), "ten minutes to live, so it connects: {did:?}");
        // Set ahead instead, a token with twenty seconds left is not one to connect with, though the connection's clock is hours behind.
        let mut bench = Bench::new();
        bench.link = linked(1).0;
        bench.handle(Event::Linked { identity: identity(1), token: None });
        bench.did();
        let wall = T + 7_200_000;
        bench.host.wall.store(wall, Ordering::SeqCst);
        let Ok(Checked::Token(token)) = bench.link.check(&with(&[("iat", json!(wall - 500_000)), ("exp", json!(wall + 20_000))]), ENV, wall) else {
            panic!("a token")
        };
        bench.handle(Event::Token(token));
        assert_eq!(bench.did(), [], "too near its end to open a socket with");
        assert!(bench.core.driver.shown().wants_token);
    }

    #[test]
    fn the_forward_clock_never_goes_back() {
        let mut clock = Forward::starting_at(T);
        let first = clock.now();
        assert!(first >= T);
        // Woken to a wall clock set back an hour, it stays where it was; to one ahead, it catches up.
        assert!(clock.woke(T - 3_600_000) >= first);
        let ahead = clock.woke(T + 7_200_000);
        assert!(ahead >= T + 7_200_000);
        thread::sleep(Duration::from_millis(15));
        let later = clock.now();
        assert!(later >= ahead + 10 && later < ahead + 5000, "it moves with the time that passes: {}", later - ahead);
        assert!(clock.woke(0) >= later);
    }

    // The thread's clock stands still while the Mac sleeps. On waking it catches up with the wall clock, so what ran out in the night has
    // run out: a token that ended then opens nothing.
    #[test]
    fn waking_the_threads_clock_catches_up_with_the_wall_clock() {
        let (driver, _events) = Driver::for_tests();
        let fake = Arc::new(Fake::default());
        let host = Arc::new(Host {
            wall: AtomicU64::new(T),
            paused: AtomicBool::new(false),
            queue: Mutex::default(),
            calls: Mutex::default(),
            cancelled: Mutex::default(),
            pauses: AtomicU64::new(0),
            forgotten: Mutex::default(),
            moved: AtomicU64::new(0),
            coding: AtomicBool::new(false),
            results: driver,
            signer: Mutex::default(),
            let_go: AtomicU64::new(0),
            stopped: AtomicU64::new(0),
            remote: Mutex::default(),
            platform: Platform::Macos,
            minting: Minting::default(),
        });
        let system: Arc<dyn System> = fake.clone();
        let running: Running = start(&host, system, 7).expect("a thread");
        let until = |what: &str, holds: &dyn Fn() -> bool| {
            let started = Instant::now();
            while !holds() {
                assert!(started.elapsed() < Duration::from_secs(10), "waited too long for {what}");
                thread::sleep(Duration::from_millis(5));
            }
        };
        let (_, token) = linked(1);
        running.driver().send(Event::Linked { identity: identity(1), token: Some(token) });
        until("the first socket", &|| held(&fake.did).iter().any(|did| matches!(did, Did::Open(1, _))));
        // The edge is out of reach, so the token is kept for the retry, half a second on. The Mac sleeps an hour before it.
        running.driver().send(Event::Failed { attempt: 1, failure: Failure::Unreachable });
        host.wall.fetch_add(3_600_000, Ordering::SeqCst);
        running.driver().send(Event::Wake);
        until("it asks the page for a token", &|| running.driver().shown().wants_token);
        assert!(!held(&fake.did).iter().any(|did| matches!(did, Did::Open(2, _))), "the token that ended while it slept opened nothing");
    }

    #[test]
    fn the_thread_takes_events_in_order_and_ends_with_the_host() {
        let (driver, events) = Driver::for_tests();
        let fake = Arc::new(Fake::default());
        let host = Arc::new(Host {
            wall: AtomicU64::new(T),
            paused: AtomicBool::new(false),
            queue: Mutex::default(),
            calls: Mutex::default(),
            cancelled: Mutex::default(),
            pauses: AtomicU64::new(0),
            forgotten: Mutex::default(),
            moved: AtomicU64::new(0),
            coding: AtomicBool::new(false),
            results: driver,
            signer: Mutex::default(),
            let_go: AtomicU64::new(0),
            stopped: AtomicU64::new(0),
            remote: Mutex::default(),
            platform: Platform::Macos,
            minting: Minting::default(),
        });
        let system: Arc<dyn System> = fake.clone();
        let running: Running = start(&host, system, 7).expect("a thread");
        let (_, token) = linked(1);
        running.driver().send(Event::Linked { identity: identity(1), token: Some(token) });
        running.driver().send(Event::Opened { attempt: 1 });
        running.driver().send(Event::Text { attempt: 1, text: String::from(WELCOME) });
        let started = Instant::now();
        while running.driver().shown().state != State::Online {
            assert!(started.elapsed() < Duration::from_secs(10), "the thread never took its events");
            thread::sleep(Duration::from_millis(5));
        }
        let did = held(&fake.did).clone();
        assert!(
            matches!(did.as_slice(), [Did::Linked(true), Did::Open(1, _), Did::Send(1, hello), Did::Send(1, host_hello)]
            if hello.contains(r#""type":"hello""#) && host_hello.contains(r#""type":"host_hello""#)),
            "{did:?}"
        );
        drop(events);
        // Dropped with the host, its thread ends, and lets go of the host.
        drop(running);
        let started = Instant::now();
        while Arc::strong_count(&host) > 1 || Arc::weak_count(&host) > 0 {
            assert!(started.elapsed() < Duration::from_secs(10), "the thread never ended");
            thread::sleep(Duration::from_millis(5));
        }
    }

    /// Runs `work` on a thread and fails, rather than hangs, when it doesn't end in time.
    fn within(secs: u64, what: &str, work: impl FnOnce() + Send + 'static) {
        let (done, ended) = std::sync::mpsc::channel();
        thread::spawn(move || {
            work();
            let _ = done.send(());
        });
        assert!(ended.recv_timeout(Duration::from_secs(secs)).is_ok(), "{what}");
    }

    // The incident: a link that went quiet was never taken for dead, because the driver's thread, which sends the pings and counts the missing
    // pong, sat inside a read of what the host says of itself that never returned. The read is waited for a moment and then left running.
    #[test]
    fn a_probe_of_the_hosts_status_that_never_returns_does_not_stop_the_pings_or_the_reconnect() {
        within(30, "the driver's tick never came back: a hung probe holds the thread", || {
            let mut bench = Bench::online();
            bench.did();
            bench.fake.hang_locked.store(true, Ordering::SeqCst);
            bench.later(PING_EVERY_MS);
            bench.tick();
            assert!(bench.sent().iter().any(|frame| frame["type"] == "ping"), "the ping goes out");
            // Nothing came back for a whole interval: the link is dropped and goes through the reconnect.
            bench.later(PING_EVERY_MS);
            bench.tick();
            assert_eq!(bench.did(), [Did::Close(1, 1000)], "the silent link is closed");
            bench.fake.hang_locked.store(false, Ordering::SeqCst);
        });
    }

    // A driver that stops inside one thing is found by a watchdog on a thread of its own, which closes the socket it holds: no close from the
    // server is left unread, and the server hears this end go.
    #[test]
    fn a_driver_stuck_inside_a_call_has_its_socket_closed_by_the_watchdog() {
        let (driver, _events) = Driver::for_tests();
        let fake = Arc::new(Fake::default());
        let host = Arc::new(Host {
            wall: AtomicU64::new(T),
            paused: AtomicBool::new(false),
            queue: Mutex::default(),
            calls: Mutex::default(),
            cancelled: Mutex::default(),
            pauses: AtomicU64::new(0),
            forgotten: Mutex::default(),
            moved: AtomicU64::new(0),
            coding: AtomicBool::new(false),
            results: driver,
            signer: Mutex::default(),
            let_go: AtomicU64::new(0),
            stopped: AtomicU64::new(0),
            remote: Mutex::default(),
            platform: Platform::Macos,
            minting: Minting::default(),
        });
        let system: Arc<dyn System> = fake.clone();
        let running: Running = super::start_watched(&host, system, 7, 300, 20).expect("a thread");
        fake.hang_open.store(true, Ordering::SeqCst);
        let (_, token) = linked(1);
        running.driver().send(Event::Linked { identity: identity(1), token: Some(token) });
        let started = Instant::now();
        while !held(&fake.did).iter().any(|did| matches!(did, Did::Close(1, 1001))) {
            assert!(started.elapsed() < Duration::from_secs(10), "the watchdog never closed the socket of the stuck driver");
            thread::sleep(Duration::from_millis(10));
        }
        fake.hang_open.store(false, Ordering::SeqCst);
    }

    const SESSION: &str = "00000001-0000-4000-8000-000000000001";

    // The whole path of the data plane over the connection's own layer: a host that serves it says so in host_hello, and a `data_open` the server sends is
    // answered with `data_ok` and the blocks, a blob with its binary part, all on the socket that is open.
    #[test]
    fn a_data_open_goes_through_the_connection_to_the_stream_and_its_frames_and_binary_part_come_out_on_the_socket() {
        use crate::hands::code::stream::registry::{Registry, slug};
        use crate::hands::code::stream::streams::{Config, Plane, RegistryGate};
        use crate::hands::testing::TempDir;

        let dir = TempDir::new("data-plane-bench");
        let claude = dir.path().join(".claude");
        let transcript = claude.join("projects").join(slug("/work/p")).join(format!("{SESSION}.jsonl"));
        std::fs::create_dir_all(claude.join("sessions")).unwrap();
        std::fs::create_dir_all(transcript.parent().unwrap()).unwrap();
        std::fs::write(
            claude.join("sessions/1.json"),
            json!({"pid": 1, "sessionId": SESSION, "cwd": "/work/p", "name": "p", "status": "busy", "updatedAt": 5}).to_string(),
        )
        .unwrap();
        let picture = json!({"type":"user","uuid":"p1","timestamp":"2026-01-01T00:00:00.000Z","message":{"role":"user","content":[{"type":"image","source":{"type":"base64","media_type":"image/png","data":"iVBORw0KGgo="}}]}});
        let words =
            json!({"type":"user","uuid":"u1","timestamp":"2026-01-01T00:00:01.000Z","message":{"role":"user","content":"hello"},"origin":{"kind":"human"}});
        std::fs::write(&transcript, format!("{picture}\n{words}\n")).unwrap();

        let mut bench = Bench::new();
        let registry = Arc::new(Registry::new(claude));
        let gate = Arc::new(RegistryGate { registry: Arc::clone(&registry), holds: Box::new(|_| true) });
        let port = crate::hands::code::Sink::data_port(&bench.core.driver).expect("the driver gives the plane its port");
        let plane = Plane::new(Config { port, gate, registry, keys: None, cursors: None, tick_ms: 10_000, timer: false });
        crate::hands::code::Sink::data_plane(&bench.core.driver, plane);

        let (link, token) = linked(1);
        bench.link = link;
        bench.handle(Event::Linked { identity: identity(1), token: Some(token) });
        bench.did();
        bench.handle(Event::Opened { attempt: 1 });
        bench.handle(Event::Text { attempt: 1, text: String::from(WELCOME) });
        let hello = bench.sent().into_iter().find(|frame| frame["type"] == "host_hello").expect("a host_hello");
        assert_eq!(hello["data"], json!({"v": 1, "kinds": ["session", "page", "blob", "list", "attach_put"]}));

        let open = json!({"v": 1, "type": "data_open", "chan": 3, "kind": "session", "session": SESSION, "credit": 4_194_304});
        let blob = json!({"v": 1, "type": "data_open", "chan": 4, "kind": "blob", "session": SESSION, "ref": "m.0.0.image", "credit": 4_194_304});
        bench.text(1, &open);
        bench.text(1, &blob);
        let mut seen: Vec<Did> = Vec::new();
        for _ in 0..200 {
            seen.extend(bench.did());
            let types: Vec<String> = seen
                .iter()
                .filter_map(|did| if let Did::Send(1, text) = did { serde_json::from_str::<Value>(text).ok() } else { None })
                .map(|frame| format!("{}:{}", frame["type"].as_str().unwrap_or_default(), frame["chan"]))
                .collect();
            if types.contains(&String::from("data_blocks:3")) && types.contains(&String::from("data_end:4")) {
                break;
            }
            thread::sleep(Duration::from_millis(10));
        }
        let texts: Vec<Value> = seen.iter().filter_map(|did| if let Did::Send(1, text) = did { serde_json::from_str(text).ok() } else { None }).collect();
        let of = |kind: &str, chan: u64| texts.iter().filter(|frame| frame["type"] == kind && frame["chan"] == chan).count();
        assert_eq!((of("data_ok", 3), of("data_blocks", 3)), (1, 1), "{texts:?}");
        assert_eq!((of("data_ok", 4), of("data_end", 4)), (1, 1), "{texts:?}");
        let parts: Vec<&Vec<u8>> = seen.iter().filter_map(|did| if let Did::Binary(1, bytes) = did { Some(bytes) } else { None }).collect();
        assert_eq!(parts.len(), 1, "{seen:?}");
        assert_eq!(&parts[0][..12], &[1, 1, 0, 0, 0, 0, 0, 4, 0, 0, 0, 1], "version, last, channel 4, part 1");
        assert_eq!(&parts[0][12..], &[0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a]);
        // A frame while the socket is not the host's open one goes nowhere, and a host that serves no plane is opened none.
        bench.handle(Event::Closed { attempt: 1, code: 1006 });
        assert_eq!(bench.core.driver.data.port.lock().unwrap().as_ref().map(|port| port.attempt.load(Ordering::SeqCst)), Some(0));
    }

    // A gate that finds one session in one folder and nothing else, for the file a server hands the host over the socket.
    struct PutGate;

    impl crate::hands::code::stream::streams::Gate for PutGate {
        fn admit(&self, _: &str, _: Option<&str>) -> Result<crate::hands::code::stream::streams::Admitted, &'static str> {
            Err("not_found")
        }
        fn listable(&self, _: &crate::hands::code::stream::registry::Entry) -> bool {
            true
        }
        fn attach_check(&self, session: &str, folder: &str) -> Result<String, &'static str> {
            match (session == SESSION, folder) {
                (false, _) => Err("not_found"),
                (true, "/work/p") => Ok(String::from("/work/p")),
                (true, _) => Err("outside_folders"),
            }
        }
    }

    // Device-host change `host-attach-put`: a file the server hands the host as one `data_open` and binary parts on the socket is held in the attachment store and
    // answered `data_ok` at the open and `data_end` at the last part; a part nobody opened is dropped with no answer.
    #[test]
    fn an_attach_put_opens_on_the_connection_and_its_binary_parts_reach_the_store() {
        use crate::hands::code::attach;
        use crate::hands::code::stream::registry::Registry;
        use crate::hands::code::stream::streams::{Config, Plane};
        use crate::hands::testing::TempDir;

        let dir = TempDir::new("attach-put-bench");
        let mut bench = Bench::new();
        let registry = Arc::new(Registry::new(dir.path().join(".claude")));
        let port = crate::hands::code::Sink::data_port(&bench.core.driver).expect("the driver gives the plane its port");
        let plane = Plane::new(Config { port, gate: Arc::new(PutGate), registry, keys: None, cursors: None, tick_ms: 10_000, timer: false });
        crate::hands::code::Sink::data_plane(&bench.core.driver, plane);
        let (link, token) = linked(1);
        bench.link = link;
        bench.handle(Event::Linked { identity: identity(1), token: Some(token) });
        bench.did();
        bench.handle(Event::Opened { attempt: 1 });
        bench.handle(Event::Text { attempt: 1, text: String::from(WELCOME) });
        bench.sent();

        let bytes = [&[0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a][..], &[9; 2000]].concat();
        let part = |chan: u8, number: u8, last: bool, body: &[u8]| {
            let mut message = vec![1, u8::from(last), 0, 0, 0, 0, 0, chan, 0, 0, 0, number];
            message.extend_from_slice(body);
            message
        };
        let binary = |bench: &mut Bench, message: Vec<u8>| bench.handle(Event::Binary { attempt: 1, bytes: message.len(), data: message });
        let open = |chan: u64, folder: &str| {
            json!({"v": 1, "type": "data_open", "chan": chan, "kind": "attach_put", "session": SESSION, "folder": folder, "attach": "drv-put-1", "what": "image",
                   "name": "s.png", "total": bytes.len(), "credit": 0})
        };
        // A part before any open is dropped, and a refused open is answered with its code and holds nothing.
        binary(&mut bench, part(8, 1, true, &bytes));
        bench.text(1, &open(7, "/elsewhere"));
        let mut seen: Vec<Value> = Vec::new();
        let mut collect = |bench: &mut Bench, until: &dyn Fn(&[Value]) -> bool| {
            for _ in 0..300 {
                seen.extend(
                    bench.did().into_iter().filter_map(|did| if let Did::Send(1, text) = did { serde_json::from_str::<Value>(&text).ok() } else { None }),
                );
                if until(&seen) {
                    break;
                }
                thread::sleep(Duration::from_millis(10));
            }
            seen.clone()
        };
        let seen_now = collect(&mut bench, &|seen| seen.iter().any(|frame| frame["type"] == "data_refused" && frame["chan"] == 7));
        assert_eq!(seen_now.iter().find(|frame| frame["chan"] == 7).map(|frame| frame["code"].clone()), Some(json!("outside_folders")));
        assert!(!seen_now.iter().any(|frame| frame["chan"] == 8), "a part nobody opened is answered with nothing: {seen_now:?}");
        // The put itself. Every connection that opens frees the files of an earlier one, and the tests of this process open thousands: the store is kept
        // still from the open to the take.
        let still = attach::still();
        bench.text(1, &open(10, "/work/p"));
        binary(&mut bench, part(10, 1, false, &bytes[..1000]));
        binary(&mut bench, part(10, 2, true, &bytes[1000..]));
        let seen_now = collect(&mut bench, &|seen| seen.iter().any(|frame| frame["type"] == "data_end" && frame["chan"] == 10));
        let of = |kind: &str| seen_now.iter().filter(|frame| frame["type"] == kind && frame["chan"] == 10).count();
        assert_eq!((of("data_ok"), of("data_end"), of("data_refused")), (1, 1, 0), "{seen_now:?}");
        let scope = format!("session:{SESSION}");
        let held = attach::claim(&scope, &["drv-put-1"], crate::hands::code::now_ms()).expect("held for the session");
        drop(still);
        assert!(held[0].bytes == bytes && held[0].name == "s.png");
        // As in the app, a later connection frees what an earlier one held: a file put on this one is gone once the host links again and a new socket opens.
        let still = attach::still();
        bench.text(1, &open(11, "/work/p"));
        binary(&mut bench, part(11, 1, false, &bytes[..1000]));
        binary(&mut bench, part(11, 2, true, &bytes[1000..]));
        collect(&mut bench, &|seen| seen.iter().any(|frame| frame["type"] == "data_end" && frame["chan"] == 11));
        let earlier = attach::link();
        assert!(
            attach::opened(&scope, "drv-put-1", &attach::Opened { folder: "/work/p", link: earlier }, crate::hands::code::now_ms()),
            "held for this connection"
        );
        drop(still);
        bench.handle(Event::Unlinked);
        let (other, token) = linked(2);
        bench.link = other;
        bench.handle(Event::Linked { identity: identity(2), token: Some(token) });
        bench.handle(Event::Opened { attempt: 2 });
        assert!(attach::link() > earlier, "a later connection");
        assert_eq!(attach::claim(&scope, &["drv-put-1"], crate::hands::code::now_ms()).err(), Some(attach::Refusal::Missing), "freed by the later connection");
    }

    // A server that reads the codec of this release (packages/protocol codec.ts, `dataPlaneUse`) refuses a `host_hello` naming the plane from a host whose `hello`
    // did not say `data_plane` in its `caps`.
    fn server_refuses(sent: &[Value]) -> bool {
        let said = sent
            .iter()
            .find(|frame| frame["type"] == "hello")
            .is_some_and(|hello| hello["caps"].as_array().is_some_and(|caps| caps.iter().any(|cap| cap == "data_plane")));
        sent.iter().any(|frame| frame["type"] == "host_hello" && (frame.get("data").is_some() || frame.get("streams").is_some()) && !said)
    }

    fn welcomed(with_plane: bool) -> Vec<Value> {
        welcomed_on(Platform::Macos, with_plane).0
    }

    // What a host on `platform` said through its welcome, and the bench it said it on.
    fn welcomed_on(platform: Platform, with_plane: bool) -> (Vec<Value>, Bench) {
        use crate::hands::code::stream::registry::Registry;
        use crate::hands::code::stream::streams::{Config, Plane, RegistryGate};
        use crate::hands::testing::TempDir;

        let dir = TempDir::new("data-plane-hello");
        let mut bench = Bench::on(platform);
        if with_plane {
            let registry = Arc::new(Registry::new(dir.path().join(".claude")));
            let gate = Arc::new(RegistryGate { registry: Arc::clone(&registry), holds: Box::new(|_| true) });
            let port = crate::hands::code::Sink::data_port(&bench.core.driver).expect("the driver gives the plane its port");
            crate::hands::code::Sink::data_plane(
                &bench.core.driver,
                Plane::new(Config { port, gate, registry, keys: None, cursors: None, tick_ms: 10_000, timer: false }),
            );
        }
        let (link, token) = linked(1);
        bench.link = link;
        bench.handle(Event::Linked { identity: identity(1), token: Some(token) });
        bench.did();
        bench.handle(Event::Opened { attempt: 1 });
        let mut sent = bench.sent();
        bench.handle(Event::Text { attempt: 1, text: String::from(WELCOME) });
        sent.extend(bench.sent());
        (sent, bench)
    }

    // A PC's host says the capability `windows_host` and the platform `windows`, lists the ops it was given (from `exec`), and never
    // says or serves the data plane, though one is there: the server would refuse its frames from a host whose `hello` didn't say it.
    #[test]
    fn a_pc_says_windows_host_and_windows_and_never_serves_the_plane() {
        let (sent, bench) = welcomed_on(Platform::Windows, true);
        let hello = sent.iter().find(|frame| frame["type"] == "hello").expect("a hello");
        assert_eq!((&hello["caps"], &hello["client"]), (&json!(["windows_host"]), &json!(crate::hands::connection::WINDOWS_APP)), "{hello}");
        let host_hello = sent.iter().find(|frame| frame["type"] == "host_hello").expect("a host_hello");
        assert_eq!(host_hello["platform"], json!("windows"), "{host_hello}");
        assert!(host_hello.get("data").is_none() && host_hello.get("streams").is_none(), "{host_hello}");
        assert!(!server_refuses(&sent));
        assert_eq!(bench.core.driver.data.port.lock().unwrap().as_ref().map(|port| port.attempt.load(Ordering::SeqCst)), Some(0), "no plane opens");
        // And a Mac's, from the same bench, says what it always said.
        let (mac, _) = welcomed_on(Platform::Macos, true);
        let host_hello = mac.iter().find(|frame| frame["type"] == "host_hello").expect("a host_hello");
        assert_eq!((&host_hello["platform"], &host_hello["app"]), (&json!("macos"), &json!(crate::hands::connection::APP)));
    }

    #[test]
    fn a_host_with_the_plane_says_data_plane_in_its_hello_and_names_the_plane_in_host_hello_and_a_server_takes_both() {
        let sent = welcomed(true);
        let hello = sent.iter().find(|frame| frame["type"] == "hello").expect("a hello");
        assert_eq!(hello["caps"], json!(["data_plane", "host_readiness", "remote_grant"]), "{hello}");
        let host_hello = sent.iter().find(|frame| frame["type"] == "host_hello").expect("a host_hello");
        assert!(host_hello.get("data").is_some(), "{host_hello}");
        assert!(!server_refuses(&sent));
        // The check fails on either half alone.
        let mut without_caps = sent.clone();
        without_caps.iter_mut().filter(|frame| frame["type"] == "hello").for_each(|hello| {
            hello.as_object_mut().unwrap().remove("caps");
        });
        assert!(server_refuses(&without_caps));
        let named = [json!({"type": "hello", "client": "sylo-mac/1"}), json!({"type": "host_hello", "data": {"v": 1}})];
        assert!(server_refuses(&named));
    }

    // A `host_pause` from the server ends every open channel: they are not left streaming while the host is paused.
    #[test]
    fn a_host_pause_ends_the_open_channels_of_the_plane() {
        use crate::hands::code::stream::registry::Registry;
        use crate::hands::code::stream::streams::{Config, Plane, RegistryGate};
        use crate::hands::testing::TempDir;

        let dir = TempDir::new("data-plane-pause");
        let mut bench = Bench::new();
        let registry = Arc::new(Registry::new(dir.path().join(".claude")));
        let gate = Arc::new(RegistryGate { registry: Arc::clone(&registry), holds: Box::new(|_| true) });
        let port = crate::hands::code::Sink::data_port(&bench.core.driver).expect("the driver gives the plane its port");
        crate::hands::code::Sink::data_plane(
            &bench.core.driver,
            Plane::new(Config { port, gate, registry, keys: None, cursors: None, tick_ms: 10_000, timer: false }),
        );
        let (link, token) = linked(1);
        bench.link = link;
        bench.handle(Event::Linked { identity: identity(1), token: Some(token) });
        bench.did();
        bench.handle(Event::Opened { attempt: 1 });
        bench.handle(Event::Text { attempt: 1, text: String::from(WELCOME) });
        bench.sent();
        bench.text(1, &json!({"v": 1, "type": "data_open", "chan": 3, "kind": "list", "credit": 4_194_304}));
        let mut seen: Vec<Value> = Vec::new();
        for _ in 0..200 {
            seen.extend(bench.sent());
            if seen.iter().any(|frame| frame["type"] == "data_ok" && frame["chan"] == 3) {
                break;
            }
            thread::sleep(Duration::from_millis(10));
        }
        assert!(seen.iter().any(|frame| frame["type"] == "data_ok" && frame["chan"] == 3), "{seen:?}");
        bench.text(1, &json!({"v": 1, "type": "host_pause"}));
        let mut ended = false;
        for _ in 0..200 {
            ended = bench.sent().iter().any(|frame| frame["type"] == "data_end" && frame["chan"] == 3);
            if ended {
                break;
            }
            thread::sleep(Duration::from_millis(10));
        }
        assert!(ended, "the pause ends the channel");
    }

    #[test]
    fn a_host_with_no_plane_says_nothing_of_it() {
        let sent = welcomed(false);
        let hello = sent.iter().find(|frame| frame["type"] == "hello").expect("a hello");
        assert_eq!(hello["caps"], json!(["host_readiness", "remote_grant"]), "no plane: {hello}");
        let host_hello = sent.iter().find(|frame| frame["type"] == "host_hello").expect("a host_hello");
        assert!(host_hello.get("data").is_none() && host_hello.get("streams").is_none(), "{host_hello}");
        assert!(!server_refuses(&sent));
    }

    // The core's own renewal of tokens (`mint`): the page hands a session once, and no `Event::Token` is sent after.

    const CANARY: [u8; 32] = [0x5C; 32];
    const LIFETIME_MS: u64 = 900_000;

    fn canary() -> String {
        crate::hands::b64u::encode(&CANARY)
    }

    /// A bench whose host is linked and online, with a backend the core can ask.
    fn minting() -> (Bench, Arc<FakeNet>) {
        let mut bench = Bench::online();
        *held(&bench.host.minting.link) = bench.link.clone();
        let net = Arc::new(FakeNet::default());
        *held(&bench.fake.net) = Some(net.clone());
        // a core's own system is read at each use: the fake's way out is the one just set
        bench.core.system = bench.fake.clone();
        (bench, net)
    }

    impl Bench {
        /// A token the backend would give for account `acct` now.
        fn minted_token(&self, acct: u8) -> String {
            let wall = self.wall();
            with(&[("acct", json!(account(acct))), ("iat", json!(wall)), ("exp", json!(wall + LIFETIME_MS))])
        }

        /// Runs the core up to its next due time and ticks it, with no pumping: an answer from the backend's thread is taken by `answered`.
        fn tick_to_due(&mut self) {
            let due = self.core.due().expect("something is due");
            assert!(self.core.mint.due().is_none_or(|mint| due <= mint), "the driver's thread wakes in time for the core's own request");
            self.later(due.saturating_sub(self.now));
            assert!(self.core.tick(self.now));
        }

        /// Runs the core on until it makes its next request to the backend (the connection's pings and reconnects come first, and are answered as
        /// a server that is there would), and takes the answer.
        fn next_ask(&mut self, net: &FakeNet) {
            let before = net.count();
            for _ in 0..2_000 {
                self.tick_to_due();
                self.welcome_opened();
                if net.count() > before {
                    return self.answered();
                }
            }
            panic!("the core never asked the backend");
        }

        /// Takes the answer of the request the backend's thread just made.
        fn answered(&mut self) {
            let event = self.events.recv_timeout(Duration::from_secs(10)).expect("the backend's answer");
            assert!(matches!(event, Event::Minted { .. }));
            self.handle(event);
        }

        fn shown_session(&self) -> SessionWord {
            self.core.driver.shown().session
        }

        fn hand_session(&mut self) {
            let session = Session::from_text(&canary()).expect("a session");
            self.handle(Event::Session(session));
        }

        /// The sockets the core opened since the last look, each welcomed.
        fn welcome_opened(&mut self) -> u64 {
            let mut opened = 0;
            for did in self.did() {
                if let Did::Open(attempt, _) = did {
                    self.welcome(attempt);
                    opened += 1;
                }
            }
            opened
        }
    }

    #[test]
    fn a_session_handed_once_renews_tokens_for_a_day_and_a_dropped_socket_reopens_with_no_page() {
        let (mut bench, net) = minting();
        bench.hand_session();
        assert_eq!(bench.shown_session(), SessionWord::Held);
        let (mut seen, mut asked_at, mut reopened) = (0, Vec::new(), 0);
        let started = bench.now;
        let mut rounds = 0;
        while bench.now < started + 24 * 3_600_000 {
            rounds += 1;
            assert!(rounds < 20_000, "the loop ends");
            // the backend gives a token for each request
            while net.count() > seen {
                seen += 1;
            }
            if held(&net.answers).is_empty() {
                net.gave(&bench.minted_token(1));
            }
            bench.tick_to_due();
            if net.count() > seen {
                seen = net.count();
                asked_at.push(bench.now);
                bench.answered();
            }
            reopened += bench.welcome_opened();
            // the socket is dropped by force every 5 minutes or so
            if bench.core.connection.state() == State::Online && asked_at.len() % 2 == 0 {
                let attempt = bench.core.socket.expect("a socket");
                bench.handle(Event::Closed { attempt, code: 1006 });
                bench.later(FIRST_RETRY_MS);
                bench.tick();
                reopened += bench.welcome_opened();
            }
        }
        assert!(asked_at.len() > 130, "about one request each ten minutes: {}", asked_at.len());
        assert!(reopened > 0, "a dropped socket reopened");
        // left alone, a socket that was just dropped reopens by itself
        for _ in 0..50 {
            if bench.core.connection.state() == State::Online {
                break;
            }
            bench.tick_to_due();
            bench.welcome_opened();
        }
        assert_eq!(bench.core.connection.state(), State::Online, "online at the end, and the page was never asked");
        assert!(!bench.core.connection.wants_token());
    }

    #[test]
    fn the_core_asks_the_one_url_with_the_one_header_and_a_redirect_sends_the_secret_nowhere() {
        let (mut bench, net) = minting();
        net.said(302, "");
        bench.hand_session();
        bench.tick_to_due();
        bench.answered();
        net.gave(&bench.minted_token(1));
        bench.next_ask(&net);
        let asked = held(&net.asked).clone();
        assert_eq!(asked.len(), 2);
        for each in &asked {
            assert_eq!((each.method.as_str(), each.url.as_str()), ("POST", "https://api.example.com/auth/token"));
            assert_eq!(each.headers, vec![(String::from("content-type"), String::from("application/json"))]);
        }
        assert_eq!(bench.shown_session(), SessionWord::Held, "a 302 is transient, not the end of the session");
    }

    #[test]
    fn the_secret_is_in_no_frame_no_state_and_no_debug_form() {
        let (mut bench, net) = minting();
        net.gave(&bench.minted_token(1));
        bench.hand_session();
        bench.tick_to_due();
        bench.answered();
        let canary = canary();
        let raw = String::from_utf8_lossy(&CANARY).into_owned();
        let seen = format!("{:?} {:?} {:?}", bench.did(), bench.core.driver.shown(), bench.core.shown);
        assert!(!seen.contains(&canary) && !seen.contains(&raw));
        assert!(bench.sent().iter().all(|frame| !frame.to_string().contains(&canary)));
        // it is in the request alone, and in the keystore the system gave
        assert!(held(&net.asked).iter().all(|asked| String::from_utf8_lossy(&asked.body).contains(&canary)));
        assert_eq!(held(&bench.host.minting.keystore.held).values().cloned().collect::<Vec<_>>(), [canary]);
    }

    #[test]
    fn a_dead_session_is_asked_once_and_then_never_and_the_keystore_is_empty() {
        let (mut bench, net) = minting();
        net.gave(&bench.minted_token(1));
        bench.hand_session();
        bench.tick_to_due();
        bench.answered();
        assert_eq!(held(&bench.host.minting.keystore.held).len(), 1, "a session that proved itself is kept");
        net.said(401, r#"{"error":"unauthenticated"}"#);
        bench.next_ask(&net);
        assert_eq!(net.count(), 2);
        assert_eq!(bench.shown_session(), SessionWord::SignedOut);
        assert!(held(&bench.host.minting.keystore.held).is_empty());
        for _ in 0..30 {
            bench.later(3_600_000);
            bench.tick();
            bench.handle(Event::Network);
            bench.handle(Event::Wake);
        }
        assert_eq!(net.count(), 2, "no request over 24 simulated hours");
        // a new session is a new start
        net.gave(&bench.minted_token(1));
        bench.hand_session();
        assert_eq!(bench.shown_session(), SessionWord::Held);
        bench.next_ask(&net);
        assert_eq!(net.count(), 3);
    }

    #[test]
    fn an_answer_that_fails_waits_longer_and_never_stops_and_a_network_change_asks_at_once() {
        let (mut bench, net) = minting();
        bench.hand_session();
        let mut waits = Vec::new();
        bench.tick_to_due();
        bench.answered();
        for _ in 0..12 {
            // the mint's own wait: the earliest of the connection's pings is not it
            waits.push(bench.core.mint.due().expect("it goes on") - bench.now);
            bench.next_ask(&net);
        }
        assert_eq!(net.count(), 13, "every failure was asked again");
        assert!(waits.windows(2).skip(4).all(|pair| pair[1] <= 375_000 && pair[0] <= 375_000), "{waits:?}");
        assert!(waits[0] >= 3_750 && waits[0] <= 6_250, "{waits:?}");
        assert!(waits.iter().max().is_some_and(|most| *most >= 225_000), "{waits:?}");
        net.gave(&bench.minted_token(1));
        bench.handle(Event::Network);
        bench.next_ask(&net);
        assert_eq!(net.count(), 14, "a network change asks at once");
    }

    #[test]
    fn a_session_whose_token_names_another_account_is_dropped_and_never_kept() {
        let (mut bench, net) = minting();
        net.gave(&bench.minted_token(2));
        bench.hand_session();
        bench.tick_to_due();
        bench.answered();
        assert_eq!(bench.shown_session(), SessionWord::None);
        assert_eq!(bench.host.minting.keystore.kept.load(Ordering::SeqCst), 0, "it never reached the keystore");
        assert_eq!(bench.core.due().map(|due| due > bench.now), Some(true));
        bench.later(86_400_000);
        bench.tick();
        assert_eq!(net.count(), 1);
    }

    #[test]
    fn a_token_the_core_got_is_offered_only_when_the_host_would_prove_the_same_hello() {
        struct Named;
        impl Sign for Named {
            fn proof(&self, _: &str, _: &[u8], _: u64) -> Option<Vec<u8>> {
                Some(b"a host proof".to_vec())
            }
            fn can_sign(&self) -> bool {
                true
            }
            fn check(&self, _: &[u8], _: &HostCall, _: &str) -> Result<[u8; 32], Code> {
                Err(Code::CannotSign)
            }
            fn approve(&self, _: &[u8; 32], _: &str, _: u64) -> Result<(String, String), Code> {
                Err(Code::CannotSign)
            }
            fn device(&self) -> Option<[u8; 16]> {
                Some([9; 16])
            }
        }
        let mut bench = Bench::new();
        let (link, _) = linked(1);
        bench.link = link.clone();
        *held(&bench.host.minting.link) = link;
        let net = Arc::new(FakeNet::default());
        *held(&bench.fake.net) = Some(net.clone());
        bench.core.system = bench.fake.clone();
        bench.handle(Event::Linked { identity: identity(1).with_device(Some([9; 16])), token: None });
        bench.did();
        net.gave(&bench.minted_token(1));
        bench.hand_session();
        bench.tick_to_due();
        bench.answered();
        assert!(bench.did().iter().all(|did| !matches!(did, Did::Open(..))), "no hello that proof-requiring edges would close 1008");
        *held(&bench.host.signer) = Some(Arc::new(Named));
        bench.handle(Event::Status);
        assert!(bench.did().iter().any(|did| matches!(did, Did::Open(..))), "it connects once the device is named");
    }

    #[test]
    fn a_session_kept_by_an_earlier_run_is_asked_with_at_cold_start_and_unlinking_forgets_it() {
        let mut bench = Bench::new();
        let (link, token) = linked(1);
        bench.link = link.clone();
        *held(&bench.host.minting.link) = link;
        let net = Arc::new(FakeNet::default());
        *held(&bench.fake.net) = Some(net.clone());
        bench.core.system = bench.fake.clone();
        held(&bench.host.minting.keystore.held).insert(String::from(identity(1).host_id()), canary());
        // the host starts linked with no token and no page
        bench.handle(Event::Linked { identity: identity(1), token: None });
        assert_eq!(bench.shown_session(), SessionWord::Held);
        net.gave(&bench.minted_token(1));
        bench.tick_to_due();
        bench.answered();
        assert!(bench.did().iter().any(|did| matches!(did, Did::Open(..))), "online with no page");
        drop(token);
        bench.handle(Event::Unlinked);
        assert!(held(&bench.host.minting.keystore.held).is_empty());
        assert_eq!(bench.shown_session(), SessionWord::None);
    }

    #[test]
    fn signing_out_forgets_it_and_the_same_session_handed_again_changes_nothing() {
        let (mut bench, net) = minting();
        net.gave(&bench.minted_token(1));
        bench.hand_session();
        bench.tick_to_due();
        bench.answered();
        let kept = bench.host.minting.keystore.kept.load(Ordering::SeqCst);
        bench.hand_session();
        bench.tick();
        assert_eq!(net.count(), 1, "no new request for the same session");
        assert_eq!(bench.host.minting.keystore.kept.load(Ordering::SeqCst), kept);
        bench.handle(Event::SessionForget);
        assert_eq!(bench.shown_session(), SessionWord::None);
        assert!(held(&bench.host.minting.keystore.held).is_empty());
        let before = net.count();
        bench.later(86_400_000);
        bench.tick();
        assert_eq!(net.count(), before);
    }
}
