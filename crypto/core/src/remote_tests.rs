//! A Remote grant beyond its vectors (crypto objects spec, rules 308 and 309): signed outside the core by a platform's keys and finished by it,
//! `on` needing a presence key and `off` taking the background key, and each check of the verifier refusing with its own code.

use alloc::vec;
use alloc::vec::Vec;

use p256::ecdsa::SigningKey;
use p256::ecdsa::signature::hazmat::PrehashSigner as _;

use crate::cbor::{Map, Value};
use crate::chain::{Chain, Verifier};
use crate::dev::DevDevice;
use crate::error::Code;
use crate::hash::{object_id, sha256};
use crate::object::{ObjectType, Role};
use crate::platform::{PlatformDevice, PlatformKey, Prepared};
use crate::random::Random;
use crate::remote::{self, Switch, grant_members};
use crate::test_support::{Counter, T0, account_with_a_web_entry, plans, sign_any_head};
use crate::verify::SKEW;

struct Mac {
    device: PlatformDevice,
    keys: Vec<(Role, SigningKey)>,
    chain: Chain,
}

fn mac() -> Mac {
    let random = &mut Counter(7300);
    let keys: Vec<(Role, SigningKey)> = [Role::Background, Role::Passcode]
        .into_iter()
        .map(|role| {
            let mut bytes = [0u8; 32];
            random.fill(&mut bytes).unwrap();
            (role, SigningKey::from_slice(&bytes).unwrap())
        })
        .collect();
    let public = keys.iter().map(|(role, key)| PlatformKey { role: *role, public: key.verifying_key().to_sec1_point(false).as_bytes().try_into().unwrap() });
    let device = PlatformDevice::generate(public.collect(), random).unwrap();
    let genesis = device.genesis(T0, &plans(), random).unwrap();
    let chain = Chain::verify(&[&genesis], Verifier::Production, None).unwrap();
    Mac { device, keys, chain }
}

/// One DER INTEGER of a big-endian number, minimal and positive, as hardware writes a signature's halves.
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

/// The signed object with a bit of its signature changed and its body as it was.
fn with_signature_changed(signed: &[u8]) -> Vec<u8> {
    let outer = crate::cbor::decode(signed, signed.len()).unwrap();
    let map = outer.as_map().unwrap();
    let body = map.get("body").unwrap().as_bytes().unwrap().to_vec();
    let mut sig = map.get("sig").unwrap().as_bytes().unwrap().to_vec();
    sig[40] ^= 1;
    crate::cbor::encode(&Value::Map(Map::new().with("body", Value::bytes(&body)).unwrap().with("sig", Value::bytes(&sig)).unwrap())).unwrap()
}

impl Mac {
    fn members(&self, turn: Switch, seq: u64, nbf: u64) -> Map {
        grant_members(self.chain.account(), &self.chain.head().unwrap(), turn, seq, nbf).unwrap()
    }

    fn prepared(&self, role: Role, turn: Switch, seq: u64, nbf: u64) -> Result<Prepared, Code> {
        self.device.prepare(ObjectType::RemoteGrant, &self.members(turn, seq, nbf), role)
    }

    /// The grant as the platform's `role` key signs it, through `prepare` and `finish`.
    fn sign(&self, role: Role, turn: Switch, seq: u64, nbf: u64) -> Vec<u8> {
        let prepared = self.prepared(role, turn, seq, nbf).unwrap();
        let key = &self.keys.iter().find(|(held, _)| *held == role).unwrap().1;
        let signature: p256::ecdsa::Signature = key.sign_prehash(&sha256(&prepared.message)).unwrap();
        let bytes = signature.to_bytes();
        let body = [der_integer(&bytes[..32]), der_integer(&bytes[32..])].concat();
        let der = [vec![0x30, u8::try_from(body.len()).unwrap()], body].concat();
        self.device.finish(ObjectType::RemoteGrant, role, &prepared.body, &der).unwrap()
    }

    fn verify(&self, grant: &[u8], last: u64, now: u64) -> Result<remote::VerifiedGrant, Code> {
        remote::verify_grant(&self.chain, grant, self.chain.account(), last, now)
    }
}

#[test]
fn a_presence_key_turns_remote_on_and_the_background_key_never_does() {
    let mac = mac();
    assert_eq!(mac.prepared(Role::Background, Switch::On, 1, T0).err(), Some(Code::WrongKeyRole));
    let grant = mac.sign(Role::Passcode, Switch::On, 1, T0);
    let verified = mac.verify(&grant, 0, T0 + 1).unwrap();
    assert_eq!((verified.signed.device, verified.signed.role, verified.on, verified.seq, verified.nbf), (*mac.device.id(), Role::Passcode, true, 1, T0));
    assert_eq!(verified.id, object_id(&mac.prepared(Role::Passcode, Switch::On, 1, T0).unwrap().body).unwrap());
}

#[test]
fn the_background_key_turns_remote_off_without_the_person() {
    let mac = mac();
    let grant = mac.sign(Role::Background, Switch::Off, 2, T0);
    let verified = mac.verify(&grant, 1, T0).unwrap();
    assert_eq!((verified.signed.role, verified.on, verified.seq), (Role::Background, false, 2));
    // The same off grant by a presence key verifies too.
    assert!(mac.verify(&mac.sign(Role::Passcode, Switch::Off, 2, T0), 1, T0).is_ok());
}

#[test]
fn a_grant_signed_in_the_core_by_a_background_key_for_on_is_refused_at_the_verifier_too() {
    // `prepare` refuses to make one, so build the signature by hand under the background key and see the verifier refuse it on its role alone.
    let mac = mac();
    let mut map = mac.members(Switch::On, 1, T0);
    map.insert("v", Value::Int(1)).unwrap();
    map.insert("type", Value::text("remote-grant")).unwrap();
    map.insert("by", Value::bytes(&mac.device.kid(Role::Background).unwrap())).unwrap();
    let body = crate::cbor::encode(&Value::Map(map)).unwrap();
    let message = crate::hash::signed_input(&body).unwrap();
    let signature: p256::ecdsa::Signature = mac.keys[0].1.sign_prehash(&sha256(&message)).unwrap();
    let signed =
        crate::cbor::encode(&Value::Map(Map::new().with("body", Value::bytes(&body)).unwrap().with("sig", Value::bytes(&signature.to_bytes())).unwrap()))
            .unwrap();
    assert_eq!(mac.verify(&signed, 0, T0).err(), Some(Code::WrongKeyRole));
}

#[test]
fn the_verifier_refuses_with_each_codes_own_check() {
    let mac = mac();
    let grant = mac.sign(Role::Passcode, Switch::On, 5, T0);
    assert!(mac.verify(&grant, 4, T0).is_ok());
    assert_eq!(mac.verify(&grant, 5, T0).err(), Some(Code::StaleItem));
    assert_eq!(mac.verify(&grant, 9, T0).err(), Some(Code::StaleItem));
    assert!(mac.verify(&grant, 0, T0 - SKEW).is_ok());
    assert_eq!(mac.verify(&grant, 0, T0 - SKEW - 1).err(), Some(Code::NotYetValid));
    let other = [9u8; 32];
    assert_eq!(remote::verify_grant(&mac.chain, &grant, &other, 0, T0).err(), Some(Code::WrongAccount));
    // One bit of the signature changed after signing.
    let forged = with_signature_changed(&grant);
    assert_eq!(mac.verify(&forged, 0, T0).err(), Some(Code::BadSignature));
}

#[test]
fn decoding_reads_a_grant_and_checks_no_signature() {
    let mac = mac();
    let signed = mac.sign(Role::Passcode, Switch::On, 3, T0);
    let decoded = remote::decode_grant(&signed).unwrap();
    assert_eq!((decoded.account, decoded.on, decoded.seq, decoded.nbf), (*mac.chain.account(), true, 3, T0));
    assert_eq!(decoded.signer, mac.device.kid(Role::Passcode).unwrap());
    // A grant under a signature that doesn't verify still decodes, which is why nothing acts on a decoded grant.
    let forged = with_signature_changed(&signed);
    assert_eq!(remote::decode_grant(&forged).unwrap(), decoded);
    assert_eq!(remote::decode_grant(&signed[..signed.len() - 1]).err(), Some(Code::Malformed));
    assert_eq!(grant_members(&[0; 32], &[0; 32], Switch::On, 0, T0).err(), Some(Code::InvalidObject));
}

/// The members of a head listing `devices` (dev devices, sorted by id) and `plans`' epochs of `device`, after `prev` when given.
fn head_members(device: &DevDevice, devices: &[&DevDevice], prev: Option<&Chain>, at: u64) -> Map {
    let mut entries: Vec<Value> = devices.iter().map(|each| each.device_entry().unwrap()).collect();
    entries.sort_by_key(|entry| entry.as_map().and_then(|map| map.get("id")).and_then(Value::as_bytes).map(<[u8]>::to_vec));
    let scopes: Vec<Value> = plans().iter().map(|plan| device.epoch_entry(plan).unwrap()).collect();
    let members = Map::new()
        .with("at", Value::Int(i64::try_from(at).unwrap()))
        .unwrap()
        .with("devices", Value::Array(entries))
        .unwrap()
        .with("scopes", Value::Array(scopes))
        .unwrap();
    match prev {
        None => members.with("seq", Value::Int(0)).unwrap().with("identity", Value::bytes(&device.identity().unwrap().public().unwrap())).unwrap(),
        Some(chain) => members
            .with("seq", Value::Int(i64::from(chain.seq().unwrap().checked_add(1).unwrap())))
            .unwrap()
            .with("account", Value::bytes(chain.account()))
            .unwrap()
            .with("prev", Value::bytes(&chain.head().unwrap()))
            .unwrap(),
    }
}

fn dev_grant(signer: &DevDevice, role: Role, account: &[u8; 32], bundle: &[u8; 32], switch: Switch, seq: u64, random: &mut dyn Random) -> Vec<u8> {
    signer.sign(ObjectType::RemoteGrant, &grant_members(account, bundle, switch, seq, T0).unwrap(), role, random).unwrap()
}

#[test]
fn a_grant_outlives_its_signers_removal_but_not_a_head_that_had_dropped_it() {
    let random = &mut Counter(7400);
    let (phone, laptop) = (DevDevice::generate(random).unwrap(), DevDevice::generate(random).unwrap());
    let genesis = sign_any_head(&phone, &head_members(&phone, &[&phone, &laptop], None, T0), random);
    let first = Chain::verify(&[&genesis], Verifier::Development, None).unwrap();
    let removed = sign_any_head(&phone, &head_members(&phone, &[&phone], Some(&first), T0 + 1), random);
    let chain = Chain::verify(&[&genesis, &removed], Verifier::Development, None).unwrap();
    let (account, at_genesis, at_removal) = (*chain.account(), first.head().unwrap(), chain.head().unwrap());
    // The laptop's yes, made while the genesis listed it, stands after the next head removed the laptop.
    let standing = dev_grant(&laptop, Role::Passcode, &account, &at_genesis, Switch::On, 1, random);
    assert!(remote::verify_grant(&chain, &standing, &account, 0, T0).unwrap().on);
    // One that claims the head which had already dropped it is refused.
    let late = dev_grant(&laptop, Role::Passcode, &account, &at_removal, Switch::On, 1, random);
    assert_eq!(remote::verify_grant(&chain, &late, &account, 0, T0).err(), Some(Code::UnknownKey));
    // A device no head ever listed signs none.
    let stranger = DevDevice::generate(random).unwrap();
    let foreign = dev_grant(&stranger, Role::Passcode, &account, &at_genesis, Switch::On, 1, random);
    assert_eq!(remote::verify_grant(&chain, &foreign, &account, 0, T0).err(), Some(Code::UnknownKey));
    // A head the chain doesn't hold.
    let unheld = dev_grant(&phone, Role::Passcode, &account, &[7; 32], Switch::On, 1, random);
    assert_eq!(remote::verify_grant(&chain, &unheld, &account, 0, T0).err(), Some(Code::UnknownBundleHead));
    // The grant names another account than the chain's, even when the host is linked to that one.
    let other = [8; 32];
    let elsewhere = dev_grant(&phone, Role::Passcode, &other, &at_genesis, Switch::On, 1, random);
    assert_eq!(remote::verify_grant(&chain, &elsewhere, &other, 0, T0).err(), Some(Code::WrongAccount));
}

#[test]
fn no_key_of_a_web_entry_signs_a_grant_either_way() {
    let random = &mut Counter(7500);
    let (device, browser, _, chain) = account_with_a_web_entry(random, T0 + 86_400_000);
    let (account, head) = (*chain.account(), chain.head().unwrap());
    assert!(remote::verify_grant(&chain, &dev_grant(&device, Role::Passcode, &account, &head, Switch::On, 1, random), &account, 0, T0).is_ok());
    for switch in [Switch::On, Switch::Off] {
        let grant = dev_grant(&browser, Role::Background, &account, &head, switch, 1, random);
        assert_eq!(remote::verify_grant(&chain, &grant, &account, 0, T0).err(), Some(Code::WrongKeyRole));
    }
}
