//! The objects working together, as a dev device, the person's Durable Object and the backend use them: an account, a session, released keys,
//! a record written and read on both sides, and the backend's checks of the requests that carry them.

use alloc::string::String;
use alloc::vec::Vec;

use crate::cbor::{Map, Value};
use crate::chain::{Chain, Verifier};
use crate::check::ScopeEpoch;
use crate::dev::DevDevice;
use crate::envelope::Authentication;
use crate::error::Code;
use crate::es256::PrivateKey;
use crate::keyring::{Keyring, Source, seal_log_entry, seal_to_current};
use crate::keys::Activation;
use crate::make::{self, ActivationRequestFields};
use crate::object::{ObjectType, Role};
use crate::passkey::Environment;
use crate::random::Random;
use crate::test_support::{Counter, T0, account_with_web_entries, passkey_assertion, plans, vault_plans};
use crate::unlock_log::{Event, Item, record_context};
use crate::verify::{self, IntentRole, KeyNeed};

fn session_intent(device: &DevDevice, chain: &Chain, activation: &Activation, random: &mut dyn Random) -> Vec<u8> {
    let mut nonce = [0u8; 16];
    random.fill(&mut nonce).unwrap();
    let scopes = Value::Array(Vec::from([
        ScopeEpoch { scope: String::from("conversation"), epoch: 1 }.to_value().unwrap(),
        ScopeEpoch { scope: String::from("core"), epoch: 1 }.to_value().unwrap(),
    ]));
    let members = Map::new()
        .with("kind", Value::text("session"))
        .unwrap()
        .with("account", Value::bytes(chain.account()))
        .unwrap()
        .with("bundle", Value::bytes(&chain.head().unwrap()))
        .unwrap()
        .with("scopes", scopes)
        .unwrap()
        .with("nbf", Value::Int(i64::try_from(T0).unwrap()))
        .unwrap()
        .with("exp", Value::Int(i64::try_from(T0 + 3_600_000).unwrap()))
        .unwrap()
        .with("nonce", Value::bytes(&nonce))
        .unwrap()
        .with("reads", Value::Int(100))
        .unwrap()
        .with("aud", Value::bytes(activation.id()))
        .unwrap();
    device.sign(ObjectType::Intent, &members, Role::Background, random).unwrap()
}

#[test]
fn a_dev_account_a_session_and_a_record_both_sides_read() {
    let random = &mut Counter(0);
    let device = DevDevice::generate(random).unwrap();
    let genesis = device.genesis(T0, &plans(), random).unwrap();
    let chain = Chain::verify(&[&genesis], Verifier::Development, None).unwrap();
    assert_eq!(Chain::verify(&[&genesis], Verifier::Production, None).err(), Some(Code::DevDevice));

    let activation = Activation::generate(random).unwrap();
    let intent = session_intent(&device, &chain, &activation, random);
    let sealed = device.seal_intent_keys(activation.key_object(), &intent, random).unwrap();
    let now = T0 + 60_000;
    let (verified, keys) = verify::open_intent_keys(&chain, &intent, now, &activation, &sealed).unwrap();
    assert_eq!(verified.signed.role, Role::Background);
    let mut keyring = Keyring::default();
    keyring.add(keys, &Source::of(&verified.id, &verified.body, None, None).unwrap()).unwrap();
    assert_eq!(keyring.scopes().len(), 2);

    let ctx = record_context("core", "memory", "m1", 1).unwrap();
    let record = keyring.seal(&chain, "core", &ctx, b"likes tea", now, random).unwrap();
    assert_eq!(&keyring.open(&chain, "core", &ctx, &record, now).unwrap().plaintext[..], b"likes tea");
    assert_eq!(&device.open(&chain, "core", &ctx, &record, Authentication::Required).unwrap().plaintext[..], b"likes tea");
    assert_eq!(keyring.open(&chain, "conversation", &ctx, &record, now).err(), Some(Code::WrongRecipient));
    let files = record_context("files", "doc", "d1", 1).unwrap();
    assert_eq!(keyring.seal(&chain, "files", &files, b"x", now, random).err(), Some(Code::ScopeNotGranted));
    let waiting = seal_to_current(&chain, "files", &files, b"x", now, random).unwrap();
    assert_eq!(keyring.open(&chain, "files", &files, &waiting, now).err(), Some(Code::WrongRecipient));
    assert_eq!(device.open(&chain, "files", &files, &waiting, Authentication::Required).err(), Some(Code::NotAuthenticated));

    keyring.drop_intent(&verified.id);
    assert_eq!(keyring.open(&chain, "core", &ctx, &record, now).err(), Some(Code::WrongRecipient));
}

#[test]
fn the_backend_checks_a_device_proof_and_the_activation_request() {
    let random = &mut Counter(100);
    let device = DevDevice::generate(random).unwrap();
    let genesis = device.genesis(T0, &plans(), random).unwrap();
    let chain = Chain::verify(&[&genesis], Verifier::Development, None).unwrap();
    let digest = verify::request_digest("staging", "POST", "/v1/changesets", b"{}").unwrap();

    let mut nonce = [0u8; 16];
    random.fill(&mut nonce).unwrap();
    let proof_members = Map::new()
        .with("account", Value::bytes(chain.account()))
        .unwrap()
        .with("bundle", Value::bytes(&chain.head().unwrap()))
        .unwrap()
        .with("request", Value::bytes(&digest))
        .unwrap()
        .with("at", Value::Int(i64::try_from(T0).unwrap()))
        .unwrap()
        .with("nonce", Value::bytes(&nonce))
        .unwrap();
    let proof = device.sign(ObjectType::RequestProof, &proof_members, Role::Background, random).unwrap();
    let verified = verify::verify_request_proof(&chain, &proof, &digest, KeyNeed::Any, None).unwrap();
    assert_eq!(verified.signed.device, *device.id());
    assert_eq!(verify::verify_request_proof(&chain, &proof, &digest, KeyNeed::Presence, None).err(), Some(Code::WrongKeyRole));

    let activation = Activation::generate(random).unwrap();
    let intent = session_intent(&device, &chain, &activation, random);
    let reader = verify::verify_intent(&chain, &intent, T0 + 1, IntentRole::Reader, None, &[], verify::Taken::Unproved).unwrap();
    let fields = ActivationRequestFields { account: chain.account(), intent: &reader.id, request: &digest, at: T0, nonce: &nonce };
    let request = make::activation_request(&activation, &fields, random).unwrap();
    let checked = verify::verify_activation_request(&chain, &intent, activation.key_object(), &request, &digest, None).unwrap();
    assert_eq!(checked.activation, *activation.id());
    let stranger = Activation::generate(random).unwrap();
    let forged = make::activation_request(&stranger, &fields, random).unwrap();
    assert_eq!(verify::verify_activation_request(&chain, &intent, stranger.key_object(), &forged, &digest, None).err(), Some(Code::WrongAudience));

    let event = Event::Read {
        intent: reader.id,
        items: Vec::from([Item::Record { scope: String::from("core"), kind: String::from("memory"), id: String::from("m1"), version: 1 }]),
    };
    let entry = seal_log_entry(&chain, &event, T0, T0 + 1, random).unwrap();
    let log = crate::unlock_log::log_context(chain.account()).unwrap();
    assert!(!device.open(&chain, "core", &log, &entry, Authentication::Optional).unwrap().authenticated);
    assert_eq!(seal_log_entry(&chain, &event, T0, T0 - 1, random).err(), Some(Code::LogUnavailable));
}

#[test]
fn a_dev_device_file_round_trips_and_refuses_another() {
    let random = &mut Counter(200);
    let device = DevDevice::generate(random).unwrap();
    let file = device.export().unwrap();
    let back = DevDevice::import(&file).unwrap();
    assert_eq!(back.id(), device.id());
    assert_eq!(back.kid(Role::Passcode).unwrap(), device.kid(Role::Passcode).unwrap());
    assert_eq!(DevDevice::import(&file[1..]).err(), Some(Code::InvalidObject));
    assert_eq!(device.key(Role::Biometric).err(), Some(Code::UnknownKey));
}

#[test]
fn a_routine_deposit_released_to_an_activation_binds_its_requests() {
    use crate::keyrelease::{KeyRelease, ReceiptFields, Redemption};
    use crate::verify::ReceiptBinding;

    let random = &mut Counter(300);
    let device = DevDevice::generate(random).unwrap();
    let genesis = device.genesis(T0, &plans(), random).unwrap();
    let chain = Chain::verify(&[&genesis], Verifier::Development, None).unwrap();
    let worker = KeyRelease::from_secrets(&[7u8; 32], &[8u8; 32]).unwrap();
    let (worker_sign, worker_recipient) = worker.public_keys().unwrap();

    let mut nonce = [0u8; 16];
    random.fill(&mut nonce).unwrap();
    let schedule = Value::Map(Map::new().with("every", Value::text("weekday")).unwrap());
    let scopes = Value::Array(Vec::from([ScopeEpoch { scope: String::from("core"), epoch: 1 }.to_value().unwrap()]));
    let members = Map::new()
        .with("kind", Value::text("routine"))
        .unwrap()
        .with("account", Value::bytes(chain.account()))
        .unwrap()
        .with("bundle", Value::bytes(&chain.head().unwrap()))
        .unwrap()
        .with("scopes", scopes)
        .unwrap()
        .with("nbf", Value::Int(i64::try_from(T0).unwrap()))
        .unwrap()
        .with("exp", Value::Int(i64::try_from(T0 + 86_400_000).unwrap()))
        .unwrap()
        .with("nonce", Value::bytes(&nonce))
        .unwrap()
        .with("reads", Value::Int(10))
        .unwrap()
        .with("routine", Value::text("AAECAwQFBgcICQoLDA0ODw"))
        .unwrap()
        .with("schedule", schedule)
        .unwrap()
        .with("releases", Value::Int(5))
        .unwrap();
    assert_eq!(device.sign(ObjectType::Intent, &members, Role::Background, random).err(), None);
    let routine = device.sign(ObjectType::Intent, &members, Role::Passcode, random).unwrap();
    assert_eq!(
        verify::verify_intent(
            &chain,
            &device.sign(ObjectType::Intent, &members, Role::Background, random).unwrap(),
            T0 + 1,
            IntentRole::Background,
            None,
            &[],
            verify::Taken::Unproved
        )
        .err(),
        Some(Code::WrongKeyRole)
    );
    let deposit = device.deposit(&worker_recipient, &routine, random).unwrap();
    let redemption = Redemption { chain: &chain, intent: &routine, parent: None, cancelled: &[], now: T0 + 1, deposit: &deposit };
    let (_, arrived, scopes) = worker.open_deposit(&redemption, verify::Taken::Unproved).unwrap();
    assert_eq!(scopes.len(), 1);
    let (verified, deposit_id, releasable) = worker.redeem(&redemption).unwrap();
    assert_eq!((deposit_id, releasable.clone()), (arrived, scopes));

    let activation = Activation::generate(random).unwrap();
    let fields = ReceiptFields { seq: 1, prev: None, scopes: &releasable, due: T0 + 1 };
    let (receipt, release) = worker.release(&redemption, activation.key_object(), &fields, random).unwrap();
    let keys = verify::open_release(&chain, &worker_sign, &receipt, &routine, &activation, &release).unwrap();
    let receipt_check = verify::verify_receipt(&worker_sign, chain.account(), &receipt, None).unwrap();
    let mut keyring = Keyring::default();
    keyring.add(keys, &Source::of(&verified.id, &verified.body, None, Some(receipt_check.id)).unwrap()).unwrap();
    let ctx = record_context("core", "brief", "b1", 1).unwrap();
    let record = keyring.seal(&chain, "core", &ctx, b"weather", T0 + 3, random).unwrap();
    assert_eq!(&device.open(&chain, "core", &ctx, &record, Authentication::Required).unwrap().plaintext[..], b"weather");

    let digest = verify::request_digest("staging", "GET", "/v1/records/core/brief/b1", b"").unwrap();
    let fields = ActivationRequestFields { account: chain.account(), intent: &verified.id, request: &digest, at: T0, nonce: &nonce };
    let request = make::activation_request(&activation, &fields, random).unwrap();
    let binding = Some(ReceiptBinding { receipt: &receipt, keyrelease_pk: &worker_sign });
    assert!(verify::verify_activation_request(&chain, &routine, activation.key_object(), &request, &digest, binding).is_ok());
    assert_eq!(verify::verify_activation_request(&chain, &routine, activation.key_object(), &request, &digest, None).err(), Some(Code::WrongAudience));
    let other = Activation::generate(random).unwrap();
    let stolen = make::activation_request(&other, &fields, random).unwrap();
    assert_eq!(verify::verify_activation_request(&chain, &routine, other.key_object(), &stolen, &digest, binding).err(), Some(Code::WrongAudience));
    // Each release redeems again: the next one, a later occurrence, goes through as long as the redemption does.
    let again = ReceiptFields { seq: 2, prev: Some(&receipt_check.id), scopes: &releasable, due: T0 + 2 };
    let next = verify::verify_receipt(
        &worker_sign,
        chain.account(),
        &worker.release(&redemption, activation.key_object(), &again, random).unwrap().0,
        Some(receipt_check),
    );
    assert_eq!(next.map(|receipt| receipt.seq), Ok(2));
    assert_eq!(deposit_id, crate::hash::object_id(&deposit).unwrap());
}

#[test]
fn recovery_words_open_the_wrap_and_a_device_log_entry_carries_a_pin_that_counts() {
    use crate::unlock_log::{Head, SignedPin, log_context, log_pin_signed_with};

    let random = &mut Counter(400);
    let device = DevDevice::generate(random).unwrap();
    let genesis = device.genesis(T0, &plans(), random).unwrap();
    let chain = Chain::verify(&[&genesis], Verifier::Development, None).unwrap();
    let (words, wrap) = device.recovery(&chain, random).unwrap();
    let recovered = DevDevice::recover(&chain, &words, &wrap, random).unwrap();
    assert_eq!(recovered.identity().unwrap().public().unwrap(), device.identity().unwrap().public().unwrap());
    assert_ne!(recovered.id(), device.id());
    let mut wrong: Vec<&str> = words.split(' ').collect();
    wrong.swap(0, 1);
    assert!(DevDevice::recover(&chain, &wrong.join(" "), &wrap, random).is_err());

    let pin = Head { seq: 3, hash: [9u8; 32] };
    let entry = device.log_entry(&chain, b"an intent's bytes", T0, T0 + 1, Some(pin), random).unwrap();
    let opened = device.open(&chain, "core", &log_context(chain.account()).unwrap(), &entry, Authentication::Required).unwrap();
    let body = crate::object::decode(ObjectType::UnlockLogEntry, &opened.plaintext).unwrap();
    let carried = body.map.get("pin").and_then(Value::as_map).unwrap();
    let signed = SignedPin {
        seq: 3,
        hash: &[9u8; 32],
        by: carried.get("by").and_then(Value::as_bytes).unwrap(),
        sig: carried.get("sig").and_then(Value::as_bytes).unwrap(),
    };
    let signature = log_pin_signed_with(chain.account(), &signed, &chain.ever_known_keys(), chain.known_keys()).unwrap();
    assert!(signature.signed && signature.current);
    assert_eq!(signature.device, Some(*device.id()));
}

#[test]
fn a_log_pin_a_passkey_signed_does_not_count_but_the_same_key_as_a_full_devices_does() {
    use crate::chain::KnownKey;
    use crate::es256::PrivateKey;
    use crate::hash::sha256;
    use crate::unlock_log::{SignedPin, log_pin_input, log_pin_signed_with};

    let random = &mut Counter(500);
    let key = PrivateKey::generate(random).unwrap();
    let account = [1u8; 32];
    let hash = [9u8; 32];
    let sig = key.sign(&log_pin_input(&account, 3, &hash).unwrap(), random).unwrap();
    let kid = sha256(b"a key id");
    let known = |role| KnownKey { kid, role, pk: key.public().unwrap().to_vec(), device: [2u8; 16], until: None };
    let pin = SignedPin { seq: 3, hash: &hash, by: &kid, sig: &sig };

    // Rule 250: a passkey signs no log pin, though the signature verifies under its key.
    let passkey = [known(Role::Passkey)];
    let refused = log_pin_signed_with(&account, &pin, &passkey, &passkey).unwrap();
    assert!(!refused.signed && !refused.current);
    assert_eq!(refused.device, None);
    // The control: the same key and signature under a full device's role count.
    let biometric = [known(Role::Biometric)];
    let counted = log_pin_signed_with(&account, &pin, &biometric, &biometric).unwrap();
    assert!(counted.signed && counted.current);
    assert_eq!(counted.device, Some([2u8; 16]));
}

#[test]
fn phone_pairs_vault_web_device_end_to_end() {
    use crate::object::{Change, entry_hash};
    use crate::pair::{Kind, Opened, Pairing, Party, Terms, change_head_members, change_members};
    use crate::vault_items::{self, Record};

    let random = &mut Counter(700);
    let until = T0 + 86_400_000;
    // The phone: an account that keeps a vault, on staging (rule 249's environment), and a login it saved there.
    let (phone, _, genesis, chain) = account_with_web_entries(random, &vault_plans(), 0, until, Environment::STAGING);
    let id = vault_items::new_id(random).unwrap();
    let place = Record { kind: "login", id: &id, version: 1 };
    let login = Map::new()
        .with("origins", Value::Array(Vec::from([Value::text("https://login.example.com")])))
        .unwrap()
        .with("password", Value::text("hunter2 correct"))
        .unwrap();
    let sealed_login = phone.root().seal_vault(&chain, &place, &login, T0 + 1, random).unwrap();

    // The browser's keys, and the pairing the phone scanned: the browser joins, a vault-only device, on a key page of staging's.
    let (background, passkey) = (PrivateKey::generate(random).unwrap(), PrivateKey::generate(random).unwrap());
    let exp = T0 + 60_000;
    let (mut browser, secret) = Pairing::create("staging", Kind::Device, Party::Joiner, exp, random).unwrap();
    let terms = Terms { env: String::from("staging"), kind: Kind::Device, initiator: Party::Joiner, exp, pairing: browser.pairing().unwrap() };
    let mut scanner = Pairing::join(terms, &secret, random).unwrap();
    let (browser_share, scanner_share) = (browser.share().unwrap(), scanner.share().unwrap());
    browser.finish(&scanner_share, T0).unwrap();
    scanner.finish(&browser_share, T0).unwrap();

    let join = browser.web_join(&background.public().unwrap(), &passkey.public().unwrap(), &["vault"], until, random).unwrap();
    let (sig, assertion) = passkey_assertion(&passkey, &join.challenge, &Environment::STAGING);
    let (offer_box, _) = browser.web_offer("Firefox on Linux", &sig, &assertion).unwrap();

    // The phone shows what is asked, then approves: a head adding the entry, and the transfer of the vault's secret.
    let asked = scanner.open_offer(&chain, &offer_box).unwrap();
    let web = asked.web.clone().unwrap();
    assert_eq!(web.scopes, Vec::from([String::from("vault")]));
    let entry = asked.device.as_ref().unwrap();
    let members = change_members(&chain, Change::Add(entry_hash(&entry.to_value().unwrap()).unwrap()), T0 + 2).unwrap();
    let statement = phone.sign(ObjectType::DeviceChange, &members, Role::Passcode, random).unwrap();
    let head = phone.sign_head(&change_head_members(&chain, &statement, Some(entry), T0 + 2).unwrap(), random).unwrap();
    let transfer = scanner.transfer_web(&chain, &head, phone.root()).unwrap();

    // The browser holds the vault's secret, and not the account key nor any other scope's.
    let Opened::Web { device, chain: joined, head: posted } =
        browser.open_transfer(&transfer, Verifier::Development, Some(core::slice::from_ref(&genesis)), Some(chain.account())).unwrap()
    else {
        panic!("a web entry's transfer gives a web device");
    };
    assert_eq!(posted, head);
    assert_eq!(device.epochs(), Vec::from([(String::from("vault"), 1)]));
    assert!(device.scope_secret("core", 1).is_none());
    let secret = device.scope_secret("vault", 1).unwrap();
    let opened = vault_items::open(secret.expose(), 32, joined.account(), &place, None, &sealed_login).unwrap();
    assert_eq!(opened.get("password").and_then(Value::as_text), Some("hunter2 correct"));
    // The head lists the entry, and a key of it is a known signer while the entry lasts.
    let listed = joined.last().devices.iter().find(|listed| listed.id == *device.id()).unwrap();
    assert!(listed.web.is_some());
    assert!(joined.signer(&listed.keys.first().unwrap().kid().unwrap(), Some(T0 + 3)).is_some());
    // The pairing is spent on both sides.
    assert_eq!(scanner.transfer_web(&chain, &head, phone.root()).err(), Some(Code::Internal));
}
