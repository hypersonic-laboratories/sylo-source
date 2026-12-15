//! A person's own server (crypto objects spec, rules 363 to 369) over the vectors' values: an origin's normal form, a server's fingerprint,
//! the server proof made and checked and what its refusal reports, a kept record reopened, and intent keys sealed under rules 367 and 369.

use alloc::vec::Vec;

use super::{Failure, In, Out, Outcome, Tape, Tree, from_value, misuse, to_map};
use crate::cbor::Value;
use crate::ed25519::Seed;
use crate::keys::Ark;
use crate::object::ObjectType;
use crate::platform::PlatformDevice;
use crate::root::Root;
use crate::secret::Secret;
use crate::server::{self, ActivationTarget, Binding, Expect, Expected, Proven, Refusal, Reported, Verified};

/// The operations this file runs.
pub(super) const OPERATIONS: [&str; 10] = [
    "normalise_origin",
    "server_fingerprint",
    "make_server_proof",
    "verify_server_proof",
    "server_proof_refusal",
    "verify_connection_proofs",
    "members_digest",
    "name_activation",
    "open_kept_device",
    "seal_intent_keys",
];

pub(super) fn run(operation: &str, inputs: In<'_>) -> Outcome {
    match operation {
        "normalise_origin" => Out::new().text("origin", &server::normalise_origin(inputs.text("address")?)?).done(),
        "server_fingerprint" => {
            let (id, fingerprint) = server::fingerprint(inputs.bytes("identity")?)?;
            Out::new().bytes("server", &id).text("fingerprint", &fingerprint).done()
        }
        "make_server_proof" => make(inputs),
        "verify_server_proof" => verify(inputs),
        "server_proof_refusal" => refusal(inputs),
        "verify_connection_proofs" => connection_proofs(inputs),
        "members_digest" => {
            let Tree::Map(members) = inputs.get("members")? else {
                return Err(misuse("members is a map"));
            };
            let members = to_map(members).ok_or_else(|| misuse("members holds a value of no type"))?;
            Out::new().bytes("digest", &server::members_digest(&members, server_input(inputs)?.as_ref())?).done()
        }
        "name_activation" => name_activation(inputs),
        "open_kept_device" => open_kept(inputs),
        "seal_intent_keys" => seal_intent_keys(inputs),
        other => Err(misuse(alloc::format!("no operation `{other}`"))),
    }
}

/// The instance's server a case names: 32 bytes, or null for none.
fn server_input(inputs: In<'_>) -> Result<Option<[u8; 32]>, Failure> {
    if matches!(inputs.get("server")?, Tree::Null) { Ok(None) } else { inputs.array_of::<32>("server").map(Some) }
}

fn make(inputs: In<'_>) -> Outcome {
    let seed = Seed::from_bytes(inputs.bytes("seed")?)?;
    let mut members = crate::cbor::Map::new();
    for name in ["use", "env", "origin", "connect", "api", "release", "apiVersion", "code"] {
        members.insert(name, Value::text(inputs.text(name)?))?;
    }
    members.insert("nonce", Value::bytes(inputs.bytes("nonce")?))?;
    for name in ["aud", "account"] {
        if let Some(bytes) = inputs.optional_bytes(name)? {
            members.insert(name, Value::bytes(bytes))?;
        }
    }
    if inputs.has("ext") {
        let Tree::Map(ext) = inputs.get("ext")? else {
            return Err(misuse("ext is a map"));
        };
        members.insert("ext", Value::Map(to_map(ext).ok_or_else(|| misuse("ext holds a value of no type"))?))?;
    }
    // Ed25519 needs no chance, so the made proof is the bytes the case expects.
    let proof = server::make_proof(&seed, &members, &mut Tape(&[], 0))?;
    Out::new().bytes("proof", &proof).done()
}

/// Rule 364 on a case's proof, against the instance and the kept values the case names.
fn checked(inputs: In<'_>) -> Result<Result<Verified, Refusal>, Failure> {
    let server = server_input(inputs)?;
    let nonce = inputs.array_of::<{ server::NONCE_LEN }>("nonce")?;
    let account = if inputs.has("account") { Some(inputs.array_of::<32>("account")?) } else { None };
    let expect = match (inputs.text("use")?, account.as_ref()) {
        ("server", None) => Expect::Server,
        ("connection", Some(account)) => Expect::Connection { activation: inputs.bytes("activation")?, account },
        _ => return Err(misuse("use is server, or connection with an activation and an account")),
    };
    let expected = Expected { env: inputs.text("env")?, server: server.as_ref(), nonce: &nonce, origin: inputs.text("origin")?, expect };
    Ok(server::verify_reporting(inputs.bytes("proof")?, &expected))
}

/// One connection's proofs in order (rule 364): each checked against the connection's nonce, origin and account and its frame's activation,
/// and its activation taken by the connection's record, which moves forward. Every proof but the last passes; the last's answer is the case's.
fn connection_proofs(inputs: In<'_>) -> Outcome {
    let server = server_input(inputs)?;
    let nonce = inputs.array_of::<{ server::NONCE_LEN }>("nonce")?;
    let account = inputs.array_of::<32>("account")?;
    let proofs = inputs.items("proofs")?;
    let mut forward = server::Forward::default();
    let mut answer = Err(misuse("a case with no proof"));
    for (at, item) in proofs.iter().enumerate() {
        let expect = Expect::Connection { activation: item.bytes("activation")?, account: &account };
        let expected = Expected { env: inputs.text("env")?, server: server.as_ref(), nonce: &nonce, origin: inputs.text("origin")?, expect };
        let checked = server::prove_activation(item.bytes("proof")?, &expected).and_then(|(_, proven)| forward.take(proven.id()).map(|()| *proven.id()));
        if at.checked_add(1) == Some(proofs.len()) {
            answer = Ok(checked?);
        } else if checked.is_err() {
            return Err(misuse("only a case's last proof may be refused"));
        }
    }
    Out::new().bytes("aud", &answer?).done()
}

/// A refused proof's code and what rule 364 lets the refusal report; a proof that passes has no refusal, and no case asks for one.
fn refusal(inputs: In<'_>) -> Outcome {
    let Err(refusal) = checked(inputs)? else {
        return Err(misuse("the proof passes, so it has no refusal"));
    };
    let out = Out::new().text("code", refusal.code.as_str());
    match refusal.reported {
        Reported::Code => out,
        Reported::Fingerprint(fingerprint) => out.text("fingerprint", &fingerprint),
        Reported::Origin(origin) => out.text("origin", &origin),
    }
    .done()
}

fn verify(inputs: In<'_>) -> Outcome {
    let verified = checked(inputs)?.map_err(|refusal| refusal.code)?;
    Out::new()
        .bytes("server", &verified.server)
        .bytes("identity", &verified.identity)
        .text("fingerprint", &server::fingerprint_of(&verified.server)?)
        .text("env", &verified.env)
        .text("origin", &verified.origin)
        .text("connect", &verified.connect)
        .text("api", &verified.api)
        .text("release", &verified.release)
        .text("apiVersion", &verified.api_version)
        .text("code", &verified.code)
        .tree("proves", Tree::Bool(verified.proves))
        .done()
}

fn optional_bytes_tree(bytes: Option<&[u8]>) -> Tree {
    bytes.map_or(Tree::Null, |bytes| Tree::Bytes(bytes.to_vec()))
}

fn open_kept(inputs: In<'_>) -> Outcome {
    let device = PlatformDevice::read_kept(inputs.bytes("record")?, server_input(inputs)?.as_ref())?;
    let binding = device.root().binding();
    let marker = device.marker().map_or(Tree::Null, |marker| {
        Tree::Text(alloc::string::String::from(match marker {
            crate::object::Marker::Soft => "soft",
            crate::object::Marker::Dev => "dev",
        }))
    });
    Out::new()
        .bytes("id", device.id())
        .tree("server", optional_bytes_tree(binding.map(|binding| binding.server.as_slice())))
        .tree("account", optional_bytes_tree(binding.and_then(|binding| binding.account.as_ref()).map(<[u8; 32]>::as_slice)))
        .tree("proven", Tree::Bool(binding.is_some_and(|binding| binding.proven)))
        .tree("marker", marker)
        .done()
}

/// A device's binding as its kept record gives it (rule 367): an instance with no server binds nothing and marks nothing. `marked` is a
/// record read carrying the mark; with `unsealed`, the core marked the device since its record was last sealed (rule 369).
fn bind(mut root: Root, inputs: In<'_>, account: Option<[u8; 32]>) -> Result<Root, Failure> {
    let marked = inputs.boolean("marked")?;
    let unsealed = inputs.has("unsealed") && inputs.boolean("unsealed")?;
    root.set_binding(server_input(inputs)?.map(|server| Binding { server, account, proven: marked && !unsealed }));
    root.note_sealed();
    if unsealed {
        root.mark();
    }
    Ok(root)
}

/// A case's proven activation: its activation key object and account, as a passing connection proof gives them.
fn proven_input(inputs: In<'_>) -> Result<Option<Proven>, Failure> {
    if !inputs.has("proven") {
        return Ok(None);
    }
    let proven = inputs.object("proven")?;
    Ok(Some(Proven::from_parts(proven.bytes("activation")?, &proven.array_of::<32>("account")?)?))
}

/// Rule 369 on the members of an object a device signs, for a device bound to the case's server, marked or not.
fn name_activation(inputs: In<'_>) -> Outcome {
    let kind = ObjectType::from_name(inputs.text("type")?).ok_or_else(|| misuse("an unknown type"))?;
    let Tree::Map(members) = inputs.get("members")? else {
        return Err(misuse("members is a map"));
    };
    let members = to_map(members).ok_or_else(|| misuse("members holds a value of no type"))?;
    // Naming reads no key of the device, only its binding: any ARK stands for one.
    let root = bind(Root::from_ark(Ark::from_secret(Secret::copy_from(&[0x11; 32])?)), inputs, None)?;
    let named = server::naming(kind, members, &root, proven_input(inputs)?.as_ref())?;
    Out::new().tree("members", from_value(&Value::Map(named))).done()
}

fn seal_intent_keys(inputs: In<'_>) -> Outcome {
    let account = if matches!(inputs.get("account")?, Tree::Null) { None } else { Some(inputs.array_of::<32>("account")?) };
    let root = bind(Root::from_ark(Ark::from_secret(Secret::copy_from(inputs.bytes("ark")?)?)), inputs, account)?;
    let proven = proven_input(inputs)?;
    let target = match &proven {
        Some(proven) => ActivationTarget::Proven(proven),
        None => ActivationTarget::Bytes(inputs.bytes("activation")?),
    };
    let tape: Vec<u8> = [inputs.bytes("file_key")?, inputs.bytes("ikm_e")?].concat();
    let sealed = root.seal_intent_keys_to(target, inputs.bytes("intent")?, &mut Tape(&tape, 0))?;
    Out::new().bytes("sealed", &sealed).done()
}
