//! Making objects: each one encoded canonically, with `v`, `type` and the signer's `by` filled in, then decoded again as rule 48 says before
//! anyone gets its bytes, so the core never hands out an object its own verifiers would refuse.

use alloc::vec::Vec;

use zeroize::Zeroizing;

use crate::cbor::{self, Map, Value};
use crate::check::ScopeEpoch;
use crate::ed25519::Seed;
use crate::envelope;
use crate::error::{Code, Result};
use crate::es256;
use crate::hash::{HASH_LEN, KeyAlg, key_id};
use crate::kem::KEM_X25519;
use crate::keys::Activation;
use crate::object::{self, ObjectType};
use crate::random::Random;
use crate::secret::Secret;
use crate::sign::{SigningKey, sign_object};

/// The key id a signed object names its signer by (rule 12): the algorithm's name with the public key.
///
/// # Errors
/// [`Code::Internal`] only if the library fails.
pub fn signer_kid(key: SigningKey<'_>) -> Result<[u8; HASH_LEN]> {
    match key {
        SigningKey::Ed25519(seed) => key_id(KeyAlg::Named("ed25519"), &seed.public()?),
        SigningKey::Es256(private) => key_id(KeyAlg::Named("es256"), &private.public()?),
    }
}

/// The body of an object of type `kind`: `members` with `v` and `type` set, and `by` too when `by` is given.
fn body(kind: ObjectType, members: &Map, by: Option<&[u8; HASH_LEN]>) -> Result<Map> {
    // A chat's key set, a card entry and a member entry say with a `by` of their own whose card signs them (rules 378, 381 and 384), which their
    // caller gives.
    let filled: &[&str] =
        if matches!(kind, ObjectType::ChatKeys | ObjectType::ChatCard | ObjectType::ChatMember) { &["v", "type"] } else { &["v", "type", "by"] };
    let mut body = members.without(filled);
    body.insert("v", Value::Int(1))?;
    body.insert("type", Value::text(kind.name()))?;
    if let Some(by) = by {
        body.insert("by", Value::bytes(by))?;
    }
    Ok(body)
}

/// An unsigned object of type `kind` (an action object, an activation key) from its members, checked as rule 48 checks it.
///
/// # Errors
/// [`Code::Internal`] for a signed type or an envelope; else the code rule 48 refuses the object with.
pub fn encode_object(kind: ObjectType, members: &Map) -> Result<Vec<u8>> {
    if kind.is_signed() || kind == ObjectType::Envelope {
        return Err(Code::Internal);
    }
    let bytes = cbor::encode(&Value::Map(body(kind, members, None)?)).map_err(|_| Code::InvalidObject)?;
    object::decode(kind, &bytes)?;
    Ok(bytes)
}

/// A signed object of type `kind` from its members, signed by `key`: `v`, `type` and, for every type that names its signer
/// ([`ObjectType::names_signer`]), `by` (the key's id) are filled in, and the result is decoded as rule 48 says before it is returned.
///
/// # Errors
/// [`Code::Internal`] for an unsigned type; else the code rule 48 refuses the object with.
pub fn sign_object_of(kind: ObjectType, members: &Map, key: SigningKey<'_>, random: &mut dyn Random) -> Result<Vec<u8>> {
    if !kind.is_signed() {
        return Err(Code::Internal);
    }
    let by = if kind.names_signer() { Some(signer_kid(key)?) } else { None };
    let body = cbor::encode(&Value::Map(body(kind, members, by.as_ref())?)).map_err(|_| Code::InvalidObject)?;
    let signed = sign_object(key, &body, random)?;
    object::decode(kind, &signed)?;
    Ok(signed)
}

/// The body of a signed object of type `kind` that the key whose id is `by` signs: `members` with `v`, `type` and `by` set, encoded. What a
/// device whose key the platform holds hands it to sign, as `T("sylo/v1/signed", body)` (rule 46).
///
/// # Errors
/// [`Code::Internal`] for an unsigned type, or one whose body names no `by` (a bundle head, a peer card, a peer item, a line statement);
/// [`Code::InvalidObject`] for members the encoder refuses.
pub fn signed_body(kind: ObjectType, members: &Map, by: &[u8; HASH_LEN]) -> Result<Vec<u8>> {
    if !kind.names_signer() {
        return Err(Code::Internal);
    }
    cbor::encode(&Value::Map(body(kind, members, Some(by))?)).map_err(|_| Code::InvalidObject)
}

/// The body of a line statement that the key its members name as `key` signs (rule 356): `members` with `v` and `type` set, encoded. A
/// line statement names no `by`: it shows its signer's public key. What a device whose `biometric` key the platform holds hands it to sign.
///
/// # Errors
/// [`Code::InvalidObject`] for members the encoder refuses.
pub fn line_body(members: &Map) -> Result<Vec<u8>> {
    cbor::encode(&Value::Map(body(ObjectType::PeerLine, members, None)?)).map_err(|_| Code::InvalidObject)
}

/// The signed object `{body, sig}` of type `kind` (rule 46), decoded as rule 48 says before anyone gets its bytes. It checks no signature.
///
/// # Errors
/// The code rule 48 refuses the object with.
pub fn assemble(kind: ObjectType, body: &[u8], sig: &[u8; 64]) -> Result<Vec<u8>> {
    let signed = cbor::encode(&Value::Map(Map::new().with("body", Value::bytes(body))?.with("sig", Value::bytes(sig))?)).map_err(|_| Code::InvalidObject)?;
    object::decode(kind, &signed)?;
    Ok(signed)
}

fn time(value: u64) -> Result<Value> {
    i64::try_from(value).ok().filter(|value| *value <= cbor::MAX_INT).map(Value::Int).ok_or(Code::InvalidObject)
}

/// What an activation request names (crypto objects spec, rule 103): the account, the intent, the request's digest, and the request's own
/// `Sylo-Time` and `Sylo-Nonce` (backend API spec, rule 82).
#[derive(Debug, Clone, Copy)]
pub struct ActivationRequestFields<'a> {
    /// The account id `Sylo-Account` names.
    pub account: &'a [u8; HASH_LEN],
    /// The id of the intent `Sylo-Intent` names.
    pub intent: &'a [u8; HASH_LEN],
    /// The request digest (rule 96).
    pub request: &'a [u8; HASH_LEN],
    /// The request's `Sylo-Time`.
    pub at: u64,
    /// The 16 bytes the request's `Sylo-Nonce` carries.
    pub nonce: &'a [u8; 16],
}

/// An activation request (rule 103), signed by the activation's signing key: what the Durable Object sends with every service request
/// under an intent.
///
/// # Errors
/// [`Code::InvalidObject`] for a time past 2^53 - 1; [`Code::Internal`] if the library fails.
pub fn activation_request(activation: &Activation, fields: &ActivationRequestFields<'_>, random: &mut dyn Random) -> Result<Vec<u8>> {
    let members = Map::new()
        .with("account", Value::bytes(fields.account))?
        .with("intent", Value::bytes(fields.intent))?
        .with("request", Value::bytes(fields.request))?
        .with("at", time(fields.at)?)?
        .with("nonce", Value::bytes(fields.nonce))?;
    sign_object_of(ObjectType::ActivationRequest, &members, SigningKey::Ed25519(activation.signing()), random)
}

/// A scope-keys object (rule 44) of `keys`, in scope order, its plaintext wiped when dropped.
///
/// # Errors
/// [`Code::InvalidObject`] for a list rule 44 refuses: empty, past 32, out of order or repeated, or an unknown scope.
pub fn scope_keys_object(keys: &[(ScopeEpoch, &Secret<32>)]) -> Result<Zeroizing<Vec<u8>>> {
    let entries = keys
        .iter()
        .map(|(scope, secret)| {
            Ok(Value::Map(
                Map::new()
                    .with("scope", Value::text(&scope.scope))?
                    .with("epoch", Value::Int(i64::from(scope.epoch)))?
                    .with("secret", Value::bytes(secret.expose()))?,
            ))
        })
        .collect::<Result<Vec<_>>>()?;
    let map = Map::new().with("v", Value::Int(1))?.with("type", Value::text(ObjectType::ScopeKeys.name()))?.with("keys", Value::Array(entries))?;
    let bytes = Zeroizing::new(cbor::encode(&Value::Map(map)).map_err(|_| Code::InvalidObject)?);
    object::decode_scope_keys(&bytes)?;
    Ok(bytes)
}

/// The context of an envelope this spec defines: `{"use": use, name: id}` (rules 74, 83 and 84).
///
/// # Errors
/// [`Code::Internal`] only on a builder bug.
pub fn id_context(use_: &str, name: &str, id: &[u8; HASH_LEN]) -> Result<Map> {
    Map::new().with("use", Value::text(use_))?.with(name, Value::bytes(id))
}

/// Released keys sealed to a KEM public key under a context: intent keys to an activation (rule 74), a deposit to the key-release Worker
/// (rule 83), a release to an activation (rule 84). Unauthenticated: the reader checks what it opens against the bundle.
///
/// # Errors
/// As [`scope_keys_object`] and [`envelope::seal`].
pub fn seal_keys(public: &[u8], ctx: &Map, keys: &[(ScopeEpoch, &Secret<32>)], random: &mut dyn Random) -> Result<Vec<u8>> {
    let plaintext = scope_keys_object(keys)?;
    envelope::seal(KEM_X25519.into(), public, ctx, &plaintext, None, random)
}

/// An ES256 key's public half and id, for a key entry and for `by`.
///
/// # Errors
/// [`Code::Internal`] only if the library fails.
pub fn es256_entry(key: &es256::PrivateKey) -> Result<([u8; es256::PUBLIC_LEN], [u8; HASH_LEN])> {
    let public = key.public()?;
    Ok((public, key_id(KeyAlg::Named("es256"), &public)?))
}

/// The identity key's id, which a reset's cancel may name as `by` (rule 97).
///
/// # Errors
/// [`Code::Internal`] only if the library fails.
pub fn identity_kid(identity: &Seed) -> Result<[u8; HASH_LEN]> {
    key_id(KeyAlg::Named("ed25519"), &identity.public()?)
}
