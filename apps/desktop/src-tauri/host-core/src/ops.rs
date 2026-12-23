//! The ops of the device-host spec (rules 5 to 8 and 37): what your Sylo may ask this device to run, the arguments each takes, its class,
//! floor, lock behaviour and base budget, and the summary the Ask shows. `@sylo/protocol/host/ops` holds the same table in TypeScript, and
//! both pass the spec's vectors; this side checks every call again and relies on nothing your Sylo checked.

use serde_json::{Map, Value};

use super::keys;
use Floor as F;
use Locked as L;
use OpClass as C;

/// What an op does to the person's things: nothing, something they can undo, something that reaches someone else, or something removed.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum OpClass {
    See,
    Change,
    Send,
    Delete,
}

impl OpClass {
    pub const ALL: [Self; 4] = [Self::See, Self::Change, Self::Send, Self::Delete];

    pub const fn name(self) -> &'static str {
        match self {
            Self::See => "see",
            Self::Change => "change",
            Self::Send => "send",
            Self::Delete => "delete",
        }
    }

    pub fn from_name(name: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|class| class.name() == name)
    }
}

/// The least strict verdict an op can get: no floor, always Ask, or Ask when facts read at the call say so (rule 26).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Floor {
    None,
    Ask,
    Dynamic,
}

impl Floor {
    pub const fn name(self) -> &'static str {
        match self {
            Self::None => "none",
            Self::Ask => "ask",
            Self::Dynamic => "dynamic",
        }
    }
}

/// Whether an op runs while the screen is locked (rule 10).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Locked {
    Works,
    Refused,
}

impl Locked {
    pub const fn name(self) -> &'static str {
        match self {
            Self::Works => "works",
            Self::Refused => "refused",
        }
    }
}

/// The crypto objects spec's action kind a summary maps onto.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ActionKind {
    Send,
    Event,
    Delete,
}

impl ActionKind {
    pub const fn name(self) -> &'static str {
        match self {
            Self::Send => "send",
            Self::Event => "event",
            Self::Delete => "delete",
        }
    }
}

/// What started the work a call belongs to. An origin this host doesn't know counts as `Outside`, the most restricted (rule 30).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Origin {
    Turn,
    Task,
    Routine,
    Outside,
    /// A message the person sent from Slack (change `host-channel-origin`): their own words at reduced authority. Nobody is at this Mac to answer an Ask,
    /// so it is unattended, and it runs only the few coding ops of `policy::channel_op`, and only while this Mac's own Slack switch is on.
    Channel,
}

impl Origin {
    pub fn from_name(name: &str) -> Self {
        match name {
            "turn" => Self::Turn,
            "task" => Self::Task,
            "routine" => Self::Routine,
            "channel" => Self::Channel,
            _ => Self::Outside,
        }
    }

    /// Nobody is there to answer an Ask, so the work may only see, and only where no Ask is needed.
    pub const fn unattended(self) -> bool {
        matches!(self, Self::Routine | Self::Outside | Self::Channel)
    }

    /// How long an Ask may wait, on top of the op's base budget (rule 11).
    pub const fn ask_allowance_ms(self) -> u64 {
        match self {
            Self::Turn => 120_000,
            Self::Task => 600_000,
            Self::Routine | Self::Outside | Self::Channel => 0,
        }
    }
}

/// Every code a host answers with (rule 41), in the order the pipeline reports them.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Code {
    Unsupported,
    InvalidArgs,
    Paused,
    Budget,
    NotAllowed,
    AppMissing,
    ProtectedApp,
    Locked,
    OutsideFolders,
    SecureField,
    RateLimited,
    /// A call the outside-content rail stops (rule 26): nothing ran, and the person's next message in the chat is what lets it run.
    Held,
    AskCooldown,
    Declined,
    AskExpired,
    NeedsPermission,
    NotFound,
    StaleRef,
    LookFirst,
    TooLarge,
    Exists,
    PersonActive,
    Obscured,
    Cancelled,
    Failed,
    /// A prepare with no device to sign as (rules 93 and 96).
    CannotSign,
    /// A commit naming no approval the host holds (rule 95).
    NotPrepared,
    /// A commit of another call than the one signed (rule 95).
    Mismatch,
    /// With Remote on, a session or a folder a call names is in a place macOS guards and the host has no Full Disk Access (rule 62); `detail`
    /// names the place: `desktop`, `documents`, `downloads` or `icloud`.
    FolderAccess,
}

impl Code {
    pub const ALL: [Self; 29] = [
        Self::Unsupported,
        Self::InvalidArgs,
        Self::Paused,
        Self::Budget,
        Self::NotAllowed,
        Self::AppMissing,
        Self::ProtectedApp,
        Self::Locked,
        Self::OutsideFolders,
        Self::SecureField,
        Self::RateLimited,
        Self::AskCooldown,
        Self::Declined,
        Self::AskExpired,
        Self::NeedsPermission,
        Self::NotFound,
        Self::StaleRef,
        Self::LookFirst,
        Self::TooLarge,
        Self::Exists,
        Self::PersonActive,
        Self::Obscured,
        Self::Cancelled,
        Self::Failed,
        Self::CannotSign,
        Self::NotPrepared,
        Self::Mismatch,
        // Last, though step 9 reports it: a code's place here is what the host's log counts it by, which an older build already wrote.
        Self::Held,
        // After `Held` for the same reason: it came with Remote (rule 62), and the log counts by place.
        Self::FolderAccess,
    ];

    /// The code a result names, or `None` for a name this version doesn't define.
    pub fn from_name(name: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|code| code.name() == name)
    }

    pub const fn name(self) -> &'static str {
        match self {
            Self::Unsupported => "unsupported",
            Self::InvalidArgs => "invalid_args",
            Self::Paused => "paused",
            Self::Budget => "budget",
            Self::NotAllowed => "not_allowed",
            Self::AppMissing => "app_missing",
            Self::ProtectedApp => "protected_app",
            Self::Locked => "locked",
            Self::OutsideFolders => "outside_folders",
            Self::SecureField => "secure_field",
            Self::RateLimited => "rate_limited",
            Self::Held => "held",
            Self::AskCooldown => "ask_cooldown",
            Self::Declined => "declined",
            Self::AskExpired => "ask_expired",
            Self::NeedsPermission => "needs_permission",
            Self::NotFound => "not_found",
            Self::StaleRef => "stale_ref",
            Self::LookFirst => "look_first",
            Self::TooLarge => "too_large",
            Self::Exists => "exists",
            Self::PersonActive => "person_active",
            Self::Obscured => "obscured",
            Self::Cancelled => "cancelled",
            Self::Failed => "failed",
            Self::CannotSign => "cannot_sign",
            Self::NotPrepared => "not_prepared",
            Self::Mismatch => "mismatch",
            Self::FolderAccess => "folder_access",
        }
    }
}

/// What an op works in (rules 8 and 16): nothing, the app its `app` argument names, a fixed app, the browser, the app or (for a URL) the
/// browser, or the chosen folders its paths are in.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Target {
    None,
    AppArg,
    Fixed(&'static str),
    Browser,
    AppOrBrowser,
    Folders,
}

/// The browsers a URL may open in (rule 16).
pub const URL_BROWSERS: [&str; 2] = ["com.apple.Safari", "com.google.Chrome"];

/// The most code points all of a call's strings hold together, list items included.
pub const MAX_ARGS_TEXT: usize = 24_000;
const MAX_PATH: usize = 1024;
const MAX_URL: usize = 2048;
const MAX_ADDRESS: usize = 254;
const MAX_ADDRESSES: usize = 10;
// JavaScript's safe integers: the TypeScript side takes a JSON number as an integer exactly when it is one of these.
const MAX_SAFE_INTEGER: f64 = 9_007_199_254_740_991.0;

#[derive(Clone, Copy, Debug)]
enum Type {
    Line(usize),
    Text(usize),
    Integer(i64, i64),
    Flag,
    OneOf(&'static [&'static str]),
    Id,
    Ref,
    Addresses,
    Phone,
    Recipient,
    Path,
    /// A bare file name (rule 125): 1 to 255 bytes, no `/` or `\`, no control character, not `.` or `..`, and no first `.`.
    FileName,
    Url,
    Date,
    DateOrTime,
    LocalTime,
    Keys,
    MenuPath,
    /// A coding run the host started: `r` and 16 lowercase hexadecimal digits.
    Run,
    /// A coding agent's session id: a lowercase UUID.
    Session,
    /// A permission request the host named: 22 characters of base64url, the 16 random bytes of its id.
    Request,
    /// A model as a plain name (rule 67): a lowercase letter or digit, then up to 47 of those, `.`, `_` and `-`.
    ModelName,
    /// The key that makes a `code_run` retry safe (rule 73): 8 to 64 characters of `A` to `Z`, `a` to `z`, `0` to `9`, `-` and `_`.
    Key,
    /// A background task as the program names it (rules 45 and 63): a letter or digit, then up to 63 of those, `_` and `-`.
    Task,
    /// A picture or file the phone is handing over in parts: 1 to 64 characters of `A` to `Z`, `a` to `z`, `0` to `9`, `_` and `-`.
    Attach,
    /// One part of such a file: a non-empty base64url string without padding, at most 19000 characters (14250 bytes).
    Blob,
    /// As [`Type::Blob`], up to 87382 characters (65536 bytes): the data of a part of `code_session_attach`, which `Rule::Part` holds to its `each`.
    WideBlob,
    /// The attachments one `code_send` carries: 1 to 4 attach ids joined by `,`, none twice, no spaces, at most 259 characters.
    Attached,
}

#[derive(Debug)]
struct Arg {
    name: &'static str,
    ty: Type,
    required: bool,
}

const fn required(name: &'static str, ty: Type) -> Arg {
    Arg { name, ty, required: true }
}

const fn optional(name: &'static str, ty: Type) -> Arg {
    Arg { name, ty, required: false }
}

/// A rule across members (rule 7's last column).
#[derive(Clone, Copy, Debug)]
enum Rule {
    None,
    RefOrPoint,
    ExactlyOne(&'static str, &'static str),
    CalendarAdd,
    ChangesSomething,
    Differ(&'static str, &'static str),
    /// A package name for the manager the call names: its grammar differs by manager, and neither can name a path, a URL, a tap or a version.
    Package(&'static str, &'static str),
    /// The first member may be present only when the second is the given integer.
    OnlyAt(&'static str, &'static str, i64),
    /// A `code_run`: the mode that asks nothing is Claude Code's alone (`mode` `bypassPermissions` never with `program` `codex`), and `attached` needs
    /// the `key` the files were held for.
    Start,
    /// The first member may be present only with the second (`check` only with a `key`).
    Needs(&'static str, &'static str),
    /// A `code_session_type`: `check` only with a `key`; `allow` only with a `key` and `person`, and never with `check`, `attached`.
    Typed,
    /// When any of these members is present, the call holds that one and the op's one other required member, and nothing else but a `task` (which
    /// reads one task's lines and so never goes with `at`).
    Alone(&'static [&'static str]),
    /// A `code_session_attach`: one of `session` and `key`, and either a part (`kind`, `name`, `part`, `parts`, `total` and `data`) or `drop` alone.
    Part,
}

/// Where one summary field comes from (rule 37): the first of `from` the arguments hold, as a list of one when `list`, or a fixed value.
#[derive(Debug)]
enum Field {
    Arg { name: &'static str, from: &'static [&'static str], list: bool },
    Fixed { name: &'static str, value: &'static str },
}

/// The item an op's Ask names beside its summary (rule 37): the note or the event the call's `id` stands for, as the app itself has it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Names {
    Note,
    Event,
    /// The installer file a `software_install_file` call names, as the host read it from the disk.
    Installer,
    /// The file a `files_read_bytes` call with `ask` hands out, as the host resolved and opened it.
    Upload,
}

/// One op as the spec's tables give it.
#[derive(Debug)]
pub struct Op {
    pub name: &'static str,
    pub class: OpClass,
    pub floor: Floor,
    pub locked: Locked,
    /// The op's base budget: how long it may run, before any Ask allowance.
    pub budget_ms: u64,
    pub target: Target,
    args: &'static [Arg],
    rule: Rule,
    kind: Option<ActionKind>,
    /// Only for ops whose summary renames or wraps an argument; any other summary is the arguments, in table order.
    summary: Option<&'static [Field]>,
    /// What the op's Ask names, which the host reads before it asks: no Ask of such an op shows without it.
    pub names: Option<Names>,
    /// The op is the person's own word and no model's, a routine's or a companion's (the `personOnly` of the spec's op table): the host refuses it to any
    /// origin but `turn`, and your Sylo makes a call to it only for a frame the person sent from a full device (rule 114).
    pub person_only: bool,
}

impl Op {
    /// Whether the op, naming a `session`, reaches one that a run of this host writes as a session of the person's own: the person's typed words and the files that go with them
    /// (`person_only`), and the reads, renames and previews of a file or a folder that are theirs too. The one definition: the pipeline's facts (`call_paths`) and the executors both ask it, so no list of names of
    /// theirs can drift from it. The model's `code_session_send` and the rest never take a host's run for such a session.
    pub const fn reaches_own_runs(&self) -> bool {
        matches!(
            self.name.as_bytes(),
            b"code_session_type"
                | b"code_session_attach"
                | b"code_session_read"
                | b"code_session_name"
                | b"code_session_title"
                | b"code_file_read"
                | b"code_folder_list"
                | b"code_file_find"
        )
    }

    /// Whether the call is the person's own act on a session they name: the words they typed on a device (`person`, which your Sylo's own words never carry), the
    /// files that go with them, a rename, a move. It reaches the session in whatever folder it works (rule 62, change `host-every-session`): the person started
    /// it there. Every other call, the model's reads and sends among them, keeps to the folders rule 23 leaves open. The one definition: the facts, the policy
    /// and the executors all ask it.
    pub fn on_own_session(&self, args: &Map<String, Value>) -> bool {
        args.contains_key("session")
            && match self.name {
                "code_session_type" => args.get("person") == Some(&Value::Bool(true)),
                "code_session_attach" | "code_session_name" | "code_session_title" | "code_session_release" => true,
                _ => false,
            }
    }

    /// The names of the op's path arguments, in table order (rule 7): what a host resolves to canonical paths.
    pub fn path_args(&self) -> impl Iterator<Item = &'static str> {
        self.args.iter().filter(|arg| matches!(arg.ty, Type::Path)).map(|arg| arg.name)
    }

    /// Whether the op starts a program on the device. Its Ask is never covered by a grant for the rest of a task, and never offers one: the
    /// words it runs on are different each time, and a yes to a file change is not a yes to them (rule 47).
    pub const fn runs_program(&self) -> bool {
        matches!(
            self.name.as_bytes(),
            b"code_start"
                | b"code_run"
                | b"code_session_fork"
                | b"code_session_resume"
                | b"code_send"
                | b"code_session_send"
                | b"code_session_type"
                | b"code_exec"
        )
    }

    /// How many canonical paths the host reads for a call's `paths` fact (rule 36, step 7): its path arguments, except that `code_send`'s
    /// and `code_session_*`'s is the one folder the run or session works in, which the host read; `code_answer`'s is that folder for an
    /// `allow` and none for a `deny`; and `code_sessions` has one only when it names a `folder`.
    pub fn folder_paths(&self, args: &Map<String, Value>) -> usize {
        match self.name {
            "code_answer" => usize::from(args.get("answer").and_then(Value::as_str) == Some("allow")),
            "code_session_read" | "code_session_follow" | "code_session_picture" => 1,
            // A run's folder is the one it was started in, which the run's own record settles; only a session's is read against the settings.
            "code_file_read" | "code_folder_list" | "code_file_find" => usize::from(args.contains_key("session")),
            "code_sessions" | "code_search" => usize::from(args.contains_key("folder")),
            _ => self.path_args().count(),
        }
    }

    /// Whether the op installs software, which asks every time and whose Ask says so in its yes button (rules 50 and 53).
    pub const fn installs(&self) -> bool {
        matches!(self.name.as_bytes(), b"software_install" | b"software_install_file")
    }
}

const APP: Arg = required("app", Type::Line(64));
const QUERY: Arg = required("query", Type::Line(200));
const BROWSER: Arg = optional("browser", Type::OneOf(&["safari", "chrome"]));
const ID: Arg = required("id", Type::Id);
const MANAGER: Arg = required("manager", Type::OneOf(&["brew", "brew-cask", "npm"]));
const PACKAGE: Arg = required("name", Type::Line(130));
const MAIL: [Arg; 4] =
    [required("to", Type::Addresses), optional("cc", Type::Addresses), required("subject", Type::Line(200)), required("body", Type::Text(20_000))];
const NOTES: Target = Target::Fixed("com.apple.Notes");
const CALENDAR: Target = Target::Fixed("com.apple.iCal");
const MAIL_APP: Target = Target::Fixed("com.apple.mail");
const MESSAGES: Target = Target::Fixed("com.apple.MobileSMS");
const WHATSAPP: Target = Target::Fixed("net.whatsapp.WhatsApp");

const fn op(name: &'static str, class: OpClass, floor: Floor, locked: Locked, budget_ms: u64, target: Target, args: &'static [Arg]) -> Op {
    Op { name, class, floor, locked, budget_ms, target, args, rule: Rule::None, kind: None, summary: None, names: None, person_only: false }
}

/// Marks `base` as the person's own word (the table's `personOnly`).
const fn person_only(base: Op) -> Op {
    Op { person_only: true, ..base }
}

const fn naming(base: Op, names: Names) -> Op {
    Op { names: Some(names), ..base }
}

const fn ruled(base: Op, rule: Rule) -> Op {
    Op { rule, ..base }
}

const fn summarized(base: Op, kind: ActionKind, summary: Option<&'static [Field]>) -> Op {
    Op { kind: Some(kind), summary, ..base }
}

const DELETE_NOTE: &[Field] = &[Field::Fixed { name: "what", value: "note" }, Field::Arg { name: "items", from: &["id"], list: true }];
const DELETE_EVENT: &[Field] = &[Field::Fixed { name: "what", value: "event" }, Field::Arg { name: "items", from: &["id"], list: true }];
const TRASH_FILE: &[Field] = &[Field::Fixed { name: "what", value: "file" }, Field::Arg { name: "items", from: &["path"], list: true }];
const CHANGE_EVENT: &[Field] = &[
    Field::Arg { name: "target", from: &["id"], list: false },
    Field::Arg { name: "title", from: &["title"], list: false },
    Field::Arg { name: "start", from: &["start"], list: false },
    Field::Arg { name: "minutes", from: &["minutes"], list: false },
    Field::Arg { name: "place", from: &["place"], list: false },
    Field::Arg { name: "note", from: &["note"], list: false },
];
const SEND_MAIL: &[Field] = &[
    Field::Arg { name: "to", from: &["to"], list: false },
    Field::Arg { name: "cc", from: &["cc"], list: false },
    Field::Arg { name: "subject", from: &["subject"], list: false },
    Field::Arg { name: "text", from: &["body"], list: false },
];
const SEND_MESSAGE: &[Field] = &[Field::Arg { name: "to", from: &["to"], list: true }, Field::Arg { name: "text", from: &["text"], list: false }];
const SEND_WHATSAPP: &[Field] = &[Field::Arg { name: "to", from: &["chat", "phone"], list: true }, Field::Arg { name: "text", from: &["text"], list: false }];

/// Every op of this version, in the spec's table order.
pub static OPS: [Op; 88] = [
    op("status", C::See, F::None, L::Works, 10_000, Target::None, &[]),
    op("look", C::See, F::None, L::Refused, 15_000, Target::AppArg, &[APP, optional("find", Type::Line(100)), optional("ocr", Type::Flag)]),
    ruled(
        op(
            "click",
            C::Change,
            F::Dynamic,
            L::Refused,
            15_000,
            Target::AppArg,
            &[
                APP,
                optional("ref", Type::Ref),
                optional("x", Type::Integer(0, 32_767)),
                optional("y", Type::Integer(0, 32_767)),
                optional("double", Type::Flag),
                optional("right", Type::Flag),
            ],
        ),
        Rule::RefOrPoint,
    ),
    op("type", C::Change, F::None, L::Refused, 15_000, Target::AppArg, &[APP, required("text", Type::Line(4000)), optional("ref", Type::Ref)]),
    op("key", C::Change, F::Dynamic, L::Refused, 10_000, Target::AppArg, &[APP, required("keys", Type::Keys), optional("times", Type::Integer(1, 20))]),
    op(
        "scroll",
        C::Change,
        F::None,
        L::Refused,
        10_000,
        Target::AppArg,
        &[APP, required("direction", Type::OneOf(&["up", "down", "left", "right"])), optional("amount", Type::Integer(1, 50)), optional("ref", Type::Ref)],
    ),
    ruled(
        op("open", C::Change, F::None, L::Refused, 15_000, Target::AppOrBrowser, &[optional("app", Type::Line(64)), optional("url", Type::Url)]),
        Rule::ExactlyOne("app", "url"),
    ),
    op("menu", C::Change, F::Dynamic, L::Refused, 10_000, Target::AppArg, &[APP, required("path", Type::MenuPath)]),
    op("notes_search", C::See, F::None, L::Works, 30_000, NOTES, &[QUERY, required("limit", Type::Integer(1, 50))]),
    op("notes_read", C::See, F::None, L::Works, 30_000, NOTES, &[ID]),
    op(
        "notes_add",
        C::Change,
        F::None,
        L::Works,
        30_000,
        NOTES,
        &[required("title", Type::Line(200)), required("text", Type::Text(20_000)), optional("folder", Type::Line(100))],
    ),
    naming(op("notes_append", C::Change, F::None, L::Works, 30_000, NOTES, &[ID, required("text", Type::Text(20_000))]), Names::Note),
    naming(summarized(op("notes_delete", C::Delete, F::Dynamic, L::Works, 30_000, NOTES, &[ID]), ActionKind::Delete, Some(DELETE_NOTE)), Names::Note),
    op(
        "calendar_list",
        C::See,
        F::None,
        L::Works,
        30_000,
        CALENDAR,
        &[required("from", Type::Date), required("days", Type::Integer(1, 31)), optional("calendar", Type::Line(100))],
    ),
    summarized(
        ruled(
            op(
                "calendar_add",
                C::Change,
                F::None,
                L::Works,
                30_000,
                CALENDAR,
                &[
                    required("title", Type::Line(200)),
                    required("start", Type::DateOrTime),
                    optional("minutes", Type::Integer(1, 10_080)),
                    optional("all-day", Type::Flag),
                    optional("place", Type::Line(200)),
                    optional("note", Type::Text(4000)),
                    optional("calendar", Type::Line(100)),
                ],
            ),
            Rule::CalendarAdd,
        ),
        ActionKind::Event,
        None,
    ),
    naming(
        summarized(
            ruled(
                op(
                    "calendar_change",
                    C::Change,
                    F::None,
                    L::Works,
                    30_000,
                    CALENDAR,
                    &[
                        ID,
                        optional("title", Type::Line(200)),
                        optional("start", Type::LocalTime),
                        optional("minutes", Type::Integer(1, 10_080)),
                        optional("place", Type::Line(200)),
                        optional("note", Type::Text(4000)),
                    ],
                ),
                Rule::ChangesSomething,
            ),
            ActionKind::Event,
            Some(CHANGE_EVENT),
        ),
        Names::Event,
    ),
    naming(summarized(op("calendar_delete", C::Delete, F::Dynamic, L::Works, 30_000, CALENDAR, &[ID]), ActionKind::Delete, Some(DELETE_EVENT)), Names::Event),
    op(
        "mail_search",
        C::See,
        F::None,
        L::Works,
        60_000,
        MAIL_APP,
        &[
            QUERY,
            required("mailbox", Type::OneOf(&["inbox", "sent", "drafts", "all"])),
            required("days", Type::Integer(1, 365)),
            required("limit", Type::Integer(1, 50)),
        ],
    ),
    op("mail_read", C::See, F::None, L::Works, 30_000, MAIL_APP, &[ID]),
    op("mail_draft", C::Change, F::None, L::Works, 30_000, MAIL_APP, &MAIL),
    summarized(op("mail_send", C::Send, F::Dynamic, L::Works, 30_000, MAIL_APP, &MAIL), ActionKind::Send, Some(SEND_MAIL)),
    op("messages_chats", C::See, F::None, L::Works, 30_000, MESSAGES, &[required("limit", Type::Integer(1, 50))]),
    op("messages_read", C::See, F::None, L::Works, 30_000, MESSAGES, &[required("chat", Type::Id), required("limit", Type::Integer(1, 100))]),
    op("messages_open", C::Change, F::None, L::Refused, 15_000, MESSAGES, &[required("chat", Type::Id)]),
    summarized(
        op("messages_send", C::Send, F::Dynamic, L::Works, 30_000, MESSAGES, &[required("to", Type::Recipient), required("text", Type::Text(4000))]),
        ActionKind::Send,
        Some(SEND_MESSAGE),
    ),
    op("contacts_find", C::See, F::None, L::Works, 20_000, Target::Fixed("com.apple.AddressBook"), &[required("name", Type::Line(100))]),
    op("contacts_export", C::See, F::None, L::Works, 60_000, Target::Fixed("com.apple.AddressBook"), &[]),
    ruled(
        op("whatsapp_open", C::Change, F::None, L::Refused, 20_000, WHATSAPP, &[optional("chat", Type::Line(100)), optional("phone", Type::Phone)]),
        Rule::ExactlyOne("chat", "phone"),
    ),
    summarized(
        ruled(
            op(
                "whatsapp_send",
                C::Send,
                F::Dynamic,
                L::Refused,
                30_000,
                WHATSAPP,
                &[optional("chat", Type::Line(100)), optional("phone", Type::Phone), required("text", Type::Text(4000))],
            ),
            Rule::ExactlyOne("chat", "phone"),
        ),
        ActionKind::Send,
        Some(SEND_WHATSAPP),
    ),
    op("files_list", C::See, F::None, L::Works, 10_000, Target::Folders, &[optional("folder", Type::Path), required("limit", Type::Integer(1, 200))]),
    op("files_find", C::See, F::None, L::Works, 20_000, Target::Folders, &[QUERY, optional("folder", Type::Path)]),
    op("files_read", C::See, F::None, L::Works, 20_000, Target::Folders, &[required("path", Type::Path)]),
    naming(
        ruled(
            op(
                "files_read_bytes",
                C::See,
                F::Dynamic,
                L::Works,
                20_000,
                Target::None,
                &[
                    required("path", Type::Path),
                    required("part", Type::Integer(1, 4710)),
                    optional("ask", Type::Flag),
                    optional("to", Type::Line(253)),
                    optional("folders", Type::Flag),
                ],
            ),
            Rule::OnlyAt("ask", "part", 1),
        ),
        Names::Upload,
    ),
    op(
        "files_write",
        C::Change,
        F::Dynamic,
        L::Works,
        15_000,
        Target::Folders,
        &[required("path", Type::Path), required("text", Type::Text(20_000)), optional("replace", Type::Flag)],
    ),
    ruled(
        op("files_move", C::Change, F::Dynamic, L::Works, 15_000, Target::Folders, &[required("from", Type::Path), required("to", Type::Path)]),
        Rule::Differ("from", "to"),
    ),
    op("files_folder", C::Change, F::None, L::Works, 10_000, Target::Folders, &[required("path", Type::Path)]),
    summarized(
        op("files_trash", C::Delete, F::Dynamic, L::Works, 15_000, Target::Folders, &[required("path", Type::Path)]),
        ActionKind::Delete,
        Some(TRASH_FILE),
    ),
    op("obsidian_vaults", C::See, F::None, L::Works, 10_000, Target::None, &[]),
    op(
        "obsidian_search",
        C::See,
        F::None,
        L::Works,
        30_000,
        Target::Folders,
        &[QUERY, required("folder", Type::Path), required("limit", Type::Integer(1, 50))],
    ),
    op("obsidian_read", C::See, F::None, L::Works, 20_000, Target::Folders, &[required("path", Type::Path)]),
    op(
        "obsidian_write",
        C::Change,
        F::None,
        L::Works,
        15_000,
        Target::Folders,
        &[required("path", Type::Path), required("text", Type::Text(20_000)), optional("append", Type::Flag)],
    ),
    op("tabs_list", C::See, F::None, L::Works, 15_000, Target::Browser, &[BROWSER]),
    op("tabs_read", C::See, F::None, L::Refused, 20_000, Target::Browser, &[optional("tab", Type::Id)]),
    op("tabs_open", C::Change, F::None, L::Works, 15_000, Target::Browser, &[required("url", Type::Url), BROWSER]),
    op("tabs_show", C::Change, F::None, L::Works, 10_000, Target::Browser, &[required("tab", Type::Id)]),
    op("tabs_close", C::Change, F::None, L::Works, 10_000, Target::Browser, &[required("tab", Type::Id)]),
    op("code_status", C::See, F::None, L::Works, 20_000, Target::None, &[]),
    op(
        "code_start",
        C::Change,
        F::None,
        L::Works,
        30_000,
        Target::Folders,
        &[
            required("folder", Type::Path),
            required("text", Type::Text(12_000)),
            optional("mode", Type::OneOf(&["default", "acceptEdits"])),
            optional("resume", Type::Session),
        ],
    ),
    op(
        "code_events",
        C::See,
        F::None,
        L::Works,
        45_000,
        Target::None,
        &[
            required("run", Type::Run),
            optional("after", Type::Integer(0, 1_000_000)),
            optional("wait", Type::Integer(0, 30)),
            optional("task", Type::Task),
            optional("before", Type::Integer(1, 1_000_000)),
        ],
    ),
    op("code_stop", C::Change, F::None, L::Works, 10_000, Target::None, &[required("run", Type::Run)]),
    // The mode that asks nothing is Claude Code's alone (rule 43): Codex with it is no call.
    ruled(
        op(
            "code_run",
            C::Change,
            F::None,
            L::Works,
            30_000,
            Target::Folders,
            &[
                required("folder", Type::Path),
                required("text", Type::Text(12_000)),
                optional("mode", Type::OneOf(&["default", "acceptEdits", "bypassPermissions"])),
                optional("program", Type::OneOf(&["claude", "codex"])),
                optional("model", Type::ModelName),
                optional("resume", Type::Session),
                optional("key", Type::Key),
                // From change `host-session-attach`: the pictures and files `code_session_attach` held for this start's `key`, given to the program with the
                // first words. Needs the `key`.
                optional("attached", Type::Attached),
                // From change `host-sessions-are-claudes`: the id the device made for a new session, handed to the program as `--session-id`. Last and optional; never with `resume`.
                optional("session", Type::Session),
                // From change `start-words-key`: the key the person's own first words are written under, for the once-ledger (the digest of the request, as a send's key is). Last and
                // optional; only with `session`.
                optional("words-key", Type::Key),
            ],
        ),
        Rule::Start,
    ),
    ruled(
        op(
            "code_send",
            C::Change,
            F::None,
            L::Works,
            15_000,
            Target::Folders,
            &[
                required("run", Type::Run),
                required("folder", Type::Path),
                required("text", Type::Text(12_000)),
                optional("mode", Type::OneOf(&["default", "acceptEdits"])),
                optional("model", Type::ModelName),
                optional("attached", Type::Attached),
                // From change `host-send-once` (op `code_session_once`): the words are written once for the `key` (the digest of the request), and a `check` under a
                // key only looks, it never writes. Last and optional: a position already given does not move.
                optional("key", Type::Key),
                optional("check", Type::Flag),
            ],
        ),
        Rule::Needs("check", "key"),
    ),
    op("code_interrupt", C::Change, F::None, L::Works, 15_000, Target::None, &[required("run", Type::Run)]),
    op(
        "code_answer",
        C::Change,
        F::None,
        L::Works,
        10_000,
        Target::Folders,
        &[required("run", Type::Run), required("request", Type::Request), required("answer", Type::OneOf(&["allow", "deny"]))],
    ),
    // `words` (change `code-sessions-typed-words`) asks each live session's line to say when it takes only the words the person types.
    op(
        "code_sessions",
        C::See,
        F::None,
        L::Works,
        20_000,
        Target::Folders,
        &[optional("folder", Type::Path), required("limit", Type::Integer(1, 50)), optional("words", Type::Flag)],
    ),
    // `at`, `last` and `before` (rules 113 and 63) each stand alone with the session: around a line, the newest page, and the page above a line.
    ruled(
        op(
            "code_session_read",
            C::See,
            F::None,
            L::Works,
            45_000,
            Target::Folders,
            &[
                required("session", Type::Session),
                optional("after", Type::Integer(0, 1_000_000)),
                optional("wait", Type::Integer(0, 30)),
                optional("at", Type::Integer(1, 10_000_000)),
                optional("last", Type::Flag),
                optional("before", Type::Integer(1, 1_000_000)),
                optional("task", Type::Task),
            ],
        ),
        Rule::Alone(&["at", "last", "before"]),
    ),
    ruled(
        op(
            "code_session_send",
            C::Change,
            F::None,
            L::Works,
            15_000,
            Target::Folders,
            &[
                required("session", Type::Session),
                required("folder", Type::Path),
                required("text", Type::Text(12_000)),
                // From change `host-session-attach`: the pictures and files `code_session_attach` held for this session, written inside the session's own working
                // folder (under `.sylo`) and named after the words. Last and optional: a position already given does not move.
                optional("attached", Type::Attached),
                // From change `host-send-once` (op `code_session_once`): the words are written once for the `key` (the digest of the request), and a `check` under a
                // key only looks, it never writes. Last and optional: a position already given does not move.
                optional("key", Type::Key),
                optional("check", Type::Flag),
                // From change `host-send-asked` (rule 64): your Sylo says the person's own turn, which read nothing from outside, asked for these words to go to
                // this session; the send is then not held to the mode/added-folder guard and to every other refusal. The host refuses it to any origin but
                // `turn` (policy), and can't tell an asserted ask from a model's call: your Sylo is the boundary. Last and optional: a position already given does not move.
                optional("asked", Type::Flag),
            ],
        ),
        Rule::Needs("check", "key"),
    ),
    op("app_launch", C::Change, F::None, L::Refused, 15_000, Target::AppArg, &[APP]),
    ruled(op("software_check", C::See, F::None, L::Works, 30_000, Target::None, &[MANAGER, PACKAGE]), Rule::Package("manager", "name")),
    ruled(op("software_install", C::Change, F::Ask, L::Refused, 900_000, Target::None, &[MANAGER, PACKAGE]), Rule::Package("manager", "name")),
    naming(op("software_install_file", C::Change, F::Ask, L::Refused, 600_000, Target::Folders, &[required("path", Type::Path)]), Names::Installer),
    op(
        "code_exec",
        C::Change,
        F::None,
        L::Works,
        150_000,
        Target::None,
        &[
            required("language", Type::OneOf(&["shell", "python"])),
            required("code", Type::Text(12_000)),
            optional("folder", Type::Path),
            optional("seconds", Type::Integer(1, 3600)),
            optional("changes", Type::Flag),
        ],
    ),
    // Appended after the coding ops, as the TypeScript table appends its ops: a position already given does not move.
    // The answer to a command the model of a run wrote with the `sylo` tool (rule 112): handed to the helper that waits on it, and
    // run by nothing here, so it needs no folder and no Ask. A run, or a session the person started once those are bound (rule 66).
    ruled(
        op(
            "code_command_result",
            C::Change,
            F::None,
            L::Works,
            10_000,
            Target::None,
            &[optional("run", Type::Run), optional("session", Type::Session), required("call", Type::Request), required("text", Type::Text(20_000))],
        ),
        Rule::ExactlyOne("run", "session"),
    ),
    op(
        "code_search",
        C::See,
        F::None,
        L::Works,
        30_000,
        Target::Folders,
        &[
            required("query", Type::Line(200)),
            optional("folder", Type::Path),
            optional("from", Type::Date),
            optional("to", Type::Date),
            optional("limit", Type::Integer(1, 20)),
        ],
    ),
    // One part of a file in the folders a run or a session works in, for a preview on the person's own device (rule 116).
    ruled(
        op(
            "code_file_read",
            C::See,
            F::None,
            L::Works,
            20_000,
            Target::Folders,
            &[optional("run", Type::Run), optional("session", Type::Session), required("path", Type::Path), required("part", Type::Integer(1, 295))],
        ),
        Rule::ExactlyOne("run", "session"),
    ),
    // Appended like `code_exec` (rule 115): the models the person's own program offers.
    op("code_models", C::See, F::None, L::Works, 20_000, Target::None, &[]),
    // Appended after `code_models` (rule 114): Sylo in the person's own Claude Code, looked at, set up, taken out, or the program's sign-in opened.
    // It takes no folder and no setting: it works in the program's own configuration through the program's own commands (rule 106).
    person_only(op(
        "code_setup",
        C::Change,
        F::None,
        L::Works,
        180_000,
        Target::None,
        &[required("do", Type::OneOf(&["look", "enable", "disable", "sign_in"]))],
    )),
    // Appended last: an op's place in this table never moves (rule 5).
    op("code_folders", C::See, F::None, L::Works, 20_000, Target::Folders, &[]),
    // Appended after `code_folders`: one part of a picture or file for the next `code_send`, held in memory in the run's folder's name until then.
    op(
        "code_attach",
        C::Change,
        F::None,
        L::Works,
        15_000,
        Target::Folders,
        &[
            required("run", Type::Run),
            required("folder", Type::Path),
            required("attach", Type::Attach),
            required("kind", Type::OneOf(&["image", "pdf", "text"])),
            required("name", Type::Line(120)),
            required("part", Type::Integer(1, 295)),
            required("parts", Type::Integer(1, 295)),
            required("total", Type::Integer(1, 4_194_304)),
            required("data", Type::Blob),
        ],
    ),
    // Appended after `code_attach` (change `host-follow`, rules 63 and 65): asks the host to tell, with `grew`, when a session's transcript grows. A read in
    // everything but its answer, so it is a `see` in the folders with the session's arguments' checks and no Ask.
    op("code_session_follow", C::See, F::None, L::Works, 15_000, Target::Folders, &[required("session", Type::Session)]),
    // Appended after `code_session_follow` (change `host-person-typed-words`, rule 64): the person's own words from their own device for a session, the
    // same arguments as `code_session_send` and the same send, except that the session need not be one that asks before it acts. Your Sylo places it for
    // a device's own frame alone, so it is the person's word and no model's, a routine's or a companion's, and the host refuses it to any origin but `turn`.
    person_only(ruled(
        op(
            "code_session_type",
            C::Change,
            F::None,
            L::Works,
            15_000,
            Target::Folders,
            &[
                required("session", Type::Session),
                required("folder", Type::Path),
                required("text", Type::Text(12_000)),
                // From change `host-session-attach`: as for `code_session_send`.
                optional("attached", Type::Attached),
                // From change `host-send-once` (op `code_session_once`): the words are written once for the `key` (the digest of the request), and a `check` under a
                // key only looks, it never writes. Last and optional: a position already given does not move.
                optional("key", Type::Key),
                optional("check", Type::Flag),
                // From change `host-words-by-person`: the words are the person's own, typed on their device, so the transcript that comes back with them draws them as
                // theirs. Your Sylo sets it from a device's own frame alone and strips any a device sent; absent, the words are not drawn as the person's. Last and optional.
                optional("person", Type::Flag),
                // From change `host-sessions-are-claudes`: the person allowed messages from Sylo to this session's program, after the passkey check of their device
                // (your Sylo sets it from that confirmation alone and strips any a device sent). The host writes `crossSessionInbound: "accept"` into the program's
                // own settings, atomically, and then delivers the words under the key. Last and optional.
                optional("allow", Type::Flag),
                // The device's passkey confirmation, as `code_peer_allow` takes it: `allow` without it writes nothing. Last and optional.
                optional("confirmed", Type::OneOf(&["passkey"])),
            ],
        ),
        Rule::Typed,
    )),
    // Appended after `code_session_type` (change `host-session-attach`): one part of a picture or file for the next `code_session_send` to a session of the
    // person's own (`session`), or for the `code_run` that starts a session (`key`, the start's own), held in memory in that one's name until then. The
    // person's own word like `code_session_type`, whose `attached` it feeds: the host refuses it to any origin but `turn`, so no other path passes files off as theirs.
    person_only(ruled(
        op(
            "code_session_attach",
            C::Change,
            F::None,
            L::Works,
            15_000,
            Target::Folders,
            &[
                optional("session", Type::Session),
                optional("key", Type::Key),
                required("folder", Type::Path),
                required("attach", Type::Attach),
                // A part names all six; a drop (change `host-attach-window`) names none of them, so they are optional here and `Rule::Part` holds the either-or.
                optional("kind", Type::OneOf(&["image", "pdf", "text"])),
                optional("name", Type::Line(120)),
                optional("part", Type::Integer(1, 295)),
                optional("parts", Type::Integer(1, 295)),
                optional("total", Type::Integer(1, 4_194_304)),
                optional("data", Type::WideBlob),
                // Appended last (change `host-attach-window`): frees what is held under `attach` (a chip the person removed).
                optional("drop", Type::Flag),
                // Appended after `drop` (change `host-attach-wide`): the bytes in every part but the last, 14250 (absent) or 65536 (`Rule::Part` holds the two values).
                optional("each", Type::Integer(14_250, 65_536)),
            ],
        ),
        Rule::Part,
    )),
    // Appended after `code_session_attach` (change `host-fork-session`, rules 43 and 109): a session of the person's own, running or ended, carried on as a run of
    // its own on the model and in the mode the call names (a fork: the session itself is never written). A start in the folder the session works in, as
    // `code_run` with `resume` is, and so a `change` in the folders with the same arguments; a running session is copied only when it passes the rule a send needs.
    ruled(
        op(
            "code_session_fork",
            C::Change,
            F::None,
            L::Works,
            30_000,
            Target::Folders,
            &[
                required("session", Type::Session),
                required("folder", Type::Path),
                required("text", Type::Text(12_000)),
                optional("mode", Type::OneOf(&["default", "acceptEdits", "bypassPermissions"])),
                optional("model", Type::ModelName),
                optional("key", Type::Key),
                // As `code_run`'s: the pictures and files `code_session_attach` held for this copy's `key`. Needs the `key`.
                optional("attached", Type::Attached),
            ],
        ),
        Rule::Start,
    ),
    // Appended after `code_session_fork` (device-host change `host-run-asks`): the run asks before every change from now on, in whatever mode it was started; it is `done` only
    // once the program itself took it. Like `code_interrupt`, a run's own and no folder's.
    op("code_ask", C::Change, F::None, L::Works, 10_000, Target::None, &[required("run", Type::Run)]),
    // Appended after `code_ask` (change `host-transcript-pictures`, rule 45 and the rule of the same change): one part of picture `n` of raw line `line` of a
    // session's transcript, answered as `code_file_read` is (the held-file rules of 116) for a preview on the person's own device. A read like the session's own:
    // a `see` in the folders, with a session and no path, so a path is never the call's.
    op(
        "code_session_picture",
        C::See,
        F::None,
        L::Works,
        20_000,
        Target::Folders,
        &[
            required("session", Type::Session),
            required("line", Type::Integer(1, 1_000_000)),
            required("n", Type::Integer(1, 12)),
            required("part", Type::Integer(1, 295)),
        ],
    ),
    // Appended after `code_session_picture` (change `host-attach-eight`): says the host takes 1 to 8 attachments with a send and holds 8 for a run, a session or a start. A host lists
    // it exactly when it does, and your Sylo hands more than 4 to no host that does not. A read of nothing: no argument, no folder, no Ask.
    op("code_attach_eight", C::See, F::None, L::Works, 5_000, Target::None, &[]),
    // Appended after `code_attach_eight` (change `host-send-once`): says the host writes the words of `code_send`, `code_session_send` and `code_session_type` once for
    // the `key` they carry, and answers a `check` under a key without writing. A host lists it exactly when it does, and your Sylo gives `key` and `check` to no
    // host that does not. A read of nothing: no argument, no folder, no Ask.
    op("code_session_once", C::See, F::None, L::Works, 5_000, Target::None, &[]),
    // Appended after `code_session_once` (change `host-folder-list`, rule 123): the entries of a folder of the folders a run or a session works in, for a
    // listing on the person's own device. Judged as `code_file_read` is, by the real path of the folder: a `see` in the folders, with a run or a session.
    ruled(
        op(
            "code_folder_list",
            C::See,
            F::None,
            L::Works,
            20_000,
            Target::Folders,
            &[optional("run", Type::Run), optional("session", Type::Session), required("path", Type::Path), required("limit", Type::Integer(1, 200))],
        ),
        Rule::ExactlyOne("run", "session"),
    ),
    // Appended after `code_session_once` (change `host-continue-here`, rules 43 and 109): a session of the person's own whose program has ended, carried on as itself
    // (`--resume` with no fork): it keeps its id and its transcript and from then is a run of this host's. A start in the folder the session works in, as `code_session_fork`
    // is, with the same arguments; a session whose program runs is never resumed in place (it is copied with `code_session_fork`).
    ruled(
        op(
            "code_session_resume",
            C::Change,
            F::None,
            L::Works,
            30_000,
            Target::Folders,
            &[
                required("session", Type::Session),
                required("folder", Type::Path),
                required("text", Type::Text(12_000)),
                optional("mode", Type::OneOf(&["default", "acceptEdits", "bypassPermissions"])),
                optional("model", Type::ModelName),
                optional("key", Type::Key),
                optional("attached", Type::Attached),
                // Appended last (change `host-session-move`): the first input is the takeover prompt a `code_session_release` of this session wrote the manifest for; `text` is not used.
                optional("takeover", Type::Flag),
            ],
        ),
        Rule::Start,
    ),
    // Appended after `code_session_resume` (change `host-shared-sessions`, rule 124): the name of one of the person's sessions, written to the record both programs of Sylo on the Mac
    // read (never to the session's transcript or the desktop app's records). A change in the session's folder, as a send to it is, though it writes nothing the program reads.
    op(
        "code_session_name",
        C::Change,
        F::None,
        L::Works,
        10_000,
        Target::Folders,
        &[required("session", Type::Session), required("folder", Type::Path), required("name", Type::Line(80))],
    ),
    // Appended after `code_session_name` (change `host-sessions-are-claudes`): says this host lists, reads and writes the program's own sessions (no run in a list row,
    // `session` on `code_run`, `deliver` for typed words). A read of nothing: no argument, no folder, no Ask. Your Sylo treats a computer as new exactly when it lists it.
    op("code_session_first", C::See, F::None, L::Works, 5_000, Target::None, &[]),
    // Appended after `code_session_first`: the person allowed messages from Sylo to the program (`crossSessionInbound: "accept"` in its settings), confirmed by a passkey on
    // their device. Your Sylo sends `confirmed` from that confirmation alone; the host refuses a call without it, and any origin but the person's own turn.
    person_only(op(
        "code_peer_allow",
        C::Change,
        F::None,
        L::Works,
        15_000,
        Target::None,
        &[required("confirmed", Type::OneOf(&["passkey"])), optional("session", Type::Session)],
    )),
    // Appended after `code_session_name` (change `host-session-move`): the program that runs one of the person's sessions is ended for a move the person chose on their own
    // device (`person_only`). The host writes the takeover manifest first, and ends only a program it or a peer program of Sylo started, found by the pid the program's
    // registry names; a session with a turn or a background task under way is ended only with `force`. A change in the session's folder, as a send to it is.
    person_only(op(
        "code_session_release",
        C::Change,
        F::None,
        L::Works,
        45_000,
        Target::Folders,
        &[required("session", Type::Session), required("folder", Type::Path), optional("force", Type::Flag)],
    )),
    // Appended after `code_session_release` (change `host-runs-by-session`): says this host takes by its id a session that one of its own runs writes, for the person's typed words
    // (`code_session_type`) and reads. A host lists it exactly when it does. Nothing is read: no argument, no folder, no Ask.
    op("code_session_runs", C::See, F::None, L::Works, 5_000, Target::None, &[]),
    // Appended after `code_session_runs` (change `host-session-title`): the name of one of the person's sessions, appended to the session's own transcript as the `custom-title` line
    // the program's `/rename` writes, so the program and every reader of the transcript see it. A host lists it exactly when it writes one; an older host has the shared record's
    // `code_session_name` alone. A change in the session's folder, as a send to it is.
    op(
        "code_session_title",
        C::Change,
        F::None,
        L::Works,
        10_000,
        Target::Folders,
        &[required("session", Type::Session), required("folder", Type::Path), required("name", Type::Line(80))],
    ),
    // Appended after `code_session_title` (change `host-attach-window`): says `code_session_attach` runs beside the host's line from arrival, in a line of its own for each
    // session that the session's typed words share, and takes the parts of one attachment in any order, up to 8 at a time. A host lists it exactly when it does; your Sylo
    // keeps one part at a time to a host that does not. A read of nothing: no argument, no folder, no Ask.
    op("code_attach_window", C::See, F::None, L::Works, 5_000, Target::None, &[]),
    // Appended after `code_attach_window` (change `host-attach-wide`): says `code_session_attach` takes `each`, the bytes in every part but the last, as 65536 as well as 14250.
    // A host lists it exactly when it does; your Sylo sends 14250-byte parts to a host that does not. A read of nothing: no argument, no folder, no Ask.
    op("code_attach_wide", C::See, F::None, L::Works, 5_000, Target::None, &[]),
    // Appended after `code_attach_wide` (change `host-file-find`, rule 125): the files a bare name stands for inside the folders a run or a session works in, for a link in a
    // Remote thread on the person's own device. Judged as `code_file_read` judges each path it finds: a `see` in the folders, with a run or a session.
    ruled(
        op(
            "code_file_find",
            C::See,
            F::None,
            L::Works,
            10_000,
            Target::Folders,
            &[optional("run", Type::Run), optional("session", Type::Session), required("name", Type::FileName)],
        ),
        Rule::ExactlyOne("run", "session"),
    ),
];

/// The op named `name`, or `None` for one this version doesn't define (`unsupported`). Names match exactly: `Look` is no op.
pub fn find(name: &str) -> Option<&'static Op> {
    OPS.iter().find(|op| op.name == name)
}

/// How long the op `name` may run from the moment it starts, given its checked arguments: its base budget (rule 8), and for `code_exec` at least the
/// `seconds` the call asks for and 30 more, so a program that runs up to an hour (change `host-unpaced`) is not cut at the base 150 seconds. An unknown
/// op has none (0).
pub fn run_budget_ms(name: &str, args: &Map<String, Value>) -> u64 {
    let base = find(name).map_or(0, |op| op.budget_ms);
    match (name, args.get("seconds").and_then(Value::as_u64)) {
        ("code_exec", Some(seconds)) => base.max(seconds.min(3600).saturating_mul(1000).saturating_add(30_000)),
        _ => base,
    }
}

/// An op's class, floor, lock behaviour and base budget (rule 8).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Traits {
    pub class: OpClass,
    pub floor: Floor,
    pub locked: Locked,
    pub budget_ms: u64,
    pub person_only: bool,
}

/// The `classify` operation: an op's row of rule 8, or `None` for an op this version doesn't define (`unsupported`).
pub fn classify(name: &str) -> Option<Traits> {
    find(name).map(|op| Traits { class: op.class, floor: op.floor, locked: op.locked, budget_ms: op.budget_ms, person_only: op.person_only })
}

/// Why a call's op or arguments are refused before anything else is read (rule 5).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Refused {
    Unsupported,
    InvalidArgs,
}

impl Refused {
    pub const fn code(self) -> Code {
        match self {
            Self::Unsupported => Code::Unsupported,
            Self::InvalidArgs => Code::InvalidArgs,
        }
    }
}

/// The `check_args` operation (rule 5): the op, when `args` hold exactly what its row of rule 7 allows.
pub fn check_args<'a>(name: &str, args: &'a Value) -> Result<(&'static Op, &'a Map<String, Value>), Refused> {
    let op = find(name).ok_or(Refused::Unsupported)?;
    let members = args.as_object().ok_or(Refused::InvalidArgs)?;
    if fits(op, members) { Ok((op, members)) } else { Err(Refused::InvalidArgs) }
}

/// The canonical summary of a call (rule 37): its action kind, if any, and its fields, each taken from the arguments alone.
#[derive(Clone, Debug, PartialEq)]
pub struct Summary {
    pub kind: Option<ActionKind>,
    pub fields: Vec<(&'static str, Value)>,
}

/// The `summarize` operation: the summary of a call whose arguments check.
pub fn summarize(name: &str, args: &Value) -> Result<Summary, Refused> {
    let (op, members) = check_args(name, args)?;
    let fields = match op.summary {
        Some(fields) => fields.iter().filter_map(|field| field_of(field, members)).collect(),
        None => op.args.iter().filter_map(|arg| members.get(arg.name).map(|value| (arg.name, value.clone()))).collect(),
    };
    Ok(Summary { kind: op.kind, fields })
}

/// Every name a summary's field can have, each once, for the Ask's words to be checked against.
#[cfg(any(test, feature = "test-support"))]
pub fn summary_fields() -> Vec<&'static str> {
    let mut names: Vec<&'static str> = Vec::new();
    for op in &OPS {
        let of_op: Vec<&'static str> = match op.summary {
            Some(fields) => fields
                .iter()
                .map(|field| match field {
                    Field::Arg { name, .. } | Field::Fixed { name, .. } => *name,
                })
                .collect(),
            None => op.args.iter().map(|arg| arg.name).collect(),
        };
        for name in of_op {
            if !names.contains(&name) {
                names.push(name);
            }
        }
    }
    names
}

fn field_of(field: &Field, members: &Map<String, Value>) -> Option<(&'static str, Value)> {
    match field {
        Field::Fixed { name, value } => Some((name, Value::String(String::from(*value)))),
        Field::Arg { name, from, list } => {
            let value = from.iter().find_map(|source| members.get(*source))?;
            Some((name, if *list && value.is_string() { Value::Array(vec![value.clone()]) } else { value.clone() }))
        }
    }
}

/// The host of an `https` URL that checks (rule 26.6): lowercase, without the port.
pub fn url_host(url: &str) -> Option<String> {
    let rest = url.strip_prefix("https://")?;
    let end = rest.find(|c: char| !is_host_char(c)).unwrap_or(rest.len());
    Some(rest[..end].to_ascii_lowercase())
}

fn fits(op: &Op, members: &Map<String, Value>) -> bool {
    let known = members.iter().all(|(name, value)| op.args.iter().any(|arg| arg.name == name.as_str() && accepts(arg.ty, value)));
    let present = op.args.iter().filter(|arg| arg.required).all(|arg| members.contains_key(arg.name));
    // The data of a part (`data`) is bounded by its own type, so it is not counted in the text of the rest.
    known && present && holds(op.rule, members) && text_length(members, op.name != "code_session_attach") <= MAX_ARGS_TEXT
}

fn holds(rule: Rule, members: &Map<String, Value>) -> bool {
    let has = |name: &str| members.contains_key(name);
    match rule {
        Rule::None => true,
        Rule::RefOrPoint => {
            if has("ref") {
                !has("x") && !has("y")
            } else {
                has("x") && has("y")
            }
        }
        Rule::ExactlyOne(first, second) => has(first) != has(second),
        // An all-day event starts on a date; any other starts at a date and time.
        Rule::CalendarAdd => {
            let start = members.get("start").and_then(Value::as_str).unwrap_or_default();
            if has("all-day") { !has("minutes") && is_date(start) } else { has("minutes") && is_local_time(start) }
        }
        // The event's id and at least one change.
        Rule::ChangesSomething => members.len() > 1,
        Rule::Differ(first, second) => members.get(first) != members.get(second),
        Rule::Package(manager, name) => {
            let text = |key: &str| members.get(key).and_then(Value::as_str).unwrap_or_default();
            is_package(text(manager), text(name))
        }
        Rule::Needs(member, other) => !has(member) || has(other),
        Rule::Typed => {
            (!has("check") || has("key"))
                && (!has("allow") || (has("key") && has("person") && has("confirmed") && !has("check") && !has("attached")))
                && (!has("confirmed") || has("allow"))
        }
        Rule::OnlyAt(member, other, value) => !has(member) || members.get(other).and_then(integer) == Some(value),
        Rule::Start => {
            let text = |key: &str| members.get(key).and_then(Value::as_str);
            !(text("mode") == Some("bypassPermissions") && text("program") == Some("codex"))
                && (!has("attached") || has("key"))
                && !(has("session") && has("resume"))
        }
        Rule::Part => {
            let part = ["kind", "name", "part", "parts", "total", "data"];
            // `each` is one of two widths, and goes with a part, never a drop
            let each = members.get("each").map_or(Some(14_250), integer);
            let chars = match each {
                Some(14_250) => MAX_BLOB,
                Some(65_536) => MAX_WIDE_BLOB,
                _ => 0,
            };
            let data_fits = members.get("data").and_then(Value::as_str).is_none_or(|data| data.len() <= chars);
            has("session") != has("key")
                && chars > 0
                && data_fits
                && if has("drop") { !has("each") && !part.iter().any(|name| has(name)) } else { part.iter().all(|name| has(name)) }
        }
        Rule::Alone(names) => {
            !names.iter().any(|name| has(name)) || (members.keys().filter(|name| name.as_str() != "task").count() == 2 && !(has("at") && has("task")))
        }
    }
}

fn text_length(members: &Map<String, Value>, with_data: bool) -> usize {
    let length = |value: &Value| value.as_str().map_or(0, |text| text.chars().count());
    members
        .iter()
        .filter(|(name, _)| with_data || name.as_str() != "data")
        .map(|(_, value)| value)
        .map(|value| value.as_array().map_or_else(|| length(value), |items| items.iter().map(length).sum()))
        .sum()
}

fn accepts(ty: Type, value: &Value) -> bool {
    match ty {
        Type::Integer(min, max) => integer(value).is_some_and(|number| (min..=max).contains(&number)),
        Type::Flag => *value == Value::Bool(true),
        Type::Addresses => value.as_array().is_some_and(|items| addresses(items)),
        _ => value.as_str().is_some_and(|text| accepts_text(ty, text)),
    }
}

fn accepts_text(ty: Type, text: &str) -> bool {
    match ty {
        Type::Line(max) => is_line(text, max),
        Type::Text(max) => is_text(text, max),
        Type::OneOf(values) => values.contains(&text),
        Type::Id => (1..=254).contains(&text.len()) && text.bytes().all(|byte| (0x21..=0x7e).contains(&byte)),
        Type::Ref => is_ref(text),
        Type::Phone => is_phone(text),
        Type::Recipient => is_recipient(text),
        Type::Path => is_path(text),
        Type::FileName => is_file_name(text),
        Type::Url => is_url(text),
        Type::Date => is_date(text),
        Type::DateOrTime => is_date(text) || is_local_time(text),
        Type::LocalTime => is_local_time(text),
        Type::Keys => keys::parse(text).is_some(),
        Type::MenuPath => is_menu_path(text),
        Type::Run => is_run(text),
        Type::Session => is_session(text),
        Type::Request => is_request(text),
        Type::ModelName => is_model_name(text),
        Type::Key => is_key(text),
        Type::Task => is_task(text),
        Type::Attach => is_attach(text),
        Type::Blob => is_blob(text),
        Type::WideBlob => is_wide_blob(text),
        Type::Attached => is_attached(text),
        Type::Integer(..) | Type::Flag | Type::Addresses => false,
    }
}

// A JSON number that is an integer, as JavaScript reads one: `5` and `5.0` alike, nothing past its safe integers.
fn integer(value: &Value) -> Option<i64> {
    let number = value.as_number()?;
    if let Some(integer) = number.as_i64() {
        return Some(integer);
    }
    let float = number.as_f64()?;
    (float.fract() == 0.0 && float.abs() <= MAX_SAFE_INTEGER).then_some(float as i64)
}

// Text from the model: no control character (a text may hold tabs and line feeds), no line or paragraph separator, none of the explicit
// bidirectional controls, and none of the marks that show nothing, which could make the Ask read differently from what runs.
fn refused_char(c: char, text: bool) -> bool {
    (c.is_control() && !(text && matches!(c, '\t' | '\n')))
        || matches!(
            c,
            '\u{2028}'
                | '\u{2029}'
                | '\u{202a}'..='\u{202e}'
                | '\u{2066}'..='\u{2069}'
                // Characters that show nothing, so that the Ask could read differently from what runs: zero-width and word-joining marks,
                // the byte order mark, the Mongolian vowel separator and the tag block, which spells hidden text.
                | '\u{180b}'..='\u{180f}'
                | '\u{200b}'
                | '\u{200e}'
                | '\u{200f}'
                | '\u{2060}'..='\u{206f}'
                | '\u{feff}'
                // More that show nothing: the soft hyphen, the grapheme joiner, the Hangul and Halfwidth fillers, the Arabic letter mark, the
                // Khmer inherent vowels, the interlinear annotation marks, the musical and shorthand formatting marks and the whole of the plane-14 block
                // (tags and variation selectors).
                | '\u{00ad}'
                | '\u{034f}'
                | '\u{061c}'
                | '\u{115f}'
                | '\u{1160}'
                | '\u{17b4}'
                | '\u{17b5}'
                | '\u{3164}'
                | '\u{ffa0}'
                | '\u{fff0}'..='\u{fffb}'
                | '\u{1bca0}'..='\u{1bca3}'
                | '\u{1d173}'..='\u{1d17a}'
                | '\u{e0000}'..='\u{e0fff}'
                // Variation selectors: the second plane's never; the first plane's `fe00` to `fe0d` never.
                | '\u{fe00}'..='\u{fe0d}'
        )
}

// The emoji and text presentation selectors (`fe0e`, `fe0f`) are the only ones left, and only straight after a character they can change (a
// symbol or a letter above the basic ones, or the keycap bases): anywhere else, or twice in a row, they would spell hidden text.
fn selector_misplaced(text: &str) -> bool {
    let mut before: Option<char> = None;
    for c in text.chars() {
        if matches!(c, '\u{fe0e}' | '\u{fe0f}')
            && !before.is_some_and(|b| matches!(b, '#' | '*' | '0'..='9') || (b >= '\u{a9}' && !('\u{fe00}'..='\u{fe0f}').contains(&b)))
        {
            return true;
        }
        before = Some(c);
    }
    false
}

pub(crate) fn is_line(text: &str, max: usize) -> bool {
    !text.is_empty() && text.chars().count() <= max && !text.chars().any(|c| refused_char(c, false)) && !selector_misplaced(text)
}

/// A bare file name for `code_file_find` (rule 125): the host's walk matches it against names, so it can name no path and no hidden file.
pub fn is_file_name(text: &str) -> bool {
    (1..=255).contains(&text.len())
        && !text.starts_with('.')
        && !text.contains(['/', '\\'])
        && !text.chars().any(|c| refused_char(c, false))
        && !selector_misplaced(text)
}

fn is_text(text: &str, max: usize) -> bool {
    !text.is_empty() && text.chars().count() <= max && !text.chars().any(|c| refused_char(c, true)) && !selector_misplaced(text)
}

fn is_ref(text: &str) -> bool {
    let Some(digits) = text.strip_prefix('e') else { return false };
    (1..=4).contains(&digits.len()) && !digits.starts_with('0') && digits.bytes().all(|byte| byte.is_ascii_digit())
}

/// A recipient (rule 6): a phone number in E.164 form, or an email address. For a handle a store gives, which a link may name only once
/// it is one.
pub fn is_recipient(text: &str) -> bool {
    is_phone(text) || is_address(text)
}

fn is_phone(text: &str) -> bool {
    let Some(digits) = text.strip_prefix('+') else { return false };
    (7..=15).contains(&digits.len()) && !digits.starts_with('0') && digits.bytes().all(|byte| byte.is_ascii_digit())
}

fn is_address(text: &str) -> bool {
    const LOCAL_SYMBOLS: &[u8] = b".!#$%&'*+/=?^_`{|}~-";
    let Some((local, domain)) = text.split_once('@') else { return false };
    let label = |label: &str| {
        let bytes = label.as_bytes();
        bytes.first().is_some_and(u8::is_ascii_alphanumeric)
            && bytes.last().is_some_and(u8::is_ascii_alphanumeric)
            && bytes.iter().all(|byte| byte.is_ascii_alphanumeric() || *byte == b'-')
    };
    text.len() <= MAX_ADDRESS
        && (1..=64).contains(&local.len())
        && local.bytes().all(|byte| byte.is_ascii_alphanumeric() || LOCAL_SYMBOLS.contains(&byte))
        && domain.split('.').count() >= 2
        && domain.split('.').all(label)
}

fn addresses(items: &[Value]) -> bool {
    let texts: Vec<&str> = items.iter().filter_map(Value::as_str).collect();
    (1..=MAX_ADDRESSES).contains(&items.len())
        && texts.len() == items.len()
        && texts.iter().all(|text| is_address(text))
        && texts.iter().enumerate().all(|(index, text)| !texts[..index].contains(text))
}

// `~`, `~/a/b` or `/a/b`: no empty, `.` or `..` segment, so a path names one place before the host resolves links.
pub(crate) fn is_path(text: &str) -> bool {
    if !is_line(text, MAX_PATH) {
        return false;
    }
    if text == "~" {
        return true;
    }
    let Some(rest) = text.strip_prefix("~/").or_else(|| text.strip_prefix('/')) else { return false };
    rest.split('/').all(|segment| !segment.is_empty() && segment != "." && segment != "..")
}

/// A run's id: `r` and 16 lowercase hexadecimal digits, so one names no path.
pub fn is_run(text: &str) -> bool {
    text.strip_prefix('r').is_some_and(|digits| digits.len() == 16 && digits.bytes().all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f')))
}

/// A permission request's id: 22 characters from `A` to `Z`, `a` to `z`, `0` to `9`, `-` and `_`.
pub fn is_request(text: &str) -> bool {
    text.len() == 22 && text.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
}

/// A model as a name: 1 to 64 characters, the first a letter or digit, the rest those, `.`, `_`, `-`, `/`, `:`, `[` and `]` (the names the
/// program lists, rule 115). A name never starts with `-`, so it is never taken for an option.
pub fn is_model_name(text: &str) -> bool {
    !text.is_empty()
        && text.len() <= 64
        && text.as_bytes().first().is_some_and(|byte| byte.is_ascii_alphanumeric())
        && text.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b'-' | b'/' | b':' | b'[' | b']'))
}

/// An idempotency key: 8 to 64 characters from `A` to `Z`, `a` to `z`, `0` to `9`, `-` and `_`.
pub fn is_key(text: &str) -> bool {
    (8..=64).contains(&text.len()) && text.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
}

/// A background task as the program names it: 1 to 64 characters, a letter or digit first, then those, `_` and `-`.
pub fn is_task(text: &str) -> bool {
    text.len() <= 64
        && text.bytes().next().is_some_and(|first| first.is_ascii_alphanumeric())
        && text.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
}

/// An attachment's id: 1 to 64 characters from `A` to `Z`, `a` to `z`, `0` to `9`, `_` and `-`.
pub fn is_attach(text: &str) -> bool {
    (1..=64).contains(&text.len()) && text.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
}

/// The most characters one part of an attachment holds in a call: 14250 bytes in base64url.
pub const MAX_BLOB: usize = 19_000;

/// One part of an attachment: base64url without padding, 1 to 19000 characters. Whether it decodes is the executor's to say.
pub fn is_blob(text: &str) -> bool {
    (1..=MAX_BLOB).contains(&text.len()) && text.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
}

/// The most characters one wide part of an attachment holds in a call (change `host-attach-wide`): 65536 bytes in base64url.
pub const MAX_WIDE_BLOB: usize = 87_382;

/// A part that may be wide: base64url without padding, 1 to 87382 characters (`Rule::Part` holds it to the width the call names).
pub fn is_wide_blob(text: &str) -> bool {
    (1..=MAX_WIDE_BLOB).contains(&text.len()) && text.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
}

/// The most attachments one `code_send`, `code_session_send`, `code_session_type` or `code_run` carries (change `host-attach-eight`; 4 before it, a host that does
/// not list `code_attach_eight` takes no more).
pub const MAX_ATTACHED: usize = 8;

/// The attachments a `code_send` carries: 1 to 8 attach ids joined by `,`, none twice, no spaces.
pub fn is_attached(text: &str) -> bool {
    let ids: Vec<&str> = text.split(',').collect();
    (1..=MAX_ATTACHED).contains(&ids.len()) && ids.iter().all(|id| is_attach(id)) && ids.iter().enumerate().all(|(index, id)| !ids[..index].contains(id))
}

/// A session id as the coding agent writes one: a lowercase UUID.
pub fn is_session(text: &str) -> bool {
    let groups: Vec<&str> = text.split('-').collect();
    groups.len() == 5
        && groups
            .iter()
            .zip([8, 4, 4, 4, 12])
            .all(|(group, length)| group.len() == length && group.bytes().all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f')))
}

/// Whether `name` is one of the package managers an install may use (rule 49).
pub fn is_manager(name: &str) -> bool {
    matches!(name, "brew" | "brew-cask" | "npm")
}

/// Whether `name` is a package of `manager`'s own registry and nothing else: Homebrew's formulae and casks are lowercase words with `@`, `+`,
/// `.`, `_` and `-`, and npm's are the same without `@` and `+`, with an optional `@scope/` first. No version, tag, tap, URL or path.
pub fn is_package(manager: &str, name: &str) -> bool {
    let word = |text: &str, extra: &str| {
        (1..=64).contains(&text.len())
            && text.starts_with(|c: char| c.is_ascii_lowercase() || c.is_ascii_digit())
            && text.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || extra.contains(c))
            && !text.contains("..")
    };
    match manager {
        "brew" | "brew-cask" => word(name, "@+._-"),
        // A name that ends like a tarball is a file to npm, not a registry package.
        "npm" if [".tgz", ".tar", ".gz"].iter().any(|ending| name.ends_with(ending)) => false,
        "npm" => match name.strip_prefix('@') {
            Some(scoped) => scoped.split_once('/').is_some_and(|(scope, package)| word(scope, "._-") && word(package, "._-")),
            None => word(name, "._-"),
        },
        _ => false,
    }
}

fn is_host_char(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '.' || c == '-'
}

fn is_url(text: &str) -> bool {
    let Some(rest) = text.strip_prefix("https://") else { return false };
    let host_end = rest.find(|c: char| !is_host_char(c)).unwrap_or(rest.len());
    let (host, mut after) = rest.split_at(host_end);
    let label = |label: &str| {
        let bytes = label.as_bytes();
        (1..=63).contains(&bytes.len())
            && bytes.first().is_some_and(u8::is_ascii_alphanumeric)
            && bytes.last().is_some_and(u8::is_ascii_alphanumeric)
            && bytes.iter().all(|byte| byte.is_ascii_alphanumeric() || *byte == b'-')
    };
    if text.len() > MAX_URL || host.is_empty() || host.len() > 253 || !host.split('.').all(label) {
        return false;
    }
    if let Some(port_and_rest) = after.strip_prefix(':') {
        let digits = port_and_rest.find(|c: char| !c.is_ascii_digit()).unwrap_or(port_and_rest.len());
        let (port, rest) = port_and_rest.split_at(digits);
        if !(1..=5).contains(&port.len()) || port.starts_with('0') || !port.parse::<u32>().is_ok_and(|port| port <= 65_535) {
            return false;
        }
        after = rest;
    }
    after.is_empty() || (after.starts_with(['/', '?', '#']) && after.bytes().all(|byte| (0x21..=0x7e).contains(&byte)))
}

fn days_in(year: u32, month: u32) -> u32 {
    match month {
        2 if (year.is_multiple_of(4) && !year.is_multiple_of(100)) || year.is_multiple_of(400) => 29,
        2 => 28,
        4 | 6 | 9 | 11 => 30,
        _ => 31,
    }
}

// Digits only, so `+1` or ` 1` never pass as a number the way `parse` would take them.
fn digits(text: &str) -> Option<u32> {
    if text.is_empty() || !text.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    text.parse().ok()
}

fn is_date(text: &str) -> bool {
    let bytes = text.as_bytes();
    if bytes.len() != 10 || bytes[4] != b'-' || bytes[7] != b'-' {
        return false;
    }
    let (Some(year), Some(month), Some(day)) = (digits(&text[..4]), digits(&text[5..7]), digits(&text[8..])) else { return false };
    year >= 1 && (1..=12).contains(&month) && (1..=days_in(year, month)).contains(&day)
}

fn is_local_time(text: &str) -> bool {
    let bytes = text.as_bytes();
    if bytes.len() != 16 || bytes[10] != b'T' || bytes[13] != b':' {
        return false;
    }
    let (Some(hour), Some(minute)) = (digits(&text[11..13]), digits(&text[14..])) else { return false };
    is_date(&text[..10]) && hour <= 23 && minute <= 59
}

// Two to six menu titles joined by ` > `, such as `File > New Note`.
fn is_menu_path(text: &str) -> bool {
    let titles = || text.split(" > ");
    is_line(text, 200) && (2..=6).contains(&titles().count()) && titles().all(|title| !title.is_empty() && !title.starts_with(' ') && !title.ends_with(' '))
}

#[cfg(test)]
mod tests {
    use serde_json::{Value, json};

    use super::{Floor as F, Locked as L, OPS, OpClass as C, Refused, check_args, classify, find, integer, is_attached, is_url, summarize, url_host};

    #[test]
    fn code_ask_is_a_change_on_a_run_alone_with_no_floor_no_folder_and_the_third_from_the_last() {
        let op = find("code_ask").expect("the op");
        assert_eq!((op.class, op.floor, op.locked, op.budget_ms), (C::Change, F::None, L::Works, 10_000));
        assert_eq!(
            OPS.iter().position(|op| op.name == "code_ask"),
            Some(OPS.len() - 15),
            "only `code_session_picture`, `code_attach_eight`, `code_session_once` `code_folder_list`, `code_session_resume` and `code_session_name` follow it"
        );
        assert!(check_args("code_ask", &json!({ "run": "r0123456789abcdef" })).is_ok());
        for bad in [
            json!({}),
            json!({ "run": "x" }),
            json!({ "run": "r0123456789abcdef", "mode": "default" }),
            json!({ "session": "00000000-0000-4000-8000-000000000001" }),
        ] {
            assert_eq!(check_args("code_ask", &bad).map(|_| ()), Err(Refused::InvalidArgs), "{bad}");
        }
    }

    #[test]
    fn the_folders_to_start_in_take_no_argument_and_a_send_takes_only_the_modes_and_models_it_names() {
        assert_eq!(OPS.iter().position(|op| op.name == "code_session_release"), Some(OPS.len() - 6), "appended last, as an op is");
        assert_eq!(OPS.iter().position(|op| op.name == "code_peer_allow"), Some(OPS.len() - 7));
        assert_eq!(OPS.iter().position(|op| op.name == "code_session_first"), Some(OPS.len() - 8));
        assert_eq!(OPS.iter().position(|op| op.name == "code_session_name"), Some(OPS.len() - 9));
        assert_eq!(OPS.iter().position(|op| op.name == "code_session_resume"), Some(OPS.len() - 10), "the carrying on of an ended session before it");
        assert_eq!(OPS.iter().position(|op| op.name == "code_folder_list"), Some(OPS.len() - 11), "the folder listing before it");
        assert_eq!(OPS.iter().position(|op| op.name == "code_session_once"), Some(OPS.len() - 12), "the send-once marker before that");
        assert_eq!(OPS.iter().position(|op| op.name == "code_attach_eight"), Some(OPS.len() - 13), "the attach count before it");
        assert_eq!(OPS.iter().position(|op| op.name == "code_session_picture"), Some(OPS.len() - 14), "the transcript's picture before that");
        assert_eq!(OPS.iter().position(|op| op.name == "code_ask"), Some(OPS.len() - 15), "the run's ask before that");
        assert_eq!(OPS.iter().position(|op| op.name == "code_session_fork"), Some(OPS.len() - 16), "the copy of a session just before that");
        assert_eq!(OPS.iter().position(|op| op.name == "code_session_attach"), Some(OPS.len() - 17), "the files of the person's typed words before that");
        assert_eq!(OPS.iter().position(|op| op.name == "code_session_type"), Some(OPS.len() - 18), "after the one before it, which has not moved");
        assert_eq!(OPS.iter().position(|op| op.name == "code_session_follow"), Some(OPS.len() - 19), "and the one before it has not moved");
        assert_eq!(OPS.iter().position(|op| op.name == "code_attach"), Some(OPS.len() - 20), "nor the one before that");
        assert_eq!(OPS.iter().position(|op| op.name == "code_folders"), Some(OPS.len() - 21), "nor the one before that");
        assert!(find("code_folders").expect("the op").args.is_empty());
        assert!(check_args("code_folders", &json!({})).is_ok());
        assert!(check_args("code_folders", &json!({ "folder": "~/a" })).is_err());
        let base = json!({ "run": "r0123456789abcdef", "folder": "~/a", "text": "go" });
        let with = |members: serde_json::Value| {
            let mut args = base.clone();
            args.as_object_mut().expect("an object").extend(members.as_object().expect("an object").clone());
            check_args("code_send", &args).map(|_| ())
        };
        assert!(with(json!({ "mode": "acceptEdits", "model": "opus" })).is_ok());
        for bypass in ["bypassPermissions", "plan", "auto", "dontAsk", ""] {
            assert!(with(json!({ "mode": bypass })).is_err(), "{bypass:?}");
        }
        assert!(with(json!({ "model": "opus\n" })).is_err(), "a model name is one word");
    }

    fn attach_args() -> serde_json::Value {
        json!({
            "run": "r0123456789abcdef",
            "folder": "~/a",
            "attach": "pic_1-A",
            "kind": "image",
            "name": "shot.png",
            "part": 1,
            "parts": 2,
            "total": 20_000,
            "data": "iVBORw0KGgo"
        })
    }

    #[test]
    fn a_follow_is_a_see_in_the_folders_that_takes_the_session_alone_and_reads_the_folder_of_it_as_a_read_does() {
        let op = find("code_session_follow").expect("the op");
        assert_eq!((op.class.name(), op.floor.name(), op.locked.name(), op.budget_ms, op.target), ("see", "none", "works", 15_000, super::Target::Folders));
        assert_eq!(op.args.iter().map(|arg| (arg.name, arg.required)).collect::<Vec<_>>(), [("session", true)]);
        let session = "0123456789abcdef";
        assert_eq!(op.folder_paths(json!({ "session": session }).as_object().expect("an object")), 1, "the session's folder, as for a read");
        assert!(!op.runs_program() && !op.person_only);
        assert!(check_args("code_session_follow", &json!({ "session": "11111111-2222-4333-8444-555555555555" })).is_ok());
        for bad in [json!({}), json!({ "session": "x" }), json!({ "session": "11111111-2222-4333-8444-555555555555", "after": 1 })] {
            assert_eq!(check_args("code_session_follow", &bad).map(|_| ()), Err(Refused::InvalidArgs), "{bad}");
        }
    }

    // The one predicate for the ops that reach a session a run of this host writes (`call_paths` and the executors ask it): the person's own ops, never the model's.
    #[test]
    fn reaches_own_runs_is_person_only() {
        let admitted: Vec<&str> = OPS.iter().filter(|op| op.reaches_own_runs()).map(|op| op.name).collect();
        assert_eq!(
            admitted,
            [
                "code_session_read",
                "code_file_read",
                "code_session_type",
                "code_session_attach",
                "code_folder_list",
                "code_session_name",
                "code_session_title",
                "code_file_find"
            ]
        );
        for op in OPS.iter().filter(|op| op.reaches_own_runs()) {
            assert!(
                op.person_only
                    || matches!(
                        op.name,
                        "code_session_read" | "code_session_name" | "code_session_title" | "code_file_read" | "code_folder_list" | "code_file_find"
                    ),
                "{} is neither the person's alone nor a read or rename",
                op.name
            );
            assert!(op.args.iter().any(|arg| arg.name == "session"), "{} names a session", op.name);
        }
        for name in [
            "code_session_send",
            "code_sessions",
            "code_search",
            "code_session_follow",
            "code_session_picture",
            "code_session_release",
            "code_send",
            "code_run",
        ] {
            assert!(find(name).is_some_and(|op| !op.reaches_own_runs()), "{name} must not reach a host's own runs");
        }
    }

    // Rule 64, change `host-person-typed-words`: the person's typed words are `code_session_send`'s row and arguments, and the person's alone.
    #[test]
    fn the_persons_typed_words_are_a_sends_row_and_arguments_and_the_persons_alone() {
        let (send, typed) = (find("code_session_send").expect("the op"), find("code_session_type").expect("the op"));
        let row =
            |op: &super::Op| (op.class, op.floor, op.locked, op.budget_ms, op.target, op.args.iter().map(|arg| (arg.name, arg.required)).collect::<Vec<_>>());
        // The same row and the same arguments, but for `asked` (change `host-send-asked`): a send alone takes it, last, and never moves a position given.
        let (mut kept, mut own) = (row(send), row(typed));
        assert_eq!(kept.5.pop(), Some(("asked", false)), "`asked` is the send's last argument, optional");
        assert_eq!(own.5.pop(), Some(("confirmed", false)), "`confirmed` is the last, optional: the passkey check that `allow` needs");
        assert_eq!(own.5.pop(), Some(("allow", false)), "`allow` is the typed words' last argument, optional (change `host-sessions-are-claudes`)");
        assert_eq!(own.5.pop(), Some(("person", false)), "`person` is the one before it, optional (change `host-words-by-person`)");
        assert_eq!(kept, own, "the same row and the same arguments");
        assert!(typed.person_only && !send.person_only, "only the typed words are the person's own");
        assert!(typed.runs_program() && send.runs_program(), "each starts the words in a program: no grant covers it");
        let args = json!({ "session": "11111111-2222-4333-8444-555555555555", "folder": "~/a", "text": "go" });
        assert_eq!(typed.folder_paths(args.as_object().expect("an object")), send.folder_paths(args.as_object().expect("an object")));
        assert!(find("code_session_attach").is_some_and(|op| op.person_only), "the files that go with the person's typed words are the person's alone too");
        assert!(check_args("code_session_type", &args).is_ok());
        for bad in
            [json!({}), json!({ "session": "x", "folder": "~/a", "text": "go" }), json!({ "session": "11111111-2222-4333-8444-555555555555", "folder": "~/a" })]
        {
            assert_eq!(check_args("code_session_type", &bad).map(|_| ()), Err(Refused::InvalidArgs), "{bad}");
        }
    }

    // Change `host-sessions-are-claudes`: `allow` (the person allowed messages from Sylo, after their device's passkey check) belongs to the typed words alone, and only
    // with the key the held words go under and `person`; never with a check or files.
    #[test]
    fn allow_is_a_flag_of_the_typed_words_with_a_key_and_person_alone() {
        let session = "11111111-2222-4333-8444-555555555555";
        let args = |extra: Value| {
            let mut args = json!({ "session": session, "folder": "~/a", "text": "go" });
            args.as_object_mut().expect("an object").extend(extra.as_object().expect("an object").clone());
            args
        };
        assert!(check_args("code_session_type", &args(json!({ "person": true, "key": "send-key-0001", "allow": true, "confirmed": "passkey" }))).is_ok());
        for bad in [
            json!({ "allow": true }),
            json!({ "allow": true, "person": true }),
            json!({ "allow": true, "key": "send-key-0001" }),
            json!({ "allow": true, "person": true, "key": "send-key-0001" }),
            json!({ "person": true, "key": "send-key-0001", "confirmed": "passkey" }),
            json!({ "allow": true, "person": true, "key": "send-key-0001", "confirmed": "yes" }),
            json!({ "allow": true, "person": true, "key": "send-key-0001", "confirmed": "passkey", "check": true }),
            json!({ "allow": false, "person": true, "key": "send-key-0001" }),
        ] {
            assert_eq!(check_args("code_session_type", &args(bad.clone())).map(|_| ()), Err(Refused::InvalidArgs), "{bad}");
        }
        assert_eq!(
            check_args("code_session_send", &args(json!({ "allow": true, "key": "send-key-0001" }))).map(|_| ()),
            Err(Refused::InvalidArgs),
            "never the model's send"
        );
    }

    // Change `host-words-by-person`: `person` is a flag of the typed words alone, true or left out.
    #[test]
    fn person_is_a_flag_of_the_typed_words_alone() {
        let session = "11111111-2222-4333-8444-555555555555";
        let args = |extra: Value| {
            let mut args = json!({ "session": session, "folder": "~/a", "text": "go" });
            args.as_object_mut().expect("an object").extend(extra.as_object().expect("an object").clone());
            args
        };
        assert!(check_args("code_session_type", &args(json!({ "person": true }))).is_ok());
        assert!(check_args("code_session_type", &args(json!({ "person": true, "key": "send-key-0001" }))).is_ok());
        assert_eq!(check_args("code_session_type", &args(json!({ "person": false }))).map(|_| ()), Err(Refused::InvalidArgs));
        assert_eq!(check_args("code_session_send", &args(json!({ "person": true }))).map(|_| ()), Err(Refused::InvalidArgs));
        assert_eq!(
            check_args("code_send", &json!({ "run": "r0123456789abcdef", "folder": "~/a", "text": "go", "person": true })).map(|_| ()),
            Err(Refused::InvalidArgs)
        );
    }

    // Rule 64, change `host-send-asked` (H4): `asked` is a flag of `code_session_send` alone, last, true or left out, and a host that predates it refuses it.
    #[test]
    fn asked_is_a_flag_of_a_send_alone_and_the_last_of_its_arguments() {
        let send = find("code_session_send").expect("the op");
        let names: Vec<&str> = send.args.iter().map(|arg| arg.name).collect();
        assert_eq!(names, ["session", "folder", "text", "attached", "key", "check", "asked"], "positions already given do not move");
        let session = "11111111-2222-4333-8444-555555555555";
        let args = |extra: Value| {
            let mut args = json!({ "session": session, "folder": "~/a", "text": "go" });
            args.as_object_mut().expect("an object").extend(extra.as_object().expect("an object").clone());
            args
        };
        assert!(check_args("code_session_send", &args(json!({ "asked": true }))).is_ok());
        assert!(check_args("code_session_send", &args(json!({ "asked": true, "key": "send-key-0001" }))).is_ok());
        assert!(check_args("code_session_send", &args(json!({}))).is_ok(), "without it, as ever");
        assert_eq!(check_args("code_session_send", &args(json!({ "asked": false }))).map(|_| ()), Err(Refused::InvalidArgs), "a flag is true or left out");
        assert_eq!(check_args("code_session_send", &args(json!({ "asked": "yes" }))).map(|_| ()), Err(Refused::InvalidArgs));
        // No other op takes it: the person's typed words, a run's send and a start say nothing of it.
        let run = "r0123456789abcdef";
        for (name, bad) in [
            ("code_session_type", args(json!({ "asked": true }))),
            ("code_send", json!({ "run": run, "folder": "~/a", "text": "go", "asked": true })),
            ("code_run", json!({ "folder": "~/a", "text": "go", "asked": true })),
        ] {
            assert_eq!(check_args(name, &bad).map(|_| ()), Err(Refused::InvalidArgs), "{name}");
        }
    }

    #[test]
    fn a_session_attach_is_a_change_in_the_folders_for_one_session_or_one_start_and_a_send_names_what_it_carries() {
        let op = find("code_session_attach").expect("the op");
        assert_eq!((op.class.name(), op.floor.name(), op.locked.name(), op.budget_ms, op.target), ("change", "none", "works", 15_000, super::Target::Folders));
        assert!(!op.runs_program() && op.person_only, "it starts nothing, and it is the person's alone like the words it feeds");
        let part = |who: serde_json::Value| {
            let mut args =
                json!({ "folder": "~/a", "attach": "pic1", "kind": "image", "name": "shot.png", "part": 1, "parts": 1, "total": 8, "data": "iVBORw0KGgo" });
            args.as_object_mut().expect("an object").extend(who.as_object().expect("an object").clone());
            args
        };
        let session = "11111111-2222-4333-8444-555555555555";
        assert!(check_args("code_session_attach", &part(json!({ "session": session }))).is_ok());
        assert!(check_args("code_session_attach", &part(json!({ "key": "start-key-0001" }))).is_ok());
        for bad in [json!({}), json!({ "session": session, "key": "start-key-0001" }), json!({ "session": "x" }), json!({ "key": "short" })] {
            assert_eq!(check_args("code_session_attach", &part(bad.clone())).map(|_| ()), Err(Refused::InvalidArgs), "{bad}");
        }
        // The folder is the one the person approved, as for `code_session_send`.
        let args = part(json!({ "session": session }));
        assert_eq!(op.folder_paths(args.as_object().expect("an object")), 1);
        // A send, and a start, name the files they carry last and optionally; an older host would not know the member.
        for (name, last) in [("code_session_send", "attached"), ("code_run", "attached")] {
            // `code_session_send` takes its `key` and `check` after them (change `host-send-once`), so a position already given does not move.
            // `asked` (change `host-send-asked`) comes after those.
            let after = if name == "code_session_send" { 3 } else { 2 }; // `code_run` takes `session` and `words-key` after it (changes `host-sessions-are-claudes`, `start-words-key`)
            let args = find(name).map(|op| op.args).unwrap_or_default();
            assert_eq!(args.get(args.len() - 1 - after).map(|arg| (arg.name, arg.required)), Some((last, false)), "{name}");
        }
        let send = json!({ "session": session, "folder": "~/a", "text": "look", "attached": "p1,p2" });
        assert!(check_args("code_session_send", &send).is_ok());
        assert!(check_args("code_session_send", &json!({ "session": session, "folder": "~/a", "text": "look", "attached": "p1,p1" })).is_err(), "none twice");
        // The files of a start are held under its key: `attached` without one is no call, and the mode that asks nothing is still Claude Code's alone.
        let start = |extra: Value| {
            let mut args = json!({ "folder": "~/a", "text": "look" });
            args.as_object_mut().expect("an object").extend(extra.as_object().expect("an object").clone());
            check_args("code_run", &args).map(|_| ())
        };
        assert!(start(json!({ "key": "start-key-0001", "attached": "p1" })).is_ok());
        assert_eq!(start(json!({ "attached": "p1" })), Err(Refused::InvalidArgs));
        assert!(start(json!({})).is_ok());
        assert_eq!(start(json!({ "mode": "bypassPermissions", "program": "codex" })), Err(Refused::InvalidArgs));
    }

    #[test]
    fn a_fork_is_a_change_in_the_folders_that_starts_a_program_in_the_sessions_folder_and_names_the_session_and_the_words() {
        let op = find("code_session_fork").expect("the op");
        assert_eq!((op.class.name(), op.floor.name(), op.locked.name(), op.budget_ms, op.target), ("change", "none", "works", 30_000, super::Target::Folders));
        assert_eq!(
            op.args.iter().map(|arg| (arg.name, arg.required)).collect::<Vec<_>>(),
            [("session", true), ("folder", true), ("text", true), ("mode", false), ("model", false), ("key", false), ("attached", false)]
        );
        assert_eq!(op.folder_paths(json!({ "folder": "~/a" }).as_object().expect("an object")), 1, "the folder it starts in");
        assert!(op.runs_program() && !op.person_only, "a program starts: its Ask is never covered by a grant");
        let session = "11111111-2222-4333-8444-555555555555";
        assert!(
            check_args(
                "code_session_fork",
                &json!({ "session": session, "folder": "~/a", "text": "go on", "model": "claude-opus-5-5", "mode": "acceptEdits" })
            )
            .is_ok()
        );
        // The files of a copy are held under its key: `attached` without one is no call.
        let with_files = |extra: Value| {
            check_args(
                "code_session_fork",
                &json!({ "session": session, "folder": "~/a", "text": "go on" })
                    .as_object()
                    .cloned()
                    .map(|mut args| {
                        args.extend(extra.as_object().expect("an object").clone());
                        Value::Object(args)
                    })
                    .expect("an object"),
            )
            .map(|_| ())
        };
        assert!(with_files(json!({ "key": "start-key-0001", "attached": "p1" })).is_ok());
        assert_eq!(with_files(json!({ "attached": "p1" })), Err(Refused::InvalidArgs));
        for bad in [
            json!({ "folder": "~/a", "text": "go on" }),
            json!({ "session": session, "text": "go on" }),
            json!({ "session": "x", "folder": "~/a", "text": "go on" }),
            json!({ "session": session, "folder": "~/a", "text": "go on", "program": "codex" }),
            json!({ "session": session, "folder": "~/a", "text": "go on", "resume": session }),
        ] {
            assert_eq!(check_args("code_session_fork", &bad).map(|_| ()), Err(Refused::InvalidArgs), "{bad}");
        }
    }

    #[test]
    fn a_resume_is_a_fork_s_call_that_carries_an_ended_session_on_as_itself_and_is_the_last_op_of_the_table() {
        let op = find("code_session_resume").expect("the op");
        assert_eq!((op.class.name(), op.floor.name(), op.locked.name(), op.budget_ms, op.target), ("change", "none", "works", 30_000, super::Target::Folders));
        assert_eq!(
            op.args.iter().map(|arg| (arg.name, arg.required)).collect::<Vec<_>>(),
            [("session", true), ("folder", true), ("text", true), ("mode", false), ("model", false), ("key", false), ("attached", false), ("takeover", false)]
        );
        assert_eq!(op.folder_paths(json!({ "folder": "~/a" }).as_object().expect("an object")), 1, "the folder it starts in");
        assert!(op.runs_program() && !op.person_only);
        assert!(
            check_args("code_session_resume", &json!({ "session": "11111111-2222-4333-8444-555555555555", "folder": "~/a", "text": "x", "takeover": true }))
                .is_ok()
        );
        assert_eq!(
            OPS.iter().position(|op| op.name == "code_session_resume"),
            Some(OPS.len() - 10),
            "only `code_session_name`, `code_session_first`, `code_peer_allow`, `code_session_release` and `code_session_runs` follow it"
        );
        let session = "11111111-2222-4333-8444-555555555555";
        assert!(
            check_args(
                "code_session_resume",
                &json!({ "session": session, "folder": "~/a", "text": "go on", "model": "claude-opus-5-5", "key": "resume-key-0001" })
            )
            .is_ok()
        );
        assert_eq!(
            check_args("code_session_resume", &json!({ "session": session, "folder": "~/a", "text": "go on", "attached": "p1" })).map(|_| ()),
            Err(Refused::InvalidArgs),
            "files are held under the call's key"
        );
        for bad in [
            json!({ "folder": "~/a", "text": "go on" }),
            json!({ "session": "x", "folder": "~/a", "text": "go on" }),
            json!({ "session": session, "folder": "~/a", "text": "go on", "resume": session }),
            json!({ "session": session, "folder": "~/a", "text": "go on", "program": "codex" }),
        ] {
            assert_eq!(check_args("code_session_resume", &bad).map(|_| ()), Err(Refused::InvalidArgs), "{bad}");
        }
    }

    #[test]
    fn a_name_call_is_a_change_in_the_sessions_folder_that_starts_no_program_and_is_the_last_op() {
        let op = find("code_session_name").expect("the op");
        assert_eq!((op.class.name(), op.floor.name(), op.locked.name(), op.budget_ms, op.target), ("change", "none", "works", 10_000, super::Target::Folders));
        assert_eq!(op.args.iter().map(|arg| (arg.name, arg.required)).collect::<Vec<_>>(), [("session", true), ("folder", true), ("name", true)]);
        assert_eq!(op.folder_paths(json!({ "folder": "~/a" }).as_object().expect("an object")), 1);
        assert!(!op.runs_program() && !op.person_only);
        assert_eq!(OPS.iter().position(|op| op.name == "code_session_release"), Some(OPS.len() - 6));
        let session = "11111111-2222-4333-8444-555555555555";
        assert!(check_args("code_session_name", &json!({ "session": session, "folder": "~/a", "name": "Plan the move" })).is_ok());
        for bad in [
            json!({ "folder": "~/a", "name": "x" }),
            json!({ "session": "x", "folder": "~/a", "name": "x" }),
            json!({ "session": session, "name": "x" }),
            json!({ "session": session, "folder": "~/a" }),
            json!({ "session": session, "folder": "~/a", "name": "two\nlines" }),
            json!({ "session": session, "folder": "~/a", "name": "x".repeat(81) }),
            json!({ "session": session, "folder": "~/a", "name": "x", "text": "y" }),
        ] {
            assert_eq!(check_args("code_session_name", &bad).map(|_| ()), Err(Refused::InvalidArgs), "{bad}");
        }
    }

    #[test]
    fn an_attach_call_is_a_change_in_the_folders_with_the_arguments_in_this_order() {
        let op = find("code_attach").expect("the op");
        assert_eq!((op.class.name(), op.floor.name(), op.locked.name(), op.budget_ms, op.target), ("change", "none", "works", 15_000, super::Target::Folders));
        assert_eq!(
            op.args.iter().map(|arg| (arg.name, arg.required)).collect::<Vec<_>>(),
            [
                ("run", true),
                ("folder", true),
                ("attach", true),
                ("kind", true),
                ("name", true),
                ("part", true),
                ("parts", true),
                ("total", true),
                ("data", true)
            ]
        );
        assert_eq!(op.path_args().collect::<Vec<_>>(), ["folder"]);
        assert_eq!(op.folder_paths(attach_args().as_object().expect("an object")), 1, "the run's folder is the one the host reads, as for a send");
        assert!(!op.runs_program(), "it starts nothing");
        assert!(check_args("code_attach", &attach_args()).is_ok());
        let with = |members: serde_json::Value| {
            let mut args = attach_args();
            args.as_object_mut().expect("an object").extend(members.as_object().expect("an object").clone());
            check_args("code_attach", &args).map(|_| ())
        };
        // Every member is needed and nothing else is taken.
        for name in ["run", "folder", "attach", "kind", "name", "part", "parts", "total", "data"] {
            let mut args = attach_args();
            args.as_object_mut().expect("an object").remove(name);
            assert_eq!(check_args("code_attach", &args).map(|_| ()), Err(Refused::InvalidArgs), "without {name}");
        }
        assert!(with(json!({ "extra": "x" })).is_err());
        // The attach id: 1 to 64 characters of letters, digits, `_` and `-`.
        for good in ["a", "A9_-z", &"x".repeat(64)] {
            assert!(with(json!({ "attach": good })).is_ok(), "{good}");
        }
        for bad in ["", "a b", "a.b", "a/b", "../x", "é", "a\n", &"x".repeat(65)] {
            assert!(with(json!({ "attach": bad })).is_err(), "{bad:?}");
        }
        // The kind is one of three.
        for bad in ["Image", "video", "", "image,pdf"] {
            assert!(with(json!({ "kind": bad })).is_err(), "{bad:?}");
        }
        for good in ["image", "pdf", "text"] {
            assert!(with(json!({ "kind": good })).is_ok(), "{good}");
        }
        // The name is one line of up to 120 code points: no control character, no line break.
        assert!(with(json!({ "name": "x".repeat(120) })).is_ok());
        for bad in [
            "".to_owned(),
            "x".repeat(121),
            String::from("a\nb"),
            String::from("a\tb"),
            String::from("a\u{7}b"),
            String::from("a\u{202e}b"),
            String::from("a\u{2028}b"),
        ] {
            assert!(with(json!({ "name": bad })).is_err(), "{bad:?}");
        }
        // The numbers: a part and a count of 1 to 295, a total of 1 to 4 MiB. Whether part is within parts is for the stage, which counts bytes.
        for (member, good, bad) in [("part", [1, 295], [0, 296]), ("parts", [1, 295], [0, 296]), ("total", [1, 4_194_304], [0, 4_194_305])] {
            for value in good {
                assert!(with(json!({ member: value })).is_ok(), "{member} {value}");
            }
            for value in bad {
                assert!(with(json!({ member: value })).is_err(), "{member} {value}");
            }
        }
        assert!(with(json!({ "part": "1" })).is_err() && with(json!({ "part": 1.5 })).is_err());
        // The data: base64url without padding, 1 to 19000 characters.
        assert!(with(json!({ "data": "A".repeat(19_000) })).is_ok());
        for bad in
            ["".to_owned(), "A".repeat(19_001), String::from("AAAA=="), String::from("AA+/"), String::from("AA AA"), String::from("AAA\n"), String::from("é")]
        {
            assert!(with(json!({ "data": bad })).is_err(), "{:?}", bad.chars().take(12).collect::<String>());
        }
    }

    #[test]
    fn a_send_names_the_attachments_it_carries_as_up_to_eight_distinct_ids_after_everything_else() {
        let op = find("code_send").expect("the op");
        // Then the `key` and the `check` of change `host-send-once`: a position already given does not move.
        assert_eq!(op.args.get(op.args.len() - 3).map(|arg| (arg.name, arg.required)), Some(("attached", false)), "placed after everything else, and optional");
        let with = |attached: &str| {
            let args = json!({ "run": "r0123456789abcdef", "folder": "~/a", "text": "look", "attached": attached });
            check_args("code_send", &args).map(|_| ())
        };
        let longest = ["a", "b", "c", "d", "e", "f", "g", "h"].map(|each| each.repeat(64)).join(",");
        for good in ["a", "a,b", "a,b,c,d", "a,b,c,d,e", "a,b,c,d,e,f,g,h", "pic_1,Pic-2,x", &longest] {
            assert!(with(good).is_ok(), "{good}");
        }
        // Eight are taken (change `host-attach-eight`), a ninth is not.
        for bad in ["", ",", "a,", ",a", "a,,b", "a,b,c,d,e,f,g,h,i", "a,a", "a, b", " a", "a ", "a,b ", "a b", "a.b", "a\n", &"x".repeat(65), "a,b,a"] {
            assert!(with(bad).is_err(), "{bad:?}");
        }
        assert_eq!(longest.len(), 519, "the longest list is 519 characters");
        assert!(is_attached("a,b,c,d,e,f,g,h") && !is_attached("a,b,c,d,e,f,g,h,i"), "the check on its own: 8 are taken and 9 are not");
        assert!(!is_attached(""), "none is not a list");
        // A send without the list is the send it has always been.
        assert!(check_args("code_send", &json!({ "run": "r0123456789abcdef", "folder": "~/a", "text": "look" })).is_ok());
    }

    #[test]
    fn a_session_attach_takes_a_part_or_a_drop_and_code_attach_window_is_the_last_op_of_the_table() {
        let session = "11111111-2222-4333-8444-555555555555";
        let part = json!({ "session": session, "folder": "~/a", "attach": "pic1", "kind": "image", "name": "s.png", "part": 2, "parts": 3, "total": 30_000, "data": "iVBORw0KGgo" });
        assert!(check_args("code_session_attach", &part).is_ok());
        let drop = json!({ "session": session, "folder": "~/a", "attach": "pic1", "drop": true });
        assert!(check_args("code_session_attach", &drop).is_ok(), "a drop names no part");
        assert!(check_args("code_session_attach", &json!({ "key": "start-key-0001", "folder": "~/a", "attach": "pic1", "drop": true })).is_ok());
        let mut mixed = part.clone();
        mixed.as_object_mut().expect("an object").insert(String::from("drop"), json!(true));
        let mut half = drop.clone();
        half.as_object_mut().expect("an object").insert(String::from("part"), json!(1));
        let mut without = part.clone();
        without.as_object_mut().expect("an object").remove("data");
        let mut no_flag = drop.clone();
        no_flag.as_object_mut().expect("an object").insert(String::from("drop"), json!(false));
        for bad in [mixed, half, without, no_flag] {
            assert_eq!(check_args("code_session_attach", &bad).map(|_| ()), Err(Refused::InvalidArgs), "{bad}");
        }
        let op = find("code_attach_window").expect("the op");
        assert_eq!((op.class, op.floor, op.locked, op.budget_ms), (C::See, F::None, L::Works, 5_000));
        assert!(op.args.is_empty());
        assert_eq!(OPS.iter().position(|op| op.name == "code_attach_window"), Some(OPS.len() - 3), "only `code_attach_wide` and `code_file_find` follow it");
        assert!(check_args("code_attach_window", &json!({})).is_ok());
        assert_eq!(check_args("code_attach_window", &json!({ "folder": "~/a" })).map(|_| ()), Err(Refused::InvalidArgs));
    }

    #[test]
    fn code_attach_eight_is_a_see_with_no_argument_no_folder_and_no_ask_and_the_last_op_of_the_table() {
        let op = find("code_attach_eight").expect("the op");
        assert_eq!((op.class, op.floor, op.locked, op.budget_ms), (C::See, F::None, L::Works, 5_000));
        assert!(op.args.is_empty());
        assert_eq!(
            OPS.iter().position(|op| op.name == "code_attach_eight"),
            Some(OPS.len() - 13),
            "only `code_session_once`, `code_folder_list`, `code_session_resume` and `code_session_name` follow it"
        );
        assert!(check_args("code_attach_eight", &json!({})).is_ok());
        for bad in [json!({ "run": "r0123456789abcdef" }), json!({ "folder": "~/a" }), json!({ "attached": "a" })] {
            assert_eq!(check_args("code_attach_eight", &bad).map(|_| ()), Err(Refused::InvalidArgs), "{bad}");
        }
    }

    #[test]
    fn every_op_name_is_unique_and_each_send_or_delete_has_a_floor() {
        for (index, op) in OPS.iter().enumerate() {
            assert!(OPS[..index].iter().all(|other| other.name != op.name), "{} twice", op.name);
            // A send or a delete asks after outside content was read (a dynamic floor).
            if matches!(op.class, super::OpClass::Send | super::OpClass::Delete) {
                assert_eq!(op.floor, super::Floor::Dynamic, "{}", op.name);
            }
        }
    }

    #[test]
    fn a_send_may_carry_a_key_and_a_check_that_needs_it_and_the_op_that_says_so_is_the_last_of_the_table() {
        let session = "0b6f1c9e-4f5a-4e3b-9a52-3f7d2a6c8e10";
        let key = "once-key-0001";
        let sends = [
            ("code_send", json!({ "run": "r0123456789abcdef", "folder": "~/a", "text": "look" })),
            ("code_session_send", json!({ "session": session, "folder": "~/a", "text": "look" })),
            ("code_session_type", json!({ "session": session, "folder": "~/a", "text": "look" })),
        ];
        for (name, base) in sends {
            let with = |extra: Value| {
                let mut args = base.clone();
                args.as_object_mut().expect("an object").extend(extra.as_object().expect("an object").clone());
                check_args(name, &args).map(|_| ())
            };
            assert!(check_args(name, &base).is_ok(), "{name} as it has always been");
            assert!(with(json!({ "key": key })).is_ok(), "{name} with a key");
            assert!(with(json!({ "key": key, "check": true })).is_ok(), "{name} with a check under a key");
            assert!(with(json!({ "key": key, "attached": "p1" })).is_ok(), "{name} with a key and files");
            for bad in [json!({ "check": true }), json!({ "key": "short" }), json!({ "key": key, "check": false }), json!({ "key": key, "check": "yes" })] {
                assert_eq!(with(bad.clone()), Err(Refused::InvalidArgs), "{name} {bad}");
            }
        }
        let op = find("code_session_once").expect("the op");
        assert_eq!((op.class, op.floor, op.locked, op.budget_ms), (C::See, F::None, L::Works, 5_000));
        assert_eq!(OPS.iter().position(|op| op.name == "code_session_release"), Some(OPS.len() - 6), "appended last, as an op is");
        assert!(check_args("code_session_once", &json!({})).is_ok());
        assert_eq!(check_args("code_session_once", &json!({ "key": key })).map(|_| ()), Err(Refused::InvalidArgs));
    }

    #[test]
    fn a_code_session_picture_call_names_a_session_a_line_a_picture_and_a_part() {
        let op = find("code_session_picture").expect("the op");
        assert_eq!((op.class.name(), op.floor.name(), op.locked.name(), op.budget_ms, op.person_only), ("see", "none", "works", 20_000, false));
        assert_eq!(
            OPS.iter().position(|op| op.name == "code_session_picture"),
            Some(OPS.len() - 14),
            "an op's place in the table never moves: only `code_attach_eight`, `code_session_once`, `code_folder_list`, `code_session_resume` and `code_session_name` follow it"
        );
        let session = "0b6f1c9e-4f5a-4e3b-9a52-3f7d2a6c8e10";
        for args in [
            json!({"session": session, "line": 1, "n": 1, "part": 1}),
            json!({"session": session, "line": 1_000_000, "n": 12, "part": 295}),
            json!({"session": session, "line": 320_678.0, "n": 1, "part": 2.0}),
        ] {
            assert!(check_args("code_session_picture", &args).is_ok(), "{args}");
        }
        for args in [
            json!({"session": session, "line": 0, "n": 1, "part": 1}),
            json!({"session": session, "line": 1_000_001, "n": 1, "part": 1}),
            json!({"session": session, "line": 1, "n": 13, "part": 1}),
            json!({"session": session, "line": 1, "n": 0, "part": 1}),
            json!({"session": session, "line": 1, "n": 1, "part": 296}),
            json!({"session": session, "line": 1, "n": 1, "part": 0}),
            json!({"session": session, "line": 1, "n": 1}),
            json!({"session": session, "n": 1, "part": 1}),
            json!({"line": 1, "n": 1, "part": 1}),
            json!({"run": "r0123456789abcdef", "line": 1, "n": 1, "part": 1}),
            // A path is never the call's.
            json!({"session": session, "line": 1, "n": 1, "part": 1, "path": "~/a.png"}),
            json!({"session": session, "line": "1", "n": 1, "part": 1}),
            json!({"session": session, "line": 1.5, "n": 1, "part": 1}),
        ] {
            assert_eq!(check_args("code_session_picture", &args).err(), Some(Refused::InvalidArgs), "{args}");
        }
        assert_eq!(op.folder_paths(&serde_json::Map::new()), 1);
    }

    #[test]
    fn a_code_file_call_names_a_run_or_a_session_and_a_part_of_one_to_295() {
        let op = find("code_file_read").expect("the op");
        assert_eq!((op.class.name(), op.floor.name(), op.locked.name(), op.budget_ms), ("see", "none", "works", 20_000));
        let session = "0b6f1c9e-4f5a-4e3b-9a52-3f7d2a6c8e10";
        for args in [
            json!({"run": "r0123456789abcdef", "path": "/Users/ana/proj/a.png", "part": 1}),
            json!({"session": session, "path": "~/proj/notes.md", "part": 295}),
            json!({"session": session, "path": "~/proj/notes.md", "part": 2.0}),
        ] {
            assert!(check_args("code_file_read", &args).is_ok(), "{args}");
        }
        for args in [
            json!({"path": "~/a.png", "part": 1}),
            json!({"run": "r0123456789abcdef", "session": session, "path": "~/a.png", "part": 1}),
            json!({"run": "r0123456789abcdef", "path": "~/a.png", "part": 0}),
            json!({"run": "r0123456789abcdef", "path": "~/a.png", "part": 296}),
            json!({"run": "r0123456789abcdef", "path": "~/a.png"}),
            json!({"run": "r0123456789abcdef", "part": 1}),
            json!({"run": "r0123456789abcdef", "path": "~/../a.png", "part": 1}),
            json!({"run": "r0123456789abcdef", "path": "a.png", "part": 1}),
            json!({"run": "r0123456789abcdef", "path": "~/a.png", "part": 1, "ask": true}),
            json!({"run": "r0123456789abcdef", "path": "~/a.png", "part": 1, "folder": "~/proj"}),
            json!({"run": "r0123456789abcdef", "path": "~/a.png", "part": 1, "to": "example.com"}),
        ] {
            assert_eq!(check_args("code_file_read", &args).err(), Some(Refused::InvalidArgs), "{args}");
        }
        let by_run = json!({"run": "r0123456789abcdef", "path": "~/a.png", "part": 1});
        let by_session = json!({"session": session, "path": "~/a.png", "part": 1});
        let folders = |args: &serde_json::Value| op.folder_paths(args.as_object().expect("arguments"));
        assert_eq!((folders(&by_run), folders(&by_session)), (0, 1), "a session's folder is read against the settings, a run's is its own");
    }

    #[test]
    fn a_file_find_call_names_a_run_or_a_session_and_a_bare_file_name_and_is_the_last_op() {
        let op = find("code_file_find").expect("the op");
        assert_eq!((op.class.name(), op.floor.name(), op.locked.name(), op.budget_ms, op.person_only), ("see", "none", "works", 10_000, false));
        assert_eq!(OPS.iter().position(|op| op.name == "code_file_find"), Some(OPS.len() - 1), "appended last: nothing follows it");
        assert!(op.reaches_own_runs(), "a run of this host's own is one it reaches");
        let session = "0b6f1c9e-4f5a-4e3b-9a52-3f7d2a6c8e10";
        let long = "n".repeat(255);
        for args in [
            json!({"run": "r0123456789abcdef", "name": "plan.md"}),
            json!({"session": session, "name": "Makefile"}),
            json!({"session": session, "name": "a b (1).txt"}),
            json!({"session": session, "name": long}),
        ] {
            assert!(check_args("code_file_find", &args).is_ok(), "{args}");
        }
        let too_long = "n".repeat(256);
        for args in [
            json!({"name": "plan.md"}),
            json!({"run": "r0123456789abcdef", "session": session, "name": "plan.md"}),
            json!({"run": "r0123456789abcdef"}),
            json!({"run": "r0123456789abcdef", "name": ""}),
            json!({"run": "r0123456789abcdef", "name": "a/plan.md"}),
            json!({"run": "r0123456789abcdef", "name": "a\\plan.md"}),
            json!({"run": "r0123456789abcdef", "name": "/plan.md"}),
            json!({"run": "r0123456789abcdef", "name": "."}),
            json!({"run": "r0123456789abcdef", "name": ".."}),
            json!({"run": "r0123456789abcdef", "name": ".env"}),
            json!({"run": "r0123456789abcdef", "name": "pl\nan.md"}),
            json!({"run": "r0123456789abcdef", "name": "pl\u{0}an.md"}),
            json!({"run": "r0123456789abcdef", "name": too_long}),
            json!({"run": "r0123456789abcdef", "name": 7}),
            json!({"run": "r0123456789abcdef", "name": "plan.md", "path": "~/proj"}),
            json!({"run": "r0123456789abcdef", "name": "plan.md", "limit": 5}),
        ] {
            assert_eq!(check_args("code_file_find", &args).err(), Some(Refused::InvalidArgs), "{args}");
        }
        let folders = |args: serde_json::Value| op.folder_paths(args.as_object().expect("arguments"));
        assert_eq!((folders(json!({"run": "r0123456789abcdef", "name": "a"})), folders(json!({"session": session, "name": "a"}))), (0, 1));
        assert!(super::is_file_name("é.md"));
        assert!(!super::is_file_name(&"é".repeat(128)), "255 bytes, not characters");
    }

    #[test]
    fn a_folder_list_call_names_a_run_or_a_session_a_path_and_one_to_200_entries_and_is_the_last_op() {
        let op = find("code_folder_list").expect("the op");
        assert_eq!((op.class.name(), op.floor.name(), op.locked.name(), op.budget_ms, op.person_only), ("see", "none", "works", 20_000, false));
        assert_eq!(
            OPS.iter().position(|op| op.name == "code_folder_list"),
            Some(OPS.len() - 11),
            "only `code_session_resume`, `code_session_name` and the later appended ops follow it"
        );
        let session = "0b6f1c9e-4f5a-4e3b-9a52-3f7d2a6c8e10";
        for args in [
            json!({"run": "r0123456789abcdef", "path": "/Users/ana/proj/src", "limit": 200}),
            json!({"session": session, "path": "~/proj/src", "limit": 1}),
            json!({"session": session, "path": "~/proj/src", "limit": 20.0}),
        ] {
            assert!(check_args("code_folder_list", &args).is_ok(), "{args}");
        }
        for args in [
            json!({"path": "~/a", "limit": 10}),
            json!({"run": "r0123456789abcdef", "session": session, "path": "~/a", "limit": 10}),
            json!({"run": "r0123456789abcdef", "path": "~/a", "limit": 0}),
            json!({"run": "r0123456789abcdef", "path": "~/a", "limit": 201}),
            json!({"run": "r0123456789abcdef", "path": "~/a"}),
            json!({"run": "r0123456789abcdef", "limit": 10}),
            json!({"run": "r0123456789abcdef", "path": "~/../a", "limit": 10}),
            json!({"run": "r0123456789abcdef", "path": "a", "limit": 10}),
            json!({"run": "r0123456789abcdef", "path": "~/a", "limit": 10, "part": 1}),
            json!({"run": "r0123456789abcdef", "path": "~/a", "limit": 10, "folder": "~/proj"}),
        ] {
            assert_eq!(check_args("code_folder_list", &args).err(), Some(Refused::InvalidArgs), "{args}");
        }
        let folders = |args: serde_json::Value| op.folder_paths(args.as_object().expect("arguments"));
        assert_eq!(
            (folders(json!({"run": "r0123456789abcdef", "path": "~/a", "limit": 1})), folders(json!({"session": session, "path": "~/a", "limit": 1}))),
            (0, 1),
            "a session's folder is read against the settings, a run's is its own"
        );
    }

    #[test]
    fn a_files_bytes_call_takes_a_part_of_one_to_4710_and_ask_only_at_the_first() {
        let op = find("files_read_bytes").expect("the op");
        assert_eq!((op.class.name(), op.floor.name(), op.locked.name(), op.budget_ms), ("see", "dynamic", "works", 20_000));
        for args in [
            json!({"path": "~/Downloads/a.pdf", "part": 1}),
            json!({"path": "/Users/ana/a.png", "part": 4710}),
            json!({"path": "~/a.png", "part": 1, "ask": true}),
            json!({"path": "~/a.png", "part": 1.0, "ask": true, "to": "example.com"}),
            json!({"path": "~/a.png", "part": 2, "to": "example.com"}),
            json!({"path": "~/a.png", "part": 1, "folders": true}),
            json!({"path": "~/a.png", "part": 3, "folders": true}),
        ] {
            assert!(check_args("files_read_bytes", &args).is_ok(), "{args}");
        }
        for args in [
            json!({"path": "~/a.png"}),
            json!({"part": 1}),
            json!({"path": "~/a.png", "part": 0}),
            json!({"path": "~/a.png", "part": 4711}),
            json!({"path": "~/a.png", "part": "1"}),
            json!({"path": "~/a.png", "part": 1.5}),
            json!({"path": "~/a.png", "part": 2, "ask": true}),
            json!({"path": "~/a.png", "part": 4710, "ask": true}),
            json!({"path": "~/a.png", "part": 1, "ask": false}),
            json!({"path": "~/a.png", "part": 1, "folders": false}),
            json!({"path": "~/../a.png", "part": 1}),
            json!({"path": "a.png", "part": 1}),
            json!({"path": "~/a.png", "part": 1, "to": ""}),
            json!({"path": "~/a.png", "part": 1, "to": "x".repeat(254)}),
            json!({"path": "~/a.png", "part": 1, "extra": 1}),
        ] {
            assert_eq!(check_args("files_read_bytes", &args).err(), Some(Refused::InvalidArgs), "{args}");
        }
        assert!(check_args("files_read_bytes", &json!({"path": "~/a.png", "part": 1, "to": "x".repeat(253)})).is_ok());
    }

    // Emoji keep their presentation selector; a selector anywhere else, or twice, or from the second plane, is hidden text.
    #[test]
    fn a_prompt_may_hold_emoji_and_not_hidden_text() {
        let check = |text: &str| check_args("code_start", &json!({"folder": "~/Projects/app", "text": text})).is_ok();
        for text in ["I \u{2764}\u{fe0f} this", "Fix it \u{1f642}", "step 1\u{fe0f}\u{20e3}", "\u{00a9}\u{fe0e}", "family \u{1f468}\u{200d}\u{1f469}"] {
            assert!(check(text), "{text:?}");
        }
        for text in [
            "Fix it.\u{fe05}x",
            "Fix \u{1f642}\u{fe0f}\u{fe0f}",
            "x\u{e0101}",
            "x\u{e01f0}",
            "x\u{fff0}",
            "a\u{200e}b",
            "a\u{200f}b",
            "a\u{061c}b",
            "a\u{00ad}b",
            "a\u{3164}b",
            "a\u{034f}b",
            "a\u{fe0f}b",
            "\u{fe0f}",
            "a\u{1d173}b",
        ] {
            assert!(!check(text), "{text:?}");
        }
    }

    // Typing never commits by itself: its text holds no line break, and Return, clicks and menus have floors of their own.
    #[test]
    fn only_the_ops_the_host_reads_facts_for_have_a_dynamic_floor() {
        let dynamic: Vec<&str> = OPS.iter().filter(|op| op.floor == super::Floor::Dynamic).map(|op| op.name).collect();
        assert_eq!(
            dynamic,
            [
                "click",
                "key",
                "menu",
                "notes_delete",
                "calendar_delete",
                "mail_send",
                "messages_send",
                "whatsapp_send",
                "files_read_bytes",
                "files_write",
                "files_move",
                "files_trash"
            ]
        );
        assert_eq!(classify("type").map(|op| op.floor), Some(super::Floor::None));
        assert_eq!(check_args("type", &json!({"app": "Messages", "text": "See you\nat 8"})).err(), Some(Refused::InvalidArgs));
    }

    #[test]
    fn names_from_the_wire_match_exactly() {
        for name in ["Look", "toString", "__proto__", "", "status ", "constructor"] {
            assert_eq!(find(name).map(|op| op.name), None, "{name}");
            assert_eq!(classify(name), None);
            assert_eq!(check_args(name, &json!({})).err(), Some(Refused::Unsupported));
        }
    }

    #[test]
    fn integers_are_read_as_javascript_reads_them() {
        assert_eq!(integer(&json!(5)), Some(5));
        assert_eq!(integer(&json!(5.0)), Some(5));
        assert_eq!(integer(&json!(5.5)), None);
        assert_eq!(integer(&json!(1e300)), None);
        assert_eq!(integer(&json!(u64::MAX)), None);
        assert_eq!(integer(&json!("5")), None);
        assert!(check_args("notes_search", &json!({"query": "x", "limit": 5.0})).is_ok());
    }

    #[test]
    fn urls_and_their_hosts() {
        assert!(is_url("https://example.com"));
        assert!(is_url("https://EXAMPLE.com:8443/b?c=d#e"));
        assert!(!is_url("https://example.com:"));
        assert!(!is_url("https://example.com:443x"));
        assert!(!is_url("https://example.com:123456/"));
        assert!(!is_url("https://example.com\\evil.example/"));
        assert_eq!(url_host("https://EXAMPLE.com:8443/b").as_deref(), Some("example.com"));
        assert_eq!(url_host("https://pay.example.com/").as_deref(), Some("pay.example.com"));
    }

    #[test]
    fn a_summary_never_holds_what_the_arguments_do_not() {
        let summary = summarize("whatsapp_send", &json!({"phone": "+351912345678", "text": "Hi"})).expect("a summary");
        assert_eq!(summary.fields, vec![("to", json!(["+351912345678"])), ("text", json!("Hi"))]);
        assert_eq!(summarize("whatsapp_send", &json!({"text": "Hi"})).err(), Some(Refused::InvalidArgs));
    }
    #[test]
    fn a_release_is_a_person_only_change_in_the_sessions_folder_that_starts_no_program_and_is_the_last_op() {
        let op = find("code_session_release").expect("the op");
        assert_eq!(OPS.iter().position(|op| op.name == "code_session_release"), Some(OPS.len() - 6), "appended last, as an op is");
        assert!(op.person_only && !op.runs_program(), "a model or a command never moves a session");
        assert_eq!((op.class.name(), op.floor.name(), op.locked.name(), op.target), ("change", "none", "works", super::Target::Folders));
        assert_eq!(op.args.iter().map(|arg| (arg.name, arg.required)).collect::<Vec<_>>(), [("session", true), ("folder", true), ("force", false)]);
        let session = "11111111-2222-4333-8444-555555555555";
        assert!(check_args("code_session_release", &json!({ "session": session, "folder": "~/a" })).is_ok());
        assert!(check_args("code_session_release", &json!({ "session": session, "folder": "~/a", "force": true })).is_ok());
        for bad in [json!({ "session": session, "folder": "~/a", "force": false }), json!({ "session": "no", "folder": "~/a" }), json!({ "folder": "~/a" })] {
            assert_eq!(check_args("code_session_release", &bad).map(|_| ()), Err(Refused::InvalidArgs), "{bad}");
        }
    }

    #[test]
    fn the_runs_marker_reads_nothing_takes_no_argument_and_is_the_last_op() {
        let op = find("code_session_runs").expect("the op");
        assert_eq!(
            OPS.iter().position(|op| op.name == "code_session_runs"),
            Some(OPS.len() - 5),
            "followed by `code_session_title`, `code_attach_window`, `code_attach_wide` and `code_file_find`"
        );
        assert_eq!((op.class, op.floor, op.locked, op.budget_ms), (C::See, F::None, L::Works, 5_000));
        assert!(op.args.is_empty() && !op.person_only && !op.runs_program());
        assert!(check_args("code_session_runs", &json!({})).is_ok());
        assert_eq!(check_args("code_session_runs", &json!({ "session": "11111111-2222-4333-8444-555555555555" })).map(|_| ()), Err(Refused::InvalidArgs));
    }

    #[test]
    fn code_attach_wide_is_a_see_with_no_argument_no_folder_and_no_ask_and_the_last_op_of_the_table() {
        let op = find("code_attach_wide").expect("the op");
        assert_eq!((op.class, op.floor, op.locked, op.budget_ms), (C::See, F::None, L::Works, 5_000));
        assert!(op.args.is_empty());
        assert_eq!(OPS.iter().position(|op| op.name == "code_attach_wide"), Some(OPS.len() - 2), "only `code_file_find` follows it");
        assert!(check_args("code_attach_wide", &json!({})).is_ok());
        for bad in [json!({ "folder": "~/a" }), json!({ "each": 65_536 })] {
            assert_eq!(check_args("code_attach_wide", &bad).map(|_| ()), Err(Refused::InvalidArgs), "{bad}");
        }
        // `each` names a part's width: 14250 or 65536 with a part, nothing else, and never with a drop
        let session = "11111111-2222-4333-8444-555555555555";
        let part = |each: Option<i64>| {
            let mut part = json!({ "session": session, "folder": "~/a", "attach": "pic1", "kind": "image", "name": "s.png", "part": 1, "parts": 2, "total": 70_000, "data": "iVBORw0KGgo" });
            if let Some(each) = each {
                part.as_object_mut().expect("an object").insert(String::from("each"), json!(each));
            }
            part
        };
        for good in [None, Some(14_250), Some(65_536)] {
            assert!(check_args("code_session_attach", &part(good)).is_ok(), "{good:?}");
        }
        for bad in [1_000, 14_251, 32_768, 65_537, 0] {
            assert_eq!(check_args("code_session_attach", &part(Some(bad))).map(|_| ()), Err(Refused::InvalidArgs), "{bad}");
        }
        let drop = json!({ "session": session, "folder": "~/a", "attach": "pic1", "drop": true, "each": 65_536 });
        assert_eq!(check_args("code_session_attach", &drop).map(|_| ()), Err(Refused::InvalidArgs), "a drop names no width");
    }

    #[test]
    fn a_title_is_a_change_in_the_sessions_folder_that_starts_no_program_and_is_the_last_op() {
        let op = find("code_session_title").expect("the op");
        assert_eq!(
            OPS.iter().position(|op| op.name == "code_session_title"),
            Some(OPS.len() - 4),
            "only `code_attach_window` and `code_attach_wide` follow it"
        );
        assert!(!op.person_only && !op.runs_program());
        assert_eq!((op.class.name(), op.floor.name(), op.locked.name(), op.target), ("change", "none", "works", super::Target::Folders));
        assert_eq!(op.args.iter().map(|arg| (arg.name, arg.required)).collect::<Vec<_>>(), [("session", true), ("folder", true), ("name", true)]);
        let session = "11111111-2222-4333-8444-555555555555";
        assert!(check_args("code_session_title", &json!({ "session": session, "folder": "~/a", "name": "Plan the move" })).is_ok());
        for bad in [
            json!({ "session": session, "folder": "~/a" }),
            json!({ "session": "no", "folder": "~/a", "name": "x" }),
            json!({ "session": session, "folder": "~/a", "name": "two\nlines" }),
        ] {
            assert_eq!(check_args("code_session_title", &bad).map(|_| ()), Err(Refused::InvalidArgs), "{bad}");
        }
    }
}
