//! The vault and the fill seal as a device and the box's filler use them: the vault in a new account's genesis, added once to an older one
//! and carried on by the heads after it; logins and never-fill sites written and read; and a login sealed on a phone and opened in the box.

use alloc::format;
use alloc::string::String;
use alloc::vec::Vec;

use crate::cbor::{Map, Value};
use crate::chain::{Chain, Verifier};
use crate::dev::{DevDevice, EpochPlan};
use crate::error::Code;
use crate::fill::{self, Field, FillKey, Request};
use crate::object::{self, Change, Device, ObjectType, Role, entry_hash};
use crate::pair::{change_head_members, change_members};
use crate::test_support::{Counter, T0, plans, sign_any_head};
use crate::vault_items::{self, Record};

const LATER: u64 = T0 + 1_000;
const START: &str = "MDEyMzQ1Njc4OTo7PD0-Pw";
const PAGE: &str = "https://www.example.com";
const FRAME: &str = "https://login.example.com";

fn with_vault() -> Vec<EpochPlan> {
    let mut plans = plans();
    plans.push(EpochPlan { scope: String::from("vault"), epoch: 1, from: T0 });
    plans.sort_by(|a, b| a.scope.as_bytes().cmp(b.scope.as_bytes()));
    plans
}

fn texts(items: &[&str]) -> Value {
    Value::Array(items.iter().map(|item| Value::text(item)).collect())
}

fn login(password: &str) -> Map {
    Map::new().with("origins", texts(&[FRAME])).unwrap().with("password", Value::text(password)).unwrap()
}

fn account(chain_heads: &[&Vec<u8>]) -> Chain {
    Chain::verify(chain_heads, Verifier::Development, None).unwrap()
}

#[test]
fn a_new_accounts_genesis_holds_the_vault_and_its_device_writes_and_reads_logins() {
    let random = &mut Counter(0);
    let device = DevDevice::generate(random).unwrap();
    let genesis = device.genesis(T0, &with_vault(), random).unwrap();
    let chain = account(&[&genesis]);
    assert_eq!(vault_items::security(&chain), Ok(1));
    let root = device.root();

    let id = vault_items::new_id(random).unwrap();
    assert_eq!(id.len(), 22);
    let first = Record { kind: "login", id: &id, version: 1 };
    let contents = login("correct horse battery staple").with("username", Value::text("ana@example.com")).unwrap();
    let sealed = root.seal_vault(&chain, &first, &contents, LATER, random).unwrap();
    let item = root.open_vault(&chain, &first, None, &sealed).unwrap();
    assert_eq!(item.get("password").and_then(Value::as_text), Some("correct horse battery staple"));
    assert_eq!(item.get("account").and_then(Value::as_bytes), Some(chain.account().as_slice()));
    assert_eq!(item.get("at").and_then(Value::as_int), Some(i64::try_from(LATER).unwrap()));
    // Each seal draws a content key of its own, so the same item sealed again is another envelope.
    assert_ne!(root.seal_vault(&chain, &first, &contents, LATER, random).unwrap(), sealed);

    let second = Record { version: 2, ..first };
    let newer = root.seal_vault(&chain, &second, &contents, LATER, random).unwrap();
    assert!(root.open_vault(&chain, &second, Some(1), &newer).is_ok());
    assert_eq!(root.open_vault(&chain, &first, Some(2), &sealed).err(), Some(Code::StaleItem));
    assert_eq!(root.open_vault(&chain, &second, None, &sealed).err(), Some(Code::WrongContext));

    let site = vault_items::new_id(random).unwrap();
    let blocked = Record { kind: "never-fill", id: &site, version: 1 };
    let bank = Map::new().with("host", Value::text("bank.example.com")).unwrap();
    let sealed_site = root.seal_vault(&chain, &blocked, &bank, LATER, random).unwrap();
    assert_eq!(root.open_vault(&chain, &blocked, None, &sealed_site).unwrap().get("host").and_then(Value::as_text), Some("bank.example.com"));

    // What the place fills in is the core's alone, and an item the rules refuse is never sealed.
    let placed = login("x").with("version", Value::Int(3)).unwrap();
    assert_eq!(root.seal_vault(&chain, &first, &placed, LATER, random).err(), Some(Code::Internal));
    let http = Map::new().with("origins", texts(&["http://login.example.com"])).unwrap().with("password", Value::text("x")).unwrap();
    assert_eq!(root.seal_vault(&chain, &first, &http, LATER, random).err(), Some(Code::InvalidObject));
}

#[test]
fn an_older_account_adds_the_vault_once_and_the_heads_after_it_carry_it_on() {
    let random = &mut Counter(10);
    let device = DevDevice::generate(random).unwrap();
    let genesis = device.genesis(T0, &plans(), random).unwrap();
    let mut chain = account(&[&genesis]);
    assert_eq!(vault_items::security(&chain), Ok(0));
    let id = vault_items::new_id(random).unwrap();
    let record = Record { kind: "login", id: &id, version: 1 };
    // Before the vault is added there is nothing to seal to: the caller adds it first.
    assert_eq!(device.root().seal_vault(&chain, &record, &login("x"), LATER, random).err(), Some(Code::Internal));

    let added = device.root().vault_head(&chain, T0, LATER, random).unwrap();
    assert!(object::decode(ObjectType::Bundle, &added).unwrap().map.get("ext").and_then(Value::as_map).is_some_and(|ext| !ext.contains("change")));
    chain.extend(&added).unwrap();
    assert_eq!(vault_items::security(&chain), Ok(1));
    assert!(chain.epoch_entry("vault", 1).is_some());
    assert_eq!(chain.last().scopes.len(), 4);
    assert_eq!(device.root().vault_head(&chain, T0, LATER, random).err(), Some(Code::Internal));
    let sealed = device.root().seal_vault(&chain, &record, &login("x"), LATER, random).unwrap();
    assert!(device.root().open_vault(&chain, &record, None, &sealed).is_ok());

    // A device paired after the vault: the head adding it carries the security version on.
    let joining = DevDevice::generate(random).unwrap();
    let entry = Device::from_value(&joining.device_entry().unwrap()).unwrap();
    let members = change_members(&chain, Change::Add(entry_hash(&entry.to_value().unwrap()).unwrap()), LATER).unwrap();
    let statement = device.sign(ObjectType::DeviceChange, &members, Role::Passcode, random).unwrap();
    let paired = device.sign_head(&change_head_members(&chain, &statement, Some(&entry), LATER).unwrap(), random).unwrap();
    chain.extend(&paired).unwrap();
    assert_eq!(vault_items::security(&chain), Ok(1));

    // A head that leaves it out still extends the chain, which no verifier refuses for it; a device refuses its vault from then on.
    let next = chain.next_members(&chain.last().devices, &chain.last().scopes, Map::new(), LATER).unwrap();
    assert!(next.get("ext").and_then(Value::as_map).is_some_and(|ext| ext.get("vault") == Some(&Value::Int(1))));
    chain.extend(&sign_any_head(&device, &next.without(&["ext"]), random)).unwrap();
    assert_eq!(vault_items::security(&chain), Err(Code::VaultDowngrade));
    assert_eq!(device.root().open_vault(&chain, &record, None, &sealed).err(), Some(Code::VaultDowngrade));
}

#[test]
fn a_genesis_of_an_older_app_listing_a_vault_epoch_without_the_version_takes_the_version_alone() {
    let random = &mut Counter(20);
    let device = DevDevice::generate(random).unwrap();
    let genesis = device.genesis(T0, &with_vault(), random).unwrap();
    let body = object::decode(ObjectType::Bundle, &genesis).unwrap().map.without(&["v", "type", "ext"]);
    let older = sign_any_head(&device, &body, random);
    let mut chain = account(&[&older]);
    assert_eq!(vault_items::security(&chain), Ok(0));
    let added = device.root().vault_head(&chain, T0, LATER, random).unwrap();
    let listed = chain.last().scopes.clone();
    chain.extend(&added).unwrap();
    assert_eq!(chain.last().scopes, listed, "no second epoch of the vault");
    assert_eq!(vault_items::security(&chain), Ok(1));
}

fn fill_contents(kind: &str, exp: u64) -> Map {
    let members = Map::new().with("kind", Value::text(kind)).unwrap().with("origins", texts(&[FRAME])).unwrap().with("top", Value::text(PAGE)).unwrap();
    members.with("exp", Value::Int(i64::try_from(exp).unwrap())).unwrap()
}

#[test]
fn a_phone_seals_a_login_to_the_fillers_key_and_the_filler_opens_it_for_its_field_alone() {
    let random = &mut Counter(30);
    let key = FillKey::generate("run-7", START, random).unwrap();
    let checked = fill::check_key(key.object(), "run-7").unwrap();
    assert_eq!((&checked.id, &checked.kid, checked.start.as_str()), (key.id(), key.kid(), START));
    assert_eq!(fill::check_key(key.object(), "run-8").err(), Some(Code::WrongRun));
    assert_eq!(FillKey::generate("run 7", START, random).err(), Some(Code::InvalidObject));

    let made = [7u8; 16];
    let saved = fill_contents("login", T0 + 300_000).with("password", Value::text("correct horse")).unwrap();
    let saved = saved.with("username", Value::text("ana@example.com")).unwrap().with("item", Value::text("AAECAwQFBgcICQoLDA0ODw")).unwrap();
    let sealed = fill::seal(key.object(), "run-7", &made, &saved, T0, random).unwrap();
    let request = Request { fill: &made, field: Field::Password, origin: FRAME, top: PAGE, now: LATER };
    let filled = key.open(&request, &sealed).unwrap();
    assert_eq!(filled.kind, "login");
    assert_eq!(filled.password.as_deref().map(String::as_str), Some("correct horse"));
    assert_eq!(filled.username.as_deref().map(String::as_str), Some("ana@example.com"));
    assert_eq!(filled.item.as_deref(), Some("AAECAwQFBgcICQoLDA0ODw"));
    assert!(!format!("{filled:?}").contains("horse"), "what a seal held never shows in a debug print");

    assert_eq!(key.open(&Request { field: Field::Code, ..request }, &sealed).err(), Some(Code::WrongKind));
    assert_eq!(key.open(&Request { origin: "https://evil.example.com", ..request }, &sealed).err(), Some(Code::WrongOrigin));
    assert_eq!(key.open(&Request { now: T0 + 300_000, ..request }, &sealed).err(), Some(Code::Expired));
    assert_eq!(key.open(&Request { fill: &[8; 16], ..request }, &sealed).err(), Some(Code::WrongContext));
    let restarted = FillKey::generate("run-7", START, random).unwrap();
    assert_eq!(restarted.open(&request, &sealed).err(), Some(Code::WrongRecipient));

    // The device's own checks: an exp at or before its clock, or past ten minutes, and members only the maker writes.
    for exp in [T0, T0 + 600_001] {
        let late = fill_contents("login", exp).with("password", Value::text("x")).unwrap();
        assert_eq!(fill::seal(key.object(), "run-7", &made, &late, T0, random).err(), Some(Code::InvalidObject));
    }
    let padded = saved.clone().with("pad", Value::bytes(&[0])).unwrap();
    assert_eq!(fill::seal(key.object(), "run-7", &made, &padded, T0, random).err(), Some(Code::Internal));
    let code = fill_contents("code", T0 + 60_000).with("code", Value::text("482913")).unwrap();
    let filled = key.open(&Request { field: Field::Code, ..request }, &fill::seal(key.object(), "run-7", &made, &code, T0, random).unwrap()).unwrap();
    assert_eq!((filled.kind, filled.code.as_deref().map(String::as_str)), ("code", Some("482913")));
}

/// A dev device whose new account holds the vault, its chain, and a login it saved with every member, as version 1 of its record.
fn saved_login(random: &mut Counter) -> (DevDevice, Chain, String, Vec<u8>) {
    let device = DevDevice::generate(random).unwrap();
    let chain = account(&[&device.genesis(T0, &with_vault(), random).unwrap()]);
    let id = vault_items::new_id(random).unwrap();
    let contents = login("correct horse battery staple")
        .with("username", Value::text("ana@example.com"))
        .unwrap()
        .with("title", Value::text("Example"))
        .unwrap()
        .with("note", Value::text("the recovery codes are in the safe"))
        .unwrap()
        .with("allow", Value::text("site"))
        .unwrap();
    let sealed = device.root().seal_vault(&chain, &Record { kind: "login", id: &id, version: 1 }, &contents, LATER, random).unwrap();
    (device, chain, id, sealed)
}

#[test]
fn a_logins_labels_hold_no_password_or_note_and_a_never_fill_site_is_whole() {
    let random = &mut Counter(50);
    let (device, chain, id, sealed) = saved_login(random);
    let record = Record { kind: "login", id: &id, version: 1 };
    let labels = device.root().open_vault_labels(&chain, &record, None, &sealed).unwrap();
    assert_eq!(labels.keys().collect::<Vec<_>>(), ["at", "item", "kind", "title", "origins", "version", "username", "has_password"]);
    assert_eq!(labels.get("username").and_then(Value::as_text), Some("ana@example.com"));
    let shown = format!("{labels:?}");
    assert!(!shown.contains("horse") && !shown.contains("safe"), "neither the password nor the note is a label");
    // It opens as `open_vault` does, with its refusals in their order.
    assert_eq!(device.root().open_vault_labels(&chain, &record, Some(2), &sealed).err(), Some(Code::StaleItem));
    assert_eq!(device.root().open_vault_labels(&chain, &Record { version: 2, ..record }, None, &sealed).err(), Some(Code::WrongContext));

    let site = vault_items::new_id(random).unwrap();
    let blocked = Record { kind: "never-fill", id: &site, version: 1 };
    let bank = device.root().seal_vault(&chain, &blocked, &Map::new().with("host", Value::text("bank.example.com")).unwrap(), LATER, random).unwrap();
    let whole = device.root().open_vault(&chain, &blocked, None, &bank).unwrap();
    assert_eq!(device.root().open_vault_labels(&chain, &blocked, None, &bank).unwrap(), whole);
}

#[test]
fn a_logins_labels_with_its_allowance_add_allow_alone() {
    let random = &mut Counter(55);
    let (device, chain, id, sealed) = saved_login(random);
    let record = Record { kind: "login", id: &id, version: 1 };
    let labels = device.root().open_login_labels(&chain, &record, None, &sealed).unwrap();
    assert_eq!(labels.keys().collect::<Vec<_>>(), ["at", "item", "kind", "allow", "title", "origins", "version", "username", "has_password"]);
    assert_eq!(labels.get("allow").and_then(Value::as_text), Some("site"));
    let shown = format!("{labels:?}");
    assert!(!shown.contains("horse") && !shown.contains("safe"), "neither the password nor the note is a label");
    assert_eq!(device.root().open_login_labels(&chain, &record, Some(2), &sealed).err(), Some(Code::StaleItem));

    let plain = vault_items::new_id(random).unwrap();
    let place = Record { kind: "login", id: &plain, version: 1 };
    let sealed = device.root().seal_vault(&chain, &place, &login("correct horse battery staple"), LATER, random).unwrap();
    assert_eq!(device.root().open_login_labels(&chain, &place, None, &sealed), device.root().open_vault_labels(&chain, &place, None, &sealed));
}

#[test]
fn a_saved_login_is_sealed_from_its_record_for_the_request_alone_and_only_the_seal_leaves() {
    let random = &mut Counter(60);
    let (device, chain, id, sealed) = saved_login(random);
    let key = FillKey::generate("run-7", START, random).unwrap();
    let made = [7u8; 16];
    let target = fill::Target { key: key.object(), run: "run-7", fill: &made, field: Field::Password, origin: FRAME, top: PAGE, exp: T0 + 300_000, now: T0 };
    let served = vault_items::ServedLogin { id: &id, version: 1, seen: Some(1), envelope: &sealed };
    let seal = device.root().seal_vault_fill(&chain, &served, &target, random).unwrap();
    let filled = key.open(&Request { fill: &made, field: Field::Password, origin: FRAME, top: PAGE, now: LATER }, &seal).unwrap();
    assert_eq!(filled.password.as_deref().map(String::as_str), Some("correct horse battery staple"));
    assert_eq!(filled.username.as_deref().map(String::as_str), Some("ana@example.com"));
    assert_eq!(filled.item.as_deref(), Some(id.as_str()));
    // As `seal_fill` seals a login of the same size: the padding hides where it came from.
    let typed = fill_contents("login", T0 + 300_000).with("password", Value::text("x")).unwrap();
    assert_eq!(seal.len(), fill::seal(key.object(), "run-7", &made, &typed, T0, random).unwrap().len());

    let refused = |target: &fill::Target<'_>, served: &vault_items::ServedLogin<'_>, random: &mut Counter| {
        device.root().seal_vault_fill(&chain, served, target, random).err()
    };
    assert_eq!(refused(&fill::Target { run: "run-8", ..target }, &served, random), Some(Code::WrongRun));
    assert_eq!(refused(&fill::Target { field: Field::Code, ..target }, &served, random), Some(Code::WrongKind));
    for exp in [T0, T0 + 600_001] {
        assert_eq!(refused(&fill::Target { exp, ..target }, &served, random), Some(Code::InvalidObject));
    }
    assert!(device.root().seal_vault_fill(&chain, &served, &fill::Target { exp: T0 + 600_000, ..target }, random).is_ok());
    assert_eq!(refused(&target, &vault_items::ServedLogin { seen: Some(2), ..served }, random), Some(Code::StaleItem));
    assert_eq!(refused(&fill::Target { origin: "https://accounts.example.com", ..target }, &served, random), Some(Code::WrongOrigin));
    assert_eq!(refused(&fill::Target { top: "http://www.example.com", ..target }, &served, random), Some(Code::InvalidObject));
    // A never-fill record never opens as a login: its context names its kind.
    let site = vault_items::new_id(random).unwrap();
    let bank = Map::new().with("host", Value::text("bank.example.com")).unwrap();
    let blocked = device.root().seal_vault(&chain, &Record { kind: "never-fill", id: &site, version: 1 }, &bank, LATER, random).unwrap();
    assert_eq!(refused(&target, &vault_items::ServedLogin { id: &site, version: 1, seen: None, envelope: &blocked }, random), Some(Code::WrongContext));
    // What the core holds of the login while it seals shows nothing of it in a debug print.
    let opened = device.root().open_vault(&chain, &served.place(), None, &sealed).unwrap();
    let login = vault_items::SavedLogin::of(opened).unwrap();
    assert!(!format!("{login:?}").contains("horse"));
    assert_eq!(
        vault_items::SavedLogin::of(device.root().open_vault(&chain, &Record { kind: "never-fill", id: &site, version: 1 }, None, &blocked).unwrap()).err(),
        Some(Code::Internal)
    );
}

/// Hosts that read as the login's own but aren't: a trailing dot, the login's domain spelt with a Cyrillic a (U+0430) as punycode writes it and as
/// Unicode does, and another case. None is the login's origin byte for byte, and none is a page of its login site (rule 181).
const LOOKALIKES: [&str; 6] = [
    "https://login.example.com.",
    "https://example.com.",
    "https://login.xn--exmple-4nf.com",
    "https://xn--exmple-4nf.com",
    "https://login.ex\u{430}mple.com",
    "https://Login.example.com",
];

#[test]
fn a_lookalike_of_the_logins_host_gets_no_seal_from_the_device_and_opens_no_seal_in_the_filler() {
    let random = &mut Counter(65);
    let (device, chain, id, sealed) = saved_login(random);
    let key = FillKey::generate("run-7", START, random).unwrap();
    let made = [7u8; 16];
    let target = fill::Target { key: key.object(), run: "run-7", fill: &made, field: Field::Password, origin: FRAME, top: PAGE, exp: T0 + 300_000, now: T0 };
    let served = vault_items::ServedLogin { id: &id, version: 1, seen: Some(1), envelope: &sealed };
    let seal = device.root().seal_login_fill(&chain, &served, &target, random).unwrap();
    let request = Request { fill: &made, field: Field::Password, origin: FRAME, top: PAGE, now: LATER };
    assert!(key.open(&request, &seal).is_ok());
    for lookalike in LOOKALIKES {
        // The device: neither the exact call (rule 143) nor the one that takes in the login's site (rule 183) seals for it.
        let there = fill::Target { origin: lookalike, ..target };
        assert_eq!(device.root().seal_vault_fill(&chain, &served, &there, random).err(), Some(Code::WrongOrigin), "{lookalike}");
        assert_eq!(device.root().seal_login_fill(&chain, &served, &there, random).err(), Some(Code::WrongOrigin), "{lookalike}");
        // The filler: a seal for the login's frame doesn't open in a frame at the lookalike, nor under a page at one (rule 128).
        assert_eq!(key.open(&Request { origin: lookalike, ..request }, &seal).err(), Some(Code::WrongOrigin), "{lookalike}");
        assert_eq!(key.open(&Request { top: lookalike, ..request }, &seal).err(), Some(Code::WrongOrigin), "{lookalike}");
    }
}

#[test]
fn a_fill_seal_over_16400_bytes_is_refused_before_it_is_read() {
    let random = &mut Counter(70);
    let key = FillKey::generate("run-7", START, random).unwrap();
    let made = [7u8; 16];
    let contents = fill_contents("login", T0 + 60_000).with("password", Value::text("x")).unwrap();
    let mut sealed = fill::seal(key.object(), "run-7", &made, &contents, T0, random).unwrap();
    let request = Request { fill: &made, field: Field::Password, origin: FRAME, top: PAGE, now: LATER };
    sealed.resize(object::FILL_SEAL_LIMIT, 0);
    assert_eq!(key.open(&request, &sealed).err(), Some(Code::OpenFailed));
    sealed.push(0);
    assert_eq!(key.open(&request, &sealed).err(), Some(Code::TooLarge));
}

#[test]
fn a_device_signs_no_head_that_lists_a_vault_epoch_without_its_security_version() {
    let random = &mut Counter(80);
    let device = DevDevice::generate(random).unwrap();
    let genesis = device.genesis(T0, &with_vault(), random).unwrap();
    let mut chain = account(&[&genesis]);
    let next = chain.next_members(&chain.last().devices, &chain.last().scopes, Map::new(), LATER).unwrap();
    assert!(device.sign_head(&next, random).is_ok(), "the security version carried on");
    assert_eq!(device.sign_head(&next.without(&["ext"]), random).err(), Some(Code::Internal));
    for vault in [Value::Int(0), Value::text("1"), Value::Int(4_294_967_296)] {
        let members = next.without(&["ext"]).with("ext", Value::Map(Map::new().with("vault", vault).unwrap())).unwrap();
        assert_eq!(device.sign_head(&members, random).err(), Some(Code::Internal), "a vault that isn't a security version");
    }
    let without_vault: Vec<_> = chain.last().scopes.iter().filter(|entry| entry.scope != "vault").cloned().collect();
    assert!(device.sign_head(&chain.next_members(&chain.last().devices, &without_vault, Map::new(), LATER).unwrap(), random).is_ok());

    // A chain an older device left listing the vault's epoch without the version: no head lists it until the vault is added.
    let body = object::decode(ObjectType::Bundle, &genesis).unwrap().map.without(&["v", "type", "ext"]);
    let mut older = account(&[&sign_any_head(&device, &body, random)]);
    let joining = DevDevice::generate(random).unwrap();
    let entry = Device::from_value(&joining.device_entry().unwrap()).unwrap();
    let statement = |chain: &Chain, random: &mut Counter| {
        let members = change_members(chain, Change::Add(entry_hash(&entry.to_value().unwrap()).unwrap()), LATER).unwrap();
        device.sign(ObjectType::DeviceChange, &members, Role::Passcode, random).unwrap()
    };
    let unmarked = change_head_members(&older, &statement(&older, random), Some(&entry), LATER).unwrap();
    assert_eq!(device.sign_head(&unmarked, random).err(), Some(Code::Internal));
    older.extend(&device.root().vault_head(&older, T0, LATER, random).unwrap()).unwrap();
    let marked = change_head_members(&older, &statement(&older, random), Some(&entry), LATER).unwrap();
    older.extend(&device.sign_head(&marked, random).unwrap()).unwrap();
    assert_eq!(vault_items::security(&older), Ok(1));
    chain.extend(&device.sign_head(&next, random).unwrap()).unwrap();
    assert_eq!(vault_items::security(&chain), Ok(1));
}

#[test]
fn a_saved_login_and_a_typed_one_seal_to_the_same_size() {
    let random = &mut Counter(40);
    let key = FillKey::generate("run-7", START, random).unwrap();
    let saved = fill_contents("login", T0 + 60_000).with("password", Value::text("a much longer saved password, 40 chars")).unwrap();
    let saved = saved.with("username", Value::text("ana@example.com")).unwrap().with("item", Value::text("AAECAwQFBgcICQoLDA0ODw")).unwrap();
    let typed = fill_contents("login", T0 + 60_000).with("password", Value::text("short")).unwrap();
    let code = fill_contents("code", T0 + 60_000).with("code", Value::text("4829")).unwrap();
    let lengths: Vec<usize> =
        [saved, typed, code].iter().map(|contents| fill::seal(key.object(), "run-7", &[7; 16], contents, T0, random).unwrap().len()).collect();
    assert!(lengths.windows(2).all(|pair| pair[0] == pair[1]), "{lengths:?}");
}

#[test]
fn a_login_with_no_password_seals_opens_lists_and_fills_its_username_alone() {
    let random = &mut Counter(90);
    let device = DevDevice::generate(random).unwrap();
    let chain = account(&[&device.genesis(T0, &with_vault(), random).unwrap()]);
    let id = vault_items::new_id(random).unwrap();
    let record = Record { kind: "login", id: &id, version: 1 };
    let none = Map::new().with("origins", texts(&[FRAME])).unwrap().with("username", Value::text("ana@example.com")).unwrap();
    let sealed = device.root().seal_vault(&chain, &record, &none, LATER, random).unwrap();
    let opened = device.root().open_vault(&chain, &record, None, &sealed).unwrap();
    assert!(opened.get("password").is_none());
    let labels = device.root().open_vault_labels(&chain, &record, None, &sealed).unwrap();
    assert_eq!(labels.get("username").and_then(Value::as_text), Some("ana@example.com"));

    let key = FillKey::generate("run-7", START, random).unwrap();
    let made = [7u8; 16];
    let target = fill::Target { key: key.object(), run: "run-7", fill: &made, field: Field::Password, origin: FRAME, top: PAGE, exp: T0 + 300_000, now: T0 };
    let served = vault_items::ServedLogin { id: &id, version: 1, seen: Some(1), envelope: &sealed };
    let seal = device.root().seal_vault_fill(&chain, &served, &target, random).unwrap();
    let filled = key.open(&Request { fill: &made, field: Field::Password, origin: FRAME, top: PAGE, now: LATER }, &seal).unwrap();
    assert_eq!(filled.username.as_deref().map(String::as_str), Some("ana@example.com"));
    assert!(filled.password.is_none(), "there is no password to type");
    // The seal is as long as a login's with a password: the padding hides which it is.
    let typed = fill_contents("login", T0 + 300_000).with("password", Value::text("x")).unwrap();
    assert_eq!(seal.len(), fill::seal(key.object(), "run-7", &made, &typed, T0, random).unwrap().len());

    // A login holds a username, a password or both: neither is no login.
    let nothing = Map::new().with("origins", texts(&[FRAME])).unwrap();
    assert_eq!(device.root().seal_vault(&chain, &record, &nothing, LATER, random).err(), Some(Code::InvalidObject));
    let empty_fill = fill_contents("login", T0 + 60_000);
    assert_eq!(fill::seal(key.object(), "run-7", &made, &empty_fill, T0, random).err(), Some(Code::InvalidObject));
}

#[test]
fn a_login_says_how_it_signs_in_and_its_labels_carry_it() {
    let random = &mut Counter(95);
    let device = DevDevice::generate(random).unwrap();
    let chain = account(&[&device.genesis(T0, &with_vault(), random).unwrap()]);
    let seal = |contents: &Map, random: &mut Counter| {
        let id = vault_items::new_id(random).unwrap();
        let record = Record { kind: "login", id: &id, version: 1 };
        device.root().seal_vault(&chain, &record, contents, LATER, random).map(|sealed| (id.clone(), sealed))
    };
    let base = Map::new().with("origins", texts(&[FRAME])).unwrap().with("username", Value::text("ana@example.com")).unwrap();
    let google = base.clone().with("method", Value::text("social")).unwrap().with("provider", Value::text("Google")).unwrap();
    let (id, sealed) = seal(&google, random).unwrap();
    let labels = device.root().open_vault_labels(&chain, &Record { kind: "login", id: &id, version: 1 }, None, &sealed).unwrap();
    assert_eq!(labels.get("method").and_then(Value::as_text), Some("social"));
    assert_eq!(labels.get("provider").and_then(Value::as_text), Some("Google"));
    // `has_password` is the label a screen shows a passwordless login by: true exactly when the item holds a password, and never the password itself
    assert_eq!(labels.get("has_password"), Some(&Value::Bool(false)));
    let kept = base.clone().with("password", Value::text("correct horse battery")).unwrap();
    let (kept_id, kept_sealed) = seal(&kept, random).unwrap();
    let kept_labels = device.root().open_vault_labels(&chain, &Record { kind: "login", id: &kept_id, version: 1 }, None, &kept_sealed).unwrap();
    assert_eq!(kept_labels.get("has_password"), Some(&Value::Bool(true)));
    assert!(kept_labels.get("password").is_none(), "the password is never a label");
    for method in ["email", "passkey"] {
        assert!(seal(&base.clone().with("method", Value::text(method)).unwrap(), random).is_ok(), "{method}");
    }
    let refused = |contents: Map, random: &mut Counter| seal(&contents, random).err();
    let with = |name: &str, value: &str| base.clone().with(name, Value::text(value)).unwrap();
    assert_eq!(refused(with("method", "sms"), random), Some(Code::InvalidObject));
    assert_eq!(refused(with("method", "password"), random), Some(Code::InvalidObject), "a password login is one with no method");
    assert_eq!(refused(with("provider", "Google"), random), Some(Code::InvalidObject), "a provider needs the social method");
    assert_eq!(refused(with("method", "email").with("provider", Value::text("Google")).unwrap(), random), Some(Code::InvalidObject));
    let social = |provider: &str| base.clone().with("method", Value::text("social")).unwrap().with("provider", Value::text(provider)).unwrap();
    assert_eq!(refused(social(&"p".repeat(41)), random), Some(Code::InvalidObject));
    assert_eq!(refused(social(""), random), Some(Code::InvalidObject));
    assert!(seal(&social(&"p".repeat(40)), random).is_ok());
}
