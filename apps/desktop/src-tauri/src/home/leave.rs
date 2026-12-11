//! Moving your Sylo off this computer, back to the cloud (home spec, rules 65 to 67; the client protocol, rules 961 and 995 to 997): the leave's
//! state machine, which the window's `home_leave` runs up to the head and the agent runs after it (`agent::leaving`), as the take-in's is shared. What
//! follows is said of a Mac, and holds on Windows with Windows Hello for Touch ID.
//!
//! The steps, each written to `leave.json` (the person's alone, written whole) before it acts, so a kill at any point resumes there:
//! - **keys** (the window): the native sheet, then one presence check, Touch ID or the Mac's password, under which this Mac's presence key signs a
//!   move statement to the cloud (crypto objects spec, rule 278) and the home statement leaving this Mac (rule 266); the device's root key then
//!   signs the head without the home (rule 267). The page can't answer the sheet, and nothing here signs without it.
//! - **hold** (the agent): the runtime holds still for the move (`POST /move` `leave`): no turn or run, every channel ended, the relay told
//!   `leaving`. A computer keeps no backups, so the files go up with the move's package, under the hold.
//! - **package** (the agent): the move's package (`Packages::package_move`), its manifest signed with the home device's background key and
//!   told to the relay. A package past the plan's storage stops the leave here, the runtime let go (`stay`), and the person told.
//! - **commit** (the window): the page posts the head, as it posts any head its device signs; the agent moves on only once its keeper has
//!   verified, with the core against its own pinned chain, a head after which the chain names no home (or another, or lists this Mac no more).
//! - **left** (the agent): this folder is kept until the window passes on the cloud's word (`home_back`) that it took this leave's own package
//!   and has nothing left to put back or set aside (`tell`). No clock wipes it: a cloud that holds, imported another package or nothing, or still
//!   puts records back leaves this copy where it is.
//! - **wipe** (the agent): the runtime stopped, the home's folder deleted, its last records last, and only then the agent unregistered (rule 67).
//!
//! Before the head is posted the person may stay: the runtime is let go and the move's package deleted. After it, nothing goes back.
//!
//! **A drop** (rule 67): a head another device signed, after which the chain names no home and still lists this computer, with no leave here. The
//! runtime holds for it as for a leave past its head and names that head (`/move` `dropped`); the agent then writes a record of its own at
//! **package**, with no statement, makes the move's package under that head and keeps the folder at **left** until the cloud's word names it, as a
//! leave does. A head that removed this computer, or one naming another home, still wipes it at once.

use std::fs;
use std::io::{self, Read};
use std::path::Path;

use serde::{Deserialize, Serialize};

use super::keeper::write_private;
use super::take_in::Stop;
use super::{Places, private};

pub mod native;

/// The record's name in the home's folder.
pub const FILE: &str = "leave.json";
/// Beside it, what the move's package has sent so far (`backup::Upload`): shown while the leave packages, and read by nothing else, so the record's
/// own form stays as an earlier build reads it.
pub const UPLOAD: &str = "leave-upload.json";
/// The record's form; a reader takes no other.
const VERSION: u32 = 1;
/// The most the record holds: a head of at most 2 MiB in base64url, beside a few short members.
const MAX_RECORD: u64 = 3 * 1024 * 1024;
/// How long before a move statement's end the leave signs a new one rather than use it.
const STATEMENT_MARGIN_MS: u64 = 120_000;

/// Where a leave stands, written before each step acts.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Step {
    Keys,
    Hold,
    Package,
    Commit,
    Left,
    Wipe,
}

impl Step {
    /// Whether the head can still be not posted: the person may stay.
    const fn before_head(self) -> bool {
        matches!(self, Self::Keys | Self::Hold | Self::Package | Self::Commit)
    }

    /// Whether the keeper verified the head without the home: the Sylo is the cloud's, and this folder only waits to go.
    pub const fn after_head(self) -> bool {
        !self.before_head()
    }
}

/// What the keys step signed, kept until the head is verified.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Signed {
    /// The move statement (`home-move`, to the cloud), base64url, its id and its `exp`.
    pub statement: String,
    pub statement_id: String,
    pub exp: u64,
    /// The head without the home, base64url, its `seq` and id.
    pub head: String,
    pub seq: u32,
    pub id: String,
}

/// The leave's record.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Record {
    pub version: u32,
    /// Who leaves, base64url where bytes: the account, this Mac's device and the tag its keys are named by.
    pub account: String,
    pub device: String,
    pub tag: String,
    pub step: Step,
    /// When the record was last written.
    pub at: u64,
    pub signed: Option<Signed>,
    /// The move's package once stored (base64url), so a stay deletes it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub package: Option<String>,
    /// When the keeper verified the head without the home.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub left_at: Option<u64>,
    /// The window passed on the cloud's word that it took this leave's package whole (`tell`): set by nothing else.
    #[serde(default)]
    pub back: bool,
    /// The person chose to stay, before the head.
    #[serde(default)]
    pub stay: bool,
    /// Why the last step stopped short: a fixed code, nothing of the person's.
    pub failed: Option<String>,
    /// A drop's record (rule 67): the id (base64url) of the head without the home another device signed, which the package names; no statement.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dropped: Option<String>,
}

impl Record {
    pub fn new(account: [u8; 32], device: [u8; 16], tag: &str, at: u64) -> Self {
        Self {
            version: VERSION,
            account: crate::hands::b64u::encode(&account),
            device: crate::hands::b64u::encode(&device),
            tag: String::from(tag),
            step: Step::Keys,
            at,
            signed: None,
            package: None,
            left_at: None,
            back: false,
            stay: false,
            failed: None,
            dropped: None,
        }
    }
}

/// What is at a leave record's place.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Found {
    /// No file there: no leave under way.
    Absent,
    /// A file that isn't a record this build reads: not the person's own, not private, a link, too large, another form or version, or a read
    /// that failed. A leave may be under way, at any step.
    Unreadable,
    Record(Box<Record>),
}

/// Looks at the record at `path`, telling no file apart from one that can't be read.
pub fn look(path: &Path) -> Found {
    let found = match private::look(path) {
        Ok(found) => found,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Found::Absent,
        Err(_) => return Found::Unreadable,
    };
    if !found.file || !found.own || !found.private {
        return Found::Unreadable;
    }
    let mut text = Vec::new();
    let Ok(file) = private::read_file(path) else { return Found::Unreadable };
    if file.take(MAX_RECORD + 1).read_to_end(&mut text).is_err() || u64::try_from(text.len()).map_or(true, |len| len > MAX_RECORD) {
        return Found::Unreadable;
    }
    serde_json::from_slice::<Record>(&text).ok().filter(|record| record.version == VERSION).map_or(Found::Unreadable, |record| Found::Record(Box::new(record)))
}

/// Reads the record at `path`: the person's own file, nobody else's to reach, never a link, of this build's form; `None` for anything else.
pub fn read(path: &Path) -> Option<Record> {
    match look(path) {
        Found::Record(record) => Some(*record),
        Found::Absent | Found::Unreadable => None,
    }
}

/// Writes `record` whole (`keeper::write_private`).
///
/// # Errors
/// The system's.
pub fn write(path: &Path, record: &Record) -> io::Result<()> {
    let text = serde_json::to_vec(record).map_err(io::Error::other)?;
    write_private(path, &text)
}

/// How a window's run of the leave ended.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Ended {
    /// The keeper verified the head: the Sylo is the cloud's. The window watches for the cloud's `home_back`.
    Left,
    /// The head waits to be posted: the page posts these bytes and asks again.
    Commit(Vec<u8>),
    Stopped(Stop),
}

/// What the window's run does through the person and the agent; a fake in the tests.
pub trait Steps {
    /// The native sheet, within its limits.
    ///
    /// # Errors
    /// `Declined`, `Throttled` or `Busy`.
    fn consent(&self) -> Result<(), Stop>;
    /// One presence check, under which the move and home statements are signed, then the head.
    ///
    /// # Errors
    /// `Refused` for a check refused, `Failed` for anything else.
    fn sign(&self, record: &Record) -> Result<Signed, Stop>;
    /// Waits for the agent to take the record past `Hold` and `Package`, reading it as it writes it: the record as it then stands.
    fn wait(&self, path: &Path) -> Option<Record>;
    fn now(&self) -> u64;
}

/// Runs the window's part of the leave of `fresh`'s account by its device from wherever the record says it stands, until the head waits to be
/// posted, the keeper verified it, or a step stops.
pub fn run(places: &Places, fresh: &Record, steps: &dyn Steps) -> Ended {
    let path = places.root().join(FILE);
    let mut record = match read(&path) {
        Some(record) if record.account != fresh.account || record.device != fresh.device => return Ended::Stopped(Stop::Refused("other_account")),
        Some(record) => record,
        None => fresh.clone(),
    };
    let save = |record: &mut Record| {
        record.at = steps.now();
        write(&path, record).map_err(|_| Stop::Failed("record"))
    };
    let mut consented = false;
    for _ in 0..8 {
        match record.step {
            Step::Keys => {
                let fresh_enough = record.signed.as_ref().is_some_and(|signed| signed.exp > steps.now().saturating_add(STATEMENT_MARGIN_MS));
                if !fresh_enough {
                    if !consented {
                        if let Err(stop) = steps.consent() {
                            return Ended::Stopped(stop);
                        }
                        consented = true;
                    }
                    match steps.sign(&record) {
                        Ok(signed) => record.signed = Some(signed),
                        Err(stop) => return Ended::Stopped(stop),
                    }
                }
                record.failed = None;
                record.stay = false;
                record.step = Step::Hold;
                if let Err(stop) = save(&mut record) {
                    return Ended::Stopped(stop);
                }
            }
            Step::Hold | Step::Package => match steps.wait(&path) {
                Some(waited) if waited.step == Step::Keys && waited.failed.is_some() => {
                    return Ended::Stopped(Stop::Refused(reason(waited.failed.as_deref())));
                }
                Some(waited) if !matches!(waited.step, Step::Hold | Step::Package) => record = waited,
                _ => return Ended::Stopped(Stop::Failed("agent")),
            },
            Step::Commit => {
                let head = record.signed.as_ref().and_then(|signed| crate::hands::b64u::decode(&signed.head).ok());
                return head.map_or(Ended::Stopped(Stop::Failed("record")), Ended::Commit);
            }
            Step::Left | Step::Wipe => return Ended::Left,
        }
    }
    Ended::Stopped(Stop::Failed("record"))
}

/// The fixed reasons a leave stops for, as the window says them (core/home/copy.ts).
fn reason(code: Option<&str>) -> &'static str {
    match code {
        Some("too_big") => "too_big",
        Some("expired" | "not_yet_valid" | "already_used") => "expired",
        Some("not_home") => "not_home",
        _ => "leave_refused",
    }
}

/// Where the keeper's verified chain leaves this Mac.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Standing {
    /// The last head names this Mac as the home.
    Home,
    /// It names no home and still lists this Mac: a drop (rule 67), which sends this copy first.
    Dropped,
    /// It names another device as the home and still lists this Mac: another computer holds the Sylo now, and takes no package from this one.
    Elsewhere,
    /// It lists this Mac no more.
    Removed,
    /// It lists this Mac no more, by a rotation head the keeper took in place of plain heads it had pinned (home spec, rule 42), and this
    /// Mac's own window has not yet erased the device's keys for it. The folder is held, never wiped, on that head alone: a rotation the
    /// person abandoned stays a valid head, and whoever relays heads could pass it. The window erases the keys for a rotation only on its
    /// own chain, which takes no fork; any other erase of them on this computer is the person's own act. Once they are gone this is `Removed`.
    Replaced,
}

/// What the runtime says of a drop (`/move` `dropped`): it holds for the head of that id, not yet, or it can't be asked now.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum DropHead {
    Holds(String),
    NotYet,
    Unavailable,
}

/// How often a drop's package that the plan's storage refused is tried again.
const DROP_FULL_AGAIN_MS: u64 = 60 * 60_000;
/// How long a drop's package that failed for another reason (the backend or the runtime out of reach) waits before it is tried again.
const DROP_FAILED_AGAIN_MS: u64 = 2 * 60_000;

/// What a package attempt for the move came to.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Packaged {
    Stored([u8; 16]),
    /// Past the plan's storage.
    Full,
    /// Try again at the next turn.
    Failed,
}

/// What the agent's part does through the runtime, the move's package and the keeper; a fake in the tests.
pub trait Ops {
    /// `POST /move` `leave` with the statement: `Ok`, or the runtime's code (`unavailable` to try again).
    ///
    /// # Errors
    /// As above.
    fn hold(&self, statement: &str) -> Result<(), String>;
    /// `POST /move` `stay`.
    fn stay(&self);
    /// The move's package under the statement of id `statement_id`.
    fn package(&self, statement_id: &[u8; 32]) -> Packaged;
    /// Deletes a package the leave stored and won't use.
    fn delete_package(&self, package: &[u8; 16]);
    /// Where the keeper's verified chain leaves this Mac; `None` when it can't be told now.
    fn standing(&self) -> Option<Standing>;
    /// `POST /move` `dropped`: the head of a drop the runtime holds for (rule 67).
    fn drop_head(&self) -> DropHead;
    /// Who hosts here, for a drop's record: the account, this device and the tag its keys are named by.
    fn who(&self) -> ([u8; 32], [u8; 16], String);
}

/// What the agent does after its turn.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Action {
    Nothing,
    /// Stop the runtime, wipe the home and unregister (rule 67), for this reason.
    Wipe(Wiped),
    /// The folder stays though the chain no longer names this computer, for this reason; the caller logs it once.
    Keep(Kept),
}

/// Why a computer the chain no longer names keeps its folder for now.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kept {
    /// The leave's record is there but can't be read: the leave may be past its head with no word from the cloud yet.
    Unreadable,
    /// The leave is past its head and the window hasn't passed on the cloud's word that it took this leave's package whole.
    Waiting,
    /// The keeper's chain left this computer by a rotation that replaced heads it had pinned, and the window hasn't erased the device's
    /// keys for that rotation yet (`Standing::Replaced`).
    Replaced,
}

impl Kept {
    /// As the log numbers it: 1 a record that can't be read, 2 waiting for the cloud's word.
    pub const fn number(self) -> u64 {
        match self {
            Self::Unreadable => 1,
            Self::Waiting => 2,
            Self::Replaced => 3,
        }
    }
}

/// Why a home is wiped, the one member of the log line.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Wiped {
    Left,
    Dropped,
    Removed,
}

impl Wiped {
    /// As the log numbers it: 1 the cloud's word that this leave came back whole, 2 a chain naming no home or another, 3 one without this computer.
    pub const fn number(self) -> u64 {
        match self {
            Self::Left => 1,
            Self::Dropped => 2,
            Self::Removed => 3,
        }
    }
}

/// The agent's turn of the leave at `places`, at `now`: one step if one is due. A home no head names any more with no leave record at all is
/// wiped at once (moved back without it, or removed); one with a record it can't read keeps its folder, as that leave may be past its head; one
/// that left keeps it until the window passes on the cloud's word that this leave's package came back whole (`tell`), however long that takes.
pub fn agent_turn(places: &Places, ops: &dyn Ops, now: u64) -> Action {
    // Before anything a leave's record says: a computer removed only by a rotation that replaced pinned heads keeps its folder, its runtime
    // stopped, until its own window erased the device's keys for that rotation (rule 67). No step of a leave goes on meanwhile.
    if ops.standing() == Some(Standing::Replaced) {
        return Action::Keep(Kept::Replaced);
    }
    let path = places.root().join(FILE);
    let mut record = match look(&path) {
        Found::Record(record) => *record,
        Found::Absent => {
            return match ops.standing() {
                Some(Standing::Dropped) => drop_begun(&path, ops, now),
                // Another computer holds the Sylo, and no cloud will name a package of this one's (pending the code owner's ruling on keeping it).
                Some(Standing::Elsewhere) => Action::Wipe(Wiped::Dropped),
                Some(Standing::Removed) => Action::Wipe(Wiped::Removed),
                // Read again since the look above: held all the same.
                Some(Standing::Replaced) => Action::Keep(Kept::Replaced),
                Some(Standing::Home) | None => Action::Nothing,
            };
        }
        Found::Unreadable => {
            return match ops.standing() {
                Some(Standing::Dropped | Standing::Elsewhere | Standing::Removed | Standing::Replaced) => Action::Keep(Kept::Unreadable),
                Some(Standing::Home) | None => Action::Nothing,
            };
        }
    };
    let save = |record: &mut Record| {
        record.at = now;
        let _ = write(&path, record);
    };
    // A leave that ends short of its head sent nothing that stays: its package's count goes, and the next leave counts afresh.
    let short = |record: &mut Record, code: String| {
        record.step = Step::Keys;
        record.failed = Some(code);
        let _ = fs::remove_file(places.root().join(UPLOAD));
    };
    let standing = ops.standing();
    if record.dropped.is_some() {
        return drop_turn(&mut record, &path, ops, standing, now);
    }
    // Another device's drop overtook this leave before its package was stored: the leave's package can't be the one the cloud waits for, so it
    // goes on as that drop's, under its head (rule 67).
    if standing == Some(Standing::Dropped) && record.step.before_head() && record.step != Step::Commit && record.package.is_none() {
        return drop_overtook(&mut record, &path, ops, now);
    }
    if record.step.before_head() && matches!(standing, Some(Standing::Dropped | Standing::Elsewhere | Standing::Removed)) {
        // The head is stored (this one, or another device's without the home): the Sylo is the cloud's now, whatever step was under way.
        record.step = Step::Left;
        record.left_at = Some(now);
        save(&mut record);
    }
    if record.stay && record.step.before_head() {
        ops.stay();
        if let Some(package) = record.package.as_deref().and_then(|text| crate::hands::b64u::decode(text).ok()).and_then(|bytes| bytes.try_into().ok()) {
            ops.delete_package(&package);
        }
        let _ = fs::remove_file(places.root().join(UPLOAD));
        let _ = fs::remove_file(&path);
        return Action::Nothing;
    }
    match record.step {
        Step::Commit if expired(&record, now) => {
            // The statement ended with no head stored: the runtime let go by itself; the window signs again.
            ops.stay();
            short(&mut record, String::from("expired"));
            save(&mut record);
            Action::Nothing
        }
        Step::Hold => {
            let Some(signed) = record.signed.clone() else { return Action::Nothing };
            if signed.exp <= now.saturating_add(STATEMENT_MARGIN_MS) {
                short(&mut record, String::from("expired"));
                save(&mut record);
                return Action::Nothing;
            }
            match ops.hold(&signed.statement) {
                Ok(()) => record.step = Step::Package,
                Err(code) if code == "unavailable" => return Action::Nothing,
                Err(code) => short(&mut record, code),
            }
            save(&mut record);
            Action::Nothing
        }
        Step::Package => {
            let Some(id) =
                record.signed.as_ref().and_then(|signed| crate::hands::b64u::decode(&signed.statement_id).ok()).and_then(|bytes| bytes.try_into().ok())
            else {
                return Action::Nothing;
            };
            match ops.package(&id) {
                Packaged::Stored(package) => {
                    record.package = Some(crate::hands::b64u::encode(&package));
                    record.step = Step::Commit;
                }
                Packaged::Full => {
                    ops.stay();
                    short(&mut record, String::from("too_big"));
                }
                Packaged::Failed => return Action::Nothing,
            }
            save(&mut record);
            Action::Nothing
        }
        Step::Left if record.back => {
            record.step = Step::Wipe;
            save(&mut record);
            Action::Wipe(Wiped::Left)
        }
        Step::Left => Action::Keep(Kept::Waiting),
        Step::Wipe => Action::Wipe(Wiped::Left),
        Step::Keys | Step::Commit => Action::Nothing,
    }
}

/// A drop with no record yet (rule 67): once the runtime holds for it, a record of the agent's own at `package`; a package past the plan's storage before
/// that is no reason to wipe. Until the runtime says it holds, nothing: it pins the head from the relay or, back online later, from the heads it asks for.
fn drop_begun(path: &Path, ops: &dyn Ops, now: u64) -> Action {
    let DropHead::Holds(head) = ops.drop_head() else { return Action::Nothing };
    let (account, device, tag) = ops.who();
    let mut record = Record::new(account, device, &tag, now);
    record.step = Step::Package;
    record.dropped = Some(head);
    if write(path, &record).is_err() {
        return Action::Nothing;
    }
    crate::hands::log::event("home.leave.dropped", &[("step", 1)]);
    Action::Nothing
}

/// A leave this computer began whose package wasn't stored when another device's drop came: the record becomes that drop's, at `package`, once
/// the runtime holds for it (rule 67); until then, nothing.
fn drop_overtook(record: &mut Record, path: &Path, ops: &dyn Ops, now: u64) -> Action {
    let DropHead::Holds(head) = ops.drop_head() else { return Action::Nothing };
    record.dropped = Some(head);
    record.step = Step::Package;
    record.failed = None;
    record.stay = false;
    record.at = now;
    if write(path, record).is_ok() {
        crate::hands::log::event("home.leave.dropped", &[("step", 1)]);
    }
    Action::Nothing
}

/// The agent's turn of a drop's record: its package made and stored under the head, then the folder kept until the cloud's word names it (`tell`), as a
/// leave's. A head that removed this computer since wipes it, as it can no longer store anything.
fn drop_turn(record: &mut Record, path: &Path, ops: &dyn Ops, standing: Option<Standing>, now: u64) -> Action {
    match standing {
        Some(Standing::Removed) => return Action::Wipe(Wiped::Removed),
        // Another computer took the Sylo in since: no cloud will name this package (pending the code owner's ruling on keeping the copy).
        Some(Standing::Elsewhere) => return Action::Wipe(Wiped::Dropped),
        _ => {}
    }
    match record.step {
        Step::Package => {
            let wait = match record.failed.as_deref() {
                Some("too_big") => DROP_FULL_AGAIN_MS,
                Some("upload") => DROP_FAILED_AGAIN_MS,
                _ => 0,
            };
            if now < record.at.saturating_add(wait) {
                return Action::Nothing;
            }
            let Some(id) = record.dropped.as_deref().and_then(|text| crate::hands::b64u::decode(text).ok()).and_then(|bytes| bytes.try_into().ok()) else {
                return Action::Nothing;
            };
            match ops.package(&id) {
                Packaged::Stored(package) => {
                    record.package = Some(crate::hands::b64u::encode(&package));
                    record.failed = None;
                    record.step = Step::Left;
                    record.left_at = Some(now);
                    crate::hands::log::event("home.leave.dropped", &[("step", 2)]);
                }
                Packaged::Full => {
                    record.failed = Some(String::from("too_big"));
                    crate::hands::log::event("home.leave.dropped", &[("step", 3)]);
                }
                Packaged::Failed => record.failed = Some(String::from("upload")),
            }
            record.at = now;
            let _ = write(path, record);
            Action::Nothing
        }
        Step::Left if record.back => {
            record.step = Step::Wipe;
            record.at = now;
            let _ = write(path, record);
            Action::Wipe(Wiped::Left)
        }
        Step::Left => Action::Keep(Kept::Waiting),
        Step::Wipe => Action::Wipe(Wiped::Left),
        Step::Keys | Step::Hold | Step::Commit => Action::Nothing,
    }
}

fn expired(record: &Record, now: u64) -> bool {
    record.signed.as_ref().is_some_and(|signed| signed.exp <= now)
}

/// What `home_status` says of the leave at `places`: its step, why it stopped short, whether it was told `back`, `since` (a word from before is an
/// earlier move's) and `package`, which the cloud's word must name; while it packages, what the package has sent so far (`upload`). None with no
/// leave; `{"unreadable": true}` for a record there that can't be read, looked at twice so a read beside the agent's write isn't taken for one.
pub fn shown(places: &Places) -> Option<serde_json::Value> {
    let path = places.root().join(FILE);
    let record = match look(&path) {
        Found::Record(record) => *record,
        Found::Absent => return None,
        Found::Unreadable => {
            std::thread::sleep(std::time::Duration::from_millis(100));
            match look(&path) {
                Found::Record(record) => *record,
                Found::Absent => return None,
                Found::Unreadable => return Some(serde_json::json!({ "unreadable": true })),
            }
        }
    };
    let mut shown = serde_json::json!({ "step": record.step, "back": record.back });
    if let Some(signed) = &record.signed {
        shown["since"] = serde_json::Value::from(signed.exp.saturating_sub(super::take_in::native::STATEMENT_MS));
    }
    if let Some(package) = &record.package {
        shown["package"] = serde_json::Value::from(package.as_str());
    }
    if record.failed.is_some() {
        shown["code"] = serde_json::Value::from(reason(record.failed.as_deref()));
    }
    if let Some(upload) = uploading(places, &record) {
        shown["upload"] = upload;
    }
    Some(shown)
}

/// What the leave's package has sent so far while it is being made, its counts alone: only this leave's (`statement`), and only at `package`.
fn uploading(places: &Places, record: &Record) -> Option<serde_json::Value> {
    let statement = record.dropped.as_ref().or(record.signed.as_ref().map(|signed| &signed.statement_id))?;
    if record.step != Step::Package {
        return None;
    }
    let upload = super::backup::read_private::<super::backup::Upload>(&places.root().join(UPLOAD)).filter(|upload| upload.statement == *statement)?;
    let mut shown = serde_json::json!({ "parts": upload.parts, "files": upload.files, "sent": upload.sent });
    if let (Some(of), Some(size)) = (upload.of, upload.size) {
        shown["of"] = serde_json::Value::from(of);
        shown["size"] = serde_json::Value::from(size);
    }
    Some(shown)
}

/// The cloud's word that it has the Sylo back (the client protocol, rule 997): the package it imported (base64url), and how many records and
/// blobs it still has to put back (`left`) or set aside (`aside`). Public.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Back {
    #[serde(default)]
    pub package: Option<String>,
    pub left: u64,
    pub aside: u64,
    /// The cloud took the package's records alone, beside a Sylo that ran meanwhile (the client protocol's `home_back_partial`): not the whole of
    /// what this computer holds.
    #[serde(default)]
    pub partial: bool,
}

impl Back {
    /// Whether this word lets the leave in `record` delete its copy: it names the package this leave stored, taken whole, with nothing left or set
    /// aside. A partial take-in keeps the copy (pending the code owner's ruling on what follows).
    fn takes(&self, record: &Record) -> bool {
        !self.partial && self.left == 0 && self.aside == 0 && record.package.is_some() && self.package == record.package
    }
}

/// The window's word on the leave at `places`: the cloud has the Sylo back (`back`, taken only as `Back::takes` says), or the person stays before
/// the head (`stay`), refused once the head was verified.
///
/// # Errors
/// `committed` for a stay after the head, `not_back` for a word that isn't this leave's whole, `record` for a record unreadable now or unwritable.
pub fn tell(places: &Places, back: Option<&Back>, stay: bool, now: u64) -> Result<(), Stop> {
    let path = places.root().join(FILE);
    let mut record = match look(&path) {
        Found::Record(record) => *record,
        Found::Absent => return Ok(()),
        Found::Unreadable => return Err(Stop::Failed("record")),
    };
    if stay && !record.step.before_head() {
        return Err(Stop::Refused("committed"));
    }
    if let Some(back) = back {
        let takes = back.takes(&record);
        crate::hands::log::event(
            "home.leave.told",
            &[
                ("takes", u64::from(takes)),
                ("package", u64::from(back.package.is_some())),
                ("left", back.left),
                ("aside", back.aside),
                ("partial", u64::from(back.partial)),
            ],
        );
        if !takes {
            return Err(Stop::Refused("not_back"));
        }
        record.back = true;
    }
    record.stay |= stay;
    record.at = now;
    write(&path, &record).map_err(|_| Stop::Failed("record"))
}

/// Deletes the home's folder whole (rule 67): the runtime's storage, its blobs and the box's saved home, the logs, every record and the
/// component. The agent empties it first, its last records last (`agent::leaving::empty`). The device's own keys live beside it, not in it, and
/// stay. A folder that isn't there is already wiped.
///
/// # Errors
/// The system's.
pub fn wipe(places: &Places) -> io::Result<()> {
    match fs::symlink_metadata(places.root()) {
        Ok(found) if found.file_type().is_dir() => fs::remove_dir_all(places.root()),
        Ok(_) => Err(io::Error::new(io::ErrorKind::InvalidData, "the home's folder isn't a folder")),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(error),
    }
}

#[cfg(test)]
mod tests;
