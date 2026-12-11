//! A restore's hand-off (backend API spec, rule 41): what the environment's restore key signs, and a device's check of a hand-off before it
//! opens anything under an epoch since dropped.

use alloc::string::String;
use alloc::vec::Vec;

use crate::cbor::{Map, Value};
use crate::ed25519;
use crate::error::{Code, Result};
use crate::hash::{self, HASH_LEN, Tag, sha256};
use crate::held::{self, Purpose, Who};

/// A restored record, as the restore key signs it: its address, version and the SHA-256 of its envelope.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RecordDigest {
    /// Its scope.
    pub scope: String,
    /// Its kind.
    pub kind: String,
    /// Its id.
    pub id: String,
    /// The version restored.
    pub version: u64,
    /// SHA-256 of its envelope.
    pub digest: [u8; HASH_LEN],
}

/// A restored blob, as the restore key signs it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BlobDigest {
    /// Its id.
    pub id: String,
    /// Its scope.
    pub scope: String,
    /// SHA-256 of its bytes.
    pub digest: [u8; HASH_LEN],
}

fn record_value(record: &RecordDigest) -> Result<Value> {
    Ok(Value::Map(
        Map::new()
            .with("scope", Value::text(&record.scope))?
            .with("kind", Value::text(&record.kind))?
            .with("id", Value::text(&record.id))?
            .with("version", Value::Int(i64::try_from(record.version).map_err(|_| Code::Internal)?))?
            .with("digest", Value::bytes(&record.digest))?,
    ))
}

fn blob_value(blob: &BlobDigest) -> Result<Value> {
    Ok(Value::Map(Map::new().with("id", Value::text(&blob.id))?.with("scope", Value::text(&blob.scope))?.with("digest", Value::bytes(&blob.digest))?))
}

/// What the restore key signs: `T("sylo/v1/restore-handoff", env, account, request, records, blobs)`.
///
/// # Errors
/// [`Code::Internal`] for a version past the profile's integers.
pub fn handoff_input(env: &str, account: &[u8], request: &[u8], records: &[RecordDigest], blobs: &[BlobDigest]) -> Result<Vec<u8>> {
    let records = records.iter().map(record_value).collect::<Result<Vec<_>>>()?;
    let blobs = blobs.iter().map(blob_value).collect::<Result<Vec<_>>>()?;
    hash::tagged(Tag::RestoreHandoff, &[Value::text(env), Value::bytes(account), Value::bytes(request), Value::Array(records), Value::Array(blobs)])
}

/// A restored record as a hand-off carries it, with its envelope.
#[derive(Debug, Clone, Copy)]
pub struct HandedRecord<'a> {
    /// Its scope.
    pub scope: &'a str,
    /// Its kind.
    pub kind: &'a str,
    /// Its id.
    pub id: &'a str,
    /// The version restored.
    pub version: u64,
    /// Its envelope.
    pub envelope: &'a [u8],
}

/// A hand-off as it reaches the device, out of band.
#[derive(Debug, Clone, Copy)]
pub struct Handoff<'a> {
    /// The id of the restore request it answers.
    pub request: &'a [u8],
    /// The restored records.
    pub records: &'a [HandedRecord<'a>],
    /// The restored blobs.
    pub blobs: &'a [BlobDigest],
    /// The restore key's signature.
    pub sig: &'a [u8],
}

/// A restored record as the restore key signs it, from what a hand-off carries: its envelope's SHA-256 stands for the envelope.
fn digest_of(record: &HandedRecord<'_>) -> RecordDigest {
    RecordDigest {
        scope: String::from(record.scope),
        kind: String::from(record.kind),
        id: String::from(record.id),
        version: record.version,
        digest: sha256(record.envelope),
    }
}

/// A device's check of a hand-off (rule 41): it names the request the device has pending, and a restore key of the device's build for this
/// environment signed it. Gives the items the device may open under a dropped epoch. The device forgets the request once it takes one.
///
/// # Errors
/// [`Code::HandoffRefused`] for any other hand-off.
pub fn verify_handoff(
    env: &str,
    keys: &[&[u8]],
    account: &[u8],
    pending: Option<&[u8]>,
    handoff: &Handoff<'_>,
) -> Result<(Vec<RecordDigest>, Vec<BlobDigest>)> {
    if pending != Some(handoff.request) {
        return Err(Code::HandoffRefused);
    }
    let records: Vec<RecordDigest> = handoff.records.iter().map(digest_of).collect();
    check_signed(env, keys, account, handoff.request, handoff.sig, &records, handoff.blobs)?;
    Ok((records, handoff.blobs.to_vec()))
}

/// The restore key's signature over `records` and `blobs`, as one of `keys` made it. A version past the profile's integers can't be in anything
/// the restore key signed.
fn check_signed(env: &str, keys: &[&[u8]], account: &[u8], request: &[u8], sig: &[u8], records: &[RecordDigest], blobs: &[BlobDigest]) -> Result<()> {
    let message = handoff_input(env, account, request, records, blobs).map_err(|_| Code::HandoffRefused)?;
    if keys.iter().any(|key| ed25519::verify(key, &message, sig)) { Ok(()) } else { Err(Code::HandoffRefused) }
}

/// What a held hand-off keeps of an entry: a record's address and its envelope's digest, or a blob's.
#[derive(Debug)]
enum Handed {
    Record(RecordDigest),
    Blob(BlobDigest),
}

/// What a held hand-off takes of an entry besides its text, as [`held::Limits`] weigh it: the digest, and the strings' bookkeeping.
const ENTRY_OVERHEAD: usize = HASH_LEN + 64;

/// The records and blobs of a hand-off held by the core a few at a time (the core's general [`held::Held`]), so a restore of any size is
/// checked by [`verify_held`] without its envelopes passing through one call: each record is held as its address and its envelope's digest, and
/// nothing of the envelope is kept. Bound to the account it is for, bounded in size and age, and consumed by the check that names it.
#[derive(Debug)]
pub struct HeldHandoff {
    held: held::Held<Handed>,
}

impl HeldHandoff {
    /// An empty set for a hand-off to `account`, begun at `now`.
    #[must_use]
    pub fn begin(account: &[u8; HASH_LEN], now: u64) -> Self {
        Self { held: held::Held::begin(Self::who(account), now) }
    }

    fn who(account: &[u8; HASH_LEN]) -> Who {
        Who::new(Purpose::Handoff, None, *account)
    }

    /// Adds some of a hand-off's records and blobs, in order after those held before.
    ///
    /// # Errors
    /// [`Code::WrongAccount`] for a set of another account's; [`Code::Expired`] for one past [`held::MAX_AGE_MS`] at `now`; [`Code::TooLarge`] for
    /// entries that take it past its limits. The caller drops the set.
    pub fn hold(&mut self, account: &[u8; HASH_LEN], now: u64, records: &[HandedRecord<'_>], blobs: &[BlobDigest]) -> Result<()> {
        let who = Self::who(account);
        self.held.check(&who, now)?;
        for record in records {
            let weight = record.scope.len().saturating_add(record.kind.len()).saturating_add(record.id.len()).saturating_add(ENTRY_OVERHEAD);
            self.held.add(&who, now, Handed::Record(digest_of(record)), weight)?;
        }
        for blob in blobs {
            let weight = blob.id.len().saturating_add(blob.scope.len()).saturating_add(ENTRY_OVERHEAD);
            self.held.add(&who, now, Handed::Blob(blob.clone()), weight)?;
        }
        Ok(())
    }

    /// What the set weighs.
    #[must_use]
    pub const fn weight(&self) -> usize {
        self.held.weight()
    }

    /// How many records and blobs are held.
    #[must_use]
    pub fn len(&self) -> usize {
        self.held.len()
    }

    /// Whether none is held.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.held.is_empty()
    }

    /// Whether the set is past its age at `now`.
    #[must_use]
    pub const fn expired(&self, now: u64) -> bool {
        self.held.expired(now)
    }
}

/// [`verify_handoff`] for a hand-off held by [`HeldHandoff`]: its records and blobs are the ones held, in the order they were held (those of
/// `handoff` are ignored), and its request and signature are `handoff`'s. The set is **consumed**, whatever comes of the check.
///
/// # Errors
/// The set's own first: [`Code::WrongAccount`], [`Code::Expired`]; then [`Code::HandoffRefused`] for any other hand-off.
pub fn verify_held(
    env: &str,
    keys: &[&[u8]],
    account: &[u8; HASH_LEN],
    pending: Option<&[u8]>,
    handoff: &Handoff<'_>,
    held: HeldHandoff,
    now: u64,
) -> Result<(Vec<RecordDigest>, Vec<BlobDigest>)> {
    let entries = held.held.finish(&HeldHandoff::who(account), now)?;
    if pending != Some(handoff.request) {
        return Err(Code::HandoffRefused);
    }
    let mut records = Vec::new();
    let mut blobs = Vec::new();
    for entry in entries {
        match entry {
            Handed::Record(record) => records.push(record),
            Handed::Blob(blob) => blobs.push(blob),
        }
    }
    check_signed(env, keys, account, handoff.request, handoff.sig, &records, &blobs)?;
    Ok((records, blobs))
}
