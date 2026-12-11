//! The leave's state machine with fakes for the person, the runtime, the move's package and the keeper: it resumes after a kill at every step, asks
//! the person once for a fresh statement, stops a leave too large for the plan, lets a person stay before the head and never after, keeps its copy
//! until the cloud's word names this leave's package with nothing left or set aside, however long that takes, never wipes on a record it can't read,
//! and wipes a home whose head removed it, with no leave record at all, at once; a drop sends its copy first and waits for the cloud's word.

use std::cell::{Cell, RefCell};
use std::path::Path;

use super::{
    Action, Back, DropHead, Ended, FILE, Found, Kept, Ops, Packaged, Record, Signed, Standing, Step, Steps, UPLOAD, Wiped, agent_turn, look, read, run, shown,
    tell, wipe, write,
};
use crate::hands::testing::TempDir;
use crate::home::Places;
use crate::home::take_in::Stop;

const T0: u64 = 1_800_000_000_000;
const MINUTE: u64 = 60_000;
const DAY: u64 = 24 * 60 * MINUTE;
/// The move's package the fake agent stores, as the record and the cloud's word name it.
const PACKAGE: [u8; 16] = [5; 16];

fn package() -> String {
    crate::hands::b64u::encode(&PACKAGE)
}

/// The cloud's word that it took `package` with `left` records and blobs still to put back and `aside` set aside.
fn back(package: Option<String>, left: u64, aside: u64) -> Back {
    Back { package, left, aside, partial: false }
}

/// The word that lets this leave go: its own package, nothing left or set aside.
fn whole() -> Back {
    back(Some(package()), 0, 0)
}

fn places(name: &str) -> (TempDir, Places) {
    let dir = TempDir::new(name);
    let places = Places::under(dir.path());
    places.make().expect("the home's folders");
    (dir, places)
}

fn fresh() -> Record {
    Record::new([1; 32], [2; 16], "tag-1", T0)
}

fn signed(at: u64) -> Signed {
    Signed {
        statement: String::from("c3RhdGVtZW50"),
        statement_id: crate::hands::b64u::encode(&[7; 32]),
        exp: at + 29 * MINUTE,
        head: crate::hands::b64u::encode(b"the head"),
        seq: 3,
        id: crate::hands::b64u::encode(&[8; 32]),
    }
}

/// The window's side: a sheet the person answers, the presence check, and the agent, which the window waits for, driven inline.
struct Window<'a> {
    now: Cell<u64>,
    consents: Cell<u32>,
    signings: Cell<u32>,
    declined: bool,
    places: &'a Places,
    agent: &'a Agent,
}

impl Steps for Window<'_> {
    fn consent(&self) -> Result<(), Stop> {
        self.consents.set(self.consents.get() + 1);
        if self.declined { Err(Stop::Declined) } else { Ok(()) }
    }

    fn sign(&self, _record: &Record) -> Result<Signed, Stop> {
        self.signings.set(self.signings.get() + 1);
        Ok(signed(self.now.get()))
    }

    fn wait(&self, path: &Path) -> Option<Record> {
        for _ in 0..4 {
            let _ = agent_turn(self.places, self.agent, self.now.get());
            let read = read(path)?;
            if !matches!(read.step, Step::Hold | Step::Package) {
                return Some(read);
            }
        }
        read(path)
    }

    fn now(&self) -> u64 {
        self.now.get()
    }
}

/// The agent's side: the runtime's hold, the move's package and the keeper's verified chain.
struct Agent {
    standing: Cell<Standing>,
    held: RefCell<Vec<String>>,
    stays: Cell<u32>,
    packaged: Cell<Packaged>,
    deleted: RefCell<Vec<[u8; 16]>>,
    hold_refusal: RefCell<Option<String>>,
    drop_head: RefCell<DropHead>,
    /// The statement ids, or drop heads' ids, the move's packages were asked for.
    packages: RefCell<Vec<[u8; 32]>>,
}

/// The id of the head without the home another device signed, as the runtime names it for a drop.
const DROP: [u8; 32] = [9; 32];

impl Agent {
    fn new() -> Self {
        Self {
            standing: Cell::new(Standing::Home),
            held: RefCell::new(Vec::new()),
            stays: Cell::new(0),
            packaged: Cell::new(Packaged::Stored(PACKAGE)),
            deleted: RefCell::new(Vec::new()),
            hold_refusal: RefCell::new(None),
            drop_head: RefCell::new(DropHead::Holds(crate::hands::b64u::encode(&DROP))),
            packages: RefCell::new(Vec::new()),
        }
    }
}

impl Ops for Agent {
    fn hold(&self, statement: &str) -> Result<(), String> {
        if let Some(code) = self.hold_refusal.borrow().clone() {
            return Err(code);
        }
        self.held.borrow_mut().push(String::from(statement));
        Ok(())
    }

    fn stay(&self) {
        self.stays.set(self.stays.get() + 1);
    }

    fn package(&self, statement_id: &[u8; 32]) -> Packaged {
        self.packages.borrow_mut().push(*statement_id);
        self.packaged.get()
    }

    fn delete_package(&self, package: &[u8; 16]) {
        self.deleted.borrow_mut().push(*package);
    }

    fn standing(&self) -> Option<Standing> {
        Some(self.standing.get())
    }

    fn drop_head(&self) -> DropHead {
        self.drop_head.borrow().clone()
    }

    fn who(&self) -> ([u8; 32], [u8; 16], String) {
        ([1; 32], [2; 16], String::from("tag-1"))
    }
}

fn window<'a>(places: &'a Places, agent: &'a Agent, now: u64) -> Window<'a> {
    Window { now: Cell::new(now), consents: Cell::new(0), signings: Cell::new(0), declined: false, places, agent }
}

#[test]
fn a_leave_goes_from_the_sheet_to_the_head_and_wipes_once_the_cloud_says_it_has_the_sylo() {
    let (_dir, places) = places("leave-whole");
    let agent = Agent::new();
    let window = window(&places, &agent, T0);
    let ended = run(&places, &fresh(), &window);
    assert_eq!(ended, Ended::Commit(b"the head".to_vec()));
    assert_eq!((window.consents.get(), window.signings.get()), (1, 1));
    assert_eq!(agent.held.borrow().as_slice(), ["c3RhdGVtZW50"]);
    // The page posted the head; the relay passed it to the runtime, and the keeper verified it.
    agent.standing.set(Standing::Dropped);
    assert_eq!(agent_turn(&places, &agent, T0 + MINUTE), Action::Keep(Kept::Waiting));
    assert_eq!(read(&places.root().join(FILE)).map(|record| record.step), Some(Step::Left));
    assert_eq!(run(&places, &fresh(), &window), Ended::Left);
    // Nothing goes until the window passes on the cloud's word that it took this leave's package whole.
    assert_eq!(agent_turn(&places, &agent, T0 + 2 * MINUTE), Action::Keep(Kept::Waiting));
    tell(&places, Some(&whole()), false, T0 + 3 * MINUTE).expect("told");
    assert_eq!(agent_turn(&places, &agent, T0 + 3 * MINUTE), Action::Wipe(Wiped::Left));
    // A stay once the head is verified is refused: nothing goes back.
    assert_eq!(tell(&places, None, true, T0 + 4 * MINUTE), Err(Stop::Refused("committed")));
}

/// The cloud's word wipes this computer's copy only when it names the package this leave stored and nothing of it is left to put back or set aside: a
/// cloud that took nothing, an older package or another leave's, or that still puts records back or set some aside, leaves the folder where it is.
#[test]
fn only_the_clouds_word_that_it_took_this_leaves_package_whole_wipes_the_copy() {
    let (_dir, places) = places("leave-word");
    let agent = Agent::new();
    let window = window(&places, &agent, T0);
    assert_eq!(run(&places, &fresh(), &window), Ended::Commit(b"the head".to_vec()));
    agent.standing.set(Standing::Dropped);
    assert_eq!(agent_turn(&places, &agent, T0 + MINUTE), Action::Keep(Kept::Waiting));
    let other = crate::hands::b64u::encode(&[6; 16]);
    for (word, why) in [
        (back(None, 0, 0), "it started with nothing"),
        (back(Some(other), 0, 0), "it took another package"),
        (back(Some(package()), 18, 0), "it still puts records back"),
        (back(Some(package()), 0, 697), "it set records aside"),
        (back(Some(package()), 3, 2), "both"),
    ] {
        assert_eq!(tell(&places, Some(&word), false, T0 + 2 * MINUTE), Err(Stop::Refused("not_back")), "{why}");
        assert_eq!(read(&places.root().join(FILE)).map(|record| record.back), Some(false), "{why}");
        assert_eq!(agent_turn(&places, &agent, T0 + 2 * MINUTE), Action::Keep(Kept::Waiting), "{why}");
    }
    assert_eq!(shown(&places).map(|shown| shown["package"].clone()), Some(serde_json::Value::from(package())), "the page compares the word with this");
    tell(&places, Some(&whole()), false, T0 + 3 * MINUTE).expect("this leave's package, whole");
    assert_eq!(agent_turn(&places, &agent, T0 + 3 * MINUTE), Action::Wipe(Wiped::Left));
}

/// No clock wipes a computer that left: a day, a week or a year after its keeper verified the head, with no word from the cloud, the folder stays.
#[test]
fn a_leave_past_its_head_keeps_its_copy_however_long_the_clouds_word_takes() {
    let (_dir, places) = places("leave-no-clock");
    let agent = Agent::new();
    let window = window(&places, &agent, T0);
    assert_eq!(run(&places, &fresh(), &window), Ended::Commit(b"the head".to_vec()));
    agent.standing.set(Standing::Dropped);
    for at in [T0 + MINUTE, T0 + DAY + MINUTE, T0 + 7 * DAY, T0 + 365 * DAY] {
        assert_eq!(agent_turn(&places, &agent, at), Action::Keep(Kept::Waiting), "{at}");
    }
    agent.standing.set(Standing::Removed);
    assert_eq!(agent_turn(&places, &agent, T0 + 400 * DAY), Action::Keep(Kept::Waiting), "removed from the account too: still the cloud's word");
    assert_eq!(read(&places.root().join(FILE)).map(|record| record.step), Some(Step::Left));
}

/// A leave record that is there but can't be read (another form or version, a member this build doesn't know, cut short, too large, not private, a
/// folder) never takes the wipe meant for a computer moved back without it: only no record at all does.
#[test]
fn a_leave_record_that_cant_be_read_never_wipes() {
    let (_dir, places) = places("leave-unreadable");
    let path = places.root().join(FILE);
    let agent = Agent::new();
    let mut other_version = serde_json::to_value(fresh()).expect("a record");
    other_version["version"] = serde_json::Value::from(2);
    let mut unknown = serde_json::to_value(fresh()).expect("a record");
    unknown["later"] = serde_json::Value::from(true);
    let mut left = fresh();
    left.step = Step::Left;
    left.package = Some(package());
    let cut = serde_json::to_vec(&left).expect("a record");
    let cases: Vec<(&str, Vec<u8>)> = vec![
        ("another version", serde_json::to_vec(&other_version).expect("bytes")),
        ("an unknown member", serde_json::to_vec(&unknown).expect("bytes")),
        ("cut short", cut[..cut.len() / 2].to_vec()),
        ("not json", b"\x00\x01 not a record".to_vec()),
        ("too large", vec![b' '; 3 * 1024 * 1024 + 2]),
    ];
    for (why, bytes) in cases {
        crate::home::keeper::write_private(&path, &bytes).expect("written");
        assert_eq!(look(&path), Found::Unreadable, "{why}");
        for standing in [Standing::Dropped, Standing::Removed] {
            agent.standing.set(standing);
            assert_eq!(agent_turn(&places, &agent, T0), Action::Keep(Kept::Unreadable), "{why}: {standing:?}");
        }
        agent.standing.set(Standing::Home);
        assert_eq!(agent_turn(&places, &agent, T0), Action::Nothing, "{why}: a home still");
        assert!(path.exists(), "{why}: the record is left as it is");
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt as _;
        crate::home::keeper::write_private(&path, &serde_json::to_vec(&left).expect("bytes")).expect("written");
        assert!(matches!(look(&path), Found::Record(_)), "a record this build reads");
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o644)).expect("widened");
        assert_eq!(look(&path), Found::Unreadable, "one others can read");
        agent.standing.set(Standing::Dropped);
        assert_eq!(agent_turn(&places, &agent, T0), Action::Keep(Kept::Unreadable));
    }
    // The window's word on a record it can't read now is asked again, never taken as told.
    assert_eq!(tell(&places, Some(&whole()), false, T0), Err(Stop::Failed("record")));
    std::fs::remove_file(&path).expect("removed");
    std::fs::create_dir_all(&path).expect("a folder in its place");
    agent.standing.set(Standing::Dropped);
    assert_eq!(agent_turn(&places, &agent, T0), Action::Keep(Kept::Unreadable), "a folder");
    std::fs::remove_dir(&path).expect("removed");
    assert_eq!(look(&path), Found::Absent);
    // No record at all, moved back without it: a drop, which sends this copy first (rule 67).
    assert_eq!(agent_turn(&places, &agent, T0), Action::Nothing);
    assert_eq!(read(&path).map(|record| (record.step, record.dropped)), Some((Step::Package, Some(crate::hands::b64u::encode(&DROP)))));
}

#[test]
fn a_leave_resumes_after_a_kill_at_every_step() {
    for (index, step) in [Step::Keys, Step::Hold, Step::Package, Step::Commit, Step::Left, Step::Wipe].into_iter().enumerate() {
        let (_dir, places) = places(&format!("leave-kill-{index}"));
        let agent = Agent::new();
        // The record as a kill left it at `step`, everything before it done.
        let mut record = fresh();
        record.step = step;
        if step != Step::Keys {
            record.signed = Some(signed(T0));
        }
        if matches!(step, Step::Commit | Step::Left | Step::Wipe) {
            record.package = Some(package());
        }
        if matches!(step, Step::Left | Step::Wipe) {
            record.left_at = Some(T0);
            record.back = step == Step::Wipe;
            agent.standing.set(Standing::Dropped);
        }
        write(&places.root().join(FILE), &record).expect("written");
        // A new window and a new agent pick it up where it was.
        let window = window(&places, &agent, T0 + MINUTE);
        let ended = run(&places, &fresh(), &window);
        match step {
            Step::Keys | Step::Hold | Step::Package | Step::Commit => {
                assert_eq!(ended, Ended::Commit(b"the head".to_vec()), "{step:?}");
                assert_eq!(window.consents.get(), u32::from(step == Step::Keys), "{step:?}: the person is asked only for a statement it lacks");
                agent.standing.set(Standing::Dropped);
                assert_eq!(agent_turn(&places, &agent, T0 + 2 * MINUTE), Action::Keep(Kept::Waiting), "{step:?}");
            }
            Step::Left | Step::Wipe => assert_eq!(ended, Ended::Left, "{step:?}"),
        }
        let at = T0 + 30 * DAY;
        if step != Step::Wipe {
            assert_eq!(agent_turn(&places, &agent, at), Action::Keep(Kept::Waiting), "{step:?}: kept, a month on, with no word from the cloud");
            tell(&places, Some(&whole()), false, at).expect("told");
        }
        assert_eq!(agent_turn(&places, &agent, at), Action::Wipe(Wiped::Left), "{step:?}: wiped once the cloud took this leave's package whole");
        // The runtime was held once at most for a statement: a hold again after a kill is the same statement, which the runtime answers the same.
        assert!(agent.held.borrow().iter().all(|held| held == "c3RhdGVtZW50"), "{step:?}");
    }
}

#[test]
fn a_statement_near_its_end_is_signed_again_and_one_that_ended_before_the_head_lets_the_runtime_go() {
    let (_dir, places) = places("leave-expired");
    let agent = Agent::new();
    let mut record = fresh();
    record.step = Step::Hold;
    record.signed = Some(signed(T0));
    write(&places.root().join(FILE), &record).expect("written");
    // Near its end before the hold: the agent sends it back for signing, and the window signs a new one under the sheet's yes.
    assert_eq!(agent_turn(&places, &agent, T0 + 28 * MINUTE), Action::Nothing);
    assert_eq!(read(&places.root().join(FILE)).map(|record| (record.step, record.failed)), Some((Step::Keys, Some(String::from("expired")))));
    let window = window(&places, &agent, T0 + 28 * MINUTE);
    assert_eq!(run(&places, &fresh(), &window), Ended::Commit(b"the head".to_vec()));
    assert_eq!(window.signings.get(), 1);
    // The head never posted, the statement ends: the runtime goes back to work, and the window will sign again; the package's count goes with it.
    write_upload(&places, &crate::hands::b64u::encode(&[7; 32]), Some((40, 90_000_000)));
    assert_eq!(agent_turn(&places, &agent, T0 + 60 * MINUTE), Action::Nothing);
    assert_eq!(agent.stays.get(), 1);
    assert_eq!(read(&places.root().join(FILE)).map(|record| record.step), Some(Step::Keys));
    assert!(!places.root().join(UPLOAD).exists());
}

#[test]
fn a_sylo_past_the_plans_storage_isnt_moved_and_the_runtime_goes_back_to_work() {
    let (_dir, places) = places("leave-full");
    let agent = Agent::new();
    agent.packaged.set(Packaged::Full);
    // What the refused package had sent is counted beside the record until it stops.
    write_upload(&places, &crate::hands::b64u::encode(&[7; 32]), Some((40, 90_000_000)));
    let window = window(&places, &agent, T0);
    assert_eq!(run(&places, &fresh(), &window), Ended::Stopped(Stop::Refused("too_big")));
    assert_eq!(agent.stays.get(), 1);
    assert!(!places.root().join(UPLOAD).exists(), "a leave that stops short of its head keeps no count of its package");
    // A refusal of the hold (a statement the runtime won't take) is said the same way.
    let (_dir, places) = self::places("leave-refused");
    let agent = Agent::new();
    *agent.hold_refusal.borrow_mut() = Some(String::from("already_used"));
    write_upload(&places, &crate::hands::b64u::encode(&[7; 32]), None);
    let window = self::window(&places, &agent, T0);
    assert_eq!(run(&places, &fresh(), &window), Ended::Stopped(Stop::Refused("expired")));
    assert!(!places.root().join(UPLOAD).exists());
}

/// What `home_status` says of a leave, so the page follows it past the head instead of asking the window again: each step, when its statement
/// was signed, the cloud's word once the window told it, and a stop's fixed reason; nothing when no leave is under way.
#[test]
fn the_status_says_where_a_leave_stands_until_its_record_goes() {
    let (_dir, places) = places("leave-shown");
    assert_eq!(shown(&places), None, "no leave");
    let agent = Agent::new();
    let window = window(&places, &agent, T0);
    assert_eq!(run(&places, &fresh(), &window), Ended::Commit(b"the head".to_vec()));
    assert_eq!(shown(&places), Some(serde_json::json!({"step": "commit", "back": false, "since": T0, "package": package()})));
    agent.standing.set(Standing::Dropped);
    assert_eq!(agent_turn(&places, &agent, T0 + MINUTE), Action::Keep(Kept::Waiting));
    assert_eq!(shown(&places), Some(serde_json::json!({"step": "left", "back": false, "since": T0, "package": package()})));
    tell(&places, Some(&whole()), false, T0 + 2 * MINUTE).expect("told");
    assert_eq!(shown(&places), Some(serde_json::json!({"step": "left", "back": true, "since": T0, "package": package()})));
    std::fs::remove_file(places.root().join(FILE)).expect("wiped");
    assert_eq!(shown(&places), None, "wiped");
    // A leave past the plan's storage stops at the keys with its reason, and nothing of the person's is said.
    let (_dir, places) = self::places("leave-shown-full");
    let agent = Agent::new();
    agent.packaged.set(Packaged::Full);
    let window = self::window(&places, &agent, T0);
    assert_eq!(run(&places, &fresh(), &window), Ended::Stopped(Stop::Refused("too_big")));
    assert_eq!(shown(&places), Some(serde_json::json!({"step": "keys", "back": false, "since": T0, "code": "too_big"})));
}

#[test]
fn a_person_may_stay_before_the_head_and_the_moves_package_goes() {
    let (_dir, places) = places("leave-stay");
    let agent = Agent::new();
    let window = window(&places, &agent, T0);
    assert_eq!(run(&places, &fresh(), &window), Ended::Commit(b"the head".to_vec()));
    write_upload(&places, &crate::hands::b64u::encode(&[7; 32]), None);
    tell(&places, None, true, T0 + MINUTE).expect("told");
    assert_eq!(agent_turn(&places, &agent, T0 + MINUTE), Action::Nothing);
    assert_eq!(agent.stays.get(), 1);
    assert_eq!(agent.deleted.borrow().as_slice(), [PACKAGE]);
    assert!(read(&places.root().join(FILE)).is_none(), "the record goes");
    assert!(!places.root().join(UPLOAD).exists(), "and the package's count with it");
    // The declined sheet signs nothing.
    let declining = Window { declined: true, ..self::window(&places, &agent, T0) };
    assert_eq!(run(&places, &fresh(), &declining), Ended::Stopped(Stop::Declined));
    assert_eq!(declining.signings.get(), 0);
}

#[test]
fn a_home_whose_head_removed_it_is_wiped_at_once_and_a_home_never_is() {
    let (_dir, places) = places("leave-removed");
    let agent = Agent::new();
    assert_eq!(agent_turn(&places, &agent, T0), Action::Nothing);
    agent.standing.set(Standing::Removed);
    assert_eq!(agent_turn(&places, &agent, T0), Action::Wipe(Wiped::Removed));
    assert_eq!(look(&places.root().join(FILE)), Found::Absent);
}

#[test]
fn a_drop_sends_the_copy_first_and_wipes_only_on_the_clouds_word_naming_its_package() {
    let (_dir, places) = places("leave-drop");
    let path = places.root().join(FILE);
    let agent = Agent::new();
    agent.standing.set(Standing::Dropped);
    // Until the runtime holds for the head, nothing: no record, no wipe.
    *agent.drop_head.borrow_mut() = DropHead::NotYet;
    assert_eq!(agent_turn(&places, &agent, T0), Action::Nothing);
    assert_eq!(look(&path), Found::Absent);
    *agent.drop_head.borrow_mut() = DropHead::Holds(crate::hands::b64u::encode(&DROP));
    assert_eq!(agent_turn(&places, &agent, T0), Action::Nothing);
    let begun = read(&path).expect("the drop's record");
    assert_eq!((begun.step, begun.signed.is_none(), begun.account.as_str()), (Step::Package, true, crate::hands::b64u::encode(&[1; 32]).as_str()));
    // The move's package under the drop's head, then the folder kept until the cloud's word; the runtime holds meanwhile.
    assert_eq!(agent_turn(&places, &agent, T0 + MINUTE), Action::Nothing);
    assert_eq!(agent.packages.borrow().as_slice(), &[DROP]);
    let stored = read(&path).expect("stored");
    assert_eq!((stored.step, stored.package.clone(), stored.left_at), (Step::Left, Some(package()), Some(T0 + MINUTE)));
    assert!(agent.held.borrow().is_empty(), "a drop holds the runtime by its own record, with no statement");
    assert_eq!(agent_turn(&places, &agent, T0 + DAY), Action::Keep(Kept::Waiting));
    // Shown as a leave past its head, its package named, with no time a word from an earlier move could be older than.
    let status = shown(&places).expect("shown");
    assert_eq!((status["step"].as_str(), status["package"].as_str(), status.get("since")), (Some("left"), Some(package().as_str()), None));
    // Another package's word, or one still putting back, keeps the copy; this package's, whole, wipes it.
    assert_eq!(tell(&places, Some(&back(Some(String::from("other")), 0, 0)), false, T0 + DAY), Err(Stop::Refused("not_back")));
    assert_eq!(tell(&places, Some(&back(Some(package()), 3, 0)), false, T0 + DAY), Err(Stop::Refused("not_back")));
    assert_eq!(agent_turn(&places, &agent, T0 + 2 * DAY), Action::Keep(Kept::Waiting));
    assert_eq!(tell(&places, Some(&whole()), false, T0 + 2 * DAY), Ok(()));
    assert_eq!(agent_turn(&places, &agent, T0 + 2 * DAY), Action::Wipe(Wiped::Left));
}

#[test]
fn a_drops_package_past_the_plans_storage_keeps_the_folder_and_a_removal_since_wipes_it() {
    let (_dir, places) = places("leave-drop-full");
    let path = places.root().join(FILE);
    let agent = Agent::new();
    agent.standing.set(Standing::Dropped);
    agent.packaged.set(Packaged::Full);
    assert_eq!(agent_turn(&places, &agent, T0), Action::Nothing);
    assert_eq!(agent_turn(&places, &agent, T0), Action::Nothing);
    assert_eq!(read(&path).map(|record| (record.step, record.failed)), Some((Step::Package, Some(String::from("too_big")))));
    // Not again within the hour; after it, once there is room, it goes on.
    agent.packaged.set(Packaged::Stored(PACKAGE));
    assert_eq!(agent_turn(&places, &agent, T0 + MINUTE), Action::Nothing);
    assert_eq!(agent.packages.borrow().len(), 1);
    assert_eq!(agent_turn(&places, &agent, T0 + 61 * MINUTE), Action::Nothing);
    assert_eq!(read(&path).map(|record| record.step), Some(Step::Left));
    // A head that removed this computer since: it can store nothing more, and is wiped.
    agent.standing.set(Standing::Removed);
    assert_eq!(agent_turn(&places, &agent, T0 + DAY), Action::Wipe(Wiped::Removed));
}

#[test]
fn leaving_wipes_the_homes_folder_whole_and_keeps_the_devices_keys_beside_it() {
    let (dir, places) = places("leave-wipe");
    for file in ["do/sylo.sqlite", "blobs/ab/abcdef", "blobs/mv/box-x-0", "logs/agent.log", "keeper.json", "device.json", "backup.json", FILE] {
        let path = places.root().join(file);
        std::fs::create_dir_all(path.parent().expect("a folder")).expect("its folder");
        std::fs::write(&path, b"sealed").expect("written");
    }
    let keys = dir.path().join("keys");
    std::fs::create_dir_all(&keys).expect("the keys' folder");
    std::fs::write(keys.join("sylo.vault.tag-1"), b"sealed key").expect("a key");
    wipe(&places).expect("wiped");
    assert!(!places.root().exists(), "nothing of the home is left");
    assert!(keys.join("sylo.vault.tag-1").exists(), "the device's own keys stay");
    wipe(&places).expect("a home already wiped is no failure");
}

/// The count of what the move's package sent, as the agent writes it beside the record (`backup::Upload`).
fn write_upload(places: &Places, statement: &str, total: Option<(u64, u64)>) {
    let upload = crate::home::backup::Upload {
        statement: String::from(statement),
        parts: 3,
        files: 12,
        of: total.map(|(of, _)| of),
        sent: 7_000_000,
        size: total.map(|(_, size)| size),
    };
    crate::home::keeper::write_private(&places.root().join(UPLOAD), &serde_json::to_vec(&upload).expect("bytes")).expect("written");
}

/// While the leave packages, the status says what its package sent so far, this leave's alone; before and after, nothing of it.
#[test]
fn the_status_says_what_the_moves_package_sent_while_it_packages() {
    let (_dir, places) = places("leave-upload");
    let path = places.root().join(FILE);
    let mut record = fresh();
    record.signed = Some(signed(T0));
    record.step = Step::Package;
    write(&path, &record).expect("written");
    assert_eq!(shown(&places).map(|shown| shown.get("upload").cloned()), Some(None), "nothing sent yet");
    let statement = crate::hands::b64u::encode(&[7; 32]);
    write_upload(&places, &statement, None);
    assert_eq!(shown(&places).expect("shown")["upload"], serde_json::json!({"parts": 3, "files": 12, "sent": 7_000_000}), "while the runtime writes");
    write_upload(&places, &statement, Some((40, 90_000_000)));
    assert_eq!(
        shown(&places).expect("shown")["upload"],
        serde_json::json!({"parts": 3, "files": 12, "of": 40, "sent": 7_000_000, "size": 90_000_000}),
        "once all there is to send is known"
    );
    // Another leave's count, from before, is not this one's.
    write_upload(&places, &crate::hands::b64u::encode(&[6; 32]), Some((40, 90_000_000)));
    assert_eq!(shown(&places).expect("shown").get("upload"), None);
    write_upload(&places, &statement, Some((40, 90_000_000)));
    for step in [Step::Hold, Step::Commit, Step::Left] {
        record.step = step;
        write(&path, &record).expect("written");
        assert_eq!(shown(&places).expect("shown").get("upload"), None, "{step:?}");
    }
    // The record keeps the form an earlier build reads: the count lives beside it.
    let text: serde_json::Value = serde_json::from_slice(&std::fs::read(&path).expect("the record")).expect("JSON");
    assert_eq!(text.get("upload"), None);
}

/// A leave record that can't be read is said so, for the page to tell the person their copy stays; no record is still no leave.
#[test]
fn the_status_says_a_leave_record_cant_be_read() {
    let (_dir, places) = places("leave-shown-unreadable");
    let path = places.root().join(FILE);
    crate::home::keeper::write_private(&path, b"{ not a record").expect("written");
    assert_eq!(shown(&places), Some(serde_json::json!({"unreadable": true})));
    std::fs::remove_file(&path).expect("removed");
    assert_eq!(shown(&places), None);
}

#[test]
fn a_chain_naming_another_computer_wipes_this_one_at_once_before_and_after_its_drop_package() {
    // With no record, and with a drop's record before and after its package: another computer took the Sylo in, so no cloud names this package.
    for at in [None, Some(Step::Package), Some(Step::Left)] {
        let (_dir, places) = places(&format!("leave-elsewhere-{}", at.map_or(0, |step| step as u8 + 1)));
        let path = places.root().join(FILE);
        let agent = Agent::new();
        if let Some(step) = at {
            let mut record = fresh();
            record.step = step;
            record.dropped = Some(crate::hands::b64u::encode(&DROP));
            record.package = (step == Step::Left).then(package);
            write(&path, &record).expect("the drop's record");
        }
        agent.standing.set(Standing::Elsewhere);
        assert_eq!(agent_turn(&places, &agent, T0), Action::Wipe(Wiped::Dropped), "{at:?}");
        assert!(agent.packages.borrow().is_empty(), "nothing is sent toward a Sylo another computer holds");
    }
}

#[test]
fn a_drop_that_overtakes_this_computers_leave_before_its_package_goes_on_as_that_drop() {
    for step in [Step::Keys, Step::Hold, Step::Package] {
        let (_dir, places) = places(&format!("leave-overtaken-{}", step as u8));
        let path = places.root().join(FILE);
        let agent = Agent::new();
        let mut record = fresh();
        record.step = step;
        record.signed = Some(signed(T0));
        write(&path, &record).expect("a leave under way");
        agent.standing.set(Standing::Dropped);
        // Until the runtime holds for the drop, the leave stays as it is.
        *agent.drop_head.borrow_mut() = DropHead::NotYet;
        assert_eq!(agent_turn(&places, &agent, T0), Action::Nothing);
        assert_eq!(read(&path).map(|kept| (kept.step, kept.dropped)), Some((step, None)));
        *agent.drop_head.borrow_mut() = DropHead::Holds(crate::hands::b64u::encode(&DROP));
        assert_eq!(agent_turn(&places, &agent, T0), Action::Nothing);
        assert_eq!(read(&path).map(|kept| (kept.step, kept.dropped)), Some((Step::Package, Some(crate::hands::b64u::encode(&DROP)))));
        // Its package is the drop's, named by the drop's head, and the cloud's word naming it wipes.
        assert_eq!(agent_turn(&places, &agent, T0 + MINUTE), Action::Nothing);
        assert_eq!(agent.packages.borrow().as_slice(), &[DROP]);
        assert_eq!(read(&path).map(|kept| kept.step), Some(Step::Left));
        assert_eq!(tell(&places, Some(&whole()), false, T0 + DAY), Ok(()));
        assert_eq!(agent_turn(&places, &agent, T0 + DAY), Action::Wipe(Wiped::Left));
    }
}

#[test]
fn a_partial_word_keeps_the_folder_and_a_failed_upload_waits_before_it_tries_again() {
    let (_dir, places) = places("leave-drop-partial");
    let path = places.root().join(FILE);
    let agent = Agent::new();
    agent.standing.set(Standing::Dropped);
    agent.packaged.set(Packaged::Failed);
    assert_eq!(agent_turn(&places, &agent, T0), Action::Nothing);
    assert_eq!(agent_turn(&places, &agent, T0), Action::Nothing);
    assert_eq!(read(&path).and_then(|record| record.failed), Some(String::from("upload")));
    // Not again at the tick rate: after its wait.
    agent.packaged.set(Packaged::Stored(PACKAGE));
    assert_eq!(agent_turn(&places, &agent, T0 + 10_000), Action::Nothing);
    assert_eq!(agent.packages.borrow().len(), 1);
    assert_eq!(agent_turn(&places, &agent, T0 + 3 * MINUTE), Action::Nothing);
    assert_eq!(read(&path).map(|record| record.step), Some(Step::Left));
    // The cloud took its records alone, beside a Sylo that ran meanwhile: the copy here stays.
    let partial = Back { partial: true, ..whole() };
    assert_eq!(tell(&places, Some(&partial), false, T0 + DAY), Err(Stop::Refused("not_back")));
    assert_eq!(agent_turn(&places, &agent, T0 + DAY), Action::Keep(Kept::Waiting));
    assert!(look(&path) != Found::Absent);
}

/// A computer its keeper's chain left by a rotation that replaced pinned heads (home spec, rules 42 and 67) keeps its folder whatever a
/// leave's record says, and no step of a leave goes on; the same computer, once its window erased the device's keys, is removed and wiped.
#[test]
fn a_computer_removed_by_a_replaced_fork_is_held_whatever_the_leaves_record_says_until_it_is_plainly_removed() {
    let (_dir, places) = places("leave-replaced");
    let path = places.root().join(FILE);
    let agent = Agent::new();
    agent.standing.set(Standing::Replaced);
    // No leave at all.
    assert_eq!(agent_turn(&places, &agent, T0), Action::Keep(Kept::Replaced));
    assert!(!path.exists(), "no record is made for it");
    // A leave at each of its steps, a drop's among them, and a record that can't be read.
    for step in [Step::Keys, Step::Commit, Step::Left] {
        let mut record = fresh();
        record.step = step;
        crate::home::keeper::write_private(&path, &serde_json::to_vec(&record).expect("a record")).expect("written");
        let before = std::fs::read(&path).expect("the record");
        assert_eq!(agent_turn(&places, &agent, T0 + MINUTE), Action::Keep(Kept::Replaced), "{step:?}");
        assert_eq!(std::fs::read(&path).expect("the record"), before, "{step:?}: the record is left as it is");
    }
    crate::home::keeper::write_private(&path, b"not a record").expect("written");
    assert_eq!(agent_turn(&places, &agent, T0 + MINUTE), Action::Keep(Kept::Replaced));
    assert!(agent.held.borrow().is_empty() && agent.packages.borrow().is_empty() && agent.deleted.borrow().is_empty(), "nothing was asked of the runtime");
    assert_eq!(Kept::Replaced.number(), 3);
    // The window erased the device's keys on its own chain: the keeper then says removed, and the home goes.
    std::fs::remove_file(&path).expect("no leave");
    agent.standing.set(Standing::Removed);
    assert_eq!(agent_turn(&places, &agent, T0 + 2 * MINUTE), Action::Wipe(Wiped::Removed));
}
