//! One-time codes and allowances as a device and the box's filler use them: a seed sealed from the key URI a site shows, its labels without
//! its secret, its code sealed on a phone and opened in the box, and a login allowed on a sibling subdomain and filled there.

use alloc::string::String;
use alloc::vec::Vec;

use crate::allow::{Allowance, Scope};
use crate::cbor::{Map, Value};
use crate::chain::{Chain, Verifier};
use crate::dev::{DevDevice, EpochPlan};
use crate::error::Code;
use crate::fill::{CodeTarget, Field, FillKey, Request, Target};
use crate::otp;
use crate::test_support::{Counter, T0, plans};
use crate::vault_items::{self, Record, ServedLogin};

const NOW: u64 = T0 + 1_000;
const START: &str = "MDEyMzQ1Njc4OTo7PD0-Pw";
const PAGE: &str = "https://www.example.com";
const FRAME: &str = "https://login.example.com";
/// A host of the login's domain on another port than it names: where a device may ask (rule 181), the domain's other hosts being taken in already.
const SIBLING: &str = "https://accounts.example.com:8443";
/// A host of the login's domain on its own port, which it takes in with no allowance (rule 181, from version 1.68).
const SAME_DOMAIN: &str = "https://accounts.example.com";
const URI: &str = "otpauth://totp/Example:ana@example.com?secret=JBSWY3DPEHPK3PXP&issuer=Example";

fn chain_with_vault(device: &DevDevice, random: &mut Counter) -> Chain {
    let mut plans = plans();
    plans.push(EpochPlan { scope: String::from("vault"), epoch: 1, from: T0 });
    plans.sort_by(|a, b| a.scope.as_bytes().cmp(b.scope.as_bytes()));
    Chain::verify(&[&device.genesis(T0, &plans, random).unwrap()], Verifier::Development, None).unwrap()
}

fn origins(items: &[&str]) -> Map {
    Map::new().with("origins", Value::Array(items.iter().map(|item| Value::text(item)).collect())).unwrap()
}

#[test]
fn a_seed_sealed_from_its_key_uri_fills_its_code_and_never_gives_its_secret_back() {
    let random = &mut Counter(7100);
    let device = DevDevice::generate(random).unwrap();
    let chain = chain_with_vault(&device, random);
    let root = device.root();
    let read = otp::from_uri(URI).unwrap();
    let id = vault_items::new_id(random).unwrap();
    let record = Record { kind: otp::KIND, id: &id, version: 1 };
    let sealed = root.seal_otp(&chain, &record, &read, &origins(&[FRAME]), NOW, random).unwrap();

    let labels = root.open_vault_labels(&chain, &record, None, &sealed).unwrap();
    assert_eq!(labels.get("issuer").and_then(Value::as_text), Some("Example"));
    assert_eq!(labels.get("username").and_then(Value::as_text), Some("ana@example.com"));
    assert!(!labels.contains("secret") && !labels.contains("algorithm"));

    let key = FillKey::generate("run-1", START, random).unwrap();
    let fill = [9u8; 16];
    let served = ServedLogin { id: &id, version: 1, seen: None, envelope: &sealed };
    let target = CodeTarget { key: key.object(), run: "run-1", fill: &fill, field: Field::Code, origin: FRAME, top: PAGE, now: NOW };
    let seal = root.seal_otp_fill(&chain, &served, &target, random).unwrap();
    let opened = key.open(&Request { fill: &fill, field: Field::Code, origin: FRAME, top: PAGE, now: NOW }, &seal).unwrap();
    let expected = otp::code(&read.secret, "sha1", 6, 30, i64::try_from(NOW).unwrap()).unwrap();
    assert_eq!(opened.code.as_deref().map(String::as_str), Some(expected.code.as_str()));
    // Typed until the end of the step after the one that holds the device's clock (rule 177).
    let late = Request { fill: &fill, field: Field::Code, origin: FRAME, top: PAGE, now: expected.ends + 30_000 };
    assert_eq!(key.open(&late, &seal).err(), Some(Code::Expired));

    let sibling = CodeTarget { origin: SIBLING, ..target };
    assert_eq!(root.seal_otp_fill(&chain, &served, &sibling, random).err(), Some(Code::WrongOrigin));
    // A seed's record is no login's, whichever call is asked to read it.
    let as_login = Target { key: key.object(), run: "run-1", fill: &fill, field: Field::Password, origin: FRAME, top: PAGE, exp: NOW + 1, now: NOW };
    assert_eq!(root.seal_vault_fill(&chain, &served, &as_login, random).err(), Some(Code::WrongContext));
    // The URI's members are the URI's: the person's choices can't stand in for them.
    let forged = origins(&[FRAME]).with("secret", Value::bytes(&[1; 20])).unwrap();
    assert_eq!(root.seal_otp(&chain, &record, &read, &forged, NOW, random).err(), Some(Code::Internal));
}

#[test]
fn a_login_allowed_on_a_sibling_fills_there_and_its_password_stays_in_the_core() {
    let random = &mut Counter(7200);
    let device = DevDevice::generate(random).unwrap();
    let chain = chain_with_vault(&device, random);
    let root = device.root();
    let id = vault_items::new_id(random).unwrap();
    let record = Record { kind: "login", id: &id, version: 1 };
    let login = origins(&[FRAME]).with("password", Value::text("correct horse battery staple")).unwrap();
    let sealed = root.seal_vault(&chain, &record, &login, NOW, random).unwrap();
    let key = FillKey::generate("run-2", START, random).unwrap();
    let fill = [3u8; 16];
    let target = Target { key: key.object(), run: "run-2", fill: &fill, field: Field::Password, origin: SIBLING, top: PAGE, exp: NOW + 60_000, now: NOW };
    let served = ServedLogin { id: &id, version: 1, seen: None, envelope: &sealed };
    assert_eq!(root.seal_login_fill(&chain, &served, &target, random).err(), Some(Code::WrongOrigin));

    let (wider, version) =
        root.allow_origin(&chain, &served, &Allowance { kind: "login", origin: SIBLING, scope: Scope::Origin, at: NOW + 1 }, random).unwrap();
    assert_eq!(version, 2);
    let next = ServedLogin { id: &id, version, seen: Some(1), envelope: &wider };
    let item = root.open_vault(&chain, &Record { version, ..record }, Some(1), &wider).unwrap();
    let named: Vec<&str> = item.get("origins").and_then(Value::as_array).unwrap().iter().filter_map(Value::as_text).collect();
    assert_eq!(named, [SIBLING, FRAME]);
    assert_eq!(
        root.allow_origin(&chain, &next, &Allowance { kind: "login", origin: SIBLING, scope: Scope::Site, at: NOW + 2 }, random).err(),
        Some(Code::AlreadyAllowed)
    );

    let seal = root.seal_login_fill(&chain, &next, &target, random).unwrap();
    let opened = key.open(&Request { fill: &fill, field: Field::Password, origin: SIBLING, top: PAGE, now: NOW }, &seal).unwrap();
    assert_eq!(opened.password.as_deref().map(String::as_str), Some("correct horse battery staple"));
    // The earlier call fills `origins` alone, byte for byte (rule 143), and the new origin is one of them now.
    assert!(root.seal_vault_fill(&chain, &next, &target, random).is_ok());

    // The scope `site` widens nothing from version 1.68: it is refused for an origin of another port, and says it is allowed already for another
    // page of the login's site.
    assert_eq!(
        root.allow_origin(&chain, &served, &Allowance { kind: "login", origin: SIBLING, scope: Scope::Site, at: NOW + 1 }, random).err(),
        Some(Code::InvalidObject)
    );
    assert_eq!(
        root.allow_origin(&chain, &served, &Allowance { kind: "login", origin: SAME_DOMAIN, scope: Scope::Site, at: NOW + 1 }, random).err(),
        Some(Code::AlreadyAllowed)
    );
    // The scope `origin` writes that page in, once the person said yes, so the next fill there is `exact` (change allow-origin-site-once).
    let (here, version) =
        root.allow_origin(&chain, &served, &Allowance { kind: "login", origin: SAME_DOMAIN, scope: Scope::Origin, at: NOW + 1 }, random).unwrap();
    let item = root.open_vault(&chain, &Record { version, ..record }, Some(1), &here).unwrap();
    let named: Vec<&str> = item.get("origins").and_then(Value::as_array).unwrap().iter().filter_map(Value::as_text).collect();
    assert_eq!(named, [SAME_DOMAIN, FRAME]);
    // The whole registrable domain, for a seed or a login, is taken in with no allowance: a deeper subdomain on the same port, and no other domain.
    let deeper = Target { origin: "https://a.b.example.com", ..target };
    assert!(root.seal_login_fill(&chain, &served, &deeper, random).is_ok());
    assert!(root.seal_login_fill(&chain, &served, &Target { origin: SAME_DOMAIN, ..target }, random).is_ok());
    assert_eq!(root.seal_login_fill(&chain, &served, &Target { origin: "https://login.example.net", ..target }, random).err(), Some(Code::WrongOrigin));
    assert_eq!(
        root.allow_origin(&chain, &served, &Allowance { kind: "card", origin: SIBLING, scope: Scope::Origin, at: NOW + 1 }, random).err(),
        Some(Code::InvalidObject)
    );
}

#[test]
fn key_uris_read_as_authenticator_apps_write_them() {
    let read = otp::from_uri("otpauth://totp/ACME%20Co:john@example.com?secret=HXDMVJECJJWSRB3HWIZR4IFUGFTMXBOZ&algorithm=SHA512&digits=8&period=60").unwrap();
    assert_eq!((read.hash, read.digits, read.period), (otp::Hash::Sha512, 8, 60));
    assert_eq!((read.issuer.as_deref(), read.username.as_deref()), (Some("ACME Co"), Some("john@example.com")));
    assert_eq!(otp::from_uri("JBSW Y3DP EHPK 3PXP").unwrap().secret.as_slice(), b"Hello!\xde\xad\xbe\xef");
    assert_eq!(otp::from_uri("otpauth://hotp/a?secret=JBSWY3DPEHPK3PXP&counter=0").err(), Some(Code::UnsupportedOtp));
    assert_eq!(otp::from_uri("otpauth://totp/a?secret=JBSWY3DPEHPK3PXP&digits=10").err(), Some(Code::UnsupportedOtp));
    assert_eq!(otp::from_uri("otpauth://totp/a%E2%82?secret=JBSWY3DPEHPK3PXP").err(), Some(Code::InvalidOtp));
    assert_eq!(otp::from_uri("otpauth://totp/ü?secret=JBSWY3DPEHPK3PXPü").err(), Some(Code::InvalidOtp));
}

#[test]
fn a_seeds_code_is_shown_for_its_step_and_nothing_else_of_it_leaves() {
    let random = &mut Counter(7300);
    let device = DevDevice::generate(random).unwrap();
    let chain = chain_with_vault(&device, random);
    let root = device.root();
    // RFC 6238 Appendix B's SHA-1 seed, eight digits and a 30 second step.
    let read = otp::from_uri("otpauth://totp/Example:ana@example.com?secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ&digits=8").unwrap();
    let id = vault_items::new_id(random).unwrap();
    let record = Record { kind: otp::KIND, id: &id, version: 1 };
    let sealed = root.seal_otp(&chain, &record, &read, &origins(&[FRAME]), NOW, random).unwrap();
    let served = ServedLogin { id: &id, version: 1, seen: None, envelope: &sealed };

    let shown = root.show_otp_code(&chain, &served, 59_000).unwrap();
    assert_eq!((shown.code.as_str(), shown.ends, shown.digits, shown.period), ("94287082", 60_000, 8, 30));
    assert_eq!(root.show_otp_code(&chain, &served, 60_000).unwrap().ends, 90_000);
    assert_eq!(root.show_otp_code(&chain, &served, 1_111_111_109_000).unwrap().code.as_str(), "07081804");
    // Rule 123's refusals come first: a version older than one met, and a login's envelope.
    let stale = ServedLogin { seen: Some(2), ..served };
    assert_eq!(root.show_otp_code(&chain, &stale, 59_000).err(), Some(Code::StaleItem));
    let login = root
        .seal_vault(&chain, &Record { kind: "login", id: &id, version: 1 }, &origins(&[FRAME]).with("password", Value::text("pw")).unwrap(), NOW, random)
        .unwrap();
    let as_seed = ServedLogin { envelope: &login, ..served };
    assert_eq!(root.show_otp_code(&chain, &as_seed, 59_000).err(), Some(Code::WrongContext));
}

#[test]
fn on_a_shared_host_neither_a_login_nor_a_seed_is_sealed_or_allowed_at_another_customers_host() {
    let random = &mut Counter(7900);
    let device = DevDevice::generate(random).unwrap();
    let chain = chain_with_vault(&device, random);
    let root = device.root();
    let (acme, other) = ("https://acme.zendesk.com", "https://other.zendesk.com");
    let key = FillKey::generate("run-3", START, random).unwrap();
    let fill = [4u8; 16];

    let id = vault_items::new_id(random).unwrap();
    let record = Record { kind: "login", id: &id, version: 1 };
    let login = origins(&[acme]).with("password", Value::text("correct horse battery staple")).unwrap();
    let sealed = root.seal_vault(&chain, &record, &login, NOW, random).unwrap();
    let served = ServedLogin { id: &id, version: 1, seen: None, envelope: &sealed };
    let at = |origin| Target { key: key.object(), run: "run-3", fill: &fill, field: Field::Password, origin, top: origin, exp: NOW + 60_000, now: NOW };
    assert_eq!(root.seal_login_fill(&chain, &served, &at(other), random).err(), Some(Code::WrongOrigin));
    assert_eq!(root.seal_login_fill(&chain, &served, &at("https://zendesk.com"), random).err(), Some(Code::WrongOrigin));
    assert!(root.seal_login_fill(&chain, &served, &at("https://www.acme.zendesk.com"), random).is_ok());
    for scope in [Scope::Origin, Scope::Site] {
        let allowance = Allowance { kind: "login", origin: other, scope, at: NOW + 1 };
        assert_eq!(root.allow_origin(&chain, &served, &allowance, random).err(), Some(Code::WrongOrigin));
    }

    let seed_id = vault_items::new_id(random).unwrap();
    let seed_record = Record { kind: otp::KIND, id: &seed_id, version: 1 };
    let seed = root.seal_otp(&chain, &seed_record, &otp::from_uri(URI).unwrap(), &origins(&[acme]), NOW, random).unwrap();
    let served_seed = ServedLogin { id: &seed_id, version: 1, seen: None, envelope: &seed };
    let code_at = |origin| CodeTarget { key: key.object(), run: "run-3", fill: &fill, field: Field::Code, origin, top: origin, now: NOW };
    assert_eq!(root.seal_otp_fill(&chain, &served_seed, &code_at(other), random).err(), Some(Code::WrongOrigin));
    assert!(root.seal_otp_fill(&chain, &served_seed, &code_at(acme), random).is_ok());
    let allowance = Allowance { kind: otp::KIND, origin: other, scope: Scope::Origin, at: NOW + 1 };
    assert_eq!(root.allow_origin(&chain, &served_seed, &allowance, random).err(), Some(Code::WrongOrigin));
    // A seed's own `www.` twin is another page of its site: written in with the scope `origin`, as a login's (change allow-origin-site-once).
    let twin = Allowance { kind: otp::KIND, origin: "https://www.acme.zendesk.com", scope: Scope::Origin, at: NOW + 1 };
    let (_, version) = root.allow_origin(&chain, &served_seed, &twin, random).unwrap();
    assert_eq!(version, 2);
}
