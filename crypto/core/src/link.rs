//! Epoch links (crypto objects spec, rules 290 to 292). A head that adds an epoch of a scope may carry, in its `ext` as `links`, the secret of
//! an older epoch of that scope padded with a key only the newer epoch's secret derives:
//! `link = s(scope, epoch) XOR HKDF(s(scope, to), T("sylo/v1/epoch-link", scope, epoch, to))`. So whoever holds the newer secret from a live
//! source also reads what is sealed to the older one, as if it had been re-wrapped (rule 40), and nothing is moved; the older secret never
//! yields the newer one. The take-in head turns every Sylo scope this way (rule 290), so what the home seals after it goes to secrets no
//! activation before the move held, while what moved in stays readable at home and, after a move back, in the cloud.
//!
//! The link carries no authentication of its own: the head is signed with the identity key, and a reader uses a derived secret only once the
//! last head lists that epoch with the key id the secret derives (rule 292), so a wrong link opens nothing.

use alloc::string::String;
use alloc::vec::Vec;

use crate::cbor::{Map, Value};
use crate::check::{MAX_U32, invalid, is_bundle_scope, is_bytes, is_int, members, scope_order_key, strictly_increasing, u32_of};
use crate::error::{Code, Result};
use crate::hash::{self, HASH_LEN, Tag};
use crate::secret::Secret;

/// The member of a head's `ext` that carries its links (rule 291).
pub const LINKS: &str = "links";
/// The most links one head carries: one for each epoch entry it may list (rule 55).
pub const MAX_LINKS: usize = 1024;
/// A link's length: a scope secret's (rule 27).
pub const LINK_LEN: usize = 32;

/// One epoch link of a head (rule 291): the secret of `epoch` of `scope`, padded with a key derived from the secret of `to`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EpochLink {
    /// The scope both epochs are of.
    pub scope: String,
    /// The older epoch, whose secret the link holds.
    pub epoch: u32,
    /// The newer epoch, whose secret opens the link.
    pub to: u32,
    /// The padded secret.
    pub link: [u8; LINK_LEN],
}

impl EpochLink {
    /// The link as a head's `links` lists it.
    ///
    /// # Errors
    /// [`Code::Internal`] only on a builder bug.
    pub fn to_value(&self) -> Result<Value> {
        Ok(Value::Map(
            Map::new()
                .with("scope", Value::text(&self.scope))?
                .with("epoch", Value::Int(i64::from(self.epoch)))?
                .with("to", Value::Int(i64::from(self.to)))?
                .with("link", Value::bytes(&self.link))?,
        ))
    }
}

/// The pad of a link from `to` back to `epoch` of `scope` (rules 10 and 291): HKDF of the newer secret, its `info` naming the scope and both
/// epochs, so no pad serves another scope or another pair of epochs.
fn pad(newer: &[u8], scope: &str, epoch: u32, to: u32) -> Result<Secret<HASH_LEN>> {
    hash::hkdf(newer, &hash::tagged(Tag::EpochLink, &[Value::text(scope), Value::Int(i64::from(epoch)), Value::Int(i64::from(to))])?)
}

fn xor(secret: &[u8], pad: &Secret<HASH_LEN>) -> Result<[u8; LINK_LEN]> {
    let secret: &[u8; LINK_LEN] = secret.try_into().map_err(|_| Code::Internal)?;
    let mut out = [0_u8; LINK_LEN];
    for ((out, secret), pad) in out.iter_mut().zip(secret).zip(pad.expose()) {
        *out = secret ^ pad;
    }
    Ok(out)
}

/// The link a device writes from `to` back to `epoch` of `scope`, given both secrets, which it derives from the ARK (rule 27).
///
/// # Errors
/// [`Code::Internal`] for an `epoch` not below `to`, or a secret that isn't 32 bytes (rule 20).
pub fn make(scope: &str, epoch: u32, to: u32, older: &[u8], newer: &[u8]) -> Result<EpochLink> {
    if epoch >= to || newer.len() != LINK_LEN {
        return Err(Code::Internal);
    }
    let link = xor(older, &pad(newer, scope, epoch, to)?)?;
    Ok(EpochLink { scope: String::from(scope), epoch, to, link })
}

/// The older epoch's secret a link holds, opened with the secret of its `to`. Unchecked: the caller compares the key id it derives with the
/// last head's entry for that epoch before it uses it (rule 292).
///
/// # Errors
/// [`Code::Internal`] for a secret that isn't 32 bytes (rule 20).
pub fn open(link: &EpochLink, newer: &[u8]) -> Result<Secret<LINK_LEN>> {
    if newer.len() != LINK_LEN {
        return Err(Code::Internal);
    }
    let pad = pad(newer, &link.scope, link.epoch, link.to)?;
    let mut secret = Secret::zeroed();
    for ((out, link), pad) in secret.expose_mut().iter_mut().zip(&link.link).zip(pad.expose()) {
        *out = link ^ pad;
    }
    Ok(secret)
}

/// Rule 291 on a head's `links` at decoding: 1 to 1024 maps of exactly `scope` (rule 64), `epoch`, `to` (each an epoch of rule 23, `epoch`
/// below `to`) and `link` (32 bytes), in scope order of their scope and `epoch`, no pair repeated, each of whose two epochs the same head
/// lists for that scope; never on the genesis. `scopes` is the head's own list, already checked.
pub(crate) fn check_links(head: &Map, scopes: &[Value]) -> Result<()> {
    let Some(links) = head.get("ext").and_then(Value::as_map).and_then(|ext| ext.get(LINKS)) else {
        return Ok(());
    };
    invalid(!is_int(head.get("seq"), 0, 0))?;
    let links = links.as_array().ok_or(Code::InvalidObject)?;
    invalid((1..=MAX_LINKS).contains(&links.len()))?;
    let listed = |scope: &str, epoch: i64| {
        scopes
            .iter()
            .filter_map(Value::as_map)
            .any(|entry| entry.get("scope").and_then(Value::as_text) == Some(scope) && entry.get("epoch").and_then(Value::as_int) == Some(epoch))
    };
    let mut order = Vec::with_capacity(links.len());
    for link in links {
        let link = link.as_map().ok_or(Code::InvalidObject)?;
        members(link, &["scope", "epoch", "to", "link"], &[])?;
        invalid(is_bundle_scope(link.get("scope")))?;
        invalid(is_int(link.get("epoch"), 1, MAX_U32) && is_int(link.get("to"), 1, MAX_U32) && is_bytes(link.get("link"), LINK_LEN))?;
        let scope = link.get("scope").and_then(Value::as_text).ok_or(Code::InvalidObject)?;
        let (epoch, to) = (link.get("epoch").and_then(Value::as_int).unwrap_or(0), link.get("to").and_then(Value::as_int).unwrap_or(0));
        invalid(epoch < to && listed(scope, epoch) && listed(scope, to))?;
        order.push(scope_order_key(scope, epoch));
    }
    invalid(strictly_increasing(&order))
}

/// The links of a checked head.
///
/// # Errors
/// [`Code::Internal`] if the head's `links` weren't checked.
pub(crate) fn links_of(head: &Map) -> Result<Vec<EpochLink>> {
    let Some(links) = head.get("ext").and_then(Value::as_map).and_then(|ext| ext.get(LINKS)).and_then(Value::as_array) else {
        return Ok(Vec::new());
    };
    links
        .iter()
        .map(|link| {
            let link = link.as_map().ok_or(Code::Internal)?;
            Ok(EpochLink {
                scope: String::from(link.get("scope").and_then(Value::as_text).ok_or(Code::Internal)?),
                epoch: u32_of(link, "epoch")?,
                to: u32_of(link, "to")?,
                link: link.get("link").and_then(Value::as_bytes).and_then(|bytes| bytes.try_into().ok()).ok_or(Code::Internal)?,
            })
        })
        .collect()
}
