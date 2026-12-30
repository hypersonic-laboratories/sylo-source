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

/// An instance of a person's server (crypto objects spec, rule 367).
fn served(server: &[u8; 32]) -> Arc<Instance> {
    let instance = Instance::new();
    ok(&instance, "instance.init", vec![("environment", Tape::text("staging")), ("server", Tape::bytes(server))]);
    instance
}

#[test]
fn a_pinned_phones_rotation_carries_its_server_on_the_head_and_binds_the_device_it_keeps() {
    let server = [0x5e; 32];
    let phone = served(&server);
    let platform = Platform::new(&["background", "biometric", "passcode"], 41);
    let (device, head) = account(&phone, &platform);
    let chain = member(&ok(&phone, "chain.open", vec![("heads", Tape::Array(vec![head.clone()])), ("pinned", Tape::Null)]), "handle");
    let begun = ok(
        &phone,
        "device.rotate_begin",
        vec![
            ("handle", device.clone()),
            ("chain", chain.clone()),
            ("now", Tape::Int(T0 + 10)),
            ("authority", Tape::text("biometric")),
            ("words", Tape::Null),
            ("wrap", Tape::Null),
            ("newWords", Tape::Bool(true)),
            ("dropScopes", Tape::Array(vec![])),
            ("dropEpochs", Tape::Array(vec![])),
        ],
    );
    let signature = platform.sign("biometric", &bytes(&member(&begun, "message")));
    let finish = vec![
        ("handle", device),
        ("chain", chain),
        ("rotation", member(&begun, "handle")),
        ("body", member(&begun, "body")),
        ("signature", Tape::bytes(&signature)),
    ];
    let rotated = ok(&phone, "device.rotate_finish", finish);
    // The rotation head carries the genesis's server, inside what its statements signed.
    let rotation = member(&rotated, "head");
    let decoded = member(&ok(&phone, "object.decode", vec![("type", Tape::text("bundle")), ("bytes", rotation.clone())]), "object");
    assert_eq!(member(&member(&decoded, "ext"), "!server"), Tape::bytes(&server));
    assert_eq!(member(&ok(&phone, "bundle.head_digest", vec![("head", rotation.clone())]), "digest"), member(&begun, "digest"));
    let heads = Tape::Array(vec![head, rotation]);
    assert_eq!(member(&ok(&served(&server), "chain.open", vec![("heads", heads.clone()), ("pinned", Tape::Null)]), "seq"), Tape::Int(1));
    assert_eq!(call(&instance("staging"), "chain.open", vec![("heads", heads), ("pinned", Tape::Null)]), (1, Tape::text("wrong_server")));
    // The device the rotation keeps is bound to the server: its record opens on that server's instance, and on no other's.
    let kept = member(&rotated, "device");
    let vault = member(&ok(&phone, "device.seal_vault", vec![("handle", kept), ("vaultPk", Tape::bytes(&platform.vault_pk()))]), "vault");
    let reopen = |instance: &Instance| {
        let request = ok(instance, "device.vault_request", vec![("vault", vault.clone())]);
        let shared = platform.agree(&bytes(&member(&request, "point")));
        call(instance, "device.open_vault", vec![("request", member(&request, "handle")), ("vault", vault.clone()), ("shared", Tape::Bytes(shared))])
    };
    assert_eq!(reopen(&served(&server)).0, 0);
    assert_eq!(reopen(&served(&[0x6f; 32])), (1, Tape::text("wrong_server")));
    assert_eq!(reopen(&instance("staging")), (1, Tape::text("wrong_server")));
}

/// The person's server of these tests: its seed and its id.
fn server_seed() -> (sylo_crypto_core::ed25519::Seed, [u8; 32]) {
    let seed = sylo_crypto_core::ed25519::Seed::from_bytes(&[0x51; 32]).unwrap();
    let server = sylo_crypto_core::server::server_id(&seed.public().unwrap()).unwrap();
    (seed, server)
}

/// A phone of that server whose bundle has the connection proofs' wiring (crypto objects spec, rule 369), not marked yet.
fn wired_phone() -> Arc<Instance> {
    let phone = Instance::new();
    let init = vec![("environment", Tape::text("staging")), ("server", Tape::bytes(&server_seed().1)), ("activations", Tape::text("proven"))];
    ok(&phone, "instance.init", init);
    phone
}

/// A phone of that server whose bundle has the wiring, marked by its server's proof that says `proves`: the instance and the server's seed.
fn marked_phone() -> (Arc<Instance>, sylo_crypto_core::ed25519::Seed) {
    let phone = wired_phone();
    mark(&phone);
    (phone, server_seed().0)
}

/// The server's proof asked over HTTP, saying `proves`, checked by `phone`: what marks a wired phone.
fn mark(phone: &Instance) {
    use sylo_crypto_core::cbor::{Map, Value};
    let seed = server_seed().0;
    let challenge = ok(phone, "server_proof.challenge", vec![("origin", Tape::text("sylo.example.com"))]);
    let mut members = Map::new();
    for (name, text) in [
        ("use", "server"),
        ("env", "staging"),
        ("origin", "https://sylo.example.com"),
        ("connect", "wss://sylo.example.com/connect"),
        ("api", "https://sylo.example.com"),
        ("release", "2026.12.1"),
        ("apiVersion", "1.71"),
        ("code", "printed"),
    ] {
        members.insert(name, Value::text(text)).unwrap();
    }
    members.insert("nonce", Value::bytes(&bytes(&member(&challenge, "nonce")))).unwrap();
    members.insert("ext", Value::Map(Map::new().with("proves", Value::Bool(true)).unwrap())).unwrap();
    let proof = sylo_crypto_core::server::make_proof(&seed, &members, &mut Seeds(500)).unwrap();
    let verified = ok(phone, "server_proof.verify", vec![("challenge", member(&challenge, "handle")), ("proof", Tape::Bytes(proof))]);
    assert_eq!(member(&verified, "marked"), Tape::Bool(true));
}

/// A phone of the same server whose bundle predates the wiring: it takes the mark only from a record.
fn unwired_phone() -> Arc<Instance> {
    served(&server_seed().1)
}

/// `vault` opened by `phone` with the platform's key: the device's handle, or the refusal.
fn reopened(phone: &Instance, platform: &Platform, vault: &Tape) -> (u8, Tape) {
    let request = ok(phone, "device.vault_request", vec![("vault", vault.clone())]);
    let shared = platform.agree(&bytes(&member(&request, "point")));
    let (status, output) =
        call(phone, "device.open_vault", vec![("request", member(&request, "handle")), ("vault", vault.clone()), ("shared", Tape::Bytes(shared))]);
    if status == 0 { (status, member(&output, "handle")) } else { (status, output) }
}

/// Whether a device of `phone` names an activation in a session it prepares: `record_unsealed` until its record is sealed with the mark,
/// then `unproven_activation` for the bytes given, as rule 369 says.
fn names_activation(phone: &Instance, device: &Tape) -> (u8, Tape) {
    let members = map(vec![("kind", Tape::text("session")), ("aud", Tape::bytes(&[0x3c; 32]))]);
    call(phone, "device.prepare", vec![("handle", device.clone()), ("type", Tape::text("intent")), ("members", members), ("role", Tape::text("passcode"))])
}

/// Each way a device enters a marked phone leaves it waiting for its record to be sealed with the mark, and `seal_vault` opens the way;
/// the record it sealed reads back on a fresh phone already carrying the mark, kept, so that phone seals to no activation's bytes either.
fn sealed_before_use(phone: &Instance, platform: &Platform, device: &Tape, how: &str) {
    assert_eq!(names_activation(phone, device), (1, Tape::text("record_unsealed")), "{how}");
    let vault = member(&ok(phone, "device.seal_vault", vec![("handle", device.clone()), ("vaultPk", Tape::bytes(&platform.vault_pk()))]), "vault");
    assert_eq!(names_activation(phone, device), (1, Tape::text("unproven_activation")), "{how}");
    let fresh = unwired_phone();
    let (status, read) = reopened(&fresh, platform, &vault);
    assert_eq!(status, 0, "{how}: {read:?}");
    assert_eq!(names_activation(&fresh, &read), (1, Tape::text("unproven_activation")), "{how}: read back marked and kept");
}

#[test]
fn every_device_a_marked_phone_makes_recovers_joins_or_rotates_is_sealed_with_the_mark_before_it_names_an_activation() {
    let (phone, _) = marked_phone();
    // Made: a new account's device.
    let platform = Platform::new(&["background", "biometric", "passcode"], 51);
    let (device, head) = account(&phone, &platform);
    sealed_before_use(&phone, &platform, &device, "made");
    let chain = member(&ok(&phone, "chain.open", vec![("heads", Tape::Array(vec![head.clone()])), ("pinned", Tape::Null)]), "handle");

    // Recovered: the account's ARK from its words, under new platform keys.
    let recovery = ok(&phone, "device.recovery", vec![("handle", device.clone()), ("chain", chain.clone())]);
    let recovering = Platform::new(&["background", "passcode"], 52);
    let joining = vec![("chain", chain.clone()), ("words", member(&recovery, "words")), ("wrap", member(&recovery, "wrap")), ("keys", recovering.public())];
    let recovered = member(&ok(&phone, "device.recover", joining), "handle");
    sealed_before_use(&phone, &recovering, &recovered, "recovered");

    // Rotated: the device the rotation keeps, under the biometric key.
    let rotation = vec![
        ("handle", device.clone()),
        ("chain", chain.clone()),
        ("now", Tape::Int(T0 + 10)),
        ("authority", Tape::text("biometric")),
        ("words", Tape::Null),
        ("wrap", Tape::Null),
        ("newWords", Tape::Bool(true)),
        ("dropScopes", Tape::Array(vec![])),
        ("dropEpochs", Tape::Array(vec![])),
    ];
    let begun = ok(&phone, "device.rotate_begin", rotation);
    let finish = vec![
        ("handle", device.clone()),
        ("chain", chain.clone()),
        ("rotation", member(&begun, "handle")),
        ("body", member(&begun, "body")),
        ("signature", Tape::bytes(&platform.sign("biometric", &bytes(&member(&begun, "message"))))),
    ];
    let rotated = member(&ok(&phone, "device.rotate_finish", finish), "device");
    sealed_before_use(&phone, &platform, &rotated, "rotated");

    // Joined by pairing: a second phone of the same server, wired and marked, joins through the first by its code.
    let (joiner, _) = marked_phone();
    let exp = Tape::Int(T0 + 60_000);
    let terms = vec![("kind", Tape::text("device")), ("initiator", Tape::text("joiner")), ("exp", exp)];
    let made = ok(&joiner, "pairing.create", terms.clone());
    let scanned = ok(&phone, "pairing.join", [terms, vec![("pairing", member(&made, "pairing")), ("secret", member(&made, "secret"))]].concat());
    let (mine, theirs) = (member(&made, "handle"), member(&scanned, "handle"));
    ok(&joiner, "pairing.finish", vec![("handle", mine.clone()), ("peer", member(&scanned, "share")), ("now", Tape::Int(T0))]);
    ok(&phone, "pairing.finish", vec![("handle", theirs.clone()), ("peer", member(&made, "share")), ("now", Tape::Int(T0))]);
    let new_phone = Platform::new(&["background", "biometric"], 53);
    let offer = ok(&joiner, "pairing.offer", vec![("handle", mine.clone()), ("label", Tape::text("Pixel 9")), ("keys", new_phone.public())]);
    let opened = ok(&phone, "pairing.open_offer", vec![("handle", theirs.clone()), ("chain", chain.clone()), ("box", member(&offer, "box"))]);
    let entry = member(&opened, "device");
    let members = member(&ok(&phone, "chain.change_members", vec![("chain", chain.clone()), ("add", entry.clone()), ("at", Tape::Int(T0 + 1))]), "members");
    let statement = signed(&phone, &platform, &device, "device-change", members, "biometric");
    let signing = vec![("handle", device.clone()), ("chain", chain.clone()), ("statement", statement), ("entry", entry), ("at", Tape::Int(T0 + 1))];
    let added = member(&ok(&phone, "device.sign_change_head", signing), "head");
    let sealed = member(&ok(&phone, "pairing.transfer_device", vec![("handle", theirs), ("chain", chain), ("head", added), ("device", device)]), "box");
    let arrived = ok(&joiner, "pairing.open_transfer", vec![("handle", mine), ("box", sealed), ("heads", Tape::Array(vec![head]))]);
    sealed_before_use(&joiner, &new_phone, &member(&arrived, "device"), "joined");
}

#[test]
fn a_marked_phone_prepares_its_connection_and_host_proofs_only_for_a_proven_activation() {
    let (phone, _) = marked_phone();
    let platform = Platform::new(&["background", "biometric", "passcode"], 60);
    let (device, head) = account(&phone, &platform);
    ok(&phone, "device.seal_vault", vec![("handle", device.clone()), ("vaultPk", Tape::bytes(&platform.vault_pk()))]);
    let opened = ok(&phone, "chain.open", vec![("heads", Tape::Array(vec![head])), ("pinned", Tape::Null)]);
    for (kind, extra) in [("connection", ("challenge", Tape::bytes(&[0x4c; 32]))), ("host-proof", ("host", Tape::text("host-1")))] {
        let members = map(vec![("account", member(&opened, "account")), ("bundle", member(&opened, "head")), ("aud", Tape::bytes(&[0x3c; 32])), extra]);
        let prepare = vec![("handle", device.clone()), ("type", Tape::text(kind)), ("members", members), ("role", Tape::text("background"))];
        assert_eq!(call(&phone, "device.prepare", prepare), (1, Tape::text("unproven_activation")), "{kind}");
    }
}

#[test]
fn a_rotation_pending_when_the_mark_comes_keeps_a_device_that_waits_for_its_record() {
    let phone = wired_phone();
    let platform = Platform::new(&["background", "biometric", "passcode"], 61);
    let (device, head) = account(&phone, &platform);
    let chain = member(&ok(&phone, "chain.open", vec![("heads", Tape::Array(vec![head])), ("pinned", Tape::Null)]), "handle");
    let rotation = vec![
        ("handle", device.clone()),
        ("chain", chain.clone()),
        ("now", Tape::Int(T0 + 10)),
        ("authority", Tape::text("biometric")),
        ("words", Tape::Null),
        ("wrap", Tape::Null),
        ("newWords", Tape::Bool(true)),
        ("dropScopes", Tape::Array(vec![])),
        ("dropEpochs", Tape::Array(vec![])),
    ];
    let begun = ok(&phone, "device.rotate_begin", rotation);
    mark(&phone);
    assert_eq!(names_activation(&phone, &device), (1, Tape::text("record_unsealed")), "the device rotating was held when the mark came");
    let finish = vec![
        ("handle", device),
        ("chain", chain),
        ("rotation", member(&begun, "handle")),
        ("body", member(&begun, "body")),
        ("signature", Tape::bytes(&platform.sign("biometric", &bytes(&member(&begun, "message"))))),
    ];
    let kept = member(&ok(&phone, "device.rotate_finish", finish), "device");
    sealed_before_use(&phone, &platform, &kept, "kept by a rotation begun before the mark");
}

#[test]
fn a_seal_before_the_mark_or_one_that_failed_does_not_count() {
    let phone = wired_phone();
    let platform = Platform::new(&["background", "biometric", "passcode"], 62);
    let (device, _) = account(&phone, &platform);
    ok(&phone, "device.seal_vault", vec![("handle", device.clone()), ("vaultPk", Tape::bytes(&platform.vault_pk()))]);
    mark(&phone);
    assert_eq!(names_activation(&phone, &device), (1, Tape::text("record_unsealed")), "sealed before the mark, not since");
    assert_eq!(call(&phone, "device.seal_vault", vec![("handle", device.clone()), ("vaultPk", Tape::bytes(&[4; 65]))]), (1, Tape::text("invalid_key")));
    assert_eq!(names_activation(&phone, &device), (1, Tape::text("record_unsealed")), "a seal that failed is no seal");
    // Opening a record of the device doesn't stand in for sealing it: the old record, opened on this marked phone, waits too.
    ok(&phone, "device.seal_vault", vec![("handle", device.clone()), ("vaultPk", Tape::bytes(&platform.vault_pk()))]);
    assert_eq!(names_activation(&phone, &device), (1, Tape::text("unproven_activation")));
}

#[test]
fn the_residual_an_old_unmarked_record_reads_back_unmarked_until_the_next_proof_marks_it_again() {
    let phone = wired_phone();
    let platform = Platform::new(&["background", "biometric", "passcode"], 63);
    let (device, _) = account(&phone, &platform);
    let old = member(&ok(&phone, "device.seal_vault", vec![("handle", device.clone()), ("vaultPk", Tape::bytes(&platform.vault_pk()))]), "vault");
    mark(&phone);
    // The re-seal ran and its blob was never stored: the core can't know, and goes on.
    ok(&phone, "device.seal_vault", vec![("handle", device.clone()), ("vaultPk", Tape::bytes(&platform.vault_pk()))]);
    assert_eq!(names_activation(&phone, &device), (1, Tape::text("unproven_activation")));
    // The next launch opens the old, unmarked blob: unmarked, until its first proof marks it again and it waits for its record again.
    let next = wired_phone();
    let (status, read) = reopened(&next, &platform, &old);
    assert_eq!(status, 0, "{read:?}");
    let unmarked = names_activation(&next, &read);
    assert!(unmarked != (1, Tape::text("record_unsealed")) && unmarked != (1, Tape::text("unproven_activation")), "{unmarked:?}");
    mark(&next);
    sealed_before_use(&next, &platform, &read, "the old record, marked again");
    // The same old blob opened on an already marked phone waits as well: opening a record stands in for no seal.
    let (status, again) = reopened(&next, &platform, &old);
    assert_eq!(status, 0, "{again:?}");
    assert_eq!(names_activation(&next, &again), (1, Tape::text("record_unsealed")));
}

#[test]
fn no_phone_with_no_server_and_no_pinned_unmarked_one_answers_record_unsealed() {
    for phone in [instance("staging"), wired_phone(), unwired_phone()] {
        let platform = Platform::new(&["background", "biometric", "passcode"], 64);
        let (device, head) = account(&phone, &platform);
        let opened = ok(&phone, "chain.open", vec![("heads", Tape::Array(vec![head])), ("pinned", Tape::Null)]);
        let (account, bundle) = (member(&opened, "account"), member(&opened, "head"));
        let mut answers = vec![];
        for (kind, extra) in [
            ("intent", vec![("kind", Tape::text("session"))]),
            ("lock-open", vec![("device", Tape::bytes(&[0x0d; 16])), ("work", Tape::text("work-1"))]),
            ("connection", vec![("challenge", Tape::bytes(&[0x4c; 32]))]),
            ("host-proof", vec![("host", Tape::text("host-1")), ("at", Tape::Int(T0))]),
        ] {
            let mut members = vec![("account", account.clone()), ("bundle", bundle.clone()), ("aud", Tape::bytes(&[0x3c; 32]))];
            members.extend(extra);
            let prepare = vec![("handle", device.clone()), ("type", Tape::text(kind)), ("members", map(members)), ("role", Tape::text("passcode"))];
            answers.push(call(&phone, "device.prepare", prepare));
        }
        let seal = vec![("handle", device.clone()), ("intent", Tape::bytes(&[0xa0])), ("activationKey", Tape::bytes(&[0xa0]))];
        answers.push(call(&phone, "device.seal_intent_keys", seal));
        for answer in &answers {
            assert_ne!(answer, &(1, Tape::text("record_unsealed")));
        }
    }
}

#[test]
fn a_phones_connection_proofs_move_forward_and_a_handle_it_moved_past_seals_nothing() {
    use sylo_crypto_core::cbor::{Map, Value};
    let phone = wired_phone();
    let platform = Platform::new(&["background", "biometric", "passcode"], 65);
    let (device, head) = account(&phone, &platform);
    let account = member(&ok(&phone, "chain.open", vec![("heads", Tape::Array(vec![head])), ("pinned", Tape::Null)]), "account");
    let connection = ok(&phone, "server_proof.connection", vec![("origin", Tape::text("sylo.example.com")), ("account", account.clone())]);
    let activations: Vec<Vec<u8>> = (0..2).map(|_| bytes(&member(&ok(&phone, "activation.create", vec![]), "keyObject"))).collect();
    let prove = |n: usize| {
        let mut members = Map::new();
        for (name, text) in [
            ("use", "connection"),
            ("env", "staging"),
            ("origin", "https://sylo.example.com"),
            ("connect", "wss://sylo.example.com/connect"),
            ("api", "https://sylo.example.com"),
            ("release", "2026.12.1"),
            ("apiVersion", "1.71"),
            ("code", "printed"),
        ] {
            members.insert(name, Value::text(text)).unwrap();
        }
        members.insert("nonce", Value::bytes(&bytes(&member(&connection, "nonce")))).unwrap();
        members.insert("aud", Value::bytes(&sylo_crypto_core::hash::object_id(&activations[n]).unwrap())).unwrap();
        members.insert("account", Value::bytes(&bytes(&account))).unwrap();
        let made = sylo_crypto_core::server::make_proof(&server_seed().0, &members, &mut Seeds(600)).unwrap();
        let args = vec![("connection", member(&connection, "handle")), ("proof", Tape::Bytes(made)), ("activationKey", Tape::bytes(&activations[n]))];
        call(&phone, "server_proof.verify", args)
    };
    let (status, first) = prove(0);
    assert_eq!(status, 0);
    assert_eq!(prove(1).0, 0);
    assert_eq!(prove(1).0, 0, "the latest again");
    assert_eq!(prove(0), (1, Tape::text("superseded_activation")));
    // The proven activation the first proof gave belongs to an activation the connection has moved past: it opens no seal.
    let seal = vec![("handle", device), ("intent", Tape::bytes(&[0xa0])), ("proven", member(&first, "proven"))];
    assert_eq!(call(&phone, "device.seal_intent_keys", seal), (1, Tape::text("superseded_activation")));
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
        vec![
            ("contact", ana.account.clone()),
            ("first", ana.first.clone()),
            ("line", Tape::Array(line)),
            ("card", card.clone()),
            ("pin", pin),
            ("first_id", Tape::Null),
        ]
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
    let sealed = ok(&ana_sylo, "activation.seal_peer_item", sealing.clone());
    let envelope = member(&sealed, "envelope");
    // The signed item her Sylo keeps checks under her card, and is the same bytes when the item is sealed again.
    let kept = ok(&ana_sylo, "peer_item.check", vec![("item", member(&sealed, "item")), ("card", ana.card.clone())]);
    assert_eq!((member(&kept, "from"), member(&kept, "to"), member(&kept, "kind")), (ana.account.clone(), ben.account.clone(), Tape::text("note")));
    assert_eq!(member(&ok(&ana_sylo, "activation.seal_peer_item", sealing.clone()), "item"), member(&sealed, "item"));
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
    assert_eq!(member(&opened, "item"), member(&sealed, "item"));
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

/// The members of a plain head after the chain's last, with the first epoch of `talk-box` beside what the account lists already.
fn talk_members(phone: &Instance, device: &Tape, chain: &Tape) -> Tape {
    let last = ok(phone, "chain.last", vec![("chain", chain.clone())]);
    let entry = |(scope, from): (&str, i64)| {
        let asked = vec![("handle", device.clone()), ("scope", Tape::text(scope)), ("epoch", Tape::Int(1)), ("from", Tape::Int(from))];
        member(&ok(phone, "device.epoch_entry", asked), "entry")
    };
    let scopes = [("conversation", T0), ("core", T0), ("peers", T0), ("talk-box", T0 + 4), ("vault", T0)].map(entry).to_vec();
    let Tape::Int(seq) = member(&last, "seq") else { panic!("a head's seq") };
    map(vec![
        ("seq", Tape::Int(seq.saturating_add(1))),
        ("account", member(&last, "account")),
        ("prev", member(&last, "head")),
        ("at", Tape::Int(T0 + 4)),
        ("devices", Tape::Array(vec![member(&ok(phone, "device.device_entry", vec![("handle", device.clone())]), "entry")])),
        ("scopes", Tape::Array(scopes)),
        ("ext", map(vec![("vault", Tape::Int(1))])),
    ])
}

/// Adds the vault to a person's account; it gives the head.
fn add_vault(phone: &Instance, who: &Person) -> Tape {
    let asked = vec![("handle", who.device.clone()), ("chain", who.chain.clone()), ("from", Tape::Int(T0)), ("at", Tape::Int(T0 + 3))];
    let head = member(&ok(phone, "device.sign_vault_head", asked), "head");
    ok(phone, "chain.extend", vec![("chain", who.chain.clone()), ("head", head.clone())]);
    head
}

/// Adds the epoch name `talk-box` after it; it gives the head.
fn add_talk_name(phone: &Instance, who: &Person) -> Tape {
    let members = talk_members(phone, &who.device, &who.chain);
    let head = member(&ok(phone, "device.sign_head", vec![("handle", who.device.clone()), ("members", members)]), "head");
    ok(phone, "chain.extend", vec![("chain", who.chain.clone()), ("head", head.clone())]);
    head
}

#[test]
fn a_phone_makes_its_talk_keys_the_backend_checks_the_card_and_a_contacts_phone_takes_it() {
    let (phone, backend, reader) = (instance("staging"), instance("production"), instance("staging"));
    let keys = Platform::new(&["background", "biometric", "passcode"], 45);
    let ana = person(&phone, &keys);
    let device = || vec![("handle", ana.device.clone()), ("chain", ana.chain.clone())];
    let vault = add_vault(&phone, &ana);
    let making = |n: i64| [device(), vec![("n", Tape::Int(n)), ("now", Tape::Int(T0 + 9))]].concat();
    assert_eq!(call(&phone, "device.make_talk", making(1)), (1, Tape::text("no_current_epoch")), "the name comes first");

    let added = add_talk_name(&phone, &ana);
    let state = ok(&phone, "chain.line_state", vec![("chain", ana.chain.clone())]);
    assert_eq!(member(&state, "seq"), Tape::Int(0), "the head moves no line");

    let made = ok(&phone, "device.make_talk", making(1));
    let Tape::Map(shown) = &made else { panic!("the keys made") };
    assert_eq!(
        shown.keys().map(String::as_str).collect::<Vec<_>>(),
        ["apk", "card", "envelope", "handle", "id", "n", "pk", "rotations", "spk"],
        "neither secret"
    );
    let record = |id: &Tape, seen: Tape| {
        [device(), vec![("id", id.clone()), ("version", Tape::Int(1)), ("seen", seen), ("envelope", member(&made, "envelope"))]].concat()
    };
    let id = member(&made, "id");
    let opened = ok(&phone, "device.open_talk", record(&id, Tape::Null));
    for name in ["rotations", "n", "pk", "spk", "apk"] {
        assert_eq!(member(&opened, name), member(&made, name), "{name}");
    }
    assert_eq!(call(&phone, "device.open_talk", record(&id, Tape::Int(2))), (1, Tape::text("stale_item")));
    // The vault's own calls list the record by its labels and give its box sealed; none writes one.
    let kind = vec![("kind", Tape::text("talk"))];
    let listed = member(&ok(&phone, "device.open_login_labels", [record(&id, Tape::Null), kind.clone()].concat()), "labels");
    let Tape::Map(labels) = &listed else { panic!("labels") };
    assert_eq!(labels.keys().map(String::as_str).collect::<Vec<_>>(), ["at", "item", "kind", "n", "rotations", "version"]);
    let writing = [device(), kind, vec![("version", Tape::Int(1)), ("id", Tape::Null), ("contents", map(vec![])), ("now", Tape::Int(T0 + 9))]].concat();
    assert_eq!(call(&phone, "device.seal_vault_item", writing).0, 2);

    // The backend checks the card on the account's chain, and a contact's phone on its line.
    let heads = Tape::Array(vec![ana.head.clone(), vault, added]);
    let chain = member(&ok(&backend, "chain.open", vec![("heads", heads), ("pinned", Tape::Null)]), "handle");
    let taken = ok(&backend, "talk_card.verify_own", vec![("chain", chain.clone()), ("card", member(&made, "card"))]);
    assert_eq!((member(&taken, "account"), member(&taken, "pk")), (ana.account.clone(), member(&made, "pk")));
    assert_eq!(call(&backend, "talk_card.verify_own", vec![("chain", chain), ("card", ana.card.clone())]), (1, Tape::text("wrong_type")));
    let reading = |card: &Tape, held: Tape| {
        vec![
            ("contact", ana.account.clone()),
            ("first", ana.first.clone()),
            ("line", Tape::Array(vec![])),
            ("pin", Tape::Null),
            ("first_id", Tape::Null),
            ("card", card.clone()),
            ("held", held),
        ]
    };
    let card = member(&made, "card");
    let next = ok(&phone, "device.make_talk", making(2));
    let twin = ok(&phone, "device.make_talk", making(2));
    assert_eq!(member(&ok(&reader, "talk_card.verify", reading(&card, Tape::Null)), "spk"), member(&made, "spk"));
    assert_eq!(member(&ok(&reader, "talk_card.verify", reading(&member(&next, "card"), card.clone())), "n"), Tape::Int(2));
    assert_eq!(call(&reader, "talk_card.verify", reading(&card, member(&next, "card"))), (1, Tape::text("stale_card")));
    assert_eq!(call(&reader, "talk_card.verify", reading(&member(&twin, "card"), member(&next, "card"))), (1, Tape::text("card_conflict")));
    // What a reader has or lacks is always said: a forgotten held card would let an older one pass.
    for left_out in ["pin", "first", "first_id", "held"] {
        let args: Vec<(&str, Tape)> = reading(&card, Tape::Null).into_iter().filter(|(name, _)| *name != left_out).collect();
        assert_eq!(call(&reader, "talk_card.verify", args), (2, Tape::Text(format!("argument `{left_out}` is missing"))));
    }

    // No rotation drops the name on a caller's word.
    let dropping = |scopes: Vec<Tape>, epochs: Vec<Tape>| {
        let asked = vec![
            ("now", Tape::Int(T0 + 10)),
            ("authority", Tape::text("biometric")),
            ("words", Tape::Null),
            ("wrap", Tape::Null),
            ("newWords", Tape::Bool(false)),
            ("dropScopes", Tape::Array(scopes)),
            ("dropEpochs", Tape::Array(epochs)),
            ("line", Tape::Array(vec![ana.first.clone()])),
        ];
        call(&phone, "device.rotate_begin", [device(), asked].concat())
    };
    let refused = (2, Tape::text("no rotation drops the epoch name `talk-box` or an epoch of it: the chats of its time need them"));
    assert_eq!(dropping(vec![Tape::text("talk-box")], vec![]), refused);
    assert_eq!(dropping(vec![], vec![map(vec![("scope", Tape::text("talk-box")), ("epoch", Tape::Int(1))])]), refused);
    assert_eq!(dropping(vec![], vec![]).0, 0);
}

/// A person whose phone has a talk handle, and what the phone keeps beside it.
struct Talker {
    phone: Arc<Instance>,
    who: Person,
    talk: Tape,
    card: Tape,
}

impl Talker {
    fn new(seed: u64) -> Self {
        let phone = instance("staging");
        let who = person(&phone, &Platform::new(&["background", "biometric", "passcode"], seed));
        add_vault(&phone, &who);
        add_talk_name(&phone, &who);
        let making = vec![("handle", who.device.clone()), ("chain", who.chain.clone()), ("n", Tape::Int(1)), ("now", Tape::Int(T0 + 9))];
        let made = ok(&phone, "device.make_talk", making);
        Self { talk: member(&made, "handle"), card: member(&made, "card"), phone, who }
    }

    /// A call that signs or seals: under this person's newest card, checked on their own chain.
    fn signs(&self, action: &str, args: Vec<(&str, Tape)>) -> (u8, Tape) {
        let newest = vec![("handle", self.talk.clone()), ("chain", self.who.chain.clone()), ("newest", self.card.clone())];
        call(&self.phone, &format!("talk.{action}"), [newest, args].concat())
    }

    fn first_id(&self) -> Tape {
        member(&ok(&self.phone, "object.decode", vec![("type", Tape::text("peer-line")), ("bytes", self.who.first.clone())]), "id")
    }
}

fn done((status, value): (u8, Tape)) -> Tape {
    assert_eq!(status, 0, "{value:?}");
    value
}

#[test]
fn two_phones_open_a_chat_and_the_backend_checks_all_it_carries_with_no_key() {
    let (ana, ben, backend) = (Talker::new(46), Talker::new(47), instance("production"));
    let (none, at) = (|| Tape::bytes(&[0; 32]), |after: i64| ("at", Tape::Int(T0 + after)));
    let chat = member(&ok(&backend, "chat.direct", vec![("a", ben.who.account.clone()), ("b", ana.who.account.clone())]), "chat");
    let of = || vec![("chat", chat.clone()), ("epoch", Tape::Int(1))];
    let cut = || ("cut", map(vec![("seq", Tape::Int(0)), ("run", none())]));
    let newest = |log: &Tape| ("log", map(vec![("n", member(log, "n")), ("id", member(log, "id"))]));

    // The log's first two entries: Ana's own, and Ben's card, which she brings. Backend and phones check them alike.
    let entries = |who: &Talker, about: &Talker, brings: Tape, other: Tape, log: (&'static str, Tape)| {
        let line = ("line", Tape::Array(vec![about.who.first.clone()]));
        member(&done(who.signs("make_entries", vec![("chat", chat.clone()), log, ("brings", brings), line, cut(), ("other", other), at(10)])), "entries")
    };
    let firsts = |people: &[(&Talker, Tape)]| {
        let known = |person: &Talker, id: &Tape| {
            vec![("account", person.who.account.clone()), ("id", id.clone()), ("statement", Tape::Null), ("line", Tape::Array(vec![]))]
        };
        ("first", Tape::Array(people.iter().map(|(person, id)| map(known(person, id))).collect()))
    };
    let checking = |entries: Tape, from: Tape, first: (&'static str, Tape)| vec![("chat", chat.clone()), ("entries", entries), ("from", from), first];
    let opened = entries(&ana, &ana, Tape::Null, ben.first_id(), ("log", map(vec![("n", Tape::Int(0)), ("id", none())])));
    let log = member(&ok(&backend, "chat.verify_entries", checking(opened.clone(), Tape::Null, firsts(&[]))), "log");
    let brought = entries(&ana, &ben, ben.card.clone(), Tape::Null, newest(&log));
    let stranger = firsts(&[(&ana, none())]);
    assert_eq!(call(&ben.phone, "chat.verify_entries", checking(brought.clone(), log.clone(), stranger)), (1, Tape::text("contact_mismatch")));
    let known = firsts(&[(&ana, ana.first_id()), (&ben, ben.first_id())]);
    let log = member(&ok(&ben.phone, "chat.verify_entries", checking(brought.clone(), log, known)), "log");
    assert_eq!(member(&log, "n"), Tape::Int(2));
    let left_out: Vec<(&str, Tape)> = checking(brought, Tape::Null, firsts(&[])).into_iter().filter(|(name, _)| *name != "from").collect();
    assert_eq!(call(&backend, "chat.verify_entries", left_out), (2, Tape::text("argument `from` is missing")));
    let unsaid = map(vec![("account", ben.who.account.clone()), ("id", ben.first_id()), ("line", Tape::Array(vec![]))]);
    let unsaid = checking(Tape::Array(vec![]), log.clone(), ("first", Tape::Array(vec![unsaid])));
    assert_eq!(call(&backend, "chat.verify_entries", unsaid), (2, Tape::text("argument `statement` is missing")));

    // The key set: Ana's phone draws the secret, the backend checks what it can of it, and Ben's phone keeps it behind his handle.
    let making = [of(), vec![("others", Tape::Array(vec![ben.card.clone()])), newest(&log), at(11)]].concat();
    let made = done(ana.signs("make_key_set", making.clone()));
    let Tape::Map(shown) = &made else { panic!("a key set") };
    assert_eq!(shown.keys().map(String::as_str).collect::<Vec<_>>(), ["set"], "no secret");
    let handed = || vec![("set", member(&made, "set")), ("card", ana.card.clone())];
    let read = member(&ok(&backend, "chat.check_key_set", [of(), handed()].concat()), "set");
    assert_eq!((member(&read, "chat"), member(&read, "epoch")), (chat.clone(), Tape::Int(1)));

    let writing = |id: Tape| {
        let seen = ("seen", map(vec![("seq", Tape::Int(0)), ("run", none())]));
        [of(), vec![("id", id), ("count", Tape::Int(1)), ("prev", none()), ("words", Tape::text("See you at 7?")), seen, newest(&log), at(12)]].concat()
    };
    let sent = done(ana.signs("seal_message", writing(Tape::Null)));
    let id = member(&sent, "id");
    let again = done(ana.signs("seal_message", writing(id.clone())));
    assert_eq!((member(&again, "id"), bytes(&id).len()), (id.clone(), 16), "a message signed again keeps its id");
    assert_ne!(member(&again, "hash"), member(&sent, "hash"));
    let reading = || {
        let place = vec![("handle", ben.talk.clone()), ("from", ana.who.account.clone()), ("id", id.clone())];
        [of(), place, vec![("envelope", member(&sent, "envelope")), ("card", ana.card.clone())]].concat()
    };
    assert_eq!(call(&ben.phone, "talk.open_message", reading()), (1, Tape::text("wrong_recipient")), "before the set is opened");
    let kept = ok(&ben.phone, "talk.open_key_set", [vec![("handle", ben.talk.clone())], of(), handed()].concat());
    assert_eq!(kept, map(vec![]), "and no secret here either");
    let message = ok(&ben.phone, "talk.open_message", reading());
    assert_eq!((member(&member(&message, "message"), "words"), member(&message, "hash")), (Tape::text("See you at 7?"), member(&sent, "hash")));

    // The running hash, and what Ana's card is good for by the log.
    let hashed = |seq: i64| vec![("chat", chat.clone()), ("before", none()), ("seq", Tape::Int(seq)), ("hash", member(&sent, "hash"))];
    let run = member(&ok(&backend, "chat.run", hashed(1)), "run");
    let card_good = |n: i64| {
        let card = vec![("account", ana.who.account.clone()), ("rotations", Tape::Int(0)), ("n", Tape::Int(n))];
        call(
            &ben.phone,
            "chat.card_good",
            [vec![("log", log.clone()), firsts(&[(&ana, ana.first_id())]), ("seq", Tape::Int(1)), ("run", run.clone()), ("after", Tape::Array(vec![]))], card]
                .concat(),
        )
    };
    assert_eq!((card_good(1), card_good(2)), ((0, map(vec![])), (1, Tape::text("unknown_key"))));

    // A report is checked with the card alone, or with the identity its line had.
    let reported = |identity: Tape| vec![("message", member(&message, "signed")), ("card", ana.card.clone()), ("identity", identity)];
    let shown = ok(&backend, "chat.check_message", reported(Tape::Null));
    assert_eq!((member(&shown, "message"), member(&shown, "signed")), (member(&message, "message"), Tape::Null));
    assert_eq!(member(&ok(&backend, "chat.check_message", reported(none())), "signed"), Tape::Bool(false));

    let removal = member(&done(ana.signs("make_removal", vec![("chat", chat.clone()), ("id", id.clone()), at(13)])), "removal");
    let taking =
        |sender: &Talker| vec![("removal", removal.clone()), ("chat", chat.clone()), ("sender", sender.who.account.clone()), ("card", ana.card.clone())];
    assert_eq!(member(&ok(&backend, "chat.verify_removal", taking(&ana)), "id"), id);
    assert_eq!(call(&backend, "chat.verify_removal", taking(&ben)), (1, Tape::text("wrong_account")));

    let alerting = vec![("chat", chat.clone()), ("id", id.clone()), ("words", Tape::text("See you at 7?")), ("to", ben.card.clone()), at(12)];
    assert_eq!(bytes(&member(&done(ana.signs("make_alert", alerting)), "alert")).len(), 2304);
    // A group's alert: the body once, and a part for each receiver (crypto objects spec, rule 388).
    let group = Tape::text(&format!("g.{}", "A".repeat(22)));
    let alerting = vec![("chat", group), ("id", id), ("words", Tape::text("Tuesday?")), ("to", Tape::Array(vec![ben.card.clone()])), at(12)];
    let made = done(ana.signs("make_group_alert", alerting));
    let parts = member(&made, "parts");
    let Tape::Array(parts) = &parts else { panic!("parts are an array") };
    assert_eq!((parts.len(), member(&parts[0], "account")), (1, ben.who.account.clone()));
    assert!(bytes(&member(&made, "body")).len() > 100);

    // Another of Ana's devices made the next card: this handle signs nothing under it. Dropped, it answers no more, and Ben's stays.
    let next = vec![("handle", ana.who.device.clone()), ("chain", ana.who.chain.clone()), ("n", Tape::Int(2)), ("now", Tape::Int(T0 + 9))];
    let next = member(&ok(&ana.phone, "device.make_talk", next), "card");
    let under = vec![("handle", ana.talk.clone()), ("chain", ana.who.chain.clone()), ("newest", next)];
    assert_eq!(call(&ana.phone, "talk.make_key_set", [under, making].concat()), (1, Tape::text("unknown_key")));
    let dropping = |handle: &Tape| vec![("handle", handle.clone()), ("kind", Tape::text("talk"))];
    assert_eq!(call(&ana.phone, "drop", dropping(&ana.who.chain)), (2, Tape::text("not talk keys")));
    ok(&ana.phone, "drop", dropping(&ana.talk));
    assert_eq!(ana.signs("seal_message", writing(Tape::Null)).0, 2);
}

/// What the iPhone's extension does with a chat's alert: the point, its key's answer, the alert; the status and what was written.
#[expect(unsafe_code, reason = "the extension's C functions, called as its Swift calls them")]
fn extension_shows(sealed: &[u8], answer: impl Fn(&[u8]) -> Vec<u8>, alert: &[u8], now: i64, room: usize) -> (i32, Vec<u8>) {
    let mut point = [0u8; 65];
    // SAFETY: `sealed` is its length's bytes and `point` 65 writable ones.
    let opener = unsafe { sylo_crypto_mobile::alert::sylo_alert_request(sealed.as_ptr(), sealed.len(), point.as_mut_ptr()) };
    assert!(!opener.is_null());
    let shared = answer(&point);
    let (mut out, mut written, now) = (vec![0u8; room], 0usize, u64::try_from(now).unwrap());
    // SAFETY: the opener is the one just answered, each buffer is its length's bytes, and `out` and `written` are writable.
    let status = unsafe {
        sylo_crypto_mobile::alert::sylo_alert_open(
            opener,
            shared.as_ptr(),
            shared.len(),
            alert.as_ptr(),
            alert.len(),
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
fn a_phones_notification_code_draws_a_chats_alert_with_the_item_its_talk_handle_sealed_to_that_codes_key() {
    let (ana, ben) = (Talker::new(49), Talker::new(50));
    let code = Platform::new(&["background"], 51);
    let chat = member(&ok(&ana.phone, "chat.direct", vec![("a", ana.who.account.clone()), ("b", ben.who.account.clone())]), "chat");
    let id = Tape::bytes(&[7; 16]);
    let says =
        vec![("chat", chat.clone()), ("id", id.clone()), ("words", Tape::text("\"See you\" at 7?")), ("to", ben.card.clone()), ("at", Tape::Int(T0 + 12))];
    let alert = member(&done(ana.signs("make_alert", says)), "alert");

    let identity = member(&ok(&ana.phone, "device.info", vec![("handle", ana.who.device.clone())]), "identity");
    let person = |name: &str| {
        let number = vec![("rotations", Tape::Int(0)), ("n", Tape::Int(1))];
        map([vec![("account", ana.who.account.clone()), ("identity", identity.clone()), ("name", Tape::text(name))], number].concat())
    };
    let sealing = |people: Vec<Tape>| vec![("alertPk", Tape::bytes(&code.vault_pk())), ("people", Tape::Array(people))];
    let made = done(ben.signs("seal_alert_keys", sealing(vec![person("Ana Ruiz")])));
    let Tape::Map(shown) = &made else { panic!("the sealed item") };
    assert_eq!(shown.keys().map(String::as_str).collect::<Vec<_>>(), ["sealed"], "no secret");
    let sealed = member(&made, "sealed");
    assert_eq!(ben.signs("seal_alert_keys", sealing(vec![person("Ana"), person("Ben")])), (1, Tape::text("invalid_object")));
    let newest = vec![("handle", ben.talk.clone()), ("chain", ben.who.chain.clone()), ("newest", ana.card.clone())];
    assert_eq!(call(&ben.phone, "talk.seal_alert_keys", [newest, sealing(vec![])].concat()), (1, Tape::text("wrong_account")));

    // The iPhone's extension, a process of its own, gets JSON; its own answer opens the item and no other key's does.
    let (item, sent, now) = (bytes(&sealed), bytes(&alert), T0 + 13);
    let (status, json) = extension_shows(&item, |point| code.agree(point), &sent, now, 4096);
    let b64u = |value: &Tape| sylo_crypto_core::b64u::encode(&bytes(value));
    let Tape::Text(name) = &chat else { panic!("a chat's name") };
    let expected = format!(
        r#"{{"name":"Ana Ruiz","words":"\"See you\" at 7?","from":"{}","chat":"{name}","id":"{}","at":{}}}"#,
        b64u(&ana.who.account),
        b64u(&id),
        T0 + 12
    );
    assert_eq!((status, String::from_utf8(json).unwrap()), (0, expected));
    assert_eq!(extension_shows(&item, |point| Platform::new(&["background"], 52).agree(point), &sent, now, 4096), (1, Vec::new()));
    assert_eq!(extension_shows(&item, |point| code.agree(point), &sent, now + 2 * HOUR, 4096), (1, Vec::new()), "an alert two hours old");
    assert_eq!(extension_shows(&item, |point| code.agree(point), &sent, now, 64), (2, Vec::new()), "too little room for it");

    // Android's background task asks an instance, which holds no key for it.
    let phone = instance("staging");
    let asking = || ok(&phone, "alert.request", vec![("sealed", sealed.clone())]);
    let opening = |asked: &Tape, alert: &Tape| {
        let shared = Tape::bytes(&code.agree(&bytes(&member(asked, "point"))));
        vec![("request", member(asked, "handle")), ("sealed", sealed.clone()), ("shared", shared), ("alert", alert.clone()), ("now", Tape::Int(now))]
    };
    let asked = asking();
    let drawn = ok(&phone, "alert.open", opening(&asked, &alert));
    let said = [
        ("name", Tape::text("Ana Ruiz")),
        ("words", Tape::text("\"See you\" at 7?")),
        ("from", ana.who.account.clone()),
        ("chat", chat),
        ("id", id),
        ("at", Tape::Int(T0 + 12)),
    ];
    assert_eq!(drawn, map(said.to_vec()));
    assert_eq!(call(&phone, "alert.open", opening(&asked, &alert)).0, 2, "a request is used once");
    assert_eq!(call(&phone, "alert.open", opening(&asking(), &sealed)), (1, Tape::text("invalid_object")));
    let request = member(&asking(), "handle");
    let dropping = |kind: &str| vec![("handle", request.clone()), ("kind", Tape::text(kind))];
    assert_eq!(call(&phone, "drop", dropping("vault_request")), (2, Tape::text("not a vault request")));
    ok(&phone, "drop", dropping("alert_request"));
    assert_eq!(call(&phone, "alert.request", vec![("sealed", alert)]), (1, Tape::text("invalid_object")));
}

#[test]
#[expect(unsafe_code, reason = "the extension's C functions, called as its Swift calls them")]
fn the_alerts_c_functions_refuse_null_pointers_and_what_is_no_item() {
    use sylo_crypto_mobile::alert::{sylo_alert_free, sylo_alert_open, sylo_alert_request};
    let (mut point, mut written) = ([0u8; 65], 0usize);
    // SAFETY: a valid buffer and point; the bytes simply aren't an item.
    assert!(unsafe { sylo_alert_request(b"not an item".as_ptr(), 11, point.as_mut_ptr()) }.is_null());
    // SAFETY: a null item with a length is the case under test: nothing is read or written.
    assert!(unsafe { sylo_alert_request(core::ptr::null(), 11, point.as_mut_ptr()) }.is_null());
    // SAFETY: a null point is the case under test: nothing is written.
    assert!(unsafe { sylo_alert_request(point.as_ptr(), 65, core::ptr::null_mut()) }.is_null());
    let null = core::ptr::null();
    // SAFETY: a null opener is the case under test; every other pointer is null or valid.
    let status = unsafe { sylo_alert_open(core::ptr::null_mut(), null, 0, null, 0, 0, core::ptr::null_mut(), 0, &raw mut written) };
    assert_eq!((status, written), (2, 0));
    // SAFETY: null is nothing to drop.
    unsafe { sylo_alert_free(core::ptr::null_mut()) };
}

#[test]
fn a_phone_that_locks_a_device_out_sends_the_talk_card_it_kept_with_its_new_account_key_however_often_it_starts_again() {
    let (phone, backend) = (instance("staging"), instance("production"));
    let keys = Platform::new(&["background", "biometric", "passcode"], 48);
    let ana = person(&phone, &keys);
    let before = vec![ana.head.clone(), add_vault(&phone, &ana), add_talk_name(&phone, &ana)];
    let begins = |more: Vec<(&str, Tape)>| {
        let asked = vec![
            ("handle", ana.device.clone()),
            ("chain", ana.chain.clone()),
            ("now", Tape::Int(T0 + 10)),
            ("authority", Tape::text("biometric")),
            ("words", Tape::Null),
            ("wrap", Tape::Null),
            ("newWords", Tape::Bool(false)),
            ("dropScopes", Tape::Array(vec![])),
            ("dropEpochs", Tape::Array(vec![])),
        ];
        let begun = ok(&phone, "device.rotate_begin", [asked, more].concat());
        let signature = keys.sign("biometric", &bytes(&member(&begun, "message")));
        let signed = vec![("rotation", member(&begun, "handle")), ("body", member(&begun, "body")), ("signature", Tape::bytes(&signature))];
        ok(&phone, "device.rotate_finish", [vec![("handle", ana.device.clone()), ("chain", ana.chain.clone())], signed].concat())
    };
    let asking = |phone: &Instance, device: &Tape, chain: &Tape, at: i64| {
        call(phone, "device.rotated_talk", vec![("handle", device.clone()), ("chain", chain.clone()), ("now", Tape::Int(T0 + at))])
    };
    let nothing = (0, map(vec![("talk", Tape::Null)]));
    let after = |head: &Tape| ("heads", Tape::Array([before.clone(), vec![head.clone()]].concat()));

    // A caller that says nothing of a talk card, as an app before chats does, gets the rotation it always got.
    let plain = begins(vec![]);
    let chain = member(&ok(&phone, "chain.open", vec![after(&member(&plain, "head")), ("pinned", Tape::Null)]), "handle");
    assert_eq!(asking(&phone, &member(&plain, "device"), &chain, 11), nothing);

    let rotated = begins(vec![("talk", Tape::Bool(true))]);
    let Tape::Map(shown) = &rotated else { panic!("a rotation") };
    assert_eq!(shown.keys().map(String::as_str).collect::<Vec<_>>(), ["card", "device", "handoff", "head", "held", "words", "wrap"], "no talk key yet");
    let device = member(&rotated, "device");
    let sealed = |phone: &Instance, device: &Tape| {
        member(&ok(phone, "device.seal_vault", vec![("handle", device.clone()), ("vaultPk", Tape::bytes(&keys.vault_pk()))]), "vault")
    };
    let kept = sealed(&phone, &device);
    assert_eq!(asking(&phone, &device, &ana.chain, 11), (1, Tape::text("key_mismatch")), "nothing goes out before the head is stored");

    // The app ends here. Started again, the phone opens what it kept and sends the card made with the head.
    let starts = |vault: &Tape| {
        let phone = instance("staging");
        let request = ok(&phone, "device.vault_request", vec![("vault", vault.clone())]);
        let shared = Tape::Bytes(keys.agree(&bytes(&member(&request, "point"))));
        let device =
            member(&ok(&phone, "device.open_vault", vec![("request", member(&request, "handle")), ("vault", vault.clone()), ("shared", shared)]), "handle");
        let chain = member(&ok(&phone, "chain.open", vec![after(&member(&rotated, "head")), ("pinned", Tape::Null)]), "handle");
        (phone, device, chain)
    };
    let (first, second) = (starts(&kept), starts(&kept));
    let sent = [&first, &second].map(|(phone, device, chain)| member(&done(asking(phone, device, chain, 12)), "talk"));
    assert_eq!((member(&sent[0], "card"), member(&sent[0], "id")), (member(&sent[1], "card"), member(&sent[1], "id")));
    let chain = member(&ok(&backend, "chain.open", vec![after(&member(&rotated, "head")), ("pinned", Tape::Null)]), "handle");
    let taken = ok(&backend, "talk_card.verify_own", vec![("chain", chain), ("card", member(&sent[0], "card"))]);
    assert_eq!((member(&taken, "rotations"), member(&taken, "n")), (Tape::Int(1), Tape::Int(1)));

    // What it was given signs at once, and once the record is stored the phone keeps the keys no more: the record opens as any does.
    let (phone, device, chain) = second;
    let signing = vec![("handle", member(&sent[1], "handle")), ("chain", chain.clone()), ("newest", member(&sent[1], "card"))];
    let removal = vec![("chat", Tape::text("g.AAAAAAAAAAAAAAAAAAAAAA")), ("id", Tape::bytes(&[7; 16])), ("at", Tape::Int(T0 + 13))];
    ok(&phone, "talk.make_removal", [signing, removal].concat());
    ok(&phone, "device.talk_stored", vec![("handle", device.clone())]);
    assert_eq!(asking(&phone, &device, &chain, 14), nothing);
    let (phone, device, chain) = starts(&sealed(&phone, &device));
    assert_eq!(asking(&phone, &device, &chain, 15), nothing);
    let place = vec![("id", member(&sent[1], "id")), ("version", Tape::Int(1)), ("seen", Tape::Null), ("envelope", member(&sent[1], "envelope"))];
    let opened = ok(&phone, "device.open_talk", [vec![("handle", device), ("chain", chain)], place].concat());
    assert_eq!(member(&opened, "spk"), member(&taken, "spk"));
}
