//! Rotating the root key (crypto objects spec, rules 330 to 343). A chain has trusted signers: the recovery signing key a head commits in
//! `recovery`, and up to 16 `biometric` keys, a set no head carries and every verifier derives by replaying the chain. A trusted signer's
//! statement signs the head digest, the hash of the whole head but its statements, so it can't move to another head. Three acts need one:
//! committing `recovery`, naming another `wrap` under committed words, and rotating. A rotation head (`!rotate`) replaces the ARK, the
//! identity key and every scope's keys at once, and keeps one device.
//!
//! This module holds what a head carries for it and how a verifier checks it (rule 65's steps 12 to 14), the set's replay, the decision
//! whether a rotation replaces a pinned fork, and what the rotating device makes.

use alloc::collections::BTreeMap;
use alloc::string::String;
use alloc::vec::Vec;
use core::fmt;

use zeroize::Zeroizing;

use crate::bip39;
use crate::cbor::{self, MAX_INT, Map, Value};
use crate::chain::Chain;
use crate::check::{PEERS_SCOPE, ScopeEpoch, TALK_BOX, bytes_of, check_ext, invalid, is_bytes, is_bytes_in, is_int, is_time, members};
use crate::ed25519::{self, Seed};
use crate::error::{Code, Result};
use crate::es256;
use crate::hash::{self, HASH_LEN, KeyAlg, Tag, key_id};
use crate::kem::{KEM_X25519, Recipient};
use crate::keys::recovery_signing;
use crate::line::{self, Statement};
use crate::link::{self, EpochLink};
use crate::make::sign_object_of;
use crate::object::{self, BundleHead, Device, EpochEntry, ObjectType, Role};
use crate::peers;
use crate::random::Random;
use crate::root::Root;
use crate::secret::Secret;
use crate::sign::SigningKey;
use crate::talk::Waiting;
use crate::verify;

/// The member of a head's `ext` that commits the recovery signing key (rule 330).
pub const RECOVERY: &str = "recovery";
/// The member of a head's `ext` that names whose statements it carries (rule 332).
pub const SIGNERS: &str = "signers";
/// The member of a head's `ext` that carries its statements (rule 332).
pub const TRUST: &str = "trust";
/// The critical member of a head's `ext` that makes it a rotation head (rule 336).
pub const ROTATE_EXTENSION: &str = "!rotate";
/// The most `biometric` keys a trusted set holds (rule 331).
pub const MAX_TRUSTED: usize = 16;
/// How far above its scope's highest epoch a plain head may add one (rule 335).
pub const EPOCH_JUMP: u32 = 65_536;
/// The most epoch entries a plain head lists while it lists more than the head before (rule 335).
pub const PLAIN_ENTRIES: usize = 768;
/// How far after a rotation head's `at` a kept epoch's `from` may lie (rule 337): two minutes.
pub const KEPT_AHEAD: u64 = 120_000;
/// How far past its clock a rotating device moves its head's `at` (rule 340): a day.
pub const AT_FORWARD: u64 = 86_400_000;
/// The most statements a head carries (rule 332).
const MAX_STATEMENTS: usize = 2;

/// What a rotation head's `!rotate` holds (rule 336).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Rotate {
    /// The new identity public key.
    pub identity: [u8; ed25519::KEY_LEN],
    /// The new identity key's signature over `T("sylo/v1/rotate-pop", digest)`.
    pub pop: [u8; ed25519::SIGNATURE_LEN],
}

fn ext_of(head: &Map) -> Option<&Map> {
    head.get("ext").and_then(Value::as_map)
}

/// Rules 330, 332 and 336 on a head's `ext` at decoding: `recovery` 32 bytes; `signers` and `trust` both or neither, 1 or 2 distinct key
/// ids and as many statements of 1 to 2048 bytes; `!rotate` exactly `identity` and `pop`, never on the genesis, on a head of exactly one
/// device that is no web entry and that carries neither `change` nor `homing`.
pub(crate) fn check_head_ext(head: &Map, devices: &[Value]) -> Result<()> {
    let Some(ext) = ext_of(head) else {
        return Ok(());
    };
    invalid(ext.get(RECOVERY).is_none_or(|key| is_bytes(Some(key), ed25519::KEY_LEN)))?;
    match (ext.get(SIGNERS), ext.get(TRUST)) {
        (None, None) => {}
        (Some(signers), Some(trust)) => {
            let signers = signers.as_array().ok_or(Code::InvalidObject)?;
            let trust = trust.as_array().ok_or(Code::InvalidObject)?;
            invalid((1..=MAX_STATEMENTS).contains(&signers.len()) && signers.len() == trust.len())?;
            invalid(signers.iter().all(|kid| is_bytes(Some(kid), HASH_LEN)))?;
            invalid(!matches!(signers, [first, second] if first == second))?;
            invalid(trust.iter().all(|statement| is_bytes_in(Some(statement), 1, ObjectType::Trust.limit())))?;
        }
        _ => return Err(Code::InvalidObject),
    }
    if let Some(rotate) = ext.get(ROTATE_EXTENSION) {
        invalid(!is_int(head.get("seq"), 0, 0))?;
        let rotate = rotate.as_map().ok_or(Code::InvalidObject)?;
        members(rotate, &["identity", "pop"], &[])?;
        invalid(is_bytes(rotate.get("identity"), ed25519::KEY_LEN) && is_bytes(rotate.get("pop"), ed25519::SIGNATURE_LEN))?;
        invalid(matches!(devices, [kept] if kept.as_map().is_some_and(|kept| !kept.contains("web"))))?;
        invalid(!ext.contains("change") && !ext.contains(crate::home::HOMING))?;
    }
    Ok(())
}

/// A checked head's `recovery` (rule 330).
pub(crate) fn recovery_of(head: &Map) -> Option<[u8; ed25519::KEY_LEN]> {
    ext_of(head)?.get(RECOVERY)?.as_bytes()?.try_into().ok()
}

/// A checked head's `signers` (rule 332).
pub(crate) fn signers_of(head: &Map) -> Vec<[u8; HASH_LEN]> {
    let signers = ext_of(head).and_then(|ext| ext.get(SIGNERS)).and_then(Value::as_array).unwrap_or(&[]);
    signers.iter().filter_map(|kid| kid.as_bytes()?.try_into().ok()).collect()
}

/// A checked head's `trust` (rule 332).
pub(crate) fn trust_of(head: &Map) -> Vec<Vec<u8>> {
    let trust = ext_of(head).and_then(|ext| ext.get(TRUST)).and_then(Value::as_array).unwrap_or(&[]);
    trust.iter().filter_map(|statement| statement.as_bytes().map(<[u8]>::to_vec)).collect()
}

/// A checked head's `!rotate` (rule 336).
pub(crate) fn rotate_of(head: &Map) -> Option<Rotate> {
    let rotate = ext_of(head)?.get(ROTATE_EXTENSION)?.as_map()?;
    Some(Rotate { identity: rotate.get("identity")?.as_bytes()?.try_into().ok()?, pop: rotate.get("pop")?.as_bytes()?.try_into().ok()? })
}

/// Rule 332's members of a trust or rotate statement.
pub(crate) fn check_statement(body: &Map) -> Result<()> {
    members(body, &["v", "type", "head", "by", "at"], &["ext"])?;
    invalid(is_bytes(body.get("head"), HASH_LEN) && is_bytes(body.get("by"), HASH_LEN) && is_time(body.get("at")))?;
    check_ext(body)
}

/// The head digest (rule 332) of a head's body: `H(T("sylo/v1/head-digest", b))`, where `b` is the body's encoding without the `trust`
/// of its `ext` and without the `pop` of its `!rotate`.
///
/// # Errors
/// [`Code::Internal`] only if the encoder fails on a body that decoded.
pub fn head_digest(body: &Map) -> Result<[u8; HASH_LEN]> {
    let mut signed = body.without(&["ext"]);
    if let Some(ext) = ext_of(body) {
        let mut kept = ext.without(&[TRUST, ROTATE_EXTENSION]);
        if let Some(rotate) = ext.get(ROTATE_EXTENSION) {
            kept.insert(ROTATE_EXTENSION, rotate.as_map().map_or_else(|| rotate.clone(), |rotate| Value::Map(rotate.without(&["pop"]))))?;
        }
        signed.insert("ext", Value::Map(kept))?;
    }
    Ok(hash::sha256(&hash::tagged(Tag::HeadDigest, &[Value::bytes(&cbor::encode(&Value::Map(signed))?)])?))
}

/// The head digest of a bundle head given as its bytes (operation `head_digest`).
///
/// # Errors
/// The codes rule 48 refuses the head with.
pub fn head_digest_of(head: &[u8]) -> Result<[u8; HASH_LEN]> {
    head_digest(&object::decode(ObjectType::Bundle, head)?.map)
}

/// What a rotation head's `pop` signs (rule 336): `T("sylo/v1/rotate-pop", digest)`.
fn pop_message(digest: &[u8; HASH_LEN]) -> Result<Vec<u8>> {
    hash::tagged(Tag::RotatePop, &[Value::bytes(digest)])
}

/// The members of a trust or rotate statement a trusted signer signs (rule 332), but `v`, `type` and `by`: the digest of the head it signs
/// for and the signer's clock. A `biometric` key signs it through the platform device's `prepare` and `finish`.
///
/// # Errors
/// [`Code::InvalidObject`] for a time past 2^53 - 1.
pub fn statement_members(digest: &[u8; HASH_LEN], at: u64) -> Result<Map> {
    let at = i64::try_from(at).ok().filter(|at| *at <= MAX_INT).ok_or(Code::InvalidObject)?;
    Map::new().with("head", Value::bytes(digest))?.with("at", Value::Int(at))
}

/// The head digest of a head a device is about to sign, from its members but `v` and `type` (rule 332): what the statements it will carry
/// sign. The members name their `signers` already, and may leave `trust` out.
///
/// # Errors
/// [`Code::Malformed`] for members the encoder refuses.
pub fn members_digest(members: &Map) -> Result<[u8; HASH_LEN]> {
    let body = members.without(&["v", "type"]).with("v", Value::Int(1))?.with("type", Value::text(ObjectType::Bundle.name()))?;
    head_digest(&body)
}

/// A trust or rotate statement by the recovery signing key of `entropy` on the head whose digest is given (rules 330 and 332): how a
/// device holding the words commits their key, changes the wrap they open, or brings its `biometric` key into the trusted set.
///
/// # Errors
/// [`Code::Internal`] for a `kind` that is neither statement, or an entropy that isn't 32 bytes; [`Code::InvalidObject`] for a time past
/// 2^53 - 1.
pub fn recovery_statement(kind: ObjectType, entropy: &[u8], digest: &[u8; HASH_LEN], at: u64, random: &mut dyn Random) -> Result<Vec<u8>> {
    if !matches!(kind, ObjectType::Trust | ObjectType::Rotate) {
        return Err(Code::Internal);
    }
    sign_object_of(kind, &statement_members(digest, at)?, SigningKey::Ed25519(&recovery_signing(entropy)?), random)
}

/// The key id of a recovery signing key (rules 12 and 330).
///
/// # Errors
/// [`Code::Internal`] only if the encoder fails.
pub fn recovery_kid(public: &[u8; ed25519::KEY_LEN]) -> Result<[u8; HASH_LEN]> {
    key_id(KeyAlg::Named("ed25519"), public)
}

/// A trusted `biometric` key (rule 331): its key id and public key.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TrustedKey {
    /// Its key id.
    pub kid: [u8; HASH_LEN],
    /// Its public key: 65 bytes, uncompressed.
    pub pk: Vec<u8>,
}

/// A chain's trusted set (rule 331): the committed recovery key, and at most 16 `biometric` keys in the order they joined.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct TrustedSet {
    recovery: Option<[u8; ed25519::KEY_LEN]>,
    keys: Vec<TrustedKey>,
}

/// The key ids of every key a head's device entries list.
fn listed_kids(head: &BundleHead) -> Result<Vec<[u8; HASH_LEN]>> {
    head.devices.iter().flat_map(|device| &device.keys).map(object::KeyEntry::kid).collect()
}

/// The `biometric` key of a device entry as the entry lists it, whatever its marker.
fn biometric_key(device: &Device) -> Result<Option<TrustedKey>> {
    match device.keys.iter().find(|key| key.known_role() == Some(Role::Biometric)) {
        Some(key) => Ok(Some(TrustedKey { kid: key.kid()?, pk: key.pk.clone() })),
        None => Ok(None),
    }
}

/// The key of a device entry that may join a trusted set (rule 331): its `biometric` key, and none for an entry marked `soft` or `dev` or
/// for a web entry.
fn joining_key(device: &Device) -> Result<Option<TrustedKey>> {
    if device.dev || device.soft || device.web.is_some() { Ok(None) } else { biometric_key(device) }
}

/// Whether a head moves the trusted set with what it changes in `devices` (rule 331, step 3): one that carries an authority, or a
/// device-change statement a trusted `biometric` key signed, does; any other plain head leaves the set as it was.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Devices {
    /// The keys of entries the head no longer lists leave, and the `biometric` keys it brings join.
    Move,
    /// The set stays as it was.
    Leave,
}

impl TrustedSet {
    /// The committed recovery key (rule 330), if a head committed one.
    pub const fn recovery(&self) -> Option<&[u8; ed25519::KEY_LEN]> {
        self.recovery.as_ref()
    }

    /// The trusted `biometric` keys, in the order they joined.
    pub fn keys(&self) -> &[TrustedKey] {
        &self.keys
    }

    /// Whether the chain has no trusted signer (rule 343): no committed recovery key and no trusted `biometric` key.
    pub fn is_empty(&self) -> bool {
        self.recovery.is_none() && self.keys.is_empty()
    }

    fn join(&mut self, key: TrustedKey) {
        // The cap never makes a head invalid: a 17th key is listed and not trusted (rule 331).
        if self.keys.len() < MAX_TRUSTED && !self.keys.iter().any(|member| member.kid == key.kid) {
            self.keys.push(key);
        }
    }

    fn join_all(&mut self, head: &BundleHead, before: &[[u8; HASH_LEN]]) -> Result<()> {
        for device in &head.devices {
            if let Some(key) = joining_key(device)?.filter(|key| !before.contains(&key.kid)) {
                self.join(key);
            }
        }
        Ok(())
    }

    /// The set after a genesis (rule 331, step 1), which commits the `recovery` it carries.
    pub(crate) fn genesis(head: &BundleHead) -> Result<Self> {
        let mut set = Self { recovery: head.recovery, keys: Vec::new() };
        set.join_all(head, &[])?;
        Ok(set)
    }

    /// The set after one more head (rule 331, steps 2 to 4).
    pub(crate) fn after(&mut self, before: &BundleHead, head: &BundleHead, devices: Devices) -> Result<()> {
        if let Some(recovery) = head.recovery {
            self.recovery = Some(recovery);
        }
        if head.rotate.is_some() {
            self.keys.clear();
            return self.join_all(head, &[]);
        }
        if devices == Devices::Leave {
            return Ok(());
        }
        let (earlier, now) = (listed_kids(before)?, listed_kids(head)?);
        self.keys.retain(|member| !earlier.contains(&member.kid) || now.contains(&member.kid));
        self.join_all(head, &earlier)
    }

    /// What the set holds, in bytes, as [`Chain::bytes`] counts.
    pub(crate) fn bytes(&self) -> usize {
        self.keys.iter().fold(0usize, |sum, key| sum.saturating_add(size_of::<TrustedKey>()).saturating_add(key.pk.len()))
    }
}

/// What rule 333 found in a head's statements.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct Found {
    /// Whether one is an authority: by a signer that was trusted before the head.
    pub(crate) authority: bool,
    /// Whether one is by the `recovery` key the head carries.
    own: bool,
    /// Whether one is by the recovery key committed before the head.
    committed: bool,
    /// The trusted `biometric` keys that signed one, by key id.
    biometric: Vec<[u8; HASH_LEN]>,
}

/// Rule 65's step 12 (rule 333): each statement a head carries, in the order of `signers`, against the trusted set as the head before
/// leaves it (empty before the genesis) and the head's own digest.
pub(crate) fn check_statements(set: &TrustedSet, head: &BundleHead, digest: &[u8; HASH_LEN]) -> Result<Found> {
    let kind = if head.rotate.is_some() { ObjectType::Rotate } else { ObjectType::Trust };
    let committed = set.recovery.as_ref().map(recovery_kid).transpose()?;
    let carried = head.recovery.as_ref().map(recovery_kid).transpose()?;
    let mut found = Found::default();
    let mut first = None;
    for (statement, signer) in head.trust.iter().zip(&head.signers) {
        let decoded = object::decode(kind, statement)?;
        if bytes_of(&decoded.map, "head")? != digest || bytes_of(&decoded.map, "by")? != signer {
            return Err(Code::ChangeMismatch);
        }
        let message = hash::signed_input(&decoded.body)?;
        let valid = if let Some(key) = set.keys.iter().find(|key| key.kid == *signer) {
            found.authority = true;
            found.biometric.push(*signer);
            es256::verify(&key.pk, &message, decoded.signature()?)
        } else if committed == Some(*signer) {
            found.authority = true;
            found.committed = true;
            found.own |= carried == Some(*signer);
            ed25519::verify(set.recovery.as_ref().ok_or(Code::Internal)?, &message, decoded.signature()?)
        } else if carried == Some(*signer) {
            // The key's own word, and no authority: whoever writes `recovery` holds the words (rule 330).
            found.own = true;
            ed25519::verify(head.recovery.as_ref().ok_or(Code::Internal)?, &message, decoded.signature()?)
        } else {
            return Err(Code::UnknownKey);
        };
        if !valid {
            return Err(Code::BadSignature);
        }
        first.get_or_insert(found.authority);
    }
    // The authority comes first in `signers` (rule 332): a head that carries one behind another statement is no head.
    if found.authority && first == Some(false) {
        return Err(Code::InvalidObject);
    }
    Ok(found)
}

/// Rule 65's step 13 (rules 334 and 335): a protected act without its statement, or a plain head's epochs past their caps. `before` is
/// the head before (`None` for the genesis), `set` the trusted set as it leaves it, `highest` the highest epoch any earlier head listed
/// for each scope.
pub(crate) fn check_acts(set: &TrustedSet, before: Option<&BundleHead>, head: &BundleHead, found: &Found, highest: &BTreeMap<String, u32>) -> Result<()> {
    let missing = |refused: bool| if refused { Err(Code::StatementMissing) } else { Ok(()) };
    missing(head.recovery.is_some() && !(found.own && (before.is_none() || found.authority)))?;
    missing(head.rotate.is_some() && !found.authority)?;
    let Some(before) = before else {
        return Ok(());
    };
    // The words must be shown to change what they open; a head that replaces `recovery` names the new words' wrap under the new key.
    let shown = found.committed || (head.recovery.is_some() && found.own);
    missing(set.recovery.is_some() && head.wrap != before.wrap && !shown)?;
    if found.authority {
        return Ok(());
    }
    // A plain head: whoever holds the ARK alone takes no scope to the last epoch number, nor the last 256 entries a head may list.
    missing(head.scopes.len() > PLAIN_ENTRIES && head.scopes.len() > before.scopes.len())?;
    for entry in &head.scopes {
        if before.scopes.iter().any(|earlier| earlier.scope == entry.scope && earlier.epoch == entry.epoch) {
            continue;
        }
        let cap = highest.get(&entry.scope).copied().unwrap_or(0).saturating_add(EPOCH_JUMP);
        missing(entry.epoch > cap)?;
    }
    Ok(())
}

/// What rule 337 reads beside the rotation head itself.
#[derive(Debug, Clone, Copy)]
pub(crate) struct Place<'a> {
    /// The head before.
    pub(crate) before: &'a BundleHead,
    /// The identity the rotation head is signed by.
    pub(crate) identity: &'a [u8; ed25519::KEY_LEN],
    /// The identities earlier rotations of the chain replaced.
    pub(crate) replaced: &'a [[u8; ed25519::KEY_LEN]],
    /// Every device id a head of the chain listed.
    pub(crate) listed: &'a [[u8; 16]],
    /// The recovery key committed before the head.
    pub(crate) committed: Option<&'a [u8; ed25519::KEY_LEN]>,
}

/// Rule 65's step 14 (rule 337): a rotation head, after its statements and protected acts.
pub(crate) fn check_rotation_head(place: Place<'_>, head: &BundleHead, digest: &[u8; HASH_LEN], found: &Found) -> Result<()> {
    let (rotate, before) = (head.rotate.as_ref().ok_or(Code::Internal)?, place.before);
    let [kept] = head.devices.as_slice() else {
        return Err(Code::Internal);
    };
    let own = biometric_key(kept)?.map(|key| key.kid);
    let old = |entry: &EpochEntry| before.scopes.iter().any(|earlier| earlier.scope == entry.scope && earlier.epoch == entry.epoch);
    let mut as_ruled = rotate.identity != *place.identity
        && !place.replaced.contains(&rotate.identity)
        && !place.listed.contains(&kept.id)
        && found.biometric.iter().all(|kid| Some(*kid) == own);
    // A scope's entries are adjacent, in the order of their epochs (rule 44), and a new epoch is its scope's highest (rule 65, step 5).
    let mut links = 0usize;
    for scope in head.scopes.chunk_by(|a, b| a.scope == b.scope) {
        let Some((added, kept_epochs)) = scope.split_last() else {
            continue;
        };
        as_ruled &= !old(added) && kept_epochs.iter().all(old);
        as_ruled &= kept_epochs.iter().all(|entry| entry.from <= head.at.saturating_add(KEPT_AHEAD));
        let latest = kept_epochs.iter().map(|entry| entry.from.saturating_add(1)).max().unwrap_or(0);
        as_ruled &= added.from == head.at.max(latest);
        for entry in kept_epochs {
            as_ruled &= head.links.iter().any(|link| link.scope == entry.scope && link.epoch == entry.epoch && link.to == added.epoch);
        }
        links = links.saturating_add(kept_epochs.len());
    }
    as_ruled &= head.links.len() == links;
    as_ruled &= match (head.recovery.as_ref().or(place.committed), &head.wrap) {
        (Some(_), Some(wrap)) => before.wrap.as_ref() != Some(wrap),
        (None, None) => true,
        _ => false,
    };
    if !as_ruled {
        return Err(Code::ChangeMismatch);
    }
    if !ed25519::verify(&rotate.identity, &pop_message(digest)?, &rotate.pop) {
        return Err(Code::BadSignature);
    }
    Ok(())
}

/// What a head is to the rules on forks, the hold and the reserved space (rules 333 and 341).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HeadKind {
    /// A plain head, or the genesis: it carries no authority.
    Plain,
    /// A trusted head: it carries an authority, and is no rotation head.
    Trusted,
    /// A rotation head.
    Rotation,
}

/// Whether an object whose pinned chain is `kept` takes the chain the backend serves (rules 341 and 342, operation `replace_fork`):
/// `record` is the object's rotation record, and `kept` is `None` after a pin reset. A served chain that follows on from the pinned one is
/// taken as rule 66 says; one that parts from it is taken only when it holds a rotation head after their newest common head and every
/// head the object keeps after that one is plain.
///
/// # Errors
/// [`Code::WrongAccount`] for another account's chain; [`Code::StaleBundle`] for a served chain with fewer rotation heads than the record,
/// or one that ends before the pinned head; [`Code::BundleFork`] for a fork no rotation replaces.
pub fn replace_fork(kept: Option<&Chain>, served: &Chain, record: u32) -> Result<()> {
    if kept.is_some_and(|kept| kept.account() != served.account()) {
        return Err(Code::WrongAccount);
    }
    if served.rotations() < record {
        return Err(Code::StaleBundle);
    }
    let Some(kept) = kept else {
        return Ok(());
    };
    let common = kept.ids().iter().zip(served.ids()).take_while(|(ours, theirs)| ours == theirs).count();
    if common == kept.ids().len() {
        return Ok(());
    }
    if common == served.ids().len() {
        return Err(Code::StaleBundle);
    }
    let rotates = served.kinds().iter().skip(common).any(|kind| *kind == HeadKind::Rotation);
    let plain = kept.kinds().iter().skip(common).all(|kind| *kind == HeadKind::Plain);
    if rotates && plain { Ok(()) } else { Err(Code::BundleFork) }
}

/// How the recovery words stand in a rotation (rule 340, step 5).
#[derive(Debug, Clone, Copy)]
pub enum Words<'a> {
    /// The words the person typed, as their entropy. With a key committed they must give it; with none, they are committed in the rotation
    /// head, and `wrap` is the account's wrap, which they must open (rule 90).
    Typed {
        /// The recovery entropy, 32 bytes.
        entropy: &'a [u8],
        /// The wrap the words open, for a chain that commits no key.
        wrap: Option<&'a [u8]>,
    },
    /// New words, made here and committed in the rotation head: only under a trusted `biometric` key.
    New,
    /// No words: only on a chain that commits no key and whose last head names no wrap.
    None,
}

/// The trusted signer of a rotation (rule 340, step 2).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Authority {
    /// The device's own trusted `biometric` key, whose statement the platform signs.
    Biometric,
    /// The committed recovery key, from the words the person typed.
    Words,
}

/// What the rotating device decides (rule 340).
#[derive(Debug, Clone, Copy)]
pub struct Plan<'a> {
    /// The device's clock.
    pub now: u64,
    /// The trusted signer.
    pub authority: Authority,
    /// The words.
    pub words: Words<'a>,
    /// The scopes the rotation drops whole (rule 62): never `talk-box` (rule 371).
    pub drop_scopes: &'a [&'a str],
    /// The old epochs the rotation drops (rule 62): none of `talk-box` (rule 371).
    pub drop_epochs: &'a [ScopeEpoch],
    /// Whether the account has a talk card: the rotation then makes the next talk keys and their card with the new ARK (rule 383).
    pub talk: bool,
}

/// A rotation head made but for its statements' last signature and the old identity's (rule 340, steps 4 to 6): the new ARK, the head's
/// members and its digest. Dropping it wipes the new ARK.
pub struct Pending {
    root: Root,
    id: [u8; 16],
    members: Map,
    ext: Map,
    rotate: Rotate,
    digest: [u8; HASH_LEN],
    at: u64,
    biometric: Option<[u8; HASH_LEN]>,
    recovery: Option<Vec<u8>>,
    wrap: Option<Vec<u8>>,
    words: Option<Zeroizing<String>>,
    line: Option<OnLine>,
    talk: bool,
}

/// What a rotation of an account that has a line keeps for its handoff (rule 357): the line's tip, and the recovery signing key when
/// the words are the rotation's authority, so that the same trusted signer signs the handoff once the head's id is known.
struct OnLine {
    tip: Statement,
    words: Option<Seed>,
}

impl fmt::Debug for Pending {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        // Never its ARK or its words.
        f.debug_struct("Pending").field("digest", &self.digest).finish_non_exhaustive()
    }
}

/// A rotation a device made (rule 340): the head to post with its wrap, and what the device keeps.
pub struct Rotated {
    /// The rotation head, signed by the identity it replaces.
    pub head: Vec<u8>,
    /// The rotation's handoff (rule 357), on an account that has a line: the line statement the same trusted signer signed, which the
    /// device stores with the new ARK and posts with the head in one request. `None` on an account with no line.
    pub handoff: Option<Vec<u8>>,
    /// The card of the `peers` rotation epoch, signed by the new identity (rule 348), on an account that has a line and whose head lists
    /// `peers`: posted with the head too.
    pub card: Option<Vec<u8>>,
    /// The new ARK, which the device stores beside the old one before it posts anything.
    pub root: Root,
    /// The account's next talk keys, when the plan asked for them (rule 383), which the device stores with the new ARK.
    pub(crate) talk: Option<Waiting>,
    /// The kept device's new `id`.
    pub id: [u8; 16],
    /// The new ARK's wrap, when the head names one: posted with the head in one request.
    pub wrap: Option<Vec<u8>>,
    /// New words, when the rotation made them: shown once, then dropped.
    pub words: Option<Zeroizing<String>>,
}

impl fmt::Debug for Rotated {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        // Never its ARK or its words.
        f.debug_struct("Rotated").field("id", &self.id).finish_non_exhaustive()
    }
}

fn time(value: u64) -> Result<Value> {
    i64::try_from(value).ok().filter(|value| *value <= MAX_INT).map(Value::Int).ok_or(Code::InvalidObject)
}

/// The recovery key a rotation signs or commits with, and whether its head carries it as `recovery`.
struct WordsKey {
    seed: Seed,
    entropy: Secret<32>,
    commits: bool,
    words: Option<Zeroizing<String>>,
}

/// Rule 340's step 5: the words a rotation uses, checked against the chain.
fn words_key(chain: &Chain, plan: &Plan<'_>, random: &mut dyn Random) -> Result<Option<WordsKey>> {
    let committed = chain.trusted().recovery().copied();
    match plan.words {
        Words::Typed { entropy, wrap } => {
            let seed = recovery_signing(entropy)?;
            match committed {
                Some(committed) if seed.public()? != committed => return Err(Code::KeyMismatch),
                Some(_) => {}
                // A first commitment: the words that really recover, shown by opening the wrap, and never on the words alone.
                None => drop(verify::unwrap_ark(chain, entropy, wrap.ok_or(Code::StatementMissing)?)?),
            }
            Ok(Some(WordsKey { seed, entropy: Secret::copy_from(entropy)?, commits: committed.is_none(), words: None }))
        }
        Words::New => {
            let mut entropy = Secret::<32>::zeroed();
            random.fill(entropy.expose_mut())?;
            let words = bip39::words(entropy.expose())?;
            Ok(Some(WordsKey { seed: recovery_signing(entropy.expose())?, entropy, commits: true, words: Some(words) }))
        }
        // A rotation with no words would leave committed words, or a wrap, that open nothing.
        Words::None if committed.is_some() || chain.last().wrap.is_some() => Err(Code::StatementMissing),
        Words::None => Ok(None),
    }
}

/// What a rotation head lists for its scopes (rule 340, step 4): the old epochs it keeps, one new epoch of each scope from the new ARK,
/// the links between them, and the head's `at`.
fn turned(old: &Root, new: &Root, chain: &Chain, plan: &Plan<'_>) -> Result<(Vec<EpochEntry>, Vec<EpochLink>, u64)> {
    let last = chain.last();
    // An epoch whose `from` is more than a day and two minutes ahead was never writable, and the head drops it whatever is sealed to it.
    let horizon = plan.now.saturating_add(AT_FORWARD).saturating_add(KEPT_AHEAD);
    let whole = |entry: &EpochEntry| plan.drop_scopes.contains(&entry.scope.as_str());
    // One answer for the head's `at` and for what it lists: an old epoch is kept with its secret, or not at all. An entry whose key the
    // old ARK doesn't give was planted by a plain head: no reader holds its secret and no link can be made, so it is dropped, and never
    // stops the rotation that locks its maker out.
    let mut kept = Vec::new();
    for entry in last.scopes.iter().filter(|entry| !whole(entry) && entry.from <= horizon) {
        if plan.drop_epochs.iter().any(|dropped| dropped.scope == entry.scope && dropped.epoch == entry.epoch) {
            continue;
        }
        match old.kept_secret(chain, entry) {
            Ok(secret) => kept.push((entry, secret)),
            Err(Code::KeyMismatch | Code::WrongRecipient) => {}
            Err(code) => return Err(code),
        }
    }
    // A slow clock moves `at` forward, so it forces no live epoch out.
    let at = kept.iter().fold(plan.now, |at, (entry, _)| at.max(entry.from.saturating_sub(KEPT_AHEAD)));
    let new_keys = new.data_key()?;
    let (mut scopes, mut links) = (Vec::new(), Vec::new());
    for listed in last.scopes.chunk_by(|a, b| a.scope == b.scope) {
        let Some(scope) = listed.first().filter(|entry| !whole(entry)).map(|entry| entry.scope.as_str()) else {
            continue;
        };
        let epoch = chain.highest_epoch(scope).and_then(|highest| highest.checked_add(1)).ok_or(Code::InvalidObject)?;
        let secret = new_keys.scope_secret(scope, epoch)?;
        let mut latest = 0u64;
        for (entry, older) in kept.iter().filter(|(entry, _)| entry.scope == scope) {
            links.push(link::make(scope, entry.epoch, epoch, older.expose(), secret.expose())?);
            latest = latest.max(entry.from.saturating_add(1));
            scopes.push((*entry).clone());
        }
        let recipient = Recipient::derive(KEM_X25519.into(), secret.expose())?;
        scopes.push(EpochEntry { scope: String::from(scope), epoch, kem: KEM_X25519, pk: recipient.public().to_vec(), from: at.max(latest) });
    }
    // A head lists 1024 epoch entries at most (rule 55): refused here, before the person is asked for a signature.
    if scopes.len() > link::MAX_LINKS {
        return Err(Code::InvalidObject);
    }
    Ok((scopes, links, at))
}

/// Makes a rotation head after the chain's last (rule 340, steps 1 to 6), but for the old identity's signature and a `biometric`
/// signer's statement, which [`Pending::finish`] takes: a new ARK from `random`, the device's entry `own` (its keys from its key store)
/// listed afresh under a new `id`, one new epoch of every scope kept and a link from each old epoch kept, the new ARK's wrap, and `pop`.
///
/// # Errors
/// [`Code::KeyMismatch`] for an ARK that isn't the chain's current identity's, or typed words that don't give the committed key;
/// [`Code::HomeMismatch`] while the last head names another device as the home; [`Code::UnknownKey`] for a `biometric` signer the chain
/// doesn't trust; [`Code::StatementMissing`] for words that are no authority on this chain, or a rotation that would leave words opening
/// nothing; rule 90's codes for typed words that don't open the wrap; [`Code::InvalidObject`] for an entry, a time or an epoch out of range,
/// a web entry, or a head that would list more than 1024 epoch entries; [`Code::Internal`] for a plan that drops `talk-box` or an epoch of
/// it, which no device does (rule 371).
pub fn begin(old: &Root, chain: &Chain, own: &Value, plan: &Plan<'_>, random: &mut dyn Random) -> Result<Pending> {
    begin_on(old, chain, own, plan, None, random)
}

/// [`begin`] on an account that has a line (rules 340 and 357): `line` is the account's whole line as the backend serves it, which is
/// checked against the chain first (rule 358). The rotation then makes its handoff in the same act, signed by the same trusted signer as
/// its rotate statement, and the card of the `peers` rotation epoch: [`Pending::hold`] gives no head before the handoff is signed. After
/// a `head_conflict`, or when the line's tip moved, the device drops what this made and begins again on the new chain and line.
///
/// # Errors
/// As [`begin`]; as [`line::verify_own_line`] for `line`, a tip that doesn't state the chain's last head among them
/// ([`Code::LineMismatch`]); [`Code::UnknownKey`] for a rotation whose trusted signer isn't in the tip's set; [`Code::LineBroken`] for a
/// rotation that would take the account's floor below the tip's.
pub fn begin_on_line<L: AsRef<[u8]>>(old: &Root, chain: &Chain, own: &Value, plan: &Plan<'_>, line: &[L], random: &mut dyn Random) -> Result<Pending> {
    begin_on(old, chain, own, plan, Some(line::tip_of(chain, line)?), random)
}

/// Refuses a plan that drops `talk-box` or an epoch of it (rule 371): the backend's counts say nothing of what is sealed to the name, so a
/// caller that goes by them would drop an epoch the person's talk records still need. [`turned`] alone drops one, as step 4 drops any entry.
fn keeps_talk_box(plan: &Plan<'_>) -> Result<()> {
    let drops = plan.drop_scopes.contains(&TALK_BOX) || plan.drop_epochs.iter().any(|dropped| dropped.scope == TALK_BOX);
    if drops { Err(Code::Internal) } else { Ok(()) }
}

fn begin_on(old: &Root, chain: &Chain, own: &Value, plan: &Plan<'_>, tip: Option<Statement>, random: &mut dyn Random) -> Result<Pending> {
    keeps_talk_box(plan)?;
    if old.identity()?.public()? != *chain.identity() {
        return Err(Code::KeyMismatch);
    }
    let own = Device::from_value(own)?;
    invalid(own.web.is_none())?;
    // It rotates from the home, or with no home, so a rotation never strands a Sylo on a computer it removed.
    if chain.home().is_some_and(|home| home != own.id) {
        return Err(Code::HomeMismatch);
    }
    let biometric = match plan.authority {
        Authority::Biometric => {
            let key = joining_key(&own)?.filter(|key| chain.trusted().keys().iter().any(|member| member.kid == key.kid)).ok_or(Code::UnknownKey)?;
            Some(key.kid)
        }
        Authority::Words => None,
    };
    let words = words_key(chain, plan, random)?;
    // The words sign a rotation only when their key is committed: a first commitment needs a trusted `biometric` key (rule 330).
    if biometric.is_none() && words.as_ref().is_none_or(|words| words.commits) {
        return Err(Code::StatementMissing);
    }
    // The handoff is signed by the trusted signer that signs the rotate statement, which the line's tip must already hold in its set.
    let line = match tip {
        Some(tip) => {
            let seed = match (&biometric, &words) {
                (None, Some(words)) => Some(recovery_signing(words.entropy.expose())?),
                _ => None,
            };
            let signer = match (&biometric, &seed) {
                (Some(kid), _) => *kid,
                (None, Some(seed)) => recovery_kid(&seed.public()?)?,
                (None, None) => return Err(Code::Internal),
            };
            if !tip.stated.set.contains(&signer) {
                return Err(Code::UnknownKey);
            }
            Some(OnLine { tip, words: seed })
        }
        None => None,
    };
    let mut root = Root::generate(random)?;
    // The new ARK is held as the old one was: by the same instance, for the same account (rule 367).
    root.set_binding(old.binding().copied());
    let mut id = [0u8; 16];
    random.fill(&mut id)?;
    if chain.ever_listed_device(&id) {
        return Err(Code::Internal);
    }
    let kept = Device { id, ..own };
    let (scopes, links, at) = turned(old, &root, chain, plan)?;
    // A handoff's floor is the `peers` rotation epoch, 0 when the head lists no `peers`, and never below the tip's (rule 356): refused
    // here, before the person is asked for a signature.
    if let Some(on) = &line {
        let floor = scopes.iter().rev().find(|entry| entry.scope == PEERS_SCOPE).map_or(0, |entry| entry.epoch);
        if floor < on.tip.stated.floor {
            return Err(Code::LineBroken);
        }
    }
    let last = chain.last();
    let mut ext = Map::new();
    if let Some(vault) = &last.vault {
        ext.insert("vault", vault.clone())?;
    }
    if last.home.is_some() {
        ext.insert(crate::home::HOME_EXTENSION, Value::Map(Map::new().with("device", Value::bytes(&id))?))?;
    }
    // The server goes into the members before the digest the statements and the proof of possession sign (rules 332 and 367).
    if let Some(server) = chain.server() {
        ext.insert(crate::server::SERVER_EXTENSION, Value::bytes(server))?;
    }
    if !links.is_empty() {
        ext.insert(link::LINKS, Value::Array(links.iter().map(EpochLink::to_value).collect::<Result<Vec<_>>>()?))?;
    }
    let mut signers: Vec<[u8; HASH_LEN]> = biometric.into_iter().collect();
    let mut wrap = None;
    if let Some(words) = &words {
        let public = words.seed.public()?;
        signers.push(recovery_kid(&public)?);
        if words.commits {
            ext.insert(RECOVERY, Value::bytes(&public))?;
        }
        wrap = Some(root.wrap_for(chain.account(), words.entropy.expose(), random)?);
    }
    ext.insert(SIGNERS, Value::Array(signers.iter().map(|kid| Value::bytes(kid)).collect()))?;
    let seq = chain.seq()?.checked_add(1).ok_or(Code::InvalidObject)?;
    let mut members = Map::new()
        .with("seq", Value::Int(i64::from(seq)))?
        .with("account", Value::bytes(chain.account()))?
        .with("prev", Value::bytes(&chain.head()?))?
        .with("at", time(at)?)?
        .with("devices", Value::Array(Vec::from([kept.to_value()?])))?
        .with("scopes", Value::Array(scopes.iter().map(EpochEntry::to_value).collect::<Result<Vec<_>>>()?))?;
    if let Some(wrap) = &wrap {
        members.insert("wrap", Value::bytes(&hash::object_id(wrap)?))?;
    }
    let identity = root.identity()?;
    let public = identity.public()?;
    let unsigned = ext.clone().with(ROTATE_EXTENSION, Value::Map(Map::new().with("identity", Value::bytes(&public))?))?;
    let body = members.clone().with("v", Value::Int(1))?.with("type", Value::text(ObjectType::Bundle.name()))?.with("ext", Value::Map(unsigned))?;
    let digest = head_digest(&body)?;
    let rotate = Rotate { identity: public, pop: identity.sign(&pop_message(&digest)?)? };
    let recovery = match &words {
        Some(words) => Some(sign_object_of(ObjectType::Rotate, &statement_members(&digest, plan.now)?, SigningKey::Ed25519(&words.seed), random)?),
        None => None,
    };
    Ok(Pending { root, id, members, ext, rotate, digest, at: plan.now, biometric, recovery, wrap, words: words.and_then(|w| w.words), line, talk: plan.talk })
}

/// A rotation whose head is made (rule 340, step 6), held back while its handoff waits for the `biometric` key's second signature
/// (rule 357): no head before its statement. Dropping it wipes the new ARK, and nothing changed.
pub struct Held {
    rotated: Rotated,
    // The act that holds the head, and the key id of the `biometric` key that signed the rotate statement: the same signer signs the handoff.
    awaiting: Option<(line::Act, [u8; HASH_LEN])>,
}

impl fmt::Debug for Held {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        // Never its ARK, its words or the head it holds back.
        f.debug_struct("Held").field("awaiting", &self.awaiting.is_some()).finish_non_exhaustive()
    }
}

impl Held {
    /// The members of the handoff the device's `biometric` key signs, but `v`, `type` and `key`, when the rotation waits for it; `None`
    /// for a rotation on no line, or one whose handoff the words signed already.
    pub fn handoff_members(&self) -> Option<&Map> {
        self.awaiting.as_ref().map(|(act, _)| act.members())
    }

    /// Gives the rotation: with `handoff`, the statement the `biometric` key signed, when it waited for one.
    ///
    /// # Errors
    /// [`Code::StatementMissing`] for a rotation that waits for its handoff and is given none; [`Code::Internal`] for a handoff given
    /// where none is awaited; rule 48's codes for the handoff; [`Code::UnknownKey`] for one signed by another key than the rotate
    /// statement's; then as [`line::Act::finish`].
    pub fn finish(self, handoff: Option<&[u8]>) -> Result<Rotated> {
        match (self.awaiting, handoff) {
            (None, None) => Ok(self.rotated),
            (Some((act, signer)), Some(statement)) => {
                // The same trusted signer that signs the rotate statement signs the handoff (rule 357).
                if Statement::decode(statement)?.key.kid()? != signer {
                    return Err(Code::UnknownKey);
                }
                let made = act.finish(statement)?;
                Ok(Rotated { head: made.head, handoff: Some(made.statement), ..self.rotated })
            }
            (Some(_), None) => Err(Code::StatementMissing),
            (None, Some(_)) => Err(Code::Internal),
        }
    }
}

impl Pending {
    /// The head digest, which the rotate statements sign (rule 332).
    pub const fn digest(&self) -> &[u8; HASH_LEN] {
        &self.digest
    }

    /// The members of the rotate statement the device's `biometric` key signs, when it is the rotation's authority; `None` for a rotation
    /// the words sign.
    ///
    /// # Errors
    /// As [`statement_members`].
    pub fn statement_members(&self) -> Result<Option<Map>> {
        self.biometric.map(|_| statement_members(&self.digest, self.at)).transpose()
    }

    /// Finishes the rotation head: the `biometric` key's rotate statement put first when it is the authority, the head signed by the
    /// identity key of `old`, the ARK the rotation replaces, and checked to extend the chain as every verifier checks it (rule 337). On
    /// an account that has a line it gives the handoff the words signed, and the new card, with the head.
    ///
    /// # Errors
    /// As [`Pending::hold`]; [`Code::StatementMissing`] for a rotation on a line whose authority is a `biometric` key, whose handoff
    /// waits for that key's second signature: [`Pending::hold`] and [`Held::finish`] make that one.
    pub fn finish(self, old: &Root, chain: &Chain, statement: Option<&[u8]>, random: &mut dyn Random) -> Result<Rotated> {
        self.hold(old, chain, statement, random)?.finish(None)
    }

    /// Makes the rotation head as [`Pending::finish`] does, and holds it back while its handoff waits for a signature (rule 357). On
    /// an account that has a line, the head's id is now known, so the handoff names it: the words sign it here when they are the
    /// rotation's authority; a `biometric` authority signs [`Held::handoff_members`] next, and [`Held::finish`] gives the head only
    /// with that statement. The new identity signs the card of the `peers` rotation epoch.
    ///
    /// # Errors
    /// [`Code::Internal`] for a statement missing or given where the words alone sign; the codes rules 48 and 65 refuse the head with;
    /// [`Code::LineMismatch`] or [`Code::LineBroken`] for a handoff the line's tip can't be followed by.
    pub fn hold(self, old: &Root, chain: &Chain, statement: Option<&[u8]>, random: &mut dyn Random) -> Result<Held> {
        if self.biometric.is_some() != statement.is_some() {
            return Err(Code::Internal);
        }
        let mut trust: Vec<Value> = statement.into_iter().map(Value::bytes).collect();
        trust.extend(self.recovery.iter().map(|statement| Value::bytes(statement)));
        let rotate = Map::new().with("identity", Value::bytes(&self.rotate.identity))?.with("pop", Value::bytes(&self.rotate.pop))?;
        let ext = self.ext.clone().with(ROTATE_EXTENSION, Value::Map(rotate))?.with(TRUST, Value::Array(trust))?;
        let head = old.sign_head(&self.members.clone().with("ext", Value::Map(ext))?, random)?;
        let mut after = chain.clone();
        after.extend(&head)?;
        let Self { root, id, wrap, words, line, at, biometric, .. } = self;
        // Chats hold up no rotation (rule 383): if their keys can't be made, the device makes them after it, as for an account's first.
        let talk = if self.talk { Waiting::make(&root, &after, at, random).ok() } else { None };
        let Some(on) = line else {
            return Ok(Held { rotated: Rotated { head, handoff: None, card: None, root, talk, id, wrap, words }, awaiting: None });
        };
        // The card of the `peers` rotation epoch, checked as every holder of the chain checks one before anyone gets its bytes.
        let card = match after.rotation_epoch(PEERS_SCOPE) {
            Some(epoch) => {
                let card = peers::make_card(&root, after.account(), epoch, KEM_X25519.into(), at, random)?;
                peers::verify_own_card(&after, &card)?;
                Some(card)
            }
            None => None,
        };
        let act = line::Act::stating(&after, head, on.tip, at)?;
        match (on.words, biometric) {
            (Some(seed), _) => {
                let made = act.sign(SigningKey::Ed25519(&seed), random)?;
                Ok(Held { rotated: Rotated { head: made.head, handoff: Some(made.statement), card, root, talk, id, wrap, words }, awaiting: None })
            }
            // The head stays inside the act until the `biometric` key has signed the handoff.
            (None, Some(signer)) => {
                Ok(Held { rotated: Rotated { head: Vec::new(), handoff: None, card, root, talk, id, wrap, words }, awaiting: Some((act, signer)) })
            }
            (None, None) => Err(Code::Internal),
        }
    }
}
