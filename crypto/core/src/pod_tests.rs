//! A login's pod copy as a device makes it and the person's Durable Object fills from it (crypto objects spec, rules 299 to 301), end to end with
//! the keys a device and an intent really give: the copy made from the vault record alone, the scope `logins` opened and sealed by no general call,
//! and the fill refused wherever the person's own never-fill list, the page, the account or the held keys say so.

use alloc::string::String;
use alloc::vec::Vec;

use crate::cbor::{Map, Value};
use crate::chain::{Chain, Verifier};
use crate::check::ScopeEpoch;
use crate::dev::{DevDevice, EpochPlan};
use crate::envelope::Authentication;
use crate::error::Code;
use crate::fill::{Field, FillKey, Request};
use crate::keyring::{Keyring, Source};
use crate::keys::Activation;
use crate::object::{ObjectType, Role};
use crate::pod::{self, Stored};
use crate::random::Random;
use crate::root::Root;
use crate::test_support::{Counter, T0, plans};
use crate::unlock_log::record_context;
use crate::vault_items::{self, Record, ServedLogin};
use crate::verify;

const NOW: u64 = T0 + 60_000;
const START: &str = "MDEyMzQ1Njc4OTo7PD0-Pw";
const PAGE: &str = "https://www.example.com";
const FRAME: &str = "https://login.example.com";
const PASSWORD: &str = "correct horse battery staple";

/// An account that keeps a vault and the scope `logins`, from [`T0`].
fn account(device: &DevDevice, random: &mut Counter) -> Chain {
    let mut kept = plans();
    for scope in ["vault", "logins"] {
        kept.push(EpochPlan { scope: String::from(scope), epoch: 1, from: T0 });
    }
    kept.sort_by(|a, b| a.scope.as_bytes().cmp(b.scope.as_bytes()));
    Chain::verify(&[&device.genesis(T0, &kept, random).unwrap()], Verifier::Development, None).unwrap()
}

/// A login of the origins `origins`, whose `ext` is `ext`, sealed as the vault record `id` at version 1.
fn login(root: &Root, chain: &Chain, id: &str, origins: &[&str], ext: Option<Map>, random: &mut Counter) -> Vec<u8> {
    let mut contents = Map::new()
        .with("origins", Value::Array(origins.iter().map(|origin| Value::text(origin)).collect()))
        .unwrap()
        .with("username", Value::text("ana@example.com"))
        .unwrap()
        .with("password", Value::text(PASSWORD))
        .unwrap();
    if let Some(ext) = ext {
        contents.insert("ext", Value::Map(ext)).unwrap();
    }
    root.seal_vault(chain, &Record { kind: "login", id, version: 1 }, &contents, NOW, random).unwrap()
}

fn fills(value: &str) -> Map {
    Map::new().with("fills", Value::text(value)).unwrap()
}

/// A sub-intent of the device's naming the scope `scope` alone, as an activation takes it, and its keys sealed to `activation`.
fn keys_for(device: &DevDevice, chain: &Chain, activation: &Activation, scope: &str, random: &mut dyn Random) -> Keyring {
    let mut nonce = [0u8; 16];
    random.fill(&mut nonce).unwrap();
    let members = Map::new()
        .with("kind", Value::text("sub"))
        .unwrap()
        .with("account", Value::bytes(chain.account()))
        .unwrap()
        .with("bundle", Value::bytes(&chain.head().unwrap()))
        .unwrap()
        .with("scopes", Value::Array(Vec::from([ScopeEpoch { scope: String::from(scope), epoch: 1 }.to_value().unwrap()])))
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
        .unwrap()
        .with("parent", Value::bytes(&[7u8; 32]))
        .unwrap();
    let intent = device.sign(ObjectType::Intent, &members, Role::Background, random).unwrap();
    let sealed = device.seal_intent_keys(activation.key_object(), &intent, random).unwrap();
    let (verified, keys) = verify::open_intent_keys(chain, &intent, NOW, activation, &sealed).unwrap();
    let mut keyring = Keyring::default();
    keyring.add(keys, &Source::of(&verified.id, &verified.body, None, None).unwrap()).unwrap();
    keyring
}

struct Fixture {
    device: DevDevice,
    chain: Chain,
    id: String,
    vault: Vec<u8>,
    pod: Vec<u8>,
    key: FillKey,
    keyring: Keyring,
}

fn fixture(random: &mut Counter, origins: &[&str], never: &[&str]) -> Fixture {
    fixture_filed(random, origins, never, &["example.com"])
}

fn fixture_filed(random: &mut Counter, origins: &[&str], never: &[&str], filed: &[&str]) -> Fixture {
    let device = DevDevice::generate(random).unwrap();
    let chain = account(&device, random);
    let root = device.root();
    let id = vault_items::new_id(random).unwrap();
    let vault = login(root, &chain, &id, origins, Some(fills("own")), random);
    let served = ServedLogin { id: &id, version: 1, seen: None, envelope: &vault };
    let (pod, domains) = root.seal_pod_login(&chain, &served, never, NOW, random).unwrap();
    assert_eq!(domains, filed);
    let activation = Activation::generate(random).unwrap();
    let keyring = keys_for(&device, &chain, &activation, "logins", random);
    let key = FillKey::generate("run-1", START, random).unwrap();
    Fixture { device, chain, id, vault, pod, key, keyring }
}

fn request<'a>(fixture: &'a Fixture, fill: &'a [u8; 16], origin: &'a str, top: &'a str) -> pod::Request<'a> {
    pod::Request { key: fixture.key.object(), run: "run-1", fill, origin, top, expires: NOW + 120_000, now: NOW }
}

fn stored(fixture: &Fixture) -> Stored<'_> {
    Stored { item: &fixture.id, version: 1, sealed: &fixture.pod }
}

#[test]
fn a_login_that_says_own_is_filled_from_its_pod_copy_while_the_scope_is_held_and_the_password_stays_in_the_core() {
    let random = &mut Counter(31_000);
    let f = fixture(random, &[FRAME], &[]);
    let fill = [5u8; 16];
    let sealed = f.keyring.seal_pod_fill(&f.chain, &stored(&f), &request(&f, &fill, FRAME, PAGE), random).unwrap();
    let opened = f.key.open(&Request { fill: &fill, field: Field::Password, origin: FRAME, top: PAGE, now: NOW + 1 }, &sealed).unwrap();
    assert_eq!(opened.password.as_deref().map(String::as_str), Some(PASSWORD));
    assert_eq!(opened.username.as_deref().map(String::as_str), Some("ana@example.com"));
    assert_eq!(opened.item.as_deref(), Some(f.id.as_str()));
    // The fill ends with the request, not ten minutes on.
    let late = Request { fill: &fill, field: Field::Password, origin: FRAME, top: PAGE, now: NOW + 120_000 };
    assert_eq!(f.key.open(&late, &sealed).err(), Some(Code::Expired));
    // Another page of the login's site it doesn't name is a device's to ask about once and write in: the pod seals only the login's own pages
    // (rule 301, step 5, change allow-origin-site-once).
    let other = request(&f, &fill, "https://accounts.example.com", PAGE);
    assert_eq!(f.keyring.seal_pod_fill(&f.chain, &stored(&f), &other, random).err(), Some(Code::WrongOrigin));
}

#[test]
fn the_pod_seals_a_copys_own_origins_and_their_www_twins_on_the_same_port_alone() {
    let random = &mut Counter(32_000);
    let f = fixture(random, &["https://login.example.com:8443", "https://www.example.com"], &[]);
    let fill = [7u8; 16];
    let ask = |f: &Fixture, origin: &str, top: &str, random: &mut Counter| {
        f.keyring.seal_pod_fill(&f.chain, &stored(f), &request(f, &fill, origin, top), random).err()
    };
    // Its own origins, and the same host apart from one leading `www.`, either way round, on the same port.
    assert_eq!(ask(&f, "https://www.example.com", PAGE, random), None);
    assert_eq!(ask(&f, "https://example.com", "https://example.com", random), None);
    assert_eq!(ask(&f, "https://login.example.com:8443", PAGE, random), None);
    assert_eq!(ask(&f, "https://www.login.example.com:8443", PAGE, random), None);
    // Any other page of the site, on a port it names or not, waits for a device.
    for origin in [
        "https://login.example.com",
        "https://accounts.example.com",
        "https://a.b.example.com",
        "https://www2.example.com",
        "https://www.www.example.com",
        "https://wwwexample.com",
        "https://accounts.example.com:8443",
        "https://example.com:8443",
    ] {
        assert_eq!(ask(&f, origin, PAGE, random), Some(Code::WrongOrigin), "{origin}");
    }
}

#[test]
fn no_general_call_opens_or_seals_the_scope_logins_and_the_copy_is_no_vault_record() {
    let random = &mut Counter(31_100);
    let f = fixture(random, &[FRAME], &[]);
    let ctx = record_context("logins", "pod-login", &f.id, 1).unwrap();
    let root = f.device.root();
    // The device that made the copy can't read it back, nor write another by hand.
    assert_eq!(root.open(&f.chain, "logins", &ctx, &f.pod, Authentication::Required).err(), Some(Code::Internal));
    assert_eq!(root.seal(&f.chain, "logins", &ctx, b"x", NOW, random).err(), Some(Code::Internal));
    // Nor does the Durable Object's keyring, which holds the secret.
    assert_eq!(f.keyring.open(&f.chain, "logins", &ctx, &f.pod, NOW).err(), Some(Code::Internal));
    assert_eq!(f.keyring.seal(&f.chain, "logins", &ctx, b"x", NOW, random).err(), Some(Code::Internal));
    assert_eq!(f.keyring.rewrap(&f.chain, "logins", &ctx, &f.pod, NOW, random).err(), Some(Code::Internal));
    assert_eq!(f.keyring.seal_waiting(&f.chain, "logins", &ctx, &f.pod, NOW, random).err(), Some(Code::Internal));
    // The copy is no vault record: opened as one it is sealed to another scope.
    let as_vault = Record { kind: "login", id: &f.id, version: 1 };
    assert_eq!(root.open_vault(&f.chain, &as_vault, None, &f.pod).err(), Some(Code::WrongRecipient));
    // And the vault record is no copy.
    let as_copy = Stored { item: &f.id, version: 1, sealed: &f.vault };
    let fill = [5u8; 16];
    assert_eq!(f.keyring.seal_pod_fill(&f.chain, &as_copy, &request(&f, &fill, FRAME, PAGE), random).err(), Some(Code::WrongRecipient));
}

#[test]
fn only_a_login_that_says_own_has_a_copy_and_a_copy_is_made_with_the_never_fill_hosts_of_its_domain() {
    let random = &mut Counter(31_200);
    let device = DevDevice::generate(random).unwrap();
    let chain = account(&device, random);
    let root = device.root();
    let id = vault_items::new_id(random).unwrap();
    for ext in [Some(fills("ask")), None, Some(Map::new().with("note", Value::Int(1)).unwrap())] {
        let vault = login(root, &chain, &id, &[FRAME], ext, random);
        let served = ServedLogin { id: &id, version: 1, seen: None, envelope: &vault };
        assert_eq!(root.seal_pod_login(&chain, &served, &[], NOW, random).err(), Some(Code::NotOwn));
    }
    let vault = login(root, &chain, &id, &[FRAME], Some(fills("own")), random);
    let served = ServedLogin { id: &id, version: 1, seen: None, envelope: &vault };
    assert_eq!(root.seal_pod_login(&chain, &served, &["Bad.example"], NOW, random).err(), Some(Code::InvalidObject));
    let many: Vec<String> = (0..65).map(|n| alloc::format!("a{n}.example.com")).collect();
    let many: Vec<&str> = many.iter().map(String::as_str).collect();
    assert_eq!(root.seal_pod_login(&chain, &served, &many, NOW, random).err(), Some(Code::TooLarge));
    // A chain that lists no `logins` has no epoch to seal to.
    let bare = Chain::verify(&[&device.genesis(T0, &plans(), random).unwrap()], Verifier::Development, None).unwrap();
    let other = login(root, &chain, &id, &[FRAME], Some(fills("own")), random);
    let served = ServedLogin { id: &id, version: 1, seen: None, envelope: &other };
    assert!(root.seal_pod_login(&bare, &served, &[], NOW, random).is_err());
}

#[test]
fn the_fill_is_refused_where_the_person_never_fills_on_another_domain_and_without_the_keys() {
    let random = &mut Counter(31_300);
    let f = fixture(random, &[FRAME], &["pay.example.com", "bank.example"]);
    let fill = [5u8; 16];
    let ask = |f: &Fixture, origin: &str, top: &str, random: &mut Counter| {
        f.keyring.seal_pod_fill(&f.chain, &stored(f), &request(f, &fill, origin, top), random).err()
    };
    assert_eq!(ask(&f, "https://pay.example.com", PAGE, random), Some(Code::NeverFill));
    assert_eq!(ask(&f, "https://a.pay.example.com", PAGE, random), Some(Code::NeverFill));
    assert_eq!(ask(&f, FRAME, "https://pay.example.com", random), Some(Code::NeverFill));
    assert_eq!(ask(&f, FRAME, "https://evil.example.org", random), Some(Code::WrongOrigin));
    assert_eq!(ask(&f, "https://login.example.net", "https://login.example.net", random), Some(Code::WrongOrigin));
    assert_eq!(ask(&f, "https://accounts.example.com:8443", PAGE, random), Some(Code::WrongOrigin));
    assert_eq!(ask(&f, "http://login.example.com", PAGE, random), Some(Code::InvalidObject));
    // A request that has run out.
    let spent = pod::Request { expires: NOW, ..request(&f, &fill, FRAME, PAGE) };
    assert_eq!(f.keyring.seal_pod_fill(&f.chain, &stored(&f), &spent, random).err(), Some(Code::Expired));
    // Another run's fill key.
    let other_run = pod::Request { run: "run-2", ..request(&f, &fill, FRAME, PAGE) };
    assert_eq!(f.keyring.seal_pod_fill(&f.chain, &stored(&f), &other_run, random).err(), Some(Code::WrongRun));
    // Another version than the copy was made as: its context names the version.
    let moved = Stored { version: 2, ..stored(&f) };
    assert_eq!(f.keyring.seal_pod_fill(&f.chain, &moved, &request(&f, &fill, FRAME, PAGE), random).err(), Some(Code::WrongContext));
    // A keyring that holds other scopes, or none, can't open it.
    let activation = Activation::generate(random).unwrap();
    let profile_only = keys_for(&f.device, &f.chain, &activation, "files", random);
    assert_eq!(profile_only.seal_pod_fill(&f.chain, &stored(&f), &request(&f, &fill, FRAME, PAGE), random).err(), Some(Code::WrongRecipient));
    assert_eq!(Keyring::default().seal_pod_fill(&f.chain, &stored(&f), &request(&f, &fill, FRAME, PAGE), random).err(), Some(Code::WrongRecipient));
}

#[test]
fn a_copy_on_a_shared_host_fills_no_other_customers_host_nor_its_own_form_on_another_customers_page() {
    let random = &mut Counter(31_900);
    // Filed under the registrable domain as before (rule 299); what it takes in is its login site (rule 181).
    let f = fixture_filed(random, &["https://acme.zendesk.com"], &[], &["zendesk.com"]);
    let fill = [9u8; 16];
    let ask = |f: &Fixture, origin: &str, top: &str, random: &mut Counter| {
        f.keyring.seal_pod_fill(&f.chain, &stored(f), &request(f, &fill, origin, top), random).err()
    };
    assert_eq!(ask(&f, "https://other.zendesk.com", "https://other.zendesk.com", random), Some(Code::WrongOrigin));
    assert_eq!(ask(&f, "https://zendesk.com", "https://zendesk.com", random), Some(Code::WrongOrigin));
    // Its own form framed on another customer's page is two sites (rule 301, step 5).
    assert_eq!(ask(&f, "https://acme.zendesk.com", "https://other.zendesk.com", random), Some(Code::WrongOrigin));
    assert_eq!(ask(&f, "https://acme.zendesk.com", "https://acme.zendesk.com", random), None);
    assert_eq!(ask(&f, "https://www.acme.zendesk.com", "https://acme.zendesk.com", random), None);
}

#[test]
fn another_accounts_chain_does_not_open_the_copy() {
    let random = &mut Counter(31_400);
    let f = fixture(random, &[FRAME], &[]);
    let fill = [5u8; 16];
    // The same keys under a chain of another account: the intent's account is not the chain's.
    let other_device = DevDevice::generate(random).unwrap();
    let other = account(&other_device, random);
    assert!(f.keyring.seal_pod_fill(&other, &stored(&f), &request(&f, &fill, FRAME, PAGE), random).is_err());
}

#[test]
fn a_pod_copy_holds_the_logins_own_members_and_a_title_a_note_and_a_method_stay_in_the_vault() {
    let random = &mut Counter(31_500);
    let f = fixture(random, &[FRAME], &["pay.example.com"]);
    let root = f.device.root();
    let item = root.open_vault(&f.chain, &Record { kind: "login", id: &f.id, version: 1 }, None, &f.vault).unwrap();
    let made = pod::make(&vault_items::SavedLogin::of(item).unwrap(), &["pay.example.com", "bank.example"], NOW).unwrap();
    assert_eq!(made.domains, ["example.com"]);
    assert_eq!(made.encoded.len() % 1024, 0);
    let decoded = crate::object::decode(ObjectType::PodLogin, &made.encoded).unwrap();
    let copy = &decoded.map;
    let mut names: Vec<&str> = copy.keys().collect();
    names.sort_unstable();
    assert_eq!(names, ["account", "at", "item", "never", "origins", "pad", "password", "type", "username", "v", "version"]);
    assert_eq!(copy.get("item").and_then(Value::as_text), Some(f.id.as_str()));
    assert_eq!(copy.get("version").and_then(Value::as_int), Some(1));
    let never: Vec<&str> = copy.get("never").and_then(Value::as_array).unwrap().iter().filter_map(Value::as_text).collect();
    assert_eq!(never, ["pay.example.com"]);
    // The device wrote it authenticated, so only a holder of the scope's secret could have.
    assert!(crate::envelope::Header::decode(&f.pod).unwrap().auth);
}

#[test]
fn the_padding_reaches_a_multiple_of_1024_for_every_size_even_where_a_byte_strings_head_grows() {
    // A byte string's head is one byte under 24, two under 256 and three after, so a total just past each jump has no length of its own: the
    // pad takes the next multiple. Every password length (and so every unpadded size) from 0 to 3000 gets a padded encoding.
    for size in 0..3000usize {
        let mut map = Map::new().with("v", Value::Int(1)).unwrap().with("password", Value::bytes(&alloc::vec![7u8; size])).unwrap();
        crate::fill::pad(&mut map).unwrap_or_else(|code| panic!("size {size} not padded: {code:?}"));
        assert_eq!(crate::cbor::encode(&Value::Map(map)).unwrap().len() % 1024, 0, "size {size}");
    }
}

fn made_request<'a>(fixture: &'a Fixture, fill: &'a [u8; 16]) -> pod::Request<'a> {
    request(fixture, fill, FRAME, PAGE)
}

/// What a made login's fill opens to for the frame: its password, username and item.
fn opened_fill(f: &Fixture, fill: &[u8; 16], sealed: &[u8]) -> (String, Option<String>, String) {
    let opened = f.key.open(&Request { fill, field: Field::Password, origin: FRAME, top: PAGE, now: NOW + 1 }, sealed).unwrap();
    (opened.password.as_deref().cloned().unwrap(), opened.username.as_deref().cloned(), opened.item.clone().unwrap())
}

fn is_made_password(password: &str) -> bool {
    let groups: Vec<&str> = password.split('-').collect();
    groups.len() == 4
        && groups.iter().all(|group| group.len() == 6 && group.bytes().all(|byte| byte.is_ascii_alphanumeric()))
        && password.bytes().any(|byte| byte.is_ascii_uppercase())
        && password.bytes().any(|byte| byte.is_ascii_lowercase())
        && password.bytes().any(|byte| byte.is_ascii_digit())
}

#[test]
fn a_made_login_is_filled_from_its_copy_to_the_same_login_as_the_fill_made_with_it() {
    let random = &mut Counter(33_000);
    let f = fixture(random, &[FRAME], &[]);
    let (fill, again) = ([3u8; 16], [4u8; 16]);
    let made = f.keyring.make_pod_login(&f.chain, &made_request(&f, &fill), Some("ana@example.com"), random).unwrap();
    assert_eq!(made.domains, ["example.com"]);
    assert_eq!(made.item.len(), 22);
    let (password, username, item) = opened_fill(&f, &fill, &made.sealed);
    assert!(is_made_password(&password), "{password}");
    assert_eq!((username.as_deref(), item.as_str()), (Some("ana@example.com"), made.item.as_str()));
    // The copy it kept is the same login: the pod fills it as any copy, for the frame the request names, to the same password.
    let stored = Stored { item: &made.item, version: 1, sealed: &made.copy };
    let later = f.keyring.seal_pod_fill(&f.chain, &stored, &made_request(&f, &again), random).unwrap();
    assert_eq!(opened_fill(&f, &again, &later), (password, username, item));
    // The copy says who made it, is authenticated and is padded as any copy.
    assert!(crate::envelope::Header::decode(&made.copy).unwrap().auth);
    // Another page of its site is still a device's to ask about, not the pod's.
    let other = request(&f, &again, "https://accounts.example.com", PAGE);
    assert_eq!(f.keyring.seal_pod_fill(&f.chain, &stored, &other, random).err(), Some(Code::WrongOrigin));
}

#[test]
fn a_made_login_without_a_username_holds_a_password_alone_and_two_makes_differ() {
    let random = &mut Counter(33_100);
    let f = fixture(random, &[FRAME], &[]);
    let (one, two) = ([5u8; 16], [6u8; 16]);
    let first = f.keyring.make_pod_login(&f.chain, &made_request(&f, &one), None, random).unwrap();
    let second = f.keyring.make_pod_login(&f.chain, &made_request(&f, &two), None, random).unwrap();
    let (first_password, first_username, _) = opened_fill(&f, &one, &first.sealed);
    let (second_password, _, _) = opened_fill(&f, &two, &second.sealed);
    assert_eq!(first_username, None);
    assert!(is_made_password(&first_password) && is_made_password(&second_password));
    assert_ne!(first_password, second_password);
    assert_ne!(first.item, second.item);
    // An empty username, or one with a line break, is no vault text.
    for username in ["", "ana\nb"] {
        assert_eq!(f.keyring.make_pod_login(&f.chain, &made_request(&f, &one), Some(username), random).err(), Some(Code::InvalidObject), "{username:?}");
    }
}

#[test]
fn a_password_is_drawn_by_rejection_sampling_and_redrawn_until_it_holds_all_three_classes() {
    // A source that serves a tape and fails when it runs out.
    struct Tape(Vec<u8>, usize);
    impl Random for Tape {
        fn fill(&mut self, out: &mut [u8]) -> crate::error::Result<()> {
            for byte in out.iter_mut() {
                *byte = *self.0.get(self.1).ok_or(Code::Internal)?;
                self.1 += 1;
            }
            Ok(())
        }
    }
    // The first block is 24 `A`s and more, which has no lower-case letter or digit, so it is drawn again. The second skips 255 and 248, takes 26 as
    // `a`, 52 as `0`, 247 as `9` (247 is 61 modulo 62) and 62 as `A` (62 is 0 modulo 62), then `B`s.
    let mut tape = alloc::vec![0u8; 32];
    tape.extend([255u8, 248, 26, 52, 247, 62]);
    tape.extend([1u8; 26]);
    let mut source = Tape(tape, 0);
    let drawn = pod::password(&mut source).unwrap();
    assert_eq!(core::str::from_utf8(&drawn).unwrap(), "a09ABB-BBBBBB-BBBBBB-BBBBBB");
    assert_eq!(source.1, 64);
    // A source that never gives a character with all three classes gives no password.
    assert_eq!(pod::password(&mut Tape(alloc::vec![0u8; 32 * 64], 0)).err(), Some(Code::Internal));
}

#[test]
fn a_source_stuck_on_bytes_no_password_takes_gives_no_password() {
    // A source stuck on one byte, which fails with a code of its own where a draw that never ends would hang the test.
    struct Stuck(u8, usize);
    impl Random for Stuck {
        fn fill(&mut self, out: &mut [u8]) -> crate::error::Result<()> {
            self.1 += 1;
            out.fill(self.0);
            if self.1 > 100_000 { Err(Code::Expired) } else { Ok(()) }
        }
    }
    // 248 and over are never taken, so no block gives a character.
    for byte in [248, 255] {
        assert_eq!(pod::password(&mut Stuck(byte, 0)).err(), Some(Code::Internal), "{byte}");
    }
}

#[test]
fn a_login_is_made_only_for_the_page_and_the_run_the_request_names_and_only_while_the_scope_is_held() {
    let random = &mut Counter(33_200);
    let f = fixture(random, &[FRAME], &[]);
    let fill = [5u8; 16];
    let make = |f: &Fixture, keyring: &Keyring, request: &pod::Request<'_>, random: &mut Counter| keyring.make_pod_login(&f.chain, request, None, random).err();
    // The top-level page of another login site than the frame.
    let evil = request(&f, &fill, FRAME, "https://evil.example.org");
    assert_eq!(make(&f, &f.keyring, &evil, random), Some(Code::WrongOrigin));
    // The same check comes before the keys: no scope held says it too.
    assert_eq!(make(&f, &Keyring::default(), &evil, random), Some(Code::WrongOrigin));
    assert_eq!(make(&f, &Keyring::default(), &made_request(&f, &fill), random), Some(Code::WrongRecipient));
    // A keyring that holds other scopes alone.
    let activation = Activation::generate(random).unwrap();
    let files_only = keys_for(&f.device, &f.chain, &activation, "files", random);
    assert_eq!(make(&f, &files_only, &made_request(&f, &fill), random), Some(Code::WrongRecipient));
    // A request that has run out, after the key is found.
    let spent = pod::Request { expires: NOW, ..made_request(&f, &fill) };
    assert_eq!(make(&f, &f.keyring, &spent, random), Some(Code::Expired));
    assert_eq!(make(&f, &Keyring::default(), &spent, random), Some(Code::WrongRecipient));
    // The request's own checks come first.
    let short = [5u8; 15];
    assert_eq!(make(&f, &f.keyring, &pod::Request { fill: &short, ..made_request(&f, &fill) }, random), Some(Code::InvalidObject));
    assert_eq!(make(&f, &f.keyring, &pod::Request { run: "run-2", ..made_request(&f, &fill) }, random), Some(Code::WrongRun));
    assert_eq!(make(&f, &f.keyring, &request(&f, &fill, "http://login.example.com", PAGE), random), Some(Code::InvalidObject));
    // A chain that lists no `logins` has no epoch to make for.
    let bare = Chain::verify(&[&f.device.genesis(T0, &plans(), random).unwrap()], Verifier::Development, None).unwrap();
    assert_eq!(f.keyring.make_pod_login(&bare, &made_request(&f, &fill), None, random).err(), Some(Code::NoCurrentEpoch));
}

#[test]
fn a_secret_of_an_older_logins_epoch_makes_no_login() {
    let random = &mut Counter(33_300);
    let device = DevDevice::generate(random).unwrap();
    let mut kept = plans();
    for (scope, epoch, from) in [("vault", 1, T0), ("logins", 1, T0), ("logins", 2, T0 + 1000)] {
        kept.push(EpochPlan { scope: String::from(scope), epoch, from });
    }
    kept.sort_by(|a, b| (a.scope.as_bytes(), a.epoch).cmp(&(b.scope.as_bytes(), b.epoch)));
    let chain = Chain::verify(&[&device.genesis(T0, &kept, random).unwrap()], Verifier::Development, None).unwrap();
    // The keys of epoch 1 alone are held while epoch 2 is current: no fallback to the older one.
    let activation = Activation::generate(random).unwrap();
    let keyring = keys_for(&device, &chain, &activation, "logins", random);
    let key = FillKey::generate("run-1", START, random).unwrap();
    let fill = [5u8; 16];
    let request = pod::Request { key: key.object(), run: "run-1", fill: &fill, origin: FRAME, top: PAGE, expires: NOW + 120_000, now: NOW };
    assert_eq!(keyring.make_pod_login(&chain, &request, None, random).err(), Some(Code::WrongRecipient));
    // Before epoch 2 begins, epoch 1 is the current one and the same keys make it.
    let early = pod::Request { now: T0 + 500, expires: T0 + 100_000, ..request };
    assert!(keyring.make_pod_login(&chain, &early, None, random).is_ok());
}

#[test]
fn a_copy_that_says_it_was_made_says_pod_and_one_that_says_nothing_decodes_as_before() {
    let random = &mut Counter(33_400);
    let f = fixture(random, &[FRAME], &[]);
    let fill = [5u8; 16];
    let checked = pod::check_make(&made_request(&f, &fill)).unwrap();
    let fresh = pod::fresh(f.chain.account(), &checked, &made_request(&f, &fill), None, random).unwrap();
    let decoded = crate::object::decode(ObjectType::PodLogin, &fresh.copy).unwrap();
    let mut names: Vec<&str> = decoded.map.keys().collect();
    names.sort_unstable();
    assert_eq!(names, ["account", "at", "ext", "item", "never", "origins", "pad", "password", "type", "v", "version"]);
    assert_eq!(decoded.map.get("version").and_then(Value::as_int), Some(1));
    assert_eq!(decoded.map.get("never").and_then(Value::as_array).map(<[Value]>::len), Some(0));
    let with = |ext: Option<Value>| {
        let mut map = decoded.map.without(&["pad", "ext"]);
        if let Some(ext) = ext {
            map.insert("ext", ext).unwrap();
        }
        crate::fill::pad(&mut map).unwrap();
        crate::object::decode(ObjectType::PodLogin, &crate::cbor::encode(&Value::Map(map)).unwrap()).map(|_| ())
    };
    let made = |value: Value| Value::Map(Map::new().with("made", value).unwrap());
    assert_eq!(with(Some(made(Value::text("pod")))), Ok(()));
    assert_eq!(with(None), Ok(()));
    assert_eq!(with(Some(Value::Map(Map::new().with("note", Value::Int(1)).unwrap()))), Ok(()));
    for refused in [made(Value::text("device")), made(Value::text("")), made(Value::Int(1)), made(Value::Bool(true))] {
        assert_eq!(with(Some(refused)), Err(Code::InvalidObject));
    }
}

#[test]
fn adopting_a_made_copy_writes_the_vault_login_the_device_goes_on_to_copy_and_fill_from() {
    let random = &mut Counter(33_500);
    let f = fixture(random, &[FRAME], &[]);
    let (fill, again) = ([5u8; 16], [6u8; 16]);
    let made = f.keyring.make_pod_login(&f.chain, &made_request(&f, &fill), Some("ana@example.com"), random).unwrap();
    let (password, ..) = opened_fill(&f, &fill, &made.sealed);
    let root = f.device.root();
    let copy = Stored { item: &made.item, version: 1, sealed: &made.copy };
    let record = root.adopt_pod_login(&f.chain, &copy, NOW + 5, random).unwrap();
    // The record opens as a login of that item at version 1, "on its own", marked as made by your Sylo.
    let item = root.open_vault(&f.chain, &Record { kind: "login", id: &made.item, version: 1 }, None, &record).unwrap();
    assert_eq!(item.get("kind").and_then(Value::as_text), Some("login"));
    assert_eq!(item.get("at").and_then(Value::as_int), Some(i64::try_from(NOW + 5).unwrap()));
    assert_eq!(item.get("username").and_then(Value::as_text), Some("ana@example.com"));
    assert_eq!(item.get("password").and_then(Value::as_text), Some(password.as_str()));
    let origins: Vec<&str> = item.get("origins").and_then(Value::as_array).unwrap().iter().filter_map(Value::as_text).collect();
    assert_eq!(origins, [FRAME]);
    let ext = item.get("ext").and_then(Value::as_map).unwrap();
    assert_eq!((ext.get("fills").and_then(Value::as_text), ext.get("made").and_then(Value::as_text)), (Some("own"), Some("pod")));
    // The normal lifecycle goes on: the device's own copy of it at version 1 fills as the made one did.
    let served = ServedLogin { id: &made.item, version: 1, seen: None, envelope: &record };
    let (own, domains) = root.seal_pod_login(&f.chain, &served, &[], NOW + 6, random).unwrap();
    assert_eq!(domains, ["example.com"]);
    let kept = Stored { item: &made.item, version: 1, sealed: &own };
    let later = f.keyring.seal_pod_fill(&f.chain, &kept, &made_request(&f, &again), random).unwrap();
    assert_eq!(opened_fill(&f, &again, &later).0, password);
}

#[test]
fn only_a_copy_your_sylo_made_is_adopted_and_it_must_be_the_copy_it_names() {
    let random = &mut Counter(33_600);
    let f = fixture(random, &[FRAME], &[]);
    let fill = [5u8; 16];
    let root = f.device.root();
    // A copy a device made from its own login.
    assert_eq!(root.adopt_pod_login(&f.chain, &stored(&f), NOW, random).err(), Some(Code::NotMade));
    let made = f.keyring.make_pod_login(&f.chain, &made_request(&f, &fill), None, random).unwrap();
    // Another version, or another item, than the copy was sealed as: its context names both.
    let moved = Stored { item: &made.item, version: 2, sealed: &made.copy };
    assert_eq!(root.adopt_pod_login(&f.chain, &moved, NOW, random).err(), Some(Code::WrongContext));
    let other = Stored { item: &f.id, version: 1, sealed: &made.copy };
    assert_eq!(root.adopt_pod_login(&f.chain, &other, NOW, random).err(), Some(Code::WrongContext));
    // The vault record is no copy, and a copy's bytes cut short are none either.
    let vault = Stored { item: &f.id, version: 1, sealed: &f.vault };
    assert_eq!(root.adopt_pod_login(&f.chain, &vault, NOW, random).err(), Some(Code::WrongRecipient));
    let cut = Stored { item: &made.item, version: 1, sealed: &made.copy[..made.copy.len() - 1] };
    assert!(root.adopt_pod_login(&f.chain, &cut, NOW, random).is_err());
    // Another device's root of another account holds none of the account's `logins` secrets.
    let stranger = DevDevice::generate(random).unwrap();
    let copy = Stored { item: &made.item, version: 1, sealed: &made.copy };
    assert!(stranger.root().adopt_pod_login(&f.chain, &copy, NOW, random).is_err());
    // A chain whose vault was never added is the caller's mistake.
    let bare = Chain::verify(&[&f.device.genesis(T0, &plans(), random).unwrap()], Verifier::Development, None).unwrap();
    assert_eq!(root.adopt_pod_login(&bare, &copy, NOW, random).err(), Some(Code::Internal));
}

/// The plaintext of a copy your Sylo made for `f`, with the members `changed` gives in place of its own, padded again.
fn made_copy_with(f: &Fixture, random: &mut Counter, changed: &[(&str, Value)]) -> (String, Vec<u8>) {
    let fill = [5u8; 16];
    let checked = pod::check_make(&made_request(f, &fill)).unwrap();
    let fresh = pod::fresh(f.chain.account(), &checked, &made_request(f, &fill), None, random).unwrap();
    let mut names = Vec::from(["pad"]);
    names.extend(changed.iter().map(|(name, _)| *name));
    let mut map = crate::object::decode(ObjectType::PodLogin, &fresh.copy).unwrap().map.without(&names);
    for (name, value) in changed {
        map.insert(name, value.clone()).unwrap();
    }
    crate::fill::pad(&mut map).unwrap();
    (fresh.item.clone(), crate::cbor::encode(&Value::Map(map)).unwrap())
}

#[test]
fn a_made_copy_is_adopted_only_at_version_1_with_one_origin_and_no_never_fill_host() {
    let random = &mut Counter(33_700);
    let f = fixture(random, &[FRAME], &[]);
    let adopted = |random: &mut Counter, version: u64, changed: &[(&str, Value)]| {
        let (item, plaintext) = made_copy_with(&f, random, changed);
        // Each is a copy rule 48 decodes: what refuses it is the shape of a made one.
        crate::object::decode(ObjectType::PodLogin, &plaintext).unwrap();
        pod::adopted(f.chain.account(), &Stored { item: &item, version, sealed: &[] }, &plaintext).map(|_| ())
    };
    assert_eq!(adopted(random, 1, &[]), Ok(()));
    assert_eq!(adopted(random, 2, &[("version", Value::Int(2))]), Err(Code::InvalidObject));
    let two = Value::Array(Vec::from([Value::text(FRAME), Value::text(PAGE)]));
    assert_eq!(adopted(random, 1, &[("origins", two)]), Err(Code::InvalidObject));
    let host = Value::Array(Vec::from([Value::text("example.com")]));
    assert_eq!(adopted(random, 1, &[("never", host)]), Err(Code::InvalidObject));
}

#[test]
fn a_copy_wrong_in_several_ways_is_refused_for_its_account_then_its_place_then_its_maker_then_its_shape() {
    let random = &mut Counter(33_800);
    let f = fixture(random, &[FRAME], &[]);
    let two = Value::Array(Vec::from([Value::text(FRAME), Value::text(PAGE)]));
    let device = Value::Map(Map::new().with("note", Value::Int(1)).unwrap());
    let (item, plaintext) = made_copy_with(&f, random, &[("ext", device), ("origins", two.clone())]);
    let (own, other) = (f.chain.account(), [9u8; 32]);
    let (here, elsewhere) = (Stored { item: &item, version: 1, sealed: &[] }, Stored { item: &f.id, version: 1, sealed: &[] });
    let later = Stored { version: 2, ..here };
    let refusal = |account: &[u8], stored: &Stored<'_>, plaintext: &[u8]| pod::adopted(account, stored, plaintext).err();
    assert_eq!(refusal(&other, &elsewhere, &plaintext), Some(Code::WrongAccount));
    assert_eq!(refusal(own, &elsewhere, &plaintext), Some(Code::WrongItem));
    assert_eq!(refusal(own, &later, &plaintext), Some(Code::WrongItem));
    assert_eq!(refusal(own, &here, &plaintext), Some(Code::NotMade));
    let (item, plaintext) = made_copy_with(&f, random, &[("origins", two)]);
    assert_eq!(refusal(own, &Stored { item: &item, ..here }, &plaintext), Some(Code::InvalidObject));
}
