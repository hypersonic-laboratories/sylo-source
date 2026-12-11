//! In-app updates, on every system: the app asks its channel's feed for a newer build half a minute after it starts, every half hour after (and when the window comes to the front, if the last ask is ten minutes old; staging: 10 seconds, every 5 minutes, 1 minute, see `Cadence`), and
//! when the person asks ("Check for updates" in Settings → About, and Check for Updates… in the Mac's app menu). A newer build is downloaded in
//! the background, checked twice, and kept. It goes in by one of three ways, and by none of them while the Mac's hands are in the middle of
//! something (Restart then waits until they're done):
//! - **Restart**, which the person presses on the banner: the build goes in and Sylo opens on it.
//! - **Quitting** (⌘Q, the menu bar item's Quit, closing the last window): a build that is ready goes in as the app ends, and nothing opens.
//! - **Idle**: a build that has been ready for an hour (`READY_FOR`), while no input has gone to the app for ten minutes (`IDLE_FOR`: the
//!   window is not the one in front, and has not been for that long), goes in and Sylo opens again unseen (`Ops::restart_quietly`).
//!
//! On a computer whose agent installs the app (`Ops::agent_installs`, `host`) none of the three is this updater's: it asks no feed, and a build it
//! downloaded before the computer hosted is dropped at the next of them, or at the idle install's next look. That holds while the agent's own update
//! ends this build too, so a PC's window, closed by the agent's setup, never runs a second setup over the app the first one is installing.
//!
//! What protects the person (`apps/desktop/README.md`, "Releases and updates"):
//! - **Fixed at build time** (`channel`): the channel, its feed and its minisign public key, one key per channel. A build with no channel,
//!   or whose channel has no key yet, has no updater at all and says so in its log.
//! - **The feed is believed no further than it must be** (`feed`): only a strictly newer build of this channel's own form, and only files
//!   at that version's place in the release layout, on the feed's own host, over https.
//! - **Checked twice.** The plugin checks the download against the channel's key, with the version it was signed for
//!   (`requireSignedVersion`), before it is kept and again before it is installed. Then the system's own signature check (`vouch`): on the
//!   Mac the new bundle must satisfy this app's designated requirement (the same team and identifier), and on Windows the setup must carry
//!   Authenticode from the publisher compiled in. So a leaked update key alone can't ship code.
//! - **The page controls nothing but timing.** It reads the state, asks for a check, presses Restart, and on a `.deb` opens the download page
//!   the app made itself. It never names an address, a file or a version.
//!
//! What each system installs is the plugin's: the Mac takes the signed `.app.tar.gz` over the running bundle, Windows runs the signed per-user
//! setup (which ends the app and opens the new one), and Linux's AppImage is replaced in place. A `.deb` belongs to the package manager: it is
//! told a newer build exists and sent to the download page, and nothing is fetched for it. An app the Mac runs from a read-only place (the
//! DMG, or App Translocation from Downloads) can't replace itself: it offers to move itself to Applications instead.

mod authenticode;
pub mod channel;
pub(crate) mod feed;
#[cfg(any(target_os = "macos", target_os = "windows"))]
pub(crate) mod host;
mod idle;
#[cfg(windows)]
mod leftovers;
#[cfg(target_os = "macos")]
mod macos;
// The same signature checks for the helper Sylo.app's background agent runs (`home::component`), and for the builds it installs itself
// on a Mac that hosts (`home::update`).
#[cfg(target_os = "macos")]
pub(crate) use macos::{Signed, bundle_version, meets, runs_from_a_temporary_copy, signed, team, this_apps, this_bundle, unpack_bundle};
// Windows' signature check for the runtime component a PC that hosts runs (`home::component`), and for the setups its agent installs itself.
#[cfg(windows)]
pub(crate) use authenticode::{ours, publisher, signer_organization};
#[cfg(test)]
pub(crate) mod testing;

use std::panic::{AssertUnwindSafe, catch_unwind};
use std::sync::{Arc, Condvar, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use serde_json::{Value, json};
use tauri::plugin::TauriPlugin;
use tauri::utils::config::BundleType;
use tauri::utils::platform::bundle_type;
use tauri::{AppHandle, Manager, Runtime, Url};
use tauri_plugin_updater::{Error, Update, Updater, UpdaterExt};

use crate::hands::log;
use idle::Activity;

/// When the app checks and when a ready build goes in on its own. The staging channel's build, which ships many times a day and whose owner works on it,
/// checks every 5 minutes and installs a ready build at the next idle minute, held back by nothing (change `host-unpaced`); every other build, and every
/// test, has production's timings.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Cadence {
    /// How long after the app starts it first asks: the window and the device host come first.
    first_check: Duration,
    /// How long between asks, once one was answered or failed.
    every: Duration,
    /// A window that comes to the front asks again when the last ask is older than this.
    focus_stale: Duration,
    /// How long a build has been ready before it may go in on its own, when the app is idle.
    ready_for: Duration,
    /// How long a ready build may be held back by the host being in use: past it the build goes in anyway, so use of Remote can't keep a build off
    /// the computer for good.
    held_back_for: Duration,
    /// How long no input must have gone to the app before a ready build goes in on its own.
    idle_for: Duration,
    /// How often the idle install looks.
    idle_look: Duration,
}

impl Cadence {
    const PRODUCTION: Self = Self {
        first_check: Duration::from_secs(30),
        every: Duration::from_secs(30 * 60),
        focus_stale: Duration::from_secs(10 * 60),
        ready_for: Duration::from_secs(60 * 60),
        held_back_for: Duration::from_secs(6 * 60 * 60),
        idle_for: Duration::from_secs(10 * 60),
        idle_look: Duration::from_secs(30),
    };
    const STAGING: Self = Self {
        first_check: Duration::from_secs(10),
        every: Duration::from_secs(5 * 60),
        focus_stale: Duration::from_secs(60),
        ready_for: Duration::ZERO,
        held_back_for: Duration::ZERO,
        idle_for: Duration::from_secs(60),
        idle_look: Duration::from_secs(15),
    };

    /// The timings of a build that turns the gates off (the staging channel's) or keeps them.
    const fn of(gates_off: bool) -> Self {
        if gates_off { Self::STAGING } else { Self::PRODUCTION }
    }

    /// This build's.
    fn this_build() -> Self {
        // the owner's dev app, which ships many times a day to people who work on it, keeps staging's pace (a test has production's, as the comment above says)
        Self::of(crate::hands::build_gates::gates_off() || (!cfg!(test) && channel::owner_feed().is_some()))
    }
}

/// The feed and the archive each answer within this, or the ask is abandoned until the next.
const FEED_TIMEOUT: Duration = Duration::from_secs(30);
const DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(20 * 60);
/// How long Restart looks for a build newer than the one held, and fetches it, before it installs the held one after all.
const PRESS_WAIT: Duration = Duration::from_secs(90);
/// A check that ended this recently answers the next ask itself, so pressing "Check for updates" again and again reads the feed once.
const ANSWERS_AGAIN: Duration = Duration::from_secs(10);
/// How often a Restart that waits looks again at whether the Mac's hands are done.
const WAIT_STEP: Duration = Duration::from_secs(1);
/// The feed entry a `.deb` build asks the plugin about: the AppImage's, which the feed always has. A `.deb` has none of its own, and nothing
/// from it is ever fetched: the plugin only judges the feed's version, and this entry makes that judgement end in an answer, not an error.
const PACKAGE_TARGET: &str = "linux-x86_64-appimage";
/// The Mac's app menu item that checks now, and what the page hears when the person picks it (or Windows' tray item, `tray`): a fixed event, never
/// text of the native side's.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
const CHECK_MENU: &str = "check-for-updates";
#[cfg_attr(not(any(target_os = "macos", target_os = "windows")), allow(dead_code))]
pub(crate) const CHECK_EVENT: &str = r#"window.dispatchEvent(new CustomEvent("sylo:menu", { detail: "updates" }));"#;

/// Standard base64's alphabet, as minisign and Tauri write keys and signatures in it.
// The home's component check reads a channel's key with it on a Mac and a PC, and the update tests everywhere.
#[cfg(any(target_os = "macos", target_os = "windows", test))]
pub(crate) const BASE64: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/// Standard base64, padded or not; `None` for anything else. A channel's key is the base64 of minisign's key file.
#[cfg(any(target_os = "macos", target_os = "windows", test))]
pub(crate) fn base64_decode(text: &str) -> Option<Vec<u8>> {
    let text = text.trim_end_matches('=');
    let mut bytes = Vec::new();
    let mut joined = 0_u32;
    let mut held = 0;
    for symbol in text.bytes() {
        let value = u32::try_from(BASE64.iter().position(|letter| *letter == symbol)?).ok()?;
        joined = (joined << 6) | value;
        held += 6;
        if held >= 8 {
            held -= 8;
            bytes.push(u8::try_from((joined >> held) & 0xff).ok()?);
        }
    }
    Some(bytes)
}

/// Why an update stopped short: the page is told the code, and the log counts it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Failure {
    /// The download didn't complete (the network, the host, the time it took). The next check tries again.
    Download,
    /// The download isn't signed by the channel's key, or not for the version the feed named.
    Signature,
    /// The new build's own code signature isn't this app's: another team or identifier on the Mac, another publisher on Windows.
    Publisher,
    /// The new build couldn't be put in place of this one.
    Install,
    /// The app sits where it can't replace itself: an AppImage in a folder the person can't write to.
    NotWritable,
    /// The copy into Applications didn't work.
    Move,
}

impl Failure {
    pub const fn code(self) -> &'static str {
        match self {
            Self::Download => "download",
            Self::Signature => "signature",
            Self::Publisher => "publisher",
            Self::Install => "install",
            Self::NotWritable => "not_writable",
            Self::Move => "move",
        }
    }

    const fn event(self) -> &'static str {
        match self {
            Self::Download => "update.failed.download",
            Self::Signature => "update.failed.signature",
            Self::Publisher => "update.failed.publisher",
            Self::Install => "update.failed.install",
            Self::NotWritable => "update.failed.not_writable",
            Self::Move => "update.failed.move",
        }
    }
}

/// Why putting a downloaded build in place didn't work, in the few kinds the person can do something about. The page says each in plain words.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum InstallIssue {
    /// The system won't let Sylo change itself where it is (it isn't the person's own, or the system asked for a password nobody gave).
    Permission,
    /// There is no room on the disk for the new build.
    Space,
    /// The Sylo that is running is no longer where it started: it was moved, renamed or removed while it ran.
    Moved,
    /// Anything else.
    Other,
}

impl InstallIssue {
    pub const fn code(self) -> &'static str {
        match self {
            Self::Permission => "permission",
            Self::Space => "space",
            Self::Moved => "moved",
            Self::Other => "other",
        }
    }

    /// The number the log carries for it.
    const fn number(self) -> u64 {
        match self {
            Self::Permission => 1,
            Self::Space => 2,
            Self::Moved => 3,
            Self::Other => 4,
        }
    }
}

/// An install that didn't work: the kind, and the system's own error number when it gave one (0 when it gave none), for the log.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct InstallError {
    pub issue: InstallIssue,
    pub os: u32,
}

impl InstallError {
    pub const fn new(issue: InstallIssue) -> Self {
        Self { issue, os: 0 }
    }
}

/// The kind of failure the plugin's install error is, and the system's number under it.
pub fn install_error_of(error: &Error) -> InstallError {
    use std::io::ErrorKind;
    let Error::Io(io) = error else {
        return InstallError::new(InstallIssue::Other);
    };
    let issue = match io.kind() {
        ErrorKind::PermissionDenied => InstallIssue::Permission,
        ErrorKind::StorageFull | ErrorKind::QuotaExceeded => InstallIssue::Space,
        // only the Mac's install swaps the running bundle: a file missing under another system's setup is nothing the person moved
        ErrorKind::NotFound if cfg!(target_os = "macos") => InstallIssue::Moved,
        _ => InstallIssue::Other,
    };
    InstallError { issue, os: io.raw_os_error().and_then(|code| u32::try_from(code).ok()).unwrap_or(0) }
}

/// A Mac bundle's version as the channel names it: the Info.plist's short version is the crate's (`0.0.0`) and its build number is the run's, so
/// a staging build `0.0.0-staging.1452` is written `0.0.0` and `1452`, and a production build `1.4.1` and `1.4.1`. Anything else is the short
/// version as it is.
#[cfg(any(target_os = "macos", test))]
pub(crate) fn channel_version(short: &str, build: Option<&str>) -> String {
    match build {
        Some(run) if run != short && !run.is_empty() && run.bytes().all(|byte| byte.is_ascii_digit()) => format!("{short}-staging.{run}"),
        _ => short.to_owned(),
    }
}

/// Where the update stands, as the page is told.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Status {
    /// Nothing newer is known.
    Current,
    /// A newer build is being downloaded; how much of it, once the host said how big it is.
    Downloading { version: String, percent: Option<u8> },
    /// A newer build is downloaded, checked and waiting for Restart.
    Ready(String),
    /// The same, and the last press of Restart couldn't put it in place: why, so the page can say so and say what to do.
    Stuck { version: String, issue: InstallIssue },
    /// Restart was pressed while the Mac's hands were busy: it installs and opens the new build once they're done.
    Waiting(String),
    /// Restart was pressed and the build is being got and put in place: the app ends and opens on it next, and a second press does nothing.
    Restarting(String),
    /// A newer build exists that the app doesn't fetch: this is a `.deb`, which the system's package manager owns. The person is pointed to
    /// the download page.
    Available(String),
    /// The last try stopped short; the version, when it got as far as one.
    Failed { failure: Failure, version: Option<String> },
    /// The app runs from a read-only place on the Mac, and offers to move itself to Applications.
    Move,
}

impl Status {
    /// The page's view: `state`, and the version, percent or code where there is one.
    pub fn json(&self) -> Value {
        match self {
            Self::Current => json!({"state": "current"}),
            Self::Downloading { version, percent } => json!({"state": "downloading", "version": version, "percent": percent}),
            Self::Ready(version) => json!({"state": "ready", "version": version}),
            Self::Stuck { version, issue } => json!({"state": "ready", "version": version, "problem": issue.code()}),
            Self::Waiting(version) => json!({"state": "waiting", "version": version}),
            Self::Restarting(version) => json!({"state": "restarting", "version": version}),
            Self::Available(version) => json!({"state": "available", "version": version}),
            Self::Failed { failure, version } => json!({"state": "failed", "code": failure.code(), "version": version}),
            Self::Move => json!({"state": "move"}),
        }
    }
}

/// What a check found.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Checked {
    /// A newer build: being downloaded, held, or (a `.deb`) told.
    Newer,
    /// Nothing newer for this build.
    Nothing,
    /// The feed couldn't be reached or read.
    Failed,
}

impl Checked {
    pub const fn name(self) -> &'static str {
        match self {
            Self::Newer => "newer",
            Self::Nothing => "none",
            Self::Failed => "failed",
        }
    }
}

/// What pressing Restart (or Move) did, when it answers at all: on success the app has gone.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Installed {
    /// The new build is in place and this run is ending.
    Restarting,
    /// The Mac's hands are busy: it installs once they're done.
    Waiting,
    /// There was nothing to install.
    Nothing,
    /// It couldn't be done; what was downloaded is kept to try again.
    Failed,
}

/// What the app does around an update, which the tests stand in for.
pub trait Ops: Send + Sync {
    /// Whether the Mac's hands are in the middle of something an update must not cut short: a call running, an Ask, a sheet or a picker open.
    fn busy(&self) -> bool;
    /// Whether the Mac is serving the person just now though nothing runs this moment: a coding run whose program goes, or a call answered
    /// lately. Only an update nobody asked for (the idle install) waits for it; a Restart the person pressed does not.
    fn in_use(&self) -> bool;
    /// Puts the downloaded build in place of this one (the plugin checks its signature once more first), or says why it couldn't.
    fn install(&self, update: &Update, archive: &[u8]) -> Result<(), InstallError>;
    /// Opens the new build and ends this run. Windows' setup has done both by the time `install` returns.
    fn restart(&self);
    /// Puts the downloaded build in place as the app is ending, and opens nothing: the next start is on the new build. On Windows the setup
    /// runs after this run has gone, so this may not return.
    fn install_on_quit(&self, update: &Update, archive: &[u8]) -> Result<(), InstallError>;
    /// Like `restart`, unseen: behind the windows in front, and on a Mac whose window is hidden, the menu bar item alone.
    fn restart_quietly(&self);
    /// How long no input has gone to the app.
    fn idle(&self) -> Duration;
    /// On the Mac: copies the app into Applications, opens the copy and ends this run. False when it couldn't, and then nothing quits.
    fn move_to_applications(&self) -> bool;
    /// Whether this computer's agent installs the app (`host::installs`), so nothing of this updater's goes in.
    fn agent_installs(&self) -> bool;
}

/// Where and how this build checks: everything fixed at launch.
pub struct Source {
    /// Where the feed is read, which every file must come from.
    feed: Url,
    /// A fresh updater for the feed, with the channel's key; `None` when one can't be made.
    updater: Box<dyn Fn() -> Option<Updater> + Send + Sync>,
    /// A `.deb`'s download page: it is told of a newer build, and nothing is fetched.
    package: Option<Url>,
    /// The system's own check of a downloaded archive.
    vouch: fn(&[u8]) -> Result<(), Failure>,
    /// Whether a file the feed names is its version's own release file (`feed::release_file`).
    files: fn(&Url, &str, &Url) -> bool,
}

impl Source {
    /// The source of a build on `channel` that reads `feed` and takes `key`'s signatures.
    pub fn new<R: Runtime>(handle: &AppHandle<R>, channel: &'static str, feed: Url, key: &'static str, package: Option<Url>) -> Self {
        let handle = handle.clone();
        let read = feed.clone();
        let local = proof_feed().is_some();
        let packaged = package.is_some();
        let updater = Box::new(move || updater_for(&handle, channel, &read, key, packaged, local));
        Self { feed, updater, package, vouch, files: feed::release_file }
    }
}

/// An updater for one feed: the channel's key, its comparator and the feed's timeout. A `.deb` asks about the AppImage's entry (`PACKAGE_TARGET`);
/// a proof build trusts the certificate of a feed served from this machine (the archive is still checked against the key).
fn updater_for<R: Runtime>(handle: &AppHandle<R>, channel: &'static str, feed: &Url, key: &str, package: bool, local: bool) -> Option<Updater> {
    let mut builder =
        handle.updater_builder().pubkey(key).endpoints(vec![feed.clone()]).ok()?.timeout(FEED_TIMEOUT).version_comparator(move |current, remote| {
            feed::offered(channel, current.pre.as_str(), remote.version.pre.as_str(), remote.version.build.as_str(), remote.version > current)
        });
    if package {
        builder = builder.target(PACKAGE_TARGET);
    }
    if local {
        builder = builder.configure_client(|client| client.danger_accept_invalid_certs(true));
    }
    builder.build().ok()
}

/// A downloaded build that passed both checks.
struct Held {
    version: String,
    update: Box<Update>,
    archive: Vec<u8>,
}

enum Phase {
    Current,
    Downloading {
        version: String,
        percent: Option<u8>,
    },
    Ready(Held),
    Waiting(Held),
    /// The build is in place, and the restart waits for the Mac's hands to be done (the version installed).
    Restarting(String),
    /// A `.deb`'s newer build, with the download page made for it.
    Available {
        version: String,
        page: Url,
    },
    Failed {
        failure: Failure,
        version: Option<String>,
    },
    // Only a Mac runs from a read-only place (`begin`), but the page's states keep one shape on every system (`Status::Move`).
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    Move,
}

struct Inner {
    phase: Phase,
    /// A check is reading the feed now.
    checking: bool,
    /// When the last check ended, and what it found.
    last: Option<(Instant, Checked)>,
    /// The version being put in place right now: reads as still ready, and a second press does nothing.
    installing: Option<String>,
    /// Why the last press of Restart couldn't put the held build in place; gone with the build, or once one press works.
    problem: Option<InstallIssue>,
    /// A newer build than the held one that is being fetched beside it, which stays ready meanwhile.
    fetching: Option<String>,
    /// When a build first became ready. A newer one that takes the held one's place keeps the time, or a feed that gets a build every few
    /// minutes would never have one that waited an hour.
    ready_since: Option<Instant>,
}

/// What the app holds of the update, behind a lock no network call holds.
pub struct Updates {
    inner: Mutex<Inner>,
    ended: Condvar,
    source: Source,
    ops: Arc<dyn Ops>,
    /// How long a check's answer stands for the next ask (`ANSWERS_AGAIN`).
    answers_again: Duration,
    /// How long a build is ready, and how long the app is idle, before the build goes in on its own (`READY_FOR`, `IDLE_FOR`).
    ready_for: Duration,
    idle_for: Duration,
    /// How long the host's use may hold a ready build back (`HELD_BACK_FOR`).
    held_back_for: Duration,
    /// The timings of the checks (`Cadence`).
    cadence: Cadence,
}

impl Updates {
    pub fn new(source: Source, ops: Arc<dyn Ops>) -> Self {
        let cadence = Cadence::this_build();
        let inner = Inner { phase: Phase::Current, checking: false, last: None, installing: None, problem: None, fetching: None, ready_since: None };
        Self {
            inner: Mutex::new(inner),
            ended: Condvar::new(),
            source,
            ops,
            answers_again: ANSWERS_AGAIN,
            ready_for: cadence.ready_for,
            idle_for: cadence.idle_for,
            held_back_for: cadence.held_back_for,
            cadence,
        }
    }

    /// Whether the host's use holds the idle install back now: it does, until the build has been ready for `held_back_for`.
    fn in_use_holds(&self, inner: &Inner) -> bool {
        self.ops.in_use() && !inner.ready_since.is_some_and(|since| since.elapsed() >= self.held_back_for)
    }

    fn lock(&self) -> MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Whether a Restart has been pressed and is on its way: the build is being put in place, or waits for the Mac's hands, or is in and waits
    /// to open. A feed check that was already running when it was pressed ends after it, and must not take the build's place: the page would
    /// offer Restart again, and a second press would install and open it twice.
    fn pressed(inner: &Inner) -> bool {
        inner.installing.is_some() || matches!(inner.phase, Phase::Waiting(_) | Phase::Restarting(_))
    }

    fn set(&self, phase: Phase) {
        let mut inner = self.lock();
        if Self::pressed(&inner) {
            return;
        }
        inner.problem = None;
        inner.phase = phase;
    }

    pub fn status(&self) -> Status {
        let inner = self.lock();
        if let Some(version) = &inner.installing {
            return Status::Restarting(version.clone());
        }
        match &inner.phase {
            Phase::Current => Status::Current,
            Phase::Downloading { version, percent } => Status::Downloading { version: version.clone(), percent: *percent },
            Phase::Ready(held) => match inner.problem {
                Some(issue) => Status::Stuck { version: held.version.clone(), issue },
                None => Status::Ready(held.version.clone()),
            },
            Phase::Waiting(held) => Status::Waiting(held.version.clone()),
            Phase::Restarting(version) => Status::Waiting(version.clone()),
            Phase::Available { version, .. } => Status::Available(version.clone()),
            Phase::Failed { failure, version } => Status::Failed { failure: *failure, version: version.clone() },
            Phase::Move => Status::Move,
        }
    }

    /// The download page to open for a newer package, when one is known: the only address the app ever hands to the browser for an update.
    /// Also, for a build that couldn't be put in place, the download page of the feed's own host, where the person can get it by hand.
    pub fn download_page(&self) -> Option<Url> {
        let inner = self.lock();
        match &inner.phase {
            Phase::Available { page, .. } => Some(page.clone()),
            Phase::Ready(_) if inner.problem.is_some() => feed::download_page(&self.source.feed),
            _ => None,
        }
    }

    /// Asks the feed now, unless a check just ended (its answer is given again) or one is running (its answer is waited for). A newer build
    /// starts downloading and this answers at once; the download goes on without it. Blocks for as long as the feed takes, at most its timeout.
    pub fn check(self: &Arc<Self>) -> Checked {
        let mut inner = self.lock();
        let started = Instant::now();
        while inner.checking {
            let left = (FEED_TIMEOUT * 2).saturating_sub(started.elapsed());
            if left.is_zero() {
                return Checked::Failed;
            }
            inner = self.ended.wait_timeout(inner, left).unwrap_or_else(PoisonError::into_inner).0;
        }
        if let Some((at, checked)) = inner.last
            && at.elapsed() < self.answers_again
        {
            return checked;
        }
        // What's under way, or what can't be installed from here, isn't asked about again.
        if inner.installing.is_some() {
            return Checked::Newer;
        }
        match &inner.phase {
            Phase::Downloading { .. } | Phase::Waiting(_) | Phase::Restarting(_) | Phase::Failed { failure: Failure::NotWritable, .. } => {
                return Checked::Newer;
            }
            Phase::Move => return Checked::Nothing,
            _ => {}
        }
        inner.checking = true;
        drop(inner);
        let checked = self.read_feed();
        let mut inner = self.lock();
        inner.checking = false;
        inner.last = Some((Instant::now(), checked));
        self.ended.notify_all();
        checked
    }

    /// Whether the last ask is older than `age`: false before the first ask (the watch thread makes it half a minute after the app starts, so a window's
    /// first focus at launch doesn't jump it) and while one is running. Cheap: a lock and a clock, so a window event can ask it first.
    pub fn stale(&self, age: Duration) -> bool {
        let inner = self.lock();
        !inner.checking && inner.last.is_some_and(|(at, _)| at.elapsed() >= age)
    }

    /// Asks the feed on a thread of its own when the last ask is older than `age` (`stale`). Returns whether it started one.
    pub fn check_if_stale(self: &Arc<Self>, age: Duration) -> bool {
        if !self.stale(age) {
            return false;
        }
        let updates = Arc::clone(self);
        std::thread::Builder::new()
            .name(String::from("sylo-update-focus"))
            .spawn(move || {
                let _ = updates.check();
            })
            .is_ok()
    }

    fn read_feed(self: &Arc<Self>) -> Checked {
        let Some(updater) = (self.source.updater)() else {
            return Checked::Failed;
        };
        match tauri::async_runtime::block_on(updater.check()) {
            Err(_) => {
                log::event("update.check_failed", &[]);
                Checked::Failed
            }
            Ok(None) => {
                // The feed offers nothing newer any more: what it withdrew isn't installed, and an old failure is no longer worth saying.
                let mut inner = self.lock();
                if matches!(inner.phase, Phase::Ready(_) | Phase::Available { .. } | Phase::Failed { .. }) {
                    inner.phase = Phase::Current;
                }
                Checked::Nothing
            }
            Ok(Some(update)) => self.offer(update),
        }
    }

    /// A newer build the plugin found and the comparator took: told (a `.deb`), kept if it is the one held, or downloaded if its address is
    /// its release's.
    fn offer(self: &Arc<Self>, update: Update) -> Checked {
        let version = update.version.clone();
        if let Some(page) = &self.source.package {
            self.set(Phase::Available { version, page: page.clone() });
            return Checked::Newer;
        }
        if !(self.source.files)(&self.source.feed, &version, &update.download_url) {
            log::event("update.refused.address", &[]);
            self.set(Phase::Current);
            return Checked::Nothing;
        }
        let mut inner = self.lock();
        if Self::pressed(&inner) {
            return Checked::Newer;
        }
        if let Phase::Ready(held) = &inner.phase {
            // The build held is the feed's: nothing is downloaded again. A newer one is fetched beside it, which stays ready meanwhile, so the
            // line over the window doesn't come and go.
            if held.version == version || inner.fetching.as_deref() == Some(version.as_str()) {
                return Checked::Newer;
            }
            inner.fetching = Some(version);
            drop(inner);
            let updates = Arc::clone(self);
            let started = std::thread::Builder::new().name(String::from("sylo-update-refresh")).spawn(move || updates.refresh(update));
            if started.is_err() {
                self.lock().fetching = None;
            }
            return Checked::Newer;
        }
        inner.phase = Phase::Downloading { version, percent: None };
        drop(inner);
        let updates = Arc::clone(self);
        let started = std::thread::Builder::new().name(String::from("sylo-update-download")).spawn(move || updates.download(update));
        if started.is_err() {
            self.set(Phase::Failed { failure: Failure::Download, version: None });
        }
        Checked::Newer
    }

    /// Downloads `update` and checks it twice, the plugin's way and the system's: the build, ready to install, or why not.
    fn fetch(&self, mut update: Update, timeout: Duration, mut told: impl FnMut(u8)) -> Result<Held, Failure> {
        let version = update.version.clone();
        update.timeout = Some(timeout);
        let mut received: u64 = 0;
        let fetched = tauri::async_runtime::block_on(update.download(
            |chunk, total| {
                received = received.saturating_add(u64::try_from(chunk).unwrap_or(u64::MAX));
                if let Some(total) = total.filter(|total| *total > 0) {
                    // Never 100 until it is checked and held.
                    told(u8::try_from((received.saturating_mul(100) / total).min(99)).unwrap_or(99));
                }
            },
            || {},
        ));
        let archive = fetched.map_err(|error| if signature_refused(&error) { Failure::Signature } else { Failure::Download })?;
        (self.source.vouch)(&archive)?;
        Ok(Held { version, update: Box::new(update), archive })
    }

    fn download(&self, update: Update) {
        let version = update.version.clone();
        match self.fetch(update, DOWNLOAD_TIMEOUT, |now| self.progress(&version, now)) {
            Ok(held) => {
                log::event("update.ready", &[]);
                self.set(Phase::Ready(held));
                let mut inner = self.lock();
                if matches!(inner.phase, Phase::Ready(_)) {
                    inner.ready_since = Some(Instant::now());
                }
            }
            Err(failure) => {
                log::event(failure.event(), &[]);
                self.set(Phase::Failed { failure, version: Some(version) });
            }
        }
    }

    /// A newer build than the one held, fetched while the held one stays ready: it takes the held one's place once it is checked, and a build
    /// that can't be fetched or fails a check leaves the held one as it was.
    fn refresh(&self, update: Update) {
        let version = update.version.clone();
        // a panic in the fetch is a download that failed: `fetching` must not stay set for a version that is no longer being fetched
        let fetched = catch_unwind(AssertUnwindSafe(|| self.fetch(update, DOWNLOAD_TIMEOUT, |_| {}))).unwrap_or(Err(Failure::Download));
        let mut inner = self.lock();
        if inner.fetching.as_deref() == Some(version.as_str()) {
            inner.fetching = None;
        }
        match fetched {
            Ok(held) if matches!(inner.phase, Phase::Ready(_)) && inner.installing.is_none() => {
                log::event("update.ready", &[]);
                inner.problem = None;
                inner.phase = Phase::Ready(held);
            }
            Ok(_) => {}
            Err(failure) => log::event(failure.event(), &[]),
        }
    }

    /// Restart installs the newest build the feed has, not the one that happened to be downloaded when the app opened: a staging build is out
    /// every few minutes, so the held one is often behind, and installing it would only open Sylo on a version that is already out of date. A
    /// newer build is fetched first (a minute or so at most); if the feed can't be read or the build can't be fetched, the held one goes in.
    fn fresher(&self, held: &Held) -> Option<Held> {
        if self.source.package.is_some() {
            return None;
        }
        let updater = (self.source.updater)()?;
        let Ok(Some(update)) = tauri::async_runtime::block_on(updater.check()) else {
            return None;
        };
        if update.version == held.version || !(self.source.files)(&self.source.feed, &update.version, &update.download_url) {
            return None;
        }
        match self.fetch(update, PRESS_WAIT, |_| {}) {
            Ok(newer) => {
                log::event("update.refreshed", &[]);
                Some(newer)
            }
            Err(failure) => {
                log::event(failure.event(), &[]);
                None
            }
        }
    }

    fn progress(&self, version: &str, now: u8) {
        if let Phase::Downloading { version: downloading, percent } = &mut self.lock().phase
            && downloading == version
        {
            *percent = Some(now);
        }
    }

    /// The person's Restart (or Move): installs the held build and opens it, now or once the Mac's hands are done; on a Mac that runs Sylo
    /// from a read-only place, copies it to Applications and opens the copy.
    pub fn install(self: &Arc<Self>) -> Installed {
        let mut inner = self.lock();
        log::event("update.pressed", &[("side", 2)]);
        if inner.installing.is_some() {
            log::event("update.press_ignored", &[]);
            return Installed::Waiting;
        }
        match &inner.phase {
            Phase::Move => {
                drop(inner);
                if self.ops.move_to_applications() {
                    return Installed::Restarting;
                }
                log::event(Failure::Move.event(), &[]);
                Installed::Failed
            }
            Phase::Waiting(_) | Phase::Restarting(_) => Installed::Waiting,
            Phase::Ready(_) if self.ops.busy() => {
                if let Phase::Ready(held) = std::mem::replace(&mut inner.phase, Phase::Current) {
                    inner.phase = Phase::Waiting(held);
                }
                drop(inner);
                self.wait_for_free()
            }
            Phase::Ready(_) => self.install_now(inner, false),
            _ => {
                log::event("update.press_nothing", &[]);
                Installed::Nothing
            }
        }
    }

    /// The held build waits for the Mac's hands to be done (`install_when_free`), on a thread of its own.
    fn wait_for_free(self: &Arc<Self>) -> Installed {
        log::event("update.waiting", &[]);
        let updates = Arc::clone(self);
        let started = std::thread::Builder::new().name(String::from("sylo-update-wait")).spawn(move || updates.install_when_free());
        if started.is_err() {
            self.ready_again();
            return Installed::Failed;
        }
        Installed::Waiting
    }

    /// The build is in place and the Mac's hands are busy: the page is told it waits, and a thread of its own restarts once they are done.
    fn restart_when_free(self: &Arc<Self>, version: &str, quiet: bool) -> Installed {
        {
            let mut inner = self.lock();
            inner.installing = None;
            inner.phase = Phase::Restarting(version.to_string());
        }
        log::event("update.restart_waiting", &[]);
        let updates = Arc::clone(self);
        let started = std::thread::Builder::new().name(String::from("sylo-update-restart")).spawn(move || {
            // an idle install's restart nobody asked for also waits for the person to be done with the host
            while updates.ops.busy() || (quiet && updates.in_use_holds(&updates.lock())) {
                std::thread::sleep(WAIT_STEP);
            }
            updates.open_new(quiet);
        });
        if started.is_err() {
            // without a thread there is nothing to wait with, and a build in place that never opens would only leave the person on the old one
            self.open_new(quiet);
            return Installed::Restarting;
        }
        Installed::Waiting
    }

    /// Opens the build that is in place.
    fn open_new(&self, quiet: bool) {
        if quiet {
            self.ops.restart_quietly();
        } else {
            self.ops.restart();
        }
    }

    /// Whether this computer's agent installs the app (`Ops::agent_installs`), asked as a build of this updater's would go in. Then it doesn't, and
    /// the build is dropped, so the page shows the agent's state alone; `event` says where it stood aside.
    fn left_to_the_agent(&self, inner: &mut Inner, event: &'static str) -> bool {
        if !self.ops.agent_installs() {
            return false;
        }
        log::event(event, &[]);
        if matches!(inner.phase, Phase::Ready(_) | Phase::Waiting(_)) {
            inner.phase = Phase::Current;
        }
        inner.problem = None;
        true
    }

    /// Puts a held build in place and opens it. On failure it is held again, to try once more, with the reason kept for the page to say.
    /// `quiet` is the idle install's: it opens the build unseen, gives way to anything that starts meanwhile (the hands busy, the person back)
    /// instead of waiting for it, and says so in the log.
    fn install_now(self: &Arc<Self>, mut inner: MutexGuard<'_, Inner>, quiet: bool) -> Installed {
        // A Restart reaches this updater while the agent's own update replaces this build, its pid gone: the agent's setup or swap goes in alone.
        if self.left_to_the_agent(&mut inner, if quiet { "update.stood_aside.idle" } else { "update.stood_aside.restart" }) {
            return Installed::Nothing;
        }
        let Phase::Ready(held) = std::mem::replace(&mut inner.phase, Phase::Current) else {
            return Installed::Nothing;
        };
        inner.installing = Some(held.version.clone());
        inner.problem = None;
        drop(inner);
        // Getting the newest build takes up to a couple of minutes, and a panic in it is no reason to lose the build held or to leave
        // `installing` set (every press after it would do nothing at all): the held build goes in instead.
        let newer = catch_unwind(AssertUnwindSafe(|| self.fresher(&held))).unwrap_or_else(|_| {
            log::event("update.fresher_panicked", &[]);
            None
        });
        let held = newer.unwrap_or(held);
        // The Mac's hands may have taken up a call or an Ask in that time, and the restart would end it: the check is made again here.
        let mut inner = self.lock();
        if quiet && (self.ops.busy() || self.in_use_holds(&inner) || self.ops.idle() < self.idle_for) {
            inner.installing = None;
            inner.phase = Phase::Ready(held);
            return Installed::Nothing;
        }
        if self.ops.busy() {
            inner.installing = None;
            inner.phase = Phase::Waiting(held);
            drop(inner);
            return self.wait_for_free();
        }
        inner.installing = Some(held.version.clone());
        drop(inner);
        // A panic in the install is a failure like any other.
        let outcome =
            catch_unwind(AssertUnwindSafe(|| self.ops.install(&held.update, &held.archive))).unwrap_or_else(|_| Err(InstallError::new(InstallIssue::Other)));
        match outcome {
            Ok(()) => {
                log::event(if quiet { "update.installed_idle" } else { "update.installed" }, &[]);
                // the build is in place; a call that began meanwhile is let finish, as the restart would end it: the press is answered now, and the
                // restart (only the restart, the build is in) waits on a thread of its own, like a Restart pressed while the Mac works
                if self.ops.busy() || (quiet && self.in_use_holds(&self.lock())) {
                    return self.restart_when_free(&held.version, quiet);
                }
                self.open_new(quiet);
                Installed::Restarting
            }
            Err(error) => {
                log::event(Failure::Install.event(), &[("issue", error.issue.number()), ("os", u64::from(error.os))]);
                let mut inner = self.lock();
                inner.installing = None;
                inner.problem = Some(error.issue);
                inner.phase = Phase::Ready(held);
                Installed::Failed
            }
        }
    }

    /// The idle install's look: a build that has been ready for `ready_for`, while no input has gone to the app for `idle_for` and the Mac's
    /// hands are free, goes in and opens unseen. A build that couldn't be put in place (`problem`) is left for the person's Restart, so a
    /// failing install isn't tried again every look.
    pub fn install_when_idle(self: &Arc<Self>) -> Installed {
        let mut inner = self.lock();
        let held = matches!(inner.phase, Phase::Ready(_)) && inner.installing.is_none();
        // At every look while a build is held, not only once it is due: a build from before the computer hosted goes at once, not an hour later.
        if held && self.left_to_the_agent(&mut inner, "update.stood_aside.idle") {
            return Installed::Nothing;
        }
        let due = held && inner.problem.is_none() && inner.ready_since.is_some_and(|since| since.elapsed() >= self.ready_for);
        if !due || self.ops.busy() || self.in_use_holds(&inner) || self.ops.idle() < self.idle_for {
            return Installed::Nothing;
        }
        log::event("update.installing_idle", &[]);
        self.install_now(inner, true)
    }

    /// The app is ending: a build that is ready (or whose Restart waits for the Mac's hands, which the ending cuts short anyway) goes in,
    /// and nothing opens. Whatever the system does while quitting must not be held up by a failure, so one only goes in the log.
    pub fn install_on_quit(&self) -> bool {
        let mut inner = self.lock();
        if inner.installing.is_some() {
            return false;
        }
        // On a PC the agent's own setup may be what ends this run, through Restart Manager: a second setup would find the app it installs held open.
        if matches!(inner.phase, Phase::Ready(_) | Phase::Waiting(_)) && self.left_to_the_agent(&mut inner, "update.stood_aside.quit") {
            return false;
        }
        let held = match std::mem::replace(&mut inner.phase, Phase::Current) {
            Phase::Ready(held) | Phase::Waiting(held) => held,
            other => {
                inner.phase = other;
                return false;
            }
        };
        inner.installing = Some(held.version.clone());
        drop(inner);
        log::event("update.installing_on_quit", &[]);
        let outcome = catch_unwind(AssertUnwindSafe(|| self.ops.install_on_quit(&held.update, &held.archive)))
            .unwrap_or_else(|_| Err(InstallError::new(InstallIssue::Other)));
        match outcome {
            Ok(()) => {
                log::event("update.installed_on_quit", &[]);
                true
            }
            Err(error) => {
                log::event(Failure::Install.event(), &[("issue", error.issue.number()), ("os", u64::from(error.os))]);
                false
            }
        }
    }

    fn ready_again(&self) {
        let mut inner = self.lock();
        if let Phase::Waiting(held) = std::mem::replace(&mut inner.phase, Phase::Current) {
            inner.phase = Phase::Ready(held);
        }
    }

    /// A Restart that waits: once the Mac's hands are done, the held build goes in. A check that withdrew it in the meantime ends the wait.
    fn install_when_free(self: &Arc<Self>) {
        loop {
            std::thread::sleep(WAIT_STEP);
            if !matches!(self.lock().phase, Phase::Waiting(_)) {
                return;
            }
            if self.ops.busy() {
                continue;
            }
            self.ready_again();
            let inner = self.lock();
            if matches!(inner.phase, Phase::Ready(_)) {
                self.install_now(inner, false);
            }
            return;
        }
    }
}

/// Whether the plugin refused a download for its signature: the key's, the version's, or one it couldn't read.
fn signature_refused(error: &Error) -> bool {
    matches!(error, Error::Minisign(_) | Error::Base64(_) | Error::SignatureUtf8(_) | Error::MissingSignedVersion | Error::SignedVersionMismatch { .. })
}

#[cfg(windows)]
use authenticode::vouch;
/// The system's own check of a downloaded archive, after the minisign one: the Mac's designated requirement, Windows' publisher.
#[cfg(target_os = "macos")]
use macos::vouch;

/// An AppImage carries no signature the system checks: the channel's key is its one.
#[cfg(not(any(target_os = "macos", windows)))]
const fn vouch(_: &[u8]) -> Result<(), Failure> {
    Ok(())
}

/// Whether this build was packaged as a `.deb`: Tauri's bundler writes the package type into the binary it puts in the package, which is the
/// same value the updater plugin chooses a feed entry by.
fn is_deb() -> bool {
    matches!(bundle_type(), Some(BundleType::Deb))
}

/// The proof feed of a `dev-feed` build: SYLO_DEV_UPDATE_FEED, and only an https address on this machine. Other builds have no such thing.
#[cfg(feature = "dev-feed")]
fn proof_feed() -> Option<Url> {
    let feed = Url::parse(&std::env::var("SYLO_DEV_UPDATE_FEED").ok()?).ok()?;
    let here = matches!(feed.host_str(), Some("127.0.0.1" | "[::1]"));
    (feed.scheme() == "https" && here).then_some(feed)
}

#[cfg(not(feature = "dev-feed"))]
const fn proof_feed() -> Option<Url> {
    None
}

/// The updater plugin, with this build's channel key, or `None` for a build that checks for nothing: then it isn't registered at all.
pub fn plugin<R: Runtime>(identifier: &str) -> Option<TauriPlugin<R, tauri_plugin_updater::Config>> {
    let key = channel::of_this_build(identifier).map(|(_, key)| key).ok().or_else(|| channel::of_owner_build(identifier).map(|(_, key)| key))?;
    Some(tauri_plugin_updater::Builder::new().pubkey(key).build())
}

/// What the running app does around an update.
struct Live {
    handle: AppHandle,
}

impl Ops for Live {
    fn busy(&self) -> bool {
        self.handle.try_state::<Arc<crate::hands::commands::Hands>>().is_some_and(|hands| hands.busy())
    }

    fn in_use(&self) -> bool {
        self.handle.try_state::<Arc<crate::hands::commands::Hands>>().is_some_and(|hands| hands.in_use())
    }

    // Windows' setup ends the app from inside the install: this run's marker goes first (`diagnostics`), and comes back if it didn't.
    fn install(&self, update: &Update, archive: &[u8]) -> Result<(), InstallError> {
        #[cfg(target_os = "windows")]
        crate::diagnostics::leaving(&self.handle);
        let installed = update.install(archive).map_err(|error| install_error_of(&error));
        #[cfg(target_os = "windows")]
        if installed.is_err() {
            crate::diagnostics::staying(&self.handle);
        }
        installed
    }

    // On the Mac, Launch Services opens the new bundle as the permissions' restart does; if it can't, the program starts again itself, which
    // starts the new run before this one ends: this run gives up its marker and its one-instance place first.
    fn restart(&self) {
        #[cfg(target_os = "macos")]
        if crate::hands::relaunch(&self.handle) {
            return;
        }
        crate::diagnostics::leaving(&self.handle);
        crate::instance::leaving();
        self.handle.restart();
    }

    // The Windows setup is told not to open the app again (`restart_after_install`); the Mac's bundle and the AppImage are replaced in place and
    // nothing opens either. Windows' setup ends this run from inside the install, so its marker goes first, as for `install`.
    fn install_on_quit(&self, update: &Update, archive: &[u8]) -> Result<(), InstallError> {
        #[cfg(target_os = "windows")]
        crate::diagnostics::leaving(&self.handle);
        let installed = update.clone().restart_after_install(false).install(archive).map_err(|error| install_error_of(&error));
        #[cfg(target_os = "windows")]
        if installed.is_err() {
            crate::diagnostics::staying(&self.handle);
        }
        installed
    }

    // The Mac opens the new bundle in the background, and with the window hidden if it was; the other systems start the app as they do for any
    // restart (the window is behind what the person works in: it wasn't the one in front for ten minutes).
    fn restart_quietly(&self) {
        #[cfg(target_os = "macos")]
        if crate::hands::relaunch_quietly(&self.handle, crate::window::is_hidden(&self.handle)) {
            return;
        }
        self.restart();
    }

    fn idle(&self) -> Duration {
        // A window left in front reads the system's own idle time; with none (Linux) it is never idle while in front.
        #[cfg(any(target_os = "macos", target_os = "windows"))]
        let input = crate::hands::hid_idle_ms().map(Duration::from_millis);
        #[cfg(not(any(target_os = "macos", target_os = "windows")))]
        let input = None;
        self.handle.try_state::<Arc<Activity>>().map_or(Duration::ZERO, |activity| activity.idle(input))
    }

    fn move_to_applications(&self) -> bool {
        move_to_applications(&self.handle)
    }

    fn agent_installs(&self) -> bool {
        agent_updates(&self.handle.config().identifier, &self.handle.package_info().version.to_string())
    }
}

/// The window `event` happened to, told to the updater: a window that is in front is being used. Called for every window event.
pub fn window_event(handle: &AppHandle, event: &tauri::WindowEvent) {
    if let tauri::WindowEvent::Focused(focused) = event
        && let Some(activity) = handle.try_state::<Arc<Activity>>()
    {
        activity.focus(*focused);
        // coming to the front asks the feed again when the last ask is old, so a window that was away over a release shows it at once
        // the cheap look first: the agent's files are read only for a window that would ask
        if *focused
            && let Some(updates) = handle.try_state::<Arc<Updates>>()
            && updates.stale(updates.cadence.focus_stale)
            && !updates.ops.agent_installs()
        {
            updates.check_if_stale(updates.cadence.focus_stale);
        }
    }
}

/// The app is ending: a build that is ready goes in, and nothing opens (`Updates::install_on_quit`).
pub fn quit(handle: &AppHandle) {
    if let Some(updates) = handle.try_state::<Arc<Updates>>() {
        updates.install_on_quit();
    }
}

#[cfg(target_os = "macos")]
use macos::move_to_applications;

/// Only a Mac app runs from a place it can't update itself in.
#[cfg(not(target_os = "macos"))]
const fn move_to_applications(_: &AppHandle) -> bool {
    false
}

/// Starts updating where this build can: a channel with its key, the channel's identity, and on a Mac a signature with a team (an ad hoc
/// build's designated requirement is that one build, which no update could meet). Otherwise the app asks nothing, says why once in its log, and
/// the page is told there is no update to speak of.
pub fn begin(handle: &AppHandle) {
    // What the update does is kept in a file of this computer's own logs too, so a press of Restart that did nothing leaves a line to read.
    if let Ok(folder) = handle.path().app_log_dir() {
        log::keep_updates(folder.join("update.log"));
    }
    // The setups earlier updates ran, which the updater leaves in the temporary folder, go first, on a thread of their own.
    #[cfg(windows)]
    clear_leftovers(handle.package_info().name.clone());
    // A channel's build, or the owner's dev app (a developer's build with a feed compiled in, `channel::of_owner_build`).
    let identifier = handle.config().identifier.clone();
    let (name, channel_feed, key) = match (channel::of_this_build(&identifier), channel::of_owner_build(&identifier)) {
        (Ok((channel, key)), _) => (channel.name, channel.feed, key),
        (Err(_), Some((feed, key))) => (channel::OWNER_CHANNEL, feed, key),
        (Err(off), None) => {
            log::event(off.event(), &[]);
            return;
        }
    };
    #[cfg(target_os = "macos")]
    if !macos::signed_by_a_team() {
        log::event("update.off.not_signed_by_a_team", &[]);
        return;
    }
    if authenticode::checks_nothing() {
        log::event("update.publisher_check_off", &[]);
    }
    let Some(feed) = proof_feed().or_else(|| Url::parse(channel_feed).ok()) else {
        return;
    };
    let package = if is_deb() {
        let Some(page) = feed::download_page(&feed) else {
            return;
        };
        Some(page)
    } else {
        None
    };
    let source = Source::new(handle, name, feed, key, package);
    let updates = Arc::new(Updates::new(source, Arc::new(Live { handle: handle.clone() })));
    handle.manage(Arc::new(Activity::default()));
    handle.manage(Arc::clone(&updates));
    // On a computer that hosts, the agent installs updates itself; on a Mac the window follows it onto the new build (`host`), and on a PC the new build's
    // setup ends the window and the new agent opens it again after a press of Restart.
    #[cfg(target_os = "macos")]
    host::follow(handle);
    #[cfg(target_os = "macos")]
    if macos::on_a_read_only_volume() {
        log::event("update.move_to_applications", &[]);
        updates.set(Phase::Move);
        return;
    }
    #[cfg(target_os = "linux")]
    if !is_deb() && !appimage_writable() {
        log::event(Failure::NotWritable.event(), &[]);
        updates.set(Phase::Failed { failure: Failure::NotWritable, version: None });
        return;
    }
    watch(updates);
    #[cfg(target_os = "macos")]
    add_menu_item(handle);
}

/// Removes the setups the window's earlier updates left in this person's temporary folder (`leftovers`), and says how many went.
#[cfg(windows)]
fn clear_leftovers(product: String) {
    let _ = std::thread::Builder::new().name(String::from("sylo-update-leftovers")).spawn(move || {
        let removed = leftovers::clear(&std::env::temp_dir(), &product);
        if removed > 0 {
            log::event("update.leftovers_removed", &[("count", u64::try_from(removed).unwrap_or(u64::MAX))]);
        }
    });
}

/// Whether the AppImage this runs as can be replaced: the plugin moves it aside in its own folder, so that folder must take a new file.
#[cfg(target_os = "linux")]
fn appimage_writable() -> bool {
    let Some(folder) = std::env::var_os("APPIMAGE").map(std::path::PathBuf::from).and_then(|image| image.parent().map(std::path::Path::to_path_buf)) else {
        return false;
    };
    let probe = folder.join(format!(".sylo-update-probe-{}", std::process::id()));
    let made = std::fs::OpenOptions::new().write(true).create_new(true).open(&probe).is_ok();
    if made {
        let _ = std::fs::remove_file(&probe);
    }
    made
}

/// The checks, on a thread of their own: the first soon after the app starts, then every half hour, for as long as the app runs (and when the window comes to the front, if the last ask is ten minutes old); none while
/// this computer's agent installs the app (`Ops::agent_installs`). And a second thread for the idle install (`Updates::install_when_idle`).
fn watch(updates: Arc<Updates>) {
    let idle = Arc::clone(&updates);
    let cadence = updates.cadence;
    let _ = std::thread::Builder::new().name(String::from("sylo-updates-idle")).spawn(move || {
        loop {
            std::thread::sleep(cadence.idle_look);
            idle.install_when_idle();
        }
    });
    // A failure to start the thread leaves the app as it was: it checks only when asked.
    let _ = std::thread::Builder::new().name(String::from("sylo-updates")).spawn(move || {
        std::thread::sleep(cadence.first_check);
        loop {
            if !updates.ops.agent_installs() {
                updates.check();
            }
            std::thread::sleep(cadence.every);
        }
    });
}

/// Whether this computer's agent installs the app's updates itself, for a window running `running` (`host::installs`), so the window's updater stands aside.
#[cfg(any(target_os = "macos", target_os = "windows"))]
pub fn agent_updates(identifier: &str, running: &str) -> bool {
    host::installs(identifier, running)
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
pub const fn agent_updates(_: &str, _: &str) -> bool {
    false
}

/// Check for Updates… in the Mac's app menu, under About: it shows the window and tells the page, which asks and shows the answer in Settings.
#[cfg(target_os = "macos")]
fn add_menu_item(handle: &AppHandle) {
    use tauri::menu::{Menu, MenuItem, MenuItemKind};
    let added = (|| -> tauri::Result<()> {
        let menu = Menu::default(handle)?;
        let item = MenuItem::with_id(handle, CHECK_MENU, crate::hands::copy::template("menu.check_updates"), true, None::<&str>)?;
        if let Some(MenuItemKind::Submenu(app)) = menu.items()?.into_iter().next() {
            app.insert(&item, 1)?;
        }
        handle.set_menu(menu)?;
        Ok(())
    })();
    if added.is_err() {
        log::event("update.menu_unavailable", &[]);
        return;
    }
    handle.on_menu_event(|handle, event| {
        if event.id().as_ref() == CHECK_MENU {
            crate::window::on(handle, crate::window::Event::Open);
            if let Some(window) = handle.get_webview_window("main") {
                let _ = window.eval(CHECK_EVENT);
            }
        }
    });
}

/// The copy keys this module shows.
#[cfg(test)]
pub(crate) fn copy_keys() -> Vec<(String, Vec<&'static str>)> {
    vec![(String::from("menu.check_updates"), Vec::new())]
}

#[cfg(test)]
mod tests;
