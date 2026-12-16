//! The keeper: the agent's part that holds the home device's keys while your Sylo's runtime runs on this Mac, and answers the runtime on the
//! bridge (home spec, rules 34, 35 and 41 to 43). It signs the runtime's tickets and tunnel proofs, signs and sends the host requests the
//! backend lists for a home, makes a home's releases with the key-release Worker's checks in their order (key release spec, rules 60 to 68),
//! logs each in the Unlock Log before the runtime opens it, keeps the account's cancel statements, stamps and budgets, holds its clock to the
//! edge's, and gives the runtime the loopback port and the per-boot secret.
//!
//! **Where the root key is, and for how long.** The home device's root key (its ARK) lives sealed in the device's vault, under the system's
//! vault key. A ticket, a tunnel proof, a manifest and a host request's proof need none of it: the keeper signs them with the background key
//! alone (`device::Signer`, crypto objects spec, rule 297), and never reads the vault for them. Only a release and a move's keys open the
//! device, for one request at a time, in one instance of the crypto core made for that request (`core::Core`), ended before the keeper answers,
//! so no key byte is reachable afterwards: for a release, from its step 8 (the keys) until the receipt is signed, the release sealed and the
//! Unlock Log entry appended; for a move, from its checks until its intent's keys are sealed and logged. Nothing of the device is kept
//! between requests, in memory or on disk.
//!
//! **A rotation of the account's root key** (key release spec, rules 80 and 81; home spec, rule 42). The keeper pins a rotation head as it
//! pins any head, on its own chain, and with it forgets every release and stamp it kept (its record's `rotated`) and the runtime's ticket. It
//! holds no key between requests, so there is none to forget or to take over: a computer the rotation removed is wiped by its agent (home
//! spec, rule 67), its window erases the device's vault, and a computer paired again is a new device, which a new move in names to a new
//! keeper. A rotation made on this computer keeps it, under a new id (crypto objects spec, rules 336 and 340): the keeper knows the entry
//! the rotation kept as its own by its keys, exactly this tag's background and presence keys, takes that id as its own in the same locked
//! step as the pin (`Inner::own`), then writes `device.json` again for the agent's other readers. Where this computer stands is always read
//! from the chain and the keys (`standing`), never from the file's id alone, so no crash between the two wipes a computer the rotation kept.
//! A rotation head replaces a plain head the keeper pinned at its place (`replace_fork`), and nothing else does.
//!
//! **What it signs.** With the background key, never a presence key: home tickets for the runtime it started, while its newest head names its device as the
//! home; a tunnel proof for its own newest ticket; request proofs for the backend routes rule 159 lists for a host, and for no other; home
//! receipts for the releases it makes; for the agent's own backups (home spec, rule 45), a backup's manifest listing exactly the parts and
//! file list it sent the backend for the runtime, which it records as they pass (`sent`); and, during a move in (rule 51), a session intent
//! for `core` alone for the runtime's activation, only as `move_in` allows it and logged in the Unlock Log before it answers. Never an
//! approval, another intent, or anything a presence key signs.
//!
//! **The take-in's keeper.** Before the head naming this computer is stored, the agent makes a keeper of the take-in (`moving` with a statement):
//! it signs host requests only under the move statement (`Sylo-Move`), for the routes backend API rule 160 lists, and only while the move's
//! record is at its import stage and its statement current (rule 34); and a move's keys for the import alone.
//!
//! **The runtime's error reports** (`report`) are this computer's and no keeper's, as its own model is: scrubbed again and sent to the team's
//! tracker, whose address only the agent holds, with or without a keeper.

pub mod check;
pub mod core;
pub mod device;
pub mod host;
pub mod net;
pub mod report;
pub mod schedule;
pub mod store;

#[cfg(test)]
pub(crate) mod tests;

use std::collections::BTreeMap;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU16, Ordering};
use std::sync::{Arc, Mutex, PoisonError};

use serde::de::{Deserializer, Error as _, MapAccess, Visitor};
use serde_json::{Map, Value, json};
use sylo_crypto_wasm::tape::Tape;

use self::check::{Clock, Kind, Outcome, Refusal, Steps};
use self::core::{Core, Fault, ScopeEpoch, byte_list, int, map};
use self::device::{Device, Hosted, ProofOf, Signer, Signs, Unattended};
use self::net::{Asked, Network, Unreached};
use self::store::{Cancelled, Entry, Kept, ReceiptHead, Served};
use super::logs::Sink;
use super::move_in::{self, Issued, Purpose, Refused, Stage};
use super::operations::{Answered, Answerer, Call, Operation, Release, Reply, Unkept};
use super::{Places, private};
use crate::hands::b64u;
use crate::keys::Store;
use crate::local_model::choice::Files;
use crate::local_model::http::Cancel;

/// The keeper's own record in the home's folder, which a home restored from another Mac starts afresh.
pub const RECORD_FILE: &str = store::FILE;
/// The file that tells the computer's host the runtime's loopback port and the per-boot secret (device-host spec, rule 89).
pub const LOCAL_FILE: &str = "local.json";
/// A ticket's life (crypto objects spec, rule 268).
const TICKET_MS: u64 = 86_400_000;
/// How far the keeper's clock may be from the edge's, and how old the newest edge time may be (key release spec, rule 65).
const SKEW_MS: u64 = 300_000;
const EDGE_TIME_MS: u64 = 600_000;
/// The inactivity rule's window (key release spec, rule 22).
const INACTIVE_MS: u64 = 259_200_000;
/// The most pages of heads one fetch reads.
const MAX_PAGES: usize = 64;
/// After a rotation-shaped head that parts from the pin failed the keeper's own check, how long no other one is checked (key release spec,
/// rule 80): junk shaped like a rotation costs one check, then nothing.
const UNVERIFIED_MS: u64 = 5000;

/// The per-boot secret and the runtime's loopback port, once the supervisor has it, and the agent's secret (home spec, rule 43), which only
/// the bridge gives, so only the agent and its runtime know it.
#[derive(Debug)]
pub struct Local {
    secret: [u8; 32],
    agent: [u8; 32],
    port: AtomicU16,
    file: PathBuf,
    /// Where the person's own model choice and its key are kept (`local_model::choice`).
    model: Files,
    /// Where the runtime's error reports go, once the agent gives them a way (`with_reports`); without one they are `unavailable`.
    reports: Option<Arc<report::Reports>>,
    /// The buckets the person brought, once the agent gives them (`with_buckets`); without them the places routes are `unavailable`.
    buckets: Option<Arc<super::bucket::routes::Routes>>,
}

impl Local {
    /// A new secret for this start of the agent, from the system's generator, told in `folder`'s file once the port is known.
    ///
    /// # Errors
    /// The system's when its generator fails.
    pub fn new(folder: &Path) -> io::Result<Self> {
        let (mut secret, mut agent) = ([0_u8; 32], [0_u8; 32]);
        random(&mut secret)?;
        random(&mut agent)?;
        // The app's data folder is the home's parent unless the agent is told otherwise (`with_model`: a home the person placed elsewhere).
        let model = Files::under(folder.parent().unwrap_or(folder)).with_legacy(folder);
        Ok(Self { secret, agent, port: AtomicU16::new(0), file: folder.join(LOCAL_FILE), model, reports: None, buckets: None })
    }

    /// The same, with the person's own model choice kept as `model` says: the app's data folder and the keystore the key is in.
    #[must_use]
    pub fn with_model(mut self, model: Files) -> Self {
        self.model = model;
        self
    }

    /// The same, with the runtime's error reports answered by `reports`, which the agent's own go through too.
    #[must_use]
    pub fn with_reports(mut self, reports: Arc<report::Reports>) -> Self {
        self.reports = Some(reports);
        self
    }

    /// The same, with the runtime's places (`/places` and `/place/...`) answered by `buckets`.
    #[must_use]
    pub fn with_buckets(mut self, buckets: Arc<super::bucket::routes::Routes>) -> Self {
        self.buckets = Some(buckets);
        self
    }

    /// The runtime's call for a place, answered from the places file and the keystore.
    fn place(&self, operation: Operation, call: &Call<'_>) -> Reply {
        self.buckets.as_ref().map_or_else(|| Reply::error(503, "unavailable"), |buckets| buckets.answer(operation, call, self.port()))
    }

    /// One of the runtime's error reports, answered by the agent's reports.
    fn report(&self, body: &[u8]) -> Reply {
        self.reports.as_ref().map_or_else(|| Reply::error(503, "unavailable"), |reports| reports.answer(body))
    }

    /// Where this computer keeps the person's own model choice.
    pub const fn model(&self) -> &Files {
        &self.model
    }

    /// The runtime's loopback port, 0 while it doesn't listen.
    pub fn port(&self) -> u16 {
        self.port.load(Ordering::SeqCst)
    }

    /// The home's folder, where the agent keeps its files.
    pub fn folder(&self) -> &Path {
        self.file.parent().unwrap_or_else(|| Path::new(""))
    }

    /// The agent's secret, for its own routes on the runtime (rule 45). Never written to a file.
    pub const fn agent(&self) -> &[u8; 32] {
        &self.agent
    }

    /// The runtime listens on `port` (0: it doesn't, now): the file is written for it, or removed.
    pub fn set_port(&self, port: u16) {
        self.port.store(port, Ordering::SeqCst);
        let _ = fs::remove_file(&self.file);
        if port != 0 {
            let _ = write_private(&self.file, json!({ "port": port, "secret": b64u::encode(&self.secret) }).to_string().as_bytes());
        }
    }

    /// Rule 43's answer.
    fn answer(&self) -> Reply {
        match self.port.load(Ordering::SeqCst) {
            0 => Reply::error(503, "unavailable"),
            port => Reply::json(200, &json!({ "port": port, "secret": b64u::encode(&self.secret), "agent": b64u::encode(&self.agent) })),
        }
    }
}

/// Writes `bytes` to a new private file at `path`, replacing what is there, never through a link.
pub(super) fn write_private(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let fresh = path.with_extension("new");
    let _ = fs::remove_file(&fresh);
    private::write_whole(&fresh, path, bytes)
}

/// The system's keys for a process with no window, in `places`' keys folder: what the keeper opens the home device with, for this build's `identifier`.
pub fn system_keys(identifier: &str, places: &Places) -> Option<Box<dyn Store>> {
    Some(crate::keys::without_window(identifier, places.keys()?))
}

/// Bytes from the system's generator, for the agent's own requests (a deletion's idempotency key).
///
/// # Errors
/// The system's when its generator fails.
pub fn fill_random(into: &mut [u8]) -> io::Result<()> {
    random(into)
}

/// Bytes from the system's generator.
fn random(into: &mut [u8]) -> io::Result<()> {
    use ring::rand::SecureRandom as _;
    ring::rand::SystemRandom::new().fill(into).map_err(|_| io::Error::other("no randomness"))
}

/// What the bridge hands every operation but its health check: the keeper, when this computer hosts, and the local secret.
pub struct Answers {
    pub keeper: Option<Arc<Keeper>>,
    pub local: Arc<Local>,
}

impl Answerer for Answers {
    fn answer(&self, operation: Operation, call: &Call<'_>) -> Reply {
        if operation == Operation::Local {
            return self.local.answer();
        }
        if operation == Operation::Report {
            return self.local.report(call.body);
        }
        if matches!(operation, Operation::Places | Operation::Place | Operation::Emptied) {
            return self.local.place(operation, call);
        }
        match &self.keeper {
            Some(keeper) => keeper.answer(operation, call),
            None => Unkept.answer(operation, call),
        }
    }

    /// The person's own model is this computer's and no keeper's: it is answered with or without one, streamed.
    fn answer_with(&self, operation: Operation, call: &Call<'_>, cancel: &Cancel) -> Answered {
        if operation == Operation::Model {
            return super::model::forward(call, self.local.model(), self.local.port(), super::model::LIVE, cancel);
        }
        Answered::Whole(self.answer(operation, call))
    }
}

/// The runtime the keeper signed its current ticket for: its activation key object's id, and the ticket's id.
#[derive(Clone, Copy, Debug)]
struct Runtime {
    activation: [u8; 32],
    ticket: [u8; 32],
}

/// The newest edge time the keeper took, and its own clock when it took it.
#[derive(Clone, Copy, Debug)]
struct EdgeTime {
    edge: u64,
    own: u64,
}

struct Inner {
    kept: Kept,
    /// The home device's id as the keeper holds it now: the record's, until a rotation it pinned kept this computer under a new one.
    own: [u8; 16],
    /// The id the keeper last knew `device.json` to name: written again while it differs from `own` (`follow_own`).
    recorded: [u8; 16],
    runtime: Option<Runtime>,
    edge: Option<EdgeTime>,
    /// What the backend took of the newest packages the runtime sent, the oldest first.
    sent: Vec<([u8; 16], Sent)>,
    /// When a rotation-shaped head that parts from the pin last failed the keeper's own check (`UNVERIFIED_MS`); in memory.
    unverified: Option<u64>,
}

/// What the keeper sent the backend of one package for the runtime, as the backend took it (`put_blob` answered 200): each part's and the
/// file list's length and SHA-256, which a backup's manifest lists and nothing else (home spec, rules 41 and 45).
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Sent {
    pub parts: BTreeMap<u64, (u64, [u8; 32])>,
    pub list: Option<(u64, [u8; 32])>,
}

/// How many packages' records are kept: the one being made and a few before, since packages are made one at a time.
const SENT_KEPT: usize = 4;

/// A package's blob id as the runtime sends one (backend API spec, rule 162): the package and a part's index, or `None` for its file list.
fn package_blob(id: &str) -> Option<([u8; 16], Option<u64>)> {
    let rest = id.strip_prefix("pkg-")?;
    let (package, part) = rest.split_at_checked(22)?;
    let package: [u8; 16] = b64u::decode(package).ok().and_then(|bytes| bytes.try_into().ok())?;
    match part.strip_prefix('-')? {
        "f" => Some((package, None)),
        index if !index.is_empty() && index.bytes().all(|byte| byte.is_ascii_digit()) && (index == "0" || !index.starts_with('0')) => {
            Some((package, Some(index.parse().ok()?)))
        }
        _ => None,
    }
}

/// The keeper of one home.
pub struct Keeper {
    hosted: Hosted,
    /// The record the take-in wrote (`device.json`) in the keeper's folder, written again when a rotation keeps this computer.
    record: PathBuf,
    account: String,
    keys: Box<dyn Store>,
    network: Box<dyn Network>,
    store: store::Store,
    clock: Box<dyn Fn() -> u64 + Send + Sync>,
    log: Arc<dyn Sink>,
    inner: Mutex<Inner>,
    /// A move in's record (`move_in`), and before the commit the take-in's move statement, which every host request carries then.
    moving: Option<MoveMode>,
}

/// The keeper during a move in.
struct MoveMode {
    record: PathBuf,
    statement: Option<Vec<u8>>,
}

impl std::fmt::Debug for Keeper {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.debug_struct("Keeper").finish_non_exhaustive()
    }
}

/// A refusal of the binding (key release spec, rule 32), or the keeper's own routes', as an answer.
fn refusal(code: &str, detail: Option<&str>) -> Reply {
    let status = match code {
        "invalid_request" | "malformed" | "activation_refused" | "cancel_refused" => 400,
        "intent_refused" | "invalid_schedule" | "not_an_occurrence" | "inactive" | "budget_exhausted" | "stamp_refused" | "companion_refused"
        | "release_refused" => 403,
        "not_found" => 404,
        "chain_refused" | "not_due" | "nothing_released" | "not_home" | "wrong_ticket" | "not_moving" | "already_issued" => 409,
        "too_late" => 410,
        "too_large" => 413,
        "clock_skew" | "unavailable" => 503,
        _ => 500,
    };
    let code = if status == 500 { "internal" } else { code };
    Reply::json(status, &detail.map_or_else(|| json!({ "error": code }), |detail| json!({ "error": code, "detail": detail })))
}

/// A body as rule 26 reads one: strict JSON holding an object, no member repeated. `None` is `malformed`.
fn object(body: &[u8]) -> Option<Map<String, Value>> {
    struct Strict(Map<String, Value>);
    impl<'de> serde::Deserialize<'de> for Strict {
        fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
            struct Members;
            impl<'de> Visitor<'de> for Members {
                type Value = Strict;
                fn expecting(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                    formatter.write_str("an object")
                }
                fn visit_map<A: MapAccess<'de>>(self, mut access: A) -> Result<Strict, A::Error> {
                    let mut members = Map::new();
                    while let Some((name, value)) = access.next_entry::<String, Value>()? {
                        if members.insert(name, value).is_some() {
                            return Err(A::Error::custom("a member repeated"));
                        }
                    }
                    Ok(Strict(members))
                }
            }
            deserializer.deserialize_map(Members)
        }
    }
    let text = std::str::from_utf8(body).ok()?;
    serde_json::from_str::<Strict>(text).ok().map(|strict| strict.0)
}

/// A body's members, read against the names a route takes: `Err(code)` for `malformed` or `invalid_request`.
struct Members(Map<String, Value>);

impl Members {
    fn read(body: &[u8], allowed: &[&str]) -> Result<Self, &'static str> {
        let members = object(body).ok_or("malformed")?;
        if members.iter().any(|(name, value)| !allowed.contains(&name.as_str()) || value.is_null()) {
            return Err("invalid_request");
        }
        Ok(Self(members))
    }

    /// Optional bytes of `low` to `high`, as b64u text.
    fn bytes(&self, name: &str, low: usize, high: usize) -> Result<Option<Vec<u8>>, &'static str> {
        match self.0.get(name) {
            None => Ok(None),
            Some(Value::String(text)) => {
                let bytes = b64u::decode(text).map_err(|_| "invalid_request")?;
                if (low..=high).contains(&bytes.len()) { Ok(Some(bytes)) } else { Err("invalid_request") }
            }
            Some(_) => Err("invalid_request"),
        }
    }

    fn required(&self, name: &str, low: usize, high: usize) -> Result<Vec<u8>, &'static str> {
        self.bytes(name, low, high)?.ok_or("invalid_request")
    }

    /// An optional time: an integer from 0 to 2^53 - 1.
    fn time(&self, name: &str) -> Result<Option<u64>, &'static str> {
        match self.0.get(name) {
            None => Ok(None),
            Some(Value::Number(number)) => number.as_u64().filter(|time| *time < (1 << 53)).map(Some).ok_or("invalid_request"),
            Some(_) => Err("invalid_request"),
        }
    }
}

/// A tape value as JSON: what a schedule is (integers, text, arrays and maps). `None` for bytes, which no schedule holds.
fn json_of(value: &Tape) -> Option<Value> {
    Some(match value {
        Tape::Null => Value::Null,
        Tape::Bool(flag) => Value::Bool(*flag),
        Tape::Int(number) => Value::from(*number),
        Tape::Text(text) => Value::String(text.clone()),
        Tape::Array(items) => Value::Array(items.iter().map(json_of).collect::<Option<_>>()?),
        Tape::Map(members) => Value::Object(members.iter().map(|(name, item)| Some((name.clone(), json_of(item)?))).collect::<Option<_>>()?),
        Tape::Bytes(_) => return None,
    })
}

fn decoded_id(core: &Core, kind: &str, bytes: &[u8]) -> Result<[u8; 32], Fault> {
    let decoded = core.call("object.decode", vec![("type", Tape::text(kind)), ("bytes", Tape::bytes(bytes))])?;
    core::array(&decoded, "id")
}

impl Keeper {
    /// The keeper of the home `hosted` names, keeping its storage in `folder`, with the keys of `keys`, reaching the backend over `network`, by
    /// the clock `clock`.
    ///
    /// # Errors
    /// The system's when the keeper's storage can't be read or begun.
    pub fn new(
        hosted: Hosted,
        folder: &Path,
        keys: Box<dyn Store>,
        network: Box<dyn Network>,
        clock: Box<dyn Fn() -> u64 + Send + Sync>,
        log: Arc<dyn Sink>,
    ) -> io::Result<Self> {
        let store = store::Store::at(folder);
        let kept = store.load(clock())?;
        let account = b64u::encode(&hosted.account);
        let own = hosted.device;
        let keeper = Self {
            hosted,
            record: folder.join(device::FILE),
            account,
            keys,
            network,
            store,
            clock,
            log,
            inner: Mutex::new(Inner { kept, own, recorded: own, runtime: None, edge: None, sent: Vec::new(), unverified: None }),
            moving: None,
        };
        keeper.settle_own();
        Ok(keeper)
    }

    /// A keeper that starts on a chain whose rotation kept this computer, its record not yet written again (a stop between the pin and the
    /// write): it takes the kept entry's id as its own, as it did when it pinned the head, and writes the record now.
    fn settle_own(&self) {
        let mut inner = self.inner();
        if inner.kept.heads.is_empty() {
            return;
        }
        let Ok(core) = Core::open(&self.hosted.environment) else { return };
        if let Ok((chain, _)) = self.held_chain(&core, &inner.kept) {
            let heads = self.held(&inner.kept).0;
            // A key store that can't say now leaves the record's id held: the next ticket or look at the chain follows it.
            let _ = self.follow_own(&core, &heads, &chain, &mut inner);
        }
        core.end();
    }

    /// This computer's device among those the last head of `chain` (the chain `heads` make) lists, as the keeper holding `held` as its own
    /// reads it: `held` while that head lists it; else the one entry the chain's newest rotation head kept, when it carries exactly this
    /// tag's keys (`device::carries_own_keys`) and the last head still lists it: the device a rotation made here kept under a new id (crypto
    /// objects spec, rule 336); else `held`, which the head no longer lists. Only a verified rotation head names it, as only the person's
    /// own authority makes one: a plain head that lists these keys under another id moves nothing. `Err` when the core or the key store
    /// can't say: nothing is decided on it.
    fn own_in(&self, core: &Core, heads: &[Vec<u8>], chain: &Tape, held: [u8; 16]) -> Result<[u8; 16], Fault> {
        let last = core.call("chain.last", vec![("chain", chain.clone())])?;
        let Some(Tape::Array(devices)) = core::member(&last, "devices") else { return Err(Fault::Broken) };
        let lists = |id: &[u8]| devices.iter().any(|entry| core::bytes(entry, "id").is_ok_and(|listed| listed == id));
        if lists(&held) {
            return Ok(held);
        }
        let state = core.call("chain.state", vec![("chain", chain.clone())])?;
        let Some(Tape::Array(kinds)) = core::member(&state, "kinds") else { return Err(Fault::Broken) };
        let Some(at) = kinds.iter().rposition(|kind| *kind == Tape::text("rotation")) else { return Ok(held) };
        let head = heads.get(at).ok_or(Fault::Broken)?;
        let decoded = core.call("object.decode", vec![("type", Tape::text("bundle")), ("bytes", Tape::bytes(head))])?;
        let kept = match core::member(&decoded, "object").and_then(|object| core::member(object, "devices")) {
            Some(Tape::Array(kept)) if kept.len() == 1 => &kept[0],
            _ => return Ok(held),
        };
        let id: [u8; 16] = core::array(kept, "id")?;
        if lists(&id) && device::carries_own_keys(self.keys.as_ref(), &self.hosted.tag, kept)? { Ok(id) } else { Ok(held) }
    }

    /// After a pin, and at each ticket and look at the chain: when `chain` keeps this computer under another id than the one held (a
    /// rotation made here), that id is the keeper's own from now on, changed under the same lock as the pin. The record is written again
    /// with it while it doesn't name it yet, so a write that failed is tried again at the next call.
    ///
    /// # Errors
    /// `own_in`'s, when the core or the key store can't say: nothing is changed, and nothing should be decided on the id held.
    fn follow_own(&self, core: &Core, heads: &[Vec<u8>], chain: &Tape, inner: &mut Inner) -> Result<(), Fault> {
        let own = self.own_in(core, heads, chain, inner.own)?;
        if own != inner.own {
            inner.own = own;
            self.log.event("home.keeper.kept", &[("heads", inner.kept.heads.len() as u64)]);
        }
        if inner.recorded != inner.own && self.rewrite_record(inner.recorded, inner.own) {
            inner.recorded = inner.own;
        }
        Ok(())
    }

    /// Writes the record in the keeper's folder again naming `own` in place of `from`, in one replace (`write_private`): only a record of
    /// this account and tag that names `from`, as the agent's other readers (a leave, the window's drop check) read it. None there (the
    /// take-in's keeper's folder), or one that names any other device (a take-in wrote it since), is none to write. Whether there is
    /// nothing left to write: false only when the write failed, which the next call tries again.
    ///
    /// Read and replaced under the move's lock (`move_in::locked`), which a take-in's `finish` writes the record under too, so a take-in
    /// that writes it meanwhile is never overwritten by a read from before it.
    fn rewrite_record(&self, from: [u8; 16], own: [u8; 16]) -> bool {
        let folder = self.record.parent().unwrap_or_else(|| Path::new(""));
        let written = move_in::locked(&folder.join(move_in::FILE), |_| {
            let Ok(mut hosted) = Hosted::read(&self.record) else { return Ok(()) };
            if hosted.account != self.hosted.account || hosted.tag != self.hosted.tag || hosted.device != from {
                return Ok(());
            }
            hosted.device = own;
            write_private(&self.record, hosted.text().as_bytes())
        });
        if written.is_err() {
            self.log.event("home.keeper.record_unwritten", &[]);
        }
        written.is_ok()
    }

    /// This keeper during a move in, its record at `record`: with `statement`, the take-in's keeper before the commit (module docs).
    #[must_use]
    pub fn moving(mut self, record: PathBuf, statement: Option<Vec<u8>>) -> Self {
        self.moving = Some(MoveMode { record, statement });
        self
    }

    /// The move statement every host request carries, while this is the take-in's keeper and its move is at its import stage, current. Read under the record's
    /// lock, beside no change of it: on Windows a read that meets a rename can fail for a moment, and a refusal here would cost the move its one intent.
    fn move_statement(&self) -> Option<Result<&[u8], ()>> {
        let mode = self.moving.as_ref()?;
        let statement = mode.statement.as_deref()?;
        let current = move_in::locked(&mode.record, |record| Ok(record.is_some_and(|record| record.stage == Stage::Import && self.now() < record.exp)));
        Some(if current.unwrap_or(false) { Ok(statement) } else { Err(()) })
    }

    fn now(&self) -> u64 {
        (self.clock)()
    }

    fn inner(&self) -> std::sync::MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// A new runtime is starting: the one before's activation is no longer the runtime's, and it gets no release until its own ticket.
    pub fn runtime_started(&self) {
        self.inner().runtime = None;
    }

    /// Answers one operation of the runtime's.
    pub fn answer(&self, operation: Operation, call: &Call<'_>) -> Reply {
        let reply = match operation {
            Operation::Backend => self.backend(call),
            Operation::Ticket => self.ticket(call.body),
            Operation::TunnelProof => self.tunnel_proof(call.body),
            Operation::Clock => self.clock_from(call.body),
            Operation::Release(route) => self.release(route, call),
            Operation::Move => self.move_keys(call.body),
            Operation::Health | Operation::Local | Operation::Model | Operation::Report | Operation::Places | Operation::Place | Operation::Emptied => {
                Reply::error(404, "unknown_operation")
            }
        };
        self.log.event("home.keeper.answered", &[("op", operation.number()), ("status", u64::from(reply.status))]);
        reply
    }

    // ---- The chain ----

    /// Opens a chain of `heads` in `core`, head by head, checked against `pin` (crypto objects spec, rule 66). Gives its handle.
    fn open_chain(&self, core: &Core, heads: &[Vec<u8>], pin: (u32, [u8; 32])) -> Result<Tape, Fault> {
        let (genesis, rest) = heads.split_first().ok_or_else(|| Fault::Refused(String::from("chain_broken")))?;
        let opened = core.call("chain.open", vec![("heads", byte_list(std::slice::from_ref(genesis))), ("pinned", Tape::Null)])?;
        let chain = core::member(&opened, "handle").cloned().ok_or(Fault::Broken)?;
        for head in rest {
            core.call("chain.extend", vec![("chain", chain.clone()), ("head", Tape::bytes(head))])?;
        }
        let pinned = map(vec![("account", Tape::bytes(&self.hosted.account)), ("seq", int(u64::from(pin.0))), ("head", Tape::bytes(&pin.1))]);
        core.call("chain.check_pin", vec![("chain", chain.clone()), ("pinned", pinned)])?;
        Ok(chain)
    }

    /// The heads the keeper holds, and the pin they are checked against: their last head, or the take-in's pin while it holds none.
    fn held(&self, kept: &Kept) -> (Vec<Vec<u8>>, (u32, [u8; 32])) {
        let heads: Vec<Vec<u8>> = kept.heads.iter().filter_map(|head| b64u::decode(head).ok()).collect();
        (heads, self.hosted.pin)
    }

    /// The pinned chain the keeper holds, opened in `core`: its handle and last head's id. `unavailable` while it holds none.
    fn held_chain(&self, core: &Core, kept: &Kept) -> Result<(Tape, [u8; 32]), String> {
        let (heads, pin) = self.held(kept);
        if heads.is_empty() {
            return Err(String::from("unavailable"));
        }
        let chain = self.open_chain(core, &heads, pin).map_err(|fault| String::from(fault.code()))?;
        let last = core.call("chain.last", vec![("chain", chain.clone())]).map_err(|fault| String::from(fault.code()))?;
        Ok((chain, core::array(&last, "head").map_err(|fault| String::from(fault.code()))?))
    }

    /// Fetches the heads the backend serves past those the keeper holds, as host requests signed by `signer`, and opens the newest chain
    /// in `core`, checked from its genesis and against the pin; the pin then moves forward to it. Gives its handle and last head's id.
    fn newest_chain(&self, core: &Core, signer: &dyn Signs, inner: &mut Inner) -> Result<(Tape, [u8; 32]), String> {
        let (mut heads, pin) = self.held(&inner.kept);
        let bundle = self.bundle(core, &inner.kept)?;
        let mut from = heads.len();
        for _ in 0..MAX_PAGES {
            let target = format!("/v1/bundle?from={from}");
            let answer = self.host_request(signer, &bundle, "GET", &target, &[]).map_err(|Unreached| String::from("unavailable"))?;
            // The backend no longer takes this Mac as the home (backend API spec, rule 158): the runtime then reads the chain from the relay,
            // and only a head this keeper verifies moves it (home spec, rule 68).
            if answer.status == 403 && no_longer_home(&answer.body) {
                return Err(String::from("backend_not_home"));
            }
            if answer.status != 200 {
                return Err(String::from("unavailable"));
            }
            let page: Value = serde_json::from_slice(&answer.body).map_err(|_| String::from("unavailable"))?;
            let fetched: Vec<Vec<u8>> = page["heads"]
                .as_array()
                .ok_or_else(|| String::from("unavailable"))?
                .iter()
                .map(|head| head.as_str().and_then(|text| b64u::decode(text).ok()))
                .collect::<Option<_>>()
                .ok_or_else(|| String::from("unavailable"))?;
            from += fetched.len();
            heads.extend(fetched);
            match page.get("next").and_then(Value::as_u64) {
                Some(next) if usize::try_from(next).is_ok_and(|next| next == from) => {}
                _ => break,
            }
        }
        let chain = self.open_chain(core, &heads, pin).map_err(|fault| String::from(fault.code()))?;
        let last = core.call("chain.last", vec![("chain", chain.clone())]).map_err(|fault| String::from(fault.code()))?;
        if heads.len() > inner.kept.heads.len() {
            let mut kept = inner.kept.clone();
            // A rotation head among those fetched ends what was kept under the chain before it, as one the runtime passes does (`take_head`).
            let rotated = Self::rotations(core, &chain) > Self::chain_of(core, &self.held(&kept).0).map_or(0, |before| Self::rotations(core, &before));
            kept.heads = heads.iter().map(|head| b64u::encode(head)).collect();
            if rotated {
                kept.rotated();
            }
            self.store.write(&kept).map_err(|_| String::from("unavailable"))?;
            inner.kept = kept;
            if rotated {
                self.rotation_taken(inner, false);
                // One the key store can't say of now is followed at the next ticket or look.
                let _ = self.follow_own(core, &heads, &chain, inner);
            }
        }
        Ok((chain, core::array(&last, "head").map_err(|fault| String::from(fault.code()))?))
    }

    /// How many rotation heads `chain` holds (crypto objects spec, rule 342); 0 for one the core can't say of.
    fn rotations(core: &Core, chain: &Tape) -> u64 {
        core.call("chain.state", vec![("chain", chain.clone())]).ok().and_then(|state| core::uint(&state, "rotations").ok()).unwrap_or(0)
    }

    /// The head a host request's proof names: the newest the keeper verified, or the take-in's while it holds none.
    fn bundle(&self, core: &Core, kept: &Kept) -> Result<Vec<u8>, String> {
        if kept.heads.is_empty() {
            return Ok(self.hosted.pin.1.to_vec());
        }
        self.held_chain(core, kept).map(|(_, head)| head.to_vec())
    }

    /// Whether the chain's last head names `device` as the home.
    pub(crate) fn names_home(core: &Core, chain: &Tape, device: &[u8; 16]) -> Result<bool, Fault> {
        let home = core.call("chain.home", vec![("chain", chain.clone())])?;
        Ok(core::member(&home, "device").is_some_and(|found| *found == Tape::bytes(device)))
    }

    // ---- Host requests ----

    /// One host request of the keeper's own: its time and a new nonce, its proof, sent once.
    fn host_request(&self, signer: &dyn Signs, bundle: &[u8], method: &str, target: &str, body: &[u8]) -> Result<net::Answered, Unreached> {
        let mut nonce = [0_u8; 16];
        random(&mut nonce).map_err(|_| Unreached)?;
        let at = self.now();
        let proof = signer.request_proof(&ProofOf { account: &self.hosted.account, bundle, method, target, body, at, nonce: &nonce }).map_err(|_| Unreached)?;
        let mut headers = vec![
            (String::from(host::headers::ACCOUNT), self.account.clone()),
            (String::from(host::headers::TIME), at.to_string()),
            (String::from(host::headers::NONCE), b64u::encode(&nonce)),
            (String::from(host::headers::PROOF), b64u::encode(&proof)),
        ];
        match self.move_statement() {
            Some(Ok(statement)) => headers.push((String::from(host::headers::MOVE), b64u::encode(statement))),
            Some(Err(())) => return Err(Unreached),
            None => {}
        }
        if !body.is_empty() {
            let kind = if target.starts_with("/v1/blobs/") { "application/octet-stream" } else { "application/json" };
            headers.push((String::from("content-type"), String::from(kind)));
        }
        let url = format!("{}{target}", self.hosted.backend);
        let asked = Asked { method: String::from(method), url, headers, body: body.to_vec(), timeout: net::timeout_of(method, target, body.len()) };
        self.network.send(&asked, &host::ANSWERED)
    }

    /// Rule 34: the runtime's request to the backend, checked, signed as a host request with the runtime's time and nonce, sent, and its
    /// answer passed back unchanged.
    fn backend(&self, call: &Call<'_>) -> Reply {
        let Some(mut checked) = host::check(call, &self.account, self.now()) else {
            return Reply::error(403, "not_allowed");
        };
        // The take-in's keeper sends only what a move statement allows, under the take-in's own statement, while its move is current (rule 34).
        match self.move_statement() {
            Some(Ok(statement)) => {
                let sent = checked.passed.iter().find(|(name, _)| name == host::headers::MOVE).map(|(_, value)| value.clone());
                let ours = b64u::encode(statement);
                if !host::MOVE_ROUTES.contains(&checked.route.name) || sent.is_some_and(|sent| sent != ours) {
                    return Reply::error(403, "not_allowed");
                }
                checked.passed.retain(|(name, _)| name != host::headers::MOVE);
                checked.passed.push((String::from(host::headers::MOVE), ours));
            }
            Some(Err(())) => return Reply::error(403, "not_allowed"),
            // Outside a take-in no request carries a move statement: the runtime sends none, only the take-in's keeper adds its own.
            None => checked.passed.retain(|(name, _)| name != host::headers::MOVE),
        }
        let proof = {
            let (kept, own) = self.held_now();
            // Signed with the background key alone, in an instance that ends before the request goes out.
            let signed = Core::open(&self.hosted.environment).and_then(|core| {
                let bundle = self.bundle(&core, &kept).map_err(Fault::Refused)?;
                let signer = Signer::open_as(&core, self.keys.as_ref(), &self.hosted, own)?;
                let body = call.body;
                signer.request_proof(&ProofOf {
                    account: &self.hosted.account,
                    bundle: &bundle,
                    method: call.method,
                    target: &checked.target,
                    body,
                    at: checked.at,
                    nonce: &checked.nonce,
                })
            });
            match signed {
                Ok(proof) => proof,
                Err(_) => return Reply::error(503, "unavailable"),
            }
        };
        let mut headers = checked.passed.clone();
        headers.push((String::from(host::headers::PROOF), b64u::encode(&proof)));
        let timeout = net::timeout_of(call.method, &checked.target, call.body.len());
        let asked =
            Asked { method: String::from(call.method), url: format!("{}{}", self.hosted.backend, checked.target), headers, body: call.body.to_vec(), timeout };
        match self.network.send(&asked, &host::ANSWERED) {
            Ok(answer) => {
                if answer.status == 200 && checked.route.name == "put_blob" {
                    self.record_sent(&checked.target, call.body);
                }
                Reply { status: answer.status, headers: answer.headers, body: answer.body }
            }
            Err(Unreached) => Reply::error(503, "unavailable"),
        }
    }

    /// Notes a package's part or file list the backend took for the runtime: its length and SHA-256, for the manifest the agent signs.
    fn record_sent(&self, target: &str, body: &[u8]) {
        let Some((package, part)) = target.strip_prefix("/v1/blobs/").and_then(package_blob) else { return };
        // The body's own hash, compared with what the runtime says it sent; the core makes and checks the manifest that lists it.
        let hash: [u8; 32] = ring::digest::digest(&ring::digest::SHA256, body).as_ref().try_into().unwrap_or([0; 32]);
        let size = u64::try_from(body.len()).unwrap_or(u64::MAX);
        let mut inner = self.inner();
        let at = match inner.sent.iter().position(|(id, _)| *id == package) {
            Some(at) => at,
            None => {
                if inner.sent.len() >= SENT_KEPT {
                    inner.sent.remove(0);
                }
                inner.sent.push((package, Sent::default()));
                inner.sent.len() - 1
            }
        };
        let sent = &mut inner.sent[at].1;
        match part {
            Some(index) => {
                sent.parts.insert(index, (size, hash));
            }
            None => sent.list = Some((size, hash)),
        }
    }

    /// What the backend took of `package` for the runtime, if the keeper sent any of it since it started.
    pub fn sent(&self, package: &[u8; 16]) -> Option<Sent> {
        self.inner().sent.iter().find(|(id, _)| id == package).map(|(_, sent)| sent.clone())
    }

    /// The package the keeper last began sending for the runtime, and what the backend took of it so far: the move's package's count while the runtime
    /// is still writing it.
    pub fn newest_sent(&self) -> Option<([u8; 16], Sent)> {
        self.inner().sent.last().cloned()
    }

    /// One host request of the agent's own (its backups, rule 45): signed with the home device's background key, sent once, its status and
    /// body given. `Err` when the device can't be opened or the backend wasn't reached.
    ///
    /// # Errors
    /// `unavailable` as above.
    pub fn own_request(&self, method: &str, target: &str, body: &[u8]) -> Result<(u16, Vec<u8>), String> {
        if host::route(method, target).is_none() {
            return Err(String::from("not_allowed"));
        }
        let (kept, own) = self.held_now();
        let core = Core::open(&self.hosted.environment).map_err(|_| String::from("unavailable"))?;
        let answer = (|| {
            let bundle = self.bundle(&core, &kept)?;
            let signer = Signer::open_as(&core, self.keys.as_ref(), &self.hosted, own).map_err(|_| String::from("unavailable"))?;
            self.host_request(&signer, &bundle, method, target, body).map_err(|Unreached| String::from("unavailable"))
        })();
        core.end();
        answer.map(|answer| (answer.status, answer.body))
    }

    /// A backup's manifest (crypto objects spec, rule 283) of `members`, signed with the home device's background key alone in an instance of
    /// the core made for it and ended before this returns (home spec, rule 41).
    ///
    /// # Errors
    /// The core's refusal of the members, or `unavailable`.
    pub fn sign_manifest(&self, members: Tape) -> Result<Vec<u8>, String> {
        let own = self.inner().own;
        let core = Core::open(&self.hosted.environment).map_err(|_| String::from("unavailable"))?;
        let signed = Signer::open_as(&core, self.keys.as_ref(), &self.hosted, own).and_then(|signer| signer.sign(Unattended::HomeManifest, members));
        core.end();
        signed.map_err(|fault| String::from(fault.code()))
    }

    /// Whether the chain the keeper holds still names this device as the home: `Some(false)` once a head it took (the relay's, which the
    /// runtime passes on, home spec rule 42) dropped it or named another computer; `None` while it holds no chain of its own yet.
    ///
    /// The keeper's own id follows the chain here too (`follow_own`): a key store that couldn't say when the rotation was pinned leaves the
    /// old id held only until the next look.
    pub fn hosts(&self) -> Option<bool> {
        let mut inner = self.inner();
        if inner.kept.heads.is_empty() {
            return None;
        }
        let core = Core::open(&self.hosted.environment).ok()?;
        let (chain, _) = self.held_chain(&core, &inner.kept).ok()?;
        let heads = self.held(&inner.kept).0;
        // A key store that can't say leaves the id unknown: nothing is decided on the one held (`None`), as the agent takes `Some(false)` as
        // this computer's leaving.
        let hosts = self.follow_own(&core, &heads, &chain, &mut inner).ok().and_then(|()| Self::names_home(&core, &chain, &inner.own).ok());
        core.end();
        hosts
    }

    /// Where the chain the keeper verified leaves this computer (home spec, rule 67): the home, dropped, removed from the account's devices,
    /// or removed by a replaced fork and held (`Standing::Replaced`).
    /// Only a head the keeper itself verified with the core against its pin ever moves it; `None` while it holds no chain or can't open it.
    ///
    /// "This computer" is read from the chain and the keys, not from the record's id alone (`own_in`): a rotation made here keeps it under a
    /// new id, and a stop between the keeper's pin and its new record never makes that a removal.
    pub fn standing(&self) -> Option<super::leave::Standing> {
        let (kept, held) = self.held_now();
        if kept.heads.is_empty() {
            return None;
        }
        let core = Core::open(&self.hosted.environment).ok()?;
        let (chain, _) = self.held_chain(&core, &kept).ok()?;
        let own = self.own_in(&core, &self.held(&kept).0, &chain, held).ok()?;
        let home = super::take_in::native::home_of(&core, &chain).ok()?;
        let listed = super::take_in::native::lists(&core, &chain, &own).ok()?;
        core.end();
        Some(match (home, listed) {
            (Some(device), _) if device == own => super::leave::Standing::Home,
            // Removed by a rotation that replaced heads the keeper had pinned: held until the window, on its own chain, erased this device's
            // keys. Only keys the system says are gone count; a key store that can't say holds too.
            (_, false) if kept.replaced && !matches!(self.keys.public(&self.hosted.alias("background")), Ok(None)) => super::leave::Standing::Replaced,
            (_, false) => super::leave::Standing::Removed,
            (None, true) => super::leave::Standing::Dropped,
            (Some(_), true) => super::leave::Standing::Elsewhere,
        })
    }

    /// The account this keeper hosts.
    pub const fn account(&self) -> &[u8; 32] {
        &self.hosted.account
    }

    /// Which device hosts: its id as the keeper holds it now (the take-in's, or the one a rotation made here kept it under) and the tag its
    /// keys are named by.
    pub fn host(&self) -> ([u8; 16], &str) {
        (self.inner().own, &self.hosted.tag)
    }

    /// The keeper's record and its own id as they are now, read together.
    fn held_now(&self) -> (Kept, [u8; 16]) {
        let inner = self.inner();
        (inner.kept.clone(), inner.own)
    }

    /// The account's crypto environment, for a core instance of the agent's own.
    pub fn environment(&self) -> &str {
        &self.hosted.environment
    }

    // ---- Tickets, tunnel proofs and the edge's time (rules 41 and 42) ----

    /// The background key and the newest chain, checked to name the device as the home: what a ticket and a tunnel proof need, and no more.
    fn signing<T>(&self, inner: &mut Inner, sign: impl FnOnce(&Core, &Signer<'_>, &Tape, [u8; 32]) -> Result<T, Fault>) -> Result<T, Reply> {
        let core = Core::open(&self.hosted.environment).map_err(|_| refusal("unavailable", None))?;
        // A device whose background key the system no longer holds signs nothing again: its window erased its keys, as it does at once when a
        // rotation signed it out (client protocol, rule 258). `not_home` has the runtime read the chain from the relay (home spec, rule 68),
        // and only a head this keeper verifies there moves it; any other failure to open the key is no word, and is asked again.
        let open = |own: [u8; 16]| {
            Signer::open_as(&core, self.keys.as_ref(), &self.hosted, own).map_err(|fault| match fault {
                Fault::Refused(code) if code == "no_device" => refusal("not_home", None),
                _ => refusal("unavailable", None),
            })
        };
        let mut signer = open(inner.own)?;
        // `not_home` only where the backend says this computer isn't the home (rule 68's `not_the_home`, or a proof of a device it no longer lists):
        // a chain the keeper couldn't fetch, open or check against its pin is no word on where the Sylo lives, and the runtime tries again.
        let (chain, head) = self
            .newest_chain(&core, &signer, inner)
            .map_err(|code| if code == "backend_not_home" { refusal("not_home", None) } else { refusal("unavailable", None) })?;
        // A rotation the fetch pinned kept this computer under a new id, or one pinned earlier did while the key store couldn't say (`own_in`
        // asks it only while the held id is no longer listed): what is signed now names that one.
        let heads = self.held(&inner.kept).0;
        self.follow_own(&core, &heads, &chain, inner).map_err(|_| refusal("unavailable", None))?;
        if signer.id() != &inner.own {
            signer = open(inner.own)?;
        }
        if !Self::names_home(&core, &chain, signer.id()).map_err(|_| refusal("unavailable", None))? {
            return Err(refusal("not_home", None));
        }
        let made = sign(&core, &signer, &chain, head).map_err(|_| refusal("unavailable", None));
        core.end();
        made
    }

    fn ticket(&self, body: &[u8]) -> Reply {
        let read = Members::read(body, &["activation", "key"])
            .map_err(|_| "invalid_request")
            .and_then(|members| Ok((members.required("activation", 1, 2048)?, members.required("key", 32, 32)?)));
        let Ok((activation, key)) = read else { return refusal("invalid_request", None) };
        let activation_id = match Core::open(&self.hosted.environment).and_then(|core| decoded_id(&core, "activation-key", &activation)) {
            Ok(id) => id,
            Err(Fault::Refused(_)) => return refusal("invalid_request", None),
            Err(Fault::Broken) => return refusal("unavailable", None),
        };
        let mut inner = self.inner();
        let now = self.now();
        let made = self.signing(&mut inner, |core, signer, _, head| {
            let members = map(vec![
                ("account", Tape::bytes(&self.hosted.account)),
                ("bundle", Tape::bytes(&head)),
                ("device", Tape::bytes(signer.id())),
                ("activation", Tape::bytes(&activation)),
                ("key", Tape::bytes(&key)),
                ("at", int(now)),
                ("exp", int(now + TICKET_MS)),
            ]);
            let ticket = signer.sign(Unattended::HomeTicket, members)?;
            Ok((decoded_id(core, "home-ticket", &ticket)?, ticket))
        });
        match made {
            Ok((id, ticket)) => {
                inner.runtime = Some(Runtime { activation: activation_id, ticket: id });
                Reply::json(200, &json!({ "ticket": b64u::encode(&ticket) }))
            }
            Err(reply) => reply,
        }
    }

    fn tunnel_proof(&self, body: &[u8]) -> Reply {
        let read =
            Members::read(body, &["challenge", "ticket"]).and_then(|members| Ok((members.required("challenge", 32, 32)?, members.required("ticket", 32, 32)?)));
        let Ok((challenge, ticket)) = read else { return refusal("invalid_request", None) };
        let mut inner = self.inner();
        if inner.runtime.is_none_or(|runtime| runtime.ticket.as_slice() != ticket.as_slice()) {
            return refusal("wrong_ticket", None);
        }
        let now = self.now();
        let made = self.signing(&mut inner, |_, signer, _, head| {
            let members = map(vec![
                ("account", Tape::bytes(&self.hosted.account)),
                ("bundle", Tape::bytes(&head)),
                ("challenge", Tape::bytes(&challenge)),
                ("ticket", Tape::bytes(&ticket)),
                ("at", int(now)),
            ]);
            signer.sign(Unattended::TunnelProof, members)
        });
        match made {
            Ok(proof) => Reply::json(200, &json!({ "proof": b64u::encode(&proof) })),
            Err(reply) => reply,
        }
    }

    fn clock_from(&self, body: &[u8]) -> Reply {
        let Ok(Some(time)) = Members::read(body, &["time"]).and_then(|members| members.time("time")) else {
            return refusal("invalid_request", None);
        };
        self.inner().edge = Some(EdgeTime { edge: time, own: self.now() });
        Reply::json(200, &json!({}))
    }

    /// Rule 65: the keeper's clock against the newest edge time it took.
    fn clock_state(&self, edge: Option<EdgeTime>, now: u64) -> Clock {
        match edge {
            Some(taken) if now.saturating_sub(taken.own) <= EDGE_TIME_MS => {
                if taken.edge.abs_diff(taken.own) > SKEW_MS {
                    Clock::Skew
                } else {
                    Clock::Ok
                }
            }
            _ => Clock::None,
        }
    }

    // ---- The binding's routes (rules 35 and 42) ----

    fn release(&self, route: Release, call: &Call<'_>) -> Reply {
        let account = call.target.rsplit('/').next().unwrap_or_default();
        if route == Release::Other {
            return refusal("not_found", None);
        }
        if account != self.account {
            return refusal("invalid_request", None);
        }
        match route {
            Release::Redeem => self.redeem(call.body),
            Release::Stamp => self.stamp(call.body),
            Release::State => self.state(),
            Release::Cancel => self.cancel(call.body),
            Release::Other => refusal("not_found", None),
        }
    }

    fn cancel_records(kept: &Kept) -> Tape {
        Tape::Array(
            kept.cancels
                .iter()
                .filter_map(|record| match record {
                    Cancelled::Intent(id) => b64u::decode(id).ok().map(|id| map(vec![("intent", Tape::Bytes(id))])),
                    Cancelled::Routine(id) => Some(map(vec![("routine", Tape::text(id))])),
                    Cancelled::Task(id) => Some(map(vec![("task", Tape::text(id))])),
                })
                .collect(),
        )
    }

    fn pin_of(&self, core: &Core, kept: &Kept) -> Option<Value> {
        let (chain, head) = self.held_chain(core, kept).ok()?;
        let last = core.call("chain.last", vec![("chain", chain)]).ok()?;
        Some(json!({ "seq": core::uint(&last, "seq").ok()?, "id": b64u::encode(&head) }))
    }

    /// Rule 27's `state`, for the keeper (rule 66): its storage start, pin, identity key, pinned head and receipt chain head.
    fn state(&self) -> Reply {
        let inner = self.inner();
        let Ok(core) = Core::open(&self.hosted.environment) else { return refusal("unavailable", None) };
        let mut answer = Map::new();
        answer.insert(String::from("since"), json!(inner.kept.since));
        if let Ok((chain, head)) = self.held_chain(&core, &inner.kept) {
            if let Ok(last) = core.call("chain.last", vec![("chain", chain)]) {
                answer.insert(String::from("pin"), json!({ "seq": core::uint(&last, "seq").unwrap_or_default(), "id": b64u::encode(&head) }));
                if let Ok(identity) = core::bytes(&last, "identity") {
                    answer.insert(String::from("identity"), json!(b64u::encode(&identity)));
                }
            }
            if let Some(pinned) = inner.kept.heads.last() {
                answer.insert(String::from("head"), json!(pinned));
            }
        }
        if let Some(receipts) = &inner.kept.receipts {
            answer.insert(String::from("receipts"), json!({ "seq": receipts.seq, "id": receipts.id }));
        }
        Reply::json(200, &Value::Object(answer))
    }

    /// Rule 21 at home (key release spec, rule 64): a session intent as its device's stamp.
    fn stamp(&self, body: &[u8]) -> Reply {
        let intent = match Members::read(body, &["intent"]).and_then(|members| members.required("intent", 1, 4096)) {
            Ok(intent) => intent,
            Err(code) => return refusal(code, None),
        };
        let mut inner = self.inner();
        let now = self.now();
        let Ok(core) = Core::open(&self.hosted.environment) else { return refusal("unavailable", None) };
        let verify = |chain: &Tape| {
            core.call(
                "intent.verify",
                vec![
                    ("chain", chain.clone()),
                    ("intent", Tape::bytes(&intent)),
                    ("now", int(now)),
                    ("as", Tape::text("reader")),
                    ("cancelled", Tape::Array(Vec::new())),
                ],
            )
        };
        let mut verified = self.held_chain(&core, &inner.kept).map_err(Fault::Refused).and_then(|(chain, _)| verify(&chain));
        if matches!(&verified, Err(Fault::Refused(code)) if code == "unknown_bundle_head" || code == "unavailable") {
            // A head it doesn't hold: the newest chain the backend serves, once (rule 21), its requests signed with the background key.
            let newest = Signer::open_as(&core, self.keys.as_ref(), &self.hosted, inner.own)
                .map_err(|_| String::from("unavailable"))
                .and_then(|signer| self.newest_chain(&core, &signer, &mut inner));
            verified = match newest {
                Ok((chain, _)) => verify(&chain),
                Err(code) if code == "unavailable" => return refusal("unavailable", None),
                Err(code) => return refusal("stamp_refused", Some(&code)),
            };
        }
        let verified = match verified {
            Ok(verified) => verified,
            Err(fault) => return refusal("stamp_refused", Some(fault.code())),
        };
        if core::text(&verified, "kind").as_deref() != Ok("session") {
            return refusal("stamp_refused", Some("wrong_audience"));
        }
        let (Ok(device), Ok(nbf)) = (core::bytes(&verified, "device"), core::uint(&verified, "nbf")) else { return refusal("internal", None) };
        let mut kept = inner.kept.clone();
        kept.stamp(b64u::encode(&device), nbf.min(now));
        if self.store.write(&kept).is_err() {
            return refusal("unavailable", None);
        }
        inner.kept = kept;
        let pin = self.pin_of(&core, &inner.kept);
        Reply::json(200, &pin.map_or_else(|| json!({}), |pin| json!({ "pin": pin })))
    }

    /// Rule 27's `cancel` at the keeper (home spec, rule 42): a head that extends the pin, then a statement checked against the kept heads,
    /// its record kept for good.
    fn cancel(&self, body: &[u8]) -> Reply {
        let read = Members::read(body, &["head", "cancel"]).and_then(|members| Ok((members.bytes("head", 1, 2_097_152)?, members.bytes("cancel", 1, 4096)?)));
        let (head, cancel) = match read {
            Ok((None, None)) => return refusal("invalid_request", None),
            Ok(found) => found,
            Err(code) => return refusal(code, None),
        };
        let mut inner = self.inner();
        let Ok(core) = Core::open(&self.hosted.environment) else { return refusal("unavailable", None) };
        let mut answer = Map::new();
        if let Some(head) = head {
            answer.insert(String::from("head"), json!(self.take_head(&core, &mut inner, &head)));
        }
        if let Some(cancel) = cancel {
            answer.insert(String::from("cancel"), json!(self.take_cancel(&core, &mut inner, &cancel)));
        }
        if let Some(pin) = self.pin_of(&core, &inner.kept) {
            answer.insert(String::from("pin"), pin);
        }
        Reply::json(200, &Value::Object(answer))
    }

    fn take_head(&self, core: &Core, inner: &mut Inner, head: &[u8]) -> String {
        let decoded = match core.call("object.decode", vec![("type", Tape::text("bundle")), ("bytes", Tape::bytes(head))]) {
            Ok(decoded) => decoded,
            Err(fault) => return String::from(fault.code()),
        };
        let Some(object) = core::member(&decoded, "object") else { return String::from("invalid_object") };
        let Ok(seq) = core::uint(object, "seq") else { return String::from("invalid_object") };
        let held = inner.kept.heads.len() as u64;
        if held == 0 {
            // The keeper's chain starts from the backend's, against the take-in's pin, before any head is taken here.
            return String::from("unknown_bundle_head");
        }
        if seq < held {
            if inner.kept.heads.get(usize::try_from(seq).unwrap_or(usize::MAX)).is_some_and(|kept| *kept == b64u::encode(head)) {
                return String::from("taken");
            }
            // A head at a place the keeper holds another: a fork, which only a rotation replaces (crypto objects spec, rule 341).
            let rotation = core::member(object, "ext").is_some_and(|ext| core::member(ext, "!rotate").is_some());
            return if rotation { self.replace_fork(core, inner, head, seq) } else { String::from("bundle_fork") };
        }
        if seq != held {
            return String::from("chain_broken");
        }
        let mut heads: Vec<Vec<u8>> = self.held(&inner.kept).0;
        heads.push(head.to_vec());
        // The heads before it were checked against the pin when they were taken; the new head must extend them.
        let chain = match Self::chain_of(core, &heads) {
            Ok(chain) => chain,
            Err(fault) => return String::from(fault.code()),
        };
        let mut kept = inner.kept.clone();
        kept.heads.push(b64u::encode(head));
        let rotated = Self::ends_in_rotation(core, &chain);
        if rotated {
            kept.rotated();
        }
        if self.store.write(&kept).is_err() {
            return String::from("unavailable");
        }
        inner.kept = kept;
        if rotated {
            self.rotation_taken(inner, false);
            let _ = self.follow_own(core, &heads, &chain, inner);
        }
        String::from("taken")
    }

    /// The chain `heads` makes, opened in `core` and checked head by head from its genesis, against no pin.
    fn chain_of(core: &Core, heads: &[Vec<u8>]) -> Result<Tape, Fault> {
        let (genesis, rest) = heads.split_first().ok_or_else(|| Fault::Refused(String::from("chain_broken")))?;
        let opened = core.call("chain.open", vec![("heads", byte_list(std::slice::from_ref(genesis))), ("pinned", Tape::Null)])?;
        let chain = core::member(&opened, "handle").cloned().ok_or(Fault::Broken)?;
        for head in rest {
            core.call("chain.extend", vec![("chain", chain.clone()), ("head", Tape::bytes(head))])?;
        }
        Ok(chain)
    }

    /// Whether the last head of `chain` is a rotation head, as the core that verified it says (crypto objects spec, rule 336).
    fn ends_in_rotation(core: &Core, chain: &Tape) -> bool {
        let Ok(state) = core.call("chain.state", vec![("chain", chain.clone())]) else { return false };
        matches!(core::member(&state, "kinds"), Some(Tape::Array(kinds)) if kinds.last() == Some(&Tape::text("rotation")))
    }

    /// The keeper pinned a rotation head (key release spec, rules 80 and 81): what it kept under the chain before it is written away with
    /// the head (`Kept::rotated`), and the runtime's ticket is no longer the runtime's, so nothing is released until the keeper signs one
    /// under the chain as it now stands. A computer the rotation removed gets none (`not_home`), and its agent wipes the home (home spec, rule 67).
    fn rotation_taken(&self, inner: &mut Inner, replaced: bool) {
        inner.runtime = None;
        self.log.event("home.keeper.rotated", &[("replaced", u64::from(replaced)), ("heads", inner.kept.heads.len() as u64)]);
    }

    /// A rotation beats a plain fork (crypto objects spec, rule 341; key release spec, rule 80), at the keeper: `head`, a rotation head at
    /// `seq`, where the keeper holds another. The keeper can't fetch the backend's chain for it, as a computer a rotation removed makes no
    /// host request (backend API spec, rule 158), so it takes the head the runtime passed, which the relay pinned by the same rule, and only
    /// on its own checks: the head verifies on the heads kept before its place, its rotate statement included; every head the keeper holds
    /// from that place on is plain; and the chain holds no fewer rotations than the one it replaces. The head that made this computer the
    /// home, and the heads before it, are never replaced: they came from the backend's chain. Anything else stays `bundle_fork`.
    fn replace_fork(&self, core: &Core, inner: &mut Inner, head: &[u8], seq: u64) -> String {
        let fork = || String::from("bundle_fork");
        let now = self.now();
        if seq <= u64::from(self.hosted.pin.0) || inner.unverified.is_some_and(|at| now.saturating_sub(at) < UNVERIFIED_MS) {
            return fork();
        }
        let held = self.held(&inner.kept).0;
        let Some(before) = usize::try_from(seq).ok().and_then(|place| held.get(..place)) else { return fork() };
        let mut heads = before.to_vec();
        heads.push(head.to_vec());
        let replaced = Self::chain_of(core, &heads).and_then(|chain| {
            let kept = Self::chain_of(core, &held)?;
            let record = core::uint(&core.call("chain.state", vec![("chain", kept.clone())])?, "rotations")?;
            core.call("chain.replace_fork", vec![("kept", kept), ("chain", chain.clone()), ("rotations", int(record))])?;
            Ok(chain)
        });
        let Ok(chain) = replaced else {
            // Whatever the test failed on, a chain with fewer rotations than the one kept among them: the head is a fork (home spec, rule 42).
            inner.unverified = Some(now);
            return fork();
        };
        let mut kept = inner.kept.clone();
        kept.heads = heads.iter().map(|each| b64u::encode(each)).collect();
        // For good: where this chain leaves the computer was reached by a replacement, which wipes nothing alone (`standing`).
        kept.replaced = true;
        kept.rotated();
        if self.store.write(&kept).is_err() {
            return String::from("unavailable");
        }
        inner.kept = kept;
        self.rotation_taken(inner, true);
        // A rotation made here replaced the plain head: it keeps this computer, and the keeper follows it as it follows one taken in order.
        let _ = self.follow_own(core, &heads, &chain, inner);
        String::from("taken")
    }

    fn take_cancel(&self, core: &Core, inner: &mut Inner, cancel: &[u8]) -> String {
        let chain = match self.held_chain(core, &inner.kept) {
            Ok((chain, _)) => chain,
            Err(code) => return if code == "unavailable" { String::from("unknown_bundle_head") } else { code },
        };
        let verified = match core.call("cancel.verify", vec![("chain", chain), ("cancel", Tape::bytes(cancel)), ("now", int(self.now()))]) {
            Ok(verified) => verified,
            Err(fault) => return String::from(fault.code()),
        };
        let names = core::text(&verified, "names").unwrap_or_default();
        let record = match (names.as_str(), core::member(&verified, "target")) {
            ("intent", Some(Tape::Bytes(id))) => Some(Cancelled::Intent(b64u::encode(id))),
            ("routine", Some(Tape::Text(id))) => Some(Cancelled::Routine(id.clone())),
            ("task", Some(Tape::Text(id))) => Some(Cancelled::Task(id.clone())),
            _ => None,
        };
        if let Some(record) = record {
            let mut kept = inner.kept.clone();
            kept.cancel(record);
            if self.store.write(&kept).is_err() {
                return String::from("unavailable");
            }
            inner.kept = kept;
        }
        String::from("recorded")
    }

    /// A move's keys (home spec, rule 51): `activation` the runtime's own, `for` `import` or `tail`. Checked against the move's record
    /// (`move_in::Moving::authorize`) and, with the crypto core, against the newest chain the backend serves: for the import, the move statement
    /// still verifies (for this account, to this computer, by its presence key, no head naming a home yet, before its `exp`), and for the tail the
    /// newest head names this computer as the home. Then a session intent for `core` alone, signed with the background key for that activation, its
    /// keys sealed to it, its Unlock Log entry appended and the intent recorded before the answer, all in one instance of the core.
    ///
    /// **One at a time, and an end wins.** This keeper makes one move's keys at a time (its lock is held from the record's first check to the
    /// answer), so a second request for the same activation finds the first's intent recorded. The record is checked under its own lock
    /// (`move_in::locked`) before the network requests, and checked again under it, as it is then, before the intent is recorded and given:
    /// a move the take-in ended, the agent marked done, or the take-in began again with another statement while this signed gets no intent,
    /// and neither does a second for the same activation and purpose from another keeper. Such an intent is in the Unlock Log, never given.
    fn move_keys(&self, body: &[u8]) -> Reply {
        let read = Members::read(body, &["activation", "for"]).and_then(|members| {
            let activation = members.required("activation", 1, 2048)?;
            let purpose = match members.0.get("for") {
                Some(Value::String(text)) => Purpose::named(text).ok_or("invalid_request")?,
                _ => return Err("invalid_request"),
            };
            Ok((activation, purpose))
        });
        let Ok((activation, purpose)) = read else { return refusal("invalid_request", None) };
        let Some(mode) = self.moving.as_ref() else { return refusal("not_moving", None) };
        // The take-in's keeper makes the import's alone, and the home's keeper the tail's alone.
        if mode.statement.is_some() != (purpose == Purpose::Import) {
            return refusal("not_moving", None);
        }
        let Ok(core) = Core::open(&self.hosted.environment) else { return refusal("unavailable", None) };
        let answer = self.move_keys_in(&core, &mode.record, &activation, purpose);
        // The root key's instance ends here, whatever the outcome.
        core.end();
        answer
    }

    fn move_keys_in(&self, core: &Core, record: &Path, activation: &[u8], purpose: Purpose) -> Reply {
        let now = self.now();
        let activation_id = match decoded_id(core, "activation-key", activation) {
            Ok(id) => id,
            Err(Fault::Refused(_)) => return refusal("invalid_request", None),
            Err(Fault::Broken) => return refusal("unavailable", None),
        };
        let aud = b64u::encode(&activation_id);
        // One move's keys at a time in this keeper: held until the answer.
        let mut inner = self.inner();
        let checked = move_in::locked(record, |held| Ok(held.ok_or(Refused::NotMoving).and_then(|held| held.authorize(purpose, &aud, now).map(|()| held))));
        let moving = match checked {
            Ok(Ok(moving)) => moving,
            Ok(Err(refused)) => return refusal(refused.code(), None),
            Err(_) => return refusal("unavailable", None),
        };
        let Ok(signer) = Signer::open_as(core, self.keys.as_ref(), &self.hosted, inner.own) else { return refusal("unavailable", None) };
        let (chain, head) = match self.newest_chain(core, &signer, &mut inner) {
            Ok(found) => found,
            Err(code) if code == "unavailable" => return refusal("unavailable", None),
            Err(_) => return refusal("not_moving", None),
        };
        let held = match purpose {
            Purpose::Import => {
                let Ok(statement) = b64u::decode(&moving.statement) else { return refusal("not_moving", None) };
                let id = b64u::decode(&moving.id).unwrap_or_default();
                let verified = core.call(
                    "home_move.verify",
                    vec![
                        ("chain", chain.clone()),
                        ("move", Tape::Bytes(statement)),
                        ("now", int(now)),
                        ("taken", Tape::Array(Vec::new())),
                        ("current", Tape::Bytes(id)),
                    ],
                );
                match verified {
                    Ok(verified) if core::member(&verified, "to") == Some(&Tape::bytes(&inner.own)) => Ok(()),
                    Ok(_) => Err(String::from("wrong_device")),
                    Err(fault) => Err(String::from(fault.code())),
                }
            }
            Purpose::Tail => match Self::names_home(core, &chain, &inner.own) {
                Ok(true) => Ok(()),
                Ok(false) => Err(String::from("not_home")),
                Err(_) => return refusal("unavailable", None),
            },
        };
        if let Err(code) = held {
            return refusal("not_moving", Some(&code));
        }
        // The intent's keys are the device's: it opens here, after every check, and its instance ends before the answer.
        let Ok(device) = Device::open_as(core, self.keys.as_ref(), &self.hosted, inner.own) else { return refusal("unavailable", None) };
        let made = (|| {
            let epoch = core.call("chain.current_epoch", vec![("chain", chain.clone()), ("scope", Tape::text("core")), ("now", int(now))])?;
            let current = u64::try_from(match core::member(&epoch, "epoch") {
                Some(Tape::Int(epoch)) => *epoch,
                _ => return Err(Fault::Broken),
            })
            .map_err(|_| Fault::Broken)?;
            let mut scopes = vec![map(vec![("scope", Tape::text("core")), ("epoch", int(current))])];
            if current > 1 {
                scopes.insert(0, map(vec![("scope", Tape::text("core")), ("epoch", int(current - 1))]));
            }
            let mut nonce = [0_u8; 16];
            random(&mut nonce).map_err(|_| Fault::Broken)?;
            let members = map(vec![
                ("kind", Tape::text("session")),
                ("account", Tape::bytes(&self.hosted.account)),
                ("bundle", Tape::bytes(&head)),
                ("scopes", Tape::Array(scopes)),
                ("nbf", int(now)),
                ("exp", int(moving.intent_exp(purpose, now))),
                ("nonce", Tape::bytes(&nonce)),
                ("reads", int(1)),
                ("aud", Tape::bytes(&activation_id)),
            ]);
            let intent = device.sign(Unattended::MoveIntent, members)?;
            let sealed = core.call(
                "device.seal_intent_keys",
                vec![("handle", device.handle()), ("activationKey", Tape::bytes(activation)), ("intent", Tape::Bytes(intent.clone()))],
            )?;
            let entry = core.call(
                "device.log_entry",
                vec![("handle", device.handle()), ("chain", chain.clone()), ("intent", Tape::Bytes(intent.clone())), ("at", int(now)), ("now", int(now))],
            )?;
            Ok((intent, core::bytes(&sealed, "sealed")?, core::bytes(&entry, "envelope")?))
        })();
        let Ok((intent, sealed, envelope)) = made else { return refusal("unavailable", None) };
        let mut key = [0_u8; 16];
        if random(&mut key).is_err() {
            return refusal("unavailable", None);
        }
        let entry = json!({ "id": b64u::encode(&key), "envelope": b64u::encode(&envelope) }).to_string();
        // Logged before it is given, as a release is: an entry the backend didn't take gives the runtime nothing.
        if !self.host_request(&device, &head, "POST", "/v1/unlock-log", entry.as_bytes()).is_ok_and(|answer| answer.status == 200) {
            return refusal("unavailable", None);
        }
        // Recorded on the record as it is now, checked again under its lock: an end, a done or another statement written meanwhile wins.
        let recorded = move_in::locked(record, |held| {
            let at = self.now();
            let Some(mut held) = held.filter(|held| held.id == moving.id && held.statement == moving.statement) else { return Ok(Err(Refused::NotMoving)) };
            if let Err(refused) = held.authorize(purpose, &aud, at) {
                return Ok(Err(refused));
            }
            held.issued.push(Issued { activation: aud.clone(), purpose, at });
            held.at = at;
            move_in::write(record, &held).map(|()| Ok(()))
        });
        match recorded {
            Ok(Ok(())) => {}
            Ok(Err(refused)) => return refusal(refused.code(), None),
            Err(_) => return refusal("unavailable", None),
        }
        self.log.event("home.keeper.move_keys", &[("purpose", u64::from(purpose == Purpose::Tail))]);
        Reply::json(200, &json!({ "intent": b64u::encode(&intent), "keys": b64u::encode(&sealed) }))
    }

    /// A home's release (key release spec, rules 60 to 63 and 66).
    fn redeem(&self, body: &[u8]) -> Reply {
        let request = match Redeem::read(body) {
            Ok(request) => request,
            Err(code) => return refusal(code, None),
        };
        let mut inner = self.inner();
        let now = self.now();
        inner.kept.lapse(now);
        let Ok(core) = Core::open(&self.hosted.environment) else { return refusal("unavailable", None) };
        let clock = self.clock_state(inner.edge, now);
        let runtime = inner.runtime;
        let mut steps =
            Redeeming { keeper: self, inner: &mut inner, core: &core, request: &request, now, clock, runtime, found: Found::default(), device: None };
        let answer = match check::home_release_check(&mut steps) {
            Err(Refusal { code, detail }) => refusal(code, detail.as_deref()),
            Ok(Outcome::Release) => match steps.found.made.take() {
                Some((receipt, release)) => Reply::json(200, &json!({ "receipt": receipt, "release": release, "retry": false })),
                None => refusal("internal", None),
            },
            Ok(Outcome::Retry) => steps.retry(),
        };
        drop(steps);
        // The root key's instance ends here, whatever the outcome: nothing it opened outlives the request.
        core.end();
        answer
    }
}

/// The keeper's record, for its tests to read.
#[cfg(test)]
pub(crate) type KeptRecord = Kept;

#[cfg(test)]
impl Keeper {
    /// What the keeper's file holds now, read from the disk and not from memory.
    pub(crate) fn record_on_disk(&self) -> Kept {
        self.store.load(self.now()).expect("the keeper's record")
    }
}

/// A `redeem` request (key release spec, rule 27; home spec, rule 35).
struct Redeem {
    intent: Vec<u8>,
    parent: Option<Vec<u8>>,
    activation: Vec<u8>,
    occurrence: Option<u64>,
    proof: Option<Vec<u8>>,
    hash: Option<Vec<u8>>,
}

impl Redeem {
    fn read(body: &[u8]) -> Result<Self, &'static str> {
        let members = Members::read(body, &["intent", "parent", "activation", "occurrence", "proof", "hash"])?;
        let request = Self {
            intent: members.required("intent", 1, 4096)?,
            parent: members.bytes("parent", 1, 4096)?,
            activation: members.required("activation", 1, 2048)?,
            occurrence: members.time("occurrence")?,
            proof: members.bytes("proof", 1, 2048)?,
            hash: members.bytes("hash", 32, 32)?,
        };
        // A channel's hash goes with a proof alone; whether either fits the intent is step 5's.
        if request.hash.is_some() != request.proof.is_some() {
            return Err("invalid_request");
        }
        Ok(request)
    }
}

/// What the steps found, for those after them and for the answer.
#[derive(Default)]
struct Found {
    activation: Option<[u8; 32]>,
    chain: Option<Tape>,
    head: Option<[u8; 32]>,
    devices: Vec<Vec<u8>>,
    intent_id: Option<[u8; 32]>,
    root_id: Option<String>,
    kind: Option<Kind>,
    schedule: Option<Value>,
    nbf: u64,
    exp: u64,
    releases: u64,
    until: Option<u64>,
    slot: Option<String>,
    scopes: Option<Vec<ScopeEpoch>>,
    made: Option<(String, String)>,
}

/// A release as rule 63 makes it: the home receipt and its id, the release sealed to the activation, and its Unlock Log entry's envelope.
struct Sealed {
    receipt: Vec<u8>,
    receipt_id: [u8; 32],
    release: Vec<u8>,
    envelope: Vec<u8>,
}

/// One `redeem`, step by step: each step reads what those before it found.
struct Redeeming<'k> {
    keeper: &'k Keeper,
    inner: &'k mut Inner,
    core: &'k Core,
    request: &'k Redeem,
    now: u64,
    clock: Clock,
    runtime: Option<Runtime>,
    found: Found,
    /// The home device, opened at step 8 in this request's instance, and ended with it.
    device: Option<Device<'k>>,
}

fn code_of(fault: &Fault) -> String {
    String::from(fault.code())
}

impl Redeeming<'_> {
    fn cancelled(&self) -> Tape {
        Keeper::cancel_records(&self.inner.kept)
    }

    fn chain_handle(&self) -> Tape {
        self.found.chain.clone().unwrap_or(Tape::Null)
    }

    fn row(&self) -> Option<&Served> {
        self.inner.kept.served(self.found.root_id.as_deref()?, self.found.slot.as_deref()?)
    }

    fn slot(&self) -> Option<String> {
        match self.found.kind? {
            Kind::Routine => self.request.occurrence.map(|occurrence| occurrence.to_string()),
            Kind::Task | Kind::Web => self.found.activation.map(|activation| format!("activation:{}", b64u::encode(&activation))),
        }
    }

    /// Appends `entry` to the Unlock Log with a host request of the device's (backend API spec, rules 68 and 165): whether the backend took it.
    fn append(&self, entry: &Entry) -> bool {
        let (Some(device), Some(head)) = (&self.device, self.found.head) else { return false };
        let body = json!({ "id": entry.id, "envelope": entry.envelope }).to_string();
        self.keeper.host_request(device, &head, "POST", "/v1/unlock-log", body.as_bytes()).is_ok_and(|answer| answer.status == 200)
    }

    /// A kept receipt served again (rule 33), its Unlock Log entry sent first while it isn't known to be in the log.
    fn retry(&mut self) -> Reply {
        let Some(row) = self.row().cloned() else { return refusal("internal", None) };
        if let Some(entry) = &row.unlogged {
            if !self.append(entry) {
                return refusal("unavailable", None);
            }
            let mut kept = self.inner.kept.clone();
            if let Some(kept_row) = kept.served.iter_mut().find(|served| served.root == row.root && served.slot == row.slot) {
                kept_row.unlogged = None;
            }
            if self.keeper.store.write(&kept).is_ok() {
                self.inner.kept = kept;
            }
        }
        Reply::json(200, &json!({ "receipt": row.receipt, "release": row.release, "retry": true }))
    }

    /// The receipt signed, the release sealed and the entry made: what rule 63 records.
    fn seal(&self, members: Tape, scopes: &[ScopeEpoch]) -> Result<Sealed, Fault> {
        let device = self.device.as_ref().ok_or(Fault::Broken)?;
        let receipt = device.sign(Unattended::HomeReceipt, members)?;
        let receipt_id = decoded_id(self.core, "home-receipt", &receipt)?;
        let release = self.core.call(
            "device.seal_home_release",
            vec![
                ("handle", device.handle()),
                ("chain", self.chain_handle()),
                ("activationKey", Tape::bytes(&self.request.activation)),
                ("receipt", Tape::bytes(&receipt_id)),
                ("scopes", Tape::Array(scopes.iter().map(ScopeEpoch::tape).collect())),
            ],
        )?;
        let release = core::bytes(&release, "release")?;
        let entry = self.core.call(
            "log.seal_entry",
            vec![
                ("chain", self.chain_handle()),
                ("event", Tape::text("release")),
                ("receipt", Tape::bytes(&receipt)),
                ("at", int(self.now)),
                ("now", int(self.now)),
            ],
        )?;
        Ok(Sealed { receipt, receipt_id, release, envelope: core::bytes(&entry, "envelope")? })
    }

    /// Rule 63: the receipt signed, the release sealed and its entry made, all recorded in one write, then the entry appended; an entry the
    /// backend didn't take leaves nothing recorded.
    fn release(&mut self) -> bool {
        let (Some(head), Some(intent_id), Some(activation), Some(scopes), Some(root), Some(slot), Some(kind)) = (
            self.found.head,
            self.found.intent_id,
            self.found.activation,
            self.found.scopes.clone(),
            self.found.root_id.clone(),
            self.found.slot.clone(),
            self.found.kind,
        ) else {
            return false;
        };
        let previous = self.inner.kept.clone();
        let seq = previous.receipts.as_ref().map_or(1, |head| head.seq + 1);
        let due = if kind == Kind::Routine { self.request.occurrence.unwrap_or(self.now) } else { self.now };
        let mut members = vec![
            ("account", Tape::bytes(&self.keeper.hosted.account)),
            ("bundle", Tape::bytes(&head)),
            ("seq", int(seq)),
            ("intent", Tape::bytes(&intent_id)),
            ("aud", Tape::bytes(&activation)),
            ("scopes", Tape::Array(scopes.iter().map(ScopeEpoch::tape).collect())),
            ("due", int(due)),
            ("at", int(self.now)),
        ];
        if let Some(prev) = previous.receipts.as_ref().and_then(|head| b64u::decode(&head.id).ok()) {
            members.push(("prev", Tape::Bytes(prev)));
        }
        let Ok(Sealed { receipt, receipt_id, release, envelope }) = self.seal(map(members), &scopes) else { return false };
        let mut entry_id = [0_u8; 16];
        if random(&mut entry_id).is_err() {
            return false;
        }
        let entry = Entry { id: b64u::encode(&entry_id), envelope: b64u::encode(&envelope) };
        let mut kept = previous.clone();
        kept.receipts = Some(ReceiptHead { seq, id: b64u::encode(&receipt_id) });
        let earlier = kept.served(&root, &slot).map(|row| row.made);
        // A routine's budget counts occurrences, the first release of each; a task's and a web intent's count releases (rules 14, 18 and 53).
        if kind != Kind::Routine || earlier.is_none() {
            *kept.roots.entry(root.clone()).or_insert(0) += 1;
        }
        kept.served.retain(|row| !(row.root == root && row.slot == slot));
        kept.served.push(Served {
            root,
            slot,
            made: earlier.unwrap_or(0) + 1,
            until: self.found.until.unwrap_or(self.found.exp),
            aud: b64u::encode(&activation),
            receipt: b64u::encode(&receipt),
            release: b64u::encode(&release),
            scopes,
            unlogged: Some(entry.clone()),
        });
        // Recorded before the entry goes, so a crash after the backend took it can't sign the same `seq` twice; taken back if it didn't.
        if self.keeper.store.write(&kept).is_err() {
            return false;
        }
        if !self.append(&entry) {
            let _ = self.keeper.store.write(&previous);
            self.inner.kept = previous;
            return false;
        }
        if let Some(row) = kept.served.last_mut() {
            row.unlogged = None;
        }
        let _ = self.keeper.store.write(&kept);
        self.inner.kept = kept;
        self.found.made = Some((b64u::encode(&receipt), b64u::encode(&release)));
        true
    }

    /// What the root intent says that the due check and budgets read: the intent itself, or the one a renewal renews.
    fn root(&mut self) -> Result<(), String> {
        let decode = |bytes: &[u8]| self.core.call("object.decode", vec![("type", Tape::text("intent")), ("bytes", Tape::bytes(bytes))]);
        let intent = decode(&self.request.intent).map_err(|fault| code_of(&fault))?;
        let object = core::member(&intent, "object").cloned().ok_or_else(|| String::from("invalid_object"))?;
        let renewal = core::text(&object, "kind").as_deref() == Ok("renewal");
        if renewal != self.request.parent.is_some() {
            return Err(String::from("wrong_parent"));
        }
        let root = match &self.request.parent {
            Some(parent) => {
                let decoded = decode(parent).map_err(|_| String::from("wrong_parent"))?;
                core::member(&decoded, "object").cloned().ok_or_else(|| String::from("wrong_parent"))?
            }
            None => object,
        };
        let kind = match core::text(&root, "kind").as_deref() {
            Ok("routine") => Kind::Routine,
            Ok("task") => Kind::Task,
            Ok("web") => Kind::Web,
            _ => return Err(String::from("wrong_audience")),
        };
        let wrong = || String::from("wrong_audience");
        self.found.kind = Some(kind);
        self.found.nbf = core::uint(&root, "nbf").map_err(|_| wrong())?;
        self.found.exp = core::uint(&root, "exp").map_err(|_| wrong())?;
        self.found.releases = core::uint(&root, "releases").map_err(|_| wrong())?;
        self.found.schedule = core::member(&root, "schedule").and_then(json_of);
        Ok(())
    }
}

impl Steps for Redeeming<'_> {
    fn activation(&mut self) -> Result<(), String> {
        let id = decoded_id(self.core, "activation-key", &self.request.activation).map_err(|fault| code_of(&fault))?;
        // Only the activation of the runtime the keeper started, and signed its current ticket for, gets a release (rule 62, step 1).
        if self.runtime.is_none_or(|runtime| runtime.activation != id) {
            return Err(String::from("wrong_audience"));
        }
        self.found.activation = Some(id);
        Ok(())
    }

    fn clock(&mut self) -> Clock {
        self.clock
    }

    fn chain(&mut self) -> Result<(), String> {
        let (chain, head) = self.keeper.held_chain(self.core, &self.inner.kept)?;
        let home = self.core.call("chain.home", vec![("chain", chain.clone())]).map_err(|fault| code_of(&fault))?;
        let last = self.core.call("chain.last", vec![("chain", chain.clone())]).map_err(|fault| code_of(&fault))?;
        let Some(Tape::Array(devices)) = core::member(&last, "devices") else { return Err(String::from("internal")) };
        self.found.devices = devices.iter().filter_map(|device| core::bytes(device, "id").ok()).collect();
        // The keeper's own device, as it holds it now, without its keys: only step 8 opens the device itself.
        if core::member(&home, "device") != Some(&Tape::bytes(&self.inner.own)) {
            return Err(String::from("not_home"));
        }
        self.found.chain = Some(chain);
        self.found.head = Some(head);
        Ok(())
    }

    fn intent(&mut self) -> Result<(), String> {
        self.root()?;
        let mut args = vec![
            ("chain", self.chain_handle()),
            ("intent", Tape::bytes(&self.request.intent)),
            ("now", int(self.now)),
            ("as", Tape::text("background")),
            ("cancelled", self.cancelled()),
        ];
        if let Some(parent) = &self.request.parent {
            args.push(("parent", Tape::bytes(parent)));
        }
        let verified = self.core.call("intent.verify", args).map_err(|fault| code_of(&fault))?;
        self.found.intent_id = Some(core::array(&verified, "id").map_err(|fault| code_of(&fault))?);
        self.found.root_id = Some(b64u::encode(&core::bytes(&verified, "root").map_err(|fault| code_of(&fault))?));
        self.found.slot = self.slot();
        Ok(())
    }

    fn kind(&mut self) -> Kind {
        self.found.kind.unwrap_or(Kind::Task)
    }

    fn has_occurrence(&self) -> bool {
        self.request.occurrence.is_some()
    }

    fn has_proof(&self) -> bool {
        self.request.proof.is_some()
    }

    fn due(&mut self) -> Result<(), String> {
        let schedule = self.found.schedule.clone().unwrap_or(Value::Null);
        let as_ms = |time: u64| i64::try_from(time).unwrap_or(i64::MAX);
        let until =
            schedule::due(&schedule, as_ms(self.found.nbf), as_ms(self.inner.kept.since), as_ms(self.request.occurrence.unwrap_or_default()), as_ms(self.now))
                .map_err(|refused| String::from(refused.code()))?;
        self.found.until = u64::try_from(until).ok();
        Ok(())
    }

    fn proof(&mut self) -> Result<(), String> {
        let (Some(proof), Some(hash)) = (&self.request.proof, &self.request.hash) else { return Err(String::from("invalid_object")) };
        self.core
            .call(
                "channel_proof.verify",
                vec![
                    ("chain", self.chain_handle()),
                    ("proof", Tape::bytes(proof)),
                    ("hash", Tape::bytes(hash)),
                    ("now", int(self.now)),
                    ("intent", Tape::bytes(&self.request.intent)),
                    ("cancelled", self.cancelled()),
                ],
            )
            .map(|_| ())
            .map_err(|fault| code_of(&fault))
    }

    fn active(&mut self) -> bool {
        let since = self.now.saturating_sub(INACTIVE_MS);
        self.found.devices.iter().any(|device| self.inner.kept.stamps.get(&b64u::encode(device)).is_some_and(|seen| *seen > since))
    }

    fn kept(&mut self) -> bool {
        let activation = self.found.activation.map(|activation| b64u::encode(&activation));
        self.row().is_some_and(|row| Some(&row.aud) == activation.as_ref())
    }

    fn known(&mut self) -> bool {
        self.row().is_some()
    }

    fn served(&mut self) -> u64 {
        self.found.root_id.as_ref().and_then(|root| self.inner.kept.roots.get(root)).copied().unwrap_or(0)
    }

    fn releases(&mut self) -> u64 {
        self.found.releases
    }

    fn made(&mut self) -> u64 {
        self.row().map_or(0, |row| row.made)
    }

    fn keys(&mut self) -> Result<(), String> {
        let device = Device::open_as(self.core, self.keeper.keys.as_ref(), &self.keeper.hosted, self.inner.own).map_err(|_| String::from("unavailable"))?;
        let scopes = self
            .core
            .call(
                "device.home_release_scopes",
                vec![("handle", device.handle()), ("chain", self.chain_handle()), ("intent", Tape::bytes(&self.request.intent))],
            )
            .and_then(|found| ScopeEpoch::list(&found, "scopes"));
        self.device = Some(device);
        match scopes {
            Ok(scopes) => {
                self.found.scopes = Some(scopes);
                Ok(())
            }
            Err(Fault::Broken) => Err(String::from("unavailable")),
            Err(Fault::Refused(code)) => Err(code),
        }
    }

    fn left(&mut self) -> usize {
        self.found.scopes.as_ref().map_or(0, Vec::len)
    }

    fn covered(&mut self) -> bool {
        let released = self.found.scopes.clone().unwrap_or_default();
        self.row().is_some_and(|row| row.scopes.iter().all(|scope| released.contains(scope)))
    }

    fn logged(&mut self) -> bool {
        self.release()
    }
}

/// Whether a refusal of the keeper's host request says the backend no longer takes this Mac as the home: `not_the_home`, or a proof of a
/// device its stored chain no longer lists (backend API spec, rule 158).
fn no_longer_home(body: &[u8]) -> bool {
    serde_json::from_slice::<Value>(body).is_ok_and(|json| matches!(json["error"].as_str(), Some("not_the_home" | "proof_refused")))
}
