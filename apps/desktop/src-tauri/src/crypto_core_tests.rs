//! The crypto core's native instance as the app links it (`crypto/native`): built with the app's own features and profile, it speaks the
//! WebAssembly module's calls, is the release build (no vector dispatcher, no test-only inputs), draws its randomness from the system, and
//! refuses by name every call that would move key material to the window's page. No command reaches it yet; these tests are what prove the
//! link, on each system the app is built on.

use std::collections::BTreeMap;

use sylo_crypto_native::{Instance, REFUSED};
use sylo_crypto_wasm::tape::{self, Tape};

fn request(operation: &str, args: Vec<(&str, Tape)>) -> Vec<u8> {
    let members: BTreeMap<String, Tape> = args.into_iter().map(|(name, value)| (String::from(name), value)).collect();
    let mut out = Vec::new();
    tape::write(&Tape::Array(vec![Tape::text(operation), Tape::Map(members)]), &mut out).expect("a test's request is a tape");
    out
}

fn run(instance: &Instance, operation: &str, args: Vec<(&str, Tape)>) -> (u8, Tape) {
    let outcome = instance.call(request(operation, args));
    (outcome.status, tape::read(&outcome.output).expect("the instance answers with a tape"))
}

fn member(value: &Tape, name: &str) -> Tape {
    let Tape::Map(members) = value else { panic!("not a map: {value:?}") };
    members.get(name).unwrap_or_else(|| panic!("no {name} in {value:?}")).clone()
}

fn staging() -> Instance {
    let instance = Instance::new();
    assert_eq!(run(&instance, "instance.init", vec![("environment", Tape::text("staging"))]).0, 0);
    instance
}

#[test]
fn the_app_links_the_release_build_of_the_core() {
    let instance = Instance::new();
    let (status, version) = run(&instance, "version", vec![]);
    assert_eq!(status, 0);
    assert_eq!(member(&version, "abi"), Tape::Int(2), "the ABI the app's @sylo/crypto speaks");
    assert_eq!(member(&version, "testInputs"), Tape::Bool(false), "the test build's vector dispatcher and inputs stay out of the app");
    let instance = staging();
    let (status, _) = run(&instance, "vectors.run", vec![]);
    assert_eq!(status, 2, "no vector dispatcher to run");
}

#[test]
fn it_makes_keys_from_the_systems_randomness() {
    let instance = staging();
    let identity = |handle: Tape| {
        let (status, info) = run(&instance, "dev.info", vec![("handle", handle)]);
        assert_eq!(status, 0);
        // A tape wipes what it holds when dropped, so the key is copied out of it rather than moved.
        let found = member(&info, "identity");
        let Tape::Bytes(identity) = &found else { panic!("no identity key in {info:?}") };
        identity.clone()
    };
    let first = member(&run(&instance, "dev.create", vec![]).1, "handle");
    let second = member(&run(&instance, "dev.create", vec![]).1, "handle");
    let (first, second) = (identity(first), identity(second));
    assert_eq!(first.len(), 32, "an Ed25519 public key");
    assert_ne!(first, second, "two devices, two keys");
}

#[test]
fn it_refuses_by_name_every_call_that_would_move_key_material_to_the_page() {
    let instance = staging();
    let device = member(&run(&instance, "dev.create", vec![]).1, "handle");
    let refused: Vec<&str> = REFUSED.iter().map(|(operation, _)| *operation).collect();
    let named = ["dev.export", "service_key.create", "service_key.import", "keyrelease.create", "keyrelease.import", "server_key.create", "server_key.import"];
    assert_eq!(refused, named);
    for (operation, why) in REFUSED {
        let args = vec![("handle", device.clone()), ("file", Tape::bytes(&[1; 8])), ("secret", Tape::bytes(&[3; 32]))];
        assert_eq!(run(&instance, operation, args), (2, Tape::text(why)), "{operation}");
    }
    assert_eq!(run(&instance, "dev.info", vec![("handle", device)]).0, 0, "a refusal leaves the instance as it was");
}

#[test]
fn an_ended_instance_holds_nothing_and_refuses_every_call() {
    let instance = staging();
    let device = member(&run(&instance, "dev.create", vec![]).1, "handle");
    instance.end();
    assert_eq!(run(&instance, "dev.info", vec![("handle", device)]).0, 2);
    assert_eq!(run(&instance, "version", vec![]).0, 2);
}
