//! Registering the agent with Windows, so `sylo-desktop --home` runs at every login and starts again if it ends: one Scheduled Task of this person's, made from
//! XML with `schtasks`, unelevated. launchd is the Mac's way of doing this (`register`).
//!
//! - **A logon trigger** starts it as the person signs in. `schtasks /sc onlogon` is refused without elevation; a task made from XML that names the person isn't.
//! - **A repeating timer** starts it again within a minute of ending, as a logon trigger first fires at the next login, and a take-in needs its agent back now.
//!   Windows' own `RestartOnFailure` is no use here: it doesn't run again a program that exited with an error.
//! - **`IgnoreNew`** leaves a running agent alone, whatever the timer says.
//! - **Normal priority,** as a task's default is below normal, in its memory and disk too, and the agent and its runtime would inherit that.
//! - **The window asks at once** while it is open (`watch`), as a minute is the timer's shortest: a move in ends the agent twice with the person watching, and their
//!   chat says it is waiting for as long as the second takes. With no window open the timer is what's left, as nobody is watching then.
//!
//! So unlike launchd's, which starts again only an agent that didn't exit cleanly, this starts any agent that ended. One that should stay gone takes its task away
//! first: `home_cancel`, and a home its chain no longer names (`agent::windows`). A person stopping it by hand has it back within a minute.
//!
//! An uninstall takes the task away too, whatever the person keeps, a reinstall's "Uninstall before installing" among them, and nothing of a take-in
//! registers it again. So the window's start makes it again where a Sylo lives here and its task is gone (`register_again`), and leaves one that is there.
//!
//! A task's name is the whole machine's, not a person's, so it carries their SID: without it a second person on this PC would be refused theirs. Its command is
//! the program the window ran as, and it gets none of the window's environment, so a developer's `SYLO_DEV_HOME_*` has to be among the user's own variables.
//!
//! The system is behind `Scheduler`, so the tests run with a fake and register nothing.

use std::fs;
use std::io::Write as _;
use std::os::windows::process::CommandExt as _;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use windows::Win32::System::Threading::CREATE_NO_WINDOW;

use super::{ARG, Places, private, state, supervise};

/// The earliest a timer's minutes count from: any time past, so the next one comes within a minute of being made.
const SINCE: &str = "2026-01-01T00:00:00";
/// Where the task's XML waits for `schtasks`, in the home's own private folder, for no longer than the call.
const XML_FILE: &str = "login-task.xml";
/// How often the window looks for the agent.
const LOOK_EVERY: Duration = Duration::from_secs(1);
/// How long after asking it asks again, as a start asked for while the last one is still ending does nothing, doubled up to `ASK_AT_MOST` for one that keeps ending.
const ASK_AGAIN: Duration = Duration::from_secs(3);
const ASK_AT_MOST: Duration = Duration::from_secs(60);
/// Whether this window is looking for the agent.
static WATCHING: AtomicBool = AtomicBool::new(false);

/// What the task's account is called, two ways: the logon trigger names `account`, the principal `sid`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Person {
    pub sid: String,
    pub account: String,
}

impl Person {
    fn this_one() -> Option<Self> {
        Some(Self { sid: private::own_sid().ok()?, account: private::own_account().ok()? })
    }
}

/// The system's scheduler, or a test's fake: each answers whether it did what was asked.
pub trait Scheduler {
    fn create(&self, name: &str, xml: &Path) -> bool;
    fn run(&self, name: &str) -> bool;
    fn delete(&self, name: &str) -> bool;
    fn exists(&self, name: &str) -> bool;
}

/// The task's name for the app `identifier` and this person; `None` for an id that couldn't name a home.
pub fn name(identifier: &str, sid: &str) -> Option<String> {
    crate::local_data::is_identifier(identifier).then(|| format!("{identifier}.home-{sid}"))
}

/// Text as it may stand in the task's XML; `None` for a control character, which neither a path nor an account holds.
fn escaped(text: &str) -> Option<String> {
    if text.chars().any(char::is_control) {
        return None;
    }
    Some(text.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;").replace('\'', "&apos;"))
}

/// The task for `person`, running `exe`; `None` for a path that isn't absolute, or that XML can't hold.
pub fn task_xml(exe: &Path, person: &Person) -> Option<String> {
    let exe = exe.is_absolute().then(|| exe.to_str()).flatten().and_then(escaped)?;
    let (sid, account) = (escaped(&person.sid)?, escaped(&person.account)?);
    Some(format!(
        r#"<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo><Description>Keeps your Sylo running on this PC.</Description></RegistrationInfo>
  <Triggers>
    <LogonTrigger><Enabled>true</Enabled><UserId>{account}</UserId></LogonTrigger>
    <TimeTrigger><Repetition><Interval>PT1M</Interval><StopAtDurationEnd>false</StopAtDurationEnd></Repetition><StartBoundary>{SINCE}</StartBoundary><Enabled>true</Enabled></TimeTrigger>
  </Triggers>
  <Principals><Principal id="Author"><UserId>{sid}</UserId><LogonType>InteractiveToken</LogonType><RunLevel>LeastPrivilege</RunLevel></Principal></Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
    <Priority>5</Priority>
  </Settings>
  <Actions Context="Author"><Exec><Command>{exe}</Command><Arguments>{ARG}</Arguments></Exec></Actions>
</Task>
"#
    ))
}

/// The XML as `schtasks` reads it, which it says in its first line: UTF-16 with a byte order mark.
fn utf16(text: &str) -> Vec<u8> {
    [0xFF, 0xFE].into_iter().chain(text.encode_utf16().flat_map(u16::to_le_bytes)).collect()
}

/// Makes the task, or makes it again, and starts the agent now: true once the task is there. A start that fails is only slower, as the timer starts it next.
pub fn register(scheduler: &dyn Scheduler, person: &Person, identifier: &str, exe: &Path, folder: &Path) -> bool {
    let (Some(name), Some(xml)) = (name(identifier, &person.sid), task_xml(exe, person)) else { return false };
    let file = folder.join(XML_FILE);
    let _ = fs::remove_file(&file);
    let written = private::new_file(&file).and_then(|mut made| made.write_all(&utf16(&xml)));
    let created = written.is_ok() && scheduler.create(&name, &file);
    let _ = fs::remove_file(&file);
    if created {
        let _ = scheduler.run(&name);
    }
    created
}

/// Takes the task away, which doesn't stop an agent it started: true once there is none.
pub fn unregister(scheduler: &dyn Scheduler, sid: &str, identifier: &str) -> bool {
    let Some(name) = name(identifier, sid) else { return false };
    scheduler.delete(&name) || !scheduler.exists(&name)
}

/// `schtasks.exe`, from the system's own folder and nowhere the environment says.
struct Schtasks(PathBuf);

impl Schtasks {
    fn of_the_system() -> Option<Self> {
        Some(Self(PathBuf::from(supervise::system_root()?).join("System32").join("schtasks.exe")))
    }

    /// Whether it says it did it: only its exit, as its words are in the system's language.
    fn answered(&self, args: &[&std::ffi::OsStr]) -> bool {
        let mut command = Command::new(&self.0);
        command.args(args).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).creation_flags(CREATE_NO_WINDOW.0);
        command.status().is_ok_and(|status| status.success())
    }
}

impl Scheduler for Schtasks {
    fn create(&self, name: &str, xml: &Path) -> bool {
        self.answered(&["/create".as_ref(), "/tn".as_ref(), name.as_ref(), "/xml".as_ref(), xml.as_os_str(), "/f".as_ref()])
    }

    fn run(&self, name: &str) -> bool {
        self.answered(&["/run".as_ref(), "/tn".as_ref(), name.as_ref()])
    }

    fn delete(&self, name: &str) -> bool {
        self.answered(&["/delete".as_ref(), "/tn".as_ref(), name.as_ref(), "/f".as_ref()])
    }

    fn exists(&self, name: &str) -> bool {
        self.answered(&["/query".as_ref(), "/tn".as_ref(), name.as_ref()])
    }
}

/// When to ask for an agent that's gone: at once, then less and less often while it stays gone, and at once again the next time it goes.
struct Asking {
    next: Option<Instant>,
    wait: Duration,
}

impl Asking {
    const fn new() -> Self {
        Self { next: None, wait: ASK_AGAIN }
    }

    fn due(&mut self, alive: bool, now: Instant) -> bool {
        if alive {
            *self = Self::new();
            return false;
        }
        if self.next.is_some_and(|next| now < next) {
            return false;
        }
        self.next = Some(now + self.wait);
        self.wait = (self.wait * 2).min(ASK_AT_MOST);
        true
    }
}

/// Looks for the agent for as long as this window runs, or until its task is gone, and has the task start one that isn't there.
fn watch(identifier: &str) {
    if WATCHING.swap(true, Ordering::SeqCst) {
        return;
    }
    let ready = (|| Some((Places::of(identifier)?, Schtasks::of_the_system()?, name(identifier, &private::own_sid().ok()?)?)))();
    let Some((places, scheduler, name)) = ready else {
        WATCHING.store(false, Ordering::SeqCst);
        return;
    };
    std::thread::spawn(move || {
        let mut asking = Asking::new();
        while WATCHING.load(Ordering::SeqCst) {
            let alive = state::read(&places.state()).is_some_and(|state| supervise::alive(state.agent));
            if asking.due(alive, Instant::now()) && !scheduler.run(&name) && !scheduler.exists(&name) {
                WATCHING.store(false, Ordering::SeqCst);
            }
            std::thread::sleep(LOOK_EVERY);
        }
    });
}

/// `register` for the app `identifier`, running this very program, and the window looking for its agent from now on.
pub fn register_this_build(identifier: &str) -> bool {
    let ready = (|| {
        let places = Places::of(identifier)?;
        places.make().ok()?;
        Some((Schtasks::of_the_system()?, Person::this_one()?, std::env::current_exe().ok()?, places.temp()))
    })();
    let registered = ready.is_some_and(|(scheduler, person, exe, folder)| register(&scheduler, &person, identifier, &exe, &folder));
    if registered {
        watch(identifier);
    }
    registered
}

/// `unregister` for the app `identifier`.
pub fn unregister_this_build(identifier: &str) -> bool {
    WATCHING.store(false, Ordering::SeqCst);
    let ready = (|| Some((Schtasks::of_the_system()?, private::own_sid().ok()?)))();
    ready.is_some_and(|(scheduler, sid)| unregister(&scheduler, &sid, identifier))
}

/// What `register_again` found, and did.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Again {
    /// No Sylo lives here, or the system can't be asked: nothing registered.
    Nothing,
    /// The task is there, and left as it is.
    There,
    /// It was gone, and is there again.
    Registered,
    /// It was gone, and the system refused it.
    Refused,
}

/// The task called `name` made again by `register` where a Sylo lives here (`lives_here`) and the task is gone. Nothing is asked of the system where none lives
/// here, and `lives_here` is asked again once the task is found gone, as a wipe takes the device's record away before the task.
pub fn register_again(scheduler: &dyn Scheduler, name: &str, lives_here: impl Fn() -> bool, register: impl FnOnce() -> bool) -> Again {
    if !lives_here() {
        return Again::Nothing;
    }
    if scheduler.exists(name) {
        return Again::There;
    }
    if !lives_here() {
        return Again::Nothing;
    }
    if register() { Again::Registered } else { Again::Refused }
}

/// `register_again` for the app `identifier`, registering this very program as `register_this_build` does: it runs `schtasks`, so never on the window's thread.
pub fn register_again_this_build(identifier: &str, lives_here: impl Fn() -> bool) -> Again {
    let ready = (|| Some((Schtasks::of_the_system()?, name(identifier, &private::own_sid().ok()?)?)))();
    let Some((scheduler, name)) = ready else { return Again::Nothing };
    register_again(&scheduler, &name, lives_here, || register_this_build(identifier))
}

#[cfg(test)]
mod tests {
    use std::cell::RefCell;
    use std::time::{Duration, Instant};

    use super::*;
    use crate::hands::b64u;
    use crate::hands::testing::TempDir;
    use crate::home::keeper::device::Hosted;
    use crate::home::keeper::write_private;
    use crate::home::{leave, take_in};

    fn person() -> Person {
        Person { sid: String::from("S-1-5-21-1-2-3-1001"), account: String::from("PC\\Ana") }
    }

    /// Writes down what it's asked, reads the XML the way the system would while it is there, and answers as it was told.
    #[derive(Default)]
    struct Fake {
        calls: RefCell<Vec<String>>,
        xml: RefCell<Option<String>>,
        refuse_create: bool,
        refuse_run: bool,
        refuse_delete: bool,
        exists: bool,
    }

    impl Scheduler for Fake {
        fn create(&self, name: &str, xml: &Path) -> bool {
            self.calls.borrow_mut().push(format!("create {name}"));
            let bytes = fs::read(xml).expect("the XML is there for the call");
            assert_eq!(bytes[..2], [0xFF, 0xFE], "a byte order mark");
            let units: Vec<u16> = bytes[2..].as_chunks::<2>().0.iter().map(|unit| u16::from_le_bytes(*unit)).collect();
            *self.xml.borrow_mut() = Some(String::from_utf16(&units).expect("UTF-16"));
            !self.refuse_create
        }

        fn run(&self, name: &str) -> bool {
            self.calls.borrow_mut().push(format!("run {name}"));
            !self.refuse_run
        }

        fn delete(&self, name: &str) -> bool {
            self.calls.borrow_mut().push(format!("delete {name}"));
            !self.refuse_delete
        }

        fn exists(&self, name: &str) -> bool {
            self.calls.borrow_mut().push(format!("exists {name}"));
            self.exists
        }
    }

    const NAME: &str = "im.sylo.desktop.home-S-1-5-21-1-2-3-1001";

    #[test]
    fn a_tasks_name_is_this_persons_as_well_as_this_apps() {
        assert_eq!(name("im.sylo.desktop", &person().sid).as_deref(), Some(NAME));
        assert_ne!(name("im.sylo.desktop", "S-1-5-21-1-2-3-1002"), name("im.sylo.desktop", "S-1-5-21-1-2-3-1001"), "a second person on this PC");
        assert_ne!(name("im.sylo.desktop.staging", &person().sid), name("im.sylo.desktop", &person().sid), "a second channel");
        for bad in ["", "..\\other", "a/b"] {
            assert_eq!(name(bad, &person().sid), None, "{bad}");
        }
    }

    #[test]
    fn the_task_starts_at_login_and_again_within_a_minute_and_leaves_a_running_agent_alone() {
        let xml = task_xml(Path::new("C:\\Apps\\Sylo\\sylo-desktop.exe"), &person()).expect("the task");
        for part in [
            "<LogonTrigger><Enabled>true</Enabled><UserId>PC\\Ana</UserId></LogonTrigger>",
            "<Interval>PT1M</Interval><StopAtDurationEnd>false</StopAtDurationEnd>",
            "<MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>",
            "<UserId>S-1-5-21-1-2-3-1001</UserId><LogonType>InteractiveToken</LogonType><RunLevel>LeastPrivilege</RunLevel>",
            "<DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>",
            "<StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>",
            "<ExecutionTimeLimit>PT0S</ExecutionTimeLimit>",
            "<Priority>5</Priority>",
            "<Command>C:\\Apps\\Sylo\\sylo-desktop.exe</Command><Arguments>--home</Arguments>",
        ] {
            assert!(xml.contains(part), "{part}");
        }
    }

    #[test]
    fn what_xml_would_read_as_markup_is_escaped_and_what_it_cannot_hold_is_refused() {
        let xml = task_xml(Path::new("C:\\R&D <new>\\sylo.exe"), &Person { sid: person().sid, account: String::from("PC\\O'Neil") }).expect("the task");
        assert!(xml.contains("<Command>C:\\R&amp;D &lt;new&gt;\\sylo.exe</Command>"));
        assert!(xml.contains("<UserId>PC\\O&apos;Neil</UserId>"));
        assert_eq!(task_xml(Path::new("sylo-desktop.exe"), &person()), None, "not absolute");
        assert_eq!(task_xml(Path::new("C:\\a\nb.exe"), &person()), None, "a control character");
    }

    #[test]
    fn registering_makes_the_task_starts_the_agent_now_and_leaves_no_file() {
        let dir = TempDir::new("home-login-task");
        let fake = Fake::default();
        assert!(register(&fake, &person(), "im.sylo.desktop", Path::new("C:\\a.exe"), dir.path()));
        assert_eq!(*fake.calls.borrow(), [format!("create {NAME}"), format!("run {NAME}")]);
        assert_eq!(fake.xml.borrow().as_deref(), task_xml(Path::new("C:\\a.exe"), &person()).as_deref());
        assert!(!dir.path().join(XML_FILE).exists());
    }

    #[test]
    fn a_file_left_by_a_register_that_died_is_no_obstacle() {
        let dir = TempDir::new("home-login-task-left");
        fs::write(dir.path().join(XML_FILE), "old").expect("left behind");
        let fake = Fake::default();
        assert!(register(&fake, &person(), "im.sylo.desktop", Path::new("C:\\a.exe"), dir.path()));
        assert!(fake.xml.borrow().as_deref().is_some_and(|xml| xml.starts_with("<?xml")));
    }

    #[test]
    fn a_task_refused_is_a_failure_with_nothing_started() {
        let dir = TempDir::new("home-login-task-refused");
        let fake = Fake { refuse_create: true, ..Fake::default() };
        assert!(!register(&fake, &person(), "im.sylo.desktop", Path::new("C:\\a.exe"), dir.path()));
        assert_eq!(*fake.calls.borrow(), [format!("create {NAME}")]);
        assert!(!dir.path().join(XML_FILE).exists());
    }

    /// The timer starts it within a minute anyway.
    #[test]
    fn a_start_refused_is_no_failure() {
        let dir = TempDir::new("home-login-task-run");
        assert!(register(&Fake { refuse_run: true, ..Fake::default() }, &person(), "im.sylo.desktop", Path::new("C:\\a.exe"), dir.path()));
    }

    #[test]
    fn nothing_is_asked_of_the_system_for_an_app_or_a_path_that_cant_be_registered() {
        let dir = TempDir::new("home-login-task-bad");
        let fake = Fake::default();
        assert!(!register(&fake, &person(), "..\\other", Path::new("C:\\a.exe"), dir.path()));
        assert!(!register(&fake, &person(), "im.sylo.desktop", Path::new("a.exe"), dir.path()));
        assert!(!unregister(&fake, &person().sid, "..\\other"));
        assert!(fake.calls.borrow().is_empty());
    }

    #[test]
    fn unregistering_is_done_once_no_task_is_there() {
        let sid = person().sid;
        assert!(unregister(&Fake::default(), &sid, "im.sylo.desktop"), "deleted");
        assert!(unregister(&Fake { refuse_delete: true, exists: false, ..Fake::default() }, &sid, "im.sylo.desktop"), "there was none");
        assert!(!unregister(&Fake { refuse_delete: true, exists: true, ..Fake::default() }, &sid, "im.sylo.desktop"), "it is still there");
    }

    #[test]
    fn an_agent_gone_is_asked_for_at_once_then_less_and_less_often() {
        let began = Instant::now();
        let at = |seconds: u64| began + Duration::from_secs(seconds);
        let mut asking = Asking::new();
        assert!(!asking.due(true, at(0)), "there it is");
        assert!(asking.due(false, at(1)), "at once");
        assert!(!asking.due(false, at(2)), "not again so soon");
        assert!(asking.due(false, at(4)), "three seconds on");
        assert!(!asking.due(false, at(9)), "then six");
        assert!(asking.due(false, at(10)), "six on");
        for second in 11..1000 {
            let _ = asking.due(false, at(second));
        }
        assert_eq!(asking.wait, ASK_AT_MOST, "no less often than this");
    }

    #[test]
    fn an_agent_that_came_back_is_asked_for_at_once_the_next_time() {
        let began = Instant::now();
        let at = |seconds: u64| began + Duration::from_secs(seconds);
        let mut asking = Asking::new();
        for second in [0, 3, 9, 21] {
            assert!(asking.due(false, at(second)), "{second}");
        }
        assert!(!asking.due(true, at(22)));
        assert!(asking.due(false, at(23)), "at once, whatever it waited before");
        assert_eq!(asking.wait, ASK_AGAIN * 2);
    }

    /// A home's folder under `dir` whose take-in finished, as the take-in writes `device.json`.
    fn hosting(dir: &Path) -> Places {
        let places = Places::under(dir);
        places.make().expect("the home's folders");
        let record = serde_json::json!({
            "account": b64u::encode(&[7; 32]),
            "device": b64u::encode(&[3; 16]),
            "tag": "LoginTaskTag",
            "environment": "staging",
            "backend": "https://api.example.com",
            "pin": {"seq": 1, "head": b64u::encode(&[1; 32])},
        });
        write_private(&places.device(), record.to_string().as_bytes()).expect("device.json");
        places
    }

    /// What the window's start does for the home at `places`, its keys here, with `fake` for the system.
    fn again(fake: &Fake, places: &Places) -> Again {
        let lives_here = || take_in::lives_here(places, &|_: &Hosted| true);
        register_again(fake, NAME, lives_here, || register(fake, &person(), "im.sylo.desktop", Path::new("C:\\a.exe"), &places.temp()))
    }

    /// An uninstall that kept the person's Sylo took its task away: the window's next start makes it again and starts the agent now.
    #[test]
    fn a_sylo_living_here_whose_task_is_gone_gets_it_again() {
        let dir = TempDir::new("home-login-task-again");
        let places = hosting(dir.path());
        let fake = Fake::default();
        assert_eq!(again(&fake, &places), Again::Registered);
        assert_eq!(*fake.calls.borrow(), [format!("exists {NAME}"), format!("create {NAME}"), format!("run {NAME}")]);
        assert!(fake.xml.borrow().as_deref().is_some_and(|xml| xml.contains("<Arguments>--home</Arguments>")), "the agent's task");
        assert_eq!(again(&Fake { refuse_create: true, ..Fake::default() }, &places), Again::Refused, "a refusal is said, and nothing else");
    }

    #[test]
    fn a_task_that_is_there_is_left_as_it_is() {
        let dir = TempDir::new("home-login-task-there");
        let places = hosting(dir.path());
        let fake = Fake { exists: true, ..Fake::default() };
        assert_eq!(again(&fake, &places), Again::There);
        assert_eq!(*fake.calls.borrow(), [format!("exists {NAME}")], "not made again at each start");
    }

    /// No home, a take-in under way (which registers its own task, and whose cancel takes it away), a move back, a home the account's chain no longer names
    /// (the agent took its task away on purpose) and another computer's copy: the system is asked nothing.
    #[test]
    fn nothing_is_asked_of_the_system_where_no_sylo_lives_here() {
        let fake = Fake::default();
        let dir = TempDir::new("home-login-task-none");
        let places = Places::under(dir.path());
        places.make().expect("the home's folders");
        assert_eq!(again(&fake, &places), Again::Nothing, "no home");

        let record = take_in::Record {
            version: 1,
            account: b64u::encode(&[7; 32]),
            device: b64u::encode(&[3; 16]),
            tag: String::from("LoginTaskTag"),
            environment: String::from("staging"),
            backend: String::from("https://api.example.com"),
            step: take_in::Step::Commit,
            at: 1,
            restored: false,
            signed: None,
            failed: None,
            moving: None,
        };
        take_in::write(&places.root().join(take_in::FILE), &record).expect("a take-in's record");
        assert!(take_in::read(&places.root().join(take_in::FILE)).is_some());
        assert_eq!(again(&fake, &places), Again::Nothing, "a take-in under way");

        let dir = TempDir::new("home-login-task-leaving");
        let places = hosting(dir.path());
        leave::write(&places.root().join(leave::FILE), &leave::Record::new([7; 32], [3; 16], "LoginTaskTag", 1)).expect("a leave's record");
        assert_eq!(again(&fake, &places), Again::Nothing, "a move back");

        let dir = TempDir::new("home-login-task-not-home");
        let places = hosting(dir.path());
        let runtime = state::Runtime { status: state::Status::Failed, restarts: 0, at: 1, version: None, code: Some(state::Code::NotHome) };
        state::write(&places.state(), &state::State::new(1, runtime)).expect("the agent's state");
        assert_eq!(again(&fake, &places), Again::Nothing, "a home its chain no longer names");

        let dir = TempDir::new("home-login-task-elsewhere");
        let places = hosting(dir.path());
        let elsewhere = register_again(&fake, NAME, || take_in::lives_here(&places, &|_: &Hosted| false), || panic!("registered"));
        assert_eq!(elsewhere, Again::Nothing, "another computer's home, its keys not here");
        assert!(fake.calls.borrow().is_empty(), "{:?}", fake.calls.borrow());
    }

    /// A wipe takes `device.json` away before the task: a home gone between the two looks gets no task back.
    #[test]
    fn a_home_wiped_while_its_task_was_looked_for_gets_none() {
        let fake = Fake::default();
        let looks = std::cell::Cell::new(0);
        let lives_here = || {
            looks.set(looks.get() + 1);
            looks.get() == 1
        };
        assert_eq!(register_again(&fake, NAME, lives_here, || panic!("registered")), Again::Nothing);
        assert_eq!(*fake.calls.borrow(), [format!("exists {NAME}")]);
    }

    /// Takes the real task away, however the test below ends.
    struct Gone<'a>(&'a Schtasks, &'a str);

    impl Drop for Gone<'_> {
        fn drop(&mut self) {
            let _ = unregister(self.0, self.1, "im.sylo.desktop.tasktest");
        }
    }

    /// The whole of it against the real scheduler: the XML taken unelevated, started at once, and started again by the timer after each exit with an error.
    #[test]
    #[ignore = "run by hand: it makes a real Scheduled Task for about three minutes, which no test should do on anyone's machine unasked"]
    fn the_system_takes_the_task_starts_it_now_and_again_after_each_exit() {
        let dir = TempDir::new("home-login-task-real");
        let ran = dir.path().join("ran.txt");
        let program = dir.path().join("exits.cmd");
        fs::write(&program, format!("@echo ran>>\"{}\"\r\n@exit /b 1\r\n", ran.display())).expect("the program");
        let scheduler = Schtasks::of_the_system().expect("the system's folder");
        let person = Person::this_one().expect("this person");
        let _gone = Gone(&scheduler, &person.sid);
        println!("account {} sid {}", person.account, person.sid);
        assert!(register(&scheduler, &person, "im.sylo.desktop.tasktest", &program, dir.path()), "the XML is taken");
        let name = name("im.sylo.desktop.tasktest", &person.sid).expect("a name");
        assert!(scheduler.exists(&name), "it is there");
        let count = || fs::read_to_string(&ran).map_or(0, |text| text.lines().count());
        let began = Instant::now();
        while count() == 0 && began.elapsed() < Duration::from_secs(20) {
            std::thread::sleep(Duration::from_millis(250));
        }
        println!("started after {} ms", began.elapsed().as_millis());
        assert_eq!(count(), 1, "started now, not at the next minute");
        while count() < 3 && began.elapsed() < Duration::from_secs(190) {
            std::thread::sleep(Duration::from_secs(1));
        }
        println!("ran {} times in {} s", count(), began.elapsed().as_secs());
        assert!(count() >= 3, "the timer starts it again each minute");
        assert!(unregister(&scheduler, &person.sid, "im.sylo.desktop.tasktest"), "it goes");
        assert!(!scheduler.exists(&name), "and is gone");
    }
}
