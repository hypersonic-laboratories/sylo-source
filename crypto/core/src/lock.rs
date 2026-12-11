//! The Locked folder's keys and seals (crypto objects spec, rules 303 to 307): the lock's key pair and its vault item, the wrap of a locked
//! item's key to the lock's public key, the inner seal of a locked item under that key, the presence-signed statements that open and fill the
//! lock, the release of an item key to one Durable Object for one request, and the wrap of the lock's secret under a password. The lock's
//! secret never leaves a device, and no module outside this one reads it.

use alloc::string::{String, ToString as _};
use alloc::vec::Vec;

use argon2::{Algorithm, Argon2, Params, Version};
use zeroize::Zeroizing;

use crate::cbor::{self, Map, Value, Window};
use crate::chain::Chain;
use crate::check::{array_of, bytes_of, check_ext, invalid, is_bytes, is_id_text, is_time, members, text_of, u64_of};
use crate::envelope::{open_payload, seal_payload};
use crate::error::{Code, Result};
use crate::hash::{self, HASH_LEN, Tag, sha256};
use crate::kem::{self, KEM_X25519, Recipient};
use crate::keys::Activation;
use crate::object::{self, ObjectType, payload_framing_valid};
use crate::random::{Drawn, Random};
use crate::secret::Secret;
use crate::verify::{self, KeyNeed, Row, SKEW, SignedBy, Taken};

/// The vault item kind of the lock (rule 303).
pub const KIND: &str = "lock";
/// The length of the lock's secret and public key, of an item key and of the `r` of a seal's header.
pub const KEY_LEN: usize = 32;
/// The length of a lock's id and key id.
pub const ID_LEN: usize = 16;
/// The length of the header's `r`.
pub const R_LEN: usize = 32;
/// The most bytes of a seal's header (rule 304).
pub const HEADER_LIMIT: usize = 256;
/// The length of an item's wrap: HPKE's `enc`, the item key and the tag (rule 304).
pub const WRAP_LEN: usize = 32 + KEY_LEN + kem::TAG_LEN;
/// The longest an opening or a fill's statement lasts, `exp - nbf`: 10 minutes (rule 305).
pub const WINDOW: u64 = 600_000;
/// The most items one statement names (rule 305).
pub const ITEMS_MAX: usize = 10_000;
/// The length of a password's salt (rule 307).
pub const SALT_LEN: usize = 16;
/// The fewest characters of a password, counted in Unicode scalar values (rule 307).
pub const PASSWORD_MIN: usize = 12;
/// The most characters of a password (rule 307).
pub const PASSWORD_MAX: usize = 256;
/// Argon2id's memory, in KiB: 64 MiB (rule 307).
pub const ARGON_MEMORY: u32 = 65_536;
/// Argon2id's passes (rule 307).
pub const ARGON_PASSES: u32 = 3;
/// The length of a password wrap: its 16 byte nonce, then the secret and the tag as a one-chunk payload (rule 307).
pub const PASSWORD_WRAP_LEN: usize = ID_LEN + KEY_LEN + 16;

/// The members of a lock's vault item beyond the place's (rule 303).
pub(crate) const REQUIRED: [&str; 3] = ["lock", "kid", "ls"];
const LABELS: [&str; 6] = ["kind", "item", "version", "at", "lock", "kid"];

/// A lock the core made: its id, key id and key pair. `ls` is the secret, wiped when dropped.
pub struct Lock {
    /// 16 random bytes: the lock's id.
    pub id: [u8; ID_LEN],
    /// 16 random bytes: the lock's current key id, which a rotation changes.
    pub kid: [u8; ID_LEN],
    /// The secret, an X25519 KEM `32` recipient secret.
    pub ls: Secret<KEY_LEN>,
    /// The public key.
    pub lp: [u8; KEY_LEN],
}

impl core::fmt::Debug for Lock {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.debug_struct("Lock").field("id", &self.id).field("kid", &self.kid).finish_non_exhaustive()
    }
}

/// A new lock (rule 303): its id and key id from `random`, and a key pair of KEM `32` made from 32 random bytes.
///
/// # Errors
/// [`Code::Internal`] if `random` fails.
pub fn make(random: &mut dyn Random) -> Result<Lock> {
    let mut ls = Secret::<KEY_LEN>::zeroed();
    random.fill(ls.expose_mut())?;
    let (mut id, mut kid) = ([0u8; ID_LEN], [0u8; ID_LEN]);
    random.fill(&mut id)?;
    random.fill(&mut kid)?;
    let lp = public_of(ls.expose())?;
    Ok(Lock { id, kid, ls, lp })
}

/// The public key of the lock secret `ls` (rule 303).
///
/// # Errors
/// [`Code::InvalidKey`] for an `ls` that isn't 32 bytes.
pub fn public_of(ls: &[u8]) -> Result<[u8; KEY_LEN]> {
    let secret = Secret::<KEY_LEN>::copy_from(ls).map_err(|_| Code::InvalidKey)?;
    Ok(*Recipient::derive(KEM_X25519.into(), secret.expose())?.public())
}

/// The members of a lock's vault item for [`Lock`]: what a device seals as the vault record of the kind `lock` (rule 303).
/// The map holds a plain copy of `ls`: the caller seals it at once and wipes what it holds.
///
/// # Errors
/// [`Code::Malformed`] only on a builder bug.
pub fn contents(lock: &Lock) -> Result<Map> {
    Map::new().with("lock", Value::bytes(&lock.id))?.with("kid", Value::bytes(&lock.kid))?.with("ls", Value::bytes(lock.ls.expose()))
}

/// Rule 303's members of the lock's vault item, after the members every item has.
pub(crate) fn check_item(item: &Map) -> Result<()> {
    invalid(is_bytes(item.get("lock"), ID_LEN) && is_bytes(item.get("kid"), ID_LEN) && is_bytes(item.get("ls"), KEY_LEN))
}

/// A lock item's labels (rule 303): the lock and its key id, never the secret.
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

fn check_item_id(item: &str) -> Result<()> {
    invalid(is_id_text(item))
}

fn check_ids(account: &[u8], lock: &[u8], kid: &[u8]) -> Result<()> {
    if account.len() != HASH_LEN {
        return Err(Code::InvalidObject);
    }
    invalid(lock.len() == ID_LEN && kid.len() == ID_LEN)
}

/// HPKE's `info` for an item key's wrap: `T("sylo/v1/lock-item", account, lock, kid, item)` (rule 304).
fn wrap_info(account: &[u8], lock: &[u8], kid: &[u8], item: &str) -> Result<Vec<u8>> {
    hash::tagged(Tag::LockItem, &[Value::bytes(account), Value::bytes(lock), Value::bytes(kid), Value::text(item)])
}

/// `enc` and the sealed 32-byte key, as one `WRAP_LEN` byte string.
fn hpke_seal(public: &[u8], info: &[u8], key: &Secret<KEY_LEN>, ephemeral: Drawn<32>) -> Result<Vec<u8>> {
    let (enc, sealed) = kem::seal(public, info, key.expose(), None, ephemeral)?;
    let mut wrap = Vec::from(enc);
    wrap.extend_from_slice(&sealed);
    if wrap.len() != WRAP_LEN {
        return Err(Code::Internal);
    }
    Ok(wrap)
}

fn hpke_open(recipient: &Recipient, info: &[u8], wrap: &[u8]) -> Result<Secret<KEY_LEN>> {
    if wrap.len() != WRAP_LEN {
        return Err(Code::InvalidObject);
    }
    let (enc, sealed) = wrap.split_at_checked(32).ok_or(Code::Internal)?;
    let opened = kem::open(recipient, enc, info, sealed, None)?;
    Secret::copy_from(&opened).map_err(|_| Code::OpenFailed)
}

/// Seals the item key `ik` to the lock's public key `lp` (rule 304), HPKE's base mode with the info rule 304 names. The ephemeral key comes
/// from `random`; the item key is the caller's, drawn with [`item_key`].
///
/// # Errors
/// [`Code::InvalidObject`] for an `account` that isn't 32 bytes, a `lock` or `kid` that isn't 16, or an `item` that isn't id text;
/// [`Code::InvalidKey`] for an `ik` or `lp` of the wrong form; [`Code::Internal`] if `random` fails.
pub fn item_wrap(lp: &[u8], account: &[u8], lock: &[u8], kid: &[u8], item: &str, ik: &[u8], random: &mut dyn Random) -> Result<Vec<u8>> {
    let (info, key) = wrap_arguments(account, lock, kid, item, ik)?;
    hpke_seal(lp, &info, &key, Drawn::from(random)?)
}

/// [`item_wrap`] with HPKE's ephemeral seed given, as the vectors give it. Tests only (rule 17).
///
/// # Errors
/// As [`item_wrap`]; [`Code::Internal`] for an `ikm_e` that isn't 32 bytes.
#[cfg(any(test, feature = "test-inputs"))]
pub fn item_wrap_with(lp: &[u8], account: &[u8], lock: &[u8], kid: &[u8], item: &str, ik: &[u8], ikm_e: &[u8]) -> Result<Vec<u8>> {
    let (info, key) = wrap_arguments(account, lock, kid, item, ik)?;
    hpke_seal(lp, &info, &key, Drawn::given(Secret::copy_from(ikm_e)?))
}

fn wrap_arguments(account: &[u8], lock: &[u8], kid: &[u8], item: &str, ik: &[u8]) -> Result<(Vec<u8>, Secret<KEY_LEN>)> {
    check_ids(account, lock, kid)?;
    check_item_id(item)?;
    let key = Secret::copy_from(ik).map_err(|_| Code::InvalidKey)?;
    Ok((wrap_info(account, lock, kid, item)?, key))
}

/// A new item key: 32 random bytes (rule 304).
///
/// # Errors
/// [`Code::Internal`] if `random` fails.
pub fn item_key(random: &mut dyn Random) -> Result<Secret<KEY_LEN>> {
    let mut key = Secret::<KEY_LEN>::zeroed();
    random.fill(key.expose_mut())?;
    Ok(key)
}

/// Opens an item's wrap with the lock secret `ls` (rule 304).
///
/// # Errors
/// [`Code::InvalidKey`] for an `ls` that isn't 32 bytes; [`Code::InvalidObject`] for ids of the wrong form or a wrap that isn't 80 bytes;
/// [`Code::OpenFailed`] for a wrap made for another account, lock, key id or item, or to another key.
pub fn item_unwrap(ls: &[u8], account: &[u8], lock: &[u8], kid: &[u8], item: &str, wrap: &[u8]) -> Result<Secret<KEY_LEN>> {
    let secret = Secret::<KEY_LEN>::copy_from(ls).map_err(|_| Code::InvalidKey)?;
    check_ids(account, lock, kid)?;
    check_item_id(item)?;
    hpke_open(&Recipient::derive(KEM_X25519.into(), secret.expose())?, &wrap_info(account, lock, kid, item)?, wrap)
}

/// The owner a locked item's seal names (rule 304): its lock and its file's id, as a map in the header and in the key's info.
fn owner(lock: &[u8], item: &str) -> Result<Value> {
    Ok(Value::Map(Map::new().with("lock", Value::bytes(lock))?.with("item", Value::text(item))?))
}

/// The arguments both seal calls check first, in the order of their codes: the outer context as rule 35 writes one, the item key's length,
/// the lock's and key id's lengths and the item's form. Gives the item key and the context's canonical CBOR.
fn seal_arguments(ik: &[u8], lock: &[u8], item: &str, kid: &[u8], ctx: &Map) -> Result<(Secret<KEY_LEN>, Vec<u8>)> {
    let ctx = Value::Map(ctx.clone());
    object::check_context(Some(&ctx))?;
    let key = Secret::copy_from(ik).map_err(|_| Code::InvalidKey)?;
    invalid(lock.len() == ID_LEN && kid.len() == ID_LEN)?;
    check_item_id(item)?;
    Ok((key, cbor::encode(&ctx)?))
}

/// The payload key: `HKDF(ik, T("sylo/v1/folder-seal", owner, kid, r, ctx))` (rule 304), where `ctx` is the canonical CBOR of the outer
/// envelope's context. The owner, the key id, `r` and the context all bind the key. The tag and the header's `type` are this seal's own, so an
/// app seal (rule 302) never opens as a locked item's or the reverse, whatever the key.
fn payload_key(ik: &Secret<KEY_LEN>, owner: &Value, kid: &[u8], r: &[u8], ctx: &[u8]) -> Result<Secret<32>> {
    let info = hash::tagged(Tag::FolderSeal, &[owner.clone(), Value::bytes(kid), Value::bytes(r), Value::bytes(ctx)])?;
    hash::hkdf(ik.expose(), &info)
}

/// Seals `plaintext` under the item key `ik` as the locked item `item` of `lock`, whose key id is `kid`, for an envelope with the context
/// `ctx` (rule 304). `r` is 32 bytes drawn from `random` here, one draw for each call.
///
/// # Errors
/// In this order: [`Code::InvalidObject`] for a `ctx` that breaks rule 35; [`Code::InvalidKey`] for an `ik` that isn't 32 bytes;
/// [`Code::InvalidObject`] for a `lock` or `kid` that isn't 16 bytes or an `item` that isn't id text; [`Code::Internal`] if `random` fails.
pub fn seal(ik: &[u8], lock: &[u8], item: &str, kid: &[u8], ctx: &Map, plaintext: &[u8], random: &mut dyn Random) -> Result<Vec<u8>> {
    let mut r = Secret::<R_LEN>::zeroed();
    let (key, ctx) = seal_arguments(ik, lock, item, kid, ctx)?;
    random.fill(r.expose_mut())?;
    seal_inner(&key, lock, item, kid, &ctx, plaintext, r.expose())
}

/// [`seal`] with `r` given, as the vectors give it. Tests only (rule 17).
///
/// # Errors
/// As [`seal`]; [`Code::Internal`] for an `r` that isn't 32 bytes.
#[cfg(any(test, feature = "test-inputs"))]
pub fn seal_with(ik: &[u8], lock: &[u8], item: &str, kid: &[u8], ctx: &Map, plaintext: &[u8], r: &[u8]) -> Result<Vec<u8>> {
    let (key, ctx) = seal_arguments(ik, lock, item, kid, ctx)?;
    let r = Secret::<R_LEN>::copy_from(r)?;
    seal_inner(&key, lock, item, kid, &ctx, plaintext, r.expose())
}

fn seal_inner(ik: &Secret<KEY_LEN>, lock: &[u8], item: &str, kid: &[u8], ctx: &[u8], plaintext: &[u8], r: &[u8]) -> Result<Vec<u8>> {
    let owner = owner(lock, item)?;
    let header = Map::new()
        .with("v", Value::Int(1))?
        .with("type", Value::text("folder-seal"))?
        .with("owner", owner.clone())?
        .with("kid", Value::bytes(kid))?
        .with("r", Value::bytes(r))?;
    let header = cbor::encode(&Value::Map(header))?;
    if header.len() > HEADER_LIMIT {
        return Err(Code::TooLarge);
    }
    let mut sealed = header;
    sealed.extend_from_slice(&seal_payload(&payload_key(ik, &owner, kid, r, ctx)?, plaintext)?);
    Ok(sealed)
}

/// Reads the header at the start of `sealed` as rule 304 says, up to its members: at most 256 bytes read (`too_large`), one canonical map
/// (`malformed`, `non_canonical`), `v` of 1 (`unsupported_version`) and `type` of `folder-seal` (`wrong_type`). Gives the map and its length.
fn read(sealed: &[u8]) -> Result<(Map, usize)> {
    let (mut value, used, canonical) =
        cbor::decode_prefix(sealed, sealed.len().min(HEADER_LIMIT), if sealed.len() > HEADER_LIMIT { Window::Cut } else { Window::Whole })?;
    let Value::Map(inner) = &mut value else {
        return Err(Code::Malformed);
    };
    let map = core::mem::take(inner);
    if !canonical {
        return Err(Code::NonCanonical);
    }
    if map.get("v").and_then(Value::as_int) != Some(1) {
        return Err(Code::UnsupportedVersion);
    }
    if map.get("type").and_then(Value::as_text) != Some("folder-seal") {
        return Err(Code::WrongType);
    }
    Ok((map, used))
}

/// A header's owner, kid and `r` once rule 304's checks of their form have passed.
struct Header<'a> {
    lock: &'a [u8],
    item: &'a str,
    kid: &'a [u8],
    r: &'a [u8],
}

impl<'a> Header<'a> {
    fn of(map: &'a Map) -> Result<Self> {
        let owner = map.get("owner").and_then(Value::as_map).ok_or(Code::InvalidObject)?;
        let lock = owner.get("lock").and_then(Value::as_bytes).filter(|lock| lock.len() == ID_LEN).ok_or(Code::InvalidObject)?;
        let item = owner.get("item").and_then(Value::as_text).filter(|item| is_id_text(item)).ok_or(Code::InvalidObject)?;
        let kid = map.get("kid").and_then(Value::as_bytes).filter(|kid| kid.len() == ID_LEN).ok_or(Code::InvalidObject)?;
        let r = map.get("r").and_then(Value::as_bytes).filter(|r| r.len() == R_LEN).ok_or(Code::InvalidObject)?;
        if map.len() != 5 || owner.len() != 2 {
            return Err(Code::InvalidObject);
        }
        Ok(Self { lock, item, kid, r })
    }
}

/// Opens `sealed` as the locked item `item` of `lock` under the item key `ik`, whose lock's key id is `kid`, for an envelope with the context
/// `ctx` (rule 304). Every field of the header is checked before anything is decrypted, and a header that names another lock, item or key id
/// is refused without trying them.
///
/// # Errors
/// The arguments as [`seal`] checks them; then the header's codes, in the order of rule 304: [`Code::TooLarge`], [`Code::Malformed`],
/// [`Code::NonCanonical`], [`Code::UnsupportedVersion`], [`Code::WrongType`] (an app seal among them), [`Code::InvalidObject`]; then
/// [`Code::WrongItem`] for another lock or item, [`Code::KeyMismatch`] for another key id, and [`Code::OpenFailed`] for a chunk that doesn't
/// open.
pub fn open(ik: &[u8], lock: &[u8], item: &str, kid: &[u8], ctx: &Map, sealed: &[u8]) -> Result<Zeroizing<Vec<u8>>> {
    let (key, ctx) = seal_arguments(ik, lock, item, kid, ctx)?;
    let (map, used) = read(sealed)?;
    let header = Header::of(&map)?;
    let payload = sealed.get(used..).ok_or(Code::Internal)?;
    if !payload_framing_valid(payload.len()) {
        return Err(Code::InvalidObject);
    }
    if header.lock != lock || header.item != item {
        return Err(Code::WrongItem);
    }
    if header.kid != kid {
        return Err(Code::KeyMismatch);
    }
    open_payload(&payload_key(&key, &owner(header.lock, header.item)?, header.kid, header.r, &ctx)?, payload)
}

// The statements (rule 305).

/// `H(T("sylo/v1/lock-items", sorted item ids))`: what a statement's `items` holds (rule 305). The ids are sorted by their bytes.
///
/// # Errors
/// [`Code::InvalidObject`] for no item, a repeated item or one that isn't id text; [`Code::TooLarge`] for more than [`ITEMS_MAX`].
pub fn items_digest(items: &[&str]) -> Result<[u8; HASH_LEN]> {
    if items.len() > ITEMS_MAX {
        return Err(Code::TooLarge);
    }
    let mut sorted: Vec<&str> = items.to_vec();
    sorted.sort_unstable_by(|a, b| a.as_bytes().cmp(b.as_bytes()));
    invalid(!sorted.is_empty() && sorted.windows(2).all(|pair| pair.first() != pair.get(1)) && sorted.iter().all(|item| is_id_text(item)))?;
    let array = Value::Array(sorted.iter().map(|item| Value::text(item)).collect());
    Ok(sha256(&hash::tagged(Tag::LockItems, &[array])?))
}

/// `nbf` and `exp`, each a time, `exp` later than `nbf` by at most [`WINDOW`].
fn check_window(body: &Map) -> Result<()> {
    invalid(is_time(body.get("nbf")) && is_time(body.get("exp")))?;
    let (nbf, exp) = (u64_of(body, "nbf")?, u64_of(body, "exp")?);
    invalid(nbf < exp && exp.saturating_sub(nbf) <= WINDOW)
}

fn check_common(body: &Map) -> Result<()> {
    invalid(["account", "bundle", "by", "items"].iter().all(|name| is_bytes(body.get(name), HASH_LEN)))?;
    invalid(is_bytes(body.get("device"), ID_LEN) && is_bytes(body.get("lock"), ID_LEN) && is_bytes(body.get("kid"), ID_LEN))?;
    check_window(body)?;
    check_ext(body)
}

/// Rule 305's members of an opening's body.
pub(crate) fn check_open(body: &Map) -> Result<()> {
    members(body, &["v", "type", "account", "bundle", "device", "by", "lock", "kid", "work", "activation", "items", "nbf", "exp"], &["ext"])?;
    invalid(body.get("work").and_then(Value::as_text).is_some_and(is_id_text) && is_bytes(body.get("activation"), HASH_LEN))?;
    check_common(body)
}

/// Rule 305's members of a move in's body.
pub(crate) fn check_put(body: &Map) -> Result<()> {
    members(body, &["v", "type", "account", "bundle", "device", "by", "lock", "kid", "items", "nbf", "exp"], &["ext"])?;
    check_common(body)
}

/// What a password statement does (rule 305): sets or changes the password's verifier at the key-release Worker, or removes it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PwOp {
    /// Sets the verifier, a first password or a new one.
    Set,
    /// Removes the verifier: the lock opens only with a check of the person.
    Remove,
}

impl PwOp {
    const fn name(self) -> &'static str {
        match self {
            Self::Set => "set",
            Self::Remove => "remove",
        }
    }
}

/// Rule 305's members of a password statement's body: `op`, `seq` (from 1), `gen` (from 1) and, for a set, `request` (32 bytes).
pub(crate) fn check_pw(body: &Map) -> Result<()> {
    members(body, &["v", "type", "account", "bundle", "device", "by", "lock", "kid", "op", "seq", "gen", "nbf", "exp"], &["request", "ext"])?;
    invalid(["account", "bundle", "by"].iter().all(|name| is_bytes(body.get(name), HASH_LEN)))?;
    invalid(is_bytes(body.get("device"), ID_LEN) && is_bytes(body.get("lock"), ID_LEN) && is_bytes(body.get("kid"), ID_LEN))?;
    let set = match body.get("op").and_then(Value::as_text) {
        Some("set") => true,
        Some("remove") => false,
        _ => return Err(Code::InvalidObject),
    };
    invalid(is_time(body.get("seq")) && u64_of(body, "seq")? >= 1 && is_time(body.get("gen")) && u64_of(body, "gen")? >= 1)?;
    invalid(body.get("request").is_some() == set && (!set || is_bytes(body.get("request"), HASH_LEN)))?;
    check_window(body)?;
    check_ext(body)
}

/// What a lock statement names, as its maker gives it and its verifier expects it (rule 305).
#[derive(Debug, Clone, Copy)]
pub struct Named<'a> {
    /// The lock.
    pub lock: &'a [u8; ID_LEN],
    /// The lock's current key id.
    pub kid: &'a [u8; ID_LEN],
    /// The items it covers.
    pub items: &'a [&'a str],
}

/// The members of an opening for `named`, which a device signs with a presence key (`lock-open`, rule 305).
///
/// # Errors
/// [`Code::InvalidObject`] for a `work` that isn't id text, items [`items_digest`] refuses, or times that break rule 305's window.
pub fn open_members(
    account: &[u8; HASH_LEN],
    bundle: &[u8; HASH_LEN],
    device: &[u8; ID_LEN],
    named: &Named<'_>,
    asking: &Asking<'_>,
    nbf: u64,
    exp: u64,
) -> Result<Map> {
    check_item_id(asking.work)?;
    put_members(account, bundle, device, named, nbf, exp)?.with("work", Value::text(asking.work))?.with("activation", Value::bytes(asking.activation))
}

/// The members of a move in for `named` (`lock-put`, rule 305).
///
/// # Errors
/// As [`open_members`], for the items and the times.
pub fn put_members(account: &[u8; HASH_LEN], bundle: &[u8; HASH_LEN], device: &[u8; ID_LEN], named: &Named<'_>, nbf: u64, exp: u64) -> Result<Map> {
    let (nbf, exp) = (time(nbf)?, time(exp)?);
    Map::new()
        .with("account", Value::bytes(account))?
        .with("bundle", Value::bytes(bundle))?
        .with("device", Value::bytes(device))?
        .with("lock", Value::bytes(named.lock))?
        .with("kid", Value::bytes(named.kid))?
        .with("items", Value::bytes(&items_digest(named.items)?))?
        .with("nbf", nbf)?
        .with("exp", exp)
}

/// A web device's passkey-signed statement, first step (rule 305 and 248): the body of the members of a `lock-open` or `lock-put` made as
/// [`open_members`] or [`put_members`] make them, for the web entry's passkey (`by`, its key id) to sign, and the challenge the assertion is asked
/// for: the base64url of `H(T("sylo/v1/signed", body))`.
///
/// # Errors
/// [`Code::InvalidObject`] for a kind that isn't a lock statement; otherwise as the members' and the body's.
pub fn web_body(kind: ObjectType, members: &Map, by: &[u8; HASH_LEN]) -> Result<(Vec<u8>, String)> {
    invalid(matches!(kind, ObjectType::LockOpen | ObjectType::LockPut))?;
    let body = crate::make::signed_body(kind, members, by)?;
    // The body alone is no object: assembling it with a stand-in signature has rule 48 refuse a body it wouldn't read.
    crate::make::assemble(kind, &body, &[0; 64])?;
    let challenge = crate::passkey::challenge(&body)?;
    Ok((body, challenge))
}

/// The statement from [`web_body`]'s body and the assertion the passkey made over its challenge, decoded as rule 48 reads a passkey-signed object. It
/// checks no signature: only [`verify_put`] and [`verify_open`] do, against the chain.
///
/// # Errors
/// [`Code::InvalidObject`] for a kind that isn't a lock statement; [`Code::BadSignature`] for a signature that isn't 64 bytes with r and s in range.
pub fn web_statement(kind: ObjectType, body: &[u8], sig: &[u8], ad: &[u8], cd: &[u8]) -> Result<Vec<u8>> {
    invalid(matches!(kind, ObjectType::LockOpen | ObjectType::LockPut))?;
    let sig = crate::es256::low_s(sig)?;
    let outer = Map::new().with("body", Value::bytes(body))?.with("sig", Value::bytes(&sig))?.with("ad", Value::bytes(ad))?.with("cd", Value::bytes(cd))?;
    let statement = cbor::encode(&Value::Map(outer)).map_err(|_| Code::InvalidObject)?;
    object::decode(kind, &statement)?;
    Ok(statement)
}

fn time(at: u64) -> Result<Value> {
    i64::try_from(at).ok().filter(|at| *at <= cbor::MAX_INT).map(Value::Int).ok_or(Code::InvalidObject)
}

/// What a verified lock statement tells its verifier (rule 306).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Verified {
    /// The statement's id.
    pub id: [u8; HASH_LEN],
    /// The device and presence key that signed it.
    pub signed: SignedBy,
    /// When it starts.
    pub nbf: u64,
    /// When it ends, and covers nothing.
    pub exp: u64,
}

/// What an opening must also name: the activation asking and the work it is for.
#[derive(Debug, Clone, Copy)]
pub struct Asking<'a> {
    /// The id of the activation key object of the Durable Object that checks.
    pub activation: &'a [u8; HASH_LEN],
    /// The request's work id.
    pub work: &'a str,
}

/// The checks every lock statement shares (rule 306, steps 1 to 5): the chain's, the key, the device, then the lock and key id it names.
fn verify_statement(chain: &Chain, decoded: &object::Decoded, taken: Taken, now: u64, lock: &[u8; ID_LEN], kid: &[u8; ID_LEN]) -> Result<SignedBy> {
    let (signed, _) = verify::signed_by_device(chain, decoded, Row::Lock, KeyNeed::Presence, Some(now), taken)?;
    let map = &decoded.map;
    // A full device only: a `soft` device's check is the app's (rule 244), so it never signs for the lock.
    let listed = chain.last().devices.iter().any(|entry| entry.id == signed.device && (entry.web.is_some() || !entry.soft));
    if array_of::<ID_LEN>(map, "device")? != signed.device || !listed {
        return Err(Code::WrongDevice);
    }
    if array_of::<ID_LEN>(map, "lock")? != *lock {
        return Err(Code::WrongItem);
    }
    if array_of::<ID_LEN>(map, "kid")? != *kid {
        return Err(Code::KeyMismatch);
    }
    Ok(signed)
}

/// The statement's window against the clock (rule 306, step 8), and what a verifier is told.
fn window_of(decoded: &object::Decoded, signed: SignedBy, now: u64) -> Result<Verified> {
    let (nbf, exp) = (u64_of(&decoded.map, "nbf")?, u64_of(&decoded.map, "exp")?);
    if now.saturating_add(SKEW) < nbf {
        return Err(Code::NotYetValid);
    }
    if now >= exp {
        return Err(Code::Expired);
    }
    Ok(Verified { id: decoded.id()?, signed, nbf, exp })
}

/// A statement checked as rule 306 says: its type's checks, the chain's, then what it names against `named` and `asking`, then the clock.
fn verify_named(chain: &Chain, kind: ObjectType, statement: &[u8], now: u64, taken: Taken, named: &Named<'_>, asking: Option<&Asking<'_>>) -> Result<Verified> {
    let decoded = object::decode(kind, statement)?;
    let signed = verify_statement(chain, &decoded, taken, now, named.lock, named.kid)?;
    let map = &decoded.map;
    if let Some(asking) = asking {
        if array_of::<HASH_LEN>(map, "activation")? != *asking.activation {
            return Err(Code::WrongAudience);
        }
        if text_of(map, "work")? != asking.work {
            return Err(Code::WrongItem);
        }
    }
    if bytes_of(map, "items")? != items_digest(named.items)?.as_slice() {
        return Err(Code::WrongItem);
    }
    window_of(&decoded, signed, now)
}

/// Checks a move in (`lock-put`, rule 306) against the chain, the verifier's clock, the lock and the items it moves.
///
/// # Errors
/// Rule 306's codes, in its order: rule 48's, [`Code::WrongAccount`], [`Code::UnknownBundleHead`], [`Code::UnknownKey`],
/// [`Code::WrongKeyRole`] for a background key, [`Code::WrongDevice`] for a passkey the connection didn't prove, [`Code::BadSignature`],
/// [`Code::WrongDevice`] for a device that isn't the key's or a `soft` one, [`Code::WrongItem`] for another lock or other items,
/// [`Code::KeyMismatch`] for another key id, [`Code::NotYetValid`] and [`Code::Expired`].
pub fn verify_put(chain: &Chain, statement: &[u8], now: u64, taken: Taken, named: &Named<'_>) -> Result<Verified> {
    verify_named(chain, ObjectType::LockPut, statement, now, taken, named, None)
}

/// Checks an opening (`lock-open`, rule 306) as [`verify_put`] does a move in, and also that it names this activation and this work
/// (`wrong_audience`, `wrong_item`, before the items).
///
/// # Errors
/// As [`verify_put`], with [`Code::WrongAudience`] for another activation and [`Code::WrongItem`] for another work, after the lock and key id.
pub fn verify_open(chain: &Chain, statement: &[u8], now: u64, taken: Taken, named: &Named<'_>, asking: &Asking<'_>) -> Result<Verified> {
    verify_named(chain, ObjectType::LockOpen, statement, now, taken, named, Some(asking))
}

/// What a password statement says beyond the lock it names (rule 305).
#[derive(Debug, Clone, Copy)]
pub struct Enrolling<'a> {
    /// The lock.
    pub lock: &'a [u8; ID_LEN],
    /// The lock's current key id.
    pub kid: &'a [u8; ID_LEN],
    /// What it does.
    pub op: PwOp,
    /// The enrolment's number: the one after the last the Worker took for this lock, from 1. A statement is used once.
    pub seq: u64,
    /// The key-release generation whose password key made the answer the verifier is of (from 1).
    pub generation: u64,
    /// For a set, `H(request)`: the hash of the sealed request (rule 307) that carries the password's `h`, so the statement names that request without
    /// showing `h` to whoever relays it; none for a removal.
    pub request: Option<&'a [u8; HASH_LEN]>,
}

/// The members of a password statement for `enrolling`, which a device signs with a presence key (`lock-pw`, rule 305).
///
/// # Errors
/// [`Code::InvalidObject`] for a `seq` or `generation` of 0, a request hash that a set lacks or a removal has, or times that break rule 305's window.
pub fn pw_members(account: &[u8; HASH_LEN], bundle: &[u8; HASH_LEN], device: &[u8; ID_LEN], enrolling: &Enrolling<'_>, nbf: u64, exp: u64) -> Result<Map> {
    invalid(enrolling.seq >= 1 && enrolling.generation >= 1 && enrolling.request.is_some() == (enrolling.op == PwOp::Set))?;
    let mut members = Map::new()
        .with("account", Value::bytes(account))?
        .with("bundle", Value::bytes(bundle))?
        .with("device", Value::bytes(device))?
        .with("lock", Value::bytes(enrolling.lock))?
        .with("kid", Value::bytes(enrolling.kid))?
        .with("op", Value::text(enrolling.op.name()))?
        .with("seq", time(enrolling.seq)?)?
        .with("gen", time(enrolling.generation)?)?
        .with("nbf", time(nbf)?)?
        .with("exp", time(exp)?)?;
    if let Some(request) = enrolling.request {
        members.insert("request", Value::bytes(request))?;
    }
    check_window(&members)?;
    Ok(members)
}

/// What a verified password statement tells the key-release Worker (rule 306).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Enrolled {
    /// The statement's id and who signed it, as for any lock statement.
    pub verified: Verified,
    /// What it does.
    pub op: PwOp,
    /// Its number.
    pub seq: u64,
    /// The generation it names.
    pub generation: u64,
    /// For a set, the hash of the sealed request it names.
    pub request: Option<[u8; HASH_LEN]>,
}

/// Checks a password statement (`lock-pw`, rule 306) as [`verify_put`] checks a move in, against the lock and key id and without items: its `seq` must be the
/// one the verifier expects. A passkey does not sign it: no connection proves a web device to the key-release Worker, so a web device changes the password
/// from a device with a biometric or passcode key.
///
/// # Errors
/// As [`verify_put`] for the codes of the chain, key, device, lock and key id and the clock; [`Code::WrongItem`] for a `seq` other than `expect_seq`.
pub fn verify_pw(chain: &Chain, statement: &[u8], now: u64, taken: Taken, lock: &[u8; ID_LEN], kid: &[u8; ID_LEN], expect_seq: u64) -> Result<Enrolled> {
    let decoded = object::decode(ObjectType::LockPw, statement)?;
    let signed = verify_statement(chain, &decoded, taken, now, lock, kid)?;
    let map = &decoded.map;
    let seq = u64_of(map, "seq")?;
    if seq != expect_seq {
        return Err(Code::WrongItem);
    }
    let op = if text_of(map, "op")? == "set" { PwOp::Set } else { PwOp::Remove };
    let request = if op == PwOp::Set { Some(array_of::<HASH_LEN>(map, "request")?) } else { None };
    Ok(Enrolled { verified: window_of(&decoded, signed, now)?, op, seq, generation: u64_of(map, "gen")?, request })
}

// The release of an item key (rule 306).

/// HPKE's `info` for a release: `T("sylo/v1/lock-release", account, lock, item, work, statement)`.
fn release_info(account: &[u8], lock: &[u8], item: &str, work: &str, statement: &[u8]) -> Result<Vec<u8>> {
    hash::tagged(Tag::LockRelease, &[Value::bytes(account), Value::bytes(lock), Value::text(item), Value::text(work), Value::bytes(statement)])
}

/// What a release names, which its info binds (rule 306).
#[derive(Debug, Clone, Copy)]
pub struct Releasing<'a> {
    /// The account.
    pub account: &'a [u8],
    /// The lock.
    pub lock: &'a [u8],
    /// The item.
    pub item: &'a str,
    /// The work that asked.
    pub work: &'a str,
    /// The opening statement's id.
    pub statement: &'a [u8],
}

fn release_arguments(releasing: &Releasing<'_>) -> Result<Vec<u8>> {
    if releasing.account.len() != HASH_LEN || releasing.lock.len() != ID_LEN || releasing.statement.len() != HASH_LEN {
        return Err(Code::InvalidObject);
    }
    check_item_id(releasing.item)?;
    check_item_id(releasing.work)?;
    release_info(releasing.account, releasing.lock, releasing.item, releasing.work, releasing.statement)
}

/// Seals the item key `ik` to the activation key `activation_pk` of the Durable Object that asked, for one opening (rule 306): HPKE's base
/// mode, its info naming the account, lock, item, work and the statement's id.
///
/// # Errors
/// [`Code::InvalidObject`] for ids of the wrong form; [`Code::InvalidKey`] for an `ik` or a public key of the wrong form;
/// [`Code::Internal`] if `random` fails.
pub fn release_seal(activation_pk: &[u8], releasing: &Releasing<'_>, ik: &[u8], random: &mut dyn Random) -> Result<Vec<u8>> {
    let info = release_arguments(releasing)?;
    let key = Secret::<KEY_LEN>::copy_from(ik).map_err(|_| Code::InvalidKey)?;
    hpke_seal(activation_pk, &info, &key, Drawn::from(random)?)
}

/// [`release_seal`] with HPKE's ephemeral seed given, as the vectors give it. Tests only (rule 17).
///
/// # Errors
/// As [`release_seal`]; [`Code::Internal`] for an `ikm_e` that isn't 32 bytes.
#[cfg(any(test, feature = "test-inputs"))]
pub fn release_seal_with(activation_pk: &[u8], releasing: &Releasing<'_>, ik: &[u8], ikm_e: &[u8]) -> Result<Vec<u8>> {
    let info = release_arguments(releasing)?;
    let key = Secret::<KEY_LEN>::copy_from(ik).map_err(|_| Code::InvalidKey)?;
    hpke_seal(activation_pk, &info, &key, Drawn::given(Secret::copy_from(ikm_e)?))
}

/// One release the Durable Object holds: the item and its item key sealed to the activation.
#[derive(Debug, Clone, Copy)]
pub struct Release<'a> {
    /// The item.
    pub item: &'a str,
    /// The release, `WRAP_LEN` bytes.
    pub sealed: &'a [u8],
}

/// The lock and work an opening's releases are for.
#[derive(Debug, Clone, Copy)]
pub struct Opening<'a> {
    /// The lock.
    pub lock: &'a [u8; ID_LEN],
    /// The lock's current key id.
    pub kid: &'a [u8; ID_LEN],
    /// The request's work id.
    pub work: &'a str,
}

/// Opens an opening's releases (rule 306): the statement checked as [`verify_open`] checks it, for the items the releases name, then each
/// release opened with the activation's secret, its info naming the statement's id. Nothing opens unless every check passes, and one release
/// that fails fails the whole call, so no key is half given.
///
/// # Errors
/// [`verify_open`]'s codes, then [`Code::InvalidObject`] for a release of the wrong length and [`Code::OpenFailed`] for one made for another
/// activation, account, lock, item, work or statement.
pub fn open_releases(
    chain: &Chain,
    statement: &[u8],
    now: u64,
    taken: Taken,
    opening: &Opening<'_>,
    activation: &Activation,
    releases: &[Release<'_>],
) -> Result<Vec<(String, Secret<KEY_LEN>)>> {
    let items: Vec<&str> = releases.iter().map(|release| release.item).collect();
    let named = Named { lock: opening.lock, kid: opening.kid, items: &items };
    let verified = verify_open(chain, statement, now, taken, &named, &Asking { activation: activation.id(), work: opening.work })?;
    let mut opened = Vec::with_capacity(releases.len());
    for release in releases {
        let releasing = Releasing { account: chain.account(), lock: opening.lock, item: release.item, work: opening.work, statement: &verified.id };
        let key = hpke_open(activation.recipient(), &release_arguments(&releasing)?, release.sealed)?;
        opened.push((release.item.to_string(), key));
    }
    Ok(opened)
}

// The password wrap (rule 307).

/// A new password salt: 16 random bytes.
///
/// # Errors
/// [`Code::Internal`] if `random` fails.
pub fn password_salt(random: &mut dyn Random) -> Result<[u8; SALT_LEN]> {
    let mut salt = [0u8; SALT_LEN];
    random.fill(&mut salt)?;
    Ok(salt)
}

/// `h = Argon2id(password, salt, m = 64 MiB, t = 3, p = 1, 32 bytes)` (rule 307). The password is the person's, already in Unicode
/// normalization form C, which the host does (the core holds no normalization tables): from 12 to 256 characters, counted in scalar values.
///
/// # Errors
/// [`Code::InvalidObject`] for a password of fewer than 12 or more than 256 characters or a salt that isn't 16 bytes; [`Code::Internal`] if
/// Argon2 refuses its fixed parameters.
pub fn password_hash(password: &str, salt: &[u8]) -> Result<Secret<KEY_LEN>> {
    invalid((PASSWORD_MIN..=PASSWORD_MAX).contains(&password.chars().count()) && salt.len() == SALT_LEN)?;
    let params = Params::new(ARGON_MEMORY, ARGON_PASSES, 1, Some(KEY_LEN)).map_err(|_| Code::Internal)?;
    let mut out = Secret::<KEY_LEN>::zeroed();
    Argon2::new(Algorithm::Argon2id, Version::V0x13, params).hash_password_into(password.as_bytes(), salt, out.expose_mut()).map_err(|_| Code::Internal)?;
    Ok(out)
}

/// `HKDF(t || h, T("sylo/v1/lock-pw-wrap", account, lock, kid, n))`: the key of the password wrap (rule 307), `t` the key-release Worker's
/// answer, `h` the Argon2id hash and `n` the wrap's 16 byte nonce.
fn password_key(t: &[u8], h: &[u8], account: &[u8], lock: &[u8], kid: &[u8], n: &[u8]) -> Result<Secret<32>> {
    if t.len() != HASH_LEN || h.len() != KEY_LEN {
        return Err(Code::InvalidKey);
    }
    check_ids(account, lock, kid)?;
    invalid(n.len() == ID_LEN)?;
    let mut ikm = Zeroizing::new(Vec::with_capacity(HASH_LEN.saturating_add(KEY_LEN)));
    ikm.extend_from_slice(t);
    ikm.extend_from_slice(h);
    hash::hkdf(&ikm, &hash::tagged(Tag::LockPwWrap, &[Value::bytes(account), Value::bytes(lock), Value::bytes(kid), Value::bytes(n)])?)
}

/// Wraps the lock secret `ls` under a password (rule 307): a fresh 16 byte `n` drawn here, then `n` and `ls` sealed as a one-chunk payload
/// (rule 38) under the key rule 307 names. 64 bytes.
///
/// # Errors
/// [`Code::InvalidKey`] for an `ls`, `t` or `h` of the wrong length; [`Code::InvalidObject`] for ids of the wrong form; [`Code::Internal`] if
/// `random` fails.
pub fn password_wrap(ls: &[u8], t: &[u8], h: &[u8], account: &[u8], lock: &[u8], kid: &[u8], random: &mut dyn Random) -> Result<Vec<u8>> {
    let mut n = [0u8; ID_LEN];
    random.fill(&mut n)?;
    password_wrap_inner(ls, t, h, account, lock, kid, &n)
}

/// [`password_wrap`] with its nonce given, as the vectors give it. Tests only (rule 17).
///
/// # Errors
/// As [`password_wrap`]; [`Code::InvalidObject`] for an `n` that isn't 16 bytes.
#[cfg(any(test, feature = "test-inputs"))]
pub fn password_wrap_with(ls: &[u8], t: &[u8], h: &[u8], account: &[u8], lock: &[u8], kid: &[u8], n: &[u8]) -> Result<Vec<u8>> {
    password_wrap_inner(ls, t, h, account, lock, kid, n)
}

fn password_wrap_inner(ls: &[u8], t: &[u8], h: &[u8], account: &[u8], lock: &[u8], kid: &[u8], n: &[u8]) -> Result<Vec<u8>> {
    let secret = Secret::<KEY_LEN>::copy_from(ls).map_err(|_| Code::InvalidKey)?;
    let key = password_key(t, h, account, lock, kid, n)?;
    let mut wrap = Vec::from(n);
    wrap.extend_from_slice(&seal_payload(&key, secret.expose())?);
    Ok(wrap)
}

/// Opens a password wrap (rule 307) to the lock secret.
///
/// # Errors
/// [`Code::InvalidKey`] for a `t` or `h` of the wrong length; [`Code::InvalidObject`] for ids of the wrong form or a wrap that isn't 64
/// bytes; [`Code::OpenFailed`] for a wrap made under another `t`, `h`, account, lock or key id, or changed.
pub fn password_unwrap(t: &[u8], h: &[u8], account: &[u8], lock: &[u8], kid: &[u8], wrap: &[u8]) -> Result<Secret<KEY_LEN>> {
    if wrap.len() != PASSWORD_WRAP_LEN {
        return Err(Code::InvalidObject);
    }
    let (n, payload) = wrap.split_at_checked(ID_LEN).ok_or(Code::Internal)?;
    let opened = open_payload(&password_key(t, h, account, lock, kid, n)?, payload)?;
    Secret::copy_from(&opened).map_err(|_| Code::OpenFailed)
}

// The password's request to the key-release Worker and its answer (rule 307).

/// The length of a sealed password request: HPKE's `enc`, then `h`, the one-time public key and the time as eight bytes, and the tag.
pub const PASSWORD_REQUEST_LEN: usize = 32 + KEY_LEN + KEY_LEN + 8 + kem::TAG_LEN;
/// The length of the Worker's answer: HPKE's `enc`, then `t` and the tag.
pub const PASSWORD_ANSWER_LEN: usize = WRAP_LEN;

/// HPKE's `info` of a request sealed to the Worker's lock key: `T("sylo/v1/lock-pw-request", account, lock, kid)`, which keeps a request made for one
/// account's lock from being tried on another's.
pub(crate) fn request_info(account: &[u8], lock: &[u8], kid: &[u8]) -> Result<Vec<u8>> {
    check_ids(account, lock, kid)?;
    hash::tagged(Tag::LockPwRequest, &[Value::bytes(account), Value::bytes(lock), Value::bytes(kid)])
}

/// HPKE's `info` of the answer sealed to a request's one-time key: `T("sylo/v1/lock-pw-answer", account, lock, kid)`.
pub(crate) fn answer_info(account: &[u8], lock: &[u8], kid: &[u8]) -> Result<Vec<u8>> {
    check_ids(account, lock, kid)?;
    hash::tagged(Tag::LockPwAnswer, &[Value::bytes(account), Value::bytes(lock), Value::bytes(kid)])
}

/// A password request as a device makes it: the sealed request, and the one-time secret that opens the Worker's answer, which the caller keeps for the
/// round trip alone and wipes.
pub struct PasswordRequest {
    /// `enc`, then `h` and the one-time public key sealed to the Worker's lock key (rule 307).
    pub sealed: Vec<u8>,
    /// The one-time secret, an X25519 KEM `32` recipient secret.
    pub reply: Secret<KEY_LEN>,
}

impl core::fmt::Debug for PasswordRequest {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.debug_struct("PasswordRequest").finish_non_exhaustive()
    }
}

/// Seals `h` to the key-release Worker's lock key `worker_pk` for the lock `lock` (rule 307), with a one-time key pair of the device's own for the answer. The
/// Durable Object that relays the request can't open it or the answer.
///
/// # Errors
/// [`Code::InvalidKey`] for an `h` or `worker_pk` of the wrong form; [`Code::InvalidObject`] for ids of the wrong form; [`Code::Internal`] if `random` fails.
pub fn password_request(worker_pk: &[u8], account: &[u8], lock: &[u8], kid: &[u8], h: &[u8], at: u64, random: &mut dyn Random) -> Result<PasswordRequest> {
    let info = request_info(account, lock, kid)?;
    let ephemeral = Drawn::from(random)?;
    let mut reply = Secret::<KEY_LEN>::zeroed();
    random.fill(reply.expose_mut())?;
    password_request_inner(worker_pk, &info, h, at, reply, ephemeral)
}

fn password_request_inner(worker_pk: &[u8], info: &[u8], h: &[u8], at: u64, reply: Secret<KEY_LEN>, ephemeral: Drawn<32>) -> Result<PasswordRequest> {
    if h.len() != KEY_LEN {
        return Err(Code::InvalidKey);
    }
    let mut plain = Zeroizing::new(Vec::with_capacity(2 * KEY_LEN + 8));
    plain.extend_from_slice(h);
    plain.extend_from_slice(Recipient::derive(KEM_X25519.into(), reply.expose())?.public());
    plain.extend_from_slice(&at.to_be_bytes());
    let (enc, sealed) = kem::seal(worker_pk, info, &plain, None, ephemeral)?;
    let mut request = Vec::from(enc);
    request.extend_from_slice(&sealed);
    if request.len() != PASSWORD_REQUEST_LEN {
        return Err(Code::Internal);
    }
    Ok(PasswordRequest { sealed: request, reply })
}

/// Opens the Worker's answer to a request: `t`, sealed to the request's one-time key.
///
/// # Errors
/// [`Code::InvalidKey`] for a `reply` that isn't 32 bytes; [`Code::InvalidObject`] for ids of the wrong form or an answer that isn't [`PASSWORD_ANSWER_LEN`]
/// bytes; [`Code::OpenFailed`] for an answer made for another request, account, lock or key id.
pub fn password_answer_open(reply: &[u8], account: &[u8], lock: &[u8], kid: &[u8], answer: &[u8]) -> Result<Secret<KEY_LEN>> {
    let secret = Secret::<KEY_LEN>::copy_from(reply).map_err(|_| Code::InvalidKey)?;
    hpke_open(&Recipient::derive(KEM_X25519.into(), secret.expose())?, &answer_info(account, lock, kid)?, answer)
}

/// `H(t)`: what the Worker keeps of a password, which tells a right guess from a wrong one and opens nothing (rule 307).
pub fn password_verifier(t: &[u8]) -> [u8; HASH_LEN] {
    sha256(t)
}

/// Seals `t` to a request's one-time public key `reply` (rule 307): what the key-release Worker answers a right password with, [`PASSWORD_ANSWER_LEN`] bytes.
///
/// # Errors
/// [`Code::InvalidKey`] for a `t` or key of the wrong form; [`Code::InvalidObject`] for ids of the wrong form; [`Code::Internal`] if `random` fails.
pub fn password_answer_seal(reply: &[u8], account: &[u8], lock: &[u8], kid: &[u8], t: &[u8], random: &mut dyn Random) -> Result<Vec<u8>> {
    if t.len() != HASH_LEN {
        return Err(Code::InvalidKey);
    }
    let (enc, sealed) = kem::seal(reply, &answer_info(account, lock, kid)?, t, None, Drawn::from(random)?)?;
    let mut answer = Vec::from(enc);
    answer.extend_from_slice(&sealed);
    if answer.len() != PASSWORD_ANSWER_LEN {
        return Err(Code::Internal);
    }
    Ok(answer)
}
