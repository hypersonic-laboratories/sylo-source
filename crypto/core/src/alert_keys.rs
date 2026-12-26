//! What a phone's notification code opens a chat's alerts with (crypto objects spec, rules 374 and 382), and nothing more: the alert secret of
//! its person's newest talk card, and the people the phone draws alerts from, each with the identity and the number of the newest card that the
//! person's own device checked, and the name their card gave.
//!
//! On an iPhone that code is the notification service extension, a process of its own that can't reach the app's keys; on Android it is the
//! app's own background task. Either way it gets this one item, sealed to a P-256 key the phone's hardware holds for it, as [`crate::vault`]
//! seals a device's vault, under a tag and a `type` of their own. The alert secret opens alerts and no message, so an item that got out would
//! give the first words of alerts and no chat. It leaves the core in this form alone, through the talk handle of the account's newest card.

use alloc::string::String;
use alloc::vec::Vec;

use zeroize::Zeroizing;

use crate::alert::{self, Known, Said};
use crate::cbor::{self, Map, Value};
use crate::check::{MAX_U32, array_of, bytes_of, int_of, invalid, is_bytes, is_int, members, text_of};
use crate::contact::is_card_name;
use crate::error::{Code, Result};
use crate::es256::PUBLIC_LEN;
use crate::hash::HASH_LEN;
use crate::random::Random;
use crate::secret::Secret;
use crate::talk::{AlertKey, Number, SECRET_LEN};
use crate::vault::{self, Blind};

/// The most people an item holds.
pub const MAX_PEOPLE: usize = 1000;
/// The `type` of the plaintext the item seals.
const TYPE: &str = "alert-keys";
/// The largest plaintext: [`MAX_PEOPLE`] with names of 64 code points of 4 bytes, 372 bytes each, and what stands before them.
pub(crate) const LIMIT: usize = 384 * 1024;

/// Someone the phone draws alerts from.
#[derive(Clone, Copy)]
pub struct Person<'a> {
    /// What the person's own device stored of them.
    pub known: Known,
    /// The name on the newest card they gave (people spec, rule 55), which the phone draws: an alert carries none.
    pub name: &'a str,
}

impl core::fmt::Debug for Person<'_> {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.debug_struct("Person").field("known", &self.known).finish_non_exhaustive()
    }
}

/// An alert that passed, with the name to draw it under.
#[derive(Clone, PartialEq, Eq)]
pub struct Shown {
    /// What it says.
    pub said: Said,
    /// Its sender's name, as the item has it.
    pub name: String,
}

impl core::fmt::Debug for Shown {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.debug_struct("Shown").field("from", &self.said.from).finish_non_exhaustive()
    }
}

/// What an item held, opened. `Debug` shows the number of its card and how many people it has.
pub struct AlertKeys {
    key: AlertKey,
    people: Vec<Known>,
    /// The name of each of `people`, in their order.
    names: Vec<String>,
}

impl core::fmt::Debug for AlertKeys {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.debug_struct("AlertKeys").field("number", &self.key.holder().number).field("people", &self.people.len()).finish_non_exhaustive()
    }
}

/// Refuses a person whose card has no such number, or whose name no contact card has: a name goes on a lock screen as it is.
fn check_person(number: Number, name: &str) -> Result<()> {
    invalid(number.n != 0 && is_card_name(name))
}

/// Refuses someone who is there twice: which of the two keys counts would be left to the order.
fn check_once(people: impl Iterator<Item = [u8; HASH_LEN]>) -> Result<()> {
    let mut accounts: Vec<_> = people.collect();
    accounts.sort_unstable();
    invalid(accounts.windows(2).all(|pair| pair.first() != pair.last()))
}

/// Seals `key` and `people` to `alert_pk`, a P-256 public key whose private half the phone keeps for its notification code (rule 382,
/// operation `seal_alert_keys`).
///
/// # Errors
/// [`Code::TooLarge`] for more than [`MAX_PEOPLE`]; [`Code::InvalidObject`] for someone who is there twice, a card's `n` of 0 and a name no
/// contact card has; [`Code::InvalidKey`] for a key that isn't a valid P-256 public key; [`Code::Internal`] if `random` fails.
pub(crate) fn seal(key: &AlertKey, alert_pk: &[u8], people: &[Person<'_>], random: &mut dyn Random) -> Result<Vec<u8>> {
    if people.len() > MAX_PEOPLE {
        return Err(Code::TooLarge);
    }
    check_once(people.iter().map(|person| person.known.account))?;
    let mut listed = Vec::with_capacity(people.len());
    for Person { known, name } in people {
        check_person(known.number, name)?;
        let person = Map::new().with("account", Value::bytes(&known.account))?.with("identity", Value::bytes(&known.identity))?;
        listed.push(Value::Map(known.number.write(person.with("name", Value::text(name))?)?));
    }
    let holder = key.holder();
    let map = Map::new()
        .with("v", Value::Int(1))?
        .with("type", Value::text(TYPE))?
        .with("account", Value::bytes(&holder.account))?
        .with("alert", Value::bytes(key.expose()))?
        .with("people", Value::Array(listed))?;
    let plaintext = Zeroizing::new(cbor::encode(&Value::Map(holder.number.write(map)?))?);
    vault::seal_as(vault::ALERT, alert_pk, &plaintext, random)
}

/// The point to ask the notification code's key about, and the [`Blind`] that opens the item with its answer, as [`vault::request`].
///
/// # Errors
/// [`Code::InvalidObject`] for bytes `seal` didn't write; [`Code::Internal`] if `random` fails.
pub fn request(sealed: &[u8], random: &mut dyn Random) -> Result<(Blind, [u8; PUBLIC_LEN])> {
    vault::request_as(vault::ALERT, sealed, random)
}

/// The number `map` names.
fn number_of(map: &Map) -> Result<Number> {
    invalid(is_int(map.get("rotations"), 0, MAX_U32) && is_int(map.get("n"), 1, MAX_U32))?;
    let of = |name: &str| u32::try_from(int_of(map, name)?).map_err(|_| Code::InvalidObject);
    Ok(Number { rotations: of("rotations")?, n: of("n")? })
}

fn person_of(value: &Value) -> Result<(Known, String)> {
    let map = value.as_map().ok_or(Code::InvalidObject)?;
    members(map, &["account", "identity", "rotations", "n", "name"], &[])?;
    invalid(is_bytes(map.get("account"), HASH_LEN) && is_bytes(map.get("identity"), 32))?;
    let known = Known { account: array_of(map, "account")?, identity: array_of(map, "identity")?, number: number_of(map)? };
    let name = map.get("name").and_then(Value::as_text).ok_or(Code::InvalidObject)?;
    check_person(known.number, name)?;
    Ok((known, text_of(map, "name")?))
}

/// Opens an item with the key's answer to [`request`]'s point (rule 382, operation `open_alert_keys`).
///
/// # Errors
/// As [`vault::open`]; [`Code::InvalidObject`] for an item that opens but isn't of the form `seal` writes.
pub fn open(blind: &Blind, sealed: &[u8], shared: &[u8]) -> Result<AlertKeys> {
    let plaintext = vault::open_as(vault::ALERT, blind, sealed, shared)?;
    let value = Zeroizing::new(cbor::decode(&plaintext, LIMIT).map_err(|_| Code::InvalidObject)?);
    let map = value.as_map().ok_or(Code::InvalidObject)?;
    members(map, &["v", "type", "account", "rotations", "n", "alert", "people"], &[])?;
    invalid(is_int(map.get("v"), 1, 1) && map.get("type").and_then(Value::as_text) == Some(TYPE))?;
    invalid(is_bytes(map.get("account"), HASH_LEN) && is_bytes(map.get("alert"), SECRET_LEN))?;
    let key = AlertKey::new(array_of(map, "account")?, number_of(map)?, Secret::copy_from(bytes_of(map, "alert")?)?);
    let listed = map.get("people").and_then(Value::as_array).filter(|people| people.len() <= MAX_PEOPLE).ok_or(Code::InvalidObject)?;
    let (people, names): (Vec<_>, Vec<_>) = listed.iter().map(person_of).collect::<Result<Vec<_>>>()?.into_iter().unzip();
    check_once(people.iter().map(|known| known.account))?;
    Ok(AlertKeys { key, people, names })
}

impl AlertKeys {
    /// Opens an alert at `now` (rule 382, operation `open_alert`) for the item's person and from the people it has, and gives it with the
    /// sender's name.
    ///
    /// # Errors
    /// As [`alert::open`].
    pub fn open_alert(&self, alert: &[u8], now: u64) -> Result<Shown> {
        let said = alert::open(&self.key, alert, &self.people, now)?;
        let mut named = self.people.iter().zip(&self.names);
        let (_, name) = named.find(|(known, _)| known.account == said.from).ok_or(Code::Internal)?;
        Ok(Shown { name: name.clone(), said })
    }

    /// The key and the people, as the vectors give them back. Tests only: no binding hands either to its caller.
    #[cfg(any(test, feature = "test-inputs"))]
    pub fn expose(&self) -> (&AlertKey, impl Iterator<Item = (&Known, &str)>) {
        (&self.key, self.people.iter().zip(self.names.iter().map(String::as_str)))
    }
}
