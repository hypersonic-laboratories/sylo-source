//! Peers (crypto objects spec, rules 344 to 355): the keys another person seals to. The scope `peers` gives each of its epochs a recipient,
//! which other accounts seal to, and a peer signing key, which the person's own Sylo signs with. A peer card publishes an epoch's two
//! public keys under the account's identity key. A peer item is one object from one account to another: signed with the sender's peer
//! signing key, then sealed, unauthenticated, to the receiver's card. A contact pin is what a full device signs once it has checked another
//! account's line ([`crate::line`]) and card, and the one thing that says, for this account, which keys a contact has.
//!
//! Everything a verifier compares here is public: ids, key ids, public keys and the members of signed objects. The secrets are a `peers`
//! epoch's scope secret and the signing key from it, which live in [`crate::secret::Secret`]s and are wiped when dropped, and an opened item's body.

use alloc::string::String;
use alloc::vec::Vec;
use core::fmt;

use zeroize::Zeroizing;

use crate::cbor::{Map, Value};
use crate::chain::Chain;
use crate::check::{
    MAX_U32, PEERS_SCOPE, array_of, bytes_of, check_ext, int_of, invalid, is_bytes, is_bytes_in, is_int, is_name, is_time, members, text_of, time_value,
    u32_of, u64_of,
};
use crate::ed25519::{self, Seed};
use crate::envelope::{self, Authentication, Header};
use crate::error::{Code, Result};
use crate::es256;
use crate::hash::{self, HASH_LEN, KeyAlg, Tag, key_id};
use crate::kem::{self, KEM_X25519, Recipient};
use crate::line::{Statement, Step};
use crate::make::sign_object_of;
use crate::object::{self, ObjectType, Role};
use crate::random::Random;
use crate::root::Root;
use crate::sign::SigningKey;

/// The longest a peer item may be (rule 351), so that a sealed item is at most 65536 bytes.
pub const ITEM_LIMIT: usize = 61_424;
/// The longest an item's `body` may be (rule 351).
pub const BODY_LIMIT: usize = 60_000;
/// The longest an item lasts after its `at` (rule 351): 7 days.
pub const ITEM_LIFETIME: u64 = 604_800_000;
/// How long after a receiver first verified a sender's newer card an item under the card before it is still taken, measured to when the
/// item was stored (rule 354): 15 minutes.
pub const GRACE: u64 = 900_000;
/// The most line statements one check of a contact takes beside statement 0 (rule 350): what the backend serves in one answer.
pub const MAX_SERVED: usize = 256;
/// The `use` of a peer item's envelope (rule 352).
pub const ITEM_USE: &str = "peer-item";

/// The peer signing key of a `peers` epoch (rule 345): the Ed25519 key whose seed is `HKDF(s, T("sylo/v1/peer-sign"))`, with `s` the
/// epoch's scope secret.
///
/// # Errors
/// [`Code::Internal`] if `secret` isn't 32 bytes.
pub fn peer_signing(secret: &[u8]) -> Result<Seed> {
    if secret.len() != kem::SECRET_LEN {
        return Err(Code::Internal);
    }
    Ok(Seed::from_secret(hash::hkdf(secret, &hash::tagged(Tag::PeerSign, &[])?)?))
}

/// The key id of a peer signing key (rules 12 and 345).
///
/// # Errors
/// [`Code::Internal`] only if the encoder fails.
pub fn peer_signing_kid(public: &[u8; ed25519::KEY_LEN]) -> Result<[u8; HASH_LEN]> {
    key_id(KeyAlg::Named("ed25519"), public)
}

/// Rule 346's members of a peer card's body.
pub(crate) fn check_card(body: &Map) -> Result<()> {
    members(body, &["v", "type", "account", "epoch", "kem", "pk", "spk", "at"], &["ext"])?;
    invalid(is_bytes(body.get("account"), HASH_LEN) && is_int(body.get("epoch"), 1, MAX_U32) && is_int(body.get("kem"), 1, 65_535))?;
    let x25519 = is_int(body.get("kem"), KEM_X25519.into(), KEM_X25519.into());
    invalid(is_bytes_in(body.get("pk"), 1, 2048) && (!x25519 || is_bytes(body.get("pk"), kem::PUBLIC_LEN)))?;
    invalid(is_bytes(body.get("spk"), ed25519::KEY_LEN) && is_time(body.get("at")))?;
    check_ext(body)
}

/// Rule 351's members of a peer item's body: `to` never `from`, and an `exp` after `at` by at most 7 days.
pub(crate) fn check_item(body: &Map) -> Result<()> {
    members(body, &["v", "type", "from", "to", "id", "kind", "at", "exp", "epoch", "body"], &["ext"])?;
    invalid(is_bytes(body.get("from"), HASH_LEN) && is_bytes(body.get("to"), HASH_LEN) && is_bytes(body.get("id"), 16))?;
    invalid(bytes_of(body, "from")? != bytes_of(body, "to")?)?;
    invalid(is_name(body.get("kind")) && is_time(body.get("at")) && is_time(body.get("exp")) && is_int(body.get("epoch"), 1, MAX_U32))?;
    let (at, exp) = (u64_of(body, "at")?, u64_of(body, "exp")?);
    invalid(exp > at && exp.checked_sub(at).is_some_and(|lasts| lasts <= ITEM_LIFETIME))?;
    invalid(is_bytes_in(body.get("body"), 0, BODY_LIMIT))?;
    check_ext(body)
}

/// Rule 349's members of a contact pin's body: `contact` never `account`, number 0 with `line` its `first`, and an `epoch` at or above a
/// `floor` that isn't 0.
pub(crate) fn check_pin(body: &Map) -> Result<()> {
    members(body, &["v", "type", "account", "own", "contact", "first", "n", "line", "rotations", "identity", "floor", "epoch", "by", "at"], &["ext"])?;
    invalid(["account", "contact", "first", "line", "identity", "by"].iter().all(|name| is_bytes(body.get(name), HASH_LEN)))?;
    invalid(["own", "n", "rotations", "floor"].iter().all(|name| is_int(body.get(name), 0, MAX_U32)))?;
    invalid(is_int(body.get("epoch"), 1, MAX_U32) && is_time(body.get("at")))?;
    invalid(bytes_of(body, "account")? != bytes_of(body, "contact")?)?;
    invalid(int_of(body, "n")? != 0 || bytes_of(body, "line")? == bytes_of(body, "first")?)?;
    invalid(int_of(body, "epoch")? >= int_of(body, "floor")?)?;
    check_ext(body)
}

/// A decoded peer card (rule 346).
#[derive(Clone, PartialEq, Eq)]
pub struct Card {
    /// The account id.
    pub account: [u8; HASH_LEN],
    /// The `peers` epoch the card is for.
    pub epoch: u32,
    /// That epoch entry's KEM.
    pub kem: u16,
    /// That epoch entry's public key: what another account seals to.
    pub pk: Vec<u8>,
    /// The epoch's peer signing public key.
    pub spk: [u8; ed25519::KEY_LEN],
    /// When the device made it, by its clock.
    pub at: u64,
    message: Vec<u8>,
    signature: [u8; 64],
}

impl fmt::Debug for Card {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Card").field("account", &self.account).field("epoch", &self.epoch).finish_non_exhaustive()
    }
}

impl Card {
    /// Decodes a peer card as rule 48 says. It checks no signature.
    ///
    /// # Errors
    /// The codes rule 48 refuses it with.
    pub fn decode(card: &[u8]) -> Result<Self> {
        let decoded = object::decode(ObjectType::PeerCard, card)?;
        let body = &decoded.map;
        Ok(Self {
            account: array_of(body, "account")?,
            epoch: u32_of(body, "epoch")?,
            kem: u16::try_from(int_of(body, "kem")?).map_err(|_| Code::Internal)?,
            pk: bytes_of(body, "pk")?.to_vec(),
            spk: array_of(body, "spk")?,
            at: u64_of(body, "at")?,
            message: hash::signed_input(&decoded.body)?,
            signature: *decoded.signature()?,
        })
    }

    /// The peer recipient's key id (rule 12): what an envelope sealed to this card names.
    ///
    /// # Errors
    /// [`Code::Internal`] only if the encoder fails.
    pub fn kid(&self) -> Result<[u8; HASH_LEN]> {
        key_id(KeyAlg::Kem(self.kem), &self.pk)
    }

    /// Rule 347's step 4, and rule 350's: `spk` a valid Ed25519 key, and `pk` a valid key of a KEM this version implements.
    fn check_keys(&self) -> Result<()> {
        ed25519::PublicKey::parse(&self.spk)?;
        if self.kem == KEM_X25519 && !kem::public_valid(&self.pk) {
            return Err(Code::InvalidKey);
        }
        Ok(())
    }

    fn signed_by(&self, identity: &[u8; ed25519::KEY_LEN]) -> bool {
        ed25519::verify(identity, &self.message, &self.signature)
    }
}

/// A peer card (rule 346, operation `make_peer_card`) for the `peers` epoch `epoch` of the account whose ARK `root` holds: the recipient
/// and the peer signing key its scope secret gives, signed by the identity key.
///
/// # Errors
/// [`Code::UnknownKem`] for a KEM this version doesn't implement; [`Code::InvalidObject`] for an epoch of 0 or a time past 2^53 - 1.
pub fn make_card(root: &Root, account: &[u8; HASH_LEN], epoch: u32, kem: i64, at: u64, random: &mut dyn Random) -> Result<Vec<u8>> {
    kem::check_kem(kem)?;
    let secret = root.data_key()?.scope_secret(PEERS_SCOPE, epoch)?;
    let recipient = Recipient::derive(kem, secret.expose())?;
    let members = Map::new()
        .with("account", Value::bytes(account))?
        .with("epoch", Value::Int(i64::from(epoch)))?
        .with("kem", Value::Int(kem))?
        .with("pk", Value::bytes(recipient.public()))?
        .with("spk", Value::bytes(&peer_signing(secret.expose())?.public()?))?
        .with("at", time_value(at)?)?;
    sign_object_of(ObjectType::PeerCard, &members, SigningKey::Ed25519(&root.identity()?), random)
}

/// What a card checked on its own chain tells (rule 347).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct OwnCard {
    /// The account id.
    pub account: [u8; HASH_LEN],
    /// The card's epoch.
    pub epoch: u32,
    /// The peer recipient's key id.
    pub kid: [u8; HASH_LEN],
    /// The epoch's peer signing public key.
    pub spk: [u8; ed25519::KEY_LEN],
}

/// Checks a card against its account's own chain (rule 347, operation `verify_own_card`): the backend before it stores one, the account's
/// devices, and its own Sylo before it signs with the card's epoch.
///
/// # Errors
/// Rule 48's codes for the card; then [`Code::WrongAccount`], [`Code::InvalidKey`], [`Code::OldIdentity`] or [`Code::BadSignature`],
/// [`Code::KeyMismatch`] and [`Code::RotatedEpoch`], in rule 347's order.
pub fn verify_own_card(chain: &Chain, card: &[u8]) -> Result<OwnCard> {
    let card = Card::decode(card)?;
    if card.account != *chain.account() {
        return Err(Code::WrongAccount);
    }
    card.check_keys()?;
    if !card.signed_by(chain.identity()) {
        let old = chain.replaced_identities().iter().any(|identity| card.signed_by(identity));
        return Err(if old { Code::OldIdentity } else { Code::BadSignature });
    }
    let listed = chain.epoch_entry(PEERS_SCOPE, card.epoch).is_some_and(|entry| entry.kem == card.kem && entry.pk == card.pk);
    if !listed {
        return Err(Code::KeyMismatch);
    }
    if chain.rotation_epoch(PEERS_SCOPE).is_some_and(|rotation| card.epoch < rotation) {
        return Err(Code::RotatedEpoch);
    }
    Ok(OwnCard { account: card.account, epoch: card.epoch, kid: card.kid()?, spk: card.spk })
}

/// What a contact pin holds (rule 349), but who signed it and when.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Pinned {
    /// The id of the contact's line statement number 0: which line this is.
    pub first: [u8; HASH_LEN],
    /// The number of the contact's line statement the device verified up to.
    pub n: u32,
    /// The id of that statement.
    pub line: [u8; HASH_LEN],
    /// That statement's `rotations`.
    pub rotations: u32,
    /// That statement's `identity`: the contact's current identity public key.
    pub identity: [u8; ed25519::KEY_LEN],
    /// That statement's `floor`.
    pub floor: u32,
    /// The epoch of the contact's newest card the device verified.
    pub epoch: u32,
}

/// A contact pin that passed rule 349.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct VerifiedPin {
    /// The contact's account id.
    pub contact: [u8; HASH_LEN],
    /// What it pins.
    pub pinned: Pinned,
    /// The device whose key signed it.
    pub device: [u8; 16],
    /// That key's role.
    pub role: Role,
}

/// Rule 349's steps 1 to 5 for one pin: decoded, of the chain's account, signed while the chain held as many rotation heads as it holds
/// now, by a known key of a full device its last head lists.
fn check_one_pin(chain: &Chain, pin: &[u8]) -> Result<VerifiedPin> {
    let decoded = object::decode(ObjectType::ContactPin, pin)?;
    let body = &decoded.map;
    if array_of::<HASH_LEN>(body, "account")? != *chain.account() {
        return Err(Code::WrongAccount);
    }
    // Every pin signed before a rotation of the reader's own account stops counting at that rotation, the kept device's own among them.
    if u32_of(body, "own")? != chain.rotations() {
        return Err(Code::StalePin);
    }
    let by = bytes_of(body, "by")?;
    let key = chain.known_keys().iter().find(|key| key.kid.as_slice() == by).ok_or(Code::UnknownKey)?;
    if key.is_web() {
        return Err(Code::WrongKeyRole);
    }
    if !es256::verify(&key.pk, &hash::signed_input(&decoded.body)?, decoded.signature()?) {
        return Err(Code::BadSignature);
    }
    let pinned = Pinned {
        first: array_of(body, "first")?,
        n: u32_of(body, "n")?,
        line: array_of(body, "line")?,
        rotations: u32_of(body, "rotations")?,
        identity: array_of(body, "identity")?,
        floor: u32_of(body, "floor")?,
        epoch: u32_of(body, "epoch")?,
    };
    Ok(VerifiedPin { contact: array_of(body, "contact")?, pinned, device: key.device, role: key.role })
}

/// Checks a contact pin against the account's own chain and, when the reader holds one, the pin it holds for the same contact (rule 349,
/// operation `verify_contact_pin`). A held pin counts only if it passes the chain's checks itself and names the same contact; any other is
/// left out, whatever it says.
///
/// # Errors
/// Rule 48's codes for the pin; then [`Code::WrongAccount`], [`Code::StalePin`], [`Code::UnknownKey`], [`Code::WrongKeyRole`] and
/// [`Code::BadSignature`]; then, against the held pin, [`Code::ContactMismatch`] for another statement 0, [`Code::StalePin`] for a lower
/// number or the same one with a lower epoch, and [`Code::ContactMismatch`] for another statement at the same number.
pub fn verify_contact_pin(chain: &Chain, pin: &[u8], held: Option<&[u8]>) -> Result<VerifiedPin> {
    let verified = check_one_pin(chain, pin)?;
    let held = held.and_then(|held| check_one_pin(chain, held).ok()).filter(|held| held.contact == verified.contact);
    if let Some(held) = held {
        let (new, kept) = (&verified.pinned, &held.pinned);
        if new.first != kept.first {
            return Err(Code::ContactMismatch);
        }
        if new.n < kept.n || (new.n == kept.n && new.epoch < kept.epoch) {
            return Err(Code::StalePin);
        }
        if new.n == kept.n && new.line != kept.line {
            return Err(Code::ContactMismatch);
        }
    }
    Ok(verified)
}

/// What the backend serves of a contact (rule 350): its line statement number 0, line statements in order, and its newest card.
#[derive(Debug, Clone, Copy)]
pub struct Served<'a> {
    /// The contact's line statement number 0; `None` when the backend served none.
    pub first: Option<&'a [u8]>,
    /// Line statements in order; may be empty for a reader with a pin.
    pub line: &'a [&'a [u8]],
    /// The contact's newest card, when one was served.
    pub card: Option<&'a [u8]>,
}

/// A contact's card that passed rule 350's step 5.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PersonCard {
    /// The card's epoch.
    pub epoch: u32,
    /// The peer recipient's key id.
    pub kid: [u8; HASH_LEN],
    /// The epoch's peer signing public key.
    pub spk: [u8; ed25519::KEY_LEN],
}

/// What a check of a contact gives (rule 350): where the walk of the line ended, and the card when one was given.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Person {
    /// The id of statement 0, and of the last statement its number, id, `rotations`, `identity` and `floor`. Its `epoch` is the card's, or
    /// the pin's when no card was given, or 0 with neither.
    pub pinned: Pinned,
    /// The card, when one was given and the contact isn't moved.
    pub card: Option<PersonCard>,
    /// Whether the walk stopped before a handoff it was told to leave ([`Handoffs::Left`]): the contact rotated, and only a full device
    /// of the person's takes its new identity. No card is checked then.
    pub moved: bool,
}

/// Whether a check of a contact takes the contact's new identity from a handoff (rule 350). Only a full device does: a person's Sylo,
/// and a relay, follow `set` statements and newer cards under the pinned identity and never a handoff.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Handoffs {
    /// A full device's check: a handoff a signer in the walked set signed moves the walk to the new identity.
    Followed,
    /// Anyone else's: the walk stops before the first handoff, which is still checked, and the contact is reported moved.
    Left,
}

/// Where a reader starts its walk of a contact's line (rule 350, steps 2 and 3): the statement it trusts already, and the served
/// statements after it.
fn start<'a>(first: &'a Statement, line: &'a [Statement], pin: Option<&Pinned>, first_id: Option<&[u8; HASH_LEN]>) -> Result<(&'a Statement, &'a [Statement])> {
    // A leading statement 0 is skipped unread; what is left goes on from number 1.
    let after_first = || {
        let rest = match line.split_first() {
            Some((leading, rest)) if leading.n == 0 => rest,
            _ => line,
        };
        if rest.first().is_some_and(|next| next.n != 1) { Err(Code::StaleLine) } else { Ok((first, rest)) }
    };
    let Some(pin) = pin else {
        // Not the line the reader was told of out of band (change `verify-person-first`): told before `first` is checked any further.
        if first_id.is_some_and(|first_id| first.id != *first_id) {
            return Err(Code::ContactMismatch);
        }
        first.check_first()?;
        return after_first();
    };
    // A first id told out of band that isn't the pin's: as for a pin of another line.
    if first_id.is_some_and(|first_id| pin.first != *first_id) {
        return Err(Code::ContactMismatch);
    }
    // Another statement 0: the account started its line over, or the line served is another. Told at once, whatever else is served.
    if first.id != pin.first {
        return Err(Code::ContactMismatch);
    }
    let (pinned, rest) = if pin.n == 0 {
        after_first()?
    } else {
        // The statements below the pinned number are skipped unread.
        let from = line.iter().position(|statement| statement.n >= pin.n).ok_or(Code::StaleLine)?;
        let (pinned, rest) = line.get(from..).and_then(<[Statement]>::split_first).ok_or(Code::StaleLine)?;
        if pinned.n != pin.n {
            return Err(Code::StaleLine);
        }
        (pinned, rest)
    };
    // Only another id at the pinned number is a mismatch. The pinned statement is not checked again: its id fixes it, and so what the
    // pin says of it, which a pin that says otherwise was not made from.
    let says = &pinned.stated;
    if pinned.id != pin.line || says.rotations != pin.rotations || says.identity != pin.identity || says.floor != pin.floor {
        return Err(Code::ContactMismatch);
    }
    Ok((pinned, rest))
}

/// Where a walk of a contact's line ended (rule 350, steps 1 to 4).
pub(crate) struct Walked {
    /// What the walk ends at. Its `epoch` is the pin's under the same count of rotations, 0 otherwise.
    pub(crate) pinned: Pinned,
    /// The identities the walk passed, the pin's among them, for telling a card one of them signed from any other bad card.
    pub(crate) passed: Vec<[u8; ed25519::KEY_LEN]>,
    /// Whether it stopped before a handoff it was told to leave.
    moved: bool,
}

/// Walks a contact's line as rule 350's steps 1 to 4 say, and reads no card: what [`verify_person`] and a talk card's check
/// ([`crate::talk::verify_card`]) begin with.
///
/// # Errors
/// [`verify_person`]'s, up to its card's.
pub(crate) fn walk(contact: &[u8; HASH_LEN], served: &Served<'_>, pin: Option<&Pinned>, first_id: Option<&[u8]>, handoffs: Handoffs) -> Result<Walked> {
    let first_id = first_id.map(|first_id| <&[u8; HASH_LEN]>::try_from(first_id).map_err(|_| Code::InvalidObject)).transpose()?;
    if served.line.len() > MAX_SERVED {
        return Err(Code::TooLarge);
    }
    let first = served.first.map(Statement::decode).transpose()?;
    let line = served.line.iter().map(|statement| Statement::decode(statement)).collect::<Result<Vec<_>>>()?;
    if first.iter().chain(&line).any(|statement| statement.account != *contact) {
        return Err(Code::WrongAccount);
    }
    let first = first.filter(|first| first.n == 0).ok_or(Code::StaleLine)?;
    if pin.is_some_and(|pin| pin.n == 0 && pin.line != pin.first) {
        return Err(Code::InvalidObject);
    }
    let (starting, rest) = start(&first, &line, pin, first_id)?;
    let mut last = starting;
    let mut passed: Vec<[u8; ed25519::KEY_LEN]> = pin.map(|pin| pin.identity).into_iter().collect();
    let mut moved = false;
    for statement in rest {
        statement.check_next(last)?;
        // A handoff that passes is taken only by a caller that follows handoffs: for any other the walk ends before it.
        if statement.step == Step::Rotate && handoffs == Handoffs::Left {
            moved = true;
            break;
        }
        passed.push(last.stated.identity);
        last = statement;
    }
    let says = &last.stated;
    let pinned = Pinned {
        first: first.id,
        n: last.n,
        line: last.id,
        rotations: says.rotations,
        identity: says.identity,
        floor: says.floor,
        epoch: pin.filter(|pin| pin.rotations == says.rotations).map_or(0, |pin| pin.epoch),
    };
    Ok(Walked { pinned, passed, moved })
}

/// Checks what the backend serves of a contact (rule 350, operation `verify_person`): its line from the pinned statement on, or from its
/// first statement at first sight, each statement taken only when a signer in the set of the one before it signed it, and its card under
/// the identity the walk ends at. A contact never receives a bundle head.
///
/// `first_id` (change `verify-person-first`) is the id of the contact's line statement 0 as the reader got it from somewhere no server can
/// change, an invite link or a join proof (the people spec's rules 22, 28 and 32): with it, a backend that serves another line for the
/// account gets `contact_mismatch`, so first sight is no longer trust on first use. Only a test pair's reader gives none.
///
/// # Errors
/// [`Code::InvalidObject`] for a `first_id` that isn't 32 bytes, before anything else; [`Code::TooLarge`] for more than [`MAX_SERVED`]
/// statements; rule 48's codes; [`Code::WrongAccount`];
/// [`Code::StaleLine`] for no statement 0, a `first` that isn't number 0, or a line that doesn't
/// reach or follow the starting statement; [`Code::InvalidObject`] for a pin at number 0 whose `line` isn't its `first`;
/// [`Code::ContactMismatch`] for a statement 0 that isn't `first_id`, a `first_id` that isn't the pin's, another statement 0 than the pin
/// names, another statement at the pinned number, or a pin that says of its statement what the statement doesn't; [`Code::LineBroken`], [`Code::UnknownKey`] and [`Code::BadSignature`] as rule 356 checks each
/// statement; then for the card rule 48's codes, [`Code::WrongAccount`], [`Code::InvalidKey`], [`Code::OldIdentity`] or
/// [`Code::BadSignature`], [`Code::UnknownKem`], [`Code::RotatedEpoch`] and [`Code::StaleCard`].
pub fn verify_person(contact: &[u8; HASH_LEN], served: &Served<'_>, pin: Option<&Pinned>, first_id: Option<&[u8]>, handoffs: Handoffs) -> Result<Person> {
    let Walked { mut pinned, passed, moved } = walk(contact, served, pin, first_id, handoffs)?;
    let Some(card) = served.card.filter(|_| !moved) else {
        return Ok(Person { pinned, card: None, moved });
    };
    let card = Card::decode(card)?;
    if card.account != *contact {
        return Err(Code::WrongAccount);
    }
    card.check_keys()?;
    if !card.signed_by(&pinned.identity) {
        let old = passed.iter().any(|identity| *identity != pinned.identity && card.signed_by(identity));
        return Err(if old { Code::OldIdentity } else { Code::BadSignature });
    }
    kem::check_kem(card.kem.into())?;
    if pinned.floor != 0 && card.epoch < pinned.floor {
        return Err(Code::RotatedEpoch);
    }
    // A newer card moves the pinned epoch forward under the same identity. It never moves back.
    if card.epoch < pinned.epoch {
        return Err(Code::StaleCard);
    }
    pinned.epoch = card.epoch;
    Ok(Person { pinned, card: Some(PersonCard { epoch: card.epoch, kid: card.kid()?, spk: card.spk }), moved })
}

/// What a peer item says beside its sender's epoch (rule 351). `Debug` shows who it is from and for and which item, never its kind or
/// body.
#[derive(Clone, Copy)]
pub struct Item<'a> {
    /// The sender's account id.
    pub from: &'a [u8; HASH_LEN],
    /// The receiver's account id.
    pub to: &'a [u8; HASH_LEN],
    /// 16 random bytes, new for each item.
    pub id: &'a [u8; 16],
    /// What the item is, a name.
    pub kind: &'a str,
    /// When the sender made it, by its clock.
    pub at: u64,
    /// Until when it counts: after `at`, by at most 7 days.
    pub exp: u64,
    /// 0 to 60000 bytes, as its kind says.
    pub body: &'a [u8],
}

impl fmt::Debug for Item<'_> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Item").field("from", &self.from).field("to", &self.to).field("id", &self.id).finish_non_exhaustive()
    }
}

/// The context of a peer item's envelope (rule 352): `use`, and the item's `from`, `to`, `id`, `at` and `exp`, so whoever carries the
/// envelope reads them and can change none without leaving an envelope that doesn't open.
fn item_context(from: &[u8], to: &[u8], id: &Value, at: &Value, exp: &Value) -> Result<Map> {
    Map::new()
        .with("use", Value::text(ITEM_USE))?
        .with("from", Value::bytes(from))?
        .with("to", Value::bytes(to))?
        .with("id", id.clone())?
        .with("at", at.clone())?
        .with("exp", exp.clone())
}

/// The signed item and the envelope's context for it (rule 352, steps 1 and 2), and the receiver's card: everything checked in the
/// operation's order, but nothing sealed yet.
fn signed_item(secret: &[u8], epoch: u32, item: &Item<'_>, card: &[u8], random: &mut dyn Random) -> Result<(Zeroizing<Vec<u8>>, Map, Card)> {
    let card = Card::decode(card)?;
    // A body past its limit is told last, as `too_large`: every other member is checked without it first.
    let oversize = item.body.len() > BODY_LIMIT;
    let members = |body: &[u8]| {
        Map::new()
            .with("from", Value::bytes(item.from))?
            .with("to", Value::bytes(item.to))?
            .with("id", Value::bytes(item.id))?
            .with("kind", Value::text(item.kind))?
            .with("at", time_value(item.at)?)?
            .with("exp", time_value(item.exp)?)?
            .with("epoch", Value::Int(i64::from(epoch)))?
            .with("body", Value::bytes(body))
    };
    let checked = members(if oversize { &[] } else { item.body })?;
    check_item(&checked.clone().with("v", Value::Int(1))?.with("type", Value::text(ObjectType::PeerItem.name()))?)?;
    // The card sealed to is the receiver's own: an item for one account is never sealed to another's keys.
    if card.account != *item.to {
        return Err(Code::WrongAccount);
    }
    kem::check_kem(card.kem.into())?;
    if !kem::public_valid(&card.pk) {
        return Err(Code::InvalidKey);
    }
    if oversize {
        return Err(Code::TooLarge);
    }
    let signed = Zeroizing::new(sign_object_of(ObjectType::PeerItem, &checked, SigningKey::Ed25519(&peer_signing(secret)?), random)?);
    let ctx = item_context(item.from, item.to, &Value::bytes(item.id), &time_value(item.at)?, &time_value(item.exp)?)?;
    Ok((signed, ctx, card))
}

/// An item signed and sealed (rule 352): what goes to the receiver, and what its sender keeps. `Debug` shows neither's bytes, since the
/// signed item holds the words.
pub struct SealedItem {
    /// The envelope, sealed to the receiver's card.
    pub envelope: Vec<u8>,
    /// The signed item inside it, byte for byte (rule 351), wiped when dropped. Ed25519 signs deterministically, so the same item sealed
    /// again under the same epoch is these same bytes; under another epoch it is another signed item.
    pub item: Zeroizing<Vec<u8>>,
}

impl fmt::Debug for SealedItem {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("SealedItem").finish_non_exhaustive()
    }
}

/// Signs and seals a peer item (rule 352, operation `seal_peer_item`): the item signed with the peer signing key of `secret`, the scope
/// secret of the sender's own newest card's epoch `epoch`, then sealed as an unauthenticated envelope to the receiver's `card`, which the
/// caller has checked against its pin for the receiver. Gives the envelope and the signed item inside it.
///
/// # Errors
/// Rule 48's codes for the card and the item; then [`Code::WrongAccount`] for a card that isn't the account's the item is `to`,
/// [`Code::UnknownKem`], [`Code::InvalidKey`] and [`Code::TooLarge`].
pub fn seal_item(secret: &[u8], epoch: u32, item: &Item<'_>, card: &[u8], random: &mut dyn Random) -> Result<SealedItem> {
    let (signed, ctx, card) = signed_item(secret, epoch, item, card, random)?;
    let envelope = envelope::seal(card.kem.into(), &card.pk, &ctx, &signed, None, random)?;
    Ok(SealedItem { envelope, item: signed })
}

/// [`seal_item`] with the envelope's file key and HPKE's ephemeral seed given, as the vectors give them. Tests only (rule 17).
///
/// # Errors
/// As [`seal_item`].
#[cfg(any(test, feature = "test-inputs"))]
pub fn seal_item_with(secret: &[u8], epoch: u32, item: &Item<'_>, card: &[u8], file_key: &[u8], ikm_e: &[u8], random: &mut dyn Random) -> Result<SealedItem> {
    let (signed, ctx, card) = signed_item(secret, epoch, item, card, random)?;
    let envelope = envelope::seal_with(card.kem.into(), &card.pk, &ctx, &signed, None, file_key, ikm_e)?;
    Ok(SealedItem { envelope, item: signed })
}

/// The sender's cards a receiver opens an item with (rule 353): the newest as the receiver's pin for the sender verifies it and, when it
/// holds one, the card it held just before, with when it first verified the newer one.
#[derive(Debug, Clone, Copy)]
pub struct SenderCards<'a> {
    /// The sender's newest card.
    pub newest: &'a [u8],
    /// The card held just before it, and `learned`: when the receiver first verified the newer one.
    pub earlier: Option<(&'a [u8], u64)>,
}

/// What a receiver knows as it opens an item (rule 353).
#[derive(Debug, Clone, Copy)]
pub struct Opening<'a> {
    /// The receiver's own account id.
    pub account: &'a [u8; HASH_LEN],
    /// The sender, as the carrier named it when the envelope was stored.
    pub from: &'a [u8; HASH_LEN],
    /// The sender's cards.
    pub cards: SenderCards<'a>,
    /// The sender's floor.
    pub floor: u32,
    /// When the envelope was stored.
    pub stored: u64,
    /// The receiver's clock.
    pub now: u64,
}

/// An item that opened and passed every check (rule 353). `Debug` shows who sent it and which item, never its kind or body.
pub struct OpenedItem {
    /// The sender's account id.
    pub from: [u8; HASH_LEN],
    /// The item's id.
    pub id: [u8; 16],
    /// What the item is.
    pub kind: String,
    /// When the sender made it.
    pub at: u64,
    /// Until when it counts.
    pub exp: u64,
    /// Its body, wiped when dropped.
    pub body: Zeroizing<Vec<u8>>,
    /// The signed item itself, byte for byte (rule 351), wiped when dropped: what the receiver keeps, and what [`check_peer_item`] reads.
    pub item: Zeroizing<Vec<u8>>,
}

impl fmt::Debug for OpenedItem {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("OpenedItem").field("from", &self.from).field("id", &self.id).finish_non_exhaustive()
    }
}

/// Opens and checks a peer item (rule 353, operation `open_peer_item`) with the recipient secret of the `peers` epoch the envelope's
/// header names. The sender's cards are the caller's, already verified under its pin for the sender; one of another account than `from`
/// is refused all the same, and an earlier card that isn't of a lower epoch than the newest gives no grace.
///
/// # Errors
/// Rule 48's codes for the cards, and [`Code::WrongAccount`] for one that isn't the sender's, before anything of the envelope is read;
/// then rule 48's codes for the envelope and rule 41's, no authentication
/// required, with [`Code::WrongContext`] for a context that isn't this receiver's, that sender's or a peer item's; rule 48's codes for
/// the item; then [`Code::ItemMismatch`], [`Code::RotatedEpoch`], [`Code::UnknownKey`], [`Code::StaleSenderKey`], [`Code::BadSignature`]
/// and [`Code::Expired`], in rule 353's order.
pub fn open_item(secret: &[u8], kem: i64, envelope: &[u8], opening: &Opening<'_>) -> Result<OpenedItem> {
    let cards = sender_cards(opening)?;
    let header = Header::decode(envelope)?;
    if i64::from(header.kem) != kem {
        return Err(Code::WrongRecipient);
    }
    open_item_with(&Recipient::derive(kem, secret)?, envelope, opening, &cards)
}

/// The sender's cards a receiver opens with, decoded (rule 353): the newest and, when one is held, the one before it with `learned`.
pub(crate) struct Cards {
    newest: Card,
    earlier: Option<(Card, u64)>,
}

/// Rule 353's first refusals, before anything is opened, for every way in: the cards decoded as rule 48 says, and one whose `account`
/// isn't `from` refused.
pub(crate) fn sender_cards(opening: &Opening<'_>) -> Result<Cards> {
    let newest = Card::decode(opening.cards.newest)?;
    let earlier = opening.cards.earlier.map(|(card, learned)| Card::decode(card).map(|card| (card, learned))).transpose()?;
    if newest.account != *opening.from || earlier.as_ref().is_some_and(|(card, _)| card.account != *opening.from) {
        return Err(Code::WrongAccount);
    }
    Ok(Cards { newest, earlier })
}

/// [`open_item`] with the recipient already derived, as a keyring holds it, and the cards [`sender_cards`] checked.
pub(crate) fn open_item_with(recipient: &Recipient, envelope: &[u8], opening: &Opening<'_>, cards: &Cards) -> Result<OpenedItem> {
    let Cards { newest, earlier } = cards;
    // The expected context names this receiver and the sender the carrier named; its last three members are the header's own, which the
    // payload key binds and the item inside must repeat.
    let header = Header::decode(envelope)?;
    let carried = |name: &str| header.ctx.get(name).cloned().ok_or(Code::WrongContext);
    let ctx = match (carried("id"), carried("at"), carried("exp")) {
        (Ok(id), Ok(at), Ok(exp)) => item_context(opening.from, opening.account, &id, &at, &exp)?,
        // A context without one of them is no peer item's. An empty map is no header's context, so it is refused as `wrong_context` in
        // rule 41's own order, after the recipient's checks.
        _ => Map::new(),
    };
    let opened = envelope::open_with(recipient, header.kem.into(), &ctx, Authentication::Optional, envelope)?;
    let decoded = object::decode(ObjectType::PeerItem, &opened.plaintext)?;
    let item = &decoded.map;
    let same = |name: &str| item.get(name) == ctx.get(name);
    if !["from", "to", "id", "at", "exp"].into_iter().all(same) {
        return Err(Code::ItemMismatch);
    }
    let epoch = u32_of(item, "epoch")?;
    if opening.floor != 0 && epoch < opening.floor {
        return Err(Code::RotatedEpoch);
    }
    if epoch > newest.epoch {
        return Err(Code::UnknownKey);
    }
    // One grace: the card held just before, for an item stored at most 15 minutes after the receiver first verified the newer one. It is
    // measured to when the item was stored, never to when it is opened.
    let signer = if epoch == newest.epoch {
        newest
    } else {
        let graced =
            earlier.as_ref().filter(|(card, learned)| card.epoch == epoch && card.epoch < newest.epoch && opening.stored <= learned.saturating_add(GRACE));
        &graced.ok_or(Code::StaleSenderKey)?.0
    };
    if !ed25519::verify(&signer.spk, &hash::signed_input(&decoded.body)?, decoded.signature()?) {
        return Err(Code::BadSignature);
    }
    let exp = u64_of(item, "exp")?;
    if opening.now >= exp {
        return Err(Code::Expired);
    }
    Ok(OpenedItem {
        from: array_of(item, "from")?,
        id: array_of(item, "id")?,
        kind: text_of(item, "kind")?,
        at: u64_of(item, "at")?,
        exp,
        body: Zeroizing::new(bytes_of(item, "body")?.to_vec()),
        item: opened.plaintext,
    })
}

/// What a signed item says, once its signature was checked under a card with no key (rule 359): the members its signature covers but its
/// words. `Debug` shows who sent it and which item, never its kind.
pub struct CheckedItem {
    /// The sender's account id.
    pub from: [u8; HASH_LEN],
    /// The receiver's account id.
    pub to: [u8; HASH_LEN],
    /// The item's id.
    pub id: [u8; 16],
    /// What the item is.
    pub kind: String,
    /// When the sender made it, by the sender's own word.
    pub at: u64,
    /// Until when it counts, by the sender's own word.
    pub exp: u64,
    /// The `peers` epoch whose peer signing key signed it.
    pub epoch: u32,
}

impl fmt::Debug for CheckedItem {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("CheckedItem").field("from", &self.from).field("id", &self.id).finish_non_exhaustive()
    }
}

/// Checks a signed peer item, as its receiver opened it or its sender made it, against one card, with no key (rule 359, operation
/// `check_peer_item`): the card is its `from`'s, of its `epoch`, and its signature is valid under the card's `spk`. The item is decoded
/// as a receiver decodes what it opened (rule 353, step 2), so the bytes checked here are the bytes a receiver checked.
///
/// The card is the caller's: decoded as rule 48 says, with no signature of its own checked and no place on any line. A pass says that
/// the key the card names signed these members and this body, and nothing of rule 353's: not that the item was sealed, carried, taken
/// or opened, not that it is still within its `exp`, and not that the card was the sender's newest at any moment.
///
/// # Errors
/// Rule 48's codes for the card, then for the item; then [`Code::WrongAccount`] for a card that isn't the account's the item is `from`;
/// [`Code::UnknownKey`] for an item of an epoch above the card's and [`Code::StaleSenderKey`] for one below it, as rule 353 tells an
/// epoch that isn't its one card's; then [`Code::BadSignature`].
pub fn check_peer_item(item: &[u8], card: &[u8]) -> Result<CheckedItem> {
    let card = Card::decode(card)?;
    let decoded = object::decode(ObjectType::PeerItem, item)?;
    let body = &decoded.map;
    let from: [u8; HASH_LEN] = array_of(body, "from")?;
    if card.account != from {
        return Err(Code::WrongAccount);
    }
    let epoch = u32_of(body, "epoch")?;
    if epoch > card.epoch {
        return Err(Code::UnknownKey);
    }
    if epoch < card.epoch {
        return Err(Code::StaleSenderKey);
    }
    if !ed25519::verify(&card.spk, &hash::signed_input(&decoded.body)?, decoded.signature()?) {
        return Err(Code::BadSignature);
    }
    Ok(CheckedItem {
        from,
        to: array_of(body, "to")?,
        id: array_of(body, "id")?,
        kind: text_of(body, "kind")?,
        at: u64_of(body, "at")?,
        exp: u64_of(body, "exp")?,
        epoch,
    })
}
