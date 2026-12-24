//! A call's recording, sealed in parts (crypto objects spec, rules 170 to 173). Each part has its own random key, wrapped in the part's header
//! to a scope epoch's public key with HPKE, so the call's own object seals with no secret and nothing of the person's opens there; the
//! audio is sealed in segments under that key, each bound to its part and its index, and a part's bytes are its header followed by its
//! sealed segments. Only a holder of the epoch's secret (a device, or the person's Sylo under an intent) opens a part.

use alloc::vec::Vec;

use chacha20poly1305::aead::{AeadInOut as _, KeyInit as _};
use chacha20poly1305::{ChaCha20Poly1305, Nonce, Tag};
use zeroize::Zeroizing;

use crate::cbor::{self, Map, Value, Window};
use crate::check::{MAX_U32, array_of, bytes_of, check_ext, has_critical_extension, invalid, is_bytes, is_bytes_in, is_id, is_int, members, u64_of};
use crate::error::{Code, Result};
use crate::hash::{self, HASH_LEN, KeyAlg, Tag as Tagged, key_id};
use crate::kem::{self, KEM_X25519, Recipient, check_kem};
use crate::object::{self, HEADER_LIMIT};
use crate::random::{Drawn, Random};
use crate::secret::Secret;

/// The scope a call's recording is sealed to (the client protocol, rule 712).
pub const SCOPE: &str = "conversation";
/// A recording part header's `type` (rule 170).
pub const TYPE: &str = "recording-part";
/// The context's `use` (rule 170).
pub const USE: &str = "recording";
/// The most audio a segment holds (rule 171).
pub const SEGMENT_MAX: usize = 131_072;
/// The longest a part's bytes may be: 64 MiB (rule 172).
pub const PART_LIMIT: usize = 67_108_864;
/// A part's id: 16 random bytes.
pub const PART_ID_LEN: usize = 16;
/// A wrapped part key: the key and HPKE's tag.
const WRAP_LEN: usize = 32 + kem::TAG_LEN;
/// ChaCha20-Poly1305's tag, which every sealed segment's box ends with.
const BOX_TAG_LEN: usize = 16;

/// A recording's context (rule 170): exactly `use`, `recording`, and `call`, the call's id.
///
/// # Errors
/// [`Code::InvalidObject`] for a call that isn't id text.
pub fn context(call: &str) -> Result<Map> {
    let ctx = Map::new().with("use", Value::text(USE))?.with("call", Value::text(call))?;
    check_recording_context(Some(&Value::Map(ctx.clone())))?;
    Ok(ctx)
}

fn check_recording_context(ctx: Option<&Value>) -> Result<()> {
    object::check_context(ctx)?;
    let map = ctx.and_then(Value::as_map).ok_or(Code::InvalidObject)?;
    members(map, &["use", "call"], &[])?;
    invalid(map.get("use").and_then(Value::as_text) == Some(USE) && is_id(map.get("call")))
}

/// Rule 48's steps 4 to 8 on a part's header, read as an object of the type `recording-part`.
fn check_header(header: &Map) -> Result<()> {
    if !is_int(header.get("v"), 1, 1) {
        return Err(Code::UnsupportedVersion);
    }
    if header.get("type").and_then(Value::as_text) != Some(TYPE) {
        return Err(Code::WrongType);
    }
    if is_int(header.get("kem"), 1, 65_535) && !is_int(header.get("kem"), KEM_X25519.into(), KEM_X25519.into()) {
        return Err(Code::UnknownKem);
    }
    members(header, &["v", "type", "part", "kem", "kid", "enc", "wrap", "ctx"], &["ext"])?;
    invalid(is_int(header.get("kem"), 1, 65_535))?;
    invalid(is_bytes(header.get("part"), PART_ID_LEN))?;
    invalid(is_bytes(header.get("kid"), HASH_LEN) && is_bytes(header.get("enc"), kem::PUBLIC_LEN) && is_bytes(header.get("wrap"), WRAP_LEN))?;
    check_recording_context(header.get("ctx"))?;
    check_ext(header)?;
    if has_critical_extension(header, &[]) {
        return Err(Code::UnknownCriticalExtension);
    }
    Ok(())
}

/// HPKE's `info` for a part key's wrap: `T("sylo/v1/part-key", rest)`, `rest` the header without its recipient's members (rule 170).
fn part_key_info(header: &Map) -> Result<Vec<u8>> {
    let rest = cbor::encode(&Value::Map(header.without(&["kem", "kid", "enc", "wrap"])))?;
    hash::tagged(Tagged::PartKey, &[Value::Bytes(rest)])
}

/// The header of a part, its key wrapped to `public` (rule 170).
fn header(kem: i64, public: &[u8], ctx: &Map, part: &[u8; PART_ID_LEN], key: &Secret<32>, ephemeral: Drawn<32>) -> Result<Vec<u8>> {
    check_kem(kem)?;
    check_recording_context(Some(&Value::Map(ctx.clone())))?;
    if public.len() != kem::PUBLIC_LEN {
        return Err(Code::InvalidKey);
    }
    let rest = Map::new().with("v", Value::Int(1))?.with("type", Value::text(TYPE))?.with("part", Value::bytes(part))?.with("ctx", Value::Map(ctx.clone()))?;
    let (enc, wrap) = kem::seal(public, &part_key_info(&rest)?, key.expose(), None, ephemeral)?;
    let mut map = rest;
    map.insert("kem", Value::Int(KEM_X25519.into()))?;
    map.insert("kid", Value::bytes(&key_id(KeyAlg::Kem(KEM_X25519), public)?))?;
    map.insert("enc", Value::bytes(&enc))?;
    map.insert("wrap", Value::Bytes(wrap))?;
    check_header(&map)?;
    cbor::encode(&Value::Map(map))
}

/// Segment `index`'s nonce: the index as 12 big-endian bytes (rule 171).
fn segment_nonce(index: u64) -> Nonce {
    let mut nonce = [0u8; 12];
    for (slot, byte) in nonce.iter_mut().skip(4).zip(index.to_be_bytes()) {
        *slot = byte;
    }
    Nonce::from(nonce)
}

/// A segment's associated data: `T("sylo/v1/segment", part, index)` (rule 171).
fn segment_aad(part: &[u8], index: u64) -> Result<Vec<u8>> {
    hash::tagged(Tagged::Segment, &[Value::bytes(part), Value::Int(i64::try_from(index).map_err(|_| Code::Internal)?)])
}

fn cipher(key: &Secret<32>) -> Result<ChaCha20Poly1305> {
    ChaCha20Poly1305::new_from_slice(key.expose()).map_err(|_| Code::Internal)
}

/// Segment `index` of a part, sealed (rule 171): the map of `part`, `i` and `box`.
fn seal_segment(key: &Secret<32>, part: &[u8; PART_ID_LEN], index: u64, audio: &[u8]) -> Result<Vec<u8>> {
    invalid((1..=SEGMENT_MAX).contains(&audio.len()))?;
    invalid(index <= u64::try_from(MAX_U32).map_err(|_| Code::Internal)?)?;
    let mut sealed = Zeroizing::new(audio.to_vec());
    let tag =
        cipher(key)?.encrypt_inout_detached(&segment_nonce(index), &segment_aad(part, index)?, sealed.as_mut_slice().into()).map_err(|_| Code::Internal)?;
    let mut boxed = sealed.to_vec();
    boxed.extend_from_slice(&tag);
    let int = i64::try_from(index).map_err(|_| Code::Internal)?;
    cbor::encode(&Value::Map(Map::new().with("part", Value::bytes(part))?.with("i", Value::Int(int))?.with("box", Value::Bytes(boxed))?))
}

/// One open recording part: its key and id, and the index its next segment takes. The call's own object holds one while the call's stream
/// runs, and drops it when the stream stops; a stream started again opens a new part (rule 170). The key never leaves it and is wiped when
/// it is dropped, and each index is used once, so no nonce repeats under a key.
pub struct PartSealer {
    key: Secret<32>,
    part: [u8; PART_ID_LEN],
    next: u64,
}

impl core::fmt::Debug for PartSealer {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.debug_struct("PartSealer").field("part", &self.part).field("next", &self.next).finish_non_exhaustive()
    }
}

impl PartSealer {
    /// Opens a part of the call `call`, sealed to the scope epoch whose public key is `public` (rule 170): a random part key and id, and the
    /// header, to store before any segment.
    ///
    /// # Errors
    /// In this order: [`Code::UnknownKem`] for a KEM this version doesn't implement; [`Code::InvalidObject`] for a call that isn't id text;
    /// [`Code::InvalidKey`] for a public key of the wrong length or that gives an all-zero shared secret; [`Code::Internal`] if `random`
    /// fails.
    pub fn begin(kem: i64, public: &[u8], call: &str, random: &mut dyn Random) -> Result<(Self, Vec<u8>)> {
        check_kem(kem)?;
        let ctx = context(call)?;
        let mut key = Secret::zeroed();
        random.fill(key.expose_mut())?;
        let mut part = [0u8; PART_ID_LEN];
        random.fill(&mut part)?;
        let header = header(kem, public, &ctx, &part, &key, Drawn::from(random)?)?;
        Ok((Self { key, part, next: 0 }, header))
    }

    /// The part's id, which the call's record names it by.
    pub fn part(&self) -> &[u8; PART_ID_LEN] {
        &self.part
    }

    /// How many segments it sealed.
    pub fn sealed(&self) -> u64 {
        self.next
    }

    /// Seals the next stretch of audio, 1 to 131072 bytes, as the part's next segment (rule 171).
    ///
    /// # Errors
    /// [`Code::InvalidObject`] for audio of no bytes or more than 131072, or past the part's last index, 2^32 - 1; the index isn't used then.
    pub fn seal_next(&mut self, audio: &[u8]) -> Result<Vec<u8>> {
        let sealed = seal_segment(&self.key, &self.part, self.next, audio)?;
        self.next = self.next.checked_add(1).ok_or(Code::Internal)?;
        Ok(sealed)
    }
}

/// A part's header with its key, id and ephemeral seed given, as the vectors give them. Tests only (rule 17).
///
/// # Errors
/// As [`PartSealer::begin`], with [`Code::InvalidObject`] for a context other than rule 170's, and [`Code::Internal`] for a key or seed that
/// isn't 32 bytes.
#[cfg(any(test, feature = "test-inputs"))]
pub fn seal_header_with(kem: i64, public: &[u8], ctx: &Map, part: &[u8; PART_ID_LEN], part_key: &[u8], ikm_e: &[u8]) -> Result<Vec<u8>> {
    check_kem(kem)?;
    check_recording_context(Some(&Value::Map(ctx.clone())))?;
    header(kem, public, ctx, part, &Secret::copy_from(part_key)?, Drawn::given(Secret::copy_from(ikm_e)?))
}

/// Segment `index` sealed under a given part key, as the vectors give it. Tests only (rule 17).
///
/// # Errors
/// As [`PartSealer::seal_next`]; [`Code::Internal`] for a key that isn't 32 bytes.
#[cfg(any(test, feature = "test-inputs"))]
pub fn seal_segment_with(part_key: &[u8], part: &[u8; PART_ID_LEN], index: u64, audio: &[u8]) -> Result<Vec<u8>> {
    seal_segment(&Secret::copy_from(part_key)?, part, index, audio)
}

/// What an opened part gives (rule 173).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OpenedPart {
    /// The part's id.
    pub part: [u8; PART_ID_LEN],
    /// The segments' audio, joined in order.
    pub audio: Vec<u8>,
    /// How many segments it holds.
    pub segments: u64,
}

/// A decoded value that must be a map, then canonical (rule 7, as rule 48's step 2 reads it).
fn as_map((mut value, used, canonical): (Value, usize, bool)) -> Result<(Map, usize)> {
    let Value::Map(map) = &mut value else {
        return Err(Code::Malformed);
    };
    if canonical { Ok((core::mem::take(map), used)) } else { Err(Code::NonCanonical) }
}

/// A part's header, read as rule 173's step 2 reads it, and where its first segment starts.
fn read_header(data: &[u8]) -> Result<(Map, usize)> {
    if data.len() > PART_LIMIT {
        return Err(Code::TooLarge);
    }
    let (end, window) = if data.len() > HEADER_LIMIT { (HEADER_LIMIT, Window::Cut) } else { (data.len(), Window::Whole) };
    let (header, pos) = as_map(cbor::decode_prefix(data, end, window)?)?;
    check_header(&header)?;
    Ok((header, pos))
}

/// Which recipient a part names (rule 170): its KEM and key id, for a reader to find the epoch it is sealed to.
///
/// # Errors
/// Rule 173's steps 1 and 2: [`Code::TooLarge`], then rule 48's codes for the header.
pub fn recipient_of(data: &[u8]) -> Result<(u16, [u8; HASH_LEN])> {
    let (header, _) = read_header(data)?;
    Ok((u16::try_from(header.get("kem").and_then(Value::as_int).ok_or(Code::Internal)?).map_err(|_| Code::Internal)?, array_of(&header, "kid")?))
}

/// Opens a part (rule 173) with the secret of the scope epoch it should be sealed to, the KEM expected and the context expected (a call's,
/// [`context`]). Nothing of the audio is given back unless every segment opened.
///
/// # Errors
/// Rule 173's codes, in its order: [`Code::TooLarge`]; rule 48's for the header; [`Code::WrongRecipient`]; [`Code::WrongContext`];
/// [`Code::OpenFailed`] for the wrap; then for each segment [`Code::Malformed`], [`Code::NonCanonical`], [`Code::InvalidObject`],
/// [`Code::WrongPart`], [`Code::OutOfOrder`] and [`Code::OpenFailed`].
pub fn open_part(secret: &[u8], kem: i64, ctx: &Map, data: &[u8]) -> Result<OpenedPart> {
    let (key, mut pos) = PartKey::unwrap(secret, kem, ctx, data)?;
    let mut audio = Vec::new();
    let mut index: u64 = 0;
    while pos < data.len() {
        let (opened, used) = key.open_segment(data.get(pos..).ok_or(Code::Internal)?, index)?;
        audio.extend_from_slice(&opened);
        pos = pos.checked_add(used).ok_or(Code::Internal)?;
        index = index.checked_add(1).ok_or(Code::Internal)?;
    }
    Ok(OpenedPart { part: key.part, audio, segments: index })
}

/// A part's key as its header gives it to a holder of the scope epoch's secret, and the part's id.
struct PartKey {
    cipher: ChaCha20Poly1305,
    part: [u8; PART_ID_LEN],
}

impl PartKey {
    /// Rule 173's steps 1 to 5 on `data`, the part or its first bytes: its key, and where its first segment starts.
    fn unwrap(secret: &[u8], kem: i64, ctx: &Map, data: &[u8]) -> Result<(Self, usize)> {
        let (header, pos) = read_header(data)?;
        if header.get("kem").and_then(Value::as_int) != Some(kem) {
            return Err(Code::WrongRecipient);
        }
        let recipient = Recipient::derive(kem, secret)?;
        if array_of::<HASH_LEN>(&header, "kid")? != *recipient.kid() {
            return Err(Code::WrongRecipient);
        }
        if header.get("ctx").and_then(Value::as_map) != Some(ctx) {
            return Err(Code::WrongContext);
        }
        let unwrapped = kem::open(&recipient, bytes_of(&header, "enc")?, &part_key_info(&header)?, bytes_of(&header, "wrap")?, None)?;
        let key = Secret::<32>::copy_from(&unwrapped).map_err(|_| Code::OpenFailed)?;
        Ok((Self { cipher: cipher(&key)?, part: array_of(&header, "part")? }, pos))
    }

    /// Rule 173's step 6 for one segment, at the start of `rest` and in its place `index`: its audio, and how many bytes it took.
    fn open_segment(&self, rest: &[u8], index: u64) -> Result<(Zeroizing<Vec<u8>>, usize)> {
        let (segment, used) = as_map(cbor::decode_prefix(rest, rest.len(), Window::Whole)?)?;
        members(&segment, &["part", "i", "box"], &[])?;
        invalid(is_bytes(segment.get("part"), PART_ID_LEN) && is_int(segment.get("i"), 0, MAX_U32))?;
        invalid(is_bytes_in(segment.get("box"), BOX_TAG_LEN + 1, SEGMENT_MAX + BOX_TAG_LEN))?;
        if array_of::<PART_ID_LEN>(&segment, "part")? != self.part {
            return Err(Code::WrongPart);
        }
        if u64_of(&segment, "i")? != index {
            return Err(Code::OutOfOrder);
        }
        let boxed = bytes_of(&segment, "box")?;
        let (sealed, tag) = boxed.split_at_checked(boxed.len().saturating_sub(BOX_TAG_LEN)).ok_or(Code::Internal)?;
        let tag = Tag::try_from(tag).map_err(|_| Code::OpenFailed)?;
        let mut opened = Zeroizing::new(sealed.to_vec());
        self.cipher
            .decrypt_inout_detached(&segment_nonce(index), &segment_aad(&self.part, index)?, opened.as_mut_slice().into(), &tag)
            .map_err(|_| Code::OpenFailed)?;
        Ok((opened, used))
    }
}

/// Where a cut of a part starts (rule 173): the part's id as the record names it, its first bytes (its header is in the first 4096), its bytes
/// from the cut on, and the index of the first segment there. The first cut starts at the part's own start, its header included.
#[derive(Debug, Clone, Copy)]
pub struct Cut<'a> {
    /// The part's id.
    pub part: &'a [u8; PART_ID_LEN],
    /// The part's first 4096 bytes, or all of it when shorter.
    pub head: &'a [u8],
    /// The part's bytes from the cut on, as many as hold `most` segments, or to its end.
    pub data: &'a [u8],
    /// The index of the first segment of `data`.
    pub first: u64,
    /// The most segments to take.
    pub most: u64,
}

/// A part made of some of another's segments (rule 173).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CutPart {
    /// The new part's id.
    pub part: [u8; PART_ID_LEN],
    /// The new part's bytes.
    pub bytes: Vec<u8>,
    /// How many bytes of audio it holds.
    pub audio: u64,
    /// How many segments it holds.
    pub segments: u64,
    /// How many bytes of the cut's `data` it took.
    pub used: u64,
}

/// Cuts a part (rule 173, `cut_part`): opens up to `most` of its segments and seals each at once in a new part of the same call, under a key and
/// an id of its own, to the epoch `to` names by its KEM and public key. The audio never leaves the core.
///
/// # Errors
/// As [`open_part`], with [`Code::WrongPart`] for a part other than the one named, before any segment; [`Code::InvalidObject`] when no
/// segment is there to take; then as [`PartSealer::begin`].
pub fn cut_part(secret: &[u8], kem: i64, call: &str, cut: &Cut<'_>, to: (i64, &[u8]), random: &mut dyn Random) -> Result<CutPart> {
    let (key, start) = PartKey::unwrap(secret, kem, &context(call)?, cut.head)?;
    if key.part != *cut.part {
        return Err(Code::WrongPart);
    }
    let mut pos = if cut.first == 0 { start } else { 0 };
    let (mut sealer, mut bytes) = PartSealer::begin(to.0, to.1, call, random)?;
    let mut audio: u64 = 0;
    while pos < cut.data.len() && sealer.sealed() < cut.most {
        let index = cut.first.checked_add(sealer.sealed()).ok_or(Code::Internal)?;
        let (opened, used) = key.open_segment(cut.data.get(pos..).ok_or(Code::Internal)?, index)?;
        bytes.extend_from_slice(&sealer.seal_next(&opened)?);
        audio = audio.checked_add(u64::try_from(opened.len()).map_err(|_| Code::Internal)?).ok_or(Code::Internal)?;
        pos = pos.checked_add(used).ok_or(Code::Internal)?;
    }
    invalid(sealer.sealed() > 0)?;
    Ok(CutPart { part: *sealer.part(), bytes, audio, segments: sealer.sealed(), used: u64::try_from(pos).map_err(|_| Code::Internal)? })
}
