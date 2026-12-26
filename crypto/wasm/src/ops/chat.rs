//! A chat's objects (crypto objects spec, rules 377 to 382). What needs no secret is every instance's: a chat's name and running hash, its log,
//! and the checks of a key set, a removal and a reported message, which the chat's Durable Object and the backend make. What a person's device
//! signs, seals and opens goes through its talk handle (rule 374), on a native instance alone. No call gives a secret to its caller.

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
        "chat.verify_entries" => {
            // As in `person.verify`, a reader says what it lacks: a forgotten earlier check would take the entries for the log's first.
            let from = if *args.get("from")? == Tape::Null { None } else { Some(Log::of_map(&args.cbor_map("from")?)?) };
            let log = chat_log::verify_entries(args.text("chat")?, &args.byte_list("entries")?, from, &known_lines(args)?)?;
            Ok(results([("log", said(log.to_map()?))]))
        }
        #[cfg(any(not(target_arch = "wasm32"), feature = "vectors"))]
        "chat.card_good" => device::card_good(args),
        _ => Err(unknown(operation)),
    }
}

/// What only a person's own device does (rules 374 and 378 to 382): native instances only.
#[cfg(any(not(target_arch = "wasm32"), feature = "vectors"))]
pub(super) mod device {
    use sylo_crypto_core::alert::Known;
    use sylo_crypto_core::alert_keys::{self, Person, Shown};
    use sylo_crypto_core::chat::{LogPlace, RunPlace};
    use sylo_crypto_core::chat_log::Log;
    use sylo_crypto_core::chat_message::{NewMessage, Place};
    use sylo_crypto_core::random::Random;
    use sylo_crypto_core::talk::{Holder, Number};
    use sylo_crypto_core::talk_handle::{NewAlert, NewEntries, NewSet, Newest, Talk};

    use super::super::peers::u32_of;
    use super::super::{Args, Fault, Object, State, int, misuse, results, unknown};
    use super::{epoch_of, known_lines, said};
    use crate::tape::Tape;

    fn log_place(args: Args<'_>, name: &str) -> Result<LogPlace, Fault> {
        let place = args.map(name)?;
        Ok(LogPlace { n: u32_of(place, "n")?, id: *place.array_of("id")? })
    }

    fn run_place(args: Args<'_>, name: &str) -> Result<RunPlace, Fault> {
        let place = args.map(name)?;
        Ok(RunPlace { seq: place.uint("seq")?, run: *place.array_of("run")? })
    }

    /// `chat.card_good`: whether a message was signed before its card was cut off (rule 381).
    pub(super) fn card_good(args: Args<'_>) -> Result<Tape, Fault> {
        let number = Number { rotations: u32_of(args, "rotations")?, n: u32_of(args, "n")? };
        let holder = Holder { account: *args.array_of("account")?, number };
        let message = RunPlace { seq: args.uint("seq")?, run: *args.array_of("run")? };
        let hashes = args.byte_list("after")?.into_iter().map(|hash| <[u8; 32]>::try_from(hash).map_err(|_| misuse("`after` holds hashes of 32 bytes")));
        Log::of_map(&args.cbor_map("log")?)?.card_good(&holder, &message, &hashes.collect::<Result<Vec<_>, _>>()?, &known_lines(args)?)?;
        Ok(results([]))
    }

    /// `talk.open_key_set` and `talk.make_key_set`, which put a chat secret behind the handle.
    pub(in super::super) fn key_set(action: &str, args: Args<'_>, state: &mut State, random: &mut dyn Random) -> Result<Tape, Fault> {
        state.with_talk(args.handle("handle")?, |talk, state| match action {
            "open_key_set" => {
                talk.open_key_set(epoch_of(args)?, args.bytes("set")?, args.bytes("card")?)?;
                Ok(results([]))
            }
            "make_key_set" => {
                let others = args.byte_list("others")?;
                let set = NewSet { of: epoch_of(args)?, others: &others, log: log_place(args, "log")?, at: args.uint("at")? };
                Ok(results([("set", Tape::Bytes(talk.make_key_set(&newest(args, state)?, &set, random)?))]))
            }
            _ => Err(unknown(action)),
        })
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
            "seal_alert_keys" => {
                let people = args.maps("people")?;
                let people = people.iter().map(|person| {
                    let number = Number { rotations: u32_of(*person, "rotations")?, n: u32_of(*person, "n")? };
                    let known = Known { account: *person.array_of("account")?, identity: *person.array_of("identity")?, number };
                    Ok(Person { known, name: person.text("name")? })
                });
                let people = people.collect::<Result<Vec<_>, Fault>>()?;
                let sealed = talk.seal_alert_keys(&newest(args, state)?, args.bytes("alertPk")?, &people, random)?;
                Ok(results([("sealed", Tape::Bytes(sealed))]))
            }
            _ => Err(unknown(action)),
        }
    }

    /// `alert.request` and `alert.open`: a phone's notification code opening an alert with what a talk handle sealed for it (rule 382). They
    /// take no handle of keys: a call holds that item and its key's answer, and gives what the alert says.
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
                let Shown { said, name } = keys.open_alert(args.bytes("alert")?, args.uint("now")?)?;
                Ok(results([
                    ("name", Tape::Text(name)),
                    ("words", Tape::Text(said.words)),
                    ("from", Tape::bytes(&said.from)),
                    ("chat", Tape::Text(said.chat)),
                    ("id", Tape::bytes(&said.id)),
                    ("at", int(said.at)?),
                ]))
            }
            _ => Err(unknown(operation)),
        }
    }

    /// `talk.seal_message`: with no id, the message's first signing, for which the core draws one.
    fn seal_message(talk: &Talk, args: Args<'_>, state: &State, random: &mut dyn Random) -> Result<Tape, Fault> {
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
        };
        let sealed = talk.seal_message(&newest(args, state)?, &new, random)?;
        Ok(results([("id", Tape::bytes(&id)), ("envelope", Tape::Bytes(sealed.envelope)), ("hash", Tape::bytes(&sealed.hash))]))
    }
}
