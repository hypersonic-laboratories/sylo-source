//! Pairing (crypto objects spec, rules 105 to 113): the `CPace` handshake a code's secret keys, the pairing key it gives, the two boxes sealed
//! under that key, and what each side checks of the other's message. A side's handshake gives one key, and each of its box keys one box.

use alloc::boxed::Box;
use alloc::string::String;
use alloc::vec::Vec;
use core::ops::Mul;

use chacha20poly1305::aead::{AeadInOut as _, KeyInit as _};
use chacha20poly1305::{ChaCha20Poly1305, Nonce, Tag as AeadTag};
use curve25519_dalek::ristretto::{CompressedRistretto, RistrettoPoint};
use curve25519_dalek::scalar::Scalar;
use sha2::{Digest as _, Sha512};
use zeroize::{Zeroize as _, Zeroizing};

use crate::cbor::{self, MAX_INT, Map, Value};
use crate::chain::{self, Chain, Verifier};
use crate::check::{array_of, bytes_of, int_of, optional_array_of, text_of};
use crate::dev::DevDevice;
use crate::error::{Code, Result};
use crate::es256;
use crate::hash::{self, HASH_LEN, KeyAlg, Tag, key_id};
use crate::kem::{KEM_X25519, Recipient};
use crate::keys::Ark;
use crate::make;
use crate::object::{self, Assertion, BundleHead, Change, Device, DeviceChange, Intent, IntentKind, KeyEntry, ObjectType, Role, WebEntry, entry_hash};
use crate::passkey;
use crate::platform::{PlatformDevice, PlatformKey};
use crate::random::Random;
use crate::root::Root;
use crate::secret::Secret;
use crate::web_device::WebDevice;

/// CPACE-RISTR255-SHA512's domain-separation identifier (draft-irtf-cfrg-cpace-21, section 8.3).
const DSI: &[u8] = b"CPaceRistretto255";
/// SHA-512's input block, which the generator string's zero padding fills (the draft's section 8.1).
const HASH_BLOCK: usize = 128;
/// The pairing code's alphabet (pairing code spec, rule 1), whose symbols a code's secret is drawn from.
pub const ALPHABET: &[u8; 31] = b"23456789ABCDEFGHJKMNPQRSTUVWXYZ";
/// A code's secret: 5 symbols (pairing code spec, rule 3).
pub const SECRET_LEN: usize = 5;
/// Two minutes of clock skew past a code's `exp`, after which no side finishes the handshake (rule 106).
pub const SKEW: u64 = 120_000;
/// The critical extension of a browser's offer that asks for a hands grant (rules 93 and 109): critical, so an approver of an older version
/// refuses the offer rather than sign a web grant for a key that asked for none of the person's data.
pub const HANDS_EXTENSION: &str = "!hands";
/// The non-critical extension of a hands offer that says its extension accepts a grant that lasts (rules 109 and 264): not critical, so an approver of
/// an older version ignores it and signs the week it always did, which the extension takes as well.
pub const LASTING_EXTENSION: &str = "lasting";
/// The non-critical extension of a hands offer that says its extension accepts a grant a full device's background key signed (rules 109 and 112, from
/// 1.35): not critical, so an approver of an older version ignores it. An approver signs with the background key only for an offer that carries it,
/// and shows "Update Sylo in Chrome" for one that does not, since an extension of an older version would refuse the grant after the person had approved.
pub const BACKGROUND_EXTENSION: &str = "background";

/// What joins (rule 105): a new device, or a browser.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    /// A new device, which will be a full device.
    Device,
    /// A browser, which gets a web intent.
    Browser,
}

impl Kind {
    /// The kind's name, as `CI` and the offer write it.
    pub const fn name(self) -> &'static str {
        match self {
            Self::Device => "device",
            Self::Browser => "browser",
        }
    }

    /// The kind named `name`.
    pub fn from_name(name: &str) -> Option<Self> {
        match name {
            "device" => Some(Self::Device),
            "browser" => Some(Self::Browser),
            _ => None,
        }
    }
}

/// Who made the pairing and shows its code (rule 105): the joiner or the approver.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Party {
    /// The new device or browser.
    Joiner,
    /// The full device approving it.
    Approver,
}

impl Party {
    /// The party's name, as `CI` writes the initiator.
    pub const fn name(self) -> &'static str {
        match self {
            Self::Joiner => "joiner",
            Self::Approver => "approver",
        }
    }

    /// The party named `name`.
    pub fn from_name(name: &str) -> Option<Self> {
        match name {
            "joiner" => Some(Self::Joiner),
            "approver" => Some(Self::Approver),
            _ => None,
        }
    }
}

/// Which side of the handshake a party is: the initiator's share is `Ya`, the responder's `Yb` (rule 106).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Side {
    /// The side that made the pairing and shows its code.
    Initiator,
    /// The side that types or scans it.
    Responder,
}

/// The two messages after the handshake, each sealed under a box key of its own (rule 107).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Step {
    /// The joiner's offer.
    Offer,
    /// The approver's transfer.
    Transfer,
}

impl Step {
    /// The step's name, as a box and its key name it.
    pub const fn name(self) -> &'static str {
        match self {
            Self::Offer => "offer",
            Self::Transfer => "transfer",
        }
    }

    /// The step named `name`.
    pub fn from_name(name: &str) -> Option<Self> {
        match name {
            "offer" => Some(Self::Offer),
            "transfer" => Some(Self::Transfer),
            _ => None,
        }
    }

    /// The limit on a box of this step (rule 49).
    pub const fn limit(self) -> usize {
        match self {
            Self::Offer => 8192,
            Self::Transfer => 2_105_344,
        }
    }
}

/// What both sides of a pairing must agree on, which `CI` and `sid` bind (rule 106): the environment, the kind, who made it, when its code
/// stops working, and the pairing id.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Terms {
    /// The environment's name (the backend API spec's).
    pub env: String,
    /// What joins.
    pub kind: Kind,
    /// Who made the pairing.
    pub initiator: Party,
    /// When its code stops working, as the initiator made it.
    pub exp: u64,
    /// The pairing id, 16 random bytes the initiator made.
    pub pairing: [u8; 16],
}

impl Terms {
    /// `CI`: `T("sylo/v1/pair", env, kind, initiator, exp)`.
    fn channel(&self) -> Result<Vec<u8>> {
        let exp = i64::try_from(self.exp).ok().filter(|exp| *exp <= MAX_INT).ok_or(Code::Internal)?;
        let items = [Value::text(&self.env), Value::text(self.kind.name()), Value::text(self.initiator.name()), Value::Int(exp)];
        hash::tagged(Tag::Pair, &items)
    }
}

/// A new code's secret (pairing code spec, rule 3): 5 symbols, each uniform over the alphabet, from bytes below 248 (a multiple of 31) taken
/// modulo 31, drawing again for the rest.
///
/// # Errors
/// [`Code::Internal`] if the generator fails, or gives 248 or more a thousand times running, which a working one never does.
pub fn new_secret(random: &mut dyn Random) -> Result<Zeroizing<String>> {
    let mut secret = Zeroizing::new(String::with_capacity(SECRET_LEN));
    for _ in 0..1000 {
        let mut drawn = Zeroizing::new([0u8; 1]);
        random.fill(drawn.as_mut_slice())?;
        let [byte] = *drawn;
        if byte < 248 {
            let symbol = byte.checked_rem(31).and_then(|value| ALPHABET.get(usize::from(value))).ok_or(Code::Internal)?;
            secret.push(char::from(*symbol));
        }
        if secret.len() == SECRET_LEN {
            return Ok(secret);
        }
    }
    Err(Code::Internal)
}

/// Whether `text` is a code's secret: 5 symbols of the alphabet.
pub fn is_secret(text: &str) -> bool {
    text.len() == SECRET_LEN && text.bytes().all(|byte| ALPHABET.contains(&byte))
}

/// `prepend_len` (the draft's appendix A.1): `data` after its length in LEB128.
fn prepend_len(out: &mut Vec<u8>, data: &[u8]) {
    let mut length = data.len();
    loop {
        let low = length & 0x7f;
        length = length.checked_shr(7).unwrap_or(0);
        let byte = u8::try_from(low).unwrap_or(0);
        out.push(if length == 0 { byte } else { byte | 0x80 });
        if length == 0 {
            break;
        }
    }
    out.extend_from_slice(data);
}

/// The generator (the draft's section 8.3): `generator_string` hashed with SHA-512 and mapped to ristretto255 (RFC 9496's element
/// derivation). It derives from the code's secret, so every step runs on secret data in the libraries' constant-time code, and what it
/// leaves behind is wiped.
fn generator(terms: &Terms, secret: &[u8]) -> Result<RistrettoPoint> {
    Ok(calculate_generator(secret, &terms.channel()?, &terms.pairing))
}

/// The draft's `calculate_generator(H, PRS, CI, sid)` for ristretto255 and SHA-512: `generator_string(DSI, PRS, CI, sid, 128)` hashed and
/// mapped to the group by RFC 9496's element derivation.
fn calculate_generator(prs: &[u8], ci: &[u8], sid: &[u8]) -> RistrettoPoint {
    let mut lengths = Vec::new();
    prepend_len(&mut lengths, prs);
    let mut dsi = Vec::new();
    prepend_len(&mut dsi, DSI);
    let pad = HASH_BLOCK.saturating_sub(1).saturating_sub(lengths.len()).saturating_sub(dsi.len());
    lengths.zeroize();
    let mut string = Zeroizing::new(Vec::new());
    prepend_len(&mut string, DSI);
    prepend_len(&mut string, prs);
    prepend_len(&mut string, &alloc::vec![0; pad]);
    prepend_len(&mut string, ci);
    prepend_len(&mut string, sid);
    let mut digest = Zeroizing::new([0u8; 64]);
    digest.copy_from_slice(&Sha512::digest(string.as_slice()));
    RistrettoPoint::from_uniform_bytes(&digest)
}

/// The draft's `scalar_mult_vfy(y, X)`: the encoding of `y` times the element `X` encodes, or of the identity, 32 zero bytes, for an `X`
/// that doesn't decode.
fn scalar_mult_vfy(scalar: &Scalar, encoded: &[u8; 32]) -> Zeroizing<[u8; 32]> {
    let Some(mut point) = CompressedRistretto(*encoded).decompress() else {
        return Zeroizing::new([0; 32]);
    };
    let mut product = Mul::mul(&point, scalar);
    point.zeroize();
    let k = Zeroizing::new(product.compress().to_bytes());
    product.zeroize();
    k
}

/// The draft's `ISK`, initiator and responder: SHA-512 of `lv_cat(DSI || "_ISK", sid, K)` and the transcript
/// `lv_cat(Ya, ADa) || lv_cat(Yb, ADb)`.
fn isk_of(sid: &[u8], k: &[u8], initiator: (&[u8], &[u8]), responder: (&[u8], &[u8])) -> Secret<64> {
    let mut input = Zeroizing::new(Vec::new());
    prepend_len(&mut input, b"CPaceRistretto255_ISK");
    prepend_len(&mut input, sid);
    prepend_len(&mut input, k);
    for (share, data) in [initiator, responder] {
        prepend_len(&mut input, share);
        prepend_len(&mut input, data);
    }
    let mut isk = Secret::<64>::zeroed();
    isk.expose_mut().copy_from_slice(&Sha512::digest(input.as_slice()));
    isk
}

/// The draft's recommended sampling for ristretto255: 32 bytes with the bits above the group's 252 cleared, read little-endian, which is
/// below the group order.
fn scalar_of(mut sampled: Zeroizing<[u8; 32]>) -> Scalar {
    if let Some(top) = sampled.last_mut() {
        *top &= 0x0f;
    }
    Scalar::from_bytes_mod_order(*sampled)
}

/// One side's handshake: its scalar and its share, for one pairing. [`Handshake::finish`] takes it, so a side takes one share, and its
/// scalar is wiped when it goes.
#[derive(Debug)]
pub struct Handshake {
    terms: Terms,
    side: Side,
    scalar: Scalar,
    share: [u8; 32],
}

impl Drop for Handshake {
    fn drop(&mut self) {
        self.scalar.zeroize();
    }
}

impl Handshake {
    /// A side's handshake for `terms` keyed by the code's `secret`, its scalar drawn from the platform's generator (rule 17).
    ///
    /// # Errors
    /// [`Code::Internal`] if the generator fails, or for an `exp` past 2^53 - 1.
    pub fn start(terms: Terms, secret: &[u8], side: Side, random: &mut dyn Random) -> Result<Self> {
        let mut sampled = Zeroizing::new([0u8; 32]);
        random.fill(sampled.as_mut_slice())?;
        Self::sampled(terms, secret, side, sampled)
    }

    /// A side's handshake with the 32 bytes its sampling took given, as the vectors and the draft's own test vectors give them.
    ///
    /// # Errors
    /// [`Code::Internal`] for `sampled` other than 32 bytes, or an `exp` past 2^53 - 1.
    #[cfg(feature = "test-inputs")]
    pub fn with_sampled(terms: Terms, secret: &[u8], side: Side, sampled: &[u8]) -> Result<Self> {
        let mut bytes = Zeroizing::new([0u8; 32]);
        bytes.copy_from_slice(<&[u8; 32]>::try_from(sampled).map_err(|_| Code::Internal)?);
        Self::sampled(terms, secret, side, bytes)
    }

    fn sampled(terms: Terms, secret: &[u8], side: Side, sampled: Zeroizing<[u8; 32]>) -> Result<Self> {
        let mut base = generator(&terms, secret)?;
        let scalar = scalar_of(sampled);
        let share = Mul::mul(&scalar, &base).compress().to_bytes();
        base.zeroize();
        Ok(Self { terms, side, scalar, share })
    }

    /// The encoding of the generator `terms` and `secret` give, as the vectors' `pair_share` shows it.
    ///
    /// # Errors
    /// As [`Handshake::start`].
    #[cfg(feature = "test-inputs")]
    pub fn generator(terms: &Terms, secret: &[u8]) -> Result<[u8; 32]> {
        Ok(generator(terms, secret)?.compress().to_bytes())
    }

    /// This side's share: its scalar times the generator, encoded.
    pub fn share(&self) -> [u8; 32] {
        self.share
    }

    /// The pairing's terms.
    pub fn terms(&self) -> &Terms {
        &self.terms
    }

    /// The `ISK` with the other side's share `peer` at the clock `now` (rule 106), refusing with the first code that applies: `now` at or after
    /// `exp` plus two minutes, `expired`; `peer` not 32 bytes, not a share that decodes, or giving the identity, `invalid_share`.
    fn isk(&self, peer: &[u8], now: u64) -> Result<Secret<64>> {
        if now >= self.terms.exp.saturating_add(SKEW) {
            return Err(Code::Expired);
        }
        let peer: [u8; 32] = peer.try_into().map_err(|_| Code::InvalidShare)?;
        let k = scalar_mult_vfy(&self.scalar, &peer);
        if *k == [0u8; 32] {
            return Err(Code::InvalidShare);
        }
        // The transcript puts the initiator's share first, with ADa and ADb empty (rule 106).
        let (ya, yb) = match self.side {
            Side::Initiator => (self.share, peer),
            Side::Responder => (peer, self.share),
        };
        Ok(isk_of(&self.terms.pairing, k.as_slice(), (&ya, &[]), (&yb, &[])))
    }

    /// The `ISK` and the pairing key, for the vectors' `pair_key`, which shows both.
    ///
    /// # Errors
    /// As [`Handshake::finish`].
    #[cfg(feature = "test-inputs")]
    pub fn finish_showing_isk(self, peer: &[u8], now: u64) -> Result<(Secret<64>, PairingKey)> {
        let isk = self.isk(peer, now)?;
        let key = PairingKey::from_isk(&isk, self.terms.pairing)?;
        Ok((isk, key))
    }

    /// Finishes the handshake with the other side's share: the pairing key (rule 107). The handshake is used up, refused or not, and nothing
    /// of it is kept but the key.
    ///
    /// # Errors
    /// [`Code::Expired`] and [`Code::InvalidShare`] as rule 106 says.
    pub fn finish(self, peer: &[u8], now: u64) -> Result<PairingKey> {
        PairingKey::from_isk(&self.isk(peer, now)?, self.terms.pairing)
    }
}

/// A pairing's key (rule 107) and which of its two box keys it has given: each seals or opens one box, once.
#[derive(Debug)]
pub struct PairingKey {
    key: Secret<32>,
    pairing: [u8; 16],
    offer: bool,
    transfer: bool,
}

impl PairingKey {
    /// `H(T("sylo/v1/pair-key", ISK))`.
    fn from_isk(isk: &Secret<64>, pairing: [u8; 16]) -> Result<Self> {
        let input = Zeroizing::new(hash::tagged(Tag::PairKey, &[Value::bytes(isk.expose())])?);
        let mut key = Secret::<32>::zeroed();
        key.expose_mut().copy_from_slice(&hash::sha256(&input));
        Ok(Self { key, pairing, offer: false, transfer: false })
    }

    /// A pairing key given as bytes, as the vectors give one.
    ///
    /// # Errors
    /// [`Code::Internal`] for a key other than 32 bytes.
    #[cfg(feature = "test-inputs")]
    pub fn from_bytes(key: &[u8], pairing: [u8; 16]) -> Result<Self> {
        Ok(Self { key: Secret::copy_from(key)?, pairing, offer: false, transfer: false })
    }

    /// The key's bytes, as the vectors show them.
    #[cfg(feature = "test-inputs")]
    pub fn expose(&self) -> &[u8] {
        self.key.expose()
    }

    /// The pairing id.
    pub fn pairing(&self) -> &[u8; 16] {
        &self.pairing
    }

    /// The box key of `step`, `HKDF(pairing key, T("sylo/v1/pair-box", step, sid))`, given once.
    ///
    /// # Errors
    /// [`Code::Internal`] for a step whose key was given already: each box key seals or opens one box (rule 113).
    fn box_key(&mut self, step: Step) -> Result<Secret<32>> {
        let used = match step {
            Step::Offer => &mut self.offer,
            Step::Transfer => &mut self.transfer,
        };
        if *used {
            return Err(Code::Internal);
        }
        *used = true;
        hash::hkdf(self.key.expose(), &hash::tagged(Tag::PairBox, &[Value::text(step.name()), Value::bytes(&self.pairing)])?)
    }

    /// Seals `message` for `step` (rule 108): the box, with ChaCha20-Poly1305 under the step's key and a nonce of 12 zero bytes, which never
    /// repeats under a key as each seals one message.
    ///
    /// # Errors
    /// [`Code::Internal`] for a step already used; else the code rule 48 refuses the box with, for a message past the step's limit.
    pub fn seal(&mut self, step: Step, message: &[u8]) -> Result<Vec<u8>> {
        let key = self.box_key(step)?;
        let cipher = ChaCha20Poly1305::new_from_slice(key.expose()).map_err(|_| Code::Internal)?;
        let mut sealed = Zeroizing::new(message.to_vec());
        let tag = cipher.encrypt_inout_detached(&Nonce::default(), &[], sealed.as_mut_slice().into()).map_err(|_| Code::Internal)?;
        let mut bytes = sealed.to_vec();
        bytes.extend_from_slice(&tag);
        let members = Map::new()
            .with("v", Value::Int(1))?
            .with("type", Value::text(ObjectType::PairBox.name()))?
            .with("pairing", Value::bytes(&self.pairing))?
            .with("step", Value::text(step.name()))?
            .with("sealed", Value::bytes(&bytes))?;
        let encoded = cbor::encode(&Value::Map(members))?;
        if encoded.len() > step.limit() {
            return Err(Code::TooLarge);
        }
        object::decode(ObjectType::PairBox, &encoded)?;
        Ok(encoded)
    }

    /// Opens a box for `step` (rule 108), refusing with the first code that applies: the box past the step's limit, then as rule 48 says;
    /// another pairing's box, or the other step's, `wrong_pairing`; `sealed` that doesn't open, `wrong_code` for an offer and `open_failed`
    /// for a transfer. The step's key is used up once the box is this pairing's and step's, whether it opens or not.
    ///
    /// # Errors
    /// As above; [`Code::Internal`] for a step already used.
    pub fn open(&mut self, step: Step, sealed_box: &[u8]) -> Result<Zeroizing<Vec<u8>>> {
        if sealed_box.len() > step.limit() {
            return Err(Code::TooLarge);
        }
        let decoded = object::decode(ObjectType::PairBox, sealed_box)?;
        let map = &decoded.map;
        if bytes_of(map, "pairing")? != self.pairing.as_slice() || map.get("step").and_then(Value::as_text) != Some(step.name()) {
            return Err(Code::WrongPairing);
        }
        let key = self.box_key(step)?;
        let refusal = match step {
            Step::Offer => Code::WrongCode,
            Step::Transfer => Code::OpenFailed,
        };
        let sealed = bytes_of(map, "sealed")?;
        let at = sealed.len().checked_sub(16).ok_or(refusal)?;
        let (ciphertext, tag) = sealed.split_at(at);
        let tag = AeadTag::try_from(tag).map_err(|_| refusal)?;
        let mut plaintext = Zeroizing::new(ciphertext.to_vec());
        let cipher = ChaCha20Poly1305::new_from_slice(key.expose()).map_err(|_| Code::Internal)?;
        cipher.decrypt_inout_detached(&Nonce::default(), &[], plaintext.as_mut_slice().into(), &tag).map_err(|_| refusal)?;
        Ok(plaintext)
    }
}

/// What an offer says (rule 109).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Offer {
    /// The pairing's kind.
    pub kind: Kind,
    /// What the joiner says it is.
    pub label: String,
    /// A device's entry, as decoded.
    pub device: Option<Device>,
    /// A browser's session key.
    pub browser: Option<[u8; es256::PUBLIC_LEN]>,
    /// A browser's only: it asks for a hands grant (rule 200), which opens nothing, in place of a web grant. Carried in the offer's `ext`.
    pub hands: bool,
    /// A hands offer's only: the extension accepts a grant that lasts (rule 264), which the approver signs only when this is set. Carried in the offer's `ext`.
    pub lasting: bool,
    /// A hands offer's only: the extension accepts a grant a full device's background key signed (rule 112), which the approver signs only when this is
    /// set. Carried in the offer's `ext`.
    pub background: bool,
    /// A web entry's only: its passkey-signed `web-join` (rule 254), as the offer carried it. [`open_offer`] checks it.
    pub join: Option<Vec<u8>>,
    /// A web entry's only, once [`open_offer`] has checked its `join`: what the person is asked to approve. A decoded offer carries none.
    pub web: Option<WebOffer>,
    /// From change `server`, the joiner's server, which its core writes as `!server` when its instance has one (rules 109 and 367).
    pub server: Option<[u8; HASH_LEN]>,
}

/// What a checked `web-join` asks for (rules 254 and 259): the scopes the web device would hold, whether its passkey may be synced to the person's other
/// computers and whether it was when it signed, and when its entry ends.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WebOffer {
    /// The scopes the join names (rule 253), in scope order.
    pub scopes: Vec<String>,
    /// BE: the passkey may be synced (rule 249).
    pub be: bool,
    /// BS: the passkey was synced when it signed.
    pub bs: bool,
    /// When the entry ends (rule 251).
    pub until: u64,
}

impl Offer {
    /// The grant a browser's pairing carries: a hands intent when the offer asked for one, else a web intent (rule 111).
    const fn grant_kind(&self) -> IntentKind {
        if self.hands { IntentKind::Hands } else { IntentKind::Web }
    }

    /// An offer's message decoded as rule 48 says, as a `pair-offer`.
    ///
    /// # Errors
    /// The codes of rule 48.
    pub fn decode(message: &[u8]) -> Result<Self> {
        let decoded = object::decode(ObjectType::PairOffer, message)?;
        let map = &decoded.map;
        let kind = map.get("kind").and_then(Value::as_text).and_then(Kind::from_name).ok_or(Code::Internal)?;
        let device = match map.get("device") {
            Some(entry) => Some(Device::from_value(entry)?),
            None => None,
        };
        let ext = map.get("ext").and_then(Value::as_map);
        let hands = ext.and_then(|ext| ext.get(HANDS_EXTENSION)).and_then(Value::as_bool) == Some(true);
        let lasting = ext.and_then(|ext| ext.get(LASTING_EXTENSION)).and_then(Value::as_bool) == Some(true);
        let background = ext.and_then(|ext| ext.get(BACKGROUND_EXTENSION)).and_then(Value::as_bool) == Some(true);
        let join = map.get("join").and_then(Value::as_bytes).map(<[u8]>::to_vec);
        let server = crate::server::server_of(map);
        Ok(Self {
            kind,
            label: text_of(map, "label")?,
            device,
            browser: optional_array_of(map, "browser")?,
            hands,
            lasting,
            background,
            join,
            web: None,
            server,
        })
    }

    /// An offer's message (rule 109), decoded again before it is given out.
    ///
    /// # Errors
    /// The codes of rule 48 for the offer the members make.
    pub fn encode(&self) -> Result<Vec<u8>> {
        let mut map = Map::new()
            .with("v", Value::Int(1))?
            .with("type", Value::text(ObjectType::PairOffer.name()))?
            .with("kind", Value::text(self.kind.name()))?
            .with("label", Value::text(&self.label))?;
        match (&self.device, &self.browser) {
            (Some(device), None) => map.insert("device", device.to_value()?)?,
            (None, Some(browser)) => map.insert("browser", Value::bytes(browser))?,
            _ => return Err(Code::Internal),
        }
        if let Some(join) = &self.join {
            map.insert("join", Value::bytes(join))?;
        }
        let mut ext = Map::new();
        if self.hands {
            ext.insert(HANDS_EXTENSION, Value::Bool(true))?;
            if self.lasting {
                ext.insert(LASTING_EXTENSION, Value::Bool(true))?;
            }
            if self.background {
                ext.insert(BACKGROUND_EXTENSION, Value::Bool(true))?;
            }
        }
        if let Some(server) = &self.server {
            ext.insert(crate::server::SERVER_EXTENSION, Value::bytes(server))?;
        }
        if !ext.is_empty() {
            map.insert("ext", Value::Map(ext))?;
        }
        let encoded = cbor::encode(&Value::Map(map)).map_err(|_| Code::InvalidObject)?;
        // What a decoded offer says is its members': what `open_offer` checked of a `join` is not among them.
        if Self::decode(&encoded)? != (Self { web: None, ..self.clone() }) {
            return Err(Code::Internal);
        }
        Ok(encoded)
    }
}

/// Rule 110's checks of an offered device against the approver's chain: its known keys valid; no dev entry on a production verifier; no id
/// or known key that a head of the chain lists.
fn check_offered_device(chain: &Chain, device: &Device) -> Result<()> {
    let known: Vec<&KeyEntry> = device.keys.iter().filter(|key| key.known_role().is_some()).collect();
    if !known.iter().all(|key| es256::public_valid(&key.pk)) {
        return Err(Code::InvalidKey);
    }
    if chain.verifier() == Verifier::Production && device.dev {
        return Err(Code::DevDevice);
    }
    let kids = known.iter().map(|key| key.kid()).collect::<Result<Vec<_>>>()?;
    if chain.ever_listed_device(&device.id) || kids.iter().any(|kid| chain.ever_known_key(kid).is_some()) {
        return Err(Code::WrongDevice);
    }
    Ok(())
}

/// Opens the joiner's offer (operation `open_offer`, rule 110), refusing with the first code that applies: the box, as rule 108 says for the
/// offer; the offer decoded as rule 48 says, of the pairing's kind (`invalid_object`); from change `server`, a `!server` other than the chain's
/// server, or one where it names none, or none where it names one (`wrong_server`); for a device, a known key that isn't valid
/// (`invalid_key`), a dev entry on a production verifier (`dev_device`), an id or key a head of the chain lists (`wrong_device`); for a
/// browser, a session key that isn't valid (`invalid_key`).
///
/// # Errors
/// As above.
pub fn open_offer(chain: &Chain, key: &mut PairingKey, kind: Kind, sealed_box: &[u8]) -> Result<Offer> {
    let message = key.open(Step::Offer, sealed_box)?;
    let mut offer = Offer::decode(&message)?;
    if offer.kind != kind {
        return Err(Code::InvalidObject);
    }
    // Between steps 2 and 3, before anything of the offer is shown: a joiner of another server, of one where the approver's account has none,
    // or of none where it has one (rules 110 and 367).
    if offer.server.as_ref() != chain.server() {
        return Err(Code::WrongServer);
    }
    match (&offer.device, &offer.browser) {
        (Some(device), _) => {
            check_offered_device(chain, device)?;
            if let Some(entry) = &device.web {
                offer.web = Some(check_web_join(chain, key.pairing(), device, entry, offer.join.as_deref())?);
            }
        }
        (_, Some(browser)) if !es256::public_valid(browser) => return Err(Code::InvalidKey),
        _ => {}
    }
    Ok(offer)
}

/// The rest of rule 110's step 3 for a web entry, in its order: the offer carries a `join` (`invalid_object`); the `join` decoded as rule 48 says, as a
/// passkey-signed `web-join`; its `pairing` this pairing's (`wrong_pairing`); its `entry` the hash of the offered entry (`wrong_device`); its `by` the id of
/// the entry's `passkey` key (`unknown_key`); its signature, as rule 249 says, against the approver's chain's environment (`bad_signature`,
/// `wrong_origin`, `not_verified`); and the chain's last head lists fewer web entries than rule 246 allows (`invalid_object`).
fn check_web_join(chain: &Chain, pairing: &[u8; 16], device: &Device, entry: &WebEntry, join: Option<&[u8]>) -> Result<WebOffer> {
    let join = join.ok_or(Code::InvalidObject)?;
    let decoded = object::decode(ObjectType::WebJoin, join)?;
    if bytes_of(&decoded.map, "pairing")? != pairing {
        return Err(Code::WrongPairing);
    }
    if bytes_of(&decoded.map, "entry")? != entry_hash(&device.to_value()?)? {
        return Err(Code::WrongDevice);
    }
    let passkey_key = device.keys.iter().find(|key| key.known_role() == Some(Role::Passkey)).ok_or(Code::InvalidObject)?;
    if bytes_of(&decoded.map, "by")? != passkey_key.kid()? {
        return Err(Code::UnknownKey);
    }
    let (Some(assertion), Some(sig)) = (&decoded.assertion, &decoded.sig) else {
        return Err(Code::BadSignature);
    };
    let flags = passkey::verify(&passkey_key.pk, &decoded.body, sig, assertion, chain.environment().ok_or(Code::WrongOrigin)?)?;
    if chain.last().devices.iter().filter(|listed| listed.web.is_some()).count() >= object::MAX_WEB_ENTRIES {
        return Err(Code::InvalidObject);
    }
    let scopes = decoded.map.get("scopes").and_then(Value::as_array).ok_or(Code::InvalidObject)?;
    let scopes = scopes.iter().map(|scope| scope.as_text().map(String::from).ok_or(Code::InvalidObject)).collect::<Result<Vec<_>>>()?;
    Ok(WebOffer { scopes, be: flags.be, bs: flags.bs, until: entry.until })
}

/// What a joiner learns from its transfer (rule 112).
#[derive(Debug)]
pub enum Transferred {
    /// A device: the account's chain ending at the head that lists it, its new pin, that head's bytes, and the ARK.
    Device {
        /// The chain, the transfer's head its last.
        chain: Box<Chain>,
        /// The transfer's head, as the box carried it: what the joiner posts (the backend API spec's pairings).
        head: Vec<u8>,
        /// The ARK.
        ark: Ark,
    },
    /// A web entry: the account's chain ending at the head that lists it, that head's bytes, and the scope secrets the approver gave it, exactly those
    /// the join asked for (rule 112). [`Pairing::open_transfer`] makes its [`WebDevice`] of them, as only it holds the entry's recipient secret.
    Web {
        /// The chain, the transfer's head its last.
        chain: Box<Chain>,
        /// The transfer's head, as the box carried it: what the joiner posts.
        head: Vec<u8>,
        /// The scope, epoch and secret of each item the transfer carried, in scope order.
        scopes: Vec<(String, u32, Secret<32>)>,
    },
    /// A browser: the account, and its grant, which it checks no further.
    Browser {
        /// The account id.
        account: [u8; HASH_LEN],
        /// The web or hands intent's bytes.
        grant: Vec<u8>,
        /// Its id.
        id: [u8; HASH_LEN],
        /// When it ends.
        exp: u64,
        /// Whether the grant is a web intent or a hands intent.
        kind: IntentKind,
        /// A hands grant's only: the account's signed head the approver held, which the extension pins (rule 203).
        head: Option<Vec<u8>>,
        /// A hands grant's label for the computer, if it carries one.
        label: Option<String>,
    },
}

/// Opens the approver's transfer (operation `open_transfer`, rule 112), with the offer this joiner sent, refusing with the first code that
/// applies: the box, as rule 108 says for the transfer; the transfer decoded as rule 48 says, of the offer's kind (`invalid_object`);
/// another account than `expect` (`wrong_account`); for a device, `heads` checked as `verify_bundle` checks a chain with no pin, the
/// chain's account not the transfer's (`wrong_account`), the transfer's head checked after them (rule 65's codes), its statement missing or
/// adding another entry than the one offered (`wrong_device`), and an ARK whose identity isn't the chain's (`key_mismatch`); for a browser,
/// the grant decoded as an intent, not a web intent (`invalid_object`), of another account (`wrong_account`) or naming another session key
/// (`wrong_device`).
///
/// # Errors
/// As above; [`Code::Internal`] for a device's transfer opened without `heads`.
pub fn open_transfer<H: AsRef<[u8]>>(
    key: &mut PairingKey,
    sealed_box: &[u8],
    offer: &Offer,
    verifier: Verifier,
    heads: Option<&[H]>,
    expect: Option<&[u8; HASH_LEN]>,
) -> Result<Transferred> {
    let message = key.open(Step::Transfer, sealed_box)?;
    let mut decoded = object::decode(ObjectType::PairTransfer, &message)?;
    let result = transferred(&decoded.map, offer, verifier, heads, expect);
    decoded.map.zeroize();
    result
}

fn transferred<H: AsRef<[u8]>>(map: &Map, offer: &Offer, verifier: Verifier, heads: Option<&[H]>, expect: Option<&[u8; HASH_LEN]>) -> Result<Transferred> {
    if map.get("kind").and_then(Value::as_text) != Some(offer.kind.name()) {
        return Err(Code::InvalidObject);
    }
    let account: [u8; HASH_LEN] = array_of(map, "account")?;
    if expect.is_some_and(|expect| *expect != account) {
        return Err(Code::WrongAccount);
    }
    if let Some(browser) = &offer.browser {
        let grant = bytes_of(map, "grant")?;
        let decoded = object::decode(ObjectType::Intent, grant)?;
        let body = Intent::from_decoded(&decoded)?;
        if body.kind != offer.grant_kind() {
            return Err(Code::InvalidObject);
        }
        // A grant that lasts is one the extension said it accepts (rule 264): an approver that signed one for an offer that did not say so is refused.
        if offer.hands && !offer.lasting && i64::try_from(body.exp.saturating_sub(body.nbf)).unwrap_or(i64::MAX) > object::HANDS_LIFETIME {
            return Err(Code::InvalidObject);
        }
        if body.account != account {
            return Err(Code::WrongAccount);
        }
        if body.browser.as_ref() != Some(browser) {
            return Err(Code::WrongDevice);
        }
        // A hands grant always carries the head; from version 1.33 a web grant does too, and one of an older approver doesn't (rule 285).
        let head = match (offer.hands, map.get("head")) {
            (_, Some(_)) => {
                let head = bytes_of(map, "head")?;
                check_grant_head(head, &account, &body, &decoded, offer)?;
                Some(head.to_vec())
            }
            (false, None) => None,
            (true, None) => return Err(Code::InvalidObject),
        };
        return Ok(Transferred::Browser { account, grant: grant.to_vec(), id: decoded.id()?, exp: body.exp, kind: body.kind, head, label: body.label });
    }
    let entry = offer.device.as_ref().ok_or(Code::Internal)?;
    // The joiner's own server, which its offer named: a transfer of an account of any other server is refused here (rules 112 and 367).
    let mut chain = Chain::verify_for(heads.ok_or(Code::Internal)?, verifier, offer.server.as_ref(), None)?;
    if *chain.account() != account {
        return Err(Code::WrongAccount);
    }
    let head = bytes_of(map, "head")?;
    chain.extend(head)?;
    let statement = chain.last().change.clone().ok_or(Code::WrongDevice)?;
    let change = DeviceChange::from_decoded(&object::decode(ObjectType::DeviceChange, &statement)?)?;
    if change.change != Change::Add(entry_hash(&entry.to_value()?)?) {
        return Err(Code::WrongDevice);
    }
    if entry.web.is_some() {
        return web_transferred(map, offer, chain, head);
    }
    // Only a web entry's transfer carries `scopes` (rule 111).
    if map.contains("scopes") {
        return Err(Code::InvalidObject);
    }
    let ark = Ark::from_secret(Secret::copy_from(bytes_of(map, "ark")?)?);
    if ark.identity()?.public()? != *chain.identity() {
        return Err(Code::KeyMismatch);
    }
    Ok(Transferred::Device { chain: Box::new(chain), head: head.to_vec(), ark })
}

/// The scopes a web offer's `join` names, as the joiner (or a vector) sent them: the join's own members, checked as rule 48 says and not its
/// signature, which only the approver checks.
fn join_scopes(offer: &Offer) -> Result<Vec<String>> {
    let decoded = object::decode(ObjectType::WebJoin, offer.join.as_deref().ok_or(Code::Internal)?)?;
    let scopes = decoded.map.get("scopes").and_then(Value::as_array).ok_or(Code::InvalidObject)?;
    scopes.iter().map(|scope| scope.as_text().map(String::from).ok_or(Code::InvalidObject)).collect()
}

/// Rule 112 step 4.4 for a web entry, after the chain, the head and the statement are checked, refusing with the first code that applies: a transfer that
/// carries the ARK or no `scopes` (`invalid_object`); an item whose scope the join did not name, or whose epoch the head does not list for it
/// (`scope_not_granted`); an epoch the head lists for a scope the join named that the transfer leaves out (`invalid_object`); a secret whose recipient is
/// not the one the head lists for its epoch (`key_mismatch`).
fn web_transferred(map: &Map, offer: &Offer, chain: Chain, head: &[u8]) -> Result<Transferred> {
    if map.contains("ark") || !map.contains("scopes") {
        return Err(Code::InvalidObject);
    }
    let asked = join_scopes(offer)?;
    let items = map.get("scopes").and_then(Value::as_array).ok_or(Code::Internal)?;
    let mut carried: Vec<(String, u32, &[u8])> = Vec::with_capacity(items.len());
    for item in items {
        let item = item.as_map().ok_or(Code::InvalidObject)?;
        let epoch = u32::try_from(int_of(item, "epoch")?).map_err(|_| Code::InvalidObject)?;
        carried.push((text_of(item, "scope")?, epoch, bytes_of(item, "secret")?));
    }
    if carried.iter().any(|(scope, _, _)| !asked.contains(scope)) {
        return Err(Code::ScopeNotGranted);
    }
    let listed = &chain.last().scopes;
    if carried.iter().any(|(scope, epoch, _)| !listed.iter().any(|entry| entry.scope == *scope && entry.epoch == *epoch)) {
        return Err(Code::ScopeNotGranted);
    }
    if listed.iter().any(|entry| asked.contains(&entry.scope) && !carried.iter().any(|(scope, epoch, _)| *scope == entry.scope && *epoch == entry.epoch)) {
        return Err(Code::InvalidObject);
    }
    let mut scopes = Vec::with_capacity(carried.len());
    for (scope, epoch, secret) in carried {
        let entry = listed.iter().find(|entry| entry.scope == scope && entry.epoch == epoch).ok_or(Code::Internal)?;
        if *Recipient::derive(KEM_X25519.into(), secret)?.kid() != key_id(KeyAlg::Kem(entry.kem), &entry.pk)? {
            return Err(Code::KeyMismatch);
        }
        scopes.push((scope, epoch, Secret::copy_from(secret)?));
    }
    Ok(Transferred::Web { chain: Box::new(chain), head: head.to_vec(), scopes })
}

/// A device's transfer (rule 111): the account, the head listing it and the ARK, encoded and decoded again, its bytes wiped when dropped.
///
/// # Errors
/// The codes of rule 48 for the transfer.
pub fn device_transfer(account: &[u8; HASH_LEN], head: &[u8], ark: &[u8]) -> Result<Zeroizing<Vec<u8>>> {
    let mut map = Map::new()
        .with("v", Value::Int(1))?
        .with("type", Value::text(ObjectType::PairTransfer.name()))?
        .with("kind", Value::text(Kind::Device.name()))?
        .with("account", Value::bytes(account))?
        .with("head", Value::bytes(head))?
        .with("ark", Value::bytes(ark))?;
    let encoded = Zeroizing::new(cbor::encode(&Value::Map(map.clone())).map_err(|_| Code::InvalidObject)?);
    map.zeroize();
    object::decode(ObjectType::PairTransfer, &encoded)?;
    Ok(encoded)
}

/// A web entry's transfer (rule 111): the account, the head listing it and the scope secrets, encoded and decoded again, its bytes wiped when dropped.
///
/// # Errors
/// The codes of rule 48 for the transfer.
pub fn web_transfer(account: &[u8; HASH_LEN], head: &[u8], scopes: &[(String, u32, Secret<32>)]) -> Result<Zeroizing<Vec<u8>>> {
    let items = scopes
        .iter()
        .map(|(scope, epoch, secret)| {
            Ok(Value::Map(
                Map::new().with("scope", Value::text(scope))?.with("epoch", Value::Int(i64::from(*epoch)))?.with("secret", Value::bytes(secret.expose()))?,
            ))
        })
        .collect::<Result<Vec<_>>>()?;
    let mut map = Map::new()
        .with("v", Value::Int(1))?
        .with("type", Value::text(ObjectType::PairTransfer.name()))?
        .with("kind", Value::text(Kind::Device.name()))?
        .with("account", Value::bytes(account))?
        .with("head", Value::bytes(head))?
        .with("scopes", Value::Array(items))?;
    let encoded = Zeroizing::new(cbor::encode(&Value::Map(map.clone())).map_err(|_| Code::InvalidObject)?);
    map.zeroize();
    object::decode(ObjectType::PairTransfer, &encoded)?;
    Ok(encoded)
}

/// Whether a key of this role may sign a browser grant (rules 112 and 285): an exhaustive allowlist, so a role added later must be decided here and is never
/// admitted by default. A web entry's keys never sign one, whatever their role, and a background key's counts for a hands offer only when it said so.
pub(crate) const fn role_may_sign_grant(role: Role) -> bool {
    match role {
        Role::Background | Role::Biometric | Role::Passcode => true,
        Role::Passkey => false,
    }
}

/// What a joiner checks of a browser grant's head (rules 203 and 285), in order: its account (`wrong_account`); its id the grant's `bundle`
/// (`unknown_bundle_head`); the grant's `by` a known key the head lists (`unknown_key`) of a full device's, not a web entry's, with a role the offer accepts
/// (`wrong_key_role`: a background key's, from 1.35, for a web offer, and for a hands offer only when it said so); and the grant's signature under it
/// (`bad_signature`). It can't check the head's own signature: that is the identity key's, which a later head doesn't carry.
fn check_grant_head(head: &[u8], account: &[u8; HASH_LEN], grant: &Intent, signed: &object::Decoded, offer: &Offer) -> Result<()> {
    let decoded = object::decode(ObjectType::Bundle, head)?;
    let body = BundleHead::from_decoded(&decoded)?;
    let id = decoded.id()?;
    // From change `server`, the head of the joiner's own server, after it decoded and before its account (rules 112 and 367).
    if body.server != offer.server {
        return Err(Code::WrongServer);
    }
    if body.account.unwrap_or(id) != *account {
        return Err(Code::WrongAccount);
    }
    if grant.bundle != id {
        return Err(Code::UnknownBundleHead);
    }
    let keys = chain::known_keys(&body.devices)?;
    let key = keys.iter().find(|key| key.kid == grant.by).ok_or(Code::UnknownKey)?;
    // Neither key of a web entry signs a web or hands intent (rules 32 and 250); a key of a full device does, a hands grant's background key only when the
    // offer said it accepts one (a web grant is signed with it from 1.35, and the web offer carries no such word).
    if key.is_web() || !role_may_sign_grant(key.role) || (key.role == Role::Background && offer.hands && !offer.background) {
        return Err(Code::WrongKeyRole);
    }
    if !es256::verify(&key.pk, &hash::signed_input(&signed.body)?, signed.signature()?) {
        return Err(Code::BadSignature);
    }
    Ok(())
}

/// The account a bundle head belongs to and the head's id (rule 56): the genesis names its own id, every later head its `account`.
fn head_account(head: &[u8]) -> Result<([u8; HASH_LEN], [u8; HASH_LEN])> {
    let decoded = object::decode(ObjectType::Bundle, head)?;
    let id = decoded.id()?;
    let account = if decoded.map.contains("account") { array_of(&decoded.map, "account")? } else { id };
    Ok((account, id))
}

/// A browser's transfer (rule 111): the account and its grant, and for a hands grant the account's signed head.
///
/// # Errors
/// The codes of rule 48 for the transfer.
pub fn browser_transfer(account: &[u8; HASH_LEN], grant: &[u8], head: Option<&[u8]>) -> Result<Vec<u8>> {
    let mut map = Map::new()
        .with("v", Value::Int(1))?
        .with("type", Value::text(ObjectType::PairTransfer.name()))?
        .with("kind", Value::text(Kind::Browser.name()))?
        .with("account", Value::bytes(account))?
        .with("grant", Value::bytes(grant))?;
    if let Some(head) = head {
        map.insert("head", Value::bytes(head))?;
    }
    let encoded = cbor::encode(&Value::Map(map)).map_err(|_| Code::InvalidObject)?;
    object::decode(ObjectType::PairTransfer, &encoded)?;
    Ok(encoded)
}

/// The members of a device-change statement after the chain's last head (rule 114), for a presence key to sign: `v`, `type` and `by` are
/// the signer's to fill in.
///
/// # Errors
/// [`Code::InvalidObject`] for an `at` past 2^53 - 1; [`Code::Internal`] for a chain at the last `seq`.
pub fn change_members(chain: &Chain, change: Change, at: u64) -> Result<Map> {
    let seq = chain.seq()?.checked_add(1).ok_or(Code::Internal)?;
    let members = Map::new()
        .with("account", Value::bytes(chain.account()))?
        .with("prev", Value::bytes(&chain.head()?))?
        .with("seq", Value::Int(i64::from(seq)))?
        .with("at", time(at)?)?;
    match change {
        Change::Add(hash) => members.with("add", Value::bytes(&hash)),
        Change::Remove(id) => members.with("remove", Value::bytes(&id)),
    }
}

fn time(value: u64) -> Result<Value> {
    i64::try_from(value).ok().filter(|value| *value <= MAX_INT).map(Value::Int).ok_or(Code::InvalidObject)
}

/// The members of the head that makes the change `statement` names (rules 111 and 114): the chain's last head with `seq` one more, `prev`
/// its id, `at`, its devices with `entry` added or the named device removed, everything else as that head has it, and the statement in
/// `ext.change` beside the vault's security version, carried on (rule 120). The identity key signs it; the caller checks that the signed
/// head extends the chain.
///
/// # Errors
/// Rule 48's codes for the statement; [`Code::InvalidObject`] for a statement after another head, an `entry` whose hash isn't the one it
/// adds, or a device it removes that the head doesn't list; [`Code::Internal`] for an addition without its entry.
pub fn change_head_members(chain: &Chain, statement: &[u8], entry: Option<&Device>, at: u64) -> Result<Map> {
    change_head_members_homing(chain, statement, entry, None, at)
}

/// [`change_head_members`], and for a head that removes the device the last head names as the home, `homing`: the home statement (rule
/// 266, `from` that device) a presence key of the remaining device signed in the same check, so the head drops the home as it removes it
/// (rule 267: a home device removed in a head can't sign the statement that drops it, and another full device does, `change` beside
/// `homing`). Removing the home device without one, or giving one for any other change, is refused: no head names a home it doesn't list.
///
/// # Errors
/// As [`change_head_members`]; [`Code::InvalidObject`] also for the home device removed without `homing`, or `homing` given for a change
/// that doesn't remove it. The statement itself is checked when the signed head extends the chain.
pub fn change_head_members_homing(chain: &Chain, statement: &[u8], entry: Option<&Device>, homing: Option<&[u8]>, at: u64) -> Result<Map> {
    let change = DeviceChange::from_decoded(&object::decode(ObjectType::DeviceChange, statement)?)?;
    let last = chain.last();
    let seq = chain.seq()?.checked_add(1).ok_or(Code::Internal)?;
    if change.account != *chain.account() || change.prev != chain.head()? || change.seq != seq {
        return Err(Code::InvalidObject);
    }
    let mut devices = last.devices.clone();
    match change.change {
        Change::Add(hash) => {
            let entry = entry.ok_or(Code::Internal)?;
            if entry_hash(&entry.to_value()?)? != hash {
                return Err(Code::InvalidObject);
            }
            devices.push(entry.clone());
            devices.sort_by_key(|device| device.id);
        }
        Change::Remove(id) => {
            let before = devices.len();
            devices.retain(|device| device.id != id);
            if devices.len() == before {
                return Err(Code::InvalidObject);
            }
        }
    }
    let removes_home = matches!(change.change, Change::Remove(id) if last.home == Some(id));
    let ext = Map::new().with("change", Value::bytes(statement))?;
    let ext = match (removes_home, homing) {
        (false, None) => ext,
        (true, Some(homing)) => crate::home::homing_ext(ext, None, homing)?,
        _ => return Err(Code::InvalidObject),
    };
    chain.next_members(&devices, &last.scopes, ext, at)
}

/// The keys a joining device brings (rule 109): the public halves of keys the platform holds, or a dev device's own keys in software.
#[derive(Debug)]
pub enum JoiningKeys {
    /// Keys the platform holds; the core sees their public halves. With the marker its entry carries (rule 244), when its platform made them
    /// in software.
    Platform(Vec<PlatformKey>, Option<object::Marker>),
    /// A dev device's background and passcode keys, made here.
    Dev {
        /// Its background key.
        background: es256::PrivateKey,
        /// Its passcode key.
        passcode: es256::PrivateKey,
    },
}

/// A device that joined: the account's chain to its head, and the device holding the ARK the transfer carried.
#[derive(Debug)]
pub enum Joined {
    /// A device whose keys the platform holds.
    Platform(Box<PlatformDevice>, Box<Chain>),
    /// A dev device.
    Dev(Box<DevDevice>, Box<Chain>),
}

/// What a joining device or browser offered, kept until its transfer opens.
#[derive(Debug)]
struct Offered {
    offer: Offer,
    keys: Option<JoiningKeys>,
    /// A web entry's recipient secret, which its device holds (rule 246).
    recipient: Option<Secret<32>>,
}

/// A web join made and waiting for its passkey signature (rule 254): the entry, the secret its recipient derives from, and the body the passkey signs.
#[derive(Debug)]
struct WebJoining {
    entry: Device,
    recipient: Secret<32>,
    body: Vec<u8>,
}

#[derive(Debug)]
enum Stage {
    Handshake(Handshake),
    Keyed(PairingKey),
    Spent,
}

/// One pairing on one side (rules 105 to 113), held whole in the core: the handshake, then the pairing key, then what this side offered or
/// opened. The joiner offers and opens the transfer; the approver opens the offer and seals the transfer; each step once. Dropping it wipes
/// every key it held (rule 113).
#[derive(Debug)]
pub struct Pairing {
    me: Party,
    kind: Kind,
    stage: Stage,
    // The server of the instance holding this side, which the joiner's offers name (rule 367).
    server: Option<[u8; HASH_LEN]>,
    offered: Option<Offered>,
    joining: Option<WebJoining>,
    opened: Option<Offer>,
}

impl Pairing {
    /// A new pairing this side makes and shows the code of (rule 105): its id and the code's secret from the platform's generator.
    ///
    /// # Errors
    /// [`Code::Internal`] if the generator fails, or for an `exp` past 2^53 - 1.
    pub fn create(env: &str, kind: Kind, me: Party, exp: u64, random: &mut dyn Random) -> Result<(Self, Zeroizing<String>)> {
        let mut pairing = [0u8; 16];
        random.fill(&mut pairing)?;
        let secret = new_secret(random)?;
        let terms = Terms { env: String::from(env), kind, initiator: me, exp, pairing };
        let handshake = Handshake::start(terms, secret.as_bytes(), Side::Initiator, random)?;
        Ok((Self::of(me, kind, handshake), secret))
    }

    /// The other side of a pairing, which typed or scanned its code: `terms` as the backend gave them, and the code's secret.
    ///
    /// # Errors
    /// [`Code::Internal`] for a secret that isn't 5 symbols of the code's alphabet, if the generator fails, or for an `exp` past 2^53 - 1.
    pub fn join(terms: Terms, secret: &str, random: &mut dyn Random) -> Result<Self> {
        if !is_secret(secret) {
            return Err(Code::Internal);
        }
        let me = match terms.initiator {
            Party::Joiner => Party::Approver,
            Party::Approver => Party::Joiner,
        };
        let kind = terms.kind;
        Ok(Self::of(me, kind, Handshake::start(terms, secret.as_bytes(), Side::Responder, random)?))
    }

    fn of(me: Party, kind: Kind, handshake: Handshake) -> Self {
        Self { me, kind, stage: Stage::Handshake(handshake), server: None, offered: None, joining: None, opened: None }
    }

    /// This side as an instance whose server is `server` holds it: a joiner's offers then name that server as `!server` (rule 367), and
    /// its transfer's chain is checked against it.
    #[must_use]
    pub fn of_server(mut self, server: Option<&[u8; HASH_LEN]>) -> Self {
        self.server = server.copied();
        self
    }

    /// The pairing id.
    ///
    /// # Errors
    /// [`Code::Internal`] once the pairing is spent.
    pub fn pairing(&self) -> Result<[u8; 16]> {
        match &self.stage {
            Stage::Handshake(handshake) => Ok(handshake.terms().pairing),
            Stage::Keyed(key) => Ok(*key.pairing()),
            Stage::Spent => Err(Code::Internal),
        }
    }

    /// This side's share, while the handshake waits for the other's.
    ///
    /// # Errors
    /// [`Code::Internal`] once the handshake finished.
    pub fn share(&self) -> Result<[u8; 32]> {
        match &self.stage {
            Stage::Handshake(handshake) => Ok(handshake.share()),
            Stage::Keyed(_) | Stage::Spent => Err(Code::Internal),
        }
    }

    /// Finishes the handshake with the other side's share at the clock `now` (rule 106). Refused or not, the handshake is used up: a refusal
    /// ends the pairing.
    ///
    /// # Errors
    /// [`Code::Expired`] and [`Code::InvalidShare`] as rule 106 says; [`Code::Internal`] once the handshake finished.
    pub fn finish(&mut self, peer: &[u8], now: u64) -> Result<()> {
        let Stage::Handshake(handshake) = core::mem::replace(&mut self.stage, Stage::Spent) else {
            return Err(Code::Internal);
        };
        self.stage = Stage::Keyed(handshake.finish(peer, now)?);
        Ok(())
    }

    fn key(&mut self) -> Result<&mut PairingKey> {
        match &mut self.stage {
            Stage::Keyed(key) => Ok(key),
            Stage::Handshake(_) | Stage::Spent => Err(Code::Internal),
        }
    }

    /// The joiner's offer, sealed (rules 108 and 109): a device's entry with a new id from the platform's generator and its keys, or a
    /// browser's session key. It is kept, as the transfer is checked against it.
    ///
    /// # Errors
    /// [`Code::Internal`] for an approver, an offer of the other kind or one already made; [`Code::InvalidKey`] and [`Code::InvalidObject`]
    /// for keys rules 15 and 59 refuse; else the codes rule 48 refuses the offer with.
    pub fn offer(&mut self, label: &str, joining: Joining, random: &mut dyn Random) -> Result<(Vec<u8>, Offer)> {
        if self.me != Party::Joiner || self.offered.is_some() || self.joining.is_some() {
            return Err(Code::Internal);
        }
        let (offer, keys) = match (joining, self.kind) {
            (Joining::Browser(session), Kind::Browser) => (browser_offer(label, session)?, None),
            #[cfg(test)]
            (Joining::Hands(session), Kind::Browser) => (Offer { hands: true, ..browser_offer(label, session)? }, None),
            (Joining::HandsLasting(session), Kind::Browser) => (Offer { hands: true, lasting: true, background: true, ..browser_offer(label, session)? }, None),
            (Joining::Device(keys), Kind::Device) => {
                let mut id = [0u8; 16];
                random.fill(&mut id)?;
                let entry = joining_entry(id, &keys)?;
                (
                    Offer {
                        kind: Kind::Device,
                        label: String::from(label),
                        device: Some(entry),
                        browser: None,
                        hands: false,
                        lasting: false,
                        background: false,
                        join: None,
                        web: None,
                        server: None,
                    },
                    Some(keys),
                )
            }
            _ => return Err(Code::Internal),
        };
        // The joiner's core writes its own server into every offer it makes, of either kind (rules 109 and 367).
        let offer = Offer { server: self.server, ..offer };
        let sealed = self.key()?.seal(Step::Offer, &offer.encode()?)?;
        self.offered = Some(Offered { offer: offer.clone(), keys, recipient: None });
        Ok((sealed, offer))
    }

    /// The approver opens the joiner's offer (rule 110) against its pinned chain, and keeps it for the transfer.
    ///
    /// # Errors
    /// As [`open_offer`]; [`Code::Internal`] for a joiner, or an offer opened already.
    pub fn open_offer(&mut self, chain: &Chain, sealed_box: &[u8]) -> Result<Offer> {
        if self.me != Party::Approver || self.opened.is_some() {
            return Err(Code::Internal);
        }
        let kind = self.kind;
        let offer = open_offer(chain, self.key()?, kind, sealed_box)?;
        self.opened = Some(offer.clone());
        Ok(offer)
    }

    /// The joiner's web join, first step (rules 246 and 254): a web entry of a new id from the generator, with the background key `background` and the
    /// passkey `passkey` (both 65 bytes, from `0x04`) the browser made, lasting until `until`, and a recipient made here, whose secret this pairing keeps;
    /// and the body of the `web-join` the passkey signs, naming this pairing, the entry and `scopes` (rule 253), with the challenge the key page asks
    /// the passkey to sign it with (rule 248). Finish it with [`Pairing::web_offer`].
    ///
    /// # Errors
    /// [`Code::Internal`] for an approver, a browser's pairing, or a pairing that offered or joined already; [`Code::InvalidKey`] for a key that isn't a
    /// valid ES256 key; [`Code::InvalidObject`] for the same key twice, an `until` past 2^53 - 1 or scopes rule 254 refuses.
    pub fn web_join(
        &mut self,
        background: &[u8; es256::PUBLIC_LEN],
        passkey: &[u8; es256::PUBLIC_LEN],
        scopes: &[&str],
        until: u64,
        random: &mut dyn Random,
    ) -> Result<WebJoin> {
        if self.me != Party::Joiner || self.kind != Kind::Device || self.offered.is_some() || self.joining.is_some() {
            return Err(Code::Internal);
        }
        if !es256::public_valid(background) || !es256::public_valid(passkey) {
            return Err(Code::InvalidKey);
        }
        // Rule 246: the two keys differ, and `until` is a time.
        if background == passkey || until > MAX_INT.unsigned_abs() {
            return Err(Code::InvalidObject);
        }
        let key = |role: Role, alg: &str, pk: &[u8]| KeyEntry { role: String::from(role.name()), alg: String::from(alg), pk: pk.to_vec() };
        let mut id = [0u8; 16];
        random.fill(&mut id)?;
        let mut recipient = Secret::<32>::zeroed();
        random.fill(recipient.expose_mut())?;
        let entry = Device {
            id,
            dev: false,
            soft: false,
            keys: alloc::vec![key(Role::Background, "es256", background), key(Role::Passkey, object::WEBAUTHN_ES256, passkey)],
            web: Some(WebEntry { until, recipient: Recipient::derive(KEM_X25519.into(), recipient.expose())?.public().to_vec() }),
        };
        let by = entry.keys.get(1).ok_or(Code::Internal)?.kid()?;
        let members = Map::new()
            .with("pairing", Value::bytes(&self.pairing()?))?
            .with("entry", Value::bytes(&entry_hash(&entry.to_value()?)?))?
            .with("scopes", Value::Array(scopes.iter().map(|scope| Value::text(scope)).collect()))?;
        let body = make::signed_body(ObjectType::WebJoin, &members, &by)?;
        // Rule 48 on the body's members and the entry's; no signature is checked, as none is made yet.
        make::assemble(ObjectType::WebJoin, &body, &[0; 64])?;
        let challenge = passkey::challenge(&body)?;
        self.joining = Some(WebJoining { entry: entry.clone(), recipient, body: body.clone() });
        Ok(WebJoin { entry, body, challenge })
    }

    /// The joiner's offer for the web entry [`Pairing::web_join`] made, second step (rules 108 and 109): the `web-join` as the passkey signed it (`sig`,
    /// 64 bytes, any s, and the assertion's `authenticatorData` and `clientDataJSON`), sealed in the offer with the entry and `label`.
    ///
    /// # Errors
    /// [`Code::Internal`] for a pairing that made no web join, or offered already; [`Code::BadSignature`] for a signature that isn't 64 bytes; else the
    /// codes rule 48 refuses the join and the offer with. The passkey signature itself is the approver's to check (rule 110).
    pub fn web_offer(&mut self, label: &str, sig: &[u8], assertion: &Assertion) -> Result<(Vec<u8>, Offer)> {
        let (offer, recipient) = self.web_offer_made(label, sig, assertion)?;
        let sealed = self.key()?.seal(Step::Offer, &offer.encode()?)?;
        self.offered = Some(Offered { offer: offer.clone(), keys: None, recipient: Some(recipient) });
        Ok((sealed, offer))
    }

    /// [`Pairing::web_offer`]'s offer and the recipient secret it keeps, before it is sealed.
    fn web_offer_made(&mut self, label: &str, sig: &[u8], assertion: &Assertion) -> Result<(Offer, Secret<32>)> {
        if self.me != Party::Joiner || self.offered.is_some() {
            return Err(Code::Internal);
        }
        let WebJoining { entry, recipient, body } = self.joining.take().ok_or(Code::Internal)?;
        let sig = es256::low_s(sig)?;
        let join = Map::new()
            .with("body", Value::bytes(&body))?
            .with("sig", Value::bytes(&sig))?
            .with("ad", Value::bytes(&assertion.ad))?
            .with("cd", Value::bytes(&assertion.cd))?;
        let join = cbor::encode(&Value::Map(join)).map_err(|_| Code::InvalidObject)?;
        object::decode(ObjectType::WebJoin, &join)?;
        let offer = Offer {
            kind: Kind::Device,
            label: String::from(label),
            device: Some(entry),
            browser: None,
            hands: false,
            lasting: false,
            background: false,
            join: Some(join),
            web: None,
            server: self.server,
        };
        Ok((offer, recipient))
    }

    /// [`Pairing::web_offer`] with the offer's bytes made by `edit` of the offer it would have sealed: how a test sends an offer the joiner's own operation
    /// refuses to make, such as one with no `join` or another pairing's.
    #[cfg(test)]
    pub(crate) fn web_offer_edited(&mut self, label: &str, sig: &[u8], assertion: &Assertion, edit: impl FnOnce(&Offer) -> Vec<u8>) -> Result<Vec<u8>> {
        let (offer, recipient) = self.web_offer_made(label, sig, assertion)?;
        let sealed = self.key()?.seal(Step::Offer, &edit(&offer))?;
        self.offered = Some(Offered { offer, keys: None, recipient: Some(recipient) });
        Ok(sealed)
    }

    /// The approver's transfer for the device it opened the offer of (rule 111): the account, `head` and the ARK `root` holds, sealed. The
    /// head must follow `chain`, the approver's pinned one, and carry a statement adding exactly the entry offered; the core checks it does.
    ///
    /// # Errors
    /// [`Code::Internal`] for a joiner, a browser's pairing, an offer of a web entry (its transfer is [`Pairing::transfer_web`]'s, and never carries the
    /// ARK), or before the offer opened; rule 65's codes for a head that doesn't extend the
    /// chain; [`Code::WrongDevice`] for one that doesn't add the offered entry with its statement; [`Code::KeyMismatch`] for another
    /// account's ARK.
    pub fn transfer_device(&mut self, chain: &Chain, head: &[u8], root: &Root) -> Result<Vec<u8>> {
        let entry = match &self.opened {
            // A web entry is never given the ARK (rule 111): its transfer is [`Pairing::transfer_web`]'s.
            Some(Offer { device: Some(entry), .. }) if self.me == Party::Approver && entry.web.is_none() => entry.clone(),
            _ => return Err(Code::Internal),
        };
        let mut extended = chain.clone();
        extended.extend(head)?;
        let statement = extended.last().change.clone().ok_or(Code::WrongDevice)?;
        let change = DeviceChange::from_decoded(&object::decode(ObjectType::DeviceChange, &statement)?)?;
        if change.change != Change::Add(entry_hash(&entry.to_value()?)?) {
            return Err(Code::WrongDevice);
        }
        if root.identity()?.public()? != *chain.identity() {
            return Err(Code::KeyMismatch);
        }
        let transfer = device_transfer(chain.account(), head, root.expose())?;
        self.key()?.seal(Step::Transfer, &transfer)
    }

    /// The approver's transfer for the web entry it opened the offer of (rule 111): the account, `head` and the secret of each epoch `head` lists of the
    /// scopes the join named, derived from the ARK `root` holds, sealed. Never the ARK. The head must follow `chain`, the approver's pinned one, and carry
    /// a statement adding exactly the entry offered.
    ///
    /// # Errors
    /// [`Code::Internal`] for a joiner, a pairing whose offer isn't a checked web offer, or before the offer opened; rule 65's codes for a head that
    /// doesn't extend the chain; [`Code::WrongDevice`] for one that doesn't add the offered entry with its statement; [`Code::KeyMismatch`] for another
    /// account's ARK; [`Code::ScopeNotGranted`] for a join scope of which the head lists no epoch.
    pub fn transfer_web(&mut self, chain: &Chain, head: &[u8], root: &Root) -> Result<Vec<u8>> {
        let (entry, asked) = match &self.opened {
            Some(Offer { device: Some(entry), web: Some(web), .. }) if self.me == Party::Approver && entry.web.is_some() => (entry.clone(), web.scopes.clone()),
            _ => return Err(Code::Internal),
        };
        let mut extended = chain.clone();
        extended.extend(head)?;
        let statement = extended.last().change.clone().ok_or(Code::WrongDevice)?;
        let change = DeviceChange::from_decoded(&object::decode(ObjectType::DeviceChange, &statement)?)?;
        if change.change != Change::Add(entry_hash(&entry.to_value()?)?) {
            return Err(Code::WrongDevice);
        }
        if root.identity()?.public()? != *chain.identity() {
            return Err(Code::KeyMismatch);
        }
        let data_key = Ark::from_secret(Secret::copy_from(root.expose())?).data_key()?;
        let mut scopes = Vec::new();
        for scope in &asked {
            let before = scopes.len();
            for listed in extended.last().scopes.iter().filter(|listed| listed.scope == *scope) {
                scopes.push((listed.scope.clone(), listed.epoch, data_key.scope_secret(&listed.scope, listed.epoch)?));
            }
            if scopes.len() == before {
                return Err(Code::ScopeNotGranted);
            }
        }
        let transfer = web_transfer(chain.account(), head, &scopes)?;
        self.key()?.seal(Step::Transfer, &transfer)
    }

    /// A message of the tests' own making, sealed as this side would seal one for `step`: how a test sends an offer or a transfer the operation that makes
    /// them refuses to.
    #[cfg(test)]
    pub(crate) fn seal_raw(&mut self, step: Step, message: &[u8]) -> Result<Vec<u8>> {
        self.key()?.seal(step, message)
    }

    /// The approver's transfer for the browser it opened the offer of (rule 111): the account and `grant`, sealed. The grant is a web intent
    /// of the chain's account naming the offered session key; or, when the offer asked for hands (rule 109), a hands intent doing so. With
    /// `head`, the bytes of the chain's last head, which the grant names as its `bundle`: always for hands, and from version 1.33 for a web
    /// grant too (rule 285).
    ///
    /// # Errors
    /// [`Code::Internal`] for a joiner, a device's pairing, or before the offer opened; rule 48's codes for the grant; [`Code::InvalidObject`]
    /// for a grant of the other kind than the offer asked for, or a hands grant with no head; [`Code::WrongAccount`] for a grant of another account; [`Code::WrongDevice`] for one naming another session key;
    /// [`Code::WrongAccount`] for a head of another account; [`Code::UnknownBundleHead`] for a head that isn't the chain's last or isn't the grant's `bundle`.
    pub fn transfer_browser(&mut self, chain: &Chain, grant: &[u8], head: Option<&[u8]>) -> Result<Vec<u8>> {
        let (session, hands, grant_kind) = match &self.opened {
            Some(offer @ Offer { browser: Some(session), hands, .. }) if self.me == Party::Approver => (*session, *hands, offer.grant_kind()),
            _ => return Err(Code::Internal),
        };
        let body = Intent::from_decoded(&object::decode(ObjectType::Intent, grant)?)?;
        // a hands grant goes with the head; from version 1.33 a web grant may too, and an approver of this version sends it (rule 285)
        if body.kind != grant_kind || (hands && head.is_none()) {
            return Err(Code::InvalidObject);
        }
        if body.account != *chain.account() {
            return Err(Code::WrongAccount);
        }
        if body.browser != Some(session) {
            return Err(Code::WrongDevice);
        }
        if let Some(head) = head {
            let (account, id) = head_account(head)?;
            if account != *chain.account() {
                return Err(Code::WrongAccount);
            }
            if id != chain.head()? || body.bundle != id {
                return Err(Code::UnknownBundleHead);
            }
        }
        let transfer = browser_transfer(chain.account(), grant, head)?;
        self.key()?.seal(Step::Transfer, &transfer)
    }

    /// The joiner opens its transfer (rule 112). A device gets the chain to its head, that head's bytes, which it posts itself, and its
    /// device, holding the ARK; a browser its grant. Either way the pairing is spent.
    ///
    /// # Errors
    /// As [`open_transfer`]; [`Code::Internal`] for an approver, or before the offer.
    pub fn open_transfer<H: AsRef<[u8]>>(
        &mut self,
        sealed_box: &[u8],
        verifier: Verifier,
        heads: Option<&[H]>,
        expect: Option<&[u8; HASH_LEN]>,
    ) -> Result<Opened> {
        if self.me != Party::Joiner {
            return Err(Code::Internal);
        }
        let Offered { offer, keys, recipient } = self.offered.take().ok_or(Code::Internal)?;
        let opened = open_transfer(self.key()?, sealed_box, &offer, verifier, heads, expect);
        self.stage = Stage::Spent;
        match (opened?, keys, offer.device, recipient) {
            (Transferred::Device { chain, head, ark }, Some(keys), Some(entry), None) => {
                let root = Root::from_ark(ark);
                let joined = match keys {
                    JoiningKeys::Platform(keys, marker) => Joined::Platform(Box::new(PlatformDevice::joined(root, entry.id, keys)?.marked(marker)?), chain),
                    JoiningKeys::Dev { background, passcode } => Joined::Dev(Box::new(DevDevice::joined(root, entry.id, background, passcode)), chain),
                };
                Ok(Opened::Device { joined, head })
            }
            (Transferred::Web { chain, head, scopes }, None, Some(entry), Some(recipient)) => {
                let mut device = WebDevice::new(entry.id, *chain.account(), recipient);
                for (scope, epoch, secret) in scopes {
                    device.insert_scope(&scope, epoch, secret)?;
                }
                Ok(Opened::Web { device: Box::new(device), chain, head })
            }
            (Transferred::Browser { account, grant, id, exp, kind, head, label }, None, None, None) => {
                Ok(Opened::Browser { account, grant, id, exp, kind, head, label })
            }
            _ => Err(Code::Internal),
        }
    }
}

/// What [`Pairing::web_join`] makes for the key page: the web entry the head will list, and the body of the `web-join` its passkey signs with the
/// challenge to ask the authenticator to sign it with.
#[derive(Debug)]
pub struct WebJoin {
    /// The entry the offer carries.
    pub entry: Device,
    /// The `web-join`'s body (rule 254).
    pub body: Vec<u8>,
    /// The `WebAuthn` challenge (rule 248): the base64url of `H(T("sylo/v1/signed", body))`.
    pub challenge: String,
}

/// How a joiner joins: a device with its keys, a browser with its session key, or an extension asking for hands with its session key.
#[derive(Debug)]
pub enum Joining {
    /// A device and its keys.
    Device(JoiningKeys),
    /// A browser's session key, 65 bytes.
    Browser([u8; es256::PUBLIC_LEN]),
    /// An extension's session key, 65 bytes: it asks for a hands grant (rule 109). Only the core's tests make one: no shipped extension offers hands
    /// without `lasting`, so the WebAssembly build leaves this offer out.
    #[cfg(test)]
    Hands([u8; es256::PUBLIC_LEN]),
    /// An extension's session key that asks for a hands grant and says it accepts one that lasts (rules 109 and 264).
    HandsLasting([u8; es256::PUBLIC_LEN]),
}

/// What a joiner's transfer gave it.
#[derive(Debug)]
pub enum Opened {
    /// A device of the account, and the transfer's head that lists it, its bytes as the box carried them.
    Device {
        /// The device and the chain to its head.
        joined: Joined,
        /// The transfer's head: what the joiner posts (the backend API spec's pairings).
        head: Vec<u8>,
    },
    /// A web device of the account, the chain to the transfer's head that lists it, and that head's bytes.
    Web {
        /// The device: its recipient secret and the scope secrets the transfer gave it.
        device: Box<WebDevice>,
        /// The chain, the transfer's head its last.
        chain: Box<Chain>,
        /// The transfer's head: what the joiner posts.
        head: Vec<u8>,
    },
    /// A browser's grant.
    Browser {
        /// The account id.
        account: [u8; HASH_LEN],
        /// The web or hands intent.
        grant: Vec<u8>,
        /// Its id.
        id: [u8; HASH_LEN],
        /// When it ends.
        exp: u64,
        /// Whether it is a web or a hands intent.
        kind: IntentKind,
        /// A hands grant's: the account's signed head, which the extension pins (rule 203).
        head: Option<Vec<u8>>,
        /// A hands grant's label for the computer, if it carries one.
        label: Option<String>,
    },
}

/// A joining device's entry: its id and its keys, as a head will list it.
fn joining_entry(id: [u8; 16], keys: &JoiningKeys) -> Result<Device> {
    let entry = |role: &str, pk: &[u8]| KeyEntry { role: String::from(role), alg: String::from("es256"), pk: pk.to_vec() };
    match keys {
        JoiningKeys::Platform(keys, marker) => {
            let keys = crate::platform::checked(keys.clone())?;
            crate::platform::check_marker(&keys, *marker)?;
            let (dev, soft) = (*marker == Some(object::Marker::Dev), *marker == Some(object::Marker::Soft));
            Ok(Device { id, dev, soft, keys: keys.iter().map(|key| entry(key.role.name(), &key.public)).collect(), web: None })
        }
        JoiningKeys::Dev { background, passcode } => Ok(Device {
            id,
            dev: true,
            soft: false,
            keys: alloc::vec![entry("background", &background.public()?), entry("passcode", &passcode.public()?)],
            web: None,
        }),
    }
}

/// A browser's offer: its session key, which must be a valid ES256 key (rule 15), asking for no hands (rule 109).
fn browser_offer(label: &str, session: [u8; es256::PUBLIC_LEN]) -> Result<Offer> {
    if !es256::public_valid(&session) {
        return Err(Code::InvalidKey);
    }
    Ok(Offer {
        kind: Kind::Browser,
        label: String::from(label),
        device: None,
        browser: Some(session),
        hands: false,
        lasting: false,
        background: false,
        join: None,
        web: None,
        server: None,
    })
}

/// What a browser's companion proof names (rule 117), for the core to make its body: the account, the grant's id, the browser's session key,
/// the activation's id and the connection's challenge.
#[derive(Debug, Clone, Copy)]
pub struct CompanionFields<'a> {
    /// The account id.
    pub account: &'a [u8; HASH_LEN],
    /// The web intent's id.
    pub grant: &'a [u8; HASH_LEN],
    /// The session key the web intent names.
    pub browser: &'a [u8; es256::PUBLIC_LEN],
    /// The id of the activation key object `welcome` carried.
    pub aud: &'a [u8; HASH_LEN],
    /// The challenge `welcome` carried.
    pub challenge: &'a [u8; HASH_LEN],
}

/// A companion proof's body and the message the browser's `WebCrypto` signs (rules 46 and 117), `by` the session key's id.
///
/// # Errors
/// [`Code::InvalidKey`] for a session key that isn't a valid ES256 key; [`Code::Internal`] only on a builder bug.
pub fn companion_body(fields: &CompanionFields<'_>) -> Result<(Vec<u8>, Vec<u8>)> {
    session_proof_body(ObjectType::Companion, fields)
}

fn session_proof_body(kind: ObjectType, fields: &CompanionFields<'_>) -> Result<(Vec<u8>, Vec<u8>)> {
    if !es256::public_valid(fields.browser) {
        return Err(Code::InvalidKey);
    }
    let members = Map::new()
        .with("account", Value::bytes(fields.account))?
        .with("grant", Value::bytes(fields.grant))?
        .with("aud", Value::bytes(fields.aud))?
        .with("challenge", Value::bytes(fields.challenge))?;
    let by = key_id(KeyAlg::Named("es256"), fields.browser)?;
    let body = make::signed_body(kind, &members, &by)?;
    let message = hash::signed_input(&body)?;
    Ok((body, message))
}

/// An extension's hands proof body and the message its `WebCrypto` signs (rules 46 and 201), `by` the session key's id: the members of a
/// companion proof, under the type `hands`.
///
/// # Errors
/// [`Code::InvalidKey`] for a session key that isn't a valid ES256 key; [`Code::Internal`] only on a builder bug.
pub fn hands_body(fields: &CompanionFields<'_>) -> Result<(Vec<u8>, Vec<u8>)> {
    session_proof_body(ObjectType::HandsProof, fields)
}

/// The hands proof from its body and the signature the extension's `WebCrypto` made over the message, as [`companion_proof`] makes a companion
/// proof.
///
/// # Errors
/// As [`companion_proof`].
pub fn hands_proof(body: &[u8], browser: &[u8; es256::PUBLIC_LEN], signature: &[u8]) -> Result<Vec<u8>> {
    session_proof(ObjectType::HandsProof, body, browser, signature)
}

/// The companion proof from its body and the signature the browser's `WebCrypto` made over the message: r and s, 32 bytes each, any s, made
/// low as rule 15 says, then checked under the session key, which the body must name (rule 117).
///
/// # Errors
/// Rule 48's codes for the proof; [`Code::UnknownKey`] for a body naming another key; [`Code::BadSignature`] for a signature that isn't 64
/// bytes, or doesn't verify under the session key.
pub fn companion_proof(body: &[u8], browser: &[u8; es256::PUBLIC_LEN], signature: &[u8]) -> Result<Vec<u8>> {
    session_proof(ObjectType::Companion, body, browser, signature)
}

pub(crate) fn session_proof(kind: ObjectType, body: &[u8], browser: &[u8; es256::PUBLIC_LEN], signature: &[u8]) -> Result<Vec<u8>> {
    let sig = es256::low_s(signature).map_err(|_| Code::BadSignature)?;
    let proof = make::assemble(kind, body, &sig)?;
    let decoded = object::decode(kind, &proof)?;
    if bytes_of(&decoded.map, "by")? != key_id(KeyAlg::Named("es256"), browser)? {
        return Err(Code::UnknownKey);
    }
    if !es256::verify(browser, &hash::signed_input(body)?, &sig) {
        return Err(Code::BadSignature);
    }
    Ok(proof)
}

#[cfg(test)]
mod tests {
    use alloc::vec::Vec;

    use zeroize::Zeroizing;

    use super::{calculate_generator, isk_of, prepend_len, scalar_mult_vfy, scalar_of};

    fn hex(text: &str) -> Vec<u8> {
        let digits: Vec<u8> = text.bytes().map(|digit| u8::try_from(char::from(digit).to_digit(16).unwrap()).unwrap()).collect();
        digits.chunks(2).map(|pair| pair.iter().fold(0u8, |byte, digit| byte.wrapping_mul(16).wrapping_add(*digit))).collect()
    }

    fn array(text: &str) -> [u8; 32] {
        hex(text).try_into().unwrap()
    }

    // draft-irtf-cfrg-cpace-21, appendix A.1: prepend_len and lv_cat.
    #[test]
    fn prepend_len_and_lv_cat_are_the_drafts() {
        let mut out = Vec::new();
        prepend_len(&mut out, b"");
        prepend_len(&mut out, b"1234");
        assert_eq!(out, hex("000431323334"));
        let long: Vec<u8> = (0..=127u8).collect();
        let mut out = Vec::new();
        prepend_len(&mut out, &long[..127]);
        assert_eq!(&out[..2], &hex("7f00"));
        let mut out = Vec::new();
        prepend_len(&mut out, &long);
        assert_eq!(&out[..3], &hex("800100"));
        let mut cat = Vec::new();
        for item in [&b"1234"[..], b"5", b"", b"678"] {
            prepend_len(&mut cat, item);
        }
        assert_eq!(cat, hex("043132333401350003363738"));
    }

    // draft-irtf-cfrg-cpace-21, appendix B.3: CPACE-RISTR255-SHA512, initiator and responder.
    #[test]
    fn the_handshake_is_the_drafts_on_its_own_vectors() {
        let prs = b"Password";
        let ci = hex("0b415f696e69746961746f720b425f726573706f6e646572");
        let sid = hex("7e4b4791d6a8ef019b936c79fb7f2c57");
        let generator = calculate_generator(prs, &ci, &sid);
        assert_eq!(generator.compress().to_bytes(), array("222b6b195fe84b1652badb6f6a3ae3d24341e7306967f0b8115b40d5698c7e56"));
        let ya = scalar_of(Zeroizing::new(array("da3d23700a9e5699258aef94dc060dfda5ebb61f02a5ea77fad53f4ff0976d08")));
        let yb = scalar_of(Zeroizing::new(array("d2316b454718c35362d83d69df6320f38578ed5984651435e2949762d900b80d")));
        let share_a = (ya * generator).compress().to_bytes();
        let share_b = (yb * generator).compress().to_bytes();
        assert_eq!(share_a, array("d6bac480f2c386c394efc7c47adb9925dcd2630b64f240c50f8d0eec482b9157"));
        assert_eq!(share_b, array("3ea7e0b19560d7c0b0f5734f63b955286dfa8232b5ebe63324e2d9e7433f7258"));
        let k = array("80b69a8a76457ab6a4d7f887a4bf6b55a2f80ac19c333f917a05fc9887c8b40f");
        assert_eq!(*scalar_mult_vfy(&ya, &share_b), k);
        assert_eq!(*scalar_mult_vfy(&yb, &share_a), k);
        let isk = isk_of(&sid, &k, (&share_a, b"ADa"), (&share_b, b"ADb"));
        let expected = "b69effbf61b51d56401c0f65601abe428de8206feaaf0e32198896dcae7b35cd2b38950a39dfd5d4a79164614c2984f7daa460b588c1e80c3fa2068af7900447";
        assert_eq!(isk.expose(), hex(expected));
    }

    // Appendix B.3.10 and B.3.11: scalar_mult_vfy with a valid point, and the identity for one that doesn't decode and for the identity.
    #[test]
    fn scalar_mult_vfy_gives_the_identity_for_what_doesnt_decode() {
        let s = scalar_of(Zeroizing::new(array("7cd0e075fa7955ba52c02759a6c90dbbfc10e6d40aea8d283e407d88cf538a05")));
        let x = array("2c3c6b8c4f3800e7aef6864025b4ed79bd599117e427c41bd47d93d654b4a51c");
        assert_eq!(*scalar_mult_vfy(&s, &x), array("7c13645fe790a468f62c39beb7388e541d8405d1ade69d1778c5fe3e7f6b600e"));
        let y_i1 = array("2b3c6b8c4f3800e7aef6864025b4ed79bd599117e427c41bd47d93d654b4a51c");
        assert_eq!(*scalar_mult_vfy(&s, &y_i1), [0; 32]);
        assert_eq!(*scalar_mult_vfy(&s, &[0; 32]), [0; 32]);
    }
}
