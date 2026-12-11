//! Place tokens (backend API spec, rule 141): where the edge saw a joining device or browser come from, as Cloudflare's lookup of its address
//! gives it, signed with the edge's service key over a text of its own, and checked by the backend before it relays the joiner's offer.

use alloc::string::String;

use crate::b64u;
use crate::cbor::{MAX_INT, Map, Value};
use crate::check::is_id_text;
use crate::ed25519;
use crate::error::{Code, Result};
use crate::service::ServiceKey;

/// The first line of the signed text: it keeps a place token's signature apart from a service request's (rule 12), made with the same key.
pub const LINE_ONE: &str = "sylo-place/1";
/// How far a token's `at` may be from the backend's clock, either way.
pub const WINDOW: u64 = 120_000;
/// The longest a region or a city may be, in code points.
pub const PART_LIMIT: usize = 64;

/// What a place token says, beside its signature.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Place {
    /// The name of the edge's service key that signs it.
    pub key: String,
    /// The edge's clock when it made the token.
    pub at: u64,
    /// Two characters from `A` to `Z` and `0` to `9`: a country code, `XX` when unknown, `T1` for Tor.
    pub country: String,
    /// The region, where Cloudflare gives one that fits.
    pub region: Option<String>,
    /// The city, where Cloudflare gives one that fits.
    pub city: Option<String>,
}

/// Whether `text` is a country as a token writes it.
pub fn is_country(text: &str) -> bool {
    text.len() == 2 && text.bytes().all(|byte| byte.is_ascii_uppercase() || byte.is_ascii_digit())
}

/// Whether `text` is a region or a city as a token writes it: 1 to 64 code points, no control character (U+0000 to U+001F, U+007F to U+009F).
pub fn is_part(text: &str) -> bool {
    (1..=PART_LIMIT).contains(&text.chars().count()) && !text.chars().any(|c| matches!(c, '\u{0}'..='\u{1f}' | '\u{7f}'..='\u{9f}'))
}

/// The text a token's signature covers (operation `place_input`): its 7 lines joined by a line feed, with none after the last.
///
/// # Errors
/// [`Code::Internal`] when a field holds a line feed: the text would no longer say where one field ends. No token the edge makes holds one
/// (a region and a city hold no control character, and the rest are ASCII names), so only a broken caller passes one.
pub fn place_input(env: &str, place: &Place) -> Result<String> {
    let at = decimal(place.at);
    let region = place.region.as_deref().unwrap_or("");
    let city = place.city.as_deref().unwrap_or("");
    let lines = [LINE_ONE, env, &place.key, &at, &place.country, region, city];
    if lines.iter().any(|line| line.contains('\n')) {
        return Err(Code::Internal);
    }
    Ok(lines.join("\n"))
}

/// `value` in decimal with no sign and no leading zero, written here: integer formatting would add its tables to the module.
fn decimal(value: u64) -> String {
    let mut digits = String::new();
    let mut rest = value;
    loop {
        let digit = rest.checked_rem(10).and_then(|digit| u8::try_from(digit).ok()).unwrap_or(0);
        digits.insert(0, char::from(b'0'.saturating_add(digit)));
        rest = rest.checked_div(10).unwrap_or(0);
        if rest == 0 {
            return digits;
        }
    }
}

/// A signed place token, as the edge answers it (rule 141).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Token {
    /// What it says.
    pub place: Place,
    /// The Ed25519 signature over its text.
    pub sig: [u8; ed25519::SIGNATURE_LEN],
}

impl Token {
    /// The token as the edge's answer writes it: `country`, `region` and `city` where it has them, `at`, `key` and `sig` in base64url.
    ///
    /// # Errors
    /// [`Code::Internal`] only on a builder bug, or an `at` past 2^53 - 1, which [`sign_place`] never makes.
    pub fn to_map(&self) -> Result<Map> {
        let at = i64::try_from(self.place.at).ok().filter(|at| *at <= MAX_INT).ok_or(Code::Internal)?;
        let mut map = Map::new()
            .with("country", Value::text(&self.place.country))?
            .with("at", Value::Int(at))?
            .with("key", Value::text(&self.place.key))?
            .with("sig", Value::text(&b64u::encode(&self.sig)))?;
        for (name, part) in [("region", &self.place.region), ("city", &self.place.city)] {
            if let Some(part) = part {
                map.insert(name, Value::text(part))?;
            }
        }
        Ok(map)
    }
}

/// The edge's place token (operation `sign_place`): what Cloudflare's lookup gave, signed with the edge's service key as it signs service
/// requests, but over a text of its own first line. A region or a city that doesn't fit is left out, as the edge leaves one out.
///
/// # Errors
/// [`Code::Internal`] for a key name that isn't id text, a country that isn't two characters from `A` to `Z` and `0` to `9` (the edge writes
/// `XX` when Cloudflare gives none), or an `at` past 2^53 - 1: a broken caller, not a refusal.
pub fn sign_place(key: &ServiceKey, env: &str, name: &str, at: u64, country: &str, region: Option<&str>, city: Option<&str>) -> Result<Token> {
    if !is_id_text(name) || !is_country(country) || at > MAX_INT.unsigned_abs() {
        return Err(Code::Internal);
    }
    let fitting = |part: Option<&str>| part.filter(|part| is_part(part)).map(String::from);
    let place = Place { key: String::from(name), at, country: String::from(country), region: fitting(region), city: fitting(city) };
    let sig = key.sign_bytes(place_input(env, &place)?.as_bytes())?;
    Ok(Token { place, sig })
}

/// Whose a service key is (backend API spec, rule 14): only the edge's signs place tokens.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Caller {
    /// The edge Worker's.
    Edge,
    /// The key-release Worker's.
    KeyRelease,
}

/// One of the backend's service keys, by name, with whose it is.
#[derive(Debug, Clone, Copy)]
pub struct NamedKey<'a> {
    /// The key's name.
    pub name: &'a str,
    /// Its Ed25519 public key.
    pub public: &'a [u8],
    /// Whose it is.
    pub caller: Caller,
}

fn shaped(token: &Map) -> Option<Token> {
    let listed = token.keys().all(|name| matches!(name, "country" | "region" | "city" | "at" | "key" | "sig"));
    let text = |name: &str| token.get(name).and_then(Value::as_text);
    let part = |name: &str| match token.get(name) {
        None => Some(None),
        Some(value) => value.as_text().filter(|part| is_part(part)).map(|part| Some(String::from(part))),
    };
    let country = text("country").filter(|country| is_country(country))?;
    let at = token.get("at").and_then(Value::as_int).filter(|at| (0..=MAX_INT).contains(at))?;
    let key = text("key").filter(|key| is_id_text(key))?;
    let sig = b64u::decode_exact::<{ ed25519::SIGNATURE_LEN }>(text("sig")?)?;
    let place = Place { key: String::from(key), at: u64::try_from(at).ok()?, country: String::from(country), region: part("region")?, city: part("city")? };
    listed.then_some(Token { place, sig })
}

/// The backend's check of a place token (operation `verify_place`), with its own environment, its service keys and its clock. It refuses,
/// all as `place_refused`: a token not of the shape rule 141 gives; a `key` not one of the edge's, the key-release Worker's included; a
/// signature not valid under it (rule 13); an `at` more than two minutes from now. It gives what the token says.
///
/// # Errors
/// [`Code::PlaceRefused`] as above; [`Code::Internal`] for an environment holding a line feed, as [`place_input`] says.
pub fn verify_place(env: &str, keys: &[NamedKey<'_>], now: u64, token: &Map) -> Result<Place> {
    let token = shaped(token).ok_or(Code::PlaceRefused)?;
    let key = keys.iter().find(|key| key.caller == Caller::Edge && key.name == token.place.key).ok_or(Code::PlaceRefused)?;
    if !ed25519::verify(key.public, place_input(env, &token.place)?.as_bytes(), &token.sig) {
        return Err(Code::PlaceRefused);
    }
    if token.place.at.abs_diff(now) > WINDOW {
        return Err(Code::PlaceRefused);
    }
    Ok(token.place)
}

#[cfg(test)]
mod tests {
    use alloc::string::String;
    use alloc::vec::Vec;

    use super::{Caller, NamedKey, place_input, sign_place, verify_place};
    use crate::cbor::Value;
    use crate::error::Code;
    use crate::service::ServiceKey;

    const AT: u64 = 1_790_000_000_000;

    #[test]
    fn a_token_the_edge_signs_verifies_at_the_backend_and_only_the_edges_key_signs_one() {
        let key = ServiceKey::from_bytes(&[5; 32]).unwrap();
        let public = key.public().unwrap();
        let token = sign_place(&key, "staging", "edge-1", AT, "ES", Some("Madrid"), Some("Madrid")).unwrap();
        let map = token.to_map().unwrap();
        let edge = [NamedKey { name: "edge-1", public: &public, caller: Caller::Edge }];
        let place = verify_place("staging", &edge, AT + 120_000, &map).unwrap();
        assert_eq!((place.country.as_str(), place.region.as_deref(), place.city.as_deref()), ("ES", Some("Madrid"), Some("Madrid")));
        // The same key marked as the key-release Worker's, another environment, and a clock past two minutes.
        let worker = [NamedKey { name: "edge-1", public: &public, caller: Caller::KeyRelease }];
        assert_eq!(verify_place("staging", &worker, AT, &map), Err(Code::PlaceRefused));
        assert_eq!(verify_place("production", &edge, AT, &map), Err(Code::PlaceRefused));
        assert_eq!(verify_place("staging", &edge, AT + 120_001, &map), Err(Code::PlaceRefused));
        assert_eq!(verify_place("staging", &edge, AT - 120_001, &map), Err(Code::PlaceRefused));
        // A member the token doesn't take.
        let mut more = map.clone();
        more.insert("ip", Value::text("192.0.2.1")).unwrap();
        assert_eq!(verify_place("staging", &edge, AT, &more), Err(Code::PlaceRefused));
    }

    #[test]
    fn a_region_or_city_that_doesnt_fit_is_left_out_and_a_bad_country_is_the_callers_bug() {
        let key = ServiceKey::from_bytes(&[5; 32]).unwrap();
        let long: String = core::iter::repeat_n('a', 65).collect();
        let token = sign_place(&key, "local", "edge", AT, "XX", Some(&long), Some("Saint\u{85}Denis")).unwrap();
        assert_eq!((token.place.region.as_deref(), token.place.city.as_deref()), (None, None));
        for country in ["X", "XXX", "es", ""] {
            assert_eq!(sign_place(&key, "local", "edge", AT, country, None, None).err(), Some(Code::Internal), "{country}");
        }
        let input = place_input("local", &token.place).unwrap();
        assert_eq!(input.split('\n').collect::<Vec<_>>(), ["sylo-place/1", "local", "edge", "1790000000000", "XX", "", ""]);
        for (at, text) in [(0, "0"), (9, "9"), (10, "10"), (9_007_199_254_740_991, "9007199254740991")] {
            assert_eq!(super::decimal(at), text);
        }
    }
}
