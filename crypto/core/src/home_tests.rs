//! Your Sylo on a computer beyond its vectors (crypto objects spec, rules 265 to 284): a dev device takes its account's Sylo in and brings it
//! back; the keeper's objects signed by the background key alone; a whole channel from both ends with fresh keys, ended by any refusal and
//! wiped; a home's release from the ARK to the runtime and its chain of receipts; and a package written with no key and opened by the
//! keyring, its manifest by the home or by the exporting activation.

use alloc::vec;
use alloc::vec::Vec;

use crate::backup::{BackupSealer, More, OwnHeader};
use crate::cbor::{self, Map, Value};
use crate::chain::{Chain, Verifier};
use crate::check::ScopeEpoch;
use crate::dev::DevDevice;
use crate::error::Code;
use crate::home::channel::{self, PLAINTEXT_MAX};
use crate::home::package::{self, Expected, ManifestFields, ManifestSigner, PACKAGE_ID_LEN, PartHeader, PartName, PartSum};
use crate::home::{self, HomeReceiptFields, Homing, MoveTo};
use crate::kem::KEM_X25519;
use crate::keyring::{Keyring, Source};
use crate::keys::Activation;
use crate::object::{self, HEADER_LIMIT, Intent, ObjectType, Role};
use crate::random::Random as _;
use crate::test_support::{Counter, T0, plans};
use crate::verify::{self, IntentRole, Taken, VerifiedReceipt};

const HOUR: u64 = 3_600_000;
const DAY: u64 = 86_400_000;

fn int(value: u64) -> Value {
    Value::Int(i64::try_from(value).unwrap())
}

/// A dev device's account, then the head that takes its Sylo in: the statement signed with the device's own presence key.
pub(crate) fn taken_in(seed: u64) -> (DevDevice, Vec<Vec<u8>>, Chain) {
    let random = &mut Counter(seed);
    let device = DevDevice::generate(random).unwrap();
    let genesis = device.genesis(T0, &plans(), random).unwrap();
    let chain = Chain::verify(&[&genesis], Verifier::Development, None).unwrap();
    let statement = home::statement_members(chain.account(), &chain.head().unwrap(), 1, Homing::To(*device.id()), T0 + HOUR).unwrap();
    let statement = device.sign(ObjectType::HomeStatement, &statement, Role::Passcode, random).unwrap();
    let ext = home::homing_ext(Map::new(), Some(*device.id()), &statement).unwrap();
    let last = chain.last();
    let members = chain.next_members(&last.devices, &last.scopes, ext, T0 + DAY).unwrap();
    let head = device.sign_head(&members, random).unwrap();
    let heads = vec![genesis, head];
    let chain = Chain::verify(&heads, Verifier::Development, None).unwrap();
    (device, heads, chain)
}

fn ticket(device: &DevDevice, chain: &Chain, activation: &Activation, role: Role) -> Result<Vec<u8>, Code> {
    let key = home::channel_key(activation.secret().expose())?;
    let members = home::ticket_members(chain.account(), &chain.head()?, device.id(), activation.key_object(), &key, T0 + DAY, T0 + 2 * DAY)?;
    device.sign(ObjectType::HomeTicket, &members, role, &mut Counter(9))
}

#[test]
fn a_device_takes_its_sylo_in_with_its_own_presence_key_and_any_full_device_brings_it_back() {
    let (device, mut heads, chain) = taken_in(1);
    assert_eq!(chain.home(), Some(*device.id()));
    assert_eq!(chain.home_at(&chain.head().unwrap()).map(|home| home.device), Some(*device.id()));
    assert!(chain.home_at(chain.account()).is_none(), "the genesis names no home");
    // A later head keeps the home without saying so: next_members carries `!home` on.
    let last = chain.last();
    let kept = device.sign_head(&chain.next_members(&last.devices, &last.scopes, Map::new(), T0 + 2 * DAY).unwrap(), &mut Counter(2)).unwrap();
    let mut extended = chain.clone();
    extended.extend(&kept).unwrap();
    assert_eq!(extended.home(), Some(*device.id()));
    // Back to the cloud, the statement naming where it leaves from.
    let statement = home::statement_members(chain.account(), &chain.head().unwrap(), 2, Homing::From(*device.id()), T0 + 2 * DAY).unwrap();
    let statement = device.sign(ObjectType::HomeStatement, &statement, Role::Passcode, &mut Counter(3)).unwrap();
    let ext = home::homing_ext(Map::new(), None, &statement).unwrap();
    let back = device.sign_head(&chain.next_members(&last.devices, &last.scopes, ext, T0 + 2 * DAY).unwrap(), &mut Counter(4)).unwrap();
    heads.push(back);
    let back = Chain::verify(&heads, Verifier::Development, None).unwrap();
    assert_eq!(back.home(), None);
    assert!(back.home_at(&back.ids()[1]).is_some(), "the head that named the home still names it, for its receipts and packages");
    // A background key never signs a statement: the platform device refuses before asking, and the chain refuses the head.
    let members = home::statement_members(chain.account(), &chain.head().unwrap(), 2, Homing::From(*device.id()), T0).unwrap();
    let by_background = device.sign(ObjectType::HomeStatement, &members, Role::Background, &mut Counter(5)).unwrap();
    let ext = home::homing_ext(Map::new(), None, &by_background).unwrap();
    let refused = device.sign_head(&chain.next_members(&last.devices, &last.scopes, ext, T0 + 2 * DAY).unwrap(), &mut Counter(6)).unwrap();
    assert_eq!(chain.clone().extend(&refused), Err(Code::WrongKeyRole));
    assert_eq!(home::statement_members(chain.account(), &chain.head().unwrap(), 0, Homing::To(*device.id()), T0).err(), Some(Code::InvalidObject));
}

#[test]
fn a_ticket_vouches_for_the_activation_and_the_channel_runs_from_both_ends_with_fresh_keys() {
    let (device, _, chain) = taken_in(10);
    let runtime = Activation::generate(&mut Counter(11)).unwrap();
    let ticket = ticket(&device, &chain, &runtime, Role::Background).unwrap();
    let verified = home::verify_home_ticket(&chain, &ticket, T0 + DAY, None).unwrap();
    assert_eq!(verified.activation_id, *runtime.id());
    // The client: an initiator from the verified ticket.
    let (initiator, message1) = channel::initiate(chain.account(), &verified.id, &verified.key, &mut Counter(12)).unwrap();
    assert_eq!(message1.len(), channel::MESSAGE1_LEN);
    let (mut responder, message2) = channel::respond(runtime.secret().expose(), chain.account(), &verified.id, &message1, &mut Counter(13)).unwrap();
    assert_eq!(message2.len(), channel::MESSAGE2_LEN);
    let mut client = initiator.finish(&message2).unwrap();
    assert_eq!(client.hash(), responder.hash());
    // The channel proof goes first, alone: the client's background key over the channel hash.
    let proof = home::channel_proof_members(chain.account(), &chain.head().unwrap(), client.hash(), None).unwrap();
    let proof = device.sign(ObjectType::ChannelProof, &proof, Role::Background, &mut Counter(14)).unwrap();
    let sealed = client.seal(&proof).unwrap();
    let received = responder.open(&sealed).unwrap();
    let opener = home::verify_channel_proof(&chain, &received, responder.hash(), T0 + DAY, None).unwrap();
    assert_eq!(opener, home::ChannelOpener::Device(verify::SignedBy { device: *device.id(), role: Role::Background }));
    assert_eq!(home::verify_channel_proof(&chain, &received, &[0; 32], T0 + DAY, None), Err(Code::WrongChallenge));
    // Frames both ways, each opened once and in order.
    let reply = responder.seal(b"hello from home").unwrap();
    assert_eq!(client.open(&reply).unwrap().as_slice(), b"hello from home");
    let first = client.seal(b"one").unwrap();
    let second = client.seal(b"two").unwrap();
    assert_eq!(responder.open(&second), Err(Code::OpenFailed), "out of order");
    assert!(responder.ended(), "a refusal ends the channel");
    assert_eq!(responder.open(&first), Err(Code::Internal), "an ended channel holds no key");
    assert_eq!(client.seal(&vec![0; PLAINTEXT_MAX + 1]), Err(Code::TooLarge));
    assert!(client.ended());
    // Another ticket's prologue, or another activation, opens nothing.
    let (_, other) = channel::initiate(chain.account(), &[7; 32], &verified.key, &mut Counter(15)).unwrap();
    assert_eq!(channel::respond(runtime.secret().expose(), chain.account(), &verified.id, &other, &mut Counter(16)).err(), Some(Code::OpenFailed));
    let stranger = Activation::generate(&mut Counter(17)).unwrap();
    assert_eq!(channel::respond(stranger.secret().expose(), chain.account(), &verified.id, &message1, &mut Counter(18)).err(), Some(Code::OpenFailed));
}

#[test]
fn the_keepers_objects_are_signed_by_the_background_key_alone_and_moves_by_a_presence_key() {
    let (device, _, chain) = taken_in(20);
    let runtime = Activation::generate(&mut Counter(21)).unwrap();
    let by_presence = ticket(&device, &chain, &runtime, Role::Passcode).unwrap();
    assert_eq!(home::verify_home_ticket(&chain, &by_presence, T0 + DAY, None).err(), Some(Code::WrongKeyRole));
    let proof = home::tunnel_proof_members(chain.account(), &chain.head().unwrap(), &[3; 32], &[4; 32], T0 + DAY).unwrap();
    let proof = device.sign(ObjectType::TunnelProof, &proof, Role::Background, &mut Counter(22)).unwrap();
    assert!(home::verify_tunnel_proof(&chain, &proof, &[3; 32], &[4; 32], T0 + DAY, None).is_ok());
    assert_eq!(home::verify_tunnel_proof(&chain, &proof, &[3; 32], &[4; 32], T0 + DAY, Some(T0 + DAY)).err(), Some(Code::Expired));
    let to_cloud = home::move_members(chain.account(), &chain.head().unwrap(), MoveTo::Cloud, T0 + DAY, T0 + DAY + 60_000, &mut Counter(23)).unwrap();
    let statement = device.sign(ObjectType::HomeMove, &to_cloud, Role::Passcode, &mut Counter(24)).unwrap();
    let verified = home::verify_home_move(&chain, &statement, T0 + DAY, &[], None).unwrap();
    assert_eq!(verified.to, MoveTo::Cloud);
    assert_eq!(home::verify_home_move(&chain, &statement, T0 + DAY, &[verified.id], None).err(), Some(Code::AlreadyUsed));
    assert!(home::verify_home_move(&chain, &statement, T0 + DAY, &[verified.id], Some(&verified.id)).is_ok());
    assert_eq!(home::move_members(chain.account(), &[0; 32], MoveTo::Cloud, T0, T0 + 1_800_001, &mut Counter(25)).err(), Some(Code::InvalidObject));
}

fn routine(device: &DevDevice, chain: &Chain) -> Vec<u8> {
    let scopes = Value::Array(vec![ScopeEpoch { scope: "core".into(), epoch: 1 }.to_value().unwrap()]);
    let members = Map::new()
        .with("kind", Value::text("routine"))
        .and_then(|map| map.with("account", Value::bytes(chain.account())))
        .and_then(|map| map.with("bundle", Value::bytes(&chain.head()?)))
        .and_then(|map| map.with("scopes", scopes))
        .and_then(|map| map.with("nbf", int(T0)))
        .and_then(|map| map.with("exp", int(T0 + 30 * DAY)))
        .and_then(|map| map.with("nonce", Value::bytes(&[5; 16])))
        .and_then(|map| map.with("reads", Value::Int(10)))
        .and_then(|map| map.with("routine", Value::text("AAECAwQFBgcICQoLDA0ODw")))
        .and_then(|map| map.with("schedule", Value::Map(Map::new().with("every", Value::text("day"))?)))
        .and_then(|map| map.with("releases", Value::Int(5)))
        .unwrap();
    device.sign(ObjectType::Intent, &members, Role::Passcode, &mut Counter(30)).unwrap()
}

#[test]
fn a_homes_release_goes_from_the_ark_to_the_runtime_under_a_receipt_only_the_home_signs() {
    let (device, _, chain) = taken_in(40);
    let runtime = Activation::generate(&mut Counter(41)).unwrap();
    let intent = routine(&device, &chain);
    let intent_id = object::decode(ObjectType::Intent, &intent).unwrap().id().unwrap();
    // The keeper: the epochs to release, the receipt its background key signs, then the release naming it.
    let scopes = device.root().home_release_scopes(&chain, &intent).unwrap();
    assert_eq!(scopes, vec![ScopeEpoch { scope: "core".into(), epoch: 1 }]);
    let fields = HomeReceiptFields {
        bundle: &chain.head().unwrap(),
        seq: 1,
        prev: None,
        intent: &intent_id,
        aud: runtime.id(),
        scopes: &scopes,
        due: T0 + DAY,
        at: T0 + DAY,
    };
    let receipt = device.sign(ObjectType::HomeReceipt, &home::receipt_members(chain.account(), &fields).unwrap(), Role::Background, &mut Counter(42)).unwrap();
    let receipt_id = object::decode(ObjectType::HomeReceipt, &receipt).unwrap().id().unwrap();
    let release = device.root().seal_home_release(&chain, runtime.key_object(), &receipt_id, &scopes, &mut Counter(43)).unwrap();
    // The runtime opens it, against the home device's key; a receipt the phone, or the home's presence key, signed opens nothing.
    let keys = home::open_home_release(&chain, &receipt, &intent, &runtime, &release).unwrap();
    assert_eq!(keys.iter().map(|key| key.scope.clone()).collect::<Vec<_>>(), scopes);
    let by_presence =
        device.sign(ObjectType::HomeReceipt, &home::receipt_members(chain.account(), &fields).unwrap(), Role::Passcode, &mut Counter(44)).unwrap();
    assert_eq!(home::open_home_release(&chain, &by_presence, &intent, &runtime, &release).err(), Some(Code::WrongKeyRole));
    let first = home::verify_home_receipts(&chain, &receipt, None).unwrap();
    assert_eq!(first.seq, 1);
    let second = HomeReceiptFields { seq: 2, prev: Some(&first.id), ..fields };
    let second = device.sign(ObjectType::HomeReceipt, &home::receipt_members(chain.account(), &second).unwrap(), Role::Background, &mut Counter(45)).unwrap();
    assert!(home::verify_home_receipts(&chain, &second, Some(VerifiedReceipt { id: first.id, seq: 1 })).is_ok());
    assert_eq!(home::verify_home_receipts(&chain, &second, None).err(), Some(Code::ChainBroken));
    // No receipt names no epoch, and none names a prev on its first.
    assert_eq!(home::receipt_members(chain.account(), &HomeReceiptFields { scopes: &[], ..fields }).err(), Some(Code::InvalidObject));
    assert_eq!(home::receipt_members(chain.account(), &HomeReceiptFields { prev: Some(&first.id), ..fields }).err(), Some(Code::InvalidObject));
    // The keyring takes the release's keys for the runtime, as it takes a Worker's.
    let body = Intent::from_decoded(&object::decode(ObjectType::Intent, &intent).unwrap()).unwrap();
    let mut keyring = Keyring::default();
    keyring.add(keys, &Source::of(&intent_id, &body, None, Some(receipt_id)).unwrap()).unwrap();
    assert_eq!(keyring.scopes(), scopes);
}

#[test]
fn a_one_turn_intent_opens_its_keys_once() {
    let (device, _, chain) = taken_in(50);
    let runtime = Activation::generate(&mut Counter(51)).unwrap();
    let scopes = Value::Array(vec![ScopeEpoch { scope: "core".into(), epoch: 1 }.to_value().unwrap()]);
    let members = Map::new()
        .with("kind", Value::text("session"))
        .and_then(|map| map.with("account", Value::bytes(chain.account())))
        .and_then(|map| map.with("bundle", Value::bytes(&chain.head()?)))
        .and_then(|map| map.with("scopes", scopes))
        .and_then(|map| map.with("nbf", int(T0)))
        .and_then(|map| map.with("exp", int(T0 + 12 * HOUR)))
        .and_then(|map| map.with("nonce", Value::bytes(&[6; 16])))
        .and_then(|map| map.with("reads", Value::Int(10)))
        .and_then(|map| map.with("aud", Value::bytes(runtime.id())))
        .and_then(|map| map.with("ext", Value::Map(Map::new().with(home::ONE_TURN_EXTENSION, Value::Bool(true))?)))
        .unwrap();
    let intent = device.sign(ObjectType::Intent, &members, Role::Background, &mut Counter(52)).unwrap();
    let verified = verify::verify_intent(&chain, &intent, T0 + 11 * HOUR, IntentRole::Activation(runtime.id()), None, &[], Taken::Unproved).unwrap();
    assert!(verified.body.one_turn);
    let used = [verified.id];
    let again = verify::verify_intent_once(&chain, &intent, T0 + HOUR, IntentRole::Activation(runtime.id()), None, &[], Taken::Unproved, &used);
    assert_eq!(again.err(), Some(Code::AlreadyUsed));
    let sealed = device.root().seal_intent_keys(runtime.key_object(), &intent, &mut Counter(53)).unwrap();
    assert!(verify::open_intent_keys_once(&chain, &intent, T0 + HOUR, &runtime, &sealed, &[]).is_ok());
    assert_eq!(verify::open_intent_keys_once(&chain, &intent, T0 + HOUR, &runtime, &sealed, &used).err(), Some(Code::AlreadyUsed));
}

#[test]
fn a_one_turn_intent_names_the_one_mailbox_item_it_came_with_and_its_keys_open_as_before() {
    let (device, _, chain) = taken_in(54);
    let runtime = Activation::generate(&mut Counter(55)).unwrap();
    let ctx = home::mailbox_context(chain.account(), "m-1").unwrap();
    let item = crate::keyring::seal_to_current(&chain, "conversation", &ctx, b"{}", T0, &mut Counter(56));
    let item = item.unwrap();
    let binding = home::item_binding(&item, "m-1").unwrap();
    assert_eq!(binding.get("hash").and_then(Value::as_bytes), Some(&crate::hash::sha256(&item)[..]));
    assert_eq!(home::item_binding(&item, "").err(), Some(Code::InvalidObject));
    let scopes = Value::Array(vec![ScopeEpoch { scope: "core".into(), epoch: 1 }.to_value().unwrap()]);
    let ext = Map::new().with(home::ONE_TURN_EXTENSION, Value::Bool(true)).and_then(|ext| ext.with(home::ITEM_EXTENSION, Value::Map(binding))).unwrap();
    let members = Map::new()
        .with("kind", Value::text("session"))
        .and_then(|map| map.with("account", Value::bytes(chain.account())))
        .and_then(|map| map.with("bundle", Value::bytes(&chain.head()?)))
        .and_then(|map| map.with("scopes", scopes))
        .and_then(|map| map.with("nbf", int(T0)))
        .and_then(|map| map.with("exp", int(T0 + 12 * HOUR)))
        .and_then(|map| map.with("nonce", Value::bytes(&[7; 16])))
        .and_then(|map| map.with("reads", Value::Int(10)))
        .and_then(|map| map.with("aud", Value::bytes(runtime.id())))
        .and_then(|map| map.with("ext", Value::Map(ext)))
        .unwrap();
    let intent = device.sign(ObjectType::Intent, &members, Role::Background, &mut Counter(57)).unwrap();
    let checked = home::verify_mailbox_item(&chain, &intent, &item, "m-1", T0 + 12 * HOUR + DAY).unwrap();
    assert_eq!(checked.exp, T0 + 12 * HOUR);
    let mut other = item.clone();
    other[item.len() - 1] ^= 1;
    assert_eq!(home::verify_mailbox_item(&chain, &intent, &other, "m-1", T0).err(), Some(Code::WrongItem));
    assert_eq!(home::verify_mailbox_item(&chain, &intent, &item, "m-2", T0).err(), Some(Code::WrongItem));
    assert_eq!(home::verify_mailbox_item(&chain, &intent, &item, "m-1", T0 + 12 * HOUR + home::MAILBOX_HOLD).err(), Some(Code::Expired));
    // The binding changes nothing of the keys' opening (rule 277): the runtime checks the item first.
    let sealed = device.root().seal_intent_keys(runtime.key_object(), &intent, &mut Counter(58)).unwrap();
    assert!(verify::open_intent_keys_once(&chain, &intent, T0 + HOUR, &runtime, &sealed, &[]).is_ok());
}

#[test]
fn a_package_is_written_with_no_key_and_opens_only_whole_under_its_manifest() {
    let (device, _, chain) = taken_in(60);
    let package_id = [9u8; PACKAGE_ID_LEN];
    let mut parts = Vec::new();
    for (index, data) in [b"tables".as_slice(), b"kv and blobs".as_slice()].iter().enumerate() {
        let (mut sealer, header) = package::begin_part(&chain, &package_id, u64::try_from(index).unwrap(), T0 + DAY, &mut Counter(61)).unwrap();
        let mut part = header;
        part.extend_from_slice(&sealer.finish(data).unwrap());
        parts.push(part);
    }
    let slices: Vec<&[u8]> = parts.iter().map(Vec::as_slice).collect();
    let sums: Vec<PartSum> = slices.iter().map(|part| PartSum::of(part)).collect();
    let fields =
        ManifestFields { bundle: &chain.head().unwrap(), package: &package_id, move_id: None, seq: 1, storage: 3, parts: &sums, at: T0 + DAY, files: None };
    let manifest = device.sign(ObjectType::HomeManifest, &package::manifest_members(chain.account(), &fields).unwrap(), Role::Background, &mut Counter(62));
    let manifest = manifest.unwrap();
    // The importer opens it with core's secret, here through a keyring holding it from a session's intent keys.
    let intent = routine(&device, &chain);
    let runtime = Activation::generate(&mut Counter(63)).unwrap();
    let sealed = device.root().seal_intent_keys(runtime.key_object(), &intent, &mut Counter(64)).unwrap();
    let keys = crate::envelope::open_with(
        runtime.recipient(),
        KEM_X25519.into(),
        &verify::context("intent-keys", "intent", &object::decode(ObjectType::Intent, &intent).unwrap().id().unwrap()).unwrap(),
        crate::envelope::Authentication::Optional,
        &sealed,
    )
    .unwrap();
    let keys = object::decode_scope_keys(&keys.plaintext).unwrap();
    let intent_id = object::decode(ObjectType::Intent, &intent).unwrap().id().unwrap();
    let body = Intent::from_decoded(&object::decode(ObjectType::Intent, &intent).unwrap()).unwrap();
    let mut keyring = Keyring::default();
    keyring.add(keys, &Source::of(&intent_id, &body, None, None).unwrap()).unwrap();
    let expected = Expected { purpose: package::BACKUP, move_id: None, signer: ManifestSigner::Home };
    let open = |manifest: &[u8], expected: &Expected<'_>, parts: &[&[u8]]| opened_whole(&keyring, &chain, manifest, expected, parts);
    assert_eq!(open(&manifest, &expected, &slices).unwrap(), b"tableskv and blobs");
    assert_eq!(open(&manifest, &expected, &[slices[1], slices[0]]).err(), Some(Code::WrongPackage));
    assert_eq!(open(&manifest, &expected, &slices[..1]).err(), Some(Code::Truncated));
    let as_move = Expected { purpose: package::MOVE, move_id: Some(&[1; 32]), signer: ManifestSigner::Home };
    assert_eq!(open(&manifest, &as_move, &slices).err(), Some(Code::WrongPackage));
    // A move to a computer: the cloud's activation signs the manifest, and the importer names the activation it proved.
    let cloud = Activation::generate(&mut Counter(65)).unwrap();
    let moving = ManifestFields { move_id: Some(&[2; 32]), ..fields };
    let signed = package::sign_manifest(&cloud, chain.account(), &moving, &mut Counter(66)).unwrap();
    let by_cloud = Expected { purpose: package::MOVE, move_id: Some(&[2; 32]), signer: ManifestSigner::Activation(cloud.key_object()) };
    assert!(open(&signed, &by_cloud, &slices).is_ok());
    let by_runtime = Expected { signer: ManifestSigner::Activation(runtime.key_object()), ..by_cloud };
    assert_eq!(open(&signed, &by_runtime, &slices).err(), Some(Code::UnknownKey));
    assert_eq!(package::sign_manifest(&cloud, chain.account(), &fields, &mut Counter(67)).err(), Some(Code::InvalidObject), "no activation signs a backup");
    // Brought back to the cloud, the importer verified no statement: the home's backup, or its move of any statement, and never an activation's.
    let back = Expected { purpose: package::BACK, move_id: None, signer: ManifestSigner::Home };
    assert!(open(&manifest, &back, &slices).is_ok());
    let leaving = ManifestFields { move_id: Some(&[3; 32]), ..fields };
    let leaving = device.sign(ObjectType::HomeManifest, &package::manifest_members(chain.account(), &leaving).unwrap(), Role::Background, &mut Counter(68));
    assert!(open(&leaving.unwrap(), &back, &slices).is_ok());
    let by_cloud_back = Expected { signer: ManifestSigner::Activation(cloud.key_object()), ..back };
    assert_eq!(open(&signed, &by_cloud_back, &slices).err(), Some(Code::WrongPackage));
}

#[test]
fn a_package_s_files_are_bound_by_its_manifest_and_checked_one_by_one() {
    let (device, _, chain) = taken_in(140);
    let package_id = [5u8; PACKAGE_ID_LEN];
    let (mut sealer, header) = package::begin_part(&chain, &package_id, 0, T0 + DAY, &mut Counter(141)).unwrap();
    let mut part = header;
    part.extend_from_slice(&sealer.finish(b"tables with three blobs").unwrap());
    let parts = [PartSum::of(&part)];
    let files: [&[u8]; 3] = [b"a sealed photo", b"a sealed voice note", b"a sealed scan"];
    let entries: Vec<package::FileEntry> =
        files.iter().map(|file| package::FileEntry { hash: crate::hash::sha256(file), size: u64::try_from(file.len()).unwrap() }).collect();
    let (list, sum) = package::file_list(&[entries[2], entries[0], entries[1], entries[0]]).unwrap();
    assert_eq!(sum.count, 3, "the same file twice is listed once");
    assert_eq!(package::read_file_list(&list).unwrap().len(), 3);
    let fields = ManifestFields {
        bundle: &chain.head().unwrap(),
        package: &package_id,
        move_id: None,
        seq: 2,
        storage: 3,
        parts: &parts,
        at: T0 + DAY,
        files: Some(sum),
    };
    let manifest =
        device.sign(ObjectType::HomeManifest, &package::manifest_members(chain.account(), &fields).unwrap(), Role::Background, &mut Counter(142)).unwrap();
    let expected = Expected { purpose: package::BACKUP, move_id: None, signer: ManifestSigner::Home };
    // The parts open as the other tests show; here only the file list is in question, checked before any part as rule 288 reads one.
    let open = |files: Option<&[u8]>| {
        let mut opening = package::PackageOpening::begin(&chain, &manifest, &expected)?;
        opening.check_files(files)?;
        Ok::<_, Code>(opening.files().map(<[package::FileEntry]>::to_vec))
    };
    let listed = open(Some(&list)).unwrap().unwrap();
    for (file, entry) in files.iter().zip(&entries) {
        let found = listed.iter().find(|listed| listed.hash == entry.hash).unwrap();
        assert!(package::check_file(found, file).is_ok());
        assert_eq!(package::check_file(found, &file[1..]).err(), Some(Code::WrongPackage));
    }
    assert_eq!(open(None).err(), Some(Code::Truncated));
    let mut changed = list.clone();
    let end = changed.len() - 1;
    changed[end] ^= 1;
    assert_eq!(open(Some(&changed)).err(), Some(Code::WrongPackage));
    assert_eq!(package::file_list(&[package::FileEntry { size: 9, ..entries[0] }, entries[0]]).err(), Some(Code::InvalidObject), "one hash, two sizes");
    assert_eq!(package::file_list(&[]).err(), Some(Code::InvalidObject));
}

#[test]
fn a_manifest_is_checked_with_no_key_and_no_part() {
    let (device, _, chain) = taken_in(68);
    let package_id = [7u8; PACKAGE_ID_LEN];
    let parts = [PartSum::of(b"part one"), PartSum::of(b"part two")];
    let fields =
        ManifestFields { bundle: &chain.head().unwrap(), package: &package_id, move_id: None, seq: 4, storage: 3, parts: &parts, at: T0 + DAY, files: None };
    let members = package::manifest_members(chain.account(), &fields).unwrap();
    let manifest = device.sign(ObjectType::HomeManifest, &members, Role::Background, &mut Counter(69)).unwrap();
    let checked = package::check_home_manifest(&chain, &manifest, ManifestSigner::Home, None, None).unwrap();
    assert_eq!(checked, package::CheckedManifest { package: package_id, purpose: package::BACKUP, move_id: None, seq: 4, storage: 3, parts: 2 });
    assert!(package::check_home_manifest(&chain, &manifest, ManifestSigner::Home, Some(package::BACKUP), None).is_ok());
    let as_move = package::check_home_manifest(&chain, &manifest, ManifestSigner::Home, Some(package::MOVE), Some(&[1; 32]));
    assert_eq!(as_move.err(), Some(Code::WrongPackage));
    // A presence key's signature is no home's, and a changed byte breaks it.
    let by_presence = device.sign(ObjectType::HomeManifest, &members, Role::Passcode, &mut Counter(70)).unwrap();
    assert_eq!(package::check_home_manifest(&chain, &by_presence, ManifestSigner::Home, None, None).err(), Some(Code::WrongKeyRole));
    let mut tampered = manifest.clone();
    let last = tampered.len() - 1;
    tampered[last] ^= 1;
    assert_eq!(package::check_home_manifest(&chain, &tampered, ManifestSigner::Home, None, None).err(), Some(Code::BadSignature));
    // The cloud's activation signs only a move's, which a keyless check takes by that activation alone.
    let cloud = Activation::generate(&mut Counter(71)).unwrap();
    let moving = ManifestFields { move_id: Some(&[2; 32]), ..fields };
    let signed = package::sign_manifest(&cloud, chain.account(), &moving, &mut Counter(72)).unwrap();
    let checked = package::check_home_manifest(&chain, &signed, ManifestSigner::Activation(cloud.key_object()), None, None).unwrap();
    assert_eq!((checked.purpose, checked.move_id), (package::MOVE, Some([2; 32])));
    assert_eq!(package::check_home_manifest(&chain, &signed, ManifestSigner::Home, None, None).err(), Some(Code::UnknownKey));
    // A manifest is made of each part's sum: an empty part, or a sum past the profile's integers, is no part.
    let empty = [PartSum { size: 0, hash: crate::hash::sha256(b"") }];
    assert_eq!(package::manifest_members(chain.account(), &ManifestFields { parts: &empty, ..fields }).err(), Some(Code::InvalidObject));
    let huge = [PartSum { size: u64::MAX, hash: [1; 32] }];
    assert_eq!(package::manifest_members(chain.account(), &ManifestFields { parts: &huge, ..fields }).err(), Some(Code::InvalidObject));
}

/// The part every header below is held to.
const NAME: PartName<'static> = PartName { account: &[1; 32], package: &[2; PACKAGE_ID_LEN], part: 7 };

/// [`NAME`]'s header, as a store reads it: any 48 bytes pass for its wrap, which no store can open.
fn part_header() -> Map {
    let ctx = package::part_context(&[1; 32], &[2; PACKAGE_ID_LEN], 7).unwrap();
    let members = [
        ("v", Value::Int(1)),
        ("type", Value::text("backup")),
        ("backup", Value::bytes(&[3; 16])),
        ("kem", Value::Int(32)),
        ("kid", Value::bytes(&[4; 32])),
        ("enc", Value::bytes(&[5; 32])),
        ("wrap", Value::bytes(&[6; 48])),
        ("ctx", Value::Map(ctx)),
    ];
    members.into_iter().fold(Map::new(), |map, (key, value)| map.with(key, value).unwrap())
}

/// [`part_header`] with `changes` in place of its members or beside them, encoded.
fn header_with(changes: &[(&str, Value)]) -> Vec<u8> {
    let names: Vec<&str> = changes.iter().map(|(name, _)| *name).collect();
    let map = changes.iter().fold(part_header().without(&names), |map, (name, value)| map.with(name, value.clone()).unwrap());
    cbor::encode(&Value::Map(map)).unwrap()
}

/// A whole part's bytes read as a store reads them: by its first 4096 and its length.
fn read_part(bytes: &[u8]) -> Result<PartHeader, Code> {
    package::read_part_header(&bytes[..bytes.len().min(HEADER_LIMIT)], bytes.len(), &NAME)
}

fn one(key: &str, value: Value) -> Value {
    Value::Map(Map::new().with(key, value).unwrap())
}

#[test]
fn a_store_reads_a_sealed_parts_header_with_no_key_and_takes_it_only_as_the_part_it_is_named() {
    let (_, _, chain) = taken_in(80);
    let id = [9; PACKAGE_ID_LEN];
    let (mut sealer, header) = package::begin_part(&chain, &id, 3, T0 + DAY, &mut Counter(81)).unwrap();
    let mut part = header.clone();
    part.extend(sealer.finish(&vec![0; 10_000]).unwrap());
    let read = |name: &PartName<'_>| package::read_part_header(&part[..HEADER_LIMIT], part.len(), name);
    let own = PartName { account: chain.account(), package: &id, part: 3 };
    let core = chain.last().scopes.iter().find(|entry| entry.scope == "core").unwrap();
    let kid = crate::hash::key_id(crate::hash::KeyAlg::Kem(KEM_X25519), &core.pk).unwrap();
    assert_eq!(read(&own), Ok(PartHeader { kid, header_len: header.len() }));
    for other in [
        PartName { account: &[8; 32], ..own },
        PartName { account: &[], ..own },
        PartName { account: &chain.account()[..31], ..own },
        PartName { package: &[8; PACKAGE_ID_LEN], ..own },
        PartName { part: 4, ..own },
    ] {
        assert_eq!(read(&other), Err(Code::WrongContext), "{other:?}");
    }
    // Only the part's exact first bytes give a verdict: anything else is the caller's mistake.
    for (prefix, length) in [(&part[..4095], part.len()), (&part[..4097], part.len()), (&header[..], header.len() + 1), (&header[..], header.len() - 1)] {
        assert_eq!(package::read_part_header(prefix, length, &own), Err(Code::Internal), "{} of {length}", prefix.len());
    }
}

#[test]
fn a_stored_parts_header_is_refused_with_the_first_code_that_applies() {
    let ctx = |change: (&str, Value)| {
        let ctx = package::part_context(&[1; 32], &[2; PACKAGE_ID_LEN], 7).unwrap().without(&[change.0]);
        header_with(&[("ctx", Value::Map(ctx.with(change.0, change.1).unwrap()))])
    };
    let (malformed, invalid, wrong) = (Some(Code::Malformed), Some(Code::InvalidObject), Some(Code::WrongContext));
    let version = ("v", Value::Int(2));
    let kind = ("type", Value::text("envelope"));
    let kem = ("kem", Value::Int(33));
    let extra = ("extra", Value::Int(1));
    let critical = ("ext", one("!later", Value::Bool(true)));
    let elsewhere = ("ctx", Value::Map(package::part_context(&[1; 32], &[2; PACKAGE_ID_LEN], 8).unwrap()));
    // Each code before the ones after it, all of their faults present at once.
    let faults = [version, kind, kem, extra, critical, elsewhere];
    let codes = [Code::UnsupportedVersion, Code::WrongType, Code::UnknownKem, Code::InvalidObject, Code::UnknownCriticalExtension, Code::WrongContext];
    for (from, code) in codes.into_iter().enumerate() {
        assert_eq!(read_part(&header_with(&faults[from..])).err(), Some(code), "from fault {from}");
    }
    for (bytes, code) in [
        (header_with(&[]), None),
        (header_with(&[("kem", Value::Int(0))]), invalid),
        (header_with(&[("kem", Value::Int(65_536))]), invalid),
        (header_with(&[("kem", Value::text("32"))]), invalid),
        (header_with(&[("backup", Value::bytes(&[3; 15]))]), invalid),
        (header_with(&[("kid", Value::bytes(&[4; 33]))]), invalid),
        (header_with(&[("enc", Value::bytes(&[5; 31]))]), invalid),
        (header_with(&[("wrap", Value::bytes(&[6; 47]))]), invalid),
        (header_with(&[("ctx", Value::text("core"))]), invalid),
        (header_with(&[("ext", Value::Array(vec![]))]), invalid),
        (cbor::encode(&Value::Map(part_header().without(&["ctx"]))).unwrap(), invalid),
        (cbor::encode(&Value::Map(part_header().without(&["kem"]))).unwrap(), invalid),
        // A context of the part's form that names another, then one that is no part's.
        (ctx(("part", Value::Int(8))), wrong),
        (ctx(("account", Value::bytes(&[8; 32]))), wrong),
        (ctx(("scope", Value::text("files"))), invalid),
        (ctx(("part", Value::text("7"))), invalid),
        (ctx(("more", Value::Int(0))), invalid),
        (header_with(&[("ctx", Value::Map(Map::new()))]), invalid),
        // An extension's form, before its mark.
        (header_with(&[("ext", Value::Map(Map::new()))]), invalid),
        (header_with(&[("ext", one("Not A Name", Value::Int(1)))]), invalid),
        (header_with(&[("ext", Value::Map(Map::new().with("!later", Value::Int(1)).unwrap().with("Not A Name", Value::Int(1)).unwrap()))]), invalid),
        (header_with(&[("ext", one("later", Value::Int(1)))]), None),
        (vec![], malformed),
        (vec![0x83, 1, 2, 3], malformed),
        // Not a map, before it is not canonical: a head longer than it needs to be.
        (vec![0x98, 0x01, 0x01], malformed),
        (vec![0xb8, 0x00], Some(Code::NonCanonical)),
        // A key repeated, and keys out of order.
        (vec![0xa2, 0x61, b'v', 1, 0x61, b'v', 1], Some(Code::NonCanonical)),
        (vec![0xa2, 0x61, b'v', 1, 0x61, b'a', 1], Some(Code::NonCanonical)),
        (vec![0xa1, 0x01, 0x01], malformed),
        (vec![0xa1, 0x61, 0xff, 0x01], malformed),
    ] {
        assert_eq!(read_part(&bytes).err(), code, "{bytes:02x?}");
    }
}

#[test]
fn a_hostile_part_is_refused_before_anything_it_announces_is_read() {
    let after = |start: &[u8], len: usize| [start, &vec![0; len]].concat();
    // Arrays and tags nested past the profile's depth, and past any stack a reader that recursed would have.
    let nested = |head: u8, deep: usize| [vec![head; deep], vec![0x01]].concat();
    for (bytes, short, long) in [
        // Counts and lengths up to 2^64 - 1, in every head that takes one.
        (vec![0x9b, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff], Code::Malformed, Code::TooLarge),
        // (a map's first key is a number in the longer part, which is malformed before the map's end is looked for)
        (vec![0xbb, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff], Code::Malformed, Code::Malformed),
        (vec![0xbb, 0x80, 0, 0, 0, 0, 0, 0, 0], Code::Malformed, Code::Malformed),
        (vec![0x5b, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff], Code::Malformed, Code::TooLarge),
        (vec![0x7b, 0x7f, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff], Code::Malformed, Code::TooLarge),
        (vec![0x82, 0x9b, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff], Code::Malformed, Code::TooLarge),
        // A malformed item, then a length past the bytes there: the first problem in byte order is the answer.
        (vec![0x82, 0xc1, 0x01, 0x5a, 0xff, 0xff, 0xff, 0xff], Code::Malformed, Code::Malformed),
        // Indefinite lengths, a reserved head and a lone break.
        (vec![0x9f, 0x01, 0xff], Code::Malformed, Code::Malformed),
        (vec![0xbf, 0xff], Code::Malformed, Code::Malformed),
        (vec![0x1c], Code::Malformed, Code::Malformed),
        (vec![0xff], Code::Malformed, Code::Malformed),
        (nested(0x81, 17), Code::Malformed, Code::Malformed),
        (nested(0x81, 4000), Code::Malformed, Code::Malformed),
        (nested(0xc1, 4000), Code::Malformed, Code::Malformed),
        (nested(0x81, 5000), Code::Malformed, Code::Malformed),
    ] {
        assert_eq!(read_part(&bytes).err(), Some(short), "{:02x?}", &bytes[..bytes.len().min(12)]);
        assert_eq!(read_part(&after(&bytes, 6000)).err(), Some(long), "{:02x?} in a longer part", &bytes[..bytes.len().min(12)]);
    }
    // The header's last byte is the 4096th at most.
    let padded = |len: usize| header_with(&[("ext", one("pad", Value::bytes(&vec![0; len])))]);
    let room = HEADER_LIMIT - (padded(1000).len() - 1000);
    assert_eq!(read_part(&after(&padded(room), 100)).map(|read| read.header_len), Ok(HEADER_LIMIT));
    assert_eq!(read_part(&padded(room)).map(|read| read.header_len), Ok(HEADER_LIMIT));
    assert_eq!(read_part(&after(&padded(room + 1), 100)).err(), Some(Code::TooLarge));
    assert_eq!(read_part(&padded(room + 1)).err(), Some(Code::TooLarge));
}

#[test]
fn no_cut_or_change_of_a_parts_header_ends_the_core_or_passes_for_another_part() {
    let whole = header_with(&[("ext", one("later", Value::Array(vec![one("a", Value::Int(-1)), Value::text("é"), Value::Bool(true)])))]);
    for cut in 0..whole.len() {
        assert_eq!(read_part(&whole[..cut]).err(), Some(Code::Malformed), "cut at {cut}");
    }
    let mut random = Counter(82);
    let mut accepted = 0;
    for _ in 0..20_000 {
        let mut draw = [0u8; 16];
        random.fill(&mut draw).unwrap();
        let mut bytes = whole.clone();
        for change in draw[1..].as_chunks::<5>().0.iter().take(1 + usize::from(draw[0] % 3)) {
            let at = usize::from(u16::from_le_bytes([change[0], change[1]])) % bytes.len();
            match change[2] % 4 {
                0 => bytes[at] = change[3],
                1 => bytes[at] ^= 1 << (change[3] % 8),
                2 => bytes.insert(at, change[3]),
                _ => drop(bytes.remove(at)),
            }
        }
        bytes.resize(bytes.len() + usize::from(draw[0] >> 7) * 5000, draw[15]);
        // A store answers as the reader that opens the part does, but for a part of another name.
        let opened = OwnHeader::read(&bytes, More::No).map(|header| header.map(|header| header.len()));
        let stored = read_part(&bytes);
        if stored.as_ref().err() == Some(&Code::WrongContext) {
            assert!(opened.is_ok());
        } else {
            assert_eq!(stored.map(|read| Some(read.header_len)), opened);
        }
        if let Ok(read) = stored {
            accepted += 1;
            let header = cbor::decode(&bytes[..read.header_len], HEADER_LIMIT).unwrap();
            let ctx = package::part_context(&[1; 32], &[2; PACKAGE_ID_LEN], 7).unwrap();
            assert_eq!(header.as_map().and_then(|map| map.get("ctx")), Some(&Value::Map(ctx)));
        }
    }
    assert!((100..19_900).contains(&accepted), "the changes reach both answers: {accepted} accepted");
}

#[test]
fn a_parts_sealer_refuses_data_past_its_limit_and_keeps_its_place() {
    let ctx = package::part_context(&[1; 32], &[2; PACKAGE_ID_LEN], 0).unwrap();
    let recipient = crate::kem::Recipient::derive(KEM_X25519.into(), &[3; 32]).unwrap();
    let (mut sealer, _) = BackupSealer::begin_with_context(KEM_X25519.into(), recipient.public(), &ctx, Some(10), &mut Counter(70)).unwrap();
    assert!(sealer.seal(b"123456").is_ok());
    assert_eq!(sealer.seal(b"12345").err(), Some(Code::TooLarge));
    assert_eq!(sealer.sealed(), 1, "the refused segment took no index");
    assert!(sealer.finish(b"1234").is_ok());
    let other = package::part_context(&[1; 32], &[2; PACKAGE_ID_LEN], 0).unwrap().with("kind", Value::text("kv")).unwrap();
    assert_eq!(BackupSealer::begin_with_context(KEM_X25519.into(), recipient.public(), &other, None, &mut Counter(71)).err(), Some(Code::InvalidObject));
}

/// A package opened part by part with a keyring's `core` secrets, each part given whole (crypto objects spec, rule 288): its data.
fn opened_whole(keyring: &Keyring, chain: &Chain, manifest: &[u8], expected: &Expected<'_>, parts: &[&[u8]]) -> Result<Vec<u8>, Code> {
    opened_in_pieces(keyring, chain, manifest, expected, &parts.iter().enumerate().map(|(index, part)| (index, *part)).collect::<Vec<_>>())
}

/// A package opened with each `(part, bytes)` given in turn, then finished: its data, or the first refusal.
fn opened_in_pieces(keyring: &Keyring, chain: &Chain, manifest: &[u8], expected: &Expected<'_>, pieces: &[(usize, &[u8])]) -> Result<Vec<u8>, Code> {
    let mut opening = package::PackageOpening::begin(chain, manifest, expected)?;
    opening.check_files(None)?;
    let mut data = Vec::new();
    for (index, bytes) in pieces {
        let index = u64::try_from(*index).map_err(|_| Code::Internal)?;
        data.extend_from_slice(&keyring.open_package_part(chain, &mut opening, index, bytes, T0 + DAY)?.data);
    }
    opening.finish()?;
    Ok(data)
}

/// A taken-in chain, a keyring holding `core` from a routine's intent keys, and a package of `data`'s parts, each part's data sealed in
/// segments of at most `segment` bytes, with the manifest the home device signs. `account` names another account in the manifest. The
/// seeds, five of them from `seed` on, draw the device's and the parts' randomness.
fn package_of(seed: u64, data: &[&[u8]], segment: usize, account: Option<[u8; 32]>) -> (Chain, Keyring, Vec<Vec<u8>>, Vec<u8>) {
    let seeds: Vec<u64> = (seed..seed.saturating_add(5)).collect();
    let (device, _, chain) = taken_in(seeds[0]);
    let package_id = [3u8; PACKAGE_ID_LEN];
    let mut parts = Vec::new();
    for (index, data) in data.iter().enumerate() {
        let (mut sealer, header) = package::begin_part(&chain, &package_id, u64::try_from(index).unwrap(), T0 + DAY, &mut Counter(seeds[1])).unwrap();
        let mut part = header;
        let mut rest = *data;
        while rest.len() > segment {
            let (now, later) = rest.split_at(segment);
            part.extend_from_slice(&sealer.seal(now).unwrap());
            rest = later;
        }
        part.extend_from_slice(&sealer.finish(rest).unwrap());
        parts.push(part);
    }
    let slices: Vec<&[u8]> = parts.iter().map(Vec::as_slice).collect();
    let sums: Vec<PartSum> = slices.iter().map(|part| PartSum::of(part)).collect();
    let fields =
        ManifestFields { bundle: &chain.head().unwrap(), package: &package_id, move_id: None, seq: 1, storage: 3, parts: &sums, at: T0 + DAY, files: None };
    let mut members = package::manifest_members(chain.account(), &fields).unwrap();
    if let Some(account) = account {
        members = members.without(&["account"]).with("account", Value::bytes(&account)).unwrap();
    }
    let manifest = device.sign(ObjectType::HomeManifest, &members, Role::Background, &mut Counter(seeds[2])).unwrap();
    let intent = routine(&device, &chain);
    let runtime = Activation::generate(&mut Counter(seeds[3])).unwrap();
    let sealed = device.root().seal_intent_keys(runtime.key_object(), &intent, &mut Counter(seeds[4])).unwrap();
    let id = object::decode(ObjectType::Intent, &intent).unwrap().id().unwrap();
    let keys = crate::envelope::open_with(
        runtime.recipient(),
        KEM_X25519.into(),
        &verify::context("intent-keys", "intent", &id).unwrap(),
        crate::envelope::Authentication::Optional,
        &sealed,
    )
    .unwrap();
    let body = Intent::from_decoded(&object::decode(ObjectType::Intent, &intent).unwrap()).unwrap();
    let mut keyring = Keyring::default();
    keyring.add(object::decode_scope_keys(&keys.plaintext).unwrap(), &Source::of(&id, &body, None, None).unwrap()).unwrap();
    (chain, keyring, parts, manifest)
}

const BACKUP: Expected<'static> = Expected { purpose: package::BACKUP, move_id: None, signer: ManifestSigner::Home };

#[test]
fn a_package_opens_part_by_part_in_pieces_cut_anywhere_as_it_opens_whole() {
    let first: Vec<u8> = (0..3000_u32).map(|n| u8::try_from(n % 251).unwrap()).collect();
    let second: Vec<u8> = (0..700_u32).map(|n| u8::try_from(n % 7).unwrap()).collect();
    let (chain, keyring, parts, manifest) = package_of(300, &[&first, &second], 256, None);
    let whole: Vec<u8> = [first.as_slice(), second.as_slice()].concat();
    let slices: Vec<&[u8]> = parts.iter().map(Vec::as_slice).collect();
    assert_eq!(opened_whole(&keyring, &chain, &manifest, &BACKUP, &slices).unwrap(), whole);
    for cut in [1, 7, 100, 4096] {
        let pieces: Vec<(usize, &[u8])> = parts.iter().enumerate().flat_map(|(index, part)| part.chunks(cut).map(move |piece| (index, piece))).collect();
        assert_eq!(opened_in_pieces(&keyring, &chain, &manifest, &BACKUP, &pieces).unwrap(), whole, "pieces of {cut} bytes");
    }
    // Each piece gives the segments it completed, and the part's last says it checked.
    let mut opening = package::PackageOpening::begin(&chain, &manifest, &BACKUP).unwrap();
    let (head, tail) = parts[0].split_at(parts[0].len().div_euclid(2));
    let half = keyring.open_package_part(&chain, &mut opening, 0, head, T0 + DAY).unwrap();
    assert!(!half.done && half.data.len() < first.len());
    let rest = keyring.open_package_part(&chain, &mut opening, 0, tail, T0 + DAY).unwrap();
    assert!(rest.done);
    assert_eq!([half.data, rest.data].concat(), first);
    assert_eq!(opening.finish().err(), Some(Code::Truncated), "the second part wasn't given");
}

#[test]
fn a_part_out_of_its_place_repeated_or_past_the_manifest_is_refused_and_the_opening_ends() {
    let (chain, keyring, parts, manifest) = package_of(310, &[b"tables", b"kv", b"blobs"], 256, None);
    let [zero, one, two] = [parts[0].as_slice(), parts[1].as_slice(), parts[2].as_slice()];
    let open = |pieces: &[(usize, &[u8])]| opened_in_pieces(&keyring, &chain, &manifest, &BACKUP, pieces);
    assert_eq!(open(&[(0, zero), (1, one), (2, two)]).unwrap(), b"tableskvblobs");
    assert_eq!(open(&[(1, one)]).err(), Some(Code::OutOfOrder), "the second part first");
    assert_eq!(open(&[(0, zero), (2, two)]).err(), Some(Code::OutOfOrder), "a part skipped");
    assert_eq!(open(&[(0, zero), (0, zero)]).err(), Some(Code::OutOfOrder), "a part given again");
    assert_eq!(open(&[(0, zero), (1, one), (2, two), (3, two)]).err(), Some(Code::WrongPackage), "a part the manifest doesn't list");
    assert_eq!(open(&[(0, zero), (1, one)]).err(), Some(Code::Truncated), "a part never given");
    let (short, _) = one.split_at(one.len() - 1);
    assert_eq!(open(&[(0, zero), (1, short), (2, two)]).err(), Some(Code::WrongPackage), "a part cut short, then the next");
    assert_eq!(open(&[(0, zero), (1, short)]).err(), Some(Code::WrongPackage), "a part cut short, then the end");
    let long = [one, b"!"].concat();
    assert_eq!(open(&[(0, zero), (1, &long)]).err(), Some(Code::WrongPackage), "a part past its size");
    assert_eq!(open(&[(0, one)]).err(), Some(Code::WrongPackage), "another part's bytes in its place");
    // A refusal ends the opening: every later call gives the same code, and nothing more opens.
    let mut opening = package::PackageOpening::begin(&chain, &manifest, &BACKUP).unwrap();
    assert_eq!(keyring.open_package_part(&chain, &mut opening, 1, one, T0 + DAY).err(), Some(Code::OutOfOrder));
    assert_eq!(keyring.open_package_part(&chain, &mut opening, 0, zero, T0 + DAY).err(), Some(Code::OutOfOrder));
    assert_eq!(opening.finish().err(), Some(Code::OutOfOrder));
}

#[test]
fn a_tampered_part_is_refused_by_its_hash_whatever_its_segments_open_to() {
    let data: Vec<u8> = (0..2000_u32).map(|n| u8::try_from(n % 13).unwrap()).collect();
    let (chain, keyring, parts, manifest) = package_of(320, &[&data], 256, None);
    let part = &parts[0];
    for at in [0, 10, part.len().div_euclid(2), part.len().saturating_sub(1)] {
        let mut tampered = part.clone();
        tampered[at] ^= 1;
        for cut in [1, 300, tampered.len()] {
            let pieces: Vec<(usize, &[u8])> = tampered.chunks(cut).map(|piece| (0, piece)).collect();
            assert_eq!(opened_in_pieces(&keyring, &chain, &manifest, &BACKUP, &pieces).err(), Some(Code::WrongPackage), "byte {at}, pieces of {cut}");
        }
    }
}

#[test]
fn another_account_s_manifest_opens_no_part() {
    let (chain, _, _, manifest) = package_of(330, &[b"tables"], 256, Some([8; 32]));
    assert_eq!(package::PackageOpening::begin(&chain, &manifest, &BACKUP).err(), Some(Code::WrongAccount));
}

#[test]
fn the_head_that_removes_the_home_device_drops_the_home_with_it_and_no_other_removal_does() {
    use crate::object::{Change, Device, entry_hash};
    use crate::pair::{change_head_members, change_head_members_homing, change_members};
    let random = &mut Counter(40);
    let laptop = DevDevice::generate(random).unwrap();
    let genesis = laptop.genesis(T0, &plans(), random).unwrap();
    let mut chain = Chain::verify(&[&genesis], Verifier::Development, None).unwrap();
    // A phone joins, then the laptop takes the Sylo in.
    let phone = DevDevice::generate(random).unwrap();
    let entry = Device::from_value(&phone.device_entry().unwrap()).unwrap();
    let members = change_members(&chain, Change::Add(entry_hash(&entry.to_value().unwrap()).unwrap()), T0 + 1).unwrap();
    let statement = laptop.sign(ObjectType::DeviceChange, &members, Role::Passcode, random).unwrap();
    chain.extend(&laptop.sign_head(&change_head_members(&chain, &statement, Some(&entry), T0 + 1).unwrap(), random).unwrap()).unwrap();
    let statement = home::statement_members(chain.account(), &chain.head().unwrap(), 2, Homing::To(*laptop.id()), T0 + 2).unwrap();
    let statement = laptop.sign(ObjectType::HomeStatement, &statement, Role::Passcode, random).unwrap();
    let ext = home::homing_ext(Map::new(), Some(*laptop.id()), &statement).unwrap();
    let last = chain.last();
    chain.extend(&laptop.sign_head(&chain.next_members(&last.devices, &last.scopes, ext, T0 + 2).unwrap(), random).unwrap()).unwrap();
    assert_eq!(chain.home(), Some(*laptop.id()));

    // The phone removes the stolen laptop: its presence key signs the removal and the home statement, in one head.
    let removal = change_members(&chain, Change::Remove(*laptop.id()), T0 + 3).unwrap();
    let removal = phone.sign(ObjectType::DeviceChange, &removal, Role::Passcode, random).unwrap();
    let homing = home::statement_members(chain.account(), &chain.head().unwrap(), 3, Homing::From(*laptop.id()), T0 + 3).unwrap();
    let homing = phone.sign(ObjectType::HomeStatement, &homing, Role::Passcode, random).unwrap();
    // Without the home statement the head would name a home it doesn't list: refused before anything is signed.
    assert_eq!(change_head_members(&chain, &removal, None, T0 + 3).err(), Some(Code::InvalidObject));
    let members = change_head_members_homing(&chain, &removal, None, Some(&homing), T0 + 3).unwrap();
    let mut dropped = chain.clone();
    // The account's root key signs the head; the laptop's own entry is gone from it, so only the root is asked.
    dropped.extend(&laptop.root().sign_head(&members, random).unwrap()).unwrap();
    assert_eq!(dropped.home(), None);
    assert!(dropped.last().devices.iter().all(|device| device.id != *laptop.id()));

    // A home statement beside any other change is refused: only the removal of the home device carries one.
    let unrelated = DevDevice::generate(random).unwrap();
    let entry = Device::from_value(&unrelated.device_entry().unwrap()).unwrap();
    let adding = change_members(&chain, Change::Add(entry_hash(&entry.to_value().unwrap()).unwrap()), T0 + 3).unwrap();
    let adding = phone.sign(ObjectType::DeviceChange, &adding, Role::Passcode, random).unwrap();
    assert_eq!(change_head_members_homing(&chain, &adding, Some(&entry), Some(&homing), T0 + 3).err(), Some(Code::InvalidObject));
    // A statement the removed laptop signed for its own drop is refused when the head extends the chain (rule 267, step 7).
    let own = home::statement_members(chain.account(), &chain.head().unwrap(), 3, Homing::From(*laptop.id()), T0 + 3).unwrap();
    let own = laptop.sign(ObjectType::HomeStatement, &own, Role::Passcode, random).unwrap();
    let members = change_head_members_homing(&chain, &removal, None, Some(&own), T0 + 3).unwrap();
    assert!(chain.clone().extend(&laptop.root().sign_head(&members, random).unwrap()).is_err());
}
