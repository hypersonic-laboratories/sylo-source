//! The take-in end to end: its state machine with a fake computer, person and backend (a kill at every step, a second account, the sheet, the
//! commit), then its native side with a real crypto core, a development build's software keys and a fake backend.

use std::cell::{Cell, RefCell};
use std::fs;
use std::panic::{AssertUnwindSafe, catch_unwind};

use serde_json::json;

use super::{
    Answered, Cancel, Ended, FILE, Imported, Newest, Record, STEPS, Signed, Step, Steps, Stop, Stored, Wanted, Watched, cancel, finish, importable, imported,
    lives_here, read, run, shown, watch, wipe,
};
use crate::hands::b64u;
use crate::hands::testing::TempDir;
use crate::home::keeper::device::Hosted;
use crate::home::keeper::write_private;
use crate::home::move_in::{self, Stage};
use crate::home::{Places, private};

const ACCOUNT: [u8; 32] = [7; 32];
const DEVICE: [u8; 16] = [3; 16];
const GENESIS: [u8; 32] = [1; 32];
const T0: u64 = 1_790_000_000_000;

fn wanted() -> Wanted {
    Wanted {
        account: ACCOUNT,
        device: DEVICE,
        tag: String::from("TakeInTagAbc"),
        environment: String::from("local"),
        backend: String::from("http://127.0.0.1:1"),
        heads: vec![b"genesis".to_vec()],
        answered: None,
    }
}

/// A head the fake backend holds, and the home it names.
type Held = (Vec<u8>, Option<[u8; 16]>);

/// The fake Mac, person and backend. `kill_at` makes the n-th call of any step (the clock's among them, which every write of the record asks)
/// end the run as a kill would; `held` is the chain the backend holds after the genesis, each head with the home it names.
struct Fake<'a> {
    places: &'a Places,
    calls: RefCell<Vec<&'static str>>,
    count: Cell<u32>,
    kill_at: Cell<Option<u32>>,
    consent: RefCell<Result<(), Stop>>,
    space: RefCell<Result<(), Stop>>,
    empty: Cell<bool>,
    held: RefCell<Vec<Held>>,
    signed: Cell<u8>,
    clock: Cell<u64>,
    offline: Cell<bool>,
    /// What the agent says of the cloud's package: taken in, or refused with a code.
    imports: RefCell<Result<Imported, Stop>>,
    /// The agent reads the head back and finishes the take-in while the window's own read of it fails.
    agent_first: Cell<bool>,
}

impl<'a> Fake<'a> {
    fn new(places: &'a Places) -> Self {
        Self {
            places,
            calls: RefCell::default(),
            count: Cell::new(0),
            kill_at: Cell::new(None),
            consent: RefCell::new(Ok(())),
            space: RefCell::new(Ok(())),
            empty: Cell::new(true),
            held: RefCell::default(),
            signed: Cell::new(0),
            clock: Cell::new(T0),
            offline: Cell::new(false),
            imports: RefCell::new(Ok(Imported { package: String::from("pkg"), records: 3, blobs: 1 })),
            agent_first: Cell::new(false),
        }
    }

    fn call(&self, name: &'static str) {
        // The invariant: `device.json` exists only once the backend holds a head naming this device as the home.
        if Hosted::read(&self.places.device()).is_ok_and(|hosted| hosted.device == DEVICE) {
            assert!(self.held.borrow().iter().any(|(_, home)| *home == Some(DEVICE)), "device.json before the head was stored");
        }
        self.calls.borrow_mut().push(name);
        self.count.set(self.count.get() + 1);
        assert!(self.kill_at.get() != Some(self.count.get()), "killed at {name}");
    }

    fn called(&self, name: &str) -> usize {
        self.calls.borrow().iter().filter(|called| **called == name).count()
    }

    /// The page posts the head the take-in answered with, as its device posts any head: the backend takes it only at the next seq.
    fn post(&self, head: &[u8]) {
        let seq = read(&self.places.root().join(FILE)).and_then(|record| record.signed).map_or(0, |signed| signed.seq);
        let mut held = self.held.borrow_mut();
        if usize::try_from(seq).is_ok_and(|seq| seq == held.len() + 1) {
            held.push((head.to_vec(), Some(DEVICE)));
        }
    }

    /// Another device's head lands first, naming `home`.
    fn other(&self, head: &[u8], home: Option<[u8; 16]>) {
        self.held.borrow_mut().push((head.to_vec(), home));
    }

    /// The head the take-in posted, once the backend holds it.
    fn posted(&self) -> Option<Vec<u8>> {
        self.held.borrow().iter().find(|(_, home)| *home == Some(DEVICE)).map(|(head, _)| head.clone())
    }
}

fn id_of(head: &[u8]) -> [u8; 32] {
    let mut id = [0; 32];
    id[..head.len().min(32)].copy_from_slice(&head[..head.len().min(32)]);
    id[31] = 0xAA;
    id
}

impl Steps for Fake<'_> {
    fn space(&self) -> Result<(), Stop> {
        self.call("space");
        *self.space.borrow()
    }

    fn consent(&self) -> Result<(), Stop> {
        self.call("consent");
        *self.consent.borrow()
    }

    fn sign(&self, wanted: &Wanted, heads: &[Vec<u8>]) -> Result<Signed, Stop> {
        self.call("sign");
        self.signed.set(self.signed.get() + 1);
        let head = vec![self.signed.get(); 8];
        let prev = if heads.len() > 1 { heads.last().map_or(GENESIS, |last| id_of(last)) } else { GENESIS };
        assert_eq!(wanted.device, DEVICE);
        Ok(Signed {
            statement: b64u::encode(&[self.signed.get(); 4]),
            exp: self.clock.get() + 29 * 60_000,
            head: b64u::encode(&head),
            seq: u32::try_from(heads.len()).expect("a few heads"),
            id: b64u::encode(&id_of(&head)),
            prev: b64u::encode(&prev),
        })
    }

    fn newest(&self, _record: &Record) -> Result<Newest, Stop> {
        self.call("newest");
        if self.offline.get() {
            return Err(Stop::Offline);
        }
        let held = self.held.borrow();
        let mut heads = vec![b"genesis".to_vec()];
        heads.extend(held.iter().map(|(head, _)| head.clone()));
        Ok(match held.last() {
            Some((head, home)) => Newest { seq: u32::try_from(held.len()).expect("a few"), head: id_of(head), home: *home, heads },
            None => Newest { seq: 0, head: GENESIS, home: None, heads },
        })
    }

    fn empty(&self, _record: &Record) -> Result<bool, Stop> {
        self.call("empty");
        Ok(self.empty.get())
    }

    fn stored(&self, record: &Record) -> Result<Stored, Stop> {
        self.call("stored");
        if self.offline.get() {
            return Err(Stop::Offline);
        }
        if self.agent_first.replace(false) {
            finish(self.places, record).expect("the agent's finish");
            return Err(Stop::Offline);
        }
        let signed = record.signed.as_ref().expect("signed");
        let ours = b64u::decode(&signed.head).expect("bytes");
        let at = usize::try_from(signed.seq).expect("a seq") - 1;
        Ok(match self.held.borrow().get(at) {
            Some((head, _)) if *head == ours => Stored::Yes,
            Some(_) => Stored::Other,
            None => Stored::NotYet,
        })
    }

    fn keys_here(&self, hosted: &Hosted) -> bool {
        hosted.device == DEVICE
    }

    fn move_id(&self, signed: &Signed) -> Result<String, Stop> {
        Ok(format!("id-{}", signed.statement))
    }

    fn import(&self, _record: &Record) -> Result<Imported, Stop> {
        self.call("import");
        self.imports.borrow().clone()
    }

    fn showing(&self, _step: &'static str) {}

    fn now(&self) -> u64 {
        self.call("now");
        self.clock.get()
    }
}

/// Runs the take-in as the window's page does: each `commit` answer posted, each `begin` sent to the cloud, which answers `ready`, and
/// asked again, until it is home or stops.
fn take_in(places: &Places, fake: &Fake<'_>) -> Ended {
    let mut answered = None;
    for _ in 0..12 {
        match run(places, &Wanted { answered: answered.take(), ..wanted() }, fake) {
            Ended::Commit(head) => fake.post(&head),
            Ended::Begin { .. } => answered = Some(ready()),
            ended => return ended,
        }
    }
    panic!("the take-in never ended")
}

/// The cloud's `home_move` `ready`, as the page hands it back.
fn ready() -> Answered {
    Answered::Ready { manifest: String::from("bWFuaWZlc3Q"), storage: 3, activation: String::from("YWN0aXZhdGlvbg") }
}

fn device_record(places: &Places) -> Hosted {
    Hosted::read(&places.device()).expect("device.json")
}

/// A Mac whose own leave is past its head keeps its folder until the cloud's word that it took that leave's package whole: a take-in of the same account then
/// is refused `putting_back`, never answered home (the Sylo is the cloud's) and never run over that copy; one whose leave record can't be read the same.
/// A leave before its head is still this Mac's home.
#[test]
fn a_take_in_waits_while_this_macs_leave_keeps_its_copy() {
    use crate::home::leave;
    let dir = TempDir::new("take-in-leaving");
    let places = Places::under(dir.path());
    let fake = Fake::new(&places);
    let Ended::Commit(head) = run(&places, &wanted(), &fake) else { panic!("no commit") };
    fake.post(&head);
    assert_eq!(run(&places, &wanted(), &fake), Ended::Home);
    let leaving = places.root().join(leave::FILE);
    let mut record = leave::Record::new(ACCOUNT, DEVICE, "TakeInTagAbc", T0);
    record.package = Some(b64u::encode(&[5; 16]));
    for step in [leave::Step::Keys, leave::Step::Commit] {
        record.step = step;
        leave::write(&leaving, &record).expect("written");
        assert_eq!(run(&places, &wanted(), &fake), Ended::Home, "{step:?}: still this Mac's home");
    }
    for step in [leave::Step::Left, leave::Step::Wipe] {
        record.step = step;
        leave::write(&leaving, &record).expect("written");
        assert_eq!(run(&places, &wanted(), &fake), Ended::Stopped(Stop::Refused("putting_back")), "{step:?}");
        assert_eq!(leave::read(&leaving).map(|kept| kept.step), Some(step), "{step:?}: the leave is left as it is");
        assert!(places.device().exists() && !places.root().join(FILE).exists(), "{step:?}: nothing of a take-in made");
    }
    write_private(&leaving, b"{ not a record").expect("written");
    assert_eq!(run(&places, &wanted(), &fake), Ended::Stopped(Stop::Refused("putting_back")), "a record that can't be read");
    std::fs::remove_file(&leaving).expect("removed");
    assert_eq!(run(&places, &wanted(), &fake), Ended::Home, "no leave: home");
}

#[test]
fn a_new_persons_take_in_runs_every_step_in_order_and_writes_device_json_last() {
    let dir = TempDir::new("take-in-new");
    let places = Places::under(dir.path());
    let fake = Fake::new(&places);
    let first = run(&places, &wanted(), &fake);
    let Ended::Commit(head) = first else { panic!("{first:?}") };
    assert!(!places.device().exists(), "nothing written before the head is stored");
    assert_eq!(read(&places.root().join(FILE)).expect("the record").step, Step::Commit);
    let steps: Vec<&str> = fake.calls.borrow().iter().copied().filter(|call| *call != "now").collect();
    assert_eq!(steps, ["space", "consent", "sign", "newest", "empty", "stored"]);
    fake.post(&head);
    assert_eq!(run(&places, &wanted(), &fake), Ended::Home);
    let hosted = device_record(&places);
    assert_eq!((hosted.account, hosted.device, hosted.pin), (ACCOUNT, DEVICE, (1, id_of(&head))));
    assert!(private::look(&places.device()).expect("there").private, "the person's alone");
    assert!(!places.root().join(FILE).exists(), "the record goes once device.json is written");
    assert_eq!(run(&places, &wanted(), &fake), Ended::Home, "asked again, it is home");
    assert_eq!(fake.called("consent"), 1);
}

#[test]
fn a_kill_at_any_step_resumes_and_device_json_is_never_written_before_the_head_is_stored() {
    // Every call of a whole take-in is a place a kill can come: the clock's call marks each write of the record.
    let total = {
        let dir = TempDir::new("take-in-count");
        let places = Places::under(dir.path());
        let fake = Fake::new(&places);
        assert_eq!(take_in(&places, &fake), Ended::Home);
        fake.count.get()
    };
    for kill in 1..=total {
        let dir = TempDir::new("take-in-kill");
        let places = Places::under(dir.path());
        let fake = Fake::new(&places);
        fake.kill_at.set(Some(kill));
        let killed = catch_unwind(AssertUnwindSafe(|| take_in(&places, &fake)));
        assert!(killed.is_err(), "the kill at {kill} came");
        fake.kill_at.set(None);
        assert_eq!(take_in(&places, &fake), Ended::Home, "resumed after the kill at {kill}");
        let posted = fake.posted().expect("the head stored");
        assert_eq!(device_record(&places).pin, (1, id_of(&posted)), "the head the backend holds, after the kill at {kill}");
        assert!(!places.root().join(FILE).exists());
        assert!(fake.called("consent") <= 2 && fake.called("sign") <= 2, "a kill costs one sheet at most, at {kill}");
    }
}

#[test]
fn the_agent_finishes_a_take_in_whose_head_is_stored_even_without_the_window() {
    let dir = TempDir::new("take-in-agent");
    let places = Places::under(dir.path());
    let fake = Fake::new(&places);
    let Ended::Commit(head) = run(&places, &wanted(), &fake) else { panic!("no commit") };
    let stored = |record: &Record| fake.stored(record);
    assert_eq!(watch(&places, &stored), Watched::Waiting, "the head isn't stored yet");
    assert!(!places.device().exists());
    // The page posted it, and the window was quit before it asked again.
    fake.post(&head);
    assert_eq!(watch(&places, &stored), Watched::Finished);
    assert_eq!(device_record(&places).pin, (1, id_of(&head)));
    assert_eq!(watch(&places, &stored), Watched::None, "nothing more to do");
    assert_eq!(run(&places, &wanted(), &fake), Ended::Home);
}

#[test]
fn a_second_account_is_refused_and_its_home_or_take_in_left_as_it_is() {
    let dir = TempDir::new("take-in-second");
    let places = Places::under(dir.path());
    let fake = Fake::new(&places);
    assert_eq!(take_in(&places, &fake), Ended::Home);
    let other = Wanted { account: [9; 32], ..wanted() };
    assert_eq!(run(&places, &other, &fake), Ended::Stopped(Stop::Refused("other_account")));
    assert_eq!(device_record(&places).account, ACCOUNT, "this Mac's home is left as it is");

    // A take-in under way for one account refuses another's, and keeps its own record as it was.
    let dir = TempDir::new("take-in-second-running");
    let places = Places::under(dir.path());
    let fake = Fake::new(&places);
    assert!(matches!(run(&places, &wanted(), &fake), Ended::Commit(_)));
    let before = fs::read(places.root().join(FILE)).expect("the record");
    assert_eq!(run(&places, &other, &fake), Ended::Stopped(Stop::Refused("other_account")));
    assert_eq!(fs::read(places.root().join(FILE)).expect("the record"), before);
    // The same account from another device of this Mac is another take-in too.
    let elsewhere = Wanted { device: [4; 16], tag: String::from("OtherTagAbcd"), ..wanted() };
    assert_eq!(run(&places, &elsewhere, &fake), Ended::Stopped(Stop::Refused("other_account")));
}

#[test]
fn nothing_signs_without_the_sheets_yes_in_the_same_run() {
    for refusal in [Stop::Declined, Stop::Throttled, Stop::Busy] {
        let dir = TempDir::new("take-in-sheet");
        let places = Places::under(dir.path());
        let fake = Fake::new(&places);
        *fake.consent.borrow_mut() = Err(refusal);
        assert_eq!(run(&places, &wanted(), &fake), Ended::Stopped(refusal));
        assert_eq!(fake.called("sign"), 0, "no signature without the sheet's yes");
        assert_eq!(run(&places, &wanted(), &fake), Ended::Stopped(refusal), "asked again, the sheet is asked again");
        assert_eq!(fake.called("sign"), 0);
        let record = read(&places.root().join(FILE)).expect("the record");
        assert_eq!((record.step, record.signed.is_none(), record.failed.as_deref()), (Step::Keys, true, Some(refusal.code())));
        assert!(!places.device().exists());
    }
}

#[test]
fn a_sylo_with_history_moves_in_begun_by_the_page_taken_in_by_the_agent_and_committed_by_the_head() {
    let dir = TempDir::new("take-in-history");
    let places = Places::under(dir.path());
    let fake = Fake::new(&places);
    fake.empty.set(false);
    let Ended::Begin { statement, abort } = run(&places, &wanted(), &fake) else { panic!("no begin") };
    assert_eq!(abort, None);
    assert_eq!(read(&places.root().join(FILE)).expect("the record").step, Step::Begin);
    assert!(!places.moving().exists(), "no move's record before the cloud's package is ready");
    // Asked again with no answer (the page restarted), the same statement is begun again: the cloud answers its move's state.
    assert_eq!(run(&places, &wanted(), &fake), Ended::Begin { statement: statement.clone(), abort: None });
    assert_eq!(fake.called("sign"), 1);
    let Ended::Commit(head) = run(&places, &Wanted { answered: Some(ready()), ..wanted() }, &fake) else { panic!("no commit") };
    let moving = move_in::read(&places.moving()).expect("the move's record");
    assert_eq!((moving.stage, moving.statement.as_str(), moving.id.clone()), (Stage::Import, statement.as_str(), format!("id-{statement}")));
    let record = read(&places.root().join(FILE)).expect("the record");
    assert_eq!(record.moving.and_then(|moving| moving.imported).map(|imported| imported.records), Some(3));
    assert!(!places.device().exists(), "nothing written before the head is stored");
    fake.post(&head);
    assert_eq!(run(&places, &wanted(), &fake), Ended::Home);
    assert_eq!(move_in::read(&places.moving()).map(|moving| moving.stage), Some(Stage::Tail), "the tail is the home's keeper's once the head is stored");
    let steps: Vec<&str> = fake.calls.borrow().iter().copied().filter(|call| *call != "now").collect();
    assert_eq!(steps, ["space", "consent", "sign", "newest", "empty", "import", "stored", "stored"]);
}

#[test]
fn a_move_in_killed_at_any_step_resumes_and_writes_nothing_of_the_home_before_the_head() {
    let total = {
        let dir = TempDir::new("move-in-count");
        let places = Places::under(dir.path());
        let fake = Fake::new(&places);
        fake.empty.set(false);
        assert_eq!(take_in(&places, &fake), Ended::Home);
        fake.count.get()
    };
    for kill in 1..=total {
        let dir = TempDir::new("move-in-kill");
        let places = Places::under(dir.path());
        let fake = Fake::new(&places);
        fake.empty.set(false);
        fake.kill_at.set(Some(kill));
        let killed = catch_unwind(AssertUnwindSafe(|| take_in(&places, &fake)));
        assert!(killed.is_err(), "the kill at {kill} came");
        fake.kill_at.set(None);
        assert_eq!(take_in(&places, &fake), Ended::Home, "resumed after the kill at {kill}");
        assert_eq!(move_in::read(&places.moving()).map(|moving| moving.stage), Some(Stage::Tail), "after the kill at {kill}");
        assert!(fake.called("sign") <= 2, "a kill costs one signature at most, at {kill}");
    }
}

/// An export the cloud couldn't go on with ended the move with its code: beginning again would only ask the person again, for the same end.
#[test]
fn a_move_the_cloud_ended_for_its_export_stops_with_why_and_one_it_ended_for_time_begins_again() {
    let dir = TempDir::new("move-in-export-ended");
    let places = Places::under(dir.path());
    let fake = Fake::new(&places);
    fake.empty.set(false);
    let Ended::Begin { statement: first, .. } = run(&places, &wanted(), &fake) else { panic!("no begin") };
    let ended = |code: &str| run(&places, &Wanted { answered: Some(Answered::Aborted(Some(String::from(code)))), ..wanted() }, &fake);
    assert_eq!(ended("quota_exceeded"), Ended::Stopped(Stop::Refused("storage")), "more than the plan's storage");
    for code in ["no_session", "unavailable", "invalid_object"] {
        assert_eq!(ended(code), Ended::Stopped(Stop::Failed("export")), "{code}");
    }
    assert_eq!(fake.called("sign"), 1, "nothing signed again for any of them");
    let Ended::Begin { statement: second, .. } = ended("timeout") else { panic!("no begin") };
    assert_ne!(first, second, "time's end begins again under a new statement");
}

#[test]
fn the_clouds_refusals_and_ends_sign_again_or_stop_and_the_page_ends_an_older_move_first() {
    let dir = TempDir::new("move-in-answers");
    let places = Places::under(dir.path());
    let fake = Fake::new(&places);
    fake.empty.set(false);
    let Ended::Begin { statement: first, .. } = run(&places, &wanted(), &fake) else { panic!("no begin") };
    // The cloud's move ended by its own time: nothing moved, and a new statement begins it again, with nothing to end first.
    let Ended::Begin { statement: second, abort } = run(&places, &Wanted { answered: Some(Answered::Aborted(None)), ..wanted() }, &fake) else {
        panic!("no begin")
    };
    assert_ne!(first, second);
    assert_eq!(abort, None);
    // A statement past its time at the cloud is signed again too.
    let Ended::Begin { statement: third, .. } = run(&places, &Wanted { answered: Some(Answered::Refused(String::from("expired"))), ..wanted() }, &fake) else {
        panic!("no begin")
    };
    assert_ne!(third, second);
    // Another statement's move under way, which this Mac doesn't know: refused, until it ends.
    assert_eq!(run(&places, &Wanted { answered: Some(Answered::Refused(String::from("moving"))), ..wanted() }, &fake), Ended::Stopped(Stop::Refused("moving")));
    assert_eq!(
        run(&places, &Wanted { answered: Some(Answered::Refused(String::from("already_home"))), ..wanted() }, &fake),
        Ended::Stopped(Stop::Refused("elsewhere"))
    );
    // The cloud still puts back what a move back brought, or keeps what it set aside: nothing moves until it is done.
    assert_eq!(
        run(&places, &Wanted { answered: Some(Answered::Refused(String::from("putting_back"))), ..wanted() }, &fake),
        Ended::Stopped(Stop::Refused("putting_back"))
    );
    // A statement near its end is signed again, and the page ends the cloud's move under the one before.
    let Ended::Begin { statement: fourth, .. } = run(&places, &wanted(), &fake) else { panic!("no begin") };
    fake.clock.set(fake.clock.get() + 28 * 60_000);
    let Ended::Begin { statement: fifth, abort } = run(&places, &wanted(), &fake) else { panic!("no begin") };
    assert_ne!(fifth, fourth);
    assert_eq!(abort, Some(format!("id-{fourth}")));
}

#[test]
fn a_package_the_agent_refuses_ends_the_move_and_the_page_aborts_it_at_the_cloud() {
    let dir = TempDir::new("move-in-refused");
    let places = Places::under(dir.path());
    let fake = Fake::new(&places);
    fake.empty.set(false);
    let Ended::Begin { statement, .. } = run(&places, &wanted(), &fake) else { panic!("no begin") };
    *fake.imports.borrow_mut() = Err(Stop::Refused("newer"));
    let stopped = run(&places, &Wanted { answered: Some(ready()), ..wanted() }, &fake);
    assert_eq!(stopped, Ended::StoppedMoving { stop: Stop::Refused("newer"), abort: format!("id-{statement}") });
    assert_eq!(move_in::read(&places.moving()).map(|moving| moving.stage), Some(Stage::Ended), "no key for it any more");
    assert!(!places.device().exists());
}

#[test]
fn the_agent_takes_the_package_in_only_while_the_take_in_waits_for_it() {
    let dir = TempDir::new("move-in-agent");
    let places = Places::under(dir.path());
    let fake = Fake::new(&places);
    fake.empty.set(false);
    let Ended::Begin { statement, .. } = run(&places, &wanted(), &fake) else { panic!("no begin") };
    let stored = |record: &Record| fake.stored(record);
    assert_eq!(watch(&places, &stored), Watched::Waiting, "nothing to take in before the cloud's package is ready");
    // The window wrote the cloud's answer and waits for the agent.
    let mut record = read(&places.root().join(FILE)).expect("the record");
    let mut moving = record.moving.clone().expect("moving");
    moving.ready = Some(super::Ready { statement: format!("id-{statement}"), manifest: String::from("m"), storage: 3, activation: String::from("a") });
    record.moving = Some(moving);
    record.step = Step::Importing;
    super::write(&places.root().join(FILE), &record).expect("written");
    assert_eq!(watch(&places, &stored), Watched::Importing);
    assert_eq!(importable(&record).map(|(sent, _)| sent), Some(statement.clone()));
    // Another statement's import is no answer to this one.
    imported(&places, "id-other", Ok(Imported { package: String::from("p"), records: 0, blobs: 0 }), T0).expect("written");
    assert_eq!(watch(&places, &stored), Watched::Importing);
    imported(&places, &format!("id-{statement}"), Err(String::from("refused")), T0).expect("written");
    assert_eq!(watch(&places, &stored), Watched::Waiting, "once it answered, nothing more to take in");
}

#[test]
fn a_cancel_during_a_move_ends_it_and_tells_the_page_which_to_abort() {
    let dir = TempDir::new("move-in-cancel");
    let places = Places::under(dir.path());
    let fake = Fake::new(&places);
    fake.empty.set(false);
    let Ended::Begin { statement, .. } = run(&places, &wanted(), &fake) else { panic!("no begin") };
    let stored = |record: &Record| fake.stored(record);
    *fake.imports.borrow_mut() = Err(Stop::Failed("import"));
    let _ = run(&places, &Wanted { answered: Some(ready()), ..wanted() }, &fake);
    let held = move_in::Moving::begun("a", "d", &statement, &format!("id-{statement}"), T0 + 600_000, T0);
    move_in::write(&places.moving(), &held).expect("written");
    assert_eq!(cancel(&places, &stored), Cancel::Cancelled { restored: false, abort: Some(format!("id-{statement}")) });
    assert_eq!(move_in::read(&places.moving()).map(|moving| moving.stage), Some(Stage::Ended));
    wipe(&places, false);
    assert!(!places.moving().exists());
}

/// The cloud's move ended with its statement, whatever the window was doing meanwhile: nothing is taken in under it, its record is ended, and it begins again.
#[test]
fn a_statement_past_its_end_at_the_import_takes_nothing_in_and_begins_again() {
    let dir = TempDir::new("move-in-late-import");
    let places = Places::under(dir.path());
    let fake = Fake::new(&places);
    fake.empty.set(false);
    let Ended::Begin { statement, .. } = run(&places, &wanted(), &fake) else { panic!("no begin") };
    let id = format!("id-{statement}");
    let mut record = read(&places.root().join(FILE)).expect("the record");
    let ready = super::Ready { statement: id.clone(), manifest: String::from("m"), storage: 3, activation: String::from("a") };
    record.moving = Some(super::MoveIn { ready: Some(ready), ..record.moving.clone().expect("moving") });
    record.step = Step::Importing;
    super::write(&places.root().join(FILE), &record).expect("written");
    move_in::write(&places.moving(), &move_in::Moving::begun("a", "d", &statement, &id, T0 + 29 * 60_000, T0)).expect("written");
    fake.clock.set(T0 + 31 * 60_000);
    let Ended::Begin { statement: new, abort } = run(&places, &wanted(), &fake) else { panic!("no begin") };
    assert_ne!(new, statement);
    assert_eq!(abort, Some(id), "the page ends the cloud's move under the old one first");
    assert_eq!(fake.called("import"), 0);
    assert_eq!(move_in::read(&places.moving()).map(|moving| moving.stage), Some(Stage::Ended));
}

/// A record an earlier build's refusal left: the statements signed and kept at `Begin`, its reason `has_history`, no move's part, and nothing stored. The next
/// run takes it up from there, with a new statement once that one is past its end, and the sheet and the signature come again only then.
#[test]
fn a_record_stopped_at_begin_by_an_earlier_build_resumes_and_signs_again_only_once_its_statement_is_too_old() {
    let stopped_at_begin = |places: &Places, fake: &Fake<'_>| {
        let Ended::Begin { statement, .. } = run(places, &wanted(), fake) else { panic!("no begin") };
        let mut record = read(&places.root().join(FILE)).expect("the record");
        record.failed = Some(String::from("has_history"));
        record.moving = None;
        super::write(&places.root().join(FILE), &record).expect("written");
        statement
    };
    let dir = TempDir::new("take-in-old-begin");
    let places = Places::under(dir.path());
    let fake = Fake::new(&places);
    fake.empty.set(false);
    let statement = stopped_at_begin(&places, &fake);
    assert_eq!(shown(&places, None, false, &|_| true)["code"], json!("has_history"), "as the page finds it");
    assert_eq!(run(&places, &wanted(), &fake), Ended::Begin { statement, abort: None }, "still good: the same statement, with nothing asked");
    assert_eq!((fake.called("consent"), fake.called("sign")), (1, 1));
    let record = read(&places.root().join(FILE)).expect("the record");
    assert_eq!((record.step, record.failed), (Step::Begin, None), "its reason gone with the run that took it up");
    assert_eq!(take_in(&places, &fake), Ended::Home, "and it goes on to the end");

    let dir = TempDir::new("take-in-old-begin-past");
    let places = Places::under(dir.path());
    let fake = Fake::new(&places);
    fake.empty.set(false);
    let old = stopped_at_begin(&places, &fake);
    fake.clock.set(T0 + 2 * 3_600_000);
    let Ended::Begin { statement: new, abort } = run(&places, &wanted(), &fake) else { panic!("no begin") };
    assert_ne!(new, old, "a statement past its `exp` is signed again");
    assert_eq!(abort, None, "no cloud's move began under the old one, so none is ended");
    assert_eq!((fake.called("consent"), fake.called("sign")), (2, 2), "with the sheet and the check of the person, which that takes");
    assert_eq!(take_in(&places, &fake), Ended::Home);
}

/// An agent nobody started: nothing is asked or signed, `home_status` says why it stopped, and the same take-in goes on once one is there.
#[test]
fn a_take_in_that_finds_no_agent_stops_saying_so_and_resumes_at_its_space() {
    let dir = TempDir::new("take-in-no-agent");
    let places = Places::under(dir.path());
    let fake = Fake::new(&places);
    *fake.space.borrow_mut() = Err(Stop::Failed("no_agent"));
    assert_eq!(run(&places, &wanted(), &fake), Ended::Stopped(Stop::Failed("no_agent")));
    assert_eq!((fake.called("consent"), fake.called("sign")), (0, 0));
    assert_eq!(shown(&places, None, false, &|_| true), json!({"state": "failed", "step": "space", "done": [], "code": "no_agent"}));
    *fake.space.borrow_mut() = Ok(());
    assert!(matches!(run(&places, &wanted(), &fake), Ended::Commit(_)), "the person started it, and pressed Try again");
    assert_eq!((fake.called("space"), fake.called("consent"), fake.called("sign")), (2, 1, 1));
}

#[test]
fn a_sylo_that_lives_elsewhere_is_refused_with_nothing_changed() {
    let dir = TempDir::new("take-in-elsewhere");
    let places = Places::under(dir.path());
    let fake = Fake::new(&places);
    fake.other(b"another Mac's", Some([5; 16]));
    assert_eq!(take_in(&places, &fake), Ended::Stopped(Stop::Refused("elsewhere")));
    assert!(!places.device().exists());
}

#[test]
fn another_devices_change_first_is_signed_over_again_once() {
    let dir = TempDir::new("take-in-conflict");
    let places = Places::under(dir.path());
    let fake = Fake::new(&places);
    let Ended::Commit(first) = run(&places, &wanted(), &fake) else { panic!("no commit") };
    // Another device's head (a device added, no home) lands at the seq before the page posts: the page's post is refused.
    fake.other(b"a device added", None);
    fake.post(&first);
    let again = run(&places, &wanted(), &fake);
    let Ended::Commit(head) = again else { panic!("{again:?}") };
    assert_eq!((fake.called("consent"), fake.called("sign")), (2, 2), "one sheet for the run that signs again");
    let record = read(&places.root().join(FILE)).expect("the record");
    assert_eq!(record.signed.as_ref().map(|signed| (signed.seq, signed.prev.clone())), Some((2, b64u::encode(&id_of(b"a device added")))));
    fake.post(&head);
    assert_eq!(run(&places, &wanted(), &fake), Ended::Home);
    assert_eq!(device_record(&places).pin, (2, id_of(&head)));
    // A run that has to sign again more than its share stops rather than ask the person again and again.
    let dir = TempDir::new("take-in-conflicts");
    let places = Places::under(dir.path());
    let fake = Fake::new(&places);
    let Ended::Commit(_) = run(&places, &wanted(), &fake) else { panic!("no commit") };
    fake.other(b"one", None);
    let Ended::Commit(_) = run(&places, &wanted(), &fake) else { panic!("no commit") };
    fake.other(b"two", None);
    assert!(matches!(run(&places, &wanted(), &fake), Ended::Commit(_)), "a new run signs again once more");
}

#[test]
fn a_statement_past_its_end_is_signed_again_before_the_head_goes_up() {
    let dir = TempDir::new("take-in-late");
    let places = Places::under(dir.path());
    let fake = Fake::new(&places);
    let Ended::Commit(first) = run(&places, &wanted(), &fake) else { panic!("no commit") };
    fake.clock.set(T0 + 31 * 60_000);
    let Ended::Commit(second) = run(&places, &wanted(), &fake) else { panic!("no commit") };
    assert_ne!(first, second, "a new head under a new statement");
    fake.post(&second);
    assert_eq!(run(&places, &wanted(), &fake), Ended::Home);
}

#[test]
fn a_time_machine_copy_of_this_accounts_home_is_taken_in_place() {
    let dir = TempDir::new("take-in-restored");
    let places = Places::under(dir.path());
    places.make().expect("made");
    fs::write(places.objects().join("object.sqlite"), b"sealed rows").expect("a storage");
    // The old Mac's record: this account, another device whose keys aren't here.
    let old = json!({"account": b64u::encode(&ACCOUNT), "device": b64u::encode(&[8; 16]), "tag": "OldMacTagAbc", "environment": "local",
        "backend": "http://127.0.0.1:1", "pin": {"seq": 1, "head": b64u::encode(&[2; 32])}});
    write_private(&places.device(), old.to_string().as_bytes()).expect("the old record");
    fs::write(places.root().join("keeper.json"), b"{}").expect("the old keeper's");
    let fake = Fake::new(&places);
    fake.empty.set(false);
    assert_eq!(take_in(&places, &fake), Ended::Home, "the restored storage is the Sylo's own: nothing to refuse");
    assert_eq!(fake.called("empty"), 0);
    assert_eq!(device_record(&places).device, DEVICE, "this Mac's device now");
    assert!(!places.root().join("keeper.json").exists(), "the old keeper's record went");
    assert_eq!(fs::read(places.objects().join("object.sqlite")).expect("kept"), b"sealed rows");

    // Another account's copy is refused and left exactly as it is.
    let dir = TempDir::new("take-in-restored-other");
    let places = Places::under(dir.path());
    places.make().expect("made");
    fs::write(places.objects().join("object.sqlite"), b"theirs").expect("a storage");
    let theirs = old.to_string().replace(&b64u::encode(&ACCOUNT), &b64u::encode(&[9; 32]));
    write_private(&places.device(), theirs.as_bytes()).expect("their record");
    let fake = Fake::new(&places);
    assert_eq!(run(&places, &wanted(), &fake), Ended::Stopped(Stop::Refused("other_account")));
    assert_eq!(fs::read(places.objects().join("object.sqlite")).expect("left"), b"theirs");
    assert!(!places.root().join(FILE).exists());
}

#[test]
fn a_cancel_is_taken_until_the_head_is_stored_and_leaves_a_restored_storage() {
    let dir = TempDir::new("take-in-cancel");
    let places = Places::under(dir.path());
    let fake = Fake::new(&places);
    let stored = |record: &Record| fake.stored(record);
    assert_eq!(cancel(&places, &stored), Cancel::Nothing);
    let Ended::Commit(_) = run(&places, &wanted(), &fake) else { panic!("no commit") };
    fake.offline.set(true);
    assert_eq!(cancel(&places, &stored), Cancel::Offline, "whether it is stored can't be told");
    fake.offline.set(false);
    assert_eq!(cancel(&places, &stored), Cancel::Cancelled { restored: false, abort: None });
    assert!(!places.root().join(FILE).exists());
    wipe(&places, false);
    assert!(!places.objects().exists() && !places.runtime().exists());
    #[cfg(windows)]
    assert!(!places.temp().exists());

    let dir = TempDir::new("take-in-cancel-late");
    let places = Places::under(dir.path());
    let fake = Fake::new(&places);
    let Ended::Commit(head2) = run(&places, &wanted(), &fake) else { panic!("no commit") };
    fake.post(&head2);
    let stored = |record: &Record| fake.stored(record);
    assert_eq!(cancel(&places, &stored), Cancel::Committed, "too late once the head is stored");
    assert!(places.root().join(FILE).exists());
    assert_eq!(take_in(&places, &fake), Ended::Home);
    assert_eq!(cancel(&places, &stored), Cancel::Committed);

    // A restored storage stays when its take-in is cancelled.
    let dir = TempDir::new("take-in-cancel-restored");
    let places = Places::under(dir.path());
    places.make().expect("made");
    fs::write(places.objects().join("object.sqlite"), b"sealed rows").expect("a storage");
    wipe(&places, true);
    assert_eq!(fs::read(places.objects().join("object.sqlite")).expect("kept"), b"sealed rows");
}

#[test]
fn home_status_says_where_the_take_in_stands() {
    let dir = TempDir::new("take-in-shown");
    let places = Places::under(dir.path());
    let here = |hosted: &Hosted| hosted.device == DEVICE;
    assert_eq!(shown(&places, None, false, &here), json!({"state": "none", "done": []}));
    let fake = Fake::new(&places);
    *fake.consent.borrow_mut() = Err(Stop::Declined);
    let _ = run(&places, &wanted(), &fake);
    assert_eq!(shown(&places, None, false, &here), json!({"state": "failed", "step": "keys", "done": ["space"], "code": "declined"}));
    assert_eq!(shown(&places, Some("keys"), false, &here), json!({"state": "preparing", "step": "keys", "done": ["space"]}), "a run under way");
    *fake.consent.borrow_mut() = Ok(());
    let Ended::Commit(head) = run(&places, &wanted(), &fake) else { panic!("no commit") };
    assert_eq!(shown(&places, None, false, &here), json!({"state": "moving", "step": "moving", "done": ["space", "keys"]}));
    assert_eq!(shown(&places, Some("checking"), false, &here), json!({"state": "moving", "step": "checking", "done": ["space", "keys", "moving"]}));
    fake.post(&head);
    assert_eq!(run(&places, &wanted(), &fake), Ended::Home);
    assert_eq!(shown(&places, None, false, &here), json!({"state": "home", "done": STEPS}));
    assert_eq!(shown(&places, None, true, &here), json!({"state": "failed", "code": "not_home", "done": STEPS}));
    assert_eq!(shown(&places, None, false, &|_| false), json!({"state": "none", "done": []}), "another Mac's record is no home here");
}

/// What the agent is registered again for at the window's start: a take-in that finished, as `home_status` calls it home, until the agent finds the account's
/// chain no longer names this computer, or a move back is under way, past its head or unreadable. A take-in under way and another computer's copy are none.
#[test]
fn a_sylo_lives_here_once_its_take_in_finished_and_not_once_its_chain_names_it_no_more_or_it_leaves() {
    use crate::home::leave;
    use crate::home::state::{self, Code, Runtime, State, Status};

    let dir = TempDir::new("take-in-lives-here");
    let places = Places::under(dir.path());
    let fake = Fake::new(&places);
    let here = |hosted: &Hosted| fake.keys_here(hosted);
    assert!(!lives_here(&places, &here), "nothing here");
    let Ended::Commit(head) = run(&places, &wanted(), &fake) else { panic!("no commit") };
    assert!(!lives_here(&places, &here), "a take-in waiting for its head");
    fake.post(&head);
    assert_eq!(run(&places, &wanted(), &fake), Ended::Home);
    assert!(lives_here(&places, &here), "a take-in that finished");
    assert_eq!(shown(&places, None, false, &here)["state"], json!("home"), "what home_status calls home");
    assert!(!lives_here(&places, &|_| false), "another computer's home, its keys not here");

    let ended = |code| State::new(1, Runtime { status: Status::Failed, restarts: 0, at: T0, version: None, code: Some(code) });
    state::write(&places.state(), &ended(Code::NotHome)).expect("written");
    assert!(!lives_here(&places, &here), "a home the account's chain no longer names");
    state::write(&places.state(), &ended(Code::NoComponent)).expect("written");
    assert!(lives_here(&places, &here), "a runtime that couldn't start is still this computer's to start");

    let leaving = places.root().join(leave::FILE);
    let mut record = leave::Record::new(ACCOUNT, DEVICE, "TakeInTagAbc", T0);
    for step in [leave::Step::Keys, leave::Step::Hold, leave::Step::Package, leave::Step::Commit, leave::Step::Left, leave::Step::Wipe] {
        record.step = step;
        leave::write(&leaving, &record).expect("written");
        assert!(!lives_here(&places, &here), "a move back at {step:?}");
    }
    write_private(&leaving, b"{ not a record").expect("written");
    assert!(!lives_here(&places, &here), "a move back whose record can't be read");
    fs::remove_file(&leaving).expect("removed");
    assert!(lives_here(&places, &here), "no move back");
}

#[test]
fn finish_refuses_a_record_with_nothing_signed() {
    let dir = TempDir::new("take-in-finish");
    let places = Places::under(dir.path());
    places.make().expect("made");
    let mut record = Record::new(&wanted(), false, T0);
    assert!(finish(&places, &record).is_err());
    assert!(!places.device().exists());
    record.signed =
        Some(Signed { statement: String::from("AQID"), exp: T0, head: String::from("AQID"), seq: 1, id: b64u::encode(&[5; 32]), prev: b64u::encode(&GENESIS) });
    finish(&places, &record).expect("finished");
    assert_eq!(device_record(&places).pin, (1, [5; 32]));
}

/// The window asks again the moment the page posted the head, and the agent, started again for the move a few seconds before, asks every two seconds: both
/// read the head back and finish at once, the move's lock lining them up for the same write. Neither may fail for the other having done it.
#[test]
fn the_window_and_the_agent_finishing_a_move_in_at_once_both_find_it_finished() {
    for round in 0..40 {
        let dir = TempDir::new("take-in-finish-both");
        let places = Places::under(dir.path());
        places.make().expect("made");
        let mut record = Record::new(&wanted(), false, T0);
        record.signed = Some(Signed {
            statement: String::from("AQID"),
            exp: T0,
            head: String::from("AQID"),
            seq: 1,
            id: b64u::encode(&[5; 32]),
            prev: b64u::encode(&GENESIS),
        });
        record.moving = Some(super::MoveIn::default());
        record.step = Step::Commit;
        super::write(&places.root().join(FILE), &record).expect("the record");
        move_in::write(&places.moving(), &move_in::Moving::begun("a", "d", "AQID", "id", T0 + 1, T0)).expect("the move's record");
        let start = std::sync::Barrier::new(2);
        let finished: Vec<std::io::Result<()>> = std::thread::scope(|scope| {
            let both: Vec<_> = (0..2)
                .map(|_| {
                    scope.spawn(|| {
                        start.wait();
                        finish(&places, &record)
                    })
                })
                .collect();
            both.into_iter().map(|one| one.join().expect("a finish")).collect()
        });
        for one in finished {
            assert!(one.is_ok(), "round {round}: {one:?}");
        }
        assert_eq!(device_record(&places).pin, (1, [5; 32]));
        assert_eq!(move_in::read(&places.moving()).map(|moving| moving.stage), Some(Stage::Tail));
        assert!(!places.root().join(FILE).exists());
        let left: Vec<String> = fs::read_dir(places.root()).expect("the folder").filter_map(|entry| entry.ok()?.file_name().into_string().ok()).collect();
        assert!(!left.iter().any(|name| name.ends_with(".new")), "round {round}: {left:?}");
    }
}

/// The agent read the head back and finished the take-in while the window's own look failed: the window says it's home, never that it couldn't move in.
#[test]
fn a_take_in_the_agent_finished_is_home_whatever_the_windows_own_last_look_said() {
    let dir = TempDir::new("take-in-agent-first");
    let places = Places::under(dir.path());
    let fake = Fake::new(&places);
    fake.empty.set(false);
    assert!(matches!(run(&places, &wanted(), &fake), Ended::Begin { .. }));
    let Ended::Commit(head) = run(&places, &Wanted { answered: Some(ready()), ..wanted() }, &fake) else { panic!("no commit") };
    fake.post(&head);
    // The agent's turn comes while the window waits on its own read of the head, which fails.
    fake.agent_first.set(true);
    assert_eq!(run(&places, &wanted(), &fake), Ended::Home);
    assert_eq!(device_record(&places).pin, (1, id_of(&head)));
    // A record the agent removed between the window's look at device.json and its read of the record is the same home.
    let dir = TempDir::new("take-in-agent-between");
    let places = Places::under(dir.path());
    let fake = Fake::new(&places);
    let Ended::Commit(head) = run(&places, &wanted(), &fake) else { panic!("no commit") };
    fake.post(&head);
    let record = read(&places.root().join(FILE)).expect("the record");
    finish(&places, &record).expect("the agent's finish");
    assert_eq!(super::settled(&places, &wanted(), &fake, Stop::Refused("other_account")), Ended::Home);
    assert_eq!(super::settled(&places, &Wanted { device: [4; 16], ..wanted() }, &fake, Stop::Offline), Ended::Stopped(Stop::Offline), "another device's home");
}

/// The native side, with a real crypto core: a new account's device made as the window makes it, its vault kept under its tag, and a fake
/// backend serving its chain under the move statement.
mod native {
    use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
    use std::sync::{Arc, Mutex, PoisonError};

    use serde_json::{Value, json};
    use sylo_crypto_wasm::tape::Tape;

    use super::super::native::{Build, Native};
    use super::super::{Ended, Record, Stored, Wanted, run};
    use crate::hands::b64u;
    use crate::hands::testing::TempDir;
    use crate::home::Places;
    use crate::home::keeper::core::{self, Core, int, map};
    use crate::home::keeper::device::Hosted;
    use crate::home::keeper::net::{Answered, Asked, Network, Unreached};
    use crate::keys::soft::{Presence, SoftKeys};
    use crate::keys::{Purpose, Refusal, Store};

    const TAG: &str = "TakeInTagAbc";
    const T0: u64 = 1_790_000_000_000;

    struct Counted(AtomicUsize);

    impl Presence for Counted {
        fn check(&self, _prompt: &str) -> Result<(), Refusal> {
            self.0.fetch_add(1, Ordering::SeqCst);
            Ok(())
        }
    }

    #[derive(Default)]
    struct Backend {
        heads: Mutex<Vec<Vec<u8>>>,
        sent: Mutex<Vec<Asked>>,
        changes: Mutex<Vec<Value>>,
        packages: Mutex<Vec<Value>>,
    }

    struct Net(Arc<Backend>);

    impl Network for Net {
        fn send(&self, asked: &Asked, _keep: &[&str]) -> Result<Answered, Unreached> {
            self.0.sent.lock().unwrap_or_else(PoisonError::into_inner).push(asked.clone());
            let path = asked.url.strip_prefix("http://127.0.0.1:1").ok_or(Unreached)?;
            let ok = |body: Value| Ok(Answered { status: 200, headers: Vec::new(), body: body.to_string().into_bytes() });
            if let Some(query) = path.strip_prefix("/v1/bundle?from=") {
                let from: usize = query.split('&').next().and_then(|from| from.parse().ok()).ok_or(Unreached)?;
                let heads = self.0.heads.lock().unwrap_or_else(PoisonError::into_inner);
                return ok(json!({ "heads": heads.iter().skip(from).map(|head| b64u::encode(head)).collect::<Vec<_>>() }));
            }
            if path.starts_with("/v1/changes?") {
                return ok(json!({ "changes": *self.0.changes.lock().unwrap_or_else(PoisonError::into_inner), "latest": 0 }));
            }
            if path == "/v1/packages" {
                return ok(json!({ "stored": *self.0.packages.lock().unwrap_or_else(PoisonError::into_inner) }));
            }
            Ok(Answered { status: 404, headers: Vec::new(), body: b"{\"error\":\"not_found\"}".to_vec() })
        }
    }

    struct World {
        _dir: TempDir,
        keys: SoftKeys,
        presence: Arc<Counted>,
        genesis: Vec<u8>,
        backend: Arc<Backend>,
        clock: Arc<AtomicU64>,
    }

    fn alias(role: &str) -> String {
        format!("sylo.{TAG}.{role}")
    }

    /// A new account's device, as the window makes it: its keys under `TAG`, its genesis, its vault sealed and kept.
    fn world(name: &str, marker: &str) -> World {
        let dir = TempDir::new(name);
        let presence = Arc::new(Counted(AtomicUsize::new(0)));
        let keys = SoftKeys::new(dir.path().join("keys"), Arc::clone(&presence) as Arc<dyn Presence>, true);
        let listed: Vec<Tape> = ["background", "passcode"]
            .into_iter()
            .map(|role| {
                let purpose = if role == "background" { Purpose::Background } else { Purpose::Passcode };
                map(vec![("role", Tape::text(role)), ("pk", Tape::bytes(&keys.generate(&alias(role), purpose).expect("a key").public))])
            })
            .collect();
        let vault_pk = keys.generate(&alias("vault"), Purpose::Vault).expect("a vault key").public;
        let core = Core::open("local").expect("a core");
        let created = core.call("device.create", vec![("keys", Tape::Array(listed)), ("marker", Tape::text(marker))]).expect("a device");
        let device = core::member(&created, "handle").cloned().expect("its handle");
        let plans = ["connectors", "conversation", "core", "files", "profile"]
            .into_iter()
            .map(|scope| map(vec![("scope", Tape::text(scope)), ("epoch", Tape::Int(1)), ("from", int(T0))]))
            .collect();
        let genesis = core.call("device.genesis", vec![("handle", device.clone()), ("at", int(T0)), ("epochs", Tape::Array(plans))]).expect("a genesis");
        let genesis = core::bytes(&genesis, "head").expect("its bytes");
        let sealed = core.call("device.seal_vault", vec![("handle", device), ("vaultPk", Tape::bytes(&vault_pk))]).expect("its vault");
        keys.store(&format!("sylo.vault.{TAG}"), &core::bytes(&sealed, "vault").expect("its bytes")).expect("kept");
        let backend = Arc::new(Backend { heads: Mutex::new(vec![genesis.clone()]), ..Backend::default() });
        World { _dir: dir, keys, presence, genesis, backend, clock: Arc::new(AtomicU64::new(T0 + 60_000)) }
    }

    impl World {
        fn native(&self) -> Native {
            let clock = Arc::clone(&self.clock);
            Native {
                keys: Box::new(self.keys.clone()),
                network: Box::new(Net(Arc::clone(&self.backend))),
                clock: Box::new(move || clock.load(Ordering::SeqCst)),
            }
        }

        fn build() -> Build {
            Build { environment: String::from("local"), backend: String::from("http://127.0.0.1:1") }
        }
    }

    /// The take-in's steps with the native side's crypto and backend, and a person who says yes in the sheet.
    struct Steps<'a>(&'a Native);

    impl super::super::Steps for Steps<'_> {
        fn space(&self) -> Result<(), super::super::Stop> {
            Ok(())
        }
        fn consent(&self) -> Result<(), super::super::Stop> {
            Ok(())
        }
        fn sign(&self, wanted: &Wanted, heads: &[Vec<u8>]) -> Result<super::super::Signed, super::super::Stop> {
            self.0.sign(wanted, heads)
        }
        fn newest(&self, record: &Record) -> Result<super::super::Newest, super::super::Stop> {
            self.0.newest(record)
        }
        fn empty(&self, record: &Record) -> Result<bool, super::super::Stop> {
            self.0.empty(record)
        }
        fn stored(&self, record: &Record) -> Result<Stored, super::super::Stop> {
            self.0.stored(record)
        }
        fn keys_here(&self, hosted: &Hosted) -> bool {
            self.0.keys_here(hosted)
        }
        fn move_id(&self, signed: &super::super::Signed) -> Result<String, super::super::Stop> {
            self.0.move_id(signed)
        }
        fn import(&self, _record: &Record) -> Result<super::super::Imported, super::super::Stop> {
            Err(super::super::Stop::Failed("import"))
        }
        fn showing(&self, _step: &'static str) {}
        fn now(&self) -> u64 {
            T0 + 60_000
        }
    }

    #[test]
    fn a_new_accounts_device_takes_its_sylo_in_with_one_presence_check() {
        let world = world("take-in-native", "dev");
        let native = world.native();
        let wanted = native.identify(TAG, std::slice::from_ref(&world.genesis), &World::build()).expect("who");
        let dir = TempDir::new("take-in-native-home");
        let places = Places::under(dir.path());
        let Ended::Commit(head) = run(&places, &wanted, &Steps(&native)) else { panic!("no commit") };
        assert_eq!(world.presence.0.load(Ordering::SeqCst), 1, "one check of the person for the move and the home statements");
        // Every host request before the head is stored carries the move statement, and none goes anywhere but the backend's reads.
        for asked in world.backend.sent.lock().unwrap_or_else(PoisonError::into_inner).iter() {
            assert_eq!(asked.method, "GET");
            assert!(asked.headers.iter().any(|(name, _)| name == "sylo-move"), "{}", asked.url);
            assert!(asked.headers.iter().any(|(name, _)| name == "sylo-host-proof"));
            assert!(!asked.headers.iter().any(|(name, _)| name == "authorization"));
        }
        // The head extends the account's chain and names this device as its home; the statement moves the Sylo to it.
        let core = Core::open("local").expect("a core");
        let opened =
            core.call("chain.open", vec![("heads", core::byte_list(&[world.genesis.clone(), head.clone()])), ("pinned", Tape::Null)]).expect("it extends");
        let chain = core::member(&opened, "handle").cloned().expect("a chain");
        let home = core.call("chain.home", vec![("chain", chain.clone())]).expect("its home");
        assert_eq!(core::bytes(&home, "device").expect("a home"), wanted.device.to_vec());
        let record = super::super::read(&places.root().join(super::super::FILE)).expect("the record");
        let statement = b64u::decode(&record.signed.as_ref().expect("signed").statement).expect("bytes");
        let first = core.call("chain.open", vec![("heads", core::byte_list(std::slice::from_ref(&world.genesis))), ("pinned", Tape::Null)]).expect("genesis");
        let genesis_chain = core::member(&first, "handle").cloned().expect("a chain");
        let verified = core
            .call(
                "home_move.verify",
                vec![("chain", genesis_chain), ("move", Tape::Bytes(statement)), ("now", int(T0 + 120_000)), ("taken", Tape::Array(Vec::new()))],
            )
            .expect("the statement verifies");
        assert_eq!(core::bytes(&verified, "to").expect("to"), wanted.device.to_vec());
        assert_eq!(core::open_now(), 1, "the take-in ended every instance it made");
        drop(core);
        // The page posts it; the take-in reads it back and only then writes the device's record.
        assert!(!places.device().exists());
        world.backend.heads.lock().unwrap_or_else(PoisonError::into_inner).push(head);
        assert_eq!(run(&places, &wanted, &Steps(&native)), Ended::Home);
        let hosted = Hosted::read(&places.device()).expect("device.json");
        assert_eq!((hosted.account, hosted.device, hosted.tag.as_str(), hosted.pin.0), (wanted.account, wanted.device, TAG, 1));
    }

    #[test]
    fn who_is_taken_in_is_the_chains_and_this_macs_never_the_pages_word() {
        let here = world("take-in-who", "dev");
        let native = here.native();
        let wanted = native.identify(TAG, std::slice::from_ref(&here.genesis), &World::build()).expect("who");
        let core = Core::open("local").expect("a core");
        let opened = core.call("chain.open", vec![("heads", core::byte_list(std::slice::from_ref(&here.genesis))), ("pinned", Tape::Null)]).expect("genesis");
        assert_eq!(wanted.account.to_vec(), core::bytes(&opened, "account").expect("its account"), "the genesis's account");
        assert_eq!(
            native.identify("NoSuchTagAbc", std::slice::from_ref(&here.genesis), &World::build()).map(|_| ()),
            Err(super::super::Stop::Refused("no_device"))
        );
        assert_eq!(native.identify("not a tag!", std::slice::from_ref(&here.genesis), &World::build()).map(|_| ()), Err(super::super::Stop::Refused("chain")));
        let mut forged = here.genesis.clone();
        let last = forged.len() - 1;
        forged[last] ^= 1;
        assert_eq!(native.identify(TAG, &[forged], &World::build()).map(|_| ()), Err(super::super::Stop::Refused("chain")), "a chain that doesn't check");
        // Another account's chain, which doesn't list this device.
        let other = world("take-in-who-other", "dev");
        assert_eq!(native.identify(TAG, std::slice::from_ref(&other.genesis), &World::build()).map(|_| ()), Err(super::super::Stop::Refused("not_listed")));
    }

    #[test]
    fn a_device_with_its_keys_in_software_holds_no_sylo() {
        let world = world("take-in-soft", "soft");
        let native = world.native();
        assert_eq!(native.identify(TAG, std::slice::from_ref(&world.genesis), &World::build()).map(|_| ()), Err(super::super::Stop::Unsupported));
    }

    /// A store that keeps what it is asked to sign, as a page would have to get it signed.
    struct Keeping(SoftKeys, Arc<Mutex<Vec<Vec<u8>>>>);

    struct Check(Box<dyn crate::keys::Checked>, Arc<Mutex<Vec<Vec<u8>>>>);

    impl crate::keys::Checked for Check {
        fn sign(&mut self, alias: &str, message: &[u8]) -> Result<Vec<u8>, Refusal> {
            self.1.lock().unwrap_or_else(PoisonError::into_inner).push(message.to_vec());
            self.0.sign(alias, message)
        }
    }

    impl Store for Keeping {
        fn generate(&self, alias: &str, purpose: Purpose) -> Result<crate::keys::Made, Refusal> {
            self.0.generate(alias, purpose)
        }
        fn public(&self, alias: &str) -> Result<Option<[u8; 65]>, Refusal> {
            self.0.public(alias)
        }
        fn sign_now(&self, alias: &str, message: &[u8]) -> Result<Vec<u8>, Refusal> {
            self.0.sign_now(alias, message)
        }
        fn check(&self, prompt: &str) -> Box<dyn crate::keys::Checked> {
            Box::new(Check(self.0.check(prompt), Arc::clone(&self.1)))
        }
        fn agree(&self, alias: &str, point: &[u8]) -> Result<zeroize::Zeroizing<[u8; 32]>, Refusal> {
            self.0.agree(alias, point)
        }
        fn remove(&self, alias: &str) {
            self.0.remove(alias);
        }
        fn store(&self, name: &str, bytes: &[u8]) -> Result<(), Refusal> {
            self.0.store(name, bytes)
        }
        fn load(&self, name: &str) -> Result<Option<Vec<u8>>, Refusal> {
            self.0.load(name)
        }
        fn erase(&self, name: &str) {
            self.0.erase(name);
        }
        fn biometrics(&self) -> crate::keys::Biometrics {
            self.0.biometrics()
        }
        fn software_fallback(&self) -> bool {
            self.0.software_fallback()
        }
        fn asks_person(&self, alias: &str) -> bool {
            self.0.asks_person(alias)
        }
        fn software_keyed(&self, alias: &str) -> bool {
            self.0.software_keyed(alias)
        }
    }

    /// What the take-in has signed under the check, the very bytes, is refused to the page by each way it has to the keys, and it can't have them made either.
    #[test]
    fn the_page_can_neither_sign_what_the_take_in_signs_nor_have_it_prepared() {
        let world = world("take-in-page", "dev");
        let messages = Arc::new(Mutex::new(Vec::new()));
        let clock = Arc::clone(&world.clock);
        let native = Native {
            keys: Box::new(Keeping(world.keys.clone(), Arc::clone(&messages))),
            network: Box::new(Net(Arc::clone(&world.backend))),
            clock: Box::new(move || clock.load(Ordering::SeqCst)),
        };
        let wanted = native.identify(TAG, std::slice::from_ref(&world.genesis), &World::build()).expect("who");
        native.sign(&wanted, std::slice::from_ref(&world.genesis)).expect("signed");
        let signed = messages.lock().unwrap_or_else(PoisonError::into_inner).clone();
        assert_eq!(signed.len(), 2, "the move statement and the home statement, under one check");
        let page = crate::keys::Keys::new(Box::new(world.keys.clone()));
        let passcode = alias("passcode");
        for message in &signed {
            for answer in [page.sign(&passcode, message, "a page's words"), page.sign_now(&alias("background"), message)] {
                assert_eq!(answer["code"], json!("ERR_MISUSE"), "{answer}");
                assert_eq!(answer["status"], json!(crate::keys::native_kinds::REFUSED));
            }
        }
        for kind in ["home", "home-move"] {
            for operation in ["device.prepare", "device.finish", "dev.sign"] {
                let mut request = Vec::new();
                let call = Tape::Array(vec![Tape::text(operation), map(vec![("type", Tape::text(kind))])]);
                sylo_crypto_wasm::tape::write(&call, &mut request).expect("a call");
                assert!(!crate::native::page_may_call(&request), "{operation} of a {kind} is native code's alone");
            }
        }
    }

    #[test]
    fn an_account_with_a_record_or_a_backup_has_something_to_move() {
        let world = world("take-in-empty", "dev");
        let native = world.native();
        let wanted = native.identify(TAG, std::slice::from_ref(&world.genesis), &World::build()).expect("who");
        let mut record = Record::new(&wanted, false, T0);
        record.signed = Some(native.sign(&wanted, std::slice::from_ref(&world.genesis)).expect("signed"));
        assert_eq!(native.empty(&record), Ok(true));
        world
            .backend
            .changes
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .push(json!({"cursor": 1, "scope": "vault", "kind": "login", "id": "a", "version": 1, "at": 1}));
        assert_eq!(native.empty(&record), Ok(true), "the vault stays at the backend for every account");
        world
            .backend
            .changes
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .push(json!({"cursor": 2, "scope": "conversation", "kind": "m", "id": "b", "version": 1, "at": 1}));
        assert_eq!(native.empty(&record), Ok(false));
        world.backend.changes.lock().unwrap_or_else(PoisonError::into_inner).clear();
        world.backend.packages.lock().unwrap_or_else(PoisonError::into_inner).push(json!({"id": "pkg-x-m", "size": 1, "at": 1}));
        assert_eq!(native.empty(&record), Ok(false), "a backup is a Sylo to restore");
    }

    #[test]
    fn the_head_is_read_back_from_the_backend_never_taken_on_the_pages_word() {
        let world = world("take-in-stored", "dev");
        let native = world.native();
        let wanted = native.identify(TAG, std::slice::from_ref(&world.genesis), &World::build()).expect("who");
        let mut record = Record::new(&wanted, false, T0);
        let signed = native.sign(&wanted, std::slice::from_ref(&world.genesis)).expect("signed");
        let head = b64u::decode(&signed.head).expect("bytes");
        record.signed = Some(signed);
        assert_eq!(native.stored(&record), Ok(Stored::NotYet));
        world.backend.heads.lock().unwrap_or_else(PoisonError::into_inner).push(b"another head".to_vec());
        assert_eq!(native.stored(&record), Ok(Stored::Other));
        world.backend.heads.lock().unwrap_or_else(PoisonError::into_inner).pop();
        world.backend.heads.lock().unwrap_or_else(PoisonError::into_inner).push(head);
        assert_eq!(native.stored(&record), Ok(Stored::Yes));
        assert!(native.keys_here(&record.hosted().expect("hosted")));
        let _ = &world.clock;
    }
}

/// The window's log numbers each stop's reason: every reason a step here stops for, the runtime's state codes and a leave's among them, has its number, and
/// no two share one.
#[test]
fn every_reason_a_take_in_or_a_leave_stops_for_has_its_number_in_the_log() {
    use super::REASONS;
    fn sources(folder: &std::path::Path, into: &mut Vec<String>) {
        for entry in fs::read_dir(folder).expect("the folder").flatten() {
            let path = entry.path();
            if path.is_dir() {
                sources(&path, into);
            } else if path.extension().is_some_and(|extension| extension == "rs") {
                into.push(fs::read_to_string(&path).expect("a source"));
            }
        }
    }
    let mut texts = Vec::new();
    sources(&std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src").join("home"), &mut texts);
    let mut named = vec!["no_agent", "too_big", "expired", "not_home", "leave_refused"];
    named.extend(["no_component", "component_refused", "download_failed", "places", "bridge", "config", "no_start", "unhealthy", "crashed"]);
    for text in &texts {
        let code = text.find("#[cfg(test)]").map_or(text.as_str(), |at| &text[..at]);
        for opening in ["Failed(\"", "Refused(\""] {
            for (at, _) in code.match_indices(opening) {
                let rest = &code[at + opening.len()..];
                named.push(&rest[..rest.find('"').expect("its end")]);
            }
        }
    }
    assert!(named.len() > 40, "the sources were read");
    for reason in named {
        assert!(REASONS.contains(&reason), "{reason} has no number in the log");
    }
    let mut each = REASONS.to_vec();
    each.sort_unstable();
    each.dedup();
    assert_eq!(each.len(), REASONS.len(), "each once");
    assert_eq!((Stop::Offline.reason_number(), Stop::Failed("record").reason_number()), (1, 10));
    assert_eq!(Stop::Failed("not a reason").reason_number(), 0);
}
