//! The talk handle (crypto objects spec, rule 374): what a device has of a talk record it made or opened. The talk secret, the alert secret and
//! every chat secret made or opened with them stay behind it, in the core, and are wiped when it is dropped; no call gives one's bytes.
//!
//! It opens what was sealed to it. It signs and seals only under its account's newest talk card, checked on the account's own chain at each call:
//! a handle that fits an older card opens what is old and signs nothing.

use alloc::string::String;
use alloc::vec::Vec;
use core::fmt;

use crate::alert::{self, Alert};
use crate::alert_keys::{self, GroupItem, Person};
use crate::cbor::Value;
use crate::chain::Chain;
use crate::chat::{self, Epoch, GroupParts, Left, LogPlace, Missed, RunPlace, SECRET_LEN, SetOf};
use crate::chat_log::{self, Adds};
use crate::chat_message::{self, ID_LEN, Message, NewMessage, Place, Sealed};
use crate::error::{Code, Result};
use crate::group::{self, Hashed, Kind, MemberHash, Named, Names, PersonName, SALT_LEN};
use crate::hash::HASH_LEN;
use crate::random::Random;
use crate::secret::Secret;
use crate::talk::{Card, Keys, Number, Public, Unchecked, verify_own_card};

/// The most join keys a handle keeps: one for each invite opened, the oldest dropped first, open or not. A person past 50 open invites at once
/// is the only one who meets it; an invite whose key was dropped is opened again (`open_invite`) before its `join`.
const JOINS_KEPT: usize = 50;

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
    /// The join keys of invites this handle's person opened: the group, the invite's number, and the key (rule 387).
    joins: Vec<(String, u32, Secret<32>)>,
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
    /// A group's set: whom it leaves out, the earlier epochs it hands on, from the secrets this handle keeps, and the names (rule 386).
    pub group: Option<NewGroupSet<'a>>,
}

/// What a group's key set has beside a direct chat's.
#[derive(Debug, Clone, Copy)]
pub struct NewGroupSet<'a> {
    /// The members it leaves out, each on a line statement of theirs.
    pub out: &'a [Left],
    /// Each account and earlier epoch whose secret it hands on: the handle seals the secret it keeps of that epoch.
    pub missed: &'a [([u8; HASH_LEN], u32)],
    /// The group's name and its members' own names.
    pub names: &'a Names,
}

/// What a device puts in a group's log as it makes the group (rules 384 and 387): its person's own card entries, `make` and the first key set.
#[derive(Debug, Clone, Copy)]
pub struct NewGroup<'a> {
    /// The group's chat name, `g.` and 16 random bytes.
    pub chat: &'a str,
    /// The person's line, from number 0.
    pub line: &'a [&'a [u8]],
    /// The group's name and its salt.
    pub name: &'a str,
    /// Its salt.
    pub salt: [u8; SALT_LEN],
    /// The name the person gives themselves in the group, and its salt.
    pub me: &'a str,
    /// Its salt.
    pub me_salt: [u8; SALT_LEN],
    /// The device's clock.
    pub at: u64,
}

/// A group's beginning: the entries, `make` last, and the first key set, sealed to the maker alone.
#[derive(Debug, Clone)]
pub struct MadeGroup {
    /// Entry 1 (or its run of `more`), then `make`.
    pub entries: Vec<Vec<u8>>,
    /// The key set of epoch 1.
    pub set: Vec<u8>,
}

/// A member entry a device signs (rule 384), but `make`, which [`Talk::make_group`] makes.
#[derive(Debug, Clone, Copy)]
pub struct NewMember<'a> {
    /// The group's chat name.
    pub chat: &'a str,
    /// The newest log entry the device has.
    pub log: LogPlace,
    /// The entry's kind.
    pub kind: Kind,
    /// Whom it is about: the person's own account for their own kinds.
    pub of: [u8; HASH_LEN],
    /// For `invite` and `name`, the group's newest epoch, whose secret this handle keeps.
    pub epoch: Option<u32>,
    /// For `invite`: the first id of the line of the one invited, as the person's pin has it, and the card of theirs the log holds once the invite
    /// is in, checked by the caller.
    pub invites: Option<(&'a [u8; HASH_LEN], &'a [u8])>,
    /// For `invite`, the group's name as the newest `make` or `rename` has it; for `rename`, its new name. With its salt and that entry's number.
    pub group: Option<&'a Named>,
    /// For `join` and `name`: the name the person gives themselves, and its salt.
    pub me: Option<(&'a str, [u8; SALT_LEN])>,
    /// For `join`: the number of the invite it answers, whose join key this handle opened.
    pub invite: Option<u32>,
    /// The time, by the object's clock (the chats spec, rule 39).
    pub at: u64,
}

/// Where a member's own name is sealed to (rule 387).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NameKey {
    /// The chat secret of an epoch: epoch 1 for a `make`, the entry's `epoch` for a `name`.
    Epoch(u32),
    /// The join key of an invite, for a `join`: the invite's number and its `epoch`.
    Join {
        /// The invite's number.
        invite: u32,
        /// Its epoch.
        epoch: u32,
    },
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
        Self { keys, chats: Vec::new(), joins: Vec::new() }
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
    pub fn open_key_set(&mut self, of: Epoch<'_>, set: &[u8], card: &[u8], checks: &[(u32, [u8; HASH_LEN])]) -> Result<()> {
        let opened = chat::open_set(&self.keys, of, set, card, checks)?;
        for (epoch, secret) in opened.missed {
            self.keep(Epoch { chat: of.chat, epoch }, secret);
        }
        self.keep(of, opened.secret);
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
        let made = self.sealed_set(&secret, &cards, set, random)?;
        self.keep(set.of, secret);
        Ok(made)
    }

    /// A set of `secret`, with the earlier secrets a group's hands on taken from those this handle keeps.
    fn sealed_set(&self, secret: &Secret<SECRET_LEN>, cards: &[Card], set: &NewSet<'_>, random: &mut dyn Random) -> Result<Vec<u8>> {
        let missed = match &set.group {
            None => Vec::new(),
            Some(group) => {
                let each = group
                    .missed
                    .iter()
                    .map(|(account, epoch)| Ok(Missed { account: *account, epoch: *epoch, secret: self.secret(Epoch { chat: set.of.chat, epoch: *epoch })? }));
                each.collect::<Result<Vec<_>>>()?
            }
        };
        let parts = set.group.as_ref().map(|group| GroupParts { out: group.out, missed: &missed, names: group.names });
        chat::make_set(&self.keys, secret, &SetOf { of: set.of, cards, log: set.log, at: set.at, group: parts }, random)
    }

    /// Makes a group (rules 384, 385 and 387): the person's own card entries, `make` with the group name's hash and the person's own name sealed
    /// under epoch 1, and the key set of epoch 1, sealed to the person alone. It keeps epoch 1's secret.
    ///
    /// # Errors
    /// [`verify_own_card`]'s codes and [`Code::UnknownKey`]; [`Code::InvalidObject`] for a name of another form; rule 48's codes for an entry.
    pub fn make_group(&mut self, newest: &Newest<'_>, new: &NewGroup<'_>, random: &mut dyn Random) -> Result<MadeGroup> {
        let own = self.check_newest(newest)?;
        let start = LogPlace { n: 0, id: [0; HASH_LEN] };
        let adds = Adds {
            chat: new.chat,
            newest: start,
            of: own.account,
            line: new.line,
            card: newest.card,
            cut: RunPlace { seq: 0, run: [0; HASH_LEN] },
            other: None,
            at: new.at,
        };
        let mut entries = chat_log::make_entries(&self.keys, &adds, random)?;
        let last = entries.last().ok_or(Code::Internal)?;
        let card = crate::object::decode(crate::object::ObjectType::ChatCard, last)?;
        let before = LogPlace { n: u32::try_from(entries.len()).map_err(|_| Code::Internal)?, id: card.id()? };
        let n = before.n.checked_add(1).ok_or(Code::EntryBroken)?;
        let mut secret = Secret::zeroed();
        random.fill(secret.expose_mut())?;
        let (sealed, me) = group::seal_self(secret.expose(), new.chat, &own.account, n, new.me, &new.me_salt, random)?;
        let said = place(new.chat, before, Kind::Make, own.account, new.at)?
            .with("named", Value::bytes(&group::group_hash(new.chat, &new.salt, new.name)?))?
            .with("me", Value::bytes(&me))?
            .with("self", Value::Bytes(sealed))?;
        let make = group::make_member(&self.keys, &said, random)?;
        let log = LogPlace { n, id: crate::object::decode(crate::object::ObjectType::ChatMember, &make)?.id()? };
        entries.push(make);
        let group_name = Named { name: String::from(new.name), salt: new.salt, n };
        let mine = PersonName { account: own.account, named: Named { name: String::from(new.me), salt: new.me_salt, n } };
        let names = Names { group: group_name, people: alloc::vec![mine] };
        let of = Epoch { chat: new.chat, epoch: 1 };
        let set = NewSet { of, others: &[], log, at: new.at, group: Some(NewGroupSet { out: &[], missed: &[], names: &names }) };
        let set = self.sealed_set(&secret, &[own], &set, random)?;
        self.keep(of, secret);
        Ok(MadeGroup { entries, set })
    }

    /// A member entry (rule 384, operation `make_member_entry`), but `make`: an invite's box with the group's name and its join key, a `rename`'s
    /// new hash, and the person's own name in a `join` (to the join key opened with [`Talk::open_invite`]) or a `name` (to its epoch's secret).
    ///
    /// # Errors
    /// [`verify_own_card`]'s codes and [`Code::UnknownKey`]; [`Code::InvalidObject`] for a kind with what it doesn't take, or without what it
    /// does, and for a name of another form; [`Code::WrongRecipient`] for an epoch or a join key this handle doesn't keep; rule 48's codes.
    pub fn make_member_entry(&self, newest: &Newest<'_>, new: &NewMember<'_>, random: &mut dyn Random) -> Result<Vec<u8>> {
        let own = self.check_newest(newest)?;
        let n = new.log.n.checked_add(1).ok_or(Code::EntryBroken)?;
        let of = if new.kind.is_own() { own.account } else { new.of };
        let mut said = place(new.chat, new.log, new.kind, of, new.at)?;
        match new.kind {
            Kind::Make => return Err(Code::InvalidObject),
            Kind::Invite => {
                let (first, card) = new.invites.ok_or(Code::InvalidObject)?;
                let (epoch, named) = (new.epoch.ok_or(Code::InvalidObject)?, new.group.ok_or(Code::InvalidObject)?);
                let card = Unchecked::decode(card)?.card;
                if card.account != of {
                    return Err(Code::WrongAccount);
                }
                let join = group::join_key(new.chat, n, self.secret(Epoch { chat: new.chat, epoch })?.expose())?;
                let sealed = group::seal_invite_box(&card.public.pk, new.chat, n, &of, named, &join, random)?;
                said = said.with("first", Value::bytes(first))?.with("epoch", Value::Int(i64::from(epoch)))?.with("box", Value::Bytes(sealed))?;
            }
            Kind::Rename => {
                let named = new.group.ok_or(Code::InvalidObject)?;
                said = said.with("named", Value::bytes(&group::group_hash(new.chat, &named.salt, &named.name)?))?;
            }
            Kind::Join | Kind::Name => {
                let (name, salt) = new.me.ok_or(Code::InvalidObject)?;
                let (sealed, me) = if new.kind == Kind::Join {
                    let invite = new.invite.ok_or(Code::InvalidObject)?;
                    let kept = self.joins.iter().find(|(chat, at, _)| chat == new.chat && *at == invite).ok_or(Code::WrongRecipient)?;
                    group::seal_self(kept.2.expose(), new.chat, &of, n, name, &salt, random)?
                } else {
                    let epoch = new.epoch.ok_or(Code::InvalidObject)?;
                    said = said.with("epoch", Value::Int(i64::from(epoch)))?;
                    group::seal_self(self.secret(Epoch { chat: new.chat, epoch })?.expose(), new.chat, &of, n, name, &salt, random)?
                };
                said = said.with("me", Value::bytes(&me))?.with("self", Value::Bytes(sealed))?;
            }
            Kind::Decline | Kind::Leave | Kind::Remove | Kind::Admin => {}
        }
        group::make_member(&self.keys, &said, random)
    }

    /// Opens the box of an invite of this handle's person (rule 387, operation `open_group_name`): the group's name, held to `named`, the newest
    /// `make` or `rename` before the invite. It keeps the invite's join key, which a `join` seals the person's own name to.
    ///
    /// # Errors
    /// Rule 41's codes for the box; [`Code::InvalidObject`]; [`Code::WrongName`].
    pub fn open_invite(&mut self, chat: &str, invite: u32, sealed: &[u8], named: &Hashed) -> Result<Named> {
        let opened = group::open_invite_box(&self.keys.recipient()?, chat, invite, &self.keys.holder().account, sealed, named)?;
        self.joins.retain(|(kept, at, _)| kept != chat || *at != invite);
        // As many as the groups a person may be in (the chats spec, rule 52): the oldest goes first.
        if self.joins.len() >= JOINS_KEPT {
            self.joins.remove(0);
        }
        self.joins.push((String::from(chat), invite, opened.join));
        Ok(opened.group)
    }

    /// Opens a group's key set's names with the secret of its epoch, which this handle keeps (rule 387, operation `open_group_name`). `card` is
    /// the set's maker's, from the log; the names are held to the hashes `named` and `people` give, and only those of the set's own `to` count.
    ///
    /// # Errors
    /// [`chat::set_names`]'s codes; [`Code::WrongRecipient`] for an epoch it doesn't keep; then [`group::open_set_names`]'s codes.
    pub fn open_group_name(&self, of: Epoch<'_>, set: &[u8], card: &[u8], named: &Hashed, people: &[MemberHash]) -> Result<Names> {
        let (sealed, to) = chat::set_names(of, set, card)?;
        group::open_set_names(self.secret(of)?.expose(), of.chat, of.epoch, &sealed, named, people, &to)
    }

    /// Opens a member's own name, sealed in their entry number `n` (rule 387, operation `open_member_name`), with the secret `key` says.
    ///
    /// # Errors
    /// [`Code::WrongRecipient`] for an epoch, or a join key, this handle neither keeps nor can work out; then [`group::open_self`]'s codes.
    pub fn open_member_name(&self, chat: &str, of: &[u8; HASH_LEN], n: u32, sealed: &[u8], me: &[u8; HASH_LEN], key: NameKey) -> Result<Named> {
        match key {
            NameKey::Epoch(epoch) => group::open_self(self.secret(Epoch { chat, epoch })?.expose(), chat, of, n, sealed, me),
            NameKey::Join { invite, epoch } => {
                if let Ok(secret) = self.secret(Epoch { chat, epoch }) {
                    return group::open_self(group::join_key(chat, invite, secret.expose())?.expose(), chat, of, n, sealed, me);
                }
                // The joiner's own device, which opened the invite before it held any of the group's secrets.
                let kept = self.joins.iter().find(|(kept, at, _)| kept == chat && *at == invite).ok_or(Code::WrongRecipient)?;
                group::open_self(kept.2.expose(), chat, of, n, sealed, me)
            }
        }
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
    pub fn seal_alert_keys(
        &self,
        newest: &Newest<'_>,
        alert_pk: &[u8],
        people: &[Person<'_>],
        groups: &[GroupItem<'_>],
        random: &mut dyn Random,
    ) -> Result<Vec<u8>> {
        self.check_newest(newest)?;
        alert_keys::seal(&self.keys.alert_key()?, alert_pk, people, groups, random)
    }
}

/// The members every member entry has but `by` and its kind's own: where it stands in the log, its kind, whom it is about and its time.
fn place(chat: &str, before: LogPlace, kind: Kind, of: [u8; HASH_LEN], at: u64) -> Result<crate::cbor::Map> {
    crate::cbor::Map::new()
        .with("chat", Value::text(chat))?
        .with("n", Value::Int(i64::from(before.n.checked_add(1).ok_or(Code::EntryBroken)?)))?
        .with("prev", Value::bytes(&before.id))?
        .with("kind", Value::text(kind.name()))?
        .with("of", Value::bytes(&of))?
        .with("at", crate::check::time_value(at)?)
}
