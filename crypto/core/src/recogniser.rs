//! Recognisers (crypto objects spec, rules 156, 157 and 196 to 198): the data that names one processor's payment request, which a device takes
//! only from its own build. It says where the request goes exactly, which method, path and query names it has, how its body is written, where
//! the card's parts stand in it and how each is written, where its amount is (none for a token recogniser), and what of the card its answer
//! may echo and becomes.

use alloc::string::String;
use alloc::vec::Vec;

use crate::cbor::{self, Map, Value};
use crate::check::{check_ext, invalid, is_host_text, is_int, is_name, is_text, members, origin_list};
use crate::error::{Code, Result};
use crate::json::Json;

/// The longest a recogniser may be, encoded (rule 156).
pub const LIMIT: usize = 16_384;
/// The recogniser's `type`.
const TYPE: &str = "card-recogniser";
/// Header names no recogniser passes on or back (rule 156).
const UNPASSED: [&str; 14] = [
    "cookie",
    "cookie2",
    "set-cookie",
    "set-cookie2",
    "host",
    "content-length",
    "transfer-encoding",
    "connection",
    "keep-alive",
    "upgrade",
    "te",
    "trailer",
    "proxy-authorization",
    "proxy-connection",
];

/// How a request's body is written.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Body {
    /// `application/x-www-form-urlencoded`.
    Form,
    /// One JSON object.
    Json,
}

/// A part of a card that a field names (rule 156).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Part {
    /// The number, which the test card's stands for.
    Number,
    /// The month it expires.
    Month,
    /// The year it expires.
    Year,
    /// The expiry, month and year in one.
    Exp,
    /// The code the person typed.
    Code,
    /// The name on the card.
    Name,
    /// A part of the billing address, by its member's name.
    Address(&'static str),
}

impl Part {
    fn from_name(name: &str) -> Option<Self> {
        Some(match name {
            "number" => Self::Number,
            "month" => Self::Month,
            "year" => Self::Year,
            "exp" => Self::Exp,
            "code" => Self::Code,
            "name" => Self::Name,
            "line1" => Self::Address("line1"),
            "line2" => Self::Address("line2"),
            "city" => Self::Address("city"),
            "region" => Self::Address("region"),
            "postal" => Self::Address("postal"),
            "country" => Self::Address("country"),
            _ => return None,
        })
    }

    /// The forms this part may be written in: one of these is required for a month, a year and an expiry (rule 157), and for a number one
    /// is optional, `digits` when it has none (rule 198).
    fn forms(self) -> Option<&'static [&'static str]> {
        match self {
            Self::Month => Some(&["m", "mm", "int"]),
            Self::Year => Some(&["yy", "yyyy", "int"]),
            Self::Exp => Some(&["mm/yy", "mm / yy", "mmyy", "mm/yyyy"]),
            Self::Number => Some(&["digits", "spaced"]),
            Self::Code | Self::Name | Self::Address(_) => None,
        }
    }

    /// Whether the request must hold the test card's value here (rule 157): the number, the expiry and the code.
    pub fn is_checked(self) -> bool {
        matches!(self, Self::Number | Self::Month | Self::Year | Self::Exp | Self::Code)
    }
}

/// Where a card's part goes: a path in the body, the part, and for a month, a year or an expiry its form.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Field {
    /// The path: a pair's name in a form body, a JSON Pointer in a JSON one.
    pub at: String,
    /// The part.
    pub is: Part,
    /// How it is written, for a month, a year and an expiry.
    pub form: Option<String>,
}

/// A card's number and expiry and a code, written into a request: the test card the box types, or the person's card.
#[derive(Clone, PartialEq, Eq)]
pub struct Card<'a> {
    /// The number.
    pub number: &'a str,
    /// The month and year it expires.
    pub month: i64,
    /// The year.
    pub year: i64,
    /// The code.
    pub code: &'a str,
}

impl core::fmt::Debug for Card<'_> {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.write_str("Card(..)")
    }
}

impl Card<'_> {
    /// A checked part as its form writes it (rule 157): the number and the code as their digits, text in a form body and in JSON alike; a
    /// month as `m`, `mm` or a JSON integer; a year as `yy`, `yyyy` or a JSON integer; an expiry as `mm/yy`, `mm / yy`, `mmyy` or `mm/yyyy`.
    pub fn part(&self, part: Part, form: Option<&str>) -> Option<Json> {
        let two = |value: i64| alloc::format!("{value:02}");
        let yy = self.year.checked_rem(100).map(two)?;
        let (mm, yyyy) = (two(self.month), alloc::format!("{}", self.year));
        Some(match (part, form) {
            (Part::Number, _) => Json::Text(String::from(self.number)),
            (Part::Code, _) => Json::Text(String::from(self.code)),
            (Part::Month | Part::Year, Some("int")) => Json::Int(if part == Part::Month { self.month } else { self.year }),
            (Part::Month, Some("m")) => Json::Text(alloc::format!("{}", self.month)),
            (Part::Month, _) => Json::Text(mm),
            (Part::Year, Some("yy")) => Json::Text(yy),
            (Part::Year, _) => Json::Text(yyyy),
            (Part::Exp, Some("mm/yy")) => Json::Text(alloc::format!("{mm}/{yy}")),
            (Part::Exp, Some("mm / yy")) => Json::Text(alloc::format!("{mm} / {yy}")),
            (Part::Exp, Some("mmyy")) => Json::Text(alloc::format!("{mm}{yy}")),
            (Part::Exp, _) => Json::Text(alloc::format!("{mm}/{yyyy}")),
            (Part::Name | Part::Address(_), _) => return None,
        })
    }
}

/// Where the request's amount and currency are (rule 159).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Amount {
    /// Read from the lookup's answer, not the request's body.
    pub from_lookup: bool,
    /// The amount's path.
    pub at: String,
    /// The currency's path.
    pub currency_at: String,
    /// `decimal-2` (two places after a point), not `minor` (the currency's minor units).
    pub decimal: bool,
}

/// A processor's request for what a payment is for, when its payment request names no amount (rule 159).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Lookup {
    /// The path's segments, each literal or `{n}`, the text the request's n-th `*` matched.
    pub path: Vec<String>,
    /// The query's pairs: a name and a path in the request's body.
    pub query: Vec<(String, String)>,
}

/// A recogniser that passed rule 156.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Recogniser {
    /// The answer path of the processor's token, exactly for a token recogniser, whose request names no amount (rule 196).
    pub token: Option<String>,
    /// The names the request's query holds, once each in any order, with values the core doesn't check (rule 197); none takes no query.
    pub query: Vec<String>,
    /// Its id, which approvals name.
    pub id: String,
    /// The origins of the processor's frames, which send its payment request (rule 156); a request not from one is not its own (rule 158).
    pub frames: Vec<String>,
    /// The host its payment request goes to, exactly.
    pub host: String,
    /// The request's method.
    pub method: String,
    /// The request's path, by segment: `*` matches one segment of 1 to 255 characters from `A` to `Z`, `a` to `z`, `0` to `9`, `-` and `_`.
    pub path: Vec<String>,
    /// How its body is written.
    pub body: Body,
    /// The public test card the box types.
    pub test: (String, i64, i64, String),
    /// Where the card goes.
    pub fields: Vec<Field>,
    /// Where its amount is; none for a token recogniser.
    pub amount: Option<Amount>,
    /// The lookup, exactly when the amount comes from one.
    pub lookup: Option<Lookup>,
    /// Paths the request must not hold.
    pub absent: Vec<String>,
    /// The request's headers passed on.
    pub headers: Vec<String>,
    /// The answer's headers passed back.
    pub answer_headers: Vec<String>,
    /// What each echo of the card in the answer becomes: a JSON Pointer, `*` standing for every member or item, and its new value.
    pub rewrite: Vec<(String, Json)>,
}

impl Recogniser {
    /// The test card the box types, as a card.
    pub fn test_card(&self) -> Card<'_> {
        Card { number: &self.test.0, month: self.test.1, year: self.test.2, code: &self.test.3 }
    }
}

fn text(map: &Map, name: &str) -> Result<String> {
    map.get(name).and_then(Value::as_text).map(String::from).ok_or(Code::InvalidObject)
}

/// A path in a body or an answer: text of 1 to 256 code points (rule 157).
fn is_path(value: Option<&Value>) -> bool {
    is_text(value, 1, 256)
}

fn is_literal(segment: &str) -> bool {
    (1..=255).contains(&segment.len()) && segment.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'.' | b'~' | b'-'))
}

/// Whether `segment` is one a `*` matches (rule 156).
pub fn is_star_match(segment: &str) -> bool {
    (1..=255).contains(&segment.len()) && segment.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-'))
}

/// A lookup path's `{n}`, n from 1 to 99.
fn lookup_star(segment: &str) -> Option<usize> {
    let digits = segment.strip_prefix('{')?.strip_suffix('}')?;
    let well_formed = (1..=2).contains(&digits.len()) && !digits.starts_with('0') && digits.bytes().all(|byte| byte.is_ascii_digit());
    if well_formed { digits.parse().ok() } else { None }
}

/// A path of `/` and 1 to 16 segments, at most 512 characters, each one `special` takes or a literal.
fn segments(value: Option<&Value>, special: impl Fn(&str) -> bool) -> Result<Vec<String>> {
    let path = value.and_then(Value::as_text).filter(|path| path.chars().count() <= 512).ok_or(Code::InvalidObject)?;
    let rest = path.strip_prefix('/').ok_or(Code::InvalidObject)?;
    let parts: Vec<String> = rest.split('/').map(String::from).collect();
    invalid((1..=16).contains(&parts.len()) && parts.iter().all(|part| special(part) || is_literal(part)))?;
    Ok(parts)
}

fn header_names(value: Option<&Value>) -> Result<Vec<String>> {
    let names = value.and_then(Value::as_array).filter(|names| names.len() <= 16).ok_or(Code::InvalidObject)?;
    let mut out: Vec<String> = Vec::with_capacity(names.len());
    for name in names {
        let name = name.as_text().filter(|name| is_header_name(name) && !UNPASSED.contains(name)).ok_or(Code::InvalidObject)?;
        invalid(!out.iter().any(|each| each == name))?;
        out.push(String::from(name));
    }
    Ok(out)
}

/// A header name as a request or an answer the core reads names one: 1 to 64 characters from `a` to `z`, `0` to `9` and `-` (rule 156).
pub fn is_header_name(name: &str) -> bool {
    (1..=64).contains(&name.len()) && name.bytes().all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-')
}

/// Checks a recogniser as rule 48 reads an object of the type `card-recogniser` (rule 156): over 16384 bytes encoded, `too_large`; `v`, then
/// `type`; then the members' rules, `invalid_object`; then a critical extension, `unknown_critical_extension`.
///
/// # Errors
/// As above.
pub fn check(value: &Value) -> Result<Recogniser> {
    let encoded = cbor::encode(value).map_err(|_| Code::InvalidObject)?;
    if encoded.len() > LIMIT {
        return Err(Code::TooLarge);
    }
    let map = value.as_map().ok_or(Code::InvalidObject)?;
    if !is_int(map.get("v"), 1, 1) {
        return Err(Code::UnsupportedVersion);
    }
    if map.get("type").and_then(Value::as_text) != Some(TYPE) {
        return Err(Code::WrongType);
    }
    let recogniser = rules(map)?;
    if map.get("ext").and_then(Value::as_map).is_some_and(|ext| ext.keys().any(|key| key.starts_with('!'))) {
        return Err(Code::UnknownCriticalExtension);
    }
    Ok(recogniser)
}

fn rules(map: &Map) -> Result<Recogniser> {
    let kind = map.get("kind").map(|kind| kind.as_text().filter(|kind| *kind == "token").ok_or(Code::InvalidObject)).transpose()?;
    let common = ["v", "type", "id", "frames", "host", "method", "path", "body", "test", "fields", "headers", "answer"];
    if kind.is_some() {
        members(map, &[&common[..], &["kind", "token"]].concat(), &["absent", "ext", "query"])?;
    } else {
        members(map, &[&common[..], &["amount"]].concat(), &["lookup", "absent", "ext", "query"])?;
    }
    let token = match map.get("token") {
        None => None,
        Some(value) => {
            invalid(is_path(Some(value)))?;
            let at = value.as_text().ok_or(Code::InvalidObject)?;
            invalid(at.starts_with('/') && !at.split('/').any(|segment| segment == "*"))?;
            let paid = map.get("ext").and_then(Value::as_map).is_some_and(|ext| ext.contains("paid"));
            invalid(!paid)?;
            Some(String::from(at))
        }
    };
    let query = match map.get("query") {
        None => Vec::new(),
        Some(names) => query_names(names)?,
    };
    invalid(is_name(map.get("id")))?;
    origin_list(map.get("frames"), 8)?;
    let frames: Vec<String> =
        map.get("frames").and_then(Value::as_array).map(|each| each.iter().filter_map(Value::as_text).map(String::from).collect()).unwrap_or_default();
    invalid(map.get("host").and_then(Value::as_text).is_some_and(is_host_text) && map.get("method").and_then(Value::as_text) == Some("POST"))?;
    let path = segments(map.get("path"), |part| part == "*")?;
    let stars = path.iter().filter(|part| *part == "*").count();
    let body = match map.get("body").and_then(Value::as_text) {
        Some("form") => Body::Form,
        Some("json") => Body::Json,
        _ => return Err(Code::InvalidObject),
    };
    let test = map.get("test").and_then(Value::as_map).ok_or(Code::InvalidObject)?;
    members(test, &["number", "month", "year", "code"], &[])?;
    invalid(crate::card::is_number(test.get("number")) && is_int(test.get("month"), 1, 12) && is_int(test.get("year"), 2000, 2099))?;
    let code = text(test, "code")?;
    invalid(crate::card::is_code(&code))?;
    let int = |name: &str| test.get(name).and_then(Value::as_int).ok_or(Code::InvalidObject);
    let test = (text(test, "number")?, int("month")?, int("year")?, code);
    let fields = fields(map.get("fields"), body)?;
    let amount = map.get("amount").map(amount).transpose()?;
    invalid(map.contains("lookup") == amount.as_ref().is_some_and(|amount| amount.from_lookup))?;
    let lookup = map.get("lookup").map(|lookup| self::lookup(lookup, stars)).transpose()?;
    let absent = match map.get("absent") {
        None => Vec::new(),
        Some(absent) => {
            let paths = absent.as_array().filter(|paths| (1..=16).contains(&paths.len())).ok_or(Code::InvalidObject)?;
            invalid(paths.iter().all(|at| is_path(Some(at))))?;
            paths.iter().filter_map(Value::as_text).map(String::from).collect()
        }
    };
    let headers = header_names(map.get("headers"))?;
    let answer = map.get("answer").and_then(Value::as_map).ok_or(Code::InvalidObject)?;
    members(answer, &["headers", "rewrite"], &[])?;
    let answer_headers = header_names(answer.get("headers"))?;
    let entries = answer.get("rewrite").and_then(Value::as_array).filter(|entries| entries.len() <= 64).ok_or(Code::InvalidObject)?;
    let mut rewrite = Vec::with_capacity(entries.len());
    for entry in entries {
        let entry = entry.as_map().ok_or(Code::InvalidObject)?;
        members(entry, &["at", "to"], &[])?;
        invalid(is_path(entry.get("at")))?;
        let to = match entry.get("to") {
            Some(Value::Text(written)) if written.chars().count() <= 64 => Json::Text(written.clone()),
            Some(Value::Int(int)) if (0..=9999).contains(int) => Json::Int(*int),
            _ => return Err(Code::InvalidObject),
        };
        rewrite.push((text(entry, "at")?, to));
    }
    check_ext(map)?;
    Ok(Recogniser {
        token,
        query,
        id: text(map, "id")?,
        frames,
        host: text(map, "host")?,
        method: text(map, "method")?,
        path,
        body,
        test,
        fields,
        amount,
        lookup,
        absent,
        headers,
        answer_headers,
        rewrite,
    })
}

/// `amount` (rule 156): exactly `from`, `amount`, `currency` and `form`.
fn amount(value: &Value) -> Result<Amount> {
    let amount = value.as_map().ok_or(Code::InvalidObject)?;
    members(amount, &["from", "amount", "currency", "form"], &[])?;
    let from_lookup = match amount.get("from").and_then(Value::as_text) {
        Some("request") => false,
        Some("lookup") => true,
        _ => return Err(Code::InvalidObject),
    };
    let decimal = match amount.get("form").and_then(Value::as_text) {
        Some("minor") => false,
        Some("decimal-2") => true,
        _ => return Err(Code::InvalidObject),
    };
    invalid(is_path(amount.get("amount")) && is_path(amount.get("currency")))?;
    Ok(Amount { from_lookup, at: text(amount, "amount")?, currency_at: text(amount, "currency")?, decimal })
}

/// `query` (rule 197): 1 to 8 names, none repeated, each of 1 to 64 characters from `A` to `Z`, `a` to `z`, `0` to `9`, `-`, `_`, `.` and `~`.
fn query_names(value: &Value) -> Result<Vec<String>> {
    let names = value.as_array().filter(|names| (1..=8).contains(&names.len())).ok_or(Code::InvalidObject)?;
    let mut out: Vec<String> = Vec::with_capacity(names.len());
    for name in names {
        let name = name.as_text().filter(|name| (1..=64).contains(&name.len())).ok_or(Code::InvalidObject)?;
        invalid(name.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~')))?;
        invalid(!out.iter().any(|each| each == name))?;
        out.push(String::from(name));
    }
    Ok(out)
}

/// `fields` (rule 156): 1 to 16 maps of `at`, `is` and, exactly for a month, a year and an expiry, `form`, which a number may have too (rule
/// 198); exactly one number, at most one code, one expiry or one month and one year, at most one of each other part, no `at` twice, and an
/// integer form only in a JSON body.
fn fields(value: Option<&Value>, body: Body) -> Result<Vec<Field>> {
    let entries = value.and_then(Value::as_array).filter(|entries| (1..=16).contains(&entries.len())).ok_or(Code::InvalidObject)?;
    let mut fields: Vec<Field> = Vec::with_capacity(entries.len());
    for entry in entries {
        let entry = entry.as_map().ok_or(Code::InvalidObject)?;
        let is = entry.get("is").and_then(Value::as_text).and_then(Part::from_name).ok_or(Code::InvalidObject)?;
        let forms = is.forms();
        let number = is == Part::Number;
        match (forms.is_some(), number) {
            (true, false) => members(entry, &["at", "is", "form"], &[])?,
            (true, true) => members(entry, &["at", "is"], &["form"])?,
            (false, _) => members(entry, &["at", "is"], &[])?,
        }
        invalid(is_path(entry.get("at")))?;
        let form = entry.get("form").and_then(Value::as_text).map(String::from);
        let optional = number && !entry.contains("form");
        invalid(optional || forms.is_none_or(|forms| form.as_deref().is_some_and(|form| forms.contains(&form))))?;
        invalid(body == Body::Json || form.as_deref() != Some("int"))?;
        fields.push(Field { at: text(entry, "at")?, is, form });
    }
    let count = |part: Part| fields.iter().filter(|field| field.is == part).count();
    let expiry = (count(Part::Exp) == 1 && count(Part::Month) == 0 && count(Part::Year) == 0)
        || (count(Part::Exp) == 0 && count(Part::Month) == 1 && count(Part::Year) == 1);
    let filled = [Part::Name, Part::Address("line1"), Part::Address("line2"), Part::Address("city"), Part::Address("region")]
        .into_iter()
        .chain([Part::Address("postal"), Part::Address("country")])
        .all(|part| count(part) <= 1);
    let distinct = fields.iter().enumerate().all(|(index, field)| fields.iter().skip(index.saturating_add(1)).all(|other| other.at != field.at));
    invalid(count(Part::Number) == 1 && count(Part::Code) <= 1 && expiry && filled && distinct)?;
    Ok(fields)
}

/// `lookup` (rule 156): its path, whose `{n}` names a `*` the request's path has, and 0 to 8 query pairs of a name of 1 to 64 code points and
/// a path.
fn lookup(value: &Value, stars: usize) -> Result<Lookup> {
    let lookup = value.as_map().ok_or(Code::InvalidObject)?;
    members(lookup, &["path", "query"], &[])?;
    let path = segments(lookup.get("path"), |part| lookup_star(part).is_some())?;
    invalid(path.iter().filter_map(|part| lookup_star(part)).all(|n| n <= stars))?;
    let pairs = lookup.get("query").and_then(Value::as_array).filter(|pairs| pairs.len() <= 8).ok_or(Code::InvalidObject)?;
    let mut query = Vec::with_capacity(pairs.len());
    for pair in pairs {
        match pair.as_array() {
            Some([name, at]) if is_text(Some(name), 1, 64) && is_path(Some(at)) => {
                query.push((String::from(name.as_text().ok_or(Code::Internal)?), String::from(at.as_text().ok_or(Code::Internal)?)));
            }
            _ => return Err(Code::InvalidObject),
        }
    }
    Ok(Lookup { path, query })
}
