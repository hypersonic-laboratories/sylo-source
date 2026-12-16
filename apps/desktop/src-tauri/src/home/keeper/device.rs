//! The home device as the keeper opens it, with no window and nobody at the computer: the record the take-in wrote of which device hosts
//! (`device.json`), and the device itself, opened from its vault in one instance of the crypto core with the background-class keys alone.
//!
//! A platform device keeps itself between launches sealed to its vault key (crypto objects spec, rule 31): the vault's bytes in the system's
//! key store under `sylo.vault.<tag>`, the vault key, a background key and the presence keys under `sylo.<tag>.<purpose>`. The vault key and
//! the background key need no check of the person and are readable after the computer's first unlock since it started (on a Mac, the
//! Keychain's `AfterFirstUnlockThisDeviceOnly` and the Secure Enclave), so the keeper opens and signs while the screen is locked. No presence
//! key is ever used here: the keeper signs with the background key alone, which is all its objects take (rules 268, 270, 280 and 157).

use std::io::Read;
use std::path::Path;

use serde::Deserialize;
use sylo_crypto_wasm::tape::Tape;

use super::super::private;
use super::core::{self, Core, Fault, map};
use crate::hands::b64u;
use crate::keys::Store;

/// The record's name in the home's folder.
pub const FILE: &str = "device.json";
/// The most the record may hold: a few short members.
const MAX_RECORD: u64 = 4096;

/// Which device hosts, as the take-in wrote it: the account, the tag its keys are named by, the account's crypto environment, and the
/// origin of its backend (the app's channel's), with the head it pinned when it took the Sylo in.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Hosted {
    pub account: [u8; 32],
    /// The home device's id, which the head that takes the Sylo in names (crypto objects spec, rule 265).
    pub device: [u8; 16],
    pub tag: String,
    pub environment: String,
    pub backend: String,
    /// The `seq` and id of the head that made this device the home, the keeper's first pin (crypto objects spec, rule 66).
    pub pin: (u32, [u8; 32]),
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Record {
    account: String,
    device: String,
    tag: String,
    environment: String,
    backend: String,
    pin: Pin,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Pin {
    seq: u32,
    head: String,
}

/// Why the record can't be used.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Unread {
    /// No record: this computer hosts nothing yet.
    Missing,
    /// A file that isn't the person's own 0600 file, or a link.
    Unsafe,
    /// It doesn't read as the record.
    Malformed,
}

impl Hosted {
    /// Reads the record at `path`: a regular file of the person's own, readable by nobody else, holding exactly the record's members.
    ///
    /// # Errors
    /// [`Unread`] as above.
    pub fn read(path: &Path) -> Result<Self, Unread> {
        let found = private::look(path).map_err(|_| Unread::Missing)?;
        if !found.file || !found.own || !found.private {
            return Err(Unread::Unsafe);
        }
        let mut text = String::new();
        private::read_file(path).and_then(|file| file.take(MAX_RECORD + 1).read_to_string(&mut text)).map_err(|_| Unread::Malformed)?;
        Self::parse(&text)
    }

    /// The record from its text.
    ///
    /// # Errors
    /// [`Unread::Malformed`] for anything but the record's members within their rules.
    pub fn parse(text: &str) -> Result<Self, Unread> {
        if text.len() as u64 > MAX_RECORD {
            return Err(Unread::Malformed);
        }
        let record: Record = serde_json::from_str(text).map_err(|_| Unread::Malformed)?;
        let account = b64u::decode(&record.account).ok().and_then(|bytes| <[u8; 32]>::try_from(bytes).ok()).ok_or(Unread::Malformed)?;
        let device = b64u::decode(&record.device).ok().and_then(|bytes| <[u8; 16]>::try_from(bytes).ok()).ok_or(Unread::Malformed)?;
        let head = b64u::decode(&record.pin.head).ok().and_then(|bytes| <[u8; 32]>::try_from(bytes).ok()).ok_or(Unread::Malformed)?;
        let tag_ok = is_tag(&record.tag);
        let environment_ok = matches!(record.environment.as_str(), "local" | "preview" | "staging" | "production");
        if !tag_ok || !environment_ok || !is_backend(&record.backend, &record.environment) {
            return Err(Unread::Malformed);
        }
        Ok(Self { account, device, tag: record.tag, environment: record.environment, backend: record.backend, pin: (record.pin.seq, head) })
    }

    /// The system's key store name of this device's key for `purpose`, as the app names it.
    pub fn alias(&self, purpose: &str) -> String {
        format!("sylo.{}.{purpose}", self.tag)
    }

    /// The system's key store name of this device's sealed vault.
    pub fn vault(&self) -> String {
        format!("sylo.vault.{}", self.tag)
    }

    /// The record's text, as the take-in writes it: what `parse` reads back.
    pub fn text(&self) -> String {
        serde_json::json!({
            "account": b64u::encode(&self.account),
            "device": b64u::encode(&self.device),
            "tag": self.tag,
            "environment": self.environment,
            "backend": self.backend,
            "pin": { "seq": self.pin.0, "head": b64u::encode(&self.pin.1) },
        })
        .to_string()
    }
}

/// The roles a device's keys are listed under (crypto objects spec, rule 31).
pub const ROLES: [&str; 3] = ["background", "biometric", "passcode"];

/// Whether `entry`, a device a head lists as the core's `chain.last` gives one, carries exactly the keys the system holds under `tag`: the
/// background key and every presence key, each the one listed under its role, and no other (as `Device::open_tagged` checks a vault's).
/// A rotation writes the device it keeps afresh, under a new id and with the keys it holds (crypto objects spec, rule 336), so this is how
/// a computer knows the entry a rotation kept is its own. `Err` when the key store can't say.
///
/// # Errors
/// `unavailable` as above.
pub fn carries_own_keys(keys: &dyn Store, tag: &str, entry: &Tape) -> Result<bool, Fault> {
    let Some(Tape::Array(listed)) = core::member(entry, "keys") else { return Ok(false) };
    let mut seen = 0;
    for role in ROLES {
        let here = keys.public(&format!("sylo.{tag}.{role}")).map_err(|_| unavailable())?;
        let named: Vec<&Tape> = listed.iter().filter(|key| core::text(key, "role").as_deref() == Ok(role)).collect();
        let there = match named.as_slice() {
            [] => None,
            [key] => Some(core::bytes(key, "pk")?),
            _ => return Ok(false),
        };
        if role == "background" && here.is_none() {
            return Ok(false);
        }
        if here.as_ref().map(<[u8; 65]>::as_slice) != there.as_deref() {
            return Ok(false);
        }
        seen += named.len();
    }
    // A key under a role this device holds none of is no key of its own.
    Ok(seen == listed.len())
}

/// A key set's tag as the app names one: 1 to 32 letters, digits, `-` and `_`.
pub fn is_tag(tag: &str) -> bool {
    (1..=32).contains(&tag.len()) && tag.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
}

/// A backend's origin: `https://` and a host, with no path, port, user or query; `http://127.0.0.1:<port>` only for a local account.
pub fn is_backend(origin: &str, environment: &str) -> bool {
    let host_ok = |host: &str| {
        !host.is_empty()
            && host.len() <= 253
            && host.split('.').all(|label| !label.is_empty() && label.len() <= 63 && label.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'-'))
    };
    if let Some(host) = origin.strip_prefix("https://") {
        return host_ok(host) && host.bytes().any(|byte| byte == b'.');
    }
    environment == "local"
        && origin.strip_prefix("http://127.0.0.1:").is_some_and(|port| port.parse::<u16>().is_ok_and(|port| port > 0) && !port.starts_with('0'))
}

/// The home device, opened in `core` for one request: its handle and id there. It lives as long as the instance does.
pub struct Device<'a> {
    core: &'a Core,
    keys: &'a dyn Store,
    handle: i64,
    id: [u8; 16],
    background: String,
}

impl std::fmt::Debug for Device<'_> {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.debug_struct("Device").finish_non_exhaustive()
    }
}

impl<'a> Device<'a> {
    /// Opens the device `hosted` names in `core`: its vault, read with the vault key's answer to the point the core asks about, and checked
    /// against the keys the system holds under its tag now.
    ///
    /// # Errors
    /// [`Fault::Refused`] with `no_device` when the vault or a key is gone or another, else the core's or the key store's failure as
    /// `unavailable`.
    pub fn open(core: &'a Core, keys: &'a dyn Store, hosted: &Hosted) -> Result<Self, Fault> {
        Self::open_as(core, keys, hosted, hosted.device)
    }

    /// The same, for the device `id`: the one the keeper holds as its own now, which a rotation that kept this computer gave a new id
    /// (crypto objects spec, rule 336). Until the window seals the vault again under that id, nothing opens (`no_device`).
    ///
    /// # Errors
    /// As [`Device::open`].
    pub fn open_as(core: &'a Core, keys: &'a dyn Store, hosted: &Hosted, id: [u8; 16]) -> Result<Self, Fault> {
        let device = Self::open_tagged(core, keys, &hosted.tag)?;
        // The vault under this tag is the device the keeper holds as its own, or nothing here signs for it.
        if device.id != id {
            return Err(Fault::Refused(String::from("no_device")));
        }
        Ok(device)
    }

    /// Opens the device whose keys are named by `tag`, whichever it is: the take-in's first step, before any record names its id.
    ///
    /// # Errors
    /// As [`Device::open`].
    pub fn open_tagged(core: &'a Core, keys: &'a dyn Store, tag: &str) -> Result<Self, Fault> {
        let gone = || Fault::Refused(String::from("no_device"));
        let alias = |purpose: &str| format!("sylo.{tag}.{purpose}");
        let vault = keys.load(&format!("sylo.vault.{tag}")).map_err(|_| unavailable())?.ok_or_else(gone)?;
        let vault_pk = keys.public(&alias("vault")).map_err(|_| unavailable())?.ok_or_else(gone)?;
        let named = core.call("device.vault_key", vec![("vault", Tape::bytes(&vault))]).map_err(|_| gone())?;
        if core::bytes(&named, "vaultPk")? != vault_pk {
            return Err(gone());
        }
        let asked = core.call("device.vault_request", vec![("vault", Tape::bytes(&vault))]).map_err(|_| gone())?;
        let request = handle(&asked)?;
        let shared = keys.agree(&alias("vault"), &core::bytes(&asked, "point")?).map_err(|_| unavailable())?;
        let opened =
            core.call("device.open_vault", vec![("request", Tape::Int(request)), ("vault", Tape::bytes(&vault)), ("shared", Tape::bytes(shared.as_slice()))])?;
        let handle = handle(&opened)?;
        let info = core.call("device.info", vec![("handle", Tape::Int(handle))])?;
        let Some(Tape::Array(listed)) = core::member(&info, "keys") else { return Err(Fault::Broken) };
        for key in listed {
            let now = keys.public(&alias(&core::text(key, "role")?)).map_err(|_| unavailable())?;
            if now.as_ref().map(<[u8; 65]>::as_slice) != Some(core::bytes(key, "pk")?.as_slice()) {
                return Err(gone());
            }
        }
        let id: [u8; 16] = core::array(&info, "id")?;
        Ok(Self { core, keys, handle, id, background: alias("background") })
    }

    /// The device's id.
    pub const fn id(&self) -> &[u8; 16] {
        &self.id
    }

    /// The device's handle, for the core's calls that take it.
    pub fn handle(&self) -> Tape {
        Tape::Int(self.handle)
    }
}

impl Signs for Device<'_> {
    fn id(&self) -> &[u8; 16] {
        &self.id
    }

    fn sign(&self, signs: Unattended, members: Tape) -> Result<Vec<u8>, Fault> {
        // A move's intent is a session's for `core` alone (home spec, rule 51), never another kind or scope.
        if signs == Unattended::MoveIntent && !is_move_intent(&members) {
            return Err(Fault::Refused(String::from("not_a_move_intent")));
        }
        let kind = signs.kind();
        let prepared = self
            .core
            .call("device.prepare", vec![("handle", self.handle()), ("type", Tape::text(kind)), ("members", members), ("role", Tape::text("background"))])?;
        let signature = self.keys.sign_now(&self.background, &core::bytes(&prepared, "message")?).map_err(|_| unavailable())?;
        let finished = self.core.call(
            "device.finish",
            vec![
                ("handle", self.handle()),
                ("type", Tape::text(kind)),
                ("role", Tape::text("background")),
                ("body", Tape::Bytes(core::bytes(&prepared, "body")?)),
                ("signature", Tape::Bytes(signature)),
            ],
        )?;
        core::bytes(&finished, "signed")
    }

    fn request_proof(&self, request: &ProofOf<'_>) -> Result<Vec<u8>, Fault> {
        self.sign(Unattended::RequestProof, request_members(self.core, request)?)
    }
}

/// What signs the keeper's objects with the home device's background key, with no prompt: the core prepares what the key signs, the system's
/// key signs it, and the core finishes and checks the object.
pub trait Signs {
    /// The home device's id.
    fn id(&self) -> &[u8; 16];

    /// An object of one of the keeper's own kinds from `members`, signed with the background key.
    ///
    /// # Errors
    /// The core's refusal, or `unavailable` when the key store can't sign.
    fn sign(&self, signs: Unattended, members: Tape) -> Result<Vec<u8>, Fault>;

    /// A request proof (crypto objects spec, rule 96) of `method`, `target` and `body` for `account`, at `at` with `nonce`, against the head
    /// `bundle`: what a host request carries (backend API spec, rule 157).
    ///
    /// # Errors
    /// As [`Signs::sign`].
    fn request_proof(&self, request: &ProofOf<'_>) -> Result<Vec<u8>, Fault>;
}

/// The home device's background key alone (crypto objects spec, rule 297): its public half as the system holds it under the device's tag, for
/// the objects that need nothing of the account. The device's vault is never read here, so its root key stays sealed under the vault key.
pub struct Signer<'a> {
    core: &'a Core,
    keys: &'a dyn Store,
    id: [u8; 16],
    public: [u8; 65],
    background: String,
}

impl std::fmt::Debug for Signer<'_> {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.debug_struct("Signer").finish_non_exhaustive()
    }
}

impl<'a> Signer<'a> {
    /// The background key of the device `hosted` names, for one request in `core`: the id is the record's, whose head checks are the keeper's
    /// and whose signatures every verifier checks against the key the head lists for it.
    ///
    /// # Errors
    /// [`Fault::Refused`] with `no_device` when the system holds no background key under the tag, `unavailable` when it can't say.
    pub fn open(core: &'a Core, keys: &'a dyn Store, hosted: &Hosted) -> Result<Self, Fault> {
        Self::open_as(core, keys, hosted, hosted.device)
    }

    /// The same, signing as the device `id`: the one the keeper holds as its own now (`Device::open_as`).
    ///
    /// # Errors
    /// As [`Signer::open`].
    pub fn open_as(core: &'a Core, keys: &'a dyn Store, hosted: &Hosted, id: [u8; 16]) -> Result<Self, Fault> {
        let background = hosted.alias("background");
        let public = keys.public(&background).map_err(|_| unavailable())?.ok_or_else(|| Fault::Refused(String::from("no_device")))?;
        Ok(Self { core, keys, id, public, background })
    }
}

impl Signs for Signer<'_> {
    fn id(&self) -> &[u8; 16] {
        &self.id
    }

    // As the whole device signs, but for a move's intent, whose keys need the device's ARK: the core refuses the type here.
    fn sign(&self, signs: Unattended, members: Tape) -> Result<Vec<u8>, Fault> {
        let (kind, pk) = (Tape::text(signs.kind()), Tape::bytes(&self.public));
        let prepared = self.core.call("background.prepare", vec![("pk", pk.clone()), ("type", kind.clone()), ("members", members)])?;
        let signature = self.keys.sign_now(&self.background, &core::bytes(&prepared, "message")?).map_err(|_| unavailable())?;
        let finished = self.core.call(
            "background.finish",
            vec![("pk", pk), ("type", kind), ("body", Tape::Bytes(core::bytes(&prepared, "body")?)), ("signature", Tape::Bytes(signature))],
        )?;
        core::bytes(&finished, "signed")
    }

    fn request_proof(&self, request: &ProofOf<'_>) -> Result<Vec<u8>, Fault> {
        self.sign(Unattended::RequestProof, request_members(self.core, request)?)
    }
}

/// A request proof's members for `request` (crypto objects spec, rule 96).
fn request_members(core: &Core, request: &ProofOf<'_>) -> Result<Tape, Fault> {
    // The body's own SHA-256, which the request digest holds in place of the body (backend API spec, rule 12): a blob's 64 MiB needn't
    // pass through a tape. Not protocol crypto: the core makes the digest and the proof.
    let body = ring::digest::digest(&ring::digest::SHA256, request.body);
    let args = vec![("method", Tape::text(request.method)), ("target", Tape::text(request.target)), ("bodyDigest", Tape::bytes(body.as_ref()))];
    let digest = core.call("request.digest", args)?;
    Ok(map(vec![
        ("account", Tape::bytes(request.account)),
        ("bundle", Tape::bytes(request.bundle)),
        ("request", Tape::Bytes(core::bytes(&digest, "digest")?)),
        ("at", core::int(request.at)),
        ("nonce", Tape::bytes(request.nonce)),
    ]))
}

/// What the keeper signs with the background key while nobody is at the computer, and nothing else (crypto objects spec, rules 157, 268, 270,
/// 280 and 283, the last for the agent's own backups, home spec rule 45): the set is closed here, so no caller can have it sign a voice consent, a grant, a view offer or an approval, which the person's own press
/// of a button on their own device is the only source of (rule 164).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Unattended {
    HomeTicket,
    TunnelProof,
    HomeReceipt,
    RequestProof,
    HomeManifest,
    /// A move in's session intent for `core` alone (home spec, rule 51), which only `Keeper::move_keys` makes, under the move's record.
    MoveIntent,
}

impl Unattended {
    /// Every kind the keeper signs.
    pub const ALL: [Self; 6] = [Self::HomeTicket, Self::TunnelProof, Self::HomeReceipt, Self::RequestProof, Self::HomeManifest, Self::MoveIntent];

    /// The object's `type` in the crypto objects spec.
    pub const fn kind(self) -> &'static str {
        match self {
            Self::HomeTicket => "home-ticket",
            Self::TunnelProof => "tunnel-proof",
            Self::HomeReceipt => "home-receipt",
            Self::RequestProof => "request-proof",
            Self::HomeManifest => "home-manifest",
            Self::MoveIntent => "intent",
        }
    }
}

/// Whether `members` are a session intent's naming only `core` (home spec, rule 51).
fn is_move_intent(members: &Tape) -> bool {
    let kind = core::member(members, "kind") == Some(&Tape::text("session"));
    let scopes = match core::member(members, "scopes") {
        Some(Tape::Array(scopes)) => !scopes.is_empty() && scopes.iter().all(|scope| core::member(scope, "scope") == Some(&Tape::text("core"))),
        _ => false,
    };
    kind && scopes && core::member(members, "aud").is_some() && core::member(members, "ext").is_none()
}

/// What a request proof covers.
pub struct ProofOf<'a> {
    pub account: &'a [u8],
    pub bundle: &'a [u8],
    pub method: &'a str,
    pub target: &'a str,
    pub body: &'a [u8],
    pub at: u64,
    pub nonce: &'a [u8],
}

fn handle(value: &Tape) -> Result<i64, Fault> {
    match core::member(value, "handle") {
        Some(Tape::Int(handle)) => Ok(*handle),
        _ => Err(Fault::Broken),
    }
}

fn unavailable() -> Fault {
    Fault::Refused(String::from("unavailable"))
}

#[cfg(test)]
mod tests {
    use super::{Hosted, Unattended, Unread};
    use sylo_crypto_wasm::tape::Tape;

    const ACCOUNT: &str = "AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE";

    fn record(backend: &str, environment: &str) -> String {
        format!(
            r#"{{"account":"{ACCOUNT}","device":"AgICAgICAgICAgICAgICAg","tag":"AbCdEfGhIjKl","environment":"{environment}","backend":"{backend}","pin":{{"seq":1,"head":"{ACCOUNT}"}}}}"#
        )
    }

    #[test]
    fn the_keeper_signs_six_kinds_and_a_consent_a_grant_an_offer_or_an_approval_is_none_of_them() {
        let kinds = Unattended::ALL.map(Unattended::kind);
        assert_eq!(kinds, ["home-ticket", "tunnel-proof", "home-receipt", "request-proof", "home-manifest", "intent"]);
        for never in ["voice-consent", "view-offer", "approval", "transcendence", "preapproval", "device-change", "cancel"] {
            assert!(!kinds.contains(&never), "{never}");
        }
        // The one intent is a move's session intent for `core` alone, signed in one place, under the move's record.
        let keeper = include_str!("../keeper.rs");
        assert_eq!(keeper.matches("Unattended::MoveIntent").count(), 1);
        assert_eq!(keeper.matches(".authorize(purpose, &aud, ").count(), 2, "checked on the record before it is signed, and again before it is given");
    }

    #[test]
    fn a_move_intent_is_a_session_for_core_alone() {
        use super::super::core::map;
        let core_scope = || map(vec![("scope", Tape::text("core")), ("epoch", Tape::Int(1))]);
        let intent = |kind: &str, scopes: Vec<Tape>, ext: bool| {
            let mut members = vec![("kind", Tape::text(kind)), ("scopes", Tape::Array(scopes)), ("aud", Tape::bytes(&[1; 32]))];
            if ext {
                members.push(("ext", map(vec![])));
            }
            map(members)
        };
        assert!(super::is_move_intent(&intent("session", vec![core_scope()], false)));
        assert!(!super::is_move_intent(&intent("routine", vec![core_scope()], false)));
        assert!(!super::is_move_intent(&intent(
            "session",
            vec![core_scope(), map(vec![("scope", Tape::text("conversation")), ("epoch", Tape::Int(1))])],
            false
        )));
        assert!(!super::is_move_intent(&intent("session", vec![], false)));
        assert!(!super::is_move_intent(&intent("session", vec![core_scope()], true)), "no one-turn or other extension");
    }

    #[test]
    fn the_record_is_read_only_from_a_private_file_of_the_persons_own() {
        use crate::hands::testing::TempDir;
        use crate::home::private;
        let dir = TempDir::new("keeper-device-record");
        let path = dir.path().join(super::FILE);
        assert_eq!(Hosted::read(&path), Err(Unread::Missing));
        let text = record("https://api.example.com", "staging");
        private::write_whole(&dir.path().join("device.new"), &path, text.as_bytes()).expect("written");
        assert_eq!(Hosted::read(&path).map(|hosted| hosted.environment), Ok(String::from("staging")));
        std::fs::remove_file(&path).expect("removed");
        // Written as anyone would write it here: the temporary folder's permissions let others in, and it is refused unread.
        std::fs::write(&path, &text).expect("a plain file");
        #[cfg(unix)]
        std::fs::set_permissions(&path, std::os::unix::fs::PermissionsExt::from_mode(0o644)).expect("opened up");
        if !private::look(&path).expect("there").private {
            assert_eq!(Hosted::read(&path), Err(Unread::Unsafe));
        }
        std::fs::remove_file(&path).expect("removed");
        private::write_whole(&dir.path().join("device.new"), &path, b"{").expect("written");
        assert_eq!(Hosted::read(&path), Err(Unread::Malformed));
        std::fs::remove_file(&path).expect("removed");
        std::fs::create_dir(&path).expect("a folder in its place");
        assert_eq!(Hosted::read(&path), Err(Unread::Unsafe), "a folder is no record");
    }

    #[test]
    fn the_record_names_the_account_its_keys_and_its_backend() {
        let hosted = Hosted::parse(&record("https://api.example.com", "staging")).expect("a record");
        assert_eq!(hosted.account, [1; 32]);
        assert_eq!(hosted.device, [2; 16]);
        assert_eq!(hosted.alias("background"), "sylo.AbCdEfGhIjKl.background");
        assert_eq!(hosted.pin, (1, [1; 32]));
        assert!(Hosted::parse(&record("http://127.0.0.1:8080", "local")).is_ok(), "a local backend for a local account");
        for (backend, environment) in [
            ("http://api.example.com", "staging"),
            ("http://127.0.0.1:8080", "staging"),
            ("https://api.example.com/v1", "staging"),
            ("https://api.example.com:8443", "staging"),
            ("https://user@api.example.com", "staging"),
            ("https://localhost", "staging"),
            ("https://api.example.com", "home"),
        ] {
            assert_eq!(Hosted::parse(&record(backend, environment)), Err(Unread::Malformed), "{backend} {environment}");
        }
        assert_eq!(Hosted::parse(&record("https://api.example.com", "staging").replace("\"tag\"", "\"other\":1,\"tag\"")), Err(Unread::Malformed));
        assert_eq!(Hosted::parse(&record("https://api.example.com", "staging").replace("AbCdEfGhIjKl", "a/b")), Err(Unread::Malformed));
    }
}
