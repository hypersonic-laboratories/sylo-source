//! Decoding objects as rule 48 says, making unsigned ones, and canonical CBOR for values other specs store (crypto objects spec).

use sylo_crypto_core::cbor::{self, Value};
use sylo_crypto_core::envelope;
use sylo_crypto_core::hash;
use sylo_crypto_core::home::package::{self, PartName};
use sylo_crypto_core::make;
use sylo_crypto_core::object::{self, ObjectType};

use super::{Args, Fault, from_value, int, misuse, results, to_value, unknown};
use crate::tape::Tape;

pub(super) fn object_type(args: Args<'_>) -> Result<ObjectType, Fault> {
    ObjectType::from_name(args.text("type")?).ok_or_else(|| misuse("no such object type"))
}

pub(super) fn dispatch(operation: &str, args: Args<'_>) -> Result<Tape, Fault> {
    match operation {
        "object.decode" => {
            let kind = object_type(args)?;
            let bytes = args.bytes("bytes")?;
            let decoded = object::decode(kind, bytes)?;
            let id = if kind == ObjectType::Envelope { envelope::id(bytes)? } else { decoded.id()? };
            // A passkey's signature is over its assertion, never the body (rule 248): it comes apart from `sig`, which is a plain object's.
            let (sig, passkey) = match (&decoded.sig, &decoded.assertion) {
                (Some(sig), Some(assertion)) => {
                    (Tape::Null, results([("sig", Tape::bytes(sig)), ("ad", Tape::bytes(&assertion.ad)), ("cd", Tape::bytes(&assertion.cd))]))
                }
                (sig, _) => (sig.as_ref().map_or(Tape::Null, |sig| Tape::bytes(sig)), Tape::Null),
            };
            Ok(results([
                ("object", from_value(&Value::Map(decoded.map.clone()))),
                ("sig", sig),
                ("passkey", passkey),
                ("id", Tape::bytes(&id)),
                ("headerLength", int(u64::try_from(decoded.header_len).map_err(|_| misuse("a header past 2^64"))?)?),
            ]))
        }
        "object.decode_envelope_header" => {
            let prefix = args.bytes("prefix")?;
            let length = usize::try_from(args.uint("length")?).map_err(|_| misuse("a length past the address space"))?;
            if prefix.len() > length || prefix.len() < length.min(object::HEADER_LIMIT) {
                return Err(misuse("prefix is the envelope's first 4096 bytes, or all of a shorter one, and no longer than length"));
            }
            let (header, header_len) = object::decode_envelope_header(prefix, length)?;
            Ok(results([
                ("object", from_value(&Value::Map(header))),
                ("headerLength", int(u64::try_from(header_len).map_err(|_| misuse("a header past 2^64"))?)?),
            ]))
        }
        // A package part's header, for a store with no key. It is no `package` operation: a store on a person's server takes parts too, and an
        // instance with a server refuses that family (crypto objects rule 365).
        "object.decode_package_part_header" => {
            let prefix = args.bytes("prefix")?;
            let length = usize::try_from(args.uint("length")?).map_err(|_| misuse("a length past the address space"))?;
            if prefix.len() != length.min(object::HEADER_LIMIT) {
                return Err(misuse("prefix is exactly the part's first 4096 bytes, or all of a shorter one"));
            }
            let part = args.uint("part")?;
            if part > cbor::MAX_INT.unsigned_abs() {
                return Err(misuse("a part's index is at most 2^53 - 1"));
            }
            let name = PartName { account: args.bytes("account")?, package: args.array_of("package")?, part };
            let header = package::read_part_header(prefix, length, &name)?;
            let header_len = u64::try_from(header.header_len).map_err(|_| misuse("a header past 2^64"))?;
            Ok(results([("kid", Tape::bytes(&header.kid)), ("headerLength", int(header_len)?)]))
        }
        "object.key_id" => {
            let alg = match args.get("alg")? {
                Tape::Text(name) => hash::KeyAlg::Named(name),
                Tape::Int(kem) => hash::KeyAlg::Kem(u16::try_from(*kem).ok().filter(|kem| *kem >= 1).ok_or_else(|| misuse("a KEM id is 1 to 65535"))?),
                Tape::Null | Tape::Bool(_) | Tape::Bytes(_) | Tape::Array(_) | Tape::Map(_) => {
                    return Err(misuse("alg is a signature algorithm's name or a KEM id"));
                }
            };
            Ok(results([("kid", Tape::bytes(&hash::key_id(alg, args.bytes("pk")?)?))]))
        }
        "object.use_key" => {
            let key = hash::use_key(args.bytes("idem")?, args.uint("n")?).map_err(|_| misuse("idem is 16 bytes and n from 1 to 100"))?;
            Ok(results([("key", Tape::bytes(&key))]))
        }
        "object.encode" => {
            let bytes = make::encode_object(object_type(args)?, &args.cbor_map("members")?)?;
            Ok(results([("id", Tape::bytes(&hash::object_id(&bytes)?)), ("bytes", Tape::Bytes(bytes))]))
        }
        // Canonical CBOR (rules 1 to 9) for what other specs store as a value of the profile, such as a sealed record's plaintext: no key.
        "object.cbor_encode" => Ok(results([("bytes", Tape::Bytes(cbor::encode(&to_value(args.get("value")?)?)?))])),
        "object.cbor_decode" => {
            let limit = usize::try_from(args.uint("limit")?).map_err(|_| misuse("a limit past the address space"))?;
            Ok(results([("value", from_value(&cbor::decode(args.bytes("bytes")?, limit)?))]))
        }
        _ => Err(unknown(operation)),
    }
}
