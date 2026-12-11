//! The Mac's agent: the bundle it runs and the system's word on the drive, and the real agent on the real home's bundle in a process of its own, its
//! data folder in a test's own temporary one under an identifier of its own. Nothing here registers anything with launchd or touches an app's own folder.

use std::fs;
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

use super::super::host;
use super::{Given, Told, bundled_config, bundled_config_of, free_bytes};
use crate::hands::testing::TempDir;
use crate::home::Places;
use crate::home::private;
use crate::home::state::{self, Status};
use crate::home::supervise::alive;
use crate::home::supervise::tests::{get, pinned_workerd};

/// What `state.json` says of a program a test told the agent to run on a home's bundle.
pub(super) const TOLD_VERSION: &str = "developer-home";
/// The helper's flags: the identifier the agent runs for, the program it runs and the bundle's configuration.
const AGENT: &str = "SYLO_TEST_AGENT";
const PROGRAM: &str = "SYLO_TEST_AGENT_PROGRAM";
const CONFIG: &str = "SYLO_TEST_AGENT_CONFIG";
/// How long anything here is given: a busy machine's first start of the real runtime included.
const WAIT: Duration = Duration::from_secs(120);

/// A build carries the home's bundle only as `Contents/Resources/home/config.capnp` beside its executable; the tests' own binary carries none.
#[test]
fn the_bundle_is_the_one_in_the_apps_resources_or_none() {
    let dir = TempDir::new("agent-bundle");
    let executable = dir.path().join("Sylo.app").join("Contents").join("MacOS").join("sylo-desktop");
    assert_eq!(bundled_config_of(&executable), None, "an app with no bundle");
    let home = dir.path().join("Sylo.app").join("Contents").join("Resources").join("home");
    std::fs::create_dir_all(home.join("config.capnp")).expect("a folder");
    assert_eq!(bundled_config_of(&executable), None, "a folder by the configuration's name");
    std::fs::remove_dir(home.join("config.capnp")).expect("the folder goes");
    std::fs::write(home.join("config.capnp"), "using Workerd = import \"/workerd/workerd.capnp\";\n").expect("a configuration");
    assert_eq!(bundled_config_of(&executable), Some(home.join("config.capnp")));
    assert_eq!(bundled_config(), None, "the tests' binary isn't in an app");
}

/// What the drive's notice and an import's refusal rest on, asked of the system for a real folder.
#[test]
fn the_system_says_what_is_free_where_the_store_is_and_nothing_of_a_place_it_cant_find() {
    let dir = TempDir::new("agent-free");
    let free = free_bytes(dir.path()).expect("a real folder's volume");
    assert!(free > 0, "this Mac isn't full");
    assert_eq!(free_bytes(&dir.path().join("gone").join("gone")), None);
}

/// A separate process of this test program, which runs the agent with the program and bundle its flags name and exits with what it gives. Run as an ordinary
/// test, it does nothing.
#[test]
fn agent_helper() {
    let Some(identifier) = std::env::var_os(AGENT) else { return };
    let told = Told {
        program: PathBuf::from(std::env::var_os(PROGRAM).expect("a program")),
        config: PathBuf::from(std::env::var_os(CONFIG).expect("a configuration")),
    };
    std::process::exit(host(&identifier.to_string_lossy(), "0.0.0", &Given { told: Some(told) }));
}

/// An agent in its own process, ended however the test ends.
struct Started(Child);

impl Drop for Started {
    fn drop(&mut self) {
        if self.0.try_wait().ok().flatten().is_none() {
            let _ = self.0.kill();
            let _ = self.0.wait();
        }
    }
}

impl Started {
    /// Asks it to stop as launchd does at a logout, and gives its exit.
    fn stopped(&mut self) -> i32 {
        // SAFETY: a plain signal to the child this test started, which hasn't been waited for, so its number is still its own.
        assert_eq!(unsafe { libc::kill(libc::pid_t::try_from(self.0.id()).expect("a pid"), libc::SIGTERM) }, 0);
        let until = Instant::now() + WAIT;
        loop {
            if let Some(status) = self.0.try_wait().expect("its state") {
                return status.code().expect("an exit code, not a signal's end");
            }
            assert!(Instant::now() < until, "it didn't end");
            std::thread::sleep(Duration::from_millis(20));
        }
    }
}

/// The agent's log, every line of every day's file.
fn log_of(places: &Places) -> Vec<String> {
    let Ok(files) = fs::read_dir(places.logs()) else { return Vec::new() };
    let mut names: Vec<PathBuf> = files.flatten().map(|file| file.path()).collect();
    names.sort();
    names.iter().filter_map(|file| fs::read_to_string(file).ok()).flat_map(|text| text.lines().map(String::from).collect::<Vec<_>>()).collect()
}

fn logged(places: &Places, name: &str) -> bool {
    log_of(places).iter().any(|line| line.split(' ').nth(1) == Some(name))
}

/// The runtime's port, as the agent told the computer's host.
fn told_port(places: &Places) -> u16 {
    let told: serde_json::Value = serde_json::from_slice(&fs::read(places.root().join(crate::home::keeper::LOCAL_FILE)).expect("told")).expect("JSON");
    u16::try_from(told["port"].as_u64().expect("a port")).expect("a port")
}

/// The real agent, in full, against the real home's bundle, as `apps/home`'s build wrote it to the folder `SYLO_TEST_HOME_BUNDLE` names
/// (`node --conditions=@sylo/source src/build.ts --out <folder> --environment staging`, from `apps/home`), and the pinned workerd. No `device.json`, so no
/// keeper and no tunnel: nothing leaves this Mac. Its `HOME` is a test's folder, so nothing of an app's is read or written. Run by hand:
/// `cargo test --frozen --lib home::agent::macos::tests::on_device -- --ignored --nocapture`.
#[test]
#[ignore = "needs apps/home's bundle built, named by SYLO_TEST_HOME_BUNDLE, and the pinned workerd"]
fn on_device_the_real_agent_hosts_the_homes_bundle_and_ends_with_nothing_left() {
    let bundle = PathBuf::from(std::env::var_os("SYLO_TEST_HOME_BUNDLE").expect("the bundle's folder"));
    let (workerd, version) = pinned_workerd().expect("the pinned workerd");
    let dir = TempDir::new("mac-agent-on-device");
    let identifier = format!("example.home-agent-test-{}", std::process::id());
    let places = Places::under(&dir.path().join("Library").join("Application Support").join(&identifier));
    let began = Instant::now();
    let mut command = Command::new(std::env::current_exe().expect("this test program"));
    command
        .args(["--exact", "home::agent::macos::tests::agent_helper", "--nocapture", "--test-threads=1", "-q"])
        .env("HOME", dir.path())
        .env(AGENT, &identifier)
        .env(PROGRAM, &workerd)
        .env(CONFIG, bundle.join("config.capnp"))
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    // launchd starts the agent as its process's first thread, which blocks the signals before any other starts; the test harness has threads of its own
    // first, which a signal would end. Blocked from the start, as an exec keeps them, every thread of it leaves them to the agent's.
    // SAFETY: between the fork and the exec only the signal mask of the one thread there is changed, with no allocation and no lock taken.
    unsafe {
        std::os::unix::process::CommandExt::pre_exec(&mut command, || {
            let mut set: libc::sigset_t = std::mem::zeroed();
            libc::sigemptyset(&mut set);
            for signal in [libc::SIGTERM, libc::SIGINT, libc::SIGHUP] {
                libc::sigaddset(&mut set, signal);
            }
            match libc::pthread_sigmask(libc::SIG_BLOCK, &set, std::ptr::null_mut()) {
                0 => Ok(()),
                code => Err(std::io::Error::from_raw_os_error(code)),
            }
        });
    }
    let mut agent = Started(command.spawn().expect("the agent"));
    let until = Instant::now() + WAIT;
    while state::read(&places.state()).is_none_or(|state| state.runtime.status != Status::Running) {
        assert!(agent.0.try_wait().expect("its state").is_none(), "it ended: {:?}", log_of(&places));
        assert!(Instant::now() < until, "it didn't run: {:?}", log_of(&places));
        std::thread::sleep(Duration::from_millis(50));
    }
    println!("workerd {version} running after {:?}", began.elapsed());
    let runtime: u32 = fs::read_to_string(places.started()).expect("written down").trim().parse().expect("a number");
    let port = told_port(&places);
    let health = get(port, "/health");
    assert!(health.ends_with(r#"{"ok":true}"#), "{health}");
    let state = state::read(&places.state()).expect("a state");
    println!("state.json says {state:?}");
    assert_eq!((state.runtime.version.as_deref(), state.agent), (Some(TOLD_VERSION), agent.0.id()));
    assert!(log_of(&places).iter().any(|line| line.ends_with(" home.agent.bundle bundled=1")), "{:?}", log_of(&places));
    let stopping = Instant::now();
    assert_eq!(agent.stopped(), 0, "a stop is a clean end: launchd starts nothing again");
    println!("stopped in {:?}, and workerd with it", stopping.elapsed());
    assert!(!alive(runtime), "its runtime ended with it");
    assert_eq!(state::read(&places.state()).map(|state| state.runtime.status), Some(Status::Stopped));
    assert!(!places.started().exists() && !places.root().join(crate::home::keeper::LOCAL_FILE).exists(), "nothing says it still runs");
    assert!(private::lock(&places.lock()).is_some(), "the lock is free");
    assert!(logged(&places, "home.agent.stopped"), "{:?}", log_of(&places));
    println!("its log:");
    for line in log_of(&places) {
        println!("  {line}");
    }
    assert!(!places.data().join(crate::diagnostics::AGENT_PANICS_FILE).exists(), "no panic");
}
