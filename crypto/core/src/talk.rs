//! Talk: the keys of a person's chats with people (crypto objects spec, rules 371 to 376). A full device makes two secrets together, the talk
//! secret and the alert secret, for one account and one number. It keeps them in a vault record of the kind `talk`, inside a box sealed to the
//! epoch name `talk-box`, and publishes their three public keys in a talk card its identity key signs. Another person's devices check that
//! card against the account's line ([`crate::line`]) before they seal anything to it.
//!
//! The box is there because a web device holds the secrets of `vault` and may read any record of it: only a full device holds a secret of
//! `talk-box`, so a browser and the servers together open no chat. From change `web-talk` a browser the person gave their chats is handed the
//! talk secret alone, by a talk wrap (rule 389, [`crate::web_talk`]), and never the alert secret. Both secrets live in
//! [`crate::secret::Secret`]s and are wiped when dropped.

use alloc::string::String;
use alloc::vec::Vec;
use core::fmt;

use zeroize::Zeroizing;

use crate::cbor::{self, Map, Value};
use crate::chain::Chain;
use crate::check::{MAX_U32, TALK_BOX, array_of, bytes_of, check_ext, invalid, is_bytes, is_bytes_in, is_int, is_time, members, text_of, time_value, u32_of};
use crate::ed25519::{self, Seed};
use crate::envelope::{self, Authentication, Header};
use crate::error::{Code, Result};
use crate::hash::{self, HASH_LEN, KeyAlg, Tag, key_id};
use crate::kem::{self, KEM_X25519, Recipient};
use crate::keyring::current_epoch;
use crate::make::sign_object_of;
use crate::object::{self, ObjectType};
use crate::peers::{self, Handoffs, Pinned, Served};
use crate::random::Random;
use crate::root::Root;
use crate::secret::Secret;
use crate::sign::SigningKey;
use crate::vault_items;

/// The vault item kind of a talk record (rule 373).
pub const KIND: &str = "talk";
/// The longest a talk record's box may be (rule 373).
pub const BOX_LIMIT: usize = 1024;
/// The length of the talk secret and of the alert secret.
pub const SECRET_LEN: usize = 32;
/// The `type` of a box's payload (rule 373).
const PAYLOAD_TYPE: &str = "talk-keys";

/// The members of a talk record's item beyond the place's (rule 373).
pub(crate) const REQUIRED: [&str; 3] = ["rotations", "n", "box"];
const LABELS: [&str; 6] = ["kind", "item", "version", "at", "rotations", "n"];

/// Rule 373's members of a talk record's item, after the members every item has.
pub(crate) fn check_item(item: &Map) -> Result<()> {
    invalid(is_number(item) && is_bytes_in(item.get("box"), 1, BOX_LIMIT))
}

/// A talk record's labels (rule 373): its place and its number, never the box.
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

/// Rule 375's members of a talk card's body.
pub(crate) fn check_card(body: &Map) -> Result<()> {
    members(body, &["v", "type", "account", "rotations", "n", "pk", "spk", "apk", "at"], &["ext"])?;
    invalid(is_bytes(body.get("account"), HASH_LEN) && is_number(body) && is_time(body.get("at")))?;
    invalid(is_bytes(body.get("pk"), kem::PUBLIC_LEN) && is_bytes(body.get("spk"), ed25519::KEY_LEN) && is_bytes(body.get("apk"), kem::PUBLIC_LEN))?;
    check_ext(body)
}

/// The two members of rule 372's number.
pub(crate) fn is_number(map: &Map) -> bool {
    is_int(map.get("rotations"), 0, MAX_U32) && is_int(map.get("n"), 1, MAX_U32)
}

/// The number a pair of talk secrets belongs to (rule 372). A number is newer than another when it is greater here: `rotations` is compared
/// first, so whoever held a replaced ARK can't stay ahead of the person by signing a high `n`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub struct Number {
    /// How many rotation heads the account's chain holds.
    pub rotations: u32,
    /// From 1, counted from 1 again after each rotation.
    pub n: u32,
}

impl Number {
    pub(crate) fn of(map: &Map) -> Result<Self> {
        Ok(Self { rotations: u32_of(map, "rotations")?, n: u32_of(map, "n")? })
    }

    pub(crate) fn write(self, map: Map) -> Result<Map> {
        map.with("rotations", Value::Int(i64::from(self.rotations)))?.with("n", Value::Int(i64::from(self.n)))
    }
}

/// Whose talk card an object names (rules 378 and 381): an account and the number of one of its cards.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Holder {
    /// The account id.
    pub account: [u8; HASH_LEN],
    /// The card's number.
    pub number: Number,
}

impl Holder {
    pub(crate) fn of(map: &Map) -> Result<Self> {
        Ok(Self { account: array_of(map, "account")?, number: Number::of(map)? })
    }

    pub(crate) fn write(&self, map: Map) -> Result<Map> {
        self.number.write(map.with("account", Value::bytes(&self.account))?)
    }
}

/// The three public keys of a pair of talk secrets (rule 372), as a talk card names them.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Public {
    /// The talk recipient's: what a chat's secret is sealed to.
    pub pk: [u8; kem::PUBLIC_LEN],
    /// The talk signing key's: what the person's chat objects are signed with.
    pub spk: [u8; ed25519::KEY_LEN],
    /// The alert recipient's: what an alert is sealed to.
    pub apk: [u8; kem::PUBLIC_LEN],
}

impl Public {
    /// The two keys the talk secret alone gives.
    pub const fn talk(&self) -> TalkPublic {
        TalkPublic { pk: self.pk, spk: self.spk }
    }
}

/// The two public keys the talk secret alone gives (rule 372): what a web device, which never holds the alert secret, compares a card by
/// (rule 390).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TalkPublic {
    /// The talk recipient's.
    pub pk: [u8; kem::PUBLIC_LEN],
    /// The talk signing key's.
    pub spk: [u8; ed25519::KEY_LEN],
}

/// The talk secret and the alert secret of one account and number (rule 372), wiped when dropped. `Debug` shows the number alone.
///
/// A web device's keys (from change `web-talk`, rule 390) hold the talk secret alone: a talk wrap never carries the alert secret (rule 389). They
/// give `pk` and `spk` and no `apk`, and every call that needs the alert secret refuses them as its caller's misuse.
pub struct Keys {
    account: [u8; HASH_LEN],
    number: Number,
    talk: Secret<SECRET_LEN>,
    alert: Option<Secret<SECRET_LEN>>,
}

impl fmt::Debug for Keys {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Keys").field("number", &self.number).finish_non_exhaustive()
    }
}

impl Keys {
    /// The keys of two secrets this device or another of the account's made for `account` and `number`.
    ///
    /// # Errors
    /// [`Code::InvalidObject`] for an `n` of 0.
    pub(crate) fn new(account: [u8; HASH_LEN], number: Number, talk: Secret<SECRET_LEN>, alert: Secret<SECRET_LEN>) -> Result<Self> {
        invalid(number.n != 0)?;
        Ok(Self { account, number, talk, alert: Some(alert) })
    }

    /// A web device's keys of `account` and `number`: the talk secret a talk wrap gave, and no alert secret (rules 389 and 390).
    ///
    /// # Errors
    /// [`Code::InvalidObject`] for an `n` of 0.
    pub(crate) fn talk_only(account: [u8; HASH_LEN], number: Number, talk: Secret<SECRET_LEN>) -> Result<Self> {
        invalid(number.n != 0)?;
        Ok(Self { account, number, talk, alert: None })
    }

    /// Whether these are a web device's keys, with no alert secret (rule 390).
    pub const fn is_talk_only(&self) -> bool {
        self.alert.is_none()
    }

    /// The alert secret, which a web device's keys don't hold: [`Code::Internal`] for those, as the caller's misuse (rule 390).
    fn alert(&self) -> Result<&Secret<SECRET_LEN>> {
        self.alert.as_ref().ok_or(Code::Internal)
    }

    /// The talk secret, for a talk wrap ([`crate::web_talk`]) and a web device's seal at rest, and nothing else.
    pub(crate) fn talk_secret(&self) -> &Secret<SECRET_LEN> {
        &self.talk
    }

    /// The account the secrets belong to.
    pub(crate) const fn account(&self) -> &[u8; HASH_LEN] {
        &self.account
    }

    /// Two new secrets from `random`.
    fn draw(account: [u8; HASH_LEN], number: Number, random: &mut dyn Random) -> Result<Self> {
        let (mut talk, mut alert) = (Secret::zeroed(), Secret::zeroed());
        random.fill(talk.expose_mut())?;
        random.fill(alert.expose_mut())?;
        Self::new(account, number, talk, alert)
    }

    fn copy(&self) -> Result<Self> {
        Self::new(self.account, self.number, Secret::copy_from(self.talk.expose())?, Secret::copy_from(self.alert()?.expose())?)
    }

    /// The number the secrets belong to.
    pub const fn number(&self) -> Number {
        self.number
    }

    /// The account and the number the secrets belong to, as a chat's objects name their card.
    pub(crate) const fn holder(&self) -> Holder {
        Holder { account: self.account, number: self.number }
    }

    /// The three public keys (operation `derive_talk_keys`).
    ///
    /// # Errors
    /// [`Code::Internal`] for a web device's keys, which hold no alert secret and so give no `apk` (use [`Keys::talk_public`]), or if a
    /// derivation fails.
    pub fn public(&self) -> Result<Public> {
        let TalkPublic { pk, spk } = self.talk_public()?;
        Ok(Public { pk, spk, apk: *self.alert_key()?.recipient()?.public() })
    }

    /// The two public keys the talk secret alone gives (operation `derive_talk_keys` without `alert`, from change `web-talk`).
    ///
    /// # Errors
    /// [`Code::Internal`] only if a derivation fails.
    pub fn talk_public(&self) -> Result<TalkPublic> {
        Ok(TalkPublic { pk: *self.recipient()?.public(), spk: self.signing()?.public()? })
    }

    /// Whether `card` vouches for these keys (rules 374 and 390): its account and number, and its `pk` and `spk`; its `apk` too where these keys
    /// hold the alert secret. A web device's keys can't derive `apk`, and are compared without it.
    ///
    /// # Errors
    /// [`Code::Internal`] only if a derivation fails.
    pub fn fits(&self, card: &Card) -> Result<bool> {
        if card.holder() != self.holder() || card.public.talk() != self.talk_public()? {
            return Ok(false);
        }
        Ok(self.is_talk_only() || card.public.apk == *self.alert_key()?.recipient()?.public())
    }

    /// What opens this person's alerts, apart from the talk secret (rule 382).
    ///
    /// # Errors
    /// [`Code::Internal`] for a web device's keys, which never hold it (rule 390).
    pub(crate) fn alert_key(&self) -> Result<AlertKey> {
        Ok(AlertKey::new(self.account, self.number, Secret::copy_from(self.alert()?.expose())?))
    }

    /// The talk secret and the alert secret, as the vectors give them back, the second empty for a web device's keys. Tests only: no binding
    /// hands either to its caller.
    #[cfg(any(test, feature = "test-inputs"))]
    pub fn expose(&self) -> (&[u8], &[u8]) {
        (self.talk.expose(), self.alert.as_ref().map_or(&[][..], Secret::expose))
    }

    pub(crate) fn recipient(&self) -> Result<Recipient> {
        Recipient::derive(KEM_X25519.into(), self.derived(&self.talk, Tag::TalkSeal)?.expose())
    }

    pub(crate) fn signing(&self) -> Result<Seed> {
        Ok(Seed::from_secret(self.derived(&self.talk, Tag::TalkSign)?))
    }

    fn derived(&self, secret: &Secret<SECRET_LEN>, tag: Tag) -> Result<Secret<32>> {
        derived(&self.holder(), secret, tag)
    }

    /// The box's context and payload for the record `item` (rule 373).
    fn boxed(&self, item: &str) -> Result<(Map, Zeroizing<Vec<u8>>)> {
        let payload = Map::new()
            .with("v", Value::Int(1))?
            .with("type", Value::text(PAYLOAD_TYPE))?
            .with("talk", Value::bytes(self.talk.expose()))?
            .with("alert", Value::bytes(self.alert()?.expose()))?;
        Ok((box_context(&self.account, item, self.number)?, Zeroizing::new(cbor::encode(&Value::Map(payload))?)))
    }
}

/// `HKDF(secret, T(tag, account, rotations, n))`: the account and the number are in every derivation, so the same two secrets under another
/// account or number give other keys.
fn derived(of: &Holder, secret: &Secret<SECRET_LEN>, tag: Tag) -> Result<Secret<32>> {
    let items = [Value::bytes(&of.account), Value::Int(i64::from(of.number.rotations)), Value::Int(i64::from(of.number.n))];
    hash::hkdf(secret.expose(), &hash::tagged(tag, &items)?)
}

/// The alert secret of one account and number (rule 372), wiped when dropped: it opens that person's alerts (rule 382) and nothing else.
/// `Debug` shows whose it is alone.
pub struct AlertKey {
    of: Holder,
    secret: Secret<SECRET_LEN>,
}

impl fmt::Debug for AlertKey {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("AlertKey").field("number", &self.of.number).finish_non_exhaustive()
    }
}

impl AlertKey {
    pub(crate) const fn new(account: [u8; HASH_LEN], number: Number, secret: Secret<SECRET_LEN>) -> Self {
        Self { of: Holder { account, number }, secret }
    }

    /// The account and the number it belongs to.
    pub const fn holder(&self) -> Holder {
        self.of
    }

    /// The secret, for the item it is sealed in (`crate::alert_keys`) and nothing else.
    pub(crate) fn expose(&self) -> &[u8] {
        self.secret.expose()
    }

    /// The alert recipient (rule 372).
    pub(crate) fn recipient(&self) -> Result<Recipient> {
        Recipient::derive(KEM_X25519.into(), derived(&self.of, &self.secret, Tag::TalkAlert)?.expose())
    }
}

/// The context of a talk record's box (rule 373): the account, the record's id and the number, so a box moved into another record, or whose
/// record says another number, doesn't open.
fn box_context(account: &[u8], item: &str, number: Number) -> Result<Map> {
    number.write(Map::new().with("use", Value::text(TALK_BOX))?.with("account", Value::bytes(account))?.with("item", Value::text(item))?)
}

/// The box of `keys` for the record `item` (rule 373, operation `seal_talk`), sealed authenticated to the `talk-box` epoch whose secret is
/// `secret`, with the file key and HPKE's ephemeral seed given, as the vectors give them. Tests only (rule 17).
///
/// # Errors
/// As [`envelope::seal_with`].
#[cfg(any(test, feature = "test-inputs"))]
pub fn seal_box_with(secret: &[u8], item: &str, keys: &Keys, file_key: &[u8], ikm_e: &[u8]) -> Result<Vec<u8>> {
    let recipient = Recipient::derive(KEM_X25519.into(), secret)?;
    let (ctx, payload) = keys.boxed(item)?;
    envelope::seal_with(KEM_X25519.into(), recipient.public(), &ctx, &payload, Some(recipient.auth_key().expose()), file_key, ikm_e)
}

/// The box of `keys` for the record `item` (rule 373, operation `seal_talk`), sealed authenticated to the current epoch of `talk-box`. The
/// epoch's secret is checked against the head's entry first: an entry whose key this ARK doesn't give was planted, and a box sealed to it
/// would hand both secrets to whoever planted it.
fn seal_box(root: &Root, chain: &Chain, item: &str, keys: &Keys, now: u64, random: &mut dyn Random) -> Result<Vec<u8>> {
    let epoch = current_epoch(chain, TALK_BOX, now)?.epoch;
    let recipient = Recipient::derive(KEM_X25519.into(), root.checked_scope_secret(chain, TALK_BOX, epoch)?.expose())?;
    let (ctx, payload) = keys.boxed(item)?;
    envelope::seal(KEM_X25519.into(), recipient.public(), &ctx, &payload, Some(recipient.auth_key()), random)
}

/// The two secrets of a box's payload (rule 373), which holds exactly its four members.
fn unboxed(payload: &[u8]) -> Result<(Secret<SECRET_LEN>, Secret<SECRET_LEN>)> {
    let value = cbor::decode(payload, BOX_LIMIT).map_err(|_| Code::InvalidObject)?;
    let map = value.as_map().ok_or(Code::InvalidObject)?;
    members(map, &["v", "type", "talk", "alert"], &[])?;
    invalid(is_int(map.get("v"), 1, 1) && map.get("type").and_then(Value::as_text) == Some(PAYLOAD_TYPE))?;
    invalid(is_bytes(map.get("talk"), SECRET_LEN) && is_bytes(map.get("alert"), SECRET_LEN))?;
    Ok((Secret::copy_from(bytes_of(map, "talk")?)?, Secret::copy_from(bytes_of(map, "alert")?)?))
}

/// What a device makes to give its account new keys for chats ([`make`]): the vault record and the card, to send in that order.
#[derive(Debug)]
pub struct Made {
    /// The record's new id.
    pub item: String,
    /// Its version 1's envelope, sealed to the current `vault` epoch.
    pub envelope: Vec<u8>,
    /// The talk card of the same secrets.
    pub card: Vec<u8>,
    /// The secrets, held for the device that made them.
    pub keys: Keys,
}

/// New keys for the chats of the account whose ARK `root` holds, under the number `n` of the chain's count of rotations (rules 372 to 375):
/// two secrets from `random`, the vault record that keeps them and the card that publishes their keys, all at the device's clock `now`. They
/// are made in one act because a device signs a card only for secrets it made itself, in that same act (rule 374), so a record another party
/// planted never gets a card. The card's `head` is the `seq` of `chain`'s last head (rule 391): the device's verified chain.
///
/// # Errors
/// [`Code::KeyMismatch`] for an ARK that isn't the chain's current identity's, or a current `talk-box` entry whose key it doesn't give;
/// [`Code::InvalidObject`] for an `n` of 0; the chain's vault security codes, and [`Code::Internal`] before the vault is added;
/// [`Code::NoCurrentEpoch`] for an account that hasn't added the name `talk-box` (rule 371); then [`Root::seal_vault`]'s.
pub fn make(root: &Root, chain: &Chain, n: u32, now: u64, random: &mut dyn Random) -> Result<Made> {
    if root.identity()?.public()? != *chain.identity() {
        return Err(Code::KeyMismatch);
    }
    let keys = Keys::draw(*chain.account(), Number { rotations: chain.rotations(), n }, random)?;
    let item = vault_items::new_id(random)?;
    let envelope = seal_record(root, chain, &item, &keys, now, random)?;
    let card = make_card(root, &keys, Some(chain.seq()?), now, random)?;
    Ok(Made { item, envelope, card, keys })
}

/// Version 1 of the vault record `item` that keeps `keys` (rule 373), sealed to the current `vault` epoch.
fn seal_record(root: &Root, chain: &Chain, item: &str, keys: &Keys, now: u64, random: &mut dyn Random) -> Result<Vec<u8>> {
    let sealed = seal_box(root, chain, item, keys, now, random)?;
    let contents = keys.number.write(Map::new())?.with("box", Value::bytes(&sealed))?;
    root.seal_vault(chain, &vault_items::Record { kind: KIND, id: item, version: 1 }, &contents, now, random)
}

/// The next talk keys of an account, made by a rotation with its new ARK (rule 383). The device keeps them with that ARK until their record
/// and card are stored, so whatever stops it in between, it sends the same card again.
#[derive(Debug)]
pub(crate) struct Waiting {
    item: String,
    card: Vec<u8>,
    keys: Keys,
}

impl Waiting {
    /// The keys of number 1 after the rotation whose head is the last of `after`, and their card, signed by the identity of `root`, the ARK
    /// the rotation made.
    pub(crate) fn make(root: &Root, after: &Chain, at: u64, random: &mut dyn Random) -> Result<Self> {
        let keys = Keys::draw(*after.account(), Number { rotations: after.rotations(), n: 1 }, random)?;
        let card = make_card(root, &keys, Some(after.seq()?), at, random)?;
        verify_own_card(after, &card)?;
        Ok(Self { item: vault_items::new_id(random)?, card, keys })
    }

    /// The record and the card, once the rotation's head is in `chain`. The record is sealed anew at each call, under the one id.
    pub(crate) fn record(&self, root: &Root, chain: &Chain, now: u64, random: &mut dyn Random) -> Result<Made> {
        if root.identity()?.public()? != *chain.identity() {
            return Err(Code::KeyMismatch);
        }
        verify_own_card(chain, &self.card)?;
        let envelope = seal_record(root, chain, &self.item, &self.keys, now, random)?;
        Ok(Made { item: self.item.clone(), envelope, card: self.card.clone(), keys: self.keys.copy()? })
    }

    /// What the device's kept record says of them. The account and the number are the card's.
    pub(crate) fn to_map(&self) -> Result<Map> {
        let map = Map::new().with("item", Value::text(&self.item))?.with("card", Value::bytes(&self.card))?;
        map.with("talk", Value::bytes(self.keys.talk.expose()))?.with("alert", Value::bytes(self.keys.alert()?.expose()))
    }

    /// Reads [`Waiting::to_map`]'s form back: [`Code::InvalidObject`] for any other, and for secrets that aren't the card's.
    pub(crate) fn of_map(map: &Map) -> Result<Self> {
        members(map, &["item", "card", "talk", "alert"], &[])?;
        invalid(is_bytes(map.get("talk"), SECRET_LEN) && is_bytes(map.get("alert"), SECRET_LEN) && vault_items::is_id(map.get("item")))?;
        let card = bytes_of(map, "card").map_err(|_| Code::InvalidObject)?;
        let named = Unchecked::decode(card).map_err(|_| Code::InvalidObject)?.card;
        let keys = Keys::new(named.account, named.number, Secret::copy_from(bytes_of(map, "talk")?)?, Secret::copy_from(bytes_of(map, "alert")?)?)?;
        invalid(keys.public()? == named.public)?;
        Ok(Self { item: text_of(map, "item")?, card: card.to_vec(), keys })
    }
}

/// A version of a talk record the backend served.
#[derive(Debug, Clone, Copy)]
pub struct ServedRecord<'a> {
    /// The record's id.
    pub id: &'a str,
    /// The version the backend served.
    pub version: u64,
    /// The highest version of the record the device met, written or seen deleted.
    pub seen: Option<u64>,
    /// The version's envelope.
    pub envelope: &'a [u8],
}

/// The secrets a talk record keeps (rule 373, operation `open_talk`). That a record opens says nothing of who wrote it: a device uses one
/// only when its number and three public keys are those of a card its account's identity signed (rule 374).
///
/// # Errors
/// As [`Root::open_vault`] for the record; then, for its box, rule 48's codes for the header; rule 292's for its epoch:
/// [`Code::WrongRecipient`] for one of `talk-box` the last head doesn't list, whose listed key this ARK doesn't give, or that no link reaches,
/// and [`Code::KeyMismatch`] for one whose link opens to a secret that isn't the listed key's; then rule 41, authentication required;
/// [`Code::InvalidObject`] for a payload that isn't rule 373's, canonical CBOR or not.
pub fn open(root: &Root, chain: &Chain, served: &ServedRecord<'_>) -> Result<Keys> {
    let place = vault_items::Record { kind: KIND, id: served.id, version: served.version };
    let item = root.open_vault(chain, &place, served.seen, served.envelope)?;
    let (number, sealed) = (Number::of(&item)?, bytes_of(&item, "box")?);
    let header = Header::decode(sealed)?;
    let entry = chain
        .last()
        .scopes
        .iter()
        .filter(|entry| entry.scope == TALK_BOX && entry.kem == header.kem && entry.kem == KEM_X25519)
        .find(|entry| key_id(KeyAlg::Kem(entry.kem), &entry.pk).is_ok_and(|kid| kid == header.kid))
        .ok_or(Code::WrongRecipient)?;
    // An epoch from before a rotation is reached through the rotation head's link (rules 292 and 339).
    let secret = root.reading_secret(chain, entry)?;
    let ctx = box_context(chain.account(), served.id, number)?;
    let opened = envelope::open(secret.expose(), header.kem.into(), &ctx, Authentication::Required, sealed)?;
    let (talk, alert) = unboxed(&opened.plaintext)?;
    Keys::new(*chain.account(), number, talk, alert)
}

/// The talk card of `keys` (rule 375, operation `make_talk_card`), signed by the identity key of the ARK `root` holds. A device signs one only
/// for secrets it made itself, in that same act (rule 374), which is [`make`]: so this is the crate's own, for that and for the vectors. `head`
/// is the non-critical `ext.head` of rule 391, the `seq` of the newest head its maker verified: every card a device makes carries it, and only
/// the vectors' cards of change `talk` leave it out.
///
/// # Errors
/// [`Code::InvalidObject`] for a time past 2^53 - 1; [`Code::Internal`] for a web device's keys, which hold no alert secret.
pub(crate) fn make_card(root: &Root, keys: &Keys, head: Option<u32>, at: u64, random: &mut dyn Random) -> Result<Vec<u8>> {
    let public = keys.public()?;
    let mut members = keys
        .number
        .write(Map::new())?
        .with("account", Value::bytes(&keys.account))?
        .with("pk", Value::bytes(&public.pk))?
        .with("spk", Value::bytes(&public.spk))?
        .with("apk", Value::bytes(&public.apk))?
        .with("at", time_value(at)?)?;
    if let Some(head) = head {
        members = members.with("ext", Value::Map(Map::new().with(HEAD, Value::Int(i64::from(head)))?))?;
    }
    sign_object_of(ObjectType::TalkCard, &members, SigningKey::Ed25519(&root.identity()?), random)
}

/// The non-critical `ext` member of a talk card that names the newest head its maker verified (rule 391).
const HEAD: &str = "head";

/// A card's `head` (rule 391): its `ext.head` where that is an integer from 0 to 2^32 - 1, and 0 for a card without it. A verifier reads nothing of
/// it (rule 376), so one of another form refuses nothing: it counts as 0 too, which at worst turns the card once more.
fn head_of(body: &Map) -> u32 {
    let head = body.get("ext").and_then(Value::as_map).and_then(|ext| ext.get(HEAD)).and_then(Value::as_int);
    head.and_then(|head| u32::try_from(head).ok()).unwrap_or(0)
}

/// What a talk card that passed rule 376 says.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Card {
    /// The account id.
    pub account: [u8; HASH_LEN],
    /// The number its keys belong to.
    pub number: Number,
    /// Its three public keys.
    pub public: Public,
    /// The `seq` of the newest head its maker had verified (rule 391), 0 for a card without `ext.head`.
    pub head: u32,
}

impl Card {
    pub(crate) const fn holder(&self) -> Holder {
        Holder { account: self.account, number: self.number }
    }
}

/// A decoded talk card whose signature nobody checked yet.
pub(crate) struct Unchecked {
    pub(crate) card: Card,
    message: Vec<u8>,
    signature: [u8; ed25519::SIGNATURE_LEN],
}

impl Unchecked {
    /// Decodes a talk card as rule 48 says.
    pub(crate) fn decode(card: &[u8]) -> Result<Self> {
        let decoded = object::decode(ObjectType::TalkCard, card)?;
        let body = &decoded.map;
        let public = Public { pk: array_of(body, "pk")?, spk: array_of(body, "spk")?, apk: array_of(body, "apk")? };
        let card = Card { account: array_of(body, "account")?, number: Number::of(body)?, public, head: head_of(body) };
        Ok(Self { card, message: hash::signed_input(&decoded.body)?, signature: *decoded.signature()? })
    }

    /// Whether the key `identity` signed the card.
    pub(crate) fn is_signed_by(&self, identity: &[u8; ed25519::KEY_LEN]) -> bool {
        ed25519::verify(identity, &self.message, &self.signature)
    }

    /// Refuses a card that isn't `account`'s, or whose keys can't be verified with and sealed to.
    pub(crate) fn check_keys(&self, account: &[u8; HASH_LEN]) -> Result<()> {
        let Card { public, .. } = &self.card;
        if self.card.account != *account {
            return Err(Code::WrongAccount);
        }
        ed25519::PublicKey::parse(&public.spk)?;
        if kem::public_valid(&public.pk) && kem::public_valid(&public.apk) { Ok(()) } else { Err(Code::InvalidKey) }
    }

    /// What both of rule 376's checks do after decoding, in its order: the card is `account`'s; its keys can be verified with and sealed to;
    /// `identity` signed it, `old_identity` when one of `replaced` did; and it is of `rotations`, the count the identity now stands at.
    fn check<'a>(
        self,
        account: &[u8; HASH_LEN],
        identity: &[u8; ed25519::KEY_LEN],
        mut replaced: impl Iterator<Item = &'a [u8; ed25519::KEY_LEN]>,
        rotations: u32,
    ) -> Result<Card> {
        self.check_keys(account)?;
        if !self.is_signed_by(identity) {
            return Err(if replaced.any(|old| old != identity && self.is_signed_by(old)) { Code::OldIdentity } else { Code::BadSignature });
        }
        if self.card.number.rotations == rotations { Ok(self.card) } else { Err(Code::StaleCard) }
    }
}

/// Checks a talk card against its account's own chain (rule 376, operation `verify_own_talk_card`): the backend before it stores one, and the
/// account's devices before they use the record it matches (rule 374).
///
/// # Errors
/// Rule 48's codes for the card; then [`Code::WrongAccount`], [`Code::InvalidKey`], [`Code::OldIdentity`] or [`Code::BadSignature`], and
/// [`Code::StaleCard`] for a count of rotations that isn't the chain's.
pub fn verify_own_card(chain: &Chain, card: &[u8]) -> Result<Card> {
    Unchecked::decode(card)?.check(chain.account(), chain.identity(), chain.replaced_identities().iter(), chain.rotations())
}

/// What a device holds of a contact when it checks the contact's talk card ([`verify_card`]).
#[derive(Debug, Clone, Copy)]
pub struct Reader<'a> {
    /// What the pin the device signed for the contact says; `None` at first sight.
    pub pin: Option<&'a Pinned>,
    /// The id of the contact's line statement 0 as the device got it out of band, as [`peers::verify_person`] takes it.
    pub first_id: Option<&'a [u8]>,
    /// The contact's talk card the device holds: the one it checked last.
    pub held: Option<&'a [u8]>,
}

/// Checks a contact's talk card (rule 376, operation `verify_talk_card`): the contact's line as [`peers::verify_person`] checks it for a full
/// device, which alone holds talk secrets, then the card under the identity the line ends at, then against the card held. On any refusal but
/// [`Code::HeldBroken`] the device keeps the card it holds; on [`Code::CardConflict`] it seals nothing to that contact until a newer card passes.
///
/// # Errors
/// [`peers::verify_person`]'s for the line; rule 48's codes for the card; then [`Code::WrongAccount`], [`Code::InvalidKey`],
/// [`Code::OldIdentity`] or [`Code::BadSignature`], and [`Code::StaleCard`] for a count of rotations that isn't the last statement's; then,
/// with a card held, [`Code::HeldBroken`] for one that doesn't decode or isn't the contact's, [`Code::StaleCard`] for a number older than its,
/// and [`Code::CardConflict`] for its number and other bytes.
pub fn verify_card(contact: &[u8; HASH_LEN], served: &Served<'_>, reader: &Reader<'_>, card: &[u8]) -> Result<Card> {
    let walked = peers::walk(contact, served, reader.pin, reader.first_id, Handoffs::Followed)?;
    let checked = Unchecked::decode(card)?.check(contact, &walked.pinned.identity, walked.passed.iter(), walked.pinned.rotations)?;
    let Some(held) = reader.held else {
        return Ok(checked);
    };
    // A held card that can't be the contact's is told, never left out: without it nothing would stop an older card.
    let kept = Unchecked::decode(held).map_err(|_| Code::HeldBroken)?.card;
    if kept.account != *contact {
        return Err(Code::HeldBroken);
    }
    if checked.number < kept.number {
        return Err(Code::StaleCard);
    }
    if checked.number == kept.number && card != held { Err(Code::CardConflict) } else { Ok(checked) }
}

/// Whether the account's talk card is owed a turn (rule 391): `chain`, the account's own verified chain, holds a web entry that a head with a
/// `seq` at or after `newest`'s `head` listed and that its last head doesn't. That is a web device listed when the card was made, or after, that
/// has left since, removed, past its `until` or retired, whether or not it held talk secrets, which the chain doesn't say. A full device whose build
/// knows change `web-talk` then makes the next talk keys and card (`make`), so a head that dropped a browser and was signed by an older build is
/// turned by the next device of that change. A card with no `head` counts as 0.
///
/// A web entry's keys are listed while it is and never change in place (rule 251), so the entry left at the first head that stopped listing its
/// keys, and the head before that one listed it last.
///
/// # Errors
/// [`verify_own_card`]'s for `newest`.
pub fn turn_owed(chain: &Chain, newest: &[u8]) -> Result<bool> {
    let head = verify_own_card(chain, newest)?.head;
    let owed = chain
        .ever_known_keys()
        .iter()
        .filter(|key| key.is_web())
        .any(|key| chain.key_history(&key.kid).and_then(|history| history.unlisted).is_some_and(|unlisted| unlisted.seq.saturating_sub(1) >= head));
    Ok(owed)
}
