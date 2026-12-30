//! A web device's operations (crypto objects spec, rules 47, 51, 252, 256 and 258) as its key page uses them: sealing at rest, scope wraps, vault
//! labels and fills opened inside the core, and the proofs its `background` key signs. The vault is the phone's: the web device is made by a real
//! join, as `flow_tests` makes one.

use alloc::string::String;
use alloc::vec::Vec;

use crate::cbor::{Map, Value};
use crate::chain::{Chain, Verifier};
use crate::dev::DevDevice;
use crate::envelope::{self, Authentication};
use crate::error::Code;
use crate::es256::PrivateKey;
use crate::fill::{self, Field, FillKey, Request};
use crate::hash::{KeyAlg, key_id};
use crate::keyring;
use crate::lock;
use crate::object::{Change, ObjectType, Role, entry_hash};
use crate::otp;
use crate::pair::{Kind, Opened, Pairing, Party, Terms, change_head_members, change_members};
use crate::passkey::Environment;
use crate::secret::Secret;
use crate::test_support::{Counter, T0, account_with_web_entries, passkey_assertion, vault_plans};
use crate::vault_items::{self, Record, ServedLogin};
use crate::verify::{self, KeyNeed};
use crate::web_device::{self, CHATS_SCOPE, ProofKind, SLOT_MOST, SealedScope, WebDevice};
use crate::web_rest::{Purpose, RestKey};

const START: &str = "MDEyMzQ1Njc4OTo7PD0-Pw";
const PAGE: &str = "https://www.example.com";
const FRAME: &str = "https://login.example.com";
const PRF: [u8; 32] = [7; 32];
const URI: &str = "otpauth://totp/Example:ana@example.com?secret=JBSWY3DPEHPK3PXP&issuer=Example";

/// An account whose phone keeps a vault, and a web device that joined it for `core` and `vault`: the phone, the chain the web device checked, the
/// device, and its `background` key.
struct Joined {
    phone: DevDevice,
    chain: Chain,
    device: WebDevice,
    background: PrivateKey,
}

fn join(random: &mut Counter) -> Joined {
    let until = T0 + 86_400_000;
    let (phone, _, genesis, chain) = account_with_web_entries(random, &vault_plans(), 0, until, Environment::STAGING);
    let (background, passkey) = (PrivateKey::generate(random).unwrap(), PrivateKey::generate(random).unwrap());
    let exp = T0 + 60_000;
    let (mut browser, secret) = Pairing::create("staging", Kind::Device, Party::Joiner, exp, random).unwrap();
    let terms = Terms { env: String::from("staging"), kind: Kind::Device, initiator: Party::Joiner, exp, pairing: browser.pairing().unwrap() };
    let mut scanner = Pairing::join(terms, &secret, random).unwrap();
    let (browser_share, scanner_share) = (browser.share().unwrap(), scanner.share().unwrap());
    browser.finish(&scanner_share, T0).unwrap();
    scanner.finish(&browser_share, T0).unwrap();
    let join = browser.web_join(&background.public().unwrap(), &passkey.public().unwrap(), &["core", "vault"], until, random).unwrap();
    let (sig, assertion) = passkey_assertion(&passkey, &join.challenge, &Environment::STAGING);
    let (offer_box, _) = browser.web_offer("Firefox on Linux", &sig, &assertion).unwrap();
    let asked = scanner.open_offer(&chain, &offer_box).unwrap();
    let entry = asked.device.as_ref().unwrap();
    let members = change_members(&chain, Change::Add(entry_hash(&entry.to_value().unwrap()).unwrap()), T0 + 2).unwrap();
    let statement = phone.sign(ObjectType::DeviceChange, &members, Role::Passcode, random).unwrap();
    let head = phone.sign_head(&change_head_members(&chain, &statement, Some(entry), T0 + 2).unwrap(), random).unwrap();
    let transfer = scanner.transfer_web(&chain, &head, phone.root()).unwrap();
    let Opened::Web { device, chain, .. } =
        browser.open_transfer(&transfer, Verifier::Development, Some(core::slice::from_ref(&genesis)), Some(chain.account())).unwrap()
    else {
        panic!("a web entry's transfer gives a web device");
    };
    Joined { phone, chain: *chain, device: *device, background }
}

fn keys(device: &WebDevice) -> (RestKey, RestKey) {
    (RestKey::derive(&PRF, device.id(), Purpose::Unlock).unwrap(), RestKey::derive(&PRF, device.id(), Purpose::Vault).unwrap())
}

fn origins() -> Map {
    Map::new().with("origins", Value::Array(Vec::from([Value::text(FRAME)]))).unwrap()
}

/// A saved login, and a seed, the phone sealed.
fn records(joined: &Joined, random: &mut Counter) -> (String, Vec<u8>, String, Vec<u8>) {
    let root = joined.phone.root();
    let login = vault_items::new_id(random).unwrap();
    let contents = origins().with("username", Value::text("ana@example.com")).unwrap().with("password", Value::text("correct horse battery staple")).unwrap();
    let contents = contents.with("note", Value::text("a private note")).unwrap();
    let sealed = root.seal_vault(&joined.chain, &Record { kind: "login", id: &login, version: 1 }, &contents, T0 + 1, random).unwrap();
    let seed = vault_items::new_id(random).unwrap();
    let uri = otp::from_uri(URI).unwrap();
    let seed_sealed = root.seal_otp(&joined.chain, &Record { kind: otp::KIND, id: &seed, version: 1 }, &uri, &origins(), T0 + 1, random).unwrap();
    (login, sealed, seed, seed_sealed)
}

fn restore(joined: &Joined, random: &mut Counter) -> WebDevice {
    let (unlock, vault) = keys(&joined.device);
    let sealed = joined.device.seal_rest(&unlock, &vault, random).unwrap();
    WebDevice::open_rest(*joined.device.id(), *joined.device.account(), &unlock, &vault, &sealed.recipient, &sealed.scopes).unwrap()
}

#[test]
fn web_device_rest_round_trip() {
    let random = &mut Counter(9100);
    let joined = join(random);
    let (unlock, vault) = keys(&joined.device);
    let sealed = joined.device.seal_rest(&unlock, &vault, random).unwrap();
    // Nothing sealed holds a secret in the clear, and each seal is fresh.
    let again = joined.device.seal_rest(&unlock, &vault, random).unwrap();
    assert_ne!(sealed.recipient, again.recipient);
    assert!(!sealed.recipient.windows(32).any(|window| window == joined.device.recipient().expose()));
    assert_eq!(sealed.scopes.iter().map(|held| (held.scope.as_str(), held.epoch)).collect::<Vec<_>>(), [("core", 1), ("vault", 1)]);

    // A later load of the page: the keys derived again from the same passkey output.
    let (unlock_again, vault_again) = keys(&joined.device);
    let restored = WebDevice::open_rest(*joined.device.id(), *joined.device.account(), &unlock_again, &vault_again, &sealed.recipient, &sealed.scopes).unwrap();
    assert_eq!(restored.id(), joined.device.id());
    assert_eq!(restored.account(), joined.device.account());
    assert_eq!(restored.recipient().expose(), joined.device.recipient().expose());
    assert_eq!(restored.epochs(), joined.device.epochs());
    for (scope, epoch) in joined.device.epochs() {
        assert_eq!(restored.scope_secret(&scope, epoch).unwrap().expose(), joined.device.scope_secret(&scope, epoch).unwrap().expose(), "{scope}");
    }
    // It reads the phone's vault as the device it was.
    let (login, record, _, _) = records(&joined, random);
    let place = Record { kind: "login", id: &login, version: 1 };
    assert!(restored.open_login_labels(&joined.chain, &place, None, &record).is_ok());
}

#[test]
fn vault_secret_opens_only_under_vault_purpose() {
    let random = &mut Counter(9200);
    let joined = join(random);
    let (unlock, vault) = keys(&joined.device);
    let sealed = joined.device.seal_rest(&unlock, &vault, random).unwrap();
    let held = |scope: &str| sealed.scopes.iter().find(|held| held.scope == scope).unwrap();
    // The `vault` secret, as the `unlock` key would have sealed it: the unlock key is not the vault's (rule 252).
    let plaintext = vault.open_device(&held("vault").sealed).unwrap();
    let under_unlock = SealedScope { scope: String::from("vault"), epoch: 1, sealed: unlock.seal_device(&plaintext, random).unwrap() };
    let others = || {
        sealed.scopes.iter().filter(|held| held.scope != "vault").map(|held| SealedScope {
            scope: held.scope.clone(),
            epoch: held.epoch,
            sealed: held.sealed.clone(),
        })
    };
    let mut scopes: Vec<SealedScope> = others().collect();
    scopes.push(under_unlock);
    let id = *joined.device.id();
    let account = *joined.device.account();
    assert_eq!(WebDevice::open_rest(id, account, &unlock, &vault, &sealed.recipient, &scopes).err(), Some(Code::OpenFailed));
    // And a scope other than `vault` under the vault key.
    let core = unlock.open_device(&held("core").sealed).unwrap();
    let scopes = [SealedScope { scope: String::from("core"), epoch: 1, sealed: vault.seal_device(&core, random).unwrap() }];
    assert_eq!(WebDevice::open_rest(id, account, &unlock, &vault, &sealed.recipient, &scopes).err(), Some(Code::OpenFailed));
    // A seal moved to another scope or epoch in storage is refused, though it opens: it names its own.
    let moved = [SealedScope { scope: String::from("conversation"), epoch: 1, sealed: held("core").sealed.clone() }];
    assert_eq!(WebDevice::open_rest(id, account, &unlock, &vault, &sealed.recipient, &moved).err(), Some(Code::WrongItem));
    let later = [SealedScope { scope: String::from("core"), epoch: 2, sealed: held("core").sealed.clone() }];
    assert_eq!(WebDevice::open_rest(id, account, &unlock, &vault, &sealed.recipient, &later).err(), Some(Code::WrongItem));
    // The recipient is sealed under the unlock key alone.
    assert_eq!(WebDevice::open_rest(id, account, &unlock, &vault, &held("core").sealed, &[]).err(), Some(Code::Malformed));
    let recipient_under_vault = vault.seal_device(joined.device.recipient().expose(), random).unwrap();
    assert_eq!(WebDevice::open_rest(id, account, &unlock, &vault, &recipient_under_vault, &[]).err(), Some(Code::OpenFailed));
}

#[test]
fn generic_rest_key_open_refuses_what_a_web_device_sealed() {
    let random = &mut Counter(9250);
    let joined = join(random);
    let (unlock, vault) = keys(&joined.device);
    let sealed = joined.device.seal_rest(&unlock, &vault, random).unwrap();
    // The generic `open` (the wasm `web_rest.open`) is the key page's to use on what it holds itself: it opens neither the recipient nor any
    // scope secret `seal_rest` sealed, under either key.
    assert_eq!(unlock.open(&sealed.recipient).err(), Some(Code::OpenFailed));
    for held in &sealed.scopes {
        let key = if held.scope == "vault" { &vault } else { &unlock };
        assert_eq!(key.open(&held.sealed).err(), Some(Code::OpenFailed), "{}", held.scope);
        assert!(key.open_device(&held.sealed).is_ok());
    }
    // And the other way: the generic `seal` makes nothing `open_rest` takes for the recipient or a scope.
    let id = *joined.device.id();
    let account = *joined.device.account();
    let generic = unlock.seal(joined.device.recipient().expose(), random).unwrap();
    assert_eq!(WebDevice::open_rest(id, account, &unlock, &vault, &generic, &[]).err(), Some(Code::OpenFailed));
}

#[test]
fn rest_key_of_other_device_refused() {
    let random = &mut Counter(9300);
    let joined = join(random);
    let (unlock, vault) = keys(&joined.device);
    let other = [0x55u8; 16];
    let (other_unlock, other_vault) = (RestKey::derive(&PRF, &other, Purpose::Unlock).unwrap(), RestKey::derive(&PRF, &other, Purpose::Vault).unwrap());
    for (first, second) in [(&other_unlock, &vault), (&unlock, &other_vault), (&other_unlock, &other_vault)] {
        assert_eq!(joined.device.seal_rest(first, second, random).err(), Some(Code::WrongDevice));
    }
    // Keys of the right device in the wrong purposes.
    assert_eq!(joined.device.seal_rest(&vault, &unlock, random).err(), Some(Code::InvalidKey));
    assert_eq!(joined.device.seal_rest(&unlock, &unlock, random).err(), Some(Code::InvalidKey));
    let sealed = joined.device.seal_rest(&unlock, &vault, random).unwrap();
    let (id, account) = (*joined.device.id(), *joined.device.account());
    assert_eq!(WebDevice::open_rest(id, account, &other_unlock, &other_vault, &sealed.recipient, &sealed.scopes).err(), Some(Code::WrongDevice));
    assert_eq!(WebDevice::open_rest(id, account, &vault, &unlock, &sealed.recipient, &sealed.scopes).err(), Some(Code::InvalidKey));
    // The right device's keys from another passkey output don't open what was sealed.
    let (stranger, stranger_vault) = (RestKey::derive(&[8; 32], &id, Purpose::Unlock).unwrap(), RestKey::derive(&[8; 32], &id, Purpose::Vault).unwrap());
    assert_eq!(WebDevice::open_rest(id, account, &stranger, &stranger_vault, &sealed.recipient, &sealed.scopes).err(), Some(Code::OpenFailed));
}

#[test]
fn web_scope_wrap_planted_is_key_mismatch() {
    let random = &mut Counter(9400);
    let joined = join(random);
    let id = *joined.device.id();
    // A device that holds the recipient and no scope yet, as one that has just joined a later epoch.
    let fresh = || WebDevice::new(id, *joined.device.account(), Secret::copy_from(joined.device.recipient().expose()).unwrap());
    let wrap = joined.phone.root().seal_scope_wrap(&joined.chain, &id, "vault", 1, random).unwrap();
    let mut device = fresh();
    device.open_scope_wrap(&joined.chain, "vault", 1, &wrap).unwrap();
    assert_eq!(device.epochs(), [(String::from("vault"), 1)]);
    assert_eq!(device.scope_secret("vault", 1).unwrap().expose(), joined.device.scope_secret("vault", 1).unwrap().expose());
    // Anyone holding the entry's public key writes a wrap; only the secret an identity-signed head vouches for counts (PR2's vector).
    let entry = joined.chain.last().devices.iter().find(|entry| entry.id == id).unwrap().web.clone().unwrap();
    let public: [u8; 32] = entry.recipient.as_slice().try_into().unwrap();
    let planted = envelope::seal_scope_wrap(&Secret::copy_from(&[0x66; 32]).unwrap(), joined.chain.account(), &id, &public, "vault", 1, random).unwrap();
    let mut device = fresh();
    assert_eq!(device.open_scope_wrap(&joined.chain, "vault", 1, &planted).err(), Some(Code::KeyMismatch));
    assert_eq!(device.epochs(), Vec::<(String, u32)>::new());
    // A wrap for another scope or epoch than asked, and a chain of another account, are the core's refusals too.
    assert_eq!(device.open_scope_wrap(&joined.chain, "core", 1, &wrap).err(), Some(Code::WrongContext));
    let (_, _, _, other) = account_with_web_entries(random, &vault_plans(), 0, T0 + 1_000, Environment::STAGING);
    assert_eq!(device.open_scope_wrap(&other, "vault", 1, &wrap).err(), Some(Code::WrongAccount));
}

#[test]
fn web_seal_login_fill_equals_root() {
    let random = &mut Counter(9500);
    let joined = join(random);
    let (login, record, seed, seed_record) = records(&joined, random);
    let key = FillKey::generate("run-1", START, random).unwrap();
    let made = [4u8; 16];
    let served = ServedLogin { id: &login, version: 1, seen: Some(1), envelope: &record };
    let target = fill::Target { key: key.object(), run: "run-1", fill: &made, field: Field::Password, origin: FRAME, top: PAGE, exp: T0 + 300_000, now: T0 };
    let request = Request { fill: &made, field: Field::Password, origin: FRAME, top: PAGE, now: T0 + 1 };
    let from_root = joined.phone.root().seal_login_fill(&joined.chain, &served, &target, random).unwrap();
    let from_web = joined.device.seal_login_fill(&joined.chain, &served, &target, random).unwrap();
    let (a, b) = (key.open(&request, &from_root).unwrap(), key.open(&request, &from_web).unwrap());
    assert_eq!(a.password.as_deref().map(String::as_str), Some("correct horse battery staple"));
    assert_eq!(a.password, b.password);
    assert_eq!(a.username, b.username);
    assert_eq!(a.item, b.item);
    assert_eq!(from_root.len(), from_web.len());
    // The same refusals, in the same order, for the same targets (rules 126, 143 and 183).
    let refused = |target: &fill::Target<'_>, served: &ServedLogin<'_>, random: &mut Counter| {
        (
            joined.phone.root().seal_login_fill(&joined.chain, served, target, random).err(),
            joined.device.seal_login_fill(&joined.chain, served, target, random).err(),
        )
    };
    assert_eq!(refused(&fill::Target { run: "run-2", ..target }, &served, random), (Some(Code::WrongRun), Some(Code::WrongRun)));
    assert_eq!(refused(&fill::Target { field: Field::Code, ..target }, &served, random), (Some(Code::WrongKind), Some(Code::WrongKind)));
    assert_eq!(refused(&fill::Target { exp: T0 + 600_001, ..target }, &served, random), (Some(Code::InvalidObject), Some(Code::InvalidObject)));
    assert_eq!(
        refused(&fill::Target { origin: "https://accounts.example.com:8443", ..target }, &served, random),
        (Some(Code::WrongOrigin), Some(Code::WrongOrigin))
    );
    assert_eq!(refused(&target, &ServedLogin { seen: Some(2), ..served }, random), (Some(Code::StaleItem), Some(Code::StaleItem)));
    // A seed's record is no login's.
    let as_seed = ServedLogin { id: &seed, version: 1, seen: None, envelope: &seed_record };
    assert_eq!(refused(&target, &as_seed, random), (Some(Code::WrongContext), Some(Code::WrongContext)));

    // A seed's code, sealed the same way.
    let code_target = fill::CodeTarget { key: key.object(), run: "run-1", fill: &made, field: Field::Code, origin: FRAME, top: PAGE, now: T0 + 1 };
    let code_request = Request { field: Field::Code, ..request };
    let (root_code, web_code) = (
        joined.phone.root().seal_otp_fill(&joined.chain, &as_seed, &code_target, random).unwrap(),
        joined.device.seal_otp_fill(&joined.chain, &as_seed, &code_target, random).unwrap(),
    );
    let (a, b) = (key.open(&code_request, &root_code).unwrap(), key.open(&code_request, &web_code).unwrap());
    assert!(a.code.is_some());
    assert_eq!(a.code, b.code);
    assert_eq!(joined.device.seal_otp_fill(&joined.chain, &served, &code_target, random).err(), Some(Code::WrongContext));
    // The restored device fills the same.
    let restored = restore(&joined, random);
    assert!(restored.seal_login_fill(&joined.chain, &served, &target, random).is_ok());
}

#[test]
fn web_open_labels_wipes_password() {
    let random = &mut Counter(9600);
    let joined = join(random);
    let (login, record, seed, seed_record) = records(&joined, random);
    let place = Record { kind: "login", id: &login, version: 1 };
    let labels = joined.device.open_login_labels(&joined.chain, &place, None, &record).unwrap();
    assert!(!labels.contains("password") && !labels.contains("note"));
    assert_eq!(labels.get("has_password"), Some(&Value::Bool(true)));
    assert_eq!(labels.get("username").and_then(Value::as_text), Some("ana@example.com"));
    // As the phone lists its own vault (rule 195).
    assert_eq!(labels, joined.phone.root().open_login_labels(&joined.chain, &place, None, &record).unwrap());
    assert_eq!(joined.device.open_login_labels(&joined.chain, &place, Some(2), &record).err(), Some(Code::StaleItem));

    let site = vault_items::new_id(random).unwrap();
    let bank = Map::new().with("host", Value::text("bank.example.com")).unwrap();
    let blocked = joined.phone.root().seal_vault(&joined.chain, &Record { kind: "never-fill", id: &site, version: 1 }, &bank, T0 + 1, random).unwrap();
    let never = joined.device.open_login_labels(&joined.chain, &Record { kind: "never-fill", id: &site, version: 1 }, None, &blocked).unwrap();
    assert_eq!(never.get("host").and_then(Value::as_text), Some("bank.example.com"));

    // A seed's labels come from their own call, and never hold its secret; a card is no web device's.
    let seed_served = ServedLogin { id: &seed, version: 1, seen: None, envelope: &seed_record };
    let seed_labels = joined.device.open_otp_labels(&joined.chain, &seed_served).unwrap();
    assert_eq!(seed_labels.get("issuer").and_then(Value::as_text), Some("Example"));
    assert!(!seed_labels.contains("secret") && !seed_labels.contains("algorithm"));
    assert_eq!(
        joined.device.open_login_labels(&joined.chain, &Record { kind: otp::KIND, id: &seed, version: 1 }, None, &seed_record).err(),
        Some(Code::InvalidObject)
    );
    assert_eq!(
        joined.device.open_login_labels(&joined.chain, &Record { kind: "card", id: &login, version: 1 }, None, &record).err(),
        Some(Code::InvalidObject)
    );

    // A web device that doesn't hold the `vault` epoch reads nothing of it; an unlisted one isn't its recipient either.
    let bare = WebDevice::new(*joined.device.id(), *joined.device.account(), Secret::copy_from(joined.device.recipient().expose()).unwrap());
    assert_eq!(bare.open_login_labels(&joined.chain, &place, None, &record).err(), Some(Code::WrongRecipient));
    // A chain of another account: nothing opens.
    let (_, _, _, other) = account_with_web_entries(random, &vault_plans(), 0, T0 + 1_000, Environment::STAGING);
    assert_eq!(joined.device.open_login_labels(&other, &place, None, &record).err(), Some(Code::WrongAccount));
}

/// The members a request proof's `by` and a chain's last head name for the web device's keys.
fn kid(key: &PrivateKey) -> [u8; 32] {
    key_id(KeyAlg::Named("es256"), &key.public().unwrap()).unwrap()
}

fn request_digest() -> [u8; 32] {
    verify::request_digest("staging", "GET", "/v1/vault/records", b"").unwrap()
}

#[test]
fn web_request_proof_verifies() {
    let random = &mut Counter(9700);
    let joined = join(random);
    let (account, bundle, request) = (*joined.chain.account(), joined.chain.head().unwrap(), request_digest());
    let (by, public) = (kid(&joined.background), joined.background.public().unwrap());
    let (body, message) = web_device::request_proof_body(&account, &bundle, &by, &request, T0 + 5, random).unwrap();
    // The nonce is the core's: another body for the same request.
    assert_ne!(body, web_device::request_proof_body(&account, &bundle, &by, &request, T0 + 5, random).unwrap().0);
    let proof = web_device::proof_statement(ProofKind::Request, &body, &public, &joined.background.sign(&message, random).unwrap()).unwrap();
    let verified = verify::verify_request_proof(&joined.chain, &proof, &request, KeyNeed::Any, Some(T0 + 6)).unwrap();
    assert_eq!((verified.signed.device, verified.signed.role), (*joined.device.id(), Role::Background));
    assert_eq!(verified.at, T0 + 5);
    assert_eq!(verify::verify_request_proof(&joined.chain, &proof, &[1; 32], KeyNeed::Any, Some(T0 + 6)).err(), Some(Code::WrongRequest));
    // A proof by the entry's passkey key is no request proof (rule 250): the body can't be finished with the background key (`unknown_key`), and
    // one assembled around it is refused for its role before its signature is looked at.
    let listed = joined.chain.last().devices.iter().find(|entry| entry.id == *joined.device.id()).unwrap();
    let passkey = listed.keys.iter().find(|key| key.role == "passkey").unwrap().kid().unwrap();
    let (body, message) = web_device::request_proof_body(&account, &bundle, &passkey, &request, T0 + 5, random).unwrap();
    assert_eq!(
        web_device::proof_statement(ProofKind::Request, &body, &public, &joined.background.sign(&message, random).unwrap()).err(),
        Some(Code::UnknownKey)
    );
    let assembled = crate::make::assemble(ObjectType::RequestProof, &body, &[7; 64]).unwrap();
    assert_eq!(verify::verify_request_proof(&joined.chain, &assembled, &request, KeyNeed::Any, Some(T0 + 6)).err(), Some(Code::WrongKeyRole));
    // A time rule 48 refuses.
    assert_eq!(web_device::request_proof_body(&account, &bundle, &by, &request, u64::MAX, random).err(), Some(Code::InvalidObject));
}

#[test]
fn web_connection_proof_verifies() {
    let random = &mut Counter(9750);
    let joined = join(random);
    let (account, bundle) = (*joined.chain.account(), joined.chain.head().unwrap());
    let (aud, challenge) = ([3u8; 32], [4u8; 32]);
    let (by, public) = (kid(&joined.background), joined.background.public().unwrap());
    let (body, message) = web_device::connection_proof_body(&account, &bundle, &by, &aud, &challenge).unwrap();
    let proof = web_device::proof_statement(ProofKind::Connection, &body, &public, &joined.background.sign(&message, random).unwrap()).unwrap();
    let signed = verify::verify_connection(&joined.chain, &proof, &aud, &challenge, Some(T0 + 6)).unwrap();
    assert_eq!((signed.device, signed.role), (*joined.device.id(), Role::Background));
    assert_eq!(verify::verify_connection(&joined.chain, &proof, &[9; 32], &challenge, Some(T0 + 6)).err(), Some(Code::WrongAudience));
    assert_eq!(verify::verify_connection(&joined.chain, &proof, &aud, &[9; 32], Some(T0 + 6)).err(), Some(Code::WrongChallenge));
    // The two kinds are two objects: a connection body is no request proof.
    assert_eq!(
        web_device::proof_statement(ProofKind::Request, &body, &public, &joined.background.sign(&message, random).unwrap()).err(),
        Some(Code::WrongType)
    );
}

#[test]
fn web_proof_by_other_key_is_bad_signature() {
    let random = &mut Counter(9800);
    let joined = join(random);
    let (account, bundle, request) = (*joined.chain.account(), joined.chain.head().unwrap(), request_digest());
    let (by, public) = (kid(&joined.background), joined.background.public().unwrap());
    let (body, message) = web_device::request_proof_body(&account, &bundle, &by, &request, T0 + 5, random).unwrap();
    let stranger = PrivateKey::generate(random).unwrap();
    // Another key's signature over the message is a bad signature under the background key; a body naming another key is an unknown one.
    let forged = stranger.sign(&message, random).unwrap();
    assert_eq!(web_device::proof_statement(ProofKind::Request, &body, &public, &forged).err(), Some(Code::BadSignature));
    assert_eq!(web_device::proof_statement(ProofKind::Request, &body, &stranger.public().unwrap(), &forged).err(), Some(Code::UnknownKey));
    assert_eq!(web_device::proof_statement(ProofKind::Request, &body, &public, &forged[..63]).err(), Some(Code::BadSignature));
    assert_eq!(web_device::proof_statement(ProofKind::Request, &body, &[4; 65], &forged).err(), Some(Code::InvalidKey));
    // Any s is made low, as WebCrypto's may be high.
    let good = joined.background.sign(&message, random).unwrap();
    assert!(web_device::proof_statement(ProofKind::Request, &body, &public, &good).is_ok());
}

#[test]
fn web_seal_login_fill_takes_in_the_allowance_as_root() {
    // A login saved for one origin with the allowance `site` (rule 181) fills a sibling origin of its site, from the web device as from the
    // phone (rule 183): a web device that sealed with `saved_fill`'s exact-origin check would refuse it.
    let random = &mut Counter(9550);
    let joined = join(random);
    let login = vault_items::new_id(random).unwrap();
    let contents = origins()
        .with("username", Value::text("ana@example.com"))
        .unwrap()
        .with("password", Value::text("correct horse battery staple"))
        .unwrap()
        .with("allow", Value::text("site"))
        .unwrap();
    let record = joined.phone.root().seal_vault(&joined.chain, &Record { kind: "login", id: &login, version: 1 }, &contents, T0 + 1, random).unwrap();
    let key = FillKey::generate("run-1", START, random).unwrap();
    let made = [5u8; 16];
    let sibling = "https://accounts.example.com";
    let served = ServedLogin { id: &login, version: 1, seen: Some(1), envelope: &record };
    let target = fill::Target { key: key.object(), run: "run-1", fill: &made, field: Field::Password, origin: sibling, top: PAGE, exp: T0 + 300_000, now: T0 };
    let request = Request { fill: &made, field: Field::Password, origin: sibling, top: PAGE, now: T0 + 1 };
    let from_root = joined.phone.root().seal_login_fill(&joined.chain, &served, &target, random).unwrap();
    let from_web = joined.device.seal_login_fill(&joined.chain, &served, &target, random).unwrap();
    let (a, b) = (key.open(&request, &from_root).unwrap(), key.open(&request, &from_web).unwrap());
    assert_eq!(a.password.as_deref().map(String::as_str), Some("correct horse battery staple"));
    assert_eq!(a.password, b.password);
    // Another site is refused by both.
    let other = fill::Target { origin: "https://www.example.org", ..target };
    assert_eq!(joined.phone.root().seal_login_fill(&joined.chain, &served, &other, random).err(), Some(Code::WrongOrigin));
    assert_eq!(joined.device.seal_login_fill(&joined.chain, &served, &other, random).err(), Some(Code::WrongOrigin));
}

#[test]
fn locked_purpose_has_its_own_salt_and_key() {
    // Unlocking the device (the `unlock` PRF output) must never open the lock's secret sealed under the `locked` purpose.
    let salts = [Purpose::Unlock, Purpose::Vault, Purpose::Locked].map(|purpose| crate::web_rest::prf_salt(purpose).unwrap());
    assert!(salts[0] != salts[1] && salts[0] != salts[2] && salts[1] != salts[2]);
    assert_eq!(Purpose::parse("locked"), Ok(Purpose::Locked));
    assert_eq!(Purpose::Locked.as_str(), "locked");
    let (prf, id) = ([7u8; 32], [3u8; 16]);
    let locked = RestKey::derive(&prf, &id, Purpose::Locked).unwrap();
    let unlock = RestKey::derive(&prf, &id, Purpose::Unlock).unwrap();
    let sealed = locked.seal(b"ls", &mut Counter(5)).unwrap();
    assert_eq!(&locked.open(&sealed).unwrap()[..], b"ls");
    assert_eq!(unlock.open(&sealed).err(), Some(Code::OpenFailed));
}

#[test]
fn a_web_device_opens_a_lock_item_and_no_other_kind() {
    let random = &mut Counter(9700);
    let joined = join(random);
    let (login, login_record, seed, seed_record) = records(&joined, random);
    let made = lock::make(random).unwrap();
    let id = vault_items::new_id(random).unwrap();
    let sealed = joined
        .phone
        .root()
        .seal_vault(&joined.chain, &Record { kind: lock::KIND, id: &id, version: 1 }, &lock::contents(&made).unwrap(), T0 + 1, random)
        .unwrap();
    let place = Record { kind: lock::KIND, id: &id, version: 1 };

    // The device a full device's lock item was sealed for gives the lock back whole, once restored from its rest too.
    for device in [&joined.device, &restore(&joined, random)] {
        let opened = device.open_lock_item(&joined.chain, &place, None, &sealed).unwrap();
        assert_eq!((opened.id, opened.kid, opened.lp), (made.id, made.kid, made.lp));
        assert_eq!(opened.ls.expose(), made.ls.expose());
    }
    assert_eq!(joined.device.open_lock_item(&joined.chain, &place, Some(2), &sealed).err(), Some(Code::StaleItem));
    assert_eq!(
        joined.device.open_lock_item(&joined.chain, &Record { kind: lock::KIND, id: "AAAAAAAAAAAAAAAAAAAAAA", version: 1 }, None, &sealed).err(),
        Some(Code::WrongContext)
    );

    // Every other kind is refused before anything is opened: a record that would open, and one that never could, give the same refusal.
    for (kind, id, record) in [
        ("login", login.as_str(), &login_record),
        (otp::KIND, seed.as_str(), &seed_record),
        ("card", id.as_str(), &sealed),
        ("never-fill", id.as_str(), &sealed),
    ] {
        let place = Record { kind, id, version: 1 };
        assert_eq!(joined.device.open_lock_item(&joined.chain, &place, None, record).err(), Some(Code::InvalidObject), "{kind}");
        assert_eq!(joined.device.open_lock_item(&joined.chain, &place, None, &[0u8; 8]).err(), Some(Code::InvalidObject), "{kind} unopened");
    }
    // The login itself opens where it belongs, so the refusal above is the kind check's and not a broken record's.
    assert!(joined.device.open_login_labels(&joined.chain, &Record { kind: "login", id: &login, version: 1 }, None, &login_record).is_ok());
    // A lock's envelope placed as a login fails the vault's own place check, and a login's as a lock does too.
    assert_eq!(joined.device.open_login_labels(&joined.chain, &Record { kind: "login", id: &id, version: 1 }, None, &sealed).err(), Some(Code::WrongContext));
    assert_eq!(
        joined.device.open_lock_item(&joined.chain, &Record { kind: lock::KIND, id: &login, version: 1 }, None, &login_record).err(),
        Some(Code::WrongContext)
    );
}

/// The context a phone gives its own store's envelopes (rule 199), built apart from the core's, as the app builds it.
fn phone_cache_context(device: &[u8; 16], slot: &str) -> Map {
    let device = crate::b64u::encode(device);
    Map::new().with("use", Value::text("device-cache")).unwrap().with("device", Value::text(&device)).unwrap().with("slot", Value::text(slot)).unwrap()
}

#[test]
fn a_web_device_seals_its_store_of_chats_as_a_phone_seals_its_own() {
    let random = &mut Counter(9800);
    let joined = join(random);
    let (device, chain, now) = (&joined.device, &joined.chain, T0 + 10);
    let plaintext = b"what waits to be sent";
    let sealed = device.seal_chats(chain, "outbox:1", plaintext, now, random).unwrap();
    assert_eq!(device.open_chats(chain, "outbox:1", &sealed).unwrap().as_slice(), plaintext);
    // Each seal is fresh, and the device restored from its rest at a later visit opens it.
    assert_ne!(device.seal_chats(chain, "outbox:1", plaintext, now, random).unwrap(), sealed);
    assert_eq!(restore(&joined, random).open_chats(chain, "outbox:1", &sealed).unwrap().as_slice(), plaintext);

    // The envelope is rule 199's: authenticated, to the current `vault` epoch, with this device's id and the slot as its context. A phone's core
    // opens it with the same context, and what the phone's core seals with it opens here: the shape is one.
    let header = envelope::Header::decode(&sealed).unwrap();
    assert!(header.auth);
    assert_eq!(header.ctx, phone_cache_context(device.id(), "outbox:1"));
    let vault = keyring::current_epoch(chain, CHATS_SCOPE, now).unwrap();
    assert_eq!(header.kid, key_id(KeyAlg::Kem(vault.kem), &vault.pk).unwrap());
    let root = joined.phone.root();
    let opened = root.open(chain, CHATS_SCOPE, &phone_cache_context(device.id(), "outbox:1"), &sealed, Authentication::Required).unwrap();
    assert_eq!(opened.plaintext.as_slice(), plaintext);
    let by_phone = root.seal(chain, CHATS_SCOPE, &phone_cache_context(device.id(), "#index"), b"index", now, random).unwrap();
    assert_eq!(device.open_chats(chain, "#index", &by_phone).unwrap().as_slice(), b"index");

    // No key comes back in it: not the `vault` secret, the recipient secret or any other scope secret this device holds, and not the plaintext.
    let mut secrets: Vec<Vec<u8>> = Vec::from([device.recipient().expose().to_vec()]);
    for (scope, epoch) in device.epochs() {
        secrets.push(device.scope_secret(&scope, epoch).unwrap().expose().to_vec());
    }
    for secret in &secrets {
        assert!(!sealed.windows(secret.len()).any(|window| window == secret.as_slice()));
    }
    assert!(!sealed.windows(plaintext.len()).any(|window| window == plaintext));
}

#[test]
fn a_store_envelope_opens_only_as_its_slot_device_use_and_account() {
    let random = &mut Counter(9900);
    let joined = join(random);
    let (device, chain, now) = (&joined.device, &joined.chain, T0 + 10);
    let sealed = device.seal_chats(chain, "chat:7", b"seven", now, random).unwrap();

    // Another slot: one slot's envelope never opens as another's.
    for slot in ["chat:8", "chat:70", "#index", "chat:7 "] {
        let expected = if slot.ends_with(' ') { Code::Malformed } else { Code::WrongContext };
        assert_eq!(device.open_chats(chain, slot, &sealed).err(), Some(expected), "{slot:?}");
    }

    // Another device of the account, holding the same `vault` secret: its context names its own id, so this device's envelope doesn't open there,
    // nor its envelope here.
    let mut other = WebDevice::new([0x5a; 16], *device.account(), Secret::copy_from(&[3; 32]).unwrap());
    for (scope, epoch) in device.epochs() {
        other.insert_scope(&scope, epoch, Secret::copy_from(device.scope_secret(&scope, epoch).unwrap().expose()).unwrap()).unwrap();
    }
    assert_eq!(other.open_chats(chain, "chat:7", &sealed).err(), Some(Code::WrongContext));
    let theirs = other.seal_chats(chain, "chat:7", b"theirs", now, random).unwrap();
    assert_eq!(device.open_chats(chain, "chat:7", &theirs).err(), Some(Code::WrongContext));

    // Another use under `vault`: a vault record, or a device-cache envelope of another device that the phone sealed, is refused by its context.
    let (login, record, _, _) = records(&joined, random);
    assert_eq!(device.open_chats(chain, &login, &record).err(), Some(Code::WrongContext));
    let phones = joined.phone.root().seal(chain, CHATS_SCOPE, &phone_cache_context(&[1; 16], "chat:7"), b"phone", now, random).unwrap();
    assert_eq!(device.open_chats(chain, "chat:7", &phones).err(), Some(Code::WrongContext));

    // Another scope: the same context under `core` is no `vault` epoch's (`wrong_recipient`). Another account's chain is refused first, and an
    // envelope of another account names no epoch this chain lists.
    let in_core = joined.phone.root().seal(chain, "core", &phone_cache_context(device.id(), "chat:7"), b"core", now, random).unwrap();
    assert_eq!(device.open_chats(chain, "chat:7", &in_core).err(), Some(Code::WrongRecipient));
    let elsewhere = join(&mut Counter(9950));
    assert_eq!(device.open_chats(&elsewhere.chain, "chat:7", &sealed).err(), Some(Code::WrongAccount));
    assert_eq!(device.seal_chats(&elsewhere.chain, "chat:7", b"x", now, random).err(), Some(Code::WrongAccount));
    let foreign = elsewhere.device.seal_chats(&elsewhere.chain, "chat:7", b"x", now, random).unwrap();
    assert_eq!(device.open_chats(chain, "chat:7", &foreign).err(), Some(Code::WrongRecipient));

    // Unauthenticated, as anyone holding only the bundle could write one: refused. A changed byte doesn't open.
    let ctx = phone_cache_context(device.id(), "chat:7");
    let unauthenticated = keyring::seal_to_current(chain, CHATS_SCOPE, &ctx, b"planted", now, random).unwrap();
    assert_eq!(device.open_chats(chain, "chat:7", &unauthenticated).err(), Some(Code::NotAuthenticated));
    let mut changed = sealed.clone();
    let last = changed.len() - 1;
    changed[last] ^= 1;
    assert!(device.open_chats(chain, "chat:7", &changed).is_err());
    assert_eq!(device.open_chats(chain, "chat:7", &sealed).unwrap().as_slice(), b"seven");
}

#[test]
fn a_store_slot_is_rule_199s_and_vault_must_be_held() {
    let random = &mut Counter(9960);
    let joined = join(random);
    let (device, chain, now) = (&joined.device, &joined.chain, T0 + 10);
    let longest = "a".repeat(SLOT_MOST);
    for slot in ["#index", "page:abc", longest.as_str()] {
        let sealed = device.seal_chats(chain, slot, b"ok", now, random).unwrap();
        assert_eq!(device.open_chats(chain, slot, &sealed).unwrap().as_slice(), b"ok", "{slot}");
    }
    let too_long = "a".repeat(SLOT_MOST + 1);
    for slot in ["", "a b", "tab\t", "caf\u{e9}", "line\n", too_long.as_str()] {
        assert_eq!(device.seal_chats(chain, slot, b"no", now, random).err(), Some(Code::Malformed), "{slot:?}");
        assert_eq!(device.open_chats(chain, slot, &[0; 8]).err(), Some(Code::Malformed), "{slot:?}");
    }
    // A device that holds no `vault` epoch seals and opens nothing of the store.
    let bare = WebDevice::new(*device.id(), *device.account(), Secret::copy_from(device.recipient().expose()).unwrap());
    assert_eq!(bare.seal_chats(chain, "chat:1", b"no", now, random).err(), Some(Code::WrongRecipient));
    let sealed = device.seal_chats(chain, "chat:1", b"yes", now, random).unwrap();
    assert_eq!(bare.open_chats(chain, "chat:1", &sealed).err(), Some(Code::WrongRecipient));
    // One whose `vault` secret isn't the epoch's the head lists seals nothing that would never open.
    let mut wrong = WebDevice::new(*device.id(), *device.account(), Secret::copy_from(device.recipient().expose()).unwrap());
    for (scope, epoch) in device.epochs() {
        wrong.insert_scope(&scope, epoch, Secret::copy_from(&[9; 32]).unwrap()).unwrap();
    }
    assert_eq!(wrong.seal_chats(chain, "chat:1", b"no", now, random).err(), Some(Code::KeyMismatch));
}
