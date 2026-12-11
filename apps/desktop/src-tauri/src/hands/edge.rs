//! Where the host connects: the address of your Sylo's edge, fixed when the app is built (`SYLO_EDGE_URL`) and never taken from the page, a
//! file or a frame. A build made without one links to nothing. Only our own deployments are known here, each with the environment its
//! tokens name, so a build for any other address links to nothing either. Which one a build may take is fixed by the build too:
//! production's edge alone for a production channel's build, the dev environment's only for the dev build's identity, staging's for any
//! other; and no build but a production channel's takes production's.

use tauri::Url;

/// The one path of the edge a connection opens at.
const CONNECT: &str = "/connect";
/// Staging's edge, as the app's own staging build names it.
const STAGING_HOST: &str = "edge.staging.sylo.im";
/// The dev environment's edge, a copy of staging's that runs as staging, so its tokens name `staging`.
const DEV_HOST: &str = "edge.dev.sylo.im";
/// The dev build's identity (`tauri.dev.json`): the one build that takes the dev environment's edge, and that takes no other over TLS.
const DEV_IDENTIFIER: &str = sylo_host_core::own_config::DEV_ENV_APP;
/// Production's edge, as the app's own production build names it.
const PRODUCTION_HOST: &str = "edge.sylo.im";
/// The release channel whose builds take production's edge and no other, this machine's included.
const PRODUCTION_CHANNEL: &str = "production";
/// The environment production's tokens name.
const PRODUCTION_ENV: &str = "production";
/// The environment the tokens of staging, and of the dev environment that runs as staging, name.
const STAGING_ENV: &str = "staging";
/// This machine, for a local build's edge, over a socket nothing else on the network can read.
const LOCAL_HOST: &str = "127.0.0.1";

/// The edge a build connects to, and the environment a token must name before the host sends it there.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Edge {
    url: String,
    env: &'static str,
}

impl Edge {
    /// The WebSocket address of the edge's `/connect`.
    pub fn url(&self) -> &str {
        &self.url
    }

    /// The environment this build's tokens name: `production`, `staging`, or `local`.
    pub const fn env(&self) -> &'static str {
        self.env
    }
}

/// The edge this build, whose identifier is `identifier`, was made for, or `None` for a build given no address, or one this build doesn't
/// take: it links to nothing.
pub fn of_this_build(identifier: &str) -> Option<Edge> {
    for_build(option_env!("SYLO_EDGE_URL")?, crate::updates::channel::compiled(), identifier)
}

/// The edge a build given `text`, compiled for the release channel `channel` (none for a developer's) with identity `identifier`, links to.
/// A production channel's build takes production's edge and nothing else, a local one included; the dev build takes the dev environment's
/// edge or a local one, any other build staging's or a local one. The address alone never decides it: a staging build given the dev
/// edge's address, or production's, links to nothing.
fn for_build(text: &str, channel: Option<&str>, identifier: &str) -> Option<Edge> {
    if channel == Some(PRODUCTION_CHANNEL) {
        return read(text, PRODUCTION_HOST, PRODUCTION_ENV).filter(|edge| edge.env == PRODUCTION_ENV);
    }
    read(text, if identifier == DEV_IDENTIFIER { DEV_HOST } else { STAGING_HOST }, STAGING_ENV)
}

/// The edge of a production channel's build given production's address, for tests elsewhere that need one.
#[cfg(test)]
pub fn of_a_production_build() -> Option<Edge> {
    for_build(&format!("wss://{PRODUCTION_HOST}{CONNECT}"), Some(PRODUCTION_CHANNEL), "im.sylo.desktop")
}

/// Reads an edge's address: `wss://` to staging's edge, or `ws://127.0.0.1` with any port for a local build, at `/connect` (or no path,
/// which means it). Anything else is no address: another scheme or host, a name in place of the local address, a user, a password, a query
/// or a fragment.
pub fn parse(text: &str) -> Option<Edge> {
    read(text, STAGING_HOST, STAGING_ENV)
}

/// `parse`, with `deployed` the one host taken over TLS and `env` the environment its tokens name.
fn read(text: &str, deployed: &str, env: &'static str) -> Option<Edge> {
    let url = Url::parse(text).ok()?;
    if !url.username().is_empty() || url.password().is_some() || url.query().is_some() || url.fragment().is_some() {
        return None;
    }
    if !matches!(url.path(), "/" | "" | CONNECT) {
        return None;
    }
    let (env, port) = match (url.scheme(), url.host_str()?) {
        ("wss", host) if host == deployed && url.port().is_none() => (env, String::new()),
        ("ws", LOCAL_HOST) => ("local", url.port().map(|port| format!(":{port}")).unwrap_or_default()),
        _ => return None,
    };
    Some(Edge { url: format!("{}://{}{port}{CONNECT}", url.scheme(), url.host_str()?), env })
}

#[cfg(test)]
mod tests {
    use super::{DEV_HOST, DEV_IDENTIFIER, Edge, PRODUCTION_HOST, STAGING_HOST, for_build, of_this_build, parse};

    fn edge(url: &str, env: &'static str) -> Option<Edge> {
        Some(Edge { url: String::from(url), env })
    }

    #[test]
    fn edge_url_is_wss_or_local() {
        assert_eq!(parse("wss://edge.staging.sylo.im/connect"), edge("wss://edge.staging.sylo.im/connect", "staging"));
        assert_eq!(parse("wss://edge.staging.sylo.im"), edge("wss://edge.staging.sylo.im/connect", "staging"), "no path means /connect");
        assert_eq!(parse("WSS://EDGE.staging.sylo.im/connect"), edge("wss://edge.staging.sylo.im/connect", "staging"), "as a browser reads it");
        assert_eq!(parse("ws://127.0.0.1:8787/connect"), edge("ws://127.0.0.1:8787/connect", "local"));
        assert_eq!(parse("ws://127.0.0.1:8799/"), edge("ws://127.0.0.1:8799/connect", "local"));
        assert_eq!(parse("ws://127.0.0.1/connect"), edge("ws://127.0.0.1/connect", "local"));
        // Built from the host it imitates, so it follows that host and the copy-out finds no other name under our zones here.
        let lookalike = format!("wss://{STAGING_HOST}.example.com/connect");
        for refused in [
            "",
            "edge.staging.sylo.im",
            // Without TLS only this machine, by its address: a name could be made to point elsewhere.
            "ws://edge.staging.sylo.im/connect",
            "ws://localhost:8787/connect",
            "ws://127.0.0.2:8787/connect",
            "ws://192.0.2.7:8787/connect",
            "ws://[::1]:8787/connect",
            "ws://0x7f.1:8787/connect/x",
            // Production's edge is a production channel's build's alone: an address read with no build to say whose is never production's.
            "wss://edge.sylo.im/connect",
            lookalike.as_str(),
            "wss://example.com/connect",
            "wss://127.0.0.1:8787/connect",
            "wss://edge.staging.sylo.im:8443/connect",
            "https://edge.staging.sylo.im/connect",
            "http://127.0.0.1:8787/connect",
            "wss://someone@edge.staging.sylo.im/connect",
            "wss://someone:word@edge.staging.sylo.im/connect",
            "ws://someone@127.0.0.1:8787/connect",
            "wss://edge.staging.sylo.im/connect?next=wss://example.com",
            "wss://edge.staging.sylo.im/connect#x",
            "wss://edge.staging.sylo.im/dev/reset",
            "wss://edge.staging.sylo.im/connect/",
            "ws://127.0.0.1:8787/connect/../dev",
            " wss://edge.staging.sylo.im/connect\nws://example.com",
        ] {
            assert_eq!(parse(refused), None, "{refused}");
        }
    }

    const STAGING_IDENTIFIER: &str = "im.sylo.desktop.staging";
    const PRODUCTION_IDENTIFIER: &str = "im.sylo.desktop";
    const STAGING: &str = "wss://edge.staging.sylo.im/connect";
    const DEV: &str = "wss://edge.dev.sylo.im/connect";
    const LOCAL: &str = "ws://127.0.0.1:8787/connect";

    #[test]
    fn the_dev_build_takes_the_dev_edge_and_no_other_deployment() {
        assert_eq!(for_build(DEV, None, DEV_IDENTIFIER), edge(DEV, "staging"), "dev runs as staging: its tokens name staging");
        assert_eq!(for_build("wss://edge.dev.sylo.im", None, DEV_IDENTIFIER), edge(DEV, "staging"), "no path means /connect");
        assert_eq!(for_build(LOCAL, None, DEV_IDENTIFIER), edge(LOCAL, "local"));
        // The lookalike and the zone the dev edge is under are built from its host, as in `edge_url_is_wss_or_local`.
        let lookalike = format!("wss://{DEV_HOST}.example.com/connect");
        let zone = format!("wss://{}/connect", DEV_HOST.split_once('.').expect("a host under a zone").1);
        for refused in [
            STAGING,
            "wss://edge.sylo.im/connect",
            "ws://edge.dev.sylo.im/connect",
            "wss://edge.dev.sylo.im:8443/connect",
            lookalike.as_str(),
            zone.as_str(),
            "wss://edge.jack.sylo.im/connect",
            "wss://edge.dev.sylo.im/connect?next=wss://example.com",
        ] {
            assert_eq!(for_build(refused, None, DEV_IDENTIFIER), None, "{refused}");
        }
    }

    #[test]
    fn a_staging_build_refuses_the_dev_edge() {
        for channel in [Some("staging"), None] {
            assert_eq!(for_build(DEV, channel, STAGING_IDENTIFIER), None, "{channel:?}");
            assert_eq!(for_build(STAGING, channel, STAGING_IDENTIFIER), edge(STAGING, "staging"), "{channel:?}");
        }
        // A developer's build carries tauri.conf.json's identity and no channel: staging's or a local edge, as before, and not dev's.
        assert_eq!(for_build(DEV, None, PRODUCTION_IDENTIFIER), None);
        assert_eq!(for_build(STAGING, None, PRODUCTION_IDENTIFIER), edge(STAGING, "staging"));
        assert_eq!(for_build(LOCAL, None, PRODUCTION_IDENTIFIER), edge(LOCAL, "local"));
        assert_eq!(parse(DEV), None, "an address read with no build to say whose is never dev's");
    }

    const PRODUCTION: &str = "wss://edge.sylo.im/connect";

    #[test]
    fn a_production_build_takes_productions_edge_and_no_other() {
        // The lookalike is built from the host it imitates, as in `edge_url_is_wss_or_local`.
        let lookalike = format!("wss://{PRODUCTION_HOST}.example.com/connect");
        for identifier in [PRODUCTION_IDENTIFIER, DEV_IDENTIFIER, STAGING_IDENTIFIER] {
            assert_eq!(for_build(PRODUCTION, Some("production"), identifier), edge(PRODUCTION, "production"), "{identifier}");
            assert_eq!(for_build("wss://edge.sylo.im", Some("production"), identifier), edge(PRODUCTION, "production"), "no path means /connect");
            for refused in [
                DEV,
                STAGING,
                // Not this machine either: a production build's tokens never go to an edge that is not production's.
                LOCAL,
                "ws://edge.sylo.im/connect",
                "wss://edge.sylo.im:8443/connect",
                "wss://someone@edge.sylo.im/connect",
                "wss://edge.sylo.im/connect?next=wss://example.com",
                "wss://edge.sylo.im/dev/reset",
                lookalike.as_str(),
                "wss://sylo.im/connect",
                "wss://example.com/connect",
                "",
            ] {
                assert_eq!(for_build(refused, Some("production"), identifier), None, "{identifier} {refused}");
            }
        }
    }

    #[test]
    fn no_other_build_takes_productions_edge() {
        for channel in [Some("staging"), None, Some("canary")] {
            for identifier in [PRODUCTION_IDENTIFIER, DEV_IDENTIFIER, STAGING_IDENTIFIER] {
                assert_eq!(for_build(PRODUCTION, channel, identifier), None, "{channel:?} {identifier}");
            }
        }
        assert_eq!(parse(PRODUCTION), None);
    }

    // Whatever address the build was given, it links only to an edge `for_build` takes for its channel and identity, and a build given none
    // links to nothing.
    #[test]
    fn this_builds_edge_is_one_for_build_takes() {
        let channel = crate::updates::channel::compiled();
        for identifier in [PRODUCTION_IDENTIFIER, DEV_IDENTIFIER, STAGING_IDENTIFIER] {
            match (option_env!("SYLO_EDGE_URL"), of_this_build(identifier)) {
                (None, edge) => assert_eq!(edge, None),
                (Some(given), edge) => assert_eq!(edge, for_build(given, channel, identifier)),
            }
            if let Some(edge) = of_this_build(identifier) {
                assert!(["production", "staging", "local"].contains(&edge.env()) && edge.url().ends_with("/connect"));
                assert_eq!(edge.env() == "production", channel == Some("production"), "production's edge and channel go together");
            }
        }
    }
}
