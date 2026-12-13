//! The host's own connection to your Sylo (the client protocol, "Device hosts", rules 74 to 88), as a state machine with no I/O and no clock
//! of its own: the socket code tells it what happened and when, and does what it answers, so every rule about time is tested at its edges.
//!
//! A connection says `hello`, waits for `welcome`, then says `host_hello`, after which the server takes its frames. In each of those phases it
//! sends the exact `ping` text every 30 seconds (rule 44), and takes a connection that answered nothing for as long as dropped. After a close
//! it reconnects, waiting 0.5 to 30 seconds with jitter, except once the server refused its identity (rule 78) or speaks another major
//! version (rule 11). Each result is kept for 10 minutes: sent again after the next `host_hello` when the connection it went out on dropped,
//! and given again for a call repeated with its id, so no call runs twice (rule 81).

use std::collections::{BTreeMap, BTreeSet, VecDeque};
use std::fmt;
use std::sync::Arc;

use super::code::handover::Handover;
use super::code::readiness::Remote;
use super::link::{EdgeToken, Identity};
use super::log;
use super::ops::{self, Code};
use super::sign::Sign;
use super::wire::{
    AskEvent, Away, CODE_COMMAND_MINOR, CODE_MINOR, CODE_REPORT_MINOR, CancelReason, CodeReport, CodeState, DataAd, DataClose, DataCredit, DataOpen,
    DataStream, ErrorCode, FromHost, HELLO_MINOR, HOST_UNIT_MINOR, Hello, HostCall, HostCode, HostEvent, HostHello, HostResult, HostState, HostStatus, Label,
    MACHINE_MINOR, MINOR, Message, Outcome, PING, PROOF_MINOR, Platform, RemoteStatus, ToHost, Welcome,
};

/// How often the host sends `ping`, and how long it waits to hear anything after one.
pub const PING_EVERY_MS: u64 = 30_000;
/// The first wait before reconnecting, and the longest.
pub const FIRST_RETRY_MS: u64 = 500;
pub const LAST_RETRY_MS: u64 = 30_000;
/// The most a retry waits, spread at random from nothing, after a server restart (1001, 1005, 1006 or 1012) closed a connection that had stood.
pub const RESTART_RETRY_MS: u64 = 250;
/// The wait after a 1013 (try later), flat and spread by this much either way: the server holds no keys for a while after it restarts, and
/// doubling the wait then only adds seconds after the keys are back.
pub const TRY_LATER_MS: u64 = 750;
pub const TRY_LATER_SPREAD_MS: u64 = 250;
/// How many 1013 closes in a row keep the flat wait (about 30 s); after that the ordinary backoff applies.
pub const TRY_LATER_TRIES: u32 = 40;
/// How long a result is kept after it is answered (rule 81).
pub const KEEP_RESULTS_MS: u64 = 600_000;
/// The most calls the host holds at once, running, waiting or answered and kept: far more than one call at a time makes in 10 minutes. A
/// call past it is refused, rather than a kept result forgotten for it.
pub const MAX_HELD: usize = 2048;
/// The most answers to `files_read_bytes`, `code_file_read` and `code_session_picture` kept, oldest dropped: a file of 4710 parts must not fill `MAX_HELD`, and a part
/// asked for again that was dropped is read again from the file the work holds (rules 97, 116 and 119).
pub const MAX_KEPT_PARTS: usize = 4;
/// How often the host says its state, ops and label though none changed, so a server that kept them in memory only learns them again.
pub const STATUS_EVERY_MS: u64 = 300_000;
/// The most coding runs and watched sessions whose latest state the host holds for a server it was not connected to, and the most open
/// requests: a run has at most 32 requests open (`permission::MAX_OPEN`) and 3 run at once, so 128 is more than there are.
pub const MAX_CODE_STATES: usize = 128;
pub const MAX_CODE_REQUESTS: usize = 128;
/// The most `sylo` calls held to be told again after a reconnect: 32 open (`permission::MAX_COMMANDS_OPEN`) for each of the runs that may go at once, at the most.
pub const MAX_CODE_COMMANDS: usize = 128;
/// How often the host looks at its outbox of session digests for one to send (rule 118 of the device-host spec).
pub const UNITS_EVERY_MS: u64 = 5_000;
/// How long opening the socket may take.
pub const OPEN_WITHIN_MS: u64 = 30_000;
/// How long the `welcome` may take once the socket opened: two pings' time, as the server answers a ping in every phase.
pub const WELCOME_WITHIN_MS: u64 = 60_000;
/// How long after `host_hello` a 1008 close still answers it. The server sends nothing when it takes a `host_hello`, so a close this soon
/// is the refusal of rule 78; a later one (a rate limit, an expired session) is a close like any other.
pub const REFUSAL_WITHIN_MS: u64 = 10_000;
/// A refused `host_hello` (rule 78) forgets the link only when a second one, on a new connection this long after the first, is refused too: what
/// the server holds back for a while (a restart, a clock) clears by then, and a link the person or another device ended is refused again.
pub const REFUSAL_RECHECK_MS: u64 = 60_000;
/// How many refusals in a row, each after a connection that was taken, end the link.
const REFUSALS_TO_FORGET: u32 = 2;
/// A connection the Mac nudged (it woke, or the network changed) has this long to answer a ping before it is taken for dead.
pub const PROBE_WITHIN_MS: u64 = 8_000;
/// A token that expires sooner than this isn't used to connect: the host asks the page for a fresh one.
pub const TOKEN_MARGIN_MS: u64 = 30_000;
/// A host whose ask for a token has gone unanswered this long asks again, and says so in its log: a page that never answers (its window frozen, its
/// mint hung, nobody signed in) is seen, and the ask reaches a page that has since woken, instead of the host waiting for one answer for ever.
pub const ASK_AGAIN_MS: u64 = 30_000;
/// The host's app and version, for the server's logs, and the mark of the changes it carries after them (device-host change `host-unpaced`: it takes the
/// numbers of more than one program, programs of an hour and files of 64 MiB; a server that does not know a mark ignores it).
pub const APP: &str = concat!("sylo-mac/", env!("CARGO_PKG_VERSION"), "+host-unpaced");
/// A PC's, in the same form: its host runs the same portable code, so it carries the same changes.
pub const WINDOWS_APP: &str = concat!("sylo-windows/", env!("CARGO_PKG_VERSION"), "+host-unpaced");

/// The capability of the client protocol that carries the data plane (rules 1084 to 1086).
pub const DATA_PLANE_CAP: &str = "data_plane";
/// The capability of the client protocol a PC's host speaks: its `host_hello` says the platform `windows`.
pub const WINDOWS_HOST_CAP: &str = "windows_host";

/// What a host on `platform` calls itself in `hello.client` and `host_hello.app`.
pub const fn app_of(platform: Platform) -> &'static str {
    match platform {
        Platform::Windows => WINDOWS_APP,
        Platform::Macos | Platform::Cloud => APP,
    }
}

/// The capabilities a host on `platform` says in its `hello`, none when it has none to say: a PC its own alone, a Mac its readiness and Remote's
/// grant, after the data plane where `plane` says the host serves one. A PC says none of Remote's, as Remote isn't on Windows.
pub fn caps_of(platform: Platform, plane: bool) -> Option<Vec<String>> {
    let caps: Vec<String> = match platform {
        Platform::Windows => vec![String::from(WINDOWS_HOST_CAP)],
        Platform::Macos | Platform::Cloud => plane.then_some(DATA_PLANE_CAP).into_iter().chain([READINESS_CAP, REMOTE_GRANT_CAP]).map(String::from).collect(),
    };
    (!caps.is_empty()).then_some(caps)
}

/// The capability that carries `remote` and `away` in `host_status` (change `host-readiness`): the host names it in its `hello`, and sends those members
/// only on a connection whose `welcome` names it too.
pub const READINESS_CAP: &str = "host_readiness";

/// The capability that carries `remote_grant` to a host (device-host rule 122): named in the `hello`, and the frame is taken only on a connection whose
/// `welcome` names it too.
pub const REMOTE_GRANT_CAP: &str = "remote_grant";

const CLOSE_NORMAL: u16 = 1000;
const CLOSE_PROTOCOL: u16 = 1002;
const CLOSE_POLICY: u16 = 1008;
const CLOSE_GOING_AWAY: u16 = 1001;
const CLOSE_NO_STATUS: u16 = 1005;
const CLOSE_ABNORMAL: u16 = 1006;
const CLOSE_RESTART: u16 = 1012;
const CLOSE_TRY_LATER: u16 = 1013;
// Long enough that the doubling has passed the longest wait.
const MAX_DOUBLINGS: u32 = 6;

/// What the host says of itself: its state, the ops it can run now, and its label.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Status {
    state: HostState,
    ops: Vec<String>,
    label: Label,
    /// How Remote stands on this computer, when this host says (the one word of `code::readiness`).
    remote: Option<Remote>,
}

impl Status {
    /// The status with the ops given that this version defines, each once, in the order given: the host never offers an op it can't run.
    pub fn new(state: HostState, ops: &[&str], label: Label) -> Self {
        let mut listed: Vec<String> = Vec::new();
        for op in ops.iter().copied().filter(|op| ops::find(op).is_some()) {
            if !listed.iter().any(|known| known == op) {
                listed.push(String::from(op));
            }
        }
        Self { state, ops: listed, label, remote: None }
    }

    /// The status with how Remote stands on this computer.
    #[must_use]
    pub const fn with_remote(mut self, remote: Option<Remote>) -> Self {
        self.remote = remote;
        self
    }
}

/// Where the connection is, as the page and the menu bar show it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum State {
    /// No link: only a new link the person makes on the device connects.
    NotLinked,
    /// Waiting to connect again, or for a fresh token.
    Offline,
    Connecting,
    /// The server takes this host's frames.
    Online,
    /// The server speaks another major version: the app needs an update.
    Outdated,
    /// The person's Sylo lives on another computer: this host links nowhere (the device-host spec, rule 89).
    Elsewhere,
}

/// Where the host's connection goes (the device-host spec, rule 89), from the newest head the window named: the edge, with the page's token,
/// while that head names no home (or none was named yet); the runtime on this Mac, by its loopback door, while it names this Mac's device; and
/// nowhere while it names another device.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Route {
    Edge,
    Local,
    Nowhere,
}

/// Why a socket didn't open.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Failure {
    /// No answer: the network, its name or its TLS.
    Unreachable,
    /// The edge answered the upgrade with a 401 or 403, as it does a token that is stale or revoked: the one answer that drops the token.
    Refused,
    /// The edge answered the upgrade with anything else that isn't a WebSocket (a 5xx while it restarts, a 429): the token is still good.
    Unavailable,
}

impl Failure {
    /// What an upgrade answered with `status` is. The one place that decides whether the token is kept.
    pub const fn from_status(status: u16) -> Self {
        match status {
            401 | 403 => Self::Refused,
            _ => Self::Unavailable,
        }
    }

    const fn word(self) -> &'static str {
        match self {
            Self::Unreachable => "unreachable",
            Self::Refused => "refused",
            Self::Unavailable => "unavailable",
        }
    }
}

/// What the socket code does next.
#[derive(Clone, PartialEq, Eq)]
pub enum Action {
    /// Open a socket to the edge, offering `sylo`, `sylo.host` and this token.
    Open {
        attempt: u64,
        token: String,
    },
    /// Open a socket to the runtime on this Mac, offering `sylo` and `sylo.host` and no token, with the per-boot secret the door's file holds
    /// now, read again for this attempt (rule 92).
    OpenLocal {
        attempt: u64,
    },
    /// Send this text on that attempt's socket.
    Send {
        attempt: u64,
        text: String,
    },
    Close {
        attempt: u64,
        code: u16,
    },
    /// Ask the page for a fresh edge token (`wantsToken`).
    WantToken,
    /// Run this call, read at `read_at`: the queue takes it.
    Call {
        call: HostCall,
        read_at: u64,
    },
    /// Stop this call: the queue's `cancel`.
    Cancel {
        call_id: String,
        reason: CancelReason,
    },
    /// Pause, as the person's own Pause does.
    Pause,
    /// The server's `remote_grant`: the grant, as base64url, for the host to check in the crypto core and keep if it verifies.
    Grant {
        grant: String,
    },
    /// The server refused this host's identity and the link is kept for a recheck: nothing may go on acting for it. Every call is cancelled
    /// (a `Cancel` each, before this), and this ends the coding runs and lets go of every prepare, as an unlink does, but keeps the link.
    StopActing,
    /// The server refused this host's identity: forget the link, its account pin and identity both. Only a new link leaves this.
    NotLinked,
    /// The server speaks another major version: stop, and ask the person to update.
    Outdated,
    /// A data-plane frame of the server's (device-host rule 120): the stream serves it, off the connection's thread.
    Data(DataIn),
}

/// What the server asks of the data plane.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum DataIn {
    Open(Box<DataOpen>),
    Credit(DataCredit),
    Close(DataClose),
    /// A binary message of the server's, a part of a file it hands the host (`attach_put`, device-host rule 121.4).
    Part(Part),
}

/// The bytes of one binary message, which are the person's content: its debug form is its size alone.
#[derive(Clone, PartialEq, Eq)]
pub struct Part(pub Vec<u8>);

impl std::fmt::Debug for Part {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(formatter, "Part({} bytes)", self.0.len())
    }
}

/// The channels the data plane holds across a link drop, for `host_hello.streams`; none while the host serves no data plane (then `host_hello` says none).
pub type DataStreams = Arc<dyn Fn() -> Option<Vec<DataStream>> + Send + Sync>;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Phase {
    NotLinked,
    Outdated,
    Waiting { until: u64 },
    Connecting { since: u64 },
    Hello { since: u64 },
    HostHello { since: u64 },
    // `since` is still when host_hello was said.
    Open { since: u64 },
    // Linked, and connecting nowhere: the Sylo lives on another computer, or the relay said so (rule 89).
    Elsewhere,
    // The runtime on this Mac refused this host's proof: nothing is tried until the device or the head the window names changes (rule 92).
    Held,
    // The link was made under another device than the one the window names now: its proof would be that device's, which the edge pinned
    // the link against, so no `host_hello` is said and nothing is refused. Left when the window names the link's own device again or the
    // link is replaced (`Connection::relink`), never by a timer.
    Moved,
}

impl Phase {
    // A number for the log, which names no phase in text.
    fn number(&self) -> u64 {
        match self {
            Phase::NotLinked => 0,
            Phase::Outdated => 1,
            Phase::Waiting { .. } => 2,
            Phase::Connecting { .. } => 3,
            Phase::Hello { .. } => 4,
            Phase::HostHello { .. } => 5,
            Phase::Open { .. } => 6,
            Phase::Elsewhere => 7,
            Phase::Held => 8,
            Phase::Moved => 9,
        }
    }
}

// A result as sent, and the attempt whose socket it last went out on.
struct Kept {
    text: String,
    answered_at: u64,
    sent_on: Option<u64>,
}

/// One host's connection: its phase, its identity and token, and the calls and results between it and the server.
pub struct Connection {
    phase: Phase,
    identity: Option<Identity>,
    token: Option<EdgeToken>,
    wants_token: bool,
    status: Status,
    attempt: u64,
    failures: u32,
    // Refusals of host_hello in a row, none of them since the server last took one.
    refusals: u32,
    random: u64,
    next_ping: u64,
    awaiting_pong: bool,
    status_due: u64,
    // Calls handed to the queue and not yet answered, and those of them whose Ask is open.
    pending: BTreeSet<String>,
    // Those of `pending` that are `files_read_bytes`, `code_file_read` or `code_session_picture`, and the ids of the answers kept for them, oldest first (also in
    // `kept`, not counted).
    parts: BTreeSet<String>,
    kept_parts: VecDeque<String>,
    asking: BTreeSet<String>,
    kept: BTreeMap<String, Kept>,
    // The minor the server welcomed this connection at; 0 before it did.
    minor: u64,
    // The latest state reported for each coding run or watched session, oldest first, and the requests of runs still open: what a server
    // that wasn't connected is told after the next `host_hello` (rule 61 of the device-host spec).
    code_states: Vec<(String, HostCode)>,
    code_requests: BTreeMap<String, HostCode>,
    // The `sylo` calls of the runs' models that are open (the device-host spec, rule 112), by call: told again after the next `host_hello`
    // with the number they had, until the host says they are over.
    code_commands: BTreeMap<String, HostCode>,
    // The result of each run that ended while the server could not be told (rule 74), oldest first.
    code_results: Vec<(String, HostCode)>,
    // What makes this host's proof for each connection (rule 972): none proves nothing.
    signer: Option<Arc<dyn Sign>>,
    // Where it connects, and the version of the device and head that said so (`route`).
    route: Route,
    named: u64,
    // The relay answered `home_update_needed`: the Sylo lives on a computer, so the edge is tried again only for a newer head (rule 89).
    relay_refused: bool,
    // The outbox of finished sessions' digests (rule 118), and when it is next looked at.
    handover: Option<Arc<Handover>>,
    units_due: u64,
    // What this connection heard of the person's Remote journal switch (`host_journal`): nothing until it has, and nothing once the connection is gone.
    journal: Option<bool>,
    // The device whose proof the last `host_hello` carried: what a link made before the device was recorded learns it from, once the
    // server took that `host_hello`.
    proved_by: Option<[u8; 16]>,
    // A device learned for the link and not yet told to whoever keeps the link (`take_device`).
    learned: Option<[u8; 16]>,
    // When the socket of this attempt opened, for the log's timings.
    opened_at: u64,
    // When the page was asked for a token, to tell how long it took.
    asked_at: Option<u64>,
    /// When the ask for a token, unanswered, is made again, and how many times it has been.
    ask_due: u64,
    asks: u32,
    // How many 1013 closes in a row got the flat wait; a taken `host_hello` starts it over.
    try_later: u32,
    // The data plane's channels, when this host serves one: it says so in `host_hello` and hands its frames on.
    data: Option<DataStreams>,
    // Whether this connection's `hello` said `data_plane`: `host_hello` names the plane only when it did, whatever the plane is by then.
    said_plane: bool,
    // Whether this connection's `welcome` named `host_readiness`: `remote` and `away` go only then.
    readiness: bool,
    // Whether this connection's `welcome` named `remote_grant`: a grant is taken only then.
    grant: bool,
    // The Mac said it is going to sleep on this connection: told once, and the link closes after it.
    away: bool,
    // The system the host says it runs on, which names its app and its capabilities too.
    platform: Platform,
}

impl Connection {
    /// A connection not linked yet. `seed` seeds the jitter of its waits; any value will do, one per launch keeps devices apart.
    pub fn new(status: Status, seed: u64) -> Self {
        Self {
            phase: Phase::NotLinked,
            identity: None,
            token: None,
            wants_token: false,
            status,
            attempt: 0,
            failures: 0,
            refusals: 0,
            random: if seed == 0 { 0x9e37_79b9_7f4a_7c15 } else { seed },
            next_ping: 0,
            awaiting_pong: false,
            status_due: 0,
            pending: BTreeSet::new(),
            parts: BTreeSet::new(),
            kept_parts: VecDeque::new(),
            asking: BTreeSet::new(),
            kept: BTreeMap::new(),
            minor: 0,
            code_states: Vec::new(),
            code_requests: BTreeMap::new(),
            code_commands: BTreeMap::new(),
            code_results: Vec::new(),
            signer: None,
            route: Route::Edge,
            named: 0,
            relay_refused: false,
            handover: None,
            units_due: 0,
            journal: None,
            proved_by: None,
            learned: None,
            opened_at: 0,
            asked_at: None,
            ask_due: u64::MAX,
            asks: 1,
            try_later: 0,
            data: None,
            said_plane: false,
            readiness: false,
            grant: false,
            away: false,
            platform: Platform::Macos,
        }
    }

    /// Says the host runs on `platform` from the next `hello` on: a Mac's, unless told otherwise.
    pub const fn speak_as(&mut self, platform: Platform) {
        self.platform = platform;
    }

    /// Says this host serves the data plane: `streams` tells the channels it holds, at each `host_hello`, and none while the plane is not there yet.
    pub fn set_data(&mut self, streams: DataStreams) {
        self.data = Some(streams);
    }

    /// Whether the data plane may send now: the server took the host's `host_hello`, which said it serves one. Only on a connection whose `hello`
    /// said `data_plane`, which a PC's never does, as a server takes the plane's frames from no other.
    pub fn data_open(&self) -> bool {
        self.is_open() && self.said_plane && self.data.as_ref().is_some_and(|streams| streams().is_some())
    }

    /// A binary message the server sent on `attempt`. It is never a frame: the data plane takes it as a part of a file the server hands the host, or drops it.
    pub fn binary(&mut self, attempt: u64, bytes: Vec<u8>) -> Vec<Action> {
        if attempt != self.attempt || !self.is_connected() {
            return Vec::new();
        }
        self.awaiting_pong = false;
        self.data_in(DataIn::Part(Part(bytes)))
    }

    fn data_in(&self, frame: DataIn) -> Vec<Action> {
        if self.data_open() { vec![Action::Data(frame)] } else { Vec::new() }
    }

    /// Gives the connection the outbox of session digests (rule 118): what waits in it is sent whenever the server takes it, and the server's
    /// answers are given back to it.
    pub fn set_handover(&mut self, outbox: Arc<Handover>, now: u64) -> Vec<Action> {
        if let Some(identity) = &self.identity {
            outbox.bind(identity.host_id());
        }
        outbox.set_journal(self.journal, now);
        self.handover = Some(outbox);
        self.units(now)
    }

    // Moves to `phase`. A connection that is gone has heard nothing of the person's switch: the next one starts from none.
    fn enter(&mut self, phase: Phase) {
        if !matches!(phase, Phase::HostHello { .. } | Phase::Open { .. }) {
            self.hear_journal(None, 0);
        }
        self.phase = phase;
    }

    // The person's Remote journal switch as this connection has heard it, given to the outbox.
    fn hear_journal(&mut self, journal: Option<bool>, now: u64) {
        self.journal = journal;
        if let Some(outbox) = &self.handover {
            outbox.set_journal(journal, now);
        }
    }

    /// Whether `host_unit` goes to this server: it took `host_hello`, takes `host_code` and speaks the minor that takes a handover
    /// ([`HOST_UNIT_MINOR`], client protocol rule 1076). A digest the server cannot take waits in the outbox.
    fn takes_units(&self) -> bool {
        self.is_open() && self.takes_code() && self.minor >= HOST_UNIT_MINOR
    }

    /// The digests due at `now` sent, and the next look set (every [`UNITS_EVERY_MS`]); none while the server cannot take them.
    fn units(&mut self, now: u64) -> Vec<Action> {
        self.units_due = now.saturating_add(UNITS_EVERY_MS);
        let Some(outbox) = self.handover.clone().filter(|_| self.takes_units()) else { return Vec::new() };
        outbox.due(now).into_iter().filter_map(|unit| self.send(&FromHost::Unit(unit))).collect()
    }

    /// Where to connect, from the device and head the window named, `named` their version, which grows as either changes. A route that
    /// changes closes the socket it has and connects where it says now; a newer version lets a host held back try again (rules 89 and 92).
    pub fn route(&mut self, route: Route, named: u64, now: u64) -> Vec<Action> {
        let newer = named > self.named;
        if newer {
            self.named = named;
            self.relay_refused = false;
        }
        let held_back = matches!(self.phase, Phase::Elsewhere | Phase::Held);
        if route == self.route && !(newer && held_back) {
            return Vec::new();
        }
        self.route = route;
        match self.phase {
            Phase::NotLinked | Phase::Outdated => Vec::new(),
            Phase::Connecting { .. } | Phase::Hello { .. } | Phase::HostHello { .. } | Phase::Open { .. } => {
                let close = Action::Close { attempt: self.attempt, code: CLOSE_NORMAL };
                self.failures = 0;
                self.enter(Phase::Waiting { until: now });
                let mut actions = vec![close];
                actions.extend(self.try_connect(now));
                actions
            }
            Phase::Waiting { .. } | Phase::Elsewhere | Phase::Held | Phase::Moved => {
                self.failures = 0;
                self.enter(Phase::Waiting { until: now });
                self.try_connect(now)
            }
        }
    }

    /// What makes the proof of each `host_hello` from here on (rule 972): the device this host runs on, as it is named now.
    pub fn sign_with(&mut self, signer: Arc<dyn Sign>) {
        self.signer = Some(signer);
    }

    // Whether the link was made under another device than the one the signer names now. A link that records none, or a signer that names
    // none, differ from nothing: those connect as they always did.
    fn moved_off(&self) -> bool {
        let made = self.identity.as_ref().and_then(Identity::device);
        let named = self.signer.as_ref().and_then(|signer| signer.device());
        matches!((made, named), (Some(made), Some(named)) if made != named)
    }

    /// Whether the `host_hello` this host would say now is the one it says after the page named its device: the link records no device, or the
    /// signer names it. Where proofs are required a hello without one is closed 1008, and two such closes forget the link, so a token the core
    /// got on its own is offered only when this holds.
    pub fn would_prove(&self) -> bool {
        let made = self.identity.as_ref().and_then(Identity::device);
        made.is_none() || self.signer.as_ref().and_then(|signer| signer.device()) == made
    }

    /// Looks again at a link held for a device change, after the signer's device may have changed: it connects once the window names the
    /// link's own device again. Nothing else changes.
    pub fn reconsider(&mut self, now: u64) -> Vec<Action> {
        if self.phase != Phase::Moved || self.moved_off() {
            return Vec::new();
        }
        self.failures = 0;
        self.enter(Phase::Waiting { until: now });
        self.try_connect(now)
    }

    /// The link is replaced by `identity`, made under the device the window names now for the same account (`hands_relink`): the server
    /// hears `host_leave` for the old host when it takes this host's frames, the old connection closes, and the new identity connects at once
    /// with the refusals counted for the old one forgotten.
    pub fn relink(&mut self, identity: Identity, now: u64) -> Vec<Action> {
        let mut actions = self.leave();
        actions.extend(self.link(identity, now));
        actions
    }

    /// The device a link made before the device was recorded learned from a `host_hello` the server took, once: the link keeps it.
    pub fn take_device(&mut self) -> Option<[u8; 16]> {
        self.learned.take()
    }

    pub const fn state(&self) -> State {
        match self.phase {
            Phase::NotLinked => State::NotLinked,
            Phase::Outdated => State::Outdated,
            Phase::Waiting { .. } => State::Offline,
            Phase::Connecting { .. } | Phase::Hello { .. } => State::Connecting,
            Phase::HostHello { .. } | Phase::Open { .. } => State::Online,
            Phase::Elsewhere => State::Elsewhere,
            Phase::Held | Phase::Moved => State::Offline,
        }
    }

    /// Whether the host waits for the page to hand it a fresh token: never for the runtime on this Mac, which takes none.
    pub const fn wants_token(&self) -> bool {
        self.wants_token && !matches!(self.route, Route::Local)
    }

    /// Connects as `identity`, once the person linked the device. Only a connection that isn't linked takes one.
    pub fn link(&mut self, identity: Identity, now: u64) -> Vec<Action> {
        if self.phase != Phase::NotLinked {
            return Vec::new();
        }
        if let Some(outbox) = &self.handover {
            outbox.bind(identity.host_id());
        }
        self.identity = Some(identity);
        self.failures = 0;
        self.refusals = 0;
        self.enter(Phase::Waiting { until: now });
        self.try_connect(now)
    }

    /// A token the link checked. Waiting for one, the host connects with it at once.
    pub fn token(&mut self, token: EdgeToken, now: u64) -> Vec<Action> {
        if self.identity.is_none() {
            return Vec::new();
        }
        self.token = Some(token);
        self.wants_token = false;
        if let Some(asked) = self.asked_at.take() {
            log::event("hands.link.token", &[("ms", now.saturating_sub(asked))]);
        }
        match self.phase {
            Phase::Waiting { until } if now >= until => self.try_connect(now),
            _ => Vec::new(),
        }
    }

    /// The socket of `attempt` opened: the host says `hello`.
    pub fn opened(&mut self, attempt: u64, now: u64) -> Vec<Action> {
        if attempt == self.attempt && self.is_connected() {
            return Vec::new();
        }
        if attempt != self.attempt || !matches!(self.phase, Phase::Connecting { .. }) {
            // A socket the connection stopped waiting for: closed, so none is left open beside the current one.
            return vec![Action::Close { attempt, code: CLOSE_NORMAL }];
        }
        self.enter(Phase::Hello { since: now });
        self.opened_at = now;
        log::event("hands.link.open", &[("attempt", attempt)]);
        self.next_ping = now.saturating_add(PING_EVERY_MS);
        self.awaiting_pong = false;
        // The wording and the fields go together: a server refuses a `host_hello` with `data` or `streams` from a `hello` that did not say `data_plane`.
        let plane = self.data.as_ref().is_some_and(|streams| streams().is_some());
        let caps = caps_of(self.platform, plane);
        self.said_plane = caps.as_ref().is_some_and(|caps| caps.iter().any(|cap| cap == DATA_PLANE_CAP));
        let hello = FromHost::Hello(Hello { minor: HELLO_MINOR, after_seq: 0, client: Some(String::from(app_of(self.platform))), caps });
        self.send(&hello).into_iter().collect()
    }

    /// The socket of `attempt` didn't open.
    pub fn failed(&mut self, attempt: u64, failure: Failure, now: u64) -> Vec<Action> {
        if attempt != self.attempt || !matches!(self.phase, Phase::Connecting { .. }) {
            return Vec::new();
        }
        if failure == Failure::Refused {
            self.token = None;
        }
        log::event_words("hands.link.failed", &[("kind", failure.word())], &[("attempt", attempt), ("failures", u64::from(self.failures) + 1)]);
        self.back_off(now);
        Vec::new()
    }

    /// A message on the socket of `attempt`. A frame the host refuses is dropped, with no answer (rule 14).
    pub fn received(&mut self, attempt: u64, message: Message<'_>, now: u64) -> Vec<Action> {
        if attempt != self.attempt || !self.is_connected() {
            return Vec::new();
        }
        self.awaiting_pong = false;
        let frame = match ToHost::decode(message) {
            Ok(frame) => frame,
            Err(ErrorCode::UnsupportedVersion) => return self.outdated(),
            // Before the welcome the server sends only it, an error or a pong: a frame the host can't read is a welcome it can't read (rule 14).
            Err(_) if matches!(self.phase, Phase::Hello { .. }) => return self.give_up_with(CLOSE_PROTOCOL, now),
            Err(_) => return Vec::new(),
        };
        match frame {
            ToHost::Pong => Vec::new(),
            ToHost::Error(error) if error.code == ErrorCode::UnsupportedVersion => self.outdated(),
            // The relay of a Sylo that lives on a computer takes no host (client protocol, rule 957): nothing is tried again but for a newer head.
            ToHost::Error(error) if error.code == ErrorCode::HomeUpdateNeeded && self.route == Route::Edge => {
                self.relay_refused = true;
                let close = Action::Close { attempt: self.attempt, code: CLOSE_NORMAL };
                self.enter(Phase::Elsewhere);
                vec![close]
            }
            // The server closes the connection after an error that needs it; the host learns of it there. A refusal of a frame this host sent is
            // logged (its code only), so a frame the server will not take never goes unseen.
            ToHost::Error(error) => {
                log::event("hands.link.error", &[("code", error_code_number(error.code))]);
                Vec::new()
            }
            ToHost::Welcome(welcome) => self.welcomed(&welcome, now),
            ToHost::Call(call) => self.called(call, now),
            // A cancel or a pause only takes away, so the host takes one in any phase. Either comes only once the server took host_hello.
            ToHost::Cancel(cancel) => {
                self.settle();
                if self.pending.contains(&cancel.call_id) { vec![Action::Cancel { call_id: cancel.call_id, reason: cancel.reason }] } else { Vec::new() }
            }
            ToHost::Pause => {
                self.settle();
                vec![Action::Pause]
            }
            // The server's answer to a digest: it is the outbox's to keep or drop. A `taken` may leave more of the same session to send, so it
            // is looked at again at once.
            ToHost::UnitResult(result) => {
                if let Some(outbox) = &self.handover {
                    outbox.answered(&result.unit, result.outcome, now);
                }
                self.units(now)
            }
            // The person's switch, sent after the server took host_hello and whenever it changes. A server that does not speak minor 257, or a
            // host that does not list `code_run`, has none to tell: nothing is taken from it, so nothing is ever sent for it.
            ToHost::Journal(frame) => {
                self.settle();
                if self.takes_units() {
                    self.hear_journal(Some(frame.on), now);
                }
                self.units(now)
            }
            // The person's Remote grant, sent after the server took host_hello and whenever it changes. Only a connection whose welcome named the
            // capability is taken one on; the host checks it in the crypto core before anything follows from it.
            ToHost::Grant(frame) => {
                self.settle();
                if self.grant { vec![Action::Grant { grant: frame.grant }] } else { Vec::new() }
            }
            // The data plane is the stream's (`code::stream::streams`): the connection only hands the frame on.
            // Only a host that advertised the plane is opened a channel, and only once the server took its host_hello.
            ToHost::DataOpen(frame) => self.data_in(DataIn::Open(Box::new(frame))),
            ToHost::DataCredit(frame) => self.data_in(DataIn::Credit(frame)),
            ToHost::DataClose(frame) => self.data_in(DataIn::Close(frame)),
        }
    }

    /// The socket of `attempt` closed with `code` (1006 when no close frame came).
    pub fn closed(&mut self, attempt: u64, code: u16, now: u64) -> Vec<Action> {
        if attempt != self.attempt {
            return Vec::new();
        }
        let open_ms = match self.phase {
            Phase::Hello { .. } | Phase::HostHello { .. } | Phase::Open { .. } => now.saturating_sub(self.opened_at),
            _ => 0,
        };
        log::event("hands.link.closed", &[("code", u64::from(code)), ("open_ms", open_ms), ("phase", self.phase.number())]);
        match self.phase {
            // Refused in answer to its host_hello: unlinked from another device, a secret that isn't this host's, or a ninth host. It isn't
            // linked, and reconnecting would only be refused again (rule 78).
            // The runtime on this Mac refuses only a proof that isn't the home device's (rule 90): the link stays, and nothing is tried until
            // the device or the head the window names changes (rule 92).
            Phase::HostHello { since } if code == CLOSE_POLICY && now < since.saturating_add(REFUSAL_WITHIN_MS) && self.route == Route::Local => {
                self.enter(Phase::Held);
                Vec::new()
            }
            Phase::HostHello { since } if code == CLOSE_POLICY && now < since.saturating_add(REFUSAL_WITHIN_MS) => self.refused(now),
            Phase::Connecting { .. } | Phase::Hello { .. } | Phase::HostHello { .. } | Phase::Open { .. } => {
                // A policy close that isn't the refusal of this host (an expired session, a rate limit) leaves the token it was made with no good:
                // the next connection asks the page for a fresh one rather than offering the same again.
                if code == CLOSE_POLICY {
                    self.token = None;
                }
                self.back_off_after(code, now);
                Vec::new()
            }
            Phase::NotLinked | Phase::Outdated | Phase::Waiting { .. } | Phase::Elsewhere | Phase::Held | Phase::Moved => Vec::new(),
        }
    }

    /// Runs what is due at `now`: reconnecting, pings, the status heartbeat, and forgetting results kept long enough.
    pub fn tick(&mut self, now: u64) -> Vec<Action> {
        self.expire(now);
        match self.phase {
            Phase::Waiting { .. } if self.wants_token && now >= self.ask_due => return self.ask_again(now),
            Phase::Waiting { until } if now >= until && !self.wants_token => return self.try_connect(now),
            Phase::Connecting { since } if now >= since.saturating_add(OPEN_WITHIN_MS) => return self.give_up(now),
            Phase::Hello { since } if now >= since.saturating_add(WELCOME_WITHIN_MS) => return self.give_up(now),
            Phase::HostHello { since } if now >= since.saturating_add(REFUSAL_WITHIN_MS) => self.settle(),
            _ => {}
        }
        if !self.is_connected() {
            return Vec::new();
        }
        let mut actions = Vec::new();
        if now >= self.next_ping {
            if self.awaiting_pong {
                // Nothing heard for a whole interval after a ping: the connection dropped without a close.
                return self.give_up(now);
            }
            actions.push(Action::Send { attempt: self.attempt, text: String::from(PING) });
            self.awaiting_pong = true;
            self.next_ping = now.saturating_add(PING_EVERY_MS);
        }
        if self.is_open() && now >= self.status_due {
            actions.extend(self.send_status(now));
        }
        if self.handover.is_some() && now >= self.units_due {
            actions.extend(self.units(now));
        }
        actions
    }

    /// Something changed in the world that a connection can't tell by itself: the Mac woke, or its network did. Whatever wait is running ends and
    /// the host connects now with the waits starting over, a connection still opening or waiting for its welcome is dropped for a new one, and an
    /// open one is probed with a ping and dropped when no answer comes in `PROBE_WITHIN_MS`. A host waiting to confirm a refusal keeps waiting.
    pub fn nudge(&mut self, now: u64) -> Vec<Action> {
        match self.phase {
            Phase::Waiting { .. } if self.refusals == 0 => {
                self.failures = 0;
                self.enter(Phase::Waiting { until: now });
                self.try_connect(now)
            }
            // (an attempt begun this very moment is the new one already: it began after what changed)
            Phase::Connecting { since } | Phase::Hello { since } if since < now => {
                self.failures = 0;
                self.give_up(now)
            }
            Phase::HostHello { .. } | Phase::Open { .. } if !self.awaiting_pong => {
                self.awaiting_pong = true;
                self.next_ping = now.saturating_add(PROBE_WITHIN_MS);
                vec![Action::Send { attempt: self.attempt, text: String::from(PING) }]
            }
            _ => Vec::new(),
        }
    }

    /// When `tick` next has something to do, if ever.
    pub fn next_tick(&self) -> Option<u64> {
        let phase = match self.phase {
            Phase::Waiting { until } => Some(if self.wants_token { self.ask_due } else { until }),
            Phase::Connecting { since } => Some(since.saturating_add(OPEN_WITHIN_MS)),
            Phase::Hello { since } => Some(since.saturating_add(WELCOME_WITHIN_MS).min(self.next_ping)),
            Phase::HostHello { since } => Some(since.saturating_add(REFUSAL_WITHIN_MS).min(self.next_ping).min(self.status_due)),
            Phase::Open { .. } => Some(self.next_ping.min(self.status_due).min(if self.handover.is_some() { self.units_due } else { u64::MAX })),
            Phase::NotLinked | Phase::Outdated | Phase::Elsewhere | Phase::Held | Phase::Moved => None,
        };
        let kept = self.kept.values().map(|kept| kept.answered_at.saturating_add(KEEP_RESULTS_MS)).min();
        phase.into_iter().chain(kept).min()
    }

    /// The queue's result for a call this connection handed it. It is kept, and sent now if the server takes frames, or after the next
    /// `host_hello` if not. A result the server would refuse never leaves: the call answers `failed` instead.
    pub fn answer(&mut self, result: HostResult, now: u64) -> Vec<Action> {
        let call_id = result.call_id.clone();
        if !self.pending.remove(&call_id) {
            return Vec::new();
        }
        self.asking.remove(&call_id);
        let failed = || FromHost::Result(HostResult::ended(&call_id, Outcome::Failed, Code::Failed.name(), None)).encode();
        let Ok(text) = FromHost::Result(result).encode().or_else(|_| failed()) else {
            return Vec::new();
        };
        let open = self.is_open();
        if self.parts.remove(&call_id) {
            self.kept_parts.push_back(call_id.clone());
            while self.kept_parts.len() > MAX_KEPT_PARTS {
                if let Some(oldest) = self.kept_parts.pop_front() {
                    self.kept.remove(&oldest);
                }
            }
        }
        self.kept.insert(call_id, Kept { text: text.clone(), answered_at: now, sent_on: open.then_some(self.attempt) });
        if open { vec![Action::Send { attempt: self.attempt, text }] } else { Vec::new() }
    }

    /// An Ask for a call opened or closed (rule 83). One still open is told again after the next `host_hello`.
    pub fn ask(&mut self, call_id: &str, event: AskEvent) -> Vec<Action> {
        if !self.pending.contains(call_id) {
            return Vec::new();
        }
        match event {
            AskEvent::Asking => self.asking.insert(String::from(call_id)),
            AskEvent::Answered => self.asking.remove(call_id),
        };
        if !self.is_open() {
            return Vec::new();
        }
        self.send(&FromHost::Event(HostEvent { call_id: String::from(call_id), event })).into_iter().collect()
    }

    /// Whether `host_code` goes to this server: it speaks minor 85 or more ([`CODE_MINOR`]) and this host lists `code_run` (rule 845).
    fn takes_code(&self) -> bool {
        self.minor >= CODE_MINOR && self.status.ops.iter().any(|op| op == "code_run")
    }

    /// Whether a `sylo` call of a run's model can reach the server now: the connection is open, the server speaks the minor that takes the event
    /// `command` ([`CODE_COMMAND_MINOR`]) and this host lists `code_command_result`, the op the server answers with.
    pub fn takes_commands(&self) -> bool {
        self.is_open() && self.takes_code() && self.minor >= CODE_COMMAND_MINOR && self.status.ops.iter().any(|op| op == "code_command_result")
    }

    /// A report as the server this connection is with can read it (rules 882 to 884): below minor 91 it has no `seq`, and a `result` is not told
    /// at all; below minor 210 neither is a `command` or its end. `None` for a report that is not told.
    fn fitted(&self, mut report: HostCode) -> Option<HostCode> {
        if matches!(report.event, CodeReport::Command | CodeReport::CommandOver) && self.minor < CODE_COMMAND_MINOR {
            return None;
        }
        if self.minor < CODE_REPORT_MINOR {
            if report.event == CodeReport::Result {
                return None;
            }
            report.seq = None;
        }
        Some(report)
    }

    /// A coding run's or session's report (`host_code`). It is sent at once when the server took `host_hello` and takes `host_code`
    /// ([`Self::takes_code`]), and otherwise only held: the latest state of each run that changed meanwhile, once, and every request still open
    /// are told after the next `host_hello`, and nothing older. A report the server would refuse is dropped.
    pub fn code(&mut self, report: HostCode) -> Vec<Action> {
        if FromHost::Code(report.clone()).encode().is_err() {
            return Vec::new();
        }
        let live = self.is_open() && self.takes_code();
        let subject = report.run.as_deref().map(|run| format!("run {run}")).or_else(|| report.session.as_deref().map(|session| format!("session {session}")));
        match (report.event, subject, report.request.clone()) {
            // A `sylo` call of the run's model (rule 112): held while open, told at once to a server that takes it, and told again after a
            // reconnect with its number. Its end is told to a server that is there, and forgotten otherwise: a call nobody was told of needs none.
            (CodeReport::Command, ..) => {
                let Some(call) = report.call.clone() else { return Vec::new() };
                if self.code_commands.len() >= MAX_CODE_COMMANDS && !self.code_commands.contains_key(&call) {
                    return Vec::new();
                }
                self.code_commands.insert(call, report.clone());
                return if live { self.fitted(report).and_then(|report| self.send(&FromHost::Code(report))).into_iter().collect() } else { Vec::new() };
            }
            (CodeReport::CommandOver, ..) => {
                if let Some(call) = &report.call {
                    self.code_commands.remove(call);
                }
                return if live { self.fitted(report).and_then(|report| self.send(&FromHost::Code(report))).into_iter().collect() } else { Vec::new() };
            }
            (CodeReport::Result, Some(subject), _) => {
                // The outcome of a run that ended: told at once to a server that reads it, held for the next `host_hello` when it could not
                // be, and not at all to one that cannot (rule 884).
                if live {
                    return self.fitted(report).and_then(|report| self.send(&FromHost::Code(report))).into_iter().collect();
                }
                if self.is_open() && self.minor < CODE_REPORT_MINOR {
                    return Vec::new();
                }
                self.code_results.retain(|(held, _)| *held != subject);
                if self.code_results.len() >= MAX_CODE_STATES {
                    self.code_results.remove(0);
                }
                self.code_results.push((subject, report));
                return Vec::new();
            }
            (CodeReport::Request, _, Some(request)) => {
                if self.code_requests.len() < MAX_CODE_REQUESTS || self.code_requests.contains_key(&request) {
                    self.code_requests.insert(request, report.clone());
                }
            }
            (CodeReport::Settled, _, Some(request)) => {
                self.code_requests.remove(&request);
            }
            (CodeReport::State, Some(subject), _) => {
                self.code_states.retain(|(held, _)| *held != subject);
                // A state that goes out now is told: only what changed while the server could not hear is held for the next host_hello.
                if live {
                    return self.fitted(report).and_then(|report| self.send(&FromHost::Code(report))).into_iter().collect();
                }
                if self.code_states.len() >= MAX_CODE_STATES {
                    // The oldest report of a run that ended goes first, else the oldest.
                    let at = self.code_states.iter().position(|(_, held)| held.state == Some(CodeState::Ended)).unwrap_or(0);
                    self.code_states.remove(at);
                }
                self.code_states.push((subject, report.clone()));
            }
            _ => {}
        }
        if live { self.fitted(report).and_then(|report| self.send(&FromHost::Code(report))).into_iter().collect() } else { Vec::new() }
    }

    /// The host's state, ops or label changed: the server hears it at once, or in the next `host_hello`.
    pub fn set_status(&mut self, status: Status, now: u64) -> Vec<Action> {
        if status == self.status {
            return Vec::new();
        }
        self.status = status;
        if self.is_open() { self.send_status(now) } else { Vec::new() }
    }

    /// The person unlinked the device. The server hears `host_leave` when it takes the host's frames; the connection closes, stops its calls
    /// and forgets its identity and results. Only a new link connects again.
    pub fn leave(&mut self) -> Vec<Action> {
        if self.identity.is_none() {
            // Nothing is linked, but what an earlier link kept for its Sylo is not left behind.
            if let Some(outbox) = &self.handover {
                outbox.clear();
            }
            return Vec::new();
        }
        let mut actions = Vec::new();
        if self.is_open() {
            actions.extend(self.send(&FromHost::Leave));
        }
        if self.is_connected() || matches!(self.phase, Phase::Connecting { .. }) {
            actions.push(Action::Close { attempt: self.attempt, code: CLOSE_NORMAL });
        }
        actions.extend(self.forget());
        self.enter(Phase::NotLinked);
        actions
    }

    fn is_connected(&self) -> bool {
        matches!(self.phase, Phase::Hello { .. } | Phase::HostHello { .. } | Phase::Open { .. })
    }

    // The server takes the host's frames once it took host_hello, which it doesn't acknowledge.
    fn is_open(&self) -> bool {
        matches!(self.phase, Phase::HostHello { .. } | Phase::Open { .. })
    }

    fn ask_again(&mut self, now: u64) -> Vec<Action> {
        self.asks = self.asks.saturating_add(1);
        self.ask_due = now.saturating_add(ASK_AGAIN_MS);
        let waited = self.asked_at.map_or(0, |asked| now.saturating_sub(asked));
        log::event("hands.link.token_unanswered", &[("ms", waited), ("asks", u64::from(self.asks))]);
        vec![Action::WantToken]
    }

    fn try_connect(&mut self, now: u64) -> Vec<Action> {
        if self.identity.is_none() {
            self.enter(Phase::NotLinked);
            return Vec::new();
        }
        // Whatever the route: a host that proves itself proves as the device it is named under, which a link made under another can't.
        if self.moved_off() && matches!(self.route, Route::Edge | Route::Local) && !self.relay_refused {
            self.wants_token = false;
            self.enter(Phase::Moved);
            return Vec::new();
        }
        match self.route {
            Route::Nowhere => {
                self.enter(Phase::Elsewhere);
                return Vec::new();
            }
            Route::Edge if self.relay_refused => {
                self.enter(Phase::Elsewhere);
                return Vec::new();
            }
            // The runtime on this Mac takes no token: its door's secret is read for each attempt, and nothing goes to the edge meanwhile.
            Route::Local => {
                self.wants_token = false;
                self.attempt += 1;
                self.enter(Phase::Connecting { since: now });
                return vec![Action::OpenLocal { attempt: self.attempt }];
            }
            Route::Edge => {}
        }
        let fresh = self.token.as_ref().filter(|token| now.saturating_add(TOKEN_MARGIN_MS) < token.expires_at()).map(|token| String::from(token.text()));
        let Some(token) = fresh else {
            self.token = None;
            if self.wants_token {
                return Vec::new();
            }
            self.wants_token = true;
            self.asked_at = Some(now);
            self.ask_due = now.saturating_add(ASK_AGAIN_MS);
            self.asks = 1;
            log::event("hands.link.token_asked", &[("failures", u64::from(self.failures))]);
            return vec![Action::WantToken];
        };
        self.attempt += 1;
        self.enter(Phase::Connecting { since: now });
        vec![Action::Open { attempt: self.attempt, token }]
    }

    fn welcomed(&mut self, welcome: &Welcome, now: u64) -> Vec<Action> {
        if !matches!(self.phase, Phase::Hello { .. }) {
            return Vec::new();
        }
        // A host's welcome speaks the lower of the minor it asked for and the server's, with no transcript, and from minor 121 the activation
        // key a proof names (rules 76 and 972). One the host can't take, it closes and reconnects after (rule 14).
        let keyed = welcome.activation_key.is_some();
        if !(MINOR..=HELLO_MINOR).contains(&welcome.minor) || welcome.latest_seq != 0 || (keyed && welcome.minor < PROOF_MINOR) {
            return self.give_up_with(CLOSE_PROTOCOL, now);
        }
        // The device may have changed since the socket was opened: the proof would be another device's, so the socket closes unused.
        if self.moved_off() {
            let close = Action::Close { attempt: self.attempt, code: CLOSE_NORMAL };
            self.wants_token = false;
            self.enter(Phase::Moved);
            return vec![close];
        }
        let Some(identity) = &self.identity else {
            return Vec::new();
        };
        log::event("hands.link.welcomed", &[("ms", now.saturating_sub(self.opened_at))]);
        // Made fresh for this connection's activation and never kept (crypto objects rule 239); a host with no device to sign as says none.
        let activation = welcome.activation_key.as_deref().and_then(|key| super::b64u::decode(key).ok());
        let before = self.signer.as_ref().and_then(|signer| signer.device());
        let proof = activation
            .zip(self.signer.as_ref())
            .and_then(|(activation, signer)| signer.proof(identity.host_id(), &activation, now))
            .map(|proof| super::b64u::encode(&proof));
        // Which device made the proof, when it is certain: the same device was named before and after it was made.
        let after = self.signer.as_ref().and_then(|signer| signer.device());
        self.proved_by = proof.as_ref().and(before).filter(|device| Some(*device) == after);
        let advertised = self.data.as_ref().filter(|_| self.said_plane).and_then(|streams| streams());
        let hello = FromHost::HostHello(HostHello {
            host_id: String::from(identity.host_id()),
            secret: String::from(identity.secret()),
            platform: self.platform,
            label: String::from(self.status.label.as_str()),
            app: String::from(app_of(self.platform)),
            ops: self.status.ops.clone(),
            state: self.status.state,
            // Only to a server that reads it: an older one refuses a member it doesn't know (rule 826).
            machine: identity.machine().filter(|_| welcome.minor >= MACHINE_MINOR).map(String::from),
            proof,
            data: advertised.as_ref().map(|_| DataAd { v: 1, kinds: ["session", "page", "blob", "list", "attach_put"].map(String::from).to_vec() }),
            streams: advertised.filter(|streams| !streams.is_empty()),
        });
        let Some(sent) = self.send(&hello) else {
            return self.give_up_with(CLOSE_NORMAL, now);
        };
        self.enter(Phase::HostHello { since: now });
        // A new connection has heard nothing of the person's switch yet.
        self.hear_journal(None, now);
        self.minor = welcome.minor;
        self.readiness = welcome.caps.as_ref().is_some_and(|caps| caps.iter().any(|cap| cap == READINESS_CAP));
        self.grant = welcome.caps.as_ref().is_some_and(|caps| caps.iter().any(|cap| cap == REMOTE_GRANT_CAP));
        self.away = false;
        self.status_due = now.saturating_add(STATUS_EVERY_MS);
        let mut actions = vec![sent];
        // The host_hello has no place for how Remote stands, so a server that takes it hears it right after.
        if self.readiness && self.status.remote.is_some() {
            actions.extend(self.send_status(now));
        }
        // What went out on a connection that dropped since, or never went out, goes now, after the host_hello (rule 81).
        let attempt = self.attempt;
        for kept in self.kept.values_mut().filter(|kept| kept.sent_on != Some(attempt)) {
            kept.sent_on = Some(attempt);
            actions.push(Action::Send { attempt, text: kept.text.clone() });
        }
        let asking: Vec<String> = self.asking.iter().cloned().collect();
        for call_id in asking {
            actions.extend(self.send(&FromHost::Event(HostEvent { call_id, event: AskEvent::Asking })));
        }
        // The state of each coding run and session that changed meanwhile, then every request still open, to a server that takes them.
        if self.takes_code() {
            // Told once: a state the server was sent is not told again at the next reconnect, while a request still open is.
            let states = std::mem::take(&mut self.code_states);
            let results = std::mem::take(&mut self.code_results);
            let held: Vec<HostCode> = states
                .into_iter()
                .chain(results)
                .map(|(_, report)| report)
                .chain(self.code_requests.values().cloned())
                .chain(self.code_commands.values().cloned())
                .collect();
            let told: Vec<HostCode> = held.into_iter().filter_map(|report| self.fitted(report)).collect();
            for report in told {
                actions.extend(self.send(&FromHost::Code(report)));
            }
        }
        // Every digest still waiting is sent again now, after the host_hello (rule 118).
        if let Some(outbox) = &self.handover {
            outbox.opened();
        }
        actions.extend(self.units(now));
        actions
    }

    fn called(&mut self, call: HostCall, now: u64) -> Vec<Action> {
        if !self.is_open() {
            return Vec::new();
        }
        self.settle();
        self.expire(now);
        if let Some(kept) = self.kept.get_mut(&call.call_id) {
            kept.sent_on = Some(self.attempt);
            return vec![Action::Send { attempt: self.attempt, text: kept.text.clone() }];
        }
        // A call already running or waiting gets its one result when it ends.
        if self.pending.contains(&call.call_id) {
            return Vec::new();
        }
        // Holding all it may, the host refuses a new call rather than forget a kept result, which could let a call run twice.
        if self.pending.len() + self.kept.len() - self.kept_parts.len() >= MAX_HELD {
            let refused = HostResult::ended(&call.call_id, Outcome::Refused, Code::RateLimited.name(), None);
            return self.send(&FromHost::Result(refused)).into_iter().collect();
        }
        self.pending.insert(call.call_id.clone());
        if matches!(call.op.as_str(), "files_read_bytes" | "code_file_read" | "code_session_picture") {
            self.parts.insert(call.call_id.clone());
        }
        vec![Action::Call { call, read_at: now }]
    }

    // Forgets the results kept for their 10 minutes.
    fn expire(&mut self, now: u64) {
        self.kept.retain(|_, kept| now < kept.answered_at.saturating_add(KEEP_RESULTS_MS));
        let kept = &self.kept;
        self.kept_parts.retain(|call_id| kept.contains_key(call_id));
    }

    // A frame the server sends only once it took host_hello shows it did: a later 1008 is no refusal of this host.
    fn settle(&mut self) {
        if let Phase::HostHello { since } = self.phase {
            self.enter(Phase::Open { since });
            self.refusals = 0;
            self.try_later = 0;
            // The server took a proof by a device for a link that records none: the link was made under it (the server pins a link to the
            // device that first proved it, and takes no other's).
            if let (Some(device), Some(identity)) = (self.proved_by.take(), self.identity.as_mut())
                && identity.device().is_none()
            {
                *identity = identity.clone().with_device(Some(device));
                self.learned = Some(device);
            }
        }
    }

    fn send_status(&mut self, now: u64) -> Vec<Action> {
        self.status_due = now.saturating_add(STATUS_EVERY_MS);
        let remote = self.status.remote.filter(|_| self.readiness).map(|remote| RemoteStatus { state: remote.word, until: remote.until_iso() });
        let away = (self.readiness && self.away).then_some(Away::Asleep);
        let status =
            HostStatus { state: self.status.state, ops: Some(self.status.ops.clone()), label: Some(String::from(self.status.label.as_str())), remote, away };
        self.send(&FromHost::Status(status)).into_iter().collect()
    }

    /// The Mac is about to sleep: the one frame that says so, to a server that takes it, and nothing otherwise. The caller sends it and only then closes
    /// the link, so the server lists the computer as asleep and not as gone.
    pub fn going_to_sleep(&mut self, now: u64) -> Option<Action> {
        if !self.is_open() || !self.readiness {
            return None;
        }
        self.away = true;
        let sent = self.send_status(now).into_iter().next();
        self.away = false;
        sent
    }

    fn send(&self, frame: &FromHost) -> Option<Action> {
        frame.encode().ok().map(|text| Action::Send { attempt: self.attempt, text })
    }

    fn give_up(&mut self, now: u64) -> Vec<Action> {
        self.give_up_with(CLOSE_NORMAL, now)
    }

    fn give_up_with(&mut self, code: u16, now: u64) -> Vec<Action> {
        let close = Action::Close { attempt: self.attempt, code };
        self.back_off(now);
        vec![close]
    }

    // The wait after a close with `code`. A server restart closes a connection that had stood, and the server is back within moments, so the
    // retry is at once; 1013 means it is up but cannot take the host yet, so it is asked again at a flat short wait.
    fn back_off_after(&mut self, code: u16, now: u64) {
        let stood = matches!(self.phase, Phase::HostHello { since } | Phase::Open { since } if now >= since.saturating_add(REFUSAL_WITHIN_MS));
        if code == CLOSE_TRY_LATER && self.try_later < TRY_LATER_TRIES {
            self.try_later += 1;
            let delay = TRY_LATER_MS - TRY_LATER_SPREAD_MS + self.random() % (2 * TRY_LATER_SPREAD_MS + 1);
            self.enter(Phase::Waiting { until: now.saturating_add(delay) });
        } else if stood && matches!(code, CLOSE_GOING_AWAY | CLOSE_NO_STATUS | CLOSE_ABNORMAL | CLOSE_RESTART) {
            self.failures = 0;
            let delay = 1 + self.random() % RESTART_RETRY_MS;
            self.enter(Phase::Waiting { until: now.saturating_add(delay) });
        } else {
            self.back_off(now);
        }
    }

    fn back_off(&mut self, now: u64) {
        // A connection still up when the refusal window ended worked, and the waits start over. One dropped sooner didn't, whatever came
        // on it: a server that takes a host and drops it at once would otherwise be tried again twice a second for good.
        if let Phase::HostHello { since } | Phase::Open { since } = self.phase
            && now >= since.saturating_add(REFUSAL_WITHIN_MS)
        {
            self.failures = 0;
        }
        let delay = self.retry_delay();
        self.failures = self.failures.saturating_add(1);
        self.enter(Phase::Waiting { until: now.saturating_add(delay) });
    }

    // From 0.5 seconds, doubling with each failure up to 30, at a random point in the upper half of each, so devices that dropped together
    // don't come back together.
    fn retry_delay(&mut self) -> u64 {
        let most = (FIRST_RETRY_MS << self.failures.min(MAX_DOUBLINGS)).min(LAST_RETRY_MS);
        let least = (most / 2).max(FIRST_RETRY_MS);
        least + self.random() % (most - least + 1)
    }

    // xorshift64*: enough to spread retries, which is all it is for.
    fn random(&mut self) -> u64 {
        let mut state = self.random;
        state ^= state >> 12;
        state ^= state << 25;
        state ^= state >> 27;
        self.random = state;
        state.wrapping_mul(0x2545_f491_4f6c_dd1d)
    }

    // The server refused this host's identity (rule 78). A host that is refused acts for nobody from that moment, as a forgotten or removed one
    // must stop at once: its calls are cancelled and its runs ended, whatever the cause. Only the link (identity and pin) is kept, to be asked
    // again after a wait long enough for what a server holds back to clear (`REFUSAL_RECHECK_MS`); a second refusal in a row forgets it.
    fn refused(&mut self, now: u64) -> Vec<Action> {
        self.refusals = self.refusals.saturating_add(1);
        if self.refusals >= REFUSALS_TO_FORGET {
            return self.not_linked();
        }
        let mut actions = self.stop_calls();
        actions.push(Action::StopActing);
        let wait = REFUSAL_RECHECK_MS.saturating_add(self.retry_delay());
        self.enter(Phase::Waiting { until: now.saturating_add(wait) });
        actions
    }

    fn not_linked(&mut self) -> Vec<Action> {
        let mut actions = self.forget();
        self.enter(Phase::NotLinked);
        actions.push(Action::NotLinked);
        actions
    }

    // Results can no longer reach the server, so the calls running stop rather than act for nobody.
    fn outdated(&mut self) -> Vec<Action> {
        let mut actions = vec![Action::Close { attempt: self.attempt, code: CLOSE_NORMAL }];
        actions.extend(self.stop_calls());
        self.enter(Phase::Outdated);
        actions.push(Action::Outdated);
        actions
    }

    fn forget(&mut self) -> Vec<Action> {
        let actions = self.stop_calls();
        self.identity = None;
        self.token = None;
        self.wants_token = false;
        self.kept.clear();
        self.kept_parts.clear();
        self.code_states.clear();
        self.code_requests.clear();
        self.code_commands.clear();
        // The person unlinked the device: what was kept to hand over goes with the link.
        if let Some(outbox) = &self.handover {
            outbox.clear();
        }
        self.failures = 0;
        self.refusals = 0;
        self.proved_by = None;
        self.learned = None;
        actions
    }

    fn stop_calls(&mut self) -> Vec<Action> {
        self.asking.clear();
        self.parts.clear();
        std::mem::take(&mut self.pending).into_iter().map(|call_id| Action::Cancel { call_id, reason: CancelReason::Stopped }).collect()
    }
}

// A token is a credential, and a frame's text the person's content: debug prints show neither.
impl fmt::Debug for Action {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Open { attempt, .. } => formatter.debug_struct("Open").field("attempt", attempt).finish_non_exhaustive(),
            Self::OpenLocal { attempt } => formatter.debug_struct("OpenLocal").field("attempt", attempt).finish(),
            Self::Send { attempt, text } => formatter.debug_struct("Send").field("attempt", attempt).field("bytes", &text.len()).finish(),
            Self::Close { attempt, code } => formatter.debug_struct("Close").field("attempt", attempt).field("code", code).finish(),
            Self::WantToken => formatter.write_str("WantToken"),
            Self::Call { call, read_at } => formatter.debug_struct("Call").field("call", call).field("read_at", read_at).finish(),
            Self::Cancel { call_id, reason } => formatter.debug_struct("Cancel").field("call_id", call_id).field("reason", reason).finish(),
            Self::Pause => formatter.write_str("Pause"),
            Self::Grant { grant } => formatter.debug_struct("Grant").field("bytes", &grant.len()).finish(),
            Self::StopActing => formatter.write_str("StopActing"),
            Self::NotLinked => formatter.write_str("NotLinked"),
            Self::Outdated => formatter.write_str("Outdated"),
            Self::Data(frame) => formatter
                .debug_tuple("Data")
                .field(&match frame {
                    DataIn::Open(_) => "open",
                    DataIn::Credit(_) => "credit",
                    DataIn::Close(_) => "close",
                    DataIn::Part(_) => "part",
                })
                .finish(),
        }
    }
}

impl fmt::Debug for Connection {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("Connection")
            .field("phase", &self.phase)
            .field("attempt", &self.attempt)
            .field("failures", &self.failures)
            .field("pending", &self.pending.len())
            .field("kept", &self.kept.len())
            .finish_non_exhaustive()
    }
}

/// An error code as the number the log carries: its place in `wire::ErrorCode`.
fn error_code_number(code: ErrorCode) -> u64 {
    match code {
        ErrorCode::FrameTooLarge => 1,
        ErrorCode::Malformed => 2,
        ErrorCode::UnsupportedVersion => 3,
        ErrorCode::UnknownFrame => 4,
        ErrorCode::HelloRequired => 5,
        ErrorCode::HelloRepeated => 6,
        ErrorCode::InvalidFrame => 7,
        ErrorCode::HomeUpdateNeeded => 8,
    }
}

#[cfg(test)]
mod tests {
    use serde_json::{Value, json};

    use super::{
        ASK_AGAIN_MS, Action, CLOSE_POLICY, Connection, FIRST_RETRY_MS, Failure, KEEP_RESULTS_MS, LAST_RETRY_MS, MAX_HELD, OPEN_WITHIN_MS, PING_EVERY_MS,
        PROBE_WITHIN_MS, REFUSAL_RECHECK_MS, REFUSAL_WITHIN_MS, RESTART_RETRY_MS, Route, STATUS_EVERY_MS, State, Status, TOKEN_MARGIN_MS, TRY_LATER_MS,
        TRY_LATER_SPREAD_MS, TRY_LATER_TRIES, UNITS_EVERY_MS, WELCOME_WITHIN_MS,
    };
    use crate::hands::code::handover::{Candidate, Handover};
    use crate::hands::link::tests::{ENV, NOW, linked, with};
    use crate::hands::link::{Checked, EdgeToken, Identity, Link};
    use crate::hands::wire::{AskEvent, CancelReason, CodeState, HostCode, HostResult, HostState, Label, MAX_RESULT_TEXT, Message, Outcome, PING, PONG};
    use std::sync::Arc;

    const T: u64 = NOW;

    fn status(state: HostState) -> Status {
        Status::new(state, &["status", "notes_search", "notes_add"], Label::from_name("Studio Mac").expect("a label"))
    }

    fn token_until(link: &Link, exp: u64) -> EdgeToken {
        let token = with(&[("iat", json!(exp - 600_000)), ("exp", json!(exp))]);
        match link.check(&token, ENV, exp - 600_000) {
            Ok(Checked::Token(token)) => token,
            other => panic!("a token, got {other:?}"),
        }
    }

    struct Host {
        connection: Connection,
        identity: Identity,
        link: Link,
    }

    impl Host {
        /// A linked host, its socket open and its hello said, at `T`.
        fn new() -> (Self, Vec<Action>) {
            let (link, token) = linked(1);
            let identity = link.identity().cloned().expect("an identity");
            let mut connection = Connection::new(status(HostState::Ready), 7);
            assert_eq!(connection.link(identity.clone(), T), [Action::WantToken]);
            assert!(connection.wants_token());
            let opened = connection.token(token, T);
            assert!(matches!(opened.as_slice(), [Action::Open { attempt: 1, .. }]), "{opened:?}");
            assert_eq!(connection.state(), State::Connecting);
            let hello = connection.opened(1, T);
            (Self { connection, identity, link }, hello)
        }

        /// A linked host that said host_hello at `T`.
        fn open() -> Self {
            let (mut host, _) = Self::new();
            let sent = host.welcome(1, T);
            assert!(texts(&sent)[0].contains(r#""type":"host_hello""#));
            host
        }

        fn attempt(&self) -> u64 {
            self.connection.attempt
        }

        fn frame(&mut self, attempt: u64, text: &str, now: u64) -> Vec<Action> {
            self.connection.received(attempt, Message::Text(text), now)
        }

        fn welcome(&mut self, attempt: u64, now: u64) -> Vec<Action> {
            self.welcome_at(attempt, 1, now)
        }

        fn welcome_at(&mut self, attempt: u64, minor: u64, now: u64) -> Vec<Action> {
            self.frame(attempt, &format!(r#"{{"v":1,"type":"welcome","minor":{minor},"latestSeq":0}}"#), now)
        }

        fn call(&mut self, id: &str, now: u64) -> Vec<Action> {
            let attempt = self.attempt();
            let call = json!({
                "v": 1, "type": "host_call", "callId": id, "op": "notes_search", "args": {"query": "milk", "limit": 5}, "budgetMs": 40_000, "origin": "turn",
                "work": "turn-7",
            });
            self.frame(attempt, &call.to_string(), now)
        }

        /// A call for one part of a file's bytes.
        fn part(&mut self, id: &str, now: u64) -> Vec<Action> {
            let attempt = self.attempt();
            let call = json!({
                "v": 1, "type": "host_call", "callId": id, "op": "files_read_bytes", "args": {"path": "~/a.pdf", "part": 1}, "budgetMs": 20_000,
                "origin": "turn", "work": "turn-7",
            });
            self.frame(attempt, &call.to_string(), now)
        }

        /// A call for one part of a picture in a session's transcript.
        fn picture_part(&mut self, id: &str, now: u64) -> Vec<Action> {
            let attempt = self.attempt();
            let call = json!({
                "v": 1, "type": "host_call", "callId": id, "op": "code_session_picture",
                "args": {"session": "00000000-0000-4000-8000-000000000001", "line": 3, "n": 1, "part": 1}, "budgetMs": 20_000,
                "origin": "turn", "work": "turn-7",
            });
            self.frame(attempt, &call.to_string(), now)
        }

        /// Reconnects after a close at `now`: the wait, a fresh token, the socket and the welcome.
        fn reconnect(&mut self, now: u64) -> (u64, Vec<Action>) {
            self.reconnect_at(now, 1)
        }

        fn reconnect_at(&mut self, now: u64, minor: u64) -> (u64, Vec<Action>) {
            self.reconnect_within(now, minor, LAST_RETRY_MS)
        }

        /// As `reconnect_at`, for a wait of up to `most` (the one after a refusal is longer than the backoff's).
        fn reconnect_within(&mut self, now: u64, minor: u64, most: u64) -> (u64, Vec<Action>) {
            let at = self.connection.next_tick().expect("a retry");
            assert!(at > now && at <= now + most);
            let mut actions = self.connection.tick(at);
            if actions == [Action::WantToken] {
                actions = self.connection.token(token_until(&self.link, at + 600_000), at);
            }
            let [Action::Open { attempt, .. }] = actions.as_slice() else { panic!("expected to open, got {actions:?}") };
            let attempt = *attempt;
            assert_eq!(self.connection.opened(attempt, at).len(), 1);
            (at, self.welcome_at(attempt, minor, at))
        }
    }

    fn texts(actions: &[Action]) -> Vec<&str> {
        actions.iter().filter_map(|action| if let Action::Send { text, .. } = action { Some(text.as_str()) } else { None }).collect()
    }

    fn frames(actions: &[Action]) -> Vec<Value> {
        texts(actions).into_iter().map(|text| serde_json::from_str(text).expect("JSON")).collect()
    }

    fn done(id: &str) -> HostResult {
        HostResult::done(id, String::from("3 notes: milk, eggs, bread"), None)
    }

    // A deploy restarts the server and closes a connection that had stood: waiting half a second and doubling only adds to the outage.
    #[test]
    fn a_server_restart_close_after_a_standing_connection_is_retried_at_once() {
        for code in [1001, 1005, 1006, 1012] {
            let mut host = Host::open();
            let at = T + REFUSAL_WITHIN_MS + 5;
            host.connection.closed(1, code, at);
            let wait = host.connection.next_tick().expect("a retry") - at;
            assert!((1..=RESTART_RETRY_MS).contains(&wait), "{code}: {wait}");
        }
        // One that dropped inside the refusal window keeps the ordinary wait, so a server that takes a host and drops it is not hammered.
        let mut host = Host::open();
        host.connection.closed(1, 1001, T + 1);
        let wait = host.connection.next_tick().expect("a retry") - (T + 1);
        assert!(wait >= FIRST_RETRY_MS, "{wait}");
    }

    // After a restart the server holds no keys until a device brings them, and answers 1013 until then.
    #[test]
    fn try_later_closes_are_retried_at_a_flat_short_wait_for_forty_tries_then_back_off() {
        let mut host = Host::open();
        let mut now = T;
        for round in 0..TRY_LATER_TRIES {
            let attempt = host.attempt();
            host.connection.closed(attempt, 1013, now);
            let wait = host.connection.next_tick().expect("a retry") - now;
            assert!((TRY_LATER_MS - TRY_LATER_SPREAD_MS..=TRY_LATER_MS + TRY_LATER_SPREAD_MS).contains(&wait), "round {round}: {wait}");
            now = host.reconnect_within(now, 1, 1000).0;
        }
        // The forty-first and after double, as after any other close.
        let mut last = 0;
        for _ in 0..4 {
            let attempt = host.attempt();
            host.connection.closed(attempt, 1013, now);
            last = host.connection.next_tick().expect("a retry") - now;
            now = host.reconnect_within(now, 1, LAST_RETRY_MS).0;
        }
        assert!(last >= 2 * FIRST_RETRY_MS * 2, "{last}");
    }

    // A host the server took starts the count of 1013 over, so a later restart gets the flat wait again.
    #[test]
    fn a_taken_host_hello_restarts_the_count_of_try_later_closes() {
        let mut host = Host::open();
        host.connection.try_later = TRY_LATER_TRIES;
        host.frame(1, r#"{"v":1,"type":"pong"}"#, T + REFUSAL_WITHIN_MS + 1);
        host.connection.tick(T + REFUSAL_WITHIN_MS + 1);
        assert_eq!(host.connection.try_later, 0);
    }

    // The grant is the server's to relay and the host's to check: a connection whose welcome did not name the capability takes none.
    #[test]
    fn a_remote_grant_frame_is_handed_on_only_on_a_connection_that_named_the_capability() {
        let frame = r#"{"v":1,"type":"remote_grant","grant":"o2Fh_-0"}"#;
        let (mut host, _) = Host::new();
        host.frame(1, r#"{"v":1,"type":"welcome","minor":1,"latestSeq":0,"caps":["remote_grant"]}"#, T + 5);
        assert_eq!(host.frame(1, frame, T + 6), [Action::Grant { grant: String::from("o2Fh_-0") }]);
        assert_eq!(host.frame(1, r#"{"v":1,"type":"remote_grant","grant":"a b"}"#, T + 7), [], "a frame that is not one is dropped");
        let (mut plain, _) = Host::new();
        plain.welcome(1, T + 5);
        assert_eq!(plain.frame(1, frame, T + 6), [], "no capability, no grant");
        let (mut other, _) = Host::new();
        other.frame(1, r#"{"v":1,"type":"welcome","minor":1,"latestSeq":0,"caps":["host_readiness"]}"#, T + 5);
        assert_eq!(other.frame(1, frame, T + 6), [], "another capability is not this one");
    }

    #[test]
    fn says_hello_then_host_hello_with_its_identity_and_status() {
        let (mut host, hello) = Host::new();
        assert_eq!(
            frames(&hello),
            [json!({"v": 1, "type": "hello", "minor": 257, "afterSeq": 0, "client": super::APP, "caps": ["host_readiness", "remote_grant"]})]
        );
        // A call before host_hello was said is no call of this connection's.
        assert_eq!(host.call("call-0", T), []);
        let sent = frames(&host.welcome(1, T + 5));
        let expected = json!({
            "v": 1,
            "type": "host_hello",
            "hostId": host.identity.host_id(),
            "secret": host.identity.secret(),
            "platform": "macos",
            "label": "Studio Mac",
            "app": super::APP,
            "ops": ["status", "notes_search", "notes_add"],
            "state": "ready",
        });
        assert_eq!(sent, [expected]);
        assert_eq!(host.connection.state(), State::Online);
        // A second welcome changes nothing.
        assert_eq!(host.welcome(1, T + 6), []);
    }

    // A PC's host says what it is: its own app and the capability `windows_host` in `hello`, the platform `windows` in `host_hello`, and never the
    // data plane, even with one there to say.
    #[test]
    fn a_pc_says_its_app_its_capability_and_windows_and_never_the_plane() {
        let (link, token) = linked(1);
        let identity = link.identity().cloned().expect("an identity");
        let mut connection = Connection::new(status(HostState::Ready), 7);
        connection.speak_as(super::Platform::Windows);
        connection.set_data(Arc::new(|| Some(Vec::new())));
        connection.link(identity, T);
        assert!(matches!(connection.token(token, T).as_slice(), [Action::Open { attempt: 1, .. }]));
        let hello = frames(&connection.opened(1, T));
        assert_eq!(hello, [json!({"v": 1, "type": "hello", "minor": 257, "afterSeq": 0, "client": super::WINDOWS_APP, "caps": ["windows_host"]})]);
        assert!(super::WINDOWS_APP.starts_with("sylo-windows/") && super::WINDOWS_APP.ends_with("+host-unpaced"), "the Mac's form");
        let sent = frames(&connection.received(1, Message::Text(r#"{"v":1,"type":"welcome","minor":1,"latestSeq":0}"#), T + 5));
        assert_eq!((&sent[0]["type"], &sent[0]["platform"], &sent[0]["app"]), (&json!("host_hello"), &json!("windows"), &json!(super::WINDOWS_APP)));
        assert!(sent[0].get("data").is_none() && sent[0].get("streams").is_none(), "{}", sent[0]);
        assert_eq!(connection.state(), State::Online);
        assert!(!connection.data_open(), "a plane its hello never said is never served");
    }

    #[test]
    fn each_platform_says_its_own_app_and_capabilities() {
        use super::{Platform, app_of, caps_of};
        assert_eq!((app_of(Platform::Macos), app_of(Platform::Windows)), (super::APP, super::WINDOWS_APP));
        let mac = |caps: &[&str]| Some(caps.iter().copied().map(String::from).collect::<Vec<_>>());
        assert_eq!(caps_of(Platform::Macos, false), mac(&["host_readiness", "remote_grant"]));
        assert_eq!(caps_of(Platform::Macos, true), mac(&["data_plane", "host_readiness", "remote_grant"]));
        for plane in [false, true] {
            assert_eq!(caps_of(Platform::Windows, plane), Some(vec![String::from("windows_host")]), "{plane}");
        }
    }

    /// A device that proves for any host and activation, recording what it was asked.
    #[derive(Default)]
    struct Prover(std::sync::Mutex<Vec<(String, Vec<u8>, u64)>>);

    impl crate::hands::sign::Sign for Prover {
        fn proof(&self, host_id: &str, activation_key: &[u8], now: u64) -> Option<Vec<u8>> {
            self.0.lock().unwrap_or_else(std::sync::PoisonError::into_inner).push((String::from(host_id), activation_key.to_vec(), now));
            Some(b"a host proof".to_vec())
        }

        fn can_sign(&self) -> bool {
            true
        }

        fn check(&self, _: &[u8], _: &super::HostCall, _: &str) -> Result<[u8; 32], super::Code> {
            Err(super::Code::CannotSign)
        }

        fn approve(&self, _: &[u8; 32], _: &str, _: u64) -> Result<(String, String), super::Code> {
            Err(super::Code::CannotSign)
        }
    }

    /// A welcome of `minor` carrying an activation key, made from a fixed pattern at test time.
    fn keyed_welcome(minor: u64) -> String {
        let key = crate::hands::b64u::encode(b"activation");
        format!(r#"{{"v":1,"type":"welcome","minor":{minor},"latestSeq":0,"serverMinor":{minor},"activationKey":"{key}"}}"#)
    }

    // From minor 121 a server's welcome names its activation, and the host's host_hello carries a proof its device made for that activation
    // at that moment (rule 972); below it, a welcome with a key is one no host takes, and a host with no device to sign as says no proof.
    #[test]
    fn proves_itself_for_the_welcomes_activation_from_minor_121_alone() {
        let (mut host, _) = Host::new();
        let prover = std::sync::Arc::new(Prover::default());
        host.connection.sign_with(prover.clone());
        let sent = frames(&host.frame(1, &keyed_welcome(121), T + 5));
        assert_eq!(sent[0]["proof"], json!(crate::hands::b64u::encode(b"a host proof")));
        assert_eq!(
            *prover.0.lock().unwrap_or_else(std::sync::PoisonError::into_inner),
            [(String::from(host.identity.host_id()), b"activation".to_vec(), T + 5)]
        );

        // No activation key, or no device: no proof, and a server that requires one refuses the host there.
        let (mut plain, _) = Host::new();
        plain.connection.sign_with(prover.clone());
        let sent = frames(&plain.frame(1, r#"{"v":1,"type":"welcome","minor":121,"latestSeq":0,"serverMinor":121}"#, T + 5));
        assert_eq!(sent[0].get("proof"), None);
        let (mut unsigned, _) = Host::new();
        let sent = frames(&unsigned.frame(1, &keyed_welcome(121), T + 5));
        assert_eq!(sent[0].get("proof"), None);

        // A welcome below 121 that carries a key is one no host takes: it closes, and connects again later.
        let (mut older, _) = Host::new();
        older.connection.sign_with(prover);
        let closed = older.frame(1, &keyed_welcome(91), T + 5);
        assert!(closed.iter().any(|action| matches!(action, Action::Close { code: 1002, .. })), "{closed:?}");
        assert!(texts(&closed).is_empty());
    }

    // The host asks for minor 85 and a server of a lower minor welcomes it at its own, so it says which computer it is only to one that
    // reads it (rule 826), and takes the highest minor a welcome from minor 10 on carries.
    #[test]
    fn says_which_computer_it_is_only_to_a_server_that_reads_it() {
        let machine = "bWFjaGluZS1pZC0wMDAwMA";
        for (welcome, machine_said) in [
            (r#"{"v":1,"type":"welcome","minor":85,"latestSeq":0,"serverMinor":90}"#, true),
            (r#"{"v":1,"type":"welcome","minor":84,"latestSeq":0,"serverMinor":84}"#, true),
            (r#"{"v":1,"type":"welcome","minor":83,"latestSeq":0,"serverMinor":83}"#, false),
            (r#"{"v":1,"type":"welcome","minor":1,"latestSeq":0}"#, false),
        ] {
            let (link, token) = linked(1);
            let identity = link.identity().cloned().expect("an identity").with_machine(Some(String::from(machine)));
            let mut connection = Connection::new(status(HostState::Ready), 7);
            connection.link(identity.clone(), T);
            connection.token(token, T);
            connection.opened(1, T);
            let mut host = Host { connection, identity, link };
            let attempt = host.attempt();
            let sent = frames(&host.frame(attempt, welcome, T + 2));
            assert_eq!(sent.len(), 1, "{welcome}");
            assert_eq!(sent[0].get("machine"), machine_said.then(|| json!(machine)).as_ref(), "{welcome}");
            assert_eq!(host.connection.state(), State::Online, "{welcome}");
        }
        // No machine known: none is said, at any minor.
        let (mut host, _) = Host::new();
        let sent = frames(&host.frame(1, r#"{"v":1,"type":"welcome","minor":84,"latestSeq":0}"#, T + 5));
        assert_eq!(sent[0].get("machine"), None);
    }

    const RUN: &str = "r0123456789abcdef";
    const REQUEST: &str = "AAAAAAAAAAAAAAAAAAAAAA";

    fn state_report(run: &str, state: CodeState) -> HostCode {
        serde_json::from_value(json!({"run": run, "event": "state", "state": match state {
            CodeState::Working => "working",
            CodeState::Waiting => "waiting",
            CodeState::Asking => "asking",
            CodeState::NeedsComputer => "needs_computer",
            CodeState::Ended => "ended",
        }, "cursor": 3}))
        .expect("a report")
    }

    fn request_report(request: &str) -> HostCode {
        serde_json::from_value(json!({
            "run": RUN, "event": "request", "request": request, "tool": "Bash", "input": "{\"command\":\"ls\"}", "hash": "a".repeat(64), "waitMs": 600_000
        }))
        .expect("a report")
    }

    fn settled_report(request: &str) -> HostCode {
        serde_json::from_value(json!({"run": RUN, "event": "settled", "request": request, "answer": "deny"})).expect("a report")
    }

    /// The host lists `code_run`, as the Mac's does once its code ops are in: a server takes `host_code` from no other.
    fn lists_code(host: &mut Host) {
        let label = Label::from_name("Studio Mac").expect("a label");
        host.connection.set_status(Status::new(HostState::Ready, &["status", "code_run"], label), T);
    }

    // A server below 85 refuses the type: it is held for it, never sent.
    #[test]
    fn host_code_goes_only_to_a_server_of_minor_85_and_only_once_it_took_host_hello() {
        let mut old = Host::open();
        lists_code(&mut old);
        assert_eq!(old.connection.code(state_report(RUN, CodeState::Working)), []);
        let mut host = Host::new().0;
        lists_code(&mut host);
        // Before the welcome, nothing is sent either.
        assert_eq!(host.connection.code(state_report(RUN, CodeState::Working)), []);
        host.frame(1, r#"{"v":1,"type":"welcome","minor":85,"latestSeq":0}"#, T + 1);
        let sent = frames(&host.connection.code(state_report(RUN, CodeState::Waiting)));
        assert_eq!(sent, [json!({"v": 1, "type": "host_code", "run": RUN, "event": "state", "state": "waiting", "cursor": 3})]);
        // A report the server would refuse is dropped, not sent and not held.
        let mut bad = state_report(RUN, CodeState::Waiting);
        bad.session = Some(String::from("3f2c1a9e-5b7d-4c21-9e8f-0a1b2c3d4e5f"));
        assert_eq!(host.connection.code(bad), []);
    }

    // Rule 845: only a host that lists `code_run` sends it, however new the server is.
    #[test]
    fn a_host_that_does_not_list_code_run_sends_and_replays_no_host_code() {
        let mut host = Host::open();
        host.frame(1, r#"{"v":1,"type":"welcome","minor":85,"latestSeq":0}"#, T);
        assert_eq!(host.connection.code(state_report(RUN, CodeState::Working)), []);
        host.connection.closed(1, 1006, T + 1);
        let (_, after) = host.reconnect_at(T + 1, 85);
        assert_eq!(frames(&after).len(), 1, "only the host_hello");
    }

    const UNIT_SESSION: &str = "00000000-0000-4000-8000-000000000001";
    const UNIT: &str = "00000000-0000-4000-8000-000000000001.2";
    const AFTER_HANDOVER: u64 = 257;

    /// An outbox over a folder of its own that holds one finished session's digest: a turn of the person's, quiet for an hour.
    fn waiting_digest(dir: &crate::hands::testing::TempDir) -> Arc<Handover> {
        let lines = [
            json!({"type": "user", "timestamp": "2026-11-05T10:00:01.254Z", "message": {"role": "user", "content": "fix the login redirect"}}),
            json!({"type": "assistant", "message": {"content": [{"type": "text", "text": "Fixed: the path is kept."}]}}),
        ];
        let transcript = dir.path().join("t.jsonl");
        std::fs::write(&transcript, lines.iter().map(|line| format!("{line}\n")).collect::<String>()).expect("a transcript");
        let outbox = Arc::new(Handover::open(&dir.path().join("handover"), Some("/Users/ana"), T));
        let candidate = Candidate {
            session: UNIT_SESSION.to_owned(),
            folder: String::from("/Users/ana/Developer/app"),
            last_ms: T - 60 * 60_000,
            ended: false,
            own: false,
        };
        // Built with the person's switch on, as it is once a connection heard so; a new connection starts from none.
        outbox.set_journal(Some(true), T);
        outbox.collect(&[candidate], T, &|_, _| std::fs::File::open(&transcript).ok());
        outbox.set_journal(None, T);
        assert_eq!(outbox.waiting(), 1);
        outbox
    }

    /// The server's `host_journal`, as it sends it right after taking `host_hello`.
    fn journal(host: &mut Host, on: bool, now: u64) -> Vec<Action> {
        let attempt = host.attempt();
        host.frame(attempt, &json!({"v": 1, "type": "host_journal", "on": on}).to_string(), now)
    }

    /// A host that lists `code_run`, welcomed at `minor` and given `outbox`; what the outbox sent at once comes with it.
    fn handing(outbox: &Arc<Handover>, minor: u64) -> (Host, Vec<Action>) {
        let (mut host, _) = Host::new();
        lists_code(&mut host);
        host.welcome_at(1, minor, T);
        let sent = host.connection.set_handover(outbox.clone(), T + 1);
        (host, sent)
    }

    /// The `host_unit` frames among `actions`.
    fn units_of(actions: &[Action]) -> Vec<Value> {
        frames(actions).into_iter().filter(|frame| frame["type"] == "host_unit").collect()
    }

    fn unit_result(host: &mut Host, outcome: &str, now: u64) -> Vec<Action> {
        let attempt = host.attempt();
        host.frame(attempt, &json!({"v": 1, "type": "host_unit_result", "unit": UNIT, "outcome": outcome}).to_string(), now)
    }

    // Rule 118: a server below minor 257 has no such frame, so the digest waits in the outbox, on disk, until one that has it welcomes the host.
    #[test]
    fn a_digest_is_never_sent_below_minor_254_and_stays_in_the_outbox_until_a_server_that_takes_it() {
        let dir = crate::hands::testing::TempDir::new("units-minor");
        let outbox = waiting_digest(&dir);
        let (mut host, sent) = handing(&outbox, AFTER_HANDOVER - 1);
        assert_eq!(sent, []);
        // Such a server has no `host_journal` to tell, and nothing it says opens the outbox.
        assert_eq!(journal(&mut host, true, T + 1), []);
        assert_eq!(host.connection.tick(T + 1 + UNITS_EVERY_MS), []);
        assert_eq!(outbox.waiting(), 1);
        assert!(dir.path().join("handover/outbox").join(format!("{UNIT_SESSION}.json")).exists());
        // Welcomed again by a server of 255 that says the switch is on, the same digest goes out.
        let attempt = host.attempt();
        host.connection.closed(attempt, 1006, T + 2);
        let (at, after) = host.reconnect_at(T + 2, AFTER_HANDOVER);
        assert_eq!(frames(&after).iter().map(|frame| frame["type"].as_str().expect("type")).collect::<Vec<_>>(), ["host_hello"]);
        let after = frames(&journal(&mut host, true, at + 1));
        assert_eq!(after.iter().map(|frame| frame["type"].as_str().expect("type")).collect::<Vec<_>>(), ["host_unit"], "{after:?}");
        assert_eq!(after[0]["unit"], UNIT);
        assert_eq!(after[0]["session"], UNIT_SESSION);
        assert_eq!(after[0]["folder"], "~/Developer/app");
        assert_eq!(after[0]["through"], 2);
        assert_eq!(after[0]["turns"][0]["person"], "fix the login redirect");
        assert_eq!(after[0]["turns"][0]["reply"], "Fixed: the path is kept.");
    }

    #[test]
    fn a_host_that_does_not_list_code_run_sends_no_digest() {
        let dir = crate::hands::testing::TempDir::new("units-ops");
        let outbox = waiting_digest(&dir);
        let mut host = Host::open();
        host.connection.closed(1, 1006, T);
        let (_, after) = host.reconnect_at(T, AFTER_HANDOVER);
        assert_eq!(frames(&after).len(), 1, "only the host_hello");
        assert_eq!(host.connection.set_handover(outbox.clone(), T + 1), []);
        assert_eq!(journal(&mut host, true, T + 2), [], "a host that lists no `code_run` takes no switch from a server either");
        assert_eq!(host.connection.tick(T + 1 + UNITS_EVERY_MS), []);
        assert_eq!(outbox.waiting(), 1);
    }

    #[test]
    fn a_digest_is_sent_when_the_outbox_is_given_and_again_after_every_host_hello_until_it_is_answered() {
        let dir = crate::hands::testing::TempDir::new("units-resend");
        let outbox = waiting_digest(&dir);
        let (mut host, sent) = handing(&outbox, AFTER_HANDOVER);
        assert_eq!(sent, [], "nothing is sent before the server says the switch is on");
        let sent = frames(&journal(&mut host, true, T + 2));
        assert_eq!(sent.len(), 1);
        assert_eq!(sent[0]["type"], "host_unit");
        // Sent, not yet answered: not sent again on the next look.
        assert_eq!(host.connection.tick(T + 1 + UNITS_EVERY_MS), []);
        // The socket drops with no answer: the next host_hello starts from none, and the switch told again sends it again.
        let attempt = host.attempt();
        host.connection.closed(attempt, 1006, T + 10_000);
        let (at, after) = host.reconnect_at(T + 10_000, AFTER_HANDOVER);
        assert_eq!(frames(&after).iter().map(|frame| frame["type"].as_str().expect("type")).collect::<Vec<_>>(), ["host_hello"], "{after:?}");
        assert_eq!(host.connection.tick(at + UNITS_EVERY_MS), [], "a new connection has not heard the switch");
        let again = frames(&journal(&mut host, true, at + UNITS_EVERY_MS + 1));
        assert_eq!(again.iter().map(|frame| frame["type"].as_str().expect("type")).collect::<Vec<_>>(), ["host_unit"], "{again:?}");
    }

    #[test]
    fn a_digest_waits_on_disk_until_host_journal_says_on_and_off_deletes_it_and_raises_the_floor() {
        let dir = crate::hands::testing::TempDir::new("units-journal");
        let outbox = waiting_digest(&dir);
        let file = dir.path().join("handover/outbox").join(format!("{UNIT_SESSION}.json"));
        let (mut host, sent) = handing(&outbox, AFTER_HANDOVER);
        assert_eq!(sent, []);
        assert_eq!(host.connection.tick(T + 1 + UNITS_EVERY_MS), []);
        assert_eq!((outbox.waiting(), file.exists()), (1, true), "kept on disk, not sent");
        assert_eq!(units_of(&journal(&mut host, true, T + 10_000)).len(), 1, "sent once the switch is on");
        // The person turns it off: gone from the outbox and the disk, and the floor is that moment.
        let later = T + 600_000;
        assert_eq!(journal(&mut host, false, later), []);
        assert_eq!((outbox.waiting(), file.exists()), (0, false));
        let marks: Value = serde_json::from_str(&std::fs::read_to_string(dir.path().join("handover/taken.json")).expect("marks")).expect("json");
        assert_eq!(marks["floor"], later);
        assert!(units_of(&host.connection.tick(later + 3_600_000)).is_empty());
        // Back on: nothing of what came before is handed over.
        assert_eq!(journal(&mut host, true, later + 5000), []);
        assert_eq!(outbox.waiting(), 0);
    }

    // A connection that is gone has heard nothing of the switch, so the host builds nothing between it and the next one.
    #[test]
    fn once_the_connection_is_gone_nothing_is_built_until_the_next_one_hears_the_switch() {
        let dir = crate::hands::testing::TempDir::new("units-gone");
        let outbox = waiting_digest(&dir);
        let (mut host, _) = handing(&outbox, AFTER_HANDOVER);
        assert_eq!(units_of(&journal(&mut host, true, T + 1)).len(), 1);
        assert_eq!(unit_result(&mut host, "taken", T + 2), []);
        let steered = std::fs::OpenOptions::new().append(true).open(dir.path().join("t.jsonl")).expect("open");
        {
            use std::io::Write;
            let mut steered = steered;
            writeln!(steered, "{}", json!({"type": "user", "timestamp": "2026-11-05T11:00:00.000Z", "message": {"role": "user", "content": "and the signup"}}))
                .expect("append");
        }
        let candidate =
            Candidate { session: UNIT_SESSION.to_owned(), folder: String::from("/Users/ana/Developer/app"), last_ms: T - 30 * 60_000, ended: true, own: false };
        let open = |_: &str, _: &str| std::fs::File::open(dir.path().join("t.jsonl")).ok();
        host.connection.closed(host.attempt(), 1006, T + 3);
        outbox.collect(std::slice::from_ref(&candidate), T + 4, &open);
        assert_eq!(outbox.waiting(), 0, "the socket is gone: no switch is heard");
        // The next connection hears it on, and the new turn is built.
        let attempt = host.attempt();
        let (at, _) = host.reconnect_at(T + 3, AFTER_HANDOVER);
        assert!(attempt < host.attempt());
        journal(&mut host, true, at + 1);
        outbox.collect(&[candidate], at + 2, &open);
        assert_eq!(outbox.waiting(), 1);
    }

    // Every way the host is unlinked, or told it was, clears the outbox and raises the floor.
    #[test]
    fn every_way_the_host_is_unlinked_clears_the_outbox_and_raises_the_floor() {
        let marks_floor = |dir: &crate::hands::testing::TempDir| -> Value {
            let marks: Value = serde_json::from_str(&std::fs::read_to_string(dir.path().join("handover/taken.json")).expect("marks")).expect("json");
            marks["floor"].clone()
        };
        let file = |dir: &crate::hands::testing::TempDir| dir.path().join("handover/outbox").join(format!("{UNIT_SESSION}.json"));
        // The person unlinks the device (`leave`, from the driver's `Unlinked`).
        let dir = crate::hands::testing::TempDir::new("unlink-leave");
        let outbox = waiting_digest(&dir);
        let (mut host, _) = handing(&outbox, AFTER_HANDOVER);
        outbox.set_journal(Some(true), T + 5);
        host.connection.leave();
        assert_eq!((outbox.waiting(), file(&dir).exists()), (0, false));
        assert_eq!(marks_floor(&dir), T + 5);
        // Unlinked when the connection holds no link (it was forgotten before this outbox was given): still cleared.
        let dir = crate::hands::testing::TempDir::new("unlink-unlinked");
        let outbox = waiting_digest(&dir);
        let mut host = Host::open();
        host.connection.leave();
        host.connection.set_handover(outbox.clone(), T + 1);
        host.connection.leave();
        assert_eq!((outbox.waiting(), file(&dir).exists()), (0, false));
        // The server refuses the host twice in a row after taking its host_hello: the link is forgotten (`not_linked`).
        let dir = crate::hands::testing::TempDir::new("unlink-refused");
        let outbox = waiting_digest(&dir);
        let (mut host, _) = handing(&outbox, AFTER_HANDOVER);
        host.connection.closed(1, 1006, T + 2);
        let (at, _) = host.reconnect(T + 2);
        host.connection.closed(2, CLOSE_POLICY, at + 1);
        let (again, _) = host.reconnect_within(at + 1, 1, REFUSAL_RECHECK_MS + LAST_RETRY_MS);
        assert_eq!(host.connection.closed(3, CLOSE_POLICY, again + 1), [Action::NotLinked]);
        assert_eq!((outbox.waiting(), file(&dir).exists()), (0, false));
        assert!(marks_floor(&dir).as_u64().expect("a floor") >= T);
        // The files were kept for another host (linked anew while the app was away): bound to this one, they are cleared.
        let dir = crate::hands::testing::TempDir::new("unlink-owner");
        let outbox = waiting_digest(&dir);
        outbox.bind("another-host");
        let (_host, _) = handing(&outbox, AFTER_HANDOVER);
        assert_eq!((outbox.waiting(), file(&dir).exists()), (0, false));
    }

    #[test]
    fn taken_and_refused_delete_the_digest_and_later_keeps_it_for_a_growing_wait() {
        let dir = crate::hands::testing::TempDir::new("units-answers");
        let outbox = waiting_digest(&dir);
        let (mut host, sent) = handing(&outbox, AFTER_HANDOVER);
        assert_eq!(sent, []);
        assert_eq!(frames(&journal(&mut host, true, T + 1)).len(), 1);
        // Later: kept on disk, and sent again only after the wait.
        assert_eq!(unit_result(&mut host, "later", T + 2), []);
        assert_eq!(outbox.waiting(), 1);
        assert_eq!(host.connection.tick(T + 2 + UNITS_EVERY_MS), []);
        let again = units_of(&host.connection.tick(T + 2 + 2 * 60_000));
        assert_eq!(again.len(), 1, "{again:?}");
        assert_eq!(again[0]["unit"], UNIT);
        // Taken: gone from the outbox and the disk, and nothing is sent after it.
        assert_eq!(unit_result(&mut host, "taken", T + 3 * 60_000), []);
        assert_eq!(outbox.waiting(), 0);
        assert!(!dir.path().join("handover/outbox").join(format!("{UNIT_SESSION}.json")).exists());
        assert!(units_of(&host.connection.tick(T + 10 * 60_000)).is_empty());
        // Refused deletes the same way.
        let other = crate::hands::testing::TempDir::new("units-refused");
        let outbox = waiting_digest(&other);
        let (mut host, sent) = handing(&outbox, AFTER_HANDOVER);
        assert_eq!(sent, []);
        assert_eq!(frames(&journal(&mut host, true, T + 1)).len(), 1);
        assert_eq!(unit_result(&mut host, "refused", T + 2), []);
        assert_eq!(outbox.waiting(), 0);
        assert!(!other.path().join("handover/outbox").join(format!("{UNIT_SESSION}.json")).exists());
    }

    #[test]
    fn what_changed_while_away_is_told_after_the_next_host_hello_and_nothing_older() {
        let mut host = Host::open();
        lists_code(&mut host);
        host.frame(1, r#"{"v":1,"type":"welcome","minor":85,"latestSeq":0}"#, T);
        host.connection.closed(1, 1006, T + 1);
        // Away: a run works, then waits; a request opens and another opens and is settled; a second run ends.
        let other = "r1111111111111111";
        host.connection.code(state_report(RUN, CodeState::Working));
        host.connection.code(request_report(REQUEST));
        host.connection.code(request_report("BBBBBBBBBBBBBBBBBBBBBB"));
        host.connection.code(settled_report("BBBBBBBBBBBBBBBBBBBBBB"));
        host.connection.code(state_report(RUN, CodeState::Asking));
        host.connection.code(state_report(other, CodeState::Ended));
        let (_, after) = host.reconnect_at(T + 1, 85);
        let after = frames(&after);
        assert_eq!(after[0]["type"], "host_hello");
        let codes: Vec<(String, String)> = after[1..]
            .iter()
            .map(|frame| {
                (
                    frame["event"].as_str().expect("event").to_owned(),
                    frame["state"].as_str().or(frame["request"].as_str()).expect("state or request").to_owned(),
                )
            })
            .collect();
        assert_eq!(codes, [("state".into(), "asking".into()), ("state".into(), "ended".into()), ("request".into(), REQUEST.into())], "{after:?}");
        // The same connection tells nothing again.
        assert_eq!(host.connection.tick(T + 2), []);
        // A state is told once: after another reconnect only the request still open is, and a state that went out live is not held at all.
        host.connection.code(state_report(RUN, CodeState::Waiting));
        let attempt = host.attempt();
        host.connection.closed(attempt, 1006, T + 3);
        let (_, again) = host.reconnect_at(T + 3, 85);
        let again = frames(&again);
        assert_eq!(again.iter().map(|frame| frame["type"].as_str().expect("type")).collect::<Vec<_>>(), ["host_hello", "host_code"], "{again:?}");
        assert_eq!(again[1]["request"], REQUEST);
    }

    fn numbered(mut report: HostCode, seq: u64) -> HostCode {
        report.seq = Some(seq);
        report
    }

    fn result_report(run: &str, seq: u64) -> HostCode {
        serde_json::from_value(json!({"run": run, "event": "result", "cursor": 7, "exit": 0, "text": "All done.", "seq": seq})).expect("a report")
    }

    // Rules 882 and 884: the number a report was made with goes with it, live and when it is told again, and only to a server of minor 91.
    #[test]
    fn a_report_keeps_the_number_it_was_made_with_when_it_is_told_again_and_loses_it_below_minor_91() {
        let mut host = Host::new().0;
        lists_code(&mut host);
        host.frame(1, r#"{"v":1,"type":"welcome","minor":91,"latestSeq":0}"#, T);
        let live = frames(&host.connection.code(numbered(state_report(RUN, CodeState::Working), 1)));
        assert_eq!(live[0]["seq"], 1);
        host.connection.closed(1, 1006, T + 1);
        // Away, the host goes on numbering; the state told afterwards is the latest, with its own number, and the request keeps its.
        host.connection.code(numbered(state_report(RUN, CodeState::Asking), 2));
        host.connection.code(numbered(request_report(REQUEST), 3));
        host.connection.code(numbered(state_report(RUN, CodeState::Waiting), 4));
        let (_, after) = host.reconnect_at(T + 1, 91);
        let after = frames(&after);
        let told: Vec<(String, u64)> =
            after[1..].iter().map(|frame| (frame["event"].as_str().expect("event").to_owned(), frame["seq"].as_u64().expect("a number"))).collect();
        assert_eq!(told, [("state".to_owned(), 4), ("request".to_owned(), 3)], "{after:?}");
        // The same reports to a server of minor 90 carry no number (it would refuse the member).
        let mut old = Host::new().0;
        lists_code(&mut old);
        old.frame(1, r#"{"v":1,"type":"welcome","minor":90,"latestSeq":0}"#, T);
        let live = frames(&old.connection.code(numbered(state_report(RUN, CodeState::Working), 9)));
        assert_eq!(live, [json!({"v": 1, "type": "host_code", "run": RUN, "event": "state", "state": "working", "cursor": 3})]);
        old.connection.closed(1, 1006, T + 1);
        old.connection.code(numbered(request_report(REQUEST), 10));
        let (_, after) = old.reconnect_at(T + 1, 90);
        let after = frames(&after);
        assert_eq!(after.len(), 2);
        assert!(after[1].get("seq").is_none(), "{after:?}");
    }

    // Rules 883 and 884: a run's result goes once, after its end, to a server that reads it; one that was away is told after the next
    // host_hello; a server below minor 91 is told none, now or later.
    #[test]
    fn a_runs_result_is_told_after_its_end_held_for_a_server_that_was_away_and_never_sent_below_minor_91() {
        let mut host = Host::new().0;
        lists_code(&mut host);
        host.frame(1, r#"{"v":1,"type":"welcome","minor":91,"latestSeq":0}"#, T);
        let live = frames(&host.connection.code(result_report(RUN, 5)));
        assert_eq!(live, [json!({"v": 1, "type": "host_code", "run": RUN, "event": "result", "cursor": 7, "exit": 0, "text": "All done.", "seq": 5})]);
        // Away, a run ends: its state and its result are told after the next host_hello, in that order, once.
        host.connection.closed(1, 1006, T + 1);
        let other = "r1111111111111111";
        host.connection.code(numbered(state_report(other, CodeState::Ended), 1));
        host.connection.code(result_report(other, 2));
        let (_, after) = host.reconnect_at(T + 1, 91);
        let after = frames(&after);
        let told: Vec<(&str, u64)> =
            after[1..].iter().map(|frame| (frame["event"].as_str().expect("event"), frame["seq"].as_u64().expect("a number"))).collect();
        assert_eq!(told, [("state", 1), ("result", 2)], "{after:?}");
        let attempt = host.attempt();
        host.connection.closed(attempt, 1006, T + 3);
        let (_, again) = host.reconnect_at(T + 3, 91);
        assert_eq!(frames(&again).len(), 1, "told once");
        // A server of minor 90 is sent none: neither live nor after a reconnect, whether the result came while it was connected or away.
        let mut old = Host::new().0;
        lists_code(&mut old);
        old.frame(1, r#"{"v":1,"type":"welcome","minor":90,"latestSeq":0}"#, T);
        assert_eq!(old.connection.code(result_report(RUN, 1)), []);
        old.connection.closed(1, 1006, T + 1);
        old.connection.code(result_report(other, 2));
        let (_, after) = old.reconnect_at(T + 1, 90);
        assert_eq!(frames(&after).len(), 1, "only the host_hello");
    }

    #[test]
    fn a_server_below_85_is_told_no_host_code_after_reconnecting() {
        let mut host = Host::new().0;
        host.connection.code(request_report(REQUEST));
        host.connection.closed(1, 1006, T + 1);
        let (_, after) = host.reconnect(T + 1);
        assert_eq!(frames(&after).len(), 1, "only the host_hello");
    }

    #[test]
    fn the_held_reports_are_bounded_and_forgotten_with_the_link() {
        let mut host = Host::new().0;
        host.frame(1, r#"{"v":1,"type":"welcome","minor":85,"latestSeq":0}"#, T);
        for number in 0..(super::MAX_CODE_STATES + 20) {
            host.connection.code(state_report(&format!("r{number:016x}"), CodeState::Working));
        }
        for number in 0..(super::MAX_CODE_REQUESTS + 5) {
            host.connection.code(request_report(&format!("{number:022}")));
        }
        assert_eq!(host.connection.code_states.len(), super::MAX_CODE_STATES);
        assert_eq!(host.connection.code_requests.len(), super::MAX_CODE_REQUESTS);
        host.connection.leave();
        assert!(host.connection.code_states.is_empty() && host.connection.code_requests.is_empty());
    }

    fn command_report(call: &str, seq: u64) -> HostCode {
        serde_json::from_value(json!({"run": RUN, "event": "command", "call": call, "command": "tasks list", "seq": seq})).expect("a report")
    }

    fn over_report(call: &str, seq: u64) -> HostCode {
        serde_json::from_value(json!({"run": RUN, "event": "command_over", "call": call, "seq": seq})).expect("a report")
    }

    /// The host lists `code_command_result` as well, the op the server answers a command with.
    fn lists_commands(host: &mut Host) {
        let label = Label::from_name("Studio Mac").expect("a label");
        host.connection.set_status(Status::new(HostState::Ready, &["status", "code_run", "code_command_result"], label), T);
    }

    const CALL_A: &str = "AAAAAAAAAAAAAAAAAAAAAA";
    const CALL_B: &str = "BBBBBBBBBBBBBBBBBBBBBB";

    // Rules 1036 and 1037: a command goes at once to a server of minor 210, is told again with its number after a reconnect while it is open, and its
    // end is told once and forgets it.
    #[test]
    fn a_command_goes_at_once_is_told_again_after_a_reconnect_while_open_and_forgotten_when_over() {
        let mut host = Host::new().0;
        lists_commands(&mut host);
        assert!(!host.connection.takes_commands(), "no welcome yet");
        host.frame(1, r#"{"v":1,"type":"welcome","minor":210,"latestSeq":0}"#, T);
        assert!(host.connection.takes_commands());
        let live = frames(&host.connection.code(command_report(CALL_A, 3)));
        assert_eq!(live, [json!({"v": 1, "type": "host_code", "run": RUN, "event": "command", "call": CALL_A, "command": "tasks list", "seq": 3})]);
        host.connection.code(command_report(CALL_B, 4));
        // The link drops; both calls are open, and one ends while away.
        host.connection.closed(1, 1006, T + 1);
        assert!(!host.connection.takes_commands());
        assert_eq!(host.connection.code(over_report(CALL_B, 5)), []);
        let (_, after) = host.reconnect_at(T + 1, 210);
        let after = frames(&after);
        let told: Vec<(&str, &str)> = after[1..].iter().map(|frame| (frame["event"].as_str().expect("event"), frame["call"].as_str().expect("call"))).collect();
        assert_eq!(told, [("command", CALL_A)], "{after:?}");
        assert_eq!(after[1]["seq"], 3, "the number it was made with");
        // Its end goes at once and forgets it: a later reconnect tells nothing.
        let ended = frames(&host.connection.code(over_report(CALL_A, 6)));
        assert_eq!(ended, [json!({"v": 1, "type": "host_code", "run": RUN, "event": "command_over", "call": CALL_A, "seq": 6})]);
        let attempt = host.attempt();
        host.connection.closed(attempt, 1006, T + 3);
        let (_, again) = host.reconnect_at(T + 3, 210);
        assert_eq!(frames(&again).len(), 1, "only the host_hello");
    }

    #[test]
    fn a_command_is_never_told_to_a_server_below_minor_205_or_to_a_host_without_the_op() {
        let mut old = Host::new().0;
        lists_commands(&mut old);
        old.frame(1, r#"{"v":1,"type":"welcome","minor":209,"latestSeq":0}"#, T);
        assert!(!old.connection.takes_commands());
        assert_eq!(old.connection.code(command_report(CALL_A, 1)), []);
        assert_eq!(old.connection.code(over_report(CALL_A, 2)), []);
        old.connection.code(command_report(CALL_B, 3));
        old.connection.closed(1, 1006, T + 1);
        let (_, after) = old.reconnect_at(T + 1, 209);
        assert_eq!(frames(&after).len(), 1, "only the host_hello");
        // A host that does not list the op cannot be answered.
        let mut plain = Host::new().0;
        lists_code(&mut plain);
        plain.frame(1, r#"{"v":1,"type":"welcome","minor":210,"latestSeq":0}"#, T);
        assert!(!plain.connection.takes_commands());
    }

    #[test]
    fn the_open_commands_are_bounded_and_forgotten_with_the_link() {
        let mut host = Host::new().0;
        lists_commands(&mut host);
        host.frame(1, r#"{"v":1,"type":"welcome","minor":210,"latestSeq":0}"#, T);
        for number in 0..(super::MAX_CODE_COMMANDS + 5) {
            host.connection.code(command_report(&format!("{number:022}"), number as u64 + 1));
        }
        assert_eq!(host.connection.code_commands.len(), super::MAX_CODE_COMMANDS);
        host.connection.leave();
        assert!(host.connection.code_commands.is_empty());
    }

    #[test]
    fn a_welcome_it_cant_take_closes_and_reconnects() {
        for welcome in [
            r#"{"v":1,"type":"welcome","minor":0,"latestSeq":0}"#,
            r#"{"v":1,"type":"welcome","minor":9999,"latestSeq":0}"#,
            r#"{"v":1,"type":"welcome","minor":1,"latestSeq":12}"#,
            r#"{"v":1,"type":"welcome","minor":1,"latestSeq":0,"activationKey":"AAAA"}"#,
            // One it can't read starts over at once, rather than waiting out the welcome's time.
            r#"{"v":1,"type":"welcome","minor":1,"latestSeq":0,"extra":true}"#,
            r#"{"v":1,"type":"welcome","minor":1,"latestSeq":-1}"#,
            "not json",
        ] {
            let (mut host, _) = Host::new();
            assert_eq!(host.frame(1, welcome, T), [Action::Close { attempt: 1, code: 1002 }], "{welcome}");
            assert_eq!(host.connection.state(), State::Offline);
            assert_eq!(host.connection.next_tick(), Some(T + FIRST_RETRY_MS));
        }
    }

    // Where the newest head names this Mac as the home, the host connects to the runtime on this Mac and nowhere else, with no token (the
    // device-host spec, rule 89): an edge socket open is closed, and the next attempt is the local one at once.
    #[test]
    fn connects_to_the_runtime_on_this_mac_with_no_token_while_the_head_names_it_the_home() {
        let mut host = Host::open();
        let moved = host.connection.route(Route::Local, 1, T + 10);
        assert_eq!(moved, [Action::Close { attempt: 1, code: 1000 }, Action::OpenLocal { attempt: 2 }]);
        assert!(!host.connection.wants_token(), "the runtime takes no token");
        assert_eq!(host.connection.state(), State::Connecting);
        let hello = host.connection.opened(2, T + 11);
        assert!(texts(&hello)[0].contains(r#""type":"hello""#));
        assert_eq!(host.welcome(2, T + 12).len(), 1);
        assert_eq!(host.connection.state(), State::Online);
        // A drop is tried again locally, after the usual wait, with no token asked for: never the edge.
        assert_eq!(host.connection.closed(2, 1006, T + 20_000), []);
        let at = host.connection.next_tick().expect("a retry");
        assert_eq!(host.connection.tick(at), [Action::OpenLocal { attempt: 3 }]);
        // A socket that doesn't open (no door: the runtime isn't listening) is tried again later, locally too.
        assert_eq!(host.connection.failed(3, Failure::Unreachable, at + 1), []);
        let again = host.connection.next_tick().expect("a retry");
        assert_eq!(host.connection.tick(again), [Action::OpenLocal { attempt: 4 }]);
        // The same route again changes nothing.
        assert_eq!(host.connection.route(Route::Local, 1, again + 1), []);
    }

    // The runtime refuses only a proof that isn't the home device's: the host keeps its link and tries nothing more until the device or the
    // head the window names changes (rule 92), where on the edge the same close would unlink it.
    #[test]
    fn a_proof_the_runtime_refused_holds_the_host_back_until_a_newer_head_with_its_link_kept() {
        let mut host = Host::open();
        host.connection.route(Route::Local, 1, T + 10);
        host.connection.opened(2, T + 11);
        host.welcome(2, T + 12);
        assert_eq!(host.connection.closed(2, CLOSE_POLICY, T + 13), []);
        assert_eq!(host.connection.state(), State::Offline);
        assert_eq!(host.connection.next_tick(), None, "nothing is tried by itself");
        assert_eq!(host.connection.tick(T + 3_600_000), []);
        assert_eq!(host.connection.route(Route::Local, 1, T + 3_600_001), [], "the same head names nothing new");
        assert_eq!(host.connection.route(Route::Local, 2, T + 3_600_002), [Action::OpenLocal { attempt: 3 }]);
        assert!(host.connection.identity.is_some(), "the link is kept");
    }

    // A head that names another device as the home links nowhere, and the relay's `home_update_needed` (a head that changed meanwhile) holds
    // the host back from the edge until a newer head: neither tries another address (rule 89; client protocol, rule 957).
    #[test]
    fn links_nowhere_while_another_computer_is_the_home_or_the_relay_says_so() {
        let mut host = Host::open();
        assert_eq!(host.connection.route(Route::Nowhere, 1, T + 10), [Action::Close { attempt: 1, code: 1000 }]);
        assert_eq!(host.connection.state(), State::Elsewhere);
        assert_eq!(host.connection.next_tick(), None);
        assert_eq!(host.connection.tick(T + 3_600_000), []);

        let (mut refused, _) = Host::new();
        let error = r#"{"v":1,"type":"error","code":"home_update_needed","version":"1.111"}"#;
        assert_eq!(refused.frame(1, error, T + 5), [Action::Close { attempt: 1, code: 1000 }]);
        assert_eq!(refused.connection.state(), State::Elsewhere);
        assert_eq!(refused.connection.closed(1, CLOSE_POLICY, T + 6), [], "the relay's close unlinks nothing");
        assert!(refused.connection.identity.is_some());
        assert_eq!(refused.connection.next_tick(), None);
        let token = token_until(&refused.link, T + 600_000);
        assert_eq!(refused.connection.token(token, T + 7), [], "a fresh token alone tries nothing");
        // A newer head that names no home tries the edge again; one that names this Mac goes to its runtime.
        let back = refused.connection.route(Route::Edge, 1, T + 8);
        assert!(matches!(back.as_slice(), [Action::Open { attempt: 2, .. }]), "{back:?}");
        assert_eq!(refused.connection.route(Route::Local, 2, T + 9), [Action::Close { attempt: 2, code: 1000 }, Action::OpenLocal { attempt: 3 }]);
    }

    #[test]
    fn the_first_refusal_stops_every_call_and_run_at_once_and_keeps_only_the_link() {
        let mut host = Host::open();
        host.call("call-1", T + 1);
        host.call("call-2", T + 1);
        // The connection drops while both are still unanswered, and the host's next host_hello is refused.
        host.connection.closed(1, 1006, T + 2);
        let (at, _) = host.reconnect(T + 2);
        // Forgotten or removed from another device, or only held back for a while: either way the person's word is that the Mac stops now. Every
        // call running or queued is cancelled and the runs end, in the same moment as the refusal, not a minute later.
        let refused = host.connection.closed(2, CLOSE_POLICY, at + 1);
        assert_eq!(
            refused,
            [
                Action::Cancel { call_id: String::from("call-1"), reason: CancelReason::Stopped },
                Action::Cancel { call_id: String::from("call-2"), reason: CancelReason::Stopped },
                Action::StopActing,
            ]
        );
        assert_eq!(host.connection.state(), State::Offline, "the link stays, for the recheck");
        // What was stopped sends nothing: no result goes to a server that refused the host.
        assert_eq!(host.connection.answer(done("call-1"), at + 3), []);
        assert_eq!(host.connection.answer(done("call-2"), at + 3), []);
        // Only the recheck is left to do, after its long wait, and it asks for the same identity.
        let (again, opened) = host.reconnect_within(at + 1, 1, REFUSAL_RECHECK_MS + LAST_RETRY_MS);
        assert!(again >= at + 1 + REFUSAL_RECHECK_MS);
        assert!(matches!(opened.as_slice(), [Action::Send { .. }]), "its host_hello again: {opened:?}");
    }

    #[test]
    fn not_linked_after_a_second_1008_answering_host_hello() {
        let mut host = Host::open();
        host.call("call-1", T + 1);
        host.connection.closed(1, 1006, T + 2);
        let (at, _) = host.reconnect(T + 2);
        // The server took the first host_hello, and refuses the second: this host was unlinked from another device meanwhile, or the server holds
        // something back for a while. The calls stop at once; the link stays for the recheck.
        let first = host.connection.closed(2, CLOSE_POLICY, at + 1);
        assert_eq!(first, [Action::Cancel { call_id: String::from("call-1"), reason: CancelReason::Stopped }, Action::StopActing]);
        assert_eq!(host.connection.state(), State::Offline);
        assert!(host.connection.next_tick().is_some_and(|due| due >= at + 1 + REFUSAL_RECHECK_MS), "the wait before the second try is the long one");
        // Another refusal after that wait, on a connection that was taken: now it is not linked.
        let (again, _) = host.reconnect_within(at + 1, 1, REFUSAL_RECHECK_MS + LAST_RETRY_MS);
        let refused = host.connection.closed(3, CLOSE_POLICY, again + 1);
        assert_eq!(refused, [Action::NotLinked]);
        assert_eq!(host.connection.state(), State::NotLinked);
        assert_eq!(host.connection.next_tick(), None, "it never reconnects by itself");
        assert_eq!(host.connection.tick(again + 3_600_000), []);
        assert_eq!(host.connection.token(token_until(&host.link, again + 600_000), again + 10), [], "a token alone doesn't connect it");
        // Its result goes nowhere.
        assert_eq!(host.connection.answer(done("call-1"), again + 20), []);
        // Only a new link, with a new identity, connects again.
        let mut fresh = [2; 48];
        fresh[0] = 3;
        assert_eq!(host.connection.link(Identity::from_random(&fresh).expect("an identity"), again + 30), [Action::WantToken]);
    }

    #[test]
    fn a_refusal_the_server_took_back_leaves_the_link_and_the_next_one_counts_from_nothing() {
        let mut host = Host::open();
        assert_eq!(host.connection.closed(1, CLOSE_POLICY, T + 1), [Action::StopActing]);
        assert_eq!(host.connection.state(), State::Offline);
        // The server takes the host after the wait: its first frame settles the connection, and a refusal long after counts for the first again.
        let (at, _) = host.reconnect_within(T + 1, 1, REFUSAL_RECHECK_MS + LAST_RETRY_MS);
        host.frame(host.attempt(), PONG, at + 1);
        host.connection.tick(at + REFUSAL_WITHIN_MS);
        assert_eq!(host.connection.closed(2, 1006, at + 2 * REFUSAL_WITHIN_MS), []);
        let (later, _) = host.reconnect(at + 2 * REFUSAL_WITHIN_MS);
        assert_eq!(host.connection.closed(3, CLOSE_POLICY, later + 1), [Action::StopActing], "one refusal, not the second of two");
        assert_eq!(host.connection.state(), State::Offline);
    }

    #[test]
    fn a_policy_close_that_is_no_refusal_drops_the_token_it_was_made_with() {
        // An expired session closes with 1008 after the identity passed: the same token would be refused again, so the page is asked for a new one.
        let mut host = Host::open();
        host.connection.tick(T + REFUSAL_WITHIN_MS);
        assert_eq!(host.connection.closed(1, CLOSE_POLICY, T + REFUSAL_WITHIN_MS + 1), []);
        let at = host.connection.next_tick().expect("a retry");
        assert_eq!(host.connection.tick(at), [Action::WantToken]);
        assert!(host.connection.wants_token());
    }

    #[test]
    fn a_nudge_connects_now_with_the_waits_started_over_and_probes_an_open_connection() {
        // waiting out a long backoff: the Mac woke, so it tries at once
        let mut host = Host::open();
        for _ in 0..4 {
            host.connection.closed(host.attempt(), 1006, T + 1);
            let (_, _) = host.reconnect(T + 1);
        }
        host.connection.closed(host.attempt(), 1006, T + 100);
        assert!(host.connection.next_tick().is_some_and(|due| due > T + 100));
        let sent = host.connection.nudge(T + 101);
        let [Action::Open { .. }] = sent.as_slice() else { panic!("a nudge connects at once, got {sent:?}") };
        assert_eq!(host.connection.state(), State::Connecting);
        // a connection still opening is dropped for a new one, with the waits at their first
        let dropped = host.connection.nudge(T + 102);
        assert!(matches!(dropped.as_slice(), [Action::Close { .. }]), "{dropped:?}");
        assert!(host.connection.next_tick().is_some_and(|due| due <= T + 102 + 2 * FIRST_RETRY_MS));

        // an open connection is probed: a ping now, and no answer within the probe's time drops it
        let mut host = Host::open();
        host.frame(host.attempt(), PONG, T + 1);
        assert_eq!(texts(&host.connection.nudge(T + 5)), [PING]);
        assert_eq!(host.connection.next_tick(), Some(T + 5 + PROBE_WITHIN_MS));
        let closed = host.connection.tick(T + 5 + PROBE_WITHIN_MS);
        assert!(matches!(closed.as_slice(), [Action::Close { .. }]), "{closed:?}");
        assert_eq!(host.connection.state(), State::Offline);
        // one that answers the probe stays
        let mut host = Host::open();
        assert_eq!(texts(&host.connection.nudge(T + 5)), [PING]);
        host.frame(host.attempt(), PONG, T + 6);
        assert_eq!(host.connection.state(), State::Online);
        host.connection.tick(T + 5 + PROBE_WITHIN_MS);
        assert_eq!(host.connection.state(), State::Online, "an answered probe leaves it open");
    }

    #[test]
    fn the_waits_start_over_after_a_wake_so_a_first_attempt_that_fails_is_tried_again_soon() {
        // four failures in a row grow the wait, as they do while the Mac sleeps with no network
        let mut host = Host::open();
        for _ in 0..4 {
            host.connection.closed(host.attempt(), 1006, T + 1);
            let (_, _) = host.reconnect(T + 1);
        }
        host.connection.closed(host.attempt(), 1006, T + 100);
        let grown = host.connection.next_tick().expect("a retry");
        assert!(grown > T + 100 + 2 * FIRST_RETRY_MS, "the wait has grown, or the check below proves nothing");
        // it wakes and tries at once; that first attempt fails too, because the network is not back yet
        assert!(matches!(host.connection.nudge(T + 101).as_slice(), [Action::Open { .. }]));
        host.connection.closed(host.attempt(), 1006, T + 102);
        // the wait is the first one again, not the grown one
        assert!(host.connection.next_tick().is_some_and(|due| due <= T + 102 + FIRST_RETRY_MS), "{:?}", host.connection.next_tick());
    }

    #[test]
    fn a_nudge_never_cuts_short_the_wait_to_confirm_a_refusal_nor_wakes_a_host_that_is_not_linked() {
        let mut host = Host::open();
        host.connection.closed(1, CLOSE_POLICY, T + 1);
        let due = host.connection.next_tick();
        assert_eq!(host.connection.nudge(T + 2), []);
        assert_eq!(host.connection.next_tick(), due);
        let mut idle = Connection::new(status(HostState::Ready), 7);
        assert_eq!(idle.nudge(T), []);
        assert_eq!(idle.state(), State::NotLinked);
    }

    #[test]
    fn every_other_close_keeps_the_backoff() {
        // 1008 before host_hello, or once the server took it, is no refusal of the host's identity: a rate limit, an expired session.
        let (mut host, _) = Host::new();
        assert_eq!(host.connection.closed(1, CLOSE_POLICY, T + 1), []);
        assert_eq!(host.connection.state(), State::Offline);

        let mut host = Host::open();
        host.connection.tick(T + REFUSAL_WITHIN_MS);
        assert_eq!(host.connection.closed(1, CLOSE_POLICY, T + REFUSAL_WITHIN_MS + 1), []);
        assert_eq!(host.connection.state(), State::Offline);

        // A frame only an open connection gets settles it before the window ends; a late close needs no tick either.
        let mut host = Host::open();
        host.call("call-1", T + 1);
        assert_eq!(host.connection.closed(1, CLOSE_POLICY, T + 2), []);
        let mut host = Host::open();
        assert_eq!(host.connection.closed(1, CLOSE_POLICY, T + REFUSAL_WITHIN_MS), []);
        assert_eq!(host.connection.state(), State::Offline);

        for code in [1000, 1001, 1002, 1006, 1011] {
            let mut host = Host::open();
            assert_eq!(host.connection.closed(1, code, T + 1), [], "{code}");
            assert_eq!(host.connection.state(), State::Offline, "{code}");
        }
    }

    #[test]
    fn a_clock_that_went_back_fails_closed() {
        let mut host = Host::open();
        host.call("call-1", T + 1);
        let first = texts(&host.connection.answer(done("call-1"), T + 2)).concat();
        // Kept results stay, so the call repeated still runs nothing.
        assert_eq!(host.connection.tick(T - 3_600_000), []);
        assert_eq!(texts(&host.call("call-1", T - 3_600_000)), [first.as_str()]);
        // A 1008 before the host can tell how long ago it said host_hello counts as a refusal.
        let mut host = Host::open();
        // (the first refusal waits for its confirmation; the wait runs on the forward clock, so a clock that went back stalls nothing)
        assert_eq!(host.connection.closed(1, CLOSE_POLICY, T - 1), [Action::StopActing]);
        assert_eq!(host.connection.state(), State::Offline);
    }

    #[test]
    fn reconnect_backoff_bounds() {
        let mut waits = Vec::new();
        for seed in [1, 2, 3] {
            let (mut host, _) = Host::new();
            host.connection = Connection::new(status(HostState::Ready), seed);
            host.connection.link(host.identity.clone(), T);
            let mut now = T;
            let mut token = token_until(&host.link, T + 3_000_000);
            for _ in 0..12 {
                let actions = host.connection.token(token.clone(), now);
                let [Action::Open { attempt, .. }] = actions.as_slice() else { panic!("expected to open, got {actions:?}") };
                assert_eq!(host.connection.failed(*attempt, Failure::Unreachable, now), []);
                let until = host.connection.next_tick().expect("a retry");
                waits.push((seed, until - now));
                now = until;
                token = token_until(&host.link, now + 3_000_000);
            }
        }
        for (_, wait) in &waits {
            assert!((FIRST_RETRY_MS..=LAST_RETRY_MS).contains(wait), "{wait}");
        }
        let firsts: Vec<u64> = waits.iter().step_by(12).map(|(_, wait)| *wait).collect();
        assert_eq!(firsts, [FIRST_RETRY_MS; 3]);
        let lasts: Vec<u64> = waits.iter().skip(11).step_by(12).map(|(_, wait)| *wait).collect();
        assert!(lasts.iter().all(|wait| *wait >= LAST_RETRY_MS / 2), "{lasts:?}");
        assert!(lasts[0] != lasts[1] || lasts[1] != lasts[2], "jitter: {lasts:?}");

        // Once a connection settles, the next close waits the shortest time again.
        let mut host = Host::open();
        host.connection.closed(1, 1006, T + 1);
        let (at, _) = host.reconnect(T + 1);
        host.connection.tick(at + REFUSAL_WITHIN_MS);
        host.connection.closed(host.attempt(), 1011, at + REFUSAL_WITHIN_MS + 1);
        assert_eq!(host.connection.next_tick(), Some(at + REFUSAL_WITHIN_MS + 1 + FIRST_RETRY_MS));
    }

    // A connection the server took and dropped moments later didn't work, whatever came on it: one frame mustn't bring back the shortest wait.
    #[test]
    fn a_connection_dropped_soon_after_it_opened_keeps_the_waits_growing() {
        let mut host = Host::open();
        let mut now = T;
        let mut waits = Vec::new();
        for _ in 0..8 {
            let attempt = host.attempt();
            assert_eq!(host.frame(attempt, r#"{"v":1,"type":"host_pause"}"#, now + 1), [Action::Pause]);
            host.connection.closed(attempt, 1011, now + 2);
            let (at, _) = host.reconnect(now + 2);
            waits.push(at - (now + 2));
            now = at;
        }
        assert_eq!(waits[0], FIRST_RETRY_MS);
        assert!(waits.windows(2).all(|pair| pair[1] >= pair[0] / 2), "{waits:?}");
        assert!(waits[7] >= LAST_RETRY_MS / 2, "{waits:?}");
        // One that stayed up past the window worked, though no tick came in between.
        host.connection.closed(host.attempt(), 1011, now + REFUSAL_WITHIN_MS);
        assert_eq!(host.connection.next_tick(), Some(now + REFUSAL_WITHIN_MS + FIRST_RETRY_MS));
    }

    #[test]
    fn a_1005_that_dropped_early_gets_the_ordinary_wait() {
        let mut host = Host::open();
        host.connection.closed(1, 1005, T + 1);
        let wait = host.connection.next_tick().expect("a retry") - (T + 1);
        assert!(wait >= FIRST_RETRY_MS, "{wait}");
    }

    #[test]
    fn an_upgrade_the_edge_answers_with_a_5xx_or_429_keeps_the_token_and_retries_without_asking() {
        for code in [429, 500, 502, 503, 504] {
            assert_eq!(Failure::from_status(code), Failure::Unavailable, "{code}");
            let (link, token) = linked(1);
            let mut connection = Connection::new(status(HostState::Ready), 7);
            connection.link(link.identity().cloned().expect("an identity"), T);
            connection.token(token, T);
            assert_eq!(connection.failed(1, Failure::from_status(code), T), []);
            assert!(!connection.wants_token(), "{code}");
            let tick = connection.next_tick().expect("a retry");
            assert!(matches!(connection.tick(tick).as_slice(), [Action::Open { attempt: 2, .. }]), "{code}: the same token is offered again");
        }
    }

    #[test]
    fn an_upgrade_the_edge_answers_with_401_or_403_drops_the_token() {
        for code in [401, 403] {
            assert_eq!(Failure::from_status(code), Failure::Refused, "{code}");
            let (link, token) = linked(1);
            let mut connection = Connection::new(status(HostState::Ready), 7);
            connection.link(link.identity().cloned().expect("an identity"), T);
            connection.token(token, T);
            assert_eq!(connection.failed(1, Failure::from_status(code), T), []);
            let tick = connection.next_tick().expect("a retry");
            assert_eq!(connection.tick(tick), [Action::WantToken], "{code}");
        }
    }

    #[test]
    fn a_failed_attempt_logs_a_kind_word_and_never_the_token() {
        let (_, token) = linked(1);
        let text = token.text().to_string();
        for failure in [Failure::Unreachable, Failure::Refused, Failure::Unavailable] {
            assert!(!failure.word().contains(&text), "{failure:?}");
            assert!(failure.word().chars().all(|c| c.is_ascii_lowercase()), "{failure:?}");
        }
    }

    #[test]
    fn a_refused_upgrade_asks_for_a_fresh_token() {
        let (link, token) = linked(1);
        let mut connection = Connection::new(status(HostState::Ready), 7);
        connection.link(link.identity().cloned().expect("an identity"), T);
        connection.token(token.clone(), T);
        assert_eq!(connection.failed(1, Failure::Refused, T), []);
        assert_eq!(connection.tick(T + FIRST_RETRY_MS), [Action::WantToken]);
        assert_eq!(connection.tick(T + FIRST_RETRY_MS + 1), [], "asked once");
        assert_eq!(connection.next_tick(), Some(T + FIRST_RETRY_MS + ASK_AGAIN_MS), "an ask nobody answers is made again");
        assert!(matches!(connection.token(token, T + 2000).as_slice(), [Action::Open { attempt: 2, .. }]));
        // A token about to expire isn't used either.
        let mut connection = Connection::new(status(HostState::Ready), 7);
        connection.link(link.identity().cloned().expect("an identity"), T);
        assert_eq!(connection.token(token_until(&link, T + TOKEN_MARGIN_MS), T), [Action::WantToken]);
    }

    #[test]
    fn a_token_ask_nobody_answers_is_made_again_until_one_comes() {
        let (link, token) = linked(1);
        let mut connection = Connection::new(status(HostState::Ready), 7);
        assert_eq!(connection.link(link.identity().cloned().expect("an identity"), T), [Action::WantToken]);
        assert_eq!(connection.next_tick(), Some(T + ASK_AGAIN_MS));
        assert_eq!(connection.tick(T + ASK_AGAIN_MS - 1), []);
        for round in 1..=5 {
            let at = T + ASK_AGAIN_MS * round;
            assert_eq!(connection.tick(at), [Action::WantToken], "round {round}");
            assert!(connection.wants_token());
        }
        assert!(matches!(connection.token(token, T + ASK_AGAIN_MS * 5 + 40).as_slice(), [Action::Open { .. }]), "the late answer connects at once");
    }

    #[test]
    fn pings_with_the_exact_text_in_each_phase_and_drops_a_silent_connection() {
        let (mut host, _) = Host::new();
        assert_eq!(texts(&host.connection.tick(T + PING_EVERY_MS)), [PING], "waiting for the welcome");
        assert_eq!(host.frame(1, PONG, T + PING_EVERY_MS + 5), []);
        host.welcome(1, T + 55_000);
        assert_eq!(texts(&host.connection.tick(T + 2 * PING_EVERY_MS)), [PING], "after host_hello, before the server sent anything");
        host.frame(1, PONG, T + 2 * PING_EVERY_MS + 5);
        assert_eq!(texts(&host.connection.tick(T + 3 * PING_EVERY_MS)), [PING], "open");
        assert_eq!(host.connection.state(), State::Online);
        // Nothing heard for a whole interval: dropped, though no close came.
        assert_eq!(host.connection.tick(T + 4 * PING_EVERY_MS), [Action::Close { attempt: 1, code: 1000 }]);
        assert_eq!(host.connection.state(), State::Offline);
        // The late close of that socket, or a frame on it, changes nothing.
        let (at, _) = host.reconnect(T + 4 * PING_EVERY_MS);
        assert_eq!(host.connection.closed(1, 1006, at + 1), []);
        assert_eq!(host.call("call-9", at + 2).len(), 1);
        assert_eq!(host.frame(1, r#"{"v":1,"type":"host_pause"}"#, at + 3), []);
        assert_eq!(host.connection.state(), State::Online);
    }

    #[test]
    fn gives_up_on_a_socket_or_welcome_that_never_comes() {
        let (link, token) = linked(1);
        let mut connection = Connection::new(status(HostState::Ready), 7);
        connection.link(link.identity().cloned().expect("an identity"), T);
        connection.token(token, T);
        assert_eq!(connection.tick(T + OPEN_WITHIN_MS), [Action::Close { attempt: 1, code: 1000 }]);
        // That socket opening late is closed at once.
        assert_eq!(connection.opened(1, T + OPEN_WITHIN_MS + 1), [Action::Close { attempt: 1, code: 1000 }]);
        assert_eq!(connection.state(), State::Offline);

        let (mut host, _) = Host::new();
        host.frame(1, PONG, T + 1);
        host.connection.tick(T + PING_EVERY_MS);
        host.frame(1, PONG, T + PING_EVERY_MS + 1);
        assert_eq!(host.connection.tick(T + WELCOME_WITHIN_MS), [Action::Close { attempt: 1, code: 1000 }]);
    }

    #[test]
    fn result_resent_after_host_hello() {
        let mut host = Host::open();
        assert!(matches!(host.call("call-1", T + 1).as_slice(), [Action::Call { read_at, .. }] if *read_at == T + 1));
        assert!(matches!(host.call("call-2", T + 2).as_slice(), [Action::Call { .. }]));
        // call-1 is answered on this connection, which then drops before the server read it; call-2 is answered while it is down.
        let sent = host.connection.answer(done("call-1"), T + 3);
        assert_eq!(texts(&sent), [r#"{"v":1,"type":"host_result","callId":"call-1","outcome":"done","text":"3 notes: milk, eggs, bread"}"#]);
        host.connection.closed(1, 1006, T + 4);
        assert_eq!(host.connection.answer(HostResult::cancelled("call-2"), T + 5), []);
        let (at, after) = host.reconnect(T + 5);
        let after = frames(&after);
        assert_eq!(after[0]["type"], "host_hello");
        let resent: Vec<&Value> = after[1..].iter().map(|frame| &frame["callId"]).collect();
        assert_eq!(resent, ["call-1", "call-2"]);
        assert!(after[1..].iter().all(|frame| frame["type"] == "host_result"));
        // Each went out on this connection: none is sent again while it stays.
        assert_eq!(texts(&host.connection.tick(at + 6)), Vec::<&str>::new());
    }

    #[test]
    fn repeated_call_answered_from_kept_result() {
        let mut host = Host::open();
        host.call("call-1", T + 1);
        // While it runs, the same call again starts nothing: its one result answers both.
        assert_eq!(host.call("call-1", T + 2), []);
        let first = texts(&host.connection.answer(done("call-1"), T + 3)).concat();
        // Answered: the repeated call gets the kept result, and runs nothing.
        assert_eq!(texts(&host.call("call-1", T + KEEP_RESULTS_MS + 2)), [first.as_str()]);
        // The result is kept for 10 minutes from its answer.
        host.connection.tick(T + 3 + KEEP_RESULTS_MS);
        assert!(matches!(host.call("call-1", T + 4 + KEEP_RESULTS_MS).as_slice(), [Action::Call { .. }]));
        // A result for a call this connection never handed out, or answered already, goes nowhere.
        assert_eq!(host.connection.answer(done("call-7"), T + 5), []);
    }

    // A server out of step can't make the host hold calls and results without end, nor forget one to make room for another.
    #[test]
    fn calls_and_results_held_are_bounded() {
        let mut host = Host::open();
        for at in 0..MAX_HELD {
            let id = format!("call-{at}");
            assert!(matches!(host.call(&id, T + 1).as_slice(), [Action::Call { .. }]), "{id}");
            if at % 2 == 0 {
                host.connection.answer(HostResult::cancelled(&id), T + 2);
            }
        }
        let refused = frames(&host.call("one-more", T + 3));
        assert_eq!(refused, [json!({"v": 1, "type": "host_result", "callId": "one-more", "outcome": "refused", "code": "rate_limited"})]);
        assert_eq!(host.connection.answer(done("one-more"), T + 3), [], "it never reached the queue");
        assert_eq!(texts(&host.call("call-0", T + 4)).len(), 1, "what was kept still answers");
        assert_eq!(host.call("call-1", T + 4), [], "and what runs still runs once");
        // Room comes back as kept results reach their 10 minutes.
        host.connection.tick(T + 2 + KEEP_RESULTS_MS);
        assert!(matches!(host.call("one-more", T + 3 + KEEP_RESULTS_MS).as_slice(), [Action::Call { .. }]));
    }

    // The parts of a big file would fill the table of kept answers, and a call past it is refused: they keep to a small ring of their own.
    #[test]
    fn the_parts_of_a_file_do_not_fill_the_table_and_only_the_last_few_are_kept() {
        let mut host = Host::open();
        for at in 0..MAX_HELD + 10 {
            let id = format!("part-{at}");
            assert!(matches!(host.part(&id, T + 1).as_slice(), [Action::Call { .. }]), "{id}");
            host.connection.answer(done(&id), T + 2);
        }
        // An ordinary call still runs, though far more than MAX_HELD parts were answered.
        assert!(matches!(host.call("ordinary", T + 3).as_slice(), [Action::Call { .. }]));
        // The last four parts answer a repeated call from what was kept; an older one runs again, which reads the same bytes.
        let last = MAX_HELD + 9;
        for at in last - 3..=last {
            assert_eq!(texts(&host.part(&format!("part-{at}"), T + 4)).len(), 1, "part-{at}");
        }
        assert!(matches!(host.part(&format!("part-{}", last - 4), T + 4).as_slice(), [Action::Call { .. }]));
    }

    #[test]
    fn the_kept_parts_are_sent_again_after_a_reconnect_and_the_ring_does_not_hold_other_answers_back() {
        let mut host = Host::open();
        host.call("ordinary", T + 1);
        host.connection.answer(done("ordinary"), T + 2);
        for at in 0..6 {
            let id = format!("part-{at}");
            host.part(&id, T + 3);
            host.connection.answer(done(&id), T + 4);
        }
        host.connection.closed(1, 1006, T + 5);
        let (_, sent) = host.reconnect(T + 6);
        let ids: Vec<String> = frames(&sent).iter().filter_map(|frame| frame["callId"].as_str().map(String::from)).collect();
        assert_eq!(ids.len(), 5, "{ids:?}");
        assert!(ids.contains(&String::from("ordinary")));
        assert!(!ids.contains(&String::from("part-0")) && !ids.contains(&String::from("part-1")), "{ids:?}");
    }

    // Change host-transcript-pictures: a picture is up to 295 parts, so its answered parts are a ring of `MAX_KEPT_PARTS` like a file's; if they were not,
    // a thread that scrolled past a few pictures would fill the table and every new call of any op would be refused.
    #[test]
    fn the_parts_of_a_transcripts_picture_are_kept_as_a_ring_and_never_fill_the_table() {
        let mut host = Host::open();
        host.call("ordinary", T + 1);
        host.connection.answer(done("ordinary"), T + 2);
        for at in 0..6 {
            let id = format!("picture-{at}");
            host.picture_part(&id, T + 3);
            host.connection.answer(done(&id), T + 4);
        }
        host.connection.closed(1, 1006, T + 5);
        let (_, sent) = host.reconnect(T + 6);
        let ids: Vec<String> = frames(&sent).iter().filter_map(|frame| frame["callId"].as_str().map(String::from)).collect();
        assert_eq!(ids.len(), 5, "{ids:?}");
        assert!(ids.contains(&String::from("ordinary")));
        assert!(!ids.contains(&String::from("picture-0")) && !ids.contains(&String::from("picture-1")), "{ids:?}");
        // More parts than the table holds, each answered: the next call of any op is still taken.
        for at in 0..(MAX_HELD + 50) {
            let id = format!("many-{at}");
            host.picture_part(&id, T + 10);
            host.connection.answer(done(&id), T + 11);
        }
        let taken = host.call("after", T + 12);
        assert!(taken.iter().any(|action| matches!(action, Action::Call { .. })), "refused as the table is full: {taken:?}");
    }

    #[test]
    fn a_result_the_server_would_refuse_answers_failed() {
        let mut host = Host::open();
        host.call("call-1", T + 1);
        let sent = host.connection.answer(HostResult::done("call-1", "x".repeat(MAX_RESULT_TEXT + 1), None), T + 2);
        assert_eq!(frames(&sent), [json!({"v": 1, "type": "host_result", "callId": "call-1", "outcome": "failed", "code": "failed"})]);
        host.call("call-2", T + 3);
        let unknown_code = HostResult::ended("call-2", Outcome::Refused, "Not Allowed", None);
        assert_eq!(frames(&host.connection.answer(unknown_code, T + 4))[0]["outcome"], "failed");
    }

    #[test]
    fn status_heartbeat_every_five_minutes() {
        let mut host = Host::open();
        host.frame(1, PONG, T + 1);
        let mut now = T;
        let mut heartbeats = Vec::new();
        while now < T + 3 * STATUS_EVERY_MS {
            now = host.connection.next_tick().expect("a tick");
            for frame in frames(&host.connection.tick(now)) {
                if frame["type"] == "host_status" {
                    heartbeats.push((now - T, frame));
                }
            }
            host.frame(host.attempt(), PONG, now);
        }
        let expected = json!({"v": 1, "type": "host_status", "state": "ready", "ops": ["status", "notes_search", "notes_add"], "label": "Studio Mac"});
        assert_eq!(heartbeats, [(STATUS_EVERY_MS, expected.clone()), (2 * STATUS_EVERY_MS, expected.clone()), (3 * STATUS_EVERY_MS, expected)]);

        // A change is said at once, and the next heartbeat comes five minutes after it.
        let paused = host.connection.set_status(status(HostState::Paused), now + 1000);
        assert_eq!(frames(&paused)[0]["state"], "paused");
        assert_eq!(host.connection.set_status(status(HostState::Paused), now + 2000), [], "no change, nothing said");
        let due = host.connection.tick(now + STATUS_EVERY_MS);
        assert!(frames(&due).iter().all(|frame| frame["type"] != "host_status"));
        host.frame(host.attempt(), PONG, now + STATUS_EVERY_MS);
        let due = host.connection.tick(now + STATUS_EVERY_MS + 1000);
        assert!(frames(&due).iter().any(|frame| frame["type"] == "host_status"));
        // Offline, a change waits for the next host_hello, which carries it.
        host.connection.closed(1, 1006, now + STATUS_EVERY_MS + 2000);
        assert_eq!(host.connection.set_status(status(HostState::Locked), now + STATUS_EVERY_MS + 2001), []);
        let (_, hello) = host.reconnect(now + STATUS_EVERY_MS + 2001);
        assert_eq!(frames(&hello)[0]["state"], "locked");
    }

    #[test]
    fn cancels_and_pauses_reach_the_queue() {
        let mut host = Host::open();
        host.call("call-1", T + 1);
        assert_eq!(
            host.frame(1, r#"{"v":1,"type":"host_cancel","callId":"call-1","reason":"stopped"}"#, T + 2),
            [Action::Cancel { call_id: String::from("call-1"), reason: CancelReason::Stopped }]
        );
        // A cancel for a call never had does nothing (rule 84).
        assert_eq!(host.frame(1, r#"{"v":1,"type":"host_cancel","callId":"call-9","reason":"budget"}"#, T + 3), []);
        assert_eq!(host.frame(1, r#"{"v":1,"type":"host_pause"}"#, T + 4), [Action::Pause]);
        // A pause right after host_hello, as the server sends one it kept, is taken too.
        let mut host = Host::open();
        assert_eq!(host.frame(1, r#"{"v":1,"type":"host_pause"}"#, T + 1), [Action::Pause]);
    }

    #[test]
    fn asks_are_told_and_told_again_after_reconnecting() {
        let mut host = Host::open();
        host.call("call-1", T + 1);
        let asking = frames(&host.connection.ask("call-1", AskEvent::Asking));
        assert_eq!(asking, [json!({"v": 1, "type": "host_event", "callId": "call-1", "event": "asking"})]);
        assert_eq!(host.connection.ask("call-9", AskEvent::Asking), [], "not a call of this connection's");
        host.connection.closed(1, 1006, T + 2);
        let (_, hello) = host.reconnect(T + 2);
        assert_eq!(frames(&hello)[1], json!({"v": 1, "type": "host_event", "callId": "call-1", "event": "asking"}));
        assert_eq!(frames(&host.connection.ask("call-1", AskEvent::Answered))[0]["event"], "answered");
    }

    #[test]
    fn drops_what_it_refuses_and_stops_for_another_major() {
        let mut host = Host::open();
        for text in [
            r#"{"v":1,"type":"host_call","callId":"call-1","op":"notes_search","args":{"query":null},"budgetMs":40000,"origin":"turn","work":"turn-7"}"#,
            r#"{"v":1,"type":"presence","state":"idle","since":1}"#,
            r#"{"v":1,"type":"error","code":"invalid_frame","version":"1.1"}"#,
            "not json",
        ] {
            assert_eq!(host.frame(1, text, T + 1), [], "{text}");
        }
        assert_eq!(host.connection.received(1, Message::Binary(12), T + 1), []);
        assert_eq!(host.connection.state(), State::Online);

        for text in [r#"{"v":1,"type":"error","code":"unsupported_version","version":"2.0"}"#, r#"{"v":2,"type":"host_pause"}"#] {
            let mut host = Host::open();
            host.call("call-1", T + 1);
            let actions = host.frame(1, text, T + 2);
            assert_eq!(
                actions,
                [Action::Close { attempt: 1, code: 1000 }, Action::Cancel { call_id: String::from("call-1"), reason: CancelReason::Stopped }, Action::Outdated]
            );
            assert_eq!(host.connection.state(), State::Outdated);
            assert_eq!(host.connection.next_tick(), None);
            assert_eq!(host.connection.closed(1, 1000, T + 3), []);
        }
    }

    #[test]
    fn leaving_says_host_leave_and_forgets_everything() {
        let mut host = Host::open();
        host.call("call-1", T + 1);
        host.call("call-2", T + 2);
        host.connection.answer(done("call-2"), T + 3);
        let actions = host.connection.leave();
        assert_eq!(texts(&actions), [r#"{"v":1,"type":"host_leave"}"#]);
        assert_eq!(
            &actions[1..],
            [Action::Close { attempt: 1, code: 1000 }, Action::Cancel { call_id: String::from("call-1"), reason: CancelReason::Stopped }]
        );
        assert_eq!(host.connection.state(), State::NotLinked);
        assert_eq!(host.connection.next_tick(), None, "nothing kept, nothing to reconnect");
        assert_eq!(host.connection.leave(), []);
        // Not connected, it can't say host_leave: it only forgets.
        let (mut host, _) = Host::new();
        assert_eq!(host.connection.leave(), [Action::Close { attempt: 1, code: 1000 }]);
    }

    /// A device the page named, as the signer reports it, that can be named again.
    struct Naming(std::sync::Mutex<Option<[u8; 16]>>);

    impl Naming {
        fn new(device: Option<[u8; 16]>) -> std::sync::Arc<Self> {
            std::sync::Arc::new(Self(std::sync::Mutex::new(device)))
        }

        fn name(&self, device: Option<[u8; 16]>) {
            *self.0.lock().unwrap_or_else(std::sync::PoisonError::into_inner) = device;
        }
    }

    impl crate::hands::sign::Sign for Naming {
        fn proof(&self, _: &str, _: &[u8], _: u64) -> Option<Vec<u8>> {
            self.device().map(|_| b"a host proof".to_vec())
        }

        fn can_sign(&self) -> bool {
            true
        }

        fn check(&self, _: &[u8], _: &super::HostCall, _: &str) -> Result<[u8; 32], super::Code> {
            Err(super::Code::CannotSign)
        }

        fn approve(&self, _: &[u8; 32], _: &str, _: u64) -> Result<(String, String), super::Code> {
            Err(super::Code::CannotSign)
        }

        fn device(&self) -> Option<[u8; 16]> {
            *self.0.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
        }
    }

    const A: [u8; 16] = [0xa1; 16];
    const B: [u8; 16] = [0xb2; 16];

    /// A linked host whose link was made under `made` (or under none known), signing as the device `signer` names, at `T`: the socket is
    /// not opened yet.
    fn host_under(made: Option<[u8; 16]>, signer: &std::sync::Arc<Naming>) -> (Host, Vec<Action>, EdgeToken) {
        let (link, token) = linked(1);
        let identity = link.identity().cloned().expect("an identity").with_device(made);
        let mut connection = Connection::new(status(HostState::Ready), 7);
        connection.sign_with(signer.clone());
        let started = connection.link(identity.clone(), T);
        (Host { connection, identity, link }, started, token)
    }

    // A link made under one device never presents another's proof: the edge pinned the link to the first, so the second would be refused
    // (`wrong_device`), twice in a row, and the host would forget its own link because of the person's own move.
    #[test]
    fn a_link_made_under_another_device_says_no_host_hello_and_is_never_refused() {
        let signer = Naming::new(Some(B));
        let (mut host, started, token) = host_under(Some(A), &signer);
        assert_eq!(started, [], "no socket, no token asked for");
        assert_eq!(host.connection.state(), State::Offline);
        assert!(!host.connection.wants_token(), "it waits for no token: a token would open nothing");
        assert_eq!(host.connection.token(token, T + 1), []);
        // However long it waits, and whatever wakes it, it says nothing and is refused by nobody.
        for step in 1..20_u64 {
            let at = T + step * 3_600_000;
            assert_eq!(host.connection.tick(at), []);
            assert_eq!(host.connection.nudge(at), []);
            assert_eq!(host.connection.route(Route::Edge, 0, at), []);
            assert_eq!(host.connection.state(), State::Offline);
            assert!(!host.connection.wants_token());
        }
        assert_eq!(host.connection.next_tick(), None);
        assert!(host.connection.identity.is_some(), "the link is kept");
        // The window names the link's own device again: it connects.
        signer.name(Some(A));
        let back = host.connection.reconsider(T + 30);
        assert!(matches!(back.as_slice(), [Action::Open { attempt: 1, .. }]), "the token it was given is still good: {back:?}");
        assert_eq!(host.connection.state(), State::Connecting);
    }

    #[test]
    fn a_device_changed_between_the_socket_and_the_welcome_closes_the_socket_without_a_host_hello() {
        let signer = Naming::new(Some(A));
        let (mut host, started, token) = host_under(Some(A), &signer);
        assert_eq!(started, [Action::WantToken]);
        assert!(matches!(host.connection.token(token, T).as_slice(), [Action::Open { attempt: 1, .. }]));
        host.connection.opened(1, T);
        signer.name(Some(B));
        let said = host.welcome(1, T + 1);
        assert_eq!(said, [Action::Close { attempt: 1, code: 1000 }]);
        assert!(texts(&said).is_empty());
        assert_eq!(host.connection.state(), State::Offline);
        assert_eq!(host.connection.closed(1, 1000, T + 2), []);
        assert_eq!(host.connection.tick(T + 3_600_000), []);
    }

    // Only a device change the host can see holds it: a link that records no device, and a signer that names none, connect as they did, and
    // a refusal of a same-device proof is still rule 78's.
    #[test]
    fn a_legacy_link_and_a_same_device_link_connect_and_are_forgotten_after_two_refusals_as_before() {
        for (made, named) in [(None, Some(B)), (Some(A), Some(A)), (Some(A), None), (None, None)] {
            let signer = Naming::new(named);
            let (mut host, _, token) = host_under(made, &signer);
            assert!(matches!(host.connection.token(token, T).as_slice(), [Action::Open { attempt: 1, .. }]), "{made:?} {named:?}");
            host.connection.opened(1, T);
            let sent = frames(&host.welcome(1, T + 1));
            assert_eq!(sent[0]["type"], json!("host_hello"), "{made:?} {named:?}");
            assert_eq!(host.connection.closed(1, CLOSE_POLICY, T + 2), [Action::StopActing]);
            let (again, _) = host.reconnect_within(T + 2, 1, REFUSAL_RECHECK_MS + LAST_RETRY_MS);
            assert_eq!(host.connection.closed(host.attempt(), CLOSE_POLICY, again + 1), [Action::NotLinked], "{made:?} {named:?}");
        }
    }

    // A link made before the device was recorded learns it from the first host_hello the server takes, and from nothing else.
    #[test]
    fn a_legacy_link_learns_its_device_once_the_server_took_its_proof() {
        let signer = Naming::new(Some(A));
        let (mut host, _, token) = host_under(None, &signer);
        host.connection.token(token, T);
        host.connection.opened(1, T);
        host.frame(1, &keyed_welcome(121), T + 1);
        assert_eq!(host.connection.take_device(), None, "not before the server took it");
        // Refused: nothing is learned from a proof the server turned away.
        assert_eq!(host.connection.closed(1, CLOSE_POLICY, T + 2), [Action::StopActing]);
        assert_eq!(host.connection.take_device(), None);
        assert_eq!(host.connection.identity.as_ref().and_then(Identity::device), None);
        let at = host.connection.next_tick().expect("a retry");
        let opened = host.connection.tick(at);
        let [Action::Open { attempt, .. }] = opened.as_slice() else { panic!("expected to open, got {opened:?}") };
        host.connection.opened(*attempt, at);
        host.frame(*attempt, &keyed_welcome(121), at);
        host.connection.tick(at + REFUSAL_WITHIN_MS);
        assert_eq!(host.connection.take_device(), Some(A));
        assert_eq!(host.connection.take_device(), None, "told once");
        assert_eq!(host.connection.identity.as_ref().and_then(Identity::device), Some(A));
        // A link that records its device keeps it, and a host_hello with no proof teaches nothing.
        let none = Naming::new(None);
        let (mut bare, _, token) = host_under(None, &none);
        bare.connection.token(token, T);
        bare.connection.opened(1, T);
        bare.frame(1, &keyed_welcome(121), T + 1);
        bare.connection.tick(T + 1 + REFUSAL_WITHIN_MS);
        assert_eq!(bare.connection.take_device(), None);
        let other = Naming::new(Some(B));
        let (mut kept, _, _) = host_under(Some(A), &other);
        kept.connection.sign_with(Naming::new(Some(A)));
        assert_eq!(kept.connection.identity.as_ref().and_then(Identity::device), Some(A));
    }

    // The move: the new identity replaces the old, which says host_leave on an open connection and is closed, and connects at once with
    // the refusals counted for the old one forgotten.
    #[test]
    fn a_relink_leaves_the_old_host_on_an_open_connection_and_connects_the_new_one_at_once() {
        let signer = Naming::new(Some(B));
        let (mut host, _, token) = host_under(Some(A), &signer);
        signer.name(Some(A));
        host.connection.reconsider(T);
        host.connection.token(token, T);
        host.connection.opened(1, T);
        assert_eq!(frames(&host.welcome(1, T + 1))[0]["type"], json!("host_hello"));
        signer.name(Some(B));
        let fresh = crate::hands::link::tests::identity(9).with_device(Some(B));
        let actions = host.connection.relink(fresh.clone(), T + 5);
        let sent = frames(&actions);
        assert_eq!(sent, [json!({"v": 1, "type": "host_leave"})], "{actions:?}");
        assert!(actions.contains(&Action::Close { attempt: 1, code: 1000 }));
        assert_eq!(actions.last(), Some(&Action::WantToken));
        assert_eq!(host.connection.identity.as_ref().map(Identity::host_id), Some(fresh.host_id()));
        // Not open: the old connection is only dropped, and the new identity asks for its token.
        let signer = Naming::new(Some(B));
        let (mut idle, _, _) = host_under(Some(A), &signer);
        let actions = idle.connection.relink(fresh, T + 5);
        assert!(frames(&actions).is_empty());
        assert_eq!(actions, [Action::WantToken]);
    }

    #[test]
    fn status_offers_only_ops_it_knows_each_once() {
        let label = Label::from_name("Studio Mac").expect("a label");
        let status = Status::new(HostState::Ready, &["look", "notes_add", "look", "run_script", "status"], label);
        assert_eq!(status.ops, ["look", "notes_add", "status"]);
    }

    #[test]
    fn debug_prints_hold_no_token_or_content() {
        let (link, token) = linked(1);
        let mut connection = Connection::new(status(HostState::Ready), 7);
        connection.link(link.identity().cloned().expect("an identity"), T);
        let open = connection.token(token.clone(), T);
        let hello = connection.opened(1, T);
        let printed = format!("{open:?} {hello:?} {connection:?}");
        assert!(!printed.contains(token.text()) && !printed.contains("sylo-mac"), "{printed}");
    }
}
