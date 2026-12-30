//! What a Windows uninstall has the app do before it removes it (`windows/hooks.nsh`), in place of starting: `--unregister` every time, whatever the
//! person keeps, so nothing is left to start a program that is gone (exit 1 when something stayed); `--remove-local-data` too when they also ask for
//! their data to go, which a person on Linux or macOS runs themselves (exit 1 when something stayed, 2 when it refused to start).
//!
//! The folders `--remove-local-data` removes are the ones Tauri and the system's web view keep for this build's identifier, which tells a
//! channel's builds apart (`im.sylo.desktop`, `im.sylo.desktop.staging`): its data, local data, cache, config and logs (on Linux and Windows the web view's own
//! data, the page's storage among it, is in the local data folder), and on macOS also WebKit's data, its cookies and HTTP storage, the saved
//! window state and the app's preferences. Each is found from the environment as Tauri's own paths are (`%APPDATA%`, `%LOCALAPPDATA%`,
//! `$XDG_DATA_HOME`, `$XDG_CONFIG_HOME`, `$XDG_CACHE_HOME`, `$HOME`), and nothing is removed unless every base folder is absolute and the
//! identifier is a reverse-DNS name, so a missing or odd setting can't point it at anything else. A link is removed, never followed.
//! The keys the system holds for this build go too (`keys::remove_all`): its Keychain items on a Mac, its TPM and software-provider keys on
//! Windows; Linux's are files in the data folder. On Windows a folder the person chose for their Sylo goes too; a drive that's away keeps that folder.

use std::ffi::{OsStr, OsString};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

/// The argument that runs this in place of the app.
pub const FLAG: &str = "--remove-local-data";

/// The argument that runs `run_unregister` in place of the app.
pub const UNREGISTER_FLAG: &str = "--unregister";

/// The systems whose folders differ.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum System {
    MacOs,
    Windows,
    Linux,
}

impl System {
    /// The system this build is for.
    pub const fn this() -> Self {
        if cfg!(target_os = "macos") {
            Self::MacOs
        } else if cfg!(target_os = "windows") {
            Self::Windows
        } else {
            Self::Linux
        }
    }
}

/// Why nothing was removed.
#[derive(Debug, PartialEq, Eq)]
pub enum Refusal {
    /// The identifier isn't a reverse-DNS name, so a folder named after it could be anything.
    Identifier,
    /// This environment variable, which a base folder comes from, is missing or not an absolute path.
    Base(&'static str),
}

/// Whether the program's arguments (its own path first) ask for this.
pub fn asked<T: AsRef<OsStr>>(args: impl IntoIterator<Item = T>) -> bool {
    args.into_iter().skip(1).any(|arg| arg.as_ref() == FLAG)
}

/// Whether the program's arguments (its own path first) ask for `--unregister`.
pub fn unregister_asked<T: AsRef<OsStr>>(args: impl IntoIterator<Item = T>) -> bool {
    args.into_iter().skip(1).any(|arg| arg.as_ref() == UNREGISTER_FLAG)
}

/// Whether `identifier` is a reverse-DNS name: two or more parts of letters, digits and hyphens, each starting with a letter or digit.
pub fn is_identifier(identifier: &str) -> bool {
    let parts: Vec<&str> = identifier.split('.').collect();
    identifier.len() <= 255
        && parts.len() >= 2
        && parts.iter().all(|part| {
            part.bytes().next().is_some_and(|first| first.is_ascii_alphanumeric()) && part.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
        })
}

/// An environment variable's value as an absolute folder, or the refusal naming it.
fn base(env: &impl Fn(&str) -> Option<OsString>, name: &'static str) -> Result<PathBuf, Refusal> {
    env(name).map(PathBuf::from).filter(|path| path.is_absolute()).ok_or(Refusal::Base(name))
}

/// An XDG folder: its variable when that's an absolute path (the specification ignores a relative one), else its default under `$HOME`.
fn xdg(env: &impl Fn(&str) -> Option<OsString>, name: &'static str, home: &Path, default: &str) -> PathBuf {
    env(name).map(PathBuf::from).filter(|path| path.is_absolute()).unwrap_or_else(|| home.join(default))
}

/// The folders and files `identifier`'s builds keep on `system`, from the environment `env` reads, each once.
pub fn folders(system: System, identifier: &str, env: impl Fn(&str) -> Option<OsString>) -> Result<Vec<PathBuf>, Refusal> {
    if !is_identifier(identifier) {
        return Err(Refusal::Identifier);
    }
    let mut found = match system {
        System::Windows => vec![base(&env, "APPDATA")?.join(identifier), base(&env, "LOCALAPPDATA")?.join(identifier)],
        System::Linux => {
            let home = base(&env, "HOME")?;
            vec![
                xdg(&env, "XDG_DATA_HOME", &home, ".local/share").join(identifier),
                xdg(&env, "XDG_CONFIG_HOME", &home, ".config").join(identifier),
                xdg(&env, "XDG_CACHE_HOME", &home, ".cache").join(identifier),
            ]
        }
        System::MacOs => {
            let home = base(&env, "HOME")?;
            let library = home.join("Library");
            let mut found = vec![
                library.join("Application Support").join(identifier),
                library.join("Caches").join(identifier),
                library.join("Logs").join(identifier),
                library.join("WebKit").join(identifier),
                library.join("HTTPStorages").join(identifier),
                library.join("HTTPStorages").join(format!("{identifier}.binarycookies")),
                library.join("Saved Application State").join(format!("{identifier}.savedState")),
                library.join("Preferences").join(format!("{identifier}.plist")),
            ];
            // The LaunchAgent that opens the app at login (`hands::login`) is the app's own, whichever the person's choice was.
            found.extend(crate::hands::login::agent_path(&home, identifier));
            found
        }
    };
    let mut seen = Vec::new();
    found.retain(|path| {
        let new = !seen.contains(path);
        seen.push(path.clone());
        new
    });
    Ok(found)
}

/// Removes one folder or file: a link itself, never what it points to; one that isn't there is already gone.
fn remove_one(path: &Path) -> io::Result<()> {
    let removed = match fs::symlink_metadata(path) {
        Err(error) => Err(error),
        Ok(found) if found.is_dir() => fs::remove_dir_all(path),
        Ok(_) => fs::remove_file(path),
    };
    match removed {
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
        other => other,
    }
}

/// Removes each of `paths`, going on past one that fails, and gives back those that failed with why.
pub fn remove_all(paths: &[PathBuf]) -> Vec<(PathBuf, io::Error)> {
    paths.iter().filter_map(|path| remove_one(path).err().map(|error| (path.clone(), error))).collect()
}

/// Takes this program out of the person's Chrome: its native messaging host manifest, when it names this program (`browser_manifest`), and on
/// Windows the registry key that points Chrome at it. Another Sylo app's manifest, and a Chrome without one, are left.
fn forget_browser_host() -> Result<(), (PathBuf, io::Error)> {
    let Some(home) = crate::hands::browser_manifest::user_home() else {
        return Ok(());
    };
    let Ok(exe) = std::env::current_exe().and_then(fs::canonicalize) else {
        return Ok(());
    };
    let chrome = crate::hands::browser_manifest::default_folder(&home);
    crate::hands::browser_manifest::forget_here(&chrome, &crate::hands::browser_manifest::plain_path(exe)).map_err(|error| (chrome, error))
}

/// Chrome's host taken away on macOS and Linux, where it is the one registration: what stayed, with why. A PC's goes with its registrations
/// (`unregister_here`), so nothing is done here.
fn browser_host_left_elsewhere() -> Option<(PathBuf, io::Error)> {
    if cfg!(target_os = "windows") { None } else { forget_browser_host().err() }
}

/// How long `--unregister` waits for a running agent to end, past the time it gives its runtime.
#[cfg(target_os = "windows")]
const AGENT_END_WAIT: std::time::Duration = std::time::Duration::from_secs(20);

/// What starts this program from outside it on Windows: the system's in the app, a fake in the tests, so no test takes anything of
/// the person's away. Each answers whether what it removes is gone, as when it never was there.
#[cfg(target_os = "windows")]
trait Registrations {
    /// The home's login task, then the agent it started, asked to stop and waited for (`end_the_agent`).
    fn task(&self) -> bool;
    /// The `Run` value that opens the window at login, with Task Manager's word on it.
    fn run_value(&self) -> bool;
    /// The toasts' activator class, when it names this program.
    fn activator(&self) -> bool;
    /// Chrome's native messaging host: the manifest and the registry value that names it, when they are this program's (`forget_browser_host`).
    fn browser_host(&self) -> bool;
}

/// This PC's, for the app whose identifier it holds.
#[cfg(target_os = "windows")]
struct ThisPc<'a>(&'a str);

#[cfg(target_os = "windows")]
impl Registrations for ThisPc<'_> {
    fn task(&self) -> bool {
        let identifier = self.0;
        let unregister = || crate::home::login_task::unregister_this_build(identifier);
        // With no home's folder to read there is no agent's lock to wait on, but a task may still be there.
        match crate::home::Places::of(identifier) {
            Some(places) => end_the_agent(unregister, || crate::home::agent::ask_to_stop(identifier), &places.lock(), AGENT_END_WAIT),
            None => unregister(),
        }
    }

    fn run_value(&self) -> bool {
        crate::hands::forget_login(self.0)
    }

    fn activator(&self) -> bool {
        crate::notify::forget_activator(self.0)
    }

    fn browser_host(&self) -> bool {
        forget_browser_host().is_ok()
    }
}

/// Takes each of `registrations` away, every one whatever the others did, the task first as it would start the agent again: the words for each that
/// stayed.
#[cfg(target_os = "windows")]
fn unregister(registrations: &dyn Registrations, identifier: &str) -> Vec<String> {
    [
        (registrations.task(), format!("the task that starts {identifier} at login")),
        (registrations.run_value(), format!("the value that opens {identifier} at login")),
        (registrations.activator(), format!("the class that opens {identifier} from its notifications")),
        (registrations.browser_host(), format!("the entry that lets Chrome start {identifier}")),
    ]
    .into_iter()
    .filter_map(|(gone, what)| (!gone).then_some(what))
    .collect()
}

/// What starts this program from outside it on this system, taken away: the words for each that stayed.
#[cfg(target_os = "windows")]
fn unregister_here(identifier: &str) -> Vec<String> {
    unregister(&ThisPc(identifier), identifier)
}

/// On macOS and Linux `--unregister` takes Chrome's host away alone (`run_unregister`): no uninstaller runs it there.
#[cfg(not(target_os = "windows"))]
const fn unregister_here(_: &str) -> Vec<String> {
    Vec::new()
}

/// Says on stderr what stayed: the words for what `unregister_here` couldn't take away, then each path that couldn't be removed.
fn say_stayed(stayed: &[String], failed: &[(PathBuf, io::Error)]) {
    for what in stayed {
        eprintln!("sylo-desktop: couldn't remove {what}");
    }
    for (path, error) in failed {
        eprintln!("sylo-desktop: couldn't remove {}: {error}", path.display());
    }
}

/// Runs `--unregister` for `identifier` on this system, saying on stderr what stayed, and gives back the exit code.
pub fn run_unregister(identifier: &str) -> i32 {
    let stayed = unregister_here(identifier);
    let failed: Vec<_> = browser_host_left_elsewhere().into_iter().collect();
    say_stayed(&stayed, &failed);
    i32::from(!stayed.is_empty() || !failed.is_empty())
}

/// The login task taken away, then the agent, if one runs, asked to stop and waited for, up to `wait`, through the lock it holds until it ends. True once no
/// task is left. A real uninstall's setup has closed the app by then, but a task's next start could still come between.
#[cfg(target_os = "windows")]
fn end_the_agent(unregister: impl FnOnce() -> bool, ask_to_stop: impl FnOnce() -> bool, lock: &Path, wait: std::time::Duration) -> bool {
    let unregistered = unregister();
    if ask_to_stop() {
        let until = std::time::Instant::now() + wait;
        while crate::home::private::lock(lock).is_none() && std::time::Instant::now() < until {
            std::thread::sleep(std::time::Duration::from_millis(100));
        }
    }
    unregistered
}

/// Runs `--remove-local-data` for `identifier` on this system, saying on stderr what it removed or couldn't, and gives back the exit code.
pub fn run(identifier: &str) -> i32 {
    let paths = match folders(System::this(), identifier, |name| std::env::var_os(name)) {
        Ok(paths) => paths,
        Err(Refusal::Identifier) => {
            eprintln!("sylo-desktop: {identifier:?} isn't an identifier this can name folders after; nothing was removed");
            return 2;
        }
        Err(Refusal::Base(name)) => {
            eprintln!("sylo-desktop: {name} isn't an absolute path, so the folders under it can't be found; nothing was removed");
            return 2;
        }
    };
    // Before anything goes: the login task would start the agent again, and what the agent holds open can't be removed.
    let stayed = unregister_here(identifier);
    // Read first, as the note is in a folder that goes. A drive that's away keeps its folder: sealed, and with its keys gone below, nothing opens it.
    #[cfg(target_os = "windows")]
    let chosen = crate::home::Places::of(identifier).filter(crate::home::Places::is_chosen).map(|places| places.root().to_path_buf());
    #[cfg(target_os = "windows")]
    let paths = paths.into_iter().chain(chosen.clone()).collect::<Vec<_>>();
    let mut failed = remove_all(&paths);
    #[cfg(target_os = "windows")]
    if let Some(root) = &chosen {
        crate::home::place::remove_empty(root);
    }
    failed.extend(browser_host_left_elsewhere());
    let keys_removed = crate::keys::remove_all(identifier);
    if !keys_removed {
        eprintln!("sylo-desktop: couldn't remove every key the system holds for {identifier}");
    }
    say_stayed(&stayed, &failed);
    if failed.is_empty() && keys_removed && stayed.is_empty() {
        eprintln!("sylo-desktop: removed what {identifier} keeps on this computer");
        0
    } else {
        1
    }
}

#[cfg(test)]
mod tests {
    use std::ffi::OsString;
    #[cfg(unix)]
    use std::fs;
    use std::path::PathBuf;

    #[cfg(unix)]
    use super::remove_all;
    use super::{FLAG, Refusal, System, UNREGISTER_FLAG, asked, folders, is_identifier, unregister_asked};

    fn env(pairs: &[(&str, &str)]) -> impl Fn(&str) -> Option<OsString> {
        let pairs: Vec<(String, String)> = pairs.iter().map(|(name, value)| (String::from(*name), String::from(*value))).collect();
        move |name| pairs.iter().find(|(key, _)| key == name).map(|(_, value)| OsString::from(value))
    }

    #[cfg(target_os = "windows")]
    mod ending_the_agent {
        use std::cell::RefCell;
        use std::time::{Duration, Instant};

        use super::super::end_the_agent;
        use crate::hands::testing::TempDir;
        use crate::home::private;

        const LONG: Duration = Duration::from_secs(10);

        #[test]
        fn the_task_goes_first_as_it_would_start_the_agent_again() {
            let dir = TempDir::new("local-data-order");
            let order = RefCell::new(Vec::new());
            let removed = end_the_agent(
                || {
                    order.borrow_mut().push("task");
                    true
                },
                || {
                    order.borrow_mut().push("agent");
                    false
                },
                &dir.path().join("agent.lock"),
                LONG,
            );
            assert!(removed);
            assert_eq!(*order.borrow(), ["task", "agent"]);
        }

        #[test]
        fn with_no_agent_to_ask_nothing_is_waited_for_and_a_task_that_stays_is_said() {
            let dir = TempDir::new("local-data-none");
            let lock = dir.path().join("agent.lock");
            let held = private::lock(&lock).expect("the lock");
            let started = Instant::now();
            assert!(!end_the_agent(|| false, || false, &lock, LONG));
            assert!(started.elapsed() < LONG, "not asked, so not waited for");
            drop(held);
        }

        #[test]
        fn an_agent_asked_to_stop_is_waited_for_until_its_lock_is_free() {
            let dir = TempDir::new("local-data-wait");
            let lock = dir.path().join("agent.lock");
            let held = private::lock(&lock).expect("the lock");
            let ending = std::thread::spawn(move || {
                std::thread::sleep(Duration::from_millis(300));
                drop(held);
            });
            let started = Instant::now();
            assert!(end_the_agent(|| true, || true, &lock, LONG));
            assert!(started.elapsed() >= Duration::from_millis(250), "it waited for the end");
            assert!(started.elapsed() < LONG, "and no longer");
            ending.join().expect("the end");
        }

        #[test]
        fn an_agent_that_doesnt_end_is_waited_for_no_longer_than_the_wait() {
            let dir = TempDir::new("local-data-stuck");
            let lock = dir.path().join("agent.lock");
            let held = private::lock(&lock).expect("the lock");
            let started = Instant::now();
            assert!(end_the_agent(|| true, || true, &lock, Duration::from_millis(200)));
            assert!(started.elapsed() < LONG);
            drop(held);
        }
    }

    #[cfg(target_os = "windows")]
    mod unregistering {
        use std::cell::RefCell;

        use super::super::{Registrations, unregister};

        const ME: &str = "im.sylo.desktop.staging";

        /// Writes down what it's asked to take away, and answers that each is gone but those it was told stay.
        #[derive(Default)]
        struct Fake {
            asked: RefCell<Vec<&'static str>>,
            stays: Vec<&'static str>,
        }

        impl Fake {
            fn answer(&self, what: &'static str) -> bool {
                self.asked.borrow_mut().push(what);
                !self.stays.contains(&what)
            }
        }

        impl Registrations for Fake {
            fn task(&self) -> bool {
                self.answer("task")
            }

            fn run_value(&self) -> bool {
                self.answer("run value")
            }

            fn activator(&self) -> bool {
                self.answer("activator")
            }

            fn browser_host(&self) -> bool {
                self.answer("browser host")
            }
        }

        // The fake stands in for this PC's registrations: that the real one reaches Chrome's host is read from the source.
        #[test]
        fn this_pcs_browser_host_is_the_one_chrome_reads() {
            let code = include_str!("local_data.rs").split("#[cfg(test)]\nmod tests").next().unwrap_or_default();
            assert!(code.contains("    fn browser_host(&self) -> bool {\n        forget_browser_host().is_ok()\n    }"));
            assert!(code.contains("crate::hands::browser_manifest::forget_here(&chrome, &crate::hands::browser_manifest::plain_path(exe))"));
        }

        #[test]
        fn each_is_taken_away_the_task_first_as_it_would_start_the_agent_again() {
            let fake = Fake::default();
            assert!(unregister(&fake, ME).is_empty());
            assert_eq!(*fake.asked.borrow(), ["task", "run value", "activator", "browser host"]);
        }

        #[test]
        fn one_that_stays_is_said_and_the_others_still_go() {
            let fake = Fake { stays: vec!["task"], ..Fake::default() };
            assert_eq!(unregister(&fake, ME), ["the task that starts im.sylo.desktop.staging at login"]);
            assert_eq!(*fake.asked.borrow(), ["task", "run value", "activator", "browser host"]);
            let fake = Fake { stays: vec!["run value", "activator"], ..Fake::default() };
            assert_eq!(
                unregister(&fake, ME),
                ["the value that opens im.sylo.desktop.staging at login", "the class that opens im.sylo.desktop.staging from its notifications"]
            );
            let fake = Fake { stays: vec!["browser host"], ..Fake::default() };
            assert_eq!(unregister(&fake, ME), ["the entry that lets Chrome start im.sylo.desktop.staging"]);
            assert_eq!(*fake.asked.borrow(), ["task", "run value", "activator", "browser host"]);
        }
    }

    /// The Windows setup's hooks, which no test can run here, read as text: what each instruction is in and what holds where it runs.
    mod the_setups_hooks {
        use super::super::{FLAG, UNREGISTER_FLAG};

        const HOOKS: &str = include_str!("../windows/hooks.nsh");

        // Whose registration it is can only be told by reading the manifest, which the program does: the setup itself deletes nothing of Chrome's.
        #[test]
        fn the_setup_leaves_chromes_host_to_the_program() {
            assert!(!HOOKS.contains("NativeMessagingHosts"), "no key of Chrome's is named in the hooks");
        }

        /// An `${If}` open around an instruction: its tests, and whether all of them hold inside it (none joined by `${OrIf}`, no `${IfNot}`, not past
        /// an `${Else}`).
        #[derive(Clone, Debug)]
        struct Open {
            tests: Vec<String>,
            all: bool,
        }

        /// Each instruction, with the macro, function or section it's in (none between them) and the `${If}`s open around it.
        fn instructions() -> Vec<(String, String, Vec<Open>)> {
            let (mut within, mut open, mut found) = (String::new(), Vec::<Open>::new(), Vec::new());
            for line in HOOKS.lines().map(str::trim).filter(|line| !line.is_empty() && !line.starts_with(';')) {
                if let Some(name) = line.strip_prefix("!macro ").or_else(|| line.strip_prefix("Function ")).or_else(|| line.strip_prefix("Section ")) {
                    within = name.to_owned();
                } else if ["!macroend", "FunctionEnd", "SectionEnd"].contains(&line) {
                    within.clear();
                } else if let Some(test) = line.strip_prefix("${If} ") {
                    open.push(Open { tests: vec![test.to_owned()], all: true });
                } else if let Some(test) = line.strip_prefix("${IfNot} ") {
                    open.push(Open { tests: vec![test.to_owned()], all: false });
                } else if let Some(test) = line.strip_prefix("${AndIf} ").or_else(|| line.strip_prefix("${OrIf} ")) {
                    let last = open.last_mut().expect("an open ${If}");
                    last.tests.push(test.to_owned());
                    last.all &= line.starts_with("${AndIf}");
                } else if line.starts_with("${Else") {
                    open.last_mut().expect("an open ${If}").all = false;
                } else if line == "${EndIf}" {
                    open.pop().expect("an open ${If}");
                } else {
                    found.push((within.clone(), line.to_owned(), open.clone()));
                }
            }
            assert!(open.is_empty(), "every ${{If}} ends");
            found
        }

        /// What holds at an instruction: the tests of each `${If}` around it all of whose tests hold.
        fn holding(open: &[Open]) -> Vec<&str> {
            open.iter().filter(|open| open.all).flat_map(|open| open.tests.iter().map(String::as_str)).collect()
        }

        /// Each run of the app the hooks make: where it is, its flag, and what holds there.
        fn runs() -> Vec<(String, String, Vec<String>)> {
            let runs = instructions().into_iter().filter(|(_, line, _)| line.starts_with("ExecWait "));
            runs.map(|(within, line, open)| {
                let flag = line.split(".exe\" ").nth(1).and_then(|rest| rest.split('\'').next()).expect("the app, run with a flag");
                (within, flag.to_owned(), holding(&open).into_iter().map(str::to_owned).collect())
            })
            .collect()
        }

        #[test]
        fn a_real_uninstall_runs_the_app_with_these_flags_and_an_update_never_does() {
            let runs = runs();
            let flags: Vec<&str> = runs.iter().map(|(_, flag, _)| flag.as_str()).collect();
            assert_eq!(flags, [UNREGISTER_FLAG, FLAG], "what starts the app, then its data");
            for (within, flag, holds) in &runs {
                assert_eq!(within, "NSIS_HOOK_PREUNINSTALL", "{flag}");
                assert!(holds.contains(&String::from("$UpdateMode <> 1")), "{flag} would run on an update");
            }
            assert!(!runs[0].2.iter().any(|test| test.contains("$DeleteAppDataCheckboxState")), "unregistering runs whatever the person keeps");
            assert!(runs[1].2.contains(&String::from("$DeleteAppDataCheckboxState = 1")), "the data goes only when the box is ticked");
        }

        // The template's check asks before it closes the app: a Cancel there has to leave everything as it was.
        #[test]
        fn the_app_is_closed_before_anything_is_taken_away() {
            let uninstall: Vec<(String, Vec<Open>)> =
                instructions().into_iter().filter(|(within, ..)| within == "NSIS_HOOK_PREUNINSTALL").map(|(_, line, open)| (line, open)).collect();
            let closes = uninstall.iter().position(|(line, _)| line.starts_with("!insertmacro CheckIfAppIsRunning ")).expect("the template's check");
            let first = uninstall.iter().position(|(line, _)| line.starts_with("ExecWait ")).expect("a run of the app");
            assert!(closes < first);
            assert!(holding(&uninstall[closes].1).contains(&"$UpdateMode <> 1"), "an update is left to the template's own check, as before");
        }

        /// The function that runs before anything else of a setup: .onGUIInit's, before any page, which the hidden section calls too, as a silent setup
        /// runs no page and that section comes before the template's.
        fn first(found: &[(String, String, Vec<Open>)]) -> String {
            let function = found.iter().find_map(|(_, line, _)| line.strip_prefix("!define MUI_CUSTOMFUNCTION_GUIINIT ")).expect(".onGUIInit's");
            let called = found.iter().find(|(_, line, _)| *line == format!("Call {function}")).expect("called by a silent setup too");
            assert!(called.0.starts_with("\"-") && called.2.is_empty(), "by a hidden section, always");
            function.to_owned()
        }

        #[test]
        fn a_setup_with_no_finish_page_removes_the_desktop_shortcut_it_made_alone() {
            const SHORTCUT: &str = r#""$DESKTOP\$(^Name).lnk""#;
            let found = instructions();
            let removed: Vec<&(String, String, Vec<Open>)> = found.iter().filter(|(_, line, _)| line.starts_with("Delete ")).collect();
            let [(within, line, open)] = removed.as_slice() else { panic!("one removal: {removed:?}") };
            assert_eq!((within.as_str(), line.as_str()), ("NSIS_HOOK_POSTINSTALL", format!("Delete {SHORTCUT}").as_str()));
            assert!(holding(open).contains(&"$SyloDesktopShortcutBefore == 0"), "one that was there stays");
            let unwatched = open.iter().find(|open| !open.all).map(|open| open.tests.clone());
            assert_eq!(unwatched, Some(vec![String::from("${Silent}"), String::from("$PassiveMode = 1")]));
            // Looked for once, before the reinstall page can run the old uninstaller, which takes a shortcut to the app away.
            let first = first(&found);
            let noted: Vec<&(String, String, Vec<Open>)> = found.iter().filter(|(_, line, _)| line.starts_with("StrCpy $SyloDesktopShortcutBefore ")).collect();
            assert!(noted.iter().all(|(within, ..)| *within == first), "{noted:?}");
            let there = noted.iter().find(|(_, line, _)| line == "StrCpy $SyloDesktopShortcutBefore 1").expect("noted");
            assert_eq!(holding(&there.2), [r#"$SyloDesktopShortcutBefore == """#.to_owned(), format!("${{FileExists}} {SHORTCUT}")]);
        }

        // One floor for the app and for a home on it, Windows 11's first build: a change to either is a choice for both.
        #[cfg(target_os = "windows")]
        #[test]
        fn the_setup_refuses_an_older_windows_than_a_home_needs_before_anything_else() {
            let found = instructions();
            let (within, _, open) = found.iter().find(|(_, line, _)| line == "Quit").expect("a refusal");
            assert_eq!(*within, first(&found));
            let floor = format!("${{AtLeastBuild}} {}", crate::home::hosting::MIN_SYSTEM);
            assert!(open.iter().any(|open| !open.all && open.tests == [floor.clone()]), "below {floor}");
        }
    }

    #[test]
    fn runs_only_when_asked() {
        assert!(asked(["sylo-desktop.exe", FLAG]));
        assert!(asked(["sylo-desktop", "--login", FLAG]));
        assert!(!asked(["sylo-desktop"]));
        assert!(!asked(["sylo-desktop", "--remove-local-data=yes", "--remove"]));
        // The program's own path is never taken for the flag.
        assert!(!asked([FLAG]));
    }

    #[test]
    fn unregistering_is_asked_for_by_its_own_flag_and_not_the_datas() {
        assert!(unregister_asked(["sylo-desktop.exe", UNREGISTER_FLAG]));
        assert!(!unregister_asked(["sylo-desktop.exe", FLAG]));
        assert!(!asked(["sylo-desktop.exe", UNREGISTER_FLAG]));
        assert!(!unregister_asked([UNREGISTER_FLAG]));
        assert!(!unregister_asked(["sylo-desktop.exe", "--unregister=yes"]));
    }

    #[test]
    fn names_folders_after_reverse_dns_identifiers_alone() {
        for identifier in ["im.sylo.desktop", "im.sylo.desktop.staging", "com.example.App-2"] {
            assert!(is_identifier(identifier), "{identifier}");
        }
        for identifier in ["", "sylo", ".im.sylo", "im..sylo", "im.sylo.", "im.-sylo", "im/sylo.desktop", "..", "im.sylo\\x", "im.sylo desktop"] {
            assert!(!is_identifier(identifier), "{identifier}");
        }
        assert_eq!(folders(System::Linux, "../..", env(&[("HOME", "/home/ana")])), Err(Refusal::Identifier));
    }

    #[cfg(windows)]
    #[test]
    fn on_windows_the_roaming_and_local_folders() {
        let found = folders(
            System::Windows,
            "im.sylo.desktop.staging",
            env(&[("APPDATA", r"C:\Users\ana\AppData\Roaming"), ("LOCALAPPDATA", r"C:\Users\ana\AppData\Local")]),
        );
        assert_eq!(
            found,
            Ok(vec![
                PathBuf::from(r"C:\Users\ana\AppData\Roaming\im.sylo.desktop.staging"),
                PathBuf::from(r"C:\Users\ana\AppData\Local\im.sylo.desktop.staging")
            ])
        );
        // The app's own log (`hands::log::keep_all`) is in Tauri's log folder there, which goes with the local folder.
        let logs = PathBuf::from(r"C:\Users\ana\AppData\Local\im.sylo.desktop.staging\logs\app-2026-11-07.log");
        assert!(found.is_ok_and(|found| found.iter().any(|folder| logs.starts_with(folder))));
    }

    #[cfg(unix)]
    #[test]
    fn on_linux_the_xdg_folders_or_their_defaults() {
        assert_eq!(
            folders(System::Linux, "im.sylo.desktop", env(&[("HOME", "/home/ana")])),
            Ok(vec![
                PathBuf::from("/home/ana/.local/share/im.sylo.desktop"),
                PathBuf::from("/home/ana/.config/im.sylo.desktop"),
                PathBuf::from("/home/ana/.cache/im.sylo.desktop"),
            ])
        );
        // A relative XDG folder is ignored, as the specification says; two that are the same folder are removed once.
        let found = folders(
            System::Linux,
            "im.sylo.desktop",
            env(&[("HOME", "/home/ana"), ("XDG_DATA_HOME", "/data"), ("XDG_CONFIG_HOME", "/data"), ("XDG_CACHE_HOME", "cache")]),
        );
        assert_eq!(found, Ok(vec![PathBuf::from("/data/im.sylo.desktop"), PathBuf::from("/home/ana/.cache/im.sylo.desktop")]));
    }

    #[cfg(unix)]
    #[test]
    fn on_macos_tauris_folders_and_webkits() {
        let found = folders(System::MacOs, "im.sylo.desktop.staging", env(&[("HOME", "/Users/ana")])).expect("folders");
        let names: Vec<String> = found.iter().map(|path| path.to_string_lossy().into_owned()).collect();
        assert_eq!(
            names,
            [
                "/Users/ana/Library/Application Support/im.sylo.desktop.staging",
                "/Users/ana/Library/Caches/im.sylo.desktop.staging",
                "/Users/ana/Library/Logs/im.sylo.desktop.staging",
                "/Users/ana/Library/WebKit/im.sylo.desktop.staging",
                "/Users/ana/Library/HTTPStorages/im.sylo.desktop.staging",
                "/Users/ana/Library/HTTPStorages/im.sylo.desktop.staging.binarycookies",
                "/Users/ana/Library/Saved Application State/im.sylo.desktop.staging.savedState",
                "/Users/ana/Library/Preferences/im.sylo.desktop.staging.plist",
                "/Users/ana/Library/LaunchAgents/im.sylo.desktop.staging.login.plist",
            ]
        );
    }

    // `--remove-local-data` takes the store of the person's chats with people (the chats spec, rule 54.1): it lies in the app's local data folder, which
    // Tauri names as these do, on every system.
    #[cfg(unix)]
    #[test]
    fn the_store_of_the_chats_with_people_goes_with_the_apps_data() {
        use crate::hands::own_config::CHATS_STORE;
        let mac = folders(System::MacOs, "im.sylo.desktop", env(&[("HOME", "/Users/ana")])).expect("folders");
        let linux = folders(System::Linux, "im.sylo.desktop", env(&[("HOME", "/home/ana"), ("XDG_DATA_HOME", "/data")])).expect("folders");
        for (found, local) in [(mac, "/Users/ana/Library/Application Support/im.sylo.desktop"), (linux, "/data/im.sylo.desktop")] {
            let store = PathBuf::from(local).join(CHATS_STORE);
            assert!(found.contains(&PathBuf::from(local)) && found.iter().any(|folder| store.starts_with(folder)), "{found:?}");
        }
    }

    #[cfg(windows)]
    #[test]
    fn on_windows_the_store_of_the_chats_with_people_goes_with_the_local_folder() {
        use crate::hands::own_config::CHATS_STORE;
        let found =
            folders(System::Windows, "im.sylo.desktop", env(&[("APPDATA", r"C:\Users\ana\AppData\Roaming"), ("LOCALAPPDATA", r"C:\Users\ana\AppData\Local")]))
                .expect("folders");
        let store = PathBuf::from(r"C:\Users\ana\AppData\Local\im.sylo.desktop").join(CHATS_STORE);
        assert!(found.iter().any(|folder| store.starts_with(folder)), "{found:?}");
    }

    #[test]
    fn refuses_without_an_absolute_base_folder() {
        assert_eq!(folders(System::Linux, "im.sylo.desktop", env(&[])), Err(Refusal::Base("HOME")));
        assert_eq!(folders(System::MacOs, "im.sylo.desktop", env(&[("HOME", "relative")])), Err(Refusal::Base("HOME")));
        assert_eq!(folders(System::Windows, "im.sylo.desktop", env(&[("APPDATA", "")])), Err(Refusal::Base("APPDATA")));
    }

    #[cfg(unix)]
    #[test]
    fn removes_folders_and_files_and_a_link_but_never_what_it_points_to() {
        // A folder of this test's own under the system's temporary folder, never the person's home folder.
        let dir = std::env::temp_dir().join(format!("sylo-local-data-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join("data/im.sylo.desktop/EBWebView/Default")).expect("a folder");
        fs::write(dir.join("data/im.sylo.desktop/EBWebView/Default/Local Storage"), "the page's storage").expect("a file");
        fs::write(dir.join("prefs.plist"), "preferences").expect("a file");
        fs::create_dir_all(dir.join("elsewhere")).expect("a folder");
        fs::write(dir.join("elsewhere/keep.txt"), "someone else's").expect("a file");
        std::os::unix::fs::symlink(dir.join("elsewhere"), dir.join("cache")).expect("a link");
        let paths = [dir.join("data/im.sylo.desktop"), dir.join("prefs.plist"), dir.join("cache"), dir.join("never-made")];
        let failed = remove_all(&paths);
        let kept = fs::read_to_string(dir.join("elsewhere/keep.txt"));
        let left: Vec<&PathBuf> = paths.iter().filter(|path| fs::symlink_metadata(path).is_ok()).collect();
        let _ = fs::remove_dir_all(&dir);
        assert!(failed.is_empty(), "{failed:?}");
        assert!(left.is_empty(), "{left:?} are still there");
        assert_eq!(kept.expect("kept"), "someone else's");
    }
}
