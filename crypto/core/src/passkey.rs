//! A web device's passkey signatures (crypto objects spec, rules 247 to 249): a `WebAuthn` assertion whose challenge is the hash of the
//! object's tagged body, made on the environment's key page with the person verified, and an ES256 signature over `authenticatorData ||
//! SHA-256(clientDataJSON)`.

use alloc::vec::Vec;

use crate::b64u;
use crate::cbor::{self, Value, Window};
use crate::check::members;
use crate::error::{Code, Result};
use crate::es256;
use crate::hash::{self, sha256};
use crate::json::{self, Json};
use crate::object::Assertion;

/// User present (rule 249, step 5).
const UP: u8 = 0x01;
/// User verified (rule 249, step 5).
const UV: u8 = 0x04;
/// Backup eligible: the passkey may be synced.
const BE: u8 = 0x08;
/// Backup state: the passkey is synced.
const BS: u8 = 0x10;
/// Attested credential data, which only a registration carries.
const AT: u8 = 0x40;
/// Extension data after the 37th byte.
const ED: u8 = 0x80;
/// The relying party id's hash, the flags byte and the signature counter.
const AD_MIN: usize = 37;
/// The most `authenticatorData` and `clientDataJSON` may each be (rule 248).
const ASSERTION_MAX: usize = 1024;

/// Where an environment's key page lives (rule 249's table): the origin its assertions name, its relying party id, and the app's origin
/// that frames it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Environment<'a> {
    /// The key page's origin, compared byte for byte with `clientDataJSON`'s `origin`.
    pub key_origin: &'a str,
    /// The relying party id, whose SHA-256 begins `authenticatorData`.
    pub rp_id: &'a str,
    /// The app's origin, the one top origin a cross-origin assertion may name.
    pub app_origin: &'a str,
}

impl Environment<'static> {
    /// `production`.
    pub const PRODUCTION: Self = Self { key_origin: "https://keys.sylo.im", rp_id: "keys.sylo.im", app_origin: "https://app.sylo.im" };
    /// `staging`.
    pub const STAGING: Self = Self { key_origin: "https://keys.staging.sylo.im", rp_id: "keys.staging.sylo.im", app_origin: "https://app.staging.sylo.im" };

    /// The environment the spec fixes by name; `preview` and `local` come from the deployment's own build instead (the backend API spec's
    /// rule 147), never from a request.
    pub fn named(name: &str) -> Option<Self> {
        match name {
            "production" => Some(Self::PRODUCTION),
            "staging" => Some(Self::STAGING),
            _ => None,
        }
    }
}

/// What a verified passkey signature also says (rule 249): whether the passkey may be synced to the person's other computers (BE), and
/// whether it was when it signed (BS).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Flags {
    /// BE: the passkey may be synced.
    pub be: bool,
    /// BS: the passkey was synced when it signed.
    pub bs: bool,
}

/// The challenge a key page asks the authenticator to sign for `body` (rule 248): the base64url, unpadded, of `H(T("sylo/v1/signed",
/// body))`.
///
/// # Errors
/// [`Code::Internal`] only on a body too long to encode, which no decoded one is.
pub fn challenge(body: &[u8]) -> Result<alloc::string::String> {
    Ok(b64u::encode(&sha256(&hash::signed_input(body)?)))
}

/// Checks a passkey signature over `body` under the `webauthn-es256` key `pk` (rule 249), refusing with the first code that applies.
///
/// # Errors
/// `bad_signature`, `wrong_origin` or `not_verified`, in rule 249's order; `invalid_object` first for an `authenticatorData` or
/// `clientDataJSON` over rule 248's 1024 bytes, which no decoded object has.
pub fn verify(pk: &[u8], body: &[u8], sig: &[u8; 64], assertion: &Assertion, environment: &Environment<'_>) -> Result<Flags> {
    let (ad, cd) = (assertion.ad.as_slice(), assertion.cd.as_slice());
    if ad.len() > ASSERTION_MAX || cd.len() > ASSERTION_MAX {
        return Err(Code::InvalidObject);
    }
    // Step 1: the client protocol's strict JSON, so an escaped or repeated member reads the same everywhere.
    let client = json::read(cd).ok_or(Code::BadSignature)?;
    let Json::Object(_) = client else {
        return Err(Code::BadSignature);
    };
    let text = |name: &str| client.member(name).and_then(Json::as_text);
    let (Some(kind), Some(challenge_text), Some(origin)) = (text("type"), text("challenge"), text("origin")) else {
        return Err(Code::BadSignature);
    };
    let cross_origin = match client.member("crossOrigin") {
        None => false,
        Some(Json::Bool(cross)) => *cross,
        Some(_) => return Err(Code::BadSignature),
    };
    let top_origin = match client.member("topOrigin") {
        None => None,
        Some(Json::Text(top)) => Some(top.as_str()),
        Some(_) => return Err(Code::BadSignature),
    };
    // Step 2.
    if kind != "webauthn.get" || challenge_text != challenge(body)? {
        return Err(Code::BadSignature);
    }
    // Step 3: a frame inside any page but the app's, or one whose browser doesn't name its top origin, gets no signature that counts.
    if origin != environment.key_origin || (cross_origin && top_origin != Some(environment.app_origin)) {
        return Err(Code::WrongOrigin);
    }
    // Step 4.
    let (Some(rp_hash), Some(&flags), true) = (ad.get(..32), ad.get(32), ad.len() >= AD_MIN) else {
        return Err(Code::BadSignature);
    };
    if rp_hash != sha256(environment.rp_id.as_bytes()) {
        return Err(Code::WrongOrigin);
    }
    // Step 5.
    if flags & UP == 0 || flags & UV == 0 {
        return Err(Code::NotVerified);
    }
    // Step 6: no registration's flag, no sync without eligibility, and nothing after the counter unless extension data is said to follow.
    if flags & AT != 0 || (flags & BS != 0 && flags & BE == 0) || (flags & ED == 0 && ad.len() > AD_MIN) {
        return Err(Code::BadSignature);
    }
    // Step 7: the counter and extension outputs are signed but never read; replays are refused by each object's own members.
    let mut message = Vec::with_capacity(ad.len().saturating_add(32));
    message.extend_from_slice(ad);
    message.extend_from_slice(&sha256(cd));
    if !es256::verify(pk, &message, sig) {
        return Err(Code::BadSignature);
    }
    Ok(Flags { be: flags & BE != 0, bs: flags & BS != 0 })
}

/// [`verify`] on a passkey-signed object's bytes, read as rule 48's steps 2 and 3 read one, without its limits: a canonical map of exactly
/// `body`, `sig`, `ad` and `cd` within their bounds, its body a canonical map. The body's members are its type's to check.
///
/// # Errors
/// `malformed`, `non_canonical` or `invalid_object` from reading the map, `malformed` or `non_canonical` from reading the body, then
/// [`verify`]'s.
pub fn verify_object(pk: &[u8], data: &[u8], environment: &Environment<'_>) -> Result<Flags> {
    let (mut value, used, canonical) = cbor::decode_prefix(data, data.len(), Window::Whole)?;
    let Value::Map(outer) = &mut value else {
        return Err(Code::Malformed);
    };
    if used != data.len() {
        return Err(Code::Malformed);
    }
    if !canonical {
        return Err(Code::NonCanonical);
    }
    let outer = core::mem::take(outer);
    members(&outer, &["body", "sig", "ad", "cd"], &[])?;
    let body = outer.get("body").and_then(Value::as_bytes).ok_or(Code::InvalidObject)?;
    let sig: [u8; 64] = outer.get("sig").and_then(Value::as_bytes).and_then(|sig| sig.try_into().ok()).ok_or(Code::InvalidObject)?;
    let ad = outer.get("ad").and_then(Value::as_bytes).filter(|ad| (AD_MIN..=ASSERTION_MAX).contains(&ad.len())).ok_or(Code::InvalidObject)?;
    let cd = outer.get("cd").and_then(Value::as_bytes).filter(|cd| (1..=ASSERTION_MAX).contains(&cd.len())).ok_or(Code::InvalidObject)?;
    let (decoded, used, canonical) = cbor::decode_prefix(body, body.len(), Window::Whole)?;
    if used != body.len() || !matches!(decoded, Value::Map(_)) {
        return Err(Code::Malformed);
    }
    if !canonical {
        return Err(Code::NonCanonical);
    }
    verify(pk, body, &sig, &Assertion { ad: ad.to_vec(), cd: cd.to_vec() }, environment)
}

#[cfg(test)]
mod tests {
    use alloc::format;
    use alloc::vec::Vec;

    use super::{AD_MIN, BE, Environment, Flags, UP, UV, challenge, verify, verify_object};
    use crate::cbor::{Map, Value};
    use crate::error::Code;
    use crate::es256::PrivateKey;
    use crate::hash::sha256;
    use crate::object::{self, Assertion, ObjectType};

    const BODY: &[u8] = b"\xa2av\x01dtypeeother";

    fn key() -> PrivateKey {
        PrivateKey::from_bytes(&[7u8; 32]).unwrap()
    }

    fn ad(rp_id: &str, flags: u8) -> Vec<u8> {
        let mut ad = sha256(rp_id.as_bytes()).to_vec();
        ad.push(flags);
        ad.extend_from_slice(&[0, 0, 0, 0]);
        ad
    }

    fn cd(origin: &str, extra: &str) -> Vec<u8> {
        format!(r#"{{"type":"webauthn.get","challenge":"{}","origin":"{origin}"{extra}}}"#, challenge(BODY).unwrap()).into_bytes()
    }

    /// What a key page and its authenticator make: the signature over `ad || SHA-256(cd)`.
    fn assert(ad: Vec<u8>, cd: Vec<u8>) -> ([u8; 64], Assertion) {
        let mut message = ad.clone();
        message.extend_from_slice(&sha256(&cd));
        (key().sign_deterministic(&message).unwrap(), Assertion { ad, cd })
    }

    #[test]
    fn a_key_page_assertion_verifies_and_says_its_flags() {
        let pk = key().public().unwrap();
        let (sig, assertion) = assert(ad("keys.sylo.im", UP | UV | BE), cd("https://keys.sylo.im", ""));
        assert_eq!(verify(&pk, BODY, &sig, &assertion, &Environment::PRODUCTION), Ok(Flags { be: true, bs: false }));
        let framed = cd("https://keys.sylo.im", r#","crossOrigin":true,"topOrigin":"https://app.sylo.im""#);
        let (sig, assertion) = assert(ad("keys.sylo.im", UP | UV), framed);
        assert_eq!(verify(&pk, BODY, &sig, &assertion, &Environment::PRODUCTION), Ok(Flags { be: false, bs: false }));
    }

    #[test]
    fn the_app_origin_and_another_relying_party_are_refused_before_the_flags() {
        let pk = key().public().unwrap();
        let (sig, assertion) = assert(ad("keys.sylo.im", UP), cd("https://app.sylo.im", ""));
        assert_eq!(verify(&pk, BODY, &sig, &assertion, &Environment::PRODUCTION), Err(Code::WrongOrigin));
        let (sig, assertion) = assert(ad("sylo.im", UP), cd("https://keys.sylo.im", ""));
        assert_eq!(verify(&pk, BODY, &sig, &assertion, &Environment::PRODUCTION), Err(Code::WrongOrigin));
        let (sig, assertion) = assert(ad("keys.sylo.im", UP), cd("https://keys.sylo.im", ""));
        assert_eq!(verify(&pk, BODY, &sig, &assertion, &Environment::PRODUCTION), Err(Code::NotVerified));
    }

    #[test]
    fn a_short_authenticator_data_is_a_bad_signature_not_a_panic() {
        let pk = key().public().unwrap();
        for len in [0, 31, 32, 33, AD_MIN - 1] {
            let mut short = ad("keys.sylo.im", UP | UV);
            short.truncate(len);
            let (sig, assertion) = assert(short, cd("https://keys.sylo.im", ""));
            assert_eq!(verify(&pk, BODY, &sig, &assertion, &Environment::PRODUCTION), Err(Code::BadSignature), "{len} bytes");
        }
    }

    #[test]
    fn only_production_and_staging_are_named() {
        assert_eq!(Environment::named("staging"), Some(Environment::STAGING));
        assert_eq!(Environment::named("local"), None);
        assert_eq!(Environment::named("Production"), None);
    }

    #[test]
    fn a_passkey_signed_object_has_no_rule_46_signature_and_only_some_types_take_the_form() {
        let (sig, assertion) = assert(ad("keys.sylo.im", UP | UV), cd("https://keys.sylo.im", ""));
        let mut outer = Map::new();
        outer.insert("body", Value::bytes(BODY)).unwrap();
        outer.insert("sig", Value::bytes(&sig)).unwrap();
        outer.insert("ad", Value::bytes(&assertion.ad)).unwrap();
        outer.insert("cd", Value::bytes(&assertion.cd)).unwrap();
        let data = crate::cbor::encode(&Value::Map(outer)).unwrap();
        assert_eq!(verify_object(&key().public().unwrap(), &data, &Environment::PRODUCTION), Ok(Flags { be: false, bs: false }));
        // The body names another type, so decoding stops at the type; what matters is that the four-member form is read only for the
        // types a passkey signs.
        assert_eq!(object::decode(ObjectType::Approval, &data).err(), Some(Code::WrongType));
        assert_eq!(object::decode(ObjectType::Connection, &data).err(), Some(Code::InvalidObject));
    }
}
