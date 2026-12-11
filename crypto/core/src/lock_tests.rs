//! The Locked folder's keys and seals (crypto objects spec, rules 303 to 307): the lock and its vault item, an item's wrap, the inner seal and its
//! separation from the app seal, the statements and their checks, a release to one Durable Object for one request, and the password wrap.

use alloc::format;
use alloc::vec;
use alloc::vec::Vec;

use crate::app_seal::{app_open, app_seal_with};
use crate::cbor::{self, Map, Value, Window};
use crate::chain::{Chain, Verifier};
use crate::dev::DevDevice;
use crate::error::{Code, Result};
use crate::keys::Activation;
use crate::lock::{self, Asking, Named, Opening, Release, Releasing};
use crate::object::{self, CHUNK_TAG_LEN, ObjectType, Role};
use crate::test_support::{Counter, T0, plans};
use crate::unlock_log::record_context;
use crate::vault_items;
use crate::verify::{Row, Taken};

const CHUNK: usize = 65_536;
const ACCOUNT: [u8; 32] = [0x01; 32];
const LOCK: [u8; 16] = [0x02; 16];
const KID: [u8; 16] = [0x03; 16];
const IK: [u8; 32] = [0x04; 32];
const R: [u8; 32] = [0x05; 32];
const ITEM: &str = "Zk3pQ9vTt2mXw0aLbN7cDg";

fn ctx() -> Map {
    record_context("files", "file", ITEM, 1).unwrap()
}

fn sealed() -> Vec<u8> {
    lock::seal_with(&IK, &LOCK, ITEM, &KID, &ctx(), b"passport scan", &R).unwrap()
}

fn open(sealed: &[u8]) -> Result<Vec<u8>> {
    lock::open(&IK, &LOCK, ITEM, &KID, &ctx(), sealed).map(|plaintext| plaintext.to_vec())
}

fn split(sealed: &[u8]) -> (Map, usize) {
    let (value, used, canonical) = cbor::decode_prefix(sealed, sealed.len().min(lock::HEADER_LIMIT), Window::Cut).unwrap();
    assert!(canonical);
    (value.as_map().unwrap().clone(), used)
}

fn reheader(sealed: &[u8], change: impl FnOnce(&mut Map)) -> Vec<u8> {
    let (mut map, used) = split(sealed);
    change(&mut map);
    let mut changed = cbor::encode(&Value::Map(map)).unwrap();
    changed.extend_from_slice(&sealed[used..]);
    changed
}

fn set(map: &mut Map, name: &str, value: Value) {
    *map = map.without(&[name]);
    map.insert(name, value).unwrap();
}

#[test]
fn a_lock_is_made_from_the_generator_and_its_public_key_is_the_secrets() {
    let lock = lock::make(&mut Counter(1)).unwrap();
    assert_eq!(lock.lp, lock::public_of(lock.ls.expose()).unwrap());
    let other = lock::make(&mut Counter(2)).unwrap();
    assert_ne!(lock.id, other.id);
    assert_ne!(lock.kid, other.kid);
    assert_ne!(lock.lp, other.lp);
    assert!(!format!("{lock:?}").contains(&format!("{:?}", lock.ls.expose())), "Debug never shows the secret");
    assert_eq!(lock::public_of(&[0; 31]).err(), Some(Code::InvalidKey));
}

#[test]
fn the_lock_is_a_vault_item_of_its_own_kind_whose_labels_never_hold_the_secret() {
    let lock = lock::make(&mut Counter(3)).unwrap();
    let place = vault_items::Record { kind: lock::KIND, id: "AAAAAAAAAAAAAAAAAAAAAA", version: 1 };
    let item = vault_items::item(&ACCOUNT, &place, T0, &lock::contents(&lock).unwrap()).unwrap();
    let decoded = object::decode(ObjectType::VaultItem, &item).unwrap();
    assert_eq!(decoded.map.get("ls").and_then(Value::as_bytes), Some(lock.ls.expose()));
    let labels = lock::labels(&decoded.map).unwrap();
    assert!(labels.get("ls").is_none());
    assert_eq!(labels.get("lock").and_then(Value::as_bytes), Some(lock.id.as_slice()));
    assert_eq!(labels.get("kid").and_then(Value::as_bytes), Some(lock.kid.as_slice()));
    assert!(vault_items::labels(decoded.map.clone()).unwrap().get("ls").is_none());
    // Without the secret, with a short one, or with another member, no reader takes it.
    for contents in [
        Map::new().with("lock", Value::bytes(&lock.id)).unwrap().with("kid", Value::bytes(&lock.kid)).unwrap(),
        lock::contents(&lock).unwrap().without(&["ls"]).with("ls", Value::bytes(&[0; 31])).unwrap(),
        lock::contents(&lock).unwrap().with("host", Value::text("example.com")).unwrap(),
    ] {
        let item = vault_items::item(&ACCOUNT, &place, T0, &contents).unwrap();
        assert_eq!(object::decode(ObjectType::VaultItem, &item).err(), Some(Code::InvalidObject));
    }
}

#[test]
fn an_item_key_opens_only_with_the_lock_secret_for_the_same_account_lock_key_id_and_item() {
    let lock = lock::make(&mut Counter(4)).unwrap();
    let wrap = lock::item_wrap(&lock.lp, &ACCOUNT, &lock.id, &lock.kid, ITEM, &IK, &mut Counter(5)).unwrap();
    assert_eq!(wrap.len(), lock::WRAP_LEN);
    let again = lock::item_wrap(&lock.lp, &ACCOUNT, &lock.id, &lock.kid, ITEM, &IK, &mut Counter(6)).unwrap();
    assert_ne!(wrap, again, "the ephemeral key is drawn each time");
    assert_eq!(lock::item_unwrap(lock.ls.expose(), &ACCOUNT, &lock.id, &lock.kid, ITEM, &wrap).unwrap().expose(), IK);
    let other = lock::make(&mut Counter(7)).unwrap();
    let wrong = |ls: &[u8], account: &[u8], lock_id: &[u8], kid: &[u8], item: &str| lock::item_unwrap(ls, account, lock_id, kid, item, &wrap).err();
    assert_eq!(wrong(other.ls.expose(), &ACCOUNT, &lock.id, &lock.kid, ITEM), Some(Code::OpenFailed));
    assert_eq!(wrong(lock.ls.expose(), &[9; 32], &lock.id, &lock.kid, ITEM), Some(Code::OpenFailed));
    assert_eq!(wrong(lock.ls.expose(), &ACCOUNT, &other.id, &lock.kid, ITEM), Some(Code::OpenFailed));
    assert_eq!(wrong(lock.ls.expose(), &ACCOUNT, &lock.id, &other.kid, ITEM), Some(Code::OpenFailed), "a rotation's key id");
    assert_eq!(wrong(lock.ls.expose(), &ACCOUNT, &lock.id, &lock.kid, "another-file"), Some(Code::OpenFailed));
    assert_eq!(wrong(&[0; 31], &ACCOUNT, &lock.id, &lock.kid, ITEM), Some(Code::InvalidKey));
    assert_eq!(wrong(lock.ls.expose(), &ACCOUNT[..31], &lock.id, &lock.kid, ITEM), Some(Code::InvalidObject));
    assert_eq!(wrong(lock.ls.expose(), &ACCOUNT, &lock.id, &lock.kid, ""), Some(Code::InvalidObject));
    assert_eq!(lock::item_unwrap(lock.ls.expose(), &ACCOUNT, &lock.id, &lock.kid, ITEM, &wrap[1..]).err(), Some(Code::InvalidObject));
    let mut flipped = wrap.clone();
    flipped[40] ^= 1;
    assert_eq!(lock::item_unwrap(lock.ls.expose(), &ACCOUNT, &lock.id, &lock.kid, ITEM, &flipped).err(), Some(Code::OpenFailed));
    assert_eq!(lock::item_wrap(&lock.lp, &ACCOUNT, &lock.id, &lock.kid, ITEM, &IK[..31], &mut Counter(8)).err(), Some(Code::InvalidKey));
}

#[test]
fn a_locked_item_opens_only_for_its_lock_item_key_id_key_and_context() {
    let sealed = sealed();
    assert_eq!(open(&sealed).unwrap(), b"passport scan");
    assert_ne!(sealed, lock::seal(&IK, &LOCK, ITEM, &KID, &ctx(), b"passport scan", &mut Counter(9)).unwrap(), "r is drawn each time");
    assert_eq!(lock::open(&IK, &[9; 16], ITEM, &KID, &ctx(), &sealed).err(), Some(Code::WrongItem));
    assert_eq!(lock::open(&IK, &LOCK, "another-file", &KID, &ctx(), &sealed).err(), Some(Code::WrongItem));
    assert_eq!(lock::open(&IK, &LOCK, ITEM, &[9; 16], &ctx(), &sealed).err(), Some(Code::KeyMismatch));
    assert_eq!(lock::open(&[0x14; 32], &LOCK, ITEM, &KID, &ctx(), &sealed).err(), Some(Code::OpenFailed));
    let other = record_context("files", "file", ITEM, 2).unwrap();
    assert_eq!(lock::open(&IK, &LOCK, ITEM, &KID, &other, &sealed).err(), Some(Code::OpenFailed));
    // A header that names another lock, item or key id, with the payload of this one, opens nothing either.
    let moved = reheader(&sealed, |map| {
        let owner = Map::new().with("lock", Value::bytes(&[9; 16])).unwrap().with("item", Value::text(ITEM)).unwrap();
        set(map, "owner", Value::Map(owner));
    });
    assert_eq!(lock::open(&IK, &[9; 16], ITEM, &KID, &ctx(), &moved).err(), Some(Code::OpenFailed));
    let forged = reheader(&sealed, |map| set(map, "r", Value::bytes(&[6; 32])));
    assert_eq!(open(&forged).err(), Some(Code::OpenFailed));
}

#[test]
fn a_locked_item_seals_and_opens_at_every_chunk_boundary_and_a_flipped_byte_fails() {
    for length in [0, 1, CHUNK - 1, CHUNK, CHUNK + 1, 2 * CHUNK, 2 * CHUNK + 5] {
        let plaintext: Vec<u8> = (0..length).map(|index| u8::try_from(index % 251).unwrap()).collect();
        let sealed = lock::seal_with(&IK, &LOCK, ITEM, &KID, &ctx(), &plaintext, &R).unwrap();
        assert_eq!(open(&sealed).unwrap(), plaintext, "{length}");
        assert!(object::payload_framing_valid(sealed.len() - split(&sealed).1));
    }
    let sealed = sealed();
    for index in 0..sealed.len() {
        let mut flipped = sealed.clone();
        flipped[index] ^= 1;
        assert!(open(&flipped).is_err(), "byte {index}");
    }
    assert!(open(&sealed[..sealed.len() - 1]).is_err());
    assert!(open(&sealed[..sealed.len() - CHUNK_TAG_LEN - 20]).is_err());
}

#[test]
fn an_app_payload_never_opens_as_a_locked_item_nor_the_reverse_under_the_same_key() {
    let (key, app) = (IK, "meeting-notes");
    let ctx = ctx();
    let app_sealed = app_seal_with(&key, app, &KID, &ctx, b"remember the dentist", &R).unwrap();
    let locked = sealed();
    // Each refuses the other's header by its type, before it tries a key.
    assert_eq!(lock::open(&key, &LOCK, ITEM, &KID, &ctx, &app_sealed).err(), Some(Code::WrongType));
    assert_eq!(app_open(&key, app, &KID, &ctx, &locked).err(), Some(Code::WrongType));
    // An app whose id is `lock` or an item id doesn't change that.
    let named_lock = app_seal_with(&key, "lock", &KID, &ctx, b"x", &R).unwrap();
    assert_eq!(lock::open(&key, &LOCK, ITEM, &KID, &ctx, &named_lock).err(), Some(Code::WrongType));
    // With the header rewritten to the other's type and members, the payload key still differs: the tag and the owner are in the info.
    let as_app = reheader(&locked, |map| {
        *map = Map::new()
            .with("v", Value::Int(1))
            .unwrap()
            .with("type", Value::text("app-seal"))
            .unwrap()
            .with("app", Value::text(ITEM))
            .unwrap()
            .with("kid", Value::bytes(&KID))
            .unwrap()
            .with("r", Value::bytes(&R))
            .unwrap();
    });
    assert_eq!(app_open(&key, ITEM, &KID, &ctx, &as_app).err(), Some(Code::OpenFailed));
    let as_lock = reheader(&app_sealed, |map| {
        let owner = Map::new().with("lock", Value::bytes(&LOCK)).unwrap().with("item", Value::text(ITEM)).unwrap();
        *map = Map::new()
            .with("v", Value::Int(1))
            .unwrap()
            .with("type", Value::text("folder-seal"))
            .unwrap()
            .with("owner", Value::Map(owner))
            .unwrap()
            .with("kid", Value::bytes(&KID))
            .unwrap()
            .with("r", Value::bytes(&R))
            .unwrap();
    });
    assert_eq!(lock::open(&key, &LOCK, ITEM, &KID, &ctx, &as_lock).err(), Some(Code::OpenFailed));
}

#[test]
fn a_malformed_header_is_refused_before_anything_is_decrypted() {
    let sealed = sealed();
    assert_eq!(open(&sealed[..10]).err(), Some(Code::Malformed));
    assert_eq!(open(&[]).err(), Some(Code::Malformed));
    assert_eq!(open(&reheader(&sealed, |map| set(map, "v", Value::Int(2)))).err(), Some(Code::UnsupportedVersion));
    assert_eq!(open(&reheader(&sealed, |map| set(map, "type", Value::text("app-seal")))).err(), Some(Code::WrongType));
    assert_eq!(open(&reheader(&sealed, |map| set(map, "extra", Value::Int(1)))).err(), Some(Code::InvalidObject));
    assert_eq!(open(&reheader(&sealed, |map| set(map, "kid", Value::bytes(&[1; 15])))).err(), Some(Code::InvalidObject));
    assert_eq!(open(&reheader(&sealed, |map| set(map, "owner", Value::text("x")))).err(), Some(Code::InvalidObject));
    let wider = Map::new().with("lock", Value::bytes(&LOCK)).unwrap().with("item", Value::text(ITEM)).unwrap().with("more", Value::Int(1)).unwrap();
    assert_eq!(open(&reheader(&sealed, |map| set(map, "owner", Value::Map(wider)))).err(), Some(Code::InvalidObject));
    let mut noncanonical = sealed.clone();
    noncanonical.splice(0..1, [0xb8, 0x05]);
    assert_eq!(open(&noncanonical).err(), Some(Code::NonCanonical));
    // The arguments are checked first, in order.
    assert_eq!(lock::open(&IK, &LOCK, ITEM, &KID, &Map::new(), &sealed).err(), Some(Code::InvalidObject));
    assert_eq!(lock::open(&IK[..31], &LOCK, ITEM, &KID, &ctx(), &sealed).err(), Some(Code::InvalidKey));
    assert_eq!(lock::open(&IK, &LOCK[..15], ITEM, &KID, &ctx(), &sealed).err(), Some(Code::InvalidObject));
    assert_eq!(lock::open(&IK, &LOCK, "", &KID, &ctx(), &sealed).err(), Some(Code::InvalidObject));
    assert_eq!(lock::open(&IK, &LOCK, "bad id", &KID, &ctx(), &sealed).err(), Some(Code::InvalidObject));
}

/// A dev device's account, its head, and an activation that will check.
fn world(seed: u64) -> (DevDevice, Chain, Activation) {
    let random = &mut Counter(seed);
    let device = DevDevice::generate(random).unwrap();
    let genesis = device.genesis(T0, &plans(), random).unwrap();
    let chain = Chain::verify(&[&genesis], Verifier::Development, None).unwrap();
    (device, chain, Activation::generate(random).unwrap())
}

const ITEMS: [&str; 3] = ["itemB", "itemA", "itemC"];
const WORK: &str = "turn-42";

fn names<'a>(lock: &'a [u8; 16], kid: &'a [u8; 16], items: &'a [&'a str]) -> Named<'a> {
    Named { lock, kid, items }
}

fn opening(device: &DevDevice, chain: &Chain, activation: &Activation, role: Role, nbf: u64, exp: u64) -> Result<Vec<u8>> {
    let members = lock::open_members(chain.account(), &chain.head()?, device.id(), &names(&LOCK, &KID, &ITEMS), &asking(activation), nbf, exp)?;
    device.sign(ObjectType::LockOpen, &members, role, &mut Counter(50))
}

fn putting(device: &DevDevice, chain: &Chain, role: Role) -> Result<Vec<u8>> {
    let members = lock::put_members(chain.account(), &chain.head()?, device.id(), &names(&LOCK, &KID, &ITEMS), T0, T0 + 60_000)?;
    device.sign(ObjectType::LockPut, &members, role, &mut Counter(51))
}

fn asking(activation: &Activation) -> Asking<'_> {
    Asking { activation: activation.id(), work: WORK }
}

#[test]
fn an_opening_and_a_move_in_are_signed_by_a_presence_key_and_checked_against_what_they_name() {
    let (device, chain, activation) = world(10);
    let (named, now) = (names(&LOCK, &KID, &ITEMS), T0 + 1000);
    let open = opening(&device, &chain, &activation, Role::Passcode, T0, T0 + lock::WINDOW).unwrap();
    let verified = lock::verify_open(&chain, &open, now, Taken::Unproved, &named, &asking(&activation)).unwrap();
    assert_eq!((verified.nbf, verified.exp, verified.signed.role), (T0, T0 + lock::WINDOW, Role::Passcode));
    let put = putting(&device, &chain, Role::Passcode).unwrap();
    assert!(lock::verify_put(&chain, &put, now, Taken::Unproved, &named).is_ok());
    // A background key's signature counts for neither, whoever asks.
    let background = opening(&device, &chain, &activation, Role::Background, T0, T0 + 1000).unwrap();
    assert_eq!(lock::verify_open(&chain, &background, now, Taken::Unproved, &named, &asking(&activation)).err(), Some(Code::WrongKeyRole));
    let background = putting(&device, &chain, Role::Background).unwrap();
    assert_eq!(lock::verify_put(&chain, &background, now, Taken::Unproved, &named).err(), Some(Code::WrongKeyRole));
    // An opening is not a move in, nor the reverse.
    assert_eq!(lock::verify_put(&chain, &open, now, Taken::Unproved, &named).err(), Some(Code::WrongType));
    assert_eq!(lock::verify_open(&chain, &put, now, Taken::Unproved, &named, &asking(&activation)).err(), Some(Code::WrongType));
    // What they name: the lock, its key id, its items, the activation and the work.
    let check = |named: &Named<'_>, asking: &Asking<'_>| lock::verify_open(&chain, &open, now, Taken::Unproved, named, asking).err();
    assert_eq!(check(&names(&[9; 16], &KID, &ITEMS), &asking(&activation)), Some(Code::WrongItem));
    assert_eq!(check(&names(&LOCK, &[9; 16], &ITEMS), &asking(&activation)), Some(Code::KeyMismatch));
    assert_eq!(check(&names(&LOCK, &KID, &ITEMS[..2]), &asking(&activation)), Some(Code::WrongItem));
    assert_eq!(check(&named, &Asking { activation: activation.id(), work: "turn-43" }), Some(Code::WrongItem));
    let stranger = Activation::generate(&mut Counter(11)).unwrap();
    assert_eq!(check(&named, &asking(&stranger)), Some(Code::WrongAudience));
    assert_eq!(lock::verify_put(&chain, &put, now, Taken::Unproved, &names(&LOCK, &KID, &ITEMS[..1])).err(), Some(Code::WrongItem));
    // The order of the items doesn't matter, and the clock does.
    let reversed = ["itemC", "itemA", "itemB"];
    assert!(lock::verify_put(&chain, &put, now, Taken::Unproved, &names(&LOCK, &KID, &reversed)).is_ok());
    assert_eq!(lock::verify_open(&chain, &open, T0 + lock::WINDOW, Taken::Unproved, &named, &asking(&activation)).err(), Some(Code::Expired));
    assert_eq!(lock::verify_open(&chain, &open, T0 - 121_000, Taken::Unproved, &named, &asking(&activation)).err(), Some(Code::NotYetValid));
}

#[test]
fn a_statement_lasts_ten_minutes_at_most_and_another_accounts_or_a_changed_one_is_refused() {
    let (device, chain, activation) = world(12);
    assert_eq!(opening(&device, &chain, &activation, Role::Passcode, T0, T0 + lock::WINDOW + 1).err(), Some(Code::InvalidObject));
    assert_eq!(opening(&device, &chain, &activation, Role::Passcode, T0, T0).err(), Some(Code::InvalidObject));
    assert!(lock::put_members(chain.account(), &chain.head().unwrap(), device.id(), &names(&LOCK, &KID, &[]), T0, T0 + 1).is_err());
    assert!(lock::put_members(chain.account(), &chain.head().unwrap(), device.id(), &names(&LOCK, &KID, &["a", "a"]), T0, T0 + 1).is_err());
    let open = opening(&device, &chain, &activation, Role::Passcode, T0, T0 + 1000).unwrap();
    let (other, other_chain, _) = world(13);
    assert_eq!(
        lock::verify_open(&other_chain, &open, T0, Taken::Unproved, &names(&LOCK, &KID, &ITEMS), &asking(&activation)).err(),
        Some(Code::WrongAccount),
        "{:?}",
        other.id()
    );
    let mut changed = open.clone();
    let last = changed.len() - 1;
    changed[last] ^= 1;
    assert!(lock::verify_open(&chain, &changed, T0, Taken::Unproved, &names(&LOCK, &KID, &ITEMS), &asking(&activation)).is_err());
    assert!(Row::Lock.web_signs(Role::Passkey) && !Row::Lock.web_signs(Role::Background));
    assert!(ObjectType::LockOpen.passkey_signs() && ObjectType::LockPut.passkey_signs());
}

#[test]
fn releases_open_only_for_the_activation_work_statement_and_time_they_were_made_for() {
    let (device, chain, activation) = world(20);
    let lock_pair = lock::Lock { id: LOCK, kid: KID, ..lock::make(&mut Counter(21)).unwrap() };
    let open = opening(&device, &chain, &activation, Role::Passcode, T0, T0 + lock::WINDOW).unwrap();
    let id = object::decode(ObjectType::LockOpen, &open).unwrap().id().unwrap();
    let account = *chain.account();
    let made: Vec<_> = {
        let mut made = Vec::new();
        for (index, item) in ITEMS.iter().enumerate() {
            let ik = lock::item_key(&mut Counter(30 + u64::try_from(index).unwrap())).unwrap();
            let releasing = Releasing { account: &account, lock: &lock_pair.id, item, work: WORK, statement: &id };
            let sealed =
                lock::release_seal(activation.recipient().public(), &releasing, ik.expose(), &mut Counter(40 + u64::try_from(index).unwrap())).unwrap();
            assert_eq!(sealed.len(), lock::WRAP_LEN);
            made.push((*item, ik, sealed));
        }
        made
    };
    let releases: Vec<Release<'_>> = made.iter().map(|(item, _, sealed)| Release { item, sealed }).collect();
    let now = T0 + 5000;
    let opened = lock::open_releases(&chain, &open, now, Taken::Unproved, &Opening { lock: &LOCK, kid: &KID, work: WORK }, &activation, &releases).unwrap();
    for ((item, ik), (made_item, made_ik, _)) in opened.iter().zip(&made) {
        assert_eq!((item.as_str(), ik.expose()), (*made_item, made_ik.expose()));
    }
    // Another activation, another work, a later time, another lock or key id, and one release of the set that isn't its own open nothing.
    let stranger = Activation::generate(&mut Counter(22)).unwrap();
    assert_eq!(
        lock::open_releases(&chain, &open, now, Taken::Unproved, &Opening { lock: &LOCK, kid: &KID, work: WORK }, &stranger, &releases).err(),
        Some(Code::WrongAudience)
    );
    assert_eq!(
        lock::open_releases(&chain, &open, now, Taken::Unproved, &Opening { lock: &LOCK, kid: &KID, work: "turn-43" }, &activation, &releases).err(),
        Some(Code::WrongItem)
    );
    assert_eq!(
        lock::open_releases(&chain, &open, T0 + lock::WINDOW, Taken::Unproved, &Opening { lock: &LOCK, kid: &KID, work: WORK }, &activation, &releases).err(),
        Some(Code::Expired)
    );
    assert_eq!(
        lock::open_releases(&chain, &open, now, Taken::Unproved, &Opening { lock: &[9; 16], kid: &KID, work: WORK }, &activation, &releases).err(),
        Some(Code::WrongItem)
    );
    assert_eq!(
        lock::open_releases(&chain, &open, now, Taken::Unproved, &Opening { lock: &LOCK, kid: &[9; 16], work: WORK }, &activation, &releases).err(),
        Some(Code::KeyMismatch)
    );
    assert_eq!(
        lock::open_releases(&chain, &open, now, Taken::Unproved, &Opening { lock: &LOCK, kid: &KID, work: WORK }, &activation, &releases[..2]).err(),
        Some(Code::WrongItem)
    );
    let swapped: Vec<Release<'_>> = vec![Release { item: made[0].0, sealed: &made[1].2 }, releases[1], releases[2]];
    assert_eq!(
        lock::open_releases(&chain, &open, now, Taken::Unproved, &Opening { lock: &LOCK, kid: &KID, work: WORK }, &activation, &swapped).err(),
        Some(Code::OpenFailed)
    );
    // A release made for another statement of the same work opens nothing under this one.
    let other_statement = lock::release_seal(
        activation.recipient().public(),
        &Releasing { account: &account, lock: &LOCK, item: ITEMS[0], work: WORK, statement: &[7; 32] },
        made[0].1.expose(),
        &mut Counter(60),
    )
    .unwrap();
    let forged: Vec<Release<'_>> = vec![Release { item: made[0].0, sealed: &other_statement }, releases[1], releases[2]];
    assert_eq!(
        lock::open_releases(&chain, &open, now, Taken::Unproved, &Opening { lock: &LOCK, kid: &KID, work: WORK }, &activation, &forged).err(),
        Some(Code::OpenFailed)
    );
}

#[test]
fn a_password_hash_wrap_and_unwrap_bind_the_secret_to_the_password_and_the_workers_answer() {
    let salt = lock::password_salt(&mut Counter(70)).unwrap();
    let h = lock::password_hash("correct horse battery", &salt).unwrap();
    assert_eq!(h.expose(), lock::password_hash("correct horse battery", &salt).unwrap().expose(), "the same password and salt");
    assert_ne!(h.expose(), lock::password_hash("correct horse batterz", &salt).unwrap().expose());
    assert_ne!(h.expose(), lock::password_hash("correct horse battery", &[0; 16]).unwrap().expose());
    // The length rules count characters, not bytes, and the host normalizes: a composed and a decomposed letter are two passwords here.
    assert_eq!(lock::password_hash("short", &salt).err(), Some(Code::InvalidObject));
    assert_eq!(lock::password_hash(&"a".repeat(257), &salt).err(), Some(Code::InvalidObject));
    assert_eq!(lock::password_hash("correct horse battery", &salt[..8]).err(), Some(Code::InvalidObject));
    assert!(lock::password_hash(&"\u{1F600}".repeat(12), &salt).is_ok(), "12 scalar values, 48 bytes");
    assert_eq!(lock::password_hash(&"\u{1F600}".repeat(11), &salt).err(), Some(Code::InvalidObject));
    let t = [0x31; 32];
    let lock_pair = lock::make(&mut Counter(71)).unwrap();
    let wrap = lock::password_wrap(lock_pair.ls.expose(), &t, h.expose(), &ACCOUNT, &lock_pair.id, &lock_pair.kid, &mut Counter(72)).unwrap();
    assert_eq!(wrap.len(), lock::PASSWORD_WRAP_LEN);
    let again = lock::password_wrap(lock_pair.ls.expose(), &t, h.expose(), &ACCOUNT, &lock_pair.id, &lock_pair.kid, &mut Counter(73)).unwrap();
    assert_ne!(wrap, again, "n is drawn each time");
    let unwrap = |t: &[u8], h: &[u8], account: &[u8], lock_id: &[u8], kid: &[u8], wrap: &[u8]| lock::password_unwrap(t, h, account, lock_id, kid, wrap);
    assert_eq!(unwrap(&t, h.expose(), &ACCOUNT, &lock_pair.id, &lock_pair.kid, &wrap).unwrap().expose(), lock_pair.ls.expose());
    // Without the Worker's answer the right hash opens nothing: the password alone can't be tested against a stored wrap.
    assert_eq!(unwrap(&[0x32; 32], h.expose(), &ACCOUNT, &lock_pair.id, &lock_pair.kid, &wrap).err(), Some(Code::OpenFailed));
    assert_eq!(unwrap(&t, &[0; 32], &ACCOUNT, &lock_pair.id, &lock_pair.kid, &wrap).err(), Some(Code::OpenFailed));
    assert_eq!(unwrap(&t, h.expose(), &[9; 32], &lock_pair.id, &lock_pair.kid, &wrap).err(), Some(Code::OpenFailed));
    assert_eq!(unwrap(&t, h.expose(), &ACCOUNT, &[9; 16], &lock_pair.kid, &wrap).err(), Some(Code::OpenFailed));
    assert_eq!(unwrap(&t, h.expose(), &ACCOUNT, &lock_pair.id, &[9; 16], &wrap).err(), Some(Code::OpenFailed));
    assert_eq!(unwrap(&t, h.expose(), &ACCOUNT, &lock_pair.id, &lock_pair.kid, &wrap[1..]).err(), Some(Code::InvalidObject));
    assert_eq!(unwrap(&t[1..], h.expose(), &ACCOUNT, &lock_pair.id, &lock_pair.kid, &wrap).err(), Some(Code::InvalidKey));
    let mut flipped = wrap.clone();
    flipped[20] ^= 1;
    assert_eq!(unwrap(&t, h.expose(), &ACCOUNT, &lock_pair.id, &lock_pair.kid, &flipped).err(), Some(Code::OpenFailed));
    let mut nonce = wrap.clone();
    nonce[0] ^= 1;
    assert_eq!(unwrap(&t, h.expose(), &ACCOUNT, &lock_pair.id, &lock_pair.kid, &nonce).err(), Some(Code::OpenFailed));
}

// The password's enrolment statement and its request to the key-release Worker (rules 305 to 307).

fn enrolling(op: lock::PwOp, seq: u64, request: Option<&[u8; 32]>) -> lock::Enrolling<'_> {
    lock::Enrolling { lock: &LOCK, kid: &KID, op, seq, generation: 1, request }
}

fn enrolment(device: &DevDevice, chain: &Chain, role: Role, enrolling: &lock::Enrolling<'_>) -> Result<Vec<u8>> {
    let members = lock::pw_members(chain.account(), &chain.head()?, device.id(), enrolling, T0, T0 + 60_000)?;
    device.sign(ObjectType::LockPw, &members, role, &mut Counter(52))
}

#[test]
fn a_password_statement_is_signed_by_a_presence_key_names_its_number_and_is_neither_an_opening_nor_a_move_in() {
    let (device, chain, activation) = world(60);
    let (now, request) = (T0 + 1000, [0x44; 32]);
    let set = enrolment(&device, &chain, Role::Passcode, &enrolling(lock::PwOp::Set, 1, Some(&request))).unwrap();
    let enrolled = lock::verify_pw(&chain, &set, now, Taken::Unproved, &LOCK, &KID, 1).unwrap();
    assert_eq!((enrolled.op, enrolled.seq, enrolled.generation, enrolled.request), (lock::PwOp::Set, 1, 1, Some(request)));
    let remove = enrolment(&device, &chain, Role::Passcode, &enrolling(lock::PwOp::Remove, 2, None)).unwrap();
    let removed = lock::verify_pw(&chain, &remove, now, Taken::Unproved, &LOCK, &KID, 2).unwrap();
    assert_eq!((removed.op, removed.request), (lock::PwOp::Remove, None));
    // A background key never signs one, and a statement is used once: its number is the next the verifier expects, no other.
    let background = enrolment(&device, &chain, Role::Background, &enrolling(lock::PwOp::Remove, 1, None)).unwrap();
    assert_eq!(lock::verify_pw(&chain, &background, now, Taken::Unproved, &LOCK, &KID, 1).err(), Some(Code::WrongKeyRole));
    assert_eq!(lock::verify_pw(&chain, &set, now, Taken::Unproved, &LOCK, &KID, 2).err(), Some(Code::WrongItem));
    assert_eq!(lock::verify_pw(&chain, &set, now, Taken::Unproved, &[9; 16], &KID, 1).err(), Some(Code::WrongItem));
    assert_eq!(lock::verify_pw(&chain, &set, now, Taken::Unproved, &LOCK, &[9; 16], 1).err(), Some(Code::KeyMismatch));
    assert_eq!(lock::verify_pw(&chain, &set, T0 + 60_000, Taken::Unproved, &LOCK, &KID, 1).err(), Some(Code::Expired));
    // It is its own type: an opening or a move in does not pass as one, nor the reverse.
    let open = opening(&device, &chain, &activation, Role::Passcode, T0, T0 + 1000).unwrap();
    assert_eq!(lock::verify_pw(&chain, &open, now, Taken::Unproved, &LOCK, &KID, 1).err(), Some(Code::WrongType));
    let put = putting(&device, &chain, Role::Passcode).unwrap();
    assert_eq!(lock::verify_pw(&chain, &put, now, Taken::Unproved, &LOCK, &KID, 1).err(), Some(Code::WrongType));
    assert_eq!(lock::verify_put(&chain, &set, now, Taken::Unproved, &names(&LOCK, &KID, &ITEMS)).err(), Some(Code::WrongType));
    // No passkey signs it, and a set without a request or a removal with one is not a statement.
    assert!(!ObjectType::LockPw.passkey_signs());
    assert!(lock::pw_members(chain.account(), &chain.head().unwrap(), device.id(), &enrolling(lock::PwOp::Set, 1, None), T0, T0 + 1).is_err());
    assert!(lock::pw_members(chain.account(), &chain.head().unwrap(), device.id(), &enrolling(lock::PwOp::Remove, 1, Some(&request)), T0, T0 + 1).is_err());
    assert!(lock::pw_members(chain.account(), &chain.head().unwrap(), device.id(), &enrolling(lock::PwOp::Remove, 0, None), T0, T0 + 1).is_err());
    assert!(
        lock::pw_members(chain.account(), &chain.head().unwrap(), device.id(), &enrolling(lock::PwOp::Remove, 1, None), T0, T0 + lock::WINDOW + 1).is_err()
    );
}

#[test]
fn the_workers_answer_for_a_password_needs_its_master_secret_and_opens_the_wrap_only_with_both_halves() {
    use crate::keyrelease::KeyRelease;
    let worker = KeyRelease::from_master(&[0x61; 32]).unwrap();
    let keys = worker.lock_keys().unwrap();
    let other = KeyRelease::from_master(&[0x62; 32]).unwrap();
    assert!(KeyRelease::from_secrets(&[1; 32], &[2; 32]).unwrap().lock_keys().is_err());
    let h = lock::password_hash("correct horse battery", &[7; 16]).unwrap();
    let request = lock::password_request(&keys.public(), &ACCOUNT, &LOCK, &KID, h.expose(), 1_700_000_000_123, &mut Counter(70)).unwrap();
    assert_eq!(request.sealed.len(), lock::PASSWORD_REQUEST_LEN);
    // The Worker opens it, computes t, and seals t to the one-time key; the device opens the answer.
    let ask = keys.open_request(&ACCOUNT, &LOCK, &KID, &request.sealed).unwrap();
    assert_eq!((ask.h.expose(), ask.at), (h.expose(), 1_700_000_000_123));
    let t = keys.answer_for(&ACCOUNT, &LOCK, &KID, ask.h.expose()).unwrap();
    let answer = lock::password_answer_seal(&ask.reply, &ACCOUNT, &LOCK, &KID, t.expose(), &mut Counter(71)).unwrap();
    assert_eq!(answer.len(), lock::PASSWORD_ANSWER_LEN);
    let opened = lock::password_answer_open(request.reply.expose(), &ACCOUNT, &LOCK, &KID, &answer).unwrap();
    assert_eq!(opened.expose(), t.expose());
    assert_eq!(lock::password_verifier(t.expose()), crate::hash::sha256(t.expose()));
    // The wrap opens with t and h, and with no guess at t from h alone.
    let wrap = lock::password_wrap(&[0x09; 32], opened.expose(), h.expose(), &ACCOUNT, &LOCK, &KID, &mut Counter(72)).unwrap();
    assert_eq!(lock::password_unwrap(opened.expose(), h.expose(), &ACCOUNT, &LOCK, &KID, &wrap).unwrap().expose(), &[0x09; 32]);
    let guessed = other.lock_keys().unwrap().answer_for(&ACCOUNT, &LOCK, &KID, h.expose()).unwrap();
    assert_ne!(guessed.expose(), t.expose());
    assert_eq!(lock::password_unwrap(guessed.expose(), h.expose(), &ACCOUNT, &LOCK, &KID, &wrap).err(), Some(Code::OpenFailed));
    // t is per account, lock, key id and h; another Worker's key can't open the request, nor another lock's request be tried here.
    assert_ne!(keys.answer_for(&ACCOUNT, &[8; 16], &KID, h.expose()).unwrap().expose(), t.expose());
    assert_ne!(keys.answer_for(&ACCOUNT, &LOCK, &[8; 16], h.expose()).unwrap().expose(), t.expose());
    assert_ne!(keys.answer_for(&[8; 32], &LOCK, &KID, h.expose()).unwrap().expose(), t.expose());
    assert_ne!(keys.answer_for(&ACCOUNT, &LOCK, &KID, &[0x55; 32]).unwrap().expose(), t.expose());
    assert_eq!(other.lock_keys().unwrap().open_request(&ACCOUNT, &LOCK, &KID, &request.sealed).err(), Some(Code::OpenFailed));
    assert_eq!(keys.open_request(&ACCOUNT, &[8; 16], &KID, &request.sealed).err(), Some(Code::OpenFailed));
    assert_eq!(keys.open_request(&ACCOUNT, &LOCK, &KID, &request.sealed[1..]).err(), Some(Code::InvalidObject));
    // An answer made for another request does not open, and the Worker's lock key is not its release key.
    let stranger = lock::password_request(&keys.public(), &ACCOUNT, &LOCK, &KID, h.expose(), 1, &mut Counter(73)).unwrap();
    assert_eq!(lock::password_answer_open(stranger.reply.expose(), &ACCOUNT, &LOCK, &KID, &answer).err(), Some(Code::OpenFailed));
    assert_ne!(keys.public(), worker.public_keys().unwrap().1);
}
