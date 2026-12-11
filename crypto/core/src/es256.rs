//! ES256 as the crypto objects spec's rule 15 has it: ECDSA on P-256 over the message hashed once with SHA-256, uncompressed keys with both
//! coordinates below p, and signatures with a low s, which verifiers refuse otherwise and never fix.

use p256::ecdsa::signature::hazmat::{PrehashVerifier as _, RandomizedPrehashSigner as _};
use p256::ecdsa::{Signature, SigningKey, VerifyingKey};

use crate::error::{Code, Result};
use crate::hash::sha256;
use crate::random::{Drawn, Random};
use crate::secret::Secret;

/// The length of a public key: `0x04`, then x and y.
pub const PUBLIC_LEN: usize = 65;
/// The length of a signature: r, then s.
pub const SIGNATURE_LEN: usize = 64;
/// The length of a private scalar.
pub const SCALAR_LEN: usize = 32;

/// P-256's field prime p, big-endian.
const FIELD_PRIME: [u8; 32] = [
    0xff, 0xff, 0xff, 0xff, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
    0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
];
/// P-256's group order n, big-endian.
const ORDER: [u8; 32] = [
    0xff, 0xff, 0xff, 0xff, 0x00, 0x00, 0x00, 0x00, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xbc, 0xe6, 0xfa, 0xad, 0xa7, 0x17, 0x9e, 0x84, 0xf3, 0xb9,
    0xca, 0xc2, 0xfc, 0x63, 0x25, 0x51,
];
/// (n - 1) / 2, the largest s rule 15 allows.
const HALF_ORDER: [u8; 32] = [
    0x7f, 0xff, 0xff, 0xff, 0x80, 0x00, 0x00, 0x00, 0x7f, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xde, 0x73, 0x7d, 0x56, 0xd3, 0x8b, 0xcf, 0x42, 0x79, 0xdc,
    0xe5, 0x61, 0x7e, 0x31, 0x92, 0xa8,
];

/// Whether `public` is a valid ES256 public key (rule 15): 65 bytes, `0x04`, x and y each below p, and a point on the curve. An uncompressed
/// encoding can't name the point at infinity, so no such key passes.
pub fn public_valid(public: &[u8]) -> bool {
    parse(public).is_some()
}

fn parse(public: &[u8]) -> Option<VerifyingKey> {
    let (prefix, coordinates) = public.split_first()?;
    let (x, y) = coordinates.split_at_checked(32)?;
    if public.len() != PUBLIC_LEN || *prefix != 0x04 || x >= FIELD_PRIME.as_slice() || y >= FIELD_PRIME.as_slice() {
        return None;
    }
    // The library refuses a coordinate at or above p and a point off the curve itself too; the checks above say so without relying on it.
    VerifyingKey::from_sec1_bytes(public).ok()
}

/// Whether `signature` is valid over `message` under `public` (rule 15): the key valid, 64 bytes, 1 <= r <= n - 1, 1 <= s <= (n - 1) / 2, and
/// ECDSA over SHA-256 of the message, hashed once. P-256's ECDSA in the library doesn't normalize s (its `NORMALIZE_S` is false) and takes a
/// high s as valid, so the bound on s is checked here, before the library sees the signature.
pub fn verify(public: &[u8], message: &[u8], signature: &[u8]) -> bool {
    let Some(key) = parse(public) else {
        return false;
    };
    let Some((r, s)) = signature.split_at_checked(32) else {
        return false;
    };
    let zero = [0u8; 32];
    if signature.len() != SIGNATURE_LEN || r == zero || s == zero || r >= ORDER.as_slice() || s > HALF_ORDER.as_slice() {
        return false;
    }
    let Ok(signature) = Signature::from_slice(signature) else {
        return false;
    };
    key.verify_prehash(&sha256(message), &signature).is_ok()
}

/// The point a valid public key (rule 15) names, for the arithmetic a device's sealed storage does with it.
pub(crate) fn affine(public: &[u8]) -> Option<p256::AffinePoint> {
    parse(public).map(|key| *key.as_affine())
}

/// The longest DER INTEGER a P-256 signature's r or s takes: 32 bytes, and a leading zero when the top bit is set.
const DER_INTEGER_MAX: usize = 33;

/// One DER INTEGER at the start of `der`, as a positive number of at most 32 bytes, minimally encoded, and what follows it.
fn der_integer(der: &[u8]) -> Option<([u8; 32], &[u8])> {
    let (&tag, rest) = der.split_first()?;
    let (&length, rest) = rest.split_first()?;
    let length = usize::from(length);
    if tag != 0x02 || length == 0 || length > DER_INTEGER_MAX {
        return None;
    }
    let (value, rest) = rest.split_at_checked(length)?;
    let (&first, tail) = value.split_first()?;
    // Positive, and minimal: a leading zero only where the next byte's top bit would otherwise read as a sign.
    if first & 0x80 != 0 || (first == 0 && tail.first().is_none_or(|next| next & 0x80 == 0)) {
        return None;
    }
    let digits = if first == 0 { tail } else { value };
    let mut out = [0u8; 32];
    let start = out.len().checked_sub(digits.len())?;
    out.get_mut(start..)?.copy_from_slice(digits);
    Some((out, rest))
}

/// The SEQUENCE of r and s that is all of `der`.
fn der_sequence(der: &[u8]) -> Option<([u8; 32], [u8; 32])> {
    let (&tag, rest) = der.split_first()?;
    let (&length, rest) = rest.split_first()?;
    // A P-256 signature's SEQUENCE is at most 70 bytes, so its length always takes the short form.
    if tag != 0x30 || length & 0x80 != 0 || usize::from(length) != rest.len() {
        return None;
    }
    let (r, rest) = der_integer(rest)?;
    let (s, rest) = der_integer(rest)?;
    rest.is_empty().then_some((r, s))
}

/// r and s from a DER signature (X9.62's `ECDSA-Sig-Value`: a SEQUENCE of the INTEGERs r and s), as a platform's hardware key gives one, with
/// s replaced by n - s when it is above (n - 1) / 2, as rule 15 asks of a device before the signature goes into an object.
///
/// # Errors
/// [`Code::BadSignature`] for bytes that aren't one such SEQUENCE in DER, or an r or s outside 1 to n - 1.
pub fn from_der(der: &[u8]) -> Result<[u8; SIGNATURE_LEN]> {
    let (r, s) = der_sequence(der).ok_or(Code::BadSignature)?;
    let mut raw = [0u8; SIGNATURE_LEN];
    raw.get_mut(..32).ok_or(Code::Internal)?.copy_from_slice(&r);
    raw.get_mut(32..).ok_or(Code::Internal)?.copy_from_slice(&s);
    low_s(&raw)
}

/// A 64-byte r and s with s replaced by n - s when it is above (n - 1) / 2 (rule 15).
///
/// # Errors
/// [`Code::BadSignature`] for anything but 64 bytes, or an r or s outside 1 to n - 1.
pub fn low_s(raw: &[u8]) -> Result<[u8; SIGNATURE_LEN]> {
    let signature = Signature::from_slice(raw).map_err(|_| Code::BadSignature)?;
    Ok(signature.normalize_s().to_bytes().into())
}

/// An ES256 private key: a scalar from 1 to n - 1, kept as a [`Secret`] (a dev device's software key, or a test's).
#[derive(Debug)]
pub struct PrivateKey(Secret<SCALAR_LEN>);

impl PrivateKey {
    /// The key whose scalar is `bytes`, big-endian.
    ///
    /// # Errors
    /// [`Code::InvalidKey`] if `bytes` isn't 32 bytes holding a scalar from 1 to n - 1.
    pub fn from_bytes(bytes: &[u8]) -> Result<Self> {
        let secret = Secret::copy_from(bytes).map_err(|_| Code::InvalidKey)?;
        let key = Self(secret);
        key.signing_key()?;
        Ok(key)
    }

    /// A new random key.
    ///
    /// # Errors
    /// [`Code::Internal`] if the random source fails.
    pub fn generate(random: &mut dyn Random) -> Result<Self> {
        loop {
            let mut secret = Secret::<SCALAR_LEN>::zeroed();
            random.fill(secret.expose_mut())?;
            let key = Self(secret);
            // A uniform 32-byte value is at or above n with probability about 2^-32; draw again rather than reduce.
            if key.signing_key().is_ok() {
                return Ok(key);
            }
        }
    }

    /// The scalar's bytes, for a dev device that keeps its keys in a file.
    pub fn expose(&self) -> &[u8] {
        self.0.expose()
    }

    fn signing_key(&self) -> Result<SigningKey> {
        // SigningKey zeroizes itself on drop, and is dropped at the end of each use.
        SigningKey::from_slice(self.0.expose()).map_err(|_| Code::InvalidKey)
    }

    /// The public key, uncompressed.
    ///
    /// # Errors
    /// [`Code::Internal`] if the encoding isn't 65 bytes, which it always is.
    pub fn public(&self) -> Result<[u8; PUBLIC_LEN]> {
        let point = self.signing_key()?.verifying_key().to_sec1_point(false);
        point.as_bytes().try_into().map_err(|_| Code::Internal)
    }

    /// A signature of `message` with a nonce hedged with fresh randomness (RFC 6979 with added entropy), then made low-s as rule 15 asks.
    ///
    /// # Errors
    /// [`Code::Internal`] if the random source or the library fails.
    pub fn sign(&self, message: &[u8], random: &mut dyn Random) -> Result<[u8; SIGNATURE_LEN]> {
        let mut hedge = Drawn::<SCALAR_LEN>::from(random)?;
        let signature: Signature = self.signing_key()?.sign_prehash_with_rng(&mut hedge, &sha256(message)).map_err(|_| Code::Internal)?;
        hedge.finish()?;
        Ok(signature.normalize_s().to_bytes().into())
    }

    /// ECDH with this key (a software vault key's, crypto objects spec, rule 244): the x-coordinate of its scalar times `point`, a valid
    /// uncompressed P-256 public key (rule 15), as a platform's vault key answers [`crate::vault::request`]'s point.
    ///
    /// # Errors
    /// [`Code::InvalidKey`] for a point that isn't a valid public key.
    #[expect(clippy::arithmetic_side_effects, reason = "P-256's group law is modular: a point times a scalar is a point, never an overflow")]
    pub fn agree(&self, point: &[u8]) -> Result<Secret<SCALAR_LEN>> {
        use p256::ProjectivePoint;
        use p256::elliptic_curve::point::AffineCoordinates as _;
        let peer = parse(point).ok_or(Code::InvalidKey)?;
        let signing = self.signing_key()?;
        let product = (ProjectivePoint::from(*peer.as_affine()) * *signing.as_nonzero_scalar().as_ref()).to_affine();
        Secret::copy_from(product.x().as_slice())
    }

    /// A signature with RFC 6979's deterministic nonce, then made low-s, so vectors can compare it byte for byte. Tests only (rule 17).
    ///
    /// # Errors
    /// [`Code::Internal`] if the library fails.
    #[cfg(any(test, feature = "test-inputs"))]
    pub fn sign_deterministic(&self, message: &[u8]) -> Result<[u8; SIGNATURE_LEN]> {
        use p256::ecdsa::signature::hazmat::PrehashSigner as _;
        let signature: Signature = self.signing_key()?.sign_prehash(&sha256(message)).map_err(|_| Code::Internal)?;
        Ok(signature.normalize_s().to_bytes().into())
    }
}
