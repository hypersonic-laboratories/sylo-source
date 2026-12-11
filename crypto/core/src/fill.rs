//! The browser box filler's one-time key and the fill seal (crypto objects spec, rules 125 to 128). For one browser task in one start of the
//! box, the filler makes a recipient whose secret stays in its memory; a device seals one login, or one code, to it for one sign-in request;
//! and the filler opens the seal only for the fill it made, before its `exp`, for a field of the kind and in the frame and page it names.
//! The person's Durable Object relays the key and the seal and opens neither.

use alloc::string::String;
use alloc::vec::Vec;

use zeroize::Zeroizing;

use crate::allow;
use crate::cbor::{self, Map, Value};
use crate::check::{array_of, bytes_of, int_of, is_id_text, is_routine_id_text, text_of};
use crate::envelope::{self, Authentication};
use crate::error::{Code, Result};
use crate::es256;
use crate::hash::{self, HASH_LEN, KeyAlg, key_id};
use crate::kem::{KEM_X25519, Recipient};
use crate::make;
use crate::object::{self, FILL_PAD_TO, ObjectType};
use crate::otp::SavedSeed;
use crate::random::Random;
use crate::secret::Secret;
use crate::vault_items::SavedLogin;

/// The members a fill's maker fills in, which no caller's contents may hold (rule 126).
const MADE: [&str; 5] = ["v", "type", "key", "fill", "pad"];

/// How far ahead of the device's clock a fill's `exp` may be: 10 minutes (rule 126).
pub const MOST_AHEAD: u64 = 600_000;

/// The kind of field a filler types into (rule 128), each taking one kind of fill.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Field {
    /// A password's field, which takes a `login`.
    Password,
    /// A one-time code's field, which takes a `code`.
    Code,
}

impl Field {
    /// The field of its name, `password` or `code`.
    pub fn from_name(name: &str) -> Option<Self> {
        match name {
            "password" => Some(Self::Password),
            "code" => Some(Self::Code),
            _ => None,
        }
    }

    /// The kind of fill this field takes.
    pub const fn takes(self) -> &'static str {
        match self {
            Self::Password => "login",
            Self::Code => "code",
        }
    }
}

/// A fill's context (rule 126): `{"use": "fill", "key": <the fill key's id>, "fill": <the fill's id>}`.
///
/// # Errors
/// [`Code::Internal`] only on a builder bug.
pub fn context(key: &[u8; HASH_LEN], fill: &[u8]) -> Result<Map> {
    Map::new().with("use", Value::text("fill"))?.with("key", Value::bytes(key))?.with("fill", Value::bytes(fill))
}

/// The filler's key for one browser task in one start of the box (rule 125): its recipient, whose secret lives here alone and goes when this
/// drops, and the fill key object that carries its public half, the task's run and the box's start.
pub struct FillKey {
    recipient: Recipient,
    object: Vec<u8>,
    id: [u8; HASH_LEN],
    run: String,
    start: String,
}

impl core::fmt::Debug for FillKey {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.debug_struct("FillKey").field("id", &self.id).field("run", &self.run).field("start", &self.start).finish_non_exhaustive()
    }
}

impl FillKey {
    /// A new fill key for the run `run` in the box's start `start`, its secret from `random` (rule 17).
    ///
    /// # Errors
    /// [`Code::InvalidObject`] for a run that isn't id text or a start that isn't 22 characters of base64url; [`Code::Internal`] if `random`
    /// fails.
    pub fn generate(run: &str, start: &str, random: &mut dyn Random) -> Result<Self> {
        let mut secret = Secret::<32>::zeroed();
        random.fill(secret.expose_mut())?;
        Self::of(&secret, run, start)
    }

    /// The fill key a given secret makes, as the vectors give one (operation `derive_fill_key`). Tests only (rule 17).
    ///
    /// # Errors
    /// As [`FillKey::generate`].
    #[cfg(any(test, feature = "test-inputs"))]
    pub fn from_secret(secret: &[u8], run: &str, start: &str) -> Result<Self> {
        Self::of(&Secret::copy_from(secret)?, run, start)
    }

    fn of(secret: &Secret<32>, run: &str, start: &str) -> Result<Self> {
        if !is_id_text(run) || !is_routine_id_text(start) {
            return Err(Code::InvalidObject);
        }
        let recipient = Recipient::derive(KEM_X25519.into(), secret.expose())?;
        let object = plain_key(recipient.public(), run, start)?;
        let id = hash::object_id(&object)?;
        Ok(Self { recipient, object, id, run: String::from(run), start: String::from(start) })
    }

    /// The fill key object's bytes: what the box offers and the devices seal to.
    pub fn object(&self) -> &[u8] {
        &self.object
    }

    /// The fill key object's id (rule 11), which a fill and its context name.
    pub fn id(&self) -> &[u8; HASH_LEN] {
        &self.id
    }

    /// The key id a seal to it names in `kid` (rule 12).
    pub fn kid(&self) -> &[u8; HASH_LEN] {
        self.recipient.kid()
    }

    /// The browser task's run it was made for.
    pub fn run(&self) -> &str {
        &self.run
    }

    /// The box's start it was made in.
    pub fn start(&self) -> &str {
        &self.start
    }

    /// Opens a seal for the fill `request` names (rule 128).
    ///
    /// # Errors
    /// As [`open_with`].
    pub fn open(&self, request: &Request<'_>, sealed: &[u8]) -> Result<Filled> {
        open_with(&self.recipient, &self.id, request, sealed)
    }
}

/// The fill key object (rule 125) of the public key `pk`, the run and the start: what a filler makes, and what a device seals to, whether the
/// box offered it or an extension's signed fill key carried its parts (rule 205).
fn plain_key(pk: &[u8], run: &str, start: &str) -> Result<Vec<u8>> {
    let map = Map::new()
        .with("v", Value::Int(1))?
        .with("type", Value::text(ObjectType::FillKey.name()))?
        .with("kem", Value::Int(KEM_X25519.into()))?
        .with("pk", Value::bytes(pk))?
        .with("run", Value::text(run))?
        .with("start", Value::text(start))?;
    cbor::encode(&Value::Map(map))
}

/// What an extension's signed fill key names beyond the key (rule 205): the account, the hands grant it belongs to, the session key that
/// signs it, and until when it stands.
#[derive(Debug, Clone, Copy)]
pub struct HostKeyFields<'a> {
    /// The account id.
    pub account: &'a [u8; HASH_LEN],
    /// The hands intent's id.
    pub grant: &'a [u8; HASH_LEN],
    /// The session key the hands intent names.
    pub browser: &'a [u8; es256::PUBLIC_LEN],
    /// Until when it stands: not at or after.
    pub exp: u64,
}

impl FillKey {
    /// The body of this key's signed form (rule 205) and the message the extension's `WebCrypto` signs with its session key: the key's `kem`,
    /// `pk`, `run` and `start`, with `fields`, `by` the session key's id.
    ///
    /// # Errors
    /// [`Code::InvalidKey`] for a session key that isn't a valid ES256 key; [`Code::InvalidObject`] for an `exp` that isn't a time.
    pub fn host_body(&self, fields: &HostKeyFields<'_>) -> Result<(Vec<u8>, Vec<u8>)> {
        if !es256::public_valid(fields.browser) {
            return Err(Code::InvalidKey);
        }
        let exp = i64::try_from(fields.exp).ok().filter(|exp| *exp <= cbor::MAX_INT).ok_or(Code::InvalidObject)?;
        let decoded = object::decode(ObjectType::FillKey, &self.object)?;
        let members = Map::new()
            .with("account", Value::bytes(fields.account))?
            .with("grant", Value::bytes(fields.grant))?
            .with("kem", Value::Int(KEM_X25519.into()))?
            .with("pk", Value::bytes(&array_of::<32>(&decoded.map, "pk")?))?
            .with("run", Value::text(&self.run))?
            .with("start", Value::text(&self.start))?
            .with("exp", Value::Int(exp))?;
        let by = key_id(KeyAlg::Named("es256"), fields.browser)?;
        let body = make::signed_body(ObjectType::HostFillKey, &members, &by)?;
        let message = hash::signed_input(&body)?;
        Ok((body, message))
    }
}

/// An extension's signed fill key from its body and the signature its `WebCrypto` made over the message: r and s, 32 bytes each, any s, made
/// low as rule 15 says, then checked under the session key, which the body must name.
///
/// # Errors
/// Rule 48's codes for the object; [`Code::UnknownKey`] for a body naming another key; [`Code::BadSignature`] for a signature that isn't 64
/// bytes, or doesn't verify under the session key.
pub fn host_key(body: &[u8], browser: &[u8; es256::PUBLIC_LEN], signature: &[u8]) -> Result<Vec<u8>> {
    crate::pair::session_proof(ObjectType::HostFillKey, body, browser, signature)
}

/// A signed fill key whose signature, hands grant, account, run and clock a device checked (rule 206): the fill key to seal to, the way
/// [`check_key`] gives one, and when the signed key ends.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HostKey {
    /// The fill key object of the signed key's `kem`, `pk`, `run` and `start` (rule 125): what the device seals to, and what the filler made.
    pub key: Vec<u8>,
    /// The fill key object's id, which a fill names.
    pub id: [u8; HASH_LEN],
    /// The key id a seal to it names.
    pub kid: [u8; HASH_LEN],
    /// The browser task's run.
    pub run: String,
    /// The box's start.
    pub start: String,
    /// When the signed key ends.
    pub exp: u64,
}

/// Reads a signed fill key (rule 205) that the caller checked the signature of, into the fill key it carries.
pub(crate) fn host_key_parts(decoded: &object::Decoded, exp: u64) -> Result<HostKey> {
    let map = &decoded.map;
    let (pk, run, start) = (array_of::<32>(map, "pk")?, text_of(map, "run")?, text_of(map, "start")?);
    let key = plain_key(&pk, &run, &start)?;
    let id = hash::object_id(&key)?;
    Ok(HostKey { key, id, kid: key_id(KeyAlg::Kem(KEM_X25519), &pk)?, run, start, exp })
}

/// What a filler checks a seal against (rule 128): the fill it made for the request, the kind of field it will type in, the origins of that
/// field's frame and of the top-level page as it reads them at that moment, and its clock.
#[derive(Debug, Clone, Copy)]
pub struct Request<'a> {
    /// The fill's id, which the box made for the one sign-in request.
    pub fill: &'a [u8; 16],
    /// The kind of field.
    pub field: Field,
    /// The field's frame's origin.
    pub origin: &'a str,
    /// The top-level page's origin.
    pub top: &'a str,
    /// The filler's clock.
    pub now: u64,
}

/// What a seal held, for the one call that types it: a login's username and password and the vault record it came from, if it did, or a
/// code. The texts are wiped when dropped, and `Debug` shows none of them.
pub struct Filled {
    /// `login` or `code`.
    pub kind: &'static str,
    /// A login's username, when it has one.
    pub username: Option<Zeroizing<String>>,
    /// A login's password.
    pub password: Option<Zeroizing<String>>,
    /// A code.
    pub code: Option<Zeroizing<String>>,
    /// The id of the vault record a login came from; none for one the person typed.
    pub item: Option<String>,
}

impl core::fmt::Debug for Filled {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.debug_struct("Filled").field("kind", &self.kind).field("item", &self.item).finish_non_exhaustive()
    }
}

/// Rule 128 for the recipient `recipient` of the fill key whose object's id is `key`. Refuses, in this order: a seal over 16400 bytes,
/// `too_large`; the envelope as rule 41 opens one, with KEM 32, the context naming the key and the fill, and no authentication required; the
/// plaintext as rule 48 decodes a fill; a fill naming another key or fill, `wrong_fill`; `now` at or after its `exp`, `expired`; the frame's
/// origin not among its `origins` or the page's not its `top`, `wrong_origin`; a fill of another kind than the field takes, `wrong_kind`.
///
/// # Errors
/// As above.
pub fn open_with(recipient: &Recipient, key: &[u8; HASH_LEN], request: &Request<'_>, sealed: &[u8]) -> Result<Filled> {
    if sealed.len() > object::FILL_SEAL_LIMIT {
        return Err(Code::TooLarge);
    }
    let opened = envelope::open_with(recipient, KEM_X25519.into(), &context(key, request.fill)?, Authentication::Optional, sealed)?;
    let decoded = object::decode(ObjectType::Fill, &opened.plaintext)?;
    let fill = &decoded.map;
    if array_of::<HASH_LEN>(fill, "key")? != *key || bytes_of(fill, "fill")? != request.fill.as_slice() {
        return Err(Code::WrongFill);
    }
    if request.now >= u64::try_from(int_of(fill, "exp")?).map_err(|_| Code::Internal)? {
        return Err(Code::Expired);
    }
    let origins = fill.get("origins").and_then(Value::as_array).ok_or(Code::Internal)?;
    let frame_allowed = origins.iter().any(|origin| origin.as_text() == Some(request.origin));
    if !frame_allowed || fill.get("top").and_then(Value::as_text) != Some(request.top) {
        return Err(Code::WrongOrigin);
    }
    let kind = object::FILL_KINDS.into_iter().find(|kind| fill.get("kind").and_then(Value::as_text) == Some(*kind)).ok_or(Code::Internal)?;
    if kind != request.field.takes() {
        return Err(Code::WrongKind);
    }
    let secret = |name: &str| fill.contains(name).then(|| text_of(fill, name).map(Zeroizing::new)).transpose();
    Ok(Filled {
        kind,
        username: secret("username")?,
        password: secret("password")?,
        code: secret("code")?,
        item: fill.contains("item").then(|| text_of(fill, "item")).transpose()?,
    })
}

/// A fill key a device checked (rules 125 and 126, and the client protocol's rule 592): its public key and key id, its object's id, and the
/// run and start it names.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CheckedKey {
    /// The recipient's public key.
    pub pk: [u8; 32],
    /// The key id a seal to it names.
    pub kid: [u8; HASH_LEN],
    /// The fill key object's id, which a fill names.
    pub id: [u8; HASH_LEN],
    /// The browser task's run.
    pub run: String,
    /// The box's start.
    pub start: String,
}

/// Checks a fill key a device was sent with a sign-in request for the run `run`: decoded as rule 48 says, as a `fill-key`, then its `run`
/// the request's (`wrong_run`).
///
/// # Errors
/// As above.
pub fn check_key(key: &[u8], run: &str) -> Result<CheckedKey> {
    let decoded = object::decode(ObjectType::FillKey, key)?;
    let map = &decoded.map;
    if map.get("run").and_then(Value::as_text) != Some(run) {
        return Err(Code::WrongRun);
    }
    let pk = array_of::<32>(map, "pk")?;
    Ok(CheckedKey { pk, kid: key_id(KeyAlg::Kem(KEM_X25519), &pk)?, id: decoded.id()?, run: text_of(map, "run")?, start: text_of(map, "start")? })
}

/// The length a byte string of `n` bytes takes in the profile, its head included (rule 4).
fn byte_string_len(n: usize) -> usize {
    let head = match n {
        0..24 => 1usize,
        24..256 => 2,
        256..65_536 => 3,
        _ => 5,
    };
    head.saturating_add(n)
}

/// Adds `pad` to a map of fewer than 24 members: a byte string of zeros of the least length that makes its encoding a multiple of 1024 bytes
/// (rules 126 and 299). A byte string's head grows by a byte at 24, 256 and 65536 bytes, so one total just past each of those jumps cannot be
/// reached; for a map that lands there the least length is the one that reaches the next multiple, hence the search over two multiples.
pub(crate) fn pad(map: &mut Map) -> Result<()> {
    let unpadded = Zeroizing::new(cbor::encode(&Value::Map(map.clone()))?).len();
    // `pad` adds its key (four bytes: a head and three letters) and its byte string, and the map's head stays one byte (under 24 members),
    // so the least length is the first whose total lands on a multiple of 1024.
    let pad_key = 4usize;
    let length = (0..FILL_PAD_TO.saturating_mul(2).saturating_add(8))
        .find(|n| unpadded.saturating_add(pad_key).saturating_add(byte_string_len(*n)).checked_rem(FILL_PAD_TO) == Some(0))
        .ok_or(Code::Internal)?;
    map.insert("pad", Value::Bytes(alloc::vec![0; length]))
}

/// A fill's encoding (rule 126): `contents` with `v`, `type`, `key` (the fill key's id), `fill` and `pad`, a byte string of zeros of the
/// least length that makes the encoding a multiple of 1024 bytes, checked as rule 48 decodes a fill.
pub(crate) fn fill_of(key: &[u8; HASH_LEN], fill: &[u8], contents: &Map) -> Result<Zeroizing<Vec<u8>>> {
    let mut map = Map::new()
        .with("v", Value::Int(1))?
        .with("type", Value::text(ObjectType::Fill.name()))?
        .with("key", Value::bytes(key))?
        .with("fill", Value::bytes(fill))?;
    for (name, value) in contents.iter() {
        if MADE.contains(&name) {
            return Err(Code::Internal);
        }
        map.insert(name, value.clone())?;
    }
    pad(&mut map)?;
    let encoded = Zeroizing::new(cbor::encode(&Value::Map(map))?);
    object::decode(ObjectType::Fill, &encoded)?;
    Ok(encoded)
}

/// Rule 126's checks before a device seals: the fill key decoded as rule 48 says, as a `fill-key`; its `run` the request's (`wrong_run`); the
/// fill decoded as rule 48 says. Gives the key and the fill's encoding.
fn prepared(key: &[u8], run: &str, fill: &[u8], contents: &Map) -> Result<(CheckedKey, Zeroizing<Vec<u8>>)> {
    let checked = check_key(key, run)?;
    let encoded = fill_of(&checked.id, fill, contents)?;
    Ok((checked, encoded))
}

/// A device's seal of one fill (rule 126): `contents` (the fill's `kind`, `origins`, `top`, `exp` and its kind's members) made into a fill for
/// the fill `fill`, sealed in base mode to the fill key `key`, which must be for the run `run`, with the fill's context. `now` is the
/// device's clock: the fill's `exp` must be after it, by no more than [`MOST_AHEAD`] (`invalid_object`).
///
/// # Errors
/// The fill key as rule 48 decodes one, then `wrong_run`; the fill as rule 48 decodes one, then its `exp`; `invalid_key` for a key that
/// can't be sealed to; [`Code::Internal`] for contents holding a member the maker fills in, or if `random` fails.
pub fn seal(key: &[u8], run: &str, fill: &[u8], contents: &Map, now: u64, random: &mut dyn Random) -> Result<Vec<u8>> {
    let (checked, encoded) = prepared(key, run, fill, contents)?;
    let exp = contents.get("exp").and_then(Value::as_int).and_then(|exp| u64::try_from(exp).ok()).ok_or(Code::Internal)?;
    if exp <= now || exp > now.saturating_add(MOST_AHEAD) {
        return Err(Code::InvalidObject);
    }
    envelope::seal(KEM_X25519.into(), &checked.pk, &context(&checked.id, fill)?, &encoded, None, random)
}

/// [`seal`] with the file key and HPKE's ephemeral seed given, and no clock, as the vectors give them (operation `seal_fill`). Tests only
/// (rule 17).
///
/// # Errors
/// As [`seal`], but for the `exp` check.
#[cfg(any(test, feature = "test-inputs"))]
pub fn seal_with(key: &[u8], run: &str, fill: &[u8], contents: &Map, file_key: &[u8], ikm_e: &[u8]) -> Result<Vec<u8>> {
    let (checked, encoded) = prepared(key, run, fill, contents)?;
    envelope::seal_with(KEM_X25519.into(), &checked.pk, &context(&checked.id, fill)?, &encoded, None, file_key, ikm_e)
}

/// What a sign-in request asks a device to seal a saved login for (rule 143): its fill key, run, fill, field, frame origin and top-level
/// origin, the `exp` the device gives the fill, and the device's clock.
#[derive(Debug, Clone, Copy)]
pub struct Target<'a> {
    /// The fill key's bytes, as the request carried them.
    pub key: &'a [u8],
    /// The browser task's run the request names.
    pub run: &'a str,
    /// The fill's id: 16 bytes the box made.
    pub fill: &'a [u8],
    /// The kind of field.
    pub field: Field,
    /// The field's frame's origin.
    pub origin: &'a str,
    /// The top-level page's origin.
    pub top: &'a str,
    /// Until when the filler may use the fill.
    pub exp: u64,
    /// The device's clock.
    pub now: u64,
}

/// Rule 143's steps before the record is opened: the fill key as [`check_key`] checks it for the request's run; a password's field
/// (`wrong_kind`); an `exp` after the device's clock by at most [`MOST_AHEAD`] (`invalid_object`). Gives the checked key.
///
/// # Errors
/// As above.
pub fn check_target(target: &Target<'_>) -> Result<CheckedKey> {
    let checked = check_key(target.key, target.run)?;
    if target.field != Field::Password {
        return Err(Code::WrongKind);
    }
    if target.exp <= target.now || target.exp > target.now.saturating_add(MOST_AHEAD) {
        return Err(Code::InvalidObject);
    }
    Ok(checked)
}

/// Rule 143's steps once the login is open: the request's origin among its origins (`wrong_origin`), then the fill made of it for the request,
/// with the record's id as `item`, checked as rule 48 decodes a fill. Gives the fill's encoding, wiped when dropped.
///
/// # Errors
/// As above; [`Code::Internal`] for a login without an id, which no opened login is.
pub fn saved_fill(checked: &CheckedKey, target: &Target<'_>, login: &SavedLogin) -> Result<Zeroizing<Vec<u8>>> {
    if !login.names(target.origin) {
        return Err(Code::WrongOrigin);
    }
    login_fill(checked, target, login)
}

/// Rule 183's steps once the login is open: [`saved_fill`]'s, but for the origin, which the login's `origins` or its allowance must take in
/// (rule 181's `exact` or `site`), else `wrong_origin`.
///
/// # Errors
/// As above; [`Code::Internal`] for a login without an id or origins, which no opened login is.
pub fn allowed_fill(checked: &CheckedKey, target: &Target<'_>, login: &SavedLogin) -> Result<Zeroizing<Vec<u8>>> {
    if !allow::item_takes_in(login.item(), target.origin)?.fills() {
        return Err(Code::WrongOrigin);
    }
    login_fill(checked, target, login)
}

/// The fill of a saved login for the request, its origin checked already.
fn login_fill(checked: &CheckedKey, target: &Target<'_>, login: &SavedLogin) -> Result<Zeroizing<Vec<u8>>> {
    let exp = i64::try_from(target.exp).map_err(|_| Code::InvalidObject)?;
    let mut contents = Map::new()
        .with("kind", Value::text("login"))?
        .with("origins", Value::Array(alloc::vec![Value::text(target.origin)]))?
        .with("top", Value::text(target.top))?
        .with("exp", Value::Int(exp))?
        .with("item", Value::text(login.id().ok_or(Code::Internal)?))?;
    // A login with no password seals the username alone (rule 143): the filler has no password to type and says so.
    if let Some(password) = login.password() {
        contents.insert("password", Value::text(password))?;
    }
    if let Some(username) = login.username() {
        contents.insert("username", Value::text(username))?;
    }
    fill_of(&checked.id, target.fill, &contents)
}

/// Rule 143's last step: a fill's encoding [`saved_fill`] made, sealed in base mode to the checked key with the fill's context
/// (`invalid_key` for a key that can't be sealed to).
///
/// # Errors
/// As above; [`Code::Internal`] if `random` fails.
pub fn seal_saved(checked: &CheckedKey, target: &Target<'_>, encoded: &[u8], random: &mut dyn Random) -> Result<Vec<u8>> {
    envelope::seal(KEM_X25519.into(), &checked.pk, &context(&checked.id, target.fill)?, encoded, None, random)
}

/// [`seal_saved`] with the file key and HPKE's ephemeral seed given, as the vectors give them (operation `seal_vault_fill`). Tests only
/// (rule 17).
///
/// # Errors
/// As [`seal_saved`].
#[cfg(any(test, feature = "test-inputs"))]
pub fn seal_saved_with(checked: &CheckedKey, target: &Target<'_>, encoded: &[u8], file_key: &[u8], ikm_e: &[u8]) -> Result<Vec<u8>> {
    envelope::seal_with(KEM_X25519.into(), &checked.pk, &context(&checked.id, target.fill)?, encoded, None, file_key, ikm_e)
}

/// What a code's sign-in request asks a device to seal a seed's code for (rule 178): its fill key, run, fill, field, frame origin and
/// top-level origin, and the device's own clock (rule 177), never a time the request gave.
#[derive(Debug, Clone, Copy)]
pub struct CodeTarget<'a> {
    /// The fill key's bytes, as the request carried them.
    pub key: &'a [u8],
    /// The browser task's run the request names.
    pub run: &'a str,
    /// The fill's id: 16 bytes the box made.
    pub fill: &'a [u8],
    /// The kind of field.
    pub field: Field,
    /// The field's frame's origin.
    pub origin: &'a str,
    /// The top-level page's origin.
    pub top: &'a str,
    /// The device's clock.
    pub now: u64,
}

/// Rule 178's steps before the record is opened: the fill key as [`check_key`] checks it for the request's run, then a code's field
/// (`wrong_kind`). Gives the checked key.
///
/// # Errors
/// As above.
pub fn check_code_target(target: &CodeTarget<'_>) -> Result<CheckedKey> {
    let checked = check_key(target.key, target.run)?;
    if target.field != Field::Code {
        return Err(Code::WrongKind);
    }
    Ok(checked)
}

/// Rule 178's steps once the seed is open: the request's origin taken in by its `origins` or its allowance (rule 181's `exact` or `site`,
/// else `wrong_origin`), then the fill of the code of the step that holds `now`, typed until the end of the next step (rule 177), checked as
/// rule 48 decodes a fill. Gives the fill's encoding, wiped when dropped with the code.
///
/// # Errors
/// As above; [`Code::Internal`] for a seed outside its limits, which no opened seed is.
pub fn code_fill(checked: &CheckedKey, target: &CodeTarget<'_>, seed: &SavedSeed) -> Result<Zeroizing<Vec<u8>>> {
    if !allow::item_takes_in(seed.item(), target.origin)?.fills() {
        return Err(Code::WrongOrigin);
    }
    let made = seed.code(target.now)?;
    let exp = made.ends.checked_add(seed.period_ms()?).and_then(|exp| i64::try_from(exp).ok()).ok_or(Code::InvalidObject)?;
    let contents = Map::new()
        .with("kind", Value::text("code"))?
        .with("origins", Value::Array(alloc::vec![Value::text(target.origin)]))?
        .with("top", Value::text(target.top))?
        .with("exp", Value::Int(exp))?
        .with("code", Value::text(&made.code))?;
    fill_of(&checked.id, target.fill, &contents)
}

/// A fill's encoding sealed in base mode to the checked key with the context naming the fill `fill` (rules 126, 143 and 178; `invalid_key`
/// for a key that can't be sealed to).
///
/// # Errors
/// As above; [`Code::Internal`] if `random` fails.
pub fn seal_encoded(checked: &CheckedKey, fill: &[u8], encoded: &[u8], random: &mut dyn Random) -> Result<Vec<u8>> {
    envelope::seal(KEM_X25519.into(), &checked.pk, &context(&checked.id, fill)?, encoded, None, random)
}

/// [`seal_encoded`] with the file key and HPKE's ephemeral seed given, as the vectors give them. Tests only (rule 17).
///
/// # Errors
/// As [`seal_encoded`].
#[cfg(any(test, feature = "test-inputs"))]
pub fn seal_encoded_with(checked: &CheckedKey, fill: &[u8], encoded: &[u8], file_key: &[u8], ikm_e: &[u8]) -> Result<Vec<u8>> {
    envelope::seal_with(KEM_X25519.into(), &checked.pk, &context(&checked.id, fill)?, encoded, None, file_key, ikm_e)
}
