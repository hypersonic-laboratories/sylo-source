//! A web device's unlock statement and resume proof (crypto objects spec, rules 295 and 296): one `WebAuthn` assertion, with the person
//! verified on the key page's origin, signs a `web-unlock` that names a fresh in-memory key, and that key signs a `web-resume` over each
//! connection's challenge. The edge's check ([`verify`]) is what lets a connection of a web device answer a sign-in: a copied browser profile
//! holds the background key that proves a connection, but never the passkey's assertion nor the unlock key, which lives in memory only.

use alloc::string::String;
use alloc::vec::Vec;

use crate::cbor::{Map, Value};
use crate::chain::Chain;
use crate::check::{array_of, bytes_of, u64_of};
use crate::error::{Code, Result};
use crate::es256;
use crate::hash::{self, HASH_LEN};
use crate::make;
use crate::object::{self, ObjectType, Role};
use crate::passkey;

/// How long an unlock statement counts (rule 295): 12 hours from its `at`.
pub const UNLOCK_LIFETIME: u64 = 43_200_000;
/// How far ahead of the verifier's clock a statement's `at` may lie (rule 295): 5 minutes, for the key page's clock.
pub const UNLOCK_SKEW: u64 = 300_000;

/// What a verified unlock statement says (rule 295).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Unlocked {
    /// The web entry's id: the device that proved the connection and whose passkey signed the statement.
    pub device: [u8; 16],
    /// The statement's id (rule 11), which the edge keeps once the statement is spent.
    pub id: [u8; HASH_LEN],
    /// When the key page said it unlocked.
    pub at: u64,
    /// When the statement stops counting: `at` plus [`UNLOCK_LIFETIME`].
    pub until: u64,
    /// The passkey's BE flag (rule 249): it may be synced.
    pub be: bool,
    /// The passkey's BS flag (rule 249): it was synced when it signed.
    pub bs: bool,
}

/// Checks an unlock statement and the resume proof presented with it on one connection (rules 295 and 296), refusing with the first code
/// that applies: the statement as rule 48 reads a passkey-signed `web-unlock` (one signed as rule 46 says is `invalid_object`); its account; its `by` a known key of the chain's last head at
/// `now` (rule 251); that key a `passkey`; its device the statement's `device` and the one whose key proved the connection (`proved`,
/// rule 250); the assertion (rule 249) against the chain's environment; the statement's age; then the resume proof as rule 48 reads a
/// `web-resume`, its account, the statement it names, its signature under the statement's unlock key, and its activation and challenge.
///
/// # Errors
/// Rule 48's codes for either object, `invalid_object` for a statement without an assertion, `wrong_account`, `unknown_key`, `wrong_key_role`, `wrong_device`, rule 249's `bad_signature`,
/// `wrong_origin` and `not_verified`, `expired`, `bad_signature`, `wrong_audience` and `wrong_challenge`.
pub fn verify(
    chain: &Chain,
    statement: &[u8],
    resume: &[u8],
    proved: &[u8; 16],
    activation: &[u8; HASH_LEN],
    challenge: &[u8; HASH_LEN],
    now: u64,
) -> Result<Unlocked> {
    let unlock = object::decode(ObjectType::WebUnlock, statement)?;
    // Only a passkey signs it (rule 250): one signed as rule 46 says decodes, as every type a passkey may sign does, and is no statement.
    let (Some(assertion), Some(sig)) = (&unlock.assertion, &unlock.sig) else {
        return Err(Code::InvalidObject);
    };
    let map = &unlock.map;
    if array_of::<HASH_LEN>(map, "account")? != *chain.account() {
        return Err(Code::WrongAccount);
    }
    let key = chain.signer(bytes_of(map, "by")?, Some(now)).ok_or(Code::UnknownKey)?;
    if key.role != Role::Passkey {
        return Err(Code::WrongKeyRole);
    }
    let device = array_of::<16>(map, "device")?;
    if key.device != device || device != *proved {
        return Err(Code::WrongDevice);
    }
    let environment = chain.environment().ok_or(Code::WrongOrigin)?;
    let flags = passkey::verify(&key.pk, &unlock.body, sig, assertion, environment)?;
    let at = u64_of(map, "at")?;
    let until = at.saturating_add(UNLOCK_LIFETIME);
    if at > now.saturating_add(UNLOCK_SKEW) || until <= now {
        return Err(Code::Expired);
    }
    let id = unlock.id()?;
    let proof = object::decode(ObjectType::WebResume, resume)?;
    let body = &proof.map;
    if array_of::<HASH_LEN>(body, "account")? != *chain.account() {
        return Err(Code::WrongAccount);
    }
    if array_of::<HASH_LEN>(body, "unlock")? != id {
        return Err(Code::UnknownKey);
    }
    if !es256::verify(bytes_of(map, "key")?, &hash::signed_input(&proof.body)?, proof.signature()?) {
        return Err(Code::BadSignature);
    }
    if array_of::<HASH_LEN>(body, "aud")? != *activation {
        return Err(Code::WrongAudience);
    }
    if array_of::<HASH_LEN>(body, "challenge")? != *challenge {
        return Err(Code::WrongChallenge);
    }
    Ok(Unlocked { device, id, at, until, be: flags.be, bs: flags.bs })
}

/// An unlock statement's body (rule 295) for the key page to have its passkey sign, and the challenge the assertion is asked for: the
/// base64url of `H(T("sylo/v1/signed", body))` (rule 248). `by` is the id of the web entry's `passkey` key and `key` the unlock key the key
/// page made for this unlock.
///
/// # Errors
/// [`Code::InvalidKey`] for an unlock key that isn't a valid ES256 key (rule 15); [`Code::InvalidObject`] for a time past 2^53 - 1.
pub fn unlock_body(account: &[u8; HASH_LEN], device: &[u8; 16], by: &[u8; HASH_LEN], key: &[u8; es256::PUBLIC_LEN], at: u64) -> Result<(Vec<u8>, String)> {
    if !es256::public_valid(key) {
        return Err(Code::InvalidKey);
    }
    let at = i64::try_from(at).map_err(|_| Code::InvalidObject)?;
    let members =
        Map::new().with("account", Value::bytes(account))?.with("device", Value::bytes(device))?.with("key", Value::bytes(key))?.with("at", Value::Int(at))?;
    let body = make::signed_body(ObjectType::WebUnlock, &members, by)?;
    // The body alone is no object: assembling it with a stand-in signature has rule 48 refuse a body it wouldn't read.
    make::assemble(ObjectType::WebUnlock, &body, &[0; 64])?;
    let challenge = passkey::challenge(&body)?;
    Ok((body, challenge))
}

/// The unlock statement from its body and the assertion the passkey made over its challenge: the signature (made low, rule 15) and the
/// assertion's `authenticatorData` and `clientDataJSON`, decoded as rule 48 reads a passkey-signed object before it is returned. It checks
/// no signature: only [`verify`] does, against the chain.
///
/// # Errors
/// Rule 48's codes for the statement; [`Code::BadSignature`] for a signature that isn't 64 bytes with r and s in range.
pub fn unlock_statement(body: &[u8], sig: &[u8], ad: &[u8], cd: &[u8]) -> Result<Vec<u8>> {
    let sig = es256::low_s(sig)?;
    let outer = Map::new().with("body", Value::bytes(body))?.with("sig", Value::bytes(&sig))?.with("ad", Value::bytes(ad))?.with("cd", Value::bytes(cd))?;
    let statement = crate::cbor::encode(&Value::Map(outer)).map_err(|_| Code::InvalidObject)?;
    object::decode(ObjectType::WebUnlock, &statement)?;
    Ok(statement)
}

/// A resume proof's body (rule 296) and the message the unlock key's `WebCrypto` signs, `T("sylo/v1/signed", body)` (rule 46): the account,
/// the statement's id, the id of the activation key object `welcome` carried and the connection's challenge. It names no signer.
///
/// # Errors
/// [`Code::Internal`] only on a builder bug.
pub fn resume_body(account: &[u8; HASH_LEN], unlock: &[u8; HASH_LEN], aud: &[u8; HASH_LEN], challenge: &[u8; HASH_LEN]) -> Result<(Vec<u8>, Vec<u8>)> {
    let body = Map::new()
        .with("v", Value::Int(1))?
        .with("type", Value::text(ObjectType::WebResume.name()))?
        .with("account", Value::bytes(account))?
        .with("unlock", Value::bytes(unlock))?
        .with("aud", Value::bytes(aud))?
        .with("challenge", Value::bytes(challenge))?;
    let body = crate::cbor::encode(&Value::Map(body)).map_err(|_| Code::InvalidObject)?;
    make::assemble(ObjectType::WebResume, &body, &[0; 64])?;
    let message = hash::signed_input(&body)?;
    Ok((body, message))
}

/// The resume proof from its body and the signature the unlock key's `WebCrypto` made over the message: r and s, 32 bytes each, any s, made
/// low as rule 15 says, then checked under `key`.
///
/// # Errors
/// Rule 48's codes for the proof; [`Code::BadSignature`] for a signature that isn't 64 bytes, or doesn't verify under `key`.
pub fn resume_proof(body: &[u8], key: &[u8; es256::PUBLIC_LEN], signature: &[u8]) -> Result<Vec<u8>> {
    let sig = es256::low_s(signature).map_err(|_| Code::BadSignature)?;
    let proof = make::assemble(ObjectType::WebResume, body, &sig)?;
    if !es256::verify(key, &hash::signed_input(body)?, &sig) {
        return Err(Code::BadSignature);
    }
    Ok(proof)
}
