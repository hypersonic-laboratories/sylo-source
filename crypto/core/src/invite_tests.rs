//! An invite's keys and join proof as the inviter's and the redeemer's devices use them (people spec 1.0, rules 25 to 29): a proof made from
//! the link checks at the inviter, and a link whose inviter was edited, another redeemer, another invite or a changed byte fails.

use alloc::format;
use alloc::vec::Vec;

use crate::cbor::Value;
use crate::error::Code;
use crate::hash::{self, Tag, sha256};
use crate::invite::{self, ACCOUNT_LEN, ID_LEN, PROOF_LEN, SECRET_LEN};

const SECRET: [u8; SECRET_LEN] = [0x5e; SECRET_LEN];
const INVITER: [u8; ACCOUNT_LEN] = [0x1a; ACCOUNT_LEN];
const ID: [u8; ID_LEN] = [0x1d; ID_LEN];
const REDEEMER: [u8; ACCOUNT_LEN] = [0x2b; ACCOUNT_LEN];

fn edited(bytes: &[u8], at: usize) -> Vec<u8> {
    let mut changed = bytes.to_vec();
    changed[at] ^= 0x01;
    changed
}

#[test]
fn a_proof_made_from_the_link_checks_at_the_inviter() {
    let proof = invite::join_proof(&SECRET, &INVITER, &ID, &REDEEMER).expect("a link's parts make a proof");
    assert_eq!(invite::check_join_proof(&SECRET, &INVITER, &ID, &REDEEMER, &proof), Ok(()));
    // The same inputs make the same proof: nothing random goes in.
    assert_eq!(invite::join_proof(&SECRET, &INVITER, &ID, &REDEEMER), Ok(proof));
}

#[test]
fn the_tags_are_the_ones_the_people_spec_reserves() {
    assert_eq!(Tag::InviteLookup.as_str(), "sylo/v1/invite-lookup");
    assert_eq!(Tag::InviteLookupHash.as_str(), "sylo/v1/invite-lookup-hash");
    assert_eq!(Tag::InviteMac.as_str(), "sylo/v1/invite-mac");
    assert_eq!(Tag::InviteJoin.as_str(), "sylo/v1/invite-join");
}

#[test]
fn the_lookup_is_the_hash_of_the_lookup_key_and_the_two_keys_differ() {
    let keys = invite::keys(&SECRET, &INVITER, &ID).expect("a link's parts derive keys");
    let hashed = sha256(&hash::tagged(Tag::InviteLookupHash, &[Value::bytes(keys.lookup_key())]).expect("a tagged input encodes"));
    assert_eq!(keys.lookup(), &hashed);
    assert_ne!(keys.lookup_key(), keys.mac_key());
    assert_ne!(keys.lookup_key(), keys.lookup().as_slice());
    let lookup_key = hash::hkdf(&SECRET, &hash::tagged(Tag::InviteLookup, &[Value::bytes(&INVITER), Value::bytes(&ID)]).expect("encodes")).expect("derives");
    assert_eq!(keys.lookup_key(), lookup_key.expose());
}

#[test]
fn an_edited_inviter_derives_other_keys_and_its_proof_fails_at_the_real_inviter() {
    let real = invite::keys(&SECRET, &INVITER, &ID).expect("the real link derives keys");
    for at in [0, ACCOUNT_LEN - 1] {
        let other = edited(&INVITER, at);
        let keys = invite::keys(&SECRET, &other, &ID).expect("an edited link reads all the same");
        // The backend finds no invite for its lookup key (rule 27), and no key of it is the real one's.
        assert_ne!(keys.lookup(), real.lookup());
        assert_ne!(keys.lookup_key(), real.lookup_key());
        assert_ne!(keys.mac_key(), real.mac_key());
        let proof = invite::join_proof(&SECRET, &other, &ID, &REDEEMER).expect("an edited link still makes a proof");
        assert_eq!(invite::check_join_proof(&SECRET, &INVITER, &ID, &REDEEMER, &proof), Err(Code::BadJoinProof), "inviter edited at byte {at}");
    }
}

#[test]
fn a_proof_checked_against_another_redeemer_invite_or_secret_fails() {
    let proof = invite::join_proof(&SECRET, &INVITER, &ID, &REDEEMER).expect("makes a proof");
    let other_redeemer = edited(&REDEEMER, 0);
    let other_id = edited(&ID, ID_LEN - 1);
    let other_secret = edited(&SECRET, 7);
    assert_eq!(invite::check_join_proof(&SECRET, &INVITER, &ID, &other_redeemer, &proof), Err(Code::BadJoinProof));
    assert_eq!(invite::check_join_proof(&SECRET, &INVITER, &other_id, &REDEEMER, &proof), Err(Code::BadJoinProof));
    assert_eq!(invite::check_join_proof(&other_secret, &INVITER, &ID, &REDEEMER, &proof), Err(Code::BadJoinProof));
    // The redeemer's account is in the proof: the server, holding no MAC key, can't move it to another account.
    assert_ne!(invite::join_proof(&SECRET, &INVITER, &ID, &other_redeemer), Ok(proof));
}

#[test]
fn every_changed_byte_and_every_other_length_of_a_proof_fails() {
    let proof = invite::join_proof(&SECRET, &INVITER, &ID, &REDEEMER).expect("makes a proof");
    for at in 0..PROOF_LEN {
        assert_eq!(invite::check_join_proof(&SECRET, &INVITER, &ID, &REDEEMER, &edited(&proof, at)), Err(Code::BadJoinProof), "byte {at}");
    }
    for length in [0, 1, PROOF_LEN - 1, PROOF_LEN + 1, 64] {
        let mut sized = proof.to_vec();
        sized.resize(length, 0);
        assert_eq!(invite::check_join_proof(&SECRET, &INVITER, &ID, &REDEEMER, &sized), Err(Code::BadJoinProof), "{length} bytes");
    }
    // A proof with the real one as its first 32 bytes is still the wrong size.
    let mut longer = proof.to_vec();
    longer.push(0);
    assert_eq!(invite::check_join_proof(&SECRET, &INVITER, &ID, &REDEEMER, &longer), Err(Code::BadJoinProof));
}

#[test]
fn a_part_of_the_wrong_size_is_malformed_in_every_operation_before_any_mac() {
    let proof = invite::join_proof(&SECRET, &INVITER, &ID, &REDEEMER).expect("makes a proof");
    let sizes = |right: usize| [0, right - 1, right + 1];
    for length in sizes(SECRET_LEN) {
        let secret = &[0x5e; 64][..length];
        assert_eq!(invite::keys(secret, &INVITER, &ID).map(|_| ()), Err(Code::MalformedInvite), "a secret of {length}");
        assert_eq!(invite::join_proof(secret, &INVITER, &ID, &REDEEMER), Err(Code::MalformedInvite));
        // A size is reported before the proof is looked at, whether the proof is right, wrong or of the wrong size itself.
        for mac in [&proof[..], &proof[..PROOF_LEN - 1], &[][..]] {
            assert_eq!(invite::check_join_proof(secret, &INVITER, &ID, &REDEEMER, mac), Err(Code::MalformedInvite));
        }
    }
    for length in sizes(ACCOUNT_LEN) {
        let account = &[0x1a; 64][..length];
        assert_eq!(invite::keys(&SECRET, account, &ID).map(|_| ()), Err(Code::MalformedInvite), "an inviter of {length}");
        assert_eq!(invite::join_proof(&SECRET, account, &ID, &REDEEMER), Err(Code::MalformedInvite));
        assert_eq!(invite::join_proof(&SECRET, &INVITER, &ID, account), Err(Code::MalformedInvite), "a redeemer of {length}");
        assert_eq!(invite::check_join_proof(&SECRET, account, &ID, &REDEEMER, &proof[..1]), Err(Code::MalformedInvite));
        assert_eq!(invite::check_join_proof(&SECRET, &INVITER, &ID, account, &proof[..1]), Err(Code::MalformedInvite));
    }
    for length in sizes(ID_LEN) {
        let id = &[0x1d; 64][..length];
        assert_eq!(invite::keys(&SECRET, &INVITER, id).map(|_| ()), Err(Code::MalformedInvite), "an id of {length}");
        assert_eq!(invite::join_proof(&SECRET, &INVITER, id, &REDEEMER), Err(Code::MalformedInvite));
        assert_eq!(invite::check_join_proof(&SECRET, &INVITER, id, &REDEEMER, &proof), Err(Code::MalformedInvite));
    }
}

#[test]
fn the_keys_debug_output_shows_no_key() {
    let keys = invite::keys(&SECRET, &INVITER, &ID).expect("derives keys");
    let shown = format!("{keys:?}");
    let listed = |bytes: &[u8]| bytes.iter().map(|byte| format!("{byte}")).collect::<Vec<_>>().join(", ");
    assert!(!shown.contains(&listed(keys.lookup_key())), "{shown}");
    assert!(!shown.contains(&listed(keys.mac_key())), "{shown}");
}

const FIRST: [u8; 32] = [0x3c; 32];

#[test]
fn an_accept_proof_binds_the_redeemers_first_id_and_checks_at_the_inviter() {
    let proof = invite::accept_proof(&SECRET, &INVITER, &ID, &REDEEMER, &FIRST).expect("a link's parts and a first id make a proof");
    assert_eq!(invite::check_accept_proof(&SECRET, &INVITER, &ID, &REDEEMER, &FIRST, &proof), Ok(()));
    assert_eq!(Tag::InviteAccept.as_str(), "sylo/v1/invite-accept");
    // A backend that names another first id, another redeemer, another invite or an edited inviter makes the proof fail.
    for (inviter, id, redeemer, first) in [
        (INVITER.to_vec(), ID.to_vec(), REDEEMER.to_vec(), edited(&FIRST, 0)),
        (INVITER.to_vec(), ID.to_vec(), edited(&REDEEMER, 31), FIRST.to_vec()),
        (INVITER.to_vec(), edited(&ID, 3), REDEEMER.to_vec(), FIRST.to_vec()),
        (edited(&INVITER, 0), ID.to_vec(), REDEEMER.to_vec(), FIRST.to_vec()),
    ] {
        assert_eq!(invite::check_accept_proof(&SECRET, &inviter, &id, &redeemer, &first, &proof), Err(Code::BadJoinProof));
    }
    assert_eq!(invite::check_accept_proof(&SECRET, &INVITER, &ID, &REDEEMER, &FIRST, &edited(&proof, 31)), Err(Code::BadJoinProof));
    assert_eq!(invite::check_accept_proof(&SECRET, &INVITER, &ID, &REDEEMER, &FIRST, &proof[..31]), Err(Code::BadJoinProof));
}

#[test]
fn neither_proof_passes_for_the_other() {
    let accept = invite::accept_proof(&SECRET, &INVITER, &ID, &REDEEMER, &FIRST).expect("makes");
    let join = invite::join_proof(&SECRET, &INVITER, &ID, &REDEEMER).expect("makes");
    assert_ne!(accept, join);
    assert_eq!(invite::check_accept_proof(&SECRET, &INVITER, &ID, &REDEEMER, &FIRST, &join), Err(Code::BadJoinProof));
    assert_eq!(invite::check_join_proof(&SECRET, &INVITER, &ID, &REDEEMER, &accept), Err(Code::BadJoinProof));
}

#[test]
fn a_part_of_the_wrong_size_is_refused_before_any_mac() {
    assert_eq!(invite::accept_proof(&SECRET, &INVITER, &ID, &REDEEMER, &FIRST[..31]), Err(Code::MalformedInvite));
    assert_eq!(invite::accept_proof(&SECRET, &INVITER, &ID, &REDEEMER[..31], &FIRST), Err(Code::MalformedInvite));
    // A first id of the wrong size is told before a proof of the wrong size.
    assert_eq!(invite::check_accept_proof(&SECRET, &INVITER, &ID, &REDEEMER, &[0x3c; 33], &[0; 31]), Err(Code::MalformedInvite));
    assert_eq!(invite::check_accept_proof(&SECRET[..31], &INVITER, &ID, &REDEEMER, &FIRST, &[0; 32]), Err(Code::MalformedInvite));
}

#[test]
fn the_contact_key_is_bound_to_the_inviter_and_the_id_and_is_neither_other_key() {
    let key = invite::contact_key(&SECRET, &INVITER, &ID).expect("a link's parts derive a contact key");
    let expected = hash::hkdf(&SECRET, &hash::tagged(Tag::ContactKey, &[Value::bytes(&INVITER), Value::bytes(&ID)]).expect("encodes")).expect("derives");
    assert_eq!(key.expose(), expected.expose());
    assert_eq!(Tag::ContactKey.as_str(), "sylo/v1/contact-key");
    let keys = invite::keys(&SECRET, &INVITER, &ID).expect("derives");
    assert_ne!(key.expose(), keys.lookup_key());
    assert_ne!(key.expose(), keys.mac_key());
    assert_ne!(key.expose(), invite::contact_key(&SECRET, &edited(&INVITER, 0), &ID).expect("derives").expose());
    assert_ne!(key.expose(), invite::contact_key(&SECRET, &INVITER, &edited(&ID, 0)).expect("derives").expose());
    assert_eq!(invite::contact_key(&SECRET, &INVITER, &ID[..15]).err(), Some(Code::MalformedInvite));
    assert_eq!(invite::contact_key(&SECRET[..31], &INVITER, &ID).err(), Some(Code::MalformedInvite));
    assert_eq!(format!("{key:?}"), "Secret<32>(..)", "a contact key's Debug shows none of it");
}
