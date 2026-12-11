//! What a phone does, through its instance's calls with the operating system's randomness: the platform's keys (P-256 keys of the library
//! here, standing in for the Secure Enclave's or the Keystore's) make an account's device, the core builds what each key signs and finishes it
//! with the platform's DER signature, the device comes back from its vault at the next launch, a second phone joins with the recovery words,
//! and a phone that kept a dev device's file hands its account to platform keys. The activation runs in an instance of its own, as your
//! Sylo's object runs one.

// Test code throughout, so Clippy takes the helpers' unwraps and panics as the tests' own.
#![cfg(test)]

use std::collections::BTreeMap;
use std::sync::Arc;

use p256::ecdsa::signature::hazmat::PrehashSigner as _;
use p256::ecdsa::{Signature, SigningKey};
use p256::elliptic_curve::PrimeField as _;
use p256::elliptic_curve::point::AffineCoordinates as _;
use p256::elliptic_curve::sec1::{FromSec1Point as _, ToSec1Point as _};
use p256::{AffinePoint, ProjectivePoint, Scalar};
use sylo_crypto_core::dev::DevDevice;
use sylo_crypto_core::hash::sha256;
use sylo_crypto_core::random::Random;
use sylo_crypto_mobile::Instance;
use sylo_crypto_wasm::tape::{self, Tape};

const T0: i64 = 1_790_000_000_000;
/// Punctuation, shell metacharacters, and non-ASCII: what a login password may hold, as a person types it.
const PASSWORD: &str = "SuperSecret_Pass!&%$\"'\\ sauce é漢🙂";
const HOUR: i64 = 3_600_000;

fn map(members: Vec<(&str, Tape)>) -> Tape {
    Tape::Map(members.into_iter().map(|(name, value)| (String::from(name), value)).collect::<BTreeMap<_, _>>())
}

/// Runs a call that must succeed, giving its results.
fn ok(instance: &Instance, operation: &str, args: Vec<(&str, Tape)>) -> Tape {
    let (status, output) = call(instance, operation, args);
    assert_eq!(status, 0, "{operation}: {output:?}");
    output
}

fn call(instance: &Instance, operation: &str, args: Vec<(&str, Tape)>) -> (u8, Tape) {
    let mut request = Vec::new();
    tape::write(&Tape::Array(vec![Tape::text(operation), map(args)]), &mut request).unwrap();
    let outcome = instance.call(request);
    (outcome.status, tape::read(&outcome.output).unwrap())
}

fn member(value: &Tape, name: &str) -> Tape {
    let Tape::Map(members) = value else { panic!("not a map: {value:?}") };
    members.get(name).unwrap_or_else(|| panic!("no {name} in {value:?}")).clone()
}

fn bytes(value: &Tape) -> Vec<u8> {
    let Tape::Bytes(bytes) = value else { panic!("not bytes: {value:?}") };
    bytes.clone()
}

fn instance(environment: &str) -> Arc<Instance> {
    let instance = Instance::new();
    ok(&instance, "instance.init", vec![("environment", Tape::text(environment))]);
    instance
}

fn scope(name: &str) -> Tape {
    map(vec![("scope", Tape::text(name)), ("epoch", Tape::Int(1))])
}

/// A deterministic stand-in for the platform's key generation.
struct Seeds(u64);

impl Random for Seeds {
    fn fill(&mut self, out: &mut [u8]) -> Result<(), sylo_crypto_core::Code> {
        for chunk in out.chunks_mut(32) {
            self.0 = self.0.wrapping_add(1);
            chunk.copy_from_slice(&sha256(&self.0.to_le_bytes())[..chunk.len()]);
        }
        Ok(())
    }
}

fn scalar(seeds: &mut Seeds) -> [u8; 32] {
    let mut bytes = [0u8; 32];
    seeds.fill(&mut bytes).unwrap();
    bytes
}

/// The platform's keys of one device, by role, and its vault key.
struct Platform {
    keys: Vec<(&'static str, SigningKey)>,
    vault: Scalar,
}

impl Platform {
    fn new(roles: &[&'static str], seed: u64) -> Self {
        // Seeds far apart, so no two platforms share a key (rule 60 refuses a key listed twice).
        let seeds = &mut Seeds(seed.wrapping_mul(1000));
        let keys = roles.iter().map(|role| (*role, SigningKey::from_slice(&scalar(seeds)).unwrap())).collect();
        Self { keys, vault: Option::<Scalar>::from(Scalar::from_repr(scalar(seeds).into())).unwrap() }
    }

    /// What `device.create` takes: each key's role and public half.
    fn public(&self) -> Tape {
        Tape::Array(
            self.keys
                .iter()
                .map(|(role, key)| map(vec![("role", Tape::text(role)), ("pk", Tape::bytes(key.verifying_key().to_sec1_point(false).as_bytes()))]))
                .collect(),
        )
    }

    fn key(&self, role: &str) -> &SigningKey {
        &self.keys.iter().find(|(held, _)| *held == role).unwrap().1
    }

    /// `SHA256withECDSA` or `ecdsaSignatureMessageX962SHA256`: the message hashed once and signed, as DER, with whatever s it got.
    fn sign(&self, role: &str, message: &[u8]) -> Vec<u8> {
        der(&self.key(role).sign_prehash(&sha256(message)).unwrap())
    }

    #[expect(clippy::arithmetic_side_effects, reason = "P-256's group law is modular")]
    fn vault_pk(&self) -> Vec<u8> {
        (ProjectivePoint::GENERATOR * self.vault).to_affine().to_sec1_point(false).as_bytes().to_vec()
    }

    /// ECDH with the vault key: the x-coordinate of its product with a point.
    #[expect(clippy::arithmetic_side_effects, reason = "P-256's group law is modular")]
    fn agree(&self, point: &[u8]) -> Vec<u8> {
        (ProjectivePoint::from(AffinePoint::from_sec1_bytes(point).unwrap()) * self.vault).to_affine().x().to_vec()
    }
}

fn der_integer(value: &[u8]) -> Vec<u8> {
    let start = value.iter().position(|byte| *byte != 0).unwrap_or(value.len().saturating_sub(1));
    let mut digits = value[start..].to_vec();
    if digits[0] & 0x80 != 0 {
        digits.insert(0, 0);
    }
    [vec![0x02, u8::try_from(digits.len()).unwrap()], digits].concat()
}

/// The DER of r and s, as hardware gives a signature.
fn der_of(r: &[u8], s: &[u8]) -> Vec<u8> {
    let body = [der_integer(r), der_integer(s)].concat();
    [vec![0x30, u8::try_from(body.len()).unwrap()], body].concat()
}

/// The DER of a signature with its low s.
fn der(signature: &Signature) -> Vec<u8> {
    let raw = signature.normalize_s().to_bytes();
    der_of(&raw[..32], &raw[32..])
}

/// The DER of a signature with its s made high (n - s of the low one), as hardware may give it.
#[expect(clippy::arithmetic_side_effects, reason = "a scalar's negation is modulo the curve's order")]
fn der_high(signature: &Signature) -> Vec<u8> {
    let low = signature.normalize_s();
    der_of(&low.to_bytes()[..32], &(-*low.s()).to_repr())
}

/// What the app does for every object a device key signs: the core prepares it, the platform signs, the core finishes it.
fn signed(phone: &Instance, platform: &Platform, device: &Tape, kind: &str, members: Tape, role: &'static str) -> Tape {
    let prepared = ok(phone, "device.prepare", vec![("handle", device.clone()), ("type", Tape::text(kind)), ("members", members), ("role", Tape::text(role))]);
    let signature = platform.sign(role, &bytes(&member(&prepared, "message")));
    let finishing = vec![("handle", device.clone()), ("type", Tape::text(kind)), ("role", Tape::text(role)), ("body", member(&prepared, "body"))];
    member(&ok(phone, "device.finish", [finishing, vec![("signature", Tape::Bytes(signature))]].concat()), "signed")
}

fn epochs() -> Tape {
    Tape::Array(["conversation", "core"].map(|name| map(vec![("scope", Tape::text(name)), ("epoch", Tape::Int(1)), ("from", Tape::Int(T0))])).to_vec())
}

/// A phone's new account: its device made with the platform's keys, and the genesis it signed.
fn account(phone: &Instance, platform: &Platform) -> (Tape, Tape) {
    let device = member(&ok(phone, "device.create", vec![("keys", platform.public())]), "handle");
    let head = member(&ok(phone, "device.genesis", vec![("handle", device.clone()), ("at", Tape::Int(T0)), ("epochs", epochs())]), "head");
    (device, head)
}

#[test]
fn a_phone_makes_an_account_with_platform_keys_proves_a_request_and_hands_a_session_to_your_sylo() {
    let phone = instance("staging");
    let platform = Platform::new(&["background", "biometric", "passcode"], 1);
    let (device, head) = account(&phone, &platform);
    // No dev device in it: production takes the chain.
    assert_eq!(call(&instance("production"), "chain.open", vec![("heads", Tape::Array(vec![head.clone()])), ("pinned", Tape::Null)]).0, 0);
    let opened = ok(&phone, "chain.open", vec![("heads", Tape::Array(vec![head.clone()])), ("pinned", Tape::Null)]);
    let (chain, account) = (member(&opened, "handle"), member(&opened, "account"));
    let bundle = member(&ok(&phone, "chain.last", vec![("chain", chain.clone())]), "head");

    let body = ("body", Tape::bytes(b"{}"));
    let digest = member(&ok(&phone, "request.digest", vec![("method", Tape::text("POST")), ("target", Tape::text("/v1/devices")), body]), "digest");
    let proof_members = map(vec![("account", account.clone()), ("bundle", bundle.clone()), ("request", digest.clone()), ("at", Tape::Int(T0))]);
    let proof = signed(&phone, &platform, &device, "request-proof", proof_members, "background");
    let verified = ok(&phone, "request_proof.verify", vec![("chain", chain.clone()), ("proof", proof), ("request", digest), ("presence", Tape::Bool(false))]);
    assert_eq!(member(&verified, "role"), Tape::text("background"));

    let sylo = instance("staging");
    let activation = ok(&sylo, "activation.create", vec![]);
    let sylo_chain = member(&ok(&sylo, "chain.open", vec![("heads", Tape::Array(vec![head])), ("pinned", Tape::Null)]), "handle");
    let scopes = Tape::Array(vec![scope("conversation"), scope("core")]);
    let session = map(vec![
        ("kind", Tape::text("session")),
        ("account", account),
        ("bundle", bundle),
        ("scopes", scopes.clone()),
        ("nbf", Tape::Int(T0)),
        ("exp", Tape::Int(T0 + HOUR)),
        ("reads", Tape::Int(100)),
        ("aud", member(&activation, "id")),
    ]);
    let intent = signed(&phone, &platform, &device, "intent", session, "background");
    let sealing = vec![("handle", device.clone()), ("activationKey", member(&activation, "keyObject")), ("intent", intent.clone())];
    let sealed = member(&ok(&phone, "device.seal_intent_keys", sealing), "sealed");
    let keys = vec![("handle", member(&activation, "handle")), ("chain", sylo_chain.clone()), ("intent", intent), ("now", Tape::Int(T0 + 1))];
    let released = ok(&sylo, "activation.open_intent_keys", [keys, vec![("sealed", sealed)]].concat());
    assert_eq!(member(&released, "released"), scopes);
    assert_eq!(member(&released, "role"), Tape::text("background"));

    let ctx = map(vec![
        ("use", Tape::text("record")),
        ("scope", Tape::text("conversation")),
        ("kind", Tape::text("message")),
        ("id", Tape::text("m1")),
        ("version", Tape::Int(1)),
    ]);
    let written = vec![("handle", member(&activation, "handle")), ("chain", sylo_chain), ("scope", Tape::text("conversation")), ("ctx", ctx.clone())];
    let envelope =
        member(&ok(&sylo, "activation.seal", [written, vec![("plaintext", Tape::bytes(b"see you at 7")), ("now", Tape::Int(T0 + 2))]].concat()), "envelope");
    let reading = vec![("handle", device), ("chain", chain), ("scope", Tape::text("conversation")), ("ctx", ctx), ("envelope", envelope)];
    let read = ok(&phone, "device.open", [reading, vec![("authenticated", Tape::Bool(true))]].concat());
    assert_eq!(member(&read, "plaintext"), Tape::bytes(b"see you at 7"));
}

#[test]
fn a_high_s_is_made_low_and_a_signature_by_another_key_is_refused_through_the_binding() {
    let phone = instance("staging");
    let platform = Platform::new(&["background", "passcode"], 2);
    let (device, head) = account(&phone, &platform);
    let opened = ok(&phone, "chain.open", vec![("heads", Tape::Array(vec![head])), ("pinned", Tape::Null)]);
    let (chain, account) = (member(&opened, "handle"), member(&opened, "account"));
    let bundle = member(&ok(&phone, "chain.last", vec![("chain", chain.clone())]), "head");
    let digest = Tape::bytes(&[9; 32]);
    let members = map(vec![("account", account), ("bundle", bundle), ("request", digest.clone()), ("at", Tape::Int(T0))]);
    let prepared = ok(
        &phone,
        "device.prepare",
        vec![("handle", device.clone()), ("type", Tape::text("request-proof")), ("members", members), ("role", Tape::text("background"))],
    );
    let message = bytes(&member(&prepared, "message"));
    let finish = |signature: Vec<u8>, role: &str| {
        let args = vec![("handle", device.clone()), ("type", Tape::text("request-proof")), ("role", Tape::text(role)), ("body", member(&prepared, "body"))];
        call(&phone, "device.finish", [args, vec![("signature", Tape::Bytes(signature))]].concat())
    };
    let high = der_high(&platform.key("background").sign_prehash(&sha256(&message)).unwrap());
    let (status, finished) = finish(high, "background");
    assert_eq!(status, 0, "{finished:?}");
    let proof = member(&finished, "signed");
    let checked = call(&phone, "request_proof.verify", vec![("chain", chain), ("proof", proof), ("request", digest), ("presence", Tape::Bool(false))]);
    assert_eq!(checked.0, 0, "{checked:?}");
    assert_eq!(finish(platform.sign("passcode", &message), "background"), (1, Tape::text("bad_signature")));
    assert_eq!(finish(platform.sign("background", &message), "passcode"), (1, Tape::text("unknown_key")));
    assert_eq!(finish(vec![0x30, 0], "background"), (1, Tape::text("bad_signature")));
    let approval = call(
        &phone,
        "device.prepare",
        vec![("handle", device), ("type", Tape::text("approval")), ("members", map(vec![])), ("role", Tape::text("background"))],
    );
    assert_eq!(approval.0, 1, "an empty approval is refused before the platform is asked");
}

#[test]
fn a_phones_device_comes_back_from_its_vault_in_a_new_instance_and_its_file_never_leaves() {
    let phone = instance("staging");
    let platform = Platform::new(&["background", "biometric"], 3);
    let (device, _) = account(&phone, &platform);
    let info = ok(&phone, "device.info", vec![("handle", device.clone())]);
    let Tape::Map(members) = &info else { panic!("not a map") };
    assert_eq!(
        members.keys().map(String::as_str).collect::<Vec<_>>(),
        ["id", "identity", "identityKid", "keys", "marker"],
        "public keys, ids and the marker only"
    );
    let vault = member(&ok(&phone, "device.seal_vault", vec![("handle", device), ("vaultPk", Tape::bytes(&platform.vault_pk()))]), "vault");
    assert_eq!(member(&ok(&phone, "device.vault_key", vec![("vault", vault.clone())]), "vaultPk"), Tape::bytes(&platform.vault_pk()));

    let relaunched = instance("staging");
    let request = ok(&relaunched, "device.vault_request", vec![("vault", vault.clone())]);
    let shared = platform.agree(&bytes(&member(&request, "point")));
    let opening = vec![("request", member(&request, "handle")), ("vault", vault.clone()), ("shared", Tape::Bytes(shared.clone()))];
    let restored = member(&ok(&relaunched, "device.open_vault", opening.clone()), "handle");
    assert_eq!(ok(&relaunched, "device.info", vec![("handle", restored)]), info);
    assert_eq!(call(&relaunched, "device.open_vault", opening).0, 2, "a request opens one vault");
    let other = ok(&relaunched, "device.vault_request", vec![("vault", vault.clone())]);
    let stranger = Platform::new(&["background", "biometric"], 4);
    let refused = vec![("request", member(&other, "handle")), ("vault", vault), ("shared", Tape::Bytes(stranger.agree(&bytes(&member(&other, "point")))))];
    assert_eq!(call(&relaunched, "device.open_vault", refused), (1, Tape::text("open_failed")));

    // A dev device's file never leaves a native instance; it goes in once, to move to platform keys.
    let dev = member(&ok(&relaunched, "dev.create", vec![]), "handle");
    assert_eq!(call(&relaunched, "dev.export", vec![("handle", dev)]).0, 2);
    for operation in ["service_key.create", "service_key.import", "keyrelease.create", "keyrelease.import"] {
        assert_eq!(call(&relaunched, operation, vec![]).0, 2, "{operation}");
    }
}

#[test]
fn a_second_phone_joins_with_the_recovery_words_and_its_own_platform_keys() {
    let first = instance("staging");
    let first_platform = Platform::new(&["background", "biometric", "passcode"], 5);
    let (device, head) = account(&first, &first_platform);
    let chain = member(&ok(&first, "chain.open", vec![("heads", Tape::Array(vec![head.clone()])), ("pinned", Tape::Null)]), "handle");
    let recovery = ok(&first, "device.recovery", vec![("handle", device.clone()), ("chain", chain)]);

    let second = instance("staging");
    let second_platform = Platform::new(&["background", "passcode"], 6);
    let opened = ok(&second, "chain.open", vec![("heads", Tape::Array(vec![head.clone()])), ("pinned", Tape::Null)]);
    let joining = vec![("chain", member(&opened, "handle")), ("words", member(&recovery, "words")), ("wrap", member(&recovery, "wrap"))];
    let joined = member(&ok(&second, "device.recover", [joining, vec![("keys", second_platform.public())]].concat()), "handle");
    let identity = |instance: &Instance, handle: &Tape| member(&ok(instance, "device.info", vec![("handle", handle.clone())]), "identity");
    assert_eq!(identity(&second, &joined), identity(&first, &device));

    let mut devices = vec![
        member(&ok(&first, "device.device_entry", vec![("handle", device)]), "entry"),
        member(&ok(&second, "device.device_entry", vec![("handle", joined.clone())]), "entry"),
    ];
    devices.sort_by_key(|entry| bytes(&member(entry, "id")));
    let last = ok(&second, "chain.last", vec![("chain", member(&opened, "handle"))]);
    let scopes = Tape::Array(
        ["conversation", "core"]
            .map(|name| {
                let plan = vec![("handle", joined.clone()), ("scope", Tape::text(name)), ("epoch", Tape::Int(1)), ("from", Tape::Int(T0))];
                member(&ok(&second, "device.epoch_entry", plan), "entry")
            })
            .to_vec(),
    );
    let members = map(vec![
        ("seq", Tape::Int(1)),
        ("account", member(&opened, "account")),
        ("prev", member(&last, "head")),
        ("at", Tape::Int(T0 + 1)),
        ("devices", Tape::Array(devices)),
        ("scopes", scopes),
    ]);
    let added = member(&ok(&second, "device.sign_head", vec![("handle", joined), ("members", members)]), "head");
    let production = instance("production");
    assert_eq!(call(&production, "chain.open", vec![("heads", Tape::Array(vec![head, added])), ("pinned", Tape::Null)]).0, 0);
}

#[test]
fn a_phone_that_kept_a_dev_devices_file_hands_its_account_to_platform_keys() {
    let file = DevDevice::generate(&mut Seeds(70)).unwrap().export().unwrap();
    let phone = instance("staging");
    let dev = member(&ok(&phone, "dev.import", vec![("file", Tape::bytes(&file))]), "handle");
    let platform = Platform::new(&["background", "passcode"], 7);
    let device = member(&ok(&phone, "device.from_dev", vec![("dev", dev.clone()), ("keys", platform.public())]), "handle");
    let dev_info = ok(&phone, "dev.info", vec![("handle", dev.clone())]);
    let info = ok(&phone, "device.info", vec![("handle", device)]);
    assert_eq!(member(&info, "identity"), member(&dev_info, "identity"));
    assert_ne!(member(&info, "id"), member(&dev_info, "id"));
    ok(&phone, "drop", vec![("handle", dev), ("kind", Tape::text("dev"))]);
}

#[test]
fn a_platform_device_hands_its_account_to_another_platform_device_with_new_keys() {
    let phone = instance("staging");
    let first = Platform::new(&["background", "passcode"], 7);
    let device = member(&ok(&phone, "device.create", vec![("keys", first.public())]), "handle");
    let second = Platform::new(&["background", "biometric", "passcode"], 9);
    let moved = member(&ok(&phone, "device.from_platform", vec![("device", device.clone()), ("keys", second.public())]), "handle");
    let before = ok(&phone, "device.info", vec![("handle", device)]);
    let after = ok(&phone, "device.info", vec![("handle", moved)]);
    assert_eq!(member(&after, "identity"), member(&before, "identity"));
    assert_ne!(member(&after, "id"), member(&before, "id"));
}

#[test]
fn a_new_phone_joins_through_a_phone_of_the_account_by_its_code_and_a_browser_by_its_session_key() {
    let (approver, joiner) = (instance("staging"), instance("staging"));
    let platform = Platform::new(&["background", "biometric", "passcode"], 7);
    let (device, head) = account(&approver, &platform);
    let chain = member(&ok(&approver, "chain.open", vec![("heads", Tape::Array(vec![head.clone()])), ("pinned", Tape::Null)]), "handle");
    let exp = Tape::Int(T0 + 60_000);
    let terms = |kind: &str| vec![("kind", Tape::text(kind)), ("initiator", Tape::text("joiner")), ("exp", exp.clone())];
    let handshake = |kind: &str| {
        let made = ok(&joiner, "pairing.create", terms(kind));
        let joining = [terms(kind), vec![("pairing", member(&made, "pairing")), ("secret", member(&made, "secret"))]].concat();
        let scanned = ok(&approver, "pairing.join", joining);
        let (mine, theirs) = (member(&made, "handle"), member(&scanned, "handle"));
        ok(&joiner, "pairing.finish", vec![("handle", mine.clone()), ("peer", member(&scanned, "share")), ("now", Tape::Int(T0))]);
        ok(&approver, "pairing.finish", vec![("handle", theirs.clone()), ("peer", member(&made, "share")), ("now", Tape::Int(T0))]);
        (mine, theirs)
    };

    // A new phone: its platform's keys offered, the person's biometric key co-signing the head that lists it.
    let (mine, theirs) = handshake("device");
    let new_phone = Platform::new(&["background", "biometric"], 8);
    let offer = ok(&joiner, "pairing.offer", vec![("handle", mine.clone()), ("label", Tape::text("Pixel 9")), ("keys", new_phone.public())]);
    let opened = ok(&approver, "pairing.open_offer", vec![("handle", theirs.clone()), ("chain", chain.clone()), ("box", member(&offer, "box"))]);
    let entry = member(&opened, "device");
    assert_eq!(entry, member(&offer, "entry"));
    let members = member(&ok(&approver, "chain.change_members", vec![("chain", chain.clone()), ("add", entry.clone()), ("at", Tape::Int(T0 + 1))]), "members");
    let statement = signed(&approver, &platform, &device, "device-change", members, "biometric");
    let signing = vec![("handle", device.clone()), ("chain", chain.clone()), ("statement", statement), ("entry", entry), ("at", Tape::Int(T0 + 1))];
    let added = member(&ok(&approver, "device.sign_change_head", signing), "head");
    let transfer = vec![("handle", theirs), ("chain", chain.clone()), ("head", added.clone()), ("device", device.clone())];
    let sealed = member(&ok(&approver, "pairing.transfer_device", transfer), "box");
    let arrived = ok(&joiner, "pairing.open_transfer", vec![("handle", mine), ("box", sealed), ("heads", Tape::Array(vec![head.clone()]))]);
    assert_eq!(member(&arrived, "family"), Tape::text("device"));
    assert_eq!(member(&member(&arrived, "summary"), "seq"), Tape::Int(1));
    // The head's bytes, as the approver signed them, which the new phone posts itself: the chain they extend pins the same head.
    assert_eq!(member(&arrived, "head"), added);
    let posted = ok(&joiner, "chain.open", vec![("heads", Tape::Array(vec![head.clone(), member(&arrived, "head")])), ("pinned", Tape::Null)]);
    let pinned = ok(&joiner, "chain.last", vec![("chain", member(&posted, "handle"))]);
    assert_eq!(member(&pinned, "head"), member(&member(&arrived, "summary"), "head"));
    let info = ok(&joiner, "device.info", vec![("handle", member(&arrived, "device"))]);
    let approver_info = ok(&approver, "device.info", vec![("handle", device.clone())]);
    assert_eq!(member(&info, "identity"), member(&approver_info, "identity"));

    // A browser: its session key offered, the person's grant transferred.
    let (mine, theirs) = handshake("browser");
    let session = SigningKey::from_slice(&scalar(&mut Seeds(9_000))).unwrap();
    let session_pk = Tape::bytes(session.verifying_key().to_sec1_point(false).as_bytes());
    let offer = ok(&joiner, "pairing.offer", vec![("handle", mine.clone()), ("label", Tape::text("Chrome on macOS")), ("browser", session_pk.clone())]);
    let opened = ok(&approver, "pairing.open_offer", vec![("handle", theirs.clone()), ("chain", chain.clone()), ("box", member(&offer, "box"))]);
    assert_eq!(member(&opened, "browser"), session_pk);
    let account = member(&ok(&approver, "chain.last", vec![("chain", chain.clone())]), "account");
    let bundle = member(&ok(&approver, "chain.last", vec![("chain", chain.clone())]), "head");
    let grant_members = map(vec![
        ("kind", Tape::text("web")),
        ("account", account),
        ("bundle", bundle),
        ("scopes", Tape::Array(vec![scope("conversation"), scope("core")])),
        ("nbf", Tape::Int(T0)),
        ("exp", Tape::Int(T0 + 43_200_000)),
        ("reads", Tape::Int(1_000_000)),
        ("releases", Tape::Int(100_000)),
        ("browser", session_pk),
    ]);
    let grant = signed(&approver, &platform, &device, "intent", grant_members, "biometric");
    let sealed = member(&ok(&approver, "pairing.transfer_browser", vec![("handle", theirs), ("chain", chain), ("grant", grant.clone())]), "box");
    let arrived = ok(&joiner, "pairing.open_transfer", vec![("handle", mine), ("box", sealed)]);
    assert_eq!(member(&arrived, "grant"), grant);
    assert_eq!(member(&arrived, "exp"), Tape::Int(T0 + 43_200_000));
}

#[test]
fn a_phone_adds_the_vault_keeps_a_login_and_seals_it_to_the_boxs_filler() {
    let phone = instance("staging");
    let platform = Platform::new(&["background", "biometric"], 7);
    let (device, head) = account(&phone, &platform);
    let chain = member(&ok(&phone, "chain.open", vec![("heads", Tape::Array(vec![head])), ("pinned", Tape::Null)]), "handle");
    assert_eq!(member(&ok(&phone, "chain.vault_security", vec![("chain", chain.clone())]), "security"), Tape::Int(0));
    let at = Tape::Int(T0 + 1);
    let added = ok(&phone, "device.sign_vault_head", vec![("handle", device.clone()), ("chain", chain.clone()), ("from", Tape::Int(T0)), ("at", at.clone())]);
    ok(&phone, "chain.extend", vec![("chain", chain.clone()), ("head", member(&added, "head"))]);
    assert_eq!(member(&ok(&phone, "chain.vault_security", vec![("chain", chain.clone())]), "security"), Tape::Int(1));
    assert_eq!(member(&ok(&phone, "chain.last", vec![("chain", chain.clone())]), "vault"), Tape::Int(1));

    let contents = map(vec![
        ("origins", Tape::Array(vec![Tape::text("https://login.example.com")])),
        ("username", Tape::text("ana@example.com")),
        ("password", Tape::text(PASSWORD)),
    ]);
    let record = vec![("handle", device.clone()), ("chain", chain.clone()), ("kind", Tape::text("login")), ("version", Tape::Int(1))];
    let sealed = ok(&phone, "device.seal_vault_item", [record.clone(), vec![("id", Tape::Null), ("contents", contents), ("now", at)]].concat());
    let id = member(&sealed, "id");
    let opening = vec![("id", id.clone()), ("seen", Tape::Null), ("envelope", member(&sealed, "envelope"))];
    let item = member(&ok(&phone, "device.open_vault_item", [record.clone(), opening].concat()), "item");
    assert_eq!(member(&item, "password"), Tape::text(PASSWORD));
    let stale = vec![("id", id.clone()), ("seen", Tape::Int(2)), ("envelope", member(&sealed, "envelope"))];
    assert_eq!(call(&phone, "device.open_vault_item", [record, stale].concat()), (1, Tape::text("stale_item")));

    // The box's filler makes its key in an instance of its own; the phone checks it and seals the login to it for the one fill.
    let the_box = instance("staging");
    let made = ok(&the_box, "fill.create_key", vec![("run", Tape::text("run-7")), ("start", Tape::text("MDEyMzQ1Njc4OTo7PD0-Pw"))]);
    let key = member(&made, "key");
    let checked = ok(&phone, "fill.check_key", vec![("key", key.clone()), ("run", Tape::text("run-7"))]);
    assert_eq!(member(&checked, "id"), member(&made, "id"));
    assert_eq!(call(&phone, "fill.check_key", vec![("key", key.clone()), ("run", Tape::text("run-8"))]), (1, Tape::text("wrong_run")));
    let fill = Tape::bytes(&[3; 16]);
    let fill_contents = map(vec![
        ("kind", Tape::text("login")),
        ("origins", Tape::Array(vec![Tape::text("https://login.example.com")])),
        ("top", Tape::text("https://www.example.com")),
        ("exp", Tape::Int(T0 + 300_000)),
        ("username", member(&item, "username")),
        ("password", member(&item, "password")),
        ("item", id),
    ]);
    let seal = vec![("key", key), ("run", Tape::text("run-7")), ("fill", fill.clone()), ("contents", fill_contents), ("now", Tape::Int(T0))];
    let sealed = member(&ok(&phone, "fill.seal", seal), "sealed");
    let open = vec![
        ("handle", member(&made, "handle")),
        ("fill", fill),
        ("field", Tape::text("password")),
        ("origin", Tape::text("https://login.example.com")),
        ("top", Tape::text("https://www.example.com")),
        ("now", Tape::Int(T0 + 60_000)),
        ("sealed", sealed),
    ];
    let filled = ok(&the_box, "fill.open", open.clone());
    assert_eq!(member(&filled, "password"), Tape::text(PASSWORD));
    assert_eq!(member(&filled, "code"), Tape::Null);
    // The phone's instance holds no fill key: only the filler's opens a seal.
    assert_eq!(call(&phone, "fill.open", open).0, 2);
}

/// A notice sealed as your Sylo seals one (backend API spec, rule 108), authenticated, to `scope` under the record context of that scope.
fn sealed_notice(phone: &Instance, device: &Tape, chain: &Tape, scope: &str, id: &str, now: i64) -> Vec<u8> {
    let ctx = map(vec![
        ("use", Tape::text("record")),
        ("scope", Tape::text(scope)),
        ("kind", Tape::text("notice")),
        ("id", Tape::text(id)),
        ("version", Tape::Int(1)),
    ]);
    let args = vec![
        ("handle", device.clone()),
        ("chain", chain.clone()),
        ("scope", Tape::text(scope)),
        ("ctx", ctx),
        ("plaintext", Tape::bytes(br#"{"v":1,"kind":"task","agent":"Pip","at":1,"text":"Done"}"#)),
        ("now", Tape::Int(now)),
    ];
    bytes(&member(&ok(phone, "device.seal", args), "envelope"))
}

/// What the extension does with its C functions: the point, its key's answer, the notice; the status and what was written.
#[expect(unsafe_code, reason = "the extension's C functions, called as its Swift calls them")]
fn extension_opens(sealed: &[u8], answer: impl Fn(&[u8]) -> Vec<u8>, id: &str, envelope: &[u8], now: u64) -> (i32, Vec<u8>) {
    let mut point = [0u8; 65];
    // SAFETY: `sealed` is its length's bytes and `point` 65 writable ones.
    let opener = unsafe { sylo_crypto_mobile::notice::sylo_notice_request(sealed.as_ptr(), sealed.len(), point.as_mut_ptr()) };
    assert!(!opener.is_null());
    let shared = answer(&point);
    let mut out = vec![0u8; 4096];
    let mut written = 0usize;
    // SAFETY: the opener is the one just answered, each buffer is its length's bytes, and `out` and `written` are writable.
    let status = unsafe {
        sylo_crypto_mobile::notice::sylo_notice_open(
            opener,
            shared.as_ptr(),
            shared.len(),
            id.as_ptr(),
            id.len(),
            envelope.as_ptr(),
            envelope.len(),
            now,
            out.as_mut_ptr(),
            out.len(),
            &raw mut written,
        )
    };
    out.truncate(written);
    (status, out)
}

#[test]
#[expect(unsafe_code, reason = "the extension's C functions, called as its Swift calls them")]
fn a_phones_notification_extension_opens_a_notice_with_the_keys_the_app_sealed_to_its_key_alone() {
    let phone = instance("staging");
    let platform = Platform::new(&["background", "biometric", "passcode"], 11);
    let (device, head) = account(&phone, &platform);
    let chain = member(&ok(&phone, "chain.open", vec![("heads", Tape::Array(vec![head])), ("pinned", Tape::Null)]), "handle");
    // The extension's key: another P-256 key, the vault key's role standing in for it.
    let extension = Platform::new(&["background"], 12);
    let now = T0 + HOUR;
    let args = vec![("handle", device.clone()), ("chain", chain.clone()), ("noticePk", Tape::bytes(&extension.vault_pk())), ("now", Tape::Int(now))];
    let sealed = bytes(&member(&ok(&phone, "device.seal_notice_keys", args), "sealed"));
    let id = "AAECAwQFBgcICQoLDA0ODw";
    let at = u64::try_from(now).unwrap();
    for scope in ["conversation", "core"] {
        let envelope = sealed_notice(&phone, &device, &chain, scope, id, now);
        let (status, opened) = extension_opens(&sealed, |point| extension.agree(point), id, &envelope, at);
        assert_eq!((status, opened.as_slice()), (0, br#"{"v":1,"kind":"task","agent":"Pip","at":1,"text":"Done"}"#.as_slice()), "{scope}");
    }
    // Another key's answer, the vault key's included, opens nothing; nor does another notice's id.
    let envelope = sealed_notice(&phone, &device, &chain, "conversation", id, now);
    assert_eq!(extension_opens(&sealed, |point| platform.agree(point), id, &envelope, at), (1, Vec::new()));
    assert_eq!(extension_opens(&sealed, |point| extension.agree(point), "BBECAwQFBgcICQoLDA0ODw", &envelope, at), (1, Vec::new()));
    // A null opener, or bytes that aren't an item, are refused without reading or writing anything.
    let mut point = [0u8; 65];
    // SAFETY: a valid buffer and point; the bytes simply aren't an item.
    let refused = unsafe { sylo_crypto_mobile::notice::sylo_notice_request(b"not an item".as_ptr(), 11, point.as_mut_ptr()) };
    assert!(refused.is_null());
    let mut written = 0usize;
    // SAFETY: a null opener is the case under test; every other pointer is null or valid.
    let status = unsafe {
        sylo_crypto_mobile::notice::sylo_notice_open(
            core::ptr::null_mut(),
            core::ptr::null(),
            0,
            core::ptr::null(),
            0,
            core::ptr::null(),
            0,
            at,
            core::ptr::null_mut(),
            0,
            &raw mut written,
        )
    };
    assert_eq!((status, written), (2, 0));
}

#[test]
fn a_phone_rotates_the_root_key_with_its_biometric_key_and_comes_back_as_the_one_device_kept() {
    let phone = instance("staging");
    let platform = Platform::new(&["background", "biometric", "passcode"], 31);
    let (device, head) = account(&phone, &platform);
    let opened = ok(&phone, "chain.open", vec![("heads", Tape::Array(vec![head.clone()])), ("pinned", Tape::Null)]);
    let chain = member(&opened, "handle");
    let before = ok(&phone, "chain.state", vec![("chain", chain.clone())]);
    assert_eq!((member(&before, "rotations"), member(&before, "recovery")), (Tape::Int(0), Tape::Null));
    let old = ok(&phone, "device.info", vec![("handle", device.clone())]);

    let asked = |authority: &str, new_words: bool| {
        vec![
            ("handle", device.clone()),
            ("chain", chain.clone()),
            ("now", Tape::Int(T0 + 10)),
            ("authority", Tape::text(authority)),
            ("words", Tape::Null),
            ("wrap", Tape::Null),
            ("newWords", Tape::Bool(new_words)),
            ("dropScopes", Tape::Array(vec![])),
            ("dropEpochs", Tape::Array(vec![])),
        ]
    };
    // The words are no authority on a chain that commits none.
    assert_eq!(call(&phone, "device.rotate_begin", asked("words", true)), (1, Tape::text("statement_missing")));
    let begun = ok(&phone, "device.rotate_begin", asked("biometric", true));
    let signature = platform.sign("biometric", &bytes(&member(&begun, "message")));
    let finish = vec![
        ("handle", device.clone()),
        ("chain", chain.clone()),
        ("rotation", member(&begun, "handle")),
        ("body", member(&begun, "body")),
        ("signature", Tape::bytes(&signature)),
    ];
    let rotated = ok(&phone, "device.rotate_finish", finish.clone());
    assert_eq!(call(&phone, "device.rotate_finish", finish).0, 2, "a rotation is finished once");
    let words = member(&rotated, "words");
    let Tape::Text(words) = &words else { panic!("new words were made") };
    assert_eq!(words.split(' ').count(), 24);
    let rotation = bytes(&member(&rotated, "head"));
    assert_eq!(member(&ok(&phone, "bundle.head_digest", vec![("head", Tape::bytes(&rotation))]), "digest"), member(&begun, "digest"));

    // Your Sylo's object, in an instance of its own, takes the head by the chain's rules: a new identity, the kept device alone.
    let sylo = instance("production");
    let heads = Tape::Array(vec![head, Tape::bytes(&rotation)]);
    let taken = member(&ok(&sylo, "chain.open", vec![("heads", heads.clone()), ("pinned", Tape::Null)]), "handle");
    let state = ok(&sylo, "chain.state", vec![("chain", taken.clone())]);
    let kept = ok(&phone, "device.info", vec![("handle", member(&rotated, "device"))]);
    assert_eq!(member(&state, "identity"), member(&kept, "identity"));
    assert_ne!(member(&state, "identity"), member(&old, "identity"));
    assert_ne!(member(&kept, "id"), member(&old, "id"));
    assert_eq!(member(&state, "rotations"), Tape::Int(1));
    assert_eq!(member(&state, "kinds"), Tape::Array(vec![Tape::text("plain"), Tape::text("rotation")]));
    let recovery = ok(&sylo, "bundle.recovery_key", vec![("words", Tape::text(words))]);
    assert_eq!(member(&state, "recovery"), member(&recovery, "pk"));

    // The words' key signs a trust statement on a head about to be signed, named by the digest of its members.
    let digest = member(&begun, "digest");
    let trust = vec![("words", Tape::text(words)), ("digest", digest.clone()), ("at", Tape::Int(T0 + 20)), ("rotate", Tape::Bool(false))];
    let statement = member(&ok(&phone, "bundle.recovery_statement", trust), "statement");
    let decoded = member(&ok(&phone, "object.decode", vec![("type", Tape::text("trust")), ("bytes", statement)]), "object");
    assert_eq!((member(&decoded, "head"), member(&decoded, "by")), (digest, member(&recovery, "kid")));

    // The digest of a head's members is the digest the signed head has.
    let entry = member(&ok(&phone, "device.device_entry", vec![("handle", device.clone())]), "entry");
    let plain = map(vec![
        ("seq", Tape::Int(1)),
        ("account", member(&opened, "account")),
        ("prev", member(&opened, "head")),
        ("at", Tape::Int(T0 + 5)),
        ("devices", Tape::Array(vec![entry])),
        ("scopes", Tape::Array(vec![])),
    ]);
    let signed = member(&ok(&phone, "device.sign_head", vec![("handle", device.clone()), ("members", plain.clone())]), "head");
    assert_eq!(
        member(&ok(&phone, "bundle.members_digest", vec![("members", plain)]), "digest"),
        member(&ok(&phone, "bundle.head_digest", vec![("head", signed)]), "digest")
    );

    // The new words and the wrap posted with the head recover the new ARK on another phone.
    let mine = member(&ok(&phone, "chain.open", vec![("heads", heads), ("pinned", Tape::Null)]), "handle");
    let second = Platform::new(&["background", "biometric"], 32);
    let recover = vec![("chain", mine), ("words", Tape::text(words)), ("wrap", member(&rotated, "wrap")), ("keys", second.public())];
    let recovered = member(&ok(&phone, "device.recover", recover), "handle");
    assert_eq!(member(&ok(&phone, "device.info", vec![("handle", recovered)]), "identity"), member(&state, "identity"));
    // The old device still holds the old ARK until the phone drops it, once the head is stored and pinned.
    assert_eq!(member(&ok(&phone, "device.info", vec![("handle", device)]), "identity"), member(&old, "identity"));
}

/// A phone's new account whose genesis lists `peers`, its chain in the phone's instance, and its first line statement and card (crypto
/// objects spec, rules 346 and 357).
struct Person {
    device: Tape,
    head: Tape,
    chain: Tape,
    account: Tape,
    first: Tape,
    card: Tape,
}

fn person(phone: &Instance, platform: &Platform) -> Person {
    let device = member(&ok(phone, "device.create", vec![("keys", platform.public())]), "handle");
    let listed = ["conversation", "core", "peers"].map(|name| map(vec![("scope", Tape::text(name)), ("epoch", Tape::Int(1)), ("from", Tape::Int(T0))]));
    let genesis = vec![("handle", device.clone()), ("at", Tape::Int(T0)), ("epochs", Tape::Array(listed.to_vec()))];
    let head = member(&ok(phone, "device.genesis", genesis), "head");
    let opened = ok(phone, "chain.open", vec![("heads", Tape::Array(vec![head.clone()])), ("pinned", Tape::Null)]);
    let (chain, account) = (member(&opened, "handle"), member(&opened, "account"));
    let members = member(&ok(phone, "line.first_members", vec![("chain", chain.clone()), ("at", Tape::Int(T0 + 1))]), "members");
    let first = signed(phone, platform, &device, "peer-line", members, "biometric");
    let making = vec![("handle", device.clone()), ("chain", chain.clone()), ("epoch", Tape::Int(1)), ("at", Tape::Int(T0 + 2))];
    let card = member(&ok(phone, "device.peer_card", making), "card");
    Person { device, head, chain, account, first, card }
}

/// Your Sylo's object for a person, in an instance of its own: its chain, and an activation that holds the `peers` secret a sub-intent of
/// the phone's released.
fn sylo_with_peers(phone: &Instance, platform: &Platform, who: &Person, epoch: i64, heads: Vec<Tape>, device: &Tape) -> (Arc<Instance>, Tape, Tape) {
    let sylo = instance("staging");
    let activation = ok(&sylo, "activation.create", vec![]);
    let chain = member(&ok(&sylo, "chain.open", vec![("heads", Tape::Array(heads)), ("pinned", Tape::Null)]), "handle");
    let bundle = member(&ok(&sylo, "chain.last", vec![("chain", chain.clone())]), "head");
    let sub = map(vec![
        ("kind", Tape::text("sub")),
        ("account", who.account.clone()),
        ("bundle", bundle),
        ("scopes", Tape::Array(vec![map(vec![("scope", Tape::text("peers")), ("epoch", Tape::Int(epoch))])])),
        ("nbf", Tape::Int(T0)),
        ("exp", Tape::Int(T0 + HOUR)),
        ("reads", Tape::Int(100)),
        ("aud", member(&activation, "id")),
        ("parent", Tape::bytes(&[7; 32])),
    ]);
    let intent = signed(phone, platform, device, "intent", sub, "background");
    let sealing = vec![("handle", device.clone()), ("activationKey", member(&activation, "keyObject")), ("intent", intent.clone())];
    let sealed = member(&ok(phone, "device.seal_intent_keys", sealing), "sealed");
    let keys = vec![("handle", member(&activation, "handle")), ("chain", chain.clone()), ("intent", intent), ("now", Tape::Int(T0 + 3))];
    ok(&sylo, "activation.open_intent_keys", [keys, vec![("sealed", sealed)]].concat());
    (sylo, member(&activation, "handle"), chain)
}

#[test]
#[expect(clippy::too_many_lines, reason = "one story from first sight to a rotation: each step takes what the one before it made")]
fn two_people_exchange_an_item_and_one_rotates_on_her_line_with_no_head_before_its_handoff() {
    let (ana_phone, ben_phone) = (instance("staging"), instance("staging"));
    let (ana_keys, ben_keys) = (Platform::new(&["background", "biometric", "passcode"], 41), Platform::new(&["background", "biometric", "passcode"], 42));
    let (ana, ben) = (person(&ana_phone, &ana_keys), person(&ben_phone, &ben_keys));

    // Each line and card is true to its own chain, as the backend checks before it stores either.
    let none = || Tape::Array(vec![]);
    let own_line = vec![("chain", ana.chain.clone()), ("held", none()), ("statements", Tape::Array(vec![ana.first.clone()]))];
    // The clock is always said, a time or null: a call that leaves it out is refused, so a backend can't forget it.
    assert_eq!(call(&ana_phone, "peer_line.verify", own_line.clone()), (2, Tape::text("argument `now` is missing")));
    assert_eq!(member(&ok(&ana_phone, "peer_line.verify", [own_line.clone(), vec![("now", Tape::Null)]].concat()), "n"), Tape::Int(0));
    // The backend gives its clock: a first statement signed more than two minutes ahead of it is not stored.
    let behind = [own_line.clone(), vec![("now", Tape::Int(T0 + 1 - 120_001))]].concat();
    assert_eq!(call(&ana_phone, "peer_line.verify", behind), (1, Tape::text("not_yet_valid")));
    assert_eq!(member(&ok(&ana_phone, "peer_line.verify", [own_line, vec![("now", Tape::Int(T0 + 1))]].concat()), "n"), Tape::Int(0));
    // A line started over is timed after the one it replaces, whatever the phone's clock says.
    let again = vec![("chain", ana.chain.clone()), ("at", Tape::Int(T0 - 9)), ("replaces", ana.first.clone())];
    assert_eq!(member(&member(&ok(&ana_phone, "line.first_members", again), "members"), "at"), Tape::Int(T0 + 2));
    assert_eq!(member(&ok(&ana_phone, "peer_card.verify", vec![("chain", ana.chain.clone()), ("card", ana.card.clone())]), "epoch"), Tape::Int(1));
    let said = ok(&ana_phone, "chain.line_state", vec![("chain", ana.chain.clone())]);
    assert_eq!((member(&said, "seq"), member(&said, "rotation"), member(&said, "floor")), (Tape::Int(0), Tape::Bool(false), Tape::Int(0)));

    // Ben's phone checks Ana at first sight and signs a pin of what the check gives; his Sylo takes it against its own chain.
    let served = |line: Vec<Tape>, card: &Tape, pin: Tape| {
        vec![("contact", ana.account.clone()), ("first", ana.first.clone()), ("line", Tape::Array(line)), ("card", card.clone()), ("pin", pin)]
    };
    let seen = ok(&ben_phone, "person.verify", served(vec![], &ana.card, Tape::Null));
    let values = |seen: &Tape, epoch: Tape| {
        let mut pinned: Vec<(&str, Tape)> = ["first", "n", "line", "rotations", "identity", "floor"].map(|name| (name, member(seen, name))).to_vec();
        pinned.push(("epoch", epoch));
        pinned
    };
    let epoch = member(&member(&seen, "card"), "epoch");
    let pin_members = [vec![("account", ben.account.clone()), ("own", Tape::Int(0)), ("contact", ana.account.clone())], values(&seen, epoch.clone())].concat();
    let pin = signed(&ben_phone, &ben_keys, &ben.device, "contact-pin", map([pin_members, vec![("at", Tape::Int(T0 + 4))]].concat()), "background");
    let (ben_sylo, ben_activation, ben_chain) = sylo_with_peers(&ben_phone, &ben_keys, &ben, 1, vec![ben.head.clone()], &ben.device);
    let taken = ok(&ben_sylo, "contact_pin.verify", vec![("chain", ben_chain.clone()), ("pin", pin), ("held", Tape::Null)]);
    assert_eq!((member(&taken, "contact"), member(&taken, "role")), (ana.account.clone(), Tape::text("background")));

    // Ana's Sylo signs and seals an item to Ben's card with the secret her phone's sub-intent released, and Ben's opens it.
    let (ana_sylo, ana_activation, ana_chain) = sylo_with_peers(&ana_phone, &ana_keys, &ana, 1, vec![ana.head.clone()], &ana.device);
    let sealing = vec![
        ("handle", ana_activation.clone()),
        ("chain", ana_chain.clone()),
        ("own", ana.card.clone()),
        ("card", ben.card.clone()),
        ("to", ben.account.clone()),
        ("id", Tape::bytes(&[9; 16])),
        ("kind", Tape::text("note")),
        ("at", Tape::Int(T0 + 5)),
        ("exp", Tape::Int(T0 + HOUR)),
        ("body", Tape::bytes(b"see you at eight")),
        ("now", Tape::Int(T0 + 5)),
    ];
    let envelope = member(&ok(&ana_sylo, "activation.seal_peer_item", sealing.clone()), "envelope");
    let opening = |newest: &Tape, floor: i64| {
        vec![
            ("handle", ben_activation.clone()),
            ("chain", ben_chain.clone()),
            ("envelope", envelope.clone()),
            ("from", ana.account.clone()),
            ("newest", newest.clone()),
            ("earlier", Tape::Null),
            ("learned", Tape::Null),
            ("floor", Tape::Int(floor)),
            ("stored", Tape::Int(T0 + 6)),
            ("now", Tape::Int(T0 + 7)),
        ]
    };
    let opened = ok(&ben_sylo, "activation.open_peer_item", opening(&ana.card, 0));
    assert_eq!(
        (member(&opened, "body"), member(&opened, "kind"), member(&opened, "from")),
        (Tape::bytes(b"see you at eight"), Tape::text("note"), ana.account.clone())
    );
    // Under another account's card as her own she signs nothing, and Ben's Sylo makes no card or statement at all.
    let as_ben: Vec<(&str, Tape)> =
        sealing.iter().map(|(name, value)| if *name == "own" { (*name, ben.card.clone()) } else { (*name, value.clone()) }).collect();
    assert_eq!(call(&ana_sylo, "activation.seal_peer_item", as_ben), (1, Tape::text("wrong_account")));

    // Ana rotates with her biometric key on her line: the one-step finish gives nothing, and the held rotation gives its head only with
    // the handoff that key signed second.
    let asked = || {
        vec![
            ("handle", ana.device.clone()),
            ("chain", ana.chain.clone()),
            ("now", Tape::Int(T0 + 10)),
            ("authority", Tape::text("biometric")),
            ("words", Tape::Null),
            ("wrap", Tape::Null),
            ("newWords", Tape::Bool(false)),
            ("dropScopes", Tape::Array(vec![])),
            ("dropEpochs", Tape::Array(vec![])),
            ("line", Tape::Array(vec![ana.first.clone()])),
        ]
    };
    let finishing = |begun: &Tape, hold: bool| {
        let signature = ana_keys.sign("biometric", &bytes(&member(begun, "message")));
        vec![
            ("handle", ana.device.clone()),
            ("chain", ana.chain.clone()),
            ("rotation", member(begun, "handle")),
            ("body", member(begun, "body")),
            ("signature", Tape::bytes(&signature)),
            ("hold", Tape::Bool(hold)),
        ]
    };
    let begun = ok(&ana_phone, "device.rotate_begin", asked());
    assert_eq!(call(&ana_phone, "device.rotate_finish", finishing(&begun, false)), (1, Tape::text("statement_missing")));
    let begun = ok(&ana_phone, "device.rotate_begin", asked());
    let held = ok(&ana_phone, "device.rotate_finish", finishing(&begun, true));
    let Tape::Map(shown) = &held else { panic!("a held rotation") };
    assert!(!shown.contains_key("head") && !shown.contains_key("device"), "no head before its handoff: {shown:?}");
    let signature = ana_keys.sign("biometric", &bytes(&member(&held, "message")));
    let handing =
        vec![("handle", ana.device.clone()), ("held", member(&held, "held")), ("body", member(&held, "body")), ("signature", Tape::bytes(&signature))];
    let rotated = ok(&ana_phone, "device.rotate_handoff", handing.clone());
    assert_eq!(call(&ana_phone, "device.rotate_handoff", handing).0, 2, "a held rotation is finished once");
    let (rotation, handoff, new_card) = (member(&rotated, "head"), member(&rotated, "handoff"), member(&rotated, "card"));

    // The backend takes the head with its handoff and its card, each checked against the chain the head extends.
    let backend = instance("production");
    let heads = vec![ana.head.clone(), rotation.clone()];
    let after = member(&ok(&backend, "chain.open", vec![("heads", Tape::Array(heads.clone())), ("pinned", Tape::Null)]), "handle");
    let said = ok(&backend, "chain.line_state", vec![("chain", after.clone())]);
    assert_eq!((member(&said, "seq"), member(&said, "rotation"), member(&said, "floor")), (Tape::Int(1), Tape::Bool(true), Tape::Int(2)));
    let stating = vec![
        ("chain", after.clone()),
        ("held", Tape::Array(vec![ana.first.clone()])),
        ("statements", Tape::Array(vec![handoff.clone()])),
        ("now", Tape::Int(T0 + 12)),
    ];
    assert_eq!(member(&ok(&backend, "peer_line.verify", stating), "n"), Tape::Int(1));
    assert_eq!(member(&ok(&backend, "peer_card.verify", vec![("chain", after.clone()), ("card", new_card.clone())]), "epoch"), Tape::Int(2));
    assert_eq!(call(&backend, "peer_card.verify", vec![("chain", after), ("card", ana.card.clone())]), (1, Tape::text("old_identity")));
    // The calls that make a line or a card take only this instance's own objects: Ana's phone's handles name nothing in another.
    let hers = vec![
        ("handle", ana.device.clone()),
        ("chain", ana.chain.clone()),
        ("identity", ana.device.clone()),
        ("act", ana.device.clone()),
        ("members", map(vec![])),
        ("at", Tape::Int(T0 + 20)),
        ("epoch", Tape::Int(2)),
    ];
    for making in [
        "line.first_members",
        "device.peer_card",
        "device.sign_head_on_line",
        "device.sign_change_head_on_line",
        "line.sign",
        "line.act_finish",
        "line.act_words",
    ] {
        let refused = call(&backend, making, hers.clone());
        assert_eq!(refused, (2, Tape::text("no such handle; dropped, or another instance's")), "{making}");
    }

    // Ben, pinned before the rotation: the new card alone fails under his pin, and the handoff walks him to the new identity.
    let pinned = map(values(&seen, epoch));
    assert_eq!(call(&ben_phone, "person.verify", served(vec![], &new_card, pinned.clone())), (1, Tape::text("bad_signature")));
    // His Sylo follows no handoff: the core tells it the contact moved, at the statement it was pinned at, and reads no card.
    let left = ok(&ben_sylo, "person.verify", served(vec![handoff.clone()], &new_card, pinned.clone()));
    assert_eq!(
        (member(&left, "moved"), member(&left, "rotations"), member(&left, "n"), member(&left, "card")),
        (Tape::Bool(true), Tape::Int(0), Tape::Int(0), Tape::Null)
    );
    let followed = [served(vec![handoff], &new_card, pinned), vec![("handoffs", Tape::Bool(true))]].concat();
    let walked = ok(&ben_phone, "person.verify", followed);
    assert_eq!(member(&walked, "moved"), Tape::Bool(false));
    assert_eq!((member(&walked, "rotations"), member(&walked, "floor"), member(&walked, "n")), (Tape::Int(1), Tape::Int(2), Tape::Int(1)));
    assert_ne!(member(&walked, "identity"), member(&seen, "identity"));
    // What her old peer signing key signed is refused from then on.
    assert_eq!(call(&ben_sylo, "activation.open_peer_item", opening(&new_card, 2)), (1, Tape::text("rotated_epoch")));
}

#[test]
fn a_pairing_on_a_line_gives_its_head_only_with_the_set_statement_its_own_signer_signed() {
    let (phone, other) = (instance("staging"), instance("staging"));
    let keys = Platform::new(&["background", "biometric", "passcode"], 43);
    let ana = person(&phone, &keys);
    // A tablet's entry, added by a device-change statement her trusted biometric key signs: its biometric key joins the trusted set.
    let tablet = Platform::new(&["background", "biometric"], 44);
    let created = member(&ok(&other, "device.create", vec![("keys", tablet.public())]), "handle");
    let entry = member(&ok(&other, "device.device_entry", vec![("handle", created)]), "entry");
    let adding = vec![("chain", ana.chain.clone()), ("add", entry.clone()), ("at", Tape::Int(T0 + 3))];
    let statement = signed(&phone, &keys, &ana.device, "device-change", member(&ok(&phone, "chain.change_members", adding), "members"), "biometric");
    let asking = |line: Vec<Tape>| {
        vec![
            ("handle", ana.device.clone()),
            ("chain", ana.chain.clone()),
            ("statement", statement.clone()),
            ("entry", entry.clone()),
            ("homing", Tape::Null),
            ("line", Tape::Array(line)),
            ("at", Tape::Int(T0 + 3)),
        ]
    };
    // The whole line is checked before anything is signed: none, or one that isn't this chain's, begins no act.
    assert_eq!(call(&phone, "device.sign_change_head_on_line", asking(vec![])), (1, Tape::text("stale_line")));
    let begun = ok(&phone, "device.sign_change_head_on_line", asking(vec![ana.first.clone()]));
    let Tape::Map(shown) = &begun else { panic!("a begun act") };
    assert!(!shown.contains_key("head"), "no head before its statement: {shown:?}");
    let own = member(&ok(&phone, "device.info", vec![("handle", ana.device.clone())]), "keys");
    let Tape::Array(own) = &own else { panic!("the device's keys") };
    let biometric = own.iter().find(|key| member(key, "role") == Tape::text("biometric")).map(|key| member(key, "kid")).unwrap();
    assert_eq!(member(&begun, "signer"), biometric);

    // The recovery words of nobody sign nothing, and the act is used once whatever the answer.
    let words = ["abandon"; 23].join(" ") + " art";
    let by_words = vec![("act", member(&begun, "act")), ("words", Tape::text(&words))];
    assert_eq!(call(&phone, "line.act_words", by_words.clone()), (1, Tape::text("unknown_key")));
    assert_eq!(call(&phone, "line.act_words", by_words).0, 2, "an act is finished once");

    // Begun again, and finished with the statement the head's own signer signed: the head and its statement, together.
    let begun = ok(&phone, "device.sign_change_head_on_line", asking(vec![ana.first.clone()]));
    let signature = keys.sign("biometric", &bytes(&member(&begun, "message")));
    let finishing = vec![
        ("handle", ana.device.clone()),
        ("type", Tape::text("peer-line")),
        ("role", Tape::text("biometric")),
        ("body", member(&begun, "body")),
        ("signature", Tape::Bytes(signature)),
    ];
    let set = member(&ok(&phone, "device.finish", finishing), "signed");
    let made = ok(&phone, "line.act_finish", vec![("act", member(&begun, "act")), ("statement", set.clone())]);
    assert_eq!(member(&made, "statement"), set);
    let backend = instance("production");
    let heads = Tape::Array(vec![ana.head.clone(), member(&made, "head")]);
    let after = member(&ok(&backend, "chain.open", vec![("heads", heads), ("pinned", Tape::Null)]), "handle");
    let stating = vec![("chain", after), ("held", Tape::Array(vec![ana.first.clone()])), ("statements", Tape::Array(vec![set])), ("now", Tape::Null)];
    assert_eq!(member(&ok(&backend, "peer_line.verify", stating), "n"), Tape::Int(1));
}
