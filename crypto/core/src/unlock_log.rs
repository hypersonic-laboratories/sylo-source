//! The Unlock Log's crypto (backend API spec, rules 32, 47, 64 to 78): the contexts records, blobs and entries are sealed under, each entry's
//! hash, the log pins devices sign and carry, and a device's check of what the backend serves.

use alloc::boxed::Box;
use alloc::collections::BTreeMap;
use alloc::string::String;
use alloc::vec::Vec;

use crate::cbor::{self, Map, Value};
use crate::chain::KnownKey;
use crate::envelope;
use crate::error::{Code, Result};
use crate::es256;
use crate::hash::{self, HASH_LEN, Tag, sha256};
use crate::kem::KEM_X25519;
use crate::random::Random;

/// A context's canonical bytes (rule 32, 47 or 67), from its members: `use` and the others the rule names.
///
/// # Errors
/// [`Code::Malformed`] for a member the encoder refuses.
pub fn context_bytes(ctx: &Map) -> Result<Vec<u8>> {
    cbor::encode(&Value::Map(ctx.clone()))
}

/// A record version's context (rule 32): `{use: "record", scope, kind, id, version}`.
///
/// # Errors
/// [`Code::Internal`] only on a builder bug.
pub fn record_context(scope: &str, kind: &str, id: &str, version: u64) -> Result<Map> {
    Map::new()
        .with("use", Value::text("record"))?
        .with("scope", Value::text(scope))?
        .with("kind", Value::text(kind))?
        .with("id", Value::text(id))?
        .with("version", Value::Int(i64::try_from(version).map_err(|_| Code::Internal)?))
}

/// A blob's context (rule 47): `{use: "blob", scope, id}`.
///
/// # Errors
/// [`Code::Internal`] only on a builder bug.
pub fn blob_context(scope: &str, id: &str) -> Result<Map> {
    Map::new().with("use", Value::text("blob"))?.with("scope", Value::text(scope))?.with("id", Value::text(id))
}

/// An Unlock Log entry's context (rule 67): `{use: "unlock-log", account}`.
///
/// # Errors
/// [`Code::Internal`] only on a builder bug.
pub fn log_context(account: &[u8; HASH_LEN]) -> Result<Map> {
    Map::new().with("use", Value::text("unlock-log"))?.with("account", Value::bytes(account))
}

/// Who appended an entry (rule 65): the backend sets it from the caller it saw.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Writer<'a> {
    /// The backend's own `read` and `write` entries.
    Backend,
    /// A service caller: the person's Sylo.
    Service,
    /// An app.
    App,
    /// A writer a later minor version adds, which devices show as suspect.
    Other(&'a str),
}

impl Writer<'_> {
    /// The writer's name.
    pub fn name(&self) -> &str {
        match self {
            Self::Backend => "backend",
            Self::Service => "service",
            Self::App => "app",
            Self::Other(name) => name,
        }
    }
}

/// One entry as the log stores it (rule 65).
#[derive(Debug, Clone, Copy)]
pub struct Entry<'a> {
    /// Its place, from 1.
    pub seq: u64,
    /// When the backend appended it.
    pub at: u64,
    /// Who sent it, as the backend labelled it.
    pub writer: &'a str,
    /// The hash of the entry before it; `None` for `seq` 1.
    pub prev: Option<&'a [u8]>,
    /// The envelope's bytes.
    pub envelope: &'a [u8],
}

/// An entry's hash (rule 66): `H(T("sylo/v1/unlock-log", account, seq, at, writer, prev, envelope))`, `prev` empty for `seq` 1.
///
/// # Errors
/// [`Code::Internal`] for a `seq` or `at` past the profile's integers.
pub fn log_hash(account: &[u8], entry: &Entry<'_>) -> Result<[u8; HASH_LEN]> {
    let int = |value: u64| i64::try_from(value).map(Value::Int).map_err(|_| Code::Internal);
    let items = [
        Value::bytes(account),
        int(entry.seq)?,
        int(entry.at)?,
        Value::text(entry.writer),
        Value::bytes(entry.prev.unwrap_or(&[])),
        Value::bytes(entry.envelope),
    ];
    Ok(sha256(&hash::tagged(Tag::UnlockLog, &items)?))
}

/// What a device signs for its log pin (rule 75): `T("sylo/v1/unlock-log-pin", account, seq, hash)`.
///
/// # Errors
/// As [`log_hash`].
pub fn log_pin_input(account: &[u8], seq: u64, hash: &[u8]) -> Result<Vec<u8>> {
    hash::tagged(Tag::UnlockLogPin, &[Value::bytes(account), Value::Int(i64::try_from(seq).map_err(|_| Code::Internal)?), Value::bytes(hash)])
}

/// A log pin as an entry carries it, signed (rule 75).
#[derive(Debug, Clone, Copy)]
pub struct SignedPin<'a> {
    /// The pinned entry's `seq`.
    pub seq: u64,
    /// The pinned entry's hash.
    pub hash: &'a [u8],
    /// The key id of the device key that signed it.
    pub by: &'a [u8],
    /// The ES256 signature.
    pub sig: &'a [u8],
}

/// What a device learns of a carried log pin's signature (rule 75).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PinSignature {
    /// Whether it counts: `by` is a known key some head of the chain lists, and the signature is valid under it.
    pub signed: bool,
    /// Whether the last head still lists that key as a known key.
    pub current: bool,
    /// The device whose key it is, in the latest head listing it.
    pub device: Option<[u8; 16]>,
}

/// Checks a carried log pin's signature (rule 75) against every known key the chain's heads have listed, oldest first: a pin by a device since
/// removed, or by a key its device has since replaced, still counts. Tests only: callers hold a verified chain and use
/// [`log_pin_signed_with`] with its keys, never device lists of their own.
///
/// # Errors
/// [`Code::Internal`] only if the encoder fails.
#[cfg(any(test, feature = "test-inputs"))]
pub fn log_pin_signed<'a>(account: &[u8], pin: &SignedPin<'_>, heads: impl IntoIterator<Item = &'a [crate::object::Device]>) -> Result<PinSignature> {
    let mut known: BTreeMap<[u8; HASH_LEN], KnownKey> = BTreeMap::new();
    let mut last: Vec<KnownKey> = Vec::new();
    for devices in heads {
        last = crate::chain::known_keys(devices)?;
        for key in &last {
            known.insert(key.kid, key.clone());
        }
    }
    log_pin_signed_with(account, pin, &known.into_values().collect::<Vec<_>>(), &last)
}

/// Checks a carried log pin's signature (rule 75) with the keys a verified chain gathered: `ever`, every known key some head listed, as the
/// latest head listing it lists it (`Chain::ever_known_keys`), and `last`, the last head's known keys. A pin by a device since removed, or by
/// a key its device has since replaced, still counts.
///
/// # Errors
/// [`Code::Internal`] only if the encoder fails.
pub fn log_pin_signed_with(account: &[u8], pin: &SignedPin<'_>, ever: &[KnownKey], last: &[KnownKey]) -> Result<PinSignature> {
    let message = log_pin_input(account, pin.seq, pin.hash)?;
    // A passkey signs no log pin (rule 250): its key is never one a pin is checked under.
    let found = ever.iter().find(|key| key.kid.as_slice() == pin.by && key.role != crate::object::Role::Passkey);
    let signed = found.is_some_and(|key| es256::verify(&key.pk, &message, pin.sig));
    Ok(PinSignature {
        signed,
        current: signed && last.iter().any(|key| key.kid.as_slice() == pin.by),
        device: if signed { found.map(|key| key.device) } else { None },
    })
}

/// A log's head, or a log pin: an entry's `seq` and hash.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Head {
    /// The entry's place.
    pub seq: u64,
    /// The entry's hash.
    pub hash: [u8; HASH_LEN],
}

/// One served entry as the device checks it (rule 72): the entry, and what opening its envelope showed of a carried log pin.
#[derive(Debug, Clone, Copy)]
pub struct Served<'a> {
    /// The entry as served.
    pub entry: Entry<'a>,
    /// The log pin its body carries, if any.
    pub pin: Option<Head>,
    /// Whether that pin's signature verifies (`signed` of [`log_pin_signed_with`]).
    pub pin_signed: bool,
    /// The key that signed that pin and whether the last head still lists it (`current` of [`log_pin_signed_with`]).
    pub pin_signer: Option<(&'a [u8], bool)>,
}

/// What the device holds when it checks a page of its log (rule 72).
#[derive(Debug, Clone, Copy)]
pub struct Held<'a> {
    /// Its log pin; `None` at first.
    pub pin: Option<Head>,
    /// The hashes it kept of entries it verified or appended.
    pub kept: &'a [Head],
    /// The keys whose pins the person set aside on this device; only a key the last head no longer lists can be (rule 73).
    pub dismissed: &'a [&'a [u8]],
}

/// Why a device refused a served page of its log (rule 72): the code, and for a `log_fork` what shows it, as rule 73 has the device show it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LogRefusal {
    /// The code of rule 72 that applied first.
    pub code: Code,
    /// What a `log_fork` was found by; `None` for every other code, and for a fork whose served `prev` isn't a hash's length. Boxed, so a
    /// refusal stays small for the result that carries it.
    pub fork: Option<Box<LogFork>>,
}

/// A fork as the device found it (rule 73): the entry whose hash it holds, that hash and the one now given for it, and, when an entry's
/// carried log pin showed it, the key that signed that pin.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct LogFork {
    /// The `seq` of the entry the two hashes are of.
    pub seq: u64,
    /// The hash this device holds for it: its log pin's, one it kept, or one this page gave an earlier entry.
    pub held: [u8; HASH_LEN],
    /// The hash now given for it: the served head's, the first entry's `prev`, an entry's own, or a carried log pin's.
    pub served: [u8; HASH_LEN],
    /// The carried log pin that showed it, when one did.
    pub pin: Option<ForkPin>,
}

/// The carried log pin that showed a fork (rule 73): the entry that carried it, the key that signed it, and whether the last head still lists
/// that key, which is what lets the person set its pins aside.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ForkPin {
    /// The `seq` of the entry that carried it.
    pub entry: u64,
    /// The key id that signed it.
    pub by: [u8; HASH_LEN],
    /// Whether the last head still lists that key as a known key.
    pub current: bool,
}

/// A device's check of a served page of its log (rule 72), refusing with the first code that applies. Gives the new log pin: the last entry,
/// or the old pin when the page is empty.
///
/// # Errors
/// [`Code::LogStale`], [`Code::LogFork`] or [`Code::LogBroken`], as rule 72 orders them; [`Code::Internal`] if the encoder fails.
pub fn verify_log(account: &[u8], held: &Held<'_>, served_head: Option<Head>, entries: &[Served<'_>]) -> Result<Option<Head>> {
    check_log(account, held, served_head, entries).map_err(|refusal| refusal.code)
}

/// As [`verify_log`], with what found a fork (rule 73) when the code is [`Code::LogFork`].
///
/// # Errors
/// As [`verify_log`], each code in a [`LogRefusal`].
pub fn check_log(account: &[u8], held: &Held<'_>, served_head: Option<Head>, entries: &[Served<'_>]) -> core::result::Result<Option<Head>, LogRefusal> {
    let refused = |code: Code| LogRefusal { code, fork: None };
    let forked = |seq: u64, held: [u8; HASH_LEN], served: [u8; HASH_LEN], pin: Option<ForkPin>| LogRefusal {
        code: Code::LogFork,
        fork: Some(Box::new(LogFork { seq, held, served, pin })),
    };
    let furthest = held.kept.iter().map(|kept| kept.seq).chain(held.pin.map(|pin| pin.seq)).max();
    if let Some(furthest) = furthest
        && served_head.is_none_or(|head| head.seq < furthest)
    {
        return Err(refused(Code::LogStale));
    }
    if let (Some(pin), Some(head)) = (held.pin, served_head)
        && head.seq == pin.seq
        && head.hash != pin.hash
    {
        return Err(forked(pin.seq, pin.hash, head.hash, None));
    }
    let mut known: BTreeMap<u64, [u8; HASH_LEN]> = held.kept.iter().map(|kept| (kept.seq, kept.hash)).collect();
    if let Some(pin) = held.pin {
        known.insert(pin.seq, pin.hash);
    }
    let (mut last_seq, mut last_hash) = held.pin.map_or((0, None), |pin| (pin.seq, Some(pin.hash)));
    for (index, served) in entries.iter().enumerate() {
        let entry = &served.entry;
        if Some(entry.seq) != last_seq.checked_add(1) || (entry.seq == 1) != entry.prev.is_none() {
            return Err(refused(Code::LogBroken));
        }
        if let Some(prev) = entry.prev
            && last_hash.as_ref().map(<[u8; HASH_LEN]>::as_slice) != Some(prev)
        {
            return Err(match (index, held.pin, <[u8; HASH_LEN]>::try_from(prev)) {
                (0, Some(pin), Ok(prev)) => forked(pin.seq, pin.hash, prev, None),
                (0, Some(_), Err(_)) => refused(Code::LogFork),
                _ => refused(Code::LogBroken),
            });
        }
        let dismissed = served.pin_signer.is_some_and(|(by, current)| !current && held.dismissed.contains(&by));
        if let Some(carried) = served.pin
            && served.pin_signed
            && !dismissed
        {
            if carried.seq >= entry.seq {
                return Err(refused(Code::LogBroken));
            }
            if let Some(hash) = known.get(&carried.seq)
                && *hash != carried.hash
            {
                let pin = served.pin_signer.and_then(|(by, current)| <[u8; HASH_LEN]>::try_from(by).ok().map(|by| ForkPin { entry: entry.seq, by, current }));
                return Err(forked(carried.seq, *hash, carried.hash, pin));
            }
        }
        let hash = log_hash(account, entry).map_err(refused)?;
        if let Some(kept) = known.get(&entry.seq)
            && *kept != hash
        {
            return Err(forked(entry.seq, *kept, hash, None));
        }
        known.insert(entry.seq, hash);
        last_seq = entry.seq;
        last_hash = Some(hash);
    }
    if entries.is_empty() {
        return Ok(held.pin);
    }
    let last = Head { seq: last_seq, hash: last_hash.ok_or(refused(Code::Internal))? };
    match served_head {
        Some(served) if last.seq < served.seq || (last.seq == served.seq && last.hash == served.hash) => Ok(Some(last)),
        _ => Err(refused(Code::LogBroken)),
    }
}

/// What a `read` or `write` entry names (rule 77): a record's version, or a blob.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Item {
    /// A record version served, deleted, overwritten or re-wrapped.
    Record {
        /// Its scope.
        scope: String,
        /// Its kind.
        kind: String,
        /// Its id.
        id: String,
        /// The version.
        version: u64,
    },
    /// A blob served, deleted or re-wrapped.
    Blob {
        /// Its scope.
        scope: String,
        /// Its id.
        id: String,
    },
}

impl Item {
    fn to_value(&self) -> Result<Value> {
        Ok(Value::Map(match self {
            Self::Record { scope, kind, id, version } => Map::new()
                .with("scope", Value::text(scope))?
                .with("kind", Value::text(kind))?
                .with("id", Value::text(id))?
                .with("version", Value::Int(i64::try_from(*version).map_err(|_| Code::Internal)?))?,
            Self::Blob { scope, id } => Map::new().with("scope", Value::text(scope))?.with("blob", Value::text(id))?,
        }))
    }
}

/// What an entry body records (rule 76).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Event {
    /// A device signed an intent: written by that device, authenticated.
    Intent {
        /// The signed intent's bytes.
        intent: Vec<u8>,
    },
    /// The backend served envelopes under an intent.
    Read {
        /// The intent's id.
        intent: [u8; HASH_LEN],
        /// What it served, in order: 1 to 100.
        items: Vec<Item>,
    },
    /// Your Sylo deleted, overwrote or re-wrapped records or blobs.
    Write {
        /// The intent's id.
        intent: [u8; HASH_LEN],
        /// What changed, in order: 1 to 100.
        items: Vec<Item>,
    },
    /// Your Sylo received a release.
    Release {
        /// The signed receipt's bytes.
        receipt: Vec<u8>,
    },
}

/// A log pin a device carries in an entry it writes, signed (rule 75).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CarriedPin {
    /// The pinned entry's `seq`.
    pub seq: u64,
    /// The pinned entry's hash.
    pub hash: [u8; HASH_LEN],
    /// The key id of the device key that signed it.
    pub by: [u8; HASH_LEN],
    /// The ES256 signature over [`log_pin_input`].
    pub sig: [u8; 64],
}

/// The body of an entry (rule 75), with a fresh random `id`, and the writer's carried log pin when a device has one.
///
/// # Errors
/// [`Code::InvalidObject`] for an empty list of items or one of more than 100; [`Code::Internal`] if `random` fails.
pub fn entry_body(event: &Event, at: u64, pin: Option<&CarriedPin>, random: &mut dyn Random) -> Result<Vec<u8>> {
    let mut id = [0u8; 16];
    random.fill(&mut id)?;
    let mut map = Map::new()
        .with("v", Value::Int(1))?
        .with("type", Value::text("unlock-log-entry"))?
        .with("id", Value::bytes(&id))?
        .with("at", Value::Int(i64::try_from(at).map_err(|_| Code::Internal)?))?;
    match event {
        Event::Read { intent, items } | Event::Write { intent, items } => {
            if !(1..=100).contains(&items.len()) {
                return Err(Code::InvalidObject);
            }
            let name = if matches!(event, Event::Read { .. }) { "read" } else { "write" };
            map.insert("event", Value::text(name))?;
            map.insert("intent", Value::bytes(intent))?;
            map.insert("items", Value::Array(items.iter().map(Item::to_value).collect::<Result<_>>()?))?;
        }
        Event::Release { receipt } => {
            map.insert("event", Value::text("release"))?;
            map.insert("receipt", Value::bytes(receipt))?;
        }
        Event::Intent { intent } => {
            map.insert("event", Value::text("intent"))?;
            map.insert("intent", Value::bytes(intent))?;
        }
    }
    if let Some(pin) = pin {
        let pin = Map::new()
            .with("seq", Value::Int(i64::try_from(pin.seq).map_err(|_| Code::InvalidObject)?))?
            .with("hash", Value::bytes(&pin.hash))?
            .with("by", Value::bytes(&pin.by))?
            .with("sig", Value::bytes(&pin.sig))?;
        map.insert("pin", Value::Map(pin))?;
    }
    cbor::encode(&Value::Map(map))
}

/// Seals an entry body as the backend or the person's Sylo does (rule 67): unauthenticated, to the `core` epoch whose public key is `core_pk`,
/// with the log's context.
///
/// # Errors
/// As [`envelope::seal`].
pub fn seal_entry(account: &[u8; HASH_LEN], core_pk: &[u8], body: &[u8], random: &mut dyn Random) -> Result<Vec<u8>> {
    envelope::seal(KEM_X25519.into(), core_pk, &log_context(account)?, body, None, random)
}
