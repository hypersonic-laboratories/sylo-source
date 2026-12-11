//! Envelope framing at the chunk boundaries (rules 38 and 39), and your Sylo's re-wrap, which takes only what it could read (backend API
//! spec, rules 34 and 53).

use alloc::string::String;
use alloc::vec;
use alloc::vec::Vec;

use crate::cbor::{Map, Value};
use crate::chain::{Chain, Verifier};
use crate::check::ScopeEpoch;
use crate::dev::{DevDevice, EpochPlan};
use crate::envelope::{self, Authentication, Header};
use crate::error::Code;
use crate::kem::{KEM_X25519, Recipient};
use crate::keyring::{Keyring, Source, seal_to_current};
use crate::keys::Activation;
use crate::object::{CHUNK_TAG_LEN, ObjectType, Role, SEALED_CHUNK, payload_framing_valid};
use crate::secret::Secret;
use crate::test_support::{Counter, T0};
use crate::unlock_log::record_context;
use crate::verify;

const CHUNK: usize = 65_536;

#[test]
fn a_payload_of_whole_pieces_is_valid_however_many_there_are() {
    let tag = CHUNK_TAG_LEN;
    for (len, valid) in [
        (tag - 1, false),
        (tag, true),
        (SEALED_CHUNK, true),
        (SEALED_CHUNK + tag, false),
        (SEALED_CHUNK + tag + 1, true),
        (2 * SEALED_CHUNK, true),
        (2 * SEALED_CHUNK + tag, false),
        (3 * SEALED_CHUNK, true),
    ] {
        assert_eq!(payload_framing_valid(len), valid, "a payload of {len} bytes");
    }
}

#[test]
fn a_plaintext_at_every_chunk_boundary_seals_to_its_one_framing_and_opens() {
    let random = &mut Counter(1);
    let recipient = Recipient::derive(KEM_X25519.into(), &[7; 32]).unwrap();
    let ctx = record_context("core", "memory", "m1", 1).unwrap();
    for len in [0, 1, CHUNK - 1, CHUNK, CHUNK + 1, 2 * CHUNK - 1, 2 * CHUNK, 2 * CHUNK + 1, 3 * CHUNK] {
        let plaintext: Vec<u8> = (0..len).map(|index| u8::try_from(index % 251).unwrap()).collect();
        let sealed = envelope::seal(KEM_X25519.into(), recipient.public(), &ctx, &plaintext, Some(recipient.auth_key()), random).unwrap();
        let header_len = Header::decode(&sealed).unwrap().len;
        let chunks = len.div_ceil(CHUNK).max(1);
        assert_eq!(sealed.len() - header_len, len + chunks * CHUNK_TAG_LEN, "the payload of {len} bytes of plaintext");
        let opened = envelope::open_with(&recipient, KEM_X25519.into(), &ctx, Authentication::Required, &sealed).unwrap();
        assert_eq!(opened.plaintext.as_slice(), plaintext.as_slice(), "{len} bytes of plaintext");
    }
}

fn scope_epoch(scope: &str, epoch: u32) -> Value {
    ScopeEpoch { scope: String::from(scope), epoch }.to_value().unwrap()
}

#[test]
fn your_sylo_re_wraps_an_authenticated_envelope_and_refuses_one_it_could_not_read() {
    let random = &mut Counter(2);
    let device = DevDevice::generate(random).unwrap();
    let later = T0 + 1_000;
    let plans = vec![EpochPlan { scope: String::from("core"), epoch: 1, from: T0 }, EpochPlan { scope: String::from("core"), epoch: 2, from: later }];
    let genesis = device.genesis(T0, &plans, random).unwrap();
    let chain = Chain::verify(&[&genesis], Verifier::Development, None).unwrap();
    let activation = Activation::generate(random).unwrap();
    let mut nonce = [0u8; 16];
    crate::random::Random::fill(random, &mut nonce).unwrap();
    let members = Map::new()
        .with("kind", Value::text("session"))
        .unwrap()
        .with("account", Value::bytes(chain.account()))
        .unwrap()
        .with("bundle", Value::bytes(&chain.head().unwrap()))
        .unwrap()
        .with("scopes", Value::Array(vec![scope_epoch("core", 1), scope_epoch("core", 2)]))
        .unwrap()
        .with("nbf", Value::Int(i64::try_from(T0).unwrap()))
        .unwrap()
        .with("exp", Value::Int(i64::try_from(T0 + 3_600_000).unwrap()))
        .unwrap()
        .with("nonce", Value::bytes(&nonce))
        .unwrap()
        .with("reads", Value::Int(10))
        .unwrap()
        .with("aud", Value::bytes(activation.id()))
        .unwrap();
    let intent = device.sign(ObjectType::Intent, &members, Role::Background, random).unwrap();
    let sealed = device.seal_intent_keys(activation.key_object(), &intent, random).unwrap();
    let (verified, keys) = verify::open_intent_keys(&chain, &intent, T0 + 1, &activation, &sealed).unwrap();
    let mut keyring = Keyring::default();
    keyring.add(keys, &Source::of(&verified.id, &verified.body, None, None).unwrap()).unwrap();

    let ctx = record_context("core", "memory", "m1", 1).unwrap();
    let record = keyring.seal(&chain, "core", &ctx, b"old", T0 + 1, random).unwrap();
    let moved = keyring.rewrap(&chain, "core", &ctx, &record, later + 1, random).unwrap().unwrap();
    assert_eq!(keyring.open(&chain, "core", &ctx, &moved, later + 1).unwrap().plaintext.as_slice(), b"old");
    assert_eq!(keyring.rewrap(&chain, "core", &ctx, &moved, later + 1, random).unwrap(), None);

    let planted = seal_to_current(&chain, "core", &ctx, b"planted", T0 + 1, random).unwrap();
    assert_eq!(keyring.open(&chain, "core", &ctx, &planted, later + 1).err(), Some(Code::NotAuthenticated));
    assert_eq!(keyring.rewrap(&chain, "core", &ctx, &planted, later + 1, random).err(), Some(Code::NotAuthenticated));
    // One already in the current epoch is refused too, not passed as needing no re-wrap.
    let current = seal_to_current(&chain, "core", &ctx, b"planted", later + 1, random).unwrap();
    assert_eq!(keyring.rewrap(&chain, "core", &ctx, &current, later + 1, random).err(), Some(Code::NotAuthenticated));
}

// Scope wraps (rule 256).

/// An account whose full device lists a web entry beside it, `core`, `conversation`, `files` and `vault` at epoch 1: the full device, the
/// browser (its background key signs the retire, its recipient secret is `web_recipient(0)`), and the chain.
pub(crate) fn web_account(random: &mut dyn crate::random::Random, until: u64) -> (DevDevice, DevDevice, Chain) {
    let (device, mut browsers, chain) = web_accounts(random, &[until]);
    (device, browsers.remove(0), chain)
}

/// As [`web_account`] with one web entry for each of `untils`.
pub(crate) fn web_accounts(random: &mut dyn crate::random::Random, untils: &[u64]) -> (DevDevice, Vec<DevDevice>, Chain) {
    let device = DevDevice::generate(random).unwrap();
    let browsers: Vec<DevDevice> = untils.iter().map(|_| DevDevice::generate(random).unwrap()).collect();
    let mut plans = crate::test_support::plans();
    plans.push(EpochPlan { scope: String::from("vault"), epoch: 1, from: T0 });
    let scopes: Vec<Value> = plans.iter().map(|plan| device.epoch_entry(plan).unwrap()).collect();
    let mut devices = vec![device.device_entry().unwrap()];
    devices.extend(browsers.iter().zip(untils).enumerate().map(|(index, (browser, until))| {
        // Each entry has a recipient of its own: a head lists no key id twice.
        let entry = crate::test_support::web_entry(browser, *until);
        let public = *Recipient::derive(KEM_X25519.into(), web_recipient(index).expose()).unwrap().public();
        let recipient = Map::new().with("kem", Value::Int(i64::from(KEM_X25519))).unwrap().with("pk", Value::bytes(&public)).unwrap();
        Value::Map(entry.as_map().unwrap().without(&["recipient"]).with("recipient", Value::Map(recipient)).unwrap())
    }));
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
        .with("identity", Value::bytes(&device.identity().unwrap().public().unwrap()))
        .unwrap()
        // The head lists an epoch of `vault`, so it carries the vault's security version (rules 119 and 120).
        .with("ext", Value::Map(Map::new().with("vault", Value::Int(i64::from(crate::vault_items::SECURITY))).unwrap()))
        .unwrap();
    let head = crate::test_support::sign_any_head(&device, &members, random);
    (device, browsers, Chain::verify(&[&head], Verifier::Development, None).unwrap())
}

/// The recipient secret of the `index`th web entry [`web_accounts`] lists.
pub(crate) fn web_recipient(index: usize) -> Secret<32> {
    Secret::copy_from(&[u8::try_from(index).unwrap().checked_add(9).unwrap(); 32]).unwrap()
}

/// The `vault` secret of epoch 1 as the full device derives it from its ARK.
fn vault_secret(device: &DevDevice) -> Secret<32> {
    crate::keys::Ark::from_secret(Secret::copy_from(device.root().expose()).unwrap()).data_key().unwrap().scope_secret("vault", 1).unwrap()
}

#[test]
fn scope_wrap_round_trip() {
    let random = &mut Counter(3000);
    let (device, browser, chain) = web_account(random, T0 + DAY);
    let sealed = device.root().seal_scope_wrap(&chain, browser.id(), "vault", 1, random).unwrap();
    let opened = envelope::open_scope_wrap(&web_recipient(0), &chain, browser.id(), "vault", 1, &sealed).unwrap();
    assert_eq!(opened.expose(), vault_secret(&device).expose());
    // The wrap is unauthenticated, and its context is rule 256's.
    let header = Header::decode(&sealed).unwrap();
    assert!(!header.auth);
    assert_eq!(header.ctx, envelope::scope_wrap_context(chain.account(), browser.id(), "vault", 1).unwrap());
    // Every scope a web device may hold wraps and opens the same way.
    for scope in ["core", "conversation", "files"] {
        let wrap = device.root().seal_scope_wrap(&chain, browser.id(), scope, 1, random).unwrap();
        assert!(envelope::open_scope_wrap(&web_recipient(0), &chain, browser.id(), scope, 1, &wrap).is_ok(), "{scope}");
    }
}

#[test]
fn scope_wrap_planted_secret_is_key_mismatch() {
    let random = &mut Counter(3100);
    let (_, browser, chain) = web_account(random, T0 + DAY);
    // Anyone holding the entry's public key, the backend included, writes a wrap; only the secret an identity-signed head vouches for counts.
    let planted = Secret::copy_from(&[0x66; 32]).unwrap();
    let entry = chain.last().devices.iter().find(|entry| entry.id == *browser.id()).unwrap().web.clone().unwrap();
    let public: [u8; 32] = entry.recipient.as_slice().try_into().unwrap();
    let wrap = envelope::seal_scope_wrap(&planted, chain.account(), browser.id(), &public, "vault", 1, random).unwrap();
    assert_eq!(envelope::open_scope_wrap(&web_recipient(0), &chain, browser.id(), "vault", 1, &wrap).err(), Some(Code::KeyMismatch));
    // An epoch the head doesn't list: the same code, for the caller to refetch the chain once (rule 66).
    let later = envelope::seal_scope_wrap(&planted, chain.account(), browser.id(), &public, "vault", 2, random).unwrap();
    assert_eq!(envelope::open_scope_wrap(&web_recipient(0), &chain, browser.id(), "vault", 2, &later).err(), Some(Code::KeyMismatch));
}

#[test]
fn scope_wrap_other_scope_is_scope_not_granted() {
    let random = &mut Counter(3200);
    let (device, browser, chain) = web_account(random, T0 + DAY);
    let secret = vault_secret(&device);
    let ctx = envelope::scope_wrap_context(chain.account(), browser.id(), "vault", 1).unwrap();
    let public = *Recipient::derive(KEM_X25519.into(), web_recipient(0).expose()).unwrap().public();
    let seal = |keys: &[(ScopeEpoch, &Secret<32>)]| {
        let plaintext = crate::make::scope_keys_object(keys).unwrap();
        envelope::seal(KEM_X25519.into(), &public, &ctx, &plaintext, None, &mut Counter(3201)).unwrap()
    };
    let open = |wrap: &[u8]| envelope::open_scope_wrap(&web_recipient(0), &chain, browser.id(), "vault", 1, wrap).err();
    let named = |scope: &str, epoch: u32| ScopeEpoch { scope: String::from(scope), epoch };
    // The context names `vault` 1; the keys object holds another scope, another epoch, a scope no web device holds, or two keys.
    assert_eq!(open(&seal(&[(named("core", 1), &secret)])), Some(Code::ScopeNotGranted));
    assert_eq!(open(&seal(&[(named("vault", 2), &secret)])), Some(Code::ScopeNotGranted));
    assert_eq!(open(&seal(&[(named("workspace", 1), &secret)])), Some(Code::ScopeNotGranted));
    assert_eq!(open(&seal(&[(named("core", 1), &secret), (named("vault", 1), &secret)])), Some(Code::ScopeNotGranted));
    assert_eq!(open(&seal(&[(named("vault", 1), &secret)])), None);
    // A scope no web device holds has no context at all.
    assert_eq!(envelope::scope_wrap_context(chain.account(), browser.id(), "workspace", 1).err(), Some(Code::ScopeNotGranted));
    assert_eq!(device.root().seal_scope_wrap(&chain, browser.id(), "workspace", 1, random).err(), Some(Code::ScopeNotGranted));
}

#[test]
fn scope_wrap_for_another_device_or_recipient_is_refused_in_rule_41_order() {
    let random = &mut Counter(3300);
    let (device, browser, chain) = web_account(random, T0 + DAY);
    let sealed = device.root().seal_scope_wrap(&chain, browser.id(), "vault", 1, random).unwrap();
    let other = [0x42; 16];
    assert_eq!(envelope::open_scope_wrap(&web_recipient(0), &chain, &other, "vault", 1, &sealed).err(), Some(Code::WrongContext));
    assert_eq!(envelope::open_scope_wrap(&web_recipient(0), &chain, browser.id(), "core", 1, &sealed).err(), Some(Code::WrongContext));
    let stranger = Secret::copy_from(&[0x11; 32]).unwrap();
    assert_eq!(envelope::open_scope_wrap(&stranger, &chain, browser.id(), "vault", 1, &sealed).err(), Some(Code::WrongRecipient));
    // The full device seals only to a web entry the head lists, and only an epoch it lists.
    assert_eq!(device.root().seal_scope_wrap(&chain, device.id(), "vault", 1, random).err(), Some(Code::WrongDevice));
    assert_eq!(device.root().seal_scope_wrap(&chain, &other, "vault", 1, random).err(), Some(Code::WrongDevice));
    assert_eq!(device.root().seal_scope_wrap(&chain, browser.id(), "vault", 2, random).err(), Some(Code::KeyMismatch));
}

const DAY: u64 = 86_400_000;
