//! The channels the app updates on, fixed when it is built and never taken from the page, a file or the feed: `SYLO_UPDATE_CHANNEL` names one
//! (`tools/ci/rust.sh desktop build --channel <c>` sets it, and refuses it from anywhere else), as `SYLO_EDGE_URL` names the edge. Each channel
//! has the identifier its builds carry, its feed on the link Worker, and the minisign public key its releases are signed with, one key per
//! channel, so a staging key can never sign a production update.
//!
//! A build with no channel (a developer's) has no updater. A channel whose key isn't known yet has none either: the app asks nothing and says
//! so once in its log, and a channel build's own tests refuse it (`a_channel_build_carries_its_channels_key`), so no release of it is made
//! that could never update.

/// One channel: who its builds are, where they ask, and whose signature they take.
#[derive(Debug, PartialEq, Eq)]
pub struct Channel {
    /// The channel's name, as `--channel` gives it.
    pub name: &'static str,
    /// The identifier a build of this channel carries (its overlay's, `tauri.<name>.json`): a build that names the channel under another
    /// identity updates nothing.
    pub identifier: &'static str,
    /// The feed, Tauri's static `latest.json`, which the link Worker serves from the channel's bucket (`apps/link`, `/download/desktop/`).
    pub feed: &'static str,
    /// The minisign public key, as base64 of the `.key.pub` file `tauri signer generate` writes: the only key whose signatures this channel
    /// takes. `None` until the key exists.
    pub key: Option<&'static str>,
}

/// Staging's update key (minisign key id 523B7E409857274F), which signs every staging release.
const STAGING_KEY: &str =
    "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IDUyM0I3RTQwOTg1NzI3NEYKUldSUEoxZVlRSDQ3VXFCVXdTamxJWldPYk50WktFYkgxUEU5UjJLZXB0ZGhoQjhodFpLR2MyQ2QK";

/// Production's update key (minisign key id BF760D9155D541A4), which signs every production release.
const PRODUCTION_KEY: &str =
    "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IEJGNzYwRDkxNTVENTQxQTQKUldTa1FkVlZrUTEydnc2Q3dKd3hwUGpuVHVxRXE4VHorT1psaG05SjZZdW44T1BONkQydUUwejIK";

/// Every channel.
pub const CHANNELS: [Channel; 2] = [
    Channel {
        name: "staging",
        identifier: "im.sylo.desktop.staging",
        feed: "https://link.staging.sylo.im/download/desktop/latest.json",
        key: Some(STAGING_KEY),
    },
    Channel { name: "production", identifier: "im.sylo.desktop", feed: "https://sylo.im/download/desktop/latest.json", key: Some(PRODUCTION_KEY) },
];

/// The owner's dev app's update key (minisign key id 3FA12246DBFE0A9D), which signs every build the deployer publishes for the personal dev environment's
/// own app (`im.sylo.desktop.<owner>`). It is no channel of `CHANNELS`: that app is a developer's build in every other way (no channel gates, no pinned runtime).
const OWNER_KEY: &str =
    "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IDNGQTEyMjQ2REJGRTBBOUQKUldTZEN2N2JSaUtoUDZoZmtITkRBN0kwRFZEczFZZG5rVkF4VlBxRTZSL0d1cEV4TGVYLzFTVXQK";

/// The dev app's feed, fixed when it was built (`rust.sh desktop build --owner <name> --owner-feed <https address>`, which sets `SYLO_OWNER_UPDATE_FEED`): a
/// build made without one has none, and neither has any channel's build (the tool refuses the variable beside `--channel`).
pub const fn owner_feed() -> Option<&'static str> {
    option_env!("SYLO_OWNER_UPDATE_FEED")
}

/// The name an owner's dev app updates under, which `feed::offered` takes the form `X.Y.Z-dev.N` of.
pub const OWNER_CHANNEL: &str = "dev";

/// Whether `feed` is one an owner's dev app may read: https on a host, with no credentials, query or fragment, ending in `/desktop/latest.json` (the folder
/// `feed::release_file` then takes every file from).
pub fn owner_feed_is_plain(feed: &str) -> bool {
    let Ok(url) = tauri::Url::parse(feed) else {
        return false;
    };
    url.scheme() == "https"
        && url.host_str().is_some_and(|host| !host.is_empty())
        && url.username().is_empty()
        && url.password().is_none()
        && url.query().is_none()
        && url.fragment().is_none()
        && url.path().ends_with("/desktop/latest.json")
}

/// The feed and key of the owner's dev app, when this build is one: no channel was compiled in, its identifier is `im.sylo.desktop.<owner>` (not a channel's),
/// and it was built with a plain feed. Anything else updates nothing.
pub fn of_owner_build(identifier: &str) -> Option<(&'static str, &'static str)> {
    let feed = owner_feed().filter(|feed| owner_feed_is_plain(feed))?;
    let owner = identifier.strip_prefix("im.sylo.desktop.")?;
    let is_owner = !owner.is_empty() && owner.bytes().all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit());
    (compiled().is_none() && is_owner && CHANNELS.iter().all(|channel| channel.identifier != identifier)).then_some((feed, OWNER_KEY))
}

/// The channel called `name`, if there is one.
pub fn named(name: &str) -> Option<&'static Channel> {
    CHANNELS.iter().find(|channel| channel.name == name)
}

/// What this build was made for, as `SYLO_UPDATE_CHANNEL` said when it was compiled: `None` for a developer's build, which names none.
pub const fn compiled() -> Option<&'static str> {
    option_env!("SYLO_UPDATE_CHANNEL")
}

/// Why this build checks for no update, or `None` when it does: the reasons are the log's, said once at launch.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Off {
    /// A developer's build: no channel was named.
    NoChannel,
    /// The name isn't one of the channels.
    UnknownChannel,
    /// The channel's key doesn't exist yet.
    NoKey,
    /// The build carries another identity than its channel's.
    OtherIdentity,
}

impl Off {
    /// The log line's name.
    pub const fn event(self) -> &'static str {
        match self {
            Self::NoChannel => "update.off.no_channel",
            Self::UnknownChannel => "update.off.unknown_channel",
            Self::NoKey => "update.off.channel_has_no_key",
            Self::OtherIdentity => "update.off.identifier_is_not_the_channels",
        }
    }
}

/// The channel a build named `compiled` with identifier `identifier` updates on, and its key; or why it updates on none.
pub fn choose(compiled: Option<&str>, identifier: &str) -> Result<(&'static Channel, &'static str), Off> {
    let channel = named(compiled.ok_or(Off::NoChannel)?).ok_or(Off::UnknownChannel)?;
    let key = channel.key.ok_or(Off::NoKey)?;
    if channel.identifier != identifier {
        return Err(Off::OtherIdentity);
    }
    Ok((channel, key))
}

/// This build's channel and key, when it has both: what registers the updater plugin at all.
pub fn of_this_build(identifier: &str) -> Result<(&'static Channel, &'static str), Off> {
    choose(compiled(), identifier)
}

#[cfg(test)]
mod tests {
    use serde_json::Value;
    use tauri::Url;

    use super::{CHANNELS, Off, choose, compiled, named, owner_feed};
    use crate::updates::testing::base64_decode;

    #[test]
    fn each_channel_reads_its_own_feed_over_https_on_the_link_worker() {
        for channel in &CHANNELS {
            let feed = Url::parse(channel.feed).expect("the feed parses");
            assert_eq!(feed.scheme(), "https", "{}", channel.name);
            assert_eq!(feed.path(), "/download/desktop/latest.json", "{}", channel.name);
            assert!(feed.query().is_none() && feed.fragment().is_none() && feed.username().is_empty() && feed.port().is_none(), "{}", channel.name);
        }
        assert_ne!(CHANNELS[0].feed, CHANNELS[1].feed);
    }

    // The host core turns its gates off by the channel it was compiled for, and the app's updater by its own: they must be the one channel, or a staging app
    // would run production's gates (or the reverse). Both are `None` in a developer's build and in a test of no channel.
    #[test]
    fn the_host_core_is_compiled_for_the_apps_channel() {
        assert_eq!(sylo_host_core::build_gates::channel(), compiled());
    }

    #[test]
    fn each_channels_identity_is_its_overlays() {
        for (channel, overlay) in [("staging", include_str!("../../tauri.staging.json")), ("production", include_str!("../../tauri.production.json"))] {
            let overlay: Value = serde_json::from_str(overlay).expect("the overlay parses");
            assert_eq!(overlay["identifier"].as_str(), named(channel).map(|channel| channel.identifier), "{channel}");
            assert!(overlay.get("plugins").is_none(), "{channel}'s overlay sets no plugin: the feed and the key are this table's");
        }
    }

    // The name is what a person sees and what an installer files the app under. Its data, keys, updates and login entries follow the
    // identifier, so staging's is what it was while its name tells it from production's.
    #[test]
    fn each_channel_has_its_own_name_and_the_identifier_it_always_had() {
        let of = |config: &str| {
            let config: Value = serde_json::from_str(config).expect("the configuration parses");
            (config["identifier"].as_str().map(String::from), config["productName"].as_str().map(String::from))
        };
        let names = |identifier: &str, name: &str| (Some(String::from(identifier)), Some(String::from(name)));
        assert_eq!(of(include_str!("../../tauri.staging.json")), names("im.sylo.desktop.staging", "Sylo Staging"));
        assert_eq!(of(include_str!("../../tauri.production.json")), names("im.sylo.desktop", "Sylo"));
        assert_eq!(of(include_str!("../../tauri.dev.json")), names("im.sylo.desktop.dev", "Sylo Dev"));
        assert_eq!(of(include_str!("../../tauri.conf.json")), names("im.sylo.desktop", "Sylo"));
    }

    #[test]
    fn the_key_is_compiled_in_here_and_nowhere_else() {
        let config: Value = serde_json::from_str(include_str!("../../tauri.conf.json")).expect("tauri.conf.json");
        // The plugin's configuration needs a key to parse; the one it uses is the channel's, set when it is registered.
        assert_eq!(config["plugins"]["updater"]["pubkey"], Value::from(""));
        assert_eq!(config["plugins"]["updater"]["requireSignedVersion"], Value::from(true));
        assert!(config["plugins"]["updater"].get("endpoints").is_none());
    }

    #[test]
    fn every_key_is_a_minisign_public_key_and_no_two_channels_share_one() {
        let mut ids = Vec::new();
        for channel in CHANNELS.iter().filter(|channel| channel.key.is_some()) {
            let file = base64_decode(channel.key.unwrap_or_default()).expect("the key is base64");
            let file = String::from_utf8(file).expect("the key file is text");
            let mut lines = file.lines();
            assert!(lines.next().is_some_and(|line| line.starts_with("untrusted comment: ")), "{}", channel.name);
            let key = base64_decode(lines.next().unwrap_or_default()).expect("the key line is base64");
            assert_eq!(key.len(), 42, "{}: the algorithm, the key id and the Ed25519 key", channel.name);
            assert_eq!(&key[..2], b"Ed", "{}", channel.name);
            ids.push(key[2..10].to_vec());
        }
        let count = ids.len();
        ids.dedup();
        assert_eq!(ids.len(), count, "one key per channel");
    }

    #[test]
    fn a_build_updates_only_on_a_named_channel_with_its_key_and_its_identity() {
        assert_eq!(choose(None, "im.sylo.desktop"), Err(Off::NoChannel), "a developer's build");
        assert_eq!(choose(Some("beta"), "im.sylo.desktop"), Err(Off::UnknownChannel));
        let staging = choose(Some("staging"), "im.sylo.desktop.staging").expect("staging has its key");
        assert_eq!(staging.0.name, "staging");
        assert_eq!(Some(staging.1), staging.0.key);
        assert_eq!(choose(Some("staging"), "im.sylo.desktop"), Err(Off::OtherIdentity), "a staging build under production's identity");
        let production = choose(Some("production"), "im.sylo.desktop").expect("production has its key");
        assert_eq!(production.0.name, "production");
        assert_eq!(choose(Some("production"), "im.sylo.desktop.staging"), Err(Off::OtherIdentity));
    }

    #[test]
    fn a_channel_build_carries_its_channels_key() {
        // Run in every channel build (`rust.sh desktop build --channel`): a release whose channel has no key would never update, so it fails here.
        if let Some(name) = compiled() {
            let channel = named(name).unwrap_or_else(|| panic!("SYLO_UPDATE_CHANNEL names no channel: {name}"));
            assert!(channel.key.is_some(), "the {name} channel has no update key in src/updates/channel.rs: add its public key before building it");
        }
    }

    #[test]
    fn the_owner_apps_key_is_its_own_minisign_key() {
        let file = String::from_utf8(base64_decode(super::OWNER_KEY).expect("the key is base64")).expect("text");
        assert!(file.starts_with("untrusted comment: minisign public key: "));
        let key = base64_decode(file.lines().nth(1).unwrap_or_default()).expect("the key line is base64");
        assert_eq!((key.len(), &key[..2]), (42, &b"Ed"[..]));
        for channel in CHANNELS.iter().filter(|channel| channel.key.is_some()) {
            assert_ne!(channel.key, Some(super::OWNER_KEY), "{}: no channel's key signs the dev app's updates", channel.name);
        }
    }

    #[test]
    fn the_owner_apps_feed_must_be_plain_https_in_a_desktop_folder() {
        use super::owner_feed_is_plain as plain;
        assert!(plain("https://dev.example/dl-x/t-y/desktop/latest.json"));
        for bad in [
            "http://dev.example/t/desktop/latest.json",
            "https://user@dev.example/t/desktop/latest.json",
            "https://dev.example/t/desktop/latest.json?x=1",
            "https://dev.example/t/desktop/latest.json#a",
            "https://dev.example/t/latest.json",
            "https:///desktop/latest.json",
            "not a url",
            "",
        ] {
            assert!(!plain(bad), "{bad}");
        }
    }

    #[test]
    fn a_build_with_no_feed_compiled_in_updates_nothing() {
        // The tests run without SYLO_OWNER_UPDATE_FEED (rust.sh sets it only on an owner's build), and a channel's build never has it.
        if owner_feed().is_none() {
            assert_eq!(super::of_owner_build("im.sylo.desktop.dev"), None);
        } else {
            assert!(compiled().is_none(), "a channel's build holds no owner feed");
        }
        assert_eq!(super::of_owner_build("im.sylo.desktop"), None);
        assert_eq!(super::of_owner_build("im.sylo.desktop.staging"), None);
    }

    #[test]
    fn the_reasons_are_named_for_the_log() {
        for off in [Off::NoChannel, Off::UnknownChannel, Off::NoKey, Off::OtherIdentity] {
            assert!(off.event().starts_with("update.off."));
        }
    }
}
