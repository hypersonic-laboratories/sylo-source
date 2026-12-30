//! Where Sylo keeps its own state in the person's home folder, outside the folders of its app: the one place that says which names are Sylo's, for
//! everything that fences them off from a program the host runs (`changes::program_changes` and `changes::own_places`, the host's `reserved`
//! list, the Codex profile's credential places), so the places a run may not touch are not listed again at each of them. Every place here is named
//! from the code that writes there where that code is in this repository (the protocol package's `sylo-config`, which the box's broker and
//! programs and the maintainers' tools take their folders from, and which the tests below hold equal to the names here), and from the owner's
//! source where it is not (named at each).
//!
//! - **A family: `~/.config/sylo` and `~/.config/sylo-<name>`.** `~/.config/sylo` is the folder of the browser box's computer (`secrets`: the keys
//!   kept with `sylo browser keep`, one file per name; `mcp.json`: the programs registered with `sylo-mcp`). `~/.config/sylo-<name>` is the folder
//!   of another of Sylo's own tools (the signing keys of the hub and of the key release, the secrets of the phone line, the Slack bridge's
//!   tokens). A name is Sylo's when it is `sylo` or begins with `sylo` and a character that is no letter or digit, whatever its case (the
//!   system's file names do not tell `Sylo` from `sylo`, or `ſylo`, with the long s, from either), so a tool that is added later is fenced as it is
//!   made, and one that is made while a run goes on is fenced too: the family is a pattern the sandbox applies to every name, not a list made when
//!   the run starts (`changes::Place::Family`). `places` lists the ones that are there, for what cannot take a pattern.
//! - **Folders.** The maintainers' folder (`~/.sylo`: dev tokens, sign-in keys, sessions, the debug-trace key, the dev devices' keys in the
//!   clear), the real-Vault run's state, and the development Pod's data and Vault root key (`~/.sylo3-development`, which Sylo RS's own source
//!   names).
//! - **The apps' own data folders** in the `Library`, for every channel (`APP_IDS`): production, staging, the dev environment's build, the
//!   development build and the daily channel.
//!
//! Pure and portable: the home folder is read only to find the names that are there.

use std::path::Path;

use crate::sensitive::{OWN_APP, STAGING_APP};

/// The folder of the home folder that holds the tools' own state.
pub const CONFIG_FOLDER: &str = ".config";

/// The name, in `CONFIG_FOLDER`, that is the box computer's folder and the stem of every other of Sylo's own tools' (`is_own`).
pub const FAMILY: &str = "sylo";

/// The folder of Sylo's own state under the home folder, which a program neither reads nor writes: the box's computer keeps its kept keys and
/// its registered programs in it. The protocol package's `SYLO_CONFIG_FOLDER`, which a test holds equal.
pub const BASE_PATH: &str = ".config/sylo";

/// The maintainers' folder (`~/.sylo`): the protocol package's `MAINTAINER_STATE_FOLDER`, which the `chat` tools name their files from.
pub const MAINTAINER_STATE: &str = ".sylo";

/// The state of the real-Vault run (`pnpm vault-real`): the protocol package's `VAULT_REAL_STATE_FOLDER`, which that tool names its folder from.
pub const VAULT_REAL_STATE: &str = ".local/state/sylo-vault-real";

/// The development Pod's data (`pod-data`), logs and Vault root key of Sylo RS, which keeps them there in `local_development.rs` and `services.rs`
/// of its desktop app (a source of that repository, so the name is held here and not read from it).
pub const POD_DEVELOPMENT_STATE: &str = ".sylo3-development";

/// The folders below the home folder, other than the family's, that hold Sylo's own state.
pub const FOLDERS: [&str; 3] = [MAINTAINER_STATE, VAULT_REAL_STATE, POD_DEVELOPMENT_STATE];

/// The development build of Sylo RS's desktop app (its identifier in `local_development.rs`) and the daily channel's folder of runtime data
/// (`tools/sylo-dev.sh`), which keep their data in the `Library` as the app's own identifier does.
pub const DEVELOPMENT_APP: &str = "im.sylo.desktop.development";
pub const DAILY_CHANNEL_APP: &str = "im.sylo.dev";

/// The dev environment's build ("Sylo Dev", `tauri.dev.json`), which connects its window to the dev environment's edge.
pub const DEV_ENV_APP: &str = "im.sylo.desktop.dev";

/// The identifiers whose data, settings, caches and logs in the `Library` are Sylo's own, for every channel: this app on production and on
/// staging (`sensitive`), the dev environment's build, and the development build and the daily channel.
pub const APP_IDS: [&str; 5] = [OWN_APP, STAGING_APP, DEV_ENV_APP, DEVELOPMENT_APP, DAILY_CHANNEL_APP];

/// The folder, in the app's own data folder of each channel, that holds the store of the person's chats with people (the chats spec, rule 54.1;
/// device-host rule 23): what the desktop app's shelf keeps there (`chats::shelf`) and what the host's fences are tested to keep from every op and
/// program, named once.
pub const CHATS_STORE: &str = "chats";

/// The stores of the person's chats with people on a Mac, for every channel (`APP_IDS`), in `home` (canonical): `Library/Application Support/<id>/chats`.
/// Rule 23 protects them as the rest of the `Library` (`paths::is_protected`), and rule 104 (iii) refuses them to every program with the rest of the
/// app's data (the host's `reserved` list); the tests of both name these paths rather than leaning on the folders above them.
pub fn chats_stores(home: &str) -> Vec<String> {
    APP_IDS.iter().map(|id| format!("{home}/Library/Application Support/{id}/{CHATS_STORE}")).collect()
}

/// Whether `name`, a name in the home folder's `.config`, is one of Sylo's own: `sylo`, or `sylo` and then a character that is no letter or digit,
/// in any case.
pub fn is_own(name: &str) -> bool {
    named(name, FAMILY)
}

/// Whether `name` is `stem` or `stem` and then a character that is no letter or digit, in any case: the case a file system that does not tell
/// them apart folds (ASCII, and the long s, which the file system folds to `s`). `stem` is lower-case letters.
pub fn named(name: &str, stem: &str) -> bool {
    let mut letters = name.chars().map(|letter| if letter == '\u{17f}' { 's' } else { letter.to_ascii_lowercase() });
    stem.chars().all(|want| letters.next() == Some(want)) && name.chars().nth(stem.chars().count()).is_none_or(|next| !next.is_ascii_alphanumeric())
}

/// The folders of the family in `home` (a canonical path), as `(folder, stem)`: the names in `folder` that are `stem` or begin with it
/// (`named`), however many there are and whenever they are made. What a sandbox refuses by pattern, so that a name made after it started is
/// refused too.
pub fn families(home: &str) -> Vec<(String, &'static str)> {
    vec![(format!("{home}/{CONFIG_FOLDER}"), FAMILY)]
}

/// Sylo's own places in `home`'s as paths: `BASE_PATH` and the `FOLDERS`, whether they are there yet or not (a place not there yet is fenced
/// too, so that the folder cannot be made by a program and filled), and every name of the family that is there (`is_own`). A folder that cannot
/// be listed adds nothing, since the base is named in any case. For what takes no pattern (the Codex run's list of places, which names the real
/// paths that are there) and for the places a link may lead away from the name (a sandbox refuses a link's target and the folders above it).
pub fn places(home: &Path) -> Vec<String> {
    let Some(root) = home.to_str() else { return Vec::new() };
    // Paths are `/`-separated text here, on every platform, as the rules about them are (`changes`).
    let mut found: Vec<String> = vec![format!("{root}/{BASE_PATH}")];
    let mut add = |place: String| {
        if !found.contains(&place) {
            found.push(place);
        }
    };
    if let Ok(entries) = std::fs::read_dir(home.join(CONFIG_FOLDER)) {
        let mut names: Vec<String> = entries.filter_map(|entry| entry.ok()?.file_name().into_string().ok()).filter(|name| is_own(name)).collect();
        names.sort();
        for name in names {
            add(format!("{root}/{CONFIG_FOLDER}/{name}"));
        }
    }
    for folder in FOLDERS {
        add(format!("{root}/{folder}"));
    }
    found
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The value of an `export const NAME = "..."` of the protocol package's `sylo-config.ts`.
    fn exported(name: &str) -> String {
        let source = include_str!("../../../../../packages/protocol/src/box/sylo-config.ts");
        let line = source.lines().find(|line| line.starts_with(&format!("export const {name} = "))).unwrap_or_else(|| panic!("{name} is exported"));
        line.split('"').nth(1).unwrap_or_else(|| panic!("{name} is a string")).to_owned()
    }

    // The box's computer names its folder from the protocol package's `SYLO_CONFIG_FOLDER`, the host fences `BASE_PATH`: one folder, read from the
    // source of the one and held equal to the other, so that moving the box's folder without the host's list turns this red.
    #[test]
    fn the_folder_the_box_keeps_its_keys_in_is_the_one_fenced_off() {
        let source = include_str!("../../../../../packages/protocol/src/box/sylo-config.ts");
        assert_eq!(exported("SYLO_CONFIG_FOLDER"), BASE_PATH);
        assert_eq!(BASE_PATH, format!("{CONFIG_FOLDER}/{FAMILY}"));
        assert!(source.contains("export const KEPT_KEYS_FOLDER = `${SYLO_CONFIG_FOLDER}/secrets`;"), "the keys are in the folder");
        assert!(source.contains("export const MCP_REGISTRY_FILE = `${SYLO_CONFIG_FOLDER}/mcp.json`;"), "the registry is in the folder");
    }

    // The maintainers' tools (`tools/chat`, `tools/src/vault-real`) name their folders from the protocol package's constants, which these are held
    // equal to: a tool that moves its folder moves the constant, and the fence of the host turns red until it follows.
    #[test]
    fn the_folders_the_maintainers_tools_keep_their_state_in_are_the_ones_fenced_off() {
        assert_eq!(exported("MAINTAINER_STATE_FOLDER"), MAINTAINER_STATE);
        assert_eq!(exported("VAULT_REAL_STATE_FOLDER"), VAULT_REAL_STATE);
        for folder in FOLDERS {
            assert!(!folder.starts_with('/') && !folder.ends_with('/') && !folder.contains(".."), "{folder} is a path below the home folder");
        }
    }

    // The identifiers of this app's channels are the ones the build ships with, and the app data folders of the others are the ones named once.
    #[test]
    fn the_apps_data_folders_are_those_of_every_channel() {
        let config: serde_json::Value = serde_json::from_str(include_str!("../../tauri.conf.json")).expect("tauri.conf.json parses");
        assert_eq!(config["identifier"].as_str(), Some(APP_IDS[0]));
        for overlay in [include_str!("../../tauri.staging.json"), include_str!("../../tauri.production.json"), include_str!("../../tauri.dev.json")] {
            let overlay: serde_json::Value = serde_json::from_str(overlay).expect("a channel's overlay parses");
            assert!(APP_IDS.contains(&overlay["identifier"].as_str().expect("an identifier")));
        }
        assert_eq!(APP_IDS, ["im.sylo.desktop", "im.sylo.desktop.staging", "im.sylo.desktop.dev", "im.sylo.desktop.development", "im.sylo.dev"]);
    }

    #[test]
    fn a_name_is_sylos_when_it_is_sylo_or_sylo_and_a_separator() {
        // a character that is no ASCII letter or digit ends the name, as the sandbox's pattern reads it (`[^A-Za-z0-9]`)
        for own in ["sylo", "Sylo", "SYLO", "sylo-app", "sylo-slack-agent", "sylo_x", "sylo.json", "Sylo-App", "ſylo", "ſYLO-late", "syloé"] {
            assert!(is_own(own), "{own}");
        }
        for other in ["", "syl", "sylophone", "sylo2", "mysylo", "homebrew", "gh", "-sylo", "xsylo-app", "ſyloo"] {
            assert!(!is_own(other), "{other}");
        }
    }

    #[cfg(unix)]
    #[test]
    fn the_base_and_the_folders_are_named_whether_they_are_there_or_not_and_every_name_of_sylos_that_is_there_is_found() {
        let home = crate::testing::TempDir::new("own-config");
        let root = home.canonical();
        let fixed: Vec<String> = FOLDERS.iter().map(|folder| format!("{root}/{folder}")).collect();
        let nothing: Vec<String> = std::iter::once(format!("{root}/.config/sylo")).chain(fixed.iter().cloned()).collect();
        assert_eq!(places(Path::new(&root)), nothing, "nothing there yet");
        for name in ["sylo", "sylo-app", "sylophone", "gh", "Sylo-Slack-Agent"] {
            std::fs::create_dir_all(home.path().join(".config").join(name)).expect("a folder");
        }
        let found = places(Path::new(&root));
        for want in ["sylo", "sylo-app", "Sylo-Slack-Agent"] {
            assert!(found.contains(&format!("{root}/.config/{want}")), "{want}: {found:?}");
        }
        for want in &fixed {
            assert!(found.contains(want), "{want}: {found:?}");
        }
        assert!(!found.iter().any(|place| place.ends_with("sylophone") || place.ends_with("/gh")), "{found:?}");
        assert_eq!(found.iter().filter(|place| place.ends_with("/.config/sylo")).count(), 1, "the base once: {found:?}");
        assert_eq!(families(&root), [(format!("{root}/.config"), "sylo")]);
    }
}
