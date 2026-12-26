//! How one person shows themself to another they linked with (people spec 1.6, rules 33, 55 and 56): the contact card, a canonical CBOR map of
//! a name, a creature and perhaps a birthday, written by one account for one reader; the box it travels in, sealed under the pair's contact key
//! (rule 54) with ChaCha20-Poly1305 and bound to its writer, its reader, the invite whose key it is and its `rev`; and an account's safety code.
//!
//! The backend holds no contact key, so it can neither read nor make a box, nor pass one off as another writer's, for another reader, another
//! invite or another `rev`. A box's key comes from 32 bytes drawn for that box alone, so the nonce of 12 zero bytes never repeats under a key.

use alloc::string::String;
use alloc::vec::Vec;
use core::fmt::Write as _;

use chacha20poly1305::aead::{AeadInOut as _, KeyInit as _};
use chacha20poly1305::{ChaCha20Poly1305, Nonce, Tag as AeadTag};
use zeroize::Zeroizing;

use crate::cbor::{self, MAX_INT, Map, Value};
use crate::check::is_name_text;
use crate::error::{Code, Result};
use crate::hash::{self, HASH_LEN, Tag, sha256};
use crate::invite::{ACCOUNT_LEN, ID_LEN};
use crate::nfc::is_nfc;
use crate::random::Random;
use crate::secret::Secret;

/// The most bytes a box may have (rule 56).
pub const BOX_LIMIT: usize = 1024;
/// The length of a box's `n` (rule 56).
pub const N_LEN: usize = 32;
/// The length of a contact key (rule 54).
pub const KEY_LEN: usize = 32;
/// The most code points of a card's name (rule 55).
pub const NAME_MAX: usize = 64;
/// The largest `rev` (rule 55): 2^32 - 1.
pub const MAX_REV: u64 = 4_294_967_295;
/// The reader of an invite card, which is not known yet: 32 zero bytes (rule 55).
pub const NO_READER: [u8; ACCOUNT_LEN] = [0; ACCOUNT_LEN];
/// The creatures a device of 1.6 writes (rule 55). A reader takes any name, and draws one it doesn't know as the first.
pub const CREATURES: [&str; 6] = ["hedgehog", "fox", "bunny", "bear", "penguin", "owl"];
/// The length of a safety code (rule 33).
pub const SAFETY_CODE_LEN: usize = 32;

/// A card's members (rule 55), apart from `v`.
const REQUIRED: [&str; 7] = ["at", "rev", "to", "from", "name", "v", "creature"];
const OPTIONAL: [&str; 1] = ["birthday"];

/// A contact card (rule 55). `Debug` shows who wrote it, for whom and its `rev`, never the name, creature or birthday.
#[derive(Clone, PartialEq, Eq)]
pub struct ContactCard {
    /// The writer's account id.
    pub from: [u8; ACCOUNT_LEN],
    /// The reader's account id; [`NO_READER`] for an invite card.
    pub to: [u8; ACCOUNT_LEN],
    /// 0 for an invite card; from 1 for a contact card, higher with each later card of that writer to that reader under one key.
    pub rev: u64,
    /// The name the writer chose to be shown by: 1 to 64 code points in NFC, with none of the characters rule 55 refuses.
    pub name: String,
    /// The writer's creature: a name, as the crypto objects spec's Terms say.
    pub creature: String,
    /// `MM-DD`, or `YYYY-MM-DD`, when the writer shares it.
    pub birthday: Option<String>,
    /// When the writer made it, by its clock.
    pub at: u64,
}

impl core::fmt::Debug for ContactCard {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.debug_struct("ContactCard").field("from", &self.from).field("to", &self.to).field("rev", &self.rev).finish_non_exhaustive()
    }
}

/// Whether `c` is a `White_Space` character (Unicode's `PropList.txt`).
pub(crate) const fn is_white_space(c: char) -> bool {
    matches!(c, '\u{9}'..='\u{d}' | ' ' | '\u{85}' | '\u{a0}' | '\u{1680}' | '\u{2000}'..='\u{200a}' | '\u{2028}' | '\u{2029}' | '\u{202f}' | '\u{205f}' | '\u{3000}')
}

/// Whether a name may not hold `c` (rule 55): a control character, a direction mark, embedding, override or isolate, a zero-width or
/// invisible joiner, or a line or paragraph separator.
const fn is_refused(c: char) -> bool {
    matches!(
        c,
        '\u{0}'..='\u{1f}'
            | '\u{7f}'..='\u{9f}'
            | '\u{61c}'
            | '\u{200e}'
            | '\u{200f}'
            | '\u{202a}'..='\u{202e}'
            | '\u{2066}'..='\u{2069}'
            | '\u{200b}'..='\u{200d}'
            | '\u{2060}'
            | '\u{feff}'
            | '\u{2028}'
            | '\u{2029}'
    )
}

/// A name of rule 55: 1 to 64 code points, none refused, neither starting nor ending with `White_Space`, in NFC.
pub(crate) fn is_card_name(name: &str) -> bool {
    let count = name.chars().count();
    (1..=NAME_MAX).contains(&count)
        && !name.chars().any(is_refused)
        && !name.chars().next().is_some_and(is_white_space)
        && !name.chars().next_back().is_some_and(is_white_space)
        && is_nfc(name)
}

/// `count` ASCII digits at the start of `text`, as a number, and what follows them.
fn digits(text: &str, count: usize) -> Option<(u32, &str)> {
    let (number, rest) = (text.get(..count)?, text.get(count..)?);
    if !number.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    Some((number.parse().ok()?, rest))
}

/// A birthday of rule 55: `MM-DD` read as in a leap year, or `YYYY-MM-DD` with a year from 0001 to 9999, a day of the Gregorian calendar.
fn is_birthday(text: &str) -> bool {
    let (year, rest) = match text.len() {
        5 => (None, text),
        10 => match digits(text, 4).and_then(|(year, rest)| Some((year, rest.strip_prefix('-')?))) {
            Some((year, rest)) if year >= 1 => (Some(year), rest),
            _ => return false,
        },
        _ => return false,
    };
    let Some((month, rest)) = digits(rest, 2) else { return false };
    let Some((day, "")) = rest.strip_prefix('-').and_then(|rest| digits(rest, 2)) else { return false };
    let leap = year.is_none_or(|year| (year.is_multiple_of(4) && !year.is_multiple_of(100)) || year.is_multiple_of(400));
    let last = match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 if leap => 29,
        2 => 28,
        _ => return false,
    };
    (1..=last).contains(&day)
}

impl ContactCard {
    /// Whether the card is of rule 55's shape. An invite card is the one of `rev` 0, and only it has no reader.
    fn check(&self) -> Result<()> {
        let shaped = self.rev <= MAX_REV
            && (self.rev == 0) == (self.to == NO_READER)
            && is_card_name(&self.name)
            && is_name_text(&self.creature)
            && self.birthday.as_deref().is_none_or(is_birthday)
            && i64::try_from(self.at).is_ok_and(|at| at <= MAX_INT);
        if shaped { Ok(()) } else { Err(Code::MalformedCard) }
    }

    /// The card's canonical CBOR (rule 55).
    ///
    /// # Errors
    /// [`Code::MalformedCard`] for a card not of rule 55's shape.
    pub fn encode(&self) -> Result<Zeroizing<Vec<u8>>> {
        self.check()?;
        let int = |value: u64| i64::try_from(value).map(Value::Int).map_err(|_| Code::MalformedCard);
        let mut map = Map::new()
            .with("v", Value::Int(1))?
            .with("from", Value::bytes(&self.from))?
            .with("to", Value::bytes(&self.to))?
            .with("rev", int(self.rev)?)?
            .with("name", Value::text(&self.name))?
            .with("creature", Value::text(&self.creature))?
            .with("at", int(self.at)?)?;
        if let Some(birthday) = &self.birthday {
            map.insert("birthday", Value::text(birthday))?;
        }
        Ok(Zeroizing::new(cbor::encode(&Value::Map(map))?))
    }

    /// A card from its encoding: canonical CBOR of exactly rule 55's members, each of its shape.
    ///
    /// # Errors
    /// [`Code::MalformedCard`] for anything else.
    pub fn decode(encoded: &[u8]) -> Result<Self> {
        let value = cbor::decode(encoded, BOX_LIMIT).map_err(|_| Code::MalformedCard)?;
        let map = value.as_map().ok_or(Code::MalformedCard)?;
        let listed = map.keys().all(|key| REQUIRED.contains(&key) || OPTIONAL.contains(&key));
        if !listed || !REQUIRED.iter().all(|name| map.contains(name)) || map.get("v").and_then(Value::as_int) != Some(1) {
            return Err(Code::MalformedCard);
        }
        let account = |name: &str| map.get(name).and_then(Value::as_bytes).and_then(|bytes| <[u8; ACCOUNT_LEN]>::try_from(bytes).ok());
        let text = |name: &str| map.get(name).and_then(Value::as_text).map(String::from);
        let count = |name: &str| map.get(name).and_then(Value::as_int).and_then(|int| u64::try_from(int).ok());
        let birthday = match map.get("birthday") {
            Some(value) => Some(value.as_text().map(String::from).ok_or(Code::MalformedCard)?),
            None => None,
        };
        let card = Self {
            from: account("from").ok_or(Code::MalformedCard)?,
            to: account("to").ok_or(Code::MalformedCard)?,
            rev: count("rev").ok_or(Code::MalformedCard)?,
            name: text("name").ok_or(Code::MalformedCard)?,
            creature: text("creature").ok_or(Code::MalformedCard)?,
            birthday,
            at: count("at").ok_or(Code::MalformedCard)?,
        };
        card.check()?;
        Ok(card)
    }
}

/// The contact key, the box's invite id and its `n` at their sizes, or `malformed_card`.
fn sized<'a>(key: &'a [u8], invite: &'a [u8], n: &'a [u8]) -> Result<(&'a [u8], &'a [u8], &'a [u8])> {
    if key.len() != KEY_LEN || invite.len() != ID_LEN || n.len() != N_LEN {
        return Err(Code::MalformedCard);
    }
    Ok((key, invite, n))
}

/// The box's key `HKDF(contact key, T("sylo/v1/contact-card", n))` and its associated data `T("sylo/v1/contact-card-ad", from, to, invite,
/// rev)` (rule 56).
fn box_key_and_ad(key: &[u8], n: &[u8], from: &[u8], to: &[u8], invite: &[u8], rev: u64) -> Result<(ChaCha20Poly1305, Vec<u8>)> {
    let card_key: Secret<HASH_LEN> = hash::hkdf(key, &hash::tagged(Tag::ContactCard, &[Value::bytes(n)])?)?;
    let cipher = ChaCha20Poly1305::new_from_slice(card_key.expose()).map_err(|_| Code::Internal)?;
    let rev = i64::try_from(rev).map_err(|_| Code::MalformedCard)?;
    let ad = hash::tagged(Tag::ContactCardAd, &[Value::bytes(from), Value::bytes(to), Value::bytes(invite), Value::Int(rev)])?;
    Ok((cipher, ad))
}

/// [`seal`] with its `n` given, as the vectors give it (rule 56's operation `seal_contact_card` takes it as an input). Tests only: a device
/// draws `n` for every box, which [`seal`] does.
///
/// # Errors
/// As [`seal`], and [`Code::MalformedCard`] for an `n` that isn't 32 bytes.
#[cfg(any(test, feature = "test-inputs"))]
pub fn seal_with(key: &[u8], invite: &[u8], n: &[u8], card: &ContactCard) -> Result<Vec<u8>> {
    sealed_box(key, invite, n, card)
}

/// Seals `card` under the contact `key` for the invite `invite` whose key it is (rule 56, operation `seal_contact_card`): a box with 32
/// bytes `n` drawn for it alone.
///
/// # Errors
/// [`Code::MalformedCard`] for a key or an invite id of the wrong size, or a card not of rule 55's shape; [`Code::Internal`] if `random`
/// fails.
pub fn seal(key: &[u8], invite: &[u8], card: &ContactCard, random: &mut dyn Random) -> Result<Vec<u8>> {
    let mut n = [0u8; N_LEN];
    sized(key, invite, &n)?;
    random.fill(&mut n)?;
    sealed_box(key, invite, &n, card)
}

fn sealed_box(key: &[u8], invite: &[u8], n: &[u8], card: &ContactCard) -> Result<Vec<u8>> {
    let (key, invite, n) = sized(key, invite, n)?;
    let mut sealed = card.encode()?;
    let (cipher, ad) = box_key_and_ad(key, n, &card.from, &card.to, invite, card.rev)?;
    let tag = cipher.encrypt_inout_detached(&Nonce::default(), &ad, sealed.as_mut_slice().into()).map_err(|_| Code::Internal)?;
    let mut bytes = sealed.to_vec();
    bytes.extend_from_slice(&tag);
    let members = Map::new().with("v", Value::Int(1))?.with("n", Value::bytes(n))?.with("sealed", Value::bytes(&bytes))?;
    let encoded = cbor::encode(&Value::Map(members))?;
    if encoded.len() > BOX_LIMIT {
        return Err(Code::MalformedCard);
    }
    Ok(encoded)
}

/// Opens a box (rule 56, operation `open_contact_card`) under the contact `key`, as the card `from` wrote for `to` under the invite `invite`
/// at `rev`: `to` 32 zero bytes and `rev` 0 for an invite card. It refuses with the first that applies: a key, an account id or an invite id
/// of the wrong size, or a `rev` past 2^32 - 1, then the box over 1024 bytes, not canonical CBOR or not exactly `v` 1, `n` of 32 bytes and
/// `sealed`: `malformed_card`; `sealed` that doesn't open: `bad_contact_card`; what it opens to not a card of rule 55: `malformed_card`; its
/// `from`, `to` or `rev` not the ones given: `bad_contact_card`.
///
/// A reader keeps, for each writer and contact key, the highest `rev` it opened; that is the caller's.
///
/// # Errors
/// As above.
pub fn open(key: &[u8], sealed_box: &[u8], from: &[u8], to: &[u8], invite: &[u8], rev: u64) -> Result<ContactCard> {
    if key.len() != KEY_LEN || from.len() != ACCOUNT_LEN || to.len() != ACCOUNT_LEN || invite.len() != ID_LEN || rev > MAX_REV {
        return Err(Code::MalformedCard);
    }
    let value = cbor::decode(sealed_box, BOX_LIMIT).map_err(|_| Code::MalformedCard)?;
    let map = value.as_map().ok_or(Code::MalformedCard)?;
    let n = map.get("n").and_then(Value::as_bytes).filter(|n| n.len() == N_LEN);
    let sealed = map.get("sealed").and_then(Value::as_bytes);
    let (Some(n), Some(sealed), true, Some(1)) = (n, sealed, map.len() == 3, map.get("v").and_then(Value::as_int)) else {
        return Err(Code::MalformedCard);
    };
    let (cipher, ad) = box_key_and_ad(key, n, from, to, invite, rev)?;
    let at = sealed.len().checked_sub(16).ok_or(Code::BadContactCard)?;
    let (ciphertext, tag) = sealed.split_at(at);
    let tag = AeadTag::try_from(tag).map_err(|_| Code::BadContactCard)?;
    let mut plaintext = Zeroizing::new(ciphertext.to_vec());
    cipher.decrypt_inout_detached(&Nonce::default(), &ad, plaintext.as_mut_slice().into(), &tag).map_err(|_| Code::BadContactCard)?;
    let card = ContactCard::decode(&plaintext)?;
    if card.from.as_slice() != from || card.to.as_slice() != to || card.rev != rev {
        return Err(Code::BadContactCard);
    }
    Ok(card)
}

/// An account's safety code (rule 33, operation `safety_code`): `H(T("sylo/v1/safety-code", account, identity))`, and its text, six groups
/// of five decimal digits joined by one space, group `i` the bytes `5i` to `5i + 4` read as one big-endian integer modulo 100000.
///
/// # Errors
/// [`Code::MalformedInput`] for an account id or an identity key that isn't 32 bytes.
pub fn safety_code(account: &[u8], identity: &[u8]) -> Result<([u8; SAFETY_CODE_LEN], String)> {
    if account.len() != ACCOUNT_LEN || identity.len() != 32 {
        return Err(Code::MalformedInput);
    }
    let code = sha256(&hash::tagged(Tag::SafetyCode, &[Value::bytes(account), Value::bytes(identity)])?);
    let mut text = String::with_capacity(35);
    for (index, group) in code.as_chunks::<5>().0.iter().take(6).enumerate() {
        let mut wide = [0u8; 8];
        wide.get_mut(3..).ok_or(Code::Internal)?.copy_from_slice(group);
        let number = u64::from_be_bytes(wide).checked_rem(100_000).ok_or(Code::Internal)?;
        let separator = if index > 0 { " " } else { "" };
        write!(text, "{separator}{number:05}").map_err(|_| Code::Internal)?;
    }
    Ok((code, text))
}
