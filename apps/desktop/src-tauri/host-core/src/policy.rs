//! The policy model (rules 17 to 36): the person's settings and their defaults, `decide` (steps 1 to 13 of the pipeline, in its order), task
//! grants, and which changes to the settings loosen them and so need the person's own confirmation. Every branch that can't tell refuses or
//! asks: an unknown origin is outside content and a missing fact is the stricter reading. What the work read decides nothing; only a payment, a key the host can't
//! read and a file for a site ask on the device.

use std::collections::HashMap;

use serde_json::{Map, Value, json};

use super::ops::{self, Code, Floor, Locked, Names, Op, OpClass, Origin, Target, URL_BROWSERS};
use super::paths;
use super::sensitive::{self, Element, FloorFacts, Raised};

/// A verdict, ordered from the least strict: Deny is stricter than Ask, and Ask than Allow.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum Verdict {
    Allow,
    Ask,
    Deny,
}

impl Verdict {
    pub const ALL: [Self; 3] = [Self::Allow, Self::Ask, Self::Deny];

    pub const fn name(self) -> &'static str {
        match self {
            Self::Allow => "allow",
            Self::Ask => "ask",
            Self::Deny => "deny",
        }
    }

    pub fn from_name(name: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|verdict| verdict.name() == name)
    }
}

/// The person's settings for one chosen folder (rule 17), by its canonical path.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FolderSetting {
    pub root: String,
    /// Whether this is the Sylo folder, where nothing asks (rule 26.7).
    pub sylo: bool,
    pub see: Verdict,
    pub change: Verdict,
    pub delete: Verdict,
}

impl FolderSetting {
    /// The Sylo folder's defaults (rule 19): see Allow, change Allow, delete Allow. Nothing in it asks.
    pub fn sylo_folder(root: &str) -> Self {
        Self::open(root, true)
    }

    /// A folder the person adds (rule 19): see Allow, change Allow, delete Allow. What asks in it is a floor's, not the folder's.
    pub fn added(root: &str) -> Self {
        Self::open(root, false)
    }

    /// The home folder as the files ops reach it with nothing added (rule 18): see Allow, change Allow, delete Allow. The places rule 23
    /// protects stay outside it; what asks is a floor's (rule 26), never a setting nobody made.
    pub fn home_reach(root: &str) -> Self {
        Self::open(root, false)
    }

    /// An Obsidian vault the person picks as one (rule 19): see Allow, change Allow, delete Allow. The writes are held to adding text that
    /// runs no code (rule 88).
    pub fn vault(root: &str) -> Self {
        Self::open(root, false)
    }

    fn open(root: &str, sylo: bool) -> Self {
        Self { root: String::from(root), sylo, see: Verdict::Allow, change: Verdict::Allow, delete: Verdict::Allow }
    }

    /// Whether this folder is set as a picked vault starts (`vault`): where a vault in a place macOS guards, which can't be looked into
    /// without Full Disk Access, is told from a folder the person set tighter.
    pub fn is_vault_shaped(&self) -> bool {
        !self.sylo && self.see == Verdict::Allow && self.change == Verdict::Allow && self.delete == Verdict::Allow
    }

    /// The same folder with every Ask made Allow: what an older file's defaults become (`store` version 3). A Deny stays, as the person's own.
    pub fn unasked(mut self) -> Self {
        for verdict in [&mut self.see, &mut self.change, &mut self.delete] {
            if *verdict == Verdict::Ask {
                *verdict = Verdict::Allow;
            }
        }
        self
    }

    /// A folder has no send setting: nothing in a folder reaches anyone, so a send there is refused.
    pub const fn verdict(&self, class: OpClass) -> Verdict {
        match class {
            OpClass::See => self.see,
            OpClass::Change => self.change,
            OpClass::Delete => self.delete,
            OpClass::Send => Verdict::Deny,
        }
    }

    fn verdict_mut(&mut self, class: OpClass) -> Option<&mut Verdict> {
        match class {
            OpClass::See => Some(&mut self.see),
            OpClass::Change => Some(&mut self.change),
            OpClass::Delete => Some(&mut self.delete),
            OpClass::Send => None,
        }
    }
}

/// The person's settings: whether the host is paused, whether Remote is on for this computer, and the chosen folders. A folder not chosen is
/// Deny (rule 18); an app needs no setting.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Policy {
    pub paused: bool,
    /// Whether Remote is on for this computer (rule 62): the sessions of the person's own coding program anywhere in the home folder can be
    /// listed, read and spoken to, and new ones started. The host sets it from [`remote_effective`] and nowhere else: off until a verified
    /// Remote grant says on (device-host rule 122), and off whenever the person turned Remote off on this computer. No op, frame or argument
    /// carries it, and the settings file does not hold it.
    pub remote: bool,
    pub folders: Vec<FolderSetting>,
}

/// A Remote grant the host verified in the crypto core (device-host rule 122): whether it turns Remote on, and its `seq`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct RemoteGrant {
    pub on: bool,
    pub seq: u64,
}

/// Whether Remote is on for this computer: only for a verified grant that says on, and not while the person has turned Remote off here. The one
/// source of [`Policy::remote`]: with no grant nothing is reached, whatever else a file, a frame or a build says.
pub const fn remote_effective(grant: Option<&RemoteGrant>, local_off: bool) -> bool {
    matches!(grant, Some(RemoteGrant { on: true, .. })) && !local_off
}

const POLICY_MEMBERS: [&str; 2] = ["paused", "folders"];
/// The members of settings with Remote on: `remote` is written only then, and is `true` when there.
const REMOTE_MEMBERS: [&str; 3] = ["paused", "folders", "remote"];

impl Policy {
    /// Before the person chooses a folder, every folder is Deny (rule 18).
    pub fn nothing_chosen() -> Self {
        Self::default()
    }

    /// Whether these settings keep rule 17 and the rest of the model: every folder a canonical path, listed once; and at most one Sylo folder.
    pub fn is_valid(&self) -> bool {
        let folders = self
            .folders
            .iter()
            .enumerate()
            .all(|(index, setting)| paths::is_canonical(&setting.root) && !self.folders[..index].iter().any(|other| other.root == setting.root));
        folders && self.folders.iter().filter(|folder| folder.sylo).count() <= 1
    }

    /// Reads settings written as `{"paused", "folders"}`, with `"remote": true` besides when Remote is on, strictly: a member missing, unknown
    /// or of the wrong type is `None`. Whether they keep the model's rules is `is_valid`'s to say.
    pub fn from_json(value: &Value) -> Option<Self> {
        Self::from_members(exact_members(value, if has_remote(value) { &REMOTE_MEMBERS } else { &POLICY_MEMBERS })?)
    }

    /// As `from_json`, from an object whose members the caller checked: the store's file holds a version beside them. A folder that an earlier
    /// build wrote with `codingSessions: true` is the person's yes, given on this computer, to Remote: the settings read with `remote` on, and
    /// the next write drops the member.
    pub fn from_members(members: &Map<String, Value>) -> Option<Self> {
        let paused = members.get("paused")?.as_bool()?;
        let listed = members.get("folders")?.as_array()?.iter().map(folder_from_json).collect::<Option<Vec<_>>>()?;
        let migrated = listed.iter().any(|(_, coding_sessions)| *coding_sessions);
        let named = members.contains_key("remote");
        if named && members.get("remote")?.as_bool() != Some(true) {
            return None;
        }
        Some(Self { paused, remote: named || migrated, folders: listed.into_iter().map(|(folder, _)| folder).collect() })
    }

    /// The settings as `from_json` reads them.
    pub fn to_json(&self) -> Value {
        let folders: Vec<Value> = self
            .folders
            .iter()
            .map(|folder| {
                json!({"root": folder.root, "sylo": folder.sylo, "see": folder.see.name(), "change": folder.change.name(), "delete": folder.delete.name()})
            })
            .collect();
        let mut written = json!({"paused": self.paused, "folders": folders});
        // Written only when on, so the settings of a person who never turned it on are what an earlier build wrote.
        if self.remote {
            written["remote"] = json!(true);
        }
        written
    }
}

fn has_remote(value: &Value) -> bool {
    value.as_object().is_some_and(|members| members.contains_key("remote"))
}

/// The object's members, when it has exactly these.
pub fn exact_members<'a>(value: &'a Value, names: &[&str]) -> Option<&'a Map<String, Value>> {
    let members = value.as_object()?;
    (members.len() == names.len() && names.iter().all(|name| members.contains_key(*name))).then_some(members)
}

fn verdict_of(members: &Map<String, Value>, name: &str) -> Option<Verdict> {
    Verdict::from_name(members.get(name)?.as_str()?)
}

// A folder, and whether an earlier build wrote it with Coding sessions on (the per-folder setting Remote replaced): `codingSessions` was there
// only when it was on, and was `true` when there.
fn folder_from_json(value: &Value) -> Option<(FolderSetting, bool)> {
    let on = value.as_object().is_some_and(|members| members.contains_key("codingSessions"));
    let members =
        exact_members(value, if on { &["root", "sylo", "see", "change", "delete", "codingSessions"] } else { &["root", "sylo", "see", "change", "delete"] })?;
    if on && members.get("codingSessions")?.as_bool() != Some(true) {
        return None;
    }
    let folder = FolderSetting {
        root: String::from(members.get("root")?.as_str()?),
        sylo: members.get("sylo")?.as_bool()?,
        see: verdict_of(members, "see")?,
        change: verdict_of(members, "change")?,
        delete: verdict_of(members, "delete")?,
    };
    Some((folder, on))
}

/// A call as `decide` reads it: the op, its arguments as they came, and the origin of its work.
#[derive(Clone, Copy, Debug)]
pub struct Call<'a> {
    pub op: &'a str,
    pub args: &'a Value,
    pub origin: &'a str,
}

/// A task grant of the call's work: Allow for the rest of the work, for one target and class.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub struct TaskGrant {
    /// A bundle id, or a folder's canonical path.
    pub target: String,
    pub class: OpClass,
}

/// What the host read natively at the moment of a call (the spec's operation `decide`). Never something your Sylo, the model or a page says.
/// A boolean the host couldn't read is false, so the code that reads facts makes sure the safe reading is the one it can't miss.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Facts {
    /// The call's budget is spent before it starts.
    pub expired: bool,
    /// The host has Full Disk Access, the one grant that ends macOS's consent pop-ups for the places it guards.
    pub full_disk: bool,
    /// The bundle id the call's target app resolved to; `None` when none did.
    pub app: Option<String>,
    /// The screen is locked.
    pub locked: bool,
    /// The home folder, a canonical path, for the `files_` ops.
    pub home: Option<String>,
    /// The canonical paths of the call's path arguments, in table order; the Sylo folder's for `files_list` and `files_find` without one.
    pub paths: Vec<String>,
    /// `type`: the element typed into is a password field.
    pub secure_field: bool,
    /// `click`: the element at the target; `key`: the element it would press; `type`: the element it types into, which raises no floor.
    pub element: Option<Element>,
    /// `key`: the focused element takes text.
    pub text_field: bool,
    /// `menu` and `click`: the item is in the system's own menu or the Services menu.
    pub system_menu: bool,
    /// `files_write`: the path names a file that exists.
    pub exists: bool,
    /// `files_write` and `files_move`: the call would add a script file (`.js`, `.mjs`, `.cjs`) to an Obsidian vault, or a folder holding one.
    pub script: bool,
    /// A rate of rule 33 would be passed.
    pub rate_limited: bool,
    /// The Ask cooldown is running.
    pub ask_cooldown: bool,
    /// This Mac's own switch "Start Code sessions from Slack" is on (change `host-channel-origin`). Read by the host from its own file, which only the native
    /// confirmation turns on; false when it can't be read. Nothing in a call sets it.
    pub slack_code: bool,
    /// The task grants of the call's work.
    pub grants: Vec<TaskGrant>,
}

/// How a call that isn't `see` was let run (rule 15): the person's setting, a task grant, or a yes to its Ask.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Grant {
    Policy,
    Task,
    Asked,
}

impl Grant {
    pub const fn name(self) -> &'static str {
        match self {
            Self::Policy => "policy",
            Self::Task => "task",
            Self::Asked => "asked",
        }
    }
}

/// The task grant an Ask may offer (rule 29). Only `decide` makes one, for an Ask that came from the setting alone, so a grant can't be made
/// for a send, a delete, a dynamic floor or a target the Ask didn't name.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Offer {
    class: OpClass,
    targets: Vec<String>,
}

impl Offer {
    pub const fn class(&self) -> OpClass {
        self.class
    }

    /// The targets whose setting asked: the app, or for the `files_` ops each folder whose setting asks.
    pub fn targets(&self) -> &[String] {
        &self.targets
    }
}

/// What `decide` gives a call it doesn't refuse.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Decision {
    /// The call runs, with the grant that let it.
    Allow(Grant),
    /// The person decides, in the host's own Ask. `raised` says what raised a dynamic floor, for the Ask to show, and `names` what the
    /// host must read of the call's item before it asks (rule 37).
    Ask { offer: Option<Offer>, raised: Option<Raised>, names: Option<Names> },
}

// What work nobody watches may not do at all: anything but look, a transcript, a file's bytes, which only a page's file field takes, and a file
// of a coding folder, which only a preview on the person's device takes.
fn only_attended(op: &Op) -> bool {
    op.class != OpClass::See
        || matches!(
            op.name,
            "code_sessions"
                | "code_session_read"
                | "code_session_follow"
                | "code_session_picture"
                | "code_search"
                | "code_folders"
                | "files_read_bytes"
                | "code_file_read"
                | "code_folder_list"
                | "code_file_find"
        )
}

// Whether `origin` may not make this call at all, before any setting is read (step 4). An op the table marks person-only (`code_setup`, rule 114)
// changes what the person's coding program loads, so a task's call, a routine's and outside work's are all refused. The host can't tell more than the
// origin the server gives: a frame of the person's phone and a model's call both arrive as `turn`, so your Sylo makes the other half of the check
// (`Hosts` places a person-only op only for work that is a frame of the person's device). `asked` of `code_session_send` (change `host-send-asked`) is
// refused to any origin but a turn as well, beside it: a task's, a routine's and outside work's send is never one the person asked for.
fn origin_refused(op: &Op, args: &Map<String, Value>, origin: Origin) -> bool {
    if origin == Origin::Channel {
        return !channel_call(op, args);
    }
    (origin.unattended() && only_attended(op))
        || (op.person_only && origin != Origin::Turn)
        || (op.name == "code_session_send" && args.contains_key("asked") && origin != Origin::Turn)
}

/// The coding ops a message from Slack may make, which are the ones the Slack relay needs and no more (change `host-channel-origin`): start a session (`code_run`),
/// send into it (`code_send`, by the run's id), read it back (`code_events`), interrupt and stop it. The `code_session_*` ops are not here: they address the person's own
/// sessions, which Slack never reaches. The ops that take a run's id refuse a run that is no copy of the host's, in the executor (`channel_run_only`). Anything else is refused whatever the setting.
const CHANNEL_OPS: [&str; 5] = ["code_run", "code_send", "code_events", "code_interrupt", "code_stop"];

/// Whether a call of origin `channel` is one the relay may make: an op of `CHANNEL_OPS`, with nothing that widens or takes over what is not Slack's. No
/// `asked` or `person` (the person's own typed words), no `attached` files, no `resume` or `session` of an existing session of the person's (a Slack
/// start is a new one), no Codex (its run has no sandbox of ours), and no mode: the posture is the host's (`channel::Posture`) and the mode argument is read by no one.
fn channel_call(op: &Op, args: &Map<String, Value>) -> bool {
    CHANNEL_OPS.contains(&op.name)
        && !["asked", "person", "attached", "words-key", "mode"].iter().any(|name| args.contains_key(*name))
        && !(op.name == "code_run" && ["resume", "session"].iter().any(|name| args.contains_key(*name)))
        && args.get("program").is_none_or(|program| program == "claude")
}

/// Whether a call is a well-formed call of origin `channel` that the relay may make once the switch is on: the only kind that may make the host raise its own
/// native confirmation (a call that could never run does not).
pub fn channel_wants_switch(call: &Call<'_>) -> bool {
    Origin::from_name(call.origin) == Origin::Channel && ops::check_args(call.op, call.args).is_ok_and(|(op, args)| channel_call(op, args))
}

/// A call of origin `channel` while this Mac's switch is off: refused before any setting is read, and the one way the host knows to raise its own native
/// confirmation (once a day, `hands::slack_code`).
pub fn channel_switched_off(call: &Call<'_>, facts: &Facts) -> bool {
    Origin::from_name(call.origin) == Origin::Channel && !facts.slack_code
}

/// Steps 1 to 13 of the pipeline (rule 36), in its order: the first that refuses gives its code.
pub fn decide(policy: &Policy, call: &Call<'_>, facts: &Facts) -> Result<Decision, Code> {
    let (op, args) = ops::check_args(call.op, call.args).map_err(ops::Refused::code)?;
    if policy.paused {
        return Err(Code::Paused);
    }
    if facts.expired {
        return Err(Code::Budget);
    }
    let origin = Origin::from_name(call.origin);
    if origin_refused(op, args, origin) || channel_switched_off(call, facts) {
        return Err(Code::NotAllowed);
    }
    target_app(op, args, facts)?;
    if op.locked == Locked::Refused && facts.locked {
        return Err(Code::Locked);
    }
    let setting = setting(policy, op, args, facts, origin)?;
    refused_by_facts(op, args, facts)?;
    // `Some` when the floor asks: `Some(None)` for an op that always asks, `Some(Some(raised))` for a dynamic floor the money rail raised.
    let floor = match op.floor {
        Floor::None => None,
        Floor::Ask => Some(None),
        Floor::Dynamic => {
            let floor = FloorFacts { element: facts.element.as_ref() };
            sensitive::dynamic_floor(op, args, &floor).map(Some)
        }
    };
    let verdict = if floor.is_some() { setting.verdict.max(Verdict::Ask) } else { setting.verdict };
    if facts.rate_limited {
        return Err(Code::RateLimited);
    }
    if verdict == Verdict::Allow {
        return Ok(Decision::Allow(Grant::Policy));
    }
    // No grant for the rest of a task covers a delete, whatever its Ask came from.
    let from_setting_alone = floor.is_none() && !op.runs_program() && op.class != OpClass::Delete;
    if from_setting_alone && covered(&setting.asking, op.class, &facts.grants) {
        return Ok(Decision::Allow(Grant::Task));
    }
    if origin.unattended() {
        return Err(Code::NotAllowed);
    }
    if facts.ask_cooldown {
        return Err(Code::AskCooldown);
    }
    let offer = from_setting_alone.then_some(Offer { class: op.class, targets: setting.asking });
    Ok(Decision::Ask { offer, raised: floor.flatten(), names: op.names })
}

/// Steps 1 to 7 alone: whether a call gets as far as the facts that refuse it or raise its floor (step 8). The host reads those inside the
/// target app (the element a click lands on, the focused field, a menu's items) only for a call that does, so nothing is read inside a
/// protected app, outside the chosen folders, while paused, or for work that may only see. A call that doesn't is refused by `decide` at its
/// own step, before any fact read inside the app could count.
pub fn reaches_facts(policy: &Policy, call: &Call<'_>, facts: &Facts) -> bool {
    let Ok((op, args)) = ops::check_args(call.op, call.args) else { return false };
    if policy.paused || facts.expired || origin_refused(op, args, Origin::from_name(call.origin)) || channel_switched_off(call, facts) {
        return false;
    }
    if target_app(op, args, facts).is_err() {
        return false;
    }
    if op.locked == Locked::Refused && facts.locked {
        return false;
    }
    setting(policy, op, args, facts, Origin::from_name(call.origin)).is_ok()
}

// Step 5: the bundle id the target resolved to, for an op that has an app. A fixed app, or a browser other than the one the call names or
// one URLs may open in, is the host's own mistake, and refused as an app that isn't there: the setting checked is the app that acts.
fn target_app<'a>(op: &Op, args: &Map<String, Value>, facts: &'a Facts) -> Result<Option<&'a str>, Code> {
    let browser = match op.target {
        Target::None | Target::Folders => return Ok(None),
        Target::AppArg | Target::Fixed(_) => false,
        Target::Browser => true,
        Target::AppOrBrowser => args.contains_key("url"),
    };
    let app = facts.app.as_deref().ok_or(Code::AppMissing)?;
    if sensitive::is_protected_app(app) {
        return Err(Code::ProtectedApp);
    }
    let named = match args.get("browser").and_then(Value::as_str) {
        Some("safari") => Some(URL_BROWSERS[0]),
        Some("chrome") => Some(URL_BROWSERS[1]),
        _ => None,
    };
    let expected = match op.target {
        Target::Fixed(fixed) => app == fixed,
        _ => !browser || (URL_BROWSERS.contains(&app) && named.is_none_or(|named| app == named)),
    };
    if expected { Ok(Some(app)) } else { Err(Code::AppMissing) }
}

/// The setting that applies to a call (step 7), with the targets whose setting asks.
struct Setting {
    verdict: Verdict,
    asking: Vec<String>,
}

fn setting(policy: &Policy, op: &Op, args: &Map<String, Value>, facts: &Facts, origin: Origin) -> Result<Setting, Code> {
    if op.target == Target::Folders {
        // An answer of no, and a list of the person's sessions that names no folder, have no folder to check and no setting (rule 36, step 7).
        if op.folder_paths(args) == 0 {
            return Ok(Setting { verdict: Verdict::Allow, asking: Vec::new() });
        }
        let setting = folder_setting(policy, op, args, facts, origin, super::build_gates::gates_off())?;
        // A yes to a question of a run asks nothing of the host, though its folder's setting is Ask: the person answered, on their own device
        // (rule 59). The folder still has to be chosen, not protected and not set to Deny, which `folder_setting` has just checked.
        if op.name == "code_answer" {
            return Ok(Setting { verdict: Verdict::Allow, asking: Vec::new() });
        }
        return Ok(setting);
    }
    // An app needs no setting: `target_app` has refused a protected one, and what runs in the others is the floor's to ask about.
    Ok(Setting { verdict: Verdict::Allow, asking: Vec::new() })
}

/// The home folder as a folder every `files_` op reaches without it being added (rule 18): see, change and delete Allow
/// (`FolderSetting::home_reach`), so nothing there asks by a setting; a replace or a Trash asks nothing of its own. A
/// folder the person chose inside it keeps its own setting. It is there whether or not Full Disk Access is held: the places macOS guards without it are refused at their own gate,
/// and rule 23's denylist (every hidden path, `Library`) holds inside it as inside any chosen folder. `None` for any other op, for work that
/// outside content started (rule 30: it reads only what the person chose), and for a home folder the person chose themselves.
pub fn reaches_home(op: &Op, policy: &Policy, home: &str, origin: Origin) -> Option<FolderSetting> {
    // With Remote on, a coding run starts in any folder of the home folder, and a session of the person's own there is read and steered, as
    // `reaches_sessions` reaches it (the host asks that before this, rule 62): the person's yes to Remote is the yes to that. A chosen folder
    // inside it still sets its own place, and the places rule 23 protects stay out.
    let runs = policy.remote
        && (matches!(
            op.name,
            "code_start"
                | "code_run"
                | "code_session_fork"
                | "code_session_resume"
                | "code_send"
                | "code_attach"
                | "code_answer"
                | "code_file_read"
                | "code_folder_list"
                | "code_file_find"
        ) || names_sessions(op));
    if (op.name.starts_with("files_") || runs) && !matches!(origin, Origin::Outside | Origin::Channel) {
        home_unless_chosen(&policy.folders, home)
    } else {
        None
    }
}

// The ops that name the person's own coding sessions, or a folder of them: the host has asked `reaches_sessions` of the session's folder before
// any setting is read (rule 62), so these may reach it in the home folder or, for reading and steering alone, strictly inside `/private/tmp`.
fn names_sessions(op: &Op) -> bool {
    matches!(
        op.name,
        "code_session_read"
            | "code_session_send"
            | "code_session_type"
            | "code_session_name"
            | "code_session_release"
            | "code_session_title"
            | "code_session_attach"
            | "code_session_follow"
            | "code_session_picture"
            | "code_sessions"
            | "code_search"
    )
}

// Where a session strictly inside it is read and steered with Remote on (rule 62): the one place outside the home folder, and never one to start in.
const TEMP: &str = "/private/tmp";

/// The home folder as `reaches_home` sets it, unless it is one of `folders` already.
pub fn home_unless_chosen(folders: &[FolderSetting], home: &str) -> Option<FolderSetting> {
    (paths::is_canonical(home) && !folders.iter().any(|folder| folder.root == home)).then(|| FolderSetting::home_reach(home))
}

/// Whether the work may see a file at the canonical `path` as `files_read` may (rules 23, 24 and 26.7): it is in a folder the person chose or
/// in the home folder they never chose, not in a protected place, and the innermost folder that holds it lets it be seen without asking. A
/// folder set to see Deny, or to see Ask, is a place this says no to, since no card can follow. For `files_read_bytes` with `folders`.
pub fn sees_path(policy: &Policy, path: &str, home: &str) -> bool {
    if !paths::is_canonical(path) || paths::is_protected(path, home) {
        return false;
    }
    let home_folder = home_unless_chosen(&policy.folders, home);
    let folders: Vec<&FolderSetting> = policy.folders.iter().chain(&home_folder).collect();
    let Some(length) = folders.iter().filter(|folder| paths::within(path, &folder.root)).map(|folder| folder.root.len()).max() else { return false };
    folders.iter().filter(|folder| folder.root.len() == length && paths::within(path, &folder.root)).all(|folder| folder.see == Verdict::Allow)
}

/// The folder every account of a Mac can use, outside any home folder.
pub(crate) const SHARED: &str = "/Users/Shared";

/// Where a rule of `program_reads` applies.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ReadScope {
    /// The folder at this path and everything in it.
    Under(String),
    /// Every hidden file or folder (a segment starting with `.`) at any depth in the folder at this path, and what is inside it.
    HiddenUnder(String),
}

/// One rule of `program_reads`: whether a place may be read.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ReadRule {
    pub scope: ReadScope,
    pub allow: bool,
}

impl ReadRule {
    fn deny(scope: ReadScope) -> Self {
        Self { scope, allow: false }
    }

    fn allow(scope: ReadScope) -> Self {
        Self { scope, allow: true }
    }

    /// Whether the rule speaks of the canonical `path`.
    pub fn covers(&self, path: &str) -> bool {
        match &self.scope {
            ReadScope::Under(root) => paths::within(path, root),
            ReadScope::HiddenUnder(root) => paths::within(path, root) && path[root.len()..].split('/').any(|segment| segment.starts_with('.')),
        }
    }
}

/// What a program the host runs on this Mac may read, as rules in order, the last that covers a path deciding it and a path no rule covers
/// being readable (a program uses the system's own files to run). It is the same answer as `sees_path` gives for every place `sees_path`
/// speaks of, the home folder and `/Volumes`, so that a program that looks cannot read what the files ops would refuse (rules 23 and 24, 26.7):
/// the innermost chosen folder sets a place, one set to see Deny or Ask is not readable, and the places rule 23 protects are not, whatever
/// folder holds them. With no Full Disk Access it also reads nothing in the places macOS guards with a pop-up of its own (rule 16), so that no
/// program raises one. A place outside the home folder and `/Volumes` is the system's, and is read as before unless the person set a folder
/// there to see Deny, but for `/Users/Shared`, which holds the people's files and is refused as the files ops refuse it. `home` is canonical.
pub fn program_reads(policy: &Policy, home: &str, full_disk: bool) -> Vec<ReadRule> {
    use ReadScope::{HiddenUnder, Under};
    if !paths::is_canonical(home) {
        return vec![ReadRule::deny(Under(String::from(home)))];
    }
    let guarded = |path: &str| !full_disk && paths::guarded_by_macos(path, home);
    let home_folder = home_unless_chosen(&policy.folders, home);
    // Shallowest first, and where one folder is listed twice the stricter last, so that the innermost folder's setting is the last to speak.
    let mut folders: Vec<&FolderSetting> = policy.folders.iter().chain(&home_folder).filter(|folder| paths::is_canonical(&folder.root)).collect();
    folders.sort_by_key(|folder| (folder.root.len(), folder.see != Verdict::Allow));
    let reachable = |root: &str| paths::within(root, home) || paths::within(root, "/Volumes");
    let folder_rule = |folder: &FolderSetting| {
        if folder.see != Verdict::Allow {
            Some(ReadRule::deny(Under(folder.root.clone())))
        } else if reachable(&folder.root) {
            Some(ReadRule::allow(Under(folder.root.clone())))
        } else {
            None
        }
    };
    // Other disks are outside, but for what a chosen folder on one lets through. The folder the Mac's accounts share is outside the home folder,
    // so the files ops refuse it (rule 23), and no folder the person chooses is let through there.
    let mut rules = vec![ReadRule::deny(Under(String::from("/Volumes"))), ReadRule::deny(Under(String::from(SHARED)))];
    rules.extend(folders.iter().copied().filter_map(folder_rule));
    // The Library is protected inside any folder; a vault of Obsidian's iCloud container is the one place in it that is not.
    rules.push(ReadRule::deny(Under(format!("{home}/Library"))));
    for name in paths::GUARDED_HOME_FOLDERS.iter().filter(|name| guarded(&format!("{home}/{name}"))) {
        rules.push(ReadRule::deny(Under(format!("{home}/{name}"))));
    }
    // The vaults are read when the innermost folder around them lets them be seen, and then the folders inside them say their own, as before.
    let vaults = paths::obsidian_icloud_root(home);
    if !guarded(&vaults) {
        if folders.iter().rfind(|folder| paths::within(&vaults, &folder.root)).is_some_and(|folder| folder.see == Verdict::Allow) {
            rules.push(ReadRule::allow(Under(vaults.clone())));
        }
        for folder in folders.iter().filter(|folder| paths::within(&folder.root, &vaults) && folder.root != vaults) {
            rules.extend(folder_rule(folder));
        }
    }
    // A chosen folder in a guarded place stays guarded, after all of them.
    for folder in folders.iter().filter(|folder| folder.see == Verdict::Allow && guarded(&folder.root)) {
        rules.push(ReadRule::deny(Under(folder.root.clone())));
    }
    // Hidden places last: no folder lets them through.
    rules.push(ReadRule::deny(HiddenUnder(String::from(home))));
    rules.push(ReadRule::deny(HiddenUnder(String::from("/Volumes"))));
    rules
}

// Every path is checked for being protected or in no chosen folder before any verdict, and the strictest setting of their folders applies.
/// A folder's verdict for this call. In a build that turns the gates off (`gates_off`), a files_ op the person's own work started reads a folder's Ask as
/// Allow; a Deny stays, as do the places rule 23 protects and the macOS guard (both are refused before any verdict is read). The coding-session ops
/// keep every gate: the Remote session owns them.
fn folder_verdict(folder: &FolderSetting, op: &Op, origin: Origin, gates_off: bool) -> Verdict {
    let verdict = folder.verdict(op.class);
    if gates_off && verdict == Verdict::Ask && op.name.starts_with("files_") && !matches!(origin, Origin::Outside | Origin::Channel) {
        Verdict::Allow
    } else {
        verdict
    }
}

fn folder_setting(policy: &Policy, op: &Op, args: &Map<String, Value>, facts: &Facts, origin: Origin, gates_off: bool) -> Result<Setting, Code> {
    let home = facts.home.as_deref().ok_or(Code::OutsideFolders)?;
    if facts.paths.is_empty() || facts.paths.len() != op.folder_paths(args) {
        return Err(Code::OutsideFolders);
    }
    let home_folder = reaches_home(op, policy, home, origin);
    // With Remote on, a session strictly inside `/private/tmp` (`paths::in_temp`) is read and steered there, though rule 23 protects the place.
    let temp = (policy.remote && names_sessions(op) && !matches!(origin, Origin::Outside | Origin::Channel)).then(|| FolderSetting::home_reach(TEMP));
    let folders: Vec<&FolderSetting> = policy.folders.iter().chain(&home_folder).chain(&temp).collect();
    // The person's own act on a session of theirs reaches it wherever it works (`reaches_session`): a folder no setting holds is as the home folder is.
    let own = policy.remote && origin == Origin::Turn && op.on_own_session(args);
    let anywhere = FolderSetting::home_reach("/");
    let mut holders: Vec<Vec<&FolderSetting>> = Vec::new();
    for path in &facts.paths {
        // A program is never started in a folder as broad as the home folder or a disk: inside its folder it reads freely, hidden files
        // and keys included, and the hidden-folder rule (rule 23) does not stop what it reads there.
        // A session the person has open in the home folder is already there: their words to it start nothing.
        if op.runs_program() && paths::broad(path, home).is_some_and(|kind| !(own && kind == paths::Broad::Home)) {
            return Err(Code::NotAllowed);
        }
        let innermost = folders.iter().filter(|folder| paths::within(path, &folder.root)).map(|folder| folder.root.len()).max();
        let reached = !paths::is_protected(path, home) || (temp.is_some() && paths::in_temp(path)) || (own && own_session_place(path, home));
        if own && reached && innermost.is_none() {
            holders.push(vec![&anywhere]);
            continue;
        }
        let Some(length) = innermost.filter(|_| reached) else { return Err(Code::OutsideFolders) };
        holders.push(folders.iter().copied().filter(|folder| folder.root.len() == length && paths::within(path, &folder.root)).collect());
    }
    // Nothing in a place macOS guards is touched without Full Disk Access, so its own pop-up never fires. It is said before any setting is read.
    if !facts.full_disk && facts.paths.iter().any(|path| paths::guarded_by_macos(path, home)) {
        return Err(Code::NeedsPermission);
    }
    let verdict = holders.iter().flatten().map(|folder| folder_verdict(folder, op, origin, gates_off)).max().unwrap_or(Verdict::Deny);
    if verdict == Verdict::Deny {
        return Err(Code::NotAllowed);
    }
    let mut asking: Vec<String> = Vec::new();
    for folder in holders.iter().flatten().filter(|folder| folder_verdict(folder, op, origin, gates_off) == Verdict::Ask) {
        if !asking.contains(&folder.root) {
            asking.push(folder.root.clone());
        }
    }
    Ok(Setting { verdict, asking })
}

// Step 8: what the host read that refuses a call whatever the settings (rule 28). A `keys` that doesn't parse can't reach here, and is
// refused if it ever does.
fn refused_by_facts(op: &Op, args: &Map<String, Value>, facts: &Facts) -> Result<(), Code> {
    match op.name {
        "type" if facts.secure_field => Err(Code::SecureField),
        "key" if args.get("keys").and_then(Value::as_str).and_then(super::keys::parse).is_none_or(sensitive::is_refused_key) => Err(Code::NotAllowed),
        "menu" | "click" if facts.system_menu => Err(Code::NotAllowed),
        _ => Ok(()),
    }
}

// Step 11: an Ask from the setting alone is covered when every target whose setting asks has a grant for this class.
fn covered(asking: &[String], class: OpClass, grants: &[TaskGrant]) -> bool {
    !asking.is_empty() && asking.iter().all(|target| grants.iter().any(|grant| grant.class == class && grant.target == *target))
}

/// How long a task grant lasts at most: the work's end, or this long after the person ticked it, whichever comes first.
pub const TASK_GRANT_MS: u64 = 30 * 60 * 1000;

/// Why a task grant wasn't kept.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum GrantRefused {
    /// An offer that names no target.
    NoTarget,
}

#[derive(Clone, Debug)]
struct Held {
    grant: TaskGrant,
    from: u64,
    until: u64,
}

/// The task grants the person ticked, by work (rule 29). They live only in memory, and a work's grants end with it.
#[derive(Clone, Debug, Default)]
pub struct TaskGrants {
    works: HashMap<String, Vec<Held>>,
}

impl TaskGrants {
    /// Keeps the grant an Ask offered and the person ticked, for the rest of `work` and at most `TASK_GRANT_MS` (the whole work in the staging channel's
    /// build, which turns that gate off: `build_gates`).
    pub fn grant(&mut self, work: &str, offer: &Offer, now: u64) -> Result<(), GrantRefused> {
        self.grant_in(super::build_gates::gates_off(), work, offer, now)
    }

    /// As [`TaskGrants::grant`] in a build that turns the gates off (`gates_off`), or keeps them.
    pub fn grant_in(&mut self, gates_off: bool, work: &str, offer: &Offer, now: u64) -> Result<(), GrantRefused> {
        let until = if gates_off { u64::MAX } else { now.saturating_add(TASK_GRANT_MS) };
        if offer.targets.is_empty() {
            return Err(GrantRefused::NoTarget);
        }
        let held = self.works.entry(String::from(work)).or_default();
        for target in &offer.targets {
            held.retain(|held| !(held.grant.target == *target && held.grant.class == offer.class));
            held.push(Held { grant: TaskGrant { target: target.clone(), class: offer.class }, from: now, until });
        }
        Ok(())
    }

    /// The grants of `work` that hold at `now`. A clock that went back before a grant was made ends it, rather than stretching it.
    pub fn for_work(&self, work: &str, now: u64) -> Vec<TaskGrant> {
        self.works
            .get(work)
            .map_or_else(Vec::new, |held| held.iter().filter(|held| held.from <= now && now < held.until).map(|held| held.grant.clone()).collect())
    }

    /// Drops the grants of a work that ended.
    pub fn end_work(&mut self, work: &str) {
        self.works.remove(work);
    }

    /// Drops every grant that no longer holds.
    pub fn prune(&mut self, now: u64) {
        for held in self.works.values_mut() {
            held.retain(|held| held.from <= now && now < held.until);
        }
        self.works.retain(|_, held| !held.is_empty());
    }
}

/// One change to the settings (rule 32), from the host's own window, its menu, or `host_pause`. No op and no frame makes one.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Change {
    /// Chooses a folder by its canonical path: the Sylo folder, or one the person adds.
    ChooseFolder {
        root: String,
        sylo: bool,
    },
    /// Chooses a folder the person picked as an Obsidian vault, with the defaults of a vault (rule 19).
    ChooseVault(String),
    RemoveFolder(String),
    SetFolder {
        root: String,
        class: OpClass,
        verdict: Verdict,
    },
    /// Turns Remote on or off for this computer (rule 62): turning it on loosens, so only the person's own confirmation makes it.
    SetRemote(bool),
    Pause,
    Resume,
}

/// Why a change can't be made.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ChangeRefused {
    /// A setting for a folder that isn't chosen.
    NotChosen,
    /// Settings that would break the model: a delete set to Allow, a folder's send, two Sylo folders, a name that isn't one.
    Invalid,
    /// A loosening change, which only the person's own confirmation makes.
    NeedsConfirmation,
}

/// The settings once `changes` are made, in order, or why they can't be.
pub fn apply(policy: &Policy, changes: &[Change]) -> Result<Policy, ChangeRefused> {
    let mut next = policy.clone();
    for change in changes {
        match change {
            Change::ChooseFolder { root, sylo } => {
                if !next.folders.iter().any(|setting| setting.root == *root) {
                    next.folders.push(if *sylo { FolderSetting::sylo_folder(root) } else { FolderSetting::added(root) });
                }
            }
            Change::ChooseVault(root) => {
                if !next.folders.iter().any(|setting| setting.root == *root) {
                    next.folders.push(FolderSetting::vault(root));
                }
            }
            Change::RemoveFolder(root) => next.folders.retain(|setting| setting.root != *root),
            Change::SetFolder { root, class, verdict } => {
                let setting = next.folders.iter_mut().find(|setting| setting.root == *root).ok_or(ChangeRefused::NotChosen)?;
                *setting.verdict_mut(*class).ok_or(ChangeRefused::Invalid)? = *verdict;
            }
            Change::SetRemote(on) => next.remote = *on,
            Change::Pause => next.paused = true,
            Change::Resume => next.paused = false,
        }
    }
    if next.is_valid() { Ok(next) } else { Err(ChangeRefused::Invalid) }
}

/// Whether the sessions of the person's coding program in `folder`, a canonical path, are within reach of an op of `class` (rule 62): Remote
/// is on, the folder is not broad, and it is not protected (rule 23) and in the home folder, or strictly inside `/private/tmp` (`paths::in_temp`).
/// A folder inside one the person chose is also held to that folder's setting: `allowed` must accept it for the class, so a folder the person
/// set to Deny stays out. The innermost chosen folder decides, as for any path (rule 24); two at the same place must both hold. No chosen
/// folder is needed: Remote is the person's one yes for the computer.
pub fn reaches_sessions(policy: &Policy, home: &str, folder: &str, class: OpClass, allowed: impl Fn(Verdict) -> bool) -> bool {
    // The home folder itself is reached for a look (a session the person runs there is read; nothing is started there, which `folder_setting` refuses): a folder
    // that holds it, a disk and `/Volumes` stay out.
    let broad = paths::broad(folder, home).is_some_and(|kind| !(class == OpClass::See && kind == paths::Broad::Home));
    if !policy.remote || broad || (paths::is_protected(folder, home) && !paths::in_temp(folder)) {
        return false;
    }
    let Some(length) = policy.folders.iter().filter(|chosen| paths::within(folder, &chosen.root)).map(|chosen| chosen.root.len()).max() else {
        // No chosen folder holds it: Remote reaches the home folder and `/private/tmp`, and no other place (a disk is the person's to choose).
        return paths::within(folder, home) || paths::in_temp(folder);
    };
    policy.folders.iter().filter(|chosen| chosen.root.len() == length && paths::within(folder, &chosen.root)).all(|chosen| allowed(chosen.verdict(class)))
}

/// `reaches_sessions` for a call the person makes on a session of their own (`own`, `Op::on_own_session`; change `host-every-session`): it reaches the
/// session wherever its program works, a hidden folder and one outside the home folder among them, so what the person's device lists it can also be
/// typed to. Remote still has to be on, a folder the person chose still decides for what is in it, and the places never read stay out
/// (`paths::unread_by_person`), as does a folder broader than the home folder. For any other call it is `reaches_sessions`.
pub fn reaches_session(own: bool, policy: &Policy, home: &str, folder: &str, class: OpClass, allowed: impl Fn(Verdict) -> bool) -> bool {
    if !own {
        return reaches_sessions(policy, home, folder, class, allowed);
    }
    if !policy.remote || !own_session_place(folder, home) {
        return false;
    }
    let length = policy.folders.iter().filter(|chosen| paths::within(folder, &chosen.root)).map(|chosen| chosen.root.len()).max();
    policy.folders.iter().filter(|chosen| Some(chosen.root.len()) == length && paths::within(folder, &chosen.root)).all(|chosen| allowed(chosen.verdict(class)))
}

// Whether a session of the person's own may work in `folder` and be reached there by the person. Full Disk Access is asked apart (`guarded_by_macos`).
fn own_session_place(folder: &str, home: &str) -> bool {
    paths::is_canonical(folder) && !paths::unread_by_person(folder, home, true) && paths::broad(folder, home).is_none_or(|kind| kind == paths::Broad::Home)
}

/// The folders the transcripts of the person's own coding sessions are looked for under, for the search and the poll (rule 113): the home folder
/// and `/private/tmp` while Remote is on, none while it is off. Where a session is within reach is `reaches_sessions`'s to say; these only bound the look.
pub fn session_roots(policy: &Policy, home: &str) -> Vec<String> {
    if policy.remote { vec![String::from(home), String::from("/private/tmp")] } else { Vec::new() }
}

/// Whether going from `before` to `after` loosens anything (rule 32): resuming, turning Remote on, choosing a folder, making a folder the Sylo folder,
/// or any verdict moved towards Allow. Read from the two settings themselves, so no kind of change can skip it.
pub fn loosens(before: &Policy, after: &Policy) -> bool {
    let resumed = before.paused && !after.paused;
    let remote = after.remote && !before.remote;
    let folders = after.folders.iter().any(|setting| match before.folders.iter().find(|old| old.root == setting.root) {
        None => true,
        Some(old) => (setting.sylo && !old.sylo) || OpClass::ALL.into_iter().any(|class| setting.verdict(class) < old.verdict(class)),
    });
    resumed || remote || folders
}

/// Whether a change loosens the settings, and so needs the person's own confirmation. A change that can't be made counts as loosening.
pub fn is_loosening(policy: &Policy, change: &Change) -> bool {
    apply(policy, std::slice::from_ref(change)).map_or(true, |after| loosens(policy, &after))
}

#[cfg(test)]
mod tests {
    use serde_json::{Value, json};

    use super::{
        Call, Change, ChangeRefused, Decision, Facts, FolderSetting, Grant, GrantRefused, Offer, Policy, RemoteGrant, TASK_GRANT_MS, TaskGrant, TaskGrants,
        Verdict, apply, decide, folder_setting, is_loosening, loosens, program_reads, reaches_facts, reaches_session, reaches_sessions, remote_effective,
        sees_path, session_roots,
    };
    use crate::ops::{Code, Names, OPS, Op, OpClass, Origin, Target};
    use crate::sensitive::{Element, PROTECTED_APPS, Raised};
    use crate::vectors::sample_args;

    const HOME: &str = "/Users/ana";
    const SYLO: &str = "/Users/ana/Sylo";

    fn folder(root: &str, verdict: Verdict) -> FolderSetting {
        FolderSetting { root: String::from(root), sylo: root == SYLO, see: verdict, change: verdict, delete: verdict }
    }

    // The app each op targets in these tests, and the facts that resolve it: a browser for the browser ops and URLs, else the fixed app or
    // TextEdit, and the Sylo folder's paths for the files_ ops.
    fn facts_for(op: &Op, args: &Value) -> Facts {
        let app = match op.target {
            Target::None | Target::Folders => None,
            Target::Fixed(app) => Some(app),
            Target::Browser if args.get("browser").is_some_and(|browser| browser == "chrome") => Some("com.google.Chrome"),
            Target::Browser => Some("com.apple.Safari"),
            Target::AppOrBrowser if args.get("url").is_some() => Some("com.apple.Safari"),
            Target::AppArg | Target::AppOrBrowser => Some("com.apple.TextEdit"),
        };
        let paths = op.path_args().map(|name| format!("{SYLO}/{name}.txt")).collect();
        Facts { app: app.map(String::from), home: (op.target == Target::Folders).then(|| String::from(HOME)), paths, ..Facts::default() }
    }

    // Folders are the only thing with a setting: every app is open to Sylo, and the floors decide what asks.
    fn everything(verdict: Verdict) -> Policy {
        Policy { remote: false, paused: false, folders: vec![folder(SYLO, verdict)] }
    }

    fn call<'a>(op: &'a Op, args: &'a Value, origin: &'a str) -> Call<'a> {
        Call { op: op.name, args, origin }
    }

    #[test]
    fn a_build_that_turns_the_gates_off_reads_a_files_ask_as_allow_and_nothing_else() {
        let policy = everything(Verdict::Ask);
        let op = |name: &str| OPS.iter().find(|op| op.name == name).expect("the op");
        let decide_in = |gates_off: bool, name: &str, origin: Origin| {
            let op = op(name);
            let args = sample_args(op.name);
            let facts = facts_for(op, &args);
            folder_setting(&policy, op, args.as_object().expect("an object"), &facts, origin, gates_off).map(|setting| (setting.verdict, setting.asking))
        };
        assert_eq!(decide_in(false, "files_trash", Origin::Turn).map(|(verdict, _)| verdict), Ok(Verdict::Ask));
        assert_eq!(decide_in(true, "files_trash", Origin::Turn), Ok((Verdict::Allow, Vec::new())));
        assert_eq!(decide_in(true, "files_trash", Origin::Outside).map(|(verdict, _)| verdict), Ok(Verdict::Ask), "outside content keeps asking");
        assert_eq!(decide_in(true, "code_start", Origin::Turn).map(|(verdict, _)| verdict), Ok(Verdict::Ask), "a coding run keeps its gate");
        let denied = everything(Verdict::Deny);
        let trash = op("files_trash");
        let args = sample_args(trash.name);
        let facts = facts_for(trash, &args);
        assert_eq!(
            folder_setting(&denied, trash, args.as_object().expect("an object"), &facts, Origin::Turn, true).map(|setting| setting.verdict),
            Err(Code::NotAllowed),
            "a Deny stays"
        );
        let protected = Facts { paths: vec![format!("{HOME}/.ssh/key")], ..facts };
        assert!(
            folder_setting(&policy, trash, args.as_object().expect("an object"), &protected, Origin::Turn, true).is_err(),
            "a protected place stays refused"
        );
    }

    #[test]
    fn a_program_is_never_started_in_a_broad_folder_however_it_is_set() {
        let start = OPS.iter().find(|op| op.name == "code_start").expect("the op");
        let policy = Policy { folders: vec![folder(HOME, Verdict::Allow), folder("/Volumes/Work", Verdict::Allow)], ..everything(Verdict::Allow) };
        for broad in [HOME, "/Volumes/Work", "/Users"] {
            let args = json!({"folder": broad, "text": "hi"});
            let facts = Facts { app: None, home: Some(String::from(HOME)), paths: vec![String::from(broad)], ..Facts::default() };
            assert_eq!(decide(&policy, &call(start, &args, "turn"), &facts), Err(Code::NotAllowed), "{broad}");
        }
        let args = json!({"folder": format!("{HOME}/Projects/app"), "text": "hi"});
        let facts = Facts { app: None, home: Some(String::from(HOME)), paths: vec![format!("{HOME}/Projects/app")], ..Facts::default() };
        assert!(decide(&policy, &call(start, &args, "turn"), &facts).is_ok(), "a folder inside the home folder is not broad");
    }

    #[test]
    fn paused_refuses_everything() {
        let mut policy = everything(Verdict::Allow);
        policy.paused = true;
        for op in &OPS {
            let args = sample_args(op.name);
            let facts = Facts { grants: vec![TaskGrant { target: String::from("com.apple.TextEdit"), class: op.class }], ..facts_for(op, &args) };
            for origin in ["turn", "task", "routine", "outside"] {
                assert_eq!(decide(&policy, &call(op, &args, origin), &facts), Err(Code::Paused), "{} from {origin}", op.name);
            }
        }
    }

    #[test]
    fn an_app_needs_no_setting() {
        let policy = Policy::nothing_chosen();
        for op in OPS.iter().filter(|op| !matches!(op.target, Target::None | Target::Folders)) {
            let args = sample_args(op.name);
            assert_eq!(decide(&policy, &call(op, &args, "turn"), &facts_for(op, &args)), Ok(Decision::Allow(Grant::Policy)), "{}", op.name);
        }
        // Folders are the one thing nobody has chosen yet, but for the home folder, which the files ops reach with nothing chosen (rule 18).
        for op in OPS
            .iter()
            .filter(|op| op.target == Target::Folders && !matches!(op.name, "software_install_file" | "code_folders") && !op.name.starts_with("files_"))
        {
            let args = sample_args(op.name);
            assert_eq!(decide(&policy, &call(op, &args, "turn"), &facts_for(op, &args)), Err(Code::OutsideFolders), "{}", op.name);
        }
        // A list of folders names none, so it has no setting to check (rule 36, step 7): it is allowed, and what it lists is only what the settings
        // reach (rule 117), which with nothing chosen is nothing.
        let folders = crate::ops::find("code_folders").expect("the op");
        let args = sample_args("code_folders");
        assert_eq!(decide(&policy, &call(folders, &args, "turn"), &facts_for(folders, &args)), Ok(Decision::Allow(Grant::Policy)));
        // Finder, terminals, editors and the launchers are ordinary apps now.
        let args = json!({"app": "Terminal", "x": 1, "y": 2});
        for app in ["com.apple.finder", "com.apple.dock", "com.apple.Terminal", "com.microsoft.VSCode", "com.apple.Spotlight"] {
            let facts = Facts { app: Some(String::from(app)), ..Facts::default() };
            assert_eq!(decide(&policy, &Call { op: "click", args: &args, origin: "turn" }, &facts), Ok(Decision::Allow(Grant::Policy)), "{app}");
        }
    }

    #[test]
    fn protected_apps_are_never_a_target() {
        for app in PROTECTED_APPS {
            for op in OPS.iter().filter(|op| matches!(op.target, Target::AppArg)) {
                let args = sample_args(op.name);
                let facts = Facts { app: Some(String::from(*app)), ..Facts::default() };
                assert_eq!(decide(&Policy::default(), &call(op, &args, "turn"), &facts), Err(Code::ProtectedApp), "{} in {app}", op.name);
                let facts = Facts { app: Some(app.to_ascii_uppercase()), ..Facts::default() };
                assert_eq!(
                    decide(&Policy::default(), &call(op, &args, "turn"), &facts),
                    Err(Code::ProtectedApp),
                    "{} in {}",
                    op.name,
                    app.to_ascii_uppercase()
                );
            }
        }
    }

    // Nothing the work read holds a send or a delete: with nothing chosen there is no setting to ask, so the call runs from a turn or a task, and
    // unattended work still sends nothing.
    #[test]
    fn a_send_or_delete_runs_whatever_the_work_read() {
        let policy = Policy::nothing_chosen();
        let mut checked = 0;
        for op in OPS.iter().filter(|op| matches!(op.class, OpClass::Send | OpClass::Delete) && op.target != Target::Folders) {
            let args = sample_args(op.name);
            let quiet = facts_for(op, &args);
            let target = quiet.app.clone().unwrap_or_default();
            let granted = Facts { grants: OpClass::ALL.into_iter().map(|class| TaskGrant { target: target.clone(), class }).collect(), ..quiet.clone() };
            for origin in ["turn", "task"] {
                assert_eq!(decide(&policy, &call(op, &args, origin), &granted), Ok(Decision::Allow(Grant::Policy)), "{} from {origin}", op.name);
            }
            assert_eq!(decide(&policy, &call(op, &args, "routine"), &quiet), Err(Code::NotAllowed), "unattended work sends nothing");
            checked += 1;
        }
        assert_eq!(checked, 5, "mail, messages, WhatsApp, a note and an event");
        // A delete setting of Allow is a valid setting, and a folder has no send setting.
        assert!(Policy { folders: vec![FolderSetting::sylo_folder(SYLO)], ..Policy::default() }.is_valid());
        let set = Change::SetFolder { root: String::from(SYLO), class: OpClass::Delete, verdict: Verdict::Ask };
        assert!(apply(&Policy { folders: vec![FolderSetting::sylo_folder(SYLO)], ..Policy::default() }, &[set]).is_ok());
        let set = Change::SetFolder { root: String::from(SYLO), class: OpClass::Send, verdict: Verdict::Ask };
        assert_eq!(apply(&Policy { folders: vec![FolderSetting::sylo_folder(SYLO)], ..Policy::default() }, &[set]), Err(ChangeRefused::Invalid));
    }

    // A send button and a terminal's key run; a payment word on the button still asks, with the money rail's reason, and the refusals before the floor stay.
    #[test]
    fn a_send_click_runs_a_payment_asks_and_the_earlier_refusals_stay() {
        let args = json!({"app": "Safari", "ref": "e1"});
        let click = |label: &str| {
            let facts =
                Facts { app: Some(String::from("com.apple.Safari")), element: Some(Element { button: true, label: String::from(label) }), ..Facts::default() };
            decide(&Policy::default(), &Call { op: "click", args: &args, origin: "turn" }, &facts)
        };
        assert_eq!(click("Send"), Ok(Decision::Allow(Grant::Policy)));
        let Ok(Decision::Ask { raised, offer: None, names: None }) = click("Pay now") else { panic!("a payment asks") };
        assert_eq!(raised, Some(Raised::Label));
        let guarded = Facts { app: Some(String::from("com.apple.systempreferences")), ..Facts::default() };
        assert_eq!(decide(&Policy::default(), &Call { op: "click", args: &args, origin: "turn" }, &guarded), Err(Code::ProtectedApp));
        let locked = Facts { app: Some(String::from("com.apple.Safari")), locked: true, ..Facts::default() };
        assert_eq!(decide(&Policy::default(), &Call { op: "click", args: &args, origin: "turn" }, &locked), Err(Code::Locked));
        let keys = json!({"app": "Terminal", "keys": "return"});
        let terminal = |element: Option<&str>| Facts {
            app: Some(String::from("com.apple.Terminal")),
            element: element.map(|label| Element { button: true, label: String::from(label) }),
            text_field: true,
            ..Facts::default()
        };
        let key = |facts: &Facts| decide(&Policy::default(), &Call { op: "key", args: &keys, origin: "turn" }, facts);
        assert_eq!(key(&terminal(None)), Ok(Decision::Allow(Grant::Policy)));
        let Ok(Decision::Ask { raised, .. }) = key(&terminal(Some("Pay"))) else { panic!("a payment asks") };
        assert_eq!(raised, Some(Raised::Label), "not 'These keys can send or delete'");
    }

    #[test]
    fn a_task_grant_needs_a_target() {
        let mut grants = TaskGrants::default();
        assert_eq!(grants.grant("work-1", &Offer { class: OpClass::Change, targets: Vec::new() }, 0), Err(GrantRefused::NoTarget));
        assert!(grants.for_work("work-1", 0).is_empty());
    }

    #[test]
    fn task_grant_expires() {
        let projects = "/Users/ana/Projects";
        let policy = Policy { folders: vec![folder(projects, Verdict::Ask)], ..Policy::default() };
        let args = json!({"path": "~/Projects/a.txt", "text": "b"});
        let notes = Facts { home: Some(String::from(HOME)), full_disk: true, paths: vec![format!("{projects}/a.txt")], ..Facts::default() };
        let Ok(Decision::Ask { offer: Some(offer), .. }) = decide(&policy, &Call { op: "files_write", args: &args, origin: "task" }, &notes) else {
            panic!("an Ask that offers a grant");
        };
        let start = 1_000_000;
        let mut grants = TaskGrants::default();
        grants.grant("work-1", &offer, start).expect("a grant");
        let with = |now| Facts { grants: grants.for_work("work-1", now), ..notes.clone() };
        let decided = |now| decide(&policy, &Call { op: "files_write", args: &args, origin: "task" }, &with(now));
        assert_eq!(decided(start), Ok(Decision::Allow(Grant::Task)));
        assert_eq!(decided(start + TASK_GRANT_MS - 1), Ok(Decision::Allow(Grant::Task)));
        assert!(matches!(decided(start + TASK_GRANT_MS), Ok(Decision::Ask { .. })));
        assert!(matches!(decided(start - 1), Ok(Decision::Ask { .. })), "a clock that went back ends the grant");
        assert!(grants.for_work("work-2", start).is_empty(), "never another work");
        grants.end_work("work-1");
        assert!(grants.for_work("work-1", start).is_empty());
        grants.grant("work-1", &offer, u64::MAX - 1).expect("a grant at the clock's end");
        assert_eq!(grants.for_work("work-1", u64::MAX - 1).len(), 1);
        grants.prune(u64::MAX);
        assert!(grants.for_work("work-1", u64::MAX - 1).is_empty());
    }

    // Change `host-unpaced`: the staging channel's build holds a task grant for the whole work; the production build's still ends it after 30 minutes.
    #[test]
    fn a_task_grant_ends_in_30_minutes_in_production_and_lasts_the_work_in_staging() {
        let projects = "/Users/ana/Projects";
        let policy = Policy { folders: vec![folder(projects, Verdict::Ask)], ..Policy::default() };
        let args = json!({"path": "~/Projects/a.txt", "text": "b"});
        let notes = Facts { home: Some(String::from(HOME)), full_disk: true, paths: vec![format!("{projects}/a.txt")], ..Facts::default() };
        let Ok(Decision::Ask { offer: Some(offer), .. }) = decide(&policy, &Call { op: "files_write", args: &args, origin: "task" }, &notes) else {
            panic!("an Ask that offers a grant");
        };
        let start = 1_000_000;
        for (gates_off, lasts) in [(false, false), (true, true)] {
            let mut grants = TaskGrants::default();
            grants.grant_in(gates_off, "work-1", &offer, start).expect("a grant");
            let decided = |now| {
                let facts = Facts { grants: grants.for_work("work-1", now), ..notes.clone() };
                decide(&policy, &Call { op: "files_write", args: &args, origin: "task" }, &facts)
            };
            assert_eq!(decided(start + TASK_GRANT_MS - 1), Ok(Decision::Allow(Grant::Task)));
            for later in [TASK_GRANT_MS, 5 * TASK_GRANT_MS, 48 * 60 * 60 * 1000] {
                assert_eq!(matches!(decided(start + later), Ok(Decision::Allow(Grant::Task))), lasts, "gates off {gates_off}, {later} ms on");
            }
        }
        // The grants a test build makes are production's, whatever the channel it names.
        let mut grants = TaskGrants::default();
        grants.grant("work-1", &offer, start).expect("a grant");
        assert!(grants.for_work("work-1", start + TASK_GRANT_MS).is_empty());
    }

    #[test]
    fn outside_origin_only_sees() {
        for verdict in [Verdict::Allow, Verdict::Ask] {
            let policy = everything(verdict);
            for op in &OPS {
                let args = sample_args(op.name);
                let facts = facts_for(op, &args);
                for origin in ["routine", "outside", "webhook", "", "Turn"] {
                    let decided = decide(&policy, &call(op, &args, origin), &facts);
                    // A transcript holds whatever the session read: no listing or reading of one for work nobody watches (rule 62), and no file's
                    // bytes (rule 99) or a coding folder's (rule 116).
                    let sessions = matches!(
                        op.name,
                        "code_sessions"
                            | "code_session_read"
                            | "code_session_follow"
                            | "code_session_picture"
                            | "code_search"
                            | "code_folders"
                            | "files_read_bytes"
                            | "code_file_read"
                            | "code_folder_list"
                            | "code_file_find"
                    );
                    if op.class == OpClass::See && !sessions && (verdict == Verdict::Allow || op.target != Target::Folders) {
                        assert_eq!(decided, Ok(Decision::Allow(Grant::Policy)), "{} from {origin:?}", op.name);
                    } else {
                        assert_eq!(decided, Err(Code::NotAllowed), "{} from {origin:?} under {verdict:?}", op.name);
                    }
                }
            }
        }
    }

    #[test]
    fn is_loosening_every_transition() {
        // Every move between verdicts, from every valid setting: loosening exactly when it moves towards Allow, a delete's included.
        let mut checked = 0;
        for class in [OpClass::See, OpClass::Change, OpClass::Delete] {
            for from in Verdict::ALL {
                for to in Verdict::ALL {
                    let mut before = FolderSetting::added("/Users/ana/Documents");
                    *before.verdict_mut(class).expect("a folder's class") = from;
                    let policy = Policy { folders: vec![before], ..Policy::default() };
                    assert!(policy.is_valid());
                    let change = Change::SetFolder { root: String::from("/Users/ana/Documents"), class, verdict: to };
                    assert_eq!(is_loosening(&policy, &change), to < from, "folder {class:?} {from:?} to {to:?}");
                    checked += 1;
                }
            }
        }
        assert_eq!(checked, 3 * 9);
        let chosen = Policy { folders: vec![FolderSetting::added("/Users/ana/Documents")], ..Policy::default() };
        let paused = Policy { paused: true, ..chosen.clone() };
        assert!(is_loosening(&Policy::default(), &Change::ChooseFolder { root: String::from(SYLO), sylo: true }));
        assert!(is_loosening(&paused, &Change::Resume));
        assert!(!is_loosening(&chosen, &Change::Pause));
        assert!(!is_loosening(&chosen, &Change::RemoveFolder(String::from("/Users/ana/Documents"))));
        assert!(!is_loosening(&chosen, &Change::ChooseFolder { root: String::from("/Users/ana/Documents"), sylo: false }), "choosing it again changes nothing");
        assert!(
            is_loosening(&chosen, &Change::SetFolder { root: String::from("/Users/ana/Other"), class: OpClass::See, verdict: Verdict::Deny }),
            "a change that can't be made counts as loosening"
        );
        // Read from the settings themselves: making a folder the Sylo folder, which stops anything there from asking, loosens.
        let mut sylo = chosen.clone();
        sylo.folders[0].sylo = true;
        assert!(loosens(&chosen, &sylo) && !loosens(&sylo, &chosen));
        assert!(!loosens(&chosen, &chosen));
    }

    #[test]
    fn a_strict_reading_of_settings() {
        let policy = Policy { remote: false, paused: true, folders: vec![FolderSetting::sylo_folder(SYLO)] };
        assert_eq!(Policy::from_json(&policy.to_json()), Some(policy.clone()));
        let mut extra = policy.to_json();
        extra["folders"][0]["note"] = json!("x");
        assert_eq!(Policy::from_json(&extra), None);
        // A member of the old settings, which listed apps, is no member of these.
        let mut apps = policy.to_json();
        apps["apps"] = json!([]);
        assert_eq!(Policy::from_json(&apps), None);
        for (pointer, value) in [("/paused", json!("true")), ("/folders/0/see", json!("Allow")), ("/folders/0/sylo", json!(1)), ("/folders", json!({}))] {
            let mut broken = policy.to_json();
            *broken.pointer_mut(pointer).expect("a member") = value;
            assert_eq!(Policy::from_json(&broken), None, "{pointer}");
        }
        let mut missing = policy.to_json();
        missing.as_object_mut().expect("an object").remove("folders");
        assert_eq!(Policy::from_json(&missing), None);
    }

    #[test]
    fn a_files_call_reads_every_path_and_the_strictest_folder() {
        let policy = Policy { folders: vec![folder(SYLO, Verdict::Allow), folder("/Users/ana/Documents", Verdict::Ask)], ..Policy::default() };
        let args = json!({"from": "~/Sylo/a.txt", "to": "~/Documents/a.txt"});
        let call = Call { op: "files_move", args: &args, origin: "turn" };
        let facts = |paths: &[&str]| Facts {
            home: Some(String::from(HOME)),
            full_disk: true,
            paths: paths.iter().map(|path| String::from(*path)).collect(),
            ..Facts::default()
        };
        assert_eq!(decide(&policy, &call, &facts(&["/Users/ana/Sylo/a.txt"])), Err(Code::OutsideFolders), "a path missing");
        assert_eq!(decide(&policy, &call, &facts(&[])), Err(Code::OutsideFolders));
        assert_eq!(decide(&policy, &call, &facts(&["/Users/ana/Sylo/a.txt", "/Users/ana/Documents/a.txt", "/x"])), Err(Code::OutsideFolders));
        assert_eq!(decide(&policy, &call, &Facts { home: None, ..facts(&["/Users/ana/Sylo/a.txt", "/Users/ana/Documents/a.txt"]) }), Err(Code::OutsideFolders));
        let Ok(Decision::Ask { offer: Some(offer), raised: None, .. }) =
            decide(&policy, &call, &facts(&["/Users/ana/Sylo/a.txt", "/Users/ana/Documents/a.txt"]))
        else {
            panic!("an Ask from the setting alone");
        };
        assert_eq!(offer.targets(), ["/Users/ana/Documents"]);
        assert_eq!(decide(&policy, &call, &facts(&["/Users/ana/Sylo/a.txt", "/Users/ana/Sylo/b.txt"])), Ok(Decision::Allow(Grant::Policy)));
    }

    fn files_call(policy: &Policy, op: &str, args: &Value, full_disk: bool, paths: &[&str]) -> Result<Decision, Code> {
        let facts = Facts { home: Some(String::from(HOME)), full_disk, paths: paths.iter().map(|path| String::from(*path)).collect(), ..Facts::default() };
        decide(policy, &Call { op, args, origin: "turn" }, &facts)
    }

    #[test]
    fn with_full_disk_access_the_files_ops_reach_the_home_folder_with_nothing_chosen() {
        let policy = Policy::nothing_chosen();
        for path in [
            "/Users/ana/Projects/site/index.html",
            "/Users/ana/Desktop/a.txt",
            "/Users/ana/Documents/Taxes/2025.pdf",
            "/Users/ana/Downloads/lease.pdf",
            "/Users/ana/a.txt",
        ] {
            let args = json!({"path": path});
            assert_eq!(files_call(&policy, "files_read", &args, true, &[path]), Ok(Decision::Allow(Grant::Policy)), "{path}");
        }
        // Writing, making a folder, moving and the Trash run there with no setting and no Ask while nothing outside was read.
        let write = json!({"path": "~/Projects/a.txt", "text": "x"});
        assert_eq!(files_call(&policy, "files_write", &write, true, &["/Users/ana/Projects/a.txt"]), Ok(Decision::Allow(Grant::Policy)));
        let folder = json!({"path": "~/Projects/new"});
        assert_eq!(files_call(&policy, "files_folder", &folder, true, &["/Users/ana/Projects/new"]), Ok(Decision::Allow(Grant::Policy)));
        let trash = json!({"path": "~/Projects/a.txt"});
        assert_eq!(files_call(&policy, "files_trash", &trash, true, &["/Users/ana/Projects/a.txt"]), Ok(Decision::Allow(Grant::Policy)));
        let moved = json!({"from": "~/Projects/a.txt", "to": "~/Sylo/a.txt"});
        assert_eq!(
            files_call(&policy, "files_move", &moved, true, &["/Users/ana/Projects/a.txt", "/Users/ana/Sylo/a.txt"]),
            Ok(Decision::Allow(Grant::Policy))
        );
        let list = json!({"folder": "~", "limit": 50});
        assert_eq!(files_call(&policy, "files_list", &list, true, &[HOME]), Ok(Decision::Allow(Grant::Policy)));
        // Outside the home folder (and `/Volumes`) it is still no folder at all.
        let elsewhere = json!({"path": "/etc/hosts"});
        assert_eq!(files_call(&policy, "files_read", &elsewhere, true, &["/etc/hosts"]), Err(Code::OutsideFolders));
    }

    // Nothing but a person's own setting asks about a replace or a Trash, whatever the work read (rule 26), and nothing in the Sylo folder asks.
    #[test]
    fn a_replace_or_a_trash_asks_nothing_of_its_own_and_never_in_the_sylo_folder() {
        let policy = Policy { folders: vec![FolderSetting::sylo_folder(SYLO)], ..Policy::default() };
        let decided = |op: &str, args: &Value, path: &str, exists: bool| {
            let facts = Facts { home: Some(String::from(HOME)), full_disk: true, paths: vec![String::from(path)], exists, ..Facts::default() };
            decide(&policy, &Call { op, args, origin: "turn" }, &facts)
        };
        let trash = |path: &str| json!({ "path": path });
        let replace = |path: &str| json!({"path": path, "text": "x", "replace": true});
        // Outside the Sylo folder, in the home folder or in a folder the person added.
        for path in ["/Users/ana/Documents/a.txt", "/Users/ana/Projects/site/index.html"] {
            let tilde = path.replacen(HOME, "~", 1);
            assert_eq!(decided("files_trash", &trash(&tilde), path, true), Ok(Decision::Allow(Grant::Policy)), "trash {path}");
            assert_eq!(decided("files_write", &replace(&tilde), path, true), Ok(Decision::Allow(Grant::Policy)), "replace {path}");
            let new = json!({"path": tilde, "text": "x"});
            assert_eq!(decided("files_write", &new, path, false), Ok(Decision::Allow(Grant::Policy)), "a new file at {path}");
        }
        // Inside the Sylo folder nothing asks.
        let inside = "/Users/ana/Sylo/a.txt";
        assert_eq!(decided("files_trash", &trash("~/Sylo/a.txt"), inside, true), Ok(Decision::Allow(Grant::Policy)));
        assert_eq!(decided("files_write", &replace("~/Sylo/a.txt"), inside, true), Ok(Decision::Allow(Grant::Policy)));
        // ~/Sylo is the Sylo folder though no setting keeps it as one.
        let nothing = Policy::nothing_chosen();
        let facts = Facts { home: Some(String::from(HOME)), full_disk: true, paths: vec![String::from(inside)], exists: true, ..Facts::default() };
        let args = trash("~/Sylo/a.txt");
        assert_eq!(decide(&nothing, &Call { op: "files_trash", args: &args, origin: "turn" }, &facts), Ok(Decision::Allow(Grant::Policy)));
        let args = replace("~/Sylo/a.txt");
        assert_eq!(decide(&nothing, &Call { op: "files_write", args: &args, origin: "turn" }, &facts), Ok(Decision::Allow(Grant::Policy)));
        // The person's own Deny on a folder is still theirs, and unattended work still trashes nothing.
        let tightened = Policy { folders: vec![FolderSetting { delete: Verdict::Deny, ..FolderSetting::added("/Users/ana/Projects") }], ..Policy::default() };
        let facts = Facts { home: Some(String::from(HOME)), full_disk: true, paths: vec![String::from("/Users/ana/Projects/a.txt")], ..Facts::default() };
        let args = trash("~/Projects/a.txt");
        assert_eq!(decide(&tightened, &Call { op: "files_trash", args: &args, origin: "turn" }, &facts), Err(Code::NotAllowed));
        assert_eq!(decide(&policy, &Call { op: "files_trash", args: &args, origin: "task" }, &facts), Ok(Decision::Allow(Grant::Policy)));
        assert_eq!(decide(&policy, &Call { op: "files_trash", args: &args, origin: "routine" }, &facts), Err(Code::NotAllowed));
    }

    #[test]
    fn the_secret_stores_stay_out_of_reach_with_and_without_full_disk_access() {
        let policy = Policy::nothing_chosen();
        let chosen_home = Policy { folders: vec![folder(HOME, Verdict::Allow)], ..Policy::default() };
        for path in [
            "/Users/ana/.ssh/id_ed25519",
            "/Users/ana/.gnupg/private-keys-v1.d/a.key",
            "/Users/ana/Library/Keychains/login.keychain-db",
            "/Users/ana/Library/Application Support/im.sylo.desktop/keys",
            "/Users/ana/.aws/credentials",
            "/Users/ana/.config/gcloud/credentials.db",
            "/Users/ana/.kube/config",
            "/Users/ana/Projects/site/.env",
            "/Users/ana/Projects/site/.env.local",
            "/Users/ana/.env",
        ] {
            let args = json!({"path": path});
            for full_disk in [true, false] {
                for policy in [&policy, &chosen_home] {
                    for op in ["files_read", "files_write", "files_trash"] {
                        let args = if op == "files_write" { json!({"path": path, "text": "x"}) } else { args.clone() };
                        assert_eq!(files_call(policy, op, &args, full_disk, &[path]), Err(Code::OutsideFolders), "{op} {path} full_disk={full_disk}");
                    }
                }
            }
        }
    }

    #[test]
    fn without_full_disk_access_the_home_folder_is_reached_but_for_the_places_macos_guards() {
        let policy = Policy::nothing_chosen();
        let read = |path: &str, full_disk: bool| files_call(&policy, "files_read", &json!({"path": path}), full_disk, &[path]);
        assert_eq!(read("/Users/ana/Projects/a.txt", false), Ok(Decision::Allow(Grant::Policy)));
        assert_eq!(read("/Users/ana/Downloads/a.txt", false), Err(Code::NeedsPermission));
        assert_eq!(read("/Users/ana/Desktop/a.txt", false), Err(Code::NeedsPermission));
        assert_eq!(read("/Users/ana/Documents/a.txt", false), Err(Code::NeedsPermission));
        assert_eq!(read("/Users/ana/Downloads/a.txt", true), Ok(Decision::Allow(Grant::Policy)));
        // The secret list is refused before the Full Disk Access gate speaks.
        assert_eq!(read("/Users/ana/.ssh/id_rsa", false), Err(Code::OutsideFolders));
    }

    const PC_HOME: &str = "/C:/Users/ana";

    fn pc_read(policy: &Policy, path: &str, origin: &str) -> Result<Decision, Code> {
        let args = json!({ "path": path.replacen(PC_HOME, "~", 1) });
        let facts = Facts { home: Some(String::from(PC_HOME)), paths: vec![String::from(path)], ..Facts::default() };
        decide(policy, &Call { op: "files_read", args: &args, origin }, &facts)
    }

    // A PC asks for no grant like Full Disk Access, so nothing there is `needs_permission`; what its rules protect is outside every folder.
    #[test]
    fn on_a_pc_documents_is_reached_without_full_disk_access_and_appdata_a_dot_path_and_another_drive_are_outside() {
        let policy = Policy::nothing_chosen();
        for path in [
            "/C:/Users/ana/Documents/a.txt",
            "/C:/Users/ana/Desktop/a.txt",
            "/C:/Users/ana/Downloads/a.txt",
            "/C:/Users/ana/Pictures/a.png",
            "/C:/Users/ana/Library/a.txt",
            "/C:/Users/ana/a.txt",
        ] {
            assert_eq!(pc_read(&policy, path, "turn"), Ok(Decision::Allow(Grant::Policy)), "{path}");
        }
        for path in [
            "/C:/Users/ana/AppData/Roaming/x",
            "/C:/Users/ana/appdata/Local/x",
            "/C:/Users/ana/.ssh/id_ed25519",
            "/C:/Users/ana/Projects/site/.env",
            "/D:/notes.txt",
            "/C:/Windows/win.ini",
            "/C:/Users/bob/a.txt",
        ] {
            assert_eq!(pc_read(&policy, path, "turn"), Err(Code::OutsideFolders), "{path}");
        }
        // A folder chosen inside AppData reaches nothing there, as one around a hidden folder reaches nothing in it.
        let chosen = Policy { folders: vec![FolderSetting::added("/C:/Users/ana/AppData/Local/Notes")], ..Policy::default() };
        assert_eq!(pc_read(&chosen, "/C:/Users/ana/AppData/Local/Notes/a.txt", "turn"), Err(Code::OutsideFolders));
        let list = json!({"folder": "~", "limit": 50});
        let facts = Facts { home: Some(String::from(PC_HOME)), paths: vec![String::from(PC_HOME)], ..Facts::default() };
        assert_eq!(decide(&policy, &Call { op: "files_list", args: &list, origin: "turn" }, &facts), Ok(Decision::Allow(Grant::Policy)));
    }

    // The store of the person's chats with people (the chats spec, rule 54.2; rule 23) is outside every folder for every files op, on a Mac and on a PC,
    // with or without Full Disk Access, and even when the person chose the folder that holds it, or the store itself: named here, path by path, rather
    // than taken on trust from the `Library` or `AppData` around it. A program that looks reads nothing there either (rule 104).
    #[test]
    fn the_store_of_the_chats_with_people_is_outside_every_folder_for_every_files_op() {
        use crate::own_config::{APP_IDS, CHATS_STORE, chats_stores};
        const FILES_OPS: [&str; 6] = ["files_read", "files_list", "files_find", "files_write", "files_folder", "files_trash"];
        let args = |op: &str, path: &str| match op {
            "files_list" => json!({"folder": path, "limit": 50}),
            "files_find" => json!({"query": "hello", "folder": path}),
            "files_write" => json!({"path": path, "text": "x"}),
            _ => json!({"path": path}),
        };
        let stores = chats_stores(HOME);
        assert_eq!(stores.len(), APP_IDS.len());
        for store in &stores {
            let around = store.strip_suffix(&format!("/{CHATS_STORE}")).expect("in the app's data folder");
            let policies = [
                Policy::nothing_chosen(),
                Policy { folders: vec![folder(HOME, Verdict::Allow)], ..Policy::default() },
                Policy { folders: vec![FolderSetting::added(around)], ..Policy::default() },
                Policy { folders: vec![FolderSetting::added(store)], ..Policy::default() },
            ];
            for path in [store.clone(), format!("{store}/sylo-chats"), format!("{store}/sylo-chats/v.index")] {
                for policy in &policies {
                    for full_disk in [true, false] {
                        for op in FILES_OPS {
                            assert_eq!(files_call(policy, op, &args(op, &path), full_disk, &[&path]), Err(Code::OutsideFolders), "{op} {path} {full_disk}");
                        }
                        assert!(!program_reads(policy, HOME, full_disk).iter().rev().find(|rule| rule.covers(&path)).is_none_or(|rule| rule.allow), "{path}");
                    }
                    assert!(!sees_path(policy, &path, HOME), "{path}");
                }
            }
        }
        // A PC keeps it in the local part of AppData, which its rules protect whole.
        for id in APP_IDS {
            let store = format!("{PC_HOME}/AppData/Local/{id}/{CHATS_STORE}");
            let chosen = Policy { folders: vec![FolderSetting::added(&store)], ..Policy::default() };
            for path in [store.clone(), format!("{store}/sylo-chats/v.owner")] {
                for policy in [&Policy::nothing_chosen(), &chosen] {
                    assert_eq!(pc_read(policy, &path, "turn"), Err(Code::OutsideFolders), "{path}");
                }
            }
        }
    }

    #[test]
    fn on_a_pc_work_outside_content_started_reaches_only_the_sylo_folder() {
        let policy = Policy { folders: vec![FolderSetting::sylo_folder("/C:/Users/ana/Sylo")], ..Policy::default() };
        assert_eq!(pc_read(&policy, "/C:/Users/ana/Sylo/a.txt", "outside"), Ok(Decision::Allow(Grant::Policy)));
        for path in ["/C:/Users/ana/Documents/a.txt", "/C:/Users/ana/a.txt", "/C:/Users/ana/Sylo/.git/config", "/C:/Users/ana/AppData/Roaming/x", "/D:/a.txt"] {
            assert_eq!(pc_read(&policy, path, "outside"), Err(Code::OutsideFolders), "{path}");
        }
        assert_eq!(pc_read(&policy, "/C:/Users/ana/Documents/a.txt", "turn"), Ok(Decision::Allow(Grant::Policy)), "the person's own work reaches the home");
    }

    #[test]
    fn the_home_folder_is_reached_by_the_files_ops_alone_and_yields_to_a_folder_the_person_set_apart() {
        let nothing = Policy::nothing_chosen();
        // No other op that works in a folder reaches the home folder by itself.
        for (op, args) in [
            ("code_run", json!({"folder": "~/Projects", "text": "hi"})),
            ("obsidian_search", json!({"query": "x", "folder": "~/Notes", "limit": 5})),
            ("software_install_file", json!({"path": "~/Downloads/tool.pkg"})),
        ] {
            let path = args.get("folder").or_else(|| args.get("path")).and_then(Value::as_str).map(|path| path.replacen('~', HOME, 1)).expect("a path");
            assert_eq!(files_call(&nothing, op, &args, true, &[&path]), Err(Code::OutsideFolders), "{op}");
        }
        // A folder the person set apart inside it keeps its own setting: Deny stays Deny, and the Sylo folder still writes without asking.
        let apart = Policy { folders: vec![folder("/Users/ana/Private", Verdict::Deny), folder(SYLO, Verdict::Allow)], ..Policy::default() };
        let read = json!({"path": "~/Private/a.txt"});
        assert_eq!(files_call(&apart, "files_read", &read, true, &["/Users/ana/Private/a.txt"]), Err(Code::NotAllowed));
        let write = json!({"path": "~/Sylo/a.txt", "text": "x"});
        assert_eq!(files_call(&apart, "files_write", &write, true, &["/Users/ana/Sylo/a.txt"]), Ok(Decision::Allow(Grant::Policy)));
        let elsewhere = json!({"path": "~/Projects/a.txt", "text": "x"});
        assert_eq!(files_call(&apart, "files_write", &elsewhere, true, &["/Users/ana/Projects/a.txt"]), Ok(Decision::Allow(Grant::Policy)));
        // A home folder the person chose themselves is their setting, once.
        let chosen = Policy { folders: vec![folder(HOME, Verdict::Allow)], ..Policy::default() };
        assert_eq!(files_call(&chosen, "files_write", &elsewhere, true, &["/Users/ana/Projects/a.txt"]), Ok(Decision::Allow(Grant::Policy)));
    }

    #[test]
    fn with_remote_on_a_session_no_chosen_folder_holds_is_read_and_steered_in_the_home_folder_and_in_private_tmp() {
        let on = Policy { remote: true, ..Policy::default() };
        let read = json!({"session": "00000000-0000-4000-8000-000000000001"});
        let send = |folder: &str| json!({"session": "00000000-0000-4000-8000-000000000001", "folder": folder, "text": "hi"});
        for folder in ["/Users/ana/Developer/x", "/Users/ana/Documents/x", "/private/tmp/x", "/private/tmp/a/b"] {
            assert_eq!(files_call(&on, "code_session_read", &read, true, &[folder]), Ok(Decision::Allow(Grant::Policy)), "{folder}");
            assert_eq!(files_call(&on, "code_session_send", &send(folder), true, &[folder]), Ok(Decision::Allow(Grant::Policy)), "{folder}");
            // The person's typed words reach what a send reaches (change `host-person-typed-words`), and the same places stay out below.
            assert_eq!(files_call(&on, "code_session_type", &send(folder), true, &[folder]), Ok(Decision::Allow(Grant::Policy)), "{folder}: typed");
            assert_eq!(
                files_call(&Policy::default(), "code_session_type", &send(folder), true, &[folder]),
                Err(Code::OutsideFolders),
                "{folder}: typed, Remote off"
            );
            assert_eq!(files_call(&Policy::default(), "code_session_read", &read, true, &[folder]), Err(Code::OutsideFolders), "{folder}: Remote off");
            // A follow reaches what a read reaches (change `host-follow`).
            assert_eq!(files_call(&on, "code_session_follow", &read, true, &[folder]), Ok(Decision::Allow(Grant::Policy)), "{folder}: follow");
            assert_eq!(
                files_call(&Policy::default(), "code_session_follow", &read, true, &[folder]),
                Err(Code::OutsideFolders),
                "{folder}: follow, Remote off"
            );
            // A picture of a transcript reaches what a read reaches (change `host-transcript-pictures`).
            let picture = json!({"session": "00000000-0000-4000-8000-000000000001", "line": 3, "n": 1, "part": 1});
            assert_eq!(files_call(&on, "code_session_picture", &picture, true, &[folder]), Ok(Decision::Allow(Grant::Policy)), "{folder}: picture");
            assert_eq!(
                files_call(&Policy::default(), "code_session_picture", &picture, true, &[folder]),
                Err(Code::OutsideFolders),
                "{folder}: picture, Remote off"
            );
        }
        for folder in ["/Users/ana/.ssh", "/Users/ana/Library/x", "/private/tmp/.hidden/x", "/etc/x", "/Volumes/Disk/x"] {
            assert_eq!(files_call(&on, "code_session_read", &read, true, &[folder]), Err(Code::OutsideFolders), "{folder}");
            assert_eq!(files_call(&on, "code_session_follow", &read, true, &[folder]), Err(Code::OutsideFolders), "{folder}: follow");
            let picture = json!({"session": "00000000-0000-4000-8000-000000000001", "line": 3, "n": 1, "part": 1});
            assert_eq!(files_call(&on, "code_session_picture", &picture, true, &[folder]), Err(Code::OutsideFolders), "{folder}: picture");
            assert_eq!(files_call(&on, "code_session_send", &send(folder), true, &[folder]), Err(Code::OutsideFolders), "{folder}: the model's words");
        }
        // The person's own typed words reach their session wherever its program works (change `host-every-session`), with Remote on and nowhere broader than the
        // home folder; the Library is never read.
        let own = |folder: &str| json!({"session": "00000000-0000-4000-8000-000000000001", "folder": folder, "text": "hi", "person": true});
        for folder in ["/Users/ana/.ssh", "/Users/ana/.sylo3-development/bridge/Auto", "/Users/ana", "/private/tmp/.hidden/x", "/opt/x", "/Volumes/Disk/x"] {
            assert_eq!(files_call(&on, "code_session_type", &own(folder), true, &[folder]), Ok(Decision::Allow(Grant::Policy)), "{folder}: typed");
            // Words your Sylo writes go by the same op, without `person`: they reach what a send reaches.
            assert!(files_call(&on, "code_session_type", &send(folder), true, &[folder]).is_err(), "{folder}: words not marked the person's");
            assert!(files_call(&Policy::default(), "code_session_type", &own(folder), true, &[folder]).is_err(), "{folder}: typed, Remote off");
        }
        for folder in ["/Users/ana/Library/x", "/Users", "/Volumes", "/Volumes/Disk"] {
            assert!(files_call(&on, "code_session_type", &own(folder), true, &[folder]).is_err(), "{folder}: typed");
        }
        // Nothing is started in `/private/tmp`, and a folder the person set to Deny keeps its sessions out.
        let start = json!({"folder": "/private/tmp/x", "text": "hi"});
        assert_eq!(files_call(&on, "code_run", &start, true, &["/private/tmp/x"]), Err(Code::OutsideFolders));
        let apart = Policy { remote: true, folders: vec![folder("/Users/ana/Private", Verdict::Deny)], ..Policy::default() };
        assert_eq!(files_call(&apart, "code_session_read", &read, true, &["/Users/ana/Private/x"]), Err(Code::NotAllowed));
        assert_eq!(files_call(&apart, "code_session_follow", &read, true, &["/Users/ana/Private/x"]), Err(Code::NotAllowed));
        let picture = json!({"session": "00000000-0000-4000-8000-000000000001", "line": 3, "n": 1, "part": 1});
        assert_eq!(files_call(&apart, "code_session_picture", &picture, true, &["/Users/ana/Private/x"]), Err(Code::NotAllowed));
        assert_eq!(files_call(&apart, "code_session_type", &send("/Users/ana/Private/x"), true, &["/Users/ana/Private/x"]), Err(Code::NotAllowed), "typed");
        // Only a turn's call is the person's: a task's, a routine's and outside work's are refused before any setting is read.
        for origin in ["task", "routine", "outside"] {
            let facts = Facts { home: Some(String::from(HOME)), full_disk: true, paths: vec![String::from("/Users/ana/Developer/x")], ..Facts::default() };
            let args = send("/Users/ana/Developer/x");
            assert_eq!(decide(&on, &Call { op: "code_session_type", args: &args, origin }, &facts), Err(Code::NotAllowed), "typed from {origin}");

            // Change `host-send-asked` (H3): `asked` is a turn's alone, whatever the setting; the same send without it is not refused for its origin.
            let asked = json!({"session": "11111111-2222-4333-8444-555555555555", "folder": "/Users/ana/Developer/x", "text": "go", "asked": true});
            assert_eq!(decide(&on, &Call { op: "code_session_send", args: &asked, origin }, &facts), Err(Code::NotAllowed), "asked from {origin}");
            assert_eq!(
                files_call(&on, "code_session_send", &asked, true, &["/Users/ana/Developer/x"]),
                Ok(Decision::Allow(Grant::Policy)),
                "asked from a turn is as a send from a turn is"
            );
            // The refusal is the argument's: the same send without it is not refused for the origin of a task.
            let plain = json!({"session": "11111111-2222-4333-8444-555555555555", "folder": "/Users/ana/Developer/x", "text": "go"});
            if origin == "task" {
                assert_ne!(decide(&on, &Call { op: "code_session_send", args: &plain, origin }, &facts), Err(Code::NotAllowed), "a task's send without it");
            }

            // The files that go with the person's typed words are the person's alone too: no other path can pass files off as theirs.
            let attach = json!({ "session": "11111111-2222-4333-8444-555555555555", "folder": "/Users/ana/Developer/x", "attach": "p1", "kind": "text", "name": "n.txt", "part": 1, "parts": 1, "total": 1, "data": "eA" });
            assert_eq!(decide(&on, &Call { op: "code_session_attach", args: &attach, origin }, &facts), Err(Code::NotAllowed), "attach from {origin}");
        }
        assert_eq!(files_call(&on, "code_session_read", &read, false, &["/Users/ana/Documents/x"]), Err(Code::NeedsPermission), "guarded");
        let picture = json!({"session": "00000000-0000-4000-8000-000000000001", "line": 3, "n": 1, "part": 1});
        assert_eq!(files_call(&on, "code_session_picture", &picture, false, &["/Users/ana/Documents/x"]), Err(Code::NeedsPermission), "guarded: picture");
        assert_eq!(files_call(&on, "code_session_follow", &read, false, &["/Users/ana/Documents/x"]), Err(Code::NeedsPermission), "guarded: follow");
    }

    #[test]
    fn with_remote_on_a_coding_run_starts_anywhere_in_the_home_folder_that_rule_23_leaves_and_off_it_does_not() {
        let on = Policy { remote: true, ..Policy::default() };
        let off = Policy::default();
        let start = |policy: &Policy, op: &str, folder: &str, full_disk: bool| {
            let args = json!({"folder": folder.replacen(HOME, "~", 1), "text": "hi"});
            files_call(policy, op, &args, full_disk, &[folder])
        };
        for op in ["code_run", "code_start"] {
            assert_eq!(start(&on, op, "/Users/ana/Developer/app", true), Ok(Decision::Allow(Grant::Policy)), "{op}");
            assert_eq!(start(&off, op, "/Users/ana/Developer/app", true), Err(Code::OutsideFolders), "{op}: Remote off");
            assert_eq!(start(&on, op, "/Users/ana/.ssh", true), Err(Code::OutsideFolders), "{op}: hidden");
            assert_eq!(start(&on, op, "/Users/ana/Library/x", true), Err(Code::OutsideFolders), "{op}: Library");
            assert_eq!(start(&on, op, "/etc/x", true), Err(Code::OutsideFolders), "{op}: outside the home folder");
            assert_eq!(start(&on, op, HOME, true), Err(Code::NotAllowed), "{op}: a program is never started in the home folder itself");
            assert_eq!(start(&on, op, "/Users/ana/Documents/app", false), Err(Code::NeedsPermission), "{op}: guarded, no Full Disk Access");
            assert_eq!(start(&on, op, "/Users/ana/Documents/app", true), Ok(Decision::Allow(Grant::Policy)), "{op}");
        }
        // A folder the person set apart inside it keeps its own setting, and work that outside content started is not let start anything.
        let apart = Policy { remote: true, folders: vec![folder("/Users/ana/Private", Verdict::Deny)], ..Policy::default() };
        assert_eq!(start(&apart, "code_run", "/Users/ana/Private/app", true), Err(Code::NotAllowed));
        let args = json!({"folder": "~/Developer/app", "text": "hi"});
        let facts = Facts { home: Some(String::from(HOME)), full_disk: true, paths: vec![String::from("/Users/ana/Developer/app")], ..Facts::default() };
        assert_eq!(decide(&on, &Call { op: "code_run", args: &args, origin: "outside" }, &facts), Err(Code::NotAllowed));
        // The other ops that work in a folder are not widened by it.
        let installer = json!({"path": "~/Downloads/tool.pkg"});
        assert_eq!(files_call(&on, "software_install_file", &installer, true, &["/Users/ana/Downloads/tool.pkg"]), Err(Code::OutsideFolders));
    }

    #[test]
    fn work_that_outside_content_started_reaches_only_what_the_person_chose() {
        let nothing = Policy::nothing_chosen();
        let read = json!({"path": "~/Documents/a.txt"});
        let facts = Facts { home: Some(String::from(HOME)), full_disk: true, paths: vec![String::from("/Users/ana/Documents/a.txt")], ..Facts::default() };
        // The person's own turn, task and routine reach the home folder; outside content, and an origin nobody knows (rule 30), do not.
        for origin in ["turn", "task", "routine"] {
            assert_eq!(decide(&nothing, &Call { op: "files_read", args: &read, origin }, &facts), Ok(Decision::Allow(Grant::Policy)), "{origin}");
        }
        for origin in ["outside", "somebody", ""] {
            assert_eq!(decide(&nothing, &Call { op: "files_read", args: &read, origin }, &facts), Err(Code::OutsideFolders), "{origin}");
            assert!(!reaches_facts(&nothing, &Call { op: "files_read", args: &read, origin }, &facts), "{origin}");
        }
        // What the person chose is still read from it: the Sylo folder.
        let chosen = Policy { folders: vec![folder(SYLO, Verdict::Allow)], ..Policy::default() };
        let sylo = json!({"path": "~/Sylo/a.txt"});
        let facts = Facts { paths: vec![format!("{SYLO}/a.txt")], ..facts };
        assert_eq!(decide(&chosen, &Call { op: "files_read", args: &sylo, origin: "outside" }, &facts), Ok(Decision::Allow(Grant::Policy)));
    }

    #[test]
    fn nothing_in_a_place_macos_guards_is_read_without_full_disk_access() {
        let policy = Policy {
            folders: vec![folder(SYLO, Verdict::Allow), folder("/Users/ana/Documents", Verdict::Allow), folder("/Volumes/Work", Verdict::Allow)],
            ..Policy::default()
        };
        let facts = |full_disk: bool, paths: &[&str]| Facts {
            home: Some(String::from(HOME)),
            full_disk,
            paths: paths.iter().map(|path| String::from(*path)).collect(),
            ..Facts::default()
        };
        for (op, args, path) in [
            ("files_read", json!({"path": "~/Documents/a.txt"}), "/Users/ana/Documents/a.txt"),
            ("files_read", json!({"path": "/Volumes/Work/a.txt"}), "/Volumes/Work/a.txt"),
            ("software_install_file", json!({"path": "~/Documents/tool.pkg"}), "/Users/ana/Documents/tool.pkg"),
        ] {
            let call = Call { op, args: &args, origin: "turn" };
            assert_eq!(decide(&policy, &call, &facts(false, &[path])), Err(Code::NeedsPermission), "{op} {path}");
            assert!(decide(&policy, &call, &facts(true, &[path])).is_ok(), "{op} {path} with Full Disk Access");
        }
        // The Sylo folder and any other ordinary folder are unaffected, and a guarded place in the home folder waits for Full Disk Access.
        let sylo = json!({"path": "~/Sylo/a.txt"});
        assert!(decide(&policy, &Call { op: "files_read", args: &sylo, origin: "turn" }, &facts(false, &["/Users/ana/Sylo/a.txt"])).is_ok());
        let downloads = json!({"path": "~/Downloads/a.txt"});
        assert_eq!(
            decide(&policy, &Call { op: "files_read", args: &downloads, origin: "turn" }, &facts(false, &["/Users/ana/Downloads/a.txt"])),
            Err(Code::NeedsPermission)
        );
    }

    #[test]
    fn any_installed_app_opens_and_a_protected_one_never() {
        let launch = json!({"app": "Figma"});
        let call = Call { op: "app_launch", args: &launch, origin: "turn" };
        let figma = |app: &str| Facts { app: Some(String::from(app)), ..Facts::default() };
        let nothing = Policy::default();
        assert_eq!(decide(&nothing, &call, &figma("com.figma.Desktop")), Ok(Decision::Allow(Grant::Policy)), "an installed app opens with no setting");
        assert_eq!(decide(&nothing, &call, &Facts::default()), Err(Code::AppMissing), "an app that is not installed");
        assert_eq!(decide(&nothing, &call, &figma("com.apple.systempreferences")), Err(Code::ProtectedApp));
        assert_eq!(decide(&nothing, &Call { origin: "routine", ..call }, &figma("com.figma.Desktop")), Err(Code::NotAllowed), "unattended work opens nothing");
        let click = json!({"app": "Figma", "x": 1, "y": 2});
        assert_eq!(decide(&nothing, &Call { op: "click", args: &click, origin: "turn" }, &figma("com.figma.Desktop")), Ok(Decision::Allow(Grant::Policy)));
    }

    #[test]
    fn an_install_asks_whatever_is_set_and_offers_no_grant() {
        let policy = everything(Verdict::Allow);
        for (op, args) in [
            ("software_install", json!({"manager": "brew", "name": "ripgrep"})),
            ("software_install", json!({"manager": "npm", "name": "@openai/codex"})),
            ("software_install_file", json!({"path": "~/Sylo/tool.pkg"})),
        ] {
            let facts = Facts { home: Some(String::from(HOME)), full_disk: true, paths: vec![format!("{SYLO}/tool.pkg")], ..Facts::default() };
            let Ok(Decision::Ask { offer: None, .. }) = decide(&policy, &Call { op, args: &args, origin: "turn" }, &facts) else { panic!("{op} always asks") };
            let covered = Facts { grants: vec![TaskGrant { target: String::from(SYLO), class: OpClass::Change }], ..facts };
            assert!(
                matches!(decide(&policy, &Call { op, args: &args, origin: "turn" }, &covered), Ok(Decision::Ask { offer: None, .. })),
                "{op}: a task grant never covers an install"
            );
            assert_eq!(
                decide(&policy, &Call { op, args: &args, origin: "routine" }, &covered),
                Err(Code::NotAllowed),
                "{op}: unattended work installs nothing"
            );
        }
        let check = json!({"manager": "brew", "name": "ripgrep"});
        assert_eq!(decide(&policy, &Call { op: "software_check", args: &check, origin: "turn" }, &Facts::default()), Ok(Decision::Allow(Grant::Policy)));
        assert_eq!(decide(&policy, &Call { op: "software_check", args: &check, origin: "routine" }, &Facts::default()), Ok(Decision::Allow(Grant::Policy)));
    }

    #[test]
    fn a_files_bytes_call_asks_only_with_ask_and_names_the_file_beyond_any_setting_or_grant() {
        let args = json!({"path": "~/Documents/a.pdf", "part": 1});
        let with_ask = json!({"path": "~/Documents/a.pdf", "part": 1, "ask": true, "to": "example.com"});
        // No folder is chosen and nothing is set: the op has no setting, so it runs for work a person watches without `ask`, and for none else.
        for policy in [everything(Verdict::Deny), Policy::nothing_chosen()] {
            for origin in ["turn", "task"] {
                let decided = decide(&policy, &Call { op: "files_read_bytes", args: &args, origin }, &Facts::default());
                assert_eq!(decided, Ok(Decision::Allow(Grant::Policy)), "{origin}");
            }
            for origin in ["routine", "outside", "other", ""] {
                let decided = decide(&policy, &Call { op: "files_read_bytes", args: &args, origin }, &Facts::default());
                assert_eq!(decided, Err(Code::NotAllowed), "{origin:?}: unattended work hands out no file");
            }
        }
        let policy = everything(Verdict::Allow);
        let grants = vec![TaskGrant { target: String::from(SYLO), class: OpClass::See }];
        for origin in ["turn", "task"] {
            let facts = Facts { grants: grants.clone(), ..Facts::default() };
            let Ok(Decision::Ask { offer: None, raised: Some(Raised::Upload), names: Some(Names::Upload) }) =
                decide(&policy, &Call { op: "files_read_bytes", args: &with_ask, origin }, &facts)
            else {
                panic!("{origin}: `ask` asks, naming the file, offering no grant");
            };
        }
        for origin in ["routine", "outside", "unknown", ""] {
            assert_eq!(decide(&policy, &Call { op: "files_read_bytes", args: &with_ask, origin }, &Facts::default()), Err(Code::NotAllowed), "{origin:?}");
        }
        let cooling = Facts { ask_cooldown: true, ..Facts::default() };
        assert_eq!(decide(&policy, &Call { op: "files_read_bytes", args: &with_ask, origin: "turn" }, &cooling), Err(Code::AskCooldown));
        // Without `ask` a cooldown is no bar, and with `ask` at a later part the call does not check.
        assert_eq!(decide(&policy, &Call { op: "files_read_bytes", args: &args, origin: "turn" }, &cooling), Ok(Decision::Allow(Grant::Policy)));
        let later = json!({"path": "~/Documents/a.pdf", "part": 2, "ask": true});
        assert_eq!(decide(&policy, &Call { op: "files_read_bytes", args: &later, origin: "turn" }, &Facts::default()), Err(Code::InvalidArgs));
        let paused = Policy { paused: true, ..policy };
        assert_eq!(decide(&paused, &Call { op: "files_read_bytes", args: &args, origin: "turn" }, &Facts::default()), Err(Code::Paused));
    }

    // Everything allowed, so whatever asks below asks because of a floor.
    fn floors_decide(op: &str, args: &Value, facts: Facts) -> Result<Decision, Code> {
        decide(&everything(Verdict::Allow), &Call { op, args, origin: "turn" }, &facts)
    }

    fn in_app(app: &str) -> Facts {
        Facts { app: Some(String::from(app)), ..Facts::default() }
    }

    fn asks(decided: Result<Decision, Code>) -> bool {
        matches!(decided, Ok(Decision::Ask { offer: None, raised: Some(_), .. }))
    }

    #[test]
    fn secure_field_refused() {
        let args = json!({"app": "TextEdit", "text": "hunter2"});
        assert_eq!(floors_decide("type", &args, Facts { secure_field: true, ..in_app("com.apple.TextEdit") }), Err(Code::SecureField));
        assert_eq!(floors_decide("type", &args, in_app("com.apple.TextEdit")), Ok(Decision::Allow(Grant::Policy)));
        // A password field is refused whatever else the settings say, a task grant included.
        let grants = vec![TaskGrant { target: String::from("com.apple.TextEdit"), class: OpClass::Change }];
        let facts = Facts { secure_field: true, grants, ..in_app("com.apple.TextEdit") };
        assert_eq!(decide(&everything(Verdict::Ask), &Call { op: "type", args: &args, origin: "task" }, &facts), Err(Code::SecureField));
    }

    #[test]
    fn typing_alone_never_asks_whatever_the_field_says() {
        let args = json!({"app": "Messages", "text": "On my way"});
        let field = Element { button: false, label: String::from("Send a message") };
        let facts = Facts { element: Some(field), ..in_app("com.apple.MobileSMS") };
        assert_eq!(floors_decide("type", &args, facts), Ok(Decision::Allow(Grant::Policy)));
    }

    // What the work read decides nothing about a key or a click: Return, Mail's send chord, a delete chord and a click the host can't resolve all run
    // where nothing else raises a floor; the keys the host refuses outright stay refused.
    #[test]
    fn commit_and_delete_keys_and_unresolved_clicks_run_in_any_app() {
        for app in ["com.apple.MobileSMS", "com.apple.mail", "com.tinyspeck.slackmacgap", "com.apple.TextEdit", "com.apple.Terminal"] {
            for keys in ["return", "enter", "cmd+return", "shift+cmd+d", "cmd+delete", "cmd+forward-delete", "ctrl+m", "ctrl+j"] {
                let args = json!({"app": "x", "keys": keys});
                assert_eq!(floors_decide("key", &args, Facts { text_field: true, ..in_app(app) }), Ok(Decision::Allow(Grant::Policy)), "{keys} in {app}");
            }
        }
        let point = json!({"app": "Safari", "x": 10, "y": 20});
        for app in ["com.apple.Safari", "com.google.Chrome", "com.apple.MobileSMS", "com.apple.Terminal"] {
            assert_eq!(floors_decide("click", &point, in_app(app)), Ok(Decision::Allow(Grant::Policy)), "{app}");
            let unlabelled = Facts { element: Some(Element { button: true, label: String::from(" ✓ ") }), ..in_app(app) };
            assert_eq!(floors_decide("click", &point, unlabelled), Ok(Decision::Allow(Grant::Policy)), "{app}");
        }
        let delete = Facts { element: Some(Element { button: false, label: String::from("Supprimer le compte") }), ..in_app("com.apple.TextEdit") };
        assert_eq!(floors_decide("click", &point, delete), Ok(Decision::Allow(Grant::Policy)), "a delete button");
        for keys in ["cmd+tab", "cmd+space", "ctrl+opt+cmd+.", "cmd+shift+3", "opt+cmd+escape"] {
            assert_eq!(floors_decide("key", &json!({"app": "TextEdit", "keys": keys}), in_app("com.apple.TextEdit")), Err(Code::NotAllowed), "{keys}");
        }
    }

    // The money rail: a payment asks with nothing read, and neither a Return nor a click gets round it. Other words of the old list do not.
    #[test]
    fn a_payment_always_asks_and_confirm_or_sign_never_do() {
        let point = json!({"app": "Safari", "ref": "e4"});
        for label in ["Pay now", "Place your order", "Book", "Checkout", "Réserver", "Jetzt kaufen"] {
            let element = Some(Element { button: true, label: String::from(label) });
            assert!(asks(floors_decide("click", &point, Facts { element: element.clone(), ..in_app("com.apple.Safari") })), "{label}");
            let key = json!({"app": "Safari", "keys": "return"});
            assert!(asks(floors_decide("key", &key, Facts { element, ..in_app("com.apple.TextEdit") })), "Return on {label}");
        }
        for label in ["Confirm", "Sign in", "Sign", "Continue"] {
            let element = Some(Element { button: true, label: String::from(label) });
            let plain = Facts { element, ..in_app("com.apple.Safari") };
            assert_eq!(floors_decide("click", &point, plain), Ok(Decision::Allow(Grant::Policy)), "{label}");
        }
    }

    #[test]
    fn opening_a_page_asks_nothing_whatever_was_read() {
        let page = json!({"url": "https://example.com/"});
        assert_eq!(floors_decide("open", &page, in_app("com.apple.Safari")), Ok(Decision::Allow(Grant::Policy)));
        assert_eq!(floors_decide("tabs_open", &page, in_app("com.apple.Safari")), Ok(Decision::Allow(Grant::Policy)));
    }

    #[test]
    fn a_browser_the_call_names_is_the_one_checked() {
        let args = json!({"browser": "chrome"});
        assert_eq!(floors_decide("tabs_list", &args, in_app("com.apple.Safari")), Err(Code::AppMissing));
        assert_eq!(floors_decide("tabs_list", &args, in_app("com.google.Chrome")), Ok(Decision::Allow(Grant::Policy)));
        assert_eq!(floors_decide("tabs_list", &json!({"browser": "safari"}), in_app("com.apple.Safari")), Ok(Decision::Allow(Grant::Policy)));
        assert_eq!(floors_decide("tabs_list", &json!({}), in_app("com.apple.Safari")), Ok(Decision::Allow(Grant::Policy)));
    }

    #[test]
    fn a_fixed_app_or_browser_that_resolved_elsewhere_is_missing() {
        let policy = everything(Verdict::Allow);
        let args = json!({"query": "x", "limit": 5});
        let elsewhere = Facts { app: Some(String::from("com.apple.TextEdit")), ..Facts::default() };
        assert_eq!(decide(&policy, &Call { op: "notes_search", args: &args, origin: "turn" }, &elsewhere), Err(Code::AppMissing));
        let args = json!({"url": "https://example.com/"});
        assert_eq!(decide(&policy, &Call { op: "tabs_open", args: &args, origin: "turn" }, &elsewhere), Err(Code::AppMissing));
        assert_eq!(decide(&policy, &Call { op: "open", args: &args, origin: "turn" }, &elsewhere), Err(Code::AppMissing));
    }

    #[test]
    fn remote_is_written_only_when_on_and_read_back_either_way() {
        let mut policy = Policy { paused: false, remote: false, folders: vec![folder("/Users/ana/Projects", Verdict::Allow)] };
        let off = policy.to_json();
        assert!(off.get("remote").is_none(), "{off}");
        assert!(off["folders"][0].get("codingSessions").is_none(), "{off}");
        assert_eq!(Policy::from_json(&off), Some(policy.clone()));
        policy.remote = true;
        let on = policy.to_json();
        assert_eq!(on["remote"], json!(true));
        assert_eq!(Policy::from_json(&on), Some(policy));
        // Anything but a true member is not the setting: it is written only when on.
        for odd in [json!(false), json!("yes"), json!(1), json!(null)] {
            let mut broken = on.clone();
            broken["remote"] = odd;
            assert_eq!(Policy::from_json(&broken), None);
        }
    }

    #[test]
    fn a_folder_an_earlier_build_wrote_with_coding_sessions_on_reads_as_remote_on_and_is_written_without_it() {
        let mut old = Policy { paused: false, remote: false, folders: vec![folder("/Users/ana/Projects", Verdict::Allow)] }.to_json();
        old["folders"][0]["codingSessions"] = json!(true);
        let read = Policy::from_json(&old).expect("an earlier build's file reads");
        assert!(read.remote, "the person's yes to the folder is a yes to Remote on this computer");
        let again = read.to_json();
        assert_eq!(again["remote"], json!(true));
        assert!(again["folders"][0].get("codingSessions").is_none(), "{again}");
        // Nothing on, nothing migrated; and a member that is not `true` is still no setting.
        let mut none = old.clone();
        none["folders"][0].as_object_mut().expect("an object").remove("codingSessions");
        assert!(!Policy::from_json(&none).expect("reads").remote);
        old["folders"][0]["codingSessions"] = json!(false);
        assert_eq!(Policy::from_json(&old), None);
    }

    #[test]
    fn remote_is_on_only_for_a_verified_grant_that_says_on_and_a_computer_the_person_did_not_turn_off() {
        let on = RemoteGrant { on: true, seq: 3 };
        let off = RemoteGrant { on: false, seq: 4 };
        assert!(!remote_effective(None, false), "no grant, no Remote");
        assert!(!remote_effective(None, true));
        assert!(!remote_effective(Some(&on), true), "the person's own Off on this computer wins");
        assert!(remote_effective(Some(&on), false));
        assert!(!remote_effective(Some(&off), false), "a grant that says off is off");
        assert!(!remote_effective(Some(&off), true));
    }

    #[test]
    fn with_no_grant_no_session_root_is_looked_in_and_with_one_the_home_folder_and_private_tmp_are() {
        let remote = |grant: Option<&RemoteGrant>, local_off| Policy { remote: remote_effective(grant, local_off), ..Policy::default() };
        assert!(session_roots(&remote(None, false), HOME).is_empty());
        assert!(session_roots(&remote(Some(&RemoteGrant { on: true, seq: 1 }), true), HOME).is_empty());
        assert!(session_roots(&remote(Some(&RemoteGrant { on: false, seq: 2 }), false), HOME).is_empty());
        assert_eq!(session_roots(&remote(Some(&RemoteGrant { on: true, seq: 1 }), false), HOME), [String::from(HOME), String::from("/private/tmp")]);
        let reach = |policy: &Policy| reaches_sessions(policy, HOME, "/Users/ana/Developer/x", OpClass::See, |verdict| verdict == Verdict::Allow);
        assert!(!reach(&remote(None, false)));
        assert!(reach(&remote(Some(&RemoteGrant { on: true, seq: 1 }), false)));
    }

    #[test]
    fn turning_remote_on_loosens_and_turning_it_off_does_not() {
        let before = Policy { paused: false, remote: false, folders: vec![folder("/Users/ana/Projects", Verdict::Ask)] };
        assert!(is_loosening(&before, &Change::SetRemote(true)));
        let after = apply(&before, &[Change::SetRemote(true)]).expect("on");
        assert!(after.remote);
        assert!(loosens(&before, &after) && !loosens(&after, &before));
        assert!(!is_loosening(&after, &Change::SetRemote(false)));
        assert!(!apply(&after, &[Change::SetRemote(false)]).expect("off").remote);
        // Turning it on while it is on changes nothing.
        assert!(!is_loosening(&after, &Change::SetRemote(true)));
    }

    #[test]
    fn sessions_are_reached_everywhere_in_the_home_folder_once_remote_is_on_but_not_where_the_rules_protect() {
        let on = Policy { remote: true, ..Policy::default() };
        let reach = |policy: &Policy, folder: &str| reaches_sessions(policy, HOME, folder, OpClass::See, |verdict| verdict == Verdict::Allow);
        assert!(!reach(&Policy::default(), "/Users/ana/Developer/x"), "off reaches nothing");
        assert!(!reach(&Policy::default(), "/private/tmp/x"));
        for yes in ["/Users/ana/Developer/x", "/Users/ana/Documents/x", "/Users/ana/Sylo", "/private/tmp/x", "/private/tmp/a/b"] {
            assert!(reach(&on, yes), "{yes}");
        }
        for no in [
            "/Users/ana/.ssh",
            "/Users/ana/Developer/.git/x",
            "/Users/ana/Library/x",
            "/private/tmp",
            "/private/tmp/.hidden/x",
            "/private/tmp/../etc",
            "/private/tmpx/y",
            "/etc",
            "/",
            "/Users",
            "/Volumes",
            "/Volumes/Disk",
            "/Volumes/Disk/x",
        ] {
            assert!(!reach(&on, no), "{no}");
        }
        // The home folder itself is reached for a look, never to change.
        assert!(reach(&on, "/Users/ana"));
        assert!(!reach(&Policy::default(), "/Users/ana"));
        assert!(!reaches_sessions(&on, HOME, "/Users/ana", OpClass::Change, |verdict| verdict != Verdict::Deny));
    }

    #[test]
    fn the_persons_own_session_is_reached_wherever_it_works_and_the_models_ops_are_not() {
        let on = Policy { remote: true, ..Policy::default() };
        let reach = |own: bool, policy: &Policy, folder: &str| reaches_session(own, policy, HOME, folder, OpClass::Change, |verdict| verdict != Verdict::Deny);
        for folder in ["/Users/ana/.sylo3-development/bridge/Auto", "/Users/ana/x/.worktrees/y", "/opt/x", "/Volumes/Disk/x"] {
            assert!(reach(true, &on, folder), "{folder}");
            assert!(!reach(false, &on, folder), "{folder}: not the person's own act");
            assert!(!reach(true, &Policy::default(), folder), "{folder}: Remote off");
        }
        for folder in ["/Users/ana/Library/x", "/", "/Users", "/Volumes", "/Users/ana/x/../y"] {
            assert!(!reach(true, &on, folder), "{folder}");
        }
        let denied = Policy { remote: true, folders: vec![folder("/Users/ana/.private", Verdict::Deny)], ..Policy::default() };
        assert!(!reach(true, &denied, "/Users/ana/.private/x"), "a folder the person set to Deny stays out");
    }

    #[test]
    fn a_folder_inside_a_chosen_one_is_held_to_the_chosen_folders_setting_for_the_class() {
        let outer = folder("/Users/ana/Projects", Verdict::Allow);
        let denied = FolderSetting { see: Verdict::Deny, change: Verdict::Deny, ..folder("/Users/ana/Projects/secret", Verdict::Allow) };
        let policy = Policy { remote: true, folders: vec![outer.clone(), denied], ..Policy::default() };
        let reach = |policy: &Policy, folder: &str, class: OpClass, deny_only: bool| {
            reaches_sessions(policy, HOME, folder, class, |verdict| if deny_only { verdict != Verdict::Deny } else { verdict == Verdict::Allow })
        };
        assert!(reach(&policy, "/Users/ana/Projects/other", OpClass::See, false));
        assert!(!reach(&policy, "/Users/ana/Projects/secret/src", OpClass::See, false), "the innermost chosen folder decides");
        assert!(!reach(&policy, "/Users/ana/Projects/secret", OpClass::Change, true));
        assert!(reach(&policy, "/Users/ana/Elsewhere", OpClass::See, false), "a folder no chosen folder holds is reached once Remote is on");
        // A folder that allows less than the op needs is not reached, and the caller says what it accepts.
        let asks = Policy { folders: vec![FolderSetting { see: Verdict::Ask, ..outer }], ..policy };
        assert!(!reach(&asks, "/Users/ana/Projects/other", OpClass::See, false));
        assert!(reach(&asks, "/Users/ana/Projects/other", OpClass::See, true));
    }

    #[test]
    fn a_vault_starts_where_the_person_may_add_to_it_without_asking_and_choosing_one_is_a_loosening() {
        let root = "/Users/ana/Notes";
        let vault = FolderSetting::vault(root);
        assert_eq!((vault.see, vault.change, vault.delete, vault.sylo), (Verdict::Allow, Verdict::Allow, Verdict::Allow, false));
        assert!(vault.is_vault_shaped() && !FolderSetting::sylo_folder(root).is_vault_shaped());
        assert!(!FolderSetting { change: Verdict::Ask, ..vault.clone() }.is_vault_shaped(), "a folder the person set tighter is not shaped as a vault");
        let chosen = apply(&Policy::default(), &[Change::ChooseVault(String::from(root))]).expect("a vault");
        assert_eq!(chosen.folders, std::slice::from_ref(&vault));
        assert!(chosen.is_valid());
        // Picking a folder already chosen changes nothing of how it is set.
        let before = Policy { folders: vec![FolderSetting::added(root)], ..Policy::default() };
        assert_eq!(apply(&before, &[Change::ChooseVault(String::from(root))]).expect("kept").folders, [FolderSetting::added(root)]);
        // Choosing it is still a choice that waits for the person's own act, and Ask or Deny afterwards is theirs to set.
        assert!(is_loosening(&Policy::default(), &Change::ChooseVault(String::from(root))));
        assert!(!is_loosening(&chosen, &Change::SetFolder { root: String::from(root), class: OpClass::Change, verdict: Verdict::Ask }));
    }

    #[test]
    fn a_path_is_seen_only_in_a_folder_that_lets_the_work_see_it() {
        let policy = Policy {
            remote: false,
            paused: false,
            folders: vec![folder(SYLO, Verdict::Allow), folder("/Users/ana/Documents/Private", Verdict::Deny), folder("/Users/ana/Work", Verdict::Ask)],
        };
        // The home folder is reached to look at, and the innermost folder that holds a path sets it.
        assert!(sees_path(&policy, "/Users/ana/report.pdf", HOME));
        assert!(sees_path(&policy, "/Users/ana/Documents/lease.pdf", HOME));
        assert!(sees_path(&policy, "/Users/ana/Sylo/a.txt", HOME));
        assert!(!sees_path(&policy, "/Users/ana/Documents/Private/tax.pdf", HOME), "see Deny");
        assert!(!sees_path(&policy, "/Users/ana/Documents/Private/2025/tax.pdf", HOME), "see Deny, deeper");
        assert!(!sees_path(&policy, "/Users/ana/Work/plan.pdf", HOME), "see Ask: no card can follow");
        // A hidden place, the Library, a place outside the home folder and a path that is not canonical are never seen.
        assert!(!sees_path(&policy, "/Users/ana/.ssh/id_ed25519", HOME));
        assert!(!sees_path(&policy, "/Users/ana/Library/Keychains/login.keychain-db", HOME));
        assert!(!sees_path(&policy, "/Volumes/Backup/a.pdf", HOME), "outside every folder");
        assert!(!sees_path(&policy, "/Users/ana/Documents/../Documents/Private/tax.pdf", HOME));
        // A folder the person chose inside a Denied one is its own, and the home folder they chose themselves keeps its own setting.
        let nested = Policy {
            remote: false,
            paused: false,
            folders: vec![folder("/Users/ana/Documents", Verdict::Deny), folder("/Users/ana/Documents/Open", Verdict::Allow)],
        };
        assert!(sees_path(&nested, "/Users/ana/Documents/Open/a.pdf", HOME));
        assert!(!sees_path(&nested, "/Users/ana/Documents/a.pdf", HOME));
        let chosen = Policy { remote: false, paused: false, folders: vec![folder(HOME, Verdict::Deny)] };
        assert!(!sees_path(&chosen, "/Users/ana/report.pdf", HOME));
    }
    // Whether the rules let a program read `path`: the last rule that covers it decides, and none covering it lets it through.
    fn program_reads_path(policy: &Policy, path: &str, full_disk: bool) -> bool {
        program_reads(policy, HOME, full_disk).iter().rev().find(|rule| rule.covers(path)).is_none_or(|rule| rule.allow)
    }

    const VAULTS: &str = "/Users/ana/Library/Mobile Documents/iCloud~md~obsidian/Documents";

    // The places the comparison below looks at, in the home folder, on other disks and in the vaults of Obsidian's iCloud container.
    fn places() -> Vec<String> {
        let mut places: Vec<String> = Vec::new();
        for base in [
            "",
            "/Desktop",
            "/Documents",
            "/Documents/Private",
            "/Documents/Private/2025",
            "/Documents/Open",
            "/Documents/Open/Inner",
            "/Downloads",
            "/Work",
            "/Work/Plan",
            "/Sylo",
            "/Projects",
            "/Projects/app",
            "/Library",
            "/Library/Keychains",
            "/Library/Preferences",
            "/Library/Containers/com.x",
            "/Library/Mobile Documents/com~apple~CloudDocs",
            "/.ssh",
            "/.config/sylo",
            "/Documents/.git",
            "/Projects/app/.git/config",
            "/Pictures",
            "/Movies/clips",
            "/Music",
            "/Library/Mobile Documents/iCloud~md~obsidian/Documents/Notes",
            "/Library/Mobile Documents/iCloud~md~obsidian/Documents/Notes/.obsidian",
            "/Library/Mobile Documents/iCloud~md~obsidian/Documents/Private",
            "/Library/Mobile Documents/iCloud~md~obsidian/Documents/Notes/a.md",
            "/Library/Mobile Documents/iCloud~md~obsidian/Documents/Notes/sub/b.md",
            "/Library/Mobile Documents/iCloud~com~other/Documents/x",
        ] {
            for leaf in ["", "/a.pdf", "/.hidden", "/deep/b.txt"] {
                places.push(format!("{HOME}{base}{leaf}"));
            }
        }
        for base in [
            "/Volumes/Backup",
            "/Volumes/Backup/Photos",
            "/Volumes/Backup/Photos/a.jpg",
            "/Volumes/Backup/.Trashes",
            "/Volumes/Other/a.txt",
            "/Volumes/Backup/Locked/a.txt",
        ] {
            places.push(String::from(base));
        }
        places
    }

    fn policies() -> Vec<Policy> {
        let some = |folders: Vec<FolderSetting>| Policy { remote: false, paused: false, folders };
        vec![
            Policy::default(),
            some(vec![folder(SYLO, Verdict::Allow)]),
            some(vec![folder(SYLO, Verdict::Allow), folder("/Users/ana/Documents/Private", Verdict::Deny), folder("/Users/ana/Work", Verdict::Ask)]),
            some(vec![folder("/Users/ana/Documents", Verdict::Deny), folder("/Users/ana/Documents/Open", Verdict::Allow)]),
            some(vec![folder(HOME, Verdict::Deny), folder("/Users/ana/Projects", Verdict::Allow)]),
            some(vec![folder(HOME, Verdict::Allow), folder("/Users/ana/Documents/Private", Verdict::Deny)]),
            some(vec![folder(VAULTS, Verdict::Allow), folder(&format!("{VAULTS}/Private"), Verdict::Deny)]),
            some(vec![folder(&format!("{VAULTS}/Notes"), Verdict::Allow), folder(&format!("{VAULTS}/Private"), Verdict::Ask)]),
            some(vec![folder("/Users/ana/Library", Verdict::Allow), folder("/Users/ana/Library/Mobile Documents", Verdict::Deny)]),
            some(vec![folder("/Users/ana/Library", Verdict::Deny), folder(&format!("{VAULTS}/Notes"), Verdict::Allow)]),
            some(vec![folder("/Volumes/Backup", Verdict::Allow), folder("/Volumes/Backup/Locked", Verdict::Deny), folder("/Users/ana/Work", Verdict::Deny)]),
            some(vec![folder("/Volumes", Verdict::Deny), folder("/Volumes/Backup/Photos", Verdict::Allow)]),
            some(vec![
                folder("/Users/ana/Projects/app", Verdict::Deny),
                folder("/Users/ana/Projects/app/.git", Verdict::Allow),
                folder("/Users/ana/Projects", Verdict::Allow),
            ]),
        ]
    }

    #[test]
    fn a_program_reads_what_the_files_ops_see_in_the_home_folder_and_on_other_disks() {
        for (number, policy) in policies().iter().enumerate() {
            for full_disk in [true, false] {
                for path in places() {
                    // The folder of the vaults is the one place the two differ: the files ops see a vault and never the folder it is in, and a program
                    // that lists the folder sees the names of the vaults.
                    if path == VAULTS {
                        continue;
                    }
                    let seen = sees_path(policy, &path, HOME) && (full_disk || !crate::paths::guarded_by_macos(&path, HOME));
                    assert_eq!(program_reads_path(policy, &path, full_disk), seen, "policy {number}, Full Disk Access {full_disk}, {path}");
                }
            }
        }
    }

    #[test]
    fn a_program_still_reads_the_systems_files_and_not_a_folder_set_to_see_deny_anywhere() {
        let policy = Policy { remote: false, paused: false, folders: vec![folder("/opt/private", Verdict::Deny), folder("/opt/open", Verdict::Allow)] };
        for path in [
            "/usr/bin/ls",
            "/System/Library/CoreServices/SystemVersion.plist",
            "/private/var/folders/x/T/sylo-look-1/a",
            "/opt/open/a.txt",
            "/etc/hosts",
            "/dev/null",
        ] {
            assert!(program_reads_path(&policy, path, false), "{path}");
        }
        for path in ["/opt/private", "/opt/private/a.txt", "/opt/private/deep/b.txt"] {
            assert!(!program_reads_path(&policy, path, true), "{path}");
        }
    }

    #[test]
    fn a_program_reads_nothing_in_the_folder_the_accounts_share_even_in_a_folder_the_person_chose_there() {
        // Outside the home folder and `/Volumes`, so the files ops refuse it: no folder set there is a way in.
        let policy = Policy { remote: false, paused: false, folders: vec![folder("/Users/Shared/Team", Verdict::Allow), folder(SYLO, Verdict::Allow)] };
        for path in ["/Users/Shared", "/Users/Shared/a.txt", "/Users/Shared/Team/a.txt", "/Users/Shared/Adobe/deep/b.txt"] {
            assert!(!sees_path(&policy, path, HOME), "{path}");
            assert!(!program_reads_path(&policy, path, true), "{path}");
        }
        // The next folder over, and a name that only starts the same, are not it.
        for path in ["/Users/Shared2/a.txt", "/Users/ana/Sylo/a.txt", "/Users/Sharedx"] {
            assert!(program_reads_path(&policy, path, true), "{path}");
        }
    }

    #[test]
    fn a_program_reads_nothing_in_the_places_rule_23_protects_in_a_folder_the_person_chose() {
        let policy = Policy { remote: false, paused: false, folders: vec![folder(HOME, Verdict::Allow), folder("/Users/ana/Projects", Verdict::Allow)] };
        for path in [
            "/Users/ana/.ssh/id_ed25519",
            "/Users/ana/.aws/credentials",
            "/Users/ana/Projects/app/.env",
            "/Users/ana/Projects/.git/config",
            "/Users/ana/Library/Keychains/login.keychain-db",
            "/Users/ana/Library/Cookies/Cookies.binarycookies",
            "/Users/ana/Library/Application Support/Google/Chrome/Default/Cookies",
            "/Users/ana/Library/Messages/chat.db",
        ] {
            assert!(!program_reads_path(&policy, path, true), "{path}");
        }
        for path in ["/Users/ana/report.pdf", "/Users/ana/Projects/app/src/main.rs", "/Users/ana/Documents/lease.pdf"] {
            assert!(program_reads_path(&policy, path, true), "{path}");
        }
    }

    #[test]
    fn without_full_disk_access_a_program_reads_nothing_macos_guards() {
        let policy = Policy::default();
        for path in [
            "/Users/ana/Downloads/a.pdf",
            "/Users/ana/Desktop",
            "/Users/ana/Documents/lease.pdf",
            "/Users/ana/Pictures/a.jpg",
            "/Users/ana/Movies",
            "/Users/ana/Music/a.mp3",
        ] {
            assert!(!program_reads_path(&policy, path, false), "{path}");
            assert!(program_reads_path(&policy, path, true), "{path}");
        }
        assert!(program_reads_path(&policy, "/Users/ana/Sylo/a.txt", false));
    }

    // Change `host-channel-origin`: a message from Slack is the person's coding sessions at reduced authority, and only while this Mac's own switch is on.
    mod channel {
        use super::*;

        fn decide_channel(on: bool, verdict: Verdict, name: &str, args: &Value) -> Result<Decision, Code> {
            let op = OPS.iter().find(|op| op.name == name).expect("the op");
            let facts = Facts { slack_code: on, paths: vec![String::from("/Users/ana/Sylo")], home: Some(String::from(HOME)), ..Facts::default() };
            decide(&everything(verdict), &call(op, args, "channel"), &facts)
        }

        fn start() -> Value {
            json!({"folder": "/Users/ana/Sylo", "text": "run the tests"})
        }

        #[test]
        fn the_origin_is_known_and_unattended_and_an_unknown_one_is_still_outside() {
            assert_eq!(Origin::from_name("channel"), Origin::Channel);
            assert!(Origin::Channel.unattended() && Origin::Channel.ask_allowance_ms() == 0);
            assert_eq!(Origin::from_name("slack"), Origin::Outside);
        }

        #[test]
        fn a_channel_start_runs_only_with_the_switch_on_and_the_folder_allowed() {
            assert_eq!(decide_channel(false, Verdict::Allow, "code_run", &start()), Err(Code::NotAllowed), "off by default");
            assert!(matches!(decide_channel(true, Verdict::Allow, "code_run", &start()), Ok(Decision::Allow(_))));
            assert_eq!(decide_channel(true, Verdict::Deny, "code_run", &start()), Err(Code::NotAllowed), "a folder set to Deny");
            assert_eq!(decide_channel(true, Verdict::Ask, "code_run", &start()), Err(Code::NotAllowed), "nobody is at this Mac to answer an Ask");
            let turn = OPS.iter().find(|op| op.name == "code_run").expect("the op");
            let facts = Facts { slack_code: false, paths: vec![String::from("/Users/ana/Sylo")], home: Some(String::from(HOME)), ..Facts::default() };
            assert!(decide(&everything(Verdict::Allow), &call(turn, &start(), "turn"), &facts).is_ok(), "the switch is for the channel's calls alone");
            assert!(!reaches_facts(&everything(Verdict::Allow), &call(turn, &start(), "channel"), &facts), "nothing is read inside the Mac for a refused call");
        }

        #[test]
        fn nothing_in_the_arguments_widens_what_a_channel_call_may_do() {
            for extra in [
                json!({"mode": "bypassPermissions"}),
                json!({"program": "codex"}),
                json!({"resume": "1d3c0a52-7d2c-4a41-9a39-0d5a6f1f0c11"}),
                json!({"session": "1d3c0a52-7d2c-4a41-9a39-0d5a6f1f0c11"}),
                json!({"attached": "a1", "key": "abcdefgh12"}),
                json!({"session": "1d3c0a52-7d2c-4a41-9a39-0d5a6f1f0c11", "words-key": "abcdefgh12"}),
            ] {
                let mut args = start();
                args.as_object_mut().expect("an object").extend(extra.as_object().expect("an object").clone());
                assert_eq!(decide_channel(true, Verdict::Allow, "code_run", &args), Err(Code::NotAllowed), "{extra}");
            }
            let mut claude = start();
            claude["program"] = json!("claude");
            assert!(decide_channel(true, Verdict::Allow, "code_run", &claude).is_ok());
            let send = |extra: Value| {
                let mut args = json!({"run": "r0000000000000009", "folder": "/Users/ana/Sylo", "text": "go on"});
                args.as_object_mut().expect("an object").extend(extra.as_object().expect("an object").clone());
                decide_channel(true, Verdict::Allow, "code_send", &args)
            };
            assert!(send(json!({})).is_ok());
            for op in ["code_session_send", "code_session_read"] {
                let args = json!({"session": "1d3c0a52-7d2c-4a41-9a39-0d5a6f1f0c11", "folder": "/Users/ana/Sylo", "text": "go on"});
                assert!(decide_channel(true, Verdict::Allow, op, &args).is_err(), "{op}: the person's own sessions are not Slack's");
                if op == "code_session_send" {
                    assert_eq!(decide_channel(true, Verdict::Allow, op, &args), Err(Code::NotAllowed));
                }
            }
            assert!(send(json!({"asked": true})).is_err(), "the person's own asked words are the turn's alone");
            assert!(send(json!({"attached": "a1", "key": "abcdefgh12"})).is_err());
        }

        #[test]
        fn a_channel_call_reaches_the_coding_ops_of_the_relay_and_no_other_op_even_with_the_switch_on() {
            let mut reached = Vec::new();
            for op in OPS.iter() {
                let args = sample_args(op.name);
                let facts = Facts { slack_code: true, ..facts_for(op, &args) };
                if decide(&everything(Verdict::Allow), &call(op, &args, "channel"), &facts).is_ok() {
                    reached.push(op.name);
                }
            }
            assert!(reached.iter().all(|name| crate::policy::CHANNEL_OPS.contains(name)), "{reached:?}");
            for name in [
                "code_exec",
                "code_session_type",
                "code_start",
                "code_attach",
                "code_answer",
                "code_sessions",
                "code_setup",
                "files_write",
                "files_trash",
                "click",
                "type",
            ] {
                assert!(!reached.contains(&name), "{name}");
            }
        }
    }
}
