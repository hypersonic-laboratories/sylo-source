//! What a reader of the Hub checks before it trusts a byte (hub spec 1.0): the signed head (rules 4 to 6), the index (rule 9) and its entries
//! (rules 10 to 16), and the text of a soul's or skill's body (rules 11 and 12). A head is a signed object of the type `hub-head` (crypto
//! objects spec, rules 46 to 48), so it is decoded and verified here, in the core, like every other signed object.

use alloc::string::String;
use alloc::vec::Vec;

use crate::cbor::{Map, Value};
use crate::check::{check_ext, invalid, is_bytes, is_int, is_time, members};
use crate::ed25519;
use crate::error::{Code, Result};
use crate::hash::{self, HASH_LEN, KeyAlg};
use crate::json::{self, Json};
use crate::object::{self, ObjectType};
use crate::suffix;

/// The most a head may name `expires` after `issued` (rule 4): 30 days, in milliseconds.
pub const MAX_LIFE_MS: u64 = 2_592_000_000;
/// How far past the reader's clock `issued` may be (rule 6, step 7): 5 minutes, in milliseconds.
pub const SKEW_MS: u64 = 300_000;
/// The largest index (rule 9), in bytes.
pub const INDEX_LIMIT: usize = 4_194_304;
/// The most entries an index holds (rule 9).
pub const MAX_ENTRIES: usize = 2000;
/// The most withdrawals an index holds (rule 9).
pub const MAX_WITHDRAWN: usize = 10_000;
/// The most values (each scalar, array and object) an index holds: a bound of this reader, past what 2000 entries each at their longest and
/// 10000 withdrawals make (about 250000), so a document of a few bytes a value (`[]`, `0`) costs memory by a bound, not by its bytes: a
/// tree of this many values is some tens of MiB, where without the bound a 4 MiB document made one of hundreds.
pub const MAX_INDEX_VALUES: usize = 300_000;

/// A Hub key a build pins (rule 5): its key id, its public key and its generation.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct HubKey {
    /// The key id (crypto objects spec, rule 12) with the algorithm `"ed25519"`.
    pub kid: [u8; HASH_LEN],
    /// The Ed25519 public key.
    pub pk: [u8; 32],
    /// The key's generation: higher than every earlier key's of the environment.
    pub generation: u32,
}

/// The highest head a reader accepted before: its signing key's generation, then its `seq`; `{0, 0}` for none.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, PartialOrd, Ord)]
pub struct Floor {
    /// The accepted head's key's generation.
    pub generation: u32,
    /// The accepted head's `seq`.
    pub seq: u64,
}

/// A head that passed rule 6.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Accepted {
    /// The generation of the key that signed it, with its `seq` the reader's new floor.
    pub generation: u32,
    /// Its `seq`.
    pub seq: u64,
    /// The hash of the index it names.
    pub index: [u8; HASH_LEN],
    /// When it was issued.
    pub issued: u64,
    /// When it expires.
    pub expires: u64,
}

/// The members of a head's body (rule 4), checked as rule 48 asks.
pub(crate) fn check_head(body: &Map) -> Result<()> {
    members(body, &["v", "type", "env", "seq", "issued", "expires", "index", "by"], &["ext"])?;
    invalid(matches!(body.get("env").and_then(Value::as_text), Some("production" | "staging")))?;
    invalid(is_int(body.get("seq"), 1, crate::cbor::MAX_INT))?;
    invalid(is_time(body.get("issued")) && is_time(body.get("expires")))?;
    invalid(is_bytes(body.get("index"), HASH_LEN) && is_bytes(body.get("by"), HASH_LEN))?;
    check_ext(body)
}

/// Checks a head as rule 6 lists, in its order, and gives what it names.
///
/// `floor` is the highest head the reader accepted before, `current` the bytes of that head when the reader has it, and `now` its clock in
/// milliseconds. A head with the floor's own generation and `seq` passes only when it is the current head, byte for byte (it changes nothing), and is
/// `rolled_back` when it is another (rule 6) or when no `current` is given: bytes that can't be compared with the head held can't be told to be the same.
///
/// # Errors
/// Rule 48's codes for the decoding, then `wrong_env`, `unknown_key`, `bad_signature`, `invalid_object`, `rolled_back`, `not_yet_valid` and
/// `expired`; [`Code::InvalidKey`] for a pinned key that is not a valid key or whose `kid` is not its key id.
pub fn verify_head(head: &[u8], keys: &[HubKey], env: &str, floor: Floor, current: Option<&[u8]>, now: u64) -> Result<Accepted> {
    for key in keys {
        ed25519::PublicKey::parse(&key.pk)?;
        if hash::key_id(KeyAlg::Named("ed25519"), &key.pk)? != key.kid {
            return Err(Code::InvalidKey);
        }
    }
    let decoded = object::decode(ObjectType::HubHead, head)?;
    let map = &decoded.map;
    if map.get("env").and_then(Value::as_text) != Some(env) {
        return Err(Code::WrongEnv);
    }
    let by = map.get("by").and_then(Value::as_bytes).ok_or(Code::InvalidObject)?;
    let key = keys.iter().find(|key| key.kid.as_slice() == by).ok_or(Code::UnknownKey)?;
    let message = hash::signed_input(&decoded.body)?;
    if !ed25519::verify(&key.pk, &message, decoded.signature()?) {
        return Err(Code::BadSignature);
    }
    let int = |name: &str| map.get(name).and_then(Value::as_int).and_then(|int| u64::try_from(int).ok()).ok_or(Code::InvalidObject);
    let (seq, issued, expires) = (int("seq")?, int("issued")?, int("expires")?);
    if expires <= issued || expires.saturating_sub(issued) > MAX_LIFE_MS {
        return Err(Code::InvalidObject);
    }
    let ours = Floor { generation: key.generation, seq };
    if ours < floor || (ours == floor && current != Some(head)) {
        return Err(Code::RolledBack);
    }
    if issued > now.saturating_add(SKEW_MS) {
        return Err(Code::NotYetValid);
    }
    if expires <= now {
        return Err(Code::Expired);
    }
    let index: [u8; HASH_LEN] = map.get("index").and_then(Value::as_bytes).and_then(|bytes| bytes.try_into().ok()).ok_or(Code::InvalidObject)?;
    Ok(Accepted { generation: key.generation, seq, index, issued, expires })
}

// ---- text -----------------------------------------------------------------------------------------------------------------------------

/// A control character (U+0000 to U+001F, U+007F to U+009F).
const fn is_control(c: char) -> bool {
    matches!(c, '\u{0}'..='\u{1f}' | '\u{7f}'..='\u{9f}')
}

fn code_points(text: &str) -> usize {
    text.chars().count()
}

/// Text of the commands spec: one line, well formed, no control character, no space at either end; and, of this reader, no character that
/// hides itself (see [`hides_text`]), which the person couldn't see in a title, an ask put into their composer, or a line of a body.
fn is_text(text: &str, low: usize, high: usize) -> bool {
    let length = code_points(text);
    (low..=high).contains(&length)
        && length > 0
        && !text.chars().any(|c| is_control(c) || hides_text(c))
        && !text.starts_with(char::is_whitespace)
        && !text.ends_with(char::is_whitespace)
}

/// Prose: as text, but with line feeds; nothing else is white space at either end.
fn is_prose(text: &str, low: usize, high: usize) -> bool {
    let length = code_points(text);
    (low..=high).contains(&length)
        && length > 0
        && !text.chars().any(|c| (is_control(c) && c != '\n') || hides_text(c))
        && !text.starts_with(char::is_whitespace)
        && !text.ends_with(char::is_whitespace)
}

/// A name: lowercase ASCII letters and digits in words joined by single hyphens, starting with a letter, of 1 to `high` characters.
fn is_name(text: &str, high: usize) -> bool {
    text.len() <= high
        && text.bytes().next().is_some_and(|byte| byte.is_ascii_lowercase())
        && text.split('-').all(|word| !word.is_empty() && word.bytes().all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit()))
}

/// A hash: 64 lowercase hex digits.
fn is_hash(text: &str) -> bool {
    text.len() == 64 && text.bytes().all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

/// A date, `YYYY-MM-DD`, that exists.
fn is_date(text: &str) -> bool {
    let bytes = text.as_bytes();
    let digits = |from: usize, to: usize| bytes.get(from..to).filter(|part| part.iter().all(u8::is_ascii_digit));
    let number = |part: &[u8]| part.iter().fold(0_u32, |sum, digit| sum.saturating_mul(10).saturating_add(u32::from(digit.saturating_sub(b'0'))));
    let (Some(year), Some(month), Some(day)) = (digits(0, 4), digits(5, 7), digits(8, 10)) else {
        return false;
    };
    if bytes.len() != 10 || bytes.get(4) != Some(&b'-') || bytes.get(7) != Some(&b'-') {
        return false;
    }
    let (year, month, day) = (number(year), number(month), number(day));
    let leap = (year % 4 == 0 && year % 100 != 0) || year % 400 == 0;
    let last = match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 => 28_u32.saturating_add(u32::from(leap)),
        _ => return false,
    };
    (1..=last).contains(&day)
}

/// An `https` address of at most 2048 characters with a host and no white space or control character.
fn is_source(text: &str) -> bool {
    text.len() <= 2048
        && text.chars().all(|c| c.is_ascii_graphic())
        && text.strip_prefix("https://").is_some_and(|rest| {
            // A host name, never an address, and no user part or port before the path (`https://@evil` names the host after the `@`).
            let host = rest.split(['/', '?', '#']).next().unwrap_or("");
            is_host(host) && !reads_as_address(host) && host.contains('.')
        })
}

/// A site a skill's run may open: a host name that is a registrable domain or below one, never a public suffix (`com`, `co.uk`), so a listed
/// site can't be every site under it (the commands spec, rule 184, takes a site's subdomains too), and never an address.
fn is_site(text: &str) -> bool {
    is_host(text) && !reads_as_address(text) && suffix::registrable_domain(text).is_ok()
}

/// Whether a browser's address parser takes a host for an IPv4 address: a last label of digits only, or `0x` and hex digits (`127.1`,
/// `0x7f.0x1`), however many labels come before it.
fn reads_as_address(host: &str) -> bool {
    let last = host.rsplit('.').next().unwrap_or("");
    let hex = last.strip_prefix("0x").is_some_and(|rest| rest.bytes().all(|byte| byte.is_ascii_hexdigit()));
    (!last.is_empty() && last.bytes().all(|byte| byte.is_ascii_digit())) || hex
}

/// A host name, lowercase, of dot-separated labels of letters, digits and hyphens.
fn is_host(text: &str) -> bool {
    text.len() <= 253
        && text.split('.').all(|label| {
            (1..=63).contains(&label.len())
                && !label.starts_with('-')
                && !label.ends_with('-')
                && label.bytes().all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-')
        })
}

/// A character that doesn't show, or shows blank, or changes how the text around it shows: every format character (Cf) but the zero-width
/// non-joiner and joiner (which some scripts and emoji need), the line and paragraph separators (Zl, Zp), and what Unicode lists as ignorable in
/// display (variation selectors, the combining grapheme joiner, Hangul and Mongolian fillers, the tag block). The personality slot refuses the
/// first two kinds (client protocol, rules 615 and 234); the Hub's text refuses all and the private-use and unassigned code points as well (Co, Cn; `unassigned.rs`), since a title, an ask put in the composer or a line of a
/// body that a reviewer can't see is a message to the model that no one read.
fn hides_text(c: char) -> bool {
    crate::unassigned::is_unassigned(c) || hides_mark(c)
}

fn hides_mark(c: char) -> bool {
    matches!(
        c,
        '\u{ad}'
            | '\u{34f}'
            | '\u{600}'..='\u{605}'
            | '\u{61c}'
            | '\u{6dd}'
            | '\u{70f}'
            | '\u{890}'..='\u{891}'
            | '\u{8e2}'
            | '\u{115f}'..='\u{1160}'
            | '\u{17b4}'..='\u{17b5}'
            | '\u{180b}'..='\u{180f}'
            | '\u{200b}'
            | '\u{200e}'..='\u{200f}'
            | '\u{2028}'..='\u{202e}'
            | '\u{2060}'..='\u{206f}'
            | '\u{3164}'
            | '\u{fe00}'..='\u{fe0f}'
            | '\u{feff}'
            | '\u{ffa0}'
            | '\u{fff0}'..='\u{fffb}'
            | '\u{110bd}'
            | '\u{110cd}'
            | '\u{13430}'..='\u{1343f}'
            | '\u{1bca0}'..='\u{1bca3}'
            | '\u{1d173}'..='\u{1d17a}'
            | '\u{e0000}'..='\u{e0fff}'
    )
}

/// The personality slot's estimate (client protocol, rule 615), in hundredths of a token: 0.35 for an ASCII character, 1 for a digit, 2 below
/// U+0800, 3 elsewhere in the Basic Multilingual Plane and 4 beyond it.
fn personality_weight(c: char) -> u64 {
    match u32::from(c) {
        _ if c.is_ascii_digit() => 100,
        0..=0x7f => 35,
        0x80..=0x7ff => 200,
        0x800..=0xffff => 300,
        _ => 400,
    }
}

/// A soul's body (rule 11): text the personality takes.
fn check_soul_body(body: &str) -> Result<()> {
    let weight = body.chars().map(personality_weight).fold(0_u64, u64::saturating_add);
    let plain = !body.chars().any(|c| (is_control(c) && c != '\n') || hides_text(c));
    let ends = !body.is_empty() && !body.starts_with(char::is_whitespace) && !body.ends_with(char::is_whitespace);
    entry(plain && ends && code_points(body) <= 800 && weight.div_ceil(100) <= 280)
}

/// A skill's body (rule 12): Markdown of 1 to 16000 code points, with no front matter and no HTML.
fn check_skill_body(body: &str) -> Result<()> {
    let length = code_points(body);
    let controls = body.chars().any(|c| (is_control(c) && c != '\n' && c != '\t') || hides_text(c));
    let front_matter = body.starts_with("---");
    let mut tags = body.char_indices().filter(|(_, c)| *c == '<').filter_map(|(at, _)| body.get(at.saturating_add(1)..)?.chars().next());
    let html = tags.any(|next| next.is_ascii_alphabetic() || matches!(next, '/' | '!' | '?'));
    entry((1..=16_000).contains(&length) && !controls && !front_matter && !html)
}

#[expect(clippy::fn_params_excessive_bools, reason = "the one parameter is the condition a rule states; no enum would say more")]
fn entry(condition: bool) -> Result<()> {
    if condition { Ok(()) } else { Err(Code::InvalidEntry) }
}

// ---- entries --------------------------------------------------------------------------------------------------------------------------

fn text_of<'a>(value: &'a Json, name: &str) -> Option<&'a str> {
    value.member(name)?.as_text()
}

fn int_in(value: &Json, name: &str, low: i64, high: i64) -> bool {
    matches!(value.member(name), Some(Json::Int(int)) if (low..=high).contains(int))
}

fn items<'a>(value: &'a Json, name: &str, low: usize, high: usize) -> Option<&'a [Json]> {
    match value.member(name)? {
        Json::Array(items) if (low..=high).contains(&items.len()) => Some(items),
        Json::Array(_) | Json::Null | Json::Bool(_) | Json::Int(_) | Json::Text(_) | Json::Object(_) => None,
    }
}

/// Texts of `low` to `high` code points in an array of `count` items.
fn texts<'a>(value: &'a Json, name: &str, count: (usize, usize), length: (usize, usize)) -> Option<Vec<&'a str>> {
    items(value, name, count.0, count.1)?.iter().map(|item| item.as_text().filter(|text| is_text(text, length.0, length.1))).collect()
}

fn distinct(list: &[&str]) -> bool {
    list.iter().enumerate().all(|(at, each)| !list.iter().skip(at.saturating_add(1)).any(|other| other == each))
}

fn hashes(value: &Json, name: &str, count: (usize, usize)) -> Option<Vec<String>> {
    items(value, name, count.0, count.1)?.iter().map(|item| item.as_text().filter(|text| is_hash(text)).map(String::from)).collect()
}

/// A command name in `uses` (rule 12): `<namespace> <action>`, two names of up to 24 code points, and not one a skill may not use: one that starts a
/// task or a routine, any `skill` action but `inspect` (which only reads another item as data and follows nothing), hands words to a task or a coding
/// session no skill restricts (`task steer`, `remote send`, `start` and `answer`), or runs a program in the box (`computer run`).
fn is_use(text: &str) -> bool {
    let Some((namespace, action)) = text.split_once(' ') else {
        return false;
    };
    is_name(namespace, 24)
        && is_name(action, 24)
        && !(namespace == "skill" && action != "inspect")
        && !matches!(
            (namespace, action),
            ("task", "start" | "steer") | ("schedule", "create" | "update") | ("remote", "send" | "start" | "answer") | ("computer", "run")
        )
}

fn is_need(text: &str) -> bool {
    matches!(text, "browser" | "mail" | "calendar" | "remote") || text.strip_prefix("app:").is_some_and(|connector| is_name(connector, 48))
}

fn check_common(value: &Json) -> Result<()> {
    let id = text_of(value, "id").filter(|id| is_name(id, 48));
    entry(id.is_some())?;
    entry(int_in(value, "version", 1, 2_147_483_647))?;
    entry(text_of(value, "title").is_some_and(|text| is_text(text, 1, 40)))?;
    entry(text_of(value, "subtitle").is_some_and(|text| is_text(text, 1, 80)))?;
    entry(text_of(value, "description").is_some_and(|text| is_prose(text, 1, 1200)))?;
    entry(text_of(value, "by") == Some("Sylo"))?;
    entry(text_of(value, "reviewed").is_some_and(is_date))?;
    entry(text_of(value, "source").is_some_and(is_source))?;
    entry(text_of(value, "picture").is_some_and(is_hash))?;
    entry(int_in(value, "rank", 0, 1000))
}

fn check_soul(value: &Json, body: Option<&str>) -> Result<()> {
    entry(text_of(value, "body").is_some_and(is_hash))?;
    entry(text_of(value, "tone").is_some_and(|text| is_text(text, 1, 24)))?;
    let sample = items(value, "sample", 1, 10);
    entry(sample.is_some_and(|lines| {
        lines.iter().all(|line| matches!(text_of(line, "from"), Some("person" | "sylo")) && text_of(line, "text").is_some_and(|text| is_text(text, 1, 280)))
    }))?;
    body.map_or(Ok(()), check_soul_body)
}

fn check_skill(value: &Json, body: Option<&str>, withdrawn: &[&str]) -> Result<()> {
    let own = text_of(value, "body").filter(|hash| is_hash(hash));
    entry(own.is_some())?;
    if value.member("past").is_some() {
        let past = hashes(value, "past", (0, 16));
        entry(past.is_some_and(|past| past.iter().all(|hash| !is_withdrawn(withdrawn, hash))))?;
    }
    entry(texts(value, "asks", (1, 3), (1, 120)).is_some())?;
    let uses = texts(value, "uses", (1, 16), (1, 49)).filter(|uses| distinct(uses) && uses.iter().all(|each| is_use(each)));
    entry(uses.is_some())?;
    let sites = texts(value, "sites", (0, 16), (1, 253)).filter(|sites| distinct(sites) && sites.iter().all(|each| is_site(each)));
    entry(sites.is_some())?;
    let needs = texts(value, "needs", (0, 4), (1, 55)).filter(|needs| distinct(needs) && needs.iter().all(|each| is_need(each)));
    entry(needs.is_some())?;
    if value.member("files").is_some() {
        let files = items(value, "files", 0, 8);
        let listed: Option<Vec<&str>> = files.and_then(|files| files.iter().map(|file| text_of(file, "name")).collect());
        let named = listed.filter(|each| {
            distinct(each)
                && each.iter().all(|name| name.strip_prefix("references/").and_then(|rest| rest.strip_suffix(".md")).is_some_and(|stem| is_name(stem, 40)))
        });
        entry(named.is_some())?;
        entry(files.is_some_and(|files| {
            files.iter().all(|file| text_of(file, "hash").is_some_and(is_hash) && text_of(file, "about").is_some_and(|about| is_text(about, 1, 80)))
        }))?;
    }
    body.map_or(Ok(()), check_skill_body)
}

fn check_app(value: &Json) -> Result<()> {
    entry(text_of(value, "app").is_some_and(|app| is_name(app, 24)))?;
    entry(hashes(value, "pictures", (0, 6)).is_some())?;
    entry(texts(value, "abilities", (1, 12), (1, 80)).is_some())?;
    let reaches = items(value, "reaches", 0, 8);
    entry(reaches.is_some_and(|list| {
        list.iter().all(|each| text_of(each, "what").is_some_and(|text| is_text(text, 1, 60)) && text_of(each, "why").is_some_and(|text| is_text(text, 1, 120)))
    }))?;
    entry(texts(value, "never", (0, 4), (1, 80)).is_some())?;
    let works = texts(value, "works", (1, 3), (1, 7)).filter(|works| distinct(works) && works.iter().all(|each| matches!(*each, "phone" | "desktop" | "web")));
    entry(works.is_some())?;
    check_runtime(value)
}

/// An app that runs from a bundle (hub 1.5, rule 27): `runtime` is `isolate`, with the hashes of its code and of its manifest; an app with neither
/// of the three is a page about an app the build has, and one with only some is refused.
fn check_runtime(value: &Json) -> Result<()> {
    let runtime = value.member("runtime");
    if runtime.is_none() {
        return entry(value.member("bundle").is_none() && value.member("manifest").is_none());
    }
    entry(text_of(value, "runtime") == Some("isolate"))?;
    entry(text_of(value, "bundle").is_some_and(is_hash))?;
    entry(text_of(value, "manifest").is_some_and(is_hash))
}

/// What `check_entry` gives: the entry's id and kind.
pub type Checked = (String, &'static str);

fn kind_of(value: &Json) -> Option<&'static str> {
    match text_of(value, "kind")? {
        "soul" => Some("soul"),
        "skill" => Some("skill"),
        "app" => Some("app"),
        _ => None,
    }
}

/// Checks one entry by rules 10 to 13 and, when `body` is given, its body by its kind's rule; an entry whose `body` is among `withdrawn` is
/// [`Code::Withdrawn`], after every other check.
///
/// # Errors
/// [`Code::InvalidEntry`], then [`Code::Withdrawn`].
pub fn check_entry(value: &Json, body: Option<&str>, withdrawn: &[&str]) -> Result<Checked> {
    let mut sorted = withdrawn.to_vec();
    sorted.sort_unstable();
    check_entry_with(value, body, &sorted)
}

/// Whether `hash` is among `withdrawn`, which is sorted: a search by halves, so an index of many withdrawals and many hashes to look up is read
/// in time to match.
fn is_withdrawn(withdrawn: &[&str], hash: &str) -> bool {
    withdrawn.binary_search(&hash).is_ok()
}

/// [`check_entry`] with the withdrawn hashes already sorted.
fn check_entry_with(value: &Json, body: Option<&str>, withdrawn: &[&str]) -> Result<Checked> {
    entry(matches!(value, Json::Object(_)))?;
    let kind = kind_of(value).ok_or(Code::InvalidEntry)?;
    check_common(value)?;
    match kind {
        "soul" => check_soul(value, body)?,
        "skill" => check_skill(value, body, withdrawn)?,
        _ => check_app(value)?,
    }
    if ["body", "bundle", "manifest"].iter().any(|name| text_of(value, name).is_some_and(|hash| is_withdrawn(withdrawn, hash))) {
        return Err(Code::Withdrawn);
    }
    Ok((String::from(text_of(value, "id").ok_or(Code::Internal)?), kind))
}

// ---- the index ------------------------------------------------------------------------------------------------------------------------

/// What `check_index` gives (rule 16): the ids of the entries read, in the index's order, and each entry skipped with its code.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Read {
    /// The ids of the entries read.
    pub entries: Vec<String>,
    /// The `id` an entry gave (empty if none) and why it was skipped, in the index's order.
    pub skipped: Vec<(String, Code)>,
}

#[expect(clippy::fn_params_excessive_bools, reason = "the one parameter is the condition a rule states; no enum would say more")]
fn index(condition: bool) -> Result<()> {
    if condition { Ok(()) } else { Err(Code::InvalidIndex) }
}

fn check_withdrawn(list: &[Json]) -> Result<Vec<&str>> {
    let mut hashes = Vec::with_capacity(list.len());
    for each in list {
        let Json::Object(members) = each else {
            return Err(Code::InvalidIndex);
        };
        index(members.len() == 3)?;
        index(text_of(each, "entry").is_some_and(|id| is_name(id, 48)))?;
        index(matches!(text_of(each, "why"), Some("security" | "broken" | "retired")))?;
        hashes.push(text_of(each, "hash").filter(|hash| is_hash(hash)).ok_or(Code::InvalidIndex)?);
    }
    // Sorted once, for the search by halves each entry's `body` and `past` make.
    hashes.sort_unstable();
    Ok(hashes)
}

fn check_story(story: &Json) -> Result<()> {
    let Json::Object(members) = story else {
        return Err(Code::InvalidIndex);
    };
    index(members.len() == 4)?;
    index(text_of(story, "entry").is_some_and(|id| is_name(id, 48)))?;
    index(text_of(story, "title").is_some_and(|text| is_text(text, 1, 60)))?;
    index(text_of(story, "subtitle").is_some_and(|text| is_text(text, 1, 120)))?;
    index(text_of(story, "picture").is_some_and(is_hash))
}

/// Reads an index by rules 9 and 16: its members as rule 9 lists them, then each entry by [`check_entry`] with the index's own withdrawals.
///
/// # Errors
/// [`Code::UnsupportedVersion`] when `hub` is another integer than 1; [`Code::InvalidIndex`] for anything else that rule 9 refuses.
pub fn check_index(text: &[u8]) -> Result<Read> {
    index(text.len() <= INDEX_LIMIT)?;
    let document = json::read_bounded(text, MAX_INDEX_VALUES).ok_or(Code::InvalidIndex)?;
    let Json::Object(top) = &document else {
        return Err(Code::InvalidIndex);
    };
    match document.member("hub") {
        Some(Json::Int(1)) => {}
        Some(Json::Int(_)) => return Err(Code::UnsupportedVersion),
        _ => return Err(Code::InvalidIndex),
    }
    index(top.iter().all(|(name, _)| matches!(name.as_str(), "hub" | "entries" | "withdrawn" | "story")))?;
    let entries = items(&document, "entries", 0, MAX_ENTRIES).ok_or(Code::InvalidIndex)?;
    let withdrawn = check_withdrawn(items(&document, "withdrawn", 0, MAX_WITHDRAWN).ok_or(Code::InvalidIndex)?)?;
    if let Some(story) = document.member("story") {
        check_story(story)?;
    }
    index(entries.iter().all(|each| matches!(each, Json::Object(_))))?;
    let mut ids: Vec<&str> = entries.iter().filter(|each| kind_of(each).is_some()).filter_map(|each| text_of(each, "id")).collect();
    ids.sort_unstable();
    // The ids that more than one entry gives.
    let repeated: Vec<&str> = ids.windows(2).filter_map(|pair| if let [a, b] = pair { (a == b).then_some(*a) } else { None }).collect();
    let mut read = Read { entries: Vec::new(), skipped: Vec::new() };
    for each in entries {
        // An entry of a kind this version doesn't know is in neither list (rule 15).
        if kind_of(each).is_none() && text_of(each, "kind").is_some_and(|kind| !kind.is_empty()) {
            continue;
        }
        let id = String::from(text_of(each, "id").unwrap_or(""));
        let duplicate = repeated.contains(&id.as_str());
        // Both entries of a repeated id are skipped, whatever else is wrong with either (rule 16).
        match check_entry_with(each, None, &withdrawn) {
            Ok((id, _)) if !duplicate => read.entries.push(id),
            Ok(_) => read.skipped.push((id, Code::InvalidEntry)),
            Err(code) => read.skipped.push((id, if duplicate { Code::InvalidEntry } else { code })),
        }
    }
    Ok(read)
}
