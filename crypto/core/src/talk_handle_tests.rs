//! Two people's chat through their talk handles (crypto objects spec, rules 374 and 377 to 382), from its first entries to an alert, and what a
//! handle refuses.

use alloc::format;
use alloc::string::String;
use alloc::vec;
use alloc::vec::Vec;

use crate::cbor::{Map, Value};
use crate::chain::Chain;
use crate::chat::{Epoch, LogPlace, RunPlace, check_key_set, direct_chat, run_after};
use crate::chat_log::{self, ENTRY_LIMIT, KnownLine, Log, RUN_LIMIT, verify_entries};
use crate::chat_message::{self, NewMessage, Place, verify_removal};
use crate::error::Code;
use crate::hash::HASH_LEN;
use crate::line::Statement;
use crate::object::{self, ObjectType};
use crate::peers_tests::Lined;
use crate::random::Random;
use crate::talk;
use crate::talk_handle::{NewAlert, NewEntries, NewSet, Newest, Talk};
use crate::talk_tests::{READY, rotate, talker};
use crate::test_support::{Counter, ExtensionKey};

const NONE: RunPlace = RunPlace { seq: 0, run: [0; HASH_LEN] };
const NO_ENTRY: LogPlace = LogPlace { n: 0, id: [0; HASH_LEN] };

/// A person with a talk handle, and what a device keeps beside it.
pub(crate) struct Friend {
    pub(crate) account: Lined,
    pub(crate) chain: Chain,
    pub(crate) card: Vec<u8>,
    pub(crate) talk: Talk,
}

impl Friend {
    pub(crate) fn new(random: &mut dyn Random) -> Self {
        Self::of(talker(random), 1, random)
    }

    fn of(account: Lined, n: u32, random: &mut dyn Random) -> Self {
        let chain = account.chain();
        let made = talk::make(account.phone.device.root(), &chain, n, READY, random).unwrap();
        Self { account, chain, card: made.card, talk: Talk::new(made.keys) }
    }

    pub(crate) fn id(&self) -> [u8; HASH_LEN] {
        *self.chain.account()
    }

    pub(crate) fn newest(&self) -> Newest<'_> {
        Newest { chain: &self.chain, card: &self.card }
    }

    pub(crate) fn line(&self) -> Vec<&[u8]> {
        self.account.line.iter().map(Vec::as_slice).collect()
    }

    pub(crate) fn first(&self) -> [u8; HASH_LEN] {
        Statement::decode(&self.account.line[0]).unwrap().id
    }

    /// Their line as their own device or a contact of theirs knows it, to its newest statement.
    pub(crate) fn known(&self) -> KnownLine<'_> {
        let newest = Statement::decode(self.account.line.last().unwrap()).unwrap();
        KnownLine { account: self.id(), first: self.first(), statement: Some((newest.n, newest.id)), lead: Vec::new() }
    }
}

/// Two people and the log of their chat, which the first of them opened.
struct Pair {
    ana: Friend,
    ben: Friend,
    chat: String,
    log: Log,
}

pub(crate) fn slices(entries: &[Vec<u8>]) -> Vec<&[u8]> {
    entries.iter().map(Vec::as_slice).collect()
}

fn pair(random: &mut dyn Random) -> Pair {
    let (ana, ben) = (Friend::new(random), Friend::new(random));
    let chat = direct_chat(&ana.id(), &ben.id()).unwrap();
    let line = ana.line();
    let own = NewEntries { chat: &chat, newest: NO_ENTRY, brings: None, line: &line, cut: NONE, other: Some(ben.first()), at: READY };
    let opens = ana.talk.make_entries(&ana.newest(), &own, random).unwrap();
    let log = verify_entries(&chat, &slices(&opens), None, &[]).unwrap();
    let line = ben.line();
    let brings = NewEntries { newest: log.newest, brings: Some(&ben.card), line: &line, other: None, ..own };
    let brought = ana.talk.make_entries(&ana.newest(), &brings, random).unwrap();
    let log = verify_entries(&chat, &slices(&brought), Some(log), &[ana.known(), ben.known()]).unwrap();
    Pair { ana, ben, chat, log }
}

fn saying<'a>(of: Epoch<'a>, words: &'a str, log: LogPlace) -> NewMessage<'a> {
    NewMessage { of, id: [7; 16], count: 1, prev: [0; HASH_LEN], words, reply: None, seen: NONE, log, at: READY + 1, mentions: &[] }
}

#[test]
fn two_people_open_a_chat_write_take_back_and_alert() {
    let random = &mut Counter(9200);
    let Pair { mut ana, mut ben, chat, log } = pair(random);
    assert_eq!((log.newest.n, log.people.len()), (2, 2));
    assert_eq!(Log::of_map(&log.to_map().unwrap()).unwrap(), log, "what a device keeps of a log is all of it");
    let of = Epoch { chat: &chat, epoch: 1 };

    let set = NewSet { of, others: &[&ben.card], log: log.newest, at: READY, group: None };
    let set = ana.talk.make_key_set(&Newest { chain: &ana.chain, card: &ana.card }, &set, random).unwrap();
    let says = check_key_set(of, &set, &ana.card).unwrap();
    assert_eq!(says.get("epoch"), Some(&Value::Int(1)));
    assert_eq!(check_key_set(of, &set, &ben.card).err(), Some(Code::UnknownKey));

    let place = Place { of, from: ana.id(), id: [7; 16] };
    let sealed = ana.talk.seal_message(&ana.newest(), &saying(of, "See you at 7?", log.newest), random).unwrap();
    assert_eq!(ben.talk.open_message(&place, &sealed.envelope, &ana.card).err(), Some(Code::WrongRecipient), "before the set is opened");
    ben.talk.open_key_set(of, &set, &ana.card, &[]).unwrap();
    let message = ben.talk.open_message(&place, &sealed.envelope, &ana.card).unwrap();
    assert_eq!(message.said.get("words"), Some(&Value::text("See you at 7?")));
    assert_eq!(message.hash, sealed.hash);
    // What the reader reports is the signed message, which anyone checks with the card alone.
    let (said, signed) = chat_message::check(&message.signed, &ana.card, Some(ana.chain.identity())).unwrap();
    assert_eq!((said, signed), (message.said, Some(true)));

    let run = run_after(&chat, &[0; HASH_LEN], 1, &sealed.hash).unwrap();
    let holder = talk::Holder { account: ana.id(), number: ana.talk.number() };
    assert_eq!(log.card_good(&holder, &RunPlace { seq: 1, run }, &[], &[ana.known()]), Ok(()));
    let stranger = KnownLine { first: ben.first(), statement: None, ..ana.known() };
    assert_eq!(log.card_good(&holder, &RunPlace { seq: 1, run }, &[], &[stranger]), Ok(()), "what an earlier check bore out stays so");

    let removal = ana.talk.make_removal(&ana.newest(), &chat, &[7; 16], READY + 2, random).unwrap();
    assert_eq!(verify_removal(&removal, &chat, &ana.id(), &ana.card), Ok([7; 16]));

    let alert = NewAlert { chat: &chat, id: [7; 16], words: "See you at 7?", to: &ben.card, at: READY + 1 };
    assert_eq!(ana.talk.make_alert(&ana.newest(), &alert, random).unwrap().len(), crate::alert::ALERT_LEN);
}

#[test]
fn a_handle_signs_and_seals_under_its_accounts_newest_card_alone() {
    let random = &mut Counter(9300);
    let Pair { mut ana, ben, chat, log } = pair(random);
    let of = Epoch { chat: &chat, epoch: 1 };
    let set = NewSet { of, others: &[&ben.card], log: log.newest, at: READY, group: None };
    let made = ana.talk.make_key_set(&Newest { chain: &ana.chain, card: &ana.card }, &set, random).unwrap();
    let sealed = ana.talk.seal_message(&ana.newest(), &saying(of, "K", log.newest), random).unwrap();

    // Another device made the next keys: this handle opens what is there and signs nothing more, in any call.
    let next = talk::make(ana.account.phone.device.root(), &ana.chain, 2, READY, random).unwrap();
    let alert = NewAlert { chat: &chat, id: [7; 16], words: "K", to: &ben.card, at: READY };
    let line = ben.line();
    let own = NewEntries { chat: &chat, newest: log.newest, brings: None, line: &line, cut: NONE, other: None, at: READY };
    let phone = ExtensionKey::new(random).public();
    let every = |talk: &mut Talk, newest: &Newest<'_>, random: &mut dyn Random| {
        [
            talk.make_key_set(newest, &set, random).err(),
            talk.seal_message(newest, &saying(of, "K", log.newest), random).err(),
            talk.make_removal(newest, &chat, &[7; 16], READY, random).err(),
            talk.make_entries(newest, &own, random).err(),
            talk.make_alert(newest, &alert, random).err(),
            talk.seal_alert_keys(newest, &phone, &[], &[], random).err(),
        ]
    };
    let refused = |code: Code| [Some(code); 6];
    assert_eq!(every(&mut ana.talk, &Newest { chain: &ana.chain, card: &next.card }, random), refused(Code::UnknownKey));
    assert_eq!(every(&mut ana.talk, &Newest { chain: &ana.chain, card: &ben.card }, random), refused(Code::WrongAccount));
    assert_eq!(every(&mut ana.talk, &Newest { chain: &ben.chain, card: &ben.card }, random), refused(Code::UnknownKey), "another account's chain and card");
    let place = Place { of, from: ana.id(), id: [7; 16] };
    assert!(ana.talk.open_message(&place, &sealed.envelope, &ana.card).is_ok());
    assert!(ana.talk.open_key_set(of, &made, &ana.card, &[]).is_ok());

    // A lock-out ends every handle from before it, whatever card its device still has.
    let mut account = talker(random);
    let before = talk::make(account.phone.device.root(), &account.chain(), 1, READY, random).unwrap();
    rotate(&mut account, READY + 1, random);
    let (chain, mut old) = (account.chain(), Talk::new(before.keys));
    assert_eq!(every(&mut old, &Newest { chain: &chain, card: &before.card }, random), refused(Code::OldIdentity));
}

#[test]
fn a_handle_keeps_one_secret_for_an_epoch_and_shows_none() {
    let random = &mut Counter(9400);
    let Pair { mut ana, mut ben, chat, log } = pair(random);
    let of = Epoch { chat: &chat, epoch: 1 };
    // Both make the first set; the chat takes Ben's, and Ana's device opens it in the place of its own.
    let hers = NewSet { of, others: &[&ben.card], log: log.newest, at: READY, group: None };
    let _lost = ana.talk.make_key_set(&Newest { chain: &ana.chain, card: &ana.card }, &hers, random).unwrap();
    let his = NewSet { others: &[&ana.card], ..hers };
    let taken = ben.talk.make_key_set(&Newest { chain: &ben.chain, card: &ben.card }, &his, random).unwrap();
    ana.talk.open_key_set(of, &taken, &ben.card, &[]).unwrap();
    let sealed = ana.talk.seal_message(&ana.newest(), &saying(of, "K", log.newest), random).unwrap();
    assert!(ben.talk.open_message(&Place { of, from: ana.id(), id: [7; 16] }, &sealed.envelope, &ana.card).is_ok());
    // A set it can't open takes nothing away.
    assert_eq!(ana.talk.open_key_set(Epoch { epoch: 2, ..of }, &taken, &ben.card, &[]).err(), Some(Code::WrongChat));
    assert!(ana.talk.seal_message(&ana.newest(), &saying(of, "K", log.newest), random).is_ok());
    let next = Epoch { epoch: 2, ..of };
    assert_eq!(ana.talk.seal_message(&ana.newest(), &saying(next, "K", log.newest), random).err(), Some(Code::WrongRecipient));
    assert_eq!(format!("{:?}", ana.talk), "Talk { number: Number { rotations: 0, n: 1 }, chats: 1, .. }");
    assert_eq!(ana.talk.make_key_set(&Newest { chain: &ana.chain, card: &ana.card }, &NewSet { others: &[], ..hers }, random).err(), Some(Code::WrongAccount));
}

#[test]
fn an_entry_is_its_makers_own_or_brings_the_other_person() {
    let random = &mut Counter(9500);
    let Pair { ana, ben, chat, log } = pair(random);
    let own = NewEntries { chat: &chat, newest: log.newest, brings: Some(&ana.card), line: &[], cut: NONE, other: None, at: READY };
    assert_eq!(ana.talk.make_entries(&ana.newest(), &own, random).err(), Some(Code::WrongAccount), "nobody brings themselves");
    let joins = NewEntries { brings: None, other: Some(ana.first()), ..own };
    let joined = ben.talk.make_entries(&ben.newest(), &joins, random).unwrap();
    let log = verify_entries(&chat, &slices(&joined), Some(log), &[]).unwrap();
    let person = log.people.iter().find(|person| person.account == ben.id()).unwrap();
    let [line] = person.lines.as_slice() else { panic!("one line") };
    assert_eq!((line.cards.len(), line.cards[0].step, line.held, person.other), (1, chat_log::Step::Own, Some(1), Some(ana.first())));
}

#[test]
fn a_kept_log_of_another_form_is_refused() {
    let random = &mut Counter(9550);
    let Pair { log, .. } = pair(random);
    let kept = |change: fn(&mut chat_log::Person)| {
        let mut log = log.clone();
        change(&mut log.people[0]);
        Log::of_map(&log.to_map().unwrap()).err()
    };
    assert_eq!(kept(|_| ()), None);
    for change in [
        |person: &mut chat_log::Person| person.lines.clear(),
        |person: &mut chat_log::Person| person.lines[0].cards.clear(),
        |person: &mut chat_log::Person| person.lines[0].ids.clear(),
        |person: &mut chat_log::Person| person.lines[0].held = Some(2),
        |person: &mut chat_log::Person| person.lines[0].cards[0].statement = (0, [7; HASH_LEN]),
        |person: &mut chat_log::Person| person.lines[0].cards[0].statement.0 = 0,
    ] {
        assert_eq!(kept(change), Some(Code::InvalidObject));
    }
    // A line that isn't the last may have no card left: its person's own entry took it along when their line started over.
    let moved = kept(|person| person.lines.insert(0, chat_log::Line { ids: Vec::from([[7; HASH_LEN]]), held: None, cards: Vec::new() }));
    assert_eq!(moved, None);
}

#[test]
fn a_line_of_any_length_a_backend_keeps_fits_in_one_run() {
    let random = &mut Counter(9600);
    let ana = Friend::new(random);
    // As many bytes of statements as a backend keeps for an account (1048576): in the longest there are, in short ones, and in a length that
    // leaves an entry as empty as one gets.
    for (len, count) in [(2048, 512), (300, 3495), (1435, 730)] {
        let statements = vec![vec![7_u8; len]; count];
        let line = slices(&statements);
        // A direct chat's: from change `groups` an entry in a group gives no `other` (rule 385).
        let chat = direct_chat(&ana.id(), &[1; HASH_LEN]).unwrap();
        let new = NewEntries { chat: &chat, newest: NO_ENTRY, brings: None, line: &line, cut: NONE, other: Some([9; 32]), at: READY };
        let entries = ana.talk.make_entries(&ana.newest(), &new, random).unwrap();
        assert!(entries.len() <= 184, "{len}: {} entries", entries.len());
        let mut newest = NO_ENTRY;
        let mut carried = 0;
        for (at, entry) in entries.iter().enumerate() {
            assert!(entry.len() <= ENTRY_LIMIT);
            let decoded = object::decode(ObjectType::ChatCard, entry).unwrap();
            let (body, last) = (&decoded.map, at + 1 == entries.len());
            assert_eq!((body.contains("card"), body.contains("more"), body.contains("other")), (last, !last, last));
            assert_eq!(body.get("prev"), Some(&Value::bytes(&newest.id)));
            let holds: usize = body.get("line").and_then(Value::as_array).unwrap().iter().filter_map(Value::as_bytes).map(<[u8]>::len).sum();
            assert!(last || carried + holds == statements.len() * len || holds >= 5740, "{len}: an entry of {holds} bytes of statements");
            carried += holds;
            newest = LogPlace { n: newest.n + 1, id: decoded.id().unwrap() };
        }
        assert_eq!(carried, statements.len() * len);
    }
    let endless = vec![vec![7_u8; 2600]; 3 * RUN_LIMIT];
    let new = NewEntries { chat: "g.AAAAAAAAAAAAAAAAAAAAAA", newest: NO_ENTRY, brings: None, line: &slices(&endless), cut: NONE, other: None, at: READY };
    assert_eq!(ana.talk.make_entries(&ana.newest(), &new, random).err(), Some(Code::EntryBroken));
}

#[test]
fn a_run_of_192_entries_counts_and_one_of_193_does_not() {
    let random = &mut Counter(9700);
    let account = talker(random);
    let made = talk::make(account.phone.device.root(), &account.chain(), 1, READY, random).unwrap();
    // A direct chat's: from change `groups` a group's log is `verify_group_log`'s alone.
    let named = direct_chat(account.chain().account(), &[1; HASH_LEN]).unwrap();
    let chat = named.as_str();
    let mut entry = |newest: LogPlace, line: &[Vec<u8>], ends: bool| {
        let line = Value::Array(line.iter().map(|statement| Value::bytes(statement)).collect());
        let said = Map::new()
            .with("chat", Value::text(chat))
            .and_then(|said| said.with("n", Value::Int(i64::from(newest.n) + 1)))
            .and_then(|said| said.with("prev", Value::bytes(&newest.id)))
            .and_then(|said| said.with("step", Value::text("own")))
            .and_then(|said| said.with("of", Value::bytes(account.chain().account())))
            .and_then(|said| said.with("line", line))
            .and_then(|said| said.with("at", Value::Int(1)))
            .unwrap();
        let said = if ends {
            said.with("card", Value::bytes(&made.card)).and_then(|said| said.with("cut", NONE.to_value().unwrap())).unwrap()
        } else {
            said.with("more", Value::Bool(true)).unwrap()
        };
        chat_log::make_entry(&made.keys, &said, random).unwrap()
    };
    for (most, taken) in [(RUN_LIMIT, None), (RUN_LIMIT + 1, Some(Code::EntryBroken))] {
        let (mut entries, mut newest) = (Vec::new(), NO_ENTRY);
        for at in 1..=most {
            let made = entry(newest, if at == 1 { &account.line } else { &[] }, at == most);
            newest = LogPlace { n: newest.n + 1, id: object::decode(ObjectType::ChatCard, &made).unwrap().id().unwrap() };
            entries.push(made);
        }
        assert_eq!(verify_entries(chat, &slices(&entries), None, &[]).err(), taken);
    }
}
