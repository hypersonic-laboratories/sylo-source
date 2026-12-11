//! Signing objects (crypto objects spec, rule 46): a canonical body, signed over `T("sylo/v1/signed", body)`, carried as `{body, sig}`.

use alloc::vec::Vec;

use crate::cbor::{self, Map, Value};
use crate::ed25519::Seed;
use crate::error::{Code, Result};
use crate::es256;
use crate::hash;
use crate::random::Random;

/// A private key that signs objects: an Ed25519 seed (the identity key, an activation's signing key, the key-release Worker's) or an ES256
/// scalar (a dev device's software key).
#[derive(Debug, Clone, Copy)]
pub enum SigningKey<'a> {
    /// Ed25519, whose signatures are deterministic.
    Ed25519(&'a Seed),
    /// ES256, whose nonce is hedged with fresh randomness.
    Es256(&'a es256::PrivateKey),
}

/// The signed object `{body, sig}` for a body and its signature (rule 46).
fn signed_object(body: &[u8], sig: &[u8]) -> Result<Vec<u8>> {
    cbor::encode(&Value::Map(Map::new().with("body", Value::bytes(body))?.with("sig", Value::bytes(sig))?))
}

/// Refuses a body that isn't one canonical value of the profile.
fn check_body(body: &[u8]) -> Result<()> {
    cbor::decode(body, body.len()).map(drop)
}

/// Signs `body`, which must be one canonical CBOR value, and gives the signed object's bytes.
///
/// # Errors
/// [`Code::Malformed`] or [`Code::NonCanonical`] for a body that isn't one canonical value; [`Code::Internal`] if `random` fails.
pub fn sign_object(key: SigningKey<'_>, body: &[u8], random: &mut dyn Random) -> Result<Vec<u8>> {
    check_body(body)?;
    let message = hash::signed_input(body)?;
    match key {
        SigningKey::Ed25519(seed) => signed_object(body, &seed.sign(&message)?),
        SigningKey::Es256(private) => signed_object(body, &private.sign(&message, random)?),
    }
}

/// [`sign_object`] with ES256's deterministic RFC 6979 nonce, so vectors can compare signatures. Tests only (rule 17).
///
/// # Errors
/// As [`sign_object`].
#[cfg(any(test, feature = "test-inputs"))]
pub fn sign_object_deterministic(key: SigningKey<'_>, body: &[u8]) -> Result<Vec<u8>> {
    check_body(body)?;
    let message = hash::signed_input(body)?;
    match key {
        SigningKey::Ed25519(seed) => signed_object(body, &seed.sign(&message)?),
        SigningKey::Es256(private) => signed_object(body, &private.sign_deterministic(&message)?),
    }
}

/// Encodes a body map and signs it.
///
/// # Errors
/// As [`sign_object`], and [`Code::Malformed`] for a map the encoder refuses.
pub fn sign_map(key: SigningKey<'_>, body: &Map, random: &mut dyn Random) -> Result<Vec<u8>> {
    let body = cbor::encode(&Value::Map(body.clone())).map_err(|_| Code::Internal)?;
    sign_object(key, &body, random)
}
