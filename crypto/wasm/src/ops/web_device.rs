//! A web device's operations (crypto objects spec, rules 47, 51, 252 and 256), for its key page: the secrets it holds are sealed for storage and
//! opened again here, a scope wrap is opened here, a vault record's labels and a fill are made here from the record, and the proofs its
//! `background` key signs are made and finished here. From change `web-talk` (rules 389 and 390), a talk wrap is opened here to a web device's
//! talk handle, and the talk secret behind one is sealed for storage and opened again; and, in the key page's module, the browser's store of
//! chats is sealed and opened here as device-cache envelopes under `vault` (rule 199; the client protocol's rule 1176), which the Workers' release
//! module (the `workers` feature) leaves out. Every call takes the device behind its handle and gives
//! public bytes, sealed bytes or seals: a scope secret, a talk secret, the recipient secret, a PRF output or a vault plaintext never crosses to
//! JavaScript.

use sylo_crypto_core::fill::{CodeTarget, Field, Target};
use sylo_crypto_core::random::Random;
use sylo_crypto_core::talk::Number;
use sylo_crypto_core::talk_handle::Talk;
use sylo_crypto_core::vault_items::{Record, ServedLogin};
use sylo_crypto_core::web_device::{self, ProofKind, SealedScope, WebDevice};

use super::peers::u32_of;
use super::root::vault_chain;
use super::talk::web_keys_with;
use super::{Args, Fault, Object, State, from_value, misuse, results, unknown};
use crate::tape::Tape;

/// The epoch a call names, which is at most 2^32 - 1.
fn epoch_of(args: Args<'_>) -> Result<u32, Fault> {
    u32::try_from(args.uint("epoch")?).map_err(|_| misuse("an epoch is at most 2^32 - 1"))
}

/// A version of a login's or seed's record the backend served: its id, version, the highest version the device met, and the envelope.
fn served(args: Args<'_>) -> Result<ServedLogin<'_>, Fault> {
    Ok(ServedLogin { id: args.text("id")?, version: args.uint("version")?, seen: args.nullable_uint("seen")?, envelope: args.bytes("envelope")? })
}

/// The number of a talk record a call names (rule 372).
fn number_of(args: Args<'_>) -> Result<Number, Fault> {
    Ok(Number { rotations: u32_of(args, "rotations")?, n: u32_of(args, "n")? })
}

/// Keeps a web device's talk handle, and gives it with its number and its `pk` and `spk` (rule 390).
fn talk_held(talk: Talk, state: &mut State) -> Result<Tape, Fault> {
    let (number, public) = (talk.number(), talk.talk_public()?);
    Ok(web_keys_with(vec![("handle", state.keep(Object::Talk(Box::new(talk)))?)], number, &public))
}

/// One of the browser's store of chats' device-cache envelopes, under the current `vault` epoch, for the web device's own id and the slot (rule 199;
/// the client protocol's rule 1176): the app's bytes in, sealed bytes out, and the reverse; never a key. Not in the Workers' release module (the
/// `workers` feature): no Worker holds a browser's store of chats.
#[cfg(any(not(target_arch = "wasm32"), feature = "vectors", not(feature = "workers")))]
fn chats(operation: &str, args: Args<'_>, state: &State, random: &mut dyn Random) -> Result<Tape, Fault> {
    let (device, chain, slot) = (state.web_device(args.handle("handle")?)?, state.chain(args.handle("chain")?)?, args.text("slot")?);
    if operation == "web_device.seal_chats" {
        Ok(results([("sealed", Tape::Bytes(device.seal_chats(chain, slot, args.bytes("plaintext")?, args.uint("now")?, random)?))]))
    } else {
        Ok(results([("plaintext", Tape::bytes(&device.open_chats(chain, slot, args.bytes("envelope")?)?))]))
    }
}

pub(super) fn dispatch(operation: &str, args: Args<'_>, state: &mut State, random: &mut dyn Random) -> Result<Tape, Fault> {
    match operation {
        // a talk wrap opened to a web device's talk handle (rule 389): whether a card vouches for it, every call that signs or seals checks
        "web_device.open_talk_wrap" => {
            let talk = state.web_device(args.handle("handle")?)?.open_talk_wrap(number_of(args)?, args.bytes("envelope")?)?;
            talk_held(talk, state)
        }
        // the talk secret behind a web device's talk handle, sealed for the key page's storage under the purpose `talk` (rule 390)
        "web_device.seal_talk_rest" => {
            let device = state.web_device(args.handle("handle")?)?;
            let talk = state.talk(args.handle("talk")?)?;
            Ok(results([("sealed", Tape::Bytes(device.seal_talk_rest(talk, state.rest_key(args.handle("rest")?)?, random)?))]))
        }
        "web_device.open_talk_rest" => {
            let device = state.web_device(args.handle("handle")?)?;
            let talk = device.open_talk_rest(state.rest_key(args.handle("rest")?)?, number_of(args)?, args.bytes("sealed")?)?;
            talk_held(talk, state)
        }
        // one of the browser's store of chats' device-cache envelopes (rule 199; the client protocol's rule 1176), but in the Workers' module
        #[cfg(any(not(target_arch = "wasm32"), feature = "vectors", not(feature = "workers")))]
        "web_device.seal_chats" | "web_device.open_chats" => chats(operation, args, state, random),
        "web_device.seal_rest" => {
            let device = state.web_device(args.handle("handle")?)?;
            let sealed = device.seal_rest(state.rest_key(args.handle("unlock")?)?, state.rest_key(args.handle("vault")?)?, random)?;
            let scopes = sealed
                .scopes
                .iter()
                .map(|held| {
                    Ok(results([("scope", Tape::text(&held.scope)), ("epoch", Tape::Int(i64::from(held.epoch))), ("sealed", Tape::bytes(&held.sealed))]))
                })
                .collect::<Result<Vec<_>, Fault>>()?;
            Ok(results([("recipient", Tape::Bytes(sealed.recipient)), ("scopes", Tape::Array(scopes))]))
        }
        "web_device.open_rest" => {
            let scopes = args
                .maps("scopes")?
                .into_iter()
                .map(|held| Ok(SealedScope { scope: String::from(held.text("scope")?), epoch: epoch_of(held)?, sealed: held.bytes("sealed")?.to_vec() }))
                .collect::<Result<Vec<_>, Fault>>()?;
            let device = WebDevice::open_rest(
                *args.array_of("id")?,
                *args.array_of("account")?,
                state.rest_key(args.handle("unlock")?)?,
                state.rest_key(args.handle("vault")?)?,
                args.bytes("recipient")?,
                &scopes,
            )?;
            let handle = state.keep(Object::WebDevice(Box::new(device)))?;
            Ok(results([("handle", handle)]))
        }
        "web_device.open_scope_wrap" => {
            let (scope, epoch, wrap) = (args.text("scope")?, epoch_of(args)?, args.bytes("envelope")?);
            state.with_web_device_and_chain(args.handle("handle")?, args.handle("chain")?, |device, chain| {
                Ok(device.open_scope_wrap(chain, scope, epoch, wrap)?)
            })?;
            Ok(results([("scope", Tape::text(scope)), ("epoch", Tape::Int(i64::from(epoch)))]))
        }
        "web_device.epochs" => {
            let epochs = state
                .web_device(args.handle("handle")?)?
                .epochs()
                .into_iter()
                .map(|(scope, epoch)| results([("scope", Tape::text(&scope)), ("epoch", Tape::Int(i64::from(epoch)))]))
                .collect();
            Ok(results([("scopes", Tape::Array(epochs))]))
        }
        "web_device.open_login_labels" => {
            let chain = vault_chain(args, state)?;
            let record = Record { kind: args.text("kind")?, id: args.text("id")?, version: args.uint("version")? };
            let labels = state.web_device(args.handle("handle")?)?.open_login_labels(chain, &record, args.nullable_uint("seen")?, args.bytes("envelope")?)?;
            Ok(results([("labels", from_value(&sylo_crypto_core::cbor::Value::Map(labels)))]))
        }
        "web_device.open_lock_item" => {
            let chain = vault_chain(args, state)?;
            let record = Record { kind: args.text("kind")?, id: args.text("id")?, version: args.uint("version")? };
            let opened = state.web_device(args.handle("handle")?)?.open_lock_item(chain, &record, args.nullable_uint("seen")?, args.bytes("envelope")?)?;
            Ok(results([("lock", Tape::bytes(&opened.id)), ("kid", Tape::bytes(&opened.kid)), ("ls", Tape::bytes(opened.ls.expose()))]))
        }
        "web_device.open_otp_labels" => {
            let chain = vault_chain(args, state)?;
            let labels = state.web_device(args.handle("handle")?)?.open_otp_labels(chain, &served(args)?)?;
            Ok(results([("labels", from_value(&sylo_crypto_core::cbor::Value::Map(labels)))]))
        }
        "web_device.seal_login_fill" => {
            let chain = vault_chain(args, state)?;
            let field = Field::from_name(args.text("field")?).ok_or_else(|| misuse("field is password or code"))?;
            let (key, run, fill) = (args.bytes("key")?, args.text("run")?, args.bytes("fill")?);
            let target = Target { key, run, fill, field, origin: args.text("origin")?, top: args.text("top")?, exp: args.uint("exp")?, now: args.uint("now")? };
            let sealed = state.web_device(args.handle("handle")?)?.seal_login_fill(chain, &served(args)?, &target, random)?;
            Ok(results([("sealed", Tape::Bytes(sealed))]))
        }
        "web_device.seal_otp_fill" => {
            let chain = vault_chain(args, state)?;
            let field = Field::from_name(args.text("field")?).ok_or_else(|| misuse("field is password or code"))?;
            let (key, run, fill) = (args.bytes("key")?, args.text("run")?, args.bytes("fill")?);
            let target = CodeTarget { key, run, fill, field, origin: args.text("origin")?, top: args.text("top")?, now: args.uint("now")? };
            let sealed = state.web_device(args.handle("handle")?)?.seal_otp_fill(chain, &served(args)?, &target, random)?;
            Ok(results([("sealed", Tape::Bytes(sealed))]))
        }
        _ => Err(unknown(operation)),
    }
}

/// The proofs a web device's `background` key signs (rules 47 and 51), made with no chain and no secret: `request_prepare` and
/// `connection_prepare` give the body and the message `WebCrypto` signs, `finish` the proof from the signature.
pub(super) fn proof(operation: &str, args: Args<'_>, random: &mut dyn Random) -> Result<Tape, Fault> {
    match operation {
        "web_proof.request_prepare" => {
            let (body, message) = web_device::request_proof_body(
                args.array_of("account")?,
                args.array_of("bundle")?,
                args.array_of("by")?,
                args.array_of("request")?,
                args.uint("at")?,
                random,
            )?;
            Ok(results([("body", Tape::Bytes(body)), ("message", Tape::Bytes(message))]))
        }
        "web_proof.connection_prepare" => {
            let (body, message) = web_device::connection_proof_body(
                args.array_of("account")?,
                args.array_of("bundle")?,
                args.array_of("by")?,
                args.array_of("aud")?,
                args.array_of("challenge")?,
            )?;
            Ok(results([("body", Tape::Bytes(body)), ("message", Tape::Bytes(message))]))
        }
        "web_proof.finish" => {
            let kind = ProofKind::parse(args.text("type")?).map_err(|_| misuse("type is request or connection"))?;
            let proof = web_device::proof_statement(kind, args.bytes("body")?, args.array_of("key")?, args.bytes("signature")?)?;
            Ok(results([("proof", Tape::Bytes(proof))]))
        }
        _ => Err(unknown(operation)),
    }
}
