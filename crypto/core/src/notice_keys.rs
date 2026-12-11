//! A phone's notice keys: what its notification extension opens a sealed notice with (backend API spec, rule 109), and nothing more.
//!
//! On iOS a notice is opened by a notification service extension, a process of its own. It can't reach the app's keychain group, where the
//! device record, the vault and the vault key live, so the app hands it, through a keychain group only the two share, the recipient secrets of
//! the scope epochs a notice may be sealed under: the current `conversation` and `core` epochs, and the epoch before each for [`WINDOW_MS`]
//! after the current one turned (a notice your Sylo sealed just before it heard of the turn, which the push services may hold an hour). They
//! are sealed to a P-256 key the shared group holds in the Secure Enclave, as [`crate::vault`] seals a device's vault, under a tag and a `type`
//! of their own, so neither kind ever opens as the other.
//!
//! Those secrets open everything sealed to those epochs, so the item is as sensitive as the two scopes; it holds no ARK, identity key, device
//! key or other scope. No spec defines the item, as no other party reads it: it is this phone's, written by its app and read by its extension.
//! The extension opens a notice with it exactly as rule 109 says: under `conversation`, then `core`, those two and never a scope the envelope
//! names, with the record context of that scope, the kind `notice` and the notice's id, authenticated.

use alloc::vec::Vec;

use zeroize::Zeroizing;

use crate::cbor::{self, Map, Value};
use crate::chain::Chain;
use crate::envelope::{self, Authentication, Header};
use crate::error::{Code, Result};
use crate::es256::PUBLIC_LEN;
use crate::hash::HASH_LEN;
use crate::kem::{KEM_X25519, Recipient};
use crate::keyring;
use crate::object::EpochEntry;
use crate::random::Random;
use crate::root::Root;
use crate::secret::Secret;
use crate::vault::{self, Blind};

/// The scopes a notice may be sealed under, in the order they are tried (backend API spec, rules 108 and 109).
pub const SCOPES: [&str; 2] = ["conversation", "core"];
/// How long after an epoch turns the one before it still opens a notice: the push services keep a notice an hour at most, and a little more
/// is room for clocks that differ (rule 109's 75 minutes).
pub const WINDOW_MS: u64 = 75 * 60_000;
/// The `type` of the plaintext the item seals.
const TYPE: &str = "notice-keys";
/// The most keys an item holds: a current and a previous epoch of each scope.
const MAX_KEYS: usize = 4;
/// The largest plaintext: four keys and the account, with room to spare.
const LIMIT: usize = 1024;
/// The most bytes of a notice's id (rule 108: 16 bytes in base64url, 22 characters; the phones take up to 64 of the same alphabet).
const MAX_ID: usize = 64;

/// One scope epoch the item holds: its recipient (derived from the secret, which it wipes when dropped) and, for the epoch before the
/// current one, when it stops opening notices.
struct Key {
    scope: &'static str,
    recipient: Recipient,
    until: Option<u64>,
}

/// The keys an item held, opened. `Debug` shows how many, never a key.
pub struct NoticeKeys {
    account: [u8; HASH_LEN],
    keys: Vec<Key>,
}

impl core::fmt::Debug for NoticeKeys {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.debug_struct("NoticeKeys").field("keys", &self.keys.len()).finish_non_exhaustive()
    }
}

/// The epochs of `scope` the item holds at `now`: the current one, and the one before it while it is within [`WINDOW_MS`] of the turn, with
/// its end. Only epochs the chain's last head lists: one a head dropped (a rotation that ended it) is never handed on.
fn epochs<'a>(chain: &'a Chain, scope: &str, now: u64) -> Result<Vec<(&'a EpochEntry, Option<u64>)>> {
    let current = keyring::current_epoch(chain, scope, now)?;
    let mut held = alloc::vec![(current, None)];
    let until = current.from.saturating_add(WINDOW_MS);
    let previous =
        chain.last().scopes.iter().filter(|entry| entry.scope == scope && entry.from < current.from && entry.kem == KEM_X25519).max_by_key(|entry| entry.from);
    if let Some(previous) = previous.filter(|_| now < until) {
        held.push((previous, Some(until)));
    }
    Ok(held)
}

/// The plaintext of a device's notice keys at `now`, each secret derived from `root` and checked against the chain's last head.
///
/// # Errors
/// [`Code::NoCurrentEpoch`] when neither scope has a current epoch; [`Code::KeyMismatch`] when a secret isn't the head's (the ARK isn't this
/// account's); [`Code::Internal`] if a derivation fails.
pub(crate) fn plaintext(root: &Root, chain: &Chain, now: u64) -> Result<Zeroizing<Vec<u8>>> {
    let mut keys = Vec::new();
    for scope in SCOPES {
        let held = match epochs(chain, scope, now) {
            Ok(held) => held,
            // An account with no epoch of one scope still gets the other's notices opened.
            Err(Code::NoCurrentEpoch | Code::UnknownKem) => continue,
            Err(code) => return Err(code),
        };
        for (entry, until) in held {
            let secret = root.checked_scope_secret(chain, scope, entry.epoch)?;
            let mut key = Map::new()
                .with("scope", Value::text(scope))?
                .with("epoch", Value::Int(i64::from(entry.epoch)))?
                .with("secret", Value::bytes(secret.expose()))?;
            if let Some(until) = until {
                key = key.with("until", Value::Int(i64::try_from(until).map_err(|_| Code::Internal)?))?;
            }
            keys.push(Value::Map(key));
        }
    }
    if keys.is_empty() {
        return Err(Code::NoCurrentEpoch);
    }
    let map = Map::new()
        .with("v", Value::Int(1))?
        .with("type", Value::text(TYPE))?
        .with("account", Value::bytes(chain.account()))?
        .with("keys", Value::Array(keys))?;
    Ok(Zeroizing::new(cbor::encode(&Value::Map(map))?))
}

/// Seals a device's notice keys at `now` to the extension's key `notice_pk`, a P-256 public key whose private half the shared keychain group
/// holds.
///
/// # Errors
/// As [`plaintext`]; [`Code::InvalidKey`] for a key that isn't a valid P-256 public key; [`Code::Internal`] if `random` fails.
pub(crate) fn seal(root: &Root, chain: &Chain, notice_pk: &[u8], now: u64, random: &mut dyn Random) -> Result<Vec<u8>> {
    let plaintext = plaintext(root, chain, now)?;
    vault::seal_as(vault::NOTICE, notice_pk, &plaintext, random)
}

/// The point to ask the extension's key about, and the [`Blind`] that opens the item with its answer, as [`vault::request`].
///
/// # Errors
/// [`Code::InvalidObject`] for bytes `seal` didn't write; [`Code::Internal`] if `random` fails.
pub fn request(sealed: &[u8], random: &mut dyn Random) -> Result<(Blind, [u8; PUBLIC_LEN])> {
    vault::request_as(vault::NOTICE, sealed, random)
}

/// The scope a key names: one of [`SCOPES`], as a static name.
fn scope_of(name: &str) -> Result<&'static str> {
    SCOPES.into_iter().find(|scope| *scope == name).ok_or(Code::InvalidObject)
}

fn key_of(value: &Value) -> Result<Key> {
    let map = value.as_map().ok_or(Code::InvalidObject)?;
    let until = match map.get("until") {
        None => None,
        Some(value) => Some(value.as_int().and_then(|until| u64::try_from(until).ok()).ok_or(Code::InvalidObject)?),
    };
    let members = if until.is_some() { 4 } else { 3 };
    if map.len() != members {
        return Err(Code::InvalidObject);
    }
    let scope = scope_of(map.get("scope").and_then(Value::as_text).ok_or(Code::InvalidObject)?)?;
    map.get("epoch").and_then(Value::as_int).filter(|epoch| (1..=i64::from(u32::MAX)).contains(epoch)).ok_or(Code::InvalidObject)?;
    let secret: Secret<32> = Secret::copy_from(map.get("secret").and_then(Value::as_bytes).ok_or(Code::InvalidObject)?).map_err(|_| Code::InvalidObject)?;
    let recipient = Recipient::derive(KEM_X25519.into(), secret.expose())?;
    Ok(Key { scope, recipient, until })
}

/// Opens an item with the extension key's answer to [`request`]'s point.
///
/// # Errors
/// As [`vault::open`]; [`Code::InvalidObject`] for an item that opens but holds no keys `seal` wrote.
pub fn open(blind: &Blind, sealed: &[u8], shared: &[u8]) -> Result<NoticeKeys> {
    let plaintext = vault::open_as(vault::NOTICE, blind, sealed, shared)?;
    let value = cbor::decode(&plaintext, LIMIT).map_err(|_| Code::InvalidObject)?;
    let map = value.as_map().ok_or(Code::InvalidObject)?;
    if map.len() != 4 || map.get("v").and_then(Value::as_int) != Some(1) || map.get("type").and_then(Value::as_text) != Some(TYPE) {
        return Err(Code::InvalidObject);
    }
    let account = map.get("account").and_then(Value::as_bytes).and_then(|account| account.try_into().ok()).ok_or(Code::InvalidObject)?;
    let listed = map.get("keys").and_then(Value::as_array).filter(|keys| !keys.is_empty() && keys.len() <= MAX_KEYS).ok_or(Code::InvalidObject)?;
    let keys = listed.iter().map(key_of).collect::<Result<Vec<_>>>()?;
    Ok(NoticeKeys { account, keys })
}

/// The record context a notice of `scope` with the id `id` is sealed under (rule 108): its scope, the kind `notice`, that id, version 1.
fn context(scope: &str, id: &str) -> Result<Map> {
    Map::new()
        .with("use", Value::text("record"))?
        .with("scope", Value::text(scope))?
        .with("kind", Value::text("notice"))?
        .with("id", Value::text(id))?
        .with("version", Value::Int(1))
}

/// Whether `id` is a notice's id as the phones take one: 1 to 64 characters of base64url's alphabet.
fn is_id(id: &str) -> bool {
    (1..=MAX_ID).contains(&id.len()) && id.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
}

impl NoticeKeys {
    /// The account the keys are for.
    pub fn account(&self) -> &[u8; HASH_LEN] {
        &self.account
    }

    /// Opens the notice `envelope` sent with the id `id` at `now` (rule 109): under `conversation`, then `core`, each with that scope's record
    /// context and authentication required, with the key whose key id the header names, and never a previous epoch's past its end. The
    /// plaintext is the notice's padded JSON, which the caller parses and checks for its time.
    ///
    /// # Errors
    /// [`Code::Malformed`] for an id that isn't one; rule 48's codes for the envelope; [`Code::WrongRecipient`] when no key the item holds
    /// for either scope (past its end or not) is the header's; otherwise the first scope's failure as rule 41 says (`wrong_context`,
    /// `not_authenticated`, `open_failed`).
    pub fn open_notice(&self, id: &str, envelope: &[u8], now: u64) -> Result<Zeroizing<Vec<u8>>> {
        if !is_id(id) {
            return Err(Code::Malformed);
        }
        let header = Header::decode(envelope)?;
        let mut failure = Code::WrongRecipient;
        for scope in SCOPES {
            let key = self.keys.iter().find(|key| key.scope == scope && *key.recipient.kid() == header.kid && key.until.is_none_or(|until| now < until));
            let Some(key) = key else {
                continue;
            };
            match envelope::open_with(&key.recipient, KEM_X25519.into(), &context(scope, id)?, Authentication::Required, envelope) {
                Ok(opened) => return Ok(opened.plaintext),
                // Kept for the answer only if no scope opens it: the first failure says the most.
                Err(code) if failure == Code::WrongRecipient => failure = code,
                Err(_) => {}
            }
        }
        Err(failure)
    }
}

#[cfg(test)]
pub(crate) fn scopes_of(keys: &NoticeKeys) -> Vec<(alloc::string::String, Option<u64>)> {
    keys.keys.iter().map(|key| (alloc::string::String::from(key.scope), key.until)).collect()
}
