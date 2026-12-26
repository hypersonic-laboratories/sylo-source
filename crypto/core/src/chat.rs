//! The objects of a chat between people (crypto objects spec, rules 377 and 378): a chat's name and its running hash, and the key set, which
//! hands the secret of one epoch of the chat to each of its people. A person's device signs a chat's objects with the signing key of its
//! person's talk card ([`crate::talk`]), and names that card in each, so whoever holds the card checks them.
//!
//! What a verifier compares here is public. A chat secret lives in a [`Secret`] and is wiped when dropped.

use alloc::string::String;
use alloc::vec::Vec;

use crate::b64u;
use crate::cbor::{MAX_INT, Map, Value};
use crate::check::{
    MAX_U32, array_of, check_ext, invalid, is_bytes, is_bytes_in, is_int, is_time, members, strictly_increasing, text_of, time_value, u32_of, u64_of,
};
use crate::ed25519;
use crate::envelope::{self, Authentication};
use crate::error::{Code, Result};
use crate::hash::{self, HASH_LEN, Tag};
use crate::kem::KEM_X25519;
use crate::make::sign_object_of;
use crate::object::{self, Decoded, ObjectType};
use crate::random::Random;
use crate::secret::Secret;
use crate::sign::SigningKey;
use crate::talk::{Card, Holder, Keys, Unchecked, is_number};

/// The longest a key set may be (rule 49).
pub const SET_LIMIT: usize = 16_384;
/// The longest a message may be, as sealed (rules 49 and 379).
pub const MESSAGE_LIMIT: usize = 20_480;
/// The longest a key set's box may be (rule 378).
pub const BOX_LIMIT: usize = 1024;
/// The length of a chat secret.
pub const SECRET_LEN: usize = 32;
/// The context `use` of a key set's box (rule 378).
const KEY_USE: &str = "chat-key";
/// What a direct chat's name begins with, and a group's (rule 377).
const DIRECT: &str = "d.";
const GROUP: &str = "g.";

/// The name of the chat of the accounts `a` and `b` (rule 377, operation `direct_chat`), the same whichever is given first.
///
/// # Errors
/// [`Code::WrongAccount`] for one account twice.
pub fn direct_chat(a: &[u8; HASH_LEN], b: &[u8; HASH_LEN]) -> Result<String> {
    if a == b {
        return Err(Code::WrongAccount);
    }
    let id = hash::sha256(&hash::tagged(Tag::DirectChat, &[Value::bytes(a.min(b)), Value::bytes(a.max(b))])?);
    let mut name = String::from(DIRECT);
    name.push_str(&b64u::encode(&id));
    Ok(name)
}

/// Whether the two accounts `a` and `b` make the direct chat `chat`. Of a group's name, which no accounts make, it says nothing.
pub(crate) fn is_theirs(chat: &str, a: &[u8; HASH_LEN], b: &[u8; HASH_LEN]) -> bool {
    !chat.starts_with(DIRECT) || direct_chat(a, b).is_ok_and(|name| name == chat)
}

/// The running hash of `chat` after its message number `seq` (rule 377, operation `chat_run`): `before` is the running hash after the message
/// before it, zero bytes for the first, and `envelope` the SHA-256 of the message's envelope.
///
/// # Errors
/// [`Code::InvalidObject`] for a `seq` past 2^53 - 1.
pub fn run_after(chat: &str, before: &[u8; HASH_LEN], seq: u64, envelope: &[u8; HASH_LEN]) -> Result<[u8; HASH_LEN]> {
    let items = [Value::text(chat), Value::bytes(before), time_value(seq)?, Value::bytes(envelope)];
    Ok(hash::sha256(&hash::tagged(Tag::ChatRun, &items)?))
}

/// A chat's name (rule 377): a direct chat's, or a group's with its id of 16 bytes (people spec, rule 30).
pub(crate) fn is_name(chat: Option<&Value>) -> bool {
    let Some(chat) = chat.and_then(Value::as_text) else {
        return false;
    };
    match (chat.strip_prefix(DIRECT), chat.strip_prefix(GROUP)) {
        (Some(id), _) => b64u::decode_exact::<HASH_LEN>(id).is_some(),
        (_, Some(id)) => b64u::decode_exact::<16>(id).is_some(),
        _ => false,
    }
}

/// An entry of a chat's log as another object names it (rules 378 and 379): the newest one its device had.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct LogPlace {
    /// The entry's number, from 1.
    pub n: u32,
    /// Its id (rule 11).
    pub id: [u8; HASH_LEN],
}

impl LogPlace {
    pub(crate) fn of(map: &Map) -> Result<Self> {
        Ok(Self { n: u32_of(map, "n")?, id: array_of(map, "id")? })
    }

    pub(crate) fn to_value(self) -> Result<Value> {
        Ok(Value::Map(Map::new().with("n", Value::Int(i64::from(self.n)))?.with("id", Value::bytes(&self.id))?))
    }
}

/// A message's number and the running hash after it, as another object names them (rules 379 and 381): 0 and zero bytes for no message.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RunPlace {
    /// The message's number.
    pub seq: u64,
    /// The running hash after it.
    pub run: [u8; HASH_LEN],
}

impl RunPlace {
    /// Reads one [`check_run_place`] passed.
    pub(crate) fn of(value: Option<&Value>) -> Result<Self> {
        let map = value.and_then(Value::as_map).ok_or(Code::Internal)?;
        Ok(Self { seq: u64_of(map, "seq")?, run: array_of(map, "run")? })
    }

    pub(crate) fn to_value(self) -> Result<Value> {
        Ok(Value::Map(Map::new().with("seq", time_value(self.seq)?)?.with("run", Value::bytes(&self.run))?))
    }
}

pub(crate) fn check_run_place(value: Option<&Value>) -> Result<()> {
    let place = exact(value, &["seq", "run"])?;
    invalid(is_int(place.get("seq"), 0, MAX_INT) && is_bytes(place.get("run"), HASH_LEN))?;
    invalid(!is_int(place.get("seq"), 0, 0) || place.get("run") == Some(&Value::bytes(&[0; HASH_LEN])))
}

/// A map inside a chat's object that holds exactly the members `names`.
pub(crate) fn exact<'a>(value: Option<&'a Value>, names: &[&str]) -> Result<&'a Map> {
    let map = value.and_then(Value::as_map).ok_or(Code::InvalidObject)?;
    members(map, names, &[])?;
    Ok(map)
}

pub(crate) fn check_log_place(value: Option<&Value>) -> Result<()> {
    let place = exact(value, &["n", "id"])?;
    invalid(is_int(place.get("n"), 1, MAX_U32) && is_bytes(place.get("id"), HASH_LEN))
}

/// Rule 378's members of a key set's body.
pub(crate) fn check_set(body: &Map) -> Result<()> {
    members(body, &["v", "type", "chat", "epoch", "by", "check", "to", "log", "at"], &["ext"])?;
    invalid(is_name(body.get("chat")) && is_int(body.get("epoch"), 1, MAX_U32) && is_bytes(body.get("check"), HASH_LEN) && is_time(body.get("at")))?;
    let by = exact(body.get("by"), &["account", "rotations", "n"])?;
    invalid(is_bytes(by.get("account"), HASH_LEN) && is_number(by))?;
    let to = body.get("to").and_then(Value::as_array).filter(|to| !to.is_empty()).ok_or(Code::InvalidObject)?;
    let mut accounts = Vec::with_capacity(to.len());
    for entry in to {
        let entry = exact(Some(entry), &["account", "rotations", "n", "box"])?;
        invalid(is_bytes(entry.get("account"), HASH_LEN) && is_number(entry) && is_bytes_in(entry.get("box"), 1, BOX_LIMIT))?;
        accounts.push(array_of::<HASH_LEN>(entry, "account")?);
    }
    invalid(strictly_increasing(&accounts))?;
    // A direct chat's set is to its two accounts, which its name says.
    let chat = text_of(body, "chat")?;
    invalid(!chat.starts_with(DIRECT) || matches!(accounts.as_slice(), [a, b] if is_theirs(&chat, a, b)))?;
    check_log_place(body.get("log"))?;
    check_ext(body)
}

/// A chat and one of its epochs.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Epoch<'a> {
    /// The chat's name.
    pub chat: &'a str,
    /// The epoch, from 1.
    pub epoch: u32,
}

impl Epoch<'_> {
    /// Whether a decoded object says it is of this chat and epoch.
    pub(crate) fn is_of(self, body: &Map) -> bool {
        body.get("chat").and_then(Value::as_text) == Some(self.chat) && body.get("epoch").and_then(Value::as_int) == Some(i64::from(self.epoch))
    }

    /// What a key set's `check` says of `secret` (rule 378), so nobody gives two people two secrets unseen.
    fn check(self, secret: &[u8]) -> Result<[u8; HASH_LEN]> {
        let items = [Value::text(self.chat), Value::Int(i64::from(self.epoch)), Value::bytes(secret)];
        Ok(hash::sha256(&hash::tagged(Tag::ChatKeyCheck, &items)?))
    }

    /// The context of a key set's box for the card of `holder` (rule 378).
    fn box_context(self, holder: &Holder) -> Result<Map> {
        let place = Map::new().with("use", Value::text(KEY_USE))?.with("chat", Value::text(self.chat))?.with("epoch", Value::Int(i64::from(self.epoch)))?;
        holder.write(place)
    }
}

/// What a key set says beside its secret and its maker (rule 378).
#[derive(Debug, Clone, Copy)]
pub struct SetOf<'a> {
    /// The chat and the epoch its secret is for.
    pub of: Epoch<'a>,
    /// The newest talk card of each person of the chat, its maker's too, each checked by the caller, in any order.
    pub cards: &'a [Card],
    /// The newest log entry the set takes in.
    pub log: LogPlace,
    /// The maker's clock.
    pub at: u64,
}

/// A chat's key set (rule 378, operation `make_key_set`): `secret` sealed to each card, signed with the talk signing key of `keys`.
///
/// # Errors
/// [`Code::WrongAccount`] for a direct chat's set that isn't to its two accounts; then [`envelope::seal`]'s codes, and rule 48's for the set.
pub(crate) fn make_set(keys: &Keys, secret: &Secret<SECRET_LEN>, set: &SetOf<'_>, random: &mut dyn Random) -> Result<Vec<u8>> {
    let mut cards: Vec<&Card> = set.cards.iter().collect();
    cards.sort_by_key(|card| card.account);
    if set.of.chat.starts_with(DIRECT) && !matches!(cards.as_slice(), [a, b] if is_theirs(set.of.chat, &a.account, &b.account)) {
        return Err(Code::WrongAccount);
    }
    let mut to = Vec::with_capacity(cards.len());
    for card in cards {
        let holder = card.holder();
        // No authentication: only the receiver could check it, and the set's signature says who made the box.
        let sealed = envelope::seal(KEM_X25519.into(), &card.public.pk, &set.of.box_context(&holder)?, secret.expose(), None, random)?;
        to.push(Value::Map(holder.write(Map::new())?.with("box", Value::Bytes(sealed))?));
    }
    let members = Map::new()
        .with("chat", Value::text(set.of.chat))?
        .with("epoch", Value::Int(i64::from(set.of.epoch)))?
        .with("by", Value::Map(keys.holder().write(Map::new())?))?
        .with("check", Value::bytes(&set.of.check(secret.expose())?))?
        .with("to", Value::Array(to))?
        .with("log", set.log.to_value()?)?
        .with("at", time_value(set.at)?)?;
    sign_object_of(ObjectType::ChatKeys, &members, SigningKey::Ed25519(&keys.signing()?), random)
}

/// Refuses an object the talk signing key `card` vouches for didn't sign.
pub(crate) fn check_signature(decoded: &Decoded, card: &Card) -> Result<()> {
    if ed25519::verify(&card.public.spk, &hash::signed_input(&decoded.body)?, decoded.signature()?) { Ok(()) } else { Err(Code::BadSignature) }
}

/// A decoded key set of `of`, whose signature the card it names vouches for: what a reader checks before it opens its box.
fn signed_set(of: Epoch<'_>, set: &[u8], card: &[u8]) -> Result<Decoded> {
    let decoded = object::decode(ObjectType::ChatKeys, set)?;
    if !of.is_of(&decoded.map) {
        return Err(Code::WrongChat);
    }
    let card = Unchecked::decode(card)?.card;
    if Holder::of(decoded.map.get("by").and_then(Value::as_map).ok_or(Code::Internal)?)? != card.holder() {
        return Err(Code::UnknownKey);
    }
    check_signature(&decoded, &card)?;
    Ok(decoded)
}

/// Checks a key set of `of` as whoever carries it does, with no key (rule 378): its form and its signature under `card`, the talk card it names
/// as its maker's. It gives the set's members but `v` and `type`; what is in its boxes only their receivers can check.
///
/// # Errors
/// Rule 48's codes for the set and the card; [`Code::WrongChat`] for another chat's or epoch's; [`Code::UnknownKey`] for a set that names another
/// card than `card`; [`Code::BadSignature`].
pub fn check_key_set(of: Epoch<'_>, set: &[u8], card: &[u8]) -> Result<Map> {
    Ok(signed_set(of, set, card)?.map.without(&["v", "type"]))
}

/// Opens the chat secret a key set hands to the talk keys `keys` (rule 378, operation `open_key_set`). `card` is the talk card of the set's
/// maker, checked by the caller: from the chat's log (rule 381).
///
/// # Errors
/// Rule 48's codes for the set; [`Code::WrongChat`] for another chat's or epoch's; [`Code::UnknownKey`] for one that names another card than
/// `card`; [`Code::BadSignature`]; [`Code::WrongRecipient`] for one with nothing for the card of `keys`; rule 41's codes for the box; and
/// [`Code::KeyMismatch`] for a secret that isn't the one the set's `check` is of.
pub(crate) fn open_set(keys: &Keys, of: Epoch<'_>, set: &[u8], card: &[u8]) -> Result<Secret<SECRET_LEN>> {
    let decoded = signed_set(of, set, card)?;
    let mine = keys.holder();
    let to = decoded.map.get("to").and_then(Value::as_array).ok_or(Code::Internal)?;
    let entry = to.iter().filter_map(Value::as_map).find(|entry| Holder::of(entry).is_ok_and(|holder| holder == mine)).ok_or(Code::WrongRecipient)?;
    let sealed = entry.get("box").and_then(Value::as_bytes).ok_or(Code::Internal)?;
    let opened = envelope::open_with(&keys.recipient()?, KEM_X25519.into(), &of.box_context(&mine)?, Authentication::Optional, sealed)?;
    let secret = Secret::copy_from(&opened.plaintext).map_err(|_| Code::KeyMismatch)?;
    if of.check(secret.expose())? != array_of::<HASH_LEN>(&decoded.map, "check")? {
        return Err(Code::KeyMismatch);
    }
    Ok(secret)
}
