//! A device whose keys the platform holds: signatures made outside the core (here by P-256 keys of the library, as a phone's hardware makes
//! them), taken back as DER with any s, checked under the key's entry and finished; the keys it may hold; and its vault, opened with a
//! hardware key's answer to a blinded point.

use alloc::string::String;
use alloc::vec;
use alloc::vec::Vec;

use p256::ecdsa::signature::hazmat::PrehashSigner as _;
use p256::ecdsa::{Signature, SigningKey};
use p256::elliptic_curve::PrimeField as _;
use p256::elliptic_curve::point::AffineCoordinates as _;
use p256::elliptic_curve::sec1::{FromSec1Point as _, ToSec1Point as _};
use p256::{AffinePoint, ProjectivePoint, Scalar};

use crate::cbor::{Map, Value};
use crate::chain::{Chain, Verifier};
use crate::check::ScopeEpoch;
use crate::dev::DevDevice;
use crate::error::Code;
use crate::es256;
use crate::hash::sha256;
use crate::keys::Activation;
use crate::object::{self, ObjectType, Role};
use crate::platform::{BackgroundKey, PlatformDevice, PlatformKey};
use crate::random::Random;
use crate::root::EpochPlan;
use crate::test_support::{Counter, T0};
use crate::vault;
use crate::verify::{self, Command, IntentRole};

const HOUR: u64 = 3_600_000;

/// The platform's keys for one device: software keys of the library standing in for hardware ones, by role.
struct Hardware {
    keys: Vec<(Role, SigningKey)>,
}

impl Hardware {
    fn new(roles: &[Role], random: &mut dyn Random) -> Self {
        let keys = roles
            .iter()
            .map(|role| {
                let mut bytes = [0u8; 32];
                random.fill(&mut bytes).unwrap();
                (*role, SigningKey::from_slice(&bytes).unwrap())
            })
            .collect();
        Self { keys }
    }

    fn public(&self) -> Vec<PlatformKey> {
        self.keys
            .iter()
            .map(|(role, key)| PlatformKey { role: *role, public: key.verifying_key().to_sec1_point(false).as_bytes().try_into().unwrap() })
            .collect()
    }

    fn key(&self, role: Role) -> &SigningKey {
        &self.keys.iter().find(|(held, _)| *held == role).unwrap().1
    }

    /// The message hashed once with SHA-256 and signed, as `SHA256withECDSA` and `ecdsaSignatureMessageX962SHA256` do: r and s as the
    /// library gives them, with whatever s it gives.
    fn sign(&self, role: Role, message: &[u8]) -> Signature {
        self.key(role).sign_prehash(&sha256(message)).unwrap()
    }
}

/// One DER INTEGER of a big-endian number, minimal and positive.
fn der_integer(value: &[u8]) -> Vec<u8> {
    let start = value.iter().position(|byte| *byte != 0).unwrap_or(value.len().saturating_sub(1));
    let mut digits = value[start..].to_vec();
    if digits[0] & 0x80 != 0 {
        digits.insert(0, 0);
    }
    let mut out = vec![0x02, u8::try_from(digits.len()).unwrap()];
    out.extend(digits);
    out
}

/// The DER `ECDSA-Sig-Value` of r and s, as hardware gives a signature.
fn der(r: &[u8], s: &[u8]) -> Vec<u8> {
    let body = [der_integer(r), der_integer(s)].concat();
    let mut out = vec![0x30, u8::try_from(body.len()).unwrap()];
    out.extend(body);
    out
}

fn halves(signature: &Signature) -> ([u8; 32], [u8; 32]) {
    let bytes = signature.to_bytes();
    (bytes[..32].try_into().unwrap(), bytes[32..].try_into().unwrap())
}

/// The signature with s replaced by n - s: as valid to a verifier that takes any s, and the one rule 15 has a device replace.
#[expect(clippy::arithmetic_side_effects, reason = "a scalar's negation is modulo the curve's order")]
fn high_s(signature: &Signature) -> [u8; 32] {
    let low = signature.normalize_s();
    let s: Scalar = *low.s();
    (-s).to_repr().as_slice().try_into().unwrap()
}

fn plans() -> Vec<EpochPlan> {
    ["conversation", "core"].iter().map(|scope| EpochPlan { scope: String::from(*scope), epoch: 1, from: T0 }).collect()
}

/// A platform device of a new account with a key of each role, and its chain, as production verifies it: no dev device in it.
fn account(random: &mut dyn Random) -> (Hardware, PlatformDevice, Vec<u8>, Chain) {
    let hardware = Hardware::new(&[Role::Background, Role::Biometric, Role::Passcode], random);
    let device = PlatformDevice::generate(hardware.public(), random).unwrap();
    let genesis = device.genesis(T0, &plans(), random).unwrap();
    let chain = Chain::verify(&[&genesis], Verifier::Production, None).unwrap();
    (hardware, device, genesis, chain)
}

fn nonce(random: &mut dyn Random) -> Value {
    let mut nonce = [0u8; 16];
    random.fill(&mut nonce).unwrap();
    Value::bytes(&nonce)
}

fn session_members(chain: &Chain, activation: &Activation, random: &mut dyn Random) -> Map {
    let scopes = Value::Array(vec![ScopeEpoch { scope: String::from("core"), epoch: 1 }.to_value().unwrap()]);
    Map::new()
        .with("kind", Value::text("session"))
        .unwrap()
        .with("account", Value::bytes(chain.account()))
        .unwrap()
        .with("bundle", Value::bytes(&chain.head().unwrap()))
        .unwrap()
        .with("scopes", scopes)
        .unwrap()
        .with("nbf", Value::Int(i64::try_from(T0).unwrap()))
        .unwrap()
        .with("exp", Value::Int(i64::try_from(T0 + HOUR).unwrap()))
        .unwrap()
        .with("nonce", nonce(random))
        .unwrap()
        .with("reads", Value::Int(10))
        .unwrap()
        .with("aud", Value::bytes(activation.id()))
        .unwrap()
}

fn action(chain: &Chain) -> Vec<u8> {
    let members = Map::new()
        .with("kind", Value::text("send"))
        .unwrap()
        .with("account", Value::bytes(chain.account()))
        .unwrap()
        .with("run", Value::text("r1"))
        .unwrap()
        .with("idem", Value::bytes(&[7; 16]))
        .unwrap()
        .with("connection", Value::text("c1"))
        .unwrap()
        .with("to", Value::Array(vec![Value::text("ana@example.com")]))
        .unwrap()
        .with("text", Value::text("on my way"))
        .unwrap();
    crate::make::encode_object(ObjectType::Action, &members).unwrap()
}

fn approval_members(chain: &Chain, action: &[u8], random: &mut dyn Random) -> Map {
    Map::new()
        .with("account", Value::bytes(chain.account()))
        .unwrap()
        .with("bundle", Value::bytes(&chain.head().unwrap()))
        .unwrap()
        .with("action", Value::bytes(&crate::hash::object_id(action).unwrap()))
        .unwrap()
        .with("count", Value::Int(1))
        .unwrap()
        .with("nbf", Value::Int(i64::try_from(T0).unwrap()))
        .unwrap()
        .with("exp", Value::Int(i64::try_from(T0 + HOUR).unwrap()))
        .unwrap()
        .with("nonce", nonce(random))
        .unwrap()
}

/// What the platform does with an object the device prepared: signs its message with the key of `role`, giving DER with the s it got.
fn signed(hardware: &Hardware, device: &PlatformDevice, kind: ObjectType, members: &Map, role: Role) -> Vec<u8> {
    let prepared = device.prepare(kind, members, role).unwrap();
    let (r, s) = halves(&hardware.sign(role, &prepared.message));
    device.finish(kind, role, &prepared.body, &der(&r, &s)).unwrap()
}

#[test]
fn objects_signed_outside_the_core_verify_as_the_devices_under_the_role_that_signed() {
    let random = &mut Counter(9000);
    let (hardware, device, _, chain) = account(random);
    let activation = Activation::generate(random).unwrap();
    let intent = signed(&hardware, &device, ObjectType::Intent, &session_members(&chain, &activation, random), Role::Background);
    let verified = verify::verify_intent(&chain, &intent, T0 + 1, IntentRole::Activation(activation.id()), None, &[], verify::Taken::Unproved).unwrap();
    assert_eq!((verified.signed.device, verified.signed.role), (*device.id(), Role::Background));

    let action = action(&chain);
    let command = Command { kind: "send", connection: "c1", run: "r1" };
    for role in [Role::Biometric, Role::Passcode] {
        let approval = signed(&hardware, &device, ObjectType::Approval, &approval_members(&chain, &action, random), role);
        let checked = verify::verify_approval(&chain, &approval, &action, command, T0 + 1, 0, None, verify::Taken::Unproved).unwrap();
        assert_eq!(checked.signed.role, role);
    }

    // What the intent's keys open is what the core derived from the ARK it holds.
    let sealed = device.seal_intent_keys(activation.key_object(), &intent, random).unwrap();
    let (_, keys) = verify::open_intent_keys(&chain, &intent, T0 + 1, &activation, &sealed).unwrap();
    assert_eq!(keys.iter().map(|key| key.scope.clone()).collect::<Vec<_>>(), vec![ScopeEpoch { scope: String::from("core"), epoch: 1 }]);
}

#[test]
fn a_log_entry_carries_the_pin_the_background_key_signed_and_a_relabelled_fork_fails_another_device() {
    use crate::envelope::Authentication;
    use crate::unlock_log::{Entry, Head, Held, Served, SignedPin, log_context, log_hash, log_pin_input, log_pin_signed_with, verify_log};

    let random = &mut Counter(9900);
    let (hardware, device, _, chain) = account(random);
    let sign = |role: Role, pin: &Head| {
        let (r, s) = halves(&hardware.sign(role, &log_pin_input(chain.account(), pin.seq, &pin.hash).unwrap()));
        der(&r, &s)
    };
    // The history the backend showed this device: one entry, which it verified and pinned.
    let shown = device.log_entry(&chain, b"an intent", T0, T0, None, random).unwrap();
    let mine = Entry { seq: 1, at: T0, writer: "app", prev: None, envelope: &shown };
    let pin = Head { seq: 1, hash: log_hash(chain.account(), &mine).unwrap() };
    let entry = device.log_entry(&chain, b"another intent", T0, T0, Some((pin, &sign(Role::Background, &pin))), random).unwrap();

    let opened = device.open(&chain, "core", &log_context(chain.account()).unwrap(), &entry, Authentication::Required).unwrap();
    let body = object::decode(ObjectType::UnlockLogEntry, &opened.plaintext).unwrap();
    let carried = body.map.get("pin").and_then(Value::as_map).unwrap();
    let by = carried.get("by").and_then(Value::as_bytes).unwrap();
    assert_eq!(by, device.kid(Role::Background).unwrap());
    let sig = carried.get("sig").and_then(Value::as_bytes).unwrap();
    let signature = log_pin_signed_with(chain.account(), &SignedPin { seq: 1, hash: &pin.hash, by, sig }, &chain.ever_known_keys(), chain.known_keys());
    let signature = signature.unwrap();
    assert!(signature.signed && signature.current);
    assert_eq!(signature.device, Some(*device.id()));

    // Another device was shown a different first entry: this device's entry fails its check, whatever writer the backend labels it with.
    let other = device.log_entry(&chain, b"a rewritten intent", T0, T0, None, random).unwrap();
    let first = Entry { seq: 1, at: T0, writer: "app", prev: None, envelope: &other };
    let first_hash = log_hash(chain.account(), &first).unwrap();
    for writer in ["app", "service", "backend", "someone"] {
        let second = Entry { seq: 2, at: T0, writer, prev: Some(&first_hash), envelope: &entry };
        let head = Head { seq: 2, hash: log_hash(chain.account(), &second).unwrap() };
        let page = [
            Served { entry: first, pin: None, pin_signed: false, pin_signer: None },
            Served { entry: second, pin: Some(pin), pin_signed: signature.signed, pin_signer: Some((by, signature.current)) },
        ];
        let checked = verify_log(chain.account(), &Held { pin: None, kept: &[], dismissed: &[] }, Some(head), &page);
        assert_eq!(checked, Err(Code::LogFork), "{writer}");
    }

    // Another key's signature, another pin's, and bytes that aren't DER make no entry.
    let elsewhere = Head { seq: 2, ..pin };
    for bad in [sign(Role::Passcode, &pin), sign(Role::Background, &elsewhere), vec![0; 64]] {
        assert_eq!(device.log_entry(&chain, b"an intent", T0, T0, Some((pin, &bad)), random).err(), Some(Code::BadSignature));
    }
}

#[test]
fn a_high_s_from_the_platform_is_made_low_before_the_signature_goes_in() {
    let random = &mut Counter(9100);
    let (hardware, device, _, chain) = account(random);
    let activation = Activation::generate(random).unwrap();
    let prepared = device.prepare(ObjectType::Intent, &session_members(&chain, &activation, random), Role::Background).unwrap();
    let signature = hardware.sign(Role::Background, &prepared.message);
    let (r, _) = halves(&signature);
    let high = high_s(&signature);
    // A verifier refuses the high s itself (rule 15): the device must replace it.
    assert!(!es256::verify(device.key(Role::Background).unwrap(), &prepared.message, &[r, high].concat()));
    let finished = device.finish(ObjectType::Intent, Role::Background, &prepared.body, &der(&r, &high)).unwrap();
    let sig = *object::decode(ObjectType::Intent, &finished).unwrap().signature().unwrap();
    assert_eq!(sig, <[u8; 64]>::from(signature.normalize_s().to_bytes()));
    assert!(verify::verify_intent(&chain, &finished, T0 + 1, IntentRole::Activation(activation.id()), None, &[], verify::Taken::Unproved).is_ok());
    assert_eq!(es256::low_s(&[r, high].concat()).unwrap(), sig);
}

#[test]
fn a_signature_by_another_key_or_over_other_bytes_is_refused() {
    let random = &mut Counter(9200);
    let (hardware, device, _, chain) = account(random);
    let activation = Activation::generate(random).unwrap();
    let prepared = device.prepare(ObjectType::Intent, &session_members(&chain, &activation, random), Role::Background).unwrap();
    let by_passcode = halves(&hardware.sign(Role::Passcode, &prepared.message));
    assert_eq!(device.finish(ObjectType::Intent, Role::Background, &prepared.body, &der(&by_passcode.0, &by_passcode.1)), Err(Code::BadSignature));
    let stranger = Hardware::new(&[Role::Background], random);
    let by_stranger = halves(&stranger.sign(Role::Background, &prepared.message));
    assert_eq!(device.finish(ObjectType::Intent, Role::Background, &prepared.body, &der(&by_stranger.0, &by_stranger.1)), Err(Code::BadSignature));
    let over_other = halves(&hardware.sign(Role::Background, b"another message"));
    assert_eq!(device.finish(ObjectType::Intent, Role::Background, &prepared.body, &der(&over_other.0, &over_other.1)), Err(Code::BadSignature));
    // The body names the background key: finishing it as the passcode key's is refused whatever the signature.
    let fine = halves(&hardware.sign(Role::Background, &prepared.message));
    assert_eq!(device.finish(ObjectType::Intent, Role::Passcode, &prepared.body, &der(&fine.0, &fine.1)), Err(Code::UnknownKey));
    assert!(device.finish(ObjectType::Intent, Role::Background, &prepared.body, &der(&fine.0, &fine.1)).is_ok());
}

#[test]
fn der_that_isnt_one_minimal_sequence_of_r_and_s_is_refused() {
    let random = &mut Counter(9300);
    let hardware = Hardware::new(&[Role::Background], random);
    let (r, s) = halves(&hardware.sign(Role::Background, b"m"));
    let good = der(&r, &s);
    assert!(es256::from_der(&good).is_ok());
    let mut trailing = good.clone();
    trailing.push(0);
    let one_padded = [der_integer(&r), vec![0x02, 2, 0, 1]].concat();
    let non_minimal = [vec![0x30, u8::try_from(one_padded.len()).unwrap()], one_padded].concat();
    let negative = [vec![0x30, 6, 0x02, 1, 0x80, 0x02, 1, 0x01]].concat();
    let long_form = [vec![0x30, 0x81, u8::try_from(good.len() - 2).unwrap()], good[2..].to_vec()].concat();
    let zero_r = der(&[0; 32], &s);
    let order = [
        0xff, 0xff, 0xff, 0xff, 0x00, 0x00, 0x00, 0x00, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xbc, 0xe6, 0xfa, 0xad, 0xa7, 0x17, 0x9e, 0x84, 0xf3,
        0xb9, 0xca, 0xc2, 0xfc, 0x63, 0x25, 0x51,
    ];
    let r_at_n = der(&order, &s);
    let only_r = [vec![0x30, u8::try_from(der_integer(&r).len()).unwrap()], der_integer(&r)].concat();
    for bad in [trailing, non_minimal, negative, long_form, zero_r, r_at_n, only_r, vec![], vec![0x30, 0]] {
        assert_eq!(es256::from_der(&bad), Err(Code::BadSignature), "{bad:02x?}");
    }
    assert_eq!(es256::low_s(&[0; 63]), Err(Code::BadSignature));
}

#[test]
fn approvals_and_routine_intents_take_a_presence_key_and_a_device_signs_only_with_keys_it_has() {
    let random = &mut Counter(9400);
    let (_, device, _, chain) = account(random);
    let action = action(&chain);
    assert_eq!(device.prepare(ObjectType::Approval, &approval_members(&chain, &action, random), Role::Background).err(), Some(Code::WrongKeyRole));
    // An approval marked `!acting` is the one the background key signs too (rule 243, from 1.42); any other extension leaves the need as it was.
    let mut acting = approval_members(&chain, &action, random);
    acting.insert("ext", Value::Map(Map::new().with(crate::host::ACTING_EXTENSION, Value::text("host-mac-Qx81")).unwrap())).unwrap();
    assert!(device.prepare(ObjectType::Approval, &acting, Role::Background).is_ok());
    assert!(device.prepare(ObjectType::Approval, &acting, Role::Passcode).is_ok());
    let mut stray = approval_members(&chain, &action, random);
    stray.insert("ext", Value::Map(Map::new().with("note", Value::text("x")).unwrap())).unwrap();
    assert_eq!(device.prepare(ObjectType::Approval, &stray, Role::Background).err(), Some(Code::WrongKeyRole));
    let schedule = Map::new().with("every", Value::text("weekday")).unwrap();
    let mut routine = session_members(&chain, &Activation::generate(random).unwrap(), random).without(&["aud", "kind"]);
    routine.insert("kind", Value::text("routine")).unwrap();
    routine.insert("routine", Value::text("AAECAwQFBgcICQoLDA0ODw")).unwrap();
    routine.insert("schedule", Value::Map(schedule)).unwrap();
    routine.insert("releases", Value::Int(5)).unwrap();
    assert_eq!(device.prepare(ObjectType::Intent, &routine, Role::Background).err(), Some(Code::WrongKeyRole));
    assert!(device.prepare(ObjectType::Intent, &routine, Role::Biometric).is_ok());
    // A routine that carries `!look` is the one a background key signs (rule 67).
    routine.insert("ext", Value::Map(Map::new().with(object::LOOK_EXTENSION, Value::Bool(true)).unwrap())).unwrap();
    assert!(device.prepare(ObjectType::Intent, &routine, Role::Background).is_ok());
    assert!(device.prepare(ObjectType::Intent, &routine, Role::Biometric).is_ok());
    assert_eq!(device.prepare(ObjectType::Bundle, &Map::new(), Role::Background).err(), Some(Code::Internal));

    let hardware = Hardware::new(&[Role::Background, Role::Passcode], random);
    let passcode_only = PlatformDevice::generate(hardware.public(), random).unwrap();
    assert_eq!(passcode_only.prepare(ObjectType::Approval, &approval_members(&chain, &action, random), Role::Biometric).err(), Some(Code::UnknownKey));
}

#[test]
fn a_hands_grant_signed_with_the_background_key_verifies_and_so_does_one_a_presence_key_signed() {
    let random = &mut Counter(9450);
    let (hardware, device, _, chain) = account(random);
    let session = es256::PrivateKey::generate(random).unwrap().public().unwrap();
    let hands = Map::new()
        .with("kind", Value::text("hands"))
        .unwrap()
        .with("account", Value::bytes(chain.account()))
        .unwrap()
        .with("bundle", Value::bytes(&chain.head().unwrap()))
        .unwrap()
        .with("scopes", Value::Array(Vec::new()))
        .unwrap()
        .with("nbf", Value::Int(i64::try_from(T0).unwrap()))
        .unwrap()
        .with("exp", Value::Int(i64::try_from(T0 + 604_800_000).unwrap()))
        .unwrap()
        .with("nonce", nonce(random))
        .unwrap()
        .with("browser", Value::bytes(&session))
        .unwrap()
        .with("ext", Value::Map(Map::new().with("label", Value::text("Work laptop")).unwrap()))
        .unwrap();
    let grant = signed(&hardware, &device, ObjectType::Intent, &hands, Role::Background);
    let verified = verify::verify_intent(&chain, &grant, T0 + 1, IntentRole::Reader, None, &[], verify::Taken::Unproved).unwrap();
    assert_eq!((verified.body.kind, verified.signed.role), (object::IntentKind::Hands, Role::Background));
    // A presence key still signs one: a grant an earlier app made still verifies.
    let earlier = signed(&hardware, &device, ObjectType::Intent, &hands, Role::Biometric);
    assert!(verify::verify_intent(&chain, &earlier, T0 + 1, IntentRole::Reader, None, &[], verify::Taken::Unproved).is_ok());
}

#[test]
fn a_devices_keys_are_one_background_key_and_one_or_two_presence_keys_each_valid() {
    let random = &mut Counter(9500);
    let roles = |roles: &[Role], random: &mut Counter| Hardware::new(roles, random).public();
    for refused in [
        roles(&[Role::Background], random),
        roles(&[Role::Passcode], random),
        roles(&[Role::Background, Role::Background, Role::Passcode], random),
        roles(&[Role::Background, Role::Passcode, Role::Passcode], random),
    ] {
        assert_eq!(PlatformDevice::generate(refused, random).err(), Some(Code::InvalidObject));
    }
    let mut repeated = roles(&[Role::Background, Role::Passcode], random);
    repeated[1].public = repeated[0].public;
    assert_eq!(PlatformDevice::generate(repeated, random).err(), Some(Code::InvalidObject));
    let mut off_curve = roles(&[Role::Background, Role::Passcode], random);
    off_curve[1].public[64] ^= 1;
    assert_eq!(PlatformDevice::generate(off_curve, random).err(), Some(Code::InvalidKey));
    let device = PlatformDevice::generate(roles(&[Role::Passcode, Role::Background], random), random).unwrap();
    assert_eq!(device.keys().iter().map(|key| key.role).collect::<Vec<_>>(), vec![Role::Background, Role::Passcode]);
}

/// The platform's vault key, standing in for a hardware one: its scalar, and the x-coordinate of its product with a point, as ECDH gives.
struct VaultKey(Scalar);

impl VaultKey {
    fn new(random: &mut dyn Random) -> Self {
        let mut bytes = [0u8; 32];
        random.fill(&mut bytes).unwrap();
        Self(Option::<Scalar>::from(Scalar::from_repr(bytes.into())).unwrap())
    }

    #[expect(clippy::arithmetic_side_effects, reason = "P-256's group law is modular")]
    fn public(&self) -> Vec<u8> {
        (ProjectivePoint::GENERATOR * self.0).to_affine().to_sec1_point(false).as_bytes().to_vec()
    }

    #[expect(clippy::arithmetic_side_effects, reason = "P-256's group law is modular")]
    fn agree(&self, point: &[u8]) -> Vec<u8> {
        let point = AffinePoint::from_sec1_bytes(point).unwrap();
        (ProjectivePoint::from(point) * self.0).to_affine().x().to_vec()
    }
}

#[test]
fn a_vault_opens_with_the_vault_keys_answer_to_a_point_blinded_afresh_each_time() {
    let random = &mut Counter(9600);
    let (hardware, device, genesis, _) = account(random);
    let vault_key = VaultKey::new(random);
    let sealed = device.seal_vault(&vault_key.public(), random).unwrap();
    assert_eq!(vault::vault_key(&sealed).unwrap(), vault_key.public());
    let (blind, point) = vault::request(&sealed, random).unwrap();
    let (_, other_point) = vault::request(&sealed, random).unwrap();
    assert_ne!(point, other_point);
    let opened = PlatformDevice::open_vault(&blind, &sealed, &vault_key.agree(&point)).unwrap();
    assert_eq!(opened.id(), device.id());
    assert_eq!(opened.keys(), device.keys());
    assert_eq!(opened.identity().unwrap().public().unwrap(), device.identity().unwrap().public().unwrap());
    // The device that comes back signs as the one that went in, under the chain its genesis started.
    let chain = Chain::verify(&[&genesis], Verifier::Production, None).unwrap();
    let activation = Activation::generate(random).unwrap();
    let intent = signed(&hardware, &opened, ObjectType::Intent, &session_members(&chain, &activation, random), Role::Background);
    assert!(verify::verify_intent(&chain, &intent, T0 + 1, IntentRole::Activation(activation.id()), None, &[], verify::Taken::Unproved).is_ok());
}

#[test]
fn another_vault_key_an_unblinded_answer_or_a_changed_vault_opens_nothing() {
    let random = &mut Counter(9700);
    let (_, device, _, _) = account(random);
    let vault_key = VaultKey::new(random);
    let sealed = device.seal_vault(&vault_key.public(), random).unwrap();
    let (blind, point) = vault::request(&sealed, random).unwrap();
    let stranger = VaultKey::new(random);
    assert_eq!(PlatformDevice::open_vault(&blind, &sealed, &stranger.agree(&point)).err(), Some(Code::OpenFailed));
    // The key's answer for the sealing point itself: what `r` was for, so it opens nothing taken as the answer to `r·E`.
    let epk = cbor_member(&sealed, "epk");
    assert_eq!(PlatformDevice::open_vault(&blind, &sealed, &vault_key.agree(&epk)).err(), Some(Code::OpenFailed));
    let mut ct = cbor_member(&sealed, "ct");
    ct[0] ^= 1;
    let map = crate::cbor::decode(&sealed, 4096).unwrap().as_map().unwrap().without(&["ct"]).with("ct", Value::Bytes(ct)).unwrap();
    let changed = crate::cbor::encode(&Value::Map(map)).unwrap();
    assert_eq!(PlatformDevice::open_vault(&blind, &changed, &vault_key.agree(&point)).err(), Some(Code::OpenFailed));
    assert_eq!(PlatformDevice::open_vault(&blind, &sealed, &[0xff; 32]).err(), Some(Code::OpenFailed));
    assert_eq!(PlatformDevice::open_vault(&blind, &sealed, &[1; 31]).err(), Some(Code::OpenFailed));
    assert_eq!(vault::request(b"not a vault", random).err(), Some(Code::InvalidObject));
    assert_eq!(device.seal_vault(&[4; 65], random).err(), Some(Code::InvalidKey));
}

fn cbor_member(sealed: &[u8], name: &str) -> Vec<u8> {
    let value = crate::cbor::decode(sealed, 4096).unwrap();
    value.as_map().unwrap().get(name).unwrap().as_bytes().unwrap().to_vec()
}

#[test]
fn a_second_phone_joins_with_the_recovery_words_and_signs_with_its_own_hardware_keys() {
    let random = &mut Counter(9800);
    let (_, first, genesis, chain) = account(random);
    let (words, wrap) = first.recovery(&chain, random).unwrap();
    let hardware = Hardware::new(&[Role::Background, Role::Biometric], random);
    let second = PlatformDevice::recover(&chain, &words, &wrap, hardware.public(), random).unwrap();
    assert_eq!(second.identity().unwrap().public().unwrap(), first.identity().unwrap().public().unwrap());
    assert_ne!(second.id(), first.id());

    let mut devices = vec![first.device_entry().unwrap(), second.device_entry().unwrap()];
    devices.sort_by(|a, b| a.as_map().unwrap().get("id").unwrap().as_bytes().cmp(&b.as_map().unwrap().get("id").unwrap().as_bytes()));
    let scopes = Value::Array(plans().iter().map(|plan| second.epoch_entry(plan).unwrap()).collect());
    let members = Map::new()
        .with("seq", Value::Int(1))
        .unwrap()
        .with("account", Value::bytes(chain.account()))
        .unwrap()
        .with("prev", Value::bytes(&chain.head().unwrap()))
        .unwrap()
        .with("at", Value::Int(i64::try_from(T0 + 1).unwrap()))
        .unwrap()
        .with("devices", Value::Array(devices))
        .unwrap()
        .with("scopes", scopes)
        .unwrap();
    let joined = second.sign_head(&members, random).unwrap();
    let chain = Chain::verify(&[&genesis, &joined], Verifier::Production, None).unwrap();
    let activation = Activation::generate(random).unwrap();
    let intent = signed(&hardware, &second, ObjectType::Intent, &session_members(&chain, &activation, random), Role::Background);
    let verified = verify::verify_intent(&chain, &intent, T0 + 1, IntentRole::Activation(activation.id()), None, &[], verify::Taken::Unproved).unwrap();
    assert_eq!(verified.signed.device, *second.id());
    // Words of another account don't open this one's wrap.
    let (_, _, _, other_chain) = account(random);
    assert_eq!(PlatformDevice::recover(&other_chain, &words, &wrap, hardware.public(), random).err(), Some(Code::WrongContext));
}

#[test]
fn a_dev_device_hands_its_account_to_a_platform_device_on_the_same_phone() {
    let random = &mut Counter(9900);
    let dev = DevDevice::generate(random).unwrap();
    let hardware = Hardware::new(&[Role::Background, Role::Passcode], random);
    let device = PlatformDevice::from_root(dev.root().copy().unwrap(), hardware.public(), random).unwrap();
    assert_eq!(device.identity().unwrap().public().unwrap(), dev.identity().unwrap().public().unwrap());
    assert_ne!(device.id(), dev.id());
    let entry = device.device_entry().unwrap();
    assert!(entry.as_map().unwrap().get("dev").is_none());
}

#[test]
fn a_device_whose_keys_are_kept_in_software_is_marked_soft_and_production_accepts_it() {
    let random = &mut Counter(9950);
    let hardware = Hardware::new(&[Role::Background, Role::Passcode], random);
    let device = PlatformDevice::generate(hardware.public(), random).unwrap().marked(Some(object::Marker::Soft)).unwrap();
    assert_eq!(device.marker(), Some(object::Marker::Soft));
    let entry = device.device_entry().unwrap();
    assert_eq!(entry.as_map().unwrap().get("soft"), Some(&Value::Bool(true)));
    assert!(entry.as_map().unwrap().get("dev").is_none());
    let listed = object::Device::from_value(&entry).unwrap();
    assert_eq!(listed.marker(), Some(object::Marker::Soft));
    assert_eq!(listed.to_value().unwrap(), entry, "the entry a head lists, byte for byte");
    let genesis = device.genesis(T0, &plans(), random).unwrap();
    let chain = Chain::verify(&[&genesis], Verifier::Production, None).unwrap();
    // It signs as any platform device does, here a session intent with its background key.
    let activation = Activation::generate(random).unwrap();
    let intent = signed(&hardware, &device, ObjectType::Intent, &session_members(&chain, &activation, random), Role::Background);
    assert!(verify::verify_intent(&chain, &intent, T0 + 1, IntentRole::Activation(activation.id()), None, &[], verify::Taken::Unproved).is_ok());
}

#[test]
fn a_development_builds_software_keys_are_marked_dev_and_production_refuses_them() {
    let random = &mut Counter(9960);
    let hardware = Hardware::new(&[Role::Background, Role::Biometric, Role::Passcode], random);
    let device = PlatformDevice::generate(hardware.public(), random).unwrap().marked(Some(object::Marker::Dev)).unwrap();
    assert_eq!(device.device_entry().unwrap().as_map().unwrap().get("dev"), Some(&Value::Bool(true)));
    let genesis = device.genesis(T0, &plans(), random).unwrap();
    assert_eq!(Chain::verify(&[&genesis], Verifier::Production, None).err(), Some(Code::DevDevice));
    assert!(Chain::verify(&[&genesis], Verifier::Development, None).is_ok());
}

#[test]
fn a_soft_device_has_no_biometric_key_since_the_check_there_is_the_apps() {
    let random = &mut Counter(9970);
    let hardware = Hardware::new(&[Role::Background, Role::Biometric, Role::Passcode], random);
    let made = PlatformDevice::generate(hardware.public(), random).unwrap();
    assert_eq!(made.marked(Some(object::Marker::Soft)).err(), Some(Code::InvalidObject));
    // Decoded, an entry marked soft that lists a biometric key, or soft beside dev, or soft of false, is refused too (rule 244).
    let plain = PlatformDevice::generate(hardware.public(), random).unwrap().device_entry().unwrap();
    let with = |members: &[(&str, Value)]| {
        let mut map = plain.as_map().unwrap().clone();
        for (name, value) in members {
            map.insert(name, value.clone()).unwrap();
        }
        object::Device::from_value(&Value::Map(map)).err()
    };
    assert_eq!(with(&[("soft", Value::Bool(true))]), Some(Code::InvalidObject), "a biometric key");
    let passcode_only = PlatformDevice::generate(Hardware::new(&[Role::Background, Role::Passcode], random).public(), random).unwrap();
    let entry = passcode_only.device_entry().unwrap();
    let marked = |members: &[(&str, Value)]| {
        let mut map = entry.as_map().unwrap().clone();
        for (name, value) in members {
            map.insert(name, value.clone()).unwrap();
        }
        object::Device::from_value(&Value::Map(map)).map(|device| device.marker())
    };
    assert_eq!(marked(&[("soft", Value::Bool(true))]), Ok(Some(object::Marker::Soft)));
    assert_eq!(marked(&[("soft", Value::Bool(false))]), Err(Code::InvalidObject));
    assert_eq!(marked(&[("soft", Value::Bool(true)), ("dev", Value::Bool(true))]), Err(Code::InvalidObject));
    assert_eq!(marked(&[]), Ok(None));
}

#[test]
fn a_vault_keeps_the_devices_marker() {
    let random = &mut Counter(9980);
    let hardware = Hardware::new(&[Role::Background, Role::Passcode], random);
    for marker in [None, Some(object::Marker::Soft), Some(object::Marker::Dev)] {
        let device = PlatformDevice::generate(hardware.public(), random).unwrap().marked(marker).unwrap();
        let vault_key = VaultKey::new(random);
        let sealed = device.seal_vault(&vault_key.public(), random).unwrap();
        let (blind, point) = vault::request(&sealed, random).unwrap();
        let opened = PlatformDevice::open_vault(&blind, &sealed, &vault_key.agree(&point)).unwrap();
        assert_eq!(opened.marker(), marker);
        assert_eq!(opened.device_entry().unwrap(), device.device_entry().unwrap());
    }
}

#[test]
fn a_software_vault_key_answers_the_blinded_point_as_hardware_does() {
    let random = &mut Counter(9990);
    let (_, device, _, _) = account(random);
    let vault_key = es256::PrivateKey::generate(random).unwrap();
    let sealed = device.seal_vault(&vault_key.public().unwrap(), random).unwrap();
    let (blind, point) = vault::request(&sealed, random).unwrap();
    let shared = vault_key.agree(&point).unwrap();
    assert_eq!(PlatformDevice::open_vault(&blind, &sealed, shared.expose()).unwrap().id(), device.id());
    assert_eq!(vault_key.agree(&[4; 65]).err(), Some(Code::InvalidKey), "a point off the curve");
    assert_eq!(vault_key.agree(&point[..64]).err(), Some(Code::InvalidKey));
}

/// A request proof's members for a GET of the bundle, against the chain's head (rule 96).
fn request_members(chain: &Chain, random: &mut dyn Random) -> Map {
    let request = verify::request_digest("local", "GET", "/v1/bundle?from=2", b"").unwrap();
    Map::new()
        .with("account", Value::bytes(chain.account()))
        .unwrap()
        .with("bundle", Value::bytes(&chain.head().unwrap()))
        .unwrap()
        .with("request", Value::bytes(&request))
        .unwrap()
        .with("at", Value::Int(i64::try_from(T0).unwrap()))
        .unwrap()
        .with("nonce", nonce(random))
        .unwrap()
}

fn tunnel_members(chain: &Chain) -> Map {
    Map::new()
        .with("account", Value::bytes(chain.account()))
        .unwrap()
        .with("bundle", Value::bytes(&chain.head().unwrap()))
        .unwrap()
        .with("challenge", Value::bytes(&[3; 32]))
        .unwrap()
        .with("ticket", Value::bytes(&[4; 32]))
        .unwrap()
        .with("at", Value::Int(i64::try_from(T0).unwrap()))
        .unwrap()
}

#[test]
fn the_background_key_alone_signs_what_the_whole_device_signs_with_it_byte_for_byte() {
    let random = &mut Counter(9995);
    let (hardware, device, _, chain) = account(random);
    let alone = BackgroundKey::new(device.key(Role::Background).unwrap()).unwrap();
    assert_eq!(alone.kid(), &device.kid(Role::Background).unwrap());
    for (kind, members) in [(ObjectType::RequestProof, request_members(&chain, random)), (ObjectType::TunnelProof, tunnel_members(&chain))] {
        let whole = device.prepare(kind, &members, Role::Background).unwrap();
        let prepared = alone.prepare(kind, &members).unwrap();
        assert_eq!(prepared, whole);
        let (r, s) = halves(&hardware.sign(Role::Background, &prepared.message));
        let signed = alone.finish(kind, &prepared.body, &der(&r, &s)).unwrap();
        assert_eq!(signed, device.finish(kind, Role::Background, &whole.body, &der(&r, &s)).unwrap());
    }
    // The request proof verifies as the device's background key's, with nothing of the account in what signed it.
    let members = request_members(&chain, random);
    let prepared = alone.prepare(ObjectType::RequestProof, &members).unwrap();
    let signature = hardware.sign(Role::Background, &prepared.message);
    let (r, _) = halves(&signature);
    let proof = alone.finish(ObjectType::RequestProof, &prepared.body, &der(&r, &high_s(&signature))).unwrap();
    let request = verify::request_digest("local", "GET", "/v1/bundle?from=2", b"").unwrap();
    let verified = verify::verify_request_proof(&chain, &proof, &request, verify::KeyNeed::Any, Some(T0)).unwrap();
    assert_eq!((verified.signed.device, verified.signed.role), (*device.id(), Role::Background));
}

#[test]
fn the_background_key_alone_signs_nothing_the_persons_will_or_the_accounts_keys_stand_behind() {
    let random = &mut Counter(9996);
    let (hardware, device, _, chain) = account(random);
    let alone = BackgroundKey::new(device.key(Role::Background).unwrap()).unwrap();
    let activation = Activation::generate(random).unwrap();
    let session = session_members(&chain, &activation, random);
    // A session intent, which the background key signs in the whole device, is no object of this key alone, nor an approval or a connection proof.
    for kind in [ObjectType::Intent, ObjectType::Approval, ObjectType::Connection, ObjectType::Cancel, ObjectType::VoiceConsent, ObjectType::Bundle] {
        assert_eq!(alone.prepare(kind, &session), Err(Code::WrongType), "{kind:?}");
    }
    let intent = device.prepare(ObjectType::Intent, &session, Role::Background).unwrap();
    let (r, s) = halves(&hardware.sign(Role::Background, &intent.message));
    assert_eq!(alone.finish(ObjectType::Intent, &intent.body, &der(&r, &s)), Err(Code::WrongType));
    // A body of another type than the one named is rule 48's wrong type too.
    let proof = alone.prepare(ObjectType::TunnelProof, &tunnel_members(&chain)).unwrap();
    let (r, s) = halves(&hardware.sign(Role::Background, &proof.message));
    assert_eq!(alone.finish(ObjectType::HomeTicket, &proof.body, &der(&r, &s)), Err(Code::WrongType));
    assert!(alone.finish(ObjectType::TunnelProof, &proof.body, &der(&r, &s)).is_ok());
}

#[test]
fn the_background_key_alone_refuses_a_bad_key_a_body_naming_another_and_a_signature_that_isnt_its_own() {
    let random = &mut Counter(9997);
    let (hardware, device, _, chain) = account(random);
    for bad in [vec![4; 65], device.key(Role::Background).unwrap()[..64].to_vec(), vec![]] {
        assert_eq!(BackgroundKey::new(&bad), Err(Code::InvalidKey));
    }
    let alone = BackgroundKey::new(device.key(Role::Background).unwrap()).unwrap();
    let members = tunnel_members(&chain);
    assert_eq!(alone.prepare(ObjectType::TunnelProof, &members.without(&["challenge"])), Err(Code::InvalidObject));
    let prepared = alone.prepare(ObjectType::TunnelProof, &members).unwrap();
    let by_passcode = halves(&hardware.sign(Role::Passcode, &prepared.message));
    assert_eq!(alone.finish(ObjectType::TunnelProof, &prepared.body, &der(&by_passcode.0, &by_passcode.1)), Err(Code::BadSignature));
    let fine = halves(&hardware.sign(Role::Background, &prepared.message));
    assert_eq!(alone.finish(ObjectType::TunnelProof, &prepared.body, &[fine.0, fine.1].concat()), Err(Code::BadSignature), "r and s, not DER");
    // The passcode key's body names the passcode key: the background key alone doesn't finish it, whatever the signature.
    let other = device.prepare(ObjectType::TunnelProof, &members, Role::Background).unwrap();
    let passcode = BackgroundKey::new(device.key(Role::Passcode).unwrap()).unwrap();
    assert_eq!(passcode.finish(ObjectType::TunnelProof, &other.body, &der(&fine.0, &fine.1)), Err(Code::UnknownKey));
}

const SERVER: [u8; 32] = [0x5e; 32];

/// What a device's vault holds, opened: its kept record's plaintext.
fn kept_plaintext(device: &PlatformDevice, random: &mut dyn Random) -> (Vec<u8>, Vec<u8>, VaultKey) {
    let vault_key = VaultKey::new(random);
    let sealed = device.seal_vault(&vault_key.public(), random).unwrap();
    let (blind, point) = vault::request(&sealed, random).unwrap();
    let plaintext = vault::open(&blind, &sealed, &vault_key.agree(&point)).unwrap().to_vec();
    (plaintext, sealed, vault_key)
}

fn record_members(plaintext: &[u8]) -> Map {
    crate::cbor::decode(plaintext, 1024).unwrap().as_map().unwrap().clone()
}

fn encoded(map: &Map) -> Vec<u8> {
    crate::cbor::encode(&Value::Map(map.clone())).unwrap()
}

#[test]
fn a_device_of_an_instance_with_no_server_keeps_its_record_in_the_form_of_before() {
    let random = &mut Counter(9800);
    let (_, device, _, _) = account(random);
    let (plaintext, _, _) = kept_plaintext(&device, random);
    let map = record_members(&plaintext);
    let names: Vec<&str> = map.keys().collect();
    assert_eq!(names, ["v", "id", "ark", "keys", "type"], "exactly the five members of before, in canonical order");
    let back = PlatformDevice::read_kept(&plaintext, None).unwrap();
    assert!(back.root().binding().is_none());
    assert_eq!(PlatformDevice::read_kept(&plaintext, Some(&SERVER)).err(), Some(Code::WrongServer), "a pinned instance opens no cloud record");
}

#[test]
fn a_pinned_devices_record_names_its_server_account_and_mark_and_opens_only_on_that_server() {
    let random = &mut Counter(9900);
    let hardware = Hardware::new(&[Role::Background, Role::Biometric, Role::Passcode], random);
    let mut device = PlatformDevice::generate(hardware.public(), random).unwrap();
    device.root_mut().bind(Some(&SERVER)).unwrap();
    let (plaintext, sealed, vault_key) = kept_plaintext(&device, random);
    let names: Vec<String> = record_members(&plaintext).keys().map(String::from).collect();
    assert!(names.contains(&String::from("server")) && !names.contains(&String::from("account")), "no account before a chain: {names:?}");
    let genesis = device.genesis(T0, &plans(), random).unwrap();
    let chain = Chain::verify_for(&[&genesis], Verifier::Production, Some(&SERVER), None).unwrap();
    device.root_mut().bind_account(chain.account()).unwrap();
    device.root_mut().mark();
    let (plaintext, _, _) = kept_plaintext(&device, random);
    let back = PlatformDevice::read_kept(&plaintext, Some(&SERVER)).unwrap();
    let binding = back.root().binding().copied().unwrap();
    assert_eq!((binding.server, binding.account, binding.proven), (SERVER, Some(*chain.account()), true));
    assert_eq!(back.id(), device.id());
    assert_eq!(PlatformDevice::read_kept(&plaintext, None).err(), Some(Code::WrongServer), "an unpinned instance opens no pinned record");
    assert_eq!(PlatformDevice::read_kept(&plaintext, Some(&[0x0e; 32])).err(), Some(Code::WrongServer));
    // Through the vault, as the app opens it.
    let (blind, point) = vault::request(&sealed, random).unwrap();
    assert!(PlatformDevice::open_vault_for(&blind, &sealed, &vault_key.agree(&point), Some(&SERVER)).is_ok());
    let (blind, point) = vault::request(&sealed, random).unwrap();
    assert_eq!(PlatformDevice::open_vault(&blind, &sealed, &vault_key.agree(&point)).err(), Some(Code::WrongServer));
    // Each member out of form, before the server is looked at.
    let map = record_members(&plaintext);
    let refused = |map: &Map| PlatformDevice::read_kept(&encoded(map), Some(&SERVER)).err();
    let set = |name: &str, value: Value| map.without(&[name]).with(name, value).unwrap();
    assert_eq!(refused(&set("server", Value::bytes(&[1; 31]))), Some(Code::InvalidObject));
    assert_eq!(refused(&set("proven", Value::Bool(false))), Some(Code::InvalidObject));
    assert_eq!(refused(&set("account", Value::text("account"))), Some(Code::InvalidObject));
    assert_eq!(refused(&map.without(&["server"])), Some(Code::InvalidObject), "account and mark without a server");
    assert_eq!(refused(&map.without(&["server", "proven"])), Some(Code::InvalidObject), "an account without a server");
    assert_eq!(refused(&map.clone().with("extra", Value::Int(1)).unwrap()), Some(Code::InvalidObject));
    assert_eq!(
        PlatformDevice::read_kept(&encoded(&map.without(&["account", "proven"])), Some(&SERVER)).unwrap().root().binding().map(|b| b.account),
        Some(None)
    );
}

#[test]
fn a_dev_devices_file_is_bound_the_same_way() {
    let random = &mut Counter(9950);
    let mut device = DevDevice::generate(random).unwrap();
    let plain = device.export().unwrap();
    assert!(DevDevice::import(&plain).is_ok());
    assert_eq!(DevDevice::import_for(&plain, Some(&SERVER)).err(), Some(Code::WrongServer));
    device.root_mut().bind(Some(&SERVER)).unwrap();
    let file = device.export().unwrap();
    assert_eq!(DevDevice::import_for(&file, Some(&SERVER)).unwrap().root().server(), Some(&SERVER));
    assert_eq!(DevDevice::import(&file).err(), Some(Code::WrongServer));
}
