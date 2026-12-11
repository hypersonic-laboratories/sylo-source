//! A web device's secrets at rest (crypto objects spec, rule 252), for its key page: the PRF salt, which holds no secret, and the key derived
//! from the passkey's PRF output, held in the instance behind a handle, which seals and opens what the key page keeps in its own storage.
//! And its unlock statement and resume proof (rules 295 and 296): the bodies the key page has signed and the objects made of the signatures.
//! The edge's check of them, `web_unlock.verify`, needs a chain and is in `chain.rs`.

use sylo_crypto_core::random::Random;
use sylo_crypto_core::web_rest::{self, Purpose, RestKey};
use sylo_crypto_core::web_unlock;

use super::{Args, Fault, Object, State, results, unknown};
use crate::tape::Tape;

pub(super) fn dispatch(operation: &str, args: Args<'_>, state: &mut State, random: &mut dyn Random) -> Result<Tape, Fault> {
    match operation {
        "web_rest.prf_salt" => Ok(results([("salt", Tape::bytes(&web_rest::prf_salt(Purpose::parse(args.text("purpose")?)?)?))])),
        "web_rest.key" => {
            let key = RestKey::derive(args.bytes("prf")?, args.bytes("id")?, Purpose::parse(args.text("purpose")?)?)?;
            let handle = state.keep(Object::RestKey(Box::new(key)))?;
            Ok(results([("handle", handle)]))
        }
        "web_rest.seal" => {
            let key = state.rest_key(args.handle("handle")?)?;
            Ok(results([("sealed", Tape::Bytes(key.seal(args.bytes("plaintext")?, random)?))]))
        }
        "web_rest.open" => {
            let key = state.rest_key(args.handle("handle")?)?;
            Ok(results([("plaintext", Tape::bytes(&key.open(args.bytes("sealed")?)?))]))
        }
        "web_unlock.body" => {
            let (body, challenge) =
                web_unlock::unlock_body(args.array_of("account")?, args.array_of("device")?, args.array_of("by")?, args.array_of("key")?, args.uint("at")?)?;
            Ok(results([("body", Tape::Bytes(body)), ("challenge", Tape::text(&challenge))]))
        }
        "web_unlock.finish" => {
            let statement = web_unlock::unlock_statement(args.bytes("body")?, args.bytes("sig")?, args.bytes("ad")?, args.bytes("cd")?)?;
            Ok(results([("statement", Tape::Bytes(statement))]))
        }
        "web_unlock.resume_prepare" => {
            let (body, message) =
                web_unlock::resume_body(args.array_of("account")?, args.array_of("unlock")?, args.array_of("aud")?, args.array_of("challenge")?)?;
            Ok(results([("body", Tape::Bytes(body)), ("message", Tape::Bytes(message))]))
        }
        "web_unlock.resume_finish" => {
            let resume = web_unlock::resume_proof(args.bytes("body")?, args.array_of("key")?, args.bytes("signature")?)?;
            Ok(results([("resume", Tape::Bytes(resume))]))
        }
        _ => Err(unknown(operation)),
    }
}
