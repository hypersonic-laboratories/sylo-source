//! The updater against a feed served from this machine, signed with a key made in the test: the plugin's own checks (the feed's shape, the
//! version comparator, the signature with the version it was signed for), this module's (the release layout, the system's check), and what the
//! state does from a check to a Restart, with the app's side (`Ops`) stood in for.

use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};

use serde_json::json;
use tauri::Url;
use tauri::test::MockRuntime;

use super::testing::{self, Served, TestKey};
use super::{
    Cadence, Checked, Failure, InstallError, InstallIssue, Installed, Ops, Phase, Source, Status, Updates, channel_version, feed, install_error_of,
    signature_refused, updater_for,
};

/// The app's side, stood in for: whether the Mac is busy, and what was asked of it.
#[derive(Default)]
struct Fake {
    busy: AtomicBool,
    /// Whether the Mac is serving the person (a run going, a call answered lately) with nothing running this moment.
    in_use: AtomicBool,
    /// Whether the host is in use from the moment an install has gone in: a session that began while the build was being put in place.
    in_use_after_install: AtomicBool,
    /// How many times the Mac is busy after an install has gone in, as a call that began meanwhile; and how many of them are left.
    busy_after_install: AtomicUsize,
    busy_for: AtomicUsize,
    /// Whether the restart came while the Mac was busy.
    restarted_while_busy: AtomicBool,
    /// Why the next installs fail, while it is set.
    refuse_install: Mutex<Option<InstallIssue>>,
    /// Whether the next installs panic, which the plugin should never do and the state must survive.
    panic_install: AtomicBool,
    refuse_move: AtomicBool,
    installed: Mutex<Vec<Vec<u8>>>,
    restarts: AtomicUsize,
    moves: AtomicUsize,
    /// What went in as the app ended, and how many installs were tried at all.
    installed_on_quit: Mutex<Vec<Vec<u8>>>,
    attempts: AtomicUsize,
    /// How long no input has gone to the app, in seconds, and how many restarts were the quiet kind.
    idle_secs: AtomicU64,
    quiet_restarts: AtomicUsize,
    /// The home on this computer and the build the app runs, which say whether its agent installs the app (`host::installs_in`); none, where
    /// nothing hosts.
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    home: Mutex<Option<(crate::home::Places, String)>>,
}

impl Ops for Fake {
    fn busy(&self) -> bool {
        self.busy.load(Ordering::SeqCst) || self.busy_for.try_update(Ordering::SeqCst, Ordering::SeqCst, |left| left.checked_sub(1)).is_ok()
    }

    fn in_use(&self) -> bool {
        self.in_use.load(Ordering::SeqCst)
    }

    fn install(&self, _: &tauri_plugin_updater::Update, archive: &[u8]) -> Result<(), InstallError> {
        self.attempts.fetch_add(1, Ordering::SeqCst);
        assert!(!self.panic_install.load(Ordering::SeqCst), "the install went wrong");
        if let Some(issue) = *self.refuse_install.lock().unwrap_or_else(PoisonError::into_inner) {
            return Err(InstallError::new(issue));
        }
        self.installed.lock().unwrap_or_else(PoisonError::into_inner).push(archive.to_vec());
        self.busy_for.store(self.busy_after_install.load(Ordering::SeqCst), Ordering::SeqCst);
        if self.in_use_after_install.load(Ordering::SeqCst) {
            self.in_use.store(true, Ordering::SeqCst);
        }
        Ok(())
    }

    fn restart(&self) {
        self.restarted_while_busy.store(self.busy.load(Ordering::SeqCst) || self.busy_for.load(Ordering::SeqCst) > 0, Ordering::SeqCst);
        self.restarts.fetch_add(1, Ordering::SeqCst);
    }

    fn install_on_quit(&self, _: &tauri_plugin_updater::Update, archive: &[u8]) -> Result<(), InstallError> {
        assert!(!self.panic_install.load(Ordering::SeqCst), "the install went wrong");
        if let Some(issue) = *self.refuse_install.lock().unwrap_or_else(PoisonError::into_inner) {
            return Err(InstallError::new(issue));
        }
        self.installed_on_quit.lock().unwrap_or_else(PoisonError::into_inner).push(archive.to_vec());
        Ok(())
    }

    fn restart_quietly(&self) {
        self.quiet_restarts.fetch_add(1, Ordering::SeqCst);
    }

    fn idle(&self) -> Duration {
        Duration::from_secs(self.idle_secs.load(Ordering::SeqCst))
    }

    fn move_to_applications(&self) -> bool {
        self.moves.fetch_add(1, Ordering::SeqCst);
        !self.refuse_move.load(Ordering::SeqCst)
    }

    fn agent_installs(&self) -> bool {
        #[cfg(any(target_os = "macos", target_os = "windows"))]
        if let Some((places, running)) = &*self.home.lock().unwrap_or_else(PoisonError::into_inner) {
            return super::host::installs_in(places, running);
        }
        false
    }
}

/// An app as the plugin sees it, running `version`, with the updater registered as `plugin()` does. Only the test feed may be plain http.
fn app(version: &str) -> tauri::App<MockRuntime> {
    let mut context = tauri::test::mock_context(tauri::test::noop_assets());
    context.package_info_mut().version = version.parse().expect("a test version");
    context
        .config_mut()
        .plugins
        .0
        .insert(String::from("updater"), json!({"pubkey": "", "requireSignedVersion": true, "dangerousInsecureTransportProtocol": true}));
    tauri::test::mock_builder().plugin(tauri_plugin_updater::Builder::new().build()).build(context).expect("a test app")
}

const TARGETS: [&str; 6] = ["darwin-aarch64", "darwin-x86_64", "linux-x86_64", "linux-aarch64", "windows-x86_64", "windows-aarch64"];

/// A feed on `served` naming `version`, whose every system's file is at `path` with `signature`.
fn publish(served: &Served, version: &str, path: &str, signature: &str) {
    let url = format!("{}{path}", served.origin);
    let platforms: serde_json::Map<String, serde_json::Value> =
        TARGETS.iter().map(|target| (String::from(*target), json!({"signature": signature, "url": url}))).collect();
    served.put("/download/desktop/latest.json", json!({"version": version, "notes": "", "platforms": platforms}).to_string());
}

fn release(version: &str) -> String {
    format!("/download/desktop/releases/{version}/Sylo_{version}_universal.app.tar.gz")
}

fn feed_of(served: &Served) -> Url {
    Url::parse(&format!("{}/download/desktop/latest.json", served.origin)).expect("the feed parses")
}

/// The release layout's rule for a feed served over plain http on this machine: the same rule, read as if both were https.
fn files_here(feed: &Url, version: &str, download: &Url) -> bool {
    let (mut feed, mut download) = (feed.clone(), download.clone());
    feed.set_scheme("https").is_ok() && download.set_scheme("https").is_ok() && feed::release_file(&feed, version, &download)
}

/// Updates on the staging channel of an app running `running`, reading `served`'s feed with `key`'s public key.
fn updates(running: &str, served: &Served, key: &TestKey, ops: &Arc<Fake>) -> Arc<Updates> {
    updates_hooked(running, served, key, ops, Arc::new(|| {}))
}

/// What a test runs each time the feed is about to be read, to have something happen during Restart's fetch.
type Hook = Arc<dyn Fn() + Send + Sync>;

/// `updates`, running `hook` at every read of the feed.
fn updates_hooked(running: &str, served: &Served, key: &TestKey, ops: &Arc<Fake>, hook: Hook) -> Arc<Updates> {
    let app = app(running);
    let handle = app.handle().clone();
    let feed = feed_of(served);
    let read = feed.clone();
    let public = key.public();
    let source = Source {
        feed,
        updater: Box::new(move || {
            hook();
            updater_for(&handle, "staging", &read, &public, false, false)
        }),
        package: None,
        vouch: |_| Ok(()),
        files: files_here,
    };
    // The app is kept for as long as the test runs: the updater reads its state.
    std::mem::forget(app);
    let ops: Arc<dyn Ops> = ops.clone();
    let mut updates = Updates::new(source, ops);
    updates.answers_again = Duration::ZERO;
    Arc::new(updates)
}

/// Waits for the download that a check started to end.
fn settled(updates: &Updates) -> Status {
    let started = Instant::now();
    loop {
        let status = updates.status();
        if !matches!(status, Status::Downloading { .. }) || started.elapsed() > Duration::from_secs(20) {
            return status;
        }
        std::thread::sleep(Duration::from_millis(20));
    }
}

#[test]
fn the_plugin_takes_only_a_download_signed_by_the_channel_key_for_the_version_the_feed_names() {
    let key = TestKey::new();
    let served = Served::start();
    let app = app("1.4.0-staging.1");
    let updater = || updater_for(app.handle(), "staging", &feed_of(&served), &key.public(), false, false).expect("an updater");
    let archive = b"the new build".to_vec();
    let version = "1.4.0-staging.2";
    served.put(&release(version), archive.clone());

    publish(&served, version, &release(version), &key.sign(&archive, version));
    let update = tauri::async_runtime::block_on(updater().check()).expect("the feed is read").expect("a newer build");
    assert_eq!(update.version, version);
    assert_eq!(tauri::async_runtime::block_on(update.download(|_, _| {}, || {})).expect("downloaded and verified"), archive);

    // A file that isn't what was signed, a signature by another key, and a signature for another version are each refused for the signature.
    for signature in [key.sign(b"another build", version), TestKey::new().sign(&archive, version), key.sign(&archive, "1.3.0-staging.9")] {
        publish(&served, version, &release(version), &signature);
        let update = tauri::async_runtime::block_on(updater().check()).expect("the feed is read").expect("a newer build");
        let refused = tauri::async_runtime::block_on(update.download(|_, _| {}, || {})).expect_err("refused");
        assert!(signature_refused(&refused), "{refused:?}");
    }
}

#[test]
fn the_plugin_offers_only_a_newer_build_of_this_channel() {
    let key = TestKey::new();
    let served = Served::start();
    let app = app("1.4.0-staging.5");
    let updater = updater_for(app.handle(), "staging", &feed_of(&served), &key.public(), false, false).expect("an updater");
    for version in ["1.4.0-staging.5", "1.4.0-staging.4", "1.4.0", "1.5.0", "1.5.0-beta.1", "1.5.0-staging.1+build.2"] {
        publish(&served, version, &release(version), &key.sign(b"x", version));
        assert!(tauri::async_runtime::block_on(updater.check()).expect("the feed is read").is_none(), "{version}");
    }
    served.put("/download/desktop/latest.json", "not a feed");
    assert!(tauri::async_runtime::block_on(updater.check()).is_err(), "a feed that isn't one is no answer");
}

#[test]
fn a_newer_build_is_downloaded_checked_and_held_until_restart() {
    let key = TestKey::new();
    let served = Served::start();
    let ops = Arc::new(Fake::default());
    let updates = updates("1.4.0-staging.1", &served, &key, &ops);
    let archive = b"build two".to_vec();
    served.put(&release("1.4.0-staging.2"), archive.clone());
    publish(&served, "1.4.0-staging.2", &release("1.4.0-staging.2"), &key.sign(&archive, "1.4.0-staging.2"));

    assert_eq!(updates.check(), Checked::Newer);
    assert_eq!(settled(&updates), Status::Ready(String::from("1.4.0-staging.2")));
    assert!(ops.installed.lock().unwrap_or_else(PoisonError::into_inner).is_empty(), "nothing goes in before Restart");
    assert_eq!(updates.check(), Checked::Newer, "the build held is the feed's: nothing is downloaded again");
    assert_eq!(updates.status(), Status::Ready(String::from("1.4.0-staging.2")));

    assert_eq!(updates.install(), Installed::Restarting);
    assert_eq!(*ops.installed.lock().unwrap_or_else(PoisonError::into_inner), [archive]);
    assert_eq!(ops.restarts.load(Ordering::SeqCst), 1);
}

#[test]
fn a_build_that_fails_either_check_is_never_held() {
    let key = TestKey::new();
    let served = Served::start();
    let ops = Arc::new(Fake::default());
    let updates = updates("1.4.0-staging.1", &served, &key, &ops);
    served.put(&release("1.4.0-staging.2"), b"tampered".to_vec());
    publish(&served, "1.4.0-staging.2", &release("1.4.0-staging.2"), &key.sign(b"what was signed", "1.4.0-staging.2"));
    assert_eq!(updates.check(), Checked::Newer);
    assert_eq!(settled(&updates), Status::Failed { failure: Failure::Signature, version: Some(String::from("1.4.0-staging.2")) });
    assert_eq!(updates.install(), Installed::Nothing);

    // Signed by the channel's key, but not by this app's team (the Mac) or publisher (Windows).
    let mut refusing = Updates::new(
        Source { feed: updates.source.feed.clone(), updater: Box::new(|| None), package: None, vouch: |_| Err(Failure::Publisher), files: files_here },
        ops.clone(),
    );
    refusing.answers_again = Duration::ZERO;
    let archive = b"build two".to_vec();
    served.put(&release("1.4.0-staging.2"), archive.clone());
    publish(&served, "1.4.0-staging.2", &release("1.4.0-staging.2"), &key.sign(&archive, "1.4.0-staging.2"));
    let found = tauri::async_runtime::block_on((updates.source.updater)().expect("an updater").check()).expect("read").expect("newer");
    refusing.download(found);
    assert_eq!(refusing.status(), Status::Failed { failure: Failure::Publisher, version: Some(String::from("1.4.0-staging.2")) });
}

#[test]
fn a_file_outside_its_release_folder_is_never_fetched() {
    let key = TestKey::new();
    let served = Served::start();
    let ops = Arc::new(Fake::default());
    let updates = updates("1.4.0-staging.1", &served, &key, &ops);
    let archive = b"build two".to_vec();
    for path in ["/download/desktop/releases/1.4.0-staging.1/Sylo_1.4.0-staging.1_universal.app.tar.gz", "/elsewhere/Sylo_1.4.0-staging.2_x.tar.gz"] {
        served.put(path, archive.clone());
        publish(&served, "1.4.0-staging.2", path, &key.sign(&archive, "1.4.0-staging.2"));
        assert_eq!(updates.check(), Checked::Nothing, "{path}");
        assert_eq!(updates.status(), Status::Current);
    }
}

#[test]
fn a_build_the_feed_withdraws_is_dropped_and_a_failed_feed_changes_nothing() {
    let key = TestKey::new();
    let served = Served::start();
    let ops = Arc::new(Fake::default());
    let updates = updates("1.4.0-staging.1", &served, &key, &ops);
    let archive = b"build two".to_vec();
    served.put(&release("1.4.0-staging.2"), archive.clone());
    publish(&served, "1.4.0-staging.2", &release("1.4.0-staging.2"), &key.sign(&archive, "1.4.0-staging.2"));
    updates.check();
    assert_eq!(settled(&updates), Status::Ready(String::from("1.4.0-staging.2")));

    served.put("/download/desktop/latest.json", "{}");
    assert_eq!(updates.check(), Checked::Failed);
    assert_eq!(updates.status(), Status::Ready(String::from("1.4.0-staging.2")), "an unreadable feed takes nothing away");

    publish(&served, "1.4.0-staging.1", &release("1.4.0-staging.1"), &key.sign(b"x", "1.4.0-staging.1"));
    assert_eq!(updates.check(), Checked::Nothing);
    assert_eq!(updates.status(), Status::Current, "a pulled release isn't installed");
    assert_eq!(updates.install(), Installed::Nothing);
}

#[test]
fn a_check_just_answered_answers_again_without_reading_the_feed() {
    let key = TestKey::new();
    let served = Served::start();
    let ops = Arc::new(Fake::default());
    let app = app("1.4.0-staging.1");
    let handle = app.handle().clone();
    let feed = feed_of(&served);
    let public = key.public();
    let reads = Arc::new(AtomicUsize::new(0));
    let counted = Arc::clone(&reads);
    let read = feed.clone();
    let source = Source {
        feed,
        updater: Box::new(move || {
            counted.fetch_add(1, Ordering::SeqCst);
            updater_for(&handle, "staging", &read, &public, false, false)
        }),
        package: None,
        vouch: |_| Ok(()),
        files: files_here,
    };
    let updates = Arc::new(Updates::new(source, ops));
    publish(&served, "1.4.0-staging.1", &release("1.4.0-staging.1"), &key.sign(b"x", "1.4.0-staging.1"));
    let both: Vec<_> = (0..2)
        .map(|_| {
            std::thread::spawn({
                let updates = Arc::clone(&updates);
                move || updates.check()
            })
        })
        .collect();
    for one in both {
        assert_eq!(one.join().expect("a check"), Checked::Nothing);
    }
    assert_eq!(updates.check(), Checked::Nothing);
    assert_eq!(reads.load(Ordering::SeqCst), 1, "three asks at once and right after read the feed once");
    drop(app);
}

#[test]
fn a_package_is_told_of_a_newer_build_and_fetches_nothing() {
    let key = TestKey::new();
    let served = Served::start();
    let app = app("1.4.0-staging.1");
    let handle = app.handle().clone();
    let feed = feed_of(&served);
    let read = feed.clone();
    let public = key.public();
    let page = Url::parse("https://link.example/download").expect("a page");
    let source = Source {
        feed,
        updater: Box::new(move || updater_for(&handle, "staging", &read, &public, true, false)),
        package: Some(page.clone()),
        vouch: |_| panic!("a package downloads nothing to check"),
        files: |_, _, _| panic!("a package fetches no file"),
    };
    let ops = Arc::new(Fake::default());
    let updates = Arc::new(Updates::new(source, ops.clone()));
    served.put(
        "/download/desktop/latest.json",
        json!({"version": "1.4.0-staging.2", "platforms": {"linux-x86_64-appimage": {"signature": "x", "url": format!("{}/never", served.origin)}}})
            .to_string(),
    );
    assert_eq!(updates.check(), Checked::Newer);
    assert_eq!(updates.status(), Status::Available(String::from("1.4.0-staging.2")));
    assert_eq!(updates.download_page(), Some(page));
    assert_eq!(updates.install(), Installed::Nothing, "nothing is installed for a package");
    assert_eq!(ops.restarts.load(Ordering::SeqCst), 0);
    drop(app);
}

/// Updates holding a downloaded build, as a check leaves them.
fn holding(ops: &Arc<Fake>) -> Arc<Updates> {
    let key = TestKey::new();
    let served = Served::start();
    let updates = updates("1.4.0-staging.1", &served, &key, ops);
    let archive = b"build two".to_vec();
    served.put(&release("1.4.0-staging.2"), archive.clone());
    publish(&served, "1.4.0-staging.2", &release("1.4.0-staging.2"), &key.sign(&archive, "1.4.0-staging.2"));
    updates.check();
    assert_eq!(settled(&updates), Status::Ready(String::from("1.4.0-staging.2")));
    updates
}

#[test]
fn restart_waits_while_the_macs_hands_are_busy_and_installs_once_they_are_done() {
    let ops = Arc::new(Fake::default());
    let updates = holding(&ops);
    ops.busy.store(true, Ordering::SeqCst);
    assert_eq!(updates.install(), Installed::Waiting);
    assert_eq!(updates.status(), Status::Waiting(String::from("1.4.0-staging.2")));
    assert_eq!(updates.install(), Installed::Waiting, "a second press changes nothing");
    assert_eq!(updates.check(), Checked::Newer, "nothing is asked while it waits");
    std::thread::sleep(Duration::from_millis(1500));
    assert_eq!(ops.restarts.load(Ordering::SeqCst), 0, "nothing goes in while they work");
    ops.busy.store(false, Ordering::SeqCst);
    let started = Instant::now();
    while ops.restarts.load(Ordering::SeqCst) == 0 && started.elapsed() < Duration::from_secs(10) {
        std::thread::sleep(Duration::from_millis(50));
    }
    assert_eq!(ops.restarts.load(Ordering::SeqCst), 1);
    assert_eq!(ops.installed.lock().unwrap_or_else(PoisonError::into_inner).len(), 1);
}

/// Waits until the status is `wanted`, or says what it was after the wait.
fn becomes(updates: &Updates, wanted: &Status) -> Status {
    let started = Instant::now();
    loop {
        let status = updates.status();
        if &status == wanted || started.elapsed() > Duration::from_secs(20) {
            return status;
        }
        std::thread::sleep(Duration::from_millis(20));
    }
}

#[test]
fn a_failed_install_keeps_the_build_to_try_again_and_says_why() {
    let ops = Arc::new(Fake::default());
    let updates = holding(&ops);
    *ops.refuse_install.lock().unwrap_or_else(PoisonError::into_inner) = Some(InstallIssue::Permission);
    assert_eq!(updates.install(), Installed::Failed);
    let stuck = Status::Stuck { version: String::from("1.4.0-staging.2"), issue: InstallIssue::Permission };
    assert_eq!(updates.status(), stuck, "the build is still ready, and the page is told why it didn't go in");
    assert_eq!(ops.restarts.load(Ordering::SeqCst), 0);
    assert_eq!(updates.install(), Installed::Failed, "a press after a failure tries again, it is not taken for one already under way");
    // the test feed is plain http on this computer, and a download page is only ever offered over https (feed::download_page)
    assert_eq!(updates.download_page(), None, "no page is offered from a feed that isn't https");
    assert_eq!(stuck.json(), json!({"state": "ready", "version": "1.4.0-staging.2", "problem": "permission"}));
    *ops.refuse_install.lock().unwrap_or_else(PoisonError::into_inner) = None;
    assert_eq!(updates.install(), Installed::Restarting);
    assert_eq!(updates.download_page(), None, "and no page is offered once it went in");
}

#[test]
fn an_install_that_panics_is_a_failure_and_never_leaves_restart_doing_nothing() {
    let ops = Arc::new(Fake::default());
    let updates = holding(&ops);
    ops.panic_install.store(true, Ordering::SeqCst);
    assert_eq!(updates.install(), Installed::Failed);
    assert_eq!(updates.status(), Status::Stuck { version: String::from("1.4.0-staging.2"), issue: InstallIssue::Other });
    ops.panic_install.store(false, Ordering::SeqCst);
    assert_eq!(updates.install(), Installed::Restarting, "the next press really installs");
    assert_eq!(ops.installed.lock().unwrap_or_else(PoisonError::into_inner).len(), 1);
}

/// Updates holding build two, with the feed and key it came from, so a test can publish a later one.
fn holding_with_feed(ops: &Arc<Fake>) -> (Arc<Updates>, Served, TestKey) {
    holding_with_feed_hooked(ops, Arc::new(|| {}))
}

fn holding_with_feed_hooked(ops: &Arc<Fake>, hook: Hook) -> (Arc<Updates>, Served, TestKey) {
    let key = TestKey::new();
    let served = Served::start();
    let updates = updates_hooked("1.4.0-staging.1", &served, &key, ops, hook);
    let archive = b"build two".to_vec();
    served.put(&release("1.4.0-staging.2"), archive.clone());
    publish(&served, "1.4.0-staging.2", &release("1.4.0-staging.2"), &key.sign(&archive, "1.4.0-staging.2"));
    updates.check();
    assert_eq!(settled(&updates), Status::Ready(String::from("1.4.0-staging.2")));
    (updates, served, key)
}

fn publish_build(served: &Served, key: &TestKey, version: &str, archive: &[u8]) {
    served.put(&release(version), archive.to_vec());
    publish(served, version, &release(version), &key.sign(archive, version));
}

#[test]
fn restart_installs_the_newest_build_the_feed_has_not_the_one_held_when_the_app_opened() {
    let ops = Arc::new(Fake::default());
    let (updates, served, key) = holding_with_feed(&ops);
    // Another build came out after the one held was downloaded, and nothing has looked at the feed since.
    publish_build(&served, &key, "1.4.0-staging.3", b"build three");
    assert_eq!(updates.install(), Installed::Restarting);
    assert_eq!(*ops.installed.lock().unwrap_or_else(PoisonError::into_inner), [b"build three".to_vec()], "the newest goes in, not build two");
    assert_eq!(ops.restarts.load(Ordering::SeqCst), 1);
}

#[test]
fn restart_installs_the_held_build_when_the_feed_cannot_be_read_or_the_newer_one_fails_its_checks() {
    let ops = Arc::new(Fake::default());
    let (updates, served, _) = holding_with_feed(&ops);
    served.put("/download/desktop/latest.json", "not a feed");
    assert_eq!(updates.install(), Installed::Restarting);
    assert_eq!(*ops.installed.lock().unwrap_or_else(PoisonError::into_inner), [b"build two".to_vec()], "an unreadable feed doesn't hold the update back");

    let ops = Arc::new(Fake::default());
    let (updates, served, key) = holding_with_feed(&ops);
    served.put(&release("1.4.0-staging.3"), b"tampered".to_vec());
    publish(&served, "1.4.0-staging.3", &release("1.4.0-staging.3"), &key.sign(b"what was signed", "1.4.0-staging.3"));
    assert_eq!(updates.install(), Installed::Restarting);
    assert_eq!(*ops.installed.lock().unwrap_or_else(PoisonError::into_inner), [b"build two".to_vec()], "a newer build that isn't signed is never installed");
}

#[test]
fn a_newer_build_is_fetched_beside_the_held_one_which_stays_ready_meanwhile() {
    let ops = Arc::new(Fake::default());
    let (updates, served, key) = holding_with_feed(&ops);
    publish_build(&served, &key, "1.4.0-staging.3", b"build three");
    assert_eq!(updates.check(), Checked::Newer);
    assert_eq!(updates.status(), Status::Ready(String::from("1.4.0-staging.2")), "the line over the window doesn't go while the newer one downloads");
    assert_eq!(becomes(&updates, &Status::Ready(String::from("1.4.0-staging.3"))), Status::Ready(String::from("1.4.0-staging.3")));
    assert_eq!(updates.install(), Installed::Restarting);
    assert_eq!(*ops.installed.lock().unwrap_or_else(PoisonError::into_inner), [b"build three".to_vec()]);
}

#[test]
fn the_install_errors_of_the_plugin_are_told_in_the_kinds_a_person_can_act_on() {
    use std::io::{Error as Io, ErrorKind};
    use tauri_plugin_updater::Error;
    let of = |kind: ErrorKind| install_error_of(&Error::Io(Io::from(kind))).issue;
    assert_eq!(of(ErrorKind::PermissionDenied), InstallIssue::Permission);
    assert_eq!(of(ErrorKind::StorageFull), InstallIssue::Space);
    // only the Mac's install swaps the running bundle, so only there is a file that isn't found a Sylo that was moved
    assert_eq!(of(ErrorKind::NotFound), if cfg!(target_os = "macos") { InstallIssue::Moved } else { InstallIssue::Other });
    assert_eq!(of(ErrorKind::TimedOut), InstallIssue::Other);
    assert_eq!(install_error_of(&Error::TempDirNotOnSameMountPoint).issue, InstallIssue::Other);
    // EACCES is 13 on every system with Unix's error numbers; Windows numbers its own.
    #[cfg(unix)]
    assert_eq!(
        install_error_of(&Error::Io(Io::from_raw_os_error(13))),
        InstallError { issue: InstallIssue::Permission, os: 13 },
        "the system's number is kept for the log"
    );
    for issue in [InstallIssue::Permission, InstallIssue::Space, InstallIssue::Moved, InstallIssue::Other] {
        assert!(!issue.code().is_empty() && issue.number() > 0);
    }
}

#[test]
fn a_mac_bundles_version_is_the_channels_not_the_plists_short_one() {
    // The release stamps the crate's version as the short one and the run's number as the build: 0.0.0 and 1452 are 0.0.0-staging.1452.
    assert_eq!(channel_version("0.0.0", Some("1452")), "0.0.0-staging.1452");
    assert_eq!(channel_version("1.4.1", Some("1.4.1")), "1.4.1", "a production build's two are the same");
    assert_eq!(channel_version("1.4.1", None), "1.4.1");
    assert_eq!(channel_version("1.4.1", Some("")), "1.4.1");
    assert_eq!(channel_version("0.0.0", Some("0.0.0")), "0.0.0", "a developer's bundle names no run");
}

#[test]
fn an_app_on_a_read_only_volume_moves_to_applications_and_asks_nothing() {
    let ops = Arc::new(Fake::default());
    let source = Source {
        feed: Url::parse("https://link.example/download/desktop/latest.json").expect("a feed"),
        updater: Box::new(|| panic!("nothing is asked")),
        package: None,
        vouch: |_| Ok(()),
        files: feed::release_file,
    };
    let updates = Arc::new(Updates::new(source, ops.clone()));
    updates.set(Phase::Move);
    assert_eq!(updates.status(), Status::Move);
    assert_eq!(updates.check(), Checked::Nothing);
    ops.refuse_move.store(true, Ordering::SeqCst);
    assert_eq!(updates.install(), Installed::Failed);
    assert_eq!(updates.status(), Status::Move, "it can be tried again");
    ops.refuse_move.store(false, Ordering::SeqCst);
    assert_eq!(updates.install(), Installed::Restarting);
    assert_eq!(ops.moves.load(Ordering::SeqCst), 2);
}

#[test]
fn progress_is_told_for_the_build_downloading_alone() {
    let ops = Arc::new(Fake::default());
    let source = Source {
        feed: Url::parse("https://link.example/download/desktop/latest.json").expect("a feed"),
        updater: Box::new(|| None),
        package: None,
        vouch: |_| Ok(()),
        files: feed::release_file,
    };
    let updates = Updates::new(source, ops);
    updates.set(Phase::Downloading { version: String::from("1.4.1"), percent: None });
    updates.progress("1.4.1", 42);
    assert_eq!(updates.status(), Status::Downloading { version: String::from("1.4.1"), percent: Some(42) });
    updates.progress("1.4.0", 90);
    assert_eq!(updates.status(), Status::Downloading { version: String::from("1.4.1"), percent: Some(42) }, "another version's progress is ignored");
}

#[test]
fn the_page_is_told_the_state_and_no_address() {
    assert_eq!(Status::Current.json(), json!({"state": "current"}));
    assert_eq!(
        Status::Downloading { version: String::from("1.2.3"), percent: Some(40) }.json(),
        json!({"state": "downloading", "version": "1.2.3", "percent": 40})
    );
    assert_eq!(
        Status::Downloading { version: String::from("1.2.3"), percent: None }.json(),
        json!({"state": "downloading", "version": "1.2.3", "percent": null})
    );
    assert_eq!(Status::Ready(String::from("1.2.3")).json(), json!({"state": "ready", "version": "1.2.3"}));
    assert_eq!(Status::Waiting(String::from("1.2.3")).json(), json!({"state": "waiting", "version": "1.2.3"}));
    assert_eq!(Status::Available(String::from("1.2.3")).json(), json!({"state": "available", "version": "1.2.3"}));
    assert_eq!(
        Status::Failed { failure: Failure::Signature, version: Some(String::from("1.2.3")) }.json(),
        json!({"state": "failed", "code": "signature", "version": "1.2.3"})
    );
    assert_eq!(Status::Failed { failure: Failure::NotWritable, version: None }.json(), json!({"state": "failed", "code": "not_writable", "version": null}));
    assert_eq!(Status::Move.json(), json!({"state": "move"}));
    for failure in [Failure::Download, Failure::Signature, Failure::Publisher, Failure::Install, Failure::NotWritable, Failure::Move] {
        assert!(failure.event().starts_with("update.failed.") && failure.event().ends_with(failure.code()));
    }
}

#[test]
fn no_capability_grants_the_page_any_of_the_updater_plugins_own_commands() {
    let folder = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("capabilities");
    for entry in std::fs::read_dir(folder).expect("the capabilities folder") {
        let text = std::fs::read_to_string(entry.expect("an entry").path()).expect("a capability");
        assert!(!text.contains("updater:"), "{text}");
    }
}

#[test]
fn every_program_of_the_app_its_test_harness_included_carries_windows_manifest() {
    // These tests build a Tauri app, which imports from Common Controls 6: without the manifest, Windows refuses to start the harness.
    let build = include_str!("../../build.rs");
    assert!(build.contains("cargo:rustc-link-arg=/MANIFEST:EMBED") && build.contains("cargo:rustc-link-arg=/MANIFESTINPUT:"));
    assert!(build.contains("new_without_app_manifest()"), "the resource carries none, so no program has two");
    let manifest = include_str!("../../windows/app.manifest");
    assert!(manifest.contains(r#"name="Microsoft.Windows.Common-Controls""#) && manifest.contains(r#"version="6.0.0.0""#));
}

/// A hook that does `act` once, at the first read of the feed after the test arms it, and the switch that arms it.
fn once(act: impl Fn() + Send + Sync + 'static) -> (Hook, Arc<AtomicBool>) {
    let armed = Arc::new(AtomicBool::new(false));
    let switch = Arc::clone(&armed);
    (
        Arc::new(move || {
            if armed.swap(false, Ordering::SeqCst) {
                act()
            }
        }),
        switch,
    )
}

#[test]
fn a_call_that_begins_while_restart_fetches_the_newest_build_is_waited_for_not_cut_short() {
    let ops = Arc::new(Fake::default());
    let busy = Arc::clone(&ops);
    let (hook, arm) = once(move || busy.busy.store(true, Ordering::SeqCst));
    let (updates, served, key) = holding_with_feed_hooked(&ops, hook);
    publish_build(&served, &key, "1.4.0-staging.3", b"build three");
    arm.store(true, Ordering::SeqCst);
    // the Mac was idle at the press, and took up a call during the fetch
    assert_eq!(updates.install(), Installed::Waiting);
    assert_eq!(updates.status(), Status::Waiting(String::from("1.4.0-staging.3")), "the newest build waits, it isn't lost");
    assert_eq!(ops.restarts.load(Ordering::SeqCst), 0);
    assert!(ops.installed.lock().unwrap_or_else(PoisonError::into_inner).is_empty(), "nothing goes in over a call");
    ops.busy.store(false, Ordering::SeqCst);
    let started = Instant::now();
    while ops.restarts.load(Ordering::SeqCst) == 0 && started.elapsed() < Duration::from_secs(10) {
        std::thread::sleep(Duration::from_millis(50));
    }
    assert_eq!(ops.restarts.load(Ordering::SeqCst), 1);
    assert_eq!(*ops.installed.lock().unwrap_or_else(PoisonError::into_inner), [b"build three".to_vec()]);
}

#[test]
fn a_call_that_begins_while_the_build_goes_in_is_waited_for_without_holding_the_press() {
    let ops = Arc::new(Fake::default());
    let updates = holding(&ops);
    // the Mac stays busy from the moment the build is in place (a confirmation the person hasn't answered)
    ops.busy_after_install.store(usize::MAX, Ordering::SeqCst);
    let started = Instant::now();
    assert_eq!(updates.install(), Installed::Waiting, "the press is answered, not held while the Mac works");
    assert!(started.elapsed() < Duration::from_millis(900), "the answer comes at once, it doesn't wait on the call");
    assert_eq!(updates.status(), Status::Waiting(String::from("1.4.0-staging.2")), "the page is told it waits for the Mac");
    assert_eq!(updates.install(), Installed::Waiting, "a second press changes nothing");
    assert_eq!(updates.check(), Checked::Newer, "nothing is asked while it waits");
    std::thread::sleep(Duration::from_millis(1500));
    assert_eq!(ops.restarts.load(Ordering::SeqCst), 0, "nothing restarts over the call");
    ops.busy_for.store(0, Ordering::SeqCst);
    let started = Instant::now();
    while ops.restarts.load(Ordering::SeqCst) == 0 && started.elapsed() < Duration::from_secs(10) {
        std::thread::sleep(Duration::from_millis(50));
    }
    assert_eq!(ops.restarts.load(Ordering::SeqCst), 1, "one restart once the call is done");
    assert!(!ops.restarted_while_busy.load(Ordering::SeqCst));
    assert_eq!(ops.installed.lock().unwrap_or_else(PoisonError::into_inner).len(), 1, "the build went in once, the wait only restarts");
}

#[test]
fn a_panic_while_restart_gets_the_newest_build_installs_the_held_one_and_leaves_nothing_stuck() {
    let ops = Arc::new(Fake::default());
    let (hook, arm) = once(|| panic!("the feed reader went wrong"));
    let (updates, served, key) = holding_with_feed_hooked(&ops, hook);
    publish_build(&served, &key, "1.4.0-staging.3", b"build three");
    arm.store(true, Ordering::SeqCst);
    assert_eq!(updates.install(), Installed::Restarting, "the build held goes in, as when the feed can't be read");
    assert_eq!(*ops.installed.lock().unwrap_or_else(PoisonError::into_inner), [b"build two".to_vec()]);

    // and when that install then fails, the press is not left taken for one still under way
    let ops = Arc::new(Fake::default());
    let (hook, arm) = once(|| panic!("the feed reader went wrong"));
    let (updates, _served, _key) = holding_with_feed_hooked(&ops, hook);
    *ops.refuse_install.lock().unwrap_or_else(PoisonError::into_inner) = Some(InstallIssue::Space);
    arm.store(true, Ordering::SeqCst);
    assert_eq!(updates.install(), Installed::Failed);
    assert_eq!(updates.status(), Status::Stuck { version: String::from("1.4.0-staging.2"), issue: InstallIssue::Space });
    assert_eq!(updates.install(), Installed::Failed, "the next press really tries again");
}

#[test]
fn a_feed_check_that_lands_while_restart_waits_for_the_mac_does_not_take_the_waiting_build_s_place() {
    let ops = Arc::new(Fake::default());
    let armed = Arc::new(AtomicBool::new(false));
    let entered = Arc::new(AtomicBool::new(false));
    let go = Arc::new(AtomicBool::new(false));
    let hook: Hook = {
        let (armed, entered, go) = (Arc::clone(&armed), Arc::clone(&entered), Arc::clone(&go));
        Arc::new(move || {
            if armed.swap(false, Ordering::SeqCst) {
                entered.store(true, Ordering::SeqCst);
                let started = Instant::now();
                while !go.load(Ordering::SeqCst) && started.elapsed() < Duration::from_secs(10) {
                    std::thread::sleep(Duration::from_millis(20));
                }
            }
        })
    };
    let (updates, served, key) = holding_with_feed_hooked(&ops, hook);
    publish_build(&served, &key, "1.4.0-staging.3", b"build three");
    // a check is under way, with a newer build in the feed, when the person presses Restart on a Mac that is working
    armed.store(true, Ordering::SeqCst);
    let checking = {
        let updates = Arc::clone(&updates);
        std::thread::spawn(move || updates.check())
    };
    let started = Instant::now();
    while !entered.load(Ordering::SeqCst) && started.elapsed() < Duration::from_secs(10) {
        std::thread::sleep(Duration::from_millis(20));
    }
    ops.busy.store(true, Ordering::SeqCst);
    assert_eq!(updates.install(), Installed::Waiting);
    go.store(true, Ordering::SeqCst);
    assert_eq!(checking.join().expect("the check ended"), Checked::Newer);
    assert_eq!(updates.status(), Status::Waiting(String::from("1.4.0-staging.2")), "the check's answer doesn't undo the Restart");
    assert_eq!(updates.install(), Installed::Waiting, "a press now is the wait that is already there");
    ops.busy.store(false, Ordering::SeqCst);
    let started = Instant::now();
    while ops.restarts.load(Ordering::SeqCst) == 0 && started.elapsed() < Duration::from_secs(10) {
        std::thread::sleep(Duration::from_millis(50));
    }
    assert_eq!(ops.restarts.load(Ordering::SeqCst), 1);
    assert_eq!(
        *ops.installed.lock().unwrap_or_else(PoisonError::into_inner),
        [b"build three".to_vec()],
        "installed once, and it is the newest, as any Restart's"
    );
}

/// Makes the held build have been ready for `ago`.
fn ready_since(updates: &Updates, ago: Duration) {
    updates.lock().ready_since = Some(Instant::now().checked_sub(ago).expect("a time in the past"));
}

const HOUR: Duration = Duration::from_secs(60 * 60);

#[test]
fn quitting_puts_a_ready_build_in_place_and_opens_nothing() {
    let ops = Arc::new(Fake::default());
    let updates = holding(&ops);
    assert!(updates.install_on_quit());
    assert_eq!(*ops.installed_on_quit.lock().unwrap_or_else(PoisonError::into_inner), [b"build two".to_vec()]);
    assert_eq!(ops.restarts.load(Ordering::SeqCst) + ops.quiet_restarts.load(Ordering::SeqCst), 0, "the next start is on the new build; nothing starts now");
    assert!(ops.installed.lock().unwrap_or_else(PoisonError::into_inner).is_empty(), "the Restart way of installing isn't used");
    assert!(!updates.install_on_quit(), "once is enough");
}

#[test]
fn quitting_installs_even_while_the_hands_are_busy_or_a_restart_waits() {
    let ops = Arc::new(Fake::default());
    let updates = holding(&ops);
    ops.busy.store(true, Ordering::SeqCst);
    assert_eq!(updates.install(), Installed::Waiting);
    assert!(updates.install_on_quit(), "quitting ends what the hands were doing anyway");
    assert_eq!(ops.installed_on_quit.lock().unwrap_or_else(PoisonError::into_inner).len(), 1);
}

#[test]
fn quitting_with_nothing_ready_or_a_failing_install_changes_nothing() {
    let ops = Arc::new(Fake::default());
    assert!(!testing::idle().install_on_quit(), "nothing is known");
    let updates = holding(&ops);
    *ops.refuse_install.lock().unwrap_or_else(PoisonError::into_inner) = Some(InstallIssue::Permission);
    assert!(!updates.install_on_quit(), "a failure only ends in the log; the app quits all the same");
    ops.panic_install.store(true, Ordering::SeqCst);
    let updates = holding(&ops);
    assert!(!updates.install_on_quit(), "a panic in the install is a failure too");
}

#[test]
fn quitting_after_a_restart_has_put_the_build_in_does_not_install_it_again() {
    let ops = Arc::new(Fake::default());
    let updates = holding(&ops);
    assert_eq!(updates.install(), Installed::Restarting);
    assert!(!updates.install_on_quit());
    assert!(ops.installed_on_quit.lock().unwrap_or_else(PoisonError::into_inner).is_empty());
}

#[test]
fn an_idle_app_installs_a_build_that_has_been_ready_for_an_hour_and_opens_it_unseen() {
    let ops = Arc::new(Fake::default());
    let updates = holding(&ops);
    ops.idle_secs.store(11 * 60, Ordering::SeqCst);
    assert_eq!(updates.install_when_idle(), Installed::Nothing, "ready for a moment only");
    ready_since(&updates, HOUR - Duration::from_secs(60));
    assert_eq!(updates.install_when_idle(), Installed::Nothing, "ready for 59 minutes");
    ready_since(&updates, HOUR + Duration::from_secs(60));
    ops.idle_secs.store(9 * 60, Ordering::SeqCst);
    assert_eq!(updates.install_when_idle(), Installed::Nothing, "someone used the app 9 minutes ago");
    ops.idle_secs.store(10 * 60, Ordering::SeqCst);
    assert_eq!(updates.install_when_idle(), Installed::Restarting);
    assert_eq!(*ops.installed.lock().unwrap_or_else(PoisonError::into_inner), [b"build two".to_vec()]);
    assert_eq!(ops.quiet_restarts.load(Ordering::SeqCst), 1, "it opens unseen");
    assert_eq!(ops.restarts.load(Ordering::SeqCst), 0);
}

#[test]
fn an_idle_install_never_comes_while_the_hands_are_busy_and_does_not_wait_to_come_later_as_a_restart() {
    let ops = Arc::new(Fake::default());
    let updates = holding(&ops);
    ready_since(&updates, 2 * HOUR);
    ops.idle_secs.store(3600, Ordering::SeqCst);
    ops.busy.store(true, Ordering::SeqCst);
    assert_eq!(updates.install_when_idle(), Installed::Nothing);
    assert_eq!(updates.status(), Status::Ready(String::from("1.4.0-staging.2")), "the banner still offers Restart; nothing waits");
    assert_eq!(ops.attempts.load(Ordering::SeqCst), 0);
    ops.busy.store(false, Ordering::SeqCst);
    assert_eq!(updates.install_when_idle(), Installed::Restarting, "free again, it goes in at the next look");
}

// The host is used without a call running this moment (a Remote session open on the Mac, a call answered a minute ago): the app is not idle for the update
// that nobody asked for, though no key was touched. The person's own Restart is theirs to press, and goes in.
#[test]
fn an_idle_install_never_restarts_the_host_while_it_is_in_use_but_the_persons_restart_does() {
    let ops = Arc::new(Fake::default());
    let updates = holding(&ops);
    ready_since(&updates, 2 * HOUR);
    ops.idle_secs.store(3600, Ordering::SeqCst);
    ops.in_use.store(true, Ordering::SeqCst);
    assert_eq!(updates.install_when_idle(), Installed::Nothing);
    assert_eq!(ops.attempts.load(Ordering::SeqCst), 0, "nothing was put in place");
    assert_eq!(updates.status(), Status::Ready(String::from("1.4.0-staging.2")), "the banner still offers Restart; nothing waits");
    ops.in_use.store(false, Ordering::SeqCst);
    assert_eq!(updates.install_when_idle(), Installed::Restarting, "the host is quiet again, it goes in at the next look");
    // the person's own Restart is not held by it
    let ops = Arc::new(Fake::default());
    let updates = holding(&ops);
    ops.in_use.store(true, Ordering::SeqCst);
    assert_eq!(updates.install(), Installed::Restarting);
    assert_eq!(ops.restarts.load(Ordering::SeqCst), 1);
}

// Remote in use must not keep a build off the computer for good: past six hours of waiting it goes in whatever the host is doing, short of a call
// running, which a restart would cut.
#[test]
fn an_idle_install_waits_for_a_host_in_use_but_not_past_six_hours_of_a_ready_build() {
    let ops = Arc::new(Fake::default());
    let updates = holding(&ops);
    ops.idle_secs.store(3600, Ordering::SeqCst);
    ops.in_use.store(true, Ordering::SeqCst);
    ready_since(&updates, 5 * HOUR + HOUR / 2);
    assert_eq!(updates.install_when_idle(), Installed::Nothing, "in use, and held back for under six hours");
    assert_eq!(ops.attempts.load(Ordering::SeqCst), 0);
    ready_since(&updates, 6 * HOUR + Duration::from_secs(1));
    ops.busy.store(true, Ordering::SeqCst);
    assert_eq!(updates.install_when_idle(), Installed::Nothing, "a call running is never cut, however long the build waited");
    ops.busy.store(false, Ordering::SeqCst);
    assert_eq!(updates.install_when_idle(), Installed::Restarting, "six hours on, the host's use no longer holds it");
}

#[test]
fn an_idle_install_whose_build_is_in_place_when_a_session_begins_opens_it_only_once_the_host_is_quiet() {
    let ops = Arc::new(Fake::default());
    let updates = holding(&ops);
    ready_since(&updates, 2 * HOUR);
    ops.idle_secs.store(3600, Ordering::SeqCst);
    ops.in_use_after_install.store(true, Ordering::SeqCst);
    assert_eq!(updates.install_when_idle(), Installed::Waiting, "the build is in, and the restart waits");
    assert_eq!(ops.attempts.load(Ordering::SeqCst), 1);
    std::thread::sleep(Duration::from_millis(300));
    assert_eq!(ops.quiet_restarts.load(Ordering::SeqCst), 0, "no restart under a session");
    ops.in_use.store(false, Ordering::SeqCst);
    let started = Instant::now();
    while ops.quiet_restarts.load(Ordering::SeqCst) == 0 && started.elapsed() < Duration::from_secs(10) {
        std::thread::sleep(Duration::from_millis(50));
    }
    assert_eq!(ops.quiet_restarts.load(Ordering::SeqCst), 1, "once it is quiet, the unseen restart");
}

#[test]
fn an_idle_install_that_began_before_the_host_was_used_puts_nothing_in_place_and_keeps_the_build() {
    // fetching the newest build takes time, and a session may start in it: the look is made again before anything goes in
    let ops = Arc::new(Fake::default());
    let used = Arc::clone(&ops);
    let (hook, arm) = once(move || used.in_use.store(true, Ordering::SeqCst));
    let (updates, _served, _key) = holding_with_feed_hooked(&ops, hook);
    ready_since(&updates, 2 * HOUR);
    ops.idle_secs.store(3600, Ordering::SeqCst);
    arm.store(true, Ordering::SeqCst);
    assert_eq!(updates.install_when_idle(), Installed::Nothing);
    assert_eq!(ops.attempts.load(Ordering::SeqCst), 0, "nothing was put in place");
    assert_eq!(updates.status(), Status::Ready(String::from("1.4.0-staging.2")), "the build is kept for the next look");
}

#[test]
fn an_idle_install_that_fails_is_left_to_the_person_and_not_tried_at_every_look() {
    let ops = Arc::new(Fake::default());
    let updates = holding(&ops);
    ready_since(&updates, 2 * HOUR);
    ops.idle_secs.store(3600, Ordering::SeqCst);
    *ops.refuse_install.lock().unwrap_or_else(PoisonError::into_inner) = Some(InstallIssue::Permission);
    assert_eq!(updates.install_when_idle(), Installed::Failed);
    assert_eq!(updates.install_when_idle(), Installed::Nothing);
    assert_eq!(ops.attempts.load(Ordering::SeqCst), 1);
    assert_eq!(updates.status(), Status::Stuck { version: String::from("1.4.0-staging.2"), issue: InstallIssue::Permission });
}

#[test]
fn a_person_who_comes_back_while_the_newest_build_is_fetched_keeps_the_app_open() {
    let ops = Arc::new(Fake::default());
    let back = ops.clone();
    let (updates, served, key) = holding_with_feed_hooked(&ops, Arc::new(move || back.idle_secs.store(0, Ordering::SeqCst)));
    publish_build(&served, &key, "1.4.0-staging.3", b"build three");
    ready_since(&updates, 2 * HOUR);
    ops.idle_secs.store(3600, Ordering::SeqCst);
    assert_eq!(updates.install_when_idle(), Installed::Nothing, "the feed was read, and the person was there when it ended");
    assert_eq!(ops.attempts.load(Ordering::SeqCst), 0);
    assert_eq!(ops.quiet_restarts.load(Ordering::SeqCst), 0);
    assert!(matches!(updates.status(), Status::Ready(_)));
}

#[test]
fn a_newer_build_that_takes_the_held_ones_place_keeps_the_time_the_first_was_ready() {
    let ops = Arc::new(Fake::default());
    let (updates, served, key) = holding_with_feed(&ops);
    ready_since(&updates, 2 * HOUR);
    publish_build(&served, &key, "1.4.0-staging.3", b"build three");
    assert_eq!(updates.check(), Checked::Newer);
    assert_eq!(becomes(&updates, &Status::Ready(String::from("1.4.0-staging.3"))), Status::Ready(String::from("1.4.0-staging.3")));
    assert!(updates.lock().ready_since.is_some_and(|since| since.elapsed() >= 2 * HOUR), "a feed with a build every few minutes still gets one installed");
}

#[test]
fn a_window_in_front_is_idle_only_as_long_as_the_system_says_nobody_touched_the_mac() {
    use super::idle::Activity;
    let activity = Activity::default();
    std::thread::sleep(Duration::from_millis(20));
    assert!(activity.idle(None) >= Duration::from_millis(20), "before the window has been in front, the app is as idle as it has run");
    activity.focus(true);
    std::thread::sleep(Duration::from_millis(20));
    assert_eq!(activity.idle(None), Duration::ZERO, "the system can't say: a window in front is never idle");
    assert_eq!(activity.idle(Some(Duration::from_secs(11 * 60))), Duration::from_secs(11 * 60), "left in front with nobody at the Mac");
    activity.focus(false);
    std::thread::sleep(Duration::from_millis(20));
    let idle = activity.idle(Some(Duration::from_secs(1)));
    assert!(idle >= Duration::from_millis(20) && idle < Duration::from_secs(5), "counted from when it stopped being in front");
}

#[test]
fn a_window_coming_to_the_front_asks_the_feed_only_when_the_last_ask_is_old() {
    let updates = testing::idle();
    assert!(!updates.check_if_stale(Duration::from_secs(600)), "no ask yet: the first is the watch thread's, half a minute after the app starts");
    let _ = updates.check();
    assert!(updates.lock().last.is_some(), "the ask was made (this updates reads no feed, so it failed at once)");
    assert!(!updates.check_if_stale(Duration::from_secs(600)), "asked a moment ago");
    assert!(updates.check_if_stale(Duration::ZERO), "any ask is old enough for a zero age");
}

/// The window's updater on a computer that hosts, against a home on disk (`host`): it installs nothing where the agent installs the app, also while
/// the agent's own update ends the build the window runs, and installs as it always has where the agent can't or isn't there.
#[cfg(any(target_os = "macos", target_os = "windows"))]
mod beside_the_agent {
    use std::sync::atomic::Ordering;
    use std::sync::{Arc, PoisonError};

    use super::{Fake, HOUR, holding, ready_since};
    use crate::home::update::record::Code;
    use crate::updates::testing::{Home, ended};
    use crate::updates::{Installed, Status};

    /// The build the window runs, as a PC's staging build knows itself (its run stamped again as build metadata), the same as the agent records
    /// it, and the build the agent installs over it.
    const RUNNING: &str = "0.0.0-staging.2499+2499";
    const RECORDED: &str = "0.0.0-staging.2499";
    const AGENTS: &str = "0.0.0-staging.2507";

    /// The app's side on the computer `home` is on, running `RUNNING`.
    fn beside(home: &Home) -> Arc<Fake> {
        let ops = Arc::new(Fake::default());
        *ops.home.lock().unwrap_or_else(PoisonError::into_inner) = Some((home.places.clone(), String::from(RUNNING)));
        ops
    }

    /// Whether the build the window holds goes in as the app quits beside `home`. One that doesn't is dropped, so the page shows the agent's state.
    fn installs_on_quit(home: &Home) -> bool {
        let ops = beside(home);
        let updates = holding(&ops);
        let installed = updates.install_on_quit();
        assert_eq!(installed, ops.installed_on_quit.lock().unwrap_or_else(PoisonError::into_inner).len() == 1);
        if !installed {
            assert_eq!(updates.status(), Status::Current, "the build held from before is dropped");
        }
        installed
    }

    /// What the idle install does beside `home` with a build ready for two hours, nobody having used the app for one, and how many installs it tried.
    fn when_idle(home: &Home) -> (Installed, usize) {
        let ops = beside(home);
        let updates = holding(&ops);
        ready_since(&updates, 2 * HOUR);
        ops.idle_secs.store(3600, Ordering::SeqCst);
        let installed = updates.install_when_idle();
        if installed == Installed::Nothing {
            assert_eq!(updates.status(), Status::Current, "the build held from before is dropped");
            assert_eq!(ops.quiet_restarts.load(Ordering::SeqCst), 0);
        }
        (installed, ops.attempts.load(Ordering::SeqCst))
    }

    /// A computer that hosts, whose agent wrote its record and started its setup, which ended the agent: its pid is gone.
    fn replacing(name: &str) -> (Home, std::process::Child) {
        let home = Home::hosting(name);
        let (agent, gone) = ended();
        home.shown(gone, None).pending(RECORDED, AGENTS);
        (home, agent)
    }

    #[test]
    fn quitting_installs_nothing_where_the_agent_installs_the_app() {
        let home = Home::hosting("update-quit-agent");
        home.shown(std::process::id(), None);
        assert!(!installs_on_quit(&home));
    }

    #[test]
    fn quitting_installs_nothing_while_the_agents_setup_replaces_this_build_with_its_pid_gone() {
        // The setup ends the window through Restart Manager: a second setup of the window's would find the app held open by the one the new agent reopens.
        let (home, _agent) = replacing("update-quit-replacing");
        assert!(!installs_on_quit(&home), "the agent's setup runs alone");
    }

    #[test]
    fn quitting_still_installs_on_a_computer_that_does_not_host() {
        assert!(installs_on_quit(&Home::hosted_once("update-quit-no-home")), "nothing of a home here");
        let once = Home::hosted_once("update-quit-hosted-once");
        once.shown(std::process::id(), None).pending(RECORDED, AGENTS);
        assert!(installs_on_quit(&once), "the agent's files left from when it hosted change nothing");
    }

    #[test]
    fn quitting_still_installs_where_the_agent_cannot_replace_the_app_or_is_not_running() {
        let cannot = Home::hosting("update-quit-not-writable");
        cannot.shown(std::process::id(), Some(Code::NotWritable));
        assert!(installs_on_quit(&cannot), "the agent says not_writable");
        let away = Home::hosting("update-quit-agent-away");
        let (_agent, gone) = ended();
        away.shown(gone, None);
        assert!(installs_on_quit(&away), "the agent isn't running, and no update of its own is under way");
        // the build the agent installed, on probation: if its agent never starts, the window's updater is its way on
        away.pending("0.0.0-staging.2400", RECORDED);
        assert!(installs_on_quit(&away));
    }

    #[test]
    fn the_idle_install_stands_aside_the_same_way_and_drops_a_build_from_before_at_its_next_look() {
        let home = Home::hosting("update-idle-agent");
        home.shown(std::process::id(), None);
        assert_eq!(when_idle(&home), (Installed::Nothing, 0));
        let ops = beside(&home);
        let updates = holding(&ops);
        assert_eq!(updates.install_when_idle(), Installed::Nothing);
        assert_eq!(updates.status(), Status::Current, "dropped at the first look, not an hour later");

        let (mid_update, _agent) = replacing("update-idle-replacing");
        assert_eq!(when_idle(&mid_update), (Installed::Nothing, 0), "nor while the agent's setup replaces this build");

        let cannot = Home::hosting("update-idle-not-writable");
        cannot.shown(std::process::id(), Some(Code::NotWritable));
        assert_eq!(when_idle(&cannot), (Installed::Restarting, 1), "where the agent can't replace the app, it goes in as on any other computer");
    }

    #[test]
    fn a_restart_that_reaches_the_window_while_the_agents_setup_replaces_this_build_installs_nothing() {
        let (home, _agent) = replacing("update-restart-replacing");
        let ops = beside(&home);
        let updates = holding(&ops);
        assert_eq!(updates.install(), Installed::Nothing, "the page is told it can't, and the agent's own update goes on");
        assert_eq!(ops.attempts.load(Ordering::SeqCst) + ops.restarts.load(Ordering::SeqCst), 0);
        assert_eq!(updates.status(), Status::Current);

        let away = Home::hosting("update-restart-agent-away");
        let (_agent, gone) = ended();
        away.shown(gone, None);
        let ops = beside(&away);
        assert_eq!(holding(&ops).install(), Installed::Restarting, "with the agent not running and nothing of its own under way, Restart and all");
    }
}

#[test]
fn a_restart_being_put_in_place_reads_as_restarting_and_a_second_press_asks_nothing_more() {
    let ops = Arc::new(Fake::default());
    let slot: Arc<Mutex<Option<std::sync::Weak<Updates>>>> = Arc::default();
    let seen: Arc<Mutex<Vec<(Status, Installed)>>> = Arc::default();
    let (look, keep) = (Arc::clone(&slot), Arc::clone(&seen));
    let (updates, served, key) = holding_with_feed_hooked(
        &ops,
        Arc::new(move || {
            let updates = look.lock().unwrap_or_else(PoisonError::into_inner).as_ref().and_then(std::sync::Weak::upgrade);
            if let Some(updates) = updates {
                keep.lock().unwrap_or_else(PoisonError::into_inner).push((updates.status(), updates.install()));
            }
        }),
    );
    *slot.lock().unwrap_or_else(PoisonError::into_inner) = Some(Arc::downgrade(&updates));
    publish_build(&served, &key, "1.4.0-staging.3", b"build three");
    assert_eq!(updates.install(), Installed::Restarting);
    let seen = seen.lock().unwrap_or_else(PoisonError::into_inner).clone();
    assert!(!seen.is_empty(), "the press looked at the feed for a newer build");
    assert_eq!(
        seen[0],
        (Status::Restarting(String::from("1.4.0-staging.2")), Installed::Waiting),
        "while the newest is got: no Restart to press, and a second press is the one under way"
    );
    assert_eq!(Status::Restarting(String::from("1.2.3")).json(), json!({"state": "restarting", "version": "1.2.3"}));
    assert_eq!(ops.attempts.load(Ordering::SeqCst), 1, "installed once");
}

// Change `host-unpaced`: the staging channel's build checks every 5 minutes with no hold-back, and every other build keeps the production timings.
#[test]
fn only_the_staging_build_is_quick_and_the_production_timings_are_unchanged() {
    let production = Cadence::of(false);
    assert_eq!(production, Cadence::PRODUCTION);
    assert_eq!(
        (
            production.first_check,
            production.every,
            production.focus_stale,
            production.ready_for,
            production.held_back_for,
            production.idle_for,
            production.idle_look
        ),
        (
            Duration::from_secs(30),
            Duration::from_secs(30 * 60),
            Duration::from_secs(10 * 60),
            Duration::from_secs(60 * 60),
            Duration::from_secs(6 * 60 * 60),
            Duration::from_secs(10 * 60),
            Duration::from_secs(30),
        )
    );
    let staging = Cadence::of(true);
    assert_eq!((staging.every, staging.ready_for, staging.held_back_for), (Duration::from_secs(5 * 60), Duration::ZERO, Duration::ZERO));
    assert!(staging.idle_for <= Duration::from_secs(60) && staging.idle_look <= Duration::from_secs(15));
    // A test build, like a developer's and a production one, has the production timings, whatever channel it names.
    assert_eq!(Cadence::this_build(), Cadence::PRODUCTION);
}

// The staging cadence installs a build the moment it is ready and the app has been idle for a minute, though the host is in use.
#[test]
fn a_staging_cadence_installs_a_ready_build_at_the_next_idle_minute_even_while_the_host_is_in_use() {
    let ops = Arc::new(Fake::default());
    let mut updates = holding(&ops);
    let staging = Cadence::STAGING;
    let only = Arc::get_mut(&mut updates).expect("no other holder of the updater");
    (only.ready_for, only.idle_for, only.held_back_for) = (staging.ready_for, staging.idle_for, staging.held_back_for);
    ops.in_use.store(true, Ordering::SeqCst);
    ops.idle_secs.store(59, Ordering::SeqCst);
    assert_eq!(updates.install_when_idle(), Installed::Nothing, "someone used the app 59 seconds ago");
    ops.idle_secs.store(60, Ordering::SeqCst);
    assert_eq!(updates.install_when_idle(), Installed::Restarting, "idle for a minute, ready at once, no hold-back");
}
