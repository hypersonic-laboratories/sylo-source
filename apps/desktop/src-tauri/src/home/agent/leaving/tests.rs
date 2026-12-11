//! A computer's leave with a real keeper and crypto core, the leave's own signatures made with software keys, a fake backend and a fake runtime that makes
//! its packages through the keeper as the real one does: each step of the agent's part and its resume, the move's package made for the move alone, one past
//! the plan's storage, a stay, the keeper's word on the head, and the wipe with its order, its registration and the keys it keeps.

use std::fs;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use serde_json::{Value, json};
use sylo_crypto_wasm::tape::Tape;

use super::{LAST, Leaving, Runtime, empty, ends_for_the_wipe, holds_back, wipe_home};
use crate::hands::b64u;
use crate::hands::testing::TempDir;
use crate::home::backup::tests::Fake;
use crate::home::backup::{self, Unanswered};
use crate::home::keeper::core::{self, Core};
use crate::home::keeper::tests::{Home, home};
use crate::home::leave::{self, Action, Back, Kept, Record, Step, Wiped, agent_turn};
use crate::home::logs::Discard;
#[cfg(target_os = "windows")]
use crate::home::place;
use crate::home::supervise::Stop;
use crate::home::{Places, private};

/// The runtime: the package routes of the package's fake (`backup::tests`), and `/move`, which it answers as a test says and writes down.
struct Held<'a> {
    fake: Fake<'a>,
    moves: Mutex<Vec<Value>>,
    /// What `/move` answers: its status and body.
    answer: Mutex<(u16, Value)>,
}

impl<'a> Held<'a> {
    fn new(home: &'a Home) -> Self {
        Self { fake: Fake::new(home), moves: Mutex::new(Vec::new()), answer: Mutex::new((200, json!({}))) }
    }

    fn steps(&self) -> Vec<String> {
        self.moves.lock().expect("moves").iter().map(|body| String::from(body["step"].as_str().unwrap_or("none"))).collect()
    }

    /// A blob the store keeps, its file in the home's own blobs' folder, where the agent uploads it from.
    fn keep(&self, places: &Places, id: &str, text: &str) {
        self.fake.keep(id, text);
        let file = places.blobs().join(&id[..2]).join(id);
        fs::create_dir_all(file.parent().expect("its folder")).expect("made");
        fs::write(file, text).expect("written");
    }
}

impl backup::Runtime for Held<'_> {
    fn stored(&self, account: &str, manifest: &[u8]) -> Result<u16, Unanswered> {
        self.fake.stored(account, manifest)
    }

    fn package_move(&self, account: &str, statement: &[u8; 32]) -> Result<(u16, Vec<u8>), Unanswered> {
        self.fake.package_move(account, statement)
    }
}

impl Runtime for Held<'_> {
    fn post_move(&self, body: &Value) -> Result<(u16, Vec<u8>), Unanswered> {
        self.moves.lock().expect("moves").push(body.clone());
        let (status, answer) = self.answer.lock().expect("answer").clone();
        Ok((status, answer.to_string().into_bytes()))
    }
}

/// The home's places, the keeper's own folder, made as the agent makes them.
fn places_of(home: &Home) -> Places {
    let places = Places::under(home.dir.path());
    places.make().expect("the home's folders");
    places
}

/// A leave whose keys step is done: the record as the window leaves it for the agent, at the hold.
fn at_the_hold(home: &Home, places: &Places) -> leave::Signed {
    let signed = home.sign_leave();
    let mut record = Record::new(home.hosted.account, home.hosted.device, &home.hosted.tag, home.clock.load(Ordering::SeqCst));
    record.step = Step::Hold;
    record.signed = Some(signed.clone());
    leave::write(&places.root().join(leave::FILE), &record).expect("written");
    signed
}

fn step(places: &Places) -> Option<Step> {
    leave::read(&places.root().join(leave::FILE)).map(|record| record.step)
}

fn now(home: &Home) -> u64 {
    home.clock.load(Ordering::SeqCst)
}

/// The move's manifest, checked with no key against the account's chain: a move's, for the statement of id `statement`, signed by the home device.
fn checked_move(home: &Home, manifest: &[u8], statement: &[u8]) -> Tape {
    let core = Core::open("local").expect("a core");
    let opened = core.call("chain.open", vec![("heads", core::byte_list(&home.heads)), ("pinned", Tape::Null)]).expect("the chain");
    let chain = core::member(&opened, "handle").cloned().expect("a chain");
    core.call(
        "home_manifest.check",
        vec![("chain", chain), ("manifest", Tape::bytes(manifest)), ("signer", Tape::Null), ("purpose", Tape::text("move")), ("move", Tape::bytes(statement))],
    )
    .expect("a move's manifest of the home's")
}

fn manifests(home: &Home) -> Vec<String> {
    home.backend.package_ids().into_iter().filter(|id| id.starts_with("pkg-") && id.ends_with("-m")).collect()
}

#[test]
fn a_leave_holds_the_runtime_then_makes_the_moves_package_for_the_move_alone_its_files_uploaded_under_the_hold() {
    let home = home("pc-leave-package");
    let places = places_of(&home);
    let runtime = Held::new(&home);
    runtime.keep(&places, "photo-1", "a sealed photo");
    let ops = Leaving { keeper: &home.keeper, runtime: &runtime, places: &places, log: home.log.as_ref() };
    let signed = at_the_hold(&home, &places);
    assert_eq!(agent_turn(&places, &ops, now(&home)), Action::Nothing);
    assert_eq!(runtime.steps(), ["leave"], "held, with the statement");
    assert_eq!(runtime.moves.lock().expect("moves")[0]["statement"], json!(signed.statement));
    assert_eq!(step(&places), Some(Step::Package));
    assert!(home.backend.package_ids().is_empty(), "no backup went up before the hold: a computer keeps none");
    assert_eq!(agent_turn(&places, &ops, now(&home)), Action::Nothing);
    assert_eq!(step(&places), Some(Step::Commit));
    // One package, the move's: its manifest names the statement, and the file the store keeps went up with it.
    assert_eq!(manifests(&home).len(), 1);
    let statement = b64u::decode(&signed.statement_id).expect("the statement's id");
    let manifest = runtime.fake.stored.lock().expect("stored")[0].clone();
    assert_eq!(core::uint(&checked_move(&home, &manifest, &statement), "seq").expect("seq"), 1);
    let file = format!("pkf-{}", b64u::encode(ring::digest::digest(&ring::digest::SHA256, b"a sealed photo").as_ref()));
    assert!(home.backend.package_ids().contains(&file), "{:?}", home.backend.package_ids());
    let record = leave::read(&places.root().join(leave::FILE)).expect("the record");
    assert!(record.package.is_some(), "kept, so a stay deletes it");
    // What the computer keeps of it is the count of its manifests, and nothing of backups.
    assert_eq!(backup::read(&places.backup()), backup::Record { seq: 1 });
    assert_eq!(core::open_now(), 0, "every instance of the core the agent opened is ended");
}

#[test]
fn a_moves_package_after_a_stay_is_newer_than_the_one_before() {
    let home = home("pc-leave-again");
    let places = places_of(&home);
    let runtime = Held::new(&home);
    let ops = Leaving { keeper: &home.keeper, runtime: &runtime, places: &places, log: home.log.as_ref() };
    at_the_hold(&home, &places);
    for _ in 0..2 {
        agent_turn(&places, &ops, now(&home));
    }
    leave::tell(&places, None, true, now(&home)).expect("the person stays");
    assert_eq!(agent_turn(&places, &ops, now(&home)), Action::Nothing);
    assert_eq!(runtime.steps(), ["leave", "stay"], "let go");
    assert!(manifests(&home).is_empty(), "and the move's package deleted at the backend");
    assert_eq!(step(&places), None, "the record goes");
    let signed = at_the_hold(&home, &places);
    for _ in 0..2 {
        agent_turn(&places, &ops, now(&home));
    }
    let manifest = runtime.fake.stored.lock().expect("stored").last().cloned().expect("the second");
    let statement = b64u::decode(&signed.statement_id).expect("its id");
    assert_eq!(core::uint(&checked_move(&home, &manifest, &statement), "seq").expect("seq"), 2, "one more than any package before it");
}

#[test]
fn a_sylo_past_the_plans_storage_stops_the_leave_lets_the_runtime_go_and_leaves_nothing_at_the_backend() {
    let home = home("pc-leave-full");
    let places = places_of(&home);
    let runtime = Held::new(&home);
    runtime.keep(&places, "photo-1", "a sealed photo, larger than the plan has room for");
    *home.backend.quota.lock().expect("quota") = Some(40);
    let ops = Leaving { keeper: &home.keeper, runtime: &runtime, places: &places, log: home.log.as_ref() };
    at_the_hold(&home, &places);
    agent_turn(&places, &ops, now(&home));
    assert_eq!(agent_turn(&places, &ops, now(&home)), Action::Nothing);
    let record = leave::read(&places.root().join(leave::FILE)).expect("the record");
    assert_eq!((record.step, record.failed.as_deref()), (Step::Keys, Some("too_big")), "the window says so");
    assert_eq!(runtime.steps(), ["leave", "stay"], "and the runtime goes back to work");
    assert!(manifests(&home).is_empty());
    assert!(!home.backend.package_ids().iter().any(|id| id.starts_with("pkg-")), "nothing of the refused package is left: {:?}", home.backend.package_ids());
}

#[test]
fn a_hold_the_runtime_refuses_goes_back_to_the_keys_and_one_it_cant_answer_is_asked_again() {
    let home = home("pc-leave-refused");
    let places = places_of(&home);
    let runtime = Held::new(&home);
    let ops = Leaving { keeper: &home.keeper, runtime: &runtime, places: &places, log: home.log.as_ref() };
    at_the_hold(&home, &places);
    *runtime.answer.lock().expect("answer") = (503, json!({ "error": "unavailable" }));
    assert_eq!(agent_turn(&places, &ops, now(&home)), Action::Nothing);
    assert_eq!(step(&places), Some(Step::Hold), "asked again at the next turn");
    *runtime.answer.lock().expect("answer") = (409, json!({ "error": "already_used" }));
    agent_turn(&places, &ops, now(&home));
    let record = leave::read(&places.root().join(leave::FILE)).expect("the record");
    assert_eq!((record.step, record.failed.as_deref()), (Step::Keys, Some("already_used")));
}

/// A day in ms, for waits long past anything the leave times.
const DAY: u64 = 24 * 3_600_000;

/// The agent goes on from the head only on the keeper's own word: a head that still names this PC, or a forged one, moves nothing for as long as it waits,
/// and the genuine head without the home makes the Sylo the cloud's, its folder kept until the cloud's word that it took this leave's package whole.
#[test]
fn only_the_head_the_keeper_verified_takes_the_leave_past_the_commit() {
    let home = home("pc-leave-commit");
    let places = places_of(&home);
    let runtime = Held::new(&home);
    let ops = Leaving { keeper: &home.keeper, runtime: &runtime, places: &places, log: home.log.as_ref() };
    let signed = at_the_hold(&home, &places);
    for _ in 0..2 {
        agent_turn(&places, &ops, now(&home));
    }
    assert_eq!(step(&places), Some(Step::Commit));
    assert_eq!(home.keeper.standing(), Some(leave::Standing::Home), "the keeper's chain still names this PC");
    // Long past any wait: still the head's to come, and nothing wiped. The statement's end lets the runtime go and sends the window back to sign again.
    assert_eq!(agent_turn(&places, &ops, now(&home) + DAY + 60_000), Action::Nothing);
    assert_eq!(step(&places), Some(Step::Keys));
    assert_eq!(runtime.steps(), ["leave", "stay"]);
    let mut record = leave::read(&places.root().join(leave::FILE)).expect("the record");
    record.step = Step::Commit;
    record.failed = None;
    leave::write(&places.root().join(leave::FILE), &record).expect("written");
    let head = b64u::decode(&signed.head).expect("the head");
    let mut forged = head.clone();
    let last = forged.len() - 1;
    forged[last] ^= 1;
    assert!(!home.pass_head(&forged), "a forged head isn't taken");
    assert_eq!(agent_turn(&places, &ops, now(&home)), Action::Nothing);
    assert_eq!(step(&places), Some(Step::Commit));
    // The head the page posted, which the relay passed on: verified against the keeper's own pin.
    assert!(home.pass_head(&head));
    assert_eq!(agent_turn(&places, &ops, now(&home)), Action::Keep(Kept::Waiting), "nothing goes yet: kept until the cloud's word");
    assert_eq!(step(&places), Some(Step::Left));
    assert_eq!(agent_turn(&places, &ops, now(&home) + DAY + 60_000), Action::Keep(Kept::Waiting), "no clock wipes it");
    let package = leave::read(&places.root().join(leave::FILE)).and_then(|record| record.package).expect("the move's package");
    let word = Back { package: Some(package), left: 0, aside: 0, partial: false };
    assert_eq!(leave::tell(&places, Some(&Back { left: 4, ..word.clone() }), false, now(&home)), Err(crate::home::take_in::Stop::Refused("not_back")));
    assert_eq!(agent_turn(&places, &ops, now(&home) + 30 * DAY), Action::Keep(Kept::Waiting), "something still to put back");
    leave::tell(&places, Some(&word), false, now(&home)).expect("this leave's package, whole");
    assert_eq!(agent_turn(&places, &ops, now(&home)), Action::Wipe(Wiped::Left));
}

/// The runtime runs through the hold, the package and a stay, and stops for good once the keeper verified the head without the home: never again while
/// the folder waits for the cloud's word, which then wipes it, the agent's own stop asking the runtime's too.
#[test]
fn the_runtime_stops_once_the_leave_is_past_its_head_and_the_cloud_s_word_still_wipes() {
    let home = home("pc-leave-held-back");
    let places = places_of(&home);
    let runtime = Held::new(&home);
    let ops = Leaving { keeper: &home.keeper, runtime: &runtime, places: &places, log: home.log.as_ref() };
    let log = crate::home::logs::Recorded::default();
    let (agent, stopped, held_back, ended) = (Stop::default(), Arc::new(Stop::default()), AtomicBool::new(false), super::super::Ended::default());
    agent.also(&stopped);
    let turn = |at: u64| {
        let action = agent_turn(&places, &ops, at);
        holds_back(action, &held_back, &stopped, &log);
        ends_for_the_wipe(action, &agent, &ended, &log);
        action
    };
    // Before the head: a stay, then the hold and the package again, all with the runtime running.
    at_the_hold(&home, &places);
    turn(now(&home));
    leave::tell(&places, None, true, now(&home)).expect("the person stays");
    assert_eq!(turn(now(&home)), Action::Nothing);
    let signed = at_the_hold(&home, &places);
    for _ in 0..2 {
        assert_eq!(turn(now(&home)), Action::Nothing);
    }
    assert_eq!(step(&places), Some(Step::Commit));
    assert!(!stopped.requested() && !held_back.load(Ordering::SeqCst), "the runtime runs until the head");
    // The head without the home, verified: the runtime stops, once, and the agent stays for the word.
    assert!(home.pass_head(&b64u::decode(&signed.head).expect("the head")));
    assert_eq!(turn(now(&home)), Action::Keep(Kept::Waiting));
    assert!(stopped.requested() && held_back.load(Ordering::SeqCst) && !agent.requested());
    for later in [1, DAY, 30 * DAY] {
        assert_eq!(turn(now(&home) + later), Action::Keep(Kept::Waiting));
    }
    assert_eq!(log.lines().iter().filter(|line| line.starts_with("home.agent.held_back")).collect::<Vec<_>>(), ["home.agent.held_back why=2"]);
    assert_eq!(runtime.steps(), ["leave", "stay", "leave"], "nothing was asked of the runtime after the head");
    let package = leave::read(&places.root().join(leave::FILE)).and_then(|record| record.package).expect("the move's package");
    leave::tell(&places, Some(&Back { package: Some(package), left: 0, aside: 0, partial: false }), false, now(&home)).expect("this leave's package, whole");
    assert_eq!(turn(now(&home)), Action::Wipe(Wiped::Left));
    assert!(agent.requested(), "the agent ends for the wipe");
    assert_eq!(ended.wipe.load(Ordering::SeqCst), Wiped::Left.number());
}

#[test]
fn a_home_another_device_moved_back_without_this_pc_sends_its_copy_before_any_wipe() {
    let home = home("pc-leave-dropped");
    let places = places_of(&home);
    let runtime = Held::new(&home);
    let ops = Leaving { keeper: &home.keeper, runtime: &runtime, places: &places, log: home.log.as_ref() };
    assert_eq!(agent_turn(&places, &ops, now(&home)), Action::Nothing, "a home");
    let head = b64u::decode(&home.sign_leave().head).expect("a head without the home");
    assert!(home.pass_head(&head));
    // Until the runtime holds for the drop, nothing: no record, no wipe (home spec, rule 67).
    *runtime.answer.lock().expect("answer") = (409, json!({ "error": "not_dropped" }));
    assert_eq!(agent_turn(&places, &ops, now(&home)), Action::Nothing);
    assert!(leave::read(&places.root().join(leave::FILE)).is_none());
    let dropped = b64u::encode(&[9; 32]);
    *runtime.answer.lock().expect("answer") = (200, json!({ "head": dropped }));
    assert_eq!(agent_turn(&places, &ops, now(&home)), Action::Nothing);
    let begun = leave::read(&places.root().join(leave::FILE)).expect("the drop's record");
    assert_eq!((begun.step, begun.dropped.as_deref()), (Step::Package, Some(dropped.as_str())));
    assert_eq!(runtime.steps(), ["dropped", "dropped"], "only the drop's head was asked of the runtime");
    // Its package under that head, then the folder kept for the cloud's word, and the wipe on it alone.
    assert_eq!(agent_turn(&places, &ops, now(&home)), Action::Nothing);
    let stored = leave::read(&places.root().join(leave::FILE)).expect("stored");
    assert_eq!(stored.step, Step::Left);
    assert_eq!(agent_turn(&places, &ops, now(&home) + DAY), Action::Keep(Kept::Waiting));
    leave::tell(&places, Some(&Back { package: stored.package, left: 0, aside: 0, partial: false }), false, now(&home)).expect("its package, whole");
    assert_eq!(agent_turn(&places, &ops, now(&home) + DAY), Action::Wipe(Wiped::Left));
}

/// A home's folder as an agent leaves it, with the device's keys beside it in the app's data folder.
fn a_home_folder(places: &Places) {
    places.make().expect("the home's folders");
    for file in
        ["do/sylo-home-objects-v1/a.sqlite", "blobs/ab/abcdef", "blobs/mv/box-x-0", "logs/agent-1.log", "temp/x", "state.json", "backup.json", "local.json"]
            .into_iter()
            .chain(LAST)
    {
        let path = places.root().join(file);
        fs::create_dir_all(path.parent().expect("a folder")).expect("its folder");
        fs::write(&path, b"sealed").expect("written");
    }
    let keys = places.data().join("keys");
    fs::create_dir_all(&keys).expect("the keys' folder");
    fs::write(keys.join("sylo.vault.tag-1.blob"), b"a sealed key").expect("a key");
}

fn keys_kept(places: &Places) -> bool {
    places.data().join("keys").join("sylo.vault.tag-1.blob").is_file()
}

#[test]
fn the_usual_folder_is_wiped_whole_the_agent_unregistered_last_and_the_keys_kept() {
    let dir = TempDir::new("pc-wipe-usual");
    let places = Places::under(&dir.path().join("example.pc-wipe"));
    a_home_folder(&places);
    // The agent holds its lock and its log open while it wipes.
    let lock = private::lock(&places.lock()).expect("the lock");
    let log = private::append_file(&places.logs().join("agent-2.log")).expect("the log");
    let asked = std::cell::Cell::new(false);
    let unregister = || {
        assert!(!places.root().exists(), "only once nothing of the home is left");
        asked.set(true);
        true
    };
    assert!(places.root().join(leave::UPLOAD).is_file(), "the count of what the move's package sent is there to wipe");
    assert_eq!(wipe_home(&places, &Discard, Wiped::Left.number(), unregister), 0);
    assert!(asked.get(), "the login task or launchd's agent taken away");
    assert!(!places.root().exists(), "nothing of the home is left");
    assert!(keys_kept(&places), "the device's own keys stay: the computer is still one of the person's devices");
    drop((lock, log));
    assert_eq!(wipe_home(&places, &Discard, Wiped::Left.number(), || true), 0, "a home already wiped is no failure");
}

#[cfg(target_os = "windows")]
#[test]
fn a_chosen_folder_is_wiped_with_its_note_and_what_the_person_keeps_beside_it_stays() {
    let dir = TempDir::new("pc-wipe-chosen");
    let (data, picked) = (dir.path().join("example.pc-wipe"), dir.path().join("Picked"));
    fs::create_dir_all(&picked).expect("the folder the person picked");
    fs::write(picked.join("theirs.txt"), b"a person's own").expect("written");
    let places = place::settle(&data, &picked, &place::System).expect("a place");
    assert!(places.is_chosen());
    a_home_folder(&places);
    assert_eq!(wipe_home(&places, &Discard, Wiped::Dropped.number(), || true), 0);
    assert!(!picked.join("Sylo").exists(), "the home's folder and the one made for it");
    assert!(!data.join(place::FILE).exists(), "the note: the next take-in asks again where to live");
    assert!(picked.join("theirs.txt").exists(), "the folder the person picked, and what they keep there");
    assert!(keys_kept(&places));
    assert_eq!(place::read(&data).expect("read"), None, "the usual folder from now on");
}

/// A file that can't be deleted for now (on Windows one a scanner holds open; on a Mac one in a folder that can't be written): the wipe stops with what a
/// start needs to go on with it, and the registration stays to start one.
#[test]
fn a_wipe_cut_short_keeps_what_finishes_it_and_the_registration() {
    let dir = TempDir::new("pc-wipe-held");
    let places = Places::under(&dir.path().join("example.pc-wipe"));
    a_home_folder(&places);
    let holding = Holding::of(&places.root().join("blobs").join("ab").join("abcdef"));
    assert!(empty(places.root()).is_err());
    for last in LAST {
        assert!(places.root().join(last).is_file(), "{last} is kept while anything else is there");
    }
    assert_eq!(&LAST[2..], [leave::UPLOAD, leave::FILE], "the leave's record goes last, its package's count just before it");
    let asked = std::cell::Cell::new(false);
    assert_eq!(
        wipe_home(&places, &Discard, Wiped::Left.number(), || {
            asked.set(true);
            true
        }),
        1,
        "a start again"
    );
    assert!(!asked.get(), "the registration stays, to start the agent again");
    drop(holding);
    assert_eq!(wipe_home(&places, &Discard, Wiped::Left.number(), || true), 0);
    assert!(!places.root().exists());
}

#[test]
fn a_link_in_the_folder_is_removed_and_never_followed() {
    let dir = TempDir::new("pc-wipe-link");
    let places = Places::under(&dir.path().join("example.pc-wipe"));
    a_home_folder(&places);
    let elsewhere = dir.path().join("elsewhere");
    fs::create_dir_all(&elsewhere).expect("a folder of the person's");
    fs::write(elsewhere.join("theirs.txt"), b"a person's own").expect("written");
    if !link(&places.root().join("blobs").join("linked"), &elsewhere) {
        eprintln!("no link could be made here");
        return;
    }
    assert_eq!(wipe_home(&places, &Discard, Wiped::Left.number(), || true), 0);
    assert!(!places.root().exists());
    assert!(elsewhere.join("theirs.txt").exists(), "what the link pointed at is left alone");
}

/// A file the wipe can't delete while this lives: held open with no sharing on Windows.
#[cfg(target_os = "windows")]
struct Holding {
    _held: fs::File,
}

#[cfg(target_os = "windows")]
impl Holding {
    fn of(file: &Path) -> Self {
        use std::os::windows::fs::OpenOptionsExt as _;
        Self { _held: fs::OpenOptions::new().read(true).share_mode(0).open(file).expect("held") }
    }
}

/// On a Mac, in a folder nobody may write while this lives, which is made writable again at its end.
#[cfg(target_os = "macos")]
struct Holding(std::path::PathBuf);

#[cfg(target_os = "macos")]
impl Holding {
    fn of(file: &Path) -> Self {
        use std::os::unix::fs::PermissionsExt as _;
        let folder = file.parent().expect("its folder").to_path_buf();
        fs::set_permissions(&folder, fs::Permissions::from_mode(0o500)).expect("held");
        Self(folder)
    }
}

#[cfg(target_os = "macos")]
impl Drop for Holding {
    fn drop(&mut self) {
        use std::os::unix::fs::PermissionsExt as _;
        let _ = fs::set_permissions(&self.0, fs::Permissions::from_mode(0o700));
    }
}

/// A symbolic link at `link` to the folder `target`.
#[cfg(target_os = "macos")]
fn link(link: &Path, target: &Path) -> bool {
    std::os::unix::fs::symlink(target, link).is_ok()
}

/// A junction at `link` to `target`, which needs no privilege, as `mklink /J` makes it.
#[cfg(target_os = "windows")]
fn link(link: &Path, target: &Path) -> bool {
    std::process::Command::new("cmd")
        .args(["/C", "mklink", "/J"])
        .arg(link)
        .arg(target)
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status()
        .is_ok_and(|status| status.success())
}

/// At its start an agent whose chain no longer names the computer ends unless something keeps it: a leave's record, or a home held after a
/// replaced fork (home spec, rule 67), which has no record at all. That agent must stay, on a Mac and on a PC, where ending would take its
/// task away: it is what wipes the home once the device's keys are erased.
#[test]
fn an_agent_stays_at_its_start_for_a_held_home_with_no_leave_record_and_ends_for_one_it_cant_place() {
    use super::stays_at_start;
    assert!(stays_at_start(Action::Keep(Kept::Replaced), false), "held after a replaced fork: no record, and it stays");
    assert!(stays_at_start(Action::Keep(Kept::Replaced), true));
    assert!(stays_at_start(Action::Keep(Kept::Waiting), true));
    assert!(stays_at_start(Action::Keep(Kept::Unreadable), true));
    assert!(stays_at_start(Action::Nothing, true), "a leave before its wipe");
    assert!(!stays_at_start(Action::Nothing, false), "a chain the keeper can't place this computer in");
    // Staying, its runtime is held back from the first turn that keeps the folder, once.
    let (held_back, runtime) = (AtomicBool::new(false), Stop::default());
    let log = crate::home::logs::Recorded::default();
    assert!(holds_back(Action::Keep(Kept::Replaced), &held_back, &runtime, &log));
    assert!(!holds_back(Action::Keep(Kept::Replaced), &held_back, &runtime, &log));
    assert_eq!(log.lines(), ["home.agent.held_back why=3"]);
}
