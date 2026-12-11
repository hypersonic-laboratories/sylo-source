//! The debug trace seal (crypto objects spec, rules 144 to 147). For an account a deployment lists, that account's Sylo's Durable Object seals a
//! trace of each turn to the trace key's public half, with no secret of its own; only the holder of the trace key, which lives offline, opens it.
//! The person's keys take no part.

use alloc::vec::Vec;

use zeroize::Zeroizing;

use crate::cbor::{Map, Value};
use crate::envelope::{self, Authentication, Header};
use crate::error::{Code, Result};
use crate::hash::{HASH_LEN, KeyAlg, key_id};
use crate::kem::{KEM_X25519, PUBLIC_LEN, Recipient, SECRET_LEN};
use crate::random::Random;
use crate::secret::Secret;

/// The most plaintext one trace holds: 1 MiB (rule 146).
pub const MOST_PLAINTEXT: usize = 1_048_576;

/// The longest account or trace id (rule 145).
const MOST_ID: usize = 128;

/// The tag a trace key file starts with: what it is, and its version.
const FILE_TAG: &[u8; 4] = b"STK1";

/// The length of a trace key file: the tag and the secret.
pub const FILE_LEN: usize = FILE_TAG.len() + SECRET_LEN;

/// Whether `text` is 1 to 128 characters from `A` to `Z`, `a` to `z`, `0` to `9`, `-` and `_` (rule 145).
fn is_trace_id(text: &str) -> bool {
    (1..=MOST_ID).contains(&text.len()) && text.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
}

/// A trace's context (rule 145): `{"use": "debug-trace", "account": <the account's id>, "id": <the trace's id>}`.
///
/// # Errors
/// [`Code::InvalidObject`] for an account or id that isn't 1 to 128 characters of letters, digits, `-` and `_`.
pub fn context(account: &str, id: &str) -> Result<Map> {
    if !is_trace_id(account) || !is_trace_id(id) {
        return Err(Code::InvalidObject);
    }
    Map::new().with("use", Value::text("debug-trace"))?.with("account", Value::text(account))?.with("id", Value::text(id))
}

/// Seals one trace to the team's public key `public` (rule 146): `plaintext` in base mode, so unauthenticated, with the trace's context. It
/// needs no secret, so any instance can seal.
///
/// # Errors
/// In this order: [`Code::InvalidObject`] for an account or id rule 145 refuses; [`Code::TooLarge`] for a plaintext over 1 MiB;
/// [`Code::InvalidKey`] for a public key that isn't a valid X25519 key or that can't be sealed to; [`Code::Internal`] if `random` fails.
pub fn seal(public: &[u8], account: &str, id: &str, plaintext: &[u8], random: &mut dyn Random) -> Result<Vec<u8>> {
    let ctx = context(account, id)?;
    if plaintext.len() > MOST_PLAINTEXT {
        return Err(Code::TooLarge);
    }
    envelope::seal(KEM_X25519.into(), public, &ctx, plaintext, None, random)
}

/// The team's trace key (rule 144): an X25519 recipient whose secret lives here alone, on the team's machines, and is wiped when this drops.
pub struct TraceKey {
    secret: Secret<SECRET_LEN>,
    recipient: Recipient,
}

impl core::fmt::Debug for TraceKey {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.debug_struct("TraceKey").field("kid", self.recipient.kid()).finish_non_exhaustive()
    }
}

impl TraceKey {
    /// A new trace key, its secret from `random` (rule 17).
    ///
    /// # Errors
    /// [`Code::Internal`] if `random` fails.
    pub fn generate(random: &mut dyn Random) -> Result<Self> {
        let mut secret = Secret::<SECRET_LEN>::zeroed();
        random.fill(secret.expose_mut())?;
        Self::of(secret)
    }

    /// The trace key a file holds: the four bytes `STK1` and the 32-byte secret.
    ///
    /// # Errors
    /// [`Code::Malformed`] for anything else.
    pub fn from_file(file: &[u8]) -> Result<Self> {
        let (tag, secret) = file.split_at_checked(FILE_TAG.len()).ok_or(Code::Malformed)?;
        if tag != FILE_TAG.as_slice() || secret.len() != SECRET_LEN {
            return Err(Code::Malformed);
        }
        Self::of(Secret::copy_from(secret)?)
    }

    fn of(secret: Secret<SECRET_LEN>) -> Result<Self> {
        let recipient = Recipient::derive(KEM_X25519.into(), secret.expose())?;
        Ok(Self { secret, recipient })
    }

    /// The key as a file for the team to keep, which [`TraceKey::from_file`] reads. It holds the secret, so it is wiped when dropped.
    pub fn to_file(&self) -> Zeroizing<Vec<u8>> {
        let mut file = Zeroizing::new(Vec::with_capacity(FILE_LEN));
        file.extend_from_slice(FILE_TAG);
        file.extend_from_slice(self.secret.expose());
        file
    }

    /// The public key a Sylo seals to.
    pub fn public(&self) -> &[u8; PUBLIC_LEN] {
        self.recipient.public()
    }

    /// The key id a trace sealed to it names in `kid` (rule 12).
    ///
    /// # Errors
    /// [`Code::Internal`] only on a builder bug.
    pub fn kid(&self) -> Result<[u8; HASH_LEN]> {
        key_id(KeyAlg::Kem(KEM_X25519), self.public())
    }

    /// Opens a trace (rule 147): the envelope as rule 41 opens one for KEM 32 and the trace's context, with no authentication. Refuses, in
    /// this order: an account or id rule 145 refuses, `invalid_object`; an envelope rule 41 refuses as a whole, `malformed` and its kin;
    /// an authenticated one, `auth_mismatch`; one sealed to another key, `wrong_recipient`; one sealed for another account or id,
    /// `wrong_context`; one that doesn't open, `open_failed`.
    ///
    /// # Errors
    /// As above.
    pub fn open(&self, account: &str, id: &str, envelope: &[u8]) -> Result<Zeroizing<Vec<u8>>> {
        let ctx = context(account, id)?;
        // Nobody holds the team key's authentication key, so an authenticated envelope is not a trace.
        if Header::decode(envelope)?.auth {
            return Err(Code::AuthMismatch);
        }
        Ok(envelope::open_with(&self.recipient, KEM_X25519.into(), &ctx, Authentication::Optional, envelope)?.plaintext)
    }
}
