//! The fill seal (crypto objects spec, rules 125 to 128): the browser box filler's one-time key, held in the instance behind a handle, which
//! opens a seal for one field; and a device's check of a fill key and its seal of one login or code to it, which hold no key.

use sylo_crypto_core::fill::{self, Field, FillKey, HostKeyFields, Request};
use sylo_crypto_core::random::Random;

use super::{Args, Fault, Object, State, misuse, results, unknown};
use crate::tape::Tape;

pub(super) fn dispatch(operation: &str, args: Args<'_>, state: &mut State, random: &mut dyn Random) -> Result<Tape, Fault> {
    match operation {
        "fill.create_key" => {
            let key = FillKey::generate(args.text("run")?, args.text("start")?, random)?;
            let (object, id, kid) = (Tape::bytes(key.object()), Tape::bytes(key.id()), Tape::bytes(key.kid()));
            let (run, start) = (Tape::text(key.run()), Tape::text(key.start()));
            let handle = state.keep(Object::FillKey(Box::new(key)))?;
            Ok(results([("handle", handle), ("key", object), ("id", id), ("kid", kid), ("run", run), ("start", start)]))
        }
        "fill.open" => {
            let key = state.fill_key(args.handle("handle")?)?;
            let field = Field::from_name(args.text("field")?).ok_or_else(|| misuse("field is password or code"))?;
            let request = Request { fill: args.array_of("fill")?, field, origin: args.text("origin")?, top: args.text("top")?, now: args.uint("now")? };
            let filled = key.open(&request, args.bytes("sealed")?)?;
            let text = |value: Option<&str>| value.map_or(Tape::Null, Tape::text);
            Ok(results([
                ("kind", Tape::text(filled.kind)),
                ("username", text(filled.username.as_deref().map(String::as_str))),
                ("password", text(filled.password.as_deref().map(String::as_str))),
                ("code", text(filled.code.as_deref().map(String::as_str))),
                ("item", text(filled.item.as_deref())),
            ]))
        }
        "host_fill_key.prepare" => {
            let key = state.fill_key(args.handle("handle")?)?;
            let fields = HostKeyFields {
                account: args.array_of("account")?,
                grant: args.array_of("grant")?,
                browser: args.array_of("browser")?,
                exp: args.uint("exp")?,
            };
            let (body, message) = key.host_body(&fields)?;
            Ok(results([("body", Tape::Bytes(body)), ("message", Tape::Bytes(message))]))
        }
        "host_fill_key.finish" => {
            let signed = fill::host_key(args.bytes("body")?, args.array_of("browser")?, args.bytes("signature")?)?;
            Ok(results([("signed", Tape::Bytes(signed))]))
        }
        "fill.check_key" => {
            let checked = fill::check_key(args.bytes("key")?, args.text("run")?)?;
            Ok(results([
                ("id", Tape::bytes(&checked.id)),
                ("kid", Tape::bytes(&checked.kid)),
                ("run", Tape::text(&checked.run)),
                ("start", Tape::text(&checked.start)),
            ]))
        }
        "fill.seal" => {
            let contents = args.cbor_map("contents")?;
            let sealed = fill::seal(args.bytes("key")?, args.text("run")?, args.bytes("fill")?, &contents, args.uint("now")?, random)?;
            Ok(results([("sealed", Tape::Bytes(sealed))]))
        }
        _ => Err(unknown(operation)),
    }
}
