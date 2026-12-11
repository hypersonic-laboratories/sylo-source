//! Ed25519 as the crypto objects spec's rule 14 has it: keys and signatures checked on every edge where libraries differ, the cofactorless
//! equation, and keys from a 32-byte seed held as a [`Secret`].

use ed25519_dalek::{Signature, Signer as _, SigningKey, VerifyingKey};

use crate::error::{Code, Result};
use crate::secret::Secret;

/// The length of a public key and of a seed.
pub const KEY_LEN: usize = 32;
/// The length of a signature.
pub const SIGNATURE_LEN: usize = 64;

/// A public key that passed rule 14: it decodes (so its y is below p), encoding the point again gives the same bytes (so no negative zero),
/// and the point isn't of small order. Such a key may still have a small-order component; the cofactorless equation holds for it only with
/// `k` reduced mod L, which is how the library computes it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PublicKey(VerifyingKey);

impl PublicKey {
    /// Checks `bytes` as rule 14 says.
    ///
    /// # Errors
    /// [`Code::InvalidKey`] if the bytes aren't a valid key.
    pub fn parse(bytes: &[u8]) -> Result<Self> {
        let array: &[u8; KEY_LEN] = bytes.try_into().map_err(|_| Code::InvalidKey)?;
        let key = VerifyingKey::from_bytes(array).map_err(|_| Code::InvalidKey)?;
        // from_bytes reduces a y at or above p and drops the sign of x = 0; encoding the point again shows either.
        if key.to_edwards().compress().to_bytes() != *array || key.is_weak() {
            return Err(Code::InvalidKey);
        }
        Ok(Self(key))
    }

    /// The key's 32 bytes.
    pub fn to_bytes(self) -> [u8; KEY_LEN] {
        self.0.to_bytes()
    }

    /// Whether `signature` is valid over `message` under this key (rule 14): 64 bytes, S below L, R of no small order whose encoding is
    /// canonical, and `[S]B = R + [k]A`. `verify_strict` checks S, R's order and the key's, and compares the R it computes, encoded
    /// canonically, with R's bytes, which refuses a non-canonical R.
    pub fn verify(&self, message: &[u8], signature: &[u8]) -> bool {
        let Ok(bytes) = <&[u8; SIGNATURE_LEN]>::try_from(signature) else {
            return false;
        };
        self.0.verify_strict(message, &Signature::from_bytes(bytes)).is_ok()
    }
}

/// Whether `signature` over `message` is valid under the key `public`, which must itself be valid. For callers whose rule gives no separate
/// code for a bad key at this step.
pub fn verify(public: &[u8], message: &[u8], signature: &[u8]) -> bool {
    PublicKey::parse(public).is_ok_and(|key| key.verify(message, signature))
}

/// An Ed25519 private key: its 32-byte seed (RFC 8032's private key), kept as a [`Secret`] and expanded only to sign.
#[derive(Debug)]
pub struct Seed(Secret<KEY_LEN>);

impl Seed {
    /// The seed `secret` holds.
    pub fn from_secret(secret: Secret<KEY_LEN>) -> Self {
        Self(secret)
    }

    /// A seed copied from `bytes`.
    ///
    /// # Errors
    /// [`Code::Internal`] if `bytes` isn't 32 bytes.
    pub fn from_bytes(bytes: &[u8]) -> Result<Self> {
        Ok(Self(Secret::copy_from(bytes)?))
    }

    fn signing_key(&self) -> Result<SigningKey> {
        let seed: &[u8; KEY_LEN] = self.0.expose().try_into().map_err(|_| Code::Internal)?;
        // SigningKey zeroizes itself on drop, and is dropped at the end of each use.
        Ok(SigningKey::from_bytes(seed))
    }

    /// The public key of this seed.
    ///
    /// # Errors
    /// [`Code::Internal`] only if the seed's storage isn't 32 bytes, which [`Secret`] rules out.
    pub fn public(&self) -> Result<[u8; KEY_LEN]> {
        Ok(self.signing_key()?.verifying_key().to_bytes())
    }

    /// The signature of `message`. Ed25519's nonce is deterministic, so this needs no randomness.
    ///
    /// # Errors
    /// As [`Seed::public`].
    pub fn sign(&self, message: &[u8]) -> Result<[u8; SIGNATURE_LEN]> {
        Ok(self.signing_key()?.sign(message).to_bytes())
    }
}
