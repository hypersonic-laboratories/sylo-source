//! The instance without any binding: the refusals, each by name, how an instance ends, and where its randomness comes from.

use std::collections::BTreeMap;

use sylo_crypto_wasm::tape::{self, Tape};

use super::{Instance, REFUSED, refusal};

fn map(members: Vec<(&str, Tape)>) -> Tape {
    Tape::Map(members.into_iter().map(|(name, value)| (String::from(name), value)).collect::<BTreeMap<_, _>>())
}

fn request(operation: &str, args: Vec<(&str, Tape)>) -> Vec<u8> {
    let mut out = Vec::new();
    tape::write(&Tape::Array(vec![Tape::text(operation), map(args)]), &mut out).unwrap();
    out
}

fn run(instance: &Instance, operation: &str, args: Vec<(&str, Tape)>) -> (u8, Tape) {
    let outcome = instance.call(request(operation, args));
    (outcome.status, tape::read(&outcome.output).unwrap())
}

fn member(value: &Tape, name: &str) -> Tape {
    let Tape::Map(members) = value else { panic!("not a map: {value:?}") };
    members[name].clone()
}

fn staging() -> Instance {
    let instance = Instance::new();
    assert_eq!(run(&instance, "instance.init", vec![("environment", Tape::text("staging"))]).0, 0);
    instance
}

#[test]
fn the_instance_speaks_the_webassembly_modules_abi_and_takes_its_environment_once() {
    let instance = Instance::new();
    let (status, version) = run(&instance, "version", vec![]);
    assert_eq!((status, member(&version, "abi")), (0, Tape::Int(2)));
    assert_eq!(run(&instance, "dev.create", vec![]).0, 2, "nothing runs before the environment is set");
    assert_eq!(run(&instance, "instance.init", vec![("environment", Tape::text("staging"))]).0, 0);
    assert_eq!(run(&instance, "instance.init", vec![("environment", Tape::text("production"))]).0, 2);
    assert_eq!(run(&instance, "dev.create", vec![]).0, 0);
}

#[test]
fn every_call_that_would_move_key_material_across_is_refused_and_leaves_the_instance_as_it_was() {
    let instance = staging();
    let device = member(&run(&instance, "dev.create", vec![]).1, "handle");
    for (operation, why) in REFUSED {
        let args = vec![("handle", device.clone()), ("file", Tape::bytes(&[1; 8])), ("secret", Tape::bytes(&[3; 32]))];
        assert_eq!(run(&instance, operation, args), (2, Tape::text(why)), "{operation}");
    }
    assert_eq!(run(&instance, "keyrelease.import", vec![("master", Tape::bytes(&[7; 32]))]).0, 2);
    assert_eq!(run(&instance, "keyrelease.create", vec![]).0, 2);
    assert_eq!(run(&instance, "dev.info", vec![("handle", device)]).0, 0, "the device is still there");
    let operations: Vec<&str> = REFUSED.iter().map(|(operation, _)| *operation).collect();
    assert_eq!(
        operations,
        ["dev.export", "service_key.create", "service_key.import", "keyrelease.create", "keyrelease.import", "server_key.create", "server_key.import"]
    );
    for (_, why) in REFUSED {
        assert!(!why.contains("phone"), "a reason names no platform: {why}");
    }
}

#[test]
fn a_dev_devices_file_goes_in_once_to_move_to_platform_keys_and_never_comes_out() {
    assert_eq!(refusal(&request("dev.export", vec![])), Some(REFUSED[0].1));
    assert_eq!(refusal(&request("dev.import", vec![])), None);
}

#[test]
fn the_refusal_reads_the_operation_where_the_dispatcher_does() {
    assert_eq!(refusal(&request("service_key.create", vec![])), Some(REFUSED[1].1));
    assert_eq!(refusal(&request("dev.info", vec![])), None);
    assert_eq!(refusal(&request("service_key.creates", vec![])), None);
    assert_eq!(refusal(&[]), None);
    assert_eq!(refusal(&[6, 2, 0, 0, 0, 5, 255, 255, 255, 255]), None, "a length past the tape");
    // Anything the prefix doesn't read as an operation's name, the dispatcher refuses as misuse.
    let instance = staging();
    for broken in [vec![], vec![6, 2, 0, 0, 0, 4, 10, 0, 0, 0], vec![5, 10, 0, 0, 0]] {
        assert_eq!(instance.call(broken).status, 2);
    }
}

#[test]
fn an_ended_instance_dropped_everything_and_refuses_every_later_call() {
    let instance = staging();
    let device = member(&run(&instance, "dev.create", vec![]).1, "handle");
    instance.end();
    assert_eq!(run(&instance, "dev.info", vec![("handle", device)]), (2, Tape::text("this instance ended: make a new one")));
    assert_eq!(run(&instance, "version", vec![]).0, 2);
}

#[test]
fn a_call_that_panicked_holding_the_state_ends_the_instance() {
    let instance = staging();
    let device = member(&run(&instance, "dev.create", vec![]).1, "handle");
    let panicked = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        let _held = instance.state.lock().unwrap();
        panic!("a panic inside a call");
    }));
    assert!(panicked.is_err());
    assert_eq!(run(&instance, "dev.info", vec![("handle", device)]), (2, Tape::text("this instance ended: make a new one")));
}

#[test]
fn instances_draw_from_the_operating_systems_generator() {
    let first = member(&run(&staging(), "dev.create", vec![]).1, "handle");
    let second = member(&run(&staging(), "dev.create", vec![]).1, "handle");
    assert_ne!(first, second, "handles start at a random offset in each instance");
}

#[test]
fn a_home_channel_runs_between_two_native_instances_and_a_refusal_ends_it() {
    // The computer's instance holds the runtime's activation; the client's, its own end. Only messages cross between them.
    let (computer, client) = (staging(), staging());
    let activation = member(&run(&computer, "activation.create", vec![]).1, "handle");
    let key = member(&run(&computer, "activation.channel_key", vec![("handle", activation.clone())]).1, "key");
    let (account, ticket) = (Tape::bytes(&[1; 32]), Tape::bytes(&[2; 32]));
    let started = run(&client, "home_channel.initiate", vec![("account", account.clone()), ("ticket", ticket.clone()), ("key", key)]);
    assert_eq!(started.0, 0);
    let answered = run(
        &computer,
        "home_channel.respond",
        vec![("activation", activation), ("account", account), ("ticket", ticket), ("message", member(&started.1, "message"))],
    );
    assert_eq!(answered.0, 0);
    let finished = run(&client, "home_channel.finish", vec![("handle", member(&started.1, "handle")), ("message", member(&answered.1, "message"))]);
    assert_eq!(finished.0, 0);
    assert_eq!(member(&finished.1, "hash"), member(&answered.1, "hash"), "both ends hold the same channel hash");
    assert_eq!(run(&client, "home_channel.finish", vec![("handle", member(&started.1, "handle")), ("message", Tape::bytes(&[0; 48]))]).0, 2, "used up");
    let (ours, theirs) = (member(&finished.1, "handle"), member(&answered.1, "handle"));
    let sealed = run(&client, "home_channel.seal", vec![("handle", ours.clone()), ("plaintext", Tape::bytes(b"a frame"))]);
    let message = member(&sealed.1, "message");
    let opened = run(&computer, "home_channel.open", vec![("handle", theirs.clone()), ("message", message.clone())]);
    assert_eq!(member(&opened.1, "plaintext"), Tape::bytes(b"a frame"));
    let reply = member(&run(&computer, "home_channel.seal", vec![("handle", theirs.clone()), ("plaintext", Tape::bytes(b"ok"))]).1, "message");
    assert_eq!(member(&run(&client, "home_channel.open", vec![("handle", ours.clone()), ("message", reply)]).1, "plaintext"), Tape::bytes(b"ok"));
    // The same message again: refused, and the computer's end is gone with its keys.
    assert_eq!(run(&computer, "home_channel.open", vec![("handle", theirs.clone()), ("message", message)]), (1, Tape::text("open_failed")));
    assert_eq!(run(&computer, "home_channel.seal", vec![("handle", theirs), ("plaintext", Tape::bytes(b"late"))]).0, 2);
    assert_eq!(run(&client, "drop", vec![("handle", ours), ("kind", Tape::text("home_channel"))]).0, 0);
}

/// One DER INTEGER of a big-endian number, minimal and positive.
fn der_integer(value: &[u8]) -> Vec<u8> {
    let start = value.iter().position(|byte| *byte != 0).unwrap_or(value.len().saturating_sub(1));
    let mut digits = value[start..].to_vec();
    if digits[0] & 0x80 != 0 {
        digits.insert(0, 0);
    }
    [vec![0x02, u8::try_from(digits.len()).unwrap()], digits].concat()
}

/// A platform key's DER signature of `message`, as hardware gives one.
fn platform_sign(key: &p256::ecdsa::SigningKey, message: &[u8]) -> Vec<u8> {
    use p256::ecdsa::signature::hazmat::PrehashSigner as _;
    let signature: p256::ecdsa::Signature = key.sign_prehash(&sylo_crypto_core::hash::sha256(message)).unwrap();
    let raw = signature.to_bytes();
    let body = [der_integer(&raw[..32]), der_integer(&raw[32..])].concat();
    [vec![0x30, u8::try_from(body.len()).unwrap()], body].concat()
}

fn bytes_of(value: &Tape) -> Vec<u8> {
    let Tape::Bytes(bytes) = value else { panic!("not bytes: {value:?}") };
    bytes.clone()
}

#[test]
fn an_instance_holding_no_device_signs_a_tunnel_proof_with_the_background_key_alone_as_the_whole_device_does() {
    let key = |n: u8| p256::ecdsa::SigningKey::from_slice(&sylo_crypto_core::hash::sha256(&[n; 8])).unwrap();
    let (background, passcode) = (key(1), key(2));
    let public = |key: &p256::ecdsa::SigningKey| key.verifying_key().to_sec1_point(false).as_bytes().to_vec();
    let keys = Tape::Array(vec![
        map(vec![("role", Tape::text("background")), ("pk", Tape::bytes(&public(&background)))]),
        map(vec![("role", Tape::text("passcode")), ("pk", Tape::bytes(&public(&passcode)))]),
    ]);
    let members = || {
        map(vec![
            ("account", Tape::bytes(&[1; 32])),
            ("bundle", Tape::bytes(&[2; 32])),
            ("challenge", Tape::bytes(&[3; 32])),
            ("ticket", Tape::bytes(&[4; 32])),
            ("at", Tape::Int(1_790_000_000_000)),
        ])
    };
    let window = staging();
    let device = member(&run(&window, "device.create", vec![("keys", keys)]).1, "handle");
    let whole = run(
        &window,
        "device.prepare",
        vec![("handle", device.clone()), ("type", Tape::text("tunnel-proof")), ("members", members()), ("role", Tape::text("background"))],
    );
    // The keeper's instance: nothing in it but the call, so nothing of the account is there to open.
    let keeper = staging();
    let pk = Tape::bytes(&public(&background));
    let alone = run(&keeper, "background.prepare", vec![("pk", pk.clone()), ("type", Tape::text("tunnel-proof")), ("members", members())]);
    assert_eq!((alone.0, &alone.1), (0, &whole.1));
    let signature = Tape::Bytes(platform_sign(&background, &bytes_of(&member(&alone.1, "message"))));
    let finishing = vec![("pk", pk.clone()), ("type", Tape::text("tunnel-proof")), ("body", member(&alone.1, "body")), ("signature", signature.clone())];
    let signed = run(&keeper, "background.finish", finishing);
    let by_device = vec![
        ("handle", device),
        ("type", Tape::text("tunnel-proof")),
        ("role", Tape::text("background")),
        ("body", member(&whole.1, "body")),
        ("signature", signature),
    ];
    assert_eq!((signed.0, &signed.1), (0, &run(&window, "device.finish", by_device).1));
    // A type it doesn't sign and a key that isn't one are refusals with the spec's codes; a call it doesn't have is a broken contract.
    let intent = vec![("pk", pk.clone()), ("type", Tape::text("intent")), ("members", members())];
    assert_eq!(run(&keeper, "background.prepare", intent), (1, Tape::text("wrong_type")));
    assert_eq!(
        run(&keeper, "background.prepare", vec![("pk", Tape::bytes(&[4; 65])), ("type", Tape::text("tunnel-proof")), ("members", members())]).1,
        Tape::text("invalid_key")
    );
    assert_eq!(run(&keeper, "background.sign", vec![("pk", pk), ("type", Tape::text("tunnel-proof"))]).0, 2);
}
