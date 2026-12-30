//! A web device's secrets at rest (crypto objects spec, rule 252): what its key page keeps in its own origin's storage, sealed under a key
//! derived from the passkey's PRF output, so a copy of the browser profile opens nothing without the person's passkey.
//!
//! The PRF is evaluated over `H(T("sylo/v1/web-prf", purpose))` ([`prf_salt`]); its 32-byte output is HKDF-SHA-256's input key, with an empty
//! salt and `T("sylo/v1/web-at-rest", purpose, id)` as its `info` (an empty salt and none are the same key, RFC 5869 section 2.2). Each seal is
//! ChaCha20-Poly1305 under that key with a random 12-byte nonce and, as associated data, `id` followed by the UTF-8 of `purpose`. The spec
//! leaves the stored layout to the key page, the only reader: here it is the nonce, then the ciphertext and its tag.
//!
//! Two domains of associated data keep the generic seals apart from the device's own: [`RestKey::seal`] and [`RestKey::open`], which the key
//! page calls for what it holds itself (the credential id, the session), use `id || purpose`; `RestKey::seal_device` and
//! `RestKey::open_device`, which only `WebDevice::seal_rest` and `open_rest` call, use `id || purpose || "device"`. So the generic `open`
//! refuses the recipient and the scope secrets a `WebDevice` sealed: no op of the wasm package returns them to script. A talk secret (from
//! change `web-talk`, rule 390) is sealed in the device's domain under the purpose `talk`, with its record's `rotations` and `n` after that, each
//! as four big-endian bytes, so a seal never opens as another number's, another purpose's or a generic one.

use alloc::vec::Vec;

use chacha20poly1305::aead::{AeadInOut as _, KeyInit as _};
use chacha20poly1305::{ChaCha20Poly1305, Nonce, Tag as AeadTag};
use zeroize::Zeroizing;

use crate::cbor::Value;
use crate::error::{Code, Result};
use crate::hash::{self, HASH_LEN, Tag};
use crate::random::Random;
use crate::secret::Secret;

/// The length of a device's id (rule 57).
pub const ID_LEN: usize = 16;
/// The length of the PRF output the seal key is derived from (rule 252).
pub const PRF_LEN: usize = 32;
/// The length of a seal's nonce.
pub const NONCE_LEN: usize = 12;
/// The length of ChaCha20-Poly1305's tag.
pub const TAG_LEN: usize = 16;
/// The most one seal holds: the recipient secret, the credential id and the scope secrets of every epoch a head may list fit well within it.
pub const MOST_PLAINTEXT: usize = 65_536;

/// The suffix of the associated data of a device's own seals (the recipient and the scope secrets), which the generic seal and open never use.
const DEVICE_DOMAIN: &[u8] = b"device";

/// Whose seal it is: the key page's own (`Generic`), or a `WebDevice`'s (`Device`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Domain {
    Generic,
    Device,
}

/// What a seal is for, which picks the PRF salt and the key (rule 252): `unlock` for everything but the `vault` scope's secrets.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Purpose {
    /// The recipient secret, the passkey's credential id and every scope's secrets but `vault`'s.
    Unlock,
    /// The `vault` scope's secrets, which a later version seals (rule 253 keeps them from a web device in this one).
    Vault,
    /// The Locked folder's secret (`ls`), which a web device keeps sealed at rest so unlocking the device does not open Locked: its own salt, so its PRF
    /// output is never the `unlock` output (crypto objects spec, rule 252 and the Locked folder's).
    Locked,
    /// The talk secrets a browser the person gave their chats holds (crypto objects spec, change `web-talk`, rule 390): derived from the same PRF
    /// output as `unlock` and `vault`, over the `unlock` salt.
    Talk,
}

impl Purpose {
    /// The purpose's text, as the tags carry it.
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Unlock => "unlock",
            Self::Vault => "vault",
            Self::Locked => "locked",
            Self::Talk => "talk",
        }
    }

    /// The purpose a text names.
    ///
    /// # Errors
    /// [`Code::Malformed`] for any text but `unlock`, `vault`, `locked` and `talk`.
    pub fn parse(text: &str) -> Result<Self> {
        match text {
            "unlock" => Ok(Self::Unlock),
            "vault" => Ok(Self::Vault),
            "locked" => Ok(Self::Locked),
            "talk" => Ok(Self::Talk),
            _ => Err(Code::Malformed),
        }
    }
}

/// The salt the passkey's PRF is evaluated over for `purpose`: `H(T("sylo/v1/web-prf", purpose))`. It holds no secret; the key page passes it
/// to the `prf` extension of `WebAuthn` at registration and at every unlock.
///
/// # Errors
/// [`Code::Internal`] only on a builder bug.
pub fn prf_salt(purpose: Purpose) -> Result<[u8; HASH_LEN]> {
    Ok(hash::sha256(&hash::tagged(Tag::WebPrf, &[Value::text(purpose.as_str())])?))
}

/// The key a web device's secrets of `purpose` are sealed under, from the PRF output `prf`: HKDF-SHA-256 with `info`
/// `T("sylo/v1/web-at-rest", purpose, id)`. Wiped when dropped; the key page keeps it, and so the PRF output, only while it is unlocked.
pub struct RestKey {
    key: Secret<32>,
    id: [u8; ID_LEN],
    purpose: Purpose,
}

impl core::fmt::Debug for RestKey {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.debug_struct("RestKey").field("id", &self.id).field("purpose", &self.purpose).finish_non_exhaustive()
    }
}

impl RestKey {
    /// The key for the device `id` and `purpose` from the PRF output `prf`.
    ///
    /// # Errors
    /// [`Code::InvalidKey`] for a PRF output that isn't 32 bytes; [`Code::Malformed`] for an id that isn't 16.
    pub fn derive(prf: &[u8], id: &[u8], purpose: Purpose) -> Result<Self> {
        if prf.len() != PRF_LEN {
            return Err(Code::InvalidKey);
        }
        let id: [u8; ID_LEN] = id.try_into().map_err(|_| Code::Malformed)?;
        let info = hash::tagged(Tag::WebAtRest, &[Value::text(purpose.as_str()), Value::bytes(&id)])?;
        Ok(Self { key: hash::hkdf(prf, &info)?, id, purpose })
    }

    /// The device this key seals for.
    pub const fn id(&self) -> &[u8; ID_LEN] {
        &self.id
    }

    /// What this key seals.
    pub const fn purpose(&self) -> Purpose {
        self.purpose
    }

    /// The associated data of a generic seal: the id, then the purpose's UTF-8; of a device's own seal, those and [`DEVICE_DOMAIN`], then
    /// `bound`, what a seal of the device's is bound to beside (a talk secret's number, rule 390; nothing for the others).
    fn aad(&self, domain: Domain, bound: &[u8]) -> Vec<u8> {
        let length = ID_LEN.saturating_add(self.purpose.as_str().len()).saturating_add(DEVICE_DOMAIN.len()).saturating_add(bound.len());
        let mut aad = Vec::with_capacity(length);
        aad.extend_from_slice(&self.id);
        aad.extend_from_slice(self.purpose.as_str().as_bytes());
        if domain == Domain::Device {
            aad.extend_from_slice(DEVICE_DOMAIN);
            aad.extend_from_slice(bound);
        }
        aad
    }

    fn cipher(&self) -> Result<ChaCha20Poly1305> {
        ChaCha20Poly1305::new_from_slice(self.key.expose()).map_err(|_| Code::Internal)
    }

    /// `plaintext` sealed with a nonce from `random`: the nonce, the ciphertext and the tag.
    ///
    /// # Errors
    /// [`Code::TooLarge`] for a plaintext over 64 KiB; [`Code::Internal`] if `random` fails.
    pub fn seal(&self, plaintext: &[u8], random: &mut dyn Random) -> Result<Vec<u8>> {
        let mut nonce = [0u8; NONCE_LEN];
        random.fill(&mut nonce)?;
        self.seal_with_nonce(plaintext, nonce)
    }

    /// As [`RestKey::seal`] with a given nonce: for known-answer tests, never for a real seal, whose nonce must be random.
    ///
    /// # Errors
    /// As [`RestKey::seal`].
    pub fn seal_with_nonce(&self, plaintext: &[u8], nonce: [u8; NONCE_LEN]) -> Result<Vec<u8>> {
        self.seal_in(Domain::Generic, &[], plaintext, nonce)
    }

    /// As [`RestKey::seal`] in the device's domain, which [`RestKey::open`] refuses: what a `WebDevice` seals of its own secrets.
    ///
    /// # Errors
    /// As [`RestKey::seal`].
    pub(crate) fn seal_device(&self, plaintext: &[u8], random: &mut dyn Random) -> Result<Vec<u8>> {
        self.seal_device_bound(plaintext, &[], random)
    }

    /// As `RestKey::seal_device`, with `bound` after the device's associated data: what only `RestKey::open_device_bound` with the same
    /// `bound` opens.
    ///
    /// # Errors
    /// As [`RestKey::seal`].
    pub(crate) fn seal_device_bound(&self, plaintext: &[u8], bound: &[u8], random: &mut dyn Random) -> Result<Vec<u8>> {
        let mut nonce = [0u8; NONCE_LEN];
        random.fill(&mut nonce)?;
        self.seal_in(Domain::Device, bound, plaintext, nonce)
    }

    fn seal_in(&self, domain: Domain, bound: &[u8], plaintext: &[u8], nonce: [u8; NONCE_LEN]) -> Result<Vec<u8>> {
        if plaintext.len() > MOST_PLAINTEXT {
            return Err(Code::TooLarge);
        }
        let mut sealed = Zeroizing::new(plaintext.to_vec());
        let tag =
            self.cipher()?.encrypt_inout_detached(&Nonce::from(nonce), &self.aad(domain, bound), sealed.as_mut_slice().into()).map_err(|_| Code::Internal)?;
        let mut out = Vec::with_capacity(NONCE_LEN.saturating_add(sealed.len()).saturating_add(TAG_LEN));
        out.extend_from_slice(&nonce);
        out.extend_from_slice(&sealed);
        out.extend_from_slice(&tag);
        Ok(out)
    }

    /// Opens what [`RestKey::seal`] sealed under the same PRF output, id and purpose.
    ///
    /// # Errors
    /// [`Code::Malformed`] for fewer bytes than a nonce and a tag, or more than the largest seal; [`Code::OpenFailed`] for a seal that doesn't
    /// open: another PRF output, device or purpose, or bytes changed.
    pub fn open(&self, sealed: &[u8]) -> Result<Zeroizing<Vec<u8>>> {
        self.open_in(Domain::Generic, &[], sealed)
    }

    /// As [`RestKey::open`] for what `RestKey::seal_device` sealed, and nothing else.
    ///
    /// # Errors
    /// As [`RestKey::open`].
    pub(crate) fn open_device(&self, sealed: &[u8]) -> Result<Zeroizing<Vec<u8>>> {
        self.open_in(Domain::Device, &[], sealed)
    }

    /// As `RestKey::open_device` for what `RestKey::seal_device_bound` sealed with the same `bound`, and nothing else.
    ///
    /// # Errors
    /// As [`RestKey::open`].
    pub(crate) fn open_device_bound(&self, sealed: &[u8], bound: &[u8]) -> Result<Zeroizing<Vec<u8>>> {
        self.open_in(Domain::Device, bound, sealed)
    }

    fn open_in(&self, domain: Domain, bound: &[u8], sealed: &[u8]) -> Result<Zeroizing<Vec<u8>>> {
        let most = MOST_PLAINTEXT.saturating_add(NONCE_LEN).saturating_add(TAG_LEN);
        if sealed.len() < NONCE_LEN.saturating_add(TAG_LEN) || sealed.len() > most {
            return Err(Code::Malformed);
        }
        let (nonce, rest) = sealed.split_at(NONCE_LEN);
        let (body, tag) = rest.split_at(rest.len().saturating_sub(TAG_LEN));
        let nonce: [u8; NONCE_LEN] = nonce.try_into().map_err(|_| Code::Internal)?;
        let tag = AeadTag::try_from(tag).map_err(|_| Code::OpenFailed)?;
        let mut plaintext = Zeroizing::new(body.to_vec());
        self.cipher()?
            .decrypt_inout_detached(&Nonce::from(nonce), &self.aad(domain, bound), plaintext.as_mut_slice().into(), &tag)
            .map_err(|_| Code::OpenFailed)?;
        Ok(plaintext)
    }
}
