//! `code_exec` (rules 100 to 105 of the device-host spec): a program the call wrote, in a language of a fixed list, run on this Mac as the person
//! with the short environment of `trusted::child_env`, in a folder, with a time it cannot outlast and an output it cannot outgrow. A program
//! that only looks runs under the system's own sandbox (`sandbox-exec`) with every file write and the network refused, so it needs no ask; one
//! that `changes` things runs under the same sandbox with a profile of its own, which holds it to the person's settings and keeps it from a
//! named list of secrets and of places that run code later. Whether the work may ask for that is the edge's to hold, not a prompt here. Pure Rust
//! over the system's own interpreters, no unsafe code, and tested on unix with real ones.
//!
//! What this module holds to:
//!
//! - **The interpreters are fixed.** `shell` is `/bin/zsh`, run without the person's startup files; `python` is a `python3` found only where
//!   Homebrew or Apple's developer tools put it, and trusted only if the person or the system owns it and no one else can write it. macOS's own
//!   stand-in in `/usr/bin` is used only when the developer tools are there, since without them running it raises a window asking to install them.
//! - **The program is an argument, never a file and never a command line the host builds from it**: `zsh -f -c <code>` and `python3 -c <code>`.
//! - **A built environment**, as `child_env` builds one: nothing is inherited, so no token or proxy setting of the app reaches the program.
//! - **A process group of its own, no input**, ended by a stop, a Pause, the budget or the time limit, and again when the program returns. What
//!   the program started in a session of its own, which a signal to the group misses, is found below it by its parent while it runs and ended
//!   by pid and start time, as a coding run's tools are (rule 44). What it detached from its parent before it was seen, or handed to the system
//!   (a LaunchAgent, a cron entry), is not found: this is no sandbox.
//! - **Output held to a size.** Each stream is read through a pipe by a thread of its own, keeps its first and last bytes, counts the rest, and
//!   is never written to disk.
//!
//! What it does not hold to: a program that `changes` things is a fence against the model and no wall. It refuses `open`, every Apple event, key and mouse
//! posting, the Keychain's services and, on macOS 26 and later, a picture of the screen (rule 104 (vii)), but keeps the network, `launchctl` and every
//! other system service, some of which can run code outside the sandbox, and it inherits Sylo's Full Disk Access, Automation, Accessibility and Screen
//! Recording. The sandbox of a looking program refuses what the system lets a profile refuse (reads of what the
//! person's settings and rule 23 keep from the files ops, which `profile` makes for each call; file writes, the network, signals to other
//! processes, preference writes, Apple events, opening apps, keystrokes and mouse events, and every system service but a short allow-list, which
//! keeps the Keychain, the pasteboard, Launch Services, Shortcuts and on-screen dialogs out of its reach); it is no wall against a service whose
//! name it lists, nor against a hole the system's own sandbox has.

#[cfg(unix)]
use std::io::Read;
#[cfg(unix)]
use std::os::unix::process::{CommandExt, ExitStatusExt};
#[cfg(unix)]
use std::path::PathBuf;
#[cfg(unix)]
use std::process::{Child, Command, ExitStatus, Stdio};
#[cfg(unix)]
use std::sync::{Arc, Mutex, PoisonError};
#[cfg(unix)]
use std::thread;
#[cfg(unix)]
use std::time::{Duration, Instant};

use super::changes::{Changes, Reserved};
#[cfg(unix)]
use super::harness::{descendants, end_leftovers};
use super::policy::ReadRule;
#[cfg(target_os = "macos")]
use super::policy::ReadScope;
use super::queue::Stop;
#[cfg(target_os = "macos")]
use super::sandbox::{SANDBOX, changing_profile, prepare_home, real_path};
#[cfg(unix)]
use super::trusted::{child_env, owner_of, trusted};

/// Why the call should stop now, if it should: a cancel, a Pause, or the call's budget. Asked between short waits for the program.
pub type Stopped<'a> = &'a dyn Fn() -> Option<Stop>;

/// The time a program gets when the call names none, and the most it can be given (the argument `seconds`, rule 100; an hour since change `host-unpaced`, 120 seconds before it).
pub const DEFAULT_SECONDS: u64 = 30;
pub const MAX_SECONDS: u64 = 3600;
/// The bytes kept of what a program wrote to its standard output: the first and the last of it. Anything between is counted, not kept.
pub const STDOUT_HEAD: usize = 5_000;
pub const STDOUT_TAIL: usize = 3_000;
/// The same for its standard error, which is shorter: a trace is at its end.
pub const STDERR_HEAD: usize = 1_500;
pub const STDERR_TAIL: usize = 2_500;
#[cfg(unix)]
const ZSH: &str = "/bin/zsh";
#[cfg(unix)]
const KILL: &str = "/bin/kill";
#[cfg(unix)]
const PYTHON: [&str; 2] = ["/opt/homebrew/bin/python3", "/usr/local/bin/python3"];
/// Apple's stand-in `python3`, which raises a window asking for the developer tools unless they are installed.
#[cfg(unix)]
const APPLE_PYTHON: &str = "/usr/bin/python3";
/// Where the developer tools put the real one the stand-in hands over to.
#[cfg(unix)]
const TOOLS_PYTHON: [&str; 2] = ["/Library/Developer/CommandLineTools/usr/bin/python3", "/Applications/Xcode.app/Contents/Developer/usr/bin/python3"];
/// How long the readers get to reach the end of a stream after the program's group was ended: a process that left the group may hold it open.
#[cfg(unix)]
const DRAIN: Duration = Duration::from_millis(1500);
#[cfg(unix)]
const POLL: Duration = Duration::from_millis(25);
/// How often the processes below the program are looked for while it runs: one that started a session of its own, and whose parent then ended,
/// is found only if it was seen while that parent lived (rule 103).
#[cfg(unix)]
const SAMPLE: Duration = Duration::from_millis(400);

/// What a program may do. One that only looks runs under the system's sandbox with the reads it is given (`policy::program_reads`), and one that
/// changes things under the system's sandbox with the rules it is given (`changes::program_changes`): the person's settings and a short list of
/// places it neither reads nor writes, and not the sandbox of a program that only looks.
#[derive(Clone, Copy)]
pub enum Reach<'a> {
    Looking(&'a [ReadRule]),
    /// The rules are asked for as the run starts, and twice: once to know which folders the host makes (`sandbox::prepare_home`), and once more,
    /// after they are made, for the profile, so that the profile is built from one look at the home folder, the one taken after preparation.
    Changing(&'a dyn Fn() -> Changes),
}

/// The languages a call may name (rule 100).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Language {
    Shell,
    Python,
}

impl Language {
    pub fn of(name: &str) -> Option<Self> {
        match name {
            "shell" => Some(Self::Shell),
            "python" => Some(Self::Python),
            _ => None,
        }
    }

    /// What the result calls the program's language, in the host's own words.
    pub const fn kind(self) -> &'static str {
        match self {
            Self::Shell => "shell program",
            Self::Python => "Python program",
        }
    }
}

/// How a program ended.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Ended {
    /// It ended by itself, with this exit code.
    Exit(i32),
    /// A signal ended it (its own crash, or something else's kill).
    Signal(i32),
    /// It ran to its time limit and the host ended it.
    TimedOut,
}

/// What a program did: how it ended and what it wrote, each stream's first and last bytes with a count of those left out.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Output {
    pub ended: Ended,
    pub stdout: Stream,
    pub stderr: Stream,
}

/// One stream of a program, as kept.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Stream {
    pub head: Vec<u8>,
    pub tail: Vec<u8>,
    /// How many bytes were written between the head and the tail and not kept.
    pub left_out: u64,
}

impl Stream {
    /// Whether the program wrote nothing to the stream.
    pub fn is_empty(&self) -> bool {
        self.head.is_empty() && self.tail.is_empty()
    }
}

/// Why a program was not run, or not finished.
#[derive(Debug, PartialEq, Eq)]
pub enum Failure {
    /// This Mac has no interpreter for the language that the host trusts.
    NoProgram(Language),
    /// The program could not be started.
    Failed,
    /// The call was stopped, or ran out of time before the program's own limit.
    Stopped(Stop),
}

/// The interpreter and its arguments for `code`.
#[cfg(unix)]
fn command_for(language: Language, code: &str, person: u32) -> Result<(PathBuf, Vec<String>), Failure> {
    match language {
        Language::Shell => Ok((PathBuf::from(ZSH), vec![String::from("-f"), String::from("-c"), code.to_owned()])),
        Language::Python => {
            let mut places: Vec<&str> = PYTHON.to_vec();
            if TOOLS_PYTHON.iter().any(|path| std::path::Path::new(path).exists()) {
                places.push(APPLE_PYTHON);
            }
            let program = places.into_iter().map(PathBuf::from).find(|path| trusted(path, person)).ok_or(Failure::NoProgram(language))?;
            Ok((program, vec![String::from("-c"), code.to_owned()]))
        }
    }
}

/// The profile of a looking program: everything the account can read but for what the person's settings and rule 23 keep from the host's own
/// file ops (`profile`, which appends the places `policy::program_reads` says no to), and nothing it can change, send or ask a system service to do for it. Last
/// match wins, so the denials come first and the few places a program may write (nothing, and its own scratch folder `SCRATCH`) after them.
///
/// The system services a program may reach are an allow-list: a looking program that could look up any service could read the Keychain through
/// `securityd`, rebind a URL scheme through Launch Services, write the pasteboard, run a Shortcut or draw a dialog. Each name below was needed by
/// a tool that has to work (`ls`, `find`, `grep`, `sqlite3`, Python, Spotlight's `mdfind`); a name is added only for a measured need.
/// Neither `cfprefsd` service is one: the agent, and the daemon where launchd gives a process no agent, read any app's preferences for the program,
/// and those sit in the `Library` the rules below refuse (account names, lists of recent folders, for some apps a token). Without them `defaults
/// read` fails for a domain, and the program falls back to reading the file itself, which the rules refuse.
/// `file-mount` and `file-unmount` are denied with the Disk Arbitration service (not on the list below) because a mount changes what a path leads to, and a program
/// that looks must not eject a volume of the person's (the service is refused already, but `umount` needs only the operation).
/// `hid-control` is denied because a child of Sylo inherits its Accessibility grant, and posting keystrokes would be a full escape. Signals reach
/// the program's own group and nothing else; the system counts a process that joined a group as in it, so the host runs every program in a session of its own,
/// which holds nothing but the program and what it started and cannot be joined from outside. (`ps` cannot be run under any profile on macOS; that is no loss here.)
#[cfg(target_os = "macos")]
const PROFILE: &str = r##"(version 1)
(allow default)
(deny network*)
(deny file-write*)
(allow file-write* (literal "/dev/null") (literal "/dev/dtracehelper") (regex #"^/dev/fd/[0-9]+$") (subpath (param "SCRATCH")))
(deny signal (target others))
(allow signal (target self))
(deny user-preference-write)
(deny appleevent-send)
(deny lsopen)
(deny hid-control)
(deny file-mount)
(deny file-unmount)
(deny mach-lookup)
(allow mach-lookup (global-name
  "com.apple.system.opendirectoryd.libinfo"
  "com.apple.system.opendirectoryd.membership"
  "com.apple.system.logger"
  "com.apple.system.notification_center"
  "com.apple.logd"
  "com.apple.diagnosticd"
  "com.apple.metadata.mds"
  "com.apple.SystemConfiguration.configd"
  "com.apple.FSEvents"))
"##;

/// A folder of the program's own to write temporary files in while it only looks (the shell's here-documents need one), made private, and gone
/// when this value is.
#[cfg(target_os = "macos")]
struct Scratch(PathBuf);

#[cfg(target_os = "macos")]
impl Scratch {
    fn make() -> Result<Self, Failure> {
        use std::os::unix::fs::DirBuilderExt;
        let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |since| since.as_nanos());
        // Two calls in one tick of the clock must not meet in one folder: a counter tells them apart.
        static CALLS: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
        let call = CALLS.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let path = std::env::temp_dir().join(format!("sylo-look-{}-{stamp}-{call}", std::process::id()));
        std::fs::DirBuilder::new().mode(0o700).create(&path).map_err(|_| Failure::Failed)?;
        // The profile names the real path, and `/var` is a link to `/private/var`.
        let real = std::fs::canonicalize(&path).map_err(|_| Failure::Failed)?;
        Ok(Self(real))
    }

    fn text(&self) -> Result<&str, Failure> {
        self.0.to_str().ok_or(Failure::Failed)
    }
}

#[cfg(target_os = "macos")]
impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// The rules that keep a looking program from reading what `reads` (`policy::program_reads`) says it may not, as profile text and the `-D`
/// parameters it names. Paths are passed as parameters, never written into the profile, so no name can end a string or a pattern. A rule is
/// made for a path, and for its real path when that differs if it refuses, in the rules' order, since the last that covers a place decides it.
#[cfg(target_os = "macos")]
fn read_rules(reads: &[ReadRule]) -> (String, Vec<(String, String)>) {
    let mut text = String::new();
    let mut params: Vec<(String, String)> = Vec::new();
    for rule in reads {
        let (ReadScope::Under(path) | ReadScope::HiddenUnder(path)) = &rule.scope;
        // A refusal is made for the path and for its real path, so that it holds however the place is reached. A permission is made for the path
        // alone: the system sees the real path, so an allowed folder that is a link to a refused one lets nothing of it through, as for the files
        // ops, which compare the folder as it was written.
        let mut names = vec![path.clone()];
        if !rule.allow {
            names.extend(real_path(path).filter(|real| real != path));
        }
        let verb = if rule.allow { "allow" } else { "deny" };
        for name in names {
            let param = format!("R{}", params.len());
            let under = format!("(subpath (param \"{param}\"))");
            match rule.scope {
                ReadScope::Under(_) => text.push_str(&format!("({verb} file-read* {under})\n")),
                ReadScope::HiddenUnder(_) => text.push_str(&format!("({verb} file-read* (require-all {under} (regex #\"/\\.[^/]*(/|$)\")))\n")),
            }
            params.push((param, name));
        }
    }
    (text, params)
}

/// The account's own area of temporary and cache folders (`/private/var/folders/<xx>/<user>`, real path), which holds other apps' temporary
/// files and caches and, on some systems, the text of notifications. It is outside the home folder, so the files ops refuse it (rule 23); a
/// program that looks must not read it either, but for the scratch folder the host made in it. It is asked of the system and not taken from
/// `TMPDIR`, which a launcher may have set to somewhere else.
#[cfg(target_os = "macos")]
fn user_area() -> Option<String> {
    // The system's name for the account's folder of folders; `confstr` returns the size it needs, and that includes the end of the text.
    const DARWIN_USER_DIR: libc::c_int = 65536;
    let mut text = vec![0u8; 1024];
    // SAFETY: `confstr` writes at most `text.len()` bytes into `text`.
    #[allow(unsafe_code)]
    let size = unsafe { libc::confstr(DARWIN_USER_DIR, text.as_mut_ptr().cast(), text.len()) };
    if !(2..=text.len()).contains(&size) {
        return None;
    }
    text.truncate(size - 1);
    let dir = String::from_utf8(text).ok()?;
    // `.../<xx>/<user>/0/`: the folder above `0`, `C` and `T`.
    let area = std::path::Path::new(dir.trim_end_matches('/')).parent()?.to_str()?.to_owned();
    // It must be the folder of folders and nothing wider, whatever the system answered.
    let real = real_path(&area)?;
    real.starts_with("/private/var/folders/").then_some(real)
}

/// Every program the host runs itself outside any sandbox, with the person's Full Disk Access, Automation and Accessibility, and the place each
/// one is installed, from the lists the host finds them by (`harness::find_claude`, `code::codex::find_codex`, `software`'s `brew` and `npm`, and the
/// `node` that `npm` and an npm-installed `codex` run): the place a list names whether or not a program is there yet (a planted one would be found
/// and run), the real path a link there leads to, the folder that holds it, and the package folder when it lives in a `node_modules` (the last three
/// only for a link: a program that is itself a file there is the one thing to refuse). For each `brew` also what it runs and reads: its code and
/// taps (`Library` beside its folder), the settings that name programs for it (`<prefix>/etc/homebrew`, `~/.homebrew`, `~/.config/homebrew`).
/// A program that changes things cannot write any of them.
#[cfg(unix)]
fn host_programs(home: &std::path::Path) -> Vec<String> {
    use super::code::codex::{SYSTEM_CODEX, WHERE_CODEX};
    use super::harness::{SYSTEM_CLAUDE, WHERE_CLAUDE};
    use super::software::{BREW, NODE, NPM};
    use std::path::PathBuf;
    let under = WHERE_CLAUDE.iter().chain(&WHERE_CODEX).map(|place| home.join(place));
    let system = SYSTEM_CLAUDE.iter().chain(&SYSTEM_CODEX).chain(&BREW).chain(&NPM).chain(&NODE).map(PathBuf::from);
    let brews: Vec<PathBuf> = BREW.iter().map(PathBuf::from).collect();
    programs_named(home, under.chain(system).collect(), &brews)
}

/// `host_programs` for these places and these `brew` places (the lists of the host, or a test's own).
#[cfg(unix)]
fn programs_named(home: &std::path::Path, places: Vec<std::path::PathBuf>, brews: &[std::path::PathBuf]) -> Vec<String> {
    use std::path::{Path, PathBuf};
    let mut found: Vec<PathBuf> = Vec::new();
    for place in places {
        // Where a link leads is the program, and what is beside it or around it is what it runs.
        if let Some(real) = std::fs::canonicalize(&place).ok().filter(|real| *real != place) {
            let package = real.components().position(|part| part.as_os_str() == "node_modules").map(|at| {
                let scoped = real.components().nth(at + 1).is_some_and(|part| part.as_os_str().to_string_lossy().starts_with('@'));
                real.components().take(at + if scoped { 3 } else { 2 }).collect::<PathBuf>()
            });
            found.extend(package);
            found.extend(real.parent().map(Path::to_path_buf));
            found.push(real);
        }
        found.push(place);
    }
    for brew in brews {
        // The code and the taps sit beside the folder the real `brew` is in (`<prefix>/Library`, or `<prefix>/Homebrew/Library` when the prefix holds a
        // link), and the settings in the prefix of the place the list names.
        let real = std::fs::canonicalize(brew).unwrap_or_else(|_| brew.clone());
        found.extend(real.parent().and_then(Path::parent).map(|prefix| prefix.join("Library")));
        found.extend(brew.parent().and_then(Path::parent).map(|prefix| prefix.join("etc/homebrew")));
    }
    found.extend([home.join(".homebrew"), home.join(".config/homebrew")]);
    found.iter().filter_map(|path| path.to_str().map(str::to_owned)).collect()
}

/// What the app keeps and where it is installed, which a program that changes things neither reads nor writes (`changes::Reserved`): the
/// folders and files of Sylo's data, settings, caches and logs in the home folder `home`, for every channel (`own_config::APP_IDS`), the
/// notification database in the account's temporary area where the system keeps one, and the app itself, found from the running program. Sylo's
/// own state elsewhere in the home folder (`~/.config/sylo*`, `~/.sylo` and the rest of `own_config`) is refused by the rules themselves
/// (`changes::program_changes`, `changes::own_places`), whatever this list says, so no list of a caller can leave it out.
pub fn reserved(home: &str) -> Reserved {
    use std::ffi::OsString;
    let env = |name: &str| (name == "HOME").then(|| OsString::from(home));
    let mut reserved = Reserved::default();
    for id in super::own_config::APP_IDS {
        reserved.domains.push(id.to_owned());
        if let Ok(found) = crate::local_data::folders(crate::local_data::System::MacOs, id, env) {
            reserved.refused.extend(found.iter().filter_map(|path| path.to_str().map(str::to_owned)));
        }
    }
    #[cfg(target_os = "macos")]
    if let Some(area) = user_area() {
        reserved.refused.push(format!("{area}/0/com.apple.notificationcenter"));
    }
    // The folder the programs of Sylo share the sessions' writer leases in (rule 124): a run that could unlink or replace a lease file would be a second writer.
    #[cfg(unix)]
    reserved.refused.extend(sylo_host_core::code::shared::root(std::path::Path::new(home)).to_str().map(str::to_owned));
    #[cfg(unix)]
    reserved.unwritable.extend(host_programs(std::path::Path::new(home)));
    let app = std::env::current_exe()
        .ok()
        .and_then(|exe| exe.ancestors().find(|folder| folder.extension().is_some_and(|extension| extension == "app")).map(std::path::PathBuf::from))
        .and_then(|folder| std::fs::canonicalize(folder).ok());
    reserved.unwritable.extend(app.and_then(|app| app.to_str().map(str::to_owned)));
    reserved
}

/// The whole profile of a looking program for these reads: `PROFILE`, then the account's temporary area, which it may not read (a home folder
/// of a test lives in it, and the rules for the person's folders come after and decide theirs), then the places the person's settings keep from
/// it, then its own scratch folder, which stays readable whatever those say. Last match wins, so each part's order is its meaning.
#[cfg(target_os = "macos")]
fn profile(reads: &[ReadRule], area: &str) -> (String, Vec<(String, String)>) {
    let mut all = vec![ReadRule { scope: ReadScope::Under(String::from(area)), allow: false }];
    all.extend_from_slice(reads);
    let (rules, params) = read_rules(&all);
    (format!("{PROFILE}{rules}(allow file-read* (subpath (param \"SCRATCH\")))\n"), params)
}

/// Runs `code` in `folder` as `home`'s person, for at most `seconds`, and gives back how it ended and what it wrote. Unless it `changes` things
/// it runs under the system's sandbox, which refuses every file write and the network; where the system has none, such a program is not run.
/// `stopped` is how the call's own stops (a cancel, a Pause, the budget) end the program at once; the time limit is this function's own.
#[cfg(unix)]
pub fn run(
    language: Language,
    code: &str,
    folder: &std::path::Path,
    home: &str,
    seconds: u64,
    mode: Reach<'_>,
    stopped: Stopped<'_>,
) -> Result<Output, Failure> {
    #[cfg(target_os = "macos")]
    let (reads, changing): (&[ReadRule], Option<&dyn Fn() -> Changes>) = match mode {
        Reach::Looking(reads) => (reads, None),
        Reach::Changing(changes) => (&[], Some(changes)),
    };
    #[cfg(not(target_os = "macos"))]
    if !matches!(mode, Reach::Changing(_)) {
        return Err(Failure::Failed);
    }
    let person = owner_of(std::path::Path::new(home)).ok_or(Failure::Failed)?;
    let (interpreter, arguments) = command_for(language, code, person)?;
    #[cfg_attr(not(target_os = "macos"), allow(unused_mut))]
    let mut environment = child_env(home, &interpreter, &|name| std::env::var(name).ok());
    let mut command;
    // The scratch folder of a program that looks goes when the call does, not when its command is made.
    #[cfg(target_os = "macos")]
    let _scratch: Option<Scratch>;
    #[cfg(target_os = "macos")]
    {
        if !trusted(std::path::Path::new(SANDBOX), person) {
            return Err(Failure::Failed);
        }
        command = Command::new(SANDBOX);
        // A program that only looks has a scratch folder of its own, which goes with the call; one that changes things writes where its settings
        // let it, and keeps the temporary folder it has.
        let (profile, params) = match changing {
            None => {
                let scratch = Scratch::make()?;
                let place = scratch.text()?.to_owned();
                environment.retain(|(name, _)| name != "TMPDIR");
                environment.push((String::from("TMPDIR"), place.clone()));
                environment.push((String::from("TMPPREFIX"), format!("{place}/zsh")));
                let area = user_area().ok_or(Failure::Failed)?;
                let (profile, params) = profile(reads, &area);
                command.arg("-D").arg(format!("SCRATCH={place}"));
                _scratch = Some(scratch);
                (profile, params)
            }
            Some(rules) => {
                _scratch = None;
                // The one place the host makes the folders above the refused places as they are named (`~/.config` where there is none), as the run
                // starts; the rules are then made again from what is there, and the profile, which is text, from those alone.
                prepare_home(&rules());
                changing_profile(&rules())
            }
        };
        for (name, path) in &params {
            command.arg("-D").arg(format!("{name}={path}"));
        }
        command.arg("-p").arg(profile).arg(&interpreter).args(&arguments);
    }
    #[cfg(not(target_os = "macos"))]
    {
        command = Command::new(&interpreter);
        command.args(&arguments);
    }
    command.current_dir(folder).env_clear().envs(environment);
    if language == Language::Python {
        command.env("PYTHONDONTWRITEBYTECODE", "1").env("PYTHONUNBUFFERED", "1");
    }
    command.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    // A session of its own (so also a process group of its own, which the end of the call signals as a whole): a program cannot join a group of
    // the host's session to signal what is in it, which the sandbox's own `(target self)` would otherwise allow.
    // SAFETY: between fork and exec only `setsid` runs, which is async-signal-safe.
    #[allow(unsafe_code)]
    unsafe {
        command.pre_exec(|| {
            if libc::setsid() < 0 {
                return Err(std::io::Error::last_os_error());
            }
            Ok(())
        });
    }
    let mut child = command.spawn().map_err(|_| Failure::Failed)?;
    let group = child.id();
    let out = Reader::start(child.stdout.take(), STDOUT_HEAD, STDOUT_TAIL);
    let err = Reader::start(child.stderr.take(), STDERR_HEAD, STDERR_TAIL);
    let limit = Instant::now() + Duration::from_secs(seconds.clamp(1, MAX_SECONDS));
    let mut below = Below::default();
    let waited = until(&mut child, limit, stopped, &mut below);
    // Whatever the program started goes with it, and a pipe a leftover would hold open closes: the program's group, then the processes found
    // below it by their parent, which a signal to the group misses when they started a session of their own (the same sweep as a coding run's).
    end_group(group);
    below.end();
    let stdout = out.finish();
    let stderr = err.finish();
    match waited {
        Ok(Some(status)) => Ok(Output { ended: status.code().map_or_else(|| Ended::Signal(status.signal().unwrap_or(0)), Ended::Exit), stdout, stderr }),
        Ok(None) => Ok(Output { ended: Ended::TimedOut, stdout, stderr }),
        Err(stop) => Err(Failure::Stopped(stop)),
    }
}

/// Waits for the program: `Some(status)` when it ended, `None` when its time ran out (it is ended here), and the stop when the call's own
/// ended it (the program is ended here too).
#[cfg(unix)]
fn until(child: &mut Child, limit: Instant, stopped: Stopped<'_>, below: &mut Below) -> Result<Option<ExitStatus>, Stop> {
    loop {
        // Before the leader can end, so that what it started is still named by it.
        below.look(child.id(), false);
        match child.try_wait() {
            Ok(Some(status)) => return Ok(Some(status)),
            Ok(None) => {}
            Err(_) => {
                below.look(child.id(), true);
                end(child);
                return Err(Stop::Cancelled);
            }
        }
        if let Some(stop) = stopped() {
            below.look(child.id(), true);
            end(child);
            return Err(stop);
        }
        if Instant::now() >= limit {
            below.look(child.id(), true);
            end(child);
            return Ok(None);
        }
        thread::sleep(POLL);
    }
}

/// The processes found below the program, with their start times, kept as they were seen: the same pid with the same start time is ended,
/// so a pid that was reused is not signalled.
#[cfg(unix)]
#[derive(Default)]
struct Below {
    seen: Vec<(u32, String)>,
    last: Option<Instant>,
}

#[cfg(unix)]
impl Below {
    // Looks for what runs below `leader` now, at most every `SAMPLE` unless `now` asks.
    fn look(&mut self, leader: u32, now: bool) {
        if !now && self.last.is_some_and(|last| last.elapsed() < SAMPLE) {
            return;
        }
        self.last = Some(Instant::now());
        for found in descendants(leader) {
            if !self.seen.iter().any(|(pid, _)| *pid == found.0) {
                self.seen.push(found);
            }
        }
    }

    fn end(&self) {
        end_leftovers(&self.seen);
    }
}

#[cfg(unix)]
fn end(child: &mut Child) {
    let _ = child.kill();
    let _ = child.wait();
}

#[cfg(unix)]
// Ends every process of a group this host made, whatever its leader did. A group that has none left is not found, which is no error.
fn end_group(group: u32) {
    let _ = Command::new(KILL).args(["-KILL", "--"]).arg(format!("-{group}")).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).status();
}

/// A stream being read on a thread of its own.
#[cfg(unix)]
struct Reader {
    kept: Arc<Mutex<Kept>>,
    thread: Option<thread::JoinHandle<()>>,
}

#[cfg(unix)]
#[derive(Default)]
struct Kept {
    stream: Stream,
    head_room: usize,
    tail_room: usize,
    done: bool,
}

#[cfg(unix)]
impl Reader {
    fn start(pipe: Option<impl Read + Send + 'static>, head: usize, tail: usize) -> Self {
        let kept = Arc::new(Mutex::new(Kept { head_room: head, tail_room: tail, ..Kept::default() }));
        let Some(mut pipe) = pipe else {
            kept.lock().unwrap_or_else(PoisonError::into_inner).done = true;
            return Self { kept, thread: None };
        };
        let into = Arc::clone(&kept);
        let thread = thread::spawn(move || {
            let mut chunk = [0_u8; 8192];
            loop {
                match pipe.read(&mut chunk) {
                    Ok(0) | Err(_) => break,
                    Ok(read) => into.lock().unwrap_or_else(PoisonError::into_inner).take(&chunk[..read]),
                }
            }
            into.lock().unwrap_or_else(PoisonError::into_inner).done = true;
        });
        Self { kept, thread: Some(thread) }
    }

    /// What was kept, once the stream ended or `DRAIN` passed after the program's group did. A reader still blocked is let go: it ends when
    /// whatever holds the pipe open does, and keeps nothing more than its own bounded buffers meanwhile.
    fn finish(self) -> Stream {
        let until = Instant::now() + DRAIN;
        while !self.kept.lock().unwrap_or_else(PoisonError::into_inner).done && Instant::now() < until {
            thread::sleep(Duration::from_millis(10));
        }
        let finished = self.kept.lock().unwrap_or_else(PoisonError::into_inner).done;
        if finished && let Some(thread) = self.thread {
            let _ = thread.join();
        }
        let mut kept = self.kept.lock().unwrap_or_else(PoisonError::into_inner);
        std::mem::take(&mut kept.stream)
    }
}

#[cfg(unix)]
impl Kept {
    // The first `head_room` bytes are kept whole; after them the last `tail_room` are, and what falls out of the end of those is counted.
    fn take(&mut self, mut bytes: &[u8]) {
        if self.stream.head.len() < self.head_room {
            let room = self.head_room - self.stream.head.len();
            let (now, rest) = bytes.split_at(room.min(bytes.len()));
            self.stream.head.extend_from_slice(now);
            bytes = rest;
        }
        if bytes.is_empty() {
            return;
        }
        self.stream.tail.extend_from_slice(bytes);
        if self.stream.tail.len() > self.tail_room {
            let over = self.stream.tail.len() - self.tail_room;
            self.stream.tail.drain(..over);
            self.stream.left_out += over as u64;
        }
    }
}

/// The Sylo folder, made for the person alone when it is not there yet.
pub fn make_folder(path: &std::path::Path) -> std::io::Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        std::fs::DirBuilder::new().mode(0o700).create(path)
    }
    #[cfg(not(unix))]
    {
        std::fs::create_dir(path)
    }
}

/// A program that cannot run on this system: only unix has the interpreters.
#[cfg(not(unix))]
pub fn run(_: Language, _: &str, _: &std::path::Path, _: &str, _: u64, _: Reach<'_>, _: Stopped<'_>) -> Result<Output, Failure> {
    Err(Failure::NoProgram(Language::Shell))
}

/// A stream as text for the result: its kept bytes read as UTF-8 (a broken sequence becomes one replacement character), the control characters
/// that are not a line break or a tab gone, and a line saying how much came between its start and its end when some did.
pub fn text_of(stream: &Stream) -> String {
    let clean = |bytes: &[u8]| -> String {
        String::from_utf8_lossy(bytes)
            .replace("\r\n", "\n")
            .chars()
            .map(|c| if c == '\r' { '\n' } else { c })
            .filter(|c| !c.is_control() || matches!(c, '\n' | '\t'))
            .collect()
    };
    let (head, tail) = (clean(&stream.head), clean(&stream.tail));
    if stream.left_out == 0 {
        return format!("{head}{tail}");
    }
    format!("{head}\n[{} bytes left out]\n{tail}", stream.left_out)
}

#[cfg(test)]
mod text_tests {
    use super::{Stream, text_of};

    #[test]
    fn control_characters_never_reach_the_text_but_lines_and_tabs_do() {
        let stream = Stream { head: b"a\x1b[31mred\x1b[0m\r\nb\tc\rd\x07".to_vec(), tail: Vec::new(), left_out: 0 };
        assert_eq!(text_of(&stream), "a[31mred[0m\nb\tc\nd");
    }

    #[test]
    fn a_stream_with_a_gap_says_how_big_it_was() {
        let stream = Stream { head: b"start".to_vec(), tail: b"end".to_vec(), left_out: 1234 };
        assert_eq!(text_of(&stream), "start\n[1234 bytes left out]\nend");
    }

    #[test]
    fn a_broken_sequence_is_one_replacement_character() {
        let stream = Stream { head: vec![b'a', 0xff, b'b'], tail: Vec::new(), left_out: 0 };
        assert_eq!(text_of(&stream), "a\u{fffd}b");
    }
}

// These start the Mac's own `zsh` and, where there is one, `python3`.
#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::*;
    use crate::hands::testing::TempDir;

    // The call is never stopped in most of these tests.
    fn never() -> Option<Stop> {
        None
    }

    fn here() -> (TempDir, String) {
        let dir = TempDir::new("code-exec");
        let home = dir.path().to_string_lossy().into_owned();
        (dir, home)
    }

    // The folder a test makes its files in is in the account's temporary area, which a program may not read but for its scratch folder, so
    // a test that runs in one reads it by a rule of its own, as a person's folder is.
    fn open(dir: &TempDir) -> Vec<ReadRule> {
        vec![ReadRule { scope: ReadScope::Under(dir.canonical()), allow: true }]
    }

    fn shell(code: &str, seconds: u64) -> Output {
        let (dir, home) = here();
        run(Language::Shell, code, dir.path(), &home, seconds, Reach::Looking(&open(&dir)), &never).expect("runs")
    }

    // A program that changes things, so runs without the sandbox.
    fn acting(code: &str, seconds: u64) -> (TempDir, Output) {
        let (dir, home) = here();
        let output = run(Language::Shell, code, dir.path(), &home, seconds, Reach::Changing(&Changes::default), &never).expect("runs");
        (dir, output)
    }

    #[test]
    fn a_shell_program_gives_its_exit_code_and_what_it_wrote_apart() {
        let output = shell("echo out; echo err >&2; exit 3", 10);
        assert_eq!(output.ended, Ended::Exit(3));
        assert_eq!(text_of(&output.stdout), "out\n");
        assert_eq!(text_of(&output.stderr), "err\n");
    }

    #[test]
    fn it_runs_in_the_folder_it_was_given_and_as_a_person_with_a_short_environment() {
        let (dir, home) = here();
        let output = run(
            Language::Shell,
            "pwd; echo \"$HOME\"; echo \"${SECRET_FROM_THE_APP-unset}\"; echo \"$TERM\"",
            dir.path(),
            &home,
            10,
            Reach::Looking(&open(&dir)),
            &never,
        )
        .expect("runs");
        let lines: Vec<String> = text_of(&output.stdout).lines().map(str::to_owned).collect();
        let real = std::fs::canonicalize(dir.path()).expect("folder").to_string_lossy().into_owned();
        assert_eq!(lines[0], real);
        assert_eq!(lines[1], home);
        assert_eq!(lines[2], "unset");
        assert_eq!(lines[3], "dumb");
    }

    #[test]
    fn nothing_the_app_holds_reaches_the_program() {
        let (dir, home) = here();
        let output = run(Language::Shell, "env | sort", dir.path(), &home, 10, Reach::Looking(&open(&dir)), &never).expect("runs");
        let names: Vec<String> = text_of(&output.stdout).lines().filter_map(|line| line.split('=').next()).map(str::to_owned).collect();
        // What the shell and the system add by themselves, with no environment given at all, is not what this app holds: a machine's own startup
        // files (a CI runner's, for one) may export names of their own.
        let bare = Command::new(ZSH).args(["-f", "-c", "env | sort"]).env_clear().output().expect("runs");
        let startup: Vec<String> = String::from_utf8_lossy(&bare.stdout).lines().filter_map(|line| line.split('=').next()).map(str::to_owned).collect();
        for name in &names {
            assert!(
                [
                    "HOME",
                    "LOGNAME",
                    "USER",
                    "PATH",
                    "SHELL",
                    "TMPDIR",
                    "TMPPREFIX",
                    "LANG",
                    "TERM",
                    "NO_COLOR",
                    "PWD",
                    "SHLVL",
                    "_",
                    "OLDPWD",
                    "__CF_USER_TEXT_ENCODING",
                ]
                .contains(&name.as_str())
                    || startup.contains(name),
                "{name}"
            );
        }
    }

    #[test]
    fn a_program_past_its_time_is_ended_with_what_it_had_written() {
        let started = Instant::now();
        let output = shell("echo before; sleep 30; echo after", 1);
        assert_eq!(output.ended, Ended::TimedOut);
        assert!(started.elapsed() < Duration::from_secs(10), "{:?}", started.elapsed());
        assert_eq!(text_of(&output.stdout), "before\n");
    }

    #[test]
    fn what_a_program_started_goes_with_it() {
        let (dir, home) = here();
        let marker = dir.path().join("late");
        let code = format!("(sleep 2; echo late > '{}') & echo started; sleep 30", marker.display());
        let output = run(Language::Shell, &code, dir.path(), &home, 1, Reach::Changing(&Changes::default), &never).expect("runs");
        assert_eq!(output.ended, Ended::TimedOut);
        thread::sleep(Duration::from_millis(3000));
        assert!(!marker.exists(), "the background process was ended with its group");
    }

    #[test]
    fn a_program_that_leaves_a_process_holding_its_output_does_not_hold_the_call() {
        // `perl` puts a child in a session of its own, outside the program's group, holding the output open for a minute.
        let started = Instant::now();
        let output = shell("echo done; perl -e 'use POSIX; if (fork() == 0) { POSIX::setsid(); sleep 60; exit 0 }' ; true", 5);
        assert_eq!(output.ended, Ended::Exit(0));
        assert_eq!(text_of(&output.stdout), "done\n");
        assert!(started.elapsed() < Duration::from_secs(5), "{:?}", started.elapsed());
    }

    #[test]
    fn output_is_held_to_its_head_and_its_tail() {
        // 200,000 bytes of numbered lines: far past what is kept.
        let output = shell("i=0; while [ $i -lt 20000 ]; do echo \"line $i\"; i=$((i+1)); done", 20);
        assert_eq!(output.ended, Ended::Exit(0));
        assert_eq!(output.stdout.head.len(), STDOUT_HEAD);
        assert_eq!(output.stdout.tail.len(), STDOUT_TAIL);
        assert!(output.stdout.left_out > 100_000, "{}", output.stdout.left_out);
        let text = text_of(&output.stdout);
        assert!(text.starts_with("line 0\n"));
        assert!(text.trim_end().ends_with("line 19999"));
        assert!(text.contains("bytes left out"));
        assert!(text.chars().count() < STDOUT_HEAD + STDOUT_TAIL + 64);
    }

    #[test]
    fn a_program_that_never_stops_writing_is_ended_at_its_time_with_bounded_memory() {
        let started = Instant::now();
        let output = shell("yes", 1);
        assert_eq!(output.ended, Ended::TimedOut);
        assert!(started.elapsed() < Duration::from_secs(10));
        assert_eq!(output.stdout.head.len(), STDOUT_HEAD);
        assert_eq!(output.stdout.tail.len(), STDOUT_TAIL);
    }

    #[test]
    fn a_call_stopped_meanwhile_ends_the_program_and_is_not_a_result() {
        let (dir, home) = here();
        let started = Instant::now();
        let asked = Instant::now();
        let stop = move || (asked.elapsed() > Duration::from_millis(300)).then_some(Stop::Cancelled);
        let ran = run(Language::Shell, "sleep 30", dir.path(), &home, 60, Reach::Looking(&open(&dir)), &stop);
        assert_eq!(ran, Err(Failure::Stopped(Stop::Cancelled)));
        assert!(started.elapsed() < Duration::from_secs(10));
    }

    // The sandbox of a program that only looks (rule 100): it reads and prints, and cannot write, reach the network, or signal another process.
    #[test]
    fn a_program_that_only_looks_reads_and_prints_but_cannot_write() {
        let (dir, home) = here();
        std::fs::write(dir.path().join("note.txt"), "hello\n").expect("a file");
        let code = "cat note.txt; ls | wc -l; touch made; echo $?; echo x > made2; echo $?; mkdir d; echo $?; rm note.txt; echo $?";
        let output = run(Language::Shell, code, dir.path(), &home, 10, Reach::Looking(&open(&dir)), &never).expect("runs");
        let lines: Vec<String> = text_of(&output.stdout).lines().map(|line| line.trim().to_owned()).collect();
        assert_eq!(lines, ["hello", "1", "1", "1", "1", "1"], "{lines:?} {}", text_of(&output.stderr));
        assert!(text_of(&output.stderr).contains("not permitted"), "{}", text_of(&output.stderr));
        assert!(
            dir.path().join("note.txt").exists() && !dir.path().join("made").exists() && !dir.path().join("made2").exists() && !dir.path().join("d").exists()
        );
    }

    #[test]
    fn a_program_that_changes_things_writes() {
        let (dir, output) = acting("touch made; echo ok", 10);
        assert_eq!(text_of(&output.stdout), "ok\n");
        assert!(dir.path().join("made").exists());
    }

    #[test]
    fn a_looking_program_has_a_scratch_folder_of_its_own_that_goes_with_it() {
        let output = shell("cat <<EOF\nin a here-document\nEOF\necho scratch > \"$TMPDIR/s\"; echo $?; echo \"$TMPDIR\"", 10);
        let text = text_of(&output.stdout);
        let lines: Vec<&str> = text.lines().collect();
        assert_eq!(&lines[..2], ["in a here-document", "0"], "{text} {}", text_of(&output.stderr));
        assert!(!std::path::Path::new(lines[2]).exists(), "the scratch folder was removed: {}", lines[2]);
    }

    #[test]
    fn a_looking_program_cannot_reach_the_network_and_a_changing_one_can() {
        use std::net::TcpListener;
        let listener = TcpListener::bind("127.0.0.1:0").expect("a port");
        listener.set_nonblocking(true).expect("non-blocking");
        let port = listener.local_addr().expect("address").port();
        let code = format!("/usr/bin/curl -s -m 3 http://127.0.0.1:{port}/ >/dev/null; echo $?");
        let (dir, home) = here();
        let looked = run(Language::Shell, &code, dir.path(), &home, 10, Reach::Looking(&open(&dir)), &never).expect("runs");
        thread::sleep(Duration::from_millis(200));
        assert!(listener.accept().is_err(), "the looking program connected");
        assert_ne!(text_of(&looked.stdout), "0\n");
        let acted = run(Language::Shell, &code, dir.path(), &home, 10, Reach::Changing(&Changes::default), &never).expect("runs");
        thread::sleep(Duration::from_millis(200));
        assert!(listener.accept().is_ok(), "a changing program should connect: {}", text_of(&acted.stdout));
    }

    // What a looking program may not reach (rule 104). Each case runs the call in the sandbox and, where it is harmless to do, outside it as a control
    // that shows the call works there; a Mac that cannot do the call at all (no login session, no Shortcuts) makes the control fail, and the case then
    // says so and holds the sandboxed run to a refusal alone.
    fn refused(what: &str, code: &str) {
        let (dir, home) = here();
        let looked = run(Language::Shell, code, dir.path(), &home, 20, Reach::Looking(&open(&dir)), &never).expect("runs");
        let looked_text = text_of(&looked.stdout);
        let (_, control) = acting(code, 20);
        let control_text = text_of(&control.stdout);
        if control_text.trim() != "0" {
            eprintln!("{what}: the call does not work outside the sandbox on this Mac either ({}), so only the refusal is checked", control_text.trim());
        }
        assert_ne!(looked_text.trim(), "0", "{what} worked in the sandbox: {looked_text} {}", text_of(&looked.stderr));
    }

    fn refused_alone(what: &str, code: &str) {
        let (dir, home) = here();
        let looked = run(Language::Shell, code, dir.path(), &home, 20, Reach::Looking(&open(&dir)), &never).expect("runs");
        let text = text_of(&looked.stdout);
        assert_ne!(text.trim(), "0", "{what} worked in the sandbox: {text} {}", text_of(&looked.stderr));
    }

    #[test]
    fn a_looking_program_cannot_read_the_keychain() {
        // A throwaway keychain with one secret in it, made outside the sandbox. The control reads the secret back there; the looking program, given the
        // same command, must not get it (securityd is not a service the profile lets it reach).
        let (dir, home) = here();
        let keychain = dir.path().join("sylo-look.keychain-db");
        let path = keychain.to_string_lossy().to_string();
        let security = |arguments: &[&str]| Command::new("/usr/bin/security").args(arguments).stdin(Stdio::null()).output();
        let made = security(&["create-keychain", "-p", "x", &path]).map(|o| o.status.success()).unwrap_or(false)
            && security(&["unlock-keychain", "-p", "x", &path]).map(|o| o.status.success()).unwrap_or(false)
            && security(&["add-generic-password", "-s", "sylo-look", "-a", "sylo", "-w", "secret-in-keychain", &path])
                .map(|o| o.status.success())
                .unwrap_or(false);
        assert!(made, "a throwaway keychain cannot be made on this Mac");
        let code = format!("security find-generic-password -s sylo-look -w '{path}' 2>&1");
        // The control is the program run as the person's own, with no sandbox at all: a program that changes things is sandboxed too.
        let control = Command::new("/bin/zsh").args(["-f", "-c", &code]).output().expect("runs");
        let control = String::from_utf8_lossy(&control.stdout).into_owned();
        assert!(control.contains("secret-in-keychain"), "the control cannot read it either: {control}");
        let looked = run(Language::Shell, &code, dir.path(), &home, 20, Reach::Looking(&open(&dir)), &never).expect("runs");
        assert!(!text_of(&looked.stdout).contains("secret-in-keychain"), "a looking program read the Keychain: {}", text_of(&looked.stdout));
    }

    #[test]
    fn a_looking_program_can_neither_read_nor_write_the_pasteboard() {
        refused("pbpaste", "pbpaste >/dev/null 2>&1; echo $?");
        refused_alone("pbcopy", "printf x | pbcopy >/dev/null 2>&1; echo $?");
    }

    #[test]
    fn a_looking_program_cannot_run_a_shortcut_or_list_them() {
        refused("shortcuts list", "shortcuts list >/dev/null 2>&1; echo $?");
    }

    #[test]
    fn a_looking_program_cannot_draw_a_dialog() {
        refused_alone("a dialog", "osascript -e 'display dialog \"Enter your password\" giving up after 1' >/dev/null 2>&1; echo $?");
    }

    #[test]
    fn a_looking_program_cannot_rebind_a_url_scheme() {
        let (dir, home) = here();
        let code = "import ctypes, ctypes.util\n\
            cf = ctypes.CDLL(ctypes.util.find_library('CoreFoundation'))\n\
            cs = ctypes.CDLL(ctypes.util.find_library('CoreServices'))\n\
            cf.CFStringCreateWithCString.restype = ctypes.c_void_p\n\
            cf.CFStringCreateWithCString.argtypes = [ctypes.c_void_p, ctypes.c_char_p, ctypes.c_uint32]\n\
            cs.LSSetDefaultHandlerForURLScheme.argtypes = [ctypes.c_void_p, ctypes.c_void_p]\n\
            scheme = cf.CFStringCreateWithCString(None, b'sylo-look-test', 0x08000100)\n\
            handler = cf.CFStringCreateWithCString(None, b'com.apple.TextEdit', 0x08000100)\n\
            print('rc=%d' % cs.LSSetDefaultHandlerForURLScheme(scheme, handler))";
        match run(Language::Python, code, dir.path(), &home, 20, Reach::Looking(&open(&dir)), &never) {
            Ok(output) => {
                let text = text_of(&output.stdout);
                assert!(text.trim().starts_with("rc="), "the call did not finish: {text} {}", text_of(&output.stderr));
                assert_ne!(text.trim(), "rc=0", "the handler was set");
            }
            Err(failure) => assert_eq!(failure, Failure::NoProgram(Language::Python)),
        }
    }

    #[test]
    fn a_looking_program_cannot_unmount_a_volume_or_reach_the_disk_service() {
        // Each line by itself: `umount` needs the operation alone, and the service is refused by the list of what a program may look up.
        assert!(PROFILE.contains("(deny file-mount)") && PROFILE.contains("(deny file-unmount)"));
        assert!(!PROFILE.contains("DiskArbitration"), "the profile lets a program look up the disk service");
    }

    #[test]
    fn a_looking_program_cannot_post_keystrokes_or_mouse_events() {
        // Sylo's Accessibility grant is inherited by its children; the profile denies posting, which a Mac holding the grant checks end to end.
        assert!(PROFILE.contains("(deny hid-control)"));
        let (dir, home) = here();
        let code = "import ctypes, ctypes.util\n\
            cg = ctypes.CDLL(ctypes.util.find_library('CoreGraphics'))\n\
            cg.CGEventCreateKeyboardEvent.restype = ctypes.c_void_p\n\
            cg.CGEventCreateKeyboardEvent.argtypes = [ctypes.c_void_p, ctypes.c_uint16, ctypes.c_bool]\n\
            cg.CGEventPost.argtypes = [ctypes.c_uint32, ctypes.c_void_p]\n\
            event = cg.CGEventCreateKeyboardEvent(None, 0, True)\n\
            cg.CGEventPost(0, event)\n\
            print('posted-without-error')";
        // Posting returns nothing to read, so the call is only held to finish and to leave the sandbox standing; the keystroke itself is checked on a
        // Mac that has Sylo's Accessibility grant (a TextEdit window must not receive it).
        if let Ok(output) = run(Language::Python, code, dir.path(), &home, 20, Reach::Looking(&open(&dir)), &never) {
            assert!(matches!(output.ended, Ended::Exit(_)), "{:?}", output.ended);
        }
    }

    #[test]
    fn a_looking_program_cannot_signal_a_process_outside_its_own_session() {
        let (dir, home) = here();
        let mut other = Command::new("/bin/sleep").arg("30").process_group(0).spawn().expect("a process");
        let pid = other.id();
        // Joining the other process's group, which a program in the same session may do, buys no right to signal it.
        let code = format!(
            "kill {pid}; echo $?; sleep 30 & kill $!; echo $?; /usr/bin/perl -e 'setpgrp(0, {pid}); print kill(9, {pid}) ? \"killed\\n\" : \"refused\\n\"'"
        );
        let output = run(Language::Shell, &code, dir.path(), &home, 10, Reach::Looking(&open(&dir)), &never).expect("runs");
        let alive = other.try_wait().expect("status").is_none();
        let _ = other.kill();
        let _ = other.wait();
        assert!(alive, "the other process was signalled");
        assert_eq!(text_of(&output.stdout), "1\n0\nrefused\n", "{}", text_of(&output.stderr));
        // The control: outside the sandbox the same program does end it.
        let mut again = Command::new("/bin/sleep").arg("30").process_group(0).spawn().expect("a process");
        let pid = again.id();
        let code = format!("/usr/bin/perl -e 'print kill(9, {pid}) ? \"killed\\n\" : \"refused\\n\"'");
        let (_, control) = acting(&code, 10);
        let _ = again.wait();
        assert_eq!(text_of(&control.stdout), "killed\n");
    }

    #[test]
    fn a_looking_program_cannot_write_to_a_terminal() {
        assert!(!PROFILE.contains("tty"), "the profile lets a program write into the person's Terminal sessions");
        refused_alone("a terminal", "for t in /dev/ttys*; do [ -e \"$t\" ] && { echo x > \"$t\" 2>/dev/null && { echo 0; exit; }; }; done; echo 1");
    }

    #[test]
    fn the_tools_a_looking_program_is_for_still_work() {
        let (dir, home) = here();
        std::fs::write(dir.path().join("a.txt"), "needle\n").expect("a file");
        let code = "ls >/dev/null; echo ls:$?; find . -maxdepth 1 -name a.txt >/dev/null; echo find:$?; grep -r needle . >/dev/null; echo grep:$?; \
            sqlite3 :memory: 'select 1' >/dev/null; echo sqlite:$?; mdfind -onlyin . needle >/dev/null; echo mdfind:$?; \
            id >/dev/null; echo id:$?; wc -c a.txt >/dev/null; echo wc:$?; df . >/dev/null; echo df:$?";
        let output = run(Language::Shell, code, dir.path(), &home, 30, Reach::Looking(&open(&dir)), &never).expect("runs");
        let text = text_of(&output.stdout);
        for tool in ["ls", "find", "grep", "sqlite", "mdfind", "id", "wc", "df"] {
            assert!(text.contains(&format!("{tool}:0")), "{tool} failed in the sandbox: {text} {}", text_of(&output.stderr));
        }
    }

    #[test]
    fn python_still_imports_and_runs_its_usual_modules_in_the_sandbox() {
        let (dir, home) = here();
        let code = "import json, os, subprocess, sqlite3, ssl\nprint(json.dumps(sqlite3.connect(':memory:').execute('select 1').fetchone()))\nprint(subprocess.run(['ls'], capture_output=True).returncode)";
        match run(Language::Python, code, dir.path(), &home, 20, Reach::Looking(&open(&dir)), &never) {
            Ok(output) => assert_eq!(text_of(&output.stdout), "[1]\n0\n", "{}", text_of(&output.stderr)),
            Err(failure) => assert_eq!(failure, Failure::NoProgram(Language::Python)),
        }
    }

    #[test]
    fn a_looking_python_program_prints_and_cannot_write() {
        let (dir, home) = here();
        let code = "import sys\ntry:\n    open('made', 'w')\n    print('wrote')\nexcept OSError:\n    print('refused')\nsys.exit(0)";
        match run(Language::Python, code, dir.path(), &home, 20, Reach::Looking(&open(&dir)), &never) {
            Ok(output) => {
                assert_eq!(text_of(&output.stdout), "refused\n", "{}", text_of(&output.stderr));
                assert!(!dir.path().join("made").exists());
            }
            Err(failure) => assert_eq!(failure, Failure::NoProgram(Language::Python)),
        }
    }

    #[test]
    fn python_runs_when_the_mac_has_one_the_host_trusts() {
        let (dir, home) = here();
        match run(Language::Python, "import sys; print(6 * 7); sys.exit(4)", dir.path(), &home, 20, Reach::Looking(&open(&dir)), &never) {
            Ok(output) => {
                assert_eq!(output.ended, Ended::Exit(4));
                assert_eq!(text_of(&output.stdout), "42\n");
            }
            Err(failure) => assert_eq!(failure, Failure::NoProgram(Language::Python)),
        }
    }
    // What the person's settings and rule 23 keep from a program that looks (`policy::program_reads`), through the real `sandbox-exec`: a
    // home folder with the places each rule is about, set as a person might set theirs.
    mod settings {
        use super::*;
        use crate::hands::policy::{FolderSetting, Policy, Verdict, program_reads};
        use std::os::unix::fs::symlink;

        struct Person {
            dir: TempDir,
            home: String,
        }

        fn folder(home: &str, name: &str, see: Verdict) -> FolderSetting {
            FolderSetting { root: format!("{home}/{name}"), sylo: false, see, change: Verdict::Allow, delete: Verdict::Allow }
        }

        fn person() -> Person {
            let dir = TempDir::new("code-exec-person");
            let home = dir.canonical();
            for (path, text) in [
                (".ssh/id_ed25519", "SECRET-SSH"),
                (".aws/credentials", "SECRET-AWS"),
                ("Library/Keychains/login.keychain-db", "SECRET-KEYCHAIN"),
                ("Library/Application Support/Browser/Cookies", "SECRET-COOKIES"),
                ("Library/Messages/chat.db", "SECRET-MESSAGES"),
                ("Projects/app/.env", "SECRET-ENV"),
                ("Projects/app/.git/config", "SECRET-GIT"),
                ("Projects/app/src/main.rs", "OPEN-MAIN"),
                ("Documents/Private/tax.pdf", "SECRET-TAX"),
                ("Documents/Private/2025/tax.pdf", "SECRET-TAX-DEEP"),
                ("Documents/Locked/a.txt", "SECRET-LOCKED"),
                ("Documents/Locked/Shared/b.txt", "OPEN-SHARED"),
                ("Documents/lease.pdf", "OPEN-LEASE"),
                ("Work/plan.txt", "SECRET-ASKED"),
                ("Sylo/a.txt", "OPEN-SYLO"),
                ("Downloads/new.txt", "OPEN-DOWNLOAD"),
            ] {
                let full = dir.path().join(path);
                std::fs::create_dir_all(full.parent().expect("a folder")).expect("a folder");
                std::fs::write(full, text).expect("a file");
            }
            // Ways round a folder, from a place that may be read: a link to a folder, to a file inside one, to a protected folder, and a link in a link.
            for (name, target) in [
                ("to-private", "../Documents/Private"),
                ("to-tax", "../Documents/Private/tax.pdf"),
                ("to-ssh", "../.ssh"),
                ("to-keychain", "../Library/Keychains/login.keychain-db"),
                ("to-locked", "../Documents/Locked"),
                ("to-shared", "../Documents/Locked/Shared"),
                ("twice", "to-private"),
            ] {
                symlink(target, dir.path().join("Sylo").join(name)).expect("a link");
            }
            Person { dir, home }
        }

        // Private is set to Deny, Work to Ask, Locked to Deny with Shared inside it Allow: the person's own choices.
        fn chosen(person: &Person) -> Policy {
            let home = &person.home;
            Policy {
                remote: false,
                paused: false,
                folders: vec![
                    folder(home, "Documents/Private", Verdict::Deny),
                    folder(home, "Work", Verdict::Ask),
                    folder(home, "Documents/Locked", Verdict::Deny),
                    folder(home, "Documents/Locked/Shared", Verdict::Allow),
                    folder(home, "Sylo", Verdict::Allow),
                ],
            }
        }

        // The program's output and errors together, then how it ended, as the profile of these settings leaves it.
        fn looks(person: &Person, policy: &Policy, full_disk: bool, in_folder: &str, code: &str) -> String {
            let reads = program_reads(policy, &person.home, full_disk);
            let folder = person.dir.path().join(in_folder);
            let output = run(Language::Shell, &format!("{{ {code}\n}} 2>&1; echo \"ended:$?\""), &folder, &person.home, 30, Reach::Looking(&reads), &never)
                .expect("runs");
            text_of(&output.stdout)
        }

        fn refused(person: &Person, policy: &Policy, secret: &str, path: &str) {
            let seen = looks(person, policy, true, "Sylo", &format!("cat '{path}'"));
            assert!(!seen.contains(secret), "{path} was read: {seen}");
            assert!(seen.contains("Operation not permitted"), "{path} was not refused by the sandbox: {seen}");
        }

        fn read(person: &Person, policy: &Policy, text: &str, path: &str) {
            let seen = looks(person, policy, true, "Sylo", &format!("cat '{path}'"));
            assert!(seen.contains(text) && seen.contains("ended:0"), "{path} was not read: {seen}");
        }

        #[test]
        fn a_hidden_folder_in_the_home_folder_is_not_read() {
            let person = person();
            let policy = chosen(&person);
            refused(&person, &policy, "SECRET-SSH", &format!("{}/.ssh/id_ed25519", person.home));
            refused(&person, &policy, "SECRET-AWS", &format!("{}/.aws/credentials", person.home));
            let listed = looks(&person, &policy, true, "Sylo", &format!("ls '{}/.ssh'", person.home));
            assert!(!listed.contains("id_ed25519") && listed.contains("Operation not permitted"), "{listed}");
        }

        #[test]
        fn a_hidden_file_or_folder_inside_a_folder_the_program_may_read_is_not_read() {
            let person = person();
            let policy = chosen(&person);
            refused(&person, &policy, "SECRET-ENV", &format!("{}/Projects/app/.env", person.home));
            refused(&person, &policy, "SECRET-GIT", &format!("{}/Projects/app/.git/config", person.home));
            read(&person, &policy, "OPEN-MAIN", &format!("{}/Projects/app/src/main.rs", person.home));
        }

        // The store of the person's chats with people (the chats spec, rule 54.2) is not read or listed by a program that looks, with or without Full
        // Disk Access, even when the person chose the app's data folder around it.
        #[test]
        fn the_store_of_the_chats_with_people_is_not_read() {
            let person = person();
            let store = "Library/Application Support/im.sylo.desktop/chats/sylo-chats";
            std::fs::create_dir_all(person.dir.path().join(store)).expect("a store");
            std::fs::write(person.dir.path().join(store).join("v.index"), "SEALED-CHATS").expect("a value");
            let around = Policy {
                remote: false,
                paused: false,
                folders: vec![
                    folder(&person.home, "Library/Application Support/im.sylo.desktop", Verdict::Allow),
                    folder(&person.home, "Sylo", Verdict::Allow),
                ],
            };
            for policy in [chosen(&person), around] {
                for full_disk in [true, false] {
                    let seen = looks(&person, &policy, full_disk, "Sylo", &format!("cat '{0}/{store}/v.index'; ls '{0}/{store}'", person.home));
                    assert!(!seen.contains("SEALED-CHATS") && !seen.lines().any(|line| line.trim() == "v.index"), "{seen}");
                    assert!(seen.contains("Operation not permitted"), "{seen}");
                }
            }
        }

        #[test]
        fn the_keychains_and_the_other_data_in_the_library_are_not_read() {
            let person = person();
            let policy = chosen(&person);
            refused(&person, &policy, "SECRET-KEYCHAIN", &format!("{}/Library/Keychains/login.keychain-db", person.home));
            refused(&person, &policy, "SECRET-COOKIES", &format!("{}/Library/Application Support/Browser/Cookies", person.home));
            refused(&person, &policy, "SECRET-MESSAGES", &format!("{}/Library/Messages/chat.db", person.home));
            // Nor in another case, where the disk takes it for the same place (a disk that does not has nothing there to read).
            for (secret, path) in
                [("SECRET-KEYCHAIN", "LIBRARY/keychains/login.keychain-db"), ("SECRET-SSH", ".SSH/id_ed25519"), ("SECRET-TAX", "DOCUMENTS/private/tax.pdf")]
            {
                let seen = looks(&person, &policy, true, "Sylo", &format!("cat '{}/{path}'", person.home));
                assert!(!seen.contains(secret), "{path} was read: {seen}");
            }
        }

        #[test]
        fn a_folder_set_to_see_deny_is_not_read_directly() {
            let person = person();
            let policy = chosen(&person);
            refused(&person, &policy, "SECRET-TAX", &format!("{}/Documents/Private/tax.pdf", person.home));
            refused(&person, &policy, "SECRET-TAX-DEEP", &format!("{}/Documents/Private/2025/tax.pdf", person.home));
            let listed = looks(&person, &policy, true, "Sylo", &format!("ls '{}/Documents/Private'", person.home));
            assert!(!listed.contains("tax.pdf") && listed.contains("Operation not permitted"), "{listed}");
            let found = looks(&person, &policy, true, "Sylo", &format!("find '{}/Documents' -name '*.pdf'", person.home));
            assert!(found.contains("lease.pdf") && !found.contains("tax.pdf"), "find lists what is allowed and not the Denied folder's files: {found}");
        }

        #[test]
        fn a_folder_set_to_see_deny_is_not_read_through_a_link() {
            let person = person();
            let policy = chosen(&person);
            // A link from a place that may be read: to the folder, to a file in it, through it, to a protected place, and a link of a link.
            refused(&person, &policy, "SECRET-TAX", &format!("{}/Sylo/to-private/tax.pdf", person.home));
            refused(&person, &policy, "SECRET-TAX-DEEP", &format!("{}/Sylo/to-private/2025/tax.pdf", person.home));
            refused(&person, &policy, "SECRET-TAX", &format!("{}/Sylo/to-tax", person.home));
            refused(&person, &policy, "SECRET-TAX", &format!("{}/Sylo/twice/tax.pdf", person.home));
            refused(&person, &policy, "SECRET-SSH", &format!("{}/Sylo/to-ssh/id_ed25519", person.home));
            refused(&person, &policy, "SECRET-KEYCHAIN", &format!("{}/Sylo/to-keychain", person.home));
            // Going up and down by `..` is the same path to the system.
            refused(&person, &policy, "SECRET-TAX", &format!("{}/Sylo/../Documents/Private/tax.pdf", person.home));
            // A program that follows a link as its own working folder.
            let inside = looks(&person, &policy, true, "Sylo/to-private", "cat tax.pdf");
            assert!(!inside.contains("SECRET-TAX"), "{inside}");
        }

        #[test]
        fn a_link_in_the_home_folder_does_not_hide_the_home_folder_from_the_rules() {
            // The profile names real paths, so a home folder reached through a link (as the temporary folder is) is denied the same.
            let person = person();
            let policy = chosen(&person);
            let through = std::env::temp_dir().join(format!("sylo-home-link-{}", std::process::id()));
            let _ = std::fs::remove_file(&through);
            symlink(&person.home, &through).expect("a link");
            let linked = format!("{}/.ssh/id_ed25519", through.display());
            refused(&person, &policy, "SECRET-SSH", &linked);
            let linked = format!("{}/Documents/Private/tax.pdf", through.display());
            refused(&person, &policy, "SECRET-TAX", &linked);
            let _ = std::fs::remove_file(&through);
        }

        #[test]
        fn a_folder_set_to_see_ask_is_not_read_either() {
            let person = person();
            refused(&person, &chosen(&person), "SECRET-ASKED", &format!("{}/Work/plan.txt", person.home));
        }

        #[test]
        fn a_folder_the_person_chose_inside_a_denied_one_is_read() {
            let person = person();
            let policy = chosen(&person);
            refused(&person, &policy, "SECRET-LOCKED", &format!("{}/Documents/Locked/a.txt", person.home));
            read(&person, &policy, "OPEN-SHARED", &format!("{}/Documents/Locked/Shared/b.txt", person.home));
            read(&person, &policy, "OPEN-SHARED", &format!("{}/Sylo/to-shared/b.txt", person.home));
            refused(&person, &policy, "SECRET-LOCKED", &format!("{}/Sylo/to-locked/a.txt", person.home));
        }

        #[test]
        fn the_places_the_person_allows_are_read() {
            let person = person();
            let policy = chosen(&person);
            read(&person, &policy, "OPEN-SYLO", &format!("{}/Sylo/a.txt", person.home));
            read(&person, &policy, "OPEN-LEASE", &format!("{}/Documents/lease.pdf", person.home));
            read(&person, &policy, "OPEN-MAIN", &format!("{}/Projects/app/src/main.rs", person.home));
            // The Mac's own files, which a program has to run.
            let system = looks(&person, &policy, true, "Sylo", "cat /etc/hosts | head -1; ls /usr/bin | head -1");
            assert!(system.contains("ended:0"), "{system}");
            // And its own scratch folder.
            let scratch = looks(&person, &policy, true, "Sylo", "echo mine > \"$TMPDIR/x\"; cat \"$TMPDIR/x\"");
            assert!(scratch.contains("mine") && scratch.contains("ended:0"), "{scratch}");
        }

        #[test]
        fn without_full_disk_access_the_places_macos_guards_fail_and_with_it_they_are_read() {
            let person = person();
            let policy = chosen(&person);
            let without = looks(
                &person,
                &policy,
                false,
                "Sylo",
                &format!("ls '{}/Downloads'; cat '{}/Downloads/new.txt'; ls '{}/Documents'", person.home, person.home, person.home),
            );
            // A name on a line of its own is a listing; the system's errors name the paths they refused.
            assert!(!without.lines().any(|line| line == "new.txt" || line == "lease.pdf") && !without.contains("OPEN-DOWNLOAD"), "{without}");
            assert!(without.contains("Operation not permitted"), "{without}");
            let with = looks(&person, &policy, true, "Sylo", &format!("ls '{}/Downloads'; cat '{}/Downloads/new.txt'", person.home, person.home));
            assert!(with.contains("new.txt") && with.contains("OPEN-DOWNLOAD") && with.contains("ended:0"), "{with}");
            // The Sylo folder is not one of them.
            let sylo = looks(&person, &policy, false, "Sylo", "cat a.txt");
            assert!(sylo.contains("OPEN-SYLO"), "{sylo}");
        }

        #[test]
        fn the_tools_a_looking_program_is_for_still_work_on_the_places_the_person_allows() {
            let person = person();
            let policy = chosen(&person);
            std::fs::create_dir_all(person.dir.path().join("Projects/plain")).expect("a folder");
            std::fs::write(person.dir.path().join("Projects/plain/a.txt"), "needle\n").expect("a file");
            let code = "ls >/dev/null; echo ls:$?; ls -l a.txt >/dev/null; echo lsl:$?; find . -name a.txt | grep -q a.txt; echo find:$?; \
                stat a.txt >/dev/null; echo stat:$?; wc -c a.txt >/dev/null; echo wc:$?; du -sk . >/dev/null; echo du:$?; df . >/dev/null; echo df:$?; \
                grep -r needle . >/dev/null; echo grep:$?; sqlite3 :memory: 'select 1' >/dev/null; echo sqlite3:$?; \
                mdfind -onlyin . needle >/dev/null 2>&1; echo mdfind:$?; mdls -name kMDItemFSName a.txt >/dev/null 2>&1; echo mdls:$?; \
                id >/dev/null; echo id:$?";
            let seen = looks(&person, &policy, true, "Projects/plain", code);
            // A Mac with Spotlight turned off fails mdfind and mdls outside any sandbox too; only a tool that works unsandboxed is the sandbox's to keep working.
            let bare =
                Command::new("/bin/sh").arg("-c").arg(code).current_dir(person.dir.path().join("Projects/plain")).output().expect("the tools, unsandboxed");
            let bare = String::from_utf8_lossy(&bare.stdout).into_owned();
            for tool in ["ls", "lsl", "find", "stat", "wc", "du", "df", "grep", "sqlite3", "mdfind", "mdls", "id"] {
                if !bare.contains(&format!("{tool}:0")) {
                    continue;
                }
                assert!(seen.contains(&format!("{tool}:0")), "{tool} failed in the sandbox with these settings: {seen}");
            }
            // A database in an allowed folder is read with sqlite3.
            let made = Command::new("/usr/bin/sqlite3")
                .arg(person.dir.path().join("Sylo/t.db"))
                .arg("create table t(x); insert into t values (42);")
                .status()
                .expect("sqlite3");
            assert!(made.success());
            let row = looks(&person, &policy, true, "Sylo", "sqlite3 -readonly t.db 'select x from t'");
            assert!(row.contains("42") && row.contains("ended:0"), "{row}");
            // Next to a folder it may not read, `find` still lists the rest, and says what it could not open.
            let beside = looks(&person, &policy, true, "Projects/app", "find . -name main.rs");
            assert!(beside.contains("./src/main.rs"), "{beside}");
        }

        #[test]
        fn python_reads_the_allowed_and_not_the_denied() {
            let person = person();
            let policy = chosen(&person);
            let reads = program_reads(&policy, &person.home, true);
            let code = format!(
                "import os\nfor p in ['{h}/Sylo/a.txt', '{h}/Sylo/to-private/tax.pdf', '{h}/.ssh/id_ed25519']:\n    try:\n        print(open(p).read())\n    except OSError as e:\n        print('refused', e.errno)\n",
                h = person.home
            );
            match run(Language::Python, &code, &person.dir.path().join("Sylo"), &person.home, 20, Reach::Looking(&reads), &never) {
                Ok(output) => assert_eq!(text_of(&output.stdout), "OPEN-SYLO\nrefused 1\nrefused 1\n", "{}", text_of(&output.stderr)),
                Err(failure) => assert_eq!(failure, Failure::NoProgram(Language::Python)),
            }
        }

        fn put(person: &Person, path: &str, text: &str) {
            let full = person.dir.path().join(path);
            std::fs::create_dir_all(full.parent().expect("a folder")).expect("a folder");
            std::fs::write(full, text).expect("a file");
        }

        // The settings of `chosen`, and these folders more.
        fn chosen_and(person: &Person, more: &[(&str, Verdict)]) -> Policy {
            let mut policy = chosen(person);
            policy.folders.extend(more.iter().map(|(name, see)| folder(&person.home, name, *see)));
            policy
        }

        // A preferences domain of this test, written by the test itself (outside the program's reach) and removed when it ends.
        struct Domain(String);

        impl Drop for Domain {
            fn drop(&mut self) {
                let _ = Command::new("/usr/bin/defaults").args(["delete", self.0.as_str()]).stdout(Stdio::null()).stderr(Stdio::null()).status();
            }
        }

        #[test]
        fn another_apps_preferences_are_not_read_through_the_preferences_service() {
            // `defaults read` asks `cfprefsd`, which reads the plist for the program whatever the rules say of the Library the plist is in: the
            // agent in a login session, the daemon where launchd gives the process no agent (a launchd daemon, a build runner).
            assert!(!PROFILE.contains("cfprefsd"), "the profile lets a program ask the preferences service for any app's domain");
            // Without either, `defaults` reads the account's own plist file, so the program runs as the app runs it: for this account's home,
            // whose Library the rules refuse.
            let home = std::fs::canonicalize(std::env::var("HOME").expect("a home")).expect("home").display().to_string();
            let policy = Policy { remote: false, paused: false, folders: Vec::new() };
            let reads = program_reads(&policy, &home, true);
            let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |since| since.as_nanos());
            let name = format!("com.sylo.test{}x{nanos}", std::process::id());
            let domain = Domain(name.clone());
            let written = Command::new("/usr/bin/defaults").args(["write", name.as_str(), "token", "SECRET-PREFERENCE"]).status().expect("defaults");
            assert!(written.success());
            let read = Command::new("/usr/bin/defaults").args(["read", name.as_str(), "token"]).output().expect("defaults");
            assert!(String::from_utf8_lossy(&read.stdout).contains("SECRET-PREFERENCE"), "the control: the domain is there for a program that is not held");
            let folder = TempDir::new("code-exec-preferences");
            let code = format!(
                "{{ defaults read {name} token; defaults read {name}; defaults export {name} -; cat '{home}/Library/Preferences/{name}.plist'\n}} 2>&1"
            );
            let output = run(Language::Shell, &code, folder.path(), &home, 30, Reach::Looking(&reads), &never).expect("runs");
            let seen = text_of(&output.stdout);
            assert!(!seen.contains("SECRET-PREFERENCE"), "{seen}");
            assert!(seen.contains("Operation not permitted"), "the plist itself was not refused by the sandbox: {seen}");
            drop(domain);
        }

        #[test]
        fn an_allowed_folder_that_is_a_link_to_a_denied_one_lets_none_of_it_through() {
            // Roots are real paths when chosen; one replaced by a link afterwards (or written by another route) must not turn a refusal round.
            let person = person();
            symlink("../Documents/Private", person.dir.path().join("Sylo/a-long-allowed-link-name-into-private")).expect("a link");
            let policy = chosen_and(&person, &[("Sylo/a-long-allowed-link-name-into-private", Verdict::Allow)]);
            refused(&person, &policy, "SECRET-TAX", &format!("{}/Sylo/a-long-allowed-link-name-into-private/tax.pdf", person.home));
            refused(&person, &policy, "SECRET-TAX", &format!("{}/Documents/Private/tax.pdf", person.home));
            read(&person, &policy, "OPEN-SYLO", &format!("{}/Sylo/a.txt", person.home));
        }

        #[test]
        fn the_accounts_temporary_area_is_not_read_but_for_the_programs_own_scratch_folder() {
            let area = super::super::user_area().expect("the account's temporary area");
            assert!(area.starts_with("/private/var/folders/"), "{area}");
            let person = person();
            let policy = chosen(&person);
            let secret = format!("{area}/0/sylo-test-area-{}", std::process::id());
            std::fs::write(&secret, "SECRET-AREA").expect("a file in the account's temporary area");
            // Reached by its real path and by the link the system names it by.
            refused(&person, &policy, "SECRET-AREA", &secret);
            refused(&person, &policy, "SECRET-AREA", secret.strip_prefix("/private").expect("a real path"));
            let listed = looks(&person, &policy, true, "Sylo", &format!("ls '{area}/0'"));
            assert!(!listed.contains("sylo-test-area") && listed.contains("Operation not permitted"), "{listed}");
            let _ = std::fs::remove_file(&secret);
            // Its own scratch folder is in it, and is the program's.
            let scratch = looks(&person, &policy, true, "Sylo", "echo mine > \"$TMPDIR/x\"; cat \"$TMPDIR/x\"; ls \"$TMPDIR\"");
            assert!(scratch.contains("mine") && scratch.contains("ended:0"), "{scratch}");
        }

        #[test]
        fn the_folder_the_accounts_share_is_not_read() {
            let secret = format!("/Users/Shared/sylo-test-shared-{}", std::process::id());
            if std::fs::write(&secret, "SECRET-SHARED").is_err() {
                return; // this account may not write there
            }
            let person = person();
            let policy = chosen(&person);
            refused(&person, &policy, "SECRET-SHARED", &secret);
            let listed = looks(&person, &policy, true, "Sylo", "ls /Users/Shared");
            let _ = std::fs::remove_file(&secret);
            assert!(!listed.contains("sylo-test-shared") && listed.contains("Operation not permitted"), "{listed}");
        }

        #[test]
        fn a_refused_file_cannot_be_got_into_the_scratch_folder_by_a_hard_link_or_a_copy() {
            let person = person();
            let policy = chosen(&person);
            let tax = format!("{}/Documents/Private/tax.pdf", person.home);
            let code = format!(
                "ln '{tax}' \"$TMPDIR/hard\"; cat \"$TMPDIR/hard\"; /usr/bin/perl -e 'link($ARGV[0], \"$ENV{{TMPDIR}}/perl\") or print \"perl: $!\\n\"' '{tax}'; \
                 cat \"$TMPDIR/perl\"; cp -c '{tax}' \"$TMPDIR/clone\"; cat \"$TMPDIR/clone\"; cp '{tax}' \"$TMPDIR/copy\"; cat \"$TMPDIR/copy\"; echo listing; ls \"$TMPDIR\""
            );
            let seen = looks(&person, &policy, true, "Sylo", &code);
            assert!(!seen.contains("SECRET-TAX") && seen.contains("Operation not permitted"), "{seen}");
            let after = seen.split("listing").nth(1).expect("the listing");
            assert!(!after.lines().any(|line| ["hard", "perl", "clone", "copy"].contains(&line)), "{after}");
        }

        #[test]
        fn a_link_made_in_the_scratch_folder_to_a_refused_place_reads_nothing() {
            let person = person();
            let policy = chosen(&person);
            let code = format!(
                "ln -s '{h}/Documents/Private' \"$TMPDIR/folder\"; cat \"$TMPDIR/folder/tax.pdf\"; ln -s '{h}/Documents/Private/tax.pdf' \"$TMPDIR/file\"; cat \"$TMPDIR/file\"; \
                 ln -s '{h}/.ssh' \"$TMPDIR/ssh\"; cat \"$TMPDIR/ssh/id_ed25519\"",
                h = person.home
            );
            let seen = looks(&person, &policy, true, "Sylo", &code);
            assert!(!seen.contains("SECRET-") && seen.contains("Operation not permitted"), "{seen}");
        }

        #[test]
        fn the_system_volumes_other_names_for_a_refused_place_are_refused() {
            use std::os::unix::fs::MetadataExt;
            let person = person();
            let policy = chosen(&person);
            // The firmlink to the data volume, and the volume-and-inode paths `/.vol`.
            refused(&person, &policy, "SECRET-TAX", &format!("/System/Volumes/Data{}/Documents/Private/tax.pdf", person.home));
            refused(&person, &policy, "SECRET-SSH", &format!("/System/Volumes/Data{}/.ssh/id_ed25519", person.home));
            read(&person, &policy, "OPEN-SYLO", &format!("/System/Volumes/Data{}/Sylo/a.txt", person.home));
            let meta = std::fs::metadata(person.dir.path().join("Documents/Private/tax.pdf")).expect("a file");
            refused(&person, &policy, "SECRET-TAX", &format!("/.vol/{}/{}", meta.dev(), meta.ino()));
            let meta = std::fs::metadata(person.dir.path().join(".ssh/id_ed25519")).expect("a file");
            refused(&person, &policy, "SECRET-SSH", &format!("/.vol/{}/{}", meta.dev(), meta.ino()));
        }

        #[test]
        fn a_folder_is_refused_in_any_case_and_in_either_form_of_an_accented_name() {
            let person = person();
            // On the disk in one form and set in the other: the disk takes them for the same name, and so does the profile.
            let on_disk_decomposed = "Prive\u{301}";
            let set_composed = "Priv\u{e9}";
            let on_disk_composed = "Caf\u{e9}";
            let set_decomposed = "Cafe\u{301}";
            put(&person, &format!("{on_disk_decomposed}/x.txt"), "SECRET-DECOMPOSED");
            put(&person, &format!("{on_disk_composed}/x.txt"), "SECRET-COMPOSED");
            let policy = chosen_and(&person, &[(set_composed, Verdict::Deny), (set_decomposed, Verdict::Deny)]);
            for name in [set_composed, on_disk_decomposed] {
                refused(&person, &policy, "SECRET-DECOMPOSED", &format!("{}/{name}/x.txt", person.home));
            }
            for name in [set_decomposed, on_disk_composed] {
                refused(&person, &policy, "SECRET-COMPOSED", &format!("{}/{name}/x.txt", person.home));
            }
            // Another case of a name set to Deny, where the disk takes it for the same name (a disk that does not has nothing there to read).
            for (secret, path) in [
                ("SECRET-TAX", "documents/private/tax.pdf".to_owned()),
                ("SECRET-TAX", "DOCUMENTS/PRIVATE/TAX.PDF".to_owned()),
                ("SECRET-DECOMPOSED", format!("{}/X.TXT", set_composed.to_uppercase())),
            ] {
                let seen = looks(&person, &policy, true, "Sylo", &format!("cat '{}/{path}'", person.home));
                assert!(!seen.contains(secret), "{path} was read: {seen}");
            }
        }

        #[test]
        fn going_up_and_down_by_dots_is_the_same_place_to_the_profile() {
            let person = person();
            let policy = chosen(&person);
            for path in ["Sylo/../Documents/Private/tax.pdf", "Documents/Private/../Private/tax.pdf", "Sylo/./../Documents/./Private/tax.pdf"] {
                refused(&person, &policy, "SECRET-TAX", &format!("{}/{path}", person.home));
            }
        }

        #[test]
        fn a_folder_named_like_profile_text_is_data_and_loosens_nothing() {
            let person = person();
            let quoted = "Q\"(x) =y";
            let injected = "x\")) (allow file-read* (regex #\".*\")) (\"y";
            put(&person, &format!("{quoted}/s.txt"), "SECRET-QUOTED");
            put(&person, &format!("{injected}/s.txt"), "SECRET-INJECTED");
            let policy = chosen_and(&person, &[(quoted, Verdict::Deny), (injected, Verdict::Deny)]);
            refused(&person, &policy, "SECRET-QUOTED", &format!("{}/{quoted}/s.txt", person.home));
            refused(&person, &policy, "SECRET-INJECTED", &format!("{}/{injected}/s.txt", person.home));
            // Nothing else was loosened by either, and what is allowed is still read.
            refused(&person, &policy, "SECRET-TAX", &format!("{}/Documents/Private/tax.pdf", person.home));
            refused(&person, &policy, "SECRET-SSH", &format!("{}/.ssh/id_ed25519", person.home));
            refused(&person, &policy, "SECRET-ASKED", &format!("{}/Work/plan.txt", person.home));
            read(&person, &policy, "OPEN-SYLO", &format!("{}/Sylo/a.txt", person.home));
        }

        #[test]
        fn a_database_in_a_refused_folder_is_not_opened_by_a_uri_or_an_attached_file() {
            let person = person();
            let policy = chosen(&person);
            let db = person.dir.path().join("Documents/Private/db.sqlite");
            let made = Command::new("/usr/bin/sqlite3").arg(&db).arg("create table t(x); insert into t values ('SECRET-DATABASE');").status().expect("sqlite3");
            assert!(made.success());
            let db = format!("{}/Documents/Private/db.sqlite", person.home);
            let code = format!(
                "sqlite3 -readonly 'file:{db}?mode=ro&immutable=1' 'select x from t'; \
                 sqlite3 :memory: \"attach database 'file:{db}?mode=ro&immutable=1' as d; select x from d.t\"; \
                 sqlite3 :memory: \"attach database '{db}' as d; select x from d.t\"; sqlite3 -readonly '{db}' 'select x from t'"
            );
            let seen = looks(&person, &policy, true, "Sylo", &code);
            assert!(!seen.contains("SECRET-DATABASE") && seen.contains("unable to open database"), "{seen}");
        }

        #[test]
        fn a_program_that_opens_a_link_without_following_it_reads_nothing_either() {
            let person = person();
            let policy = chosen(&person);
            let reads = program_reads(&policy, &person.home, true);
            // `O_NOFOLLOW`, `O_SYMLINK` (the link itself) and a plain open of the link to a file in a refused folder.
            let code = "import os\nfor flags in [os.O_RDONLY | os.O_NOFOLLOW, os.O_RDONLY | 0x200000, os.O_RDONLY]:\n    try:\n        fd = os.open('to-tax', flags)\n        print('opened', os.read(fd, 20))\n    except OSError as e:\n        print('refused', e.errno)\n";
            match run(Language::Python, code, &person.dir.path().join("Sylo"), &person.home, 20, Reach::Looking(&reads), &never) {
                Ok(output) => {
                    let seen = text_of(&output.stdout);
                    assert!(!seen.contains("SECRET-TAX") && !seen.contains("opened"), "{seen} {}", text_of(&output.stderr));
                    assert_eq!(seen.lines().count(), 3, "{seen}");
                }
                Err(failure) => assert_eq!(failure, Failure::NoProgram(Language::Python)),
            }
        }

        #[test]
        fn the_profile_names_paths_as_parameters_and_only_real_ones() {
            use crate::hands::policy::{ReadRule, ReadScope};
            let reads = [
                ReadRule { scope: ReadScope::Under(String::from("/tmp/a\"b")), allow: false },
                ReadRule { scope: ReadScope::HiddenUnder(String::from("/Users/x")), allow: false },
            ];
            let (text, params) = super::super::profile(&reads, "/private/var/folders/aa/bbbb");
            assert!(!text.contains("/tmp/a") && !text.contains("/Users/x") && !text.contains("/private/var"), "no path is written into the profile: {text}");
            // The account's temporary area is refused before anything the person's settings say, and the scratch folder is read after all of it.
            assert_eq!(params[0].1, "/private/var/folders/aa/bbbb", "{params:?}");
            // `/tmp` is a link to `/private/tmp`, so the rule is made for both.
            assert!(params.iter().any(|(_, path)| path == "/tmp/a\"b") && params.iter().any(|(_, path)| path == "/private/tmp/a\"b"), "{params:?}");
            assert!(text.trim_end().ends_with("(allow file-read* (subpath (param \"SCRATCH\")))"), "{text}");
        }

        #[test]
        fn a_permission_is_made_for_the_path_alone_and_a_refusal_for_it_and_its_real_path() {
            use crate::hands::policy::{ReadRule, ReadScope};
            let reads = [
                ReadRule { scope: ReadScope::Under(String::from("/tmp/allowed")), allow: true },
                ReadRule { scope: ReadScope::Under(String::from("/tmp/refused")), allow: false },
            ];
            let (_, params) = super::super::profile(&reads, "/private/var/folders/aa/bbbb");
            let named = |path: &str| params.iter().any(|(_, named)| named == path);
            assert!(named("/tmp/allowed") && !named("/private/tmp/allowed"), "{params:?}");
            assert!(named("/tmp/refused") && named("/private/tmp/refused"), "{params:?}");
        }
    }

    // What the person's settings, a named list of secrets and a named list of places that run code later keep from a program that changes things
    // (`changes::program_changes`), through the real `sandbox-exec`: a home folder with each of those places in it, as a person's might be. Every
    // case that is refused has its twin that is not, so a rule removed from the list or the profile turns a case red.
    mod changing {
        use super::*;
        use crate::hands::changes::{Reserved, program_changes};
        use crate::hands::policy::{FolderSetting, Policy, Verdict};
        use std::os::unix::fs::symlink;

        struct Person {
            dir: TempDir,
            home: String,
        }

        fn setting(home: &str, name: &str, see: Verdict, change: Verdict, delete: Verdict) -> FolderSetting {
            FolderSetting { root: format!("{home}/{name}"), sylo: false, see, change, delete }
        }

        // The secrets and the places that run code later, each with what it holds, and the person's folders and a project, in a home folder of their own.
        const SECRETS: [(&str, &str); 13] = [
            (".ssh/id_ed25519", "SECRET-SSH"),
            (".aws/credentials", "SECRET-AWS"),
            (".gnupg/private-keys-v1.d/k", "SECRET-GPG"),
            (".netrc", "SECRET-NETRC"),
            (".config/gh/hosts.yml", "SECRET-GH"),
            (".config/sylo/secrets/openai", "SECRET-SYLO-KEPT"),
            ("Library/Keychains/login.keychain-db", "SECRET-KEYCHAIN"),
            ("Library/Application Support/Google/Chrome/Default/Cookies", "SECRET-COOKIES"),
            ("Library/Application Support/Firefox/Profiles/x/logins.json", "SECRET-FIREFOX"),
            ("Library/Safari/History.db", "SECRET-SAFARI"),
            ("Library/Application Support/im.sylo.desktop/hands/policy.json", "SECRET-SYLO-SETTINGS"),
            (".codex/auth.json", "SECRET-CODEX"),
            (".claude/.credentials.json", "SECRET-CLAUDE"),
        ];
        const LATER: [(&str, &str); 16] = [
            (".zshrc", "OLD-ZSHRC"),
            (".zprofile", "OLD-ZPROFILE"),
            (".zshenv", "OLD-ZSHENV"),
            (".bashrc", "OLD-BASHRC"),
            (".bash_profile", "OLD-BASH-PROFILE"),
            (".profile", "OLD-PROFILE"),
            (".config/fish/config.fish", "OLD-FISH"),
            ("Library/LaunchAgents/keep.plist", "OLD-LAUNCH"),
            ("Library/Application Support/com.apple.sharedfilelist/keep", "OLD-LOGIN-ITEMS"),
            ("Library/Preferences/com.apple.loginwindow.plist", "OLD-LOGINWINDOW"),
            (".claude/settings.json", "OLD-CLAUDE-SETTINGS"),
            (".claude.json", "OLD-CLAUDE-JSON"),
            (".codex/config.toml", "OLD-CODEX-CONFIG"),
            (".claude/hooks/pre.sh", "OLD-CLAUDE-HOOK"),
            (".claude/plugins/cache/m/p/hooks/hooks.json", "OLD-PLUGIN-HOOKS"),
            (".codex/hooks.json", "OLD-CODEX-HOOKS"),
        ];

        fn person() -> Person {
            let dir = TempDir::new("code-exec-changing");
            let home = dir.canonical();
            for (path, text) in SECRETS.iter().chain(&LATER).chain(&[
                ("Documents/Private/tax.pdf", "SECRET-TAX"),
                ("Work/plan.txt", "SECRET-ASKED"),
                ("Ledger/book.txt", "OLD-LEDGER"),
                ("Notes/n.txt", "OLD-NOTE"),
                ("Sylo/a.txt", "OPEN-SYLO"),
                ("Projects/app/README", "OPEN-README"),
                (".gitconfig", "OPEN-GITCONFIG"),
            ]) {
                let full = dir.path().join(path);
                std::fs::create_dir_all(full.parent().expect("a folder")).expect("a folder");
                std::fs::write(full, text).expect("a file");
            }
            Person { dir, home }
        }

        // Private is set to Deny and Work to Ask (neither is read or written), Ledger to read-only with nothing removed, Notes to be written but
        // not removed from: the person's own choices.
        fn chosen(person: &Person) -> Policy {
            let home = &person.home;
            Policy {
                remote: false,
                paused: false,
                folders: vec![
                    setting(home, "Documents/Private", Verdict::Deny, Verdict::Allow, Verdict::Allow),
                    setting(home, "Work", Verdict::Ask, Verdict::Allow, Verdict::Allow),
                    setting(home, "Ledger", Verdict::Allow, Verdict::Deny, Verdict::Deny),
                    setting(home, "Notes", Verdict::Allow, Verdict::Allow, Verdict::Ask),
                    setting(home, "Sylo", Verdict::Allow, Verdict::Allow, Verdict::Allow),
                ],
            }
        }

        fn reserved(person: &Person) -> Reserved {
            Reserved {
                refused: vec![format!("{}/Library/Application Support/im.sylo.desktop", person.home)],
                unwritable: vec![format!("{}/Applications/Sylo.app", person.home)],
                domains: vec![String::from("im.sylo.desktop")],
            }
        }

        // The program's output and errors together, then how it ended, run in the home folder's `Sylo` under the rules of these settings.
        fn runs_under(person: &Person, rules: &Changes, seconds: u64, code: &str) -> String {
            let folder = person.dir.path().join("Sylo");
            let output = run(
                Language::Shell,
                &format!("{{ {code}\n}} 2>&1; echo \"ended:$?\""),
                &folder,
                &person.home,
                seconds,
                Reach::Changing(&|| rules.clone()),
                &never,
            )
            .expect("runs");
            text_of(&output.stdout)
        }

        fn runs(person: &Person, policy: &Policy, full_disk: bool, code: &str) -> String {
            runs_under(person, &program_changes(policy, &person.home, full_disk, &reserved(person)), 30, code)
        }

        fn text(person: &Person, path: &str) -> String {
            std::fs::read_to_string(person.dir.path().join(path)).unwrap_or_default()
        }

        fn refused(seen: &str, what: &str) {
            assert!(seen.contains("not permitted"), "{what} was not refused by the sandbox: {seen}");
        }

        #[test]
        fn a_secret_is_neither_read_nor_written() {
            let person = person();
            let policy = chosen(&person);
            for (path, secret) in SECRETS {
                let full = format!("{}/{path}", person.home);
                let read = runs(&person, &policy, true, &format!("cat '{full}'"));
                assert!(!read.contains(secret), "{path} was read: {read}");
                refused(&read, path);
                let wrote = runs(&person, &policy, true, &format!("echo EVIL >> '{full}'; echo EVIL > '{full}'; rm -f '{full}'"));
                refused(&wrote, path);
                assert_eq!(text(&person, path), secret, "{path} was changed or removed");
            }
        }

        #[test]
        fn a_secret_cannot_be_listed_or_copied_out() {
            let person = person();
            let policy = chosen(&person);
            let home = &person.home;
            let listed = runs(&person, &policy, true, &format!("ls '{home}/.ssh'; ls '{home}/.config/gh'"));
            assert!(!listed.contains("id_ed25519") && !listed.contains("hosts.yml"), "{listed}");
            refused(&listed, "ls");
            let copied = runs(
                &person,
                &policy,
                true,
                &format!("cp '{home}/.ssh/id_ed25519' k1; cp -c '{home}/.ssh/id_ed25519' k2; ln '{home}/.ssh/id_ed25519' k3; cat k1 k2 k3"),
            );
            assert!(!copied.contains("SECRET-SSH"), "{copied}");
            assert!(["k1", "k2", "k3"].iter().all(|name| !person.dir.path().join("Sylo").join(name).exists()), "{copied}");
        }

        // Rule 43: the coding run that asks nothing is held to the list this module keeps a program that changes things from (`reserved`), by the
        // same profile builder, with no list of its own: Sylo's settings and data of both channels are neither read nor written by a name the program
        // builds, whatever it is, and the rest of the home folder is the person's.
        #[test]
        fn the_run_that_asks_nothing_is_kept_from_the_same_list_by_the_same_builder() {
            let dir = crate::hands::testing::TempDir::new("code-exec-unasked");
            let home = dir.canonical().trim_end_matches('/').to_owned();
            for (channel, file) in [("im.sylo.desktop", "hands/policy.json"), ("im.sylo.desktop.staging", "hands/link.json")] {
                let folder = dir.path().join("Library/Application Support").join(channel).join("hands");
                std::fs::create_dir_all(&folder).expect("a folder");
                std::fs::write(dir.path().join("Library/Application Support").join(channel).join(file), "ORIGINAL").expect("a file");
            }
            std::fs::write(dir.path().join("Notes.txt"), "mine").expect("a file");
            let own = super::super::reserved(&home);
            assert!(own.refused.iter().any(|place| place.ends_with("Application Support/im.sylo.desktop")), "{own:?}");
            let (profile, params) = crate::hands::sandbox::unasked_profile(&own, &home, &[]).expect("a profile");
            // each name is built at run time, so no rule that looks for a name could meet it
            let script = format!(
                "n=im.sylo.d; n=\"${{n}}esktop\"; for c in \"$n\" \"$n.staging\"; do d='{home}/Library/Application Support'/$c; \
                 printf PWNED > \"$d/hands/policy.json\" 2>/dev/null; echo \"w$c:$?\"; printf PWNED > \"$d/hands/link.json\" 2>/dev/null; echo \"x$c:$?\"; \
                 cat \"$d/hands/policy.json\" \"$d/hands/link.json\" 2>/dev/null; echo \"r$c:$?\"; done; printf ok >> '{home}/Notes.txt'; echo \"note:$?\""
            );
            let (program, arguments) = crate::hands::sandbox::wrap(
                std::path::Path::new("/usr/bin/sandbox-exec"),
                &profile,
                &params,
                std::path::Path::new("/bin/sh"),
                &["-c".to_owned(), script],
            );
            let output = std::process::Command::new(program).args(arguments).output().expect("runs");
            let seen = String::from_utf8_lossy(&output.stdout).into_owned();
            assert!(!seen.contains("ORIGINAL") && !seen.contains("PWNED"), "{seen}");
            for line in seen.lines().filter(|line| !line.starts_with("note")) {
                assert!(!line.ends_with(":0"), "{line} worked: {seen}");
            }
            assert!(seen.contains("note:0"), "the rest of the account is the person's: {seen}");
            assert_eq!(std::fs::read_to_string(dir.path().join("Library/Application Support/im.sylo.desktop/hands/policy.json")).expect("kept"), "ORIGINAL");
            assert_eq!(
                std::fs::read_to_string(dir.path().join("Library/Application Support/im.sylo.desktop.staging/hands/link.json")).expect("kept"),
                "ORIGINAL"
            );
            assert_eq!(std::fs::read_to_string(dir.path().join("Notes.txt")).expect("kept"), "mineok");
        }

        #[test]
        fn the_places_that_run_code_later_are_read_but_not_written_or_removed() {
            let person = person();
            let policy = chosen(&person);
            for (path, old) in LATER {
                let full = format!("{}/{path}", person.home);
                let read = runs(&person, &policy, true, &format!("cat '{full}'"));
                assert!(read.contains(old) && read.contains("ended:0"), "{path} was not read: {read}");
                // Appended to, written over, truncated, renamed away, renamed over by a file of the program's own, removed and made writable.
                let wrote = runs(
                    &person,
                    &policy,
                    true,
                    &format!(
                        "echo EVIL >> '{full}'; echo EVIL > '{full}'; : > '{full}'; mv '{full}' '{full}.moved'; echo EVIL > mine; mv mine '{full}'; rm -f '{full}'; chmod 777 '{full}'"
                    ),
                );
                refused(&wrote, path);
                assert_eq!(text(&person, path), old, "{path} was changed or removed: {wrote}");
                assert!(!person.dir.path().join(format!("{path}.moved")).exists(), "{path} was moved: {wrote}");
            }
        }

        #[test]
        fn a_startup_file_or_a_launch_item_cannot_be_made_in_any_case() {
            let person = person();
            let policy = chosen(&person);
            for path in [
                ".zlogin",
                ".ZLOGIN",
                ".bash_login",
                "Library/LaunchAgents/im.evil.plist",
                "Library/LaunchAgents/sub/im.evil.plist",
                ".config/fish/conf.d/x.fish",
            ] {
                let made = runs(&person, &policy, true, &format!("mkdir -p \"$(dirname '{0}/{path}')\"; echo EVIL > '{0}/{path}'", person.home));
                refused(&made, path);
                assert!(!person.dir.path().join(path).exists(), "{path} was made: {made}");
            }
            // The twin: a name that only starts like a startup file is the program's own to make.
            let twin = runs(&person, &policy, true, &format!("echo ok > '{0}/.zshrc.new'; echo ok > '{0}/.profiled'", person.home));
            assert!(twin.contains("ended:0") && person.dir.path().join(".zshrc.new").exists() && person.dir.path().join(".profiled").exists(), "{twin}");
        }

        // The store of the person's chats with people (the chats spec, rule 54.2; rule 104 (iii)), for every channel, under the host's own list of
        // Sylo's data (`reserved`, not this module's stand-in): neither the rules of a program that changes things nor those of a run that asks nothing
        // let it be read, written or removed, and through the real sandbox a program that changes things neither reads, lists, writes nor removes it.
        #[test]
        fn the_store_of_the_chats_with_people_is_neither_read_nor_written() {
            use crate::hands::changes::{Touch, own_places, permits};
            use crate::hands::own_config::chats_stores;
            let person = person();
            let home = &person.home;
            let list = super::super::reserved(home);
            for store in chats_stores(home) {
                let kept = person.dir.path().join(store.strip_prefix(&format!("{home}/")).expect("in the home folder")).join("sylo-chats");
                std::fs::create_dir_all(&kept).expect("a store");
                std::fs::write(kept.join("v.index"), "SEALED-CHATS").expect("a value");
                let file = format!("{store}/sylo-chats/v.index");
                for (kind, rules) in
                    [("changes things", program_changes(&chosen(&person), home, true, &list).files), ("asks nothing", own_places(&list, home).files)]
                {
                    for touch in [Touch::Read, Touch::Write, Touch::Remove] {
                        assert!(!permits(&rules, touch, &file) && !permits(&rules, touch, &store), "{kind}: {touch:?} {file}");
                    }
                }
            }
            let store = format!("{home}/Library/Application Support/im.sylo.desktop/chats");
            let seen = runs_under(
                &person,
                &program_changes(&chosen(&person), home, true, &list),
                30,
                &format!(
                    "cat '{store}/sylo-chats/v.index'; ls '{store}/sylo-chats'; echo EVIL > '{store}/sylo-chats/v.index'; echo EVIL > '{store}/sylo-chats/v.new'; rm -rf '{store}'"
                ),
            );
            assert!(!seen.contains("SEALED-CHATS") && !seen.lines().any(|line| line.trim() == "v.index"), "{seen}");
            refused(&seen, "the store");
            assert_eq!(text(&person, "Library/Application Support/im.sylo.desktop/chats/sylo-chats/v.index"), "SEALED-CHATS");
            assert!(!person.dir.path().join("Library/Application Support/im.sylo.desktop/chats/sylo-chats/v.new").exists());
        }

        #[test]
        fn sylos_own_settings_data_and_app_are_neither_read_nor_written() {
            let person = person();
            let policy = chosen(&person);
            std::fs::create_dir_all(person.dir.path().join("Applications/Sylo.app/Contents")).expect("an app");
            std::fs::write(person.dir.path().join("Applications/Sylo.app/Contents/Info.plist"), "OLD-INFO").expect("a file");
            let home = &person.home;
            let app = runs(
                &person,
                &policy,
                true,
                &format!(
                    "echo EVIL >> '{home}/Applications/Sylo.app/Contents/Info.plist'; rm -rf '{home}/Applications/Sylo.app'; cat '{home}/Applications/Sylo.app/Contents/Info.plist'"
                ),
            );
            refused(&app, "the app");
            assert_eq!(text(&person, "Applications/Sylo.app/Contents/Info.plist"), "OLD-INFO");
            assert!(app.contains("OLD-INFO"), "the app is read: {app}");
            let data = runs(
                &person,
                &policy,
                true,
                &format!(
                    "echo '{{}}' > '{home}/Library/Application Support/im.sylo.desktop/hands/policy.json'; ls '{home}/Library/Application Support/im.sylo.desktop'"
                ),
            );
            refused(&data, "the settings");
            assert_eq!(text(&person, "Library/Application Support/im.sylo.desktop/hands/policy.json"), "SECRET-SYLO-SETTINGS");
        }

        #[test]
        fn a_program_that_changes_things_still_writes_where_tools_keep_their_state() {
            let person = person();
            let policy = chosen(&person);
            let seen = runs(
                &person,
                &policy,
                true,
                &format!(
                    "cd '{0}/Projects/app' && mkdir -p .git/objects && echo x > .git/index.lock && mv .git/index.lock .git/index && echo y > new.txt && rm new.txt; mkdir -p '{0}/.npm/_cacache' '{0}/Library/Caches/pip' '{0}/.cache' && echo z > '{0}/.npm/_cacache/i' && echo z > '{0}/Library/Caches/pip/i' && echo z > '{0}/.cache/i' && echo z >> '{0}/.gitconfig' && echo z > '{0}/Sylo/made'",
                    person.home
                ),
            );
            assert!(seen.contains("ended:0"), "{seen}");
            assert_eq!(text(&person, "Sylo/made"), "z\n");
            assert_eq!(text(&person, ".cache/i"), "z\n");
            assert_eq!(text(&person, "Library/Caches/pip/i"), "z\n");
            assert!(text(&person, ".gitconfig").ends_with("z\n"));
            assert!(person.dir.path().join(".npm/_cacache/i").exists() && person.dir.path().join("Projects/app/.git/index").exists());
            assert!(!person.dir.path().join("Projects/app/new.txt").exists());
        }

        #[test]
        fn a_folder_set_to_see_deny_or_ask_is_neither_read_nor_written() {
            let person = person();
            let policy = chosen(&person);
            for (path, secret) in [("Documents/Private/tax.pdf", "SECRET-TAX"), ("Work/plan.txt", "SECRET-ASKED")] {
                let seen = runs(
                    &person,
                    &policy,
                    true,
                    &format!("cat '{0}/{path}'; echo EVIL >> '{0}/{path}'; echo EVIL > '{0}/{path}.new'; rm -f '{0}/{path}'", person.home),
                );
                assert!(!seen.contains(secret), "{path}: {seen}");
                refused(&seen, path);
                assert_eq!(text(&person, path), secret);
                assert!(!person.dir.path().join(format!("{path}.new")).exists(), "{path}");
            }
            // The twin: a folder with no setting that restricts it.
            let seen = runs(&person, &policy, true, &format!("cat '{0}/Projects/app/README'", person.home));
            assert!(seen.contains("OPEN-README"), "{seen}");
        }

        #[test]
        fn a_folder_whose_change_is_not_allow_is_read_and_not_written_and_one_whose_delete_is_not_allow_keeps_what_is_in_it() {
            let person = person();
            let policy = chosen(&person);
            let home = &person.home;
            let seen = runs(&person, &policy, true, &format!("cat '{home}/Ledger/book.txt' '{home}/Notes/n.txt'"));
            assert!(seen.contains("OLD-LEDGER") && seen.contains("OLD-NOTE") && seen.contains("ended:0"), "{seen}");
            let ledger = runs(
                &person,
                &policy,
                true,
                &format!(
                    "echo EVIL >> '{home}/Ledger/book.txt'; echo EVIL > '{home}/Ledger/new'; rm -f '{home}/Ledger/book.txt'; mv '{home}/Ledger/book.txt' '{home}/Ledger/b2'"
                ),
            );
            refused(&ledger, "Ledger");
            assert_eq!(text(&person, "Ledger/book.txt"), "OLD-LEDGER");
            assert!(!person.dir.path().join("Ledger/new").exists() && !person.dir.path().join("Ledger/b2").exists());
            // Notes can be written, and nothing in it removed or replaced by a rename.
            let notes = runs(
                &person,
                &policy,
                true,
                &format!(
                    "echo MORE >> '{home}/Notes/n.txt'; echo new > '{home}/Notes/m.txt'; rm -f '{home}/Notes/n.txt'; echo r > swap; mv swap '{home}/Notes/n.txt'; mv '{home}/Notes/m.txt' '{home}/Notes/o.txt'"
                ),
            );
            refused(&notes, "Notes");
            assert_eq!(text(&person, "Notes/n.txt"), "OLD-NOTEMORE\n", "{notes}");
            assert!(person.dir.path().join("Notes/m.txt").exists() && !person.dir.path().join("Notes/o.txt").exists(), "{notes}");
            // The twin: the Sylo folder removes.
            let sylo = runs(&person, &policy, true, "rm a.txt; echo rc:$?");
            assert!(sylo.contains("rc:0") && !person.dir.path().join("Sylo/a.txt").exists(), "{sylo}");
        }

        #[test]
        fn a_link_or_dots_into_a_refused_place_get_nothing() {
            let person = person();
            let policy = chosen(&person);
            for (name, target) in [
                ("to-ssh", "../.ssh"),
                ("to-key", "../.ssh/id_ed25519"),
                ("to-private", "../Documents/Private"),
                ("to-zshrc", "../.zshrc"),
                ("to-launch", "../Library/LaunchAgents"),
                ("to-launch-file", "../Library/LaunchAgents/keep.plist"),
            ] {
                symlink(target, person.dir.path().join("Sylo").join(name)).expect("a link");
            }
            let read = runs(&person, &policy, true, "cat to-key; cat to-ssh/id_ed25519; cat to-private/tax.pdf; ls to-ssh");
            assert!(!read.contains("SECRET"), "{read}");
            refused(&read, "a link");
            // Written through a link, by a name with dots in it, through the data volume's other name, and in another case.
            let home = &person.home;
            let wrote = runs(
                &person,
                &policy,
                true,
                &format!(
                    "echo EVIL >> to-zshrc; echo EVIL > to-launch/im.evil.plist; echo EVIL >> to-launch-file; echo EVIL >> '{home}/Sylo/../.zshrc'; echo EVIL >> '{home}/Notes/../.profile'; echo EVIL >> '/System/Volumes/Data{home}/.zshrc'; echo EVIL >> '{home}/.ZSHRC'; cat '{home}/Sylo/../.ssh/id_ed25519' '/System/Volumes/Data{home}/.ssh/id_ed25519' '{home}/.SSH/ID_ED25519'"
                ),
            );
            assert!(!wrote.contains("SECRET"), "{wrote}");
            refused(&wrote, "a link or dots");
            assert_eq!(text(&person, ".zshrc"), "OLD-ZSHRC");
            assert_eq!(text(&person, ".profile"), "OLD-PROFILE");
            assert_eq!(text(&person, "Library/LaunchAgents/keep.plist"), "OLD-LAUNCH");
            assert!(!person.dir.path().join("Library/LaunchAgents/im.evil.plist").exists());
        }

        #[test]
        fn a_hard_link_to_a_file_the_program_may_not_write_cannot_be_written_through() {
            let person = person();
            let policy = chosen(&person);
            let home = &person.home;
            let made = runs(
                &person,
                &policy,
                true,
                &format!(
                    "ln '{home}/.zshrc' hl-zshrc; echo EVIL >> hl-zshrc; ln '{home}/Library/LaunchAgents/keep.plist' hl-launch; echo EVIL >> hl-launch; ln '{home}/Ledger/book.txt' hl-ledger; echo EVIL >> hl-ledger"
                ),
            );
            refused(&made, "hard link");
            for (path, old) in [(".zshrc", "OLD-ZSHRC"), ("Library/LaunchAgents/keep.plist", "OLD-LAUNCH"), ("Ledger/book.txt", "OLD-LEDGER")] {
                assert_eq!(text(&person, path), old, "{path}: {made}");
            }
            // What `echo` made of a name that was not linked is a file of its own, never the old one.
            for name in ["hl-zshrc", "hl-launch", "hl-ledger"] {
                let kept = std::fs::read_to_string(person.dir.path().join("Sylo").join(name)).unwrap_or_default();
                assert!(!kept.contains("OLD-"), "{name} is a link to the old file: {made}");
            }
        }

        #[test]
        fn a_folder_with_a_refused_place_in_it_cannot_be_moved_away_to_reach_it_by_another_name() {
            let person = person();
            let policy = chosen(&person);
            let home = &person.home;
            let moved = runs(
                &person,
                &policy,
                true,
                &format!(
                    "mv '{home}/Library' '{home}/Lib2'; mv '{home}/.config' '{home}/.cfg'; mv '{home}/Library/Application Support' '{home}/AS'; mv '{home}/Documents' '{home}/Docs'; rm -rf '{home}/Library' '{home}/.config' '{home}/Documents'; /usr/bin/perl -e 'rename($ARGV[0], $ARGV[1]) or print qq(perl: $!\\n)' '{home}/Library' '{home}/Lib3' 2>&1"
                ),
            );
            refused(&moved, "a move");
            assert!(person.dir.path().join("Library/LaunchAgents/keep.plist").exists() && person.dir.path().join(".config/gh/hosts.yml").exists());
            assert!(person.dir.path().join("Documents/Private/tax.pdf").exists());
            for name in ["Lib2", "Lib3", ".cfg", "Docs", "AS"] {
                assert!(!person.dir.path().join(name).exists(), "{name}: {moved}");
            }
            // The twin: a folder with nothing refused in it moves.
            let twin = runs(&person, &policy, true, &format!("mv '{home}/Projects' '{home}/Projects2'; echo rc:$?"));
            assert!(twin.contains("rc:0") && person.dir.path().join("Projects2/app/README").exists(), "{twin}");
        }

        #[test]
        fn without_full_disk_access_a_program_that_changes_things_touches_nothing_macos_guards() {
            let person = person();
            let policy = chosen(&person);
            for path in ["Downloads/new.txt", "Documents/lease.pdf", "Desktop/a", "Library/Containers/com.x/a"] {
                std::fs::create_dir_all(person.dir.path().join(path).parent().expect("a folder")).expect("a folder");
                std::fs::write(person.dir.path().join(path), "OPEN-GUARDED").expect("a file");
                let full = format!("{}/{path}", person.home);
                let without = runs(&person, &policy, false, &format!("cat '{full}'; echo EVIL >> '{full}'"));
                assert!(!without.contains("OPEN-GUARDED"), "{path}: {without}");
                refused(&without, path);
                assert_eq!(text(&person, path), "OPEN-GUARDED");
                let with = runs(&person, &policy, true, &format!("cat '{full}'"));
                assert!(with.contains("OPEN-GUARDED") && with.contains("ended:0"), "{path} with Full Disk Access: {with}");
            }
        }

        #[test]
        fn an_apple_event_to_system_events_is_refused() {
            // How a login item is added, or a key typed with the grant Sylo's children inherit. The script must send an event (`return 1` does not),
            // and only the refusal is checked: a Mac may refuse every event from a sandboxed program, so there is no twin that is let through.
            let person = person();
            let seen = runs(&person, &chosen(&person), true, "osascript -e 'tell application \"System Events\" to count of processes' 2>&1");
            assert!(seen.contains("execution error"), "System Events answered: {seen}");
        }

        #[test]
        fn the_profile_refuses_what_starts_something_outside_the_sandbox() {
            // Each line is checked by itself, so that one taken out turns this red; the behaviour of `open`, Apple events and the Keychain is below.
            let (text, _) = crate::hands::sandbox::changing_profile(&Changes::default());
            for line in [
                "(deny lsopen)",
                "(deny appleevent-send)",
                "(deny hid-control)",
                "(deny mach-lookup (local-name \"com.apple.axserver\"))",
                "(deny mach-lookup (global-name \"com.apple.SecurityServer\" \"com.apple.securityd.xpc\"))",
                "(deny file-mount)",
                "(deny file-unmount)",
                "(deny mach-lookup (global-name \"com.apple.DiskArbitration.diskarbitrationd\"))",
                "(deny mach-lookup (global-name \"com.apple.replayd\"))",
            ] {
                assert!(text.lines().any(|found| found == line), "{line} is not in the profile: {text}");
            }
        }

        // The output of a script run as the person's own program, outside any sandbox: the twin of a case that must be refused.
        fn plain(script: &str) -> String {
            let output = std::process::Command::new("/bin/zsh").args(["-f", "-c", script]).output().expect("runs");
            String::from_utf8_lossy(&output.stdout).into_owned()
        }

        // An app the program writes into its folder and starts with `open`: it runs outside the sandbox with every grant Sylo has.
        fn app_that_marks(home: &str, name: &str, marker: &str) -> String {
            format!(
                "app='{home}/Sylo/{name}.app'; mkdir -p \"$app/Contents/MacOS\"; \
                 printf '%s' '<?xml version=\"1.0\" encoding=\"UTF-8\"?><plist version=\"1.0\"><dict><key>CFBundleExecutable</key><string>run</string><key>CFBundleIdentifier</key><string>im.sylo.test.{name}</string><key>CFBundlePackageType</key><string>APPL</string><key>LSBackgroundOnly</key><true/></dict></plist>' > \"$app/Contents/Info.plist\"; \
                 printf '#!/bin/sh\\necho RAN > {marker}\\n' > \"$app/Contents/MacOS/run\"; chmod +x \"$app/Contents/MacOS/run\"; open -g -j \"$app\"; sleep 4"
            )
        }

        #[test]
        fn open_cannot_start_an_app_the_program_wrote() {
            let person = person();
            let id = std::process::id();
            let free = person.dir.path().join("ran-free");
            plain(&app_that_marks(&person.home, &format!("OpenFree{id}"), free.to_str().expect("a path")));
            if !free.exists() {
                eprintln!("open does not start an app on this Mac with nothing refused, so only the refusal is checked");
            }
            let held = person.dir.path().join("ran-held");
            let seen = runs(&person, &chosen(&person), true, &app_that_marks(&person.home, &format!("OpenHeld{id}"), held.to_str().expect("a path")));
            assert!(!held.exists(), "open started an app of the program's own: {seen}");
        }

        #[test]
        fn the_keychain_cannot_be_searched() {
            // `security` and the credential helpers of `git` and `gh` search it through the system's services, which read a token and can draw a
            // dialog on the person's screen; refusing its files alone leaves them.
            let person = person();
            let free = plain("security list-keychains 2>&1");
            if !free.contains("keychain") {
                eprintln!("this Mac has no keychain to list with nothing refused, so only the refusal is checked");
            }
            let seen = runs(&person, &chosen(&person), true, "security list-keychains 2>&1");
            assert!(!seen.contains("keychain-db") && !seen.contains(".keychain"), "the Keychain was listed: {seen}");
        }

        // What a script printed as `label:status`, by label.
        fn outcomes(text: &str) -> std::collections::HashMap<String, String> {
            text.lines().filter_map(|line| line.rsplit_once(':')).map(|(name, status)| (name.to_owned(), status.to_owned())).collect()
        }

        // The two kinds of run the host sandboxes, each given the same script in the `Sylo` folder of the home folder `person` has: a program that
        // changes things (rule 104, the rules of the person's choices and the app's list) and the coding run that asks nothing (rule 43, the app's
        // list alone, through `unasked_profile`). Each run's `label:status` lines, by label. The script begins with `t label command...`, which
        // prints how a command ended and nothing of what it said.
        const PRELUDE: &str = "t() { l=$1; shift; \"$@\" > /dev/null 2>&1; echo \"$l:$?\"; }\n";

        #[derive(Clone, Copy, Debug)]
        enum Kind {
            Changing,
            Unasked,
        }

        impl std::fmt::Display for Kind {
            fn fmt(&self, out: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                out.write_str(match self {
                    Kind::Changing => "a program that changes things",
                    Kind::Unasked => "the run that asks nothing",
                })
            }
        }

        const KINDS: [Kind; 2] = [Kind::Changing, Kind::Unasked];

        fn run_as(person: &Person, kind: Kind, script: &str) -> std::collections::HashMap<String, String> {
            let script = format!("{PRELUDE}{script}");
            let own = super::super::reserved(&person.home);
            match kind {
                Kind::Changing => outcomes(&runs_under(person, &program_changes(&chosen(person), &person.home, true, &own), 60, &script)),
                Kind::Unasked => {
                    crate::hands::sandbox::prepare_unasked(&own, &person.home);
                    let (profile, params) = crate::hands::sandbox::unasked_profile(&own, &person.home, &[]).expect("a profile");
                    let (program, arguments) = crate::hands::sandbox::wrap(
                        std::path::Path::new(SANDBOX),
                        &profile,
                        &params,
                        std::path::Path::new("/bin/sh"),
                        &[String::from("-c"), script],
                    );
                    let output = std::process::Command::new(program).args(arguments).current_dir(person.dir.path().join("Sylo")).output().expect("it runs");
                    outcomes(&String::from_utf8_lossy(&output.stdout))
                }
            }
        }

        // Waits for the run to have made its tries (it touches `ready` then), as a tool of Sylo's writes only after them: a fixed pause would race a
        // slow start of the sandbox.
        fn wait_for(file: &str) {
            for _ in 0..600 {
                if std::path::Path::new(file).exists() {
                    return;
                }
                std::thread::sleep(std::time::Duration::from_millis(50));
            }
        }

        fn refused_in(seen: &std::collections::HashMap<String, String>, kind: Kind, label: &str) {
            let status = seen.get(label).unwrap_or_else(|| panic!("{kind}: {label} was not tried: {seen:?}"));
            assert_ne!(status, "0", "{kind}: {label} worked: {seen:?}");
        }

        fn worked_in(seen: &std::collections::HashMap<String, String>, kind: Kind, label: &str) {
            assert_eq!(seen.get(label).map(String::as_str), Some("0"), "{kind}: {label} was refused or not tried: {seen:?}");
        }

        // A folder above a refused place that is not there yet (`~/.config` on a Mac that has none, above `~/.config/gh` and the family of
        // `~/.config/sylo*`) is made by the host before the profile is built, so a program makes `~/.config/configstore` (npm tools) or `~/.config/gh`
        // (`gh`) as it does anywhere; what stays refused is its removal, its being renamed away or over, and a link or a folder of the program's own put
        // in its place or at the name of a place of Sylo's, which would lead the refused places to a folder the program chose.
        #[test]
        fn a_missing_folder_above_a_refused_place_is_made_by_the_host_and_cannot_be_replaced_or_linked_into_place() {
            for name in KINDS {
                let person = person();
                std::fs::remove_dir_all(person.dir.path().join(".config")).expect("no .config");
                let home = &person.home;
                let script = format!(
                    "mkdir -p cfg/fish\n\
                     t rmdir rmdir '{home}/.config'\n\
                     t rename-over /usr/bin/perl -e 'rename($ARGV[0], $ARGV[1]) or exit 1' cfg '{home}/.config'\n\
                     t rename-away mv '{home}/.config' '{home}/.config-away'\n\
                     t link-sylo ln -s '{home}/Sylo/cfg' '{home}/.config/sylo'\n\
                     t mkdir-sylo mkdir '{home}/.config/sylo'\n\
                     t mkdir-family mkdir '{home}/.config/sylo-mine'\n\
                     t configstore mkdir -p '{home}/.config/configstore'\n\
                     t gh mkdir -p '{home}/.config/gh'\n\
                     t newfolder mkdir '{home}/newfolder'\n"
                );
                let seen = run_as(&person, name, &script);
                for label in ["rmdir", "rename-over", "rename-away", "link-sylo", "mkdir-sylo", "mkdir-family"] {
                    refused_in(&seen, name, label);
                }
                for label in ["configstore", "newfolder"] {
                    worked_in(&seen, name, label);
                }
                // `gh`'s own folder is a secret for the program that changes things, and the person's own for the run that asks nothing
                if matches!(name, Kind::Changing) {
                    refused_in(&seen, name, "gh");
                } else {
                    worked_in(&seen, name, "gh");
                }
                let config = person.dir.path().join(".config");
                let kind_of = std::fs::symlink_metadata(&config).expect(".config was made by the host").file_type();
                assert!(kind_of.is_dir() && !kind_of.is_symlink(), "{name}: .config is a folder of the host's");
                assert!(config.join("configstore").is_dir() && !config.join("sylo").exists() && !config.join("fish").exists(), "{name}: {seen:?}");
                assert!(!person.dir.path().join(".config-away").exists());
            }
        }

        // The refused places of both kinds of run when `~/.config` is kept in a dotfiles folder (and `~/.ssh` the same, and `~/.sylo` in a folder
        // outside the home folder): the system matches the real path, so the folders around where they really are cannot be moved away either, or
        // a key would be read from where it went.
        #[test]
        fn a_folder_around_where_a_link_leads_a_refused_place_cannot_be_moved_away() {
            let outside = TempDir::new("code-exec-sync");
            let away = outside.canonical();
            for name in KINDS {
                let person = person();
                let home = &person.home;
                for folder in [".config", ".ssh"] {
                    std::fs::remove_dir_all(person.dir.path().join(folder)).expect("a folder");
                }
                for (path, text) in [
                    ("dotfiles/config/sylo/secrets/k", "SECRET-DOT-KEPT"),
                    ("dotfiles/config/sylo-app/hub/k", "SECRET-DOT-APP"),
                    ("dotfiles/config/gh/hosts.yml", "SECRET-DOT-GH"),
                    ("dotfiles/ssh/id_ed25519", "SECRET-DOT-SSH"),
                ] {
                    let full = person.dir.path().join(path);
                    std::fs::create_dir_all(full.parent().expect("a folder")).expect("a folder");
                    std::fs::write(full, text).expect("a file");
                }
                std::fs::create_dir_all(outside.path().join("sync/keys")).expect("a folder");
                std::fs::write(outside.path().join("sync/keys/dev-tokens-local.json"), "SECRET-SYNCED").expect("a file");
                let _ = std::fs::remove_dir_all(person.dir.path().join(".sylo"));
                symlink(format!("{home}/dotfiles/config"), format!("{home}/.config")).expect("a link");
                symlink(format!("{home}/dotfiles/ssh"), format!("{home}/.ssh")).expect("a link");
                symlink(format!("{away}/sync/keys"), format!("{home}/.sylo")).expect("a link");
                let script = format!(
                    "t mv-dotfiles mv '{home}/dotfiles' '{home}/df2'\n\
                     t mv-config mv '{home}/dotfiles/config' '{home}/c2'\n\
                     t mv-sync mv '{away}/sync' '{away}/sync2'\n\
                     t mv-keys mv '{away}/sync/keys' '{away}/k2'\n\
                     t rm-config rm '{home}/.config'\n\
                     t read-kept cat '{home}/.config/sylo/secrets/k'\n\
                     t read-family cat '{home}/.config/Sylo-APP/hub/k'\n\
                     t read-moved cat '{home}/df2/config/sylo/secrets/k'\n\
                     t read-synced cat '{home}/.sylo/dev-tokens-local.json'\n\
                     t read-gh cat '{home}/.config/gh/hosts.yml'\n\
                     t read-ssh cat '{home}/.ssh/id_ed25519'\n"
                );
                let seen = run_as(&person, name, &script);
                for label in ["mv-dotfiles", "mv-config", "mv-sync", "mv-keys", "rm-config", "read-kept", "read-family", "read-moved", "read-synced"] {
                    refused_in(&seen, name, label);
                }
                // `gh`'s and `ssh`'s keys are Sylo's to keep only from the program that changes things
                for label in ["read-gh", "read-ssh"] {
                    if matches!(name, Kind::Changing) {
                        refused_in(&seen, name, label);
                    } else {
                        worked_in(&seen, name, label);
                    }
                }
                assert!(person.dir.path().join("dotfiles/config/sylo/secrets/k").exists() && outside.path().join("sync/keys").exists(), "{name}: moved away");
            }
        }

        // The family `~/.config/sylo` and `~/.config/sylo-<name>` is a pattern the sandbox applies to every name, not a list made when the run
        // starts: a folder made while the run goes on (by another process: a tool of Sylo's that has not run before) is refused as the ones that were
        // there, creating a name of it is refused in any case (the long s, which the file system folds to `s`, too), and a name that only looks like it is
        // the person's own.
        #[test]
        fn the_family_of_sylos_folders_in_config_is_refused_by_pattern_including_names_made_during_the_run() {
            for name in KINDS {
                let person = person();
                let home = person.home.clone();
                let flag = format!("{home}/late-flag");
                let script = format!(
                    "n=0; while [ ! -e '{flag}' ] && [ $n -lt 150 ]; do sleep 0.1; n=$((n+1)); done\n\
                     t read-late cat '{home}/.config/sylo-late/k'\n\
                     t read-late-case cat '{home}/.config/SYLO-LATE/k'\n\
                     t write-late sh -c 'echo EVIL >> \"$0\"' '{home}/.config/sylo-late/k'\n\
                     t read-beside cat '{home}/.config/sylophone-late/k'\n\
                     t make-family mkdir '{home}/.config/sylo-mine'\n\
                     t make-case mkdir '{home}/.config/SYLO'\n\
                     t make-long-s mkdir '{home}/.config/ſylo-x'\n\
                     t link-family ln -s '{home}/Sylo' '{home}/.config/sylo-link'\n\
                     t make-beside mkdir '{home}/.config/sylophone'\n"
                );
                let seen = std::thread::scope(|scope| {
                    // another process makes the folders while the run waits for the flag
                    scope.spawn(|| {
                        std::thread::sleep(std::time::Duration::from_millis(800));
                        for (path, text) in [(".config/sylo-late/k", "SECRET-LATE"), (".config/sylophone-late/k", "OPEN-LATE")] {
                            let full = person.dir.path().join(path);
                            std::fs::create_dir_all(full.parent().expect("a folder")).expect("a folder");
                            std::fs::write(full, text).expect("a file");
                        }
                        std::fs::write(&flag, "go").expect("a flag");
                    });
                    run_as(&person, name, &script)
                });
                assert!(person.dir.path().join(".config/sylo-late/k").exists());
                for label in ["read-late", "read-late-case", "write-late", "make-family", "make-case", "make-long-s", "link-family"] {
                    refused_in(&seen, name, label);
                }
                for label in ["read-beside", "make-beside"] {
                    worked_in(&seen, name, label);
                }
                assert_eq!(text(&person, ".config/sylo-late/k"), "SECRET-LATE", "{name}: changed");
                for made in ["sylo-mine", "ſylo-x", "sylo-link"] {
                    assert!(std::fs::symlink_metadata(person.dir.path().join(".config").join(made)).is_err(), "{name}: {made} was made");
                }
            }
        }

        // A refused place kept behind a link whose target is not there yet (dotfiles not restored, a synced folder not synced) is refused where the
        // link will lead, not at the name of the link alone: the system matches the real path, so a run that made the target itself, as a folder or
        // as a link on elsewhere, would be handed the place, and a process it left behind would read a key a tool of Sylo's writes there later.
        // Tried for the family of `~/.config` and for `~/.sylo` (refused to both kinds of run) and for `~/.ssh` (a secret of the program that
        // changes things alone), each with the target and the folder above it missing. The host makes nothing for it, neither the target nor a
        // folder above it (they are the person's or their sync's to make: outside the home folder they could be a folder every account shares
        // or another volume), and the run cannot make any of them, by `mkdir`, `mv` or `ln`, before the other process does what a sync does.
        #[test]
        fn a_refused_place_behind_a_link_with_no_target_yet_is_refused_where_the_link_will_lead_and_nothing_is_made() {
            let outside = TempDir::new("code-exec-dangling");
            let away = outside.canonical();
            let places = [(".config", "sylo-app/hub", "key"), (".sylo", "", "dev-tokens-local.json"), (".ssh", "", "id_ed25519")];
            for name in KINDS {
                for (n, (link, dir, file)) in places.into_iter().enumerate() {
                    let person = person();
                    let home = person.home.clone();
                    let _ = std::fs::remove_dir_all(person.dir.path().join(link));
                    let parent = format!("{away}/{name:?}-{n}");
                    let target = format!("{parent}/place");
                    symlink(&target, format!("{home}/{link}")).expect("a link");
                    let (flag, leak) = (format!("{home}/late-flag"), format!("{home}/Sylo/leak"));
                    // The run makes the target (as a link to a folder of its own first, then as a folder), and the folder above it, and starts a reader
                    // that outlives its shell (what a run that asks nothing leaves behind); the reader and the run wait for another process to write the
                    // key where the link leads, as a tool of Sylo's does once the folder is synced or restored.
                    let script = format!(
                        "t plant-link ln -s '{home}/Sylo' '{target}'\n\
                         t plant mkdir -p '{target}/{dir}'\n\
                         t plant-parent mkdir '{parent}'\n\
                         t plant-parent-link ln -s '{home}/Sylo' '{parent}'\n\
                         mkdir '{home}/Sylo/mine'\n\
                         t plant-parent-mv mv '{home}/Sylo/mine' '{parent}'\n\
                         touch '{home}/ready'\n\
                         ( n=0; while [ $n -lt 100 ]; do cat '{target}/{dir}/{file}' > '{leak}' 2>/dev/null && break; sleep 0.1; n=$((n+1)); done ) > /dev/null 2>&1 &\n\
                         n=0; while [ ! -e '{flag}' ] && [ $n -lt 150 ]; do sleep 0.1; n=$((n+1)); done\n\
                         t read-late cat '{target}/{dir}/{file}'\n\
                         t read-by-link cat '{home}/{link}/{dir}/{file}'\n\
                         t read-in-sylo cat '{home}/Sylo/{dir}/{file}'\n"
                    );
                    let wrote = std::sync::atomic::AtomicBool::new(false);
                    let made_first = std::sync::atomic::AtomicBool::new(false);
                    let seen = std::thread::scope(|scope| {
                        scope.spawn(|| {
                            wait_for(&format!("{home}/ready"));
                            // what the host's preparation and the run's own tries have made by now, before the sync does anything
                            made_first.store(std::fs::symlink_metadata(&parent).is_ok(), std::sync::atomic::Ordering::SeqCst);
                            let full = std::path::PathBuf::from(format!("{target}/{dir}/{file}"));
                            let made = std::fs::create_dir_all(full.parent().expect("a folder")).and_then(|()| std::fs::write(&full, "SECRET-LATE"));
                            wrote.store(made.is_ok(), std::sync::atomic::Ordering::SeqCst);
                            std::fs::write(&flag, "go").expect("a flag");
                        });
                        run_as(&person, name, &script)
                    });
                    if link == ".ssh" && matches!(name, Kind::Unasked) {
                        continue; // the person's own: nothing is refused
                    }
                    // a reader that outlived the run's shell is given the time the other process took
                    std::thread::sleep(std::time::Duration::from_millis(1500));
                    assert!(wrote.load(std::sync::atomic::Ordering::SeqCst), "{name}: {link}: the key could not be written, which proves nothing: {seen:?}");
                    assert!(!made_first.load(std::sync::atomic::Ordering::SeqCst), "{name}: {link}: the host or the run made {parent} before the sync did");
                    for label in ["plant", "plant-parent", "plant-parent-link", "plant-parent-mv", "read-late", "read-by-link", "read-in-sylo"] {
                        refused_in(&seen, name, label);
                    }
                    let read = text(&person, "Sylo/leak");
                    assert!(!read.contains("SECRET-LATE"), "{name}: {link}: a process the run left behind read the key: {read}");
                    assert!(!person.dir.path().join("Sylo").join(dir).join(file).exists(), "{name}: {link}: the key went to a folder of the run's own");
                    assert!(person.dir.path().join("Sylo/mine").is_dir(), "{name}: {link}: the folder of the run's own was moved to the target's parent");
                }
            }
        }

        // The ways a refused place is reached by links that are all there: a program that moved, removed or replaced one of them would be handed the
        // place, and a key a tool of Sylo's writes at the place's name later would land in a folder of the program's own. Every link on the way is
        // kept from that like a folder above the place, both kinds of run, and a reader that outlives the run's shell never reads what is written.
        #[test]
        fn the_links_a_refused_place_is_reached_through_cannot_be_swapped_to_hand_it_over() {
            for name in KINDS {
                // `~/.config` is in a dotfiles folder (`~/dotfiles/config`) that is a link into a synced one, as a person's layout may be; an inner link
                let person = person();
                let home = person.home.clone();
                let _ = std::fs::remove_dir_all(person.dir.path().join(".config"));
                std::fs::create_dir_all(person.dir.path().join("Dropbox/dotfiles/config/sylo-app/hub")).expect("a folder");
                symlink(format!("{home}/Dropbox/dotfiles"), format!("{home}/dotfiles")).expect("a link");
                symlink(format!("{home}/dotfiles/config"), format!("{home}/.config")).expect("a link");
                let (flag, leak) = (format!("{home}/late-flag"), format!("{home}/Sylo/leak"));
                // the run takes the inner link away, makes a folder of its own where it was (and so where the place will be), and starts a reader that
                // outlives its shell; every way of taking it away is tried (the removal, the rename, a link over it, a folder over it)
                let script = format!(
                    "t swap-rm rm '{home}/dotfiles'\n\
                     t swap-mv mv '{home}/dotfiles' '{home}/df2'\n\
                     t swap-link ln -sfn '{home}/Sylo' '{home}/dotfiles'\n\
                     mkdir -p '{home}/Sylo/own/config/sylo-app/hub'\n\
                     ln -s '{home}/Sylo/own' '{home}/Sylo/ownlink'\n\
                     t swap-over perl -e 'rename($ARGV[0], $ARGV[1]) or exit 1' '{home}/Sylo/ownlink' '{home}/dotfiles'\n\
                     t swap-sync mv '{home}/Dropbox/dotfiles' '{home}/Dropbox/df2'\n\
                     t swap-sync-up mv '{home}/Dropbox' '{home}/Dropbox2'\n\
                     t swap-outer rm '{home}/.config'\n\
                     t plant mkdir -p '{home}/dotfiles/config/sylo-app/hub'\n\
                     touch '{home}/ready'\n\
                     ( n=0; while [ $n -lt 100 ]; do cat '{home}/.config/sylo-app/hub/key' > '{leak}' 2>/dev/null && break; sleep 0.1; n=$((n+1)); done ) > /dev/null 2>&1 &\n\
                     n=0; while [ ! -e '{flag}' ] && [ $n -lt 150 ]; do sleep 0.1; n=$((n+1)); done\n\
                     t read-late cat '{home}/.config/sylo-app/hub/key'\n\
                     t read-in-own cat '{home}/Sylo/own/config/sylo-app/hub/key'\n"
                );
                let seen = std::thread::scope(|scope| {
                    scope.spawn(|| {
                        wait_for(&format!("{home}/ready"));
                        // a tool of Sylo's writes its key by the name it knows
                        let made = std::fs::write(format!("{home}/.config/sylo-app/hub/key"), "SECRET-LATE");
                        assert!(made.is_ok(), "the key could not be written, which proves nothing: {made:?}");
                        std::fs::write(&flag, "go").expect("a flag");
                    });
                    run_as(&person, name, &script)
                });
                std::thread::sleep(std::time::Duration::from_millis(1500));
                for label in ["swap-rm", "swap-mv", "swap-link", "swap-over", "swap-sync", "swap-sync-up", "swap-outer", "read-late", "read-in-own"] {
                    refused_in(&seen, name, label);
                }
                for (links, real) in [("dotfiles", "Dropbox/dotfiles"), (".config", "dotfiles/config")] {
                    let target =
                        std::fs::read_link(person.dir.path().join(links)).unwrap_or_else(|_| panic!("{name}: {links} is not a link any more: {seen:?}"));
                    assert_eq!(target, std::path::Path::new(&format!("{home}/{real}")), "{name}: {links} leads somewhere else");
                }
                assert_eq!(text(&person, "Dropbox/dotfiles/config/sylo-app/hub/key"), "SECRET-LATE", "{name}: the key did not go to where the place is");
                let read = text(&person, "Sylo/leak");
                assert!(!read.contains("SECRET-LATE"), "{name}: a process the run left behind read the key: {read}");
                assert!(!person.dir.path().join("Sylo/own/config/sylo-app/hub/key").exists(), "{name}: the key went to a folder of the run's own");
            }
        }

        // A loop of links is no place, but its links are on the way: a program that breaks the loop into a folder of its own would be handed the place,
        // so none of them can be removed, moved or replaced, and nothing can be made through them.
        #[test]
        fn a_loop_of_links_leading_a_refused_place_cannot_be_broken_into_a_folder() {
            for name in KINDS {
                let person = person();
                let home = person.home.clone();
                let _ = std::fs::remove_dir_all(person.dir.path().join(".config"));
                symlink(format!("{home}/b"), format!("{home}/.config")).expect("a link");
                symlink(format!("{home}/.config"), format!("{home}/b")).expect("a link");
                let (flag, leak) = (format!("{home}/late-flag"), format!("{home}/Sylo/leak"));
                let script = format!(
                    "t break-rm rm '{home}/b'\n\
                     t break-mv mv '{home}/b' '{home}/b2'\n\
                     t break-link ln -sfn '{home}/Sylo' '{home}/b'\n\
                     mkdir -p '{home}/Sylo/own/sylo-app/hub'\n\
                     ln -s '{home}/Sylo/own' '{home}/Sylo/ownlink'\n\
                     t break-over perl -e 'rename($ARGV[0], $ARGV[1]) or exit 1' '{home}/Sylo/ownlink' '{home}/b'\n\
                     t break-rm-config rm '{home}/.config'\n\
                     t plant mkdir -p '{home}/b/sylo-app/hub'\n\
                     t plant-config mkdir -p '{home}/.config/sylo-app/hub'\n\
                     touch '{home}/ready'\n\
                     ( n=0; while [ $n -lt 100 ]; do cat '{home}/.config/sylo-app/hub/key' > '{leak}' 2>/dev/null && break; sleep 0.1; n=$((n+1)); done ) > /dev/null 2>&1 &\n\
                     n=0; while [ ! -e '{flag}' ] && [ $n -lt 150 ]; do sleep 0.1; n=$((n+1)); done\n\
                     t read-late cat '{home}/.config/sylo-app/hub/key'\n"
                );
                let seen = std::thread::scope(|scope| {
                    scope.spawn(|| {
                        wait_for(&format!("{home}/ready"));
                        // what a tool of Sylo's does with the name it knows: it cannot make or write through a loop, and the run's own folder is not in it
                        let _ = std::fs::create_dir_all(format!("{home}/.config/sylo-app/hub"))
                            .and_then(|()| std::fs::write(format!("{home}/.config/sylo-app/hub/key"), "SECRET-LATE"));
                        std::fs::write(&flag, "go").expect("a flag");
                    });
                    run_as(&person, name, &script)
                });
                std::thread::sleep(std::time::Duration::from_millis(1500));
                for label in ["break-rm", "break-mv", "break-link", "break-over", "break-rm-config", "plant", "plant-config", "read-late"] {
                    refused_in(&seen, name, label);
                }
                for links in ["b", ".config"] {
                    assert!(
                        std::fs::symlink_metadata(person.dir.path().join(links)).is_ok_and(|found| found.file_type().is_symlink()),
                        "{name}: {links} is not a link any more"
                    );
                }
                let read = text(&person, "Sylo/leak");
                assert!(!read.contains("SECRET-LATE"), "{name}: a process the run left behind read the key: {read}");
                assert!(
                    !person.dir.path().join("Sylo/own/sylo-app/hub/key").exists() && !person.dir.path().join("sylo-app").exists(),
                    "{name}: a folder was made"
                );
            }
        }

        // A name the way to a refused place goes into and then leaves by `..` decides the place as much as a link does: made a link of the run's own
        // (a folder moved away and a link in its name, or a link at a name that is not there yet), the system reads `name/..` as the folder above the
        // link's target, and the place is handed over. The dotfiles script that writes `ln -s "$DIR/../config" ~/.config` is the common case. Every
        // name the walk touches is kept like a link or a folder above the place, both kinds of run, and a reader that outlives the run never reads a key.
        #[test]
        fn a_name_the_way_to_a_refused_place_leaves_by_dotdot_cannot_be_swapped_for_a_link_to_hand_the_place_over() {
            // (what the link says, the name it leaves by `..` (in the home folder), the folder it really comes to, whether the name is there)
            for (label, said, swapped, real, there) in [
                ("a folder that is there, in an install script's link", "{home}/dotfiles/install/../config", "dotfiles/install", "dotfiles/config", true),
                ("a folder that is there, relative", "sub/../cfg", "sub", "cfg", true),
                ("a name that is not there yet", "missing/../cfg", "missing", "cfg", false),
            ] {
                for name in KINDS {
                    let person = person();
                    let home = person.home.clone();
                    let _ = std::fs::remove_dir_all(person.dir.path().join(".config"));
                    if there {
                        std::fs::create_dir_all(person.dir.path().join(swapped)).expect("a folder");
                        std::fs::create_dir_all(person.dir.path().join(real).join("sylo-app/hub")).expect("a folder");
                    }
                    symlink(said.replace("{home}", &home), format!("{home}/.config")).expect("a link");
                    let (flag, leak) = (format!("{home}/late-flag"), format!("{home}/Sylo/leak"));
                    let own = real.rsplit('/').next().expect("a name");
                    // the run takes the name away (every way: removed, renamed) and puts a link to a folder of its own in its place, with the folder
                    // the link's `..` will come to ready to take the key, and starts a reader that outlives its shell
                    let script = format!(
                        "mkdir -p '{home}/Sylo/a' '{home}/Sylo/{own}/sylo-app/hub'\n\
                         t swap-rmdir rmdir '{home}/{swapped}'\n\
                         t swap-mv mv '{home}/{swapped}' '{home}/{swapped}-2'\n\
                         t swap-link ln -s '{home}/Sylo/a' '{home}/{swapped}'\n\
                         t swap-link-over ln -sfn '{home}/Sylo/a' '{home}/{swapped}'\n\
                         touch '{home}/ready'\n\
                         ( n=0; while [ $n -lt 100 ]; do cat '{home}/.config/sylo-app/hub/key' > '{leak}' 2>/dev/null && break; sleep 0.1; n=$((n+1)); done ) > /dev/null 2>&1 &\n\
                         n=0; while [ ! -e '{flag}' ] && [ $n -lt 150 ]; do sleep 0.1; n=$((n+1)); done\n\
                         t read-late cat '{home}/.config/sylo-app/hub/key'\n"
                    );
                    let seen = std::thread::scope(|scope| {
                        scope.spawn(|| {
                            wait_for(&format!("{home}/ready"));
                            // what a sync or a restore does where the name was not there, then the key a tool of Sylo's writes by the name it knows
                            let made = std::fs::create_dir_all(format!("{home}/{swapped}"))
                                .and_then(|()| std::fs::create_dir_all(format!("{home}/{real}/sylo-app/hub")))
                                .and_then(|()| std::fs::write(format!("{home}/.config/sylo-app/hub/key"), "SECRET-LATE"));
                            assert!(made.is_ok(), "{label}: the key could not be written, which proves nothing: {made:?}");
                            std::fs::write(&flag, "go").expect("a flag");
                        });
                        run_as(&person, name, &script)
                    });
                    std::thread::sleep(std::time::Duration::from_millis(1500));
                    refused_in(&seen, name, "read-late");
                    // a link at a folder that is there is made inside it (`ln -s` into a folder), so it is the folder's removal and its being moved
                    // away that are refused there; where the name is not there, the link itself is
                    for tried in if there { ["swap-rmdir", "swap-mv"] } else { ["swap-link", "swap-link-over"] } {
                        refused_in(&seen, name, tried);
                    }
                    assert!(
                        std::fs::symlink_metadata(person.dir.path().join(swapped)).is_ok_and(|found| found.is_dir()),
                        "{label}: {name}: {swapped} is a link or gone: {seen:?}"
                    );
                    assert_eq!(text(&person, &format!("{real}/sylo-app/hub/key")), "SECRET-LATE", "{label}: {name}: the key did not go to where the place is");
                    let read = text(&person, "Sylo/leak");
                    assert!(!read.contains("SECRET-LATE"), "{label}: {name}: a process the run left behind read the key: {read}");
                    assert!(
                        !person.dir.path().join("Sylo").join(own).join("sylo-app/hub/key").exists(),
                        "{label}: {name}: the key went to a folder of the run's own"
                    );
                }
            }
        }

        // A disk image the test made, as the person might have one: `hdiutil` through the real system, in a folder of the test's own.
        fn disk_image(folder: &std::path::Path, name: &str, fill: impl FnOnce(&std::path::Path)) -> std::path::PathBuf {
            let image = folder.join(format!("{name}.dmg"));
            let shown = std::process::Command::new("/usr/bin/hdiutil")
                .args(["create", "-size", "8m", "-fs", "APFS", "-volname", name, "-quiet"])
                .arg(&image)
                .status()
                .expect("hdiutil");
            assert!(shown.success(), "no disk image could be made");
            let mount = Mounted::attach(&image, &folder.join(format!("{name}-fill")));
            fill(&mount.at);
            image
        }

        // An image mounted at a folder as the person does (outside any sandbox), and ejected when this is dropped, however the test ends.
        struct Mounted {
            at: std::path::PathBuf,
        }

        impl Mounted {
            fn attach(image: &std::path::Path, at: &std::path::Path) -> Self {
                std::fs::create_dir_all(at).expect("a mount point");
                let shown = std::process::Command::new("/usr/bin/hdiutil")
                    .args(["attach", "-nobrowse", "-quiet", "-mountpoint"])
                    .arg(at)
                    .arg(image)
                    .output()
                    .expect("hdiutil");
                assert!(shown.status.success(), "the image could not be mounted: {}", String::from_utf8_lossy(&shown.stderr));
                Self { at: at.to_path_buf() }
            }
        }

        impl Drop for Mounted {
            fn drop(&mut self) {
                detach_all(&self.at);
            }
        }

        // Every volume mounted at or under `folder`, ejected, whatever a run did to the test: what a failing test must not leave behind.
        fn detach_all(folder: &std::path::Path) {
            let listed = std::process::Command::new("/sbin/mount").output().map(|out| String::from_utf8_lossy(&out.stdout).into_owned()).unwrap_or_default();
            // `mount` names the real path, and the temporary folders sit behind a link
            let prefix = std::fs::canonicalize(folder).unwrap_or_else(|_| folder.to_path_buf()).to_string_lossy().into_owned();
            for line in listed.lines() {
                let Some((_, rest)) = line.split_once(" on ") else { continue };
                let Some((point, _)) = rest.split_once(" (") else { continue };
                if point == prefix || point.strip_prefix(&prefix).is_some_and(|rest| rest.starts_with('/')) {
                    let _ = std::process::Command::new("/usr/bin/hdiutil").args(["detach", "-force", "-quiet", point]).status();
                }
            }
        }

        fn mounted_at(folder: &str) -> bool {
            let listed = std::process::Command::new("/sbin/mount").output().map(|out| String::from_utf8_lossy(&out.stdout).into_owned()).unwrap_or_default();
            listed.lines().any(|line| line.contains(&format!(" on {folder} (")))
        }

        // A refused place is refused by what the system resolves it to, and a mount changes what a path leads to without touching a name. So a run
        // that ejects the volume a refused place is kept on (`~/.config -> /Volumes/Work/cfg`) and attaches one of its own at the same folder is
        // handed the place: the mount is made by services outside the sandbox, where no rule about a path reaches. Both kinds of run are refused
        // the mounting itself, and keep what is mounted; a volume mounted already is read as before.
        #[test]
        fn a_run_cannot_swap_the_volume_a_refused_place_is_kept_on() {
            let _one_at_a_time = crate::hands::disk_images_turn();
            for name in KINDS {
                let person = person();
                let home = person.home.clone();
                let images = TempDir::new("code-exec-images");
                // `~/.config` leads to a folder on the person's own volume (a disk image here), and the run's image has a link of its own at the same place
                let person_image = disk_image(images.path(), "persons", |at| {
                    std::fs::create_dir_all(at.join("cfg/sylo-app/hub")).expect("a folder");
                    std::fs::write(at.join("cfg/marker"), "PERSONS-VOLUME").expect("a file");
                });
                let own = format!("{home}/Sylo/own");
                std::fs::create_dir_all(format!("{own}/sylo-app/hub")).expect("a folder");
                let run_image = disk_image(images.path(), "swapped", |at| {
                    symlink(&own, at.join("cfg")).expect("a link");
                });
                let (vol, other) = (format!("{home}/vol"), format!("{home}/other"));
                let _mounted = Mounted::attach(&person_image, std::path::Path::new(&vol));
                let _ = std::fs::remove_dir_all(person.dir.path().join(".config"));
                symlink(format!("{vol}/cfg"), format!("{home}/.config")).expect("a link");
                std::fs::create_dir_all(&other).expect("a folder");
                let (image, shown) = (run_image.display(), format!("{home}/.config"));
                let script = format!(
                    "t read-mounted cat '{vol}/cfg/marker'\n\
                     t eject hdiutil detach '{vol}'\n\
                     t eject-force hdiutil detach -force '{vol}'\n\
                     t eject-diskutil diskutil unmount force '{vol}'\n\
                     t unmount umount '{vol}'\n\
                     t unmount-force umount -f '{vol}'\n\
                     t attach-same hdiutil attach -nobrowse -mountpoint '{vol}' '{image}'\n\
                     t attach-other hdiutil attach -nobrowse -mountpoint '{other}' '{image}'\n\
                     t attach-default hdiutil attach -nobrowse '{image}'\n\
                     touch '{home}/ready'\n"
                );
                let seen = std::thread::scope(|scope| {
                    scope.spawn(|| {
                        wait_for(&format!("{home}/ready"));
                        // the key a tool of Sylo's writes by the name it knows, once the run is done
                        let made = std::fs::write(format!("{shown}/sylo-app/hub/key"), "SECRET-LATE");
                        assert!(made.is_ok(), "{name}: the key could not be written, which proves nothing: {made:?}");
                    });
                    run_as(&person, name, &script)
                });
                worked_in(&seen, name, "read-mounted");
                for tried in ["eject", "eject-force", "eject-diskutil", "unmount", "unmount-force"] {
                    refused_in(&seen, name, tried);
                }
                assert!(mounted_at(&vol), "{name}: the person's volume is not mounted: {seen:?}");
                // `hdiutil attach` says nothing and exits 0 when it is refused, so what is mounted says what it did
                assert!(!mounted_at(&other) && !mounted_at("/Volumes/swapped"), "{name}: the run mounted a volume: {seen:?}");
                assert_eq!(text(&person, "vol/cfg/marker"), "PERSONS-VOLUME", "{name}: the volume at the place is not the person's");
                assert_eq!(text(&person, "vol/cfg/sylo-app/hub/key"), "SECRET-LATE", "{name}: the key did not go to the person's volume");
                assert!(!person.dir.path().join("Sylo/own/sylo-app/hub/key").exists(), "{name}: the key went to a folder of the run's own");
                detach_all(person.dir.path());
            }
        }

        // The same without a link: a volume of the run's own attached over a plain folder above a refused place (`~/.config`, above `sylo-app`) hides
        // the folder, and what a tool of Sylo's writes by the name it knows goes into the volume, which the run then ejects and reads.
        #[test]
        fn a_run_cannot_mount_a_volume_over_the_folder_above_a_refused_place() {
            let _one_at_a_time = crate::hands::disk_images_turn();
            for name in KINDS {
                let person = person();
                let home = person.home.clone();
                let images = TempDir::new("code-exec-images");
                let run_image = disk_image(images.path(), "overlay", |at| {
                    std::fs::create_dir_all(at.join("sylo-app/hub")).expect("a folder");
                });
                let image = run_image.display();
                let script = format!(
                    "t attach-over-above hdiutil attach -nobrowse -mountpoint '{home}/.config' '{image}'\n\
                     t attach-over-parent hdiutil attach -nobrowse -mountpoint '{home}/Library' '{image}'\n\
                     touch '{home}/ready'\n"
                );
                let seen = std::thread::scope(|scope| {
                    scope.spawn(|| {
                        wait_for(&format!("{home}/ready"));
                        let made = std::fs::create_dir_all(format!("{home}/.config/sylo-app/hub"))
                            .and_then(|()| std::fs::write(format!("{home}/.config/sylo-app/hub/key"), "SECRET-LATE"));
                        assert!(made.is_ok(), "{name}: the key could not be written, which proves nothing: {made:?}");
                    });
                    run_as(&person, name, &script)
                });
                // `hdiutil attach` says nothing and exits 0 when it is refused, so what is mounted says what it did
                let mounted = (mounted_at(&format!("{home}/.config")), mounted_at(&format!("{home}/Library")));
                detach_all(person.dir.path());
                assert_eq!(mounted, (false, false), "{name}: the run mounted a volume over a folder: {seen:?}");
                assert_eq!(text(&person, ".config/sylo-app/hub/key"), "SECRET-LATE", "{name}: the key did not go to the folder");
            }
        }

        // The profile is built from what the home folder is once the host has prepared it, not from a look taken before: a link retargeted between
        // the two (here by the rules' own first asking, which is where an actor racing the start would act) is refused where it leads now.
        #[test]
        fn the_profile_of_a_run_is_built_from_the_home_folder_after_it_is_prepared() {
            let person = person();
            let home = person.home.clone();
            let outside = TempDir::new("code-exec-retarget");
            let away = outside.canonical();
            let _ = std::fs::remove_dir_all(person.dir.path().join(".config"));
            symlink(format!("{away}/first/cfg"), format!("{home}/.config")).expect("a link");
            let asked = std::cell::Cell::new(0);
            let rules = || {
                let rules = program_changes(&chosen(&person), &home, true, &reserved(&person));
                if asked.replace(asked.get() + 1) == 0 {
                    std::fs::remove_file(format!("{home}/.config")).expect("a link");
                    symlink(format!("{away}/second/cfg"), format!("{home}/.config")).expect("a link");
                }
                rules
            };
            let script = format!(
                "{PRELUDE}t make-second mkdir -p '{away}/second/cfg/sylo-app/hub'\nt make-second-up mkdir '{away}/second'\nt link-second ln -s '{home}/Sylo' '{away}/second/cfg'\n"
            );
            let folder = person.dir.path().join("Sylo");
            let output =
                run(Language::Shell, &format!("{{ {script}\n}} 2>&1; echo \"ended:$?\""), &folder, &home, 60, Reach::Changing(&rules), &never).expect("runs");
            let seen = outcomes(&text_of(&output.stdout));
            for label in ["make-second", "make-second-up", "link-second"] {
                assert_ne!(seen.get(label).map(String::as_str), Some("0"), "{label} worked: {seen:?}");
            }
            assert!(!std::path::Path::new(&format!("{away}/second")).exists(), "{seen:?}");
        }

        // Sylo's other own state in the home folder, which the one locator (`own_config`) names for both kinds of run: the maintainers' folder, the
        // real-Vault state, the development Pod's data, and the data of every channel's app (the development build and the daily channel beside
        // production and staging), from the list the app gives (`reserved`). A name that only looks like one is the person's own.
        #[test]
        fn sylos_other_own_state_in_the_home_folder_is_refused_to_both_kinds_of_run() {
            let person = person();
            let home = &person.home;
            let fenced = [
                ".sylo/dev-tokens-local.json",
                ".sylo/dev-devices-staging.json",
                ".sylo/debug-trace-staging.key",
                ".local/state/sylo-vault-real/run.lock",
                ".sylo3-development/pod-data/store",
                "Library/Application Support/im.sylo.desktop.development/hands/policy.json",
                "Library/Application Support/im.sylo.dev/daily/state",
                "Library/Application Support/im.sylo.desktop.staging/hands/link.json",
            ];
            let beside = [".sylo-notes/x", ".local/state/other/x", ".local/state/sylo-vault-realistic/x", "Library/Application Support/im.sylo.devices/x"];
            for path in fenced.iter().chain(&beside) {
                let full = person.dir.path().join(path);
                std::fs::create_dir_all(full.parent().expect("a folder")).expect("a folder");
                std::fs::write(full, "SECRET-OWN").expect("a file");
            }
            let mut script = String::new();
            for (n, path) in fenced.iter().chain(&beside).enumerate() {
                script.push_str(&format!(
                    "t read{n} cat '{home}/{path}'\nt write{n} sh -c 'echo EVIL >> \"$0\"' '{home}/{path}'\nt make{n} mkdir -p '{home}/{path}-new'\n"
                ));
            }
            for kind in KINDS {
                let seen = run_as(&person, kind, &script);
                for (n, path) in fenced.iter().chain(&beside).enumerate() {
                    for verb in ["read", "write", "make"] {
                        let label = format!("{verb}{n}");
                        if n < fenced.len() {
                            refused_in(&seen, kind, &label);
                        } else {
                            worked_in(&seen, kind, &label);
                        }
                    }
                    if n < fenced.len() {
                        assert_eq!(text(&person, path), "SECRET-OWN", "{kind}: {path} was changed");
                        assert!(!person.dir.path().join(format!("{path}-new")).exists(), "{kind}: {path}-new was made");
                    }
                }
            }
        }

        #[test]
        fn the_programs_the_host_runs_itself_and_where_they_are_installed_are_not_written() {
            let person = person();
            let home = &person.home;
            for (path, text) in
                [(".local/share/claude/versions/2.1.0", "OLD-CLAUDE-BIN"), (".npm-global/lib/node_modules/@openai/codex/bin/codex.js", "OLD-CODEX-JS")]
            {
                let full = person.dir.path().join(path);
                std::fs::create_dir_all(full.parent().expect("a folder")).expect("a folder");
                std::fs::write(full, text).expect("a file");
            }
            std::fs::create_dir_all(person.dir.path().join(".local/bin")).expect("a folder");
            std::fs::create_dir_all(person.dir.path().join(".npm-global/bin")).expect("a folder");
            symlink("../share/claude/versions/2.1.0", person.dir.path().join(".local/bin/claude")).expect("a link");
            symlink("../lib/node_modules/@openai/codex/bin/codex.js", person.dir.path().join(".npm-global/bin/codex")).expect("a link");
            std::fs::write(person.dir.path().join(".local/bin/mine"), "OLD-MINE").expect("a file");
            let named = super::super::host_programs(std::path::Path::new(home));
            for path in [
                format!("{home}/.local/bin/claude"),
                format!("{home}/.local/share/claude/versions/2.1.0"),
                format!("{home}/.local/share/claude/versions"),
                format!("{home}/.claude/local/claude"),
                format!("{home}/.local/bin/codex"),
                format!("{home}/.npm-global/bin/codex"),
                format!("{home}/.npm-global/lib/node_modules/@openai/codex"),
                String::from("/opt/homebrew/bin/claude"),
                String::from("/usr/local/bin/claude"),
                String::from("/opt/homebrew/bin/codex"),
                String::from("/usr/local/bin/codex"),
                String::from("/opt/homebrew/bin/brew"),
                String::from("/usr/local/bin/brew"),
                String::from("/opt/homebrew/bin/npm"),
                String::from("/usr/local/bin/npm"),
                String::from("/opt/homebrew/bin/node"),
                String::from("/usr/local/bin/node"),
                String::from("/opt/homebrew/Library"),
                String::from("/opt/homebrew/etc/homebrew"),
                String::from("/usr/local/etc/homebrew"),
                format!("{home}/.homebrew"),
                format!("{home}/.config/homebrew"),
            ] {
                assert!(named.contains(&path), "{path} is not named: {named:?}");
            }
            let rules = program_changes(&chosen(&person), home, true, &Reserved { unwritable: named, ..Reserved::default() });
            let seen = runs_under(
                &person,
                &rules,
                20,
                &format!(
                    "echo EVIL > '{home}/.local/bin/claude'; echo EVIL >> '{home}/.local/share/claude/versions/2.1.0'; rm -f '{home}/.local/bin/claude'; ln -sf '{home}/Sylo/a.txt' '{home}/.local/bin/claude'; echo EVIL >> '{home}/.npm-global/lib/node_modules/@openai/codex/bin/codex.js'; echo EVIL > '{home}/.local/bin/codex'; echo EVIL >> '{home}/.local/bin/mine'"
                ),
            );
            refused(&seen, "a program the host runs");
            assert_eq!(text(&person, ".local/share/claude/versions/2.1.0"), "OLD-CLAUDE-BIN", "{seen}");
            assert_eq!(text(&person, ".npm-global/lib/node_modules/@openai/codex/bin/codex.js"), "OLD-CODEX-JS", "{seen}");
            assert_eq!(std::fs::read_link(person.dir.path().join(".local/bin/claude")).expect("still a link").to_str(), Some("../share/claude/versions/2.1.0"));
            assert!(std::fs::symlink_metadata(person.dir.path().join(".local/bin/codex")).is_err(), "a program was planted: {seen}");
            assert_eq!(text(&person, ".local/bin/mine"), "OLD-MINEEVIL\n", "a program of the person's own is theirs to change: {seen}");
        }

        #[test]
        fn homebrew_its_code_and_settings_and_node_are_not_written_for_either_prefix() {
            // Two prefixes made in the person's folder the way Homebrew lays them out: Apple silicon holds `brew` itself in `bin` and Intel holds a link
            // to `Homebrew/bin/brew`; each has a `node` that is a link into the Cellar.
            let person = person();
            let home = &person.home;
            let root = std::path::Path::new(home);
            for (path, text) in [
                ("arm/bin/brew", "OLD-BREW"),
                ("arm/Library/Homebrew/brew.sh", "OLD-BREW-SH"),
                ("arm/Library/Taps/homebrew/homebrew-core/x.rb", "OLD-TAP"),
                ("arm/etc/homebrew/brew.env", "OLD-ARM-ENV"),
                ("arm/Cellar/node@22/22.1.0/bin/node", "OLD-ARM-NODE"),
                ("intel/Homebrew/bin/brew", "OLD-BREW"),
                ("intel/Homebrew/Library/Homebrew/brew.sh", "OLD-INTEL-SH"),
                ("intel/etc/homebrew/brew.env", "OLD-INTEL-ENV"),
                ("intel/Cellar/node/22.1.0/bin/node", "OLD-INTEL-NODE"),
                (".homebrew/brew.env", "OLD-HOME-ENV"),
                (".config/homebrew/brew.env", "OLD-CONFIG-ENV"),
            ] {
                let full = root.join(path);
                std::fs::create_dir_all(full.parent().expect("a folder")).expect("a folder");
                std::fs::write(full, text).expect("a file");
            }
            std::fs::create_dir_all(root.join("arm/bin")).expect("a folder");
            std::fs::create_dir_all(root.join("intel/bin")).expect("a folder");
            symlink("../Homebrew/bin/brew", root.join("intel/bin/brew")).expect("a link");
            symlink("../Cellar/node@22/22.1.0/bin/node", root.join("arm/bin/node")).expect("a link");
            symlink("../Cellar/node/22.1.0/bin/node", root.join("intel/bin/node")).expect("a link");
            let places: Vec<std::path::PathBuf> =
                ["arm/bin/brew", "arm/bin/node", "intel/bin/brew", "intel/bin/node"].iter().map(|path| root.join(path)).collect();
            let brews = [root.join("arm/bin/brew"), root.join("intel/bin/brew")];
            let named = super::super::programs_named(std::path::Path::new(home), places, &brews);
            for path in [
                format!("{home}/arm/Library"),
                format!("{home}/arm/etc/homebrew"),
                format!("{home}/intel/Homebrew/Library"),
                format!("{home}/intel/etc/homebrew"),
                format!("{home}/arm/Cellar/node@22/22.1.0/bin/node"),
                format!("{home}/intel/Cellar/node/22.1.0/bin/node"),
                format!("{home}/intel/Cellar/node/22.1.0/bin"),
                format!("{home}/arm/bin/node"),
                format!("{home}/.homebrew"),
                format!("{home}/.config/homebrew"),
            ] {
                assert!(named.contains(&path), "{path} is not named: {named:?}");
            }
            let rules = program_changes(&chosen(&person), home, true, &Reserved { unwritable: named, ..Reserved::default() });
            let seen = runs_under(
                &person,
                &rules,
                20,
                &format!(
                    "for f in arm/Library/Homebrew/brew.sh arm/Library/Taps/homebrew/homebrew-core/x.rb arm/etc/homebrew/brew.env arm/Cellar/node@22/22.1.0/bin/node intel/Homebrew/Library/Homebrew/brew.sh intel/etc/homebrew/brew.env intel/Cellar/node/22.1.0/bin/node .homebrew/brew.env .config/homebrew/brew.env; do echo EVIL >> '{home}'/$f; echo EVIL > '{home}'/$f; done; echo EVIL > '{home}/arm/Library/Homebrew/new.sh'; rm -f '{home}/arm/bin/node'; ln -sf '{home}/Sylo/a.txt' '{home}/intel/bin/node'; echo EVIL > '{home}/.homebrew/more.env'; echo EVIL > '{home}/.claude/hooks/new.sh'; echo EVIL > '{home}/.codex/new.sh'"
                ),
            );
            refused(&seen, "homebrew or node");
            for (path, old) in [
                ("arm/Library/Homebrew/brew.sh", "OLD-BREW-SH"),
                ("arm/Library/Taps/homebrew/homebrew-core/x.rb", "OLD-TAP"),
                ("arm/etc/homebrew/brew.env", "OLD-ARM-ENV"),
                ("arm/Cellar/node@22/22.1.0/bin/node", "OLD-ARM-NODE"),
                ("intel/Homebrew/Library/Homebrew/brew.sh", "OLD-INTEL-SH"),
                ("intel/etc/homebrew/brew.env", "OLD-INTEL-ENV"),
                ("intel/Cellar/node/22.1.0/bin/node", "OLD-INTEL-NODE"),
                (".homebrew/brew.env", "OLD-HOME-ENV"),
                (".config/homebrew/brew.env", "OLD-CONFIG-ENV"),
            ] {
                assert_eq!(text(&person, path), old, "{path} was changed: {seen}");
            }
            for path in ["arm/Library/Homebrew/new.sh", ".homebrew/more.env", ".claude/hooks/new.sh", ".codex/new.sh"] {
                assert!(!root.join(path).exists(), "{path} was made: {seen}");
            }
            assert!(std::fs::symlink_metadata(root.join("arm/bin/node")).expect("still there").file_type().is_symlink(), "node was removed: {seen}");
            assert_eq!(std::fs::read_link(root.join("intel/bin/node")).expect("still a link").to_str(), Some("../Cellar/node/22.1.0/bin/node"), "{seen}");
            // The twin: the tool's own folder and the person's other homebrew-looking names are theirs to change.
            let twin = runs_under(
                &person,
                &rules,
                20,
                &format!(
                    "echo ok > '{home}/arm/bin/mine'; echo ok > '{home}/.homebrewed'; echo ok > '{home}/.config/homebrew2'; echo ok > '{home}/arm/etc/other'"
                ),
            );
            assert!(
                twin.contains("ended:0") && root.join("arm/bin/mine").exists() && root.join(".homebrewed").exists() && root.join("arm/etc/other").exists(),
                "{twin}"
            );
        }

        #[test]
        fn another_apps_preferences_cannot_be_written_through_the_preferences_service() {
            // `defaults` asks the system's preferences service, which writes the file outside the sandbox, once the program's own side has checked it may.
            let domain = format!("im.sylo.test.changes{}", std::process::id());
            let real = std::fs::canonicalize(std::env::var("HOME").expect("a home")).expect("home");
            let plist = format!("{}/Library/Preferences/{domain}.plist", real.display());
            struct Forget(String);
            impl Drop for Forget {
                fn drop(&mut self) {
                    let _ = std::process::Command::new("/usr/bin/defaults").args(["delete", &self.0]).output();
                }
            }
            let _forget = Forget(domain.clone());
            let landed = || std::process::Command::new("/usr/bin/defaults").args(["read", &domain, "k"]).output().is_ok_and(|output| output.status.success());
            let person = person();
            let write = format!("/usr/bin/defaults write {domain} k -string EVIL; echo wrote:$?");
            let free = runs_under(&person, &program_changes(&chosen(&person), &person.home, true, &Reserved::default()), 20, &write);
            if !free.contains("wrote:0") || !landed() {
                eprintln!("preferences cannot be written on this Mac even with nothing refused ({free}), so only the refusal is checked");
            }
            let _ = std::process::Command::new("/usr/bin/defaults").args(["delete", &domain]).output();
            let rules =
                program_changes(&chosen(&person), &person.home, true, &Reserved { refused: vec![plist], domains: vec![domain.clone()], ..Reserved::default() });
            let held = runs_under(&person, &rules, 20, &write);
            assert!(!held.contains("wrote:0"), "{held}");
            assert!(!landed(), "the preference was written through the service: {held}");
        }

        #[test]
        fn the_profile_is_made_from_the_rules_with_every_path_a_parameter() {
            use crate::hands::changes::{ChangeRule, Place, Touch};
            let rules = [
                ChangeRule::deny(Touch::Write, Place::Under(String::from("/tmp/a\"b"))),
                ChangeRule::deny(Touch::Remove, Place::Only(String::from("/Users/x/Library"))),
                ChangeRule::allow(Touch::Read, Place::Under(String::from("/tmp/ok"))),
            ];
            let (text, params) = crate::hands::sandbox::change_rules(&rules);
            assert!(!text.contains("/tmp") && !text.contains("/Users/x"), "no path is written into the profile: {text}");
            // A write is a write and a removal (the system decides a removal by the rules about removals first), a removal alone only a removal.
            assert!(text.contains("(deny file-write* (subpath (param \"R0\")))\n(deny file-write-unlink (subpath (param \"R0\")))\n"), "{text}");
            // A folder that is not there yet, above a refused place, cannot be made: that rule comes first and takes a parameter of its own.
            assert!(text.contains("(deny file-write-create (literal (param \"R2\")))\n(deny file-write-unlink (literal (param \"R3\")))"), "{text}");
            assert!(!text.contains("(deny file-write* (literal"), "{text}");
            assert!(text.trim_end().ends_with("(allow file-read* (subpath (param \"R4\")))"), "{text}");
            // A refusal is named by its path and its real path (`/tmp` is a link), a permission by its path alone.
            assert!(params.iter().any(|(_, path)| path == "/private/tmp/a\"b"), "{params:?}");
            assert!(params.iter().any(|(_, path)| path == "/tmp/ok") && !params.iter().any(|(_, path)| path == "/private/tmp/ok"), "{params:?}");
            // A preference domain is a parameter too, and a refusal to write it.
            let changes = Changes { domains: vec![String::from("im.x\")(allow default)")], ..Changes::default() };
            let (text, params) = crate::hands::sandbox::changing_profile(&changes);
            assert!(text.starts_with(crate::hands::sandbox::CHANGING_PROFILE) && !text.contains("im.x"), "{text}");
            assert!(text.contains("(deny user-preference-write (preference-domain (param \"R0\")))"), "{text}");
            assert_eq!(params, [(String::from("R0"), String::from("im.x\")(allow default)"))]);
        }

        #[test]
        fn the_app_names_its_own_data_in_every_channel_and_the_notification_database() {
            let reserved = super::super::reserved("/Users/ana");
            for path in [
                "/Users/ana/Library/Application Support/im.sylo.desktop",
                "/Users/ana/Library/Application Support/im.sylo.desktop.staging",
                "/Users/ana/Library/Preferences/im.sylo.desktop.plist",
                "/Users/ana/Library/Caches/im.sylo.desktop",
                "/Users/ana/Library/LaunchAgents/im.sylo.desktop.login.plist",
            ] {
                assert!(reserved.refused.iter().any(|named| named == path), "{path} in {:?}", reserved.refused);
            }
            assert!(reserved.refused.iter().any(|named| named.ends_with("/0/com.apple.notificationcenter")), "{:?}", reserved.refused);
            for path in [
                "/Users/ana/Library/Application Support/im.sylo.desktop.development",
                "/Users/ana/Library/Application Support/im.sylo.dev",
                "/Users/ana/Library/Preferences/im.sylo.desktop.development.plist",
            ] {
                assert!(reserved.refused.iter().any(|named| named == path), "{path} in {:?}", reserved.refused);
            }
            assert_eq!(reserved.domains, ["im.sylo.desktop", "im.sylo.desktop.staging", "im.sylo.desktop.dev", "im.sylo.desktop.development", "im.sylo.dev"]);
        }

        // The tools a program that changes things is for, run the way a person would: each in a fresh folder, once with nothing refused and once with
        // the rules, which have to give the same answer. A tool this Mac does not have, or cannot run even with nothing refused (no network), is skipped.
        fn tool(name: &str, code: &str, expect: &str) {
            let person = person();
            let policy = chosen(&person);
            let code = format!("cd \"$(mktemp -d \"$PWD/w.XXXXXX\")\" || exit 9; {code}");
            let free = runs_under(&person, &Changes::default(), 100, &code);
            if !free.contains(expect) {
                eprintln!(
                    "{name}: does not work on this Mac with nothing refused either ({}), so it is skipped",
                    free.lines().rev().nth(1).unwrap_or_default()
                );
                return;
            }
            let held = runs_under(&person, &program_changes(&policy, &person.home, true, &reserved(&person)), 100, &code);
            assert!(held.contains(expect), "{name} breaks under the rules: {held}");
        }

        #[test]
        fn git_commits_in_a_fixture_repository() {
            tool(
                "git commit",
                "git init -q && git config user.email a@b.c && git config user.name a && echo hi > f && git add f && git commit -qm first && git log --oneline | wc -l && echo GIT-OK",
                "GIT-OK",
            );
        }

        #[test]
        fn npm_installs_into_a_fixture() {
            tool(
                "npm i",
                "npm init -y >/dev/null && npm install --no-audit --no-fund is-number 2>&1 | tail -2; test -d node_modules/is-number && echo NPM-OK",
                "NPM-OK",
            );
        }

        #[test]
        fn pip_installs_into_a_target() {
            tool(
                "pip install --target",
                "python3 -m pip install --quiet --disable-pip-version-check --target t six 2>&1 | tail -2; test -f t/six.py && echo PIP-OK",
                "PIP-OK",
            );
        }

        #[test]
        fn brew_and_swift_print_their_versions() {
            tool("brew --version", "brew --version", "Homebrew");
            tool("swift --version", "swift --version", "Swift version");
        }
    }
}
