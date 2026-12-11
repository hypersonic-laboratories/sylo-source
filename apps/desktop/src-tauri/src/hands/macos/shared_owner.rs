//! This app's side of delivery (rule 124): words from Sylo RS for a session one of Remote's runs holds are read here, at the end of the run's turn.
//!
//! The endpoint (`sylo_host_core::code::shared::endpoint`) calls only what [`RemoteOwner`] gives it: the person's rule for words from another program, the loop brake and this queue. The
//! queue is the run's own input, as `code_send` writes it, or the run carried on where it ended; it is no composer, and nothing here takes an order a person's device did not give.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Weak};

use sylo_host_core::code::shared::endpoint::{self, BUSY, Brake, Delivery, FAILED, NOT_OURS, Owner, Policy, QUEUED, QueueError, TAKEN, TooMany};

use super::Mac;
use crate::hands::code::sessions::Exclude;
use crate::hands::code::steer::{Apply, CarryError, SendError, Turn};
use crate::hands::harness::{self, Login, Mode, StartError};

/// Words a model chose for one session in a minute, before the brake refuses more.
const BRAKE_PER_MINUTE: usize = 20;

pub(super) struct RemoteOwner {
    mac: Weak<Mac>,
    config: PathBuf,
    managed: Vec<PathBuf>,
    brake: Brake,
}

impl RemoteOwner {
    pub(super) fn new(mac: &Arc<Mac>, config: PathBuf) -> Self {
        Self { mac: Arc::downgrade(mac), config, managed: endpoint::managed_settings(), brake: Brake::new(BRAKE_PER_MINUTE) }
    }

    // The run of this host that writes `session`, by the session its record names: its id.
    fn run_of(mac: &Mac, session: &str) -> Option<String> {
        mac.harness.run_of_session(session).map(|run| run.id)
    }
}

impl Owner for RemoteOwner {
    fn inbound(&self, session: &str) -> Policy {
        let Some(mac) = self.mac.upgrade() else { return Policy::Hold };
        let folder = Self::run_of(&mac, session).and_then(|id| mac.harness.folder_of(&id));
        endpoint::inbound_policy(&self.config, folder.as_deref(), &self.managed)
    }

    fn admit(&self, delivery: &Delivery) -> Result<(), TooMany> {
        self.brake.admit(&delivery.session)
    }

    fn refund(&self, delivery: &Delivery) {
        self.brake.refund(&delivery.session);
    }

    // Remote shows no place to approve a message from another program, so it holds none: the sender is told nothing was sent.
    fn keeps_held(&self) -> bool {
        false
    }

    fn queue(&self, delivery: &Delivery) -> Result<&'static str, endpoint::QueueError> {
        let mac = self.mac.upgrade().ok_or(QueueError::Failed)?;
        let home = Path::new(mac.home.as_deref().ok_or(QueueError::Failed)?);
        let harness = &mac.harness;
        let id = Self::run_of(&mac, &delivery.session).ok_or(QueueError::UnknownSession)?;
        let folder = harness.folder_of(&id).ok_or(QueueError::UnknownSession)?;
        // An idle program has the words now; one in a turn reads them when it ends.
        let answer = if harness.turn(&id) == Some(Turn::Idle) { TAKEN } else { QUEUED };
        let text = delivery.text.reveal();
        match harness.send_attached(&id, text, &folder, Apply::default(), &[]) {
            Ok(()) => return Ok(answer),
            Err(SendError::Ended) => {}
            Err(SendError::Missing) => return Err(QueueError::UnknownSession),
            Err(_) => return Err(QueueError::Failed),
        }
        // The run's program is gone: its session goes on where it was, as `code_send` does (rule 57), and the writer lease says whether another program has it.
        let found = harness::find_claude(home).ok_or(QueueError::Failed)?;
        if harness::login(&found, home) == Login::SignedOut {
            return Err(QueueError::Failed);
        }
        if harness.config_of(&id).is_some_and(|folder| !mac.watcher.config_usable(&folder, true)) {
            return Err(QueueError::UnknownSession);
        }
        let own = (harness.recorded_settings(&id).map(|(mode, _)| mode) == Some(Mode::Bypass))
            .then(|| home.to_str().map(crate::hands::code_exec::reserved))
            .flatten();
        let held = |session: &str| mac.watcher.held(session, &Exclude::of(harness));
        match harness.carry_on_attached(
            &id,
            text,
            &folder,
            Apply::default(),
            &[],
            &found,
            home,
            mac.gate.get(),
            own.as_ref(),
            &held,
            sylo_host_core::code::now_ms(),
            &|| true,
        ) {
            Ok(()) => Ok(TAKEN),
            Err(CarryError::Open | CarryError::Start(StartError::Elsewhere)) => Err(QueueError::RunningElsewhere),
            Err(CarryError::Send(SendError::Missing) | CarryError::Start(StartError::NotFound)) => Err(QueueError::UnknownSession),
            Err(_) => Err(QueueError::Failed),
        }
    }

    // A move asked of this host by another program (device-host change `host-session-move`): only a process this host's own table of runs started is ended, by the one
    // implementation `code_session_release` also uses (`Harness::release`), and never one that table does not hold. A turn under way is `busy` unless the sender forced it
    // after writing the takeover manifest.
    fn release(&self, session: &str, pid: u32, force: bool) -> Result<(), &'static str> {
        let mac = self.mac.upgrade().ok_or(FAILED)?;
        let id = mac.harness.owns(session, pid).ok_or(NOT_OURS)?;
        if !force && mac.harness.turn(&id) != Some(Turn::Idle) {
            return Err(BUSY);
        }
        mac.harness.release(session, pid)
    }
}
