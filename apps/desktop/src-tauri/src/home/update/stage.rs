//! Getting a newer build ready on a Mac that hosts, before anything of the running one is touched. In this order, and each step only once
//! the one before passed:
//!
//! 1. **The channel's signature** over the archive, against the key compiled into the running app, signed for the version the feed named
//!    (`feed::signed_for`).
//! 2. **Unpacked** into a fresh private folder of the agent's (0700) on the installed app's own volume, by plain names only, one bundle
//!    (`updates::unpack_bundle`).
//! 3. **This app's own code**: the unpacked bundle itself, the very files that will be installed, must be intact, checked strictly, and
//!    satisfy the running app's designated requirement (the same team and identifier) (`updates::this_apps`), and say the version it was
//!    signed for.
//! 4. **Its runtime component**: only now is any of it run, once, as `--home-prefetch`, with an environment of `HOME` and `TMPDIR` alone (no
//!    keeper socket, no secret: those are never in the environment, and the agent's secret is in its memory alone). It makes its own pinned
//!    workerd ready beside the running one, deleting nothing (`component::prefetch`), and prints its version and nothing else, which must be
//!    exactly the version signed for. So the running app never needs to know the new pin, and the new build has run on this Mac before it is
//!    installed.

use std::ffi::OsStr;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use super::feed::{self, Offer, Unsigned};
use super::record::Code;

/// The argument the new build is run with to make its component ready.
pub const PREFETCH_ARG: &str = "--home-prefetch";
/// How long the new build may take to make its component ready: a download of about 33 MB, given the component's own 15 minutes.
pub const PREFETCH_WAIT: Duration = Duration::from_secs(20 * 60);
/// The most the new build may print.
const MAX_OUTPUT: u64 = 256;

/// A newer build, unpacked, checked and with its component ready: what the agent installs.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Staged {
    pub version: String,
    pub bundle: PathBuf,
}

/// The checks, which the tests stand in for.
pub struct Checks<'a> {
    /// The channel's key compiled into the running app.
    pub key: &'a str,
    /// Whether a bundle is this app's own code (`updates::this_apps`).
    pub this_apps: &'a dyn Fn(&Path) -> bool,
    /// A bundle's version as its Info.plist says.
    pub version_of: &'a dyn Fn(&Path) -> Option<String>,
    /// Runs the bundle's `--home-prefetch` for the version it must print.
    pub prefetch: &'a dyn Fn(&Path, &str) -> Result<(), Code>,
}

/// Checks `archive` for `offer` and stages it in `folder` (fresh, private): the steps above, in order.
pub fn stage(archive: &[u8], offer: &Offer, checks: &Checks<'_>, folder: &Path) -> Result<Staged, Code> {
    feed::signed_for(archive, &offer.signature, checks.key, &offer.version).map_err(|unsigned| match unsigned {
        Unsigned::Unreadable | Unsigned::Wrong | Unsigned::OtherVersion => Code::Signature,
    })?;
    if folder.exists() {
        std::fs::remove_dir_all(folder).map_err(|_| Code::Install)?;
    }
    crate::home::private_folder(folder).map_err(|_| Code::Install)?;
    let bundle = crate::updates::unpack_bundle(archive, folder).ok_or(Code::Publisher)?;
    if !(checks.this_apps)(&bundle) || (checks.version_of)(&bundle).as_deref() != Some(offer.version.as_str()) {
        return Err(Code::Publisher);
    }
    (checks.prefetch)(&bundle, &offer.version)?;
    Ok(Staged { version: offer.version.clone(), bundle })
}

/// The program inside `bundle` that this one is: `Contents/MacOS/<this program's name>`.
pub fn program_in(bundle: &Path, name: &OsStr) -> PathBuf {
    bundle.join("Contents").join("MacOS").join(name)
}

/// Runs `program --home-prefetch` with only `HOME` and `TMPDIR` set, within `wait`, and checks it printed exactly `version` and a newline,
/// and ended well.
pub fn run_prefetch(program: &Path, version: &str, wait: Duration) -> Result<(), Code> {
    let mut command = Command::new(program);
    command.arg(PREFETCH_ARG).env_clear().stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null());
    for name in ["HOME", "TMPDIR"] {
        if let Some(value) = std::env::var_os(name) {
            command.env(name, value);
        }
    }
    let mut child = command.spawn().map_err(|_| Code::Component)?;
    let started = Instant::now();
    let ended = loop {
        match child.try_wait() {
            Ok(Some(status)) => break Some(status),
            Ok(None) if started.elapsed() < wait => std::thread::sleep(Duration::from_millis(200)),
            _ => break None,
        }
    };
    let Some(status) = ended else {
        let _ = child.kill();
        let _ = child.wait();
        return Err(Code::Component);
    };
    let mut printed = Vec::new();
    if let Some(out) = child.stdout.take() {
        let _ = out.take(MAX_OUTPUT + 1).read_to_end(&mut printed);
    }
    if status.success() && printed == format!("{version}\n").as_bytes() { Ok(()) } else { Err(Code::Component) }
}
