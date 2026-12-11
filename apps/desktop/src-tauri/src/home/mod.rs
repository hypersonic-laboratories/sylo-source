//! Your Sylo on this Mac: the same executable as Sylo.app, run by launchd in the background as `sylo-desktop --home` (the agent), keeps
//! your Sylo's runtime running whether the window is open or not. The window stays a client like the phone; the agent never builds a
//! window anyone can see, a tray or a web view. (On Windows it holds one window that is never shown, since a session's end reaches a program like this no
//! other way: `agent::windows`.)
//!
//! What the agent does here (`agent`):
//! - **Registered once, kept by the system** (`register`): `SMAppService.agent` with the bundle's `Contents/Library/LaunchAgents` property
//!   list for a Developer ID build, a LaunchAgent file loaded with `launchctl` for any other. launchd starts it at login and again if it
//!   ends without a clean exit; quitting the window doesn't stop it. On Windows, a repeating Scheduled Task of the person's (`login_task`).
//! - **Runs only the runtime it vouched for** (`component`, pinned in `pin`): workerd, downloaded per architecture, checked against the
//!   channel's minisign key, the SHA-256 of the code this build pins and its code signature (this app's team, the runtime's own identifier,
//!   the hardened runtime and exactly its architecture's entitlements; on Windows, Authenticode by the publisher the build names, where it names
//!   one), and checked again before every start, not only after the download.
//! - **Supervises it** (`supervise`): starts it on a loopback port of the system's choosing, waits for the port on its control descriptor,
//!   checks its health, restarts it with a backoff when it ends, and says `failing` after repeated crashes. On stop it asks it to end
//!   (SIGTERM, which waits for requests in flight) and ends it after a grace period.
//! - **Answers it, and only it** (`bridge`): a unix socket in a private folder, taking a connection only from a process of this person
//!   whose process id is the runtime's, and a fixed list of operations.
//! - **Keeps the home device's keys for it** (`keeper`), once the take-in named this Mac's device in `device.json`: it signs the runtime's
//!   tickets and tunnel proofs, signs and sends the host requests the backend lists for a home, makes a home's releases with the key-release
//!   Worker's checks and logs them in the Unlock Log, keeps the account's cancel statements, holds its clock to the edge's, and hands the
//!   runtime the loopback port and the per-boot secret (`local.json`, 0600). It opens the device for one request at a time and ends the
//!   crypto core's instance before it answers.
//! - **Packs your Sylo up for a move back** (`backup`), and only then: a sealed package at the backend the runtime makes holding no key and the
//!   agent signs, stopped at the plan's storage. A computer keeps no backups.
//! - **Takes your Sylo in** (`take_in`), for a new person, with nothing to move, or moving it in from the cloud (`move_in`): the window's `home_take_in` runs
//!   it up to the head that names this computer as the home, and the agent finishes it once the backend holds that head, writing `device.json` and starting
//!   again as its keeper. It stops the runtime for good when the account's chain no longer names this computer (`not_home`), until a new take-in.
//! - **Takes in a home folder another Mac made** (`restore`) for the same account, and refuses another account's.
//! - **Keeps a plugged-in Mac awake while it hosts** (`power`), and lets it sleep again on stop.
//! - **Tells the runtime what the Mac does** (`notice`, `sleep`): `start` once it listens and with each health check, `sleep` before the Mac
//!   sleeps (held until the runtime has dropped its keys, 10 seconds at most), and `wake` after.
//! - **Updates the app itself** (`update`), where every other device waits for the person's Restart: at a quiet hour, when the relay
//!   refuses the runtime as too old, or on Restart; the runtime drained first, and the version the person had put back if the new one's
//!   runtime doesn't start.
//! - **Says where it stands** (`state`), in a file the window's `home_status` reads (`commands`), and keeps a content-free log of its own
//!   (`logs`).
//!
//! The agent keeps no key between requests and listens on no network address: the runtime's one socket is on 127.0.0.1, and the bridge is a
//! unix socket (on Windows, where workerd takes none, a port of 127.0.0.1 only the runtime's process is answered on). Everything it keeps is
//! under the app's data folder, in `home/` (0700): `do/` and `blobs/` (the runtime's storage), `runtime/`
//! (the vouched component and its configuration), `logs/`, `state.json`, the keeper's `keeper.json` (public and content-free), the take-in's
//! `take-in.json` while one runs and its `device.json`, the per-boot `local.json`, the backups' `backup.json`, and the lock that keeps one
//! agent per person. What keeps those the person's alone is `private`, on every system.

pub mod bucket;
pub mod commands;
pub mod private;
pub mod state;

// What Windows shares with the Mac: the agent's own run loop, the runtime component and its pin, the keeper's logic and keys, the home's places and log,
// whether this computer could hold a Sylo, the bridge and the supervisor, the power hold and sleep's notices, a take-in with what it finds in a home's folder
// and a move in from the cloud, the move back with its package (`backup`) and the wipe after it, and the app's own updates. Neither keeps backups, and
// Windows starts the agent at login its own way (`login_task`).
#[cfg(any(target_os = "macos", target_os = "windows"))]
pub mod agent;
#[cfg(any(target_os = "macos", target_os = "windows"))]
pub mod awake;
#[cfg(any(target_os = "macos", target_os = "windows"))]
pub mod backup;
#[cfg(any(target_os = "macos", target_os = "windows"))]
pub mod bridge;
#[cfg(any(target_os = "macos", target_os = "windows"))]
pub mod component;
#[cfg(any(target_os = "macos", target_os = "windows"))]
pub mod hosting;
#[cfg(any(target_os = "macos", target_os = "windows"))]
pub mod keeper;
#[cfg(any(target_os = "macos", target_os = "windows"))]
pub mod leave;
#[cfg(target_os = "windows")]
pub mod login_task;
#[cfg(any(target_os = "macos", target_os = "windows"))]
pub mod logs;
#[cfg(target_os = "windows")]
pub mod loopback;
#[cfg(any(target_os = "macos", target_os = "windows"))]
pub mod model;
#[cfg(any(target_os = "macos", target_os = "windows"))]
pub mod move_in;
#[cfg(any(target_os = "macos", target_os = "windows"))]
pub mod notice;
#[cfg(any(target_os = "macos", target_os = "windows"))]
pub mod operations;
#[cfg(any(target_os = "macos", target_os = "windows"))]
pub mod pin;
#[cfg(target_os = "windows")]
pub mod place;
#[cfg(any(target_os = "macos", target_os = "windows"))]
mod places;
#[cfg(any(target_os = "macos", target_os = "windows"))]
pub mod power;
#[cfg(target_os = "macos")]
pub mod register;
#[cfg(any(target_os = "macos", target_os = "windows"))]
pub mod restore;
#[cfg(any(target_os = "macos", target_os = "windows"))]
pub mod sleep;
#[cfg(any(target_os = "macos", target_os = "windows"))]
pub mod supervise;
#[cfg(any(target_os = "macos", target_os = "windows"))]
pub mod take_in;
#[cfg(any(target_os = "macos", target_os = "windows"))]
pub mod update;

#[cfg(any(target_os = "macos", target_os = "windows"))]
pub use places::{FOLDER, Places};
#[cfg(any(target_os = "macos", target_os = "windows"))]
pub use private::folder as private_folder;
#[cfg(target_os = "macos")]
pub use private::own_uid;

/// The argument the agent is started with.
pub const ARG: &str = "--home";

/// Whether this launch is the agent's: exactly `--home` after the program's own path. Where this build can't host, `main` says so and ends.
pub fn asked<T: Into<std::ffi::OsString>>(args: impl IntoIterator<Item = T>) -> bool {
    let args: Vec<std::ffi::OsString> = args.into_iter().skip(1).map(Into::into).collect();
    args.len() == 1 && args[0] == ARG
}

/// What the window's `home/facts` answers (`native`): whether this computer and this build can hold a Sylo (`hosting`), and nothing of the
/// person's. A PC says so under `windows`, its build number, beside `mac` false, which is all anything but a Mac or a PC says.
pub fn facts(identifier: &str) -> serde_json::Value {
    #[cfg(target_os = "macos")]
    {
        let facts = hosting::facts(identifier);
        serde_json::json!({"mac": true, "macos": facts.system, "hardware": facts.hardware, "channel": facts.channel})
    }
    #[cfg(target_os = "windows")]
    {
        pc_facts(hosting::facts(identifier))
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = identifier;
        serde_json::json!({"mac": false})
    }
}

#[cfg(target_os = "windows")]
fn pc_facts(facts: hosting::Facts) -> serde_json::Value {
    serde_json::json!({"mac": false, "windows": facts.system, "hardware": facts.hardware, "channel": facts.channel})
}

/// What `--home` says on a system that can't host your Sylo.
pub const UNSUPPORTED: &str = "sylo-desktop: --home hosts your Sylo on a Mac or a PC only";

#[cfg(test)]
mod tests {
    use super::asked;

    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    #[test]
    fn the_window_hears_of_no_home_anywhere_but_a_mac_or_a_pc() {
        assert_eq!(super::facts("im.sylo.desktop.staging"), serde_json::json!({"mac": false}));
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn a_pc_says_what_it_is_beside_mac_false_and_nothing_of_the_persons() {
        use super::hosting::Facts;
        let facts = Facts { system: 26_200, hardware: true, channel: true };
        assert_eq!(super::pc_facts(facts), serde_json::json!({"mac": false, "windows": 26_200, "hardware": true, "channel": true}));
        let told = super::facts("example.home-facts-test");
        let told = told.as_object().expect("a map");
        assert_eq!(told.keys().map(String::as_str).collect::<Vec<_>>(), ["channel", "hardware", "mac", "windows"], "these and no other");
        assert_eq!(told["mac"], serde_json::json!(false));
        assert!(told["windows"].as_u64().is_some_and(|build| build > 7_600), "the true build");
    }

    #[test]
    fn the_agent_runs_only_for_exactly_home() {
        assert!(asked(["/Applications/Sylo.app/Contents/MacOS/sylo-desktop", "--home"]));
        for args in [
            vec!["/Applications/Sylo.app/Contents/MacOS/sylo-desktop"],
            vec!["/Applications/Sylo.app/Contents/MacOS/sylo-desktop", "--home", "--login"],
            vec!["/Applications/Sylo.app/Contents/MacOS/sylo-desktop", "--home=1"],
            vec!["/Applications/Sylo.app/Contents/MacOS/sylo-desktop", "--login"],
            vec!["--home"],
        ] {
            assert!(!asked(args.clone()), "{args:?}");
        }
    }

    #[test]
    fn main_starts_the_agent_before_anything_of_the_window() {
        let main = include_str!("../main.rs");
        let agent = main.find("home::asked(std::env::args_os())").expect("main asks");
        for window in ["diagnostics::install(", "instance::claim(", "tauri::Builder::default()"] {
            assert!(agent < main.find(window).expect(window), "{window}");
        }
        assert!(main.contains("home::UNSUPPORTED"), "and says so where it can't host");
    }

    /// A Mac and a PC run the agent, whatever the build (what it runs is the build's own to say: `agent`), and anything else says it can't.
    #[test]
    fn main_runs_the_agent_on_a_mac_and_a_pc_alone() {
        let main = include_str!("../main.rs");
        let hosts = r#"#[cfg(any(target_os = "macos", target_os = "windows"))]"#;
        let cant = r#"#[cfg(not(any(target_os = "macos", target_os = "windows")))]"#;
        let run = main.find("home::agent::run(").expect("main runs it");
        assert!(main[..run].rfind("#[cfg(").is_some_and(|guard| main[guard..].starts_with(hosts)), "under that guard alone");
        assert_eq!(main.matches("home::agent::").count(), 1, "and from one place");
        let elsewhere = run + main[run..].find(cant).expect("every other build's");
        assert!(main[elsewhere..].lines().take(4).any(|line| line.contains("home::UNSUPPORTED")), "says it can't");
    }
}
