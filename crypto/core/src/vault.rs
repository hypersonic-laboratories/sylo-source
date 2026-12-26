//! A device's own sealed storage: what it keeps between launches (the account's ARK, its id and its platform keys' public halves), sealed to
//! a P-256 key the phone holds in hardware, so the bytes at rest open only on that phone, and the ARK reaches the core without passing
//! through the app's JavaScript in the clear.
//!
//! Sealing is ECDH on P-256 with a fresh key `e`: `Z = x(e·Q)` for the vault key `Q`, the key-encryption key `HKDF(Z, T("sylo/v1/device-vault",
//! E, Q))` with `E = e·G`, and ChaCha20-Poly1305 under it with a zero nonce, as each key seals once. Opening asks the hardware for `x(h·P)`
//! with `P = r·E` for a random `r` the core keeps: `h·r·E = r·Z`, so the core lifts that x to a point and multiplies by `1/r`, which gives
//! `±Z` and so `Z`'s x. What the platform and the JavaScript between see is `P` and `x(r·Z)`, from which nothing of `Z` follows without `r`.
//! The hardware multiplies whatever point it is given, so this keeps the ARK from passing through JavaScript; it doesn't keep code running
//! there from asking the hardware for `x(h·E)` itself.

use alloc::vec::Vec;

use chacha20poly1305::aead::{AeadInOut as _, KeyInit as _};
use chacha20poly1305::{ChaCha20Poly1305, Nonce, Tag as AeadTag};
use p256::elliptic_curve::point::{AffineCoordinates as _, DecompressPoint as _};
use p256::elliptic_curve::sec1::ToSec1Point as _;
use p256::elliptic_curve::subtle::Choice;
use p256::elliptic_curve::{Field as _, PrimeField as _};
use p256::{AffinePoint, FieldBytes, ProjectivePoint, Scalar};
use zeroize::Zeroizing;

use crate::alert_keys;
use crate::cbor::{self, Map, Value};
use crate::error::{Code, Result};
use crate::es256::{self, PUBLIC_LEN};
use crate::hash::{self, Tag};
use crate::random::Random;
use crate::secret::Secret;

/// What one kind of sealed storage is told apart by: the tag its key-encryption key is derived under and the `type` it is written with, so
/// bytes sealed as one kind never open as another, even to the same key. `limit` is the most bytes it has, sealed.
#[derive(Debug, Clone, Copy)]
pub(crate) struct Sealing {
    tag: Tag,
    kind: &'static str,
    limit: usize,
}

/// A device's vault: what it keeps between launches, sealed to its vault key.
const VAULT: Sealing = Sealing { tag: Tag::DeviceVault, kind: "device-vault", limit: VAULT_LIMIT };
/// A phone's notice keys (`crate::notice_keys`), sealed to the key its notification extension holds.
pub(crate) const NOTICE: Sealing = Sealing { tag: Tag::NoticeKeys, kind: "notice-vault", limit: VAULT_LIMIT };
/// What a phone's notification code opens a chat's alerts with (`crate::alert_keys`), sealed to the key it holds.
pub(crate) const ALERT: Sealing = Sealing { tag: Tag::AlertKeys, kind: "alert-vault", limit: alert_keys::LIMIT + 1024 };
/// The largest sealed vault: an ARK, an id and up to eight keys' public halves, with room to spare.
const VAULT_LIMIT: usize = 4096;
/// The length of an x-coordinate, the platform's ECDH answer.
pub const SHARED_LEN: usize = 32;

/// What opening a vault needs between asking the platform and its answer: the random `r` the request point was blinded with.
#[derive(Debug)]
pub struct Blind {
    r: Secret<32>,
}

/// A random non-zero scalar.
fn random_scalar(random: &mut dyn Random) -> Result<(Scalar, Secret<32>)> {
    loop {
        let mut bytes = Secret::<32>::zeroed();
        random.fill(bytes.expose_mut())?;
        // A uniform 32-byte value is at or above n with probability about 2^-32; draw again rather than reduce.
        if let Some(scalar) = scalar_of(&bytes) {
            return Ok((scalar, bytes));
        }
    }
}

fn scalar_of(bytes: &Secret<32>) -> Option<Scalar> {
    let repr = FieldBytes::try_from(bytes.expose()).ok()?;
    Option::<Scalar>::from(Scalar::from_repr(repr)).filter(|scalar| !bool::from(scalar.is_zero()))
}

/// `point·scalar` on P-256, in affine form.
#[expect(clippy::arithmetic_side_effects, reason = "P-256's group law is modular: a point times a scalar is a point, never an overflow")]
fn times(point: impl Into<ProjectivePoint>, scalar: &Scalar) -> AffinePoint {
    (point.into() * scalar).to_affine()
}

fn encoded(point: &AffinePoint) -> Result<[u8; PUBLIC_LEN]> {
    point.to_sec1_point(false).as_bytes().try_into().map_err(|_| Code::Internal)
}

fn key_encryption_key(sealing: Sealing, shared: &[u8], epk: &[u8], vault_pk: &[u8]) -> Result<Secret<32>> {
    hash::hkdf(shared, &hash::tagged(sealing.tag, &[Value::bytes(epk), Value::bytes(vault_pk)])?)
}

fn cipher(key: &Secret<32>) -> Result<ChaCha20Poly1305> {
    ChaCha20Poly1305::new_from_slice(key.expose()).map_err(|_| Code::Internal)
}

/// Seals `plaintext` to the vault key `vault_pk`, a P-256 public key the platform holds the private half of in hardware.
///
/// # Errors
/// [`Code::InvalidKey`] for a vault key that isn't a valid P-256 public key (rule 15's check); [`Code::Internal`] if `random` fails.
pub fn seal(vault_pk: &[u8], plaintext: &[u8], random: &mut dyn Random) -> Result<Vec<u8>> {
    seal_as(VAULT, vault_pk, plaintext, random)
}

/// [`seal`] as `sealing`'s kind.
pub(crate) fn seal_as(sealing: Sealing, vault_pk: &[u8], plaintext: &[u8], random: &mut dyn Random) -> Result<Vec<u8>> {
    let vault = es256::affine(vault_pk).ok_or(Code::InvalidKey)?;
    let (e, _bytes) = random_scalar(random)?;
    let epk = encoded(&times(ProjectivePoint::GENERATOR, &e))?;
    let shared = Secret::<SHARED_LEN>::copy_from(times(vault, &e).x().as_slice())?;
    let key = key_encryption_key(sealing, shared.expose(), &epk, vault_pk)?;
    let mut sealed = plaintext.to_vec();
    let tag = cipher(&key)?.encrypt_inout_detached(&Nonce::default(), &[], sealed.as_mut_slice().into()).map_err(|_| Code::Internal)?;
    sealed.extend_from_slice(tag.as_slice());
    let map = Map::new()
        .with("v", Value::Int(1))?
        .with("type", Value::text(sealing.kind))?
        .with("pk", Value::bytes(vault_pk))?
        .with("epk", Value::bytes(&epk))?
        .with("ct", Value::Bytes(sealed))?;
    cbor::encode(&Value::Map(map))
}

/// A sealed vault's members: the vault key, the sealing key's public half and the ciphertext.
struct Sealed {
    vault_pk: Vec<u8>,
    epk: AffinePoint,
    epk_bytes: Vec<u8>,
    ct: Vec<u8>,
}

fn decode(sealing: Sealing, vault: &[u8]) -> Result<Sealed> {
    let value = cbor::decode(vault, sealing.limit).map_err(|_| Code::InvalidObject)?;
    let map = value.as_map().ok_or(Code::InvalidObject)?;
    let bytes = |name: &str| map.get(name).and_then(Value::as_bytes).ok_or(Code::InvalidObject);
    if map.get("v").and_then(Value::as_int) != Some(1) || map.get("type").and_then(Value::as_text) != Some(sealing.kind) || map.len() != 5 {
        return Err(Code::InvalidObject);
    }
    let epk_bytes = bytes("epk")?;
    let epk = es256::affine(epk_bytes).ok_or(Code::InvalidObject)?;
    es256::affine(bytes("pk")?).ok_or(Code::InvalidObject)?;
    Ok(Sealed { vault_pk: bytes("pk")?.to_vec(), epk, epk_bytes: epk_bytes.to_vec(), ct: bytes("ct")?.to_vec() })
}

/// The point to ask the platform's vault key about, `r·E` for a fresh random `r`, and the [`Blind`] that opens the vault with its answer.
///
/// # Errors
/// [`Code::InvalidObject`] for bytes [`seal`] didn't write; [`Code::Internal`] if `random` fails.
pub fn request(vault: &[u8], random: &mut dyn Random) -> Result<(Blind, [u8; PUBLIC_LEN])> {
    request_as(VAULT, vault, random)
}

/// [`request`] for bytes sealed as `sealing`'s kind.
pub(crate) fn request_as(sealing: Sealing, vault: &[u8], random: &mut dyn Random) -> Result<(Blind, [u8; PUBLIC_LEN])> {
    let sealed = decode(sealing, vault)?;
    let (r, bytes) = random_scalar(random)?;
    let point = encoded(&times(sealed.epk, &r))?;
    Ok((Blind { r: bytes }, point))
}

/// Opens a vault with the platform's answer to [`request`]'s point: the x-coordinate of its vault key times that point.
///
/// # Errors
/// [`Code::InvalidObject`] for bytes [`seal`] didn't write; [`Code::OpenFailed`] for an answer that isn't the vault key's (another key, another
/// point, a changed ciphertext).
pub fn open(blind: &Blind, vault: &[u8], shared: &[u8]) -> Result<Zeroizing<Vec<u8>>> {
    open_as(VAULT, blind, vault, shared)
}

/// [`open`] for bytes sealed as `sealing`'s kind.
pub(crate) fn open_as(sealing: Sealing, blind: &Blind, vault: &[u8], shared: &[u8]) -> Result<Zeroizing<Vec<u8>>> {
    let sealed = decode(sealing, vault)?;
    let x = FieldBytes::try_from(shared).map_err(|_| Code::OpenFailed)?;
    // Either point with this x gives the same x once multiplied, so the parity tried makes no difference.
    let lifted = Option::<AffinePoint>::from(AffinePoint::decompress(&x, Choice::from(0))).ok_or(Code::OpenFailed)?;
    let r = scalar_of(&blind.r).ok_or(Code::Internal)?;
    let inverse = Option::<Scalar>::from(r.invert()).ok_or(Code::Internal)?;
    let unblinded = Secret::<SHARED_LEN>::copy_from(times(lifted, &inverse).x().as_slice())?;
    let key = key_encryption_key(sealing, unblinded.expose(), &sealed.epk_bytes, &sealed.vault_pk)?;
    let split = sealed.ct.len().checked_sub(16).ok_or(Code::OpenFailed)?;
    let (body, tag) = sealed.ct.split_at(split);
    let mut plaintext = Zeroizing::new(body.to_vec());
    let tag = AeadTag::try_from(tag).map_err(|_| Code::OpenFailed)?;
    cipher(&key)?.decrypt_inout_detached(&Nonce::default(), &[], plaintext.as_mut_slice().into(), &tag).map_err(|_| Code::OpenFailed)?;
    Ok(plaintext)
}

/// The vault key a sealed vault names, so a device checks it is the one its platform holds before asking it.
///
/// # Errors
/// [`Code::InvalidObject`] for bytes [`seal`] didn't write.
pub fn vault_key(vault: &[u8]) -> Result<Vec<u8>> {
    Ok(decode(VAULT, vault)?.vault_pk)
}
