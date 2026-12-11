//! The request a device sends with a card, and the answer it hands back (crypto objects spec, rules 157 to 161 and 196 to 198). The browser
//! box holds back the processor's payment request, which holds the public test card where the card goes; the device's core checks it against
//! the approval and the recogniser, puts the real card and the code the person typed in their place, sends it to the recogniser's host
//! itself, and hands back only the processor's answer with the card's traces replaced. The card and the code are in the clear only inside
//! [`pay`].

use alloc::string::String;
use alloc::vec::Vec;

use zeroize::Zeroize;

use crate::card::{self, Approved};
use crate::cbor::{MAX_INT, Map, Value};
use crate::error::{Code, Result};
use crate::form;
use crate::json::{self, Json};
use crate::recogniser::{self, Body, Card, Part, Recogniser};

/// The most a request's or an answer's body may hold (rules 158 and 159).
pub const BODY_LIMIT: usize = 32_768;
/// The most headers a request may carry, or an answer may pass back, and the longest a value of one may be.
const MAX_HEADERS: usize = 32;
const MAX_VALUE: usize = 1024;

/// A request over HTTPS: the paused request the box holds, the lookup a device sends, or the request it builds with the card. It may hold a
/// card, so it is wiped when dropped, and never printed.
#[derive(Clone, PartialEq, Eq)]
pub struct Request {
    /// The method: 1 to 16 letters from `A` to `Z`.
    pub method: String,
    /// The URL, `https://`, the host and the path.
    pub url: String,
    /// The headers, in order.
    pub headers: Vec<(String, String)>,
    /// The body.
    pub body: Vec<u8>,
}

/// A processor's answer: its status, its headers and its body. It may echo the card, so it is wiped when dropped, and never printed.
#[derive(Clone, PartialEq, Eq)]
pub struct Answer {
    /// The status, 100 to 599.
    pub status: i64,
    /// The headers, in order.
    pub headers: Vec<(String, String)>,
    /// The body.
    pub body: Vec<u8>,
}

impl Drop for Request {
    fn drop(&mut self) {
        self.url.zeroize();
        self.headers.zeroize();
        self.body.zeroize();
    }
}

impl Drop for Answer {
    fn drop(&mut self) {
        self.headers.zeroize();
        self.body.zeroize();
    }
}

impl core::fmt::Debug for Request {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.debug_struct("Request").field("headers", &self.headers.len()).field("body", &self.body.len()).finish_non_exhaustive()
    }
}

impl core::fmt::Debug for Answer {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.debug_struct("Answer").field("status", &self.status).field("headers", &self.headers.len()).field("body", &self.body.len()).finish()
    }
}

/// A header's value as a request or an answer the core reads holds one: 0 to 1024 characters from U+0020 to U+007E.
fn is_header_value(value: &str) -> bool {
    value.len() <= MAX_VALUE && value.bytes().all(|byte| (b' '..=b'~').contains(&byte))
}

/// `headers` as a request's map holds them: 0 to 32 arrays of a header name and a value.
fn headers_of(value: Option<&Value>) -> Option<Vec<(String, String)>> {
    let items = value?.as_array().filter(|items| items.len() <= MAX_HEADERS)?;
    items
        .iter()
        .map(|item| match item.as_array() {
            Some([Value::Text(name), Value::Text(value)]) if recogniser::is_header_name(name) && is_header_value(value) => Some((name.clone(), value.clone())),
            _ => None,
        })
        .collect()
}

/// `headers` as an answer's map holds them: arrays of two texts, a name and a value, as many as came. Only the ones passed back are held to
/// a request's limits (rule 160), so a processor's long or numerous other headers never refuse an answer to a card that went.
fn answer_headers_of(value: Option<&Value>) -> Option<Vec<(String, String)>> {
    value?
        .as_array()?
        .iter()
        .map(|item| match item.as_array() {
            Some([Value::Text(name), Value::Text(value)]) => Some((name.clone(), value.clone())),
            _ => None,
        })
        .collect()
}

impl Request {
    /// A request's map (rule 158's step 8): exactly `method`, `url` (1 to 2048 code points), `headers` and `body` (at most 32768 bytes).
    pub fn of(value: &Value) -> Option<Self> {
        let map = value.as_map().filter(|map| map.len() == 4)?;
        let method = map.get("method")?.as_text().filter(|method| (1..=16).contains(&method.len()) && method.bytes().all(|byte| byte.is_ascii_uppercase()))?;
        let url = map.get("url")?.as_text().filter(|url| (1..=2048).contains(&url.chars().count()))?;
        let body = map.get("body")?.as_bytes().filter(|body| body.len() <= BODY_LIMIT)?;
        Some(Self { method: String::from(method), url: String::from(url), headers: headers_of(map.get("headers"))?, body: body.to_vec() })
    }

    /// The request as a map, as the vectors and the bindings write one.
    ///
    /// # Errors
    /// [`Code::Internal`] only on a builder bug.
    pub fn to_value(&self) -> Result<Value> {
        let headers = self.headers.iter().map(|(name, value)| Value::Array(Vec::from([Value::text(name), Value::text(value)]))).collect();
        let mut map = Map::new().with("method", Value::text(&self.method))?.with("url", Value::text(&self.url))?;
        map.insert("headers", Value::Array(headers))?;
        map.insert("body", Value::bytes(&self.body))?;
        Ok(Value::Map(map))
    }
}

impl Answer {
    /// An answer's map (rules 159 and 160): exactly `status` (100 to 599), `headers` (arrays of a name and a value) and `body` (at most 32768
    /// bytes).
    pub fn of(value: &Value) -> Option<Self> {
        let map = value.as_map().filter(|map| map.len() == 3)?;
        let status = map.get("status")?.as_int().filter(|status| (100..=599).contains(status))?;
        let body = map.get("body")?.as_bytes().filter(|body| body.len() <= BODY_LIMIT)?;
        Some(Self { status, headers: answer_headers_of(map.get("headers"))?, body: body.to_vec() })
    }

    /// The answer as a map.
    ///
    /// # Errors
    /// [`Code::Internal`] only on a builder bug.
    pub fn to_value(&self) -> Result<Value> {
        let headers = self.headers.iter().map(|(name, value)| Value::Array(Vec::from([Value::text(name), Value::text(value)]))).collect();
        let mut map = Map::new().with("status", Value::Int(self.status))?;
        map.insert("headers", Value::Array(headers))?;
        map.insert("body", Value::bytes(&self.body))?;
        Ok(Value::Map(map))
    }
}

/// A request's body as read: a form body's pairs, or a JSON body's one object.
enum Read {
    Form(Vec<form::Pair>),
    Json(Json),
}

/// A paused request checked against its recogniser (rule 158's steps 8 and 9): what each `*` of its path matched, and its body read.
struct Checked {
    stars: Vec<String>,
    body: Read,
}

/// The value a path names in a body, if it names exactly one; for a form body, how many pairs have that name otherwise.
fn value_at(body: &Read, raw: &[u8], at: &str) -> core::result::Result<Json, usize> {
    match body {
        Read::Form(pairs) => {
            let mut found = pairs.iter().filter(|pair| pair.name == at);
            match (found.next(), found.next()) {
                (Some(pair), None) => Ok(Json::Text(form::text(raw.get(pair.value.clone()).unwrap_or_default()))),
                (None, _) => Err(0),
                (Some(_), Some(_)) => Err(2),
            }
        }
        Read::Json(document) => json::get(document, at).cloned().ok_or(0),
    }
}

/// Rule 158's steps 8 and 9, and the lookup's (rule 159), for a request to `host`: its map and address, then its method, path and body, the
/// test card where the card goes and nothing it must not hold.
fn check_request(recogniser: &Recogniser, host: &str, request: &Value) -> Result<(Request, Checked)> {
    let request = Request::of(request).ok_or(Code::WrongHost)?;
    let prefix = alloc::format!("https://{host}");
    let address = request.url.strip_prefix(&prefix).filter(|path| path.starts_with('/')).ok_or(Code::WrongHost)?;
    if request.method != recogniser.method || address.contains('#') {
        return Err(Code::WrongRequest);
    }
    let (path, query) = address.split_once('?').map_or((address, None), |(path, query)| (path, Some(query)));
    if !query_fits(recogniser, query) {
        return Err(Code::WrongRequest);
    }
    let have: Vec<&str> = path.get(1..).unwrap_or_default().split('/').collect();
    let matches = have.len() == recogniser.path.len()
        && recogniser.path.iter().zip(&have).all(|(want, have)| want == have || (want == "*" && recogniser::is_star_match(have)));
    if !matches {
        return Err(Code::WrongRequest);
    }
    // The request must come from one of the processor's own frames: exactly one `origin` header, which is one of the recogniser's `frames`.
    let mut origins = request.headers.iter().filter(|(name, _)| name == "origin");
    let (first, second) = (origins.next(), origins.next());
    if second.is_some() || !first.is_some_and(|(_, origin)| recogniser.frames.contains(origin)) {
        return Err(Code::WrongRequest);
    }
    let stars = recogniser.path.iter().zip(&have).filter(|(want, _)| *want == "*").map(|(_, have)| String::from(*have)).collect();
    let body = match recogniser.body {
        Body::Form => Read::Form(form::pairs(&request.body)),
        Body::Json => match json::read(&request.body) {
            Some(document @ Json::Object(_)) => Read::Json(document),
            _ => return Err(Code::WrongRequest),
        },
    };
    let test = recogniser.test_card();
    for field in recogniser.fields.iter().filter(|field| field.is.is_checked()) {
        let held = value_at(&body, &request.body, &field.at).ok();
        if is_spaced_field(field) {
            let fits = held.as_ref().and_then(Json::as_text).is_some_and(|text| is_spaced(text) && text.replace(' ', "") == test.number);
            if !fits {
                return Err(Code::WrongRequest);
            }
            continue;
        }
        let want = test.part(field.is, field.form.as_deref()).ok_or(Code::Internal)?;
        if held != Some(want) {
            return Err(Code::WrongRequest);
        }
    }
    if recogniser.absent.iter().any(|at| value_at(&body, &request.body, at) != Err(0)) {
        return Err(Code::WrongRequest);
    }
    Ok((request, Checked { stars, body }))
}

/// Whether a request's query fits its recogniser (rule 197): none for one without `query`; else exactly one pair of each name, in any order,
/// each with a value of 1 to 1024 characters, and no other pair. The values are the page's, and checked no further.
fn query_fits(recogniser: &Recogniser, query: Option<&str>) -> bool {
    if recogniser.query.is_empty() {
        return query.is_none();
    }
    let raw = query.unwrap_or_default().as_bytes();
    let pairs = form::pairs(raw);
    let valued = pairs.iter().all(|pair| (1..=1024).contains(&form::text(raw.get(pair.value.clone()).unwrap_or_default()).chars().count()));
    let mut names: Vec<&str> = pairs.iter().map(|pair| pair.name.as_str()).collect();
    let mut wanted: Vec<&str> = recogniser.query.iter().map(String::as_str).collect();
    names.sort_unstable();
    wanted.sort_unstable();
    valued && names == wanted
}

/// A number field of the form `spaced` (rule 198).
fn is_spaced_field(field: &recogniser::Field) -> bool {
    field.is == Part::Number && field.form.as_deref() == Some("spaced")
}

/// ASCII digits and single spaces, neither first nor last (rule 198).
fn is_spaced(text: &str) -> bool {
    !text.is_empty() && text.split(' ').all(|group| !group.is_empty() && group.bytes().all(|byte| byte.is_ascii_digit()))
}

/// A card's number in groups of four digits from the left, the last holding the rest, joined by one space (rule 198).
fn grouped(number: &str) -> String {
    let mut out = String::with_capacity(number.len().saturating_mul(2));
    for (index, digit) in number.chars().enumerate() {
        if index > 0 && index.is_multiple_of(4) {
            out.push(' ');
        }
        out.push(digit);
    }
    out
}

/// The request's amount and currency (rule 159): from its body, or from the lookup's answer, in the recogniser's form.
fn amount(rule: &recogniser::Amount, request: &Request, checked: &Checked, looked_up: Option<&Value>) -> Result<(i64, String)> {
    let (amount, currency) = if rule.from_lookup {
        let answer = looked_up.and_then(Answer::of).filter(|answer| answer.status == 200).ok_or(Code::WrongAmount)?;
        let document = json::read(&answer.body).filter(|document| matches!(document, Json::Object(_))).ok_or(Code::WrongAmount)?;
        (json::get(&document, &rule.at).cloned(), json::get(&document, &rule.currency_at).cloned())
    } else {
        (value_at(&checked.body, &request.body, &rule.at).ok(), value_at(&checked.body, &request.body, &rule.currency_at).ok())
    };
    let currency = currency
        .as_ref()
        .and_then(Json::as_text)
        .filter(|text| text.len() == 3 && text.bytes().all(|byte| byte.is_ascii_alphabetic()))
        .map(str::to_ascii_uppercase)
        .ok_or(Code::WrongAmount)?;
    let digits = |text: &str| !text.is_empty() && text.bytes().all(|byte| byte.is_ascii_digit());
    let minor = match (rule.decimal, amount.as_ref()) {
        (false, Some(Json::Int(int))) => Some(*int),
        (false, Some(Json::Text(text))) if digits(text) && !text.starts_with('0') => text.parse().ok(),
        (true, Some(Json::Text(text))) => text.split_once('.').and_then(|(whole, cents)| {
            let whole_ok = digits(whole) && (whole == "0" || !whole.starts_with('0'));
            let cents_ok = cents.len() == 2 && digits(cents);
            if whole_ok && cents_ok { alloc::format!("{whole}{cents}").parse::<i64>().ok() } else { None }
        }),
        _ => None,
    };
    let minor = minor.filter(|minor| rule.decimal || (1..=MAX_INT).contains(minor)).ok_or(Code::WrongAmount)?;
    Ok((minor, currency))
}

/// The lookup a device sends for a processor whose payment request names no amount (rule 159): `GET`, to the recogniser's host and its
/// lookup's path with each `{n}` the text the request's n-th `*` matched, the query from the request's body, and the headers it passes on.
fn lookup_request(recogniser: &Recogniser, request: &Request, checked: &Checked) -> Result<Request> {
    let lookup = recogniser.lookup.as_ref().ok_or(Code::InvalidObject)?;
    let mut parts = Vec::with_capacity(lookup.path.len());
    for part in &lookup.path {
        let star = part.strip_prefix('{').and_then(|rest| rest.strip_suffix('}')).and_then(|n| n.parse::<usize>().ok());
        match star {
            Some(n) => parts.push(checked.stars.get(n.checked_sub(1).ok_or(Code::Internal)?).cloned().ok_or(Code::Internal)?),
            None => parts.push(part.clone()),
        }
    }
    let mut query: Vec<u8> = Vec::new();
    for (name, at) in &lookup.query {
        let value = value_at(&checked.body, &request.body, at).ok();
        let value = value.as_ref().and_then(Json::as_text).ok_or(Code::WrongRequest)?;
        if !query.is_empty() {
            query.push(b'&');
        }
        query.extend_from_slice(&form::write(name));
        query.push(b'=');
        query.extend_from_slice(&form::write(value));
    }
    let mut url = alloc::format!("https://{}/{}", recogniser.host, parts.join("/"));
    if !query.is_empty() {
        url.push('?');
        url.push_str(core::str::from_utf8(&query).map_err(|_| Code::Internal)?);
    }
    Ok(Request { method: String::from("GET"), url, headers: kept(&request.headers, &recogniser.headers), body: Vec::new() })
}

fn kept(headers: &[(String, String)], names: &[String]) -> Vec<(String, String)> {
    headers.iter().filter(|(name, _)| names.contains(name)).cloned().collect()
}

/// The lookup a paused request needs (operation `card_lookup`, rule 159): rule 158's steps 7 to 9 with the recogniser's own id and host,
/// `invalid_object` for a recogniser that names no lookup, and `wrong_request` for a query path the body lacks.
///
/// # Errors
/// As above.
pub fn card_lookup(recogniser: &Value, request: &Value) -> Result<Request> {
    let recogniser = recogniser::check(recogniser)?;
    if recogniser.lookup.is_none() {
        return Err(Code::InvalidObject);
    }
    let (request, checked) = check_request(&recogniser, &recogniser.host, request)?;
    lookup_request(&recogniser, &request, &checked)
}

/// A card opened for one request: its number, expiry, name and address, and the code the person typed. Wiped when dropped, never printed.
struct Holding {
    card: Map,
    code: String,
}

impl Drop for Holding {
    fn drop(&mut self) {
        self.code.zeroize();
    }
}

impl Holding {
    fn number(&self) -> &str {
        self.card.get("number").and_then(Value::as_text).unwrap_or_default()
    }

    fn as_card(&self) -> Result<Card<'_>> {
        let int = |name: &str| self.card.get(name).and_then(Value::as_int).ok_or(Code::Internal);
        Ok(Card { number: self.number(), month: int("month")?, year: int("year")?, code: &self.code })
    }

    /// The card's value for a field, if it has that part: a checked part in its form, its name, or a part of its billing address.
    fn part(&self, part: Part, form: Option<&str>) -> Result<Option<Json>> {
        Ok(match part {
            Part::Name => self.card.get("name").and_then(Value::as_text).map(|name| Json::Text(String::from(name))),
            Part::Address(name) => self
                .card
                .get("address")
                .and_then(Value::as_map)
                .and_then(|address| address.get(name))
                .and_then(Value::as_text)
                .map(|text| Json::Text(String::from(text))),
            Part::Number | Part::Month | Part::Year | Part::Exp | Part::Code => self.as_card()?.part(part, form),
        })
    }
}

/// The request with the card in it (rule 158): the paused request's method and URL, the headers the recogniser passes on in their order, and
/// its body with each field set to the card's value in its form, and each name or address field the body holds to the card's where the card
/// has that part, every other byte as it was.
fn build(recogniser: &Recogniser, request: &Request, checked: &Checked, holding: &Holding) -> Result<Request> {
    let mut values: Vec<(&str, Json)> = Vec::new();
    for field in &recogniser.fields {
        if is_spaced_field(field) {
            // The checks passed, so the field holds the test number, and the card's goes in as the page wrote it: in groups, or as digits.
            let held = value_at(&checked.body, &request.body, &field.at).ok();
            let spaced = held.as_ref().and_then(Json::as_text).is_some_and(|text| text.contains(' '));
            let number = if spaced { grouped(holding.number()) } else { String::from(holding.number()) };
            values.push((&field.at, Json::Text(number)));
        } else if let Some(value) = holding.part(field.is, field.form.as_deref())? {
            values.push((&field.at, value));
        }
    }
    let body = match &checked.body {
        Read::Form(pairs) => {
            let mut out = Vec::with_capacity(request.body.len().saturating_add(64));
            let mut last = 0usize;
            for pair in pairs {
                let single = pairs.iter().filter(|each| each.name == pair.name).count() == 1;
                let Some((_, value)) = values.iter().find(|(at, _)| *at == pair.name).filter(|_| single) else {
                    continue;
                };
                out.extend_from_slice(request.body.get(last..pair.value.start).ok_or(Code::Internal)?);
                let mut written = form::write(match value {
                    Json::Text(text) => text,
                    Json::Null | Json::Bool(_) | Json::Int(_) | Json::Array(_) | Json::Object(_) => return Err(Code::Internal),
                });
                out.extend_from_slice(&written);
                written.zeroize();
                last = pair.value.end;
            }
            out.extend_from_slice(request.body.get(last..).ok_or(Code::Internal)?);
            out
        }
        Read::Json(document) => {
            let mut document = document.clone();
            for (at, value) in &values {
                if let Some(place) = json::get_mut(&mut document, at) {
                    *place = value.clone();
                }
            }
            json::write(&document)
        }
    };
    Ok(Request { method: request.method.clone(), url: request.url.clone(), headers: kept(&request.headers, &recogniser.headers), body })
}

/// The processor's answer as it leaves the core (rule 160): only the headers the recogniser passes back, in their order, each within a
/// request's limits, and the rest dropped unread; a JSON body's every value at each rewrite path set to its `to`, written again; and refused
/// when, rewritten, it still holds the card's number.
fn rewrite(recogniser: &Recogniser, answer: &Value, number: &str) -> Result<Answer> {
    let answer = Answer::of(answer).ok_or(Code::BadAnswer)?;
    let headers = kept(&answer.headers, &recogniser.answer_headers);
    if headers.len() > MAX_HEADERS || !headers.iter().all(|(_, value)| is_header_value(value)) {
        return Err(Code::BadAnswer);
    }
    let mut body = answer.body.clone();
    if let Some(mut document) = json::read(&answer.body).filter(|document| matches!(document, Json::Object(_) | Json::Array(_))) {
        for (at, to) in &recogniser.rewrite {
            if let Some(tokens) = json::pointer(at).filter(|tokens| !tokens.is_empty()) {
                json::set_all(&mut document, &tokens, to);
            }
        }
        body.zeroize();
        body = json::write(&document);
    }
    if !number.is_empty() && body.windows(number.len()).any(|window| window == number.as_bytes()) {
        body.zeroize();
        return Err(Code::AnswerHoldsCard);
    }
    Ok(Answer { status: answer.status, headers, body })
}

/// What a device holds to send a card for one approved purchase (rule 158): the action object and the approval it signed, the public half
/// of the presence key it signed with, the code the person typed, the recogniser its build has, the paused request, the account and the card
/// record's id, and its clock.
#[derive(Clone, Copy)]
pub struct Purchase<'a> {
    /// The action object.
    pub action: &'a [u8],
    /// The approval of it.
    pub approval: &'a [u8],
    /// The `biometric` presence key's public half (65 bytes).
    pub presence: &'a [u8],
    /// The code the person typed.
    pub code: &'a str,
    /// The recogniser the device's build has for the approval's.
    pub recogniser: &'a Value,
    /// The paused request the box holds, as a request's map.
    pub request: &'a Value,
    /// The account.
    pub account: &'a [u8],
    /// The card record's id.
    pub card: &'a str,
    /// The device's clock.
    pub now: u64,
}

impl core::fmt::Debug for Purchase<'_> {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.write_str("Purchase(..)")
    }
}

/// Rule 158's steps 1 to 9: what the request needs checked before any amount is read.
fn checked(purchase: &Purchase<'_>) -> Result<(Approved, Recogniser, Request, Checked)> {
    let approved = card::approved(purchase.action, purchase.approval, purchase.presence, purchase.account, purchase.now)?;
    if !card::is_code(purchase.code) {
        return Err(Code::InvalidObject);
    }
    let recogniser = recogniser::check(purchase.recogniser)?;
    if recogniser.id != approved.recogniser || recogniser.host != approved.host {
        return Err(Code::WrongRecogniser);
    }
    let (request, checked) = check_request(&recogniser, &approved.host, purchase.request)?;
    Ok((approved, recogniser, request, checked))
}

/// Rule 158's steps 10 to 12, once the amount's source is in hand: the amount, the card opened by `open`, and its reference. A token
/// recogniser's request names no amount (`None`): rule 196 leaves step 10 out, and the approval's amount is bound to nothing sent.
fn holding(purchase: &Purchase<'_>, approved: &Approved, amount: Option<&(i64, String)>, open: impl FnOnce() -> Result<Map>) -> Result<Holding> {
    if amount.is_some_and(|amount| amount.0 != approved.amount || amount.1 != approved.currency) {
        return Err(Code::WrongAmount);
    }
    let card = open()?;
    if card::card_ref(purchase.account, purchase.card, &approved.idem)? != approved.card_ref {
        return Err(Code::WrongCard);
    }
    Ok(Holding { card, code: String::from(purchase.code) })
}

/// The request a device would send (operation `card_request`, rule 158), for the vectors and tests only: it gives the card back, so no
/// release build has it (rule 161). `looked_up` is the lookup's answer when the recogniser names one; `open` opens the card's record as rule
/// 123 says, as one of the kind `card`.
///
/// # Errors
/// Rule 158's codes, in its order.
#[cfg(any(test, feature = "test-inputs"))]
pub fn card_request(purchase: &Purchase<'_>, looked_up: Option<&Value>, open: impl FnOnce() -> Result<Map>) -> Result<Request> {
    let (approved, recogniser, request, checked) = checked(purchase)?;
    let amount = recogniser.amount.as_ref().map(|rule| amount(rule, &request, &checked, looked_up)).transpose()?;
    let holding = holding(purchase, &approved, amount.as_ref(), open)?;
    build(&recogniser, &request, &checked, &holding)
}

/// The answer a device hands back (operation `card_answer`, rule 160), for the vectors and tests only: it takes the card's number, so no
/// release build has it (rule 161).
///
/// # Errors
/// The recogniser's codes (rule 156), then rule 160's.
#[cfg(any(test, feature = "test-inputs"))]
pub fn card_answer(recogniser: &Value, answer: &Value, number: &str) -> Result<Answer> {
    rewrite(&recogniser::check(recogniser)?, answer, number)
}

/// Why sending failed: before any of the request was written, or once it may have reached the host.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Unsent {
    /// Nothing of the request left the device.
    NotSent,
    /// The request may have reached the host, and may have been acted on.
    MaybeSent,
}

/// The device's HTTPS client (rule 161): TLS 1.3 to `host` alone, no proxy, no redirect followed, no retry. The core has none of its
/// own: the binding that sends cards brings it.
pub trait Transport {
    /// Sends `request`, whose URL is `https://`, exactly `host` and a path, once, and reads the answer.
    ///
    /// # Errors
    /// [`Unsent`] when no answer came, saying whether the request may have gone.
    fn send(&mut self, host: &str, request: Request) -> core::result::Result<Answer, Unsent>;
}

/// How [`pay`] ended, once the checks before the card passed.
#[derive(Debug)]
pub enum Paid {
    /// The processor answered, and the answer as it leaves the core: the card's traces replaced.
    Answered(Answer),
    /// The card went and an answer came, but not one to hand back: `bad_answer`, or `answer_holds_card`.
    Refused(Code),
    /// Sending failed before the card left: nothing reached the processor.
    NotSent,
    /// Sending failed once the card may have reached the processor (`outcome_unknown`): the payment may have gone through, and is never
    /// sent again.
    Unknown,
}

/// The core sends it (operation `card_pay`, rule 161): rule 158's steps 1 to 10, a lookup sent when the recogniser names one, the card opened
/// by `open` and its reference checked (steps 11 and 12), the request built and sent with `transport` to the approval's host and nowhere
/// else, once, and the answer rewritten as rule 160 says. Beyond rule 160, a JSON answer that still holds the card's last four as a text, or
/// any answer that holds its first six digits, is `answer_holds_card` too. The card, the code and the request built are wiped when it returns,
/// whatever it returns.
///
/// # Errors
/// Rule 158's and 159's codes, before anything with the card is sent; a lookup that fails to send gives [`Paid::NotSent`].
pub fn pay(purchase: &Purchase<'_>, open: impl FnOnce() -> Result<Map>, transport: &mut dyn Transport) -> Result<Paid> {
    let (approved, recogniser, request, checked) = checked(purchase)?;
    let looked_up = match &recogniser.lookup {
        None => None,
        Some(_) => match transport.send(&recogniser.host, lookup_request(&recogniser, &request, &checked)?) {
            Ok(answer) => Some(answer.to_value()?),
            Err(Unsent::NotSent | Unsent::MaybeSent) => return Ok(Paid::NotSent),
        },
    };
    let amount = recogniser.amount.as_ref().map(|rule| amount(rule, &request, &checked, looked_up.as_ref())).transpose()?;
    let holding = holding(purchase, &approved, amount.as_ref(), open)?;
    let built = build(&recogniser, &request, &checked, &holding)?;
    let answer = match transport.send(&approved.host, built) {
        Ok(answer) => answer.to_value()?,
        Err(Unsent::NotSent) => return Ok(Paid::NotSent),
        Err(Unsent::MaybeSent) => return Ok(Paid::Unknown),
    };
    match rewrite(&recogniser, &answer, holding.number()).and_then(|answer| echoes(&recogniser, &holding, answer)) {
        Ok(answer) => Ok(Paid::Answered(answer)),
        Err(code @ (Code::BadAnswer | Code::AnswerHoldsCard)) => Ok(Paid::Refused(code)),
        Err(other) => Err(other),
    }
}

/// What [`pay`] checks beyond rule 160 in an answer as rewritten: no text of a JSON body is the card's last four, and no answer holds its
/// first six digits as a run, unless the test card's are the same, which every rewrite may write.
fn echoes(recogniser: &Recogniser, holding: &Holding, answer: Answer) -> Result<Answer> {
    let (number, test) = (holding.number(), recogniser.test_card().number);
    let last4 = number.len().checked_sub(4).and_then(|start| number.get(start..)).unwrap_or_default();
    let test_last4 = test.len().checked_sub(4).and_then(|start| test.get(start..)).unwrap_or_default();
    let bin = number.get(..6).filter(|bin| test.get(..6) != Some(*bin)).unwrap_or_default();
    let holds_bin = !bin.is_empty() && answer.body.windows(bin.len()).any(|window| window == bin.as_bytes());
    let holds_last4 = last4 != test_last4 && json::read(&answer.body).is_some_and(|document| document.texts().contains(&last4));
    if holds_bin || holds_last4 { Err(Code::AnswerHoldsCard) } else { Ok(answer) }
}
