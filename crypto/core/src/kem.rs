//! Recipients and HPKE (crypto objects spec, rules 13, 16 and 28): DHKEM(X25519, HKDF-SHA256) with HKDF-SHA256 and ChaCha20-Poly1305, KEM id
//! 32, in base mode or, for an authenticated envelope, PSK mode. X-Wing (25722) is reserved, and every other KEM id is refused.

use alloc::vec::Vec;

use curve25519_dalek::montgomery::MontgomeryPoint;
use hpke::aead::{AeadTag, ChaCha20Poly1305};
use hpke::inout::InOutBuf;
use hpke::kdf::HkdfSha256;
use hpke::kem::X25519HkdfSha256;
use hpke::{Deserializable as _, Kem as _, OpModeR, OpModeS, PskBundle, Serializable as _};
use zeroize::Zeroizing;

use crate::error::{Code, Result};
use crate::hash::{self, KeyAlg, Tag, key_id};
use crate::random::Drawn;
use crate::secret::Secret;

/// The one KEM this version implements: DHKEM(X25519, HKDF-SHA256).
pub const KEM_X25519: u16 = 32;
/// X-Wing, reserved for a later minor version and refused as unknown in this one.
pub const KEM_XWING: u16 = 25722;
/// The length of a recipient secret and of an authentication key.
pub const SECRET_LEN: usize = 32;
/// The length of an X25519 public key and of its encapsulated key.
pub const PUBLIC_LEN: usize = 32;
/// HPKE's tag length for ChaCha20-Poly1305.
pub const TAG_LEN: usize = 16;

type Kem = X25519HkdfSha256;

/// Refuses a KEM id other than 32 (rule 13): `unknown_kem` for one from 1 to 65535 this version doesn't implement. Ids outside that range
/// are `invalid_object` where an object carries them, which its decoder says before this runs.
///
/// # Errors
/// [`Code::UnknownKem`] for any KEM but 32.
pub fn check_kem(kem: i64) -> Result<()> {
    if kem == i64::from(KEM_X25519) { Ok(()) } else { Err(Code::UnknownKem) }
}

/// Whether `public` is a public key of KEM 32 that a writer can seal to (rule 16): 32 bytes that are no point of small order, which
/// would give the all-zero shared secret sealing refuses. A clamped scalar is a multiple of the cofactor, so one multiplication tells.
pub fn public_valid(public: &[u8]) -> bool {
    let Ok(point) = <[u8; PUBLIC_LEN]>::try_from(public) else {
        return false;
    };
    MontgomeryPoint(point).mul_clamped([1; SECRET_LEN]).to_bytes() != [0; PUBLIC_LEN]
}

/// A recipient (rule 28): the KEM key pair `DeriveKeyPair(rs)` of a 32-byte recipient secret, its key id, and its authentication key
/// `HKDF(rs, T("sylo/v1/auth-key"))`.
pub struct Recipient {
    private: <Kem as hpke::Kem>::PrivateKey,
    public: [u8; PUBLIC_LEN],
    kid: [u8; hash::HASH_LEN],
    auth: Secret<SECRET_LEN>,
}

impl Recipient {
    /// The recipient of `secret` under `kem`.
    ///
    /// # Errors
    /// [`Code::UnknownKem`] for a KEM this version doesn't implement; [`Code::Internal`] if `secret` isn't 32 bytes.
    pub fn derive(kem: i64, secret: &[u8]) -> Result<Self> {
        check_kem(kem)?;
        if secret.len() != SECRET_LEN {
            return Err(Code::Internal);
        }
        let (private, public) = Kem::derive_keypair(secret);
        let public: [u8; PUBLIC_LEN] = public.to_bytes().into();
        let kid = key_id(KeyAlg::Kem(KEM_X25519), &public)?;
        let auth = hash::hkdf(secret, &hash::tagged(Tag::AuthKey, &[])?)?;
        Ok(Self { private, public, kid, auth })
    }

    /// The public key.
    pub fn public(&self) -> &[u8; PUBLIC_LEN] {
        &self.public
    }

    /// The key id envelopes sealed to this recipient name (rule 12).
    pub fn kid(&self) -> &[u8; hash::HASH_LEN] {
        &self.kid
    }

    /// The authentication key, the PSK of an authenticated envelope (rule 36).
    pub fn auth_key(&self) -> &Secret<SECRET_LEN> {
        &self.auth
    }
}

impl core::fmt::Debug for Recipient {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.debug_struct("Recipient").field("kid", &self.kid).finish_non_exhaustive()
    }
}

/// HPKE's PSK for an authenticated wrap: the recipient's authentication key, and its key id as the PSK id (rule 36).
#[derive(Debug, Clone, Copy)]
pub(crate) struct Psk<'a> {
    pub(crate) key: &'a [u8],
    pub(crate) id: &'a [u8],
}

/// RFC 9180's single-shot seal of `plaintext` to `public`, with `info` and an empty `aad`, in base mode or in PSK mode with `psk`. The
/// ephemeral key pair is `DeriveKeyPair` of the 32 bytes `ephemeral` holds (`ikm_e`). Gives `enc` and the ciphertext with its tag.
///
/// # Errors
/// [`Code::InvalidKey`] for a public key that isn't 32 bytes or that gives an all-zero shared secret (rule 16).
pub(crate) fn seal(public: &[u8], info: &[u8], plaintext: &[u8], psk: Option<Psk<'_>>, mut ephemeral: Drawn<32>) -> Result<([u8; 32], Vec<u8>)> {
    let public = <Kem as hpke::Kem>::PublicKey::from_bytes(public).map_err(|_| Code::InvalidKey)?;
    let bundle;
    let mode = match psk {
        Some(psk) => {
            bundle = PskBundle::new(psk.key, psk.id).map_err(|_| Code::Internal)?;
            OpModeS::Psk(bundle)
        }
        None => OpModeS::Base,
    };
    let mut buffer = Zeroizing::new(plaintext.to_vec());
    let sealed = hpke::single_shot_seal_inout_detached_with_rng::<ChaCha20Poly1305, HkdfSha256, Kem>(
        &mode,
        &public,
        info,
        InOutBuf::from(buffer.as_mut_slice()),
        &[],
        &mut ephemeral,
    );
    // The only failure HPKE's sealing can meet here is the all-zero shared secret: everything else has the lengths it needs.
    let (enc, tag) = sealed.map_err(|_| Code::InvalidKey)?;
    ephemeral.finish()?;
    let mut ciphertext = buffer.to_vec();
    ciphertext.extend_from_slice(&tag.to_bytes());
    Ok((enc.to_bytes().into(), ciphertext))
}

/// RFC 9180's single-shot open of `ciphertext` (with its tag) from `enc`, by `recipient`, with `info` and an empty `aad`, in the mode `psk`
/// names.
///
/// # Errors
/// [`Code::OpenFailed`] if the encapsulated key gives an all-zero shared secret or the ciphertext doesn't open.
pub(crate) fn open(recipient: &Recipient, enc: &[u8], info: &[u8], ciphertext: &[u8], psk: Option<Psk<'_>>) -> Result<Zeroizing<Vec<u8>>> {
    let encapped = <Kem as hpke::Kem>::EncappedKey::from_bytes(enc).map_err(|_| Code::OpenFailed)?;
    let split = ciphertext.len().checked_sub(TAG_LEN).ok_or(Code::OpenFailed)?;
    let (body, tag) = ciphertext.split_at_checked(split).ok_or(Code::OpenFailed)?;
    let tag = AeadTag::<ChaCha20Poly1305>::from_bytes(tag).map_err(|_| Code::OpenFailed)?;
    let bundle;
    let mode = match psk {
        Some(psk) => {
            bundle = PskBundle::new(psk.key, psk.id).map_err(|_| Code::Internal)?;
            OpModeR::Psk(bundle)
        }
        None => OpModeR::Base,
    };
    let mut buffer = Zeroizing::new(body.to_vec());
    hpke::single_shot_open_inout_detached::<ChaCha20Poly1305, HkdfSha256, Kem>(
        &mode,
        &recipient.private,
        &encapped,
        info,
        InOutBuf::from(buffer.as_mut_slice()),
        &[],
        &tag,
    )
    .map_err(|_| Code::OpenFailed)?;
    Ok(buffer)
}
