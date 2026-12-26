//! What the core's unit tests share: a deterministic generator, a time, and an account's scopes.

use alloc::string::String;
use alloc::vec::Vec;

use p256::elliptic_curve::PrimeField as _;
use p256::elliptic_curve::point::AffineCoordinates as _;
use p256::elliptic_curve::sec1::{FromSec1Point as _, ToSec1Point as _};
use p256::{AffinePoint, ProjectivePoint, Scalar};

use crate::cbor::{Map, Value};
use crate::chain::{Chain, Verifier};
use crate::dev::{DevDevice, EpochPlan};
use crate::error::Result;
use crate::es256::PrivateKey;
use crate::hash::sha256;
use crate::kem::{KEM_X25519, Recipient};
use crate::make::sign_object_of;
use crate::object::{Assertion, ObjectType};
use crate::passkey::Environment;
use crate::random::Random;
use crate::sign::SigningKey;

/// A deterministic stand-in for the operating system's generator: SHA-256 of a counter.
pub(crate) struct Counter(pub(crate) u64);

impl Random for Counter {
    fn fill(&mut self, out: &mut [u8]) -> Result<()> {
        for chunk in out.chunks_mut(32) {
            self.0 = self.0.wrapping_add(1);
            let block = sha256(&self.0.to_le_bytes());
            chunk.copy_from_slice(&block[..chunk.len()]);
        }
        Ok(())
    }
}

/// A time the tests start from, in milliseconds.
pub(crate) const T0: u64 = 1_790_000_000_000;

/// Epoch 1 of `conversation`, `core` and `files`, from [`T0`], in scope order.
pub(crate) fn plans() -> Vec<EpochPlan> {
    let mut plans: Vec<EpochPlan> =
        ["conversation", "core", "files"].iter().map(|scope| EpochPlan { scope: String::from(*scope), epoch: 1, from: T0 }).collect();
    plans.sort_by(|a, b| a.scope.as_bytes().cmp(b.scope.as_bytes()));
    plans
}

/// A head of any members, signed with the device's identity key: how a test builds a chain a dev device's own `sign_head` refuses to
/// sign, such as one listing a device without `dev`, or the device not at all.
pub(crate) fn sign_any_head(device: &DevDevice, members: &Map, random: &mut dyn Random) -> Vec<u8> {
    sign_object_of(ObjectType::Bundle, members, SigningKey::Ed25519(&device.identity().unwrap()), random).unwrap()
}

/// A web entry (rule 246) for a head: `browser`'s background key, and its passcode key listed as the entry's passkey, lasting until `until`.
pub(crate) fn web_entry(browser: &DevDevice, until: u64) -> Value {
    web_entry_to(browser, until, 9)
}

/// [`web_entry`] with a recipient made from `[recipient; 32]`: a head lists no two entries with the same recipient (rule 246).
pub(crate) fn web_entry_to(browser: &DevDevice, until: u64, recipient: u8) -> Value {
    let value = browser.device_entry().unwrap();
    let entry = value.as_map().unwrap();
    let keys = entry.get("keys").and_then(Value::as_array).unwrap().iter().map(|key| {
        let key = key.as_map().unwrap();
        if key.get("role").and_then(Value::as_text) == Some("passcode") {
            Value::Map(
                Map::new()
                    .with("role", Value::text("passkey"))
                    .unwrap()
                    .with("alg", Value::text("webauthn-es256"))
                    .unwrap()
                    .with("pk", key.get("pk").unwrap().clone())
                    .unwrap(),
            )
        } else {
            Value::Map(key.clone())
        }
    });
    let recipient = Map::new()
        .with("kem", Value::Int(i64::from(KEM_X25519)))
        .unwrap()
        .with("pk", Value::bytes(Recipient::derive(KEM_X25519.into(), &[recipient; 32]).unwrap().public()))
        .unwrap();
    Value::Map(
        Map::new()
            .with("id", entry.get("id").unwrap().clone())
            .unwrap()
            .with("keys", Value::Array(keys.collect()))
            .unwrap()
            .with("web", Value::Bool(true))
            .unwrap()
            .with("until", Value::Int(i64::try_from(until).unwrap()))
            .unwrap()
            .with("recipient", Value::Map(recipient))
            .unwrap(),
    )
}

/// A full device, a browser, and the genesis head of an account that lists the device and the browser as a web entry lasting until `until`.
pub(crate) fn account_with_a_web_entry(random: &mut dyn Random, until: u64) -> (DevDevice, DevDevice, Vec<u8>, Chain) {
    let (device, browser) = (DevDevice::generate(random).unwrap(), DevDevice::generate(random).unwrap());
    let scopes: Vec<Value> = plans().iter().map(|plan| device.epoch_entry(plan).unwrap()).collect();
    // A head lists its devices in increasing order of id (rule 57).
    let mut devices = Vec::from([device.device_entry().unwrap(), web_entry(&browser, until)]);
    devices.sort_by_key(|entry| entry.as_map().and_then(|map| map.get("id")).and_then(Value::as_bytes).map(<[u8]>::to_vec));
    let members = Map::new()
        .with("at", Value::Int(i64::try_from(T0).unwrap()))
        .unwrap()
        .with("devices", Value::Array(devices))
        .unwrap()
        .with("scopes", Value::Array(scopes))
        .unwrap()
        .with("seq", Value::Int(0))
        .unwrap()
        .with("identity", Value::bytes(&device.identity().unwrap().public().unwrap()))
        .unwrap();
    let head = device.sign_head(&members, random).unwrap();
    let chain = Chain::verify(&[&head], Verifier::Development, None).unwrap();
    (device, browser, head, chain)
}

/// [`plans`] and epoch 1 of `vault`, from [`T0`], in scope order: an account that keeps a vault.
pub(crate) fn vault_plans() -> Vec<EpochPlan> {
    let mut plans = plans();
    plans.push(EpochPlan { scope: String::from("vault"), epoch: 1, from: T0 });
    plans.sort_by(|a, b| a.scope.as_bytes().cmp(b.scope.as_bytes()));
    plans
}

/// What a key page and an authenticator make for `challenge` (rule 249): the signature of `passkey` over `authenticatorData || SHA-256(clientDataJSON)`,
/// and the assertion, user present and verified, naming `environment`'s key page.
pub(crate) fn passkey_assertion(passkey: &PrivateKey, challenge: &str, environment: &Environment<'_>) -> ([u8; 64], Assertion) {
    let mut ad = sha256(environment.rp_id.as_bytes()).to_vec();
    // User present (0x01) and user verified (0x04), then the counter.
    ad.push(0x05);
    ad.extend_from_slice(&[0, 0, 0, 0]);
    let cd = alloc::format!(r#"{{"type":"webauthn.get","challenge":"{challenge}","origin":"{}"}}"#, environment.key_origin).into_bytes();
    let mut message = ad.clone();
    message.extend_from_slice(&sha256(&cd));
    (passkey.sign_deterministic(&message).unwrap(), Assertion { ad, cd })
}

/// A full device and the genesis head of an account that keeps `plans`' scopes and lists the device and `webs` web entries (each of a browser of its own,
/// returned with the device) lasting until `until`, on a chain that names `environment`.
pub(crate) fn account_with_web_entries(
    random: &mut dyn Random,
    plans: &[EpochPlan],
    webs: usize,
    until: u64,
    environment: Environment<'static>,
) -> (DevDevice, Vec<DevDevice>, Vec<u8>, Chain) {
    let device = DevDevice::generate(random).unwrap();
    let scopes: Vec<Value> = plans.iter().map(|plan| device.epoch_entry(plan).unwrap()).collect();
    let mut devices = Vec::from([device.device_entry().unwrap()]);
    let mut browsers = Vec::new();
    for number in 0..webs {
        let browser = DevDevice::generate(random).unwrap();
        devices.push(web_entry_to(&browser, until, u8::try_from(number).unwrap().saturating_add(20)));
        browsers.push(browser);
    }
    // A head lists its devices in increasing order of id (rule 57).
    devices.sort_by_key(|entry| entry.as_map().and_then(|map| map.get("id")).and_then(Value::as_bytes).map(<[u8]>::to_vec));
    let mut members = Map::new()
        .with("at", Value::Int(i64::try_from(T0).unwrap()))
        .unwrap()
        .with("devices", Value::Array(devices))
        .unwrap()
        .with("scopes", Value::Array(scopes))
        .unwrap()
        .with("seq", Value::Int(0))
        .unwrap()
        .with("identity", Value::bytes(&device.identity().unwrap().public().unwrap()))
        .unwrap();
    // A head that lists an epoch of `vault` carries the vault's security version (rules 119 and 120).
    if plans.iter().any(|plan| plan.scope == crate::vault_items::SCOPE) {
        members.insert("ext", Value::Map(Map::new().with("vault", Value::Int(i64::from(crate::vault_items::SECURITY))).unwrap())).unwrap();
    }
    let head = device.sign_head(&members, random).unwrap();
    let mut chain = Chain::verify(&[&head], Verifier::Development, None).unwrap();
    chain.set_environment(Some(environment));
    (device, browsers, head, chain)
}

/// A P-256 key standing in for the one the extension's group holds in the Secure Enclave.
pub(crate) struct ExtensionKey(Scalar);

impl ExtensionKey {
    pub(crate) fn new(random: &mut dyn Random) -> Self {
        let mut bytes = [0u8; 32];
        random.fill(&mut bytes).unwrap();
        Self(Option::<Scalar>::from(Scalar::from_repr(bytes.into())).unwrap())
    }

    #[expect(clippy::arithmetic_side_effects, reason = "P-256's group law is modular")]
    pub(crate) fn public(&self) -> Vec<u8> {
        (ProjectivePoint::GENERATOR * self.0).to_affine().to_sec1_point(false).as_bytes().to_vec()
    }

    #[expect(clippy::arithmetic_side_effects, reason = "P-256's group law is modular")]
    pub(crate) fn agree(&self, point: &[u8]) -> Vec<u8> {
        let point = AffinePoint::from_sec1_bytes(point).unwrap();
        (ProjectivePoint::from(point) * self.0).to_affine().x().to_vec()
    }
}
