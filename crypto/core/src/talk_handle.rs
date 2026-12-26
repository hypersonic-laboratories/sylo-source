//! The talk handle (crypto objects spec, rule 374): what a device has of a talk record it made or opened. The talk secret, the alert secret and
//! every chat secret made or opened with them stay behind it, in the core, and are wiped when it is dropped; no call gives one's bytes.
//!
//! It opens what was sealed to it. It signs and seals only under its account's newest talk card, checked on the account's own chain at each call:
//! a handle that fits an older card opens what is old and signs nothing.

use alloc::string::String;
use alloc::vec::Vec;
use core::fmt;

use crate::alert::{self, Alert};
use crate::alert_keys::{self, Person};
use crate::chain::Chain;
use crate::chat::{self, Epoch, LogPlace, RunPlace, SECRET_LEN, SetOf};
use crate::chat_log::{self, Adds};
use crate::chat_message::{self, ID_LEN, Message, NewMessage, Place, Sealed};
use crate::error::{Code, Result};
use crate::hash::HASH_LEN;
use crate::random::Random;
use crate::secret::Secret;
use crate::talk::{Card, Keys, Number, Public, Unchecked, verify_own_card};

/// The secret of one epoch of a chat.
struct ChatSecret {
    chat: String,
    epoch: u32,
    secret: Secret<SECRET_LEN>,
}

/// A talk record's keys, and the chat secrets opened with them. `Debug` shows the number and how many those are.
pub struct Talk {
    keys: Keys,
    chats: Vec<ChatSecret>,
}

impl fmt::Debug for Talk {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Talk").field("number", &self.keys.number()).field("chats", &self.chats.len()).finish_non_exhaustive()
    }
}

/// What a call that signs or seals takes to show the handle is its account's newest: the account's chain, and the newest talk card the device
/// has of it.
#[derive(Debug, Clone, Copy)]
pub struct Newest<'a> {
    /// The account's own chain.
    pub chain: &'a Chain,
    /// Its newest talk card.
    pub card: &'a [u8],
}

/// A key set a device makes for a chat's next epoch.
#[derive(Debug, Clone, Copy)]
pub struct NewSet<'a> {
    /// The chat and the epoch.
    pub of: Epoch<'a>,
    /// The newest talk card of each other person of the chat, checked by the caller.
    pub others: &'a [&'a [u8]],
    /// The newest log entry the device has.
    pub log: LogPlace,
    /// The device's clock.
    pub at: u64,
}

/// What a device adds to a chat's log.
#[derive(Debug, Clone, Copy)]
pub struct NewEntries<'a> {
    /// The chat's name.
    pub chat: &'a str,
    /// The newest log entry the device has: number 0 and zero bytes for none.
    pub newest: LogPlace,
    /// The other person's newest talk card, checked by the caller, for an entry that brings it; nothing for the account's own.
    pub brings: Option<&'a [u8]>,
    /// The statements of the line of whoever the entry is about, after the last one their entries carry.
    pub line: &'a [&'a [u8]],
    /// Where what their card before signed ends.
    pub cut: RunPlace,
    /// With the account's own entry, the first id of the other person's line as this device checked it.
    pub other: Option<[u8; HASH_LEN]>,
    /// The device's clock.
    pub at: u64,
}

/// An alert for one receiver of a message.
#[derive(Debug, Clone, Copy)]
pub struct NewAlert<'a> {
    /// The chat's name.
    pub chat: &'a str,
    /// The message's id.
    pub id: [u8; ID_LEN],
    /// Its words, whole: the alert takes the first of them.
    pub words: &'a str,
    /// The receiver's newest talk card, checked by the caller.
    pub to: &'a [u8],
    /// The device's clock.
    pub at: u64,
}

impl Talk {
    /// The handle of the keys [`crate::talk::make`] made or [`crate::talk::open`] opened.
    pub const fn new(keys: Keys) -> Self {
        Self { keys, chats: Vec::new() }
    }

    /// The number of its keys.
    pub const fn number(&self) -> Number {
        self.keys.number()
    }

    /// Its three public keys, by which the device finds the card it fits (rule 374).
    ///
    /// # Errors
    /// [`Code::Internal`] only if a derivation fails.
    pub fn public(&self) -> Result<Public> {
        self.keys.public()
    }

    /// Refuses to sign or seal unless `newest` is a card this handle fits.
    fn check_newest(&self, newest: &Newest<'_>) -> Result<Card> {
        let card = verify_own_card(newest.chain, newest.card)?;
        if card.holder() == self.keys.holder() && card.public == self.keys.public()? { Ok(card) } else { Err(Code::UnknownKey) }
    }

    /// Keeps a chat secret, in the place of an earlier one of the same epoch: the one another device's set gave, once the chat took that set.
    fn keep(&mut self, of: Epoch<'_>, secret: Secret<SECRET_LEN>) {
        self.chats.retain(|kept| kept.chat != of.chat || kept.epoch != of.epoch);
        self.chats.push(ChatSecret { chat: String::from(of.chat), epoch: of.epoch, secret });
    }

    fn secret(&self, of: Epoch<'_>) -> Result<&Secret<SECRET_LEN>> {
        let kept = self.chats.iter().find(|kept| kept.chat == of.chat && kept.epoch == of.epoch);
        kept.map(|kept| &kept.secret).ok_or(Code::WrongRecipient)
    }

    /// Opens a key set sealed to this handle's card and keeps its secret (rule 378, operation `open_key_set`). `card` is the maker's talk card,
    /// from the chat's log.
    ///
    /// # Errors
    /// Rule 48's codes for the set and the card, [`Code::WrongChat`], [`Code::UnknownKey`], [`Code::BadSignature`], [`Code::WrongRecipient`],
    /// rule 41's codes for its box, and [`Code::KeyMismatch`]. A refusal keeps nothing.
    pub fn open_key_set(&mut self, of: Epoch<'_>, set: &[u8], card: &[u8]) -> Result<()> {
        let secret = chat::open_set(&self.keys, of, set, card)?;
        self.keep(of, secret);
        Ok(())
    }

    /// Makes a chat's next key set and keeps its secret (rule 378, operation `make_key_set`): a new secret from `random`, sealed to the account's
    /// own newest card and to the others'.
    ///
    /// # Errors
    /// [`verify_own_card`]'s codes and [`Code::UnknownKey`] for a newest card this handle doesn't fit; rule 48's codes for the others' cards;
    /// [`Code::WrongAccount`] for a direct chat's set that isn't to its two people.
    pub fn make_key_set(&mut self, newest: &Newest<'_>, set: &NewSet<'_>, random: &mut dyn Random) -> Result<Vec<u8>> {
        let mut cards = alloc::vec![self.check_newest(newest)?];
        for card in set.others {
            cards.push(Unchecked::decode(card)?.card);
        }
        let mut secret = Secret::zeroed();
        random.fill(secret.expose_mut())?;
        let made = chat::make_set(&self.keys, &secret, &SetOf { of: set.of, cards: &cards, log: set.log, at: set.at }, random)?;
        self.keep(set.of, secret);
        Ok(made)
    }

    /// Seals a message under a chat secret it keeps (rule 379, operation `seal_chat_message`), as this handle's person under its card.
    ///
    /// # Errors
    /// [`verify_own_card`]'s codes and [`Code::UnknownKey`]; [`Code::WrongRecipient`] for an epoch whose key set it neither made nor opened; rule
    /// 48's codes for the message; [`Code::TooLarge`].
    pub fn seal_message(&self, newest: &Newest<'_>, new: &NewMessage<'_>, random: &mut dyn Random) -> Result<Sealed> {
        self.check_newest(newest)?;
        chat_message::seal_message(&self.keys, self.secret(new.of)?, &new.to_map()?, random)
    }

    /// Opens a message under a chat secret it keeps (rule 379, operation `open_chat_message`). `card` is its sender's, from the chat's log.
    ///
    /// # Errors
    /// [`Code::WrongRecipient`] for an epoch whose key set it neither made nor opened; then the codes of rule 379.
    pub fn open_message(&self, place: &Place<'_>, envelope: &[u8], card: &[u8]) -> Result<Message> {
        chat_message::open_message(self.secret(place.of)?, place, envelope, card)
    }

    /// Takes back the message `id` of `chat`, which its person wrote (rule 380, operation `make_removal`).
    ///
    /// # Errors
    /// [`verify_own_card`]'s codes and [`Code::UnknownKey`]; rule 48's codes for the removal.
    pub fn make_removal(&self, newest: &Newest<'_>, chat: &str, id: &[u8; ID_LEN], at: u64, random: &mut dyn Random) -> Result<Vec<u8>> {
        self.check_newest(newest)?;
        chat_message::make_removal(&self.keys, chat, id, at, random)
    }

    /// The entries that put a card in a chat's log (rule 381, operation `make_card_entry`): the account's own newest, or the other person's. One,
    /// or a run of `more` for a line that doesn't fit in one.
    ///
    /// # Errors
    /// [`verify_own_card`]'s codes and [`Code::UnknownKey`]; rule 48's codes for the card brought and for an entry; [`Code::EntryBroken`] for a
    /// line longer than a run may carry.
    pub fn make_entries(&self, newest: &Newest<'_>, new: &NewEntries<'_>, random: &mut dyn Random) -> Result<Vec<Vec<u8>>> {
        let own = self.check_newest(newest)?;
        let (of, card) = match new.brings {
            None => (own.account, newest.card),
            Some(card) => (Unchecked::decode(card)?.card.account, card),
        };
        if new.brings.is_some() && of == own.account {
            return Err(Code::WrongAccount);
        }
        let adds = Adds { chat: new.chat, newest: new.newest, of, line: new.line, card, cut: new.cut, other: new.other, at: new.at };
        chat_log::make_entries(&self.keys, &adds, random)
    }

    /// The alert one receiver's phone may show for a message (rule 382, operation `make_alert`).
    ///
    /// # Errors
    /// [`verify_own_card`]'s codes and [`Code::UnknownKey`]; rule 48's codes for the receiver's card and for the statement; [`Code::TooLarge`].
    pub fn make_alert(&self, newest: &Newest<'_>, new: &NewAlert<'_>, random: &mut dyn Random) -> Result<Vec<u8>> {
        self.check_newest(newest)?;
        let to = Unchecked::decode(new.to)?.card;
        alert::make(&self.keys, &Alert { chat: new.chat, id: new.id, words: new.words, card: newest.card, to: &to, at: new.at }, random)
    }

    /// The alert secret for the phone's notification code (rules 374 and 382, operation `seal_alert_keys`), with the people the phone draws
    /// alerts from, sealed to `alert_pk`, the key that code holds. The newest card's alone: an alert is sealed to no other.
    ///
    /// # Errors
    /// [`verify_own_card`]'s codes and [`Code::UnknownKey`]; then [`Code::TooLarge`] for more than [`alert_keys::MAX_PEOPLE`],
    /// [`Code::InvalidObject`] for people the item can't hold, and [`Code::InvalidKey`] for the key.
    pub fn seal_alert_keys(&self, newest: &Newest<'_>, alert_pk: &[u8], people: &[Person<'_>], random: &mut dyn Random) -> Result<Vec<u8>> {
        self.check_newest(newest)?;
        alert_keys::seal(&self.keys.alert_key()?, alert_pk, people, random)
    }
}
