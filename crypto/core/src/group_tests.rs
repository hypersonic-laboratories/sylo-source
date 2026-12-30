//! A group through its people's talk handles (crypto objects spec, rules 384 to 388): made, an invite opened and answered, a key set that hands
//! on what a joiner missed, the names checked against the log, a message that mentions someone, and the alert keys of a full phone.

use alloc::string::String;
use alloc::vec;
use alloc::vec::Vec;

use crate::alert::Known;
use crate::alert_keys::{self, GroupItem, MemberItem, Person};
use crate::b64u;
use crate::cbor::Value;
use crate::chat::{Epoch, LogPlace, RunPlace, check_key_set};
use crate::chat_log::verify_group_log;
use crate::chat_message::{NewMessage, Place};
use crate::error::Code;
use crate::group::{Hashed, Kind, MemberHash, Named, Names, PersonName};
use crate::hash::HASH_LEN;
use crate::object::{self, ObjectType};
use crate::talk::Number;
use crate::talk_handle::{NameKey, NewEntries, NewGroup, NewGroupAlert, NewGroupSet, NewMember, NewSet, Newest};
use crate::talk_handle_tests::{Friend, slices};
use crate::talk_tests::READY;
use crate::test_support::{Counter, ExtensionKey};

const NONE: RunPlace = RunPlace { seq: 0, run: [0; HASH_LEN] };

fn place_of(entry: &[u8]) -> LogPlace {
    let kind = if object::decode(ObjectType::ChatCard, entry).is_ok() { ObjectType::ChatCard } else { ObjectType::ChatMember };
    let decoded = object::decode(kind, entry).unwrap();
    LogPlace { n: u32::try_from(decoded.map.get("n").and_then(Value::as_int).unwrap()).unwrap(), id: decoded.id().unwrap() }
}

fn hashed(entry: &[u8], name: &str) -> Hashed {
    let decoded = object::decode(ObjectType::ChatMember, entry).unwrap();
    Hashed { n: place_of(entry).n, hash: decoded.map.get(name).and_then(Value::as_bytes).unwrap().try_into().unwrap() }
}

fn member_value(entry: &[u8], name: &str) -> Vec<u8> {
    object::decode(ObjectType::ChatMember, entry).unwrap().map.get(name).and_then(Value::as_bytes).unwrap().to_vec()
}

/// Ana makes the group, and reads its name and her own back.
fn begin(ana: &mut Friend, chat: &str, random: &mut Counter) -> (crate::talk_handle::MadeGroup, crate::chat_log::Log) {
    let lines = ana.account.line.clone();
    let line: Vec<&[u8]> = lines.iter().map(Vec::as_slice).collect();
    let new = NewGroup { chat, line: &line, name: "Book club", salt: [1; 16], me: "Ana", me_salt: [2; 16], at: READY };
    let made = ana.talk.make_group(&Newest { chain: &ana.chain, card: &ana.card }, &new, random).unwrap();
    let log = verify_group_log(chat, &slices(&made.entries), None, &[ana.known()]).unwrap();
    let group = log.group.clone().unwrap();
    let make_entry = made.entries.last().unwrap();
    assert_eq!((group.maker, group.members.len(), group.named), (ana.id(), 1, hashed(make_entry, "named")));
    let one = Epoch { chat, epoch: 1 };
    check_key_set(one, &made.set, &ana.card).unwrap();
    let mine = [MemberHash { account: ana.id(), hashed: hashed(make_entry, "me") }];
    let names = ana.talk.open_group_name(one, &made.set, &ana.card, &group.named, &mine).unwrap();
    assert_eq!((names.group.name.as_str(), names.people[0].named.name.as_str()), ("Book club", "Ana"));
    let own = ana
        .talk
        .open_member_name(chat, &ana.id(), group.named.n, &member_value(make_entry, "self"), &hashed(make_entry, "me").hash, NameKey::Epoch(1))
        .unwrap();
    assert_eq!(own.name, "Ana");
    (made, log)
}

#[test]
fn a_group_is_made_joined_keyed_named_and_mentioned() {
    let random = &mut Counter(31_000);
    let (mut ana, mut ben) = (Friend::new(random), Friend::new(random));
    let chat = String::from("g.") + &b64u::encode(&[5; 16]);
    let (made, log) = begin(&mut ana, &chat, random);
    let group = log.group.clone().unwrap();
    let make_entry = made.entries.last().unwrap();

    // Ana invites Ben, her contact, and brings his card.
    let title = Named { name: String::from("Book club"), salt: [1; 16], n: group.named.n };
    let first = ben.first();
    let invite = NewMember {
        chat: &chat,
        log: log.newest,
        kind: Kind::Invite,
        of: ben.id(),
        epoch: Some(1),
        invites: Some((&first, &ben.card)),
        group: Some(&title),
        me: None,
        invite: None,
        at: READY + 1,
    };
    let invited = ana.talk.make_member_entry(&ana.newest(), &invite, random).unwrap();
    let ben_line = ben.line();
    let brings = NewEntries { chat: &chat, newest: place_of(&invited), brings: Some(&ben.card), line: &ben_line, cut: NONE, other: None, at: READY + 1 };
    let brought = ana.talk.make_entries(&ana.newest(), &brings, random).unwrap();
    let mut entries = vec![invited.clone()];
    entries.extend(brought);
    let log = verify_group_log(&chat, &slices(&entries), Some(log), &[]).unwrap();
    let invite_n = place_of(&invited).n;
    assert_eq!(log.group.as_ref().unwrap().invited[0].account, ben.id());
    // The invite makes a set due, sealed to the members alone: every message after the invite is under an epoch Ben is handed later.
    let ana_name = PersonName { account: ana.id(), named: Named { name: String::from("Ana"), salt: [2; 16], n: hashed(make_entry, "me").n } };
    let alone = Names { group: title.clone(), people: vec![ana_name.clone()] };
    let two = Epoch { chat: &chat, epoch: 2 };
    let due = NewSet { of: two, others: &[], log: log.newest, at: READY + 1, group: Some(NewGroupSet { out: &[], missed: &[], names: &alone }) };
    let second = ana.talk.make_key_set(&Newest { chain: &ana.chain, card: &ana.card }, &due, random).unwrap();

    // Ben reads the name before he joins, and joins with his own.
    let shown = ben.talk.open_invite(&chat, invite_n, &member_value(&invited, "box"), &group.named).unwrap();
    assert_eq!(shown.name, "Book club");
    let join = NewMember {
        kind: Kind::Join,
        of: ben.id(),
        epoch: None,
        invites: None,
        group: None,
        me: Some(("Ben", [3; 16])),
        invite: Some(invite_n),
        log: log.newest,
        ..invite
    };
    let joined = ben.talk.make_member_entry(&ben.newest(), &join, random).unwrap();
    let log = verify_group_log(&chat, &[joined.as_slice()], Some(log), &[]).unwrap();
    let group = log.group.clone().unwrap();
    assert_eq!(group.members.len(), 2);
    let named_ben = ana
        .talk
        .open_member_name(
            &chat,
            &ben.id(),
            place_of(&joined).n,
            &member_value(&joined, "self"),
            &hashed(&joined, "me").hash,
            NameKey::Join { invite: invite_n, epoch: 1 },
        )
        .unwrap();
    assert_eq!(named_ben.name, "Ben");

    // The next set takes Ben in, hands him epoch 2, which came after his invite, and carries both names.
    let mut people = vec![ana_name.clone(), PersonName { account: ben.id(), named: named_ben.clone() }];
    people.sort_by_key(|person| person.account);
    let names = Names { group: title.clone(), people };
    let three = Epoch { chat: &chat, epoch: 3 };
    let missed = [(ben.id(), 2)];
    let set = NewSet { of: three, others: &[&ben.card], log: log.newest, at: READY + 2, group: Some(NewGroupSet { out: &[], missed: &missed, names: &names }) };
    let set = ana.talk.make_key_set(&Newest { chain: &ana.chain, card: &ana.card }, &set, random).unwrap();
    let second_check: [u8; HASH_LEN] = check_key_set(two, &second, &ana.card).unwrap().get("check").and_then(Value::as_bytes).unwrap().try_into().unwrap();
    assert_eq!(ben.talk.open_key_set(three, &set, &ana.card, &[]).err(), Some(Code::KeyMismatch), "a secret missed is held to its epoch's check");
    ben.talk.open_key_set(three, &set, &ana.card, &[(2, second_check)]).unwrap();
    let hashes: Vec<MemberHash> = group.members.iter().map(|member| MemberHash { account: member.account, hashed: member.name }).collect();
    let read = ben.talk.open_group_name(three, &set, &ana.card, &group.named, &hashes).unwrap();
    assert_eq!(read, names);
    let stale: Vec<MemberHash> =
        hashes.iter().map(|hash| if hash.account == ana.id() { MemberHash { hashed: Hashed { n: 99, ..hash.hashed }, ..*hash } } else { *hash }).collect();
    assert_eq!(ben.talk.open_group_name(three, &set, &ana.card, &group.named, &stale).err(), Some(Code::WrongName));
    // Ben now holds epoch 2, which he missed, and reads its names: Ana's alone, as it was sealed to her alone.
    let earlier = ben.talk.open_group_name(two, &second, &ana.card, &group.named, &hashes).unwrap();
    assert_eq!(earlier, alone);
    assert_eq!(
        ben.talk
            .open_member_name(
                &chat,
                &ana.id(),
                hashed(make_entry, "me").n,
                &member_value(make_entry, "self"),
                &hashed(make_entry, "me").hash,
                NameKey::Epoch(1)
            )
            .err(),
        Some(Code::WrongRecipient),
        "epoch 1 came before his invite"
    );

    mentions(&ana, &ben, three, log.newest, random);
}

/// Ben mentions Ana in a group's message, and can't mention himself (rule 388).
fn mentions(ana: &Friend, ben: &Friend, three: Epoch<'_>, log: LogPlace, random: &mut Counter) {
    // Ben mentions Ana.
    let mentions = [ana.id()];
    let says = NewMessage {
        of: three,
        id: [8; 16],
        count: 1,
        prev: [0; HASH_LEN],
        words: "Tuesday?",
        reply: None,
        seen: NONE,
        log,
        at: READY + 3,
        mentions: &mentions,
    };
    let sealed = ben.talk.seal_message(&ben.newest(), &says, random).unwrap();
    let opened = ana.talk.open_message(&Place { of: three, from: ben.id(), id: [8; 16] }, &sealed.envelope, &ben.card).unwrap();
    assert_eq!(opened.said.get("mentions"), Some(&Value::Array(vec![Value::bytes(&ana.id())])));
    let own = [ben.id()];
    assert_eq!(ben.talk.seal_message(&ben.newest(), &NewMessage { mentions: &own, ..says }, random).err(), Some(Code::InvalidObject));
}

#[test]
fn a_full_phones_alert_keys_fit_once_the_least_recent_groups_lose_their_members() {
    let random = &mut Counter(32_000);
    let ben = Friend::new(random);
    let key = ExtensionKey::new(random);
    let wide = "\u{1F33F}".repeat(64);
    let people: Vec<Person<'_>> = (0..1000_u32)
        .map(|at| {
            let mut account = [0; HASH_LEN];
            account[..4].copy_from_slice(&at.to_le_bytes());
            Person { known: Known { account, identity: [9; 32], number: Number { rotations: 0, n: 1 } }, name: &wide }
        })
        .collect();
    let chats: Vec<String> = (0..50_u8).map(|at| String::from("g.") + &b64u::encode(&[at; 16])).collect();
    let members: Vec<Vec<MemberItem<'_>>> = (0..50_u8)
        .map(|at| {
            (0..20_u8)
                .map(|one| {
                    let mut account = [0xff; HASH_LEN];
                    account[..2].copy_from_slice(&[at, one]);
                    MemberItem { account, known: Some(Known { account, identity: [7; 32], number: Number { rotations: 0, n: 1 } }), name: Some(&wide) }
                })
                .collect()
        })
        .collect();
    let groups = |kept: usize| -> Vec<GroupItem<'_>> {
        chats
            .iter()
            .zip(&members)
            .enumerate()
            .map(|(at, (chat, members))| GroupItem { chat, name: &wide, members: if at < kept { members } else { &[] } })
            .collect()
    };
    let seal = |kept: usize, random: &mut Counter| ben.talk.seal_alert_keys(&ben.newest(), &key.public(), &people, &groups(kept), random);
    assert_eq!(seal(50, random).err(), Some(Code::TooLarge), "at the maxima the item can't hold everything");
    // The app leaves out the members of the groups least recently active first, keeping each group's name, until it fits.
    let kept = (0..=50).rev().find(|kept| seal(*kept, random).is_ok()).unwrap();
    assert!(kept < 50);
    let sealed = seal(kept, random).unwrap();
    let (blind, point) = alert_keys::request(&sealed, random).unwrap();
    let opened = alert_keys::open(&blind, &sealed, &key.agree(&point)).unwrap();
    assert_eq!(opened.expose_groups().len(), 50);
    assert!(opened.expose_groups().iter().skip(kept).all(|(group, ..)| group.members.is_empty()));
}

#[test]
fn a_groups_alert_is_one_body_with_a_part_for_each_receiver_and_each_opens() {
    let random = &mut Counter(33_000);
    let (ana, ben, cy) = (Friend::new(random), Friend::new(random), Friend::new(random));
    let key = ExtensionKey::new(random);
    let chat = String::from("g.") + &b64u::encode(&[5; 16]);
    let to = [ben.card.as_slice(), cy.card.as_slice()];
    let new = NewGroupAlert { chat: &chat, id: [7; 16], words: "Tuesday?", to: &to, at: READY };
    let made = ana.talk.make_group_alert(&ana.newest(), &new, random).unwrap();
    assert_eq!(made.parts.iter().map(|(account, _)| *account).collect::<Vec<_>>(), [ben.id(), cy.id()]);
    // Each receiver's alert is their part and the one body, padded: Ben knows Ana as a contact, and Cy knows her by the group's log alone.
    let member = |friend: &Friend| MemberItem { account: friend.id(), known: None, name: None };
    let ana_known = Known { account: ana.id(), identity: *ana.chain.identity(), number: Number { rotations: 0, n: 1 } };
    for (at, (reader, people, ana_item)) in [
        (&ben, vec![Person { known: ana_known, name: "Ana Ruiz" }], member(&ana)),
        (&cy, Vec::new(), MemberItem { account: ana.id(), known: Some(ana_known), name: Some("Ana") }),
    ]
    .into_iter()
    .enumerate()
    {
        let members = [ana_item, member(&ben), member(&cy)];
        let groups = [GroupItem { chat: &chat, name: "Climbing", members: &members }];
        let sealed = reader.talk.seal_alert_keys(&reader.newest(), &key.public(), &people, &groups, random).unwrap();
        let (blind, point) = alert_keys::request(&sealed, random).unwrap();
        let keys = alert_keys::open(&blind, &sealed, &key.agree(&point)).unwrap();
        let whole = crate::alert::whole(made.parts[at].1.clone(), made.body.clone()).unwrap().unwrap();
        assert_eq!(whole.len(), crate::alert::ALERT_LEN);
        let shown = keys.open_alert(&whole, READY).unwrap();
        assert_eq!((shown.said.words.as_str(), shown.group.as_deref(), shown.said.from), ("Tuesday?", Some("Climbing"), ana.id()));
        assert_eq!((shown.name.as_deref(), shown.own), if at == 0 { (Some("Ana Ruiz"), false) } else { (Some("Ana"), true) });
        // The other receiver's part is sealed to them, not to this reader.
        let other = crate::alert::whole(made.parts[1 - at].1.clone(), made.body.clone()).unwrap().unwrap();
        assert_eq!(keys.open_alert(&other, READY).err(), Some(Code::WrongRecipient));
    }

    // Words too long for any alert are cut, so that the body fits beside every part.
    let long = "\u{1F33F}".repeat(400);
    let cut = ana.talk.make_group_alert(&ana.newest(), &NewGroupAlert { words: &long, ..new }, random).unwrap();
    assert!(cut.parts.iter().all(|(_, part)| crate::alert::whole(part.clone(), cut.body.clone()).unwrap().is_some()));
    // No receiver at all still makes the body, which the send carries.
    assert!(ana.talk.make_group_alert(&ana.newest(), &NewGroupAlert { to: &[], ..new }, random).unwrap().body.len() > 100);

    let direct = crate::chat::direct_chat(&ana.id(), &ben.id()).unwrap();
    let refused = |new: &NewGroupAlert<'_>, random: &mut Counter| ana.talk.make_group_alert(&ana.newest(), new, random).err();
    assert_eq!(refused(&NewGroupAlert { chat: &direct, ..new }, random), Some(Code::WrongChat), "a direct chat's alert is make_alert's");
    assert_eq!(refused(&NewGroupAlert { to: &[ana.card.as_slice()], ..new }, random), Some(Code::WrongAccount), "never the sender's own");
    assert_eq!(refused(&NewGroupAlert { to: &[ben.card.as_slice(), ben.card.as_slice()], ..new }, random), Some(Code::InvalidObject));
    let twenty = vec![ben.card.as_slice(); 20];
    assert_eq!(refused(&NewGroupAlert { to: &twenty, ..new }, random), Some(Code::TooLarge), "a group has 19 others at most");
}
