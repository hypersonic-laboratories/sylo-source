//! A host's proof and approvals beyond their vectors (crypto objects spec, rules 238 to 243): a proof signed outside the core by a platform's
//! background key and finished by it, presence keys refused before anything is signed, a proof taken once and kept one device's, and an
//! approval marked `!acting` refused by every check but the host's.

use alloc::vec;
use alloc::vec::Vec;

use p256::ecdsa::SigningKey;
use p256::ecdsa::signature::hazmat::PrehashSigner as _;

use crate::cbor::{MAX_INT, Map, Value};
use crate::chain::{Chain, Verifier};
use crate::dev::DevDevice;
use crate::error::Code;
use crate::hash::{object_id, sha256};
use crate::host::{self, ActingHost, HostHello, PROOF_LIFETIME};
use crate::keys::Activation;
use crate::make;
use crate::object::{ObjectType, Role};
use crate::platform::{PlatformDevice, PlatformKey};
use crate::random::Random;
use crate::test_support::{Counter, T0, plans};
use crate::verify::{self, Command};

const HOST: &str = "host-mac-1";
const RUN: &str = "run_mac_1";
const HOUR: u64 = 3_600_000;

fn int(value: u64) -> Value {
    Value::Int(i64::try_from(value).unwrap())
}

fn account(seed: u64) -> (DevDevice, Chain, Activation) {
    let random = &mut Counter(seed);
    let device = DevDevice::generate(random).unwrap();
    let genesis = device.genesis(T0, &plans(), random).unwrap();
    let chain = Chain::verify(&[&genesis], Verifier::Development, None).unwrap();
    (device, chain, Activation::generate(random).unwrap())
}

fn proof(device: &DevDevice, chain: &Chain, activation: &Activation, at: u64, role: Role) -> Vec<u8> {
    let members = host::proof_members(chain.account(), &chain.head().unwrap(), HOST, activation.id(), at).unwrap();
    device.sign(ObjectType::HostProof, &members, role, &mut Counter(1)).unwrap()
}

fn hello(activation: &Activation, now: u64) -> HostHello<'_> {
    HostHello { host: HOST, activation: activation.id(), now, last: None, device: None }
}

fn host_action(chain: &Chain, op: &str, members: &[(&str, Value)]) -> Result<Vec<u8>, Code> {
    let kind = if op.ends_with("_send") { "send" } else { "delete" };
    let mut map = Map::new()
        .with("kind", Value::text(kind))?
        .with("account", Value::bytes(chain.account()))?
        .with("run", Value::text(RUN))?
        .with("idem", Value::bytes(&[7; 16]))?
        .with("connection", Value::text(HOST))?
        .with("ext", Value::Map(Map::new().with(host::OP_EXTENSION, Value::text(op))?))?;
    for (name, value) in members {
        map.insert(name, value.clone())?;
    }
    make::encode_object(ObjectType::Action, &map)
}

fn message(chain: &Chain) -> Vec<u8> {
    host_action(chain, "messages_send", &[("to", Value::Array(vec![Value::text("+34600000000")])), ("text", Value::text("On my way"))]).unwrap()
}

fn approval(device: &DevDevice, chain: &Chain, action: &[u8], role: Role, acting: Option<&str>) -> Vec<u8> {
    let mut members = Map::new()
        .with("account", Value::bytes(chain.account()))
        .unwrap()
        .with("bundle", Value::bytes(&chain.head().unwrap()))
        .unwrap()
        .with("action", Value::bytes(&object_id(action).unwrap()))
        .unwrap()
        .with("count", Value::Int(1))
        .unwrap()
        .with("nbf", int(T0))
        .unwrap()
        .with("exp", int(T0 + HOUR))
        .unwrap()
        .with("nonce", Value::bytes(&[4; 16]))
        .unwrap();
    if let Some(host) = acting {
        members.insert("ext", Value::Map(Map::new().with(host::ACTING_EXTENSION, Value::text(host)).unwrap())).unwrap();
    }
    device.sign(ObjectType::Approval, &members, role, &mut Counter(2)).unwrap()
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

#[test]
fn a_platforms_background_key_proves_the_host_and_no_presence_key_is_asked() {
    let random = &mut Counter(4200);
    let keys: Vec<(Role, SigningKey)> = [Role::Background, Role::Passcode]
        .into_iter()
        .map(|role| {
            let mut bytes = [0u8; 32];
            random.fill(&mut bytes).unwrap();
            (role, SigningKey::from_slice(&bytes).unwrap())
        })
        .collect();
    let public = keys.iter().map(|(role, key)| PlatformKey { role: *role, public: key.verifying_key().to_sec1_point(false).as_bytes().try_into().unwrap() });
    let mac = PlatformDevice::generate(public.collect(), random).unwrap();
    let genesis = mac.genesis(T0, &plans(), random).unwrap();
    let chain = Chain::verify(&[&genesis], Verifier::Production, None).unwrap();
    let activation = Activation::generate(random).unwrap();
    let members = host::proof_members(chain.account(), &chain.head().unwrap(), HOST, activation.id(), T0).unwrap();

    assert_eq!(mac.prepare(ObjectType::HostProof, &members, Role::Passcode).err(), Some(Code::WrongKeyRole));
    let prepared = mac.prepare(ObjectType::HostProof, &members, Role::Background).unwrap();
    let signature: p256::ecdsa::Signature = keys[0].1.sign_prehash(&sha256(&prepared.message)).unwrap();
    let bytes = signature.to_bytes();
    let body = [der_integer(&bytes[..32]), der_integer(&bytes[32..])].concat();
    let der = [vec![0x30, u8::try_from(body.len()).unwrap()], body].concat();
    let finished = mac.finish(ObjectType::HostProof, Role::Background, &prepared.body, &der).unwrap();

    let verified = host::verify_host_proof(&chain, &finished, hello(&activation, T0 + 1)).unwrap();
    assert_eq!((verified.signed.device, verified.signed.role, verified.at), (*mac.id(), Role::Background, T0));
    assert_eq!(verified.id, object_id(&prepared.body).unwrap());
}

#[test]
fn proof_members_refuse_what_no_proof_holds() {
    let (account, head, activation) = ([1; 32], [2; 32], [3; 32]);
    assert_eq!(host::proof_members(&account, &head, "a host", &activation, T0).err(), Some(Code::InvalidObject));
    assert_eq!(host::proof_members(&account, &head, &"h".repeat(65), &activation, T0).err(), Some(Code::InvalidObject));
    let past = u64::try_from(MAX_INT).unwrap() + 1;
    assert_eq!(host::proof_members(&account, &head, HOST, &activation, past).err(), Some(Code::InvalidObject));
    assert!(host::proof_members(&account, &head, &"h".repeat(64), &activation, T0).is_ok());
}

#[test]
fn a_proof_is_taken_once_within_five_minutes_and_keeps_its_host_one_devices() {
    let (device, chain, activation) = account(4300);
    let signed = proof(&device, &chain, &activation, T0, Role::Background);
    assert!(host::verify_host_proof(&chain, &signed, hello(&activation, T0 + PROOF_LIFETIME - 1)).is_ok());
    assert_eq!(host::verify_host_proof(&chain, &signed, hello(&activation, T0 + PROOF_LIFETIME)).err(), Some(Code::Expired));
    let again = HostHello { last: Some(T0), ..hello(&activation, T0 + 1) };
    assert_eq!(host::verify_host_proof(&chain, &signed, again).err(), Some(Code::Expired));
    let newer = HostHello { last: Some(T0 - 1), device: Some(*device.id()), ..hello(&activation, T0 + 1) };
    assert!(host::verify_host_proof(&chain, &signed, newer).is_ok());
    let other = HostHello { device: Some([9; 16]), ..hello(&activation, T0 + 1) };
    assert_eq!(host::verify_host_proof(&chain, &signed, other).err(), Some(Code::WrongDevice));
    let presence = proof(&device, &chain, &activation, T0, Role::Passcode);
    assert_eq!(host::verify_host_proof(&chain, &presence, hello(&activation, T0 + 1)).err(), Some(Code::WrongKeyRole));
}

#[test]
fn an_approval_marked_acting_passes_only_the_hosts_check() {
    let (device, chain, _) = account(4400);
    let action = message(&chain);
    let marked = approval(&device, &chain, &action, Role::Passcode, Some(HOST));
    let command = Command { kind: "send", connection: HOST, run: RUN };
    assert_eq!(verify::verify_approval(&chain, &marked, &action, command, T0 + 1, 0, None, verify::Taken::Unproved).err(), Some(Code::WrongAction));
    let acting = ActingHost { kind: "send", host: HOST, device: *device.id(), run: RUN };
    let verified = host::verify_host_approval(&chain, &marked, &action, acting, T0 + 1, 0, Some(T0 - HOUR), verify::Taken::Unproved).unwrap();
    assert_eq!((verified.signed.device, verified.signed.role, verified.count), (*device.id(), Role::Passcode, 1));

    assert_eq!(
        host::verify_host_approval(&chain, &marked, &action, ActingHost { device: [9; 16], ..acting }, T0 + 1, 0, None, verify::Taken::Unproved).err(),
        Some(Code::WrongDevice)
    );
    // From 1.42 the host's background key signs the Ask's yes as well, but only one marked `!acting` and only here: rule 78 still needs a
    // presence key, and an unmarked one is nobody's yes on this host.
    let background = approval(&device, &chain, &action, Role::Background, Some(HOST));
    let verified = host::verify_host_approval(&chain, &background, &action, acting, T0 + 1, 0, Some(T0 - HOUR), verify::Taken::Unproved).unwrap();
    assert_eq!((verified.signed.device, verified.signed.role, verified.count), (*device.id(), Role::Background, 1));
    assert_eq!(
        host::verify_host_approval(&chain, &background, &action, ActingHost { device: [9; 16], ..acting }, T0 + 1, 0, None, verify::Taken::Unproved).err(),
        Some(Code::WrongDevice)
    );
    assert_eq!(verify::verify_approval(&chain, &background, &action, command, T0 + 1, 0, None, verify::Taken::Unproved).err(), Some(Code::WrongKeyRole));
    let unmarked_background = approval(&device, &chain, &action, Role::Background, None);
    assert_eq!(
        verify::verify_approval(&chain, &unmarked_background, &action, command, T0 + 1, 0, None, verify::Taken::Unproved).err(),
        Some(Code::WrongKeyRole)
    );
    assert_eq!(
        host::verify_host_approval(&chain, &unmarked_background, &action, acting, T0 + 1, 0, None, verify::Taken::Unproved).err(),
        Some(Code::WrongHost)
    );
    let unmarked = approval(&device, &chain, &action, Role::Passcode, None);
    assert!(verify::verify_approval(&chain, &unmarked, &action, command, T0 + 1, 0, None, verify::Taken::Unproved).is_ok());
    assert_eq!(host::verify_host_approval(&chain, &unmarked, &action, acting, T0 + 1, 0, None, verify::Taken::Unproved).err(), Some(Code::WrongHost));
}

#[test]
fn a_host_action_takes_its_ops_members_alone() {
    let (_, chain, _) = account(4500);
    let one = |item: &str| Value::Array(vec![Value::text(item)]);
    let path = |len: usize| format_path(len);
    assert!(host_action(&chain, "files_trash", &[("what", Value::text("file")), ("items", one(&path(1024)))]).is_ok());
    assert_eq!(host_action(&chain, "files_trash", &[("what", Value::text("file")), ("items", one(&path(1025)))]).err(), Some(Code::InvalidObject));
    assert_eq!(host_action(&chain, "notes_delete", &[("what", Value::text("note")), ("items", one(&path(999)))]).err(), Some(Code::InvalidObject));
    assert_eq!(host_action(&chain, "notes_delete", &[("what", Value::text("file")), ("items", one("x-coredata://1"))]).err(), Some(Code::InvalidObject));
    let two = Value::Array(vec![Value::text("+34600000000"), Value::text("+34600000001")]);
    assert_eq!(host_action(&chain, "messages_send", &[("to", two), ("text", Value::text("Hi"))]).err(), Some(Code::InvalidObject));
    let mail = [("to", one("ana@example.com")), ("subject", Value::text("Friday")), ("text", Value::text("See you"))];
    assert!(host_action(&chain, "mail_send", &mail).is_ok());
    let blind = [mail.as_slice(), &[("bcc", one("eve@example.com"))]].concat();
    assert_eq!(host_action(&chain, "mail_send", &blind).err(), Some(Code::InvalidObject));
    assert_eq!(host_action(&chain, "mail_send", &mail[..2]).err(), Some(Code::InvalidObject));
    assert_eq!(host_action(&chain, "calendar_add", &mail).err(), Some(Code::InvalidObject));
}

/// A path of `len` code points: `~/` and as many `é` as make it up, so the count is of code points, not bytes.
fn format_path(len: usize) -> alloc::string::String {
    let mut path = alloc::string::String::from("~/");
    path.extend(core::iter::repeat_n('é', len.saturating_sub(2)));
    path
}
