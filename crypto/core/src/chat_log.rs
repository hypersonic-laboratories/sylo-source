//! A chat's log (crypto objects spec, rule 381): numbered, signed card entries, each naming the one before, which prove who wrote what. An entry
//! carries a person's talk card and the statements of their line that lead to the identity it is signed by. So whoever reads a chat takes no
//! server's word for whose card a message was signed under, nor for which was the last message a card signed.

use alloc::string::String;
use alloc::vec::Vec;

use crate::cbor::{self, Map, Value};
use crate::chat::{LogPlace, RunPlace, check_run_place, check_signature, exact, is_group, is_name, is_theirs, run_after};
use crate::check::{
    MAX_U32, array_of, bytes_of, check_ext, invalid, is_bytes, is_bytes_in, is_int, is_time, members, optional_array_of, strictly_increasing, text_of,
    time_value, u32_of,
};
use crate::error::{Code, Result};
use crate::group::{GROUP_MOST, Group, Hashed, INVITE_LASTS, Invited, Kind, Member};
use crate::hash::HASH_LEN;
use crate::line::Statement;
use crate::make::sign_object_of;
use crate::object::{self, Decoded, ObjectType};
use crate::random::Random;
use crate::sign::SigningKey;
use crate::talk::{Card, Holder, Keys, Unchecked, is_number};

/// The longest a card entry may be (rule 49).
pub const ENTRY_LIMIT: usize = 8192;
/// The most entries a run of `more` may have, the one that ends it counted (rule 381).
pub const RUN_LIMIT: usize = 192;
/// The longest a talk card may be (rule 49).
const CARD_LIMIT: usize = 2048;
/// What a signed object has beside its body's bytes (rule 46): a map's head, the two names, the body's head of 3 bytes and the signature.
const SIGNED_EXTRA: usize = 1 + 5 + 3 + 4 + 2 + 64;

/// Rule 381's members of an entry's body.
pub(crate) fn check_entry(body: &Map) -> Result<()> {
    members(body, &["v", "type", "chat", "n", "prev", "step", "of", "line", "at"], &["card", "more", "cut", "other", "by", "ext"])?;
    invalid(is_name(body.get("chat")) && is_int(body.get("n"), 1, MAX_U32) && is_bytes(body.get("of"), HASH_LEN) && is_time(body.get("at")))?;
    let prev = array_of::<HASH_LEN>(body, "prev").map_err(|_| Code::InvalidObject)?;
    invalid(!is_int(body.get("n"), 1, 1) || prev == [0; HASH_LEN])?;
    let brought = !Step::named(body)?.is_own();
    invalid(body.get("line").and_then(Value::as_array).is_some_and(|line| line.iter().all(|item| item.as_bytes().is_some())))?;
    let more = body.contains("more");
    invalid(!more || body.get("more").and_then(Value::as_bool) == Some(true))?;
    invalid(["card", "cut"].iter().all(|name| body.contains(name) != more))?;
    if !more {
        invalid(is_bytes_in(body.get("card"), 1, CARD_LIMIT))?;
        check_run_place(body.get("cut"))?;
    }
    invalid(body.contains("by") == brought)?;
    if brought {
        let by = exact(body.get("by"), &["account", "rotations", "n"])?;
        invalid(is_bytes(by.get("account"), HASH_LEN) && is_number(by) && by.get("account") != body.get("of"))?;
    }
    invalid(!body.contains("other") || (!brought && !more && is_bytes(body.get("other"), HASH_LEN) && !is_group(body.get("chat"))))?;
    check_ext(body)
}

/// Whose device wrote an entry.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Step {
    /// One of the account the entry is about.
    Own,
    /// One of the other person's.
    Brought,
}

impl Step {
    const fn name(self) -> &'static str {
        match self {
            Self::Own => "own",
            Self::Brought => "brought",
        }
    }

    const fn is_own(self) -> bool {
        matches!(self, Self::Own)
    }

    fn named(map: &Map) -> Result<Self> {
        let name = map.get("step").and_then(Value::as_text);
        [Self::Own, Self::Brought].into_iter().find(|step| Some(step.name()) == name).ok_or(Code::InvalidObject)
    }
}

/// A person's card in the log.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Taken {
    /// The card's bytes.
    pub bytes: Vec<u8>,
    /// What it says.
    pub card: Card,
    /// Who put it in. A person's own entry takes the place of one brought with the same card.
    pub step: Step,
    /// Where what the person's card before it signed ends.
    pub cut: RunPlace,
    /// The number and the id of the statement of its line it stands at.
    pub statement: (u32, [u8; HASH_LEN]),
}

/// A line of a person's, as their entries carry it: their first, or one that started over.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Line {
    /// The ids of its statements here, from number 0.
    pub ids: Vec<[u8; HASH_LEN]>,
    /// The highest number a reader bore out: its own line, or the one it knows of the person, has the same statement there. None for a line nobody
    /// vouched for, which counts for the log's numbers alone.
    pub held: Option<u32>,
    /// The cards that came with it, the newest last. Only a line that isn't the person's last may have none: their own entry took its one card along.
    pub cards: Vec<Taken>,
}

/// What the log says of one person.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Person {
    /// The account id.
    pub account: [u8; HASH_LEN],
    /// The last statement of their line now, whole.
    pub last: Vec<u8>,
    /// Their lines, the one they have now last.
    pub lines: Vec<Line>,
    /// The first id of the other person's line, as their own newest entry that gives one has it: only from their line now, under the identity it has
    /// now, and only when the reader bore that line out.
    pub other: Option<[u8; HASH_LEN]>,
}

/// What a check of a chat's entries gives (rule 381, operation `verify_card_entries`): what a reader keeps, and goes on from.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Log {
    /// The chat's name.
    pub chat: String,
    /// The newest entry: number 0 and zero bytes for none.
    pub newest: LogPlace,
    /// The people with an entry here, in the order of their account ids.
    pub people: Vec<Person>,
    /// A group's: who is in it at the newest entry (rule 385). None for a direct chat, and for a group's log with no entry yet.
    pub group: Option<Group>,
}

impl Log {
    /// The log of a chat with no entry yet.
    fn empty(chat: &str) -> Self {
        Self { chat: String::from(chat), newest: LogPlace { n: 0, id: [0; HASH_LEN] }, people: Vec::new(), group: None }
    }

    fn person(&self, account: &[u8; HASH_LEN]) -> Option<&Person> {
        self.people.iter().find(|person| person.account == *account)
    }

    /// The person of `account`, who may have nothing here yet.
    fn person_mut(&mut self, account: &[u8; HASH_LEN]) -> Result<&mut Person> {
        let at = self.people.binary_search_by_key(account, |person| person.account).unwrap_or_else(|at| {
            self.people.insert(at, Person { account: *account, last: Vec::new(), lines: Vec::new(), other: None });
            at
        });
        self.people.get_mut(at).ok_or(Code::Internal)
    }

    /// The log as a map, for whoever keeps it. Every byte of it is public to the chat's people.
    ///
    /// # Errors
    /// [`Code::Internal`] only on a builder bug.
    pub fn to_map(&self) -> Result<Map> {
        let people = self.people.iter().map(|person| {
            let map = Map::new()
                .with("account", Value::bytes(&person.account))?
                .with("last", Value::bytes(&person.last))?
                .with("lines", Value::Array(person.lines.iter().map(Line::to_value).collect::<Result<_>>()?))?;
            Ok(Value::Map(person.other.iter().try_fold(map, |map, other| map.with("other", Value::bytes(other)))?))
        });
        let map = Map::new()
            .with("chat", Value::text(&self.chat))?
            .with("n", Value::Int(i64::from(self.newest.n)))?
            .with("id", Value::bytes(&self.newest.id))?
            .with("accounts", Value::Array(people.collect::<Result<_>>()?))?;
        match &self.group {
            Some(group) => map.with("group", group.to_value()?),
            None => Ok(map),
        }
    }

    /// The log a reader kept as [`Log::to_map`] gave it. It was checked then, so only its form is read here.
    ///
    /// # Errors
    /// [`Code::InvalidObject`] for a map of another form.
    pub fn of_map(map: &Map) -> Result<Self> {
        Self::read(map).map_err(|_| Code::InvalidObject)
    }

    /// The same, with whichever code its members are refused with.
    fn read(map: &Map) -> Result<Self> {
        members(map, &["chat", "n", "id", "accounts"], &["group"])?;
        invalid(is_name(map.get("chat")) && (!map.contains("group") || is_group(map.get("chat"))))?;
        let people = items(map, "accounts", Person::of)?;
        invalid(strictly_increasing(&people.iter().map(|person| person.account).collect::<Vec<_>>()))?;
        let group = map.get("group").map(Group::of_value).transpose()?;
        Ok(Self { chat: text_of(map, "chat")?, newest: LogPlace::of(map)?, people, group })
    }

    /// Whether a message of `chat` was signed while the card it names was its sender's (rule 381, operation `card_good`), for a reader that knows
    /// the lines `known` today. `after` has the SHA-256 of each envelope from the message after it to the furthest cut of the cards that came later,
    /// on this line or on others that were borne out; where none came later it isn't read.
    ///
    /// # Errors
    /// The codes of a known line; [`Code::UnknownKey`] for a card that isn't in the log; [`Code::StaleLine`] for a line that ends before the statement
    /// the reader holds, with nothing that leads there; [`Code::CardVoid`] for a card the reader can't bear out, for a message past any of those cuts,
    /// and for one that isn't among those each cut's running hash is of.
    pub fn card_good(&self, holder: &Holder, message: &RunPlace, after: &[[u8; HASH_LEN]], known: &[KnownLine<'_>]) -> Result<()> {
        let told = known.iter().map(Told::of).collect::<Result<Vec<_>>>()?;
        let mut person = self.person(&holder.account).cloned().ok_or(Code::UnknownKey)?;
        let (refused, _) = person.bear_out(&told);
        let last = person.lines.len().saturating_sub(1);
        let cards = person.lines.iter().enumerate().flat_map(|(at, line)| line.cards.iter().map(move |taken| (at, line, taken)));
        let mut from = cards.skip_while(|(.., taken)| taken.card.holder() != *holder);
        let (at, line, taken) = from.next().ok_or(Code::UnknownKey)?;
        if refused == Some(Code::StaleLine) {
            return Err(Code::StaleLine);
        }
        // What a line says past the statement the reader heard of last may be the next it hears, but not once the line ended or left the one it knows.
        let ended = at != last || refused.is_some();
        if line.held.is_none_or(|held| ended && taken.statement.0 > held) {
            return Err(Code::CardVoid);
        }
        // Every later cut has to hold the message, not the next alone: a false card before the true one would let more through than none.
        let cuts = from.filter(|(_, line, _)| line.held.is_some()).map(|(.., later)| later.cut).collect::<Vec<_>>();
        if cuts.is_empty() {
            return Ok(());
        }
        let holding = |at: &RunPlace| cuts.iter().filter(|cut| *cut == at).count();
        let mut at = *message;
        let mut here = holding(&at);
        let mut holds = here;
        for envelope in after {
            at.seq = at.seq.checked_add(1).ok_or(Code::CardVoid)?;
            at.run = run_after(&self.chat, &at.run, at.seq, envelope)?;
            here = holding(&at);
            holds = holds.saturating_add(here);
        }
        if here > 0 && holds == cuts.len() { Ok(()) } else { Err(Code::CardVoid) }
    }
}

/// The array `name` of a kept log's map, each item read by `of`.
fn items<T>(map: &Map, name: &str, of: fn(&Value) -> Result<T>) -> Result<Vec<T>> {
    map.get(name).and_then(Value::as_array).ok_or(Code::InvalidObject)?.iter().map(of).collect()
}

impl Taken {
    fn to_value(&self) -> Result<Value> {
        let (n, id) = self.statement;
        let map = Map::new().with("card", Value::bytes(&self.bytes))?.with("step", Value::text(self.step.name()))?;
        Ok(Value::Map(map.with("cut", self.cut.to_value()?)?.with("statement", LogPlace { n, id }.to_value()?)?))
    }

    fn of(value: &Value) -> Result<Self> {
        let taken = exact(Some(value), &["card", "step", "cut", "statement"])?;
        check_run_place(taken.get("cut"))?;
        let bytes = bytes_of(taken, "card")?;
        let card = Unchecked::decode(bytes)?.card;
        let LogPlace { n, id } = LogPlace::of(exact(taken.get("statement"), &["n", "id"])?)?;
        Ok(Self { bytes: bytes.to_vec(), card, step: Step::named(taken)?, cut: RunPlace::of(taken.get("cut"))?, statement: (n, id) })
    }

    /// Whether `taken` is this card, a person's newest here, once more and for one of the two reasons to carry it again: `false` for a newer card.
    /// `other` is what the entry gives of the other person, and `known` what the entries before gave.
    fn comes_again(&self, taken: &Self, other: Option<&[u8; HASH_LEN]>, known: Option<&[u8; HASH_LEN]>) -> Result<bool> {
        if taken.card.number > self.card.number {
            return Ok(false);
        }
        if !taken.step.is_own() || taken.bytes != self.bytes {
            return Err(Code::StaleCard);
        }
        broken(match self.step {
            // Its own entry in the place of one brought, whose cut it only ever lowers.
            Step::Brought => taken.cut.seq <= self.cut.seq,
            // The two linked again, so the other person's line has another first id than this person's entry before said.
            Step::Own => other.is_some() && other != known && taken.cut == self.cut,
        })?;
        Ok(true)
    }
}

impl Line {
    fn id_of(&self, n: u32) -> Option<&[u8; HASH_LEN]> {
        self.ids.get(usize::try_from(n).ok()?)
    }

    fn to_value(&self) -> Result<Value> {
        let map = Map::new().with("ids", Value::bytes(self.ids.as_flattened()))?;
        let map = self.held.iter().try_fold(map, |map, held| map.with("held", Value::Int(i64::from(*held))))?;
        Ok(Value::Map(map.with("cards", Value::Array(self.cards.iter().map(Taken::to_value).collect::<Result<_>>()?))?))
    }

    fn of(value: &Value) -> Result<Self> {
        let map = value.as_map().ok_or(Code::InvalidObject)?;
        members(map, &["ids", "cards"], &["held"])?;
        let (ids, rest) = bytes_of(map, "ids")?.as_chunks::<HASH_LEN>();
        let held = if map.contains("held") { Some(u32_of(map, "held")?) } else { None };
        let line = Self { ids: ids.to_vec(), held, cards: items(map, "cards", Taken::of)? };
        invalid(rest.is_empty() && !ids.is_empty() && held.is_none_or(|held| line.id_of(held).is_some()))?;
        invalid(line.cards.iter().all(|taken| line.id_of(taken.statement.0) == Some(&taken.statement.1)))?;
        Ok(line)
    }

    /// Holds this line against what a reader knows of it, and marks the highest number the two have alike. It gives the code that refuses it as the
    /// line its person has now.
    fn bear_out(&mut self, told: &Told) -> Option<Code> {
        let (mut alike, mut forks, mut further) = (None, false, false);
        for (n, id) in &told.ids {
            match self.id_of(*n) {
                Some(mine) if mine == id => alike = alike.max(Some(*n)),
                Some(_) => forks = true,
                None => further = true,
            }
        }
        if forks {
            self.held = alike;
            return Some(Code::ContactMismatch);
        }
        self.held = self.held.max(alike);
        // Two lines that are one at this line's last number are one before it too, as each statement names the one before.
        let ends = alike.and_then(|n| usize::try_from(n).ok()?.checked_add(1)) == Some(self.ids.len());
        (further && !ends).then_some(Code::StaleLine)
    }
}

impl Person {
    fn of(value: &Value) -> Result<Self> {
        let map = value.as_map().ok_or(Code::InvalidObject)?;
        members(map, &["account", "last", "lines"], &["other"])?;
        let lines = items(map, "lines", Line::of)?;
        invalid(lines.last().is_some_and(|line| !line.cards.is_empty()))?;
        Ok(Self { account: array_of(map, "account")?, last: bytes_of(map, "last")?.to_vec(), lines, other: optional_array_of(map, "other")? })
    }

    /// Their newest card, on whichever line.
    fn newest(&self) -> Option<&Taken> {
        self.lines.iter().rev().find_map(|line| line.cards.last())
    }

    /// Holds their lines against those the reader knows, which are in the order they were the person's: one is never found before one given ahead of
    /// it. It gives the code that refuses the line they have now, if any, and the count of rotations the reader knows it stands at.
    fn bear_out(&mut self, told: &[Told]) -> (Option<Code>, u32) {
        let account = self.account;
        let mut rest = told.iter().filter(move |told| told.account == account);
        let unknown = rest.clone().next().map(|_| Code::ContactMismatch);
        let (mut refused, mut rotations) = (unknown, 0);
        for line in &mut self.lines {
            let mut ahead = rest.clone();
            refused = unknown;
            if let Some(told) = ahead.find(|told| told.ids.first().map(|(_, id)| id) == line.ids.first()) {
                rest = ahead;
                rotations = told.rotations;
                let forks = line.bear_out(told);
                refused = rest.clone().next().and(unknown).or(forks);
            }
        }
        (refused, rotations)
    }
}

/// A line of a person's as a reader knows it from outside the log: from its contact pin, or for its own account from its own chain.
#[derive(Debug, Clone)]
pub struct KnownLine<'a> {
    /// The account.
    pub account: [u8; HASH_LEN],
    /// The id of the line's number 0.
    pub first: [u8; HASH_LEN],
    /// The number and the id of the newest statement of it the reader holds.
    pub statement: Option<(u32, [u8; HASH_LEN])>,
    /// Statements one after another, that one the last. They are needed from the log's last on where the log's line ends before it.
    pub lead: Vec<&'a [u8]>,
}

/// What a known line tells: the ids of its number 0 and of others, and the count of rotations of its last statement given.
#[derive(Clone)]
struct Told {
    account: [u8; HASH_LEN],
    ids: Vec<(u32, [u8; HASH_LEN])>,
    rotations: u32,
}

impl Told {
    /// Each statement names the one before, so the id of the one held fixes those given with it, whoever served them.
    fn of(known: &KnownLine<'_>) -> Result<Self> {
        invalid(known.statement.is_some() || known.lead.is_empty())?;
        let mut told = Self { account: known.account, ids: Vec::from([(0, known.first)]), rotations: 0 };
        for (at, bytes) in known.lead.iter().enumerate() {
            let statement = Statement::decode(bytes)?;
            if statement.account != known.account {
                return Err(Code::WrongAccount);
            }
            let before = statement.n.checked_sub(1).map(|n| (n, statement.prev));
            if at == 0 {
                told.ids.extend(before);
            } else if told.ids.last().copied() != before {
                return Err(Code::LineBroken);
            }
            told.ids.push((statement.n, statement.id));
            told.rotations = statement.stated.rotations;
        }
        if known.lead.is_empty() {
            told.ids.extend(known.statement);
        }
        let leads = known.statement.is_none() || told.ids.last().copied() == known.statement;
        if !leads || told.ids.iter().any(|(n, id)| *n == 0 && *id != known.first) {
            return Err(Code::LineBroken);
        }
        Ok(told)
    }
}

/// A decoded entry, whose signature nobody checked yet.
struct Entry {
    decoded: Decoded,
    place: LogPlace,
    step: Step,
    of: [u8; HASH_LEN],
    by: Option<Holder>,
}

impl Entry {
    fn decode(entry: &[u8]) -> Result<Self> {
        let decoded = object::decode(ObjectType::ChatCard, entry)?;
        let body = &decoded.map;
        let place = LogPlace { n: u32_of(body, "n")?, id: decoded.id()? };
        let by = body.get("by").and_then(Value::as_map).map(Holder::of).transpose()?;
        Ok(Self { place, step: Step::named(body)?, of: array_of(body, "of")?, by, decoded })
    }

    fn line(&self) -> impl Iterator<Item = &[u8]> {
        self.decoded.map.get("line").and_then(Value::as_array).unwrap_or_default().iter().filter_map(Value::as_bytes)
    }

    /// Whether it goes on the run `earlier` is of.
    fn goes_on(&self, earlier: &Self) -> bool {
        self.of == earlier.of && self.step == earlier.step && self.by == earlier.by
    }
}

/// A check of a chat's entries, one after another.
struct Reader {
    log: Log,
    /// The entries of a run that no card has ended yet, and the last statement of their person's line.
    run: Vec<Entry>,
    reached: Option<Statement>,
    /// A group's, while its log is read.
    groups: Option<Groups>,
    /// The lines the reader knows.
    known: Vec<Told>,
}

#[expect(clippy::fn_params_excessive_bools, reason = "the one parameter is the condition rule 381 states; no enum would say more")]
const fn broken(follows: bool) -> Result<()> {
    if follows { Ok(()) } else { Err(Code::EntryBroken) }
}

/// Checks a chat's entries (rule 381, operation `verify_card_entries`): from the first, or from the log an earlier check gave, `from`. `known` has
/// the lines the reader knows of the chat's people, each person's in the order they were theirs, and the one they have now last.
///
/// The entries are checked against each other first, then each person's lines against what the reader knows. So a beginning nobody vouched for is in
/// the log, with [`Line::held`] none, and gives neither a card that is good for a message nor a word on who the other person is.
///
/// # Errors
/// Rule 48's codes for the entries, and those of a known line; then, for each entry in order, [`Code::WrongChat`] for another chat's or one about
/// someone who isn't in it; [`Code::EntryBroken`] for a number, a `prev`, a run or an order of statements that doesn't follow; rule 350's codes for
/// its statements; for its card rule 48's codes, [`Code::WrongAccount`], [`Code::InvalidKey`], [`Code::StaleCard`] for one of another count of
/// rotations than the line's, [`Code::BadSignature`] and [`Code::StaleCard`] or [`Code::EntryBroken`] for one that isn't newer; and for the entry's
/// own signature [`Code::UnknownKey`] and [`Code::BadSignature`]. Then, for a person of whom the reader knows a line, [`Code::ContactMismatch`] where
/// theirs now isn't the last one known, or has another statement at a number, and [`Code::StaleLine`] where it ends before the statement held.
pub fn verify_entries(chat: &str, entries: &[&[u8]], from: Option<Log>, known: &[KnownLine<'_>]) -> Result<Log> {
    // A group's log is `verify_group_log`'s: its name makes no test of who is in it (rule 385).
    if is_group(Some(&Value::text(chat))) {
        return Err(Code::WrongChat);
    }
    let entries = entries.iter().map(|entry| Entry::decode(entry).map(Item::Card)).collect::<Result<Vec<_>>>()?;
    verify(chat, entries, from, known, None)
}

/// Checks a group's log (rule 385, operation `verify_group_log`): [`verify_entries`] for a chat whose name is a `g.` one, with member entries among
/// the card entries. Who may sign what, at each place, is the log's own: entry 1 is its maker's card, entry 2 their `make`, and each member entry is
/// checked against who is in at the entry before it. The line of someone with no line in `known` is held to the first id their newest invite names,
/// or for the maker to their first line's, as if the reader had given it with no statement.
///
/// # Errors
/// [`verify_entries`]'s codes, and [`Code::WrongChat`] for a direct chat's name; [`Code::EntryBroken`] for a log that doesn't begin with its maker's
/// card and `make`, and for an invite whose card doesn't follow it; [`Code::WrongChat`] for a card entry about someone neither in the group nor invited;
/// [`Code::NotAllowed`] for an entry its signer may not sign there; [`Code::GroupFull`] for an invite past 20; [`Code::ContactMismatch`] for an
/// invite whose first id isn't one of the reader's lines of that person, and for card entries after an invite on another line than it names.
pub fn verify_group_log(chat: &str, entries: &[&[u8]], from: Option<Log>, known: &[KnownLine<'_>]) -> Result<Log> {
    if !is_group(Some(&Value::text(chat))) {
        return Err(Code::WrongChat);
    }
    let entries = entries.iter().map(|entry| Item::decode(entry)).collect::<Result<Vec<_>>>()?;
    let vouched = from.as_ref().and_then(|log| log.group.as_ref()).map_or_else(Vec::new, |group| {
        let members = group.members.iter().map(|member| (member.account, alloc::vec![member.first]));
        members.chain(group.invited.iter().map(|invited| (invited.account, alloc::vec![invited.first]))).collect()
    });
    if from.as_ref().is_some_and(|log| log.group.is_none() && log.newest.n != 0) {
        return Err(Code::EntryBroken);
    }
    verify(chat, entries, from, known, Some(Groups { vouched, due: None }))
}

/// A decoded entry of either kind.
enum Item {
    Card(Entry),
    Member(MemberEntry),
}

impl Item {
    /// A card entry, or else a member entry: a group's log holds both in one numbering.
    fn decode(entry: &[u8]) -> Result<Self> {
        match Entry::decode(entry) {
            Err(Code::WrongType) => MemberEntry::decode(entry).map(Self::Member),
            other => other.map(Self::Card),
        }
    }
}

/// A decoded member entry, whose signature nobody checked yet.
struct MemberEntry {
    decoded: Decoded,
    place: LogPlace,
    kind: Kind,
    by: Holder,
    of: [u8; HASH_LEN],
    at: u64,
}

impl MemberEntry {
    fn decode(entry: &[u8]) -> Result<Self> {
        let decoded = object::decode(ObjectType::ChatMember, entry)?;
        let body = &decoded.map;
        let place = LogPlace { n: u32_of(body, "n")?, id: decoded.id()? };
        let by = Holder::of(body.get("by").and_then(Value::as_map).ok_or(Code::Internal)?)?;
        Ok(Self { place, kind: Kind::named(body)?, by, of: array_of(body, "of")?, at: crate::check::u64_of(body, "at")?, decoded })
    }

    fn hashed(&self, name: &str) -> Result<Hashed> {
        Ok(Hashed { n: self.place.n, hash: array_of(&self.decoded.map, name)? })
    }
}

/// What a check of a group's log keeps beside the log while it reads it.
struct Groups {
    /// For each account, the first ids the log vouches for, in order: the maker's first line's, and each invite's.
    vouched: Vec<([u8; HASH_LEN], Vec<[u8; HASH_LEN]>)>,
    /// An invite whose `brought` card entry is to come next: the one invited and the admin.
    due: Option<([u8; HASH_LEN], [u8; HASH_LEN])>,
}

impl Groups {
    fn vouch(&mut self, account: [u8; HASH_LEN], first: [u8; HASH_LEN]) {
        match self.vouched.iter_mut().find(|(one, _)| *one == account) {
            Some((_, firsts)) if firsts.last() == Some(&first) => {}
            Some((_, firsts)) => firsts.push(first),
            None => self.vouched.push((account, alloc::vec![first])),
        }
    }
}

fn verify(chat: &str, entries: Vec<Item>, from: Option<Log>, known: &[KnownLine<'_>], groups: Option<Groups>) -> Result<Log> {
    let log = from.unwrap_or_else(|| Log::empty(chat));
    if log.chat != chat {
        return Err(Code::WrongChat);
    }
    let mut told = known.iter().map(Told::of).collect::<Result<Vec<_>>>()?;
    // How far each line reached in the log the reader kept: taken then, under the same trust as now.
    let kept: Vec<([u8; HASH_LEN], [u8; HASH_LEN], usize)> =
        log.people.iter().flat_map(|person| person.lines.iter().filter_map(|line| Some((person.account, *line.ids.first()?, line.ids.len())))).collect();
    let mut reader = Reader { log, run: Vec::new(), reached: None, groups, known: told.clone() };
    for item in entries {
        let entry = match item {
            Item::Card(entry) => entry,
            Item::Member(entry) => {
                reader.member(&entry)?;
                reader.log.newest = entry.place;
                continue;
            }
        };
        reader.follows(&entry)?;
        reader.walk(&entry)?;
        let (place, ends) = (entry.place, entry.decoded.map.contains("card"));
        reader.run.push(entry);
        if ends {
            reader.take()?;
            reader.run.clear();
        }
        reader.log.newest = place;
    }
    broken(reader.run.is_empty())?;
    let grouped = reader.groups.is_some();
    if let Some(groups) = reader.groups.take() {
        // An invite still waiting for its card, and a group with no `make`, are begun and not ended, as a run with no end is.
        broken(groups.due.is_none() && (reader.log.group.is_some() || reader.log.newest.n == 0))?;
        // Whom the reader knows no line of, the log vouches for: by the first ids its invites name, and the maker's first line.
        for (account, firsts) in groups.vouched {
            if !told.iter().any(|told| told.account == account) {
                told.extend(firsts.into_iter().map(|first| Told { account, ids: alloc::vec![(0, first)], rotations: 0 }));
            }
        }
    }
    for person in &mut reader.log.people {
        // In a group the line the log vouches for governs: a reader who already knows a newer line of a member (an admin about to invite them
        // again on it) holds the log to the lines it gives up to the one the log has now, as long as that one is among them (rule 385, step 6).
        let current = person.lines.last().and_then(|line| line.ids.first());
        let mine: Vec<&Told> = told.iter().filter(|told| told.account == person.account).collect();
        let upto = mine.iter().position(|told| told.ids.first().map(|(_, id)| id) == current).filter(|_| grouped);
        let dropped = upto.is_some_and(|at| at.saturating_add(1) < mine.len());
        if let Some(at) = upto.filter(|_| dropped) {
            // No going back: a line the reader knows came after the log's is one the account had, and left.
            let later = mine.iter().skip(at.saturating_add(1)).filter_map(|told| told.ids.first().map(|(_, id)| id));
            if later.clone().any(|id| person.lines.iter().any(|line| line.ids.first() == Some(id))) {
                return Err(Code::ContactMismatch);
            }
        }
        let theirs: Vec<Told> = mine.iter().take(upto.map_or(mine.len(), |at| at.saturating_add(1))).map(|told| (*told).clone()).collect();
        let (refused, rotations) = person.bear_out(&theirs);
        refused.map_or(Ok(()), Err)?;
        // A line its owner left is frozen where the reader last bore it out, or where the log it kept reached: whoever still holds a key of its
        // trusted set could go on with it, so this call's entries take no statement and no card on it past that (rule 385, step 6).
        let frozen = |line: &Line| {
            let first = line.ids.first();
            let held = line.held.and_then(|held| usize::try_from(held).ok()?.checked_add(1)).unwrap_or(0);
            let reached = kept.iter().find(|(account, id, _)| *account == person.account && Some(id) == first).map_or(0, |(.., len)| *len);
            line.ids.len() <= held.max(reached)
        };
        if dropped && !person.lines.last().is_some_and(frozen) {
            return Err(Code::ContactMismatch);
        }
        // A device that was locked out still signs for the count it knew, and could name anyone.
        let newest = person.lines.last().filter(|line| line.held.is_some()).and_then(|line| line.cards.last());
        if newest.is_none_or(|newest| newest.card.number.rotations < rotations) {
            person.other = None;
        }
    }
    Ok(reader.log)
}

impl Reader {
    /// Refuses an entry of another chat, or one that isn't the next.
    fn follows(&mut self, entry: &Entry) -> Result<()> {
        let body = &entry.decoded.map;
        let mut others = self.log.people.iter().map(|person| &person.account).chain(entry.by.iter().map(|by| &by.account)).filter(|other| **other != entry.of);
        if body.get("chat").and_then(Value::as_text) != Some(&self.log.chat) || !others.all(|other| is_theirs(&self.log.chat, &entry.of, other)) {
            return Err(Code::WrongChat);
        }
        // In a group, by who is in at that place, which a group's name can't say (rule 385).
        if let Some(group) = &self.log.group
            && group.member(&entry.of).is_none()
            && group.invited(&entry.of).is_none()
        {
            return Err(Code::WrongChat);
        }
        let newest = &self.log.newest;
        broken(newest.n.checked_add(1) == Some(entry.place.n) && array_of::<HASH_LEN>(body, "prev")? == newest.id)?;
        broken(self.run.first().is_none_or(|first| entry.goes_on(first)) && self.run.len() < RUN_LIMIT)?;
        let Some(groups) = &mut self.groups else {
            return Ok(());
        };
        let Some(group) = &self.log.group else {
            // Before `make`, only the maker's own card, from entry 1.
            return broken(entry.step.is_own() && (self.log.newest.n == 0 || !self.run.is_empty()));
        };
        if self.run.is_empty()
            && let Some((invited, admin)) = groups.due.take()
        {
            let begins = entry.line().next().map(Statement::decode).transpose()?.is_some_and(|first| first.n == 0);
            broken(!entry.step.is_own() && entry.of == invited && entry.by.is_some_and(|by| by.account == admin) && begins)?;
        }
        // A card is brought by a member; an invited account puts only its own.
        match &entry.by {
            Some(by) if group.member(&by.account).is_none() => Err(Code::NotAllowed),
            _ => Ok(()),
        }
    }

    /// Checks a member entry against who is in at the entry before it, and takes it in (rule 385).
    fn member(&mut self, entry: &MemberEntry) -> Result<()> {
        let body = &entry.decoded.map;
        if body.get("chat").and_then(Value::as_text) != Some(&self.log.chat) {
            return Err(Code::WrongChat);
        }
        let Some(groups) = &mut self.groups else {
            return Err(Code::Internal);
        };
        let newest = &self.log.newest;
        broken(newest.n.checked_add(1) == Some(entry.place.n) && array_of::<HASH_LEN>(body, "prev")? == newest.id && self.run.is_empty())?;
        let signer = entry.by.account;
        let Some(group) = &mut self.log.group else {
            // Entry 1's card, then its account's `make`: any other start is broken.
            let maker = match self.log.people.as_slice() {
                [maker] if maker.newest().is_some() => maker,
                _ => return Err(Code::EntryBroken),
            };
            broken(entry.kind == Kind::Make && signer == maker.account)?;
            broken(entry.of == signer)?;
            let first = *maker.lines.last().and_then(|line| line.ids.first()).ok_or(Code::Internal)?;
            self.check_signer(entry)?;
            let member = Member { account: signer, admin: true, since: entry.place.n, invite: None, first, name: entry.hashed("me")? };
            self.log.group = Some(Group { maker: signer, members: alloc::vec![member], invited: Vec::new(), named: entry.hashed("named")? });
            if let Some(groups) = &mut self.groups {
                groups.vouch(signer, first);
            }
            return Ok(());
        };
        broken(groups.due.is_none())?;
        // An invite ends at the first member entry 30 days past it, as if declined.
        group.invited.retain(|invited| invited.at.saturating_add(INVITE_LASTS) > entry.at);
        let (of, admin) = (entry.of, group.is_admin(&signer));
        let allowed = match entry.kind {
            Kind::Make => false,
            Kind::Invite => admin && group.member(&of).is_none() && group.invited(&of).is_none(),
            Kind::Join | Kind::Decline => group.invited(&signer).is_some(),
            Kind::Leave | Kind::Name => group.member(&signer).is_some(),
            Kind::Remove => admin && of != signer && (group.member(&of).is_some() || group.invited(&of).is_some()),
            Kind::Admin => admin && group.member(&of).is_some_and(|member| !member.admin),
            Kind::Rename => admin,
        };
        if !allowed || entry.kind.is_own() != (of == signer) {
            return Err(Code::NotAllowed);
        }
        if entry.kind == Kind::Invite && group.members.len().saturating_add(group.invited.len()) >= GROUP_MOST {
            return Err(Code::GroupFull);
        }
        self.check_signer(entry)?;
        let first = optional_array_of::<HASH_LEN>(body, "first")?;
        if let Some(first) = first {
            // The reader's own word on whose line it is goes before an admin's.
            let lines = self.known.iter().filter(|told| told.account == of).collect::<Vec<_>>();
            if !lines.is_empty() && !lines.iter().any(|told| told.ids.first().map(|(_, id)| id) == Some(&first)) {
                return Err(Code::ContactMismatch);
            }
        }
        let group = self.log.group.as_mut().ok_or(Code::Internal)?;
        let groups = self.groups.as_mut().ok_or(Code::Internal)?;
        match entry.kind {
            Kind::Make => return Err(Code::Internal),
            Kind::Invite => {
                let first = first.ok_or(Code::Internal)?;
                group.add_invited(Invited { account: of, invite: entry.place.n, by: signer, first, at: entry.at });
                groups.vouch(of, first);
                // A first invite, or one on a line the log hasn't got yet, brings the card of that line with it (rule 385, step 5).
                let person = self.log.people.iter().find(|person| person.account == of);
                let carded = person.is_some_and(|person| person.newest().is_some());
                let on = person.and_then(|person| person.lines.last()).and_then(|line| line.ids.first());
                if !carded || on != Some(&first) {
                    groups.due = Some((of, signer));
                }
            }
            Kind::Join => {
                let invited = group.invited.iter().position(|invited| invited.account == of).map(|at| group.invited.remove(at)).ok_or(Code::Internal)?;
                let name = entry.hashed("me")?;
                group.add_member(Member { account: of, admin: false, since: entry.place.n, invite: Some(invited.invite), first: invited.first, name });
            }
            Kind::Decline | Kind::Leave | Kind::Remove => {
                group.invited.retain(|invited| invited.account != of);
                group.members.retain(|member| member.account != of);
            }
            Kind::Admin => group.members.iter_mut().filter(|member| member.account == of).for_each(|member| member.admin = true),
            Kind::Rename => group.named = entry.hashed("named")?,
            Kind::Name => {
                let name = entry.hashed("me")?;
                group.members.iter_mut().filter(|member| member.account == of).for_each(|member| member.name = name);
            }
        }
        Ok(())
    }

    /// Refuses a member entry that isn't signed under its signer's newest card in the log.
    fn check_signer(&self, entry: &MemberEntry) -> Result<()> {
        let newest = self.log.person(&entry.by.account).and_then(Person::newest).map(|newest| newest.card);
        let card = newest.filter(|card| card.holder() == entry.by).ok_or(Code::UnknownKey)?;
        check_signature(&entry.decoded, &card)
    }

    /// Walks the entry's statements from the last one its person's entries reached.
    fn walk(&mut self, entry: &Entry) -> Result<()> {
        let known = self.log.person(&entry.of);
        if self.run.is_empty() {
            self.reached = known.map(|known| Statement::decode(&known.last)).transpose()?;
        }
        let line = entry.line().map(Statement::decode).collect::<Result<Vec<_>>>()?;
        let begins = self.run.is_empty() && line.first().is_some_and(|first| first.n == 0);
        // A line that starts over does so with a number 0 its person never had here: a key of an earlier line can't bring that one back.
        let had = |first: &Statement| known.is_some_and(|known| known.lines.iter().any(|line| line.ids.first() == Some(&first.id)));
        broken(!begins || !line.first().is_some_and(had))?;
        let next = match &self.reached {
            _ if begins => 0,
            Some(reached) => u64::from(reached.n).saturating_add(1),
            None => return Err(Code::EntryBroken),
        };
        broken(line.iter().zip(next..).all(|(statement, n)| u64::from(statement.n) == n))?;
        if line.iter().any(|statement| statement.account != entry.of) {
            return Err(Code::WrongAccount);
        }
        for (statement, bytes) in line.into_iter().zip(entry.line()) {
            let person = self.log.person_mut(&entry.of)?;
            match &self.reached {
                Some(reached) if statement.n != 0 => statement.check_next(reached)?,
                _ => {
                    statement.check_first()?;
                    person.lines.push(Line::default());
                }
            }
            person.lines.last_mut().ok_or(Code::Internal)?.ids.push(statement.id);
            person.last = bytes.to_vec();
            self.reached = Some(statement);
        }
        Ok(())
    }

    /// Takes the card the run ends with into the log, once the run's signatures passed.
    fn take(&mut self) -> Result<()> {
        let (entry, reached) = self.run.last().zip(self.reached.take()).ok_or(Code::Internal)?;
        let body = &entry.decoded.map;
        let bytes = bytes_of(body, "card")?;
        let unchecked = Unchecked::decode(bytes)?;
        unchecked.check_keys(&entry.of)?;
        let card = unchecked.card;
        // Only a card of the identity the line ends at: one of an identity it handed on from is what a locked-out device can still sign.
        if card.number.rotations != reached.stated.rotations {
            return Err(Code::StaleCard);
        }
        if !unchecked.is_signed_by(&reached.stated.identity) {
            return Err(Code::BadSignature);
        }
        let cut = RunPlace::of(body.get("cut"))?;
        let taken = Taken { bytes: bytes.to_vec(), card, step: entry.step, cut, statement: (reached.n, reached.id) };
        let other = optional_array_of(body, "other")?;
        let known = self.log.person(&entry.of).ok_or(Code::Internal)?;
        let again = known.newest().map_or(Ok(false), |newest| newest.comes_again(&taken, other.as_ref(), known.other.as_ref()))?;
        let signer = match &entry.by {
            None => card,
            Some(by) => {
                let newest = self.log.person(&by.account).and_then(Person::newest);
                newest.map(|newest| newest.card).filter(|card| card.holder() == *by).ok_or(Code::UnknownKey)?
            }
        };
        self.run.iter().try_for_each(|entry| check_signature(&entry.decoded, &signer))?;
        // In a group, after an invite, the line its first id names, and no other (rule 385).
        let vouched = self.log.group.as_ref().and_then(|group| group.first_of(&entry.of));
        let line = self.log.person(&entry.of).and_then(|person| person.lines.last()).and_then(|line| line.ids.first());
        if vouched.is_some_and(|vouched| Some(&vouched) != line) {
            return Err(Code::ContactMismatch);
        }
        let person = self.log.person_mut(&entry.of)?;
        // What was said of the other person stays while the line and its identity do.
        let same = |before: &Taken| before.card.number.rotations == card.number.rotations;
        let stays = person.lines.last().and_then(|line| line.cards.last()).is_some_and(same);
        person.other = other.or_else(|| person.other.filter(|_| stays));
        if again {
            person.lines.iter_mut().rev().find_map(|line| line.cards.pop());
        }
        person.lines.last_mut().ok_or(Code::Internal)?.cards.push(taken);
        Ok(())
    }
}

/// One entry (rule 381, operation `make_card_entry`), signed with the talk signing key of `keys`. `said` has its members but `by`, which a `brought`
/// one takes from `keys`.
///
/// # Errors
/// Rule 48's codes for the entry.
pub(crate) fn make_entry(keys: &Keys, said: &Map, random: &mut dyn Random) -> Result<Vec<u8>> {
    let mut members = said.without(&["by"]);
    if !Step::named(said)?.is_own() {
        members.insert("by", Value::Map(keys.holder().write(Map::new())?))?;
    }
    sign_object_of(ObjectType::ChatCard, &members, SigningKey::Ed25519(&keys.signing()?), random)
}

/// What a device puts in a chat's log about one person.
#[derive(Debug, Clone, Copy)]
pub struct Adds<'a> {
    /// The chat's name.
    pub chat: &'a str,
    /// The newest entry of the log: number 0 and zero bytes for none.
    pub newest: LogPlace,
    /// The account the entry is about.
    pub of: [u8; HASH_LEN],
    /// The statements of its line after the last one its entries carry.
    pub line: &'a [&'a [u8]],
    /// Its newest talk card, checked by the caller.
    pub card: &'a [u8],
    /// Where what its card before signed ends.
    pub cut: RunPlace,
    /// With a person's own entry, the first id of the other person's line.
    pub other: Option<[u8; HASH_LEN]>,
    /// The device's clock.
    pub at: u64,
}

/// The entries that put a person's card in the log (rule 381): one, or a run of `more` where their line doesn't fit in one. An entry about the
/// account of `keys` is its own; any other is brought by it.
///
/// # Errors
/// Rule 48's codes for an entry; [`Code::EntryBroken`] for a line longer than a run may carry.
pub(crate) fn make_entries(keys: &Keys, adds: &Adds<'_>, random: &mut dyn Random) -> Result<Vec<Vec<u8>>> {
    let step = if adds.of == keys.holder().account { Step::Own } else { Step::Brought };
    let (mut newest, mut line, mut made) = (adds.newest, adds.line, Vec::new());
    loop {
        broken(made.len() < RUN_LIMIT)?;
        let place = Map::new()
            .with("chat", Value::text(adds.chat))?
            .with("n", Value::Int(i64::from(newest.n.checked_add(1).ok_or(Code::EntryBroken)?)))?
            .with("prev", Value::bytes(&newest.id))?
            .with("step", Value::text(step.name()))?
            .with("of", Value::bytes(&adds.of))?
            .with("at", time_value(adds.at)?)?;
        let ends = place.clone().with("card", Value::bytes(adds.card))?.with("cut", adds.cut.to_value()?)?;
        let ends = adds.other.iter().try_fold(ends, |ends, other| ends.with("other", Value::bytes(other)))?;
        let fits = fitting(keys, &ends, line)?;
        // The card goes with the last of the line; until then each entry takes as many statements as it holds.
        let (said, taken) = if fits == line.len() { (ends, fits) } else { fill(keys, place, line)? };
        let (now, rest) = line.split_at_checked(taken).ok_or(Code::Internal)?;
        let last = said.contains("card");
        let entry = make_entry(keys, &said.with("line", statements(now))?, random)?;
        newest = Entry::decode(&entry)?.place;
        made.push(entry);
        if last {
            return Ok(made);
        }
        line = rest;
    }
}

fn statements(line: &[&[u8]]) -> Value {
    Value::Array(line.iter().map(|statement| Value::bytes(statement)).collect())
}

/// `place` as an entry whose line goes on, and how many of `line`'s statements it holds.
fn fill(keys: &Keys, place: Map, line: &[&[u8]]) -> Result<(Map, usize)> {
    let said = place.with("more", Value::Bool(true))?;
    let fits = fitting(keys, &said, line)?;
    broken(fits != 0)?;
    Ok((said, fits))
}

/// How many statements from the front of `line` an entry of the members `said` holds with its signature, within its limit.
fn fitting(keys: &Keys, said: &Map, line: &[&[u8]]) -> Result<usize> {
    let bare = said.clone().with("v", Value::Int(1))?.with("type", Value::text(ObjectType::ChatCard.name()))?.with("line", statements(&[]))?;
    let bare = if Step::named(said)?.is_own() { bare } else { bare.with("by", Value::Map(keys.holder().write(Map::new())?))? };
    // The most a line of more than 23 statements adds to its own array's head.
    let mut size = cbor::encode(&Value::Map(bare))?.len().saturating_add(SIGNED_EXTRA).saturating_add(1);
    let mut fits: usize = 0;
    for statement in line {
        size = size.saturating_add(cbor::encode(&Value::bytes(statement))?.len());
        if size > ENTRY_LIMIT {
            break;
        }
        fits = fits.saturating_add(1);
    }
    Ok(fits)
}
