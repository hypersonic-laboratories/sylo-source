//! The line (crypto objects spec, rules 356 to 358): a short chain of statements by an account's trusted signers that tells another account
//! which identity key the account has now and which signers may hand it on, without one bundle head. A first statement states the chain as
//! it stands; a `set` statement follows each change of the trusted set; a `rotate` statement, the handoff, follows each rotation. Each names
//! its number and the id of the one before, and is signed by a signer in the set of the one before, so none can be dropped, reordered or
//! made by whoever holds only the root key.
//!
//! This module holds a statement's decoding and its two checks (against the one before, and as a first statement), what a chain says for
//! its line after each head, the check of a line against its own chain, and what a device makes: a statement's members from its chain, and
//! a head held back until its statement is signed (rule 357).

use alloc::vec::Vec;
use core::fmt;

use crate::cbor::{Map, Value};
use crate::chain::Chain;
use crate::check::{
    MAX_U32, array_of, check_ext, invalid, is_bytes, is_int, is_time, members, optional_array_of, strictly_increasing, text_of, time_value, u32_of, u64_of,
};
use crate::ed25519;
use crate::error::{Code, Result};
use crate::es256;
use crate::hash::{self, HASH_LEN, KeyAlg, Tag, key_id};
use crate::make;
use crate::object::{self, ObjectType};
use crate::random::Random;
use crate::rotate::{self, TrustedSet};
use crate::sign::SigningKey;
use crate::verify::SKEW;

/// The most key ids a statement's `set` holds (rule 356): the committed recovery key's and 16 trusted `biometric` keys'.
pub const MAX_SET: usize = rotate::MAX_TRUSTED + 1;

/// How a line statement names a head without giving its id (rule 356): `H(T("sylo/v1/peer-line-head", id))`, with `id` the id of the
/// chain's newest rotation head, or the account id on a chain with none.
///
/// # Errors
/// [`Code::Internal`] only if the encoder fails.
pub fn head_name(id: &[u8; HASH_LEN]) -> Result<[u8; HASH_LEN]> {
    Ok(hash::sha256(&hash::tagged(Tag::PeerLineHead, &[Value::bytes(id)])?))
}

/// A statement's `key` (rule 356): a map of exactly `alg` and `pk`, the `pk` of its algorithm's size.
fn check_key(key: Option<&Value>) -> Result<()> {
    let key = key.and_then(Value::as_map).ok_or(Code::InvalidObject)?;
    members(key, &["alg", "pk"], &[])?;
    let sized = match key.get("alg").and_then(Value::as_text) {
        Some("es256") => key.get("pk").and_then(Value::as_bytes).is_some_and(|pk| pk.len() == es256::PUBLIC_LEN && pk.first() == Some(&0x04)),
        Some("ed25519") => is_bytes(key.get("pk"), ed25519::KEY_LEN),
        _ => false,
    };
    invalid(sized)
}

/// Rule 356's members of a line statement's body, and what it refuses when one is decoded: a `set` out of order or with a repeat, `first`
/// anywhere but number 0 or number 0 with another step, `was` on a step that isn't `rotate` or missing on one that is, `rotations` 0 with
/// a `head` that isn't the account's own name, a `pk` of the wrong size for its `alg`, and a number 0 whose `prev` isn't the account id.
pub(crate) fn check_statement(body: &Map) -> Result<()> {
    members(body, &["v", "type", "account", "n", "prev", "step", "rotations", "head", "identity", "floor", "set", "key", "at"], &["was", "ext"])?;
    invalid(["account", "prev", "head", "identity"].iter().all(|name| is_bytes(body.get(name), HASH_LEN)))?;
    invalid(["n", "rotations", "floor"].iter().all(|name| is_int(body.get(name), 0, MAX_U32)))?;
    invalid(body.get("was").is_none_or(|was| is_bytes(Some(was), ed25519::KEY_LEN)) && is_time(body.get("at")))?;
    let set = body.get("set").and_then(Value::as_array).ok_or(Code::InvalidObject)?;
    invalid(set.len() <= MAX_SET && set.iter().all(|kid| is_bytes(Some(kid), HASH_LEN)))?;
    invalid(strictly_increasing(&set.iter().filter_map(Value::as_bytes).collect::<Vec<_>>()))?;
    check_key(body.get("key"))?;
    let step = Step::named(body.get("step").and_then(Value::as_text).ok_or(Code::InvalidObject)?).ok_or(Code::InvalidObject)?;
    let first = is_int(body.get("n"), 0, 0);
    invalid((step == Step::First) == first && (step == Step::Rotate) == body.contains("was"))?;
    let account = array_of::<HASH_LEN>(body, "account")?;
    invalid(!first || array_of::<HASH_LEN>(body, "prev")? == account)?;
    invalid(!is_int(body.get("rotations"), 0, 0) || array_of::<HASH_LEN>(body, "head")? == head_name(&account)?)?;
    check_ext(body)
}

/// What a statement does (rule 356).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Step {
    /// Number 0 alone: the chain as it stood when the account began its line.
    First,
    /// A change of the trusted set.
    Set,
    /// A handoff: the statement a rotation makes.
    Rotate,
}

impl Step {
    /// The step's name, as its member writes it.
    pub const fn name(self) -> &'static str {
        match self {
            Self::First => "first",
            Self::Set => "set",
            Self::Rotate => "rotate",
        }
    }

    /// The step named `name`.
    pub fn named(name: &str) -> Option<Self> {
        [Self::First, Self::Set, Self::Rotate].into_iter().find(|step| step.name() == name)
    }
}

/// The public key that signs a statement (rule 356): a trusted `biometric` key, or the recovery signing key or, on a chain with no trusted
/// signer, the identity key.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Signer {
    /// An ES256 key: 65 bytes, uncompressed.
    Es256([u8; es256::PUBLIC_LEN]),
    /// An Ed25519 key.
    Ed25519([u8; ed25519::KEY_LEN]),
}

impl Signer {
    /// The signer of a private key the core holds.
    ///
    /// # Errors
    /// [`Code::Internal`] only if the library fails.
    pub fn of(key: SigningKey<'_>) -> Result<Self> {
        Ok(match key {
            SigningKey::Ed25519(seed) => Self::Ed25519(seed.public()?),
            SigningKey::Es256(private) => Self::Es256(private.public()?),
        })
    }

    /// The signer's key id (rule 12), computed with its algorithm's name.
    ///
    /// # Errors
    /// [`Code::Internal`] only if the encoder fails.
    pub fn kid(&self) -> Result<[u8; HASH_LEN]> {
        match self {
            Self::Es256(public) => key_id(KeyAlg::Named("es256"), public),
            Self::Ed25519(public) => key_id(KeyAlg::Named("ed25519"), public),
        }
    }

    /// The statement member `key`: a map of `alg` and `pk`.
    ///
    /// # Errors
    /// [`Code::Internal`] only on a builder bug.
    pub fn to_value(self) -> Result<Value> {
        let (alg, pk): (&str, &[u8]) = match &self {
            Self::Es256(public) => ("es256", public),
            Self::Ed25519(public) => ("ed25519", public),
        };
        Ok(Value::Map(Map::new().with("alg", Value::text(alg))?.with("pk", Value::bytes(pk))?))
    }

    fn from_checked(key: &Map) -> Result<Self> {
        match key.get("alg").and_then(Value::as_text) {
            Some("es256") => Ok(Self::Es256(array_of(key, "pk")?)),
            Some("ed25519") => Ok(Self::Ed25519(array_of(key, "pk")?)),
            _ => Err(Code::Internal),
        }
    }

    fn verifies(&self, message: &[u8], signature: &[u8; 64]) -> bool {
        match self {
            Self::Es256(public) => es256::verify(public, message, signature),
            Self::Ed25519(public) => ed25519::verify(public, message, signature),
        }
    }
}

/// What a statement says of the account (rule 356): the members a `set` step leaves but for `set`, and a chain states after each head.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Stated {
    /// The rotation heads the account's chain holds.
    pub rotations: u32,
    /// The name of the newest of them ([`head_name`]), or of the account id with none.
    pub head: [u8; HASH_LEN],
    /// The account's identity public key.
    pub identity: [u8; ed25519::KEY_LEN],
    /// The account's floor: the rotation epoch of its scope `peers`, or 0.
    pub floor: u32,
    /// The trusted set's key ids, in increasing order of their bytes.
    pub set: Vec<[u8; HASH_LEN]>,
}

/// A decoded line statement (rule 356).
#[derive(Clone, PartialEq, Eq)]
pub struct Statement {
    /// Its id (rule 11).
    pub id: [u8; HASH_LEN],
    /// The account id.
    pub account: [u8; HASH_LEN],
    /// Its number.
    pub n: u32,
    /// The id of statement `n - 1`; for number 0, the account id.
    pub prev: [u8; HASH_LEN],
    /// What it does.
    pub step: Step,
    /// What it says of the account.
    pub stated: Stated,
    /// On a handoff, the identity the rotation replaced.
    pub was: Option<[u8; ed25519::KEY_LEN]>,
    /// The public key that signs it.
    pub key: Signer,
    /// When it was signed, by the signer's clock.
    pub at: u64,
    message: Vec<u8>,
    signature: [u8; 64],
}

impl fmt::Debug for Statement {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Statement").field("id", &self.id).field("n", &self.n).field("step", &self.step).finish_non_exhaustive()
    }
}

/// The key ids of a checked `set`.
fn set_of(body: &Map) -> Result<Vec<[u8; HASH_LEN]>> {
    let set = body.get("set").and_then(Value::as_array).ok_or(Code::Internal)?;
    set.iter().map(|kid| kid.as_bytes().and_then(|kid| kid.try_into().ok()).ok_or(Code::Internal)).collect()
}

impl Statement {
    /// Decodes a line statement as rule 48 says. It checks no signature.
    ///
    /// # Errors
    /// The codes rule 48 refuses it with.
    pub fn decode(statement: &[u8]) -> Result<Self> {
        let decoded = object::decode(ObjectType::PeerLine, statement)?;
        let body = &decoded.map;
        let stated = Stated {
            rotations: u32_of(body, "rotations")?,
            head: array_of(body, "head")?,
            identity: array_of(body, "identity")?,
            floor: u32_of(body, "floor")?,
            set: set_of(body)?,
        };
        Ok(Self {
            id: decoded.id()?,
            account: array_of(body, "account")?,
            n: u32_of(body, "n")?,
            prev: array_of(body, "prev")?,
            step: Step::named(&text_of(body, "step")?).ok_or(Code::Internal)?,
            stated,
            was: optional_array_of(body, "was")?,
            key: Signer::from_checked(body.get("key").and_then(Value::as_map).ok_or(Code::Internal)?)?,
            at: u64_of(body, "at")?,
            message: hash::signed_input(&decoded.body)?,
            signature: *decoded.signature()?,
        })
    }

    fn check_signature(&self) -> Result<()> {
        if self.key.verifies(&self.message, &self.signature) { Ok(()) } else { Err(Code::BadSignature) }
    }

    /// Checks a first statement (rule 356): its signer in its own set, or, with an empty set, its identity key; then its signature.
    ///
    /// # Errors
    /// [`Code::LineBroken`] for a statement that isn't number 0; [`Code::UnknownKey`]; [`Code::BadSignature`].
    pub fn check_first(&self) -> Result<()> {
        if self.step != Step::First {
            return Err(Code::LineBroken);
        }
        let trusted = if self.stated.set.is_empty() { self.key == Signer::Ed25519(self.stated.identity) } else { self.stated.set.contains(&self.key.kid()?) };
        if !trusted {
            return Err(Code::UnknownKey);
        }
        self.check_signature()
    }

    /// Checks a statement against the one before it (rule 356): its place, what its step may change, its signer in the earlier
    /// statement's set, and its signature.
    ///
    /// # Errors
    /// [`Code::LineBroken`], [`Code::UnknownKey`] and [`Code::BadSignature`], in that order.
    pub fn check_next(&self, earlier: &Self) -> Result<()> {
        let (now, before) = (&self.stated, &earlier.stated);
        let follows = earlier.n.checked_add(1) == Some(self.n) && self.prev == earlier.id && self.account == earlier.account;
        let allowed = match self.step {
            Step::First => false,
            Step::Set => now.rotations == before.rotations && now.head == before.head && now.identity == before.identity && now.floor == before.floor,
            Step::Rotate => {
                before.rotations.checked_add(1) == Some(now.rotations)
                    && self.was == Some(before.identity)
                    && self.was != Some(now.identity)
                    && now.head != before.head
                    && now.floor >= before.floor
            }
        };
        if !follows || !allowed {
            return Err(Code::LineBroken);
        }
        if !before.set.contains(&self.key.kid()?) {
            return Err(Code::UnknownKey);
        }
        self.check_signature()
    }
}

/// The key ids of a trusted set (rule 331), as a statement's `set` holds them: the committed recovery key's and the trusted `biometric`
/// keys', in increasing order of their bytes.
pub(crate) fn trusted_kids(trusted: &TrustedSet) -> Result<Vec<[u8; HASH_LEN]>> {
    let mut set: Vec<[u8; HASH_LEN]> = trusted.keys().iter().map(|key| key.kid).collect();
    if let Some(recovery) = trusted.recovery() {
        set.push(rotate::recovery_kid(recovery)?);
    }
    set.sort_unstable();
    set.dedup();
    Ok(set)
}

/// What a chain says for its line after one of its heads (rule 358): the genesis, and each later head that changes the trusted set or
/// rotates. Between two of them the chain says the same.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Point {
    /// The `seq` of the head.
    pub seq: u32,
    /// Whether it is a rotation head.
    pub rotation: bool,
    /// The key id of the head's own trusted signer (rule 357): the one that signed its authority (on a rotation head, its rotate
    /// statement), or, on a head with no authority, its device-change statement. The genesis has none. It is the only signer whose `set`
    /// or `rotate` statement states this head.
    pub signer: Option<[u8; HASH_LEN]>,
    /// What the chain says from that head on.
    pub stated: Stated,
}

/// A line checked against its own chain (rule 358).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct OwnLine {
    /// The tip's number.
    pub n: u32,
    /// The tip's id.
    pub line: [u8; HASH_LEN],
    /// Whether a new first statement took the held line's place.
    pub replaced: bool,
}

/// Checks a line against the account's own chain (rule 358, operation `verify_own_line`): `held`, the whole line already held, from its
/// statement 0, and `new`, the statements that follow it. Every statement is checked against the one before it, or as a first statement,
/// and against the chain: statement 0 states what the chain said before the head its next statement states, each later statement states
/// the next head that changes the trusted set or rotates, a handoff only a rotation head, and the tip what the chain says after its last
/// head, so a line neither skips a head nor lags the chain. A `set` or `rotate` statement, held or new, is signed by the head's own trusted
/// signer ([`Point::signer`]), as the device that made it had to (rule 357): another signer of the set before, one the chain has since
/// replaced among them, states no head it didn't sign. Statement 0 is signed by any signer of the set it states.
///
/// A first statement among the new ones begins a line, whether or not one is held: it comes alone and states the chain's last head, so
/// only a signer the chain trusts now begins or restarts a line. Where a line is held it takes that line's place, and its `at` must be
/// after the held statement 0's, so no earlier first statement is brought back. A whole line is checked again as `held`, with no new
/// statement. Neither list holds more statements than the chain has heads. `now` is the clock of whoever stores the line, the backend's:
/// with it, a new first statement signed more than two minutes ahead is refused, so none is stored that no later one could replace.
///
/// # Errors
/// [`Code::TooLarge`] for more statements than the chain has heads; rule 48's codes for a statement; [`Code::WrongAccount`];
/// [`Code::StaleLine`] for no statement at all, or a new first statement that isn't later than the held one; [`Code::NotYetValid`] for
/// one signed past `now` and its skew; [`Code::LineBroken`],
/// [`Code::UnknownKey`] and [`Code::BadSignature`] as rule 356 says, and [`Code::LineBroken`] too for a line that doesn't begin at number
/// 0, or a first statement in `new` that is the held line's own; [`Code::LineMismatch`] for a statement that says something the chain
/// doesn't, and for a new first statement with a statement after it; [`Code::UnknownKey`] too for a `set` or `rotate` statement that
/// matches its head and that another signer than the head's own signed. Each statement is checked against its head in the line's order,
/// what it says before who signed it.
pub fn verify_own_line<H: AsRef<[u8]>, N: AsRef<[u8]>>(chain: &Chain, held: &[H], new: &[N], now: Option<u64>) -> Result<OwnLine> {
    // Each statement states a head of its own, so a line is never longer than its chain: refused before anything is decoded.
    let heads = chain.ids().len();
    if held.len() > heads || new.len() > heads {
        return Err(Code::TooLarge);
    }
    let held = held.iter().map(|statement| Statement::decode(statement.as_ref())).collect::<Result<Vec<_>>>()?;
    let new = new.iter().map(|statement| Statement::decode(statement.as_ref())).collect::<Result<Vec<_>>>()?;
    if held.iter().chain(&new).any(|statement| statement.account != *chain.account()) {
        return Err(Code::WrongAccount);
    }
    // A first statement among the new ones begins a line (rule 358, step 4).
    let begins = new.first().filter(|first| first.step == Step::First);
    let starts_over = begins.is_some() && !held.is_empty();
    let line: Vec<&Statement> = if begins.is_some() { new.iter().collect() } else { held.iter().chain(&new).collect() };
    line.first().ok_or(Code::StaleLine)?.check_first()?;
    for pair in line.windows(2) {
        if let [earlier, statement] = pair {
            statement.check_next(earlier)?;
        }
    }
    // The tip states the chain's last head, and each statement before it the head before: none is skipped, and none lags. A new first
    // statement comes alone, and so states the last head: with statements after it, it would state an earlier one, which a signer the
    // chain has since replaced could sign.
    let points = chain.line_points();
    let start = points.len().checked_sub(line.len()).filter(|_| begins.is_none() || line.len() == 1).ok_or(Code::LineMismatch)?;
    let stated = points.get(start..).ok_or(Code::Internal)?;
    for (statement, point) in line.iter().zip(stated) {
        // Statement 0 states the chain as it stood, whatever head made it so; a handoff states a rotation head, and a `set` any other.
        let kind = statement.step == Step::First || (statement.step == Step::Rotate) == point.rotation;
        if !kind || statement.stated != point.stated {
            return Err(Code::LineMismatch);
        }
        // A statement after number 0 is the head's own signer's: a signer of the set before that the chain has since replaced could
        // otherwise sign a whole line of its own, from a statement 0 at an earlier head on.
        if statement.step != Step::First && point.signer != Some(statement.key.kid()?) {
            return Err(Code::UnknownKey);
        }
    }
    // Step 4, once the statement has passed the steps before it. Where a line is held the new first statement starts it over, unless
    // it is that line's own statement 0, or no later than it.
    let kept = begins.zip(held.first());
    if kept.is_some_and(|(first, kept)| first.id == kept.id) {
        return Err(Code::LineBroken);
    }
    if kept.is_some_and(|(first, kept)| first.at <= kept.at) {
        return Err(Code::StaleLine);
    }
    // Whoever stores a line gives its clock: a first statement signed ahead of it, past the skew, would keep every later one from
    // replacing it, so it is refused.
    if begins.zip(now).is_some_and(|(first, now)| first.at > now.saturating_add(SKEW)) {
        return Err(Code::NotYetValid);
    }
    let tip = line.last().ok_or(Code::Internal)?;
    Ok(OwnLine { n: tip.n, line: tip.id, replaced: starts_over })
}

/// A statement's members but `v`, `type` and `key`, which its signer fills in.
fn members_of(account: &[u8; HASH_LEN], n: u32, prev: &[u8; HASH_LEN], step: Step, stated: &Stated, was: Option<&[u8; 32]>, at: u64) -> Result<Map> {
    let mut members = Map::new()
        .with("account", Value::bytes(account))?
        .with("n", Value::Int(i64::from(n)))?
        .with("prev", Value::bytes(prev))?
        .with("step", Value::text(step.name()))?
        .with("rotations", Value::Int(i64::from(stated.rotations)))?
        .with("head", Value::bytes(&stated.head))?
        .with("identity", Value::bytes(&stated.identity))?
        .with("floor", Value::Int(i64::from(stated.floor)))?
        .with("set", Value::Array(stated.set.iter().map(|kid| Value::bytes(kid)).collect()))?
        .with("at", time_value(at)?)?;
    if let Some(was) = was {
        members.insert("was", Value::bytes(was))?;
    }
    Ok(members)
}

/// The members of an account's first statement (rule 357), but `v`, `type` and `key`: the chain as it stands after its last head. A
/// trusted signer signs it, or the identity key on a chain with none. `replaces` is statement 0 of the line it starts over, when one is
/// held: the statement is then timed after that one, whatever the clock says. It must come from a line the device has just checked against
/// this chain ([`verify_own_line`]): nothing of it is verified here but that it is a statement 0 of this account.
///
/// # Errors
/// [`Code::InvalidObject`] for a time past 2^53 - 1, one after a `replaces` at that time among them; rule 48's codes for `replaces`,
/// [`Code::WrongAccount`] for another account's and [`Code::LineBroken`] for one that isn't a statement 0.
pub fn first_members(chain: &Chain, at: u64, replaces: Option<&[u8]>) -> Result<Map> {
    let point = chain.line_points().last().ok_or(Code::Internal)?;
    // A line is replaced only by a later first statement (rule 358, step 4): one made on a clock behind the held one's still follows it.
    let at = match replaces {
        Some(held) => {
            let held = Statement::decode(held)?;
            if held.account != *chain.account() {
                return Err(Code::WrongAccount);
            }
            if held.step != Step::First {
                return Err(Code::LineBroken);
            }
            at.max(held.at.saturating_add(1))
        }
        None => at,
    };
    members_of(chain.account(), 0, chain.account(), Step::First, &point.stated, None, at)
}

/// The members of the statement after `tip` that states the last head of `chain`, but `v`, `type` and `key` (rule 357): a handoff when
/// that head rotates, a `set` statement when it changes the trusted set.
///
/// # Errors
/// [`Code::LineMismatch`] when the last head does neither, so no statement states it; [`Code::InvalidObject`] for a line at its last
/// number or a time past 2^53 - 1.
pub fn next_members(chain: &Chain, tip: &Statement, at: u64) -> Result<Map> {
    let point = chain.line_points().last().filter(|point| point.seq != 0 && Ok(point.seq) == chain.seq()).ok_or(Code::LineMismatch)?;
    let n = tip.n.checked_add(1).ok_or(Code::InvalidObject)?;
    let (step, was) = if point.rotation { (Step::Rotate, Some(&tip.stated.identity)) } else { (Step::Set, None) };
    members_of(chain.account(), n, &tip.id, step, &point.stated, was, at)
}

/// A line statement of the members given, with `key` the signer's public key, signed in the core (operation `make_line_statement`): by
/// the recovery signing key, or by the identity key on a chain with no trusted signer. A `biometric` key signs through the platform
/// device's `prepare` and `finish`. Members that name a `key` must name this signer's.
///
/// # Errors
/// [`Code::KeyMismatch`] for members whose `key` is another's; the codes rule 48 refuses the statement with.
pub fn sign(members: &Map, key: SigningKey<'_>, random: &mut dyn Random) -> Result<Vec<u8>> {
    make::sign_object_of(ObjectType::PeerLine, &with_key(members, &Signer::of(key)?)?, key, random)
}

/// `members` with `key` the signer's public key: a line statement names no `by`, and shows the key that signs it.
///
/// # Errors
/// [`Code::KeyMismatch`] for members that name another key.
pub fn with_key(members: &Map, signer: &Signer) -> Result<Map> {
    let key = signer.to_value()?;
    if members.get("key").is_some_and(|named| *named != key) {
        return Err(Code::KeyMismatch);
    }
    members.without(&["key"]).with("key", key)
}

/// A head and the line statement that states it (rule 357): what a device posts in one request.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Made {
    /// The head.
    pub head: Vec<u8>,
    /// Its line statement.
    pub statement: Vec<u8>,
}

/// A head that changes the trusted set or rotates, on an account that has a line, held back until its line statement is signed (rule
/// 357): no head before its statement. Dropping it drops the head, and nothing changed.
pub struct Act {
    head: Vec<u8>,
    tip: Statement,
    members: Map,
    // The key id of the trusted signer that signed the head's authority, or its device-change statement: the one that signs the statement.
    signer: [u8; HASH_LEN],
}

impl fmt::Debug for Act {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        // Never the head it holds back.
        f.debug_struct("Act").field("tip", &self.tip.id).finish_non_exhaustive()
    }
}

impl Act {
    /// Holds `head`, the last head of `after`, with the members of the statement that states it: the one after `tip`, the tip of the
    /// account's line as it was true to the chain before that head ([`tip_of`], which checks the whole served line first, rule 358, so
    /// the device signs on no tip the chain doesn't bear out).
    ///
    /// # Errors
    /// [`Code::LineMismatch`] for a head that neither changes the trusted set nor rotates; [`Code::LineBroken`] for a handoff the tip
    /// can't be followed by, a floor below its own among them; [`Code::UnknownKey`] for a head whose own signer isn't in the tip's set.
    pub(crate) fn stating(after: &Chain, head: Vec<u8>, tip: Statement, at: u64) -> Result<Self> {
        let members = next_members(after, &tip, at)?;
        let point = after.line_points().last().ok_or(Code::Internal)?;
        if point.stated.floor < tip.stated.floor {
            return Err(Code::LineBroken);
        }
        // The same act: the statement is signed by the trusted signer that signed the head's authority, which comes first in `signers`,
        // or, on a head with none, its device-change statement (rule 357), as the chain records it for the head. It was trusted before the
        // head, so the tip's set holds it.
        let signer = point.signer.filter(|kid| tip.stated.set.contains(kid)).ok_or(Code::UnknownKey)?;
        Ok(Self { head, tip, members, signer })
    }

    /// The statement's members but `v`, `type` and `key`: what its signer signs, once it adds its own key.
    pub const fn members(&self) -> &Map {
        &self.members
    }

    /// The key id of the signer that signs the statement: the trusted signer that signed the head's authority, or its device-change
    /// statement.
    pub const fn signer(&self) -> &[u8; HASH_LEN] {
        &self.signer
    }

    /// Signs the statement in the core, with the recovery signing key, and gives the head with it.
    ///
    /// # Errors
    /// As [`sign`], then as [`Act::finish`].
    pub fn sign(self, key: SigningKey<'_>, random: &mut dyn Random) -> Result<Made> {
        let statement = sign(&self.members, key, random)?;
        self.finish(&statement)
    }

    /// Gives the head with its statement: `statement` must be the one this act asked for, signed by [`Act::signer`].
    ///
    /// # Errors
    /// Rule 48's codes for the statement; [`Code::LineMismatch`] for one that isn't this act's; [`Code::UnknownKey`] for one another
    /// key signed than the head's own trusted signer; [`Code::LineBroken`] and [`Code::BadSignature`] as rule 356 checks it against the
    /// tip.
    pub fn finish(self, statement: &[u8]) -> Result<Made> {
        let decoded = object::decode(ObjectType::PeerLine, statement)?;
        if decoded.map.without(&["v", "type", "key"]) != self.members {
            return Err(Code::LineMismatch);
        }
        let signed = Statement::decode(statement)?;
        if signed.key.kid()? != self.signer {
            return Err(Code::UnknownKey);
        }
        signed.check_next(&self.tip)?;
        Ok(Made { head: self.head, statement: statement.to_vec() })
    }
}

/// The tip of an account's line before a device makes the next statement: `line` is the whole line as the backend serves it, checked
/// against the chain as [`verify_own_line`] checks a held line, every signature included, so the next statement follows a line that is
/// true to the chain and hasn't lagged, and never a tip someone made up.
///
/// # Errors
/// As [`verify_own_line`].
pub(crate) fn tip_of<L: AsRef<[u8]>>(chain: &Chain, line: &[L]) -> Result<Statement> {
    let none: [&[u8]; 0] = [];
    verify_own_line(chain, line, &none, None)?;
    Statement::decode(line.last().ok_or(Code::StaleLine)?.as_ref())
}
