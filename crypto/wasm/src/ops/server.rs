//! A server a person runs for themselves (crypto objects spec, rules 363 to 369): the nonces the core draws and keeps for the proofs it
//! checks, the check itself, and the proven activations a connection's proofs give, which a marked device seals to and never to bytes.

use sylo_crypto_core::Code;
use sylo_crypto_core::cbor::{Map, Value};
use sylo_crypto_core::object::ObjectType;
use sylo_crypto_core::random::Random;
use sylo_crypto_core::root::Root;
use sylo_crypto_core::server::{self, Expect, Expected, NONCE_LEN, Proven, Refusal, Reported, Verified};

use super::{Args, Fault, Object, State, misuse, results, unknown};
use crate::tape::Tape;

/// A nonce the core drew for one proof asked over HTTP, with the origin the device dials, normalised (rule 364): it serves one check,
/// passing or not, and no caller ever chooses it.
#[derive(Debug)]
pub(crate) struct Challenge {
    nonce: [u8; NONCE_LEN],
    origin: String,
}

/// A connection's nonce (rule 364), kept until the connection closes, with the origin it was opened to and the account it is for.
#[derive(Debug)]
pub(crate) struct Connection {
    nonce: [u8; NONCE_LEN],
    origin: String,
    account: [u8; 32],
    // What its proofs have proven, which only move forward (rule 364).
    forward: server::Forward,
}

impl Connection {
    /// The activation its proofs proved last (rule 364).
    pub(crate) fn latest(&self) -> Option<&[u8; 32]> {
        self.forward.latest()
    }
}

/// A proven activation (rule 369) and the handle of the connection whose proof gave it: it lives no longer than that connection.
#[derive(Debug)]
pub(crate) struct ProvenAt {
    pub(crate) proven: Proven,
    pub(crate) connection: u32,
}

fn nonce(random: &mut dyn Random) -> Result<[u8; NONCE_LEN], Fault> {
    let mut nonce = [0u8; NONCE_LEN];
    random.fill(&mut nonce)?;
    Ok(nonce)
}

pub(super) fn dispatch(operation: &str, args: Args<'_>, state: &mut State, random: &mut dyn Random) -> Result<Tape, Fault> {
    match operation {
        "server_proof.challenge" => {
            let origin = server::normalise_origin(args.text("origin")?)?;
            let nonce = nonce(random)?;
            let handle = state.keep(Object::ServerChallenge(Box::new(Challenge { nonce, origin: origin.clone() })))?;
            Ok(results([("handle", handle), ("nonce", Tape::bytes(&nonce)), ("origin", Tape::Text(origin))]))
        }
        "server_proof.connection" => {
            let origin = server::normalise_origin(args.text("origin")?)?;
            let account = *args.array_of::<32>("account")?;
            let nonce = nonce(random)?;
            let handle = state.keep(Object::ServerConnection(Box::new(Connection { nonce, origin, account, forward: server::Forward::default() })))?;
            Ok(results([("handle", handle), ("nonce", Tape::bytes(&nonce))]))
        }
        "server_proof.verify" => verify(args, state),
        "server.normalise" => Ok(results([("origin", Tape::Text(server::normalise_origin(args.text("address")?)?))])),
        "server.fingerprint" => {
            let (id, fingerprint) = server::fingerprint(args.bytes("identity")?)?;
            Ok(results([("server", Tape::bytes(&id)), ("fingerprint", Tape::Text(fingerprint))]))
        }
        "server_key.create" => {
            let key = server::create_server_key(random)?;
            let (id, fingerprint) = server::fingerprint(&key.identity)?;
            Ok(results([
                ("secret", Tape::bytes(key.secret.expose())),
                ("identity", Tape::bytes(&key.identity)),
                ("server", Tape::bytes(&id)),
                ("fingerprint", Tape::Text(fingerprint)),
            ]))
        }
        "server_key.import" => {
            let key = server::ServerKey::from_bytes(args.bytes("secret")?).map_err(|_| misuse("a server key is 32 bytes"))?;
            Ok(results([("handle", state.keep(Object::ServerKey(Box::new(key)))?)]))
        }
        "server_key.public" => {
            let key = state.server_key(args.handle("handle")?)?;
            Ok(results([
                ("identity", Tape::bytes(key.identity())),
                ("server", Tape::bytes(key.id())),
                ("fingerprint", Tape::Text(server::fingerprint_of(key.id())?)),
            ]))
        }
        "server_key.prove" => prove(args, state, random),
        _ => Err(unknown(operation)),
    }
}

/// A server proof for the nonce a device sent (rule 363), signed by the server's key in the instance's own environment, on an instance whose
/// server is that key's id (rule 368): a key never signs for another server's instance.
fn prove(args: Args<'_>, state: &State, random: &mut dyn Random) -> Result<Tape, Fault> {
    let key = state.server_key(args.handle("handle")?)?;
    if state.server() != Some(key.id()) {
        return Err(misuse("a server key signs proofs only on its own server's instance: `instance.init` takes its id as `server`"));
    }
    let kind = server::Use::from_name(args.text("use")?).ok_or_else(|| misuse("use is server or connection"))?;
    let mut members = Map::new()
        .with("use", Value::text(kind.name()))?
        .with("origin", Value::text(args.text("origin")?))?
        .with("connect", Value::text(args.text("connect")?))?
        .with("api", Value::text(args.text("api")?))?
        .with("release", Value::text(args.text("release")?))?
        .with("apiVersion", Value::text(args.text("apiVersion")?))?
        .with("code", Value::text(args.text("code")?))?
        .with("nonce", Value::bytes(args.array_of::<NONCE_LEN>("nonce")?))?;
    match kind {
        server::Use::Connection => {
            members = members.with("aud", Value::bytes(args.array_of::<32>("aud")?))?.with("account", Value::bytes(args.array_of::<32>("account")?))?;
        }
        server::Use::Server if args.present("aud") || args.present("account") => {
            return Err(misuse("a server proof asked over HTTP names no activation and no account"));
        }
        server::Use::Server => {}
    }
    if args.present("proves") && args.boolean("proves")? {
        members = members.with("ext", Value::Map(Map::new().with(server::PROVES, Value::Bool(true))?))?;
    }
    Ok(results([("proof", Tape::Bytes(key.prove(&members, state.environment()?, random)?))]))
}

/// Checks a server proof against what the core kept (rule 364): a challenge's, which the check spends whatever its outcome, or a
/// connection's, whose passing proof gives a proven activation behind a handle (rule 369).
fn verify(args: Args<'_>, state: &mut State) -> Result<Tape, Fault> {
    let proof = args.bytes("proof")?;
    match (args.present("challenge"), args.present("connection")) {
        (true, false) => {
            let challenge = state.take_challenge(args.handle("challenge")?)?;
            let expected =
                Expected { env: state.environment()?, server: state.server(), nonce: &challenge.nonce, origin: &challenge.origin, expect: Expect::Server };
            let verified = server::verify_reporting(proof, &expected).map_err(reported)?;
            let marked = state.passed_server_proof(&verified);
            Ok(verified_results(&verified, vec![("marked", Tape::Bool(marked))])?)
        }
        (false, true) => {
            let connection = args.handle("connection")?;
            let (verified, proven) = {
                let held = state.server_connection(connection)?;
                let account = held.account;
                let expected = Expected {
                    env: state.environment()?,
                    server: state.server(),
                    nonce: &held.nonce,
                    origin: &held.origin,
                    expect: Expect::Connection { activation: args.bytes("activationKey")?, account: &account },
                };
                server::prove_activation(proof, &expected)?
            };
            state.server_connection_mut(connection)?.forward.take(proven.id())?;
            let aud = Tape::bytes(proven.id());
            let handle = state.keep(Object::Proven(Box::new(ProvenAt { proven, connection })))?;
            Ok(verified_results(&verified, vec![("proven", handle), ("aud", aud)])?)
        }
        _ => Err(misuse("a server proof is checked against a challenge or a connection: exactly one")),
    }
}

/// A refused proof's code, with the member rule 364 lets it report: the core decided both, so a caller reads nothing from the refused proof.
fn reported(refusal: Refusal) -> Fault {
    match refusal.reported {
        Reported::Code => Fault::Refused(refusal.code),
        Reported::Fingerprint(fingerprint) => Fault::Reported(Box::new((refusal.code, "fingerprint", fingerprint))),
        Reported::Origin(origin) => Fault::Reported(Box::new((refusal.code, "origin", origin))),
    }
}

fn verified_results(verified: &Verified, more: Vec<(&str, Tape)>) -> Result<Tape, Fault> {
    let mut members = vec![
        ("server", Tape::bytes(&verified.server)),
        ("identity", Tape::bytes(&verified.identity)),
        ("fingerprint", Tape::Text(server::fingerprint_of(&verified.server)?)),
        ("env", Tape::text(&verified.env)),
        ("origin", Tape::text(&verified.origin)),
        ("connect", Tape::text(&verified.connect)),
        ("api", Tape::text(&verified.api)),
        ("release", Tape::text(&verified.release)),
        ("apiVersion", Tape::text(&verified.api_version)),
        ("code", Tape::text(&verified.code)),
        ("proves", Tape::Bool(verified.proves)),
    ];
    members.extend(more);
    Ok(Tape::Map(members.into_iter().map(|(name, value)| (String::from(name), value)).collect()))
}

/// The members of an object of `kind` a device signs, under rule 369: one that names an activation (an intent's, a connection proof's or a
/// host proof's `aud`, a lock opening's `activation`) names the proven activation `proven` gives, and on a marked instance or root nothing else.
pub(super) fn naming(kind: ObjectType, members: Map, args: Args<'_>, state: &State, root: &Root) -> Result<Map, Fault> {
    if server::activation_member(kind, &members).is_none() {
        return Ok(members);
    }
    if root.unsealed_mark() {
        return Err(Fault::Refused(Code::RecordUnsealed));
    }
    let proven = match args.optional_handle("proven")? {
        Some(handle) => Some(state.proven(handle)?),
        // An instance holding a marked device takes no bytes from any of its devices (rule 369).
        None if state.proven_only() => return Err(Fault::Refused(Code::UnprovenActivation)),
        None => None,
    };
    Ok(server::naming(kind, members, root, proven)?)
}

/// The activation a call outside a device names, as the bytes `name` gives or the proven activation `proven` gives, refusing bytes on a
/// marked instance (rule 369), and a proven activation of another account than `account`. With no device to ask, it refuses while any device
/// the instance holds was marked since its record was last sealed.
pub(super) fn activation_of<'a>(args: Args<'a>, state: &'a State, account: &[u8]) -> Result<Activation<'a>, Fault> {
    if state.holds_unsealed_mark() {
        return Err(Fault::Refused(Code::RecordUnsealed));
    }
    match args.optional_handle("proven")? {
        Some(handle) => {
            let proven = state.proven(handle)?;
            if proven.account().as_slice() != account {
                return Err(Fault::Refused(Code::WrongAccount));
            }
            Ok(Activation::Proven(proven))
        }
        None if state.proven_only() => Err(Fault::Refused(Code::UnprovenActivation)),
        None => Ok(Activation::Given),
    }
}

/// What [`activation_of`] found: a proven activation, or the caller's own bytes, which the call reads as it did before.
#[derive(Debug)]
pub(super) enum Activation<'a> {
    Proven(&'a Proven),
    Given,
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;

    use sylo_crypto_core::Code;
    use sylo_crypto_core::cbor::{Map, Value};
    use sylo_crypto_core::ed25519::Seed;
    use sylo_crypto_core::hash::sha256;
    use sylo_crypto_core::random::Random;
    use sylo_crypto_core::server;

    use crate::ops::{State, Status, call};
    use crate::tape::{self, Tape};

    const T0: i64 = 1_790_000_000_000;
    const ORIGIN: &str = "https://sylo.example.com";

    struct Counter(u64);

    impl Random for Counter {
        fn fill(&mut self, out: &mut [u8]) -> Result<(), Code> {
            for chunk in out.chunks_mut(32) {
                self.0 = self.0.wrapping_add(1);
                chunk.copy_from_slice(&sha256(&self.0.to_le_bytes())[..chunk.len()]);
            }
            Ok(())
        }
    }

    fn map(members: Vec<(&str, Tape)>) -> Tape {
        Tape::Map(members.into_iter().map(|(name, value)| (String::from(name), value)).collect::<BTreeMap<_, _>>())
    }

    fn run(state: &mut State, random: &mut Counter, operation: &str, args: Vec<(&str, Tape)>) -> (Status, Tape) {
        let mut request = Vec::new();
        tape::write(&Tape::Array(vec![Tape::text(operation), map(args)]), &mut request).unwrap();
        let (status, output) = call(&request, state, random);
        (status, tape::read(&output).unwrap())
    }

    fn done(state: &mut State, random: &mut Counter, operation: &str, args: Vec<(&str, Tape)>) -> Tape {
        let (status, output) = run(state, random, operation, args);
        assert_eq!(status, Status::Done, "{operation}: {output:?}");
        output
    }

    fn member(value: &Tape, name: &str) -> Tape {
        let Tape::Map(members) = value else { panic!("not a map: {value:?}") };
        members[name].clone()
    }

    fn bytes(value: &Tape) -> Vec<u8> {
        let Tape::Bytes(bytes) = value else { panic!("not bytes: {value:?}") };
        bytes.clone()
    }

    fn seed() -> Seed {
        Seed::from_bytes(&[3; 32]).unwrap()
    }

    fn server_id() -> [u8; 32] {
        server::server_id(&seed().public().unwrap()).unwrap()
    }

    /// Whether a proof's `ext` says `proves`.
    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    enum Says {
        Proves,
        Nothing,
    }

    /// The server's proof for `nonce`, made as its edge makes one, with `use`, `aud`, `account` and `proves` as given.
    fn proof(nonce: &[u8], connection: Option<(&[u8; 32], &[u8; 32])>, says: Says) -> Vec<u8> {
        proof_by(&seed(), nonce, connection, says)
    }

    /// The same, signed by `by`.
    fn proof_by(by: &Seed, nonce: &[u8], connection: Option<(&[u8; 32], &[u8; 32])>, says: Says) -> Vec<u8> {
        let mut members = Map::new()
            .with("use", Value::text(if connection.is_some() { "connection" } else { "server" }))
            .unwrap()
            .with("env", Value::text("staging"))
            .unwrap()
            .with("origin", Value::text(ORIGIN))
            .unwrap()
            .with("connect", Value::text("wss://sylo.example.com/connect"))
            .unwrap()
            .with("api", Value::text(ORIGIN))
            .unwrap()
            .with("release", Value::text("1.0.0"))
            .unwrap()
            .with("apiVersion", Value::text("1.71"))
            .unwrap()
            .with("code", Value::text("email"))
            .unwrap()
            .with("nonce", Value::bytes(nonce))
            .unwrap();
        if let Some((aud, account)) = connection {
            members = members.with("aud", Value::bytes(aud)).unwrap().with("account", Value::bytes(account)).unwrap();
        }
        if says == Says::Proves {
            members = members.with("ext", Value::Map(Map::new().with("proves", Value::Bool(true)).unwrap())).unwrap();
        }
        server::make_proof(by, &members, &mut Counter(0)).unwrap()
    }

    /// A pinned instance (wired or not), a dev device it keeps with its account's genesis and chain, and an activation of that account.
    struct Install {
        state: State,
        random: Counter,
        device: Tape,
        account: Vec<u8>,
        head: Vec<u8>,
        genesis: Tape,
        activation: Vec<u8>,
    }

    /// Whether the bundle that starts an instance has the connection proofs' wiring.
    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    enum Wiring {
        Wired,
        Unwired,
    }

    fn start(server: Option<[u8; 32]>, wiring: Wiring, seed: u64) -> Install {
        let (mut state, mut random) = (State::default(), Counter(seed));
        let mut init = vec![("environment", Tape::text("staging"))];
        if let Some(server) = server {
            init.push(("server", Tape::bytes(&server)));
        }
        if wiring == Wiring::Wired {
            init.push(("activations", Tape::text("proven")));
        }
        done(&mut state, &mut random, "instance.init", init);
        let device = member(&done(&mut state, &mut random, "dev.create", vec![]), "handle");
        let epochs = Tape::Array(vec![map(vec![("scope", Tape::text("core")), ("epoch", Tape::Int(1)), ("from", Tape::Int(T0))])]);
        let genesis =
            member(&done(&mut state, &mut random, "dev.genesis", vec![("handle", device.clone()), ("at", Tape::Int(T0)), ("epochs", epochs)]), "head");
        let opened = done(&mut state, &mut random, "chain.open", vec![("heads", Tape::Array(vec![genesis.clone()])), ("pinned", Tape::Null)]);
        let activation = member(&done(&mut state, &mut random, "activation.create", vec![]), "keyObject");
        Install {
            account: bytes(&member(&opened, "account")),
            head: bytes(&member(&opened, "head")),
            genesis,
            activation: bytes(&activation),
            device,
            state,
            random,
        }
    }

    impl Install {
        fn call(&mut self, operation: &str, args: Vec<(&str, Tape)>) -> (Status, Tape) {
            run(&mut self.state, &mut self.random, operation, args)
        }

        /// Asks for a proof over HTTP, and checks the server's answer to the nonce the core drew.
        fn proof_over_http(&mut self, says: Says) -> (Status, Tape) {
            let challenge = done(&mut self.state, &mut self.random, "server_proof.challenge", vec![("origin", Tape::text("sylo.example.com/"))]);
            assert_eq!(member(&challenge, "origin"), Tape::text(ORIGIN), "the address goes through the core's normal form");
            let made = proof(&bytes(&member(&challenge, "nonce")), None, says);
            self.call("server_proof.verify", vec![("challenge", member(&challenge, "handle")), ("proof", Tape::Bytes(made))])
        }

        /// Opens a connection's nonce and checks a `welcome`'s proof for `activation`, giving the connection and the proven activation.
        fn proven(&mut self, activation: &[u8]) -> (Tape, Tape) {
            let account = self.account.clone();
            let connection =
                done(&mut self.state, &mut self.random, "server_proof.connection", vec![("origin", Tape::text(ORIGIN)), ("account", Tape::bytes(&account))]);
            let aud = sylo_crypto_core::hash::object_id(activation).unwrap();
            let made = proof(&bytes(&member(&connection, "nonce")), Some((&aud, &account.clone().try_into().unwrap())), Says::Proves);
            let verified = done(
                &mut self.state,
                &mut self.random,
                "server_proof.verify",
                vec![("connection", member(&connection, "handle")), ("proof", Tape::Bytes(made)), ("activationKey", Tape::bytes(activation))],
            );
            assert_eq!(bytes(&member(&verified, "aud")), aud);
            (member(&connection, "handle"), member(&verified, "proven"))
        }

        fn intent(&mut self, aud: Option<&[u8]>, proven: Option<&Tape>) -> (Status, Tape) {
            let scopes = Tape::Array(vec![map(vec![("scope", Tape::text("core")), ("epoch", Tape::Int(1))])]);
            let mut members = vec![
                ("kind", Tape::text("session")),
                ("account", Tape::bytes(&self.account)),
                ("bundle", Tape::bytes(&self.head)),
                ("scopes", scopes),
                ("nbf", Tape::Int(T0)),
                ("exp", Tape::Int(T0 + 3_600_000)),
                ("reads", Tape::Int(10)),
            ];
            if let Some(aud) = aud {
                members.push(("aud", Tape::bytes(aud)));
            }
            let mut args = vec![("handle", self.device.clone()), ("type", Tape::text("intent")), ("role", Tape::text("passcode")), ("members", map(members))];
            if let Some(proven) = proven {
                args.push(("proven", proven.clone()));
            }
            self.call("dev.sign", args)
        }

        /// Seals the device's record again, as the app does after the mark: here a dev device's file (rule 369).
        fn reseal(&mut self) {
            done(&mut self.state, &mut self.random, "dev.export", vec![("handle", self.device.clone())]);
        }

        fn seal(&mut self, intent: &Tape, target: (&str, Tape)) -> (Status, Tape) {
            self.call("dev.seal_intent_keys", vec![("handle", self.device.clone()), ("intent", intent.clone()), target])
        }
    }

    fn refused(code: &str) -> (Status, Tape) {
        (Status::Refused, Tape::text(code))
    }

    #[test]
    fn a_wired_pinned_instance_is_marked_by_a_proof_that_says_proves_and_then_seals_only_to_a_proven_activation() {
        let mut install = start(Some(server_id()), Wiring::Wired, 1);
        let activation = install.activation.clone();
        // Before the mark, a session names the activation's bytes and its keys are sealed to them, as today.
        let raw = member(&install.intent(Some(&sylo_crypto_core::hash::object_id(&activation).unwrap()), None).1, "signed");
        assert_eq!(install.seal(&raw, ("activationKey", Tape::bytes(&activation))).0, Status::Done);
        let verified = install.proof_over_http(Says::Proves);
        assert_eq!((verified.0, member(&verified.1, "marked"), member(&verified.1, "proves")), (Status::Done, Tape::Bool(true), Tape::Bool(true)));
        assert_eq!(member(&verified.1, "server"), Tape::bytes(&server_id()));
        // Marked now, and its record not yet sealed with the mark: it seals to no activation and names none.
        assert_eq!(install.seal(&raw, ("activationKey", Tape::bytes(&activation))), refused("record_unsealed"));
        assert_eq!(install.intent(None, None), refused("record_unsealed"));
        install.reseal();
        assert_eq!(install.seal(&raw, ("activationKey", Tape::bytes(&activation))), refused("unproven_activation"));
        assert_eq!(install.intent(None, None), refused("unproven_activation"), "nor does it sign an intent naming one");
        // A connection's proof gives the proven activation, which an intent then names and its keys are sealed to.
        let (connection, proven) = install.proven(&activation);
        let signed = install.intent(None, Some(&proven));
        assert_eq!(signed.0, Status::Done, "{signed:?}");
        let intent = member(&signed.1, "signed");
        assert_eq!(install.seal(&intent, ("proven", proven.clone())).0, Status::Done);
        // An intent naming another activation, under the proven one: refused.
        assert_eq!(install.intent(Some(&[9; 32]), Some(&proven)), refused("wrong_audience"));
        // The proven activation lives no longer than its connection.
        done(&mut install.state, &mut install.random, "drop", vec![("handle", connection), ("kind", Tape::text("server_connection"))]);
        assert_eq!(install.seal(&intent, ("proven", proven)).0, Status::Misuse);
    }

    #[test]
    fn the_mark_comes_only_from_a_wired_pinned_instance_and_a_proof_that_says_proves() {
        let activation_of = |install: &Install| install.activation.clone();
        for (server, wiring, says) in
            [(Some(server_id()), Wiring::Unwired, Says::Proves), (Some(server_id()), Wiring::Wired, Says::Nothing), (None, Wiring::Wired, Says::Proves)]
        {
            let mut install = start(server, wiring, 2);
            let activation = activation_of(&install);
            let (status, verified) = install.proof_over_http(says);
            if server.is_none() {
                assert_eq!(status, Status::Done, "with no pin the proof is checked against its own identity");
            }
            assert_eq!(member(&verified, "marked"), Tape::Bool(false), "{server:?} {wiring:?} {says:?}");
            let raw = member(&install.intent(Some(&sylo_crypto_core::hash::object_id(&activation).unwrap()), None).1, "signed");
            assert_eq!(install.seal(&raw, ("activationKey", Tape::bytes(&activation))).0, Status::Done);
        }
    }

    #[test]
    fn a_marked_device_marks_an_instance_whose_bundle_predates_the_wiring() {
        let mut wired = start(Some(server_id()), Wiring::Wired, 3);
        assert_eq!(wired.proof_over_http(Says::Proves).0, Status::Done);
        let file = member(&done(&mut wired.state, &mut wired.random, "dev.export", vec![("handle", wired.device.clone())]), "file");
        // A rolled-back bundle: the same server, no wiring. The record's mark marks the instance, which then seals to no bytes.
        let mut rolled = start(Some(server_id()), Wiring::Unwired, 4);
        let device = member(&done(&mut rolled.state, &mut rolled.random, "dev.import", vec![("file", file)]), "handle");
        // The imported record carries the mark already; the device the instance held before is marked by it, and sealed again here.
        rolled.reseal();
        rolled.device = device;
        rolled.account = wired.account.clone();
        rolled.head = wired.head.clone();
        assert_eq!(rolled.intent(None, None), refused("unproven_activation"));
        let lock = vec![
            ("account", Tape::bytes(&rolled.account)),
            ("lock", Tape::bytes(&[1; 16])),
            ("item", Tape::text("i_1")),
            ("work", Tape::text("w_1")),
            ("statement", Tape::bytes(&[0; 4])),
            ("activationPk", Tape::bytes(&[2; 32])),
            ("ik", Tape::bytes(&[3; 32])),
        ];
        assert_eq!(rolled.call("lock.release_seal", lock), refused("unproven_activation"));
    }

    #[test]
    fn a_challenge_serves_one_check_and_a_proof_is_checked_against_the_pin() {
        let mut install = start(Some(server_id()), Wiring::Wired, 5);
        let challenge = done(&mut install.state, &mut install.random, "server_proof.challenge", vec![("origin", Tape::text(ORIGIN))]);
        let made = proof(&bytes(&member(&challenge, "nonce")), None, Says::Nothing);
        let args = vec![("challenge", member(&challenge, "handle")), ("proof", Tape::Bytes(made))];
        assert_eq!(install.call("server_proof.verify", args.clone()).0, Status::Done);
        assert_eq!(install.call("server_proof.verify", args).0, Status::Misuse, "spent by its first check");
        let mut other = start(Some([0x0e; 32]), Wiring::Wired, 6);
        let fingerprint = Tape::Text(server::fingerprint_of(&server_id()).unwrap());
        assert_eq!(other.proof_over_http(Says::Proves), (Status::Refused, map(vec![("code", Tape::text("server_changed")), ("fingerprint", fingerprint)])));
        let refused_address = other.call("server_proof.challenge", vec![("origin", Tape::text("http://sylo.example.com"))]);
        assert_eq!(refused_address, refused("invalid_object"));
    }

    /// What a device of the instance answers when it names an activation's bytes in a session: `record_unsealed` while it waits for its
    /// record, then rule 369's `unproven_activation` on a marked device; anything else on an unmarked one.
    fn names(install: &mut Install, device: &Tape) -> (Status, Tape) {
        let members = map(vec![("kind", Tape::text("session")), ("aud", Tape::bytes(&[0x3c; 32]))]);
        install.call("dev.sign", vec![("handle", device.clone()), ("type", Tape::text("intent")), ("role", Tape::text("passcode")), ("members", members)])
    }

    /// A device entering a marked instance waits for its record; its file, made then, reads back on a fresh instance already carrying the mark.
    fn waits_then_carries_the_mark(install: &mut Install, device: &Tape, seed: u64, how: &str) {
        assert_eq!(names(install, device), refused("record_unsealed"), "{how}");
        let file = member(&done(&mut install.state, &mut install.random, "dev.export", vec![("handle", device.clone())]), "file");
        assert_eq!(names(install, device), refused("unproven_activation"), "{how}: sealed again, rule 369's own check");
        let mut fresh = start(Some(server_id()), Wiring::Unwired, seed);
        let read = member(&done(&mut fresh.state, &mut fresh.random, "dev.import", vec![("file", file)]), "handle");
        assert_eq!(names(&mut fresh, &read), refused("unproven_activation"), "{how}: the record read back carries the mark, and is kept");
    }

    fn marked(seed: u64) -> Install {
        let mut install = start(Some(server_id()), Wiring::Wired, seed);
        assert_eq!(member(&install.proof_over_http(Says::Proves).1, "marked"), Tape::Bool(true));
        install
    }

    #[test]
    fn every_dev_device_a_marked_instance_makes_recovers_or_joins_waits_for_its_record_then_carries_the_mark() {
        let mut install = marked(40);
        let first = install.device.clone();
        waits_then_carries_the_mark(&mut install, &first, 41, "held when the mark came");
        // Made.
        let made = member(&done(&mut install.state, &mut install.random, "dev.create", vec![]), "handle");
        waits_then_carries_the_mark(&mut install, &made, 42, "made");
        // Recovered from the words.
        let chain = member(
            &done(&mut install.state, &mut install.random, "chain.open", vec![("heads", Tape::Array(vec![install.genesis.clone()])), ("pinned", Tape::Null)]),
            "handle",
        );
        let recovery = done(&mut install.state, &mut install.random, "dev.recovery", vec![("handle", first.clone()), ("chain", chain.clone())]);
        let recover = vec![("chain", chain.clone()), ("words", member(&recovery, "words")), ("wrap", member(&recovery, "wrap"))];
        let recovered = member(&done(&mut install.state, &mut install.random, "dev.recover", recover), "handle");
        waits_then_carries_the_mark(&mut install, &recovered, 43, "recovered");
        // Joined by pairing, on another marked instance of the same server.
        let mut joiner = marked(44);
        let exp = Tape::Int(T0 + 60_000);
        let terms = vec![("kind", Tape::text("device")), ("initiator", Tape::text("joiner")), ("exp", exp)];
        let made_pairing = done(&mut joiner.state, &mut joiner.random, "pairing.create", terms.clone());
        let joining = [terms, vec![("pairing", member(&made_pairing, "pairing")), ("secret", member(&made_pairing, "secret"))]].concat();
        let scanned = done(&mut install.state, &mut install.random, "pairing.join", joining);
        let (mine, theirs) = (member(&made_pairing, "handle"), member(&scanned, "handle"));
        done(
            &mut joiner.state,
            &mut joiner.random,
            "pairing.finish",
            vec![("handle", mine.clone()), ("peer", member(&scanned, "share")), ("now", Tape::Int(T0))],
        );
        done(
            &mut install.state,
            &mut install.random,
            "pairing.finish",
            vec![("handle", theirs.clone()), ("peer", member(&made_pairing, "share")), ("now", Tape::Int(T0))],
        );
        let offer = done(
            &mut joiner.state,
            &mut joiner.random,
            "pairing.offer",
            vec![("handle", mine.clone()), ("label", Tape::text("dev")), ("dev", Tape::Bool(true))],
        );
        let opened = done(
            &mut install.state,
            &mut install.random,
            "pairing.open_offer",
            vec![("handle", theirs.clone()), ("chain", chain.clone()), ("box", member(&offer, "box"))],
        );
        let entry = member(&opened, "device");
        let change = vec![("chain", chain.clone()), ("add", entry.clone()), ("at", Tape::Int(T0 + 1))];
        let members = member(&done(&mut install.state, &mut install.random, "chain.change_members", change), "members");
        let statement = vec![("handle", first.clone()), ("type", Tape::text("device-change")), ("role", Tape::text("passcode")), ("members", members)];
        let statement = member(&done(&mut install.state, &mut install.random, "dev.sign", statement), "signed");
        let signing = vec![("handle", first.clone()), ("chain", chain.clone()), ("statement", statement), ("entry", entry), ("at", Tape::Int(T0 + 1))];
        let added = member(&done(&mut install.state, &mut install.random, "dev.sign_change_head", signing), "head");
        let transfer = vec![("handle", theirs), ("chain", chain), ("head", added), ("device", first)];
        let sealed = member(&done(&mut install.state, &mut install.random, "pairing.transfer_device", transfer), "box");
        let opening = vec![("handle", mine), ("box", sealed), ("heads", Tape::Array(vec![install.genesis.clone()]))];
        let arrived = member(&done(&mut joiner.state, &mut joiner.random, "pairing.open_transfer", opening), "device");
        waits_then_carries_the_mark(&mut joiner, &arrived, 45, "joined");
    }

    #[test]
    fn calls_outside_a_device_wait_while_any_device_held_waits_for_its_record() {
        let mut install = marked(46);
        install.reseal();
        let (account, head, activation) = (install.account.clone(), install.head.clone(), install.activation.clone());
        let (_, proven) = install.proven(&activation);
        // The first device held is sealed; a later one is not.
        let second = member(&done(&mut install.state, &mut install.random, "dev.create", vec![]), "handle");
        let opening = vec![
            ("account", Tape::bytes(&account)),
            ("bundle", Tape::bytes(&head)),
            ("device", Tape::bytes(&[0x0d; 16])),
            ("lock", Tape::bytes(&[0x1c; 16])),
            ("kid", Tape::bytes(&[0x2c; 16])),
            ("items", Tape::Array(vec![Tape::text("item-1")])),
            ("work", Tape::text("work-1")),
            ("nbf", Tape::Int(T0)),
            ("exp", Tape::Int(T0 + 60_000)),
            ("proven", proven.clone()),
        ];
        let release = vec![
            ("account", Tape::bytes(&account)),
            ("lock", Tape::bytes(&[1; 16])),
            ("item", Tape::text("i_1")),
            ("work", Tape::text("w_1")),
            ("statement", Tape::bytes(&[0; 4])),
            ("proven", proven),
            ("ik", Tape::bytes(&[3; 32])),
        ];
        assert_eq!(install.call("lock.open_members", opening.clone()), refused("record_unsealed"));
        assert_eq!(install.call("lock.release_seal", release.clone()), refused("record_unsealed"));
        done(&mut install.state, &mut install.random, "dev.export", vec![("handle", second)]);
        assert_eq!(install.call("lock.open_members", opening).0, Status::Done);
        assert_ne!(install.call("lock.release_seal", release), refused("record_unsealed"), "on to its own checks");
    }

    #[test]
    fn another_proof_or_a_second_mark_leaves_the_record_state_as_it_was() {
        let mut install = marked(47);
        let device = install.device.clone();
        assert_eq!(member(&install.proof_over_http(Says::Proves).1, "marked"), Tape::Bool(true));
        assert_eq!(names(&mut install, &device), refused("record_unsealed"), "another proof seals nothing");
        install.reseal();
        assert_eq!(member(&install.proof_over_http(Says::Proves).1, "marked"), Tape::Bool(true));
        assert_eq!(names(&mut install, &device), refused("unproven_activation"), "a mark that comes again asks for nothing more");
    }

    #[test]
    fn a_record_sealed_before_the_mark_does_not_count_and_reads_back_unmarked_until_the_next_proof() {
        let mut install = start(Some(server_id()), Wiring::Wired, 48);
        let device = install.device.clone();
        let old = member(&done(&mut install.state, &mut install.random, "dev.export", vec![("handle", device.clone())]), "file");
        assert_eq!(member(&install.proof_over_http(Says::Proves).1, "marked"), Tape::Bool(true));
        assert_eq!(names(&mut install, &device), refused("record_unsealed"), "sealed before the mark, not since");
        // Opening the old file on this instance, marked already, stands in for no seal: the device it gives waits too.
        let reopened = member(&done(&mut install.state, &mut install.random, "dev.import", vec![("file", old.clone())]), "handle");
        assert_eq!(names(&mut install, &reopened), refused("record_unsealed"));
        // The residual, as stated: the old file, never sealed with the mark, reads back unmarked on a fresh install of the same bundle.
        let mut fresh = start(Some(server_id()), Wiring::Wired, 49);
        let read = member(&done(&mut fresh.state, &mut fresh.random, "dev.import", vec![("file", old)]), "handle");
        fresh.device = read.clone();
        let unmarked = names(&mut fresh, &read);
        assert!(unmarked != refused("record_unsealed") && unmarked != refused("unproven_activation"), "{unmarked:?}");
        // Its next proof marks it again, and it waits for its record again; a seal that runs, whatever the caller does with it, is enough.
        assert_eq!(member(&fresh.proof_over_http(Says::Proves).1, "marked"), Tape::Bool(true));
        assert_eq!(names(&mut fresh, &read), refused("record_unsealed"));
        done(&mut fresh.state, &mut fresh.random, "dev.export", vec![("handle", read.clone())]);
        assert_eq!(names(&mut fresh, &read), refused("unproven_activation"));
    }

    #[test]
    fn no_instance_with_no_server_and_no_pinned_unmarked_one_answers_record_unsealed() {
        for (server, wiring, seed) in [(None, Wiring::Unwired, 50), (Some(server_id()), Wiring::Wired, 51), (Some(server_id()), Wiring::Unwired, 52)] {
            let mut install = start(server, wiring, seed);
            let (account, head, activation, device) = (install.account.clone(), install.head.clone(), install.activation.clone(), install.device.clone());
            let aud = sylo_crypto_core::hash::object_id(&activation).unwrap();
            let intent = member(&install.intent(Some(&aud), None).1, "signed");
            let mut answers = vec![install.seal(&intent, ("activationKey", Tape::bytes(&activation)))];
            for (kind, extra) in [
                ("intent", vec![("kind", Tape::text("session"))]),
                ("lock-open", vec![("device", Tape::bytes(&[0x0d; 16])), ("work", Tape::text("work-1"))]),
                ("connection", vec![("challenge", Tape::bytes(&[0x4c; 32]))]),
                ("host-proof", vec![("host", Tape::text("host-1")), ("at", Tape::Int(T0))]),
            ] {
                let mut members = vec![("account", Tape::bytes(&account)), ("bundle", Tape::bytes(&head)), ("aud", Tape::bytes(&[0x3c; 32]))];
                members.extend(extra);
                answers.push(install.call(
                    "dev.sign",
                    vec![("handle", device.clone()), ("type", Tape::text(kind)), ("role", Tape::text("passcode")), ("members", map(members))],
                ));
            }
            let lock = [
                ("account", Tape::bytes(&account)),
                ("bundle", Tape::bytes(&head)),
                ("device", Tape::bytes(&[0x0d; 16])),
                ("lock", Tape::bytes(&[0x1c; 16])),
                ("kid", Tape::bytes(&[0x2c; 16])),
                ("items", Tape::Array(vec![Tape::text("item-1")])),
                ("work", Tape::text("work-1")),
                ("nbf", Tape::Int(T0)),
                ("exp", Tape::Int(T0 + 60_000)),
                ("activation", Tape::bytes(&[0x3c; 32])),
            ];
            answers.push(install.call("lock.open_members", lock.to_vec()));
            let web = [lock.to_vec(), vec![("kind", Tape::text("open")), ("by", Tape::bytes(&[0x5c; 32]))]].concat();
            answers.push(install.call("lock.web_body", web));
            let release = vec![
                ("account", Tape::bytes(&account)),
                ("lock", Tape::bytes(&[1; 16])),
                ("item", Tape::text("i_1")),
                ("work", Tape::text("w_1")),
                ("statement", Tape::bytes(&[0; 4])),
                ("activationPk", Tape::bytes(&[2; 32])),
                ("ik", Tape::bytes(&[3; 32])),
            ];
            answers.push(install.call("lock.release_seal", release));
            for answer in &answers {
                assert_ne!(answer, &refused("record_unsealed"), "{server:?} {wiring:?}");
            }
        }
    }

    /// Each sequence on a connection of its own: the activations its proofs name, by index, and what the last proof answers.
    fn last_of(install: &mut Install, activations: &[Vec<u8>], order: &[usize]) -> (Status, Tape) {
        let account = install.account.clone();
        let connection =
            done(&mut install.state, &mut install.random, "server_proof.connection", vec![("origin", Tape::text(ORIGIN)), ("account", Tape::bytes(&account))]);
        let nonce = bytes(&member(&connection, "nonce"));
        let mut last = (Status::Misuse, Tape::Null);
        for &n in order {
            let aud = sylo_crypto_core::hash::object_id(&activations[n]).unwrap();
            let made = proof(&nonce, Some((&aud, &account.clone().try_into().unwrap())), Says::Proves);
            let args = vec![("connection", member(&connection, "handle")), ("proof", Tape::Bytes(made)), ("activationKey", Tape::bytes(&activations[n]))];
            let (status, answer) = install.call("server_proof.verify", args);
            last = if status == Status::Done { (status, Tape::text("proven")) } else { (status, answer) };
        }
        last
    }

    #[test]
    fn a_connections_sequences_of_proofs_and_their_answers() {
        let mut install = start(Some(server_id()), Wiring::Wired, 53);
        let activations: Vec<Vec<u8>> =
            (0..3).map(|_| bytes(&member(&done(&mut install.state, &mut install.random, "activation.create", vec![]), "keyObject"))).collect();
        let proven = (Status::Done, Tape::text("proven"));
        for (order, answer) in [
            (vec![0], proven.clone()),
            (vec![0, 1, 0], refused("superseded_activation")),
            (vec![0, 1, 1], proven.clone()),
            (vec![0, 1, 2, 1], refused("superseded_activation")),
            (vec![0, 1, 1, 2], proven),
        ] {
            assert_eq!(last_of(&mut install, &activations, &order), answer, "{order:?}");
        }
    }

    #[test]
    fn each_connection_keeps_its_own_record_from_empty_and_it_goes_with_the_connection() {
        let mut install = start(Some(server_id()), Wiring::Wired, 54);
        let account = install.account.clone();
        let activations: Vec<Vec<u8>> =
            (0..2).map(|_| bytes(&member(&done(&mut install.state, &mut install.random, "activation.create", vec![]), "keyObject"))).collect();
        let open = |install: &mut Install| {
            done(&mut install.state, &mut install.random, "server_proof.connection", vec![("origin", Tape::text(ORIGIN)), ("account", Tape::bytes(&account))])
        };
        let prove = |install: &mut Install, connection: &Tape, n: usize| {
            let aud = sylo_crypto_core::hash::object_id(&activations[n]).unwrap();
            let made = proof(&bytes(&member(connection, "nonce")), Some((&aud, &account.clone().try_into().unwrap())), Says::Proves);
            let args = vec![("connection", member(connection, "handle")), ("proof", Tape::Bytes(made)), ("activationKey", Tape::bytes(&activations[n]))];
            install.call("server_proof.verify", args).0
        };
        let (first, second) = (open(&mut install), open(&mut install));
        assert_eq!((prove(&mut install, &first, 0), prove(&mut install, &first, 1)), (Status::Done, Status::Done));
        let after = open(&mut install);
        assert_eq!(prove(&mut install, &after, 0), Status::Done, "one opened just after another moved past an activation starts empty too");
        assert_eq!(prove(&mut install, &second, 0), Status::Done, "another connection's record is its own, and starts empty");
        done(&mut install.state, &mut install.random, "drop", vec![("handle", member(&first, "handle")), ("kind", Tape::text("server_connection"))]);
        let third = open(&mut install);
        assert_eq!(prove(&mut install, &third, 0), Status::Done, "a new connection after one is dropped starts empty");
        assert_eq!((prove(&mut install, &second, 1), prove(&mut install, &second, 0)), (Status::Done, Status::Refused));
    }

    #[test]
    fn a_replay_is_refused_for_its_signature_its_pin_or_its_nonce_before_its_age() {
        let mut install = start(Some(server_id()), Wiring::Wired, 55);
        let account = install.account.clone();
        let activations: Vec<Vec<u8>> =
            (0..2).map(|_| bytes(&member(&done(&mut install.state, &mut install.random, "activation.create", vec![]), "keyObject"))).collect();
        let open = |install: &mut Install| {
            done(&mut install.state, &mut install.random, "server_proof.connection", vec![("origin", Tape::text(ORIGIN)), ("account", Tape::bytes(&account))])
        };
        let (connection, other) = (open(&mut install), open(&mut install));
        let nonce = bytes(&member(&connection, "nonce"));
        let named = |n: usize| (sylo_crypto_core::hash::object_id(&activations[n]).unwrap(), <[u8; 32]>::try_from(account.clone()).unwrap());
        let check = |install: &mut Install, made: Vec<u8>, n: usize| {
            let args = vec![("connection", member(&connection, "handle")), ("proof", Tape::Bytes(made)), ("activationKey", Tape::bytes(&activations[n]))];
            install.call("server_proof.verify", args)
        };
        for n in [0, 1] {
            let (aud, of) = named(n);
            assert_eq!(check(&mut install, proof(&nonce, Some((&aud, &of)), Says::Proves), n).0, Status::Done);
        }
        let (aud, of) = named(0);
        // A replay of the activation moved past, broken or by another key or for another connection: refused for that, telling nothing of the record.
        let good = proof(&nonce, Some((&aud, &of)), Says::Proves);
        let decoded = sylo_crypto_core::object::decode(sylo_crypto_core::object::ObjectType::ServerProof, &good).unwrap();
        let mut sig = *decoded.signature().unwrap();
        sig[5] ^= 1;
        let broken =
            sylo_crypto_core::cbor::encode(&Value::Map(Map::new().with("body", Value::bytes(&decoded.body)).unwrap().with("sig", Value::bytes(&sig)).unwrap()))
                .unwrap();
        assert_eq!(check(&mut install, broken, 0), refused("bad_signature"));
        let by_other = proof_by(&Seed::from_bytes(&[4; 32]).unwrap(), &nonce, Some((&aud, &of)), Says::Proves);
        assert_eq!(check(&mut install, by_other, 0), refused("server_changed"), "a connection's refusal reports nothing beside its code");
        let for_other = proof(&bytes(&member(&other, "nonce")), Some((&aud, &of)), Says::Proves);
        assert_eq!(check(&mut install, for_other, 0), refused("wrong_challenge"));
        assert_eq!(check(&mut install, good, 0), refused("superseded_activation"), "only a sound replay is refused for its age");
    }

    #[test]
    fn a_proven_activation_the_connection_has_moved_past_seals_nothing() {
        let mut install = start(Some(server_id()), Wiring::Wired, 56);
        let account = install.account.clone();
        let activations: Vec<Vec<u8>> =
            (0..2).map(|_| bytes(&member(&done(&mut install.state, &mut install.random, "activation.create", vec![]), "keyObject"))).collect();
        let connection =
            done(&mut install.state, &mut install.random, "server_proof.connection", vec![("origin", Tape::text(ORIGIN)), ("account", Tape::bytes(&account))]);
        let nonce = bytes(&member(&connection, "nonce"));
        let prove = |install: &mut Install, n: usize| {
            let aud = sylo_crypto_core::hash::object_id(&activations[n]).unwrap();
            let made = proof(&nonce, Some((&aud, &account.clone().try_into().unwrap())), Says::Proves);
            let args = vec![("connection", member(&connection, "handle")), ("proof", Tape::Bytes(made)), ("activationKey", Tape::bytes(&activations[n]))];
            member(&done(&mut install.state, &mut install.random, "server_proof.verify", args), "proven")
        };
        let naming = |install: &mut Install, n: usize| {
            let aud = sylo_crypto_core::hash::object_id(&activations[n]).unwrap();
            member(&install.intent(Some(&aud), None).1, "signed")
        };
        let (to_first, to_second) = (naming(&mut install, 0), naming(&mut install, 1));
        let earlier = prove(&mut install, 0);
        assert_eq!(install.seal(&to_first, ("proven", earlier.clone())).0, Status::Done);
        let later = prove(&mut install, 1);
        assert_eq!(install.seal(&to_first, ("proven", earlier)), refused("superseded_activation"), "a handle the connection moved past");
        assert_eq!(install.seal(&to_second, ("proven", later.clone())).0, Status::Done);
        let again = prove(&mut install, 1);
        assert_eq!((install.seal(&to_second, ("proven", later)).0, install.seal(&to_second, ("proven", again)).0), (Status::Done, Status::Done));
    }

    #[test]
    fn a_marked_instance_opens_a_lock_only_for_a_proven_activation_of_the_opening_account() {
        let opening = |account: &[u8], head: &[u8], target: (&'static str, Tape)| {
            vec![
                ("account", Tape::bytes(account)),
                ("bundle", Tape::bytes(head)),
                ("device", Tape::bytes(&[0x0d; 16])),
                ("lock", Tape::bytes(&[0x1c; 16])),
                ("kid", Tape::bytes(&[0x2c; 16])),
                ("items", Tape::Array(vec![Tape::text("item-1")])),
                ("work", Tape::text("work-1")),
                ("nbf", Tape::Int(T0)),
                ("exp", Tape::Int(T0 + 60_000)),
                target,
            ]
        };
        // Unmarked, an activation's id opens as before.
        let mut plain = start(Some(server_id()), Wiring::Wired, 21);
        let (account, head) = (plain.account.clone(), plain.head.clone());
        assert_eq!(plain.call("lock.open_members", opening(&account, &head, ("activation", Tape::bytes(&[0x3c; 32])))).0, Status::Done);
        // Marked: only a proven activation, and only of the account the opening names.
        let mut install = start(Some(server_id()), Wiring::Wired, 22);
        assert_eq!(install.proof_over_http(Says::Proves).0, Status::Done);
        let (account, head, activation) = (install.account.clone(), install.head.clone(), install.activation.clone());
        let (_, proven) = install.proven(&activation);
        let unsealed = install.call("lock.open_members", opening(&account, &head, ("proven", proven.clone())));
        assert_eq!(unsealed, refused("record_unsealed"), "a device marked since its record was sealed");
        install.reseal();
        let by_bytes = install.call("lock.open_members", opening(&account, &head, ("activation", Tape::bytes(&[0x3c; 32]))));
        assert_eq!(by_bytes, refused("unproven_activation"));
        assert_eq!(install.call("lock.open_members", opening(&[0x77; 32], &head, ("proven", proven.clone()))), refused("wrong_account"));
        let members =
            member(&done(&mut install.state, &mut install.random, "lock.open_members", opening(&account, &head, ("proven", proven.clone()))), "members");
        assert_eq!(bytes(&member(&members, "activation")), sylo_crypto_core::hash::object_id(&activation).unwrap());
        // The device signs that opening only with the proven activation it names.
        let device = install.device.clone();
        let sign = |members: Tape, proven: Option<Tape>| {
            let mut args = vec![("handle", device.clone()), ("type", Tape::text("lock-open")), ("role", Tape::text("passcode")), ("members", members)];
            args.extend(proven.map(|proven| ("proven", proven)));
            args
        };
        let unproven = sign(members.clone(), None);
        assert_eq!(install.call("dev.sign", unproven), refused("unproven_activation"));
        assert_eq!(install.call("dev.sign", sign(members, Some(proven))).0, Status::Done);
    }

    #[test]
    fn a_marked_device_names_only_a_proven_activation_in_its_connection_and_host_proofs() {
        let sign = |install: &mut Install, kind: &str, aud: Option<&[u8]>, proven: Option<&Tape>| {
            let mut members = vec![("account", Tape::bytes(&install.account)), ("bundle", Tape::bytes(&install.head))];
            if kind == "connection" {
                members.push(("challenge", Tape::bytes(&[0x4c; 32])));
            } else {
                members.extend([("host", Tape::text("host-1")), ("at", Tape::Int(T0))]);
            }
            members.extend(aud.map(|aud| ("aud", Tape::bytes(aud))));
            let mut args = vec![("handle", install.device.clone()), ("type", Tape::text(kind)), ("role", Tape::text("background")), ("members", map(members))];
            args.extend(proven.map(|proven| ("proven", proven.clone())));
            install.call("dev.sign", args)
        };
        // Unmarked, an activation's id is signed as before.
        let mut plain = start(Some(server_id()), Wiring::Wired, 31);
        for kind in ["connection", "host-proof"] {
            assert_eq!(sign(&mut plain, kind, Some(&[0x3c; 32]), None).0, Status::Done, "{kind}");
        }
        let mut install = start(Some(server_id()), Wiring::Wired, 32);
        assert_eq!(install.proof_over_http(Says::Proves).0, Status::Done);
        let activation = install.activation.clone();
        let (_, proven) = install.proven(&activation);
        assert_eq!(sign(&mut install, "connection", None, Some(&proven)), refused("record_unsealed"));
        install.reseal();
        for kind in ["connection", "host-proof"] {
            assert_eq!(sign(&mut install, kind, Some(&[0x3c; 32]), None), refused("unproven_activation"), "{kind}");
            assert_eq!(sign(&mut install, kind, Some(&[0x3c; 32]), Some(&proven)), refused("wrong_audience"), "{kind}");
            let (status, signed) = sign(&mut install, kind, None, Some(&proven));
            assert_eq!(status, Status::Done, "{kind}");
            let decoded =
                done(&mut install.state, &mut install.random, "object.decode", vec![("type", Tape::text(kind)), ("bytes", member(&signed, "signed"))]);
            assert_eq!(bytes(&member(&member(&decoded, "object"), "aud")), sylo_crypto_core::hash::object_id(&activation).unwrap(), "{kind}");
        }
    }

    #[test]
    fn a_connections_proofs_move_forward_and_its_latest_activation_may_come_again() {
        let mut install = start(Some(server_id()), Wiring::Wired, 33);
        let account = install.account.clone();
        let connection =
            done(&mut install.state, &mut install.random, "server_proof.connection", vec![("origin", Tape::text(ORIGIN)), ("account", Tape::bytes(&account))]);
        let activations: Vec<Vec<u8>> =
            (0..3).map(|_| bytes(&member(&done(&mut install.state, &mut install.random, "activation.create", vec![]), "keyObject"))).collect();
        let nonce = bytes(&member(&connection, "nonce"));
        let mut verify = |activation: &[u8]| {
            let aud = sylo_crypto_core::hash::object_id(activation).unwrap();
            let made = proof(&nonce, Some((&aud, &account.clone().try_into().unwrap())), Says::Proves);
            let args = vec![("connection", member(&connection, "handle")), ("proof", Tape::Bytes(made)), ("activationKey", Tape::bytes(activation))];
            let (status, answer) = install.call("server_proof.verify", args);
            if status == Status::Done { (status, Tape::text("proven")) } else { (status, answer) }
        };
        let proven = (Status::Done, Tape::text("proven"));
        assert_eq!(verify(&activations[0]), proven);
        assert_eq!(verify(&activations[1]), proven);
        assert_eq!(verify(&activations[1]), proven, "the latest again: a live object re-sends its current activation");
        assert_eq!(verify(&activations[0]), refused("superseded_activation"), "a replayed proof of an activation the connection moved past");
        assert_eq!(verify(&activations[2]), proven);
        assert_eq!(verify(&activations[1]), refused("superseded_activation"));
    }

    #[test]
    fn a_challenge_is_spent_by_a_refused_check_and_a_connections_nonce_serves_only_its_own_proofs() {
        let mut install = start(Some([0x0e; 32]), Wiring::Wired, 23);
        let challenge = done(&mut install.state, &mut install.random, "server_proof.challenge", vec![("origin", Tape::text(ORIGIN))]);
        let made = proof(&bytes(&member(&challenge, "nonce")), None, Says::Nothing);
        let args = vec![("challenge", member(&challenge, "handle")), ("proof", Tape::Bytes(made))];
        assert_eq!(install.call("server_proof.verify", args.clone()).0, Status::Refused, "another server's key");
        assert_eq!(install.call("server_proof.verify", args).0, Status::Misuse, "spent by the refused check too");
        // Two connections of one install: a proof made for the first's nonce never passes on the second.
        let mut pinned = start(Some(server_id()), Wiring::Wired, 24);
        let account = pinned.account.clone();
        let open = |install: &mut Install| {
            done(&mut install.state, &mut install.random, "server_proof.connection", vec![("origin", Tape::text(ORIGIN)), ("account", Tape::bytes(&account))])
        };
        let (first, second) = (open(&mut pinned), open(&mut pinned));
        let activation = pinned.activation.clone();
        let aud = sylo_crypto_core::hash::object_id(&activation).unwrap();
        let for_first = proof(&bytes(&member(&first, "nonce")), Some((&aud, &account.clone().try_into().unwrap())), Says::Proves);
        let on = |connection: &Tape| {
            vec![("connection", member(connection, "handle")), ("proof", Tape::Bytes(for_first.clone())), ("activationKey", Tape::bytes(&activation))]
        };
        assert_eq!(pinned.call("server_proof.verify", on(&second)), refused("wrong_challenge"));
        assert_eq!(pinned.call("server_proof.verify", on(&first)).0, Status::Done);
    }

    #[test]
    fn a_members_digest_covers_the_instances_server_as_the_signed_head_will() {
        let plain = Map::new().with("seq", Value::Int(1)).unwrap().with("at", Value::Int(T0)).unwrap();
        let members = |ext: Option<Tape>| {
            let mut members = vec![("seq", Tape::Int(1)), ("at", Tape::Int(T0))];
            members.extend(ext.map(|ext| ("ext", ext)));
            vec![("members", map(members))]
        };
        let named = || Some(map(vec![("!server", Tape::bytes(&[0x0e; 32]))]));
        let served = Tape::bytes(&server::members_digest(&plain, Some(&server_id())).unwrap());
        let mut pinned = start(Some(server_id()), Wiring::Unwired, 11);
        assert_eq!(member(&done(&mut pinned.state, &mut pinned.random, "bundle.members_digest", members(None)), "digest"), served);
        let overwritten = done(&mut pinned.state, &mut pinned.random, "bundle.members_digest", members(named()));
        assert_eq!(member(&overwritten, "digest"), served, "the instance's server, whatever the members name");
        let mut cloud = start(None, Wiring::Unwired, 12);
        let unchanged = Tape::bytes(&sylo_crypto_core::rotate::members_digest(&plain).unwrap());
        assert_eq!(member(&done(&mut cloud.state, &mut cloud.random, "bundle.members_digest", members(None)), "digest"), unchanged);
        assert_eq!(cloud.call("bundle.members_digest", members(named())), refused("wrong_server"));
    }

    #[test]
    fn a_refused_proof_reports_the_origin_only_for_the_pinned_keys_proof_of_the_kept_nonce() {
        // The server moved: its pinned key proves, for this challenge's nonce, that it is at `ORIGIN`, which the device didn't dial.
        let moved = |install: &mut Install| {
            let challenge = done(&mut install.state, &mut install.random, "server_proof.challenge", vec![("origin", Tape::text("old.example.com"))]);
            let made = proof(&bytes(&member(&challenge, "nonce")), None, Says::Nothing);
            install.call("server_proof.verify", vec![("challenge", member(&challenge, "handle")), ("proof", Tape::Bytes(made))])
        };
        let mut pinned = start(Some(server_id()), Wiring::Wired, 7);
        assert_eq!(moved(&mut pinned), (Status::Refused, map(vec![("code", Tape::text("wrong_origin")), ("origin", Tape::text(ORIGIN))])));
        let mut unpinned = start(None, Wiring::Unwired, 8);
        assert_eq!(moved(&mut unpinned), refused("wrong_origin"), "before a pin any key's proof gets this far");
        // A proof of another nonce never reports where it says the server is.
        let challenge = done(&mut pinned.state, &mut pinned.random, "server_proof.challenge", vec![("origin", Tape::text("old.example.com"))]);
        let replayed = proof(&[0x55; 32], None, Says::Nothing);
        let args = vec![("challenge", member(&challenge, "handle")), ("proof", Tape::Bytes(replayed))];
        assert_eq!(pinned.call("server_proof.verify", args), refused("wrong_challenge"));
    }

    #[test]
    fn a_server_proves_with_its_own_key_on_its_own_instance_and_a_pinned_device_takes_the_proof() {
        // The server's first start: a key from the core, its seed given out once, its id and fingerprint as the container prints them.
        let (mut maker, mut maker_random) = (State::default(), Counter(10));
        done(&mut maker, &mut maker_random, "instance.init", vec![("environment", Tape::text("staging"))]);
        let made = done(&mut maker, &mut maker_random, "server_key.create", vec![]);
        let (secret, id) = (bytes(&member(&made, "secret")), bytes(&member(&made, "server")));
        let fingerprint = member(&made, "fingerprint");
        let printed = done(&mut maker, &mut maker_random, "server.fingerprint", vec![("identity", member(&made, "identity"))]);
        assert_eq!(member(&printed, "fingerprint"), fingerprint);
        // The server's edge: an instance of its own id, holding the key.
        let (mut edge, mut edge_random) = (State::default(), Counter(11));
        done(&mut edge, &mut edge_random, "instance.init", vec![("environment", Tape::text("staging")), ("server", Tape::bytes(&id))]);
        let key = member(&done(&mut edge, &mut edge_random, "server_key.import", vec![("secret", Tape::bytes(&secret))]), "handle");
        assert_eq!(member(&done(&mut edge, &mut edge_random, "server_key.public", vec![("handle", key.clone())]), "server"), Tape::bytes(&id));
        // A device pinned to it asks, the edge answers the nonce, and the device's core takes it.
        let server: [u8; 32] = id.clone().try_into().unwrap();
        let mut device = start(Some(server), Wiring::Wired, 12);
        let challenge = done(&mut device.state, &mut device.random, "server_proof.challenge", vec![("origin", Tape::text(ORIGIN))]);
        let prove = |nonce: Tape, aud: Option<Tape>| {
            let mut args = vec![
                ("handle", key.clone()),
                ("use", Tape::text("server")),
                ("nonce", nonce),
                ("origin", Tape::text(ORIGIN)),
                ("connect", Tape::text("wss://sylo.example.com/connect")),
                ("api", Tape::text(ORIGIN)),
                ("release", Tape::text("1.0.0")),
                ("apiVersion", Tape::text("1.71")),
                ("code", Tape::text("printed")),
                ("proves", Tape::Bool(true)),
            ];
            if let Some(aud) = aud {
                args.push(("aud", aud));
            }
            args
        };
        let proof = member(&done(&mut edge, &mut edge_random, "server_key.prove", prove(member(&challenge, "nonce"), None)), "proof");
        let verified = done(&mut device.state, &mut device.random, "server_proof.verify", vec![("challenge", member(&challenge, "handle")), ("proof", proof)]);
        assert_eq!((member(&verified, "fingerprint"), member(&verified, "marked")), (fingerprint, Tape::Bool(true)));
        assert_eq!(member(&verified, "env"), Tape::text("staging"), "the edge's own environment, which no caller chooses");
        // A key signs only on its own server's instance, and an HTTP proof names no activation.
        let (status, _) = run(&mut maker, &mut maker_random, "server_key.import", vec![("secret", Tape::bytes(&secret))]);
        assert_eq!(status, Status::Done);
        let elsewhere = member(&done(&mut maker, &mut maker_random, "server_key.import", vec![("secret", Tape::bytes(&secret))]), "handle");
        let mut on_maker = prove(Tape::bytes(&[1; 32]), None);
        on_maker[0] = ("handle", elsewhere);
        assert_eq!(run(&mut maker, &mut maker_random, "server_key.prove", on_maker).0, Status::Misuse);
        assert_eq!(run(&mut edge, &mut edge_random, "server_key.prove", prove(Tape::bytes(&[1; 32]), Some(Tape::bytes(&[2; 32])))).0, Status::Misuse);
        let short = vec![("secret", Tape::bytes(&[1; 31]))];
        assert_eq!(run(&mut edge, &mut edge_random, "server_key.import", short).0, Status::Misuse);
    }
}
