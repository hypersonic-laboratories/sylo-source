//! A login's pod copy (crypto objects spec, rules 299 to 301): a copy of one saved login the person said your Sylo may use on its own
//! (`ext.fills` of `own`), sealed by a full device to the scope `logins`, so the person's Durable Object can fill it while every device is
//! away. The device makes it from the login's own record in one call and the copy's plaintext reaches no caller (`seal_pod_login`); the
//! Durable Object opens it only inside the one call that seals a fill from it (`seal_pod_fill`). No operation gives a pod copy's contents.

use alloc::string::String;
use alloc::vec::Vec;

use zeroize::Zeroizing;

use crate::allow;
use crate::cbor::{self, Map, Value};
use crate::check::{
    Lines, check_ext, invalid, is_bytes, is_host_text, is_int, is_origin_text, is_record_id, is_time, is_vault_text, members, origin_list, strictly_increasing,
};
use crate::envelope;
use crate::error::{Code, Result};
use crate::fill::{self, CheckedKey};
use crate::hash::HASH_LEN;
use crate::kem::check_kem;
use crate::object::{self, FILL_PAD_TO, ObjectType};
use crate::random::Random;
use crate::secret::Secret;
use crate::suffix::registrable_domain;
use crate::unlock_log::record_context;
use crate::vault_items::{self, SavedLogin};

/// The `kind` of a pod copy's record context and its object's name (rule 299).
pub const KIND: &str = "pod-login";
/// The scope a pod copy is sealed to (rule 25).
pub const SCOPE: &str = "logins";
/// The longest a pod copy's encoding may be (rule 49).
pub const LIMIT: usize = 32_768;
/// The longest a pod copy's seal may be: a header of at most 4096 bytes, one chunk of the largest encoding, and its tag.
pub const SEAL_LIMIT: usize = 4096 + LIMIT + 16;
/// How many hosts of the person's own never-fill items a pod copy carries at most (rule 299).
pub const MOST_NEVER: usize = 64;
/// The `ext` member of a copy that your Sylo made, not a device (rule 360), and the only value it takes.
pub const MADE: &str = "made";
/// What `ext.made` says of a copy your Sylo made.
pub const MADE_BY_POD: &str = "pod";
/// A made login's password is this many groups of this many characters (rule 361).
const GROUPS: usize = 4;
const GROUP_LEN: usize = 6;
/// The characters a made login's password draws from (rule 361).
const PASSWORD_CHARS: &[u8; 62] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
/// How many passwords one make may draw before it gives up: about one in 68 is missing a class (a digit, nearly always: `(52/62)^24`), so a working
/// source never runs through them.
const MOST_DRAWS: usize = 64;
/// How far ahead of the Durable Object's clock a fill it seals may end: 10 minutes, as every fill (rule 126).
const MOST_AHEAD: u64 = fill::MOST_AHEAD;

/// A pod copy's record context (rule 299): the record context of the scope `logins`, the kind `pod-login`, the vault item's id and the
/// vault record's version the copy was made from.
///
/// # Errors
/// [`Code::Internal`] for a version past 2^63 - 1.
pub fn context(item: &str, version: u64) -> Result<Map> {
    record_context(SCOPE, KIND, item, version)
}

/// What a host is filed under for choosing a pod copy (rule 299): its registrable domain, or itself where it has none.
pub fn domain_key(host: &str) -> &str {
    registrable_domain(host).unwrap_or(host)
}

/// Whether the never-fill host `never` names `host` (rule 122): `host` is it or ends with `.` followed by it.
pub fn covers(never: &str, host: &str) -> bool {
    host == never || host.strip_suffix(never).is_some_and(|rest| rest.ends_with('.'))
}

/// The host of an origin that is one.
fn host_of(origin: &str) -> Result<&str> {
    allow::host_and_port(origin).filter(|_| is_origin_text(origin)).map(|(host, _)| host).ok_or(Code::InvalidObject)
}

/// A pod copy (rule 299), checked as rule 48 decodes one; `length` is its encoding's length, which `pad` makes a multiple of 1024.
pub(crate) fn check_pod_login(map: &Map, length: usize) -> Result<()> {
    members(map, &["v", "type", "account", "item", "version", "origins", "never", "at", "pad"], &["username", "password", "ext"])?;
    invalid(is_bytes(map.get("account"), HASH_LEN) && is_record_id(map.get("item")))?;
    invalid(is_int(map.get("version"), 1, cbor::MAX_INT) && is_time(map.get("at")))?;
    origin_list(map.get("origins"), 16)?;
    invalid(["username", "password"].iter().all(|name| map.get(name).is_none_or(|value| is_vault_text(Some(value), 1024, Lines::Refused))))?;
    // The login it came from held a username, a password or both (rule 122).
    invalid(map.get("username").is_some() || map.get("password").is_some())?;
    let never = map.get("never").and_then(Value::as_array).ok_or(Code::InvalidObject)?;
    invalid(never.len() <= MOST_NEVER)?;
    let hosts: Vec<&str> = never.iter().filter_map(Value::as_text).collect();
    invalid(hosts.len() == never.len() && hosts.iter().all(|host| is_host_text(host)) && strictly_increasing(&hosts))?;
    invalid(map.get("pad").and_then(Value::as_bytes).is_some_and(|pad| pad.iter().all(|byte| *byte == 0)))?;
    check_ext(map)?;
    // Rule 360: a copy that says who made it says `pod`.
    invalid(map.get("ext").and_then(Value::as_map).and_then(|ext| ext.get(MADE)).is_none_or(|made| made.as_text() == Some(MADE_BY_POD)))?;
    invalid(length.checked_rem(FILL_PAD_TO) == Some(0))
}

/// Whether `login` says `own` in its `ext.fills` (rule 122).
fn is_own(login: &SavedLogin) -> bool {
    login.item().get("ext").and_then(Value::as_map).and_then(|ext| ext.get(vault_items::FILLS)).and_then(Value::as_text) == Some("own")
}

/// A pod copy made from an opened login, and the registrable domains it is filed under. `Debug` shows the domains alone.
pub struct Made {
    /// The copy's encoding (rule 299), wiped when dropped.
    pub encoded: Zeroizing<Vec<u8>>,
    /// The domains of its origins (`domain_key`), in increasing order of their bytes, none repeated: what the Durable Object files it under.
    pub domains: Vec<String>,
}

impl core::fmt::Debug for Made {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.debug_struct("Made").field("domains", &self.domains).finish_non_exhaustive()
    }
}

/// Rule 300's steps once the record is open: a login that says `own` (`not_own`); the hosts of the person's own never-fill items given in
/// `never`, kept when they name a host of the login's domains or a parent of one, in increasing order, at most 64 (`too_large`; a text that isn't
/// a host is `invalid_object`); then the copy made of the login, its `at` the device's clock, checked as rule 48 decodes a pod copy.
///
/// # Errors
/// As above; [`Code::Internal`] for a login without its members, which no opened login is.
pub fn make(login: &SavedLogin, never: &[&str], at: u64) -> Result<Made> {
    if !is_own(login) {
        return Err(Code::NotOwn);
    }
    let item = login.item();
    let origins: Vec<&str> = item
        .get("origins")
        .and_then(Value::as_array)
        .ok_or(Code::Internal)?
        .iter()
        .map(|origin| origin.as_text().ok_or(Code::Internal))
        .collect::<Result<_>>()?;
    let hosts: Vec<&str> = origins.iter().map(|origin| host_of(origin)).collect::<Result<_>>()?;
    invalid(never.iter().all(|host| is_host_text(host)))?;
    let mut kept: Vec<&str> =
        never.iter().copied().filter(|host| hosts.iter().any(|named| domain_key(host) == domain_key(named) || covers(host, named))).collect();
    kept.sort_unstable_by(|a, b| a.as_bytes().cmp(b.as_bytes()));
    kept.dedup();
    if kept.len() > MOST_NEVER {
        return Err(Code::TooLarge);
    }
    let int = |value: u64| i64::try_from(value).ok().filter(|value| *value <= cbor::MAX_INT).map(Value::Int).ok_or(Code::InvalidObject);
    let mut map = Map::new()
        .with("v", Value::Int(1))?
        .with("type", Value::text(ObjectType::PodLogin.name()))?
        .with("account", item.get("account").cloned().ok_or(Code::Internal)?)?
        .with("item", item.get("item").cloned().ok_or(Code::Internal)?)?
        .with("version", item.get("version").cloned().ok_or(Code::Internal)?)?
        .with("origins", item.get("origins").cloned().ok_or(Code::Internal)?)?
        .with("never", Value::Array(kept.into_iter().map(Value::text).collect()))?
        .with("at", int(at)?)?;
    for name in ["username", "password"] {
        if let Some(value) = item.get(name) {
            map.insert(name, value.clone())?;
        }
    }
    fill::pad(&mut map)?;
    let encoded = Zeroizing::new(cbor::encode(&Value::Map(map))?);
    object::decode(ObjectType::PodLogin, &encoded)?;
    let mut domains: Vec<String> = hosts.iter().map(|host| String::from(domain_key(host))).collect();
    domains.sort_unstable_by(|a, b| a.as_bytes().cmp(b.as_bytes()));
    domains.dedup();
    Ok(Made { encoded, domains })
}

/// A pod copy's encoding checked for sealing as the copy of `item` at `version` (rule 299): rule 48 as a `pod-login`, then the place it names
/// (`wrong_item`).
fn check_placed(item: &str, version: u64, encoded: &[u8]) -> Result<()> {
    let decoded = object::decode(ObjectType::PodLogin, encoded)?;
    let named = decoded.map.get("item").and_then(Value::as_text) == Some(item)
        && decoded.map.get("version").and_then(Value::as_int).and_then(|named| u64::try_from(named).ok()) == Some(version);
    if named { Ok(()) } else { Err(Code::WrongItem) }
}

/// Seals a pod copy's encoding as the copy of `item` at `version` (rule 300): authenticated, with `auth_key`, the authentication key of the
/// `logins` epoch `pk` is the key of, and the record context. Refuses, in this order: a KEM this version doesn't implement, `unknown_kem`; the
/// copy as rule 48 decodes one, then `wrong_item`; a public key that can't be sealed to, `invalid_key`.
///
/// # Errors
/// As above; [`Code::Internal`] if `random` fails.
pub fn seal(kem: i64, pk: &[u8], auth_key: &Secret<32>, item: &str, version: u64, encoded: &[u8], random: &mut dyn Random) -> Result<Vec<u8>> {
    check_kem(kem)?;
    check_placed(item, version, encoded)?;
    envelope::seal(kem, pk, &context(item, version)?, encoded, Some(auth_key), random)
}

/// [`seal`] with the file key and HPKE's ephemeral seed given, as the vectors give them. Tests only (rule 17).
///
/// # Errors
/// As [`seal`].
#[cfg(any(test, feature = "test-inputs"))]
#[expect(clippy::too_many_arguments, reason = "the vectors' inputs, each named in the spec, as `envelope::seal_with` takes them with the item's place")]
pub fn seal_with(kem: i64, pk: &[u8], auth_key: &[u8], item: &str, version: u64, encoded: &[u8], file_key: &[u8], ikm_e: &[u8]) -> Result<Vec<u8>> {
    check_kem(kem)?;
    check_placed(item, version, encoded)?;
    envelope::seal_with(kem, pk, &context(item, version)?, encoded, Some(auth_key), file_key, ikm_e)
}

/// A pod copy the Durable Object stores (rule 300): the vault item's id, the vault record's version it was made from, and its seal.
#[derive(Debug, Clone, Copy)]
pub struct Stored<'a> {
    /// The vault item's id.
    pub item: &'a str,
    /// The version of the vault record the copy was made from.
    pub version: u64,
    /// The copy's seal.
    pub sealed: &'a [u8],
}

/// What a sign-in request asks the Durable Object to fill from a pod copy (rule 301): the request's fill key, run and fill, the frame's origin
/// and the top-level page's, the request's expiry, and the Durable Object's clock.
#[derive(Debug, Clone, Copy)]
pub struct Request<'a> {
    /// The fill key's bytes, as the request carried them, or the key rule 206's check returned for a paired Chrome.
    pub key: &'a [u8],
    /// The browser task's run the request names.
    pub run: &'a str,
    /// The fill's id: 16 bytes the box made.
    pub fill: &'a [u8],
    /// The field's frame's origin.
    pub origin: &'a str,
    /// The top-level page's origin.
    pub top: &'a str,
    /// When the request expires.
    pub expires: u64,
    /// The Durable Object's clock.
    pub now: u64,
}

/// Rule 301's steps before the copy is opened: the seal at most [`SEAL_LIMIT`] bytes (`too_large`); the fill's id 16 bytes and the origins
/// origins (`invalid_object`); the fill key as [`fill::check_key`] checks it for the request's run. Gives the checked key.
///
/// # Errors
/// As above.
pub fn prepare(stored: &Stored<'_>, request: &Request<'_>) -> Result<CheckedKey> {
    if stored.sealed.len() > SEAL_LIMIT {
        return Err(Code::TooLarge);
    }
    check_request(request)
}

/// [`prepare`]'s steps once the seal's length is checked: the fill's id and the origins, the times, and the fill key for the request's run.
///
/// # Errors
/// As [`prepare`], past the seal's length.
pub fn check_request(request: &Request<'_>) -> Result<CheckedKey> {
    invalid(request.fill.len() == 16 && is_origin_text(request.origin) && is_origin_text(request.top))?;
    let latest = u64::try_from(cbor::MAX_INT).map_err(|_| Code::Internal)?;
    invalid(request.expires <= latest && request.now <= latest)?;
    fill::check_key(request.key, request.run)
}

/// Whether `top` is on the page `origin` is a frame of (rule 301): the same origin, or both hosts of one login site (rule 181), so one customer's host on
/// a shared host is never a frame of another's page (change `login-site-shared-hosts`).
pub(crate) fn same_site(origin: &str, top: &str) -> bool {
    if origin == top {
        return true;
    }
    match (host_of(origin).map(allow::login_site), host_of(top).map(allow::login_site)) {
        (Ok(Ok(a)), Ok(Ok(b))) => a == b,
        _ => false,
    }
}

/// Rule 301's steps once the copy is open: its plaintext decoded as rule 48 decodes a `pod-login`; its `account` the chain's (`wrong_account`)
/// and its `item` and `version` the stored copy's (`wrong_item`); the frame's or the page's host on the person's own never-fill list
/// (`never_fill`); the page on another login site than the frame (rule 181, `wrong_origin`); the frame's origin not one of the copy's own pages
/// (`exact`, or a `site` that is the same host on the same port apart from one leading `www.`, change `allow-origin-site-once`; else
/// `wrong_origin`); the request run out (`expired`); then the fill made of it, its `exp` the
/// request's expiry or 10 minutes after `now`, whichever is first. Gives the fill's encoding, wiped when dropped with the password.
///
/// # Errors
/// As above; [`Code::Internal`] for a copy without its members, which no decoded one is.
pub fn fill_of(account: &[u8], stored: &Stored<'_>, request: &Request<'_>, checked: &CheckedKey, plaintext: &[u8]) -> Result<Zeroizing<Vec<u8>>> {
    let decoded = object::decode(ObjectType::PodLogin, plaintext)?;
    let copy = &decoded.map;
    if copy.get("account").and_then(Value::as_bytes) != Some(account) {
        return Err(Code::WrongAccount);
    }
    let named = copy.get("item").and_then(Value::as_text) == Some(stored.item)
        && copy.get("version").and_then(Value::as_int).and_then(|version| u64::try_from(version).ok()) == Some(stored.version);
    if !named {
        return Err(Code::WrongItem);
    }
    let (frame, page) = (host_of(request.origin)?, host_of(request.top)?);
    let never = copy.get("never").and_then(Value::as_array).ok_or(Code::Internal)?;
    if never.iter().filter_map(Value::as_text).any(|host| covers(host, frame) || covers(host, page)) {
        return Err(Code::NeverFill);
    }
    if !same_site(request.origin, request.top) {
        return Err(Code::WrongOrigin);
    }
    let origins: Vec<&str> = copy.get("origins").and_then(Value::as_array).ok_or(Code::Internal)?.iter().filter_map(Value::as_text).collect();
    // Only the copy's own pages: one of its origins, or its `www.` twin on the same port. Another page of its site is a device's to ask about once
    // and write in (change `allow-origin-site-once`): the pod has no screen to ask on.
    if !matches!(allow::near(&origins, request.origin), Some(allow::Near::Exact | allow::Near::Www)) {
        return Err(Code::WrongOrigin);
    }
    if request.expires <= request.now {
        return Err(Code::Expired);
    }
    let exp = request.expires.min(request.now.saturating_add(MOST_AHEAD));
    let exp = i64::try_from(exp).ok().filter(|exp| *exp <= cbor::MAX_INT).ok_or(Code::InvalidObject)?;
    let mut contents = Map::new()
        .with("kind", Value::text("login"))?
        .with("origins", Value::Array(alloc::vec![Value::text(request.origin)]))?
        .with("top", Value::text(request.top))?
        .with("exp", Value::Int(exp))?
        .with("item", Value::text(stored.item))?;
    for name in ["username", "password"] {
        if let Some(value) = copy.get(name) {
            contents.insert(name, value.clone())?;
        }
    }
    fill::fill_of(&checked.id, request.fill, &contents)
}

/// [`fill_of`] after opening the stored copy with the secret of its `logins` epoch, `kem` and the account, as the vectors give them: the copy
/// opened with its record context, authentication required, then rule 301's steps, then the fill sealed in base mode to the fill key with the
/// file key and HPKE's ephemeral seed given (operation `seal_pod_fill`). Tests only (rule 17).
///
/// # Errors
/// [`prepare`]'s; the envelope as rule 41 opens one; then [`fill_of`]'s; then `invalid_key` for a fill key that can't be sealed to.
#[cfg(any(test, feature = "test-inputs"))]
pub fn seal_fill_with(secret: &[u8], kem: i64, account: &[u8], stored: &Stored<'_>, request: &Request<'_>, file_key: &[u8], ikm_e: &[u8]) -> Result<Vec<u8>> {
    let checked = prepare(stored, request)?;
    let opened = envelope::open(secret, kem, &context(stored.item, stored.version)?, envelope::Authentication::Required, stored.sealed)?;
    let encoded = fill_of(account, stored, request, &checked, &opened.plaintext)?;
    fill::seal_encoded_with(&checked, request.fill, &encoded, file_key, ikm_e)
}

/// Rule 361's steps before any key is looked for: [`check_request`]'s, then the top-level page on another login site than the frame
/// (`wrong_origin`; rule 181). Gives the checked key.
///
/// # Errors
/// As above.
pub fn check_make(request: &Request<'_>) -> Result<CheckedKey> {
    let checked = check_request(request)?;
    if same_site(request.origin, request.top) { Ok(checked) } else { Err(Code::WrongOrigin) }
}

/// A login your Sylo made for one sign-up (rule 361), before it is sealed: the copy's encoding and the fill's, each wiped when dropped with the
/// password they hold, and what the Durable Object files the copy under. `Debug` shows the item and the domains alone.
pub struct Fresh {
    /// The vault item's id the copy is made as (rule 121).
    pub item: String,
    /// The domains of the copy's origin (`domain_key`): what the Durable Object files it under.
    pub domains: Vec<String>,
    /// The copy's encoding (rule 360).
    pub copy: Zeroizing<Vec<u8>>,
    /// The fill's encoding (rule 126), as [`fill_of`] makes it from the copy.
    pub fill: Zeroizing<Vec<u8>>,
}

impl core::fmt::Debug for Fresh {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.debug_struct("Fresh").field("item", &self.item).field("domains", &self.domains).finish_non_exhaustive()
    }
}

/// What a made login gives (rule 361): the seals and what the Durable Object files the copy under, and nothing that holds the password.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MadeLogin {
    /// The vault item's id the copy is made as.
    pub item: String,
    /// The domains the copy is filed under.
    pub domains: Vec<String>,
    /// The copy's seal (rule 360), at version 1.
    pub copy: Vec<u8>,
    /// The fill's seal, to the request's fill key.
    pub sealed: Vec<u8>,
}

/// A password (rule 361): four groups of six characters of `A-Z a-z 0-9` joined by `-`, each character the next byte of 32 bytes drawn at a time
/// that is under 248, taken modulo 62 so no character is likelier than another; drawn again whole until it holds an upper-case letter, a
/// lower-case letter and a digit.
pub(crate) fn password(random: &mut dyn Random) -> Result<Zeroizing<Vec<u8>>> {
    for _ in 0..MOST_DRAWS {
        let mut chars = Zeroizing::new(Vec::with_capacity(GROUPS * GROUP_LEN));
        let mut block = Zeroizing::new([0u8; 32]);
        // As many blocks at most: one almost always gives a whole password, and a source stuck on bytes over 247 never gives a character.
        for _ in 0..MOST_DRAWS {
            if chars.len() == GROUPS * GROUP_LEN {
                break;
            }
            random.fill(block.as_mut_slice())?;
            for byte in block.iter().filter(|byte| **byte < 248) {
                if chars.len() < GROUPS * GROUP_LEN {
                    let nth = usize::from(*byte).checked_rem(PASSWORD_CHARS.len()).ok_or(Code::Internal)?;
                    chars.push(*PASSWORD_CHARS.get(nth).ok_or(Code::Internal)?);
                }
            }
        }
        if chars.len() < GROUPS * GROUP_LEN {
            return Err(Code::Internal);
        }
        if chars.iter().any(u8::is_ascii_uppercase) && chars.iter().any(u8::is_ascii_lowercase) && chars.iter().any(u8::is_ascii_digit) {
            let mut joined = Zeroizing::new(Vec::with_capacity(GROUPS * GROUP_LEN + GROUPS - 1));
            for (n, group) in chars.chunks(GROUP_LEN).enumerate() {
                if n > 0 {
                    joined.push(b'-');
                }
                joined.extend_from_slice(group);
            }
            return Ok(joined);
        }
    }
    Err(Code::Internal)
}

/// Rule 361's steps once the key is held: the request run out (`expired`); the item's id and the password drawn from `random`; the copy of
/// rule 360 made of them and checked as rule 48 decodes a `pod-login` (`invalid_object` for a `username` that isn't a vault item's text); and the
/// fill [`fill_of`] makes of that copy for the request.
///
/// # Errors
/// As above; [`Code::Internal`] if `random` fails.
pub fn fresh(account: &[u8], checked: &CheckedKey, request: &Request<'_>, username: Option<&str>, random: &mut dyn Random) -> Result<Fresh> {
    if request.expires <= request.now {
        return Err(Code::Expired);
    }
    let item = vault_items::new_id(random)?;
    let password = password(random)?;
    let password = core::str::from_utf8(&password).map_err(|_| Code::Internal)?;
    let at = i64::try_from(request.now).ok().filter(|at| *at <= cbor::MAX_INT).map(Value::Int).ok_or(Code::InvalidObject)?;
    let mut map = Map::new()
        .with("v", Value::Int(1))?
        .with("type", Value::text(ObjectType::PodLogin.name()))?
        .with("account", Value::bytes(account))?
        .with("item", Value::text(&item))?
        .with("version", Value::Int(1))?
        .with("origins", Value::Array(alloc::vec![Value::text(request.origin)]))?
        .with("never", Value::Array(Vec::new()))?
        .with("at", at)?
        .with("password", Value::text(password))?
        .with("ext", Value::Map(Map::new().with(MADE, Value::text(MADE_BY_POD))?))?;
    if let Some(username) = username {
        map.insert("username", Value::text(username))?;
    }
    fill::pad(&mut map)?;
    let copy = Zeroizing::new(cbor::encode(&Value::Map(map))?);
    object::decode(ObjectType::PodLogin, &copy)?;
    let domains = alloc::vec![String::from(domain_key(host_of(request.origin)?))];
    let stored = Stored { item: &item, version: 1, sealed: &[] };
    let fill = fill_of(account, &stored, request, checked, &copy)?;
    Ok(Fresh { item, domains, copy, fill })
}

/// What adopting a copy gives the vault (rule 362): the contents of a `login` record, which a device seals at the copy's item and version 1.
/// `copy` is the opened copy's plaintext, which the caller opened with the secret of the `logins` epoch its header names.
///
/// # Errors
/// `invalid_object` for a plaintext that isn't a `pod-login` (rule 48); [`Code::WrongAccount`], then [`Code::WrongItem`], then [`Code::NotMade`],
/// then `invalid_object` for a made copy that isn't rule 360's: version 1, one origin and a `never` of no hosts (rule 362).
pub fn adopted(account: &[u8], stored: &Stored<'_>, plaintext: &[u8]) -> Result<Map> {
    let decoded = object::decode(ObjectType::PodLogin, plaintext)?;
    let copy = &decoded.map;
    if copy.get("account").and_then(Value::as_bytes) != Some(account) {
        return Err(Code::WrongAccount);
    }
    let named = copy.get("item").and_then(Value::as_text) == Some(stored.item)
        && copy.get("version").and_then(Value::as_int).and_then(|version| u64::try_from(version).ok()) == Some(stored.version);
    if !named {
        return Err(Code::WrongItem);
    }
    let made = copy.get("ext").and_then(Value::as_map).and_then(|ext| ext.get(MADE)).and_then(Value::as_text);
    if made != Some(MADE_BY_POD) {
        return Err(Code::NotMade);
    }
    let held = |name: &str| copy.get(name).and_then(Value::as_array).map(<[Value]>::len);
    invalid(stored.version == 1 && held("origins") == Some(1) && held("never") == Some(0))?;
    let mut contents = Map::new().with("origins", copy.get("origins").cloned().ok_or(Code::Internal)?)?;
    for name in ["username", "password"] {
        if let Some(value) = copy.get(name) {
            contents.insert(name, value.clone())?;
        }
    }
    let ext = Map::new().with(vault_items::FILLS, Value::text("own"))?.with(MADE, Value::text(MADE_BY_POD))?;
    contents.insert("ext", Value::Map(ext))?;
    Ok(contents)
}
