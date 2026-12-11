//! The card store's code beyond its vectors: strict JSON as the core reads and writes it, and `pay` (crypto objects spec, rule 161), which no
//! vector runs, over a transport that records what it was asked to send and answers as each test scripts it.

use alloc::collections::VecDeque;
use alloc::format;
use alloc::string::String;
use alloc::vec::Vec;

use crate::card::{self, PaymentRequest};
use crate::cbor::{Map, Value};
use crate::chain::Chain;
use crate::dev::DevDevice;
use crate::error::Code;
use crate::es256::PrivateKey;
use crate::hash::object_id;
use crate::json::{self, Json};
use crate::make::sign_object_of;
use crate::object::ObjectType;
use crate::processor::{self, Answer, Paid, Purchase, Request, Transport, Unsent};
use crate::sign::SigningKey;
use crate::test_support::{Counter, T0};

const ACCOUNT: [u8; 32] = [0x11; 32];
const CARD: &str = "cardRecordId0123456789";
const NUMBER: &str = "5555555555554444";

#[test]
fn json_reads_strictly_and_writes_as_json_stringify_does() {
    let read = |text: &str| json::read(text.as_bytes());
    let document = read(" {\"b\":[1,-2,true,null],\"a\":\"\\u00e9\\ud83d\\ude00\\n\\\"/\\u001f\",\"c\":{}} ").unwrap();
    assert_eq!(json::write(&document), "{\"b\":[1,-2,true,null],\"a\":\"\u{e9}\u{1f600}\\n\\\"/\\u001f\",\"c\":{}}".as_bytes());
    for refused in [
        "{\"a\":1,\"a\":2}",
        "{\"a\":1.5}",
        "{\"a\":1e3}",
        "{\"a\":-0}",
        "{\"a\":01}",
        "{\"a\":9007199254740992}",
        "{\"a\":\"\\ud83d\"}",
        "{\"a\":\"\\ude00\"}",
        "{\"a\":\"tab\there\"}",
        "{\"a\":NaN}",
        "{\"a\":1} x",
        "\u{feff}{}",
        "",
    ] {
        assert!(read(refused).is_none(), "{refused}");
    }
    assert!(json::read(b"{\"a\":\"\xff\"}").is_none(), "ill-formed UTF-8");
    let deep = |depth: usize| alloc::format!("{}{}", "[".repeat(depth), "]".repeat(depth));
    assert!(read(&deep(json::MAX_DEPTH)).is_some());
    assert!(read(&deep(json::MAX_DEPTH + 1)).is_none(), "past the reader's depth, refused rather than read");
    assert_eq!(read("9007199254740991"), Some(Json::Int(9_007_199_254_740_991)));
}

#[test]
fn a_pointer_sets_every_place_a_star_names_and_leaves_alone_what_the_document_lacks() {
    let mut document = json::read(br#"{"charges":[{"card":{"last4":"4444"}},{"card":{}},{"other":1}],"a/b":{"~":1}}"#).unwrap();
    json::set_all(&mut document, &json::pointer("/charges/*/card/last4").unwrap(), &Json::Text(String::from("4242")));
    json::set_all(&mut document, &json::pointer("/a~1b/~0").unwrap(), &Json::Int(2));
    json::set_all(&mut document, &json::pointer("/missing/x").unwrap(), &Json::Int(3));
    assert_eq!(json::write(&document), br#"{"charges":[{"card":{"last4":"4242"}},{"card":{}},{"other":1}],"a/b":{"~":2}}"#);
    assert_eq!(json::get(&document, "/charges/01"), None, "an index with a leading zero names nothing");
}

/// A transport that records each request it is given and gives the next scripted outcome.
struct Scripted {
    sent: Vec<(String, Request)>,
    outcomes: VecDeque<Result<Answer, Unsent>>,
}

impl Transport for Scripted {
    fn send(&mut self, host: &str, request: Request) -> Result<Answer, Unsent> {
        self.sent.push((String::from(host), request));
        self.outcomes.pop_front().unwrap_or(Err(Unsent::NotSent))
    }
}

fn scripted(outcomes: Vec<Result<Answer, Unsent>>) -> Scripted {
    Scripted { sent: Vec::new(), outcomes: outcomes.into() }
}

fn answer(status: i64, body: &str) -> Answer {
    Answer { status, headers: Vec::from([(String::from("content-type"), String::from("application/json"))]), body: body.as_bytes().to_vec() }
}

fn text_list(items: &[&str]) -> Value {
    Value::Array(items.iter().map(|item| Value::text(item)).collect())
}

fn map_of(members: &[(&str, Value)]) -> Map {
    let mut map = Map::new();
    for (name, value) in members {
        map.insert(name, value.clone()).unwrap();
    }
    map
}

fn map(members: &[(&str, Value)]) -> Value {
    Value::Map(map_of(members))
}

/// A JSON processor whose payment request names no amount, so its recogniser looks the amount up first (rule 159).
fn recogniser() -> Value {
    recogniser_with(&[])
}

/// The same processor with more fields, each `(path, part)`: the parts of a billing address its request carries.
fn recogniser_with(more: &[(&str, &str)]) -> Value {
    let field = |at: &str, is: &str, form: Option<&str>| {
        let mut members = Vec::from([("at", Value::text(at)), ("is", Value::text(is))]);
        members.extend(form.map(|form| ("form", Value::text(form))));
        map(&members)
    };
    map(&[
        ("v", Value::Int(1)),
        ("type", Value::text("card-recogniser")),
        ("id", Value::text("pay-example-json")),
        ("frames", text_list(&["https://js.pay.example"])),
        ("host", Value::text("api.pay.example")),
        ("method", Value::text("POST")),
        ("path", Value::text("/v2/payments/*/confirm")),
        ("body", Value::text("json")),
        ("test", map(&[("number", Value::text("4242424242424242")), ("month", Value::Int(7)), ("year", Value::Int(2034)), ("code", Value::text("123"))])),
        (
            "fields",
            Value::Array(
                [
                    field("/card/number", "number", None),
                    field("/card/month", "month", Some("int")),
                    field("/card/year", "year", Some("int")),
                    field("/card/cvc", "code", None),
                ]
                .into_iter()
                .chain(more.iter().map(|(at, is)| field(at, is, None)))
                .collect(),
            ),
        ),
        (
            "amount",
            map(&[
                ("from", Value::text("lookup")),
                ("amount", Value::text("/amount")),
                ("currency", Value::text("/currency")),
                ("form", Value::text("decimal-2")),
            ]),
        ),
        ("lookup", map(&[("path", Value::text("/v2/payments/{1}")), ("query", Value::Array(Vec::from([text_list(&["secret", "/secret"])])))])),
        ("headers", text_list(&["content-type"])),
        (
            "answer",
            map(&[
                ("headers", text_list(&["content-type"])),
                ("rewrite", Value::Array(Vec::from([map(&[("at", Value::text("/last4")), ("to", Value::text("4242"))])]))),
            ]),
        ),
    ])
}

fn paused(host: &str) -> Value {
    let body = br#"{"secret":"pm_2_secret_y","card":{"number":"4242424242424242","month":7,"year":2034,"cvc":"123"}}"#;
    let headers = Value::Array(Vec::from([
        text_list(&["content-type", "application/json"]),
        text_list(&["cookie", "id=1"]),
        text_list(&["origin", "https://js.pay.example"]),
    ]));
    map(&[
        ("method", Value::text("POST")),
        ("url", Value::text(&alloc::format!("https://{host}/v2/payments/pay_9/confirm"))),
        ("headers", headers),
        ("body", Value::bytes(body)),
    ])
}

fn card() -> Map {
    map_of(&[
        ("kind", Value::text("card")),
        ("number", Value::text(NUMBER)),
        ("month", Value::Int(8)),
        ("year", Value::Int(2031)),
        ("name", Value::text("Ana")),
    ])
}

/// An approved purchase of 45.99 USD at the JSON processor: the action the device made, and its approval signed with the presence key.
fn approved(key: &PrivateKey, recogniser: &str) -> (Vec<u8>, Vec<u8>) {
    let random = &mut Counter(7);
    let request = PaymentRequest {
        id: "pay-1",
        run: "run-7",
        merchant: "shop.example.com",
        amount: 4599,
        currency: "USD",
        top: "https://shop.example.com",
        recogniser,
        host: "api.pay.example",
        expires: T0 + 600_000,
        ship: None,
    };
    let action = card::action(&ACCOUNT, &request, CARD, T0 + 300_000, random).unwrap();
    let int = |value: u64| Value::Int(i64::try_from(value).unwrap());
    let members = map_of(&[
        ("account", Value::bytes(&ACCOUNT)),
        ("bundle", Value::bytes(&[0x22; 32])),
        ("action", Value::bytes(&object_id(&action).unwrap())),
        ("count", Value::Int(1)),
        ("nbf", int(T0)),
        ("exp", int(T0 + 300_000)),
        ("nonce", Value::bytes(&[0x33; 16])),
    ]);
    let approval = sign_object_of(ObjectType::Approval, &members, SigningKey::Es256(key), random).unwrap();
    (action, approval)
}

fn pay(host: &str, transport: &mut Scripted) -> Result<Paid, Code> {
    pay_at(&recogniser(), &paused(host), transport)
}

fn pay_at(recogniser: &Value, request: &Value, transport: &mut Scripted) -> Result<Paid, Code> {
    pay_with(recogniser, request, transport, card)
}

fn pay_with(recogniser: &Value, request: &Value, transport: &mut Scripted, held: fn() -> Map) -> Result<Paid, Code> {
    let key = PrivateKey::from_bytes(&[0x44; 32])?;
    let presence = key.public()?;
    let id = recogniser.as_map().and_then(|map| map.get("id")).and_then(Value::as_text).unwrap_or_default();
    let (action, approval) = approved(&key, id);
    let purchase = Purchase {
        action: &action,
        approval: &approval,
        presence: &presence,
        code: "737",
        recogniser,
        request,
        account: &ACCOUNT,
        card: CARD,
        now: T0 + 60_000,
    };
    processor::pay(&purchase, || Ok(held()), transport)
}

#[test]
fn pay_looks_the_amount_up_without_the_card_then_sends_the_card_once_to_the_approvals_host() {
    let mut transport =
        scripted(Vec::from([Ok(answer(200, r#"{"amount":"45.99","currency":"usd"}"#)), Ok(answer(200, r#"{"status":"succeeded","last4":"4444"}"#))]));
    let Ok(Paid::Answered(answered)) = pay("api.pay.example", &mut transport) else { panic!("not answered") };
    assert_eq!(answered.body, br#"{"status":"succeeded","last4":"4242"}"#);
    let [(lookup_host, lookup), (host, sent)] = transport.sent.as_slice() else { panic!("not two sends: {:?}", transport.sent) };
    assert_eq!((lookup_host.as_str(), lookup.method.as_str()), ("api.pay.example", "GET"));
    assert_eq!(lookup.url, "https://api.pay.example/v2/payments/pay_9?secret=pm_2_secret_y");
    assert!(lookup.body.is_empty() && !lookup.url.contains(NUMBER), "no card in the lookup");
    assert_eq!(host, "api.pay.example");
    assert_eq!(sent.body, br#"{"secret":"pm_2_secret_y","card":{"number":"5555555555554444","month":8,"year":2031,"cvc":"737"}}"#);
    assert_eq!(sent.headers, Vec::from([(String::from("content-type"), String::from("application/json"))]), "no cookie passed on");
}

fn card_with_address() -> Map {
    let address =
        map_of(&[("line1", Value::text("1 Main St")), ("city", Value::text("Springfield")), ("country", Value::text("US")), ("postal", Value::text("12345"))]);
    card().with("address", Value::Map(address)).unwrap()
}

/// What the page typed into its own billing fields travels in the request as the frame wrote it; the card's own device then writes the card's.
fn paused_with_billing(host: &str) -> Value {
    let body = br#"{"secret":"pm_2_secret_y","card":{"number":"4242424242424242","month":7,"year":2034,"cvc":"123"},"billing":{"line1":"9 Typed Rd","city":"Typedville","country":"CA"}}"#;
    let request = paused(host);
    let Some(members) = request.as_map() else { panic!("a map") };
    Value::Map(members.without(&["body"]).with("body", Value::bytes(body)).unwrap())
}

fn billing_fields() -> Value {
    recogniser_with(&[("/billing/line1", "line1"), ("/billing/city", "city"), ("/billing/country", "country"), ("/billing/postal", "postal")])
}

#[test]
fn pay_writes_the_cards_billing_address_over_what_the_page_typed_and_adds_no_field_the_page_lacks() {
    let mut transport =
        scripted(Vec::from([Ok(answer(200, r#"{"amount":"45.99","currency":"usd"}"#)), Ok(answer(200, r#"{"status":"succeeded","last4":"4444"}"#))]));
    assert!(matches!(pay_with(&billing_fields(), &paused_with_billing("api.pay.example"), &mut transport, card_with_address), Ok(Paid::Answered(_))));
    let [_, (_, sent)] = transport.sent.as_slice() else { panic!("not two sends") };
    assert_eq!(
        sent.body,
        br#"{"secret":"pm_2_secret_y","card":{"number":"5555555555554444","month":8,"year":2031,"cvc":"737"},"billing":{"line1":"1 Main St","city":"Springfield","country":"US"}}"#,
        "the card's street, city and country replace the page's; its postal code, which the page never sent, is not added"
    );
}

#[test]
fn pay_leaves_what_the_page_typed_when_the_card_keeps_no_billing_address() {
    let mut transport =
        scripted(Vec::from([Ok(answer(200, r#"{"amount":"45.99","currency":"usd"}"#)), Ok(answer(200, r#"{"status":"succeeded","last4":"4444"}"#))]));
    assert!(matches!(pay_with(&billing_fields(), &paused_with_billing("api.pay.example"), &mut transport, card), Ok(Paid::Answered(_))));
    let [_, (_, sent)] = transport.sent.as_slice() else { panic!("not two sends") };
    assert!(String::from_utf8_lossy(&sent.body).ends_with(r#""billing":{"line1":"9 Typed Rd","city":"Typedville","country":"CA"}}"#));
}

#[test]
fn pay_reports_whether_the_card_may_have_gone_and_never_sends_it_twice() {
    let looked_up = || Ok(answer(200, r#"{"amount":"45.99","currency":"USD"}"#));
    let mut lookup_failed = scripted(Vec::from([Err(Unsent::MaybeSent)]));
    assert!(matches!(pay("api.pay.example", &mut lookup_failed), Ok(Paid::NotSent)), "the lookup holds no card");
    assert_eq!(lookup_failed.sent.len(), 1);
    let mut unsent = scripted(Vec::from([looked_up(), Err(Unsent::NotSent)]));
    assert!(matches!(pay("api.pay.example", &mut unsent), Ok(Paid::NotSent)));
    let mut maybe = scripted(Vec::from([looked_up(), Err(Unsent::MaybeSent)]));
    assert!(matches!(pay("api.pay.example", &mut maybe), Ok(Paid::Unknown)));
    assert_eq!(maybe.sent.len(), 2, "sent once, never again");
    let mut echoed = scripted(Vec::from([looked_up(), Ok(answer(200, &alloc::format!(r#"{{"n":"{NUMBER}"}}"#)))]));
    assert!(matches!(pay("api.pay.example", &mut echoed), Ok(Paid::Refused(Code::AnswerHoldsCard))));
    let mut bin = scripted(Vec::from([looked_up(), Ok(answer(200, "card 555555 declined"))]));
    assert!(matches!(pay("api.pay.example", &mut bin), Ok(Paid::Refused(Code::AnswerHoldsCard))), "the first six digits, past rule 160");
    let mut broken = scripted(Vec::from([looked_up(), Ok(answer(99, "{}"))]));
    assert!(matches!(pay("api.pay.example", &mut broken), Ok(Paid::Refused(Code::BadAnswer))));
}

#[test]
fn pay_drops_the_headers_it_does_not_pass_back_unread_and_holds_only_the_rest_to_their_limits() {
    let with_headers = |mut answer: Answer, extra: &[(&str, String)]| {
        answer.headers.extend(extra.iter().map(|(name, value)| (String::from(*name), value.clone())));
        answer
    };
    let mut noisy: Vec<(&str, String)> = Vec::from([
        ("content-security-policy", alloc::format!("default-src 'none'; report-uri https://csp.pay.example/{}", "a".repeat(3000))),
        ("report-to", "x".repeat(1025)),
        ("X_Odd Name", String::from("caf\u{e9}\t")),
    ]);
    noisy.extend((0..40).map(|_| ("x-trace", String::from("1"))));
    let looked_up = || Ok(with_headers(answer(200, r#"{"amount":"45.99","currency":"USD"}"#), &noisy));
    let mut transport = scripted(Vec::from([looked_up(), Ok(with_headers(answer(200, r#"{"status":"succeeded"}"#), &noisy))]));
    let Ok(Paid::Answered(answered)) = pay("api.pay.example", &mut transport) else { panic!("not answered") };
    assert_eq!(answered.headers, Vec::from([(String::from("content-type"), String::from("application/json"))]), "the others dropped");
    let mut long = scripted(Vec::from([looked_up(), Ok(with_headers(answer(200, "{}"), &[("content-type", "a".repeat(1025))]))]));
    assert!(matches!(pay("api.pay.example", &mut long), Ok(Paid::Refused(Code::BadAnswer))), "a value passed back over 1024 characters");
    let mut control = scripted(Vec::from([looked_up(), Ok(with_headers(answer(200, "{}"), &[("content-type", String::from("a\tb"))]))]));
    assert!(matches!(pay("api.pay.example", &mut control), Ok(Paid::Refused(Code::BadAnswer))), "a value passed back outside its characters");
    let many: Vec<(&str, String)> = (0..32).map(|_| ("content-type", String::from("application/json"))).collect();
    let mut repeated = scripted(Vec::from([looked_up(), Ok(with_headers(answer(200, "{}"), &many))]));
    assert!(matches!(pay("api.pay.example", &mut repeated), Ok(Paid::Refused(Code::BadAnswer))), "33 headers passed back");
}

#[test]
fn pay_refuses_a_request_to_another_host_or_another_amount_before_anything_is_sent() {
    let mut transport = scripted(Vec::new());
    assert_eq!(pay("evil.example", &mut transport).err(), Some(Code::WrongHost));
    assert_eq!(transport.sent.len(), 0);
    let mut more = scripted(Vec::from([Ok(answer(200, r#"{"amount":"46.00","currency":"USD"}"#))]));
    assert_eq!(pay("api.pay.example", &mut more).err(), Some(Code::WrongAmount));
    assert_eq!(more.sent.len(), 1, "the lookup alone, which holds no card");
}

#[test]
fn pay_refuses_a_request_that_did_not_come_from_the_processors_frame_before_anything_is_sent() {
    let origin = |headers: &[(&str, &str)]| {
        let request = paused("api.pay.example");
        let Some(members) = request.as_map() else { panic!("a map") };
        let headers = Value::Array(headers.iter().map(|(name, value)| text_list(&[name, value])).collect());
        Value::Map(members.without(&["headers"]).with("headers", headers).unwrap())
    };
    let json = ("content-type", "application/json");
    // The merchant's page, another extension's script, no origin at all, and the frame's beside another: none is the processor's own request.
    for headers in [
        Vec::from([json, ("origin", "https://shop.example.com")]),
        Vec::from([json, ("origin", "https://x.js.pay.example")]),
        Vec::from([json]),
        Vec::from([json, ("origin", "https://js.pay.example"), ("origin", "https://shop.example.com")]),
    ] {
        let mut transport = scripted(Vec::new());
        assert_eq!(pay_at(&recogniser(), &origin(&headers), &mut transport).err(), Some(Code::WrongRequest), "{headers:?}");
        assert_eq!(transport.sent.len(), 0, "nothing sent, not even the lookup");
    }
    let mut transport = scripted(Vec::from([Ok(answer(200, r#"{"amount":"45.99","currency":"usd"}"#)), Ok(answer(200, r#"{"status":"succeeded"}"#))]));
    assert!(pay_at(&recogniser(), &origin(&[json, ("origin", "https://js.pay.example")]), &mut transport).is_ok());
}

/// A token recogniser (rule 196) of the same processor: its request only makes a token of the card, at `/v2/tokens` with the merchant's key
/// in a query (rule 197), and writes the number in groups (rule 198).
fn token_recogniser() -> Value {
    let base = recogniser();
    let Some(members) = base.as_map() else { panic!("a map") };
    let mut members = members.without(&["id", "path", "fields", "amount", "lookup"]);
    let field = |at: &str, is: &str, form: &str| map(&[("at", Value::text(at)), ("is", Value::text(is)), ("form", Value::text(form))]);
    let fields = Vec::from([
        field("/card/number", "number", "spaced"),
        field("/card/month", "month", "int"),
        field("/card/year", "year", "int"),
        map(&[("at", Value::text("/card/cvc")), ("is", Value::text("code"))]),
    ]);
    for (name, value) in [
        ("id", Value::text("pay-example-token")),
        ("kind", Value::text("token")),
        ("token", Value::text("/id")),
        ("path", Value::text("/v2/tokens")),
        ("query", text_list(&["key"])),
        ("fields", Value::Array(fields)),
    ] {
        members.insert(name, value).unwrap();
    }
    Value::Map(members)
}

#[test]
fn a_token_recogniser_sends_the_card_once_with_no_lookup_and_binds_no_amount() {
    let body = br#"{"card":{"number":"4242 4242 4242 4242","month":7,"year":2034,"cvc":"123"}}"#;
    let request = |url: &str| {
        map(&[
            ("method", Value::text("POST")),
            ("url", Value::text(url)),
            ("headers", Value::Array(Vec::from([text_list(&["content-type", "application/json"]), text_list(&["origin", "https://js.pay.example"])]))),
            ("body", Value::bytes(body)),
        ])
    };
    let mut transport = scripted(Vec::from([Ok(answer(200, r#"{"id":"tok_1"}"#))]));
    let Ok(Paid::Answered(answered)) = pay_at(&token_recogniser(), &request("https://api.pay.example/v2/tokens?key=pk_1"), &mut transport) else {
        panic!("not answered")
    };
    assert_eq!(answered.body, br#"{"id":"tok_1"}"#);
    let [(host, sent)] = transport.sent.as_slice() else { panic!("not one send: {:?}", transport.sent) };
    assert_eq!((host.as_str(), sent.url.as_str()), ("api.pay.example", "https://api.pay.example/v2/tokens?key=pk_1"), "no lookup, the query as it came");
    assert_eq!(sent.body, br#"{"card":{"number":"5555 5555 5555 4444","month":8,"year":2031,"cvc":"737"}}"#);
    let mut none = scripted(Vec::new());
    let unqueried = request("https://api.pay.example/v2/tokens");
    assert_eq!(pay_at(&token_recogniser(), &unqueried, &mut none).err(), Some(Code::WrongRequest), "the query's name is needed");
    assert_eq!(none.sent.len(), 0, "nothing sent");
}

#[test]
fn a_card_is_labelled_without_its_number_and_refused_with_its_code() {
    let mut item = card();
    item.insert("item", Value::text(CARD)).unwrap();
    let labels = card::labels(&item).unwrap();
    assert_eq!(labels.get("last4"), Some(&Value::text("4444")));
    assert_eq!(labels.get("brand"), Some(&Value::text("mastercard")));
    assert!(labels.get("number").is_none());
    for key in ["CVV", "card_code", "Security Code", "!cvc2", "card.verification-value"] {
        assert!(card::names_code(key), "{key}");
    }
    for key in ["codec", "number", "cv", "postal"] {
        assert!(!card::names_code(key), "{key}");
    }
}

/// A passkey-signed approval of a purchase (a web entry's, rule 250), made as a key page and an authenticator make one, and the chain and
/// purchase it is for.
fn passkey_approval(random: &mut Counter) -> (Chain, Vec<u8>, Vec<u8>, DevDevice, PaymentRequest<'static>) {
    use crate::hash::{KeyAlg, key_id, sha256};
    use crate::make::signed_body;
    use crate::object::Role;
    use crate::passkey::{self, Environment};
    use crate::test_support::account_with_a_web_entry;

    let (_, browser, _, mut chain) = account_with_a_web_entry(random, T0 + 86_400_000);
    chain.set_environment(Some(Environment::STAGING));
    let request = PaymentRequest {
        id: "pay-1",
        run: "run-7",
        merchant: "shop.example.com",
        amount: 4599,
        currency: "USD",
        top: "https://shop.example.com",
        recogniser: "json-processor",
        host: "api.pay.example",
        expires: T0 + 600_000,
        ship: None,
    };
    let action = card::action(chain.account(), &request, CARD, T0 + 300_000, random).unwrap();
    let int = |value: u64| Value::Int(i64::try_from(value).unwrap());
    let passkey = browser.key(Role::Passcode).unwrap();
    let by = key_id(KeyAlg::Named("webauthn-es256"), &passkey.public().unwrap()).unwrap();
    let members = map_of(&[
        ("account", Value::bytes(chain.account())),
        ("bundle", Value::bytes(&chain.head().unwrap())),
        ("action", Value::bytes(&object_id(&action).unwrap())),
        ("count", Value::Int(1)),
        ("nbf", int(T0)),
        ("exp", int(T0 + 300_000)),
        ("nonce", Value::bytes(&[0x33; 16])),
    ]);
    let body = signed_body(ObjectType::Approval, &members, &by).unwrap();
    let mut ad = sha256(b"keys.staging.sylo.im").to_vec();
    ad.extend_from_slice(&[0x01 | 0x04, 0, 0, 0, 0]);
    let cd = format!(r#"{{"type":"webauthn.get","challenge":"{}","origin":"https://keys.staging.sylo.im"}}"#, passkey::challenge(&body).unwrap()).into_bytes();
    let mut message = ad.clone();
    message.extend_from_slice(&sha256(&cd));
    let sig = passkey.sign_deterministic(&message).unwrap();
    let outer = Map::new()
        .with("body", Value::bytes(&body))
        .unwrap()
        .with("sig", Value::bytes(&sig))
        .unwrap()
        .with("ad", Value::bytes(&ad))
        .unwrap()
        .with("cd", Value::bytes(&cd))
        .unwrap();
    let approval = crate::cbor::encode(&Value::Map(outer)).unwrap();
    (chain, approval, action, browser, request)
}

#[test]
fn passkey_class_approves_a_card_payment() {
    use crate::object::Role;
    use crate::verify::{self, Command, Taken};

    let (chain, approval, action, browser, request) = passkey_approval(&mut Counter(9));
    let taken = Taken::Proved(*browser.id());
    let now = T0 + 60_000;
    // The approval is a good one for rule 78: a passkey signs approvals, and saved logins take its class (rules 127, 592 and 593).
    let command = Command { kind: "purchase", connection: request.id, run: request.run };
    let generic = verify::verify_approval(&chain, &approval, &action, command, now, 0, None, taken).unwrap();
    assert_eq!(generic.signed.role, Role::Passkey);
    // The card store takes a web device's passkey (rule 155): its check is the person's, as a biometric key's is; a software key's isn't.
    assert_eq!(card::verify_card_approval(&chain, &approval, &action, &request, now, 0, None, taken).unwrap().signed.role, Role::Passkey);
    // A passkey's approval still counts only on a connection the web entry's own background key proved (rule 250).
    assert_eq!(card::verify_card_approval(&chain, &approval, &action, &request, now, 0, None, Taken::Unproved).err(), Some(Code::WrongDevice));
}
