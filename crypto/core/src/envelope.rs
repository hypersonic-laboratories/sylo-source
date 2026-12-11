//! Envelopes (crypto objects spec, rules 33 to 42): a payload encrypted in chunks under a payload key from a random file key and the header,
//! and the file key and the payload's hash wrapped to one recipient with HPKE, in PSK mode when the envelope is authenticated.

use alloc::vec::Vec;

use chacha20poly1305::aead::{AeadInOut as _, KeyInit as _};
use chacha20poly1305::{ChaCha20Poly1305, Nonce, Tag};
use zeroize::{Zeroize as _, Zeroizing};

use crate::cbor::{self, Map, Value};
use crate::chain::{Chain, WEB_SCOPES};
use crate::check::{ScopeEpoch, array_of, int_of};
use crate::error::{Code, Result};
use crate::hash::{self, HASH_LEN, KeyAlg, Tag as Tagged, key_id, sha256};
use crate::kem::{self, KEM_X25519, Psk, Recipient, check_kem};
use crate::object::{self, CHUNK_TAG_LEN, ObjectType, SEALED_CHUNK, WRAP_LEN};
use crate::random::{Drawn, Random};
use crate::secret::Secret;

/// The plaintext of each chunk but the last.
const CHUNK: usize = 65_536;
/// The length of a file key.
const FILE_KEY_LEN: usize = 32;
/// The file key and the payload's hash, which the wrap holds.
const CONTENTS_LEN: usize = FILE_KEY_LEN + HASH_LEN;

/// Whether a reader requires the envelope to be authenticated (rule 41, step 4).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Authentication {
    /// Refuse an unauthenticated envelope (`not_authenticated`).
    Required,
    /// Take either, and say which it was.
    Optional,
}

/// What a reader learns from an envelope that opened (rule 41). `Debug` shows whether it was authenticated and the plaintext's length, never
/// the plaintext.
pub struct Opened {
    /// The plaintext, wiped when dropped.
    pub plaintext: Zeroizing<Vec<u8>>,
    /// Whether the envelope was authenticated.
    pub authenticated: bool,
}

impl core::fmt::Debug for Opened {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.debug_struct("Opened").field("plaintext", &self.plaintext.len()).field("authenticated", &self.authenticated).finish()
    }
}

/// A decoded envelope header (rules 33 and 34), and where its payload starts.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Header {
    /// The whole header map.
    pub map: Map,
    /// The recipient's KEM.
    pub kem: u16,
    /// The recipient's key id.
    pub kid: [u8; HASH_LEN],
    /// The context.
    pub ctx: Map,
    /// Whether the envelope is authenticated.
    pub auth: bool,
    /// The header's length; the payload follows it.
    pub len: usize,
}

impl Header {
    /// Decodes an envelope's header as rule 48 says, its payload's framing included.
    ///
    /// # Errors
    /// The codes of rule 48 for an envelope.
    pub fn decode(envelope: &[u8]) -> Result<Self> {
        let decoded = object::decode(ObjectType::Envelope, envelope)?;
        let map = decoded.map.clone();
        Ok(Self {
            kem: u16::try_from(int_of(&map, "kem")?).map_err(|_| Code::Internal)?,
            kid: array_of(&map, "kid")?,
            ctx: map.get("ctx").and_then(Value::as_map).cloned().ok_or(Code::Internal)?,
            auth: map.contains("auth"),
            len: decoded.header_len,
            map,
        })
    }

    /// The header without the recipient's members, which the payload key covers (rule 37).
    fn rest(&self) -> Map {
        self.map.without(&["kem", "kid", "enc", "wrap"])
    }
}

/// The payload key: `HKDF(file key, T("sylo/v1/payload", CBOR(rest)))`, where `rest` is the header without `kem`, `kid`, `enc` and `wrap`.
fn payload_key(file_key: &[u8], rest: &Map) -> Result<Secret<32>> {
    let rest = cbor::encode(&Value::Map(rest.clone()))?;
    hash::hkdf(file_key, &hash::tagged(Tagged::Payload, &[Value::Bytes(rest)])?)
}

/// Where a chunk sits in its payload.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Place {
    Last,
    Before,
}

impl Place {
    fn of(index: usize, count: usize) -> Self {
        if index.checked_add(1) == Some(count) { Self::Last } else { Self::Before }
    }
}

/// The opened header, the payload, and the file key and payload hash the wrap held.
type Unwrapped<'a> = (Header, &'a [u8], Zeroizing<Vec<u8>>);

/// Chunk `index`'s nonce: the index as 11 big-endian bytes, then `0x01` for the last chunk and `0x00` for any other (rule 38).
fn chunk_nonce(index: usize, place: Place) -> Result<Nonce> {
    let index = u64::try_from(index).map_err(|_| Code::Internal)?.to_be_bytes();
    let mut nonce = [0u8; 12];
    nonce.get_mut(3..11).ok_or(Code::Internal)?.copy_from_slice(&index);
    *nonce.last_mut().ok_or(Code::Internal)? = u8::from(place == Place::Last);
    Ok(Nonce::from(nonce))
}

fn cipher(key: &Secret<32>) -> Result<ChaCha20Poly1305> {
    ChaCha20Poly1305::new_from_slice(key.expose()).map_err(|_| Code::Internal)
}

/// The payload: the plaintext in chunks of 65536 bytes, each but the last full, each sealed under the payload key with an empty associated
/// data; the last chunk is empty only when the plaintext is (rule 38). The app seal's payload is made the same way (rule 302).
pub(crate) fn seal_payload(key: &Secret<32>, plaintext: &[u8]) -> Result<Vec<u8>> {
    let cipher = cipher(key)?;
    let count = plaintext.len().div_ceil(CHUNK).max(1);
    let mut payload = Vec::with_capacity(plaintext.len().saturating_add(count.saturating_mul(CHUNK_TAG_LEN)));
    for index in 0..count {
        let start = index.checked_mul(CHUNK).ok_or(Code::Internal)?;
        let end = start.saturating_add(CHUNK).min(plaintext.len());
        let mut chunk = Zeroizing::new(plaintext.get(start..end).ok_or(Code::Internal)?.to_vec());
        let tag = cipher.encrypt_inout_detached(&chunk_nonce(index, Place::of(index, count))?, &[], chunk.as_mut_slice().into()).map_err(|_| Code::Internal)?;
        payload.extend_from_slice(&chunk);
        payload.extend_from_slice(&tag);
        chunk.zeroize();
    }
    Ok(payload)
}

/// Opens every chunk of a payload whose framing rule 39 has checked.
pub(crate) fn open_payload(key: &Secret<32>, payload: &[u8]) -> Result<Zeroizing<Vec<u8>>> {
    let cipher = cipher(key)?;
    let pieces: Vec<&[u8]> = payload.chunks(SEALED_CHUNK).collect();
    let mut plaintext = Zeroizing::new(Vec::with_capacity(payload.len()));
    for (index, piece) in pieces.iter().enumerate() {
        let split = piece.len().checked_sub(CHUNK_TAG_LEN).ok_or(Code::OpenFailed)?;
        let (sealed, tag) = piece.split_at_checked(split).ok_or(Code::OpenFailed)?;
        let tag = Tag::try_from(tag).map_err(|_| Code::OpenFailed)?;
        let mut chunk = Zeroizing::new(sealed.to_vec());
        cipher
            .decrypt_inout_detached(&chunk_nonce(index, Place::of(index, pieces.len()))?, &[], chunk.as_mut_slice().into(), &tag)
            .map_err(|_| Code::OpenFailed)?;
        plaintext.extend_from_slice(&chunk);
    }
    Ok(plaintext)
}

/// HPKE's `info` for a file key's wrap: `T("sylo/v1/file-key")` (rule 36).
fn file_key_info() -> Result<Vec<u8>> {
    hash::tagged(Tagged::FileKey, &[])
}

/// The recipient's members of a header: `kem`, `kid`, `enc` and `wrap`, the file key and payload hash wrapped to `public` (rule 36), in PSK
/// mode with `auth_key` when it is given.
fn wrap_file_key(kem: i64, public: &[u8], contents: &[u8], auth_key: Option<&[u8]>, ephemeral: Drawn<32>) -> Result<[(&'static str, Value); 4]> {
    check_kem(kem)?;
    if public.len() != kem::PUBLIC_LEN {
        return Err(Code::InvalidKey);
    }
    let kid = key_id(KeyAlg::Kem(KEM_X25519), public)?;
    let psk = auth_key.map(|key| Psk { key, id: &kid });
    let (enc, wrap) = kem::seal(public, &file_key_info()?, contents, psk, ephemeral)?;
    if wrap.len() != WRAP_LEN {
        return Err(Code::Internal);
    }
    Ok([("kem", Value::Int(KEM_X25519.into())), ("kid", Value::bytes(&kid)), ("enc", Value::bytes(&enc)), ("wrap", Value::Bytes(wrap))])
}

/// Seals `plaintext` to the recipient `public` of KEM `kem` with the context `ctx`, authenticated with `auth_key` when it is given (rule 36).
/// The file key and HPKE's ephemeral key come from `random`.
///
/// # Errors
/// In this order: [`Code::UnknownKem`] for a KEM this version doesn't implement; [`Code::InvalidObject`] for a context rule 35 refuses;
/// [`Code::InvalidKey`] for a public key of the wrong length or that gives an all-zero shared secret; [`Code::Internal`] if `random` fails.
pub fn seal(kem: i64, public: &[u8], ctx: &Map, plaintext: &[u8], auth_key: Option<&Secret<32>>, random: &mut dyn Random) -> Result<Vec<u8>> {
    let mut file_key = Secret::zeroed();
    random.fill(file_key.expose_mut())?;
    seal_inner(kem, public, ctx, plaintext, auth_key.map(Secret::expose), &file_key, Drawn::from(random)?)
}

/// [`seal`] with the file key and HPKE's ephemeral seed (`ikm_e`) given, as the vectors give them. Tests only (rule 17).
///
/// # Errors
/// As [`seal`].
#[cfg(any(test, feature = "test-inputs"))]
pub fn seal_with(kem: i64, public: &[u8], ctx: &Map, plaintext: &[u8], auth_key: Option<&[u8]>, file_key: &[u8], ikm_e: &[u8]) -> Result<Vec<u8>> {
    let file_key = Secret::copy_from(file_key)?;
    seal_inner(kem, public, ctx, plaintext, auth_key, &file_key, Drawn::given(Secret::copy_from(ikm_e)?))
}

fn seal_inner(kem: i64, public: &[u8], ctx: &Map, plaintext: &[u8], auth_key: Option<&[u8]>, file_key: &Secret<32>, ephemeral: Drawn<32>) -> Result<Vec<u8>> {
    check_kem(kem)?;
    object::check_context(Some(&Value::Map(ctx.clone())))?;
    let mut rest = Map::new().with("v", Value::Int(1))?.with("type", Value::text("envelope"))?.with("ctx", Value::Map(ctx.clone()))?;
    if auth_key.is_some() {
        rest.insert("auth", Value::Bool(true))?;
    }
    let payload = seal_payload(&payload_key(file_key.expose(), &rest)?, plaintext)?;
    let mut contents = Zeroizing::new([0u8; CONTENTS_LEN]);
    contents.get_mut(..FILE_KEY_LEN).ok_or(Code::Internal)?.copy_from_slice(file_key.expose());
    contents.get_mut(FILE_KEY_LEN..).ok_or(Code::Internal)?.copy_from_slice(&sha256(&payload));
    let mut header = rest;
    for (name, value) in wrap_file_key(kem, public, contents.as_slice(), auth_key, ephemeral)? {
        header.insert(name, value)?;
    }
    let mut envelope = cbor::encode(&Value::Map(header))?;
    envelope.extend_from_slice(&payload);
    Ok(envelope)
}

/// `envelope` with its payload replaced by `payload` and its wrap written again over it as rule 36 writes one: the same file key, the new
/// payload's SHA-256, the same mode, HPKE's ephemeral seed `ikm_e`; every other header member stays, so the payload key does too. How
/// vectors reach a payload whose wrap and framing hold but whose chunks are dropped, swapped, repeated or cut, so that only the chunks'
/// own checks (rule 38) can refuse it. Tests only (rule 17).
///
/// # Errors
/// Rule 41's codes for opening the wrap with `secret`; then as [`seal`].
#[cfg(any(test, feature = "test-inputs"))]
pub fn reframed_with(secret: &[u8], kem: i64, envelope: &[u8], payload: &[u8], ikm_e: &[u8]) -> Result<Vec<u8>> {
    let recipient = Recipient::derive(kem, secret)?;
    let header = Header::decode(envelope)?;
    let (header, _, contents) = open_wrap(&recipient, kem, &header.ctx.clone(), Authentication::Optional, envelope)?;
    let mut new_contents = Zeroizing::new(contents.to_vec());
    new_contents.get_mut(FILE_KEY_LEN..).ok_or(Code::Internal)?.copy_from_slice(&sha256(payload));
    let auth_key: Option<&[u8]> = if header.auth { Some(recipient.auth_key().expose()) } else { None };
    let mut map = header.map.without(&["kem", "kid", "enc", "wrap"]);
    for (name, value) in wrap_file_key(kem, recipient.public(), &new_contents, auth_key, Drawn::given(Secret::copy_from(ikm_e)?))? {
        map.insert(name, value)?;
    }
    let mut reframed = cbor::encode(&Value::Map(map))?;
    reframed.extend_from_slice(payload);
    Ok(reframed)
}

/// Rule 41's steps 1 to 5 up to the wrap: the decoded header, the payload, and the file key and payload hash the wrap holds.
fn open_wrap<'a>(recipient: &Recipient, kem: i64, ctx: &Map, authentication: Authentication, envelope: &'a [u8]) -> Result<Unwrapped<'a>> {
    let header = Header::decode(envelope)?;
    let payload = envelope.get(header.len..).ok_or(Code::Internal)?;
    if i64::from(header.kem) != kem {
        return Err(Code::WrongRecipient);
    }
    check_kem(kem)?;
    if header.kid != *recipient.kid() {
        return Err(Code::WrongRecipient);
    }
    if header.ctx != *ctx {
        return Err(Code::WrongContext);
    }
    if authentication == Authentication::Required && !header.auth {
        return Err(Code::NotAuthenticated);
    }
    let psk = header.auth.then(|| Psk { key: recipient.auth_key().expose(), id: recipient.kid() });
    let enc = header.map.get("enc").and_then(Value::as_bytes).ok_or(Code::Internal)?;
    let wrap = header.map.get("wrap").and_then(Value::as_bytes).ok_or(Code::Internal)?;
    let contents = kem::open(recipient, enc, &file_key_info()?, wrap, psk)?;
    if contents.len() != CONTENTS_LEN {
        return Err(Code::OpenFailed);
    }
    Ok((header, payload, contents))
}

/// Rule 41's step 5 after the wrap: every chunk, then the payload's hash against the one the wrap holds.
fn open_contents(header: &Header, payload: &[u8], contents: &[u8]) -> Result<Zeroizing<Vec<u8>>> {
    let (file_key, payload_hash) = contents.split_at_checked(FILE_KEY_LEN).ok_or(Code::Internal)?;
    let plaintext = open_payload(&payload_key(file_key, &header.rest())?, payload)?;
    if sha256(payload) != payload_hash {
        return Err(Code::OpenFailed);
    }
    Ok(plaintext)
}

/// Opens `envelope` as rule 41 says: with the recipient secret `secret` it expects it to be sealed to, the KEM `kem`, the context `ctx`,
/// and whether it requires authentication, refusing with the first code that applies.
///
/// # Errors
/// Rule 41's codes, in its order.
pub fn open(secret: &[u8], kem: i64, ctx: &Map, authentication: Authentication, envelope: &[u8]) -> Result<Opened> {
    let header = Header::decode(envelope)?;
    if i64::from(header.kem) != kem {
        return Err(Code::WrongRecipient);
    }
    let recipient = Recipient::derive(kem, secret)?;
    open_with(&recipient, kem, ctx, authentication, envelope)
}

/// [`open`] with the recipient already derived.
///
/// # Errors
/// As [`open`].
pub fn open_with(recipient: &Recipient, kem: i64, ctx: &Map, authentication: Authentication, envelope: &[u8]) -> Result<Opened> {
    let (header, payload, contents) = open_wrap(recipient, kem, ctx, authentication, envelope)?;
    let plaintext = open_contents(&header, payload, &contents)?;
    Ok(Opened { plaintext, authenticated: header.auth })
}

/// Where a re-wrap moves an envelope: the new recipient's KEM, public key, and authentication key for an authenticated envelope.
#[derive(Debug, Clone, Copy)]
pub struct RewrapTo<'a> {
    /// The new recipient's KEM.
    pub kem: i64,
    /// The new recipient's public key.
    pub public: &'a [u8],
    /// The new recipient's authentication key: given exactly when the envelope is authenticated.
    pub auth_key: Option<&'a [u8]>,
}

/// Moves `envelope` to another recipient without touching its payload (rule 40): opens it whole with `secret`, requiring authentication as
/// `authentication` says, then wraps the same file key and payload hash, carried from the old wrap, to `to`. Every other header member and
/// the payload stay as they were.
///
/// # Errors
/// Rule 41's codes; then [`Code::AuthMismatch`], [`Code::UnknownKem`] and [`Code::InvalidKey`] for `to`.
pub fn rewrap(
    secret: &[u8],
    kem: i64,
    ctx: &Map,
    authentication: Authentication,
    envelope: &[u8],
    to: RewrapTo<'_>,
    random: &mut dyn Random,
) -> Result<Vec<u8>> {
    rewrap_inner(secret, kem, ctx, authentication, envelope, to, Drawn::from(random)?)
}

/// [`rewrap`] with HPKE's ephemeral seed (`ikm_e`) given, as the vectors give it, taking either kind of envelope. Tests only (rule 17).
///
/// # Errors
/// As [`rewrap`].
#[cfg(any(test, feature = "test-inputs"))]
pub fn rewrap_with(secret: &[u8], kem: i64, ctx: &Map, envelope: &[u8], to: RewrapTo<'_>, ikm_e: &[u8]) -> Result<Vec<u8>> {
    rewrap_inner(secret, kem, ctx, Authentication::Optional, envelope, to, Drawn::given(Secret::copy_from(ikm_e)?))
}

fn rewrap_inner(
    secret: &[u8],
    kem: i64,
    ctx: &Map,
    authentication: Authentication,
    envelope: &[u8],
    to: RewrapTo<'_>,
    ephemeral: Drawn<32>,
) -> Result<Vec<u8>> {
    let header = Header::decode(envelope)?;
    if i64::from(header.kem) != kem {
        return Err(Code::WrongRecipient);
    }
    let recipient = Recipient::derive(kem, secret)?;
    let (header, payload, contents) = open_wrap(&recipient, kem, ctx, authentication, envelope)?;
    open_contents(&header, payload, &contents)?;
    if header.auth != to.auth_key.is_some() {
        return Err(Code::AuthMismatch);
    }
    let mut map = header.map.without(&["kem", "kid", "enc", "wrap"]);
    for (name, value) in wrap_file_key(to.kem, to.public, &contents, to.auth_key, ephemeral)? {
        map.insert(name, value)?;
    }
    let mut moved = cbor::encode(&Value::Map(map))?;
    moved.extend_from_slice(payload);
    Ok(moved)
}

/// A scope wrap's context (rule 256): `{"use": "scope-wrap", "account": <the account id>, "device": <the web device's id>, "scope": <the scope>,
/// "epoch": <the epoch>}`.
///
/// # Errors
/// [`Code::ScopeNotGranted`] for a scope that isn't one a web device may hold (rule 253); [`Code::InvalidObject`] for an epoch rule 44 refuses.
pub fn scope_wrap_context(account: &[u8; HASH_LEN], device: &[u8; 16], scope: &str, epoch: u32) -> Result<Map> {
    if !WEB_SCOPES.contains(&scope) {
        return Err(Code::ScopeNotGranted);
    }
    if epoch == 0 {
        return Err(Code::InvalidObject);
    }
    context_of(account, device, scope, epoch)
}

/// Rule 256's context for whatever `scope` and `epoch` a reader expects, which it checks after opening, as rule 256 orders them.
fn context_of(account: &[u8; HASH_LEN], device: &[u8; 16], scope: &str, epoch: u32) -> Result<Map> {
    Map::new()
        .with("use", Value::text("scope-wrap"))?
        .with("account", Value::bytes(account))?
        .with("device", Value::bytes(device))?
        .with("scope", Value::text(scope))?
        .with("epoch", Value::Int(i64::from(epoch)))
}

/// A scope wrap (rule 256): the secret of one epoch of `scope`, as a scope-keys object (rule 44) of exactly that epoch, sealed to the web
/// entry's `recipient` `recipient_pk` as an unauthenticated envelope (rule 36) with [`scope_wrap_context`]. Anyone holding the public key can
/// make one, so the reader's check against the identity-signed head is what makes it count ([`open_scope_wrap`]).
///
/// # Errors
/// As [`scope_wrap_context`]; then as [`seal`].
pub fn seal_scope_wrap(
    secret: &Secret<32>,
    account: &[u8; HASH_LEN],
    device: &[u8; 16],
    recipient_pk: &[u8; 32],
    scope: &str,
    epoch: u32,
    random: &mut dyn Random,
) -> Result<Vec<u8>> {
    let (ctx, plaintext) = scope_wrap_parts(secret, account, device, scope, epoch)?;
    seal(KEM_X25519.into(), recipient_pk, &ctx, &plaintext, None, random)
}

/// [`seal_scope_wrap`] with the file key and HPKE's ephemeral seed (`ikm_e`) given, as the vectors give them. Tests only (rule 17).
///
/// # Errors
/// As [`seal_scope_wrap`].
#[cfg(any(test, feature = "test-inputs"))]
#[expect(clippy::too_many_arguments, reason = "seal_scope_wrap's seven, and the vector's file key and seed in place of its random source")]
pub fn seal_scope_wrap_with(
    secret: &Secret<32>,
    account: &[u8; HASH_LEN],
    device: &[u8; 16],
    recipient_pk: &[u8; 32],
    scope: &str,
    epoch: u32,
    file_key: &[u8],
    ikm_e: &[u8],
) -> Result<Vec<u8>> {
    let (ctx, plaintext) = scope_wrap_parts(secret, account, device, scope, epoch)?;
    seal_with(KEM_X25519.into(), recipient_pk, &ctx, &plaintext, None, file_key, ikm_e)
}

/// A scope wrap's context and the scope-keys object it seals, which [`seal_scope_wrap`] and its vector form share.
fn scope_wrap_parts(secret: &Secret<32>, account: &[u8; HASH_LEN], device: &[u8; 16], scope: &str, epoch: u32) -> Result<(Map, Zeroizing<Vec<u8>>)> {
    let ctx = scope_wrap_context(account, device, scope, epoch)?;
    let plaintext = crate::make::scope_keys_object(&[(ScopeEpoch { scope: alloc::string::String::from(scope), epoch }, secret)])?;
    Ok((ctx, plaintext))
}

/// Opens a scope wrap as a web device does (operation `open_scope_wrap`, rule 256): with its recipient secret, KEM `32`, the context for
/// `device`, `scope` and `epoch`, and no authentication required (rule 41), then refusing with the first code that applies: the scope-keys
/// object decoded as rule 48 says; a key other than exactly the context's scope and epoch, or a scope that isn't one of rule 253's:
/// [`Code::ScopeNotGranted`]; a secret whose recipient key id isn't the one `chain`'s last head lists for that scope epoch:
/// [`Code::KeyMismatch`], for which the caller fetches a newer chain once (rule 66). The last check is what makes a wrap count.
///
/// # Errors
/// As above, in that order.
pub fn open_scope_wrap(recipient: &Secret<32>, chain: &Chain, device: &[u8; 16], scope: &str, epoch: u32, envelope: &[u8]) -> Result<Secret<32>> {
    let ctx = context_of(chain.account(), device, scope, epoch)?;
    let opened = open(recipient.expose(), KEM_X25519.into(), &ctx, Authentication::Optional, envelope)?;
    let mut keys = object::decode_scope_keys(&opened.plaintext)?;
    let (Some(key), None) = (keys.pop(), keys.first()) else {
        return Err(Code::ScopeNotGranted);
    };
    if key.scope.scope != scope || key.scope.epoch != epoch || !WEB_SCOPES.contains(&scope) {
        return Err(Code::ScopeNotGranted);
    }
    let entry = chain.epoch_entry(scope, epoch).ok_or(Code::KeyMismatch)?;
    if entry.kem != KEM_X25519 {
        return Err(Code::KeyMismatch);
    }
    let listed = key_id(KeyAlg::Kem(entry.kem), &entry.pk)?;
    if *Recipient::derive(KEM_X25519.into(), key.secret.expose())?.kid() != listed {
        return Err(Code::KeyMismatch);
    }
    Ok(key.secret)
}

/// The id of an envelope: of its whole encoding, payload included (rule 11).
///
/// # Errors
/// [`Code::Internal`] only on an envelope too long to encode.
pub fn id(envelope: &[u8]) -> Result<[u8; HASH_LEN]> {
    hash::object_id(envelope)
}
