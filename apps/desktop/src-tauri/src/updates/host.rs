//! The window's side of updates on a computer that hosts your Sylo, where the agent installs the app itself (`home::update`; home spec, rule 49):
//!
//! - **The page's update commands go to the agent.** `update_state` reads what the agent says (`home/update/status.json`), `update_check`
//!   leaves it the person's Check and waits for its answer, and `update_install` (Restart) leaves it the person's press, which the agent takes
//!   at once, its drain first. Where the agent can't replace the app (it says `not_writable`) or isn't running, with no update of its own under
//!   way over this build, the window updates as on any other computer, Restart and all. While the agent restarts onto a build that replaces
//!   this one, the commands stay its, so a press then never lands on the window's updater, which would do nothing.
//! - **A press reads as under way until the window goes** (`state`): from the ask the agent hasn't taken yet, through its check, drain and swap,
//!   to the new build on disk, the page is told `restarting` (or `waiting` while your Sylo finishes a run first), and a second press asks
//!   nothing more. A press that comes to nothing reads as the agent says it (up to date, or failed and why), and Restart comes back.
//! - **The window's own updater installs nothing there** (`installs`): it asks no feed, goes in neither as the app quits nor when it is idle, and
//!   drops a build it downloaded before the computer hosted, so only the agent's state shows. That holds while the agent's own update replaces
//!   the build the window runs too: a PC's setup ends the window through Restart Manager after the agent has ended, so the pid `status.json`
//!   names is gone by then, and a second setup of the window's would find the app it installs held open by the window the new agent reopens.
//! - **A Mac's window follows the agent onto the new build** (`follow`). Once the bundle on disk is another version than the one this window runs, the
//!   window opens it again, without a press, but only at a moment nothing is cut short: the Mac's hands idle (no call, no Ask, none of their
//!   sheets or pickers), none of the home's own sheets open, and no keyboard or mouse input for two minutes, so nobody is typing or answering
//!   an approval. Otherwise it waits for the next such moment. When the person pressed Restart for that version (the agent's record says so, or
//!   said so while this window looked), they're at the Mac waiting for it: the window looks every two seconds and opens it as soon as it is in
//!   place, with no wait for idle. A press the agent never took on changes nothing for a later quiet install. A PC's
//!   needs nothing of the kind: the new build's setup ends the window, and the new agent opens it again when the person pressed Restart
//!   (`home::update::setup`).

#[cfg(target_os = "macos")]
use std::path::Path;
#[cfg(target_os = "macos")]
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use serde_json::{Value, json};
#[cfg(target_os = "macos")]
use tauri::{AppHandle, Manager};

use crate::home::Places;
use crate::home::update::record::{Asked, Code, Files, Phase, Shown};
use crate::home::update::version::without_build;

/// How long `update_check` waits for the agent's answer: its feed's own timeout, and a tick.
const CHECK_WAIT: Duration = Duration::from_secs(40);
/// How often the window looks at the bundle on disk, and how often while a Restart the person pressed is under way.
#[cfg(target_os = "macos")]
const LOOK_EVERY: Duration = Duration::from_secs(30);
#[cfg(target_os = "macos")]
const LOOK_PRESSED: Duration = Duration::from_secs(2);
/// How long nobody has touched the Mac before the window opens itself again.
#[cfg(target_os = "macos")]
const UNTOUCHED: Duration = Duration::from_secs(2 * 60);

/// This window's press of Restart, on a computer whose agent installs the app. Both halves end once the press came to nothing (`state`).
pub struct Press {
    /// Pressed: the window looks for the agent's update every two seconds (`follow`), so it sees the agent's record of it.
    asked: AtomicBool,
    /// The agent's record showed the press replacing this window's build: the window opens the new build as soon as it is in place, however long
    /// the agent's next start took to clear its record. A press the agent never took on never gets here, so a later quiet install still waits.
    taken: AtomicBool,
}

impl Press {
    pub const fn none() -> Self {
        Self { asked: AtomicBool::new(false), taken: AtomicBool::new(false) }
    }

    fn ask(&self) {
        self.asked.store(true, Ordering::SeqCst);
    }

    #[cfg(any(target_os = "macos", test))]
    fn asked(&self) -> bool {
        self.asked.load(Ordering::SeqCst)
    }

    fn take(&self) {
        self.taken.store(true, Ordering::SeqCst);
    }

    fn taken(&self) -> bool {
        self.taken.load(Ordering::SeqCst)
    }

    fn end(&self) {
        self.asked.store(false, Ordering::SeqCst);
        self.taken.store(false, Ordering::SeqCst);
    }
}

/// The window's own press.
pub static PRESS: Press = Press::none();

/// The agent's update files on this computer, while it hosts and its agent says it updates the app, or its own update replaces `running`, the
/// build this window runs: the agent answers the page's update commands. `None` where the window's own updater does.
pub fn owned(identifier: &str, running: &str) -> Option<Files> {
    owned_in(&Places::of(identifier)?, running)
}

fn owned_in(places: &Places, running: &str) -> Option<Files> {
    hosting(places).filter(|files| answers(files) || replacing(files, running))
}

/// Whether this computer's agent installs the app, so the window's updater, running the build `running`, installs nothing (`installs_in`).
pub fn installs(identifier: &str, running: &str) -> bool {
    Places::of(identifier).is_some_and(|places| installs_in(&places, running))
}

/// Whether the agent of the home at `places` installs the app: it hosts, and its agent runs and can replace the app (`owned`), or its own update
/// is replacing `running`, the build the window runs.
pub fn installs_in(places: &Places, running: &str) -> bool {
    hosting(places).is_some_and(|files| answers(&files) || replacing(&files, running))
}

/// The agent's update files, where this computer hosts.
fn hosting(places: &Places) -> Option<Files> {
    places.device().exists().then(|| Files::under(places.root()))
}

/// Whether the agent says it updates the app, and is alive to.
fn answers(files: &Files) -> bool {
    files.shown().is_some_and(|shown| crate::home::supervise::alive(shown.pid) && shown.code != Some(Code::NotWritable))
}

/// Whether the agent's own update is replacing `running` (without its build metadata, as the agent records it), from the record's writing before the
/// setup or the swap until the agent's next start finishes it. Not a build on probation: if its agent never starts, the window's updater is its way on.
fn replacing(files: &Files, running: &str) -> bool {
    let running = without_build(running);
    files.record().pending.is_some_and(|pending| pending.from == running)
}

/// What the page is told of the agent's update, in the window updater's own words (`Status::json`).
pub fn state_of(shown: &Shown) -> Value {
    let version = shown.version.clone();
    match shown.phase {
        Phase::Current => json!({"state": "current"}),
        Phase::Downloading => json!({"state": "downloading", "version": version, "percent": null}),
        Phase::Ready => json!({"state": "ready", "version": version}),
        // Your Sylo finishes a run before the agent installs: not the Mac's hands, which the window updater's own `waiting` is about.
        Phase::Waiting => json!({"state": "waiting", "version": version, "on": "sylo"}),
        Phase::Installing => json!({"state": "restarting", "version": version}),
        Phase::Failed => {
            let code = match shown.code {
                Some(Code::Signature) => "signature",
                Some(Code::Publisher) => "publisher",
                Some(Code::Install) => "install",
                Some(Code::NotWritable) => "not_writable",
                Some(Code::Download | Code::Component) | None => "download",
            };
            json!({"state": "failed", "code": code, "version": version})
        }
    }
}

/// One of the page's update commands, answered by the agent: `state`, `check` or `install`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Command {
    State,
    Check,
    Install,
}

/// The window that asks: the build it runs, its press (`PRESS`, a test's own), and whether the app on disk is no longer its build (a Mac's
/// swap done).
pub struct Here<'a> {
    pub running: &'a str,
    pub press: &'a Press,
    pub moved: bool,
}

/// What the page is told of the update, with a press under way read as one (`restarting`) until the window goes: the agent's update replacing
/// this build, the new build on disk after this window's press the agent took on, the press not yet taken, or the agent's own `Installing`. A
/// press that came to nothing (the agent says it is current, or failed) ends this window's.
pub fn state(files: &Files, here: &Here<'_>) -> Value {
    let shown = files.shown();
    let version = shown.as_ref().and_then(|shown| shown.version.clone());
    if let Some(pending) = files.record().pending.filter(|pending| pending.from == without_build(here.running)) {
        if pending.pressed {
            here.press.take();
        }
        return json!({"state": "restarting", "version": pending.to});
    }
    if here.moved && here.press.taken() {
        return json!({"state": "restarting", "version": version});
    }
    if files.ask() == Some(Asked::Install) {
        return json!({"state": "restarting", "version": version});
    }
    let Some(shown) = shown else {
        return json!({"state": "current"});
    };
    if matches!(shown.phase, Phase::Current | Phase::Failed) {
        here.press.end();
    }
    state_of(&shown)
}

/// The command's answer, as the window's updater gives it, from the agent's files.
pub fn answer(files: &Files, command: Command, now_ms: u64, here: &Here<'_>) -> Value {
    let shown = files.shown();
    match command {
        Command::State => state(files, here),
        Command::Install => {
            // The agent's own update already replaces this build: the press asks nothing more, and the window opens the new build at once.
            if state(files, here)["state"] == "restarting" {
                here.press.ask();
                crate::hands::log::event("update.pressed", &[("side", 1), ("under_way", 1)]);
                return json!({"waiting": true});
            }
            match files.put_ask(Asked::Install, now_ms) {
                Ok(()) => {
                    here.press.ask();
                    crate::hands::log::event("update.pressed", &[("side", 1), ("under_way", 0)]);
                    json!({"waiting": true})
                }
                Err(_) => {
                    crate::hands::log::event("update.press_failed", &[("side", 1)]);
                    json!({"unavailable": true})
                }
            }
        }
        Command::Check => {
            // A press under way answers it: the agent takes no Check before it, nor while it drains and installs, so none would be answered.
            let now = state(files, here);
            if now["state"] == "restarting" || now["state"] == "waiting" {
                let mut answer = now;
                answer["checked"] = json!("newer");
                return answer;
            }
            let before = shown.map_or(0, |shown| shown.checks);
            if files.put_ask(Asked::Check, now_ms).is_err() {
                return json!({"unavailable": true});
            }
            let started = Instant::now();
            while started.elapsed() < CHECK_WAIT {
                std::thread::sleep(Duration::from_millis(500));
                if let Some(after) = files.shown().filter(|after| after.checks > before) {
                    let mut answer = state_of(&after);
                    let found = matches!(after.phase, Phase::Downloading | Phase::Ready | Phase::Waiting | Phase::Installing);
                    answer["checked"] = json!(if after.phase == Phase::Failed {
                        "failed"
                    } else if found {
                        "newer"
                    } else {
                        "none"
                    });
                    return answer;
                }
            }
            let mut answer = files.shown().as_ref().map_or_else(|| json!({"state": "current"}), state_of);
            answer["checked"] = json!("failed");
            answer
        }
    }
}

/// Whether the app on disk is no longer the build this window runs: a Mac's swap is done.
#[cfg(target_os = "macos")]
pub fn moved(running: &str) -> bool {
    super::this_bundle().and_then(|bundle| super::bundle_version(&bundle)).is_some_and(|installed| installed != running)
}

/// A PC's setup ends the window instead: nothing on disk is followed.
#[cfg(not(target_os = "macos"))]
pub const fn moved(_: &str) -> bool {
    false
}

/// Why the window opens the build the agent put in place: the person pressed Restart for it, or a quiet moment's.
#[cfg(target_os = "macos")]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Follow {
    Pressed,
    Quiet,
}

#[cfg(target_os = "macos")]
impl Follow {
    /// Its number in the window's log.
    const fn number(self) -> u64 {
        match self {
            Self::Pressed => 1,
            Self::Quiet => 2,
        }
    }
}

/// Whether the window may open itself again now, for `follow`: hands idle and no sheet of the home's; for a quiet moment's build, nobody at the Mac
/// for two minutes too. Whoever pressed Restart is at the Mac and waiting for it.
#[cfg(target_os = "macos")]
pub fn free_to_relaunch(follow: Follow, hands_busy: bool, sheet_open: bool, idle: Option<Duration>) -> bool {
    !hands_busy && !sheet_open && (follow == Follow::Pressed || idle.is_some_and(|idle| idle >= UNTOUCHED))
}

/// What the window running `running` follows onto at `places`, the app's bundle at `bundle`: nothing while the computer doesn't host or the bundle
/// holds this window's own version (so it opens only after the swap); `Pressed` when the agent's update to the version on disk was the person's
/// press, as its record says until its next start commits it, or as this window saw it say (`taken`) before that.
#[cfg(target_os = "macos")]
pub fn following(places: &Places, bundle: &Path, running: &str, taken: bool) -> Option<Follow> {
    let files = hosting(places)?;
    let installed = super::bundle_version(bundle).filter(|installed| installed != running)?;
    let pressed = taken || files.record().pending.is_some_and(|pending| pending.pressed && pending.to == without_build(&installed));
    Some(if pressed { Follow::Pressed } else { Follow::Quiet })
}

/// Whether the agent's record says a Restart the person pressed is replacing `running`, from before its swap until its next start commits it.
#[cfg(target_os = "macos")]
fn recorded_press(places: &Places, running: &str) -> bool {
    hosting(places).is_some_and(|files| files.record().pending.is_some_and(|pending| pending.pressed && pending.from == without_build(running)))
}

/// Whether a Restart the person pressed is under way over `running`, so the window looks every two seconds: pressed in this window, or the
/// agent's record says so.
#[cfg(target_os = "macos")]
fn press_under_way(places: &Places, running: &str, asked: bool) -> bool {
    asked || recorded_press(places, running)
}

/// One look of `follow`: the agent's record of this window's press is kept (`Press::take`) while the window sees it, then what it follows onto.
#[cfg(target_os = "macos")]
fn look(places: &Places, bundle: &Path, running: &str, press: &Press) -> Option<Follow> {
    if recorded_press(places, running) {
        press.take();
    }
    following(places, bundle, running, press.taken())
}

/// Watches, while the app runs, for the agent having put another build in place of this one, and opens it at the first free moment.
#[cfg(target_os = "macos")]
pub fn follow(handle: &AppHandle) {
    let handle = handle.clone();
    let _ = std::thread::Builder::new().name(String::from("sylo-update-follow")).spawn(move || {
        let running = handle.package_info().version.to_string();
        let identifier = handle.config().identifier.clone();
        let mut looked = Instant::now();
        loop {
            std::thread::sleep(LOOK_PRESSED);
            let Some(places) = Places::of(&identifier) else { continue };
            if !press_under_way(&places, &running, PRESS.asked()) && looked.elapsed() < LOOK_EVERY {
                continue;
            }
            looked = Instant::now();
            let Some(follow) = super::this_bundle().and_then(|bundle| look(&places, &bundle, &running, &PRESS)) else { continue };
            let busy = handle.try_state::<Arc<crate::hands::commands::Hands>>().is_some_and(|hands| hands.busy());
            if free_to_relaunch(follow, busy, crate::home::commands::sheet_open(), crate::hands::hid_idle_ms().map(Duration::from_millis)) {
                crate::hands::log::event("update.follow", &[("why", follow.number())]);
                // Whoever pressed Restart is at the Mac and waiting for it; a quiet moment's build opens unseen, as the window's own quiet
                // restart does: in the background, and with the window closed if it was.
                let reopened = match follow {
                    Follow::Pressed => crate::hands::relaunch(&handle),
                    Follow::Quiet => crate::hands::relaunch_quietly(&handle, crate::window::is_hidden(&handle)),
                };
                if reopened {
                    return;
                }
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::{Command, Here, Press, answer, owned_in, state, state_of};
    use crate::hands::testing::TempDir;
    use crate::home::update::record::{Asked, Code, Files, Phase, Shown};

    fn shown(phase: Phase, code: Option<Code>) -> Shown {
        Shown { phase, version: Some(String::from("0.0.0-staging.9")), code, checks: 0, pid: std::process::id() }
    }

    #[test]
    fn the_agents_state_reads_as_the_window_updaters_own() {
        assert_eq!(state_of(&shown(Phase::Ready, None)), json!({"state": "ready", "version": "0.0.0-staging.9"}));
        assert_eq!(state_of(&shown(Phase::Waiting, None))["state"], "waiting");
        assert_eq!(state_of(&shown(Phase::Failed, Some(Code::Component)))["code"], "download");
        assert_eq!(state_of(&shown(Phase::Failed, Some(Code::Signature)))["code"], "signature");
    }

    #[test]
    fn the_agent_installs_here_while_it_answers_or_its_own_update_replaces_the_build_the_window_runs() {
        use super::installs_in;
        use crate::updates::testing::{Home, ended};
        // A PC's staging build knows itself with its run stamped again as build metadata; the agent records it without.
        let (running, recorded, newer) = ("0.0.0-staging.2499+2499", "0.0.0-staging.2499", "0.0.0-staging.2507");
        let (_agent, gone) = ended();
        let here = std::process::id();

        let home = Home::hosting("update-host-installs");
        assert!(!installs_in(&home.places, running), "nothing of the agent's yet: the window updates as it always has");
        home.shown(here, None);
        assert!(installs_in(&home.places, running), "the agent runs and says it updates the app");
        home.shown(here, Some(Code::NotWritable));
        assert!(!installs_in(&home.places, running), "it can't replace the app: the window does");
        home.shown(gone, None);
        assert!(!installs_in(&home.places, running), "the agent isn't running");
        home.pending(recorded, newer);
        assert!(installs_in(&home.places, running), "its own update replaces this build, its process gone: its setup is what ends the window");
        assert!(installs_in(&home.places, recorded));
        assert!(!installs_in(&home.places, "0.0.0-staging.2498+2498"), "an update from another build replaces nothing of this window's");
        assert!(!installs_in(&home.places, "0.0.0-staging.2507+2507"), "the build it installs keeps the window's, its way on if its agent never starts");
        home.shown(here, Some(Code::NotWritable));
        assert!(installs_in(&home.places, running), "an update under way over this build is the agent's, whatever it said before");

        let once = Home::hosted_once("update-host-hosted-once");
        once.shown(here, None).pending(recorded, newer);
        assert!(!installs_in(&once.places, running), "a computer that no longer hosts updates as any other");
    }

    fn here<'a>(running: &'a str, press: &'a Press, moved: bool) -> Here<'a> {
        Here { running, press, moved }
    }

    #[test]
    fn restart_is_left_for_the_agent_and_never_installs_from_the_window() {
        let dir = TempDir::new("update-host-window");
        let files = Files::under(dir.path());
        let press = Press::none();
        assert_eq!(answer(&files, Command::Install, 1, &here("0.0.0-staging.9", &press, false)), json!({"waiting": true}));
        assert!(press.asked(), "the window remembers the press");
        assert!(!press.taken(), "not yet the agent's");
        assert_eq!(files.take_ask(), Some(Asked::Install));
        assert_eq!(files.take_ask(), None, "taken once");
    }

    #[test]
    fn a_press_reads_as_restarting_from_the_ask_to_the_new_build_and_a_second_press_asks_nothing() {
        use crate::updates::testing::{Home, ended};
        let (running, newer) = ("0.0.0-staging.2502", "0.0.0-staging.2510");
        let home = Home::hosting("update-host-press");
        let files = Files::under(home.places.root());
        let press = Press::none();
        let at = here(running, &press, false);
        files.show(&Shown { version: Some(String::from(newer)), ..shown(Phase::Ready, None) });
        assert_eq!(state(&files, &at), json!({"state": "ready", "version": newer}));

        assert_eq!(answer(&files, Command::Install, 1, &at), json!({"waiting": true}));
        assert_eq!(state(&files, &at)["state"], "restarting", "the ask not yet taken: no Restart to press again");
        assert_eq!(answer(&files, Command::Install, 2, &at), json!({"waiting": true}));
        assert_eq!(files.take_ask(), Some(Asked::Install), "one ask, taken once");

        // The agent took it: finishing a run first, then installing.
        files.show(&Shown { version: Some(String::from(newer)), ..shown(Phase::Waiting, None) });
        assert_eq!(state(&files, &at), json!({"state": "waiting", "version": newer, "on": "sylo"}));
        files.show(&Shown { version: Some(String::from(newer)), ..shown(Phase::Installing, None) });
        assert_eq!(state(&files, &at), json!({"state": "restarting", "version": newer}));
        assert_eq!(files.ask(), None, "a press now leaves no second ask");
        answer(&files, Command::Install, 3, &at);
        assert_eq!(files.ask(), None);

        // The agent ended and its next start hasn't written anything yet: its update still answers, as restarting.
        let (_agent, gone) = ended();
        files.show(&Shown { version: Some(String::from(newer)), pid: gone, ..shown(Phase::Installing, None) });
        home.pressed(running, newer);
        assert!(owned_in(&home.places, running).is_some(), "the press never lands on the window's updater while the agent restarts");
        assert_eq!(state(&files, &at), json!({"state": "restarting", "version": newer}));
        assert!(press.taken(), "the agent's record of the press, seen");

        // Committed: the record is clear, the new agent says it is current, and the new build is on disk for this window.
        home.committed();
        files.show(&shown(Phase::Current, None));
        assert_eq!(state(&files, &here(running, &press, true))["state"], "restarting", "until the window goes");
        assert!(press.asked() && press.taken());
    }

    /// A press the agent never took on (the page calls it lost and brings Restart back) leaves nothing that a later quiet install over this build
    /// reads as the person's: the page isn't told it is restarting, and a Mac's window still waits for nobody at the Mac.
    #[test]
    fn a_press_the_agent_never_took_on_leaves_a_later_quiet_install_as_quiet() {
        use crate::updates::testing::Home;
        let (running, newer) = ("0.0.0-staging.2502", "0.0.0-staging.2510");
        let home = Home::hosting("update-host-lost");
        let files = Files::under(home.places.root());
        let press = Press::none();
        files.show(&Shown { version: Some(String::from(newer)), ..shown(Phase::Ready, None) });
        answer(&files, Command::Install, 1, &here(running, &press, false));
        // The ask went with an agent that ended before it acted on it, and the one after says the build is ready again.
        files.take_ask();
        assert_eq!(state(&files, &here(running, &press, false))["state"], "ready", "lost: the page brings Restart back");

        // Later, a quiet moment's install of the same build: no press in the record.
        home.pending(running, newer);
        assert!(!press.taken());
        #[cfg(target_os = "macos")]
        {
            use super::{Follow, look};
            let app = home.places.root().join("Applications/Sylo.app");
            std::fs::create_dir_all(app.join("Contents")).expect("a bundle");
            let plist = format!(
                "<?xml version=\"1.0\" encoding=\"UTF-8\"?><plist version=\"1.0\"><dict><key>CFBundleShortVersionString</key><string>{newer}</string></dict></plist>"
            );
            std::fs::write(app.join("Contents/Info.plist"), plist).expect("its Info.plist");
            assert_eq!(look(&home.places, &app, running, &press), Some(Follow::Quiet), "it waits for nobody at the Mac");
        }
        home.committed();
        files.show(&shown(Phase::Current, None));
        assert_eq!(state(&files, &here(running, &press, true)), json!({"state": "current"}), "never restarting for a press that was lost");
        assert!(!press.asked(), "and the press is over");
    }

    /// A Check while a press is under way is answered at once: the agent takes no Check before the press, nor while it drains and installs.
    #[test]
    fn a_check_while_a_press_is_under_way_is_answered_at_once() {
        let dir = TempDir::new("update-host-check-pressed");
        let files = Files::under(dir.path());
        let press = Press::none();
        let at = here("0.0.0-staging.9", &press, false);
        files.show(&shown(Phase::Ready, None));
        answer(&files, Command::Install, 1, &at);
        let started = std::time::Instant::now();
        let checked = answer(&files, Command::Check, 2, &at);
        assert!(started.elapsed() < std::time::Duration::from_secs(5), "no wait for a check nobody takes");
        assert_eq!(checked["state"], "restarting");
        assert_eq!(checked["checked"], "newer");
        assert_eq!(files.ask(), Some(Asked::Install), "the press is still the ask");

        // Taken: the agent drains, then installs, and asks nothing of the feed meanwhile.
        files.take_ask();
        files.show(&shown(Phase::Waiting, None));
        let checked = answer(&files, Command::Check, 3, &at);
        assert_eq!((checked["state"].clone(), checked["checked"].clone()), (json!("waiting"), json!("newer")));
        files.show(&shown(Phase::Installing, None));
        assert_eq!(answer(&files, Command::Check, 4, &at)["checked"], "newer");
        assert_eq!(files.ask(), None, "no Check left for an agent that is going");
    }

    #[test]
    fn a_press_that_comes_to_nothing_says_so_and_restart_comes_back() {
        let dir = TempDir::new("update-host-nothing");
        let files = Files::under(dir.path());
        let press = Press::none();
        let at = here("0.0.0-staging.9", &press, false);
        files.show(&shown(Phase::Ready, None));
        answer(&files, Command::Install, 1, &at);
        files.take_ask();
        files.show(&Shown { version: None, ..shown(Phase::Current, None) });
        assert_eq!(state(&files, &at), json!({"state": "current"}), "nothing was staged after all: up to date");
        assert!(!press.asked(), "the press is over: a quiet install later doesn't open the window mid-sentence");

        answer(&files, Command::Install, 2, &at);
        files.take_ask();
        files.show(&shown(Phase::Failed, Some(Code::Download)));
        assert_eq!(state(&files, &at)["code"], "download", "the feed out of reach, said");
        assert!(!press.asked());
    }

    #[test]
    fn a_check_or_a_refusal_never_overwrites_a_press_not_yet_taken() {
        let dir = TempDir::new("update-host-ask-kept");
        let files = Files::under(dir.path());
        files.put_ask(Asked::Install, 1).expect("the press");
        files.put_ask(Asked::Check, 2).expect("a check");
        files.put_ask(Asked::Needed, 3).expect("the window refused as too old");
        assert_eq!(files.take_ask(), Some(Asked::Install));
        files.put_ask(Asked::Check, 4).expect("a check");
        files.put_ask(Asked::Install, 5).expect("a press over a check");
        assert_eq!(files.take_ask(), Some(Asked::Install));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn the_window_opens_the_new_build_only_when_nothing_is_cut_short() {
        use super::{Follow, free_to_relaunch};
        use std::time::Duration;
        let long = Some(Duration::from_secs(600));
        let typing = Some(Duration::from_secs(30));
        assert!(free_to_relaunch(Follow::Quiet, false, false, long));
        assert!(!free_to_relaunch(Follow::Quiet, true, false, long), "the hands are working, or a sheet of theirs is up");
        assert!(!free_to_relaunch(Follow::Quiet, false, true, long), "a sheet of the home's is up");
        assert!(!free_to_relaunch(Follow::Quiet, false, false, typing), "someone is typing or answering an approval");
        assert!(!free_to_relaunch(Follow::Quiet, false, false, None));
        // The person pressed Restart: they're at the Mac, waiting for it.
        assert!(free_to_relaunch(Follow::Pressed, false, false, typing));
        assert!(free_to_relaunch(Follow::Pressed, false, false, None));
        assert!(!free_to_relaunch(Follow::Pressed, true, false, None), "the hands' work is still never cut short");
        assert!(!free_to_relaunch(Follow::Pressed, false, true, None), "nor a sheet of the home's");
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn a_pressed_restart_is_followed_once_the_swap_put_its_version_on_disk_and_any_other_waits_for_a_quiet_moment() {
        use super::{Follow, following, press_under_way};
        use crate::updates::testing::Home;
        /// A bundle whose Info.plist names `version`, as a build's does.
        fn bundle(at: &std::path::Path, version: &str) {
            std::fs::create_dir_all(at.join("Contents")).expect("a bundle");
            let plist = format!(
                "<?xml version=\"1.0\" encoding=\"UTF-8\"?><plist version=\"1.0\"><dict><key>CFBundleShortVersionString</key><string>{version}</string></dict></plist>"
            );
            std::fs::write(at.join("Contents/Info.plist"), plist).expect("its Info.plist");
        }
        let (running, newer) = ("0.0.0-staging.2502", "0.0.0-staging.2510");
        let home = Home::hosting("update-host-follow");
        let app = home.places.root().join("Applications/Sylo.app");
        bundle(&app, running);
        assert_eq!(following(&home.places, &app, running, false), None, "the bundle holds the window's own build");
        assert!(!press_under_way(&home.places, running, false));

        home.pressed(running, newer);
        assert!(press_under_way(&home.places, running, false), "the window looks often");
        assert_eq!(following(&home.places, &app, running, false), None, "not swapped yet: the window waits for the version on disk to change");
        bundle(&app, newer);
        assert_eq!(following(&home.places, &app, running, false), Some(Follow::Pressed));

        home.pending(running, newer);
        assert!(!press_under_way(&home.places, running, false));
        assert_eq!(following(&home.places, &app, running, false), Some(Follow::Quiet), "a quiet moment's install waits for idle as before");
        home.pressed(running, "0.0.0-staging.2511");
        assert_eq!(following(&home.places, &app, running, false), Some(Follow::Quiet), "a press for another version than the one on disk");

        let once = Home::hosted_once("update-host-follow-once");
        let app = once.places.root().join("Applications/Sylo.app");
        bundle(&app, newer);
        once.pressed(running, newer);
        assert_eq!(following(&once.places, &app, running, true), None, "a computer that no longer hosts follows nothing");
    }

    /// The agent's next start commits the pressed build about ten seconds after the swap and clears its record. A window that didn't look in that
    /// gap (the hands busy, a sheet of the home's open) still opens the new build at the next free moment, not after two minutes of nobody at the Mac.
    #[cfg(target_os = "macos")]
    #[test]
    fn a_window_that_missed_the_gap_before_the_commit_still_follows_its_press() {
        use super::{Follow, following, free_to_relaunch, look, press_under_way};
        use crate::updates::testing::Home;
        let (running, newer) = ("0.0.0-staging.2502", "0.0.0-staging.2510");
        let home = Home::hosting("update-host-missed-gap");
        let files = Files::under(home.places.root());
        let app = home.places.root().join("Applications/Sylo.app");
        std::fs::create_dir_all(app.join("Contents")).expect("a bundle");
        let plist = format!(
            "<?xml version=\"1.0\" encoding=\"UTF-8\"?><plist version=\"1.0\"><dict><key>CFBundleShortVersionString</key><string>{running}</string></dict></plist>"
        );
        std::fs::write(app.join("Contents/Info.plist"), &plist).expect("its Info.plist");
        let press = Press::none();
        files.show(&Shown { version: Some(String::from(newer)), ..shown(Phase::Ready, None) });
        answer(&files, Command::Install, 1, &here(running, &press, false));
        assert!(press_under_way(&home.places, running, press.asked()), "pressed here: the window looks every two seconds");
        files.take_ask();

        // The agent records the press before its swap; the window's next look sees it, then the swap puts the new build on disk.
        home.pressed(running, newer);
        assert_eq!(look(&home.places, &app, running, &press), None, "not swapped yet");
        std::fs::write(app.join("Contents/Info.plist"), plist.replace(running, newer)).expect("the new build's Info.plist");
        assert_eq!(look(&home.places, &app, running, &press), Some(Follow::Pressed));
        assert!(free_to_relaunch(Follow::Pressed, false, false, None) && !free_to_relaunch(Follow::Pressed, true, false, None), "the hands were busy then");

        // The agent's next start commits and clears its record before the hands are free.
        home.committed();
        assert_eq!(following(&home.places, &app, running, false), Some(Follow::Quiet), "the record alone has forgotten the press");
        assert_eq!(
            look(&home.places, &app, running, &press),
            Some(Follow::Pressed),
            "the press this window saw taken holds until the window has moved onto the new build"
        );
        assert!(press_under_way(&home.places, running, press.asked()), "and the window keeps looking every two seconds");
    }

    #[test]
    fn a_quiet_moments_build_opens_unseen_and_a_pressed_one_in_front() {
        // `follow` needs the running app; its code says which reopen each case takes.
        let code = include_str!("host.rs").split("#[cfg(test)]\nmod tests").next().unwrap_or_default();
        let follow = code.split("pub fn follow(handle: &AppHandle) {").nth(1).and_then(|rest| rest.split("\n}\n").next()).expect("follow is there");
        assert!(follow.contains("Follow::Pressed => crate::hands::relaunch(&handle),"), "whoever pressed Restart is waiting at the Mac: in front");
        assert!(
            follow.contains("Follow::Quiet => crate::hands::relaunch_quietly(&handle, crate::window::is_hidden(&handle)),"),
            "nobody pressed: in the background, and with the window closed if it was"
        );
        assert_eq!(follow.matches("crate::hands::relaunch").count(), 2, "and no other reopen");
    }
}
