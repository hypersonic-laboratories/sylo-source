//! The Unlock Log (backend API spec, rules 64 to 78), envelopes anyone holding the bundle can seal, and restore hand-offs (rule 41).

use sylo_crypto_core::Code;
use sylo_crypto_core::keyring::{seal_log_entry, seal_to_current};
use sylo_crypto_core::random::Random;
use sylo_crypto_core::restore::{self, BlobDigest, HandedRecord, Handoff, HeldHandoff};
use sylo_crypto_core::unlock_log::{self, Entry, Event, Head, Held, Item, LogFork, Served};

use super::{Args, Fault, Object, Stage, State, int, misuse, results, unknown};
use crate::tape::Tape;

pub(super) fn dispatch(operation: &str, args: Args<'_>, state: &State, random: &mut dyn Random) -> Result<Tape, Fault> {
    match operation {
        "log.hash" => {
            let entry = Entry {
                seq: args.uint("seq")?,
                at: args.uint("at")?,
                writer: args.text("writer")?,
                prev: args.optional_bytes("prev")?,
                envelope: args.bytes("envelope")?,
            };
            Ok(results([("hash", Tape::bytes(&unlock_log::log_hash(args.bytes("account")?, &entry)?))]))
        }
        "log.seal_entry" => {
            let chain = state.chain(args.handle("chain")?)?;
            let envelope = seal_log_entry(chain, &event(args)?, args.uint("at")?, args.uint("now")?, random)?;
            Ok(results([("envelope", Tape::Bytes(envelope))]))
        }
        "log.verify" => verify_log(args),
        "envelope.seal_to_current" => {
            let chain = state.chain(args.handle("chain")?)?;
            let envelope = seal_to_current(chain, args.text("scope")?, &args.cbor_map("ctx")?, args.bytes("plaintext")?, args.uint("now")?, random)?;
            Ok(results([("envelope", Tape::Bytes(envelope))]))
        }
        _ => Err(unknown(operation)),
    }
}

fn event(args: Args<'_>) -> Result<Event, Fault> {
    let items = |args: Args<'_>| -> Result<Vec<Item>, Fault> {
        args.maps("items")?
            .into_iter()
            .map(|item| {
                let scope = String::from(item.text("scope")?);
                if item.present("blob") {
                    Ok(Item::Blob { scope, id: String::from(item.text("blob")?) })
                } else {
                    Ok(Item::Record { scope, kind: String::from(item.text("kind")?), id: String::from(item.text("id")?), version: item.uint("version")? })
                }
            })
            .collect()
    };
    match args.text("event")? {
        "read" => Ok(Event::Read { intent: *args.array_of("intent")?, items: items(args)? }),
        "write" => Ok(Event::Write { intent: *args.array_of("intent")?, items: items(args)? }),
        "release" => Ok(Event::Release { receipt: args.bytes("receipt")?.to_vec() }),
        _ => Err(misuse("event is read, write or release")),
    }
}

fn head_of(args: Args<'_>) -> Result<Head, Fault> {
    Ok(Head { seq: args.uint("seq")?, hash: *args.array_of("hash")? })
}

/// A device's check of a page of its log (rule 72), a refusal answered as a result rather than a refused call: its code, and for a
/// `log_fork` what found it (rule 73).
fn verify_log(args: Args<'_>) -> Result<Tape, Fault> {
    match log_check(args)? {
        Ok(pin) => Ok(results([("pin", pin_tape(pin)?)])),
        // The core's `internal` stays what every call makes of it: a broken contract, not a verdict on the log.
        Err(refusal) if refusal.code == Code::Internal => Err(Fault::Refused(Code::Internal)),
        Err(refusal) => {
            let fork = refusal.fork.as_deref().map_or(Ok(Tape::Null), fork_tape)?;
            Ok(results([("refused", Tape::text(refusal.code.as_str())), ("fork", fork)]))
        }
    }
}

fn pin_tape(pin: Option<Head>) -> Result<Tape, Fault> {
    Ok(match pin {
        Some(pin) => results([("seq", int(pin.seq)?), ("hash", Tape::bytes(&pin.hash))]),
        None => Tape::Null,
    })
}

fn fork_tape(fork: &LogFork) -> Result<Tape, Fault> {
    let pin = match fork.pin {
        Some(pin) => results([("entry", int(pin.entry)?), ("by", Tape::bytes(&pin.by)), ("current", Tape::Bool(pin.current))]),
        None => Tape::Null,
    };
    Ok(results([("seq", int(fork.seq)?), ("held", Tape::bytes(&fork.held)), ("served", Tape::bytes(&fork.served)), ("pin", pin)]))
}

/// The page and what the device holds, as `log.verify` takes them, checked by the core.
fn log_check(args: Args<'_>) -> Result<Result<Option<Head>, unlock_log::LogRefusal>, Fault> {
    let kept = args.maps("kept")?.into_iter().map(head_of).collect::<Result<Vec<_>, Fault>>()?;
    let dismissed = if args.present("dismissed") { args.byte_list("dismissed")? } else { Vec::new() };
    let pin = if args.present("pin") { Some(head_of(args.map("pin")?)?) } else { None };
    let head = if args.present("head") { Some(head_of(args.map("head")?)?) } else { None };
    let mut entries = Vec::new();
    for entry in args.maps("entries")? {
        let signer = if entry.present("pinSigner") {
            let signer = entry.map("pinSigner")?;
            Some((signer.bytes("by")?, signer.boolean("current")?))
        } else {
            None
        };
        entries.push(Served {
            entry: Entry {
                seq: entry.uint("seq")?,
                at: entry.uint("at")?,
                writer: entry.text("writer")?,
                prev: entry.optional_bytes("prev")?,
                envelope: entry.bytes("envelope")?,
            },
            pin: if entry.present("pin") { Some(head_of(entry.map("pin")?)?) } else { None },
            pin_signed: entry.present("pinSigned") && entry.boolean("pinSigned")?,
            pin_signer: signer,
        });
    }
    let device = Held { pin, kept: &kept, dismissed: &dismissed };
    Ok(unlock_log::check_log(args.bytes("account")?, &device, head, &entries))
}

/// A restore hand-off's records, as a call carries them.
fn handed_records(args: Args<'_>) -> Result<Vec<HandedRecord<'_>>, Fault> {
    args.maps("records")?
        .into_iter()
        .map(|record| {
            Ok(HandedRecord {
                scope: record.text("scope")?,
                kind: record.text("kind")?,
                id: record.text("id")?,
                version: record.uint("version")?,
                envelope: record.bytes("envelope")?,
            })
        })
        .collect()
}

/// A restore hand-off's blobs, as a call carries them.
fn handed_blobs(args: Args<'_>) -> Result<Vec<BlobDigest>, Fault> {
    args.maps("blobs")?
        .into_iter()
        .map(|blob| Ok(BlobDigest { id: String::from(blob.text("id")?), scope: String::from(blob.text("scope")?), digest: *blob.array_of("digest")? }))
        .collect()
}

/// A restore hand-off (backend API spec, rule 41), whose records and blobs reach the core in one call (`handoff.verify`, `records` and `blobs`
/// of the hand-off) or, past what one call carries, a few at a time (`handoff.hold`) as the core's held records, which the check names (`stage`)
/// in their place and consumes (crypto objects spec, rule 194).
pub(super) fn handoff(operation: &str, args: Args<'_>, state: &mut State) -> Result<Tape, Fault> {
    match operation {
        "handoff.hold" => hold_handoff(args, state),
        "handoff.verify" => {
            // Naming a set ends it, whatever the check says.
            let named = args.optional_handle("stage")?.map(|handle| state.take_held(handle)).transpose()?;
            verify_handoff(args, state, named)
        }
        _ => Err(unknown(operation)),
    }
}

/// Adds some of a hand-off's records (each held as its address and its envelope's digest) and blobs to the held records `stage` names, or to a
/// new set. Gives the handle and how many entries it holds. A call that is refused ends the set it named, wiped.
fn hold_handoff(args: Args<'_>, state: &mut State) -> Result<Tape, Fault> {
    let named = args.optional_handle("stage")?;
    let taken = named.map(|handle| state.take_held(handle)).transpose()?;
    let now = args.uint("now")?;
    let account = *args.array_of::<32>("account")?;
    if taken.is_none() {
        state.make_room_for_held(now)?;
    }
    let mut set = taken.unwrap_or_else(|| Box::new(Stage::Handoff(HeldHandoff::begin(&account, now))));
    let Stage::Handoff(kept) = &mut *set else {
        return Err(misuse("not a hand-off's held records: these are held for another operation"));
    };
    kept.hold(&account, now, &handed_records(args)?, &handed_blobs(args)?)?;
    let held = int(u64::try_from(kept.len()).map_err(|_| misuse("a hand-off holds more entries than a count can say"))?)?;
    state.check_held_total(&set)?;
    let handle = match named {
        Some(handle) => {
            state.put_held(handle, set);
            Tape::Int(i64::from(handle))
        }
        None => state.keep(Object::Held(set))?,
    };
    Ok(results([("stage", handle), ("held", held)]))
}

fn verify_handoff(args: Args<'_>, state: &State, named: Option<Box<Stage>>) -> Result<Tape, Fault> {
    let keys = args.byte_list("keys")?;
    let handoff = args.map("handoff")?;
    let pending = args.optional_bytes("pending")?;
    let (records, blobs) = if let Some(set) = named {
        if handoff.present("records") || handoff.present("blobs") {
            return Err(misuse("a hand-off names its records and blobs by `records` and `blobs` or by a `stage` of them, not both"));
        }
        let Stage::Handoff(held) = *set else {
            return Err(misuse("not a hand-off's held records: these are held for another operation"));
        };
        let given = Handoff { request: handoff.bytes("request")?, records: &[], blobs: &[], sig: handoff.bytes("sig")? };
        restore::verify_held(state.environment()?, &keys, args.array_of::<32>("account")?, pending, &given, held, args.uint("now")?)?
    } else {
        let records = handed_records(handoff)?;
        let blobs = handed_blobs(handoff)?;
        let given = Handoff { request: handoff.bytes("request")?, records: &records, blobs: &blobs, sig: handoff.bytes("sig")? };
        restore::verify_handoff(state.environment()?, &keys, args.bytes("account")?, pending, &given)?
    };
    let records = records
        .iter()
        .map(|record| {
            Ok(results([
                ("scope", Tape::text(&record.scope)),
                ("kind", Tape::text(&record.kind)),
                ("id", Tape::text(&record.id)),
                ("version", int(record.version)?),
                ("digest", Tape::bytes(&record.digest)),
            ]))
        })
        .collect::<Result<Vec<_>, Fault>>()?;
    let blobs =
        blobs.iter().map(|blob| results([("id", Tape::text(&blob.id)), ("scope", Tape::text(&blob.scope)), ("digest", Tape::bytes(&blob.digest))])).collect();
    Ok(results([("records", Tape::Array(records)), ("blobs", Tape::Array(blobs))]))
}
