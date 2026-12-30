//! A browser's chats (crypto objects spec, change `web-talk`, rules 389 and 390): the talk wrap that hands a web device the talk secret of one talk
//! record, and that secret sealed at rest in the key page's storage.
//!
//! A talk wrap is an unauthenticated envelope to the web entry's `recipient`, with the context `{"use": "talk-wrap", "account", "device",
//! "rotations", "n"}`, holding exactly `{"v": 1, "type": "talk-wrap", "talk": t}`. Never the alert secret: the map has no member for it, and the
//! talk record's box, which holds both, is never handed on. Anyone with the public key can write one, so a secret that opens proves nothing by
//! opening: the talk handle it gives signs and seals only under a card the identity key signed for its `pk` and `spk` (rule 390), which every such
//! call checks against the account's own chain ([`crate::talk_handle::Talk`]).
//!
//! At rest, the key page keeps each opened secret sealed under the purpose `talk`, derived from the same PRF output as `unlock` and `vault`, in the
//! device's own domain of associated data followed by the record's `rotations` and `n` ([`crate::web_rest`]). Only the core seals and opens it:
//! the generic seal and open refuse it, so no call hands its bytes to script.

use alloc::vec::Vec;

use zeroize::Zeroizing;

use crate::cbor::{self, Map, Value};
use crate::chain::Chain;
use crate::check::{invalid, is_bytes, is_int, members};
use crate::envelope::{self, Authentication};
use crate::error::{Code, Result};
use crate::hash::HASH_LEN;
use crate::kem::KEM_X25519;
use crate::random::Random;
use crate::secret::Secret;
use crate::talk::{Keys, Number, SECRET_LEN};
use crate::web_rest::{Purpose, RestKey};

/// The longest a talk wrap may be (rule 389).
pub const WRAP_LIMIT: usize = 1024;
/// The `use` of a talk wrap's context, and the `type` of its payload (rule 389).
const TALK_WRAP: &str = "talk-wrap";

/// A talk wrap's context (rule 389): the account, the web device's id and the record's number, so a wrap moved to another device, account or
/// number doesn't open.
fn context(account: &[u8; HASH_LEN], device: &[u8; 16], number: Number) -> Result<Map> {
    number.write(Map::new().with("use", Value::text(TALK_WRAP))?.with("account", Value::bytes(account))?.with("device", Value::bytes(device))?)
}

/// A talk wrap's payload (rule 389): exactly `v`, `type` and `talk`.
fn payload(talk: &Secret<SECRET_LEN>) -> Result<Zeroizing<Vec<u8>>> {
    let map = Map::new().with("v", Value::Int(1))?.with("type", Value::text(TALK_WRAP))?.with("talk", Value::bytes(talk.expose()))?;
    Ok(Zeroizing::new(cbor::encode(&Value::Map(map))?))
}

/// Refuses a wrap past [`WRAP_LIMIT`]. A wrap of rule 389's one payload is always well within it.
fn fits(wrap: Vec<u8>) -> Result<Vec<u8>> {
    if wrap.len() <= WRAP_LIMIT { Ok(wrap) } else { Err(Code::Internal) }
}

/// The talk wrap of `keys`'s talk secret for the web entry `device` whose `recipient` public key is `recipient_pk` (rule 389). The caller takes the
/// entry from the newest head it verified, never from what another party names ([`crate::talk_handle::Talk::seal_wrap`]).
///
/// # Errors
/// [`Code::InvalidKey`] for a recipient that isn't a valid key of KEM `32`; then as [`envelope::seal`].
pub(crate) fn seal(keys: &Keys, device: &[u8; 16], recipient_pk: &[u8], random: &mut dyn Random) -> Result<Vec<u8>> {
    let ctx = context(keys.account(), device, keys.number())?;
    fits(envelope::seal(KEM_X25519.into(), recipient_pk, &ctx, &payload(keys.talk_secret())?, None, random)?)
}

/// What a talk wrap is sealed from, as the vectors give it (operation `seal_talk_wrap`): the talk secret, the account, the web device, the
/// recipient's public key and the number.
#[cfg(any(test, feature = "test-inputs"))]
#[derive(Debug, Clone, Copy)]
pub struct WrapOf<'a> {
    /// The talk secret.
    pub talk: &'a [u8],
    /// The account id.
    pub account: &'a [u8; HASH_LEN],
    /// The web device's id.
    pub device: &'a [u8; 16],
    /// The web entry's `recipient` public key.
    pub pk: &'a [u8],
    /// The record's number.
    pub number: Number,
}

/// A talk wrap (operation `seal_talk_wrap`, rule 389) with the file key and HPKE's ephemeral seed given, as the vectors give them. Tests only
/// (rule 17).
///
/// # Errors
/// As `seal`, which a full device reaches through `Talk::seal_wrap`.
#[cfg(any(test, feature = "test-inputs"))]
pub fn seal_with(of: &WrapOf<'_>, file_key: &[u8], ikm_e: &[u8]) -> Result<Vec<u8>> {
    let talk = Secret::copy_from(of.talk)?;
    let ctx = context(of.account, of.device, of.number)?;
    fits(envelope::seal_with(KEM_X25519.into(), of.pk, &ctx, &payload(&talk)?, None, file_key, ikm_e)?)
}

/// Opens a talk wrap as a web device does (operation `open_talk_wrap`, rule 389): with its recipient secret, KEM `32`, the context for `account`,
/// `device` and `number`, and no authentication required (rule 41). The keys it gives hold the talk secret alone.
///
/// # Errors
/// Rule 41's codes ([`Code::WrongContext`] for another account, device or number among them); then [`Code::InvalidObject`] for a payload that
/// isn't canonical CBOR, or isn't exactly rule 389's map.
pub fn open(recipient: &Secret<32>, account: &[u8; HASH_LEN], device: &[u8; 16], number: Number, wrap: &[u8]) -> Result<Keys> {
    let ctx = context(account, device, number)?;
    let opened = envelope::open(recipient.expose(), KEM_X25519.into(), &ctx, Authentication::Optional, wrap)?;
    let value = cbor::decode(&opened.plaintext, WRAP_LIMIT).map_err(|_| Code::InvalidObject)?;
    let map = value.as_map().ok_or(Code::InvalidObject)?;
    members(map, &["v", "type", "talk"], &[])?;
    invalid(is_int(map.get("v"), 1, 1) && map.get("type").and_then(Value::as_text) == Some(TALK_WRAP) && is_bytes(map.get("talk"), SECRET_LEN))?;
    let talk = map.get("talk").and_then(Value::as_bytes).ok_or(Code::InvalidObject)?;
    Keys::talk_only(*account, number, Secret::copy_from(talk)?)
}

/// What a talk secret's seal at rest is bound to beside the device's associated data (rule 390): its record's `rotations` and `n`, four
/// big-endian bytes each.
fn bound(number: Number) -> [u8; 8] {
    let mut bound = [0; 8];
    let (rotations, n) = bound.split_at_mut(4);
    rotations.copy_from_slice(&number.rotations.to_be_bytes());
    n.copy_from_slice(&number.n.to_be_bytes());
    bound
}

/// Refuses a key that isn't of the purpose `talk`, or is another device's.
fn check_key(key: &RestKey, device: &[u8; 16]) -> Result<()> {
    if key.purpose() != Purpose::Talk {
        return Err(Code::InvalidKey);
    }
    if key.id() == device { Ok(()) } else { Err(Code::WrongDevice) }
}

/// `keys`'s talk secret sealed at rest for the key page's storage (rule 390), under `key`, which is the device's own of the purpose `talk`.
///
/// # Errors
/// [`Code::InvalidKey`] for a key of another purpose; [`Code::WrongDevice`] for another device's; then [`RestKey::seal`]'s.
pub(crate) fn seal_rest(keys: &Keys, key: &RestKey, device: &[u8; 16], random: &mut dyn Random) -> Result<Vec<u8>> {
    check_key(key, device)?;
    key.seal_device_bound(keys.talk_secret().expose(), &bound(keys.number()), random)
}

/// The keys [`seal_rest`] sealed for `account` and `number`: the talk secret alone.
///
/// # Errors
/// As [`seal_rest`] for the key; [`Code::OpenFailed`] for a seal that doesn't open under it: another device, purpose, number or PRF output, or
/// bytes changed; [`Code::Malformed`] for a secret that isn't 32 bytes; [`Code::InvalidObject`] for an `n` of 0.
pub(crate) fn open_rest(key: &RestKey, device: &[u8; 16], account: &[u8; HASH_LEN], number: Number, sealed: &[u8]) -> Result<Keys> {
    check_key(key, device)?;
    let talk = key.open_device_bound(sealed, &bound(number))?;
    Keys::talk_only(*account, number, Secret::copy_from(&talk).map_err(|_| Code::Malformed)?)
}

/// The web entry `device` the last head of `chain` lists, whose `until` is after `now`: its `recipient` public key, which a talk wrap is sealed to
/// (rule 389). The key comes from the head, never from the caller.
///
/// # Errors
/// [`Code::WrongDevice`] for a `device` that isn't a web entry of the last head, or whose `until` is at or before `now`.
pub(crate) fn recipient_of(chain: &Chain, device: &[u8; 16], now: u64) -> Result<[u8; 32]> {
    let entry = chain.last().devices.iter().find(|listed| listed.id == *device).and_then(|listed| listed.web.as_ref()).ok_or(Code::WrongDevice)?;
    if entry.until <= now {
        return Err(Code::WrongDevice);
    }
    entry.recipient.as_slice().try_into().map_err(|_| Code::Internal)
}
