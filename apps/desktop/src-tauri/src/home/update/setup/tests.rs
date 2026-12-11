//! A PC's update, with its setup and its app's folder in a test's own temporary folders: a program that runs stands in for the setup and for the app, as this
//! test program copied there and run waiting, so nothing here starts a real setup or touches an installed app.

use std::cell::RefCell;
use std::fs;
use std::os::windows::fs::OpenOptionsExt as _;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use tauri::Url;

use super::{
    Checks, Staged, clear_replaced, install_staged, installing, keep, put_back, reopen_window, restore, snapshot, stage, this_apps, version_of, writable,
};
use crate::hands::testing::TempDir;
use crate::home::logs::Sink;
use crate::home::private;
use crate::home::update::feed::{self, Offer};
use crate::home::update::record::{Code, Files, Record};
use crate::home::update::version::may_install;
use crate::home::update::{Judge, MAX_STARTS, Start, Why, commit, on_start, roll_back};
use crate::updates::testing::TestKey;

const FROM: &str = "0.0.0-staging.7";
const NEW: &str = "0.0.0-staging.8";
/// The same builds as each knows itself: a PC's staging release stamps its run again as build metadata, for Windows' fourth part.
const FROM_BUILT: &str = "0.0.0-staging.7+7";
const NEW_BUILT: &str = "0.0.0-staging.8+8";
/// The helper's flag: how long a copy of this test program run as the setup or the app waits before it ends.
const WAIT_FOR: &str = "SYLO_TEST_UPDATE_WAIT_MS";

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

/// A copy of this test program, run as the setup or the app: it waits as long as it is told and ends. Run as an ordinary test, it does nothing.
#[test]
fn waiting_helper() {
    let Some(wait) = std::env::var(WAIT_FOR).ok().and_then(|wait| wait.parse::<u64>().ok()) else { return };
    std::thread::sleep(Duration::from_millis(wait));
    std::process::exit(0);
}

/// This test program's own name, which the app's folder holds its program by.
fn program_name() -> PathBuf {
    PathBuf::from(std::env::current_exe().expect("this test program").file_name().expect("a name"))
}

/// A copy of this test program at `path`, run waiting, which holds its file as a running program does.
fn running_copy(path: &Path) -> Child {
    fs::copy(std::env::current_exe().expect("this test program"), path).expect("a copy");
    let child = Command::new(path)
        .args(["--exact", "home::update::setup::tests::waiting_helper", "--nocapture", "-q"])
        .env(WAIT_FOR, "60000")
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .expect("started");
    let until = Instant::now() + Duration::from_secs(20);
    while !super::running(path) && Instant::now() < until {
        std::thread::sleep(Duration::from_millis(20));
    }
    child
}

fn ended(mut child: Child) {
    let _ = child.kill();
    let _ = child.wait();
}

/// A home with an installed app, its storage and its update folder, as the agent finds them on a PC.
struct Pc {
    dir: TempDir,
    files: Files,
}

impl Pc {
    fn new(name: &str) -> Self {
        let dir = TempDir::new(name);
        let home = dir.path().join("home");
        private::folder(&home).expect("the home");
        let files = Files::under(&home);
        files.make().expect("the update folder");
        private::folder(&home.join("do")).expect("the storage");
        fs::write(home.join("do").join("db.sqlite"), b"old rows").expect("rows");
        private::folder(&home.join("do").join("inner")).expect("a folder of it");
        fs::write(home.join("do").join("inner").join("more.sqlite"), b"more old rows").expect("rows");
        let installed = dir.path().join("Sylo Staging");
        fs::create_dir_all(installed.join("home")).expect("the app's folder");
        fs::write(installed.join(program_name()), FROM).expect("its program");
        fs::write(installed.join("uninstall.exe"), "the old uninstaller").expect("its uninstaller");
        fs::write(installed.join("home").join("config.capnp"), "the old bundle").expect("its bundle");
        Self { dir, files }
    }

    fn installed(&self) -> PathBuf {
        self.dir.path().join("Sylo Staging")
    }

    fn objects(&self) -> PathBuf {
        self.dir.path().join("home").join("do")
    }

    fn staging(&self) -> PathBuf {
        self.files.folder().join("bundle")
    }

    /// A setup staged, as the agent's check leaves one.
    fn staged(&self) -> Staged {
        private::folder(&self.staging()).expect("the staging folder");
        let setup = self.staging().join("setup.exe");
        fs::write(&setup, b"MZ the new build's setup").expect("a setup");
        Staged { version: String::from(NEW), bundle: setup }
    }

    /// The new build installed over the old one, as its setup does once `install_staged` started it.
    fn install_new(&self, why: Why) -> Vec<PathBuf> {
        let started = RefCell::new(Vec::new());
        let start = |setup: &Path| {
            started.borrow_mut().push(setup.to_path_buf());
            Ok(())
        };
        assert!(install_staged(&self.files, &self.objects(), &self.staged(), &self.installed(), FROM, why, &Kept::default(), &start));
        fs::write(self.installed().join(program_name()), NEW).expect("the new program");
        fs::write(self.installed().join("home").join("config.capnp"), "the new bundle").expect("the new bundle");
        fs::write(self.installed().join("added-by-the-new-build.dll"), "x").expect("a file of the new build's");
        started.into_inner()
    }

    fn program(&self) -> String {
        fs::read_to_string(self.installed().join(program_name())).expect("the program")
    }
}

fn read(path: &Path) -> String {
    fs::read_to_string(path).expect("read")
}

/// The judge of a test's kept files: its program there, at the version written beside it.
const JUDGE: Judge<'static> = Judge { this_apps: &|previous| previous.join(program_name()).is_file(), version_of: &version_of };

#[test]
fn an_install_copies_the_storage_keeps_the_apps_files_and_starts_the_setup() {
    let pc = Pc::new("update-install-pc");
    let started = pc.install_new(Why::Quiet);
    assert_eq!(started, [pc.staging().join("setup.exe")], "the staged setup, once");
    let pending = pc.files.record().pending.expect("on probation");
    assert_eq!((pending.from.as_str(), pending.to.as_str()), (FROM, NEW));
    assert_eq!(pending.installed, pc.installed());
    assert_eq!(pending.previous, pc.staging().join("previous"));
    assert_eq!(read(&pending.previous.join(program_name())), FROM, "the app's own files, kept in the agent's folder");
    assert_eq!(read(&pending.previous.join("home").join("config.capnp")), "the old bundle");
    assert_eq!(version_of(&pending.previous).as_deref(), Some(FROM));
    assert_eq!(read(&pending.snapshot.join("inner").join("more.sqlite")), "more old rows", "and the storage, whole");
    assert!(!pc.files.folder().join("reopen.json").exists(), "a quiet moment's update opens no window");
    let log = Kept::default();
    assert!(matches!(on_start(&pc.files, &pc.objects(), NEW, &JUDGE, &log), Start::Probation(pending) if pending.starts == 1));
}

#[test]
fn a_setup_that_wont_start_leaves_the_build_as_it_was() {
    let pc = Pc::new("update-install-pc-fails");
    let log = Kept::default();
    let refuses = |_: &Path| Err(std::io::Error::from(std::io::ErrorKind::PermissionDenied));
    assert!(!install_staged(&pc.files, &pc.objects(), &pc.staged(), &pc.installed(), FROM, Why::Pressed, &log, &refuses));
    assert!(log.has("home.update.install_failed"));
    assert_eq!(pc.files.record().pending, None, "nothing under way");
    assert!(!pc.files.folder().join("snapshot").exists() && !pc.staging().join("previous").exists(), "nothing kept for it");
    assert!(!pc.files.folder().join("reopen.json").exists());
    assert_eq!(pc.program(), FROM);
}

#[test]
fn a_press_of_restart_opens_the_new_builds_window_once() {
    let pc = Pc::new("update-reopen");
    pc.install_new(Why::Pressed);
    let opened = RefCell::new(0);
    let open = || {
        *opened.borrow_mut() += 1;
        Ok(())
    };
    assert!(reopen_window(&pc.files, &open));
    assert!(!reopen_window(&pc.files, &open), "once");
    assert_eq!(*opened.borrow(), 1);
    let other = Pc::new("update-reopen-none");
    other.install_new(Why::Relay);
    assert!(!reopen_window(&other.files, &open), "the relay's refusal installs unseen");
}

#[test]
fn a_failed_health_check_puts_back_the_storage_and_the_apps_own_files() {
    let pc = Pc::new("update-unhealthy-pc");
    pc.install_new(Why::Quiet);
    fs::write(pc.objects().join("db.sqlite"), b"migrated rows").expect("migrated");
    fs::write(pc.objects().join("a-new-table"), b"x").expect("a new file");
    // The new build's program runs, as the agent that goes back is it: Windows won't overwrite it.
    let program = pc.installed().join(program_name());
    let child = running_copy(&program);
    let log = Kept::default();
    assert!(roll_back(&pc.files, &pc.objects(), &JUDGE, &log), "{:?}", log.0.lock().expect("the log"));
    assert!(log.has("home.update.rolled_back"));
    assert_eq!(fs::read(&program).expect("the program"), FROM.as_bytes(), "the version the person had, in place");
    assert_eq!(read(&pc.installed().join("home").join("config.capnp")), "the old bundle");
    assert_eq!(read(&pc.installed().join("uninstall.exe")), "the old uninstaller");
    assert!(!pc.installed().join("added-by-the-new-build.dll").exists(), "nothing of the newer build's left");
    assert_eq!(fs::read(pc.objects().join("db.sqlite")).expect("rows"), b"old rows", "with the storage it had");
    assert!(!pc.objects().join("a-new-table").exists());
    let record = pc.files.record();
    assert!(record.pending.is_none() && record.refused(NEW), "and the version gone back from is never taken again");
    assert!(!pc.staging().exists() && !pc.files.folder().join("snapshot").exists(), "nothing of it left in the agent's folder");
    let aside: Vec<PathBuf> =
        fs::read_dir(pc.installed()).expect("the folder").flatten().map(|entry| entry.path()).filter(|path| super::is_replaced(path)).collect();
    assert_eq!(aside.len(), 1, "the running program renamed aside");
    clear_replaced(&pc.installed());
    assert_eq!(fs::read_dir(pc.installed()).expect("the folder").count(), 4, "it can't go while it runs");
    ended(child);
    clear_replaced(&pc.installed());
    assert_eq!(fs::read_dir(pc.installed()).expect("the folder").count(), 3, "the next start removes it, leaving the program, its uninstaller and the bundle");
}

/// What a scan of a program that just began is to the rollback: the file open, shared for reading and writing but not for a rename, until the scan ends.
/// The test holds the running program so for 300 ms, as an intermittent Windows runner did for a moment (ERROR_SHARING_VIOLATION on the rename aside).
#[test]
fn a_rollback_waits_out_a_hold_on_the_running_program_that_lasts_a_moment() {
    const SHARE_READ_AND_WRITE: u32 = 0b11;
    let pc = Pc::new("update-held-pc");
    pc.install_new(Why::Quiet);
    let program = pc.installed().join(program_name());
    let child = running_copy(&program);
    let scan = fs::OpenOptions::new().read(true).share_mode(SHARE_READ_AND_WRITE).open(&program).expect("held");
    let ends = std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(300));
        drop(scan);
    });
    let log = Kept::default();
    assert!(roll_back(&pc.files, &pc.objects(), &JUDGE, &log), "{:?}", log.0.lock().expect("the log"));
    ends.join().expect("the scan ended");
    assert_eq!(fs::read(&program).expect("the program"), FROM.as_bytes(), "the version the person had, in place");
    ended(child);
    clear_replaced(&pc.installed());
}

/// What the agent reports of an update that couldn't go back (`keeper::report::own`), said where a PC's goes wrong as a Mac's says it.
#[test]
fn a_rollback_that_cant_put_the_storage_or_the_files_back_says_so() {
    let pc = Pc::new("update-restore-failed-pc");
    pc.install_new(Why::Quiet);
    // Something holds a file of the storage open, so it can't be moved aside for the copy.
    let held = fs::OpenOptions::new().read(true).share_mode(0).open(pc.objects().join("db.sqlite")).expect("held");
    let log = Kept::default();
    assert!(!roll_back(&pc.files, &pc.objects(), &JUDGE, &log));
    assert!(log.has("home.update.restore_failed"));
    assert_eq!(pc.program(), NEW, "nothing put back over storage it couldn't go back to");
    drop(held);
    // The app's folder lost its program: the kept files aren't put anywhere that isn't it.
    let other = Pc::new("update-rollback-failed-pc");
    other.install_new(Why::Quiet);
    fs::remove_file(other.installed().join(program_name())).expect("removed");
    let log = Kept::default();
    assert!(!roll_back(&other.files, &other.objects(), &JUDGE, &log));
    assert!(log.has("home.update.rollback_failed"));
    for event in ["home.update.restore_failed", "home.update.rollback_failed", "home.update.rolled_back"] {
        assert!(include_str!("../../keeper/report/own.rs").contains(&format!("event: \"{event}\"")), "{event} is one the agent reports");
    }
}

#[test]
fn a_rollback_goes_only_to_the_version_replaced_and_only_into_the_apps_folder() {
    let pc = Pc::new("update-rollback-only-pc");
    pc.install_new(Why::Quiet);
    let pending = pc.files.record().pending.expect("pending");
    let log = Kept::default();
    private::write_whole(&pc.staging().join("previous.new"), &pc.staging().join("previous.json"), br#"{"version":"0.0.0-staging.1"}"#).expect("older");
    assert!(!roll_back(&pc.files, &pc.objects(), &JUDGE, &log));
    assert!(log.has("home.update.rollback_refused"));
    assert_eq!(pc.program(), NEW, "nothing changed");
    // Files kept as this app's that this program isn't among are never put anywhere.
    let stranger = pc.dir.path().join("stranger");
    fs::create_dir_all(&stranger).expect("a folder");
    assert!(put_back(&pending.previous, &stranger).is_err());
    assert!(fs::read_dir(&stranger).expect("the folder").next().is_none(), "nothing copied into a folder that isn't the app's");
}

#[test]
fn a_build_that_keeps_failing_to_start_goes_back_by_itself() {
    let pc = Pc::new("update-starts-pc");
    pc.install_new(Why::Quiet);
    let log = Kept::default();
    for start in 1..=MAX_STARTS {
        assert!(matches!(on_start(&pc.files, &pc.objects(), NEW, &JUDGE, &log), Start::Probation(pending) if pending.starts == start));
    }
    assert_eq!(on_start(&pc.files, &pc.objects(), NEW, &JUDGE, &log), Start::RolledBack);
    assert_eq!(pc.program(), FROM);
    assert!(log.has("home.update.probation_starts") && log.has("home.update.rolled_back"));
}

#[test]
fn an_agent_of_the_old_build_while_its_setup_runs_ends_at_once_and_after_it_finishes_the_update() {
    let pc = Pc::new("update-installing");
    pc.install_new(Why::Quiet);
    // The setup runs: an agent the login task starts, on either build, touches nothing; on the new one it is on probation as usual.
    let setup = running_copy(&pc.staging().join("setup.exe"));
    assert!(installing(&pc.files, FROM), "the old build's agent ends");
    assert!(!installing(&pc.files, NEW), "the new build's, which the setup starts, goes on");
    ended(setup);
    assert!(!installing(&pc.files, FROM), "once the setup ended");
    // A setup that ended without putting the new build in place: the old build starts again, and the update is over as one gone back.
    fs::write(pc.installed().join(program_name()), FROM).expect("the old program still there");
    assert_eq!(on_start(&pc.files, &pc.objects(), FROM, &JUDGE, &Kept::default()), Start::Normal);
    assert!(pc.files.record().pending.is_none() && pc.files.record().refused(NEW));
    assert!(!installing(&Files::under(&pc.dir.path().join("elsewhere")), FROM), "no record, nothing under way");
}

#[test]
fn a_healthy_build_is_committed_and_what_it_replaced_goes() {
    let pc = Pc::new("update-healthy-pc");
    pc.install_new(Why::Quiet);
    let runtime = pc.dir.path().join("home").join("runtime");
    for folder in ["1.20260926.1", "1.20261001.1", "fixture"] {
        fs::create_dir_all(runtime.join(folder)).expect("a component");
    }
    commit(&pc.files, &runtime, &["1.20261001.1", "fixture"], &Kept::default());
    let record = pc.files.record();
    assert_eq!(record.highest.as_deref(), Some(NEW));
    assert!(record.pending.is_none());
    assert!(!pc.staging().exists() && !pc.files.folder().join("snapshot").exists(), "the setup, the kept files and the copy all go");
    assert!(!runtime.join("1.20260926.1").exists() && runtime.join("1.20261001.1").exists());
    assert_eq!(on_start(&pc.files, &pc.objects(), NEW, &JUDGE, &Kept::default()), Start::Normal);
}

#[test]
fn a_build_that_knows_itself_with_build_metadata_takes_the_feeds_newer_build_end_to_end() {
    let pc = Pc::new("update-build-metadata-pc");
    let feed = Url::parse("https://link.example/download/desktop/latest.json").expect("a feed");
    let setup = format!("https://link.example/download/desktop/releases/{NEW}/Sylo_{NEW}_x64-setup.exe");
    let body = serde_json::to_vec(&serde_json::json!({"version": NEW, "platforms": {"windows-x86_64": {"url": setup, "signature": "c2ln"}}})).expect("json");
    // What the feed offers a build running `running`, as the agent's check takes it.
    let offered = |running: &str| {
        let record = pc.files.record();
        let takes = |offer: &Offer| may_install("staging", running, record.highest.as_deref(), &offer.version) && !record.refused(&offer.version);
        feed::offer(&feed, &body, feed::platform()).filter(takes).map(|offer| offer.version)
    };
    assert_eq!(offered(FROM_BUILT).as_deref(), Some(NEW), "the newer build is taken");
    // Installed from the version the agent records, `FROM`; its setup runs, then the new build's agent starts.
    pc.install_new(Why::Quiet);
    let running = running_copy(&pc.staging().join("setup.exe"));
    assert!(installing(&pc.files, FROM_BUILT), "an agent of the old build ends at once");
    assert!(!installing(&pc.files, NEW_BUILT), "the new build's goes on");
    ended(running);
    let log = Kept::default();
    assert!(matches!(on_start(&pc.files, &pc.objects(), NEW_BUILT, &JUDGE, &log), Start::Probation(pending) if pending.starts == 1), "on probation");
    commit(&pc.files, &pc.dir.path().join("home").join("runtime"), &[], &log);
    assert_eq!(pc.files.record().highest.as_deref(), Some(NEW));
    assert_eq!(on_start(&pc.files, &pc.objects(), NEW_BUILT, &JUDGE, &log), Start::Normal);
    assert_eq!(offered(NEW_BUILT), None, "and the same build isn't taken again");
    assert!(!log.has("home.update.pending_dropped"));
}

#[test]
fn the_storage_is_copied_whole_and_put_back_whole() {
    let pc = Pc::new("update-snapshot-pc");
    let copy = pc.files.folder().join("snapshot");
    snapshot(&pc.objects(), &copy).expect("copied");
    fs::write(pc.objects().join("db.sqlite"), b"migrated rows").expect("migrated");
    assert_eq!(fs::read(copy.join("db.sqlite")).expect("the copy"), b"old rows", "the copy kept the old storage");
    let found = private::look(&copy.join("inner").join("more.sqlite")).expect("there");
    assert!(found.own && found.private, "the copy is the person's alone, as the storage is: {found:?}");
    restore(&pc.objects(), &copy).expect("put back");
    assert_eq!(fs::read(pc.objects().join("db.sqlite")).expect("restored"), b"old rows");
    assert!(!copy.exists() && !pc.dir.path().join("home").join("do.replaced").exists(), "nothing left beside it");
}

/// A junction at `link` to `target`, which needs no privilege, as `mklink /J` makes it.
fn junction(link: &Path, target: &Path) -> bool {
    Command::new("cmd")
        .args(["/C", "mklink", "/J"])
        .arg(link)
        .arg(target)
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .is_ok_and(|status| status.success())
}

#[test]
fn storage_or_an_app_folder_holding_a_link_is_never_copied_through_it() {
    let pc = Pc::new("update-snapshot-link");
    let elsewhere = pc.dir.path().join("elsewhere");
    fs::create_dir_all(&elsewhere).expect("a folder");
    if !junction(&pc.objects().join("linked"), &elsewhere) {
        eprintln!("no junction could be made here");
        return;
    }
    assert!(snapshot(&pc.objects(), &pc.files.folder().join("snapshot")).is_err());
    assert!(!pc.files.folder().join("snapshot").exists(), "and nothing of it is left");
    assert!(!writable(&pc.objects().join("linked")), "nor is the app replaced through one");
    assert!(junction(&pc.installed().join("linked"), &elsewhere));
    assert!(keep(&pc.installed(), &pc.staging().join("previous"), FROM).is_err());
}

#[test]
fn only_the_persons_own_plain_folder_is_one_the_app_can_be_replaced_in() {
    let pc = Pc::new("update-writable-pc");
    assert!(writable(&pc.installed()));
    assert!(fs::read_dir(pc.installed()).expect("the folder").flatten().all(|entry| !entry.file_name().to_string_lossy().contains("probe")), "nothing left");
    assert!(!writable(&pc.dir.path().join("missing")));
    // A folder anyone may read and nobody may write, as an install the person can't change is. Not System32: a runner may run elevated.
    let read_only = pc.dir.path().join("read-only");
    fs::create_dir_all(&read_only).expect("a folder");
    assert!(icacls(&read_only, &["/inheritance:r", "/grant:r", "*S-1-1-0:(OI)(CI)RX"]), "its DACL set");
    assert!(!writable(&read_only), "a folder this person can't write in");
    assert!(icacls(&read_only, &["/reset"]), "its DACL put back, so the test's folder can go");
}

fn icacls(path: &Path, args: &[&str]) -> bool {
    Command::new("icacls").arg(path).args(args).stdout(Stdio::null()).stderr(Stdio::null()).status().is_ok_and(|status| status.success())
}

#[test]
fn the_kept_files_are_this_apps_only_with_its_program() {
    let pc = Pc::new("update-this-apps");
    let previous = pc.staging().join("previous");
    private::folder(&pc.staging()).expect("the staging folder");
    keep(&pc.installed(), &previous, FROM).expect("kept");
    assert!(this_apps(&previous) || crate::updates::publisher().is_some(), "this program, by its own name, in a build that names no publisher");
    fs::remove_file(previous.join(program_name())).expect("removed");
    assert!(!this_apps(&previous));
}

// Staging a setup.

fn offer(key: &TestKey, setup: &[u8], version: &str) -> Offer {
    let url = Url::parse(&format!("https://link.example/download/desktop/releases/{NEW}/Sylo_{NEW}_x64-setup.exe")).expect("a url");
    Offer { version: String::from(NEW), url, signature: key.sign(setup, version) }
}

fn no_signer(_: &Path) -> Option<String> {
    None
}

#[test]
fn a_setup_signed_by_the_channel_for_its_version_is_staged_and_never_run() {
    let dir = TempDir::new("update-stage-pc");
    let key = TestKey::new();
    let setup = b"MZ the new build's setup";
    let checks = Checks { key: &key.public(), publisher: None, signer: &no_signer };
    let folder = dir.path().join("bundle");
    let staged = stage(setup, &offer(&key, setup, NEW), &checks, &folder).expect("staged");
    assert_eq!((staged.version.as_str(), staged.bundle.clone()), (NEW, folder.join("setup.exe")));
    assert_eq!(fs::read(&staged.bundle).expect("the setup"), setup);
    let found = private::look(&staged.bundle).expect("there");
    assert!(found.file && found.own && found.private, "{found:?}");
    let other = TestKey::new();
    assert_eq!(stage(setup, &offer(&other, setup, NEW), &checks, &folder), Err(Code::Signature), "another key's");
    assert_eq!(stage(setup, &offer(&key, setup, FROM), &checks, &folder), Err(Code::Signature), "signed for another version");
    let tar = b"\x1f\x8b a Mac's archive";
    assert_eq!(stage(tar, &offer(&key, tar, NEW), &checks, &folder), Err(Code::Publisher), "not a Windows program");
}

fn signed_by_us(_: &Path) -> Option<String> {
    Some(String::from("Example Publisher Ltd"))
}

fn signed_by_others(_: &Path) -> Option<String> {
    Some(String::from("Someone Else Ltd"))
}

#[test]
fn where_this_build_names_a_publisher_only_its_signed_setup_is_staged() {
    let dir = TempDir::new("update-stage-publisher");
    let key = TestKey::new();
    let (setup, public, folder) = (b"MZ the new build's setup", key.public(), dir.path().join("bundle"));
    let with = |signer: &'static dyn Fn(&Path) -> Option<String>| Checks { key: &public, publisher: Some("Example Publisher Ltd"), signer };
    assert!(stage(setup, &offer(&key, setup, NEW), &with(&signed_by_us), &folder).is_ok());
    assert_eq!(stage(setup, &offer(&key, setup, NEW), &with(&signed_by_others), &folder), Err(Code::Publisher));
    assert_eq!(stage(setup, &offer(&key, setup, NEW), &with(&no_signer), &folder), Err(Code::Publisher), "unsigned");
}

#[test]
fn a_pc_takes_its_setup_from_the_feed_and_nothing_else() {
    let feed = Url::parse("https://link.example/download/desktop/latest.json").expect("a feed");
    let setup = format!("https://link.example/download/desktop/releases/{NEW}/Sylo_{NEW}_x64-setup.exe");
    let body = serde_json::to_vec(&serde_json::json!({"version": NEW, "platforms": {"windows-x86_64": {"url": setup, "signature": "c2ln"}}})).expect("json");
    assert_eq!(feed::platform(), "windows-x86_64");
    assert_eq!(feed::offer(&feed, &body, feed::platform()).map(|offer| offer.version), Some(String::from(NEW)));
    assert!(feed::offer(&feed, &body, "darwin-aarch64").is_none(), "no Mac's entry");
}

#[test]
fn the_record_on_a_pc_is_the_agents_alone() {
    let pc = Pc::new("update-record-pc");
    let mut record = Record::default();
    record.refuse(NEW);
    pc.files.put_record(&record).expect("written");
    assert!(pc.files.record().refused(NEW));
    crate::home::private::tests::opened_up(&pc.files.folder().join(crate::home::update::record::RECORD));
    assert_eq!(pc.files.record(), Record::default(), "a record anyone could write is no record");
}
