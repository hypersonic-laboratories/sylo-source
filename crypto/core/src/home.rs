//! Your Sylo on a computer (crypto objects spec, rules 265 to 284). The person's Sylo can live on one of their computers: the chain names
//! that device as the home (`!home` in a head's `ext`), changed only by a home statement a presence key signs (`homing`); the home device's
//! background key vouches for the home runtime's activation in a ticket, opens the tunnel to the relay with a tunnel proof, signs the home's
//! own releases in home receipts and its packages' manifests. A client reaches the runtime only through a home channel (`channel`), says
//! inside it who opened it with a channel proof, and leaves mailbox items and one-turn intents while the home sleeps. A move statement
//! starts a move in either direction, and the package (`package`) carries the home's whole storage, sealed.

pub mod channel;
pub mod package;

use alloc::string::String;
use alloc::vec::Vec;

use crate::cbor::{MAX_INT, Map, Value};
use crate::chain::{Chain, KnownKey};
use crate::check::{
    MAX_U32, ScopeEpoch, array_of, bytes_of, check_ext, invalid, is_bytes, is_bytes_in, is_int, is_text, is_time, members, optional_array_of, scope_list,
    u32_of, u64_of,
};
use crate::envelope::{self, Authentication};
use crate::error::{Code, Result};
use crate::es256;
use crate::hash::{self, HASH_LEN, KeyAlg, Tag};
use crate::kem::KEM_X25519;
use crate::keys::Activation;
use crate::object::{self, BundleHead, CancelTarget, Decoded, Intent, IntentKind, ObjectType, Role, ScopeKey};
use crate::random::Random;
use crate::secret::Secret;
use crate::verify::{self, IntentRole, KeyNeed, Row, SKEW, SignedBy, Taken, VerifiedReceipt};

/// The critical extension of a head that names its home device (rule 265).
pub const HOME_EXTENSION: &str = "!home";
/// The extension of a head that changes its home: the home statement's bytes (rule 265).
pub const HOMING: &str = "homing";
/// The critical extension of a one-turn intent (rule 277).
pub const ONE_TURN_EXTENSION: &str = "!one-turn";
/// The critical extension that binds a one-turn intent to its mailbox item (rule 289).
pub const ITEM_EXTENSION: &str = "!item";
/// How long past its intent's `exp` a mailbox item is still taken as its device's: 7 days, the relay's hold (rule 289).
pub const MAILBOX_HOLD: u64 = 604_800_000;
/// A one-turn intent's longest lifetime: 12 hours (rules 69 and 277).
pub const ONE_TURN_LIFETIME: i64 = 43_200_000;
/// A ticket's longest lifetime, `exp - at`: 24 hours (rule 268).
pub const TICKET_LIFETIME: u64 = 86_400_000;
/// How long after its `at` a tunnel proof is taken: five minutes, provisional (rule 271).
pub const TUNNEL_PROOF_LIFETIME: u64 = 300_000;
/// A move statement's longest lifetime, `exp - at`: 30 minutes (rule 278).
pub const MOVE_LIFETIME: u64 = 1_800_000;
/// The most bytes a head's `homing` holds (rule 265).
pub const HOMING_LIMIT: usize = 2048;
/// The longest a ticket's `activation` may be (rule 268).
const ACTIVATION_LIMIT: usize = 2048;
/// A move to the cloud names this in place of a device (rule 278).
pub const CLOUD: &str = "cloud";

fn ext_of(map: &Map) -> Option<&Map> {
    map.get("ext").and_then(Value::as_map)
}

/// The device a checked head's `!home` names (rule 265).
pub(crate) fn home_device(head: &Map) -> Option<[u8; 16]> {
    let home = ext_of(head)?.get(HOME_EXTENSION)?.as_map()?;
    home.get("device").and_then(Value::as_bytes).and_then(|device| device.try_into().ok())
}

/// Rule 265 on a head's `ext` at decoding: `!home` a map of exactly `device`, naming a device the head lists that is neither `soft` nor a web
/// entry; `homing` 1 to 2048 bytes; neither on the genesis.
pub(crate) fn check_head_ext(head: &Map, devices: &[Value]) -> Result<()> {
    let Some(ext) = ext_of(head) else {
        return Ok(());
    };
    let later = !is_int(head.get("seq"), 0, 0);
    if let Some(home) = ext.get(HOME_EXTENSION) {
        invalid(later)?;
        let home = home.as_map().ok_or(Code::InvalidObject)?;
        members(home, &["device"], &[])?;
        let device = home.get("device").and_then(Value::as_bytes).filter(|device| device.len() == 16).ok_or(Code::InvalidObject)?;
        let entry =
            devices.iter().filter_map(Value::as_map).find(|entry| entry.get("id").and_then(Value::as_bytes) == Some(device)).ok_or(Code::InvalidObject)?;
        invalid(!entry.contains("soft") && !entry.contains("web"))?;
    }
    if let Some(homing) = ext.get(HOMING) {
        invalid(later && is_bytes_in(Some(homing), 1, HOMING_LIMIT))?;
    }
    Ok(())
}

/// Rule 266's members of a home statement: exactly one of `to` and `from`.
pub(crate) fn check_statement(body: &Map) -> Result<()> {
    let place = match (body.contains("to"), body.contains("from")) {
        (true, false) => "to",
        (false, true) => "from",
        _ => return Err(Code::InvalidObject),
    };
    members(body, &["v", "type", "account", "prev", "seq", "by", "at", place], &["ext"])?;
    invalid(["account", "prev", "by"].iter().all(|name| is_bytes(body.get(name), HASH_LEN)))?;
    invalid(is_int(body.get("seq"), 1, MAX_U32) && is_bytes(body.get(place), 16) && is_time(body.get("at")))?;
    check_ext(body)
}

/// Rule 267, rule 65's step 11: a head's home against the head before's, refusing with the first code that applies. `before_keys` are the
/// known keys of the head before, `account` the chain's.
pub(crate) fn check_change(account: &[u8; HASH_LEN], before: &BundleHead, before_keys: &[KnownKey], head: &BundleHead) -> Result<()> {
    let (was, now) = (before.home, head.home);
    if was == now {
        return if head.homing.is_some() { Err(Code::HomeMismatch) } else { Ok(()) };
    }
    let Some(statement) = &head.homing else {
        return Err(Code::HomeMismatch);
    };
    // A Sylo moves from one computer to another only through the cloud, in two heads.
    if was.is_some() && now.is_some() {
        return Err(Code::HomeMismatch);
    }
    let decoded = object::decode(ObjectType::HomeStatement, statement)?;
    let map = &decoded.map;
    if array_of::<HASH_LEN>(map, "account")? != *account {
        return Err(Code::WrongAccount);
    }
    if head.prev != Some(array_of(map, "prev")?) || head.seq != u32_of(map, "seq")? {
        return Err(Code::HomeMismatch);
    }
    let place = match (now, was) {
        (Some(to), _) => optional_array_of::<16>(map, "to")? == Some(to),
        (None, Some(from)) => optional_array_of::<16>(map, "from")? == Some(from),
        (None, None) => false,
    };
    if !place {
        return Err(Code::HomeMismatch);
    }
    // A known key of the head before, of a device this head still lists: no key this head brings signs its statement.
    let by = bytes_of(map, "by")?;
    let key = before_keys.iter().find(|key| key.kid.as_slice() == by && head.devices.iter().any(|device| device.id == key.device)).ok_or(Code::UnknownKey)?;
    if !key.role.is_presence() || key.is_web() {
        return Err(Code::WrongKeyRole);
    }
    if now.is_some_and(|to| to != key.device) {
        return Err(Code::WrongDevice);
    }
    if !es256::verify(&key.pk, &hash::signed_input(&decoded.body)?, decoded.signature()?) {
        return Err(Code::BadSignature);
    }
    Ok(())
}

/// Where a home statement takes the Sylo (rule 266).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Homing {
    /// To this device, which the head names as the home.
    To([u8; 16]),
    /// From this device, the previous head's home, back to the cloud.
    From([u8; 16]),
}

/// The members of a home statement a device signs (rule 266), but `v`, `type` and `by`: the account, the id and `seq` of the head it
/// follows and makes, where the Sylo goes, and the signer's clock. A presence key signs it, through the platform device's `prepare` and
/// `finish` or a dev device's `sign`.
///
/// # Errors
/// [`Code::InvalidObject`] for a `seq` outside 1 to 2^32 - 1 or a time past 2^53 - 1.
pub fn statement_members(account: &[u8; HASH_LEN], prev: &[u8; HASH_LEN], seq: u32, homing: Homing, at: u64) -> Result<Map> {
    invalid(seq >= 1)?;
    let (name, device) = match homing {
        Homing::To(device) => ("to", device),
        Homing::From(device) => ("from", device),
    };
    Map::new()
        .with("account", Value::bytes(account))?
        .with("prev", Value::bytes(prev))?
        .with("seq", Value::Int(i64::from(seq)))?
        .with(name, Value::bytes(&device))?
        .with("at", time(at)?)
}

/// The `ext` of the head after the last that takes the Sylo in or brings it back: `ext` with `!home` naming `home` (or none) and `homing`
/// holding the signed statement (rule 265). [`Chain::next_members`] carries `!home` on to a head whose `ext` holds neither.
///
/// # Errors
/// [`Code::Internal`] only on a builder bug.
pub fn homing_ext(mut ext: Map, home: Option<[u8; 16]>, statement: &[u8]) -> Result<Map> {
    if let Some(device) = home {
        ext.insert(HOME_EXTENSION, Value::Map(Map::new().with("device", Value::bytes(&device))?))?;
    }
    ext.insert(HOMING, Value::bytes(statement))?;
    Ok(ext)
}

fn time(at: u64) -> Result<Value> {
    i64::try_from(at).ok().filter(|at| *at <= MAX_INT).map(Value::Int).ok_or(Code::InvalidObject)
}

/// Rule 268's members of a ticket: its `activation` an activation key object, its `exp` after `at` by at most 24 hours.
pub(crate) fn check_ticket(body: &Map) -> Result<()> {
    members(body, &["v", "type", "account", "bundle", "by", "device", "activation", "key", "at", "exp"], &["ext"])?;
    invalid(["account", "bundle", "by"].iter().all(|name| is_bytes(body.get(name), HASH_LEN)))?;
    invalid(is_bytes(body.get("device"), 16) && is_bytes(body.get("key"), 32))?;
    invalid(is_bytes_in(body.get("activation"), 1, ACTIVATION_LIMIT))?;
    invalid(object::decode(ObjectType::ActivationKey, bytes_of(body, "activation")?).is_ok())?;
    invalid(is_time(body.get("at")) && is_time(body.get("exp")))?;
    let (at, exp) = (u64_of(body, "at")?, u64_of(body, "exp")?);
    invalid(exp > at && exp.saturating_sub(at) <= TICKET_LIFETIME)?;
    check_ext(body)
}

/// Rule 270's members of a tunnel proof.
pub(crate) fn check_tunnel_proof(body: &Map) -> Result<()> {
    members(body, &["v", "type", "account", "bundle", "by", "challenge", "ticket", "at"], &["ext"])?;
    invalid(["account", "bundle", "by", "challenge", "ticket"].iter().all(|name| is_bytes(body.get(name), HASH_LEN)))?;
    invalid(is_time(body.get("at")))?;
    check_ext(body)
}

/// Rule 273's members of a channel proof.
pub(crate) fn check_channel_proof(body: &Map) -> Result<()> {
    members(body, &["v", "type", "account", "bundle", "by", "hash"], &["grant", "ext"])?;
    invalid(["account", "bundle", "by", "hash"].iter().all(|name| is_bytes(body.get(name), HASH_LEN)))?;
    invalid(body.get("grant").is_none_or(|grant| is_bytes(Some(grant), HASH_LEN)))?;
    check_ext(body)
}

/// Rule 278's members of a move statement: `to` a device's id or `"cloud"`, its `exp` after `at` by at most 30 minutes.
pub(crate) fn check_move(body: &Map) -> Result<()> {
    members(body, &["v", "type", "account", "bundle", "by", "to", "nonce", "at", "exp"], &["ext"])?;
    invalid(["account", "bundle", "by"].iter().all(|name| is_bytes(body.get(name), HASH_LEN)))?;
    invalid(is_bytes(body.get("to"), 16) || body.get("to").and_then(Value::as_text) == Some(CLOUD))?;
    invalid(is_bytes(body.get("nonce"), 16) && is_time(body.get("at")) && is_time(body.get("exp")))?;
    let (at, exp) = (u64_of(body, "at")?, u64_of(body, "exp")?);
    invalid(exp > at && exp.saturating_sub(at) <= MOVE_LIFETIME)?;
    check_ext(body)
}

/// Rule 280's members of a home receipt: `prev` exactly when `seq` isn't 1, and never `vault`.
pub(crate) fn check_receipt(body: &Map) -> Result<()> {
    members(body, &["v", "type", "account", "bundle", "by", "seq", "intent", "aud", "scopes", "due", "at"], &["prev", "ext"])?;
    invalid(["account", "bundle", "by", "intent", "aud"].iter().all(|name| is_bytes(body.get(name), HASH_LEN)))?;
    invalid(is_int(body.get("seq"), 1, MAX_INT))?;
    invalid(body.contains("prev") != is_int(body.get("seq"), 1, 1))?;
    invalid(body.get("prev").is_none_or(|prev| is_bytes(Some(prev), HASH_LEN)))?;
    invalid(scope_list(body.get("scopes"))?.iter().all(|entry| entry.scope != "vault"))?;
    invalid(is_time(body.get("due")) && is_time(body.get("at")))?;
    check_ext(body)
}

/// The checks the home device's own objects share before their signature (rules 269, 271 and 281): the account, the head, a home named,
/// a known key of the last head, of its home device (and the device the object names, when it names one), and the background role.
fn home_signer<'a>(chain: &'a Chain, map: &Map, now: Option<u64>, named: Option<[u8; 16]>) -> Result<&'a KnownKey> {
    if array_of::<HASH_LEN>(map, "account")? != *chain.account() {
        return Err(Code::WrongAccount);
    }
    if !chain.holds(bytes_of(map, "bundle")?) {
        return Err(Code::UnknownBundleHead);
    }
    let home = chain.home().ok_or(Code::NotHome)?;
    let key = chain.signer(bytes_of(map, "by")?, now).ok_or(Code::UnknownKey)?;
    if key.device != home || named.is_some_and(|named| named != key.device) {
        return Err(Code::WrongDevice);
    }
    if key.role != Role::Background {
        return Err(Code::WrongKeyRole);
    }
    Ok(key)
}

fn signature(key: &KnownKey, decoded: &Decoded) -> Result<()> {
    if es256::verify(&key.pk, &hash::signed_input(&decoded.body)?, decoded.signature()?) { Ok(()) } else { Err(Code::BadSignature) }
}

/// An activation's channel key (rule 268): the X25519 private key `HKDF(rs, T("sylo/v1/home-channel-key"))` from its recipient secret `rs`,
/// read as `decodeScalar25519` reads a scalar when it is used.
///
/// # Errors
/// [`Code::Internal`] if `secret` isn't 32 bytes.
pub fn channel_secret(secret: &[u8]) -> Result<Secret<32>> {
    if secret.len() != 32 {
        return Err(Code::Internal);
    }
    hash::hkdf(secret, &hash::tagged(Tag::HomeChannelKey, &[])?)
}

/// The public half of an activation's channel key (rule 268, operation `derive_channel_key`): what a ticket's `key` holds.
///
/// # Errors
/// As [`channel_secret`].
pub fn channel_key(secret: &[u8]) -> Result<[u8; 32]> {
    Ok(channel::public_of(&channel_secret(secret)?))
}

/// The members of a ticket the keeper signs (rule 268), but `v`, `type` and `by`: the account, the newest head it verified, its device,
/// the runtime's activation key object and channel key, its clock and the ticket's end, at most 24 hours on. The device's background key
/// signs it.
///
/// # Errors
/// [`Code::InvalidObject`] for a time past 2^53 - 1, an `exp` not after `at` or more than 24 hours after it, or an activation that isn't
/// an activation key object.
pub fn ticket_members(
    account: &[u8; HASH_LEN],
    bundle: &[u8; HASH_LEN],
    device: &[u8; 16],
    activation: &[u8],
    key: &[u8; 32],
    at: u64,
    exp: u64,
) -> Result<Map> {
    invalid(exp > at && exp.saturating_sub(at) <= TICKET_LIFETIME)?;
    invalid(activation.len() <= ACTIVATION_LIMIT && object::decode(ObjectType::ActivationKey, activation).is_ok())?;
    Map::new()
        .with("account", Value::bytes(account))?
        .with("bundle", Value::bytes(bundle))?
        .with("device", Value::bytes(device))?
        .with("activation", Value::bytes(activation))?
        .with("key", Value::bytes(key))?
        .with("at", time(at)?)?
        .with("exp", time(exp)?)
}

/// The newest ticket a verifier took for the account (rule 269): its `at` and id, which only ever move forward.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct LastTicket {
    /// Its `at`.
    pub at: u64,
    /// Its id.
    pub id: [u8; HASH_LEN],
}

/// What a verified ticket tells its verifier (rule 269).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VerifiedTicket {
    /// The ticket's id, which a channel's prologue names (rule 272).
    pub id: [u8; HASH_LEN],
    /// The home device.
    pub device: [u8; 16],
    /// The activation key object of the runtime's activation.
    pub activation: Vec<u8>,
    /// Its id, which a one-turn intent's `aud` names (rule 277).
    pub activation_id: [u8; HASH_LEN],
    /// The activation's channel public key: the responder's static key (rule 272).
    pub key: [u8; 32],
    /// When the device made it.
    pub at: u64,
    /// Valid until, and not at or after.
    pub exp: u64,
}

/// Checks a ticket (rule 269) against the chain, the verifier's clock and the newest ticket it took for the account.
///
/// # Errors
/// Rule 269's codes, in its order: rule 48's, `wrong_account`, `unknown_bundle_head`, `not_home`, `unknown_key`, `wrong_device`,
/// `wrong_key_role`, `bad_signature`, `not_yet_valid`, `expired`, `old_ticket`.
pub fn verify_home_ticket(chain: &Chain, ticket: &[u8], now: u64, last: Option<LastTicket>) -> Result<VerifiedTicket> {
    let decoded = object::decode(ObjectType::HomeTicket, ticket)?;
    let map = &decoded.map;
    let device = array_of::<16>(map, "device")?;
    let key = home_signer(chain, map, Some(now), Some(device))?;
    signature(key, &decoded)?;
    let (at, exp) = (u64_of(map, "at")?, u64_of(map, "exp")?);
    if now.saturating_add(SKEW) < at {
        return Err(Code::NotYetValid);
    }
    if now >= exp {
        return Err(Code::Expired);
    }
    let id = decoded.id()?;
    if last.is_some_and(|last| at < last.at || (at == last.at && id != last.id)) {
        return Err(Code::OldTicket);
    }
    let activation = bytes_of(map, "activation")?.to_vec();
    Ok(VerifiedTicket { id, device, activation_id: hash::object_id(&activation)?, activation, key: array_of(map, "key")?, at, exp })
}

/// The members of a tunnel proof the keeper signs (rule 270), but `v`, `type` and `by`: the account, the newest head it verified, the relay's
/// challenge, the id of the ticket the hello carries, and its clock. The device's background key signs it, once for each tunnel.
///
/// # Errors
/// [`Code::InvalidObject`] for a time past 2^53 - 1.
pub fn tunnel_proof_members(account: &[u8; HASH_LEN], bundle: &[u8; HASH_LEN], challenge: &[u8; 32], ticket: &[u8; HASH_LEN], at: u64) -> Result<Map> {
    Map::new()
        .with("account", Value::bytes(account))?
        .with("bundle", Value::bytes(bundle))?
        .with("challenge", Value::bytes(challenge))?
        .with("ticket", Value::bytes(ticket))?
        .with("at", time(at)?)
}

/// What a verified tunnel proof tells the edge (rule 271).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct VerifiedTunnelProof {
    /// The proof's id.
    pub id: [u8; HASH_LEN],
    /// The home device.
    pub device: [u8; 16],
    /// When the device made it, which the edge keeps as the account's last.
    pub at: u64,
}

/// Checks a tunnel proof (rule 271) against the chain, the challenge the relay sent for the tunnel, the id of the ticket the hello carries,
/// the edge's clock and the `at` of the last tunnel proof it took for the account.
///
/// # Errors
/// Rule 271's codes, in its order: rule 48's, `wrong_account`, `unknown_bundle_head`, `not_home`, `unknown_key`, `wrong_device`,
/// `wrong_key_role`, `bad_signature`, `wrong_challenge`, `not_yet_valid`, `expired`.
pub fn verify_tunnel_proof(chain: &Chain, proof: &[u8], challenge: &[u8], ticket: &[u8], now: u64, last: Option<u64>) -> Result<VerifiedTunnelProof> {
    let decoded = object::decode(ObjectType::TunnelProof, proof)?;
    let map = &decoded.map;
    let key = home_signer(chain, map, Some(now), None)?;
    signature(key, &decoded)?;
    if bytes_of(map, "challenge")? != challenge || bytes_of(map, "ticket")? != ticket {
        return Err(Code::WrongChallenge);
    }
    let at = u64_of(map, "at")?;
    if now.saturating_add(SKEW) < at {
        return Err(Code::NotYetValid);
    }
    if now >= at.saturating_add(TUNNEL_PROOF_LIFETIME) || last.is_some_and(|last| at <= last) {
        return Err(Code::Expired);
    }
    Ok(VerifiedTunnelProof { id: decoded.id()?, device: key.device, at })
}

/// The members of a channel proof (rule 273), but `v`, `type` and `by`: the account, the newest head the device verified (or the grant's
/// own `bundle`), the channel hash, and for a browser the id of the web or hands intent that names its session key.
///
/// # Errors
/// [`Code::Internal`] only on a builder bug.
pub fn channel_proof_members(account: &[u8; HASH_LEN], bundle: &[u8; HASH_LEN], hash: &[u8; 32], grant: Option<&[u8; HASH_LEN]>) -> Result<Map> {
    let mut map = Map::new().with("account", Value::bytes(account))?.with("bundle", Value::bytes(bundle))?.with("hash", Value::bytes(hash))?;
    if let Some(grant) = grant {
        map.insert("grant", Value::bytes(grant))?;
    }
    Ok(map)
}

/// A browser's channel proof body and the message its `WebCrypto` session key signs (rules 273 and 285), `by` the session key's id: the
/// channel's members under the grant, as a companion proof's body is made (crypto objects rule 206: the key signs only what this returns).
///
/// # Errors
/// [`Code::InvalidKey`] for a session key that isn't a valid ES256 key; [`Code::Internal`] only on a builder bug.
pub fn browser_channel_proof_body(
    account: &[u8; HASH_LEN],
    bundle: &[u8; HASH_LEN],
    hash: &[u8; 32],
    grant: &[u8; HASH_LEN],
    browser: &[u8; es256::PUBLIC_LEN],
) -> Result<(Vec<u8>, Vec<u8>)> {
    if !es256::public_valid(browser) {
        return Err(Code::InvalidKey);
    }
    let members = channel_proof_members(account, bundle, hash, Some(grant))?;
    let by = hash::key_id(KeyAlg::Named("es256"), browser)?;
    let body = crate::make::signed_body(ObjectType::ChannelProof, &members, &by)?;
    let message = hash::signed_input(&body)?;
    Ok((body, message))
}

/// A browser's channel proof from its body and the signature its `WebCrypto` made over the message: `s` made low, then checked under the
/// session key, which the body must name, as a companion proof is finished.
///
/// # Errors
/// Rule 48's codes for the proof; [`Code::UnknownKey`] for a body naming another key; [`Code::BadSignature`] for a signature that isn't 64
/// bytes, or doesn't verify under the session key.
pub fn browser_channel_proof(body: &[u8], browser: &[u8; es256::PUBLIC_LEN], signature: &[u8]) -> Result<Vec<u8>> {
    crate::pair::session_proof(ObjectType::ChannelProof, body, browser, signature)
}

/// The grant a browser's channel proof names (rule 274): the web or hands intent the runtime holds for it, and its cancel records.
#[derive(Debug, Clone, Copy)]
pub struct ChannelGrant<'a> {
    /// The intent.
    pub intent: &'a [u8],
    /// The runtime's cancel records.
    pub cancelled: &'a [CancelTarget],
}

/// Who a verified channel proof says opened the channel (rule 274).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ChannelOpener {
    /// One of the person's devices, and the role of the key that signed.
    Device(SignedBy),
    /// A browser under a web or hands grant.
    Grant {
        /// The grant's id.
        grant: [u8; HASH_LEN],
        /// Its kind: web or hands.
        kind: IntentKind,
        /// Its scope epochs.
        scopes: Vec<ScopeEpoch>,
        /// Valid until.
        exp: u64,
        /// The device and presence key that signed the grant.
        signed: SignedBy,
    },
}

/// Checks a channel proof (rule 274) against the chain, the channel's hash, the runtime's clock and, for a browser's, the grant it names.
///
/// # Errors
/// Rule 274's codes, in its order: rule 48's, `wrong_account`, `unknown_bundle_head`; without `grant`, `unknown_key` and `wrong_key_role`;
/// with it, rule 70's for the intent, `wrong_audience` for another kind, `wrong_intent` for a grant other than the intent given, and
/// `unknown_key`; then `bad_signature` and `wrong_challenge`. [`Code::Internal`] for a proof naming a grant when none is given.
pub fn verify_channel_proof(chain: &Chain, proof: &[u8], hash: &[u8], now: u64, grant: Option<ChannelGrant<'_>>) -> Result<ChannelOpener> {
    let decoded = object::decode(ObjectType::ChannelProof, proof)?;
    let map = &decoded.map;
    let opener = if map.contains("grant") {
        if array_of::<HASH_LEN>(map, "account")? != *chain.account() {
            return Err(Code::WrongAccount);
        }
        if !chain.holds(bytes_of(map, "bundle")?) {
            return Err(Code::UnknownBundleHead);
        }
        let grant = grant.ok_or(Code::Internal)?;
        let verified = verify::verify_intent(chain, grant.intent, now, IntentRole::Background, None, grant.cancelled, Taken::Unproved)?;
        let (IntentKind::Web | IntentKind::Hands, Some(browser)) = (verified.body.kind, verified.body.browser) else {
            return Err(Code::WrongAudience);
        };
        if bytes_of(map, "grant")? != verified.id {
            return Err(Code::WrongIntent);
        }
        if bytes_of(map, "by")? != hash::key_id(KeyAlg::Named("es256"), &browser)? {
            return Err(Code::UnknownKey);
        }
        if !es256::verify(&browser, &hash::signed_input(&decoded.body)?, decoded.signature()?) {
            return Err(Code::BadSignature);
        }
        ChannelOpener::Grant { grant: verified.id, kind: verified.body.kind, scopes: verified.body.scopes, exp: verified.body.exp, signed: verified.signed }
    } else {
        let (signed, _) = verify::signed_by_device(chain, &decoded, Row::ChannelProof, KeyNeed::Any, Some(now), Taken::Unproved)?;
        ChannelOpener::Device(signed)
    };
    if bytes_of(map, "hash")? != hash {
        return Err(Code::WrongChallenge);
    }
    Ok(opener)
}

/// The context of a mailbox item (rule 276): `{"use": "mailbox", "account": <the account id>, "id": <the client message id>}`.
///
/// # Errors
/// [`Code::InvalidObject`] for an id that isn't 1 to 256 code points.
pub fn mailbox_context(account: &[u8; HASH_LEN], id: &str) -> Result<Map> {
    let ctx = Map::new().with("use", Value::text("mailbox"))?.with("account", Value::bytes(account))?.with("id", Value::text(id))?;
    object::check_context(Some(&Value::Map(ctx.clone())))?;
    Ok(ctx)
}

/// What a one-turn intent's `!item` names (rule 289): the mailbox item it came with, by the SHA-256 of the item's envelope and the client
/// message id its context names.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ItemBinding {
    /// The SHA-256 of the item's envelope, every byte of it.
    pub hash: [u8; HASH_LEN],
    /// The client message id.
    pub id: String,
}

impl ItemBinding {
    /// The binding of a checked `!item`.
    ///
    /// # Errors
    /// [`Code::Internal`] if `value` isn't a checked `!item`.
    pub(crate) fn from_checked(value: &Value) -> Result<Self> {
        let map = value.as_map().ok_or(Code::Internal)?;
        let id = map.get("id").and_then(Value::as_text).ok_or(Code::Internal)?;
        Ok(Self { hash: array_of(map, "hash").map_err(|_| Code::Internal)?, id: String::from(id) })
    }
}

/// Rule 289's `!item` at decoding: a map of exactly `hash`, 32 bytes, and `id`, text of 1 to 256 code points, as the mailbox context's `id`
/// (rule 276).
pub(crate) fn check_item_binding(value: &Value) -> Result<()> {
    let map = value.as_map().ok_or(Code::InvalidObject)?;
    members(map, &["hash", "id"], &[])?;
    invalid(is_bytes(map.get("hash"), HASH_LEN) && is_text(map.get("id"), 1, 256))
}

/// The `!item` a device puts in the `ext` of the one-turn intent it signs beside a mailbox item (rule 289): `hash`, the SHA-256 of the item's
/// envelope, and `id`, the client message id the item's context names.
///
/// # Errors
/// [`Code::InvalidObject`] for an id that isn't 1 to 256 code points.
pub fn item_binding(item: &[u8], id: &str) -> Result<Map> {
    let binding = Map::new().with("hash", Value::bytes(&hash::sha256(item)))?.with("id", Value::text(id))?;
    check_item_binding(&Value::Map(binding.clone()))?;
    Ok(binding)
}

/// A mailbox item's intent that verified (rule 289): the intent's id, who signed it and its `exp`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VerifiedMailboxItem {
    /// The intent's id (rule 11).
    pub id: [u8; HASH_LEN],
    /// The device and the role of the key that signed it.
    pub signed: SignedBy,
    /// The intent's `exp`.
    pub exp: u64,
}

/// Checks a mailbox item against the one-turn intent it came with (rule 289), before the home runtime opens anything for it: rule 70's steps
/// 1 to 7 against the pinned chain; then a session intent that carries `!one-turn` and an `!item` naming the SHA-256 of `item` and `id`, or
/// `wrong_item`; then `expired` once `now` is 7 days past the intent's `exp`. The audience isn't checked: an item is also taken under a later
/// session, after the runtime started again.
///
/// # Errors
/// Rule 70's codes for its steps 1 to 7, then `wrong_item`, then `expired`.
pub fn verify_mailbox_item(chain: &Chain, intent: &[u8], item: &[u8], id: &str, now: u64) -> Result<VerifiedMailboxItem> {
    let (body, intent_id, signed) = verify::signed_intent(chain, intent, now, Taken::Unproved)?;
    let bound = body.item.as_ref().is_some_and(|binding| binding.hash == hash::sha256(item) && binding.id == id);
    if body.kind != IntentKind::Session || !body.one_turn || !bound {
        return Err(Code::WrongItem);
    }
    if now >= body.exp.saturating_add(MAILBOX_HOLD) {
        return Err(Code::Expired);
    }
    Ok(VerifiedMailboxItem { id: intent_id, signed, exp: body.exp })
}

/// Where a move statement takes the Sylo (rule 278).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MoveTo {
    /// To this computer.
    Device([u8; 16]),
    /// Back to the cloud.
    Cloud,
}

/// The members of a move statement a device signs (rule 278), but `v`, `type` and `by`: the account, the newest head it verified, where the
/// Sylo goes, 16 random bytes, its clock and the statement's end, at most 30 minutes on. A presence key signs it.
///
/// # Errors
/// [`Code::InvalidObject`] for a time past 2^53 - 1 or an `exp` not after `at` or more than 30 minutes after it; [`Code::Internal`] if
/// `random` fails.
pub fn move_members(account: &[u8; HASH_LEN], bundle: &[u8; HASH_LEN], to: MoveTo, at: u64, exp: u64, random: &mut dyn Random) -> Result<Map> {
    invalid(exp > at && exp.saturating_sub(at) <= MOVE_LIFETIME)?;
    let mut nonce = [0u8; 16];
    random.fill(&mut nonce)?;
    let to = match to {
        MoveTo::Device(device) => Value::bytes(&device),
        MoveTo::Cloud => Value::text(CLOUD),
    };
    Map::new()
        .with("account", Value::bytes(account))?
        .with("bundle", Value::bytes(bundle))?
        .with("to", to)?
        .with("nonce", Value::bytes(&nonce))?
        .with("at", time(at)?)?
        .with("exp", time(exp)?)
}

/// What a verified move statement tells its verifier (rule 279).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct VerifiedMove {
    /// Its id.
    pub id: [u8; HASH_LEN],
    /// Where it takes the Sylo.
    pub to: MoveTo,
    /// The device and presence key that signed it.
    pub signed: SignedBy,
    /// Valid until.
    pub exp: u64,
}

/// Checks a move statement (rule 279) against the chain, the verifier's clock, the ids of the statements it took whose `exp` hasn't passed
/// (`taken`), and the id of the move it is in (`current`).
///
/// # Errors
/// Rule 279's codes, in its order: rule 48's, `wrong_account`, `unknown_bundle_head`, `unknown_key`, `wrong_key_role`, `bad_signature`,
/// `not_yet_valid`, `expired`, `already_home` or `wrong_device` (to a device), `not_home` (to the cloud), `already_used`.
pub fn verify_home_move(chain: &Chain, statement: &[u8], now: u64, taken: &[[u8; HASH_LEN]], current: Option<&[u8; HASH_LEN]>) -> Result<VerifiedMove> {
    let decoded = object::decode(ObjectType::HomeMove, statement)?;
    let (signed, _) = verify::signed_by_device(chain, &decoded, Row::HomeChange, KeyNeed::Presence, Some(now), Taken::Unproved)?;
    let map = &decoded.map;
    let (at, exp) = (u64_of(map, "at")?, u64_of(map, "exp")?);
    if now.saturating_add(SKEW) < at {
        return Err(Code::NotYetValid);
    }
    if now >= exp {
        return Err(Code::Expired);
    }
    let to = if let Some(device) = map.get("to").and_then(Value::as_bytes) {
        if chain.home().is_some() {
            return Err(Code::AlreadyHome);
        }
        let device: [u8; 16] = device.try_into().map_err(|_| Code::Internal)?;
        let fit = chain.last().devices.iter().any(|entry| entry.id == device && !entry.soft && entry.web.is_none());
        if !fit || device != signed.device {
            return Err(Code::WrongDevice);
        }
        MoveTo::Device(device)
    } else {
        if chain.home().is_none() {
            return Err(Code::NotHome);
        }
        MoveTo::Cloud
    };
    let id = decoded.id()?;
    if taken.contains(&id) && current != Some(&id) {
        return Err(Code::AlreadyUsed);
    }
    Ok(VerifiedMove { id, to, signed, exp })
}

/// What a home receipt says beyond the release it is for (rule 280).
#[derive(Debug, Clone, Copy)]
pub struct HomeReceiptFields<'a> {
    /// The newest head the keeper verified, a home head naming its device.
    pub bundle: &'a [u8; HASH_LEN],
    /// Its place in the home's chain of receipts, from 1.
    pub seq: u64,
    /// The id of the receipt before it; `None` exactly when `seq` is 1.
    pub prev: Option<&'a [u8; HASH_LEN]>,
    /// The id of the intent it releases under.
    pub intent: &'a [u8; HASH_LEN],
    /// The id of the activation key object the keys are sealed to.
    pub aud: &'a [u8; HASH_LEN],
    /// The scope epochs released, never `vault`.
    pub scopes: &'a [ScopeEpoch],
    /// The occurrence it releases for.
    pub due: u64,
    /// The keeper's clock.
    pub at: u64,
}

/// The members of a home receipt the keeper signs (rule 280), but `v`, `type` and `by`. The device's background key signs it.
///
/// # Errors
/// [`Code::InvalidObject`] for a `seq` outside 1 to 2^53 - 1, a `prev` given with `seq` 1 or missing after it, no scope epoch, `vault`, or
/// a time past 2^53 - 1.
pub fn receipt_members(account: &[u8; HASH_LEN], fields: &HomeReceiptFields<'_>) -> Result<Map> {
    invalid(fields.seq >= 1 && fields.prev.is_some() == (fields.seq != 1))?;
    invalid(!fields.scopes.is_empty() && fields.scopes.iter().all(|entry| entry.scope != "vault"))?;
    let scopes = fields.scopes.iter().map(ScopeEpoch::to_value).collect::<Result<Vec<_>>>()?;
    let mut map = Map::new()
        .with("account", Value::bytes(account))?
        .with("bundle", Value::bytes(fields.bundle))?
        .with("seq", time(fields.seq)?)?
        .with("intent", Value::bytes(fields.intent))?
        .with("aud", Value::bytes(fields.aud))?
        .with("scopes", Value::Array(scopes))?
        .with("due", time(fields.due)?)?
        .with("at", time(fields.at)?)?;
    if let Some(prev) = fields.prev {
        map.insert("prev", Value::bytes(prev))?;
    }
    Ok(map)
}

/// What a verified home receipt tells its verifier (rule 281).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VerifiedHomeReceipt {
    /// Its id.
    pub id: [u8; HASH_LEN],
    /// Its place in the home's chain of receipts.
    pub seq: u64,
    /// The scope epochs it releases.
    pub scopes: Vec<ScopeEpoch>,
    /// The occurrence it releases for.
    pub due: u64,
}

/// Rule 281's steps 1 to 9: the receipt and the intent decoded, then the receipt against the chain, the home device's background key, the
/// activation and the intent.
fn receipt_checks(chain: &Chain, receipt: &[u8], intent: &[u8], activation: &[u8]) -> Result<(VerifiedHomeReceipt, Vec<ScopeEpoch>)> {
    let decoded = object::decode(ObjectType::HomeReceipt, receipt)?;
    let intent_decoded = object::decode(ObjectType::Intent, intent)?;
    let intent_body = Intent::from_decoded(&intent_decoded)?;
    let map = &decoded.map;
    let key = home_signer(chain, map, None, None)?;
    signature(key, &decoded)?;
    if bytes_of(map, "aud")? != activation {
        return Err(Code::WrongAudience);
    }
    if bytes_of(map, "intent")? != intent_decoded.id()? {
        return Err(Code::WrongIntent);
    }
    let scopes = scope_list(map.get("scopes")).map_err(|_| Code::Internal)?;
    if scopes.iter().any(|entry| !intent_body.scopes.contains(entry)) {
        return Err(Code::ScopeNotGranted);
    }
    let verified = VerifiedHomeReceipt { id: decoded.id()?, seq: u64_of(map, "seq")?, scopes: scopes.clone(), due: u64_of(map, "due")? };
    Ok((verified, scopes))
}

/// Checks a home receipt (rule 281's steps 1 to 9, operation `verify_home_receipt`) against the chain, the intent it releases under and
/// the id of the activation key object it is for: what the relay's gateway and the backend check of a home's background work.
///
/// # Errors
/// Rule 281's codes, in its order, to `scope_not_granted`.
pub fn verify_home_receipt(chain: &Chain, receipt: &[u8], intent: &[u8], activation: &[u8]) -> Result<VerifiedHomeReceipt> {
    receipt_checks(chain, receipt, intent, activation).map(|(verified, _)| verified)
}

/// Opens a home's release (rule 281, operation `open_home_release`): the receipt checked, then the envelope to the activation with the
/// context naming the receipt, then the keys against the receipt's scope epochs and the chain's last head.
///
/// # Errors
/// Rule 281's codes, in its order.
pub fn open_home_release(chain: &Chain, receipt: &[u8], intent: &[u8], activation: &Activation, release: &[u8]) -> Result<Vec<ScopeKey>> {
    let (verified, scopes) = receipt_checks(chain, receipt, intent, activation.id())?;
    let ctx = verify::context("release", "receipt", &verified.id)?;
    let opened = envelope::open_with(activation.recipient(), KEM_X25519.into(), &ctx, Authentication::Optional, release)?;
    verify::released_keys(chain, &opened.plaintext, &scopes)
}

/// Checks a home receipt in the home's chain of receipts (rule 281, operation `verify_home_receipts`), as devices check it against the
/// Unlock Log: signed by the background key of the home device of the head its `bundle` names, as that head lists it, in its place after
/// `previous`.
///
/// # Errors
/// Rule 48's codes, then `wrong_account`, `unknown_key`, `bad_signature`, `chain_broken`.
pub fn verify_home_receipts(chain: &Chain, receipt: &[u8], previous: Option<VerifiedReceipt>) -> Result<VerifiedReceipt> {
    let decoded = object::decode(ObjectType::HomeReceipt, receipt)?;
    let map = &decoded.map;
    if array_of::<HASH_LEN>(map, "account")? != *chain.account() {
        return Err(Code::WrongAccount);
    }
    let by = bytes_of(map, "by")?;
    let home = chain.home_at(bytes_of(map, "bundle")?).ok_or(Code::UnknownKey)?;
    let key = home.keys.iter().find(|key| key.kid.as_slice() == by && key.role == Role::Background).ok_or(Code::UnknownKey)?;
    signature(key, &decoded)?;
    let seq = u64_of(map, "seq")?;
    let in_place = match previous {
        None => seq == 1,
        Some(previous) => previous.seq.checked_add(1) == Some(seq) && map.get("prev").and_then(Value::as_bytes) == Some(previous.id.as_slice()),
    };
    if !in_place {
        return Err(Code::ChainBroken);
    }
    Ok(VerifiedReceipt { id: decoded.id()?, seq })
}
