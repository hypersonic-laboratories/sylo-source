//! One-time codes (crypto objects spec, rules 174 to 179): the seed, a vault item of the kind `otp` that never leaves the person's full
//! devices; reading a site's key URI or a typed key into one; and the code of RFC 6238 over RFC 4226, which a device works out at its own
//! clock and seals for one fill ([`crate::fill::code_fill`]). No call here or anywhere gives a sealed seed's secret back.

use alloc::string::String;
use alloc::vec::Vec;

use hmac::{Hmac, KeyInit, Mac};
use zeroize::Zeroizing;

use crate::cbor::{MAX_INT, Map, Value};
use crate::check::{Lines, invalid, is_bytes_in, is_int, is_record_id, is_vault_text, origin_list};
use crate::error::{Code, Result};

/// The kind of a seed's vault record and item (rule 174).
pub const KIND: &str = "otp";

/// A seed's members besides those every vault item has, required then optional (rule 174).
pub(crate) const REQUIRED: [&str; 5] = ["origins", "secret", "algorithm", "digits", "period"];
pub(crate) const OPTIONAL: [&str; 6] = ["allow", "issuer", "username", "title", "login", "ext"];
/// What a seed's labels hold of its members (rule 179): never its secret, its hash or its extensions.
const LABELS: [&str; 12] = ["kind", "item", "version", "at", "origins", "digits", "period", "allow", "issuer", "username", "title", "login"];

/// The longest text `otp_from_uri` reads, in code points (rule 175).
const URI_LIMIT: usize = 4096;
const SCHEME: &str = "otpauth://";
const BASE32: &[u8; 32] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

/// The hash of a seed's HMAC (rule 174).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Hash {
    /// HMAC-SHA-1, RFC 4226's own and what most sites issue.
    Sha1,
    /// HMAC-SHA-256.
    Sha256,
    /// HMAC-SHA-512.
    Sha512,
}

impl Hash {
    /// The hash a seed names: `sha1`, `sha256` or `sha512`, in lowercase.
    pub fn from_name(name: &str) -> Option<Self> {
        match name {
            "sha1" => Some(Self::Sha1),
            "sha256" => Some(Self::Sha256),
            "sha512" => Some(Self::Sha512),
            _ => None,
        }
    }

    /// Its name, as a seed writes it.
    pub const fn name(self) -> &'static str {
        match self {
            Self::Sha1 => "sha1",
            Self::Sha256 => "sha256",
            Self::Sha512 => "sha512",
        }
    }

    fn mac(self, key: &[u8], message: &[u8]) -> Result<Zeroizing<Vec<u8>>> {
        fn run<M: Mac + KeyInit>(key: &[u8], message: &[u8]) -> Result<Zeroizing<Vec<u8>>> {
            let mut mac = <M as KeyInit>::new_from_slice(key).map_err(|_| Code::Internal)?;
            mac.update(message);
            Ok(Zeroizing::new(mac.finalize().into_bytes().to_vec()))
        }
        match self {
            Self::Sha1 => run::<Hmac<sha1::Sha1>>(key, message),
            Self::Sha256 => run::<Hmac<sha2::Sha256>>(key, message),
            Self::Sha512 => run::<Hmac<sha2::Sha512>>(key, message),
        }
    }
}

/// Rule 174's members of a seed, once its kind and the members every vault item has are checked.
pub(crate) fn check_item(item: &Map) -> Result<()> {
    origin_list(item.get("origins"), 16)?;
    invalid(item.get("allow").is_none_or(|allow| allow.as_text() == Some("site")))?;
    invalid(is_bytes_in(item.get("secret"), 10, 128))?;
    invalid(item.get("algorithm").and_then(Value::as_text).and_then(Hash::from_name).is_some())?;
    invalid(is_int(item.get("digits"), 6, 8) && is_int(item.get("period"), 15, 300))?;
    let optional = |name: &str, high: usize| item.get(name).is_none_or(|text| is_vault_text(Some(text), high, Lines::Refused));
    invalid(optional("issuer", 200) && optional("username", 1024) && optional("title", 200))?;
    invalid(item.get("login").is_none_or(|login| is_record_id(Some(login))))
}

/// A seed's labels (rule 179): its secret and hash stay behind, wiped with the item.
///
/// # Errors
/// [`Code::Internal`] only on a builder bug.
pub fn labels(item: &Map) -> Result<Map> {
    let mut labels = Map::new();
    for (name, value) in item.iter().filter(|(name, _)| LABELS.contains(name)) {
        labels.insert(name, value.clone())?;
    }
    Ok(labels)
}

/// A code (rule 176): its digits, the step it is of, and when that step ends. The digits are wiped when dropped.
pub struct OtpCode {
    /// Exactly `digits` ASCII digits.
    pub code: Zeroizing<String>,
    /// `floor(now / (period × 1000))`.
    pub step: u64,
    /// `(step + 1) × period × 1000`.
    pub ends: u64,
}

/// A seed's code as the person's own screen shows it (rule 229): the digits, wiped when dropped, when their step ends, and the seed's length
/// and step in seconds. Nothing else of the seed.
pub struct ShownCode {
    /// Exactly `digits` ASCII digits.
    pub code: Zeroizing<String>,
    /// `(step + 1) × period × 1000`: when this code stops being the current one.
    pub ends: u64,
    /// 6, 7 or 8.
    pub digits: u64,
    /// The step in seconds: 15 to 300.
    pub period: u64,
}

/// The code of a seed's `secret`, `algorithm`, `digits` and `period` at `now` (rule 176), by RFC 6238 over RFC 4226: the HMAC of the
/// step as 8 bytes big-endian, its dynamic truncation (RFC 4226, section 5.3), modulo 10 to the power `digits`, with leading zeros.
///
/// # Errors
/// [`Code::InvalidObject`] for inputs outside a seed's limits (rule 174) or a `now` that isn't a time.
pub fn code(secret: &[u8], algorithm: &str, digits: i64, period: i64, now: i64) -> Result<OtpCode> {
    let hash = Hash::from_name(algorithm).ok_or(Code::InvalidObject)?;
    invalid((10..=128).contains(&secret.len()) && (6..=8).contains(&digits) && (15..=300).contains(&period) && (0..=MAX_INT).contains(&now))?;
    let (digits, period, now) = (u32::try_from(digits), u64::try_from(period), u64::try_from(now));
    let (Ok(digits), Ok(period), Ok(now)) = (digits, period, now) else {
        return Err(Code::InvalidObject);
    };
    let step_ms = period.checked_mul(1000).ok_or(Code::Internal)?;
    let step = now.checked_div(step_ms).ok_or(Code::Internal)?;
    let mac = hash.mac(secret, &step.to_be_bytes())?;
    let offset = usize::from(mac.last().ok_or(Code::Internal)? & 0x0f);
    let window: [u8; 4] = mac.get(offset..offset.saturating_add(4)).and_then(|bytes| bytes.try_into().ok()).ok_or(Code::Internal)?;
    let number = u32::from_be_bytes(window) & 0x7fff_ffff;
    let modulus = 10u32.checked_pow(digits).ok_or(Code::Internal)?;
    let value = number.checked_rem(modulus).ok_or(Code::Internal)?;
    let width = usize::try_from(digits).map_err(|_| Code::Internal)?;
    let code = Zeroizing::new(alloc::format!("{value:0width$}"));
    let ends = step.checked_add(1).and_then(|next| next.checked_mul(step_ms)).ok_or(Code::Internal)?;
    Ok(OtpCode { code, step, ends })
}

/// What a key URI or a typed key holds (rule 175): the seed's secret, wiped when dropped, its hash, length and step, and the issuer and
/// account its label or parameters name, where a seed could hold them.
pub struct KeyUri {
    /// The shared secret: 10 to 128 bytes.
    pub secret: Zeroizing<Vec<u8>>,
    /// The HMAC's hash.
    pub hash: Hash,
    /// The code's length: 6, 7 or 8.
    pub digits: u8,
    /// The step in seconds: 15 to 300.
    pub period: u16,
    /// Who issued it.
    pub issuer: Option<String>,
    /// The account it is for.
    pub username: Option<String>,
}

impl core::fmt::Debug for KeyUri {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.debug_struct("KeyUri").field("hash", &self.hash).field("digits", &self.digits).field("period", &self.period).finish_non_exhaustive()
    }
}

/// RFC 4648's base32 in any case (rule 175), every space and `-` left out first and `=` padding at its end; `None` when it isn't base32.
fn base32(text: &str) -> Option<Zeroizing<Vec<u8>>> {
    let symbols: Zeroizing<Vec<u8>> = Zeroizing::new(text.bytes().filter(|byte| *byte != b' ' && *byte != b'-').collect());
    let end = symbols.iter().rposition(|byte| *byte != b'=').map_or(0, |at| at.saturating_add(1));
    let symbols = symbols.get(..end)?;
    // A length of 1, 3 or 6 more than a multiple of 8 symbols leaves bits no whole byte takes.
    if symbols.is_empty() || matches!(symbols.len().checked_rem(8), Some(1 | 3 | 6)) {
        return None;
    }
    let mut out = Zeroizing::new(Vec::with_capacity(symbols.len().saturating_mul(5).checked_div(8).unwrap_or(0)));
    let (mut buffer, mut bits) = (0u32, 0u32);
    for symbol in symbols {
        let value = BASE32.iter().position(|letter| *letter == symbol.to_ascii_uppercase())?;
        // `buffer` holds `bits` bits, fewer than 8, before each symbol's 5 are added.
        buffer = buffer.checked_shl(5)? | u32::try_from(value).ok()?;
        bits = bits.saturating_add(5);
        if bits >= 8 {
            bits = bits.saturating_sub(8);
            out.push(u8::try_from(buffer.checked_shr(bits)? & 0xff).ok()?);
        }
        buffer &= 1u32.checked_shl(bits)?.saturating_sub(1);
    }
    Some(out)
}

/// RFC 3986's percent-decoding to UTF-8 (rule 175), `+` kept as it is.
fn percent_decoded(text: &str) -> Result<Zeroizing<String>> {
    let mut out = Zeroizing::new(Vec::with_capacity(text.len()));
    let mut bytes = text.bytes();
    while let Some(byte) = bytes.next() {
        if byte == b'%' {
            let pair = [bytes.next(), bytes.next()];
            let digit = |byte: Option<u8>| byte.and_then(|byte| char::from(byte).to_digit(16));
            let (Some(high), Some(low)) = (digit(pair[0]), digit(pair[1])) else {
                return Err(Code::InvalidOtp);
            };
            out.push(u8::try_from(high.saturating_mul(16).saturating_add(low)).map_err(|_| Code::InvalidOtp)?);
        } else {
            out.push(byte);
        }
    }
    let text = core::str::from_utf8(&out).map_err(|_| Code::InvalidOtp)?;
    Ok(Zeroizing::new(String::from(text)))
}

/// A seed's secret from base32, of 10 to 128 bytes, or `invalid_otp`.
fn secret_of(text: &str) -> Result<Zeroizing<Vec<u8>>> {
    base32(text).filter(|secret| (10..=128).contains(&secret.len())).ok_or(Code::InvalidOtp)
}

/// A label kept only where a seed could hold it (rule 175): an issuer or account it couldn't is left out, never refused.
fn kept(text: Option<&str>, high: usize) -> Option<String> {
    text.filter(|text| is_vault_text(Some(&Value::text(text)), high, Lines::Refused)).map(String::from)
}

/// Reads a key URI, `otpauth://totp/` and its label and parameters, or a key alone as a person types one (rule 175).
///
/// # Errors
/// In this order: text over 4096 code points, or of neither form, `invalid_otp`; a type other than `totp`, `unsupported_otp`; a parameter
/// given twice, a bad escape or UTF-8, no secret or one that isn't 10 to 128 bytes of base32, `invalid_otp`; an `algorithm`, `digits` or
/// `period` a seed doesn't take, `unsupported_otp`.
pub fn from_uri(text: &str) -> Result<KeyUri> {
    if text.chars().count() > URI_LIMIT {
        return Err(Code::InvalidOtp);
    }
    let is_uri = text.get(..SCHEME.len()).is_some_and(|scheme| scheme.eq_ignore_ascii_case(SCHEME));
    let rest = text.get(SCHEME.len()..).unwrap_or_default();
    // The type runs to the first `/`, `?` or `#`, and a key URI has `/` there.
    let split = rest.find(['/', '?', '#']).filter(|at| rest.as_bytes().get(*at) == Some(&b'/'));
    let (Some(at), true) = (split, is_uri) else {
        if is_uri {
            return Err(Code::InvalidOtp);
        }
        let secret = base32(text).ok_or(Code::InvalidOtp)?;
        invalid((10..=128).contains(&secret.len())).map_err(|_| Code::InvalidOtp)?;
        return Ok(KeyUri { secret, hash: Hash::Sha1, digits: 6, period: 30, issuer: None, username: None });
    };
    let (kind, after) = (rest.get(..at).unwrap_or_default(), rest.get(at.saturating_add(1)..).unwrap_or_default());
    if !kind.eq_ignore_ascii_case("totp") {
        return Err(Code::UnsupportedOtp);
    }
    let (label, query) = after.split_once('?').unwrap_or((after, ""));
    let label = percent_decoded(label)?;
    let mut params: Vec<(&str, Zeroizing<String>)> = Vec::new();
    for pair in query.split('&').filter(|pair| !pair.is_empty()) {
        let (name, value) = pair.split_once('=').unwrap_or((pair, ""));
        if params.iter().any(|(seen, _)| *seen == name) {
            return Err(Code::InvalidOtp);
        }
        params.push((name, percent_decoded(value)?));
    }
    let param = |name: &str| params.iter().find(|(seen, _)| *seen == name).map(|(_, value)| value.as_str());
    let secret = secret_of(param("secret").ok_or(Code::InvalidOtp)?)?;
    let hash = Hash::from_name(&param("algorithm").unwrap_or("SHA1").to_ascii_lowercase()).ok_or(Code::UnsupportedOtp)?;
    let digits = match param("digits").unwrap_or("6") {
        "6" => 6,
        "7" => 7,
        "8" => 8,
        _ => return Err(Code::UnsupportedOtp),
    };
    let period_text = param("period").unwrap_or("30");
    let decimal = period_text.bytes().all(|byte| byte.is_ascii_digit()) && !period_text.starts_with('0') && !period_text.is_empty();
    let period = period_text.parse::<u16>().ok().filter(|period| decimal && (15..=300).contains(period)).ok_or(Code::UnsupportedOtp)?;
    let (issuer, username) = match label.split_once(':') {
        Some((issuer, account)) => (Some(issuer), account.trim_start_matches(' ')),
        None => (None, label.as_str()),
    };
    let issuer = param("issuer").or(issuer);
    Ok(KeyUri { secret, hash, digits, period, issuer: kept(issuer, 200), username: kept(Some(username), 1024) })
}

/// A seed opened in the core for one fill (rule 178): its item, every text and byte of which is wiped when it drops, as every value's is.
/// `Debug` shows its record's id alone.
pub struct SavedSeed(Map);

impl core::fmt::Debug for SavedSeed {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.debug_tuple("SavedSeed").field(&self.0.get("item").and_then(Value::as_text)).finish()
    }
}

impl SavedSeed {
    /// The seed an item opened as one is.
    ///
    /// # Errors
    /// [`Code::Internal`] for an item of another kind, which an item opened as a seed never is.
    pub fn of(item: Map) -> Result<Self> {
        if item.get("kind").and_then(Value::as_text) == Some(KIND) { Ok(Self(item)) } else { Err(Code::Internal) }
    }

    /// The item, for what it takes in (rule 181).
    pub fn item(&self) -> &Map {
        &self.0
    }

    /// Its code at `now` (rule 176).
    ///
    /// # Errors
    /// [`Code::Internal`] for a seed outside its limits, which no opened seed is.
    pub fn code(&self, now: u64) -> Result<OtpCode> {
        let int = |name: &str| self.0.get(name).and_then(Value::as_int).ok_or(Code::Internal);
        let secret = self.0.get("secret").and_then(Value::as_bytes).ok_or(Code::Internal)?;
        let algorithm = self.0.get("algorithm").and_then(Value::as_text).ok_or(Code::Internal)?;
        code(secret, algorithm, int("digits")?, int("period")?, i64::try_from(now).map_err(|_| Code::InvalidObject)?)
    }

    /// What the person's own screen shows of it at `now` (rule 229): the code of the step that holds `now`, when that step ends, and the seed's
    /// digits and step in seconds. Never the secret, hash or any other member.
    ///
    /// # Errors
    /// As [`SavedSeed::code`]; [`Code::Internal`] for a seed without digits or a step, which no opened seed is.
    pub fn shown(&self, now: u64) -> Result<ShownCode> {
        let int = |name: &str| self.0.get(name).and_then(Value::as_int).and_then(|value| u64::try_from(value).ok()).ok_or(Code::Internal);
        let made = self.code(now)?;
        Ok(ShownCode { code: made.code, ends: made.ends, digits: int("digits")?, period: int("period")? })
    }

    /// Its step in milliseconds.
    ///
    /// # Errors
    /// [`Code::Internal`] for a seed without one, which no opened seed is.
    pub fn period_ms(&self) -> Result<u64> {
        let period = self.0.get("period").and_then(Value::as_int).and_then(|period| u64::try_from(period).ok()).ok_or(Code::Internal)?;
        period.checked_mul(1000).ok_or(Code::Internal)
    }
}

// A code is a secret while it is the current one: a formatted error or a log line never carries its digits.
impl core::fmt::Debug for OtpCode {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.debug_struct("OtpCode").field("ends", &self.ends).finish_non_exhaustive()
    }
}

impl core::fmt::Debug for ShownCode {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.debug_struct("ShownCode").field("digits", &self.digits).field("period", &self.period).finish_non_exhaustive()
    }
}
