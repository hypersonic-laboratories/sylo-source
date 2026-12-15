//! A server a person runs for themselves (crypto objects spec, rules 363 to 369): the server proof its identity key signs, fresh for each
//! nonce a device draws (rule 363), its check in the order that acts on nothing unauthenticated before the signature and the pin (rule 364),
//! and the one normalisation of an origin, which the address the person types and every origin a proof names go through.

use alloc::string::String;
use alloc::vec::Vec;

use subtle::ConstantTimeEq as _;

use crate::cbor::{Map, Value};
use crate::check::{check_ext, invalid, is_bytes, is_host_text, is_port_text, members};
use crate::ed25519::{self, Seed};
use crate::error::{Code, Result};
use crate::hash::{self, HASH_LEN, KeyAlg, key_id};
use crate::make::sign_object_of;
use crate::object::{self, ObjectType};
use crate::random::Random;
use crate::sign::SigningKey;

/// The critical extension of a head and of a pairing offer that names the account's server, by its key id (rule 367).
pub const SERVER_EXTENSION: &str = "!server";
/// The non-critical extension of a server proof that says the server signs a proof in every `welcome` and `rekey` (rules 363 and 369).
pub const PROVES: &str = "proves";
/// The length of a proof's nonce.
pub const NONCE_LEN: usize = 32;
/// The longest origin (rule 363).
const ORIGIN_LIMIT: usize = 255;
/// The longest address `normalise_origin` reads: anything longer can't give an origin of 255 bytes with at most `:443/` dropped.
const ADDRESS_LIMIT: usize = 260;
/// The environments a server checks under (rule 363).
const ENVIRONMENTS: [&str; 2] = ["production", "staging"];
/// How a sign-in code reaches the person (rule 363).
const CODES: [&str; 2] = ["email", "printed"];
/// The members every server proof has.
const MEMBERS: [&str; 12] = ["v", "type", "use", "env", "identity", "origin", "connect", "api", "release", "apiVersion", "code", "nonce"];

/// A proof's `use` (rule 363).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Use {
    /// Asked over HTTP, before a device sends the server anything else.
    Server,
    /// Inside a connection's `welcome` or `rekey`, naming its activation and account.
    Connection,
}

impl Use {
    /// The text the member holds.
    pub const fn name(self) -> &'static str {
        match self {
            Self::Server => "server",
            Self::Connection => "connection",
        }
    }

    /// The `use` named `name`.
    pub fn from_name(name: &str) -> Option<Self> {
        [Self::Server, Self::Connection].into_iter().find(|kind| kind.name() == name)
    }
}

/// Whether `text` is an IPv4 address in dotted decimal: four numbers from 0 to 255, each without a leading zero (rule 363).
fn is_ipv4(text: &str) -> bool {
    let parts: Vec<&str> = text.split('.').collect();
    parts.len() == 4
        && parts.iter().all(|part| {
            (1..=3).contains(&part.len())
                && part.bytes().all(|byte| byte.is_ascii_digit())
                && (part.len() == 1 || !part.starts_with('0'))
                && part.parse::<u16>().is_ok_and(|value| value <= 255)
        })
}

/// The eight groups of an IPv6 address written with lowercase hex, at most one `::` and no dotted tail.
fn ipv6_groups(text: &str) -> Option<[u16; 8]> {
    if text.is_empty() || !text.bytes().all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte) || byte == b':') {
        return None;
    }
    let groups = |part: &str| -> Option<Vec<u16>> {
        if part.is_empty() {
            return Some(Vec::new());
        }
        part.split(':').map(|group| if (1..=4).contains(&group.len()) { u16::from_str_radix(group, 16).ok() } else { None }).collect()
    };
    let (head, tail) = match text.split_once("::") {
        Some((head, tail)) if !tail.contains("::") => (groups(head)?, Some(groups(tail)?)),
        Some(_) => return None,
        None => (groups(text)?, None),
    };
    let mut all = [0u16; 8];
    match tail {
        None if head.len() == 8 => all.copy_from_slice(&head),
        // `::` stands for at least one zero group.
        Some(tail) if head.len().checked_add(tail.len())? <= 7 => {
            all.get_mut(..head.len())?.copy_from_slice(&head);
            all.get_mut(8usize.checked_sub(tail.len())?..)?.copy_from_slice(&tail);
        }
        _ => return None,
    }
    Some(all)
}

/// An IPv6 address as the WHATWG URL standard serializes one: lowercase hex without leading zeros, the first longest run of two or more zero
/// groups written `::`.
fn ipv6_text(groups: &[u16; 8]) -> String {
    let mut best: Option<(usize, usize)> = None;
    let mut run: Option<(usize, usize)> = None;
    for (at, group) in groups.iter().enumerate() {
        run = if *group == 0 { Some(run.map_or((at, 1), |(start, len)| (start, len.saturating_add(1)))) } else { None };
        if let Some((start, len)) = run
            && len >= 2
            && best.is_none_or(|(_, longest)| len > longest)
        {
            best = Some((start, len));
        }
    }
    let hex = |group: &u16| alloc::format!("{group:x}");
    match best {
        None => groups.iter().map(hex).collect::<Vec<_>>().join(":"),
        Some((start, len)) => {
            let end = start.saturating_add(len);
            let before = groups.get(..start).unwrap_or_default().iter().map(hex).collect::<Vec<_>>().join(":");
            let after = groups.get(end..).unwrap_or_default().iter().map(hex).collect::<Vec<_>>().join(":");
            alloc::format!("{before}::{after}")
        }
    }
}

/// Whether `text` is an IPv6 address in brackets, written exactly as it serializes.
fn is_ipv6_bracketed(text: &str) -> bool {
    let Some(inner) = text.strip_prefix('[').and_then(|rest| rest.strip_suffix(']')) else {
        return false;
    };
    ipv6_groups(inner).is_some_and(|groups| ipv6_text(&groups) == inner)
}

/// An authority, `host` or `host:port`, split into its host and port, the host in one of rule 363's forms. The port's text is not checked.
fn host_and_port(rest: &str) -> Option<(&str, Option<&str>)> {
    if rest.starts_with('[') {
        let close = rest.find(']')?;
        let (host, tail) = rest.split_at(close.checked_add(1)?);
        let port = if tail.is_empty() { None } else { Some(tail.strip_prefix(':')?) };
        return is_ipv6_bracketed(host).then_some((host, port));
    }
    let (host, port) = match rest.split_once(':') {
        Some((host, port)) => (host, Some(port)),
        None => (rest, None),
    };
    (is_ipv4(host) || (is_host_text(host) && !ends_in_a_number(host))).then_some((host, port))
}

/// The URL Standard's "ends in a number checker" (host parser, step 7), which fetch runs on every host: with a final empty label dropped, the last
/// label is a number if it is ASCII digits alone, or `0x` or `0X` followed by zero or more ASCII hex digits (its IPv4 number parser). Such a host
/// is parsed as IPv4 whatever its other labels say (`1.2.3.0x4` is 1.2.3.4, `0x7f.0x0.0x0.0x1` is 127.0.0.1, `1.0x4` is 1.0.0.4), so a host
/// that ends in a number and isn't an IPv4 address in its dotted decimal form would be a second spelling of one: rule 363 refuses it.
fn ends_in_a_number(host: &str) -> bool {
    let host = host.strip_suffix('.').unwrap_or(host);
    let last = host.rsplit('.').next().unwrap_or(host);
    let hex = last.strip_prefix("0x").or_else(|| last.strip_prefix("0X"));
    (!last.is_empty() && last.bytes().all(|byte| byte.is_ascii_digit())) || hex.is_some_and(|digits| digits.bytes().all(|byte| byte.is_ascii_hexdigit()))
}

/// The host of an address of `scheme` in rule 363's form, with a port other than 443 if any, and `suffix` after it.
fn host_of<'a>(text: &'a str, scheme: &str, suffix: &str) -> Option<&'a str> {
    let rest = text.strip_prefix(scheme)?.strip_suffix(suffix)?;
    let (host, port) = host_and_port(rest)?;
    port.is_none_or(is_port_text).then_some(host)
}

/// Whether `text` is an origin in rule 363's form, giving its host.
fn origin_host(text: &str) -> Option<&str> {
    host_of(text, "https://", "").filter(|_| text.len() <= ORIGIN_LIMIT)
}

/// What the person typed, read into an origin by rule 363's one normalisation (operation `normalise_origin`): optionally `https://`, a host,
/// optionally a port, optionally one `/`; `:443` and the `/` dropped, nothing else changed.
///
/// # Errors
/// [`Code::InvalidObject`] for anything else: another scheme, upper case, a path, a query or fragment, userinfo, a zone id, a trailing dot, an
/// IPv4 address in another form, an IPv6 address out of its serialized form, a bad port, or an origin past 255 bytes.
pub fn normalise_origin(address: &str) -> Result<String> {
    if address.len() > ADDRESS_LIMIT {
        return Err(Code::InvalidObject);
    }
    let rest = match address.strip_prefix("https://") {
        Some(rest) => rest,
        None if address.contains("://") => return Err(Code::InvalidObject),
        None => address,
    };
    let rest = rest.strip_suffix('/').unwrap_or(rest);
    let (host, port) = host_and_port(rest).ok_or(Code::InvalidObject)?;
    let origin = match port {
        None | Some("443") => alloc::format!("https://{host}"),
        Some(port) if is_port_text(port) => alloc::format!("https://{host}:{port}"),
        Some(_) => return Err(Code::InvalidObject),
    };
    invalid(origin.len() <= ORIGIN_LIMIT)?;
    Ok(origin)
}

/// A release's text (rule 363): 1 to 64 code points, no control character, no line or paragraph separator.
fn is_release(value: Option<&Value>) -> bool {
    value.and_then(Value::as_text).is_some_and(|text| {
        (1..=64).contains(&text.chars().count()) && !text.chars().any(|c| matches!(c, '\u{0}'..='\u{1f}' | '\u{7f}'..='\u{9f}' | '\u{2028}' | '\u{2029}'))
    })
}

/// An API version (rule 363): two whole numbers of 1 to 9 digits, each without a leading zero but `0` itself, joined by `.`.
fn is_api_version(value: Option<&Value>) -> bool {
    let number = |text: &str| (1..=9).contains(&text.len()) && text.bytes().all(|byte| byte.is_ascii_digit()) && (text.len() == 1 || !text.starts_with('0'));
    value.and_then(Value::as_text).and_then(|text| text.split_once('.')).is_some_and(|(major, minor)| number(major) && number(minor))
}

fn text_member<'a>(map: &'a Map, name: &str) -> Result<&'a str> {
    map.get(name).and_then(Value::as_text).ok_or(Code::InvalidObject)
}

/// Rule 363's members of a server proof, at decoding (rule 48, step 7).
pub(crate) fn check_proof(map: &Map) -> Result<()> {
    let kind = map.get("use").and_then(Value::as_text).and_then(Use::from_name).ok_or(Code::InvalidObject)?;
    match kind {
        Use::Server => members(map, &MEMBERS, &["ext"])?,
        Use::Connection => {
            let mut required = Vec::from(MEMBERS);
            required.extend_from_slice(&["aud", "account"]);
            members(map, &required, &["ext"])?;
            invalid(is_bytes(map.get("aud"), HASH_LEN) && is_bytes(map.get("account"), HASH_LEN))?;
        }
    }
    invalid(map.get("env").and_then(Value::as_text).is_some_and(|env| ENVIRONMENTS.contains(&env)))?;
    invalid(is_bytes(map.get("identity"), ed25519::KEY_LEN) && is_bytes(map.get("nonce"), NONCE_LEN))?;
    let host = origin_host(text_member(map, "origin")?).ok_or(Code::InvalidObject)?;
    // `connect` and `api` are on the origin's very host, so a proof can never send a device to another one.
    invalid(host_of(text_member(map, "connect")?, "wss://", "/connect") == Some(host))?;
    invalid(origin_host(text_member(map, "api")?) == Some(host))?;
    invalid(is_release(map.get("release")) && is_api_version(map.get("apiVersion")))?;
    invalid(map.get("code").and_then(Value::as_text).is_some_and(|code| CODES.contains(&code)))?;
    check_ext(map)?;
    let proves = map.get("ext").and_then(Value::as_map).and_then(|ext| ext.get(PROVES));
    invalid(proves.is_none_or(|proves| proves.as_bool() == Some(true)))
}

/// The key id (rule 12) of a server's identity key: a server's id, which `!server` and an instance's server hold (rule 367).
///
/// # Errors
/// [`Code::Internal`] only if the encoder fails.
pub fn server_id(identity: &[u8; ed25519::KEY_LEN]) -> Result<[u8; HASH_LEN]> {
    key_id(KeyAlg::Named("ed25519"), identity)
}

/// How many symbols a fingerprint has, and how many a group shows (rule 366).
const FINGERPRINT_SYMBOLS: usize = 20;
const FINGERPRINT_GROUP: usize = 5;

/// A server's fingerprint from its id (rule 366): the id's first 16 bytes as a big-endian integer, modulo 31^20, written in base 31 with the
/// pairing code's alphabet as 20 symbols, most significant first, in four groups of five joined by `-`.
///
/// # Errors
/// [`Code::Internal`] only on an arithmetic or alphabet bug.
pub fn fingerprint_of(server: &[u8; HASH_LEN]) -> Result<String> {
    let first: [u8; 16] = server.get(..16).and_then(|first| first.try_into().ok()).ok_or(Code::Internal)?;
    let base = u128::try_from(crate::pair::ALPHABET.len()).map_err(|_| Code::Internal)?;
    let modulus = base.checked_pow(u32::try_from(FINGERPRINT_SYMBOLS).map_err(|_| Code::Internal)?).ok_or(Code::Internal)?;
    let mut rest = u128::from_be_bytes(first).checked_rem(modulus).ok_or(Code::Internal)?;
    let mut symbols = [0u8; FINGERPRINT_SYMBOLS];
    for slot in symbols.iter_mut().rev() {
        let digit = usize::try_from(rest.checked_rem(base).ok_or(Code::Internal)?).map_err(|_| Code::Internal)?;
        *slot = *crate::pair::ALPHABET.get(digit).ok_or(Code::Internal)?;
        rest = rest.checked_div(base).ok_or(Code::Internal)?;
    }
    let groups = symbols.chunks(FINGERPRINT_GROUP).map(|group| String::from_utf8_lossy(group).into_owned()).collect::<Vec<_>>();
    Ok(groups.join("-"))
}

/// A server's id and fingerprint from its identity key (operation `server_fingerprint`, rule 366).
///
/// # Errors
/// [`Code::InvalidKey`] for an identity that isn't a valid key (rule 14).
pub fn fingerprint(identity: &[u8]) -> Result<([u8; HASH_LEN], String)> {
    let identity = ed25519::PublicKey::parse(identity)?.to_bytes();
    let server = server_id(&identity)?;
    Ok((server, fingerprint_of(&server)?))
}

/// A server proof signed with `seed` (rule 363): `members` with `identity` set to the seed's public key, signed and decoded as rule 48 says.
///
/// # Errors
/// The code rule 48 refuses the proof with; [`Code::Internal`] if signing fails.
pub fn make_proof(seed: &Seed, members: &Map, random: &mut dyn Random) -> Result<Vec<u8>> {
    let members = members.without(&["identity"]).with("identity", Value::bytes(&seed.public()?))?;
    sign_object_of(ObjectType::ServerProof, &members, SigningKey::Ed25519(seed), random)
}

/// What a check expects of a proof's `use`, and for a connection, the frame's activation key object and the connection's account.
#[derive(Debug, Clone, Copy)]
pub enum Expect<'a> {
    /// A proof asked over HTTP.
    Server,
    /// A proof inside a `welcome` or a `rekey`.
    Connection {
        /// The activation key object the frame carries, as it carried it.
        activation: &'a [u8],
        /// The connection's account.
        account: &'a [u8; HASH_LEN],
    },
}

/// What a check holds a proof to (rule 364): the instance's environment and server, and what the core kept for the nonce.
#[derive(Debug, Clone, Copy)]
pub struct Expected<'a> {
    /// The instance's environment.
    pub env: &'a str,
    /// The instance's server, `None` before a pin.
    pub server: Option<&'a [u8; HASH_LEN]>,
    /// The nonce the core drew and kept.
    pub nonce: &'a [u8; NONCE_LEN],
    /// The origin the device dialled, normalised.
    pub origin: &'a str,
    /// The `use` expected.
    pub expect: Expect<'a>,
}

/// What a passing proof says (rule 364).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Verified {
    /// The key id of its `identity`.
    pub server: [u8; HASH_LEN],
    /// Its `identity`.
    pub identity: [u8; ed25519::KEY_LEN],
    /// Its `env`.
    pub env: String,
    /// Its `origin`.
    pub origin: String,
    /// Its `connect`.
    pub connect: String,
    /// Its `api`.
    pub api: String,
    /// Its `release`.
    pub release: String,
    /// Its `apiVersion`.
    pub api_version: String,
    /// Its `code`.
    pub code: String,
    /// Whether its `ext` says `proves`.
    pub proves: bool,
    /// For a connection's proof, the id of the activation key object it names; `None` for a proof asked over HTTP.
    pub aud: Option<[u8; HASH_LEN]>,
}

fn same(a: &[u8], b: &[u8]) -> bool {
    bool::from(a.ct_eq(b))
}

/// What a refused proof reports beside its code (rule 364): only what the core itself checked, never a member a caller reads from the proof.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Reported {
    /// The code alone.
    Code,
    /// With `server_changed`, for a proof asked over HTTP: the fingerprint (rule 366) of the key the proof verified under.
    Fingerprint(String),
    /// With `wrong_origin`, for a proof asked over HTTP on an instance with a server: the origin the pinned key's proof for the kept nonce names.
    Origin(String),
}

/// A refused server proof (rule 364): its code, and what it reports.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Refusal {
    /// The first code of rule 364 that applies.
    pub code: Code,
    /// What the refusal reports beside it.
    pub reported: Reported,
}

impl From<Code> for Refusal {
    fn from(code: Code) -> Self {
        Self { code, reported: Reported::Code }
    }
}

/// Checks a server proof (operation `verify_server_proof`), refusing with the first code of rule 364 that applies.
///
/// # Errors
/// For a connection, rule 48's codes for its activation key object; rule 48's for the proof; then `invalid_key`, `bad_signature`,
/// `server_changed`, `wrong_env`, `wrong_use`, `wrong_challenge`, `wrong_origin`, and for a connection `wrong_audience` and `wrong_account`.
pub fn verify_proof(proof: &[u8], expected: &Expected<'_>) -> Result<Verified> {
    verify_reporting(proof, expected).map_err(|refusal| refusal.code)
}

/// [`verify_proof`], with what a refusal reports (rule 364): for a proof asked over HTTP, `server_changed` with the fingerprint of the key the
/// proof verified under, and on an instance with a server `wrong_origin` with the origin a proof by the pinned key for the kept nonce names.
///
/// # Errors
/// As [`verify_proof`], each code with its report.
pub fn verify_reporting(proof: &[u8], expected: &Expected<'_>) -> core::result::Result<Verified, Refusal> {
    let activation = match expected.expect {
        Expect::Connection { activation, .. } => Some(object::decode(ObjectType::ActivationKey, activation)?.id()?),
        Expect::Server => None,
    };
    let decoded = object::decode(ObjectType::ServerProof, proof)?;
    let map = &decoded.map;
    let identity: [u8; ed25519::KEY_LEN] = map.get("identity").and_then(Value::as_bytes).and_then(|key| key.try_into().ok()).ok_or(Code::Internal)?;
    let key = ed25519::PublicKey::parse(&identity)?;
    if !key.verify(&hash::signed_input(&decoded.body)?, decoded.signature()?) {
        return Err(Code::BadSignature.into());
    }
    let server = server_id(&identity)?;
    let over_http = matches!(expected.expect, Expect::Server);
    if expected.server.is_some_and(|pinned| !same(pinned, &server)) {
        // Step 4 passed under `identity`: the fingerprint is of the key the address answers with now, whatever else the proof says.
        let reported = if over_http { Reported::Fingerprint(fingerprint_of(&server)?) } else { Reported::Code };
        return Err(Refusal { code: Code::ServerChanged, reported });
    }
    // Only now, with the signature and the pin passed, is anything the proof says acted on.
    if text_member(map, "env")? != expected.env {
        return Err(Code::WrongEnv.into());
    }
    let kind = map.get("use").and_then(Value::as_text).and_then(Use::from_name).ok_or(Code::Internal)?;
    let wanted = match expected.expect {
        Expect::Server => Use::Server,
        Expect::Connection { .. } => Use::Connection,
    };
    if kind != wanted {
        return Err(Code::WrongUse.into());
    }
    if !map.get("nonce").and_then(Value::as_bytes).is_some_and(|nonce| same(nonce, expected.nonce)) {
        return Err(Code::WrongChallenge.into());
    }
    let origin = text_member(map, "origin")?;
    if !same(origin.as_bytes(), expected.origin.as_bytes()) {
        // On a pinned instance only the pinned key's proof for the kept nonce gets here; before a pin any key's could, so nothing is reported.
        let reported = if over_http && expected.server.is_some() { Reported::Origin(String::from(origin)) } else { Reported::Code };
        return Err(Refusal { code: Code::WrongOrigin, reported });
    }
    let aud = if let (Expect::Connection { account, .. }, Some(activation)) = (expected.expect, activation) {
        let aud: [u8; HASH_LEN] = map.get("aud").and_then(Value::as_bytes).and_then(|aud| aud.try_into().ok()).ok_or(Code::Internal)?;
        if !same(&aud, &activation) {
            return Err(Code::WrongAudience.into());
        }
        if !map.get("account").and_then(Value::as_bytes).is_some_and(|named| same(named, account)) {
            return Err(Code::WrongAccount.into());
        }
        Some(aud)
    } else {
        None
    };
    let proves = map.get("ext").and_then(Value::as_map).and_then(|ext| ext.get(PROVES)).and_then(Value::as_bool) == Some(true);
    Ok(Verified {
        server,
        identity,
        env: String::from(text_member(map, "env")?),
        origin: String::from(origin),
        connect: String::from(text_member(map, "connect")?),
        api: String::from(text_member(map, "api")?),
        release: String::from(text_member(map, "release")?),
        api_version: String::from(text_member(map, "apiVersion")?),
        code: String::from(text_member(map, "code")?),
        proves,
        aud,
    })
}

/// The server a head or an offer names in its `ext` (rule 367), once it decoded.
pub(crate) fn server_of(map: &Map) -> Option<[u8; HASH_LEN]> {
    map.get("ext").and_then(Value::as_map)?.get(SERVER_EXTENSION)?.as_bytes()?.try_into().ok()
}

/// Rule 367 on a head's or an offer's `ext` at decoding: `!server` 32 bytes, and on a head never beside `!home`.
pub(crate) fn check_ext_server(map: &Map) -> Result<()> {
    let Some(ext) = map.get("ext").and_then(Value::as_map) else {
        return Ok(());
    };
    match ext.get(SERVER_EXTENSION) {
        None => Ok(()),
        Some(server) => invalid(is_bytes(Some(server), HASH_LEN) && !ext.contains(crate::home::HOME_EXTENSION)),
    }
}

/// `members` as a device of an instance whose server is `server` signs them (rule 367): with `!server` set to it, over whatever the members
/// said, on an instance with one; unchanged on an instance with none, which refuses members that name a server.
///
/// # Errors
/// [`Code::WrongServer`] for members naming a server on an instance with none; [`Code::InvalidObject`] for an `ext` that isn't a map.
pub fn with_server(members: &Map, server: Option<&[u8; HASH_LEN]>) -> Result<Map> {
    let ext = match members.get("ext") {
        Some(ext) => Some(ext.as_map().ok_or(Code::InvalidObject)?),
        None => None,
    };
    match server {
        Some(server) => {
            let ext = ext.map_or_else(Map::new, |ext| ext.without(&[SERVER_EXTENSION])).with(SERVER_EXTENSION, Value::bytes(server))?;
            members.without(&["ext"]).with("ext", Value::Map(ext))
        }
        None if ext.is_some_and(|ext| ext.contains(SERVER_EXTENSION)) => Err(Code::WrongServer),
        None => Ok(members.clone()),
    }
}

/// The head digest (rule 332) of members a device of an instance with `server` is about to sign, with that server written in as
/// [`with_server`] writes it into the head: statements made over the digest always cover the head's `!server`.
///
/// # Errors
/// [`Code::WrongServer`] for members naming a server on an instance with none; [`Code::InvalidObject`] for an `ext` that isn't a map.
pub fn members_digest(members: &Map, server: Option<&[u8; HASH_LEN]>) -> Result<[u8; HASH_LEN]> {
    crate::rotate::members_digest(&with_server(members, server)?)
}

/// What binds a device's root to the server of the instance holding it (rules 367 and 369): that server, its account once it is in a chain,
/// and the mark that makes it seal only to proven activations. A device of an instance with no server has none.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Binding {
    /// The instance's server.
    pub server: [u8; HASH_LEN],
    /// The account, once the device is in a chain.
    pub account: Option<[u8; HASH_LEN]>,
    /// Rule 369's mark: set once, never removed.
    pub proven: bool,
}

/// A proven activation (rule 369): an activation key object a connection's server proof named, with that proof's account. Only a passing
/// connection proof makes one ([`prove_activation`]), so whoever holds one can't name an activation no proof vouched for.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Proven {
    activation: Vec<u8>,
    id: [u8; HASH_LEN],
    pk: [u8; 32],
    account: [u8; HASH_LEN],
}

impl Proven {
    /// The activation key object, as the frame carried it.
    pub fn activation(&self) -> &[u8] {
        &self.activation
    }

    /// The activation key object's id (rule 11), which an intent's `aud` and a lock opening's `activation` name.
    pub const fn id(&self) -> &[u8; HASH_LEN] {
        &self.id
    }

    /// The activation's public key, which a lock item's release is sealed to.
    pub const fn pk(&self) -> &[u8; 32] {
        &self.pk
    }

    /// The account the proof named.
    pub const fn account(&self) -> &[u8; HASH_LEN] {
        &self.account
    }

    /// A proven activation of an activation key object and an account, with no proof: the vectors' stand-in for a connection's (rule 369).
    ///
    /// # Errors
    /// Rule 48's codes for the activation key object.
    #[cfg(any(test, feature = "test-inputs"))]
    pub fn from_parts(activation: &[u8], account: &[u8; HASH_LEN]) -> Result<Self> {
        Self::of(activation, account)
    }

    fn of(activation: &[u8], account: &[u8; HASH_LEN]) -> Result<Self> {
        let decoded = object::decode(ObjectType::ActivationKey, activation)?;
        let pk = object::ActivationKey::from_decoded(&decoded)?.pk;
        Ok(Self { activation: activation.to_vec(), id: decoded.id()?, pk, account: *account })
    }
}

/// Checks a connection's server proof (rule 364, `use` `"connection"`) and gives the proven activation it vouches for (rule 369): the
/// frame's activation key object, with the account the proof named.
///
/// # Errors
/// As [`verify_proof`]; [`Code::Internal`] when `expected` asks for an HTTP proof.
pub fn prove_activation(proof: &[u8], expected: &Expected<'_>) -> Result<(Verified, Proven)> {
    let Expect::Connection { activation, account } = expected.expect else {
        return Err(Code::Internal);
    };
    let verified = verify_proof(proof, expected)?;
    let proven = Proven::of(activation, account)?;
    Ok((verified, proven))
}

/// How many activations one connection's proofs prove at most (rule 364). Its record of them refuses an older one again, so it is kept whole:
/// past this a new activation is refused and the app opens a new connection, with a new nonce.
pub const CONNECTION_ACTIVATIONS: usize = 256;

/// The activations a connection's proofs have proven, in order (rule 364): its proofs move forward, so a replayed proof of an activation the
/// connection has moved past is refused, while its latest may come again (an object re-sends its current activation when keys are missing).
#[derive(Debug, Clone, Default)]
pub struct Forward {
    proven: Vec<[u8; HASH_LEN]>,
}

impl Forward {
    /// Takes the activation `id` a passing proof of the connection names.
    ///
    /// # Errors
    /// [`Code::SupersededActivation`] for one the connection proved before its latest; [`Code::TooLarge`] for a new one past
    /// [`CONNECTION_ACTIVATIONS`].
    pub fn take(&mut self, id: &[u8; HASH_LEN]) -> Result<()> {
        match self.proven.iter().position(|seen| seen == id) {
            Some(at) if at.checked_add(1) == Some(self.proven.len()) => Ok(()),
            Some(_) => Err(Code::SupersededActivation),
            None if self.proven.len() >= CONNECTION_ACTIVATIONS => Err(Code::TooLarge),
            None => {
                self.proven.push(*id);
                Ok(())
            }
        }
    }

    /// The activation the connection proved last, if any: the one a proven activation it gave must still be to seal or name anything.
    pub fn latest(&self) -> Option<&[u8; HASH_LEN]> {
        self.proven.last()
    }
}

/// Where a device seals to or names an activation (rule 369): an activation key object's bytes, which a marked device never takes, or a
/// proven activation.
#[derive(Debug, Clone, Copy)]
pub enum ActivationTarget<'a> {
    /// An activation key object's bytes, as a caller gave them.
    Bytes(&'a [u8]),
    /// A proven activation.
    Proven(&'a Proven),
}

/// The member a signed object of `kind` names an activation by, if it names one (rule 369): an intent's `aud` for a kind that names an
/// activation, a lock opening's `activation`.
pub fn activation_member(kind: ObjectType, members: &Map) -> Option<&'static str> {
    if kind == ObjectType::LockOpen {
        return Some("activation");
    }
    if matches!(kind, ObjectType::Connection | ObjectType::HostProof) {
        return Some("aud");
    }
    let names = members.get("kind").and_then(Value::as_text).and_then(object::IntentKind::from_name).is_some_and(object::IntentKind::names_activation);
    (kind == ObjectType::Intent && names).then_some("aud")
}

/// `members` of an object of `kind` naming `proven`'s activation in its activation member (rule 369): written where the members leave it
/// out, and checked where they give one; and the object's `account` checked against the proof's.
///
/// # Errors
/// [`Code::WrongAudience`] for members naming another activation; [`Code::WrongAccount`] for members of another account than the proof's.
pub fn naming_proven(kind: ObjectType, members: &Map, proven: &Proven) -> Result<Map> {
    let Some(name) = activation_member(kind, members) else {
        return Ok(members.clone());
    };
    if members.get("account").and_then(Value::as_bytes).is_some_and(|account| account != proven.account.as_slice()) {
        return Err(Code::WrongAccount);
    }
    match members.get(name).and_then(Value::as_bytes) {
        Some(named) if named == proven.id.as_slice() => Ok(members.clone()),
        Some(_) => Err(Code::WrongAudience),
        None => members.clone().with(name, Value::bytes(&proven.id)),
    }
}

/// Rule 369 on the members of an object of `kind` a device of `root` signs: one that names an activation names `proven`'s, written in where
/// the members leave it out; a marked device names no other. An object that names no activation is signed as given.
///
/// # Errors
/// [`Code::RecordUnsealed`] for a device marked since its record was sealed; [`Code::UnprovenActivation`] for a marked device given no
/// proven activation; [`naming_proven`]'s codes.
pub fn naming(kind: ObjectType, members: Map, root: &crate::root::Root, proven: Option<&Proven>) -> Result<Map> {
    if activation_member(kind, &members).is_none() {
        return Ok(members);
    }
    if root.unsealed_mark() {
        return Err(Code::RecordUnsealed);
    }
    match proven {
        Some(proven) => naming_proven(kind, &members, proven),
        None if root.marked() => Err(Code::UnprovenActivation),
        None => Ok(members),
    }
}

/// A new server key (rule 368): its seed, given out once for the server to keep on its volume or in its configuration, then wiped.
#[derive(Debug)]
pub struct NewServerKey {
    /// The 32-byte seed, which [`ServerKey::from_bytes`] takes.
    pub secret: crate::secret::Secret<{ ed25519::KEY_LEN }>,
    /// Its identity public key.
    pub identity: [u8; ed25519::KEY_LEN],
}

/// Makes a server key from the core's random source (rule 368), so a server's identity comes from the core rather than from anything around it.
///
/// # Errors
/// [`Code::Internal`] if the generator fails.
pub fn create_server_key(random: &mut dyn Random) -> Result<NewServerKey> {
    let mut secret = crate::secret::Secret::zeroed();
    random.fill(secret.expose_mut())?;
    let identity = Seed::from_bytes(secret.expose())?.public()?;
    Ok(NewServerKey { secret, identity })
}

/// A server's identity key (rule 368), which signs server proofs and nothing else.
#[derive(Debug)]
pub struct ServerKey {
    seed: Seed,
    identity: [u8; ed25519::KEY_LEN],
    id: [u8; HASH_LEN],
}

impl ServerKey {
    /// The key whose seed is `secret`.
    ///
    /// # Errors
    /// [`Code::Internal`] if `secret` isn't 32 bytes.
    pub fn from_bytes(secret: &[u8]) -> Result<Self> {
        let seed = Seed::from_bytes(secret)?;
        let identity = seed.public()?;
        Ok(Self { id: server_id(&identity)?, identity, seed })
    }

    /// Its identity public key.
    pub const fn identity(&self) -> &[u8; ed25519::KEY_LEN] {
        &self.identity
    }

    /// Its id (rule 12): what the server's own instances have as their server, and what `!server` names.
    pub const fn id(&self) -> &[u8; HASH_LEN] {
        &self.id
    }

    /// A server proof of `members` in the environment `env` (rule 363): `env` is the signing instance's own, never a caller's.
    ///
    /// # Errors
    /// The code rule 48 refuses the proof with.
    pub fn prove(&self, members: &Map, env: &str, random: &mut dyn Random) -> Result<Vec<u8>> {
        make_proof(&self.seed, &members.without(&["env"]).with("env", Value::text(env))?, random)
    }
}
