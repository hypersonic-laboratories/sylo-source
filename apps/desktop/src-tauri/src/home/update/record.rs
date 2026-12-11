//! What a computer that hosts keeps of its updates, all in the home's `update/` folder (0700, on a PC this person's alone), each file written
//! whole (a new private file renamed over the old one, never through a link) and read only when it is a plain file of this person's that no
//! one else can read or write:
//!
//! - `record.json`, the agent's alone: the highest version it ever committed, the versions it went back from (never offered again), and the
//!   update under way across the agent's restart (`Pending`). The window never writes it, and nothing in it lets a version in: the highest
//!   only raises the floor (`version::may_install`), and a rollback goes only to the version the pending update names as the one it replaced.
//! - `status.json`, the agent's too: what the window shows of the update (`Shown`), never a path, an address or anything of the person's.
//! - `auto.json`, the window's: the person's "Update automatically" switch. Missing means on.
//! - `ask.json`, the window's: the person's Check or Restart, or the window's own refusal as too old, which the agent takes and removes.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::home::backup::{read_private, write_private};

pub const RECORD: &str = "record.json";
pub const STATUS: &str = "status.json";
pub const AUTO: &str = "auto.json";
pub const ASK: &str = "ask.json";
/// The versions gone back from that are kept: the newest few, which are the only ones a feed would still offer.
const REFUSED_KEPT: usize = 16;

/// An update under way across the agent's restart.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Pending {
    /// The version replaced, the only one a rollback goes to.
    pub from: String,
    /// The version installed, on probation until its object starts.
    pub to: String,
    /// Where the app is installed, and where the replaced bundle waits (in a 0700 folder of the agent's own).
    pub installed: PathBuf,
    pub previous: PathBuf,
    /// The copy of the runtime's storage made before the new runtime first opened it.
    pub snapshot: PathBuf,
    /// When it was installed, and how many times the new agent has started since.
    pub at: u64,
    pub starts: u32,
    /// The person pressed Restart for it: they're at the computer, so a Mac's window opens the new build as soon as it is in place (`updates::host`).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub pressed: bool,
}

/// The agent's record.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Record {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub highest: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub refused: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pending: Option<Pending>,
}

impl Record {
    /// A version gone back from: never offered again.
    pub fn refuse(&mut self, version: &str) {
        if !self.refused.iter().any(|refused| refused == version) {
            self.refused.push(String::from(version));
        }
        let extra = self.refused.len().saturating_sub(REFUSED_KEPT);
        self.refused.drain(..extra);
    }

    pub fn refused(&self, version: &str) -> bool {
        self.refused.iter().any(|refused| refused == version)
    }
}

/// Where the update stands, as the window shows it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Phase {
    /// Nothing newer is known.
    Current,
    /// A newer build is being fetched and checked, its runtime component with it.
    Downloading,
    /// Fetched and checked: it goes in at the next quiet hour, or on Restart.
    Ready,
    /// Restart was pressed, or the relay asked for it, while your Sylo was working: it goes in once that's done.
    Waiting,
    /// The person's Restart was taken, or the install's moment came: the agent checks, drains, swaps and starts again on the new build.
    Installing,
    /// The last try stopped short (`code` says why).
    Failed,
}

/// Why it stopped short, as the window names it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Code {
    Download,
    Signature,
    Publisher,
    /// The new build's runtime component couldn't be made ready.
    Component,
    Install,
    /// The app sits where the agent can't replace it: Restart in the window does it, as on any other Mac.
    NotWritable,
}

impl Code {
    pub const fn number(self) -> u64 {
        match self {
            Self::Download => 1,
            Self::Signature => 2,
            Self::Publisher => 3,
            Self::Component => 4,
            Self::Install => 5,
            Self::NotWritable => 6,
        }
    }
}

/// What `status.json` holds.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Shown {
    pub phase: Phase,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub code: Option<Code>,
    /// How many checks the agent has answered since it started: the window's Check waits for it to move.
    pub checks: u64,
    /// The process that wrote it, which the window believes only while it is alive.
    pub pid: u32,
}

/// The person's switch.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Auto {
    pub on: bool,
}

/// What the person asked of the agent in the window.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Asked {
    Check,
    Install,
    /// This Mac's own window was refused as too old: an update as the relay's refusal starts one.
    Needed,
}

impl Asked {
    /// Its number in the agent's log.
    pub const fn number(self) -> u64 {
        match self {
            Self::Check => 1,
            Self::Install => 2,
            Self::Needed => 3,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Ask {
    pub ask: Asked,
    pub at: u64,
}

/// The update folder's files.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Files {
    folder: PathBuf,
}

impl Files {
    /// The files in the home's `update/` folder under `home`.
    pub fn under(home: &Path) -> Self {
        Self { folder: home.join("update") }
    }

    pub fn folder(&self) -> &Path {
        &self.folder
    }

    /// The folder, made 0700 if missing, and refused when it isn't this person's own.
    pub fn make(&self) -> std::io::Result<()> {
        crate::home::private_folder(&self.folder)
    }

    pub fn record(&self) -> Record {
        read_private(&self.folder.join(RECORD)).unwrap_or_default()
    }

    pub fn put_record(&self, record: &Record) -> std::io::Result<()> {
        write_private(&self.folder.join(RECORD), &serde_json::to_vec(record).unwrap_or_default())
    }

    pub fn shown(&self) -> Option<Shown> {
        read_private(&self.folder.join(STATUS))
    }

    pub fn show(&self, shown: &Shown) {
        let _ = write_private(&self.folder.join(STATUS), &serde_json::to_vec(shown).unwrap_or_default());
    }

    /// The person's switch; on unless they turned it off.
    pub fn auto(&self) -> bool {
        read_private::<Auto>(&self.folder.join(AUTO)).is_none_or(|auto| auto.on)
    }

    pub fn put_auto(&self, on: bool) -> std::io::Result<()> {
        self.make()?;
        write_private(&self.folder.join(AUTO), &serde_json::to_vec(&Auto { on }).unwrap_or_default())
    }

    /// Leaves the person's ask. A Restart not yet taken stays: a Check or a refusal written over it would lose the press, and the install it
    /// starts answers both.
    pub fn put_ask(&self, ask: Asked, at: u64) -> std::io::Result<()> {
        self.make()?;
        if ask != Asked::Install && self.ask() == Some(Asked::Install) {
            return Ok(());
        }
        write_private(&self.folder.join(ASK), &serde_json::to_vec(&Ask { ask, at }).unwrap_or_default())
    }

    /// The ask waiting for the agent, left where it is.
    pub fn ask(&self) -> Option<Asked> {
        read_private::<Ask>(&self.folder.join(ASK)).map(|ask| ask.ask)
    }

    /// The person's ask, taken: removed as it is read, so it is answered once.
    pub fn take_ask(&self) -> Option<Asked> {
        let path = self.folder.join(ASK);
        let ask = read_private::<Ask>(&path);
        let _ = std::fs::remove_file(&path);
        ask.map(|ask| ask.ask)
    }
}
