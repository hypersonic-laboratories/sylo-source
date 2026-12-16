//! The keeper end to end, with a real crypto core and a development build's software keys: a device that took its account's Sylo in, the
//! backend a fake that serves its chain and takes Unlock Log entries, and the clock the test's. Each test is its own home.

#![cfg_attr(not(target_os = "macos"), allow(dead_code, reason = "what only one system's tests use of these"))]

pub(crate) mod on_device;

use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, PoisonError};

use serde_json::{Value, json};
use sylo_crypto_wasm::tape::Tape;

use super::core::{self, Core, int, map};
use super::device::Hosted;
use super::net::{Answered, Asked, Network, Unreached};
use super::{Answers, Keeper, Local};
use crate::hands::b64u;
use crate::hands::testing::TempDir;
use crate::home::logs::Recorded;
use crate::home::operations::{Answerer, Call, Operation, Release};
use crate::keys::soft::{Presence, SoftKeys};
use crate::keys::{Purpose, Refusal, Store};

const TAG: &str = "TestTagAbCdE";
const DAY: u64 = 86_400_000;
const HOUR: u64 = 3_600_000;
/// The routine's time of day in UTC (08:00), and a morning it is due on.
const AT_MINUTES: u64 = 480;
const T0: u64 = 1_790_000_000_000 - 1_790_000_000_000 % DAY;

struct Yes;

impl Presence for Yes {
    fn check(&self, _prompt: &str) -> Result<(), Refusal> {
        Ok(())
    }
}

/// The fake backend: the chain it serves, the requests it was sent, whether it takes Unlock Log entries, and the account's package blobs
/// (backend API spec, rules 162 and 168) against a quota.
#[derive(Default)]
pub(crate) struct Backend {
    heads: Mutex<Vec<Vec<u8>>>,
    /// What the chain's route answers in its place, when a test says: a status and an error code.
    refuse_bundle: Mutex<Option<(u16, &'static str)>>,
    pub(crate) sent: Mutex<Vec<Asked>>,
    refuse_log: AtomicBool,
    /// The log at the service callers' cap for the day (backend API spec, rule 68).
    full_log: AtomicBool,
    /// Each package blob by id: its bytes and when it was stored.
    pub(crate) packages: Mutex<std::collections::BTreeMap<String, (Vec<u8>, u64)>>,
    /// The plan's storage, when a test sets one.
    pub(crate) quota: Mutex<Option<u64>>,
    /// The backend out of reach for deletions, when a test says so.
    pub(crate) refuse_deletes: AtomicBool,
    /// An id whose next upload fails as an upload cut short on a slow link does, when a test names one.
    pub(crate) fail_put_once: Mutex<Option<String>>,
    stored_at: AtomicU64,
    /// What happens while the next Unlock Log entry is being sent, once, when a test says: another process's change of a move's record,
    /// made while the keeper is out on the network.
    pub(crate) while_logging: Mutex<Option<Box<dyn FnOnce() + Send>>>,
}

impl Backend {
    /// The package blobs' ids it holds now.
    pub(crate) fn package_ids(&self) -> Vec<String> {
        self.packages.lock().unwrap_or_else(PoisonError::into_inner).keys().cloned().collect()
    }

    fn packages(&self, asked: &Asked, path: &str) -> Option<Answered> {
        let json = |status: u16, body: Value| Answered { status, headers: Vec::new(), body: body.to_string().into_bytes() };
        let mut packages = self.packages.lock().unwrap_or_else(PoisonError::into_inner);
        let used: u64 = packages.values().map(|(bytes, _)| bytes.len() as u64).sum();
        if path == "/v1/usage" {
            let limit = self.quota.lock().unwrap_or_else(PoisonError::into_inner).unwrap_or(5_000_000_000);
            return Some(json(200, json!({ "used": used, "limit": limit, "reserve": 0 })));
        }
        if let Some(query) = path.strip_prefix("/v1/packages") {
            let after = query.strip_prefix("?after=").map(String::from);
            // Two a page, so a listing's paging is walked.
            let page: Vec<(&String, &(Vec<u8>, u64))> = packages.iter().filter(|(id, _)| after.as_ref().is_none_or(|after| *id > after)).take(2).collect();
            let more = packages.iter().filter(|(id, _)| after.as_ref().is_none_or(|after| *id > after)).count() > page.len();
            let stored: Vec<Value> = page.iter().map(|(id, (bytes, at))| json!({ "id": id, "size": bytes.len(), "at": at })).collect();
            let mut body = json!({ "stored": stored });
            if more {
                body["next"] = json!(page.last().map(|(id, _)| (*id).clone()));
            }
            return Some(json(200, body));
        }
        let id = path.strip_prefix("/v1/blobs/")?.split('?').next()?.to_owned();
        if !id.starts_with("pkg-") && !id.starts_with("pkf-") {
            return None;
        }
        Some(match asked.method.as_str() {
            "PUT" if self.fail_put_once.lock().unwrap_or_else(PoisonError::into_inner).take_if(|failing| *failing == id).is_some() => {
                json(503, json!({ "error": "unavailable" }))
            }
            "PUT" => {
                let quota = *self.quota.lock().unwrap_or_else(PoisonError::into_inner);
                let grows = !packages.contains_key(&id);
                if grows && quota.is_some_and(|quota| used + asked.body.len() as u64 > quota) {
                    json(403, json!({ "error": "quota_exceeded" }))
                } else {
                    let at = self.stored_at.fetch_add(1, Ordering::SeqCst) + 1;
                    packages.entry(id.clone()).or_insert((asked.body.clone(), at));
                    json(200, json!({ "id": id, "scope": "core", "size": asked.body.len(), "at": at }))
                }
            }
            "GET" => match packages.get(&id) {
                Some((bytes, _)) => Answered { status: 200, headers: Vec::new(), body: bytes.clone() },
                None => json(404, json!({ "error": "blob_not_found" })),
            },
            "DELETE" if self.refuse_deletes.load(Ordering::SeqCst) => json(503, json!({ "error": "unavailable" })),
            "DELETE" => {
                packages.remove(&id);
                json(200, json!({}))
            }
            _ => json(405, json!({ "error": "invalid_request" })),
        })
    }
}

pub(crate) struct Net(Arc<Backend>);

impl Network for Net {
    fn send(&self, asked: &Asked, _keep: &[&str]) -> Result<Answered, Unreached> {
        self.0.sent.lock().unwrap_or_else(PoisonError::into_inner).push(asked.clone());
        let path = asked.url.strip_prefix("http://127.0.0.1:1").ok_or(Unreached)?;
        let json = |status: u16, body: Value| Answered {
            status,
            headers: vec![(String::from("sylo-api-version"), String::from("1.21"))],
            body: body.to_string().into_bytes(),
        };
        if let Some(from) = path.strip_prefix("/v1/bundle?from=") {
            if let Some((status, code)) = *self.0.refuse_bundle.lock().unwrap_or_else(PoisonError::into_inner) {
                return Ok(json(status, json!({ "error": code })));
            }
            let from: usize = from.parse().map_err(|_| Unreached)?;
            let heads = self.0.heads.lock().unwrap_or_else(PoisonError::into_inner);
            let page: Vec<String> = heads.iter().skip(from).map(|head| b64u::encode(head)).collect();
            return Ok(json(200, json!({ "heads": page })));
        }
        if let Some(answer) = self.0.packages(asked, path) {
            return Ok(answer);
        }
        if path == "/v1/unlock-log" {
            let meanwhile = self.0.while_logging.lock().unwrap_or_else(PoisonError::into_inner).take();
            if let Some(meanwhile) = meanwhile {
                meanwhile();
            }
            if self.0.refuse_log.load(Ordering::SeqCst) {
                return Err(Unreached);
            }
            if self.0.full_log.load(Ordering::SeqCst) {
                return Ok(json(429, json!({ "error": "quota_exceeded" })));
            }
            return Ok(json(200, json!({ "seq": 1, "at": 1, "hash": "AA" })));
        }
        Ok(json(200, json!({ "ok": true })))
    }
}

/// A home: the device's keys and its core state, its chain, the keeper and the backend behind it.
pub(crate) struct Home {
    pub(crate) dir: TempDir,
    keys: SoftKeys,
    pub(crate) hosted: Hosted,
    pub(crate) heads: Vec<Vec<u8>>,
    pub(crate) backend: Arc<Backend>,
    pub(crate) clock: Arc<AtomicU64>,
    pub(crate) keeper: Keeper,
    pub(crate) log: Arc<Recorded>,
}

fn alias(purpose: &str) -> String {
    format!("sylo.{TAG}.{purpose}")
}

fn bytes(value: &Tape, name: &str) -> Vec<u8> {
    core::bytes(value, name).unwrap_or_else(|_| panic!("no {name} in {value:?}"))
}

/// Signs `kind` of `members` with the device's key of `role`, as the window's page does.
fn sign(core: &Core, keys: &SoftKeys, device: &Tape, kind: &str, members: Tape, role: &str) -> Vec<u8> {
    let prepared = core
        .call("device.prepare", vec![("handle", device.clone()), ("type", Tape::text(kind)), ("members", members), ("role", Tape::text(role))])
        .expect("prepared");
    let message = bytes(&prepared, "message");
    let signature = if role == "background" { keys.sign_now(&alias(role), &message) } else { keys.check("test").sign(&alias(role), &message) }.expect("signed");
    let args = vec![
        ("handle", device.clone()),
        ("type", Tape::text(kind)),
        ("role", Tape::text(role)),
        ("body", Tape::Bytes(bytes(&prepared, "body"))),
        ("signature", Tape::Bytes(signature)),
    ];
    bytes(&core.call("device.finish", args).expect("finished"), "signed")
}

/// A new account on a device with software keys, whose second head takes its Sylo in, its vault kept as the window keeps it.
pub(crate) fn home(name: &str) -> Home {
    home_of(name, false)
}

/// The same, on a device that can sign a rotation when `trusted`: no development device, and a `biometric` key in its genesis, which the
/// chain trusts (crypto objects spec, rule 331).
fn home_of(name: &str, trusted: bool) -> Home {
    let dir = TempDir::new(name);
    let keys = SoftKeys::new(dir.path().join("keys"), Arc::new(Yes), true);
    let roles: &[&str] = if trusted { &["background", "biometric", "passcode"] } else { &["background", "passcode"] };
    let listed: Vec<Tape> = roles
        .iter()
        .map(|role| {
            // Software keys have no key bound to a fingerprint: the chain goes by the role the entry lists, and a checked key stands in.
            let purpose = if *role == "background" { Purpose::Background } else { Purpose::Passcode };
            let made = keys.generate(&alias(role), purpose).expect("a key");
            map(vec![("role", Tape::text(role)), ("pk", Tape::bytes(&made.public))])
        })
        .collect();
    let vault_pk = keys.generate(&alias("vault"), Purpose::Vault).expect("a vault key").public;
    let core = Core::open("local").expect("a core");
    let mut made = vec![("keys", Tape::Array(listed))];
    if !trusted {
        made.push(("marker", Tape::text("dev")));
    }
    let created = core.call("device.create", made).expect("a device");
    let device = core::member(&created, "handle").cloned().expect("its handle");
    let plans = ["connectors", "conversation", "core", "files", "profile"]
        .into_iter()
        .map(|scope| map(vec![("scope", Tape::text(scope)), ("epoch", Tape::Int(1)), ("from", int(T0))]))
        .collect();
    let genesis =
        bytes(&core.call("device.genesis", vec![("handle", device.clone()), ("at", int(T0)), ("epochs", Tape::Array(plans))]).expect("a genesis"), "head");
    let opened = core.call("chain.open", vec![("heads", core::byte_list(std::slice::from_ref(&genesis))), ("pinned", Tape::Null)]).expect("its chain");
    let chain = core::member(&opened, "handle").cloned().expect("a chain");
    let info = core.call("device.info", vec![("handle", device.clone())]).expect("its info");
    let id: [u8; 16] = core::array(&info, "id").expect("its id");
    let account: [u8; 32] = core::array(&opened, "account").expect("its account");
    let statement = map(vec![
        ("account", Tape::bytes(&account)),
        ("prev", Tape::Bytes(bytes(&opened, "head"))),
        ("seq", Tape::Int(1)),
        ("to", Tape::bytes(&id)),
        ("at", int(T0 + HOUR)),
    ]);
    let statement = sign(&core, &keys, &device, "home", statement, "passcode");
    let taken = core
        .call(
            "device.sign_home_head",
            vec![("handle", device.clone()), ("chain", chain), ("statement", Tape::Bytes(statement)), ("home", Tape::bytes(&id)), ("at", int(T0 + DAY))],
        )
        .expect("the head that takes it in");
    let head = bytes(&taken, "head");
    let sealed = core.call("device.seal_vault", vec![("handle", device), ("vaultPk", Tape::bytes(&vault_pk))]).expect("its vault");
    keys.store(&format!("sylo.vault.{TAG}"), &bytes(&sealed, "vault")).expect("kept");
    let heads = vec![genesis, head];
    let reopened = core.call("chain.open", vec![("heads", core::byte_list(&heads)), ("pinned", Tape::Null)]).expect("the chain");
    let pin: [u8; 32] = core::array(&reopened, "head").expect("its head");
    let hosted =
        Hosted { account, device: id, tag: String::from(TAG), environment: String::from("local"), backend: String::from("http://127.0.0.1:1"), pin: (1, pin) };
    let backend = Arc::new(Backend { heads: Mutex::new(heads.clone()), ..Backend::default() });
    let clock = Arc::new(AtomicU64::new(T0 + 2 * DAY));
    let log = Arc::new(Recorded::default());
    let keeper = keeper(dir.path(), &keys, &hosted, &backend, &clock, &log);
    Home { dir, keys, hosted, heads, backend, clock, keeper, log }
}

fn keeper(folder: &Path, keys: &SoftKeys, hosted: &Hosted, backend: &Arc<Backend>, clock: &Arc<AtomicU64>, log: &Arc<Recorded>) -> Keeper {
    let (keys, ticking) = (Box::new(keys.clone()) as Box<dyn Store>, Arc::clone(clock));
    let sink: Arc<dyn crate::home::logs::Sink> = Arc::clone(log) as Arc<dyn crate::home::logs::Sink>;
    Keeper::new(hosted.clone(), folder, keys, Box::new(Net(Arc::clone(backend))), Box::new(move || ticking.load(Ordering::SeqCst)), sink).expect("a keeper")
}

/// The answer to one operation, its status and body.
fn ask(keeper: &Keeper, operation: Operation, method: &str, target: &str, body: &Value) -> (u16, Value) {
    let text = body.to_string();
    let body = if body.is_null() { Vec::new() } else { text.into_bytes() };
    let reply = keeper.answer(operation, &Call { method, target, headers: &[], body: &body });
    (reply.status, serde_json::from_slice(&reply.body).unwrap_or(Value::Null))
}

impl Home {
    fn now(&self) -> u64 {
        self.clock.load(Ordering::SeqCst)
    }

    fn account(&self) -> String {
        b64u::encode(&self.hosted.account)
    }

    /// A core with the device opened and its chain, as the person's window has them.
    fn window(&self) -> (Core, Tape, Tape) {
        let core = Core::open("local").expect("a core");
        let device = super::device::Device::open(&core, &self.keys, &self.hosted).expect("the device").handle();
        let opened = core.call("chain.open", vec![("heads", core::byte_list(&self.heads)), ("pinned", Tape::Null)]).expect("the chain");
        let chain = core::member(&opened, "handle").cloned().expect("a chain");
        (core, device, chain)
    }

    /// A routine intent, every day at 08:00 UTC, signed with the presence key as a routine card is.
    fn routine(&self, releases: u64) -> Vec<u8> {
        let (core, device, _) = self.window();
        let members = map(vec![
            ("kind", Tape::text("routine")),
            ("account", Tape::bytes(&self.hosted.account)),
            ("bundle", Tape::bytes(&self.hosted.pin.1)),
            ("scopes", Tape::Array(vec![map(vec![("scope", Tape::text("core")), ("epoch", Tape::Int(1))])])),
            ("nbf", int(T0 + DAY)),
            ("exp", int(T0 + 20 * DAY)),
            ("reads", Tape::Int(100)),
            ("releases", int(releases)),
            ("routine", Tape::text("AAECAwQFBgcICQoLDA0ODw")),
            ("schedule", map(vec![("tz", Tape::text("UTC")), ("at", Tape::Array(vec![int(AT_MINUTES)]))])),
        ]);
        sign(&core, &self.keys, &device, "intent", members, "passcode")
    }

    /// A session intent, the person using the app at `at`: a stamp.
    fn session(&self, at: u64) -> Vec<u8> {
        let (core, device, _) = self.window();
        let members = map(vec![
            ("kind", Tape::text("session")),
            ("account", Tape::bytes(&self.hosted.account)),
            ("bundle", Tape::bytes(&self.hosted.pin.1)),
            ("scopes", Tape::Array(vec![map(vec![("scope", Tape::text("core")), ("epoch", Tape::Int(1))])])),
            ("nbf", int(at)),
            ("exp", int(at + HOUR)),
            ("reads", Tape::Int(100)),
            ("aud", Tape::bytes(&[9; 32])),
        ]);
        sign(&core, &self.keys, &device, "intent", members, "passcode")
    }

    /// The runtime's activation, and its ticket from the keeper.
    fn runtime(&self) -> (Core, Tape, Vec<u8>, Vec<u8>) {
        let core = Core::open("local").expect("the runtime's core");
        let made = core.call("activation.create", vec![]).expect("an activation");
        let handle = core::member(&made, "handle").cloned().expect("its handle");
        let key_object = bytes(&made, "keyObject");
        let key = bytes(&core.call("activation.channel_key", vec![("handle", handle.clone())]).expect("its channel key"), "key");
        let (status, answer) =
            ask(&self.keeper, Operation::Ticket, "POST", "/ticket", &json!({ "activation": b64u::encode(&key_object), "key": b64u::encode(&key) }));
        assert_eq!(status, 200, "{answer}");
        let ticket = b64u::decode(answer["ticket"].as_str().expect("a ticket")).expect("bytes");
        (core, handle, key_object, ticket)
    }

    fn edge_time(&self, time: u64) {
        assert_eq!(ask(&self.keeper, Operation::Clock, "POST", "/clock", &json!({ "time": time })).0, 200);
    }

    fn stamp(&self, at: u64) -> (u16, Value) {
        let target = format!("/release/v1/stamp/{}", self.account());
        ask(&self.keeper, Operation::Release(Release::Stamp), "POST", &target, &json!({ "intent": b64u::encode(&self.session(at)) }))
    }

    /// The person used the app at `at`: its session intent passed on to the keeper then, as the runtime passes each one it takes.
    fn used_at(&self, at: u64) {
        let now = self.now();
        self.clock.store(at, Ordering::SeqCst);
        let (status, answer) = self.stamp(at);
        assert_eq!(status, 200, "{answer}");
        self.clock.store(now, Ordering::SeqCst);
    }

    fn redeem(&self, intent: &[u8], activation: &[u8], occurrence: u64) -> (u16, Value) {
        let target = format!("/release/v1/redeem/{}", self.account());
        let body = json!({ "intent": b64u::encode(intent), "activation": b64u::encode(activation), "occurrence": occurrence });
        ask(&self.keeper, Operation::Release(Release::Redeem), "POST", &target, &body)
    }

    fn logged(&self) -> usize {
        self.backend.sent.lock().unwrap_or_else(PoisonError::into_inner).iter().filter(|asked| asked.url.ends_with("/v1/unlock-log")).count()
    }

    /// The morning of day `n` at 08:00 UTC, and the clock set just after it.
    fn morning(&self, n: u64) -> u64 {
        let occurrence = T0 + n * DAY + AT_MINUTES * 60_000;
        self.clock.store(occurrence + 60_000, Ordering::SeqCst);
        occurrence
    }
}

#[test]
fn a_ticket_and_a_tunnel_proof_are_signed_for_the_runtime_by_the_home_device_alone() {
    let home = home("hk-ticket");
    let (_runtime, _, _, ticket) = home.runtime();
    let (window, _, chain_here) = home.window();
    let verified = window
        .call("home_ticket.verify", vec![("chain", chain_here.clone()), ("ticket", Tape::bytes(&ticket)), ("now", int(home.now()))])
        .expect("a ticket the relay and devices take");
    assert_eq!(bytes(&verified, "device"), home.hosted.device.to_vec());
    assert_eq!(core::uint(&verified, "exp").expect("exp") - core::uint(&verified, "at").expect("at"), DAY);
    let id = bytes(&verified, "id");
    let (status, answer) =
        ask(&home.keeper, Operation::TunnelProof, "POST", "/tunnel-proof", &json!({ "challenge": b64u::encode(&[7; 32]), "ticket": b64u::encode(&[1; 32]) }));
    assert_eq!((status, answer["error"].as_str()), (409, Some("wrong_ticket")), "a proof only for its own newest ticket");
    let (status, answer) =
        ask(&home.keeper, Operation::TunnelProof, "POST", "/tunnel-proof", &json!({ "challenge": b64u::encode(&[7; 32]), "ticket": b64u::encode(&id) }));
    assert_eq!(status, 200, "{answer}");
    let proof = b64u::decode(answer["proof"].as_str().expect("a proof")).expect("bytes");
    window
        .call(
            "tunnel_proof.verify",
            vec![
                ("chain", chain_here),
                ("proof", Tape::Bytes(proof)),
                ("challenge", Tape::bytes(&[7; 32])),
                ("ticket", Tape::Bytes(id)),
                ("now", int(home.now())),
                ("last", Tape::Null),
            ],
        )
        .expect("a proof the relay takes");
    let (status, _) = ask(&home.keeper, Operation::Ticket, "POST", "/ticket", &json!({ "activation": "AAAA", "key": b64u::encode(&[1; 32]) }));
    assert_eq!(status, 400, "an activation that isn't one");
    let (status, _) = ask(&home.keeper, Operation::Ticket, "POST", "/ticket", &json!({ "activation": "AAAA", "key": "AA", "more": 1 }));
    assert_eq!(status, 400, "a member no ticket takes");
}

/// `not_home` is the backend's word that this computer isn't the home, or a head the keeper verified without it: a chain it can't read, or an answer
/// it can't place, is `unavailable`, as a runtime holding a leave takes `not_home` as a sign to read the chain (home spec, rules 65 and 68).
#[test]
fn no_ticket_is_signed_while_the_newest_head_names_no_home_here_and_a_chain_that_cant_be_read_is_no_such_word() {
    let ticket = |home: &Home| {
        let core = Core::open("local").expect("a core");
        let made = core.call("activation.create", vec![]).expect("an activation");
        let (status, answer) = ask(
            &home.keeper,
            Operation::Ticket,
            "POST",
            "/ticket",
            &json!({ "activation": b64u::encode(&bytes(&made, "keyObject")), "key": b64u::encode(&[3; 32]) }),
        );
        (status, answer["error"].as_str().map(String::from))
    };
    let not_home = (409, Some(String::from("not_home")));
    let unavailable = (503, Some(String::from("unavailable")));
    // The backend serves the genesis alone, behind the take-in's pin: no chain the keeper can check, so no word on the home.
    let behind = home("hk-not-home-behind");
    behind.backend.heads.lock().unwrap_or_else(PoisonError::into_inner).truncate(1);
    assert_eq!(ticket(&behind), unavailable);
    for (status, code, answer) in [(403, "not_the_home", &not_home), (403, "proof_refused", &not_home), (500, "internal", &unavailable)] {
        let refused = home("hk-not-home-refused");
        *refused.backend.refuse_bundle.lock().unwrap_or_else(PoisonError::into_inner) = Some((status, code));
        assert_eq!(&ticket(&refused), answer, "{status} {code}");
    }
    // The head without the home, stored: the newest chain names no home here.
    let left = home("hk-not-home-left");
    let head = b64u::decode(&left.sign_leave().head).expect("the head");
    left.backend.heads.lock().unwrap_or_else(PoisonError::into_inner).push(head);
    assert_eq!(ticket(&left), not_home);
}

#[test]
fn a_routine_is_released_to_the_runtime_logged_first_and_served_again_from_its_receipt() {
    let home = home("hk-release");
    let (runtime, activation, key_object, _) = home.runtime();
    let intent = home.routine(10);
    let occurrence = home.morning(3);
    home.edge_time(home.now());
    home.used_at(home.now() - HOUR);
    let open = super::core::open_now();
    let (status, answer) = home.redeem(&intent, &key_object, occurrence);
    assert_eq!((status, answer["retry"].as_bool()), (200, Some(false)), "{answer}");
    assert_eq!(home.logged(), 1, "the release's entry went to the Unlock Log before the answer");
    assert_eq!(super::core::open_now(), open, "no instance of the core outlives the request: the root key's is ended");
    // The runtime opens it against the home device's background key, never the key-release Worker's key set.
    let receipt = b64u::decode(answer["receipt"].as_str().expect("a receipt")).expect("bytes");
    let release = b64u::decode(answer["release"].as_str().expect("a release")).expect("bytes");
    let opened = runtime.call("chain.open", vec![("heads", core::byte_list(&home.heads)), ("pinned", Tape::Null)]).expect("its chain");
    let chain = core::member(&opened, "handle").cloned().expect("a chain");
    let released = runtime
        .call(
            "activation.open_home_release",
            vec![
                ("handle", activation),
                ("chain", chain),
                ("receipt", Tape::Bytes(receipt.clone())),
                ("intent", Tape::bytes(&intent)),
                ("release", Tape::Bytes(release)),
            ],
        )
        .expect("the runtime opens the release");
    assert_eq!(super::core::ScopeEpoch::list(&released, "released").expect("scopes").len(), 1);
    // Asked again by the same activation within the occurrence: the kept receipt, logged once.
    let (status, again) = home.redeem(&intent, &key_object, occurrence);
    assert_eq!((status, again["retry"].as_bool()), (200, Some(true)), "{again}");
    assert_eq!(again["receipt"], answer["receipt"]);
    assert_eq!(home.logged(), 1);
    let state = ask(&home.keeper, Operation::Release(Release::State), "GET", &format!("/release/v1/state/{}", home.account()), &Value::Null).1;
    assert_eq!(state["receipts"]["seq"], 1);
    assert_eq!(state["pin"]["seq"], 1);
    // A keeper started again (the agent's restart) keeps what it served: its budgets and receipt chain survive it.
    let again = keeper(home.dir.path(), &home.keys, &home.hosted, &home.backend, &home.clock, &home.log);
    let state = ask(&again, Operation::Release(Release::State), "GET", &format!("/release/v1/state/{}", home.account()), &Value::Null).1;
    assert_eq!(state["receipts"]["seq"], 1);
}

#[test]
fn a_release_the_unlock_log_didnt_take_is_unavailable_and_leaves_nothing_recorded() {
    let home = home("hk-unlogged");
    let (_runtime, _, key_object, _) = home.runtime();
    let intent = home.routine(10);
    let occurrence = home.morning(3);
    home.edge_time(home.now());
    home.used_at(home.now());
    home.backend.refuse_log.store(true, Ordering::SeqCst);
    let (status, answer) = home.redeem(&intent, &key_object, occurrence);
    assert_eq!((status, answer["error"].as_str()), (503, Some("unavailable")));
    let state = ask(&home.keeper, Operation::Release(Release::State), "GET", &format!("/release/v1/state/{}", home.account()), &Value::Null).1;
    assert!(state.get("receipts").is_none(), "no receipt chain moved: {state}");
    home.backend.refuse_log.store(false, Ordering::SeqCst);
    // A full log is a log the entry didn't reach: no release goes past it (key release spec, rule 63).
    home.backend.full_log.store(true, Ordering::SeqCst);
    let (status, answer) = home.redeem(&intent, &key_object, occurrence);
    assert_eq!((status, answer["error"].as_str()), (503, Some("unavailable")), "a log at its day's cap");
    let state = ask(&home.keeper, Operation::Release(Release::State), "GET", &format!("/release/v1/state/{}", home.account()), &Value::Null).1;
    assert!(state.get("receipts").is_none(), "still nothing recorded: {state}");
    home.backend.full_log.store(false, Ordering::SeqCst);
    let (status, answer) = home.redeem(&intent, &key_object, occurrence);
    assert_eq!((status, answer["retry"].as_bool()), (200, Some(false)), "asked again within the window, released afresh: {answer}");
    let state = ask(&home.keeper, Operation::Release(Release::State), "GET", &format!("/release/v1/state/{}", home.account()), &Value::Null).1;
    assert_eq!(state["receipts"]["seq"], 1, "the first receipt of the chain");
}

#[test]
fn routines_pause_after_72_hours_without_the_person_and_the_keepers_own_work_never_counts() {
    let home = home("hk-inactive");
    let (_runtime, _, key_object, _) = home.runtime();
    let intent = home.routine(10);
    let occurrence = home.morning(6);
    home.edge_time(home.now());
    // Tickets, tunnel proofs and host requests the keeper made are no stamps.
    let (status, answer) = home.redeem(&intent, &key_object, occurrence);
    assert_eq!((status, answer["error"].as_str()), (403, Some("inactive")), "no stamp at all");
    home.used_at(home.now() - 72 * HOUR);
    let (status, answer) = home.redeem(&intent, &key_object, occurrence);
    assert_eq!((status, answer["error"].as_str()), (403, Some("inactive")), "the last use exactly 72 hours ago");
    home.used_at(home.now() - 72 * HOUR + 60_000);
    assert_eq!(home.redeem(&intent, &key_object, occurrence).0, 200, "a use within 72 hours");
    // A stamp's time never runs ahead of the keeper's clock.
    let (status, _) = home.stamp(home.now() + 10 * DAY);
    assert_eq!(status, 403, "a session intent from the future doesn't verify: {status}");
}

#[test]
fn the_keeper_refuses_releases_while_its_clock_is_off_the_edges() {
    let home = home("hk-clock");
    let (_runtime, _, key_object, _) = home.runtime();
    let intent = home.routine(10);
    let occurrence = home.morning(3);
    home.used_at(home.now());
    let (status, answer) = home.redeem(&intent, &key_object, occurrence);
    assert_eq!((status, answer["error"].as_str()), (503, Some("unavailable")), "no edge time yet");
    home.edge_time(home.now() + 300_001);
    let (status, answer) = home.redeem(&intent, &key_object, occurrence);
    assert_eq!((status, answer["error"].as_str()), (503, Some("clock_skew")), "five minutes and a millisecond off");
    home.edge_time(home.now() - 300_001);
    assert_eq!(home.redeem(&intent, &key_object, occurrence).1["error"], "clock_skew", "behind as well as ahead");
    home.edge_time(home.now() + 300_000);
    assert_eq!(home.redeem(&intent, &key_object, occurrence).0, 200, "five minutes is within");
    home.clock.fetch_add(600_001, Ordering::SeqCst);
    let later = home.redeem(&intent, &key_object, occurrence);
    assert_eq!(later.1["error"], "unavailable", "an edge time older than ten minutes is none");
}

#[test]
fn only_the_runtimes_own_activation_gets_a_release_and_a_cancelled_routine_none() {
    let home = home("hk-cancel");
    let (_runtime, _, key_object, _) = home.runtime();
    let intent = home.routine(10);
    let occurrence = home.morning(3);
    home.edge_time(home.now());
    home.used_at(home.now());
    let other = Core::open("local").expect("a core");
    let stranger = bytes(&other.call("activation.create", vec![]).expect("another activation"), "keyObject");
    let (status, answer) = home.redeem(&intent, &stranger, occurrence);
    assert_eq!((status, answer["error"].as_str(), answer["detail"].as_str()), (400, Some("activation_refused"), Some("wrong_audience")));
    // The routine stopped on a device: the statement reaches the keeper's cancel route, which keeps it for good.
    let (core, device, _) = home.window();
    let statement = map(vec![
        ("account", Tape::bytes(&home.hosted.account)),
        ("bundle", Tape::bytes(&home.hosted.pin.1)),
        ("routine", Tape::text("AAECAwQFBgcICQoLDA0ODw")),
        ("at", int(home.now())),
    ]);
    let cancel = sign(&core, &home.keys, &device, "cancel", statement, "passcode");
    let target = format!("/release/v1/cancel/{}", home.account());
    let (status, answer) = ask(&home.keeper, Operation::Release(Release::Cancel), "POST", &target, &json!({ "cancel": b64u::encode(&cancel) }));
    assert_eq!((status, answer["cancel"].as_str()), (200, Some("recorded")), "{answer}");
    let (status, answer) = home.redeem(&intent, &key_object, occurrence);
    assert_eq!((status, answer["error"].as_str(), answer["detail"].as_str()), (403, Some("intent_refused"), Some("cancelled")));
    let again = keeper(home.dir.path(), &home.keys, &home.hosted, &home.backend, &home.clock, &home.log);
    let target = format!("/release/v1/redeem/{}", home.account());
    let reply = again.answer(Operation::Release(Release::Redeem), &Call { method: "POST", target: &target, headers: &[], body: b"{}" });
    assert_eq!(reply.status, 400, "a body with no intent");
    let other_account = ask(&home.keeper, Operation::Release(Release::State), "GET", "/release/v1/state/AAAA", &Value::Null);
    assert_eq!(other_account.0, 400, "another account's address");
}

#[test]
fn host_requests_go_out_signed_for_the_listed_routes_alone() {
    let home = home("hk-backend");
    home.runtime();
    let now = home.now();
    let headers = |extra: &[(&str, &str)]| {
        let mut all = vec![
            (String::from("sylo-account"), home.account()),
            (String::from("sylo-time"), now.to_string()),
            (String::from("sylo-nonce"), b64u::encode(&[4; 16])),
            (String::from("content-type"), String::from("application/json")),
        ];
        all.extend(extra.iter().map(|(name, value)| (String::from(*name), String::from(*value))));
        all
    };
    let plain = headers(&[]);
    let reply = home.keeper.answer(Operation::Backend, &Call { method: "POST", target: "/backend/v1/notify", headers: &plain, body: b"{}" });
    assert_eq!(reply.status, 200);
    assert!(reply.headers.iter().any(|(name, value)| name == "sylo-api-version" && value == "1.21"), "the backend's headers passed back");
    let sent = home.backend.sent.lock().unwrap_or_else(PoisonError::into_inner).last().cloned().expect("sent");
    assert_eq!(sent.url, "http://127.0.0.1:1/v1/notify");
    let proof = sent.headers.iter().find(|(name, _)| name == "sylo-host-proof").map(|(_, value)| b64u::decode(value).expect("bytes")).expect("a proof");
    let (window, _, chain) = home.window();
    let digest = bytes(
        &window
            .call("request.digest", vec![("method", Tape::text("POST")), ("target", Tape::text("/v1/notify")), ("body", Tape::bytes(b"{}"))])
            .expect("a digest"),
        "digest",
    );
    let verified = window
        .call("request_proof.verify", vec![("chain", chain), ("proof", Tape::Bytes(proof)), ("request", Tape::Bytes(digest)), ("presence", Tape::Bool(false))])
        .expect("a proof the backend takes");
    assert_eq!(core::text(&verified, "role").as_deref(), Ok("background"));
    assert_eq!(core::uint(&verified, "at").expect("at"), now, "the runtime's Sylo-Time");
    assert_eq!(bytes(&verified, "nonce"), vec![4; 16], "the runtime's Sylo-Nonce");
    let before = home.backend.sent.lock().unwrap_or_else(PoisonError::into_inner).len();
    for (method, target, headers) in [
        ("POST", "/backend/v1/intents", plain.clone()),
        ("POST", "/backend/v1/notify", headers(&[("sylo-intent", "x")])),
        ("POST", "/backend/v1/notify", headers(&[("authorization", "Bearer x")])),
    ] {
        let reply = home.keeper.answer(Operation::Backend, &Call { method, target, headers: &headers, body: b"{}" });
        assert_eq!((reply.status, String::from_utf8_lossy(&reply.body).into_owned()), (403, String::from(r#"{"error":"not_allowed"}"#)), "{target}");
    }
    assert_eq!(home.backend.sent.lock().unwrap_or_else(PoisonError::into_inner).len(), before, "nothing refused went out");
    // Outside a take-in, a move statement the runtime names is never sent.
    let moving = headers(&[("sylo-move", "AAAA")]);
    assert_eq!(home.keeper.answer(Operation::Backend, &Call { method: "POST", target: "/backend/v1/notify", headers: &moving, body: b"{}" }).status, 200);
    let sent = home.backend.sent.lock().unwrap_or_else(PoisonError::into_inner).last().cloned().expect("sent");
    assert!(sent.headers.iter().all(|(name, _)| name != "sylo-move"), "{:?}", sent.headers);
}

#[test]
fn the_runtime_gets_the_port_and_the_per_boot_secret_from_the_bridge_and_the_host_from_a_private_file() {
    let dir = TempDir::new("hk-local");
    let local = Arc::new(Local::new(dir.path()).expect("a secret"));
    let answers = Answers { keeper: None, local: Arc::clone(&local) };
    let call = Call { method: "GET", target: "/local", headers: &[], body: &[] };
    assert_eq!(answers.answer(Operation::Local, &call).status, 503, "no port before the runtime listens");
    assert!(!dir.path().join(super::LOCAL_FILE).exists());
    local.set_port(48123);
    let reply = answers.answer(Operation::Local, &call);
    let answer: Value = serde_json::from_slice(&reply.body).expect("json");
    assert_eq!(answer["port"], 48123);
    let secret = b64u::decode(answer["secret"].as_str().expect("a secret")).expect("bytes");
    assert_eq!(secret.len(), 32);
    let file = dir.path().join(super::LOCAL_FILE);
    #[cfg(unix)]
    assert_eq!(std::os::unix::fs::PermissionsExt::mode(&std::fs::metadata(&file).expect("the file").permissions()) & 0o777, 0o600, "only the person reads it");
    #[cfg(windows)]
    assert!(crate::home::private::look(&file).expect("the file").private, "only the person reads it");
    let written: Value = serde_json::from_slice(&std::fs::read(&file).expect("read")).expect("json");
    assert_eq!((&written["port"], &written["secret"]), (&answer["port"], &answer["secret"]), "the host reads what the runtime is told");
    // The agent's secret goes to the runtime over the bridge alone, never into the host's file (home spec, rule 43).
    assert_eq!(b64u::decode(answer["agent"].as_str().expect("the agent's secret")).expect("bytes").len(), 32);
    assert!(written.get("agent").is_none());
    local.set_port(0);
    assert!(!file.exists(), "gone while no runtime listens");
    let other = Local::new(dir.path()).expect("another start");
    other.set_port(1);
    let again: Value = serde_json::from_slice(&std::fs::read(&file).expect("read")).expect("json");
    assert_ne!(again["secret"], answer["secret"], "a new secret at each start of the agent");
    let none = answers.answer(Operation::Ticket, &Call { method: "POST", target: "/ticket", headers: &[], body: b"{}" });
    assert_eq!(none.status, 503, "with no device here, nothing is signed");
}

/// A move in (home spec, rule 51): the account's chain is its genesis alone, the take-in's keeper pinned there, and the move statement its
/// presence key signed, `exp` 30 minutes on; the move's record beside it at its import stage.
pub(crate) struct MoveIn {
    pub(crate) home: Home,
    pub(crate) keeper: Keeper,
    pub(crate) statement: Vec<u8>,
    pub(crate) record: std::path::PathBuf,
}

fn move_statement(home: &Home, account: &[u8; 32], at: u64) -> Vec<u8> {
    let (core, device, _) = home.window();
    let members = map(vec![
        ("account", Tape::bytes(account)),
        ("bundle", Tape::bytes(&home.heads_genesis_id())),
        ("to", Tape::bytes(&home.hosted.device)),
        ("nonce", Tape::bytes(&[4; 16])),
        ("at", int(at)),
        ("exp", int(at + 1_800_000)),
    ]);
    sign(&core, &home.keys, &device, "home-move", members, "passcode")
}

/// A package a cloud's activation signed for a move: its manifest, what the activation's key object is, and the part it names, which the backend serves as the
/// package's.
#[cfg(target_os = "windows")]
pub(crate) struct CloudPackage {
    pub(crate) manifest: Vec<u8>,
    pub(crate) activation: Vec<u8>,
    pub(crate) package: [u8; 16],
}

#[cfg(target_os = "windows")]
impl Home {
    /// A package of one part, `part`, whose manifest the cloud's activation signs for the move of statement `statement`, as the cloud's Sylo does (crypto
    /// objects rule 283), for the backend to serve. It opens to nothing: the part is sealed to no key.
    pub(crate) fn cloud_package(&self, statement: &[u8], part: &[u8]) -> CloudPackage {
        let package = [6_u8; 16];
        let core = Core::open("local").expect("a core");
        let decoded = core.call("object.decode", vec![("type", Tape::text("home-move")), ("bytes", Tape::bytes(statement))]).expect("the statement");
        let made = core.call("activation.create", vec![]).expect("an activation");
        let handle = core::member(&made, "handle").cloned().expect("its handle");
        let hash: [u8; 32] = ring::digest::digest(&ring::digest::SHA256, part).as_ref().try_into().expect("32 bytes");
        let parts = Tape::Array(vec![map(vec![("hash", Tape::bytes(&hash)), ("size", int(part.len() as u64))])]);
        let signed = core
            .call(
                "activation.sign_manifest",
                vec![
                    ("handle", handle),
                    ("account", Tape::bytes(&self.hosted.account)),
                    ("bundle", Tape::bytes(&self.heads_genesis_id())),
                    ("package", Tape::bytes(&package)),
                    ("move", Tape::Bytes(core::bytes(&decoded, "id").expect("its id"))),
                    ("seq", int(1)),
                    ("storage", int(1)),
                    ("parts", parts),
                    ("at", int(self.now())),
                ],
            )
            .expect("the manifest");
        let id = format!("pkg-{}-0", b64u::encode(&package));
        self.backend.packages.lock().unwrap_or_else(PoisonError::into_inner).insert(id, (part.to_vec(), 1));
        CloudPackage { manifest: bytes(&signed, "manifest"), activation: bytes(&made, "keyObject"), package }
    }
}

impl Home {
    fn heads_genesis_id(&self) -> [u8; 32] {
        let core = Core::open("local").expect("a core");
        let opened = core.call("chain.open", vec![("heads", core::byte_list(&self.heads[..1])), ("pinned", Tape::Null)]).expect("the genesis");
        core::array(&opened, "head").expect("its id")
    }

    /// A runtime's activation key object, made in a core of its own.
    fn activation(&self) -> (Core, Tape, Vec<u8>) {
        let core = Core::open("local").expect("the runtime's core");
        let made = core.call("activation.create", vec![]).expect("an activation");
        let handle = core::member(&made, "handle").cloned().expect("its handle");
        let key_object = bytes(&made, "keyObject");
        (core, handle, key_object)
    }

    fn move_keys(keeper: &Keeper, activation: &[u8], purpose: &str) -> (u16, Value) {
        ask(keeper, Operation::Move, "POST", "/move", &json!({ "activation": b64u::encode(activation), "for": purpose }))
    }
}

fn move_in(name: &str) -> MoveIn {
    let home = home(name);
    let record = home.dir.path().join(crate::home::move_in::FILE);
    move_in_of(home, record)
}

/// A move in of `home`, its record at `record`, for a move statement of `home`'s clock now.
pub(crate) fn move_in_of(home: Home, record: std::path::PathBuf) -> MoveIn {
    // Before the commit the backend serves the genesis alone.
    home.backend.heads.lock().unwrap_or_else(PoisonError::into_inner).truncate(1);
    let statement = move_statement(&home, &home.hosted.account, home.now());
    let id = {
        let core = Core::open("local").expect("a core");
        let decoded = core.call("object.decode", vec![("type", Tape::text("home-move")), ("bytes", Tape::bytes(&statement))]).expect("decoded");
        core::array::<32>(&decoded, "id").expect("its id")
    };
    let moving = crate::home::move_in::Moving::begun(
        &home.account(),
        &b64u::encode(&home.hosted.device),
        &b64u::encode(&statement),
        &b64u::encode(&id),
        home.now() + 1_800_000,
        home.now(),
    );
    crate::home::move_in::write(&record, &moving).expect("the move's record");
    let pinned = Hosted { pin: (0, home.heads_genesis_id()), ..home.hosted.clone() };
    let folder = home.dir.path().join("move-keeper");
    std::fs::create_dir_all(&folder).expect("its folder");
    let keeper = keeper(&folder, &home.keys, &pinned, &home.backend, &home.clock, &home.log).moving(record.clone(), Some(statement.clone()));
    MoveIn { home, keeper, statement, record }
}

#[test]
fn the_take_ins_keeper_signs_one_session_intent_for_core_alone_for_each_activation_logged_first_and_sealed_to_it() {
    let moving = move_in("hk-move-import");
    let (runtime, handle, activation) = moving.home.activation();
    let logged = moving.home.logged();
    let (status, answer) = Home::move_keys(&moving.keeper, &activation, "import");
    assert_eq!(status, 200, "{answer}");
    assert_eq!(moving.home.logged(), logged + 1, "logged in the Unlock Log before it is given");
    let intent = b64u::decode(answer["intent"].as_str().expect("an intent")).expect("bytes");
    let sealed = b64u::decode(answer["keys"].as_str().expect("its keys")).expect("bytes");
    // The runtime opens it as a session's keys, for `core` alone, against its own chain.
    let opened = runtime.call("chain.open", vec![("heads", core::byte_list(&moving.home.heads[..1])), ("pinned", Tape::Null)]).expect("the chain");
    let chain = core::member(&opened, "handle").cloned().expect("a chain");
    let summary = runtime
        .call(
            "activation.open_intent_keys",
            vec![("handle", handle), ("chain", chain), ("intent", Tape::Bytes(intent)), ("now", int(moving.home.now())), ("sealed", Tape::Bytes(sealed))],
        )
        .expect("opened");
    assert_eq!(core::text(&summary, "kind").expect("its kind"), "session");
    let Some(Tape::Array(released)) = core::member(&summary, "released") else { panic!("no scopes: {summary:?}") };
    assert!(released.iter().all(|scope| core::member(scope, "scope") == Some(&Tape::text("core"))), "core alone: {released:?}");
    // Every host request of the take-in's keeper went under the statement.
    let sent = moving.home.backend.sent.lock().unwrap_or_else(PoisonError::into_inner).clone();
    let statement = b64u::encode(&moving.statement);
    assert!(sent.iter().all(|asked| asked.headers.iter().any(|(name, value)| name == "sylo-move" && *value == statement)), "under Sylo-Move");
    // A second in the same activation is refused; another activation (a runtime started again) gets its own.
    assert_eq!(Home::move_keys(&moving.keeper, &activation, "import").1["error"], json!("already_issued"));
    let (_, _, again) = moving.home.activation();
    assert_eq!(Home::move_keys(&moving.keeper, &again, "import").0, 200);
    assert_eq!(Home::move_keys(&moving.keeper, &again, "tail").1["error"], json!("not_moving"), "the take-in's keeper gives no tail");
    let record = crate::home::move_in::read(&moving.record).expect("the record");
    assert_eq!(record.issued.len(), 2, "each intent recorded");
}

#[test]
fn the_take_ins_keeper_refuses_a_timed_out_aborted_or_other_accounts_move_and_sends_nothing_after_it() {
    // Timed out: past the statement's 30 minutes.
    let moving = move_in("hk-move-timeout");
    let (_, _, activation) = moving.home.activation();
    moving.home.clock.fetch_add(1_800_000, Ordering::SeqCst);
    assert_eq!(Home::move_keys(&moving.keeper, &activation, "import").1["error"], json!("not_moving"));
    let get_bundle = |moving: &MoveIn| {
        let headers = vec![
            (String::from("sylo-account"), moving.home.account()),
            (String::from("sylo-time"), moving.home.now().to_string()),
            (String::from("sylo-nonce"), b64u::encode(&[1; 16])),
        ];
        moving.keeper.answer(Operation::Backend, &Call { method: "GET", target: "/backend/v1/bundle?from=0", headers: &headers, body: &[] }).status
    };
    assert_eq!(get_bundle(&moving), 403, "no read under a statement past its time");

    // Aborted: the take-in ended the move (the cloud's abort, a cancel).
    let moving = move_in("hk-move-aborted");
    let (_, _, activation) = moving.home.activation();
    assert_eq!(get_bundle(&moving), 200, "the take-in's reads under the statement, while it is current");
    crate::home::move_in::advance(&moving.record, crate::home::move_in::Stage::Ended, moving.home.now()).expect("ended");
    assert_eq!(Home::move_keys(&moving.keeper, &activation, "import").1["error"], json!("not_moving"));
    assert_eq!(get_bundle(&moving), 403, "nothing more is sent under it");

    // Another account's statement: the core refuses it against this account's chain.
    let moving = move_in("hk-move-other");
    let other = move_statement(&moving.home, &[9; 32], moving.home.now());
    let mut record = crate::home::move_in::read(&moving.record).expect("the record");
    record.statement = b64u::encode(&other);
    crate::home::move_in::write(&moving.record, &record).expect("written");
    let (_, _, activation) = moving.home.activation();
    let (status, answer) = Home::move_keys(&moving.keeper, &activation, "import");
    assert_eq!((status, answer["error"].as_str(), answer["detail"].as_str()), (409, Some("not_moving"), Some("wrong_account")));
    // And a route no move statement allows is never sent.
    let headers = vec![
        (String::from("sylo-account"), moving.home.account()),
        (String::from("sylo-time"), moving.home.now().to_string()),
        (String::from("sylo-nonce"), b64u::encode(&[2; 16])),
    ];
    let notify = moving.keeper.answer(Operation::Backend, &Call { method: "POST", target: "/backend/v1/notify", headers: &headers, body: b"{}" });
    assert_eq!(notify.status, 403);
    let _ = moving.statement;
}

#[test]
fn the_homes_keeper_signs_the_tail_once_for_each_activation_and_nothing_after_the_runtime_took_it() {
    let home = home("hk-move-tail");
    let record = home.dir.path().join(crate::home::move_in::FILE);
    let mut moving = crate::home::move_in::Moving::begun(&home.account(), &b64u::encode(&home.hosted.device), "c3RhdGVtZW50", "aWQ", home.now(), home.now());
    moving.stage = crate::home::move_in::Stage::Tail;
    crate::home::move_in::write(&record, &moving).expect("the move's record");
    let keeper = keeper(home.dir.path(), &home.keys, &home.hosted, &home.backend, &home.clock, &home.log).moving(record.clone(), None);
    let (_, _, activation) = home.activation();
    assert_eq!(Home::move_keys(&keeper, &activation, "import").1["error"], json!("not_moving"), "the home's keeper gives no import");
    let (status, answer) = Home::move_keys(&keeper, &activation, "tail");
    assert_eq!(status, 200, "{answer}");
    assert_eq!(Home::move_keys(&keeper, &activation, "tail").1["error"], json!("already_issued"), "a second in the same activation");
    // The runtime took the tail: the agent marks the move done, and nothing is signed for it again, at a later start of the agent included.
    crate::home::move_in::advance(&record, crate::home::move_in::Stage::Done, home.now()).expect("done");
    let (_, _, later) = home.activation();
    assert_eq!(Home::move_keys(&keeper, &later, "tail").1["error"], json!("not_moving"));
    let restarted = super::Keeper::new(
        home.hosted.clone(),
        home.dir.path(),
        Box::new(home.keys.clone()),
        Box::new(Net(Arc::clone(&home.backend))),
        Box::new(|| 0),
        Arc::clone(&home.log) as Arc<dyn crate::home::logs::Sink>,
    )
    .expect("a keeper")
    .moving(record, None);
    assert_eq!(Home::move_keys(&restarted, &later, "tail").1["error"], json!("not_moving"));
    // A keeper with no move gives none at all.
    assert_eq!(Home::move_keys(&home.keeper, &later, "tail").1["error"], json!("not_moving"));
}

#[test]
fn only_a_head_the_keeper_verified_moves_where_this_mac_stands_and_a_forged_one_never_does() {
    let home = home("hk-standing");
    // The runtime's ticket has the keeper fetch and pin the chain naming this Mac.
    let _runtime = home.runtime();
    assert_eq!(home.keeper.standing(), Some(super::super::leave::Standing::Home));
    let target = format!("/release/v1/cancel/{}", home.account());
    let (core, device, chain) = home.window();
    let last = core.call("chain.last", vec![("chain", chain.clone())]).expect("the last head");
    let prev = bytes(&last, "head");
    let seq = core::uint(&last, "seq").expect("its seq") + 1;
    let statement = map(vec![
        ("account", Tape::bytes(&home.hosted.account)),
        ("prev", Tape::bytes(&prev)),
        ("seq", int(seq)),
        ("from", Tape::bytes(&home.hosted.device)),
        ("at", int(home.now())),
    ]);
    let statement = sign(&core, &home.keys, &device, "home", statement, "passcode");
    let dropped = core
        .call(
            "device.sign_home_head",
            vec![
                ("handle", device.clone()),
                ("chain", chain.clone()),
                ("statement", Tape::Bytes(statement.clone())),
                ("home", Tape::Null),
                ("at", int(home.now())),
            ],
        )
        .expect("the head without the home");
    let dropped = bytes(&dropped, "head");
    // A forged head, a byte of the genuine one changed: refused, and nothing moves.
    let mut forged = dropped.clone();
    let last_byte = forged.len() - 1;
    forged[last_byte] ^= 1;
    let (status, answer) = ask(&home.keeper, Operation::Release(Release::Cancel), "POST", &target, &json!({ "head": b64u::encode(&forged) }));
    assert_eq!(status, 200, "{answer}");
    assert_ne!(answer["head"].as_str(), Some("taken"), "{answer}");
    assert_eq!(home.keeper.standing(), Some(super::super::leave::Standing::Home), "a forged head never wipes");
    // The genuine head, verified against the keeper's pin: this Mac is no longer the home, and is still listed.
    let (status, answer) = ask(&home.keeper, Operation::Release(Release::Cancel), "POST", &target, &json!({ "head": b64u::encode(&dropped) }));
    assert_eq!((status, answer["head"].as_str()), (200, Some("taken")), "{answer}");
    assert_eq!(home.keeper.standing(), Some(super::super::leave::Standing::Dropped));
    assert_eq!(home.keeper.hosts(), Some(false));
}

// The agent's leave tests (`agent::leaving`) drive the keeper this way, a Mac's and a PC's alike.
impl Home {
    /// The leave's own signatures over this home's chain, made with its software keys as the window's native code makes them (`leave::native`), with the
    /// keeper holding that chain, as a running home's does once its runtime's ticket fetched it.
    pub(crate) fn sign_leave(&self) -> super::super::leave::Signed {
        let _ = self.runtime();
        let (signed, account, device) = super::super::leave::native::sign_leave(&self.keys, "local", TAG, &self.heads, self.now()).expect("signed");
        assert_eq!((account, device), (self.hosted.account, self.hosted.device));
        signed
    }

    /// Hands the keeper `head` as the runtime passes on one the relay sent (home spec, rule 42): whether it took it.
    pub(crate) fn pass_head(&self, head: &[u8]) -> bool {
        let target = format!("/release/v1/cancel/{}", self.account());
        let (status, answer) = ask(&self.keeper, Operation::Release(Release::Cancel), "POST", &target, &json!({ "head": b64u::encode(head) }));
        status == 200 && answer["head"].as_str() == Some("taken")
    }
}

#[test]
fn nothing_is_given_of_a_move_the_unlock_log_didnt_take_and_nothing_recorded() {
    let moving = move_in("hk-move-log-first");
    let (_, _, activation) = moving.home.activation();
    moving.home.backend.refuse_log.store(true, Ordering::SeqCst);
    let (status, answer) = Home::move_keys(&moving.keeper, &activation, "import");
    assert_eq!((status, &answer["error"]), (503, &json!("unavailable")), "{answer}");
    assert!(answer.get("intent").is_none());
    assert!(crate::home::move_in::read(&moving.record).expect("the record").issued.is_empty(), "so the same activation can still ask");
    moving.home.backend.refuse_log.store(false, Ordering::SeqCst);
    moving.home.backend.full_log.store(true, Ordering::SeqCst);
    assert_eq!(Home::move_keys(&moving.keeper, &activation, "import").0, 503, "a log at its cap is no log either");
    moving.home.backend.full_log.store(false, Ordering::SeqCst);
    assert_eq!(Home::move_keys(&moving.keeper, &activation, "import").0, 200);
}

/// Which keeper this is decides which keys it gives, before the record is read: one the record would allow is still refused.
#[test]
fn a_keeper_gives_its_own_purposes_keys_alone_whatever_the_record_says() {
    let moving = move_in("hk-move-take-in-no-tail");
    let tailing = crate::home::move_in::Moving { stage: crate::home::move_in::Stage::Tail, ..crate::home::move_in::read(&moving.record).expect("the record") };
    crate::home::move_in::write(&moving.record, &tailing).expect("written");
    let (_, _, activation) = moving.home.activation();
    let logged = moving.home.logged();
    assert_eq!(Home::move_keys(&moving.keeper, &activation, "tail").1["error"], json!("not_moving"), "the take-in's keeper, at the tail's stage");
    assert_eq!(moving.home.logged(), logged, "and nothing signed");

    let home = home("hk-move-home-no-import");
    let record = home.dir.path().join(crate::home::move_in::FILE);
    let moving =
        crate::home::move_in::Moving::begun(&home.account(), &b64u::encode(&home.hosted.device), "c3RhdGVtZW50", "aWQ", home.now() + 1_800_000, home.now());
    crate::home::move_in::write(&record, &moving).expect("the move's record");
    let keeper = keeper(home.dir.path(), &home.keys, &home.hosted, &home.backend, &home.clock, &home.log).moving(record, None);
    let (_, _, activation) = home.activation();
    let logged = home.logged();
    assert_eq!(Home::move_keys(&keeper, &activation, "import").1["error"], json!("not_moving"), "the home's keeper, at the import's stage");
    assert_eq!(home.logged(), logged, "and nothing signed");
}

/// A statement this device signed that moves the Sylo to another: nothing is signed under it, and every read goes up under the keeper's own statement or none.
#[test]
fn a_statement_to_another_device_gets_no_keys_and_a_runtime_names_no_statement_but_the_keepers() {
    let moving = move_in("hk-move-other-device");
    let (core, device, _) = moving.home.window();
    let members = map(vec![
        ("account", Tape::bytes(&moving.home.hosted.account)),
        ("bundle", Tape::bytes(&moving.home.heads_genesis_id())),
        ("to", Tape::bytes(&[9; 16])),
        ("nonce", Tape::bytes(&[4; 16])),
        ("at", int(moving.home.now())),
        ("exp", int(moving.home.now() + 1_800_000)),
    ]);
    let other = sign(&core, &moving.home.keys, &device, "home-move", members, "passcode");
    let mut record = crate::home::move_in::read(&moving.record).expect("the record");
    record.statement = b64u::encode(&other);
    crate::home::move_in::write(&moving.record, &record).expect("written");
    let (_, _, activation) = moving.home.activation();
    let logged = moving.home.logged();
    let (status, answer) = Home::move_keys(&moving.keeper, &activation, "import");
    assert_eq!((status, &answer["error"]), (409, &json!("not_moving")), "{answer}");
    assert!(answer["detail"].is_string(), "the core's code or the keeper's: {answer}");
    assert_eq!(moving.home.logged(), logged, "nothing signed");

    let moving = move_in("hk-move-named-statement");
    let asked = |sylo_move: &str, nonce: u8| {
        let headers = vec![
            (String::from("sylo-account"), moving.home.account()),
            (String::from("sylo-time"), moving.home.now().to_string()),
            (String::from("sylo-nonce"), b64u::encode(&[nonce; 16])),
            (String::from("sylo-move"), String::from(sylo_move)),
        ];
        moving.keeper.answer(Operation::Backend, &Call { method: "GET", target: "/backend/v1/bundle?from=0", headers: &headers, body: &[] }).status
    };
    assert_eq!(asked("b3RoZXI", 1), 403, "not the take-in's statement");
    let ours = b64u::encode(&moving.statement);
    assert_eq!(asked(&ours, 2), 200, "the keeper's own, which it sends in any case");
    let sent = moving.home.backend.sent.lock().unwrap_or_else(PoisonError::into_inner).clone();
    let moves: Vec<&str> = sent.iter().flat_map(|asked| &asked.headers).filter(|(name, _)| name == "sylo-move").map(|(_, value)| value.as_str()).collect();
    assert_eq!(moves, [ours.as_str()], "once, and the other never went up");
}

/// The signature itself refuses anything but a move's intent, whichever way a bug in the keeper reached it.
#[test]
fn nothing_but_a_session_for_core_is_signed_as_a_moves_intent() {
    use super::device::Signs as _;
    let home = home("hk-move-intent-only");
    let core = Core::open("local").expect("a core");
    let device = super::device::Device::open(&core, &home.keys, &home.hosted).expect("the device");
    let routine = map(vec![("kind", Tape::text("routine")), ("account", Tape::bytes(&home.hosted.account)), ("scopes", Tape::Array(Vec::new()))]);
    assert_eq!(device.sign(super::device::Unattended::MoveIntent, routine.clone()), Err(super::core::Fault::Refused(String::from("not_a_move_intent"))));
    // The background key alone signs no intent at all: a move's needs the device's keys for its scope keys.
    let signer = super::device::Signer::open(&core, &home.keys, &home.hosted).expect("the background key");
    assert_eq!(signer.sign(super::device::Unattended::MoveIntent, routine), Err(super::core::Fault::Refused(String::from("wrong_type"))));
}

/// The tail's keys rest on the chain as the keeper verifies it, whatever the record says.
#[test]
fn no_tail_is_signed_while_the_newest_head_doesnt_name_this_computer() {
    let moving = move_in("hk-move-tail-not-home");
    let tailing = crate::home::move_in::Moving { stage: crate::home::move_in::Stage::Tail, ..crate::home::move_in::read(&moving.record).expect("the record") };
    crate::home::move_in::write(&moving.record, &tailing).expect("written");
    let pinned = Hosted { pin: (0, moving.home.heads_genesis_id()), ..moving.home.hosted.clone() };
    let folder = moving.home.dir.path().join("home-keeper");
    std::fs::create_dir_all(&folder).expect("its folder");
    let keeper = keeper(&folder, &moving.home.keys, &pinned, &moving.home.backend, &moving.home.clock, &moving.home.log).moving(moving.record.clone(), None);
    let (_, _, activation) = moving.home.activation();
    let (status, answer) = Home::move_keys(&keeper, &activation, "tail");
    assert_eq!((status, answer["error"].as_str(), answer["detail"].as_str()), (409, Some("not_moving"), Some("not_home")), "{answer}");
    assert!(crate::home::move_in::read(&moving.record).expect("the record").issued.is_empty());
}

/// The statement a keeper is under isn't another's: a take-in signed again, a new move's record, and this keeper's own statement no longer the record's.
#[test]
fn a_move_begun_again_while_the_keeper_signs_gets_no_intent_of_the_one_before() {
    let moving = move_in("hk-move-begun-again");
    let (_, _, activation) = moving.home.activation();
    let (record, now) = (moving.record.clone(), moving.home.now());
    let begun_again =
        crate::home::move_in::Moving::begun(&moving.home.account(), &b64u::encode(&moving.home.hosted.device), "b3RoZXI", "b3RoZXI", now + 1_000_000, now);
    *moving.home.backend.while_logging.lock().unwrap_or_else(PoisonError::into_inner) = Some(Box::new(move || {
        crate::home::move_in::write(&record, &begun_again).expect("the new move's record");
    }));
    let (status, answer) = Home::move_keys(&moving.keeper, &activation, "import");
    assert_eq!((status, &answer["error"]), (409, &json!("not_moving")), "{answer}");
    let now = crate::home::move_in::read(&moving.record).expect("the record");
    assert_eq!(now.id, "b3RoZXI");
    assert!(now.issued.is_empty(), "nothing recorded on a record it wasn't given for");
}

/// One keeper under the lock, read by each host request: a keeper's request made while another process changes the record finds it as that process left it,
/// whole.
#[test]
fn every_host_request_of_the_take_ins_keeper_reads_the_record_under_its_lock() {
    let source = include_str!("../keeper.rs");
    let body = &source[source.find("fn move_statement(&self)").expect("its reader")..];
    let body = &body[..body.find("\n    }\n").expect("its end")];
    assert!(body.contains("move_in::locked(&mode.record"), "{body}");
    assert!(!body.contains("move_in::read("), "{body}");
}

/// The take-in's keeper for `moving`'s record, as another process holds it: its own folder, the same keys, backend and clock.
fn another_take_in_keeper(moving: &MoveIn, name: &str) -> Keeper {
    let pinned = Hosted { pin: (0, moving.home.heads_genesis_id()), ..moving.home.hosted.clone() };
    let folder = moving.home.dir.path().join(name);
    std::fs::create_dir_all(&folder).expect("its folder");
    keeper(&folder, &moving.home.keys, &pinned, &moving.home.backend, &moving.home.clock, &moving.home.log)
        .moving(moving.record.clone(), Some(moving.statement.clone()))
}

#[test]
fn two_requests_at_once_for_the_same_activations_keys_give_one_intent() {
    // Two of the runtime's requests at once to one keeper: one intent, the other refused.
    let moving = move_in("hk-move-twice");
    let (_, _, activation) = moving.home.activation();
    let logged = moving.home.logged();
    let start = std::sync::Barrier::new(2);
    let answers: Vec<(u16, Value)> = std::thread::scope(|scope| {
        let asks: Vec<_> = (0..2)
            .map(|_| {
                scope.spawn(|| {
                    start.wait();
                    Home::move_keys(&moving.keeper, &activation, "import")
                })
            })
            .collect();
        asks.into_iter().map(|ask| ask.join().expect("answered")).collect()
    });
    let mut statuses: Vec<u16> = answers.iter().map(|(status, _)| *status).collect();
    statuses.sort_unstable();
    assert_eq!(statuses, [200, 409], "{answers:?}");
    assert!(answers.iter().any(|(_, answer)| answer["error"] == json!("already_issued")), "{answers:?}");
    assert_eq!(moving.home.logged(), logged + 1, "one signed, one logged");
    assert_eq!(crate::home::move_in::read(&moving.record).expect("the record").issued.len(), 1);

    // Two keepers of the same record, as two processes: the second's whole request runs while the first is out on the network. The first,
    // checking the record again before it records and gives its intent, finds the second's and gives none.
    let moving = move_in("hk-move-two-keepers");
    let (_, _, activation) = moving.home.activation();
    let other = another_take_in_keeper(&moving, "other-keeper");
    let theirs = Arc::new(Mutex::new(None));
    let (kept, asked) = (Arc::clone(&theirs), activation.clone());
    *moving.home.backend.while_logging.lock().unwrap_or_else(PoisonError::into_inner) = Some(Box::new(move || {
        *kept.lock().unwrap_or_else(PoisonError::into_inner) = Some(Home::move_keys(&other, &asked, "import"));
    }));
    let (status, answer) = Home::move_keys(&moving.keeper, &activation, "import");
    let theirs = theirs.lock().unwrap_or_else(PoisonError::into_inner).take().expect("the other keeper answered");
    assert_eq!(theirs.0, 200, "{theirs:?}");
    assert_eq!((status, &answer["error"]), (409, &json!("already_issued")), "{answer}");
    let record = crate::home::move_in::read(&moving.record).expect("the record");
    assert_eq!(record.issued.len(), 1, "exactly one intent for the activation");
}

#[test]
fn a_move_ended_or_done_while_the_keeper_signs_stays_so_and_gets_no_intent() {
    // The take-in ends the move (the cloud's abort, a cancel) while the keeper is out on the network for the import's intent.
    let moving = move_in("hk-move-abort-race");
    let (_, _, activation) = moving.home.activation();
    let (record, now) = (moving.record.clone(), moving.home.now());
    *moving.home.backend.while_logging.lock().unwrap_or_else(PoisonError::into_inner) = Some(Box::new(move || {
        crate::home::move_in::advance(&record, crate::home::move_in::Stage::Ended, now).expect("ended");
    }));
    let (status, answer) = Home::move_keys(&moving.keeper, &activation, "import");
    assert_eq!((status, &answer["error"]), (409, &json!("not_moving")), "{answer}");
    assert!(answer.get("intent").is_none(), "no intent given");
    let ended = crate::home::move_in::read(&moving.record).expect("the record");
    assert_eq!(ended.stage, crate::home::move_in::Stage::Ended, "the end isn't undone");
    assert!(ended.issued.is_empty());
    let (_, _, later) = moving.home.activation();
    assert_eq!(Home::move_keys(&moving.keeper, &later, "import").1["error"], json!("not_moving"), "nor reopened for a later activation");

    // The agent marks the move done (the runtime took its tail) while the home's keeper signs a tail's intent.
    let home = home("hk-move-done-race");
    let record = home.dir.path().join(crate::home::move_in::FILE);
    let mut tail = crate::home::move_in::Moving::begun(&home.account(), &b64u::encode(&home.hosted.device), "c3RhdGVtZW50", "aWQ", home.now(), home.now());
    tail.stage = crate::home::move_in::Stage::Tail;
    crate::home::move_in::write(&record, &tail).expect("the move's record");
    let keeper = keeper(home.dir.path(), &home.keys, &home.hosted, &home.backend, &home.clock, &home.log).moving(record.clone(), None);
    let (_, _, activation) = home.activation();
    let (done, now) = (record.clone(), home.now());
    *home.backend.while_logging.lock().unwrap_or_else(PoisonError::into_inner) = Some(Box::new(move || {
        crate::home::move_in::advance(&done, crate::home::move_in::Stage::Done, now).expect("done");
    }));
    let (status, answer) = Home::move_keys(&keeper, &activation, "tail");
    assert_eq!((status, &answer["error"]), (409, &json!("not_moving")), "{answer}");
    let done = crate::home::move_in::read(&record).expect("the record");
    assert_eq!(done.stage, crate::home::move_in::Stage::Done, "the done isn't undone");
    assert!(done.issued.is_empty());
}

/// The device's keys as the keeper reaches them, counting each way to its root key: a read of its sealed vault and an answer of its vault key,
/// the only two, as the ARK is kept nowhere else. While `seal` holds, both are refused, as a keychain refuses a key it no longer holds.
#[derive(Clone)]
struct Watched {
    keys: SoftKeys,
    asked: Arc<AtomicU64>,
    sealed: Arc<AtomicBool>,
    /// How many of the next reads of the passcode key's public half fail: a key store that can't say for a moment.
    blinks: Arc<AtomicU64>,
}

impl Watched {
    fn new(keys: &SoftKeys) -> Self {
        Self { keys: keys.clone(), asked: Arc::new(AtomicU64::new(0)), sealed: Arc::new(AtomicBool::new(false)), blinks: Arc::new(AtomicU64::new(0)) }
    }

    /// How many times the vault was read or its key asked.
    fn asked(&self) -> u64 {
        self.asked.load(Ordering::SeqCst)
    }

    fn seal(&self) {
        self.sealed.store(true, Ordering::SeqCst);
    }

    fn unseal(&self) {
        self.sealed.store(false, Ordering::SeqCst);
    }

    fn watch(&self) -> Result<(), Refusal> {
        self.asked.fetch_add(1, Ordering::SeqCst);
        if self.sealed.load(Ordering::SeqCst) { Err(Refusal::NoKey) } else { Ok(()) }
    }
}

impl Store for Watched {
    fn generate(&self, alias: &str, purpose: Purpose) -> Result<crate::keys::Made, Refusal> {
        self.keys.generate(alias, purpose)
    }

    fn public(&self, alias: &str) -> Result<Option<[u8; 65]>, Refusal> {
        if alias == self::alias("passcode") && self.blinks.try_update(Ordering::SeqCst, Ordering::SeqCst, |left| left.checked_sub(1)).is_ok() {
            return Err(Refusal::NoKey);
        }
        self.keys.public(alias)
    }

    fn sign_now(&self, alias: &str, message: &[u8]) -> Result<Vec<u8>, Refusal> {
        self.keys.sign_now(alias, message)
    }

    fn check(&self, prompt: &str) -> Box<dyn crate::keys::Checked> {
        self.keys.check(prompt)
    }

    fn agree(&self, alias: &str, point: &[u8]) -> Result<zeroize::Zeroizing<[u8; 32]>, Refusal> {
        if alias == self::alias("vault") {
            self.watch()?;
        }
        self.keys.agree(alias, point)
    }

    fn remove(&self, alias: &str) {
        self.keys.remove(alias);
    }

    fn store(&self, name: &str, bytes: &[u8]) -> Result<(), Refusal> {
        self.keys.store(name, bytes)
    }

    fn load(&self, name: &str) -> Result<Option<Vec<u8>>, Refusal> {
        if name == format!("sylo.vault.{TAG}") {
            self.watch()?;
        }
        self.keys.load(name)
    }

    fn erase(&self, name: &str) {
        self.keys.erase(name);
    }

    fn biometrics(&self) -> crate::keys::Biometrics {
        self.keys.biometrics()
    }

    fn software_fallback(&self) -> bool {
        self.keys.software_fallback()
    }

    fn asks_person(&self, alias: &str) -> bool {
        self.keys.asks_person(alias)
    }

    fn software_keyed(&self, alias: &str) -> bool {
        self.keys.software_keyed(alias)
    }
}

#[test]
fn tickets_tunnel_proofs_host_requests_and_manifests_never_open_the_root_key_and_only_a_release_does() {
    let home = home("hk-root-sealed");
    let watched = Watched::new(&home.keys);
    let sink: Arc<dyn crate::home::logs::Sink> = Arc::clone(&home.log) as Arc<dyn crate::home::logs::Sink>;
    let ticking = Arc::clone(&home.clock);
    let keeper = Keeper::new(
        home.hosted.clone(),
        home.dir.path(),
        Box::new(watched.clone()),
        Box::new(Net(Arc::clone(&home.backend))),
        Box::new(move || ticking.load(Ordering::SeqCst)),
        sink,
    )
    .expect("a keeper");
    // The vault and its key refused from the start: whatever signs here signs without them.
    watched.seal();
    let stamp = |at: u64| {
        let now = home.now();
        home.clock.store(at, Ordering::SeqCst);
        let stamped = json!({ "intent": b64u::encode(&home.session(at)) });
        let answer = ask(&keeper, Operation::Release(Release::Stamp), "POST", &format!("/release/v1/stamp/{}", home.account()), &stamped);
        home.clock.store(now, Ordering::SeqCst);
        answer
    };
    // A stamp while the keeper holds no chain: it reads the newest one from the backend, with host requests.
    let (status, answer) = stamp(home.now() - HOUR);
    assert_eq!(status, 200, "{answer}");
    assert!(home.backend.sent.lock().unwrap_or_else(PoisonError::into_inner).iter().any(|asked| asked.url.contains("/v1/bundle?from=")));
    let runtime = Core::open("local").expect("the runtime's core");
    let made = runtime.call("activation.create", vec![]).expect("an activation");
    let handle = core::member(&made, "handle").cloned().expect("its handle");
    let key_object = bytes(&made, "keyObject");
    let key = bytes(&runtime.call("activation.channel_key", vec![("handle", handle)]).expect("its channel key"), "key");
    let (status, answer) = ask(&keeper, Operation::Ticket, "POST", "/ticket", &json!({ "activation": b64u::encode(&key_object), "key": b64u::encode(&key) }));
    assert_eq!(status, 200, "{answer}");
    let ticket = b64u::decode(answer["ticket"].as_str().expect("a ticket")).expect("bytes");
    let (window, _, chain) = home.window();
    let verified = window
        .call("home_ticket.verify", vec![("chain", chain.clone()), ("ticket", Tape::bytes(&ticket)), ("now", int(home.now()))])
        .expect("a ticket the relay and devices take");
    let id = bytes(&verified, "id");
    let (status, answer) =
        ask(&keeper, Operation::TunnelProof, "POST", "/tunnel-proof", &json!({ "challenge": b64u::encode(&[7; 32]), "ticket": b64u::encode(&id) }));
    assert_eq!(status, 200, "{answer}");
    let headers = vec![
        (String::from("sylo-account"), home.account()),
        (String::from("sylo-time"), home.now().to_string()),
        (String::from("sylo-nonce"), b64u::encode(&[4; 16])),
        (String::from("content-type"), String::from("application/json")),
    ];
    let reply = keeper.answer(Operation::Backend, &Call { method: "POST", target: "/backend/v1/notify", headers: &headers, body: b"{}" });
    assert_eq!(reply.status, 200, "the runtime's host request");
    let sent = home.backend.sent.lock().unwrap_or_else(PoisonError::into_inner).last().cloned().expect("sent");
    let proof = sent.headers.iter().find(|(name, _)| name == "sylo-host-proof").map(|(_, value)| b64u::decode(value).expect("bytes")).expect("a proof");
    let digest = bytes(
        &window
            .call("request.digest", vec![("method", Tape::text("POST")), ("target", Tape::text("/v1/notify")), ("body", Tape::bytes(b"{}"))])
            .expect("a digest"),
        "digest",
    );
    window
        .call("request_proof.verify", vec![("chain", chain), ("proof", Tape::Bytes(proof)), ("request", Tape::Bytes(digest)), ("presence", Tape::Bool(false))])
        .expect("a proof the backend takes");
    assert_eq!(keeper.own_request("GET", "/v1/usage", &[]).map(|(status, _)| status), Ok(200), "the agent's own host request");
    let parts = Tape::Array(vec![map(vec![("i", Tape::Int(0)), ("size", Tape::Int(4)), ("hash", Tape::bytes(&[5; 32]))])]);
    let manifest = map(vec![
        ("account", Tape::bytes(&home.hosted.account)),
        ("bundle", Tape::bytes(&home.hosted.pin.1)),
        ("package", Tape::bytes(&[6; 16])),
        ("purpose", Tape::text("backup")),
        ("seq", Tape::Int(1)),
        ("storage", Tape::Int(4)),
        ("parts", parts),
        ("at", int(home.now())),
    ]);
    assert!(keeper.sign_manifest(manifest).is_ok(), "a backup's manifest");
    assert_eq!(watched.asked(), 0, "no path above read the vault or asked its key");

    // A release needs the scope keys, which only the root key gives: it asks for the vault, and is refused while the vault is sealed.
    let intent = home.routine(10);
    let occurrence = home.morning(3);
    assert_eq!(ask(&keeper, Operation::Clock, "POST", "/clock", &json!({ "time": home.now() })).0, 200);
    assert_eq!(stamp(home.now() - HOUR).0, 200);
    let redeem = || {
        let body = json!({ "intent": b64u::encode(&intent), "activation": b64u::encode(&key_object), "occurrence": occurrence });
        ask(&keeper, Operation::Release(Release::Redeem), "POST", &format!("/release/v1/redeem/{}", home.account()), &body)
    };
    let (status, answer) = redeem();
    assert_eq!((status, answer["error"].as_str()), (503, Some("unavailable")), "{answer}");
    assert!(watched.asked() > 0, "the release asked for the vault");
    watched.unseal();
    let (status, answer) = redeem();
    assert_eq!((status, answer["retry"].as_bool()), (200, Some(false)), "{answer}");
}

// ---- A rotation of the account's root key, at the keeper (key release spec, rules 80 and 81; crypto objects spec, rule 341) ----

impl Home {
    /// "Remove and lock out" signed on top of the first `on` heads of this home's chain, by a trusted `biometric` key: the rotation head.
    /// The entry it keeps is written afresh under a new id (crypto objects spec, rule 336), so the head lists this computer's device no more.
    fn rotation(&self, on: usize) -> Vec<u8> {
        self.rotated(on).0
    }

    /// The same, with the instance of the core that made it and the device it keeps there, which holds the new root key.
    fn rotated(&self, on: usize) -> (Vec<u8>, Core, Tape) {
        let core = Core::open("local").expect("a core");
        let device = super::device::Device::open(&core, &self.keys, &self.hosted).expect("the device").handle();
        let (head, kept) = self.rotate_on(&core, device, &self.heads[..on]);
        (head, core, kept)
    }

    /// A rotation signed by `device` in `core` on top of `heads`, its authority this computer's trusted `biometric` key: the head, and the
    /// device it keeps there.
    fn rotate_on(&self, core: &Core, device: Tape, heads: &[Vec<u8>]) -> (Vec<u8>, Tape) {
        let opened = core.call("chain.open", vec![("heads", core::byte_list(heads)), ("pinned", Tape::Null)]).expect("the chain");
        let chain = core::member(&opened, "handle").cloned().expect("a chain");
        let asked = vec![
            ("handle", device.clone()),
            ("chain", chain.clone()),
            ("now", int(T0 + 2 * DAY)),
            ("authority", Tape::text("biometric")),
            ("words", Tape::Null),
            ("wrap", Tape::Null),
            ("newWords", Tape::Bool(true)),
            ("dropScopes", Tape::Array(Vec::new())),
            ("dropEpochs", Tape::Array(Vec::new())),
        ];
        let begun = core.call("device.rotate_begin", asked).expect("a rotation begun");
        let signature = self.keys.check("test").sign(&alias("biometric"), &bytes(&begun, "message")).expect("signed by the biometric key");
        let finish = vec![
            ("handle", device),
            ("chain", chain),
            ("rotation", core::member(&begun, "handle").cloned().expect("its handle")),
            ("body", Tape::Bytes(bytes(&begun, "body"))),
            ("signature", Tape::Bytes(signature)),
        ];
        let finished = core.call("device.rotate_finish", finish).expect("the rotation head");
        let kept = core::member(&finished, "device").cloned().expect("the device it keeps");
        (bytes(&finished, "head"), kept)
    }

    /// The id of the device `kept` in `core`: the one a rotation kept, under its new id.
    fn id_in(core: &Core, kept: &Tape) -> [u8; 16] {
        core::array(&core.call("device.info", vec![("handle", kept.clone())]).expect("its info"), "id").expect("its id")
    }

    /// The head that moves the Sylo back to the cloud from this computer, after the head that took it in (crypto objects spec, rule 267).
    fn moved_back(&self) -> Vec<u8> {
        let (signed, _, _) = super::super::leave::native::sign_leave(&self.keys, "local", TAG, &self.heads[..2], T0 + DAY + HOUR).expect("signed");
        b64u::decode(&signed.head).expect("the head")
    }

    /// A rotation on top of `heads` (the Sylo back in the cloud) by another device of the account: the same root key and this computer's
    /// trusted `biometric` key, but its own presence key and, unless `background` says to take this computer's, its own background key. Its
    /// kept entry lists this computer's device no more, and doesn't carry exactly its keys: the rotation removes this computer.
    fn rotation_by_another(&self, heads: &[Vec<u8>], background: bool, name: &str) -> Vec<u8> {
        let core = Core::open("local").expect("a core");
        let device = super::device::Device::open(&core, &self.keys, &self.hosted).expect("the device").handle();
        let key = |role: &str, purpose: Purpose| {
            let public = if role == "biometric" || (role == "background" && background) {
                self.keys.public(&alias(role)).expect("readable").expect("this computer's key")
            } else {
                self.keys.generate(&format!("sylo.{name}.{role}"), purpose).expect("a key").public
            };
            map(vec![("role", Tape::text(role)), ("pk", Tape::bytes(&public))])
        };
        let listed = vec![key("background", Purpose::Background), key("biometric", Purpose::Passcode), key("passcode", Purpose::Passcode)];
        let other = core.call("device.from_platform", vec![("device", device), ("keys", Tape::Array(listed))]).expect("another device");
        let other = core::member(&other, "handle").cloned().expect("its handle");
        self.rotate_on(&core, other, heads).0
    }

    /// A plain head after `prev`, at `seq`, listing what `prev` lists and naming no home, signed with this computer's device's root key.
    fn plain_on(&self, prev: &[u8], seq: u64, at: u64) -> Vec<u8> {
        let (core, device, _) = self.window();
        let decoded = core.call("object.decode", vec![("type", Tape::text("bundle")), ("bytes", Tape::bytes(prev))]).expect("a head");
        let object = core::member(&decoded, "object").expect("its members");
        let members = vec![
            ("seq", int(seq)),
            ("account", Tape::bytes(&self.hosted.account)),
            ("prev", Tape::Bytes(bytes(&decoded, "id"))),
            ("at", int(at)),
            ("devices", core::member(object, "devices").cloned().expect("its devices")),
            ("scopes", core::member(object, "scopes").cloned().expect("its scopes")),
        ];
        bytes(&core.call("device.sign_head", vec![("handle", device), ("members", map(members))]).expect("a plain head"), "head")
    }

    /// The device the ticket the keeper signs for a new activation names, verified on `heads` as the relay and devices verify one; the
    /// keeper's refusal's code when it signs none.
    fn ticket_names(&self, heads: &[Vec<u8>]) -> Result<[u8; 16], String> {
        self.ticket_names_by(&self.keeper, heads)
    }

    /// The same, of `keeper`.
    fn ticket_names_by(&self, keeper: &Keeper, heads: &[Vec<u8>]) -> Result<[u8; 16], String> {
        let core = Core::open("local").expect("a core");
        let made = core.call("activation.create", vec![]).expect("an activation");
        let handle = core::member(&made, "handle").cloned().expect("its handle");
        let key = bytes(&core.call("activation.channel_key", vec![("handle", handle)]).expect("its channel key"), "key");
        let body = json!({ "activation": b64u::encode(&bytes(&made, "keyObject")), "key": b64u::encode(&key) });
        let (status, answer) = ask(keeper, Operation::Ticket, "POST", "/ticket", &body);
        if status != 200 {
            return Err(String::from(answer["error"].as_str().unwrap_or("none")));
        }
        let ticket = b64u::decode(answer["ticket"].as_str().expect("a ticket")).expect("bytes");
        let opened = core.call("chain.open", vec![("heads", core::byte_list(heads)), ("pinned", Tape::Null)]).expect("the chain");
        let chain = core::member(&opened, "handle").cloned().expect("a chain");
        let verified = core
            .call("home_ticket.verify", vec![("chain", chain), ("ticket", Tape::bytes(&ticket)), ("now", int(self.now()))])
            .expect("a ticket the relay and devices take");
        // Its tunnel proof is signed too, for the runtime's own newest ticket.
        let id = bytes(&verified, "id");
        let (status, proof) =
            ask(keeper, Operation::TunnelProof, "POST", "/tunnel-proof", &json!({ "challenge": b64u::encode(&[7; 32]), "ticket": b64u::encode(&id) }));
        assert_eq!(status, 200, "{proof}");
        Ok(core::array(&verified, "device").expect("its device"))
    }

    /// The record in the home's folder, written as the take-in writes it, naming `device`.
    fn write_record(&self, device: [u8; 16]) {
        let hosted = Hosted { device, ..self.hosted.clone() };
        super::write_private(&self.dir.path().join(super::device::FILE), hosted.text().as_bytes()).expect("a record");
    }

    /// The id the record in the home's folder names now.
    fn record_names(&self) -> [u8; 16] {
        Hosted::read(&self.dir.path().join(super::device::FILE)).expect("the record").device
    }

    /// A plain head after `prev`, at `seq`, signed with the root key this computer's device holds: the head a holder of that key can
    /// still make, listing what the home head lists and naming the same home.
    fn plain(&self, prev: &[u8], seq: u64, at: u64) -> Vec<u8> {
        let (core, device, _) = self.window();
        let decode = |head: &[u8]| core.call("object.decode", vec![("type", Tape::text("bundle")), ("bytes", Tape::bytes(head))]).expect("a head");
        let listed = decode(&self.heads[1]);
        let object = core::member(&listed, "object").expect("its members");
        let mut members = vec![
            ("seq", int(seq)),
            ("account", Tape::bytes(&self.hosted.account)),
            ("prev", Tape::Bytes(bytes(&decode(prev), "id"))),
            ("at", int(at)),
            ("devices", core::member(object, "devices").cloned().expect("its devices")),
            ("scopes", core::member(object, "scopes").cloned().expect("its scopes")),
        ];
        if let Some(home) = core::member(object, "ext").and_then(|ext| core::member(ext, "!home")) {
            members.push(("ext", map(vec![("!home", home.clone())])));
        }
        bytes(&core.call("device.sign_head", vec![("handle", device), ("members", map(members))]).expect("a plain head"), "head")
    }

    /// What the keeper answers a head the runtime passes it (home spec, rule 42).
    fn head_answer(&self, head: &[u8]) -> String {
        let target = format!("/release/v1/cancel/{}", self.account());
        let (status, answer) = ask(&self.keeper, Operation::Release(Release::Cancel), "POST", &target, &json!({ "head": b64u::encode(head) }));
        assert_eq!(status, 200, "{answer}");
        String::from(answer["head"].as_str().expect("an answer for the head"))
    }

    /// What the keeper's file holds now.
    fn kept(&self) -> super::KeptRecord {
        self.keeper.record_on_disk()
    }

    /// A ticket asked for a new activation: the status and the error.
    fn ticket_asked(&self) -> (u16, Option<String>) {
        let core = Core::open("local").expect("a core");
        let made = core.call("activation.create", vec![]).expect("an activation");
        let handle = core::member(&made, "handle").cloned().expect("its handle");
        let key = bytes(&core.call("activation.channel_key", vec![("handle", handle)]).expect("its channel key"), "key");
        let body = json!({ "activation": b64u::encode(&bytes(&made, "keyObject")), "key": b64u::encode(&key) });
        let (status, answer) = ask(&self.keeper, Operation::Ticket, "POST", "/ticket", &body);
        (status, answer["error"].as_str().map(String::from))
    }

    /// A home that released a routine's morning to its runtime: the runtime's activation key object, the intent and the occurrence.
    fn released(&self) -> (Vec<u8>, Vec<u8>, u64) {
        let (_runtime, _, key_object, _) = self.runtime();
        let intent = self.routine(10);
        let occurrence = self.morning(3);
        self.edge_time(self.now());
        self.used_at(self.now() - HOUR);
        let (status, answer) = self.redeem(&intent, &key_object, occurrence);
        assert_eq!((status, answer["retry"].as_bool()), (200, Some(false)), "{answer}");
        (key_object, intent, occurrence)
    }
}

use super::super::leave::Standing;

#[test]
fn a_rotation_made_here_ends_what_the_keeper_kept_and_this_computer_stays_the_home_under_its_new_id() {
    let home = home_of("hk-rotated", true);
    home.write_record(home.hosted.device);
    let (key_object, intent, occurrence) = home.released();
    let before = home.kept();
    assert_eq!((before.served.len(), before.stamps.len(), before.heads.len()), (1, 1, 2));
    assert_eq!(home.keeper.standing(), Some(Standing::Home));
    let rotation = home.rotation(2);
    // A rotation head with a byte changed is no rotation: nothing is forgotten, and the kept release is still served.
    let mut forged = rotation;
    let last = forged.len() - 1;
    forged[last] ^= 1;
    assert_ne!(home.head_answer(&forged), "taken");
    assert_eq!(home.kept(), before);
    assert_eq!(home.redeem(&intent, &key_object, occurrence).1["retry"].as_bool(), Some(true));
    // The head itself, verified on the keeper's own chain: pinned like any other, and what was kept under the chain before it goes with
    // the same write. The heads, the receipt chain's head and each root's count stay.
    let (rotation, rotating, kept_device) = home.rotated(2);
    let new_id = Home::id_in(&rotating, &kept_device);
    assert_ne!(new_id, home.hosted.device);
    assert_eq!(home.head_answer(&rotation), "taken");
    let after = home.kept();
    assert_eq!((after.served.len(), after.stamps.len(), after.heads.len()), (0, 0, 3));
    assert_eq!((&after.receipts, &after.roots, &after.cancels, after.since), (&before.receipts, &before.roots, &before.cancels, before.since));
    assert!(home.log.lines().iter().any(|line| line.ends_with("home.keeper.rotated replaced=0 heads=3")), "{:?}", home.log.lines());
    // The rotation kept this computer, under a new id: the entry it kept carries exactly this computer's keys. It is still the home, which
    // nothing wipes (home spec, rule 67), the keeper holds the new id as its own, and the record says so for the agent's other readers.
    assert_eq!(home.keeper.standing(), Some(Standing::Home));
    assert_eq!(home.keeper.hosts(), Some(true));
    assert_eq!(home.keeper.host().0, new_id);
    assert_eq!(home.record_names(), new_id);
    // Nothing is released again under the old ticket, a kept release included: the activation the keeper had signed a ticket for is no
    // longer the runtime's. The ticket it asks for next names the new id, as does its tunnel proof's, and the relay takes it.
    let (status, answer) = home.redeem(&intent, &key_object, occurrence);
    assert_eq!((status, answer["error"].as_str()), (400, Some("activation_refused")), "{answer}");
    let mut heads = home.heads.clone();
    heads.push(rotation.clone());
    assert_eq!(home.ticket_names(&heads), Ok(new_id));
    assert_eq!(home.logged(), 1, "nothing more reached the Unlock Log");
    // A head the replaced identity signs after it is refused by its own code, and moves nothing; the rotation head is answered again.
    let late = home.plain(&rotation, 3, T0 + 4 * DAY);
    assert_eq!(home.head_answer(&late), "old_identity");
    assert_eq!(home.head_answer(&rotation), "taken");
    // Another rotation at the same place replaces nothing: the branch it would replace holds a rotation. It is a fork, by that word.
    home.clock.fetch_add(5000, Ordering::SeqCst);
    assert_eq!(home.head_answer(&home.rotation(2)), "bundle_fork");
    assert_eq!(home.kept(), after);
    assert!(!after.replaced, "taken as the next head, it replaced nothing");
    // A keeper started again from the record the take-in wrote reads the same: the home, under the new id.
    let again = keeper(home.dir.path(), &home.keys, &home.hosted, &home.backend, &home.clock, &home.log);
    assert_eq!((again.standing(), again.host().0), (Some(Standing::Home), new_id));
}

/// The rule 67 wipe still comes for a computer a rotation removed: the person moved the Sylo back to the cloud, and another device rotated.
#[test]
fn a_rotation_by_another_device_removes_this_computer_and_its_agent_wipes_the_home() {
    let home = home_of("hk-rotated-away", true);
    home.write_record(home.hosted.device);
    let _ = home.released();
    let back = home.moved_back();
    assert_eq!(home.head_answer(&back), "taken");
    assert_eq!(home.keeper.standing(), Some(Standing::Dropped));
    let mut heads = home.heads.clone();
    heads.push(back);
    let rotation = home.rotation_by_another(&heads, false, "Other");
    assert_eq!(home.head_answer(&rotation), "taken");
    assert_eq!(home.keeper.standing(), Some(Standing::Removed));
    assert_eq!(home.keeper.hosts(), Some(false));
    assert_eq!(home.ticket_asked(), (409, Some(String::from("not_home"))));
    // The keeper holds the id the take-in named, and the record stays as it was.
    assert_eq!((home.keeper.host().0, home.record_names()), (home.hosted.device, home.hosted.device));
    let again = keeper(home.dir.path(), &home.keys, &home.hosted, &home.backend, &home.clock, &home.log);
    assert_eq!(again.standing(), Some(Standing::Removed));
}

/// Only an entry with exactly this computer's keys is its own: one that carries its background key but another presence key is another
/// device's, whatever it shares, and the computer it doesn't keep is removed.
#[test]
fn an_entry_with_this_computers_background_key_but_not_its_presence_keys_is_not_its_own() {
    let home = home_of("hk-rotated-half", true);
    let _ = home.runtime();
    let back = home.moved_back();
    assert_eq!(home.head_answer(&back), "taken");
    let mut heads = home.heads.clone();
    heads.push(back);
    let rotation = home.rotation_by_another(&heads, true, "Half");
    assert_eq!(home.head_answer(&rotation), "taken");
    assert_eq!(home.keeper.standing(), Some(Standing::Removed));
    assert_eq!(home.keeper.host().0, home.hosted.device);
    assert_eq!(home.ticket_asked(), (409, Some(String::from("not_home"))));
}

/// A stop between the keeper's pin of a rotation made here and its new record: the record still names the old id, which the chain no
/// longer lists. Where the computer stands is read from the chain and the keys, so it is the home, and the record is written on the next start.
#[test]
fn a_stop_between_the_pin_and_the_new_record_never_makes_the_computer_removed() {
    let home = home_of("hk-rotated-crash", true);
    home.write_record(home.hosted.device);
    let _ = home.runtime();
    let (rotation, rotating, kept_device) = home.rotated(2);
    let new_id = Home::id_in(&rotating, &kept_device);
    assert_eq!(home.head_answer(&rotation), "taken");
    assert_eq!(home.record_names(), new_id);
    // The record as it was before the pin's write, as a stop between the two leaves it.
    home.write_record(home.hosted.device);
    assert_eq!(home.keeper.standing(), Some(Standing::Home), "the chain and the keys say so, whatever the record says");
    let again = keeper(home.dir.path(), &home.keys, &home.hosted, &home.backend, &home.clock, &home.log);
    assert_eq!((again.standing(), again.hosts(), again.host().0), (Some(Standing::Home), Some(true), new_id));
    assert_eq!(home.record_names(), new_id, "written again at the start");
    // With no record to write at all, the same.
    std::fs::remove_file(home.dir.path().join(super::device::FILE)).expect("removed");
    let bare = keeper(home.dir.path(), &home.keys, &home.hosted, &home.backend, &home.clock, &home.log);
    assert_eq!((bare.standing(), bare.host().0), (Some(Standing::Home), new_id));
}

/// The window seals the vault again under the new id (crypto objects spec, rule 340, step 7), before or after the keeper pins the head. Until
/// both have, the device opens for neither id the keeper holds, which stalls a release and wipes nothing; tickets need only the background key.
#[test]
fn the_keeper_pins_a_rotation_made_here_before_or_after_the_window_seals_the_vault_again() {
    let swap = |home: &Home, rotating: &Core, kept: &Tape| {
        let vault_pk = home.keys.public(&alias("vault")).expect("readable").expect("the vault key");
        let sealed = rotating.call("device.seal_vault", vec![("handle", kept.clone()), ("vaultPk", Tape::bytes(&vault_pk))]).expect("its vault");
        home.keys.store(&format!("sylo.vault.{TAG}"), &bytes(&sealed, "vault")).expect("kept");
    };
    let opens = |home: &Home, id: [u8; 16]| {
        let core = Core::open("local").expect("a core");
        super::device::Device::open_as(&core, &home.keys, &home.hosted, id).map(|device| *device.id()).map_err(|fault| String::from(fault.code()))
    };
    let no_device = Err(String::from("no_device"));
    // Pinned first: the home under the new id at once, and the vault opens for it once the window sealed it.
    let first = home_of("hk-rotated-pin-first", true);
    let _ = first.runtime();
    let (rotation, rotating, kept) = first.rotated(2);
    let new_id = Home::id_in(&rotating, &kept);
    let mut heads = first.heads.clone();
    heads.push(rotation.clone());
    assert_eq!(first.head_answer(&rotation), "taken");
    assert_eq!((first.keeper.standing(), first.ticket_names(&heads)), (Some(Standing::Home), Ok(new_id)));
    assert_eq!(opens(&first, new_id), no_device, "the vault is still the old device's");
    swap(&first, &rotating, &kept);
    assert_eq!(opens(&first, new_id), Ok(new_id));
    assert_eq!(opens(&first, first.hosted.device), no_device);
    // Sealed first: the old id's vault is gone, so nothing opens, but the keeper still hosts under the chain it holds, and tickets name
    // the old id until the head is pinned.
    let second = home_of("hk-rotated-swap-first", true);
    let (rotation, rotating, kept) = second.rotated(2);
    let new_id = Home::id_in(&rotating, &kept);
    swap(&second, &rotating, &kept);
    assert_eq!(opens(&second, second.hosted.device), no_device);
    assert_eq!(second.ticket_names(&second.heads), Ok(second.hosted.device));
    assert_eq!(second.keeper.standing(), Some(Standing::Home));
    assert_eq!(second.head_answer(&rotation), "taken");
    let mut heads = second.heads.clone();
    heads.push(rotation);
    assert_eq!((second.keeper.standing(), second.ticket_names(&heads)), (Some(Standing::Home), Ok(new_id)));
    assert_eq!(opens(&second, new_id), Ok(new_id));
}

#[test]
fn a_rotation_the_backend_serves_ends_what_the_keeper_kept_when_it_next_fetches_the_chain() {
    let home = home_of("hk-rotated-fetch", true);
    let (key_object, intent, occurrence) = home.released();
    let rotation = home.rotation(2);
    home.backend.heads.lock().unwrap_or_else(PoisonError::into_inner).push(rotation);
    // The next ticket has the keeper fetch the chain: it pins the rotation, forgets what it kept, and signs the ticket under the new id the
    // rotation kept this computer under.
    let heads = home.backend.heads.lock().unwrap_or_else(PoisonError::into_inner).clone();
    assert!(home.ticket_names(&heads).is_ok_and(|device| device != home.hosted.device));
    let after = home.kept();
    assert_eq!((after.served.len(), after.stamps.len(), after.heads.len()), (0, 0, 3));
    assert_eq!(home.keeper.standing(), Some(Standing::Home));
    let (status, answer) = home.redeem(&intent, &key_object, occurrence);
    assert_eq!((status, answer["error"].as_str()), (400, Some("activation_refused")), "{answer}");
}

#[test]
fn a_rotation_replaces_a_plain_head_the_keeper_pinned_and_never_the_head_that_made_this_computer_the_home() {
    let home = home_of("hk-rotated-fork", true);
    home.write_record(home.hosted.device);
    let (key_object, intent, occurrence) = home.released();
    // Whoever holds the old root key sent a plain head past the backend: the keeper pinned it, and still hosts by it.
    let planted = home.plain(&home.heads[1], 2, T0 + 3 * DAY);
    assert_eq!(home.head_answer(&planted), "taken");
    assert_eq!(home.keeper.standing(), Some(Standing::Home));
    let pinned = home.kept();
    // Another plain head at the same place is a fork, as ever.
    assert_eq!(home.head_answer(&home.plain(&home.heads[1], 2, T0 + 3 * DAY + 1)), "bundle_fork");
    // A rotation made before the head that took the Sylo in would replace that head: never, whatever signed it.
    assert_eq!(home.head_answer(&home.rotation(1)), "bundle_fork");
    // The person's rotation, made on this computer, at the planted head's place. One with a byte changed fails the keeper's check, and for a
    // few seconds no other such head is checked, the genuine one included; nothing moved meanwhile.
    let (rotation, rotating, kept_device) = home.rotated(2);
    let new_id = Home::id_in(&rotating, &kept_device);
    let mut forged = rotation.clone();
    let last = forged.len() - 1;
    forged[last] ^= 1;
    assert_eq!(home.head_answer(&forged), "bundle_fork");
    assert_eq!(home.head_answer(&rotation), "bundle_fork");
    assert_eq!(home.kept(), pinned);
    assert_eq!(home.redeem(&intent, &key_object, occurrence).1["retry"].as_bool(), Some(true));
    home.clock.fetch_add(5000, Ordering::SeqCst);
    // Then it is taken: verified on the heads kept before its place, over a branch of plain heads alone (crypto objects spec, rule 341).
    assert_eq!(home.head_answer(&rotation), "taken");
    let after = home.kept();
    assert_eq!(after.heads, vec![b64u::encode(&home.heads[0]), b64u::encode(&home.heads[1]), b64u::encode(&rotation)]);
    assert_eq!((after.served.len(), after.stamps.len()), (0, 0));
    assert!(home.log.lines().iter().any(|line| line.ends_with("home.keeper.rotated replaced=1 heads=3")), "{:?}", home.log.lines());
    // The rotation kept this computer, under its new id: still the home, by a replacement as by a head taken in order.
    assert!(after.replaced);
    assert_eq!((home.keeper.standing(), home.keeper.host().0, home.record_names()), (Some(Standing::Home), new_id, new_id));
    let (status, answer) = home.redeem(&intent, &key_object, occurrence);
    assert_eq!((status, answer["error"].as_str()), (400, Some("activation_refused")), "{answer}");
    let mut heads = home.heads.clone();
    heads.push(rotation.clone());
    assert_eq!(home.ticket_names(&heads), Ok(new_id));
    // The planted head is now the fork, and stays out; so does anything its key signs on top of it.
    assert_eq!(home.head_answer(&planted), "bundle_fork");
    let again = keeper(home.dir.path(), &home.keys, &home.hosted, &home.backend, &home.clock, &home.log);
    assert_eq!((again.standing(), again.host().0), (Some(Standing::Home), new_id));
}

/// A replacement that removes this computer: the person moved the Sylo back, whoever held the old root key sent a plain head past the backend,
/// and another device's rotation replaced it.
#[test]
fn a_rotation_that_replaced_a_pinned_head_and_removed_this_computer_holds_the_home_until_its_keys_are_gone() {
    let home = home_of("hk-rotated-fork-away", true);
    let _ = home.runtime();
    let back = home.moved_back();
    assert_eq!(home.head_answer(&back), "taken");
    let planted = home.plain_on(&back, 3, T0 + 3 * DAY);
    assert_eq!(home.head_answer(&planted), "taken");
    let mut heads = home.heads.clone();
    heads.push(back);
    let rotation = home.rotation_by_another(&heads, false, "Away");
    assert_eq!(home.head_answer(&rotation), "taken");
    let after = home.kept();
    assert!(after.replaced);
    assert!(home.log.lines().iter().any(|line| line.ends_with("home.keeper.rotated replaced=1 heads=4")), "{:?}", home.log.lines());
    // The chain lists this computer no more, but it got there by a replacement: a rotation the person abandoned stays a valid head, and
    // whoever relays heads could have passed it. So the folder is held, not wiped, for as long as this device's keys are here.
    assert_eq!(home.keeper.standing(), Some(Standing::Replaced));
    assert_eq!(home.ticket_asked(), (409, Some(String::from("not_home"))));
    // Held through a restart of the keeper.
    let again = keeper(home.dir.path(), &home.keys, &home.hosted, &home.backend, &home.clock, &home.log);
    assert_eq!(again.standing(), Some(Standing::Replaced));
    // The window, on its own chain, which takes no fork, erases this device's keys when the rotation is real: only then is the
    // computer removed, which wipes the home (home spec, rule 67).
    for purpose in ["background", "biometric", "passcode", "vault"] {
        home.keys.remove(&alias(purpose));
    }
    assert_eq!(home.keeper.standing(), Some(Standing::Removed));
    assert_eq!(again.standing(), Some(Standing::Removed));
}

#[test]
fn a_keeper_whose_devices_keys_are_gone_says_not_home_so_the_chain_is_read_from_the_relay() {
    let home = home_of("hk-keys-gone", true);
    let _ = home.runtime();
    let rotation = home.rotation(2);
    // The window erased this device's keys at once when the rotation signed it out (client protocol, rule 258), before the keeper met the head.
    for purpose in ["background", "biometric", "passcode", "vault"] {
        home.keys.remove(&alias(purpose));
    }
    home.keys.erase(&format!("sylo.vault.{TAG}"));
    // No ticket can be signed again, so `unavailable` would be asked for ever: `not_home` has the runtime read the heads (home spec, rule 68).
    assert_eq!(home.ticket_asked(), (409, Some(String::from("not_home"))));
    // That word alone moves nothing: only the head, which needs no key to verify, does.
    assert_eq!(home.keeper.standing(), Some(Standing::Home));
    assert_eq!(home.head_answer(&rotation), "taken");
    assert_eq!(home.keeper.standing(), Some(Standing::Removed));
}

/// The host's own check of a Remote grant (device-host rule 122), over a real chain that takes a rotation: the same grant, verified by the
/// core both times, is taken before the rotation and refused after it, and one signed under the rotation head is taken.
#[test]
fn a_remote_grant_signed_before_a_rotation_is_refused_once_the_chain_holds_it_and_one_signed_after_is_taken() {
    use crate::hands::remote_grant::{BEFORE_ROTATION, verify};
    let home = home_of("hk-grant-rotated", true);
    let grant = |core: &Core, device: &Tape, bundle: &[u8], seq: u64| {
        let members = map(vec![
            ("account", Tape::bytes(&home.hosted.account)),
            ("bundle", Tape::bytes(bundle)),
            ("on", Tape::Bool(true)),
            ("seq", int(seq)),
            ("nbf", int(T0 + DAY)),
        ]);
        sign(core, &home.keys, device, "remote-grant", members, "passcode")
    };
    let (core, device, _) = home.window();
    let before = grant(&core, &device, &home.hosted.pin.1, 1);
    let now = T0 + 3 * DAY;
    assert_eq!(verify("local", &home.heads, &home.hosted.account, &before, 0, now).map(|says| (says.on, says.seq)), Ok((true, 1)));
    // The rotation, and the device it keeps, in the instance that made it: the kept device signs under the rotation head.
    let (rotation, rotating, kept) = home.rotated(2);
    let mut heads = home.heads.clone();
    heads.push(rotation.clone());
    assert_eq!(verify("local", &heads, &home.hosted.account, &before, 0, now), Err(String::from(BEFORE_ROTATION)));
    let id = bytes(&rotating.call("object.decode", vec![("type", Tape::text("bundle")), ("bytes", Tape::bytes(&rotation))]).expect("the head"), "id");
    let after = grant(&rotating, &kept, &id, 2);
    assert_eq!(verify("local", &heads, &home.hosted.account, &after, 1, now).map(|says| (says.on, says.seq)), Ok((true, 2)));
    // A later plain head moves nothing: the grant under the rotation head still stands, and the older one stays refused.
    assert_eq!(verify("local", &heads, &home.hosted.account, &after, 2, now), Err(String::from("stale_item")));
}

/// The host's signer (`hands::sign`) for a device a rotation removed: the chain no longer carries the identity its root key makes, so it
/// anchors no link and names no device under the rotation head. Nothing is refused loudly and nothing named before is lost.
#[cfg(any(target_os = "macos", target_os = "windows"))]
#[test]
fn the_hosts_signer_anchors_no_link_and_names_no_device_once_a_rotation_removed_it() {
    use crate::hands::sign::{DeviceSigner, Sign as _, Unnamed};
    let home = home_of("hk-signer-rotated", true);
    let signer = DeviceSigner::new(Arc::new(home.keys.clone()), "local");
    assert_eq!(signer.anchor_device(TAG, &home.heads), Ok((home.hosted.account, home.hosted.device)));
    signer.pin_account(Some(home.hosted.account));
    assert_eq!(signer.name_device(TAG, &home.heads[1]), Ok(()));
    assert!(signer.can_sign());
    let rotation = home.rotation(2);
    let mut heads = home.heads.clone();
    heads.push(rotation.clone());
    // The whole chain, verified by the core: it ends in an identity this device's root key doesn't make.
    assert_eq!(signer.anchor_device(TAG, &heads), Err(Unnamed::OtherAccount));
    assert_eq!(signer.anchored(TAG, &heads), None);
    // The rotation head lists the kept device alone: this one is named under it no more.
    assert_eq!(signer.name_device(TAG, &rotation), Err(Unnamed::OtherAccount));
    // Unlinked, as the window unlinks it before its keys go, it signs for nobody.
    signer.pin_account(None);
    assert!(!signer.can_sign());
    assert_eq!(signer.proof("host", &[1; 4], T0), None);
}

/// A keeper of `home` in a folder of its own named `name`, with a record naming the take-in's id, over `watched`'s keys.
fn watched_keeper(home: &Home, watched: &Watched, name: &str) -> (Keeper, std::path::PathBuf) {
    let folder = home.dir.path().join(name);
    if !folder.exists() {
        std::fs::create_dir(&folder).expect("a folder");
    }
    if !folder.join(super::device::FILE).exists() {
        super::write_private(&folder.join(super::device::FILE), home.hosted.text().as_bytes()).expect("a record");
    }
    let ticking = Arc::clone(&home.clock);
    let sink: Arc<dyn crate::home::logs::Sink> = Arc::clone(&home.log) as Arc<dyn crate::home::logs::Sink>;
    let keeper = Keeper::new(
        home.hosted.clone(),
        &folder,
        Box::new(watched.clone()),
        Box::new(Net(Arc::clone(&home.backend))),
        Box::new(move || ticking.load(Ordering::SeqCst)),
        sink,
    )
    .expect("a keeper");
    (keeper, folder)
}

/// The id the record in `folder` names.
fn named_in(folder: &Path) -> [u8; 16] {
    Hosted::read(&folder.join(super::device::FILE)).expect("the record").device
}

/// A keeper of `home` that pinned this computer's own rotation, its record written: the head and the new id.
fn pinned_own_rotation(home: &Home, keeper: &Keeper) -> (Vec<u8>, [u8; 16]) {
    assert_eq!(home.ticket_names_by(keeper, &home.heads), Ok(home.hosted.device));
    let (rotation, rotating, kept_device) = home.rotated(2);
    let target = format!("/release/v1/cancel/{}", home.account());
    let (status, answer) = ask(keeper, Operation::Release(Release::Cancel), "POST", &target, &json!({ "head": b64u::encode(&rotation) }));
    assert_eq!((status, answer["head"].as_str()), (200, Some("taken")), "{answer}");
    (rotation, Home::id_in(&rotating, &kept_device))
}

/// The agent takes `hosts() == Some(false)` as this computer's leaving (and a PC unregisters its task): a key store that can't say, on a chain
/// whose rotation kept this computer and a record still naming the old id, decides nothing.
#[test]
fn a_key_store_that_cant_say_at_a_start_after_the_pin_is_no_word_that_this_computer_left() {
    let home = home_of("hk-rotated-blink-start", true);
    let watched = Watched::new(&home.keys);
    let (keeper, folder) = watched_keeper(&home, &watched, "watched");
    let (_, new_id) = pinned_own_rotation(&home, &keeper);
    assert_eq!(named_in(&folder), new_id);
    // A stop between the pin and the record's write, then a start while the key store can't say: at the start's own look and at `hosts`.
    super::write_private(&folder.join(super::device::FILE), home.hosted.text().as_bytes()).expect("the old record");
    drop(keeper);
    watched.blinks.store(2, Ordering::SeqCst);
    let (again, _) = watched_keeper(&home, &watched, "watched");
    assert_eq!(again.hosts(), None, "nothing decided");
    assert_eq!(watched.blinks.load(Ordering::SeqCst), 0);
    // Once it can say: the home, under the new id, and the record written.
    assert_eq!(again.hosts(), Some(true));
    assert_eq!((again.host().0, named_in(&folder)), (new_id, new_id));
}

/// A record the keeper couldn't write at the pin is written at its next ticket or look, while the agent runs; and only a record naming the
/// id it replaces: one a take-in wrote since, naming another device, is left as it is.
#[test]
fn a_record_the_keeper_couldnt_write_at_the_pin_is_written_at_its_next_ticket() {
    let home = home_of("hk-rotated-record-retry", true);
    let watched = Watched::new(&home.keys);
    let (keeper, folder) = watched_keeper(&home, &watched, "watched");
    // The record's replacement can't be made: its fresh file's name is taken by a folder. The keeper's own record writes elsewhere.
    let blocked = folder.join("device.new");
    std::fs::create_dir_all(blocked.join("held")).expect("in the way");
    let (rotation, new_id) = pinned_own_rotation(&home, &keeper);
    assert_eq!((keeper.host().0, named_in(&folder)), (new_id, home.hosted.device));
    assert!(home.log.lines().iter().any(|line| line.ends_with("home.keeper.record_unwritten")), "{:?}", home.log.lines());
    std::fs::remove_dir_all(&blocked).expect("out of the way");
    let mut heads = home.heads.clone();
    heads.push(rotation);
    assert_eq!(home.ticket_names_by(&keeper, &heads), Ok(new_id));
    assert_eq!(named_in(&folder), new_id);
    // A record that names another device (a take-in's since) is never replaced, by the start's look or any other.
    let other = Hosted { device: [7; 16], ..home.hosted.clone() };
    super::write_private(&folder.join(super::device::FILE), other.text().as_bytes()).expect("another record");
    drop(keeper);
    let (again, _) = watched_keeper(&home, &watched, "watched");
    assert_eq!(again.hosts(), Some(true));
    assert_eq!(named_in(&folder), [7; 16]);
}

/// A key store that can't say for a moment when the keeper pins a rotation made here: the keeper holds the old id until its next ticket or
/// look at whether it hosts, which take the new one, as `standing` does all along.
#[test]
fn a_key_store_that_couldnt_say_at_the_pin_leaves_the_old_id_only_until_the_next_ticket_or_look() {
    for by_ticket in [true, false] {
        let home = home_of(if by_ticket { "hk-rotated-blink-ticket" } else { "hk-rotated-blink-hosts" }, true);
        let watched = Watched::new(&home.keys);
        let folder = home.dir.path().join("watched");
        std::fs::create_dir(&folder).expect("a folder");
        let hosted = home.hosted.clone();
        super::write_private(&folder.join(super::device::FILE), hosted.text().as_bytes()).expect("a record");
        let ticking = Arc::clone(&home.clock);
        let sink: Arc<dyn crate::home::logs::Sink> = Arc::clone(&home.log) as Arc<dyn crate::home::logs::Sink>;
        let keeper = Keeper::new(
            hosted,
            &folder,
            Box::new(watched.clone()),
            Box::new(Net(Arc::clone(&home.backend))),
            Box::new(move || ticking.load(Ordering::SeqCst)),
            sink,
        )
        .expect("a keeper");
        assert_eq!(home.ticket_names_by(&keeper, &home.heads), Ok(home.hosted.device));
        let (rotation, rotating, kept_device) = home.rotated(2);
        let new_id = Home::id_in(&rotating, &kept_device);
        watched.blinks.store(1, Ordering::SeqCst);
        let target = format!("/release/v1/cancel/{}", home.account());
        let (status, answer) = ask(&keeper, Operation::Release(Release::Cancel), "POST", &target, &json!({ "head": b64u::encode(&rotation) }));
        assert_eq!((status, answer["head"].as_str()), (200, Some("taken")), "{answer}");
        assert_eq!(watched.blinks.load(Ordering::SeqCst), 0, "the key store was asked at the pin");
        assert_eq!(keeper.host().0, home.hosted.device, "the pin couldn't take the new id");
        assert_eq!(keeper.standing(), Some(Standing::Home), "where it stands never hung on it");
        let mut heads = home.heads.clone();
        heads.push(rotation);
        if by_ticket {
            assert_eq!(home.ticket_names_by(&keeper, &heads), Ok(new_id));
        } else {
            assert_eq!(keeper.hosts(), Some(true));
        }
        assert_eq!(keeper.host().0, new_id);
        assert_eq!(Hosted::read(&folder.join(super::device::FILE)).expect("the record").device, new_id);
    }
}
