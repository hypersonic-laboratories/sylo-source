//! A chat's objects (crypto objects spec, rules 377 to 382) over the vectors' values: a chat's name and running hash, its key set, its messages
//! and their removal, its log and its alerts. The secrets a device keeps behind its talk handle are a case's inputs and outputs here, and nowhere else.

use alloc::vec::Vec;

use super::peers::u32_of;
use super::{Failure, In, Out, Outcome, Steady, Tape, Tree, misuse, to_map};
use crate::alert::{self, Alert, GroupAlert, GroupMember, Known, KnownGroup};
use crate::alert_keys::{self, GroupItem, MemberItem, Person};
use crate::cbor::Map;
use crate::chat::{self, Epoch, GroupParts, Left, LogPlace, Missed, RunPlace, SetOf};
use crate::chat_log::{self, KnownLine, Log};
use crate::chat_message::{self, Place};
use crate::group::{Named, Names, PersonName};
use crate::secret::Secret;
use crate::talk::{AlertKey, Holder, Keys, Number, Unchecked};

/// The operations this file runs.
pub(super) const OPERATIONS: [&str; 18] = [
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
    "make_group_alert",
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

/// A name, its salt and its entry's number, as a case gives them.
fn named_of(inputs: In<'_>) -> Result<Named, Failure> {
    Ok(Named { name: inputs.text("name")?.into(), salt: inputs.array_of("salt")?, n: u32_of(inputs, "n")? })
}

fn make_key_set(inputs: In<'_>) -> Outcome {
    let cards = inputs.byte_items("cards")?.into_iter().map(|card| Ok(Unchecked::decode(card)?.card)).collect::<Result<Vec<_>, Failure>>()?;
    // A group's: whom it leaves out, the earlier secrets it hands on, and the names (rule 386).
    let names = if inputs.has("names") {
        let names = inputs.object("names")?;
        let people = names.items("people")?.into_iter().map(|person| Ok(PersonName { account: person.array_of("account")?, named: named_of(person)? }));
        Some(Names { group: named_of(names)?, people: people.collect::<Result<Vec<_>, Failure>>()? })
    } else {
        None
    };
    let out = if inputs.has("out") { inputs.items("out")? } else { Vec::new() };
    let out = out.into_iter().map(|left| Ok(Left { account: left.array_of("account")?, n: u32_of(left, "n")?, id: left.array_of("id")? }));
    let out = out.collect::<Result<Vec<_>, Failure>>()?;
    let given = if inputs.has("missed") { inputs.items("missed")? } else { Vec::new() };
    let secrets = given.iter().map(|one| Ok(Secret::copy_from(one.bytes("secret")?)?)).collect::<Result<Vec<Secret<32>>, Failure>>()?;
    let missed = given.iter().zip(&secrets).map(|(one, secret)| Ok(Missed { account: one.array_of("account")?, epoch: u32_of(*one, "epoch")?, secret }));
    let missed = missed.collect::<Result<Vec<_>, Failure>>()?;
    let group = names.as_ref().map(|names| GroupParts { out: &out, missed: &missed, names });
    let set = SetOf { of: epoch_of(inputs)?, cards: &cards, log: log_of(inputs)?, at: inputs.uint("at")?, group };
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
pub(super) fn known_lines(inputs: In<'_>) -> Result<Vec<KnownLine<'_>>, Failure> {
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

fn make_group_alert(inputs: In<'_>) -> Outcome {
    let card = inputs.bytes("card")?;
    let to = inputs.byte_items("to")?.into_iter().map(|card| Ok(Unchecked::decode(card)?.card)).collect::<Result<Vec<_>, Failure>>()?;
    let said = GroupAlert { chat: inputs.text("chat")?, id: inputs.array_of("id")?, words: inputs.text("words")?, card, to: &to, at: inputs.uint("at")? };
    let keys = keys_of(inputs, &Unchecked::decode(card)?.card.holder())?;
    let made = alert::make_group(&keys, &said, &mut Tape(inputs.bytes("random")?, 0))?;
    let parts = made.parts.iter().map(|(account, part)| Tree::Map(Out::new().bytes("account", account).bytes("part", part).0));
    Out::new().bytes("body", &made.body).tree("parts", Tree::Array(parts.collect())).done()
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

/// A group's member as a case gives them: an account, and for one who isn't among the people, their identity and card number.
fn member_known(member: In<'_>) -> Result<Option<Known>, Failure> {
    if member.has("identity") { known_of(member).map(Some) } else { Ok(None) }
}

fn open_alert(inputs: In<'_>) -> Outcome {
    let people = inputs.items("people")?.into_iter().map(known_of).collect::<Result<Vec<_>, _>>()?;
    let given = if inputs.has("groups") { inputs.items("groups")? } else { Vec::new() };
    let groups = given.into_iter().map(|group| {
        let members = group.items("members")?.into_iter().map(|member| Ok(GroupMember { account: member.array_of("account")?, known: member_known(member)? }));
        Ok(KnownGroup { chat: group.text("chat")?.into(), members: members.collect::<Result<Vec<_>, Failure>>()? })
    });
    let groups = groups.collect::<Result<Vec<_>, Failure>>()?;
    let said = alert::open(&alert_key_of(inputs)?, inputs.bytes("alert")?, &people, &groups, inputs.uint("now")?)?;
    Out::new().text("words", &said.words).bytes("from", &said.from).text("chat", &said.chat).bytes("id", &said.id).int("at", said.at)?.done()
}

fn seal_alert_keys(inputs: In<'_>) -> Outcome {
    let people = inputs.items("people")?.into_iter().map(|person| Ok(Person { known: known_of(person)?, name: person.text("name")? }));
    let people = people.collect::<Result<Vec<_>, Failure>>()?;
    let given = if inputs.has("groups") { inputs.items("groups")? } else { Vec::new() };
    let members = given.iter().map(|group| {
        let each = group.items("members")?.into_iter().map(|member| {
            let name = if member.has("name") { Some(member.text("name")?) } else { None };
            Ok(MemberItem { account: member.array_of("account")?, known: member_known(member)?, name })
        });
        each.collect::<Result<Vec<_>, Failure>>()
    });
    let members = members.collect::<Result<Vec<_>, Failure>>()?;
    let groups = given.iter().zip(&members).map(|(group, members)| Ok(GroupItem { chat: group.text("chat")?, name: group.text("name")?, members }));
    let groups = groups.collect::<Result<Vec<_>, Failure>>()?;
    let sealed = alert_keys::seal(&alert_key_of(inputs)?, inputs.bytes("pk")?, &people, &groups, &mut Tape(inputs.bytes("random")?, 0))?;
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
    let out = out.bytes("secret", key.expose()).tree("people", Tree::Array(people));
    if keys.expose_groups().is_empty() {
        return out.done();
    }
    let groups = keys.expose_groups().iter().map(|(group, name, names)| {
        let members = group.members.iter().zip(names).map(|(member, own)| {
            let mut one = Out::new().bytes("account", &member.account);
            if let Some(known) = &member.known {
                one = one.bytes("identity", &known.identity).int("rotations", known.number.rotations.into())?.int("n", known.number.n.into())?;
            }
            Ok(Tree::Map(own.iter().fold(one, |one, own| one.text("name", own)).0))
        });
        let members = members.collect::<Result<Vec<_>, Failure>>()?;
        Ok(Tree::Map(Out::new().text("chat", &group.chat).text("name", name).tree("members", Tree::Array(members)).0))
    });
    out.tree("groups", Tree::Array(groups.collect::<Result<Vec<_>, Failure>>()?)).done()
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
            let checks = if inputs.has("checks") { inputs.items("checks")? } else { Vec::new() };
            let checks = checks.into_iter().map(|check| Ok((u32_of(check, "epoch")?, check.array_of("check")?))).collect::<Result<Vec<_>, Failure>>()?;
            let opened = chat::open_set(&keys, epoch_of(inputs)?, inputs.bytes("set")?, inputs.bytes("card")?, &checks)?;
            let out = Out::new().bytes("secret", opened.secret.expose());
            if opened.missed.is_empty() {
                return out.done();
            }
            let missed =
                opened.missed.iter().map(|(epoch, secret)| Ok(Tree::Map(Out::new().int("epoch", (*epoch).into())?.bytes("secret", secret.expose()).0)));
            out.tree("missed", Tree::Array(missed.collect::<Result<Vec<_>, Failure>>()?)).done()
        }
        "check_key_set" => {
            // A case near the limit gives zero bytes to put after the set, so it stays small.
            let pad = if inputs.has("pad") { usize::try_from(inputs.uint("pad")?).map_err(|_| misuse("a pad that fits"))? } else { 0 };
            let set = [inputs.bytes("set")?, &alloc::vec![0; pad]].concat();
            members_out(&chat::check_key_set(epoch_of(inputs)?, &set, inputs.bytes("card")?)?).done()
        }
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
        "make_group_alert" => make_group_alert(inputs),
        "open_alert" => open_alert(inputs),
        "seal_alert_keys" => seal_alert_keys(inputs),
        "open_alert_keys" => open_alert_keys(inputs),
        _ => Err(misuse(alloc::format!("no chat operation `{operation}`"))),
    }
}
