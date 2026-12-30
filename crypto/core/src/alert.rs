//! A chat's alert (crypto objects spec, rule 382): what a phone may show on its lock screen for a message, sealed apart from it so the phone opens
//! it with the alert secret alone. The words are sealed once to a secret made for them; each receiver gets a part with that secret and a
//! statement its sender signed for that receiver, so an alert passed on to a third person says it was made for someone else.
//!
//! An alert's header is in the clear and goes through a push service: its contexts name no account, no card's number and no chat, and every
//! alert is one size.

use alloc::string::String;
use alloc::vec::Vec;

use zeroize::Zeroizing;

use crate::cbor::{self, Map, Value};
use crate::chat::{check_signature, direct_chat, exact, is_group, is_name};
use crate::chat_message::{ID_LEN, check_card_number, named};
use crate::check::{array_of, bytes_of, check_ext, invalid, is_bytes, is_int, is_text, is_time, members, text_of, time_value, u64_of};
use crate::ed25519;
use crate::envelope::{self, Authentication};
use crate::error::{Code, Result};
use crate::group::GROUP_MOST;
use crate::hash::{self, HASH_LEN};
use crate::item_body::is_plain_text;
use crate::kem::{KEM_X25519, Recipient};
use crate::make::sign_object_of;
use crate::object::{self, ObjectType};
use crate::random::Random;
use crate::secret::Secret;
use crate::sign::SigningKey;
use crate::talk::{AlertKey, Card, Keys, Number, Unchecked};

/// The one size of an alert (rule 382).
pub const ALERT_LEN: usize = 2304;
/// How far an alert's time may be from the reader's, either way: 75 minutes.
const WINDOW: u64 = 4_500_000;
/// The most of a message's words an alert has: so many code points, and so many bytes.
const WORDS_CHARS: usize = 240;
const WORDS_BYTES: usize = 700;

/// Rule 382's members of an alert statement's body.
pub(crate) fn check_statement(body: &Map) -> Result<()> {
    members(body, &["v", "type", "chat", "to", "from", "card", "id", "at", "body"], &["ext"])?;
    invalid(is_name(body.get("chat")) && ["to", "from", "body"].iter().all(|name| is_bytes(body.get(name), HASH_LEN)))?;
    invalid(is_bytes(body.get("id"), ID_LEN) && is_time(body.get("at")))?;
    check_card_number(body.get("card"))?;
    check_ext(body)
}

/// The contexts of the two envelopes, which say what they are and nothing of whose.
fn body_context() -> Result<Map> {
    Map::new().with("use", Value::text("chat-alert"))
}

fn part_context() -> Result<Map> {
    Map::new().with("use", Value::text("chat-alert-part"))
}

/// What an alert is made of.
#[derive(Debug, Clone, Copy)]
pub struct Alert<'a> {
    /// The chat's name.
    pub chat: &'a str,
    /// The message's id.
    pub id: [u8; ID_LEN],
    /// The message's words.
    pub words: &'a str,
    /// The sender's newest talk card, which the alert carries.
    pub card: &'a [u8],
    /// The receiver's, checked by the caller.
    pub to: &'a Card,
    /// The sender's clock.
    pub at: u64,
}

/// An alert for one receiver (rule 382, operation `make_alert`), its statement signed with the talk signing key of `keys`. Words that don't fit
/// are cut, one code point after another.
///
/// # Errors
/// Rule 48's codes for the statement; [`envelope::seal`]'s; [`Code::TooLarge`] for a card that leaves room for no words.
pub(crate) fn make(keys: &Keys, alert: &Alert<'_>, random: &mut dyn Random) -> Result<Vec<u8>> {
    let mut words = first_words(alert.words);
    loop {
        if let Some(whole) = with_words(keys, alert, words, random)? {
            return Ok(whole);
        }
        words = fewer(words)?;
    }
}

/// `words` with its last code point left out; [`Code::TooLarge`] for none.
fn fewer(words: &str) -> Result<&str> {
    let mut fewer = words.chars();
    fewer.next_back().ok_or(Code::TooLarge)?;
    Ok(fewer.as_str())
}

/// The front of a message's words an alert may have.
fn first_words(words: &str) -> &str {
    let bytes = words.char_indices().map(|(at, c)| at.saturating_add(c.len_utf8()));
    let end = bytes.take(WORDS_CHARS).take_while(|end| *end <= WORDS_BYTES).last().unwrap_or(0);
    words.get(..end).unwrap_or_default()
}

/// What every receiver's part of one message shares: the chat, the message, the sender's clock, and the body's secret and hash.
struct Common<'a> {
    chat: &'a str,
    id: &'a [u8; ID_LEN],
    at: u64,
    secret: &'a Secret<32>,
    body: [u8; HASH_LEN],
}

/// The body (rule 382): `words` and the sender's card sealed to a fresh secret, and that secret.
fn seal_body(card: &[u8], words: &str, random: &mut dyn Random) -> Result<(Secret<32>, Vec<u8>)> {
    let mut secret = Secret::<32>::zeroed();
    random.fill(secret.expose_mut())?;
    let recipient = Recipient::derive(KEM_X25519.into(), secret.expose())?;
    let says = Map::new().with("words", Value::text(words))?.with("card", Value::bytes(card))?;
    let says = Zeroizing::new(cbor::encode(&Value::Map(says))?);
    let body = envelope::seal(KEM_X25519.into(), recipient.public(), &body_context()?, &says, Some(recipient.auth_key()), random)?;
    Ok((secret, body))
}

/// One receiver's part (rule 382): the body's secret and a statement signed for `to`, sealed to their `apk`.
fn seal_part(keys: &Keys, common: &Common<'_>, to: &Card, random: &mut dyn Random) -> Result<Vec<u8>> {
    let sender = keys.holder();
    let said = Map::new()
        .with("chat", Value::text(common.chat))?
        .with("to", Value::bytes(&to.account))?
        .with("from", Value::bytes(&sender.account))?
        .with("card", Value::Map(sender.number.write(Map::new())?))?
        .with("id", Value::bytes(common.id))?
        .with("at", time_value(common.at)?)?
        .with("body", Value::bytes(&common.body))?;
    let statement = sign_object_of(ObjectType::ChatAlert, &said, SigningKey::Ed25519(&keys.signing()?), random)?;
    let inside = Zeroizing::new(Value::Map(Map::new().with("k", Value::bytes(common.secret.expose()))?.with("s", Value::Bytes(statement))?));
    let inside = Zeroizing::new(cbor::encode(&inside)?);
    envelope::seal(KEM_X25519.into(), &to.public.apk, &part_context()?, &inside, None, random)
}

/// The alert with exactly `words`, or nothing when no pad brings it to its size. Each try seals under secrets of its own.
fn with_words(keys: &Keys, alert: &Alert<'_>, words: &str, random: &mut dyn Random) -> Result<Option<Vec<u8>>> {
    let (secret, body) = seal_body(alert.card, words, random)?;
    let common = Common { chat: alert.chat, id: &alert.id, at: alert.at, secret: &secret, body: hash::sha256(&body) };
    let part = seal_part(keys, &common, alert.to, random)?;
    whole(part, body)
}

/// What a group's alert is made of (rule 388): as an [`Alert`], with every receiver's card.
#[derive(Debug, Clone, Copy)]
pub struct GroupAlert<'a> {
    /// The group's name in the chat sense.
    pub chat: &'a str,
    /// The message's id.
    pub id: [u8; ID_LEN],
    /// The message's words.
    pub words: &'a str,
    /// The sender's newest talk card, which the body carries.
    pub card: &'a [u8],
    /// Each receiver's, checked by the caller: every member a message's set is for but the sender, each once.
    pub to: &'a [Card],
    /// The sender's clock.
    pub at: u64,
}

/// A group's alert as a send carries it (the chats spec, rule 50): the body once, and each receiver's part, in the order of
/// [`GroupAlert::to`]. The chat's object makes each receiver's alert of their part and the body.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GroupAlerts {
    /// The body's envelope.
    pub body: Vec<u8>,
    /// Each receiver's account and part.
    pub parts: Vec<([u8; HASH_LEN], Vec<u8>)>,
}

/// A group's alert (rule 388, operation `make_group_alert`): the body once, and a part for each receiver, each of which makes an alert of rule
/// 382's size with that body. Words that don't fit with every part are cut, one code point after another, and each try draws its own secrets:
/// the body first, then the parts in the order of `to`.
///
/// # Errors
/// [`Code::WrongChat`] for a chat that isn't a group's; [`Code::TooLarge`] for more receivers than a group has others; [`Code::WrongAccount`] for
/// the sender among them; [`Code::InvalidObject`] for someone there twice; then as [`make`].
pub(crate) fn make_group(keys: &Keys, alert: &GroupAlert<'_>, random: &mut dyn Random) -> Result<GroupAlerts> {
    if !is_group(Some(&Value::text(alert.chat))) {
        return Err(Code::WrongChat);
    }
    if alert.to.len() >= GROUP_MOST {
        return Err(Code::TooLarge);
    }
    let sender = keys.holder().account;
    if alert.to.iter().any(|to| to.account == sender) {
        return Err(Code::WrongAccount);
    }
    let mut seen = alert.to.iter().map(|to| to.account).collect::<Vec<_>>();
    seen.sort_unstable();
    seen.dedup();
    invalid(seen.len() == alert.to.len())?;
    let mut words = first_words(alert.words);
    loop {
        if let Some(made) = group_with_words(keys, alert, words, random)? {
            return Ok(made);
        }
        words = fewer(words)?;
    }
}

/// The body with exactly `words` and every part, or nothing when some part makes no alert of its size with it.
fn group_with_words(keys: &Keys, alert: &GroupAlert<'_>, words: &str, random: &mut dyn Random) -> Result<Option<GroupAlerts>> {
    let (secret, body) = seal_body(alert.card, words, random)?;
    let common = Common { chat: alert.chat, id: &alert.id, at: alert.at, secret: &secret, body: hash::sha256(&body) };
    let mut parts = Vec::with_capacity(alert.to.len());
    for to in alert.to {
        parts.push((to.account, seal_part(keys, &common, to, random)?));
    }
    // The body itself is shorter than an alert, with parts or none.
    if body.len() >= ALERT_LEN {
        return Ok(None);
    }
    for (_, part) in &parts {
        if whole(part.clone(), body.clone())?.is_none() {
            return Ok(None);
        }
    }
    Ok(Some(GroupAlerts { body, parts }))
}

/// The two envelopes with the zero bytes that bring them to an alert's size: nothing for two that are too long, or that leave a length the
/// pad's own head steps over.
pub(crate) fn whole(part: Vec<u8>, body: Vec<u8>) -> Result<Option<Vec<u8>>> {
    let bare = Map::new().with("v", Value::Int(1))?.with("part", Value::Bytes(part))?.with("body", Value::Bytes(body))?;
    let of = |pad: usize| cbor::encode(&Value::Map(bare.clone().with("pad", Value::Bytes(alloc::vec![0; pad]))?));
    let Some(room) = ALERT_LEN.checked_sub(of(0)?.len()) else {
        return Ok(None);
    };
    // The pad's head grows by a byte at 24 bytes and by another at 256.
    for pad in room.saturating_sub(2)..=room {
        let whole = of(pad)?;
        if whole.len() == ALERT_LEN {
            return Ok(Some(whole));
        }
    }
    Ok(None)
}

/// Someone a phone draws alerts from: what its person's own device stored of a contact.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Known {
    /// The account id.
    pub account: [u8; HASH_LEN],
    /// Its identity public key.
    pub identity: [u8; ed25519::KEY_LEN],
    /// The number of its newest card that the person's device checked itself, by rule 376 or 381: never one an alert brought.
    pub number: Number,
}

/// A group a phone draws alerts from (rule 388): its name and its members, as the phone last checked them in the group's log.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct KnownGroup {
    /// The group's name in the chat sense: `g.` and 22 characters.
    pub chat: String,
    /// Its members: each account, and for one who isn't among the phone's people, their identity and card number from the group's log.
    pub members: Vec<GroupMember>,
}

/// A member of a group a phone draws alerts from.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct GroupMember {
    /// The account.
    pub account: [u8; HASH_LEN],
    /// For one who isn't among the phone's people: what the group's log gave of them.
    pub known: Option<Known>,
}

/// What an alert that passed says.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Said {
    /// The message's first words.
    pub words: String,
    /// The sender. Their name is the reader's own to give.
    pub from: [u8; HASH_LEN],
    /// The chat.
    pub chat: String,
    /// The message's id.
    pub id: [u8; ID_LEN],
    /// When it was written, by the sender's clock.
    pub at: u64,
}

/// A map inside an alert, which is no object of rule 48's: whatever is wrong with its form is `invalid_object`.
fn inside(data: &[u8], names: &[&str]) -> Result<Map> {
    let value = cbor::decode(data, data.len()).map_err(|_| Code::InvalidObject)?;
    exact(Some(&value), names).cloned()
}

/// Opens an alert (rule 382, operation `open_alert`) for the account whose alert secret `key` is. `people` are those the reader knows, and
/// `now` its clock.
///
/// # Errors
/// [`Code::InvalidObject`] for an alert, a part or a body not of rule 382's form; rule 41's codes for the part and rule 48's for its statement;
/// [`Code::WrongAccount`] for one made for someone else; [`Code::UnknownKey`] for a sender who isn't among `people`; [`Code::WrongContext`] for
/// another body than the statement names; rule 41's codes for the body and rule 48's for its card; [`Code::WrongAccount`] for a card of someone
/// else; [`Code::BadSignature`] for one the identity kept didn't sign; [`Code::StaleCard`] for one older than the number kept;
/// [`Code::UnknownKey`] and [`Code::BadSignature`] for a statement not signed under that card; [`Code::WrongChat`] for a chat that isn't the two
/// people's; [`Code::StaleItem`] for a time more than 75 minutes from `now`.
pub fn open(key: &AlertKey, alert: &[u8], people: &[Known], groups: &[KnownGroup], now: u64) -> Result<Said> {
    invalid(alert.len() == ALERT_LEN)?;
    let whole = inside(alert, &["v", "part", "body", "pad"])?;
    let bytes = |name: &str| whole.get(name).and_then(Value::as_bytes).ok_or(Code::InvalidObject);
    let (part, body) = (bytes("part")?, bytes("body")?);
    invalid(is_int(whole.get("v"), 1, 1) && bytes("pad")?.iter().all(|byte| *byte == 0))?;

    let part = envelope::open_with(&key.recipient()?, KEM_X25519.into(), &part_context()?, Authentication::Optional, part)?;
    let part = Zeroizing::new(inside(&part.plaintext, &["k", "s"])?);
    invalid(is_bytes(part.get("k"), 32))?;
    let secret = Secret::<32>::copy_from(bytes_of(&part, "k")?)?;
    let statement = part.get("s").and_then(Value::as_bytes).ok_or(Code::InvalidObject)?;
    let statement = object::decode(ObjectType::ChatAlert, statement)?;
    let said = &statement.map;
    if array_of(said, "to")? != key.holder().account {
        return Err(Code::WrongAccount);
    }
    let sender = named(said)?;
    // A group's member who isn't among the people is checked by what the group's log gave of them (rule 388).
    let group = groups.iter().find(|group| said.get("chat").and_then(Value::as_text) == Some(group.chat.as_str()));
    let member = |account: &[u8; HASH_LEN]| group.and_then(|group| group.members.iter().find(|member| member.account == *account));
    let known = people.iter().find(|known| known.account == sender.account).or_else(|| member(&sender.account).and_then(|member| member.known.as_ref()));
    let known = known.ok_or(Code::UnknownKey)?;
    if array_of(said, "body")? != hash::sha256(body) {
        return Err(Code::WrongContext);
    }

    let body = envelope::open(secret.expose(), KEM_X25519.into(), &body_context()?, Authentication::Required, body)?;
    let body = inside(&body.plaintext, &["words", "card"])?;
    let words = body.get("words").and_then(Value::as_text).ok_or(Code::InvalidObject)?;
    invalid(is_text(body.get("words"), 0, WORDS_CHARS) && words.len() <= WORDS_BYTES && is_plain_text(words))?;
    let card = Unchecked::decode(body.get("card").and_then(Value::as_bytes).ok_or(Code::InvalidObject)?)?;
    if card.card.account != sender.account {
        return Err(Code::WrongAccount);
    }
    if !card.is_signed_by(&known.identity) {
        return Err(Code::BadSignature);
    }
    if card.card.number < known.number {
        return Err(Code::StaleCard);
    }
    if sender.number != card.card.number {
        return Err(Code::UnknownKey);
    }
    check_signature(&statement, &card.card)?;
    let chat = text_of(said, "chat")?;
    let theirs = if is_group(said.get("chat")) {
        member(&key.holder().account).is_some() && member(&sender.account).is_some()
    } else {
        direct_chat(&key.holder().account, &sender.account).as_ref() == Ok(&chat)
    };
    if !theirs {
        return Err(Code::WrongChat);
    }
    let at = u64_of(said, "at")?;
    if at.abs_diff(now) > WINDOW {
        return Err(Code::StaleItem);
    }
    Ok(Said { words: String::from(words), from: sender.account, chat, id: array_of(said, "id")?, at })
}
