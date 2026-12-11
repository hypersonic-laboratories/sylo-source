//! A Remote grant (crypto objects spec, rules 308 and 309): a full device's signed yes or no to the person's computers serving Remote. Turning
//! it on loosens what a computer reads, so it is signed only with a presence key; turning it off tightens, and the background key may sign
//! that. A key of a web entry never signs one. A computer checks the newest grant it is given against the account's verified chain: the
//! grant says `on`, its `seq` is one more than the newest the signer had seen, and a computer takes only a higher `seq` than it holds, so a
//! replayed older grant never turns Remote back on after it was removed.

use crate::cbor::{MAX_INT, Map, Value};
use crate::chain::Chain;
use crate::check::{array_of, bytes_of, check_ext, invalid, is_bytes, is_int, is_time, members, u64_of};
use crate::error::{Code, Result};
use crate::hash::HASH_LEN;
use crate::object::{self, ObjectType};
use crate::verify::{self, KeyNeed, Row, SKEW, SignedBy};

/// Rule 308's members of a grant's body.
pub(crate) fn check_grant(body: &Map) -> Result<()> {
    members(body, &["v", "type", "account", "bundle", "by", "on", "seq", "nbf"], &["ext"])?;
    invalid(["account", "bundle", "by"].iter().all(|name| is_bytes(body.get(name), HASH_LEN)))?;
    invalid(body.get("on").and_then(Value::as_bool).is_some())?;
    invalid(is_int(body.get("seq"), 1, MAX_INT) && is_time(body.get("nbf")))?;
    check_ext(body)
}

/// What a grant says of Remote: on, which loosens what a computer reads and so needs a presence key, or off.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Switch {
    /// Remote on.
    On,
    /// Remote off.
    Off,
}

impl Switch {
    /// Whether this turns Remote on.
    pub const fn is_on(self) -> bool {
        matches!(self, Self::On)
    }
}

/// The members of a grant a device signs (rule 308), but `v`, `type` and `by`, which the signer fills in: the account, the newest head the
/// device verified, whether Remote is on, the `seq` (one more than the newest grant the device has seen, at least 1) and its clock. The
/// platform device's `prepare` and `finish` then sign them: a presence key for `on`, the background key too for off.
///
/// # Errors
/// [`Code::InvalidObject`] for a `seq` of 0 or past 2^53 - 1, or a time past 2^53 - 1.
pub fn grant_members(account: &[u8; HASH_LEN], bundle: &[u8; HASH_LEN], switch: Switch, seq: u64, nbf: u64) -> Result<Map> {
    let int = |value: u64| i64::try_from(value).ok().filter(|value| *value <= MAX_INT).ok_or(Code::InvalidObject);
    let seq = int(seq)?;
    invalid(seq >= 1)?;
    Map::new()
        .with("account", Value::bytes(account))?
        .with("bundle", Value::bytes(bundle))?
        .with("on", Value::Bool(switch.is_on()))?
        .with("seq", Value::Int(seq))?
        .with("nbf", Value::Int(int(nbf)?))
}

/// What a grant says, read with no check of who signed it (rule 309): enough for a relay to route and order it, never to act on it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DecodedGrant {
    /// The grant's id.
    pub id: [u8; HASH_LEN],
    /// The account it names.
    pub account: [u8; HASH_LEN],
    /// The head it names.
    pub bundle: [u8; HASH_LEN],
    /// Whether it turns Remote on.
    pub on: bool,
    /// Its sequence number.
    pub seq: u64,
    /// When the signer made it.
    pub nbf: u64,
    /// The key id of the key that signed it.
    pub signer: [u8; HASH_LEN],
}

/// Reads a grant as rule 48 says, with no signature check: the edge uses this to refuse another account's or an old `seq`, and the host uses
/// [`verify_grant`], never this, to act.
///
/// # Errors
/// Rule 48's codes.
pub fn decode_grant(grant: &[u8]) -> Result<DecodedGrant> {
    let decoded = object::decode(ObjectType::RemoteGrant, grant)?;
    let map = &decoded.map;
    Ok(DecodedGrant {
        id: decoded.id()?,
        account: array_of(map, "account")?,
        bundle: array_of(map, "bundle")?,
        on: map.get("on").and_then(Value::as_bool).ok_or(Code::InvalidObject)?,
        seq: u64_of(map, "seq")?,
        nbf: u64_of(map, "nbf")?,
        signer: array_of(map, "by")?,
    })
}

/// What a verified grant tells the host (rule 309).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VerifiedGrant {
    /// The grant's id.
    pub id: [u8; HASH_LEN],
    /// The device and key role that signed it.
    pub signed: SignedBy,
    /// Whether it turns Remote on.
    pub on: bool,
    /// Its sequence number, which the host keeps as the newest it took.
    pub seq: u64,
    /// When the signer made it.
    pub nbf: u64,
}

/// Where `bundle` stands in the chain: its `seq`, which is its place from the genesis (rule 65).
fn place(chain: &Chain, bundle: &[u8]) -> Option<usize> {
    chain.ids().iter().position(|id| id.as_slice() == bundle)
}

/// Checks a grant (rule 309) against the account's verified chain and what the host holds: `account` (the host's linked account), `last_seq`
/// (the `seq` of the newest grant the host took, 0 for none) and `now`.
///
/// The signer is a key some head of the chain listed, and the grant's `bundle` must be a head that still listed it, so a grant outlives its
/// signer's removal from later heads (the person removes Remote, or another device signs a newer grant) but not a signer a head had already
/// dropped when the grant claims to have been made.
///
/// # Errors
/// Rule 309's codes, in its order: rule 48's, [`Code::WrongAccount`], [`Code::UnknownBundleHead`], [`Code::UnknownKey`],
/// [`Code::WrongKeyRole`] (a key of a web entry, or a background key for `on`), [`Code::BadSignature`], [`Code::StaleItem`] for a `seq` not
/// above `last_seq`, [`Code::NotYetValid`].
pub fn verify_grant(chain: &Chain, grant: &[u8], account: &[u8; HASH_LEN], last_seq: u64, now: u64) -> Result<VerifiedGrant> {
    let decoded = object::decode(ObjectType::RemoteGrant, grant)?;
    let map = &decoded.map;
    if array_of::<HASH_LEN>(map, "account")? != *account || chain.account() != account {
        return Err(Code::WrongAccount);
    }
    let at = place(chain, bytes_of(map, "bundle")?).ok_or(Code::UnknownBundleHead)?;
    let key = chain.ever_known_key(bytes_of(map, "by")?).ok_or(Code::UnknownKey)?;
    let dropped_by = chain.key_history(&key.kid).and_then(|history| history.unlisted).and_then(|unlisted| usize::try_from(unlisted.seq).ok());
    if dropped_by.is_some_and(|dropped| at >= dropped) {
        return Err(Code::UnknownKey);
    }
    let on = map.get("on").and_then(Value::as_bool).ok_or(Code::InvalidObject)?;
    verify::check_role(key, Row::RemoteGrant, if on { KeyNeed::Presence } else { KeyNeed::Any })?;
    verify::check_signature(chain, key, &decoded)?;
    let (seq, nbf) = (u64_of(map, "seq")?, u64_of(map, "nbf")?);
    if seq <= last_seq {
        return Err(Code::StaleItem);
    }
    if now.saturating_add(SKEW) < nbf {
        return Err(Code::NotYetValid);
    }
    Ok(VerifiedGrant { id: decoded.id()?, signed: SignedBy { device: key.device, role: key.role }, on, seq, nbf })
}
