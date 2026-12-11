//! Checking the person's Remote grant (device-host rule 122; crypto objects spec, rules 308 and 309). The host never reads a grant itself: it
//! hands the object, the account's chain of bundle heads, the account it is linked to, the `seq` of the newest grant it took and its own clock
//! to the crypto core, and acts only on what the core says verified. Each call makes one instance of the core and drops it.

use std::collections::BTreeMap;

use sylo_crypto_native::Instance;
use sylo_crypto_wasm::tape::{self, Tape};

use super::policy::RemoteGrant;

/// Why a grant was not taken: the core's code, or `internal` for a call that broke the core's contract.
pub type Refused = String;

/// One call to the core: `Ok` with its answer, or the code it refused with.
fn call(instance: &Instance, operation: &str, args: Vec<(&str, Tape)>) -> Result<Tape, Refused> {
    let members: BTreeMap<String, Tape> = args.into_iter().map(|(name, value)| (String::from(name), value)).collect();
    let mut request = Vec::new();
    let internal = || String::from("internal");
    tape::write(&Tape::Array(vec![Tape::text(operation), Tape::Map(members)]), &mut request).map_err(|_| internal())?;
    let outcome = instance.call(request);
    let answer = tape::read(&outcome.output).map_err(|_| internal())?;
    if outcome.status == 0 {
        return Ok(answer);
    }
    match (outcome.status, &answer) {
        (1, Tape::Text(code)) => Err(code.clone()),
        _ => Err(internal()),
    }
}

fn member<'a>(value: &'a Tape, name: &str) -> Option<&'a Tape> {
    match value {
        Tape::Map(members) => members.get(name),
        _ => None,
    }
}

fn uint(value: &Tape, name: &str) -> Result<u64, Refused> {
    match member(value, name) {
        Some(Tape::Int(number)) => u64::try_from(*number).map_err(|_| String::from("internal")),
        _ => Err(String::from("internal")),
    }
}

fn int(value: u64) -> Tape {
    Tape::Int(i64::try_from(value).unwrap_or(i64::MAX))
}

/// An instance of the core for `environment`, holding the chain `heads` makes: each head checked from the genesis by the core.
fn chain_of(environment: &str, heads: &[Vec<u8>]) -> Result<(Instance, Tape), Refused> {
    let (genesis, rest) = heads.split_first().ok_or_else(|| String::from("invalid_object"))?;
    let instance = Instance::new();
    call(&instance, "instance.init", vec![("environment", Tape::text(environment))])?;
    let heads_of = |items: &[Vec<u8>]| Tape::Array(items.iter().map(|item| Tape::bytes(item)).collect());
    let opened = call(&instance, "chain.open", vec![("heads", heads_of(std::slice::from_ref(genesis))), ("pinned", Tape::Null)])?;
    let chain = member(&opened, "handle").cloned().ok_or_else(|| String::from("internal"))?;
    for head in rest {
        call(&instance, "chain.extend", vec![("chain", chain.clone()), ("head", Tape::bytes(head))])?;
    }
    Ok((instance, chain))
}

/// `head` added to the chain `heads`, when the core takes it as the next head: the whole chain with it, or the code the core refused with.
///
/// # Errors
/// The core's code for a chain or head that doesn't check.
pub fn extended(environment: &str, heads: &[Vec<u8>], head: &[u8]) -> Result<Vec<Vec<u8>>, Refused> {
    let (instance, chain) = chain_of(environment, heads)?;
    call(&instance, "chain.extend", vec![("chain", chain), ("head", Tape::bytes(head))])?;
    let mut next = heads.to_vec();
    next.push(head.to_vec());
    Ok(next)
}

/// The account `heads` is the chain of, as the core reads it.
///
/// # Errors
/// The core's code for a chain that doesn't check.
pub fn account_of(environment: &str, heads: &[Vec<u8>]) -> Result<[u8; 32], Refused> {
    let (instance, chain) = chain_of(environment, heads)?;
    let last = call(&instance, "chain.last", vec![("chain", chain)])?;
    match member(&last, "account") {
        Some(Tape::Bytes(bytes)) => <[u8; 32]>::try_from(bytes.as_slice()).map_err(|_| String::from("internal")),
        _ => Err(String::from("internal")),
    }
}

/// What a grant that verifies is refused with when it was signed under a head older than the chain's newest rotation head (device-host rule
/// 122, change `host-remote-grant-ends-at-rotation`). The one answer that ends a grant the host keeps.
pub const BEFORE_ROTATION: &str = "before_rotation";

/// Checks `grant` against the chain `heads` (rule 309): the account it is for must be `account`, the one this host is linked to; its `seq` must be
/// above `last_seq`, the newest this host took; and `now_ms` is the host's own clock. Gives what a verified grant says, or the core's code.
///
/// A grant that verifies is taken only when the head it names is the chain's newest rotation head or one after it. A rotation of the
/// account's root key ends every computer link (crypto objects spec, rule 341), and the core still verifies a grant from before one, as
/// its head and its key keep their places in the chain: whoever held the old root key could have signed it.
///
/// # Errors
/// The core's code for the first check that fails (`wrong_account`, `unknown_bundle_head`, `unknown_key`, `wrong_key_role`, `bad_signature`,
/// `stale_item`, `not_yet_valid`, or rule 48's), [`BEFORE_ROTATION`], and `internal` for a call that broke the core's contract.
pub fn verify(environment: &str, heads: &[Vec<u8>], account: &[u8; 32], grant: &[u8], last_seq: u64, now_ms: u64) -> Result<RemoteGrant, Refused> {
    let (instance, chain) = chain_of(environment, heads)?;
    let args =
        vec![("chain", chain.clone()), ("grant", Tape::bytes(grant)), ("account", Tape::bytes(account)), ("lastSeq", int(last_seq)), ("now", int(now_ms))];
    let verified = call(&instance, "remote_grant.verify", args)?;
    if before_rotation(&instance, &chain, heads, grant)? {
        return Err(String::from(BEFORE_ROTATION));
    }
    let on = match member(&verified, "on") {
        Some(Tape::Bool(on)) => *on,
        _ => return Err(String::from("internal")),
    };
    Ok(RemoteGrant { on, seq: uint(&verified, "seq")? })
}

/// Whether `grant`, which the core verified against `chain`, names a head before the newest rotation head of `heads`, the chain's own heads.
/// False for a chain that holds no rotation. Decided from the chain the core checked from its genesis and the grant's own `bundle`, which
/// the core found in it: never from a frame or the page's word.
fn before_rotation(instance: &Instance, chain: &Tape, heads: &[Vec<u8>], grant: &[u8]) -> Result<bool, Refused> {
    let internal = || String::from("internal");
    let state = call(instance, "chain.state", vec![("chain", chain.clone())])?;
    let Some(Tape::Array(kinds)) = member(&state, "kinds") else { return Err(internal()) };
    let Some(rotation) = kinds.iter().rposition(|kind| *kind == Tape::text("rotation")) else { return Ok(false) };
    let decoded = call(instance, "object.decode", vec![("type", Tape::text("remote-grant")), ("bytes", Tape::bytes(grant))])?;
    let Some(Tape::Bytes(named)) = member(&decoded, "object").and_then(|object| member(object, "bundle")) else { return Err(internal()) };
    for head in heads.get(rotation..).ok_or_else(internal)? {
        let decoded = call(instance, "object.decode", vec![("type", Tape::text("bundle")), ("bytes", Tape::bytes(head))])?;
        if matches!(member(&decoded, "id"), Some(Tape::Bytes(id)) if id == named) {
            return Ok(false);
        }
    }
    Ok(true)
}

#[cfg(test)]
mod tests {
    use serde_json::Value;

    use super::{account_of, extended, verify};

    // The crypto objects vector file is written in parts; a case is in one of them.
    const VECTORS: [&str; 3] = [
        include_str!("../../../../../docs/specs/crypto-objects/v1.vectors.json"),
        include_str!("../../../../../docs/specs/crypto-objects/v1.part2.vectors.json"),
        include_str!("../../../../../docs/specs/crypto-objects/v1.part3.vectors.json"),
    ];

    fn bytes(value: &Value) -> Vec<u8> {
        let hex = value["hex"].as_str().expect("a hex value");
        (0..hex.len()).step_by(2).map(|at| u8::from_str_radix(&hex[at..at + 2], 16).expect("hex")).collect()
    }

    /// The remote-grant case `id` of the spec's vectors: its chain, the grant, the clock and the `last` it names, and its expected answer.
    fn case(id: &str) -> (Vec<Vec<u8>>, Vec<u8>, u64, u64, Value, &'static str) {
        let parts: Vec<Value> = VECTORS.iter().map(|part| serde_json::from_str(part).expect("the vectors")).collect();
        let found = parts
            .iter()
            .flat_map(|part| part["cases"].as_array().expect("cases"))
            .find(|case| case["id"] == id)
            .unwrap_or_else(|| panic!("no vector {id}"))
            .clone();
        let inputs = &found["inputs"];
        let heads = inputs["heads"].as_array().expect("heads").iter().map(bytes).collect();
        let environment = if inputs["production"].as_bool() == Some(true) { "production" } else { "staging" };
        (heads, bytes(&inputs["grant"]), inputs["now"].as_u64().expect("now"), inputs["last"].as_u64().unwrap_or(0), found["expected"].clone(), environment)
    }

    fn run(id: &str) -> Result<crate::hands::policy::RemoteGrant, String> {
        let (heads, grant, now, last, _, environment) = case(id);
        let account = account_of(environment, &heads).expect("the chain's account");
        verify(environment, &heads, &account, &grant, last, now)
    }

    #[test]
    fn a_grant_the_spec_vectors_accept_is_taken_with_what_it_says() {
        let on = run("verify-remote-grant").expect("a presence key turns Remote on");
        assert_eq!((on.on, on.seq), (true, 1));
        let off = run("verify-remote-grant-off-background").expect("the background key turns it off");
        assert_eq!((off.on, off.seq), (false, 2));
        let removed = run("verify-remote-grant-removed-signer").expect("a grant outlives the device that signed it");
        assert!(removed.on);
    }

    #[test]
    fn a_forged_other_account_unknown_signer_or_older_grant_is_refused_with_the_cores_code() {
        for (id, code) in [
            ("verify-remote-grant-other-account", "wrong_account"),
            ("verify-remote-grant-wrong-signer", "unknown_key"),
            ("verify-remote-grant-extension-key", "unknown_key"),
            ("verify-remote-grant-body-changed", "bad_signature"),
            ("verify-remote-grant-background-on", "wrong_key_role"),
            ("verify-remote-grant-same-seq", "stale_item"),
            ("verify-remote-grant-nbf-future", "not_yet_valid"),
            ("verify-remote-grant-unknown-head", "unknown_bundle_head"),
            ("verify-remote-grant-signer-dropped-at-bundle", "unknown_key"),
        ] {
            assert_eq!(run(id), Err(String::from(code)), "{id}");
        }
    }

    #[test]
    fn a_grant_for_the_chains_account_is_refused_by_a_host_linked_to_another() {
        let (heads, grant, now, last, _, environment) = case("verify-remote-grant");
        assert_eq!(verify(environment, &heads, &[7; 32], &grant, last, now), Err(String::from("wrong_account")));
        let account = account_of(environment, &heads).expect("account");
        assert_eq!(verify(environment, &heads, &account, &grant, 1, now), Err(String::from("stale_item")), "a seq the host already took");
        assert_eq!(verify(environment, &heads, &account, &grant, 0, now).map(|taken| taken.seq), Ok(1));
        assert_eq!(verify(environment, &[], &account, &grant, 0, now), Err(String::from("invalid_object")), "no chain, nothing verifies");
    }

    #[test]
    fn the_next_head_extends_the_chain_and_one_that_is_not_does_not() {
        let (heads, _, _, _, _, environment) = case("verify-remote-grant-removed-signer");
        assert!(heads.len() > 1, "a chain of more than its genesis");
        let (last, before) = heads.split_last().expect("heads");
        assert_eq!(extended(environment, before, last), Ok(heads.clone()));
        assert!(extended(environment, before, &heads[0]).is_err(), "the genesis is not the next head");
    }
}
