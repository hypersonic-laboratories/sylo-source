//! A phone's notice keys (`crate::notice_keys`): sealed to the extension's key, opened only with that key's answer, holding the current
//! `conversation` and `core` epochs and the previous ones for 75 minutes after a turn, and opening a notice exactly as rule 109 says.

use alloc::string::String;
use alloc::vec::Vec;

use p256::elliptic_curve::PrimeField as _;
use p256::elliptic_curve::point::AffineCoordinates as _;
use p256::elliptic_curve::sec1::{FromSec1Point as _, ToSec1Point as _};
use p256::{AffinePoint, ProjectivePoint, Scalar};

use crate::cbor::{self, Map, Value};
use crate::chain::{Chain, Verifier};
use crate::error::Code;
use crate::keyring;
use crate::notice_keys::{self, NoticeKeys, WINDOW_MS};
use crate::object::Role;
use crate::platform::{PlatformDevice, PlatformKey};
use crate::random::Random;
use crate::root::EpochPlan;
use crate::test_support::{Counter, T0};
use crate::vault;

const HOUR: u64 = 3_600_000;
const MINUTE: u64 = 60_000;
const NID: &str = "AAECAwQFBgcICQoLDA0ODw";

/// A P-256 key standing in for the one the extension's group holds in the Secure Enclave.
struct ExtensionKey(Scalar);

impl ExtensionKey {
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

fn keys(random: &mut dyn Random) -> Vec<PlatformKey> {
    [Role::Background, Role::Biometric, Role::Passcode]
        .into_iter()
        .map(|role| {
            let key = ExtensionKey::new(random);
            PlatformKey { role, public: key.public().try_into().unwrap() }
        })
        .collect()
}

/// A phone's device whose account lists `conversation` epoch 1 from T0 and epoch 2 an hour later, `core` epoch 1 and `files` epoch 1.
fn account(random: &mut dyn Random) -> (PlatformDevice, Chain) {
    let device = PlatformDevice::generate(keys(random), random).unwrap();
    let plan = |scope: &str, epoch, from| EpochPlan { scope: String::from(scope), epoch, from };
    let plans = [plan("conversation", 1, T0), plan("conversation", 2, T0 + HOUR), plan("core", 1, T0), plan("files", 1, T0)];
    let genesis = device.genesis(T0, &plans, random).unwrap();
    (device, Chain::verify(&[&genesis], Verifier::Production, None).unwrap())
}

fn context(scope: &str, id: &str) -> Map {
    Map::new()
        .with("use", Value::text("record"))
        .unwrap()
        .with("scope", Value::text(scope))
        .unwrap()
        .with("kind", Value::text("notice"))
        .unwrap()
        .with("id", Value::text(id))
        .unwrap()
        .with("version", Value::Int(1))
        .unwrap()
}

/// A notice as your Sylo seals one (backend API spec, rule 108): authenticated, to `scope`'s current epoch at `at`.
fn notice(device: &PlatformDevice, chain: &Chain, scope: &str, at: u64, random: &mut dyn Random) -> Vec<u8> {
    device.seal(chain, scope, &context(scope, NID), br#"{"v":1,"kind":"task","agent":"Pip","at":1,"text":"Done"}"#, at, random).unwrap()
}

/// The item sealed at `now`, opened as the extension opens it.
fn opened(device: &PlatformDevice, chain: &Chain, now: u64, random: &mut dyn Random) -> NoticeKeys {
    let key = ExtensionKey::new(random);
    let sealed = device.seal_notice_keys(chain, &key.public(), now, random).unwrap();
    let (blind, point) = notice_keys::request(&sealed, random).unwrap();
    notice_keys::open(&blind, &sealed, &key.agree(&point)).unwrap()
}

#[test]
fn the_extension_opens_a_notice_sealed_under_the_conversation_or_under_core() {
    let random = &mut Counter(31_000);
    let (device, chain) = account(random);
    let now = T0 + 10 * MINUTE;
    let keys = opened(&device, &chain, now, random);
    assert_eq!(keys.account(), chain.account());
    for scope in ["conversation", "core"] {
        let envelope = notice(&device, &chain, scope, now, random);
        assert_eq!(&*keys.open_notice(NID, &envelope, now).unwrap(), br#"{"v":1,"kind":"task","agent":"Pip","at":1,"text":"Done"}"#, "{scope}");
    }
}

#[test]
fn it_holds_the_conversation_and_core_alone_and_never_another_scope() {
    let random = &mut Counter(31_100);
    let (device, chain) = account(random);
    let now = T0 + 10 * MINUTE;
    let keys = opened(&device, &chain, now, random);
    assert_eq!(notice_keys::scopes_of(&keys), [(String::from("conversation"), None), (String::from("core"), None)]);
    // A record of another scope, even with a notice's context of that scope, has no key here: no scope comes from the envelope.
    let files = device.seal(&chain, "files", &context("files", NID), b"{}", now, random).unwrap();
    assert_eq!(keys.open_notice(NID, &files, now).err(), Some(Code::WrongRecipient));
}

#[test]
fn a_tampered_notice_another_id_another_scopes_context_or_an_unauthenticated_one_opens_nothing() {
    let random = &mut Counter(31_200);
    let (device, chain) = account(random);
    let now = T0 + 10 * MINUTE;
    let keys = opened(&device, &chain, now, random);
    let envelope = notice(&device, &chain, "conversation", now, random);
    let mut tampered = envelope.clone();
    let last = tampered.len() - 1;
    tampered[last] ^= 1;
    assert_eq!(keys.open_notice(NID, &tampered, now).err(), Some(Code::OpenFailed));
    assert_eq!(keys.open_notice("BBECAwQFBgcICQoLDA0ODw", &envelope, now).err(), Some(Code::WrongContext));
    assert_eq!(keys.open_notice("not an id", &envelope, now).err(), Some(Code::Malformed));
    // Sealed to the conversation's key with a context that names `core`: the context is the scope's own, so it doesn't open.
    let crossed = device.seal(&chain, "conversation", &context("core", NID), b"{}", now, random).unwrap();
    assert_eq!(keys.open_notice(NID, &crossed, now).err(), Some(Code::WrongContext));
    // Anyone with the bundle can write an unauthenticated envelope; a notice must be authenticated.
    let anyone = keyring::seal_to_current(&chain, "conversation", &context("conversation", NID), b"{}", now, random).unwrap();
    assert_eq!(keys.open_notice(NID, &anyone, now).err(), Some(Code::NotAuthenticated));
}

#[test]
fn the_previous_epoch_opens_for_75_minutes_after_a_turn_and_never_after() {
    let random = &mut Counter(31_300);
    let (device, chain) = account(random);
    let before = notice(&device, &chain, "conversation", T0 + HOUR - MINUTE, random);
    let after = notice(&device, &chain, "conversation", T0 + HOUR + MINUTE, random);
    let turn = T0 + HOUR;
    let keys = opened(&device, &chain, turn + 10 * MINUTE, random);
    assert_eq!(
        notice_keys::scopes_of(&keys),
        [(String::from("conversation"), None), (String::from("conversation"), Some(turn + WINDOW_MS)), (String::from("core"), None)]
    );
    assert!(keys.open_notice(NID, &before, turn + 10 * MINUTE).is_ok());
    assert!(keys.open_notice(NID, &after, turn + 10 * MINUTE).is_ok());
    // The same item past the window: the previous epoch's key is there but ended, so the notice doesn't open.
    assert_eq!(keys.open_notice(NID, &before, turn + WINDOW_MS).err(), Some(Code::WrongRecipient));
    assert!(keys.open_notice(NID, &after, turn + WINDOW_MS).is_ok());
    // An item written past the window holds the current epoch alone.
    let later = opened(&device, &chain, turn + WINDOW_MS, random);
    assert_eq!(notice_keys::scopes_of(&later), [(String::from("conversation"), None), (String::from("core"), None)]);
    assert_eq!(later.open_notice(NID, &before, turn + WINDOW_MS).err(), Some(Code::WrongRecipient));
}

#[test]
fn the_item_opens_only_with_the_extension_keys_answer_and_never_as_a_devices_vault() {
    let random = &mut Counter(31_400);
    let (device, chain) = account(random);
    let key = ExtensionKey::new(random);
    let sealed = device.seal_notice_keys(&chain, &key.public(), T0, random).unwrap();
    let (blind, point) = notice_keys::request(&sealed, random).unwrap();
    assert_eq!(notice_keys::open(&blind, &sealed, &ExtensionKey::new(random).agree(&point)).err(), Some(Code::OpenFailed));
    // One bit of the ciphertext changed: the seal's tag no longer matches.
    let value = cbor::decode(&sealed, 4096).unwrap();
    let mut ct = value.as_map().unwrap().get("ct").and_then(Value::as_bytes).unwrap().to_vec();
    ct[0] ^= 1;
    let changed = cbor::encode(&Value::Map(value.as_map().unwrap().without(&["ct"]).with("ct", Value::Bytes(ct)).unwrap())).unwrap();
    assert_eq!(notice_keys::open(&blind, &changed, &key.agree(&point)).err(), Some(Code::OpenFailed));
    // A device's vault and the notice keys are two kinds: neither reads as the other, even sealed to the same key.
    let kept = device.seal_vault(&key.public(), random).unwrap();
    assert_eq!(notice_keys::request(&kept, random).err(), Some(Code::InvalidObject));
    assert_eq!(vault::request(&sealed, random).err(), Some(Code::InvalidObject));
    assert_eq!(device.seal_notice_keys(&chain, &[4; 65], T0, random).err(), Some(Code::InvalidKey));
}

#[test]
fn a_device_the_last_head_doesnt_list_seals_no_notice_keys() {
    let random = &mut Counter(31_500);
    let (_, chain) = account(random);
    let (stranger, _) = account(random);
    let key = ExtensionKey::new(random);
    assert_eq!(stranger.seal_notice_keys(&chain, &key.public(), T0, random).err(), Some(Code::WrongDevice));
}
