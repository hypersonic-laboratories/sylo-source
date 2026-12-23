//! The items with words as the two Sylos write and read them (people spec 1.8, rule 64). The vectors hold the cases both name; here are every
//! character at its range's edge on both ways, what a writer changes first, and which refusal comes first.

use alloc::string::String;
use alloc::vec;
use alloc::vec::Vec;

use crate::cbor::{self, Map, Value};
use crate::error::Code;
use crate::item_body::{item_text, read, write};
use crate::peers::BODY_LIMIT;

const RE: [u8; 16] = [0x1e; 16];

fn members(given: &[(&str, Value)]) -> Map {
    given.iter().fold(Map::new(), |map, (name, value)| map.with(name, value.clone()).unwrap())
}

fn re() -> (&'static str, Value) {
    ("re", Value::bytes(&RE))
}

fn text(text: &str) -> (&'static str, Value) {
    ("text", Value::text(text))
}

fn encoded(map: &Map) -> Vec<u8> {
    cbor::encode(&Value::Map(map.clone())).unwrap()
}

/// Whether a writer and a reader both take `words` as a request; they never differ.
fn taken(words: &str) -> bool {
    let map = members(&[text(words)]);
    let written = write("request", map.clone());
    let opened = read("request", &encoded(&map));
    match (&written, &opened) {
        (Ok(body), Ok(back)) => {
            assert_eq!((body, back), (&encoded(&map), &map), "{words:?}");
            true
        }
        refused => {
            assert_eq!(refused, (&Err(Code::MalformedItemBody), &Err(Code::MalformedItemBody)), "{words:?}");
            false
        }
    }
}

#[test]
fn each_kind_is_written_and_read_back() {
    for (kind, given) in [
        ("request", vec![text("Bring the tent")]),
        ("ask", vec![text("Are you free?")]),
        ("answer", vec![re(), ("did", Value::text("on_it"))]),
        ("answer", vec![re(), ("did", Value::text("seen"))]),
        ("answer", vec![re(), text("Yes")]),
        ("withdraw", vec![re()]),
    ] {
        let map = members(&given);
        let body = write(kind, map.clone()).unwrap();
        assert_eq!(read(kind, &body), Ok(map), "{kind}");
        // A body is its own kind's alone, but that a request and an ask are both a text.
        for other in ["request", "ask", "answer", "withdraw"] {
            let alike = other == kind || (["request", "ask"].contains(&other) && ["request", "ask"].contains(&kind));
            assert_eq!(read(other, &body).is_ok(), alike, "{kind} read as {other}");
        }
    }
}

#[test]
fn an_item_holds_exactly_its_kinds_members_each_of_its_shape() {
    let did = |word: &str| ("did", Value::text(word));
    for (kind, given) in [
        ("request", vec![]),
        ("request", vec![text("Hi"), ("urgent", Value::Bool(true))]),
        ("request", vec![text("Hi"), re()]),
        ("request", vec![("text", Value::bytes(b"Hi"))]),
        ("ask", vec![("words", Value::text("Hi"))]),
        ("answer", vec![re()]),
        ("answer", vec![did("seen")]),
        ("answer", vec![re(), did("seen"), text("Yes")]),
        ("answer", vec![re(), did("")]),
        ("answer", vec![re(), did("On_it")]),
        ("answer", vec![re(), ("did", Value::Int(1))]),
        ("answer", vec![re(), ("windows", Value::Array(vec![]))]),
        ("answer", vec![("re", Value::bytes(&RE[..15])), text("Yes")]),
        ("withdraw", vec![("re", Value::bytes(&RE[..15]))]),
        ("withdraw", vec![("re", Value::bytes(&[0x1e; 17]))]),
        ("withdraw", vec![("re", Value::bytes(&[]))]),
        ("withdraw", vec![("re", Value::text("0123456789abcdef"))]),
        ("withdraw", vec![re(), text("Never mind")]),
    ] {
        let map = members(&given);
        assert_eq!(read(kind, &encoded(&map)), Err(Code::MalformedItemBody), "{kind} {map:?}");
        assert_eq!(write(kind, map), Err(Code::MalformedItemBody), "{kind}");
    }
}

#[test]
fn a_body_is_the_one_encoding_of_its_map() {
    let good = write("request", members(&[text("Hello")])).unwrap();
    assert_eq!(good, b"\xa1\x64text\x65Hello");
    let answer = write("answer", members(&[re(), text("Hi")])).unwrap();
    let (first, second) = answer.split_at(1).1.split_at(20);
    let bodies: [Vec<u8>; 9] = [
        [&good[..], b"\0"].concat(),
        good[..good.len() - 1].to_vec(),
        b"\xa1\x64text\x78\x05Hello".to_vec(),
        b"\xb8\x01\x64text\x65Hello".to_vec(),
        b"\xbf\x64text\x65Hello\xff".to_vec(),
        b"\xa2\x64text\x65Hello\x64text\x65Hello".to_vec(),
        b"\xa1\x64text\x65Hell\xff".to_vec(),
        b"\x65Hello".to_vec(),
        Vec::new(),
    ];
    for body in bodies {
        assert_eq!(read("request", &body), Err(Code::MalformedItemBody), "{body:x?}");
    }
    let swapped = [&answer[..1], second, first].concat();
    assert_eq!(read("answer", &swapped), Err(Code::MalformedItemBody));
}

#[test]
fn a_text_fills_the_body_and_no_more() {
    let words = |length: usize| "a".repeat(length);
    for (kind, given, longest) in [("request", vec![], 59_991), ("ask", vec![], 59_991), ("answer", vec![re()], 59_971)] {
        let of = |length: usize| members(&[given.clone(), vec![text(&words(length))]].concat());
        let body = write(kind, of(longest)).unwrap();
        assert_eq!(body.len(), BODY_LIMIT);
        assert_eq!(read(kind, &body), Ok(of(longest)));
        assert_eq!(write(kind, of(longest + 1)), Err(Code::TooLarge), "{kind}");
        assert_eq!(read(kind, &encoded(&of(longest + 1))), Err(Code::MalformedItemBody), "{kind}");
    }
    // The bound is on bytes, not characters: 19997 of three bytes each are 59991.
    assert!(taken(&"\u{d55c}".repeat(19_997)));
    assert_eq!(write("request", members(&[text(&["\u{d55c}".repeat(19_997), words(1)].concat())])), Err(Code::TooLarge));
}

#[test]
fn a_text_holds_no_refused_character_at_either_edge_of_its_range() {
    let within = |c: char| taken(&String::from_iter(['a', c, 'b']));
    for (low, high) in [('\0', '\u{9}'), ('\u{b}', '\u{1f}'), ('\u{7f}', '\u{9f}'), ('\u{2028}', '\u{202e}'), ('\u{2066}', '\u{2069}')] {
        for c in low..=high {
            assert!(!within(c), "U+{:04X}", u32::from(c));
        }
    }
    for c in ['\n', ' ', '~', '\u{a0}', '\u{ad}', '\u{61c}', '\u{200b}', '\u{200e}', '\u{200f}', '\u{2027}', '\u{202f}', '\u{2065}', '\u{206a}', '\u{feff}'] {
        assert!(within(c), "U+{:04X}", u32::from(c));
    }
}

#[test]
fn a_text_says_something() {
    for blank in
        ["", " ", "\n", " \n\u{a0}\u{1680}\u{2003}\u{202f}\u{205f}\u{3000}", "\u{200b}", "\u{ad}\u{200d}\u{2060}\u{feff}", " \u{200e}\n", "\u{e0001}\u{e007f}"]
    {
        assert!(!taken(blank), "{blank:?}");
    }
    for said in ["a", ".", " \n a", "\u{200b}a", "\u{1f44d}", "\u{301}"] {
        assert!(taken(said), "{said:?}");
    }
}

#[test]
fn letters_and_emoji_are_kept_as_they_are() {
    for kept in [
        "\u{d1a0}\u{c694}\u{c77c}",
        "\u{1f468}\u{200d}\u{1f469}\u{200d}\u{1f467}",
        "\u{2764}\u{fe0f}\u{200d}\u{1f525}",
        "\u{645}\u{6cc}\u{200c}\u{62e}\u{648}\u{627}\u{647}\u{645}",
        "\u{5de}\u{5d4} \u{5e9}\u{5dc}\u{5d5}\u{5de}\u{5da}?\u{200f}",
        "Zo\u{eb}\nq\u{301}",
    ] {
        assert_eq!(item_text(kept), kept);
        assert!(taken(kept), "{kept:?}");
    }
}

#[test]
fn a_writer_makes_its_text_ready_first_and_a_reader_takes_it_no_other_way() {
    for (typed, sent) in [
        ("one\r\ntwo\rthree\u{2028}four\u{2029}five\nsix", "one\ntwo\nthree\nfour\nfive\nsix"),
        ("a\r\r\n\n\rb", "a\n\n\n\nb"),
        ("a\tb", "a b"),
        ("Zoe\u{308}", "Zo\u{eb}"),
        ("\u{1112}\u{1161}\u{11ab}", "\u{d55c}"),
        ("a\u{302}\u{323}", "\u{1ead}"),
    ] {
        assert_eq!(item_text(typed), sent);
        assert_eq!(item_text(sent), sent, "making it twice changes nothing");
        assert!(!taken(typed), "{typed:?}");
    }
    // Nothing is taken out silently: what the writer doesn't change is refused to whoever wrote it.
    for refused in ["a\0b", "a\u{b}b", "a\u{85}b", "a\u{202e}b", "a\u{2066}b"] {
        assert_eq!(item_text(refused), refused);
        assert!(!taken(refused));
    }
}

#[test]
fn a_kind_is_refused_before_a_size_and_a_size_before_the_rest() {
    let long = "a".repeat(60_000);
    let both_wrong = members(&[text(&["\0", &long].concat()), ("more", Value::Int(1))]);
    for kind in ["hello", "ask_times", "hold", "", "Request"] {
        assert_eq!(write(kind, both_wrong.clone()), Err(Code::UnknownItemKind), "{kind}");
        assert_eq!(read(kind, &encoded(&both_wrong)), Err(Code::UnknownItemKind), "{kind}");
        assert_eq!(read(kind, b"\xff"), Err(Code::UnknownItemKind), "{kind}");
    }
    assert_eq!(write("request", both_wrong.clone()), Err(Code::TooLarge));
    // An opened item holds no body over the limit, so a reader has no code of its own for one.
    assert_eq!(read("request", &encoded(&both_wrong)), Err(Code::MalformedItemBody));
    // What the profile can't encode has no size.
    assert_eq!(write("request", members(&[text(&long), ("more", Value::Int(i64::MAX))])), Err(Code::MalformedItemBody));
}
