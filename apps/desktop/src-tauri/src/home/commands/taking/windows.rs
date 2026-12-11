//! What a PC's window does in a take-in that a Mac's doesn't.
//!
//! - **The agent is registered** as a Scheduled Task (`login_task`), which starts it now, at each login, and within a minute of its ending, or within seconds
//!   while this window is open.
//! - **The take-in waits for it** for `AGENT_WAIT` and no longer, saying so on the window's standard error each few seconds (`waiting`), as a developer's build
//!   has a console to say it on. Past that it stops with `no_agent`, which `home_status` reports; the page shows its failure and its Try again, and the take-in
//!   resumes from the same step.
//! - **Giving up** takes the task away first, as it would start the agent again, then asks the agent to stop as a sign-out does (`agent::ask_to_stop`).
//! - **A take-in that finished** gets its task again at the window's start once an uninstall took it away (`register_again`), as no step of it runs again.
//! - **A move in** needs the agent started again as the take-in's keeper, once the cloud's package is ready, and again as the home's, once the head is stored:
//!   its exit says so, and the task starts it, as the window asks. One that doesn't come back stops the import with `no_agent` after `IMPORT_AGENT_WAIT`, and the
//!   person's Try again signs a new statement, the cloud's move under the old one ended (`take_in`).
//! - **The presence check** is Windows Hello over the window, through `keys::cng`; **the sheet** is `dialog`. Both need the window's handle, so neither shows
//!   at all if there is none.
//! - **A runtime with no home's bundle** is refused before anything is asked of the person (`runs_a_home`): an agent with no bundle runs the fixture, which
//!   answers its health check as a home does, and a head committed to it would leave the person's Sylo with nothing to run on. What runs on one is the
//!   pinned component with the bundle the setup put beside the app, or a developer's program told its bundle.

use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use tauri::{AppHandle, Manager as _};

use crate::hands::commands::Confirmation;
use crate::hands::limits::Answer;
use crate::hands::log;
use crate::home::agent::{HOME_VERSION, ask_to_stop, bundled_config};
use crate::home::commands::place_dialog::{self, Asked};
use crate::home::keeper::device::Hosted;
use crate::home::login_task::Again;
use crate::home::place;
use crate::home::state::State;
use crate::home::take_in::{self, Stop};
use crate::home::{Places, hosting, login_task};
use crate::keys::Store;
use crate::keys::cng::{self, WindowHandle};

/// How the sheet's words name this computer, the leave's too.
pub(in crate::home::commands) const THIS_COMPUTER: &str = "this PC";
/// How long a take-in waits for the agent the task starts: two of the timer's minutes, should the starts it asks for fail, and short enough that the window doesn't seem stuck.
pub(super) const AGENT_WAIT: Duration = Duration::from_secs(120);
/// How long it waits for the runtime of one that came up: its first start downloads the component, as a Mac's does.
pub(super) const RUNTIME_WAIT: Duration = Duration::from_secs(900);
/// What the take-in stops with when nobody did.
pub(super) const NO_AGENT: &str = "no_agent";
/// How long an import waits for an agent that isn't there: the task starts it, unlike launchd's it may have been taken away, and the cloud's Sylo is held still
/// meanwhile, so this ends.
pub(super) const IMPORT_AGENT_WAIT: Option<Duration> = Some(AGENT_WAIT);

/// The window that owns the home's dialogs, as `keys::open` names it for the Hello dialog: `None` if it isn't there, and then nothing is shown.
fn owner(app: &AppHandle) -> Option<usize> {
    app.get_webview_window("main").and_then(|window| window.hwnd().ok()).map(|hwnd| hwnd.0 as usize)
}

pub(super) fn register(identifier: &str) -> Result<(), Stop> {
    if login_task::register_this_build(identifier) { Ok(()) } else { Err(Stop::Failed("register")) }
}

/// The task taken away, as it would start the agent again, then the agent, if one runs, asked to stop, and `agent_ended` waits for it: true once no task is left.
pub(super) fn unregister(identifier: &str) -> bool {
    let unregistered = login_task::unregister_this_build(identifier);
    let _ = ask_to_stop(identifier);
    unregistered
}

/// The agent's task made again, on a thread of its own, where this build hosts and a Sylo lives on this PC (`take_in::lives_here`, its keys looked for as
/// `home_status` looks) and an uninstall took its task away. Logged only once the task was found gone.
pub(in crate::home::commands) fn register_again(identifier: String) {
    let started = std::thread::Builder::new().name(String::from("sylo-home-login-task")).spawn(move || {
        let lives_here = || {
            hosting::build(&identifier).is_some()
                && Places::of(&identifier).is_some_and(|places| {
                    let keys_here = |hosted: &Hosted| super::unattended(&identifier, &places).is_some_and(|native| native.keys_here(hosted));
                    take_in::lives_here(&places, &keys_here)
                })
        };
        match login_task::register_again_this_build(&identifier, lives_here) {
            Again::Registered => log::event("home.login_task.missing", &[("registered", 1)]),
            Again::Refused => log::event("home.login_task.missing", &[("registered", 0)]),
            Again::Nothing | Again::There => {}
        }
    });
    if started.is_err() {
        log::event("home.login_task.no_thread", &[]);
    }
}

/// Where this take-in's home is: asked once, before anything is made, and from then on what the note says. Backing out is the sheet's No without counting
/// as one, as nothing was refused that the sheet would ask again.
pub(super) fn where_it_lives(app: &AppHandle, places: Places) -> Result<Places, Stop> {
    if !place::may_choose(&places) {
        return Ok(places);
    }
    let Some(window) = owner(app) else { return Err(Stop::Declined) };
    loop {
        match place_dialog::ask(Some(window), places.data()) {
            Asked::NotNow => return Err(Stop::Declined),
            Asked::Usual => return Ok(places),
            Asked::Folder => {
                // Closing the picker goes back to the question.
                let Some(folder) = place_dialog::pick(Some(window)) else { continue };
                match place::settle(places.data(), &folder, &place::System) {
                    Ok(chosen) => {
                        log::event("home.take_in.place_chosen", &[]);
                        return Ok(chosen);
                    }
                    Err(refused) => place_dialog::say_refused(Some(window), refused),
                }
            }
        }
    }
}

/// The keys the take-in's presence check goes through, the leave's too, with Hello's dialog owned by the window.
pub(in crate::home::commands) fn keys_for_the_person(app: &AppHandle, identifier: &str, folder: PathBuf) -> Box<dyn Store> {
    let shown = app.clone();
    let window: WindowHandle = Arc::new(move || owner(&shown));
    Box::new(cng::open(identifier, folder, window))
}

/// The sheet, the leave's too: with no window to own it, nothing shows, which is no yes and no No.
pub(in crate::home::commands) fn ask(app: &AppHandle, sheet: &Confirmation) -> Answer {
    owner(app).map_or(Answer::Closed, |window| super::super::dialog::ask(Some(window), sheet))
}

/// Says the take-in is still waiting for the agent, or for the runtime of one that came up.
pub(super) fn waiting(agent_seen: bool) {
    log::event("home.take_in.waiting", &[("agent", u64::from(agent_seen))]);
}

/// Whether the runtime that runs is one a Sylo can live on: what the agent says it runs with a home's bundle, never the fixture it runs without one.
pub(super) fn runs_a_home(state: &State) -> Result<(), Stop> {
    on_a_bundle(state, bundled_config().is_some())
}

/// `runs_a_home`, with whether this app carries the home's bundle (`bundled`) said.
fn on_a_bundle(state: &State, bundled: bool) -> Result<(), Stop> {
    let version = state.runtime.version.as_deref();
    let pinned = crate::home::component::PINNED.is_some_and(|pin| version == Some(pin.version)) && bundled;
    if version == Some(HOME_VERSION) || pinned { Ok(()) } else { Err(Stop::Failed("no_bundle")) }
}

#[cfg(test)]
mod tests {
    use super::{HOME_VERSION, Stop, on_a_bundle, runs_a_home};
    use crate::home::state::{Runtime, State, Status};

    fn running(version: Option<&str>) -> State {
        State::new(1, Runtime { status: Status::Running, restarts: 0, at: 1, version: version.map(String::from), code: None })
    }

    #[test]
    fn only_a_runtime_on_a_homes_bundle_takes_a_sylo_in() {
        assert_eq!(runs_a_home(&running(Some(HOME_VERSION))), Ok(()));
        for other in [None, Some("developer"), Some("0.0.0")] {
            assert_eq!(runs_a_home(&running(other)), Err(Stop::Failed("no_bundle")), "{other:?}");
        }
        let pinned = crate::home::pin::PIN.version;
        assert_eq!(on_a_bundle(&running(Some(pinned)), true), Ok(()), "the pinned component on the bundle the setup put beside the app");
        assert_eq!(on_a_bundle(&running(Some(pinned)), false), Err(Stop::Failed("no_bundle")), "the pinned component on the fixture");
        assert_eq!(on_a_bundle(&running(Some("1.2.3")), true), Err(Stop::Failed("no_bundle")), "another component");
    }

    /// The window's start on a PC, and no run that does one thing and exits, registers the agent again, with its log line kept, off the window's thread.
    #[test]
    fn the_windows_start_registers_the_agent_again_off_its_thread() {
        let main = include_str!("../../../main.rs");
        let call = main.find("home::commands::register_again(").expect("the window's start asks");
        assert_eq!(main.matches("home::commands::register_again(").count(), 1);
        assert!(main[..call].trim_end().ends_with(r#"#[cfg(target_os = "windows")]"#), "on a PC alone");
        assert!(main.find(".setup(move |app| {").is_some_and(|setup| setup < call), "in the window's setup");
        assert!(main.find("hands::log::keep_all(").is_some_and(|kept| kept < call), "once the app's log is kept");
        let source = include_str!("windows.rs");
        let body = &source[source.find("fn register_again(").expect("it")..];
        assert!(body[..body.find("\n}\n").expect("its end")].contains("std::thread::Builder::new()"), "never on the window's thread");
    }
}
