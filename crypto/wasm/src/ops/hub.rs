//! What a reader of the Hub asks of the core (hub spec 1.0): check a signed head, an index and an entry. None holds a key: a head's Hub keys
//! are public, and the reader says which ones it pins.

use sylo_crypto_core::hub::{self, Floor, HubKey};
use sylo_crypto_core::json;

use super::{Args, Fault, int, misuse, results, unknown};
use crate::tape::Tape;

fn generation(value: u64) -> Result<u32, Fault> {
    u32::try_from(value).map_err(|_| misuse("a generation is an integer from 0 to 2^32 - 1"))
}

pub(super) fn dispatch(operation: &str, args: Args<'_>) -> Result<Tape, Fault> {
    match operation {
        "hub.verify_head" => {
            let keys = args
                .maps("keys")?
                .into_iter()
                .map(|key| {
                    let found = if key.present("generation") { generation(key.uint("generation")?)? } else { 0 };
                    Ok(HubKey { kid: *key.array_of("kid")?, pk: *key.array_of("pk")?, generation: found })
                })
                .collect::<Result<Vec<_>, Fault>>()?;
            let floor = Floor { generation: if args.present("generation") { generation(args.uint("generation")?)? } else { 0 }, seq: args.uint("seq")? };
            let held = if args.present("held") { Some(args.bytes("held")?) } else { None };
            let accepted = hub::verify_head(args.bytes("head")?, &keys, args.text("env")?, floor, held, args.uint("now")?)?;
            Ok(results([
                ("seq", int(accepted.seq)?),
                ("generation", int(u64::from(accepted.generation))?),
                ("index", Tape::bytes(&accepted.index)),
                ("issued", int(accepted.issued)?),
                ("expires", int(accepted.expires)?),
            ]))
        }
        "hub.check_index" => {
            let read = hub::check_index(args.text("text")?.as_bytes())?;
            let skipped = read.skipped.iter().map(|(id, code)| results([("id", Tape::text(id)), ("code", Tape::text(code.as_str()))])).collect();
            Ok(results([("entries", Tape::Array(read.entries.iter().map(|id| Tape::text(id)).collect())), ("skipped", Tape::Array(skipped))]))
        }
        "hub.check_entry" => {
            let entry = json::read_bounded(args.text("entry")?.as_bytes(), hub::MAX_INDEX_VALUES).ok_or_else(|| misuse("entry is one JSON value"))?;
            let body = if args.present("body") { Some(args.text("body")?) } else { None };
            let withdrawn = if args.present("withdrawn") { args.text_list("withdrawn")? } else { Vec::new() };
            let (id, kind) = hub::check_entry(&entry, body, &withdrawn)?;
            Ok(results([("id", Tape::text(&id)), ("kind", Tape::text(kind))]))
        }
        _ => Err(unknown(operation)),
    }
}
