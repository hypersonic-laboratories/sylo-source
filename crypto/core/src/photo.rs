//! The photo a person shows the people they linked with (people spec 1.7, rules 61 and 62): a clean JPEG, the canonical CBOR map that holds it,
//! and the box it travels in, sealed under the pair's contact key (rule 54) as a contact card's is, with tags of its own, so neither box
//! ever opens as the other.
//!
//! A picture comes from another person and is hostile until shown otherwise. [`clean`] walks the segments of a JPEG without decoding it: it
//! keeps the tables, the frame and the one scan a baseline decoder needs, drops every application and comment segment and whatever follows
//! the end, and refuses anything else. A box is sealed, and opened, only around a picture that is already clean.

use alloc::vec::Vec;

use chacha20poly1305::aead::{AeadInOut as _, KeyInit as _};
use chacha20poly1305::{ChaCha20Poly1305, Nonce, Tag as AeadTag};
use zeroize::Zeroizing;

use crate::cbor::{self, MAX_INT, Map, Value};
use crate::contact::{KEY_LEN, MAX_REV, N_LEN, NO_READER};
use crate::error::{Code, Result};
use crate::hash::{self, HASH_LEN, Tag};
use crate::invite::{ACCOUNT_LEN, ID_LEN};
use crate::random::Random;
use crate::secret::Secret;

/// The most bytes a photo's clean JPEG may have (rule 61).
pub const JPEG_LIMIT: usize = 16_384;
/// The most bytes a photo box may have (rule 62).
pub const BOX_LIMIT: usize = 16_896;
/// The most bytes [`clean`] reads (rule 61).
pub const PICTURE_LIMIT: usize = 1_048_576;
/// The largest width and height of a photo, in pixels (rule 61).
pub const SIDE_LIMIT: u16 = 512;

/// The most blocks in one unit of a scan of three components (rule 61).
const UNIT_LIMIT: u8 = 10;

const REQUIRED: [&str; 5] = ["at", "rev", "to", "from", "v"];

/// The markers a clean JPEG has, by their second byte (ITU-T T.81, table B.1), and those [`clean`] drops.
mod marker {
    pub(super) const SOF0: u8 = 0xc0;
    pub(super) const DHT: u8 = 0xc4;
    pub(super) const RST0: u8 = 0xd0;
    pub(super) const SOI: u8 = 0xd8;
    pub(super) const EOI: u8 = 0xd9;
    pub(super) const SOS: u8 = 0xda;
    pub(super) const DQT: u8 = 0xdb;
    pub(super) const DRI: u8 = 0xdd;
    pub(super) const APP0: u8 = 0xe0;
    pub(super) const APP15: u8 = 0xef;
    pub(super) const COM: u8 = 0xfe;
}

/// What is left of some bytes as they are read.
struct Reader<'a>(&'a [u8]);

impl<'a> Reader<'a> {
    fn byte(&mut self) -> Option<u8> {
        let (first, rest) = self.0.split_first()?;
        self.0 = rest;
        Some(*first)
    }

    fn take(&mut self, count: usize) -> Option<&'a [u8]> {
        let (taken, rest) = self.0.split_at_checked(count)?;
        self.0 = rest;
        Some(taken)
    }

    /// The next marker's second byte, past any fill bytes (`FF`) before it, which are so not kept.
    fn marker(&mut self) -> Option<u8> {
        if self.byte()? != 0xff {
            return None;
        }
        loop {
            match self.byte()? {
                0xff => {}
                code => return Some(code),
            }
        }
    }

    /// A segment's payload, after its length of two bytes, which counts itself.
    fn segment(&mut self) -> Option<&'a [u8]> {
        let length: [u8; 2] = self.take(2)?.try_into().ok()?;
        self.take(usize::from(u16::from_be_bytes(length)).checked_sub(2)?)
    }

    /// The scan's entropy-coded bytes, at least one, up to the first `FF` that begins neither a stuffed byte (`FF 00`) nor, under an
    /// `interval` that isn't 0, the restart marker whose turn it is.
    fn scan(&mut self, interval: u16) -> Option<&'a [u8]> {
        let whole = self.0;
        let (mut at, mut turn) = (0usize, 0u8);
        loop {
            let next = at.checked_add(1)?;
            if *whole.get(at)? != 0xff {
                at = next;
                continue;
            }
            match *whole.get(next)? {
                0 => {}
                code if interval != 0 && code == marker::RST0 | turn => turn = turn.wrapping_add(1) & 7,
                _ if at > 0 => return self.take(at),
                _ => return None,
            }
            at = at.checked_add(2)?;
        }
    }
}

/// One component of a frame: its id and the quantization table it names.
struct Component {
    id: u8,
    table: u8,
}

/// The tables given so far, a bit for each id: quantization, and Huffman by class.
#[derive(Default)]
struct Tables {
    quantization: u8,
    huffman: [u8; 2],
}

const fn bit(id: u8) -> u8 {
    1 << (id & 7)
}

impl Tables {
    /// One or more quantization tables of 8-bit entries, ids 0 to 3, no entry 0.
    fn quantize(&mut self, payload: &[u8]) -> Option<()> {
        let mut reader = Reader(payload);
        loop {
            let id = reader.byte()?;
            if id > 3 || reader.take(64)?.contains(&0) {
                return None;
            }
            self.quantization |= bit(id);
            if reader.0.is_empty() {
                return Some(());
            }
        }
    }

    /// One or more Huffman tables, classes and ids 0 or 1, of 1 to 256 symbols whose counts don't over-fill the code.
    fn huffman(&mut self, payload: &[u8]) -> Option<()> {
        let mut reader = Reader(payload);
        loop {
            let named = reader.byte()?;
            let (class, id) = (named >> 4, named & 15);
            let (mut left, mut symbols) = (1usize, 0usize);
            for count in reader.take(16)? {
                left = left.checked_mul(2)?.checked_sub(usize::from(*count))?;
                symbols = symbols.checked_add(usize::from(*count))?;
            }
            if id > 1 || !(1..=256).contains(&symbols) {
                return None;
            }
            reader.take(symbols)?;
            *self.huffman.get_mut(usize::from(class))? |= bit(id);
            if reader.0.is_empty() {
                return Some(());
            }
        }
    }
}

/// The components of a frame header rule 61 takes: 8 bits a sample, sides of 1 to 512, one or three components of different ids, each with
/// sampling factors of 1 to 4 and a table id of 0 to 3, and at most ten blocks to a unit where there are three.
fn frame_of(payload: &[u8]) -> Option<Vec<Component>> {
    let mut reader = Reader(payload);
    let precision = reader.byte()?;
    let sides = [reader.take(2)?, reader.take(2)?];
    let count = usize::from(reader.byte()?);
    let sized = sides.iter().all(|side| <[u8; 2]>::try_from(*side).is_ok_and(|side| (1..=SIDE_LIMIT).contains(&u16::from_be_bytes(side))));
    if precision != 8 || !sized || !matches!(count, 1 | 3) {
        return None;
    }
    let mut components: Vec<Component> = Vec::with_capacity(count);
    let mut blocks = 0u8;
    for _ in 0..count {
        let (id, sampling, table) = (reader.byte()?, reader.byte()?, reader.byte()?);
        let (across, down) = (sampling >> 4, sampling & 15);
        let factors = (1..=4).contains(&across) && (1..=4).contains(&down);
        blocks = blocks.checked_add(across.checked_mul(down)?)?;
        if !factors || table > 3 || components.iter().any(|each| each.id == id) {
            return None;
        }
        components.push(Component { id, table });
    }
    // T.81 allows ten blocks in a unit of an interleaved scan; a scan of one component has a unit of one, whatever its factors.
    (reader.0.is_empty() && (count == 1 || blocks <= UNIT_LIMIT)).then_some(components)
}

/// Reads a scan header that names every component of `frame` once, in its order, with tables given before it, over the whole baseline range.
fn scan_of(header: &[u8], frame: &[Component], tables: &Tables) -> Option<()> {
    let mut reader = Reader(header);
    if usize::from(reader.byte()?) != frame.len() {
        return None;
    }
    for component in frame {
        let (id, named) = (reader.byte()?, reader.byte()?);
        let coded = [named >> 4, named & 15].iter().zip(tables.huffman).all(|(table, given)| *table <= 1 && given & bit(*table) != 0);
        if id != component.id || !coded || tables.quantization & bit(component.table) == 0 {
            return None;
        }
    }
    (reader.0 == [0, 63, 0]).then_some(())
}

/// Appends a segment: its marker, its length and its payload.
fn put(out: &mut Vec<u8>, code: u8, payload: &[u8]) -> Option<()> {
    let length = u16::try_from(payload.len().checked_add(2)?).ok()?;
    out.extend_from_slice(&[0xff, code]);
    out.extend_from_slice(&length.to_be_bytes());
    out.extend_from_slice(payload);
    Some(())
}

fn cleaned(picture: &[u8]) -> Option<Vec<u8>> {
    let mut reader = Reader(picture);
    if reader.take(2)? != [0xff, marker::SOI] {
        return None;
    }
    let mut out = Vec::with_capacity(picture.len());
    out.extend_from_slice(&[0xff, marker::SOI]);
    let mut frame: Option<Vec<Component>> = None;
    let mut tables = Tables::default();
    let mut interval = 0u16;
    loop {
        let code = reader.marker()?;
        let payload = match code {
            marker::APP0..=marker::APP15 | marker::COM | marker::DQT | marker::DHT | marker::DRI | marker::SOF0 | marker::SOS => reader.segment()?,
            _ => return None,
        };
        match code {
            marker::DQT => tables.quantize(payload)?,
            marker::DHT => tables.huffman(payload)?,
            marker::DRI => interval = u16::from_be_bytes(payload.try_into().ok()?),
            marker::SOF0 if frame.is_none() => frame = Some(frame_of(payload)?),
            marker::SOF0 => return None,
            marker::SOS => {
                scan_of(payload, frame.as_deref()?, &tables)?;
                put(&mut out, code, payload)?;
                out.extend_from_slice(reader.scan(interval)?);
                if reader.marker()? != marker::EOI {
                    return None;
                }
                out.extend_from_slice(&[0xff, marker::EOI]);
                return Some(out);
            }
            // an application segment or a comment: read past, and left out
            _ => continue,
        }
        put(&mut out, code, payload)?;
    }
}

/// The clean JPEG of a picture (rule 61, operation `clean_photo`): the same picture as its tables, frame and one scan alone. Nothing is
/// decoded, so it says the bytes have the form of rule 61, not that they show anything. It may be longer than [`JPEG_LIMIT`]: the device
/// then lowers the quality and asks again.
///
/// # Errors
/// [`Code::MalformedPhoto`] for a picture that isn't one rule 61 takes, or over [`PICTURE_LIMIT`].
pub fn clean(picture: &[u8]) -> Result<Vec<u8>> {
    if picture.len() > PICTURE_LIMIT {
        return Err(Code::MalformedPhoto);
    }
    cleaned(picture).ok_or(Code::MalformedPhoto)
}

/// Whether `jpeg` is already the clean JPEG it would be made into, of 1 to 16384 bytes.
fn is_clean(jpeg: &[u8]) -> bool {
    jpeg.len() <= JPEG_LIMIT && cleaned(jpeg).is_some_and(|clean| clean == jpeg)
}

/// A contact photo (rule 61). `Debug` shows who wrote it, for whom, its `rev` and whether it holds a picture, never the picture.
#[derive(Clone, PartialEq, Eq)]
pub struct ContactPhoto {
    /// The writer's account id.
    pub from: [u8; ACCOUNT_LEN],
    /// The reader's account id.
    pub to: [u8; ACCOUNT_LEN],
    /// From 1, higher with each later photo of that writer to that reader under one key; apart from the card's.
    pub rev: u64,
    /// The clean JPEG; none once the writer took their photo away.
    pub jpeg: Option<Vec<u8>>,
    /// When the writer made it, by its clock.
    pub at: u64,
}

impl core::fmt::Debug for ContactPhoto {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.debug_struct("ContactPhoto")
            .field("from", &self.from)
            .field("to", &self.to)
            .field("rev", &self.rev)
            .field("has_jpeg", &self.jpeg.is_some())
            .finish_non_exhaustive()
    }
}

impl ContactPhoto {
    fn check(&self) -> Result<()> {
        let shaped = (1..=MAX_REV).contains(&self.rev)
            && self.to != NO_READER
            && self.jpeg.as_deref().is_none_or(is_clean)
            && i64::try_from(self.at).is_ok_and(|at| at <= MAX_INT);
        if shaped { Ok(()) } else { Err(Code::MalformedPhoto) }
    }

    /// The photo's canonical CBOR (rule 61).
    ///
    /// # Errors
    /// [`Code::MalformedPhoto`] for a photo not of rule 61's shape.
    pub fn encode(&self) -> Result<Zeroizing<Vec<u8>>> {
        self.check()?;
        let int = |value: u64| i64::try_from(value).map(Value::Int).map_err(|_| Code::MalformedPhoto);
        let mut map = Map::new()
            .with("v", Value::Int(1))?
            .with("from", Value::bytes(&self.from))?
            .with("to", Value::bytes(&self.to))?
            .with("rev", int(self.rev)?)?
            .with("at", int(self.at)?)?;
        if let Some(jpeg) = &self.jpeg {
            map.insert("jpeg", Value::bytes(jpeg))?;
        }
        Ok(Zeroizing::new(cbor::encode(&Value::Map(map))?))
    }

    /// A photo from its encoding: canonical CBOR of exactly rule 61's members, each of its shape.
    ///
    /// # Errors
    /// [`Code::MalformedPhoto`] for anything else.
    pub fn decode(encoded: &[u8]) -> Result<Self> {
        let value = cbor::decode(encoded, BOX_LIMIT).map_err(|_| Code::MalformedPhoto)?;
        let map = value.as_map().ok_or(Code::MalformedPhoto)?;
        let listed = map.keys().all(|key| REQUIRED.contains(&key) || key == "jpeg");
        if !listed || !REQUIRED.iter().all(|name| map.contains(name)) || map.get("v").and_then(Value::as_int) != Some(1) {
            return Err(Code::MalformedPhoto);
        }
        let account = |name: &str| map.get(name).and_then(Value::as_bytes).and_then(|bytes| <[u8; ACCOUNT_LEN]>::try_from(bytes).ok());
        let count = |name: &str| map.get(name).and_then(Value::as_int).and_then(|int| u64::try_from(int).ok());
        let jpeg = match map.get("jpeg") {
            Some(value) => Some(value.as_bytes().ok_or(Code::MalformedPhoto)?.to_vec()),
            None => None,
        };
        let photo = Self {
            from: account("from").ok_or(Code::MalformedPhoto)?,
            to: account("to").ok_or(Code::MalformedPhoto)?,
            rev: count("rev").ok_or(Code::MalformedPhoto)?,
            jpeg,
            at: count("at").ok_or(Code::MalformedPhoto)?,
        };
        photo.check()?;
        Ok(photo)
    }
}

/// The contact key, the box's invite id and its `n` at their sizes, or `malformed_photo`.
fn sized<'a>(key: &'a [u8], invite: &'a [u8], n: &'a [u8]) -> Result<(&'a [u8], &'a [u8], &'a [u8])> {
    if key.len() != KEY_LEN || invite.len() != ID_LEN || n.len() != N_LEN {
        return Err(Code::MalformedPhoto);
    }
    Ok((key, invite, n))
}

/// The box's key `HKDF(contact key, T("sylo/v1/contact-photo", n))` and its associated data `T("sylo/v1/contact-photo-ad", from, to, invite,
/// rev)` (rule 62).
fn box_key_and_ad(key: &[u8], n: &[u8], from: &[u8], to: &[u8], invite: &[u8], rev: u64) -> Result<(ChaCha20Poly1305, Vec<u8>)> {
    let photo_key: Secret<HASH_LEN> = hash::hkdf(key, &hash::tagged(Tag::ContactPhoto, &[Value::bytes(n)])?)?;
    let cipher = ChaCha20Poly1305::new_from_slice(photo_key.expose()).map_err(|_| Code::Internal)?;
    let rev = i64::try_from(rev).map_err(|_| Code::MalformedPhoto)?;
    let ad = hash::tagged(Tag::ContactPhotoAd, &[Value::bytes(from), Value::bytes(to), Value::bytes(invite), Value::Int(rev)])?;
    Ok((cipher, ad))
}

/// [`seal`] with its `n` given, as the vectors give it. Tests only: a device draws `n` for every box, which [`seal`] does.
///
/// # Errors
/// As [`seal`], and [`Code::MalformedPhoto`] for an `n` that isn't 32 bytes.
#[cfg(any(test, feature = "test-inputs"))]
pub fn seal_with(key: &[u8], invite: &[u8], n: &[u8], photo: &ContactPhoto) -> Result<Vec<u8>> {
    sealed_box(key, invite, n, photo)
}

/// Seals `photo` under the contact `key` for the invite `invite` whose key it is (rule 62, operation `seal_contact_photo`): a box with 32
/// bytes `n` drawn for it alone.
///
/// # Errors
/// [`Code::MalformedPhoto`] for a key or an invite id of the wrong size, or a photo not of rule 61's shape; [`Code::Internal`] if `random`
/// fails.
pub fn seal(key: &[u8], invite: &[u8], photo: &ContactPhoto, random: &mut dyn Random) -> Result<Vec<u8>> {
    let mut n = [0u8; N_LEN];
    sized(key, invite, &n)?;
    random.fill(&mut n)?;
    sealed_box(key, invite, &n, photo)
}

fn sealed_box(key: &[u8], invite: &[u8], n: &[u8], photo: &ContactPhoto) -> Result<Vec<u8>> {
    let (key, invite, n) = sized(key, invite, n)?;
    let mut sealed = photo.encode()?;
    let (cipher, ad) = box_key_and_ad(key, n, &photo.from, &photo.to, invite, photo.rev)?;
    let tag = cipher.encrypt_inout_detached(&Nonce::default(), &ad, sealed.as_mut_slice().into()).map_err(|_| Code::Internal)?;
    let mut bytes = sealed.to_vec();
    bytes.extend_from_slice(&tag);
    let members = Map::new().with("v", Value::Int(1))?.with("n", Value::bytes(n))?.with("sealed", Value::bytes(&bytes))?;
    let encoded = cbor::encode(&Value::Map(members))?;
    if encoded.len() > BOX_LIMIT {
        return Err(Code::MalformedPhoto);
    }
    Ok(encoded)
}

/// Opens a photo box (rule 62, operation `open_contact_photo`) under the contact `key`, as the photo `from` wrote for `to` under the invite
/// `invite` at `rev`. It refuses with the first that applies: a key, an account id or an invite id of the wrong size, or a `rev` outside
/// 1 to 2^32 - 1, then the box over 16896 bytes, not canonical CBOR or not exactly `v` 1, `n` of 32 bytes and `sealed`: `malformed_photo`;
/// `sealed` that doesn't open: `bad_contact_photo`; what it opens to not a photo of rule 61: `malformed_photo`; its `from`, `to` or `rev`
/// not the ones given: `bad_contact_photo`.
///
/// # Errors
/// As above.
pub fn open(key: &[u8], sealed_box: &[u8], from: &[u8], to: &[u8], invite: &[u8], rev: u64) -> Result<ContactPhoto> {
    if key.len() != KEY_LEN || from.len() != ACCOUNT_LEN || to.len() != ACCOUNT_LEN || invite.len() != ID_LEN || !(1..=MAX_REV).contains(&rev) {
        return Err(Code::MalformedPhoto);
    }
    let value = cbor::decode(sealed_box, BOX_LIMIT).map_err(|_| Code::MalformedPhoto)?;
    let map = value.as_map().ok_or(Code::MalformedPhoto)?;
    let n = map.get("n").and_then(Value::as_bytes).filter(|n| n.len() == N_LEN);
    let sealed = map.get("sealed").and_then(Value::as_bytes);
    let (Some(n), Some(sealed), true, Some(1)) = (n, sealed, map.len() == 3, map.get("v").and_then(Value::as_int)) else {
        return Err(Code::MalformedPhoto);
    };
    let (cipher, ad) = box_key_and_ad(key, n, from, to, invite, rev)?;
    let at = sealed.len().checked_sub(16).ok_or(Code::BadContactPhoto)?;
    let (ciphertext, tag) = sealed.split_at(at);
    let tag = AeadTag::try_from(tag).map_err(|_| Code::BadContactPhoto)?;
    let mut plaintext = Zeroizing::new(ciphertext.to_vec());
    cipher.decrypt_inout_detached(&Nonce::default(), &ad, plaintext.as_mut_slice().into(), &tag).map_err(|_| Code::BadContactPhoto)?;
    let photo = ContactPhoto::decode(&plaintext)?;
    if photo.from.as_slice() != from || photo.to.as_slice() != to || photo.rev != rev {
        return Err(Code::BadContactPhoto);
    }
    Ok(photo)
}
