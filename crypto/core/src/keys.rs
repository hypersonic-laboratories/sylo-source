//! The account's keys and how they derive (crypto objects spec, rules 18 to 30), and an activation's keys (rules 43 and 102).

use alloc::string::String;
use alloc::vec::Vec;

use crate::cbor::{self, Map, Value};
use crate::ed25519::{self, Seed};
use crate::error::{Code, Result};
use crate::hash::{self, HASH_LEN, Tag};
use crate::kem::{KEM_X25519, Recipient};
use crate::random::Random;
use crate::secret::Secret;

/// The length of the ARK, the data key, a scope secret and a recipient secret.
pub const SECRET_LEN: usize = 32;

/// The account root key (rule 18): 32 random bytes made on the person's first device, from which every account key derives.
#[derive(Debug)]
pub struct Ark(Secret<SECRET_LEN>);

impl Ark {
    /// A new ARK, for a device making an account.
    ///
    /// # Errors
    /// [`Code::Internal`] if the random source fails.
    pub fn generate(random: &mut dyn Random) -> Result<Self> {
        let mut ark = Secret::zeroed();
        random.fill(ark.expose_mut())?;
        Ok(Self(ark))
    }

    /// The ARK `secret` holds: one recovered from an ARK wrap, or a dev device's from its file.
    pub fn from_secret(secret: Secret<SECRET_LEN>) -> Self {
        Self(secret)
    }

    /// The ARK's bytes, for a dev device that keeps it in a file and for the ARK object an ARK wrap seals.
    pub fn expose(&self) -> &[u8] {
        self.0.expose()
    }

    /// The identity key (rule 21): the Ed25519 key whose seed is `HKDF(ARK, T("sylo/v1/identity-key"))`.
    ///
    /// # Errors
    /// [`Code::Internal`] only if HKDF or the encoder fails, which they don't.
    pub fn identity(&self) -> Result<Seed> {
        Ok(Seed::from_secret(hash::hkdf(self.0.expose(), &hash::tagged(Tag::IdentityKey, &[])?)?))
    }

    /// The data key (rule 22): `HKDF(ARK, T("sylo/v1/data-key"))`.
    ///
    /// # Errors
    /// As [`Ark::identity`].
    pub fn data_key(&self) -> Result<DataKey> {
        Ok(DataKey(hash::hkdf(self.0.expose(), &hash::tagged(Tag::DataKey, &[])?)?))
    }
}

/// The data key (rule 22), from which every scope secret derives.
#[derive(Debug)]
pub struct DataKey(Secret<SECRET_LEN>);

impl DataKey {
    /// The data key `secret` holds, for the vectors' derivation cases.
    pub fn from_secret(secret: Secret<SECRET_LEN>) -> Self {
        Self(secret)
    }

    /// The data key's bytes, for the vectors' derivation cases.
    pub fn expose(&self) -> &[u8] {
        self.0.expose()
    }

    /// The scope secret of a scope epoch (rule 27): `HKDF(DataKey, T("sylo/v1/scope-secret", scope, epoch))`.
    ///
    /// # Errors
    /// As [`Ark::identity`].
    pub fn scope_secret(&self, scope: &str, epoch: u32) -> Result<Secret<SECRET_LEN>> {
        hash::hkdf(self.0.expose(), &hash::tagged(Tag::ScopeSecret, &[Value::text(scope), Value::Int(i64::from(epoch))])?)
    }
}

/// The recovery recipient secret (rule 28): `HKDF(entropy, T("sylo/v1/recovery-key"))`, from the recovery entropy.
///
/// # Errors
/// [`Code::Internal`] if `entropy` isn't 32 bytes (rule 20).
pub fn recovery_secret(entropy: &[u8]) -> Result<Secret<SECRET_LEN>> {
    if entropy.len() != SECRET_LEN {
        return Err(Code::Internal);
    }
    hash::hkdf(entropy, &hash::tagged(Tag::RecoveryKey, &[])?)
}

/// The recovery signing key (rule 330): the Ed25519 key whose seed is `HKDF(entropy, T("sylo/v1/recovery-sign"))`, from the recovery entropy.
///
/// # Errors
/// [`Code::Internal`] if `entropy` isn't 32 bytes (rule 20).
pub fn recovery_signing(entropy: &[u8]) -> Result<Seed> {
    if entropy.len() != SECRET_LEN {
        return Err(Code::Internal);
    }
    Ok(Seed::from_secret(hash::hkdf(entropy, &hash::tagged(Tag::RecoverySign, &[])?)?))
}

/// One run of the person's Durable Object (rules 43 and 102): a random recipient secret, kept only in memory, and the signing key derived
/// from it. Dropping it wipes both.
#[derive(Debug)]
pub struct Activation {
    secret: Secret<SECRET_LEN>,
    recipient: Recipient,
    signing: Seed,
    key_object: Vec<u8>,
    id: [u8; HASH_LEN],
}

impl Activation {
    /// A new activation, when the Durable Object starts.
    ///
    /// # Errors
    /// [`Code::Internal`] if the random source fails.
    pub fn generate(random: &mut dyn Random) -> Result<Self> {
        let mut secret = Secret::zeroed();
        random.fill(secret.expose_mut())?;
        Self::from_secret(secret)
    }

    /// The activation whose recipient secret is `secret`, for the vectors and tests.
    ///
    /// # Errors
    /// As [`Activation::generate`], but for the random source.
    pub fn from_secret(secret: Secret<SECRET_LEN>) -> Result<Self> {
        let recipient = Recipient::derive(KEM_X25519.into(), secret.expose())?;
        let signing = Seed::from_secret(hash::hkdf(secret.expose(), &hash::tagged(Tag::ActivationSign, &[])?)?);
        let key_object = activation_key_object(recipient.public(), &signing.public()?)?;
        let id = hash::object_id(&key_object)?;
        Ok(Self { secret, recipient, signing, key_object, id })
    }

    /// The activation key object (rule 43) `welcome` and `rekey` carry, and every service request under an intent.
    pub fn key_object(&self) -> &[u8] {
        &self.key_object
    }

    /// The id of the activation key object, which names this activation in `aud` (rule 43).
    pub fn id(&self) -> &[u8; HASH_LEN] {
        &self.id
    }

    /// The recipient envelopes sealed to this activation are opened with.
    pub fn recipient(&self) -> &Recipient {
        &self.recipient
    }

    /// The recipient secret, which the envelope reader takes.
    pub fn secret(&self) -> &Secret<SECRET_LEN> {
        &self.secret
    }

    /// The activation's signing key, which signs nothing but activation requests (rule 102).
    pub fn signing(&self) -> &Seed {
        &self.signing
    }
}

/// The activation key object for a KEM public key and a signing public key: `{v: 1, type: "activation-key", kem: 32, pk, sign}` (rule 43).
///
/// # Errors
/// [`Code::Internal`] only on a builder bug.
pub fn activation_key_object(pk: &[u8], sign: &[u8; ed25519::KEY_LEN]) -> Result<Vec<u8>> {
    let map = Map::new()
        .with("v", Value::Int(1))?
        .with("type", Value::text("activation-key"))?
        .with("kem", Value::Int(KEM_X25519.into()))?
        .with("pk", Value::bytes(pk))?
        .with("sign", Value::bytes(sign))?;
    cbor::encode(&Value::Map(map))
}

/// A scope name with `routine:` before a routine id.
pub fn routine_scope(routine: &str) -> String {
    let mut scope = String::from(crate::check::ROUTINE_PREFIX);
    scope.push_str(routine);
    scope
}
