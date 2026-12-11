//! A home channel (crypto objects spec, rules 272 and 275): the Noise Protocol Framework's `Noise_IK_25519_ChaChaPoly_SHA256` (revision 34)
//! from one of the person's clients, the initiator, to the home runtime's activation, the responder. The prologue binds the account and the
//! ticket the client verified; the responder's static key is the activation's channel key, which the ticket carries, so only the runtime
//! holding that activation's recipient secret finishes the handshake. The initiator's static key is fresh for each channel and names nothing:
//! the channel proof, the first transport message, does. Transport messages are opened strictly in order under Noise's implicit counter,
//! each side's key is rekeyed every 2^20 messages with no signal, and every key and the handshake's state is wiped as soon as it's done with.
//!
//! Written here, over the core's X25519, ChaCha20-Poly1305, SHA-256 and HMAC, rather than taken from a Noise crate: the pattern is one, its
//! messages carry no payload, and the generator checks it against the published test vectors for this protocol.

use alloc::vec::Vec;

use chacha20poly1305::aead::AeadInOut as _;
use chacha20poly1305::{ChaCha20Poly1305, Nonce, Tag};
use curve25519_dalek::montgomery::MontgomeryPoint;
use hmac::{Hmac, KeyInit, Mac};
use sha2::{Digest, Sha256};
use zeroize::{Zeroize, Zeroizing};

use crate::cbor::Value;
use crate::error::{Code, Result};
use crate::hash::{self, HASH_LEN, Tag as Tagged};
use crate::random::Random;
use crate::secret::Secret;

/// The protocol's name, as Noise's ASCII bytes: exactly 32, so it is the handshake's first hash as it stands (Noise, section 5.2).
pub const PROTOCOL: &[u8; 32] = b"Noise_IK_25519_ChaChaPoly_SHA256";
/// Message 1, `e, es, s, ss` with an empty payload: an ephemeral key, the static key sealed and the payload's tag.
pub const MESSAGE1_LEN: usize = 96;
/// Message 2, `e, ee, se` with an empty payload: an ephemeral key and the payload's tag.
pub const MESSAGE2_LEN: usize = 48;
/// The longest transport message, its tag included (rule 275).
pub const MESSAGE_MAX: usize = 65_535;
/// ChaCha20-Poly1305's tag.
pub const TAG_LEN: usize = 16;
/// The longest a transport message's plaintext may be.
pub const PLAINTEXT_MAX: usize = MESSAGE_MAX - TAG_LEN;
/// Each side rekeys after every this many messages under a key (rule 275).
pub const REKEY_EVERY: u64 = 1 << 20;
/// A sender whose counter would reach this sends no more (rule 275).
pub const COUNTER_END: u64 = 1 << 40;
/// A channel lasts at most this long from its handshake, by the initiator's clock (rule 275).
pub const LIFETIME: u64 = 86_400_000;
/// The nonce Noise's `Rekey()` encrypts under: 2^64 - 1, which no message uses.
const REKEY_NONCE: u64 = u64::MAX;

type HmacSha256 = Hmac<Sha256>;

/// The X25519 public key of a private key, read as `decodeScalar25519` reads a scalar (RFC 7748).
pub fn public_of(private: &Secret<32>) -> [u8; 32] {
    let mut bytes = [0u8; 32];
    bytes.copy_from_slice(private.expose());
    let public = MontgomeryPoint::mul_base_clamped(bytes).to_bytes();
    bytes.zeroize();
    public
}

/// X25519 of a private key and a peer's public key; an output of 32 zero bytes, which a public key of small order gives, is `invalid_key`
/// (rule 272, as for HPKE, rule 16).
fn dh(private: &Secret<32>, public: &[u8; 32]) -> Result<Secret<32>> {
    let mut bytes = [0u8; 32];
    bytes.copy_from_slice(private.expose());
    let mut shared = MontgomeryPoint(*public).mul_clamped(bytes).to_bytes();
    bytes.zeroize();
    let zero = shared.iter().all(|byte| *byte == 0);
    let out = Secret::copy_from(&shared);
    shared.zeroize();
    if zero {
        return Err(Code::InvalidKey);
    }
    out
}

fn hmac(key: &[u8], parts: &[&[u8]]) -> Result<Secret<32>> {
    let mut mac = <HmacSha256 as KeyInit>::new_from_slice(key).map_err(|_| Code::Internal)?;
    for part in parts {
        mac.update(part);
    }
    let mut digest = mac.finalize().into_bytes();
    let out = Secret::copy_from(digest.as_slice());
    digest.as_mut_slice().zeroize();
    out
}

/// Noise's `HKDF(chaining_key, input_key_material, 2)` (section 4.3).
fn hkdf2(chaining_key: &Secret<32>, ikm: &[u8]) -> Result<(Secret<32>, Secret<32>)> {
    let temp = hmac(chaining_key.expose(), &[ikm])?;
    let first = hmac(temp.expose(), &[&[1]])?;
    let second = hmac(temp.expose(), &[first.expose(), &[2]])?;
    Ok((first, second))
}

/// `ChaChaPoly`'s nonce for counter `n`: 32 bits of zeros, then `n` as 64 little-endian bits (Noise, section 12.3).
fn nonce(n: u64) -> Nonce {
    let mut nonce = [0u8; 12];
    for (slot, byte) in nonce.iter_mut().skip(4).zip(n.to_le_bytes()) {
        *slot = byte;
    }
    Nonce::from(nonce)
}

fn encrypt(key: &Secret<32>, n: u64, ad: &[u8], plaintext: &[u8]) -> Result<Vec<u8>> {
    let cipher = ChaCha20Poly1305::new_from_slice(key.expose()).map_err(|_| Code::Internal)?;
    let mut sealed = plaintext.to_vec();
    let tag = cipher.encrypt_inout_detached(&nonce(n), ad, sealed.as_mut_slice().into()).map_err(|_| Code::Internal)?;
    sealed.extend_from_slice(&tag);
    Ok(sealed)
}

fn decrypt(key: &Secret<32>, n: u64, ad: &[u8], ciphertext: &[u8]) -> Result<Zeroizing<Vec<u8>>> {
    let split = ciphertext.len().checked_sub(TAG_LEN).ok_or(Code::OpenFailed)?;
    let (body, tag) = ciphertext.split_at_checked(split).ok_or(Code::OpenFailed)?;
    let tag = Tag::try_from(tag).map_err(|_| Code::OpenFailed)?;
    let cipher = ChaCha20Poly1305::new_from_slice(key.expose()).map_err(|_| Code::Internal)?;
    let mut opened = Zeroizing::new(body.to_vec());
    cipher.decrypt_inout_detached(&nonce(n), ad, opened.as_mut_slice().into(), &tag).map_err(|_| Code::OpenFailed)?;
    Ok(opened)
}

/// Noise's `Rekey()`: the first 32 bytes of 32 zeros encrypted under the key at nonce 2^64 - 1 (section 4.2).
fn rekey(key: &Secret<32>) -> Result<Secret<32>> {
    let mut sealed = encrypt(key, REKEY_NONCE, &[], &[0u8; 32])?;
    let out = Secret::copy_from(sealed.get(..32).ok_or(Code::Internal)?);
    sealed.zeroize();
    out
}

/// A handshake's prologue: `T("sylo/v1/home-channel", account, ticket)` (rule 272).
///
/// # Errors
/// [`Code::Internal`] only if the encoder fails.
pub fn prologue(account: &[u8], ticket: &[u8]) -> Result<Vec<u8>> {
    hash::tagged(Tagged::HomeChannel, &[Value::bytes(account), Value::bytes(ticket)])
}

/// Noise's `SymmetricState` with its `CipherState` (sections 5.1 and 5.2): the chaining key, the hash, and the key and counter once one is
/// mixed in.
struct Symmetric {
    chaining: Secret<32>,
    hash: [u8; HASH_LEN],
    key: Option<Secret<32>>,
    n: u64,
}

impl Symmetric {
    fn new(prologue: &[u8]) -> Result<Self> {
        let mut state = Self { chaining: Secret::copy_from(PROTOCOL)?, hash: *PROTOCOL, key: None, n: 0 };
        state.mix_hash(prologue);
        Ok(state)
    }

    fn mix_hash(&mut self, data: &[u8]) {
        let mut digest = Sha256::new();
        digest.update(self.hash);
        digest.update(data);
        self.hash = digest.finalize().into();
    }

    fn mix_key(&mut self, ikm: &Secret<32>) -> Result<()> {
        let (chaining, key) = hkdf2(&self.chaining, ikm.expose())?;
        self.chaining = chaining;
        self.key = Some(key);
        self.n = 0;
        Ok(())
    }

    fn encrypt_and_hash(&mut self, plaintext: &[u8]) -> Result<Vec<u8>> {
        let key = self.key.as_ref().ok_or(Code::Internal)?;
        let sealed = encrypt(key, self.n, &self.hash, plaintext)?;
        self.n = self.n.checked_add(1).ok_or(Code::Internal)?;
        self.mix_hash(&sealed);
        Ok(sealed)
    }

    fn decrypt_and_hash(&mut self, ciphertext: &[u8]) -> Result<Zeroizing<Vec<u8>>> {
        let key = self.key.as_ref().ok_or(Code::Internal)?;
        let opened = decrypt(key, self.n, &self.hash, ciphertext)?;
        self.n = self.n.checked_add(1).ok_or(Code::Internal)?;
        self.mix_hash(ciphertext);
        Ok(opened)
    }

    /// Noise's `Split()`: the initiator's and the responder's sending keys, and the handshake hash, the channel hash (rule 272). The rest of
    /// the state is wiped as it drops.
    fn split(self) -> Result<(Secret<32>, Secret<32>, [u8; HASH_LEN])> {
        let (first, second) = hkdf2(&self.chaining, &[])?;
        Ok((first, second, self.hash))
    }
}

impl Drop for Symmetric {
    fn drop(&mut self) {
        self.hash.zeroize();
    }
}

fn public_from(bytes: &[u8]) -> Result<[u8; 32]> {
    bytes.try_into().map_err(|_| Code::Malformed)
}

/// One side's key for its direction of a channel: the key and its counter, the counter going on across rekeys (rule 275).
struct Direction {
    key: Secret<32>,
    n: u64,
}

impl Direction {
    /// Moves the counter on past a message, rekeying after every 2^20 (rule 275); the replaced key is wiped as it drops.
    fn advance(&mut self) -> Result<()> {
        self.n = self.n.checked_add(1).ok_or(Code::Internal)?;
        if self.n.is_multiple_of(REKEY_EVERY) {
            self.key = rekey(&self.key)?;
        }
        Ok(())
    }

    fn seal(&mut self, plaintext: &[u8]) -> Result<Vec<u8>> {
        if plaintext.len() > PLAINTEXT_MAX {
            return Err(Code::TooLarge);
        }
        if self.n >= COUNTER_END {
            return Err(Code::Expired);
        }
        let message = encrypt(&self.key, self.n, &[], plaintext)?;
        self.advance()?;
        Ok(message)
    }

    fn open(&mut self, message: &[u8]) -> Result<Zeroizing<Vec<u8>>> {
        if message.len() < TAG_LEN {
            return Err(Code::Malformed);
        }
        if message.len() > MESSAGE_MAX {
            return Err(Code::TooLarge);
        }
        if self.n >= COUNTER_END {
            return Err(Code::Expired);
        }
        let plaintext = decrypt(&self.key, self.n, &[], message)?;
        self.advance()?;
        Ok(plaintext)
    }
}

/// An open home channel, from either end: its sending and receiving keys and the channel hash. Any refusal ends it, and an ended channel,
/// or one that drops, holds no key.
pub struct Channel {
    keys: Option<(Direction, Direction)>,
    hash: [u8; HASH_LEN],
}

impl core::fmt::Debug for Channel {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.debug_struct("Channel").field("ended", &self.keys.is_none()).finish_non_exhaustive()
    }
}

impl Drop for Channel {
    fn drop(&mut self) {
        self.end();
    }
}

impl Channel {
    fn new(send: Secret<32>, receive: Secret<32>, hash: [u8; HASH_LEN]) -> Self {
        Self { keys: Some((Direction { key: send, n: 0 }, Direction { key: receive, n: 0 })), hash }
    }

    /// The channel hash: what the channel proof signs (rule 273).
    pub fn hash(&self) -> &[u8; HASH_LEN] {
        &self.hash
    }

    /// Whether the channel ended: closed, or at a refusal.
    pub fn ended(&self) -> bool {
        self.keys.is_none()
    }

    /// Ends the channel, wiping both its keys and the channel hash (rule 275).
    pub fn end(&mut self) {
        self.keys = None;
        self.hash.zeroize();
    }

    /// Seals the next message this side sends (rule 275): at most 65519 bytes of plaintext.
    ///
    /// # Errors
    /// [`Code::TooLarge`] for a longer plaintext, [`Code::Expired`] once the counter reached 2^40, each ending the channel; [`Code::Internal`]
    /// for a channel that ended.
    pub fn seal(&mut self, plaintext: &[u8]) -> Result<Vec<u8>> {
        let (send, _) = self.keys.as_mut().ok_or(Code::Internal)?;
        let sealed = send.seal(plaintext);
        if sealed.is_err() {
            self.end();
        }
        sealed
    }

    /// Opens the next message from the other side, in order (rule 275).
    ///
    /// # Errors
    /// [`Code::Malformed`] for one shorter than 16 bytes, [`Code::TooLarge`] for one longer than 65535, [`Code::OpenFailed`] for one whose
    /// tag fails (repeated, dropped, reordered or changed), [`Code::Expired`] past 2^40 messages: each ends the channel. [`Code::Internal`]
    /// for a channel that ended.
    pub fn open(&mut self, message: &[u8]) -> Result<Zeroizing<Vec<u8>>> {
        let (_, receive) = self.keys.as_mut().ok_or(Code::Internal)?;
        let opened = receive.open(message);
        if opened.is_err() {
            self.end();
        }
        opened
    }
}

/// The initiator between its two handshake messages: the handshake's state, its static and ephemeral secrets, and the responder's key.
pub struct Initiator {
    state: Symmetric,
    static_secret: Secret<32>,
    ephemeral: Secret<32>,
}

impl core::fmt::Debug for Initiator {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.debug_struct("Initiator").finish_non_exhaustive()
    }
}

fn drawn(random: &mut dyn Random) -> Result<Secret<32>> {
    let mut secret = Secret::zeroed();
    random.fill(secret.expose_mut())?;
    Ok(secret)
}

/// Starts a channel as the initiator (rule 272): a static key and an ephemeral key made for this channel alone, the prologue of the account
/// and the ticket the client verified, and the responder's static key, the ticket's `key`. Gives message 1, 96 bytes.
///
/// # Errors
/// [`Code::InvalidKey`] for a responder key of small order; [`Code::Internal`] if `random` fails.
pub fn initiate(account: &[u8], ticket: &[u8], responder: &[u8; 32], random: &mut dyn Random) -> Result<(Initiator, Vec<u8>)> {
    let static_secret = drawn(random)?;
    let ephemeral = drawn(random)?;
    initiate_with(account, ticket, responder, static_secret, ephemeral)
}

fn initiate_with(account: &[u8], ticket: &[u8], responder: &[u8; 32], static_secret: Secret<32>, ephemeral: Secret<32>) -> Result<(Initiator, Vec<u8>)> {
    let mut state = Symmetric::new(&prologue(account, ticket)?)?;
    state.mix_hash(responder);
    let ephemeral_public = public_of(&ephemeral);
    let mut message = Vec::with_capacity(MESSAGE1_LEN);
    message.extend_from_slice(&ephemeral_public);
    state.mix_hash(&ephemeral_public);
    state.mix_key(&dh(&ephemeral, responder)?)?;
    message.extend_from_slice(&state.encrypt_and_hash(&public_of(&static_secret))?);
    state.mix_key(&dh(&static_secret, responder)?)?;
    message.extend_from_slice(&state.encrypt_and_hash(&[])?);
    Ok((Initiator { state, static_secret, ephemeral }, message))
}

impl Initiator {
    /// Reads message 2 and finishes the handshake (rule 272): the initiator's sending key, its receiving key and the channel hash. The
    /// ephemeral and static secrets and the handshake's state are wiped, whatever the outcome.
    ///
    /// # Errors
    /// [`Code::Malformed`] for a message of another length than 48 bytes; [`Code::InvalidKey`] for a responder ephemeral key of small order;
    /// [`Code::OpenFailed`] for one whose tag fails.
    pub fn finish(self, message: &[u8]) -> Result<Channel> {
        let Self { mut state, static_secret, ephemeral } = self;
        if message.len() != MESSAGE2_LEN {
            return Err(Code::Malformed);
        }
        let (ephemeral_public, payload) = message.split_at_checked(32).ok_or(Code::Malformed)?;
        let remote = public_from(ephemeral_public)?;
        state.mix_hash(&remote);
        state.mix_key(&dh(&ephemeral, &remote)?)?;
        state.mix_key(&dh(&static_secret, &remote)?)?;
        state.decrypt_and_hash(payload)?;
        let (send, receive, hash) = state.split()?;
        Ok(Channel::new(send, receive, hash))
    }
}

/// Answers message 1 as the responder (rule 272): the activation's channel key as the static key (from its recipient secret, as
/// [`crate::home::channel_secret`] derives it), the prologue of the account and the ticket, and a fresh ephemeral key. Gives the channel and
/// message 2, 48 bytes.
///
/// # Errors
/// [`Code::Malformed`] for a message of another length than 96 bytes; [`Code::InvalidKey`] for a Diffie-Hellman output of zeros;
/// [`Code::OpenFailed`] for a static key or payload that doesn't open; [`Code::Internal`] if `random` fails.
pub fn respond(activation_secret: &[u8], account: &[u8], ticket: &[u8], message: &[u8], random: &mut dyn Random) -> Result<(Channel, Vec<u8>)> {
    let static_secret = crate::home::channel_secret(activation_secret)?;
    let ephemeral = drawn(random)?;
    respond_with(&static_secret, account, ticket, message, &ephemeral)
}

fn respond_with(static_secret: &Secret<32>, account: &[u8], ticket: &[u8], message: &[u8], ephemeral: &Secret<32>) -> Result<(Channel, Vec<u8>)> {
    if message.len() != MESSAGE1_LEN {
        return Err(Code::Malformed);
    }
    let mut state = Symmetric::new(&prologue(account, ticket)?)?;
    state.mix_hash(&public_of(static_secret));
    let (remote_ephemeral, rest) = message.split_at_checked(32).ok_or(Code::Malformed)?;
    let (sealed_static, payload) = rest.split_at_checked(48).ok_or(Code::Malformed)?;
    let remote_ephemeral = public_from(remote_ephemeral)?;
    state.mix_hash(&remote_ephemeral);
    state.mix_key(&dh(static_secret, &remote_ephemeral)?)?;
    let remote_static = state.decrypt_and_hash(sealed_static)?;
    let remote_static = public_from(&remote_static)?;
    state.mix_key(&dh(static_secret, &remote_static)?)?;
    state.decrypt_and_hash(payload)?;
    let ephemeral_public = public_of(ephemeral);
    let mut reply = Vec::with_capacity(MESSAGE2_LEN);
    reply.extend_from_slice(&ephemeral_public);
    state.mix_hash(&ephemeral_public);
    state.mix_key(&dh(ephemeral, &remote_ephemeral)?)?;
    state.mix_key(&dh(ephemeral, &remote_static)?)?;
    reply.extend_from_slice(&state.encrypt_and_hash(&[])?);
    let (initiator_sends, responder_sends, hash) = state.split()?;
    Ok((Channel::new(responder_sends, initiator_sends, hash), reply))
}

/// What a whole handshake gives, from pinned secrets (operation `channel_handshake`): both messages, the channel hash and both sending keys.
/// Tests only (rule 17).
#[cfg(any(test, feature = "test-inputs"))]
#[derive(Debug)]
pub struct Handshake {
    /// Message 1, as the initiator wrote it.
    pub message1: Vec<u8>,
    /// Message 2, as the responder wrote it.
    pub message2: Vec<u8>,
    /// The channel hash, which both ends agree on.
    pub hash: [u8; HASH_LEN],
    /// The initiator's sending key.
    pub initiator_key: Secret<32>,
    /// The responder's sending key.
    pub responder_key: Secret<32>,
}

/// The secrets a pinned handshake runs with, which stand for rule 17's random values. Tests only.
#[cfg(any(test, feature = "test-inputs"))]
#[derive(Debug)]
pub struct Pinned<'a> {
    /// The activation's recipient secret, whose channel key is the responder's static key.
    pub responder_secret: &'a [u8],
    /// The initiator's static private key.
    pub initiator_static: &'a [u8],
    /// The initiator's ephemeral private key.
    pub initiator_ephemeral: &'a [u8],
    /// The responder's ephemeral private key.
    pub responder_ephemeral: &'a [u8],
}

/// Runs rule 272 from both sides with pinned secrets (operation `channel_handshake`); `tamper` gives a message each side reads in place of
/// the other's: message 1 (`1`) or message 2 (`2`). Both ends must agree on the hash and keys, or the handshake is refused. Tests only.
///
/// # Errors
/// Rule 272's codes from whichever side refuses first: `malformed`, `invalid_key`, `open_failed`.
#[cfg(any(test, feature = "test-inputs"))]
pub fn handshake_with(account: &[u8], ticket: &[u8], pinned: &Pinned<'_>, tamper: Option<(u8, &[u8])>) -> Result<Handshake> {
    let static_secret = crate::home::channel_secret(pinned.responder_secret)?;
    let responder = public_of(&static_secret);
    let (initiator, message1) =
        initiate_with(account, ticket, &responder, Secret::copy_from(pinned.initiator_static)?, Secret::copy_from(pinned.initiator_ephemeral)?)?;
    let read1 = match tamper {
        Some((1, replaced)) => replaced,
        _ => message1.as_slice(),
    };
    let (mut responder_end, message2) = respond_with(&static_secret, account, ticket, read1, &Secret::copy_from(pinned.responder_ephemeral)?)?;
    let read2 = match tamper {
        Some((2, replaced)) => replaced,
        _ => message2.as_slice(),
    };
    let mut initiator_end = initiator.finish(read2)?;
    if initiator_end.hash != responder_end.hash {
        return Err(Code::Internal);
    }
    let (Some((from_initiator, _)), Some((from_responder, _))) = (initiator_end.keys.take(), responder_end.keys.take()) else {
        return Err(Code::Internal);
    };
    Ok(Handshake { message1, message2, hash: initiator_end.hash, initiator_key: from_initiator.key, responder_key: from_responder.key })
}

/// Seals one transport message under a sending key at counter `n` (operation `channel_seal`): the message, and the key after it, rekeyed
/// when due. Tests only: it takes and gives raw keys.
///
/// # Errors
/// As [`Channel::seal`].
#[cfg(any(test, feature = "test-inputs"))]
pub fn seal_at(key: &[u8], n: u64, plaintext: &[u8]) -> Result<(Vec<u8>, Secret<32>)> {
    let mut direction = Direction { key: Secret::copy_from(key)?, n };
    let message = direction.seal(plaintext)?;
    Ok((message, direction.key))
}

/// Opens transport messages in order under a receiving key from counter `n` (operation `channel_open`), stopping at the first refusal: the
/// plaintexts, and the key after the last, rekeyed when due. Tests only.
///
/// # Errors
/// As [`Channel::open`], for the first message that fails.
#[cfg(any(test, feature = "test-inputs"))]
pub fn open_at(key: &[u8], n: u64, messages: &[&[u8]]) -> Result<(Vec<Zeroizing<Vec<u8>>>, Secret<32>)> {
    let mut direction = Direction { key: Secret::copy_from(key)?, n };
    let opened = messages.iter().map(|message| direction.open(message)).collect::<Result<Vec<_>>>()?;
    Ok((opened, direction.key))
}
