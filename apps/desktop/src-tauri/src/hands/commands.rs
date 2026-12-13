//! The page's commands: the sixteen things the page in the window may ask of the device host, which the window's capability
//! (`capabilities/hands.json`) grants and nothing else. Status is content-free, a change that tightens the settings applies at once, and one
//! that loosens them waits for the person's own yes in the system's confirmation or picker, which only `Native` can give (rule 32). No command
//! runs an op, answers an Ask, or returns what an op read: calls come in through `exec::run` alone, and pausing here stops them there.
//!
//! The page also hands the host the edge token its own connection opens with, and nothing else of the link is the page's: the host reads
//! the token's claims itself, links only on the person's yes in a native confirmation, and keeps the account it linked to (`link`, `kept`).
//!
//! Two settings of the app itself sit beside the host's: opening at login, which loosens what the Mac does unasked and so is turned on only
//! after the same native yes (`login`), and reopening the app, which macOS needs before a Screen Recording grant takes effect.

use std::collections::HashMap;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex, MutexGuard, OnceLock, PoisonError};
use std::time::{Duration, Instant};

use serde_json::{Map, Value, json};
use sylo_host_core::pc_files::{FileOps, Reach};
use tauri::{AppHandle, Manager, Url};

use crate::opener::open_in_browser;
use crate::updates::{Installed, Updates};

use super::account::{self, Record};
use super::activity::{ActivityLog, Entry, MAX_READ};
use super::awake;
use super::backend::Backend;
use super::chats;
use super::code::readiness::{self, Signals};
use super::code::sessions::Watcher;
use super::code::setup::Setup;
use super::code::{Gate, Sink};
use super::connection::State;
use super::copy;
use super::driver::{self, Driver, Event, Running, SessionWord, Shown, System};
use super::edge::Edge;
use super::exec::{self, Exec, Presses, Seen, Started};
use super::extension_folder;
use super::files::Files;
use super::gate::{AskGate, AskSpec};
use super::harness::Harness;
use super::input::{Acted, Input, Inside, NotActed};
use super::join::{self, Joins};
use super::kept::{self, Found, LINK_FILE};
use super::limits::{Answer, AskRefused, Asks};
use super::link::{AnchoredLink, Checked, FirstLink, Identity, Link, TokenRefused};
use super::log;
use super::machine::{self, Machines};
use super::menu_bar::{Glance, Place};
use super::mint::Session;
use super::ops::{Code, Op, OpClass};
use super::outline::{Element, Frame, Recognized, Unpictured};
use super::paths::{self, Broad};
use super::policy::{self, Change, ChangeRefused, FolderSetting, Policy, Verdict};
use super::queue::Stop;
use super::scripted::ScriptId;
use super::sign::Home;
use super::sign::Sign;
use super::slack_code;
use super::software::Software;
use super::store::{Confirmed, Loaded, NotChanged, Store};
use super::whatsapp::WhatsApp;
use super::wire::Platform;

/// The page's commands. `generate_handler!` below, build.rs's app manifest and the two capability files name exactly these, which a test checks:
/// `capabilities/hands.json` grants the host's and the app's own settings, `capabilities/device.json` this computer's own (`DEVICE_COMMANDS`)
/// and, beside them, the keys' and the crypto core's commands (`crate::device::COMMANDS`).
pub const COMMANDS: [&str; 31] = [
    "hands_state",
    "hands_wait",
    "hands_activity",
    "hands_request_permission",
    "hands_open_settings",
    "hands_set_policy",
    "hands_pause",
    "hands_choose",
    "hands_token",
    "hands_unlink",
    "login_item_get",
    "login_item_set",
    "app_relaunch",
    "window_tint",
    "hands_set_keep_awake",
    "update_state",
    "update_install",
    "update_check",
    "update_open_download",
    "hands_take_join",
    "hands_reset_permission",
    "hands_set_remote",
    "hands_relink",
    "hands_place",
    "notify_show",
    "notify_previews_get",
    "notify_previews_set",
    "diagnostics_take",
    "hands_set_slack_code",
    "hands_session",
    "hands_session_forget",
];

/// The commands the `device` capability grants: this computer's own, with or without a host: the updater's, its notifications
/// (`crate::notify`) and its error reports (`crate::diagnostics`).
pub const DEVICE_COMMANDS: [&str; 8] =
    ["update_state", "update_install", "update_check", "update_open_download", "notify_show", "notify_previews_get", "notify_previews_set", "diagnostics_take"];

/// The commands answered outside the host, on every system, by their own modules: the window's colour (`crate::window`), granted with the app's
/// settings, and of the `device` capability the system's notifications (`crate::notify`) and the native side's error reports
/// (`crate::diagnostics`). Every other command is a `Request`.
pub const ELSEWHERE: [&str; 5] = ["window_tint", "notify_show", "notify_previews_get", "notify_previews_set", "diagnostics_take"];

/// The settings file, in the host's own folder.
pub const POLICY_FILE: &str = "policy.json";
/// How long one `hands_wait` may hold, at most.
pub const MAX_WAIT_MS: u64 = 25_000;

/// How long after its last call the host is still being used: the idle install (`Hands::in_use`) leaves the app alone this long, as long as the longest
/// quiet a Remote session has between its calls while the person reads and thinks.
pub const IN_USE_MS: u64 = 15 * 60 * 1000;
// How often a wait reads the system's permissions again, since macOS says nothing when the person changes one in System Settings.
/// Where the number of each coding report in its stream is kept (rule 74 of the device-host spec), in the host's own folder.
const CODE_SEQ_FILE: &str = "code-seq.json";
/// Present once the start of a linked host has tried to keep the Sylo folder (it is tried once).
const SYLO_FOLDER_FILE: &str = "sylo-folder-tried";
/// The account this Mac was first linked to, kept apart from the link itself: unlinking, which the page can do, doesn't forget it. A Mac
/// links with no question only to this account; another is the person's own yes in a native sheet (`first_link`).
const ACCOUNT_FILE: &str = "linked-account";

const POLL_MS: u64 = 1000;
// Waits held at once; one window needs one, so more are refused rather than kept on threads.
const MAX_WAITERS: usize = 4;
// Changes in one request: the page changes a few folders together, and nothing needs more.
const MAX_CHANGES: usize = 16;
// The longest bundle id or folder the page may name; the settings' own checks are stricter.
const MAX_NAME: usize = 1024;
/// Where a permission stands, as the system tells it. Whatever the host couldn't read is `Unknown`, which counts as not granted.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Status {
    Granted,
    /// Never asked: a request shows the system's prompt.
    NotAsked,
    Denied,
    /// Not granted, and the system doesn't say whether it was ever asked.
    NotGranted,
    Unknown,
}

impl Status {
    pub const fn name(self) -> &'static str {
        match self {
            Self::Granted => "granted",
            Self::NotAsked => "notAsked",
            Self::Denied => "denied",
            Self::NotGranted => "notGranted",
            Self::Unknown => "unknown",
        }
    }
}

impl Permissions {
    /// Each permission's name and where it stands, as fixed words for the log: no path, no app, nothing a person wrote.
    pub const fn words(&self) -> [(&'static str, &'static str); 5] {
        [
            ("accessibility", self.accessibility.name()),
            ("screen_recording", self.screen_recording.name()),
            ("full_disk_access", self.full_disk_access.name()),
            ("calendars", self.calendars.name()),
            ("contacts", self.contacts.name()),
        ]
    }
}

/// Every permission's status.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Permissions {
    pub accessibility: Status,
    pub screen_recording: Status,
    pub full_disk_access: Status,
    pub calendars: Status,
    pub contacts: Status,
}

impl Default for Permissions {
    fn default() -> Self {
        Self {
            accessibility: Status::Unknown,
            screen_recording: Status::Unknown,
            full_disk_access: Status::Unknown,
            calendars: Status::Unknown,
            contacts: Status::Unknown,
        }
    }
}

impl Permissions {
    fn to_json(&self) -> Value {
        json!({
            "accessibility": self.accessibility.name(),
            "screenRecording": self.screen_recording.name(),
            "fullDiskAccess": self.full_disk_access.name(),
            "calendars": self.calendars.name(),
            "contacts": self.contacts.name(),
        })
    }
}

/// What a request asks the system for: one of its own prompts. Full Disk Access has none; its pane is the way.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Prompt {
    Accessibility,
    ScreenRecording,
    Calendars,
    Contacts,
    /// Control of the common apps, asked about together (`macos::tcc::COMMON_APPS`): the page names none.
    Apps,
}

/// A pane of System Settings the page may open, and only these.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Pane {
    Accessibility,
    ScreenRecording,
    FullDiskAccess,
    Calendars,
    Contacts,
    FilesAndFolders,
}

impl Pane {
    pub const ALL: [Self; 6] = [Self::Accessibility, Self::ScreenRecording, Self::FullDiskAccess, Self::Calendars, Self::Contacts, Self::FilesAndFolders];

    pub const fn name(self) -> &'static str {
        match self {
            Self::Accessibility => "accessibility",
            Self::ScreenRecording => "screenRecording",
            Self::FullDiskAccess => "fullDiskAccess",
            Self::Calendars => "calendars",
            Self::Contacts => "contacts",
            Self::FilesAndFolders => "filesAndFolders",
        }
    }

    pub fn from_name(name: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|pane| pane.name() == name)
    }
}

/// An installed app as the system names it, with its icon as a PNG `data:` address.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct App {
    pub name: String,
    pub icon: Option<String>,
}

/// A native confirmation's words: copy/en.json's, with the names the system gives apps and folders in `~` form, never text the page sent.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Confirmation {
    pub title: String,
    pub lines: Vec<String>,
    /// The button that loosens, which is never the default.
    pub allow: String,
    /// The default, which Return answers.
    pub dont: String,
}

/// How the person answered a native confirmation. Only their yes carries `Confirmed`, which only the native side makes.
#[derive(Debug)]
pub enum Confirm {
    Yes(Confirmed),
    No,
    /// It closed, or never showed, without an answer: not a yes, and not a No towards the cooldown.
    Closed,
}

/// What the person chose in the system's picker: their own act, so it carries `Confirmed` (rule 32).
#[derive(Debug)]
pub enum Picked {
    Folder {
        path: PathBuf,
        confirmed: Confirmed,
    },
    Cancelled,
    /// Something was chosen that the host can't read as a folder.
    Unreadable,
}

/// What the host reads and shows through the system: macOS's in `macos`, a stand-in in the tests. Every method may block, and none is called
/// while the host's own lock is held but the Sylo folder's three (`new_sylo_folder`, `sylo_folder`, `unmake_sylo_folder`): they only touch the
/// disk, and the folder is made and kept as one change.
pub trait Native: Send + Sync {
    fn permissions(&self) -> Permissions;
    /// Each app's name and icon, or `None` for an app that isn't installed.
    fn apps(&self, apps: &[String]) -> Vec<Option<App>>;
    /// The name the system shows for the folder at `root`, or `None` when it gives none.
    fn folder_name(&self, root: &str) -> Option<String>;
    /// Shows the system's own prompt and waits for it to be answered; false when the system can't ask here.
    fn request(&self, prompt: &Prompt) -> bool;
    /// Whether `request` would show that prompt here, checked without showing it: the app carries the reason the system shows with it, and
    /// isn't a copy run off the DMG or translocated. A caller tells the person a question is showing only when this holds.
    fn can_ask(&self, prompt: &Prompt) -> bool;
    fn open_pane(&self, pane: Pane) -> bool;
    /// Forgets this app's own entry for a permission (Accessibility, Screen Recording, Full Disk Access) in the system's database, so the
    /// next ask is a new one. False where the system can't.
    fn reset_permission(&self, _pane: Pane) -> bool {
        false
    }
    /// Shows the confirmation on the window and waits for the person.
    fn confirm(&self, confirmation: &Confirmation) -> Confirm;
    /// Shows the picker on the window and waits for the person.
    fn pick(&self) -> Picked;
    /// What the system says at the moment of a call of `op` with these checked arguments. Whatever it can't read is given as the reading
    /// that refuses or asks (`Seen::unread`). The single entry reads it before it looks at the person's settings, and again to name the
    /// target of a call that never started, while the host is paused too: so it may resolve the target and read the session, and must
    /// read nothing inside an app or a file.
    fn facts(&self, op: &Op, args: &Map<String, Value>) -> Seen;
    /// Shows the Ask, with its yes button not yet taking a click, and returns at once: the person's presses come through `presses`.
    /// `None` when it couldn't be shown, which answers nothing.
    fn ask(&self, ask: &AskSpec, presses: Presses) -> Option<Box<dyn exec::Panel>>;
    /// The time, in milliseconds since 1970.
    fn now(&self) -> u64;
    /// What this device signs for its host with, in the crypto environment `environment` (the client protocol, rules 972 to 977): the
    /// system's keys, once there are any. None on a system whose host signs nothing.
    fn signer(&self, _environment: &'static str) -> Option<Arc<dyn Sign>> {
        None
    }

    // What follows is for an op the single entry started, and takes the proof that it did: nothing else can make one. A host that has
    // none of it (a stand-in, or one that gives only some) answers that it gave nothing.

    /// Starts `app` hidden, behind everything, and says whether it runs then: the system answers for Automation only of an app that runs.
    fn start(&self, _: &Started<'_>, _app: &str) -> bool {
        false
    }
    /// Runs one of the host's own scripts with `input` as JSON on its standard input, and gives what it printed.
    fn script(&self, _: &Started<'_>, _: ScriptId, _input: &Value) -> Result<String, Unread> {
        Err(Unread::Failed)
    }
    /// The front window of the running app `app` as accessibility gives it, never a window of the host's own. Its elements' numbers
    /// count from this look on.
    fn outline(&self, _: &Started<'_>, _app: &str) -> Result<Outline, Unread> {
        Err(Unread::Failed)
    }
    /// The text in a picture of that window of `app`, read by the system's text recognition on this device. The picture is deleted
    /// before this returns, whatever happened.
    fn recognize(&self, _: &Started<'_>, _app: &str, _window: Frame) -> Result<Vec<Recognized>, Unread> {
        Err(Unread::Failed)
    }

    // The app's own settings, which no op reaches either. A system that has none of them answers that it can't.

    /// Whether the app opens at login, or `None` where it can't: outside Sylo.app.
    fn login_item(&self) -> Option<bool> {
        None
    }
    /// Opens the app at login from now on, or no longer; false when that couldn't be kept.
    fn set_login_item(&self, _on: bool) -> bool {
        false
    }
    /// Quits the app and opens it again, with its window showing; false when it can't, and then nothing quits.
    fn relaunch(&self) -> bool {
        false
    }
    /// Brings the app's window to the front, as the menu bar item's Open does, so the person sees what the app has just raised.
    fn show_window(&self) {}
    /// This computer's name as the system gives it, for the sheet to tell a Chrome on this Mac from a Chrome that only says so. None where the system gives none.
    fn computer(&self) -> Option<String> {
        None
    }

    /// The coding runs this host keeps, for an op the single entry started. A system that runs none gives `None`, and the op says it is
    /// unsupported.
    fn harness(&self, _: &Started<'_>) -> Option<&Harness> {
        None
    }
    /// Ends every coding run a message from Slack started, as the switch "Start Code sessions from Slack" going off does (change `host-channel-origin`): off is
    /// at once, and what was already going does not outlive it. A system that keeps no runs has none.
    fn stop_channel_runs(&self) {}
    /// Whether a coding run of this host has its program going now (a Remote session someone is in, until its idle end takes it). False where
    /// the system keeps no runs.
    fn code_live(&self) -> bool {
        false
    }
    /// The gate that asks the person's device about a tool a steered run's mode doesn't allow, for an op the single entry started. `None`
    /// where there is none: the program then denies what needs a yes.
    fn gate(&self, _: &Started<'_>) -> Option<&Gate> {
        None
    }
    /// The first line of the prompt of the run or the session a send is for, as the host holds it, for the send's Ask to show (rule 57). Read only
    /// when an Ask is to be shown.
    fn prompt(&self, _: &Op, _: &Map<String, Value>, _: &[String]) -> Option<String> {
        None
    }
    /// The sessions the person started in their coding program, for an op the single entry started. `None` where there are none to reach.
    fn sessions(&self, _: &Started<'_>) -> Option<&Watcher> {
        None
    }
    /// Remote's setup in the person's own coding program, for `code_setup` (rule 114): this app, the person's home and the host's own folder for it.
    /// `None` where there is none to make (a system that cannot say where this app lives), and the op says it is unsupported.
    fn setup(&self, _: &Started<'_>) -> Option<&Setup> {
        None
    }
    /// The signals of the host's readiness word, which Remote's setup feeds as it looks. `None` where there is no setup to look at.
    fn readiness(&self) -> Option<Arc<Signals>> {
        None
    }
    /// The host has its connection to your Sylo: the code host opens its gate and starts telling the runs it supervises, and the sessions the
    /// person's settings let it watch, through `sink`. `settings` gives the settings while the device is linked, and nothing while it is not.
    fn open_code(&self, _sink: Arc<dyn Sink>, _settings: Arc<dyn Fn() -> Option<Policy> + Send + Sync>) {}
    /// Ends every coding run, at the person's Pause: it takes away, so it needs no proof that a call started it.
    fn end_runs(&self) {}
    /// Ends every coding run and refuses new ones until `open_runs`, at an unlink: a start that comes after sees no Pause, but no link.
    fn close_runs(&self) {
        self.end_runs();
    }
    /// Lets coding runs start again, once the host is linked anew.
    fn open_runs(&self) {}
    /// Opens `app` for the person to see, in the front: `Ok` once it runs there, or the code it was refused with (`person_active`, `locked`,
    /// `protected_app`), `failed` where the system says none. Unlike `start` it is shown.
    fn open_app(&self, _: &Started<'_>, _app: &str) -> Result<(), Code> {
        Err(Code::Failed)
    }
    /// Starts `app`, the policy id decided, for `app_launch`, in the front; `named` is the call's own name, for a system that resolves it again.
    /// Its own commit point comes before anything starts: a refusal before it says nothing `started` and is refused, one after fails the call. A
    /// system with no launch of its own opens the app past that point (`launch_by_opening`).
    fn launch(&self, started: &Started<'_>, app: &str, _named: &str) -> Result<(), NotActed> {
        launch_by_opening(self, started, app)
    }
    /// The software this host installs, for an op the single entry started. A system that installs none gives `None`.
    fn software(&self, _: &Started<'_>) -> Option<&Software> {
        None
    }
    /// The host's work in the person's files, for an op the single entry started. A system that does none gives `None`, and the files
    /// ops say they are unsupported.
    fn files(&self, _: &Started<'_>) -> Option<&Files> {
        None
    }
    /// A PC's files as its files ops reach them, for an op the single entry started (`pc_files`): the disk they walk, what they may reach there
    /// now, where the person's Desktop, Documents and Downloads are and the folders no files op moves or trashes. A system whose files ops are a
    /// Mac's, or that has none, gives `None`, and a PC's files ops say they are unsupported.
    fn pc_files(&self, _: &Started<'_>) -> Option<PcFiles<'_>> {
        None
    }
    /// Makes `Sylo` in the canonical user folder `home` on a system that makes it its own way, only where nothing at all has that name, and
    /// gives its canonical path. `None` where the system makes none (a Mac's is made by the host itself), or when anything is in the way.
    fn new_sylo_folder(&self, _home: &str) -> Option<String> {
        None
    }
    /// `~/Sylo` on a system that reads it its own way, as canonical text whether or not it is there yet: the folder there, or where a link there
    /// leads. `Protected` where that is kept out; `Unavailable` for anything else there, and where the system reads none (a Mac's is read by the
    /// host itself).
    fn sylo_folder(&self) -> Result<String, Refusal> {
        Err(Refusal::Unavailable)
    }
    /// Takes away the empty Sylo folder at the canonical `root` that `new_sylo_folder` just made, when nothing keeps it: one that holds anything,
    /// or isn't the folder made, stays. A system that makes none does nothing.
    fn unmake_sylo_folder(&self, _root: &str) {}
    /// The folder `picked` in the system's picker on a system that reads its paths its own way, as canonical text by the disk's names: where it
    /// leads, a folder. `Protected` where that is kept out; `Invalid` for anything else. Never asked on a Mac, whose host reads the path itself.
    fn chosen_folder(&self, _picked: &Path) -> Result<String, Refusal> {
        Err(Refusal::Invalid)
    }
    /// Whether the canonical folder `root` holds an `.obsidian` folder (rule 86) on a system that reads it its own way, or `None` where it can't
    /// say. A Mac's host reads it itself, and never asks.
    fn holds_a_vault(&self, _root: &str) -> Option<bool> {
        None
    }
    /// The folders this host keeps its keys, secrets and the person's settings in, as canonical paths: `files_read_bytes` never hands out a
    /// file in or under one (rule 98). A system that keeps none of its own here gives none.
    fn own_folders(&self) -> Vec<PathBuf> {
        Vec::new()
    }
    /// Moves the item at the canonical `path` to the Trash, for an op the single entry started, and says whether it is there now. The
    /// system's own Trash, which the person can put it back from; a system without one moves nothing, and nothing is deleted instead.
    fn trash(&self, _: &Started<'_>, _path: &str) -> bool {
        false
    }

    /// What a call of `click`, `type`, `key` or `menu` reads inside the running app `app` before the verdict (`input::Inside`): the single
    /// entry asks only once the call's settings let it get that far (`policy::reaches_facts`), with a proof that reads and never commits. A
    /// system that reads none refuses the call before anyone is asked.
    fn inside(&self, _: &Started<'_>, _op: &Op, _args: &Map<String, Value>, _app: &str) -> Result<Inside, NotActed> {
        Err(NotActed::before_anything(Code::Unsupported))
    }
    /// Carries out one op of the hands' own in `app`: an element pressed through accessibility when it can be, otherwise events from a
    /// private event source, each only after `Started::before_event` lets it go and the person isn't using the Mac. A system that has no
    /// hands answers that it can't.
    fn input(&self, _: &Started<'_>, _app: &str, _input: &Input) -> Result<Acted, NotActed> {
        Err(NotActed::before_anything(Code::Unsupported))
    }
    /// Holds the Mac awake while it is plugged in, or lets it sleep again (`awake`). A system that can't does nothing.
    fn hold_awake(&self, _hold: bool) {}
    /// Why the hands may not run here at all, or `None` when they may: a PC's while Sylo itself runs elevated (`host_elevated`). The host then
    /// lists no op and runs none, and the page is told why (`hands_state`'s `noHands`).
    fn no_hands(&self) -> Option<&'static str> {
        None
    }

    /// Runs one of the fixed queries on Messages' own store, read-only, for an op the single entry started, and gives what the system's SQLite
    /// shell printed (`chats`). A system without the store reads nothing.
    fn chat_store(&self, _: &Started<'_>, _query: chats::Query) -> Result<String, Unread> {
        Err(Unread::Failed)
    }
    /// Opens a link to a chat in the app it is for, in the front, for an op the single entry started: false when the system can't, or would
    /// open it in another app.
    fn open_link(&self, _: &Started<'_>, _link: &chats::Link) -> bool {
        false
    }
    /// WhatsApp on this device, for an op the single entry started. A system that can't drive it gives `None`, and its ops say so.
    fn whatsapp(&self, _: &Started<'_>) -> Option<&dyn WhatsApp> {
        None
    }
    /// Where the link's secret is kept apart from its file, where this system has a place for it (`kept::Secrets`).
    fn secrets(&self) -> Option<Arc<dyn kept::Secrets>> {
        None
    }
    /// Where the session's secret is kept once it proved itself, in a place of its own beside the link's: none where the system has no place that
    /// seals it (an ad-hoc Mac build), which then keeps it in memory alone.
    fn session_secrets(&self) -> Option<Arc<dyn kept::Secrets>> {
        None
    }
}

/// `Native::launch` on a system that starts an app only through `open_app`: the commit point first, then the open, so any code the open gives
/// fails the call, as the app may have started before the front was refused.
pub(super) fn launch_by_opening<N: Native + ?Sized>(native: &N, started: &Started<'_>, app: &str) -> Result<(), NotActed> {
    started.may_commit().map_err(NotActed::before_anything)?;
    native.open_app(started, app).map_err(|code| NotActed { code, detail: None, started: true })
}

/// A PC's files as `Native::pc_files` hands them out, read at each call: the disk the files ops walk one name at a time, what they may reach
/// there (the user folder but for what its rules protect and the folders the host keeps its own data and the person's Sylo in), the person's
/// Desktop, Documents and Downloads where the system keeps them, which `files_find` looks in for the user folder, and (`kept`) those three with
/// Music, Pictures and Videos, by the disk's own names, which no files op moves or trashes, nor a folder holding one.
pub struct PcFiles<'a> {
    pub disk: &'a dyn FileOps<Stop>,
    pub reach: Reach,
    pub name_roots: Vec<String>,
    pub kept: Vec<String>,
}

/// A window as a look found it.
#[derive(Clone, Debug, PartialEq)]
pub struct Outline {
    pub frame: Frame,
    pub elements: Vec<Element>,
    /// A limit left some elements out.
    pub more: bool,
}

/// Why the system gave nothing for an op.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Unread {
    /// The call was stopped, or ran out of time.
    Stopped(Stop),
    /// The app isn't running, so it has no window.
    NotRunning,
    /// The app has no window open.
    NoWindow,
    /// No picture of the window could be had, for a reason that stands: only `recognize` gives it, and a look then keeps its elements and
    /// says which.
    NoPicture(Unpictured),
    Failed,
}

/// Why a command didn't do what it was asked. The page reads these names.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Refusal {
    /// The request couldn't be read.
    Invalid,
    /// A protected app, or a protected folder.
    Protected,
    NotChosen,
    /// An app the system can't find, so the confirmation couldn't name it.
    NotInstalled,
    /// A confirmation, a picker or a request is already open.
    Busy,
    /// Three declines in 10 minutes: no loosening for the next 10.
    Throttled,
    Declined,
    /// The confirmation closed without an answer.
    Closed,
    /// The settings changed while the person was asked, so what they saw isn't what would apply.
    Changed,
    NotSaved,
    Cancelled,
    /// A folder picked as an Obsidian vault that is not one: it holds no `.obsidian` folder, or it is a broad folder, in which a vault's
    /// protections do not hold.
    NotAVault,
    /// The system can't do this here, such as a prompt outside Sylo.app.
    Unavailable,
    Unsupported,
    /// A relink of an unlinked host for a computer that isn't this one: its machine id is not the one this Mac keeps for the account.
    NotThisMac,
}

impl Refusal {
    pub const fn name(self) -> &'static str {
        match self {
            Self::Invalid => "invalid",
            Self::Protected => "protected",
            Self::NotChosen => "not_chosen",
            Self::NotInstalled => "not_installed",
            Self::Busy => "busy",
            Self::Throttled => "throttled",
            Self::Declined => "declined",
            Self::Closed => "closed",
            Self::Changed => "changed",
            Self::NotSaved => "not_saved",
            Self::Cancelled => "cancelled",
            Self::NotAVault => "not_a_vault",
            Self::Unavailable => "unavailable",
            Self::Unsupported => "unsupported",
            Self::NotThisMac => "not_this_mac",
        }
    }

    const fn of(refused: ChangeRefused) -> Self {
        match refused {
            ChangeRefused::NotChosen => Self::NotChosen,
            ChangeRefused::Invalid | ChangeRefused::NeedsConfirmation => Self::Invalid,
        }
    }
}

fn refused(refusal: Refusal) -> Value {
    json!({"supported": true, "ok": false, "code": refusal.name()})
}

fn done(mut members: Map<String, Value>) -> Value {
    members.insert(String::from("supported"), Value::Bool(true));
    members.insert(String::from("ok"), Value::Bool(true));
    Value::Object(members)
}

fn members(value: Value) -> Map<String, Value> {
    match value {
        Value::Object(members) => members,
        _ => Map::new(),
    }
}

/// The host id the window's own path may use: the host is linked, Remote is on and the person has not paused it.
fn stands(linked: Option<String>, settings: &Policy) -> Option<String> {
    linked.filter(|_| settings.remote && !settings.paused)
}

/// A token as the page handed it over: a credential, so it has no debug form that shows it.
#[derive(Clone)]
pub struct Offered(String);

impl Offered {
    pub const fn new(token: String) -> Self {
        Self(token)
    }
}

impl std::fmt::Debug for Offered {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str("Offered(..)")
    }
}

/// The device the page names for this Mac's host to sign as (the client protocol, rule 972): the tag its keys were made under, and the
/// newest head it verified, a bundle head in base64url. Checked natively before it is taken (`sign`); never logged.
#[derive(Clone, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct NamedDevice {
    pub tag: String,
    pub head: String,
    /// The account's chain of bundle heads from its genesis, each in base64url, as the device kept them: what a first link is anchored to
    /// (`Sign::anchor`). Empty from a page that has none, which can't make a first link.
    #[serde(default)]
    pub heads: Vec<String>,
}

impl std::fmt::Debug for NamedDevice {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str("NamedDevice(..)")
    }
}

/// The longest head the page names, in base64url: a bundle head of at most 64 KiB.
const MAX_HEAD_TEXT: usize = 87_382;
/// The most heads in the chain the page names for a first link, and the most text in all of them: an account's chain is a head for each
/// change of its devices or keys.
const MAX_CHAIN: usize = 256;
const MAX_CHAIN_TEXT: usize = MAX_CHAIN * 8_192;

/// One of the page's commands with its arguments, as Tauri read them.
#[derive(Clone, Debug)]
pub enum Request {
    State,
    Wait {
        after: u64,
        timeout_ms: u64,
    },
    Activity {
        before: Option<u64>,
        limit: u64,
    },
    RequestPermission {
        kind: String,
    },
    OpenSettings {
        pane: String,
    },
    SetPolicy {
        changes: Value,
    },
    Pause {
        paused: bool,
    },
    Choose {
        kind: String,
    },
    Token {
        token: Offered,
        device: Option<NamedDevice>,
    },
    Unlink,
    LoginItem,
    SetLoginItem {
        enabled: bool,
    },
    Relaunch,
    SetKeepAwake {
        enabled: bool,
    },
    /// "Start Code sessions from Slack on this Mac" (`slack_code`): off at once, on only through the native confirmation.
    SetSlackCode {
        on: bool,
    },
    UpdateState,
    UpdateInstall,
    UpdateCheck,
    UpdateOpenDownload,
    TakeJoin,
    ResetPermission {
        pane: String,
    },
    SetRemote {
        on: bool,
    },
    /// `hands_relink`: the link made again under the device the page names now, for the same account, with no question. `replaces` is the
    /// host id of the link it replaces; `machine` is the id of this computer as the server lists it, for an unlinked host.
    Relink {
        token: Offered,
        device: NamedDevice,
        replaces: Option<String>,
        machine: Option<String>,
    },
    /// `hands_place`: the name the person gave the computer `device` (its id, base64url), for the menu bar to say where the Sylo lives when a
    /// head the host checked names that computer as the home. Display only: it opens nothing and is kept in memory alone.
    Place {
        device: String,
        name: String,
    },
    /// `hands_session`: the session's secret, so the core asks for its own edge tokens (`mint`). Never logged, never answered.
    Session {
        session: Offered,
    },
    /// `hands_session_forget`: the person signed out; the session is forgotten in memory and in the keystore.
    SessionForget,
}

impl Request {
    pub const fn command(&self) -> &'static str {
        match self {
            Self::State => COMMANDS[0],
            Self::Wait { .. } => COMMANDS[1],
            Self::Activity { .. } => COMMANDS[2],
            Self::RequestPermission { .. } => COMMANDS[3],
            Self::OpenSettings { .. } => COMMANDS[4],
            Self::SetPolicy { .. } => COMMANDS[5],
            Self::Pause { .. } => COMMANDS[6],
            Self::Choose { .. } => COMMANDS[7],
            Self::Token { .. } => COMMANDS[8],
            Self::Unlink => COMMANDS[9],
            Self::LoginItem => COMMANDS[10],
            Self::SetLoginItem { .. } => COMMANDS[11],
            Self::Relaunch => COMMANDS[12],
            Self::SetKeepAwake { .. } => COMMANDS[14],
            Self::UpdateState => COMMANDS[15],
            Self::UpdateInstall => COMMANDS[16],
            Self::UpdateCheck => COMMANDS[17],
            Self::UpdateOpenDownload => COMMANDS[18],
            Self::TakeJoin => COMMANDS[19],
            Self::ResetPermission { .. } => COMMANDS[20],
            Self::SetRemote { .. } => COMMANDS[21],
            Self::Relink { .. } => COMMANDS[22],
            Self::Place { .. } => COMMANDS[23],
            Self::SetSlackCode { .. } => COMMANDS[28],
            Self::Session { .. } => COMMANDS[29],
            Self::SessionForget => COMMANDS[30],
        }
    }
}

/// Answers one command: through the host where there is one, else as a system without hands (`other`).
pub fn answer(hands: Option<&Hands>, request: Request) -> Value {
    match hands {
        Some(hands) => hands.answer(request),
        None => super::other::answer(&request),
    }
}

/// A change the page asks for, before the host resolves it against the settings.
enum Asked {
    Remove(String),
    Set { folder: String, class: OpClass, verdict: Verdict },
    KeepSylo,
}

// One change, read strictly: a known kind with exactly its members, or nothing.
fn asked(value: &Value) -> Option<Asked> {
    let names: &[&str] = match value.get("kind")?.as_str()? {
        "removeFolder" => &["kind", "folder"],
        "setFolder" => &["kind", "folder", "class", "verdict"],
        "keepSyloFolder" => &["kind"],
        _ => return None,
    };
    let members = policy::exact_members(value, names)?;
    let text = |name: &str| members.get(name).and_then(Value::as_str).filter(|text| !text.is_empty() && text.len() <= MAX_NAME).map(String::from);
    let class = || OpClass::from_name(members.get("class")?.as_str()?);
    let verdict = || Verdict::from_name(members.get("verdict")?.as_str()?);
    Some(match members.get("kind")?.as_str()? {
        "removeFolder" => Asked::Remove(text("folder")?),
        "setFolder" => Asked::Set { folder: text("folder")?, class: class()?, verdict: verdict()? },
        _ => Asked::KeepSylo,
    })
}

fn asked_all(value: &Value) -> Option<Vec<Asked>> {
    let changes = value.as_array().filter(|changes| (1..=MAX_CHANGES).contains(&changes.len()))?;
    changes.iter().map(asked).collect()
}

/// A folder as the page sees it: under the home folder, `~` and the rest, so the person's own name never reaches the page in a path.
pub fn tilde(root: &str, home: Option<&str>) -> String {
    match home.and_then(|home| root.strip_prefix(home)) {
        Some("") => String::from("~"),
        Some(rest) if rest.starts_with('/') => format!("~{rest}"),
        _ => String::from(root),
    }
}

// The words for `key` filled in, or `None` when en.json has no such key, which refuses rather than shows a key.
fn words(key: &str, values: &[(&str, &str)]) -> Option<String> {
    (copy::template(key) != key).then(|| copy::fill(key, values))
}

/// What a person agrees to when the settings go from `before` to `after`: one line for each thing that loosens, from copy/en.json, naming
/// folders in `~` form. `None` when something that loosens can't be named, or nothing does.
/// A newly chosen folder is measured against what its own line says choosing one gives, so a request that also sets it looser says so.
/// A broad folder's line says how much it covers, by the name the system shows for it (`names`, by its path) where there is one.
pub fn describe(before: &Policy, after: &Policy, names: &HashMap<String, String>, home: Option<&str>) -> Option<Confirmation> {
    let mut lines = Vec::new();
    let resumed = before.paused && !after.paused;
    if resumed {
        lines.push(words("confirm.resume", &[])?);
    }
    // Remote is the computer's one setting for the person's coding sessions (rule 62): the Mac's yes here is the only way it goes on.
    let remote = after.remote && !before.remote;
    if remote {
        lines.push(words("confirm.remote", &[])?);
    }
    for setting in &after.folders {
        let folder = tilde(&setting.root, home);
        let named = [("folder", folder.as_str())];
        let old = before.folders.iter().find(|old| old.root == setting.root);
        if old.is_none_or(|old| setting.sylo && !old.sylo) {
            let shown = [("folder", names.get(&setting.root).map_or(folder.as_str(), String::as_str))];
            lines.push(match paths::broad(&setting.root, home.unwrap_or_default()).filter(|_| !setting.sylo) {
                None => words(if setting.sylo { "confirm.sylo_folder" } else { "confirm.choose_folder" }, &named)?,
                Some(Broad::Home) => words("confirm.broad.home", &[])?,
                Some(Broad::HoldsHome) => words("confirm.broad.holds_home", &shown)?,
                Some(Broad::Disks) => words("confirm.broad.disks", &[])?,
                Some(Broad::Disk) => words("confirm.broad.disk", &shown)?,
            });
        }
        let usual = if setting.sylo { FolderSetting::sylo_folder(&setting.root) } else { FolderSetting::added(&setting.root) };
        let old = old.unwrap_or(&usual);
        for class in [OpClass::See, OpClass::Change, OpClass::Delete].into_iter().filter(|class| setting.verdict(*class) < old.verdict(*class)) {
            lines.push(words(&format!("confirm.folder.{}.{}", class.name(), setting.verdict(class).name()), &named)?);
        }
    }
    if lines.is_empty() {
        return None;
    }
    let title = match (resumed, remote) {
        (true, false) if lines.len() == 1 => "confirm.title.resume",
        (false, true) if lines.len() == 1 => "confirm.title.remote",
        _ => "confirm.title",
    };
    Some(Confirmation { title: words(title, &[])?, lines, allow: words("confirm.allow", &[])?, dont: words("confirm.dont", &[])? })
}

/// What a person agrees to when they turn on "Start Code sessions from Slack on this Mac": fixed words from copy/en.json, naming nothing a page or a message sent.
pub fn slack_code_words() -> Option<Confirmation> {
    Some(Confirmation {
        title: words("confirm.title.slack_code", &[])?,
        lines: vec![words("confirm.slack_code", &[])?, words("confirm.slack_code.posture", &[])?],
        allow: words("confirm.allow", &[])?,
        dont: words("confirm.dont", &[])?,
    })
}

/// What a person agrees to when this Mac, which has worked for one account, links to another: that the other Sylo may work on this Mac as the
/// settings here say, and the name the system gives the Mac, which their other devices will show. Asked only then: a Mac links to the
/// account it was signed in to with no question (`first_link`). The Mac can't name the account in words the person knows: a token's claims
/// are ids, and nothing the page says is ever shown here.
pub fn link_words(mac: &str) -> Option<Confirmation> {
    Some(Confirmation {
        title: words("link.title", &[])?,
        lines: vec![words("link.works", &[])?, words("link.name", &[("mac", mac)])?],
        allow: words("link.allow", &[])?,
        dont: words("link.dont", &[])?,
    })
}

/// What the page polls for, beside the settings: the permissions.
#[derive(Clone, Debug, PartialEq, Eq)]
struct Live {
    permissions: Permissions,
}

struct Inner {
    store: Store,
    /// The stored settings couldn't be read and were reset to Deny everywhere; the page says so until the next change.
    reset: bool,
    /// Moves on every change the page can see, so a wait knows when to return.
    version: u64,
    /// One loosening confirmation at a time, and the cooldown after three declines.
    confirmations: Asks,
    /// A confirmation or a picker is open on the window.
    panel: bool,
    waiting: usize,
    live: Option<Live>,
    /// "Keep this Mac awake while it's plugged in", as its file keeps it (`awake`).
    keep_awake: bool,
    /// "Start Code sessions from Slack on this Mac", as its file keeps it (`slack_code`): off unless the person's own native yes wrote it.
    slack_code: bool,
    /// The name the window gave the computer with this id: only for the menu bar's line, only when the head names that computer as home.
    place_name: Option<([u8; 16], String)>,
    /// A Remote grant that arrived before the account's chain was known, kept in memory only until the window gives it.
    pending_grant: Option<Vec<u8>>,
}

/// The longest name of a computer the menu bar shows.
const MAX_PLACE_NAME: usize = 64;

/// The device host as the page's commands reach it: the settings, the confirmations' own limits, and the system through `Native`. It
/// holds the single entry its calls come in through (`exec::run`), which reads the settings here and never writes them.
pub struct Hands {
    native: Arc<dyn Native>,
    dir: PathBuf,
    /// The folder the app keeps the Sylo extension in for a Chrome that loads it from a folder (`extension_folder`), beside the host's own.
    extension: Option<PathBuf>,
    /// The codes the Sylo extension hands this Mac, in the host's own folder.
    joins: Joins,
    /// When a taken code last brought the window forward, so one pairing's re-offers don't pull it forward again (`RAISE_COOLDOWN_MS`).
    raised: Mutex<Option<u64>>,
    home: Option<String>,
    inner: Mutex<Inner>,
    changed: Condvar,
    requesting: AtomicBool,
    /// Closed while a confirmation, a picker or an Ask is open: the host posts no input meanwhile.
    gate: AskGate,
    exec: Exec,
    /// Which Sylo this device works for, as its own file keeps it. Never held together with the settings' lock.
    link: Mutex<Link>,
    /// Counts the page's unlinks, so a link read before one doesn't link after it.
    unlinks: AtomicU64,
    /// The host's own connection, once it has one: only a build made for an edge does.
    line: OnceLock<Line>,
    /// The environment of the edge this build connects to (`connect` keeps it, even when the connection can't run), for the heartbeat.
    env: OnceLock<&'static str>,
    /// What this host's device signs with, once the system's keys are there (rules 972 to 977).
    signer: OnceLock<Arc<dyn Sign>>,
    /// The system it says it runs on, which names its ops (`exec::Exec::on`) and what a link brings (`brings_folders`).
    platform: Platform,
    /// The window's own path to this host (`code_local`): in memory only.
    local: super::code_local::Local,
}

/// How long after a taken code brought the window forward the next one leaves it be, in milliseconds: the extension re-offers a pairing for 10 minutes.
const RAISE_COOLDOWN_MS: u64 = 600_000;

/// The host's own connection to your Sylo: its driver, the system it reaches the edge through, and the environment its tokens must name.
struct Line {
    running: Running,
    system: Arc<dyn System>,
    env: &'static str,
}

impl Line {
    // What became of the link reaches the driver while the link is still held, so the driver hears of links, tokens and unlinks in the
    // order they were made: a yes that an unlink overtook can't link the connection after it. Sending never waits.
    fn tell(&self, _held: &MutexGuard<'_, Link>, event: Event) {
        self.running.driver().send(event);
    }
}

impl Hands {
    /// A Mac's host whose settings and activity log are in `dir`, with `home` the home folder's canonical path.
    pub fn open(native: Arc<dyn Native>, dir: &Path, home: Option<String>) -> Self {
        Self::open_on(Platform::Macos, native, dir, home)
    }

    /// The same, for a host on `platform`: what it says it is to your Sylo, the ops it runs and what its link brings are that system's.
    pub fn open_on(platform: Platform, native: Arc<dyn Native>, dir: &Path, home: Option<String>) -> Self {
        let (store, loaded) = Store::open(dir.join(POLICY_FILE));
        if loaded == Loaded::Reset {
            log::event("hands.settings_reset", &[]);
        }
        let keep_awake = awake::read(&dir.join(awake::FILE));
        let slack_code = slack_code::read(&dir.join(slack_code::FILE));
        let inner = Inner {
            store,
            reset: loaded == Loaded::Reset,
            version: 1,
            confirmations: Asks::default(),
            panel: false,
            waiting: 0,
            live: None,
            keep_awake,
            slack_code,
            place_name: None,
            pending_grant: None,
        };
        let gate = AskGate::default();
        let exec = Exec::on(platform, Arc::clone(&native), dir, gate.clone());
        Self {
            native,
            dir: dir.to_path_buf(),
            extension: dir.parent().map(|data| data.join(extension_folder::FOLDER)),
            joins: Joins::new(dir.join(join::DIR)),
            raised: Mutex::new(None),
            home: home.filter(|home| paths::is_canonical(home)),
            inner: Mutex::new(inner),
            changed: Condvar::new(),
            requesting: AtomicBool::new(false),
            gate,
            exec,
            link: Mutex::new(Link::Unlinked),
            unlinks: AtomicU64::new(0),
            line: OnceLock::new(),
            env: OnceLock::new(),
            signer: OnceLock::new(),
            platform,
            local: super::code_local::Local::default(),
        }
    }

    /// Gives the host its own connection to `edge`, through `system`: from here on its calls come in over it, and a device linked
    /// before the app started connects again once the page hands it a token. Returns where the system tells what happens on the socket,
    /// or `None` when the host already has a connection or can't run one.
    pub fn connect(self: &Arc<Self>, edge: &Edge, system: Arc<dyn System>) -> Option<Driver> {
        let _ = self.env.set(edge.env());
        if self.line.get().is_some() {
            return None;
        }
        let mut seed = [0_u8; 8];
        if !system.random(&mut seed) {
            return None;
        }
        let running = driver::start(self, Arc::clone(&system), u64::from_le_bytes(seed))?;
        let driver = running.driver().clone();
        // The number of each coding report in its stream is kept across restarts of the app (rule 74 of the device-host spec).
        driver.count_in(&self.dir.join(CODE_SEQ_FILE));
        if self.line.set(Line { running, system, env: edge.env() }).is_err() {
            return None;
        }
        self.exec.listen(Arc::new(driver.clone()));
        let settings = Arc::downgrade(self);
        // The sessions are watched only while the device is linked and not paused (rule 65).
        let watched = move || settings.upgrade().filter(|hands| hands.is_linked()).map(|hands| hands.settings()).filter(|settings| !settings.paused);
        self.native.open_code(Arc::new(driver.clone()), Arc::new(watched));
        // A change of how Remote stands is said when it happens, never on a timer.
        if let Some(signals) = self.native.readiness() {
            let driver = driver.clone();
            signals.on_change(move || exec::Listener::status(&driver));
        }
        let (link, found) = kept::read_with(&self.dir.join(LINK_FILE), edge.env(), self.native.secrets().as_deref());
        if found == Found::Unreadable {
            log::event("hands.link_unreadable", &[]);
        }
        if let (Some(identity), Some(line)) = (link.identity().cloned(), self.line.get()) {
            let mut held = self.linked();
            *held = link;
            self.name_from_kept(&held, line.env);
            let identity = self.on_this_machine(&held, line, identity);
            line.tell(&held, Event::Linked { identity, token: None });
            self.note_account(&held, line.env);
            drop(held);
            self.bump(&mut self.lock());
            if self.brings_folders() {
                self.keep_sylo_folder_once();
            }
        }
        self.hold_awake();
        Some(driver)
    }

    /// Whether the device is linked to a Sylo.
    pub fn is_linked(&self) -> bool {
        self.linked().identity().is_some()
    }

    // The identity as the host says it, with the computer it runs on for the account the link is for (client protocol rule 825).
    fn on_this_machine(&self, held: &MutexGuard<'_, Link>, line: &Line, identity: Identity) -> Identity {
        let machines = Machines::new(self.dir.join(machine::DIR));
        let machine = held.account().and_then(|account| machines.id_for(account, |bytes| line.system.random(bytes)));
        identity.with_machine(machine)
    }

    // A change to the link is made whole under the lock, so a poisoned lock still holds a link to go on from.
    fn linked(&self) -> MutexGuard<'_, Link> {
        self.link.lock().unwrap_or_else(PoisonError::into_inner)
    }

    // A panic elsewhere can't leave the settings half changed: `Store` swaps them whole. So a poisoned lock is still the settings.
    fn lock(&self) -> MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn bump(&self, inner: &mut Inner) {
        inner.version = inner.version.wrapping_add(1).max(1);
        self.changed.notify_all();
    }

    /// Whether the host is in the middle of something an update's restart must not cut short: a call running (its Ask included), or a
    /// confirmation or picker of its own open on the window.
    pub fn busy(&self) -> bool {
        let panel = self.lock().panel;
        panel || self.exec.running()
    }

    /// Whether the person is being served by this host just now, though nothing runs at this moment: a coding run whose program goes (a Remote
    /// or code session, until the idle end takes it), or a call answered within `IN_USE_MS`. A restart of the app that nobody asked for (the
    /// idle install) waits for this to be over, as it does for `busy`; the person's own Restart does not.
    pub fn in_use(&self) -> bool {
        self.exec.answered_within(IN_USE_MS) || self.native.code_live()
    }

    /// Whether the person turned Remote off on this computer: the one place the readiness word reads it. A computer with no grant yet is not
    /// "turned off by you", whatever else it shows.
    fn local_off(&self) -> bool {
        self.lock().store.local_off()
    }

    /// The settings as they are now.
    pub fn settings(&self) -> Policy {
        self.lock().store.settings().clone()
    }

    /// Ends every coding run: the code rig's end (`crate::rig`), which has no Pause to do it.
    #[cfg(all(feature = "code-rig", target_os = "macos"))]
    pub fn end_runs(&self) {
        self.native.end_runs();
    }

    pub fn answer(&self, request: Request) -> Value {
        match request {
            Request::State => self.state(),
            Request::Wait { after, timeout_ms } => self.wait(after, timeout_ms),
            Request::Activity { before, limit } => self.activity(before, limit),
            Request::RequestPermission { kind } => self.request(&kind),
            Request::OpenSettings { pane } => self.open_settings(&pane),
            Request::ResetPermission { pane } => self.reset_permission(&pane),
            Request::SetPolicy { changes } => self.set_policy(&changes),
            Request::Pause { paused: true } => self.pause_now(),
            Request::Pause { paused: false } => {
                let answer = self.change(vec![Change::Resume], Panel::Free);
                self.exec.status_moved();
                self.hold_awake();
                answer
            }
            Request::SetRemote { on } => self.set_remote(on),
            Request::Choose { kind } => self.choose(&kind),
            Request::Token { token, device } => self.token(&token, device.as_ref()),
            Request::Unlink => self.unlink(),
            Request::Relink { token, device, replaces, machine } => self.relink(&token, &device, replaces.as_deref(), machine.as_deref()),
            Request::Place { device, name } => self.place(&device, &name),
            Request::Session { session } => self.session(&session),
            Request::SessionForget => self.session_forget(),
            Request::LoginItem => match self.native.login_item() {
                Some(on) => done(members(json!({"enabled": on}))),
                None => refused(Refusal::Unavailable),
            },
            Request::SetLoginItem { enabled } => self.set_login_item(enabled),
            Request::Relaunch => {
                if self.native.relaunch() {
                    done(Map::new())
                } else {
                    refused(Refusal::Unavailable)
                }
            }
            Request::SetKeepAwake { enabled } => self.set_keep_awake(enabled),
            Request::SetSlackCode { on } => self.set_slack_code(on),
            // The updater answers these before the host is asked (`update_answer`): the host itself has no update to tell.
            Request::UpdateState | Request::UpdateInstall | Request::UpdateCheck | Request::UpdateOpenDownload => refused(Refusal::Unavailable),
            Request::TakeJoin => self.take_join(),
        }
    }

    /// `hands_take_join`: the page asks, about every few seconds while it runs, whether the Sylo extension has handed this Mac a pairing's code
    /// (`join`). The ask is the app's heartbeat, so the browser's host knows the app is running and writes a code only then; the oldest code
    /// not yet 90 seconds old is read and deleted, so it is given once, and the window comes to the front (at most once in ten minutes, so a pairing's re-offers leave it be) so the person sees the sheet it opens.
    /// No code is `ok` with nothing else. The code is never logged.
    fn take_join(&self) -> Value {
        let now = self.native.now();
        // The heartbeat also says which environment this build connects to, so the browser's host can tell an extension for another environment that no app
        // here can approve for it.
        if !self.joins.beat(now, self.env.get().copied().unwrap_or_default()) {
            return refused(Refusal::Unavailable);
        }
        // A wake of the running app (a sign-in waits on the Vault): said beside whatever else there is, so the page connects at once if it is not.
        let woke = self.joins.take_wake(now);
        let mut answer = Map::new();
        if woke {
            answer.insert(String::from("wake"), Value::Bool(true));
        }
        let Some(code) = self.joins.take(now) else {
            return done(answer);
        };
        log::event("hands.join_taken", &[]);
        // The extension re-offers a pairing's code (and its replacements) for minutes; the page gets every one, the window comes forward once.
        let raise = {
            let mut raised = self.raised.lock().unwrap_or_else(PoisonError::into_inner);
            let due = raised.is_none_or(|at| now.saturating_sub(at) >= RAISE_COOLDOWN_MS);
            if due {
                *raised = Some(now);
            }
            due
        };
        if raise {
            self.native.show_window();
        }
        // Beside the code, this Mac's own name: the sheet puts a computer's name in the question it asks only when the offer's name is this one.
        if let Some(name) = self.native.computer().filter(|name| !name.trim().is_empty()) {
            answer.insert(String::from("computer"), Value::String(name));
        }
        answer.insert(String::from("code"), Value::String(code));
        done(answer)
    }

    /// `hands_set_keep_awake`: applies at once either way, with no confirmation (the person's own choice, and nothing it reaches is theirs to
    /// lose). The Mac is held awake only while it is also linked and not paused (`awake::holds`), and only on AC power.
    fn set_keep_awake(&self, enabled: bool) -> Value {
        let on = self.lock().keep_awake;
        if enabled != on {
            if awake::write(&self.dir.join(awake::FILE), enabled).is_err() {
                return refused(Refusal::NotSaved);
            }
            let mut inner = self.lock();
            inner.keep_awake = enabled;
            self.bump(&mut inner);
        }
        log::event("hands.keep_awake", &[("on", u64::from(enabled))]);
        self.hold_awake();
        done(members(json!({"enabled": enabled})))
    }

    /// `hands_set_slack_code`: "Start Code sessions from Slack on this Mac" (Slack gateway spec 2.5). Off applies at once, from here or from any device. On is a
    /// loosening: it goes only through the native confirmation, in its own fixed words, with "Don't Allow" the default, and nothing but the person's yes
    /// writes the file (`confirm_alone` gives a `Confirmed` only for that).
    fn set_slack_code(&self, on: bool) -> Value {
        if on == self.lock().slack_code {
            return done(members(json!({"enabled": on})));
        }
        if on {
            let Some(confirmation) = slack_code_words() else {
                return refused(Refusal::Unavailable);
            };
            if let Err(refusal) = self.confirm_alone(&confirmation) {
                return refused(refusal);
            }
        }
        if slack_code::write(&self.dir.join(slack_code::FILE), on).is_err() {
            return refused(Refusal::NotSaved);
        }
        let mut inner = self.lock();
        inner.slack_code = on;
        self.bump(&mut inner);
        drop(inner);
        if !on {
            self.native.stop_channel_runs();
        }
        log::event("hands.slack_code", &[("on", u64::from(on))]);
        done(members(json!({"enabled": on})))
    }

    /// Puts "Start Code sessions from Slack" off and ends what it started, for an unlink and for a new link: the switch was this person's yes for the account this Mac
    /// was linked to, and a link to another account, or the same again, starts with it off and asks anew.
    fn clear_slack_code(&self) {
        if slack_code::write(&self.dir.join(slack_code::FILE), false).is_err() {
            log::event("hands.slack_code_not_cleared", &[]);
        }
        self.lock().slack_code = false;
        self.native.stop_channel_runs();
    }

    /// A coding call of origin `channel` found the switch off (`exec::Host::slack_code_refused`, after the call was answered): raises the same native
    /// confirmation, at most once a day. On Allow the switch is on for the next message; nothing is held or resent.
    fn raise_slack_code(&self) {
        let path = self.dir.join(slack_code::ASKED_FILE);
        let now = self.native.now();
        if self.lock().slack_code || !slack_code::may_ask(&path, now) {
            return;
        }
        slack_code::note_asked(&path, now);
        let _ = self.set_slack_code(true);
    }

    /// Holds the Mac awake, or lets it sleep, as the setting, the link and Pause say now. Read apart, as the link is never held with the
    /// settings' lock.
    fn hold_awake(&self) {
        let (on, paused) = {
            let inner = self.lock();
            (inner.keep_awake, inner.store.settings().paused)
        };
        let linked = self.linked().identity().is_some();
        self.native.hold_awake(awake::holds(on, linked, paused));
    }

    /// `login_item_set`: applies at once either way, with no confirmation; the system's own Login Items list shows it and removes it.
    fn set_login_item(&self, enabled: bool) -> Value {
        let Some(on) = self.native.login_item() else {
            return refused(Refusal::Unavailable);
        };
        if enabled == on || self.native.set_login_item(enabled) {
            log::event("hands.login_item", &[("on", u64::from(enabled))]);
            // Read back: a login item the system wants approved first (it opened Login Items for that) isn't on yet.
            done(members(json!({"enabled": self.native.login_item().unwrap_or(enabled)})))
        } else {
            refused(Refusal::NotSaved)
        }
    }

    // One native confirmation of something apart from the settings, under the limits every loosening's has: one at a time, and none for 10
    // minutes after three declines. Only the person's yes comes back as `Ok`.
    fn confirm_alone(&self, confirmation: &Confirmation) -> Result<Confirmed, Refusal> {
        let now = self.native.now();
        let ask = {
            let mut inner = self.lock();
            if inner.panel {
                return Err(Refusal::Busy);
            }
            let ask = match inner.confirmations.open(now) {
                Ok(ask) => ask,
                Err(AskRefused::Busy) => return Err(Refusal::Busy),
                Err(AskRefused::Cooldown) => return Err(Refusal::Throttled),
            };
            inner.panel = true;
            self.bump(&mut inner);
            ask
        };
        let answered = {
            let _no_input = self.gate.hold_for_confirmation();
            self.native.confirm(confirmation)
        };
        let mut inner = self.lock();
        let answer = match answered {
            Confirm::Yes(_) => Answer::Yes,
            Confirm::No => Answer::No,
            Confirm::Closed => Answer::Closed,
        };
        inner.confirmations.close(ask, answer, self.native.now());
        inner.panel = false;
        self.bump(&mut inner);
        match answered {
            Confirm::Yes(confirmed) => Ok(confirmed),
            Confirm::No => Err(Refusal::Declined),
            Confirm::Closed => Err(Refusal::Closed),
        }
    }

    /// What the menu bar shows, and the version it was read at: whether hands are paused and linked, whether the connection is up, and
    /// where Sylo works, by the name the system gives the app.
    pub fn glance(&self) -> (u64, Glance) {
        let (paused, version) = {
            let inner = self.lock();
            (inner.store.settings().paused, inner.version)
        };
        let doing = self.exec.doing();
        let (linked, line) = self.line_shown();
        let acting = doing.acting.map(|app| self.native.apps(&[app]).into_iter().next().flatten().map(|found| found.name));
        let elsewhere = linked && line.state == State::Elsewhere;
        let place = if linked { self.place_now() } else { Place::Unknown };
        (
            version,
            Glance {
                paused,
                linked,
                online: linked && line.state == State::Online,
                elsewhere,
                acting,
                asking: doing.asking,
                place,
                signed_out: linked && line.session == SessionWord::SignedOut,
            },
        )
    }

    // Where the Sylo lives by the head this host checked; another computer only by a name the window gave that very computer's id.
    fn place_now(&self) -> Place {
        let Some(placed) = self.signer.get().and_then(|signer| signer.placed()) else {
            return Place::Unknown;
        };
        match placed.home {
            Home::None => Place::Cloud,
            Home::This => Place::ThisComputer,
            Home::Other(home) => match &self.lock().place_name {
                Some((device, name)) if *device == home => Place::Computer(name.clone()),
                _ => Place::Unknown,
            },
        }
    }

    /// `hands_session { session }`: the page's session secret, for the core's own renewal of edge tokens. Taken only as base64url of 32 bytes and only
    /// while this host is linked (a first link still goes through `hands_token`); a build with no backend or no way out to it takes none, and its page
    /// goes on handing every token. The answer says nothing of it.
    fn session(&self, session: &Offered) -> Value {
        let Some(line) = self.line.get() else {
            return refused(Refusal::Unsupported);
        };
        let Some(session) = Session::from_text(&session.0) else {
            return refused(Refusal::Invalid);
        };
        if !self.is_linked() {
            return refused(Refusal::Invalid);
        }
        let held = self.linked();
        line.tell(&held, Event::Session(session));
        done(Map::new())
    }

    /// `hands_session_forget`: the person signed out.
    fn session_forget(&self) -> Value {
        let Some(line) = self.line.get() else {
            return refused(Refusal::Unsupported);
        };
        let held = self.linked();
        line.tell(&held, Event::SessionForget);
        done(Map::new())
    }

    /// `hands_place`: remembers what the window calls a computer. A name that is empty, too long, or has control characters is refused.
    fn place(&self, device: &str, name: &str) -> Value {
        let name = name.trim();
        let device = super::b64u::decode(device).ok().and_then(|bytes| <[u8; 16]>::try_from(bytes).ok());
        let (Some(device), true) = (device, !name.is_empty() && name.chars().count() <= MAX_PLACE_NAME && !name.chars().any(char::is_control)) else {
            return refused(Refusal::Invalid);
        };
        let mut inner = self.lock();
        if inner.place_name.as_ref().is_none_or(|(kept, was)| *kept != device || was != name) {
            inner.place_name = Some((device, String::from(name)));
            self.bump(&mut inner);
        }
        done(Map::new())
    }

    /// Waits until the version isn't `after`, or for `timeout`, and gives the version then. Unlike `hands_wait` it reads nothing from the
    /// system meanwhile, and holds none of the page's waits.
    pub fn wait_moved(&self, after: u64, timeout: Duration) -> u64 {
        let inner = self.lock();
        let (inner, _) = self.changed.wait_timeout_while(inner, timeout, |inner| inner.version == after).unwrap_or_else(PoisonError::into_inner);
        inner.version
    }

    /// `hands_token`: an edge token for the host's own connection. The host reads its claims itself and takes it only for this build's
    /// edge, valid now, and for the account the device is linked to. For a device not linked yet it is a first link, which is made, with
    /// no question to the person, only when the token's account is the one this Mac's own device belongs to. A build with no edge takes none.
    fn token(&self, token: &Offered, device: Option<&NamedDevice>) -> Value {
        let Some(line) = self.line.get() else {
            return refused(Refusal::Unsupported);
        };
        let link = self.linked();
        let checked = link.check(&token.0, line.env, self.native.now());
        match checked {
            Ok(Checked::Token(token)) => {
                // The device named with it is checked first: one that isn't the link's account's device, or a head older than the last
                // named, refuses the token too, so the host never connects as a device it can't prove (rule 972).
                let named = self.signer.get().and_then(|signer| signer.device());
                if let Some(device) = device
                    && let Err(why) = self.name_device(&link, line.env, device)
                {
                    log::event("hands.device_refused", &[("why", device_place(why))]);
                    return refused(Refusal::Invalid);
                }
                self.note_account(&link, line.env);
                line.tell(&link, Event::Token(token));
                // Which device the link was made under, as against the one named now, is on the page's state: it reads it again.
                let changed = self.signer.get().and_then(|signer| signer.device()) != named;
                drop(link);
                // The chain the window just gave may be the one a waiting grant needed.
                self.retry_grant();
                if changed {
                    self.bump(&mut self.lock());
                }
                done(Map::new())
            }
            Ok(Checked::FirstLink(first)) => {
                drop(link);
                self.first_link(line, first, device)
            }
            Err(why) => {
                log::event("hands.token_refused", &[("why", why_place(why))]);
                // still `invalid`; `why` says in a word which claim it was, for the page's plain line
                let mut answer = refused(Refusal::Invalid);
                answer["why"] = json!(why.name());
                answer
            }
        }
    }

    /// The window's own path (`code_local`): the host id it may use, when the token is the linked account's own and this host stands (linked, Remote on, not paused).
    /// A device not linked, or another account's token, has none: the account is never taken from the window, only checked against the link.
    pub(super) fn local_check(&self, token: &Offered) -> Result<String, &'static str> {
        let line = self.line.get().ok_or("unsupported")?;
        match self.linked().check(&token.0, line.env, self.native.now()) {
            Ok(Checked::Token(_)) => {}
            Ok(Checked::FirstLink(_)) => return Err("not_linked"),
            Err(_) => return Err("invalid"),
        }
        self.local_standing().ok_or("denied")
    }

    /// The linked host's id, while it serves: linked, Remote on and not paused. The one test every command of `code_local` repeats.
    pub(super) fn local_standing(&self) -> Option<String> {
        stands(self.linked().identity().map(|identity| String::from(identity.host_id())), &self.settings())
    }

    pub(super) const fn local(&self) -> &super::code_local::Local {
        &self.local
    }

    pub(super) fn local_driver(&self) -> Option<Driver> {
        self.line.get().map(|line| line.running.driver().clone())
    }

    /// The device the page named, taken by the signer for the link's account: `Err` with why, a word of the signer's, when it isn't.
    fn name_device(&self, link: &Link, env: &'static str, device: &NamedDevice) -> Result<(), &'static str> {
        let signer = self.signer(env).ok_or("unsupported")?;
        let account = link.account().and_then(|account| super::b64u::decode(account).ok()).and_then(|bytes| <[u8; 32]>::try_from(bytes).ok());
        signer.pin(account);
        if device.head.len() > MAX_HEAD_TEXT {
            return Err("malformed");
        }
        let head = super::b64u::decode(&device.head).map_err(|_| "malformed")?;
        signer.name(&device.tag, &head)?;
        self.keep_named(link, device);
        // A page that gives the chain whole refreshes the one a Remote grant is checked against; the core checks it again from its genesis.
        if let Some(heads) = chain_of(device) {
            let _ = signer.anchored(&device.tag, &heads);
        }
        Ok(())
    }

    // What the page named is written down beside the link, so a host started with no page names its signer from it (`name_from_kept`).
    fn keep_named(&self, link: &Link, device: &NamedDevice) {
        if let Some(identity) = link.identity()
            && kept::write_named(&self.dir, identity.host_id(), &device.tag, &device.head).is_err()
        {
            log::event("hands.named_not_kept", &[]);
        }
    }

    // At start, with the link read and before it is told to the driver: the device the page last named is named again, through the same checks.
    // One that fails them names nothing, and the host waits for the page.
    fn name_from_kept(&self, link: &Link, env: &'static str) {
        let Some(host) = link.identity().map(Identity::host_id) else {
            return;
        };
        let Some((tag, head)) = kept::read_named(&self.dir, host) else {
            return;
        };
        if self.name_device(link, env, &NamedDevice { tag, head, heads: Vec::new() }).is_err() {
            log::event("hands.named_refused", &[]);
        }
    }

    /// `remote_grant { grant }` (device-host rule 122): the grant the server holds, checked in the crypto core against the account's chain and
    /// this host's account, and kept only when it verifies with a `seq` above the newest kept. A grant that fails any check, or an older one, changes
    /// nothing and is no error; one that waits for the chain the window has not given yet is tried again when it does.
    fn take_grant(&self, text: &str) {
        let Ok(bytes) = super::b64u::decode(text) else {
            return;
        };
        let Some(signer) = self.signer.get().cloned().or_else(|| self.line.get().and_then(|line| self.signer(line.env))) else {
            return;
        };
        let last = self.lock().store.grant_seq();
        match signer.remote_grant(&bytes, last, self.native.now()) {
            Ok(says) => {
                let mut inner = self.lock();
                inner.pending_grant = None;
                match inner.store.take_grant(says, &bytes) {
                    Ok(true) => {
                        log::event("hands.remote_grant", &[("on", u64::from(says.on)), ("seq", says.seq)]);
                        self.bump(&mut inner);
                        drop(inner);
                        self.exec.status_moved();
                    }
                    Ok(false) => {}
                    Err(_) => log::event("hands.remote_grant_unsaved", &[]),
                }
            }
            Err(code) if code == "no_chain" => self.lock().pending_grant = Some(bytes),
            Err(code) => log::event_words("hands.remote_grant_refused", &[("code", refusal_word(&code))], &[]),
        }
    }

    /// Tries again the grant that waited for the chain, now that the window may have given it; and checks the grant kept against that
    /// chain, which may now hold a rotation the grant is older than.
    fn retry_grant(&self) {
        self.recheck_grant();
        let waiting = self.lock().pending_grant.take();
        if let Some(bytes) = waiting {
            self.take_grant(&super::b64u::encode(&bytes));
        }
    }

    /// The grant kept, checked again in the core against the chain the host now has (device-host rule 122): one signed under a head older
    /// than a rotation the chain holds ended with that rotation, and is kept as off from here on (`Store::end_grant`). Only that answer,
    /// on a chain the core verified from its genesis, ends it: no chain, a chain that doesn't reach the grant's head yet, or any other
    /// refusal changes nothing.
    fn recheck_grant(&self) {
        let Some(signer) = self.signer.get().cloned() else {
            return;
        };
        let kept = {
            let inner = self.lock();
            // Whatever the person's own Off here says: a grant that says on would turn Remote on the day they take that Off away.
            inner.store.grant_on().then(|| inner.store.grant_bytes().map(<[u8]>::to_vec)).flatten().map(|bytes| (bytes, inner.store.grant_seq()))
        };
        let Some((bytes, seq)) = kept else {
            return;
        };
        if signer.remote_grant(&bytes, seq.saturating_sub(1), self.native.now()).is_err_and(|code| code == super::remote_grant::BEFORE_ROTATION) {
            let mut inner = self.lock();
            match inner.store.end_grant() {
                Ok(true) => log::event("hands.remote_grant_ended", &[("seq", seq)]),
                Ok(false) => return,
                Err(_) => log::event("hands.remote_grant_unsaved", &[]),
            }
            self.bump(&mut inner);
            drop(inner);
            self.exec.status_moved();
        }
    }

    /// What this host's device signs with (the client protocol, rules 972 to 977), made once the system's keys are there: none on a system
    /// whose host signs nothing.
    fn signer(&self, env: &'static str) -> Option<Arc<dyn Sign>> {
        if let Some(signer) = self.signer.get() {
            return Some(Arc::clone(signer));
        }
        let made = self.native.signer(env)?;
        Some(Arc::clone(self.signer.get_or_init(|| made)))
    }

    // The one moment the host trusts a token it can't check by signature: a first link. A Mac signed in to an account links to it with no
    // question, and to no other. What the token's account is held up against is not the page's word but the system's: the device the page
    // names is opened from the vault the system keeps for it, and the account's chain the page hands over must be signed by the identity
    // key that vault's root key makes and list that device (`Sign::anchor`). A page that names another account's token, a chain of
    // another identity, or no device at all makes no link, and nothing is shown.
    //
    // A page can make a vault and an account of its own, so the account also has to be the one this Mac was first linked to
    // (`ACCOUNT_FILE`, kept across unlinks, which the page can ask for). The first link of a Mac pins it with no question; a link to any
    // other account, which is the person signing in to another here, is their own yes in the native sheet, with its limits (one at a time,
    // and none for 10 minutes after three declines).
    fn first_link(&self, line: &Line, first: FirstLink, device: Option<&NamedDevice>) -> Value {
        let unlinks = self.unlinks.load(Ordering::SeqCst);
        let Some(device) = device else {
            log::event("hands.link_refused", &[("why", 0)]);
            return refused(Refusal::Unavailable);
        };
        let Some(heads) = chain_of(device) else {
            log::event("hands.link_refused", &[("why", if device.heads.is_empty() { 1 } else { 3 })]);
            return refused(Refusal::Invalid);
        };
        let Some(signer) = self.signer(line.env) else {
            log::event("hands.link_refused", &[("why", 0)]);
            return refused(Refusal::Unavailable);
        };
        let Some((account, made_under)) = signer.anchored(&device.tag, &heads) else {
            log::event("hands.link_refused", &[("why", 2)]);
            return refused(Refusal::Invalid);
        };
        let Some(anchored) = first.anchored(&account) else {
            log::event("hands.link_refused", &[("why", 2)]);
            return refused(Refusal::Invalid);
        };
        // Another account than the one this Mac worked for, or a record that can't be read: only the person's yes, in a sheet of the host's
        // own, links it. Nothing kept at all (a new Mac) is the first link, which pins with no question.
        let asks = match account::read(&self.dir.join(ACCOUNT_FILE), line.env) {
            Record::Missing => false,
            Record::Account(known) => known != account,
            Record::Unreadable => true,
        };
        if asks {
            let Some(confirmation) = driver::label_of(&*line.system).and_then(|label| link_words(label.as_str())) else {
                return refused(Refusal::Unavailable);
            };
            if let Err(refusal) = self.confirm_alone(&confirmation) {
                return refused(refusal);
            }
        }
        let Some(identity) = self.new_identity(line, made_under) else {
            return refused(Refusal::Unavailable);
        };
        if let Err(refusal) = self.make_link(line, anchored, identity, &account, unlinks) {
            return refused(refusal);
        }
        self.keep_named(&self.linked(), device);
        self.after_link();
        done(Map::new())
    }

    // A new host id and secret for a link made under `device`, from the system's randomness.
    fn new_identity(&self, line: &Line, device: Option<[u8; 16]>) -> Option<Identity> {
        let mut random = [0_u8; 48];
        let made = if line.system.random(&mut random) { Identity::from_random(&random) } else { None };
        made.map(|identity| identity.with_device(device))
    }

    // Links the device to the first link's account with `identity` and keeps it: the link's file, the account this Mac works for, the runs
    // opened, and the driver told, all under the link's lock. `Changed` when the page unlinked meanwhile (`unlinks` no longer holds) or the
    // device was linked meanwhile; `NotSaved` when it couldn't be kept (and then it is no link).
    fn make_link(&self, line: &Line, anchored: AnchoredLink, identity: Identity, account: &[u8; 32], unlinks: u64) -> Result<(), Refusal> {
        let mut link = self.linked();
        // The page unlinked meanwhile, as it does when they sign out: what was read no longer holds.
        if self.unlinks.load(Ordering::SeqCst) != unlinks {
            return Err(Refusal::Changed);
        }
        // Linked meanwhile: the pin stays where it is.
        let Ok(token) = link.link(anchored, identity.clone()) else {
            return Err(Refusal::Changed);
        };
        // A link that can't be kept is no link: the device would come back from a restart as a host your Sylo still lists.
        if kept::write_with(&self.dir.join(LINK_FILE), line.env, &link, self.native.secrets().as_deref()).is_err() {
            link.forget();
            log::event("hands.link_not_kept", &[]);
            return Err(Refusal::NotSaved);
        }
        // The account this Mac works for, so a page that makes an account of its own can't link it later without the person's yes.
        if account::keep(&self.dir.join(ACCOUNT_FILE), line.env, account).is_err() {
            link.forget();
            let _ = kept::write_with(&self.dir.join(LINK_FILE), line.env, &link, self.native.secrets().as_deref());
            log::event("hands.link_not_kept", &[]);
            return Err(Refusal::NotSaved);
        }
        // A new link starts with Slack's switch off: it was another link's yes.
        self.clear_slack_code();
        // Under the lock, with the unlink check above: an unlink that comes later closes runs after this.
        self.native.open_runs();
        let identity = self.on_this_machine(&link, line, identity);
        line.tell(&link, Event::Linked { identity, token: Some(token) });
        Ok(())
    }

    // What a new link brings with it, once it is kept.
    fn after_link(&self) {
        // A link covers where Sylo's files go: the settings say "in your files", and new files only go in the Sylo folder.
        if self.brings_folders() {
            self.keep_sylo_folder();
        }
        self.retry_grant();
        log::event("hands.linked", &[]);
        self.bump(&mut self.lock());
        self.hold_awake();
    }

    /// `hands_relink`: the link made again under the device the page names now, for the account this Mac works for, with no question and no
    /// sheet, ever. It answers `{replaced}`, the host id it replaced or none. The checks are `first_link`'s, in its order: the token's claims,
    /// the chain, the account this Mac's own device (the one named) belongs to, and the token naming it; then the account this Mac keeps
    /// must be that account, and for a linked host the link's own pin too (a mismatch is refused and changes nothing).
    ///
    /// - A linked host (the move): `replaces` must be its host id. A new host id and secret, the same pin, kept under the named device
    ///   before the old secret is forgotten, so a crash leaves the old link or the new one and never neither. The connection says
    ///   `host_leave` for the old host if it is open.
    /// - An unlinked host (recovery of a link a device change forgot): only when `machine` is the id this computer keeps for the account,
    ///   read and never made, and then it is `first_link`'s keeping.
    fn relink(&self, token: &Offered, device: &NamedDevice, replaces: Option<&str>, machine: Option<&str>) -> Value {
        let Some(line) = self.line.get() else {
            return refused(Refusal::Unsupported);
        };
        let unlinks = self.unlinks.load(Ordering::SeqCst);
        let no = |why: u64, refusal: Refusal| {
            log::event("hands.relink_refused", &[("why", why)]);
            refused(refusal)
        };
        let checked = self.linked().check_relink(&token.0, line.env, self.native.now());
        let Ok(first) = checked else {
            return no(1, Refusal::Invalid);
        };
        let Some(heads) = chain_of(device) else {
            return no(2, Refusal::Invalid);
        };
        let Some(signer) = self.signer(line.env) else {
            return no(3, Refusal::Unavailable);
        };
        let Some((account, made_under)) = signer.anchored(&device.tag, &heads) else {
            return no(4, Refusal::Invalid);
        };
        let Some(anchored) = first.anchored(&account) else {
            return no(4, Refusal::Invalid);
        };
        // Only the account this Mac works for: never a question, so never another.
        if account::read(&self.dir.join(ACCOUNT_FILE), line.env) != Record::Account(account) {
            return no(5, Refusal::Invalid);
        }
        let current = self.linked().identity().map(|identity| String::from(identity.host_id()));
        let Some(current) = current else {
            // Recovery: an unlinked host takes this only for the computer that is this one.
            let here = Machines::new(self.dir.join(machine::DIR)).existing(&super::b64u::encode(&account));
            if machine.is_none() || machine != here.as_deref() {
                return no(7, Refusal::NotThisMac);
            }
            let Some(identity) = self.new_identity(line, made_under) else {
                return no(3, Refusal::Unavailable);
            };
            if let Err(refusal) = self.make_link(line, anchored, identity, &account, unlinks) {
                return no(8, refusal);
            }
            if let Err(why) = self.name_device(&self.linked(), line.env, device) {
                log::event("hands.device_refused", &[("why", device_place(why))]);
            }
            self.after_link();
            log::event("hands.relinked", &[("kind", 1)]);
            return done(members(json!({"replaced": Value::Null})));
        };
        if replaces != Some(current.as_str()) {
            return no(6, Refusal::Invalid);
        }
        let Some(identity) = self.new_identity(line, made_under) else {
            return no(3, Refusal::Unavailable);
        };
        let path = self.dir.join(LINK_FILE);
        let secrets = self.native.secrets();
        {
            let mut link = self.linked();
            if self.unlinks.load(Ordering::SeqCst) != unlinks || link.identity().map(Identity::host_id) != Some(current.as_str()) {
                return no(8, Refusal::Changed);
            }
            let before = link.clone();
            let Ok((token, old)) = link.relink(anchored, identity.clone()) else {
                return no(8, Refusal::Changed);
            };
            // The new link is kept before the old one is forgotten.
            if kept::write_with(&path, line.env, &link, secrets.as_deref()).is_err() {
                *link = before;
                let _ = kept::write_with(&path, line.env, &link, secrets.as_deref());
                if let Some(secrets) = &secrets {
                    secrets.forget(identity.host_id());
                }
                log::event("hands.link_not_kept", &[]);
                return no(9, Refusal::NotSaved);
            }
            if let Some(secrets) = &secrets {
                secrets.forget(old.host_id());
            }
            // The signer names the device the link was made under, so the new host proves as it, never as the one it replaced.
            if let Err(why) = self.name_device(&link, line.env, device) {
                log::event("hands.device_refused", &[("why", device_place(why))]);
            }
            let identity = self.on_this_machine(&link, line, identity);
            line.tell(&link, Event::Relinked { identity, token });
        }
        log::event("hands.relinked", &[("kind", 0)]);
        self.bump(&mut self.lock());
        done(members(json!({"replaced": current})))
    }

    /// A Mac linked before the account was kept (an older build, or a start that came between the link and its record) works for the account
    /// its link names: keeping it now means the page can't unlink the Mac and link it to an account of its own with no question. A record
    /// that is kept already, or one that can't be read, is left to `first_link`, which asks.
    fn note_account(&self, link: &Link, env: &str) {
        let path = self.dir.join(ACCOUNT_FILE);
        let named = link.account().and_then(|account| super::b64u::decode(account).ok()).and_then(|bytes| <[u8; 32]>::try_from(bytes).ok());
        if let Some(account) = named
            && account::read(&path, env) == Record::Missing
            && account::keep(&path, env, &account).is_err()
        {
            log::event("hands.account_not_kept", &[]);
        }
    }

    // Whether a link brings the Sylo folder: a Mac's and a PC's do. A PC linked by a build that brought none gets it once at its next start, as a
    // Mac linked before the folder was made at the link does. Not while the hands may not run (a PC whose Sylo runs elevated makes no folder):
    // nothing is tried then and no marker written, so the one try is left for a start that can make it.
    fn brings_folders(&self) -> bool {
        matches!(self.platform, Platform::Macos | Platform::Windows) && self.native.no_hands().is_none()
    }

    // The Sylo folder, made and kept at the link, so a first file or folder can go in it (nothing else makes it: the home folder takes no
    // new file, rule 19). It adds nothing but that folder and loosens nothing else, so it needs no yes of its own. Only a `~/Sylo` this
    // call makes is kept (`make_new_sylo_folder`): one that is there already, a link or a folder the person made, is left as it is.
    fn keep_sylo_folder(&self) {
        // A folder made here is not made again at a later start.
        let _ = fs::write(self.dir.join(SYLO_FOLDER_FILE), b"");
        self.make_and_keep_sylo_folder();
    }

    // A host linked before the Sylo folder was made at the link has none. Once, at its start, it gets the same folder a new link makes
    // now: the host is linked already, and that is the link that makes the folder. It is tried once only
    // (`SYLO_FOLDER_FILE`, written before anything is looked at, so a start with no home folder uses it up too), so a folder the person
    // later removes stays removed. It leaves the settings' reset notice alone (rule 32): it only adds the folder.
    fn keep_sylo_folder_once(&self) {
        let marker = self.dir.join(SYLO_FOLDER_FILE);
        if marker.exists() || fs::write(&marker, b"").is_err() {
            return;
        }
        self.make_and_keep_sylo_folder();
    }

    fn make_and_keep_sylo_folder(&self) {
        let mut inner = self.lock();
        if inner.store.settings().folders.iter().any(|folder| folder.sylo) {
            return;
        }
        let Some(root) = self.make_new_sylo_folder() else {
            return;
        };
        if inner.store.keep_sylo_folder_for_linked(&root).is_err() {
            // Nothing keeps it, so the empty folder this call made is taken away again: a PC's its own way, as it was made.
            if self.platform == Platform::Windows {
                self.native.unmake_sylo_folder(&root);
            } else {
                let _ = fs::remove_dir(&root);
            }
        }
        self.bump(&mut inner);
    }

    // `~/Sylo`, made by this call and nothing else: private to the person (0700), and only when nothing is at that path at all, so never
    // through a link and never a folder the person made. It is under the home folder as the system resolves it, outside what is protected
    // and no broad folder (rule 32).
    fn make_new_sylo_folder(&self) -> Option<String> {
        // A PC's home is canonical text by its own rules, which no call of the standard library reads: the PC makes the folder its own way.
        if self.platform == Platform::Windows {
            return self.native.new_sylo_folder(self.home.as_deref()?);
        }
        let home = fs::canonicalize(self.home.as_deref()?).ok()?;
        let home = home.to_str()?;
        let root = format!("{home}/Sylo");
        if fs::symlink_metadata(&root).is_ok() || paths::is_protected(&root, home) || paths::broad(&root, home).is_some() {
            return None;
        }
        #[cfg(unix)]
        let made = std::os::unix::fs::DirBuilderExt::mode(&mut fs::DirBuilder::new(), 0o700).create(&root);
        #[cfg(not(unix))]
        let made = fs::DirBuilder::new().create(&root);
        made.ok()?;
        let resolved = fs::canonicalize(&root).ok()?;
        (resolved.to_str() == Some(root.as_str()) && resolved.is_dir()).then_some(root)
    }

    /// `hands_unlink`: at once, as it only takes away. The link is forgotten, pin and identity both, your Sylo hears `host_leave` when
    /// the host is connected, and the calls it holds stop. Linking again is a new first link, with a new id and secret.
    fn unlink(&self) -> Value {
        let Some(line) = self.line.get() else {
            return refused(Refusal::Unsupported);
        };
        self.unlinks.fetch_add(1, Ordering::SeqCst);
        kept::forget_named(&self.dir);
        // An unlinked host signs for no account.
        if let Some(signer) = self.signer.get() {
            signer.pin(None);
        }
        let forgotten = {
            let mut link = self.linked();
            let linked = link.identity().is_some();
            link.forget();
            // Told whether or not a link was found here: whatever the connection holds, an unlink ends it.
            line.tell(&link, Event::Unlinked);
            linked.then(|| kept::write_with(&self.dir.join(LINK_FILE), line.env, &link, self.native.secrets().as_deref()))
        };
        // An unlinked device has no one to answer for a run: it ends with the link, as it does at a Pause. Last, so a link made meanwhile
        // (which opens runs under the lock) is closed again, and outside the lock, as ending runs can wait on a start in progress.
        self.native.close_runs();
        self.clear_slack_code();
        // Keeping the Mac awake was for the Sylo it was linked to: it ends with the link, and a new link asks again.
        self.end_keep_awake();
        let Some(forgotten) = forgotten else {
            return done(Map::new());
        };
        log::event("hands.unlinked", &[]);
        self.bump(&mut self.lock());
        // Unlinked for as long as the app runs either way; a file that couldn't be removed would link the device again at the next start.
        if forgotten.is_err() {
            log::event("hands.link_not_removed", &[]);
            return refused(Refusal::NotSaved);
        }
        done(Map::new())
    }

    // Turns keeping the Mac awake off, as unlinking does: kept first, then let go. A file that can't be changed still lets go now.
    fn end_keep_awake(&self) {
        if self.lock().keep_awake {
            if awake::write(&self.dir.join(awake::FILE), false).is_err() {
                log::event("hands.keep_awake_not_saved", &[]);
            }
            let mut inner = self.lock();
            inner.keep_awake = false;
            self.bump(&mut inner);
        }
        self.hold_awake();
    }

    // Whether the device is linked, and what its connection shows.
    // The id this computer keeps for the account the host is linked to (client protocol rule 825), which the page writes into its own device's
    // record so the person's devices read this Mac and its Chrome extensions as one computer. None until linked; it only reads, never makes one.
    fn machine_here(&self) -> Option<String> {
        let held = self.linked();
        let account = held.account()?;
        Machines::new(self.dir.join(machine::DIR)).existing(account)
    }

    fn line_shown(&self) -> (bool, Shown) {
        let Some(line) = self.line.get() else {
            return (false, Shown::default());
        };
        let linked = self.linked().identity().is_some();
        (linked, line.running.driver().shown())
    }

    /// `hands_pause`, the Ask's own Pause, and `host_pause`: kept at once, and then nothing of the host goes on. The call in flight stops
    /// before its next commit point, the calls that wait are refused, and an open Ask is withdrawn.
    fn pause_now(&self) -> Value {
        let answer = self.change(vec![Change::Pause], Panel::Free);
        self.exec.paused(self);
        self.hold_awake();
        answer
    }

    /// `hands_set_remote`: Remote on or off for this computer (rule 62). Off applies at once, as a Pause does. On is a loosening: it waits for
    /// the person's yes in the native confirmation on this Mac, which is the only way it goes on; the page never sends anything that makes it.
    fn set_remote(&self, on: bool) -> Value {
        let answer = self.change(vec![Change::SetRemote(on)], Panel::Free);
        self.exec.status_moved();
        answer
    }

    // Whether a chosen folder is an Obsidian vault, as `hands_state` says it: true or false, or null for a vault-shaped folder in a place macOS
    // guards while Full Disk Access is not held, which the host does not look inside (rule 54), so it can't tell.
    fn vault_of(&self, folder: &FolderSetting, full_disk: bool) -> Value {
        let Some(home) = self.home.as_deref() else { return Value::Bool(false) };
        let root = folder.root.as_str();
        // A PC's canonical text names nothing the standard library reads: the PC reads the folder's listing its own way, and guards no place.
        if self.platform == Platform::Windows {
            return Value::Bool(paths::broad(root, home).is_none() && !paths::is_protected(root, home) && self.native.holds_a_vault(root) == Some(true));
        }
        if paths::broad(root, home).is_some() || paths::is_protected(root, home) || paths::unread(root, home, true) {
            return Value::Bool(false);
        }
        if !full_disk && paths::unread(root, home, false) {
            return if folder.is_vault_shaped() { Value::Null } else { Value::Bool(false) };
        }
        Value::Bool(super::obsidian::is_vault(root))
    }

    fn read_live(&self) -> Live {
        Live { permissions: self.native.permissions() }
    }

    // Keeps what the system said last, and moves the version when it changed.
    fn note_live(&self, live: Live) {
        let mut inner = self.lock();
        if inner.live.as_ref() != Some(&live) {
            inner.live = Some(live);
            self.bump(&mut inner);
        }
    }

    /// `hands_state`: whether hands work here and how they're set, without anything an op read: the permissions and the folders in `~` form.
    fn state(&self) -> Value {
        // What the system says is noted first, and the settings and the version are read together after: a change after either moves the
        // version past the one returned here, so the page's next wait returns.
        let live = self.read_live();
        let permissions = live.permissions.to_json();
        let full_disk = live.permissions.full_disk_access == Status::Granted;
        self.note_live(live);
        let (settings, reset, panel, version, keep_awake, slack_code_on) = {
            let inner = self.lock();
            (inner.store.settings().clone(), inner.reset, inner.panel, inner.version, inner.keep_awake, inner.slack_code)
        };
        // After the version, so a call or an Ask that starts later, or a connection that moves, moves it past the one returned here.
        let doing = self.exec.doing();
        let (linked, line) = self.line_shown();
        let machine = if linked { self.machine_here() } else { None };
        // The name System Settings gives this Mac, as it says it to your Sylo: what the sidebar calls this Mac until the person gives it another.
        let computer = self.line.get().and_then(|line| super::driver::label_of(&*line.system)).map(|label| String::from(label.as_str()));
        let home = self.home.as_deref();
        // Whether Chrome is here, and whether the Sylo extension is in it already, so setup can say what is next (`browser_manifest`).
        let chrome_installed = home.is_some_and(|home| super::browser_manifest::chrome_installed(Path::new(home)));
        let chrome_extension = home
            .and_then(|home| super::browser_manifest::chrome_folder(Path::new(home)))
            .is_some_and(|chrome| super::browser_manifest::extension_found(&chrome));
        super::browser_manifest::named_at_once(chrome_extension && linked);
        let folders: Vec<Value> = settings
            .folders
            .iter()
            .map(|folder| {
                json!({
                    "folder": tilde(&folder.root, home),
                    "sylo": folder.sylo,
                    "see": folder.see.name(),
                    "change": folder.change.name(),
                    "delete": folder.delete.name(),
                    "vault": self.vault_of(folder, full_disk),
                })
            })
            .collect();
        // Where the person loads the extension from when Chrome takes it from a folder, once the app has made it; the store route has none.
        let extension = self.extension.as_deref().filter(|folder| extension_folder::installed(folder)).and_then(Path::to_str).map(|folder| tilde(folder, home));
        let mut state = json!({
            "supported": true,
            "version": version,
            "paused": settings.paused,
            "remote": settings.remote,
            "reset": reset,
            "linked": linked,
            "connection": if linked { connection_name(line.state) } else { "off" },
            "wantsToken": linked && line.wants_token,
            "session": if linked { line.session.name() } else { "none" },
            "acting": doing.acting,
            "asking": doing.asking,
            "confirming": panel,
            "permissions": permissions,
            "folders": folders,
            "keepAwake": keep_awake,
            "slackCode": slack_code_on,
            "extensionFolder": extension,
            "chromeExtension": chrome_extension,
            "chromeInstalled": chrome_installed,
            "machine": machine,
            "computerName": computer,
            "link": self.link_shown(),
        });
        // Only where the hands may not run at all, so the page can say why: a PC while Sylo runs elevated.
        if let Some(why) = self.native.no_hands() {
            state["noHands"] = json!(why);
        }
        state
    }

    // Which link the Mac holds and whether it was made under the device the page names now: `this`, `other`, or `unknown` for a link made
    // before the device was recorded. With no device named yet a link that records one is taken as the device it was made under: the page
    // moves a link only for a difference the host has seen. Ids only, never the secret.
    fn link_shown(&self) -> Value {
        let held = self.linked();
        let Some(identity) = held.identity() else {
            return Value::Null;
        };
        let named = self.signer.get().and_then(|signer| signer.device());
        let made = match (identity.device(), named) {
            (None, _) => "unknown",
            (Some(made), Some(named)) if made != named => "other",
            _ => "this",
        };
        json!({"hostId": identity.host_id(), "made": made})
    }

    /// `hands_wait`: returns once the version isn't `after`, or after `timeout_ms`, with the version then. The system's permissions are read
    /// again every second meanwhile, so a grant in System Settings shows while setup is open.
    fn wait(&self, after: u64, timeout_ms: u64) -> Value {
        if timeout_ms > MAX_WAIT_MS {
            return refused(Refusal::Invalid);
        }
        {
            let mut inner = self.lock();
            if inner.waiting >= MAX_WAITERS {
                return refused(Refusal::Busy);
            }
            inner.waiting += 1;
        }
        let _waiting = Waiting(self);
        let deadline = Instant::now() + Duration::from_millis(timeout_ms);
        let version = loop {
            let live = self.read_live();
            self.note_live(live);
            let inner = self.lock();
            let left = deadline.saturating_duration_since(Instant::now());
            if inner.version != after || left.is_zero() {
                break inner.version;
            }
            let (inner, _) = self
                .changed
                .wait_timeout_while(inner, left.min(Duration::from_millis(POLL_MS)), |inner| inner.version == after)
                .unwrap_or_else(PoisonError::into_inner);
            if inner.version != after {
                break inner.version;
            }
        };
        done(members(json!({"version": version})))
    }

    /// `hands_activity`: up to `limit` entries numbered below `before`, newest first. Their labels may name a recipient, a note's title or a
    /// file's name, never what anything holds; folders are in `~` form.
    fn activity(&self, before: Option<u64>, limit: u64) -> Value {
        let Some(limit) = usize::try_from(limit).ok().filter(|limit| (1..=MAX_READ).contains(limit)) else {
            return refused(Refusal::Invalid);
        };
        let read = ActivityLog::open(&self.dir).and_then(|log| log.read(before, limit, self.native.now()));
        let Ok(read) = read else {
            return refused(Refusal::Unavailable);
        };
        let home = self.home.as_deref();
        let entries: Vec<Value> = read.iter().map(|entry| entry_json(entry, home)).collect();
        done(members(json!({"entries": entries})))
    }

    /// `hands_request_permission`: one of the system's own prompts, nothing else.
    fn request(&self, kind: &str) -> Value {
        let prompt = match kind {
            "accessibility" => Prompt::Accessibility,
            "screenRecording" => Prompt::ScreenRecording,
            "calendars" => Prompt::Calendars,
            "contacts" => Prompt::Contacts,
            "apps" => Prompt::Apps,
            _ => return refused(Refusal::Invalid),
        };
        if self.requesting.swap(true, Ordering::SeqCst) {
            return refused(Refusal::Busy);
        }
        let asked = {
            let _requesting = Requesting(&self.requesting);
            self.native.request(&prompt)
        };
        let live = self.read_live();
        self.note_live(live);
        if asked { done(Map::new()) } else { refused(Refusal::Unavailable) }
    }

    /// `hands_open_settings`: one of the fixed panes of System Settings.
    fn open_settings(&self, pane: &str) -> Value {
        match Pane::from_name(pane) {
            Some(pane) if self.native.open_pane(pane) => done(Map::new()),
            Some(_) => refused(Refusal::Unavailable),
            None => refused(Refusal::Invalid),
        }
    }

    /// `hands_reset_permission`: forgets what macOS holds for this app under Accessibility, Screen Recording or Full Disk Access, so the next
    /// ask is a fresh one. For an entry left by another copy of Sylo (same name, another signature) that macOS shows switched on and still
    /// refuses. Only these three panes, only this app's own id, and only ever taking away: nothing is granted. Refused unless the permission
    /// definitely reads not granted: a working grant is not the page's to wipe (Full Disk Access cannot be given back without System Settings),
    /// and a reading the host could not make (`Unknown`) is not a definite no.
    fn reset_permission(&self, pane: &str) -> Value {
        let Some(pane @ (Pane::Accessibility | Pane::ScreenRecording | Pane::FullDiskAccess)) = Pane::from_name(pane) else {
            return refused(Refusal::Invalid);
        };
        let permissions = self.native.permissions();
        let now = match pane {
            Pane::Accessibility => permissions.accessibility,
            Pane::ScreenRecording => permissions.screen_recording,
            _ => permissions.full_disk_access,
        };
        if matches!(now, Status::Granted | Status::Unknown) {
            return refused(Refusal::Invalid);
        }
        if self.native.reset_permission(pane) {
            log::event("hands.reset_permission", &[("pane", pane as u64)]);
            let live = self.read_live();
            self.note_live(live);
            done(Map::new())
        } else {
            refused(Refusal::Unavailable)
        }
    }

    /// `hands_set_policy`: the changes together, or none of them.
    fn set_policy(&self, changes: &Value) -> Value {
        let Some(asked) = asked_all(changes) else {
            return refused(Refusal::Invalid);
        };
        let settings = self.settings();
        match self.resolve(&settings, asked) {
            Ok(changes) => self.change(changes, Panel::Free),
            Err(refusal) => refused(refusal),
        }
    }

    // The page names folders in `~` form; the settings hold canonical paths.
    fn resolve(&self, settings: &Policy, asked: Vec<Asked>) -> Result<Vec<Change>, Refusal> {
        let home = self.home.as_deref();
        let root = |folder: &str| {
            settings.folders.iter().find(|setting| tilde(&setting.root, home) == folder).map(|setting| setting.root.clone()).ok_or(Refusal::NotChosen)
        };
        asked
            .into_iter()
            .map(|asked| match asked {
                Asked::Remove(folder) => Ok(Change::RemoveFolder(root(&folder)?)),
                Asked::Set { folder, class, verdict } => Ok(Change::SetFolder { root: root(&folder)?, class, verdict }),
                Asked::KeepSylo => Ok(Change::ChooseFolder { root: self.sylo_folder()?, sylo: true }),
            })
            .collect()
    }

    // ~/Sylo as a canonical path, whether or not it exists yet: a link there counts where it leads, and that must be a folder the rules allow.
    fn sylo_folder(&self) -> Result<String, Refusal> {
        // A PC's home is canonical text by its own rules, which no call of the standard library reads: the PC walks `~/Sylo` its own way.
        if self.platform == Platform::Windows {
            return self.native.sylo_folder();
        }
        let home = self.home.as_deref().ok_or(Refusal::Unavailable)?;
        let path = format!("{home}/Sylo");
        let root = match fs::canonicalize(&path) {
            Ok(resolved) if !resolved.is_dir() => return Err(Refusal::Unavailable),
            Ok(resolved) => resolved.to_str().map(String::from).ok_or(Refusal::Protected)?,
            Err(error) if error.kind() == io::ErrorKind::NotFound && fs::symlink_metadata(&path).is_err() => path,
            Err(_) => return Err(Refusal::Unavailable),
        };
        if paths::is_protected(&root, home) { Err(Refusal::Protected) } else { Ok(root) }
    }

    /// Makes `changes`: at once when they only tighten; otherwise what they tighten at once, and the rest only after the person's yes in a
    /// native confirmation, and only if what they were shown is still exactly what would loosen.
    fn change(&self, changes: Vec<Change>, panel: Panel) -> Value {
        let now = self.native.now();
        let before = {
            let mut inner = self.lock();
            let current = inner.store.settings().clone();
            let after = match policy::apply(&current, &changes) {
                Ok(after) => after,
                Err(refusal) => return refused(Refusal::of(refusal)),
            };
            if !policy::loosens(&current, &after) {
                return self.save(&mut inner, &changes, None);
            }
            let tightening = tightening(&current, &after);
            if !tightening.is_empty() {
                let saved = self.save(&mut inner, &tightening, None);
                if saved["ok"] != Value::Bool(true) {
                    return saved;
                }
            }
            if inner.confirmations.cooling(now) {
                return refused(Refusal::Throttled);
            }
            // Turned away before the system is asked to name an app, so the answers meanwhile can't say which apps this Mac has.
            if inner.panel && panel == Panel::Free {
                return refused(Refusal::Busy);
            }
            inner.store.settings().clone()
        };
        let Ok(after) = policy::apply(&before, &changes) else {
            return refused(Refusal::Invalid);
        };
        let names = self.names(&after);
        let Some(confirmation) = describe(&before, &after, &names, self.home.as_deref()) else {
            return refused(Refusal::NotInstalled);
        };
        let ask = {
            let mut inner = self.lock();
            if inner.panel && panel == Panel::Free {
                return refused(Refusal::Busy);
            }
            let ask = match inner.confirmations.open(now) {
                Ok(ask) => ask,
                Err(AskRefused::Busy) => return refused(Refusal::Busy),
                Err(AskRefused::Cooldown) => return refused(Refusal::Throttled),
            };
            inner.panel = true;
            self.bump(&mut inner);
            ask
        };
        let answered = {
            let _no_input = self.gate.hold_for_confirmation();
            self.native.confirm(&confirmation)
        };
        let mut inner = self.lock();
        let answer = match answered {
            Confirm::Yes(_) => Answer::Yes,
            Confirm::No => Answer::No,
            Confirm::Closed => Answer::Closed,
        };
        inner.confirmations.close(ask, answer, self.native.now());
        inner.panel = false;
        self.bump(&mut inner);
        let confirmed = match answered {
            Confirm::Yes(confirmed) => confirmed,
            Confirm::No => return refused(Refusal::Declined),
            Confirm::Closed => return refused(Refusal::Closed),
        };
        // The settings may have changed while the person read the confirmation: it holds only for exactly what it showed.
        let current = inner.store.settings().clone();
        let still = policy::apply(&current, &changes).ok().and_then(|after| describe(&current, &after, &names, self.home.as_deref()));
        if still.as_ref() != Some(&confirmation) {
            return refused(Refusal::Changed);
        }
        if let Err(refusal) = self.make_sylo_folder(&changes) {
            return refused(refusal);
        }
        self.save(&mut inner, &changes, Some(confirmed))
    }

    // The names the system gives every broad folder in `settings`, under their paths, for the confirmation to show.
    fn names(&self, settings: &Policy) -> HashMap<String, String> {
        let mut names: HashMap<String, String> = HashMap::new();
        let home = self.home.as_deref().unwrap_or_default();
        for folder in settings.folders.iter().filter(|folder| paths::broad(&folder.root, home).is_some()) {
            names.extend(self.native.folder_name(&folder.root).map(|name| (folder.root.clone(), name)));
        }
        names
    }

    // The Sylo folder is made once the person said yes to it, private to them, and must still resolve to where they were shown.
    fn make_sylo_folder(&self, changes: &[Change]) -> Result<(), Refusal> {
        for change in changes {
            if let Change::ChooseFolder { root, sylo: true } = change {
                if self.platform == Platform::Windows {
                    self.make_pc_sylo_folder(root)?;
                    continue;
                }
                if fs::symlink_metadata(root).is_err() {
                    #[cfg(unix)]
                    let made = std::os::unix::fs::DirBuilderExt::mode(&mut fs::DirBuilder::new(), 0o700).create(root);
                    #[cfg(not(unix))]
                    let made = fs::DirBuilder::new().create(root);
                    made.map_err(|_| Refusal::Unavailable)?;
                }
                let resolved = fs::canonicalize(root).map_err(|_| Refusal::Changed)?;
                if resolved.to_str() != Some(root.as_str()) || !resolved.is_dir() {
                    return Err(Refusal::Changed);
                }
            }
        }
        Ok(())
    }

    // A PC's, made its own way where nothing at all is at `~/Sylo` (one there is left as it is), and `~/Sylo` must still lead to the folder the
    // person was shown, or the folder this call made is taken away again. One it could not make is kept all the same, as one the person removed is.
    fn make_pc_sylo_folder(&self, root: &str) -> Result<(), Refusal> {
        let made = self.native.new_sylo_folder(self.home.as_deref().ok_or(Refusal::Unavailable)?);
        if self.native.sylo_folder().is_ok_and(|now| now == root) {
            return Ok(());
        }
        if let Some(made) = made {
            self.native.unmake_sylo_folder(&made);
        }
        Err(Refusal::Changed)
    }

    fn save(&self, inner: &mut Inner, changes: &[Change], confirmed: Option<Confirmed>) -> Value {
        let wanted = policy::apply(inner.store.settings(), changes).ok();
        let saved = inner.store.change(changes, confirmed);
        // A tightening holds even when the file can't be written; a loosening doesn't, and the settings stay as they were.
        let in_effect = wanted.as_ref() == Some(inner.store.settings());
        if saved.is_ok() {
            inner.reset = false;
        }
        self.bump(inner);
        match saved {
            Ok(()) => done(members(json!({"saved": true}))),
            Err(NotChanged::Refused(refusal)) => refused(Refusal::of(refusal)),
            Err(NotChanged::NotSaved(_)) if in_effect => {
                log::event("hands.settings_not_saved", &[]);
                done(members(json!({"saved": false})))
            }
            Err(NotChanged::NotSaved(_)) => refused(Refusal::NotSaved),
        }
    }

    /// `hands_choose`: the system's picker, whose choice is the person's own act and so needs no second confirmation, unless the folder
    /// chosen is a broad one, which the confirmation then names (rule 32). The page never sends a path. The kind `vault` is the folder
    /// picker for an Obsidian vault: the pick is the person's yes to Sylo adding notes there, and a broad folder is no vault. A PC has only that
    /// kind: its files ops reach the user folder already, so an ordinary folder chosen there would add nothing.
    fn choose(&self, kind: &str) -> Value {
        let vault = match kind {
            "folder" if self.platform == Platform::Windows => return refused(Refusal::Unavailable),
            "folder" => false,
            "vault" => true,
            _ => return refused(Refusal::Invalid),
        };
        {
            let mut inner = self.lock();
            if inner.panel {
                return refused(Refusal::Busy);
            }
            inner.panel = true;
            self.bump(&mut inner);
        }
        // The window's one panel stays held from the picker through a broad folder's confirmation, so no other sheet comes between them.
        let picked = {
            let _no_input = self.gate.hold_for_confirmation();
            self.native.pick()
        };
        let answer = self.chose(vault, picked);
        let mut inner = self.lock();
        inner.panel = false;
        self.bump(&mut inner);
        answer
    }

    // What the picker's answer does, while the window's panel is still held.
    fn chose(&self, vault: bool, picked: Picked) -> Value {
        match picked {
            Picked::Cancelled => refused(Refusal::Cancelled),
            Picked::Unreadable => refused(Refusal::Invalid),
            // A PC chooses vaults alone, and walks the path its own way: the standard library gives `\\?\C:\...`, which no canonical path is.
            Picked::Folder { .. } if self.platform == Platform::Windows && !vault => refused(Refusal::Unavailable),
            Picked::Folder { path, confirmed } if self.platform == Platform::Windows => match self.native.chosen_folder(&path) {
                Ok(root) => self.chose_pc_vault(&root, confirmed),
                Err(refusal) => refused(refusal),
            },
            Picked::Folder { path, confirmed } => {
                let root = fs::canonicalize(&path).ok().filter(|root| root.is_dir()).and_then(|root| root.to_str().map(String::from));
                match root.filter(|root| paths::is_canonical(root)) {
                    Some(root) if vault => self.chose_vault(&root, confirmed),
                    Some(root) => self.chose_folder(&root, confirmed),
                    None => refused(Refusal::Invalid),
                }
            }
        }
    }

    // Adds the folder the person picked as an Obsidian vault, by its canonical path, with a vault's defaults (rule 19): their pick is yes
    // enough for reading it and adding to it. A broad folder is no vault, and one macOS guards is kept without looking inside it, as the
    // host asks the system nothing there without Full Disk Access (rule 54): the answer says so, and the page says Full Disk Access is needed.
    // Anything else must hold a `.obsidian` folder, or nothing is added.
    fn chose_vault(&self, root: &str, confirmed: Confirmed) -> Value {
        let Some(home) = self.home.as_deref() else {
            return refused(Refusal::Unavailable);
        };
        if paths::is_protected(root, home) || paths::unread(root, home, true) {
            return refused(Refusal::Protected);
        }
        if paths::broad(root, home).is_some() {
            return refused(Refusal::NotAVault);
        }
        let needs_disk = self.native.permissions().full_disk_access != Status::Granted && paths::unread(root, home, false);
        if !needs_disk && !super::obsidian::is_vault(root) {
            return refused(Refusal::NotAVault);
        }
        let answer = self.save(&mut self.lock(), &[Change::ChooseVault(String::from(root))], Some(confirmed));
        let answer = with(answer, "folder", Value::String(tilde(root, Some(home))));
        if needs_disk { with(answer, "needsFullDiskAccess", Value::Bool(true)) } else { answer }
    }

    // As `chose_vault`, for the folder a PC's own walk gave: a PC guards no place behind a grant, so its listing is always read, and a folder whose
    // listing the disk would not give is no vault. The user folder, a folder above it and anything kept out never get that far.
    fn chose_pc_vault(&self, root: &str, confirmed: Confirmed) -> Value {
        let Some(home) = self.home.as_deref() else {
            return refused(Refusal::Unavailable);
        };
        if paths::is_protected(root, home) {
            return refused(Refusal::Protected);
        }
        if paths::broad(root, home).is_some() || self.native.holds_a_vault(root) != Some(true) {
            return refused(Refusal::NotAVault);
        }
        let answer = self.save(&mut self.lock(), &[Change::ChooseVault(String::from(root))], Some(confirmed));
        with(answer, "folder", Value::String(tilde(root, Some(home))))
    }

    // Adds the folder the person chose in the picker, by its canonical path. Their choice there is yes enough for an ordinary folder. A
    // broad one is added only on the confirmation's yes, which says how much it covers; the picker's own yes then goes unused (rule 32).
    fn chose_folder(&self, root: &str, confirmed: Confirmed) -> Value {
        let Some(home) = self.home.as_deref() else {
            return refused(Refusal::Unavailable);
        };
        if paths::is_protected(root, home) {
            return refused(Refusal::Protected);
        }
        let changes = vec![Change::ChooseFolder { root: String::from(root), sylo: false }];
        let answer = match paths::broad(root, home) {
            Some(_) => self.change(changes, Panel::Held),
            None => self.save(&mut self.lock(), &changes, Some(confirmed)),
        };
        with(answer, "folder", Value::String(tilde(root, Some(home))))
    }
}

impl exec::Host for Hands {
    fn exec(&self) -> &Exec {
        &self.exec
    }

    fn settings(&self) -> Policy {
        Self::settings(self)
    }

    fn paused(&self) -> bool {
        self.lock().store.settings().paused
    }

    fn slack_code(&self) -> bool {
        self.lock().slack_code
    }

    fn slack_code_refused(&self) {
        self.raise_slack_code();
    }

    fn pause(&self) {
        let _ = self.pause_now();
    }

    fn noted(&self) {
        self.bump(&mut self.lock());
    }

    fn signing(&self) -> Option<(Arc<dyn Sign>, String)> {
        let signer = self.signer(self.line.get()?.env)?;
        let host_id = self.linked().identity().map(|identity| String::from(identity.host_id()))?;
        Some((signer, host_id))
    }
}

impl driver::Up for Hands {
    fn backend(&self) -> Option<Backend> {
        self.line.get().and_then(|line| Backend::of_this_build(line.env))
    }

    // The same reading as the page's token, so a token the core got is held to the same account, environment and times. A device not linked is
    // another's: the core's session is only ever for the account this computer is linked to.
    fn check_token(&self, token: &str) -> Result<super::link::EdgeToken, TokenRefused> {
        let line = self.line.get().ok_or(TokenRefused::WrongEnv)?;
        match self.linked().check(token, line.env, self.native.now()) {
            Ok(Checked::Token(token)) => Ok(token),
            Ok(Checked::FirstLink(_)) => Err(TokenRefused::OtherAccount),
            Err(why) => Err(why),
        }
    }

    fn session_secrets(&self) -> Option<Arc<dyn kept::Secrets>> {
        self.native.session_secrets()
    }

    fn signer(&self) -> Option<Arc<dyn Sign>> {
        self.signer.get().cloned()
    }

    fn remote_grant(&self, grant: &str) {
        self.take_grant(grant);
    }

    fn call(self: Arc<Self>, call: super::wire::HostCall, read_at: u64) {
        exec::run(&self, call, read_at);
    }

    fn cancel(&self, call_id: &str) {
        self.exec.cancel(self, call_id);
    }

    fn let_go_of_prepares(&self) {
        let held = self.exec.let_go_of_prepares();
        log::event("hands.prepares_let_go", &[("held", held as u64)]);
    }

    fn stop_acting(&self) {
        self.native.end_runs();
        driver::Up::let_go_of_prepares(self);
    }

    fn readiness(&self) -> Option<readiness::Remote> {
        let signals = self.native.readiness()?;
        let facts = readiness::Facts { remote_off: self.local_off(), needs_access: self.native.permissions().full_disk_access != Status::Granted };
        Some(signals.shown(facts, self.native.now() / 1000))
    }

    fn pause(&self) {
        let _ = self.pause_now();
    }

    fn paused(&self) -> bool {
        exec::Host::paused(self)
    }

    fn ops(&self) -> Vec<&'static str> {
        self.exec.ops()
    }

    fn now(&self) -> u64 {
        self.native.now()
    }

    // Only the link the refused host had is forgotten: one the person made since, with its new id, stays.
    fn forget(&self, host_id: &str) {
        {
            let mut link = self.linked();
            if link.identity().is_none_or(|identity| identity.host_id() != host_id) {
                return;
            }
            link.forget();
            kept::forget_named(&self.dir);
            // An unlinked device keeps no file, whatever environment it was linked in.
            if kept::write_with(&self.dir.join(LINK_FILE), "", &link, self.native.secrets().as_deref()).is_err() {
                log::event("hands.link_not_removed", &[]);
            }
        }
        // Outside the link's lock, as `unlink` does: ending runs can wait on a start in progress.
        self.native.close_runs();
        self.bump(&mut self.lock());
    }

    fn moved(&self) {
        self.bump(&mut self.lock());
    }

    // The server took a proof of the link by `device`: a link that records no device records this one, written with the link.
    fn platform(&self) -> Platform {
        self.platform
    }

    fn keep_device(&self, host_id: &str, device: [u8; 16]) {
        let Some(line) = self.line.get() else {
            return;
        };
        {
            let mut link = self.linked();
            if !link.record_device(host_id, device) {
                return;
            }
            // A link that can't be written again is recorded in memory for this run and learned again at the next.
            if kept::write_with(&self.dir.join(LINK_FILE), line.env, &link, self.native.secrets().as_deref()).is_err() {
                log::event("hands.link_not_kept", &[]);
            }
        }
        self.bump(&mut self.lock());
    }
}

/// The connection as the page names it.
const fn connection_name(state: State) -> &'static str {
    match state {
        State::NotLinked => "off",
        State::Offline => "offline",
        State::Connecting => "connecting",
        State::Online => "connected",
        State::Outdated => "outdated",
        // The page says the Mac is offline; the menu bar says where the person's Sylo lives.
        State::Elsewhere => "offline",
    }
}

// Why a token wasn't taken, as a number for the log, which holds nothing of the token.
/// Why a named device was refused, as a number for the log: the signer's words, in a fixed order, and 0 for any other.
fn device_place(why: &str) -> u64 {
    const WORDS: [&str; 6] = ["unsupported", "not_linked", "malformed", "no_device", "other_account", "stale"];
    WORDS.iter().position(|word| *word == why).map_or(0, |at| at as u64 + 1)
}

/// The chain of heads the page named for a first link, decoded, or none when there is none or it is too long to be an account's.
fn chain_of(device: &NamedDevice) -> Option<Vec<Vec<u8>>> {
    if device.heads.is_empty() || device.heads.len() > MAX_CHAIN {
        return None;
    }
    let mut total = 0_usize;
    device
        .heads
        .iter()
        .map(|head| {
            total = total.saturating_add(head.len());
            if head.len() > MAX_HEAD_TEXT || total > MAX_CHAIN_TEXT { None } else { super::b64u::decode(head).ok() }
        })
        .collect()
}

// The words a refused grant is logged under: the core's codes and nothing the grant held.
fn refusal_word(code: &str) -> &'static str {
    [
        "wrong_account",
        "unknown_bundle_head",
        "unknown_key",
        "wrong_key_role",
        "bad_signature",
        "stale_item",
        "not_yet_valid",
        "not_linked",
        "unsupported",
        "invalid_object",
        "before_rotation",
    ]
    .into_iter()
    .find(|word| *word == code)
    .unwrap_or("other")
}

const fn why_place(why: TokenRefused) -> u64 {
    match why {
        TokenRefused::Malformed => 1,
        TokenRefused::WrongEnv => 2,
        TokenRefused::WrongAudience => 3,
        TokenRefused::Expired => 4,
        TokenRefused::NotYetValid => 5,
        TokenRefused::NoAccount => 6,
        TokenRefused::OtherAccount => 7,
    }
}

/// Whether the window's one panel is free for a confirmation to take, or the caller holds it already, as the picker does when its choice
/// still needs the confirmation.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Panel {
    Free,
    Held,
}

/// What going from `before` to `after` tightens, as changes that loosen nothing: tightening applies at once wherever it comes from (rule 32),
/// even beside a loosening the person may yet decline.
pub fn tightening(before: &Policy, after: &Policy) -> Vec<Change> {
    let mut changes = Vec::new();
    if after.paused && !before.paused {
        changes.push(Change::Pause);
    }
    if before.remote && !after.remote {
        changes.push(Change::SetRemote(false));
    }
    for setting in &before.folders {
        match after.folders.iter().find(|next| next.root == setting.root) {
            None => changes.push(Change::RemoveFolder(setting.root.clone())),
            Some(next) => {
                changes.extend(
                    [OpClass::See, OpClass::Change, OpClass::Delete]
                        .into_iter()
                        .filter(|class| next.verdict(*class) > setting.verdict(*class))
                        .map(|class| Change::SetFolder { root: setting.root.clone(), class, verdict: next.verdict(class) }),
                );
            }
        }
    }
    changes
}

// Counts one wait while it holds, however it ends.
struct Waiting<'a>(&'a Hands);

// Marks a system prompt as showing until the request ends, however it ends.
struct Requesting<'a>(&'a AtomicBool);

impl Drop for Requesting<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::SeqCst);
    }
}

impl Drop for Waiting<'_> {
    fn drop(&mut self) {
        let mut inner = self.0.lock();
        inner.waiting = inner.waiting.saturating_sub(1);
    }
}

// Adds a member to an answer that succeeded.
fn with(answer: Value, name: &str, value: Value) -> Value {
    match answer {
        Value::Object(mut members) if members.get("ok") == Some(&Value::Bool(true)) => {
            members.insert(String::from(name), value);
            Value::Object(members)
        }
        other => other,
    }
}

fn entry_json(entry: &Entry, home: Option<&str>) -> Value {
    let target = if entry.target.starts_with('/') { tilde(&entry.target, home) } else { entry.target.clone() };
    json!({
        "seq": entry.seq,
        "at": entry.at,
        "target": target,
        "op": entry.op,
        "outcome": entry.outcome.token(),
        "code": entry.code,
        "ms": entry.ms,
        "label": entry.label,
    })
}

/// The update commands, which the updater answers on every system, with a host or without (`capabilities/device.json`): `None` for any other
/// command. A build that checks for no update answers each as unavailable. `open` opens the one download page the updater made, for a `.deb`.
fn update_answer(updates: Option<&Arc<Updates>>, request: &Request, open: impl FnOnce(&Url) -> bool) -> Option<Value> {
    if !matches!(request, Request::UpdateState | Request::UpdateInstall | Request::UpdateCheck | Request::UpdateOpenDownload) {
        return None;
    }
    let Some(updates) = updates else {
        return Some(refused(Refusal::Unavailable));
    };
    Some(match request {
        Request::UpdateState => done(members(updates.status().json())),
        // The answer comes once the feed answered (its timeout at most), with what it found and the state after.
        Request::UpdateCheck => {
            let checked = updates.check();
            let mut answer = members(updates.status().json());
            answer.insert(String::from("checked"), json!(checked.name()));
            done(answer)
        }
        // On success the app ends here (Windows' setup ends it itself), so an answer that arrives says it is waiting, or couldn't.
        Request::UpdateInstall => match updates.install() {
            Installed::Restarting => done(Map::new()),
            Installed::Waiting => done(members(json!({"waiting": true}))),
            Installed::Nothing | Installed::Failed => refused(Refusal::Unavailable),
        },
        // Only the address the updater made for a newer package at its check; the page names none.
        _ => match updates.download_page() {
            Some(page) if open(&page) => done(Map::new()),
            _ => refused(Refusal::Unavailable),
        },
    })
}

/// On a computer whose agent installs the app's updates itself (`updates::host`), the update commands are its: the state it says, a Check and a
/// Restart left for it; a `.deb`'s download page is no Mac's or PC's. `None` everywhere else, and for any other command.
#[cfg(any(target_os = "macos", target_os = "windows"))]
fn agent_update_answer(identifier: &str, running: &str, request: &Request) -> Option<Value> {
    use crate::updates::host::{self, Command, Here};
    let command = match request {
        Request::UpdateState => Command::State,
        Request::UpdateCheck => Command::Check,
        Request::UpdateInstall => Command::Install,
        _ => return None,
    };
    let files = host::owned(identifier, running)?;
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |since| u64::try_from(since.as_millis()).unwrap_or(u64::MAX));
    let here = Here { running, press: &host::PRESS, moved: command != Command::Check && host::moved(running) };
    let answer = host::answer(&files, command, now, &here);
    Some(if answer.get("unavailable").is_some() { refused(Refusal::Unavailable) } else { done(members(answer)) })
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
const fn agent_update_answer(_: &str, _: &str, _: &Request) -> Option<Value> {
    None
}

// The window's commands. Each runs off the main thread: a wait or a confirmation can take minutes, and the window must not stall meanwhile.
async fn run(handle: AppHandle, request: Request) -> Value {
    let hands = handle.try_state::<Arc<Hands>>().map(|hands| Arc::clone(hands.inner()));
    let updates = handle.try_state::<Arc<Updates>>().map(|updates| Arc::clone(updates.inner()));
    let identifier = handle.config().identifier.clone();
    let running = handle.package_info().version.to_string();
    let answered = tauri::async_runtime::spawn_blocking(move || {
        if let Some(answered) = agent_update_answer(&identifier, &running, &request) {
            return answered;
        }
        if let Some(answered) = update_answer(updates.as_ref(), &request, open_in_browser) {
            return answered;
        }
        answer(hands.as_deref(), request)
    })
    .await;
    answered.unwrap_or_else(|_| refused(Refusal::Unavailable))
}

#[tauri::command]
async fn hands_state(handle: AppHandle) -> Value {
    run(handle, Request::State).await
}

#[tauri::command]
async fn hands_wait(handle: AppHandle, after: u64, timeout_ms: u64) -> Value {
    run(handle, Request::Wait { after, timeout_ms }).await
}

#[tauri::command]
async fn hands_activity(handle: AppHandle, before: Option<u64>, limit: u64) -> Value {
    run(handle, Request::Activity { before, limit }).await
}

#[tauri::command]
async fn hands_request_permission(handle: AppHandle, kind: String) -> Value {
    run(handle, Request::RequestPermission { kind }).await
}

#[tauri::command]
async fn hands_open_settings(handle: AppHandle, pane: String) -> Value {
    run(handle, Request::OpenSettings { pane }).await
}

#[tauri::command]
async fn hands_set_policy(handle: AppHandle, changes: Value) -> Value {
    run(handle, Request::SetPolicy { changes }).await
}

#[tauri::command]
async fn hands_pause(handle: AppHandle, paused: bool) -> Value {
    run(handle, Request::Pause { paused }).await
}

#[tauri::command]
async fn hands_choose(handle: AppHandle, kind: String) -> Value {
    run(handle, Request::Choose { kind }).await
}

// The token goes to the host's own check and nowhere else: never to a log, and no answer says what it held.
#[tauri::command]
async fn hands_token(handle: AppHandle, token: String, device: Option<NamedDevice>) -> Value {
    run(handle, Request::Token { token: Offered::new(token), device }).await
}

#[tauri::command]
async fn hands_unlink(handle: AppHandle) -> Value {
    run(handle, Request::Unlink).await
}

#[tauri::command]
async fn login_item_get(handle: AppHandle) -> Value {
    run(handle, Request::LoginItem).await
}

#[tauri::command]
async fn login_item_set(handle: AppHandle, enabled: bool) -> Value {
    run(handle, Request::SetLoginItem { enabled }).await
}

#[tauri::command]
async fn app_relaunch(handle: AppHandle) -> Value {
    run(handle, Request::Relaunch).await
}

#[tauri::command]
async fn hands_set_keep_awake(handle: AppHandle, enabled: bool) -> Value {
    run(handle, Request::SetKeepAwake { enabled }).await
}

#[tauri::command]
async fn update_state(handle: AppHandle) -> Value {
    run(handle, Request::UpdateState).await
}

#[tauri::command]
async fn update_install(handle: AppHandle) -> Value {
    run(handle, Request::UpdateInstall).await
}

// Takes no argument: the feed it asks is the one the build was made with.
#[tauri::command]
async fn update_check(handle: AppHandle) -> Value {
    run(handle, Request::UpdateCheck).await
}

// Takes no argument: the address it opens is the one the updater made, never one the page gives.
#[tauri::command]
async fn update_open_download(handle: AppHandle) -> Value {
    run(handle, Request::UpdateOpenDownload).await
}

// Takes no argument: the code is in the answer, to the page at the app's own address alone, and nowhere else.
#[tauri::command]
async fn hands_take_join(handle: AppHandle) -> Value {
    run(handle, Request::TakeJoin).await
}

#[tauri::command]
async fn hands_reset_permission(handle: AppHandle, pane: String) -> Value {
    run(handle, Request::ResetPermission { pane }).await
}

#[tauri::command]
async fn hands_set_remote(handle: AppHandle, on: bool) -> Value {
    run(handle, Request::SetRemote { on }).await
}

// The token goes to the host's own check and nowhere else, as `hands_token`'s does.
#[tauri::command]
async fn hands_relink(handle: AppHandle, token: String, device: NamedDevice, replaces: Option<String>, machine: Option<String>) -> Value {
    run(handle, Request::Relink { token: Offered::new(token), device, replaces, machine }).await
}

// Display only: the name goes nowhere but the menu bar's line.
#[tauri::command]
async fn hands_place(handle: AppHandle, device: String, name: String) -> Value {
    run(handle, Request::Place { device, name }).await
}

#[tauri::command]
async fn hands_set_slack_code(handle: AppHandle, on: bool) -> Value {
    run(handle, Request::SetSlackCode { on }).await
}

// The session goes to the host's own check and nowhere else, as `hands_token`'s does.
#[tauri::command]
async fn hands_session(handle: AppHandle, session: String) -> Value {
    run(handle, Request::Session { session: Offered::new(session) }).await
}

#[tauri::command]
async fn hands_session_forget(handle: AppHandle) -> Value {
    run(handle, Request::SessionForget).await
}

/// The window's command handler: exactly `COMMANDS`, which the capability grants to the window `main` and to no other address.
pub fn handler() -> impl Fn(tauri::ipc::Invoke) -> bool + Send + Sync + 'static {
    tauri::generate_handler![
        hands_state,
        hands_wait,
        hands_activity,
        hands_request_permission,
        hands_open_settings,
        hands_set_policy,
        hands_pause,
        hands_choose,
        hands_token,
        hands_unlink,
        login_item_get,
        login_item_set,
        app_relaunch,
        crate::window::window_tint,
        hands_set_keep_awake,
        update_state,
        update_install,
        update_check,
        update_open_download,
        hands_take_join,
        hands_reset_permission,
        hands_set_remote,
        hands_relink,
        hands_place,
        crate::notify::notify_show,
        crate::notify::notify_previews_get,
        crate::notify::notify_previews_set,
        crate::diagnostics::diagnostics_take,
        hands_set_slack_code,
        hands_session,
        hands_session_forget,
    ]
}

/// Starts the host where this system has one (macOS, and Windows), for the commands to reach. Elsewhere, or when its folder can't be made, the
/// commands answer that hands aren't supported.
pub fn start(handle: &AppHandle) {
    #[cfg(target_os = "macos")]
    if let Some(hands) = super::macos::open(handle) {
        let hands = Arc::new(hands);
        super::macos::connect(handle, &hands);
        let linked = Arc::clone(&hands);
        if handle.config().identifier == sylo_host_core::own_config::DEV_ENV_APP {
            super::browser_manifest::mark_dev_build();
        }
        super::browser_manifest::keep_installed(move || linked.is_linked());
        // The extension for a Chrome that loads it from a folder is made, or made again, here: a new app is what carries a new one.
        if let Ok(data) = handle.path().app_data_dir() {
            super::extension_folder::keep_current(data);
        }
        // What the system says of each permission at start, so a grant that did (or did not) survive a reinstall shows in the log. Read off the
        // start's path: the full-disk probe opens a file.
        let read = Arc::clone(&hands);
        std::thread::spawn(move || {
            super::log::event_words("permissions.state", &read.native.permissions().words(), &[]);
        });
        handle.manage(hands);
    }
    // A PC's host links, says how it stands and runs its own ops (`exec::Exec::on`); the browser is told of it while it is linked, as a Mac's is.
    #[cfg(target_os = "windows")]
    if let Some(hands) = super::windows::open(handle) {
        let hands = Arc::new(hands);
        super::windows::connect(&handle.config().identifier, &hands);
        let linked = Arc::clone(&hands);
        if handle.config().identifier == sylo_host_core::own_config::DEV_ENV_APP {
            super::browser_manifest::mark_dev_build();
        }
        super::browser_manifest::keep_installed(move || linked.is_linked());
        handle.manage(hands);
    }
    // Linux has no host connection yet, so there is no link to wait for: the browser is told of the host as soon as a Sylo extension turns up in
    // it, which answers the computer's name and nothing else.
    #[cfg(target_os = "linux")]
    {
        if let Ok(data) = handle.path().app_data_dir() {
            super::browser_manifest::keep_link_in(&data);
        }
        super::browser_manifest::keep_installed(|| true);
    }
}

/// The copy keys this module shows, with the placeholders it fills in each.
#[cfg(test)]
pub(crate) fn copy_keys() -> Vec<(String, Vec<&'static str>)> {
    let mut keys: Vec<(String, Vec<&'static str>)> = [
        "confirm.title",
        "confirm.title.resume",
        "confirm.title.remote",
        "confirm.title.slack_code",
        "confirm.allow",
        "confirm.dont",
        "confirm.resume",
        "confirm.remote",
        "confirm.slack_code",
        "confirm.slack_code.posture",
    ]
    .into_iter()
    .map(|key| (String::from(key), Vec::new()))
    .collect();
    for key in [
        "confirm.choose_folder",
        "confirm.sylo_folder",
        "confirm.folder.see.allow",
        "confirm.folder.see.ask",
        "confirm.folder.change.allow",
        "confirm.folder.change.ask",
        "confirm.folder.delete.allow",
        "confirm.folder.delete.ask",
    ] {
        keys.push((String::from(key), vec!["folder"]));
    }
    keys.push((String::from("confirm.broad.home"), Vec::new()));
    keys.push((String::from("confirm.broad.holds_home"), vec!["folder"]));
    keys.push((String::from("confirm.broad.disks"), Vec::new()));
    keys.push((String::from("confirm.broad.disk"), vec!["folder"]));
    keys.push((String::from("picker.export"), Vec::new()));
    keys.push((String::from("picker.folder"), Vec::new()));
    for key in ["link.title", "link.works", "link.allow", "link.dont"] {
        keys.push((String::from(key), Vec::new()));
    }
    keys.push((String::from("link.name"), vec!["mac"]));
    keys
}

#[cfg(test)]
mod tests {
    use crate::hands::slack_code;
    use std::collections::{HashMap, VecDeque};
    use std::fs;
    use std::path::{Path, PathBuf};
    use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
    use std::sync::mpsc::{self, Receiver, Sender};
    use std::sync::{Arc, Mutex, PoisonError};
    use std::thread;
    use std::time::Duration;

    use serde_json::{Map, Value, json};

    use super::{
        ACCOUNT_FILE, App, COMMANDS, Confirm, Confirmation, DEVICE_COMMANDS, ELSEWHERE, Hands, MAX_CHAIN, MAX_WAITERS, NamedDevice, Native, Offered,
        POLICY_FILE, Pane, Permissions, Picked, Prompt, Refusal, Request, Status, awake, describe, tightening, tilde, update_answer,
    };
    use crate::hands::account;
    use crate::hands::activity::{ActivityLog, Outcome, Record};
    use crate::hands::connection::State;
    use crate::hands::driver::{self, Driver, Event, System};
    use crate::hands::edge;
    use crate::hands::exec::{self, Host as _, Listener, Presses, Seen};
    use crate::hands::gate::AskSpec;
    use crate::hands::join;
    use crate::hands::kept::{self, Found, LINK_FILE};
    use crate::hands::link::tests::{account, with};
    use crate::hands::machine;
    use crate::hands::ops;
    use crate::hands::ops::{Op, OpClass};
    use crate::hands::policy::{self, Change, Facts, FolderSetting, Policy, Verdict};
    use crate::hands::sign::Sign;
    use crate::hands::store::{self, Confirmed};
    use crate::hands::testing::TempDir;
    use crate::hands::wire::{self, AskEvent, HostCall, HostResult, Platform};
    use crate::updates::testing as updates;

    const HOME: &str = "/Users/ana";
    const INSTALLED: [(&str, &str); 6] = [
        ("com.apple.Notes", "Notes"),
        ("com.apple.mail", "Mail"),
        ("com.apple.Safari", "Safari"),
        ("com.apple.MobileSMS", "Messages"),
        ("com.apple.iCal", "Calendar"),
        ("com.apple.TextEdit", "TextEdit"),
    ];

    /// How the stand-in confirmation answers: at once, or once the test says.
    enum Reply {
        Yes,
        No,
        Closed,
        Hold { shown: Sender<()>, answer: Receiver<bool> },
    }

    /// This Mac's own device, as the system keeps it, for a test: a chain the page names is one head, a byte, and the account it makes is
    /// that byte repeated (as `link::tests::account` writes one). It reads nothing from the page's say-so but the chain. Every tag that
    /// starts with `MacTag` is a device of this Mac, whose id is the tag's bytes.
    #[derive(Default)]
    struct Anchoring {
        named: Mutex<Option<[u8; 16]>>,
    }

    /// A signer whose crypto core is a stand-in that reads a grant as `on:N` or `off:N` and refuses anything else as the core refuses a forged,
    /// another account's or a not yet valid grant, and a `seq` no higher than the newest taken as stale.
    struct Granting {
        chain: AtomicBool,
        /// The `seq` below which a grant is older than a rotation the chain now holds; 0 while it holds none.
        rotated_below: AtomicU64,
    }

    impl Sign for Granting {
        fn proof(&self, _: &str, _: &[u8], _: u64) -> Option<Vec<u8>> {
            None
        }

        fn can_sign(&self) -> bool {
            false
        }

        fn check(&self, _: &[u8], _: &HostCall, _: &str) -> Result<[u8; 32], ops::Code> {
            Err(ops::Code::CannotSign)
        }

        fn approve(&self, _: &[u8; 32], _: &str, _: u64) -> Result<(String, String), ops::Code> {
            Err(ops::Code::CannotSign)
        }

        fn remote_grant(&self, grant: &[u8], last_seq: u64, _now: u64) -> Result<policy::RemoteGrant, String> {
            if !self.chain.load(Ordering::SeqCst) {
                return Err(String::from("no_chain"));
            }
            let text = std::str::from_utf8(grant).map_err(|_| String::from("invalid_object"))?;
            let (on, seq) = match text.split_once(':') {
                Some(("on", seq)) => (true, seq),
                Some(("off", seq)) => (false, seq),
                _ => {
                    return Err(String::from(match text {
                        "other" => "wrong_account",
                        "future" => "not_yet_valid",
                        _ => "bad_signature",
                    }));
                }
            };
            let seq: u64 = seq.parse().map_err(|_| String::from("invalid_object"))?;
            if seq <= last_seq {
                return Err(String::from("stale_item"));
            }
            if seq < self.rotated_below.load(Ordering::SeqCst) {
                return Err(String::from("before_rotation"));
            }
            Ok(policy::RemoteGrant { on, seq })
        }
    }

    fn id_of(tag: &str) -> [u8; 16] {
        let mut id = [0_u8; 16];
        id[..tag.len().min(16)].copy_from_slice(&tag.as_bytes()[..tag.len().min(16)]);
        id
    }

    impl Sign for Anchoring {
        fn proof(&self, _: &str, _: &[u8], _: u64) -> Option<Vec<u8>> {
            self.device().map(|_| b"a host proof".to_vec())
        }

        fn can_sign(&self) -> bool {
            false
        }

        fn check(&self, _: &[u8], _: &HostCall, _: &str) -> Result<[u8; 32], ops::Code> {
            Err(ops::Code::CannotSign)
        }

        fn approve(&self, _: &[u8; 32], _: &str, _: u64) -> Result<(String, String), ops::Code> {
            Err(ops::Code::CannotSign)
        }

        fn anchor(&self, tag: &str, heads: &[Vec<u8>]) -> Option<[u8; 32]> {
            tag.starts_with("MacTag").then_some(())?;
            heads.first()?.first().map(|byte| [*byte; 32])
        }

        fn anchored(&self, tag: &str, heads: &[Vec<u8>]) -> Option<([u8; 32], Option<[u8; 16]>)> {
            self.anchor(tag, heads).map(|account| (account, Some(id_of(tag))))
        }

        fn device(&self) -> Option<[u8; 16]> {
            *held(&self.named)
        }

        fn pin(&self, account: Option<[u8; 32]>) {
            if account.is_none() {
                *held(&self.named) = None;
            }
        }

        fn name(&self, tag: &str, _: &[u8]) -> Result<(), &'static str> {
            tag.starts_with("MacTag").then_some(()).ok_or("no_device")?;
            *held(&self.named) = Some(id_of(tag));
            Ok(())
        }
    }

    /// The device a page names for a Mac whose own account is `acct`'s.
    fn device_of(acct: u8) -> NamedDevice {
        device_tagged(acct, "MacTag")
    }

    /// The same Mac's device kept under another tag: what a hardware move makes.
    fn device_tagged(acct: u8, tag: &str) -> NamedDevice {
        NamedDevice { tag: String::from(tag), head: String::new(), heads: vec![crate::hands::b64u::encode(&[acct])] }
    }

    #[derive(Default)]
    struct Fake {
        now: AtomicU64,
        /// Whether a coding run of this host has its program going.
        code_live: AtomicBool,
        permissions: Mutex<Permissions>,
        replies: Mutex<VecDeque<Reply>>,
        shown: Mutex<Vec<Confirmation>>,
        picks: Mutex<VecDeque<Picked>>,
        locked: Mutex<bool>,
        prompts: Mutex<Vec<Prompt>>,
        panes: Mutex<Vec<Pane>>,
        resets: Mutex<Vec<Pane>>,
        /// Whether the app opens at login; `None` outside Sylo.app.
        login: Mutex<Option<bool>>,
        /// The login item can't be written.
        login_fails: Mutex<bool>,
        relaunches: AtomicU64,
        /// How many times the window was brought to the front.
        fronts: AtomicU64,
        /// How many times every coding run was ended.
        runs_ended: AtomicU64,
        /// How many times coding runs were allowed to start again.
        runs_opened: AtomicU64,
        /// How many times the host was told to end the runs Slack started.
        channel_stops: AtomicU64,
        /// Each time the Mac was told to be held awake, or let sleep.
        held_awake: Mutex<Vec<bool>>,
        /// The place for secrets apart from the link's file, once a test gives the Mac one.
        keychain: Mutex<Option<Arc<Keychain>>>,
        /// Why the hands may not run here, once a test says (a PC running Sylo elevated).
        no_hands: Mutex<Option<&'static str>>,
        /// The Sylo folder a PC makes its own way, once a test says it can, and the user folders it was asked to make one in.
        sylo_folder: Mutex<Option<String>>,
        sylo_asked: Mutex<Vec<String>>,
        /// What a PC's own walk of `~/Sylo` gives, once a test says (`unavailable` until then), and how many times it was walked.
        sylo_found: Mutex<Option<Result<String, Refusal>>>,
        sylo_walks: AtomicU64,
        /// The Sylo folders a PC was asked to take away again.
        sylo_unmade: Mutex<Vec<String>>,
        /// What a PC's own walk of each folder picked gives, in turn (`invalid` once none is left), and the paths it was handed.
        chosen: Mutex<VecDeque<Result<String, Refusal>>>,
        chosen_asked: Mutex<Vec<PathBuf>>,
        /// Whether a PC reads each folder as holding `.obsidian` (a folder not named here, it can't say), and the folders it was asked of.
        vaults: Mutex<HashMap<String, bool>>,
        vaults_asked: Mutex<Vec<String>>,
    }

    /// The Keychain as a test sees it: what is kept for each host, and every keep and forget in the order they happened.
    #[derive(Default)]
    struct Keychain {
        kept: Mutex<HashMap<String, String>>,
        log: Mutex<Vec<String>>,
    }

    impl kept::Secrets for Keychain {
        fn keep(&self, host: &str, secret: &str) -> bool {
            held(&self.log).push(format!("keep {host}"));
            held(&self.kept).insert(String::from(host), String::from(secret));
            true
        }

        fn read(&self, host: &str) -> Option<String> {
            held(&self.kept).get(host).cloned()
        }

        fn forget(&self, host: &str) {
            held(&self.log).push(format!("forget {host}"));
            held(&self.kept).remove(host);
        }
    }

    fn held<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
        mutex.lock().unwrap_or_else(PoisonError::into_inner)
    }

    impl Native for Fake {
        fn signer(&self, _environment: &'static str) -> Option<Arc<dyn Sign>> {
            Some(Arc::new(Anchoring::default()))
        }

        fn secrets(&self) -> Option<Arc<dyn kept::Secrets>> {
            held(&self.keychain).clone().map(|keychain| -> Arc<dyn kept::Secrets> { keychain })
        }

        fn no_hands(&self) -> Option<&'static str> {
            *held(&self.no_hands)
        }

        fn new_sylo_folder(&self, home: &str) -> Option<String> {
            held(&self.sylo_asked).push(String::from(home));
            held(&self.sylo_folder).clone()
        }

        fn sylo_folder(&self) -> Result<String, Refusal> {
            self.sylo_walks.fetch_add(1, Ordering::SeqCst);
            held(&self.sylo_found).clone().unwrap_or(Err(Refusal::Unavailable))
        }

        fn unmake_sylo_folder(&self, root: &str) {
            held(&self.sylo_unmade).push(String::from(root));
        }

        fn chosen_folder(&self, picked: &Path) -> Result<String, Refusal> {
            held(&self.chosen_asked).push(picked.to_path_buf());
            held(&self.chosen).pop_front().unwrap_or(Err(Refusal::Invalid))
        }

        fn holds_a_vault(&self, root: &str) -> Option<bool> {
            held(&self.vaults_asked).push(String::from(root));
            held(&self.vaults).get(root).copied()
        }

        fn permissions(&self) -> Permissions {
            held(&self.permissions).clone()
        }

        fn end_runs(&self) {
            self.runs_ended.fetch_add(1, Ordering::SeqCst);
        }

        fn open_runs(&self) {
            self.runs_opened.fetch_add(1, Ordering::SeqCst);
        }

        fn stop_channel_runs(&self) {
            self.channel_stops.fetch_add(1, Ordering::SeqCst);
        }

        fn apps(&self, apps: &[String]) -> Vec<Option<App>> {
            apps.iter()
                .map(|app| {
                    let (_, name) = INSTALLED.iter().find(|(id, _)| id == app)?;
                    Some(App { name: String::from(*name), icon: Some(String::from("data:image/png;base64,AAAA")) })
                })
                .collect()
        }

        // A disk's own name, as Finder shows one; the disk named Unnamed has none.
        fn folder_name(&self, root: &str) -> Option<String> {
            root.strip_prefix("/Volumes/").and_then(|rest| rest.rsplit('/').next()).filter(|name| *name != "Unnamed").map(String::from)
        }

        fn request(&self, prompt: &Prompt) -> bool {
            held(&self.prompts).push(prompt.clone());
            true
        }

        fn can_ask(&self, _: &Prompt) -> bool {
            true
        }

        fn open_pane(&self, pane: Pane) -> bool {
            held(&self.panes).push(pane);
            true
        }

        fn reset_permission(&self, pane: Pane) -> bool {
            held(&self.resets).push(pane);
            true
        }

        fn confirm(&self, confirmation: &Confirmation) -> Confirm {
            held(&self.shown).push(confirmation.clone());
            let reply = held(&self.replies).pop_front().unwrap_or(Reply::Closed);
            match reply {
                Reply::Yes => Confirm::Yes(Confirmed::by_the_person()),
                Reply::No => Confirm::No,
                Reply::Closed => Confirm::Closed,
                Reply::Hold { shown, answer } => {
                    shown.send(()).expect("the test waits for the confirmation");
                    if answer.recv() == Ok(true) { Confirm::Yes(Confirmed::by_the_person()) } else { Confirm::No }
                }
            }
        }

        fn pick(&self) -> Picked {
            held(&self.picks).pop_front().unwrap_or(Picked::Cancelled)
        }

        fn facts(&self, _: &Op, _: &Map<String, Value>) -> Seen {
            Seen { facts: Facts { locked: *held(&self.locked), ..Seen::unread().facts }, ..Seen::unread() }
        }

        // No Ask shows in these tests: the single entry's own tests answer them.
        fn ask(&self, _: &AskSpec, _: Presses) -> Option<Box<dyn exec::Panel>> {
            None
        }

        fn now(&self) -> u64 {
            self.now.load(Ordering::SeqCst)
        }

        fn code_live(&self) -> bool {
            self.code_live.load(Ordering::SeqCst)
        }

        fn login_item(&self) -> Option<bool> {
            *held(&self.login)
        }

        fn set_login_item(&self, on: bool) -> bool {
            let mut login = held(&self.login);
            if login.is_none() || *held(&self.login_fails) {
                return false;
            }
            *login = Some(on);
            true
        }

        fn hold_awake(&self, hold: bool) {
            held(&self.held_awake).push(hold);
        }

        fn relaunch(&self) -> bool {
            self.relaunches.fetch_add(1, Ordering::SeqCst);
            held(&self.login).is_some()
        }

        fn show_window(&self) {
            self.fronts.fetch_add(1, Ordering::SeqCst);
        }

        fn computer(&self) -> Option<String> {
            Some(String::from("Studio Mac"))
        }
    }

    struct Host {
        hands: Arc<Hands>,
        fake: Arc<Fake>,
        dir: TempDir,
    }

    impl Host {
        fn new(settings: &Policy, home: &str) -> Self {
            Self::new_on(Platform::Macos, settings, home)
        }

        /// A host that says it runs on `platform`.
        fn new_on(platform: Platform, settings: &Policy, home: &str) -> Self {
            let dir = TempDir::new("commands");
            let mut file = settings.to_json();
            file["version"] = json!(store::VERSION);
            fs::write(dir.path().join(POLICY_FILE), file.to_string()).expect("the settings");
            let fake = Arc::new(Fake::default());
            fake.now.store(1_000_000_000, Ordering::SeqCst);
            let native: Arc<dyn Native> = fake.clone();
            Self { hands: Arc::new(Hands::open_on(platform, native, dir.path(), Some(String::from(home)))), fake, dir }
        }

        fn answer(&self, request: Request) -> Value {
            self.hands.answer(request)
        }

        fn set(&self, changes: Value) -> Value {
            self.answer(Request::SetPolicy { changes })
        }

        fn reply(&self, reply: Reply) {
            held(&self.fake.replies).push_back(reply);
        }

        fn shown(&self) -> usize {
            held(&self.fake.shown).len()
        }

        /// This host's device checks grants as `Granting` does.
        fn use_grants(&self) -> Arc<Granting> {
            let signer = Arc::new(Granting { chain: AtomicBool::new(true), rotated_below: AtomicU64::new(0) });
            let _ = self.hands.signer.set(signer.clone());
            signer
        }

        /// The server's `remote_grant` with the object `bytes` (not base64url when it says so).
        fn grant(&self, bytes: &str) {
            let text = if bytes == "not base64!" { String::from(bytes) } else { super::super::b64u::encode(bytes.as_bytes()) };
            driver::Up::remote_grant(&*self.hands, &text);
        }

        fn on_disk(&self) -> Policy {
            store::read(&self.dir.path().join(POLICY_FILE)).0
        }

        fn later(&self, ms: u64) {
            self.fake.now.fetch_add(ms, Ordering::SeqCst);
        }
    }

    fn chosen_folders() -> Policy {
        Policy {
            remote: false,
            paused: false,
            // Settings the person made tighter than any default (every folder starts Allow from device-host 1.17), so the tests of what
            // loosens and what tightens have something to loosen.
            folders: vec![
                FolderSetting { delete: Verdict::Ask, ..FolderSetting::sylo_folder("/Users/ana/Sylo") },
                FolderSetting { change: Verdict::Ask, delete: Verdict::Ask, ..FolderSetting::added("/Users/ana/Documents") },
                FolderSetting { change: Verdict::Ask, delete: Verdict::Ask, ..FolderSetting::added("/Users/ana/Projects") },
            ],
        }
    }

    // A request that loosens, so that it waits for the person's yes: Documents may be changed without asking.
    fn allow_documents() -> Value {
        json!({"kind": "setFolder", "folder": "~/Documents", "class": "change", "verdict": "allow"})
    }

    const DOCUMENTS_WORDS: &str = "Change files in ~/Documents, and let Claude Code work there, without asking.";

    fn ok(answer: &Value) -> bool {
        answer["supported"] == json!(true) && answer["ok"] == json!(true)
    }

    fn code(answer: &Value) -> &str {
        assert_eq!(answer["ok"], json!(false), "{answer}");
        answer["code"].as_str().unwrap_or_default()
    }

    // The names a list of items in a source file holds, between `open` and the first `close` after it, without quotes.
    fn listed<'a>(source: &'a str, open: &str, close: &str) -> Vec<&'a str> {
        let start = source.find(open).map(|start| start + open.len()).expect("the list is there");
        let end = source[start..].find(close).map(|end| start + end).expect("the list ends");
        source[start..end].split(',').map(|name| name.trim().trim_matches('"')).filter(|name| !name.is_empty()).collect()
    }

    // A Remote or code session whose program goes keeps the host in use, though no call runs at this moment (the idle install of an update waits for it).
    #[test]
    fn the_permission_log_line_names_each_state_in_fixed_words() {
        let held = Permissions { accessibility: Status::Granted, screen_recording: Status::Denied, calendars: Status::NotAsked, ..Permissions::default() };
        assert_eq!(
            held.words(),
            [("accessibility", "granted"), ("screen_recording", "denied"), ("full_disk_access", "unknown"), ("calendars", "notAsked"), ("contacts", "unknown")]
        );
    }

    #[test]
    fn a_coding_run_that_goes_keeps_the_host_in_use_and_the_hands_not_busy() {
        let host = Host::new(&chosen_folders(), "/Users/ana");
        assert!(!host.hands.in_use());
        host.fake.code_live.store(true, Ordering::SeqCst);
        assert!(host.hands.in_use(), "a session is live");
        assert!(!host.hands.busy(), "busy is for a call running: the person's own Restart is not held by a session");
        host.fake.code_live.store(false, Ordering::SeqCst);
        assert!(!host.hands.in_use());
    }

    #[test]
    fn page_surface_is_exactly_these() {
        let mut distinct = COMMANDS.to_vec();
        distinct.dedup();
        assert_eq!(distinct.len(), 31);
        let source = include_str!("commands.rs");
        let handled: Vec<&str> = listed(source, "tauri::generate_handler![", "]").into_iter().map(|name| name.rsplit("::").next().unwrap_or(name)).collect();
        assert_eq!(handled, COMMANDS, "the handler");
        let defined = |source: &'static str| -> Vec<&'static str> {
            source
                .split("#[tauri::command]\n")
                .skip(1)
                .filter_map(|rest| rest.trim_start_matches("pub ").strip_prefix("async fn ").and_then(|rest| rest.split('(').next()))
                .collect()
        };
        // The host's and the app's settings here, then the window's colour, this computer's notifications and its error reports in their own modules.
        let host: Vec<&str> = COMMANDS.into_iter().filter(|command| !ELSEWHERE.contains(command)).collect();
        assert_eq!(defined(source), host, "the commands defined here");
        let mut elsewhere: Vec<&str> =
            [include_str!("../window.rs"), include_str!("../notify/mod.rs"), include_str!("../diagnostics.rs")].into_iter().flat_map(defined).collect();
        elsewhere.sort_unstable();
        let mut expected = ELSEWHERE.to_vec();
        expected.sort_unstable();
        assert_eq!(elsewhere, expected, "the commands defined in their own modules");
        let manifest = [
            COMMANDS.as_slice(),
            crate::device::COMMANDS.as_slice(),
            crate::home::commands::COMMANDS.as_slice(),
            crate::local_model::COMMANDS.as_slice(),
            crate::home::bucket::commands::COMMANDS.as_slice(),
            crate::saved_download::COMMANDS.as_slice(),
            crate::browser::COMMANDS,
            crate::terminal::COMMANDS,
            crate::changes::COMMANDS,
            crate::zoom::COMMANDS.as_slice(),
            crate::hands::code_local::COMMANDS.as_slice(),
        ]
        .concat();
        assert_eq!(
            listed(include_str!("../../build.rs"), "const COMMANDS: &[&str] = &[", "];"),
            manifest,
            "build.rs's app manifest: these, then the device's, the home's, the model apps', the buckets', the saved download's, the built-in browser's, the terminals', the changes' and the zoom's"
        );
        let allowed =
            |commands: &mut dyn Iterator<Item = &&str>| -> Vec<String> { commands.map(|command| format!("allow-{}", command.replace('_', "-"))).collect() };
        let granted = |file: &str| -> Vec<String> {
            let capability: Value = serde_json::from_str(file).expect("the capability");
            capability["permissions"].as_array().expect("its permissions").iter().filter_map(Value::as_str).map(String::from).collect()
        };
        assert!(DEVICE_COMMANDS.iter().all(|command| COMMANDS.contains(command)));
        assert!(ELSEWHERE.iter().all(|command| COMMANDS.contains(command)));
        assert_eq!(
            ELSEWHERE.iter().filter(|command| !DEVICE_COMMANDS.contains(command)).collect::<Vec<_>>(),
            [&"window_tint"],
            "answered elsewhere: the window's colour with the app's settings, the rest granted as this computer's own"
        );
        assert_eq!(
            granted(include_str!("../../capabilities/hands.json")),
            allowed(&mut COMMANDS.iter().filter(|command| !DEVICE_COMMANDS.contains(command))),
            "hands grants the host's and the app's settings, and nothing else"
        );
        assert_eq!(
            granted(include_str!("../../capabilities/device.json")),
            allowed(&mut DEVICE_COMMANDS.iter().chain(crate::device::COMMANDS.iter())),
            "device grants this computer's own, the keys and the crypto core's card send, and nothing else"
        );
    }

    const JOIN_CODE: &str = "K7MPQ9WX4J";

    // The browser's host puts a code in the folder the app reads, as `native_host` does.
    fn handed(host: &Host, code: &str, at: u64, seed: u8) -> join::Submitted {
        host.hands.joins.submit(code, at, |bytes| {
            for (place, byte) in bytes.iter_mut().enumerate() {
                *byte = seed.wrapping_add(place as u8);
            }
            true
        })
    }

    #[test]
    fn taking_a_join_is_the_apps_heartbeat() {
        let host = Host::new(&chosen_folders(), "/Users/ana");
        let now = host.fake.now.load(Ordering::SeqCst);
        assert!(!host.hands.joins.running(now), "before the page asks, no app is running to the browser's host");
        assert_eq!(handed(&host, JOIN_CODE, now, 1), join::Submitted::Closed);
        let answer = host.answer(Request::TakeJoin);
        assert_eq!(answer, json!({"supported": true, "ok": true}), "no code waits");
        assert!(host.hands.joins.running(now));
        assert!(host.hands.joins.running(now + join::ALIVE_MS));
        assert!(!host.hands.joins.running(now + join::ALIVE_MS + 1));
        assert_eq!(host.fake.fronts.load(Ordering::SeqCst), 0, "nothing came, nothing is brought forward");
    }

    #[test]
    fn a_join_is_given_once_with_the_window_in_front() {
        let host = Host::new(&chosen_folders(), "/Users/ana");
        let now = host.fake.now.load(Ordering::SeqCst);
        host.answer(Request::TakeJoin);
        assert_eq!(handed(&host, JOIN_CODE, now, 1), join::Submitted::Running);
        host.fake.now.store(now + 3_000, Ordering::SeqCst);
        let answer = host.answer(Request::TakeJoin);
        assert_eq!(answer, json!({"supported": true, "ok": true, "code": JOIN_CODE, "computer": "Studio Mac"}));
        assert_eq!(host.fake.fronts.load(Ordering::SeqCst), 1);
        assert_eq!(host.answer(Request::TakeJoin), json!({"supported": true, "ok": true}), "read once");
        assert_eq!(host.fake.fronts.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn a_pairings_re_offers_bring_the_window_forward_once() {
        let host = Host::new(&chosen_folders(), "/Users/ana");
        let now = host.fake.now.load(Ordering::SeqCst);
        host.answer(Request::TakeJoin);
        for (i, at) in [now, now + 4_000, now + 8_000].into_iter().enumerate() {
            assert_eq!(handed(&host, JOIN_CODE, at, 10 + i as u8), join::Submitted::Running);
            host.fake.now.store(at + 1_500, Ordering::SeqCst);
            let answer = host.answer(Request::TakeJoin);
            assert_eq!(answer["code"], json!(JOIN_CODE), "every offer still reaches the page");
            assert_eq!(host.fake.fronts.load(Ordering::SeqCst), 1);
        }
        let later = now + super::RAISE_COOLDOWN_MS + 10_000;
        host.fake.now.store(later, Ordering::SeqCst);
        host.answer(Request::TakeJoin);
        assert_eq!(handed(&host, JOIN_CODE, later, 20), join::Submitted::Running);
        host.fake.now.store(later + 1_500, Ordering::SeqCst);
        host.answer(Request::TakeJoin);
        assert_eq!(host.fake.fronts.load(Ordering::SeqCst), 2, "after the cooldown a new pairing comes forward");
    }

    // The browser's host wakes a running app: the page's next ask says so (it connects at once if it is not connected), once, and no window comes forward.
    #[test]
    fn a_wake_of_the_running_app_reaches_the_page_once_with_no_window() {
        let host = Host::new(&chosen_folders(), "/Users/ana");
        let now = host.fake.now.load(Ordering::SeqCst);
        host.answer(Request::TakeJoin);
        assert!(host.hands.joins.wake(now + 1_000));
        host.fake.now.store(now + 2_000, Ordering::SeqCst);
        assert_eq!(host.answer(Request::TakeJoin), json!({"supported": true, "ok": true, "wake": true}));
        assert_eq!(host.answer(Request::TakeJoin), json!({"supported": true, "ok": true}), "said once");
        assert_eq!(host.fake.fronts.load(Ordering::SeqCst), 0, "a wake brings no window forward");
    }

    #[test]
    fn a_join_older_than_ninety_seconds_is_deleted_and_never_given() {
        let host = Host::new(&chosen_folders(), "/Users/ana");
        let now = host.fake.now.load(Ordering::SeqCst);
        host.answer(Request::TakeJoin);
        assert_eq!(handed(&host, JOIN_CODE, now, 1), join::Submitted::Running);
        host.fake.now.store(now + join::LIFETIME_MS, Ordering::SeqCst);
        assert_eq!(host.answer(Request::TakeJoin), json!({"supported": true, "ok": true}));
        assert_eq!(host.fake.fronts.load(Ordering::SeqCst), 0);
        let waiting =
            fs::read_dir(host.dir.path().join(join::DIR)).expect("the folder").filter_map(Result::ok).filter(|entry| entry.file_name().len() == 16).count();
        assert_eq!(waiting, 0, "deleted");
    }

    #[test]
    fn the_join_folder_is_the_hosts_own_with_the_ids() {
        let host = Host::new(&chosen_folders(), "/Users/ana");
        host.answer(Request::TakeJoin);
        assert!(host.dir.path().join(join::DIR).is_dir());
        assert_eq!(join::DIR, "join");
        assert_ne!(join::DIR, machine::DIR);
    }

    #[test]
    fn taking_a_join_logs_nothing_with_the_code() {
        // The log takes names fixed in the program, so no text made at run time reaches it; and the one place a code is taken says no more.
        let source = include_str!("commands.rs");
        let taken = &source[source.find("fn take_join").expect("take_join")..];
        let taken = &taken[..taken.find("\n    }\n").expect("its end")];
        assert!(taken.contains("log::event(\"hands.join_taken\", &[]);"));
        assert!(!taken.contains("eprintln!") && !taken.contains("format!"), "{taken}");
    }

    #[test]
    fn capability_is_local_and_main_only() {
        for (name, file) in [
            ("hands", include_str!("../../capabilities/hands.json")),
            ("device", include_str!("../../capabilities/device.json")),
            ("home", include_str!("../../capabilities/home.json")),
            ("local-model", include_str!("../../capabilities/local-model.json")),
            ("drive-buckets", include_str!("../../capabilities/drive-buckets.json")),
            ("saved-download", include_str!("../../capabilities/saved-download.json")),
            ("zoom", include_str!("../../capabilities/zoom.json")),
            ("code-local", include_str!("../../capabilities/code-local.json")),
            ("browser", include_str!("../../capabilities/browser.json")),
            ("terminal", include_str!("../../capabilities/terminal.json")),
            ("changes", include_str!("../../capabilities/changes.json")),
            ("window", include_str!("../../capabilities/window.json")),
        ] {
            let capability: Value = serde_json::from_str(file).expect("the capability");
            let mut members: Vec<&String> = capability.as_object().expect("an object").keys().collect();
            members.sort();
            assert_eq!(members, ["description", "identifier", "permissions", "windows"], "{name}: no remote, webviews, platforms or local member");
            assert_eq!(capability["identifier"], json!(name));
            assert_eq!(capability["windows"], json!(["main"]));
            // The updater's configuration is the app's own (src/updates asks the feed itself); no capability grants the page the plugin's commands.
            assert!(!file.contains("updater:"), "{name}: the page holds none of the updater plugin's commands");
        }
        let config: Value = serde_json::from_str(include_str!("../../tauri.conf.json")).expect("tauri.conf.json");
        assert_eq!(
            config["app"]["security"]["capabilities"],
            json!([
                "hands",
                "device",
                "home",
                "local-model",
                "drive-buckets",
                "saved-download",
                "zoom",
                "browser",
                "terminal",
                "changes",
                "window",
                "code-local"
            ]),
            "named, as an empty list would take every capability file"
        );
        assert_eq!(config["app"]["withGlobalTauri"], json!(false));
        let plugins: Vec<&String> = config["plugins"].as_object().expect("the plugins").keys().collect();
        assert_eq!(plugins, ["updater"], "no plugin but the updater");
        let labels: Vec<&Value> = config["app"]["windows"].as_array().expect("the windows").iter().map(|window| &window["label"]).collect();
        assert_eq!(labels, [&json!("main")], "one window, the one the capabilities name");
        let mut files: Vec<String> = fs::read_dir(Path::new(env!("CARGO_MANIFEST_DIR")).join("capabilities"))
            .expect("the capabilities folder")
            .map(|entry| entry.expect("an entry").file_name().to_string_lossy().into_owned())
            .collect();
        files.sort();
        assert_eq!(
            files,
            [
                "browser.json",
                "changes.json",
                "code-local.json",
                "device.json",
                "drive-buckets.json",
                "hands.json",
                "home.json",
                "local-model.json",
                "saved-download.json",
                "terminal.json",
                "window.json",
                "zoom.json"
            ],
            "no other capability file"
        );
    }

    #[test]
    fn tightening_applies_without_confirm() {
        let host = Host::new(&chosen_folders(), HOME);
        for change in [
            json!({"kind": "setFolder", "folder": "~/Documents", "class": "see", "verdict": "ask"}),
            json!({"kind": "setFolder", "folder": "~/Documents", "class": "change", "verdict": "deny"}),
            json!({"kind": "setFolder", "folder": "~/Sylo", "class": "change", "verdict": "ask"}),
            json!({"kind": "removeFolder", "folder": "~/Projects"}),
        ] {
            let answer = host.set(json!([change]));
            assert!(ok(&answer) && answer["saved"] == json!(true), "{change}: {answer}");
        }
        assert!(ok(&host.answer(Request::Pause { paused: true })));
        let expected = Policy {
            remote: false,
            paused: true,
            folders: vec![
                FolderSetting { change: Verdict::Ask, delete: Verdict::Ask, ..FolderSetting::sylo_folder("/Users/ana/Sylo") },
                FolderSetting { see: Verdict::Ask, change: Verdict::Deny, delete: Verdict::Ask, ..FolderSetting::added("/Users/ana/Documents") },
            ],
        };
        assert_eq!(host.hands.settings(), expected);
        assert_eq!(host.on_disk(), expected);
        assert_eq!(host.shown(), 0, "no confirmation for any of it");
    }

    #[test]
    fn loosening_waits_for_native_yes() {
        let host = Host::new(&chosen_folders(), HOME);
        let (shown, wait_shown) = mpsc::channel();
        let (answer, give_answer) = mpsc::channel();
        host.reply(Reply::Hold { shown, answer: give_answer });
        let hands = Arc::clone(&host.hands);
        let asked = thread::spawn(move || hands.answer(Request::SetPolicy { changes: json!([allow_documents()]) }));
        wait_shown.recv().expect("the confirmation shows");
        // While the person reads it, nothing has loosened, the page sees a confirmation open, and tightening still applies at once.
        assert_eq!(host.hands.settings().folders[1].change, Verdict::Ask);
        assert_eq!(host.on_disk(), chosen_folders());
        assert_eq!(host.answer(Request::State)["confirming"], json!(true));
        assert!(ok(&host.answer(Request::Pause { paused: true })));
        assert!(host.hands.settings().paused);
        let second = host.set(json!([{"kind": "setFolder", "folder": "~/Projects", "class": "see", "verdict": "allow"}]));
        assert!(ok(&second), "already Allow: nothing loosens, so nothing asks");
        let another = json!([{"kind": "setFolder", "folder": "~/Projects", "class": "change", "verdict": "allow"}]);
        assert_eq!(code(&host.set(another)), "busy", "one confirmation at a time");
        assert_eq!(code(&host.answer(Request::Choose { kind: String::from("folder") })), "busy", "nor a picker beside it");
        answer.send(true).expect("the person says yes");
        let answered = asked.join().expect("the request ends");
        assert!(ok(&answered), "{answered}");
        assert_eq!(host.hands.settings().folders[1].change, Verdict::Allow);
        assert_eq!(host.on_disk().folders[1].change, Verdict::Allow);
        assert!(host.hands.settings().paused, "a yes to one change resumes nothing");
        assert_eq!(host.answer(Request::State)["confirming"], json!(false));
        let words = held(&host.fake.shown)[0].clone();
        assert_eq!(
            words,
            Confirmation {
                title: String::from("Let your Sylo do more on this Mac?"),
                lines: vec![String::from(DOCUMENTS_WORDS)],
                allow: String::from("Allow"),
                dont: String::from("Don't Allow"),
            }
        );
        assert_eq!(host.shown(), 1);
    }

    #[test]
    fn an_open_confirmation_holds_the_input_gate() {
        let host = Host::new(&chosen_folders(), HOME);
        assert!(host.hands.exec().gate().may_post_input());
        let (shown, wait_shown) = mpsc::channel();
        let (answer, give_answer) = mpsc::channel();
        host.reply(Reply::Hold { shown, answer: give_answer });
        let hands = Arc::clone(&host.hands);
        let asked = thread::spawn(move || hands.answer(Request::SetPolicy { changes: json!([allow_documents()]) }));
        wait_shown.recv().expect("the confirmation shows");
        // While the person reads it the host posts no input to any app, as while an Ask is open: nothing it does can press Allow.
        assert!(!host.hands.exec().gate().may_post_input());
        answer.send(false).expect("the person says no");
        assert_eq!(code(&asked.join().expect("the request ends")), "declined");
        assert!(host.hands.exec().gate().may_post_input());
    }

    struct Heard(Mutex<Sender<Option<HostResult>>>);

    impl Listener for Heard {
        fn result(&self, result: HostResult) {
            let _ = held(&self.0).send(Some(result));
        }

        fn asking(&self, _: &str, _: AskEvent) {}

        fn status(&self) {
            let _ = held(&self.0).send(None);
        }
    }

    fn call(id: &str, op: &str, args: &Value) -> HostCall {
        HostCall {
            call_id: String::from(id),
            op: String::from(op),
            args: args.as_object().cloned().expect("arguments"),
            budget_ms: 130_000,
            origin: wire::Origin::Turn,
            work: String::from("turn-1"),
            action: None,
            commit: None,
            read_outside: None,
            lift: None,
        }
    }

    #[test]
    fn calls_come_in_through_the_single_entry_and_the_pages_pause_stops_them() {
        let host = Host::new(&chosen_folders(), HOME);
        let (hears, heard) = mpsc::channel();
        host.hands.exec().listen(Arc::new(Heard(Mutex::new(hears))));
        let wait = Duration::from_secs(10);
        let version = host.answer(Request::State)["version"].as_u64().expect("a version");
        let now = host.fake.now.load(Ordering::SeqCst);

        exec::run(&host.hands, call("c1", "status", &json!({})), now);
        let result = heard.recv_timeout(wait).expect("a result").expect("the call's");
        let text = result.text.expect("status ran");
        assert!(text.starts_with("Paused: no\nScreen: unlocked\n") && text.contains("Folders with settings of their own:") && !text.contains("Apps"), "{text}");
        assert!(text.ends_with("- Projects: reading allowed, changes asks first, moving to the Trash asks first") && !text.contains(HOME), "{text}");
        // The page's wait returns for the new entry, and reads it through its own command.
        let moved = host.answer(Request::Wait { after: version, timeout_ms: 5000 })["version"].as_u64().expect("a version");
        assert!(moved > version);
        let activity = host.answer(Request::Activity { before: None, limit: 10 });
        assert_eq!(activity["entries"][0]["label"], json!("Check what your Sylo can use here"));
        assert_eq!(activity["entries"][0]["outcome"], json!("allowed"));
        let state = host.answer(Request::State);
        assert_eq!((&state["acting"], &state["asking"]), (&Value::Null, &json!(false)), "nothing runs now");

        // An op with no executor here never starts, whatever the settings.
        exec::run(&host.hands, call("c2", "tabs_open", &json!({"url": "https://example.com/groceries"})), now);
        assert_eq!(heard.recv_timeout(wait).expect("a result").expect("the call's").code.as_deref(), Some("unsupported"));

        // Pause from the page: the connection hears of it, the pause is kept, and the next call is refused.
        assert!(ok(&host.answer(Request::Pause { paused: true })));
        assert_eq!(heard.recv_timeout(wait).expect("the status moved"), None);
        assert!(host.on_disk().paused);
        exec::run(&host.hands, call("c3", "status", &json!({})), now);
        assert_eq!(heard.recv_timeout(wait).expect("a result").expect("the call's").code.as_deref(), Some("paused"));
        // Pause as another device's `host_pause` or an Ask's own button makes it: the same, and it loosens nothing.
        let unpaused = Host::new(&chosen_folders(), HOME);
        unpaused.hands.pause();
        assert!(unpaused.hands.settings().paused && unpaused.on_disk().paused);
        assert_eq!(unpaused.hands.settings().folders, chosen_folders().folders);
        assert_eq!(unpaused.shown(), 0);
        let stopped = host.answer(Request::Activity { before: None, limit: 10 });
        assert_eq!((&stopped["entries"][0]["outcome"], &stopped["entries"][0]["code"]), (&json!("stopped"), &json!("paused")));
        assert_eq!(stopped["entries"].as_array().map(Vec::len), Some(3), "every call has its entry, refused or not");
    }

    #[test]
    fn a_tightening_beside_a_loosening_applies_at_once() {
        let host = Host::new(&chosen_folders(), HOME);
        host.reply(Reply::No);
        let changes = json!([
            allow_documents(),
            {"kind": "setFolder", "folder": "~/Projects", "class": "see", "verdict": "deny"},
        ]);
        assert_eq!(code(&host.set(changes)), "declined");
        // Projects tightened whatever the answer; Documents waited for the yes that never came.
        let expected = Policy {
            folders: vec![
                chosen_folders().folders[0].clone(),
                chosen_folders().folders[1].clone(),
                FolderSetting { see: Verdict::Deny, ..chosen_folders().folders[2].clone() },
            ],
            ..chosen_folders()
        };
        assert_eq!(host.hands.settings(), expected);
        assert_eq!(host.on_disk(), expected);
        assert_eq!(held(&host.fake.shown)[0].lines, [DOCUMENTS_WORDS]);
        host.reply(Reply::Yes);
        let changes = json!([allow_documents(), {"kind": "setFolder", "folder": "~/Projects", "class": "change", "verdict": "deny"}]);
        assert!(ok(&host.set(changes)));
        assert_eq!(host.hands.settings().folders[1].change, Verdict::Allow);
        assert_eq!(host.hands.settings().folders[2].change, Verdict::Deny);
    }

    #[test]
    fn the_tightening_part_never_loosens() {
        let base = chosen_folders();
        let mut variants = vec![Policy::nothing_chosen(), base.clone(), Policy { paused: true, ..base.clone() }];
        let mut changes = vec![Change::RemoveFolder(String::from("/Users/ana/Projects"))];
        changes.push(Change::RemoveFolder(String::from("/Users/ana/Documents")));
        changes.push(Change::ChooseFolder { root: String::from("/Users/ana/Desktop"), sylo: false });
        for verdict in Verdict::ALL {
            for class in OpClass::ALL {
                changes.push(Change::SetFolder { root: String::from("/Users/ana/Documents"), class, verdict });
                changes.push(Change::SetFolder { root: String::from("/Users/ana/Projects"), class, verdict });
            }
        }
        variants.extend(changes.iter().filter_map(|change| policy::apply(&base, std::slice::from_ref(change)).ok()));
        assert!(variants.len() > 20);
        for before in &variants {
            for after in &variants {
                let middle = policy::apply(before, &tightening(before, after)).expect("a tightening that applies");
                assert!(!policy::loosens(before, &middle), "{before:?} to {after:?}");
                assert!(tightening(&middle, after).is_empty(), "all of it tightened at once: {before:?} to {after:?}");
                if !policy::loosens(before, after) {
                    assert_eq!(&middle.folders, &after.folders);
                }
            }
        }
    }

    #[test]
    fn declined_confirmation_changes_nothing() {
        let paused = Policy { paused: true, ..chosen_folders() };
        for reply in [Reply::No, Reply::Closed] {
            let host = Host::new(&paused, HOME);
            let file = fs::read(host.dir.path().join(POLICY_FILE)).expect("the file");
            let no = matches!(reply, Reply::No);
            for (changes, expected) in [
                (json!([allow_documents()]), DOCUMENTS_WORDS),
                (
                    json!([{"kind": "setFolder", "folder": "~/Projects", "class": "change", "verdict": "allow"}]),
                    "Change files in ~/Projects, and let Claude Code work there, without asking.",
                ),
            ] {
                host.reply(if no { Reply::No } else { Reply::Closed });
                assert_eq!(code(&host.set(changes)), if no { "declined" } else { "closed" });
                assert_eq!(held(&host.fake.shown).last().map(|shown| shown.lines.clone()), Some(vec![String::from(expected)]));
                // Past the window in which three Noes would turn the next request away.
                host.later(10 * 60_000);
            }
            host.reply(reply);
            assert_eq!(code(&host.answer(Request::Pause { paused: false })), if no { "declined" } else { "closed" });
            assert_eq!(held(&host.fake.shown).last().map(|shown| shown.title.clone()), Some(String::from("Resume your Sylo on this Mac?")));
            assert_eq!(host.hands.settings(), paused);
            assert_eq!(fs::read(host.dir.path().join(POLICY_FILE)).expect("the file"), file, "the file untouched");
        }
    }

    #[test]
    fn remote_is_the_grants_and_the_persons_own_off_goes_without_asking_and_on_again_only_after_a_yes_on_this_mac() {
        let host = Host::new(&chosen_folders(), HOME);
        host.use_grants();
        let remote_state = |host: &Host| host.answer(Request::State)["remote"].clone();
        let set = |on: bool| host.answer(Request::SetRemote { on });
        assert_eq!(remote_state(&host), json!(false), "no grant, no Remote");
        host.grant("on:1");
        assert_eq!(remote_state(&host), json!(true));
        // Off is a tightening: no one is asked, and the person's Off is kept.
        let asked = host.shown();
        assert!(ok(&set(false)));
        assert_eq!(host.shown(), asked);
        assert_eq!(remote_state(&host), json!(false));
        assert!(host.dir.path().join("remote-off").exists());
        let file = fs::read(host.dir.path().join(POLICY_FILE)).expect("the file");
        // The Mac answers No: Remote stays off.
        host.reply(Reply::No);
        assert_eq!(code(&set(true)), "declined");
        assert_eq!(remote_state(&host), json!(false));
        assert!(!host.hands.settings().remote);
        assert_eq!(fs::read(host.dir.path().join(POLICY_FILE)).expect("the file"), file, "the file untouched");
        assert_eq!(held(&host.fake.shown).last().map(|shown| shown.title.clone()), Some(String::from("Turn on Remote on this Mac?")));
        host.later(10 * 60_000);
        // The Mac answers Yes: it goes on, and says what it was asked.
        host.reply(Reply::Yes);
        let answered = set(true);
        assert!(ok(&answered), "{answered}");
        let shown = held(&host.fake.shown).last().cloned().expect("a confirmation");
        assert_eq!(shown.title, "Turn on Remote on this Mac?");
        assert_eq!(
            shown.lines,
            vec![String::from(
                "Your phone and your other devices can see and continue every Claude Code session on this Mac and start new ones in folders in your home folder. Sessions start sandboxed unless you choose otherwise."
            )]
        );
        assert_eq!(remote_state(&host), json!(true));
        assert!(host.hands.settings().remote && !host.dir.path().join("remote-off").exists());
        let written: Value = serde_json::from_slice(&fs::read(host.dir.path().join(POLICY_FILE)).expect("the file")).expect("json");
        assert!(written.get("remote").is_none(), "the settings file never holds Remote: {written}");
    }

    // The sessions a computer lists, reads and steers are looked for under `session_roots`: none while Remote is off.
    fn session_roots_of(host: &Host) -> Vec<String> {
        policy::session_roots(&host.hands.settings(), HOME)
    }

    #[test]
    fn a_forged_other_account_or_older_grant_enables_nothing_and_a_newer_off_turns_it_off_at_once() {
        let host = Host::new(&chosen_folders(), HOME);
        host.use_grants();
        assert!(session_roots_of(&host).is_empty(), "no grant, no session reached");
        for refused in ["forged", "other", "future", "not base64!", ""] {
            host.grant(refused);
            assert!(!host.hands.settings().remote && session_roots_of(&host).is_empty(), "{refused}: nothing enabled");
        }
        assert_eq!(host.hands.lock().store.grant_seq(), 0);
        host.grant("on:5");
        assert!(host.hands.settings().remote && !session_roots_of(&host).is_empty());
        // A replayed older grant, even one that says off, and the same seq again, change nothing; a forged one does not turn it off either.
        for ignored in ["off:4", "off:5", "forged"] {
            host.grant(ignored);
            assert!(host.hands.settings().remote, "{ignored}: ignored");
        }
        // A newer grant that says off turns it off at once, with no question; an older yes after it turns nothing back on.
        let asked = host.shown();
        host.grant("off:6");
        assert!(!host.hands.settings().remote && session_roots_of(&host).is_empty());
        assert_eq!(host.shown(), asked, "no one is asked");
        host.grant("on:5");
        assert!(!host.hands.settings().remote, "a replay cannot turn Remote back on");
        assert_eq!(host.answer(Request::State)["remote"], json!(false));
        // Newest wins again, and survives a restart of the host over the same folder.
        host.grant("on:7");
        assert!(host.hands.settings().remote);
        let again = Hands::open(host.fake.clone(), host.dir.path(), Some(String::from(HOME)));
        assert!(again.settings().remote, "the verified grant is kept");
        // The person's own Off on this computer outlasts a newer grant that says on.
        assert!(ok(&host.answer(Request::SetRemote { on: false })));
        host.grant("on:8");
        assert!(!host.hands.settings().remote, "the pod can't turn on what the person turned off here");
    }

    #[test]
    fn a_grant_from_before_a_rotation_ends_when_the_chain_shows_the_rotation_and_only_a_newer_one_turns_remote_on() {
        let host = Host::new(&chosen_folders(), HOME);
        let signer = host.use_grants();
        host.grant("on:5");
        assert!(host.hands.settings().remote);
        // A chain the host can't check the grant against ends nothing: no chain is no word.
        signer.chain.store(false, Ordering::SeqCst);
        host.hands.retry_grant();
        assert!(host.hands.settings().remote, "a missing chain is never proof");
        signer.chain.store(true, Ordering::SeqCst);
        host.hands.retry_grant();
        assert!(host.hands.settings().remote, "nor is a chain with no rotation after the grant");
        // The window gives the chain with the rotation: the kept grant is older than it, and Remote is off at once.
        signer.rotated_below.store(6, Ordering::SeqCst);
        host.hands.retry_grant();
        assert!(!host.hands.settings().remote);
        assert_eq!(host.answer(Request::State)["remote"], json!(false));
        // The server still relays the old grant, and anything older: refused. So is a new one signed under a head before the rotation.
        host.grant("on:5");
        host.grant("on:4");
        assert!(!host.hands.settings().remote);
        // It stays off through a restart, and one signed after the rotation turns it on.
        let again = Hands::open(host.fake.clone(), host.dir.path(), Some(String::from(HOME)));
        assert!(!again.settings().remote, "kept as off");
        host.grant("on:6");
        assert!(host.hands.settings().remote);
        host.hands.retry_grant();
        assert!(host.hands.settings().remote, "a grant from after the rotation stays");
    }

    #[test]
    fn a_grant_that_waits_for_the_chain_is_taken_once_it_is_there() {
        let host = Host::new(&chosen_folders(), HOME);
        let signer = host.use_grants();
        signer.chain.store(false, Ordering::SeqCst);
        host.grant("on:1");
        assert!(!host.hands.settings().remote, "no chain, nothing taken");
        signer.chain.store(true, Ordering::SeqCst);
        host.hands.retry_grant();
        assert!(host.hands.settings().remote, "the grant the host held is checked again");
    }

    #[test]
    fn no_setting_the_page_sends_turns_remote_or_the_old_coding_sessions_on() {
        let host = Host::new(&chosen_folders(), HOME);
        for bad in [
            json!([{"kind": "setCodingSessions", "folder": "~/Sylo", "on": true}]),
            json!([{"kind": "setRemote", "on": true}]),
            json!([{"kind": "setFolder", "folder": "~/Sylo", "class": "see", "verdict": "allow", "remote": true}]),
        ] {
            assert_eq!(code(&host.set(bad.clone())), "invalid", "{bad}");
        }
        assert!(!host.hands.settings().remote);
        assert!(host.answer(Request::State)["folders"][0].get("codingSessions").is_none());
    }

    #[test]
    fn declines_throttle_loosening() {
        let host = Host::new(&chosen_folders(), HOME);
        let loosen = || host.set(json!([allow_documents()]));
        // Closing without an answer isn't a No.
        for _ in 0..3 {
            host.reply(Reply::Closed);
            assert_eq!(code(&loosen()), "closed");
        }
        // Three Noes a minute apart: the third starts the cooldown, until 10 minutes after it.
        for _ in 0..3 {
            host.later(60_000);
            host.reply(Reply::No);
            assert_eq!(code(&loosen()), "declined");
        }
        assert_eq!(host.shown(), 6);
        assert_eq!(code(&loosen()), "throttled");
        assert!(ok(&host.answer(Request::Pause { paused: true })), "tightening still applies");
        assert_eq!(code(&host.answer(Request::Pause { paused: false })), "throttled");
        assert_eq!(host.shown(), 6, "turned away without showing anything");
        host.fake.now.fetch_sub(5 * 60_000, Ordering::SeqCst);
        assert_eq!(code(&loosen()), "throttled", "a clock that went back keeps the cooldown");
        host.later(5 * 60_000 + 10 * 60_000 - 1);
        assert_eq!(code(&loosen()), "throttled");
        host.later(1);
        host.reply(Reply::Yes);
        assert!(ok(&loosen()), "after 10 minutes the person is asked again");
        assert_eq!(host.shown(), 7);
        assert_eq!(host.hands.settings().folders[1].change, Verdict::Allow);
    }

    #[test]
    fn state_is_content_free() {
        let host = Host::new(&chosen_folders(), HOME);
        let mut log = ActivityLog::open(host.dir.path()).expect("the log");
        let args = json!({"title": "Groceries", "text": "eggs and oat milk"});
        let record = Record {
            call_id: "c1",
            work: "w1",
            target: "com.apple.Notes",
            op: ops::find("notes_add"),
            args: &args,
            app: "Notes",
            outcome: Outcome::YouAllowed,
            code: None,
            ms: 12,
        };
        log.append(&record, 1_000_000_000).expect("an entry");
        held(&host.fake.permissions).accessibility = Status::Granted;
        let state = host.answer(Request::State);
        let mut members: Vec<&String> = state.as_object().expect("an object").keys().collect();
        members.sort();
        assert_eq!(
            members,
            [
                "acting",
                "asking",
                "chromeExtension",
                "chromeInstalled",
                "computerName",
                "confirming",
                "connection",
                "extensionFolder",
                "folders",
                "keepAwake",
                "link",
                "linked",
                "machine",
                "paused",
                "permissions",
                "remote",
                "reset",
                "session",
                "slackCode",
                "supported",
                "version",
                "wantsToken"
            ]
        );
        let text = state.to_string();
        for content in [HOME, "Groceries", "eggs", "c1", "w1"] {
            assert!(!text.contains(content), "{content} in {text}");
        }
        assert_eq!(
            state["folders"],
            json!([
                {"folder": "~/Sylo", "sylo": true, "see": "allow", "change": "allow", "delete": "ask", "vault": false},
                {"folder": "~/Documents", "sylo": false, "see": "allow", "change": "ask", "delete": "ask", "vault": false},
                {"folder": "~/Projects", "sylo": false, "see": "allow", "change": "ask", "delete": "ask", "vault": false},
            ])
        );
        assert_eq!(state["permissions"]["accessibility"], json!("granted"));
        assert_eq!(state["permissions"]["fullDiskAccess"], json!("unknown"), "what couldn't be read isn't granted");
        // The activity names the note's title, as its label allows, and never its text.
        let activity = host.answer(Request::Activity { before: None, limit: 10 });
        assert_eq!(activity["entries"][0]["label"], json!("Add the note “Groceries”"));
        assert!(!activity.to_string().contains("eggs"));
    }

    #[test]
    fn no_op_touches_policy() {
        // Outside tests, only these files name what changes the settings, and only the native confirmations and the system's pickers make
        // `Confirmed`. The link takes one as its proof of the person's yes to linking, and names nothing else of the store.
        let names_settings_writers = [
            "hands/store.rs",
            "hands/commands.rs",
            "hands/macos/confirm.rs",
            "hands/macos/picker.rs",
            "hands/windows/confirm.rs",
            "hands/windows/picker.rs",
            "rig/consent.rs",
        ];
        let takes_confirmed = ["hands/link.rs"];
        let makes_confirmed = ["hands/macos/confirm.rs", "hands/macos/picker.rs", "hands/windows/confirm.rs", "hands/windows/picker.rs", "rig/consent.rs"];
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        let mut files = Vec::new();
        let mut folders = vec![root.clone()];
        while let Some(folder) = folders.pop() {
            for entry in fs::read_dir(&folder).expect("a source folder") {
                let path = entry.expect("an entry").path();
                if path.is_dir() {
                    folders.push(path);
                } else if path.extension().is_some_and(|extension| extension == "rs") {
                    files.push(path);
                }
            }
        }
        let relative = |path: &PathBuf| path.strip_prefix(&root).expect("under src").to_string_lossy().replace('\\', "/");
        let mut seen = HashMap::new();
        for path in &files {
            let source = fs::read_to_string(path).expect("a source file");
            // A file's tests may be open to other files' tests.
            let code = ["#[cfg(test)]\nmod tests", "#[cfg(test)]\npub(crate) mod tests"]
                .iter()
                .fold(source.as_str(), |code, tests| code.split(tests).next().unwrap_or_default());
            let name = relative(path);
            if takes_confirmed.contains(&name.as_str()) {
                let of_the_store = code.matches("store::").count() - code.matches("store::Confirmed").count();
                assert!(!code.contains("Store::") && of_the_store == 0, "{name} names more of the store than `Confirmed`");
            } else if !name.starts_with("home/bucket") && ["Confirmed", "Store::", "store::"].iter().any(|word| code.contains(word)) {
                // (A bucket's own `store` is the places file and its key, not the settings.)
                assert!(names_settings_writers.contains(&name.as_str()), "{name} reaches the settings' writers");
            }
            // Nothing turns Remote on at the link or at a start any more: only a verified grant does, and the person's own yes on the Mac.
            for gone in ["turn_remote_on_for_linked", "default_remote_once", "remote_default_on"] {
                assert_eq!(code.matches(gone).count(), 0, "{name} names {gone}, a Remote default the link no longer has");
            }
            let keeps = code.matches("keep_sylo_folder_for_linked").count();
            let allowed = match name.as_str() {
                "hands/store.rs" | "hands/commands.rs" => 1,
                _ => 0,
            };
            assert_eq!(keeps, allowed, "{name} names the loosening that has no confirmation of its own");
            let made = code.matches("by_the_person(").count() - code.matches("fn by_the_person(").count();
            if made > 0 {
                assert!(makes_confirmed.contains(&name.as_str()), "{name} makes Confirmed");
            }
            seen.insert(name, made);
        }
        assert!(seen.len() > 15, "the scan read the sources");
        assert!(makes_confirmed.iter().all(|name| seen.get(*name).is_some_and(|made| *made > 0)), "the scan found the native confirmation and picker");
    }

    // A Mac and Linux start an app only by opening it, past the commit point: neither has a launch of its own, so each keeps the default's,
    // where any code the open gives fails the call.
    #[test]
    fn a_mac_and_linux_launch_an_app_by_opening_it() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("src/hands");
        let mut folders = vec![root.join("macos"), root.join("linux")];
        let mut read = 0;
        while let Some(folder) = folders.pop() {
            for entry in fs::read_dir(&folder).expect("a source folder") {
                let path = entry.expect("an entry").path();
                if path.is_dir() {
                    folders.push(path);
                } else if path.extension().is_some_and(|extension| extension == "rs") {
                    let source = fs::read_to_string(&path).expect("a source file");
                    assert!(!source.contains("fn launch("), "{} has a launch of its own", path.display());
                    read += 1;
                }
            }
        }
        assert!(read > 20, "the scan read both systems' sources");
    }

    #[test]
    fn changes_read_strictly() {
        let host = Host::new(&chosen_folders(), HOME);
        let remove = json!({"kind": "removeFolder", "folder": "~/Projects"});
        let mut many = Vec::new();
        many.resize(17, remove.clone());
        for changes in [
            remove.clone(),
            json!([]),
            Value::Array(many),
            json!(["removeFolder"]),
            json!([{"kind": "removefolder", "folder": "~/Projects"}]),
            json!([{"kind": "removeFolder", "folder": "~/Projects", "why": "tidy"}]),
            json!([{"kind": "removeFolder"}]),
            json!([{"kind": "removeFolder", "folder": ""}]),
            json!([{"kind": "removeFolder", "folder": "x".repeat(2000)}]),
            json!([{"kind": "removeFolder", "folder": 7}]),
            json!([{"kind": "setFolder", "folder": "~/Documents", "class": "Change", "verdict": "allow"}]),
            json!([{"kind": "setFolder", "folder": "~/Documents", "class": "change", "verdict": "Allow"}]),
            json!([{"kind": "setFolder", "folder": "~/Sylo", "class": "send", "verdict": "ask"}]),
            // The settings of an app are gone: there is no app to choose, set or remove.
            json!([{"kind": "chooseApp", "app": "com.apple.mail"}]),
            json!([{"kind": "removeApp", "app": "com.apple.mail"}]),
            json!([{"kind": "setApp", "app": "com.apple.mail", "class": "see", "verdict": "deny"}]),
            json!([{"kind": "pause"}]),
            // One bad change refuses the rest with it.
            json!([remove, {"kind": "chooseFolder"}]),
        ] {
            assert_eq!(code(&host.set(changes.clone())), "invalid", "{changes}");
        }
        assert_eq!(code(&host.set(json!([{"kind": "removeFolder", "folder": "/Users/ana/Documents"}]))), "not_chosen", "folders in ~ form only");
        assert_eq!(code(&host.set(json!([{"kind": "setFolder", "folder": "~/Desktop", "class": "see", "verdict": "deny"}]))), "not_chosen");
        assert_eq!(host.shown(), 0, "nothing was asked");
        assert_eq!(host.hands.settings(), chosen_folders());
    }

    #[test]
    fn settings_changed_while_asking_are_not_loosened() {
        let host = Host::new(&chosen_folders(), HOME);
        let (shown, wait_shown) = mpsc::channel();
        let (answer, give_answer) = mpsc::channel();
        host.reply(Reply::Hold { shown, answer: give_answer });
        let hands = Arc::clone(&host.hands);
        let asked = thread::spawn(move || hands.answer(Request::SetPolicy { changes: json!([allow_documents()]) }));
        wait_shown.recv().expect("the confirmation shows");
        assert!(ok(&host.set(json!([{"kind": "removeFolder", "folder": "~/Documents"}]))));
        answer.send(true).expect("the person says yes");
        assert_eq!(code(&asked.join().expect("the request ends")), "changed");
        assert!(host.hands.settings().folders.iter().all(|setting| setting.root != "/Users/ana/Documents"), "the yes didn't bring Documents back");

        // A request that also names a setting as it already is shows one line. Tightened meanwhile, that setting would loosen unseen.
        let host = Host::new(&chosen_folders(), HOME);
        let (shown, wait_shown) = mpsc::channel();
        let (answer, give_answer) = mpsc::channel();
        host.reply(Reply::Hold { shown, answer: give_answer });
        let hands = Arc::clone(&host.hands);
        let asked = thread::spawn(move || {
            hands.answer(Request::SetPolicy {
                changes: json!([allow_documents(), {"kind": "setFolder", "folder": "~/Documents", "class": "see", "verdict": "allow"}]),
            })
        });
        wait_shown.recv().expect("the confirmation shows");
        assert_eq!(held(&host.fake.shown)[0].lines, [DOCUMENTS_WORDS]);
        assert!(ok(&host.set(json!([{"kind": "setFolder", "folder": "~/Documents", "class": "see", "verdict": "deny"}]))));
        answer.send(true).expect("the person says yes");
        assert_eq!(code(&asked.join().expect("the request ends")), "changed");
        let expected = FolderSetting { see: Verdict::Deny, ..chosen_folders().folders[1].clone() };
        assert_eq!(host.hands.settings().folders[1], expected, "a yes to changing things didn't bring looking back");
        assert_eq!(host.on_disk().folders[1], expected);
    }

    #[test]
    fn a_new_folder_says_it_is_used_and_nothing_more_when_it_starts_as_the_defaults() {
        let names: HashMap<String, String> = HashMap::new();
        let before = Policy::nothing_chosen();
        let after = Policy { remote: false, paused: false, folders: vec![FolderSetting::added("/Users/ana/Desktop")] };
        assert_eq!(
            describe(&before, &after, &names, Some(HOME)).expect("words").lines,
            ["Use files in ~/Desktop: read them, change them and move them to the Trash."]
        );
    }

    #[test]
    fn whatever_loosens_has_words() {
        let names: HashMap<String, String> = HashMap::new();
        let base = chosen_folders();
        let mut variants = vec![Policy::nothing_chosen(), base.clone(), Policy { paused: true, ..base.clone() }];
        let mut changes = vec![Change::RemoveFolder(String::from("/Users/ana/Projects"))];
        changes.push(Change::RemoveFolder(String::from("/Users/ana/Sylo")));
        changes.push(Change::ChooseFolder { root: String::from("/Users/ana/Desktop"), sylo: false });
        for verdict in Verdict::ALL {
            for class in OpClass::ALL {
                changes.push(Change::SetFolder { root: String::from("/Users/ana/Documents"), class, verdict });
            }
        }
        variants.extend(changes.iter().filter_map(|change| policy::apply(&base, std::slice::from_ref(change)).ok()));
        assert!(variants.len() > 10);
        for before in &variants {
            for after in &variants {
                let words = describe(before, after, &names, Some(HOME));
                assert_eq!(words.is_some(), policy::loosens(before, after), "{before:?} to {after:?}");
            }
        }
    }

    // Canonical paths as the rules read them, `/`-separated, are the Mac's (and Linux's).
    #[cfg(unix)]
    #[test]
    fn the_pickers_choice_needs_no_second_yes() {
        let home = TempDir::new("picker-home");
        home.make_dir("Documents");
        home.make_dir("Library/Mail");
        home.make_dir(".ssh");
        let canonical = home.canonical();
        let host = Host::new(&Policy::nothing_chosen(), &canonical);
        let pick = |picked: Picked, kind: &str| {
            held(&host.fake.picks).push_back(picked);
            host.answer(Request::Choose { kind: String::from(kind) })
        };
        assert_eq!(code(&host.answer(Request::Choose { kind: String::from("app") })), "invalid", "there is no app to choose");
        let folder = pick(Picked::Folder { path: home.path().join("Documents"), confirmed: Confirmed::by_the_person() }, "folder");
        assert!(ok(&folder) && folder["folder"] == json!("~/Documents"), "{folder}");
        for protected in ["Library/Mail", ".ssh"] {
            assert_eq!(code(&pick(Picked::Folder { path: home.path().join(protected), confirmed: Confirmed::by_the_person() }, "folder")), "protected");
        }
        assert_eq!(code(&pick(Picked::Folder { path: home.path().join("Gone"), confirmed: Confirmed::by_the_person() }, "folder")), "invalid");
        assert_eq!(code(&pick(Picked::Cancelled, "folder")), "cancelled");
        assert_eq!(code(&pick(Picked::Unreadable, "folder")), "invalid");
        assert_eq!(code(&host.answer(Request::Choose { kind: String::from("file") })), "invalid");
        assert_eq!(host.shown(), 0);
        let settings = host.hands.settings();
        assert_eq!(settings.folders, [FolderSetting::added(&format!("{canonical}/Documents"))]);
        assert_eq!(host.on_disk(), settings);
    }

    // Obsidian's iCloud container is the one place under the Library the picker can add: a vault in it, not its neighbours.
    #[cfg(unix)]
    #[test]
    fn the_picker_adds_a_vault_of_obsidians_icloud_container_and_nothing_else_under_the_library() {
        let home = TempDir::new("picker-icloud-home");
        let container = "Library/Mobile Documents/iCloud~md~obsidian/Documents";
        home.make_dir(&format!("{container}/Notes/.obsidian"));
        home.make_dir(&format!("{container}/.Hidden"));
        home.make_dir("Library/Mobile Documents/iCloud~com~other/Documents/Notes");
        home.make_dir("Library/Mobile Documents/com~apple~CloudDocs/Notes");
        let canonical = home.canonical();
        let host = Host::new(&Policy::nothing_chosen(), &canonical);
        let pick = |path: &str| {
            held(&host.fake.picks).push_back(Picked::Folder { path: home.path().join(path), confirmed: Confirmed::by_the_person() });
            host.answer(Request::Choose { kind: String::from("folder") })
        };
        for refused in [
            container,
            "Library/Mobile Documents/iCloud~md~obsidian",
            &format!("{container}/.Hidden"),
            &format!("{container}/Notes/.obsidian"),
            "Library/Mobile Documents/iCloud~com~other/Documents/Notes",
            "Library/Mobile Documents/com~apple~CloudDocs/Notes",
            "Library/Mobile Documents",
            "Library",
        ] {
            assert_eq!(code(&pick(refused)), "protected", "{refused}");
        }
        let vault = pick(&format!("{container}/Notes"));
        assert!(ok(&vault) && vault["folder"] == json!(format!("~/{container}/Notes")), "{vault}");
        assert_eq!(host.hands.settings().folders, [FolderSetting::added(&format!("{canonical}/{container}/Notes"))]);
    }

    // The vault picker adds a vault with a vault's settings (changes allowed: the pick is the yes), refuses a folder that holds none or a broad
    // one without adding it, and keeps a folder macOS guards, without looking inside, when Full Disk Access is not held.
    #[cfg(unix)]
    #[test]
    fn the_vault_picker_adds_a_vault_that_may_be_added_to_and_refuses_what_is_none() {
        let home = TempDir::new("picker-vault-home");
        home.make_dir("Notes/.obsidian");
        home.make_dir("Plain");
        home.make_dir("Documents/Locked/.obsidian");
        home.make_dir("Documents/Plain");
        let canonical = home.canonical();
        let host = Host::new(&Policy::nothing_chosen(), &canonical);
        let pick = |path: PathBuf| {
            held(&host.fake.picks).push_back(Picked::Folder { path, confirmed: Confirmed::by_the_person() });
            host.answer(Request::Choose { kind: String::from("vault") })
        };
        // A folder with no .obsidian, and the home folder (which is broad, and in which rule 23 and the other folders do not hold), are no vault.
        assert_eq!(code(&pick(home.path().join("Plain"))), "not_a_vault");
        assert_eq!(code(&pick(home.path().to_path_buf())), "not_a_vault");
        assert_eq!(code(&pick(home.path().join("Library"))), "invalid", "a folder that isn't there");
        assert_eq!(host.hands.settings().folders, []);
        // A vault is added with its notes read and added to without asking, and a delete still asks; nothing is shown, as for any pick.
        let vault = pick(home.path().join("Notes"));
        assert!(ok(&vault) && vault["folder"] == json!("~/Notes") && vault.get("needsFullDiskAccess").is_none(), "{vault}");
        assert_eq!(host.hands.settings().folders, [FolderSetting::vault(&format!("{canonical}/Notes"))]);
        assert_eq!(host.shown(), 0);
        assert_eq!(host.on_disk(), host.hands.settings());
        // The ordinary folder picker still adds a folder that asks before a change.
        held(&host.fake.picks).push_back(Picked::Folder { path: home.path().join("Plain"), confirmed: Confirmed::by_the_person() });
        assert!(ok(&host.answer(Request::Choose { kind: String::from("folder") })));
        assert!(host.hands.settings().folders.contains(&FolderSetting::added(&format!("{canonical}/Plain"))));
        // In a place macOS guards, without Full Disk Access the host looks at nothing: any folder there is kept, and the page is told why.
        held(&host.fake.permissions).full_disk_access = Status::NotGranted;
        let locked = pick(home.path().join("Documents/Plain"));
        assert!(ok(&locked) && locked["needsFullDiskAccess"] == json!(true), "{locked}");
        assert!(host.hands.settings().folders.contains(&FolderSetting::vault(&format!("{canonical}/Documents/Plain"))));
        // With it, only a folder that holds .obsidian is.
        held(&host.fake.permissions).full_disk_access = Status::Granted;
        assert_eq!(code(&pick(home.path().join("Documents/Plain"))), "not_a_vault");
        let real = pick(home.path().join("Documents/Locked"));
        assert!(ok(&real) && real.get("needsFullDiskAccess").is_none(), "{real}");
    }

    // `hands_state` looks for .obsidian only where the host may look: a folder in a guarded place, without Full Disk Access, reports no answer
    // (`null`) when it is set as a vault starts, and false when it is not, and nothing there is touched.
    #[cfg(unix)]
    #[test]
    fn the_state_does_not_look_inside_a_guarded_folder_without_full_disk_access() {
        let home = TempDir::new("state-vault-home");
        home.make_dir("Notes/.obsidian");
        home.make_dir("Documents/Vault/.obsidian");
        home.make_dir("Documents/Plain");
        home.make_dir("Documents/Asking/.obsidian");
        let canonical = home.canonical();
        let settings = Policy {
            remote: false,
            paused: false,
            folders: vec![
                FolderSetting::vault(&format!("{canonical}/Notes")),
                FolderSetting::vault(&format!("{canonical}/Documents/Vault")),
                FolderSetting { change: Verdict::Ask, ..FolderSetting::added(&format!("{canonical}/Documents/Asking")) },
                FolderSetting::vault(&format!("{canonical}/Documents/Plain")),
                FolderSetting::vault(&canonical),
            ],
        };
        let host = Host::new(&settings, &canonical);
        let vaults = |host: &Host| -> Vec<Value> {
            host.answer(Request::State)["folders"].as_array().expect("folders").iter().map(|folder| folder["vault"].clone()).collect()
        };
        held(&host.fake.permissions).full_disk_access = Status::NotGranted;
        // Notes is outside any guarded place; Vault and Plain look the same from outside; Asking is an ordinary folder; the home folder is broad.
        assert_eq!(vaults(&host), [json!(true), json!(null), json!(false), json!(null), json!(false)]);
        held(&host.fake.permissions).full_disk_access = Status::Granted;
        assert_eq!(vaults(&host), [json!(true), json!(true), json!(true), json!(false), json!(false)]);
    }

    // A PC walks its pick its own way: a vault is kept with a vault's settings, nothing shown, answered as a Mac's; kept out is `protected`, and the
    // user folder or a folder with no `.obsidian` (or none listed) `not_a_vault`, adding nothing. No picker shows for the Mac's ordinary kind.
    #[test]
    fn a_pc_chooses_a_vault_in_its_own_picker_and_no_other_folder() {
        const PC_HOME: &str = "/C:/Users/ana";
        const NOTES: &str = "/C:/Users/ana/Documents/Notes";
        let host = Host::new_on(Platform::Windows, &Policy::nothing_chosen(), PC_HOME);
        held(&host.fake.vaults).extend([(String::from(NOTES), true), (String::from(PC_HOME), true), (String::from("/C:/Users/ana/Plain"), false)]);
        let picked = PathBuf::from(r"C:\Users\ana\Documents\Notes");
        let folder = || Picked::Folder { path: picked.clone(), confirmed: Confirmed::by_the_person() };
        let pick = |walked: Result<&str, Refusal>| {
            held(&host.fake.chosen).push_back(walked.map(String::from));
            held(&host.fake.picks).push_back(folder());
            host.answer(Request::Choose { kind: String::from("vault") })
        };
        for refusal in [Refusal::Protected, Refusal::Invalid] {
            assert_eq!(code(&pick(Err(refusal))), refusal.name());
        }
        assert_eq!(code(&pick(Ok("/C:/Users/ana/AppData/Roaming/Notes"))), "protected", "kept out, whatever the walk gave");
        for none in [PC_HOME, "/C:/Users/ana/Plain", "/C:/Users/ana/Unlisted"] {
            assert_eq!(code(&pick(Ok(none))), "not_a_vault", "{none}");
        }
        assert_eq!(*held(&host.fake.vaults_asked), ["/C:/Users/ana/Plain", "/C:/Users/ana/Unlisted"], "the user folder is never looked into");
        assert_eq!(*held(&host.fake.chosen_asked), vec![picked.clone(); 6], "the picker's own path, walked the PC's way");
        assert_eq!((host.hands.settings(), host.shown()), (Policy::nothing_chosen(), 0));
        let vault = pick(Ok(NOTES));
        assert!(ok(&vault) && vault["folder"] == json!("~/Documents/Notes") && vault.get("needsFullDiskAccess").is_none(), "{vault}");
        assert_eq!(host.hands.settings().folders, [FolderSetting::vault(NOTES)]);
        assert_eq!(host.on_disk(), host.hands.settings());
        assert_eq!(host.shown(), 0, "the pick is the person's yes");
        // The folder kind answers before any picker shows, and a folder kind's pick that reached the host would walk nothing.
        held(&host.fake.picks).push_back(folder());
        assert_eq!(code(&host.answer(Request::Choose { kind: String::from("folder") })), "unavailable");
        assert_eq!(held(&host.fake.picks).len(), 1, "no picker showed");
        assert_eq!(code(&host.hands.chose(false, folder())), "unavailable");
        assert_eq!(held(&host.fake.chosen_asked).len(), 7, "only the vault kind's picks are walked");
        assert_eq!((host.hands.settings().folders.len(), host.answer(Request::State)["confirming"].clone()), (1, json!(false)));
        // A Mac reads its own pick, and never asks the PC's walk.
        let mac = Host::new(&Policy::nothing_chosen(), HOME);
        held(&mac.fake.chosen).push_back(Ok(String::from("/Users/ana/Notes")));
        assert_eq!(code(&mac.hands.chose(true, Picked::Folder { path: PathBuf::from("/Users/ana/Gone"), confirmed: Confirmed::by_the_person() })), "invalid");
        assert!(held(&mac.fake.chosen_asked).is_empty() && held(&mac.fake.vaults_asked).is_empty());
    }

    // `hands_state` says which of a PC's folders are vaults as the PC reads their listings: never the user folder or a protected one, which are not
    // looked into, and not one the disk won't list. A Mac reads its own, and never asks the PC's way.
    #[test]
    fn a_pcs_state_shows_its_vaults_as_the_pc_reads_them() {
        const PC_HOME: &str = "/C:/Users/ana";
        let folders =
            ["/C:/Users/ana/Sylo", "/C:/Users/ana/Documents/Notes", "/C:/Users/ana/Plain", "/C:/Users/ana/Unlisted", PC_HOME, "/C:/Users/ana/AppData/Notes"];
        let settings = Policy {
            remote: false,
            paused: false,
            folders: std::iter::once(FolderSetting::sylo_folder(folders[0])).chain(folders[1..].iter().map(|root| FolderSetting::vault(root))).collect(),
        };
        let host = Host::new_on(Platform::Windows, &settings, PC_HOME);
        held(&host.fake.vaults)
            .extend([(folders[1], true), (folders[2], false), (PC_HOME, true), (folders[5], true)].map(|(root, holds)| (String::from(root), holds)));
        let vaults: Vec<Value> = host.answer(Request::State)["folders"].as_array().expect("folders").iter().map(|folder| folder["vault"].clone()).collect();
        assert_eq!(vaults, [json!(false), json!(true), json!(false), json!(false), json!(false), json!(false)]);
        assert_eq!(*held(&host.fake.vaults_asked), folders[..4], "neither the user folder nor a protected one is looked into");
        let mac = Host::new(&Policy { folders: vec![FolderSetting::vault("/Users/ana/Notes")], ..Policy::nothing_chosen() }, HOME);
        held(&mac.fake.vaults).insert(String::from("/Users/ana/Notes"), true);
        assert_eq!(mac.answer(Request::State)["folders"][0]["vault"], json!(false), "no such folder on this disk");
        assert!(held(&mac.fake.vaults_asked).is_empty());
    }

    #[test]
    fn a_broad_folder_from_the_picker_waits_for_the_confirmation() {
        let host = Host::new(&chosen_folders(), HOME);
        let chose = |root: &str| host.hands.chose_folder(root, Confirmed::by_the_person());
        let lines = || held(&host.fake.shown).last().map(|shown| shown.lines.clone()).unwrap_or_default();
        // An ordinary folder is added on the picker alone, on a disk too.
        for (root, folder) in [("/Users/ana/Desktop", "~/Desktop"), ("/Volumes/Archive/Photos", "/Volumes/Archive/Photos")] {
            let added = chose(root);
            assert!(ok(&added) && added["folder"] == json!(folder), "{added}");
            assert!(host.hands.settings().folders.contains(&FolderSetting::added(root)));
        }
        assert_eq!(host.shown(), 0);
        let chosen = host.hands.settings();

        // The home folder, which holds the protected Library, each disk and all of them: nothing is added on a No or a sheet that closed.
        let home = "All of your home folder: read, change and move to the Trash any file in it. \
                    Hidden files and Library stay off limits.";
        let disk = "The whole disk Archive: read, change and move to the Trash any file on it. \
                    Hidden files stay off limits.";
        let disks = "Every disk connected to this Mac: read, change and move to the Trash any file on them. \
                     Hidden files stay off limits.";
        for (root, line) in [("/Users/ana", home), ("/Volumes/Archive", disk), ("/Volumes", disks)] {
            for (reply, refusal) in [(Reply::No, "declined"), (Reply::Closed, "closed")] {
                host.reply(reply);
                assert_eq!(code(&chose(root)), refusal, "{root}");
                assert_eq!(lines(), [line], "{root}");
                assert_eq!(held(&host.fake.shown).last().map(|shown| shown.title.clone()), Some(String::from("Let your Sylo do more on this Mac?")));
                // Past the window in which three Noes would turn the next request away.
                host.later(10 * 60_000);
            }
        }
        assert_eq!(host.hands.settings(), chosen, "none of them was added");
        assert_eq!(host.on_disk(), chosen);
        assert_eq!(host.shown(), 6);

        // The confirmation's yes adds one, as any folder the person adds: read without asking, ask before the rest.
        host.reply(Reply::Yes);
        let added = chose("/Users/ana");
        assert!(ok(&added) && added["folder"] == json!("~"), "{added}");
        assert!(host.hands.settings().folders.contains(&FolderSetting::added("/Users/ana")));
        assert!(host.on_disk().folders.contains(&FolderSetting::added("/Users/ana")));
        assert!(ok(&chose("/Users/ana")), "chosen already: nothing loosens, so nothing asks");
        assert_eq!(host.shown(), 7);
        // What the rules protect stays refused, with no sheet.
        for protected in ["/Users", "/Users/ana/Library", "/Users/ana/.ssh", "/Applications"] {
            assert_eq!(code(&chose(protected)), "protected", "{protected}");
        }
        assert_eq!(host.shown(), 7);
        assert_eq!(host.answer(Request::State)["confirming"], json!(false));

        // A home folder on another disk: the folders above it hold it. One the system gives no name is shown by its path.
        let away = Host::new(&Policy::nothing_chosen(), "/Volumes/Data/Users/ana");
        for (root, shown) in [("/Volumes/Data/Users", "Users"), ("/Volumes/Data", "Data"), ("/Volumes/Data/Users/ana", "")] {
            away.reply(Reply::No);
            assert_eq!(code(&away.hands.chose_folder(root, Confirmed::by_the_person())), "declined", "{root}");
            let line = held(&away.fake.shown).last().map(|shown| shown.lines.join("\n")).unwrap_or_default();
            assert_eq!(line.starts_with(&format!("Everything in {shown}, all of your home folder included: ")), !shown.is_empty(), "{line}");
            assert_eq!(line.starts_with("All of your home folder: "), shown.is_empty(), "{line}");
            away.later(10 * 60_000);
        }
        let unnamed = Host::new(&Policy::nothing_chosen(), "/Volumes/Unnamed/ana");
        unnamed.reply(Reply::No);
        assert_eq!(code(&unnamed.hands.chose_folder("/Volumes/Unnamed", Confirmed::by_the_person())), "declined");
        assert!(held(&unnamed.fake.shown)[0].lines[0].starts_with("Everything in /Volumes/Unnamed, all of your home folder included: "));
        assert_eq!(unnamed.hands.settings(), Policy::nothing_chosen());
    }

    #[test]
    fn declines_of_a_broad_folder_count_towards_the_cooldown() {
        let host = Host::new(&chosen_folders(), HOME);
        let chose = |root: &str| host.hands.chose_folder(root, Confirmed::by_the_person());
        for _ in 0..3 {
            host.later(60_000);
            host.reply(Reply::No);
            assert_eq!(code(&chose("/Users/ana")), "declined");
        }
        assert_eq!(code(&chose("/Users/ana")), "throttled");
        assert_eq!(code(&chose("/Volumes/Archive")), "throttled");
        assert_eq!(code(&host.set(json!([allow_documents()]))), "throttled", "the one cooldown for every sheet");
        assert_eq!(host.shown(), 3, "turned away without showing anything");
        assert!(ok(&chose("/Users/ana/Desktop")), "an ordinary folder still takes the picker alone");
        assert_eq!(host.answer(Request::State)["confirming"], json!(false));
        host.later(10 * 60_000);
        host.reply(Reply::Yes);
        assert!(ok(&chose("/Users/ana")), "after 10 minutes the person is asked again");
        assert!(host.hands.settings().folders.contains(&FolderSetting::added("/Users/ana")));
    }

    #[cfg(unix)]
    #[test]
    fn the_home_folder_from_the_picker_is_added_only_on_the_sheets_yes() {
        let home = TempDir::new("broad-home");
        home.make_dir("Documents");
        let canonical = home.canonical();
        let host = Host::new(&Policy { folders: Vec::new(), ..chosen_folders() }, &canonical);
        let pick_home = || held(&host.fake.picks).push_back(Picked::Folder { path: home.path().to_path_buf(), confirmed: Confirmed::by_the_person() });
        pick_home();
        host.reply(Reply::No);
        assert_eq!(code(&host.answer(Request::Choose { kind: String::from("folder") })), "declined");
        assert_eq!(host.hands.settings().folders, [], "the picker's own yes added nothing");
        assert_eq!(host.shown(), 1);

        // While the person reads the sheet the picker led to, the window's one panel stays taken, and tightening still applies at once.
        let (shown, wait_shown) = mpsc::channel();
        let (answer, give_answer) = mpsc::channel();
        pick_home();
        host.reply(Reply::Hold { shown, answer: give_answer });
        let hands = Arc::clone(&host.hands);
        let asked = thread::spawn(move || hands.answer(Request::Choose { kind: String::from("folder") }));
        wait_shown.recv().expect("the confirmation shows");
        assert_eq!(host.hands.settings().folders, []);
        assert_eq!(host.answer(Request::State)["confirming"], json!(true));
        assert_eq!(code(&host.answer(Request::Choose { kind: String::from("folder") })), "busy");
        assert_eq!(code(&host.set(json!([{"kind": "keepSyloFolder"}]))), "busy");
        assert!(ok(&host.answer(Request::Pause { paused: true })));
        answer.send(true).expect("the person says yes");
        let answered = asked.join().expect("the request ends");
        assert!(ok(&answered) && answered["folder"] == json!("~"), "{answered}");
        // Their yes added the folder it named and loosened nothing else.
        let expected = Policy { remote: false, paused: true, folders: vec![FolderSetting::added(&canonical)] };
        assert_eq!(host.hands.settings(), expected);
        assert_eq!(host.on_disk(), expected);
        assert_eq!(host.answer(Request::State)["confirming"], json!(false));
        // A folder inside it still takes the picker alone.
        held(&host.fake.picks).push_back(Picked::Folder { path: home.path().join("Documents"), confirmed: Confirmed::by_the_person() });
        assert!(ok(&host.answer(Request::Choose { kind: String::from("folder") })));
        assert_eq!(host.shown(), 2);
    }

    #[cfg(unix)]
    #[test]
    fn the_sylo_folder_is_made_only_after_yes() {
        let home = TempDir::new("sylo-home");
        let canonical = home.canonical();
        let host = Host::new(&Policy::nothing_chosen(), &canonical);
        let keep = json!([{"kind": "keepSyloFolder"}]);
        host.reply(Reply::No);
        assert_eq!(code(&host.set(keep.clone())), "declined");
        assert!(!home.path().join("Sylo").exists(), "nothing made before a yes");
        assert_eq!(held(&host.fake.shown)[0].lines, ["Make and change files in ~/Sylo without asking, and ask before moving one to the Trash."]);
        host.reply(Reply::Yes);
        assert!(ok(&host.set(keep.clone())));
        let made = fs::metadata(home.path().join("Sylo")).expect("the folder");
        assert!(made.is_dir());
        assert_eq!(std::os::unix::fs::PermissionsExt::mode(&made.permissions()) & 0o777, 0o700);
        assert_eq!(host.hands.settings().folders, [FolderSetting::sylo_folder(&format!("{canonical}/Sylo"))]);
        assert_eq!(host.answer(Request::State)["folders"][0]["folder"], json!("~/Sylo"));
        assert!(ok(&host.set(keep)), "kept again, nothing loosens");
        assert_eq!(host.shown(), 2);

        // A ~/Sylo that leads somewhere protected is never the Sylo folder.
        let elsewhere = TempDir::new("sylo-link");
        elsewhere.make_dir("Library/Keys");
        std::os::unix::fs::symlink(elsewhere.path().join("Library/Keys"), elsewhere.path().join("Sylo")).expect("a link");
        let host = Host::new(&Policy::nothing_chosen(), &elsewhere.canonical());
        assert_eq!(code(&host.set(json!([{"kind": "keepSyloFolder"}]))), "protected");
        assert_eq!(host.shown(), 0);
        // Nor is a file there.
        let file = TempDir::new("sylo-file");
        file.write("Sylo", "not a folder");
        let host = Host::new(&Policy::nothing_chosen(), &file.canonical());
        assert_eq!(code(&host.set(json!([{"kind": "keepSyloFolder"}]))), "unavailable");
    }

    #[test]
    fn waits_return_on_a_change_or_at_the_timeout() {
        let host = Host::new(&chosen_folders(), HOME);
        let version = host.answer(Request::State)["version"].as_u64().expect("a version");
        let waited = host.answer(Request::Wait { after: version, timeout_ms: 50 });
        assert_eq!(waited["version"], json!(version), "nothing changed in 50 ms");
        assert_eq!(host.answer(Request::Wait { after: version + 7, timeout_ms: 25_000 })["version"], json!(version), "a stale version returns at once");
        assert_eq!(code(&host.answer(Request::Wait { after: version, timeout_ms: 25_001 })), "invalid");
        let waiters: Vec<_> = (0..MAX_WAITERS)
            .map(|_| {
                let hands = Arc::clone(&host.hands);
                thread::spawn(move || hands.answer(Request::Wait { after: version, timeout_ms: 20_000 }))
            })
            .collect();
        while host.hands.lock().waiting < MAX_WAITERS {
            thread::sleep(Duration::from_millis(5));
        }
        assert_eq!(code(&host.answer(Request::Wait { after: version, timeout_ms: 20_000 })), "busy");
        assert!(ok(&host.answer(Request::Pause { paused: true })));
        for waiter in waiters {
            let returned = waiter.join().expect("a wait ends")["version"].as_u64().expect("a version");
            assert!(returned > version);
        }
        assert_eq!(host.hands.lock().waiting, 0);
        // A grant in System Settings, which the system announces to nobody, shows within a second.
        let version = host.answer(Request::State)["version"].as_u64().expect("a version");
        held(&host.fake.permissions).screen_recording = Status::Granted;
        let returned = host.answer(Request::Wait { after: version, timeout_ms: 5000 })["version"].as_u64().expect("a version");
        assert!(returned > version);
        assert_eq!(host.answer(Request::State)["permissions"]["screenRecording"], json!("granted"));
    }

    #[test]
    fn requests_reach_only_the_systems_prompts_and_panes() {
        let host = Host::new(&chosen_folders(), HOME);
        let request = |kind: &str| host.answer(Request::RequestPermission { kind: String::from(kind) });
        for kind in ["accessibility", "screenRecording", "calendars", "contacts", "apps"] {
            assert!(ok(&request(kind)), "{kind}");
        }
        // Control of an app is asked for the common apps together, never for one the page names: any other app's is macOS's own question the
        // first time a script works in it.
        for kind in ["automation", "fullDiskAccess", "Accessibility", "", "camera"] {
            assert_eq!(code(&request(kind)), "invalid", "{kind}");
        }
        assert_eq!(*held(&host.fake.prompts), [Prompt::Accessibility, Prompt::ScreenRecording, Prompt::Calendars, Prompt::Contacts, Prompt::Apps]);
        for pane in Pane::ALL {
            assert!(ok(&host.answer(Request::OpenSettings { pane: String::from(pane.name()) })));
        }
        for pane in ["x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility", "general", ""] {
            assert_eq!(code(&host.answer(Request::OpenSettings { pane: String::from(pane) })), "invalid");
        }
        assert_eq!(*held(&host.fake.panes), Pane::ALL);
        assert_eq!(host.hands.settings(), chosen_folders(), "none of it changed a setting");
    }

    #[test]
    fn a_permission_can_be_reset_for_this_app_alone_and_only_these_three() {
        let host = Host::new(&chosen_folders(), HOME);
        {
            // each reads a definite no, which is the one reading a reset goes through on
            let mut now = held(&host.fake.permissions);
            now.accessibility = Status::NotGranted;
            now.screen_recording = Status::Denied;
            now.full_disk_access = Status::NotGranted;
        }
        for pane in [Pane::Accessibility, Pane::ScreenRecording, Pane::FullDiskAccess] {
            assert!(ok(&host.answer(Request::ResetPermission { pane: String::from(pane.name()) })), "{pane:?}");
        }
        for pane in ["automation", "calendars", "contacts", "filesAndFolders", "all", "", "com.apple.Notes"] {
            assert_eq!(code(&host.answer(Request::ResetPermission { pane: String::from(pane) })), "invalid", "{pane}");
        }
        assert_eq!(*held(&host.fake.resets), [Pane::Accessibility, Pane::ScreenRecording, Pane::FullDiskAccess]);
        assert_eq!(host.hands.settings(), chosen_folders(), "none of it changed a setting");
    }

    #[test]
    fn a_permission_that_could_not_be_read_is_not_reset() {
        let host = Host::new(&chosen_folders(), HOME);
        // the host's default reading is Unknown for every pane: no definite no, so nothing is reset
        for pane in [Pane::Accessibility, Pane::ScreenRecording, Pane::FullDiskAccess] {
            assert_eq!(code(&host.answer(Request::ResetPermission { pane: String::from(pane.name()) })), "invalid", "{pane:?} is unread");
        }
        assert!(held(&host.fake.resets).is_empty(), "nothing was asked of the system");
        held(&host.fake.permissions).full_disk_access = Status::NotAsked;
        assert!(ok(&host.answer(Request::ResetPermission { pane: String::from(Pane::FullDiskAccess.name()) })));
        assert_eq!(*held(&host.fake.resets), [Pane::FullDiskAccess]);
    }

    #[test]
    fn a_permission_that_reads_granted_is_not_reset() {
        let host = Host::new(&chosen_folders(), HOME);
        {
            let mut now = held(&host.fake.permissions);
            now.accessibility = Status::Granted;
            now.screen_recording = Status::Granted;
            now.full_disk_access = Status::Granted;
        }
        for pane in [Pane::Accessibility, Pane::ScreenRecording, Pane::FullDiskAccess] {
            assert_eq!(code(&host.answer(Request::ResetPermission { pane: String::from(pane.name()) })), "invalid", "{pane:?} works, so it stays");
        }
        assert!(held(&host.fake.resets).is_empty(), "nothing was asked of the system");
        // Only the one that reads no is let through.
        held(&host.fake.permissions).full_disk_access = Status::NotGranted;
        assert!(ok(&host.answer(Request::ResetPermission { pane: String::from(Pane::FullDiskAccess.name()) })));
        assert_eq!(*held(&host.fake.resets), [Pane::FullDiskAccess]);
    }

    #[test]
    fn activity_reads_newest_first_with_folders_in_tilde_form() {
        let host = Host::new(&chosen_folders(), HOME);
        let mut log = ActivityLog::open(host.dir.path()).expect("the log");
        for (call, op, target, args) in [("c1", "status", "", json!({})), ("c2", "files_read", "/Users/ana/Sylo", json!({"path": "~/Sylo/plan.txt"}))] {
            let record = Record { call_id: call, work: "w1", target, op: ops::find(op), args: &args, app: "", outcome: Outcome::Allowed, code: None, ms: 3 };
            log.append(&record, 1_000_000_000).expect("an entry");
        }
        let read = host.answer(Request::Activity { before: None, limit: 100 });
        let entries = read["entries"].as_array().expect("entries");
        assert_eq!(entries.len(), 2);
        assert_eq!(entries[0]["op"], json!("files_read"));
        assert_eq!(entries[0]["target"], json!("~/Sylo"));
        assert_eq!(entries[0]["label"], json!("Read plan.txt"));
        assert!(!read.to_string().contains(HOME));
        assert_eq!(host.answer(Request::Activity { before: Some(2), limit: 1 })["entries"][0]["op"], json!("status"));
        for limit in [0, 101] {
            assert_eq!(code(&host.answer(Request::Activity { before: None, limit })), "invalid");
        }
    }

    #[test]
    fn reset_settings_say_so_until_a_change() {
        let dir = TempDir::new("reset");
        fs::write(dir.path().join(POLICY_FILE), "{\"version\": 9}").expect("a file");
        let native: Arc<dyn Native> = Arc::new(Fake::default());
        let hands = Hands::open(native, dir.path(), Some(String::from(HOME)));
        assert_eq!(hands.settings(), Policy::nothing_chosen());
        assert_eq!(hands.answer(Request::State)["reset"], json!(true));
        assert!(ok(&hands.answer(Request::Pause { paused: true })));
        assert_eq!(hands.answer(Request::State)["reset"], json!(false));
    }

    #[cfg(unix)]
    #[test]
    fn state_names_the_extension_folder_once_the_app_has_made_it() {
        use crate::hands::extension_folder;

        let dir = TempDir::new("state-extension");
        let hands_dir = dir.path().join("Library/data/hands");
        fs::create_dir_all(&hands_dir).expect("the host's folder");
        let home = dir.path().to_str().expect("text").to_owned();
        let native: Arc<dyn Native> = Arc::new(Fake::default());
        let hands = Hands::open(native, &hands_dir, Some(home));
        assert_eq!(hands.answer(Request::State)["extensionFolder"], Value::Null, "no folder before the app made one");
        let bundled = dir.path().join("Resources");
        fs::create_dir_all(&bundled).expect("the bundle");
        fs::write(bundled.join("manifest.json"), json!({"name": "Sylo", "version": "0.1.2"}).to_string()).expect("manifest");
        fs::write(bundled.join("build.json"), json!({"id": "0123456789abcdef"}).to_string()).expect("build");
        let managed = dir.path().join("Library/data").join(extension_folder::FOLDER);
        extension_folder::keep(&bundled, &managed, None).expect("kept");
        assert_eq!(hands.answer(Request::State)["extensionFolder"], json!("~/Library/data/chrome-extension"));
    }

    #[test]
    fn confirmations_name_what_loosens() {
        let names: HashMap<String, String> = HashMap::new();
        let before = chosen_folders();
        let mut after = before.clone();
        after.folders[1].change = Verdict::Allow;
        after.folders[1].see = Verdict::Allow;
        after.folders[1].delete = Verdict::Ask;
        after.folders.push(FolderSetting::added("/Volumes/Archive/Photos"));
        let words = describe(&before, &after, &names, Some(HOME)).expect("words");
        assert_eq!(words.title, "Let your Sylo do more on this Mac?");
        assert_eq!(words.lines, [DOCUMENTS_WORDS, "Use files in /Volumes/Archive/Photos: read them, change them and move them to the Trash.",]);
        assert_eq!(describe(&before, &before, &names, Some(HOME)), None, "nothing loosens, nothing to confirm");
        let mut deny = before.clone();
        deny.folders[1].delete = Verdict::Deny;
        let mut ask = deny.clone();
        ask.folders[1].delete = Verdict::Ask;
        assert_eq!(
            describe(&deny, &ask, &names, Some(HOME)).map(|words| words.lines),
            Some(vec![String::from("Move files in ~/Documents to the Trash, asking you each time.")])
        );
        let resumed = describe(&Policy { paused: true, ..before.clone() }, &before, &names, Some(HOME)).expect("words");
        assert_eq!((resumed.title.as_str(), resumed.lines.len()), ("Resume your Sylo on this Mac?", 1));
    }

    #[test]
    fn folders_shown_in_tilde_form() {
        assert_eq!(tilde("/Users/ana", Some(HOME)), "~");
        assert_eq!(tilde("/Users/ana/Sylo", Some(HOME)), "~/Sylo");
        assert_eq!(tilde("/Users/anabel/Sylo", Some(HOME)), "/Users/anabel/Sylo", "another person's folder isn't under ~");
        assert_eq!(tilde("/Volumes/Archive", Some(HOME)), "/Volumes/Archive");
        assert_eq!(tilde("/Users/ana/Sylo", None), "/Users/ana/Sylo");
    }

    const EDGE: &str = "wss://edge.staging.sylo.im/connect";
    const WELCOME: &str = r#"{"v":1,"type":"welcome","minor":1,"latestSeq":0}"#;
    /// An edge of client protocol 1.84, which reads which computer a host runs on (rule 825).
    const WELCOME_84: &str = r#"{"v":1,"type":"welcome","minor":84,"latestSeq":0,"serverMinor":84}"#;

    /// What the host's own connection asked of the system, one line each, in order.
    #[derive(Default)]
    struct Wire {
        did: Mutex<Vec<String>>,
        randoms: AtomicU64,
    }

    impl System for Wire {
        fn open(&self, attempt: u64, token: &str, _: &Driver) {
            held(&self.did).push(format!("open {attempt} {token}"));
        }

        fn send(&self, attempt: u64, text: &str) {
            held(&self.did).push(format!("send {attempt} {text}"));
        }

        fn close(&self, attempt: u64, code: u16) {
            held(&self.did).push(format!("close {attempt} {code}"));
        }

        fn locked(&self) -> bool {
            false
        }

        fn name(&self) -> String {
            String::from("Studio Mac")
        }

        // Other bytes each time it is asked, as the system's are.
        fn random(&self, bytes: &mut [u8]) -> bool {
            let asked = self.randoms.fetch_add(1, Ordering::SeqCst).to_le_bytes()[0];
            for (at, byte) in bytes.iter_mut().enumerate() {
                *byte = asked.wrapping_mul(31).wrapping_add(at.to_le_bytes()[0]);
            }
            true
        }

        fn working(&self, working: bool) {
            held(&self.did).push(format!("working {working}"));
        }

        fn linked(&self, linked: bool) {
            held(&self.did).push(format!("linked {linked}"));
        }
    }

    impl Wire {
        fn did(&self, what: &str) -> bool {
            held(&self.did).iter().any(|did| did.starts_with(what))
        }

        /// The frames of `kind` the host sent on the socket of `attempt`.
        fn sent(&self, attempt: u64, kind: &str) -> Vec<Value> {
            let from = format!("send {attempt} ");
            let frames = held(&self.did).iter().filter_map(|did| serde_json::from_str::<Value>(did.strip_prefix(&from)?).ok()).collect::<Vec<_>>();
            frames.into_iter().filter(|frame| frame["type"] == kind).collect()
        }
    }

    fn until(what: &str, mut holds: impl FnMut() -> bool) {
        let started = std::time::Instant::now();
        while !holds() {
            assert!(started.elapsed() < Duration::from_secs(10), "waited too long for {what}");
            thread::sleep(Duration::from_millis(5));
        }
    }

    impl Host {
        /// A host with its own connection, as a build made for staging's edge has, through a stand-in for the system.
        fn connected() -> (Self, Arc<Wire>, Driver) {
            let host = Self::new(&chosen_folders(), HOME);
            let wire = Arc::new(Wire::default());
            let system: Arc<dyn System> = wire.clone();
            let driver = host.hands.connect(&edge::parse(EDGE).expect("an edge"), system).expect("a connection");
            (host, wire, driver)
        }

        /// A token of account `acct`, as staging's backend would issue it now.
        fn token_text(&self, acct: u8) -> String {
            let now = self.fake.now.load(Ordering::SeqCst);
            with(&[("acct", json!(account(acct))), ("iat", json!(now - 1000)), ("exp", json!(now + 600_000))])
        }

        fn token(&self, acct: u8) -> Value {
            self.answer(Request::Token { token: Offered::new(self.token_text(acct)), device: Some(device_of(acct)) })
        }

        fn linked(&self) -> Value {
            self.answer(Request::State)["linked"].clone()
        }

        /// Links to account 1, and takes the socket to its host_hello.
        fn link_and_open(&self, wire: &Wire, driver: &Driver, attempt: u64) -> Value {
            self.link_and_open_to(wire, driver, attempt, WELCOME)
        }

        /// The same, to an edge whose welcome is `welcome`.
        fn link_and_open_to(&self, wire: &Wire, driver: &Driver, attempt: u64, welcome: &str) -> Value {
            assert!(ok(&self.token(1)));
            until("the socket opens", || wire.did(&format!("open {attempt} ")));
            driver.send(Event::Opened { attempt });
            driver.send(Event::Text { attempt, text: String::from(welcome) });
            until("its host_hello", || !wire.sent(attempt, "host_hello").is_empty());
            wire.sent(attempt, "host_hello").remove(0)
        }
    }

    // A PC's host links to the account its own device belongs to as a Mac's does, says it is `windows` with its own ops and none of a Mac's apps,
    // and its link brings the Sylo folder, which the PC makes its own way in its user folder and the settings keep. A PC linked before its folder
    // was made at the link gets it at its next start, once; one where something is in the way keeps none.
    #[test]
    fn a_pc_links_says_windows_lists_its_own_ops_and_brings_the_sylo_folder() {
        const PC_HOME: &str = "/C:/Users/ana";
        let sylo = FolderSetting::sylo_folder("/C:/Users/ana/Sylo");
        let host = Host::new_on(Platform::Windows, &Policy::nothing_chosen(), PC_HOME);
        *held(&host.fake.sylo_folder) = Some(String::from("/C:/Users/ana/Sylo"));
        let wire = Arc::new(Wire::default());
        let system: Arc<dyn System> = wire.clone();
        let driver = host.hands.connect(&edge::parse(EDGE).expect("an edge"), system).expect("a connection");
        let host_hello = host.link_and_open(&wire, &driver, 1);
        let ops = json!([
            "status",
            "look",
            "click",
            "type",
            "key",
            "scroll",
            "open",
            "menu",
            "app_launch",
            "files_list",
            "files_find",
            "files_read",
            "files_read_bytes",
            "files_write",
            "files_move",
            "files_folder",
            "files_trash",
            "obsidian_vaults",
            "obsidian_search",
            "obsidian_read",
            "obsidian_write"
        ]);
        assert_eq!((&host_hello["platform"], &host_hello["ops"]), (&json!("windows"), &ops), "{host_hello}");
        assert!(host.answer(Request::State).get("noHands").is_none(), "nothing keeps its hands off");
        assert_eq!(wire.sent(1, "hello").remove(0)["caps"], json!(["windows_host"]));
        assert_eq!(host.linked(), json!(true));
        assert_eq!(host.hands.settings().folders, std::slice::from_ref(&sylo));
        assert_eq!(*held(&host.fake.sylo_asked), [PC_HOME], "made by the PC, in its user folder");
        assert!(held(&host.fake.sylo_unmade).is_empty(), "kept, so nothing is taken away");
        assert!(host.dir.path().join(super::SYLO_FOLDER_FILE).exists());
        // Linked before the folder was made at the link: its next start makes it, and the one after doesn't try again.
        let restart = |settings: &Policy| {
            let mut file = settings.to_json();
            file["version"] = json!(store::VERSION);
            fs::write(host.dir.path().join(POLICY_FILE), file.to_string()).expect("the settings");
            let native: Arc<dyn Native> = host.fake.clone();
            let again = Arc::new(Hands::open_on(Platform::Windows, native, host.dir.path(), Some(String::from(PC_HOME))));
            let system: Arc<dyn System> = Arc::new(Wire::default());
            again.connect(&edge::parse(EDGE).expect("an edge"), system).expect("a connection");
            again
        };
        fs::remove_file(host.dir.path().join(super::SYLO_FOLDER_FILE)).expect("the marker");
        let again = restart(&Policy::nothing_chosen());
        assert_eq!((again.answer(Request::State)["linked"].clone(), again.settings().folders), (json!(true), vec![sylo.clone()]));
        assert_eq!(held(&host.fake.sylo_asked).len(), 2);
        assert_eq!(restart(&Policy::nothing_chosen()).settings(), Policy::nothing_chosen(), "tried once");
        assert_eq!(held(&host.fake.sylo_asked).len(), 2);
        // Where the PC makes none (something is in the way), nothing is kept, and it is not tried again.
        *held(&host.fake.sylo_folder) = None;
        fs::remove_file(host.dir.path().join(super::SYLO_FOLDER_FILE)).expect("the marker");
        assert_eq!(restart(&Policy::nothing_chosen()).settings(), Policy::nothing_chosen());
        assert!(host.dir.path().join(super::SYLO_FOLDER_FILE).exists());
        // A Mac's link makes its folder its own way, and never asks the system to.
        let (mac, wire, driver) = Host::connected();
        mac.link_and_open(&wire, &driver, 1);
        assert!(mac.dir.path().join(super::SYLO_FOLDER_FILE).exists());
        assert!(held(&mac.fake.sylo_asked).is_empty());
    }

    // While Sylo itself runs elevated a PC still links and says how it stands, lists no op at all, and the page is told why. Its link brings no
    // Sylo folder and uses up no try at one: the next start that isn't elevated makes it.
    #[test]
    fn a_pc_whose_hands_may_not_run_lists_no_op_and_the_page_says_why() {
        const PC_HOME: &str = "/C:/Users/ana";
        let host = Host::new_on(Platform::Windows, &Policy::nothing_chosen(), PC_HOME);
        *held(&host.fake.no_hands) = Some("host_elevated");
        *held(&host.fake.sylo_folder) = Some(String::from("/C:/Users/ana/Sylo"));
        let wire = Arc::new(Wire::default());
        let system: Arc<dyn System> = wire.clone();
        let driver = host.hands.connect(&edge::parse(EDGE).expect("an edge"), system).expect("a connection");
        let host_hello = host.link_and_open(&wire, &driver, 1);
        assert_eq!((&host_hello["platform"], &host_hello["ops"]), (&json!("windows"), &json!([])), "{host_hello}");
        let state = host.answer(Request::State);
        assert_eq!((&state["linked"], &state["noHands"]), (&json!(true), &json!("host_elevated")));
        let restart = || {
            let native: Arc<dyn Native> = host.fake.clone();
            let again = Arc::new(Hands::open_on(Platform::Windows, native, host.dir.path(), Some(String::from(PC_HOME))));
            let system: Arc<dyn System> = Arc::new(Wire::default());
            again.connect(&edge::parse(EDGE).expect("an edge"), system).expect("a connection");
            again
        };
        assert_eq!(restart().settings(), Policy::nothing_chosen(), "nor at an elevated start");
        assert!(held(&host.fake.sylo_asked).is_empty() && !host.dir.path().join(super::SYLO_FOLDER_FILE).exists());
        *held(&host.fake.no_hands) = None;
        assert_eq!(restart().settings().folders, [FolderSetting::sylo_folder("/C:/Users/ana/Sylo")]);
        assert_eq!(*held(&host.fake.sylo_asked), [PC_HOME]);
    }

    // From now on the host's settings can't be written: a folder stands where their file goes.
    fn settings_unwritable(host: &Host) {
        fs::remove_file(host.dir.path().join(POLICY_FILE)).expect("the settings");
        fs::create_dir_all(host.dir.path().join(POLICY_FILE).join("in the way")).expect("a folder in their place");
    }

    // A Sylo folder the PC made at the link that its settings then couldn't keep is taken away again the PC's own way, as no call of the standard
    // library reads a PC's canonical text. A Mac's link never asks the PC to.
    #[test]
    fn a_sylo_folder_a_pc_made_but_could_not_keep_is_taken_away_its_own_way() {
        const PC_HOME: &str = "/C:/Users/ana";
        let host = Host::new_on(Platform::Windows, &Policy::nothing_chosen(), PC_HOME);
        *held(&host.fake.sylo_folder) = Some(String::from("/C:/Users/ana/Sylo"));
        settings_unwritable(&host);
        let wire = Arc::new(Wire::default());
        let system: Arc<dyn System> = wire.clone();
        let driver = host.hands.connect(&edge::parse(EDGE).expect("an edge"), system).expect("a connection");
        host.link_and_open(&wire, &driver, 1);
        assert_eq!((host.linked(), host.hands.settings()), (json!(true), Policy::nothing_chosen()), "linked, with nothing kept");
        assert_eq!(*held(&host.fake.sylo_asked), [PC_HOME]);
        assert_eq!(*held(&host.fake.sylo_unmade), ["/C:/Users/ana/Sylo"], "the folder it made, taken away");
        let (mac, wire, driver) = Host::connected();
        settings_unwritable(&mac);
        mac.link_and_open(&wire, &driver, 1);
        assert!(held(&mac.fake.sylo_unmade).is_empty() && held(&mac.fake.sylo_asked).is_empty());
    }

    // A Mac takes away the Sylo folder its link made but couldn't keep through the standard library, and never asks the PC's way.
    #[cfg(unix)]
    #[test]
    fn a_sylo_folder_a_mac_made_but_could_not_keep_is_removed() {
        let home = TempDir::new("link-sylo-unkept");
        let host = Host::new(&Policy::nothing_chosen(), &home.canonical());
        settings_unwritable(&host);
        let wire = Arc::new(Wire::default());
        let system: Arc<dyn System> = wire.clone();
        host.hands.connect(&edge::parse(EDGE).expect("an edge"), system).expect("a connection");
        assert!(ok(&host.token(1)));
        assert_eq!((host.linked(), host.hands.settings()), (json!(true), Policy::nothing_chosen()));
        assert!(!home.path().join("Sylo").exists(), "made, then taken away");
        assert!(held(&host.fake.sylo_unmade).is_empty() && held(&host.fake.sylo_asked).is_empty());
    }

    // Keep Sylo on a PC reads `~/Sylo` through the PC's own walk. What it gives is kept on the person's yes, made first by the PC where nothing is
    // there, and `~/Sylo` must still lead there after the yes; one kept out, or something else there, is refused with nothing changed and nobody
    // asked. A Mac never asks the PC's walk.
    #[test]
    fn keep_sylo_on_a_pc_reads_the_sylo_folder_its_own_way() {
        const PC_HOME: &str = "/C:/Users/ana";
        const SYLO: &str = "/C:/Users/ana/Sylo";
        let keep = json!([{"kind": "keepSyloFolder"}]);
        let pc = || Host::new_on(Platform::Windows, &Policy::nothing_chosen(), PC_HOME);
        for (found, refused) in [(Refusal::Protected, "protected"), (Refusal::Unavailable, "unavailable")] {
            let host = pc();
            *held(&host.fake.sylo_found) = Some(Err(found));
            assert_eq!(code(&host.set(keep.clone())), refused);
            assert_eq!((host.hands.settings(), host.shown()), (Policy::nothing_chosen(), 0), "nothing changed and nobody asked");
            assert!(held(&host.fake.sylo_asked).is_empty(), "nothing made");
        }
        // A folder there already is kept as the walk names it, and one not there yet is made first.
        for made in [None, Some(String::from(SYLO))] {
            let host = pc();
            *held(&host.fake.sylo_found) = Some(Ok(String::from(SYLO)));
            *held(&host.fake.sylo_folder) = made;
            host.reply(Reply::Yes);
            assert!(ok(&host.set(keep.clone())));
            assert_eq!(host.hands.settings().folders, [FolderSetting::sylo_folder(SYLO)]);
            assert_eq!(host.answer(Request::State)["folders"][0]["folder"], json!("~/Sylo"));
            assert_eq!(*held(&host.fake.sylo_asked), [PC_HOME]);
            assert!(held(&host.fake.sylo_unmade).is_empty());
            assert!(ok(&host.set(keep.clone())), "kept again, nothing loosens");
            assert_eq!(host.shown(), 1);
        }
        // `~/Sylo` led to another folder when the person was asked, and was gone by their yes: the folder made in its place is taken away again.
        let host = pc();
        *held(&host.fake.sylo_found) = Some(Ok(String::from("/C:/Users/ana/Notes")));
        *held(&host.fake.sylo_folder) = Some(String::from(SYLO));
        let (shown, wait_shown) = mpsc::channel();
        let (answer, give_answer) = mpsc::channel();
        host.reply(Reply::Hold { shown, answer: give_answer });
        let hands = Arc::clone(&host.hands);
        let asked = thread::spawn(move || hands.answer(Request::SetPolicy { changes: json!([{"kind": "keepSyloFolder"}]) }));
        wait_shown.recv().expect("the confirmation shows");
        assert_eq!(held(&host.fake.shown)[0].lines, ["Make and change files in ~/Notes without asking, and ask before moving one to the Trash."]);
        *held(&host.fake.sylo_found) = Some(Ok(String::from(SYLO)));
        answer.send(true).expect("the person says yes");
        assert_eq!(code(&asked.join().expect("the request ends")), "changed");
        assert_eq!((host.hands.settings(), held(&host.fake.sylo_unmade).clone()), (Policy::nothing_chosen(), vec![String::from(SYLO)]));
        // A Mac reads its own `~/Sylo`.
        let mac = Host::new(&Policy::nothing_chosen(), HOME);
        let _ = mac.set(keep);
        assert_eq!(mac.fake.sylo_walks.load(Ordering::SeqCst), 0);
    }

    #[test]
    fn a_build_with_no_edge_links_to_nothing() {
        let host = Host::new(&chosen_folders(), HOME);
        let token = Request::Token { token: Offered::new(host.token_text(1)), device: None };
        for request in [token, Request::Unlink] {
            assert_eq!(host.answer(request), json!({"supported": true, "ok": false, "code": "unsupported"}));
        }
        let state = host.answer(Request::State);
        assert_eq!((&state["linked"], &state["connection"], &state["wantsToken"]), (&json!(false), &json!("off"), &json!(false)));
        assert_eq!(host.shown(), 0, "and asks nothing");
        // A link kept by an earlier build isn't one for this build either.
        let (link, _) = crate::hands::link::tests::linked(1);
        kept::write(&host.dir.path().join(LINK_FILE), "staging", &link).expect("a kept link");
        let native: Arc<dyn Native> = host.fake.clone();
        let again = Hands::open(native, host.dir.path(), Some(String::from(HOME)));
        assert_eq!(again.answer(Request::State)["linked"], json!(false));
    }

    // A link also makes the Sylo folder (nothing else does, and the home folder takes no new file), and keeps it as a Sylo folder; a link
    // that is refused, or made already, leaves the folder alone.
    #[cfg(unix)]
    #[test]
    fn a_link_makes_and_keeps_the_sylo_folder() {
        use std::os::unix::fs::PermissionsExt;
        let home = TempDir::new("link-sylo-home");
        let canonical = home.canonical();
        let host = Host::new(&Policy::nothing_chosen(), &canonical);
        let wire = Arc::new(Wire::default());
        let system: Arc<dyn System> = wire.clone();
        host.hands.connect(&edge::parse(EDGE).expect("an edge"), system).expect("a connection");
        // A token for another account makes no link and no folder.
        assert_eq!(code(&host.answer(Request::Token { token: Offered::new(host.token_text(2)), device: Some(device_of(1)) })), "invalid");
        assert!(!home.path().join("Sylo").exists(), "no link, no folder");
        assert_eq!(host.hands.settings().folders, []);
        assert!(ok(&host.token(1)));
        assert_eq!(host.hands.settings().folders, [FolderSetting::sylo_folder(&format!("{canonical}/Sylo"))]);
        let mode = fs::metadata(home.path().join("Sylo")).expect("the Sylo folder").permissions().mode();
        assert_eq!(mode & 0o777, 0o700, "the person's alone");
        // Later tokens ask nothing and change nothing.
        let shown = host.shown();
        assert!(ok(&host.token(1)));
        assert_eq!((host.shown(), host.hands.settings().folders.len()), (shown, 1));
    }

    // A host linked before the Sylo folder was made at the link: linked, with no folder and none kept, as it is found at its start.
    #[cfg(unix)]
    fn linked_before_the_folder_was_made(name: &str) -> (TempDir, String, Host) {
        let home = TempDir::new(name);
        let canonical = home.canonical();
        let host = Host::new(&Policy::nothing_chosen(), &canonical);
        let wire = Arc::new(Wire::default());
        let system: Arc<dyn System> = wire.clone();
        host.hands.connect(&edge::parse(EDGE).expect("an edge"), system).expect("a connection");
        assert!(ok(&host.token(1)));
        fs::remove_dir(home.path().join("Sylo")).expect("remove the folder");
        fs::remove_file(host.dir.path().join(super::SYLO_FOLDER_FILE)).expect("remove the marker");
        host.write_settings(&Policy::nothing_chosen());
        (home, canonical, host)
    }

    #[cfg(unix)]
    impl Host {
        fn write_settings(&self, settings: &Policy) {
            let mut file = settings.to_json();
            file["version"] = json!(store::VERSION);
            fs::write(self.dir.path().join(POLICY_FILE), file.to_string()).expect("the settings");
        }

        // The app started again over the same folder, with `home`: what its start does is what is looked at.
        fn restart(&self, home: &str) -> Arc<Hands> {
            let native: Arc<dyn Native> = self.fake.clone();
            let again = Arc::new(Hands::open(native, self.dir.path(), Some(String::from(home))));
            let system: Arc<dyn System> = Arc::new(Wire::default());
            again.connect(&edge::parse(EDGE).expect("an edge"), system).expect("a connection");
            again
        }
    }

    // A host linked before the Sylo folder was made at the link starts with none: its start makes ~/Sylo (private) and keeps it, once, and
    // changes nothing else, and not the notice that the settings were reset; a folder the person removes later stays removed.
    #[cfg(unix)]
    #[test]
    fn a_linked_host_with_no_sylo_folder_gets_one_at_start() {
        use std::os::unix::fs::PermissionsExt;
        let (home, canonical, host) = linked_before_the_folder_was_made("migrate-sylo-home");
        // Settings that couldn't be read were reset: the folder is added and the page is still told.
        fs::write(host.dir.path().join(POLICY_FILE), "not settings").expect("a broken file");
        let shown = host.shown();
        let again = host.restart(&canonical);
        assert_eq!(again.answer(Request::State)["linked"], json!(true));
        assert_eq!(again.answer(Request::State)["reset"], json!(true), "the reset notice stays");
        let kept = Policy { remote: false, paused: false, folders: vec![FolderSetting::sylo_folder(&format!("{canonical}/Sylo"))] };
        assert_eq!(again.settings(), kept);
        assert_eq!(fs::metadata(home.path().join("Sylo")).expect("the Sylo folder").permissions().mode() & 0o777, 0o700, "the person's alone");
        assert_eq!(host.shown(), shown, "no question was asked");
        assert_eq!(host.on_disk(), kept, "kept on disk");
        // Removed by the person later: the next start leaves it removed.
        fs::remove_dir(home.path().join("Sylo")).expect("remove the folder");
        host.write_settings(&Policy::nothing_chosen());
        assert_eq!(host.restart(&canonical).settings(), Policy::nothing_chosen());
        assert!(!home.path().join("Sylo").exists());
    }

    // Nothing is made when the host is not linked, when a Sylo folder is kept already, when the start was tried before, or when the home
    // folder is not one the system resolves; and a `~/Sylo` that is there is never taken over, whatever it is.
    #[cfg(unix)]
    #[test]
    fn the_start_of_a_host_makes_the_sylo_folder_only_where_nothing_is_in_the_way() {
        use std::os::unix::fs::{PermissionsExt, symlink};
        // not linked
        let home = TempDir::new("migrate-unlinked");
        let canonical = home.canonical();
        let host = Host::new(&Policy::nothing_chosen(), &canonical);
        let again = host.restart(&canonical);
        assert_eq!((again.settings(), home.path().join("Sylo").exists()), (Policy::nothing_chosen(), false));
        assert!(!host.dir.path().join(super::SYLO_FOLDER_FILE).exists(), "no marker");
        // a Sylo folder kept already, elsewhere
        let (home, canonical, host) = linked_before_the_folder_was_made("migrate-kept-elsewhere");
        let elsewhere = Policy { remote: false, paused: false, folders: vec![FolderSetting::sylo_folder(&format!("{canonical}/Elsewhere"))] };
        host.write_settings(&elsewhere);
        assert_eq!(host.restart(&canonical).settings(), elsewhere);
        assert!(!home.path().join("Sylo").exists());
        // tried before
        let (home, canonical, host) = linked_before_the_folder_was_made("migrate-tried");
        fs::write(host.dir.path().join(super::SYLO_FOLDER_FILE), b"").expect("the marker");
        assert_eq!(host.restart(&canonical).settings(), Policy::nothing_chosen());
        assert!(!home.path().join("Sylo").exists());
        // a home folder the system doesn't resolve
        let (home, _canonical, host) = linked_before_the_folder_was_made("migrate-no-home");
        assert_eq!(host.restart("/Users/nobody-qa").settings(), Policy::nothing_chosen());
        assert!(!home.path().join("Sylo").exists());
        // a link at ~/Sylo, to the home folder: nothing is kept, and the link stays
        let (home, canonical, host) = linked_before_the_folder_was_made("migrate-link");
        symlink(&canonical, home.path().join("Sylo")).expect("a link");
        assert_eq!(host.restart(&canonical).settings(), Policy::nothing_chosen());
        assert!(fs::symlink_metadata(home.path().join("Sylo")).expect("the link").file_type().is_symlink());
        // a folder the person made: not taken over, and its mode is theirs
        let (home, canonical, host) = linked_before_the_folder_was_made("migrate-theirs");
        fs::create_dir(home.path().join("Sylo")).expect("their folder");
        fs::set_permissions(home.path().join("Sylo"), fs::Permissions::from_mode(0o755)).expect("their mode");
        assert_eq!(host.restart(&canonical).settings(), Policy::nothing_chosen());
        assert_eq!(fs::metadata(home.path().join("Sylo")).expect("their folder").permissions().mode() & 0o777, 0o755);
    }

    // A link keeps a `~/Sylo` it makes and no other: not through a link to somewhere else, and not a folder the person made.
    #[cfg(unix)]
    #[test]
    fn the_yes_to_the_link_keeps_only_a_sylo_folder_it_made() {
        use std::os::unix::fs::{PermissionsExt, symlink};
        for case in ["link", "theirs"] {
            let home = TempDir::new("link-keeps-own");
            let canonical = home.canonical();
            let host = Host::new(&Policy::nothing_chosen(), &canonical);
            let wire = Arc::new(Wire::default());
            let system: Arc<dyn System> = wire.clone();
            host.hands.connect(&edge::parse(EDGE).expect("an edge"), system).expect("a connection");
            if case == "link" {
                symlink(&canonical, home.path().join("Sylo")).expect("a link to the home folder");
            } else {
                fs::create_dir(home.path().join("Sylo")).expect("their folder");
                fs::set_permissions(home.path().join("Sylo"), fs::Permissions::from_mode(0o755)).expect("their mode");
            }
            assert!(ok(&host.token(1)), "the link itself is made");
            assert_eq!(host.hands.settings(), Policy::nothing_chosen(), "{case}: nothing is kept");
            assert_eq!(host.linked(), json!(true));
            if case == "theirs" {
                assert_eq!(fs::metadata(home.path().join("Sylo")).expect("their folder").permissions().mode() & 0o777, 0o755);
            }
        }
    }

    // A Mac signed in to an account links to it with no question, and to no other. The account the token names is held up against the one the
    // host's signer reads from this Mac's own device, never against anything the page says; nothing is shown at any point.
    #[test]
    fn a_mac_links_to_its_own_account_with_no_question() {
        let (host, wire, _driver) = Host::connected();
        let state = host.answer(Request::State);
        assert_eq!((&state["linked"], &state["connection"], &state["wantsToken"]), (&json!(false), &json!("off"), &json!(false)));
        let mine = host.token_text(1);
        let asks =
            |token: &str, device: Option<NamedDevice>| String::from(code(&host.answer(Request::Token { token: Offered::new(String::from(token)), device })));
        // Refused outright, with no sheet: a token of another account than this Mac's own device belongs to, however the page names the
        // device; a page with no device or no chain; a chain that doesn't read; a device this Mac has no vault for.
        assert_eq!(asks(&host.token_text(2), Some(device_of(1))), "invalid", "another account's token");
        assert_eq!(asks(&mine, Some(device_of(2))), "invalid", "a device of another account");
        assert_eq!(asks(&mine, None), "unavailable", "no device named");
        let no_chain = NamedDevice { heads: Vec::new(), ..device_of(1) };
        assert_eq!(asks(&mine, Some(no_chain)), "invalid", "no chain named");
        let junk = NamedDevice { heads: vec![String::from("not base64 !")], ..device_of(1) };
        assert_eq!(asks(&mine, Some(junk)), "invalid", "a chain that doesn't read");
        let long = NamedDevice { heads: vec![crate::hands::b64u::encode(&[1]); MAX_CHAIN + 1], ..device_of(1) };
        assert_eq!(asks(&mine, Some(long)), "invalid", "a chain too long to be an account's");
        let elsewhere = NamedDevice { tag: String::from("OtherTag"), ..device_of(1) };
        assert_eq!(asks(&mine, Some(elsewhere)), "invalid", "a device this Mac has no vault for");
        assert_eq!(host.linked(), json!(false));
        assert!(!host.dir.path().join(LINK_FILE).exists());
        assert_eq!(*held(&wire.did), Vec::<String>::new(), "nothing connected");
        assert_eq!(host.shown(), 0, "and nothing was asked");
        // Its own account's token links it at once.
        let token = mine.clone();
        assert!(ok(&host.answer(Request::Token { token: Offered::new(token.clone()), device: Some(device_of(1)) })));
        assert_eq!(host.shown(), 0, "linked with no question");
        assert_eq!(host.linked(), json!(true));
        assert_eq!(kept::read(&host.dir.path().join(LINK_FILE), "staging").1, Found::Linked, "kept, so a restart finds it");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(host.dir.path().join(LINK_FILE)).expect("the file").permissions().mode();
            assert_eq!(mode & 0o777, 0o600, "the person's alone");
        }
        until("the socket opens with the token", || wire.did(&format!("open 1 {token}")));
        assert_eq!(host.hands.settings(), chosen_folders(), "linking chooses nothing and loosens nothing");
        assert!(!fs::read_to_string(host.dir.path().join(POLICY_FILE)).expect("the settings").contains(&account(1)), "the pin isn't in the settings");
        // Once linked, every later token of that account is taken, and another account's is not.
        assert!(ok(&host.token(1)));
        assert_eq!(asks(&host.token_text(2), Some(device_of(2))), "invalid", "the pin stays where it is");
        assert_eq!(host.shown(), 0);
        // And after a restart the device is still linked, asks nothing, and connects once the page hands it a token.
        let native: Arc<dyn Native> = host.fake.clone();
        let again = Arc::new(Hands::open(native, host.dir.path(), Some(String::from(HOME))));
        let wire_again = Arc::new(Wire::default());
        let system: Arc<dyn System> = wire_again.clone();
        again.connect(&edge::parse(EDGE).expect("an edge"), system).expect("a connection");
        until("it asks the page for a token", || again.answer(Request::State)["wantsToken"] == json!(true));
        let state = again.answer(Request::State);
        assert_eq!((&state["linked"], &state["connection"]), (&json!(true), &json!("offline")));
        assert!(ok(&again.answer(Request::Token { token: Offered::new(host.token_text(1)), device: Some(device_of(1)) })));
        until("it connects", || wire_again.did("open 1 "));
        assert_eq!(host.shown(), 0, "no sheet, ever");
        // A build for another environment finds no link in that file: its tokens are another Sylo's, and it links to one only as its own.
        let native: Arc<dyn Native> = host.fake.clone();
        let local = Arc::new(Hands::open(native, host.dir.path(), Some(String::from(HOME))));
        let system: Arc<dyn System> = Arc::new(Wire::default());
        local.connect(&edge::parse("ws://127.0.0.1:8787/connect").expect("an edge"), system).expect("a connection");
        assert_eq!(local.answer(Request::State)["linked"], json!(false));
    }

    // A yes that an unlink overtook must not link the connection after it, so what becomes of the link is told to the driver while the
    // link is held, and nowhere else. The compiler can't hold that; this reads the source for it.
    #[test]
    fn the_driver_hears_of_the_link_only_while_it_is_held() {
        let code = include_str!("commands.rs").split("#[cfg(test)]\nmod tests").next().unwrap_or_default();
        let own: Vec<&str> = code.lines().filter(|line| !line.trim_start().starts_with("//")).collect();
        let told: Vec<&str> = own
            .iter()
            .copied()
            .filter(|line| ["Event::Linked", "Event::Relinked", "Event::Token", "Event::Unlinked"].iter().any(|event| line.contains(event)))
            .collect();
        assert_eq!(told.len(), 5, "a link found at the start, a token, a first link, a relink and an unlink: {told:?}");
        for line in told {
            assert!(line.trim_start().starts_with("line.tell(&"), "{line}");
        }
        assert_eq!(own.iter().filter(|line| line.contains("driver().send(")).count(), 1, "one way to the driver, and it takes the held link");
        assert!(code.contains("fn tell(&self, _held: &MutexGuard<'_, Link>, event: Event) {\n        self.running.driver().send(event);"));
    }

    // The dev build alone names the dev extension's folder and takes the host's name, on a PC as on a Mac. Each arm of `start` compiles on
    // one system only, so this reads the source for both.
    #[test]
    fn the_dev_build_is_marked_on_a_mac_and_on_a_pc_and_nowhere_else() {
        let code = include_str!("commands.rs").split("#[cfg(test)]\nmod tests").next().unwrap_or_default();
        let marked = concat!(
            "        if handle.config().identifier == sylo_host_core::own_config::DEV_ENV_APP {\n",
            "            super::browser_manifest::mark_dev_build();\n",
            "        }\n"
        );
        let arm = |system: &str| {
            let from = code.find(&format!("    #[cfg(target_os = \"{system}\")]\n    if let Some(hands) = super::{system}::open(handle) {{")).expect("the arm");
            let rest = &code[from..];
            &rest[..rest.find("\n    }\n").expect("its end")]
        };
        for system in ["macos", "windows"] {
            assert_eq!(arm(system).matches(marked).count(), 1, "{system}");
        }
        assert_eq!(code.matches("mark_dev_build()").count(), 2, "marked under the identifier's test, and nowhere without it");
    }

    // Whatever the connection holds, the page's unlink ends it: also a link this side holds no more.
    #[test]
    fn an_unlink_ends_the_connection_whatever_it_holds() {
        let (host, wire, driver) = Host::connected();
        driver.send(Event::Linked { identity: crate::hands::link::tests::identity(1), token: None });
        until("the connection holds a link", || driver.shown().state == State::Offline);
        assert_eq!(host.linked(), json!(false));
        assert!(ok(&host.answer(Request::Unlink)));
        until("the connection lets it go", || driver.shown().state == State::NotLinked);
        until("the app may rest", || wire.did("linked false"));
        assert_eq!(host.shown(), 0, "and nothing was asked");
    }

    #[test]
    fn token_for_other_account_refused() {
        let (host, wire, driver) = Host::connected();
        let now = host.fake.now.load(Ordering::SeqCst);
        let valid = [("iat", json!(now - 1000)), ("exp", json!(now + 600_000))];
        let but = |change: (&'static str, Value)| with(&[valid[0].clone(), valid[1].clone(), change]);
        // Not linked yet: a token that isn't for this build's edge, or isn't valid now, links nothing.
        for token in [
            but(("env", json!("production"))),
            but(("env", json!("local"))),
            but(("aud", json!("backend"))),
            with(&[("iat", json!(now - 700_000)), ("exp", json!(now - 1))]),
            with(&[("iat", json!(now + 120_000)), ("exp", json!(now + 600_000))]),
            with(&[valid[0].clone(), valid[1].clone(), ("acct", Value::Null), ("slot", Value::Null)]),
            String::from("a token"),
            String::new(),
            "x".repeat(4096),
        ] {
            assert_eq!(code(&host.answer(Request::Token { token: Offered::new(token), device: None })), "invalid");
        }
        // and the answer says which claim it was, in a word the page words for the person
        let why = |token: String| host.answer(Request::Token { token: Offered::new(token), device: None })["why"].clone();
        assert_eq!(why(but(("env", json!("production")))), json!("wrong_env"));
        assert_eq!(why(with(&[("iat", json!(now - 700_000)), ("exp", json!(now - 1))])), json!("expired"));
        assert_eq!(why(String::from("a token")), json!("malformed"));
        assert_eq!(host.shown(), 0);
        assert_eq!(host.linked(), json!(false));
        // Linked to the account of this Mac's own device.
        assert!(ok(&host.token(1)));
        until("the socket opens", || wire.did("open 1 "));
        let kept_before = fs::read(host.dir.path().join(LINK_FILE)).expect("the kept link");
        // The edge turns the socket away, and the host asks the page for a fresh token.
        driver.send(Event::Failed { attempt: 1, failure: crate::hands::connection::Failure::Refused });
        until("it wants a token", || host.answer(Request::State)["wantsToken"] == json!(true));
        // Another account's token is refused, whatever device the page names with it: the pin doesn't move, the link stays, and the token
        // goes nowhere.
        let other = host.token_text(2);
        assert_eq!(code(&host.answer(Request::Token { token: Offered::new(other.clone()), device: Some(device_of(2)) })), "invalid");
        assert_eq!(host.shown(), 0, "nothing was ever asked");
        assert_eq!(host.linked(), json!(true));
        assert_eq!(fs::read(host.dir.path().join(LINK_FILE)).expect("the kept link"), kept_before);
        assert_eq!(host.answer(Request::State)["wantsToken"], json!(true), "it still waits for a token of its own account");
        // Its own account's token connects it again.
        let own = host.token_text(1);
        assert!(ok(&host.answer(Request::Token { token: Offered::new(own.clone()), device: Some(device_of(1)) })));
        until("the socket opens again", || wire.did(&format!("open 2 {own}")));
        assert!(!held(&wire.did).iter().any(|did| did.contains(&other)), "the other account's token never reached the socket");
    }

    // A page can make a vault and an account of its own, and unlink the Mac. So a Mac that worked for one account links to another only on the
    // person's yes in the host's own sheet, and to the first again with no question.
    #[test]
    fn another_account_than_the_one_this_mac_worked_for_links_only_on_the_persons_yes() {
        let (host, _wire, _driver) = Host::connected();
        assert!(ok(&host.token(1)), "the first account pins with no question");
        assert_eq!(host.shown(), 0);
        assert!(ok(&host.answer(Request::Unlink)));
        // The page (or anything with its reach) makes an account of its own and names it: refused without the person's yes.
        host.reply(Reply::No);
        assert_eq!(code(&host.token(2)), "declined");
        assert_eq!(host.shown(), 1, "the person is asked");
        assert_eq!(host.linked(), json!(false));
        assert!(!host.dir.path().join(LINK_FILE).exists());
        host.reply(Reply::Closed);
        assert_eq!(code(&host.token(2)), "closed");
        // The first account again needs nothing, and its pin is still there after the unlink.
        assert!(ok(&host.token(1)));
        assert_eq!(host.shown(), 2, "no new question for the account it worked for");
        assert!(ok(&host.answer(Request::Unlink)));
        // Their yes links the other, and it is the account this Mac works for from then on.
        host.reply(Reply::Yes);
        assert!(ok(&host.token(2)));
        assert_eq!(host.shown(), 3);
        assert_eq!(host.linked(), json!(true));
        assert!(ok(&host.answer(Request::Unlink)));
        assert!(ok(&host.token(2)), "linked again with no question");
        assert_eq!(host.shown(), 3);
        assert!(ok(&host.answer(Request::Unlink)));
        host.reply(Reply::No);
        assert_eq!(code(&host.token(1)), "declined", "the first account is the other one now");
    }

    // The record can't be the page's to take away or leave unread. A Mac linked before it existed gets it from its link; one that can't be
    // read asks; it survives a restart; an unlink while the person is asked links nothing.
    #[test]
    fn the_record_of_the_account_survives_what_the_page_can_do_and_fails_closed() {
        let (host, _wire, _driver) = Host::connected();
        let record = host.dir.path().join(ACCOUNT_FILE);
        // A Mac linked by an older build: a link, and no record. The next token for its account notes it, so an unlink then can't open the way.
        let (link, _) = crate::hands::link::tests::linked(1);
        kept::write(&host.dir.path().join(LINK_FILE), "staging", &link).expect("a kept link");
        let native: Arc<dyn Native> = host.fake.clone();
        let older = Arc::new(Hands::open(native, host.dir.path(), Some(String::from(HOME))));
        let wire = Arc::new(Wire::default());
        let system: Arc<dyn System> = wire.clone();
        older.connect(&edge::parse(EDGE).expect("an edge"), system).expect("a connection");
        assert_eq!(account::read(&record, "staging"), account::Record::Account([1; 32]), "noted at its start, from the link it already has");
        assert!(ok(&older.answer(Request::Unlink)));
        host.reply(Reply::Closed);
        let other = older.answer(Request::Token { token: Offered::new(host.token_text(2)), device: Some(device_of(2)) });
        assert_eq!(code(&other), "closed", "an account of the page's own is asked about, though the Mac was linked before the record");
        assert_eq!(host.shown(), 1);
        assert!(ok(&older.answer(Request::Token { token: Offered::new(host.token_text(1)), device: Some(device_of(1)) })), "its own account, silently");
        assert_eq!(host.shown(), 1);
        // The record survives a restart.
        let native: Arc<dyn Native> = host.fake.clone();
        let again = Arc::new(Hands::open(native, host.dir.path(), Some(String::from(HOME))));
        let system: Arc<dyn System> = Arc::new(Wire::default());
        again.connect(&edge::parse(EDGE).expect("an edge"), system).expect("a connection");
        assert!(ok(&again.answer(Request::Unlink)));
        host.reply(Reply::Closed);
        assert_eq!(code(&again.answer(Request::Token { token: Offered::new(host.token_text(2)), device: Some(device_of(2)) })), "closed");
        // A record that can't be read asks, whichever account it is for; the person's yes then replaces it.
        fs::write(&record, "not a record").expect("garbage");
        host.reply(Reply::No);
        assert_eq!(code(&again.answer(Request::Token { token: Offered::new(host.token_text(1)), device: Some(device_of(1)) })), "declined");
        host.reply(Reply::Yes);
        assert!(ok(&again.answer(Request::Token { token: Offered::new(host.token_text(1)), device: Some(device_of(1)) })));
        assert_eq!(account::read(&record, "staging"), account::Record::Account([1; 32]));
        // A link that can't be kept as a record is no link.
        assert!(ok(&again.answer(Request::Unlink)));
        fs::remove_file(&record).expect("removed");
        fs::create_dir(&record).expect("a folder where the record goes");
        host.reply(Reply::No);
        assert_eq!(code(&again.answer(Request::Token { token: Offered::new(host.token_text(1)), device: Some(device_of(1)) })), "declined", "a folder asks");
        host.reply(Reply::Yes);
        assert_eq!(code(&again.answer(Request::Token { token: Offered::new(host.token_text(1)), device: Some(device_of(1)) })), "not_saved");
        assert_eq!(again.answer(Request::State)["linked"], json!(false));
    }

    // The page unlinks when the person signs out. A sheet raised before that asks about a Sylo they are no longer signed in to.
    #[test]
    fn an_unlink_while_the_person_is_asked_about_another_account_links_nothing() {
        let (host, _wire, _driver) = Host::connected();
        assert!(ok(&host.token(1)));
        assert!(ok(&host.answer(Request::Unlink)));
        let (shown, wait_shown) = mpsc::channel();
        let (answer, give_answer) = mpsc::channel();
        host.reply(Reply::Hold { shown, answer: give_answer });
        let hands = Arc::clone(&host.hands);
        let token = host.token_text(2);
        let asked = thread::spawn(move || hands.answer(Request::Token { token: Offered::new(token), device: Some(device_of(2)) }));
        wait_shown.recv().expect("the confirmation shows");
        assert!(ok(&host.answer(Request::Unlink)));
        answer.send(true).expect("the person says yes");
        assert_eq!(code(&asked.join().expect("the request ends")), "changed");
        assert_eq!(host.linked(), json!(false));
        assert!(!host.dir.path().join(LINK_FILE).exists());
        assert_eq!(account::read(&host.dir.path().join(ACCOUNT_FILE), "staging"), account::Record::Account([1; 32]), "and the record is not moved");
    }

    #[test]
    fn unlinking_forgets_the_link_and_linking_again_is_a_new_host() {
        let (host, wire, driver) = Host::connected();
        assert!(ok(&host.answer(Request::Unlink)), "not linked: nothing to take away, and nothing asked");
        assert_eq!(*held(&wire.did), Vec::<String>::new());
        let first = host.link_and_open(&wire, &driver, 1);
        assert_eq!(host.fake.runs_opened.load(Ordering::SeqCst), 1, "a new link lets coding runs start");
        // The host lists every op it runs, whatever permission one still lacks: such a call says which, where a missing op would say nothing.
        let runs = json!([
            "status",
            "look",
            "click",
            "type",
            "key",
            "scroll",
            "open",
            "menu",
            "notes_search",
            "notes_read",
            "notes_add",
            "notes_append",
            "notes_delete",
            "calendar_list",
            "calendar_add",
            "calendar_change",
            "calendar_delete",
            "code_status",
            "code_start",
            "code_events",
            "code_stop",
            "code_run",
            "code_send",
            "code_interrupt",
            "code_ask",
            "code_answer",
            "code_command_result",
            "code_sessions",
            "code_session_read",
            "code_session_send",
            "code_session_type",
            "code_session_follow",
            "code_session_fork",
            "code_file_read",
            "code_session_picture",
            "code_exec",
            "code_search",
            "code_models",
            "code_setup",
            "code_folders",
            "code_attach",
            "code_session_attach",
            "code_attach_eight",
            "code_session_once",
            "code_session_first",
            "code_peer_allow",
            "code_folder_list",
            "code_session_resume",
            "code_session_name",
            "code_session_release",
            "code_session_runs",
            "code_session_title",
            "code_attach_window",
            "code_attach_wide",
            "code_file_find",
            "app_launch",
            "software_check",
            "software_install",
            "software_install_file",
            "files_list",
            "files_find",
            "files_read",
            "files_read_bytes",
            "files_write",
            "files_move",
            "files_folder",
            "files_trash",
            "obsidian_vaults",
            "obsidian_search",
            "obsidian_read",
            "obsidian_write",
            "mail_search",
            "mail_read",
            "mail_draft",
            "mail_send",
            "messages_chats",
            "messages_open",
            "messages_send",
            "contacts_find",
            "contacts_export",
            "whatsapp_open",
            "whatsapp_send"
        ]);
        assert_eq!((&first["label"], &first["state"], &first["ops"]), (&json!("Studio Mac"), &json!("ready"), &runs));
        until("the page sees it connected", || host.answer(Request::State)["connection"] == json!("connected"));
        // Unlinking needs no yes: it only takes away. Your Sylo hears host_leave, the socket closes, and nothing of the link is kept.
        assert!(ok(&host.answer(Request::Unlink)));
        assert_eq!(host.shown(), 0);
        assert!(host.fake.runs_ended.load(Ordering::SeqCst) >= 1, "unlinking ends every coding run, as a Pause does");
        until("host_leave and the close", || !wire.sent(1, "host_leave").is_empty() && wire.did("close 1 1000"));
        let state = host.answer(Request::State);
        assert_eq!((&state["linked"], &state["connection"], &state["wantsToken"]), (&json!(false), &json!("off"), &json!(false)));
        assert!(!host.dir.path().join(LINK_FILE).exists());
        until("the app may rest", || wire.did("linked false"));
        // A token afterwards is a first link again, with no question, and the host that links is a new one.
        let second = host.link_and_open(&wire, &driver, 2);
        assert_eq!(host.shown(), 0);
        assert_ne!(second["hostId"], first["hostId"]);
        assert_ne!(second["secret"], first["secret"]);
        let kept = fs::read_to_string(host.dir.path().join(LINK_FILE)).expect("the kept link");
        assert!(kept.contains(second["secret"].as_str().expect("a secret")) && !kept.contains(first["secret"].as_str().expect("a secret")));
    }

    // The id the app says it runs on is the one the Sylo extension is given for the account: both come from the account's file in the host's
    // folder, so a browser and the Mac of one person end up on one card, and it outlives a link (it names the computer, not the host).
    #[test]
    fn the_host_says_which_computer_it_runs_on_to_an_edge_that_reads_it() {
        use crate::hands::machine::Machines;
        let (host, wire, driver) = Host::connected();
        let first = host.link_and_open_to(&wire, &driver, 1, WELCOME_84);
        let id = first["machine"].as_str().expect("a machine");
        let kept = Machines::new(host.dir.path().join("machine"));
        assert_eq!(kept.id_for(&account(1), |_| false).as_deref(), Some(id), "the native host answers the extension with this id");
        assert_eq!(host.answer(Request::State)["machine"], first["machine"], "the page is told the same id, to write into its own device's record");
        assert!(!fs::read_to_string(host.dir.path().join(LINK_FILE)).expect("the kept link").contains(id), "the id is not part of the link");
        // Unlinked and linked again: a new host, the same computer.
        assert!(ok(&host.answer(Request::Unlink)));
        until("host_leave and the close", || !wire.sent(1, "host_leave").is_empty() && wire.did("close 1 1000"));
        let second = host.link_and_open_to(&wire, &driver, 2, WELCOME_84);
        assert_ne!(second["hostId"], first["hostId"]);
        assert_eq!(second["machine"], first["machine"]);
    }

    #[test]
    fn the_host_says_no_machine_to_an_edge_that_does_not_read_one() {
        let (host, wire, driver) = Host::connected();
        let hello = host.link_and_open(&wire, &driver, 1);
        assert!(hello.get("machine").is_none(), "{hello}");
    }

    #[test]
    fn the_state_names_this_mac_as_the_system_does_while_it_is_connected_or_not() {
        let (host, wire, driver) = Host::connected();
        assert_eq!(host.answer(Request::State)["computerName"], json!("Studio Mac"), "before it is linked: the sidebar can name it already");
        host.link_and_open(&wire, &driver, 1);
        driver.send(Event::Closed { attempt: 1, code: 1006 });
        until("offline", || host.answer(Request::State)["connection"] == json!("offline"));
        assert_eq!(host.answer(Request::State)["computerName"], json!("Studio Mac"), "and while it is offline, when the server lists no name");
        // a build with no edge has no connection to name it by
        let none = Host::new(&chosen_folders(), HOME);
        assert_eq!(none.answer(Request::State)["computerName"], Value::Null);
    }

    #[test]
    fn a_host_your_sylo_refuses_forgets_its_link() {
        let (host, wire, driver) = Host::connected();
        let hello = host.link_and_open(&wire, &driver, 1);
        // Your Sylo answers the host_hello with a close once: the link stays, the host waits to be sure before it gives it up (the driver's tests
        // run the second refusal on a clock of their own), and the page sees it offline, never as a Mac that needs setting up.
        driver.send(Event::Closed { attempt: 1, code: 1008 });
        until("the page sees it offline", || host.answer(Request::State)["connection"] == json!("offline"));
        assert_eq!(host.linked(), json!(true));
        assert!(host.dir.path().join(LINK_FILE).exists(), "a refusal heard once forgets nothing");
        // What the host's own refusal does (`Up::forget`) forgets the link and its file, and a refusal that names another host forgets nothing:
        // not the link the person made since.
        driver::Up::forget(&*host.hands, hello["hostId"].as_str().expect("an id"));
        assert_eq!(host.linked(), json!(false));
        assert!(!host.dir.path().join(LINK_FILE).exists());
        // (the connection itself learns of it from its own refusal, which the driver's tests run: here it is unlinked as the person's press does)
        assert!(ok(&host.answer(Request::Unlink)));
        assert_eq!(host.answer(Request::State)["connection"], json!("off"));
        assert_eq!(host.shown(), 0);
        let again = host.link_and_open(&wire, &driver, 2);
        driver::Up::forget(&*host.hands, hello["hostId"].as_str().expect("an id"));
        assert_eq!(host.linked(), json!(true));
        driver::Up::forget(&*host.hands, again["hostId"].as_str().expect("an id"));
        assert_eq!(host.linked(), json!(false));
    }

    #[test]
    fn stopping_acting_ends_every_coding_run_and_lets_go_of_every_held_prepare_but_keeps_the_link() {
        let (host, wire, driver) = Host::connected();
        host.link_and_open(&wire, &driver, 1);
        host.hands.exec.hold_for_test("p1");
        host.hands.exec.hold_for_test("p2");
        assert_eq!(host.hands.exec.held_prepares(), 2);
        let ended = host.fake.runs_ended.load(Ordering::SeqCst);
        let opened = host.fake.runs_opened.load(Ordering::SeqCst);
        driver::Up::stop_acting(&*host.hands);
        assert_eq!(host.hands.exec.held_prepares(), 0, "no commit crosses a refusal of the host");
        assert_eq!(host.fake.runs_ended.load(Ordering::SeqCst), ended + 1, "every coding run ends, as at a Pause");
        assert_eq!(host.fake.runs_opened.load(Ordering::SeqCst), opened, "and none is shut out: the link stays and a recheck the server takes resumes");
        assert_eq!(host.linked(), json!(true));
    }

    #[test]
    fn calls_reach_the_single_entry_over_the_hosts_own_connection() {
        let (host, wire, driver) = Host::connected();
        host.link_and_open(&wire, &driver, 1);
        let call = |id: &str| {
            let frame = json!({"v": 1, "type": "host_call", "callId": id, "op": "status", "args": {}, "budgetMs": 60_000, "origin": "turn", "work": "turn-1"});
            driver.send(Event::Text { attempt: 1, text: frame.to_string() });
        };
        call("c1");
        until("its result", || !wire.sent(1, "host_result").is_empty());
        let result = wire.sent(1, "host_result").remove(0);
        assert_eq!((&result["callId"], &result["outcome"]), (&json!("c1"), &json!("done")));
        assert!(result["text"].as_str().is_some_and(|text| text.starts_with("Paused: no\nScreen: unlocked\n")), "{result}");
        until("the Mac may sleep again", || wire.did("working false"));
        assert!(wire.did("working true"));
        let activity = host.answer(Request::Activity { before: None, limit: 10 });
        assert_eq!(activity["entries"][0]["label"], json!("Check what your Sylo can use here"));
        // Pause from another device: kept as the person's own, said to your Sylo at once, and the next call is refused.
        driver.send(Event::Text { attempt: 1, text: String::from(r#"{"v":1,"type":"host_pause"}"#) });
        until("the pause is said", || wire.sent(1, "host_status").iter().any(|status| status["state"] == "paused"));
        assert!(host.hands.settings().paused && host.on_disk().paused);
        call("c2");
        until("the refusal", || wire.sent(1, "host_result").len() == 2);
        let refused = wire.sent(1, "host_result").remove(1);
        assert_eq!((&refused["outcome"], &refused["code"]), (&json!("refused"), &json!("paused")));
        // Unlinked while a call waits on nothing: no result goes anywhere, and a frame on the old socket runs nothing.
        assert!(ok(&host.answer(Request::Unlink)));
        until("the close", || wire.did("close 1 1000"));
        call("c3");
        thread::sleep(Duration::from_millis(50));
        assert_eq!(wire.sent(1, "host_result").len(), 2);
        assert_eq!(host.answer(Request::Activity { before: None, limit: 10 })["entries"].as_array().map(Vec::len), Some(2));
    }

    // A Mac running Sylo.app, whose login item is `on`.
    fn with_login(on: bool) -> Host {
        let host = Host::new(&chosen_folders(), HOME);
        *held(&host.fake.login) = Some(on);
        host
    }

    fn login_on(host: &Host) -> Value {
        host.answer(Request::SetLoginItem { enabled: true })
    }

    #[test]
    fn opening_at_login_applies_at_once_with_no_confirmation() {
        let host = with_login(false);
        assert_eq!(host.answer(Request::LoginItem), json!({"supported": true, "ok": true, "enabled": false}));
        assert_eq!(login_on(&host), json!({"supported": true, "ok": true, "enabled": true}));
        assert_eq!(*held(&host.fake.login), Some(true));
        assert_eq!(host.answer(Request::LoginItem)["enabled"], json!(true));
        assert!(ok(&login_on(&host)), "on already: nothing to change");
        assert_eq!(host.answer(Request::SetLoginItem { enabled: false }), json!({"supported": true, "ok": true, "enabled": false}));
        assert_eq!(*held(&host.fake.login), Some(false));
        assert_eq!(host.shown(), 0, "no native confirmation, either way");
        assert_eq!(host.hands.settings(), chosen_folders(), "the host's own settings untouched");
    }

    fn keep_awake(host: &Host, enabled: bool) -> Value {
        host.answer(Request::SetKeepAwake { enabled })
    }

    #[test]
    fn keeping_the_mac_awake_applies_at_once_and_holds_only_while_linked_and_not_paused() {
        let host = Host::new(&chosen_folders(), HOME);
        assert_eq!(host.answer(Request::State)["keepAwake"], json!(false));
        assert_eq!(keep_awake(&host, true), json!({"supported": true, "ok": true, "enabled": true}));
        assert!(awake::read(&host.dir.path().join(awake::FILE)));
        assert_eq!(host.answer(Request::State)["keepAwake"], json!(true));
        assert!(ok(&keep_awake(&host, true)), "on already: nothing to change");
        assert_eq!(host.shown(), 0, "no native confirmation");
        // This host links to nothing, so it never holds the Mac awake, on or not, paused or not.
        assert!(held(&host.fake.held_awake).iter().all(|hold| !hold), "{:?}", held(&host.fake.held_awake));
        assert!(ok(&host.answer(Request::Pause { paused: true })));
        assert_eq!(held(&host.fake.held_awake).last(), Some(&false));
        assert_eq!(keep_awake(&host, false), json!({"supported": true, "ok": true, "enabled": false}));
        assert_eq!(host.shown(), 0);
        assert!(!host.dir.path().join(awake::FILE).exists());
        assert_eq!(host.hands.settings().folders, chosen_folders().folders, "the host's own settings untouched");
    }

    #[test]
    fn code_from_slack_is_off_by_default_goes_on_only_through_the_native_confirmation_and_off_at_once() {
        let host = Host::new(&chosen_folders(), HOME);
        let file = host.dir.path().join(slack_code::FILE);
        let on = |host: &Host| host.answer(Request::SetSlackCode { on: true });
        assert_eq!(host.answer(Request::State)["slackCode"], json!(false), "off by default");
        assert!(!exec::Host::slack_code(&*host.hands));
        // No answer, a "Don't Allow" and a closed sheet leave it off.
        assert_eq!(code(&on(&host)), "closed");
        host.reply(Reply::No);
        assert_eq!(code(&on(&host)), "declined");
        assert!(!file.exists() && !slack_code::read(&file), "nothing but the person's yes writes it");
        assert!(!exec::Host::slack_code(&*host.hands));
        // The sheet is in its own fixed words, and "Don't Allow" is the default.
        let shown = held(&host.fake.shown).last().cloned().expect("it was shown");
        assert_eq!(shown.title, "Let messages you send from Slack start Code sessions on this Mac?");
        assert!(shown.lines.iter().any(|line| line.contains("sandbox")) && shown.dont == "Don't Allow");
        host.reply(Reply::Yes);
        assert_eq!(on(&host), json!({"supported": true, "ok": true, "enabled": true}));
        assert!(slack_code::read(&file) && exec::Host::slack_code(&*host.hands));
        assert_eq!(host.answer(Request::State)["slackCode"], json!(true));
        let shown_before = host.shown();
        assert!(ok(&on(&host)), "on already: no second sheet");
        assert_eq!(host.shown(), shown_before);
        // Off applies at once, with no sheet.
        assert_eq!(host.answer(Request::SetSlackCode { on: false }), json!({"supported": true, "ok": true, "enabled": false}));
        assert!(!file.exists() && !exec::Host::slack_code(&*host.hands));
        assert_eq!(host.shown(), shown_before);
    }

    // Change `host-channel-origin`: "Start Code sessions from Slack" is the person's yes for the account this Mac is linked to. An unlink, and a new link (to this
    // account or another), start with it off and the runs it started ended, so another account's Slack never starts Code on a Mac only the first one approved.
    #[test]
    fn code_from_slack_does_not_survive_an_unlink_or_a_new_link() {
        let (host, wire, driver) = Host::connected();
        let file = host.dir.path().join(slack_code::FILE);
        let on = || {
            host.reply(Reply::Yes);
            assert_eq!(host.answer(Request::SetSlackCode { on: true })["enabled"], json!(true));
            assert!(slack_code::read(&file));
        };
        host.link_and_open(&wire, &driver, 1);
        on();
        let stops = host.fake.channel_stops.load(Ordering::SeqCst);
        assert!(ok(&host.answer(Request::Unlink)));
        assert!(!file.exists() && !exec::Host::slack_code(&*host.hands), "an unlink turns it off");
        assert!(host.fake.channel_stops.load(Ordering::SeqCst) > stops, "and ends what Slack started");
        assert_eq!(host.answer(Request::State)["slackCode"], json!(false));
        on();
        host.link_and_open(&wire, &driver, 2);
        assert!(!file.exists() && !exec::Host::slack_code(&*host.hands), "a link, here to another account, starts with it off");
    }

    #[test]
    fn slack_may_raise_the_confirmation_once_a_day_and_nothing_is_held() {
        let host = Host::new(&chosen_folders(), HOME);
        host.reply(Reply::No);
        exec::Host::slack_code_refused(&*host.hands);
        assert_eq!(host.shown(), 1, "the first message from Slack raises it");
        assert!(!exec::Host::slack_code(&*host.hands), "a No leaves it off");
        exec::Host::slack_code_refused(&*host.hands);
        exec::Host::slack_code_refused(&*host.hands);
        assert_eq!(host.shown(), 1, "and not again within the day");
    }

    #[test]
    fn turning_off_opening_at_login_applies_at_once() {
        let host = with_login(true);
        assert_eq!(host.answer(Request::SetLoginItem { enabled: false }), json!({"supported": true, "ok": true, "enabled": false}));
        assert_eq!(*held(&host.fake.login), Some(false));
        assert!(ok(&host.answer(Request::SetLoginItem { enabled: false })), "off already");
        assert_eq!(host.shown(), 0, "no confirmation to take away");
        *held(&host.fake.login) = Some(true);
        *held(&host.fake.login_fails) = true;
        assert_eq!(code(&host.answer(Request::SetLoginItem { enabled: false })), "not_saved");
        assert_eq!(*held(&host.fake.login), Some(true), "said, when the file couldn't be removed");
        *held(&host.fake.login) = Some(false);
        assert_eq!(code(&login_on(&host)), "not_saved", "a write that couldn't be kept isn't on");
    }

    #[test]
    fn outside_the_app_there_is_no_login_item_or_relaunch() {
        let host = Host::new(&chosen_folders(), HOME);
        assert_eq!(code(&host.answer(Request::LoginItem)), "unavailable");
        assert_eq!(code(&login_on(&host)), "unavailable");
        assert_eq!(code(&host.answer(Request::SetLoginItem { enabled: false })), "unavailable");
        assert_eq!(code(&host.answer(Request::Relaunch)), "unavailable");
        assert_eq!(host.shown(), 0);
        let app = with_login(false);
        assert_eq!(app.answer(Request::Relaunch), json!({"supported": true, "ok": true}));
        assert_eq!(app.fake.relaunches.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn the_host_leaves_the_updates_to_the_updater() {
        let host = Host::new(&chosen_folders(), HOME);
        for request in [Request::UpdateState, Request::UpdateInstall, Request::UpdateCheck, Request::UpdateOpenDownload] {
            let command = request.command();
            assert_eq!(code(&host.answer(request)), "unavailable", "{command}");
        }
    }

    #[test]
    fn the_updater_answers_the_four_update_commands_with_a_host_or_without() {
        let never = |_: &tauri::Url| panic!("nothing is opened");
        for request in [Request::UpdateState, Request::UpdateInstall, Request::UpdateCheck, Request::UpdateOpenDownload] {
            let command = request.command();
            assert_eq!(
                update_answer(None, &request, never).map(|answer| code(&answer).to_owned()),
                Some(String::from("unavailable")),
                "{command}: a build with no updater"
            );
        }
        let idle = updates::idle();
        assert_eq!(update_answer(Some(&idle), &Request::UpdateState, never), Some(json!({"supported": true, "ok": true, "state": "current"})));
        let refused = update_answer(Some(&idle), &Request::UpdateInstall, never).expect("answered");
        assert_eq!(code(&refused), "unavailable", "nothing is installed before it is downloaded");
        let refused = update_answer(Some(&idle), &Request::UpdateOpenDownload, never).expect("answered");
        assert_eq!(code(&refused), "unavailable", "no page before a newer package is known");
        for other in [Request::State, Request::Relaunch, Request::LoginItem, Request::Unlink, Request::TakeJoin] {
            assert!(update_answer(Some(&idle), &other, never).is_none(), "{:?} stays with the host", other.command());
        }
    }

    #[test]
    fn a_check_answers_what_it_found_with_the_state_after() {
        let idle = updates::idle();
        // Its feed can't be read (the test's updater is none): it says so, and the state is unchanged.
        let answer = update_answer(Some(&idle), &Request::UpdateCheck, |_| false).expect("answered");
        assert_eq!(answer, json!({"supported": true, "ok": true, "state": "current", "checked": "failed"}));
    }

    #[test]
    fn a_package_build_opens_only_the_download_page_it_made_and_only_once_a_newer_build_is_known() {
        let page = tauri::Url::parse("https://link.example/download").expect("a test address parses");
        let newer = updates::offering("1.4.0", page.clone());
        let told = update_answer(Some(&newer), &Request::UpdateState, |_| false).expect("answered");
        assert_eq!(told, json!({"supported": true, "ok": true, "state": "available", "version": "1.4.0"}), "the page is told no address");
        let opened = std::cell::RefCell::new(Vec::new());
        let answer = update_answer(Some(&newer), &Request::UpdateOpenDownload, |url| {
            opened.borrow_mut().push(url.clone());
            true
        });
        assert_eq!(answer, Some(json!({"supported": true, "ok": true})));
        assert_eq!(opened.into_inner(), [page]);
        let refused = update_answer(Some(&newer), &Request::UpdateOpenDownload, |_| false).expect("answered");
        assert_eq!(code(&refused), "unavailable", "a browser that didn't open is said");
        let refused = update_answer(Some(&newer), &Request::UpdateInstall, |_| false).expect("answered");
        assert_eq!(code(&refused), "unavailable", "nothing is installed for a package");
    }

    #[test]
    fn the_menu_bar_glance_follows_the_host() {
        let host = Host::new(&chosen_folders(), HOME);
        let (version, glance) = host.hands.glance();
        assert!(!glance.paused && !glance.linked && !glance.online && glance.acting.is_none() && !glance.asking, "{glance:?}");
        let hands = Arc::clone(&host.hands);
        let waiting = thread::spawn(move || hands.wait_moved(version, Duration::from_secs(20)));
        thread::sleep(Duration::from_millis(20));
        assert!(ok(&host.answer(Request::Pause { paused: true })));
        let moved = waiting.join().expect("the wait ends");
        assert_ne!(moved, version, "a pause moves the version");
        assert!(host.hands.glance().1.paused);
        assert_eq!(host.hands.wait_moved(moved, Duration::from_millis(10)), moved, "nothing moved: the timeout");
    }

    // A welcome that names an activation key, as the server's does from the proof minor on.
    fn keyed_welcome() -> String {
        let (minor, key) = (121, "YWN0aXZhdGlvbg");
        format!(r#"{{"v":1,"type":"welcome","minor":{minor},"latestSeq":0,"serverMinor":{minor},"activationKey":"{key}"}}"#)
    }

    impl Host {
        /// `hands_relink` for account `acct`, naming the device kept under `tag`.
        fn relink(&self, acct: u8, tag: &str, replaces: Option<&str>, machine: Option<&str>) -> Value {
            self.answer(Request::Relink {
                token: Offered::new(self.token_text(acct)),
                device: device_tagged(acct, tag),
                replaces: replaces.map(String::from),
                machine: machine.map(String::from),
            })
        }

        fn link_file(&self) -> Option<Vec<u8>> {
            fs::read(self.dir.path().join(LINK_FILE)).ok()
        }

        fn kept_link(&self) -> crate::hands::link::Link {
            kept::read_with(&self.dir.path().join(LINK_FILE), "staging", self.fake.secrets().as_deref()).0
        }

        fn link_state(&self) -> Value {
            self.answer(Request::State)["link"].clone()
        }
    }

    #[test]
    fn a_first_link_records_its_device_and_the_state_says_whether_it_is_the_named_one() {
        let (host, _wire, _driver) = Host::connected();
        assert_eq!(host.link_state(), Value::Null, "nothing linked, nothing to say");
        assert!(ok(&host.token(1)));
        assert_eq!(host.kept_link().device(), Some(id_of("MacTag")), "the device the anchor check opened");
        let state = host.link_state();
        let host_id = host.kept_link().identity().map(|identity| String::from(identity.host_id())).expect("an identity");
        assert_eq!(state, json!({"hostId": host_id, "made": "this"}));
        // The page names the device it moved to: the link was made under another. Ids only, never the secret.
        assert!(ok(&host.answer(Request::Token { token: Offered::new(host.token_text(1)), device: Some(device_tagged(1, "MacTag2")) })));
        assert_eq!(host.link_state(), json!({"hostId": host_id, "made": "other"}));
        let secret = host.kept_link().identity().map(|identity| String::from(identity.secret())).expect("an identity");
        assert!(!host.answer(Request::State).to_string().contains(&secret));
        // Named back: it is the link's own device again.
        assert!(ok(&host.answer(Request::Token { token: Offered::new(host.token_text(1)), device: Some(device_of(1)) })));
        assert_eq!(host.link_state()["made"], json!("this"));
    }

    // A link made before the device was recorded is `unknown`, and learns its device once the server took a proof of it.
    #[test]
    fn a_legacy_link_learns_its_device_when_the_server_takes_its_first_proof() {
        let (host, _wire, _driver) = Host::connected();
        assert!(ok(&host.token(1)));
        let (mut legacy, _) = crate::hands::link::tests::linked(1);
        let identity = host.kept_link().identity().cloned().expect("an identity").with_device(None);
        let crate::hands::link::Link::Linked { pin, .. } = legacy.clone() else { panic!("linked") };
        legacy = crate::hands::link::Link::Linked { pin, identity };
        kept::write(&host.dir.path().join(LINK_FILE), "staging", &legacy).expect("a legacy link");
        assert!(!host.dir.path().join(kept::DEVICE_FILE).exists());
        let native: Arc<dyn Native> = host.fake.clone();
        let again = Arc::new(Hands::open(native, host.dir.path(), Some(String::from(HOME))));
        let wire = Arc::new(Wire::default());
        let system: Arc<dyn System> = wire.clone();
        let driver = again.connect(&edge::parse(EDGE).expect("an edge"), system).expect("a connection");
        assert_eq!(again.answer(Request::State)["link"]["made"], json!("unknown"));
        until("it asks the page for a token", || again.answer(Request::State)["wantsToken"] == json!(true));
        assert!(ok(&again.answer(Request::Token { token: Offered::new(host.token_text(1)), device: Some(device_of(1)) })));
        until("it connects", || wire.did("open 1 "));
        driver.send(Event::Opened { attempt: 1 });
        driver.send(Event::Text { attempt: 1, text: keyed_welcome() });
        until("its host_hello", || !wire.sent(1, "host_hello").is_empty());
        assert_eq!(host.kept_link().device(), None, "not before the server took it");
        // Its first frame after the host_hello shows the server took it.
        driver.send(Event::Text { attempt: 1, text: String::from(r#"{"v":1,"type":"host_journal","on":false}"#) });
        until("the device is kept", || host.kept_link().device().is_some());
        assert_eq!(host.kept_link().device(), Some(id_of("MacTag")));
        assert_eq!(again.answer(Request::State)["link"]["made"], json!("this"));
    }

    #[test]
    fn a_relink_of_a_linked_host_makes_a_new_host_under_the_named_device_and_forgets_the_old_secret_last() {
        let (host, wire, driver) = Host::connected();
        let keychain = Arc::new(Keychain::default());
        *held(&host.fake.keychain) = Some(keychain.clone());
        assert!(ok(&host.token(1)));
        let old = host.kept_link();
        let old_id = old.identity().map(|identity| String::from(identity.host_id())).expect("an identity");
        until("the socket opens", || wire.did("open 1 "));
        driver.send(Event::Opened { attempt: 1 });
        driver.send(Event::Text { attempt: 1, text: String::from(WELCOME) });
        until("its host_hello", || !wire.sent(1, "host_hello").is_empty());
        held(&keychain.log).clear();
        // The page moved to another device of the account and names it.
        assert!(ok(&host.answer(Request::Token { token: Offered::new(host.token_text(1)), device: Some(device_tagged(1, "MacTag2")) })));
        assert_eq!(host.link_state()["made"], json!("other"));
        // Not the host id it has, or none: refused, and the link is as it was.
        let before = host.link_file();
        assert_eq!(code(&host.relink(1, "MacTag2", Some("another host"), None)), "invalid");
        assert_eq!(code(&host.relink(1, "MacTag2", None, None)), "invalid");
        assert_eq!(host.link_file(), before);
        assert!(held(&keychain.log).is_empty());
        let answer = host.relink(1, "MacTag2", Some(&old_id), None);
        assert!(ok(&answer), "{answer}");
        assert_eq!(answer["replaced"], json!(old_id));
        assert_eq!(host.shown(), 0, "no question, ever");
        let new = host.kept_link();
        let new_id = new.identity().map(|identity| String::from(identity.host_id())).expect("an identity");
        assert_ne!(new_id, old_id, "a new host");
        assert_eq!(new.account(), old.account(), "the same pin");
        assert_eq!(new.device(), Some(id_of("MacTag2")), "made under the named device");
        assert_eq!(host.link_state(), json!({"hostId": new_id, "made": "this"}));
        // The new secret is kept before the old one is forgotten.
        assert_eq!(*held(&keychain.log), [format!("keep {new_id}"), format!("forget {old_id}")]);
        assert!(held(&keychain.kept).contains_key(&new_id) && !held(&keychain.kept).contains_key(&old_id));
        // The old host says host_leave on its open connection, which closes; the new one connects at once.
        until("host_leave", || !wire.sent(1, "host_leave").is_empty());
        until("the old socket closes", || wire.did("close 1 1000"));
        until("the new host connects", || wire.did("open 2 "));
        driver.send(Event::Opened { attempt: 2 });
        driver.send(Event::Text { attempt: 2, text: keyed_welcome() });
        until("its host_hello", || !wire.sent(2, "host_hello").is_empty());
        let hello = wire.sent(2, "host_hello").remove(0);
        assert_eq!(hello["hostId"], json!(new_id));
        assert!(hello["proof"].is_string(), "proved as the device it was made under");
    }

    #[test]
    fn a_relink_never_asks_and_never_takes_another_account() {
        let (host, _wire, _driver) = Host::connected();
        assert!(ok(&host.token(1)));
        let host_id = host.kept_link().identity().map(|identity| String::from(identity.host_id())).expect("an identity");
        let before = host.link_file();
        // Another account's token and device (the page's own account): no sheet, and the link is byte for byte as it was.
        assert_eq!(code(&host.relink(2, "MacTag2", Some(&host_id), None)), "invalid");
        // Its own account's token with another account's device, or a device this Mac has no vault for.
        let mixed = host.answer(Request::Relink {
            token: Offered::new(host.token_text(1)),
            device: device_tagged(2, "MacTag2"),
            replaces: Some(host_id.clone()),
            machine: None,
        });
        assert_eq!(code(&mixed), "invalid");
        assert_eq!(code(&host.relink(1, "OtherTag", Some(&host_id), None)), "invalid");
        let no_chain = host.answer(Request::Relink {
            token: Offered::new(host.token_text(1)),
            device: NamedDevice { heads: Vec::new(), ..device_tagged(1, "MacTag2") },
            replaces: Some(host_id.clone()),
            machine: None,
        });
        assert_eq!(code(&no_chain), "invalid");
        assert_eq!(
            code(&host.answer(Request::Relink {
                token: Offered::new(String::from("a token")),
                device: device_of(1),
                replaces: Some(host_id.clone()),
                machine: None,
            })),
            "invalid"
        );
        assert_eq!(host.shown(), 0, "nothing was asked");
        assert_eq!(host.link_file(), before);
        // The account this Mac keeps is the one the token and the device name, or nothing: a record of another account refuses it, though
        // the link was made for this one.
        account::keep(&host.dir.path().join(ACCOUNT_FILE), "staging", &[9; 32]).expect("a record");
        assert_eq!(code(&host.relink(1, "MacTag2", Some(&host_id), None)), "invalid");
        assert_eq!(host.link_file(), before);
        assert_eq!(host.shown(), 0);
    }

    #[test]
    fn an_unlinked_host_relinks_only_for_its_own_machine_and_account_and_as_a_first_link_does() {
        let (host, _wire, _driver) = Host::connected();
        let keychain = Arc::new(Keychain::default());
        *held(&host.fake.keychain) = Some(keychain.clone());
        assert!(ok(&host.token(1)));
        let machine = String::from(host.answer(Request::State)["machine"].as_str().expect("this computer's id"));
        let first_id = host.kept_link().identity().map(|identity| String::from(identity.host_id())).expect("an identity");
        let opened = host.fake.runs_opened.load(Ordering::SeqCst);
        // A link a device change forgot: the host holds none.
        assert!(ok(&host.answer(Request::Unlink)));
        assert!(host.link_file().is_none());
        // No machine, a machine that is another computer's, or another account: refused, nothing written, nothing shown.
        assert_eq!(code(&host.relink(1, "MacTag2", None, None)), "not_this_mac");
        assert_eq!(code(&host.relink(1, "MacTag2", None, Some("bWFjaGluZS1pZC0wMDAwMA"))), "not_this_mac");
        assert_eq!(code(&host.relink(2, "MacTag2", None, Some(&machine))), "invalid");
        assert_eq!(code(&host.relink(2, "MacTag2", Some(&first_id), Some(&machine))), "invalid");
        assert!(host.link_file().is_none(), "no file was written");
        assert_eq!(host.linked(), json!(false));
        assert_eq!(host.shown(), 0, "no sheet from this command");
        // Its own machine: linked as a first link links, with no question.
        let answer = host.relink(1, "MacTag2", None, Some(&machine));
        assert!(ok(&answer), "{answer}");
        assert_eq!(answer["replaced"], Value::Null);
        assert_eq!(host.linked(), json!(true));
        assert_eq!(host.shown(), 0);
        let link = host.kept_link();
        assert_eq!(link.account(), Some(crate::hands::b64u::encode(&[1_u8; 32]).as_str()));
        assert_eq!(link.device(), Some(id_of("MacTag2")));
        assert_ne!(link.identity().map(|identity| identity.host_id()), Some(first_id.as_str()));
        assert_eq!(account::read(&host.dir.path().join(ACCOUNT_FILE), "staging"), account::Record::Account([1; 32]));
        assert_eq!(host.fake.runs_opened.load(Ordering::SeqCst), opened + 1, "the runs open, as a first link opens them");
        assert_eq!(host.answer(Request::State)["machine"], json!(machine), "this computer's id is the one it had");
        // A machine id is read, never made: a Mac that never had one cannot be recovered this way.
        let (fresh, _wire, _driver) = Host::connected();
        account::keep(&fresh.dir.path().join(ACCOUNT_FILE), "staging", &[1; 32]).expect("a record");
        assert_eq!(code(&fresh.relink(1, "MacTag2", None, Some(&machine))), "not_this_mac");
        assert!(!fresh.dir.path().join(machine::DIR).exists(), "no id was made for the asking");
    }

    // Guard 4 (spec code-fast-path): the window's own path is the linked account's alone. A token of another account, an unlinked host and a token that does not
    // read are refused before anything is attached, and a host with Remote off or paused, or another host's id, takes no command.
    #[test]
    fn the_windows_own_path_takes_only_the_linked_accounts_token_while_the_host_stands() {
        let (host, wire, driver) = Host::connected();
        let offered = |token: String| Offered::new(token);
        assert_eq!(host.hands.local_check(&offered(host.token_text(1))), Err("not_linked"), "a host not linked has no account to match");
        host.link_and_open(&wire, &driver, 1);
        assert_eq!(host.hands.local_check(&offered(host.token_text(2))), Err("invalid"), "another account's token");
        assert_eq!(host.hands.local_check(&offered(String::from("a token"))), Err("invalid"));
        assert_eq!(host.hands.local_check(&offered(host.token_text(1))), Err("denied"), "the account is right but Remote is off");
        let mut settings = Policy::nothing_chosen();
        let id = Some(String::from("host"));
        assert_eq!(super::stands(id.clone(), &settings), None, "Remote is off");
        settings.remote = true;
        assert_eq!(super::stands(id.clone(), &settings), id);
        assert_eq!(super::stands(None, &settings), None, "not linked");
        settings.paused = true;
        assert_eq!(super::stands(id, &settings), None, "a pause takes it away");
        // Every command repeats the stand: with Remote off, or for a host id that is not the linked one, nothing is called.
        assert_eq!(super::super::code_local::send(&host.hands, "host", &"a".repeat(36), "request", "words", &[], None)["code"], "denied");
        assert_eq!(super::super::code_local::start(&host.hands, "host", "request", &"a".repeat(36), "/work", "words", None)["code"], "denied");
    }
}
