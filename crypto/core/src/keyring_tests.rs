//! Your Sylo's keyring: the current epoch, which held secrets read and write, and what dropping an intent or an epoch forgets (crypto objects
//! spec, rules 24 and 62; backend API spec, rules 32 to 34 and 53); and the envelope and Unlock Log refusals whose order the vectors don't decide.

use alloc::boxed::Box;
use alloc::string::String;
use alloc::vec;
use alloc::vec::Vec;

use crate::cbor::{self, Map, Value};
use crate::chain::{Chain, Verifier};
use crate::check::ScopeEpoch;
use crate::dev::{DevDevice, EpochPlan};
use crate::envelope::{self, Authentication, Header, RewrapTo};
use crate::error::Code;
use crate::hash::HASH_LEN;
use crate::kem::{KEM_X25519, KEM_XWING, Recipient};
use crate::keyring::{Keyring, Source, current_epoch, seal_log_entry, seal_to_current};
use crate::object::{Role, ScopeKey};
use crate::random::Random;
use crate::secret::Secret;
use crate::test_support::{Counter, T0, sign_any_head};
use crate::unlock_log::{Entry, Event, ForkPin, Head, Held, Item, LogFork, LogRefusal, Served, check_log, log_context, log_hash, record_context, verify_log};

/// When the second epoch of `core` is current from, in the accounts that list two.
const LATER: u64 = T0 + 1_000;

/// The length of an X-Wing public key.
const XWING_PUBLIC_LEN: usize = 1216;

fn recipient(secret: u8) -> Recipient {
    Recipient::derive(KEM_X25519.into(), &[secret; 32]).unwrap()
}

fn entry_of(scope: &str, epoch: u32, kem: u16, pk: &[u8], from: u64) -> Value {
    let map = Map::new()
        .with("scope", Value::text(scope))
        .unwrap()
        .with("epoch", Value::Int(i64::from(epoch)))
        .unwrap()
        .with("kem", Value::Int(i64::from(kem)))
        .unwrap()
        .with("pk", Value::bytes(pk))
        .unwrap()
        .with("from", Value::Int(i64::try_from(from).unwrap()))
        .unwrap();
    Value::Map(map)
}

/// An X25519 epoch entry whose recipient secret is the byte `secret`, repeated.
fn entry(scope: &str, epoch: u32, secret: u8, from: u64) -> Value {
    entry_of(scope, epoch, KEM_X25519, recipient(secret).public(), from)
}

/// A head listing `scopes`, signed with the device's identity key: the genesis without a chain, else the head after the chain's last.
fn head(device: &DevDevice, chain: Option<&Chain>, scopes: Vec<Value>, random: &mut dyn Random) -> Vec<u8> {
    let members = Map::new()
        .with("at", Value::Int(i64::try_from(T0).unwrap()))
        .unwrap()
        .with("devices", Value::Array(Vec::from([device.device_entry().unwrap()])))
        .unwrap()
        .with("scopes", Value::Array(scopes))
        .unwrap();
    let members = match chain {
        None => members.with("seq", Value::Int(0)).unwrap().with("identity", Value::bytes(&device.identity().unwrap().public().unwrap())).unwrap(),
        Some(chain) => members
            .with("seq", Value::Int(i64::from(chain.seq().unwrap().checked_add(1).unwrap())))
            .unwrap()
            .with("account", Value::bytes(chain.account()))
            .unwrap()
            .with("prev", Value::bytes(&chain.head().unwrap()))
            .unwrap(),
    };
    device.sign_head(&members, random).unwrap()
}

/// A dev account whose genesis lists `scopes`, and the device that signs its heads.
fn account(scopes: Vec<Value>, random: &mut dyn Random) -> (DevDevice, Chain) {
    let device = DevDevice::generate(random).unwrap();
    let genesis = head(&device, None, scopes, random);
    let chain = Chain::verify(&[&genesis], Verifier::Development, None).unwrap();
    (device, chain)
}

/// A released scope secret: the byte `secret`, repeated.
fn key(scope: &str, epoch: u32, secret: u8) -> ScopeKey {
    ScopeKey { scope: ScopeEpoch { scope: String::from(scope), epoch }, secret: Secret::copy_from(&[secret; 32]).unwrap() }
}

/// A source that stays live: an intent the device's background key signed, which never expires.
fn source(intent: u8, device: &DevDevice, chain: &Chain) -> Source {
    Source {
        intent: [intent; HASH_LEN],
        parent: None,
        receipt: None,
        account: *chain.account(),
        exp: u64::MAX,
        signers: vec![device.kid(Role::Background).unwrap()],
        routine: None,
        task: None,
    }
}

fn keyring(device: &DevDevice, chain: &Chain, keys: Vec<ScopeKey>) -> Keyring {
    let mut keyring = Keyring::default();
    keyring.add(keys, &source(1, device, chain)).unwrap();
    keyring
}

/// An envelope sealed authenticated to the recipient of the byte `secret`, repeated, as whoever holds that secret can write one.
fn sealed_to(secret: u8, ctx: &Map, plaintext: &[u8], random: &mut dyn Random) -> Vec<u8> {
    let recipient = recipient(secret);
    envelope::seal(KEM_X25519.into(), recipient.public(), ctx, plaintext, Some(recipient.auth_key()), random).unwrap()
}

fn kid(secret: u8) -> [u8; HASH_LEN] {
    *recipient(secret).kid()
}

#[test]
fn the_current_epoch_is_the_latest_started_one_from_the_millisecond_it_starts() {
    let random = &mut Counter(1);
    let (_, chain) = account(Vec::from([entry("core", 1, 1, T0), entry("core", 2, 2, LATER)]), random);
    let epoch_at = |now| current_epoch(&chain, "core", now).map(|entry| entry.epoch);
    assert_eq!(epoch_at(T0 - 1), Err(Code::NoCurrentEpoch));
    assert_eq!(epoch_at(T0), Ok(1));
    assert_eq!(epoch_at(LATER - 1), Ok(1));
    assert_eq!(epoch_at(LATER), Ok(2));
    assert_eq!(epoch_at(LATER + 1), Ok(2));
}

#[test]
fn a_current_epoch_of_a_kem_this_version_lacks_is_unknown_kem_and_leaves_the_log_unavailable() {
    let random = &mut Counter(2);
    // A bundle head may list any KEM (rule 61); only a writer that would seal to it refuses it (rule 24).
    let xwing = entry_of("core", 2, KEM_XWING, &[0x5a; XWING_PUBLIC_LEN], LATER);
    let (device, chain) = account(Vec::from([entry("core", 1, 1, T0), xwing]), random);
    assert_eq!(current_epoch(&chain, "core", LATER - 1).map(|entry| entry.epoch), Ok(1));
    assert_eq!(current_epoch(&chain, "core", LATER).err(), Some(Code::UnknownKem));

    let ctx = record_context("core", "memory", "m1", 1).unwrap();
    let keyring = keyring(&device, &chain, Vec::from([key("core", 1, 1)]));
    assert_eq!(keyring.seal(&chain, "core", &ctx, b"likes tea", LATER, random).err(), Some(Code::UnknownKem));
    assert_eq!(seal_to_current(&chain, "core", &ctx, b"likes tea", LATER, random).err(), Some(Code::UnknownKem));
    let item = Item::Record { scope: String::from("core"), kind: String::from("memory"), id: String::from("m1"), version: 1 };
    let event = Event::Read { intent: [1; HASH_LEN], items: Vec::from([item]) };
    assert_eq!(seal_log_entry(&chain, &event, LATER, LATER, random).err(), Some(Code::LogUnavailable));
}

#[test]
fn the_keyring_seals_with_the_current_epochs_own_secret() {
    let random = &mut Counter(3);
    let (device, chain) = account(Vec::from([entry("core", 1, 1, T0), entry("core", 2, 2, LATER)]), random);
    let ctx = record_context("core", "memory", "m1", 1).unwrap();
    let older = keyring(&device, &chain, Vec::from([key("core", 1, 1)]));
    assert_eq!(older.seal(&chain, "core", &ctx, b"likes tea", LATER, random).err(), Some(Code::ScopeNotGranted));

    let both = keyring(&device, &chain, Vec::from([key("core", 1, 1), key("core", 2, 2)]));
    let record = both.seal(&chain, "core", &ctx, b"likes tea", LATER, random).unwrap();
    assert_eq!(Header::decode(&record).unwrap().kid, kid(2));
    assert_eq!(both.open(&chain, "core", &ctx, &record, T0).unwrap().plaintext.as_slice(), b"likes tea");
    assert_eq!(envelope::open_with(&recipient(2), KEM_X25519.into(), &ctx, Authentication::Required, &record).unwrap().plaintext.as_slice(), b"likes tea");
}

#[test]
fn an_envelope_naming_another_kem_or_authenticated_with_another_epochs_key_is_refused() {
    let random = &mut Counter(4);
    let (device, chain) = account(Vec::from([entry("core", 1, 1, T0), entry("core", 2, 2, LATER)]), random);
    let keyring = keyring(&device, &chain, Vec::from([key("core", 1, 1), key("core", 2, 2)]));
    let ctx = record_context("core", "memory", "m1", 1).unwrap();
    let record = keyring.seal(&chain, "core", &ctx, b"likes tea", LATER, random).unwrap();

    // Decoding refuses a KEM this version lacks before any held secret is looked up (rule 41, step 1).
    let header = Header::decode(&record).unwrap();
    let renamed = header.map.without(&["kem"]).with("kem", Value::Int(i64::from(KEM_XWING))).unwrap();
    let mut xwing = cbor::encode(&Value::Map(renamed)).unwrap();
    xwing.extend_from_slice(&record[header.len..]);
    assert_eq!(keyring.open(&chain, "core", &ctx, &xwing, T0).err(), Some(Code::UnknownKem));

    // The PSK is the recipient's own authentication key, so another epoch's fails the wrap (rule 41, step 5).
    let crossed = envelope::seal(KEM_X25519.into(), recipient(2).public(), &ctx, b"planted", Some(recipient(1).auth_key()), random).unwrap();
    assert_eq!(keyring.open(&chain, "core", &ctx, &crossed, T0).err(), Some(Code::OpenFailed));
}

#[test]
fn the_keyring_opens_only_authenticated_envelopes_to_the_key_its_last_head_lists() {
    let random = &mut Counter(5);
    let (device, chain) = account(Vec::from([entry("core", 1, 1, T0)]), random);
    let ctx = record_context("core", "memory", "m1", 1).unwrap();
    let listed = keyring(&device, &chain, Vec::from([key("core", 1, 1)]));
    assert_eq!(listed.open(&chain, "core", &ctx, &sealed_to(1, &ctx, b"likes tea", random), T0).unwrap().plaintext.as_slice(), b"likes tea");
    let waiting = seal_to_current(&chain, "core", &ctx, b"waiting", T0, random).unwrap();
    assert_eq!(listed.open(&chain, "core", &ctx, &waiting, T0).err(), Some(Code::NotAuthenticated));

    // A secret released for epoch 1 that isn't the one the head lists for it opens nothing, and is forgotten.
    let mut stray = keyring(&device, &chain, Vec::from([key("core", 1, 9)]));
    let planted = sealed_to(9, &ctx, b"planted", random);
    assert_eq!(stray.open(&chain, "core", &ctx, &planted, T0).err(), Some(Code::WrongRecipient));
    stray.forget(&chain, T0);
    assert_eq!(stray.scopes(), Vec::new());
}

#[test]
fn after_a_head_drops_an_epoch_its_records_stop_opening_and_its_secret_is_forgotten() {
    let random = &mut Counter(6);
    let (device, mut chain) = account(Vec::from([entry("core", 1, 1, T0), entry("core", 2, 2, LATER)]), random);
    let mut keyring = keyring(&device, &chain, Vec::from([key("core", 1, 1), key("core", 2, 2)]));
    let first = record_context("core", "memory", "m1", 1).unwrap();
    let second = record_context("core", "memory", "m1", 2).unwrap();
    let old = keyring.seal(&chain, "core", &first, b"likes tea", T0, random).unwrap();
    let new = keyring.seal(&chain, "core", &second, b"likes coffee", LATER, random).unwrap();
    assert_eq!(keyring.open(&chain, "core", &first, &old, T0).unwrap().plaintext.as_slice(), b"likes tea");

    chain.extend(&head(&device, Some(&chain), Vec::from([entry("core", 2, 2, LATER)]), random)).unwrap();
    assert_eq!(keyring.open(&chain, "core", &first, &old, T0).err(), Some(Code::WrongRecipient));
    keyring.forget(&chain, T0);
    assert_eq!(keyring.scopes(), Vec::from([ScopeEpoch { scope: String::from("core"), epoch: 2 }]));
    assert_eq!(keyring.open(&chain, "core", &first, &old, T0).err(), Some(Code::WrongRecipient));
    assert_eq!(keyring.open(&chain, "core", &second, &new, T0).unwrap().plaintext.as_slice(), b"likes coffee");
}

#[test]
fn a_key_two_intents_gave_stays_until_both_are_dropped() {
    let random = &mut Counter(7);
    let (device, chain) = account(Vec::from([entry("core", 1, 1, T0)]), random);
    let mut keyring = Keyring::default();
    keyring.add(Vec::from([key("core", 1, 1)]), &source(1, &device, &chain)).unwrap();
    keyring.add(Vec::from([key("core", 1, 1)]), &source(2, &device, &chain)).unwrap();
    let ctx = record_context("core", "memory", "m1", 1).unwrap();
    let record = keyring.seal(&chain, "core", &ctx, b"likes tea", T0, random).unwrap();

    keyring.drop_intent(&[1; HASH_LEN]);
    assert_eq!(keyring.open(&chain, "core", &ctx, &record, T0).unwrap().plaintext.as_slice(), b"likes tea");
    keyring.drop_intent(&[2; HASH_LEN]);
    assert_eq!(keyring.open(&chain, "core", &ctx, &record, T0).err(), Some(Code::WrongRecipient));
}

#[test]
fn re_wrap_moves_only_an_envelope_of_an_epoch_older_than_the_current_one() {
    let random = &mut Counter(8);
    let (device, chain) = account(Vec::from([entry("core", 1, 1, T0), entry("core", 2, 2, LATER)]), random);
    let keyring = keyring(&device, &chain, Vec::from([key("core", 1, 1), key("core", 2, 2)]));
    let ctx = record_context("core", "memory", "m1", 1).unwrap();
    let first = keyring.seal(&chain, "core", &ctx, b"likes tea", T0, random).unwrap();
    assert_eq!(keyring.rewrap(&chain, "core", &ctx, &first, LATER - 1, random), Ok(None));
    // Sealed to epoch 2 by a writer whose clock runs ahead, which backend API rule 33 allows: it never moves back.
    let ahead = keyring.seal(&chain, "core", &ctx, b"likes tea", LATER, random).unwrap();
    assert_eq!(keyring.rewrap(&chain, "core", &ctx, &ahead, LATER - 1, random), Ok(None));

    let moved = keyring.rewrap(&chain, "core", &ctx, &first, LATER, random).unwrap().unwrap();
    assert_eq!(Header::decode(&moved).unwrap().kid, kid(2));
}

#[test]
fn what_waits_is_sealed_again_authenticated_to_the_current_epoch_once_both_secrets_are_held() {
    let random = &mut Counter(10);
    let (device, chain) = account(Vec::from([entry("core", 1, 1, T0), entry("core", 2, 2, LATER)]), random);
    let ctx = record_context("core", "message", "m1", 1).unwrap();
    // Sealed before any key arrived, to the epoch current then, unauthenticated.
    let waiting = seal_to_current(&chain, "core", &ctx, b"before the keys came", T0, random).unwrap();
    assert_eq!(Header::decode(&waiting).unwrap().kid, kid(1));

    let both = keyring(&device, &chain, Vec::from([key("core", 1, 1), key("core", 2, 2)]));
    let sealed = both.seal_waiting(&chain, "core", &ctx, &waiting, LATER, random).unwrap();
    let header = Header::decode(&sealed).unwrap();
    assert_eq!((header.kid, header.auth, header.ctx == ctx), (kid(2), true, true));
    let opened = both.open(&chain, "core", &ctx, &sealed, LATER).unwrap();
    assert_eq!((opened.plaintext.as_slice(), opened.authenticated), (&b"before the keys came"[..], true));

    // Each secret is needed: the waiting epoch's to open it, the current one's to seal it.
    let current_only = keyring(&device, &chain, Vec::from([key("core", 2, 2)]));
    assert_eq!(current_only.seal_waiting(&chain, "core", &ctx, &waiting, LATER, random).err(), Some(Code::WrongRecipient));
    let waiting_only = keyring(&device, &chain, Vec::from([key("core", 1, 1)]));
    assert_eq!(waiting_only.seal_waiting(&chain, "core", &ctx, &waiting, LATER, random).err(), Some(Code::ScopeNotGranted));
    // Its context, as rule 41 checks it, and nothing authenticated: that is read or re-wrapped, never sealed again as waiting.
    let elsewhere = record_context("core", "message", "m2", 1).unwrap();
    assert_eq!(both.seal_waiting(&chain, "core", &elsewhere, &waiting, LATER, random).err(), Some(Code::WrongContext));
    assert_eq!(both.seal_waiting(&chain, "core", &ctx, &sealed, LATER, random).err(), Some(Code::Internal));
    // A changed payload opens to nothing, so nothing is sealed.
    let mut changed = waiting.clone();
    let last = changed.len() - 1;
    changed[last] ^= 1;
    assert_eq!(both.seal_waiting(&chain, "core", &ctx, &changed, LATER, random).err(), Some(Code::OpenFailed));
}

#[test]
fn an_envelope_to_another_recipient_with_another_context_is_wrong_recipient() {
    let random = &mut Counter(9);
    let ctx = record_context("core", "memory", "m1", 1).unwrap();
    let sealed = sealed_to(1, &ctx, b"likes tea", random);
    let elsewhere = record_context("core", "memory", "m2", 1).unwrap();
    assert_eq!(envelope::open_with(&recipient(2), KEM_X25519.into(), &elsewhere, Authentication::Required, &sealed).err(), Some(Code::WrongRecipient));
}

#[test]
fn re_wrap_refuses_an_expected_kem_it_lacks_as_wrong_recipient_and_a_new_one_before_its_key() {
    let random = &mut Counter(10);
    let ctx = record_context("core", "memory", "m1", 1).unwrap();
    let sealed = sealed_to(1, &ctx, b"likes tea", random);
    let to = recipient(2);
    let target = RewrapTo { kem: KEM_X25519.into(), public: to.public(), auth_key: Some(to.auth_key().expose()) };
    assert!(envelope::rewrap(&[1; 32], KEM_X25519.into(), &ctx, Authentication::Required, &sealed, target, random).is_ok());

    // No X-Wing recipient can be derived here, but the header's KEM not being the expected one comes first (rule 41, step 2).
    let expecting_xwing = envelope::rewrap(&[1; 32], KEM_XWING.into(), &ctx, Authentication::Required, &sealed, target, random);
    assert_eq!(expecting_xwing.err(), Some(Code::WrongRecipient));
    // A 1216-byte key is X-Wing's and no X25519 key; the target's KEM is refused first (rule 13), in the order sealing keeps.
    let xwing = RewrapTo { kem: KEM_XWING.into(), public: &[0x5a; XWING_PUBLIC_LEN], auth_key: Some(to.auth_key().expose()) };
    assert_eq!(envelope::rewrap(&[1; 32], KEM_X25519.into(), &ctx, Authentication::Required, &sealed, xwing, random).err(), Some(Code::UnknownKem));
}

#[test]
fn a_head_behind_an_appended_entry_is_stale_before_it_forks_the_log_pin() {
    let account = [7; HASH_LEN];
    let kept = [Head { seq: 6, hash: [6; HASH_LEN] }];
    let held = Held { pin: Some(Head { seq: 4, hash: [4; HASH_LEN] }), kept: &kept, dismissed: &[] };
    // Behind the entry the device appended, and another hash at its pin's seq: backend API rule 72 says stale (step 1) before fork (step 2).
    let served_head = Head { seq: 4, hash: [5; HASH_LEN] };
    assert_eq!(verify_log(&account, &held, Some(served_head), &[]), Err(Code::LogStale));
}

#[test]
fn a_carried_pin_not_before_its_entry_is_broken_before_its_hash_is_compared() {
    let account = [7; HASH_LEN];
    let kept = [Head { seq: 2, hash: [2; HASH_LEN] }];
    let held = Held { pin: None, kept: &kept, dismissed: &[] };
    let entry = Entry { seq: 1, at: T0, writer: "app", prev: None, envelope: b"an envelope's bytes" };
    // The carried pin's seq isn't lower than its entry's, and its hash isn't the one kept: backend API rule 72, step 3.3, says broken first.
    let served = Served { entry, pin: Some(Head { seq: 2, hash: [3; HASH_LEN] }), pin_signed: true, pin_signer: None };
    assert_eq!(verify_log(&account, &held, Some(Head { seq: 2, hash: [2; HASH_LEN] }), &[served]), Err(Code::LogBroken));
}

#[test]
fn a_fork_says_which_entry_the_two_hashes_are_of_however_it_was_found_and_no_other_refusal_says_one() {
    let account = [7; HASH_LEN];
    let envelope: &[u8] = b"an envelope's bytes";
    let first = Entry { seq: 1, at: T0, writer: "app", prev: None, envelope };
    let first_hash = log_hash(&account, &first).unwrap();
    let pin = Head { seq: 1, hash: first_hash };
    let pinned = Held { pin: Some(pin), kept: &[], dismissed: &[] };
    let fork = |seq, held, served| LogRefusal { code: Code::LogFork, fork: Some(Box::new(LogFork { seq, held, served, pin: None })) };
    // the served head at the pin's seq with another hash (backend API rule 72, step 2)
    assert_eq!(check_log(&account, &pinned, Some(Head { seq: 1, hash: [5; HASH_LEN] }), &[]), Err(fork(1, first_hash, [5; HASH_LEN])));
    // the first entry after the pin linking to another hash (step 3.2)
    let elsewhere = [6; HASH_LEN];
    let second = Entry { seq: 2, at: T0, writer: "backend", prev: Some(&elsewhere), envelope };
    let served = Served { entry: second, pin: None, pin_signed: false, pin_signer: None };
    let head = Head { seq: 2, hash: log_hash(&account, &second).unwrap() };
    assert_eq!(check_log(&account, &pinned, Some(head), &[served]), Err(fork(1, first_hash, elsewhere)));
    // an entry this device appended, served with another hash (step 3.4)
    let kept = [Head { seq: 1, hash: [3; HASH_LEN] }];
    let appended = Held { pin: None, kept: &kept, dismissed: &[] };
    let served = Served { entry: first, pin: None, pin_signed: false, pin_signer: None };
    assert_eq!(check_log(&account, &appended, Some(pin), &[served]), Err(fork(1, [3; HASH_LEN], first_hash)));
    // every other refusal names no fork, and verify_log gives the same code alone
    assert_eq!(check_log(&account, &pinned, None, &[]), Err(LogRefusal { code: Code::LogStale, fork: None }));
    assert_eq!(verify_log(&account, &pinned, Some(Head { seq: 1, hash: [5; HASH_LEN] }), &[]), Err(Code::LogFork));
}

#[test]
fn a_fork_a_carried_pin_shows_names_its_signer_and_once_that_key_is_set_aside_the_rest_of_the_log_verifies() {
    let account = [7; HASH_LEN];
    let envelope: &[u8] = b"an envelope's bytes";
    let first = Entry { seq: 1, at: T0, writer: "app", prev: None, envelope };
    let first_hash = log_hash(&account, &first).unwrap();
    let pin = Head { seq: 1, hash: first_hash };
    let carrying = Entry { seq: 2, at: T0, writer: "app", prev: Some(&first_hash), envelope };
    let head = Head { seq: 2, hash: log_hash(&account, &carrying).unwrap() };
    let by = [8; HASH_LEN];
    let other_view = Head { seq: 1, hash: [4; HASH_LEN] };
    // signed by a key the last head no longer lists (step 3.3)
    let gone = Served { entry: carrying, pin: Some(other_view), pin_signed: true, pin_signer: Some((&by, false)) };
    let pinned = Held { pin: Some(pin), kept: &[], dismissed: &[] };
    let shown = LogFork { seq: 1, held: first_hash, served: [4; HASH_LEN], pin: Some(ForkPin { entry: 2, by, current: false }) };
    assert_eq!(check_log(&account, &pinned, Some(head), &[gone]), Err(LogRefusal { code: Code::LogFork, fork: Some(Box::new(shown)) }));
    // set aside on this device, the rest of the log verifies; a listed key's pins still count, set aside or not (rule 73)
    let set_aside = Held { pin: Some(pin), kept: &[], dismissed: &[&by[..]] };
    assert_eq!(check_log(&account, &set_aside, Some(head), &[gone]), Ok(Some(head)));
    let listed = Served { pin_signer: Some((&by, true)), ..gone };
    let shown = LogFork { pin: Some(ForkPin { entry: 2, by, current: true }), ..shown };
    assert_eq!(check_log(&account, &set_aside, Some(head), &[listed]), Err(LogRefusal { code: Code::LogFork, fork: Some(Box::new(shown)) }));
}

#[test]
fn an_unlock_log_entry_opens_under_a_core_epoch_a_later_head_dropped_and_nothing_else_does() {
    let random = &mut Counter(4100);
    let device = DevDevice::generate(random).unwrap();
    let core = [EpochPlan { scope: String::from("core"), epoch: 1, from: T0 }, EpochPlan { scope: String::from("core"), epoch: 2, from: LATER }];
    let genesis = device.genesis(T0, &core, random).unwrap();
    let mut chain = Chain::verify(&[&genesis], Verifier::Development, None).unwrap();
    // sealed to epoch 1, current at T0: the backend's entry, unauthenticated, and a record a device wrote
    let entry = seal_log_entry(&chain, &Event::Release { receipt: vec![1; 8] }, T0, T0, random).unwrap();
    let record_ctx = record_context("core", "memory", "m1", 1).unwrap();
    let record = device.seal(&chain, "core", &record_ctx, b"likes tea", T0, random).unwrap();
    chain.extend(&sign_any_head(&device, &next_head(&chain, &device, &core[1..]), random)).unwrap();
    let ctx = log_context(chain.account()).unwrap();
    let opened = device.open(&chain, "core", &ctx, &entry, Authentication::Optional).unwrap();
    assert!(!opened.authenticated);
    // a record under the dropped epoch is refused, as is a log entry asked for in another scope (backend API rules 32 and 67)
    assert_eq!(device.open(&chain, "core", &record_ctx, &record, Authentication::Required).err(), Some(Code::WrongRecipient));
    assert_eq!(device.open(&chain, "conversation", &ctx, &entry, Authentication::Optional).err(), Some(Code::WrongRecipient));
}

/// The members of the head after the chain's last, listing `device` alone and `plans` as its epochs.
fn next_head(chain: &Chain, device: &DevDevice, plans: &[EpochPlan]) -> Map {
    let scopes = plans.iter().map(|plan| device.epoch_entry(plan).unwrap()).collect::<Vec<_>>();
    Map::new()
        .with("seq", Value::Int(i64::from(chain.seq().unwrap().checked_add(1).unwrap())))
        .unwrap()
        .with("account", Value::bytes(chain.account()))
        .unwrap()
        .with("prev", Value::bytes(&chain.head().unwrap()))
        .unwrap()
        .with("at", Value::Int(i64::try_from(LATER).unwrap()))
        .unwrap()
        .with("devices", Value::Array(vec![device.device_entry().unwrap()]))
        .unwrap()
        .with("scopes", Value::Array(scopes))
        .unwrap()
}

/// A web entry (rule 246) whose keys are `browser`'s background and passcode keys, the latter listed as its passkey, lasting until `until`.
fn web_entry(browser: &DevDevice, until: u64) -> Value {
    let value = browser.device_entry().unwrap();
    let entry = value.as_map().unwrap();
    let keys: Vec<Value> = entry
        .get("keys")
        .and_then(Value::as_array)
        .unwrap()
        .iter()
        .map(|key| {
            let key = key.as_map().unwrap();
            if key.get("role").and_then(Value::as_text) == Some("passcode") {
                Value::Map(
                    Map::new()
                        .with("role", Value::text("passkey"))
                        .unwrap()
                        .with("alg", Value::text("webauthn-es256"))
                        .unwrap()
                        .with("pk", key.get("pk").unwrap().clone())
                        .unwrap(),
                )
            } else {
                Value::Map(key.clone())
            }
        })
        .collect();
    let recipient = Map::new().with("kem", Value::Int(i64::from(KEM_X25519))).unwrap().with("pk", Value::bytes(recipient(9).public())).unwrap();
    Value::Map(
        Map::new()
            .with("id", entry.get("id").unwrap().clone())
            .unwrap()
            .with("keys", Value::Array(keys))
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
fn keys_a_web_devices_intent_gave_stop_at_its_until_though_the_intent_runs_longer() {
    let random = &mut Counter(12);
    let device = DevDevice::generate(random).unwrap();
    let browser = DevDevice::generate(random).unwrap();
    let members = Map::new()
        .with("at", Value::Int(i64::try_from(T0).unwrap()))
        .unwrap()
        .with("devices", Value::Array(Vec::from([device.device_entry().unwrap(), web_entry(&browser, LATER)])))
        .unwrap()
        .with("scopes", Value::Array(Vec::from([entry("core", 1, 1, T0)])))
        .unwrap()
        .with("seq", Value::Int(0))
        .unwrap()
        .with("identity", Value::bytes(&device.identity().unwrap().public().unwrap()))
        .unwrap();
    let chain = Chain::verify(&[&device.sign_head(&members, random).unwrap()], Verifier::Development, None).unwrap();
    let mut keyring = Keyring::default();
    keyring.add(Vec::from([key("core", 1, 1)]), &source(1, &browser, &chain)).unwrap();
    let ctx = record_context("core", "memory", "m1", 1).unwrap();
    let record = keyring.seal(&chain, "core", &ctx, b"likes tea", T0, random).unwrap();

    assert_eq!(keyring.open(&chain, "core", &ctx, &record, LATER - 1).unwrap().plaintext.as_slice(), b"likes tea");
    assert_eq!(keyring.open(&chain, "core", &ctx, &record, LATER).err(), Some(Code::WrongRecipient));
    keyring.forget(&chain, LATER);
    assert_eq!(keyring.scopes(), Vec::<ScopeEpoch>::new());
}
