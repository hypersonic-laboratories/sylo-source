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
use crate::group::Names;
use crate::hash::{self, HASH_LEN, Tag};
use crate::kem::KEM_X25519;
use crate::make::sign_object_of;
use crate::object::{self, Decoded, ObjectType};
use crate::random::Random;
use crate::secret::Secret;
use crate::sign::SigningKey;
use crate::talk::{Card, Holder, Keys, Unchecked, is_number};

/// The longest a direct chat's key set may be (rule 49).
pub const SET_LIMIT: usize = 16_384;
/// The longest a group's key set may be (rule 386).
pub const GROUP_SET_LIMIT: usize = 196_608;
/// The most `out` and `missed` a group's set may have (rule 386).
pub const MISSED_MOST: usize = 128;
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

/// A group's name (rule 377): `g.` and the b64u of 16 bytes.
pub(crate) fn is_group(chat: Option<&Value>) -> bool {
    chat.and_then(Value::as_text).and_then(|chat| chat.strip_prefix(GROUP)).is_some_and(|id| b64u::decode_exact::<16>(id).is_some())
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
    members(body, &["v", "type", "chat", "epoch", "by", "check", "to", "log", "at"], &["out", "missed", "name", "ext"])?;
    invalid(is_name(body.get("chat")) && is_int(body.get("epoch"), 1, MAX_U32) && is_bytes(body.get("check"), HASH_LEN) && is_time(body.get("at")))?;
    let by = exact(body.get("by"), &["account", "rotations", "n"])?;
    invalid(is_bytes(by.get("account"), HASH_LEN) && is_number(by))?;
    let to = body.get("to").and_then(Value::as_array).filter(|to| !to.is_empty()).ok_or(Code::InvalidObject)?;
    // A group's set is to its members, of whom there are at most 20 (rule 386).
    invalid(!is_group(body.get("chat")) || to.len() <= crate::group::GROUP_MOST)?;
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
    if is_group(body.get("chat")) {
        check_group_set(body, &accounts)?;
    } else {
        invalid(["out", "missed", "name"].iter().all(|name| !body.contains(name)))?;
    }
    check_ext(body)
}

/// Rule 386's members of a group's set: `out` and `missed`, optional, and `name`. Whether they name the right people and epochs is the log's to
/// say, which the chat's object and every device hold them to (the chats spec, rule 45).
fn check_group_set(body: &Map, to: &[[u8; HASH_LEN]]) -> Result<()> {
    let list = |name: &str| -> Result<&[Value]> {
        match body.get(name) {
            None => Ok(&[]),
            Some(value) => value.as_array().filter(|list| (1..=MISSED_MOST).contains(&list.len())).ok_or(Code::InvalidObject),
        }
    };
    let mut out = Vec::new();
    for left in list("out")? {
        let left = exact(Some(left), &["account", "n", "id"])?;
        invalid(is_bytes(left.get("account"), HASH_LEN) && is_int(left.get("n"), 0, MAX_U32) && is_bytes(left.get("id"), HASH_LEN))?;
        out.push(array_of::<HASH_LEN>(left, "account")?);
    }
    // Someone left out has no box: in `out` and `to` both, they would be in and out at once.
    invalid(strictly_increasing(&out) && out.iter().all(|left| !to.contains(left)))?;
    let epoch = u32_of(body, "epoch")?;
    let mut missed = Vec::new();
    for one in list("missed")? {
        let one = exact(Some(one), &["account", "epoch", "box"])?;
        invalid(is_bytes(one.get("account"), HASH_LEN) && is_int(one.get("epoch"), 1, MAX_U32) && is_bytes_in(one.get("box"), 1, BOX_LIMIT))?;
        let account = array_of::<HASH_LEN>(one, "account")?;
        // An earlier epoch's secret, sealed to the card `to` has for that account.
        invalid(u32_of(one, "epoch")? < epoch && to.contains(&account))?;
        missed.push((account, u32_of(one, "epoch")?));
    }
    invalid(strictly_increasing(&missed))?;
    invalid(body.get("name").and_then(Value::as_bytes).is_some_and(|name| !name.is_empty()))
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
    /// What a group's set has beside (rule 386); nothing for a direct chat's.
    pub group: Option<GroupParts<'a>>,
}

/// A member a group's set leaves out, and the line statement of theirs on which it does (rule 386).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Left {
    /// The member.
    pub account: [u8; HASH_LEN],
    /// The statement's number.
    pub n: u32,
    /// Its id.
    pub id: [u8; HASH_LEN],
}

/// An earlier epoch's secret a group's set hands someone who missed it (rule 386).
#[derive(Debug, Clone, Copy)]
pub struct Missed<'a> {
    /// The one it is for, whose card in the set's `to` it is sealed to.
    pub account: [u8; HASH_LEN],
    /// The epoch.
    pub epoch: u32,
    /// Its secret.
    pub secret: &'a Secret<SECRET_LEN>,
}

/// What a group's set has beside a direct chat's (rule 386).
#[derive(Debug, Clone, Copy)]
pub struct GroupParts<'a> {
    /// Those it leaves out.
    pub out: &'a [Left],
    /// The earlier secrets it hands on.
    pub missed: &'a [Missed<'a>],
    /// The group's name and its members' own, sealed under the set's secret.
    pub names: &'a Names,
}

impl GroupParts<'_> {
    /// The members a group's set has beside `to`, with `secret` the set's own.
    fn write(&self, map: Map, of: Epoch<'_>, cards: &[&Card], secret: &Secret<SECRET_LEN>, random: &mut dyn Random) -> Result<Map> {
        let mut out = self.out.to_vec();
        out.sort_by_key(|left| left.account);
        let out = out.iter().map(|left| {
            let map = Map::new().with("account", Value::bytes(&left.account))?.with("n", Value::Int(i64::from(left.n)))?;
            Ok(Value::Map(map.with("id", Value::bytes(&left.id))?))
        });
        let out: Vec<Value> = out.collect::<Result<_>>()?;
        let mut missed = self.missed.to_vec();
        missed.sort_by_key(|one| (one.account, one.epoch));
        let mut boxes = Vec::with_capacity(missed.len());
        for one in missed {
            let card = cards.iter().find(|card| card.account == one.account).ok_or(Code::InvalidObject)?;
            let earlier = Epoch { chat: of.chat, epoch: one.epoch };
            let holder = card.holder();
            let sealed = envelope::seal(KEM_X25519.into(), &card.public.pk, &earlier.box_context(&holder)?, one.secret.expose(), None, random)?;
            let map = Map::new().with("account", Value::bytes(&one.account))?.with("epoch", Value::Int(i64::from(one.epoch)))?;
            boxes.push(Value::Map(map.with("box", Value::Bytes(sealed))?));
        }
        // Names only of those the set is sealed to (rule 387).
        invalid(self.names.people.iter().all(|person| cards.iter().any(|card| card.account == person.account)))?;
        let names = crate::group::seal_set_names(secret.expose(), of.chat, of.epoch, self.names, random)?;
        let map = if out.is_empty() { map } else { map.with("out", Value::Array(out))? };
        let map = if boxes.is_empty() { map } else { map.with("missed", Value::Array(boxes))? };
        map.with("name", Value::Bytes(names))
    }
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
    // A group's set has its names; a direct chat's has none of a group's members.
    if set.group.is_some() != set.of.chat.starts_with(GROUP) {
        return Err(Code::InvalidObject);
    }
    let members = Map::new()
        .with("chat", Value::text(set.of.chat))?
        .with("epoch", Value::Int(i64::from(set.of.epoch)))?
        .with("by", Value::Map(keys.holder().write(Map::new())?))?
        .with("check", Value::bytes(&set.of.check(secret.expose())?))?
        .with("to", Value::Array(to))?
        .with("log", set.log.to_value()?)?
        .with("at", time_value(set.at)?)?;
    let members = match &set.group {
        Some(group) => group.write(members, set.of, &set.cards.iter().collect::<Vec<_>>(), secret, random)?,
        None => members,
    };
    sign_object_of(ObjectType::ChatKeys, &members, SigningKey::Ed25519(&keys.signing()?), random)
}

/// Refuses an object the talk signing key `card` vouches for didn't sign.
pub(crate) fn check_signature(decoded: &Decoded, card: &Card) -> Result<()> {
    if ed25519::verify(&card.public.spk, &hash::signed_input(&decoded.body)?, decoded.signature()?) { Ok(()) } else { Err(Code::BadSignature) }
}

/// A decoded key set of `of`, whose signature the card it names vouches for: what a reader checks before it opens its box.
fn signed_set(of: Epoch<'_>, set: &[u8], card: &[u8]) -> Result<Decoded> {
    // A group's set has a limit of its own (rule 386): the chat asked for says which.
    let limit = if of.chat.starts_with(GROUP) { GROUP_SET_LIMIT } else { SET_LIMIT };
    let decoded = object::decode_within(ObjectType::ChatKeys, set, limit)?;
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

/// A group's set's sealed names and the accounts of its `to`, once the set is checked as [`check_key_set`] checks it (rule 387): what a reader
/// opens the names with.
///
/// # Errors
/// [`check_key_set`]'s codes; [`Code::InvalidObject`] for a set with no names, a direct chat's.
pub fn set_names(of: Epoch<'_>, set: &[u8], card: &[u8]) -> Result<(Vec<u8>, Vec<[u8; HASH_LEN]>)> {
    let decoded = signed_set(of, set, card)?;
    let name = decoded.map.get("name").and_then(Value::as_bytes).ok_or(Code::InvalidObject)?.to_vec();
    let to = decoded.map.get("to").and_then(Value::as_array).ok_or(Code::Internal)?;
    let accounts = to.iter().filter_map(Value::as_map).map(|entry| array_of::<HASH_LEN>(entry, "account")).collect::<Result<Vec<_>>>()?;
    Ok((name, accounts))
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
pub(crate) fn open_set(keys: &Keys, of: Epoch<'_>, set: &[u8], card: &[u8], checks: &[(u32, [u8; HASH_LEN])]) -> Result<OpenedSet> {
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
    // What a group's set hands on to the reader: each held to the `check` of its own epoch's set, which the reader was given beside it.
    let mut missed = Vec::new();
    for one in decoded.map.get("missed").and_then(Value::as_array).unwrap_or_default().iter().filter_map(Value::as_map) {
        if array_of::<HASH_LEN>(one, "account")? != mine.account {
            continue;
        }
        let earlier = Epoch { chat: of.chat, epoch: u32_of(one, "epoch")? };
        let sealed = one.get("box").and_then(Value::as_bytes).ok_or(Code::Internal)?;
        let opened = envelope::open_with(&keys.recipient()?, KEM_X25519.into(), &earlier.box_context(&mine)?, Authentication::Optional, sealed)?;
        let secret = Secret::copy_from(&opened.plaintext).map_err(|_| Code::KeyMismatch)?;
        let check = checks.iter().find(|(epoch, _)| *epoch == earlier.epoch).map(|(_, check)| *check);
        if check != Some(earlier.check(secret.expose())?) {
            return Err(Code::KeyMismatch);
        }
        missed.push((earlier.epoch, secret));
    }
    Ok(OpenedSet { secret, missed })
}

/// What a key set handed the reader: its own epoch's secret, and in a group's set the earlier ones it missed (rule 386).
pub struct OpenedSet {
    /// The set's own epoch's secret.
    pub secret: Secret<SECRET_LEN>,
    /// Earlier epochs' secrets, each with its epoch.
    pub missed: Vec<(u32, Secret<SECRET_LEN>)>,
}

impl core::fmt::Debug for OpenedSet {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.debug_struct("OpenedSet").field("missed", &self.missed.len()).finish_non_exhaustive()
    }
}
