//! A pairing end to end, as two devices and a browser run it over the backend's relay: the handshake on both sides, the offer, the
//! approver's statement and head, the transfer, and what the joiner gets; a browser's grant and its companion proof; and what each side
//! refuses to do twice.

use alloc::string::String;
use alloc::vec::Vec;

use crate::cbor::{Map, Value};
use crate::chain::{Chain, Verifier};
use crate::check::ScopeEpoch;
use crate::dev::DevDevice;
use crate::error::Code;
use crate::es256::PrivateKey;
use crate::fill::{self, FillKey, HostKeyFields};
use crate::hash::{self, KeyAlg, key_id};
use crate::keys::{Activation, Ark};
use crate::make;
use crate::object::{Assertion, MAX_WEB_ENTRIES};
use crate::object::{BundleHead, CancelTarget, Change, Marker, ObjectType, Role, entry_hash};
use crate::pair::{self, CompanionFields, Joined, Joining, JoiningKeys, Kind, Offer, Opened, Pairing, Party, Step, Terms, change_head_members, change_members};
use crate::passkey::Environment;
use crate::platform::PlatformKey;
use crate::secret::Secret;
use crate::test_support::{Counter, T0, account_with_a_web_entry, account_with_web_entries, passkey_assertion, plans, vault_plans};
use crate::verify::{self, IntentRole};

const EXP: u64 = T0 + 60_000;

/// An approver's dev device with its account's genesis and chain, and a pairing of `kind` the joiner made, keyed on both sides.
fn paired(kind: Kind, random: &mut Counter) -> (DevDevice, Vec<u8>, Chain, Pairing, Pairing) {
    let approver = DevDevice::generate(random).unwrap();
    let genesis = approver.genesis(T0, &plans(), random).unwrap();
    let chain = Chain::verify(&[&genesis], Verifier::Development, None).unwrap();
    let (joiner, other) = keyed(kind, random);
    (approver, genesis, chain, joiner, other)
}

/// A pairing of `kind` the joiner made, keyed on both sides: the joiner's and the approver's.
fn keyed(kind: Kind, random: &mut Counter) -> (Pairing, Pairing) {
    let (mut joiner, secret) = Pairing::create("staging", kind, Party::Joiner, EXP, random).unwrap();
    assert!(pair::is_secret(&secret));
    let terms = Terms { env: String::from("staging"), kind, initiator: Party::Joiner, exp: EXP, pairing: joiner.pairing().unwrap() };
    let mut other = Pairing::join(terms, &secret, random).unwrap();
    let (joiner_share, other_share) = (joiner.share().unwrap(), other.share().unwrap());
    joiner.finish(&other_share, T0).unwrap();
    other.finish(&joiner_share, T0).unwrap();
    (joiner, other)
}

fn platform_keys(random: &mut Counter) -> Vec<PlatformKey> {
    [Role::Background, Role::Biometric].into_iter().map(|role| PlatformKey { role, public: PrivateKey::generate(random).unwrap().public().unwrap() }).collect()
}

/// The approver's half for a device: the statement adding the offered entry, the head carrying it, and the sealed transfer.
fn approve_device(approver: &DevDevice, chain: &Chain, pairing: &mut Pairing, offered: &Offer, random: &mut Counter) -> (Vec<u8>, Vec<u8>) {
    let entry = offered.device.as_ref().unwrap();
    let members = change_members(chain, Change::Add(entry_hash(&entry.to_value().unwrap()).unwrap()), T0 + 1).unwrap();
    let statement = approver.sign(ObjectType::DeviceChange, &members, Role::Passcode, random).unwrap();
    let head = approver.sign_head(&change_head_members(chain, &statement, Some(entry), T0 + 1).unwrap(), random).unwrap();
    let transfer = pairing.transfer_device(chain, &head, approver.root()).unwrap();
    (head, transfer)
}

#[test]
fn a_new_phone_joins_through_a_full_device_and_holds_the_account() {
    let random = &mut Counter(0);
    let (approver, genesis, chain, mut joiner, mut other) = paired(Kind::Device, random);
    let (offer_box, offer) = joiner.offer("Pixel 9 on Android 17", Joining::Device(JoiningKeys::Platform(platform_keys(random), None)), random).unwrap();
    let opened = other.open_offer(&chain, &offer_box).unwrap();
    assert_eq!(opened, offer);
    let (head, transfer) = approve_device(&approver, &chain, &mut other, &opened, random);
    let Opened::Device { joined: Joined::Platform(device, pinned), head: transferred } =
        joiner.open_transfer(&transfer, Verifier::Development, Some(core::slice::from_ref(&genesis)), Some(chain.account())).unwrap()
    else {
        panic!("a device's transfer gives a platform device");
    };
    assert_eq!(*pinned.account(), *chain.account());
    assert_eq!(pinned.seq().unwrap(), 1);
    assert_eq!(pinned.head().unwrap(), hash::object_id(&crate::object::decode(ObjectType::Bundle, &head).unwrap().body).unwrap());
    // The joiner gets the head's bytes as the approver signed them, which it posts itself; the chain they extend is the one it pinned.
    assert_eq!(transferred, head);
    let mut posted = Chain::verify(&[&genesis], Verifier::Development, None).unwrap();
    posted.extend(&transferred).unwrap();
    assert_eq!(posted.head().unwrap(), pinned.head().unwrap());
    assert_eq!(device.id(), &offer.device.unwrap().id);
    assert_eq!(device.identity().unwrap().public().unwrap(), *chain.identity());
    // The pairing is spent on both sides: no second offer, transfer or open.
    assert_eq!(joiner.open_transfer(&transfer, Verifier::Development, Some(&[genesis]), None).err(), Some(Code::Internal));
    assert_eq!(other.transfer_device(&chain, &head, approver.root()).err(), Some(Code::Internal));
}

#[test]
fn a_computer_whose_keys_are_kept_in_software_joins_marked_soft_and_production_takes_it() {
    let random = &mut Counter(5);
    let (approver, genesis, chain, mut joiner, mut other) = paired(Kind::Device, random);
    let passcode = [Role::Background, Role::Passcode].map(|role| PlatformKey { role, public: PrivateKey::generate(random).unwrap().public().unwrap() });
    // A biometric key can't be offered marked soft (rule 244): nothing is offered, and the pairing still waits for an offer.
    let refused = joiner.offer("Linux", Joining::Device(JoiningKeys::Platform(platform_keys(random), Some(Marker::Soft))), random);
    assert_eq!(refused.err(), Some(Code::InvalidObject));
    let (offer_box, offer) = joiner.offer("Linux", Joining::Device(JoiningKeys::Platform(passcode.to_vec(), Some(Marker::Soft))), random).unwrap();
    assert!(offer.device.as_ref().unwrap().soft);
    let opened = other.open_offer(&chain, &offer_box).unwrap();
    let (head, transfer) = approve_device(&approver, &chain, &mut other, &opened, random);
    let Opened::Device { joined: Joined::Platform(device, _), .. } =
        joiner.open_transfer(&transfer, Verifier::Development, Some(core::slice::from_ref(&genesis)), None).unwrap()
    else {
        panic!("a device's transfer gives a platform device");
    };
    assert_eq!(device.marker(), Some(Marker::Soft));
    assert_eq!(device.device_entry().unwrap(), offer.device.unwrap().to_value().unwrap(), "the device is listed as it offered itself");
    // The approver's dev device keeps the chain off production; the head's soft entry alone would pass there (rule 63 names `dev` only).
    let listed = crate::object::decode(ObjectType::Bundle, &head).unwrap();
    let devices = BundleHead::from_decoded(&listed).unwrap().devices;
    assert!(devices.iter().any(|entry| entry.soft && !entry.dev));
}

#[test]
fn a_dev_device_joins_and_signs_as_a_listed_device() {
    let random = &mut Counter(10);
    let (approver, genesis, chain, mut joiner, mut other) = paired(Kind::Device, random);
    let keys = JoiningKeys::Dev { background: PrivateKey::generate(random).unwrap(), passcode: PrivateKey::generate(random).unwrap() };
    let (offer_box, _) = joiner.offer("terminal", Joining::Device(keys), random).unwrap();
    let opened = other.open_offer(&chain, &offer_box).unwrap();
    assert!(opened.device.as_ref().unwrap().dev);
    let (head, transfer) = approve_device(&approver, &chain, &mut other, &opened, random);
    let Opened::Device { joined: Joined::Dev(device, pinned), head: transferred } =
        joiner.open_transfer(&transfer, Verifier::Development, Some(&[genesis]), None).unwrap()
    else {
        panic!("a dev joiner gets a dev device");
    };
    assert_eq!(transferred, head);
    let proof = Map::new()
        .with("account", Value::bytes(pinned.account()))
        .unwrap()
        .with("bundle", Value::bytes(&pinned.head().unwrap()))
        .unwrap()
        .with("aud", Value::bytes(&[1; 32]))
        .unwrap()
        .with("challenge", Value::bytes(&[2; 32]))
        .unwrap();
    let signed = device.sign(ObjectType::Connection, &proof, Role::Background, random).unwrap();
    assert_eq!(verify::verify_connection(&pinned, &signed, &[1; 32], &[2; 32], None).unwrap().device, *device.id());
}

#[test]
fn a_side_that_took_another_code_opens_nothing_and_a_box_opens_once() {
    let random = &mut Counter(20);
    let (mut joiner, secret) = Pairing::create("staging", Kind::Browser, Party::Joiner, EXP, random).unwrap();
    let pairing = joiner.pairing().unwrap();
    let wrong = if secret.starts_with('2') { "3" } else { "2" };
    let mistaken = String::from(wrong) + secret.get(1..).unwrap();
    let terms = Terms { env: String::from("staging"), kind: Kind::Browser, initiator: Party::Joiner, exp: EXP, pairing };
    let mut other = Pairing::join(terms, &mistaken, random).unwrap();
    let (joiner_share, other_share) = (joiner.share().unwrap(), other.share().unwrap());
    joiner.finish(&other_share, T0).unwrap();
    other.finish(&joiner_share, T0).unwrap();
    let session = PrivateKey::generate(random).unwrap().public().unwrap();
    let (offer_box, _) = joiner.offer("Chrome on macOS", Joining::Browser(session), random).unwrap();
    let approver = DevDevice::generate(random).unwrap();
    let chain = Chain::verify(&[approver.genesis(T0, &plans(), random).unwrap()], Verifier::Development, None).unwrap();
    assert_eq!(other.open_offer(&chain, &offer_box).err(), Some(Code::WrongCode));
    // That box key is used up: the same box, or one sent again, is never taken a second time.
    assert_eq!(other.open_offer(&chain, &offer_box).err(), Some(Code::Internal));
    assert!(pair::is_secret(&mistaken));
}

#[test]
fn a_share_after_the_codes_time_or_of_the_identity_ends_the_handshake() {
    let random = &mut Counter(30);
    let (mut late, _) = Pairing::create("staging", Kind::Device, Party::Approver, EXP, random).unwrap();
    assert_eq!(late.finish(&[7; 32], EXP + pair::SKEW).err(), Some(Code::Expired));
    assert_eq!(late.finish(&[7; 32], T0).err(), Some(Code::Internal), "a refused handshake is spent");
    let (mut early, _) = Pairing::create("staging", Kind::Device, Party::Approver, EXP, random).unwrap();
    assert_eq!(early.finish(&[0; 32], EXP + pair::SKEW - 1).err(), Some(Code::InvalidShare));
}

#[test]
fn a_browser_gets_its_grant_and_proves_itself_with_the_session_key() {
    let random = &mut Counter(40);
    let (approver, _, chain, mut joiner, mut other) = paired(Kind::Browser, random);
    let session_key = PrivateKey::generate(random).unwrap();
    let session = session_key.public().unwrap();
    let (offer_box, _) = joiner.offer("Chrome on macOS", Joining::Browser(session), random).unwrap();
    assert_eq!(other.open_offer(&chain, &offer_box).unwrap().browser, Some(session));
    let scopes = ["conversation", "core"].map(|scope| ScopeEpoch { scope: String::from(scope), epoch: 1 }.to_value().unwrap());
    let grant_members = Map::new()
        .with("kind", Value::text("web"))
        .unwrap()
        .with("account", Value::bytes(chain.account()))
        .unwrap()
        .with("bundle", Value::bytes(&chain.head().unwrap()))
        .unwrap()
        .with("scopes", Value::Array(Vec::from(scopes)))
        .unwrap()
        .with("nbf", Value::Int(i64::try_from(T0).unwrap()))
        .unwrap()
        .with("exp", Value::Int(i64::try_from(T0 + 43_200_000).unwrap()))
        .unwrap()
        .with("nonce", Value::bytes(&[5; 16]))
        .unwrap()
        .with("reads", Value::Int(1_000_000))
        .unwrap()
        .with("releases", Value::Int(100_000))
        .unwrap()
        .with("browser", Value::bytes(&session))
        .unwrap();
    let grant = approver.sign(ObjectType::Intent, &grant_members, Role::Passcode, random).unwrap();
    let transfer = other.transfer_browser(&chain, &grant, None).unwrap();
    let Opened::Browser { account, grant: held, id, exp, .. } = joiner.open_transfer::<Vec<u8>>(&transfer, Verifier::Development, None, None).unwrap() else {
        panic!("a browser's transfer gives a grant");
    };
    assert_eq!((account, held.as_slice(), exp), (*chain.account(), grant.as_slice(), T0 + 43_200_000));

    // The browser's companion proof: the core's body, WebCrypto's signature (here the library's, with any s), made low by the core.
    let activation = Activation::generate(random).unwrap();
    let challenge = [9u8; 32];
    let fields = CompanionFields { account: &account, grant: &id, browser: &session, aud: activation.id(), challenge: &challenge };
    let (body, message) = pair::companion_body(&fields).unwrap();
    let signature = session_key.sign(&message, random).unwrap();
    let proof = pair::companion_proof(&body, &session, &signature).unwrap();
    let verified = verify::verify_companion(&chain, &grant, T0, &[], &proof, activation.id(), Some(&challenge)).unwrap();
    assert_eq!(verified.id, id);
    assert_eq!(verify::verify_companion(&chain, &grant, T0, &[], &proof, activation.id(), None).unwrap().id, id);
    assert_eq!(verify::verify_companion(&chain, &grant, T0, &[], &proof, activation.id(), Some(&[0; 32])).err(), Some(Code::WrongChallenge));
    let other_key = PrivateKey::generate(random).unwrap();
    assert_eq!(pair::companion_proof(&body, &other_key.public().unwrap(), &signature).err(), Some(Code::UnknownKey));
    let forged = other_key.sign(&message, random).unwrap();
    assert_eq!(pair::companion_proof(&body, &session, &forged).err(), Some(Code::BadSignature));
    // The grant is a web intent: the Durable Object's activation role takes none.
    assert_eq!(
        verify::verify_intent(&chain, &grant, T0, IntentRole::Activation(activation.id()), None, &[], verify::Taken::Unproved).err(),
        Some(Code::WrongAudience)
    );
    assert_eq!(key_id(KeyAlg::Named("es256"), &session).unwrap().len(), 32);
}

/// A web grant's members for `session`, of `chain`'s account and naming its last head, as an approver signs one (rule 116).
fn web_members(chain: &Chain, session: &[u8; 65]) -> Map {
    let scopes = ["conversation", "core"].map(|scope| ScopeEpoch { scope: String::from(scope), epoch: 1 }.to_value().unwrap());
    Map::new()
        .with("kind", Value::text("web"))
        .unwrap()
        .with("account", Value::bytes(chain.account()))
        .unwrap()
        .with("bundle", Value::bytes(&chain.head().unwrap()))
        .unwrap()
        .with("scopes", Value::Array(Vec::from(scopes)))
        .unwrap()
        .with("nbf", Value::Int(i64::try_from(T0).unwrap()))
        .unwrap()
        .with("exp", Value::Int(i64::try_from(T0 + 43_200_000).unwrap()))
        .unwrap()
        .with("nonce", Value::bytes(&[5; 16]))
        .unwrap()
        .with("reads", Value::Int(1_000_000))
        .unwrap()
        .with("releases", Value::Int(100_000))
        .unwrap()
        .with("browser", Value::bytes(session))
        .unwrap()
}

#[test]
fn a_web_grant_carries_the_head_the_browser_pins_and_its_session_key_proves_a_home_channel() {
    let random = &mut Counter(45);
    let (approver, genesis, chain, mut joiner, mut other) = paired(Kind::Browser, random);
    let session_key = PrivateKey::generate(random).unwrap();
    let session = session_key.public().unwrap();
    let (offer_box, _) = joiner.offer("Chrome on macOS", Joining::Browser(session), random).unwrap();
    other.open_offer(&chain, &offer_box).unwrap();
    let grant = approver.sign(ObjectType::Intent, &web_members(&chain, &session), Role::Passcode, random).unwrap();
    // From version 1.33 the approver sends the chain's last head beside a web grant too (rule 285), checked as a hands grant's is.
    assert_eq!(other.transfer_browser(&chain, &grant, Some(&[0; 40])).err(), Some(Code::Malformed));
    let transfer = other.transfer_browser(&chain, &grant, Some(&genesis)).unwrap();
    let Opened::Browser { account, id, head, .. } = joiner.open_transfer::<Vec<u8>>(&transfer, Verifier::Development, None, None).unwrap() else {
        panic!("a browser's transfer gives a grant");
    };
    assert_eq!(head.as_deref(), Some(genesis.as_slice()));

    // Its channel proof: the core's body under the grant, WebCrypto's signature made low by the core, verified as the runtime verifies one.
    let hash = [6u8; 32];
    let (body, message) = crate::home::browser_channel_proof_body(&account, &chain.head().unwrap(), &hash, &id, &session).unwrap();
    let signature = session_key.sign(&message, random).unwrap();
    let proof = crate::home::browser_channel_proof(&body, &session, &signature).unwrap();
    let grant_check = crate::home::ChannelGrant { intent: &grant, cancelled: &[] };
    let opened = crate::home::verify_channel_proof(&chain, &proof, &hash, T0, Some(grant_check)).unwrap();
    assert!(matches!(opened, crate::home::ChannelOpener::Grant { grant: named, .. } if named == id));
    let stranger = PrivateKey::generate(random).unwrap();
    assert_eq!(crate::home::browser_channel_proof(&body, &stranger.public().unwrap(), &signature).err(), Some(Code::UnknownKey));
    let forged = stranger.sign(&message, random).unwrap();
    assert_eq!(crate::home::browser_channel_proof(&body, &session, &forged).err(), Some(Code::BadSignature));
}

#[test]
fn a_web_grant_from_an_older_approver_carries_no_head_and_one_naming_another_head_is_refused() {
    let random = &mut Counter(46);
    let (approver, _, chain, mut joiner, mut other) = paired(Kind::Browser, random);
    let session = PrivateKey::generate(random).unwrap().public().unwrap();
    let (offer_box, _) = joiner.offer("Chrome", Joining::Browser(session), random).unwrap();
    other.open_offer(&chain, &offer_box).unwrap();
    let grant = approver.sign(ObjectType::Intent, &web_members(&chain, &session), Role::Passcode, random).unwrap();
    // The approver's core takes a head only as the chain's last, the one the grant names.
    let stranger_genesis = DevDevice::generate(random).unwrap().genesis(T0, &plans(), random).unwrap();
    assert_eq!(other.transfer_browser(&chain, &grant, Some(&stranger_genesis)).err(), Some(Code::WrongAccount));
    let transfer = other.transfer_browser(&chain, &grant, None).unwrap();
    let Opened::Browser { head, .. } = joiner.open_transfer::<Vec<u8>>(&transfer, Verifier::Development, None, None).unwrap() else {
        panic!("a browser's transfer gives a grant");
    };
    assert_eq!(head, None);
}

#[test]
fn a_web_grant_with_a_head_may_be_signed_with_the_background_key_and_never_with_a_web_entrys() {
    let random = &mut Counter(47);
    let (device, browser, head, chain) = account_with_a_web_entry(random, T0 + 86_400_000);
    let opened = |signer: &DevDevice, role: Role, random: &mut Counter| {
        let (mut joiner, mut other) = keyed(Kind::Browser, random);
        let session = PrivateKey::generate(random).unwrap().public().unwrap();
        // A web offer says nothing of `background` (it is a hands offer's word), and the grant is the web intent an approver of 1.35 signs with it.
        let (offer_box, sent) = joiner.offer("Chrome", Joining::Browser(session), random).unwrap();
        assert!(!sent.background);
        other.open_offer(&chain, &offer_box).unwrap();
        let grant = signer.sign(ObjectType::Intent, &web_grant_members(&chain, &session), role, random).unwrap();
        let transfer = other.transfer_browser(&chain, &grant, Some(&head)).unwrap();
        joiner.open_transfer::<Vec<u8>>(&transfer, Verifier::Development, None, None).err()
    };
    assert_eq!(opened(&device, Role::Background, random), None);
    assert_eq!(opened(&device, Role::Passcode, random), None);
    assert_eq!(opened(&browser, Role::Background, random), Some(Code::WrongKeyRole));
}

#[test]
fn the_approver_seals_no_transfer_for_a_head_that_doesnt_add_the_offered_entry() {
    let random = &mut Counter(50);
    let (approver, _, chain, mut joiner, mut other) = paired(Kind::Device, random);
    let (offer_box, _) = joiner.offer("Pixel", Joining::Device(JoiningKeys::Platform(platform_keys(random), None)), random).unwrap();
    let opened = other.open_offer(&chain, &offer_box).unwrap();
    let stranger = crate::object::Device { id: [3; 16], dev: false, soft: false, keys: opened.device.as_ref().unwrap().keys.clone(), web: None };
    let members = change_members(&chain, Change::Add(entry_hash(&stranger.to_value().unwrap()).unwrap()), T0).unwrap();
    let statement = approver.sign(ObjectType::DeviceChange, &members, Role::Passcode, random).unwrap();
    let head = approver.sign_head(&change_head_members(&chain, &statement, Some(&stranger), T0).unwrap(), random).unwrap();
    assert_eq!(other.transfer_device(&chain, &head, approver.root()).err(), Some(Code::WrongDevice));
    // A statement whose entry isn't the one given is refused before any head is signed.
    assert_eq!(change_head_members(&chain, &statement, opened.device.as_ref(), T0).err(), Some(Code::InvalidObject));
}

#[test]
fn a_transfer_box_past_its_steps_limit_is_too_large() {
    let random = &mut Counter(60);
    let (_, _, _, mut joiner, _) = paired(Kind::Browser, random);
    let session = PrivateKey::generate(random).unwrap().public().unwrap();
    joiner.offer("Chrome", Joining::Browser(session), random).unwrap();
    let oversized = alloc::vec![0u8; Step::Transfer.limit() + 1];
    assert_eq!(joiner.open_transfer::<Vec<u8>>(&oversized, Verifier::Development, None, None).err(), Some(Code::TooLarge));
}

#[test]
fn a_secret_is_five_symbols_of_the_alphabet_each_drawn_uniformly() {
    let random = &mut Counter(70);
    let mut seen = [0u32; 31];
    for _ in 0..400 {
        let secret = pair::new_secret(random).unwrap();
        assert!(pair::is_secret(&secret));
        for byte in secret.bytes() {
            seen[pair::ALPHABET.iter().position(|symbol| *symbol == byte).unwrap()] += 1;
        }
    }
    // 2000 symbols over 31: every symbol turns up.
    assert!(seen.iter().all(|count| *count > 20), "{seen:?}");
}

/// A hands intent's members: no scope, no budget, the session key, and the label in `ext`.
fn hands_members(chain: &Chain, session: &[u8; 65], label: &str, span: u64) -> Map {
    Map::new()
        .with("kind", Value::text("hands"))
        .unwrap()
        .with("account", Value::bytes(chain.account()))
        .unwrap()
        .with("bundle", Value::bytes(&chain.head().unwrap()))
        .unwrap()
        .with("scopes", Value::Array(Vec::new()))
        .unwrap()
        .with("nbf", Value::Int(i64::try_from(T0).unwrap()))
        .unwrap()
        .with("exp", Value::Int(i64::try_from(T0).unwrap().saturating_add(i64::try_from(span).unwrap())))
        .unwrap()
        .with("nonce", Value::bytes(&[6; 16]))
        .unwrap()
        .with("browser", Value::bytes(session))
        .unwrap()
        .with("ext", Value::Map(Map::new().with("label", Value::text(label)).unwrap()))
        .unwrap()
}

#[test]
fn an_extension_gets_a_hands_grant_and_the_head_and_proves_itself_with_its_own_proof() {
    let random = &mut Counter(80);
    let (approver, genesis, chain, mut joiner, mut other) = paired(Kind::Browser, random);
    let session_key = PrivateKey::generate(random).unwrap();
    let session = session_key.public().unwrap();
    let (offer_box, sent) = joiner.offer("Work laptop", Joining::Hands(session), random).unwrap();
    assert!(sent.hands);
    let opened = other.open_offer(&chain, &offer_box).unwrap();
    assert!(opened.hands && opened.label == "Work laptop");
    // The offer's label is the extension's own word; the grant carries the name the person confirmed for the computer (rule 200), which differs.
    let grant = approver.sign(ObjectType::Intent, &hands_members(&chain, &session, "Jack's laptop", 604_800_000), Role::Passcode, random).unwrap();

    // The approver refuses a hands grant without the head, with a head that isn't its last, and a web grant for hands.
    assert_eq!(other.transfer_browser(&chain, &grant, None).err(), Some(Code::InvalidObject));
    assert_eq!(other.transfer_browser(&chain, &grant, Some(&[0; 40])).err(), Some(Code::Malformed));
    // A grant with a wrong head is refused for the head, whatever name it carries.
    let both = set(&hands_members(&chain, &session, "Other", 604_800_000), "bundle", Value::bytes(&[7; 32]));
    let both = approver.sign(ObjectType::Intent, &both, Role::Passcode, random).unwrap();
    assert_eq!(other.transfer_browser(&chain, &both, Some(&genesis)).err(), Some(Code::UnknownBundleHead));

    let transfer = other.transfer_browser(&chain, &grant, Some(&genesis)).unwrap();
    let Opened::Browser { account, grant: held, id, exp, kind, head, label } =
        joiner.open_transfer::<Vec<u8>>(&transfer, Verifier::Development, None, None).unwrap()
    else {
        panic!("a browser's transfer gives a grant");
    };
    assert_eq!((account, held.as_slice(), exp), (*chain.account(), grant.as_slice(), T0 + 604_800_000));
    assert_eq!((kind, head.as_deref(), label.as_deref()), (crate::object::IntentKind::Hands, Some(genesis.as_slice()), Some("Jack's laptop")));

    // The hands proof: its own type, so a companion proof never stands for it and it never stands for one.
    let activation = Activation::generate(random).unwrap();
    let challenge = [9u8; 32];
    let fields = CompanionFields { account: &account, grant: &id, browser: &session, aud: activation.id(), challenge: &challenge };
    let (body, message) = pair::hands_body(&fields).unwrap();
    let proof = pair::hands_proof(&body, &session, &session_key.sign(&message, random).unwrap()).unwrap();
    let verified = verify::verify_hands(&chain, &grant, T0, &[], &proof, activation.id(), &challenge).unwrap();
    assert_eq!((verified.id, verified.body.label.as_deref(), verified.body.scopes.len()), (id, Some("Jack's laptop"), 0));
    // The challenge is not optional (rule 202): an empty one is another connection's, not a way to skip the check.
    assert_eq!(verify::verify_hands(&chain, &grant, T0, &[], &proof, activation.id(), &[]).err(), Some(Code::WrongChallenge));
    assert_eq!(verify::verify_hands(&chain, &grant, T0, &[], &proof, activation.id(), &[0; 32]).err(), Some(Code::WrongChallenge));
    assert_eq!(verify::verify_hands(&chain, &grant, T0, &[], &proof, &[1; 32], &challenge).err(), Some(Code::WrongAudience));
    assert_eq!(verify::verify_hands(&chain, &grant, T0, &[CancelTarget::Intent(id)], &proof, activation.id(), &challenge).err(), Some(Code::Cancelled));
    assert_eq!(verify::verify_hands(&chain, &grant, T0 + 604_800_000, &[], &proof, activation.id(), &challenge).err(), Some(Code::Expired));
    let (companion_body, companion_message) = pair::companion_body(&fields).unwrap();
    let companion = pair::companion_proof(&companion_body, &session, &session_key.sign(&companion_message, random).unwrap()).unwrap();
    assert_eq!(verify::verify_hands(&chain, &grant, T0, &[], &companion, activation.id(), &challenge).err(), Some(Code::WrongType));
    assert_eq!(verify::verify_companion(&chain, &grant, T0, &[], &proof, activation.id(), None).err(), Some(Code::WrongAudience));

    // It opens nothing: no activation takes it, and no deposit is opened or redeemed under it.
    assert_eq!(
        verify::verify_intent(&chain, &grant, T0, IntentRole::Activation(activation.id()), None, &[], verify::Taken::Unproved).err(),
        Some(Code::WrongAudience)
    );
    assert_eq!(verify::open_deposit(&chain, &grant, None, &[], T0, &[0; 32], &[0; 40], verify::Taken::Unproved).err(), Some(Code::WrongAudience));
    assert_eq!(verify::redeem_deposit(&chain, &grant, None, &[], T0, &[0; 32], &[0; 40]).err(), Some(Code::WrongAudience));
    // The backend, in the reader role, takes it to record the grant.
    assert_eq!(verify::verify_intent(&chain, &grant, T0, IntentRole::Reader, None, &[], verify::Taken::Unproved).unwrap().id, id);
}

#[test]
fn a_hands_grant_is_refused_where_it_is_not_one_and_a_web_grant_where_hands_was_asked() {
    let random = &mut Counter(90);
    let (approver, genesis, chain, mut joiner, mut other) = paired(Kind::Browser, random);
    let session = PrivateKey::generate(random).unwrap().public().unwrap();
    let (offer_box, _) = joiner.offer("Mac", Joining::Browser(session), random).unwrap();
    assert!(!other.open_offer(&chain, &offer_box).unwrap().hands);
    let grant = approver.sign(ObjectType::Intent, &hands_members(&chain, &session, "Mac", 604_800_000), Role::Passcode, random).unwrap();
    // An offer that did not ask for hands takes no hands grant, with a head or without.
    assert_eq!(other.transfer_browser(&chain, &grant, None).err(), Some(Code::InvalidObject));
    assert_eq!(other.transfer_browser(&chain, &grant, Some(&genesis)).err(), Some(Code::InvalidObject));

    // The checks of rule 200: nothing in scopes but this kind, at most 7 days, a presence key, a label, a valid session key.
    let check = |members: &Map, role: Role, random: &mut Counter| approver.sign(ObjectType::Intent, members, role, random);
    let ok = hands_members(&chain, &session, "Mac", 604_800_000);
    assert!(check(&ok, Role::Passcode, random).is_ok());
    assert!(check(&hands_members(&chain, &session, "Mac", 604_800_001), Role::Passcode, random).is_err());
    let scoped = set(&ok, "scopes", Value::Array(Vec::from([ScopeEpoch { scope: String::from("core"), epoch: 1 }.to_value().unwrap()])));
    assert!(check(&scoped, Role::Passcode, random).is_err());
    assert!(check(&hands_members(&chain, &session, "", 1000), Role::Passcode, random).is_err());
    assert!(check(&hands_members(&chain, &session, &"x".repeat(65), 1000), Role::Passcode, random).is_err());
    assert!(check(&set(&ok, "reads", Value::Int(5)), Role::Passcode, random).is_err());
    assert!(check(&set(&ok, "releases", Value::Int(5)), Role::Passcode, random).is_err());
    assert!(check(&set(&ok, "browser", Value::bytes(&[3; 65])), Role::Passcode, random).is_err());
    let unlabelled = set(&ok, "ext", Value::Map(Map::new().with("note", Value::Int(1)).unwrap()));
    assert!(check(&unlabelled, Role::Passcode, random).is_ok());
    // A background key signs one too (rule 32, from 1.35): the person scanned or tapped to connect this Chrome, and no prompt is asked.
    let signed = check(&ok, Role::Background, random).unwrap();
    assert!(verify::verify_intent(&chain, &signed, T0, IntentRole::Reader, None, &[], verify::Taken::Unproved).is_ok());
    // Another kind with no scope is still refused.
    assert!(check(&set(&ok, "kind", Value::text("web")), Role::Passcode, random).is_err());
}

const TEN_YEARS: u64 = 315_360_000_000;

/// A hands grant's members with the critical extension `!lasting` beside the label (rule 264).
fn lasting_members(chain: &Chain, session: &[u8; 65], span: u64) -> Map {
    let members = hands_members(chain, session, "Mac", span);
    let ext = Map::new().with("label", Value::text("Mac")).unwrap().with(crate::object::LASTING_EXTENSION, Value::Bool(true)).unwrap();
    set(&members, "ext", Value::Map(ext))
}

#[test]
fn a_hands_grant_that_is_lasting_goes_to_ten_years_and_nothing_else_does() {
    let random = &mut Counter(95);
    let (approver, genesis, chain, mut joiner, mut other) = paired(Kind::Browser, random);
    let session_key = PrivateKey::generate(random).unwrap();
    let session = session_key.public().unwrap();
    let (offer_box, _) = joiner.offer("Mac", Joining::HandsLasting(session), random).unwrap();
    other.open_offer(&chain, &offer_box).unwrap();
    let check = |members: &Map, random: &mut Counter| approver.sign(ObjectType::Intent, members, Role::Passcode, random);
    // Without `!lasting` the week is the most, as it was (rule 69).
    assert!(check(&hands_members(&chain, &session, "Mac", 604_800_001), random).is_err());
    // With it, up to 3650 days to the millisecond, and not a millisecond over.
    assert!(check(&lasting_members(&chain, &session, TEN_YEARS), random).is_ok());
    assert!(check(&lasting_members(&chain, &session, TEN_YEARS + 1), random).is_err());
    assert!(check(&lasting_members(&chain, &session, 604_800_000), random).is_ok());
    // It is a boolean true on a hands intent, and on no other kind.
    let ext = |value: Value| {
        set(
            &hands_members(&chain, &session, "Mac", 1000),
            "ext",
            Value::Map(Map::new().with("label", Value::text("Mac")).unwrap().with("!lasting", value).unwrap()),
        )
    };
    assert!(check(&ext(Value::Bool(false)), random).is_err());
    assert!(check(&ext(Value::Int(1)), random).is_err());
    // A web intent with every member it needs signs: the control, so the refusal below is `!lasting` and nothing else.
    let web_scopes = Value::Array(Vec::from([ScopeEpoch { scope: String::from("core"), epoch: 1 }.to_value().unwrap()]));
    let web_with = |ext: Map| {
        let members =
            set(&set(&set(&hands_members(&chain, &session, "Mac", 1000), "kind", Value::text("web")), "scopes", web_scopes.clone()), "ext", Value::Map(ext));
        members.with("reads", Value::Int(1000)).unwrap().with("releases", Value::Int(10)).unwrap()
    };
    assert!(check(&web_with(Map::new().with("note", Value::Int(1)).unwrap()), random).is_ok());
    assert!(check(&web_with(Map::new().with("!lasting", Value::Bool(true)).unwrap()), random).is_err());

    // A lasting grant pairs, proves and ends as any hands grant does: at its own `exp`.
    let grant = check(&lasting_members(&chain, &session, TEN_YEARS), random).unwrap();
    let transfer = other.transfer_browser(&chain, &grant, Some(&genesis)).unwrap();
    let Opened::Browser { account, id, exp, kind, .. } = joiner.open_transfer::<Vec<u8>>(&transfer, Verifier::Development, None, None).unwrap() else {
        panic!("a browser's transfer gives a grant");
    };
    assert_eq!((exp, kind), (T0 + TEN_YEARS, crate::object::IntentKind::Hands));
    let activation = Activation::generate(random).unwrap();
    let challenge = [9u8; 32];
    let fields = CompanionFields { account: &account, grant: &id, browser: &session, aud: activation.id(), challenge: &challenge };
    let (body, message) = pair::hands_body(&fields).unwrap();
    let proof = pair::hands_proof(&body, &session, &session_key.sign(&message, random).unwrap()).unwrap();
    assert!(verify::verify_hands(&chain, &grant, T0 + 400 * 86_400_000, &[], &proof, activation.id(), &challenge).is_ok());
    assert_eq!(verify::verify_hands(&chain, &grant, T0 + TEN_YEARS, &[], &proof, activation.id(), &challenge).err(), Some(Code::Expired));
    assert_eq!(verify::verify_hands(&chain, &grant, T0, &[CancelTarget::Intent(id)], &proof, activation.id(), &challenge).err(), Some(Code::Cancelled));
}

fn set(map: &Map, key: &str, value: Value) -> Map {
    map.without(&[key]).with(key, value).unwrap()
}

/// A hands pairing opened to the transfer: the approver, its genesis and chain, the joiner and the approver's side, the extension's session
/// key, and the grant's members.
fn hands_pairing(seed: u64) -> (DevDevice, Vec<u8>, Chain, Pairing, Pairing, PrivateKey, Map, Counter) {
    let mut random = Counter(seed);
    let (approver, genesis, chain, mut joiner, mut other) = paired(Kind::Browser, &mut random);
    let session_key = PrivateKey::generate(&mut random).unwrap();
    let session = session_key.public().unwrap();
    let (offer_box, _) = joiner.offer("Work laptop", Joining::HandsLasting(session), &mut random).unwrap();
    other.open_offer(&chain, &offer_box).unwrap();
    let members = hands_members(&chain, &session, "Work laptop", 604_800_000);
    (approver, genesis, chain, joiner, other, session_key, members, random)
}

#[test]
fn the_joiner_checks_a_hands_grant_against_the_keys_the_transferred_head_lists() {
    let open = |grant_of: &dyn Fn(&DevDevice, &Map, &mut Counter) -> Vec<u8>, seed: u64| {
        let (approver, genesis, chain, mut joiner, mut other, _, members, mut random) = hands_pairing(seed);
        let grant = grant_of(&approver, &members, &mut random);
        let transfer = other.transfer_browser(&chain, &grant, Some(&genesis)).unwrap();
        joiner.open_transfer::<Vec<u8>>(&transfer, Verifier::Development, None, None).err()
    };
    // The grant is signed by a presence key the head lists: it opens.
    assert_eq!(open(&|a, m, r| a.sign(ObjectType::Intent, m, Role::Passcode, r).unwrap(), 100), None);
    // A background key signed it, for an offer that said its extension accepts one: the head lists the key of a full device, which signs a hands
    // grant from 1.35 (rules 32 and 112).
    assert_eq!(open(&|a, m, r| a.sign(ObjectType::Intent, m, Role::Background, r).unwrap(), 101), None);
    // A device the head doesn't list signed it.
    let stranger = |_: &DevDevice, m: &Map, r: &mut Counter| {
        let device = DevDevice::generate(r).unwrap();
        device.genesis(T0, &plans(), r).unwrap();
        device.sign(ObjectType::Intent, m, Role::Passcode, r).unwrap()
    };
    assert_eq!(open(&stranger, 102), Some(Code::UnknownKey));
    // A signature that doesn't verify.
    let tampered = |a: &DevDevice, m: &Map, r: &mut Counter| {
        let grant = a.sign(ObjectType::Intent, m, Role::Passcode, r).unwrap();
        let decoded = crate::cbor::decode(&grant, 8192).unwrap();
        let Value::Map(ref signed) = decoded else {
            panic!("a signed object is a map");
        };
        let mut sig = signed.get("sig").and_then(Value::as_bytes).unwrap().to_vec();
        sig[0] ^= 1;
        crate::cbor::encode(&Value::Map(set(signed, "sig", Value::bytes(&sig)))).unwrap()
    };
    assert_eq!(open(&tampered, 103), Some(Code::BadSignature));
}

/// A web grant's members (rule 116): a browser's session key, two scopes, twelve hours.
fn web_grant_members(chain: &Chain, session: &[u8; 65]) -> Map {
    let scopes = ["conversation", "core"].map(|scope| ScopeEpoch { scope: String::from(scope), epoch: 1 }.to_value().unwrap());
    set(&set(&hands_members(chain, session, "Mac", 43_200_000), "kind", Value::text("web")), "scopes", Value::Array(Vec::from(scopes)))
        .with("reads", Value::Int(1_000_000))
        .unwrap()
        .with("releases", Value::Int(100_000))
        .unwrap()
        .without(&["ext"])
}

#[test]
fn a_web_entrys_background_key_signs_no_web_or_hands_grant_though_a_full_devices_does() {
    let random = &mut Counter(130);
    let (device, browser, _, chain) = account_with_a_web_entry(random, T0 + 86_400_000);
    let session = PrivateKey::generate(random).unwrap().public().unwrap();
    for (grant, kind) in [(web_grant_members(&chain, &session), "web"), (hands_members(&chain, &session, "Mac", 604_800_000), "hands")] {
        let verified = |signer: &DevDevice, role: Role, random: &mut Counter| {
            let signed = signer.sign(ObjectType::Intent, &grant, role, random).unwrap();
            verify::verify_intent(&chain, &signed, T0 + 1, IntentRole::Reader, None, &[], verify::Taken::Unproved).map(|intent| intent.signed.role)
        };
        // The control: the full device's background key signs it, on the same chain that lists the web entry.
        assert_eq!(verified(&device, Role::Background, random), Ok(Role::Background), "{kind}");
        // The web entry's background key is the only difference, and it is refused (rules 32 and 250).
        assert_eq!(verified(&browser, Role::Background, random), Err(Code::WrongKeyRole), "{kind}");
    }
}

#[test]
fn the_joiner_refuses_a_hands_grant_a_web_entrys_key_signed_though_it_takes_a_full_devices() {
    let random = &mut Counter(131);
    let (device, browser, head, chain) = account_with_a_web_entry(random, T0 + 86_400_000);
    let opened = |signer: &DevDevice, role: Role, random: &mut Counter| {
        let (mut joiner, mut other) = keyed(Kind::Browser, random);
        let session = PrivateKey::generate(random).unwrap().public().unwrap();
        let (offer_box, _) = joiner.offer("Work laptop", Joining::HandsLasting(session), random).unwrap();
        other.open_offer(&chain, &offer_box).unwrap();
        let grant = signer.sign(ObjectType::Intent, &hands_members(&chain, &session, "Work laptop", 604_800_000), role, random).unwrap();
        let transfer = other.transfer_browser(&chain, &grant, Some(&head)).unwrap();
        joiner.open_transfer::<Vec<u8>>(&transfer, Verifier::Development, None, None).err()
    };
    assert_eq!(opened(&device, Role::Background, random), None);
    assert_eq!(opened(&browser, Role::Background, random), Some(Code::WrongKeyRole));
    assert_eq!(
        opened(&browser, Role::Passcode, random),
        Some(Code::UnknownKey),
        "the web entry's passcode key is listed as a passkey, not as a known passcode key"
    );
}

#[test]
fn only_the_background_biometric_and_passcode_roles_may_sign_a_hands_grant() {
    for (role, signs) in [(Role::Background, true), (Role::Biometric, true), (Role::Passcode, true), (Role::Passkey, false)] {
        assert_eq!(pair::role_may_sign_grant(role), signs, "{role:?}");
    }
}

#[test]
fn an_offer_says_whether_its_extension_accepts_a_background_grant_and_only_then_is_one_signed() {
    let random = &mut Counter(132);
    let session = PrivateKey::generate(random).unwrap().public().unwrap();
    // An extension of this version says so, in a word that is not critical: an approver of an older version ignores it.
    let (mut joiner, mut other) = keyed(Kind::Browser, random);
    let (approver, genesis, chain, _, _) = paired(Kind::Browser, random);
    let (offer_box, sent) = joiner.offer("Work laptop", Joining::HandsLasting(session), random).unwrap();
    assert!(sent.background);
    assert!(other.open_offer(&chain, &offer_box).unwrap().background);
    let encoded = sent.encode().unwrap();
    let decoded = crate::cbor::decode(&encoded, 8192).unwrap();
    let Value::Map(ref map) = decoded else {
        panic!("an offer is a map");
    };
    let ext = map.get("ext").and_then(Value::as_map).unwrap();
    assert!(ext.contains("!hands") && ext.contains("background") && !ext.contains("!background"));
    // It is a boolean true beside `!hands`, and no offer without `!hands` says it.
    let with_ext = |ext: Map| crate::cbor::encode(&Value::Map(set(map, "ext", Value::Map(ext)))).unwrap();
    let hands = || Map::new().with("!hands", Value::Bool(true)).unwrap();
    assert!(Offer::decode(&with_ext(hands().with("background", Value::Bool(true)).unwrap())).unwrap().background);
    assert_eq!(Offer::decode(&with_ext(hands().with("background", Value::Bool(false)).unwrap())).err(), Some(Code::InvalidObject));
    assert_eq!(Offer::decode(&with_ext(hands().with("background", Value::text("yes")).unwrap())).err(), Some(Code::InvalidObject));
    assert_eq!(Offer::decode(&with_ext(Map::new().with("background", Value::Bool(true)).unwrap())).err(), Some(Code::InvalidObject));

    // An offer from an extension that predates it says nothing, and a background-signed grant for it is refused by the joiner, which would
    // otherwise be handed a grant it refuses to hold; a presence key's grant it takes as ever.
    for (role, error) in [(Role::Background, Some(Code::WrongKeyRole)), (Role::Passcode, None)] {
        let (mut older, mut older_other) = keyed(Kind::Browser, random);
        let (older_box, plain) = older.offer("Old", Joining::Hands(session), random).unwrap();
        assert!(plain.hands && !plain.background);
        assert!(!older_other.open_offer(&chain, &older_box).unwrap().background);
        let grant = approver.sign(ObjectType::Intent, &hands_members(&chain, &session, "Old", 604_800_000), role, random).unwrap();
        let transfer = older_other.transfer_browser(&chain, &grant, Some(&genesis)).unwrap();
        assert_eq!(older.open_transfer::<Vec<u8>>(&transfer, Verifier::Development, None, None).err(), error, "{role:?}");
    }
}

#[test]
fn a_hands_ask_is_a_critical_extension_that_an_older_approver_refuses() {
    let random = &mut Counter(111);
    let (_, _, _, mut joiner, _) = paired(Kind::Browser, random);
    let session = PrivateKey::generate(random).unwrap().public().unwrap();
    let (_, sent) = joiner.offer("Work laptop", Joining::Hands(session), random).unwrap();
    let encoded = sent.encode().unwrap();
    let decoded = crate::cbor::decode(&encoded, 8192).unwrap();
    let Value::Map(ref map) = decoded else {
        panic!("an offer is a map");
    };
    let ext = map.get("ext").and_then(Value::as_map).unwrap();
    assert!(ext.contains("!hands") && !ext.contains("hands"));
    let with_ext = |ext: Map| crate::cbor::encode(&Value::Map(set(map, "ext", Value::Map(ext)))).unwrap();
    let flag = |name: &str, value: Value| Offer::decode(&with_ext(Map::new().with(name, value).unwrap()));
    assert!(flag("!hands", Value::Bool(true)).unwrap().hands);
    // A non-critical `hands` asks for nothing: a reader that knows nothing of it ignores it, and so does this one.
    assert!(!flag("hands", Value::Bool(true)).unwrap().hands);
    assert_eq!(flag("!hands", Value::Bool(false)).err(), Some(Code::InvalidObject));
    assert_eq!(flag("!hands", Value::text("yes")).err(), Some(Code::InvalidObject));
    // Any other critical extension is still unknown.
    assert_eq!(flag("!handsfree", Value::Bool(true)).err(), Some(Code::UnknownCriticalExtension));
}

#[test]
fn an_offer_says_whether_its_extension_accepts_a_lasting_grant_and_only_then_is_one_signed() {
    let random = &mut Counter(112);
    let (approver, genesis, chain, mut joiner, mut other) = paired(Kind::Browser, random);
    let session_key = PrivateKey::generate(random).unwrap();
    let session = session_key.public().unwrap();
    let (offer_box, sent) = joiner.offer("Mac", Joining::HandsLasting(session), random).unwrap();
    assert!(sent.hands && sent.lasting);
    let opened = other.open_offer(&chain, &offer_box).unwrap();
    assert!(opened.hands && opened.lasting);
    // The word is `lasting`, not critical: an approver of an older version, which knows `!hands` alone, ignores it and signs the week.
    let encoded = sent.encode().unwrap();
    let decoded = crate::cbor::decode(&encoded, 8192).unwrap();
    let Value::Map(ref map) = decoded else {
        panic!("an offer is a map");
    };
    let ext = map.get("ext").and_then(Value::as_map).unwrap();
    assert!(ext.contains("!hands") && ext.contains("lasting") && !ext.contains("!lasting"));
    let with_ext = |ext: Map| crate::cbor::encode(&Value::Map(set(map, "ext", Value::Map(ext)))).unwrap();
    let hands = || Map::new().with("!hands", Value::Bool(true)).unwrap();
    assert!(Offer::decode(&with_ext(hands().with("lasting", Value::Bool(true)).unwrap())).unwrap().lasting);
    // It is a boolean true beside `!hands`, and no offer without `!hands` says it.
    assert_eq!(Offer::decode(&with_ext(hands().with("lasting", Value::Bool(false)).unwrap())).err(), Some(Code::InvalidObject));
    assert_eq!(Offer::decode(&with_ext(hands().with("lasting", Value::text("yes")).unwrap())).err(), Some(Code::InvalidObject));
    assert_eq!(Offer::decode(&with_ext(Map::new().with("lasting", Value::Bool(true)).unwrap())).err(), Some(Code::InvalidObject));
    // An offer with no word on it is an older extension's: it does not accept one.
    let (_, plain) = Pairing::create("staging", Kind::Browser, Party::Joiner, EXP, random)
        .map(|(mut other_joiner, secret)| {
            let terms =
                Terms { env: String::from("staging"), kind: Kind::Browser, initiator: Party::Joiner, exp: EXP, pairing: other_joiner.pairing().unwrap() };
            let mut peer = Pairing::join(terms, &secret, random).unwrap();
            let (left, right) = (other_joiner.share().unwrap(), peer.share().unwrap());
            other_joiner.finish(&right, T0).unwrap();
            peer.finish(&left, T0).unwrap();
            other_joiner.offer("Old", Joining::Hands(session), random).unwrap()
        })
        .unwrap();
    assert!(plain.hands && !plain.lasting);

    // An approver that signed a lasting grant for an offer that did not say it accepts one is refused by the joiner, which would otherwise hold a link
    // it forgets (rule 264); a week it takes as ever, and a lasting one it takes when its offer said so.
    let long = approver.sign(ObjectType::Intent, &lasting_members(&chain, &session, TEN_YEARS), Role::Passcode, random).unwrap();
    let transfer = other.transfer_browser(&chain, &long, Some(&genesis)).unwrap();
    assert!(joiner.open_transfer::<Vec<u8>>(&transfer, Verifier::Development, None, None).is_ok());

    let (approver, genesis, chain, mut older, mut older_other) = paired(Kind::Browser, random);
    let (older_box, _) = older.offer("Old", Joining::Hands(session), random).unwrap();
    older_other.open_offer(&chain, &older_box).unwrap();
    let long = approver.sign(ObjectType::Intent, &lasting_members(&chain, &session, TEN_YEARS), Role::Passcode, random).unwrap();
    let transfer = older_other.transfer_browser(&chain, &long, Some(&genesis)).unwrap();
    assert_eq!(older.open_transfer::<Vec<u8>>(&transfer, Verifier::Development, None, None).err(), Some(Code::InvalidObject));

    let (approver, genesis, chain, mut older, mut older_other) = paired(Kind::Browser, random);
    let (older_box, _) = older.offer("Old", Joining::Hands(session), random).unwrap();
    older_other.open_offer(&chain, &older_box).unwrap();
    let week = approver.sign(ObjectType::Intent, &hands_members(&chain, &session, "Old", 604_800_000), Role::Passcode, random).unwrap();
    let transfer = older_other.transfer_browser(&chain, &week, Some(&genesis)).unwrap();
    assert!(older.open_transfer::<Vec<u8>>(&transfer, Verifier::Development, None, None).is_ok());
}

/// An extension's signed fill key (rule 205) for a hands grant: made by the extension with its session key, as `WebCrypto` would sign it.
fn signed_fill_key(key: &FillKey, session_key: &PrivateKey, fields: &HostKeyFields<'_>, random: &mut Counter) -> Vec<u8> {
    let (body, message) = key.host_body(fields).unwrap();
    fill::host_key(&body, fields.browser, &session_key.sign(&message, random).unwrap()).unwrap()
}

#[test]
fn a_device_seals_only_to_a_fill_key_the_extension_signed_under_a_live_hands_grant_of_its_chain() {
    let (approver, _, chain, _, _, session_key, members, mut random) = hands_pairing(120);
    let random = &mut random;
    let session = session_key.public().unwrap();
    let grant = approver.sign(ObjectType::Intent, &members, Role::Passcode, random).unwrap();
    let grant_id = crate::object::decode(ObjectType::Intent, &grant).unwrap().id().unwrap();
    let key = FillKey::generate("run-1", "AAAAAAAAAAAAAAAAAAAAAA", random).unwrap();
    let fields = HostKeyFields { account: chain.account(), grant: &grant_id, browser: &session, exp: T0.saturating_add(600_000) };
    let signed = signed_fill_key(&key, &session_key, &fields, random);
    let verify = |signed: &[u8], run: &str, now: u64| verify::verify_host_fill_key(&chain, &grant, now, &[], signed, run);

    // It gives the fill key the extension's filler made, so the existing seal path seals to it and the filler opens it.
    let (held, verified) = verify(&signed, "run-1", T0).unwrap();
    assert_eq!((verified.id, verified.body.kind), (grant_id, crate::object::IntentKind::Hands));
    assert_eq!((held.key.as_slice(), &held.id, &held.kid, held.exp), (key.object(), key.id(), key.kid(), T0 + 600_000));
    assert_eq!((held.run.as_str(), held.start.as_str()), ("run-1", "AAAAAAAAAAAAAAAAAAAAAA"));
    // The existing seal path seals to it, and the extension's filler opens what a device sealed.
    let origin = "https://example.com";
    let contents = Map::new()
        .with("kind", Value::text("login"))
        .unwrap()
        .with("origins", Value::Array(Vec::from([Value::text(origin)])))
        .unwrap()
        .with("top", Value::text(origin))
        .unwrap()
        .with("exp", Value::Int(i64::try_from(T0 + 60_000).unwrap()))
        .unwrap()
        .with("password", Value::text("hunter2"))
        .unwrap();
    let sealed = fill::seal(&held.key, &held.run, &[3; 16], &contents, T0, random).unwrap();
    let request = fill::Request { fill: &[3; 16], field: fill::Field::Password, origin, top: origin, now: T0 };
    assert_eq!(key.open(&request, &sealed).unwrap().password.as_deref().map(String::as_str), Some("hunter2"));

    // The request's run, the clock and the cancel records.
    assert_eq!(verify(&signed, "run-2", T0).err(), Some(Code::WrongRun));
    assert_eq!(verify(&signed, "run-1", T0 + 600_000).err(), Some(Code::Expired));
    let cancelled = [CancelTarget::Intent(grant_id)];
    assert_eq!(verify::verify_host_fill_key(&chain, &grant, T0, &cancelled, &signed, "run-1").err(), Some(Code::Cancelled));

    // A key that ends after the grant does, or more than a day ahead, is not one a device takes.
    let late = |exp: u64, random: &mut Counter| signed_fill_key(&key, &session_key, &HostKeyFields { exp, ..fields }, random);
    assert_eq!(verify(&late(T0 + 604_800_001, random), "run-1", T0).err(), Some(Code::InvalidObject));
    assert_eq!(verify(&late(T0 + 86_400_001, random), "run-1", T0).err(), Some(Code::InvalidObject));
    assert!(verify(&late(T0 + 86_400_000, random), "run-1", T0).is_ok());

    // A signed key of another hands grant, another account, or another session key is not this grant's.
    let other_grant = approver.sign(ObjectType::Intent, &set(&members, "nonce", Value::bytes(&[7; 16])), Role::Passcode, random).unwrap();
    assert_eq!(verify::verify_host_fill_key(&chain, &other_grant, T0, &[], &signed, "run-1").err(), Some(Code::WrongIntent));
    let foreign = signed_fill_key(&key, &session_key, &HostKeyFields { account: &[9; 32], ..fields }, random);
    assert_eq!(verify(&foreign, "run-1", T0).err(), Some(Code::WrongAccount));
    let thief = PrivateKey::generate(random).unwrap();
    let theirs = signed_fill_key(&key, &thief, &HostKeyFields { browser: &thief.public().unwrap(), ..fields }, random);
    assert_eq!(verify(&theirs, "run-1", T0).err(), Some(Code::UnknownKey));
    // The thief's signature under a body that names the grant's own session key.
    let (body, message) = key.host_body(&fields).unwrap();
    let forged = make::assemble(ObjectType::HostFillKey, &body, &thief.sign(&message, random).unwrap()).unwrap();
    assert_eq!(verify(&forged, "run-1", T0).err(), Some(Code::BadSignature));

    // A fill key the cloud made itself carries no signature to check: the plain key is no signed key.
    assert_eq!(verify(key.object(), "run-1", T0).err(), Some(Code::InvalidObject));
    // A web grant is no hands grant.
    let web_scopes = Value::Array(Vec::from([ScopeEpoch { scope: String::from("core"), epoch: 1 }.to_value().unwrap()]));
    let web_members =
        set(&set(&set(&members, "kind", Value::text("web")), "scopes", web_scopes), "ext", Value::Map(Map::new().with("note", Value::Int(1)).unwrap()));
    let web_members = web_members.with("reads", Value::Int(1000)).unwrap().with("releases", Value::Int(10)).unwrap();
    let web = approver.sign(ObjectType::Intent, &web_members, Role::Passcode, random).unwrap();
    assert_eq!(verify::verify_host_fill_key(&chain, &web, T0, &[], &signed, "run-1").err(), Some(Code::WrongAudience));
}

#[test]
fn a_web_entrys_keys_sign_no_look_routine_though_a_full_devices_background_key_does() {
    let random = &mut Counter(133);
    let (device, browser, _, chain) = account_with_a_web_entry(random, T0 + 86_400_000);
    let scopes = Value::Array(alloc::vec![ScopeEpoch { scope: String::from("core"), epoch: 1 }.to_value().unwrap()]);
    for name in [crate::object::LOOK_EXTENSION, crate::object::CHECK_IN_EXTENSION] {
        let members = Map::new()
            .with("kind", Value::text("routine"))
            .and_then(|map| map.with("account", Value::bytes(chain.account())))
            .and_then(|map| map.with("bundle", Value::bytes(&chain.head().unwrap())))
            .and_then(|map| map.with("scopes", scopes.clone()))
            .and_then(|map| map.with("nbf", Value::Int(i64::try_from(T0).unwrap())))
            .and_then(|map| map.with("exp", Value::Int(i64::try_from(T0 + 86_400_000).unwrap())))
            .and_then(|map| map.with("nonce", Value::bytes(&[6; 16])))
            .and_then(|map| map.with("reads", Value::Int(10)))
            .and_then(|map| map.with("routine", Value::text("AAECAwQFBgcICQoLDA0ODw")))
            .and_then(|map| map.with("schedule", Value::Map(Map::new().with("every", Value::text("day"))?)))
            .and_then(|map| map.with("releases", Value::Int(5)))
            .and_then(|map| map.with("ext", Value::Map(Map::new().with(name, Value::Bool(true))?)))
            .unwrap();
        let verified = |signer: &DevDevice, random: &mut Counter| {
            let signed = signer.sign(ObjectType::Intent, &members, Role::Background, random).unwrap();
            verify::verify_intent(&chain, &signed, T0 + 1, IntentRole::Reader, None, &[], verify::Taken::Unproved).map(|intent| intent.signed.role)
        };
        assert_eq!(verified(&device, random), Ok(Role::Background));
        assert_eq!(verified(&browser, random), Err(Code::WrongKeyRole));
        // No web entry's passkey either (rule 32): the row has no web column at all.
        for role in [Role::Background, Role::Passkey, Role::Passcode, Role::Biometric] {
            assert!(!verify::Row::Look.web_signs(role), "{role:?}");
        }
    }
}

// A browser joining as a vault-only device (rules 246, 253, 254, 110 and 111): the join, the offer that carries it, the approver's checks, and the transfer
// of scope secrets in place of the account key.

const WEB_UNTIL: u64 = T0 + 86_400_000;

/// An approver whose account keeps a vault and lists `webs` web entries, on a staging chain, with a pairing of the joiner's and the approver's, and the
/// keys a browser made for its web entry.
struct Web {
    approver: DevDevice,
    genesis: Vec<u8>,
    chain: Chain,
    joiner: Pairing,
    other: Pairing,
    background: PrivateKey,
    passkey: PrivateKey,
}

fn web_paired(webs: usize, random: &mut Counter) -> Web {
    let (approver, _, genesis, chain) = account_with_web_entries(random, &vault_plans(), webs, WEB_UNTIL, Environment::STAGING);
    let (joiner, other) = keyed(Kind::Device, random);
    Web { approver, genesis, chain, joiner, other, background: PrivateKey::generate(random).unwrap(), passkey: PrivateKey::generate(random).unwrap() }
}

/// The joiner's `web-join` for a web entry asking for `scopes`, signed by the passkey on the staging key page: the signature and assertion.
fn web_signed(joiner: &mut Pairing, background: &PrivateKey, passkey: &PrivateKey, scopes: &[&str], random: &mut Counter) -> ([u8; 64], Assertion) {
    let join = joiner.web_join(&background.public().unwrap(), &passkey.public().unwrap(), scopes, WEB_UNTIL, random).unwrap();
    passkey_assertion(passkey, &join.challenge, &Environment::STAGING)
}

/// The joiner's offer for a web entry asking for `scopes`, the passkey signing its join on the staging key page.
fn web_offer_of(joiner: &mut Pairing, background: &PrivateKey, passkey: &PrivateKey, scopes: &[&str], random: &mut Counter) -> (Vec<u8>, Offer) {
    let (sig, assertion) = web_signed(joiner, background, passkey, scopes, random);
    joiner.web_offer("Firefox on Linux", &sig, &assertion).unwrap()
}

impl Web {
    fn offer(&mut self, scopes: &[&str], random: &mut Counter) -> (Vec<u8>, Offer) {
        web_offer_of(&mut self.joiner, &self.background, &self.passkey, scopes, random)
    }

    /// An offer sealed from the bytes `edit` makes of the one the joiner would have sealed: one its own operation refuses to make.
    fn offer_edited(&mut self, scopes: &[&str], random: &mut Counter, edit: impl FnOnce(&Offer) -> Vec<u8>) -> Vec<u8> {
        let (sig, assertion) = web_signed(&mut self.joiner, &self.background, &self.passkey, scopes, random);
        self.joiner.web_offer_edited("Firefox on Linux", &sig, &assertion, edit).unwrap()
    }

    /// The approver's head adding the offered web entry, and the statement it carries.
    fn head(&self, offered: &Offer, random: &mut Counter) -> Vec<u8> {
        let entry = offered.device.as_ref().unwrap();
        let members = change_members(&self.chain, Change::Add(entry_hash(&entry.to_value().unwrap()).unwrap()), T0 + 1).unwrap();
        let statement = self.approver.sign(ObjectType::DeviceChange, &members, Role::Passcode, random).unwrap();
        self.approver.sign_head(&change_head_members(&self.chain, &statement, Some(entry), T0 + 1).unwrap(), random).unwrap()
    }

    /// The scope secret the approver's account holds for `scope`'s `epoch`.
    fn secret(&self, scope: &str, epoch: u32) -> Secret<32> {
        Ark::from_secret(Secret::copy_from(self.approver.root().expose()).unwrap()).data_key().unwrap().scope_secret(scope, epoch).unwrap()
    }

    fn open(&mut self, transfer: &[u8]) -> Result<Opened, Code> {
        self.joiner.open_transfer(transfer, Verifier::Development, Some(core::slice::from_ref(&self.genesis)), Some(self.chain.account()))
    }
}

/// The offer's bytes as the joiner would have sealed them with `change` applied to its members.
fn offer_without_join(offer: &Offer) -> Vec<u8> {
    let encoded = offer.encode().unwrap();
    let decoded = crate::cbor::decode(&encoded, encoded.len()).unwrap();
    crate::cbor::encode(&Value::Map(decoded.as_map().unwrap().without(&["join"]))).unwrap()
}

#[test]
fn web_offer_without_join_refused() {
    let random = &mut Counter(400);
    let mut web = web_paired(0, random);
    // A web entry's offer with its `join` left out: the decode (rule 48) and the approver's step 3 (rule 110) each refuse it.
    let bare = web.offer_edited(&["vault"], random, |offer| {
        let bare = offer_without_join(offer);
        assert_eq!(Offer::decode(&bare).err(), Some(Code::InvalidObject));
        bare
    });
    assert_eq!(web.other.open_offer(&web.chain, &bare).err(), Some(Code::InvalidObject));
    // A device that is no web entry carries no `join`: rule 48 refuses an offer that has one.
    let (mut joiner, _) = keyed(Kind::Device, random);
    let keys = JoiningKeys::Dev { background: PrivateKey::generate(random).unwrap(), passcode: PrivateKey::generate(random).unwrap() };
    let (_, plain) = joiner.offer("terminal", Joining::Device(keys), random).unwrap();
    let (_, web_offered) = web_offer_of(&mut keyed(Kind::Device, random).0, &web.background, &web.passkey, &["vault"], random);
    assert_eq!(Offer { join: web_offered.join, ..plain }.encode().err(), Some(Code::InvalidObject));
}

#[test]
fn web_join_other_pairing_is_wrong_pairing() {
    let random = &mut Counter(410);
    let mut web = web_paired(0, random);
    // A join made for another pairing, carried in this pairing's offer.
    let (mut elsewhere, _) = keyed(Kind::Device, random);
    let (_, foreign) = web_offer_of(&mut elsewhere, &web.background, &web.passkey, &["vault"], random);
    let sealed = web.offer_edited(&["vault"], random, |offer| Offer { join: foreign.join.clone(), ..offer.clone() }.encode().unwrap());
    assert_eq!(web.other.open_offer(&web.chain, &sealed).err(), Some(Code::WrongPairing));
}

#[test]
fn web_join_other_entry_is_wrong_device() {
    let random = &mut Counter(420);
    let mut web = web_paired(0, random);
    // The join names the entry the passkey signed for; the offer carries one that differs in its id.
    let sealed = web.offer_edited(&["vault"], random, |offer| {
        let mut changed = offer.clone();
        changed.device.as_mut().unwrap().id[0] ^= 1;
        changed.encode().unwrap()
    });
    assert_eq!(web.other.open_offer(&web.chain, &sealed).err(), Some(Code::WrongDevice));
}

#[test]
fn web_offer_fifth_web_entry_refused() {
    let random = &mut Counter(430);
    // Four entries listed (rule 246's most): a fifth is refused at the offer, a fourth is not.
    let mut full = web_paired(MAX_WEB_ENTRIES, random);
    let (sealed, _) = full.offer(&["vault"], random);
    assert_eq!(full.other.open_offer(&full.chain, &sealed).err(), Some(Code::InvalidObject));
    let mut room = web_paired(MAX_WEB_ENTRIES - 1, random);
    let (sealed, _) = room.offer(&["vault"], random);
    assert!(room.other.open_offer(&room.chain, &sealed).is_ok());
}

#[test]
fn a_web_offer_is_checked_where_the_join_is_signed_and_says_what_it_asks() {
    let random = &mut Counter(440);
    let mut web = web_paired(0, random);
    let (sealed, offered) = web.offer(&["core", "vault"], random);
    let opened = web.other.open_offer(&web.chain, &sealed).unwrap();
    assert_eq!(opened.join, offered.join);
    let asked = opened.web.unwrap();
    assert_eq!((asked.scopes, asked.be, asked.bs, asked.until), (Vec::from([String::from("core"), String::from("vault")]), false, false, WEB_UNTIL));
    // A chain with no environment, or one that names the other key page, has no key page this join's signature is for (rule 249).
    let mut other_chain = web_paired(0, random);
    other_chain.chain.set_environment(Some(Environment::PRODUCTION));
    let (sealed, _) = web.offer_again(random);
    assert_eq!(web.other.open_offer(&other_chain.chain, &sealed).err(), Some(Code::WrongOrigin));
}

impl Web {
    /// A second offer on a fresh pairing, for a test that opens the offer on a chain of its own.
    fn offer_again(&mut self, random: &mut Counter) -> (Vec<u8>, Offer) {
        let (joiner, other) = keyed(Kind::Device, random);
        self.joiner = joiner;
        self.other = other;
        self.offer(&["vault"], random)
    }
}

/// An open offer and its head, ready for the approver's transfer: `scopes` as the join asked for them.
fn web_opened(web: &mut Web, scopes: &[&str], random: &mut Counter) -> (Offer, Vec<u8>) {
    let (sealed, _) = web.offer(scopes, random);
    let opened = web.other.open_offer(&web.chain, &sealed).unwrap();
    let head = web.head(&opened, random);
    (opened, head)
}

#[test]
fn web_transfer_vault_only_accepted() {
    let random = &mut Counter(450);
    let mut web = web_paired(0, random);
    let (_, head) = web_opened(&mut web, &["vault"], random);
    let transfer = web.other.transfer_web(&web.chain, &head, web.approver.root()).unwrap();
    let Opened::Web { device, chain, head: transferred } = web.open(&transfer).unwrap() else { panic!("a web entry's transfer gives a web device") };
    assert_eq!(transferred, head);
    assert_eq!(*device.account(), *chain.account());
    assert_eq!(device.epochs(), Vec::from([(String::from("vault"), 1)]));
    assert_eq!(device.scope_secret("vault", 1).unwrap().expose(), web.secret("vault", 1).expose());
    // Only what it asked for: the account's other scopes, and the account key, are not among them.
    assert!(device.scope_secret("core", 1).is_none());
}

#[test]
fn web_transfer_with_ark_refused() {
    let random = &mut Counter(460);
    let mut web = web_paired(0, random);
    let (_, head) = web_opened(&mut web, &["vault"], random);
    // The transfer a full device gets (rule 111): the account key, which a web entry never receives.
    let ark = Ark::from_secret(Secret::copy_from(web.approver.root().expose()).unwrap());
    let transfer = pair::device_transfer(web.chain.account(), &head, ark.expose()).unwrap();
    let sealed = web.other.seal_raw(Step::Transfer, &transfer).unwrap();
    assert_eq!(web.open(&sealed).err(), Some(Code::InvalidObject));
}

#[test]
fn web_transfer_extra_scope_refused() {
    let random = &mut Counter(470);
    let mut web = web_paired(0, random);
    let (_, head) = web_opened(&mut web, &["vault"], random);
    // A scope the account lists but the join did not ask for.
    let scopes = [(String::from("core"), 1, web.secret("core", 1)), (String::from("vault"), 1, web.secret("vault", 1))];
    let transfer = pair::web_transfer(web.chain.account(), &head, &scopes).unwrap();
    let sealed = web.other.seal_raw(Step::Transfer, &transfer).unwrap();
    assert_eq!(web.open(&sealed).err(), Some(Code::ScopeNotGranted));
}

#[test]
fn web_transfer_missing_epoch_refused() {
    let random = &mut Counter(480);
    let mut web = web_paired(0, random);
    let (_, head) = web_opened(&mut web, &["core", "vault"], random);
    // The join asked for two scopes and the head lists an epoch of each; the transfer carries only one.
    let scopes = [(String::from("vault"), 1, web.secret("vault", 1))];
    let transfer = pair::web_transfer(web.chain.account(), &head, &scopes).unwrap();
    let sealed = web.other.seal_raw(Step::Transfer, &transfer).unwrap();
    assert_eq!(web.open(&sealed).err(), Some(Code::InvalidObject));
}

#[test]
fn web_transfer_wrong_secret_is_key_mismatch() {
    let random = &mut Counter(490);
    let mut web = web_paired(0, random);
    let (_, head) = web_opened(&mut web, &["vault"], random);
    // Another epoch's secret, which the head's recipient for epoch 1 of `vault` is not made from.
    let scopes = [(String::from("vault"), 1, web.secret("core", 1))];
    let transfer = pair::web_transfer(web.chain.account(), &head, &scopes).unwrap();
    let sealed = web.other.seal_raw(Step::Transfer, &transfer).unwrap();
    assert_eq!(web.open(&sealed).err(), Some(Code::KeyMismatch));
}

#[test]
fn the_approver_gives_a_web_entry_no_scope_its_head_lists_no_epoch_of_and_never_the_ark() {
    let random = &mut Counter(500);
    let mut web = web_paired(0, random);
    // The join asks for `profile`, of which the account lists no epoch: the approver refuses to make a transfer rather than send less than was asked.
    let (_, head) = web_opened(&mut web, &["profile"], random);
    assert_eq!(web.other.transfer_web(&web.chain, &head, web.approver.root()).err(), Some(Code::ScopeNotGranted));
    // The ARK is a full device's: the approver's transfer for a web entry's offer is `transfer_web`'s alone.
    assert_eq!(web.other.transfer_device(&web.chain, &head, web.approver.root()).err(), Some(Code::Internal));
}

const SERVER: [u8; 32] = [0x5e; 32];
const OTHER_SERVER: [u8; 32] = [0x0e; 32];

/// An approver's dev device bound to `server`, as an instance with that server binds it, with its genesis and its chain.
fn served_approver(server: Option<&[u8; 32]>, random: &mut Counter) -> (DevDevice, Vec<u8>, Chain) {
    let mut approver = DevDevice::generate(random).unwrap();
    approver.root_mut().bind(server).unwrap();
    let genesis = approver.genesis(T0, &plans(), random).unwrap();
    let chain = Chain::verify_for(&[&genesis], Verifier::Development, server, None).unwrap();
    approver.root_mut().bind_account(chain.account()).unwrap();
    (approver, genesis, chain)
}

/// A device pairing between a joiner whose instance has `joiner_server` and an approver whose has `approver_server`, keyed on both sides.
fn served_pairing(joiner_server: Option<&[u8; 32]>, approver_server: Option<&[u8; 32]>, random: &mut Counter) -> (Pairing, Pairing) {
    let (joiner, other) = keyed(Kind::Device, random);
    (joiner.of_server(joiner_server), other.of_server(approver_server))
}

#[test]
fn a_pinned_joiners_offer_names_its_server_and_joins_an_account_of_that_server() {
    let random = &mut Counter(7000);
    let (approver, genesis, chain) = served_approver(Some(&SERVER), random);
    let (mut joiner, mut other) = served_pairing(Some(&SERVER), Some(&SERVER), random);
    let (offer_box, offer) = joiner.offer("Pixel 9 on Android 17", Joining::Device(JoiningKeys::Platform(platform_keys(random), None)), random).unwrap();
    assert_eq!(offer.server, Some(SERVER), "the joiner's core writes its server into the offer");
    let opened = other.open_offer(&chain, &offer_box).unwrap();
    assert_eq!(opened.server, Some(SERVER));
    let (head, transfer) = approve_device(&approver, &chain, &mut other, &opened, random);
    let decoded = crate::object::decode(ObjectType::Bundle, &head).unwrap();
    assert_eq!(BundleHead::from_decoded(&decoded).unwrap().server, Some(SERVER), "the approver's core carries its server into the head");
    let Opened::Device { joined: Joined::Platform(_, pinned), .. } =
        joiner.open_transfer(&transfer, Verifier::Development, Some(core::slice::from_ref(&genesis)), Some(chain.account())).unwrap()
    else {
        panic!("a device's transfer gives a platform device");
    };
    assert_eq!(pinned.server(), Some(&SERVER));
}

#[test]
fn an_approver_refuses_an_offer_of_another_server_before_anything_is_shown() {
    let random = &mut Counter(7100);
    for (joiner_server, approver_server) in [(Some(&OTHER_SERVER), Some(&SERVER)), (Some(&SERVER), None), (None, Some(&SERVER))] {
        let (_, _, chain) = served_approver(approver_server, random);
        let (mut joiner, mut other) = served_pairing(joiner_server, approver_server, random);
        let (offer_box, _) = joiner.offer("Pixel 9", Joining::Device(JoiningKeys::Platform(platform_keys(random), None)), random).unwrap();
        assert_eq!(other.open_offer(&chain, &offer_box).err(), Some(Code::WrongServer), "{joiner_server:?} to {approver_server:?}");
    }
    // A browser's offer carries it too.
    let (_, _, chain) = served_approver(None, random);
    let (joiner, other) = keyed(Kind::Browser, random);
    let (mut joiner, mut other) = (joiner.of_server(Some(&SERVER)), other.of_server(None));
    let session = PrivateKey::generate(random).unwrap().public().unwrap();
    let (offer_box, offer) = joiner.offer("Chrome on macOS", Joining::Browser(session), random).unwrap();
    assert_eq!(offer.server, Some(SERVER));
    assert_eq!(other.open_offer(&chain, &offer_box).err(), Some(Code::WrongServer));
}

#[test]
fn a_pinned_joiner_refuses_a_transfer_of_another_servers_account() {
    let random = &mut Counter(7200);
    // The approver opens the offer on a chain of the joiner's server, then hands over another server's account: the joiner's core refuses it.
    let (_, _, other_chain) = served_approver(Some(&OTHER_SERVER), random);
    let (approver, genesis, chain) = served_approver(Some(&SERVER), random);
    let (mut joiner, mut other) = served_pairing(Some(&OTHER_SERVER), Some(&OTHER_SERVER), random);
    let (offer_box, _) = joiner.offer("Pixel 9", Joining::Device(JoiningKeys::Platform(platform_keys(random), None)), random).unwrap();
    let opened = other.open_offer(&other_chain, &offer_box).unwrap();
    let (_, transfer) = approve_device(&approver, &chain, &mut other, &opened, random);
    let refused = joiner.open_transfer(&transfer, Verifier::Development, Some(core::slice::from_ref(&genesis)), None);
    assert_eq!(refused.err(), Some(Code::WrongServer));
}

#[test]
fn an_offers_server_is_a_32_byte_key_id_in_either_kind() {
    let random = &mut Counter(7300);
    let (mut joiner, _) = served_pairing(Some(&SERVER), None, random);
    let (_, sent) = joiner.offer("Pixel 9", Joining::Device(JoiningKeys::Platform(platform_keys(random), None)), random).unwrap();
    let decoded = crate::cbor::decode(&sent.encode().unwrap(), 8192).unwrap();
    let Value::Map(ref map) = decoded else {
        panic!("an offer is a map");
    };
    let with =
        |value: Value| Offer::decode(&crate::cbor::encode(&Value::Map(set(map, "ext", Value::Map(Map::new().with("!server", value).unwrap())))).unwrap());
    assert_eq!(with(Value::bytes(&OTHER_SERVER)).unwrap().server, Some(OTHER_SERVER));
    assert_eq!(with(Value::bytes(&[1; 31])).err(), Some(Code::InvalidObject));
    assert_eq!(with(Value::text("server")).err(), Some(Code::InvalidObject));
    let (unpinned, _) = served_pairing(None, None, random);
    let (_, plain) = {
        let mut unpinned = unpinned;
        unpinned.offer("Pixel 9", Joining::Device(JoiningKeys::Platform(platform_keys(random), None)), random).unwrap()
    };
    assert_eq!(plain.server, None);
    assert!(!plain.encode().unwrap().windows(7).any(|window| window == b"!server"), "an instance with no server writes no `!server`");
}
