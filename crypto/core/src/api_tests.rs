//! What the core's API refuses a caller beyond what the vectors reach: a dev device hiding its mark, a release of an epoch a head dropped or
//! for another account, keys used past their intent or their device, recovery words with a NUL, and the other edges the pre-reviews found.

use alloc::string::String;
use alloc::vec;
use alloc::vec::Vec;

use crate::bip39;
use crate::cbor::{self, Map, Value};
use crate::chain::{Chain, Deployment, Verifier};
use crate::check::ScopeEpoch;
use crate::dev::{DevDevice, EpochPlan};
use crate::envelope::Authentication;
use crate::error::Code;
use crate::hash::{self, HASH_LEN, Tag};
use crate::keyrelease::{KeyRelease, ReceiptFields, Redemption};
use crate::keyring::{Keyring, Source};
use crate::keys::Activation;
use crate::object::{self, Intent, ObjectType, Role};
use crate::random::Random;
use crate::restore::{HandedRecord, Handoff, verify_handoff};
use crate::test_support::{Counter, T0, sign_any_head};
use crate::unlock_log::record_context;
use crate::verify::{self, IntentRole};

const ROUTINE: &str = "AAECAwQFBgcICQoLDA0ODw";
const HOUR: u64 = 3_600_000;
const DAY: u64 = 24 * HOUR;

fn routine_scope() -> String {
    let mut scope = String::from("routine:");
    scope.push_str(ROUTINE);
    scope
}

fn plan(scope: &str, epoch: u32, from: u64) -> EpochPlan {
    EpochPlan { scope: String::from(scope), epoch, from }
}

fn sorted(mut plans: Vec<EpochPlan>) -> Vec<EpochPlan> {
    plans.sort_by(|a, b| (a.scope.as_bytes(), a.epoch).cmp(&(b.scope.as_bytes(), b.epoch)));
    plans
}

fn epochs(device: &DevDevice, plans: &[EpochPlan]) -> Value {
    Value::Array(plans.iter().map(|plan| device.epoch_entry(plan).unwrap()).collect())
}

fn int(value: u64) -> Value {
    Value::Int(i64::try_from(value).unwrap())
}

fn next_head(device: &DevDevice, chain: &Chain, devices: Vec<Value>, plans: &[EpochPlan], random: &mut dyn Random) -> Vec<u8> {
    let members = Map::new()
        .with("seq", Value::Int(i64::from(chain.seq().unwrap().checked_add(1).unwrap())))
        .unwrap()
        .with("account", Value::bytes(chain.account()))
        .unwrap()
        .with("prev", Value::bytes(&chain.head().unwrap()))
        .unwrap()
        .with("at", int(T0 + 1))
        .unwrap()
        .with("devices", Value::Array(devices))
        .unwrap()
        .with("scopes", epochs(device, plans))
        .unwrap();
    device.sign_head(&members, random).unwrap()
}

fn scopes_value(pairs: &[(&str, u32)]) -> Value {
    Value::Array(pairs.iter().map(|(scope, epoch)| ScopeEpoch { scope: String::from(*scope), epoch: *epoch }.to_value().unwrap()).collect())
}

fn nonce(random: &mut dyn Random) -> Value {
    let mut nonce = [0u8; 16];
    random.fill(&mut nonce).unwrap();
    Value::bytes(&nonce)
}

fn intent_members(chain: &Chain, kind: &str, pairs: &[(&str, u32)], span: u64, random: &mut dyn Random) -> Map {
    Map::new()
        .with("kind", Value::text(kind))
        .unwrap()
        .with("account", Value::bytes(chain.account()))
        .unwrap()
        .with("bundle", Value::bytes(&chain.head().unwrap()))
        .unwrap()
        .with("scopes", scopes_value(pairs))
        .unwrap()
        .with("nbf", int(T0))
        .unwrap()
        .with("exp", int(T0.checked_add(span).unwrap()))
        .unwrap()
        .with("nonce", nonce(random))
        .unwrap()
}

fn routine_intent(device: &DevDevice, chain: &Chain, pairs: &[(&str, u32)], random: &mut dyn Random) -> Vec<u8> {
    let schedule = Map::new().with("every", Value::text("weekday")).unwrap();
    let members = intent_members(chain, "routine", pairs, 30 * DAY, random)
        .with("reads", Value::Int(10))
        .unwrap()
        .with("routine", Value::text(ROUTINE))
        .unwrap()
        .with("schedule", Value::Map(schedule))
        .unwrap()
        .with("releases", Value::Int(5))
        .unwrap();
    device.sign(ObjectType::Intent, &members, Role::Passcode, random).unwrap()
}

fn session_intent(device: &DevDevice, chain: &Chain, activation: &Activation, span: u64, random: &mut dyn Random) -> Vec<u8> {
    let members = intent_members(chain, "session", &[("core", 1)], span, random)
        .with("reads", Value::Int(10))
        .unwrap()
        .with("aud", Value::bytes(activation.id()))
        .unwrap();
    device.sign(ObjectType::Intent, &members, Role::Background, random).unwrap()
}

fn account(plans: &[EpochPlan], random: &mut dyn Random) -> (DevDevice, Vec<u8>, Chain) {
    let device = DevDevice::generate(random).unwrap();
    let genesis = device.genesis(T0, &sorted(plans.to_vec()), random).unwrap();
    let chain = Chain::verify(&[&genesis], Verifier::Development, None).unwrap();
    (device, genesis, chain)
}

fn epoch(scope: &str, epoch: u32) -> ScopeEpoch {
    ScopeEpoch { scope: String::from(scope), epoch }
}

#[test]
fn a_dev_device_signs_only_heads_that_list_it_with_its_mark() {
    let random = &mut Counter(7000);
    let device = DevDevice::generate(random).unwrap();
    let entry = device.device_entry().unwrap();
    let undeclared = Value::Map(entry.as_map().unwrap().without(&["dev"]));
    let genesis = |devices: Vec<Value>| {
        Map::new()
            .with("seq", Value::Int(0))
            .unwrap()
            .with("identity", Value::bytes(&device.identity().unwrap().public().unwrap()))
            .unwrap()
            .with("at", int(T0))
            .unwrap()
            .with("devices", Value::Array(devices))
            .unwrap()
            .with("scopes", epochs(&device, &[plan("core", 1, T0)]))
            .unwrap()
    };
    // The attack: the device's entry without `dev` made a chain production took, and everything the device then signed.
    assert_eq!(device.sign_head(&genesis(vec![undeclared]), random).err(), Some(Code::Internal));
    assert_eq!(device.sign_head(&genesis(vec![]), random).err(), Some(Code::Internal));
    let marked = device.sign_head(&genesis(vec![entry]), random).unwrap();
    assert_eq!(Chain::verify(&[&marked], Verifier::Production, None).err(), Some(Code::DevDevice));
    let chain = Chain::verify(&[&marked], Verifier::Development, None).unwrap();
    assert_eq!(chain.check_deployment(Deployment::Production), Err(Code::DevDevice));
}

#[test]
fn a_dev_device_reads_unauthenticated_only_from_the_unlock_log() {
    let random = &mut Counter(7100);
    let (device, _, chain) = account(&[plan("core", 1, T0)], random);
    let record = record_context("core", "memory", "m1", 1).unwrap();
    let waiting = crate::keyring::seal_to_current(&chain, "core", &record, b"x", T0, random).unwrap();
    assert_eq!(device.open(&chain, "core", &record, &waiting, Authentication::Optional).err(), Some(Code::Internal));
    assert_eq!(device.open(&chain, "core", &record, &waiting, Authentication::Required).err(), Some(Code::NotAuthenticated));
}

/// The Worker and one deposit under `intent`.
fn deposited(device: &DevDevice, intent: &[u8], random: &mut dyn Random) -> (KeyRelease, Vec<u8>) {
    let worker = KeyRelease::from_secrets(&[1; 32], &[2; 32]).unwrap();
    let (_, recipient) = worker.public_keys().unwrap();
    let deposit = device.deposit(&recipient, intent, random).unwrap();
    (worker, deposit)
}

/// A redemption of `deposit` under `intent` (no parent, no cancel records) against `chain` at `now`.
fn at<'a>(chain: &'a Chain, intent: &'a [u8], deposit: &'a [u8], now: u64) -> Redemption<'a> {
    Redemption { chain, intent, parent: None, cancelled: &[], now, deposit }
}

#[test]
fn a_release_carries_only_the_epochs_the_newest_head_still_lists() {
    let random = &mut Counter(8000);
    let routine = routine_scope();
    let first = [plan("core", 1, T0), plan(&routine, 1, T0)];
    let (device, genesis, chain1) = account(&first, random);
    let intent = routine_intent(&device, &chain1, &[("core", 1), (&routine, 1)], random);
    let (worker, deposit) = deposited(&device, &intent, random);
    let (_, _, arrived) = worker.open_deposit(&at(&chain1, &intent, &deposit, T0 + 1), verify::Taken::Unproved).unwrap();
    assert_eq!(arrived, vec![epoch("core", 1), epoch(&routine, 1)]);

    // A later head drops core 1 and adds core 2; the routine's own scope stays.
    let second = sorted(vec![plan("core", 2, T0 + 1), plan(&routine, 1, T0)]);
    let head1 = next_head(&device, &chain1, vec![device.device_entry().unwrap()], &second, random);
    let chain2 = Chain::verify(&[&genesis, &head1], Verifier::Development, None).unwrap();
    // Opened as on arrival, the deposit is refused whole; redeemed, it gives what the head still lists.
    assert_eq!(worker.open_deposit(&at(&chain2, &intent, &deposit, T0 + 2), verify::Taken::Unproved).err(), Some(Code::KeyMismatch));
    let (_, deposit_id, listed) = worker.redeem(&at(&chain2, &intent, &deposit, T0 + 2)).unwrap();
    assert_eq!(listed, vec![epoch(&routine, 1)]);

    let activation = Activation::generate(random).unwrap();
    let dropped = [epoch("core", 1)];
    let fields = |scopes| ReceiptFields { seq: 1, prev: None, scopes, due: T0 };
    let now = at(&chain2, &intent, &deposit, T0 + 2);
    assert_eq!(worker.release(&now, activation.key_object(), &fields(&dropped), random).err(), Some(Code::ScopeNotGranted));
    // The epoch, not only the scope's name, has to be one the redemption gives.
    let other_epoch = [epoch(&routine, 2)];
    assert_eq!(worker.release(&now, activation.key_object(), &fields(&other_epoch), random).err(), Some(Code::ScopeNotGranted));
    let (receipt, release) = worker.release(&now, activation.key_object(), &fields(&listed), random).unwrap();
    let named = object::decode(ObjectType::Receipt, &receipt).unwrap();
    assert_eq!(named.map.get("deposit").and_then(Value::as_bytes), Some(deposit_id.as_slice()));
    let (sign, _) = worker.public_keys().unwrap();
    let keys = verify::open_release(&chain2, &sign, &receipt, &intent, &activation, &release).unwrap();
    assert_eq!(keys.iter().map(|key| key.scope.clone()).collect::<Vec<_>>(), vec![epoch(&routine, 1)]);

    // With every epoch dropped there is nothing to release.
    let third = sorted(vec![plan("core", 2, T0 + 1), plan(&routine, 2, T0 + 1)]);
    let head2 = next_head(&device, &chain2, vec![device.device_entry().unwrap()], &third, random);
    let chain3 = Chain::verify(&[&genesis, &head1, &head2], Verifier::Development, None).unwrap();
    let (_, _, none) = worker.redeem(&at(&chain3, &intent, &deposit, T0 + 3)).unwrap();
    assert_eq!(none, Vec::new());
    assert_eq!(worker.release(&at(&chain3, &intent, &deposit, T0 + 3), activation.key_object(), &fields(&none), random).err(), Some(Code::ScopeNotGranted));
}

#[test]
fn a_release_redeems_again_so_no_earlier_redemption_carries_over() {
    let random = &mut Counter(8050);
    let (device, _, chain) = account(&[plan("core", 1, T0)], random);
    let intent = routine_intent(&device, &chain, &[("core", 1)], random);
    let (worker, deposit) = deposited(&device, &intent, random);
    let activation = Activation::generate(random).unwrap();
    let scopes = [epoch("core", 1)];
    let fields = ReceiptFields { seq: 1, prev: None, scopes: &scopes, due: T0 };
    worker.redeem(&at(&chain, &intent, &deposit, T0 + 1)).unwrap();
    // The attack: a good redemption, then failed ones (a cancel, the intent's exp passed); the earlier one was still releasable.
    let cancelled = [object::CancelTarget::Routine(String::from(ROUTINE))];
    let after_cancel = Redemption { cancelled: &cancelled, ..at(&chain, &intent, &deposit, T0 + DAY) };
    assert_eq!(worker.redeem(&after_cancel).err(), Some(Code::Cancelled));
    assert_eq!(worker.release(&after_cancel, activation.key_object(), &fields, random).err(), Some(Code::Cancelled));
    assert_eq!(worker.release(&at(&chain, &intent, &deposit, T0 + 31 * DAY), activation.key_object(), &fields, random).err(), Some(Code::Expired));
    assert!(worker.release(&at(&chain, &intent, &deposit, T0 + 1), activation.key_object(), &fields, random).is_ok());
}

#[test]
fn a_release_is_for_the_deposits_own_account() {
    let random = &mut Counter(8100);
    let (device, _, chain) = account(&[plan("core", 1, T0)], random);
    let (_, _, other) = account(&[plan("core", 1, T0)], random);
    let intent = routine_intent(&device, &chain, &[("core", 1)], random);
    let (worker, deposit) = deposited(&device, &intent, random);
    let activation = Activation::generate(random).unwrap();
    let scopes = [epoch("core", 1)];
    let fields = ReceiptFields { seq: 1, prev: None, scopes: &scopes, due: T0 };
    // The attack: a receipt naming another account for this deposit, which that account's chain then verified.
    assert_eq!(worker.release(&at(&other, &intent, &deposit, T0 + 1), activation.key_object(), &fields, random).err(), Some(Code::WrongAccount));
    let unheld = [epoch("conversation", 1)];
    let wider = ReceiptFields { scopes: &unheld, ..fields.clone() };
    assert_eq!(worker.release(&at(&chain, &intent, &deposit, T0 + 1), activation.key_object(), &wider, random).err(), Some(Code::ScopeNotGranted));
    assert!(worker.release(&at(&chain, &intent, &deposit, T0 + 1), activation.key_object(), &fields, random).is_ok());
}

#[test]
fn a_redemption_checks_the_intent_again_against_the_newest_chain() {
    let random = &mut Counter(8200);
    let first = DevDevice::generate(random).unwrap();
    let second = second_device(&first, random);
    let plans = [plan("core", 1, T0)];
    let genesis = sign_any_head(&first, &genesis_of(&first, vec![first.device_entry().unwrap(), second.device_entry().unwrap()], &plans), random);
    let chain1 = Chain::verify(&[&genesis], Verifier::Development, None).unwrap();
    let intent = routine_intent(&second, &chain1, &[("core", 1)], random);
    let (worker, deposit) = deposited(&second, &intent, random);
    worker.redeem(&at(&chain1, &intent, &deposit, T0 + 1)).unwrap();
    let head1 = next_head(&first, &chain1, vec![first.device_entry().unwrap()], &plans, random);
    let chain2 = Chain::verify(&[&genesis, &head1], Verifier::Development, None).unwrap();
    assert_eq!(worker.redeem(&at(&chain2, &intent, &deposit, T0 + 2)).err(), Some(Code::UnknownKey));
    let cancelled = [object::CancelTarget::Routine(String::from(ROUTINE))];
    assert_eq!(worker.redeem(&Redemption { cancelled: &cancelled, ..at(&chain1, &intent, &deposit, T0 + 2) }).err(), Some(Code::Cancelled));
}

fn renewal_of(device: &DevDevice, chain: &Chain, routine: &[u8], random: &mut dyn Random) -> Vec<u8> {
    let members = intent_members(chain, "renewal", &[("core", 1)], DAY, random)
        .with("parent", Value::bytes(&object::decode(ObjectType::Intent, routine).unwrap().id().unwrap()))
        .unwrap();
    device.sign(ObjectType::Intent, &members, Role::Background, random).unwrap()
}

#[test]
fn a_renewals_deposit_is_released_naming_the_renewal() {
    let random = &mut Counter(8300);
    let (device, _, chain) = account(&[plan("core", 1, T0)], random);
    let routine = routine_intent(&device, &chain, &[("core", 1)], random);
    let renewal = renewal_of(&device, &chain, &routine, random);
    let (worker, deposit) = deposited(&device, &renewal, random);
    assert_eq!(worker.redeem(&at(&chain, &renewal, &deposit, T0 + 1)).err(), Some(Code::WrongParent));
    let redemption = Redemption { parent: Some(&routine), ..at(&chain, &renewal, &deposit, T0 + 1) };
    let (verified, _, scopes) = worker.redeem(&redemption).unwrap();
    let activation = Activation::generate(random).unwrap();
    let fields = ReceiptFields { seq: 1, prev: None, scopes: &scopes, due: T0 };
    let (receipt, release) = worker.release(&redemption, activation.key_object(), &fields, random).unwrap();
    let named = object::decode(ObjectType::Receipt, &receipt).unwrap();
    assert_eq!(named.map.get("intent").and_then(Value::as_bytes), Some(verified.id.as_slice()));
    let (sign, _) = worker.public_keys().unwrap();
    assert_eq!(verify::open_release(&chain, &sign, &receipt, &renewal, &activation, &release).map(|keys| keys.len()), Ok(1));
    assert_eq!(verify::open_release(&chain, &sign, &receipt, &routine, &activation, &release).err(), Some(Code::WrongIntent));
}

/// A routine its second device signs, renewed by the first, its renewal's deposit redeemed with the routine and released to your Sylo's
/// keyring.
struct Renewed {
    routine: Vec<u8>,
    renewal: Vec<u8>,
    keyring: Keyring,
    genesis: Vec<u8>,
    chain: Chain,
    first: DevDevice,
}

/// A task intent of the task `TASK`.
fn task_intent(device: &DevDevice, chain: &Chain, pairs: &[(&str, u32)], random: &mut dyn Random) -> Vec<u8> {
    let members = intent_members(chain, "task", pairs, DAY, random)
        .with("reads", Value::Int(10))
        .unwrap()
        .with("task", Value::text(TASK))
        .unwrap()
        .with("releases", Value::Int(5))
        .unwrap();
    device.sign(ObjectType::Intent, &members, Role::Passcode, random).unwrap()
}

const TASK: &str = "EBESExQVFhcYGRobHB0eHw";

fn renewed(random: &mut dyn Random) -> Renewed {
    renewed_with(random, routine_intent)
}

/// Makes an intent of a device's on a chain, naming scopes and epochs.
type IntentMaker = fn(&DevDevice, &Chain, &[(&str, u32)], &mut dyn Random) -> Vec<u8>;

/// As [`renewed`], with the renewed intent `parent` makes: a routine's or a task's.
fn renewed_with(random: &mut dyn Random, parent: IntentMaker) -> Renewed {
    let first = DevDevice::generate(random).unwrap();
    let second = second_device(&first, random);
    let plans = [plan("core", 1, T0)];
    let genesis = sign_any_head(&first, &genesis_of(&first, vec![first.device_entry().unwrap(), second.device_entry().unwrap()], &plans), random);
    let chain = Chain::verify(&[&genesis], Verifier::Development, None).unwrap();
    let routine = parent(&second, &chain, &[("core", 1)], random);
    let renewal = renewal_of(&first, &chain, &routine, random);
    let (worker, deposit) = deposited(&first, &renewal, random);
    let redemption = Redemption { parent: Some(&routine), ..at(&chain, &renewal, &deposit, T0 + 1) };
    let activation = Activation::generate(random).unwrap();
    let scopes = [epoch("core", 1)];
    let fields = ReceiptFields { seq: 1, prev: None, scopes: &scopes, due: T0 };
    let (receipt, release) = worker.release(&redemption, activation.key_object(), &fields, random).unwrap();
    // Rule 85's `at` is when the redemption at this request checked the intent: the redemption's `now`.
    let receipt_body = object::decode(ObjectType::Receipt, &receipt).unwrap();
    assert_eq!(receipt_body.map.get("at").and_then(Value::as_int), Some(i64::try_from(T0 + 1).unwrap()));
    let (sign, _) = worker.public_keys().unwrap();
    let keys = verify::open_release(&chain, &sign, &receipt, &renewal, &activation, &release).unwrap();
    let decoded = |intent: &[u8]| {
        let decoded = object::decode(ObjectType::Intent, intent).unwrap();
        (decoded.id().unwrap(), Intent::from_decoded(&decoded).unwrap())
    };
    let ((renewal_id, renewal_body), (routine_id, routine_body)) = (decoded(&renewal), decoded(&routine));
    let receipt_id = object::decode(ObjectType::Receipt, &receipt).unwrap().id().unwrap();
    assert_eq!(Source::of(&renewal_id, &renewal_body, None, Some(receipt_id)).err(), Some(Code::WrongParent));
    assert_eq!(Source::of(&renewal_id, &renewal_body, Some(&renewal), Some(receipt_id)).err(), Some(Code::WrongParent));
    let source = Source::of(&renewal_id, &renewal_body, Some(&routine), Some(receipt_id)).unwrap();
    // A routine or task intent, given a parent it doesn't have, is refused rather than taking the parent's routine.
    assert_eq!(Source::of(&routine_id, &routine_body, Some(&routine), Some(receipt_id)).err(), Some(Code::WrongParent));
    let mut keyring = Keyring::default();
    keyring.add(keys, &source).unwrap();
    Renewed { routine, renewal, keyring, genesis, chain, first }
}

#[test]
fn a_cancel_of_a_routine_drops_its_renewals_keys() {
    let random = &mut Counter(9100);
    let Renewed { mut keyring, chain, .. } = renewed(random);
    let ctx = record_context("core", "memory", "m1", 1).unwrap();
    let record = keyring.seal(&chain, "core", &ctx, b"x", T0 + 2, random).unwrap();
    keyring.drop_task(ROUTINE);
    assert!(keyring.open(&chain, "core", &ctx, &record, T0 + 3).is_ok());
    // The attack: after the routine's cancel, the renewal's keys still opened and sealed.
    keyring.drop_routine(ROUTINE);
    assert_eq!(keyring.scopes(), Vec::new());
    assert_eq!(keyring.open(&chain, "core", &ctx, &record, T0 + 3).err(), Some(Code::WrongRecipient));
}

#[test]
fn a_cancel_of_a_task_drops_its_renewals_keys() {
    let random = &mut Counter(9150);
    let Renewed { mut keyring, chain, .. } = renewed_with(random, task_intent);
    let ctx = record_context("core", "memory", "m1", 1).unwrap();
    let record = keyring.seal(&chain, "core", &ctx, b"x", T0 + 2, random).unwrap();
    keyring.drop_routine(TASK);
    assert!(keyring.open(&chain, "core", &ctx, &record, T0 + 3).is_ok());
    keyring.drop_task(TASK);
    assert_eq!(keyring.scopes(), Vec::new());
}

#[test]
fn a_renewal_of_another_accounts_intent_gives_no_source() {
    let random = &mut Counter(9160);
    let (device, _, chain) = account(&[plan("core", 1, T0)], random);
    let (theirs, _, their_chain) = account(&[plan("core", 1, T0)], random);
    let routine = routine_intent(&theirs, &their_chain, &[("core", 1)], random);
    // A renewal on this account naming the other account's routine: the ids match, the accounts don't.
    let renewal = renewal_of(&device, &chain, &routine, random);
    let decoded = object::decode(ObjectType::Intent, &renewal).unwrap();
    let body = Intent::from_decoded(&decoded).unwrap();
    assert_eq!(Source::of(&decoded.id().unwrap(), &body, Some(&routine), None).err(), Some(Code::WrongParent));
    // A renewal of a renewal rests on no routine or task.
    let mine = routine_intent(&device, &chain, &[("core", 1)], random);
    let first_renewal = renewal_of(&device, &chain, &mine, random);
    let second = renewal_of(&device, &chain, &first_renewal, random);
    let decoded = object::decode(ObjectType::Intent, &second).unwrap();
    let body = Intent::from_decoded(&decoded).unwrap();
    assert_eq!(Source::of(&decoded.id().unwrap(), &body, Some(&first_renewal), None).err(), Some(Code::WrongParent));
}

#[test]
fn a_renewals_keys_stop_when_the_routines_signer_is_removed() {
    let random = &mut Counter(9200);
    let Renewed { routine, renewal, mut keyring, genesis, chain, first } = renewed(random);
    // The renewal's own signer stays; only the routine's goes.
    let head1 = next_head(&first, &chain, vec![first.device_entry().unwrap()], &[plan("core", 1, T0)], random);
    let chain2 = Chain::verify(&[&genesis, &head1], Verifier::Development, None).unwrap();
    assert_eq!(
        verify::verify_intent(&chain2, &renewal, T0 + 3, IntentRole::Reader, Some(&routine), &[], verify::Taken::Unproved).err(),
        Some(Code::WrongParent)
    );
    let ctx = record_context("core", "memory", "m1", 1).unwrap();
    assert!(keyring.seal(&chain, "core", &ctx, b"before", T0 + 3, random).is_ok());
    // The attack: the renewal's keys still sealed after the routine's device was removed.
    assert_eq!(keyring.seal(&chain2, "core", &ctx, b"after", T0 + 3, random).err(), Some(Code::ScopeNotGranted));
    keyring.forget(&chain2, T0 + 3);
    assert_eq!(keyring.scopes(), Vec::new());
}

#[test]
fn liveness_counts_only_under_the_accounts_own_chain() {
    let random = &mut Counter(9300);
    let plans = [plan("core", 1, T0)];
    let first = DevDevice::generate(random).unwrap();
    let second = second_device(&first, random);
    let genesis = sign_any_head(&first, &genesis_of(&first, vec![first.device_entry().unwrap(), second.device_entry().unwrap()], &plans), random);
    let chain1 = Chain::verify(&[&genesis], Verifier::Development, None).unwrap();
    let (keyring, _) = keyring_for(&chain1, &second, HOUR, random);
    let head1 = next_head(&first, &chain1, vec![first.device_entry().unwrap()], &plans, random);
    let chain2 = Chain::verify(&[&genesis, &head1], Verifier::Development, None).unwrap();
    let ctx = record_context("core", "memory", "m1", 1).unwrap();
    assert_eq!(keyring.seal(&chain2, "core", &ctx, b"x", T0 + 3, random).err(), Some(Code::ScopeNotGranted));
    // The attack: another account, under its own identity, listing the removed device's public entry and this account's epoch entries.
    let forger = DevDevice::generate(random).unwrap();
    let members = Map::new()
        .with("seq", Value::Int(0))
        .unwrap()
        .with("identity", Value::bytes(&forger.identity().unwrap().public().unwrap()))
        .unwrap()
        .with("at", int(T0))
        .unwrap()
        .with("devices", Value::Array(vec![second.device_entry().unwrap()]))
        .unwrap()
        .with("scopes", epochs(&first, &plans))
        .unwrap();
    let other = Chain::verify(&[&sign_any_head(&forger, &members, random)], Verifier::Development, None).unwrap();
    assert_ne!(other.account(), chain1.account());
    assert_eq!(keyring.seal(&other, "core", &ctx, b"x", T0 + 3, random).err(), Some(Code::ScopeNotGranted));
}

/// A second device of the same account: `first`'s ARK, its own id and keys.
fn second_device(first: &DevDevice, random: &mut dyn Random) -> DevDevice {
    let other = DevDevice::generate(random).unwrap();
    let (a, b) = (cbor::decode(&first.export().unwrap(), 1024).unwrap(), cbor::decode(&other.export().unwrap(), 1024).unwrap());
    let (Some(a), Some(b)) = (a.as_map(), b.as_map()) else {
        panic!("a dev file is a map");
    };
    let mut joined = a.without(&["id", "background", "passcode"]);
    for name in ["id", "background", "passcode"] {
        joined.insert(name, b.get(name).unwrap().clone()).unwrap();
    }
    DevDevice::import(&cbor::encode(&Value::Map(joined)).unwrap()).unwrap()
}

fn genesis_of(device: &DevDevice, mut devices: Vec<Value>, plans: &[EpochPlan]) -> Map {
    devices.sort_by(|x, y| x.as_map().unwrap().get("id").unwrap().as_bytes().cmp(&y.as_map().unwrap().get("id").unwrap().as_bytes()));
    Map::new()
        .with("seq", Value::Int(0))
        .unwrap()
        .with("identity", Value::bytes(&device.identity().unwrap().public().unwrap()))
        .unwrap()
        .with("at", int(T0))
        .unwrap()
        .with("devices", Value::Array(devices))
        .unwrap()
        .with("scopes", epochs(device, plans))
        .unwrap()
}

fn keyring_for(chain: &Chain, device: &DevDevice, span: u64, random: &mut dyn Random) -> (Keyring, Vec<u8>) {
    let activation = Activation::generate(random).unwrap();
    let intent = session_intent(device, chain, &activation, span, random);
    let sealed = device.seal_intent_keys(activation.key_object(), &intent, random).unwrap();
    let (verified, keys) = verify::open_intent_keys(chain, &intent, T0 + 1, &activation, &sealed).unwrap();
    let mut keyring = Keyring::default();
    keyring.add(keys, &Source::of(&verified.id, &verified.body, None, None).unwrap()).unwrap();
    (keyring, intent)
}

#[test]
fn the_keyring_stops_using_keys_at_their_intents_exp() {
    let random = &mut Counter(9500);
    let (device, _, chain) = account(&[plan("core", 1, T0)], random);
    let (mut keyring, _) = keyring_for(&chain, &device, HOUR, random);
    let ctx = record_context("core", "memory", "m1", 1).unwrap();
    let record = keyring.seal(&chain, "core", &ctx, b"x", T0 + 2, random).unwrap();
    let exp = T0 + HOUR;
    assert_eq!(keyring.open(&chain, "core", &ctx, &record, exp - 1).map(|opened| opened.plaintext.to_vec()), Ok(b"x".to_vec()));
    // The attack: keys from a one-hour session still sealed and opened a year later.
    let a_year_later = T0 + 365 * DAY;
    for now in [exp, a_year_later] {
        assert_eq!(keyring.seal(&chain, "core", &ctx, b"x", now, random).err(), Some(Code::ScopeNotGranted));
        assert_eq!(keyring.open(&chain, "core", &ctx, &record, now).err(), Some(Code::WrongRecipient));
    }
    keyring.forget(&chain, exp);
    assert_eq!(keyring.scopes(), Vec::new());
}

#[test]
fn the_keyring_stops_using_keys_a_removed_device_released() {
    let random = &mut Counter(9900);
    let first = DevDevice::generate(random).unwrap();
    let second = second_device(&first, random);
    let plans = [plan("core", 1, T0)];
    let genesis = sign_any_head(&first, &genesis_of(&first, vec![first.device_entry().unwrap(), second.device_entry().unwrap()], &plans), random);
    let chain1 = Chain::verify(&[&genesis], Verifier::Development, None).unwrap();
    let (mut keyring, intent) = keyring_for(&chain1, &second, HOUR, random);
    let ctx = record_context("core", "memory", "m1", 1).unwrap();
    let record = keyring.seal(&chain1, "core", &ctx, b"before", T0 + 2, random).unwrap();
    let head1 = next_head(&first, &chain1, vec![first.device_entry().unwrap()], &plans, random);
    let chain2 = Chain::verify(&[&genesis, &head1], Verifier::Development, None).unwrap();
    assert_eq!(verify::verify_intent(&chain2, &intent, T0 + 3, IntentRole::Reader, None, &[], verify::Taken::Unproved).err(), Some(Code::UnknownKey));
    // The attack: after the head removed the signing device, the keys still sealed and opened.
    assert_eq!(keyring.seal(&chain2, "core", &ctx, b"after", T0 + 3, random).err(), Some(Code::ScopeNotGranted));
    assert_eq!(keyring.open(&chain2, "core", &ctx, &record, T0 + 3).err(), Some(Code::WrongRecipient));
    assert!(keyring.open(&chain1, "core", &ctx, &record, T0 + 3).is_ok());
    keyring.forget(&chain2, T0 + 3);
    assert_eq!(keyring.scopes(), Vec::new());
}

#[test]
fn the_keyring_seals_only_to_the_chain_whose_head_lists_its_key() {
    let random = &mut Counter(9000);
    let plans = [plan("core", 1, T0)];
    let (device, _, chain) = account(&plans, random);
    let (keyring, _) = keyring_for(&chain, &device, HOUR, random);
    let (_, _, other) = account(&plans, random);
    let ctx = record_context("core", "memory", "m1", 1).unwrap();
    // The attack: handed another account's chain, the writer sealed to that account's key, authenticated with this one's.
    assert_eq!(keyring.seal(&other, "core", &ctx, b"secret", T0 + 2, random).err(), Some(Code::ScopeNotGranted));
    // A held secret of the current epoch's number but not the key its entry lists seals nothing, however live its source.
    let mut stray = Keyring::default();
    let wrong = object::ScopeKey { scope: epoch("core", 1), secret: crate::secret::Secret::copy_from(&[9; 32]).unwrap() };
    let source = Source {
        intent: [5; HASH_LEN],
        parent: None,
        receipt: None,
        account: *chain.account(),
        exp: T0 + HOUR,
        signers: vec![device.kid(Role::Background).unwrap()],
        routine: None,
        task: None,
    };
    stray.add(vec![wrong], &source).unwrap();
    assert_eq!(stray.seal(&chain, "core", &ctx, b"secret", T0 + 2, random).err(), Some(Code::ScopeNotGranted));
}

/// The keys a fresh session intent releases.
fn session_keys(chain: &Chain, device: &DevDevice, random: &mut dyn Random) -> Vec<object::ScopeKey> {
    let activation = Activation::generate(random).unwrap();
    let intent = session_intent(device, chain, &activation, HOUR, random);
    let sealed = device.seal_intent_keys(activation.key_object(), &intent, random).unwrap();
    verify::open_intent_keys(chain, &intent, T0 + 1, &activation, &sealed).unwrap().1
}

#[test]
fn a_cancel_of_a_routine_or_task_drops_what_its_intents_gave() {
    let random = &mut Counter(9600);
    let (device, _, chain) = account(&[plan("core", 1, T0)], random);
    let by = device.kid(Role::Passcode).unwrap();
    let source = |intent: u8, routine: Option<&str>, task: Option<&str>| Source {
        intent: [intent; HASH_LEN],
        parent: None,
        receipt: None,
        account: *chain.account(),
        exp: T0 + DAY,
        signers: vec![by],
        routine: routine.map(String::from),
        task: task.map(String::from),
    };
    let mut keyring = Keyring::default();
    keyring.add(session_keys(&chain, &device, random), &source(1, Some(ROUTINE), None)).unwrap();
    keyring.add(session_keys(&chain, &device, random), &source(2, None, Some("t_1"))).unwrap();
    let ctx = record_context("core", "memory", "m1", 1).unwrap();
    let record = keyring.seal(&chain, "core", &ctx, b"x", T0 + 2, random).unwrap();
    keyring.drop_routine(ROUTINE);
    assert!(keyring.open(&chain, "core", &ctx, &record, T0 + 3).is_ok());
    keyring.drop_task("t_1");
    assert_eq!(keyring.open(&chain, "core", &ctx, &record, T0 + 3).err(), Some(Code::WrongRecipient));
    // A renewal or a sub-intent names its parent: dropping the parent drops it too.
    let mut renewed = Keyring::default();
    renewed.add(session_keys(&chain, &device, random), &Source { parent: Some([1; HASH_LEN]), ..source(3, None, None) }).unwrap();
    renewed.drop_intent(&[1; HASH_LEN]);
    assert_eq!(renewed.scopes(), Vec::new());
}

#[test]
fn recovery_words_with_a_nul_after_a_word_are_unknown() {
    let entropy = [0x11u8; 32];
    let words = bip39::words(&entropy).unwrap();
    let split: Vec<&str> = words.split(' ').collect();
    let mut first = String::from(split[0]);
    first.push('\0');
    let mut last = String::from(split[23]);
    last.push('\0');
    let nul_first = [first.as_str()].into_iter().chain(split[1..].iter().copied()).collect::<Vec<_>>().join(" ");
    let nul_last = split[..23].iter().copied().chain([last.as_str()]).collect::<Vec<_>>().join(" ");
    assert_eq!(bip39::entropy(&nul_first).err(), Some(Code::UnknownWord));
    assert_eq!(bip39::entropy(&nul_last).err(), Some(Code::UnknownWord));
    assert_eq!(bip39::entropy(&words.to_uppercase()).err(), Some(Code::UnknownWord));
    assert_eq!(bip39::entropy(&words).map(|secret| secret.expose().to_vec()), Ok(entropy.to_vec()));
}

#[test]
fn recovery_words_are_the_lists_words_joined_by_single_spaces() {
    let random = &mut Counter(9700);
    for _ in 0..32 {
        let mut entropy = [0u8; 32];
        random.fill(&mut entropy).unwrap();
        let words = bip39::words(&entropy).unwrap();
        let split: Vec<&str> = words.split(' ').collect();
        assert_eq!(split.len(), 24);
        assert!(split.iter().all(|word| (3..=8).contains(&word.len()) && word.bytes().all(|byte| byte.is_ascii_lowercase())), "{words:?}");
        assert_eq!(bip39::entropy(&words).map(|secret| secret.expose().to_vec()), Ok(entropy.to_vec()));
    }
}

#[test]
fn a_handoff_whose_version_no_integer_holds_is_refused_as_a_handoff() {
    for version in [1 << 53, u64::MAX] {
        let records = [HandedRecord { scope: "core", kind: "note", id: "n_1", version, envelope: b"x" }];
        let handoff = Handoff { request: &[1; 16], records: &records, blobs: &[], sig: &[0; 64] };
        assert_eq!(verify_handoff("staging", &[&[0; 32]], &[0; 32], Some(&[1; 16]), &handoff).err(), Some(Code::HandoffRefused), "version {version}");
    }
}

#[test]
fn a_use_key_is_the_tagged_hash_of_the_actions_idem_and_the_use() {
    let idem = [3u8; 16];
    let expected = |n: i64| hash::sha256(&hash::tagged(Tag::Use, &[Value::bytes(&idem), Value::Int(n)]).unwrap());
    assert_eq!(hash::use_key(&idem, 1), Ok(expected(1)));
    assert_eq!(hash::use_key(&idem, 2), Ok(expected(2)));
    assert_ne!(hash::use_key(&idem, 1), hash::use_key(&idem, 2));
    assert_eq!(hash::use_key(&idem, 0).err(), Some(Code::Internal));
    assert_eq!(hash::use_key(&idem, 100), Ok(expected(100)));
    assert_eq!(hash::use_key(&idem, 101).err(), Some(Code::Internal));
    assert_eq!(hash::use_key(&idem[..15], 1).err(), Some(Code::Internal));
}

/// `count` routine scopes, epoch 1 each, from [`T0`]: valid scope names past rule 25's fixed ones.
fn routine_plans(count: usize, offset: usize) -> Vec<EpochPlan> {
    let plans = (offset..offset.checked_add(count).unwrap()).map(|index| {
        let mut id = [0u8; 16];
        id[..8].copy_from_slice(&u64::try_from(index).unwrap().to_be_bytes());
        let mut scope = String::from("routine:");
        scope.push_str(&crate::b64u::encode(&id));
        plan(&scope, 1, T0)
    });
    sorted(plans.collect())
}

fn head_listing(device: &DevDevice, chain: Option<&Chain>, devices: Vec<Value>, plans: &[EpochPlan], random: &mut dyn Random) -> Vec<u8> {
    match chain {
        None => sign_any_head(device, &genesis_of(device, devices, plans), random),
        Some(chain) => next_head(device, chain, devices, plans, random),
    }
}

#[test]
fn a_chain_lists_at_most_256_scopes_over_its_life() {
    let random = &mut Counter(9800);
    let device = DevDevice::generate(random).unwrap();
    let devices = || vec![device.device_entry().unwrap()];
    let at_most = head_listing(&device, None, devices(), &routine_plans(256, 0), random);
    assert!(Chain::verify(&[&at_most], Verifier::Development, None).is_ok());
    let one_more = head_listing(&device, None, devices(), &routine_plans(257, 0), random);
    assert_eq!(Chain::verify(&[&one_more], Verifier::Development, None).err(), Some(Code::ChainTooLarge));
    // A scope listed with two epochs counts once.
    let mut plans = routine_plans(256, 0);
    let first = plans[0].scope.clone();
    plans.push(plan(&first, 2, T0 + 1));
    let two_epochs = head_listing(&device, None, devices(), &sorted(plans), random);
    assert!(Chain::verify(&[&two_epochs], Verifier::Development, None).is_ok());

    // Over the chain's life: 200 at the genesis, 56 new at the next head (256), then one more new scope at the head after.
    let genesis = head_listing(&device, None, devices(), &routine_plans(200, 0), random);
    let mut chain = Chain::verify(&[&genesis], Verifier::Development, None).unwrap();
    let second = head_listing(&device, Some(&chain), devices(), &routine_plans(56, 200), random);
    chain.extend(&second).unwrap();
    let small = chain.bytes();
    let third = head_listing(&device, Some(&chain), devices(), &routine_plans(1, 256), random);
    assert_eq!(chain.extend(&third).err(), Some(Code::ChainTooLarge));
    assert_eq!((chain.seq(), chain.bytes()), (Ok(1), small), "a refused head leaves the chain as it was");
    // A head listing again the scopes the head before it listed adds nothing to the count.
    let again = head_listing(&device, Some(&chain), devices(), &routine_plans(56, 200), random);
    assert!(chain.extend(&again).is_ok());
}

#[test]
fn a_chain_lists_at_most_256_known_keys_over_its_life() {
    let random = &mut Counter(9900);
    let identity = DevDevice::generate(random).unwrap();
    let plans = [plan("core", 1, T0)];
    // Each dev device lists two known keys; sixteen devices a head, eight heads of new devices: 256.
    let mut heads = Vec::new();
    let mut chain: Option<Chain> = None;
    for _ in 0..8 {
        let mut devices: Vec<Value> = (0..15).map(|_| DevDevice::generate(random).unwrap().device_entry().unwrap()).collect();
        devices.push(identity.device_entry().unwrap());
        devices.sort_by(|x, y| x.as_map().unwrap().get("id").unwrap().as_bytes().cmp(&y.as_map().unwrap().get("id").unwrap().as_bytes()));
        let head = head_listing(&identity, chain.as_ref(), devices, &plans, random);
        heads.push(head);
        chain = Some(Chain::verify(&heads, Verifier::Development, None).unwrap());
    }
    let mut chain = chain.unwrap();
    // 8 heads of 15 new devices and the identity's own: 8 x 30 + 2 = 242 keys; 7 more new devices make 256.
    let mut devices: Vec<Value> = (0..7).map(|_| DevDevice::generate(random).unwrap().device_entry().unwrap()).collect();
    devices.push(identity.device_entry().unwrap());
    devices.sort_by(|x, y| x.as_map().unwrap().get("id").unwrap().as_bytes().cmp(&y.as_map().unwrap().get("id").unwrap().as_bytes()));
    let full = head_listing(&identity, Some(&chain), devices.clone(), &plans, random);
    chain.extend(&full).unwrap();
    let mut over = devices;
    over.push(DevDevice::generate(random).unwrap().device_entry().unwrap());
    over.sort_by(|x, y| x.as_map().unwrap().get("id").unwrap().as_bytes().cmp(&y.as_map().unwrap().get("id").unwrap().as_bytes()));
    let one_more = head_listing(&identity, Some(&chain), over, &plans, random);
    assert_eq!(chain.extend(&one_more).err(), Some(Code::ChainTooLarge));
}

#[test]
fn a_chains_size_grows_with_what_it_keeps() {
    let random = &mut Counter(9950);
    let device = DevDevice::generate(random).unwrap();
    let small = Chain::verify(&[&head_listing(&device, None, vec![device.device_entry().unwrap()], &routine_plans(1, 0), random)], Verifier::Development, None)
        .unwrap();
    let large =
        Chain::verify(&[&head_listing(&device, None, vec![device.device_entry().unwrap()], &routine_plans(256, 0), random)], Verifier::Development, None)
            .unwrap();
    // Each kept scope costs at least its name, its epoch entry's key and the map's entry.
    assert!(large.bytes() > small.bytes() + 255 * (30 + 32), "{} vs {}", large.bytes(), small.bytes());
}

#[test]
fn sha1_is_built_in() {
    use sha1::Digest;
    // FIPS 180-4's example "abc".
    let digest = sha1::Sha1::digest(b"abc");
    assert_eq!(digest.as_slice(), [0xa9, 0x99, 0x3e, 0x36, 0x47, 0x06, 0x81, 0x6a, 0xba, 0x3e, 0x25, 0x71, 0x78, 0x50, 0xc2, 0x6c, 0x9c, 0xd0, 0xd8, 0x9d]);
}

/// A routine intent's members (rule 67) with the `ext` given, for the shapes of rule 67's `!look`.
fn look_members(chain: &Chain, pairs: &[(&str, u32)], ext: Map, span: u64, random: &mut dyn Random) -> Map {
    let schedule = Map::new().with("every", Value::text("weekday")).unwrap();
    intent_members(chain, "routine", pairs, span, random)
        .with("reads", Value::Int(10))
        .unwrap()
        .with("routine", Value::text(ROUTINE))
        .unwrap()
        .with("schedule", Value::Map(schedule))
        .unwrap()
        .with("releases", Value::Int(5))
        .unwrap()
        .with("ext", Value::Map(ext))
        .unwrap()
}

/// The two names of the one marker (rule 67): `!look`, and `!check-in` as a verifier still accepts it.
const LOOK_NAMES: [&str; 2] = [object::LOOK_EXTENSION, object::CHECK_IN_EXTENSION];

fn look_ext(name: &str) -> Map {
    Map::new().with(name, Value::Bool(true)).unwrap()
}

#[test]
fn a_look_routine_intent_verifies_signed_by_the_background_key_and_every_other_routine_still_needs_presence() {
    let random = &mut Counter(9600);
    let (device, _, chain) = account(&[plan("core", 1, T0), plan("connectors", 1, T0), plan("conversation", 1, T0), plan("profile", 1, T0)], random);
    let pairs = [("connectors", 1), ("conversation", 1), ("core", 1), ("profile", 1)];
    let verify = |intent: &[u8], role: IntentRole<'_>| verify::verify_intent(&chain, intent, T0 + 1, role, None, &[], verify::Taken::Unproved);
    for name in LOOK_NAMES {
        let look = look_members(&chain, &pairs, look_ext(name), 30 * DAY, random);
        for role in [Role::Background, Role::Passcode] {
            let intent = device.sign(ObjectType::Intent, &look, role, random).unwrap();
            let verified = verify(&intent, IntentRole::Reader).unwrap();
            assert!(verified.body.look && !verified.body.needs_presence(), "{name}");
            assert_eq!(verified.signed.role, role);
            assert_eq!(verify(&intent, IntentRole::Background).map(|verified| verified.id), Ok(verified.id));
        }
    }
    // Carrying both names is one marker said twice.
    let both = look_ext(object::LOOK_EXTENSION).with(object::CHECK_IN_EXTENSION, Value::Bool(true)).unwrap();
    let both = device.sign(ObjectType::Intent, &look_members(&chain, &pairs, both, 30 * DAY, random), Role::Background, random).unwrap();
    assert!(verify(&both, IntentRole::Reader).unwrap().body.look);
    // The control: the same routine without the extension is a presence key's alone.
    let plain = look_members(&chain, &pairs, Map::new().with("note", Value::text("x")).unwrap(), 30 * DAY, random).without(&["ext"]);
    let by_background = device.sign(ObjectType::Intent, &plain, Role::Background, random).unwrap();
    assert_eq!(verify(&by_background, IntentRole::Reader).err(), Some(Code::WrongKeyRole));
    let by_presence = device.sign(ObjectType::Intent, &plain, Role::Passcode, random).unwrap();
    assert!(!verify(&by_presence, IntentRole::Reader).unwrap().body.look);
    // A task intent has no look form: the extension on it is refused, and without it the background key is.
    let task =
        intent_members(&chain, "task", &[("core", 1)], 30 * DAY, random).with("reads", Value::Int(10)).and_then(|map| map.with("task", Value::text(TASK)));
    let task = task.unwrap().with("releases", Value::Int(5)).unwrap();
    let by_background = device.sign(ObjectType::Intent, &task, Role::Background, random).unwrap();
    assert_eq!(verify(&by_background, IntentRole::Reader).err(), Some(Code::WrongKeyRole));
}

#[test]
fn a_look_intent_that_is_not_the_one_narrow_shape_is_an_invalid_object() {
    let random = &mut Counter(9650);
    let (device, _, chain) = account(&[plan("core", 1, T0), plan("files", 1, T0), plan("vault", 1, T0), plan(&routine_scope(), 1, T0)], random);
    let sign = |members: &Map, random: &mut Counter| device.sign(ObjectType::Intent, members, Role::Background, random).err();
    for name in LOOK_NAMES {
        assert_eq!(sign(&look_members(&chain, &[("core", 1)], look_ext(name), 30 * DAY, random), random), None, "{name}");
        // A scope beyond connectors, conversation, core and profile.
        for pairs in [&[("core", 1), ("files", 1)][..], &[("core", 1), ("vault", 1)][..], &[("core", 1), (&routine_scope(), 1)][..]] {
            assert_eq!(sign(&look_members(&chain, pairs, look_ext(name), 30 * DAY, random), random), Some(Code::InvalidObject), "{name} {pairs:?}");
        }
        // An allowance, so something it could do at once.
        let allowed = look_ext(name).with("allow", Value::bytes(&[7; 32])).unwrap();
        assert_eq!(sign(&look_members(&chain, &[("core", 1)], allowed, 30 * DAY, random), random), Some(Code::InvalidObject), "{name}");
        // A list of skills, which a look routine has none of.
        let skilled = look_ext(name).with("skills", Value::Array(vec![Value::bytes(&[9; 32])])).unwrap();
        assert_eq!(sign(&look_members(&chain, &[("core", 1)], skilled, 30 * DAY, random), random), Some(Code::InvalidObject), "{name}");
        // A value other than `true`.
        for value in [Value::Bool(false), Value::Int(1), Value::text("true")] {
            let ext = Map::new().with(name, value).unwrap();
            assert_eq!(sign(&look_members(&chain, &[("core", 1)], ext, 30 * DAY, random), random), Some(Code::InvalidObject), "{name}");
        }
        // A longer life than a routine's.
        let long = look_members(&chain, &[("core", 1)], look_ext(name), 401 * DAY, random);
        assert_eq!(sign(&long, random), Some(Code::InvalidObject), "{name}");
        // Any other kind of intent.
        let session = intent_members(&chain, "session", &[("core", 1)], HOUR, random)
            .with("aud", Value::bytes(&[8; 32]))
            .and_then(|map| map.with("reads", Value::Int(10)));
        let session = session.unwrap().with("ext", Value::Map(look_ext(name))).unwrap();
        assert_eq!(sign(&session, random), Some(Code::InvalidObject), "{name}");
        let task =
            intent_members(&chain, "task", &[("core", 1)], 30 * DAY, random).with("task", Value::text(TASK)).and_then(|map| map.with("reads", Value::Int(10)));
        let task = task.unwrap().with("releases", Value::Int(5)).and_then(|map| map.with("ext", Value::Map(look_ext(name)))).unwrap();
        assert_eq!(sign(&task, random), Some(Code::InvalidObject), "{name}");
    }
    // Either name false beside the other true is still not the marker.
    let mixed = look_ext(object::LOOK_EXTENSION).with(object::CHECK_IN_EXTENSION, Value::Bool(false)).unwrap();
    assert_eq!(sign(&look_members(&chain, &[("core", 1)], mixed, 30 * DAY, random), random), Some(Code::InvalidObject));
}

#[test]
fn a_renewal_of_a_look_intent_verifies_and_keeps_its_routine() {
    let random = &mut Counter(9700);
    let (device, _, chain) = account(&[plan("core", 1, T0)], random);
    for name in LOOK_NAMES {
        let members = look_members(&chain, &[("core", 1)], look_ext(name), 30 * DAY, random);
        let look = device.sign(ObjectType::Intent, &members, Role::Background, random).unwrap();
        let renewal = renewal_of(&device, &chain, &look, random);
        let verified = verify::verify_intent(&chain, &renewal, T0 + 1, IntentRole::Reader, Some(&look), &[], verify::Taken::Unproved).unwrap();
        assert_eq!(verified.signed.role, Role::Background);
        assert_eq!(verified.renews, Some(object::decode(ObjectType::Intent, &look).unwrap().id().unwrap()));
        // The routine's cancel stops the renewal as it does any routine's.
        let cancelled = [object::CancelTarget::Routine(String::from(ROUTINE))];
        assert_eq!(
            verify::verify_intent(&chain, &renewal, T0 + 1, IntentRole::Reader, Some(&look), &cancelled, verify::Taken::Unproved).err(),
            Some(Code::Cancelled)
        );
    }
}

// Retiring a web device (rule 258).

mod retire {
    use alloc::vec::Vec;

    use crate::cbor::{Map, Value};
    use crate::chain::Chain;
    use crate::dev::DevDevice;
    use crate::envelope_tests::{web_account, web_accounts};
    use crate::error::Code;
    use crate::make;
    use crate::object::{CancelTarget, ObjectType, Role};
    use crate::random::Random;
    use crate::test_support::{Counter, T0};
    use crate::verify::{self, Canceller, SignedBy};

    const DAY: u64 = 86_400_000;

    /// A retire of `device` made as the key page makes one: the body from the core, the browser's background key signing the message.
    fn retire(chain: &Chain, signer: &DevDevice, device: &[u8; 16], random: &mut dyn Random) -> Vec<u8> {
        let key = signer.key(Role::Background).unwrap();
        let (public, by) = make::es256_entry(key).unwrap();
        let (body, message) = verify::retire_body(chain.account(), &chain.head().unwrap(), &by, device, T0).unwrap();
        verify::retire_statement(&body, &public, &key.sign(&message, random).unwrap()).unwrap()
    }

    /// A cancel naming `device`, signed with `by` whatever its signature: how a test reaches a key the retire's own builder would not sign for.
    fn retire_by(chain: &Chain, by: &[u8; 32], device: &[u8; 16]) -> Vec<u8> {
        let members = Map::new()
            .with("account", Value::bytes(chain.account()))
            .unwrap()
            .with("bundle", Value::bytes(&chain.head().unwrap()))
            .unwrap()
            .with("device", Value::bytes(device))
            .unwrap()
            .with("at", Value::Int(i64::try_from(T0).unwrap()))
            .unwrap();
        let body = make::signed_body(ObjectType::Cancel, &members, by).unwrap();
        make::assemble(ObjectType::Cancel, &body, &[7; 64]).unwrap()
    }

    #[test]
    fn retire_by_own_background_key() {
        let random = &mut Counter(4000);
        let (_, browser, chain) = web_account(random, T0 + DAY);
        let statement = retire(&chain, &browser, browser.id(), random);
        let verified = verify::verify_cancel(&chain, &statement, Some(T0)).unwrap();
        assert_eq!(verified.target, CancelTarget::Device(*browser.id()));
        assert_eq!(verified.target.member(), "device");
        assert_eq!(verified.by, Canceller::Device(SignedBy { device: *browser.id(), role: Role::Background }));
        // The same statement as a device's own signing makes it.
        let members = Map::new()
            .with("account", Value::bytes(chain.account()))
            .unwrap()
            .with("bundle", Value::bytes(&chain.head().unwrap()))
            .unwrap()
            .with("device", Value::bytes(browser.id()))
            .unwrap()
            .with("at", Value::Int(i64::try_from(T0).unwrap()))
            .unwrap();
        let signed = browser.sign(ObjectType::Cancel, &members, Role::Background, random).unwrap();
        assert!(verify::verify_cancel(&chain, &signed, Some(T0)).is_ok());
    }

    #[test]
    fn retire_by_passkey_is_wrong_key_role() {
        let random = &mut Counter(4100);
        let (_, browser, chain) = web_account(random, T0 + DAY);
        let passkey = chain.known_keys().iter().find(|key| key.role == Role::Passkey).unwrap();
        let statement = retire_by(&chain, &passkey.kid, browser.id());
        assert_eq!(verify::verify_cancel(&chain, &statement, Some(T0)).err(), Some(Code::WrongKeyRole));
    }

    #[test]
    fn retire_by_a_full_devices_key_is_wrong_key_role() {
        let random = &mut Counter(4200);
        let (device, browser, chain) = web_account(random, T0 + DAY);
        let statement = retire(&chain, &device, browser.id(), random);
        assert_eq!(verify::verify_cancel(&chain, &statement, Some(T0)).err(), Some(Code::WrongKeyRole));
    }

    #[test]
    fn retire_of_other_device_is_wrong_device() {
        let random = &mut Counter(4300);
        let (device, browsers, chain) = web_accounts(random, &[T0 + DAY, T0 + 2 * DAY]);
        let (first, second) = (&browsers[0], &browsers[1]);
        assert!(verify::verify_cancel(&chain, &retire(&chain, first, first.id(), random), Some(T0)).is_ok());
        // One web device's background key, naming another web device, a full device, or an id no head lists.
        for named in [*second.id(), *device.id(), [0x42; 16]] {
            let statement = retire(&chain, first, &named, random);
            assert_eq!(verify::verify_cancel(&chain, &statement, Some(T0)).err(), Some(Code::WrongDevice), "{named:?}");
        }
    }

    #[test]
    fn retire_past_until_verifies() {
        let random = &mut Counter(4400);
        let (_, browser, chain) = web_account(random, T0 + DAY);
        let statement = retire(&chain, &browser, browser.id(), random);
        let after = T0 + 3 * DAY;
        let background = browser.kid(Role::Background).unwrap();
        // Past its `until` the key is no known key for anything else (rule 251), and still signs its own retire.
        assert!(chain.signer(&background, Some(after)).is_none());
        assert!(verify::verify_cancel(&chain, &statement, Some(after)).is_ok());
        // With no clock no web key is known, a retire included; and a key whose `until` lies further ahead than a head may set it stays unknown.
        assert_eq!(verify::verify_cancel(&chain, &statement, None).err(), Some(Code::UnknownKey));
        assert_eq!(verify::verify_cancel(&chain, &statement, Some(T0 - 40 * DAY)).err(), Some(Code::UnknownKey));
    }

    #[test]
    fn a_retire_names_exactly_one_target_of_16_bytes() {
        let random = &mut Counter(4500);
        let (_, browser, chain) = web_account(random, T0 + DAY);
        let by = browser.kid(Role::Background).unwrap();
        let members = |device: Value, extra: Option<(&str, Value)>| {
            let mut members = Map::new()
                .with("account", Value::bytes(chain.account()))
                .unwrap()
                .with("bundle", Value::bytes(&chain.head().unwrap()))
                .unwrap()
                .with("device", device)
                .unwrap()
                .with("at", Value::Int(i64::try_from(T0).unwrap()))
                .unwrap();
            if let Some((name, value)) = extra {
                members.insert(name, value).unwrap();
            }
            make::signed_body(ObjectType::Cancel, &members, &by).unwrap()
        };
        let decodes = |body: Vec<u8>| make::assemble(ObjectType::Cancel, &body, &[0; 64]).err();
        assert_eq!(decodes(members(Value::bytes(browser.id()), None)), None);
        assert_eq!(decodes(members(Value::bytes(&[1u8; 15]), None)), Some(Code::InvalidObject));
        assert_eq!(decodes(members(Value::bytes(&[1u8; 32]), None)), Some(Code::InvalidObject));
        assert_eq!(decodes(members(Value::bytes(browser.id()), Some(("intent", Value::bytes(&[5u8; 32]))))), Some(Code::InvalidObject));
    }
}
