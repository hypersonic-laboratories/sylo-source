//! What a Mac's window does in a take-in that a PC's doesn't: the agent registered with the system (`register`; when the system wants the person's approval
//! in Login Items, it opens there and waits for it), keys that open on their own, and the sheet (`hands::native_confirm`).

use std::path::PathBuf;
use std::time::{Duration, Instant};

use tauri::AppHandle;

use super::POLL;
use crate::hands::commands::{Confirm, Confirmation};
use crate::hands::limits::Answer;
use crate::home::register::{self, Registered};
use crate::home::state::State;
use crate::home::take_in::Stop;
use crate::keys::Store;

/// How the sheet's words name this computer.
pub(super) const THIS_COMPUTER: &str = "this Mac";
/// How long the runtime's first start is waited for (the component's download).
pub(super) const RUNTIME_WAIT: Duration = Duration::from_secs(900);
/// launchd starts the agent, so an agent that never says anything is a runtime that never started, however long that is waited for.
pub(super) const AGENT_WAIT: Duration = RUNTIME_WAIT;
pub(super) const NO_AGENT: &str = "no_start";
/// How long an import waits for an agent that isn't there: launchd starts one that ended uncleanly again within seconds, and one that ended cleanly (a stop,
/// no component) not until the next login, while the cloud's Sylo is held still.
pub(super) const IMPORT_AGENT_WAIT: Option<Duration> = Some(Duration::from_secs(120));
/// How long the system's approval of the agent in Login Items is waited for.
const APPROVAL_WAIT: Duration = Duration::from_secs(600);

pub(super) fn register(identifier: &str) -> Result<(), Stop> {
    match register::register_this_build(identifier) {
        Registered::On => Ok(()),
        Registered::NeedsApproval => {
            let until = Instant::now() + APPROVAL_WAIT;
            while !register::is_on_this_build(identifier) {
                if Instant::now() >= until {
                    return Err(Stop::Failed("approval"));
                }
                std::thread::sleep(POLL);
            }
            Ok(())
        }
        Registered::Failed => Err(Stop::Failed("register")),
    }
}

/// The agent unregistered, which stops it; true once nothing of it is left registered.
pub(super) fn unregister(identifier: &str) -> bool {
    register::unregister_this_build(identifier)
}

/// The keys the take-in's presence check goes through: the system's own sheet needs nothing of the window here.
pub(super) fn keys_for_the_person(_: &AppHandle, identifier: &str, folder: PathBuf) -> Box<dyn Store> {
    crate::keys::macos::open(identifier, folder)
}

/// The sheet: only the confirmation's yes is a yes.
pub(super) fn ask(app: &AppHandle, sheet: &Confirmation) -> Answer {
    match crate::hands::native_confirm(app, sheet) {
        Confirm::Yes(_) => Answer::Yes,
        Confirm::No => Answer::No,
        Confirm::Closed => Answer::Closed,
    }
}

/// launchd has the agent in hand, so there is nothing to say while it comes up.
pub(super) const fn waiting(_: bool) {}

/// The runtime the agent vouched for is a home's, whichever it is.
#[allow(clippy::unnecessary_wraps, reason = "Windows' says no to a runtime that isn't a home's")]
pub(super) const fn runs_a_home(_: &State) -> Result<(), Stop> {
    Ok(())
}
