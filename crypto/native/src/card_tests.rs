//! A purchase from the card store through a phone's instance, as the app makes it (crypto objects spec, rules 148 to 161): the card kept in
//! the vault and listed by its labels, the action object made on the device, the approval signed with the platform's biometric key and checked
//! by your Sylo's instance, the code held behind a handle, and the card sent by the core's own HTTPS client to a local processor with a test
//! root of its own. P-256 keys of the library stand in for the hardware's.

use std::collections::BTreeMap;
use std::pin::pin;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::task::{Context, Poll, Wake, Waker};
use std::thread::{self, Thread};
use std::time::{Duration, Instant};

use p256::ecdsa::SigningKey;
use p256::ecdsa::signature::hazmat::PrehashSigner as _;
use sylo_crypto_core::hash::sha256;
use sylo_crypto_wasm::ops::State;
use sylo_crypto_wasm::tape::{self, Tape};

use crate::Instance;
use crate::https::tests::{BOTH, PAY, Reply, Server, client, server};

const T0: i64 = 1_790_000_000_000;
const MINUTE: i64 = 60_000;
const NUMBER: &str = "5555555555554444";
const BODY: &str = "card[number]=4242424242424242&card[exp_month]=07&card[exp_year]=34&card[cvc]=123&amount=4599&currency=usd&billing[name]=A+Shopper";

fn map(members: Vec<(&str, Tape)>) -> Tape {
    Tape::Map(members.into_iter().map(|(name, value)| (String::from(name), value)).collect::<BTreeMap<_, _>>())
}

fn call(instance: &Instance, operation: &str, args: Vec<(&str, Tape)>) -> (u8, Tape) {
    let mut request = Vec::new();
    tape::write(&Tape::Array(vec![Tape::text(operation), map(args)]), &mut request).unwrap();
    let outcome = instance.call(request);
    (outcome.status, tape::read(&outcome.output).unwrap())
}

fn ok(instance: &Instance, operation: &str, args: Vec<(&str, Tape)>) -> Tape {
    let (status, output) = call(instance, operation, args);
    assert_eq!(status, 0, "{operation}: {output:?}");
    output
}

/// Runs a future to its end on this thread, parking while it waits: the instance's own futures need no runtime.
fn block_on<F: Future>(future: F) -> F::Output {
    struct Unpark(Thread);
    impl Wake for Unpark {
        fn wake(self: Arc<Self>) {
            self.0.unpark();
        }
    }
    let waker = Waker::from(Arc::new(Unpark(thread::current())));
    let mut context = Context::from_waker(&waker);
    let mut future = pin!(future);
    loop {
        if let Poll::Ready(output) = future.as_mut().poll(&mut context) {
            return output;
        }
        thread::park();
    }
}

fn pay_request(args: Vec<(&str, Tape)>) -> Vec<u8> {
    let mut request = Vec::new();
    tape::write(&Tape::Array(vec![Tape::text("device.card_pay"), map(args)]), &mut request).unwrap();
    request
}

/// `device.card_pay` through the instance's asynchronous call, as the app makes it.
fn card_pay(instance: &Instance, args: Vec<(&str, Tape)>) -> (u8, Tape) {
    let outcome = block_on(instance.card_pay(pay_request(args)));
    (outcome.status, tape::read(&outcome.output).unwrap())
}

fn paid(instance: &Instance, args: Vec<(&str, Tape)>) -> Tape {
    let (status, output) = card_pay(instance, args);
    assert_eq!(status, 0, "device.card_pay: {output:?}");
    output
}

fn member(value: &Tape, name: &str) -> Tape {
    let Tape::Map(members) = value else { panic!("not a map: {value:?}") };
    members.get(name).unwrap_or_else(|| panic!("no {name} in {value:?}")).clone()
}

fn bytes(value: &Tape) -> Vec<u8> {
    let Tape::Bytes(bytes) = value else { panic!("not bytes: {value:?}") };
    bytes.clone()
}

/// An instance whose HTTPS client trusts the test root and dials `local`, whatever the host.
fn phone(local: &Server, dials: &Arc<AtomicUsize>) -> Instance {
    let instance = Instance { state: Mutex::new(Some(State::default())), client: Arc::new(client(local, dials, Duration::from_secs(5))) };
    ok(&instance, "instance.init", vec![("environment", Tape::text("staging"))]);
    instance
}

/// The platform's keys, by role: P-256 keys of the library, from fixed seeds.
struct Platform(Vec<(&'static str, SigningKey)>);

impl Platform {
    fn new() -> Self {
        let key = |n: u8| SigningKey::from_slice(&sha256(&[n; 8])).unwrap();
        Self(vec![("background", key(1)), ("biometric", key(2)), ("passcode", key(3))])
    }

    fn public(&self) -> Tape {
        let entry =
            |(role, key): &(&str, SigningKey)| map(vec![("role", Tape::text(role)), ("pk", Tape::bytes(key.verifying_key().to_sec1_point(false).as_bytes()))]);
        Tape::Array(self.0.iter().map(entry).collect())
    }

    /// The DER of the platform's signature of a message, as hardware gives one.
    fn sign(&self, role: &str, message: &[u8]) -> Vec<u8> {
        let key = &self.0.iter().find(|(held, _)| *held == role).unwrap().1;
        let signature: p256::ecdsa::Signature = key.sign_prehash(&sha256(message)).unwrap();
        let raw = signature.normalize_s().to_bytes();
        let integer = |value: &[u8]| {
            let start = value.iter().position(|byte| *byte != 0).unwrap_or(value.len().saturating_sub(1));
            let mut digits = value[start..].to_vec();
            if digits[0] & 0x80 != 0 {
                digits.insert(0, 0);
            }
            [vec![0x02, u8::try_from(digits.len()).unwrap()], digits].concat()
        };
        let body = [integer(&raw[..32]), integer(&raw[32..])].concat();
        [vec![0x30, u8::try_from(body.len()).unwrap()], body].concat()
    }
}

/// What the app does for an object a device key signs: the core prepares it, the platform signs, the core finishes it.
fn signed(phone: &Instance, platform: &Platform, device: &Tape, kind: &str, members: Tape, role: &str) -> Tape {
    let prepared = ok(phone, "device.prepare", vec![("handle", device.clone()), ("type", Tape::text(kind)), ("members", members), ("role", Tape::text(role))]);
    let signature = platform.sign(role, &bytes(&member(&prepared, "message")));
    let finishing = vec![("handle", device.clone()), ("type", Tape::text(kind)), ("role", Tape::text(role)), ("body", member(&prepared, "body"))];
    member(&ok(phone, "device.finish", [finishing, vec![("signature", Tape::Bytes(signature))]].concat()), "signed")
}

fn recogniser() -> Tape {
    let field = |at: &str, is: &str, form: Option<&str>| {
        let mut members = vec![("at", Tape::text(at)), ("is", Tape::text(is))];
        members.extend(form.map(|form| ("form", Tape::text(form))));
        map(members)
    };
    let rewrite = |at: &str, to: Tape| map(vec![("at", Tape::text(at)), ("to", to)]);
    map(vec![
        ("v", Tape::Int(1)),
        ("type", Tape::text("card-recogniser")),
        ("id", Tape::text("pay-example")),
        ("frames", Tape::Array(vec![Tape::text("https://js.pay.example")])),
        ("host", Tape::text("pay.example")),
        ("method", Tape::text("POST")),
        ("path", Tape::text("/v1/intents/*/confirm")),
        ("body", Tape::text("form")),
        ("test", map(vec![("number", Tape::text("4242424242424242")), ("month", Tape::Int(7)), ("year", Tape::Int(2034)), ("code", Tape::text("123"))])),
        (
            "fields",
            Tape::Array(vec![
                field("card[number]", "number", None),
                field("card[exp_month]", "month", Some("mm")),
                field("card[exp_year]", "year", Some("yy")),
                field("card[cvc]", "code", None),
                field("billing[name]", "name", None),
            ]),
        ),
        (
            "amount",
            map(vec![("from", Tape::text("request")), ("amount", Tape::text("amount")), ("currency", Tape::text("currency")), ("form", Tape::text("minor"))]),
        ),
        ("absent", Tape::Array(vec![Tape::text("save_card")])),
        ("headers", Tape::Array(vec![Tape::text("content-type"), Tape::text("origin")])),
        (
            "answer",
            map(vec![
                ("headers", Tape::Array(vec![Tape::text("content-type")])),
                ("rewrite", Tape::Array(vec![rewrite("/card/last4", Tape::text("4242")), rewrite("/card/brand", Tape::text("visa"))])),
            ]),
        ),
    ])
}

fn paused(url: &str, body: &str) -> Tape {
    let header = |name: &str, value: &str| Tape::Array(vec![Tape::text(name), Tape::text(value)]);
    map(vec![
        ("method", Tape::text("POST")),
        ("url", Tape::text(url)),
        (
            "headers",
            Tape::Array(vec![
                header("content-type", "application/x-www-form-urlencoded"),
                header("cookie", "session=1"),
                header("origin", "https://js.pay.example"),
            ]),
        ),
        ("body", Tape::bytes(body.as_bytes())),
    ])
}

/// A phone with the vault and one card, the purchase's action and its approval, and the code held: what `device.card_pay` takes.
struct Purchase {
    phone: Instance,
    pay: Vec<(&'static str, Tape)>,
    action: Tape,
    approval: Tape,
    head: Tape,
    request: Tape,
}

fn purchase(local: &Server, dials: &Arc<AtomicUsize>) -> Purchase {
    purchase_by(local, dials, "biometric")
}

/// As [`purchase`], approved with the phone's presence key of `role`.
fn purchase_by(local: &Server, dials: &Arc<AtomicUsize>, role: &str) -> Purchase {
    let phone = phone(local, dials);
    let platform = Platform::new();
    let device = member(&ok(&phone, "device.create", vec![("keys", platform.public())]), "handle");
    let epochs = Tape::Array(
        ["connectors", "conversation", "core", "profile", "vault"]
            .map(|scope| map(vec![("scope", Tape::text(scope)), ("epoch", Tape::Int(1)), ("from", Tape::Int(T0))]))
            .to_vec(),
    );
    let head = member(&ok(&phone, "device.genesis", vec![("handle", device.clone()), ("at", Tape::Int(T0)), ("epochs", epochs)]), "head");
    let opened = ok(&phone, "chain.open", vec![("heads", Tape::Array(vec![head.clone()])), ("pinned", Tape::Null)]);
    let (chain, account) = (member(&opened, "handle"), member(&opened, "account"));
    let bundle = member(&ok(&phone, "chain.last", vec![("chain", chain.clone())]), "head");

    let address = map(vec![("line1", Tape::text("1 Main St")), ("city", Tape::text("Springfield")), ("country", Tape::text("US"))]);
    let contents =
        map(vec![("number", Tape::text(NUMBER)), ("month", Tape::Int(8)), ("year", Tape::Int(2031)), ("name", Tape::text("Ana Lopez")), ("address", address)]);
    let record = vec![("handle", device.clone()), ("chain", chain.clone()), ("kind", Tape::text("card")), ("version", Tape::Int(1))];
    let sealed = ok(&phone, "device.seal_vault_item", [record.clone(), vec![("id", Tape::Null), ("contents", contents), ("now", Tape::Int(T0))]].concat());
    let (id, envelope) = (member(&sealed, "id"), member(&sealed, "envelope"));
    let labels = member(
        &ok(&phone, "device.open_vault_labels", [record, vec![("id", id.clone()), ("seen", Tape::Null), ("envelope", envelope.clone())]].concat()),
        "labels",
    );
    assert_eq!((member(&labels, "brand"), member(&labels, "last4")), (Tape::text("mastercard"), Tape::text("4444")));
    let Tape::Map(shown) = &labels else { panic!("labels aren't a map") };
    assert!(!shown.contains_key("number") && !shown.contains_key("address"), "the card list never gets the number or the address");

    let request = map(vec![
        ("id", Tape::text("pay-1")),
        ("run", Tape::text("run-7")),
        ("merchant", Tape::text("shop.example.com")),
        ("amount", Tape::Int(4599)),
        ("currency", Tape::text("USD")),
        ("top", Tape::text("https://shop.example.com")),
        ("recogniser", Tape::text("pay-example")),
        ("host", Tape::text("pay.example")),
        ("expires", Tape::Int(T0 + 10 * MINUTE)),
    ]);
    let made = ok(
        &phone,
        "device.card_action",
        vec![("chain", chain.clone()), ("request", request.clone()), ("card", id.clone()), ("exp", Tape::Int(T0 + 5 * MINUTE))],
    );
    let action = member(&made, "action");
    let approval_members = map(vec![
        ("account", account),
        ("bundle", bundle),
        ("action", member(&made, "id")),
        ("count", Tape::Int(1)),
        ("nbf", Tape::Int(T0)),
        ("exp", Tape::Int(T0 + 5 * MINUTE)),
    ]);
    let approval = signed(&phone, &platform, &device, "approval", approval_members, role);
    let code = member(&ok(&phone, "card.code", vec![("code", Tape::text("737"))]), "handle");
    let pay = vec![
        ("handle", device),
        ("chain", chain),
        ("code", code),
        ("action", action.clone()),
        ("approval", approval.clone()),
        ("recogniser", recogniser()),
        ("request", paused("https://pay.example/v1/intents/pi_1/confirm", BODY)),
        ("id", id),
        ("version", Tape::Int(1)),
        ("seen", Tape::Null),
        ("envelope", envelope),
        ("now", Tape::Int(T0 + MINUTE)),
    ];
    Purchase { phone, pay, action, approval, head, request }
}

fn answered(body: &str) -> Reply {
    let answer = format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nSet-Cookie: m=1\r\nContent-Length: {}\r\n\r\n{body}", body.len());
    Reply::Tls(PAY, &BOTH, answer.into_bytes())
}

#[test]
fn a_card_from_the_store_goes_to_the_processor_from_the_phones_core_and_only_the_rewritten_answer_comes_back() {
    let local = server(answered(r#"{"id":"pi_1","status":"succeeded","card":{"brand":"mastercard","last4":"4444"}}"#));
    let dials = Arc::new(AtomicUsize::new(0));
    let Purchase { phone, pay, action, approval, head, request } = purchase(&local, &dials);

    // Your Sylo's instance checks the approval before it tells the box to pay.
    let sylo = Instance::new();
    ok(&sylo, "instance.init", vec![("environment", Tape::text("staging"))]);
    let chain = member(&ok(&sylo, "chain.open", vec![("heads", Tape::Array(vec![head])), ("pinned", Tape::Null)]), "handle");
    let checking =
        vec![("chain", chain), ("approval", approval), ("action", action), ("request", request), ("now", Tape::Int(T0 + MINUTE)), ("used", Tape::Int(0))];
    let verified = ok(&sylo, "approval.verify_card", [checking, vec![("since", Tape::Null)]].concat());
    assert_eq!(member(&verified, "role"), Tape::text("biometric"));

    let code = pay.iter().find(|(name, _)| *name == "code").map(|(_, handle)| handle.clone()).unwrap();
    let paid = paid(&phone, pay);
    assert_eq!(member(&paid, "sent"), Tape::Bool(true));
    let answer = member(&paid, "answer");
    assert_eq!(member(&answer, "status"), Tape::Int(200));
    assert_eq!(member(&answer, "headers"), Tape::Array(vec![Tape::Array(vec![Tape::text("content-type"), Tape::text("application/json")])]));
    assert_eq!(bytes(&member(&answer, "body")), br#"{"id":"pi_1","status":"succeeded","card":{"brand":"visa","last4":"4242"}}"#);

    let sent = String::from_utf8(local.received.recv_timeout(Duration::from_secs(1)).unwrap()).unwrap();
    let body = "card[number]=5555555555554444&card[exp_month]=08&card[exp_year]=31&card[cvc]=737&amount=4599&currency=usd&billing[name]=Ana+Lopez";
    let expected = format!(
        "POST /v1/intents/pi_1/confirm HTTP/1.1\r\nhost: pay.example\r\ncontent-type: application/x-www-form-urlencoded\r\norigin: https://js.pay.example\r\n\
         content-length: {}\r\nconnection: close\r\n\r\n{body}",
        body.len()
    );
    assert_eq!(sent, expected, "the card and the code where the test card was, the name the card's, no cookie, every other byte as it was");
    assert_eq!(dials.load(Ordering::SeqCst), 1, "sent once");
    assert_eq!(call(&phone, "drop", vec![("handle", code), ("kind", Tape::text("card_code"))]).0, 2, "the code went with the call");
}

#[test]
fn a_passcode_keys_approval_pays_as_a_biometric_ones_does() {
    let local = server(answered(r#"{"id":"pi_1","status":"succeeded","card":{"brand":"mastercard","last4":"4444"}}"#));
    let dials = Arc::new(AtomicUsize::new(0));
    let Purchase { phone, pay, action, approval, head, request } = purchase_by(&local, &dials, "passcode");

    let sylo = Instance::new();
    ok(&sylo, "instance.init", vec![("environment", Tape::text("staging"))]);
    let chain = member(&ok(&sylo, "chain.open", vec![("heads", Tape::Array(vec![head])), ("pinned", Tape::Null)]), "handle");
    let checking =
        vec![("chain", chain), ("approval", approval), ("action", action), ("request", request), ("now", Tape::Int(T0 + MINUTE)), ("used", Tape::Int(0))];
    let verified = ok(&sylo, "approval.verify_card", [checking, vec![("since", Tape::Null)]].concat());
    assert_eq!(member(&verified, "role"), Tape::text("passcode"));

    let paid = paid(&phone, pay);
    assert_eq!(member(&paid, "sent"), Tape::Bool(true));
    assert_eq!(member(&member(&paid, "answer"), "status"), Tape::Int(200));
    assert_eq!(dials.load(Ordering::SeqCst), 1, "sent once, under the passcode key's approval");
}

#[test]
fn nothing_connects_for_a_request_the_approval_doesnt_name_and_the_code_goes_all_the_same() {
    let local = server(answered("{}"));
    let dials = Arc::new(AtomicUsize::new(0));
    let Purchase { phone, mut pay, .. } = purchase(&local, &dials);
    let code = pay.iter().find(|(name, _)| *name == "code").map(|(_, handle)| handle.clone()).unwrap();
    for (name, value) in &mut pay {
        if *name == "request" {
            *value = paused("https://other.example/v1/intents/pi_1/confirm", BODY);
        }
    }
    assert_eq!(card_pay(&phone, pay.clone()), (1, Tape::text("wrong_host")));
    assert_eq!(dials.load(Ordering::SeqCst), 0);
    assert_eq!(call(&phone, "drop", vec![("handle", code), ("kind", Tape::text("card_code"))]).0, 2, "the code went with the call");
    assert_eq!(card_pay(&phone, pay).0, 2, "and a second call has no code to send");
}

#[test]
fn a_processor_that_stops_answering_leaves_the_outcome_unknown_and_an_answer_still_holding_the_card_is_kept_back() {
    let dials = Arc::new(AtomicUsize::new(0));
    let silent = server(Reply::Silent);
    let Purchase { phone, pay, .. } = purchase(&silent, &dials);
    let unknown = Instance { client: Arc::new(client(&silent, &dials, Duration::from_millis(400))), ..phone };
    assert_eq!(paid(&unknown, pay), map(vec![("sent", Tape::Bool(true))]), "sent, no answer: never sent again");

    let echoing = server(answered(&format!(r#"{{"id":"pi_1","card":{{"last4":"4444","number":"{NUMBER}"}}}}"#)));
    let Purchase { phone, pay, .. } = purchase(&echoing, &dials);
    assert_eq!(paid(&phone, pay), map(vec![("sent", Tape::Bool(true)), ("refused", Tape::text("answer_holds_card"))]));

    let last4 = server(answered(r#"{"id":"pi_1","shown":"4444"}"#));
    let Purchase { phone, pay, .. } = purchase(&last4, &dials);
    assert_eq!(paid(&phone, pay), map(vec![("sent", Tape::Bool(true)), ("refused", Tape::text("answer_holds_card"))]));
}

#[test]
fn the_card_goes_from_a_thread_of_its_own_while_the_instance_serves_its_other_calls() {
    let dials = Arc::new(AtomicUsize::new(0));
    let silent = server(Reply::Silent);
    let Purchase { phone, pay, .. } = purchase(&silent, &dials);
    let phone = Instance { client: Arc::new(client(&silent, &dials, Duration::from_millis(1500))), ..phone };
    let started = Instant::now();
    let mut sending = Box::pin(phone.card_pay(pay_request(pay)));
    assert!(sending.as_mut().poll(&mut Context::from_waker(Waker::noop())).is_pending(), "the call gives way at once");
    let asked = Instant::now();
    assert_eq!(call(&phone, "version", vec![]).0, 0);
    assert!(asked.elapsed() < Duration::from_millis(500), "another call isn't held up by the send");
    let outcome = block_on(sending);
    assert_eq!(tape::read(&outcome.output).unwrap(), map(vec![("sent", Tape::Bool(true))]), "the processor went quiet: the card may have gone");
    assert!(started.elapsed() >= Duration::from_millis(1500));
    assert_eq!(dials.load(Ordering::SeqCst), 1, "sent once");
}

#[test]
fn the_instances_own_call_sends_no_card_and_uses_the_code_up() {
    let local = server(answered("{}"));
    let dials = Arc::new(AtomicUsize::new(0));
    let Purchase { phone, pay, .. } = purchase(&local, &dials);
    let (status, message) = call(&phone, "device.card_pay", pay.clone());
    assert_eq!(status, 2, "{message:?}");
    assert_eq!(dials.load(Ordering::SeqCst), 0, "nothing connected");
    assert_eq!(card_pay(&phone, pay).0, 2, "the code went with the call");
    assert_eq!(card_pay(&phone, vec![]).0, 2, "a call of another shape is no send");
}

#[test]
fn the_webassembly_build_and_a_dev_device_send_no_card() {
    let local = server(answered("{}"));
    let dials = Arc::new(AtomicUsize::new(0));
    let Purchase { phone, pay, .. } = purchase(&local, &dials);
    let mut state = phone.state.lock().unwrap().take().unwrap();
    let mut request = Vec::new();
    tape::write(&Tape::Array(vec![Tape::text("device.card_pay"), map(pay)]), &mut request).unwrap();
    let (status, _) = sylo_crypto_wasm::ops::call(&request, &mut state, &mut crate::Os);
    assert_eq!(status, sylo_crypto_wasm::ops::Status::Misuse, "no HTTPS client, no card sent");
    assert_eq!(dials.load(Ordering::SeqCst), 0);
    let dev = Instance { state: Mutex::new(Some(state)), client: Arc::new(client(&local, &dials, Duration::from_secs(1))) };
    let created = member(&ok(&dev, "dev.create", vec![]), "handle");
    assert_eq!(call(&dev, "dev.card_pay", vec![("handle", created)]).0, 2);
}

#[test]
fn the_cards_test_only_halves_are_no_call_of_an_instance() {
    let instance = Instance::new();
    ok(&instance, "instance.init", vec![("environment", Tape::text("staging"))]);
    for operation in ["card.request", "card.answer", "card.lookup", "device.card_request", "device.card_answer", "dev.card_request", "card_request"] {
        let (status, message) = call(&instance, operation, vec![]);
        assert_eq!(status, 2, "{operation}: {message:?}");
    }
}

#[test]
fn an_export_the_phone_reads_by_its_path_is_sealed_into_the_vault_and_only_counts_come_back() {
    let phone = Instance::new();
    ok(&phone, "instance.init", vec![("environment", Tape::text("staging"))]);
    let platform = Platform::new();
    let device = member(&ok(&phone, "device.create", vec![("keys", platform.public())]), "handle");
    let epochs = Tape::Array(["core", "vault"].map(|scope| map(vec![("scope", Tape::text(scope)), ("epoch", Tape::Int(1)), ("from", Tape::Int(T0))])).to_vec());
    let head = member(&ok(&phone, "device.genesis", vec![("handle", device.clone()), ("at", Tape::Int(T0)), ("epochs", epochs)]), "head");
    let chain = member(&ok(&phone, "chain.open", vec![("heads", Tape::Array(vec![head])), ("pinned", Tape::Null)]), "handle");

    let path = std::env::temp_dir().join(format!("sylo-import-{}.csv", std::process::id()));
    std::fs::write(&path, "name,url,username,password\nExample,https://login.example.com,ana,correct horse\nApp,android://com.example,ana,x\n").unwrap();
    let args = vec![
        ("handle", device.clone()),
        ("chain", chain.clone()),
        ("held", Tape::Array(vec![])),
        ("neverFill", Tape::Array(vec![])),
        ("now", Tape::Int(T0 + MINUTE)),
    ];
    let mut request = Vec::new();
    tape::write(&Tape::Array(vec![Tape::text("device.import_logins"), map(args.clone())]), &mut request).unwrap();
    let outcome = phone.import_logins(path.to_string_lossy().into_owned(), request.clone());
    std::fs::remove_file(&path).unwrap();
    assert_eq!(outcome.status, 0);
    let imported = tape::read(&outcome.output).unwrap();
    let counts = member(&imported, "counts");
    assert_eq!((member(&counts, "logins"), member(&counts, "not_website")), (Tape::Int(1), Tape::Int(1)));
    let listed = member(&imported, "records");
    let Tape::Array(records) = &listed else { panic!("no records") };
    let record = records.first().unwrap();
    let opened = [
        vec![("handle", device), ("chain", chain), ("kind", Tape::text("login")), ("version", Tape::Int(1)), ("seen", Tape::Null)],
        vec![("id", member(record, "id")), ("envelope", member(record, "envelope"))],
    ]
    .concat();
    let labels = member(&ok(&phone, "device.open_login_labels", opened), "labels");
    assert_eq!(member(&labels, "username"), Tape::text("ana"));
    // Nothing of the file comes back: the records are envelopes, the counts numbers.
    assert!(!format!("{imported:?}").contains("correct horse"));
    // A file that isn't there is the caller's mistake; any call but an import is refused this way.
    assert_eq!(phone.import_logins(path.to_string_lossy().into_owned(), request).status, 2);
}
