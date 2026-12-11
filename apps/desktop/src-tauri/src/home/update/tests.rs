//! The update's own logic, which a Mac and a PC share; then a Mac's staging, install and going back. A PC's are `setup`'s tests.

use std::cell::Cell;
#[cfg(target_os = "macos")]
use std::fs;
#[cfg(target_os = "macos")]
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use tauri::Url;

use super::drain::{self, Bounds, Ends, Runtime, activity_of};
use super::feed;
#[cfg(target_os = "macos")]
use super::feed::Offer;
use super::quiet::{Activity, Moment};
use super::record::{Asked, Code, Files, Pending, Phase, Record, Shown};
#[cfg(target_os = "macos")]
use super::stage::{self, Checks, Staged};
use super::{Judge, RELAY_RUN_WAIT, Start, Waits, Why, check_due, due, on_start, press_found_nothing, probe, shown_at_start, take_ask};
#[cfg(target_os = "macos")]
use super::{MAX_STARTS, commit, install_staged, roll_back};
use crate::hands::testing::TempDir;
use crate::home::logs::Sink;
use crate::home::supervise::Stop;
#[cfg(target_os = "macos")]
use crate::updates::testing::TestKey;

/// A log that keeps the events' names.
#[derive(Default)]
struct Kept(Mutex<Vec<&'static str>>);

impl Sink for Kept {
    fn event(&self, name: &'static str, _: &[(&'static str, u64)]) {
        self.0.lock().expect("the log").push(name);
    }
}

impl Kept {
    fn has(&self, name: &'static str) -> bool {
        self.0.lock().expect("the log").contains(&name)
    }
}

// The drain.

/// A runtime that answers as it is told, after a delay, and keeps what it was asked in order.
struct FakeRuntime {
    runs: Mutex<Vec<u32>>,
    delay: Duration,
    notice_takes: Duration,
    asked: Mutex<Vec<&'static str>>,
}

impl FakeRuntime {
    fn new(runs: &[u32], delay: Duration, notice_takes: Duration) -> Self {
        Self { runs: Mutex::new(runs.to_vec()), delay, notice_takes, asked: Mutex::default() }
    }

    fn asked(&self) -> Vec<&'static str> {
        self.asked.lock().expect("asked").clone()
    }
}

impl Runtime for FakeRuntime {
    fn activity(&self) -> Option<Activity> {
        self.asked.lock().expect("asked").push("activity");
        std::thread::sleep(self.delay);
        let mut runs = self.runs.lock().expect("runs");
        let now = if runs.len() > 1 { runs.remove(0) } else { runs.first().copied().unwrap_or(1) };
        Some(Activity { devices: 0, runs: now, update_needed: false })
    }

    fn notice_update(&self) -> Option<u16> {
        self.asked.lock().expect("asked").push("update");
        std::thread::sleep(self.notice_takes);
        Some(200)
    }
}

/// The agent's end, written down.
#[derive(Default)]
struct FakeEnds {
    asked: Mutex<Vec<&'static str>>,
}

impl Ends for FakeEnds {
    fn stop(&self) {
        self.asked.lock().expect("asked").push("stop");
    }
}

fn quick() -> Bounds {
    Bounds { runs: Duration::from_millis(400), notice: Duration::from_millis(100), stop: Duration::ZERO, step: Duration::from_millis(50) }
}

#[test]
fn the_drain_stays_inside_its_bound_when_a_run_never_ends() {
    let bounds = quick();
    let runtime = FakeRuntime::new(&[1], Duration::from_millis(10), bounds.notice);
    let ends = FakeEnds::default();
    let started = Instant::now();
    let drained = drain::drain(&runtime, &ends, &bounds, &Kept::default(), &|| {});
    let took = started.elapsed();
    // Its own waits are bounded; the slack is for a machine busy enough to oversleep (tests run as background work here).
    assert!(took <= bounds.total() * 3, "{took:?} within {:?}", bounds.total());
    let asked = runtime.asked().iter().filter(|asked| **asked == "activity").count();
    assert!(asked <= 9, "the runs were asked about once a step, not more: {asked}");
    assert!(!drained.runs_ended && drained.noticed);
    assert_eq!(runtime.asked().last(), Some(&"update"), "the notice after the runs");
    assert_eq!(*ends.asked.lock().expect("asked"), ["stop"], "then the stop, with no package: a computer keeps no backups");
}

#[test]
fn the_drain_goes_on_as_soon_as_the_runs_end() {
    let runtime = FakeRuntime::new(&[2, 1, 0], Duration::ZERO, Duration::ZERO);
    let ends = FakeEnds::default();
    let bounds = Bounds { runs: Duration::from_secs(20), ..quick() };
    let started = Instant::now();
    let drained = drain::drain(&runtime, &ends, &bounds, &Kept::default(), &|| {});
    assert!(drained.runs_ended);
    assert!(started.elapsed() < bounds.runs / 2, "it didn't wait out the whole bound");
    assert_eq!(runtime.asked(), ["activity", "activity", "activity", "update"]);
}

#[test]
fn the_default_drain_ends_within_two_minutes() {
    let bounds = Bounds::default();
    assert!(bounds.total() <= Duration::from_secs(120), "{:?}", bounds.total());
    assert_eq!(bounds.notice, Duration::from_secs(10), "the notice's own wait (home spec, rule 47)");
}

#[test]
fn the_runtimes_activity_is_read_strictly() {
    assert_eq!(activity_of(br#"{"devices":1,"runs":0,"update_needed":true}"#), Some(Activity { devices: 1, runs: 0, update_needed: true }));
    for bad in [
        &br#"{"devices":1,"runs":0}"#[..],
        br#"{"devices":1,"runs":0,"update_needed":true,"x":1}"#,
        br#"{"devices":-1,"runs":0,"update_needed":false}"#,
        b"[]",
        b"",
    ] {
        assert_eq!(activity_of(bad), None, "{}", String::from_utf8_lossy(bad));
    }
}

// When an update goes in.

const DAY: Moment = Moment { idle: Some(Duration::from_secs(1)), activity: Some(Activity { devices: 1, runs: 0, update_needed: false }) };
const AWAY: Moment = Moment { idle: Some(Duration::from_secs(3600)), activity: Some(Activity { devices: 0, runs: 0, update_needed: false }) };

#[test]
fn a_refusal_by_the_relay_starts_an_update_at_once() {
    let mut waits = Waits::default();
    let refused = Moment { activity: Some(Activity { devices: 0, runs: 0, update_needed: true }), ..DAY };
    assert_eq!(due(&mut waits, &refused, false, Instant::now()), Some(Why::Relay), "whatever the hour, and with the switch off");
    // And the feed is asked at once, before the first check's minute is up.
    let started = Instant::now();
    assert!(check_due(None, started, started, false, true));
    assert!(!check_due(None, started, started, false, false));
}

#[test]
fn a_refusal_with_a_run_in_flight_waits_for_the_next_quiet_moment_and_no_longer_than_its_bound() {
    let mut waits = Waits::default();
    let busy = Moment { activity: Some(Activity { devices: 0, runs: 1, update_needed: true }), ..DAY };
    let start = Instant::now();
    assert_eq!(due(&mut waits, &busy, true, start), None, "a run in flight");
    assert_eq!(due(&mut waits, &busy, true, start + Duration::from_secs(60)), None);
    let ended = Moment { activity: Some(Activity { devices: 2, runs: 0, update_needed: true }), ..DAY };
    assert_eq!(due(&mut waits, &ended, true, start + Duration::from_secs(90)), Some(Why::Relay), "once it ends");
    let mut waits = Waits::default();
    assert_eq!(due(&mut waits, &busy, true, start), None);
    assert_eq!(due(&mut waits, &busy, true, start + RELAY_RUN_WAIT), Some(Why::Relay), "or after its bound");
}

#[test]
fn the_quiet_moment_gate_holds_and_the_switch_turns_it_off() {
    let mut waits = Waits::default();
    let now = Instant::now();
    assert_eq!(due(&mut waits, &AWAY, true, now), Some(Why::Quiet));
    assert_eq!(due(&mut waits, &AWAY, false, now), None, "Update automatically off");
    let connected = Moment { activity: Some(Activity { devices: 1, runs: 0, update_needed: false }), ..AWAY };
    assert_eq!(due(&mut waits, &connected, true, now), None, "a person connected");
    let working = Moment { activity: Some(Activity { devices: 0, runs: 1, update_needed: false }), ..AWAY };
    assert_eq!(due(&mut waits, &working, true, now), None, "a run in flight");
    assert_eq!(due(&mut waits, &DAY, true, now), None);
    waits.pressed = true;
    assert_eq!(due(&mut waits, &DAY, false, now), Some(Why::Pressed), "Restart goes at once, the drain waiting on the runs");
}

#[test]
fn a_press_with_nothing_to_install_ends_there_and_never_installs_a_later_build_unasked() {
    let now = Instant::now();
    let mut waits = Waits { pressed: true, ..Waits::default() };
    assert_eq!(press_found_nothing(&mut waits, true, true), None, "a staged build: the press installs it");
    assert!(waits.pressed);
    assert_eq!(press_found_nothing(&mut waits, false, true), Some(true), "the feed had nothing newer: up to date");
    assert!(!waits.pressed);
    assert_eq!(due(&mut waits, &DAY, true, now), None, "a build staged later waits for its own moment");
    let mut waits = Waits { pressed: true, ..Waits::default() };
    assert_eq!(press_found_nothing(&mut waits, false, false), Some(false), "the feed out of reach: said as a failed download");
    assert_eq!(press_found_nothing(&mut Waits::default(), false, true), None, "no press, nothing to say");
}

#[test]
fn a_press_is_shown_installing_before_its_ask_is_taken() {
    use crate::updates::host::{Here, Press, state};
    let dir = TempDir::new("update-take-press");
    let files = Files::under(dir.path());
    let press = Press::none();
    let here = Here { running: "0.0.0-staging.9", press: &press, moved: false };
    files.show(&Shown { phase: Phase::Current, version: None, code: None, checks: 0, pid: std::process::id() });
    files.put_ask(Asked::Install, 1).expect("the press");
    let installing = || {
        assert_eq!(files.ask(), Some(Asked::Install), "the ask is still there as Installing is written");
        assert_eq!(state(&files, &here)["state"], "restarting");
        files.show(&Shown { phase: Phase::Installing, version: None, code: None, checks: 0, pid: std::process::id() });
    };
    assert_eq!(take_ask(&files, &installing), Some(Asked::Install));
    assert_eq!(state(&files, &here)["state"], "restarting", "the window never reads the press as come to nothing");

    files.put_ask(Asked::Check, 2).expect("a check");
    assert_eq!(take_ask(&files, &|| panic!("a Check shows nothing")), Some(Asked::Check));
}

#[test]
fn a_failed_install_is_still_said_when_the_agent_starts_again() {
    let failed = |code: Code| Shown { phase: Phase::Failed, version: Some(String::from("0.0.0-staging.10")), code: Some(code), checks: 3, pid: 1 };
    assert_eq!(
        shown_at_start(Some(&failed(Code::Install))),
        (Phase::Failed, Some(String::from("0.0.0-staging.10")), Some(Code::Install)),
        "the install that ended the last run stays said: a press reads as failed and why, not as up to date"
    );
    assert_eq!(shown_at_start(Some(&failed(Code::Download))).0, Phase::Failed);
    assert_eq!(shown_at_start(Some(&failed(Code::NotWritable))).0, Phase::Current, "judged again as this run starts");
    let ready = Shown { phase: Phase::Ready, ..failed(Code::Install) };
    assert_eq!(shown_at_start(Some(&ready)), (Phase::Current, None, None));
    assert_eq!(shown_at_start(Some(&Shown { phase: Phase::Installing, ..ready })), (Phase::Current, None, None));
    assert_eq!(shown_at_start(None), (Phase::Current, None, None));
}

#[test]
fn the_drain_says_when_the_wait_for_runs_is_over() {
    let told = Cell::new(0);
    let runtime = FakeRuntime::new(&[1, 0], Duration::ZERO, Duration::ZERO);
    let ends = FakeEnds::default();
    drain::drain(&runtime, &ends, &quick(), &Kept::default(), &|| {
        told.set(told.get() + 1);
        assert!(ends.asked.lock().expect("asked").is_empty(), "before the stop");
    });
    assert_eq!(told.get(), 1);
}

// What the feed offers, and the checks before anything runs.

const FEED: &str = "https://link.example/download/desktop/latest.json";
const NEW: &str = "0.0.0-staging.8";

fn feed_of(version: &str, url: &str) -> Vec<u8> {
    serde_json::to_vec(&serde_json::json!({"version": version, "platforms": {"darwin-aarch64": {"url": url, "signature": "c2ln"}}})).expect("json")
}

#[test]
fn the_feed_offers_only_its_releases_own_file_in_a_known_form() {
    let feed = Url::parse(FEED).expect("a feed");
    let good = format!("https://link.example/download/desktop/releases/{NEW}/Sylo_{NEW}_aarch64.app.tar.gz");
    let offer = feed::offer(&feed, &feed_of(NEW, &good), "darwin-aarch64").expect("offered");
    assert_eq!(offer.version, NEW);
    assert!(feed::offer(&feed, &feed_of(NEW, &good), "darwin-x86_64").is_none(), "no entry for this Mac");
    assert!(feed::offer(&feed, &feed_of(NEW, "https://elsewhere.example/Sylo.app.tar.gz"), "darwin-aarch64").is_none());
    let older = "https://link.example/download/desktop/releases/0.0.0-staging.2/Sylo_0.0.0-staging.2_aarch64.app.tar.gz";
    assert!(feed::offer(&feed, &feed_of(NEW, older), "darwin-aarch64").is_none(), "another release's file");
    assert!(feed::offer(&feed, &feed_of("0.0.0-beta.8", &good), "darwin-aarch64").is_none());
    assert!(feed::offer(&feed, b"not json", "darwin-aarch64").is_none());
}

#[cfg(target_os = "macos")]
/// An updater archive holding one bundle whose Info.plist names `version`.
fn archive(version: &str) -> Vec<u8> {
    let plist = format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?><plist version=\"1.0\"><dict><key>CFBundleShortVersionString</key><string>{version}</string></dict></plist>"
    );
    let mut builder = tar::Builder::new(flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast()));
    for (path, body) in [("Sylo.app/Contents/Info.plist", plist.as_bytes()), ("Sylo.app/Contents/MacOS/sylo-desktop", b"#!/bin/sh\n")] {
        let mut header = tar::Header::new_gnu();
        header.set_size(body.len() as u64);
        header.set_mode(0o755);
        header.set_path(path).expect("a path");
        header.set_cksum();
        builder.append(&header, body).expect("an entry");
    }
    builder.into_inner().expect("the archive").finish().expect("gzipped")
}

#[cfg(target_os = "macos")]
struct Staging {
    key: TestKey,
    archive: Vec<u8>,
    offer: Offer,
    prefetched: Cell<u32>,
}

#[cfg(target_os = "macos")]
impl Staging {
    fn new() -> Self {
        let key = TestKey::new();
        let archive = archive(NEW);
        let url = Url::parse(&format!("https://link.example/download/desktop/releases/{NEW}/Sylo_{NEW}_aarch64.app.tar.gz")).expect("a url");
        let offer = Offer { version: String::from(NEW), url, signature: key.sign(&archive, NEW) };
        Self { key, archive, offer, prefetched: Cell::new(0) }
    }

    fn stage(&self, key: &str, this_apps: bool, folder: &Path) -> Result<Staged, Code> {
        let this_apps = move |_: &Path| this_apps;
        let prefetch = |_: &Path, _: &str| {
            self.prefetched.set(self.prefetched.get() + 1);
            Ok(())
        };
        let checks = Checks { key, this_apps: &this_apps, version_of: &crate::updates::bundle_version, prefetch: &prefetch };
        stage::stage(&self.archive, &self.offer, &checks, folder)
    }
}

#[cfg(target_os = "macos")]
#[test]
fn a_build_that_passes_every_check_is_staged_and_its_component_made_ready() {
    let dir = TempDir::new("update-stage");
    let staging = Staging::new();
    let staged = staging.stage(&staging.key.public(), true, &dir.path().join("bundle")).expect("staged");
    assert_eq!(staged.version, NEW);
    assert!(staged.bundle.join("Contents/Info.plist").is_file());
    assert_eq!(staging.prefetched.get(), 1);
}

#[cfg(target_os = "macos")]
#[test]
fn a_feed_key_swap_is_refused_and_nothing_runs() {
    let dir = TempDir::new("update-stage-key");
    let staging = Staging::new();
    // The archive signed by another key, as a feed with its own key would sign it: only the key compiled into the app counts.
    let other = TestKey::new();
    let swapped = Staging { offer: Offer { signature: other.sign(&staging.archive, NEW), ..staging.offer.clone() }, ..Staging::new() };
    assert_eq!(swapped.stage(&staging.key.public(), true, &dir.path().join("bundle")), Err(Code::Signature));
    assert_eq!(staging.stage(&other.public(), true, &dir.path().join("bundle")), Err(Code::Signature), "nor the feed's key against ours");
    // Signed by our key, but for another version than the feed names.
    let renamed = Staging { offer: Offer { signature: staging.key.sign(&staging.archive, "0.0.0-staging.9"), ..staging.offer.clone() }, ..Staging::new() };
    assert_eq!(renamed.stage(&staging.key.public(), true, &dir.path().join("bundle")), Err(Code::Signature));
    assert_eq!(swapped.prefetched.get() + staging.prefetched.get() + renamed.prefetched.get(), 0, "the prefetch never ran");
    assert!(!dir.path().join("bundle").exists(), "nothing was even unpacked");
}

#[cfg(target_os = "macos")]
#[test]
fn a_bundle_signed_by_another_team_is_refused_and_never_run() {
    let dir = TempDir::new("update-stage-team");
    let staging = Staging::new();
    assert_eq!(staging.stage(&staging.key.public(), false, &dir.path().join("bundle")), Err(Code::Publisher));
    assert_eq!(staging.prefetched.get(), 0, "the prefetch never ran on a failed check");
    // Security's own check, on a bundle Apple signed: another team's, never this app's.
    assert!(!crate::updates::this_apps(Path::new("/System/Applications/Calculator.app")));
}

#[cfg(target_os = "macos")]
#[test]
fn a_bundle_naming_another_version_than_it_was_signed_for_is_refused() {
    let dir = TempDir::new("update-stage-version");
    let staging = Staging::new();
    let other = archive("0.0.0-staging.7");
    let relabelled = Staging { offer: Offer { signature: staging.key.sign(&other, NEW), ..staging.offer.clone() }, archive: other, ..Staging::new() };
    assert_eq!(relabelled.stage(&staging.key.public(), true, &dir.path().join("bundle")), Err(Code::Publisher));
    assert_eq!(relabelled.prefetched.get(), 0);
}

#[cfg(target_os = "macos")]
#[test]
fn the_prefetch_output_is_its_version_line_alone() {
    let dir = TempDir::new("update-prefetch");
    let script = |name: &str, body: &str| -> PathBuf {
        let path = dir.path().join(name);
        fs::write(&path, format!("#!/bin/sh\n{body}\n")).expect("a script");
        fs::set_permissions(&path, std::os::unix::fs::PermissionsExt::from_mode(0o755)).expect("executable");
        path
    };
    let wait = Duration::from_secs(5);
    assert_eq!(stage::run_prefetch(&script("good", &format!("[ \"$1\" = --home-prefetch ] && echo {NEW}")), NEW, wait), Ok(()));
    assert_eq!(stage::run_prefetch(&script("other", "echo 0.0.0-staging.9"), NEW, wait), Err(Code::Component));
    assert_eq!(stage::run_prefetch(&script("more", &format!("echo {NEW}; echo more")), NEW, wait), Err(Code::Component));
    assert_eq!(stage::run_prefetch(&script("fails", &format!("echo {NEW}; exit 1")), NEW, wait), Err(Code::Component));
    // Nothing of the agent's environment reaches it but HOME and TMPDIR.
    // (`env` lists what it was given; the shell adds PWD, SHLVL and `_` itself.)
    let leak = script("env", &format!("[ -z \"$(env | grep -v -e ^HOME= -e ^TMPDIR= -e ^PWD= -e ^SHLVL= -e ^_=)\" ] && echo {NEW}"));
    assert_eq!(stage::run_prefetch(&leak, NEW, wait), Ok(()));
    let slow = script("slow", "while :; do :; done");
    let started = Instant::now();
    assert_eq!(stage::run_prefetch(&slow, NEW, Duration::from_millis(300)), Err(Code::Component));
    assert!(started.elapsed() < Duration::from_secs(3), "ended at its wait");
}

// Installing, health and going back.

const FROM: &str = "0.0.0-staging.7";

#[cfg(target_os = "macos")]
/// A home with an installed app and its storage, as the agent finds them.
struct Mac {
    dir: TempDir,
    files: Files,
}

#[cfg(target_os = "macos")]
impl Mac {
    fn new(name: &str) -> Self {
        let dir = TempDir::new(name);
        let files = Files::under(&dir.path().join("home"));
        files.make().expect("the update folder");
        fs::create_dir_all(dir.path().join("home/do")).expect("the storage");
        fs::write(dir.path().join("home/do/db"), b"old rows").expect("rows");
        Self::bundle(&dir.path().join("Applications/Sylo.app"), FROM);
        Self { dir, files }
    }

    fn bundle(at: &Path, version: &str) {
        fs::create_dir_all(at).expect("a bundle");
        fs::write(at.join("version"), version).expect("its version");
    }

    fn installed(&self) -> PathBuf {
        self.dir.path().join("Applications/Sylo.app")
    }

    fn objects(&self) -> PathBuf {
        self.dir.path().join("home/do")
    }

    /// The new build installed over the old one, as `finish` does, at a quiet moment.
    fn install_new(&self) {
        self.install_new_for(Why::Quiet);
    }

    fn install_new_for(&self, why: Why) {
        let staged = self.files.folder().join("bundle/Sylo.app");
        Self::bundle(&staged, NEW);
        assert!(install_staged(
            &self.files,
            &self.objects(),
            &Staged { version: String::from(NEW), bundle: staged },
            &self.installed(),
            FROM,
            why,
            &Kept::default()
        ));
    }
}

#[cfg(target_os = "macos")]
fn version_file(bundle: &Path) -> Option<String> {
    fs::read_to_string(bundle.join("version")).ok()
}

#[cfg(target_os = "macos")]
const JUDGE: Judge<'static> = Judge { this_apps: &|_| true, version_of: &version_file };

#[cfg(target_os = "macos")]
#[test]
fn an_install_copies_the_storage_swaps_the_bundles_and_leaves_the_new_build_on_probation() {
    let mac = Mac::new("update-install");
    mac.install_new();
    assert_eq!(version_file(&mac.installed()).as_deref(), Some(NEW));
    let pending = mac.files.record().pending.expect("on probation");
    assert_eq!((pending.from.as_str(), pending.to.as_str()), (FROM, NEW));
    assert_eq!(version_file(&pending.previous).as_deref(), Some(FROM), "the replaced bundle waits in the agent's folder");
    assert!(pending.previous.starts_with(mac.files.folder()));
    assert_eq!(fs::read(pending.snapshot.join("db")).expect("the copy"), b"old rows");
    assert!(!pending.pressed, "a quiet moment's: nobody pressed Restart");
    let log = Kept::default();
    assert_eq!(on_start(&mac.files, &mac.objects(), NEW, &JUDGE, &log), Start::Probation(Pending { starts: 1, ..pending }));
}

#[cfg(target_os = "macos")]
#[test]
fn an_install_the_person_pressed_restart_for_says_so_in_the_record_the_window_reads() {
    let mac = Mac::new("update-install-pressed");
    mac.install_new_for(Why::Pressed);
    assert!(mac.files.record().pending.expect("on probation").pressed);
}

/// A runtime whose object never starts, or one that answers at once.
struct Health(bool);

impl Runtime for Health {
    fn activity(&self) -> Option<Activity> {
        self.0.then(Activity::default)
    }

    fn notice_update(&self) -> Option<u16> {
        None
    }
}

#[cfg(target_os = "macos")]
#[test]
fn a_failed_health_check_rolls_back_to_exactly_the_version_the_person_had() {
    let mac = Mac::new("update-unhealthy");
    mac.install_new();
    // The new runtime migrated the storage, and its object never started.
    fs::write(mac.objects().join("db"), b"migrated rows").expect("migrated");
    let stop = Stop::default();
    let started = Instant::now();
    assert!(!probe(&Health(false), &stop, Duration::from_millis(300), Duration::from_millis(50)));
    assert!(started.elapsed() < Duration::from_secs(2));
    let log = Kept::default();
    assert!(roll_back(&mac.files, &mac.objects(), &JUDGE, &log));
    assert_eq!(version_file(&mac.installed()).as_deref(), Some(FROM), "the version the person had, in place");
    assert_eq!(fs::read(mac.objects().join("db")).expect("rows"), b"old rows", "with the storage it had");
    let record = mac.files.record();
    assert!(record.pending.is_none() && record.refused(NEW), "and the version gone back from is never taken again");
    assert!(!mac.files.folder().join("bundle").exists() && !mac.files.folder().join("snapshot").exists(), "nothing of it left");
    assert!(log.has("home.update.rolled_back"));
    assert!(!super::version::may_install("staging", FROM, record.highest.as_deref(), FROM), "never a downgrade below what it had");
}

#[cfg(target_os = "macos")]
#[test]
fn a_rollback_goes_only_to_the_version_replaced() {
    let mac = Mac::new("update-rollback-only");
    mac.install_new();
    let pending = mac.files.record().pending.expect("pending");
    // Something else put an older build where the replaced one waits.
    fs::write(pending.previous.join("version"), "0.0.0-staging.1").expect("older");
    let log = Kept::default();
    assert!(!roll_back(&mac.files, &mac.objects(), &JUDGE, &log));
    assert_eq!(version_file(&mac.installed()).as_deref(), Some(NEW), "nothing changed");
    assert!(log.has("home.update.rollback_refused"));
    // And one that isn't this app's own code is refused the same.
    fs::write(pending.previous.join("version"), FROM).expect("the right number");
    let foreign = Judge { this_apps: &|_| false, version_of: &version_file };
    assert!(!roll_back(&mac.files, &mac.objects(), &foreign, &log));
    assert_eq!(version_file(&mac.installed()).as_deref(), Some(NEW));
}

#[cfg(target_os = "macos")]
#[test]
fn a_build_that_keeps_failing_to_start_goes_back_by_itself() {
    let mac = Mac::new("update-starts");
    mac.install_new();
    let log = Kept::default();
    for start in 1..=MAX_STARTS {
        assert!(matches!(on_start(&mac.files, &mac.objects(), NEW, &JUDGE, &log), Start::Probation(pending) if pending.starts == start));
    }
    assert_eq!(on_start(&mac.files, &mac.objects(), NEW, &JUDGE, &log), Start::RolledBack);
    assert_eq!(version_file(&mac.installed()).as_deref(), Some(FROM));
}

#[cfg(target_os = "macos")]
#[test]
fn an_agent_that_ended_mid_rollback_finishes_it_on_the_old_build() {
    let mac = Mac::new("update-half-back");
    mac.install_new();
    let pending = mac.files.record().pending.expect("pending");
    // The bundles were swapped back, and the agent ended before the storage and the record.
    super::install::swap(&pending.previous, &pending.installed).expect("swapped back");
    fs::write(mac.objects().join("db"), b"migrated rows").expect("migrated");
    assert_eq!(on_start(&mac.files, &mac.objects(), FROM, &JUDGE, &Kept::default()), Start::Normal);
    assert_eq!(fs::read(mac.objects().join("db")).expect("rows"), b"old rows");
    assert!(mac.files.record().refused(NEW));
}

#[cfg(target_os = "macos")]
#[test]
fn a_healthy_build_is_committed_and_what_it_replaced_goes() {
    let mac = Mac::new("update-healthy");
    mac.install_new();
    assert!(probe(&Health(true), &Stop::default(), Duration::from_secs(1), Duration::from_millis(10)));
    let runtime = mac.dir.path().join("home/runtime");
    for folder in ["1.20260926.1", "1.20261001.1", "fixture"] {
        fs::create_dir_all(runtime.join(folder)).expect("a component");
    }
    commit(&mac.files, &runtime, &["1.20261001.1", "fixture"], &Kept::default());
    let record = mac.files.record();
    assert_eq!(record.highest.as_deref(), Some(NEW));
    assert!(record.pending.is_none());
    assert!(!mac.files.folder().join("bundle").exists() && !mac.files.folder().join("snapshot").exists());
    assert!(!runtime.join("1.20260926.1").exists() && runtime.join("1.20261001.1").exists() && runtime.join("fixture").exists());
    assert_eq!(on_start(&mac.files, &mac.objects(), NEW, &JUDGE, &Kept::default()), Start::Normal);
}

#[cfg(target_os = "macos")]
#[test]
fn the_record_is_the_agents_alone_and_refuses_a_file_others_could_change() {
    let mac = Mac::new("update-record");
    let mut record = Record::default();
    record.refuse(NEW);
    mac.files.put_record(&record).expect("written");
    let path = mac.files.folder().join(super::record::RECORD);
    assert_eq!(fs::metadata(&path).map(|found| std::os::unix::fs::PermissionsExt::mode(&found.permissions()) & 0o777).ok(), Some(0o600));
    assert!(mac.files.record().refused(NEW));
    fs::set_permissions(&path, std::os::unix::fs::PermissionsExt::from_mode(0o666)).expect("opened up");
    assert_eq!(mac.files.record(), Record::default(), "a record anyone could write is no record");
    for _ in 0..40 {
        record.refuse(&format!("0.0.0-staging.{}", record.refused.len() + 100));
    }
    assert_eq!(record.refused.len(), 16, "only the newest are kept");
}

#[test]
fn a_new_builds_health_is_its_objects_answer_within_its_probation() {
    let started = Instant::now();
    assert!(!probe(&Health(false), &Stop::default(), Duration::from_millis(300), Duration::from_millis(50)), "an object that never starts");
    assert!(started.elapsed() < Duration::from_secs(2), "given its time and no more");
    assert!(probe(&Health(true), &Stop::default(), Duration::from_secs(1), Duration::from_millis(10)));
    let stopped = Stop::default();
    stopped.request();
    assert!(!probe(&Health(true), &stopped, Duration::from_secs(1), Duration::from_millis(10)), "an agent asked to stop looks no more");
}

/// This build as a PC's staging release knows itself: its run stamped again as build metadata, which no version the feed or the record names carries.
const FROM_BUILT: &str = "0.0.0-staging.7+7";
const NEW_BUILT: &str = "0.0.0-staging.8+8";

#[test]
fn a_build_that_knows_itself_with_build_metadata_finds_the_update_its_record_names() {
    let dir = TempDir::new("update-build-metadata");
    let home = dir.path().join("home");
    crate::home::private_folder(&home).expect("the home");
    let files = Files::under(&home);
    files.make().expect("the update folder");
    let pending = Pending {
        from: String::from(FROM),
        to: String::from(NEW),
        installed: dir.path().join("app"),
        previous: files.folder().join("bundle").join("previous"),
        snapshot: files.folder().join("snapshot"),
        at: 1,
        starts: 0,
        pressed: false,
    };
    files.put_record(&Record { pending: Some(pending.clone()), ..Record::default() }).expect("written");
    let (objects, log) = (home.join("do"), Kept::default());
    let judge = Judge { this_apps: &|_| false, version_of: &|_| None };
    assert_eq!(on_start(&files, &objects, NEW_BUILT, &judge, &log), Start::Probation(Pending { starts: 1, ..pending }), "the new build is on probation");
    // The build it replaced starts again, as when a rollback ended before its record said so: the update ends as gone back from.
    assert_eq!(on_start(&files, &objects, FROM_BUILT, &judge, &log), Start::Normal);
    let record = files.record();
    assert!(record.pending.is_none() && record.refused(NEW));
    assert!(log.has("home.update.rolled_back") && !log.has("home.update.pending_dropped"), "never dropped as an update of neither build");
}
