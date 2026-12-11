//! The device signer with a real crypto core and a development build's software keys: a device that started its account, kept as the window
//! keeps it, signing a host proof your Sylo's own check takes, and approvals that only the host's check takes; and what it refuses to name or
//! sign.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, PoisonError};

use serde_json::{Map, Value, json};
use sylo_crypto_wasm::tape::Tape;

use super::super::{APPROVAL_LIFETIME_MS, Sign};
use super::{DeviceSigner, Unnamed};
use crate::hands::b64u;
use crate::hands::ops::Code;
use crate::hands::testing::TempDir;
use crate::hands::wire::{HostCall, Origin};
use crate::home::keeper::core::{self, Core, int, map};
use crate::keys::soft::{Presence, SoftKeys};
use crate::keys::{Purpose, Refusal, Store};

const TAG: &str = "MacTagAbCdEf";
const HOST: &str = "host-mac-Qx81";
const T0: u64 = 1_790_000_000_000;
const NOW: u64 = T0 + 3_600_000;

/// The person's check, as a test answers it, and the reasons it was shown.
#[derive(Default)]
struct Person {
    no: AtomicBool,
    shown: Mutex<Vec<String>>,
}

impl Presence for Person {
    fn check(&self, prompt: &str) -> Result<(), Refusal> {
        self.shown.lock().unwrap_or_else(PoisonError::into_inner).push(String::from(prompt));
        if self.no.load(Ordering::SeqCst) { Err(Refusal::Cancelled) } else { Ok(()) }
    }
}

struct Account {
    _dir: TempDir,
    keys: SoftKeys,
    person: Arc<Person>,
    account: [u8; 32],
    device: [u8; 16],
    genesis: Vec<u8>,
}

fn bytes(value: &Tape, name: &str) -> Vec<u8> {
    core::bytes(value, name).unwrap_or_else(|_| panic!("no {name}"))
}

/// A new account on a device with software keys under `tag`, its vault kept as the window keeps it.
fn account(name: &str, tag: &str) -> Account {
    let dir = TempDir::new(name);
    let person = Arc::new(Person::default());
    let keys = SoftKeys::new(dir.path().join("keys"), Arc::clone(&person) as Arc<dyn Presence>, true);
    let listed: Vec<Tape> = [("background", Purpose::Background), ("passcode", Purpose::Passcode)]
        .into_iter()
        .map(|(role, purpose)| {
            let made = keys.generate(&format!("sylo.{tag}.{role}"), purpose).expect("a key");
            map(vec![("role", Tape::text(role)), ("pk", Tape::bytes(&made.public))])
        })
        .collect();
    let vault_pk = keys.generate(&format!("sylo.{tag}.vault"), Purpose::Vault).expect("a vault key").public;
    let core = Core::open("local").expect("a core");
    let created = core.call("device.create", vec![("keys", Tape::Array(listed)), ("marker", Tape::text("dev"))]).expect("a device");
    let handle = core::member(&created, "handle").cloned().expect("its handle");
    let plans = ["conversation", "core"].into_iter().map(|scope| map(vec![("scope", Tape::text(scope)), ("epoch", Tape::Int(1)), ("from", int(T0))])).collect();
    let genesis =
        bytes(&core.call("device.genesis", vec![("handle", handle.clone()), ("at", int(T0)), ("epochs", Tape::Array(plans))]).expect("a genesis"), "head");
    let info = core.call("device.info", vec![("handle", handle.clone())]).expect("its info");
    let device: [u8; 16] = core::array(&info, "id").expect("its id");
    let opened = core.call("chain.open", vec![("heads", core::byte_list(std::slice::from_ref(&genesis))), ("pinned", Tape::Null)]).expect("its chain");
    let account: [u8; 32] = core::array(&opened, "account").expect("its account");
    let sealed = core.call("device.seal_vault", vec![("handle", handle), ("vaultPk", Tape::bytes(&vault_pk))]).expect("its vault");
    keys.store(&format!("sylo.vault.{tag}"), &bytes(&sealed, "vault")).expect("kept");
    Account { _dir: dir, keys, person, account, device, genesis }
}

fn signer(account: &Account) -> DeviceSigner {
    let signer = DeviceSigner::new(Arc::new(account.keys.clone()) as Arc<dyn Store>, "local");
    signer.pin_account(Some(account.account));
    signer
}

fn send() -> HostCall {
    HostCall {
        call_id: String::from("call-1"),
        op: String::from("messages_send"),
        args: json!({"to": "+351912345678", "text": "On my way"}).as_object().cloned().expect("arguments"),
        budget_ms: 150_000,
        origin: Origin::Turn,
        work: String::from("turn-7"),
        action: None,
        commit: None,
        read_outside: None,
        lift: None,
    }
}

/// The action object your Sylo builds for `call` (crypto objects rule 242), with `members` in place of its own where given.
fn action_of(account: &Account, call: &HostCall, changed: &[(&str, Tape)]) -> Vec<u8> {
    let core = Core::open("local").expect("a core");
    let mut members = vec![
        ("kind", Tape::text("send")),
        ("account", Tape::bytes(&account.account)),
        ("run", Tape::text(&call.work)),
        ("idem", Tape::bytes(&[7; 16])),
        ("connection", Tape::text(HOST)),
        ("to", Tape::Array(vec![Tape::text("+351912345678")])),
        ("text", Tape::text("On my way")),
        ("ext", map(vec![("!host-op", Tape::text(&call.op))])),
    ];
    for (name, value) in changed {
        members.retain(|(each, _)| each != name);
        members.push((name, value.clone()));
    }
    bytes(&core.call("object.encode", vec![("type", Tape::text("action")), ("members", map(members))]).expect("an action"), "bytes")
}

/// Your Sylo's checks, against the account's chain and an activation of its own.
struct Sylo {
    core: Core,
    chain: Tape,
    activation: Vec<u8>,
    activation_id: Vec<u8>,
}

impl Sylo {
    fn new(account: &Account) -> Self {
        let core = Core::open("local").expect("a core");
        let opened =
            core.call("chain.open", vec![("heads", core::byte_list(std::slice::from_ref(&account.genesis))), ("pinned", Tape::Null)]).expect("a chain");
        let chain = core::member(&opened, "handle").cloned().expect("its handle");
        let activation = core.call("activation.create", vec![]).expect("an activation");
        Self { activation: bytes(&activation, "keyObject"), activation_id: bytes(&activation, "id"), core, chain }
    }

    fn proof(&self, proof: &[u8], host: &str) -> Result<Tape, String> {
        let args = vec![
            ("chain", self.chain.clone()),
            ("proof", Tape::bytes(proof)),
            ("host", Tape::text(host)),
            ("activation", Tape::bytes(&self.activation_id)),
            ("now", int(NOW + 1000)),
            ("last", Tape::Null),
            ("device", Tape::Null),
        ];
        self.core.call("host_proof.verify", args).map_err(|fault| String::from(fault.code()))
    }

    fn approval(&self, approval: &[u8], action: &[u8], device: [u8; 16]) -> Result<Tape, String> {
        let args = vec![
            ("chain", self.chain.clone()),
            ("approval", Tape::bytes(approval)),
            ("action", Tape::bytes(action)),
            ("kind", Tape::text("send")),
            ("host", Tape::text(HOST)),
            ("device", Tape::bytes(&device)),
            ("run", Tape::text("turn-7")),
            ("now", int(NOW + 1000)),
            ("used", Tape::Int(0)),
            ("since", int(T0)),
            ("proved", Tape::bytes(&device)),
        ];
        self.core.call("approval.verify_host", args).map_err(|fault| String::from(fault.code()))
    }
}

#[test]
fn signs_nothing_until_a_device_of_the_linked_account_is_named() {
    let mac = account("sign-unnamed", TAG);
    let signer = signer(&mac);
    let sylo = Sylo::new(&mac);
    assert!(!signer.can_sign());
    assert_eq!(signer.proof(HOST, &sylo.activation, NOW), None);
    assert_eq!(signer.check(&action_of(&mac, &send(), &[]), &send(), HOST), Err(Code::CannotSign));
    assert_eq!(signer.approve(&[1; 32], HOST, NOW), Err(Code::CannotSign));

    let unlinked = DeviceSigner::new(Arc::new(mac.keys.clone()) as Arc<dyn Store>, "local");
    assert_eq!(unlinked.name_device(TAG, &mac.genesis), Err(Unnamed::NotLinked));
    assert_eq!(signer.name_device("../etc", &mac.genesis), Err(Unnamed::Malformed));
    assert_eq!(signer.name_device(TAG, b"not a head"), Err(Unnamed::Malformed));
    assert_eq!(signer.name_device("OtherTagXyz1", &mac.genesis), Err(Unnamed::NoDevice));
    assert!(mac.person.shown.lock().unwrap_or_else(PoisonError::into_inner).is_empty(), "nobody was asked");
}

#[test]
fn a_page_naming_another_accounts_device_or_a_stale_head_is_refused_and_nothing_is_signed() {
    let mac = account("sign-other", TAG);
    let other = account("sign-other-2", "OtherTagAbCd");
    // The other account's device, kept on this Mac too, under its own tag.
    let both = DeviceSigner::new(Arc::new(other.keys.clone()) as Arc<dyn Store>, "local");
    both.pin_account(Some(mac.account));
    assert_eq!(both.name_device("OtherTagAbCd", &other.genesis), Err(Unnamed::OtherAccount));
    // This account's head with another account's device under the tag: the head doesn't list it.
    assert_eq!(both.name_device("OtherTagAbCd", &mac.genesis), Err(Unnamed::OtherAccount));
    assert!(!both.can_sign());
    assert_eq!(both.proof(HOST, &Sylo::new(&mac).activation, NOW), None);

    let signer = signer(&mac);
    assert_eq!(signer.name_device(TAG, &mac.genesis), Ok(()));
    // A head older than the one named before is stale. The account has one head here, so the kept seq is raised as a newer head would.
    {
        let mut state = signer.state();
        if let Some(named) = state.named.as_mut() {
            named.seq = 3;
        }
    }
    assert_eq!(signer.name_device(TAG, &mac.genesis), Err(Unnamed::Stale));
    assert!(signer.can_sign(), "what was named before stays");
    // The link's account changing lets the named device go.
    signer.pin_account(Some(other.account));
    assert!(!signer.can_sign());
    assert!(mac.person.shown.lock().unwrap_or_else(PoisonError::into_inner).is_empty(), "nobody was asked");
}

#[test]
fn proves_the_host_with_the_background_key_for_one_activation_and_host_asking_nobody() {
    let mac = account("sign-proof", TAG);
    let signer = signer(&mac);
    signer.name_device(TAG, &mac.genesis).expect("named");
    let sylo = Sylo::new(&mac);
    let proof = signer.proof(HOST, &sylo.activation, NOW).expect("a proof");
    let verified = sylo.proof(&proof, HOST).expect("verified");
    assert_eq!(core::array::<16>(&verified, "device").ok(), Some(mac.device));
    assert_eq!(core::text(&verified, "role").ok().as_deref(), Some("background"));
    assert_eq!(sylo.proof(&proof, "host-mac-other"), Err(String::from("wrong_host")));
    let elsewhere = Sylo::new(&mac);
    assert_eq!(elsewhere.proof(&proof, HOST), Err(String::from("wrong_audience")));
    assert!(mac.person.shown.lock().unwrap_or_else(PoisonError::into_inner).is_empty(), "a proof asks nobody");
}

#[test]
fn takes_only_the_action_object_that_is_exactly_the_call() {
    let mac = account("sign-check", TAG);
    let signer = signer(&mac);
    signer.name_device(TAG, &mac.genesis).expect("named");
    let call = send();
    assert!(signer.check(&action_of(&mac, &call, &[]), &call, HOST).is_ok());
    // Each a valid action object, and none this call's.
    let spoiled: [(&str, Tape); 5] = [
        ("text", Tape::text("On my way!")),
        ("to", Tape::Array(vec![Tape::text("+351900000000")])),
        ("connection", Tape::text("host-mac-other")),
        ("account", Tape::bytes(&[9; 32])),
        ("ext", map(vec![("!host-op", Tape::text("whatsapp_send"))])),
    ];
    for (name, value) in spoiled {
        let action = action_of(&mac, &call, &[(name, value)]);
        assert_eq!(signer.check(&action, &call, HOST), Err(Code::InvalidArgs), "{name}");
    }
    assert_eq!(signer.check(b"not an object", &call, HOST), Err(Code::InvalidArgs));
    let mut other_op = call.clone();
    other_op.op = String::from("notes_add");
    other_op.args = Map::from_iter([(String::from("title"), Value::from("x")), (String::from("text"), Value::from("y"))]);
    assert_eq!(signer.check(&action_of(&mac, &call, &[]), &other_op, HOST), Err(Code::InvalidArgs));
}

#[test]
fn approves_with_the_background_key_and_no_prompt_and_only_the_hosts_check_takes_it() {
    let mac = account("sign-approve", TAG);
    let signer = signer(&mac);
    signer.name_device(TAG, &mac.genesis).expect("named");
    let call = send();
    let action = action_of(&mac, &call, &[]);
    let id = signer.check(&action, &call, HOST).expect("its id");
    let (approval, approval_id) = signer.approve(&id, HOST, NOW).expect("approved");
    // The yes is the host's own Ask, which came before: the key asks nobody, so no fingerprint or password sheet is shown (rule 96).
    assert!(mac.person.shown.lock().unwrap_or_else(PoisonError::into_inner).is_empty(), "an approval asks nobody");
    let approval = b64u::decode(&approval).expect("base64url");
    let sylo = Sylo::new(&mac);
    let verified = sylo.approval(&approval, &action, mac.device).expect("verified");
    assert_eq!(core::text(&verified, "role").ok().as_deref(), Some("background"));
    assert_eq!(core::bytes(&verified, "id").ok(), b64u::decode(&approval_id).ok());
    assert_eq!(sylo.approval(&approval, &action, [3; 16]), Err(String::from("wrong_device")));
    let decoded = sylo.core.call("object.decode", vec![("type", Tape::text("approval")), ("bytes", Tape::bytes(&approval))]).expect("decoded");
    let object = core::member(&decoded, "object").expect("its object");
    assert_eq!(core::uint(object, "count").ok(), Some(1));
    assert_eq!(core::uint(object, "exp").ok(), Some(NOW + APPROVAL_LIFETIME_MS));

    // Nothing here asks the system, so a presence check set to refuse does not reach it: the person's answer was the Ask, which came before.
    mac.person.no.store(true, Ordering::SeqCst);
    assert!(signer.approve(&id, HOST, NOW).is_ok());
    assert!(mac.person.shown.lock().unwrap_or_else(PoisonError::into_inner).is_empty(), "still asked nobody");
}

// What a Mac links to with no question: the account its own device belongs to, read from the vault the system keeps and not from anything the
// page says. A chain of any other identity, or for a tag with no vault, names no account.
#[test]
fn the_account_of_this_macs_own_device_is_read_from_its_vault_and_a_page_cannot_name_another() {
    let mine = account("anchor-mine", TAG);
    let other = account("anchor-other", "OtherTagXyz");
    let signer = DeviceSigner::new(Arc::new(mine.keys.clone()) as Arc<dyn Store>, "local");
    assert_eq!(signer.anchor_account(TAG, std::slice::from_ref(&mine.genesis)), Ok(mine.account), "its own chain names its own account");
    assert_eq!(signer.anchor(TAG, std::slice::from_ref(&mine.genesis)), Some(mine.account));
    assert_eq!(
        signer.anchor_account(TAG, std::slice::from_ref(&other.genesis)),
        Err(Unnamed::OtherAccount),
        "another account's chain, under this device's tag"
    );
    assert_eq!(signer.anchor("OtherTagXyz", std::slice::from_ref(&other.genesis)), None, "another account's device is not in this Mac's vault");
    assert_eq!(signer.anchor_account("NoSuchTag", std::slice::from_ref(&mine.genesis)), Err(Unnamed::NoDevice));
    assert_eq!(signer.anchor_account("not a tag!", std::slice::from_ref(&mine.genesis)), Err(Unnamed::Malformed));
    assert_eq!(signer.anchor_account(TAG, &[]), Err(Unnamed::Malformed));
    assert_eq!(signer.anchor_account(TAG, &[vec![1, 2, 3]]), Err(Unnamed::Malformed));
    assert_eq!(signer.anchor(TAG, &[]), None);
}
