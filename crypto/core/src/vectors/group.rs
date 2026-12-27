//! A group's objects (crypto objects spec, rules 384 to 388) over the vectors' values: the member entry, the check of a group's log, and the
//! group's name and its members' own names. The shared operations its cases also use (a key set, a message, an alert) are [`super::chat`]'s.

use alloc::vec::Vec;

use super::peers::u32_of;
use super::{Failure, In, Out, Outcome, Tape, Tree, misuse, to_map};
use crate::chat_log::{self, Log};
use crate::group::{self, Hashed, MemberHash, Named, Names, PersonName};
use crate::kem::Recipient;
use crate::secret::Secret;
use crate::talk::{Holder, Keys, Number};

/// The operations this file runs.
pub(super) const OPERATIONS: [&str; 7] =
    ["make_member_entry", "verify_group_log", "seal_group_name", "open_group_name", "seal_member_name", "open_member_name", "join_key"];

fn holder_of(inputs: In<'_>) -> Result<Holder, Failure> {
    let number = Number { rotations: u32_of(inputs, "rotations")?, n: u32_of(inputs, "n")? };
    Ok(Holder { account: inputs.array_of("account")?, number })
}

fn salt_of(inputs: In<'_>) -> Result<[u8; group::SALT_LEN], Failure> {
    inputs.array_of("salt")
}

/// A name, its salt and its entry's number, as a case gives them.
fn named_of(inputs: In<'_>) -> Result<Named, Failure> {
    Ok(Named { name: inputs.text("name")?.into(), salt: salt_of(inputs)?, n: u32_of(inputs, "n")? })
}

fn names_of(inputs: In<'_>) -> Result<Names, Failure> {
    let people = inputs.items("people")?.into_iter().map(|person| Ok(PersonName { account: person.array_of("account")?, named: named_of(person)? }));
    Ok(Names { group: named_of(inputs)?, people: people.collect::<Result<Vec<_>, Failure>>()? })
}

/// A hash the log holds, named `name` in the case, and its entry's number.
fn hashed_of(inputs: In<'_>, name: &str) -> Result<Hashed, Failure> {
    Ok(Hashed { n: u32_of(inputs, "n")?, hash: inputs.array_of(name)? })
}

fn named_out(named: &Named) -> Result<Out, Failure> {
    Out::new().text("name", &named.name).bytes("salt", &named.salt).int("n", named.n.into())
}

fn seal_group_name(inputs: In<'_>) -> Outcome {
    let random = &mut Tape(inputs.bytes("random")?, 0);
    let sealed = if inputs.has("invite") {
        let card = crate::talk::Unchecked::decode(inputs.bytes("card")?)?.card;
        let join = Secret::copy_from(inputs.bytes("join")?)?;
        let (invite, account) = (u32_of(inputs, "invite")?, inputs.array_of("account")?);
        group::seal_invite_box(&card.public.pk, inputs.text("chat")?, invite, &account, &named_of(inputs)?, &join, random)?
    } else {
        group::seal_set_names(inputs.bytes("secret")?, inputs.text("chat")?, u32_of(inputs, "epoch")?, &names_of(inputs)?, random)?
    };
    Out::new().bytes("sealed", &sealed).done()
}

fn open_group_name(inputs: In<'_>) -> Outcome {
    let named = hashed_of(inputs.object("named")?, "named")?;
    if inputs.has("invite") {
        let reader = holder_of(inputs.object("reader")?)?;
        let keys = Keys::new(reader.account, reader.number, Secret::copy_from(inputs.bytes("talk")?)?, Secret::zeroed())?;
        let recipient: Recipient = keys.recipient()?;
        let opened = group::open_invite_box(&recipient, inputs.text("chat")?, u32_of(inputs, "invite")?, &reader.account, inputs.bytes("sealed")?, &named)?;
        return named_out(&opened.group)?.bytes("join", opened.join.expose()).done();
    }
    let people = inputs.items("people")?.into_iter().map(|person| Ok(MemberHash { account: person.array_of("account")?, hashed: hashed_of(person, "me")? }));
    let people = people.collect::<Result<Vec<_>, Failure>>()?;
    // The set itself: its names, and its `to`, the only accounts whose names count.
    let of = crate::chat::Epoch { chat: inputs.text("chat")?, epoch: u32_of(inputs, "epoch")? };
    let (sealed, to) = crate::chat::set_names(of, inputs.bytes("set")?, inputs.bytes("card")?)?;
    let opened = group::open_set_names(inputs.bytes("secret")?, of.chat, of.epoch, &sealed, &named, &people, &to)?;
    let people = opened.people.iter().map(|person| Ok(Tree::Map(named_out(&person.named)?.bytes("account", &person.account).0)));
    named_out(&opened.group)?.tree("people", Tree::Array(people.collect::<Result<Vec<_>, Failure>>()?)).done()
}

pub(super) fn run(operation: &str, inputs: In<'_>) -> Outcome {
    match operation {
        "make_member_entry" => {
            let said = to_map(inputs.0).ok_or_else(|| misuse("an entry holds no null"))?.without(&["signer", "talk"]);
            let signer = holder_of(inputs.object("signer")?)?;
            let keys = Keys::new(signer.account, signer.number, Secret::copy_from(inputs.bytes("talk")?)?, Secret::zeroed())?;
            Out::new().bytes("entry", &group::make_member(&keys, &said, &mut super::Steady)?).done()
        }
        "verify_group_log" => {
            let from =
                if inputs.has("from") { Some(Log::of_map(&to_map(inputs.object("from")?.0).ok_or_else(|| misuse("a log holds no null"))?)?) } else { None };
            let log = chat_log::verify_group_log(inputs.text("chat")?, &inputs.byte_items("entries")?, from, &super::chat::known_lines(inputs)?)?;
            Ok(log.to_map()?.iter().fold(Out::new(), |out, (name, value)| out.value(name, value)).0)
        }
        "seal_group_name" => seal_group_name(inputs),
        "open_group_name" => open_group_name(inputs),
        "seal_member_name" => {
            let (chat, of, n) = (inputs.text("chat")?, inputs.array_of("account")?, u32_of(inputs, "n")?);
            let random = &mut Tape(inputs.bytes("random")?, 0);
            let (sealed, me) = group::seal_self(inputs.bytes("secret")?, chat, &of, n, inputs.text("name")?, &salt_of(inputs)?, random)?;
            Out::new().bytes("sealed", &sealed).bytes("me", &me).done()
        }
        "open_member_name" => {
            let (chat, of, n) = (inputs.text("chat")?, inputs.array_of("account")?, u32_of(inputs, "n")?);
            let named = group::open_self(inputs.bytes("secret")?, chat, &of, n, inputs.bytes("sealed")?, &inputs.array_of("me")?)?;
            Out::new().text("name", &named.name).bytes("salt", &named.salt).done()
        }
        "join_key" => {
            let join = group::join_key(inputs.text("chat")?, u32_of(inputs, "n")?, inputs.bytes("secret")?)?;
            Out::new().bytes("join", join.expose()).done()
        }
        _ => Err(misuse(alloc::format!("no group operation `{operation}`"))),
    }
}
