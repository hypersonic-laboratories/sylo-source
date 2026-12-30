//! What the desktop app builds and tests on every system apart from opening its window: the device host's core, through which your Sylo
//! works in the apps and folders the person chooses (`hands`), this computer's keys (`keys`) and the crypto core's native instance, which the
//! page reaches through the app's scheme (`native`) and the device's commands (`device`), the window's life once it hides on close
//! (`window`), what the app keeps on the computer and an uninstaller removes (`local_data`), its own updates (`updates`), one instance for each
//! person (`instance`), the system's notifications (`notify`), its own error reports (`diagnostics`), the menu bar item on macOS and the tray icon on
//! Windows (`tray`), and your Sylo's runtime on this computer, which the same executable runs in the background as `--home` (`home`), and the
//! computer's own model apps (`local_model`) that runtime can use as its main model. A window on a server of the person's own shows that server in its
//! title and the tray (`shown_server`).
//! No page of the app's web views captures the screen (`capture`). The store of the person's chats with people, which the window's page alone
//! reaches through the scheme, is `chats`.
//! A library, so its doc tests run with the rest.

pub mod browser;
pub mod browser_picture;
#[cfg(any(target_os = "macos", target_os = "windows"))]
pub mod capture;
pub mod changes;
pub mod chats;
pub mod device;
pub mod diagnostics;
pub mod hands;
pub mod home;
pub mod instance;
pub mod keys;
pub mod local_data;
pub mod local_model;
pub mod native;
pub mod notify;
pub mod opener;
#[cfg(all(feature = "code-rig", target_os = "macos"))]
pub mod rig;
pub mod saved_download;
pub mod shown_server;
pub mod terminal;
#[cfg(any(target_os = "macos", target_os = "windows"))]
pub mod tray;
pub mod updates;
pub mod window;
pub mod window_state;
pub mod zoom;

/// The helper modes the host starts this same program in, which answer on their standard output and nothing more and so come before anything of the app is
/// made: reading a PDF or an Office file in a process of its own (`sylo_host_core::code::carried::isolate`), and the bridge between the person's Codex and
/// the host (spec 1.4). `Some(code)` is the exit code of a helper that ran; both the app's and the code rig's `main` ask first.
pub fn helper_if_asked(args: &[std::ffi::OsString]) -> Option<i32> {
    sylo_host_core::code::carried::run_if_asked(args.iter().cloned()).or_else(|| hands::code::codex::run_if_asked(args.iter().cloned()))
}

#[cfg(test)]
mod crypto_core_tests;
