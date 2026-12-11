//! The service-request signature (backend API spec, rules 11 to 16) and its keys, place tokens (rule 141 there), request digests (crypto
//! objects spec, rule 96), and rule 14's check of an Ed25519 public key.

use sylo_crypto_core::Code;
use sylo_crypto_core::cbor::{Map, Value};
use sylo_crypto_core::ed25519;
use sylo_crypto_core::place::{self, Caller, NamedKey};
use sylo_crypto_core::random::Random;
use sylo_crypto_core::service::{self, Backend, Body, Received, ServiceKey, Signed};
use sylo_crypto_core::verify;

use super::{Args, Fault, Object, State, from_value, int, misuse, results, to_value, unknown};
use crate::tape::Tape;

pub(super) fn dispatch(operation: &str, args: Args<'_>, state: &mut State, random: &mut dyn Random) -> Result<Tape, Fault> {
    match operation {
        "service_key.create" => {
            let key = service::create_service_key(random)?;
            Ok(results([("secret", Tape::bytes(key.secret.expose())), ("public", Tape::bytes(&key.public))]))
        }
        "ed25519.check_key" => {
            ed25519::PublicKey::parse(args.bytes("key")?)?;
            Ok(results([]))
        }
        "service_key.import" => {
            let key = ServiceKey::from_bytes(args.bytes("secret")?).map_err(|_| misuse("a service key is 32 bytes"))?;
            Ok(results([("handle", state.keep(Object::ServiceKey(key))?)]))
        }
        "service_key.public" => Ok(results([("public", Tape::bytes(&state.service_key(args.handle("handle")?)?.public()?))])),
        "service_key.sign" => sign(args, state),
        "service.verify" => verify_request(args, state),
        "service_key.sign_place" => sign_place(args, state),
        "place.verify" => verify_place(args, state),
        "request.digest" => {
            let digest = verify::request_digest_from_body_digest(state.environment()?, args.text("method")?, args.text("target")?, &body(args)?.digest())?;
            Ok(results([("digest", Tape::bytes(&digest))]))
        }
        _ => Err(unknown(operation)),
    }
}

/// A request's body, or its SHA-256 (`bodyDigest`): exactly one. The signed string and the request digest hold only the SHA-256 (backend API
/// spec, rule 12; crypto objects spec, rule 96), so either gives the same.
fn body(args: Args<'_>) -> Result<Body<'_>, Fault> {
    match (args.present("body"), args.present("bodyDigest")) {
        (true, false) => Ok(Body::Bytes(args.bytes("body")?)),
        (false, true) => Ok(Body::Digest(args.array_of::<32>("bodyDigest")?)),
        _ => Err(misuse("a request carries its body or the body's SHA-256, exactly one")),
    }
}

fn sign(args: Args<'_>, state: &State) -> Result<Tape, Fault> {
    let key = state.service_key(args.handle("handle")?)?;
    let signed = Signed {
        env: state.environment()?,
        key: args.text("key")?,
        method: args.text("method")?,
        target: args.text("target")?,
        account: args.text("account")?,
        intent: args.optional_text("intent")?,
        time: args.text("time")?,
        nonce: args.text("nonce")?,
        body: body(args)?,
    };
    Ok(results([("signature", Tape::bytes(&key.sign(&signed)?))]))
}

fn verify_request(args: Args<'_>, state: &State) -> Result<Tape, Fault> {
    let keys_in = args.map("keys")?;
    let keys: Vec<(&str, &[u8])> = keys_in.0.keys().map(|name| Ok((name.as_str(), keys_in.bytes(name)?))).collect::<Result<_, Fault>>()?;
    let headers_in = args.map("headers")?;
    let header_values: Vec<(&str, Vec<&str>)> =
        headers_in.0.keys().map(|name| Ok((name.as_str(), headers_in.text_list(name)?))).collect::<Result<_, Fault>>()?;
    let headers: Vec<(&str, &[&str])> = header_values.iter().map(|(name, values)| (*name, values.as_slice())).collect();
    // Required, an empty list for a caller whose own store checks nonces, so a caller that forgot it is misuse rather than "none seen".
    let seen = args.byte_list("seen")?;
    let backend = Backend { env: state.environment()?, keys: &keys, now: args.uint("now")? };
    let received = Received { method: args.text("method")?, target: args.text("target")?, headers: &headers, body: body(args)? };
    let request = service::verify_request(&backend, &received, &|nonce| seen.contains(&nonce.as_slice()))?;
    Ok(results([
        ("key", Tape::text(&request.key)),
        ("account", Tape::text(&request.account)),
        ("accountId", Tape::bytes(&request.account_id)),
        ("intent", request.intent.as_deref().map_or(Tape::Null, Tape::text)),
        ("nonce", Tape::bytes(&request.nonce)),
        ("time", int(request.time)?),
    ]))
}

/// The edge's place token (backend API spec, rule 141), in the instance's environment, ready to send: the core writes the token whole.
fn sign_place(args: Args<'_>, state: &State) -> Result<Tape, Fault> {
    let key = state.service_key(args.handle("handle")?)?;
    let token = place::sign_place(
        key,
        state.environment()?,
        args.text("key")?,
        args.uint("at")?,
        args.text("country")?,
        args.optional_text("region")?,
        args.optional_text("city")?,
    )
    .map_err(|_| misuse("a place token names an edge key by id text, a country of two characters from A to Z and 0 to 9, and a time"))?;
    Ok(results([("token", from_value(&Value::Map(token.to_map()?)))]))
}

/// The backend's check of a place token (rule 141), in the instance's environment, against its service keys with whose each is.
fn verify_place(args: Args<'_>, state: &State) -> Result<Tape, Fault> {
    let keys_in = args.map("keys")?;
    let keys = keys_in
        .0
        .keys()
        .map(|name| {
            let key = keys_in.map(name)?;
            let caller = match key.text("caller")? {
                "edge" => Caller::Edge,
                "keyrelease" => Caller::KeyRelease,
                _ => return Err(misuse("a service key's caller is edge or keyrelease")),
            };
            Ok(NamedKey { name: name.as_str(), public: key.bytes("pk")?, caller })
        })
        .collect::<Result<Vec<_>, Fault>>()?;
    // The token as the request carried it, every member: one of another shape is refused, never a broken contract.
    let mut token = Map::new();
    for (name, value) in args.map("place")?.0 {
        let value = to_value(value).map_err(|_| Fault::Refused(Code::PlaceRefused))?;
        token.insert(name, value).map_err(|_| Fault::Refused(Code::PlaceRefused))?;
    }
    let place = place::verify_place(state.environment()?, &keys, args.uint("now")?, &token)?;
    let part = |part: &Option<String>| part.as_deref().map_or(Tape::Null, Tape::text);
    Ok(results([("country", Tape::text(&place.country)), ("region", part(&place.region)), ("city", part(&place.city))]))
}
