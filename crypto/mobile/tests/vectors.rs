//! Runs the vectors of the specs the core implements through a phone's instance: every case of the crypto objects spec, and the backend API
//! and people specs' cases of the operations the core implements, each as a `vectors.run` call through [`Instance::call`], as the app's calls go. The
//! files are compiled in, so the same test binary runs on an emulator or a simulator, where the repository isn't.

use std::collections::BTreeMap;
use std::error::Error;

use sylo_crypto_core::vectors::{
    BACKEND_API, CRYPTO_OBJECTS, CRYPTO_OBJECTS_GROUPS, CRYPTO_OBJECTS_LOCK, CRYPTO_OBJECTS_MADE, CRYPTO_OBJECTS_PEERS, CRYPTO_OBJECTS_ROTATE,
    CRYPTO_OBJECTS_SERVER, CRYPTO_OBJECTS_TALK, PEOPLE,
};
use sylo_crypto_mobile::Instance;
use sylo_crypto_wasm::tape::{self, Tape};
use sylo_vectors::{Case, Fields, Outcome, Value, VectorFile, parse, parse_parts, run};

// The crypto objects file is written in parts, joined in this order.
const CRYPTO_OBJECTS_V1: [&str; 3] = [
    include_str!("../../../docs/specs/crypto-objects/v1.vectors.json"),
    include_str!("../../../docs/specs/crypto-objects/v1.part2.vectors.json"),
    include_str!("../../../docs/specs/crypto-objects/v1.part3.vectors.json"),
];
const CRYPTO_OBJECTS_LOCK_V1: &str = include_str!("../../../docs/specs/crypto-objects-lock/v1.vectors.json");
const CRYPTO_OBJECTS_ROTATE_V1: &str = include_str!("../../../docs/specs/crypto-objects-rotate/v1.vectors.json");
const CRYPTO_OBJECTS_PEERS_V1: &str = include_str!("../../../docs/specs/crypto-objects-peers/v1.vectors.json");
const CRYPTO_OBJECTS_MADE_V1: &str = include_str!("../../../docs/specs/crypto-objects-made/v1.vectors.json");
const CRYPTO_OBJECTS_SERVER_V1: &str = include_str!("../../../docs/specs/crypto-objects-server/v1.vectors.json");
const CRYPTO_OBJECTS_TALK_V1: &str = include_str!("../../../docs/specs/crypto-objects-talk/v1.vectors.json");
const CRYPTO_OBJECTS_GROUPS_V1: &str = include_str!("../../../docs/specs/crypto-objects-groups/v1.vectors.json");
const BACKEND_API_V1: &str = include_str!("../../../docs/specs/backend-api/v1.vectors.json");
const PEOPLE_V1: &str = include_str!("../../../docs/specs/people/v1.vectors.json");

fn tape_of(value: &Value) -> Tape {
    match value {
        Value::Null => Tape::Null,
        Value::Bool(boolean) => Tape::Bool(*boolean),
        Value::Integer(int) => Tape::Int(*int),
        Value::Text(text) => Tape::text(text),
        Value::Bytes(bytes) => Tape::bytes(bytes),
        Value::Array(items) => Tape::Array(items.iter().map(tape_of).collect()),
        Value::Object(fields) => map_of(fields),
    }
}

fn map_of(fields: &Fields) -> Tape {
    Tape::Map(fields.names().filter_map(|name| fields.get(name).ok().map(|value| (name.to_owned(), tape_of(value)))).collect())
}

/// One instance for a whole file, as the app keeps one: every case runs after the ones before it in the same instance.
fn runner() -> Result<Instance, String> {
    let instance = std::sync::Arc::into_inner(Instance::new()).ok_or("a new instance has one owner")?;
    let init = request("instance.init", BTreeMap::from([(String::from("environment"), Tape::text("local"))]))?;
    match instance.call(init).status {
        0 => Ok(instance),
        status => Err(format!("instance.init ended with status {status}")),
    }
}

fn request(operation: &str, args: BTreeMap<String, Tape>) -> Result<Vec<u8>, String> {
    let mut out = Vec::new();
    tape::write(&Tape::Array(vec![Tape::text(operation), Tape::Map(args)]), &mut out)?;
    Ok(out)
}

fn check(instance: &Instance, spec: &str, case: &Case) -> Result<(), String> {
    let args = BTreeMap::from([
        (String::from("spec"), Tape::text(spec)),
        (String::from("operation"), Tape::text(&case.operation)),
        (String::from("inputs"), map_of(&case.inputs)),
    ]);
    let outcome = instance.call(request("vectors.run", args)?);
    let output = tape::read(&outcome.output)?;
    match (outcome.status, &case.outcome) {
        (0, Outcome::Expected(expected)) if output == map_of(expected) => Ok(()),
        (0, Outcome::Expected(expected)) => Err(format!("gave {output:?}, expected {:?}", map_of(expected))),
        (0, Outcome::Error(code)) => Err(format!("gave {output:?}, expected {code}")),
        (1, Outcome::Error(code)) if output == Tape::text(code) => Ok(()),
        (1, _) => Err(format!("refused with {output:?}, expected {:?}", case.outcome)),
        (status, _) => Err(format!("the case can't run (status {status}): {output:?}")),
    }
}

fn ours(file: VectorFile, operations: &[&str]) -> VectorFile {
    VectorFile { cases: file.cases.into_iter().filter(|case| operations.contains(&case.operation.as_str())).collect(), ..file }
}

#[test]
fn crypto_objects_v1_vectors_pass_through_the_mobile_binding() -> Result<(), Box<dyn Error>> {
    let file = ours(parse_parts(&CRYPTO_OBJECTS_V1, "crypto-objects", 1).map_err(|(_, error)| error)?, &CRYPTO_OBJECTS);
    let instance = runner()?;
    run(&file, |case| check(&instance, "crypto-objects", case))?;
    Ok(())
}

#[test]
fn crypto_objects_lock_v1_vectors_pass_through_the_mobile_binding() -> Result<(), Box<dyn Error>> {
    let file = ours(parse(CRYPTO_OBJECTS_LOCK_V1, "crypto-objects-lock", 1)?, &CRYPTO_OBJECTS_LOCK);
    let instance = runner()?;
    run(&file, |case| check(&instance, "crypto-objects-lock", case))?;
    Ok(())
}

#[test]
fn crypto_objects_rotate_v1_vectors_pass_through_the_mobile_binding() -> Result<(), Box<dyn Error>> {
    let file = ours(parse(CRYPTO_OBJECTS_ROTATE_V1, "crypto-objects-rotate", 1)?, &CRYPTO_OBJECTS_ROTATE);
    let instance = runner()?;
    run(&file, |case| check(&instance, "crypto-objects-rotate", case))?;
    Ok(())
}

#[test]
fn crypto_objects_made_v1_vectors_pass_through_the_mobile_binding() -> Result<(), Box<dyn Error>> {
    let file = ours(parse(CRYPTO_OBJECTS_MADE_V1, "crypto-objects-made", 1)?, &CRYPTO_OBJECTS_MADE);
    let instance = runner()?;
    run(&file, |case| check(&instance, "crypto-objects-made", case))?;
    Ok(())
}

#[test]
fn crypto_objects_server_v1_vectors_pass_through_the_mobile_binding() -> Result<(), Box<dyn Error>> {
    let file = ours(parse(CRYPTO_OBJECTS_SERVER_V1, "crypto-objects-server", 1)?, &CRYPTO_OBJECTS_SERVER);
    let instance = runner()?;
    run(&file, |case| check(&instance, "crypto-objects-server", case))?;
    Ok(())
}

#[test]
fn crypto_objects_talk_v1_vectors_pass_through_the_mobile_binding() -> Result<(), Box<dyn Error>> {
    let file = ours(parse(CRYPTO_OBJECTS_TALK_V1, "crypto-objects-talk", 1)?, &CRYPTO_OBJECTS_TALK);
    let instance = runner()?;
    run(&file, |case| check(&instance, "crypto-objects-talk", case))?;
    Ok(())
}

#[test]
fn crypto_objects_groups_v1_vectors_pass_through_the_mobile_binding() -> Result<(), Box<dyn Error>> {
    let file = ours(parse(CRYPTO_OBJECTS_GROUPS_V1, "crypto-objects-groups", 1)?, &CRYPTO_OBJECTS_GROUPS);
    let instance = runner()?;
    run(&file, |case| check(&instance, "crypto-objects-groups", case))?;
    Ok(())
}

#[test]
fn crypto_objects_peers_v1_vectors_pass_through_the_mobile_binding() -> Result<(), Box<dyn Error>> {
    let file = ours(parse(CRYPTO_OBJECTS_PEERS_V1, "crypto-objects-peers", 1)?, &CRYPTO_OBJECTS_PEERS);
    let instance = runner()?;
    run(&file, |case| check(&instance, "crypto-objects-peers", case))?;
    Ok(())
}

#[test]
fn backend_api_v1_core_vectors_pass_through_the_mobile_binding() -> Result<(), Box<dyn Error>> {
    let file = ours(parse(BACKEND_API_V1, "backend-api", 1)?, &BACKEND_API);
    let instance = runner()?;
    run(&file, |case| check(&instance, "backend-api", case))?;
    Ok(())
}

#[test]
fn people_v1_core_vectors_pass_through_the_mobile_binding() -> Result<(), Box<dyn Error>> {
    let file = ours(parse(PEOPLE_V1, "people", 1)?, &PEOPLE);
    let instance = runner()?;
    run(&file, |case| check(&instance, "people", case))?;
    Ok(())
}

#[test]
fn the_test_build_is_the_one_running_them() {
    let version = Instance::new().call(request("version", BTreeMap::new()).expect("the call's tape"));
    let version = tape::read(&version.output).expect("the version's tape");
    let Tape::Map(members) = &version else { panic!("version gave no map") };
    assert_eq!(members.get("testInputs"), Some(&Tape::Bool(true)));
}

// The claims file is the repository's, which a phone running this binary doesn't have.
#[cfg(not(any(target_os = "android", target_os = "ios")))]
#[test]
fn this_runner_claims_exactly_what_it_runs() {
    use std::collections::BTreeSet;

    use sylo_vectors::coverage;

    let claims = coverage::read(&coverage::rust_side()).expect("the Rust side's claims file reads");
    let runs = |operations: &[&str]| operations.iter().map(|operation| String::from(*operation)).collect::<BTreeSet<_>>();
    assert_eq!(coverage::claimed(&claims, "core (mobile binding)", "crypto-objects"), runs(&CRYPTO_OBJECTS));
    assert_eq!(coverage::claimed(&claims, "core (mobile binding)", "crypto-objects-lock"), runs(&CRYPTO_OBJECTS_LOCK));
    assert_eq!(coverage::claimed(&claims, "core (mobile binding)", "crypto-objects-rotate"), runs(&CRYPTO_OBJECTS_ROTATE));
    assert_eq!(coverage::claimed(&claims, "core (mobile binding)", "crypto-objects-peers"), runs(&CRYPTO_OBJECTS_PEERS));
    assert_eq!(coverage::claimed(&claims, "core (mobile binding)", "crypto-objects-made"), runs(&CRYPTO_OBJECTS_MADE));
    assert_eq!(coverage::claimed(&claims, "core (mobile binding)", "crypto-objects-server"), runs(&CRYPTO_OBJECTS_SERVER));
    assert_eq!(coverage::claimed(&claims, "core (mobile binding)", "crypto-objects-talk"), runs(&CRYPTO_OBJECTS_TALK));
    assert_eq!(coverage::claimed(&claims, "core (mobile binding)", "crypto-objects-groups"), runs(&CRYPTO_OBJECTS_GROUPS));
    assert_eq!(coverage::claimed(&claims, "core (mobile binding)", "backend-api"), runs(&BACKEND_API));
    assert_eq!(coverage::claimed(&claims, "core (mobile binding)", "people"), runs(&PEOPLE));
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
#[test]
fn every_part_of_the_crypto_objects_file_is_compiled_in() {
    assert_eq!(sylo_vectors::file_paths("crypto-objects", 1).len(), CRYPTO_OBJECTS_V1.len());
}
