//! The sealed view of a task in the person's own browser (crypto objects spec, rules 207 to 212, 214, 215 and 287): a full device and the browser's extension agree
//! on two keys that the edge, which relays everything between them, never holds, and every frame of the page and every input event of the
//! viewer then crosses the edge as an authenticated ciphertext with a counter.
//!
//! The device makes a one-time X25519 key and signs its public half in a view offer with its background key, which its account's head lists. The extension
//! checks the offer against the head it pinned when it paired, and answers with its own one-time key in a view reply, signed with the session
//! key the person's grant named, which the device knows. Each side derives one key per direction from the two keys' shared secret and the two
//! objects' ids. A message is the counter and the ChaCha20-Poly1305 of the payload under that direction's key and the counter, and a receiver
//! takes the next counter only: a repeat, a reordering and a gap are all `out_of_order`.

use alloc::string::String;
use alloc::vec::Vec;

use chacha20poly1305::aead::{AeadInOut as _, KeyInit as _};
use chacha20poly1305::{ChaCha20Poly1305, Nonce, Tag as AeadTag};
use curve25519_dalek::montgomery::MontgomeryPoint;
use zeroize::{Zeroize as _, Zeroizing};

use crate::cbor::{Map, Value};
use crate::chain::{KnownKey, known_keys};
use crate::check::{array_of, bytes_of, invalid, is_bytes, is_id, is_time, members, text_of, u64_of};
use crate::error::{Code, Result};
use crate::es256;
use crate::hash::{self, HASH_LEN, KeyAlg, key_id};
use crate::make;
use crate::object::{self, BundleHead, Intent, IntentKind, ObjectType, Role};
use crate::random::Random;
use crate::secret::Secret;

/// The longest a view offer's life may be, from its `at` to its `exp` (rule 207): two minutes, the time the edge waits for the viewer's connection.
pub const OFFER_LIFE: u64 = 120_000;
/// How far ahead of the extension's clock an offer's `at` may be (rule 208): the skew rule 70 allows.
pub const SKEW: u64 = 120_000;
/// The longest a message's payload may be (rule 211): 4 MiB, a screencast frame with room to spare.
pub const MAX_PAYLOAD: usize = 4 * 1024 * 1024;
/// The bytes a message adds to its payload: the counter and the tag.
pub const OVERHEAD: usize = COUNTER_LEN + TAG_LEN;
/// The counter at which a direction stops (rule 211): 2^48 messages, far past a view's life.
pub const MAX_COUNTER: u64 = 1 << 48;

const COUNTER_LEN: usize = 8;
const TAG_LEN: usize = 16;
const KEY_TAG: &str = "sylo/v1/view-key";
const SEAL_TAG: &str = "sylo/v1/view-seal";

/// A signed object's body and the message its signer signs.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Prepared {
    /// The object's body, as it will be signed.
    pub body: Vec<u8>,
    /// What the key signs: `T("sylo/v1/signed", body)` (rule 46).
    pub message: Vec<u8>,
}

/// Which end of the view a [`View`] is.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Side {
    /// The full device that watches and taps.
    Viewer,
    /// The extension that streams and obeys.
    Browser,
}

impl Side {
    const fn sends(self) -> &'static str {
        match self {
            Self::Viewer => "viewer",
            Self::Browser => "browser",
        }
    }

    const fn receives(self) -> &'static str {
        match self {
            Self::Viewer => "browser",
            Self::Browser => "viewer",
        }
    }
}

/// What the extension expects of the offer it is shown: the view the edge opened and the run it is for.
#[derive(Debug, Clone, Copy)]
pub struct Expect<'a> {
    /// The view's id, as the edge sent it in `view_open`.
    pub view: &'a str,
    /// The browser task's run, when the checking side knows it (the extension is told a view's id, never the run).
    pub run: Option<&'a str>,
}

struct Begun {
    secret: Secret<32>,
    public: [u8; 32],
    browser: [u8; es256::PUBLIC_LEN],
    offer_id: Option<[u8; HASH_LEN]>,
    /// An offer body a web session key is to sign (rule 287): the body `offer_prepare` built and the session key that must sign it.
    pending: Option<(Vec<u8>, [u8; es256::PUBLIC_LEN])>,
}

struct Answering {
    secret: Secret<32>,
    offer_id: [u8; HASH_LEN],
    peer: [u8; 32],
    browser: [u8; es256::PUBLIC_LEN],
    body: Vec<u8>,
}

struct Channel {
    send: Secret<32>,
    receive: Secret<32>,
    sent: u64,
    expected: u64,
    offer_id: [u8; HASH_LEN],
}

enum Phase {
    Offering(Begun),
    Answering(Answering),
    Open(Channel),
}

/// One end of a view: first the one-time key and the offer or the reply, then the two directions' keys and counters. The keys and the one-time
/// secret live here alone and are wiped when it drops.
pub struct View {
    side: Side,
    id: String,
    phase: Phase,
    /// For the extension's side of a view opened under a web grant (rule 287): what the view rests on, which it is rechecked against.
    via: Option<Delegation>,
}

/// What a view opened under a web grant rests on (rule 287): the grant, the key of the full device that signed it, and when it ends. The extension
/// ends the view at `until`, and when the newest head it can verify no longer lists `signer`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Delegation {
    /// The web grant's id: the offer's `grant`.
    pub grant: [u8; HASH_LEN],
    /// The key id of the full device's key that signed the grant.
    pub signer: [u8; HASH_LEN],
    /// The grant's `exp`.
    pub until: u64,
}

impl core::fmt::Debug for View {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.debug_struct("View").field("side", &self.side).field("id", &self.id).finish_non_exhaustive()
    }
}

fn x25519_public(secret: &Secret<32>) -> [u8; 32] {
    let mut bytes = [0u8; 32];
    bytes.copy_from_slice(secret.expose());
    let public = MontgomeryPoint::mul_base_clamped(bytes).to_bytes();
    bytes.zeroize();
    public
}

fn x25519_shared(secret: &Secret<32>, peer: &[u8; 32]) -> Result<Secret<32>> {
    let mut bytes = [0u8; 32];
    bytes.copy_from_slice(secret.expose());
    let shared = MontgomeryPoint(*peer).mul_clamped(bytes).to_bytes();
    bytes.zeroize();
    // A low-order point gives an all-zero secret that anyone can compute (rule 16's check, for this exchange).
    let mut out = Secret::<32>::copy_from(&shared)?;
    if shared.iter().all(|byte| *byte == 0) {
        out.zeroize();
        return Err(Code::InvalidKey);
    }
    Ok(out)
}

/// A view offer's body (rule 207), once rule 48's steps 1 to 6 passed: `account`, `view`, `run`, the key id of the extension's session key `browser`, the viewer's one-time key `pk`, the signing key
/// `by`, `at`, `exp` and a `nonce`, with a life of at most [`OFFER_LIFE`]; from version 1.40 also the optional `grant`, the id of the web grant under
/// which a browser's session key signs (rule 287).
pub(crate) fn check_view_offer(body: &Map) -> Result<()> {
    members(body, &["v", "type", "account", "view", "run", "browser", "pk", "by", "at", "exp", "nonce"], &["ext", "grant"])?;
    invalid(
        is_bytes(body.get("account"), HASH_LEN)
            && body.get("grant").is_none_or(|grant| is_bytes(Some(grant), HASH_LEN))
            && is_bytes(body.get("browser"), HASH_LEN)
            && is_bytes(body.get("pk"), 32)
            && is_bytes(body.get("by"), HASH_LEN)
            && is_bytes(body.get("nonce"), 16),
    )?;
    invalid(is_id(body.get("view")) && is_id(body.get("run")))?;
    invalid(is_time(body.get("at")) && is_time(body.get("exp")))?;
    let (at, exp) = (u64_of(body, "at")?, u64_of(body, "exp")?);
    invalid(exp > at && exp.saturating_sub(at) <= OFFER_LIFE)?;
    crate::check::check_ext(body)
}

/// A view reply's body (rule 209), once rule 48's steps 1 to 6 passed: the `offer` it answers, the extension's one-time key `pk` and the session
/// key `by` that signs it.
pub(crate) fn check_view_reply(body: &Map) -> Result<()> {
    members(body, &["v", "type", "offer", "pk", "by"], &["ext"])?;
    invalid(is_bytes(body.get("offer"), HASH_LEN) && is_bytes(body.get("pk"), 32) && is_bytes(body.get("by"), HASH_LEN))?;
    crate::check::check_ext(body)
}

fn kid_of(public: &[u8]) -> Result<[u8; HASH_LEN]> {
    key_id(KeyAlg::Named("es256"), public)
}

/// The known keys of the pinned head of `account` (rule 208): the head decoded as rule 48 says, naming the account, whose own signature the
/// pairing checked when it pinned the head.
fn head_keys(head: &[u8], account: Option<&[u8; HASH_LEN]>) -> Result<([u8; HASH_LEN], Vec<KnownKey>)> {
    let decoded = object::decode(ObjectType::Bundle, head)?;
    let body = BundleHead::from_decoded(&decoded)?;
    // A head after the account's first names the account in its own `account` member; the first head is the account's id (rule 48).
    let named = match body.account {
        Some(named) => named,
        None => decoded.id()?,
    };
    if account.is_some_and(|account| named != *account) {
        return Err(Code::WrongAccount);
    }
    Ok((named, known_keys(&body.devices)?))
}

fn info(direction: &str, offer: &[u8; HASH_LEN], reply: &[u8; HASH_LEN]) -> Result<Vec<u8>> {
    crate::cbor::encode(&Value::Array(alloc::vec![Value::text(KEY_TAG), Value::text(direction), Value::bytes(offer), Value::bytes(reply)]))
        .map_err(|_| Code::Internal)
}

fn aad(direction: &str, offer: &[u8; HASH_LEN]) -> Result<Vec<u8>> {
    crate::cbor::encode(&Value::Array(alloc::vec![Value::text(SEAL_TAG), Value::text(direction), Value::bytes(offer)])).map_err(|_| Code::Internal)
}

fn nonce(counter: u64) -> Result<Nonce> {
    let mut bytes = [0u8; 12];
    bytes.get_mut(4..).ok_or(Code::Internal)?.copy_from_slice(&counter.to_be_bytes());
    Ok(Nonce::from(bytes))
}

/// Whether a key of this role may sign a view offer (a web entry's keys never do, whatever their role). An exhaustive allowlist, so a role
/// added later must be decided here and is never admitted by default.
const fn role_may_sign_offer(role: Role) -> bool {
    match role {
        Role::Background | Role::Biometric | Role::Passcode => true,
        Role::Passkey => false,
    }
}

/// Whether a key of this role may sign a web grant (rule 32's row for web and hands intents): the same keys that may sign an offer, and never a
/// web entry's, whatever its role. An exhaustive allowlist, as [`role_may_sign_offer`] is.
const fn role_may_sign_grant(role: Role) -> bool {
    match role {
        Role::Background | Role::Biometric | Role::Passcode => true,
        Role::Passkey => false,
    }
}

/// Rule 287's checks of a view offer signed by a web session key, in its order, giving what the view rests on: the web grant the edge passed as
/// the signed intent, against the keys of the newest head the extension verified (`keys`, of `account`) and its clock `now`; then the offer's
/// `grant` and its signature under the grant's session key.
fn check_web_grant(offer: &object::Decoded, intent: &[u8], keys: &[KnownKey], account: &[u8; HASH_LEN], now: u64) -> Result<Delegation> {
    let granted = object::decode(ObjectType::Intent, intent)?;
    let body = Intent::from_decoded(&granted)?;
    // Only a web grant that says `view` delegates this power; an older grant never does (rule 116).
    if body.kind != IntentKind::Web || !body.view {
        return Err(Code::WrongAudience);
    }
    if body.account != *account {
        return Err(Code::WrongAccount);
    }
    let key = keys.iter().find(|key| key.kid == body.by).ok_or(Code::UnknownKey)?;
    // A key of a full device the newest head lists: a web entry's keys sign no grant (rule 250).
    if key.is_web() || !role_may_sign_grant(key.role) {
        return Err(Code::WrongKeyRole);
    }
    if !es256::verify(&key.pk, &hash::signed_input(&granted.body)?, granted.signature()?) {
        return Err(Code::BadSignature);
    }
    if now.saturating_add(SKEW) < body.nbf {
        return Err(Code::NotYetValid);
    }
    if now >= body.exp {
        return Err(Code::Expired);
    }
    let id = granted.id()?;
    if array_of::<HASH_LEN>(&offer.map, "grant")? != id {
        return Err(Code::WrongIntent);
    }
    let session = body.browser.ok_or(Code::InvalidObject)?;
    if bytes_of(&offer.map, "by")? != kid_of(&session)? {
        return Err(Code::UnknownKey);
    }
    if !es256::verify(&session, &hash::signed_input(&offer.body)?, offer.signature()?) {
        return Err(Code::BadSignature);
    }
    Ok(Delegation { grant: id, signer: body.by, until: body.exp })
}

fn open_channel(side: Side, secret: &Secret<32>, peer: &[u8; 32], offer: &[u8; HASH_LEN], reply: &[u8; HASH_LEN]) -> Result<Channel> {
    let shared = x25519_shared(secret, peer)?;
    let send = hash::hkdf(shared.expose(), &info(side.sends(), offer, reply)?)?;
    let receive = hash::hkdf(shared.expose(), &info(side.receives(), offer, reply)?)?;
    Ok(Channel { send, receive, sent: 0, expected: 0, offer_id: *offer })
}

impl View {
    /// The device's side, first step (rule 207): a new one-time key, made here and kept, and its public half, which goes into the offer the
    /// device signs with its background key (`view-offer`, signed as any device-signed object is).
    ///
    /// # Errors
    /// [`Code::Internal`] if `random` fails.
    pub fn begin(random: &mut dyn Random, browser: &[u8; es256::PUBLIC_LEN]) -> Result<(Self, [u8; 32], [u8; HASH_LEN])> {
        if !es256::public_valid(browser) {
            return Err(Code::InvalidKey);
        }
        let mut secret = Secret::<32>::zeroed();
        random.fill(secret.expose_mut())?;
        let public = x25519_public(&secret);
        let phase = Phase::Offering(Begun { secret, public, browser: *browser, offer_id: None, pending: None });
        Ok((Self { side: Side::Viewer, id: String::new(), phase, via: None }, public, kid_of(browser)?))
    }

    /// The device's side, second step: the signed offer, which must be a view offer carrying this view's one-time key. Its signature is the
    /// device's own work and is checked by the extension.
    ///
    /// # Errors
    /// The codes rule 48 refuses an offer with; [`Code::InvalidObject`] for an offer carrying another key; [`Code::Internal`] for a view past this
    /// step.
    pub fn offered(&mut self, offer: &[u8]) -> Result<()> {
        let decoded = object::decode(ObjectType::ViewOffer, offer)?;
        let Phase::Offering(begun) = &mut self.phase else {
            return Err(Code::Internal);
        };
        if array_of::<32>(&decoded.map, "pk")? != begun.public || array_of::<HASH_LEN>(&decoded.map, "browser")? != kid_of(&begun.browser)? {
            return Err(Code::InvalidObject);
        }
        begun.offer_id = Some(decoded.id()?);
        self.id = text_of(&decoded.map, "view")?;
        Ok(())
    }

    /// The browser's side, when a web session key signs the offer (rule 287): the body of a `view-offer` under the web grant `grant` (the signed
    /// intent), with this view's one-time key, and the message the session key `session` signs. The core builds the whole body itself from what the
    /// caller already holds, so what the session key signs is only ever a body made here (rule 205's discipline for a session key).
    ///
    /// # Errors
    /// [`Code::Internal`] for a view past this step; rule 48's codes for the grant; [`Code::WrongAudience`] for a grant that isn't a web grant or
    /// doesn't say `view`; [`Code::WrongAccount`]; [`Code::UnknownKey`] for a grant naming another session key than `session`;
    /// [`Code::Expired`] for a grant at or past its `exp` at `at`; [`Code::InvalidObject`] for an offer life of none or past [`OFFER_LIFE`];
    /// [`Code::InvalidKey`] for a session key that isn't a valid ES256 key.
    #[expect(clippy::too_many_arguments, reason = "the offer's members, each named in rule 207, and the signed web grant of rule 287")]
    pub fn offer_prepare(
        &mut self,
        grant: &[u8],
        session: &[u8; es256::PUBLIC_LEN],
        account: &[u8; HASH_LEN],
        view: &str,
        run: &str,
        at: u64,
        exp: u64,
        random: &mut dyn Random,
    ) -> Result<Prepared> {
        let Phase::Offering(begun) = &mut self.phase else {
            return Err(Code::Internal);
        };
        if begun.offer_id.is_some() {
            return Err(Code::Internal);
        }
        if !es256::public_valid(session) {
            return Err(Code::InvalidKey);
        }
        let granted = object::decode(ObjectType::Intent, grant)?;
        let body = Intent::from_decoded(&granted)?;
        if body.kind != IntentKind::Web || !body.view {
            return Err(Code::WrongAudience);
        }
        if body.account != *account {
            return Err(Code::WrongAccount);
        }
        if body.browser.as_ref() != Some(session) {
            return Err(Code::UnknownKey);
        }
        if at >= body.exp {
            return Err(Code::Expired);
        }
        invalid(exp > at && exp.saturating_sub(at) <= OFFER_LIFE)?;
        let mut nonce = [0u8; 16];
        random.fill(&mut nonce)?;
        let time = |value: u64| i64::try_from(value).ok().filter(|value| *value <= crate::cbor::MAX_INT).map(Value::Int).ok_or(Code::InvalidObject);
        let members = Map::new()
            .with("account", Value::bytes(account))?
            .with("view", Value::text(view))?
            .with("run", Value::text(run))?
            .with("browser", Value::bytes(&kid_of(&begun.browser)?))?
            .with("pk", Value::bytes(&begun.public))?
            .with("grant", Value::bytes(&granted.id()?))?
            .with("at", time(at)?)?
            .with("exp", time(exp)?)?
            .with("nonce", Value::bytes(&nonce))?;
        let by = kid_of(session)?;
        let made = make::signed_body(ObjectType::ViewOffer, &members, &by)?;
        // The body must be one rule 48 takes as an offer before anything signs it.
        let message = hash::signed_input(&made)?;
        begun.pending = Some((made.clone(), *session));
        Ok(Prepared { body: made, message })
    }

    /// The browser's side, after [`View::offer_prepare`]: the offer from the body it built and the session key's signature over the message (r and
    /// s from `WebCrypto`, any s, made low as rule 15 says; DER also taken), checked under the session key. The view then holds the offer, as
    /// [`View::offered`] leaves it, and the offer goes to the extension through the edge.
    ///
    /// # Errors
    /// [`Code::Internal`] for a view with no prepared offer; [`Code::BadSignature`] for a signature that isn't the session key's.
    pub fn offer_finish(&mut self, signature: &[u8]) -> Result<Vec<u8>> {
        let Phase::Offering(begun) = &mut self.phase else {
            return Err(Code::Internal);
        };
        let Some((body, session)) = begun.pending.take() else {
            return Err(Code::Internal);
        };
        let sig = if signature.len() == es256::SIGNATURE_LEN { es256::low_s(signature) } else { es256::from_der(signature) }.map_err(|_| Code::BadSignature)?;
        if !es256::verify(&session, &hash::signed_input(&body)?, &sig) {
            return Err(Code::BadSignature);
        }
        let offer = make::assemble(ObjectType::ViewOffer, &body, &sig)?;
        self.offered(&offer)?;
        Ok(offer)
    }

    /// For the extension's side of a view opened under a web grant (rule 287), what the view rests on; none for a view a device's key opened.
    pub const fn delegation(&self) -> Option<&Delegation> {
        self.via.as_ref()
    }

    /// The device's side, last step (rule 209): the extension's reply, checked against the offer and the session key the grant named,
    /// and the two directions' keys derived. The view then seals and opens.
    ///
    /// # Errors
    /// [`Code::Internal`] for a view that has no offer yet or has its keys; the codes of a reply: rule 48's, `wrong_request` (it answers another
    /// offer), `unknown_key` (another key than the session key signed it), `bad_signature`, `invalid_key` (a one-time key that gives an
    /// all-zero secret).
    pub fn establish(&mut self, reply: &[u8]) -> Result<()> {
        let Phase::Offering(begun) = &self.phase else {
            return Err(Code::Internal);
        };
        let offer_id = begun.offer_id.ok_or(Code::Internal)?;
        let decoded = object::decode(ObjectType::ViewReply, reply)?;
        if array_of::<HASH_LEN>(&decoded.map, "offer")? != offer_id {
            return Err(Code::WrongRequest);
        }
        let browser = &begun.browser;
        if array_of::<HASH_LEN>(&decoded.map, "by")? != kid_of(browser)? {
            return Err(Code::UnknownKey);
        }
        if !es256::verify(browser, &hash::signed_input(&decoded.body)?, decoded.signature()?) {
            return Err(Code::BadSignature);
        }
        let channel = open_channel(Side::Viewer, &begun.secret, &array_of(&decoded.map, "pk")?, &offer_id, &decoded.id()?)?;
        self.phase = Phase::Open(channel);
        Ok(())
    }

    /// The extension's side, first step (rule 208): checks the offer against the head it pinned and what it expects, makes its own
    /// one-time key, and gives the reply's body with the message the session key `browser` signs, and the offer's id.
    ///
    /// Refuses, in this order: the offer as rule 48 decodes it; the head (rule 48's codes, `wrong_account` for one of another account);
    /// `wrong_account` for an offer of another account; then, for an offer with no `grant` member, `unknown_key` for a key the head doesn't
    /// list, `wrong_key_role` for a web entry's key, `bad_signature`; for an offer that names a web `grant`, rule 287's codes in its order
    /// (`unknown_key` without the signed grant `grant` carries, then the grant as rule 48 decodes it, `wrong_audience` for a grant that isn't a
    /// web grant or doesn't say `view`, `wrong_account`, `unknown_key`, `wrong_key_role`, `bad_signature`, `not_yet_valid`, `expired`,
    /// `wrong_intent`, `unknown_key` for an offer not signed by the grant's session key, `bad_signature`); then `wrong_context` for another view; `wrong_run`; `not_yet_valid` for an `at` more than [`SKEW`] ahead of
    /// `now`; `expired` at or after `exp`; `invalid_key` for a one-time key that gives an all-zero secret.
    ///
    /// # Errors
    /// As above; [`Code::Internal`] if `random` fails.
    #[expect(clippy::too_many_arguments, reason = "rule 208's inputs and, from rule 287, the signed web grant the edge passed, each named in the spec")]
    pub fn accept(
        offer: &[u8],
        head: &[u8],
        account: Option<&[u8; HASH_LEN]>,
        expect: Expect<'_>,
        browser: &[u8; es256::PUBLIC_LEN],
        now: u64,
        grant: Option<&[u8]>,
        random: &mut dyn Random,
    ) -> Result<(Self, [u8; HASH_LEN], Prepared)> {
        let decoded = object::decode(ObjectType::ViewOffer, offer)?;
        let map = &decoded.map;
        let (account, keys) = head_keys(head, account)?;
        if array_of::<HASH_LEN>(map, "account")? != account {
            return Err(Code::WrongAccount);
        }
        // An offer that names a web grant is decided by rule 287 alone, whoever signed it; one that doesn't, by rule 208. Without the signed
        // grant to check it against, a session key is no key the extension knows.
        let via = if map.contains("grant") {
            Some(check_web_grant(&decoded, grant.ok_or(Code::UnknownKey)?, &keys, &account, now)?)
        } else {
            let by = bytes_of(map, "by")?;
            let key = keys.iter().find(|key| key.kid.as_slice() == by).ok_or(Code::UnknownKey)?;
            // Any key of a full device the head lists opens a view, its background key included, so watching asks the person nothing (rule 208);
            // a web entry's keys sign no offer (rule 32).
            if key.is_web() || !role_may_sign_offer(key.role) {
                return Err(Code::WrongKeyRole);
            }
            if !es256::verify(&key.pk, &hash::signed_input(&decoded.body)?, decoded.signature()?) {
                return Err(Code::BadSignature);
            }
            None
        };
        let view = text_of(map, "view")?;
        if view != expect.view {
            return Err(Code::WrongContext);
        }
        if expect.run.is_some_and(|run| text_of(map, "run").map_or(true, |found| found != run)) {
            return Err(Code::WrongRun);
        }
        if u64_of(map, "at")? > now.saturating_add(SKEW) {
            return Err(Code::NotYetValid);
        }
        if now >= u64_of(map, "exp")? {
            return Err(Code::Expired);
        }
        if !es256::public_valid(browser) {
            return Err(Code::InvalidKey);
        }
        // The offer is for this extension's session key alone: another extension paired to the account answers nothing of it.
        if array_of::<HASH_LEN>(map, "browser")? != kid_of(browser)? {
            return Err(Code::UnknownKey);
        }
        let peer: [u8; 32] = array_of(map, "pk")?;
        let offer_id = decoded.id()?;
        let mut secret = Secret::<32>::zeroed();
        random.fill(secret.expose_mut())?;
        // Refuses an all-zero shared secret now, before the extension answers.
        x25519_shared(&secret, &peer)?;
        let members = Map::new().with("offer", Value::bytes(&offer_id))?.with("pk", Value::bytes(&x25519_public(&secret)))?;
        let by = kid_of(browser)?;
        let body = make::signed_body(ObjectType::ViewReply, &members, &by)?;
        let message = hash::signed_input(&body)?;
        let phase = Phase::Answering(Answering { secret, offer_id, peer, browser: *browser, body: body.clone() });
        Ok((Self { side: Side::Browser, id: view, phase, via }, offer_id, Prepared { body, message }))
    }

    /// The extension's side, second step: the reply from the session key's signature over the message (r and s, from `WebCrypto`; DER also
    /// taken), checked under the session key; the two directions' keys are derived, and the view seals and opens.
    ///
    /// # Errors
    /// [`Code::Internal`] for a view that isn't waiting for its reply's signature; [`Code::BadSignature`] for a signature that isn't the key's.
    pub fn finish_reply(&mut self, signature: &[u8]) -> Result<Vec<u8>> {
        let Phase::Answering(answering) = &self.phase else {
            return Err(Code::Internal);
        };
        let sig = if signature.len() == es256::SIGNATURE_LEN { es256::low_s(signature) } else { es256::from_der(signature) }.map_err(|_| Code::BadSignature)?;
        if !es256::verify(&answering.browser, &hash::signed_input(&answering.body)?, &sig) {
            return Err(Code::BadSignature);
        }
        let reply = make::assemble(ObjectType::ViewReply, &answering.body, &sig)?;
        let channel = open_channel(Side::Browser, &answering.secret, &answering.peer, &answering.offer_id, &hash::object_id(&answering.body)?)?;
        self.phase = Phase::Open(channel);
        Ok(reply)
    }

    /// The view's id, once the offer names it.
    pub fn view(&self) -> &str {
        &self.id
    }

    /// Whether the keys are derived and the view seals and opens.
    pub fn is_open(&self) -> bool {
        matches!(self.phase, Phase::Open(_))
    }

    /// Seals the next message of this side's direction (rule 211): the counter, then the ChaCha20-Poly1305 of `payload` under this direction's key
    /// and a nonce of four zero bytes and the counter, with the direction and the offer's id as associated data.
    ///
    /// # Errors
    /// [`Code::Internal`] for a view whose keys aren't derived; [`Code::TooLarge`] for a payload past [`MAX_PAYLOAD`] or a direction at
    /// [`MAX_COUNTER`].
    pub fn seal(&mut self, payload: &[u8]) -> Result<Vec<u8>> {
        let side = self.side;
        let Phase::Open(channel) = &mut self.phase else {
            return Err(Code::Internal);
        };
        if payload.len() > MAX_PAYLOAD || channel.sent >= MAX_COUNTER {
            return Err(Code::TooLarge);
        }
        let cipher = ChaCha20Poly1305::new_from_slice(channel.send.expose()).map_err(|_| Code::Internal)?;
        let mut sealed = Zeroizing::new(payload.to_vec());
        let tag = cipher
            .encrypt_inout_detached(&nonce(channel.sent)?, &aad(side.sends(), &channel.offer_id)?, sealed.as_mut_slice().into())
            .map_err(|_| Code::Internal)?;
        let mut message = Vec::with_capacity(payload.len().saturating_add(OVERHEAD));
        message.extend_from_slice(&channel.sent.to_be_bytes());
        message.extend_from_slice(&sealed);
        message.extend_from_slice(&tag);
        channel.sent = channel.sent.saturating_add(1);
        Ok(message)
    }

    /// Opens the other side's next message (rule 212). The counter is checked before anything is opened, and a message that doesn't open leaves
    /// the expected counter where it was.
    ///
    /// # Errors
    /// [`Code::Internal`] for a view whose keys aren't derived; [`Code::TooLarge`] for a message past [`MAX_PAYLOAD`] and [`OVERHEAD`];
    /// [`Code::Malformed`] for one shorter than the overhead; [`Code::OutOfOrder`] for a counter that isn't the next; [`Code::OpenFailed`].
    pub fn open(&mut self, message: &[u8]) -> Result<Zeroizing<Vec<u8>>> {
        let side = self.side;
        let Phase::Open(channel) = &mut self.phase else {
            return Err(Code::Internal);
        };
        if message.len() > MAX_PAYLOAD.saturating_add(OVERHEAD) {
            return Err(Code::TooLarge);
        }
        let (counter, rest) = message.split_at_checked(COUNTER_LEN).ok_or(Code::Malformed)?;
        let counter = u64::from_be_bytes(counter.try_into().map_err(|_| Code::Malformed)?);
        let split = rest.len().checked_sub(TAG_LEN).ok_or(Code::Malformed)?;
        if counter != channel.expected || counter >= MAX_COUNTER {
            return Err(Code::OutOfOrder);
        }
        let (ciphertext, tag) = rest.split_at_checked(split).ok_or(Code::Malformed)?;
        let tag = AeadTag::try_from(tag).map_err(|_| Code::Malformed)?;
        let cipher = ChaCha20Poly1305::new_from_slice(channel.receive.expose()).map_err(|_| Code::Internal)?;
        let mut plaintext = Zeroizing::new(ciphertext.to_vec());
        cipher
            .decrypt_inout_detached(&nonce(counter)?, &aad(side.receives(), &channel.offer_id)?, plaintext.as_mut_slice().into(), &tag)
            .map_err(|_| Code::OpenFailed)?;
        channel.expected = channel.expected.saturating_add(1);
        Ok(plaintext)
    }
}

#[cfg(test)]
mod tests {
    use alloc::vec::Vec;

    use super::{Expect, MAX_COUNTER, OFFER_LIFE, OVERHEAD, View, kid_of};
    use crate::cbor::{Map, Value};
    use crate::error::Code;
    use crate::es256::PrivateKey;
    use crate::hash;
    use crate::kem::{KEM_X25519, Recipient};
    use crate::make;
    use crate::object::{self, ObjectType, Role};
    use crate::platform::{PlatformDevice, PlatformKey};
    use crate::random::Random;
    use crate::test_support::{Counter, T0, plans};

    const VIEW: &str = "view-1";
    const RUN: &str = "run-1";

    /// A phone: a platform device whose keys the test holds, its genesis head, and the extension's session key.
    struct Setup {
        device: PlatformDevice,
        background: PrivateKey,
        biometric: PrivateKey,
        passcode: PrivateKey,
        head: Vec<u8>,
        account: [u8; 32],
        session: PrivateKey,
    }

    fn keys(seed: u8) -> (PrivateKey, PrivateKey, PrivateKey) {
        let make = |byte: u8| PrivateKey::from_bytes(&[seed.wrapping_add(byte); 32]).unwrap();
        (make(1), make(2), make(3))
    }

    fn setup_with(seed: u8, random: &mut Counter) -> Setup {
        let (background, biometric, passcode) = keys(seed);
        let listed = [(Role::Background, &background), (Role::Biometric, &biometric), (Role::Passcode, &passcode)]
            .iter()
            .map(|(role, key)| PlatformKey { role: *role, public: key.public().unwrap() })
            .collect();
        let device = PlatformDevice::generate(listed, random).unwrap();
        let head = device.genesis(T0, &plans(), random).unwrap();
        let account = body_id(&head);
        let session = PrivateKey::from_bytes(&[seed.wrapping_add(9); 32]).unwrap();
        Setup { device, background, biometric, passcode, head, account, session }
    }

    fn setup(random: &mut Counter) -> Setup {
        setup_with(10, random)
    }

    fn body_id(head: &[u8]) -> [u8; 32] {
        hash::object_id(crate::cbor::decode(head, head.len()).unwrap().as_map().unwrap().get("body").unwrap().as_bytes().unwrap()).unwrap()
    }

    /// The account's second head: the same devices and scopes, `seq` 1, naming the account in its own member as every head after the first does.
    fn second_head(setup: &Setup, random: &mut Counter) -> Vec<u8> {
        let first = crate::cbor::decode(&setup.head, setup.head.len()).unwrap();
        let body_bytes = first.as_map().unwrap().get("body").unwrap().as_bytes().unwrap().to_vec();
        let body = crate::cbor::decode(&body_bytes, body_bytes.len()).unwrap();
        let body = body.as_map().unwrap();
        let members = Map::new()
            .with("seq", Value::Int(1))
            .unwrap()
            .with("account", Value::bytes(&setup.account))
            .unwrap()
            .with("prev", Value::bytes(&setup.account))
            .unwrap()
            .with("at", Value::Int(i64::try_from(T0 + 1).unwrap()))
            .unwrap()
            .with("devices", body.get("devices").unwrap().clone())
            .unwrap()
            .with("scopes", body.get("scopes").unwrap().clone())
            .unwrap();
        setup.device.sign_head(&members, random).unwrap()
    }

    fn members(setup: &Setup, pk: &[u8; 32], view: &str, exp: u64) -> Map {
        Map::new()
            .with("account", Value::bytes(&setup.account))
            .unwrap()
            .with("view", Value::text(view))
            .unwrap()
            .with("run", Value::text(RUN))
            .unwrap()
            .with("browser", Value::bytes(&kid_of(&setup.session.public().unwrap()).unwrap()))
            .unwrap()
            .with("pk", Value::bytes(pk))
            .unwrap()
            .with("at", Value::Int(i64::try_from(T0).unwrap()))
            .unwrap()
            .with("exp", Value::Int(i64::try_from(exp).unwrap()))
            .unwrap()
            .with("nonce", Value::bytes(&[7; 16]))
            .unwrap()
    }

    /// An object signed by the device's key of `role`, as a platform signs it: prepared by the core, signed, assembled.
    fn sign_with(device: &PlatformDevice, key: &PrivateKey, role: Role, members: &Map, random: &mut dyn Random) -> Result<Vec<u8>, Code> {
        let prepared = device.prepare(ObjectType::ViewOffer, members, role)?;
        let signature = key.sign(&prepared.message, random)?;
        make::assemble(ObjectType::ViewOffer, &prepared.body, &signature)
    }

    fn signed(setup: &Setup, role: Role, members: &Map, random: &mut dyn Random) -> Result<Vec<u8>, Code> {
        let key = match role {
            Role::Background => &setup.background,
            Role::Biometric => &setup.biometric,
            Role::Passcode | Role::Passkey => &setup.passcode,
        };
        sign_with(&setup.device, key, role, members, random)
    }

    /// The device's offer, signed with its key of `role`.
    fn offer(setup: &Setup, role: Role, random: &mut Counter) -> (View, Vec<u8>) {
        let (mut view, pk, kid) = View::begin(random, &setup.session.public().unwrap()).unwrap();
        assert_eq!(kid, kid_of(&setup.session.public().unwrap()).unwrap());
        let offered = signed(setup, role, &members(setup, &pk, VIEW, T0 + 60_000), random).unwrap();
        view.offered(&offered).unwrap();
        (view, offered)
    }

    fn accept_with(setup: &Setup, head: &[u8], offer: &[u8], now: u64, random: &mut Counter) -> Result<(View, Vec<u8>), Code> {
        let public = setup.session.public()?;
        let (mut view, _, prepared) = View::accept(offer, head, None, Expect { view: VIEW, run: Some(RUN) }, &public, now, None, random)?;
        let signature = setup.session.sign(&prepared.message, random)?;
        let reply = view.finish_reply(&signature)?;
        Ok((view, reply))
    }

    fn accept(setup: &Setup, offer: &[u8], now: u64, random: &mut Counter) -> Result<(View, Vec<u8>), Code> {
        accept_with(setup, &setup.head, offer, now, random)
    }

    fn open_pair(random: &mut Counter) -> (View, View) {
        let setup = setup(random);
        let (mut viewer, offer) = offer(&setup, Role::Background, random);
        let (browser, reply) = accept(&setup, &offer, T0 + 1000, random).unwrap();
        viewer.establish(&reply).unwrap();
        (viewer, browser)
    }

    #[test]
    fn the_two_ends_agree_and_every_message_opens_in_order() {
        let random = &mut Counter(0);
        let (mut viewer, mut browser) = open_pair(random);
        assert!(viewer.is_open() && browser.is_open());
        assert_eq!(viewer.view(), VIEW);
        assert_eq!(browser.view(), VIEW);
        for round in 0u8..5 {
            let frame = alloc::vec![round; 40_000 + usize::from(round)];
            let message = browser.seal(&frame).unwrap();
            assert_eq!(message.len(), frame.len() + OVERHEAD);
            assert_eq!(viewer.open(&message).unwrap().as_slice(), frame.as_slice());
            let tap = alloc::vec![b't', round];
            let message = viewer.seal(&tap).unwrap();
            assert_eq!(browser.open(&message).unwrap().as_slice(), tap.as_slice());
        }
    }

    #[test]
    fn a_reordered_repeated_or_gapped_message_is_out_of_order() {
        let random = &mut Counter(0);
        let (mut viewer, mut browser) = open_pair(random);
        let (first, second, third) = (browser.seal(b"one").unwrap(), browser.seal(b"two").unwrap(), browser.seal(b"three").unwrap());
        assert_eq!(viewer.open(&second).unwrap_err(), Code::OutOfOrder);
        assert_eq!(viewer.open(&first).unwrap().as_slice(), b"one");
        assert_eq!(viewer.open(&first).unwrap_err(), Code::OutOfOrder);
        assert_eq!(viewer.open(&third).unwrap_err(), Code::OutOfOrder);
        assert_eq!(viewer.open(&second).unwrap().as_slice(), b"two");
        assert_eq!(viewer.open(&third).unwrap().as_slice(), b"three");
    }

    #[test]
    fn a_changed_or_reflected_message_does_not_open_and_costs_no_counter() {
        let random = &mut Counter(0);
        let (mut viewer, mut browser) = open_pair(random);
        let mut message = browser.seal(b"page").unwrap();
        let last = message.len() - 1;
        message[last] ^= 1;
        assert_eq!(viewer.open(&message).unwrap_err(), Code::OpenFailed);
        // The viewer's own message can't be read back as the browser's, and the counter held at the first one.
        let own = viewer.seal(b"tap").unwrap();
        assert_eq!(viewer.open(&own).unwrap_err(), Code::OpenFailed);
        assert_eq!(viewer.open(&own[..10]).unwrap_err(), Code::Malformed);
        message[last] ^= 1;
        assert_eq!(viewer.open(&message).unwrap().as_slice(), b"page");
    }

    #[test]
    fn a_session_is_bound_to_its_offer_and_another_session_opens_nothing() {
        let random = &mut Counter(0);
        let (_, mut browser) = open_pair(random);
        let (mut other_viewer, _) = open_pair(&mut Counter(1000));
        let message = browser.seal(b"page").unwrap();
        assert_eq!(other_viewer.open(&message).unwrap_err(), Code::OpenFailed);
    }

    #[test]
    fn an_offer_is_checked_against_the_pinned_head() {
        let random = &mut Counter(0);
        let setup = setup(random);
        let key = setup.session.public().unwrap();
        let expect = Expect { view: VIEW, run: Some(RUN) };
        let accept = |offer: &[u8], now: u64, random: &mut Counter| View::accept(offer, &setup.head, None, expect, &key, now, None, random).map(|_| ());

        // Any key of the device opens a view: the background key, which asks the person nothing, and the presence keys an older app signs with.
        for role in [Role::Background, Role::Biometric, Role::Passcode] {
            let (_, signed) = offer(&setup, role, random);
            assert!(accept(&signed, T0 + 1000, random).is_ok(), "{role:?}");
        }

        let (_, good) = offer(&setup, Role::Background, random);
        assert!(accept(&good, T0 + 1000, random).is_ok());
        assert_eq!(accept(&good, T0 + 60_000, random).unwrap_err(), Code::Expired);
        assert_eq!(accept(&good, T0 - 121_000, random).unwrap_err(), Code::NotYetValid);

        // Another view, another run.
        let wrong_view = View::accept(&good, &setup.head, None, Expect { view: "view-2", run: Some(RUN) }, &key, T0 + 1000, None, random).map(|_| ());
        assert_eq!(wrong_view.unwrap_err(), Code::WrongContext);
        let wrong_run = View::accept(&good, &setup.head, None, Expect { view: VIEW, run: Some("run-2") }, &key, T0 + 1000, None, random).map(|_| ());
        assert_eq!(wrong_run.unwrap_err(), Code::WrongRun);
        // The run is checked only where it is known.
        assert!(View::accept(&good, &setup.head, None, Expect { view: VIEW, run: None }, &key, T0 + 1000, None, random).is_ok());

        // Another account's head, and a changed byte.
        let other = setup_with(40, random);
        assert_eq!(View::accept(&good, &other.head, None, expect, &key, T0 + 1000, None, random).map(|_| ()).unwrap_err(), Code::WrongAccount);
        assert_eq!(View::accept(&good, &setup.head, Some(&other.account), expect, &key, T0 + 1000, None, random).map(|_| ()).unwrap_err(), Code::WrongAccount);
        let mut changed = good.clone();
        let middle = changed.len() >> 1;
        changed[middle] ^= 1;
        assert!(accept(&changed, T0 + 1000, random).is_err());
    }

    #[test]
    fn a_head_after_the_first_names_the_account_and_opens_a_view() {
        let random = &mut Counter(0);
        let setup = setup(random);
        let later = second_head(&setup, random);
        assert_ne!(body_id(&later), setup.account, "the second head's id isn't the account's");
        let (mut viewer, good) = offer(&setup, Role::Biometric, random);
        let (_, reply) = accept_with(&setup, &later, &good, T0 + 1000, random).unwrap();
        assert!(viewer.establish(&reply).is_ok());
        // The account the head names is the one the offer must be for.
        let other = setup_with(40, random);
        let (_, other_offer) = offer(&other, Role::Biometric, random);
        assert_eq!(accept_with(&setup, &later, &other_offer, T0 + 1000, random).map(|_| ()).unwrap_err(), Code::WrongAccount);
    }

    /// A web entry (rule 246) whose background key is `background` and passkey `passkey`, lasting until `until`; its id sorts after any other.
    fn web_entry(background: &PrivateKey, passkey: &PrivateKey, until: u64) -> Value {
        let listed = |role: &str, alg: &str, key: &PrivateKey| {
            Value::Map(
                Map::new()
                    .with("role", Value::text(role))
                    .unwrap()
                    .with("alg", Value::text(alg))
                    .unwrap()
                    .with("pk", Value::bytes(&key.public().unwrap()))
                    .unwrap(),
            )
        };
        let recipient = Recipient::derive(KEM_X25519.into(), &[9; 32]).unwrap();
        let recipient = Map::new().with("kem", Value::Int(i64::from(KEM_X25519))).unwrap().with("pk", Value::bytes(recipient.public())).unwrap();
        Value::Map(
            Map::new()
                .with("id", Value::bytes(&[0xff; 16]))
                .unwrap()
                .with("keys", Value::Array(Vec::from([listed("background", "es256", background), listed("passkey", "webauthn-es256", passkey)])))
                .unwrap()
                .with("web", Value::Bool(true))
                .unwrap()
                .with("until", Value::Int(i64::try_from(until).unwrap()))
                .unwrap()
                .with("recipient", Value::Map(recipient))
                .unwrap(),
        )
    }

    #[test]
    fn a_web_entrys_key_opens_no_view() {
        let random = &mut Counter(0);
        let setup = setup(random);
        let (web, passkey) = (PrivateKey::from_bytes(&[77; 32]).unwrap(), PrivateKey::from_bytes(&[78; 32]).unwrap());
        // The account's second head lists a web entry beside the phone.
        let first = crate::cbor::decode(&setup.head, setup.head.len()).unwrap();
        let body_bytes = first.as_map().unwrap().get("body").unwrap().as_bytes().unwrap().to_vec();
        let body = crate::cbor::decode(&body_bytes, body_bytes.len()).unwrap();
        let body = body.as_map().unwrap();
        let mut devices = body.get("devices").and_then(Value::as_array).unwrap().to_vec();
        devices.push(web_entry(&web, &passkey, T0 + 3_600_000));
        let listing = Map::new()
            .with("seq", Value::Int(1))
            .unwrap()
            .with("account", Value::bytes(&setup.account))
            .unwrap()
            .with("prev", Value::bytes(&setup.account))
            .unwrap()
            .with("at", Value::Int(i64::try_from(T0 + 1).unwrap()))
            .unwrap()
            .with("devices", Value::Array(devices))
            .unwrap()
            .with("scopes", body.get("scopes").unwrap().clone())
            .unwrap();
        let head = setup.device.sign_head(&listing, random).unwrap();

        // The web entry's background key and its passkey's are refused before the signature is read; the phone's background key opens a view.
        let (_, pk, _) = View::begin(random, &setup.session.public().unwrap()).unwrap();
        let by = kid_of(&web.public().unwrap()).unwrap();
        let body = make::signed_body(ObjectType::ViewOffer, &members(&setup, &pk, VIEW, T0 + 60_000), &by).unwrap();
        let signature = web.sign(&hash::signed_input(&body).unwrap(), random).unwrap();
        let by_web = make::assemble(ObjectType::ViewOffer, &body, &signature).unwrap();
        assert_eq!(accept_with(&setup, &head, &by_web, T0 + 1000, random).map(|_| ()).unwrap_err(), Code::WrongKeyRole);
        let (_, phone) = offer(&setup, Role::Background, random);
        assert!(accept_with(&setup, &head, &phone, T0 + 1000, random).is_ok());
    }

    #[test]
    fn only_the_background_biometric_and_passcode_roles_may_sign_an_offer() {
        for (role, allowed) in [(Role::Background, true), (Role::Biometric, true), (Role::Passcode, true), (Role::Passkey, false)] {
            assert_eq!(super::role_may_sign_offer(role), allowed, "{role:?}");
        }
    }

    #[test]
    fn a_key_of_a_role_this_version_does_not_know_opens_no_view() {
        let random = &mut Counter(0);
        let setup = setup(random);
        let unknown = PrivateKey::from_bytes(&[91; 32]).unwrap();
        // The phone's entry lists one more key, of a role a later version might add: it is no known key, so it signs nothing.
        let first = crate::cbor::decode(&setup.head, setup.head.len()).unwrap();
        let body_bytes = first.as_map().unwrap().get("body").unwrap().as_bytes().unwrap().to_vec();
        let body = crate::cbor::decode(&body_bytes, body_bytes.len()).unwrap();
        let body = body.as_map().unwrap();
        let mut devices = body.get("devices").and_then(Value::as_array).unwrap().to_vec();
        let phone = devices.first().and_then(Value::as_map).unwrap();
        let mut keys = phone.get("keys").and_then(Value::as_array).unwrap().to_vec();
        keys.push(Value::Map(
            Map::new()
                .with("role", Value::text("attestation"))
                .unwrap()
                .with("alg", Value::text("es256"))
                .unwrap()
                .with("pk", Value::bytes(&unknown.public().unwrap()))
                .unwrap(),
        ));
        let mut changed = Map::new();
        for (name, value) in phone.iter() {
            changed = changed.with(name, if name == "keys" { Value::Array(keys.clone()) } else { value.clone() }).unwrap();
        }
        devices[0] = Value::Map(changed);
        let listing = Map::new()
            .with("seq", Value::Int(1))
            .unwrap()
            .with("account", Value::bytes(&setup.account))
            .unwrap()
            .with("prev", Value::bytes(&setup.account))
            .unwrap()
            .with("at", Value::Int(i64::try_from(T0 + 1).unwrap()))
            .unwrap()
            .with("devices", Value::Array(devices))
            .unwrap()
            .with("scopes", body.get("scopes").unwrap().clone())
            .unwrap();
        let head = setup.device.sign_head(&listing, random).unwrap();

        let (_, pk, _) = View::begin(random, &setup.session.public().unwrap()).unwrap();
        let by = kid_of(&unknown.public().unwrap()).unwrap();
        let body = make::signed_body(ObjectType::ViewOffer, &members(&setup, &pk, VIEW, T0 + 60_000), &by).unwrap();
        let signature = unknown.sign(&hash::signed_input(&body).unwrap(), random).unwrap();
        let offered = make::assemble(ObjectType::ViewOffer, &body, &signature).unwrap();
        assert_eq!(accept_with(&setup, &head, &offered, T0 + 1000, random).map(|_| ()).unwrap_err(), Code::UnknownKey);
        let (_, phone) = offer(&setup, Role::Background, random);
        assert!(accept_with(&setup, &head, &phone, T0 + 1000, random).is_ok());
    }

    #[test]
    fn the_home_keepers_unattended_signing_covers_no_view_offer() {
        assert!(!crate::platform::UNATTENDED_TYPES.contains(&ObjectType::ViewOffer));
    }

    /// A known answer: the offer the background key signs over fixed keys and a fixed generator is these bytes, it names that key, and the
    /// extension takes it. A change to what the offer carries or who signs it changes the bytes.
    #[test]
    fn a_background_keys_offer_over_fixed_inputs_is_a_known_object_and_opens() {
        let random = &mut Counter(0);
        let setup = setup(random);
        let pk = [0x42; 32];
        let offer = signed(&setup, Role::Background, &members(&setup, &pk, VIEW, T0 + 60_000), random).unwrap();
        let decoded = object::decode(ObjectType::ViewOffer, &offer).unwrap();
        assert_eq!(decoded.map.get("by").and_then(Value::as_bytes), Some(kid_of(&setup.background.public().unwrap()).unwrap().as_slice()));
        assert_eq!(hex(&hash::sha256(&offer)), KNOWN_OFFER_SHA256);
        let session = setup.session.public().unwrap();
        assert!(View::accept(&offer, &setup.head, None, Expect { view: VIEW, run: Some(RUN) }, &session, T0 + 1000, None, random).is_ok());
    }

    const KNOWN_OFFER_SHA256: &str = "4921bfc091b10f228d166d742094fcec8fda4e475692f4e9ffb568941a6bc852";

    fn hex(bytes: &[u8]) -> alloc::string::String {
        use core::fmt::Write as _;
        bytes.iter().fold(alloc::string::String::new(), |mut out, byte| {
            write!(out, "{byte:02x}").unwrap();
            out
        })
    }

    #[test]
    fn an_offer_names_one_extension_and_another_extension_refuses_it() {
        let random = &mut Counter(0);
        let setup = setup(random);
        let (_, good) = offer(&setup, Role::Biometric, random);
        let other_session = PrivateKey::from_bytes(&[77; 32]).unwrap();
        let expect = Expect { view: VIEW, run: Some(RUN) };
        let refused = View::accept(&good, &setup.head, None, expect, &other_session.public().unwrap(), T0 + 1000, None, random).map(|_| ());
        assert_eq!(refused.unwrap_err(), Code::UnknownKey);
        // And an offer that names another key than the one the view began with isn't taken by the device.
        let (mut view, pk, _) = View::begin(random, &other_session.public().unwrap()).unwrap();
        let signed = signed(&setup, Role::Biometric, &members(&setup, &pk, VIEW, T0 + 60_000), random).unwrap();
        assert_eq!(view.offered(&signed).unwrap_err(), Code::InvalidObject);
        assert_eq!(View::begin(random, &[4; 65]).map(|_| ()).unwrap_err(), Code::InvalidKey);
    }

    #[test]
    fn an_offer_of_a_key_the_head_does_not_list_is_unknown_and_one_with_no_life_or_too_much_is_invalid() {
        let random = &mut Counter(0);
        let setup = setup(random);
        let stranger = setup_with(40, random);
        let (_, pk, _) = View::begin(random, &setup.session.public().unwrap()).unwrap();
        let by_stranger = signed(&stranger, Role::Biometric, &members(&setup, &pk, VIEW, T0 + 60_000), random).unwrap();
        let key = setup.session.public().unwrap();
        let expect = Expect { view: VIEW, run: Some(RUN) };
        assert_eq!(View::accept(&by_stranger, &setup.head, None, expect, &key, T0 + 1000, None, random).map(|_| ()).unwrap_err(), Code::UnknownKey);
        for exp in [T0, T0 + OFFER_LIFE + 1] {
            let refused = signed(&setup, Role::Biometric, &members(&setup, &pk, VIEW, exp), random);
            assert_eq!(refused.unwrap_err(), Code::InvalidObject);
        }
        assert!(signed(&setup, Role::Biometric, &members(&setup, &pk, VIEW, T0 + OFFER_LIFE), random).is_ok());
    }

    #[test]
    fn a_reply_must_answer_this_offer_and_be_signed_by_the_session_key() {
        let random = &mut Counter(0);
        let setup = setup(random);
        let (mut viewer, offer_bytes) = offer(&setup, Role::Biometric, random);
        let (_, reply) = accept(&setup, &offer_bytes, T0 + 1000, random).unwrap();
        // Another key's signature: the edge answering in the extension's place. The device holds the key its view began with, and no other
        // key can be named at the end.
        let stranger = setup_with(60, random);
        let (mut forged, forged_offer) = offer(&stranger, Role::Biometric, random);
        let (_, forged_reply) = accept(&stranger, &forged_offer, T0 + 1000, random).unwrap();
        assert_eq!(forged.establish(&reply).unwrap_err(), Code::WrongRequest);
        assert_eq!(viewer.establish(&forged_reply).unwrap_err(), Code::WrongRequest);
        // A reply to another offer.
        let (mut other, _) = offer(&setup, Role::Biometric, random);
        assert_eq!(other.establish(&reply).unwrap_err(), Code::WrongRequest);
        assert!(viewer.establish(&reply).is_ok());
        // An established view takes no second reply.
        assert_eq!(viewer.establish(&reply).unwrap_err(), Code::Internal);
    }

    #[test]
    fn a_reply_signed_by_another_key_than_the_one_the_view_began_with_is_refused() {
        let random = &mut Counter(0);
        let setup = setup(random);
        let (mut viewer, offer_bytes) = offer(&setup, Role::Biometric, random);
        // The edge answers with its own one-time key and its own signature, naming itself: the offer is for the real extension's key alone.
        let edge = PrivateKey::from_bytes(&[99; 32]).unwrap();
        let expect = Expect { view: VIEW, run: Some(RUN) };
        let (mut forged, _, prepared) =
            View::accept(&offer_bytes, &setup.head, None, expect, &setup.session.public().unwrap(), T0 + 1000, None, random).unwrap();
        let wrong = edge.sign(&prepared.message, random).unwrap();
        assert_eq!(forged.finish_reply(&wrong).unwrap_err(), Code::BadSignature);
        // The extension's own signature over its reply, by the key the device holds, opens the view; a reply that names another key doesn't.
        let own = setup.session.sign(&prepared.message, random).unwrap();
        let reply = forged.finish_reply(&own).unwrap();
        assert!(viewer.establish(&reply).is_ok());
    }

    #[test]
    fn an_offer_must_carry_the_views_own_key() {
        let random = &mut Counter(0);
        let setup = setup(random);
        let (mut view, _, _) = View::begin(random, &setup.session.public().unwrap()).unwrap();
        let (_, other_pk, _) = View::begin(random, &setup.session.public().unwrap()).unwrap();
        let signed = signed(&setup, Role::Biometric, &members(&setup, &other_pk, VIEW, T0 + 60_000), random).unwrap();
        assert_eq!(view.offered(&signed).unwrap_err(), Code::InvalidObject);
    }

    #[test]
    fn a_view_seals_nothing_before_it_is_open_and_stops_at_the_counter_limit() {
        let random = &mut Counter(0);
        let setup = setup(random);
        let (mut viewer, _) = offer(&setup, Role::Biometric, random);
        assert_eq!(viewer.seal(b"early").unwrap_err(), Code::Internal);
        assert_eq!(viewer.open(&[0; 40]).unwrap_err(), Code::Internal);
        let (mut open, _) = open_pair(random);
        if let super::Phase::Open(channel) = &mut open.phase {
            channel.sent = MAX_COUNTER;
        }
        assert_eq!(open.seal(b"late").unwrap_err(), Code::TooLarge);
    }

    // Rule 287: a view under a web grant. The phone is the full device that approved the web login; the web session key is `web_session`; the
    // extension's session key is `setup.session`.

    const GRANT_LIFE: u64 = 12 * 3_600_000;

    /// A web grant's members (rule 116), signed by nobody yet: a browser's session key, the core scope, twelve hours from `T0`, and `ext` as given.
    fn grant_members(setup: &Setup, web_session: &PrivateKey, ext: Option<Value>) -> Map {
        let scope = crate::check::ScopeEpoch { scope: alloc::string::String::from("core"), epoch: 1 };
        let members = Map::new()
            .with("kind", Value::text("web"))
            .unwrap()
            .with("account", Value::bytes(&setup.account))
            .unwrap()
            .with("bundle", Value::bytes(&setup.account))
            .unwrap()
            .with("scopes", Value::Array(Vec::from([scope.to_value().unwrap()])))
            .unwrap()
            .with("nbf", Value::Int(i64::try_from(T0).unwrap()))
            .unwrap()
            .with("exp", Value::Int(i64::try_from(T0 + GRANT_LIFE).unwrap()))
            .unwrap()
            .with("nonce", Value::bytes(&[5; 16]))
            .unwrap()
            .with("reads", Value::Int(1_000_000))
            .unwrap()
            .with("releases", Value::Int(100_000))
            .unwrap()
            .with("browser", Value::bytes(&web_session.public().unwrap()))
            .unwrap();
        match ext {
            Some(ext) => members.with("ext", ext).unwrap(),
            None => members,
        }
    }

    fn view_ext(value: Value) -> Value {
        Value::Map(Map::new().with("view", value).unwrap())
    }

    /// A web grant the phone signs with its key of `role`, as the approving device does at a web login.
    fn grant(setup: &Setup, members: &Map, role: Role, random: &mut Counter) -> Result<Vec<u8>, Code> {
        let prepared = setup.device.prepare(ObjectType::Intent, members, role)?;
        let key = match role {
            Role::Background => &setup.background,
            Role::Biometric => &setup.biometric,
            Role::Passcode | Role::Passkey => &setup.passcode,
        };
        make::assemble(ObjectType::Intent, &prepared.body, &key.sign(&prepared.message, random)?)
    }

    /// The web side's offer under `grant` for a view with the extension's one-time key: prepared by the core, signed by `signer`, finished.
    fn web_offer(setup: &Setup, grant: &[u8], web_session: &PrivateKey, signer: &PrivateKey, random: &mut Counter) -> Result<(View, Vec<u8>), Code> {
        let (mut view, _, _) = View::begin(random, &setup.session.public()?)?;
        let prepared = view.offer_prepare(grant, &web_session.public()?, &setup.account, VIEW, RUN, T0, T0 + 60_000, random)?;
        let offer = view.offer_finish(&signer.sign(&prepared.message, random)?)?;
        Ok((view, offer))
    }

    fn accept_under(setup: &Setup, head: &[u8], offer: &[u8], grant: Option<&[u8]>, now: u64, random: &mut Counter) -> Result<(View, Vec<u8>), Code> {
        let public = setup.session.public()?;
        let (mut view, _, prepared) = View::accept(offer, head, None, Expect { view: VIEW, run: Some(RUN) }, &public, now, grant, random)?;
        let signature = setup.session.sign(&prepared.message, random)?;
        let reply = view.finish_reply(&signature)?;
        Ok((view, reply))
    }

    fn web_session() -> PrivateKey {
        PrivateKey::from_bytes(&[33; 32]).unwrap()
    }

    #[test]
    fn a_web_sessions_offer_under_a_grant_that_says_view_opens_a_view_and_both_ends_agree() {
        let random = &mut Counter(0);
        let setup = setup(random);
        let session = web_session();
        let members = grant_members(&setup, &session, Some(view_ext(Value::Bool(true))));
        let grant = grant(&setup, &members, Role::Background, random).unwrap();
        let (mut viewer, offer) = web_offer(&setup, &grant, &session, &session, random).unwrap();
        let (browser, reply) = accept_under(&setup, &setup.head, &offer, Some(&grant), T0 + 1000, random).unwrap();
        let rests_on = browser.delegation().unwrap();
        assert_eq!(
            rests_on.grant,
            hash::object_id(crate::cbor::decode(&grant, grant.len()).unwrap().as_map().unwrap().get("body").unwrap().as_bytes().unwrap()).unwrap()
        );
        assert_eq!(rests_on.signer, kid_of(&setup.background.public().unwrap()).unwrap());
        assert_eq!(rests_on.until, T0 + GRANT_LIFE);
        viewer.establish(&reply).unwrap();
        let (mut viewer, mut browser) = (viewer, browser);
        let sealed = viewer.seal(b"tap").unwrap();
        assert_eq!(&*browser.open(&sealed).unwrap(), b"tap");
        // A device's own offer opens a view as before, and rests on no grant, though the edge passed one.
        let (_, phone) = offer_of_phone(&setup, random);
        let (device_view, _) = accept_under(&setup, &setup.head, &phone, Some(&grant), T0 + 1000, random).unwrap();
        assert_eq!(device_view.delegation(), None);
    }

    fn offer_of_phone(setup: &Setup, random: &mut Counter) -> (View, Vec<u8>) {
        offer(setup, Role::Background, random)
    }

    #[test]
    fn a_grant_that_does_not_say_view_delegates_nothing() {
        let random = &mut Counter(0);
        let setup = setup(random);
        let session = web_session();
        // An old grant has no `ext`; the core builds no offer under it and the extension takes none.
        let plain = grant(&setup, &grant_members(&setup, &session, None), Role::Background, random).unwrap();
        let (mut view, _, _) = View::begin(random, &setup.session.public().unwrap()).unwrap();
        assert_eq!(
            view.offer_prepare(&plain, &session.public().unwrap(), &setup.account, VIEW, RUN, T0, T0 + 60_000, random).unwrap_err(),
            Code::WrongAudience
        );
        // An offer made under a grant that does say it, passed with one that doesn't, is refused by the extension.
        let says = grant(&setup, &grant_members(&setup, &session, Some(view_ext(Value::Bool(true)))), Role::Background, random).unwrap();
        let (_, offer) = web_offer(&setup, &says, &session, &session, random).unwrap();
        assert_eq!(accept_under(&setup, &setup.head, &offer, Some(&plain), T0 + 1000, random).map(|_| ()).unwrap_err(), Code::WrongAudience);
        // A grant that says `view` is not true is no grant at all (rule 116).
        for value in [Value::Bool(false), Value::Int(1), Value::text("yes")] {
            let members = grant_members(&setup, &session, Some(view_ext(value)));
            assert_eq!(grant(&setup, &members, Role::Background, random).unwrap_err(), Code::InvalidObject);
        }
    }

    #[test]
    fn an_offer_naming_a_grant_is_refused_without_the_grant_and_in_rule_287s_order() {
        let random = &mut Counter(0);
        let setup = setup(random);
        let session = web_session();
        let ext = || Some(view_ext(Value::Bool(true)));
        let says = grant(&setup, &grant_members(&setup, &session, ext()), Role::Background, random).unwrap();
        let (_, offer) = web_offer(&setup, &says, &session, &session, random).unwrap();
        let refused = |head: &[u8], offer: &[u8], grant: Option<&[u8]>, now: u64, random: &mut Counter| {
            accept_under(&setup, head, offer, grant, now, random).map(|_| ()).unwrap_err()
        };
        // No grant passed: the session key is no key the extension knows.
        assert_eq!(refused(&setup.head, &offer, None, T0 + 1000, random), Code::UnknownKey);
        // Another account's head.
        let other = setup_with(40, random);
        assert_eq!(refused(&other.head, &offer, Some(&says), T0 + 1000, random), Code::WrongAccount);
        // A grant a stray key signed, one a web entry's key signed, and one whose body changed after it was signed.
        let stray = PrivateKey::from_bytes(&[88; 32]).unwrap();
        let members = grant_members(&setup, &session, ext());
        let signed_by = |key: &PrivateKey, random: &mut Counter| {
            let body = make::signed_body(ObjectType::Intent, &members, &kid_of(&key.public().unwrap()).unwrap()).unwrap();
            make::assemble(ObjectType::Intent, &body, &key.sign(&hash::signed_input(&body).unwrap(), random).unwrap()).unwrap()
        };
        let by_stray = signed_by(&stray, random);
        let (_, offer_stray) = web_offer(&setup, &by_stray, &session, &session, random).unwrap();
        assert_eq!(refused(&setup.head, &offer_stray, Some(&by_stray), T0 + 1000, random), Code::UnknownKey);
        let (web, passkey) = (PrivateKey::from_bytes(&[77; 32]).unwrap(), PrivateKey::from_bytes(&[78; 32]).unwrap());
        let head = head_with_web_entry(&setup, &web, &passkey, random);
        let by_web = signed_by(&web, random);
        let (_, offer_web) = web_offer(&setup, &by_web, &session, &session, random).unwrap();
        assert_eq!(refused(&head, &offer_web, Some(&by_web), T0 + 1000, random), Code::WrongKeyRole);
        let mut forged = says.clone();
        let at = forged.windows(16).position(|window| window == [5; 16]).unwrap();
        forged[at] ^= 1;
        let (_, offer_forged) = web_offer(&setup, &forged, &session, &session, random).unwrap();
        assert_eq!(refused(&setup.head, &offer_forged, Some(&forged), T0 + 1000, random), Code::BadSignature);
        // The grant has not begun, and has ended.
        assert_eq!(refused(&setup.head, &offer, Some(&says), T0 - 2 * 120_000, random), Code::NotYetValid);
        assert_eq!(refused(&setup.head, &offer, Some(&says), T0 + GRANT_LIFE, random), Code::Expired);
        // A grant other than the one the offer names.
        let mut again = grant_members(&setup, &session, ext());
        again = again.without(&["nonce"]).with("nonce", Value::bytes(&[6; 16])).unwrap();
        let another = grant(&setup, &again, Role::Background, random).unwrap();
        assert_eq!(refused(&setup.head, &offer, Some(&another), T0 + 1000, random), Code::WrongIntent);
        // An offer signed by a key other than the grant's session key: another key under its own id, and another key under the session key's.
        let thief = PrivateKey::from_bytes(&[55; 32]).unwrap();
        let (mut view, _, _) = View::begin(random, &setup.session.public().unwrap()).unwrap();
        let prepared = view.offer_prepare(&says, &session.public().unwrap(), &setup.account, VIEW, RUN, T0, T0 + 60_000, random).unwrap();
        assert_eq!(view.offer_finish(&thief.sign(&prepared.message, random).unwrap()).unwrap_err(), Code::BadSignature);
        let body = make::signed_body(
            ObjectType::ViewOffer,
            &Map::new()
                .with("account", Value::bytes(&setup.account))
                .unwrap()
                .with("view", Value::text(VIEW))
                .unwrap()
                .with("run", Value::text(RUN))
                .unwrap()
                .with("browser", Value::bytes(&kid_of(&setup.session.public().unwrap()).unwrap()))
                .unwrap()
                .with("pk", Value::bytes(&[3; 32]))
                .unwrap()
                .with(
                    "grant",
                    Value::bytes(
                        &hash::object_id(crate::cbor::decode(&says, says.len()).unwrap().as_map().unwrap().get("body").unwrap().as_bytes().unwrap()).unwrap(),
                    ),
                )
                .unwrap()
                .with("at", Value::Int(i64::try_from(T0).unwrap()))
                .unwrap()
                .with("exp", Value::Int(i64::try_from(T0 + 60_000).unwrap()))
                .unwrap()
                .with("nonce", Value::bytes(&[7; 16]))
                .unwrap(),
            &kid_of(&thief.public().unwrap()).unwrap(),
        )
        .unwrap();
        let by_thief = make::assemble(ObjectType::ViewOffer, &body, &thief.sign(&hash::signed_input(&body).unwrap(), random).unwrap()).unwrap();
        assert_eq!(refused(&setup.head, &by_thief, Some(&says), T0 + 1000, random), Code::UnknownKey);
        // Rule 208's checks that follow: another view, another run.
        let wrong_view = {
            let (mut view, _, _) = View::begin(random, &setup.session.public().unwrap()).unwrap();
            let prepared = view.offer_prepare(&says, &session.public().unwrap(), &setup.account, "view-2", RUN, T0, T0 + 60_000, random).unwrap();
            view.offer_finish(&session.sign(&prepared.message, random).unwrap()).unwrap()
        };
        assert_eq!(refused(&setup.head, &wrong_view, Some(&says), T0 + 1000, random), Code::WrongContext);
    }

    /// The account's second head with a web entry listed beside the phone (rule 246).
    fn head_with_web_entry(setup: &Setup, web: &PrivateKey, passkey: &PrivateKey, random: &mut Counter) -> Vec<u8> {
        let first = crate::cbor::decode(&setup.head, setup.head.len()).unwrap();
        let body_bytes = first.as_map().unwrap().get("body").unwrap().as_bytes().unwrap().to_vec();
        let body = crate::cbor::decode(&body_bytes, body_bytes.len()).unwrap();
        let body = body.as_map().unwrap();
        let mut devices = body.get("devices").and_then(Value::as_array).unwrap().to_vec();
        devices.push(web_entry(web, passkey, T0 + 3_600_000));
        let listing = Map::new()
            .with("seq", Value::Int(1))
            .unwrap()
            .with("account", Value::bytes(&setup.account))
            .unwrap()
            .with("prev", Value::bytes(&setup.account))
            .unwrap()
            .with("at", Value::Int(i64::try_from(T0 + 1).unwrap()))
            .unwrap()
            .with("devices", Value::Array(devices))
            .unwrap()
            .with("scopes", body.get("scopes").unwrap().clone())
            .unwrap();
        setup.device.sign_head(&listing, random).unwrap()
    }

    #[test]
    fn a_grant_signed_by_a_device_the_head_no_longer_lists_opens_no_view() {
        let random = &mut Counter(0);
        let setup = setup(random);
        let other = setup_with(60, random);
        let session = web_session();
        // The grant was signed by `other`'s phone for its own account; passed with our head it is another account's, and with a head of our
        // account that has dropped the signer's device it is an unknown key. The second is a head whose `devices` lists a different phone.
        let grant_by_other = {
            let members = grant_members(&setup, &session, Some(view_ext(Value::Bool(true))));
            let prepared = other.device.prepare(ObjectType::Intent, &members, Role::Background).unwrap();
            make::assemble(ObjectType::Intent, &prepared.body, &other.background.sign(&prepared.message, random).unwrap()).unwrap()
        };
        let (_, offer) = web_offer(&setup, &grant_by_other, &session, &session, random).unwrap();
        assert_eq!(accept_under(&setup, &setup.head, &offer, Some(&grant_by_other), T0 + 1000, random).map(|_| ()).unwrap_err(), Code::UnknownKey);
    }

    #[test]
    fn only_the_roles_that_may_sign_an_offer_may_sign_a_web_grant() {
        for (role, allowed) in [(Role::Background, true), (Role::Biometric, true), (Role::Passcode, true), (Role::Passkey, false)] {
            assert_eq!(super::role_may_sign_grant(role), allowed, "{role:?}");
        }
    }

    #[test]
    fn a_prepared_offer_is_the_only_thing_the_web_session_key_signs() {
        let random = &mut Counter(0);
        let setup = setup(random);
        let session = web_session();
        let says = grant(&setup, &grant_members(&setup, &session, Some(view_ext(Value::Bool(true)))), Role::Background, random).unwrap();
        let (mut view, _, _) = View::begin(random, &setup.session.public().unwrap()).unwrap();
        // Finishing before preparing, a grant naming another session key, another account, and a grant already past its end.
        assert_eq!(view.offer_finish(&[0; 64]).unwrap_err(), Code::Internal);
        let wrong = PrivateKey::from_bytes(&[44; 32]).unwrap().public().unwrap();
        assert_eq!(view.offer_prepare(&says, &wrong, &setup.account, VIEW, RUN, T0, T0 + 60_000, random).unwrap_err(), Code::UnknownKey);
        assert_eq!(view.offer_prepare(&says, &session.public().unwrap(), &[1; 32], VIEW, RUN, T0, T0 + 60_000, random).unwrap_err(), Code::WrongAccount);
        assert_eq!(
            view.offer_prepare(&says, &session.public().unwrap(), &setup.account, VIEW, RUN, T0 + GRANT_LIFE, T0 + GRANT_LIFE + 1000, random).unwrap_err(),
            Code::Expired
        );
        assert_eq!(
            view.offer_prepare(&says, &session.public().unwrap(), &setup.account, VIEW, RUN, T0, T0 + OFFER_LIFE + 1, random).unwrap_err(),
            Code::InvalidObject
        );
        // A prepared offer is finished once, and only with the session key's signature over its message.
        let prepared = view.offer_prepare(&says, &session.public().unwrap(), &setup.account, VIEW, RUN, T0, T0 + 60_000, random).unwrap();
        assert_eq!(view.offer_finish(&setup.session.sign(&prepared.message, random).unwrap()).unwrap_err(), Code::BadSignature);
        assert_eq!(view.offer_finish(&session.sign(&prepared.message, random).unwrap()).unwrap_err(), Code::Internal);
    }
}
