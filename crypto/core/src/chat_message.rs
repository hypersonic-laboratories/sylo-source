//! A chat's messages (crypto objects spec, rules 379 and 380): a message signed by its sender's talk key and sealed to the chat's secret, the
//! check of a signed one for a report, and the removal, with which a sender takes one back.
//!
//! The seal keeps a message from whoever isn't in the chat; the signature says which of its people wrote it, since every one of them holds the
//! secret it is sealed to.

use alloc::vec::Vec;

use zeroize::Zeroizing;

use crate::cbor::{self, MAX_INT, Map, Value};
use crate::chat::{Epoch, LogPlace, MESSAGE_LIMIT, RunPlace, check_log_place, check_run_place, check_signature, exact, is_name};
use crate::check::{MAX_U32, array_of, bytes_of, check_ext, invalid, is_bytes, is_bytes_in, is_int, is_text, is_time, members, text_of, time_value, u32_of};
use crate::ed25519;
use crate::envelope::{self, Authentication};
use crate::error::{Code, Result};
use crate::hash::{self, HASH_LEN};
use crate::item_body::is_item_text;
use crate::kem::{KEM_X25519, Recipient};
use crate::make::sign_object_of;
use crate::object::{self, Decoded, ObjectType};
use crate::random::Random;
use crate::secret::Secret;
use crate::sign::SigningKey;
use crate::talk::{Card, Holder, Keys, Number, Unchecked, is_number};

/// The length of a message's id.
pub const ID_LEN: usize = 16;
/// The most code points a message's words may have (rule 379).
const WORDS_LIMIT: usize = 4000;
/// The context `use` of a sealed message (rule 379).
const MESSAGE_USE: &str = "chat-message";
/// A message's payload is padded to a multiple of this, so its length tells little of its words' (rule 379).
const PAD_TO: usize = 256;
/// The most zero bytes a payload needs: one 24 bytes short of a multiple can't end there, since 24 bytes have a head of 2, and ends at the next.
const PAD_MOST: usize = 278;

pub(crate) fn check_card_number(value: Option<&Value>) -> Result<()> {
    invalid(is_number(exact(value, &["rotations", "n"])?))
}

/// Rule 379's members of a message's body.
pub(crate) fn check_message(body: &Map) -> Result<()> {
    members(body, &["v", "type", "chat", "epoch", "from", "card", "id", "count", "prev", "words", "seen", "log", "at"], &["reply", "mentions", "ext"])?;
    invalid(is_name(body.get("chat")) && is_int(body.get("epoch"), 1, MAX_U32) && is_bytes(body.get("from"), HASH_LEN) && is_time(body.get("at")))?;
    check_card_number(body.get("card"))?;
    invalid(is_bytes(body.get("id"), ID_LEN) && (!body.contains("reply") || is_bytes(body.get("reply"), ID_LEN)))?;
    invalid(is_int(body.get("count"), 1, MAX_INT) && is_bytes(body.get("prev"), HASH_LEN))?;
    invalid(!is_int(body.get("count"), 1, 1) || body.get("prev") == Some(&Value::bytes(&[0; HASH_LEN])))?;
    invalid(is_text(body.get("words"), 1, WORDS_LIMIT) && body.get("words").and_then(Value::as_text).is_some_and(is_item_text))?;
    check_run_place(body.get("seen"))?;
    check_log_place(body.get("log"))?;
    crate::group::check_mentions(body)?;
    check_ext(body)
}

/// Rule 380's members of a removal's body.
pub(crate) fn check_removal(body: &Map) -> Result<()> {
    members(body, &["v", "type", "chat", "from", "card", "id", "at"], &["ext"])?;
    invalid(is_name(body.get("chat")) && is_bytes(body.get("from"), HASH_LEN) && is_bytes(body.get("id"), ID_LEN) && is_time(body.get("at")))?;
    check_card_number(body.get("card"))?;
    check_ext(body)
}

/// The card a message, a removal or an alert statement names: its sender's account and the card's number.
pub(crate) fn named(body: &Map) -> Result<Holder> {
    let number = Number::of(body.get("card").and_then(Value::as_map).ok_or(Code::Internal)?)?;
    Ok(Holder { account: array_of(body, "from")?, number })
}

/// What a decoded object says: its members but the two that say what it is.
fn said(decoded: &Decoded) -> Map {
    decoded.map.without(&["v", "type"])
}

/// `members` with `from` and `card`, which every object a person's talk key signs under its card's number has.
fn signed_members(keys: &Keys, members: &Map) -> Result<Map> {
    let holder = keys.holder();
    members.without(&["from", "card"]).with("from", Value::bytes(&holder.account))?.with("card", Value::Map(holder.number.write(Map::new())?))
}

/// Where a message belongs, which its envelope's context says and its signed body says again (rule 379).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Place<'a> {
    /// The chat and the epoch the message is sealed under.
    pub of: Epoch<'a>,
    /// Its sender's account id.
    pub from: [u8; HASH_LEN],
    /// Its id.
    pub id: [u8; ID_LEN],
}

impl Place<'_> {
    fn context(&self) -> Result<Map> {
        Map::new()
            .with("use", Value::text(MESSAGE_USE))?
            .with("chat", Value::text(self.of.chat))?
            .with("epoch", Value::Int(i64::from(self.of.epoch)))?
            .with("from", Value::bytes(&self.from))?
            .with("id", Value::bytes(&self.id))
    }

    fn is_of(&self, body: &Map) -> bool {
        self.of.is_of(body) && body.get("from") == Some(&Value::bytes(&self.from)) && body.get("id") == Some(&Value::bytes(&self.id))
    }
}

/// The payload of a sealed message (rule 379): the signed message and the fewest zero bytes that make the whole a multiple of 256.
pub(crate) fn padded(message: &[u8]) -> Result<Zeroizing<Vec<u8>>> {
    let payload = |pad: usize| cbor::encode(&Value::Map(Map::new().with("m", Value::bytes(message))?.with("pad", Value::Bytes(alloc::vec![0; pad]))?));
    let unpadded = Zeroizing::new(payload(0)?).len();
    // `pad` has a head of 1 byte, which `unpadded` counts, of 2 from 24 bytes and of 3 from 256.
    let length = |pad: usize| unpadded.checked_add(pad)?.checked_add(usize::from(pad >= 24))?.checked_add(usize::from(pad >= 256));
    let pad = (0..=PAD_MOST).find(|pad| length(*pad).is_some_and(|length| length.is_multiple_of(PAD_TO))).ok_or(Code::Internal)?;
    payload(pad).map(Zeroizing::new)
}

/// A sealed message, and the SHA-256 of its envelope, which the chat's running hash and the sender's next message take (rules 377 and 379).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Sealed {
    /// The envelope.
    pub envelope: Vec<u8>,
    /// Its SHA-256.
    pub hash: [u8; HASH_LEN],
}

/// A message a device writes: rule 379's members but `from` and `card`, which are its talk handle's.
#[derive(Debug, Clone, Copy)]
pub struct NewMessage<'a> {
    /// The chat and the epoch it is sealed under.
    pub of: Epoch<'a>,
    /// Its id: made once, and kept however often the message is signed again.
    pub id: [u8; ID_LEN],
    /// The sender's own count in the chat, from 1.
    pub count: u64,
    /// The SHA-256 of the envelope of the sender's message before it, zero bytes for the first.
    pub prev: [u8; HASH_LEN],
    /// Its words, as [`crate::item_body::item_text`] makes them.
    pub words: &'a str,
    /// The id of the message it answers.
    pub reply: Option<[u8; ID_LEN]>,
    /// The newest message the device had.
    pub seen: RunPlace,
    /// The newest log entry the device had.
    pub log: LogPlace,
    /// The device's clock.
    pub at: u64,
    /// In a group, the accounts it mentions, in increasing order (rule 388); empty for none.
    pub mentions: &'a [[u8; HASH_LEN]],
}

impl NewMessage<'_> {
    pub(crate) fn to_map(self) -> Result<Map> {
        let map = Map::new()
            .with("chat", Value::text(self.of.chat))?
            .with("epoch", Value::Int(i64::from(self.of.epoch)))?
            .with("id", Value::bytes(&self.id))?
            .with("count", time_value(self.count)?)?
            .with("prev", Value::bytes(&self.prev))?
            .with("words", Value::text(self.words))?
            .with("seen", self.seen.to_value()?)?
            .with("log", self.log.to_value()?)?
            .with("at", time_value(self.at)?)?;
        let map = self.reply.iter().try_fold(map, |map, reply| map.with("reply", Value::bytes(reply)))?;
        if self.mentions.is_empty() {
            return Ok(map);
        }
        map.with("mentions", Value::Array(self.mentions.iter().map(|account| Value::bytes(account)).collect()))
    }
}

/// Seals a message to the chat secret `secret` (rule 379, operation `seal_chat_message`), signed with the talk signing key of `keys`. `said`
/// has the message's members but `from` and `card`, which are those of `keys`.
///
/// # Errors
/// Rule 48's codes for the message, [`Code::InvalidObject`] for words the people spec's rule 64 refuses; [`Code::TooLarge`] for an envelope over
/// 20480 bytes.
pub(crate) fn seal_message(keys: &Keys, secret: &Secret<32>, said: &Map, random: &mut dyn Random) -> Result<Sealed> {
    let members = signed_members(keys, said)?;
    let message = Zeroizing::new(sign_object_of(ObjectType::ChatMessage, &members, SigningKey::Ed25519(&keys.signing()?), random)?);
    // The object decoded, so its members are of rule 379's form.
    let chat = text_of(&members, "chat")?;
    let of = Epoch { chat: &chat, epoch: u32_of(&members, "epoch")? };
    let ctx = Place { of, from: keys.holder().account, id: array_of(&members, "id")? }.context()?;
    let recipient = Recipient::derive(KEM_X25519.into(), secret.expose())?;
    let envelope = envelope::seal(KEM_X25519.into(), recipient.public(), &ctx, &padded(&message)?, Some(recipient.auth_key()), random)?;
    if envelope.len() > MESSAGE_LIMIT {
        return Err(Code::TooLarge);
    }
    let hash = hash::sha256(&envelope);
    Ok(Sealed { envelope, hash })
}

/// A message that opened (rule 379). Whether the card it names was still good for it is rule 381's.
#[derive(Debug, Clone)]
pub struct Message {
    /// Its members but `v` and `type`.
    pub said: Map,
    /// The signed message as it was sealed: what a report shows with the card (operation `check_chat_message`).
    pub signed: Vec<u8>,
    /// The SHA-256 of its envelope.
    pub hash: [u8; HASH_LEN],
}

/// The signed message of an opened payload. Whatever is wrong with its form is `invalid_object`, but a critical extension this version doesn't
/// know keeps its own code: a reader answers that one with an update.
fn unpadded(payload: &[u8]) -> Result<(Vec<u8>, Decoded)> {
    let value = cbor::decode(payload, payload.len()).map_err(|_| Code::InvalidObject)?;
    let inside = exact(Some(&value), &["m", "pad"])?;
    invalid(is_bytes_in(inside.get("m"), 1, MESSAGE_LIMIT))?;
    let message = bytes_of(inside, "m")?;
    invalid(padded(message)?.as_slice() == payload)?;
    let form = |code| if code == Code::UnknownCriticalExtension { code } else { Code::InvalidObject };
    let decoded = object::decode(ObjectType::ChatMessage, message).map_err(form)?;
    Ok((message.to_vec(), decoded))
}

/// Opens a sealed message of `place` with the chat secret `secret` (rule 379, operation `open_chat_message`). `card` is its sender's talk card,
/// checked by the caller: from the chat's log (rule 381).
///
/// # Errors
/// [`Code::TooLarge`] for an envelope over 20480 bytes and rule 41's codes for it; [`Code::InvalidObject`] for a payload or a message not of rule
/// 379's form, and [`Code::UnknownCriticalExtension`]; [`Code::WrongChat`] for one signed for another place than `place`; rule 48's codes for the
/// card; [`Code::UnknownKey`] for one that names another card; and [`Code::BadSignature`].
pub(crate) fn open_message(secret: &Secret<32>, place: &Place<'_>, envelope: &[u8], card: &[u8]) -> Result<Message> {
    if envelope.len() > MESSAGE_LIMIT {
        return Err(Code::TooLarge);
    }
    let opened = envelope::open(secret.expose(), KEM_X25519.into(), &place.context()?, Authentication::Required, envelope)?;
    let (signed, decoded) = unpadded(&opened.plaintext)?;
    if !place.is_of(&decoded.map) {
        return Err(Code::WrongChat);
    }
    check_signer(&decoded, &Unchecked::decode(card)?.card)?;
    Ok(Message { said: said(&decoded), signed, hash: hash::sha256(envelope) })
}

/// Refuses an object that names another card than `card`, or that its key didn't sign.
fn check_signer(decoded: &Decoded, card: &Card) -> Result<()> {
    if named(&decoded.map)? != card.holder() {
        return Err(Code::UnknownKey);
    }
    check_signature(decoded, card)
}

/// Checks a signed message under the talk card it names, for a report (rule 379, operation `check_chat_message`): it needs no key. With an
/// `identity` it also says whether that identity key signed the card, since anyone can make up a card.
///
/// # Errors
/// Rule 48's codes for the card, then for the message; [`Code::WrongAccount`] for a card of someone else than the message's sender;
/// [`Code::UnknownKey`] for another of the sender's; [`Code::BadSignature`].
pub fn check(message: &[u8], card: &[u8], identity: Option<&[u8; ed25519::KEY_LEN]>) -> Result<(Map, Option<bool>)> {
    let card = Unchecked::decode(card)?;
    let decoded = object::decode(ObjectType::ChatMessage, message)?;
    if named(&decoded.map)?.account != card.card.account {
        return Err(Code::WrongAccount);
    }
    check_signer(&decoded, &card.card)?;
    Ok((said(&decoded), identity.map(|identity| card.is_signed_by(identity))))
}

/// A removal of the message `id` of `chat` (rule 380, operation `make_removal`), signed with the talk signing key of `keys`: the sender's newest.
///
/// # Errors
/// Rule 48's codes for the removal.
pub(crate) fn make_removal(keys: &Keys, chat: &str, id: &[u8; ID_LEN], at: u64, random: &mut dyn Random) -> Result<Vec<u8>> {
    let members = Map::new().with("chat", Value::text(chat))?.with("id", Value::bytes(id))?.with("at", time_value(at)?)?;
    sign_object_of(ObjectType::ChatRemoval, &signed_members(keys, &members)?, SigningKey::Ed25519(&keys.signing()?), random)
}

/// Checks a removal in `chat` of a message `sender` wrote, and gives that message's id (rule 380, operation `verify_removal`). `card` is a talk
/// card of the sender's, checked by the caller: the newest in the log for the chat's object, any there for a device that reads the removal later.
///
/// # Errors
/// Rule 48's codes for the removal; [`Code::WrongChat`]; [`Code::WrongAccount`] for one by someone else than `sender`; rule 48's codes for the
/// card; [`Code::UnknownKey`] for one that names another card; [`Code::BadSignature`].
pub fn verify_removal(removal: &[u8], chat: &str, sender: &[u8; HASH_LEN], card: &[u8]) -> Result<[u8; ID_LEN]> {
    let decoded = object::decode(ObjectType::ChatRemoval, removal)?;
    if decoded.map.get("chat").and_then(Value::as_text) != Some(chat) {
        return Err(Code::WrongChat);
    }
    if named(&decoded.map)?.account != *sender {
        return Err(Code::WrongAccount);
    }
    check_signer(&decoded, &Unchecked::decode(card)?.card)?;
    array_of(&decoded.map, "id")
}
