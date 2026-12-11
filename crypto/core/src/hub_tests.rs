//! The Hub's reader checks (hub spec 1.0): `verify_head` rule by rule with test keys, and the limits of an entry, a body and an index. The shared
//! vectors run these operations too (`crypto/vectors/tests/core.rs`); these cases add what a vector file can't hold, such as signed heads.

use alloc::format;
use alloc::string::String;
use alloc::vec;
use alloc::vec::Vec;

use crate::cbor::{Map, Value};
use crate::ed25519::Seed;
use crate::error::Code;
use crate::hash::{self, KeyAlg};
use crate::hub::{self, Floor, HubKey};
use crate::json;
use crate::sign::{SigningKey, sign_map};
use crate::test_support::{Counter, T0};

fn seed(fill: u8) -> Seed {
    Seed::from_bytes(&[fill; 32]).unwrap()
}

fn key(fill: u8, generation: u32) -> HubKey {
    let pk = seed(fill).public().unwrap();
    HubKey { kid: hash::key_id(KeyAlg::Named("ed25519"), &pk).unwrap(), pk, generation }
}

fn body(by: &HubKey, env: &str, seq: u64, issued: u64, expires: u64) -> Map {
    let int = |value: u64| Value::Int(i64::try_from(value).unwrap());
    Map::new()
        .with("v", Value::Int(1))
        .unwrap()
        .with("type", Value::text("hub-head"))
        .unwrap()
        .with("env", Value::text(env))
        .unwrap()
        .with("seq", int(seq))
        .unwrap()
        .with("issued", int(issued))
        .unwrap()
        .with("expires", int(expires))
        .unwrap()
        .with("index", Value::bytes(&[7; 32]))
        .unwrap()
        .with("by", Value::bytes(&by.kid))
        .unwrap()
}

fn sign(fill: u8, members: &Map) -> Vec<u8> {
    sign_map(SigningKey::Ed25519(&seed(fill)), members, &mut Counter(1)).unwrap()
}

const DAY: u64 = 86_400_000;

fn head(fill: u8, by: &HubKey, seq: u64) -> Vec<u8> {
    sign(fill, &body(by, "staging", seq, T0, T0 + 30 * DAY))
}

#[test]
fn a_good_head_is_accepted() {
    let (one, bytes) = (key(1, 1), head(1, &key(1, 1), 5));
    let accepted = hub::verify_head(&bytes, &[one], "staging", Floor::default(), None, T0 + DAY).unwrap();
    assert_eq!((accepted.generation, accepted.seq, accepted.index, accepted.expires), (1, 5, [7; 32], T0 + 30 * DAY));
}

#[test]
fn a_rollback_by_seq_is_refused_and_an_equal_head_changes_nothing() {
    let one = key(1, 1);
    let bytes = head(1, &one, 5);
    let at = |seq: u64, held: Option<&[u8]>| hub::verify_head(&bytes, &[one], "staging", Floor { generation: 1, seq }, held, T0 + DAY).map(|a| a.seq);
    assert_eq!(at(6, None), Err(Code::RolledBack));
    assert_eq!(at(5, Some(&bytes)), Ok(5));
    // Bytes that can't be compared with the head held can't be told to be the same.
    assert_eq!(at(5, None), Err(Code::RolledBack));
    assert_eq!(at(4, None), Ok(5));
    // The same generation and seq with other bytes is a rollback (rule 6).
    let other = sign(1, &body(&one, "staging", 5, T0 + 1, T0 + 30 * DAY));
    assert_ne!(other, bytes);
    assert_eq!(at(5, Some(&other)), Err(Code::RolledBack));
}

#[test]
fn a_newer_generation_beats_a_higher_seq() {
    let (old, new) = (key(1, 1), key(2, 2));
    let stolen = head(1, &old, 9_000_000);
    let fresh = head(2, &new, 1);
    let keys = [old, new];
    // The reader accepted the stolen key's huge seq; the next build's key undoes it.
    let floor = Floor { generation: 1, seq: 9_000_000 };
    assert_eq!(hub::verify_head(&fresh, &keys, "staging", floor, None, T0 + DAY).map(|a| (a.generation, a.seq)), Ok((2, 1)));
    assert_eq!(hub::verify_head(&stolen, &keys, "staging", Floor { generation: 2, seq: 1 }, None, T0 + DAY), Err(Code::RolledBack));
}

#[test]
fn each_refusal_of_rule_6_comes_in_its_order() {
    let one = key(1, 1);
    let verify = |bytes: &[u8], keys: &[HubKey], env: &str, now: u64| hub::verify_head(bytes, keys, env, Floor::default(), None, now);
    let good = head(1, &one, 5);
    assert_eq!(verify(&good, &[one], "production", T0 + DAY), Err(Code::WrongEnv));
    assert_eq!(verify(&good, &[key(2, 1)], "staging", T0 + DAY), Err(Code::UnknownKey));
    assert_eq!(verify(&good, &[], "staging", T0 + DAY), Err(Code::UnknownKey));
    // Signed by another key but naming the pinned one's id.
    assert_eq!(verify(&head(2, &one, 5), &[one], "staging", T0 + DAY), Err(Code::BadSignature));
    // A flipped bit in the signature.
    let mut flipped = good.clone();
    let last = flipped.len() - 1;
    flipped[last] ^= 1;
    assert_eq!(verify(&flipped, &[one], "staging", T0 + DAY), Err(Code::BadSignature));
    // A life that is not positive, or longer than 30 days, even when signed and unexpired.
    for (issued, expires) in [(T0, T0), (T0, T0 - 1), (T0, T0 + 30 * DAY + 1)] {
        assert_eq!(verify(&sign(1, &body(&one, "staging", 5, issued, expires)), &[one], "staging", T0 + DAY), Err(Code::InvalidObject));
    }
    assert!(verify(&sign(1, &body(&one, "staging", 5, T0, T0 + 30 * DAY)), &[one], "staging", T0 + DAY).is_ok());
    // Issued more than 5 minutes ahead of the clock; exactly 5 minutes is fine.
    assert_eq!(verify(&good, &[one], "staging", T0 - 300_001), Err(Code::NotYetValid));
    assert!(verify(&good, &[one], "staging", T0 - 300_000).is_ok());
    // Expired at the instant of `expires`, and just before it is fine.
    assert_eq!(verify(&good, &[one], "staging", T0 + 30 * DAY), Err(Code::Expired));
    assert!(verify(&good, &[one], "staging", T0 + 30 * DAY - 1).is_ok());
}

#[test]
fn a_head_that_breaks_rule_48_is_refused_with_its_code() {
    let one = key(1, 1);
    let good = body(&one, "staging", 5, T0, T0 + DAY);
    let refuse = |members: &Map| hub::verify_head(&sign(1, members), &[one], "staging", Floor::default(), None, T0);
    assert_eq!(refuse(&good.without(&["index"])), Err(Code::InvalidObject));
    assert_eq!(refuse(&good.clone().with("extra", Value::Int(1)).unwrap()), Err(Code::InvalidObject));
    assert_eq!(refuse(&good.without(&["seq"]).with("seq", Value::Int(0)).unwrap()), Err(Code::InvalidObject));
    assert_eq!(refuse(&good.without(&["env"]).with("env", Value::text("dev")).unwrap()), Err(Code::InvalidObject));
    assert_eq!(refuse(&good.without(&["v"]).with("v", Value::Int(2)).unwrap()), Err(Code::UnsupportedVersion));
    assert_eq!(refuse(&good.without(&["type"]).with("type", Value::text("receipt")).unwrap()), Err(Code::WrongType));
    let ext = Map::new().with("!later", Value::Int(1)).unwrap();
    assert_eq!(refuse(&good.clone().with("ext", Value::Map(ext)).unwrap()), Err(Code::UnknownCriticalExtension));
    let quiet = Map::new().with("later", Value::Int(1)).unwrap();
    assert!(refuse(&good.clone().with("ext", Value::Map(quiet)).unwrap()).is_ok());
    assert_eq!(hub::verify_head(&vec![0; 2049], &[one], "staging", Floor::default(), None, T0), Err(Code::TooLarge));
    assert_eq!(hub::verify_head(&[0xff], &[one], "staging", Floor::default(), None, T0), Err(Code::Malformed));
}

#[test]
fn a_pinned_key_must_be_the_key_it_names() {
    let mut wrong = key(1, 1);
    wrong.kid = [0; 32];
    assert_eq!(hub::verify_head(&head(1, &key(1, 1), 1), &[wrong], "staging", Floor::default(), None, T0), Err(Code::InvalidKey));
}

// ---- entries --------------------------------------------------------------------------------------------------------------------------

const H: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const B: &str = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

fn common(id: &str, kind: &str) -> String {
    format!(
        r#""id":"{id}","kind":"{kind}","version":1,"title":"A title","subtitle":"A subtitle","description":"One line.\nAnother.","by":"Sylo","reviewed":"2026-10-21","source":"https://example.com/x","picture":"{H}","rank":10"#
    )
}

fn soul(extra: &str) -> String {
    format!(
        r#"{{{},"body":"{B}","tone":"Warm","sample":[{{"from":"person","text":"Hi"}},{{"from":"sylo","text":"Hello."}}]{extra}}}"#,
        common("butler", "soul")
    )
}

fn skill(replace: Option<(&str, &str)>) -> String {
    let mut text = format!(
        r#"{{{},"body":"{B}","asks":["Do it."],"uses":["web read","web search"],"sites":["example.com"],"needs":["browser"]}}"#,
        common("a-skill", "skill")
    );
    if let Some((from, to)) = replace {
        assert!(text.contains(from), "{from}");
        text = text.replace(from, to);
    }
    text
}

fn app(replace: Option<(&str, &str)>) -> String {
    let mut text = format!(
        r#"{{{},"app":"remote","pictures":["{H}"],"abilities":["Tell you how each session is going"],"reaches":[{{"what":"Your sessions","why":"To show them"}}],"never":["Reads your keys"],"works":["phone","web"]}}"#,
        common("remote", "app")
    );
    if let Some((from, to)) = replace {
        assert!(text.contains(from), "{from}");
        text = text.replace(from, to);
    }
    text
}

fn check(text: &str, body: Option<&str>, withdrawn: &[&str]) -> Result<(String, &'static str), Code> {
    hub::check_entry(&json::read(text.as_bytes()).expect("the test JSON reads"), body, withdrawn)
}

#[test]
fn valid_entries_of_each_kind_pass() {
    assert_eq!(check(&soul(""), Some("Speak plainly.\nNever gush."), &[]), Ok((String::from("butler"), "soul")));
    assert_eq!(check(&skill(None), Some("# Do it\n\nSteps."), &[]), Ok((String::from("a-skill"), "skill")));
    assert_eq!(check(&app(None), None, &[]), Ok((String::from("remote"), "app")));
    // A member this version doesn't know is ignored (rule 15).
    assert!(check(&soul(r#","later":true"#), None, &[]).is_ok());
}

#[test]
fn the_limits_of_the_common_members() {
    let one = |from: &str, to: &str| check(&skill(Some((from, to))), None, &[]);
    assert_eq!(one(r#""version":1"#, r#""version":0"#), Err(Code::InvalidEntry));
    assert!(one(r#""version":1"#, r#""version":2147483647"#).is_ok());
    assert_eq!(one(r#""version":1"#, r#""version":2147483648"#), Err(Code::InvalidEntry));
    assert_eq!(one(r#""rank":10"#, r#""rank":1001"#), Err(Code::InvalidEntry));
    assert_eq!(one(r#""rank":10"#, r#""rank":-1"#), Err(Code::InvalidEntry));
    assert_eq!(one(r#""by":"Sylo""#, r#""by":"Someone""#), Err(Code::InvalidEntry));
    assert_eq!(one(r#""reviewed":"2026-10-21""#, r#""reviewed":"2026-02-30""#), Err(Code::InvalidEntry));
    assert!(one(r#""reviewed":"2026-10-21""#, r#""reviewed":"2028-02-29""#).is_ok());
    assert_eq!(one(r#""reviewed":"2026-10-21""#, r#""reviewed":"2027-02-29""#), Err(Code::InvalidEntry));
    assert_eq!(one("https://example.com/x", "http://example.com/x"), Err(Code::InvalidEntry));
    assert_eq!(one("https://example.com/x", "https://exa mple.com/x"), Err(Code::InvalidEntry));
    assert_eq!(one(H, &H.to_uppercase()), Err(Code::InvalidEntry));
    assert_eq!(one(r#""id":"a-skill""#, r#""id":"A-skill""#), Err(Code::InvalidEntry));
    assert_eq!(one(r#""id":"a-skill""#, &format!(r#""id":"{}""#, "a".repeat(49))), Err(Code::InvalidEntry));
    assert!(one(r#""id":"a-skill""#, &format!(r#""id":"{}""#, "a".repeat(48))).is_ok());
    assert_eq!(one(r#""title":"A title""#, &format!(r#""title":"{}""#, "t".repeat(41))), Err(Code::InvalidEntry));
    assert!(one(r#""title":"A title""#, &format!(r#""title":"{}""#, "t".repeat(40))).is_ok());
    assert_eq!(one(r#""title":"A title""#, r#""title":" A title""#), Err(Code::InvalidEntry));
    assert_eq!(one(r#""subtitle":"A subtitle""#, r#""subtitle":"two\nlines""#), Err(Code::InvalidEntry));
    assert_eq!(one(r#""description":"One line.\nAnother.""#, r#""description":"tab\there""#), Err(Code::InvalidEntry));
    assert_eq!(one(r#""description":"One line.\nAnother.""#, r#""description":"ends with a feed\n""#), Err(Code::InvalidEntry));
    assert_eq!(one(r#""kind":"skill""#, r#""kind":"soul""#), Err(Code::InvalidEntry));
}

#[test]
fn the_limits_of_a_skill() {
    let one = |from: &str, to: &str| check(&skill(Some((from, to))), None, &[]);
    let uses = |list: &str| one(r#""uses":["web read","web search"]"#, &format!(r#""uses":{list}"#));
    assert_eq!(uses(r#"["web"]"#), Err(Code::InvalidEntry));
    assert_eq!(uses(r#"["web read","web read"]"#), Err(Code::InvalidEntry));
    assert_eq!(uses("[]"), Err(Code::InvalidEntry));
    assert_eq!(uses(r#"["web  read"]"#), Err(Code::InvalidEntry));
    assert_eq!(uses(r#"["Web read"]"#), Err(Code::InvalidEntry));
    for forbidden in [
        "task start",
        "schedule create",
        "schedule update",
        "skill read",
        "skill search",
        "skill save",
        "skill anything",
        "remote send",
        "remote start",
        "task steer",
        "remote answer",
        "computer run",
    ] {
        assert_eq!(uses(&format!(r#"["{forbidden}"]"#)), Err(Code::InvalidEntry), "{forbidden}");
    }
    assert!(uses(r#"["schedule list","task peek","remote status","remote read"]"#).is_ok());
    // Inspecting another item reads it as data and follows nothing, so a skill may list it.
    assert!(uses(r#"["skill inspect","chat ask"]"#).is_ok());
    let many: Vec<String> = (0..17).map(|n| format!(r#""web a{n}""#)).collect();
    assert_eq!(uses(&format!("[{}]", many.join(","))), Err(Code::InvalidEntry));
    assert!(uses(&format!("[{}]", many[..16].join(","))).is_ok());
    let needs = |list: &str| one(r#""needs":["browser"]"#, &format!(r#""needs":{list}"#));
    assert!(needs(r#"["mail","calendar","remote","browser"]"#).is_ok());
    assert!(needs(r#"["app:google-docs"]"#).is_ok());
    assert!(needs("[]").is_ok());
    assert_eq!(needs(r#"["email"]"#), Err(Code::InvalidEntry));
    assert_eq!(needs(r#"["mail","mail"]"#), Err(Code::InvalidEntry));
    assert_eq!(needs(r#"["app:"]"#), Err(Code::InvalidEntry));
    let sites = |list: &str| one(r#""sites":["example.com"]"#, &format!(r#""sites":{list}"#));
    assert!(sites("[]").is_ok());
    assert!(sites(r#"["shop.example.co.uk","a.com"]"#).is_ok());
    // A site that is a public suffix would be every site under it, and an address is no site.
    for broad in ["com", "co.uk", "localhost", "127.0.0.1", "192.168.0.1", "example"] {
        assert_eq!(sites(&format!(r#"["{broad}"]"#)), Err(Code::InvalidEntry), "{broad}");
    }
    assert_eq!(sites(r#"["Example.com"]"#), Err(Code::InvalidEntry));
    assert_eq!(sites(r#"["example.com/path"]"#), Err(Code::InvalidEntry));
    assert_eq!(sites(r#"["a.com","a.com"]"#), Err(Code::InvalidEntry));
    assert_eq!(one(r#""asks":["Do it."]"#, r#""asks":[]"#), Err(Code::InvalidEntry));
    assert_eq!(one(r#""asks":["Do it."]"#, r#""asks":["a","b","c","d"]"#), Err(Code::InvalidEntry));
    let past = |list: &str| one(r#""asks":["Do it."]"#, &format!(r#""asks":["Do it."],"past":{list}"#));
    assert!(past(&format!(r#"["{H}"]"#)).is_ok());
    assert_eq!(past(r#"["short"]"#), Err(Code::InvalidEntry));
    assert_eq!(check(&skill(Some((r#""asks":["Do it."]"#, &format!(r#""asks":["Do it."],"past":["{H}"]"#)))), None, &[H]), Err(Code::InvalidEntry));
    let files = |list: &str| one(r#""asks":["Do it."]"#, &format!(r#""asks":["Do it."],"files":{list}"#));
    assert!(files(&format!(r#"[{{"name":"references/menu-notes.md","hash":"{H}","about":"Notes"}}]"#)).is_ok());
    assert_eq!(files(&format!(r#"[{{"name":"notes.md","hash":"{H}","about":"Notes"}}]"#)), Err(Code::InvalidEntry));
    assert_eq!(files(&format!(r#"[{{"name":"references/Notes.md","hash":"{H}","about":"Notes"}}]"#)), Err(Code::InvalidEntry));
}

#[test]
fn the_limits_of_an_app_and_a_soul() {
    let one = |from: &str, to: &str| check(&app(Some((from, to))), None, &[]);
    assert_eq!(one(r#""works":["phone","web"]"#, r#""works":[]"#), Err(Code::InvalidEntry));
    assert_eq!(one(r#""works":["phone","web"]"#, r#""works":["tv"]"#), Err(Code::InvalidEntry));
    assert_eq!(one(r#""works":["phone","web"]"#, r#""works":["web","web"]"#), Err(Code::InvalidEntry));
    assert_eq!(one(r#""abilities":["Tell you how each session is going"]"#, r#""abilities":[]"#), Err(Code::InvalidEntry));
    assert!(one(r#""never":["Reads your keys"]"#, r#""never":[]"#).is_ok());
    assert_eq!(one(r#""never":["Reads your keys"]"#, r#""never":["a","b","c","d","e"]"#), Err(Code::InvalidEntry));
    assert_eq!(one(r#""app":"remote""#, r#""app":"Remote""#), Err(Code::InvalidEntry));
    let sample = |list: &str| check(&soul("").replace(r#"[{"from":"person","text":"Hi"},{"from":"sylo","text":"Hello."}]"#, list), None, &[]);
    assert_eq!(sample("[]"), Err(Code::InvalidEntry));
    assert_eq!(sample(r#"[{"from":"bot","text":"Hi"}]"#), Err(Code::InvalidEntry));
    // from 1.8 a soul shows up to five exchanges: ten lines
    let lines = |count: usize| format!("[{}]", vec![r#"{"from":"sylo","text":"Hi"}"#; count].join(","));
    assert!(sample(&lines(10)).is_ok());
    assert_eq!(sample(&lines(11)), Err(Code::InvalidEntry));
}

#[test]
fn a_soul_body_is_text_the_personality_takes() {
    let body = |text: &str| check(&soul(""), Some(text), &[]);
    // 800 plain ASCII letters weigh 280 tokens exactly; 801 code points are over the code-point bound.
    assert_eq!(body(&"a".repeat(801)), Err(Code::InvalidEntry));
    assert!(body(&"a".repeat(800)).is_ok());
    // A digit weighs 1, so 560 letters and 100 digits go over 280: 560 * 0.35 = 196, plus 100 = 296.
    assert_eq!(body(&format!("{}{}", "a".repeat(560), "1".repeat(100))), Err(Code::InvalidEntry));
    // Accented letters weigh 2 each: 141 of them are 282 tokens.
    assert_eq!(body(&"é".repeat(141)), Err(Code::InvalidEntry));
    assert!(body(&"é".repeat(140)).is_ok());
    assert_eq!(body("tab\there"), Err(Code::InvalidEntry));
    assert!(body("two\nlines").is_ok());
    assert_eq!(body(" leading"), Err(Code::InvalidEntry));
    assert_eq!(body("trailing\n"), Err(Code::InvalidEntry));
    assert_eq!(body(""), Err(Code::InvalidEntry));
    assert_eq!(body("zero\u{200b}width"), Err(Code::InvalidEntry));
    assert_eq!(body("bidi\u{202e}text"), Err(Code::InvalidEntry));
    assert_eq!(body("line\u{2028}sep"), Err(Code::InvalidEntry));
    assert!(body("joiner\u{200d}ok").is_ok());
}

#[test]
fn a_skill_body_is_markdown_without_front_matter_or_html() {
    let body = |text: &str| check(&skill(None), Some(text), &[]);
    assert!(body("# Title\n\n- one\n- two\n\n`code` and <https-less> text").is_err());
    assert!(body("# Title\n\n1. one\n2. two\n\nA < B and 3 < 4.").is_ok());
    assert_eq!(body("---\ntitle: x\n---\nbody"), Err(Code::InvalidEntry));
    assert_eq!(body("Hello <b>bold</b>"), Err(Code::InvalidEntry));
    assert_eq!(body("<!-- hidden -->"), Err(Code::InvalidEntry));
    assert_eq!(body(""), Err(Code::InvalidEntry));
    assert_eq!(body("bell\u{7}"), Err(Code::InvalidEntry));
    assert!(body(&"a".repeat(16_000)).is_ok());
    assert_eq!(body(&"a".repeat(16_001)), Err(Code::InvalidEntry));
}

#[test]
fn an_app_that_runs_from_a_bundle_names_its_code_and_its_manifest() {
    let bundle = format!(r#","runtime":"isolate","bundle":"{H}","manifest":"{B}""#);
    let with = |extra: &str| app(Some((r#""works":["phone","web"]"#, &format!(r#""works":["phone","web"]{extra}"#))));
    assert!(check(&with(&bundle), None, &[]).is_ok());
    // One of the three alone, another runtime, or a hash that is none: refused.
    assert_eq!(check(&with(&format!(r#","runtime":"isolate","bundle":"{H}""#)), None, &[]), Err(Code::InvalidEntry));
    assert_eq!(check(&with(&format!(r#","bundle":"{H}","manifest":"{B}""#)), None, &[]), Err(Code::InvalidEntry));
    assert_eq!(check(&with(&format!(r#","runtime":"container","bundle":"{H}","manifest":"{B}""#)), None, &[]), Err(Code::InvalidEntry));
    assert_eq!(check(&with(&format!(r#","runtime":"isolate","bundle":"nope","manifest":"{B}""#)), None, &[]), Err(Code::InvalidEntry));
    // A withdrawn bundle or manifest withdraws the entry (rule 14), after the other checks.
    assert_eq!(check(&with(&bundle), None, &[H]), Err(Code::Withdrawn));
    assert_eq!(check(&with(&bundle), None, &[B]), Err(Code::Withdrawn));
}

#[test]
fn a_withdrawn_body_is_withdrawn_but_only_after_the_other_checks() {
    assert_eq!(check(&soul(""), None, &[B]), Err(Code::Withdrawn));
    assert_eq!(check(&skill(None), None, &[B]), Err(Code::Withdrawn));
    assert_eq!(check(&skill(Some((r#""rank":10"#, r#""rank":2000"#))), None, &[B]), Err(Code::InvalidEntry));
    assert!(check(&skill(None), None, &[H]).is_ok());
}

// ---- the index ------------------------------------------------------------------------------------------------------------------------

fn index(entries: &[String], withdrawn: &str, extra: &str) -> Vec<u8> {
    format!(r#"{{"hub":1,"entries":[{}],"withdrawn":[{withdrawn}]{extra}}}"#, entries.join(",")).into_bytes()
}

#[test]
fn an_index_is_read_entry_by_entry() {
    let unknown = format!("{{{}}}", common("later", "widget"));
    let read = hub::check_index(&index(&[soul(""), skill(None), app(None), unknown], "", "")).unwrap();
    assert_eq!(read.entries, ["butler", "a-skill", "remote"]);
    assert_eq!(read.skipped, []);
}

#[test]
fn an_index_skips_what_breaks_a_rule_and_reads_the_rest() {
    let bad = skill(Some((r#""id":"a-skill""#, r#""id":"bad-one""#))).replace(r#""rank":10"#, r#""rank":9999"#);
    let dup_a = soul("");
    let dup_b = soul("").replace("A title", "Another");
    let gone = skill(Some((r#""id":"a-skill""#, r#""id":"gone""#))).replace(B, H);
    let withdrawn = format!(r#"{{"hash":"{H}","entry":"gone","why":"security"}}"#);
    let read = hub::check_index(&index(&[bad, dup_a, app(None), dup_b, gone], &withdrawn, "")).unwrap();
    assert_eq!(read.entries, ["remote"]);
    assert_eq!(
        read.skipped,
        [
            (String::from("bad-one"), Code::InvalidEntry),
            (String::from("butler"), Code::InvalidEntry),
            (String::from("butler"), Code::InvalidEntry),
            (String::from("gone"), Code::Withdrawn)
        ]
    );
}

#[test]
fn an_index_that_breaks_rule_9_is_refused_whole() {
    let refuse = |text: &str| hub::check_index(text.as_bytes()).map(|read| read.entries.len());
    assert_eq!(refuse(r#"{"hub":2,"entries":[],"withdrawn":[]}"#), Err(Code::UnsupportedVersion));
    assert_eq!(refuse(r#"{"hub":2,"zzz":1}"#), Err(Code::UnsupportedVersion));
    assert_eq!(refuse(r#"{"hub":"1","entries":[],"withdrawn":[]}"#), Err(Code::InvalidIndex));
    assert_eq!(refuse(r#"{"entries":[],"withdrawn":[]}"#), Err(Code::InvalidIndex));
    assert_eq!(refuse(r#"{"hub":1,"entries":[],"withdrawn":[],"extra":1}"#), Err(Code::InvalidIndex));
    assert_eq!(refuse(r#"{"hub":1,"entries":[]}"#), Err(Code::InvalidIndex));
    assert_eq!(refuse(r#"{"hub":1,"hub":1,"entries":[],"withdrawn":[]}"#), Err(Code::InvalidIndex));
    assert_eq!(refuse(r#"{"hub":1,"entries":[],"withdrawn":[],"story":{"entry":"x"}}"#), Err(Code::InvalidIndex));
    assert_eq!(refuse(r#"{"hub":1.5,"entries":[],"withdrawn":[]}"#), Err(Code::InvalidIndex));
    assert_eq!(refuse(r#"{"hub":1,"entries":[3],"withdrawn":[]}"#), Err(Code::InvalidIndex));
    assert_eq!(refuse(r#"{"hub":1,"entries":[],"withdrawn":[{"hash":"x","entry":"a","why":"security"}]}"#), Err(Code::InvalidIndex));
    assert_eq!(refuse(&format!(r#"{{"hub":1,"entries":[],"withdrawn":[{{"hash":"{H}","entry":"a","why":"because"}}]}}"#)), Err(Code::InvalidIndex));
    assert_eq!(refuse("not json"), Err(Code::InvalidIndex));
    assert_eq!(refuse("[]"), Err(Code::InvalidIndex));
    let story = format!(r#","story":{{"entry":"butler","title":"Meet Butler","subtitle":"Calm and exact","picture":"{H}"}}"#);
    assert_eq!(hub::check_index(&index(&[soul("")], "", &story)).map(|read| read.entries.len()), Ok(1));
    let many: Vec<String> = (0..2001).map(|_| String::from("{}")).collect();
    assert_eq!(hub::check_index(&index(&many, "", "")), Err(Code::InvalidIndex));
    assert_eq!(hub::check_index(&vec![b' '; hub::INDEX_LIMIT + 1]), Err(Code::InvalidIndex));
}

#[test]
fn text_that_hides_itself_is_refused_wherever_a_person_reads_it() {
    // Tag characters (text no one sees), a right-to-left override, a byte order mark, a zero-width space.
    // The variation selectors, the combining grapheme joiner, the Hangul and Mongolian fillers and the soft hyphen hide too.
    for hidden in [
        "\u{e0041}",
        "\u{202e}",
        "\u{feff}",
        "\u{200b}",
        "\u{2028}",
        "\u{fe0f}",
        "\u{e0100}",
        "\u{34f}",
        "\u{3164}",
        "\u{ffa0}",
        "\u{115f}",
        "\u{180e}",
        "\u{ad}",
        "\u{fff9}",
        "\u{e000}",
        "\u{f0000}",
        "\u{378}",
        "\u{fdd0}",
        "\u{10ffff}",
    ] {
        let ask = skill(Some((r#""asks":["Do it."]"#, &format!(r#""asks":["Do{hidden}it."]"#))));
        assert_eq!(check(&ask, None, &[]), Err(Code::InvalidEntry), "asks {hidden:?}");
        let title = skill(None).replace("A title", &format!("A{hidden}title"));
        assert_eq!(check(&title, None, &[]), Err(Code::InvalidEntry), "title {hidden:?}");
        let prose = skill(None).replace("Another.", &format!("Anoth{hidden}er."));
        assert_eq!(check(&prose, None, &[]), Err(Code::InvalidEntry), "description {hidden:?}");
        assert_eq!(check(&skill(None), Some(&format!("Hello {hidden}there")), &[]), Err(Code::InvalidEntry), "body {hidden:?}");
    }
    // A byte order mark in front can't hide front matter from the check for it.
    assert_eq!(check(&skill(None), Some("\u{feff}---\ntitle: x\n---\nbody"), &[]), Err(Code::InvalidEntry));
    // A joiner, which emoji and some scripts need, is not hidden text.
    assert!(check(&skill(None), Some("joiner\u{200d}ok"), &[]).is_ok());
    assert!(check(&skill(None).replace("A title", "A\u{200d}title"), None, &[]).is_ok());
    // Assigned text of other scripts, and emoji, is shown text.
    assert!(check(&skill(None).replace("A title", "Caf\u{e9} \u{65e5}\u{672c} \u{1f600}"), None, &[]).is_ok());
}

#[test]
fn a_source_is_an_address_of_a_host_not_of_someone_else() {
    let source = |address: &str| check(&soul("").replace("https://example.com/x", address), None, &[]);
    assert!(source("https://example.com/x").is_ok());
    assert!(source("https://example.com").is_ok());
    assert!(source("https://example.com/x?y=1#z").is_ok());
    for bad in [
        "https://@evil.example/x",
        "https://example.com@evil.example/x",
        "https://user:pw@example.com/x",
        "https:///x",
        "https://?x",
        "http://example.com/x",
        "https://exa mple.com",
        "https://example.com\\\\@evil.example/x",
        "https://127.1/x",
        "https://0x7f.0x1/x",
        "https://example.com:8443/x",
        "https://example.com:/x",
        "https://localhost/x",
    ] {
        assert_eq!(source(bad), Err(Code::InvalidEntry), "{bad}");
    }
}

#[test]
fn a_site_is_a_name_a_browser_takes_for_a_host_not_an_address() {
    let sites = |site: &str| check(&skill(Some((r#""sites":["example.com"]"#, &format!(r#""sites":["{site}"]"#)))), None, &[]);
    assert!(sites("example.com").is_ok());
    assert!(sites("shop.example.co.uk").is_ok());
    for bad in ["127.1", "0x7f.0x1", "10.0.0.1", "example.0x1", "localhost", "com", "co.uk", "exa mple.com", "example.com/x"] {
        assert_eq!(sites(bad), Err(Code::InvalidEntry), "{bad}");
    }
}

#[test]
fn text_that_starts_or_ends_in_any_whitespace_is_refused() {
    for edge in ["\u{a0}", "\u{3000}", "\u{2003}"] {
        let title = skill(None).replace("A title", &format!("{edge}A title"));
        assert_eq!(check(&title, None, &[]), Err(Code::InvalidEntry), "title {edge:?}");
        assert_eq!(check(&soul(""), Some(&format!("Hello there{edge}")), &[]), Err(Code::InvalidEntry), "soul body {edge:?}");
    }
}

#[test]
fn a_document_is_bounded_by_its_values_as_well_as_its_bytes() {
    // `[]` is two bytes and one value: an index of them stays far under 4 MiB and would still build a tree of millions of values.
    assert!(json::read_bounded(b"[[],[],[]]", 4).is_some());
    assert!(json::read_bounded(b"[[],[],[]]", 3).is_none());
    assert!(json::read_bounded(br#"{"a":{"b":[1,2]}}"#, 5).is_some());
    assert!(json::read_bounded(br#"{"a":{"b":[1,2]}}"#, 4).is_none());
    let filler = vec!["[]"; hub::MAX_INDEX_VALUES].join(",");
    let text = format!(r#"{{"hub":1,"entries":[],"withdrawn":[],"story":null,"zz":[{filler}]}}"#);
    assert!(text.len() < hub::INDEX_LIMIT);
    assert!(json::read_bounded(text.as_bytes(), hub::MAX_INDEX_VALUES).is_none());
    assert!(json::read(text.as_bytes()).is_some());
}

#[test]
fn an_object_of_many_members_is_checked_for_a_repeat_in_time_to_match() {
    // 200000 members and the last one repeats the first: a pair-by-pair check is 2 * 10^10 comparisons.
    let members: Vec<String> = (0..200_000).map(|n| format!(r#""m{n}":1"#)).collect();
    let text = format!("{{{},\"m0\":1}}", members.join(","));
    assert!(text.len() < hub::INDEX_LIMIT);
    assert!(json::read(text.as_bytes()).is_none());
    assert!(json::read(format!("{{{}}}", members.join(",")).as_bytes()).is_some());
}

#[test]
fn an_index_of_the_most_entries_at_a_size_near_its_limit_is_read() {
    let long = "x".repeat(1100);
    let entries: Vec<String> =
        (0..hub::MAX_ENTRIES).map(|n| skill(None).replace("a-skill", &format!("skill-{n}")).replace("One line.", &format!("One line. {long}"))).collect();
    let text = index(&entries, "", "");
    assert!(text.len() > 3_000_000 && text.len() <= hub::INDEX_LIMIT, "{}", text.len());
    let read = hub::check_index(&text).unwrap();
    assert_eq!((read.entries.len(), read.skipped.len()), (hub::MAX_ENTRIES, 0));
}
