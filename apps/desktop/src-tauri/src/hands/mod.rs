//! The device host's core (docs/specs/device-host/v1.md): what your Sylo may ask this device to do, and how the device decides, whatever
//! your Sylo or the model says. Pure Rust that builds and is tested on macOS, Windows and Linux: no system call beyond reading and writing
//! its own files, reading a browser's profile for the Sylo extension's id (`browser_manifest`) and resolving paths, besides the ops' own work
//! once the single entry let a call through (`files`, `software`, `harness`), and no clock of its own. Every time is in milliseconds, read by
//! the caller from one clock and passed in, so each rule about time is tested at its edges, a clock that goes back included. What reaches the
//! system is apart: the page's commands (`commands`) and the single entry every call comes in through (`exec`) reach it through
//! `commands::Native`, and the host's own connection (`driver`) through `driver::System`, both of which `macos` gives on a Mac, `windows` on a
//! PC, and nothing gives elsewhere (`other`). The portable core it builds on (the ops, the settings and their decision, the frames, the coding runs) is the
//! `sylo-host-core` crate, named here as before.

pub use sylo_host_core::{b64u, build_gates, changes, code, harness, keys, ops, own_config, paths, policy, redact, sandbox, sensitive, wire};
#[cfg(test)]
pub use sylo_host_core::{testing, vectors};

pub mod account;
pub mod activity;
pub mod attributed_body;
pub mod awake;
pub mod backend;
pub mod browser_manifest;
pub mod chats;
// The program `code_exec` runs; only the Mac's host lists the op.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub mod code_exec;
pub mod code_local;
pub mod commands;
pub mod connection;
pub mod copy;
pub mod driver;
pub mod edge;
pub mod exec;
pub mod extension_folder;
// The files ops' work on a Mac; a PC's host walks its disk through `pc_files` and uses only the pure parts here.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub mod files;
pub mod gate;
#[cfg(target_os = "linux")]
mod host_program;
// The Obsidian ops' work; a Mac's host reads its disk with the standard library here, a PC's runs only the pure parts, over `pc_vaults`.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub mod obsidian;
// The pure side of the guide over System Settings; only the Mac's host draws it.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub mod guide;
// The pure parts of the hands' own ops; only the Mac's host posts input with them.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub mod input;
pub mod join;
pub mod kept;
pub mod limits;
pub mod link;
/// The Linux hands: AT-SPI and X11 primitives with the adapter that answers the host's reads and ops (docs/architecture/linux-wayland-hands.md).
/// Not wired to the host's connection yet, so only its tests run.
#[cfg(target_os = "linux")]
mod linux;
pub mod local;
pub mod log;
pub mod login;
pub mod machine;
#[cfg(target_os = "macos")]
pub(crate) mod macos;
#[cfg_attr(not(any(target_os = "macos", target_os = "windows")), allow(dead_code))]
pub mod net_change;
/// The native confirmation sheet, which the home's switches ask through as the hands' settings do.
#[cfg(target_os = "macos")]
pub(crate) use macos::confirm::confirm as native_confirm;
#[cfg(target_os = "macos")]
pub use macos::launched_at_login;
#[cfg(target_os = "macos")]
pub(crate) use macos::monitor::hid_idle_ms;

/// The tests that attach a disk image take turns, across this binary and every other test run on the machine (another worktree's build, a second run
/// at once): the system answers an attach made while another is under way with "Resource temporarily unavailable", and under load that outlasts the
/// retries an attach is given. Held for as long as the value lives.
#[cfg(all(test, target_os = "macos"))]
pub(crate) struct DiskImagesTurn {
    _process: std::sync::MutexGuard<'static, ()>,
    _machine: std::fs::File,
}

#[cfg(all(test, target_os = "macos"))]
pub(crate) fn disk_images_turn() -> DiskImagesTurn {
    static DISK_IMAGES: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let process = DISK_IMAGES.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    let file = std::fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(std::env::temp_dir().join("sylo-desktop-test-disk-images.lock"))
        .expect("the turn's lock file");
    // The lock is the system's and goes with the process that holds it, so a run that is killed leaves no turn held; the ceiling is for a failing run only.
    let began = std::time::Instant::now();
    loop {
        match file.try_lock() {
            Ok(()) => break,
            Err(std::fs::TryLockError::WouldBlock) if began.elapsed() < std::time::Duration::from_secs(30 * 60) => {
                std::thread::sleep(std::time::Duration::from_millis(250))
            }
            Err(error) => panic!("no turn at the disk images: {error}"),
        }
    }
    DiskImagesTurn { _process: process, _machine: file }
}
/// The system's chooser for an export file to import, as a sheet on the window.
#[cfg(target_os = "macos")]
pub(crate) use macos::picker::pick_export as native_pick_export;
#[cfg(target_os = "macos")]
pub(crate) use macos::{Plugged, developer_id};
#[cfg(target_os = "macos")]
pub(crate) use macos::{relaunch, relaunch_quietly};
/// Takes the values that open the app at login away, for `--remove-local-data`.
#[cfg(target_os = "windows")]
pub(crate) use windows::forget_login;
/// How long nobody has touched this PC's keyboard or mouse: a PC that hosts installs the app's updates at a quiet moment, as a Mac does.
#[cfg(target_os = "windows")]
pub(crate) use windows::idle_ms as hid_idle_ms;
pub mod menu_bar;
pub mod mint;
/// The system's plain HTTPS exchange, the one `home::keeper` has on a Mac and on Windows. Linux has no host of that kind, so it takes the same
/// types alone (no system client behind them): the minter's logic builds and is tested there, and its `System` hands none, so it mints nothing.
#[cfg(any(target_os = "macos", target_os = "windows"))]
pub use crate::home::keeper::net;
#[cfg(not(any(target_os = "macos", target_os = "windows")))]
#[allow(dead_code)]
pub mod net {
    //! The types of `home::keeper::net` the minter takes, as that module has them; there is no system client behind them here.
    use std::time::Duration;

    #[derive(Clone, Debug, PartialEq, Eq)]
    pub struct Asked {
        pub method: String,
        pub url: String,
        pub headers: Vec<(String, String)>,
        pub body: Vec<u8>,
        pub timeout: Duration,
    }

    #[derive(Clone, Debug, PartialEq, Eq)]
    pub struct Answered {
        pub status: u16,
        pub headers: Vec<(String, String)>,
        pub body: Vec<u8>,
    }

    #[derive(Clone, Copy, Debug, PartialEq, Eq)]
    pub struct Unreached;

    pub trait Network: Send + Sync {
        /// # Errors
        /// [`Unreached`] when no answer came.
        fn send(&self, asked: &Asked, keep: &[&str]) -> Result<Answered, Unreached>;
    }
}
pub mod native_host;
mod other;
pub mod outline;
pub mod queue;
pub mod remote_grant;
pub mod scripted;
// The link's secret under the system's seal, in a file beside the link; only a PC's host keeps it so.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub mod sealed;
pub mod sign;
pub mod slack_code;
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub mod software;
pub mod store;
// Take-over and the stop chord; the Mac's and the PC's hosts hear the system's events.
pub mod stream_gate;
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub mod takeover;
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub mod trusted;
pub mod upload_bytes;
pub mod whatsapp;
// The Windows host: its connection, confirmation, signer and login item, and its hands (UI Automation, SendInput, PrintWindow) with the Ask, the
// overlay and take-over.
#[cfg(target_os = "windows")]
#[allow(dead_code)]
mod windows;
