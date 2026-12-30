//! A chat's objects (crypto objects spec, rules 377 to 382). What needs no secret is every instance's: a chat's name and running hash, its log,
//! and the checks of a key set, a removal and a reported message, which the chat's Durable Object and the backend make. What a person's device
//! signs, seals and opens goes through its talk handle (rule 374), on a native instance; and, from change `web-talk`, the calls a browser's key page
//! makes with a web device's handle (rule 390; the client protocol's rule 1176), in the key page's module, as only a key page can hold such a
//! handle: a key set opened or made, a message sealed or opened, a removal, an entry that brings the other person's card, an alert, an invite's
//! and a group's names. The Workers' release module (the `workers` feature) leaves them out. A group's beginning, a member entry, the phone's
//! alert keys and the alert's opening stay a native instance's. No call gives a secret to its caller.

use sylo_crypto_core::cbor::{Map, Value};
use sylo_crypto_core::chat::{self, Epoch};
use sylo_crypto_core::chat_log::{self, KnownLine, Log};
use sylo_crypto_core::chat_message;

use super::peers::u32_of;
use super::{Args, Fault, from_value, results, unknown};
use crate::tape::Tape;

fn said(map: Map) -> Tape {
    from_value(&Value::Map(map))
}

fn epoch_of(args: Args<'_>) -> Result<Epoch<'_>, Fault> {
    Ok(Epoch { chat: args.text("chat")?, epoch: u32_of(args, "epoch")? })
}

/// The lines `first` says the caller knows. As in `person.verify`, a caller says what it lacks: a line with no statement held is null on purpose.
fn known_lines(args: Args<'_>) -> Result<Vec<KnownLine<'_>>, Fault> {
    let known = args.maps("first")?.into_iter().map(|known| {
        let held = if *known.get("statement")? == Tape::Null { None } else { Some(known.map("statement")?) };
        Ok(KnownLine {
            account: *known.array_of("account")?,
            first: *known.array_of("id")?,
            statement: held.map(|held| Ok::<_, Fault>((u32_of(held, "n")?, *held.array_of("id")?))).transpose()?,
            lead: known.byte_list("line")?,
        })
    });
    known.collect()
}

/// The calls that need no secret.
pub(super) fn dispatch(operation: &str, args: Args<'_>) -> Result<Tape, Fault> {
    match operation {
        "chat.direct" => Ok(results([("chat", Tape::text(&chat::direct_chat(args.array_of("a")?, args.array_of("b")?)?))])),
        "chat.run" => {
            let run = chat::run_after(args.text("chat")?, args.array_of("before")?, args.uint("seq")?, args.array_of("hash")?)?;
            Ok(results([("run", Tape::bytes(&run))]))
        }
        "chat.check_key_set" => Ok(results([("set", said(chat::check_key_set(epoch_of(args)?, args.bytes("set")?, args.bytes("card")?)?))])),
        "chat.check_message" => {
            let (message, signed) = chat_message::check(args.bytes("message")?, args.bytes("card")?, args.optional_array_of("identity")?)?;
            Ok(results([("message", said(message)), ("signed", signed.map_or(Tape::Null, Tape::Bool))]))
        }
        "chat.verify_removal" => {
            let id = chat_message::verify_removal(args.bytes("removal")?, args.text("chat")?, args.array_of("sender")?, args.bytes("card")?)?;
            Ok(results([("id", Tape::bytes(&id))]))
        }
        "chat.verify_entries" | "chat.verify_group_log" => {
            // As in `person.verify`, a reader says what it lacks: a forgotten earlier check would take the entries for the log's first.
            let from = if *args.get("from")? == Tape::Null { None } else { Some(Log::of_map(&args.cbor_map("from")?)?) };
            let (chat, entries, known) = (args.text("chat")?, args.byte_list("entries")?, known_lines(args)?);
            let log = if operation == "chat.verify_group_log" {
                chat_log::verify_group_log(chat, &entries, from, &known)?
            } else {
                chat_log::verify_entries(chat, &entries, from, &known)?
            };
            Ok(results([("log", said(log.to_map()?))]))
        }
        #[cfg(any(not(target_arch = "wasm32"), feature = "vectors"))]
        "chat.card_good" => device::card_good(args),
        _ => Err(unknown(operation)),
    }
}

/// What a talk handle does (rules 374 and 378 to 382): what a person's full device does, on a native instance; what a web device's key page asks
/// of its handle (rule 390), in the key page's module too. The Workers' release module (the `workers` feature) has none of it.
#[cfg(any(not(target_arch = "wasm32"), feature = "vectors", not(feature = "workers")))]
pub(super) mod device {
    #[cfg(any(not(target_arch = "wasm32"), feature = "vectors"))]
    use sylo_crypto_core::alert::Known;
    #[cfg(any(not(target_arch = "wasm32"), feature = "vectors"))]
    use sylo_crypto_core::alert_keys::{self, GroupItem, MemberItem, Person, Shown};
    use sylo_crypto_core::chat::{Left, LogPlace, RunPlace};
    #[cfg(any(not(target_arch = "wasm32"), feature = "vectors"))]
    use sylo_crypto_core::chat_log::Log;
    use sylo_crypto_core::chat_message::{NewMessage, Place};
    #[cfg(any(not(target_arch = "wasm32"), feature = "vectors"))]
    use sylo_crypto_core::group::Kind;
    use sylo_crypto_core::group::{Hashed, MemberHash, Named, Names, PersonName};
    use sylo_crypto_core::random::Random;
    #[cfg(any(not(target_arch = "wasm32"), feature = "vectors"))]
    use sylo_crypto_core::talk::{Holder, Number};
    use sylo_crypto_core::talk_handle::{NameKey, NewAlert, NewEntries, NewGroupAlert, NewGroupSet, NewSet, Newest, Talk};
    #[cfg(any(not(target_arch = "wasm32"), feature = "vectors"))]
    use sylo_crypto_core::talk_handle::{NewGroup, NewMember};

    #[cfg(any(not(target_arch = "wasm32"), feature = "vectors"))]
    use super::super::Object;
    use super::super::peers::u32_of;
    use super::super::{Args, Fault, State, int, misuse, results, unknown};
    #[cfg(any(not(target_arch = "wasm32"), feature = "vectors"))]
    use super::known_lines;
    use super::{epoch_of, said};
    use crate::tape::Tape;
    #[cfg(any(not(target_arch = "wasm32"), feature = "vectors"))]
    use std::format;

    fn log_place(args: Args<'_>, name: &str) -> Result<LogPlace, Fault> {
        let place = args.map(name)?;
        Ok(LogPlace { n: u32_of(place, "n")?, id: *place.array_of("id")? })
    }

    fn run_place(args: Args<'_>, name: &str) -> Result<RunPlace, Fault> {
        let place = args.map(name)?;
        Ok(RunPlace { seq: place.uint("seq")?, run: *place.array_of("run")? })
    }

    /// `chat.card_good`: whether a message was signed before its card was cut off (rule 381).
    #[cfg(any(not(target_arch = "wasm32"), feature = "vectors"))]
    pub(super) fn card_good(args: Args<'_>) -> Result<Tape, Fault> {
        let number = Number { rotations: u32_of(args, "rotations")?, n: u32_of(args, "n")? };
        let holder = Holder { account: *args.array_of("account")?, number };
        let message = RunPlace { seq: args.uint("seq")?, run: *args.array_of("run")? };
        let hashes = args.byte_list("after")?.into_iter().map(|hash| <[u8; 32]>::try_from(hash).map_err(|_| misuse("`after` holds hashes of 32 bytes")));
        Log::of_map(&args.cbor_map("log")?)?.card_good(&holder, &message, &hashes.collect::<Result<Vec<_>, _>>()?, &known_lines(args)?)?;
        Ok(results([]))
    }

    /// A name, its salt and its entry's number.
    fn named_of(args: Args<'_>) -> Result<Named, Fault> {
        Ok(Named { name: args.text("name")?.into(), salt: *args.array_of("salt")?, n: u32_of(args, "n")? })
    }

    fn named_members(named: &Named) -> Result<std::collections::BTreeMap<String, Tape>, Fault> {
        let members = [("name", Tape::text(&named.name)), ("salt", Tape::bytes(&named.salt)), ("n", int(named.n.into())?)];
        Ok(members.into_iter().map(|(name, value)| (String::from(name), value)).collect())
    }

    fn named_out(named: &Named) -> Result<Tape, Fault> {
        Ok(Tape::Map(named_members(named)?))
    }

    /// A hash the log holds, named `name`, and its entry's number.
    fn hashed_of(args: Args<'_>, name: &str) -> Result<Hashed, Fault> {
        Ok(Hashed { n: u32_of(args, "n")?, hash: *args.array_of(name)? })
    }

    /// A group's names as a caller gives them, to copy forward into a set.
    fn names_of(args: Args<'_>) -> Result<Names, Fault> {
        let people = args.maps("people")?.into_iter().map(|person| Ok(PersonName { account: *person.array_of("account")?, named: named_of(person)? }));
        Ok(Names { group: named_of(args)?, people: people.collect::<Result<Vec<_>, Fault>>()? })
    }

    #[cfg(any(not(target_arch = "wasm32"), feature = "vectors"))]
    fn salt(random: &mut dyn Random) -> Result<[u8; 16], Fault> {
        let mut salt = [0; 16];
        random.fill(&mut salt)?;
        Ok(salt)
    }

    /// `talk.open_key_set`, `talk.make_key_set`, `talk.make_group` and `talk.open_invite`, which put a secret behind the handle.
    pub(in super::super) fn key_set(action: &str, args: Args<'_>, state: &mut State, random: &mut dyn Random) -> Result<Tape, Fault> {
        state.with_talk(args.handle("handle")?, |talk, state| match action {
            "open_key_set" => {
                // Left out by a caller from before groups, as `mentions` and `groups` are: none.
                let checks = if args.present("checks") { args.maps("checks")? } else { Vec::new() };
                let checks = checks.into_iter().map(|check| Ok((u32_of(check, "epoch")?, *check.array_of("check")?)));
                talk.open_key_set(epoch_of(args)?, args.bytes("set")?, args.bytes("card")?, &checks.collect::<Result<Vec<_>, Fault>>()?)?;
                Ok(results([]))
            }
            "make_key_set" => {
                let others = args.byte_list("others")?;
                // A group's set: whom it leaves out, the epochs it hands on from the secrets the handle keeps, and the names (rule 386).
                let (out, missed, names) = if args.present("group") {
                    let group = args.map("group")?;
                    let out = group
                        .maps("out")?
                        .into_iter()
                        .map(|left| Ok(Left { account: *left.array_of("account")?, n: u32_of(left, "n")?, id: *left.array_of("id")? }));
                    let missed = group.maps("missed")?.into_iter().map(|one| Ok((*one.array_of("account")?, u32_of(one, "epoch")?)));
                    (out.collect::<Result<Vec<_>, Fault>>()?, missed.collect::<Result<Vec<_>, Fault>>()?, Some(names_of(group.map("names")?)?))
                } else {
                    (Vec::new(), Vec::new(), None)
                };
                let group = names.as_ref().map(|names| NewGroupSet { out: &out, missed: &missed, names });
                let set = NewSet { of: epoch_of(args)?, others: &others, log: log_place(args, "log")?, at: args.uint("at")?, group };
                Ok(results([("set", Tape::Bytes(talk.make_key_set(&newest(args, state)?, &set, random)?))]))
            }
            // a group's beginning puts the person's own card in its log: a full device's alone (rule 390)
            #[cfg(any(not(target_arch = "wasm32"), feature = "vectors"))]
            "make_group" => {
                let line = args.byte_list("line")?;
                let (salt, me_salt) = (salt(random)?, salt(random)?);
                let new =
                    NewGroup { chat: args.text("chat")?, line: &line, name: args.text("name")?, salt, me: args.text("me")?, me_salt, at: args.uint("at")? };
                let made = talk.make_group(&newest(args, state)?, &new, random)?;
                Ok(results([
                    ("entries", Tape::Array(made.entries.into_iter().map(Tape::Bytes).collect())),
                    ("set", Tape::Bytes(made.set)),
                    ("salt", Tape::bytes(&salt)),
                    ("meSalt", Tape::bytes(&me_salt)),
                ]))
            }
            "open_invite" => {
                let named = hashed_of(args.map("named")?, "named")?;
                let opened = talk.open_invite(args.text("chat")?, u32_of(args, "invite")?, args.bytes("box")?, &named)?;
                named_out(&opened)
            }
            _ => Err(unknown(action)),
        })
    }

    /// `talk.make_member_entry`: a member entry but `make`. A `rename`'s, `join`'s and `name`'s salt is drawn here, and given back to copy forward.
    #[cfg(any(not(target_arch = "wasm32"), feature = "vectors"))]
    fn make_member_entry(talk: &Talk, args: Args<'_>, state: &State, random: &mut dyn Random) -> Result<Tape, Fault> {
        let kind = args.text("kind")?;
        let kind = [Kind::Invite, Kind::Join, Kind::Decline, Kind::Leave, Kind::Remove, Kind::Admin, Kind::Rename, Kind::Name]
            .into_iter()
            .find(|one| one.name() == kind)
            .ok_or_else(|| misuse(format!("no member entry of the kind `{kind}` here")))?;
        let drawn = salt(random)?;
        let group = if args.present("group") {
            let group = args.map("group")?;
            // An invite carries the group's name as it is, with its own salt; a `rename` gives a new name, and the salt is drawn here.
            let salt = match (kind, group.optional_array_of("salt")?) {
                (Kind::Invite, None) => return Err(misuse("an invite takes the group name's salt")),
                (_, Some(salt)) => *salt,
                (_, None) => drawn,
            };
            Some(Named { name: group.text("name")?.into(), salt, n: u32_of(group, "n")? })
        } else {
            None
        };
        let me = args.optional_text("me")?.map(|me| (me, drawn));
        let (first, card) = (args.optional_array_of("first")?, args.optional_bytes("card")?);
        let new = NewMember {
            chat: args.text("chat")?,
            log: log_place(args, "log")?,
            kind,
            of: *args.array_of("of")?,
            epoch: args.nullable_uint("epoch")?.map(|epoch| u32::try_from(epoch).map_err(|_| misuse("an epoch past 2^32"))).transpose()?,
            invites: first.zip(card),
            group: group.as_ref(),
            me,
            invite: args.nullable_uint("invite")?.map(|invite| u32::try_from(invite).map_err(|_| misuse("an invite past 2^32"))).transpose()?,
            at: args.uint("at")?,
        };
        let entry = talk.make_member_entry(&newest(args, state)?, &new, random)?;
        let fresh = matches!(kind, Kind::Rename | Kind::Join | Kind::Name);
        Ok(results([("entry", Tape::Bytes(entry)), ("salt", if fresh { Tape::bytes(&drawn) } else { Tape::Null })]))
    }

    /// The account's chain and its newest talk card, which every call that signs or seals takes (rule 374).
    fn newest<'a>(args: Args<'a>, state: &'a State) -> Result<Newest<'a>, Fault> {
        Ok(Newest { chain: state.chain(args.handle("chain")?)?, card: args.bytes("newest")? })
    }

    /// The other calls of a talk handle.
    pub(in super::super) fn dispatch(action: &str, args: Args<'_>, state: &State, random: &mut dyn Random) -> Result<Tape, Fault> {
        let talk = state.talk(args.handle("handle")?)?;
        match action {
            "open_message" => {
                let place = Place { of: epoch_of(args)?, from: *args.array_of("from")?, id: *args.array_of("id")? };
                let message = talk.open_message(&place, args.bytes("envelope")?, args.bytes("card")?)?;
                Ok(results([("message", said(message.said)), ("signed", Tape::Bytes(message.signed)), ("hash", Tape::bytes(&message.hash))]))
            }
            "seal_message" => seal_message(talk, args, state, random),
            #[cfg(any(not(target_arch = "wasm32"), feature = "vectors"))]
            "make_member_entry" => make_member_entry(talk, args, state, random),
            "open_group_name" => {
                let named = hashed_of(args.map("named")?, "named")?;
                let people =
                    args.maps("people")?.into_iter().map(|person| Ok(MemberHash { account: *person.array_of("account")?, hashed: hashed_of(person, "me")? }));
                let people = people.collect::<Result<Vec<_>, Fault>>()?;
                let opened = talk.open_group_name(epoch_of(args)?, args.bytes("set")?, args.bytes("card")?, &named, &people)?;
                let people = opened.people.iter().map(|person| {
                    let mut map = named_members(&person.named)?;
                    map.insert(String::from("account"), Tape::bytes(&person.account));
                    Ok(Tape::Map(map))
                });
                let mut map = named_members(&opened.group)?;
                map.insert(String::from("people"), Tape::Array(people.collect::<Result<Vec<_>, Fault>>()?));
                Ok(Tape::Map(map))
            }
            "open_member_name" => {
                let epoch = u32_of(args, "epoch")?;
                let key = match args.nullable_uint("invite")? {
                    Some(invite) => NameKey::Join { invite: u32::try_from(invite).map_err(|_| misuse("an invite past 2^32"))?, epoch },
                    None => NameKey::Epoch(epoch),
                };
                let named =
                    talk.open_member_name(args.text("chat")?, args.array_of("account")?, u32_of(args, "n")?, args.bytes("sealed")?, args.array_of("me")?, key)?;
                Ok(results([("name", Tape::text(&named.name)), ("salt", Tape::bytes(&named.salt))]))
            }
            "make_removal" => {
                let removal = talk.make_removal(&newest(args, state)?, args.text("chat")?, args.array_of("id")?, args.uint("at")?, random)?;
                Ok(results([("removal", Tape::Bytes(removal))]))
            }
            "make_entries" => {
                let line = args.byte_list("line")?;
                let new = NewEntries {
                    chat: args.text("chat")?,
                    newest: log_place(args, "log")?,
                    brings: args.optional_bytes("brings")?,
                    line: &line,
                    cut: run_place(args, "cut")?,
                    other: args.optional_array_of("other")?.copied(),
                    at: args.uint("at")?,
                };
                let entries = talk.make_entries(&newest(args, state)?, &new, random)?;
                Ok(results([("entries", Tape::Array(entries.into_iter().map(Tape::Bytes).collect()))]))
            }
            "make_alert" => {
                let new =
                    NewAlert { chat: args.text("chat")?, id: *args.array_of("id")?, words: args.text("words")?, to: args.bytes("to")?, at: args.uint("at")? };
                Ok(results([("alert", Tape::Bytes(talk.make_alert(&newest(args, state)?, &new, random)?))]))
            }
            "make_group_alert" => {
                let to = args.byte_list("to")?;
                let new = NewGroupAlert { chat: args.text("chat")?, id: *args.array_of("id")?, words: args.text("words")?, to: &to, at: args.uint("at")? };
                let made = talk.make_group_alert(&newest(args, state)?, &new, random)?;
                let parts = made.parts.into_iter().map(|(account, part)| results([("account", Tape::bytes(&account)), ("part", Tape::Bytes(part))]));
                Ok(results([("body", Tape::Bytes(made.body)), ("parts", Tape::Array(parts.collect()))]))
            }
            // the alert secret, which a web device's handle never holds (rule 390)
            #[cfg(any(not(target_arch = "wasm32"), feature = "vectors"))]
            "seal_alert_keys" => {
                let people = args.maps("people")?;
                let people = people.iter().map(|person| {
                    let number = Number { rotations: u32_of(*person, "rotations")?, n: u32_of(*person, "n")? };
                    let known = Known { account: *person.array_of("account")?, identity: *person.array_of("identity")?, number };
                    Ok(Person { known, name: person.text("name")? })
                });
                let people = people.collect::<Result<Vec<_>, Fault>>()?;
                // A group's members, each with what the phone checked in the group's log of one who isn't among the people (rule 388).
                let given = if args.present("groups") { args.maps("groups")? } else { Vec::new() };
                let members = given.iter().map(|group| {
                    let each = group.maps("members")?.into_iter().map(|member| {
                        let account = *member.array_of("account")?;
                        let known = if member.present("identity") {
                            let number = Number { rotations: u32_of(member, "rotations")?, n: u32_of(member, "n")? };
                            Some(Known { account, identity: *member.array_of("identity")?, number })
                        } else {
                            None
                        };
                        Ok(MemberItem { account, known, name: member.optional_text("name")? })
                    });
                    each.collect::<Result<Vec<_>, Fault>>()
                });
                let members = members.collect::<Result<Vec<_>, Fault>>()?;
                let groups = given.iter().zip(&members).map(|(group, members)| Ok(GroupItem { chat: group.text("chat")?, name: group.text("name")?, members }));
                let groups = groups.collect::<Result<Vec<_>, Fault>>()?;
                let sealed = talk.seal_alert_keys(&newest(args, state)?, args.bytes("alertPk")?, &people, &groups, random)?;
                Ok(results([("sealed", Tape::Bytes(sealed))]))
            }
            _ => Err(unknown(action)),
        }
    }

    /// `alert.request` and `alert.open`: a phone's notification code opening an alert with what a talk handle sealed for it (rule 382). They
    /// take no handle of keys: a call holds that item and its key's answer, and gives what the alert says.
    #[cfg(any(not(target_arch = "wasm32"), feature = "vectors"))]
    pub(in super::super) fn alert(operation: &str, args: Args<'_>, state: &mut State, random: &mut dyn Random) -> Result<Tape, Fault> {
        match operation {
            "alert.request" => {
                let (blind, point) = alert_keys::request(args.bytes("sealed")?, random)?;
                Ok(results([("handle", state.keep(Object::AlertRequest(Box::new(blind)))?), ("point", Tape::bytes(&point))]))
            }
            "alert.open" => {
                // The request is used once, whatever the answer, as a vault's is.
                let blind = state.take_alert_request(args.handle("request")?)?;
                let keys = alert_keys::open(&blind, args.bytes("sealed")?, args.bytes("shared")?)?;
                let Shown { said, name, own, group } = keys.open_alert(args.bytes("alert")?, args.uint("now")?)?;
                // A direct chat's alert gives exactly what it gave before groups; a group's also `own` and `group` (rule 388).
                let mut shown = results([
                    ("name", name.map_or(Tape::Null, Tape::Text)),
                    ("words", Tape::Text(said.words)),
                    ("from", Tape::bytes(&said.from)),
                    ("chat", Tape::Text(said.chat)),
                    ("id", Tape::bytes(&said.id)),
                    ("at", int(said.at)?),
                ]);
                if let (Some(group), Tape::Map(members)) = (group, &mut shown) {
                    members.insert(String::from("own"), Tape::Bool(own));
                    members.insert(String::from("group"), Tape::Text(group));
                }
                Ok(shown)
            }
            _ => Err(unknown(operation)),
        }
    }

    /// `talk.seal_message`: with no id, the message's first signing, for which the core draws one.
    fn seal_message(talk: &Talk, args: Args<'_>, state: &State, random: &mut dyn Random) -> Result<Tape, Fault> {
        let mentions = if args.present("mentions") { args.byte_list("mentions")? } else { Vec::new() };
        let mentions = mentions.into_iter().map(|account| <[u8; 32]>::try_from(account).map_err(|_| misuse("a mention is 32 bytes")));
        let mentions = mentions.collect::<Result<Vec<_>, _>>()?;
        let id = if let Some(id) = args.optional_array_of("id")? {
            *id
        } else {
            let mut id = [0; 16];
            random.fill(&mut id)?;
            id
        };
        let new = NewMessage {
            of: epoch_of(args)?,
            id,
            count: args.uint("count")?,
            prev: *args.array_of("prev")?,
            words: args.text("words")?,
            reply: args.optional_array_of("reply")?.copied(),
            seen: run_place(args, "seen")?,
            log: log_place(args, "log")?,
            at: args.uint("at")?,
            mentions: &mentions,
        };
        let sealed = talk.seal_message(&newest(args, state)?, &new, random)?;
        Ok(results([("id", Tape::bytes(&id)), ("envelope", Tape::Bytes(sealed.envelope)), ("hash", Tape::bytes(&sealed.hash))]))
    }
}
