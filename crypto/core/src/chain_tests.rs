//! The bundle chain's and the verifiers' refusals, each with a case where it is the only flaw or where its order decides.

use alloc::string::String;
use alloc::vec;
use alloc::vec::Vec;

use crate::cbor::{self, Map, Value};
use crate::chain::{Chain, Deployment, KeyHistory, Unlisted, Verifier};
use crate::check::ScopeEpoch;
use crate::dev::{DevDevice, EpochPlan};
use crate::error::Code;
use crate::es256;
use crate::hash;
use crate::keyrelease::{KeyRelease, ReceiptFields, Redemption};
use crate::keys::Activation;
use crate::make::{self, ActivationRequestFields};
use crate::object::{self, CancelTarget, ObjectType, Role};
use crate::passkey::Environment;
use crate::random::Random;
use crate::test_support::{Counter, T0, account_with_web_entries, plans, sign_any_head, vault_plans};
use crate::unlock_log::{self, SignedPin};
use crate::verify::{self, Command, IntentRole, KeyNeed, ReceiptBinding, SKEW};

const ROUTINE: &str = "AAECAwQFBgcICQoLDA0ODw";
const OTHER_ROUTINE: &str = "BBECAwQFBgcICQoLDA0ODw";
// A device id above any other, so the device it names comes last in a head.
const LAST_ID: [u8; 16] = [0xff; 16];

fn int(value: u64) -> Value {
    Value::Int(i64::try_from(value).unwrap())
}

fn nonce(random: &mut dyn Random) -> [u8; 16] {
    let mut nonce = [0u8; 16];
    random.fill(&mut nonce).unwrap();
    nonce
}

fn plan(scope: &str, epoch: u32, from: u64) -> EpochPlan {
    EpochPlan { scope: String::from(scope), epoch, from }
}

fn id_of(kind: ObjectType, signed: &[u8]) -> [u8; 32] {
    object::decode(kind, signed).unwrap().id().unwrap()
}

/// An ES256 public key with `0x04` and both coordinates below p, but whose point (1, 1) isn't on P-256: `invalid_key` (rule 15).
fn off_curve() -> Vec<u8> {
    let mut pk = vec![0u8; 65];
    pk[0] = 0x04;
    pk[32] = 1;
    pk[64] = 1;
    pk
}

fn public(device: &DevDevice, role: Role) -> Vec<u8> {
    device.key(role).unwrap().public().unwrap().to_vec()
}

/// A device entry (rule 57) without `dev`, listing `keys` as role and ES256 public key.
fn device_entry(id: &[u8; 16], keys: &[(&str, &[u8])]) -> Value {
    let keys = keys
        .iter()
        .map(|(role, pk)| {
            Value::Map(Map::new().with("role", Value::text(role)).unwrap().with("alg", Value::text("es256")).unwrap().with("pk", Value::bytes(pk)).unwrap())
        })
        .collect();
    Value::Map(Map::new().with("id", Value::bytes(id)).unwrap().with("keys", Value::Array(keys)).unwrap())
}

/// A dev device's two keys, listed as a device that isn't a dev device lists them.
fn kept_entry(device: &DevDevice) -> Value {
    device_entry(device.id(), &[("background", &public(device, Role::Background)), ("passcode", &public(device, Role::Passcode))])
}

/// Device entries in increasing order of id, as a head lists them.
fn devices(mut entries: Vec<Value>) -> Value {
    let id = |entry: &Value| entry.as_map().unwrap().get("id").unwrap().as_bytes().unwrap().to_vec();
    entries.sort_by_key(id);
    Value::Array(entries)
}

fn epochs(device: &DevDevice, plans: &[EpochPlan]) -> Vec<Value> {
    plans.iter().map(|plan| device.epoch_entry(plan).unwrap()).collect()
}

fn genesis_members(owner: &DevDevice, devices: Value, scopes: Vec<Value>) -> Map {
    Map::new()
        .with("seq", Value::Int(0))
        .unwrap()
        .with("identity", Value::bytes(&owner.identity().unwrap().public().unwrap()))
        .unwrap()
        .with("at", int(T0))
        .unwrap()
        .with("devices", devices)
        .unwrap()
        .with("scopes", Value::Array(scopes))
        .unwrap()
}

/// The members of the head after the chain's last.
fn next_members(chain: &Chain, devices: Value, scopes: Vec<Value>) -> Map {
    Map::new()
        .with("seq", Value::Int(i64::from(chain.seq().unwrap().checked_add(1).unwrap())))
        .unwrap()
        .with("account", Value::bytes(chain.account()))
        .unwrap()
        .with("prev", Value::bytes(&chain.head().unwrap()))
        .unwrap()
        .with("at", int(T0))
        .unwrap()
        .with("devices", devices)
        .unwrap()
        .with("scopes", Value::Array(scopes))
        .unwrap()
}

/// A dev device's account: its genesis, listing it and `plans()`, checked by a development verifier.
fn account(random: &mut dyn Random) -> (DevDevice, Chain) {
    let device = DevDevice::generate(random).unwrap();
    let genesis = device.genesis(T0, &plans(), random).unwrap();
    (device, Chain::verify(&[&genesis], Verifier::Development, None).unwrap())
}

/// `signed` with one bit of its signature flipped, so its signature is its one flaw.
fn with_bad_signature(signed: &[u8]) -> Vec<u8> {
    let outer = cbor::decode(signed, signed.len()).unwrap();
    let outer = outer.as_map().unwrap();
    let mut sig = outer.get("sig").unwrap().as_bytes().unwrap().to_vec();
    sig[63] ^= 1;
    let map = Map::new().with("body", outer.get("body").unwrap().clone()).unwrap().with("sig", Value::bytes(&sig)).unwrap();
    cbor::encode(&Value::Map(map)).unwrap()
}

/// An object's `account` and `bundle`: the chain's account and last head.
fn addressed(chain: &Chain) -> Map {
    addressed_to(chain.account(), &chain.head().unwrap())
}

fn addressed_to(account: &[u8; 32], bundle: &[u8; 32]) -> Map {
    Map::new().with("account", Value::bytes(account)).unwrap().with("bundle", Value::bytes(bundle)).unwrap()
}

fn request_proof(device: &DevDevice, addressed: Map, request: &[u8; 32], random: &mut dyn Random) -> Vec<u8> {
    let members = addressed.with("request", Value::bytes(request)).unwrap().with("at", int(T0)).unwrap().with("nonce", Value::bytes(&nonce(random))).unwrap();
    device.sign(ObjectType::RequestProof, &members, Role::Background, random).unwrap()
}

fn cancel(device: &DevDevice, addressed: Map, target: &CancelTarget, role: Role, random: &mut dyn Random) -> Vec<u8> {
    let members = addressed.with("at", int(T0)).unwrap().with(target.member(), target.to_value()).unwrap();
    device.sign(ObjectType::Cancel, &members, role, random).unwrap()
}

fn digest(target: &str) -> [u8; 32] {
    verify::request_digest("staging", "GET", target, b"").unwrap()
}

/// The members every intent has, naming `core` epoch 1, from [`T0`] for `span` milliseconds.
fn intent_members(chain: &Chain, kind: &str, span: u64, random: &mut dyn Random) -> Map {
    let scopes = Value::Array(vec![ScopeEpoch { scope: String::from("core"), epoch: 1 }.to_value().unwrap()]);
    Map::new()
        .with("kind", Value::text(kind))
        .unwrap()
        .with("account", Value::bytes(chain.account()))
        .unwrap()
        .with("bundle", Value::bytes(&chain.head().unwrap()))
        .unwrap()
        .with("scopes", scopes)
        .unwrap()
        .with("nbf", int(T0))
        .unwrap()
        .with("exp", int(T0.checked_add(span).unwrap()))
        .unwrap()
        .with("nonce", Value::bytes(&nonce(random)))
        .unwrap()
}

fn session_intent(device: &DevDevice, chain: &Chain, activation: &Activation, random: &mut dyn Random) -> Vec<u8> {
    let members =
        intent_members(chain, "session", 3_600_000, random).with("reads", Value::Int(100)).unwrap().with("aud", Value::bytes(activation.id())).unwrap();
    device.sign(ObjectType::Intent, &members, Role::Background, random).unwrap()
}

fn routine_intent(device: &DevDevice, chain: &Chain, routine: &str, random: &mut dyn Random) -> Vec<u8> {
    let schedule = Value::Map(Map::new().with("every", Value::text("weekday")).unwrap());
    let members = intent_members(chain, "routine", 86_400_000, random)
        .with("reads", Value::Int(10))
        .unwrap()
        .with("routine", Value::text(routine))
        .unwrap()
        .with("schedule", schedule)
        .unwrap()
        .with("releases", Value::Int(5))
        .unwrap();
    device.sign(ObjectType::Intent, &members, Role::Passcode, random).unwrap()
}

fn activation_request(activation: &Activation, account: &[u8; 32], intent: &[u8; 32], request: &[u8; 32], random: &mut dyn Random) -> Vec<u8> {
    let nonce = nonce(random);
    make::activation_request(activation, &ActivationRequestFields { account, intent, request, at: T0, nonce: &nonce }, random).unwrap()
}

/// A routine's deposit, redeemed by the key-release Worker and released to `activation`: the Worker's signing key, the receipt and the release.
fn released(device: &DevDevice, chain: &Chain, routine: &[u8], activation: &Activation, random: &mut dyn Random) -> ([u8; 32], Vec<u8>, Vec<u8>) {
    let worker = KeyRelease::from_secrets(&[7u8; 32], &[8u8; 32]).unwrap();
    let (sign, recipient) = worker.public_keys().unwrap();
    let deposit = device.deposit(&recipient, routine, random).unwrap();
    let redemption = Redemption { chain, intent: routine, parent: None, cancelled: &[], now: T0 + 1, deposit: &deposit };
    let (_, _, scopes) = worker.redeem(&redemption).unwrap();
    let fields = ReceiptFields { seq: 1, prev: None, scopes: &scopes, due: T0 + 1 };
    let (receipt, release) = worker.release(&redemption, activation.key_object(), &fields, random).unwrap();
    (sign, receipt, release)
}

const COMMAND: Command<'static> = Command { kind: "delete", connection: "mail", run: "run-1" };
const NBF: u64 = T0 + 600_000;
const EXP: u64 = NBF + 3_600_000;

fn delete_action(account: &[u8; 32]) -> Vec<u8> {
    let members = Map::new()
        .with("kind", Value::text(COMMAND.kind))
        .unwrap()
        .with("account", Value::bytes(account))
        .unwrap()
        .with("run", Value::text(COMMAND.run))
        .unwrap()
        .with("idem", Value::bytes(&[3u8; 16]))
        .unwrap()
        .with("connection", Value::text(COMMAND.connection))
        .unwrap()
        .with("what", Value::text("email"))
        .unwrap()
        .with("items", Value::Array(vec![Value::text("the old newsletter")]))
        .unwrap();
    make::encode_object(ObjectType::Action, &members).unwrap()
}

/// An approval of `action` by the device's passcode key, valid from [`NBF`] to [`EXP`].
fn approve(device: &DevDevice, chain: &Chain, action: &[u8], random: &mut dyn Random) -> Vec<u8> {
    let members = addressed(chain)
        .with("action", Value::bytes(&hash::object_id(action).unwrap()))
        .unwrap()
        .with("count", Value::Int(1))
        .unwrap()
        .with("nbf", int(NBF))
        .unwrap()
        .with("exp", int(EXP))
        .unwrap()
        .with("nonce", Value::bytes(&nonce(random)))
        .unwrap();
    device.sign(ObjectType::Approval, &members, Role::Passcode, random).unwrap()
}

#[test]
fn a_later_head_changing_any_epoch_entry_the_head_before_lists_is_refused() {
    let random = &mut Counter(1000);
    let (device, mut chain) = account(random);
    let other = DevDevice::generate(random).unwrap();
    let listed = || devices(vec![device.device_entry().unwrap()]);
    for changed in ["conversation", "core", "files"] {
        let scopes = plans()
            .iter()
            .map(|plan| {
                let owner = if plan.scope == changed { &other } else { &device };
                owner.epoch_entry(plan).unwrap()
            })
            .collect();
        let head = sign_any_head(&device, &next_members(&chain, listed(), scopes), random);
        assert_eq!(chain.extend(&head).err(), Some(Code::EpochKeyChanged), "{changed} changed");
    }
    let same = sign_any_head(&device, &next_members(&chain, listed(), epochs(&device, &plans())), random);
    assert_eq!(chain.extend(&same), Ok(()));
}

#[test]
fn an_epoch_a_head_dropped_never_comes_back_even_after_a_head_without_it() {
    let random = &mut Counter(1100);
    let device = DevDevice::generate(random).unwrap();
    let core = [plan("core", 1, T0), plan("core", 2, T0 + 1_000), plan("core", 3, T0 + 2_000)];
    let genesis = device.genesis(T0, &core[..2], random).unwrap();
    let mut chain = Chain::verify(&[&genesis], Verifier::Development, None).unwrap();
    let listed = || devices(vec![device.device_entry().unwrap()]);
    let dropped = sign_any_head(&device, &next_members(&chain, listed(), epochs(&device, &core[..1])), random);
    chain.extend(&dropped).unwrap();
    // The head before no longer lists epoch 2, but an earlier head did (rule 65, step 5).
    let back = sign_any_head(&device, &next_members(&chain, listed(), epochs(&device, &core[..2])), random);
    assert_eq!(chain.extend(&back).err(), Some(Code::EpochKeyChanged));
    let newer = [core[0].clone(), core[2].clone()];
    let newer = sign_any_head(&device, &next_members(&chain, listed(), epochs(&device, &newer)), random);
    assert_eq!(chain.extend(&newer), Ok(()));
}

#[test]
fn every_known_key_a_head_lists_must_be_valid_not_only_the_first() {
    let random = &mut Counter(1200);
    let (device, mut chain) = account(random);
    let second = DevDevice::generate(random).unwrap();
    let background = public(&device, Role::Background);
    let off_curve = off_curve();
    let passcode_off_curve = || vec![device_entry(device.id(), &[("background", &background), ("passcode", &off_curve)])];
    let second_device_off_curve =
        || vec![kept_entry(&device), device_entry(&LAST_ID, &[("background", &off_curve), ("passcode", &public(&second, Role::Passcode))])];
    for listed in [passcode_off_curve(), second_device_off_curve()] {
        let genesis = sign_any_head(&device, &genesis_members(&device, devices(listed), epochs(&device, &plans())), random);
        assert_eq!(Chain::verify(&[&genesis], Verifier::Development, None).err(), Some(Code::InvalidKey));
    }
    for listed in [passcode_off_curve(), second_device_off_curve()] {
        let head = sign_any_head(&device, &next_members(&chain, devices(listed), epochs(&device, &plans())), random);
        assert_eq!(chain.extend(&head).err(), Some(Code::InvalidKey));
    }
}

#[test]
fn a_production_deployment_refuses_a_chain_any_head_of_which_listed_a_dev_device() {
    let random = &mut Counter(1300);
    let (device, mut chain) = account(random);
    let kept = DevDevice::generate(random).unwrap();
    let head = sign_any_head(&device, &next_members(&chain, devices(vec![kept_entry(&kept)]), epochs(&device, &plans())), random);
    chain.extend(&head).unwrap();
    assert!(chain.last().devices.iter().all(|listed| !listed.dev));
    assert_eq!(chain.check_deployment(Deployment::Production).err(), Some(Code::DevDevice));
    assert_eq!(chain.check_deployment(Deployment::Other), Ok(()));
}

#[test]
fn a_log_pin_by_a_key_that_moved_to_another_device_names_the_device_listing_it_last() {
    let random = &mut Counter(1400);
    let first = DevDevice::generate(random).unwrap();
    let second = DevDevice::generate(random).unwrap();
    let moved = es256::PrivateKey::generate(random).unwrap();
    let (moved_pk, moved_kid) = make::es256_entry(&moved).unwrap();
    let keys = |device: &DevDevice| [public(device, Role::Background), public(device, Role::Passcode)];
    let [first_background, first_passcode] = keys(&first);
    let [second_background, second_passcode] = keys(&second);
    let before = devices(vec![
        device_entry(first.id(), &[("background", &first_background), ("passcode", &first_passcode), ("biometric", &moved_pk)]),
        device_entry(second.id(), &[("background", &second_background), ("passcode", &second_passcode)]),
    ]);
    let genesis = sign_any_head(&first, &genesis_members(&first, before, epochs(&first, &plans())), random);
    let mut chain = Chain::verify(&[&genesis], Verifier::Development, None).unwrap();
    let after = devices(vec![
        device_entry(first.id(), &[("background", &first_background), ("passcode", &first_passcode)]),
        device_entry(second.id(), &[("background", &second_background), ("passcode", &second_passcode), ("biometric", &moved_pk)]),
    ]);
    chain.extend(&sign_any_head(&first, &next_members(&chain, after, epochs(&first, &plans())), random)).unwrap();

    let hash = [9u8; 32];
    let sig = moved.sign(&unlock_log::log_pin_input(chain.account(), 3, &hash).unwrap(), random).unwrap();
    let pin = SignedPin { seq: 3, hash: &hash, by: &moved_kid, sig: &sig };
    let signature = unlock_log::log_pin_signed_with(chain.account(), &pin, &chain.ever_known_keys(), chain.known_keys()).unwrap();
    assert!(signature.signed && signature.current);
    assert_eq!(signature.device, Some(*second.id()));
}

#[test]
fn a_genesis_is_refused_for_its_first_flaw_in_rule_65_order() {
    let random = &mut Counter(1500);
    let device = DevDevice::generate(random).unwrap();
    let listed = devices(vec![device_entry(device.id(), &[("background", &public(&device, Role::Background)), ("passcode", &off_curve())])]);
    let invalid_key = sign_any_head(&device, &genesis_members(&device, listed, epochs(&device, &plans())), random);
    assert_eq!(Chain::verify(&[&with_bad_signature(&invalid_key)], Verifier::Development, None).err(), Some(Code::InvalidKey));

    let dev = device.genesis(T0, &plans(), random).unwrap();
    assert_eq!(Chain::verify(&[&with_bad_signature(&dev)], Verifier::Development, None).err(), Some(Code::BadSignature));
    assert_eq!(Chain::verify(&[&dev], Verifier::Production, None).err(), Some(Code::DevDevice));
    assert_eq!(Chain::verify(&[&with_bad_signature(&dev)], Verifier::Production, None).err(), Some(Code::BadSignature));
}

#[test]
fn a_later_head_is_refused_for_its_first_flaw_in_rule_65_order() {
    let random = &mut Counter(1600);
    let device = DevDevice::generate(random).unwrap();
    let dev = DevDevice::generate(random).unwrap();
    let other = DevDevice::generate(random).unwrap();
    let genesis = sign_any_head(&device, &genesis_members(&device, devices(vec![kept_entry(&device)]), epochs(&device, &plans())), random);
    let mut chain = Chain::verify(&[&genesis], Verifier::Production, None).unwrap();

    let with_dev = || devices(vec![kept_entry(&device), dev.device_entry().unwrap()]);
    let dev_added = sign_any_head(&device, &next_members(&chain, with_dev(), epochs(&device, &plans())), random);
    assert_eq!(chain.extend(&dev_added).err(), Some(Code::DevDevice));
    let mut changed = epochs(&device, &plans());
    changed[1] = other.epoch_entry(&plans()[1]).unwrap();
    let both = sign_any_head(&device, &next_members(&chain, with_dev(), changed), random);
    assert_eq!(chain.extend(&both).err(), Some(Code::EpochKeyChanged));

    let out_of_place = |devices: Value| next_members(&chain, devices, epochs(&device, &plans())).without(&["seq"]).with("seq", Value::Int(2)).unwrap();
    let listed = devices(vec![device_entry(device.id(), &[("background", &public(&device, Role::Background)), ("passcode", &off_curve())])]);
    let invalid_key = sign_any_head(&device, &out_of_place(listed), random);
    let bad_signature = with_bad_signature(&sign_any_head(&device, &out_of_place(devices(vec![kept_entry(&device)])), random));
    assert_eq!(chain.extend(&invalid_key).err(), Some(Code::ChainBroken));
    assert_eq!(chain.extend(&bad_signature).err(), Some(Code::ChainBroken));
}

#[test]
fn a_request_proof_is_refused_for_its_first_flaw_in_rule_95_order() {
    let random = &mut Counter(1700);
    let (device, chain) = account(random);
    let (stranger, theirs) = account(random);
    let request = digest("/v1/records/core/memory/m1");
    let check = |proof: &[u8]| verify::verify_request_proof(&chain, proof, &request, KeyNeed::Any, None).err();

    let their_own = request_proof(&stranger, addressed(&theirs), &request, random);
    assert_eq!(check(&their_own), Some(Code::WrongAccount));
    let their_head = request_proof(&device, addressed_to(chain.account(), &theirs.head().unwrap()), &request, random);
    assert_eq!(check(&their_head), Some(Code::UnknownBundleHead));

    let unknown_key = request_proof(&stranger, addressed(&chain), &request, random);
    assert_eq!(check(&unknown_key), Some(Code::UnknownKey));
    let unknown_head_and_key = request_proof(&stranger, addressed_to(chain.account(), &[7u8; 32]), &request, random);
    assert_eq!(check(&unknown_head_and_key), Some(Code::UnknownBundleHead));

    let elsewhere = request_proof(&device, addressed(&chain), &digest("/v1/records/core/memory/m2"), random);
    assert_eq!(check(&elsewhere), Some(Code::WrongRequest));
    assert_eq!(check(&with_bad_signature(&elsewhere)), Some(Code::BadSignature));
}

#[test]
fn a_connection_proof_for_another_activation_with_a_bad_signature_is_refused_for_the_signature() {
    let random = &mut Counter(1800);
    let (device, chain) = account(random);
    let activation = Activation::generate(random).unwrap();
    let other = Activation::generate(random).unwrap();
    let challenge = [4u8; 32];
    let members = addressed(&chain).with("aud", Value::bytes(other.id())).unwrap().with("challenge", Value::bytes(&challenge)).unwrap();
    let proof = device.sign(ObjectType::Connection, &members, Role::Background, random).unwrap();
    assert_eq!(verify::verify_connection(&chain, &proof, activation.id(), &challenge, None).err(), Some(Code::WrongAudience));
    assert_eq!(verify::verify_connection(&chain, &with_bad_signature(&proof), activation.id(), &challenge, None).err(), Some(Code::BadSignature));
}

#[test]
fn a_cancel_is_refused_for_its_first_flaw_in_rule_98_and_101_order() {
    let random = &mut Counter(1900);
    let (device, chain) = account(random);
    let (stranger, theirs) = account(random);
    let intent = CancelTarget::Intent([5u8; 32]);
    let their_own = cancel(&stranger, addressed(&theirs), &intent, Role::Background, random);
    assert_eq!(verify::verify_cancel(&chain, &their_own, None).err(), Some(Code::WrongAccount));
    let their_head = cancel(&device, addressed_to(chain.account(), &theirs.head().unwrap()), &intent, Role::Background, random);
    assert_eq!(verify::verify_cancel(&chain, &their_head, None).err(), Some(Code::UnknownBundleHead));

    let reset = CancelTarget::Reset([6u8; 32]);
    let by_background = cancel(&device, addressed(&chain), &reset, Role::Background, random);
    assert_eq!(verify::verify_cancel(&chain, &by_background, None).err(), Some(Code::WrongKeyRole));
    let by_passcode = cancel(&device, addressed(&chain), &reset, Role::Passcode, random);
    assert_eq!(verify::verify_cancel(&chain, &with_bad_signature(&by_passcode), None).err(), Some(Code::BadSignature));
    assert_eq!(verify::verify_cancel(&chain, &with_bad_signature(&by_background), None).err(), Some(Code::WrongKeyRole));
}

#[test]
fn a_cancel_signed_by_a_removed_device_is_refused() {
    let random = &mut Counter(2000);
    let device = DevDevice::generate(random).unwrap();
    let removed = DevDevice::generate(random).unwrap();
    let both = devices(vec![device.device_entry().unwrap(), removed.device_entry().unwrap()]);
    let genesis = sign_any_head(&device, &genesis_members(&device, both, epochs(&device, &plans())), random);
    let mut chain = Chain::verify(&[&genesis], Verifier::Development, None).unwrap();
    let enrolled = addressed(&chain);
    chain.extend(&sign_any_head(&device, &next_members(&chain, devices(vec![device.device_entry().unwrap()]), epochs(&device, &plans())), random)).unwrap();

    for (target, role) in [(CancelTarget::Intent([5u8; 32]), Role::Background), (CancelTarget::Reset([6u8; 32]), Role::Passcode)] {
        let statement = cancel(&removed, enrolled.clone(), &target, role, random);
        assert_eq!(verify::verify_cancel(&chain, &statement, None).err(), Some(Code::UnknownKey), "{target:?}");
        assert!(verify::verify_cancel(&chain, &cancel(&device, enrolled.clone(), &target, role, random), None).is_ok());
    }
}

#[test]
fn an_activation_request_is_refused_for_its_first_flaw_in_rule_104_order() {
    let random = &mut Counter(2100);
    let (device, chain) = account(random);
    let activation = Activation::generate(random).unwrap();
    let other = Activation::generate(random).unwrap();
    let intent = session_intent(&device, &chain, &activation, random);
    let intent_id = id_of(ObjectType::Intent, &intent);
    let request = digest("/v1/records/core/memory/m1");
    let check = |proof: &[u8]| verify::verify_activation_request(&chain, &intent, activation.key_object(), proof, &request, None).err();
    let (another_account, another_intent) = ([3u8; 32], [4u8; 32]);

    assert_eq!(check(&activation_request(&activation, &another_account, &another_intent, &request, random)), Some(Code::WrongAccount));
    assert_eq!(check(&activation_request(&other, chain.account(), &intent_id, &request, random)), Some(Code::UnknownKey));
    assert_eq!(check(&activation_request(&other, chain.account(), &another_intent, &request, random)), Some(Code::WrongIntent));
    let elsewhere = activation_request(&activation, chain.account(), &intent_id, &digest("/v1/records/core/memory/m2"), random);
    assert_eq!(check(&elsewhere), Some(Code::WrongRequest));
    assert_eq!(check(&with_bad_signature(&elsewhere)), Some(Code::BadSignature));
}

#[test]
fn a_receipt_binding_checks_the_workers_key_then_the_receipt_then_its_intent_then_its_audience() {
    let random = &mut Counter(2200);
    let (device, chain) = account(random);
    let routine = routine_intent(&device, &chain, ROUTINE, random);
    let other_routine = routine_intent(&device, &chain, OTHER_ROUTINE, random);
    let (ours, theirs) = (Activation::generate(random).unwrap(), Activation::generate(random).unwrap());
    let (sign, receipt, _) = released(&device, &chain, &routine, &theirs, random);
    let request = digest("/v1/records/core/brief/b1");
    let check = |intent: &[u8], activation: &Activation, receipt: &[u8], keyrelease_pk: &[u8], random: &mut dyn Random| {
        let proof = activation_request(activation, chain.account(), &id_of(ObjectType::Intent, intent), &request, random);
        verify::verify_activation_request(&chain, intent, activation.key_object(), &proof, &request, Some(ReceiptBinding { receipt, keyrelease_pk })).err()
    };
    assert_eq!(check(&routine, &theirs, &receipt, &sign, random), None);
    assert_eq!(check(&routine, &ours, &receipt, &sign, random), Some(Code::WrongAudience));
    assert_eq!(check(&other_routine, &theirs, &receipt, &sign, random), Some(Code::WrongIntent));
    assert_eq!(check(&other_routine, &ours, &receipt, &sign, random), Some(Code::WrongIntent));

    // The identity point: 32 bytes that decode, of small order (rule 14).
    let mut weak = [0u8; 32];
    weak[0] = 1;
    let truncated = receipt.split_last().unwrap().1;
    assert_eq!(check(&routine, &theirs, truncated, &sign, random), Some(Code::Malformed));
    assert_eq!(check(&routine, &theirs, &receipt, &weak, random), Some(Code::InvalidKey));
    assert_eq!(check(&routine, &theirs, truncated, &weak, random), Some(Code::InvalidKey));
}

#[test]
fn a_release_for_another_activation_and_intent_is_refused_for_its_audience() {
    let random = &mut Counter(2300);
    let (device, chain) = account(random);
    let routine = routine_intent(&device, &chain, ROUTINE, random);
    let other_routine = routine_intent(&device, &chain, OTHER_ROUTINE, random);
    let (ours, theirs) = (Activation::generate(random).unwrap(), Activation::generate(random).unwrap());
    let (sign, receipt, release) = released(&device, &chain, &routine, &theirs, random);
    let open = |intent: &[u8], activation: &Activation| verify::open_release(&chain, &sign, &receipt, intent, activation, &release).err();
    assert_eq!(open(&routine, &theirs), None);
    assert_eq!(open(&routine, &ours), Some(Code::WrongAudience));
    assert_eq!(open(&other_routine, &theirs), Some(Code::WrongIntent));
    assert_eq!(open(&other_routine, &ours), Some(Code::WrongAudience));
}

#[test]
fn a_renewal_in_the_activation_role_without_the_intent_it_renews_is_refused_for_its_parent() {
    let random = &mut Counter(2400);
    let (device, chain) = account(random);
    let activation = Activation::generate(random).unwrap();
    let routine = routine_intent(&device, &chain, ROUTINE, random);
    let members = intent_members(&chain, "renewal", 86_400_000, random).with("parent", Value::bytes(&id_of(ObjectType::Intent, &routine))).unwrap();
    let renewal = device.sign(ObjectType::Intent, &members, Role::Background, random).unwrap();
    let role = IntentRole::Activation(activation.id());
    assert_eq!(verify::verify_intent(&chain, &renewal, T0 + 1, role, Some(&routine), &[], verify::Taken::Unproved).err(), Some(Code::WrongAudience));
    assert_eq!(verify::verify_intent(&chain, &renewal, T0 + 1, role, None, &[], verify::Taken::Unproved).err(), Some(Code::WrongParent));
}

#[test]
fn a_cancel_record_anywhere_in_the_kept_list_stops_the_intent() {
    let random = &mut Counter(2500);
    let (device, chain) = account(random);
    let routine = routine_intent(&device, &chain, ROUTINE, random);
    let id = id_of(ObjectType::Intent, &routine);
    let check =
        |cancelled: &[CancelTarget]| verify::verify_intent(&chain, &routine, T0 + 1, IntentRole::Background, None, cancelled, verify::Taken::Unproved).err();
    let unrelated = CancelTarget::Task(String::from(OTHER_ROUTINE));
    assert_eq!(check(core::slice::from_ref(&unrelated)), None);
    assert_eq!(check(&[unrelated.clone(), CancelTarget::Intent(id)]), Some(Code::Cancelled));
    assert_eq!(check(&[unrelated, CancelTarget::Routine(String::from(ROUTINE))]), Some(Code::Cancelled));
}

#[test]
fn released_keys_for_an_epoch_whose_kem_isnt_implemented_are_refused() {
    let random = &mut Counter(2600);
    let device = DevDevice::generate(random).unwrap();
    let activation = Activation::generate(random).unwrap();
    // The entry's pk is the X25519 key the released secret derives, so only its KEM is wrong (rule 74, step 2).
    let core = device.epoch_entry(&plan("core", 1, T0)).unwrap();
    for (kem, refusal) in [(32, None), (33, Some(Code::KeyMismatch))] {
        let entry = Value::Map(core.as_map().unwrap().without(&["kem"]).with("kem", Value::Int(kem)).unwrap());
        let genesis = sign_any_head(&device, &genesis_members(&device, devices(vec![device.device_entry().unwrap()]), vec![entry]), random);
        let chain = Chain::verify(&[&genesis], Verifier::Development, None).unwrap();
        let intent = session_intent(&device, &chain, &activation, random);
        let sealed = device.seal_intent_keys(activation.key_object(), &intent, random).unwrap();
        assert_eq!(verify::open_intent_keys(&chain, &intent, T0 + 1, &activation, &sealed).err(), refusal, "kem {kem}");
    }
}

#[test]
fn an_approval_is_valid_from_two_minutes_before_its_nbf() {
    let random = &mut Counter(2700);
    let (device, chain) = account(random);
    let action = delete_action(chain.account());
    let approval = approve(&device, &chain, &action, random);
    let check = |now: u64| verify::verify_approval(&chain, &approval, &action, COMMAND, now, 0, None, verify::Taken::Unproved).err();
    assert_eq!(check(NBF - SKEW - 1), Some(Code::NotYetValid));
    assert_eq!(check(NBF - SKEW), None);
    assert_eq!(check(NBF - 1), None);
}

#[test]
fn an_approval_is_refused_for_its_first_flaw_in_rule_78_order() {
    let random = &mut Counter(2800);
    let (device, chain) = account(random);
    let (_, theirs) = account(random);
    let action = delete_action(chain.account());
    let their_action = delete_action(theirs.account());
    let approval = approve(&device, &chain, &action, random);
    let check = |approval: &[u8], action: &[u8], command: Command<'_>, now: u64| {
        verify::verify_approval(&chain, approval, action, command, now, 0, None, verify::Taken::Unproved).err()
    };

    assert_eq!(check(&approval, &their_action, COMMAND, NBF), Some(Code::WrongAccount));
    assert_eq!(check(&with_bad_signature(&approval), &action, COMMAND, NBF), Some(Code::BadSignature));
    assert_eq!(check(&with_bad_signature(&approval), &their_action, COMMAND, NBF), Some(Code::WrongAccount));

    let send = Command { kind: "send", ..COMMAND };
    assert_eq!(check(&approval, &action, send, NBF), Some(Code::WrongAction));
    assert_eq!(check(&approval, &action, COMMAND, EXP), Some(Code::Expired));
    assert_eq!(check(&approval, &action, send, EXP), Some(Code::Expired));
    assert_eq!(check(&approval, &action, send, NBF - SKEW - 1), Some(Code::NotYetValid));
}

#[test]
fn a_keys_history_names_its_device_and_the_first_head_after_its_last_listing_that_dropped_it() {
    let random = &mut Counter(3100);
    let device = DevDevice::generate(random).unwrap();
    let removed = DevDevice::generate(random).unwrap();
    let both = || devices(vec![device.device_entry().unwrap(), removed.device_entry().unwrap()]);
    let only = || devices(vec![device.device_entry().unwrap()]);
    let at = |members: Map, at: u64| members.without(&["at"]).with("at", int(at)).unwrap();
    let genesis = sign_any_head(&device, &genesis_members(&device, both(), epochs(&device, &plans())), random);
    let mut chain = Chain::verify(&[&genesis], Verifier::Development, None).unwrap();
    let kid = chain.known_keys().iter().find(|key| key.device == *removed.id()).unwrap().kid;
    let listed = KeyHistory { device: *removed.id(), current: true, device_listed: true, unlisted: None };
    assert_eq!(chain.key_history(&kid), Some(listed));
    chain.extend(&sign_any_head(&device, &at(next_members(&chain, only(), epochs(&device, &plans())), T0 + 5_000), random)).unwrap();
    chain.extend(&sign_any_head(&device, &at(next_members(&chain, only(), epochs(&device, &plans())), T0 + 9_000), random)).unwrap();
    // removed with its device: the first head without it is the second, whatever came after
    let gone = KeyHistory { current: false, device_listed: false, unlisted: Some(Unlisted { seq: 1, at: T0 + 5_000 }), ..listed };
    assert_eq!(chain.key_history(&kid), Some(gone));
    assert_eq!(chain.key_history(&[0; 32]), None);
}

#[test]
fn a_replaced_key_has_its_device_still_listed() {
    let random = &mut Counter(3200);
    let device = DevDevice::generate(random).unwrap();
    let old = es256::PrivateKey::generate(random).unwrap();
    let new = es256::PrivateKey::generate(random).unwrap();
    let (old_pk, old_kid) = make::es256_entry(&old).unwrap();
    let (new_pk, _) = make::es256_entry(&new).unwrap();
    let [background, passcode] = [public(&device, Role::Background), public(&device, Role::Passcode)];
    let with = |biometric: &[u8]| devices(vec![device_entry(device.id(), &[("background", &background), ("passcode", &passcode), ("biometric", biometric)])]);
    let genesis = sign_any_head(&device, &genesis_members(&device, with(&old_pk), epochs(&device, &plans())), random);
    let mut chain = Chain::verify(&[&genesis], Verifier::Development, None).unwrap();
    chain.extend(&sign_any_head(&device, &next_members(&chain, with(&new_pk), epochs(&device, &plans())), random)).unwrap();
    let replaced = KeyHistory { device: *device.id(), current: false, device_listed: true, unlisted: Some(Unlisted { seq: 1, at: T0 }) };
    assert_eq!(chain.key_history(&old_kid), Some(replaced));
}

#[test]
fn web_entry_intent_naming_vault_is_scope_not_granted() {
    let random = &mut Counter(900);
    let (device, browsers, _, chain) = account_with_web_entries(random, &vault_plans(), 1, T0 + 86_400_000, Environment::STAGING);
    let browser = browsers.first().unwrap();
    let scopes = |names: &[&str]| Value::Array(names.iter().map(|scope| ScopeEpoch { scope: String::from(*scope), epoch: 1 }.to_value().unwrap()).collect());
    let members = |names: &[&str], random: &mut Counter| {
        intent_members(&chain, "renewal", 86_400_000, random)
            .without(&["scopes"])
            .with("scopes", scopes(names))
            .unwrap()
            .with("parent", Value::bytes(&[3; 32]))
            .unwrap()
    };
    // The renewal's parent is the caller's to check (rule 70 step 9): what is asked here is the signer's, found before it.
    let check = |signed: &[u8]| verify::verify_intent(&chain, signed, T0 + 1, IntentRole::Background, None, &[], verify::Taken::Unproved).map(|_| ());
    // A web entry may hold `vault` (rule 253) yet its key signs intents over the scopes a web device may release: `core` gets as far as the parent.
    let signed = browser.sign(ObjectType::Intent, &members(&["core"], random), Role::Background, random).unwrap();
    assert_eq!(check(&signed), Err(Code::WrongParent));
    // A scope the key may not name is `scope_not_granted`, checked after the signer is found and before its signature.
    let signed = browser.sign(ObjectType::Intent, &members(&["core", "workspace"], random), Role::Background, random).unwrap();
    assert_eq!(check(&signed), Err(Code::ScopeNotGranted));
    let signed = device.sign(ObjectType::Intent, &members(&["core", "workspace"], random), Role::Background, random).unwrap();
    assert_eq!(check(&signed), Err(Code::WrongParent), "a full device's key is not so limited");
    // `vault` is never in an intent at all (rule 119), whoever signs it: rule 48 refuses the object before any signer is looked for, so no intent a web
    // entry's key signs can name it, though the entry may hold its secrets and `WEB_SCOPES` lists it.
    for signer in [browser, &device] {
        assert_eq!(signer.sign(ObjectType::Intent, &members(&["core", "vault"], random), Role::Background, random).err(), Some(Code::InvalidObject));
    }
}

#[test]
fn drop_vault_web_entry_without_vault_rotation_refused() {
    let random = &mut Counter(5000);
    let (device, browser, chain) = crate::envelope_tests::web_account(random, T0 + 86_400_000);
    // Epoch 2 of each scope a web device may hold, and the epoch 1 before it.
    let rotated = |scopes: &[&str]| -> Vec<Value> {
        let mut plans = plans();
        plans.push(plan("vault", 1, T0));
        for scope in scopes {
            plans.push(plan(scope, 2, T0 + 1_000));
        }
        plans.sort_by(|a, b| (a.scope.as_bytes(), a.epoch).cmp(&(b.scope.as_bytes(), b.epoch)));
        epochs(&device, &plans)
    };
    let without_the_web_entry = || devices(vec![device.device_entry().unwrap()]);
    let drop = |scopes: &[&str], random: &mut dyn Random| {
        let head = sign_any_head(&device, &next_members(&chain, without_the_web_entry(), rotated(scopes)), random);
        chain.clone().extend(&head).err()
    };
    // The five scopes of rule 253 before `vault` rotate and `vault` doesn't: the head that dropped a vault-holding entry is refused.
    assert_eq!(drop(&["conversation", "core", "files"], random), Some(Code::RotationMissing));
    assert_eq!(drop(&["conversation", "core", "files", "vault"], random), None);
    // Rotating only `vault` is no better: every scope the head before lists is rotated (rule 257).
    assert_eq!(drop(&["vault"], random), Some(Code::RotationMissing));
    // A head that keeps the entry owes no rotation.
    let keeps = sign_any_head(
        &device,
        &next_members(&chain, devices(vec![device.device_entry().unwrap(), crate::test_support::web_entry(&browser, T0 + 86_400_000)]), rotated(&[])),
        random,
    );
    assert_eq!(chain.clone().extend(&keeps).err(), None);
}

/// The scopes (as `scope:epoch`) a chain's last head lists.
fn listed_epochs(chain: &Chain) -> Vec<String> {
    chain.last().scopes.iter().map(|entry| alloc::format!("{}:{}", entry.scope, entry.epoch)).collect()
}

/// The ids of the web entries a chain's last head lists.
fn web_ids(chain: &Chain) -> Vec<[u8; 16]> {
    chain.last().devices.iter().filter(|entry| entry.web.is_some()).map(|entry| entry.id).collect()
}

/// A change head's shape at `at`: the last head's devices and scopes as they are (it adds no epoch, so a drop in it is refused).
fn same_members(device: &DevDevice, chain: &Chain, at: u64, random: &mut dyn Random) -> Vec<u8> {
    let last = chain.last();
    sign_any_head(device, &chain.next_members(&last.devices, &last.scopes, Map::new(), at).unwrap(), random)
}

#[test]
fn lapsed_head_drops_expired_entry_with_rotation() {
    let random = &mut Counter(5200);
    let (device, browsers, chain) = crate::envelope_tests::web_accounts(random, &[T0 + 30_000, T0 + 86_400_000]);
    let [early, late] = browsers.as_slice() else { panic!("two web entries") };
    let at = T0 + 30_000;
    // Without the lapse head the entry blocks the next head at its `until` (rule 251): the failure this head exists to end.
    assert_eq!(chain.clone().extend(&same_members(&device, &chain, at, random)).err(), Some(Code::WrongUntil));
    let head = device.root().lapsed_head(&chain, &[], at, random).unwrap().expect("one entry lapsed");
    let mut after = chain.clone();
    after.extend(&head).unwrap();
    // `until == at` is lapsed: that entry is gone, the other kept, and the head carries no device-change statement (rule 115 has nothing to check).
    assert_eq!(web_ids(&after), vec![*late.id()]);
    assert!(!web_ids(&after).contains(early.id()));
    let decoded = object::decode(ObjectType::Bundle, &head).unwrap();
    assert!(decoded.map.get("ext").and_then(Value::as_map).is_none_or(|ext| !ext.contains("change")), "no change statement");
    // Rule 257: every scope a web device may hold gets an epoch the head before doesn't list, `vault` among them.
    let listed = listed_epochs(&after);
    for scope in ["conversation", "core", "files", "vault"] {
        assert!(listed.contains(&alloc::format!("{scope}:2")), "{scope} turned: {listed:?}");
    }
    // A change head after it at the same `at` passes rule 251 and keeps the live entry.
    after.extend(&same_members(&device, &after, at, random)).unwrap();
    assert_eq!(web_ids(&after), vec![*late.id()]);
}

#[test]
fn lapsed_head_without_the_rotation_is_what_rule_257_refuses() {
    let random = &mut Counter(5300);
    let (device, _, chain) = crate::envelope_tests::web_accounts(random, &[T0 + 30_000]);
    let last = chain.last();
    let kept: Vec<_> = last.devices.iter().filter(|entry| entry.web.is_none()).cloned().collect();
    let bare = sign_any_head(&device, &chain.next_members(&kept, &last.scopes, Map::new(), T0 + 30_000).unwrap(), random);
    assert_eq!(chain.clone().extend(&bare).err(), Some(Code::RotationMissing));
}

#[test]
fn lapsed_head_drops_retired_entry() {
    let random = &mut Counter(5400);
    let (device, browsers, chain) = crate::envelope_tests::web_accounts(random, &[T0 + 86_400_000, T0 + 86_400_000]);
    let [gone, kept] = browsers.as_slice() else { panic!("two web entries") };
    let at = T0 + 1_000;
    let head = device.root().lapsed_head(&chain, &[*gone.id()], at, random).unwrap().expect("one entry retired");
    let mut after = chain.clone();
    after.extend(&head).unwrap();
    assert_eq!(web_ids(&after), vec![*kept.id()], "an unexpired entry in `retired` is dropped, the other kept");
    assert!(listed_epochs(&after).contains(&String::from("vault:2")));
}

#[test]
fn lapsed_head_none_when_nothing_lapsed() {
    let random = &mut Counter(5500);
    let (device, browsers, chain) = crate::envelope_tests::web_accounts(random, &[T0 + 86_400_000]);
    let at = T0 + 1_000;
    assert_eq!(device.root().lapsed_head(&chain, &[], at, random), Ok(None));
    // Only a web entry is retired this way: a full device's id in `retired` (or an id the head doesn't list) drops nothing.
    let full = *device.id();
    assert_eq!(device.root().lapsed_head(&chain, &[full, [0x77; 16]], at, random), Ok(None));
    // One tick before its `until` the entry is live; at it, lapsed (rule 251: not at or after).
    let until = T0 + 86_400_000;
    assert_eq!(device.root().lapsed_head(&chain, &[], until - 1, random), Ok(None));
    assert!(device.root().lapsed_head(&chain, &[], until, random).unwrap().is_some());
    assert_eq!(browsers.len(), 1);
}

#[test]
fn lapsed_head_keeps_live_web_entry() {
    let random = &mut Counter(5600);
    let (device, browsers, chain) = crate::envelope_tests::web_accounts(random, &[T0 + 30_000, T0 + 86_400_000]);
    let [_, live] = browsers.as_slice() else { panic!("two web entries") };
    let before = chain.last().devices.iter().find(|entry| entry.id == *live.id()).unwrap().clone();
    let head = device.root().lapsed_head(&chain, &[], T0 + 30_000, random).unwrap().unwrap();
    let mut after = chain.clone();
    after.extend(&head).unwrap();
    // Byte for byte (else rule 251's unchanged test would refuse the head), and the full device as it was.
    assert_eq!(after.last().devices.iter().find(|entry| entry.id == *live.id()), Some(&before));
    assert!(after.last().devices.iter().any(|entry| entry.id == *device.id() && entry.web.is_none()));
}

#[test]
fn lapsed_web_entry_does_not_block_other_heads() {
    let random = &mut Counter(5700);
    // Computer A joined first (lapses at T0 + 30 s here), B later; the clock is past A's `until`.
    let (device, browsers, chain) = crate::envelope_tests::web_accounts(random, &[T0 + 30_000, T0 + 86_400_000]);
    let [a, b] = browsers.as_slice() else { panic!("two web entries") };
    let at = T0 + 60_000;
    let blocked = |chain: &Chain, random: &mut dyn Random| chain.clone().extend(&same_members(&device, chain, at, random)).err();
    assert_eq!(blocked(&chain, random), Some(Code::WrongUntil), "today: any head after A's `until` is refused");
    let head = device.root().lapsed_head(&chain, &[], at, random).unwrap().unwrap();
    let mut after = chain.clone();
    after.extend(&head).unwrap();
    // The heads that follow it, at the same `at`, are no longer blocked: a removal of B (with rule 257's rotation), and an approval.
    assert_eq!(blocked(&after, random), None);
    let bare = {
        let last = after.last();
        let kept: Vec<_> = last.devices.iter().filter(|entry| entry.id != *b.id()).cloned().collect();
        let mut scopes = last.scopes.clone();
        for scope in ["conversation", "core", "files", "vault"] {
            let epoch = after.highest_epoch(scope).unwrap() + 1;
            let from = at - 1_000;
            let value = device.root().epoch_entry(&EpochPlan { scope: String::from(scope), epoch, from }).unwrap();
            let pk = value.as_map().and_then(|entry| entry.get("pk")).and_then(Value::as_bytes).unwrap().to_vec();
            scopes.push(object::EpochEntry { scope: String::from(scope), epoch, kem: crate::kem::KEM_X25519, pk, from });
        }
        scopes.sort_by(|x, y| (x.scope.as_bytes(), x.epoch).cmp(&(y.scope.as_bytes(), y.epoch)));
        sign_any_head(&device, &after.next_members(&kept, &scopes, Map::new(), at).unwrap(), random)
    };
    after.extend(&bare).unwrap();
    assert_eq!(web_ids(&after), Vec::<[u8; 16]>::new());
    assert!(!web_ids(&chain).contains(&[0; 16]) && web_ids(&chain).contains(a.id()));
}

#[test]
fn lapsed_head_by_recovery_words_alone() {
    let random = &mut Counter(5800);
    let (device, browsers, chain) = crate::envelope_tests::web_accounts(random, &[T0 + 30_000]);
    let (words, wrap) = device.root().recovery(&chain, random).unwrap();
    // Only the words: the recovered root has no device, and the lapsed entry would refuse the head recovery builds next.
    let recovered = crate::root::Root::recover(&chain, &words, &wrap).unwrap();
    let at = T0 + 60_000;
    assert_eq!(chain.clone().extend(&same_members(&device, &chain, at, random)).err(), Some(Code::WrongUntil));
    let head = recovered.lapsed_head(&chain, &[], at, random).unwrap().expect("the lapsed entry is dropped");
    let mut after = chain.clone();
    after.extend(&head).unwrap();
    assert_eq!(web_ids(&after), Vec::<[u8; 16]>::new());
    assert!(!web_ids(&chain).is_empty() && browsers.len() == 1);
}

#[test]
fn lapsed_head_turns_all_six_web_scopes() {
    let random = &mut Counter(5900);
    let (device, browsers, chain) = crate::envelope_tests::web_accounts(random, &[T0 + 30_000, T0 + 86_400_000]);
    let [early, late] = browsers.as_slice() else { panic!("two web entries") };
    // A head that also lists `connectors` and `profile`, so the last head lists all six of rule 253's scopes (and a scope of no web device's).
    let mut chain = chain;
    let last = chain.last().clone();
    let mut scopes = last.scopes.clone();
    for scope in ["connectors", "profile", "routine:x"] {
        let value = device.epoch_entry(&EpochPlan { scope: String::from(scope), epoch: 1, from: T0 }).unwrap();
        let pk = value.as_map().and_then(|entry| entry.get("pk")).and_then(Value::as_bytes).unwrap().to_vec();
        scopes.push(object::EpochEntry { scope: String::from(scope), epoch: 1, kem: crate::kem::KEM_X25519, pk, from: T0 });
    }
    scopes.sort_by(|x, y| (x.scope.as_bytes(), x.epoch).cmp(&(y.scope.as_bytes(), y.epoch)));
    chain.extend(&sign_any_head(&device, &chain.next_members(&last.devices, &scopes, Map::new(), T0 + 1).unwrap(), random)).unwrap();
    let before = listed_epochs(&chain);
    let head = device.root().lapsed_head(&chain, &[], T0 + 30_000, random).unwrap().unwrap();
    let mut after = chain.clone();
    after.extend(&head).unwrap();
    let listed = listed_epochs(&after);
    for scope in crate::chain::WEB_SCOPES {
        assert!(listed.contains(&alloc::format!("{scope}:2")), "{scope} turned: {listed:?}");
    }
    // Every entry the head before listed is kept as it was, and the scope no web device holds is not turned.
    assert!(before.iter().all(|entry| listed.contains(entry)));
    assert!(!listed.contains(&String::from("routine:x:2")));
    assert_eq!(listed.len(), before.len() + 6);
    assert_eq!(web_ids(&after), vec![*late.id()]);
    assert!(!web_ids(&after).contains(early.id()));
    // Run again at the same `at`: nothing left to drop, nothing signed.
    assert_eq!(device.root().lapsed_head(&after, &[], T0 + 30_000, random), Ok(None));
}

#[test]
fn lapsed_head_drops_only_what_lapsed_or_retired() {
    let random = &mut Counter(6000);
    let untils = [T0 + 30_000, T0 + 86_400_000, T0 + 86_400_000];
    let (device, browsers, chain) = crate::envelope_tests::web_accounts(random, &untils);
    let [lapsed, retired, live] = browsers.as_slice() else { panic!("three web entries") };
    let at = T0 + 30_000;
    let full = *device.id();
    let head = device.root().lapsed_head(&chain, &[*retired.id(), full, [0x55; 16]], at, random).unwrap().unwrap();
    let mut after = chain.clone();
    after.extend(&head).unwrap();
    assert_eq!(web_ids(&after), vec![*live.id()]);
    assert!(!web_ids(&after).contains(lapsed.id()));
    let live_before = chain.last().devices.iter().find(|entry| entry.id == *live.id()).unwrap();
    let full_before = chain.last().devices.iter().find(|entry| entry.id == full).unwrap();
    assert_eq!(after.last().devices.iter().find(|entry| entry.id == *live.id()), Some(live_before));
    assert_eq!(after.last().devices.iter().find(|entry| entry.id == full), Some(full_before));
    assert_eq!(after.last().devices.len(), 2);
    assert_eq!(after.last().wrap, chain.last().wrap);
    assert_eq!(after.last().vault, chain.last().vault);
    assert_eq!(after.last().home, chain.last().home);
    let decoded = object::decode(ObjectType::Bundle, &head).unwrap();
    assert!(decoded.map.get("ext").and_then(Value::as_map).is_none_or(|ext| !ext.contains("change")));
}
