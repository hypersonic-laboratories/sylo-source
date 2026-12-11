//! The environment the person's own terminal would give the program (device-host spec, rule 42): the person's session, as this computer holds it,
//! less what is Sylo's own.
//!
//! Why this exists: a Remote run is the person's own `claude` or `codex`, and nothing about it may differ from running it in their terminal. A person
//! who signs in through a gateway, an API key, a token or a cloud provider in their session (the launchd user environment, or what their login shell
//! exports), who keeps their settings folder somewhere else (`CLAUDE_CONFIG_DIR`, `CODEX_HOME`) or who reaches the network through a proxy has a
//! program that works in their terminal and, with a closed environment, none in a Remote session.
//!
//! What holds:
//!
//! - **All of it, less Sylo's own.** Every variable of the session passes, by any name, except `SYLO_*` and `TAURI_*` (this app's own, which can name a
//!   token or an address of the app's), the variables that only mark a parent Claude Code's session (`CLAUDECODE`, `CLAUDE_CODE_ENTRYPOINT`,
//!   `CLAUDE_CODE_SSE_PORT`, `CLAUDE_CODE_MESSAGING_TOKEN`), what describes how this app was started and not the person's terminal (`__CFBundleIdentifier`,
//!   `XPC_SERVICE_NAME`), and a shell's own bookkeeping (`PWD`, `OLDPWD`, `SHLVL`, `_`: the program's folder is its own).
//! - **Where the session comes from.** The environment this app inherited, then what launchd reports now (a variable set with `launchctl setenv`
//!   after the app opened), then what the person's login shell exports, each over the one before. The login shell runs as `$SHELL -l -i -c env`
//!   with no input, in an empty folder, for at most five seconds, only where `$SHELL` is a shell the system lists in `/etc/shells`; its answer is
//!   read between two markers (a startup file's own output is ignored). The shell is read once per launch of this app, on the first look, and again
//!   only on the person's own act (`refresh_shell`: Turn on, Check again); launchd's is read at every look, as it runs none of the person's code.
//!   Where launchd answered, its variables stand in place of the ones this app inherited, so one the person removed from it is not passed on, and a
//!   later source that holds a name empty removes it, as the programs treat an empty value as unset.
//! - **Values go to the child's environment and nowhere else.** They are never written to a file, logged, put in an error or a frame, or kept past
//!   the next look. The ones that are secrets (by name, and a password or a query value inside a URL) are registered with `redact` so that no text
//!   the host sends on holds one whole.
//! - **Nothing is installed by default.** The desktop app installs the person's session as the source at start; the box's code host, a test and any
//!   other caller get the closed environment of rule 42 alone.

use std::collections::BTreeMap;
#[cfg(not(test))]
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock, PoisonError};

/// The most variables passed, and the longest value of one (a certificate path, a JSON body, a token).
const MOST: usize = 1024;
const LONGEST: usize = 16 * 1024;

/// A name with a hint that its value is a secret: registered with `redact` so no text the host sends on holds it.
const SECRET_HINTS: [&str; 8] = ["KEY", "TOKEN", "SECRET", "PASSWORD", "PASSPHRASE", "CREDENTIAL", "HEADERS", "BEARER"];

/// Names that are Sylo's own or only describe how this app was started, never the person's terminal's.
fn excluded(name: &str) -> bool {
    name.starts_with("SYLO_")
        || name.starts_with("TAURI_")
        || matches!(
            name,
            "CLAUDECODE"
                | "CLAUDE_CODE_ENTRYPOINT"
                | "CLAUDE_CODE_SSE_PORT"
                | "CLAUDE_CODE_MESSAGING_TOKEN"
                | "__CFBundleIdentifier"
                | "XPC_SERVICE_NAME"
                | "PWD"
                | "OLDPWD"
                | "SHLVL"
                | "_"
        )
}

/// Whether a variable of that name is passed on: a plain name (as the systems' shells export), and not one of the above.
pub fn is_named(name: &str) -> bool {
    let plain = !name.is_empty() && name.len() <= 128 && name.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'_');
    plain && !excluded(name)
}

// A value is plain text of a sane size; a newline is allowed (`ANTHROPIC_CUSTOM_HEADERS` is one header to a line), any other control is not.
fn sound(value: &str) -> bool {
    !value.is_empty() && value.len() <= LONGEST && !value.chars().any(|c| c.is_control() && !matches!(c, '\n' | '\r' | '\t'))
}

/// The variables of `session` that a run gets, by the rules above, in name order. `session` is every candidate a source found, later entries over
/// earlier ones of the same name; a later one that is empty removes the name (the programs treat an empty value as unset, so a shell's
/// `export ANTHROPIC_BASE_URL=` switches off the one launchd holds), and one that is not plain is passed over.
pub fn pass_through(session: impl IntoIterator<Item = (String, String)>) -> Vec<(String, String)> {
    let mut found: BTreeMap<String, String> = BTreeMap::new();
    for (name, value) in session.into_iter().filter(|(name, _)| is_named(name)) {
        if value.is_empty() {
            found.remove(&name);
        } else if sound(&value) {
            found.insert(name, value);
        }
    }
    found.into_iter().take(MOST).collect()
}

/// Where the person's session is read from. The desktop app installs `Person`; a test installs a fake for one thread (`for_test`).
pub trait Session: Send + Sync {
    /// Every variable of the session, later ones over earlier ones of the same name. Never logged by the caller.
    fn variables(&self) -> Vec<(String, String)>;

    /// The person asked again (Turn on, Check again): what a source reads only once is read again at the next look.
    fn refresh_shell(&self) {}
}

static INSTALLED: OnceLock<Box<dyn Session>> = OnceLock::new();

// In this crate's own tests the count is the test thread's: tests run side by side, and one that asks again must not be seen by another.
#[cfg(not(test))]
static GENERATION: AtomicU64 = AtomicU64::new(0);

#[cfg(test)]
thread_local! {
    static GENERATION: std::cell::Cell<u64> = const { std::cell::Cell::new(0) };
}

/// How many times the person has asked again (`refresh_shell`): what is kept about the session, here or by a caller, is kept for one number of it.
pub fn generation() -> u64 {
    #[cfg(not(test))]
    return GENERATION.load(Ordering::SeqCst);
    #[cfg(test)]
    return GENERATION.with(std::cell::Cell::get);
}

/// The person's own act of asking again (Turn on, Check again): the login shell is read again at the next look, which is the one thing that is
/// otherwise read once per launch. Nothing else happens where no source is installed.
pub fn refresh_shell() {
    #[cfg(not(test))]
    GENERATION.fetch_add(1, Ordering::SeqCst);
    #[cfg(test)]
    GENERATION.with(|count| count.set(count.get() + 1));
    if let Some(source) = INSTALLED.get() {
        source.refresh_shell();
    }
}

// In this crate's own tests the clock is the test thread's, for the same reason as the count: it stands still until `pass_for_test` moves it.
#[cfg(test)]
thread_local! {
    static CLOCK: std::cell::Cell<std::time::Duration> = const { std::cell::Cell::new(std::time::Duration::ZERO) };
}

/// The time what is kept about the session is kept by: how long this program has run. A test that waits on a slow machine must not find its answer
/// gone for the wall clock's sake, and one that tests the end of the time moves it (`pass_for_test`).
pub fn clock() -> std::time::Duration {
    #[cfg(not(test))]
    return {
        static STARTED: OnceLock<std::time::Instant> = OnceLock::new();
        STARTED.get_or_init(std::time::Instant::now).elapsed()
    };
    #[cfg(test)]
    return CLOCK.with(std::cell::Cell::get);
}

/// Moves this test thread's `clock` on. Only the macOS harness test moves it.
#[cfg(all(test, target_os = "macos"))]
pub(crate) fn pass_for_test(time: std::time::Duration) {
    CLOCK.with(|now| now.set(now.get() + time));
}

/// What the program said about running without the key, by program, environment and `generation`: the time it was said (by `clock`) and the answer.
pub type Choices = std::collections::BTreeMap<(std::path::PathBuf, u64, u64), (std::time::Duration, bool)>;

// In this crate's own tests the answers are the test thread's, like the clock: tests run side by side, and one that moves its clock on must not
// drop the answers another has kept.
#[cfg(test)]
thread_local! {
    static CHOICES: std::cell::RefCell<Choices> = const { std::cell::RefCell::new(Choices::new()) };
}

/// Runs `body` on the answers kept so far, one look at a time.
pub fn with_choices<T>(body: impl FnOnce(&mut Choices) -> T) -> T {
    #[cfg(not(test))]
    return {
        static CHOICES: Mutex<Choices> = Mutex::new(Choices::new());
        body(&mut CHOICES.lock().unwrap_or_else(PoisonError::into_inner))
    };
    #[cfg(test)]
    return CHOICES.with(|kept| body(&mut kept.borrow_mut()));
}

/// Whether a source is installed (the desktop app's start installs the person's).
pub fn installed() -> bool {
    INSTALLED.get().is_some()
}

/// Makes `source` the person's session for every run and every ask of Claude Code from here on, once; false when one was installed already.
pub fn install(source: Box<dyn Session>) -> bool {
    INSTALLED.set(source).is_ok()
}

#[cfg(any(test, feature = "test-support"))]
thread_local! {
    static FOR_TEST: std::cell::RefCell<Option<Vec<(String, String)>>> = const { std::cell::RefCell::new(None) };
}

/// A test's own session for the code `body` runs on this thread, in place of the installed one: what a source found, before the rules above.
#[cfg(any(test, feature = "test-support"))]
pub fn for_test<T>(session: &[(&str, &str)], body: impl FnOnce() -> T) -> T {
    FOR_TEST.with(|held| *held.borrow_mut() = Some(session.iter().map(|(name, value)| ((*name).to_owned(), (*value).to_owned())).collect()));
    let done = body();
    FOR_TEST.with(|held| *held.borrow_mut() = None);
    done
}

/// What a run gets from the person's session on top of rule 42's short environment: empty where no source is installed.
pub fn variables() -> Vec<(String, String)> {
    #[cfg(any(test, feature = "test-support"))]
    if let Some(held) = FOR_TEST.with(|held| held.borrow().clone()) {
        return keep(pass_through(held));
    }
    keep(pass_through(INSTALLED.get().map(|source| source.variables()).unwrap_or_default()))
}

// The secrets among what passes are told to `redact`, so none is in a text the host sends on whole; the values are returned unchanged.
// A value that is a URL carries a secret in its address as well (`user:password@host`, `?key=...`), whatever its name says.
fn keep(passed: Vec<(String, String)>) -> Vec<(String, String)> {
    for (name, value) in &passed {
        if SECRET_HINTS.iter().any(|hint| name.contains(hint)) {
            crate::redact::keep_secret(value);
        }
        for secret in url_secrets(value) {
            crate::redact::keep_secret(secret);
        }
    }
    passed
}

/// The parts of a URL that are secrets: the password of its userinfo and each query value (`redact` keeps the ones of eight characters or more).
/// A value that is not a URL, or a list of them, gives what is in the parts that look like one.
fn url_secrets(value: &str) -> Vec<&str> {
    let mut secrets = Vec::new();
    for part in value.split(|c: char| c.is_whitespace() || c == ',') {
        let Some((_, rest)) = part.split_once("://") else { continue };
        let (before_query, query) = match rest.split_once('?') {
            Some((before, query)) => (before, query.split('#').next().unwrap_or_default()),
            None => (rest.split('#').next().unwrap_or_default(), ""),
        };
        let authority = before_query.split('/').next().unwrap_or_default();
        if let Some((userinfo, _)) = authority.rsplit_once('@') {
            secrets.push(userinfo.split_once(':').map_or(userinfo, |(_, password)| password));
        }
        secrets.extend(query.split('&').filter_map(|pair| pair.split_once('=').map(|(_, query_value)| query_value)));
    }
    secrets
}

/// Variables as a source found them.
type Found = Vec<(String, String)>;

/// The person's session as this computer holds it: the environment this app inherited, launchd's now (macOS), and the login shell's (unix). The three
/// sources are functions, so the order they are laid over each other in, and when each is read, are the same in a test as on a Mac.
pub struct Person {
    inherited: Box<dyn Fn() -> Found + Send + Sync>,
    /// Whether launchd answered (a listing of its environment was read), and what it holds now; `(false, [])` where there is no launchd.
    launchd: Box<dyn Fn() -> (bool, Found) + Send + Sync>,
    shell: Box<dyn Fn() -> Found + Send + Sync>,
    /// What the login shell gave, read at the first look and kept until the person asks again.
    shelled: Mutex<Option<Found>>,
}

impl Person {
    pub fn new() -> Self {
        Self::from_sources(Box::new(inherited_now), Box::new(launchd_now), Box::new(shell_now))
    }

    fn from_sources(
        inherited: Box<dyn Fn() -> Found + Send + Sync>,
        launchd: Box<dyn Fn() -> (bool, Found) + Send + Sync>,
        shell: Box<dyn Fn() -> Found + Send + Sync>,
    ) -> Self {
        Self { inherited, launchd, shell, shelled: Mutex::new(None) }
    }
}

impl Default for Person {
    fn default() -> Self {
        Self::new()
    }
}

impl Session for Person {
    fn variables(&self) -> Found {
        // launchd runs none of the person's code, so it is read at every look: it is what makes `launchctl setenv` and `unsetenv` take effect. Where it
        // answered it is the environment an app opened now would inherit, so it stands in place of this app's own copy, taken at its start.
        let (answered, launched) = (self.launchd)();
        let mut all = if answered { Vec::new() } else { (self.inherited)() };
        all.extend(launched);
        // The login shell runs the person's startup files (a Keychain, a password manager, a prompt): once per launch, on the first look, and again only
        // when they ask (`refresh_shell`), never because a screen polls.
        let mut shelled = self.shelled.lock().unwrap_or_else(PoisonError::into_inner);
        all.extend(shelled.get_or_insert_with(|| (self.shell)()).iter().cloned());
        all
    }

    fn refresh_shell(&self) {
        *self.shelled.lock().unwrap_or_else(PoisonError::into_inner) = None;
    }
}

fn inherited_now() -> Found {
    std::env::vars_os().filter_map(|(name, value)| Some((name.into_string().ok()?, value.into_string().ok()?))).filter(|(name, _)| is_named(name)).collect()
}

#[cfg(target_os = "macos")]
fn launchd_now() -> (bool, Found) {
    launchd::variables()
}

#[cfg(not(target_os = "macos"))]
fn launchd_now() -> (bool, Found) {
    (false, Vec::new())
}

#[cfg(unix)]
fn shell_now() -> Found {
    shell::variables()
}

#[cfg(not(unix))]
fn shell_now() -> Found {
    Vec::new()
}

/// What launchd's user domain holds now: `launchctl getenv` for each name `launchctl print` lists that is one of Claude Code's, and for the few a
/// gateway is set up with, in case the listing's form changes. launchd is where `launchctl setenv` puts a variable for every app opened after it.
#[cfg(target_os = "macos")]
mod launchd {
    use std::process::{Command, Stdio};
    use std::time::Duration;

    use super::{Found, is_named};

    const LAUNCHCTL: &str = "/bin/launchctl";
    const BUDGET: Duration = Duration::from_secs(5);
    const CORE: [&str; 6] =
        ["ANTHROPIC_BASE_URL", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN", "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX"];

    /// Whether the listing of launchd's environment was read, and what launchd holds. The few names of a gateway are asked for whether or not it was.
    pub(super) fn variables() -> (bool, Found) {
        let Some(uid) = current_uid() else { return (false, Vec::new()) };
        let mut names: Vec<String> = CORE.iter().map(|name| (*name).to_owned()).collect();
        let listed = run(&["print", &format!("gui/{uid}")]).as_deref().and_then(environment_names);
        let answered = listed.is_some();
        names.extend(listed.into_iter().flatten().filter(|name| is_named(name)).take(256));
        names.sort();
        names.dedup();
        // One budget for all the names: past it what was read so far is returned, so a launchd that answers slowly never holds a look for minutes.
        let started = std::time::Instant::now();
        let found = names
            .into_iter()
            .take_while(|_| started.elapsed() < BUDGET)
            .filter_map(|name| {
                let value = run(&["getenv", &name])?;
                let value = value.strip_suffix('\n').unwrap_or(&value).to_owned();
                (!value.is_empty()).then_some((name, value))
            })
            .collect();
        (answered, found)
    }

    // The names in the `environment = { ... }` block of `launchctl print gui/<uid>` (each line is `NAME => value`); only names are read from it. `None`
    // where the listing has no such block: it did not answer.
    pub(super) fn environment_names(listing: &str) -> Option<Vec<String>> {
        let mut inside = false;
        let mut answered = false;
        let mut names = Vec::new();
        for line in listing.lines() {
            let line = line.trim();
            if line.starts_with("environment = {") {
                inside = true;
                answered = true;
            } else if inside && line == "}" {
                inside = false;
            } else if inside && let Some((name, _)) = line.split_once(" => ") {
                names.push(name.trim().to_owned());
            }
        }
        answered.then_some(names)
    }

    fn run(args: &[&str]) -> Option<String> {
        // What it printed, whatever its exit: a long listing is read as far as the first 64 KiB, where the environment is, and the rest dropped.
        crate::harness::capture_output(Command::new(LAUNCHCTL).args(args).env_clear().stdin(Stdio::null()), Duration::from_secs(5)).map(|(printed, _)| printed)
    }

    // The person's user id, from `id -u`: the domain `gui/<uid>` is the one the person's apps are started in.
    fn current_uid() -> Option<String> {
        let printed = crate::harness::capture(Command::new("/usr/bin/id").arg("-u").env_clear(), Duration::from_secs(5))?;
        let uid = printed.trim();
        (!uid.is_empty() && uid.bytes().all(|byte| byte.is_ascii_digit())).then(|| uid.to_owned())
    }
}

/// What the person's login shell exports: the shell runs as `$SHELL -l -i -c`, and its environment is read.
#[cfg(unix)]
mod shell {
    use std::fs;
    use std::os::unix::fs::DirBuilderExt;
    use std::path::{Path, PathBuf};
    use std::process::{Command, Stdio};
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::time::Duration;

    use super::{Found, is_named};

    const BEGIN: &str = "@@sylo-env-begin@@";
    // Printed after the environment: the answer is whole when it is read, whatever a startup file left holding the shell's output.
    const END: &str = "@@sylo-env-end@@";
    const LIMIT: Duration = Duration::from_secs(5);

    pub(super) fn variables() -> Found {
        let Some(shell) = login_shell().filter(|shell| listed(Path::new(shell))) else { return Vec::new() };
        run(Path::new(&shell), LIMIT)
    }

    // The person's shell: `$SHELL`, which an app opened from the Dock may not have, else the one their account is set up with.
    fn login_shell() -> Option<String> {
        std::env::var("SHELL").ok().filter(|shell| !shell.is_empty()).or_else(account_shell)
    }

    // The shell field of the account's entry (`getpwuid_r`).
    fn account_shell() -> Option<String> {
        use std::ffi::CStr;
        let mut buffer = vec![0 as libc::c_char; 4096];
        // SAFETY: `passwd` is plain data that `getpwuid_r` fills in; all-zero bytes are a valid value of it (null pointers and zero integers).
        #[allow(unsafe_code)]
        let mut entry: libc::passwd = unsafe { std::mem::zeroed() };
        let mut found: *mut libc::passwd = std::ptr::null_mut();
        // SAFETY: `entry`, `buffer` (with its length) and `found` are live and exclusively ours for the call; the uid is `getuid`'s, which takes nothing.
        #[allow(unsafe_code)]
        let status = unsafe { libc::getpwuid_r(libc::getuid(), &mut entry, buffer.as_mut_ptr(), buffer.len(), &mut found) };
        if status != 0 || found.is_null() || entry.pw_shell.is_null() {
            return None;
        }
        // SAFETY: on success `pw_shell` points at a NUL-terminated string inside `buffer`, which lives to the end of this function.
        #[allow(unsafe_code)]
        let shell = unsafe { CStr::from_ptr(entry.pw_shell) };
        shell.to_str().ok().filter(|shell| !shell.is_empty()).map(str::to_owned)
    }

    // A folder of this call's own, private to the person and made new: a predictable name in a shared temporary folder is not taken over, and two
    // calls never share one.
    fn scratch() -> Option<PathBuf> {
        static CALLS: AtomicU64 = AtomicU64::new(0);
        let base = std::env::temp_dir();
        let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |since| since.as_nanos());
        (0..8).find_map(|_| {
            let folder = base.join(format!("sylo-shell-{}-{}-{nanos}", std::process::id(), CALLS.fetch_add(1, Ordering::SeqCst)));
            // Not recursive: it fails if the name is already there.
            fs::DirBuilder::new().mode(0o700).create(&folder).is_ok().then_some(folder)
        })
    }

    // The shell run as a login shell with no input, in an empty folder of its own (so a startup file that looks at its folder finds nothing of the
    // person's), with the short environment a login starts with, and its answer read between the markers. It runs in a process group of its own,
    // which is ended at the limit.
    pub(super) fn run(shell: &Path, limit: Duration) -> Found {
        let Some(folder) = scratch() else { return Vec::new() };
        // Whatever its exit: the answer is read between the markers, or not at all.
        let printed = crate::harness::capture_until(
            Command::new(shell)
                .args(["-l", "-i", "-c", &format!("printf '\\n{BEGIN}\\n'; /usr/bin/env -0; printf '\\n{END}\\n'")])
                .current_dir(&folder)
                .env_clear()
                .envs(std::env::vars().filter(|(name, _)| matches!(name.as_str(), "HOME" | "USER" | "LOGNAME" | "SHELL" | "PATH" | "TMPDIR" | "LANG")))
                .env("TERM", "dumb")
                .stdin(Stdio::null()),
            limit,
            Some(END),
        );
        let _ = fs::remove_dir(&folder);
        printed.map(|(printed, _)| parse(&printed)).unwrap_or_default()
    }

    // Only a shell the system lists, as a regular file: `$SHELL` is the person's, but the host does not run whatever a variable names.
    fn listed(shell: &Path) -> bool {
        let Ok(real) = fs::canonicalize(shell) else { return false };
        let Ok(list) = fs::read_to_string("/etc/shells") else { return false };
        fs::metadata(&real).is_ok_and(|metadata| metadata.is_file())
            && list.lines().map(str::trim).filter(|line| line.starts_with('/')).any(|line| fs::canonicalize(line).is_ok_and(|listed| listed == real))
    }

    #[cfg(test)]
    pub(super) fn scratch_for_test() -> Option<PathBuf> {
        scratch()
    }

    #[cfg(test)]
    pub(super) fn account_shell_for_test() -> Option<String> {
        account_shell()
    }

    // `env -0` between the markers: NUL-separated `NAME=value`, of which the names that pass are kept.
    pub(super) fn parse(printed: &str) -> Found {
        let Some((_, after)) = printed.split_once(BEGIN) else { return Vec::new() };
        let after = after.trim_start_matches('\n');
        // Without the end marker the output was cut (at 64 KiB, or the shell was ended): its last entry may be a part of one, so it is dropped.
        let (answer, whole) = after.split_once(END).map_or((after, false), |(answer, _)| (answer, true));
        let mut entries: Vec<&str> = answer.split('\0').collect();
        if !whole {
            entries.pop();
        }
        entries
            .into_iter()
            .filter_map(|entry| entry.split_once('='))
            .filter(|(name, _)| is_named(name))
            .map(|(name, value)| (name.to_owned(), value.to_owned()))
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::{Person, Session, for_test, is_named, pass_through, variables};

    fn passed(session: &[(&str, &str)]) -> Vec<String> {
        pass_through(session.iter().map(|(name, value)| ((*name).to_owned(), (*value).to_owned()))).into_iter().map(|(name, _)| name).collect()
    }

    #[test]
    fn the_gateway_the_key_and_the_token_pass_by_name() {
        let session = [
            ("ANTHROPIC_BASE_URL", "http://127.0.0.1:9"),
            ("ANTHROPIC_AUTH_TOKEN", "t"),
            ("ANTHROPIC_API_KEY", "k"),
            ("ANTHROPIC_DEFAULT_OPUS_MODEL", "m"),
            ("CLAUDE_CODE_OAUTH_TOKEN", "o"),
            ("CLAUDE_CODE_API_KEY_HELPER_TTL_MS", "1"),
            ("HTTPS_PROXY", "http://p"),
            ("NODE_EXTRA_CA_CERTS", "/etc/ca.pem"),
            ("https_proxy", "http://p"),
            ("VERTEX_REGION_CLAUDE_5_5_OPUS", "us-east5"),
        ];
        assert_eq!(passed(&session).len(), session.len(), "{:?}", passed(&session));
    }

    // Rule 42: the run's environment is the person's own, whatever the names: another tool's key, the settings folders, a cloud provider's credentials.
    #[test]
    fn everything_of_the_session_passes_by_any_name() {
        let session = [
            ("CLAUDE_CONFIG_DIR", "/Users/x/.claude-work"),
            ("CODEX_HOME", "/Users/x/.codex-work"),
            ("OPENAI_API_KEY", "o"),
            ("OPENAI_BASE_URL", "http://gw"),
            ("GITHUB_TOKEN", "g"),
            ("AWS_ACCESS_KEY_ID", "a"),
            ("AWS_PROFILE", "p"),
            ("GOOGLE_APPLICATION_CREDENTIALS", "/g.json"),
            ("NODE_OPTIONS", "--max-old-space-size=4096"),
            ("PATH", "/Users/x/bin:/usr/bin"),
            ("BROWSER", "open"),
            ("MYANTHROPIC_API_KEY", "x"),
        ];
        assert_eq!(passed(&session).len(), session.len(), "{:?}", passed(&session));
    }

    // What is Sylo's own, or only marks the app's own start or a parent session, is never passed.
    #[test]
    fn what_is_sylos_own_never_passes() {
        let session = [
            ("SYLO_TOKEN", "s"),
            ("SYLO_REMOTE_SETUP", "/x"),
            ("SYLO_LIVE_DEV_TOKEN", "d"),
            ("TAURI_ENV_X", "t"),
            ("CLAUDECODE", "1"),
            ("CLAUDE_CODE_ENTRYPOINT", "cli"),
            ("CLAUDE_CODE_SSE_PORT", "1"),
            ("CLAUDE_CODE_MESSAGING_TOKEN", "m"),
            ("__CFBundleIdentifier", "im.sylo.app"),
            ("XPC_SERVICE_NAME", "application.im.sylo"),
            ("PWD", "/tmp/x"),
            ("OLDPWD", "/"),
            ("SHLVL", "1"),
            ("_", "/usr/bin/env"),
            ("A B", "bad name"),
        ];
        assert_eq!(passed(&session), Vec::<String>::new());
    }

    #[test]
    fn a_later_source_wins_and_odd_values_are_dropped() {
        let all = pass_through([
            ("ANTHROPIC_BASE_URL".to_owned(), "http://a".to_owned()),
            ("ANTHROPIC_BASE_URL".to_owned(), "http://b".to_owned()),
            ("ANTHROPIC_AUTH_TOKEN".to_owned(), String::new()),
            ("ANTHROPIC_API_KEY".to_owned(), "x\u{7}y".to_owned()),
            ("ANTHROPIC_CUSTOM_HEADERS".to_owned(), "A: 1\nB: 2".to_owned()),
            ("ANTHROPIC_BETAS".to_owned(), "x".repeat(20_000)),
        ]);
        assert_eq!(all, [("ANTHROPIC_BASE_URL".to_owned(), "http://b".to_owned()), ("ANTHROPIC_CUSTOM_HEADERS".to_owned(), "A: 1\nB: 2".to_owned())]);
    }

    #[test]
    fn a_source_passes_the_names_the_rules_allow() {
        assert!(is_named("ANTHROPIC_BASE_URL") && is_named("AWS_PROFILE") && is_named("https_proxy") && is_named("HOME") && is_named("CODEX_HOME"));
        assert!(!is_named("SYLO_X") && !is_named("A B") && !is_named(""));
    }

    #[test]
    fn nothing_is_installed_by_default() {
        assert!(variables().is_empty());
        for_test(&[("ANTHROPIC_BASE_URL", "http://x")], || assert_eq!(variables(), [("ANTHROPIC_BASE_URL".to_owned(), "http://x".to_owned())]));
        assert!(variables().is_empty());
    }

    #[test]
    fn a_secret_that_passes_is_told_to_redact() {
        let secret = "gw-secret-value-0123456789";
        for_test(&[("ANTHROPIC_AUTH_TOKEN", secret)], || {
            assert_eq!(variables().len(), 1);
        });
        assert!(!crate::redact::mask(&format!("the program said {secret} on stderr")).contains(secret));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn launchds_listing_gives_names_and_nothing_of_the_values() {
        let listing = "gui/501 = {\n\ttype = login\n\tenvironment = {\n\t\tANTHROPIC_AUTH_TOKEN => value\n\t\tSSH_AUTH_SOCK => /x\n\t}\n\tother = {\n\t\tnot_env => 1\n\t}\n}\n";
        assert_eq!(super::launchd::environment_names(listing), Some(vec!["ANTHROPIC_AUTH_TOKEN".to_owned(), "SSH_AUTH_SOCK".to_owned()]));
        assert_eq!(super::launchd::environment_names("gui/501 = {\n\ttype = login\n}\n"), None, "a listing without the block did not answer");
    }

    // A login shell that is a script: it runs its startup (prints a banner, exports a gateway's variables and some that are not Claude Code's) and then the
    // command it is given, as a shell does.
    #[cfg(unix)]
    #[test]
    fn a_login_shell_that_exports_a_gateway_in_its_startup_is_read_and_one_that_hangs_is_not_waited_for() {
        use std::os::unix::fs::PermissionsExt;
        let folder = crate::testing::TempDir::new("env-shell");
        let write = |name: &str, body: &str| {
            let path = folder.path().join(name);
            std::fs::write(&path, format!("#!/bin/sh\n{body}\n")).expect("a script");
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).expect("executable");
            path
        };
        let shell = write(
            "rc-shell",
            "echo 'Last login: today'; export ANTHROPIC_BASE_URL=http://gw.invalid ANTHROPIC_AUTH_TOKEN=fake-gateway-token CLAUDE_CODE_USE_BEDROCK=1 AWS_REGION=us-east-1 GITHUB_TOKEN=nope\n[ \"$1 $2\" = '-l -i' ] || exit 9\nexec /bin/sh -c \"$4\"",
        );
        let found = super::shell::run(&shell, std::time::Duration::from_secs(10));
        let found = super::pass_through(found);
        for (name, value) in [
            ("ANTHROPIC_AUTH_TOKEN", "fake-gateway-token"),
            ("ANTHROPIC_BASE_URL", "http://gw.invalid"),
            ("AWS_REGION", "us-east-1"),
            ("CLAUDE_CODE_USE_BEDROCK", "1"),
            ("GITHUB_TOKEN", "nope"),
        ] {
            assert!(found.contains(&(name.to_owned(), value.to_owned())), "{name} is in the shell's environment: {found:?}");
        }
        // A shell whose startup never ends is given up on at the limit, and nothing comes of it.
        let hanging = write("hang-shell", "sleep 30");
        let started = std::time::Instant::now();
        assert!(super::shell::run(&hanging, std::time::Duration::from_millis(400)).is_empty());
        assert!(started.elapsed() < std::time::Duration::from_secs(60));
    }

    #[cfg(unix)]
    #[test]
    fn the_login_shells_answer_is_read_between_the_markers() {
        let printed = "banner from a startup file\nANTHROPIC_API_KEY=ignored\n\n@@sylo-env-begin@@\nHOME=/Users/x\0ANTHROPIC_BASE_URL=http://g\0PATH=/x\0AWS_REGION=r\0multi=line\nvalue\0";
        let found = super::shell::parse(printed);
        assert_eq!(
            found,
            [
                ("HOME".to_owned(), "/Users/x".to_owned()),
                ("ANTHROPIC_BASE_URL".to_owned(), "http://g".to_owned()),
                ("PATH".to_owned(), "/x".to_owned()),
                ("AWS_REGION".to_owned(), "r".to_owned()),
                ("multi".to_owned(), "line\nvalue".to_owned())
            ]
        );
        // An answer cut before its end marker drops its last entry, which may be a part of one.
        let cut = super::shell::parse("\n@@sylo-env-begin@@\nAWS_REGION=r\0ANTHROPIC_BASE_URL=http://g\0PATH=/usr/lo");
        assert_eq!(cut, [("AWS_REGION".to_owned(), "r".to_owned()), ("ANTHROPIC_BASE_URL".to_owned(), "http://g".to_owned())]);
        assert!(super::shell::parse("no marker at all\0ANTHROPIC_API_KEY=x\0").is_empty());
    }
    fn pairs(list: &[(&str, &str)]) -> Vec<(String, String)> {
        list.iter().map(|(name, value)| ((*name).to_owned(), (*value).to_owned())).collect()
    }

    // The three sources laid over each other: this app's own copy, then launchd's, then the login shell's.
    #[test]
    fn a_source_later_in_the_order_wins_and_an_empty_one_removes_the_name() {
        let person = |launchd_answered: bool, shell: &'static [(&'static str, &'static str)]| {
            Person::from_sources(
                Box::new(|| pairs(&[("ANTHROPIC_BASE_URL", "http://inherited"), ("ANTHROPIC_AUTH_TOKEN", "inherited-token")])),
                Box::new(move || (launchd_answered, pairs(&[("ANTHROPIC_BASE_URL", "http://launchd")]))),
                Box::new(move || pairs(shell)),
            )
        };
        // inherited < launchd < shell
        let all = pass_through(person(false, &[("ANTHROPIC_BASE_URL", "http://shell")]).variables());
        assert_eq!(all, pairs(&[("ANTHROPIC_AUTH_TOKEN", "inherited-token"), ("ANTHROPIC_BASE_URL", "http://shell")]));
        let all = pass_through(person(false, &[]).variables());
        assert_eq!(all, pairs(&[("ANTHROPIC_AUTH_TOKEN", "inherited-token"), ("ANTHROPIC_BASE_URL", "http://launchd")]));
        // Where launchd answered, it is the environment now: a name it no longer holds (unset after this app opened) is not passed from the old copy.
        let all = pass_through(person(true, &[]).variables());
        assert_eq!(all, pairs(&[("ANTHROPIC_BASE_URL", "http://launchd")]));
        // A shell that exports a name empty switches off what launchd holds.
        let all = pass_through(person(true, &[("ANTHROPIC_BASE_URL", "")]).variables());
        assert_eq!(all, Vec::<(String, String)>::new());
    }

    // The login shell runs the person's startup files: once per launch, again only when the person asks.
    #[test]
    fn the_login_shell_is_read_once_and_again_only_when_the_person_asks() {
        use std::sync::Arc;
        use std::sync::atomic::{AtomicUsize, Ordering};
        let reads = Arc::new(AtomicUsize::new(0));
        let counted = Arc::clone(&reads);
        let person = Person::from_sources(
            Box::new(Vec::new),
            Box::new(|| (false, Vec::new())),
            Box::new(move || {
                counted.fetch_add(1, Ordering::SeqCst);
                pairs(&[("ANTHROPIC_BASE_URL", "http://shell")])
            }),
        );
        for _ in 0..5 {
            assert_eq!(pass_through(person.variables()), pairs(&[("ANTHROPIC_BASE_URL", "http://shell")]));
        }
        assert_eq!(reads.load(Ordering::SeqCst), 1, "looks that come often, from a screen that polls, do not run the person's startup files");
        person.refresh_shell();
        let _ = person.variables();
        let _ = person.variables();
        assert_eq!(reads.load(Ordering::SeqCst), 2, "the person's own Turn on or Check again reads it once more");
        // launchd's is read at every look.
        let looks = Arc::new(AtomicUsize::new(0));
        let counted = Arc::clone(&looks);
        let person = Person::from_sources(
            Box::new(Vec::new),
            Box::new(move || {
                counted.fetch_add(1, Ordering::SeqCst);
                (true, Vec::new())
            }),
            Box::new(Vec::new),
        );
        let _ = (person.variables(), person.variables(), person.variables());
        assert_eq!(looks.load(Ordering::SeqCst), 3);
    }

    #[test]
    fn asking_again_is_counted_so_what_is_kept_about_the_session_can_follow_it() {
        let before = super::generation();
        super::refresh_shell();
        assert!(super::generation() > before);
    }

    #[test]
    fn a_secret_in_an_address_is_told_to_redact() {
        let (password, query, token) = ("p4ssw0rd-in-a-proxy-url", "gw-query-secret-0123456789", "ghp_user_is_the_secret_0123");
        for_test(
            &[
                ("HTTPS_PROXY", &format!("http://someone:{password}@proxy.invalid:3128")),
                ("ANTHROPIC_BASE_URL", &format!("https://gw.invalid/v1?team=short&key={query}#frag")),
                ("ALL_PROXY", &format!("http://{token}@proxy.invalid")),
            ],
            || assert_eq!(variables().len(), 3),
        );
        for secret in [password, query, token] {
            assert!(!crate::redact::mask(&format!("it could not reach {secret} just now")).contains(secret), "{secret}");
        }
        assert_eq!(super::url_secrets("http://u:pw@h/p?a=1&b=2"), ["pw", "1", "2"]);
        assert!(super::url_secrets("no url here, /usr/bin:/bin").is_empty());
    }

    #[cfg(unix)]
    fn script(folder: &crate::testing::TempDir, name: &str, body: &str) -> std::path::PathBuf {
        use std::os::unix::fs::PermissionsExt;
        let path = folder.path().join(name);
        std::fs::write(&path, format!("#!/bin/sh\n{body}\n")).expect("a script");
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).expect("executable");
        path
    }

    #[cfg(unix)]
    fn pid_gone(pid: &str) -> bool {
        let start = std::time::Instant::now();
        while start.elapsed() < std::time::Duration::from_secs(60) {
            let alive = std::process::Command::new("/bin/kill")
                .args(["-s", "0", pid])
                .stderr(std::process::Stdio::null())
                .status()
                .is_ok_and(|status| status.success());
            if !alive {
                return true;
            }
            std::thread::sleep(std::time::Duration::from_millis(50));
        }
        false
    }

    // A startup that blocks (a prompt for a password, a helper that waits) is ended whole at the limit, not only the shell.
    #[cfg(unix)]
    #[test]
    fn what_a_hung_login_shell_started_is_ended_with_it() {
        let folder = crate::testing::TempDir::new("env-shell-group");
        let pidfile = folder.path().join("child.pid");
        let shell = script(&folder, "hang-shell", &format!("sleep 300 &\necho $! > {}\nwait", pidfile.display()));
        let started = std::time::Instant::now();
        // The limit is long enough for a loaded host to start the shell and have it write its helper's pid before it is ended (a hung shell is ended at it, whatever it is).
        assert!(super::shell::run(&shell, std::time::Duration::from_secs(8)).is_empty());
        assert!(started.elapsed() < std::time::Duration::from_secs(60));
        let pid = std::fs::read_to_string(&pidfile).expect("the helper's pid");
        assert!(pid_gone(pid.trim()), "the helper the shell started outlived the limit");
    }

    // A startup file that leaves a job holding the shell's output does not make a finished shell look hung, and its answer is not thrown away.
    #[cfg(unix)]
    #[test]
    fn a_background_job_holding_the_output_does_not_drop_a_good_answer() {
        let folder = crate::testing::TempDir::new("env-shell-job");
        let pidfile = folder.path().join("job.pid");
        let shell = script(
            &folder,
            "job-shell",
            &format!(
                "( sleep 300 & echo $! > {} )\nexport ANTHROPIC_BASE_URL=http://gw.invalid\n[ \"$1 $2\" = '-l -i' ] || exit 9\nexec /bin/sh -c \"$4\"",
                pidfile.display()
            ),
        );
        let started = std::time::Instant::now();
        // The answer comes as soon as the shell is done; the limit is a ceiling far above what a loaded host takes, and the elapsed bound is under it.
        let found = super::shell::run(&shell, std::time::Duration::from_secs(120));
        assert!(started.elapsed() < std::time::Duration::from_secs(100), "the answer was waited for until the limit");
        assert!(pass_through(found).contains(&("ANTHROPIC_BASE_URL".to_owned(), "http://gw.invalid".to_owned())));
        let pid = std::fs::read_to_string(&pidfile).expect("the job's pid");
        assert!(pid_gone(pid.trim()), "the job outlived the read");
    }

    // Each read has a folder of its own, made new and private to the person.
    #[cfg(unix)]
    #[test]
    fn each_read_of_the_shell_has_a_private_folder_of_its_own() {
        use std::os::unix::fs::PermissionsExt;
        let first = super::shell::scratch_for_test().expect("a folder");
        let second = super::shell::scratch_for_test().expect("another");
        assert_ne!(first, second);
        for folder in [&first, &second] {
            assert_eq!(std::fs::metadata(folder).expect("it exists").permissions().mode() & 0o777, 0o700);
            std::fs::remove_dir(folder).expect("removed");
        }
    }

    #[cfg(unix)]
    #[test]
    fn the_account_has_a_shell_for_when_the_environment_names_none() {
        assert!(super::shell::account_shell_for_test().is_some_and(|shell| shell.starts_with('/')));
    }
}
