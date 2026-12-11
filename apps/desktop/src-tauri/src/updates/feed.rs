//! What the app takes from its feed beyond the updater plugin's own checks, as pure rules. The feed isn't signed (the archive is), so nothing in
//! it is believed further than these allow:
//!
//! - **The version.** Only a strictly newer build is offered (semver, which the plugin compares), and only in this channel's own form: a
//!   staging build takes `X.Y.Z-staging.N` alone, a production build `X.Y.Z` alone, with no build metadata either way. So a feed can't take the
//!   app back, nor move it to the other channel.
//! - **The address.** Every file is fetched over https from the feed's own host and port, with no credentials, query or fragment, at exactly
//!   `<the feed's folder>/releases/<that version>/Sylo_<that version>_<kind>`, the release layout the link Worker serves and the release
//!   tools write (`tools/src/desktop-release.ts`). So a feed can't point the app at another host, another folder or another release's file.
//! - **The download page** a `.deb` build is sent to is made by the app from the feed it was built with, never read from the feed.

use tauri::Url;

/// Where a `.deb` build is sent, on the feed's host: Sylo's download page, which shows the current release's files with their SHA-256 and how to
/// verify them (`apps/link/src/download-page.ts`). Not the direct link to the `.deb`, which would start a download the person didn't see.
const DOWNLOAD_PAGE: &str = "/download";

/// Whether a build of `channel` running `running` (its pre-release, `staging.12` or empty) may be offered `remote` (the feed's pre-release
/// and build metadata), which the plugin found `newer` than it.
pub fn offered(channel: &str, running: &str, remote_pre: &str, remote_build: &str, newer: bool) -> bool {
    newer && remote_build.is_empty() && in_form(channel, remote_pre) && in_form(channel, running)
}

/// Whether a pre-release is in a channel's form: `staging.<number>` on staging, none on production, `dev.<number>` for an owner's dev app.
fn in_form(channel: &str, pre: &str) -> bool {
    match channel {
        "staging" => pre.strip_prefix("staging.").is_some_and(|run| !run.is_empty() && run.bytes().all(|byte| byte.is_ascii_digit())),
        "production" => pre.is_empty(),
        // the owner's dev app: `dev.<number>`, made by the deployer
        "dev" => pre.strip_prefix("dev.").is_some_and(|run| !run.is_empty() && run.bytes().all(|byte| byte.is_ascii_digit())),
        _ => false,
    }
}

/// Whether `download` is where `version`'s file may be fetched from, for a feed read at `feed`: https, the feed's own host and port, no
/// credentials, query or fragment, and the path `<feed folder>/releases/<version>/Sylo_<version>_<kind>`.
pub fn release_file(feed: &Url, version: &str, download: &Url) -> bool {
    if !plain_https(feed) || !plain_https(download) || download.query().is_some() || download.fragment().is_some() {
        return false;
    }
    if download.host_str() != feed.host_str() || download.port_or_known_default() != feed.port_or_known_default() {
        return false;
    }
    let Some(folder) = feed.path().rsplit_once('/').map(|(folder, _)| folder) else {
        return false;
    };
    let Some(file) = download
        .path()
        .strip_prefix(folder)
        .and_then(|rest| rest.strip_prefix("/releases/"))
        .and_then(|rest| rest.strip_prefix(version))
        .and_then(|rest| rest.strip_prefix('/'))
    else {
        return false;
    };
    let named = file.strip_prefix("Sylo_").and_then(|rest| rest.strip_prefix(version)).and_then(|rest| rest.strip_prefix('_'));
    !version.is_empty() && named.is_some_and(|kind| !kind.is_empty() && kind.bytes().all(|byte| byte.is_ascii_alphanumeric() || b"._-".contains(&byte)))
}

/// An https address with a host and no credentials.
fn plain_https(url: &Url) -> bool {
    url.scheme() == "https" && url.username().is_empty() && url.password().is_none() && url.host_str().is_some_and(|host| !host.is_empty())
}

/// Where a `.deb` build is sent for a newer one: Sylo's download page on the feed's own host and port, over https. Nothing from the feed's
/// answer is in it, and a feed with credentials, or not over https, gives none.
pub fn download_page(feed: &Url) -> Option<Url> {
    if !plain_https(feed) {
        return None;
    }
    let mut page = feed.clone();
    page.set_path(DOWNLOAD_PAGE);
    page.set_query(None);
    page.set_fragment(None);
    Some(page)
}

#[cfg(test)]
mod tests {
    use tauri::Url;

    use super::{download_page, offered, release_file};

    fn url(text: &str) -> Url {
        Url::parse(text).expect("a test address parses")
    }

    const FEED: &str = "https://link.example/download/desktop/latest.json";

    #[test]
    fn a_build_takes_only_newer_builds_of_its_own_channels_form() {
        assert!(offered("staging", "staging.12", "staging.13", "", true));
        assert!(offered("production", "", "", "", true), "a release takes a release");
        assert!(!offered("staging", "staging.12", "staging.12", "", false), "nothing that isn't newer");
        assert!(!offered("staging", "staging.12", "", "", true), "a release is not for a staging app");
        assert!(!offered("production", "", "staging.57", "", true), "a staging build is not for a release's app, whatever its number");
        assert!(!offered("staging", "staging.12", "beta.1", "", true), "nor another channel");
        assert!(!offered("staging", "staging.12", "staging.x", "", true), "nor a staging build without its run number");
        assert!(!offered("staging", "staging.12", "staging.13.1", "", true));
        assert!(!offered("production", "", "", "build.5", true), "no build metadata, which semver orders as equal");
        assert!(!offered("staging", "", "staging.13", "", true), "a running build outside its channel's form takes nothing");
        assert!(!offered("beta", "beta.1", "beta.2", "", true), "an unknown channel takes nothing");
        assert!(offered("dev", "dev.5", "dev.6", "", true));
        assert!(!offered("dev", "dev.5", "staging.6", "", true) && !offered("dev", "dev.5", "", "", true), "no other channel's build");
        assert!(!offered("dev", "dev.5", "dev.x", "", true) && !offered("dev", "dev.5", "dev.6", "m1", true));
        assert!(!offered("staging", "staging.5", "dev.6", "", true) && !offered("production", "", "dev.6", "", true), "a dev build is no other channel's");
    }

    #[test]
    fn each_file_comes_from_its_own_release_folder_on_the_feeds_host() {
        let feed = url(FEED);
        let at = |path: &str| url(&format!("https://link.example{path}"));
        for (version, file) in [
            ("1.4.0", "/download/desktop/releases/1.4.0/Sylo_1.4.0_universal.app.tar.gz"),
            ("1.4.0", "/download/desktop/releases/1.4.0/Sylo_1.4.0_x64-setup.exe"),
            ("1.4.0-staging.57", "/download/desktop/releases/1.4.0-staging.57/Sylo_1.4.0-staging.57_amd64.AppImage"),
        ] {
            assert!(release_file(&feed, version, &at(file)), "{file}");
        }
        assert!(release_file(&feed, "1.4.0", &url("https://link.example:443/download/desktop/releases/1.4.0/Sylo_1.4.0_universal.app.tar.gz")));
        // a proof feed served from this machine keeps its port and its own folder
        let proof = url("https://127.0.0.1:8443/desktop/latest.json");
        assert!(release_file(&proof, "1.4.0", &url("https://127.0.0.1:8443/desktop/releases/1.4.0/Sylo_1.4.0_universal.app.tar.gz")));
    }

    #[test]
    fn nothing_else_is_fetched() {
        let feed = url(FEED);
        for other in [
            "http://link.example/download/desktop/releases/1.4.0/Sylo_1.4.0_universal.app.tar.gz",
            "https://link.example:8443/download/desktop/releases/1.4.0/Sylo_1.4.0_universal.app.tar.gz",
            "https://other.example/download/desktop/releases/1.4.0/Sylo_1.4.0_universal.app.tar.gz",
            "https://link.example.evil.example/download/desktop/releases/1.4.0/Sylo_1.4.0_universal.app.tar.gz",
            "https://user@link.example/download/desktop/releases/1.4.0/Sylo_1.4.0_universal.app.tar.gz",
            "https://user:pass@link.example/download/desktop/releases/1.4.0/Sylo_1.4.0_universal.app.tar.gz",
            "https://link.example/download/desktop/releases/1.4.0/Sylo_1.4.0_universal.app.tar.gz?x=1",
            "https://link.example/download/desktop/releases/1.4.0/Sylo_1.4.0_universal.app.tar.gz#top",
            "https://link.example/download/desktop/releases/1.3.9/Sylo_1.3.9_universal.app.tar.gz",
            "https://link.example/download/desktop/releases/1.4.0/Sylo_1.3.9_universal.app.tar.gz",
            "https://link.example/download/desktop/releases/1.4.0/Other_1.4.0_universal.app.tar.gz",
            "https://link.example/download/desktop/releases/1.4.0/Sylo_1.4.0_",
            "https://link.example/download/desktop/releases/1.4.0/sub/Sylo_1.4.0_universal.app.tar.gz",
            "https://link.example/download/desktop/releases/1.4.0/Sylo_1.4.0_a%2Fb",
            "https://link.example/download/desktop/releases/1.4.0/../1.3.9/Sylo_1.4.0_universal.app.tar.gz",
            "https://link.example/download/elsewhere/releases/1.4.0/Sylo_1.4.0_universal.app.tar.gz",
            "https://link.example/desktop/releases/1.4.0/Sylo_1.4.0_universal.app.tar.gz",
            "https://link.example/download/desktop/latest.json",
            "file:///download/desktop/releases/1.4.0/Sylo_1.4.0_universal.app.tar.gz",
        ] {
            assert!(!release_file(&feed, "1.4.0", &url(other)), "{other}");
        }
        assert!(
            !release_file(
                &url("http://link.example/download/desktop/latest.json"),
                "1.4.0",
                &url("http://link.example/download/desktop/releases/1.4.0/Sylo_1.4.0_x")
            ),
            "a feed read over http offers nothing"
        );
        assert!(!release_file(&feed, "", &url("https://link.example/download/desktop/releases//Sylo__x")), "no version, no file");
    }

    #[test]
    fn a_package_is_sent_to_the_download_page_on_the_feeds_own_host() {
        let page = download_page(&url("https://link.example/download/desktop/latest.json?x=1#top")).expect("an https feed has a page");
        assert_eq!(page.as_str(), "https://link.example/download");
        let proof = download_page(&url("https://127.0.0.1:8443/latest.json")).expect("a proof feed keeps its port");
        assert_eq!(proof.as_str(), "https://127.0.0.1:8443/download");
        for other in [
            "http://link.example/latest.json",
            "https://user@link.example/latest.json",
            "https://user:pass@link.example/latest.json",
            "file:///tmp/latest.json",
        ] {
            assert!(download_page(&url(other)).is_none(), "{other}");
        }
    }
}
