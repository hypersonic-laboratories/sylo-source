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
        let mut fewer = words.chars();
        fewer.next_back().ok_or(Code::TooLarge)?;
        words = fewer.as_str();
    }
}

/// The front of a message's words an alert may have.
fn first_words(words: &str) -> &str {
    let bytes = words.char_indices().map(|(at, c)| at.saturating_add(c.len_utf8()));
    let end = bytes.take(WORDS_CHARS).take_while(|end| *end <= WORDS_BYTES).last().unwrap_or(0);
    words.get(..end).unwrap_or_default()
}

/// The alert with exactly `words`, or nothing when no pad brings it to its size. Each try seals under secrets of its own.
fn with_words(keys: &Keys, alert: &Alert<'_>, words: &str, random: &mut dyn Random) -> Result<Option<Vec<u8>>> {
    let mut secret = Secret::<32>::zeroed();
    random.fill(secret.expose_mut())?;
    let recipient = Recipient::derive(KEM_X25519.into(), secret.expose())?;
    let says = Map::new().with("words", Value::text(words))?.with("card", Value::bytes(alert.card))?;
    let says = Zeroizing::new(cbor::encode(&Value::Map(says))?);
    let body = envelope::seal(KEM_X25519.into(), recipient.public(), &body_context()?, &says, Some(recipient.auth_key()), random)?;
    let sender = keys.holder();
    let said = Map::new()
        .with("chat", Value::text(alert.chat))?
        .with("to", Value::bytes(&alert.to.account))?
        .with("from", Value::bytes(&sender.account))?
        .with("card", Value::Map(sender.number.write(Map::new())?))?
        .with("id", Value::bytes(&alert.id))?
        .with("at", time_value(alert.at)?)?
        .with("body", Value::bytes(&hash::sha256(&body)))?;
    let statement = sign_object_of(ObjectType::ChatAlert, &said, SigningKey::Ed25519(&keys.signing()?), random)?;
    let inside = Zeroizing::new(Value::Map(Map::new().with("k", Value::bytes(secret.expose()))?.with("s", Value::Bytes(statement))?));
    let inside = Zeroizing::new(cbor::encode(&inside)?);
    let part = envelope::seal(KEM_X25519.into(), &alert.to.public.apk, &part_context()?, &inside, None, random)?;
    whole(part, body)
}

/// The two envelopes with the zero bytes that bring them to an alert's size: nothing for two that are too long, or that leave a length the
/// pad's own head steps over.
fn whole(part: Vec<u8>, body: Vec<u8>) -> Result<Option<Vec<u8>>> {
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
