//! The wrapper adds nothing: what the native instance does (its own tests, in `crypto/native`), it does through uniffi's `Instance`. Each
//! refusal comes back by name, an ended instance stays ended, and the outcome's bytes arrive as the native instance gave them.

use std::collections::BTreeMap;

use sylo_crypto_wasm::tape::{self, Tape};

use super::{Instance, REFUSED};

fn request(operation: &str, args: Vec<(&str, Tape)>) -> Vec<u8> {
    let members = args.into_iter().map(|(name, value)| (String::from(name), value)).collect::<BTreeMap<_, _>>();
    let mut out = Vec::new();
    tape::write(&Tape::Array(vec![Tape::text(operation), Tape::Map(members)]), &mut out).unwrap();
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

#[test]
fn the_binding_refuses_every_call_the_native_instance_refuses_each_by_name() {
    let instance = Instance::new();
    assert_eq!(run(&instance, "instance.init", vec![("environment", Tape::text("staging"))]).0, 0);
    let device = member(&run(&instance, "dev.create", vec![]).1, "handle");
    // Each reason by its words, which name no platform: the phones and the desktop's window get the same ones.
    assert_eq!(
        REFUSED,
        [
            ("dev.export", "this device's keys are the platform's: a dev device's file never leaves a native instance"),
            ("service_key.create", "a service key is the edge's, never a device's"),
            ("service_key.import", "a service key is the edge's, never a device's"),
            ("keyrelease.create", "the key-release Worker's keys are its own, never a device's"),
            ("keyrelease.import", "the key-release Worker's keys are its own, never a device's"),
            ("server_key.create", "a server's identity key is the server's own, never a device's"),
            ("server_key.import", "a server's identity key is the server's own, never a device's"),
        ]
    );
    for (operation, why) in REFUSED {
        let args = vec![("handle", device.clone()), ("file", Tape::bytes(&[1; 8])), ("secret", Tape::bytes(&[3; 32]))];
        assert_eq!(run(&instance, operation, args), (2, Tape::text(why)), "{operation}");
    }
    assert_eq!(run(&instance, "dev.info", vec![("handle", device)]).0, 0, "the device is still there");
}

#[test]
fn the_binding_speaks_the_modules_abi_and_ends_as_the_native_instance_does() {
    let instance = Instance::new();
    let (status, version) = run(&instance, "version", vec![]);
    assert_eq!((status, member(&version, "abi")), (0, Tape::Int(2)));
    instance.end();
    assert_eq!(run(&instance, "version", vec![]), (2, Tape::text("this instance ended: make a new one")));
    let paid = ready(instance.card_pay(request("device.card_pay", vec![])));
    assert_eq!((paid.status, tape::read(&paid.output).unwrap()), (2, Tape::text("this instance ended: make a new one")));
    let imported = instance.import_logins(String::from("/nonexistent"), request("device.import_logins", vec![]));
    assert_eq!(imported.status, 2);
}

/// Runs a future that is ready at once: an ended instance's card call answers without sending, so it never waits.
fn ready<F: Future>(future: F) -> F::Output {
    let mut context = std::task::Context::from_waker(std::task::Waker::noop());
    match std::pin::pin!(future).poll(&mut context) {
        std::task::Poll::Ready(output) => output,
        std::task::Poll::Pending => panic!("an ended instance's card call waited"),
    }
}
