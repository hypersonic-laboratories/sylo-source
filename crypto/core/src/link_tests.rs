//! The turn at a take-in and epoch links beyond their vectors (crypto objects spec, rules 290 to 292): the head a device signs to take its
//! Sylo in turns every Sylo scope but `vault` and links each new epoch back to the one it turns; a keyring holding only the newer secret opens
//! what is sealed to the older one, across two take-ins too; the older secret never opens the newer epoch; a wrong link gives `key_mismatch`,
//! and a link through an epoch the last head no longer lists isn't followed. What the home seals after the turn, a package's parts among it,
//! doesn't open with the secrets of before it.

use alloc::string::String;
use alloc::vec;
use alloc::vec::Vec;

use crate::cbor::{Map, Value};
use crate::chain::{Chain, Verifier};
use crate::check::{ScopeEpoch, TALK_BOX};
use crate::dev::{DevDevice, EpochPlan};
use crate::envelope;
use crate::error::Code;
use crate::hash::HASH_LEN;
use crate::home::package::{self, Expected, ManifestFields, ManifestSigner, PACKAGE_ID_LEN, PartSum};
use crate::home::{self, Homing};
use crate::kem::{KEM_X25519, Recipient};
use crate::keyring::{Keyring, Source, current_epoch};
use crate::keys::Ark;
use crate::link::{self, EpochLink};
use crate::object::{ObjectType, Role, ScopeKey};
use crate::secret::Secret;
use crate::test_support::{Counter, T0, sign_any_head};

const DAY: u64 = 86_400_000;
const ROUTINE: &str = "routine:AAECAwQFBgcICQoLDA0ODw";

/// Epoch 1 of every scope a Sylo uses, `vault` and a routine's among them, from [`T0`], in scope order.
fn every_scope() -> Vec<EpochPlan> {
    let mut plans: Vec<EpochPlan> = ["conversation", "connectors", "core", "files", "profile", "vault", "workspace", ROUTINE]
        .iter()
        .map(|scope| EpochPlan { scope: String::from(*scope), epoch: 1, from: T0 })
        .collect();
    plans.sort_by(|a, b| a.scope.as_bytes().cmp(b.scope.as_bytes()));
    plans
}

/// The scope secret the device's ARK gives for `scope` and `epoch` (rule 27).
fn secret(device: &DevDevice, scope: &str, epoch: u32) -> Secret<32> {
    let ark = Ark::from_secret(Secret::copy_from(device.root().expose()).unwrap());
    ark.data_key().unwrap().scope_secret(scope, epoch).unwrap()
}

/// Which way a head moves the Sylo.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Move {
    /// To the device: a take-in.
    In,
    /// Back to the cloud.
    Back,
}

/// The head after `heads`' last that moves the Sylo to the device or back to the cloud, signed as the take-in and the leave sign it.
fn moved(device: &DevDevice, heads: &mut Vec<Vec<u8>>, to: Move, at: u64, seed: u64) -> Chain {
    let chain = Chain::verify(heads, Verifier::Development, None).unwrap();
    let seq = chain.seq().unwrap().checked_add(1).unwrap();
    let homing = if to == Move::In { Homing::To(*device.id()) } else { Homing::From(*device.id()) };
    let statement = home::statement_members(chain.account(), &chain.head().unwrap(), seq, homing, at).unwrap();
    let statement = device.sign(ObjectType::HomeStatement, &statement, Role::Passcode, &mut Counter(seed)).unwrap();
    let home = (to == Move::In).then_some(*device.id());
    let head = device.root().home_head(&chain, &statement, home, at, &mut Counter(seed.wrapping_add(1))).unwrap();
    heads.push(head);
    Chain::verify(heads, Verifier::Development, None).unwrap()
}

/// A dev account using every scope, before and after the head that takes its Sylo in.
fn taken_in(seed: u64) -> (DevDevice, Vec<Vec<u8>>, Chain, Chain) {
    let device = DevDevice::generate(&mut Counter(seed)).unwrap();
    let genesis = device.genesis(T0, &every_scope(), &mut Counter(seed.wrapping_add(1))).unwrap();
    let before = Chain::verify(&[&genesis], Verifier::Development, None).unwrap();
    let mut heads = vec![genesis];
    let after = moved(&device, &mut heads, Move::In, T0 + DAY, seed.wrapping_add(2));
    (device, heads, before, after)
}

/// A keyring holding the device's secrets of `held`, from a source that stays live while its background key is listed.
fn holding(device: &DevDevice, chain: &Chain, held: &[(&str, u32)]) -> Keyring {
    let keys =
        held.iter().map(|(scope, epoch)| ScopeKey { scope: ScopeEpoch { scope: String::from(*scope), epoch: *epoch }, secret: secret(device, scope, *epoch) });
    let source = Source {
        intent: [1; HASH_LEN],
        parent: None,
        receipt: None,
        account: *chain.account(),
        exp: u64::MAX,
        signers: vec![device.kid(Role::Background).unwrap()],
        routine: None,
        task: None,
    };
    let mut keyring = Keyring::default();
    keyring.add(keys.collect(), &source).unwrap();
    keyring
}

fn record(id: &str) -> Map {
    Map::new().with("use", Value::text("record")).unwrap().with("id", Value::text(id)).unwrap()
}

/// A record of `scope` sealed authenticated to `epoch`, as a writer holding that epoch's secret seals one.
fn sealed(device: &DevDevice, scope: &str, epoch: u32, ctx: &Map, plaintext: &[u8], seed: u64) -> Vec<u8> {
    let recipient = Recipient::derive(KEM_X25519.into(), secret(device, scope, epoch).expose()).unwrap();
    envelope::seal(KEM_X25519.into(), recipient.public(), ctx, plaintext, Some(recipient.auth_key()), &mut Counter(seed)).unwrap()
}

/// The head after the chain's last with its epochs and devices, and `ext` as given, signed with the identity key whatever it holds.
fn next_with(device: &DevDevice, chain: &Chain, scopes: &[crate::object::EpochEntry], ext: Map, at: u64, seed: u64) -> Vec<u8> {
    let last = chain.last();
    sign_any_head(device, &chain.next_members(&last.devices, scopes, ext, at).unwrap(), &mut Counter(seed))
}

#[test]
fn a_take_in_turns_every_sylo_scope_but_the_vault_and_links_each_new_epoch_to_the_one_it_turns() {
    let (device, mut heads, before, after) = taken_in(1);
    let last = after.last();
    assert_eq!(after.home(), Some(*device.id()));
    for scope in ["conversation", "connectors", "core", "files", "profile", "workspace", ROUTINE] {
        let new = after.epoch_entry(scope, 2).unwrap_or_else(|| panic!("{scope} turned"));
        assert_eq!(new.from, T0 + DAY - 120_000, "current from two minutes before the head");
        assert!(after.epoch_entry(scope, 1).is_some(), "{scope}'s older epoch stays listed");
        let link = after.link(scope, 1).unwrap_or_else(|| panic!("{scope} linked"));
        assert_eq!(link.to, 2);
        assert_eq!(link::open(link, secret(&device, scope, 2).expose()).unwrap().expose(), secret(&device, scope, 1).expose());
        assert_eq!(current_epoch(&after, scope, T0 + DAY).unwrap().epoch, 2);
    }
    assert!(after.epoch_entry("vault", 2).is_none() && after.link("vault", 1).is_none(), "the vault isn't turned");
    assert_eq!(last.links.len(), 7);
    assert_eq!(before.last().scopes.len() + 7, last.scopes.len());
    // Bringing the Sylo back turns nothing: the computer held the ARK all along.
    let back = moved(&device, &mut heads, Move::Back, T0 + 2 * DAY, 20);
    assert_eq!(back.home(), None);
    assert_eq!(back.last().scopes, last.scopes);
    assert_eq!(back.last().links, Vec::new());
    // A second take-in turns again, from the highest epoch, and links to the one before.
    let again = moved(&device, &mut heads, Move::In, T0 + 3 * DAY, 30);
    assert_eq!(again.link("core", 2).map(|link| link.to), Some(3));
    assert_eq!(again.link("core", 1).map(|link| link.to), Some(2), "the chain keeps the first take-in's links");
}

#[test]
fn a_take_in_leaves_the_name_talk_box_as_it_is() {
    // The computer it takes the Sylo to holds the ARK already, and nothing the cloud held opens that name's epochs (rule 371).
    let device = DevDevice::generate(&mut Counter(40)).unwrap();
    let mut plans = every_scope();
    plans.push(EpochPlan { scope: String::from(TALK_BOX), epoch: 1, from: T0 });
    plans.sort_by(|a, b| a.scope.as_bytes().cmp(b.scope.as_bytes()));
    let mut heads = vec![device.genesis(T0, &plans, &mut Counter(41)).unwrap()];
    let after = moved(&device, &mut heads, Move::In, T0 + DAY, 42);
    assert!(after.epoch_entry("core", 2).is_some(), "it did turn");
    assert!(after.epoch_entry(TALK_BOX, 1).is_some() && after.epoch_entry(TALK_BOX, 2).is_none() && after.link(TALK_BOX, 1).is_none());
}

#[test]
fn a_new_epoch_starts_after_the_latest_one_when_that_is_later_than_two_minutes_before_the_head() {
    let device = DevDevice::generate(&mut Counter(40)).unwrap();
    let plans = vec![EpochPlan { scope: String::from("core"), epoch: 1, from: T0 + DAY }];
    let genesis = device.genesis(T0, &plans, &mut Counter(41)).unwrap();
    let mut heads = vec![genesis];
    let after = moved(&device, &mut heads, Move::In, T0 + DAY, 42);
    assert_eq!(after.epoch_entry("core", 2).map(|entry| entry.from), Some(T0 + DAY + 1));
}

#[test]
fn the_newer_secret_opens_what_is_sealed_to_the_older_epoch_and_never_the_other_way() {
    let (device, _, _, after) = taken_in(50);
    let ctx = record("note-1");
    let old = sealed(&device, "core", 1, &ctx, b"from the cloud", 51);
    let new = sealed(&device, "core", 2, &ctx, b"written at home", 52);
    let home = holding(&device, &after, &[("core", 2)]);
    assert_eq!(home.open(&after, "core", &ctx, &old, T0 + DAY).unwrap().plaintext.as_slice(), b"from the cloud");
    assert_eq!(home.open(&after, "core", &ctx, &new, T0 + DAY).unwrap().plaintext.as_slice(), b"written at home");
    // A link is per scope: `core`'s newer secret reaches no other scope's older epoch.
    let file = sealed(&device, "files", 1, &ctx, b"a file", 53);
    assert_eq!(home.open(&after, "files", &ctx, &file, T0 + DAY).err(), Some(Code::WrongRecipient));
    // The secrets the cloud held before the move open nothing sealed after it.
    let cloud = holding(&device, &after, &[("core", 1), ("conversation", 1), ("connectors", 1), ("files", 1), ("profile", 1), ("workspace", 1)]);
    assert_eq!(cloud.open(&after, "core", &ctx, &new, T0 + DAY).err(), Some(Code::WrongRecipient));
    // Re-wrapping a linked envelope moves it into the current epoch, as a released older secret would.
    let moved = home.rewrap(&after, "core", &ctx, &old, T0 + DAY, &mut Counter(54)).unwrap().unwrap();
    assert_eq!(holding(&device, &after, &[("core", 2)]).open(&after, "core", &ctx, &moved, T0 + DAY).unwrap().plaintext.as_slice(), b"from the cloud");
    // What reached it lasts only as long as its source: once the newer secret's source is gone, the older epoch closes too.
    assert_eq!(home.open(&after, "core", &ctx, &old, u64::MAX).err(), Some(Code::WrongRecipient));
}

#[test]
fn links_chain_across_two_take_ins() {
    let (device, mut heads, _, _) = taken_in(60);
    moved(&device, &mut heads, Move::Back, T0 + 2 * DAY, 61);
    let again = moved(&device, &mut heads, Move::In, T0 + 3 * DAY, 63);
    let ctx = record("note-2");
    let home = holding(&device, &again, &[("conversation", 3)]);
    for epoch in [1, 2, 3] {
        let envelope = sealed(&device, "conversation", epoch, &ctx, b"said", 64 + u64::from(epoch));
        assert_eq!(home.open(&again, "conversation", &ctx, &envelope, T0 + 3 * DAY).unwrap().plaintext.as_slice(), b"said", "epoch {epoch}");
    }
    // The middle epoch's secret reaches the first, and never the third.
    let middle = holding(&device, &again, &[("conversation", 2)]);
    let first = sealed(&device, "conversation", 1, &ctx, b"said", 70);
    let third = sealed(&device, "conversation", 3, &ctx, b"said", 71);
    assert!(middle.open(&again, "conversation", &ctx, &first, T0 + 3 * DAY).is_ok());
    assert_eq!(middle.open(&again, "conversation", &ctx, &third, T0 + 3 * DAY).err(), Some(Code::WrongRecipient));
}

#[test]
fn a_link_through_an_epoch_the_last_head_no_longer_lists_is_not_followed() {
    let (device, mut heads, _, _) = taken_in(80);
    moved(&device, &mut heads, Move::Back, T0 + 2 * DAY, 81);
    let again = moved(&device, &mut heads, Move::In, T0 + 3 * DAY, 83);
    // A head drops `core`'s second epoch: the first stays listed, but the way to it ran through the second.
    let kept: Vec<_> = again.last().scopes.iter().filter(|entry| !(entry.scope == "core" && entry.epoch == 2)).cloned().collect();
    heads.push(next_with(&device, &again, &kept, Map::new(), T0 + 4 * DAY, 85));
    let dropped = Chain::verify(&heads, Verifier::Development, None).unwrap();
    let ctx = record("note-3");
    let first = sealed(&device, "core", 1, &ctx, b"old", 86);
    let home = holding(&device, &dropped, &[("core", 3)]);
    assert_eq!(home.open(&dropped, "core", &ctx, &first, T0 + 4 * DAY).err(), Some(Code::WrongRecipient));
    // Holding the second epoch's secret doesn't help either: the last head no longer lists it, so it is no live secret.
    let both = holding(&device, &dropped, &[("core", 2), ("core", 3)]);
    assert_eq!(both.open(&dropped, "core", &ctx, &first, T0 + 4 * DAY).err(), Some(Code::WrongRecipient));
}

#[test]
fn a_wrong_link_gives_key_mismatch() {
    let device = DevDevice::generate(&mut Counter(90)).unwrap();
    let genesis = device.genesis(T0, &every_scope(), &mut Counter(91)).unwrap();
    let chain = Chain::verify(&[&genesis], Verifier::Development, None).unwrap();
    // A head adding `core` epoch 2 with a link that holds some other secret than epoch 1's.
    let mut scopes = chain.last().scopes.clone();
    let two = Recipient::derive(KEM_X25519.into(), secret(&device, "core", 2).expose()).unwrap();
    scopes.push(crate::object::EpochEntry { scope: String::from("core"), epoch: 2, kem: KEM_X25519, pk: two.public().to_vec(), from: T0 + 1 });
    scopes.sort_by(|a, b| (a.scope.as_bytes(), a.epoch).cmp(&(b.scope.as_bytes(), b.epoch)));
    let wrong: EpochLink = link::make("core", 1, 2, &[7; 32], secret(&device, "core", 2).expose()).unwrap();
    let ext = Map::new().with(link::LINKS, Value::Array(vec![wrong.to_value().unwrap()])).unwrap();
    let head = next_with(&device, &chain, &scopes, ext, T0 + 1, 92);
    let chain = Chain::verify(&[genesis, head], Verifier::Development, None).unwrap();
    let ctx = record("note-4");
    let old = sealed(&device, "core", 1, &ctx, b"old", 93);
    let keyring = holding(&device, &chain, &[("core", 2)]);
    assert_eq!(keyring.open(&chain, "core", &ctx, &old, T0 + 2).err(), Some(Code::KeyMismatch));
}

#[test]
fn a_head_carries_links_only_between_epochs_it_lists_older_to_newer_in_order() {
    let device = DevDevice::generate(&mut Counter(100)).unwrap();
    let genesis = device.genesis(T0, &every_scope(), &mut Counter(101)).unwrap();
    let chain = Chain::verify(&[&genesis], Verifier::Development, None).unwrap();
    let mut scopes = chain.last().scopes.clone();
    for scope in ["core", "files"] {
        let pk = Recipient::derive(KEM_X25519.into(), secret(&device, scope, 2).expose()).unwrap().public().to_vec();
        scopes.push(crate::object::EpochEntry { scope: String::from(scope), epoch: 2, kem: KEM_X25519, pk, from: T0 + 1 });
    }
    scopes.sort_by(|a, b| (a.scope.as_bytes(), a.epoch).cmp(&(b.scope.as_bytes(), b.epoch)));
    let link_of = |scope: &str, epoch: u32, to: u32| link::make(scope, epoch, to, &[1; 32], &[2; 32]).unwrap().to_value().unwrap();
    let raw = |scope: &str, epoch: i64, to: i64, link: &[u8]| {
        Value::Map(
            Map::new()
                .with("scope", Value::text(scope))
                .unwrap()
                .with("epoch", Value::Int(epoch))
                .unwrap()
                .with("to", Value::Int(to))
                .unwrap()
                .with("link", Value::bytes(link))
                .unwrap(),
        )
    };
    // Decoding checks no signature (rule 48), so an encoding with any signature shows what decoding refuses.
    let decoded = |members: &Map| {
        let body = members.without(&["v", "type"]).with("v", Value::Int(1)).unwrap().with("type", Value::text("bundle")).unwrap();
        let body = crate::cbor::encode(&Value::Map(body)).unwrap();
        let signed = Map::new().with("body", Value::Bytes(body)).unwrap().with("sig", Value::bytes(&[9; 64])).unwrap();
        crate::object::decode(ObjectType::Bundle, &crate::cbor::encode(&Value::Map(signed)).unwrap()).map(drop)
    };
    let last = chain.last();
    let with_links = |links: Value| chain.next_members(&last.devices, &scopes, Map::new().with(link::LINKS, links).unwrap(), T0 + 1).unwrap();
    assert_eq!(decoded(&with_links(Value::Array(vec![link_of("core", 1, 2), link_of("files", 1, 2)]))), Ok(()));
    let signed = sign_any_head(&device, &with_links(Value::Array(vec![link_of("core", 1, 2), link_of("files", 1, 2)])), &mut Counter(102));
    assert_eq!(chain.clone().extend(&signed), Ok(()));
    for (why, links) in [
        ("empty", Value::Array(vec![])),
        ("not an array", Value::bytes(&[1; 32])),
        ("out of order", Value::Array(vec![link_of("files", 1, 2), link_of("core", 1, 2)])),
        ("repeated", Value::Array(vec![link_of("core", 1, 2), link_of("core", 1, 2)])),
        ("to an epoch the head doesn't list", Value::Array(vec![raw("core", 1, 3, &[0; 32])])),
        ("between epochs the head doesn't list", Value::Array(vec![raw("core", 3, 4, &[0; 32])])),
        ("newer to older", Value::Array(vec![raw("core", 2, 1, &[0; 32])])),
        ("a short link", Value::Array(vec![raw("core", 1, 2, &[0; 31])])),
        ("epoch 0", Value::Array(vec![raw("core", 0, 2, &[0; 32])])),
    ] {
        assert_eq!(decoded(&with_links(links)), Err(Code::InvalidObject), "{why}");
    }
    // Never on the genesis.
    let genesis = crate::object::decode(ObjectType::Bundle, &genesis).unwrap();
    let members = crate::cbor::decode(&genesis.body, 1 << 21).unwrap();
    let ext = Map::new().with("vault", Value::Int(1)).unwrap().with(link::LINKS, Value::Array(vec![link_of("core", 1, 2)])).unwrap();
    let members = members.as_map().unwrap().without(&["ext"]).with("ext", Value::Map(ext)).unwrap();
    assert_eq!(decoded(&members), Err(Code::InvalidObject));
}

#[test]
fn a_package_the_home_makes_after_the_turn_opens_with_the_new_core_secret_and_not_with_the_cloud_s() {
    let (device, _, _, after) = taken_in(110);
    let package_id = [4u8; PACKAGE_ID_LEN];
    let (mut sealer, mut part) = package::begin_part(&after, &package_id, 0, T0 + DAY, &mut Counter(111)).unwrap();
    part.extend_from_slice(&sealer.finish(b"rows written at home").unwrap());
    let sums = [PartSum::of(&part)];
    let fields =
        ManifestFields { bundle: &after.head().unwrap(), package: &package_id, move_id: None, seq: 1, storage: 3, parts: &sums, at: T0 + DAY, files: None };
    let members = package::manifest_members(after.account(), &fields).unwrap();
    let manifest = device.sign(ObjectType::HomeManifest, &members, Role::Background, &mut Counter(112)).unwrap();
    let expected = Expected { purpose: package::BACKUP, move_id: None, signer: ManifestSigner::Home };
    let open = |keyring: &Keyring| {
        let mut opening = package::PackageOpening::begin(&after, &manifest, &expected)?;
        opening.check_files(None)?;
        let piece = keyring.open_package_part(&after, &mut opening, 0, &part, T0 + DAY)?;
        opening.finish()?;
        Ok::<_, Code>(piece.data)
    };
    assert_eq!(open(&holding(&device, &after, &[("core", 1)])).err(), Some(Code::WrongRecipient));
    assert_eq!(open(&holding(&device, &after, &[("core", 2)])).unwrap(), b"rows written at home");
}
