//! The box's backups (crypto objects spec, rules 231 to 236). The box's core seals its home folder's archive with no secret: a random content
//! key, wrapped in the header to the `workspace` scope's public key with HPKE, and segments sealed under it in order, the last one marked. To
//! restore one, the person's Sylo opens the header's wrap with the scope's secret, which it holds only under a live intent, and wraps the same
//! key again to a restore key the box's core made; the box's core opens that header and the segments as they stream. No key of the person's
//! enters the box: only the content key of the one backup it restores.

use alloc::vec::Vec;

use chacha20poly1305::aead::{AeadInOut as _, KeyInit as _};
use chacha20poly1305::{ChaCha20Poly1305, Nonce, Tag};
use zeroize::Zeroizing;

use crate::cbor::{self, Map, Value, Window};
use crate::check::{MAX_U32, array_of, bytes_of, check_ext, has_critical_extension, invalid, is_bytes, is_bytes_in, is_int, members, u64_of};
use crate::error::{Code, Result};
use crate::hash::{self, HASH_LEN, KeyAlg, Tag as Tagged, key_id};
use crate::kem::{self, KEM_X25519, Recipient, check_kem};
use crate::object::{self, HEADER_LIMIT};
use crate::random::{Drawn, Random};
use crate::secret::Secret;

/// A backup header's `type` (rule 231).
pub const TYPE: &str = "backup";
/// The context's `use` (rule 231).
pub const USE: &str = "backup";
/// The one scope a backup is sealed to in this version (rule 231).
pub const SCOPE: &str = "workspace";
/// The most bytes a segment holds (rule 232).
pub const SEGMENT_MAX: usize = 1_048_576;
/// The longest a sealed segment's encoding may be (rule 232): a segment of [`SEGMENT_MAX`] bytes, its tag and its map fit with room.
pub const SEGMENT_LIMIT: usize = 1_049_600;
/// A backup's id: 16 random bytes.
pub const BACKUP_ID_LEN: usize = 16;
/// A wrapped content key: the key and HPKE's tag.
const WRAP_LEN: usize = 32 + kem::TAG_LEN;
/// ChaCha20-Poly1305's tag, which every sealed segment's box ends with.
const BOX_TAG_LEN: usize = 16;
/// The members a wrap to another recipient replaces (rule 235); every other member stays as the box sealed it.
const RECIPIENT: [&str; 4] = ["kem", "kid", "enc", "wrap"];

/// A backup's context (rule 231): exactly `use`, `backup`, and `scope`, `workspace`.
///
/// # Errors
/// [`Code::Internal`] only on a builder bug.
pub fn context() -> Result<Map> {
    Map::new().with("use", Value::text(USE))?.with("scope", Value::text(SCOPE))
}

fn check_backup_context(ctx: Option<&Value>) -> Result<()> {
    object::check_context(ctx)?;
    let map = ctx.and_then(Value::as_map).ok_or(Code::InvalidObject)?;
    // From version 1.30, a package's part is a backup too, of its own context (rule 282).
    if map.get("use").and_then(Value::as_text) == Some(crate::home::package::USE) {
        return crate::home::package::check_part_context(map);
    }
    members(map, &["use", "scope"], &[])?;
    invalid(map.get("use").and_then(Value::as_text) == Some(USE) && map.get("scope").and_then(Value::as_text) == Some(SCOPE))
}

/// Rule 48's steps 4 to 6 on a backup's header, read as an object of the type `backup`, and of its step 7 every member but `ctx` and `ext`.
fn check_members(header: &Map) -> Result<()> {
    if !is_int(header.get("v"), 1, 1) {
        return Err(Code::UnsupportedVersion);
    }
    if header.get("type").and_then(Value::as_text) != Some(TYPE) {
        return Err(Code::WrongType);
    }
    if is_int(header.get("kem"), 1, 65_535) && !is_int(header.get("kem"), KEM_X25519.into(), KEM_X25519.into()) {
        return Err(Code::UnknownKem);
    }
    members(header, &["v", "type", "backup", "kem", "kid", "enc", "wrap", "ctx"], &["ext"])?;
    invalid(is_int(header.get("kem"), 1, 65_535))?;
    invalid(is_bytes(header.get("backup"), BACKUP_ID_LEN))?;
    invalid(is_bytes(header.get("kid"), HASH_LEN) && is_bytes(header.get("enc"), kem::PUBLIC_LEN) && is_bytes(header.get("wrap"), WRAP_LEN))
}

/// Rule 48's steps 4 to 8 on a backup's header, read as an object of the type `backup`.
fn check_header(header: &Map) -> Result<()> {
    check_members(header)?;
    check_backup_context(header.get("ctx"))?;
    check_ext(header)?;
    check_critical(header)
}

/// Rule 48's step 8: this version knows no critical extension of a backup's header.
fn check_critical(header: &Map) -> Result<()> {
    if has_critical_extension(header, &[]) {
        return Err(Code::UnknownCriticalExtension);
    }
    Ok(())
}

/// HPKE's `info` for a content key's wrap: `T("sylo/v1/backup-key", rest)`, `rest` the header without its recipient's members (rule 231).
fn key_info(header: &Map) -> Result<Vec<u8>> {
    let rest = cbor::encode(&Value::Map(header.without(&RECIPIENT)))?;
    hash::tagged(Tagged::BackupKey, &[Value::Bytes(rest)])
}

/// `rest`, a header without its recipient's members, with `key` wrapped to `public` (rules 231 and 235).
fn wrapped(kem: i64, public: &[u8], rest: Map, key: &Secret<32>, ephemeral: Drawn<32>) -> Result<Vec<u8>> {
    check_kem(kem)?;
    if public.len() != kem::PUBLIC_LEN {
        return Err(Code::InvalidKey);
    }
    let (enc, wrap) = kem::seal(public, &key_info(&rest)?, key.expose(), None, ephemeral)?;
    let mut map = rest;
    map.insert("kem", Value::Int(KEM_X25519.into()))?;
    map.insert("kid", Value::bytes(&key_id(KeyAlg::Kem(KEM_X25519), public)?))?;
    map.insert("enc", Value::bytes(&enc))?;
    map.insert("wrap", Value::Bytes(wrap))?;
    check_header(&map)?;
    cbor::encode(&Value::Map(map))
}

/// The header of a backup, its content key wrapped to `public` (rule 231).
fn header(kem: i64, public: &[u8], ctx: &Map, backup: &[u8; BACKUP_ID_LEN], key: &Secret<32>, ephemeral: Drawn<32>) -> Result<Vec<u8>> {
    check_kem(kem)?;
    check_backup_context(Some(&Value::Map(ctx.clone())))?;
    let rest =
        Map::new().with("v", Value::Int(1))?.with("type", Value::text(TYPE))?.with("backup", Value::bytes(backup))?.with("ctx", Value::Map(ctx.clone()))?;
    wrapped(kem, public, rest, key, ephemeral)
}

/// Segment `index`'s nonce: the index as 12 big-endian bytes (rule 232).
fn segment_nonce(index: u64) -> Nonce {
    let mut nonce = [0u8; 12];
    for (slot, byte) in nonce.iter_mut().skip(4).zip(index.to_be_bytes()) {
        *slot = byte;
    }
    Nonce::from(nonce)
}

/// Whether a segment is its backup's last (rule 232), which its associated data binds and its map marks.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Mark {
    /// Any segment but the last: 1 to 1048576 bytes.
    Inner,
    /// The last: 0 to 1048576 bytes, and nothing after it.
    Last,
}

/// A segment's associated data: `T("sylo/v1/backup-segment", backup, index, last)` (rule 232).
fn segment_aad(backup: &[u8], index: u64, mark: Mark) -> Result<Vec<u8>> {
    let index = Value::Int(i64::try_from(index).map_err(|_| Code::Internal)?);
    hash::tagged(Tagged::BackupSegment, &[Value::bytes(backup), index, Value::Bool(mark == Mark::Last)])
}

fn cipher(key: &Secret<32>) -> Result<ChaCha20Poly1305> {
    ChaCha20Poly1305::new_from_slice(key.expose()).map_err(|_| Code::Internal)
}

/// Segment `index` of a backup, sealed (rule 232): the map of `backup`, `i`, `box` and, for the last, `last`.
fn seal_segment(key: &Secret<32>, backup: &[u8; BACKUP_ID_LEN], index: u64, mark: Mark, data: &[u8]) -> Result<Vec<u8>> {
    let fewest = usize::from(mark == Mark::Inner);
    invalid((fewest..=SEGMENT_MAX).contains(&data.len()))?;
    invalid(index <= u64::try_from(MAX_U32).map_err(|_| Code::Internal)?)?;
    let mut sealed = Zeroizing::new(data.to_vec());
    let tag = cipher(key)?
        .encrypt_inout_detached(&segment_nonce(index), &segment_aad(backup, index, mark)?, sealed.as_mut_slice().into())
        .map_err(|_| Code::Internal)?;
    let mut boxed = sealed.to_vec();
    boxed.extend_from_slice(&tag);
    let int = i64::try_from(index).map_err(|_| Code::Internal)?;
    let mut map = Map::new().with("backup", Value::bytes(backup))?.with("i", Value::Int(int))?.with("box", Value::Bytes(boxed))?;
    if mark == Mark::Last {
        map.insert("last", Value::Bool(true))?;
    }
    cbor::encode(&Value::Map(map))
}

/// One backup being written: its content key and id, and the index its next segment takes. The box's core holds one while the archive
/// streams out; the key never leaves it, each index is used once, and the key is wiped once the last segment is sealed or the sealer drops.
pub struct BackupSealer {
    key: Option<Secret<32>>,
    backup: [u8; BACKUP_ID_LEN],
    next: u64,
    // The most bytes of data it seals in all, for a package's part (rule 282); `None` for the box's backup, which rule 232 bounds by segments.
    limit: Option<u64>,
    data: u64,
}

impl core::fmt::Debug for BackupSealer {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.debug_struct("BackupSealer").field("backup", &self.backup).field("next", &self.next).field("ended", &self.key.is_none()).finish_non_exhaustive()
    }
}

impl BackupSealer {
    /// Starts a backup sealed to the scope epoch whose public key is `public` (rule 231): a random content key and id, and the header, which
    /// goes first.
    ///
    /// # Errors
    /// In this order: [`Code::UnknownKem`] for a KEM this version doesn't implement; [`Code::InvalidKey`] for a public key of the wrong length
    /// or that gives an all-zero shared secret; [`Code::Internal`] if `random` fails.
    pub fn begin(kem: i64, public: &[u8], random: &mut dyn Random) -> Result<(Self, Vec<u8>)> {
        Self::begin_with_context(kem, public, &context()?, None, random)
    }

    /// Starts a backup of the context `ctx` (rule 231, or a package part's, rule 282), sealing at most `limit` bytes of data in all when
    /// given: as [`BackupSealer::begin`] does.
    ///
    /// # Errors
    /// As [`BackupSealer::begin`], with [`Code::InvalidObject`] for a context of neither rule after the KEM's check.
    pub fn begin_with_context(kem: i64, public: &[u8], ctx: &Map, limit: Option<u64>, random: &mut dyn Random) -> Result<(Self, Vec<u8>)> {
        check_kem(kem)?;
        check_backup_context(Some(&Value::Map(ctx.clone())))?;
        let mut key = Secret::zeroed();
        random.fill(key.expose_mut())?;
        let mut backup = [0u8; BACKUP_ID_LEN];
        random.fill(&mut backup)?;
        let header = header(kem, public, ctx, &backup, &key, Drawn::from(random)?)?;
        Ok((Self { key: Some(key), backup, next: 0, limit, data: 0 }, header))
    }

    /// Counts `len` more bytes of data against the sealer's limit, refusing them, and keeping the count, past it.
    fn count(&mut self, len: usize) -> Result<()> {
        let data = self.data.checked_add(u64::try_from(len).map_err(|_| Code::Internal)?).ok_or(Code::Internal)?;
        if self.limit.is_some_and(|limit| data > limit) {
            return Err(Code::TooLarge);
        }
        self.data = data;
        Ok(())
    }

    /// The backup's id, which the person's Sylo's record of it names.
    pub fn backup(&self) -> &[u8; BACKUP_ID_LEN] {
        &self.backup
    }

    /// How many segments it sealed.
    pub fn sealed(&self) -> u64 {
        self.next
    }

    /// Seals the next stretch of the archive, 1 to 1048576 bytes, as a segment that isn't the last (rule 232).
    ///
    /// # Errors
    /// [`Code::InvalidObject`] for no bytes or more than 1048576, or at the last index, which is kept for the last segment; the index isn't
    /// used then. [`Code::Internal`] once the last segment is sealed.
    pub fn seal(&mut self, data: &[u8]) -> Result<Vec<u8>> {
        if self.key.is_none() {
            return Err(Code::Internal);
        }
        invalid(self.next < u64::try_from(MAX_U32).map_err(|_| Code::Internal)?)?;
        let before = self.data;
        self.count(data.len())?;
        let key = self.key.as_ref().ok_or(Code::Internal)?;
        let sealed = seal_segment(key, &self.backup, self.next, Mark::Inner, data).inspect_err(|_| self.data = before)?;
        self.next = self.next.checked_add(1).ok_or(Code::Internal)?;
        Ok(sealed)
    }

    /// Seals the archive's last stretch, 0 to 1048576 bytes, as the last segment, and wipes the content key (rule 232).
    ///
    /// # Errors
    /// [`Code::InvalidObject`] for more than 1048576 bytes, the key kept so a shorter last segment can follow; [`Code::Internal`] once the last
    /// segment is sealed.
    pub fn finish(&mut self, data: &[u8]) -> Result<Vec<u8>> {
        if self.key.is_none() {
            return Err(Code::Internal);
        }
        let before = self.data;
        self.count(data.len())?;
        let key = self.key.as_ref().ok_or(Code::Internal)?;
        let sealed = seal_segment(key, &self.backup, self.next, Mark::Last, data).inspect_err(|_| self.data = before)?;
        self.next = self.next.checked_add(1).ok_or(Code::Internal)?;
        self.key = None;
        Ok(sealed)
    }
}

/// A backup's header with its content key, id and ephemeral seed given, as the vectors give them. Tests only (rule 17).
///
/// # Errors
/// As [`BackupSealer::begin`], with [`Code::InvalidObject`] for a context other than rule 231's after the KEM's check, and [`Code::Internal`]
/// for a key or seed that isn't 32 bytes.
#[cfg(any(test, feature = "test-inputs"))]
pub fn seal_header_with(kem: i64, public: &[u8], ctx: &Map, backup: &[u8; BACKUP_ID_LEN], content_key: &[u8], ikm_e: &[u8]) -> Result<Vec<u8>> {
    check_kem(kem)?;
    check_backup_context(Some(&Value::Map(ctx.clone())))?;
    header(kem, public, ctx, backup, &Secret::copy_from(content_key)?, Drawn::given(Secret::copy_from(ikm_e)?))
}

/// Segment `index` sealed under a given content key, as the vectors give it. Tests only (rule 17).
///
/// # Errors
/// [`Code::InvalidObject`] for data of no bytes in a segment that isn't the last, of more than 1048576, or an index past 2^32 - 1;
/// [`Code::Internal`] for a key that isn't 32 bytes.
#[cfg(any(test, feature = "test-inputs"))]
pub fn seal_segment_with(content_key: &[u8], backup: &[u8; BACKUP_ID_LEN], index: u64, mark: Mark, data: &[u8]) -> Result<Vec<u8>> {
    seal_segment(&Secret::copy_from(content_key)?, backup, index, mark, data)
}

/// A decoded value that must be a map, then canonical (rule 7, as rule 48's step 2 reads it).
fn as_map((mut value, used, canonical): (Value, usize, bool)) -> Result<(Map, usize)> {
    let Value::Map(map) = &mut value else {
        return Err(Code::Malformed);
    };
    if canonical { Ok((core::mem::take(map), used)) } else { Err(Code::NonCanonical) }
}

/// Whether more bytes may follow those read so far: while a backup streams in, a read past them waits for more instead of refusing.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum More {
    /// More may follow.
    May,
    /// The bytes read so far are all there are.
    No,
}

/// One value read from at most `limit` of `data`'s first bytes, as rule 33 reads an envelope's header: a read past `limit` is `too_large`
/// when more bytes follow, and a read past the end of `data` is `past_end`, or `None` while more may follow.
fn read_limited(data: &[u8], limit: usize, more: More, past_end: Code) -> Result<Option<(Map, usize)>> {
    match cbor::decode_prefix(data, data.len().min(limit), Window::Cut) {
        Ok(read) => as_map(read).map(Some),
        Err(Code::TooLarge) if data.len() > limit => Err(Code::TooLarge),
        Err(Code::TooLarge) if more == More::May => Ok(None),
        Err(Code::TooLarge) => Err(past_end),
        Err(code) => Err(code),
    }
}

/// A backup's own header, from the first 4096 bytes of its bytes, and where its first segment starts (rule 236's step 1).
fn read_own_header(data: &[u8], more: More) -> Result<Option<(Map, usize)>> {
    let Some((header, used)) = read_limited(data, HEADER_LIMIT, more, Code::Malformed)? else {
        return Ok(None);
    };
    check_header(&header)?;
    Ok(Some((header, used)))
}

/// A backup's header as a store reads it with no key, from the backup's first 4096 bytes (all of a shorter one) and its whole length, and how
/// long the header is. A store judges less than a reader that opens the backup ([`read_own_header`]): the first value's end is found before
/// what it holds is judged, so a header past 4096 bytes is `too_large` whatever else is wrong with it; and `ctx` and `ext` are only held to
/// being maps, `ctx` for the caller to compare whole and `ext` for its critical members.
///
/// # Errors
/// [`Code::TooLarge`] or, for a backup of 4096 bytes or fewer, [`Code::Malformed`] when the bytes end within the header; then the codes of
/// [`cbor::decode`], [`Code::Malformed`] for a value that isn't a map, and rule 48's steps 4 to 8. [`Code::Internal`] when `prefix` isn't
/// exactly those first bytes.
pub(crate) fn read_stored_header(prefix: &[u8], length: usize) -> Result<(Map, usize)> {
    if prefix.len() != length.min(HEADER_LIMIT) {
        return Err(Code::Internal);
    }
    let used = cbor::first_value_end(prefix).map_err(|code| if code == Code::TooLarge && length <= HEADER_LIMIT { Code::Malformed } else { code })?;
    let value = cbor::decode(prefix.get(..used).ok_or(Code::Internal)?, HEADER_LIMIT)?;
    let (header, used) = as_map((value, used, true))?;
    check_members(&header)?;
    invalid(header.get("ctx").and_then(Value::as_map).is_some() && header.get("ext").is_none_or(|ext| ext.as_map().is_some()))?;
    check_critical(&header)?;
    Ok((header, used))
}

/// A header given apart, exactly one value of at most 4096 bytes (rule 235's step 1).
fn read_given_header(data: &[u8]) -> Result<Map> {
    if data.len() > HEADER_LIMIT {
        return Err(Code::TooLarge);
    }
    let read = cbor::decode_prefix(data, data.len(), Window::Whole)?;
    // Bytes after the value are malformed (rule 7), which comes before whether it is a map and canonical.
    if read.1 != data.len() {
        return Err(Code::Malformed);
    }
    let (header, _) = as_map(read)?;
    check_header(&header)?;
    Ok(header)
}

/// The content key a header's wrap holds, for `recipient` of KEM `kem` and the context `ctx` (rule 235's steps 3 to 5, rule 236's 2 to 4).
fn unwrap(recipient: &Recipient, kem: i64, ctx: &Map, header: &Map) -> Result<Secret<32>> {
    if header.get("kem").and_then(Value::as_int) != Some(kem) || array_of::<HASH_LEN>(header, "kid")? != *recipient.kid() {
        return Err(Code::WrongRecipient);
    }
    if header.get("ctx").and_then(Value::as_map) != Some(ctx) {
        return Err(Code::WrongContext);
    }
    let unwrapped = kem::open(recipient, bytes_of(header, "enc")?, &key_info(header)?, bytes_of(header, "wrap")?, None)?;
    Secret::<32>::copy_from(&unwrapped).map_err(|_| Code::OpenFailed)
}

/// The recipient a secret gives, once the header names the KEM expected: another KEM is `wrong_recipient` before the secret is read.
fn recipient_for(secret: &[u8], kem: i64, header: &Map) -> Result<Recipient> {
    if header.get("kem").and_then(Value::as_int) != Some(kem) {
        return Err(Code::WrongRecipient);
    }
    Recipient::derive(kem, secret)
}

/// The key a backup's header is wrapped again to (rule 235): a restore key's KEM and public key.
#[derive(Debug, Clone, Copy)]
pub struct RestoreTarget<'a> {
    /// The restore key's KEM id.
    pub kem: i64,
    /// The restore key's public key.
    pub public: &'a [u8],
}

/// Wraps a backup's content key again to a restore key (rule 235), as the person's Sylo does with the secret of the scope epoch the header
/// names: every member but the recipient's as it was. `backup` is the id it means to restore, from its own record.
///
/// # Errors
/// Rule 235's codes, in its order: [`Code::TooLarge`] and rule 48's for the header; [`Code::WrongBackup`]; [`Code::WrongRecipient`];
/// [`Code::WrongContext`]; [`Code::OpenFailed`]; then [`Code::UnknownKem`] and [`Code::InvalidKey`] for the restore key.
pub fn rewrap(
    secret: &[u8],
    kem: i64,
    ctx: &Map,
    header: &[u8],
    backup: &[u8; BACKUP_ID_LEN],
    to: RestoreTarget<'_>,
    random: &mut dyn Random,
) -> Result<Vec<u8>> {
    rewrap_drawn(secret, kem, ctx, header, backup, to, || Drawn::from(random))
}

/// [`rewrap`] with the new wrap's ephemeral seed given, as the vectors give it. Tests only (rule 17).
///
/// # Errors
/// As [`rewrap`], and [`Code::Internal`] for a seed that isn't 32 bytes.
#[cfg(any(test, feature = "test-inputs"))]
pub fn rewrap_with(secret: &[u8], kem: i64, ctx: &Map, header: &[u8], backup: &[u8; BACKUP_ID_LEN], to: RestoreTarget<'_>, ikm_e: &[u8]) -> Result<Vec<u8>> {
    rewrap_drawn(secret, kem, ctx, header, backup, to, || Ok(Drawn::given(Secret::copy_from(ikm_e)?)))
}

fn rewrap_drawn(
    secret: &[u8],
    kem: i64,
    ctx: &Map,
    header: &[u8],
    backup: &[u8; BACKUP_ID_LEN],
    to: RestoreTarget<'_>,
    ephemeral: impl FnOnce() -> Result<Drawn<32>>,
) -> Result<Vec<u8>> {
    let header = read_given_header(header)?;
    if array_of::<BACKUP_ID_LEN>(&header, "backup")? != *backup {
        return Err(Code::WrongBackup);
    }
    let key = unwrap(&recipient_for(secret, kem, &header)?, kem, ctx, &header)?;
    check_kem(to.kem)?;
    wrapped(to.kem, to.public, header.without(&RECIPIENT), &key, ephemeral()?)
}

/// The id a backup's header names, once the header is read as rule 235's step 1 reads one.
///
/// # Errors
/// [`Code::TooLarge`] and rule 48's codes for the header.
pub fn backup_of(header: &[u8]) -> Result<([u8; BACKUP_ID_LEN], u16, [u8; HASH_LEN])> {
    let header = read_given_header(header)?;
    let kem = u16::try_from(header.get("kem").and_then(Value::as_int).ok_or(Code::Internal)?).map_err(|_| Code::Internal)?;
    Ok((array_of(&header, "backup")?, kem, array_of(&header, "kid")?))
}

/// The KEM and key id of the recipient a whole backup's own header names, read from its first bytes as rule 236's step 1 reads it: where a
/// holder of several epochs' secrets finds the one to open it with.
///
/// # Errors
/// Rule 48's codes for the header.
pub fn recipient_of(data: &[u8]) -> Result<(u16, [u8; HASH_LEN])> {
    OwnHeader::read(data, More::No)?.ok_or(Code::Internal)?.recipient()
}

/// A backup's own header, read from its first bytes as they stream in (rule 236's step 1), before the secret to open it is chosen: a package's
/// part names the epoch of `core` it is sealed to there (crypto objects spec, rules 282 and 288).
#[derive(Debug)]
pub struct OwnHeader {
    header: Map,
    used: usize,
}

impl OwnHeader {
    /// The header from the backup's first bytes: `None` while it isn't whole and more bytes may follow, so a backup's bytes cut anywhere
    /// read as the whole ones do.
    ///
    /// # Errors
    /// [`Code::TooLarge`] and rule 48's codes for the header; [`Code::Malformed`] for bytes that end within it when no more follow.
    pub fn read(data: &[u8], more: More) -> Result<Option<Self>> {
        Ok(read_own_header(data, more)?.map(|(header, used)| Self { header, used }))
    }

    /// How many of the backup's bytes the header takes: its first segment starts after them.
    pub fn len(&self) -> usize {
        self.used
    }

    /// Whether the header takes no bytes, which a read header never does.
    pub fn is_empty(&self) -> bool {
        self.used == 0
    }

    /// The KEM and key id of the recipient it names.
    ///
    /// # Errors
    /// [`Code::Internal`] only for a header that wasn't checked, which [`OwnHeader::read`] never gives.
    pub fn recipient(&self) -> Result<(u16, [u8; HASH_LEN])> {
        let kem = u16::try_from(self.header.get("kem").and_then(Value::as_int).ok_or(Code::Internal)?).map_err(|_| Code::Internal)?;
        Ok((kem, array_of(&self.header, "kid")?))
    }

    /// The opener of the backup's segments, which follow the header, with the secret of the recipient expected, the KEM expected and the
    /// context expected (rule 236's steps 2 to 4).
    ///
    /// # Errors
    /// [`Code::WrongRecipient`]; [`Code::WrongContext`]; [`Code::OpenFailed`].
    pub fn opener(&self, secret: &[u8], kem: i64, ctx: &Map) -> Result<BackupOpener> {
        let key = unwrap(&recipient_for(secret, kem, &self.header)?, kem, ctx, &self.header)?;
        Ok(BackupOpener { key, backup: array_of(&self.header, "backup")?, given: None, stage: Stage::Segments, buffer: Vec::new(), next: 0 })
    }
}

/// The box's one-time key for one restore (rule 234): a recipient whose secret lives here alone and goes when this drops.
pub struct RestoreKey {
    recipient: Recipient,
}

impl core::fmt::Debug for RestoreKey {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.debug_struct("RestoreKey").field("kid", self.recipient.kid()).finish_non_exhaustive()
    }
}

impl RestoreKey {
    /// A new restore key, its secret from `random` (rule 17).
    ///
    /// # Errors
    /// [`Code::Internal`] if `random` fails.
    pub fn generate(random: &mut dyn Random) -> Result<Self> {
        let mut secret = Secret::<32>::zeroed();
        random.fill(secret.expose_mut())?;
        Ok(Self { recipient: Recipient::derive(KEM_X25519.into(), secret.expose())? })
    }

    /// The restore key a given secret makes, as tests give one. Tests only (rule 17).
    ///
    /// # Errors
    /// [`Code::Internal`] for a secret that isn't 32 bytes.
    #[cfg(any(test, feature = "test-inputs"))]
    pub fn from_secret(secret: &[u8]) -> Result<Self> {
        Ok(Self { recipient: Recipient::derive(KEM_X25519.into(), secret)? })
    }

    /// A restore key's KEM id: `32` in this version (rule 234).
    pub const KEM: u16 = KEM_X25519;

    /// The public key the person's Sylo wraps a backup's key to.
    pub fn public(&self) -> &[u8; kem::PUBLIC_LEN] {
        self.recipient.public()
    }

    /// The key id a header wrapped to it names in `kid` (rule 12).
    pub fn kid(&self) -> &[u8; HASH_LEN] {
        self.recipient.kid()
    }

    /// Opens the header the person's Sylo wrapped again for this key (rule 236's steps 1 to 4), expecting `ctx`, and gives the opener the
    /// backup's bytes then stream through, its own header first.
    ///
    /// # Errors
    /// [`Code::TooLarge`] and rule 48's codes for the header; [`Code::WrongRecipient`]; [`Code::WrongContext`]; [`Code::OpenFailed`].
    pub fn open(&self, header: &[u8], ctx: &Map) -> Result<BackupOpener> {
        BackupOpener::given(&self.recipient, KEM_X25519.into(), ctx, header)
    }
}

/// Where an opener is in a backup's bytes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Stage {
    /// Before the backup's own header, which must match the header given apart.
    Header,
    /// Between or within segments.
    Segments,
    /// After the last segment.
    Ended,
    /// Refused: every later call gives the same code.
    Refused(Code),
}

/// A backup opening as its bytes stream in (rule 236), from its content key: it gives each segment's bytes as it opens and keeps at most one
/// sealed segment unread. The bytes it gave are the backup's only once [`BackupOpener::finish`] says it ended; after a refusal, none are.
pub struct BackupOpener {
    key: Secret<32>,
    backup: [u8; BACKUP_ID_LEN],
    /// The header given apart, but its recipient's members, which the backup's own must equal; taken once it does.
    given: Option<Map>,
    stage: Stage,
    buffer: Vec<u8>,
    next: u64,
}

impl core::fmt::Debug for BackupOpener {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.debug_struct("BackupOpener").field("backup", &self.backup).field("stage", &self.stage).field("next", &self.next).finish_non_exhaustive()
    }
}

impl BackupOpener {
    fn given(recipient: &Recipient, kem: i64, ctx: &Map, header: &[u8]) -> Result<Self> {
        let header = read_given_header(header)?;
        let key = unwrap(recipient, kem, ctx, &header)?;
        let backup = array_of(&header, "backup")?;
        Ok(Self { key, backup, given: Some(header.without(&RECIPIENT)), stage: Stage::Header, buffer: Vec::new(), next: 0 })
    }

    /// The backup's id.
    pub fn backup(&self) -> &[u8; BACKUP_ID_LEN] {
        &self.backup
    }

    /// How many segments it opened.
    pub fn segments(&self) -> u64 {
        self.next
    }

    /// Whether its last segment has opened.
    pub fn ended(&self) -> bool {
        self.stage == Stage::Ended
    }

    /// Takes the next of the backup's bytes, cut anywhere, and gives the bytes of every segment they complete, in order.
    ///
    /// # Errors
    /// Rule 236's codes, in its order, as the bytes reach each check: for the backup's own header, [`Code::TooLarge`], rule 48's codes and
    /// [`Code::WrongBackup`]; for each segment, [`Code::TooLarge`], [`Code::Malformed`], [`Code::NonCanonical`], [`Code::InvalidObject`],
    /// [`Code::WrongBackup`], [`Code::OutOfOrder`] and [`Code::OpenFailed`]; [`Code::Malformed`] for bytes after the last. Once it refuses,
    /// every later call refuses with the same code.
    pub fn push(&mut self, bytes: &[u8]) -> Result<Vec<u8>> {
        if let Stage::Refused(code) = self.stage {
            return Err(code);
        }
        self.buffer.extend_from_slice(bytes);
        let taken = self.take();
        if let Err(code) = taken {
            self.refuse(code);
        }
        taken
    }

    /// Says whether the bytes it was given are the whole backup, and gives its id and how many segments it holds.
    ///
    /// # Errors
    /// [`Code::Malformed`] for bytes that end within the backup's own header (rule 33); [`Code::Truncated`] for bytes that end before its last
    /// segment does; a refusal [`BackupOpener::push`] gave.
    pub fn finish(&mut self) -> Result<([u8; BACKUP_ID_LEN], u64)> {
        match self.stage {
            Stage::Ended => Ok((self.backup, self.next)),
            Stage::Refused(code) => Err(code),
            Stage::Header => Err(self.refuse(Code::Malformed)),
            Stage::Segments => Err(self.refuse(Code::Truncated)),
        }
    }

    fn refuse(&mut self, code: Code) -> Code {
        self.stage = Stage::Refused(code);
        self.buffer.clear();
        code
    }

    fn take(&mut self) -> Result<Vec<u8>> {
        let mut out = Vec::new();
        loop {
            match self.stage {
                Stage::Header => {
                    let Some((header, used)) = read_own_header(&self.buffer, More::May)? else {
                        return Ok(out);
                    };
                    if self.given.take().is_none_or(|given| given != header.without(&RECIPIENT)) {
                        return Err(Code::WrongBackup);
                    }
                    self.buffer.drain(..used);
                    self.stage = Stage::Segments;
                }
                Stage::Segments => {
                    if self.buffer.is_empty() {
                        return Ok(out);
                    }
                    let Some((segment, used)) = read_limited(&self.buffer, SEGMENT_LIMIT, More::May, Code::Truncated)? else {
                        return Ok(out);
                    };
                    let mark = self.open_segment(&segment, &mut out)?;
                    self.buffer.drain(..used);
                    if mark == Mark::Last {
                        self.stage = Stage::Ended;
                    }
                }
                Stage::Ended => return if self.buffer.is_empty() { Ok(out) } else { Err(Code::Malformed) },
                Stage::Refused(code) => return Err(code),
            }
        }
    }

    /// Checks and opens one sealed segment (rule 236's step 6), appending its bytes to `out`; gives whether it is the last.
    fn open_segment(&mut self, segment: &Map, out: &mut Vec<u8>) -> Result<Mark> {
        members(segment, &["backup", "i", "box"], &["last"])?;
        invalid(is_bytes(segment.get("backup"), BACKUP_ID_LEN) && is_int(segment.get("i"), 0, MAX_U32))?;
        let mark = match segment.get("last") {
            None => Mark::Inner,
            Some(Value::Bool(true)) => Mark::Last,
            Some(_) => return Err(Code::InvalidObject),
        };
        let fewest = match mark {
            Mark::Inner => BOX_TAG_LEN.checked_add(1).ok_or(Code::Internal)?,
            Mark::Last => BOX_TAG_LEN,
        };
        invalid(is_bytes_in(segment.get("box"), fewest, SEGMENT_MAX.checked_add(BOX_TAG_LEN).ok_or(Code::Internal)?))?;
        if array_of::<BACKUP_ID_LEN>(segment, "backup")? != self.backup {
            return Err(Code::WrongBackup);
        }
        if u64_of(segment, "i")? != self.next {
            return Err(Code::OutOfOrder);
        }
        let boxed = bytes_of(segment, "box")?;
        let (sealed, tag) = boxed.split_at_checked(boxed.len().saturating_sub(BOX_TAG_LEN)).ok_or(Code::Internal)?;
        let tag = Tag::try_from(tag).map_err(|_| Code::OpenFailed)?;
        let mut opened = Zeroizing::new(sealed.to_vec());
        cipher(&self.key)?
            .decrypt_inout_detached(&segment_nonce(self.next), &segment_aad(&self.backup, self.next, mark)?, opened.as_mut_slice().into(), &tag)
            .map_err(|_| Code::OpenFailed)?;
        out.extend_from_slice(&opened);
        self.next = self.next.checked_add(1).ok_or(Code::Internal)?;
        Ok(mark)
    }
}

/// What an opened backup gives (rule 236).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OpenedBackup {
    /// The backup's id.
    pub backup: [u8; BACKUP_ID_LEN],
    /// The segments' bytes, joined in order.
    pub data: Vec<u8>,
    /// How many segments it holds.
    pub segments: u64,
}

/// Opens a whole backup (rule 236) with the secret of the recipient expected, the KEM expected and the context expected: with `given`, the
/// header wrapped again for a restore key whose secret `secret` is, which the backup's own must match, as the box opens one; without, the
/// backup's own header, as a holder of the scope's secret opens one. Nothing of the backup is given unless all of it opened.
///
/// # Errors
/// Rule 236's codes, in its order.
pub fn open_backup(secret: &[u8], kem: i64, ctx: &Map, given: Option<&[u8]>, data: &[u8]) -> Result<OpenedBackup> {
    let (mut opener, rest) = if let Some(header) = given {
        let decoded = read_given_header(header)?;
        (BackupOpener::given(&recipient_for(secret, kem, &decoded)?, kem, ctx, header)?, data)
    } else {
        let header = OwnHeader::read(data, More::No)?.ok_or(Code::Internal)?;
        (header.opener(secret, kem, ctx)?, data.get(header.len()..).ok_or(Code::Internal)?)
    };
    let restored = opener.push(rest)?;
    let (backup, segments) = opener.finish()?;
    Ok(OpenedBackup { backup, data: restored, segments })
}
