//! A chat's objects (crypto objects spec, rules 377 to 382) over the vectors' values: a chat's name and running hash, its key set, its messages
//! and their removal, its log and its alerts. The secrets a device keeps behind its talk handle are a case's inputs and outputs here, and nowhere else.

use alloc::vec::Vec;

use super::peers::u32_of;
use super::{Failure, In, Out, Outcome, Steady, Tape, Tree, misuse, to_map};
use crate::alert::{self, Alert, Known};
use crate::alert_keys::{self, Person};
use crate::cbor::Map;
use crate::chat::{self, Epoch, LogPlace, RunPlace, SetOf};
use crate::chat_log::{self, KnownLine, Log};
use crate::chat_message::{self, Place};
use crate::secret::Secret;
use crate::talk::{AlertKey, Holder, Keys, Number, Unchecked};

/// The operations this file runs.
pub(super) const OPERATIONS: [&str; 17] = [
    "direct_chat",
    "chat_run",
    "make_key_set",
    "open_key_set",
    "check_key_set",
    "seal_chat_message",
    "open_chat_message",
    "check_chat_message",
    "make_removal",
    "verify_removal",
    "make_card_entry",
    "verify_card_entries",
    "card_good",
    "make_alert",
    "open_alert",
    "seal_alert_keys",
    "open_alert_keys",
];

/// The account and the number `inputs` names.
fn holder_of(inputs: In<'_>) -> Result<Holder, Failure> {
    let number = Number { rotations: u32_of(inputs, "rotations")?, n: u32_of(inputs, "n")? };
    Ok(Holder { account: inputs.array_of("account")?, number })
}

/// The talk keys of `holder` whose talk secret the case gives. What signs or opens with them uses no alert secret.
fn keys_of(inputs: In<'_>, holder: &Holder) -> Result<Keys, Failure> {
    Ok(Keys::new(holder.account, holder.number, Secret::copy_from(inputs.bytes("talk")?)?, Secret::zeroed())?)
}

fn epoch_of(inputs: In<'_>) -> Result<Epoch<'_>, Failure> {
    Ok(Epoch { chat: inputs.text("chat")?, epoch: u32_of(inputs, "epoch")? })
}

fn log_of(inputs: In<'_>) -> Result<LogPlace, Failure> {
    let log = inputs.object("log")?;
    Ok(LogPlace { n: u32_of(log, "n")?, id: log.array_of("id")? })
}

fn make_key_set(inputs: In<'_>) -> Outcome {
    let cards = inputs.byte_items("cards")?.into_iter().map(|card| Ok(Unchecked::decode(card)?.card)).collect::<Result<Vec<_>, Failure>>()?;
    let set = SetOf { of: epoch_of(inputs)?, cards: &cards, log: log_of(inputs)?, at: inputs.uint("at")? };
    let keys = keys_of(inputs, &holder_of(inputs.object("by")?)?)?;
    let made = chat::make_set(&keys, &Secret::copy_from(inputs.bytes("secret")?)?, &set, &mut Tape(inputs.bytes("random")?, 0))?;
    Out::new().bytes("set", &made).done()
}

/// The talk keys a message or a removal is signed with: its `from` and `card` say whose.
fn sender_of(inputs: In<'_>) -> Result<Keys, Failure> {
    let card = inputs.object("card")?;
    let number = Number { rotations: u32_of(card, "rotations")?, n: u32_of(card, "n")? };
    keys_of(inputs, &Holder { account: inputs.array_of("from")?, number })
}

fn members_out(said: &Map) -> Out {
    said.iter().fold(Out::new(), |out, (name, value)| out.value(name, value))
}

fn seal_chat_message(inputs: In<'_>) -> Outcome {
    let said = to_map(inputs.0).ok_or_else(|| misuse("a message holds no null"))?.without(&["secret", "talk", "random"]);
    let random = &mut Tape(inputs.bytes("random")?, 0);
    let sealed = chat_message::seal_message(&sender_of(inputs)?, &Secret::copy_from(inputs.bytes("secret")?)?, &said, random)?;
    Out::new().bytes("envelope", &sealed.envelope).bytes("hash", &sealed.hash).done()
}

fn open_chat_message(inputs: In<'_>) -> Outcome {
    let place = Place { of: epoch_of(inputs)?, from: inputs.array_of("from")?, id: inputs.array_of("id")? };
    let secret = Secret::copy_from(inputs.bytes("secret")?)?;
    let message = chat_message::open_message(&secret, &place, inputs.bytes("envelope")?, inputs.bytes("card")?)?;
    members_out(&message.said).bytes("hash", &message.hash).done()
}

fn check_chat_message(inputs: In<'_>) -> Outcome {
    let identity = if inputs.has("identity") { Some(inputs.array_of("identity")?) } else { None };
    let (said, signed) = chat_message::check(inputs.bytes("message")?, inputs.bytes("card")?, identity.as_ref())?;
    signed.iter().fold(members_out(&said), |out, signed| out.tree("signed", Tree::Bool(*signed))).done()
}

/// What an earlier check of a chat's entries gave.
fn chat_log_of(log: In<'_>) -> Result<Log, Failure> {
    Ok(Log::of_map(&to_map(log.0).ok_or_else(|| misuse("a log holds no null"))?)?)
}

/// The lines a case's reader knows.
fn known_lines(inputs: In<'_>) -> Result<Vec<KnownLine<'_>>, Failure> {
    let first = if inputs.has("first") { inputs.items("first")? } else { Vec::new() };
    let known = first.into_iter().map(|known| {
        let held = if known.has("statement") { Some(known.object("statement")?) } else { None };
        Ok(KnownLine {
            account: known.array_of("account")?,
            first: known.array_of("id")?,
            statement: held.map(|held| Ok::<_, Failure>((u32_of(held, "n")?, held.array_of("id")?))).transpose()?,
            lead: if known.has("line") { known.byte_items("line")? } else { Vec::new() },
        })
    });
    known.collect()
}

fn verify_card_entries(inputs: In<'_>) -> Outcome {
    let from = if inputs.has("from") { Some(chat_log_of(inputs.object("from")?)?) } else { None };
    let log = chat_log::verify_entries(inputs.text("chat")?, &inputs.byte_items("entries")?, from, &known_lines(inputs)?)?;
    Ok(log.to_map()?.iter().fold(Out::new(), |out, (name, value)| out.value(name, value)).0)
}

fn card_good(inputs: In<'_>) -> Outcome {
    let after = inputs.byte_items("after")?.into_iter().map(|hash| <[u8; 32]>::try_from(hash).map_err(|_| misuse("a hash is 32 bytes")));
    let (message, after) = (RunPlace { seq: inputs.uint("seq")?, run: inputs.array_of("run")? }, after.collect::<Result<Vec<_>, _>>()?);
    chat_log_of(inputs.object("log")?)?.card_good(&holder_of(inputs)?, &message, &after, &known_lines(inputs)?)?;
    Out::new().done()
}

fn make_alert(inputs: In<'_>) -> Outcome {
    let (card, to) = (inputs.bytes("card")?, Unchecked::decode(inputs.bytes("to")?)?.card);
    let said = Alert { chat: inputs.text("chat")?, id: inputs.array_of("id")?, words: inputs.text("words")?, card, to: &to, at: inputs.uint("at")? };
    let keys = keys_of(inputs, &Unchecked::decode(card)?.card.holder())?;
    Out::new().bytes("alert", &alert::make(&keys, &said, &mut Tape(inputs.bytes("random")?, 0))?).done()
}

/// The alert secret `inputs` gives, with the account and the number it is of.
fn alert_key_of(inputs: In<'_>) -> Result<AlertKey, Failure> {
    let holder = holder_of(inputs)?;
    Ok(AlertKey::new(holder.account, holder.number, Secret::copy_from(inputs.bytes("secret")?)?))
}

/// What the phone keeps of one person.
fn known_of(person: In<'_>) -> Result<Known, Failure> {
    let Holder { account, number } = holder_of(person)?;
    Ok(Known { account, identity: person.array_of("identity")?, number })
}

fn open_alert(inputs: In<'_>) -> Outcome {
    let people = inputs.items("people")?.into_iter().map(known_of).collect::<Result<Vec<_>, _>>()?;
    let said = alert::open(&alert_key_of(inputs)?, inputs.bytes("alert")?, &people, inputs.uint("now")?)?;
    Out::new().text("words", &said.words).bytes("from", &said.from).text("chat", &said.chat).bytes("id", &said.id).int("at", said.at)?.done()
}

fn seal_alert_keys(inputs: In<'_>) -> Outcome {
    let people = inputs.items("people")?.into_iter().map(|person| Ok(Person { known: known_of(person)?, name: person.text("name")? }));
    let people = people.collect::<Result<Vec<_>, Failure>>()?;
    let sealed = alert_keys::seal(&alert_key_of(inputs)?, inputs.bytes("pk")?, &people, &mut Tape(inputs.bytes("random")?, 0))?;
    Out::new().bytes("sealed", &sealed).done()
}

/// Asks about the item's point with the case's random value, and opens it with the answer the case gives to that point.
fn open_alert_keys(inputs: In<'_>) -> Outcome {
    let sealed = inputs.bytes("sealed")?;
    let (blind, _) = alert_keys::request(sealed, &mut Tape(inputs.bytes("random")?, 0))?;
    let keys = alert_keys::open(&blind, sealed, inputs.bytes("shared")?)?;
    let (key, people) = keys.expose();
    let Holder { account, number } = key.holder();
    let person = |(known, name): (&Known, &str)| {
        let out = Out::new().bytes("account", &known.account).bytes("identity", &known.identity).text("name", name);
        Ok(Tree::Map(out.int("rotations", known.number.rotations.into())?.int("n", known.number.n.into())?.0))
    };
    let people = people.map(person).collect::<Result<Vec<_>, Failure>>()?;
    let out = Out::new().bytes("account", &account).int("rotations", number.rotations.into())?.int("n", number.n.into())?;
    out.bytes("secret", key.expose()).tree("people", Tree::Array(people)).done()
}

pub(super) fn run(operation: &str, inputs: In<'_>) -> Outcome {
    match operation {
        "direct_chat" => Out::new().text("chat", &chat::direct_chat(&inputs.array_of("a")?, &inputs.array_of("b")?)?).done(),
        "chat_run" => {
            let run = chat::run_after(inputs.text("chat")?, &inputs.array_of("before")?, inputs.uint("seq")?, &inputs.array_of("hash")?)?;
            Out::new().bytes("run", &run).done()
        }
        "make_key_set" => make_key_set(inputs),
        "open_key_set" => {
            let keys = keys_of(inputs, &holder_of(inputs)?)?;
            let secret = chat::open_set(&keys, epoch_of(inputs)?, inputs.bytes("set")?, inputs.bytes("card")?)?;
            Out::new().bytes("secret", secret.expose()).done()
        }
        "check_key_set" => members_out(&chat::check_key_set(epoch_of(inputs)?, inputs.bytes("set")?, inputs.bytes("card")?)?).done(),
        "seal_chat_message" => seal_chat_message(inputs),
        "open_chat_message" => open_chat_message(inputs),
        "check_chat_message" => check_chat_message(inputs),
        "make_removal" => {
            let removal = chat_message::make_removal(&sender_of(inputs)?, inputs.text("chat")?, &inputs.array_of("id")?, inputs.uint("at")?, &mut Steady)?;
            Out::new().bytes("removal", &removal).done()
        }
        "verify_removal" => {
            let id = chat_message::verify_removal(inputs.bytes("removal")?, inputs.text("chat")?, &inputs.array_of("sender")?, inputs.bytes("card")?)?;
            Out::new().bytes("id", &id).done()
        }
        "make_card_entry" => {
            let said = to_map(inputs.0).ok_or_else(|| misuse("an entry holds no null"))?.without(&["signer", "talk"]);
            let entry = chat_log::make_entry(&keys_of(inputs, &holder_of(inputs.object("signer")?)?)?, &said, &mut Steady)?;
            Out::new().bytes("entry", &entry).done()
        }
        "verify_card_entries" => verify_card_entries(inputs),
        "card_good" => card_good(inputs),
        "make_alert" => make_alert(inputs),
        "open_alert" => open_alert(inputs),
        "seal_alert_keys" => seal_alert_keys(inputs),
        "open_alert_keys" => open_alert_keys(inputs),
        _ => Err(misuse(alloc::format!("no chat operation `{operation}`"))),
    }
}
