//! The unlock statement and resume proof (crypto objects spec, rules 295 and 296), over a chain that lists web entries: what the edge checks
//! before a vault connection may answer a sign-in. A web entry's passkey is its test device's passcode key, as `test_support` lists it.

use alloc::format;
use alloc::vec::Vec;

use crate::cbor::{Map, Value};
use crate::chain::{Chain, Verifier};
use crate::dev::DevDevice;
use crate::error::Code;
use crate::es256::PrivateKey;
use crate::hash::{self, HASH_LEN, KeyAlg, key_id, object_id, sha256};
use crate::kem::{KEM_X25519, Recipient};
use crate::object::{ObjectType, Role};
use crate::passkey::{self, Environment};
use crate::random::Random;
use crate::test_support::{Counter, T0, plans, web_entry};
use crate::web_unlock::{self, UNLOCK_LIFETIME, UNLOCK_SKEW, Unlocked};

const UP: u8 = 0x01;
const UV: u8 = 0x04;
const BE: u8 = 0x08;
/// A web entry lasts until a day after the genesis; the unlock tests run a minute in.
const UNTIL: u64 = T0 + 86_400_000;
const NOW: u64 = T0 + 60_000;
const ACTIVATION: [u8; HASH_LEN] = [0xA1; HASH_LEN];
const CHALLENGE: [u8; HASH_LEN] = [0xC7; HASH_LEN];

/// A full device, two web entries (`first` and `second`) and the chain that lists them, checking passkeys against staging's key page.
struct World {
    phone: DevDevice,
    first: DevDevice,
    second: DevDevice,
    chain: Chain,
}

/// `web_entry`'s entry with its own recipient: two entries listing one recipient key are refused (rule 246).
fn web_entry_for(device: &DevDevice, until: u64, recipient: u8) -> Value {
    let mut entry = web_entry(device, until).as_map().unwrap().without(&["recipient"]);
    let pk = Recipient::derive(KEM_X25519.into(), &[recipient; 32]).unwrap();
    entry
        .insert("recipient", Value::Map(Map::new().with("kem", Value::Int(i64::from(KEM_X25519))).unwrap().with("pk", Value::bytes(pk.public())).unwrap()))
        .unwrap();
    Value::Map(entry)
}

fn world() -> World {
    let random = &mut Counter(31);
    let (phone, first, second) = (DevDevice::generate(random).unwrap(), DevDevice::generate(random).unwrap(), DevDevice::generate(random).unwrap());
    let scopes: Vec<Value> = plans().iter().map(|plan| phone.epoch_entry(plan).unwrap()).collect();
    let mut devices = Vec::from([phone.device_entry().unwrap(), web_entry_for(&first, UNTIL, 1), web_entry_for(&second, UNTIL, 2)]);
    devices.sort_by_key(|entry| entry.as_map().and_then(|map| map.get("id")).and_then(Value::as_bytes).map(<[u8]>::to_vec));
    let members = Map::new()
        .with("at", Value::Int(i64::try_from(T0).unwrap()))
        .unwrap()
        .with("devices", Value::Array(devices))
        .unwrap()
        .with("scopes", Value::Array(scopes))
        .unwrap()
        .with("seq", Value::Int(0))
        .unwrap()
        .with("identity", Value::bytes(&phone.identity().unwrap().public().unwrap()))
        .unwrap();
    let head = phone.sign_head(&members, random).unwrap();
    let mut chain = Chain::verify(&[&head], Verifier::Development, None).unwrap();
    chain.set_environment(Some(Environment::STAGING));
    World { phone, first, second, chain }
}

fn passkey_kid(device: &DevDevice) -> [u8; HASH_LEN] {
    key_id(KeyAlg::Named("webauthn-es256"), &device.key(Role::Passcode).unwrap().public().unwrap()).unwrap()
}

fn background_kid(device: &DevDevice) -> [u8; HASH_LEN] {
    device.kid(Role::Background).unwrap()
}

/// The unlock key the key page makes for one unlock, and the account's id.
fn unlock_key() -> PrivateKey {
    PrivateKey::from_bytes(&[0x55; 32]).unwrap()
}

/// What the authenticator makes: `authenticatorData` for `rp_id` with `flags`, and `clientDataJSON` for `origin` over `body`'s challenge.
fn assertion(body: &[u8], rp_id: &str, origin: &str, flags: u8) -> (Vec<u8>, Vec<u8>) {
    let mut ad = sha256(rp_id.as_bytes()).to_vec();
    ad.push(flags);
    ad.extend_from_slice(&[0, 0, 0, 0]);
    let cd = format!(r#"{{"type":"webauthn.get","challenge":"{}","origin":"{origin}"}}"#, passkey::challenge(body).unwrap()).into_bytes();
    (ad, cd)
}

/// How a statement is made: the entry whose passkey signs it, the `device` and `by` it names, the page it was asked on, and its `at`.
#[derive(Clone)]
struct Statement<'a> {
    signer: &'a DevDevice,
    device: [u8; 16],
    by: [u8; HASH_LEN],
    rp_id: &'static str,
    origin: &'static str,
    flags: u8,
    at: u64,
}

impl<'a> Statement<'a> {
    fn of(signer: &'a DevDevice) -> Self {
        Self {
            signer,
            device: *signer.id(),
            by: passkey_kid(signer),
            rp_id: "keys.staging.sylo.im",
            origin: "https://keys.staging.sylo.im",
            flags: UP | UV,
            at: NOW,
        }
    }

    fn make(&self, world: &World) -> Vec<u8> {
        let account = *world.chain.account();
        let (body, challenge) = web_unlock::unlock_body(&account, &self.device, &self.by, &unlock_key().public().unwrap(), self.at).unwrap();
        assert_eq!(challenge, passkey::challenge(&body).unwrap());
        let (ad, cd) = assertion(&body, self.rp_id, self.origin, self.flags);
        let mut message = ad.clone();
        message.extend_from_slice(&sha256(&cd));
        let sig = self.signer.key(Role::Passcode).unwrap().sign_deterministic(&message).unwrap();
        web_unlock::unlock_statement(&body, &sig, &ad, &cd).unwrap()
    }
}

/// A resume proof over `statement` for a connection with this `aud` and `challenge`, signed by `key`.
fn resume_with(world: &World, statement: &[u8], aud: &[u8; HASH_LEN], challenge: &[u8; HASH_LEN], key: &PrivateKey) -> Vec<u8> {
    let (body, message) = web_unlock::resume_body(world.chain.account(), &object_id(&body_of(statement)).unwrap(), aud, challenge).unwrap();
    // The key page's WebCrypto gives any s; `resume_proof` makes it low.
    let sig = key.sign_deterministic(&message).unwrap();
    web_unlock::resume_proof(&body, &key.public().unwrap(), &sig).unwrap()
}

fn body_of(statement: &[u8]) -> Vec<u8> {
    crate::object::decode(ObjectType::WebUnlock, statement).unwrap().body.clone()
}

fn resume(world: &World, statement: &[u8]) -> Vec<u8> {
    resume_with(world, statement, &ACTIVATION, &CHALLENGE, &unlock_key())
}

fn check(world: &World, statement: &[u8], resume: &[u8], proved: &DevDevice, now: u64) -> Result<Unlocked, Code> {
    web_unlock::verify(&world.chain, statement, resume, proved.id(), &ACTIVATION, &CHALLENGE, now)
}

#[test]
fn a_statement_and_its_resume_proof_verify_and_say_the_flags_and_the_end() {
    let world = world();
    let statement = Statement { flags: UP | UV | BE, ..Statement::of(&world.first) }.make(&world);
    let unlocked = check(&world, &statement, &resume(&world, &statement), &world.first, NOW).unwrap();
    assert_eq!(unlocked.device, *world.first.id());
    assert_eq!(unlocked.id, object_id(&body_of(&statement)).unwrap());
    assert_eq!((unlocked.at, unlocked.until), (NOW, NOW + UNLOCK_LIFETIME));
    assert_eq!((unlocked.be, unlocked.bs), (true, false));
}

#[test]
fn unlock_statement_verifies_on_own_connection_only() {
    let world = world();
    let statement = Statement::of(&world.first).make(&world);
    let proof = resume(&world, &statement);
    // Another web entry's background key proved the connection, as a copied profile of that entry would: the first entry's passkey counts there
    // for nothing (rule 250).
    assert_eq!(check(&world, &statement, &proof, &world.second, NOW), Err(Code::WrongDevice));
    // A full device's proof is no web entry's either.
    assert_eq!(check(&world, &statement, &proof, &world.phone, NOW), Err(Code::WrongDevice));
    assert!(check(&world, &statement, &proof, &world.first, NOW).is_ok());
    // The statement names its own device: one naming the other entry while the first's passkey signs it is refused on either connection.
    let named_other = Statement { device: *world.second.id(), ..Statement::of(&world.first) }.make(&world);
    let proof = resume(&world, &named_other);
    assert_eq!(check(&world, &named_other, &proof, &world.second, NOW), Err(Code::WrongDevice));
    assert_eq!(check(&world, &named_other, &proof, &world.first, NOW), Err(Code::WrongDevice));
}

#[test]
fn unlock_signed_by_background_key_is_wrong_key_role() {
    let world = world();
    // The statement names the entry's background key, which a copied profile holds, and is signed by it.
    let statement = Statement { by: background_kid(&world.first), ..Statement::of(&world.first) }.make(&world);
    assert_eq!(check(&world, &statement, &resume(&world, &statement), &world.first, NOW), Err(Code::WrongKeyRole));
    // A full device's presence key is no passkey either.
    let phone = Statement { by: world.phone.kid(Role::Passcode).unwrap(), device: *world.phone.id(), ..Statement::of(&world.first) }.make(&world);
    assert_eq!(check(&world, &phone, &resume(&world, &phone), &world.phone, NOW), Err(Code::WrongKeyRole));
}

#[test]
fn unlock_from_a_key_the_chain_does_not_list_is_unknown_key_and_another_accounts_is_wrong_account() {
    let world = world();
    let statement = Statement { by: [0x99; HASH_LEN], ..Statement::of(&world.first) }.make(&world);
    assert_eq!(check(&world, &statement, &resume(&world, &statement), &world.first, NOW), Err(Code::UnknownKey));
    let other = Chain::verify(
        &[&{
            let random = &mut Counter(77);
            DevDevice::generate(random).unwrap().genesis(T0, &plans(), random).unwrap()
        }],
        Verifier::Development,
        None,
    )
    .unwrap();
    let statement = Statement::of(&world.first).make(&world);
    let proof = resume(&world, &statement);
    let refused = web_unlock::verify(&other, &statement, &proof, world.first.id(), &ACTIVATION, &CHALLENGE, NOW);
    assert_eq!(refused, Err(Code::WrongAccount));
}

#[test]
fn unlock_of_expired_web_entry_is_unknown_key() {
    let world = world();
    // Unlocked a second before the entry ends: fresh for 12 hours, and still no key once the entry's `until` has come.
    let statement = Statement { at: UNTIL - 1000, ..Statement::of(&world.first) }.make(&world);
    let proof = resume(&world, &statement);
    assert!(check(&world, &statement, &proof, &world.first, UNTIL - 1).is_ok());
    // At the entry's `until` its keys are no known keys (rule 251), however fresh the statement.
    assert_eq!(check(&world, &statement, &proof, &world.first, UNTIL), Err(Code::UnknownKey));
}

#[test]
fn unlock_from_app_origin_is_wrong_origin() {
    let world = world();
    let app = Statement { origin: "https://app.staging.sylo.im", ..Statement::of(&world.first) }.make(&world);
    assert_eq!(check(&world, &app, &resume(&world, &app), &world.first, NOW), Err(Code::WrongOrigin));
    let production = Statement { rp_id: "keys.sylo.im", origin: "https://keys.sylo.im", ..Statement::of(&world.first) }.make(&world);
    assert_eq!(check(&world, &production, &resume(&world, &production), &world.first, NOW), Err(Code::WrongOrigin));
    // A verifier with no environment takes no passkey's assertion (rule 249).
    let mut bare = world.chain.clone();
    bare.set_environment(None);
    let statement = Statement::of(&world.first).make(&world);
    let refused = web_unlock::verify(&bare, &statement, &resume(&world, &statement), world.first.id(), &ACTIVATION, &CHALLENGE, NOW);
    assert_eq!(refused, Err(Code::WrongOrigin));
}

#[test]
fn unlock_without_user_verification_is_not_verified() {
    let world = world();
    let statement = Statement { flags: UP, ..Statement::of(&world.first) }.make(&world);
    assert_eq!(check(&world, &statement, &resume(&world, &statement), &world.first, NOW), Err(Code::NotVerified));
}

#[test]
fn unlock_signed_by_another_passkey_is_bad_signature_and_the_plain_way_is_invalid_object() {
    let world = world();
    // The second entry's passkey signs a statement naming the first's.
    let other = Statement { signer: &world.second, ..Statement::of(&world.first) }.make(&world);
    assert_eq!(check(&world, &other, &resume(&world, &other), &world.first, NOW), Err(Code::BadSignature));
    // A rule 46 signature is no passkey's: the statement has no assertion, and rule 48 reads it as no statement.
    let account = *world.chain.account();
    let (body, _) = web_unlock::unlock_body(&account, world.first.id(), &passkey_kid(&world.first), &unlock_key().public().unwrap(), NOW).unwrap();
    let sig = world.first.key(Role::Passcode).unwrap().sign_deterministic(&hash::signed_input(&body).unwrap()).unwrap();
    let plain = crate::make::assemble(ObjectType::WebUnlock, &body, &sig).unwrap();
    assert_eq!(check(&world, &plain, &resume(&world, &plain), &world.first, NOW), Err(Code::InvalidObject));
}

#[test]
fn unlock_past_12h_is_expired() {
    let world = world();
    let statement = Statement::of(&world.first).make(&world);
    let proof = resume(&world, &statement);
    assert!(check(&world, &statement, &proof, &world.first, NOW + UNLOCK_LIFETIME - 1).is_ok());
    assert_eq!(check(&world, &statement, &proof, &world.first, NOW + UNLOCK_LIFETIME), Err(Code::Expired));
    assert_eq!(check(&world, &statement, &proof, &world.first, NOW + UNLOCK_LIFETIME + 1).err(), Some(Code::Expired));
}

#[test]
fn unlock_of_a_clock_ahead_by_more_than_5_minutes_is_expired() {
    let world = world();
    let ahead = Statement { at: NOW + UNLOCK_SKEW, ..Statement::of(&world.first) }.make(&world);
    assert!(check(&world, &ahead, &resume(&world, &ahead), &world.first, NOW).is_ok());
    let too_far = Statement { at: NOW + UNLOCK_SKEW + 1, ..Statement::of(&world.first) }.make(&world);
    assert_eq!(check(&world, &too_far, &resume(&world, &too_far), &world.first, NOW), Err(Code::Expired));
}

#[test]
fn unlock_resume_on_other_challenge_is_wrong_challenge() {
    let world = world();
    let statement = Statement::of(&world.first).make(&world);
    let proof = resume_with(&world, &statement, &ACTIVATION, &[0xC8; HASH_LEN], &unlock_key());
    assert_eq!(check(&world, &statement, &proof, &world.first, NOW), Err(Code::WrongChallenge));
}

#[test]
fn unlock_resume_on_other_audience_is_wrong_audience() {
    let world = world();
    let statement = Statement::of(&world.first).make(&world);
    let proof = resume_with(&world, &statement, &[0xA2; HASH_LEN], &CHALLENGE, &unlock_key());
    assert_eq!(check(&world, &statement, &proof, &world.first, NOW), Err(Code::WrongAudience));
}

#[test]
fn unlock_resume_by_other_key_is_bad_signature() {
    let world = world();
    let statement = Statement::of(&world.first).make(&world);
    // The passkey itself, or a background key, signing the resume: only the statement's own unlock key does.
    for other in [world.first.key(Role::Passcode).unwrap(), world.first.key(Role::Background).unwrap()] {
        let (body, message) = web_unlock::resume_body(world.chain.account(), &object_id(&body_of(&statement)).unwrap(), &ACTIVATION, &CHALLENGE).unwrap();
        let sig = other.sign_deterministic(&message).unwrap();
        let proof = crate::make::assemble(ObjectType::WebResume, &body, &sig).unwrap();
        assert_eq!(check(&world, &statement, &proof, &world.first, NOW), Err(Code::BadSignature));
        // And the finisher refuses to make one.
        assert_eq!(web_unlock::resume_proof(&body, &unlock_key().public().unwrap(), &sig), Err(Code::BadSignature));
    }
}

#[test]
fn unlock_resume_of_another_statement_or_account_is_refused() {
    let world = world();
    let statement = Statement::of(&world.first).make(&world);
    // A resume proof the same unlock key signed for an earlier statement does not carry over to a later one (a lock, then a new unlock).
    let later = Statement { at: NOW + 1, ..Statement::of(&world.first) }.make(&world);
    let proof = resume(&world, &later);
    assert_eq!(check(&world, &statement, &proof, &world.first, NOW + 1), Err(Code::UnknownKey));
    assert!(check(&world, &later, &proof, &world.first, NOW + 1).is_ok());
    let (body, message) = web_unlock::resume_body(&[0x44; HASH_LEN], &object_id(&body_of(&statement)).unwrap(), &ACTIVATION, &CHALLENGE).unwrap();
    let forged = web_unlock::resume_proof(&body, &unlock_key().public().unwrap(), &unlock_key().sign_deterministic(&message).unwrap()).unwrap();
    assert_eq!(check(&world, &statement, &forged, &world.first, NOW), Err(Code::WrongAccount));
}

#[test]
fn the_statement_is_refused_before_the_resume_proof_is_read() {
    let world = world();
    let statement = Statement { flags: UP, ..Statement::of(&world.first) }.make(&world);
    // Neither a missing nor a malformed resume proof is read once the statement is refused.
    assert_eq!(check(&world, &statement, b"", &world.first, NOW), Err(Code::NotVerified));
    let good = Statement::of(&world.first).make(&world);
    assert_eq!(check(&world, &good, b"", &world.first, NOW), Err(Code::Malformed));
    assert_eq!(check(&world, b"", &resume(&world, &good), &world.first, NOW), Err(Code::Malformed));
}

#[test]
fn the_makers_refuse_what_the_verifier_would() {
    let world = world();
    let account = *world.chain.account();
    let mut random = Counter(5);
    let mut off_curve = [0u8; 65];
    off_curve[0] = 0x04;
    random.fill(&mut off_curve[1..]).unwrap();
    assert_eq!(web_unlock::unlock_body(&account, world.first.id(), &passkey_kid(&world.first), &off_curve, NOW).err(), Some(Code::InvalidKey));
    let key = unlock_key().public().unwrap();
    assert_eq!(web_unlock::unlock_body(&account, world.first.id(), &passkey_kid(&world.first), &key, 1 << 54).err(), Some(Code::InvalidObject));
    let (body, _) = web_unlock::unlock_body(&account, world.first.id(), &passkey_kid(&world.first), &key, NOW).unwrap();
    // An assertion past rule 248's bounds is no statement.
    assert_eq!(web_unlock::unlock_statement(&body, &[1; 64], &[0; 36], b"{}").err(), Some(Code::InvalidObject));
    assert_eq!(web_unlock::unlock_statement(&body, &[0; 63], &[0; 37], b"{}").err(), Some(Code::BadSignature));
    // The statement the makers give verifies.
    let (ad, cd) = assertion(&body, "keys.staging.sylo.im", "https://keys.staging.sylo.im", UP | UV);
    let mut message = ad.clone();
    message.extend_from_slice(&sha256(&cd));
    let sig = world.first.key(Role::Passcode).unwrap().sign_deterministic(&message).unwrap();
    let statement = web_unlock::unlock_statement(&body, &sig, &ad, &cd).unwrap();
    assert!(check(&world, &statement, &resume(&world, &statement), &world.first, NOW).is_ok());
}

#[test]
fn a_reconnect_presents_the_same_statement_with_a_new_challenge_and_the_same_id() {
    let world = world();
    let statement = Statement::of(&world.first).make(&world);
    let first = check(&world, &statement, &resume(&world, &statement), &world.first, NOW).unwrap();
    // The page keeps the statement and its unlock key; the next connection gets a new challenge and a new proof.
    let next = [0xC8; HASH_LEN];
    let proof = resume_with(&world, &statement, &ACTIVATION, &next, &unlock_key());
    let again = web_unlock::verify(&world.chain, &statement, &proof, world.first.id(), &ACTIVATION, &next, NOW + 1_000).unwrap();
    assert_eq!(again, first);
    // The first connection's proof answers no other challenge.
    let old = resume(&world, &statement);
    assert_eq!(web_unlock::verify(&world.chain, &statement, &old, world.first.id(), &ACTIVATION, &next, NOW + 1_000), Err(Code::WrongChallenge));
}

#[test]
fn a_web_entrys_passkey_signs_a_lock_put_that_verifies_only_on_its_own_connection() {
    use crate::lock::{self, Named};
    use crate::verify::Taken;
    let world = world();
    let account = *world.chain.account();
    let bundle = world.chain.head().unwrap();
    let (lock_id, kid) = ([3u8; 16], [4u8; 16]);
    let named = Named { lock: &lock_id, kid: &kid, items: &["fa", "fb"] };
    let members = lock::put_members(&account, &bundle, world.first.id(), &named, NOW, NOW + 60_000).unwrap();
    let (body, challenge) = lock::web_body(ObjectType::LockPut, &members, &passkey_kid(&world.first)).unwrap();
    assert_eq!(challenge, passkey::challenge(&body).unwrap());
    let (ad, cd) = assertion(&body, "keys.staging.sylo.im", "https://keys.staging.sylo.im", UP | UV);
    let mut message = ad.clone();
    message.extend_from_slice(&sha256(&cd));
    let sig = world.first.key(Role::Passcode).unwrap().sign_deterministic(&message).unwrap();
    let statement = lock::web_statement(ObjectType::LockPut, &body, &sig, &ad, &cd).unwrap();
    assert!(lock::verify_put(&world.chain, &statement, NOW, Taken::Proved(*world.first.id()), &named).is_ok());
    assert_eq!(lock::verify_put(&world.chain, &statement, NOW, Taken::Unproved, &named).err(), Some(Code::WrongDevice));
    assert_eq!(lock::verify_put(&world.chain, &statement, NOW, Taken::Proved(*world.second.id()), &named).err(), Some(Code::WrongDevice));
    // Only a lock statement is made this way.
    assert!(lock::web_body(ObjectType::WebUnlock, &members, &passkey_kid(&world.first)).is_err());
}
