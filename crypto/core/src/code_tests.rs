//! A coding program's step beyond its vectors (crypto objects spec, rules 225 and 226): each step takes its own members and no other's, and
//! each member holds to its bounds.

use alloc::vec;
use alloc::vec::Vec;

use crate::cbor::{Map, Value};
use crate::error::Code;
use crate::make;
use crate::object::{self, ObjectType};

fn base(step: &str, members: &[(&str, Value)]) -> Map {
    let mut map = Map::new()
        .with("kind", Value::text("code"))
        .unwrap()
        .with("account", Value::bytes(&[3; 32]))
        .unwrap()
        .with("run", Value::text("run_code_1"))
        .unwrap()
        .with("idem", Value::bytes(&[7; 16]))
        .unwrap()
        .with("connection", Value::text("host-1"))
        .unwrap()
        .with("step", Value::text(step))
        .unwrap()
        .with("program", Value::text("claude-code"))
        .unwrap()
        .with("folder", Value::text("~/Developer/app"))
        .unwrap();
    for (name, value) in members {
        map = map.without(&[name]);
        map.insert(name, value.clone()).unwrap();
    }
    map
}

fn allow(changes: &[(&str, Value)]) -> Map {
    let mut members = vec![
        ("target", Value::text("r0123456789abcdef")),
        ("request", Value::bytes(&[9; 16])),
        ("tool", Value::text("Bash")),
        ("input", Value::text("{\"command\":\"ls\"}")),
        ("hash", Value::bytes(&[5; 32])),
    ];
    members.extend_from_slice(changes);
    base("allow", &members)
}

fn encoded(map: &Map) -> Result<Vec<u8>, Code> {
    make::encode_object(ObjectType::Action, map)
}

fn text_of(len: usize) -> Value {
    Value::text(&"a".repeat(len))
}

#[test]
fn each_step_takes_its_own_members() {
    let send = base("send", &[("target", Value::text("r0123456789abcdef")), ("text", Value::text("Add tests."))]);
    let start = base("start", &[("text", Value::text("Fix it.")), ("mode", Value::text("acceptEdits")), ("model", Value::text("opus"))]);
    let bare = base("start", &[("text", Value::text("Fix it.")), ("mode", Value::text("default"))]);
    for map in [allow(&[]), send, start, bare] {
        let bytes = encoded(&map).unwrap();
        assert!(object::decode(ObjectType::Action, &bytes).is_ok());
    }
}

#[test]
fn a_member_another_step_has_is_invalid() {
    let wrong: [Map; 7] = [
        allow(&[("text", Value::text("x"))]),
        allow(&[("mode", Value::text("default"))]),
        base("send", &[("target", Value::text("r0123456789abcdef")), ("text", Value::text("x")), ("tool", Value::text("Bash"))]),
        base("send", &[("text", Value::text("x"))]),
        base("start", &[("text", Value::text("x")), ("mode", Value::text("default")), ("target", Value::text("r0123456789abcdef"))]),
        base("start", &[("text", Value::text("x"))]),
        base("stop", &[]),
    ];
    for map in wrong {
        assert_eq!(encoded(&map).err(), Some(Code::InvalidObject));
    }
    let missing = allow(&[]).without(&["hash"]);
    assert_eq!(encoded(&missing).err(), Some(Code::InvalidObject));
}

#[test]
fn members_hold_to_their_bounds() {
    assert!(encoded(&allow(&[("input", text_of(8000))])).is_ok());
    assert!(encoded(&allow(&[("tool", text_of(64))])).is_ok());
    assert!(encoded(&base("send", &[("target", Value::text("r0123456789abcdef")), ("text", text_of(12_000))])).is_ok());
    let refused: Vec<Map> = vec![
        allow(&[("input", text_of(8001))]),
        allow(&[("input", Value::text(""))]),
        allow(&[("tool", text_of(65))]),
        allow(&[("tool", Value::text(""))]),
        allow(&[("target", text_of(65))]),
        allow(&[("request", Value::bytes(&[9; 15]))]),
        allow(&[("hash", Value::bytes(&[5; 31]))]),
        allow(&[("folder", Value::text(""))]),
        allow(&[("folder", text_of(1025))]),
        allow(&[("program", Value::text("codex"))]),
        base("send", &[("target", Value::text("r0123456789abcdef")), ("text", text_of(12_001))]),
        base("start", &[("text", Value::text("x")), ("mode", Value::text("plan"))]),
        base("start", &[("text", Value::text("x")), ("mode", Value::text("default")), ("model", Value::text("gpt"))]),
    ];
    for map in refused {
        assert_eq!(encoded(&map).err(), Some(Code::InvalidObject));
    }
}
