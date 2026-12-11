//! What a computer that hosts takes from its channel's feed, and how it checks what the feed points to, as the window's updater does
//! (`updates::feed`, `updates::macos`, `updates::authenticode`), without the window: the agent may be all that runs on a computer nobody sits at.
//!
//! - **The feed** is Tauri's static `latest.json` at the address compiled into this build (`updates::channel`). It is believed no further than
//!   the window believes it: one version in this channel's form (`version`), and for this computer's entry (`darwin-aarch64` or `darwin-x86_64`,
//!   or a PC's `windows-x86_64`) a file at exactly that version's place in the release layout on the feed's own host
//!   (`updates::feed::release_file`), and its signature.
//! - **The signature** is checked against the channel's key compiled into the running app, never a key the feed or anything downloaded
//!   names, and must be signed for that same version (the trusted comment's `version:`, which minisign's global signature covers), so a feed
//!   can't pair a newer number with an older archive.

use tauri::Url;

use super::version::Version;
use crate::updates;

/// The most a feed is: a few platforms' entries.
pub const MAX_FEED: usize = 64 * 1024;
/// The most a signature is: minisign's file, base64.
const MAX_SIGNATURE: usize = 4096;

/// A newer build the feed offers this Mac.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Offer {
    pub version: String,
    pub url: Url,
    /// Base64 of the minisign signature file, as the feed carries it.
    pub signature: String,
}

/// This computer's entry in the feed: a Mac's by its architecture, a PC's (x64, which an ARM PC runs emulated) for its setup.
pub const fn platform() -> &'static str {
    if cfg!(target_os = "windows") {
        "windows-x86_64"
    } else if cfg!(target_arch = "aarch64") {
        "darwin-aarch64"
    } else {
        "darwin-x86_64"
    }
}

/// What the feed at `feed` offers in `body` for `platform`, or `None` when it offers nothing this build would take: no such entry, a version
/// outside the two forms, a file anywhere but its release's place, or a member of the wrong kind.
pub fn offer(feed: &Url, body: &[u8], platform: &str) -> Option<Offer> {
    if body.len() > MAX_FEED {
        return None;
    }
    let json: serde_json::Value = serde_json::from_slice(body).ok()?;
    let version = json.get("version")?.as_str()?;
    Version::parse(version)?;
    let entry = json.get("platforms")?.get(platform)?;
    let url = Url::parse(entry.get("url")?.as_str()?).ok()?;
    let signature = entry.get("signature")?.as_str()?;
    if signature.is_empty() || signature.len() > MAX_SIGNATURE || !updates::feed::release_file(feed, version, &url) {
        return None;
    }
    Some(Offer { version: String::from(version), url, signature: String::from(signature) })
}

/// Why a downloaded archive isn't taken.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Unsigned {
    /// The key or the signature doesn't read.
    Unreadable,
    /// The signature isn't the key's over these bytes.
    Wrong,
    /// It is the key's, but signed for no version or another version than the feed named.
    OtherVersion,
}

fn text_of_base64(text: &str) -> Option<String> {
    updates::base64_decode(text.trim()).and_then(|bytes| String::from_utf8(bytes).ok())
}

/// Checks `archive` against the channel's `key` (base64 of minisign's public key file, compiled in) with `signature` (base64 of the signature
/// file), and that it was signed for `version`.
pub fn signed_for(archive: &[u8], signature: &str, key: &str, version: &str) -> Result<(), Unsigned> {
    let key = text_of_base64(key).and_then(|key| minisign_verify::PublicKey::decode(&key).ok()).ok_or(Unsigned::Unreadable)?;
    let signature = text_of_base64(signature).and_then(|text| minisign_verify::Signature::decode(&text).ok()).ok_or(Unsigned::Unreadable)?;
    key.verify(archive, &signature, true).map_err(|_| Unsigned::Wrong)?;
    // Read only now: the global signature that `verify` checked covers the trusted comment.
    let signed = signature.trusted_comment().split('\t').find_map(|field| field.strip_prefix("version:")).and_then(Version::parse);
    if signed.is_some() && signed == Version::parse(version) { Ok(()) } else { Err(Unsigned::OtherVersion) }
}
