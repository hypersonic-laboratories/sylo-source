//! A server's proof and an origin's normal form (crypto objects spec, rules 363 and 364), rule by rule with test keys. The shared vectors
//! run the same operations (`crypto/vectors/tests/core.rs`); these cases add the ones a vector file holds less readably, each check's order.

use alloc::string::String;
use alloc::vec::Vec;

use crate::cbor::{self, Map, Value};
use crate::chain::{Chain, Verifier};
use crate::dev::DevDevice;
use crate::ed25519::Seed;
use crate::error::Code;
use crate::keys::Activation;
use crate::object::{self, ObjectType};
use crate::server::{self, Expect, Expected, NONCE_LEN, Reported};
use crate::sign::{SigningKey, sign_map};
use crate::test_support::{Counter, T0, plans, sign_any_head};

const NONCE: [u8; NONCE_LEN] = [7; NONCE_LEN];
const ACCOUNT: [u8; 32] = [9; 32];
const ORIGIN: &str = "https://sylo.example.com";

/// `map` with `name` set to `value`, replacing any value it had.
fn set(map: &Map, name: &str, value: Value) -> Map {
    map.without(&[name]).with(name, value).unwrap()
}

fn seed(fill: u8) -> Seed {
    Seed::from_bytes(&[fill; 32]).unwrap()
}

fn members(kind: &str) -> Map {
    Map::new()
        .with("use", Value::text(kind))
        .unwrap()
        .with("env", Value::text("production"))
        .unwrap()
        .with("origin", Value::text(ORIGIN))
        .unwrap()
        .with("connect", Value::text("wss://sylo.example.com/connect"))
        .unwrap()
        .with("api", Value::text("https://sylo.example.com:8443"))
        .unwrap()
        .with("release", Value::text("2026.12.1"))
        .unwrap()
        .with("apiVersion", Value::text("1.71"))
        .unwrap()
        .with("code", Value::text("printed"))
        .unwrap()
        .with("nonce", Value::bytes(&NONCE))
        .unwrap()
}

fn connection_members(activation: &Activation) -> Map {
    members("connection").with("aud", Value::bytes(activation.id())).unwrap().with("account", Value::bytes(&ACCOUNT)).unwrap()
}

fn proof(members: &Map) -> Vec<u8> {
    server::make_proof(&seed(1), members, &mut Counter(0)).unwrap()
}

/// A body signed as rule 46 says, with no check of its members: what a server that breaks rule 363 would send.
fn signed_raw(body: &Map, by: &Seed) -> Vec<u8> {
    sign_map(SigningKey::Ed25519(by), body, &mut Counter(0)).unwrap()
}

fn body(members: &Map, by: &Seed) -> Map {
    members
        .clone()
        .with("v", Value::Int(1))
        .unwrap()
        .with("type", Value::text("server-proof"))
        .unwrap()
        .with("identity", Value::bytes(&by.public().unwrap()))
        .unwrap()
}

fn expected<'a>(server: Option<&'a [u8; 32]>, expect: Expect<'a>) -> Expected<'a> {
    Expected { env: "production", server, nonce: &NONCE, origin: ORIGIN, expect }
}

fn pinned() -> [u8; 32] {
    server::server_id(&seed(1).public().unwrap()).unwrap()
}

#[test]
fn an_address_is_read_into_an_origin_by_one_rule() {
    let normal = |address: &str| server::normalise_origin(address);
    for (address, origin) in [
        ("sylo.example.com", "https://sylo.example.com"),
        ("https://sylo.example.com", "https://sylo.example.com"),
        ("https://sylo.example.com/", "https://sylo.example.com"),
        ("https://sylo.example.com:443", "https://sylo.example.com"),
        ("sylo.example.com:443/", "https://sylo.example.com"),
        ("https://sylo.example.com:8443", "https://sylo.example.com:8443"),
        ("192.0.2.5", "https://192.0.2.5"),
        ("https://192.0.2.5:8443/", "https://192.0.2.5:8443"),
        ("0.0.0.0", "https://0.0.0.0"),
        ("[2001:db8::1]", "https://[2001:db8::1]"),
        ("https://[2001:db8::1]:8443", "https://[2001:db8::1]:8443"),
        ("[::]", "https://[::]"),
        ("[1:0:0:2::]", "https://[1:0:0:2::]"),
        ("[1:0:2:3:4:5:6:7]", "https://[1:0:2:3:4:5:6:7]"),
        // Names to fetch too: a hex-like label that isn't the last, a last label that is no number, and xn-- labels taken as written.
        ("0x7f.example.com", "https://0x7f.example.com"),
        ("sylo.0xg", "https://sylo.0xg"),
        ("xn--bcher-kva.example", "https://xn--bcher-kva.example"),
        ("xn--a.example", "https://xn--a.example"),
    ] {
        assert_eq!(normal(address).as_deref(), Ok(origin), "{address}");
        assert_eq!(normal(origin).as_deref(), Ok(origin), "an origin is its own normal form: {origin}");
    }
    let long = alloc::format!("https://{}.example.com", ["a"; 120].join("."));
    for address in [
        "",
        "http://sylo.example.com",
        "wss://sylo.example.com",
        "HTTPS://sylo.example.com",
        "https://Sylo.example.com",
        "https://sylo.example.com/path",
        "https://sylo.example.com//",
        "https://sylo.example.com?query",
        "https://sylo.example.com#fragment",
        "https://user@sylo.example.com",
        "https://user:pass@sylo.example.com",
        "https://sylo.example.com.",
        "https://localhost",
        "https://3232235777",
        "https://0x7f.0.0.1",
        "https://010.0.0.1",
        "https://192.0.2.256",
        "https://192.0.2",
        "https://[2001:DB8::1]",
        "https://[2001:0db8::1]",
        "https://[2001:db8:0:0:0:0:0:1]",
        "https://[1:0:0:2:0:0:0:3]",
        "https://[fe80::1%25eth0]",
        "https://[::ffff:192.0.2.1]",
        "https://[2001:db8::1",
        "https://sylo.example.com:0",
        "https://sylo.example.com:65536",
        "https://sylo.example.com:08443",
        "https://sylo.example.com:",
        long.as_str(),
        // Hosts that end in a number (the URL Standard's check), which fetch reads as IPv4: 1.2.3.4, 127.0.0.1, 1.0.0.4, 1.2.3.0, or refuses.
        "https://1.2.3.0x4",
        "https://0x7f.0x0.0x0.0x1",
        "https://1.0x4",
        "https://1.2.3.0x",
        "https://sylo.0x1f",
        "https://sylo.0X1F",
        "https://1.2.3.09",
        "https://1.2.3.4.5",
        // What fetch drops, decodes or maps before it reads a host.
        " sylo.example.com",
        "sylo.example.com ",
        "sylo .example.com",
        "sylo.exam\tple.com",
        "sylo.example.com\n",
        "sylo.exa\u{0}mple.com",
        "sylo.exa\u{7f}mple.com",
        "https://sylo.ex%61mple.com",
        "https://b\u{fc}cher.example",
        "https://sylo.example\u{3002}com",
        "https://sy\u{ad}lo.example.com",
    ] {
        assert_eq!(normal(address), Err(Code::InvalidObject), "{address}");
    }
}

#[test]
fn a_proof_holds_rule_363s_members() {
    let activation = Activation::generate(&mut Counter(5)).unwrap();
    for made in [proof(&members("server")), proof(&connection_members(&activation))] {
        object::decode(ObjectType::ServerProof, &made).unwrap();
    }
    let proves = members("server").with("ext", Value::Map(Map::new().with("proves", Value::Bool(true)).unwrap())).unwrap();
    proof(&proves);
    let refused = |members: &Map| server::make_proof(&seed(1), members, &mut Counter(0)).unwrap_err();
    let base = members("server");
    for (name, value) in [
        ("use", Value::text("http")),
        ("env", Value::text("local")),
        ("origin", Value::text("https://Sylo.example.com")),
        ("origin", Value::text("https://sylo.example.com:443")),
        ("origin", Value::text("https://sylo.example.com/")),
        ("connect", Value::text("wss://other.example.com/connect")),
        ("connect", Value::text("wss://sylo.example.com/")),
        ("connect", Value::text("https://sylo.example.com/connect")),
        ("connect", Value::text("wss://sylo.example.com:443/connect")),
        ("api", Value::text("https://other.example.com")),
        ("api", Value::text("https://sylo.example.com/api")),
        ("release", Value::text("")),
        ("release", Value::text(&"r".repeat(65))),
        ("release", Value::text("1.0\n")),
        ("apiVersion", Value::text("1")),
        ("apiVersion", Value::text("01.2")),
        ("apiVersion", Value::text("1.2.3")),
        ("code", Value::text("sms")),
        ("nonce", Value::bytes(&[0; 31])),
        ("ext", Value::Map(Map::new().with("proves", Value::Bool(false)).unwrap())),
        ("ext", Value::Map(Map::new())),
    ] {
        assert_eq!(refused(&set(&base, name, value)), Code::InvalidObject, "{name}");
    }
    assert_eq!(refused(&base.clone().with("unknown", Value::Int(1)).unwrap()), Code::InvalidObject);
    assert_eq!(refused(&base.without(&["code"])), Code::InvalidObject);
    assert_eq!(refused(&base.clone().with("aud", Value::bytes(activation.id())).unwrap()), Code::InvalidObject, "aud on a server proof");
    assert_eq!(refused(&connection_members(&activation).without(&["account"])), Code::InvalidObject);
    let critical = base.clone().with("ext", Value::Map(Map::new().with("!new", Value::Bool(true)).unwrap())).unwrap();
    assert_eq!(refused(&critical), Code::UnknownCriticalExtension);
    let huge = base.with("ext", Value::Map(Map::new().with("pad", Value::bytes(&[0; 4096])).unwrap())).unwrap();
    assert_eq!(refused(&huge), Code::TooLarge);
}

#[test]
fn a_proof_passes_with_a_pin_and_before_one() {
    let made = proof(&members("server"));
    let pin = pinned();
    for server in [None, Some(&pin)] {
        let verified = server::verify_proof(&made, &expected(server, Expect::Server)).unwrap();
        assert_eq!(verified.server, pin);
        assert_eq!(verified.identity, seed(1).public().unwrap());
        assert_eq!((verified.env.as_str(), verified.origin.as_str()), ("production", ORIGIN));
        assert_eq!((verified.connect.as_str(), verified.api.as_str()), ("wss://sylo.example.com/connect", "https://sylo.example.com:8443"));
        assert_eq!((verified.release.as_str(), verified.api_version.as_str(), verified.code.as_str()), ("2026.12.1", "1.71", "printed"));
        assert!(!verified.proves);
        assert_eq!(verified.aud, None);
    }
    let proves = proof(&members("server").with("ext", Value::Map(Map::new().with("proves", Value::Bool(true)).unwrap())).unwrap());
    assert!(server::verify_proof(&proves, &expected(Some(&pin), Expect::Server)).unwrap().proves);
}

#[test]
fn a_connection_proof_names_the_frames_activation_and_the_account() {
    let activation = Activation::generate(&mut Counter(5)).unwrap();
    let made = proof(&connection_members(&activation));
    let pin = pinned();
    let connection = Expect::Connection { activation: activation.key_object(), account: &ACCOUNT };
    assert_eq!(server::verify_proof(&made, &expected(Some(&pin), connection)).unwrap().aud, Some(*activation.id()));
    let other = Activation::generate(&mut Counter(6)).unwrap();
    let elsewhere = Expect::Connection { activation: other.key_object(), account: &ACCOUNT };
    assert_eq!(server::verify_proof(&made, &expected(Some(&pin), elsewhere)), Err(Code::WrongAudience));
    let another = Expect::Connection { activation: activation.key_object(), account: &[8; 32] };
    assert_eq!(server::verify_proof(&made, &expected(Some(&pin), another)), Err(Code::WrongAccount));
    // The frame's activation key object comes first, before anything of the proof is read.
    let broken = Expect::Connection { activation: &[0xa0], account: &ACCOUNT };
    assert_eq!(server::verify_proof(&[0xff], &expected(Some(&pin), broken)), Err(Code::UnsupportedVersion));
    assert_eq!(server::verify_proof(&made, &expected(Some(&pin), Expect::Server)), Err(Code::WrongUse));
    assert_eq!(server::verify_proof(&proof(&members("server")), &expected(Some(&pin), connection)), Err(Code::WrongUse));
}

#[test]
fn nothing_unauthenticated_is_acted_on_before_the_signature_and_the_pin() {
    let pin = pinned();
    let check = |proof: &[u8], server: Option<&[u8; 32]>| server::verify_proof(proof, &expected(server, Expect::Server));
    // Everything wrong at once, signed by another key: the pin is what's reported, never what the proof claims.
    let mut wrong = members("server");
    for (name, value) in [
        ("env", Value::text("staging")),
        ("nonce", Value::bytes(&[1; 32])),
        ("origin", Value::text("https://other.example.com")),
        ("connect", Value::text("wss://other.example.com/connect")),
        ("api", Value::text("https://other.example.com")),
    ] {
        wrong = set(&wrong, name, value);
    }
    let other = server::make_proof(&seed(2), &wrong, &mut Counter(0)).unwrap();
    assert_eq!(check(&other, Some(&pin)), Err(Code::ServerChanged));
    assert_eq!(check(&other, None), Err(Code::WrongEnv), "with no pin, the next check");
    // The pinned key, everything else wrong: each in its order.
    let by_pin = |members: &Map| check(&proof(members), Some(&pin));
    assert_eq!(by_pin(&wrong), Err(Code::WrongEnv));
    assert_eq!(by_pin(&set(&wrong, "env", Value::text("production"))), Err(Code::WrongChallenge));
    let fresh = set(&set(&wrong, "env", Value::text("production")), "nonce", Value::bytes(&NONCE));
    assert_eq!(by_pin(&fresh), Err(Code::WrongOrigin), "only a proof for this nonce reports another origin");
    // A byte changed in the signature, or in any member's value: the signature fails before anything the proof says is read.
    let made = proof(&members("server"));
    let decoded = object::decode(ObjectType::ServerProof, &made).unwrap();
    let mut sig = *decoded.signature().unwrap();
    sig[5] ^= 1;
    let resigned = cbor::encode(&Value::Map(Map::new().with("body", Value::bytes(&decoded.body)).unwrap().with("sig", Value::bytes(&sig)).unwrap())).unwrap();
    assert_eq!(check(&resigned, Some(&pin)), Err(Code::BadSignature));
    for (name, value) in [
        ("env", Value::text("staging")),
        ("nonce", Value::bytes(&[8; 32])),
        ("origin", Value::text("https://sylo.example.net")),
        ("release", Value::text("2026.12.2")),
        ("code", Value::text("email")),
    ] {
        let mut tampered = set(&body(&members("server"), &seed(1)), name, value);
        if name == "origin" {
            tampered = set(&set(&tampered, "connect", Value::text("wss://sylo.example.net/connect")), "api", Value::text("https://sylo.example.net"));
        }
        let body_bytes = cbor::encode(&Value::Map(tampered)).unwrap();
        let swapped = cbor::encode(&Value::Map(
            Map::new().with("body", Value::bytes(&body_bytes)).unwrap().with("sig", Value::bytes(&decoded.signature().unwrap()[..])).unwrap(),
        ))
        .unwrap();
        assert_eq!(check(&swapped, Some(&pin)), Err(Code::BadSignature), "{name}");
    }
    // An identity that is no key: refused before its signature is tried.
    let weak = set(&body(&members("server"), &seed(1)), "identity", Value::bytes(&[0; 32]));
    assert_eq!(check(&signed_raw(&weak, &seed(1)), None), Err(Code::InvalidKey));
}

/// `members` with the origin, `connect` and `api` at another host, as a server that moved says.
fn moved_to(members: &Map) -> Map {
    let moved = set(members, "origin", Value::text("https://new.example.com"));
    set(&set(&moved, "connect", Value::text("wss://new.example.com/connect")), "api", Value::text("https://new.example.com"))
}

#[test]
fn a_refusal_reports_only_what_the_signature_the_pin_and_the_nonce_vouch_for() {
    let pin = pinned();
    let other_pin = server::server_id(&seed(2).public().unwrap()).unwrap();
    let report =
        |made: &[u8], expected: &Expected<'_>| server::verify_reporting(made, expected).map(|_| ()).map_err(|refusal| (refusal.code, refusal.reported));
    let moved = moved_to(&members("server"));
    // Another key's proof, consistent under it: its fingerprint, even when it also names another origin; never that origin.
    let fingerprint = Reported::Fingerprint(server::fingerprint_of(&other_pin).unwrap());
    let by_other = server::make_proof(&seed(2), &moved, &mut Counter(0)).unwrap();
    assert_eq!(report(&by_other, &expected(Some(&pin), Expect::Server)), Err((Code::ServerChanged, fingerprint)));
    // A changed signature fails before the key is compared: no fingerprint.
    let decoded = object::decode(ObjectType::ServerProof, &by_other).unwrap();
    let mut sig = *decoded.signature().unwrap();
    sig[5] ^= 1;
    let broken = cbor::encode(&Value::Map(Map::new().with("body", Value::bytes(&decoded.body)).unwrap().with("sig", Value::bytes(&sig)).unwrap())).unwrap();
    assert_eq!(report(&broken, &expected(Some(&pin), Expect::Server)), Err((Code::BadSignature, Reported::Code)));
    // The pinned key's proof for the kept nonce naming another origin: that origin. Before a pin, or for another nonce, the code alone.
    let new_origin = Reported::Origin(String::from("https://new.example.com"));
    assert_eq!(report(&proof(&moved), &expected(Some(&pin), Expect::Server)), Err((Code::WrongOrigin, new_origin)));
    assert_eq!(report(&proof(&moved), &expected(None, Expect::Server)), Err((Code::WrongOrigin, Reported::Code)));
    let replayed = proof(&set(&moved, "nonce", Value::bytes(&[1; 32])));
    assert_eq!(report(&replayed, &expected(Some(&pin), Expect::Server)), Err((Code::WrongChallenge, Reported::Code)));
    let elsewhere = proof(&set(&moved, "env", Value::text("staging")));
    assert_eq!(report(&elsewhere, &expected(Some(&pin), Expect::Server)), Err((Code::WrongEnv, Reported::Code)));
    // A connection's proof reports nothing beside its code.
    let activation = Activation::generate(&mut Counter(4)).unwrap();
    let connection = Expect::Connection { activation: activation.key_object(), account: &ACCOUNT };
    let joined = moved_to(&connection_members(&activation));
    assert_eq!(report(&proof(&joined), &expected(Some(&pin), connection)), Err((Code::WrongOrigin, Reported::Code)));
    let by_other_joined = server::make_proof(&seed(2), &connection_members(&activation), &mut Counter(0)).unwrap();
    assert_eq!(report(&by_other_joined, &expected(Some(&pin), connection)), Err((Code::ServerChanged, Reported::Code)));
    // A passing proof, and the plain check's codes, are as before.
    assert!(report(&proof(&members("server")), &expected(Some(&pin), Expect::Server)).is_ok());
    assert_eq!(server::verify_proof(&by_other, &expected(Some(&pin), Expect::Server)), Err(Code::ServerChanged));
}

#[test]
fn the_nonce_and_origin_are_compared_byte_for_byte() {
    let pin = pinned();
    let made = proof(&members("server"));
    let near = Expected { origin: "https://sylo.example.com:443", ..expected(Some(&pin), Expect::Server) };
    assert_eq!(server::verify_proof(&made, &near), Err(Code::WrongOrigin));
    let nonce = [6; 32];
    let other = Expected { nonce: &nonce, ..expected(Some(&pin), Expect::Server) };
    assert_eq!(server::verify_proof(&made, &other), Err(Code::WrongChallenge));
    let staging = Expected { env: "staging", ..expected(Some(&pin), Expect::Server) };
    assert_eq!(server::verify_proof(&made, &staging), Err(Code::WrongEnv));
}

#[test]
fn a_fingerprint_is_twenty_symbols_of_the_pairing_alphabet_in_four_groups() {
    let (server, text) = server::fingerprint(&seed(1).public().unwrap()).unwrap();
    assert_eq!(server, pinned());
    assert_eq!(text.len(), 23);
    let groups: Vec<&str> = text.split('-').collect();
    assert_eq!(groups.len(), 4);
    assert!(groups.iter().all(|group| group.len() == 5 && group.bytes().all(|byte| crate::pair::ALPHABET.contains(&byte))));
    // The arithmetic by hand: an id whose first 16 bytes are zero is all `2`; one of 30 in its sixteenth byte ends in `Z`; 31 there ends in `32`.
    let mut id = [0u8; 32];
    assert_eq!(server::fingerprint_of(&id).unwrap(), "22222-22222-22222-22222");
    id[15] = 30;
    assert_eq!(server::fingerprint_of(&id).unwrap(), "22222-22222-22222-2222Z");
    id[15] = 31;
    assert_eq!(server::fingerprint_of(&id).unwrap(), "22222-22222-22222-22232");
    // All ones: 2^128 - 1 mod 31^20 in base 31, worked out apart from the core.
    assert_eq!(server::fingerprint_of(&[0xff; 32]).unwrap(), "ZM585-JJ38Q-RUAXW-S3NG9");
    // The last 16 bytes of the id play no part.
    let mut tail = [0u8; 32];
    tail[31] = 1;
    assert_eq!(server::fingerprint_of(&tail).unwrap(), "22222-22222-22222-22222");
    assert_eq!(server::fingerprint(&[0; 32]), Err(Code::InvalidKey));
    assert_eq!(server::fingerprint(&[1; 31]), Err(Code::InvalidKey));
}

const SERVER: [u8; 32] = [0x5e; 32];
const OTHER_SERVER: [u8; 32] = [0x0e; 32];

/// A dev device whose root is bound to `server`, as an instance with that server binds every device it keeps, and its genesis.
fn bound_device(server: Option<&[u8; 32]>, seed: u64) -> (DevDevice, Vec<u8>) {
    let random = &mut Counter(seed);
    let mut device = DevDevice::generate(random).unwrap();
    device.root_mut().bind(server).unwrap();
    let genesis = device.genesis(T0, &plans(), random).unwrap();
    (device, genesis)
}

fn ext_server(head: &[u8]) -> Option<Vec<u8>> {
    let decoded = object::decode(ObjectType::Bundle, head).unwrap();
    decoded.map.get("ext").and_then(Value::as_map).and_then(|ext| ext.get("!server")).and_then(Value::as_bytes).map(<[u8]>::to_vec)
}

/// The members of the head after the chain's last, with the same devices and epochs and `ext` as given (no carry-on of the chain's).
fn bare_next(chain: &Chain, ext: Option<Map>, at: u64) -> Map {
    let last = chain.last();
    let members = chain.next_members(&last.devices, &last.scopes, Map::new(), at).unwrap().without(&["ext"]);
    match ext {
        Some(ext) => members.with("ext", Value::Map(ext)).unwrap(),
        None => members,
    }
}

/// A head of any members signed with the device's identity key and not decoded first: what a server breaking rule 367 would send.
fn raw_head(device: &DevDevice, members: &Map) -> Vec<u8> {
    let body = members.clone().with("v", Value::Int(1)).unwrap().with("type", Value::text("bundle")).unwrap();
    signed_raw(&body, &device.identity().unwrap())
}

fn server_ext(server: &[u8; 32]) -> Map {
    Map::new().with("!server", Value::bytes(server)).unwrap()
}

#[test]
fn a_head_names_its_server_from_the_genesis_on_and_never_beside_a_home() {
    let (device, genesis) = bound_device(Some(&SERVER), 40);
    assert_eq!(ext_server(&genesis).as_deref(), Some(&SERVER[..]), "the core writes the server into the genesis");
    let chain = Chain::verify_for(&[&genesis], Verifier::Development, Some(&SERVER), None).unwrap();
    assert_eq!(chain.server(), Some(&SERVER));
    // A `!server` of another size, or beside `!home`, is no head of rule 48.
    let short = Map::new().with("!server", Value::bytes(&[1; 31])).unwrap();
    assert_eq!(object::decode(ObjectType::Bundle, &raw_head(&device, &bare_next(&chain, Some(short), T0 + 1))), Err(Code::InvalidObject));
    let home = Map::new().with("device", Value::bytes(device.id())).unwrap();
    let both = server_ext(&SERVER).with("!home", Value::Map(home)).unwrap();
    assert_eq!(object::decode(ObjectType::Bundle, &raw_head(&device, &bare_next(&chain, Some(both), T0 + 1))), Err(Code::InvalidObject));
    // Allowed on the genesis, unlike `!home`: the core wrote one above, and it decodes.
    assert!(object::decode(ObjectType::Bundle, &genesis).is_ok());
}

#[test]
fn every_head_carries_the_geneses_server_or_none_does() {
    let random = &mut Counter(42);
    let (device, genesis) = bound_device(Some(&SERVER), 43);
    let chain = Chain::verify_for(&[&genesis], Verifier::Development, Some(&SERVER), None).unwrap();
    let carried = device.sign_head(&chain.next_members(&chain.last().devices, &chain.last().scopes, Map::new(), T0 + 1).unwrap(), random).unwrap();
    assert_eq!(ext_server(&carried).as_deref(), Some(&SERVER[..]), "next_members carries the server on");
    let mut extended = chain.clone();
    extended.extend(&carried).unwrap();
    // A head that drops it, or names another: step 15.
    for ext in [None, Some(server_ext(&OTHER_SERVER))] {
        let head = sign_any_head(&device, &bare_next(&chain, ext, T0 + 1), random);
        assert_eq!(chain.clone().extend(&head), Err(Code::ServerMoved));
        assert_eq!(Chain::verify_for(&[genesis.clone(), head], Verifier::Development, Some(&SERVER), None).err(), Some(Code::ServerMoved));
    }
    // A chain with none takes no head that adds one.
    let (plain, plain_genesis) = bound_device(None, 44);
    assert_eq!(ext_server(&plain_genesis), None, "an instance with no server writes none");
    let plain_chain = Chain::verify(&[&plain_genesis], Verifier::Development, None).unwrap();
    let added = sign_any_head(&plain, &bare_next(&plain_chain, Some(server_ext(&SERVER)), T0 + 1), random);
    assert_eq!(plain_chain.clone().extend(&added), Err(Code::ServerMoved));
}

#[test]
fn a_verifier_takes_only_chains_of_its_own_server() {
    let (_, genesis) = bound_device(Some(&SERVER), 45);
    let (_, plain) = bound_device(None, 46);
    assert!(Chain::verify_for(&[&genesis], Verifier::Development, Some(&SERVER), None).is_ok());
    assert_eq!(Chain::verify_for(&[&genesis], Verifier::Development, Some(&OTHER_SERVER), None).err(), Some(Code::WrongServer));
    assert_eq!(Chain::verify_for(&[&plain], Verifier::Development, Some(&SERVER), None).err(), Some(Code::WrongServer));
    // A verifier with no server, which is every verifier of Sylo's own deployments, refuses a chain that names one.
    assert_eq!(Chain::verify(&[&genesis], Verifier::Development, None).err(), Some(Code::WrongServer));
    assert!(Chain::verify(&[&plain], Verifier::Development, None).is_ok());
    // Before any pin: a chain of another server with a pin of another account is `wrong_server`, not `wrong_account`.
    let pin = crate::chain::Pin { account: [3; 32], head: None };
    assert_eq!(Chain::verify_for(&[&genesis], Verifier::Development, Some(&OTHER_SERVER), Some(&pin)).err(), Some(Code::WrongServer));
    assert_eq!(Chain::verify_for(&[&genesis], Verifier::Development, Some(&SERVER), Some(&pin)).err(), Some(Code::WrongAccount));
}

#[test]
fn the_core_writes_the_server_over_what_the_members_say() {
    let random = &mut Counter(47);
    let (device, genesis) = bound_device(Some(&SERVER), 48);
    let chain = Chain::verify_for(&[&genesis], Verifier::Development, Some(&SERVER), None).unwrap();
    let mut members = bare_next(&chain, Some(server_ext(&OTHER_SERVER)), T0 + 1);
    members = members.without(&["devices"]).with("devices", Value::Array(Vec::from([device.device_entry().unwrap()]))).unwrap();
    let head = device.sign_head(&members, random).unwrap();
    assert_eq!(ext_server(&head).as_deref(), Some(&SERVER[..]), "the instance's server, not the caller's");
    let without = device
        .sign_head(
            &bare_next(&chain, None, T0 + 2).without(&["devices"]).with("devices", Value::Array(Vec::from([device.device_entry().unwrap()]))).unwrap(),
            random,
        )
        .unwrap();
    assert_eq!(ext_server(&without).as_deref(), Some(&SERVER[..]), "and where they said none");
    // An instance with no server signs no head that names one.
    let (plain, plain_genesis) = bound_device(None, 49);
    let plain_chain = Chain::verify(&[&plain_genesis], Verifier::Development, None).unwrap();
    let named = bare_next(&plain_chain, Some(server_ext(&SERVER)), T0 + 1);
    assert_eq!(plain.sign_head(&named, random), Err(Code::WrongServer));
    // A root is bound once: to one server, never to another or back to none.
    let mut root = crate::root::Root::generate(random).unwrap();
    root.bind(Some(&SERVER)).unwrap();
    root.bind(Some(&SERVER)).unwrap();
    assert_eq!(root.bind(Some(&OTHER_SERVER)), Err(Code::WrongServer));
    assert_eq!(root.bind(None), Err(Code::WrongServer));
    root.bind_account(&[1; 32]).unwrap();
    assert_eq!(root.bind_account(&[2; 32]), Err(Code::WrongAccount));
    let mut unbound = crate::root::Root::generate(random).unwrap();
    unbound.bind_account(&[1; 32]).unwrap();
    unbound.mark();
    assert!(unbound.binding().is_none() && !unbound.marked(), "an unbound root keeps no account and takes no mark");
}

/// A session intent the device signs for `aud`, of `account`.
fn session(device: &DevDevice, chain: &Chain, account: &[u8; 32], aud: &[u8; 32]) -> Vec<u8> {
    let scopes = Value::Array(Vec::from([crate::check::ScopeEpoch { scope: String::from("core"), epoch: 1 }.to_value().unwrap()]));
    let members = Map::new()
        .with("kind", Value::text("session"))
        .unwrap()
        .with("account", Value::bytes(account))
        .unwrap()
        .with("bundle", Value::bytes(&chain.head().unwrap()))
        .unwrap()
        .with("scopes", scopes)
        .unwrap()
        .with("nbf", Value::Int(i64::try_from(T0).unwrap()))
        .unwrap()
        .with("exp", Value::Int(i64::try_from(T0 + 3_600_000).unwrap()))
        .unwrap()
        .with("nonce", Value::bytes(&[4; 16]))
        .unwrap()
        .with("reads", Value::Int(10))
        .unwrap()
        .with("aud", Value::bytes(aud))
        .unwrap();
    device.sign(ObjectType::Intent, &members, object::Role::Passcode, &mut Counter(60)).unwrap()
}

#[test]
fn a_bound_or_marked_device_seals_intent_keys_only_as_rules_367_and_369_allow() {
    use crate::server::ActivationTarget;
    let random = &mut Counter(61);
    let activation = Activation::generate(random).unwrap();
    let (mut device, genesis) = bound_device(Some(&SERVER), 62);
    let chain = Chain::verify_for(&[&genesis], Verifier::Development, Some(&SERVER), None).unwrap();
    let intent = session(&device, &chain, chain.account(), activation.id());
    let raw = ActivationTarget::Bytes(activation.key_object());
    // A bound device in no chain yet seals nothing; once it is, only for its own account.
    assert_eq!(device.root().seal_intent_keys_to(raw, &intent, random), Err(Code::WrongAccount));
    device.root_mut().bind_account(chain.account()).unwrap();
    assert!(device.root().seal_intent_keys_to(raw, &intent, random).is_ok());
    let foreign = session(&device, &chain, &[7; 32], activation.id());
    assert_eq!(device.root().seal_intent_keys_to(raw, &foreign, random), Err(Code::WrongAccount));
    // Marked: nothing until its record is sealed with the mark; then bytes are refused, a proven activation of the account is taken.
    device.root_mut().mark();
    assert_eq!(device.root().seal_intent_keys_to(raw, &intent, random), Err(Code::RecordUnsealed));
    device.export().unwrap();
    assert_eq!(device.root().seal_intent_keys_to(raw, &intent, random), Err(Code::UnprovenActivation));
    let proven = server::Proven::from_parts(activation.key_object(), chain.account()).unwrap();
    assert!(device.root().seal_intent_keys_to(ActivationTarget::Proven(&proven), &intent, random).is_ok());
    let other_account = server::Proven::from_parts(activation.key_object(), &[7; 32]).unwrap();
    assert_eq!(device.root().seal_intent_keys_to(ActivationTarget::Proven(&other_account), &intent, random), Err(Code::WrongAccount));
    let other = Activation::generate(random).unwrap();
    let elsewhere = server::Proven::from_parts(other.key_object(), chain.account()).unwrap();
    assert_eq!(device.root().seal_intent_keys_to(ActivationTarget::Proven(&elsewhere), &intent, random), Err(Code::WrongAudience));
    // Rule 48 first: a broken intent is refused for itself, before the mark is looked at.
    assert_eq!(device.root().seal_intent_keys_to(raw, &[0xa0], random), Err(Code::InvalidObject));
    // An unbound device makes none of these checks, as before: any account, raw bytes.
    let (plain, plain_genesis) = bound_device(None, 63);
    let plain_chain = Chain::verify(&[&plain_genesis], Verifier::Development, None).unwrap();
    let anyone = session(&plain, &plain_chain, &[7; 32], activation.id());
    assert!(plain.root().seal_intent_keys(activation.key_object(), &anyone, random).is_ok());
}

#[test]
fn a_connections_record_of_its_activations_moves_forward_and_stays_bounded() {
    let mut forward = server::Forward::default();
    let id = |n: usize| {
        let mut id = [0u8; 32];
        id[..8].copy_from_slice(&u64::try_from(n).unwrap().to_be_bytes());
        id
    };
    for n in 0..server::CONNECTION_ACTIVATIONS {
        assert_eq!(forward.take(&id(n)), Ok(()), "{n}");
    }
    let last = server::CONNECTION_ACTIVATIONS - 1;
    assert_eq!(forward.take(&id(last)), Ok(()), "the latest again");
    assert_eq!(forward.take(&id(0)), Err(Code::SupersededActivation), "never forgotten, so never taken again");
    assert_eq!(forward.take(&id(last + 1)), Err(Code::TooLarge), "a new one past the bound: a new connection");
    assert_eq!(forward.take(&id(0)), Err(Code::SupersededActivation), "nothing was evicted for it: the oldest is still refused");
    assert_eq!(forward.take(&id(last)), Ok(()), "and the latest stays");
}

#[test]
fn a_device_the_core_marks_seals_and_names_no_activation_until_its_record_is_sealed_again() {
    let random = &mut Counter(70);
    let activation = Activation::generate(random).unwrap();
    let (mut device, genesis) = bound_device(Some(&SERVER), 71);
    let chain = Chain::verify_for(&[&genesis], Verifier::Development, Some(&SERVER), None).unwrap();
    device.root_mut().bind_account(chain.account()).unwrap();
    let intent = session(&device, &chain, chain.account(), activation.id());
    let proven = server::Proven::from_parts(activation.key_object(), chain.account()).unwrap();
    let seal = |device: &DevDevice| device.root().seal_intent_keys_to(server::ActivationTarget::Proven(&proven), &intent, &mut Counter(72)).map(|_| ());
    let name = |device: &DevDevice| server::naming(ObjectType::Intent, Map::new().with("kind", Value::text("session")).unwrap(), device.root(), Some(&proven));
    assert!(!device.root().unsealed_mark() && seal(&device).is_ok(), "unmarked, as before");
    device.root_mut().mark();
    assert!(device.root().unsealed_mark());
    assert_eq!(seal(&device), Err(Code::RecordUnsealed));
    assert_eq!(name(&device).map(|_| ()), Err(Code::RecordUnsealed));
    // A name-free object is signed whatever the mark: only what names an activation waits.
    assert!(server::naming(ObjectType::Intent, Map::new().with("kind", Value::text("routine")).unwrap(), device.root(), None).is_ok());
    let file = device.export().unwrap();
    assert!(!device.root().unsealed_mark() && seal(&device).is_ok() && name(&device).is_ok());
    device.root_mut().mark();
    assert!(!device.root().unsealed_mark(), "marked once, for good: a second mark asks nothing more");
    // Read back from a record that carries the mark, it is kept already; a copy for another device of the phone has no record yet.
    let reopened = DevDevice::import_for(&file, Some(&SERVER)).unwrap();
    assert!(reopened.root().marked() && !reopened.root().unsealed_mark());
    assert!(reopened.root().copy().unwrap().unsealed_mark());
}

#[test]
fn a_proven_activation_is_named_where_the_members_leave_it_out_and_checked_where_they_give_one() {
    let random = &mut Counter(64);
    let activation = Activation::generate(random).unwrap();
    let proven = server::Proven::from_parts(activation.key_object(), &ACCOUNT).unwrap();
    let session = Map::new().with("kind", Value::text("session")).unwrap().with("account", Value::bytes(&ACCOUNT)).unwrap();
    let named = server::naming_proven(ObjectType::Intent, &session, &proven).unwrap();
    assert_eq!(named.get("aud").and_then(Value::as_bytes), Some(&activation.id()[..]));
    assert_eq!(server::naming_proven(ObjectType::Intent, &named, &proven).unwrap(), named);
    let other = set(&session, "aud", Value::bytes(&[1; 32]));
    assert_eq!(server::naming_proven(ObjectType::Intent, &other, &proven), Err(Code::WrongAudience));
    assert_eq!(server::naming_proven(ObjectType::Intent, &set(&session, "account", Value::bytes(&[2; 32])), &proven), Err(Code::WrongAccount));
    let routine = set(&session, "kind", Value::text("routine"));
    assert_eq!(server::activation_member(ObjectType::Intent, &routine), None, "a routine names no activation");
    assert_eq!(server::activation_member(ObjectType::LockOpen, &Map::new()), Some("activation"));
    assert_eq!(server::activation_member(ObjectType::Approval, &Map::new()), None);
}
