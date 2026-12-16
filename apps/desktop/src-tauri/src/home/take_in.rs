//! Taking a Sylo in on this computer: the take-in's state machine, which the window's `home_take_in` runs up to the commit and the agent finishes
//! after it, so quitting the window once the head is posted doesn't stop it. A new person's (nothing to move) and an existing account's Sylo
//! moving in from the cloud (home spec, rules 50 to 54; the client protocol, rules 958 to 960) take the same steps, the second with the
//! move's own between the keys and the commit.
//!
//! What follows is said of a Mac, and holds on Windows with the TPM for the Secure Enclave and Windows Hello for Touch ID.
//!
//! The steps, as the page names them (`MOVE_STEPS`: space, keys, moving, checking):
//! - **space**: the agent registered with the system and its runtime started and healthy on this Mac (`register`, `supervise`).
//! - **keys**: the native sheet (one at a time; three declines turn the page away for ten minutes), then one presence check, Touch ID or the
//!   Mac's password, under which the computer's own presence key signs the move statement (crypto objects spec, rule 278) and the home
//!   statement (rule 266); the device's root key then signs the head that names this Mac as the home (rule 265). The page can't answer the
//!   sheet, and nothing here signs without it.
//! - **moving**: under the move statement, as host requests (backend API spec, rule 160), the newest chain is read and checked to be the one the
//!   statement follows, and whether the account has anything to move (a record of a Sylo scope at the backend, or a backup). A home folder
//!   another Mac of this account left here (a Time Machine copy) is taken in place (`restore`); another account's is refused and left as it
//!   is. With something to move, the move itself:
//!   - **begin** (`Ended::Begin`): the page sends the cloud Sylo `home_move_begin` with the statement, on its own connection, and hands back
//!     the cloud's `home_move` `ready` (its package's manifest and storage version, and the activation key object the page's connection
//!     proved) or its refusal; a statement near its end is signed again, the page told to abort the move of the one before;
//!   - **importing**: the move's record (`move_in`) written, the agent, as the take-in's keeper, has the runtime take the package in and copy
//!     what the backend holds of the Sylo's scopes, and the take-in waits for it; a newer storage than this Mac's runtime is refused, and the
//!     page told to abort.
//! - **checking**: the head stored. The window's page posts it, as it posts any head its device signs (backend API spec, rule 22), and the
//!   take-in reads it back from the backend itself; only then is `device.json` written (0600), and the agent, which reads it only at its
//!   start, starts again as the keeper of this home.
//!
//! Every step is written to `take-in.json` (0600, written whole) before it acts, so a kill, a crash or a restart at any point resumes where it
//! was. Nothing about where the Sylo lives changes before the head is stored (rule 278: a move statement commits nothing), so every step
//! before it may fail, or be cancelled (`home_cancel`), with nothing to undo but this Mac's own folder. After it the take-in only goes
//! forward: the window and the agent both finish it once they read the head back, the same record written either way.
//!
//! One account per person on this Mac: a take-in for another account than the one this Mac hosts, or than a take-in under way, is refused.

use std::fs;
use std::io::{self, Read};
use std::path::Path;

use serde::{Deserialize, Serialize};

use super::keeper::device::{self, Hosted};
use super::keeper::write_private;
// The restored folder's module by another name, so no line here reads like the settings' writers to `no_op_touches_policy`.
use super::restore as home_folder;
use super::{Places, private};
use crate::hands::b64u;

pub mod native;

/// The record's name in the home's folder.
pub const FILE: &str = "take-in.json";
/// The record's form; a reader takes no other.
const VERSION: u32 = 1;
/// The most the record holds: a head is at most 2 MiB (crypto objects spec, rule 49), here in base64url, beside a few short members.
const MAX_RECORD: u64 = 3 * 1024 * 1024;
/// How long before a move statement's end the take-in signs a new one rather than use it.
const STATEMENT_MARGIN_MS: u64 = 120_000;
/// How many times one run signs again because another device's head came first (rule 267; the design's "retry the commit once").
const SIGNINGS: u32 = 2;
/// The most steps one run takes: every step once, and each signing again's few more, with room to spare.
const TURNS: u32 = 24;

/// Where a take-in stands, written before each step acts.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Step {
    Space,
    Keys,
    Moving,
    /// An account with something to move: the page begins the move with the cloud Sylo.
    Begin,
    /// The cloud's package is ready: the agent takes it in.
    Importing,
    /// Signed and checked: the head waits to be stored.
    Commit,
}

impl Step {
    /// The step as the page's `MOVE_STEPS` names it, and the ones done before it.
    pub const fn shown(self) -> (&'static str, &'static [&'static str]) {
        match self {
            Self::Space => ("space", &[]),
            Self::Keys => ("keys", &["space"]),
            Self::Moving | Self::Begin | Self::Importing | Self::Commit => ("moving", &["space", "keys"]),
        }
    }
}

/// What the keys step signed, kept until the head is stored.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Signed {
    /// The move statement (`home-move`), base64url, and its `exp`.
    pub statement: String,
    pub exp: u64,
    /// The head that names this Mac as the home, base64url, its `seq` and id, and the id of the head it follows.
    pub head: String,
    pub seq: u32,
    pub id: String,
    pub prev: String,
}

/// The cloud's move package, as the page handed it back from `home_move` `ready`: its manifest and storage version, and the activation key
/// object the page's connection proved (base64url), for the statement of id `statement`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Ready {
    pub statement: String,
    pub manifest: String,
    pub storage: u64,
    pub activation: String,
}

/// What the agent took in: the package and what it copied from the backend.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Imported {
    pub package: String,
    pub records: u64,
    pub blobs: u64,
}

/// A move in's part of the record.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MoveIn {
    /// The id of the statement the page was asked to begin the move with.
    pub begun: Option<String>,
    /// The id of an earlier statement whose move the page ends first (`home_move_abort`).
    pub abort: Option<String>,
    pub ready: Option<Ready>,
    pub imported: Option<Imported>,
    /// Why the agent couldn't take the package in, a fixed code.
    pub failed: Option<String>,
}

/// What the page said of the move it began, handed to the next run.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Answered {
    /// `home_move` `ready`: the manifest, the storage version and the activation key object, base64url.
    Ready { manifest: String, storage: u64, activation: String },
    /// `home_move` `refused`, with its code.
    Refused(String),
    /// `home_move` `aborted`: the cloud ended the move (its 30 minutes or the statement's end, `timeout`; a device's abort or a window gone, none;
    /// an export that couldn't go on, its code).
    Aborted(Option<String>),
}

/// The take-in's record.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Record {
    pub version: u32,
    /// Who takes the Sylo in, as `device.json` will name it: the account, the device and the tag its keys are named by, base64url where bytes.
    pub account: String,
    pub device: String,
    pub tag: String,
    pub environment: String,
    pub backend: String,
    pub step: Step,
    /// When the record was last written.
    pub at: u64,
    /// The runtime's storage is a home folder another Mac of this account made (`home_folder::take`): a cancel leaves it as it found it.
    pub restored: bool,
    pub signed: Option<Signed>,
    /// Why the last run stopped, while it stopped short: a fixed code, nothing of the person's.
    pub failed: Option<String>,
    /// A move in from the cloud, for an account with something to move.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub moving: Option<MoveIn>,
}

/// Who the take-in is for: the account and device the window's page named, which the native side checked (`native::identify`), and this
/// build's environment and backend.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Wanted {
    pub account: [u8; 32],
    pub device: [u8; 16],
    pub tag: String,
    pub environment: String,
    pub backend: String,
    /// The account's chain as the page holds it, checked from its genesis: what the first signature follows.
    pub heads: Vec<Vec<u8>>,
    /// What the page said of the move it began, if it began one.
    pub answered: Option<Answered>,
}

/// The backend's newest chain, checked from its genesis with the core.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Newest {
    pub seq: u32,
    pub head: [u8; 32],
    /// The device its last head names as the home, if any.
    pub home: Option<[u8; 16]>,
    pub heads: Vec<Vec<u8>>,
}

/// Whether the backend holds the head the take-in signed.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Stored {
    Yes,
    NotYet,
    /// Another head holds its `seq`: another device's change came first.
    Other,
}

/// How a step went wrong, as the page is told it (`code`) and the log counts it (`reason`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Stop {
    /// The backend can't be reached now: asked again with the next try.
    Offline,
    /// This Mac or the account says no: another account here, a Sylo that lives elsewhere, history to move, a presence check that failed.
    Refused(&'static str),
    /// The person said no in the sheet, three times lately, or a sheet is up already.
    Declined,
    Throttled,
    Busy,
    /// It went wrong on this Mac.
    Failed(&'static str),
    /// This computer can't hold a Sylo: its keys aren't in secure hardware, its system is too old, or this build has no way to run one (`hosting`).
    Unsupported,
}

impl Stop {
    /// The code `home_take_in` answers.
    pub const fn code(self) -> &'static str {
        match self {
            Self::Offline => "offline",
            Self::Refused(_) => "refused",
            Self::Declined => "declined",
            Self::Throttled => "throttled",
            Self::Busy => "busy",
            Self::Failed(_) => "failed",
            Self::Unsupported => "unsupported",
        }
    }

    /// What the record keeps of it: the reason where there is one.
    pub const fn reason(self) -> &'static str {
        match self {
            Self::Refused(reason) | Self::Failed(reason) => reason,
            other => other.code(),
        }
    }

    /// The kind as the window's log numbers it.
    pub const fn number(self) -> u64 {
        match self {
            Self::Offline => 1,
            Self::Refused(_) => 2,
            Self::Declined => 3,
            Self::Throttled => 4,
            Self::Busy => 5,
            Self::Failed(_) => 6,
            Self::Unsupported => 7,
        }
    }

    /// The reason as the window's log numbers it (`REASONS`, from 1), as a log line holds no text; 0 is one not listed.
    pub fn reason_number(self) -> u64 {
        let reason = self.reason();
        REASONS.iter().position(|known| *known == reason).and_then(|at| u64::try_from(at).ok()).map_or(0, |at| at + 1)
    }
}

/// Every reason a take-in or a leave stops for, the runtime's state codes among them, in the order the log numbers them: a new one goes at the end.
pub const REASONS: [&str; 53] = [
    "offline",
    "declined",
    "throttled",
    "busy",
    "unsupported",
    "places",
    "away",
    "keys",
    "chain",
    "record",
    "import",
    "cancelled",
    "no_agent",
    "no_start",
    "no_bundle",
    "no_component",
    "component_refused",
    "download_failed",
    "bridge",
    "config",
    "unhealthy",
    "crashed",
    "not_home",
    "register",
    "restore",
    "backend",
    "export",
    "storage",
    "other_account",
    "unknown_home",
    "elsewhere",
    "head_conflict",
    "moving",
    "begin_refused",
    "newer",
    "disk_full",
    "ended",
    "damaged",
    "presence",
    "core",
    "agent",
    "approval",
    "committed",
    "expired",
    "no_device",
    "not_listed",
    "not_the_home",
    "this_device",
    "too_big",
    "leave_refused",
    "not_back",
    "putting_back",
    "this_computer",
];

/// How a run of the take-in ended.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Ended {
    /// This Mac hosts the account's Sylo.
    Home,
    /// The head waits to be stored: the page posts these bytes and asks again.
    Commit(Vec<u8>),
    /// The page begins the move with the cloud Sylo with this statement (base64url), ending first the move of `abort`, and asks again with
    /// what the cloud answered.
    Begin {
        statement: String,
        abort: Option<String>,
    },
    /// Stopped; with `abort`, the page ends the cloud's move of that statement.
    Stopped(Stop),
    StoppedMoving {
        stop: Stop,
        abort: String,
    },
}

/// What the take-in does through the system, the person and the backend; a fake in the tests.
pub trait Steps {
    /// The agent registered and its runtime started and healthy.
    ///
    /// # Errors
    /// The step's stop.
    fn space(&self) -> Result<(), Stop>;
    /// The native sheet, within its limits.
    ///
    /// # Errors
    /// `Declined`, `Throttled` or `Busy`.
    fn consent(&self) -> Result<(), Stop>;
    /// One presence check, under which the move and home statements are signed, then the head, following the chain `heads`.
    ///
    /// # Errors
    /// `Refused` for a check the person or the system refused, `Failed` for anything else.
    fn sign(&self, wanted: &Wanted, heads: &[Vec<u8>]) -> Result<Signed, Stop>;
    /// The backend's newest chain, read under the move statement.
    ///
    /// # Errors
    /// `Offline`, or `Refused` when the backend refuses the statement.
    fn newest(&self, record: &Record) -> Result<Newest, Stop>;
    /// Whether the account has nothing to move: no record of a Sylo scope and no backup at the backend.
    ///
    /// # Errors
    /// As `newest`.
    fn empty(&self, record: &Record) -> Result<bool, Stop>;
    /// Whether the backend holds the signed head.
    ///
    /// # Errors
    /// `Offline`.
    fn stored(&self, record: &Record) -> Result<Stored, Stop>;
    /// Whether a device record's keys are on this Mac (its vault and background key under its tag), for `restore`.
    fn keys_here(&self, hosted: &Hosted) -> bool;
    /// The id (base64url) and `exp` of the move statement `signed` holds.
    ///
    /// # Errors
    /// `Failed` for a statement that doesn't read.
    fn move_id(&self, signed: &Signed) -> Result<String, Stop>;
    /// Waits for the agent to take the cloud's package in and copy the backend's records and blobs (`record` at `Step::Importing`).
    ///
    /// # Errors
    /// `Refused` with the agent's code (`newer` for a newer storage than this Mac's runtime), `Failed` when it never answered.
    fn import(&self, record: &Record) -> Result<Imported, Stop>;
    /// The step under way, as the page's `MOVE_STEPS` names it, for the window to show.
    fn showing(&self, step: &'static str);
    fn now(&self) -> u64;
}

/// Reads the record at `path`: the person's own file, nobody else's to reach, never a link, of this build's form; `None` for anything else.
pub fn read(path: &Path) -> Option<Record> {
    let found = private::look(path).ok()?;
    if !found.file || !found.own || !found.private {
        return None;
    }
    let mut text = Vec::new();
    private::read_file(path).ok()?.take(MAX_RECORD + 1).read_to_end(&mut text).ok()?;
    if u64::try_from(text.len()).ok()? > MAX_RECORD {
        return None;
    }
    serde_json::from_slice::<Record>(&text).ok().filter(|record| record.version == VERSION)
}

/// Writes `record` whole (`keeper::write_private`).
///
/// # Errors
/// The system's.
pub fn write(path: &Path, record: &Record) -> io::Result<()> {
    let text = serde_json::to_vec(record).map_err(io::Error::other)?;
    write_private(path, &text)
}

impl Record {
    fn new(wanted: &Wanted, restored: bool, at: u64) -> Self {
        Self {
            version: VERSION,
            account: b64u::encode(&wanted.account),
            device: b64u::encode(&wanted.device),
            tag: wanted.tag.clone(),
            environment: wanted.environment.clone(),
            backend: wanted.backend.clone(),
            step: Step::Space,
            at,
            restored,
            signed: None,
            failed: None,
            moving: None,
        }
    }

    /// Whether it is a take-in of `wanted`'s account by `wanted`'s device.
    fn is_of(&self, wanted: &Wanted) -> bool {
        self.account == b64u::encode(&wanted.account) && self.device == b64u::encode(&wanted.device) && self.tag == wanted.tag
    }

    /// The account, as bytes.
    pub fn account(&self) -> Option<[u8; 32]> {
        b64u::decode(&self.account).ok().and_then(|bytes| bytes.try_into().ok())
    }

    /// `device.json`'s text for this take-in once its head is stored: the record `keeper::device` reads, pinned at the signed head.
    pub fn device_record(&self) -> Option<String> {
        let signed = self.signed.as_ref()?;
        let text = serde_json::json!({
            "account": self.account,
            "device": self.device,
            "tag": self.tag,
            "environment": self.environment,
            "backend": self.backend,
            "pin": { "seq": signed.seq, "head": signed.id },
        })
        .to_string();
        // Read back as the keeper reads it, so nothing is written that the agent would refuse.
        Hosted::parse(&text).ok().map(|_| text)
    }

    /// The device record as `Hosted`, for the host requests of the take-in itself (its pin the head the statement follows).
    pub fn hosted(&self) -> Option<Hosted> {
        let prev = self.signed.as_ref().map_or_else(String::new, |signed| signed.prev.clone());
        let text = serde_json::json!({
            "account": self.account,
            "device": self.device,
            "tag": self.tag,
            "environment": self.environment,
            "backend": self.backend,
            "pin": { "seq": self.signed.as_ref().map_or(0, |signed| signed.seq.saturating_sub(1)), "head": prev },
        })
        .to_string();
        Hosted::parse(&text).ok()
    }
}

/// Writes `device.json` for a take-in whose head the backend holds, then removes the take-in's record: the only way `device.json` is first
/// written. The keeper writes it again only to follow a rotation made on this computer, under the same lock (`Keeper::rewrite_record`).
/// Writing it again changes nothing.
///
/// # Errors
/// `InvalidData` for a record with nothing signed; the system's otherwise.
pub fn finish(places: &Places, record: &Record) -> io::Result<()> {
    let text = record.device_record().ok_or_else(|| io::Error::new(io::ErrorKind::InvalidData, "nothing signed"))?;
    // The window and the agent both finish once they read the head back, often at once: under the move's lock, the second finds the first's work done
    // rather than its write in the way (both write through the same `.new` file).
    super::move_in::locked(&places.moving(), |moving| {
        // A move's tail is the home's keeper's to release keys for once the head is stored (home spec, rule 51): before `device.json`, so the
        // agent that starts again on it finds the move at its tail.
        if record.moving.is_some() {
            super::move_in::advanced(&places.moving(), moving, super::move_in::Stage::Tail, record.at)?;
        }
        if Hosted::read(&places.device()).ok() != Hosted::parse(&text).ok() {
            write_private(&places.device(), text.as_bytes())?;
        }
        match fs::remove_file(places.root().join(FILE)) {
            Err(error) if error.kind() != io::ErrorKind::NotFound => Err(error),
            _ => Ok(()),
        }
    })
}

/// What the agent does with a take-in it finds at its start or on its watch: once the backend holds the head, `device.json` is written and
/// the agent must start again to keep this home (`Finished`). Before that, nothing: the window runs every step up to the commit.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Watched {
    None,
    Waiting,
    Finished,
    /// The cloud's package is ready for the agent to take in (`Step::Importing`), as the take-in's keeper.
    Importing,
}

/// The agent's turn of a take-in (`agent`), at `places`, `stored` asking the backend whether it holds the signed head.
pub fn watch(places: &Places, stored: &dyn Fn(&Record) -> Result<Stored, Stop>) -> Watched {
    if places.device().exists() {
        return Watched::None;
    }
    let Some(record) = read(&places.root().join(FILE)) else { return Watched::None };
    if record.step == Step::Importing && importable(&record).is_some() {
        return Watched::Importing;
    }
    if record.step != Step::Commit || record.signed.is_none() {
        return Watched::Waiting;
    }
    match stored(&record) {
        Ok(Stored::Yes) if finish(places, &record).is_ok() => Watched::Finished,
        _ => Watched::Waiting,
    }
}

/// What the agent takes in for a record at `Step::Importing`: the statement (base64url) and the cloud's package, while it took nothing yet.
pub fn importable(record: &Record) -> Option<(String, Ready)> {
    let moving = record.moving.as_ref()?;
    let ready = moving.ready.clone()?;
    let signed = record.signed.as_ref()?;
    (record.step == Step::Importing && moving.imported.is_none() && moving.failed.is_none()).then(|| (signed.statement.clone(), ready))
}

/// The agent's import of the cloud's package for the take-in at `places`, for the statement of id `statement`: what it took, or why not.
/// Written into the record only while it still waits for that statement's import.
///
/// # Errors
/// The system's.
pub fn imported(places: &Places, statement: &str, taken: Result<Imported, String>, now: u64) -> io::Result<()> {
    let path = places.root().join(FILE);
    let Some(mut record) = read(&path) else { return Ok(()) };
    let waiting = importable(&record).is_some_and(|(_, ready)| ready.statement == statement);
    if !waiting {
        return Ok(());
    }
    if let Some(moving) = record.moving.as_mut() {
        match taken {
            Ok(imported) => moving.imported = Some(imported),
            Err(code) => moving.failed = Some(code),
        }
    }
    record.at = now;
    write(&path, &record)
}

/// Runs the take-in of `wanted` at `places` from wherever its record says it stands, until it is home, waits for its head to be stored, or
/// stops. Each step is written before it acts.
pub fn run(places: &Places, wanted: &Wanted, steps: &dyn Steps) -> Ended {
    match run_steps(places, wanted, steps) {
        Ok(ended) => ended,
        Err(stop) if settled(places, wanted, steps, stop) == Ended::Home => {
            // The agent finished it first: what this run stopped on is kept in the log, for it is no failure.
            crate::hands::log::event("home.take_in.settled", &[("reason", stop.reason_number())]);
            Ended::Home
        }
        Err(stop) => {
            // The reason kept for `home_status`; a take-in another account's run refused is left as it was.
            if let Some(mut record) = read(&places.root().join(FILE)).filter(|record| record.is_of(wanted)) {
                record.failed = Some(String::from(stop.reason()));
                record.at = steps.now();
                let _ = write(&places.root().join(FILE), &record);
            }
            Ended::Stopped(stop)
        }
    }
}

/// What a run that stopped with `stop` ended as: home when `device.json` names `wanted`'s device with its keys here, as the agent's finish of the same take-in
/// writes it while the window's run goes on (both read the head back, and the second may find the first's record gone or its write in the way), and no move
/// back past its head keeps that folder (`left_here`).
pub fn settled(places: &Places, wanted: &Wanted, steps: &dyn Steps, stop: Stop) -> Ended {
    match Hosted::read(&places.device()) {
        Ok(hosted) if hosted.account == wanted.account && hosted.device == wanted.device && steps.keys_here(&hosted) && !left_here(places) => Ended::Home,
        _ => Ended::Stopped(stop),
    }
}

/// Whether a move back past its head keeps the folder at `places` until the cloud says it took that leave's package whole (`leave`), or a leave's record
/// there can't be read, which may be that: a take-in then would answer a home that is the cloud's, or replace a copy the cloud may still lack, so it is
/// refused `putting_back` and the person tries again once the folder is gone.
fn left_here(places: &Places) -> bool {
    match super::leave::look(&places.root().join(super::leave::FILE)) {
        // A drop is past its head from its first step (rule 67).
        super::leave::Found::Record(leaving) => leaving.step.after_head() || leaving.dropped.is_some(),
        super::leave::Found::Unreadable => true,
        super::leave::Found::Absent => false,
    }
}

fn run_steps(places: &Places, wanted: &Wanted, steps: &dyn Steps) -> Result<Ended, Stop> {
    let path = places.root().join(FILE);
    let save = |record: &mut Record| {
        record.at = steps.now();
        write(&path, record).map_err(|_| Stop::Failed("record"))
    };
    if left_here(places) {
        return Err(Stop::Refused("putting_back"));
    }
    match Hosted::read(&places.device()) {
        // This Mac's own home of the account; one of this Mac whose device isn't the window's is no home to take in again.
        Ok(hosted) if hosted.account == wanted.account && steps.keys_here(&hosted) => {
            return if hosted.device == wanted.device { Ok(Ended::Home) } else { Err(Stop::Refused("unknown_home")) };
        }
        // A home folder of the account that another Mac made (a Time Machine copy): `restore` takes it below.
        Ok(hosted) if hosted.account == wanted.account => {}
        Ok(_) => return Err(Stop::Refused("other_account")),
        Err(device::Unread::Missing) => {}
        Err(_) => return Err(Stop::Refused("unknown_home")),
    }
    let mut record = match read(&path) {
        Some(record) if !record.is_of(wanted) => return Err(Stop::Refused("other_account")),
        Some(mut record) => {
            record.failed = None;
            record
        }
        None => {
            places.make().map_err(|_| Stop::Failed("places"))?;
            let restored = match home_folder::found(places, &wanted.account, |hosted| steps.keys_here(hosted)) {
                home_folder::Found::Empty => false,
                home_folder::Found::Restored => true,
                // A device record of this account whose keys are here is this Mac's own home, which `device.json` answered above.
                home_folder::Found::Hosting | home_folder::Found::OtherAccount => return Err(Stop::Refused("other_account")),
                home_folder::Found::Unknown => return Err(Stop::Refused("unknown_home")),
            };
            // The record first, so a kill after the folder was taken still knows it was a restored one.
            let mut record = Record::new(wanted, restored, steps.now());
            save(&mut record)?;
            if restored {
                home_folder::take(places, &wanted.account, |hosted| steps.keys_here(hosted)).map_err(|_| Stop::Failed("restore"))?;
            }
            record
        }
    };
    let mut consented = false;
    let mut signings = 0;
    let mut heads = wanted.heads.clone();
    for _ in 0..TURNS {
        steps.showing(record.step.shown().0);
        match record.step {
            Step::Space => {
                steps.space()?;
                record.step = Step::Keys;
                save(&mut record)?;
            }
            Step::Keys => {
                let fresh = record.signed.as_ref().is_some_and(|signed| signed.exp > steps.now().saturating_add(STATEMENT_MARGIN_MS));
                if !fresh {
                    if signings >= SIGNINGS {
                        return Err(Stop::Refused("head_conflict"));
                    }
                    if !consented {
                        steps.consent()?;
                        consented = true;
                    }
                    signings += 1;
                    record.signed = Some(steps.sign(wanted, &heads)?);
                }
                record.step = Step::Moving;
                save(&mut record)?;
            }
            Step::Moving => {
                let newest = steps.newest(&record)?;
                let signed = record.signed.clone().ok_or(Stop::Failed("record"))?;
                let follows = b64u::encode(&newest.head) == signed.prev && newest.seq.checked_add(1) == Some(signed.seq);
                if b64u::encode(&newest.head) == signed.id {
                    // Stored already (a page that posted it before a kill): it only goes forward from here.
                    record.step = Step::Commit;
                    save(&mut record)?;
                    continue;
                }
                if !follows {
                    // The chain moved on since the statements were signed: a Sylo another computer holds is refused, anything else signed again.
                    if newest.home.is_some_and(|home| home != wanted.device) {
                        return Err(Stop::Refused("elsewhere"));
                    }
                    heads = newest.heads;
                    record.signed = None;
                    record.step = Step::Keys;
                    save(&mut record)?;
                    continue;
                }
                if newest.home.is_some() {
                    return Err(Stop::Refused("elsewhere"));
                }
                // A restored folder is the Sylo's own storage, and a new person's account has nothing to move; any other moves in.
                record.step = if !record.restored && !steps.empty(&record)? { Step::Begin } else { Step::Commit };
                save(&mut record)?;
            }
            Step::Begin => {
                let signed = record.signed.clone().ok_or(Stop::Failed("record"))?;
                let id = steps.move_id(&signed)?;
                let mut moving = record.moving.clone().unwrap_or_default();
                if signed.exp <= steps.now().saturating_add(STATEMENT_MARGIN_MS) {
                    // Too near its end for a move to finish under it: signed again, the cloud's move under it ended first.
                    resign(&mut record, moving.begun.clone());
                    save(&mut record)?;
                    continue;
                }
                let answered = if moving.begun.as_deref() == Some(id.as_str()) { wanted.answered.clone() } else { None };
                match answered {
                    Some(Answered::Ready { manifest, storage, activation }) => {
                        moving.ready = Some(Ready { statement: id, manifest, storage, activation });
                        moving.abort = None;
                        record.moving = Some(moving);
                        record.step = Step::Importing;
                        save(&mut record)?;
                        continue;
                    }
                    // The cloud's export couldn't go on: beginning again would only ask the person again for the same end.
                    Some(Answered::Aborted(Some(code))) if code == "quota_exceeded" => return Err(Stop::Refused("storage")),
                    Some(Answered::Aborted(Some(code))) if code != "timeout" => return Err(Stop::Failed("export")),
                    Some(Answered::Aborted(_)) => {
                        // The cloud ended the move under this statement: nothing moved, and the take-in begins again with a new one.
                        resign(&mut record, None);
                        save(&mut record)?;
                        continue;
                    }
                    Some(Answered::Refused(code)) => match code.as_str() {
                        "expired" | "not_yet_valid" | "already_used" => {
                            resign(&mut record, None);
                            save(&mut record)?;
                            continue;
                        }
                        "already_home" => return Err(Stop::Refused("elsewhere")),
                        // The cloud still puts back what an earlier move back brought, or keeps what it set aside: nothing moves until it's done.
                        "putting_back" => return Err(Stop::Refused("putting_back")),
                        // Another statement's move under way that this Mac doesn't know of: it ends by its own 30 minutes.
                        "moving" if moving.abort.is_none() => return Err(Stop::Refused("moving")),
                        "moving" => {}
                        _ => return Err(Stop::Refused("begin_refused")),
                    },
                    None => {}
                }
                moving.begun = Some(id);
                let abort = moving.abort.clone();
                record.moving = Some(moving);
                save(&mut record)?;
                return Ok(Ended::Begin { statement: signed.statement, abort });
            }
            Step::Importing => {
                let signed = record.signed.clone().ok_or(Stop::Failed("record"))?;
                let moving = record.moving.clone().unwrap_or_default();
                let Some(ready) = moving.ready.clone() else {
                    record.step = Step::Begin;
                    save(&mut record)?;
                    continue;
                };
                if signed.exp <= steps.now() {
                    // The cloud's move ended with its statement: the move's record goes, and the take-in begins again.
                    let _ = super::move_in::advance(&places.moving(), super::move_in::Stage::Ended, steps.now());
                    resign(&mut record, Some(ready.statement));
                    save(&mut record)?;
                    continue;
                }
                // Under the record's lock: a keeper's intent is never recorded on a record this replaced, nor this on one a keeper changed.
                let path = places.moving();
                super::move_in::locked(&path, |held| {
                    if held.is_some_and(|held| held.id == ready.statement && held.stage == super::move_in::Stage::Import) {
                        return Ok(());
                    }
                    let held = super::move_in::Moving::begun(&record.account, &record.device, &signed.statement, &ready.statement, signed.exp, steps.now());
                    super::move_in::write(&path, &held)
                })
                .map_err(|_| Stop::Failed("record"))?;
                match steps.import(&record) {
                    Ok(imported) => {
                        let mut moving = moving;
                        moving.imported = Some(imported);
                        record.moving = Some(moving);
                        record.step = Step::Commit;
                        save(&mut record)?;
                    }
                    Err(stop) => {
                        // Nothing is stored here before the commit: the cloud's move is ended, and the person told why.
                        let _ = super::move_in::advance(&places.moving(), super::move_in::Stage::Ended, steps.now());
                        let mut moving = moving;
                        moving.ready = None;
                        moving.failed = None;
                        record.moving = Some(moving);
                        record.step = Step::Begin;
                        save(&mut record)?;
                        return Ok(Ended::StoppedMoving { stop, abort: ready.statement });
                    }
                }
            }
            Step::Commit => {
                let signed = record.signed.clone().ok_or(Stop::Failed("record"))?;
                match steps.stored(&record)? {
                    Stored::Yes => {
                        steps.showing("checking");
                        finish(places, &record).map_err(|_| Stop::Failed("record"))?;
                        return Ok(Ended::Home);
                    }
                    Stored::NotYet if signed.exp <= steps.now() => {
                        // A statement past its end: nothing was stored under it, so it is signed again, and a move begins again with it.
                        let begun = record.moving.as_ref().and_then(|moving| moving.begun.clone());
                        if record.moving.is_some() {
                            let _ = super::move_in::advance(&places.moving(), super::move_in::Stage::Ended, steps.now());
                        }
                        resign(&mut record, begun);
                        save(&mut record)?;
                    }
                    Stored::NotYet => return b64u::decode(&signed.head).map(Ended::Commit).map_err(|_| Stop::Failed("record")),
                    Stored::Other => {
                        record.step = Step::Moving;
                        save(&mut record)?;
                    }
                }
            }
        }
    }
    // A backend whose answers contradict each other (the head both stored over and followed) never moves this on.
    Err(Stop::Failed("backend"))
}

/// A take-in that signs again: its statements and any move under them begun again, the move of `abort` ended first by the page.
fn resign(record: &mut Record, abort: Option<String>) {
    record.signed = None;
    record.step = Step::Keys;
    if let Some(moving) = record.moving.as_mut() {
        *moving = MoveIn { abort, ..MoveIn::default() };
    }
}

/// The page's steps of moving in, in order.
pub const STEPS: [&str; 4] = ["space", "keys", "moving", "checking"];

/// What `home_status` says of a take-in at `places`: `state` (`none`, `preparing`, `moving`, `home` or `failed`), `step` (the one under
/// way: `live`, the window's own run's, else the record's), `done` (the steps before it) and `code` (why it stopped, or `not_home` for a home
/// the agent stopped because the account's chain no longer names this Mac). A device record whose keys aren't on this Mac (a Time Machine
/// copy of another Mac's home) is no home here.
pub fn shown(places: &Places, live: Option<&'static str>, not_home: bool, keys_here: &dyn Fn(&Hosted) -> bool) -> serde_json::Value {
    use serde_json::json;
    if finished(places, keys_here) {
        return if not_home { json!({"state": "failed", "code": "not_home", "done": STEPS}) } else { json!({"state": "home", "done": STEPS}) };
    }
    let Some(record) = read(&places.root().join(FILE)) else { return json!({"state": "none", "done": []}) };
    let step = live.unwrap_or(record.step.shown().0);
    let done: Vec<&str> = STEPS.iter().copied().take_while(|shown| *shown != step).collect();
    let state = match (&record.failed, record.step) {
        (Some(_), _) if live.is_none() => "failed",
        (_, Step::Space | Step::Keys) if !matches!(step, "moving" | "checking") => "preparing",
        _ => "moving",
    };
    let mut answer = json!({"state": state, "step": step, "done": done});
    if let (Some(code), None) = (&record.failed, live) {
        answer["code"] = json!(code);
    }
    answer
}

/// Whether a take-in finished at `places`: `device.json` names a device whose keys are on this computer.
fn finished(places: &Places, keys_here: &dyn Fn(&Hosted) -> bool) -> bool {
    Hosted::read(&places.device()).is_ok_and(|hosted| keys_here(&hosted))
}

/// Whether a Sylo lives at `places` for its agent to keep running: a take-in that finished (what `shown` calls `home`), which the agent didn't stop as one its
/// chain no longer names (`not_home`), with no move back under way, past its head, or with a record that can't be read.
pub fn lives_here(places: &Places, keys_here: &dyn Fn(&Hosted) -> bool) -> bool {
    if !finished(places, keys_here) {
        return false;
    }
    let not_home = super::state::read(&places.state()).is_some_and(|state| state.runtime.code == Some(super::state::Code::NotHome));
    !not_home && matches!(super::leave::look(&places.root().join(super::leave::FILE)), super::leave::Found::Absent)
}

/// What `home_cancel` may do with the take-in at `places`: nothing once the head is stored or this Mac hosts.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Cancel {
    /// Nothing was under way.
    Nothing,
    /// Cancelled: the record is gone, and what the take-in made here with it; `abort`, the statement whose move the page ends at the cloud.
    Cancelled { restored: bool, abort: Option<String> },
    /// Too late: the head is stored, or this Mac hosts the Sylo.
    Committed,
    /// Whether the head is stored can't be told now.
    Offline,
}

/// Cancels the take-in at `places`, `stored` asking the backend whether it holds the signed head: refused once it does. The record goes
/// first, so a kill after it leaves no take-in.
pub fn cancel(places: &Places, stored: &dyn Fn(&Record) -> Result<Stored, Stop>) -> Cancel {
    if places.device().exists() {
        return Cancel::Committed;
    }
    let path = places.root().join(FILE);
    let Some(record) = read(&path) else {
        return if path.exists() { remove_record(&path, false) } else { Cancel::Nothing };
    };
    if record.signed.is_some() {
        match stored(&record) {
            Ok(Stored::Yes) => return Cancel::Committed,
            Ok(Stored::NotYet | Stored::Other) => {}
            Err(_) => return Cancel::Offline,
        }
    }
    // A move under way ends here first: its keys are released no more, whatever happens to the rest (home spec, rule 51).
    if super::move_in::advance(&places.moving(), super::move_in::Stage::Ended, record.at).is_err() {
        return Cancel::Offline;
    }
    let abort = record.moving.as_ref().and_then(|moving| moving.begun.clone());
    match remove_record(&path, record.restored) {
        Cancel::Cancelled { restored, .. } => Cancel::Cancelled { restored, abort },
        other => other,
    }
}

fn remove_record(path: &Path, restored: bool) -> Cancel {
    match fs::remove_file(path) {
        Err(error) if error.kind() != io::ErrorKind::NotFound => Cancel::Offline,
        _ => Cancel::Cancelled { restored, abort: None },
    }
}

/// After a cancel, with the agent stopped: everything the take-in made here, and the runtime's storage too unless it was a restored home
/// folder, which is left as the take-in found it.
pub fn wipe(places: &Places, restored: bool) {
    let mut gone = vec![places.runtime(), places.logs(), places.state(), places.started(), places.root().join(super::keeper::LOCAL_FILE)];
    gone.push(places.root().join(super::keeper::RECORD_FILE));
    gone.push(places.moving());
    gone.push(places.move_keeper());
    #[cfg(windows)]
    gone.push(places.temp());
    if !restored {
        gone.push(places.objects());
        gone.push(places.blobs());
    }
    for path in gone {
        let removed = match fs::symlink_metadata(&path) {
            Ok(found) if found.file_type().is_dir() => fs::remove_dir_all(&path),
            Ok(_) => fs::remove_file(&path),
            Err(_) => Ok(()),
        };
        let _ = removed;
    }
}

#[cfg(test)]
mod tests;
