//! Phone calls (crypto objects spec, rules 162 to 173), the calls that hold no chain: the members of a voice consent and of a Transcendence
//! envelope for a device to sign, with the hashes and defaults the core fixes; and a recording part, which the call's own object opens with
//! the scope's public key and seals segment by segment, its key held in the instance behind a handle until the part is dropped. The checks
//! against a chain (`consent.verify`, `transcendence.verify`, `transcendence.covers`, `approval.verify_call`) are the chain's calls.

use sylo_crypto_core::call::{self, CallPart, EnvelopeTerms};
use sylo_crypto_core::cbor::{Map, Value};
use sylo_crypto_core::hash::sha256;
use sylo_crypto_core::random::Random;
use sylo_crypto_core::recording::PartSealer;

use super::{Args, Fault, Object, State, from_value, int, results, unknown};
use crate::tape::Tape;

/// A Transcendence envelope's call part as the chain's calls give it back.
pub(super) fn part_tape(part: &CallPart) -> Result<Tape, Fault> {
    Ok(results([("perDay", int(part.per_day)?), ("minutes", int(part.minutes)?), ("own", Tape::Bool(part.own)), ("share", Tape::Bool(part.share))]))
}

fn nonce(random: &mut dyn Random) -> Result<[u8; 16], Fault> {
    let mut nonce = [0u8; 16];
    random.fill(&mut nonce)?;
    Ok(nonce)
}

fn time(value: u64) -> Result<Value, Fault> {
    Ok(Value::Int(i64::try_from(value).map_err(|_| sylo_crypto_core::Code::InvalidObject)?))
}

pub(super) fn dispatch(operation: &str, args: Args<'_>, state: &mut State, random: &mut dyn Random) -> Result<Tape, Fault> {
    match operation {
        "consent.members" => {
            // The recording and the passage are named by their hashes (rule 164); the device signs these members with a presence key.
            let members = Map::new()
                .with("account", Value::bytes(args.array_of::<32>("account")?))?
                .with("bundle", Value::bytes(args.array_of::<32>("bundle")?))?
                .with("take", Value::bytes(&sha256(args.bytes("take")?)))?
                .with("ms", time(args.uint("ms")?)?)?
                .with("passage", Value::bytes(&sha256(args.text("passage")?.as_bytes())))?
                .with("at", time(args.uint("at")?)?)?
                .with("nonce", Value::bytes(&nonce(random)?))?;
            Ok(results([("members", from_value(&Value::Map(members)))]))
        }
        "transcendence.members" => {
            let defaults = CallPart::default();
            let cap = |name: &str, default: u64| if args.present(name) { args.uint(name) } else { Ok(default) };
            let flag = |name: &str, default: bool| if args.present(name) { args.boolean(name) } else { Ok(default) };
            let part = CallPart {
                per_day: cap("perDay", defaults.per_day)?,
                minutes: cap("minutes", defaults.minutes)?,
                own: flag("own", defaults.own)?,
                share: flag("share", defaults.share)?,
            };
            let nonce = nonce(random)?;
            let terms = EnvelopeTerms {
                account: args.array_of::<32>("account")?,
                bundle: args.array_of::<32>("bundle")?,
                nbf: args.uint("nbf")?,
                exp: args.uint("exp")?,
                nonce: &nonce,
                call: part,
            };
            Ok(results([("members", from_value(&Value::Map(call::envelope_members(&terms)?)))]))
        }
        "recording.begin" => {
            let kem = i64::try_from(args.uint("kem")?).map_err(|_| sylo_crypto_core::Code::UnknownKem)?;
            let (sealer, header) = PartSealer::begin(kem, args.bytes("pk")?, args.text("call")?, random)?;
            let part = Tape::bytes(sealer.part());
            let handle = state.keep(Object::PartSealer(Box::new(sealer)))?;
            Ok(results([("handle", handle), ("part", part), ("header", Tape::Bytes(header))]))
        }
        "recording.seal" => {
            let sealer = state.part_sealer_mut(args.handle("handle")?)?;
            let index = sealer.sealed();
            let segment = sealer.seal_next(args.bytes("audio")?)?;
            Ok(results([("segment", Tape::Bytes(segment)), ("index", int(index)?)]))
        }
        _ => Err(unknown(operation)),
    }
}
