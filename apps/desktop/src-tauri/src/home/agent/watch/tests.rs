//! The watch's take-in and move paths with a fake runtime on a loopback port and the backend's word a fake's, on both systems. The real runtime's are
//! `agent::windows`'s on-device tests, and a Mac's are the keeper's and `apps/home`'s.

use std::collections::VecDeque;
use std::io::{BufRead as _, BufReader, Read as _, Write as _};
use std::net::{Ipv4Addr, TcpListener};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use serde_json::{Value, json};

use super::super::Ended;
use super::{MIN_FREE, MOVING_IN, TAKEN_IN, Turn, device_written, import_move, in_a_move, start_again, take_in_keeper, take_in_turn, watch_tail};
use crate::hands::b64u;
use crate::hands::testing::TempDir;
use crate::home::Places;
use crate::home::keeper::Local;
use crate::home::keeper::device::Hosted;
use crate::home::keeper::tests::home as a_device;
use crate::home::logs::{Recorded, Sink};
use crate::home::move_in::{self, Moving, Stage};
use crate::home::operations::{Call, Operation};
use crate::home::supervise::Stop;
use crate::home::take_in::{self, Imported, MoveIn, Ready, Record, Signed, Step, Stored};

const STATEMENT: &str = "c3RhdGVtZW50";
const ID: &str = "aWQ";

/// A record as the take-in writes it, at `step`.
fn record_at(step: Step, moving: Option<MoveIn>) -> Record {
    let signed = Signed {
        statement: String::from(STATEMENT),
        exp: u64::MAX / 2,
        head: String::from("AQID"),
        seq: 1,
        id: b64u::encode(&[5; 32]),
        prev: b64u::encode(&[1; 32]),
    };
    Record {
        version: 1,
        account: b64u::encode(&[7; 32]),
        device: b64u::encode(&[3; 16]),
        tag: String::from("TakeInTagAbc"),
        environment: String::from("local"),
        backend: String::from("http://127.0.0.1:1"),
        step,
        at: 1,
        restored: false,
        signed: Some(signed),
        failed: None,
        moving,
    }
}

fn ready() -> MoveIn {
    let ready = Ready { statement: String::from(ID), manifest: String::from("bWFuaWZlc3Q"), storage: 3, activation: String::from("YWN0aXZhdGlvbg") };
    MoveIn { begun: Some(String::from(ID)), ready: Some(ready), ..MoveIn::default() }
}

fn home_with(name: &str, record: &Record) -> (TempDir, Places) {
    let dir = TempDir::new(name);
    let places = Places::under(dir.path());
    places.make().expect("the home's folders");
    take_in::write(&places.root().join(take_in::FILE), record).expect("written");
    (dir, places)
}

/// What the agent told the take-in's record of the import.
fn told(places: &Places) -> (Option<Imported>, Option<String>) {
    let record = take_in::read(&places.root().join(take_in::FILE)).expect("the record");
    let moving = record.moving.expect("the move's part");
    (moving.imported, moving.failed)
}

/// A runtime that answers each request with the next of `answers` and holds nothing open, and what it was asked, each request's body.
struct FakeRuntime {
    port: u16,
    bodies: Arc<Mutex<Vec<Value>>>,
    asked: Arc<AtomicUsize>,
    leaving: Arc<AtomicBool>,
}

impl Drop for FakeRuntime {
    fn drop(&mut self) {
        self.leaving.store(true, Ordering::SeqCst);
    }
}

impl FakeRuntime {
    fn answering(answers: &[(u16, &str)]) -> Self {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).expect("a port");
        listener.set_nonblocking(true).expect("not waiting");
        let port = listener.local_addr().expect("its address").port();
        let mut answers: VecDeque<(u16, String)> = answers.iter().map(|(status, body)| (*status, String::from(*body))).collect();
        let (bodies, asked, leaving) = (Arc::new(Mutex::new(Vec::new())), Arc::new(AtomicUsize::new(0)), Arc::new(AtomicBool::new(false)));
        let (kept, counted, gone) = (Arc::clone(&bodies), Arc::clone(&asked), Arc::clone(&leaving));
        std::thread::spawn(move || {
            while !gone.load(Ordering::SeqCst) {
                let Ok((stream, _)) = listener.accept() else {
                    std::thread::sleep(Duration::from_millis(2));
                    continue;
                };
                stream.set_nonblocking(false).expect("waiting");
                stream.set_read_timeout(Some(Duration::from_secs(10))).expect("a wait");
                let mut reader = BufReader::new(stream);
                let (mut line, mut length) = (String::new(), 0_usize);
                while reader.read_line(&mut line).is_ok_and(|read| read > 2) {
                    if let Some(said) = line.to_ascii_lowercase().strip_prefix("content-length:") {
                        length = said.trim().parse().expect("a length");
                    }
                    line.clear();
                }
                let mut body = vec![0_u8; length];
                reader.read_exact(&mut body).expect("its body");
                kept.lock().unwrap_or_else(PoisonError::into_inner).push(serde_json::from_slice(&body).expect("json"));
                counted.fetch_add(1, Ordering::SeqCst);
                let (status, said) = answers.pop_front().unwrap_or((500, String::from("{}")));
                let answer =
                    format!("HTTP/1.1 {status} Said\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{said}", said.len());
                let _ = reader.into_inner().write_all(answer.as_bytes());
            }
        });
        Self { port, bodies, asked, leaving }
    }

    fn local(&self, places: &Places) -> Local {
        let local = Local::new(places.root()).expect("a secret");
        local.set_port(self.port);
        local
    }

    fn steps(&self) -> Vec<String> {
        self.bodies.lock().unwrap_or_else(PoisonError::into_inner).iter().map(|body| String::from(body["step"].as_str().expect("a step"))).collect()
    }
}

const ROOMY: Option<u64> = Some(MIN_FREE * 4);

#[test]
fn the_package_is_taken_in_then_the_backend_copied_and_the_record_told() {
    let (_dir, places) = home_with("watch-import", &record_at(Step::Importing, Some(ready())));
    let runtime = FakeRuntime::answering(&[(200, r#"{"package":"pkg","storage":3,"parts":2}"#), (200, r#"{"records":7,"blobs":2,"bytes":100}"#)]);
    let log = Recorded::default();
    import_move(&places, &runtime.local(&places), &[7; 32], ROOMY, &log);
    assert_eq!(runtime.steps(), ["import", "sweep"]);
    let bodies = runtime.bodies.lock().unwrap_or_else(PoisonError::into_inner).clone();
    let account = b64u::encode(&[7; 32]);
    assert_eq!(bodies[0], json!({"account": account, "step": "import", "statement": STATEMENT, "manifest": "bWFuaWZlc3Q", "activation": "YWN0aXZhdGlvbg"}));
    assert_eq!(bodies[1], json!({"account": account, "step": "sweep"}), "and the rule's body has nothing else");
    assert_eq!(told(&places), (Some(Imported { package: String::from("pkg"), records: 7, blobs: 2 }), None));
    assert_eq!(log.lines(), ["home.agent.imported records=7 blobs=2"]);
}

#[test]
fn a_runtime_out_of_reach_is_asked_again_with_nothing_told() {
    for answers in [&[(503, r#"{"error":"unavailable"}"#)][..], &[(200, r#"{"package":"pkg"}"#), (503, r#"{"error":"unavailable"}"#)][..]] {
        let (_dir, places) = home_with("watch-import-later", &record_at(Step::Importing, Some(ready())));
        let runtime = FakeRuntime::answering(answers);
        import_move(&places, &runtime.local(&places), &[7; 32], ROOMY, &Recorded::default());
        assert_eq!(told(&places), (None, None), "{answers:?}");
        assert_eq!(runtime.asked.load(Ordering::SeqCst), answers.len());
    }
    let (_dir, places) = home_with("watch-import-gone", &record_at(Step::Importing, Some(ready())));
    let local = Local::new(places.root()).expect("a secret");
    import_move(&places, &local, &[7; 32], ROOMY, &Recorded::default());
    assert_eq!(told(&places), (None, None), "no port: no runtime listens yet");
}

#[test]
fn a_refusal_is_told_with_its_code_at_either_step() {
    for (answers, code, line) in [
        (&[(409, r#"{"error":"refused"}"#)][..], "refused", "home.agent.import_refused step=1 code=6"),
        (&[(409, r#"{"error":"already_issued"}"#)][..], "already_issued", "home.agent.import_refused step=1 code=8"),
        (&[(400, "")][..], "failed", "home.agent.import_refused step=1 code=12"),
        (&[(409, r#"{"error":"bad_signature"}"#)][..], "bad_signature", "home.agent.import_refused step=1 code=0"),
        (&[(200, r#"{"package":"pkg"}"#), (409, r#"{"error":"not_moving"}"#)][..], "not_moving", "home.agent.import_refused step=2 code=7"),
    ] {
        let (_dir, places) = home_with("watch-import-refused", &record_at(Step::Importing, Some(ready())));
        let runtime = FakeRuntime::answering(answers);
        let log = Recorded::default();
        import_move(&places, &runtime.local(&places), &[7; 32], ROOMY, &log);
        assert_eq!(told(&places), (None, Some(String::from(code))));
        assert_eq!(log.lines(), [line], "{code}");
    }
}

/// The runtime's own storage failing under the import is told apart from a package at fault, in the record and in the log's code.
#[test]
fn a_store_that_fails_under_the_import_is_told_as_the_computers_and_not_the_packages() {
    for (status, code, line) in [
        (507, "disk_full", "home.agent.import_refused step=1 code=1"),
        (409, "storage_failed", "home.agent.import_refused step=1 code=2"),
        (409, "invalid_object", "home.agent.import_refused step=1 code=3"),
    ] {
        let (_dir, places) = home_with("watch-import-store", &record_at(Step::Importing, Some(ready())));
        let body = format!(r#"{{"error":"{code}"}}"#);
        let runtime = FakeRuntime::answering(&[(status, body.as_str())]);
        let log = Recorded::default();
        import_move(&places, &runtime.local(&places), &[7; 32], ROOMY, &log);
        assert_eq!(told(&places), (None, Some(String::from(code))));
        assert_eq!(log.lines(), [line]);
    }
}

/// Rule 36's line, which the runtime has no way to read, as the agent reads it: the page has words for the code, and the runtime isn't asked.
#[test]
fn a_store_with_under_a_gigabyte_free_refuses_the_import_with_nothing_asked() {
    let (_dir, places) = home_with("watch-import-full", &record_at(Step::Importing, Some(ready())));
    let runtime = FakeRuntime::answering(&[]);
    let log = Recorded::default();
    import_move(&places, &runtime.local(&places), &[7; 32], Some(MIN_FREE - 1), &log);
    assert_eq!(runtime.asked.load(Ordering::SeqCst), 0);
    assert_eq!(told(&places), (None, Some(String::from("disk_full"))));
    assert_eq!(log.lines(), ["home.agent.import_refused step=1 code=1"]);
    for free in [Some(MIN_FREE), None] {
        let (_dir, places) = home_with("watch-import-room", &record_at(Step::Importing, Some(ready())));
        let runtime = FakeRuntime::answering(&[(503, "{}")]);
        import_move(&places, &runtime.local(&places), &[7; 32], free, &Recorded::default());
        assert_eq!(runtime.asked.load(Ordering::SeqCst), 1, "{free:?}: exactly the line, or a system that won't say, goes on");
    }
}

/// The number the runtime's store is held to, read where the spec says it.
#[test]
fn the_line_a_store_is_held_to_is_the_specs() {
    let spec = include_str!("../../../../../../../docs/specs/home/v1.md");
    assert!(spec.contains(&format!("A write that would leave less than {MIN_FREE} bytes (1 GB) free")), "rule 36");
}

#[test]
fn a_record_with_nothing_to_take_in_asks_nothing() {
    for record in [
        record_at(Step::Begin, Some(MoveIn::default())),
        record_at(Step::Importing, None),
        record_at(Step::Importing, Some(MoveIn { imported: Some(Imported { package: String::from("p"), records: 0, blobs: 0 }), ..ready() })),
        record_at(Step::Importing, Some(MoveIn { failed: Some(String::from("refused")), ..ready() })),
        record_at(Step::Commit, Some(ready())),
    ] {
        let (_dir, places) = home_with("watch-import-nothing", &record);
        let runtime = FakeRuntime::answering(&[]);
        import_move(&places, &runtime.local(&places), &[7; 32], ROOMY, &Recorded::default());
        assert_eq!(runtime.asked.load(Ordering::SeqCst), 0, "{:?}", record.step);
    }
}

fn says(answer: Stored) -> impl Fn(&Record) -> Result<Stored, take_in::Stop> {
    move |_| Ok(answer)
}

/// The window quit: nothing but the backend's word that it holds the head, a fake's here, finishes the take-in.
#[test]
fn a_take_in_finishes_only_once_its_head_is_stored() {
    let (_dir, places) = home_with("watch-commit", &record_at(Step::Commit, None));
    for answer in [Stored::NotYet, Stored::Other] {
        assert_eq!(take_in_turn(&places, &says(answer), None), Turn::Nothing, "{answer:?}");
    }
    assert_eq!(take_in_turn(&places, &|_| Err(take_in::Stop::Offline), None), Turn::Nothing, "the backend can't be asked");
    assert!(!places.device().exists());
    assert_eq!(take_in_turn(&places, &says(Stored::Yes), None), Turn::StartAgain(TAKEN_IN));
    let hosted = Hosted::read(&places.device()).expect("device.json");
    assert_eq!((hosted.pin.0, hosted.pin.1), (1, [5; 32]));
    assert!(!places.root().join(take_in::FILE).exists());
    assert_eq!(take_in_turn(&places, &says(Stored::Yes), None), Turn::Nothing, "nothing more to do");
}

#[test]
fn a_device_record_this_start_didnt_read_ends_it_to_start_again_and_one_it_read_doesnt() {
    let (_dir, places) = home_with("watch-device", &record_at(Step::Commit, None));
    assert!(!device_written(&places, None), "none");
    assert_eq!(take_in_turn(&places, &says(Stored::Yes), None), Turn::StartAgain(TAKEN_IN));
    assert!(device_written(&places, None), "the window's, written since this start");
    let hosted = Hosted::read(&places.device()).expect("device.json");
    assert!(!device_written(&places, Some(&hosted)), "the one it read at its start");
    let (stop, ended, log) = (Stop::default(), Ended::default(), Recorded::default());
    start_again(TAKEN_IN, &stop, &ended, &log);
    assert!(stop.requested() && ended.taken_in.load(Ordering::SeqCst));
    assert_eq!(log.lines(), ["home.agent.taken_in"]);
}

/// The move's record as the window writes it before it waits for the import: at its import, under the take-in's statement.
fn importing_record(places: &Places, stage: Stage, statement: &str) {
    let moving = Moving { stage, ..Moving::begun("acc", "dev", statement, ID, u64::MAX / 2, 1) };
    move_in::write(&places.moving(), &moving).expect("written");
}

#[test]
fn the_cloud_package_ready_ends_a_start_with_no_keeper_of_it_and_is_taken_in_by_the_one_that_has() {
    let (_dir, places) = home_with("watch-importing", &record_at(Step::Importing, Some(ready())));
    importing_record(&places, Stage::Import, STATEMENT);
    assert_eq!(take_in_turn(&places, &says(Stored::NotYet), None), Turn::StartAgain(MOVING_IN), "no keeper of the take-in");
    assert_eq!(take_in_turn(&places, &says(Stored::NotYet), Some(STATEMENT)), Turn::Import);
    assert_eq!(MOVING_IN, "home.agent.moving_in");
    // The watch looks at this every turn, however long it has been up, as it costs no question of the backend.
    let asks_nobody = |_: &Record| -> Result<Stored, take_in::Stop> { panic!("no head to read back") };
    assert_eq!(take_in_turn(&places, &asks_nobody, None), Turn::StartAgain(MOVING_IN));
}

/// A take-in signed again finds an agent whose keeper still carries the statement before: every host request of its would go up under that.
#[test]
fn a_package_under_another_statement_ends_the_start_whose_keeper_is_under_the_last_one() {
    let (_dir, places) = home_with("watch-resigned", &record_at(Step::Importing, Some(ready())));
    importing_record(&places, Stage::Import, STATEMENT);
    assert_eq!(take_in_turn(&places, &says(Stored::NotYet), Some("YW5vdGhlcg")), Turn::StartAgain(MOVING_IN));
}

/// A window closed between the take-in's record at its import and the move's: a start again would find no keeper and end again, every few seconds, for good.
#[test]
fn a_start_again_waits_for_the_moves_record_at_its_import_under_the_take_ins_statement() {
    let (_dir, places) = home_with("watch-no-move-record", &record_at(Step::Importing, Some(ready())));
    let log = Arc::new(Recorded::default()) as Arc<dyn Sink>;
    assert_eq!(take_in_turn(&places, &says(Stored::NotYet), None), Turn::Nothing, "no move's record");
    assert!(take_in_keeper("example.watch", &places, &log).is_none(), "which is why a start again would keep nothing");
    for (stage, statement) in [(Stage::Ended, STATEMENT), (Stage::Tail, STATEMENT), (Stage::Import, "YW5vdGhlcg")] {
        importing_record(&places, stage, statement);
        assert_eq!(take_in_turn(&places, &says(Stored::NotYet), None), Turn::Nothing, "{stage:?} {statement}");
        assert_eq!(take_in_turn(&places, &says(Stored::NotYet), Some("YW5vdGhlcg")), Turn::Nothing, "{stage:?} {statement}");
    }
    importing_record(&places, Stage::Import, STATEMENT);
    assert_eq!(take_in_turn(&places, &says(Stored::NotYet), None), Turn::StartAgain(MOVING_IN), "the window wrote it again");
}

#[test]
fn before_the_package_is_ready_there_is_nothing_to_do() {
    for record in [record_at(Step::Moving, None), record_at(Step::Begin, Some(MoveIn::default())), record_at(Step::Importing, None)] {
        let (_dir, places) = home_with("watch-before", &record);
        assert_eq!(take_in_turn(&places, &says(Stored::Yes), Some(STATEMENT)), Turn::Nothing, "{:?}", record.step);
    }
}

fn moving_at(stage: Stage, settled: bool) -> Moving {
    Moving { stage, settled, ..Moving::begun("acc", "dev", STATEMENT, ID, u64::MAX / 2, 1) }
}

/// One turn of `watch_tail`, and how many times it said the move is settled.
fn tail_turn(places: &Places, runtime: &FakeRuntime, log: &Recorded) -> usize {
    let before = moved_in(log);
    watch_tail(places, &runtime.local(places), &[7; 32], log);
    moved_in(log) - before
}

fn moved_in(log: &Recorded) -> usize {
    log.lines().iter().filter(|line| *line == "home.agent.moved_in").count()
}

#[test]
fn the_tail_taken_marks_the_move_done_and_its_end_settles_it_once() {
    let dir = TempDir::new("watch-tail");
    let places = Places::under(dir.path());
    places.make().expect("the home's folders");
    move_in::write(&places.moving(), &moving_at(Stage::Tail, false)).expect("written");
    let runtime =
        FakeRuntime::answering(&[(200, r#"{"move":"imported"}"#), (200, r#"{"move":"taken"}"#), (200, r#"{"move":"taken"}"#), (200, r#"{"move":"done"}"#)]);
    let log = Recorded::default();
    assert_eq!(tail_turn(&places, &runtime, &log), 0);
    assert_eq!(move_in::read(&places.moving()).map(|moving| moving.stage), Some(Stage::Tail), "not yet");
    assert_eq!(tail_turn(&places, &runtime, &log), 0);
    assert_eq!(move_in::read(&places.moving()).map(|moving| moving.stage), Some(Stage::Done), "no key is released for it again");
    assert_eq!(log.lines(), ["home.agent.tail_taken"]);
    assert_eq!(tail_turn(&places, &runtime, &log), 0, "still working, as the runtime said");
    assert_eq!(log.lines(), ["home.agent.tail_taken"]);
    assert_eq!(tail_turn(&places, &runtime, &log), 1, "done");
    let record = move_in::read(&places.moving()).expect("the record");
    assert!(record.settled, "the record keeps that it settled");
    assert_eq!(log.lines(), ["home.agent.tail_taken", "home.agent.moved_in"]);
    let asked = runtime.asked.load(Ordering::SeqCst);
    assert_eq!(tail_turn(&places, &runtime, &log), 0, "a later turn or start settles it no second time");
    assert_eq!(runtime.asked.load(Ordering::SeqCst), asked, "nor wakes the runtime to ask where it stands");
    let body = runtime.bodies.lock().unwrap_or_else(PoisonError::into_inner)[0].clone();
    assert_eq!(body, json!({"account": b64u::encode(&[7; 32]), "step": "state"}));
}

/// Another agent, or a later turn, settled it first while this one waited on the runtime: the record's own word, read under its lock, decides, so it is settled
/// once.
#[test]
fn a_move_settled_while_the_runtime_answered_is_not_settled_again() {
    let dir = TempDir::new("watch-tail-twice");
    let places = Places::under(dir.path());
    places.make().expect("the home's folders");
    move_in::write(&places.moving(), &moving_at(Stage::Done, false)).expect("written");
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).expect("a port");
    let port = listener.local_addr().expect("its address").port();
    let path = places.moving();
    let runtime = std::thread::spawn(move || {
        let (stream, _) = listener.accept().expect("the request");
        let mut reader = BufReader::new(stream);
        let (mut line, mut length) = (String::new(), 0_usize);
        while reader.read_line(&mut line).is_ok_and(|read| read > 2) {
            if let Some(said) = line.to_ascii_lowercase().strip_prefix("content-length:") {
                length = said.trim().parse().expect("a length");
            }
            line.clear();
        }
        reader.read_exact(&mut vec![0_u8; length]).expect("its body");
        move_in::write(&path, &moving_at(Stage::Done, true)).expect("settled meanwhile");
        let said = r#"{"move":"done"}"#;
        let answer = format!("HTTP/1.1 200 OK\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{said}", said.len());
        reader.into_inner().write_all(answer.as_bytes()).expect("answered");
    });
    let local = Local::new(places.root()).expect("a secret");
    local.set_port(port);
    let log = Recorded::default();
    watch_tail(&places, &local, &[7; 32], &log);
    runtime.join().expect("the runtime");
    assert!(log.lines().is_empty(), "{:?}", log.lines());
}

#[test]
fn a_runtime_that_is_done_at_once_is_done_with_the_tail_too() {
    let dir = TempDir::new("watch-tail-done");
    let places = Places::under(dir.path());
    places.make().expect("the home's folders");
    move_in::write(&places.moving(), &moving_at(Stage::Tail, false)).expect("written");
    let runtime = FakeRuntime::answering(&[(200, r#"{"move":"done"}"#)]);
    assert_eq!(tail_turn(&places, &runtime, &Recorded::default()), 1);
    let record = move_in::read(&places.moving()).expect("the record");
    assert_eq!((record.stage, record.settled), (Stage::Done, true));
}

#[test]
fn no_tail_to_watch_asks_the_runtime_nothing_and_an_answer_that_doesnt_read_changes_nothing() {
    for moving in [Some(moving_at(Stage::Import, false)), Some(moving_at(Stage::Ended, false)), Some(moving_at(Stage::Done, true)), None] {
        let dir = TempDir::new("watch-tail-none");
        let places = Places::under(dir.path());
        places.make().expect("the home's folders");
        if let Some(moving) = &moving {
            move_in::write(&places.moving(), moving).expect("written");
        }
        let runtime = FakeRuntime::answering(&[]);
        assert_eq!(tail_turn(&places, &runtime, &Recorded::default()), 0);
        assert_eq!(runtime.asked.load(Ordering::SeqCst), 0, "{moving:?}");
    }
    for (status, body) in [(503, r#"{"error":"unavailable"}"#), (200, "nonsense"), (200, r#"{"move":"none"}"#)] {
        let dir = TempDir::new("watch-tail-odd");
        let places = Places::under(dir.path());
        places.make().expect("the home's folders");
        move_in::write(&places.moving(), &moving_at(Stage::Tail, false)).expect("written");
        let runtime = FakeRuntime::answering(&[(status, body)]);
        assert_eq!(tail_turn(&places, &runtime, &Recorded::default()), 0);
        assert_eq!(move_in::read(&places.moving()), Some(moving_at(Stage::Tail, false)), "{body}");
    }
}

/// A move's keys asked of `keeper` with an activation that doesn't read: `not_moving` from a keeper with no move, as it never gets as far as reading that.
fn asks_of_keeper(keeper: &crate::home::keeper::Keeper) -> u16 {
    let body = json!({ "activation": "AQID", "for": "tail" }).to_string();
    keeper.answer(Operation::Move, &Call { method: "POST", target: "/move", headers: &[], body: body.as_bytes() }).status
}

#[test]
fn only_a_move_at_its_tail_keeps_the_homes_keeper_under_its_record() {
    for (moving, under) in [
        (Some(moving_at(Stage::Tail, false)), true),
        (Some(moving_at(Stage::Import, false)), false),
        (Some(moving_at(Stage::Done, false)), false),
        (Some(moving_at(Stage::Ended, false)), false),
        (None, false),
    ] {
        let dir = TempDir::new("watch-in-a-move");
        let places = Places::under(dir.path());
        places.make().expect("the home's folders");
        if let Some(moving) = &moving {
            move_in::write(&places.moving(), moving).expect("written");
        }
        let keeper = in_a_move(a_device("watch-in-a-move-device").keeper, &places);
        assert_eq!(asks_of_keeper(&keeper), if under { 400 } else { 409 }, "{moving:?}");
    }
}

#[test]
fn a_take_ins_keeper_comes_up_only_from_a_record_ready_to_take_in_and_a_move_at_its_import() {
    let log: Arc<dyn Sink> = Arc::new(Recorded::default());
    let identifier = "example.home-watch-keeper";
    let record = record_at(Step::Importing, Some(ready()));
    let (_dir, places) = home_with("watch-keeper", &record);
    assert!(take_in_keeper(identifier, &places, &log).is_none(), "no move's record yet: the window writes it, a moment after the step");
    move_in::write(&places.moving(), &moving_at(Stage::Import, false)).expect("written");
    let kept = take_in_keeper(identifier, &places, &log).expect("the keeper");
    assert_eq!((kept.account, kept.taking_in.as_deref()), ([7; 32], Some(STATEMENT)));
    assert!(places.move_keeper().is_dir(), "its storage apart from the home's");
    assert!(crate::home::private::look(&places.move_keeper()).expect("there").private);
    for stage in [Stage::Tail, Stage::Done, Stage::Ended] {
        move_in::write(&places.moving(), &moving_at(stage, false)).expect("written");
        assert!(take_in_keeper(identifier, &places, &log).is_none(), "{stage:?}");
    }
    let other = Moving { statement: String::from("YW5vdGhlcg"), ..moving_at(Stage::Import, false) };
    move_in::write(&places.moving(), &other).expect("written");
    assert!(take_in_keeper(identifier, &places, &log).is_none(), "another statement's move");
    let (_dir, places) = home_with("watch-keeper-none", &record_at(Step::Begin, Some(MoveIn::default())));
    move_in::write(&places.moving(), &moving_at(Stage::Import, false)).expect("written");
    assert!(take_in_keeper(identifier, &places, &log).is_none(), "a record with no package ready");
    let (_dir, places) = home_with("watch-keeper-done", &record_at(Step::Importing, Some(MoveIn { failed: Some(String::from("refused")), ..ready() })));
    move_in::write(&places.moving(), &moving_at(Stage::Import, false)).expect("written");
    assert!(take_in_keeper(identifier, &places, &log).is_none(), "one that answered already");
}
