//! Runs the vectors of the specs the crypto core implements through the core, natively: the cases of the operations the core implements, of
//! the crypto objects, backend API, key release, hub and people specs. The WebAssembly package runs the same cases through the same
//! dispatcher.

use std::collections::BTreeSet;
use std::error::Error;

use sylo_crypto_core::vectors::{self, Failure, Members, Tree};
use sylo_vectors::{Case, Fields, Outcome, Value, VectorFile, coverage, load, run};

#[test]
fn crypto_objects_v1_vectors_pass() -> Result<(), Box<dyn Error>> {
    let file = load("crypto-objects", 1)?;
    // The cases of the operations the core implements: the rest are pending in coverage.json until it does.
    let ours = VectorFile { cases: file.cases.iter().filter(|case| vectors::CRYPTO_OBJECTS.contains(&case.operation.as_str())).cloned().collect(), ..file };
    run(&ours, |case| check("crypto-objects", case))?;
    Ok(())
}

#[test]
fn crypto_objects_lock_v1_vectors_pass() -> Result<(), Box<dyn Error>> {
    let file = load("crypto-objects-lock", 1)?;
    let ours =
        VectorFile { cases: file.cases.iter().filter(|case| vectors::CRYPTO_OBJECTS_LOCK.contains(&case.operation.as_str())).cloned().collect(), ..file };
    run(&ours, |case| check("crypto-objects-lock", case))?;
    Ok(())
}

#[test]
fn crypto_objects_rotate_v1_vectors_pass() -> Result<(), Box<dyn Error>> {
    let file = load("crypto-objects-rotate", 1)?;
    let ours =
        VectorFile { cases: file.cases.iter().filter(|case| vectors::CRYPTO_OBJECTS_ROTATE.contains(&case.operation.as_str())).cloned().collect(), ..file };
    run(&ours, |case| check("crypto-objects-rotate", case))?;
    Ok(())
}

#[test]
fn crypto_objects_peers_v1_vectors_pass() -> Result<(), Box<dyn Error>> {
    let file = load("crypto-objects-peers", 1)?;
    let ours =
        VectorFile { cases: file.cases.iter().filter(|case| vectors::CRYPTO_OBJECTS_PEERS.contains(&case.operation.as_str())).cloned().collect(), ..file };
    run(&ours, |case| check("crypto-objects-peers", case))?;
    Ok(())
}

#[test]
fn backend_api_v1_core_vectors_pass() -> Result<(), Box<dyn Error>> {
    let file = load("backend-api", 1)?;
    let ours = VectorFile { cases: file.cases.iter().filter(|case| vectors::BACKEND_API.contains(&case.operation.as_str())).cloned().collect(), ..file };
    run(&ours, |case| check("backend-api", case))?;
    Ok(())
}

#[test]
fn key_release_v1_core_vectors_pass() -> Result<(), Box<dyn Error>> {
    let file = load("key-release", 1)?;
    let ours = VectorFile { cases: file.cases.iter().filter(|case| vectors::KEY_RELEASE.contains(&case.operation.as_str())).cloned().collect(), ..file };
    run(&ours, |case| check("key-release", case))?;
    Ok(())
}

#[test]
fn hub_v1_vectors_pass() -> Result<(), Box<dyn Error>> {
    let file = load("hub", 1)?;
    let ours = VectorFile { cases: file.cases.iter().filter(|case| vectors::HUB.contains(&case.operation.as_str())).cloned().collect(), ..file };
    run(&ours, |case| check("hub", case))?;
    Ok(())
}

#[test]
fn people_v1_core_vectors_pass() -> Result<(), Box<dyn Error>> {
    let file = load("people", 1)?;
    // An invite's keys and the join proof: the link form's cases are the shared link reader's, pending in packages/vectors/coverage.json.
    let ours = VectorFile { cases: file.cases.iter().filter(|case| vectors::PEOPLE.contains(&case.operation.as_str())).cloned().collect(), ..file };
    run(&ours, |case| check("people", case))?;
    Ok(())
}

/// The heads of a case's chain, as the core takes them; none for a case that has no chain.
fn heads_of(case: &Case) -> Vec<Vec<u8>> {
    let Ok(Value::Array(items)) = case.inputs.get("heads") else { return Vec::new() };
    items.iter().filter_map(|head| if let Value::Bytes(bytes) = head { Some(bytes.clone()) } else { None }).collect()
}

#[test]
fn chains_made_before_the_rotation_change_verify_as_they_did() {
    use sylo_crypto_core::chain::{Chain, Verifier};
    use sylo_crypto_core::rotate::HeadKind;

    // Every chain the crypto objects vectors took before the change is still taken, with the pin it was given, and reads as a chain with no
    // rotation: the genesis's identity, no recovery key, no rotation epoch, every head plain, and at most 16 trusted keys.
    let file = load("crypto-objects", 1).expect("the crypto objects vectors load");
    let mut replayed = 0usize;
    for case in file.cases.iter().filter(|case| matches!(case.inputs.get("heads"), Ok(Value::Array(_)))) {
        let heads = heads_of(case);
        // A case whose chain is refused is one of the vectors' own refusals, which the runner above holds to its code.
        let Ok(chain) = Chain::verify(&heads, Verifier::Development, None) else {
            assert!(case.operation != "verify_bundle" || matches!(case.outcome, Outcome::Error(_)), "{} no longer verifies", case.id);
            continue;
        };
        replayed += 1;
        let genesis = Chain::verify(&heads[..1], Verifier::Development, None).unwrap_or_else(|code| panic!("{}: {code}", case.id));
        assert_eq!(chain.identity(), genesis.identity(), "{}", case.id);
        assert_eq!((chain.rotations(), chain.rotation_epochs().len(), chain.trusted().recovery()), (0, 0, None), "{}", case.id);
        assert!(chain.kinds().iter().all(|kind| *kind == HeadKind::Plain), "{}", case.id);
        assert!(chain.trusted().keys().len() <= 16, "{}", case.id);
    }
    assert!(replayed > 1000, "the vectors hold {replayed} chains that verify");

    // One chain with what such chains hold together: 17 biometric keys, plain heads that add, change and drop the wrap, a device a trusted
    // phone approved with its device-change statement alone, and an epoch link.
    let rotate = load("crypto-objects-rotate", 1).expect("the rotation vectors load");
    let long = rotate.cases.iter().find(|case| case.id == "chain-existing-long").expect("the vectors have chain-existing-long");
    let heads = heads_of(long);
    let chain = Chain::verify(&heads, Verifier::Production, None).expect("the chain verifies on a production verifier");
    let mut biometric = BTreeSet::new();
    let mut wraps = Vec::new();
    for end in 1..=heads.len() {
        let upto = Chain::verify(&heads[..end], Verifier::Production, None).expect("every prefix verifies");
        biometric.extend(upto.known_keys().iter().filter(|key| key.role == sylo_crypto_core::object::Role::Biometric).map(|key| key.kid));
        wraps.push(upto.last().wrap);
    }
    assert_eq!(biometric.len(), 17, "17 biometric keys over the chain's heads");
    assert_eq!(chain.trusted().keys().len(), 16, "of which 16 are trusted, and the 17th is listed all the same");
    assert!(wraps.windows(2).filter(|pair| pair[0] != pair[1]).count() >= 3, "the wrap is added, changed and dropped by plain heads: {wraps:?}");
    assert_eq!(chain.links().len(), 1);
    assert!(chain.last().change.is_none() && chain.kinds().iter().all(|kind| *kind == HeadKind::Plain));
    assert_eq!((chain.rotations(), chain.trusted().recovery(), chain.seq()), (0, None, Ok(4)));
}

#[test]
fn crypto_objects_made_v1_vectors_pass() -> Result<(), Box<dyn Error>> {
    let file = load("crypto-objects-made", 1)?;
    let ours =
        VectorFile { cases: file.cases.iter().filter(|case| vectors::CRYPTO_OBJECTS_MADE.contains(&case.operation.as_str())).cloned().collect(), ..file };
    run(&ours, |case| check("crypto-objects-made", case))?;
    Ok(())
}

#[test]
fn crypto_objects_server_v1_vectors_pass() -> Result<(), Box<dyn Error>> {
    let file = load("crypto-objects-server", 1)?;
    let ours =
        VectorFile { cases: file.cases.iter().filter(|case| vectors::CRYPTO_OBJECTS_SERVER.contains(&case.operation.as_str())).cloned().collect(), ..file };
    run(&ours, |case| check("crypto-objects-server", case))?;
    Ok(())
}

#[test]
fn crypto_objects_talk_v1_vectors_pass() -> Result<(), Box<dyn Error>> {
    let file = load("crypto-objects-talk", 1)?;
    let ours =
        VectorFile { cases: file.cases.iter().filter(|case| vectors::CRYPTO_OBJECTS_TALK.contains(&case.operation.as_str())).cloned().collect(), ..file };
    run(&ours, |case| check("crypto-objects-talk", case))?;
    Ok(())
}

#[test]
fn crypto_objects_groups_v1_vectors_pass() -> Result<(), Box<dyn Error>> {
    let file = load("crypto-objects-groups", 1)?;
    let ours =
        VectorFile { cases: file.cases.iter().filter(|case| vectors::CRYPTO_OBJECTS_GROUPS.contains(&case.operation.as_str())).cloned().collect(), ..file };
    run(&ours, |case| check("crypto-objects-groups", case))?;
    Ok(())
}

/// A check of a group's log that goes on from an earlier one gives what one check of every entry gives, wherever the earlier one ended: the
/// lines a group's invites vouch for are the same either way (crypto objects spec, rule 385).
#[test]
fn a_group_log_checked_from_an_earlier_check_gives_what_one_check_gives() -> Result<(), Box<dyn Error>> {
    let file = load("crypto-objects-groups", 1)?;
    let mut chained = 0_usize;
    for case in file.cases.iter().filter(|case| case.operation == "verify_group_log") {
        let (inputs, Outcome::Expected(expected)) = (members(&case.inputs), &case.outcome) else { continue };
        let Some(Tree::Array(entries)) = inputs.get("entries").filter(|_| !inputs.contains_key("from")) else { continue };
        for cut in 1..entries.len() {
            let mut before = inputs.clone();
            before.insert(String::from("entries"), Tree::Array(entries[..cut].to_vec()));
            // A check may not end there: inside a run, or between an invite and its card.
            let Ok(log) = vectors::run("crypto-objects-groups", "verify_group_log", &before) else { continue };
            let mut after = inputs.clone();
            after.insert(String::from("entries"), Tree::Array(entries[cut..].to_vec()));
            after.insert(String::from("from"), Tree::Map(log));
            let gave =
                vectors::run("crypto-objects-groups", "verify_group_log", &after).map_err(|failure| format!("{}: from entry {cut}: {failure:?}", case.id))?;
            if gave != members(expected) {
                return Err(format!("{}: a check from entry {cut} gives another log than one check", case.id).into());
            }
            chained = chained.saturating_add(1);
        }
    }
    if chained < 100 {
        return Err(format!("only {chained} chained checks").into());
    }
    Ok(())
}

#[test]
fn this_runner_claims_exactly_what_it_runs() {
    let claims = coverage::read(&coverage::rust_side()).expect("the Rust side's claims file reads");
    let runs = |operations: &[&str]| operations.iter().map(|operation| String::from(*operation)).collect::<BTreeSet<_>>();
    assert_eq!(coverage::claimed(&claims, "core (Rust)", "crypto-objects"), runs(&vectors::CRYPTO_OBJECTS));
    assert_eq!(coverage::claimed(&claims, "core (Rust)", "crypto-objects-lock"), runs(&vectors::CRYPTO_OBJECTS_LOCK));
    assert_eq!(coverage::claimed(&claims, "core (Rust)", "crypto-objects-rotate"), runs(&vectors::CRYPTO_OBJECTS_ROTATE));
    assert_eq!(coverage::claimed(&claims, "core (Rust)", "crypto-objects-peers"), runs(&vectors::CRYPTO_OBJECTS_PEERS));
    assert_eq!(coverage::claimed(&claims, "core (Rust)", "crypto-objects-made"), runs(&vectors::CRYPTO_OBJECTS_MADE));
    assert_eq!(coverage::claimed(&claims, "core (Rust)", "crypto-objects-server"), runs(&vectors::CRYPTO_OBJECTS_SERVER));
    assert_eq!(coverage::claimed(&claims, "core (Rust)", "crypto-objects-talk"), runs(&vectors::CRYPTO_OBJECTS_TALK));
    assert_eq!(coverage::claimed(&claims, "core (Rust)", "crypto-objects-groups"), runs(&vectors::CRYPTO_OBJECTS_GROUPS));
    assert_eq!(coverage::claimed(&claims, "core (Rust)", "backend-api"), runs(&vectors::BACKEND_API));
    assert_eq!(coverage::claimed(&claims, "core (Rust)", "key-release"), runs(&vectors::KEY_RELEASE));
    assert_eq!(coverage::claimed(&claims, "core (Rust)", "hub"), runs(&vectors::HUB));
    assert_eq!(coverage::claimed(&claims, "core (Rust)", "people"), runs(&vectors::PEOPLE));
}

#[test]
fn a_pin_with_one_of_its_heads_seq_and_id_is_misuse_never_an_account_only_pin() {
    let file = load("crypto-objects", 1).expect("the crypto objects vectors load");
    let case = file.cases.iter().find(|case| case.id == "chain-pin-stale").expect("the vectors have chain-pin-stale");
    let inputs = members(&case.inputs);
    assert_eq!(vectors::run("crypto-objects", &case.operation, &inputs), Err(Failure::Refused(sylo_crypto_core::Code::StaleBundle)));
    for dropped in ["seq", "head"] {
        let mut halved = inputs.clone();
        let Some(Tree::Map(pinned)) = halved.get_mut("pinned") else { panic!("the case's pin isn't a map") };
        pinned.remove(dropped);
        // Read as the account alone, the stale chain would pass.
        assert!(matches!(vectors::run("crypto-objects", &case.operation, &halved), Err(Failure::Misuse(_))), "a pin without its {dropped}");
    }
}

fn tree(value: &Value) -> Tree {
    match value {
        Value::Null => Tree::Null,
        Value::Bool(boolean) => Tree::Bool(*boolean),
        Value::Integer(int) => Tree::Int(*int),
        Value::Text(text) => Tree::Text(text.clone()),
        Value::Bytes(bytes) => Tree::Bytes(bytes.clone()),
        Value::Array(items) => Tree::Array(items.iter().map(tree).collect()),
        Value::Object(fields) => Tree::Map(members(fields)),
    }
}

fn members(fields: &Fields) -> Members {
    fields.names().filter_map(|name| fields.get(name).ok().map(|value| (name.to_owned(), tree(value)))).collect()
}

fn check(spec: &str, case: &Case) -> Result<(), String> {
    match (vectors::run(spec, &case.operation, &members(&case.inputs)), &case.outcome) {
        (Ok(outputs), Outcome::Expected(expected)) if outputs == members(expected) => Ok(()),
        (Ok(outputs), Outcome::Expected(expected)) => Err(format!("gave {outputs:?}, expected {:?}", members(expected))),
        (Ok(outputs), Outcome::Error(code)) => Err(format!("gave {outputs:?}, expected {code}")),
        (Err(Failure::Refused(refusal)), Outcome::Error(code)) if refusal.as_str() == code => Ok(()),
        (Err(Failure::Refused(refusal)), Outcome::Error(code)) => Err(format!("refused with {refusal}, expected {code}")),
        (Err(Failure::Refused(refusal)), Outcome::Expected(_)) => Err(format!("refused with {refusal}, expected success")),
        (Err(Failure::Misuse(message)), _) => Err(format!("the case can't run: {message}")),
    }
}
