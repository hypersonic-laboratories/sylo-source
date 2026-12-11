//! The debug trace seal (crypto objects spec, rules 144 to 147): the team's trace key, held in the instance behind a handle, which opens a
//! trace; and the seal of one trace to its public key, which holds no key.

use sylo_crypto_core::random::Random;
use sylo_crypto_core::trace::{self, TraceKey};

use super::{Args, Fault, Object, State, results, unknown};
use crate::tape::Tape;

fn made(key: &TraceKey) -> Result<[(&'static str, Tape); 2], Fault> {
    Ok([("public", Tape::bytes(key.public())), ("kid", Tape::bytes(&key.kid()?))])
}

pub(super) fn dispatch(operation: &str, args: Args<'_>, state: &mut State, random: &mut dyn Random) -> Result<Tape, Fault> {
    match operation {
        "trace.create_key" => {
            let key = TraceKey::generate(random)?;
            let [public, kid] = made(&key)?;
            let handle = state.keep(Object::TraceKey(Box::new(key)))?;
            Ok(results([("handle", handle), public, kid]))
        }
        "trace.import_key" => {
            let key = TraceKey::from_file(args.bytes("file")?)?;
            let [public, kid] = made(&key)?;
            let handle = state.keep(Object::TraceKey(Box::new(key)))?;
            Ok(results([("handle", handle), public, kid]))
        }
        "trace.export_key" => {
            let key = state.trace_key(args.handle("handle")?)?;
            Ok(results([("file", Tape::bytes(&key.to_file()))]))
        }
        "trace.open" => {
            let key = state.trace_key(args.handle("handle")?)?;
            let plaintext = key.open(args.text("account")?, args.text("id")?, args.bytes("envelope")?)?;
            Ok(results([("plaintext", Tape::bytes(&plaintext))]))
        }
        "trace.seal" => {
            let envelope = trace::seal(args.bytes("key")?, args.text("account")?, args.text("id")?, args.bytes("plaintext")?, random)?;
            Ok(results([("envelope", Tape::Bytes(envelope))]))
        }
        _ => Err(unknown(operation)),
    }
}
