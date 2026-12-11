//! The service-request signature between the edge and the backend (backend API spec, rules 11 to 16): Ed25519 over a signed string the core
//! builds, made with the edge's service key and checked by the backend against the keys it knows.

use alloc::string::String;
use alloc::vec::Vec;

use crate::b64u;
use crate::cbor::MAX_INT;
use crate::check::is_id_text;
use crate::ed25519::{self, Seed};
use crate::error::{Code, Result};
use crate::hash::{HASH_LEN, sha256};
use crate::random::Random;
use crate::secret::Secret;

/// The first line of the signed string: this version's.
pub const LINE_ONE: &str = "sylo-service-request/1";
/// How far a request's `Sylo-Time` may be from the backend's clock, either way.
pub const WINDOW: u64 = 60_000;

/// The members of a service request that its signature covers (rule 12), as sent.
#[derive(Debug, Clone, Copy)]
pub struct Signed<'a> {
    /// The backend's environment: `local`, `preview`, `staging` or `production`.
    pub env: &'a str,
    /// `Sylo-Key`: the name of the service key.
    pub key: &'a str,
    /// The method, as sent.
    pub method: &'a str,
    /// The target: the path and query, as sent.
    pub target: &'a str,
    /// `Sylo-Account`, as sent.
    pub account: &'a str,
    /// `Sylo-Intent`, as sent, or `None` when the request has none.
    pub intent: Option<&'a str>,
    /// `Sylo-Time`, as sent.
    pub time: &'a str,
    /// `Sylo-Nonce`, as sent.
    pub nonce: &'a str,
    /// The body as sent, or its SHA-256: the signed string holds only the SHA-256.
    pub body: Body<'a>,
}

/// The signed string (rule 12): ten lines joined by a line feed, with none after the last.
///
/// # Errors
/// [`Code::Internal`] when a field holds a line feed: the string would no longer say where one field ends, so two requests could share it
/// (`GET` with the target `/v1/x` and a line feed, and `GET`, a line feed and `/v1/x` with an empty target). No request the backend routes
/// holds one (rule 2 and the formats rule 15 checks), so only a broken caller passes one: a broken contract, not a refusal.
pub fn service_string(signed: &Signed<'_>) -> Result<String> {
    let intent = signed.intent.unwrap_or("");
    let fields = [signed.env, signed.key, signed.method, signed.target, signed.account, intent, signed.time, signed.nonce];
    if fields.iter().any(|field| field.contains('\n')) {
        return Err(Code::Internal);
    }
    let digest = b64u::encode(&signed.body.digest());
    let lines = [LINE_ONE, signed.env, signed.key, signed.method, signed.target, signed.account, intent, signed.time, signed.nonce, &digest];
    Ok(lines.join("\n"))
}

/// A new service key (rule 14), drawn from the platform's generator.
#[derive(Debug)]
pub struct NewServiceKey {
    /// Its 32-byte seed: what the edge Worker's secret holds, stored once by whoever made the key, and what [`ServiceKey::from_bytes`] takes.
    pub secret: Secret<{ ed25519::KEY_LEN }>,
    /// Its public key, for the backend's list of service keys.
    pub public: [u8; ed25519::KEY_LEN],
}

/// Makes a service key from the platform's generator, so the edge's key comes from the core rather than from anything around it.
///
/// # Errors
/// [`Code::Internal`] if the generator fails.
pub fn create_service_key(random: &mut dyn Random) -> Result<NewServiceKey> {
    let mut secret = Secret::zeroed();
    random.fill(secret.expose_mut())?;
    let public = Seed::from_bytes(secret.expose())?.public()?;
    Ok(NewServiceKey { secret, public })
}

/// The edge's service key: an Ed25519 seed, reaching the core once from the Worker's secret.
#[derive(Debug)]
pub struct ServiceKey(Seed);

impl ServiceKey {
    /// The key whose seed is `secret`.
    ///
    /// # Errors
    /// [`Code::Internal`] if `secret` isn't 32 bytes.
    pub fn from_bytes(secret: &[u8]) -> Result<Self> {
        Ok(Self(Seed::from_bytes(secret)?))
    }

    /// The public key the backend's list holds for this key.
    ///
    /// # Errors
    /// [`Code::Internal`] only if the library fails.
    pub fn public(&self) -> Result<[u8; ed25519::KEY_LEN]> {
        self.0.public()
    }

    /// The signature of a service request (rule 13): Ed25519 over the signed string's bytes.
    ///
    /// # Errors
    /// As [`service_string`], then as [`ServiceKey::public`].
    pub fn sign(&self, signed: &Signed<'_>) -> Result<[u8; ed25519::SIGNATURE_LEN]> {
        self.0.sign(service_string(signed)?.as_bytes())
    }

    /// The signature over a place token's text (backend API spec, rule 141), whose own first line keeps it apart from a service request's
    /// signed string; only [`crate::place::sign_place`] builds that text.
    pub(crate) fn sign_bytes(&self, message: &[u8]) -> Result<[u8; ed25519::SIGNATURE_LEN]> {
        self.0.sign(message)
    }
}

/// A request's body as its signer or the backend has it: its bytes, or their SHA-256, computed as the body streamed so it is never held
/// whole. The signed string holds only the SHA-256 (rule 12), so both give the same signature and the same check.
#[derive(Debug, Clone, Copy)]
pub enum Body<'a> {
    /// The body's bytes; empty when there is none.
    Bytes(&'a [u8]),
    /// The SHA-256 of the body's bytes.
    Digest(&'a [u8; HASH_LEN]),
}

impl Body<'_> {
    /// The body's SHA-256.
    pub fn digest(self) -> [u8; HASH_LEN] {
        match self {
            Body::Bytes(bytes) => sha256(bytes),
            Body::Digest(digest) => *digest,
        }
    }
}

/// The request as the backend received it, for [`verify_request`].
#[derive(Debug, Clone, Copy)]
pub struct Received<'a> {
    /// The method, as received.
    pub method: &'a str,
    /// The target, as received.
    pub target: &'a str,
    /// Every header's values, by lowercase name, in the order they came.
    pub headers: &'a [(&'a str, &'a [&'a str])],
    /// The body, or its SHA-256.
    pub body: Body<'a>,
}

/// What the backend knows when it checks a request: its environment, its service keys by name, its clock, and the nonces it has accepted.
#[derive(Debug, Clone, Copy)]
pub struct Backend<'a> {
    /// The backend's own environment.
    pub env: &'a str,
    /// Its 1 to 4 service public keys, by name.
    pub keys: &'a [(&'a str, &'a [u8])],
    /// Its clock.
    pub now: u64,
}

/// What a verified service request acts for (rule 15).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VerifiedRequest {
    /// The name of the key that signed it.
    pub key: String,
    /// `Sylo-Account`, as sent.
    pub account: String,
    /// The account id it names.
    pub account_id: [u8; 32],
    /// `Sylo-Intent`, as sent, if it carries one.
    pub intent: Option<String>,
    /// `Sylo-Nonce`'s 16 bytes, which the backend records in its shared store.
    pub nonce: [u8; 16],
    /// `Sylo-Time`.
    pub time: u64,
}

fn values<'a>(headers: &[(&'a str, &'a [&'a str])], name: &str) -> Vec<&'a str> {
    headers.iter().filter(|(header, _)| *header == name).flat_map(|(_, values)| values.iter().copied()).collect()
}

/// A decimal time with no sign and no leading zero, from 0 to 2^53 - 1 (rule 11).
fn decimal_time(text: &str) -> Option<u64> {
    let digits = (1..=16).contains(&text.len()) && text.bytes().all(|byte| byte.is_ascii_digit());
    let no_leading_zero = text == "0" || !text.starts_with('0');
    let value: u64 = if digits && no_leading_zero { text.parse().ok()? } else { return None };
    (value <= MAX_INT.unsigned_abs()).then_some(value)
}

/// Checks a service request's signature as rule 15 says, refusing with the first code that applies. `seen` says whether a nonce was
/// accepted before; the backend's real check and its record of the nonce are one atomic insert after this succeeds (rule 15), which no
/// pure function can be.
///
/// # Errors
/// [`Code::ServiceAuthMalformed`], [`Code::UnknownServiceKey`], [`Code::BadSignature`], [`Code::StaleRequest`], [`Code::ReplayedRequest`];
/// [`Code::Internal`] for a method, target or environment holding a line feed, as [`service_string`] says.
pub fn verify_request(backend: &Backend<'_>, received: &Received<'_>, seen: &dyn Fn(&[u8; 16]) -> bool) -> Result<VerifiedRequest> {
    let once = |name: &str| match values(received.headers, name).as_slice() {
        [value] => Ok(*value),
        _ => Err(Code::ServiceAuthMalformed),
    };
    let (key, account, time, nonce, signature) = (once("sylo-key")?, once("sylo-account")?, once("sylo-time")?, once("sylo-nonce")?, once("sylo-signature")?);
    let intent = match values(received.headers, "sylo-intent").as_slice() {
        [] => None,
        [intent] => Some(*intent),
        _ => return Err(Code::ServiceAuthMalformed),
    };
    let malformed = |valid: bool| if valid { Ok(()) } else { Err(Code::ServiceAuthMalformed) };
    malformed(is_id_text(key))?;
    let account_id = b64u::decode_exact::<32>(account).ok_or(Code::ServiceAuthMalformed)?;
    let time_value = decimal_time(time).ok_or(Code::ServiceAuthMalformed)?;
    let nonce_bytes = b64u::decode_exact::<16>(nonce).ok_or(Code::ServiceAuthMalformed)?;
    let signature_bytes = b64u::decode_exact::<64>(signature).ok_or(Code::ServiceAuthMalformed)?;
    if let Some(intent) = intent {
        malformed(b64u::decode_exact::<32>(intent).is_some())?;
    }
    let public = backend.keys.iter().find(|(name, _)| *name == key).map(|(_, public)| *public).ok_or(Code::UnknownServiceKey)?;
    let string =
        service_string(&Signed { env: backend.env, key, method: received.method, target: received.target, account, intent, time, nonce, body: received.body })?;
    if !ed25519::verify(public, string.as_bytes(), &signature_bytes) {
        return Err(Code::BadSignature);
    }
    if time_value.abs_diff(backend.now) > WINDOW {
        return Err(Code::StaleRequest);
    }
    if seen(&nonce_bytes) {
        return Err(Code::ReplayedRequest);
    }
    Ok(VerifiedRequest {
        key: String::from(key),
        account: String::from(account),
        account_id,
        intent: intent.map(String::from),
        nonce: nonce_bytes,
        time: time_value,
    })
}

#[cfg(test)]
mod tests {
    use super::{Backend, Body, Received, ServiceKey, Signed, create_service_key, service_string, verify_request};
    use crate::b64u;
    use crate::ed25519;
    use crate::error::Code;
    use crate::test_support::{Counter, T0};

    fn signed<'a>(method: &'a str, target: &'a str, account: &'a str, nonce: &'a str) -> Signed<'a> {
        Signed { env: "staging", key: "edge", method, target, account, intent: None, time: "1790000000000", nonce, body: Body::Bytes(b"") }
    }

    #[test]
    fn a_line_feed_in_a_field_is_refused_so_no_two_requests_share_a_string() {
        let (account, nonce) = (b64u::encode(&[1; 32]), b64u::encode(&[2; 16]));
        let key = ServiceKey::from_bytes(&[3; 32]).unwrap();
        // Joined by line feeds, these two would give one string: the lines `GET`, `/v1/x`, then an empty one, either way.
        for (method, target) in [("GET", "/v1/x\n"), ("GET\n/v1/x", "")] {
            assert_eq!(service_string(&signed(method, target, &account, &nonce)).err(), Some(Code::Internal));
            assert_eq!(key.sign(&signed(method, target, &account, &nonce)).err(), Some(Code::Internal));
        }
        let mut environment = signed("GET", "/v1/x", &account, &nonce);
        environment.env = "staging\n";
        assert_eq!(service_string(&environment).err(), Some(Code::Internal));

        let public = key.public().unwrap();
        let signature = b64u::encode(&key.sign(&signed("GET", "/v1/x", &account, &nonce)).unwrap());
        let (names, accounts, times, nonces, signatures) = (["edge"], [account.as_str()], ["1790000000000"], [nonce.as_str()], [signature.as_str()]);
        let headers: [(&str, &[&str]); 5] =
            [("sylo-key", &names), ("sylo-account", &accounts), ("sylo-time", &times), ("sylo-nonce", &nonces), ("sylo-signature", &signatures)];
        let keys: [(&str, &[u8]); 1] = [("edge", &public)];
        let backend = Backend { env: "staging", keys: &keys, now: T0 };
        let check = |method: &str, target: &str| {
            verify_request(&backend, &Received { method, target, headers: &headers, body: Body::Bytes(b"") }, &|_| false).map(|_| ())
        };
        assert_eq!(check("GET", "/v1/x"), Ok(()));
        assert_eq!(check("GET", "/v1/x\n"), Err(Code::Internal));
        assert_eq!(check("GET\n/v1/x", ""), Err(Code::Internal));
    }

    #[test]
    fn a_new_service_key_signs_what_its_public_key_verifies() {
        let mut random = Counter(0);
        let first = create_service_key(&mut random).unwrap();
        let second = create_service_key(&mut random).unwrap();
        assert_ne!(first.public, second.public);
        assert_ne!(first.secret.expose(), second.secret.expose());
        let imported = ServiceKey::from_bytes(first.secret.expose()).unwrap();
        assert_eq!(imported.public().unwrap(), first.public);
        assert!(ed25519::PublicKey::parse(&first.public).is_ok());
        let (account, nonce) = (b64u::encode(&[1; 32]), b64u::encode(&[2; 16]));
        let request = signed("GET", "/v1/bundle", &account, &nonce);
        let signature = imported.sign(&request).unwrap();
        assert!(ed25519::verify(&first.public, service_string(&request).unwrap().as_bytes(), &signature));
    }
}
