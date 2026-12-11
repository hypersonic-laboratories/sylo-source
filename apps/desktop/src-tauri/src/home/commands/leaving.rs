//! The window's side of moving your Sylo back to the cloud (`home_leave`; home spec, rules 65 to 67): the leave's state machine (`home::leave`) run
//! with this computer's sheet and keys on the computer that hosts, and the head that brings the Sylo back without its computer on any other Mac or
//! PC that is a full device of the account.
//!
//! - **The sheet** (`hands::native_confirm` on a Mac, the home's task dialog on Windows, `dialog`; its "Move It" armed only after a second, its
//!   default "Not Now"), within the home's sheets' limits, then the presence check of `leave::native`, Touch ID or Windows Hello. Nothing the
//!   page sends answers the sheet or signs.
//! - On the Mac that hosts, the agent holds the runtime and makes the move's package; the window waits for it, hands the page the head to post,
//!   and once the keeper verified it says so. The page then passes on the cloud's word that it has the Sylo back (`back`: the package it took and
//!   what it still puts back or set aside, which the leave takes only for its own package, whole), or, before the head, that the person stays (`stay`).
//! - Anywhere else, the head without the home, and with `remove` without the computer either, is signed and handed to the page to post.
//!
//! One leave runs at a time in the app; a second call while one runs is `busy`. What it did is logged as fixed codes, never a key, a statement,
//! a head or an id.
//!
//! The window's wait for the agent ends once no agent has run for `AGENT_GONE`: on Windows the login task that starts it again may have been taken away, and
//! launchd starts a Mac's again only after an exit that isn't clean, never after one that ended it for good (a stop, no component, a home no longer this
//! Mac's) until the next login. A read beside the agent's rename of the record can fail on Windows for a moment, so one look that finds no record there
//! isn't the record gone (`MISSES`).

use std::sync::{Mutex, TryLockError};
use std::time::{Duration, Instant};

use serde_json::{Value, json};
use tauri::AppHandle;

use super::{SHEETS, ask_sheet, now_ms};
use crate::hands::b64u;
#[cfg(target_os = "macos")]
use crate::hands::limits::Answer;
use crate::hands::log;
use crate::home::keeper::device::Hosted;
use crate::home::leave::{self, Ended, Record, Signed, Steps};
use crate::home::take_in::Stop;
use crate::home::{Places, hosting, state, supervise};

/// One leave at a time in the app.
static RUNNING: Mutex<()> = Mutex::new(());

/// How long the window waits for the agent to hold the runtime and store the move's package: no longer than the move statement lives.
const AGENT_WAIT: Duration = Duration::from_secs(28 * 60);
const POLL: Duration = Duration::from_millis(500);
/// How many looks in a row may find no record before the window takes it for gone: one on a Mac, where a rename is never seen half done; about five seconds
/// on Windows, as the take-in's wait (`taking::IMPORT_MISSES`).
#[cfg(target_os = "macos")]
const MISSES: u32 = 1;
#[cfg(target_os = "windows")]
const MISSES: u32 = 10;
/// How long the window waits on with no agent running: two minutes, two of the login task's starts on Windows and many of launchd's on a Mac, as the
/// take-in's import waits (`taking::IMPORT_AGENT_WAIT`).
const AGENT_GONE: Option<Duration> = Some(Duration::from_secs(120));

/// How the sheet's words name this computer.
#[cfg(target_os = "macos")]
const THIS_COMPUTER: &str = "this Mac";
#[cfg(target_os = "windows")]
const THIS_COMPUTER: &str = super::taking::windows::THIS_COMPUTER;

/// The words of the leave's sheet: what happens to this Mac's copy, said plainly.
pub fn leave_sheet() -> crate::hands::commands::Confirmation {
    crate::hands::commands::Confirmation {
        title: String::from("Move your Sylo to the cloud?"),
        lines: vec![String::from("Everything it keeps moves to Sylo's cloud, sealed with your keys."), format!("Then it's removed from {THIS_COMPUTER}.")],
        allow: String::from("Move It"),
        dont: String::from("Not Now"),
    }
}

/// The words of the sheet that brings the Sylo back without its computer, on another Mac, with what comes back said where it can't be missed.
pub fn drop_sheet(remove: bool) -> crate::hands::commands::Confirmation {
    crate::hands::commands::Confirmation {
        title: String::from(if remove { "Remove the computer and move your Sylo to the cloud?" } else { "Move your Sylo to the cloud without its computer?" }),
        lines: vec![
            String::from("It comes back as it was at its last backup. With no backup, it starts with nothing."),
            String::from("The computer can't reach it again, and removes its copy when it next starts."),
        ],
        allow: String::from(if remove { "Remove and Move" } else { "Move It" }),
        dont: String::from("Not Now"),
    }
}

fn stopped(stop: Stop) -> Value {
    match stop {
        Stop::Refused(reason) => json!({"ok": false, "code": stop.code(), "reason": reason}),
        _ => json!({"ok": false, "code": stop.code()}),
    }
}

/// A stopped leave's answer, its code, reason and the step its record stood at (`step_number`, 0 with none) logged first.
fn logged(stop: Stop, step: u64) -> Value {
    log::event("home.leave.stopped", &[("step", step), ("code", stop.number()), ("reason", stop.reason_number())]);
    stopped(stop)
}

/// The leave's step as the window's log numbers it.
const fn step_number(step: leave::Step) -> u64 {
    match step {
        leave::Step::Keys => 1,
        leave::Step::Hold => 2,
        leave::Step::Package => 3,
        leave::Step::Commit => 4,
        leave::Step::Left => 5,
        leave::Step::Wipe => 6,
    }
}

fn heads_of(heads: &[String]) -> Option<Vec<Vec<u8>>> {
    if heads.is_empty() || heads.len() > crate::home::take_in::native::MAX_HEADS {
        return None;
    }
    heads.iter().map(|head| b64u::decode(head).ok().filter(|bytes| !bytes.is_empty() && bytes.len() <= 2_097_152)).collect()
}

#[cfg(target_os = "macos")]
fn consent(app: &AppHandle, sheet: &crate::hands::commands::Confirmation) -> Result<(), Stop> {
    let asked = ask_sheet(&SHEETS, now_ms(), || match crate::hands::native_confirm(app, sheet) {
        crate::hands::commands::Confirm::Yes(_) => Answer::Yes,
        crate::hands::commands::Confirm::No => Answer::No,
        crate::hands::commands::Confirm::Closed => Answer::Closed,
    });
    asked.map_err(|code| match code {
        "throttled" => Stop::Throttled,
        "busy" => Stop::Busy,
        _ => Stop::Declined,
    })
}

/// The task dialog owned by the window, as the take-in's: with no window to own it, nothing shows, which is no yes.
#[cfg(target_os = "windows")]
fn consent(app: &AppHandle, sheet: &crate::hands::commands::Confirmation) -> Result<(), Stop> {
    let asked = ask_sheet(&SHEETS, now_ms(), || super::taking::windows::ask(app, sheet));
    asked.map_err(|code| match code {
        "throttled" => Stop::Throttled,
        "busy" => Stop::Busy,
        _ => Stop::Declined,
    })
}

/// The keys the leave's presence check goes through: on a Mac the system's own sheet, on Windows Hello's dialog owned by the window.
#[cfg(target_os = "macos")]
fn keys_for_the_person(_: &AppHandle, identifier: &str, folder: std::path::PathBuf) -> Box<dyn crate::keys::Store> {
    crate::keys::macos::open(identifier, folder)
}

#[cfg(target_os = "windows")]
fn keys_for_the_person(app: &AppHandle, identifier: &str, folder: std::path::PathBuf) -> Box<dyn crate::keys::Store> {
    super::taking::windows::keys_for_the_person(app, identifier, folder)
}

/// What the page asked of `home_leave`.
pub struct Asked<'a> {
    pub tag: &'a str,
    pub heads: &'a [String],
    pub remove: bool,
    /// The cloud's word that it has the Sylo back, which the leave takes only for its own package, whole (`leave::tell`).
    pub back: Option<&'a leave::Back>,
    pub stay: bool,
}

/// `home_leave` on a Mac.
pub fn leave(app: &AppHandle, asked: &Asked<'_>) -> Value {
    let identifier = app.config().identifier.clone();
    let Some(places) = Places::of(&identifier) else { return stopped(Stop::Failed("places")) };
    // A chosen folder's drive that isn't connected: nothing there can be read or written, the leave's record included.
    if places.away() {
        return stopped(Stop::Failed("away"));
    }
    if asked.back.is_some() || asked.stay {
        return match leave::tell(&places, asked.back, asked.stay, now_ms()) {
            Ok(()) => json!({"ok": true}),
            Err(stop) => stopped(stop),
        };
    }
    let Some(build) = hosting::build(&identifier) else { return stopped(Stop::Unsupported) };
    let Some(heads) = heads_of(asked.heads) else { return stopped(Stop::Refused("chain")) };
    let _one = match RUNNING.try_lock() {
        Ok(guard) => guard,
        Err(TryLockError::Poisoned(poisoned)) => poisoned.into_inner(),
        Err(TryLockError::WouldBlock) => return stopped(Stop::Busy),
    };
    let Some(folder) = places.keys() else { return stopped(Stop::Failed("keys")) };
    let keys = keys_for_the_person(app, &identifier, folder);
    let hosts = Hosted::read(&places.device()).is_ok_and(|hosted| hosted.tag == asked.tag);
    // The home the page would drop is this computer's own, under any key set, or can't be told apart from it: no window of it drops it (rule 67).
    if !hosts && own_home(&places, &build.environment, &heads) {
        return logged(Stop::Refused("this_computer"), 0);
    }
    if !hosts {
        // Not the Mac that hosts: the head that brings the Sylo back without it, posted by the page (crypto objects spec, rule 267).
        if let Err(stop) = consent(app, &drop_sheet(asked.remove)) {
            return logged(stop, 0);
        }
        return match leave::native::sign_drop(keys.as_ref(), &build.environment, asked.tag, &heads, asked.remove, now_ms()) {
            Ok(head) => {
                log::event("home.leave.drop", &[("remove", u64::from(asked.remove))]);
                json!({"ok": true, "head": b64u::encode(&head)})
            }
            Err(stop) => logged(stop, 0),
        };
    }
    let window = Window { app, places: &places, keys: keys.as_ref(), environment: &build.environment, tag: asked.tag, heads: &heads };
    let Ok(hosted) = Hosted::read(&places.device()) else { return stopped(Stop::Failed("record")) };
    let fresh = Record::new(hosted.account, hosted.device, asked.tag, now_ms());
    match leave::run(&places, &fresh, &window) {
        Ended::Left => {
            log::event("home.leave.left", &[]);
            json!({"ok": true})
        }
        Ended::Commit(head) => {
            log::event("home.leave.commit", &[]);
            json!({"ok": false, "code": "commit", "head": b64u::encode(&head)})
        }
        Ended::Stopped(stop) => {
            let step = leave::read(&places.root().join(leave::FILE)).map_or(0, |record| step_number(record.step));
            logged(stop, step)
        }
    }
}

/// Whether a drop of the home the chain `heads` names would drop this computer's own: its home record names that device, whatever key set it was
/// taken in under, or the record is there but can't be read, or the chain can't be read here to tell.
fn own_home(places: &Places, environment: &str, heads: &[Vec<u8>]) -> bool {
    match Hosted::read(&places.device()) {
        Ok(hosted) => chain_home(environment, heads).is_none_or(|home| home == Some(hosted.device)),
        Err(crate::home::keeper::device::Unread::Missing) => false,
        Err(_) => true,
    }
}

/// The home the chain `heads` names, checked from its genesis with the core; `None` when it can't be read.
fn chain_home(environment: &str, heads: &[Vec<u8>]) -> Option<Option<[u8; 16]>> {
    let core = crate::home::keeper::core::Core::open(environment).ok()?;
    let home = crate::home::take_in::native::open_chain(&core, heads).ok().and_then(|(chain, _)| crate::home::take_in::native::home_of(&core, &chain).ok());
    core.end();
    home
}

/// The leave's window: this computer's sheet and keys, and the agent's record.
struct Window<'a> {
    app: &'a AppHandle,
    places: &'a Places,
    keys: &'a dyn crate::keys::Store,
    environment: &'a str,
    tag: &'a str,
    heads: &'a [Vec<u8>],
}

impl Steps for Window<'_> {
    fn consent(&self) -> Result<(), Stop> {
        consent(self.app, &leave_sheet())
    }

    fn sign(&self, _record: &Record) -> Result<Signed, Stop> {
        leave::native::sign_leave(self.keys, self.environment, self.tag, self.heads, now_ms()).map(|(signed, _, _)| signed)
    }

    fn wait(&self, path: &std::path::Path) -> Option<Record> {
        let agent = || state::read(&self.places.state()).is_some_and(|state| supervise::alive(state.agent));
        wait_for_agent(|| leave::read(path), agent, &Waits { whole: AGENT_WAIT, gone: AGENT_GONE, misses: MISSES, poll: POLL })
    }

    fn now(&self) -> u64 {
        now_ms()
    }
}

/// How long `wait_for_agent` waits: for all of it, with no agent running (`None`: however long), how many looks may find no record, and between looks.
struct Waits {
    whole: Duration,
    gone: Option<Duration>,
    misses: u32,
    poll: Duration,
}

/// Waits for the record `look` reads to be past the agent's steps, the hold and the package: the record as it then stands, or `None` once it is gone, the
/// wait is over, or no agent has run (`agent`) for longer than `waits.gone`.
fn wait_for_agent(look: impl Fn() -> Option<Record>, agent: impl Fn() -> bool, waits: &Waits) -> Option<Record> {
    let until = Instant::now() + waits.whole;
    let (mut misses, mut gone_since) = (0_u32, None::<Instant>);
    while Instant::now() < until {
        match look() {
            Some(read) if !matches!(read.step, leave::Step::Hold | leave::Step::Package) => return Some(read),
            Some(_) => misses = 0,
            None => {
                misses += 1;
                if misses >= waits.misses {
                    return wait_ended(1);
                }
            }
        }
        if let Some(gone) = waits.gone {
            gone_since = if agent() { None } else { gone_since.or_else(|| Some(Instant::now())) };
            if gone_since.is_some_and(|since| since.elapsed() >= gone) {
                return wait_ended(2);
            }
        }
        std::thread::sleep(waits.poll);
    }
    wait_ended(3)
}

/// Logs why the wait for the agent ended with no record past its steps: 1 the record gone, 2 no agent for `gone`, 3 the whole wait over.
fn wait_ended(why: u64) -> Option<Record> {
    log::event("home.leave.wait_ended", &[("why", why)]);
    None
}

#[cfg(test)]
mod tests {
    use std::cell::Cell;
    use std::time::{Duration, Instant};

    use super::{Waits, wait_for_agent};
    use crate::home::leave::{Record, Step};

    fn at(step: Step) -> Record {
        Record { step, ..Record::new([1; 32], [2; 16], "tag-1", 1) }
    }

    // A 1 ms sleep takes up to about 20 ms on Windows, so every wait here is at least three times what the slowest test needs at that pace.
    const SHORT: Waits = Waits { whole: Duration::from_secs(2), gone: Some(Duration::from_millis(400)), misses: 3, poll: Duration::from_millis(1) };

    #[test]
    fn the_window_hears_the_record_past_the_agents_steps_and_a_look_that_misses_for_a_moment_is_no_end() {
        let looks = Cell::new(0);
        let look = || {
            looks.set(looks.get() + 1);
            match looks.get() {
                1 | 3 => None,
                2 | 4 => Some(at(Step::Package)),
                _ => Some(at(Step::Commit)),
            }
        };
        assert_eq!(wait_for_agent(look, || true, &SHORT).map(|record| record.step), Some(Step::Commit));
        assert_eq!(wait_for_agent(|| None, || true, &SHORT), None, "a record gone");
        let a_mac = Waits { gone: None, misses: 1, ..SHORT };
        assert_eq!(wait_for_agent(|| None, || false, &a_mac), None, "at once on a Mac");
    }

    /// Where nothing may start the agent again one gone ends the wait, rather than the window's half hour; a moment's gap doesn't.
    #[test]
    fn an_agent_gone_for_longer_than_its_wait_ends_it_and_one_gone_for_a_moment_doesnt() {
        assert_eq!(wait_for_agent(|| Some(at(Step::Hold)), || false, &SHORT), None);
        let moments = Cell::new(0);
        let agent = || {
            moments.set(moments.get() + 1);
            moments.get() > 5
        };
        // The record holds for longer than `gone`, so a wait that kept counting from the agent's first absence would end before it moves on.
        let started = Instant::now();
        let look = || Some(at(if started.elapsed() > Duration::from_millis(600) { Step::Left } else { Step::Hold }));
        assert_eq!(wait_for_agent(look, agent, &SHORT).map(|record| record.step), Some(Step::Left));
        let no_such_wait = Waits { whole: Duration::from_secs(1), gone: None, ..SHORT };
        assert_eq!(wait_for_agent(|| Some(at(Step::Hold)), || false, &no_such_wait), None, "only once its whole wait is over");
        assert_eq!(super::AGENT_GONE, Some(Duration::from_secs(120)), "a Mac's agent that ended cleanly isn't started again either");
    }

    /// The window of a computer that hosts never drops its own home, whatever key set its home record names; a record it can't read counts as its
    /// own, and one naming a device the chain no longer names as the home (a kept folder of an earlier home) doesn't stop a drop of another's.
    #[test]
    fn a_window_never_drops_the_home_of_its_own_computer() {
        let home = crate::home::keeper::tests::home("leaving-this-computer");
        let places = crate::home::Places::under(home.dir.path());
        places.make().expect("the home's folders");
        assert!(!super::own_home(&places, "local", &home.heads), "a computer with no home record");
        let record = |device: &[u8; 16]| {
            serde_json::json!({
                "account": crate::hands::b64u::encode(&home.hosted.account),
                "device": crate::hands::b64u::encode(device),
                "tag": "another-key-set",
                "environment": "local",
                "backend": home.hosted.backend,
                "pin": { "seq": home.hosted.pin.0, "head": crate::hands::b64u::encode(&home.hosted.pin.1) },
            })
            .to_string()
        };
        crate::home::keeper::write_private(&places.device(), record(&home.hosted.device).as_bytes()).expect("a home record");
        assert!(super::own_home(&places, "local", &home.heads), "this computer's home, under another key set");
        crate::home::keeper::write_private(&places.device(), record(&[3; 16]).as_bytes()).expect("another home record");
        assert!(!super::own_home(&places, "local", &home.heads), "a record of an earlier home here: the chain's home is another computer");
        assert!(super::own_home(&places, "local", &[b"not a head".to_vec()]), "a chain it can't read can't tell");
        std::fs::write(places.device(), b"not a record this build reads").expect("an unreadable record");
        assert!(super::own_home(&places, "local", &home.heads), "a record it can't read counts as this computer's");
        assert!(crate::home::take_in::REASONS.contains(&"this_computer"), "logged by its number");
    }

    /// A PC's dialog can't say this Mac, and nothing a person reads names the being as anything but your Sylo.
    #[test]
    fn the_sheets_name_this_computer_and_your_sylo_and_nothing_else() {
        let leave = super::leave_sheet();
        assert_eq!((leave.allow.as_str(), leave.dont.as_str()), ("Move It", "Not Now"), "staying is the default");
        assert_eq!(leave.lines[1], format!("Then it's removed from {}.", if cfg!(target_os = "windows") { "this PC" } else { "this Mac" }));
        for sheet in [leave, super::drop_sheet(false), super::drop_sheet(true)] {
            let words = format!("{} {} {} {}", sheet.title, sheet.lines.join(" "), sheet.allow, sheet.dont);
            assert!(!words.contains(if cfg!(target_os = "windows") { "Mac" } else { "PC" }), "{words}");
            let lower = words.to_ascii_lowercase();
            for banned in ["agent", "assistant", "bot", "machine"] {
                assert!(!lower.contains(banned), "{banned}: {words}");
            }
        }
        if cfg!(target_os = "windows") {
            assert_eq!(crate::home::leave::native::LEAVE_PROMPT, "Move your Sylo to the cloud", "Hello's dialog shows it on its own");
        }
    }

    /// The page can't move the Sylo back by itself: every signature is the native code's, after its own sheet's yes in the same call, and the
    /// page's own way to the keys refuses a home or move statement (`keys::native_kinds`).
    #[test]
    fn the_page_cant_move_the_sylo_back_without_the_native_sheet() {
        let source = include_str!("leaving.rs");
        let source = &source[..source.find("#[cfg(test)]").expect("the tests")];
        let consent = &source[source.find("fn consent(app: &AppHandle").expect("consent")..];
        let consent = &consent[..consent.find("\n}\n").expect("its end")];
        assert!(consent.contains("crate::hands::native_confirm(app, sheet)"), "{consent}");
        assert!(consent.contains("Confirm::Yes(_) => Answer::Yes"), "only the confirmation's yes is a yes");
        assert!(consent.contains("ask_sheet(&SHEETS"), "within the home's sheets' limits");
        // A PC's: the take-in's own task dialog, whose yes is only its armed yes button's, and nothing at all with no window to own it.
        let pc = &source[source.rfind("fn consent(app: &AppHandle").expect("a PC's consent")..];
        let pc = &pc[..pc.find("\n}\n").expect("its end")];
        assert!(pc.contains("ask_sheet(&SHEETS, now_ms(), || super::taking::windows::ask(app, sheet))"), "{pc}");
        let ask = include_str!("taking/windows.rs");
        assert!(ask.contains("owner(app).map_or(Answer::Closed, |window| super::super::dialog::ask(Some(window), sheet))"), "{ask}");
        // The drop signs only after its sheet in the same call; the leave's engine asks for the signature only after the sheet's yes.
        let drop = &source[source.find("if !hosts {").expect("the drop")..];
        assert!(drop.find("consent(app, &drop_sheet").expect("its sheet") < drop.find("sign_drop(").expect("its signature"));
        assert_eq!(source.matches("sign_leave(").count(), 1, "one way to the leave's signatures: the engine's `sign` step");
        assert_eq!(source.matches(".check(").count(), 0, "no presence check of its own");
        for kind in ["home", "home-move"] {
            assert!(crate::keys::native_kinds::NATIVE_ONLY.contains(&kind), "{kind} is the native code's alone");
        }
    }
}
