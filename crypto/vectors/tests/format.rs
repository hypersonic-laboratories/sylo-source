//! The loader accepts the format's value types and refuses every file that breaks a format rule.

use sylo_vectors::{Outcome, Problem, Value, Version, file_paths, parse, parse_parts};

/// Replace the first occurrence of one text with another, and say which problem the result must be refused for.
type Edit = (&'static str, &'static str, fn(&Problem) -> bool);

const VALID: &str = r#"{
  "$schema": "../vectors.schema.json",
  "spec": "sample",
  "version": "1.2",
  "cases": [
    {
      "id": "every-type",
      "description": "Inputs of every type",
      "operation": "do_it",
      "inputs": { "key": { "hex": "00ff" }, "nested": { "list": [0, -2, 9007199254740991, true, null, "x", { "hex": "" }] } },
      "expected": { "text": "\u00e9" }
    },
    { "id": "fails", "description": "A refusal", "operation": "do_it", "inputs": {}, "error": "bad_input" }
  ]
}"#;

#[test]
fn reads_every_value_type() {
    let file = parse(VALID, "sample", 1).unwrap();
    assert_eq!(file.version, Version { major: 1, minor: 2 });
    let [first, second] = file.cases.as_slice() else { panic!("expected two cases") };
    assert_eq!(first.inputs.bytes("key").unwrap(), [0x00, 0xff]);
    let list = first.inputs.object("nested").unwrap().array("list").unwrap();
    let expected = [0, -2, 9_007_199_254_740_991].map(Value::Integer).into_iter().chain([
        Value::Bool(true),
        Value::Null,
        Value::Text("x".to_owned()),
        Value::Bytes(Vec::new()),
    ]);
    assert!(list.iter().cloned().eq(expected));
    let Outcome::Expected(outputs) = &first.outcome else { panic!("expected outputs") };
    assert_eq!(outputs.text("text").unwrap(), "\u{e9}");
    assert_eq!(second.outcome, Outcome::Error("bad_input".to_owned()));
}

#[test]
fn field_accessors_name_the_problem() {
    let file = parse(VALID, "sample", 1).unwrap();
    let inputs = &file.cases[0].inputs;
    assert_eq!(inputs.text("key").unwrap_err().to_string(), "field `key` is bytes, not text");
    assert_eq!(inputs.bytes("absent").unwrap_err().to_string(), "field `absent` is missing");
}

#[test]
fn refuses_files_that_break_the_format() {
    let edits: [Edit; 20] = [
        (r#""spec": "sample""#, r#""spec": "other""#, |p| matches!(p, Problem::WrongSpec { .. })),
        (r#""spec": "sample""#, r#""spec": "Sample""#, |p| matches!(p, Problem::Malformed { .. })),
        (r#""version": "1.2""#, r#""version": "2.0""#, |p| matches!(p, Problem::WrongMajor { .. })),
        (r#""version": "1.2""#, r#""version": "1""#, |p| matches!(p, Problem::Malformed { .. })),
        (r#""version": "1.2""#, r#""version": "1.02""#, |p| matches!(p, Problem::Malformed { .. })),
        (r#""spec": "sample","#, r#""spec": "sample", "notes": "","#, |p| *p == Problem::Unknown),
        (r#""id": "fails""#, r#""id": "every-type""#, |p| *p == Problem::DuplicateId),
        (r#""id": "fails""#, r#""id": "Fails_1""#, |p| matches!(p, Problem::Malformed { .. })),
        (r#""description": "A refusal""#, r#""description": """#, |p| matches!(p, Problem::Malformed { .. })),
        (r#""operation": "do_it""#, r#""operation": "do-it""#, |p| matches!(p, Problem::Malformed { .. })),
        (r#""error": "bad_input""#, r#""error": "bad-input""#, |p| matches!(p, Problem::Malformed { .. })),
        (r#", "error": "bad_input""#, "", |p| *p == Problem::Outcome),
        (r#""error": "bad_input""#, r#""error": "bad_input", "expected": {}"#, |p| *p == Problem::Outcome),
        (r#""hex": "00ff""#, r#""hex": "00FF""#, |p| matches!(p, Problem::Malformed { .. })),
        (r#""hex": "00ff""#, r#""hex": "0ff""#, |p| matches!(p, Problem::Malformed { .. })),
        (r#"{ "hex": "" }"#, r#"{ "hex": 0 }"#, |p| matches!(p, Problem::WrongType { .. })),
        ("[0, -2", "[1.0, -2", |p| *p == Problem::NotSafeInteger),
        ("[0, -2", "[1e2, -2", |p| *p == Problem::NotSafeInteger),
        ("[0, -2", "[-0, -2", |p| *p == Problem::NotSafeInteger),
        ("9007199254740991", "9007199254740992", |p| *p == Problem::NotSafeInteger),
    ];
    for (from, to, is_expected) in edits {
        let json = VALID.replacen(from, to, 1);
        assert_ne!(json, VALID, "`{from}` isn't in the sample file");
        let error = parse(&json, "sample", 1).expect_err(to);
        assert!(is_expected(&error.problem), "`{from}` -> `{to}` gave {error}");
    }
}

#[test]
fn refuses_files_without_cases_json_or_well_formed_text() {
    let empty = parse(r#"{ "spec": "sample", "version": "1.0", "cases": [] }"#, "sample", 1).unwrap_err();
    assert_eq!(empty.problem, Problem::NoCases);
    let truncated = parse(VALID.strip_suffix('}').unwrap(), "sample", 1).unwrap_err();
    assert!(matches!(truncated.problem, Problem::NotJson { .. }));
    let lone_surrogate = VALID.replacen("\"x\"", &format!("\"{}ud800\"", char::from(92)), 1);
    assert!(matches!(parse(&lone_surrogate, "sample", 1).unwrap_err().problem, Problem::NotJson { .. }));
}

#[test]
fn joins_a_file_written_in_parts_in_order() {
    let second = VALID.replacen("every-type", "second-part", 1).replacen(r#""id": "fails""#, r#""id": "fails-too""#, 1);
    let file = parse_parts(&[VALID, &second], "sample", 1).unwrap();
    let ids: Vec<&str> = file.cases.iter().map(|case| case.id.as_str()).collect();
    assert_eq!(ids, ["every-type", "fails", "second-part", "fails-too"]);
    assert_eq!(parse_parts(&[VALID], "sample", 1).unwrap(), parse(VALID, "sample", 1).unwrap());
}

#[test]
fn refuses_parts_that_repeat_an_id_or_hold_another_version() {
    let (part, repeated) = parse_parts(&[VALID, VALID], "sample", 1).unwrap_err();
    assert_eq!((part, repeated.problem), (1, Problem::DuplicateId));
    let other = VALID.replacen("every-type", "second-part", 1).replacen(r#""id": "fails""#, r#""id": "fails-too""#, 1).replacen("1.2", "1.3", 1);
    let (part, version) = parse_parts(&[VALID, &other], "sample", 1).unwrap_err();
    assert_eq!((part, version.problem), (1, Problem::OtherVersion { part: 2 }));
    let broken = VALID.replacen(r#""spec": "sample""#, r#""spec": "other""#, 1);
    assert_eq!(parse_parts(&[VALID, &broken], "sample", 1).unwrap_err().0, 1);
    assert_eq!(parse_parts(&[], "sample", 1).unwrap_err().1.problem, Problem::NoCases);
}

#[test]
fn finds_every_part_of_a_file_on_disk() {
    let names = |spec: &str| -> Vec<String> {
        file_paths(spec, 1).iter().map(|path| path.file_name().and_then(|name| name.to_str()).unwrap_or_default().to_owned()).collect()
    };
    assert_eq!(names("base64url"), ["v1.vectors.json"]);
    assert_eq!(names("crypto-objects"), ["v1.vectors.json", "v1.part2.vectors.json", "v1.part3.vectors.json"]);
}
