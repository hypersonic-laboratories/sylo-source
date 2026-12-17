//! An invite's keys, bound to its inviter, and the join proof a redeemer gives the inviter (people spec 1.6, rules 25 to 29 and 54). Each is
//! HKDF or HMAC with SHA-256 over a tagged input (crypto objects spec, rule 10) that names the inviter's account id and the invite's id, so a
//! link whose inviter was edited derives keys that match nothing: the backend finds no invite for its lookup key, its join proof fails at the
//! real inviter, and the cards it seals open for no one.
//!
//! From 1.6 the proof (`accept_proof`) binds the redeemer's first id too, so the inviter checks the redeemer's line against an id no server
//! chose; the 1.0 proof (`join_proof`) is kept for its vectors alone.
//!
//! The MAC key never leaves the core: only the core's tests and its vector runner (the `test-inputs` feature) can read it from
//! [`InviteKeys`], and the bindings hand out the lookup key and the lookup alone, making and checking a proof here. The contact key does leave
//! it: each side keeps it in its own sealed `contact` record (rule 59), and opens and seals cards with it here.

use hmac::{Hmac, KeyInit, Mac};
use sha2::Sha256;

use crate::cbor::Value;
use crate::error::{Code, Result};
use crate::hash::{self, HASH_LEN, Tag, sha256};
use crate::secret::Secret;

/// The length of an invite id: 16 random bytes the inviter's device makes (people spec, Terms).
pub const ID_LEN: usize = 16;
/// The length of an invite's secret: 32 random bytes the inviter's device makes (people spec, Terms).
pub const SECRET_LEN: usize = 32;
/// The length of an account id, the id of an account's genesis head (crypto objects spec, rule 56).
pub const ACCOUNT_LEN: usize = 32;
/// The length of a join proof, an HMAC-SHA-256 (people spec, rule 28).
pub const PROOF_LEN: usize = 32;

/// An invite's keys (people spec, rules 25 and 26). Each key is wiped when dropped.
#[derive(Debug)]
pub struct InviteKeys {
    lookup_key: Secret<HASH_LEN>,
    lookup: [u8; HASH_LEN],
    /// Kept only where [`InviteKeys::mac_key`] exists; elsewhere proofs derive it afresh inside [`join_proof`] and [`check_join_proof`].
    #[cfg(any(test, feature = "test-inputs"))]
    mac_key: Secret<HASH_LEN>,
}

impl InviteKeys {
    /// The lookup key: what a redeemer sends the backend to redeem the invite, and nothing else does (rule 19).
    pub fn lookup_key(&self) -> &[u8] {
        self.lookup_key.expose()
    }

    /// The lookup, the hash of the lookup key: what the inviter's device posts and the backend keeps (rule 17).
    pub const fn lookup(&self) -> &[u8; HASH_LEN] {
        &self.lookup
    }

    /// The MAC key a join proof is made with (rule 26). It never leaves the inviter's and the redeemer's devices and Sylos, so only the core's
    /// tests and the vector runner read it, and no other build has this method: a binding makes and checks proofs with [`join_proof`] and
    /// [`check_join_proof`].
    #[cfg(any(test, feature = "test-inputs"))]
    pub fn mac_key(&self) -> &[u8] {
        self.mac_key.expose()
    }
}

/// The invite's parts at their sizes: the secret 32 bytes, the inviter's account id 32 and the id 16, or `malformed_invite`.
fn parts<'a>(secret: &'a [u8], inviter: &'a [u8], invite: &'a [u8]) -> Result<(&'a [u8], &'a [u8], &'a [u8])> {
    if secret.len() != SECRET_LEN || inviter.len() != ACCOUNT_LEN || invite.len() != ID_LEN {
        return Err(Code::MalformedInvite);
    }
    Ok((secret, inviter, invite))
}

/// An account id, or a first id, at its size, or `malformed_invite`.
fn account(redeemer: &[u8]) -> Result<&[u8]> {
    if redeemer.len() == ACCOUNT_LEN { Ok(redeemer) } else { Err(Code::MalformedInvite) }
}

/// `HKDF(secret, T(tag, inviter, id))`: a key of the invite, bound to its inviter.
fn derive(tag: Tag, secret: &[u8], inviter: &[u8], invite: &[u8]) -> Result<Secret<HASH_LEN>> {
    hash::hkdf(secret, &hash::tagged(tag, &[Value::bytes(inviter), Value::bytes(invite)])?)
}

/// The MAC key, from parts already checked.
fn mac_key(secret: &[u8], inviter: &[u8], invite: &[u8]) -> Result<Secret<HASH_LEN>> {
    derive(Tag::InviteMac, secret, inviter, invite)
}

/// `HMAC(MAC key, T("sylo/v1/invite-join", inviter, id, redeemer))`, ready to give its tag or check one, from parts already checked.
fn proof_mac(secret: &[u8], inviter: &[u8], invite: &[u8], redeemer: &[u8]) -> Result<Hmac<Sha256>> {
    let key = mac_key(secret, inviter, invite)?;
    let message = hash::tagged(Tag::InviteJoin, &[Value::bytes(inviter), Value::bytes(invite), Value::bytes(redeemer)])?;
    let mut mac = <Hmac<Sha256> as KeyInit>::new_from_slice(key.expose()).map_err(|_| Code::Internal)?;
    mac.update(&message);
    Ok(mac)
}

/// `HMAC(MAC key, T("sylo/v1/invite-accept", inviter, id, redeemer, first))`, from parts already checked.
fn accept_mac(secret: &[u8], inviter: &[u8], invite: &[u8], redeemer: &[u8], first: &[u8]) -> Result<Hmac<Sha256>> {
    let key = mac_key(secret, inviter, invite)?;
    let message = hash::tagged(Tag::InviteAccept, &[Value::bytes(inviter), Value::bytes(invite), Value::bytes(redeemer), Value::bytes(first)])?;
    let mut mac = <Hmac<Sha256> as KeyInit>::new_from_slice(key.expose()).map_err(|_| Code::Internal)?;
    mac.update(&message);
    Ok(mac)
}

/// The operation `invite_keys` (rules 25 to 27): the lookup key `HKDF(secret, T("sylo/v1/invite-lookup", inviter, id))`, its lookup
/// `H(T("sylo/v1/invite-lookup-hash", lookup key))` and, in the core's tests and the vector build alone, the MAC key
/// `HKDF(secret, T("sylo/v1/invite-mac", inviter, id))`.
///
/// # Errors
/// [`Code::MalformedInvite`] for a secret, inviter or id of the wrong size.
pub fn keys(secret: &[u8], inviter: &[u8], invite: &[u8]) -> Result<InviteKeys> {
    let (secret, inviter, invite) = parts(secret, inviter, invite)?;
    let lookup_key = derive(Tag::InviteLookup, secret, inviter, invite)?;
    let lookup = sha256(&hash::tagged(Tag::InviteLookupHash, &[Value::bytes(lookup_key.expose())])?);
    Ok(InviteKeys {
        lookup_key,
        lookup,
        #[cfg(any(test, feature = "test-inputs"))]
        mac_key: mac_key(secret, inviter, invite)?,
    })
}

/// The operation `contact_key` (rule 54): `HKDF(secret, T("sylo/v1/contact-key", inviter, id))`, the key every card between the two
/// accounts linked through the invite is sealed under, the invite card included. Both sides derive it from the link's secret; the backend
/// never holds it.
///
/// # Errors
/// [`Code::MalformedInvite`] for a secret, inviter or id of the wrong size.
pub fn contact_key(secret: &[u8], inviter: &[u8], invite: &[u8]) -> Result<Secret<HASH_LEN>> {
    let (secret, inviter, invite) = parts(secret, inviter, invite)?;
    derive(Tag::ContactKey, secret, inviter, invite)
}

/// The operation `accept_proof` (rule 28, from 1.6): the proof the redeemer `redeemer`, whose own first id is `first`, gives the inviter,
/// made from the link it holds.
///
/// # Errors
/// [`Code::MalformedInvite`] for a secret, inviter, id, redeemer or first id of the wrong size.
pub fn accept_proof(secret: &[u8], inviter: &[u8], invite: &[u8], redeemer: &[u8], first: &[u8]) -> Result<[u8; PROOF_LEN]> {
    let (secret, inviter, invite) = parts(secret, inviter, invite)?;
    let tag = accept_mac(secret, inviter, invite, account(redeemer)?, account(first)?)?.finalize().into_bytes();
    let mut proof = [0u8; PROOF_LEN];
    proof.copy_from_slice(&tag);
    Ok(proof)
}

/// The operation `check_accept_proof` (rule 29, from 1.6): the inviter makes the proof again, from the secret it kept, its own account id,
/// the invite's id, and the redeemer and first id the redemption names, and compares it with `proof` in constant time. Only once it passes
/// does the inviter take that account and first id, which the backend handed it.
///
/// # Errors
/// [`Code::MalformedInvite`] for a secret, inviter, id, redeemer or first id of the wrong size, before `proof` is looked at; then
/// [`Code::BadJoinProof`] for a proof that isn't 32 bytes or doesn't verify.
pub fn check_accept_proof(secret: &[u8], inviter: &[u8], invite: &[u8], redeemer: &[u8], first: &[u8], proof: &[u8]) -> Result<()> {
    let (secret, inviter, invite) = parts(secret, inviter, invite)?;
    let (redeemer, first) = (account(redeemer)?, account(first)?);
    if proof.len() != PROOF_LEN {
        return Err(Code::BadJoinProof);
    }
    accept_mac(secret, inviter, invite, redeemer, first)?.verify_slice(proof).map_err(|_| Code::BadJoinProof)
}

/// The operation `join_proof` (rule 28, until 1.6; kept for its vectors alone): the proof the redeemer `redeemer` gives the inviter, made from the link it holds.
///
/// # Errors
/// [`Code::MalformedInvite`] for a secret, inviter, id or redeemer of the wrong size.
pub fn join_proof(secret: &[u8], inviter: &[u8], invite: &[u8], redeemer: &[u8]) -> Result<[u8; PROOF_LEN]> {
    let (secret, inviter, invite) = parts(secret, inviter, invite)?;
    let tag = proof_mac(secret, inviter, invite, account(redeemer)?)?.finalize().into_bytes();
    let mut proof = [0u8; PROOF_LEN];
    proof.copy_from_slice(&tag);
    Ok(proof)
}

/// The operation `check_join_proof` (rule 29, until 1.6; kept for its vectors alone): the inviter makes the proof again, from the secret it kept, its own account id, the invite's
/// id and the redeemer the redemption names, and compares it with `proof` in constant time.
///
/// # Errors
/// [`Code::MalformedInvite`] for a secret, inviter, id or redeemer of the wrong size, before `proof` is looked at; then [`Code::BadJoinProof`]
/// for a proof that isn't 32 bytes or doesn't verify.
pub fn check_join_proof(secret: &[u8], inviter: &[u8], invite: &[u8], redeemer: &[u8], proof: &[u8]) -> Result<()> {
    let (secret, inviter, invite) = parts(secret, inviter, invite)?;
    let redeemer = account(redeemer)?;
    if proof.len() != PROOF_LEN {
        return Err(Code::BadJoinProof);
    }
    proof_mac(secret, inviter, invite, redeemer)?.verify_slice(proof).map_err(|_| Code::BadJoinProof)
}
