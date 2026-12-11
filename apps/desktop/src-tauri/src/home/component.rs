//! The runtime component: the one program the agent runs, workerd, which a home downloads when it first needs it instead of every copy of the app
//! carrying it. Nothing else on disk is ever executed, and this is checked before every start, not only after the download:
//!
//! - **Pinned by this build** (`PINNED`, from `pin`): the version and the SHA-256 of the code of each program (each Mac architecture's, and
//!   Windows' on x64) are compiled into the app, so an app only ever runs the runtime it was built and tested with. A build that pins none hosts
//!   nothing (`Code::NoComponent`), and a channel's build can't pin none. The digest is of the program's code as we sign it (`code_digest`), so it
//!   is fixed by Cloudflare's program and the signature is the system's to check.
//! - **Downloaded from this channel** (`Link`): `<channel's link host>/download/home/<version>/workerd-<darwin-arm64|darwin-x64|windows-x64>.gz`
//!   with its `.sig` beside it, the channel's minisign key's signature as the updater takes one (base64 of the signature file), over the system's
//!   own TLS. Checked against the channel's key and then the pinned digest before it is unpacked into place: `runtime/<version>/workerd` (on
//!   Windows `workerd.exe`), in a folder only the person reaches. A build with no channel downloads nothing.
//! - **Vouched for before every exec** (`verify`): the file and every folder above it in `runtime/` are the person's own, not links, and reachable
//!   by no one else; its code's SHA-256 is the pinned one, and nothing follows its signature; and its signature is ours, as each system checks
//!   one (`macos`: Security, this app's team and the runtime's own identifier and entitlements; `windows`: Authenticode, by the publisher this
//!   build names, where it names one).
//! - A component that fails its check is removed and downloaded again, once; failing again, the home says `component_refused`.
//!
//! Only `verify` makes a `Verified` (and on Windows a developer's build, for the program it is told: `windows::given`), and the supervisor execs
//! nothing else.

use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::time::Duration;

use crate::updates;

#[cfg(target_os = "macos")]
mod macos;
#[cfg(target_os = "windows")]
mod windows;

#[cfg(target_os = "macos")]
use macos as system;
#[cfg(target_os = "windows")]
use windows as system;

#[cfg(target_os = "macos")]
pub use macos::{IDENTIFIER, JIT, UNSIGNED_EXECUTABLE_MEMORY, entitlements, judge, requirement};
pub(crate) use system::download;
pub use system::{Arch, Check, PROGRAM, code_digest, safe_place, verify};
#[cfg(all(target_os = "windows", debug_assertions))]
pub use windows::given;

/// The most a download may be (workerd is about 33 MB gzipped), and the most it may unpack to (about 130 MB).
const MAX_DOWNLOAD: usize = 96 * 1024 * 1024;
const MAX_UNPACKED: u64 = 256 * 1024 * 1024;
/// How long a download may take, end to end.
const DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(15 * 60);

/// The component a build runs: its version, and the SHA-256 of each program's code: each Mac architecture's and Windows'.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Pin {
    pub version: &'static str,
    pub arm64: [u8; 32],
    pub x64: [u8; 32],
    pub windows_x64: [u8; 32],
}

/// The component this build runs (`pin`). A channel's build always pins one; with none, the agent would host nothing and say so.
pub const PINNED: Option<Pin> = Some(super::pin::PIN);

/// Why a component isn't run.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Refusal {
    /// The file, or a folder above it, is a link, someone else's, reachable by others, or not a plain file.
    Place,
    /// Its code's SHA-256 isn't the one this build pins, or it isn't a program whose code can be read (one Mach-O, or one x64 PE, with nothing
    /// after its signature).
    Digest,
    /// It has no intact code signature.
    Unsigned,
    /// It is signed by another team (or none).
    Team,
    /// It is signed as something other than the runtime.
    Identifier,
    /// It doesn't run under the hardened runtime.
    Runtime,
    /// Its entitlements aren't exactly its architecture's.
    Entitlements,
    /// Security found it doesn't satisfy the runtime's requirement.
    Requirement,
    /// This app is signed by no team, so it can vouch for no component.
    AppUnsigned,
    /// The download isn't signed by this channel's key.
    Signature,
    /// The download didn't complete.
    Download,
    /// The download, or what it unpacks to, is larger than any runtime is.
    TooLarge,
    /// The download isn't a gzip of one file.
    Unpack,
    /// The program couldn't be put in its place.
    Write,
    /// There is none on disk, and this build has nowhere to download one from (no channel, or a channel with no key yet).
    NoSource,
    /// Its Authenticode signature is valid but not the publisher's this build names.
    Publisher,
}

impl Refusal {
    /// The reason's number, for the log's fields.
    pub const fn number(self) -> u64 {
        match self {
            Self::Place => 1,
            Self::Digest => 2,
            Self::Unsigned => 3,
            Self::Team => 4,
            Self::Identifier => 5,
            Self::Runtime => 6,
            Self::Entitlements => 7,
            Self::Requirement => 8,
            Self::AppUnsigned => 9,
            Self::Signature => 10,
            Self::Download => 11,
            Self::TooLarge => 12,
            Self::Unpack => 13,
            Self::Write => 14,
            Self::NoSource => 15,
            Self::Publisher => 16,
        }
    }

    /// Whether the download itself failed, rather than a check of what came.
    pub const fn is_download(self) -> bool {
        matches!(self, Self::Download)
    }
}

/// A component that passed every check just now: the only thing the supervisor runs.
#[derive(Debug, PartialEq, Eq)]
pub struct Verified {
    path: PathBuf,
    version: String,
}

impl Verified {
    pub fn path(&self) -> &Path {
        &self.path
    }

    pub fn version(&self) -> &str {
        &self.version
    }

    /// A program the tests run as the runtime, unchecked: never in the app.
    #[cfg(test)]
    pub fn unchecked(path: &Path, version: &str) -> Self {
        Self { path: path.to_path_buf(), version: String::from(version) }
    }
}

/// Where the component's files come from: the channel's link Worker in the app, a test's files in the tests.
pub trait Source {
    /// The file `name` of the component's version.
    fn get(&self, name: &str) -> Result<Vec<u8>, Refusal>;
}

/// Checks `archive` against the channel key `key` (base64 of minisign's public key file) with `signature` (base64 of the signature file).
fn signed_by_channel(archive: &[u8], signature: &[u8], key: &str) -> Result<(), Refusal> {
    let text =
        |base64: &[u8]| std::str::from_utf8(base64).ok().and_then(|text| updates::base64_decode(text.trim())).and_then(|bytes| String::from_utf8(bytes).ok());
    let key = text(key.as_bytes()).and_then(|key| minisign_verify::PublicKey::decode(&key).ok()).ok_or(Refusal::Signature)?;
    let signature = text(signature).and_then(|signature| minisign_verify::Signature::decode(&signature).ok()).ok_or(Refusal::Signature)?;
    // As the updater checks the app's archive: the signature over the file or over its BLAKE2b hash, as minisign makes either.
    key.verify(archive, &signature, true).map_err(|_| Refusal::Signature)
}

/// Unpacks a gzip of one program, refusing one that unpacks to more than any runtime is.
fn unpacked(archive: &[u8]) -> Result<Vec<u8>, Refusal> {
    let mut program = Vec::new();
    flate2::read::GzDecoder::new(archive).take(MAX_UNPACKED + 1).read_to_end(&mut program).map_err(|_| Refusal::Unpack)?;
    if u64::try_from(program.len()).map_err(|_| Refusal::TooLarge)? > MAX_UNPACKED {
        return Err(Refusal::TooLarge);
    }
    Ok(program)
}

/// Downloads the pinned component for `arch` from `source` into `folder`, checked against the channel's `key` and the pinned digest before
/// anything is written.
pub fn fetch(source: &dyn Source, pin: &Pin, arch: Arch, key: &str, folder: &Path) -> Result<PathBuf, Refusal> {
    let file = Pin::file(arch);
    let archive = source.get(&file)?;
    let signature = source.get(&format!("{file}.sig"))?;
    signed_by_channel(&archive, &signature, key)?;
    let program = unpacked(&archive)?;
    if code_digest(program.as_slice(), program.len() as u64) != Some(pin.digest(arch)) {
        return Err(Refusal::Digest);
    }
    system::put(folder, &program)
}

/// Whether `version` can name a folder as it is: digits and dots.
fn is_version(version: &str) -> bool {
    !version.is_empty() && !version.starts_with('.') && version.bytes().all(|byte| byte.is_ascii_digit() || byte == b'.')
}

/// What getting the component ready came to, beside the component itself: each refusal on the way, for the log.
pub struct Ready {
    pub component: Result<Verified, Refusal>,
    pub refused: Vec<Refusal>,
}

/// The pinned component, ready to run: the one in `runtime/<version>/` if it passes its check; else it is removed, downloaded once from
/// `source` (with the channel's `key`) and checked again. Other versions' folders are removed once one is ready; `keep` names a folder
/// that stays (the runtime's configuration).
pub fn ready(runtime: &Path, pin: &Pin, arch: Arch, source: Option<(&dyn Source, &str)>, check: &Check, keep: &str) -> Ready {
    made_ready(runtime, pin, arch, source, check, Some(keep))
}

/// The pinned component made ready as `ready` makes it, deleting nothing else in `runtime/`: what a build that is about to be installed does
/// for its own pin (`home::update`) while the runtime of the build it replaces still runs from its own folder there, and what a build on probation
/// does, as the one it replaced may be put back.
pub fn prefetch(runtime: &Path, pin: &Pin, arch: Arch, source: Option<(&dyn Source, &str)>, check: &Check) -> Ready {
    made_ready(runtime, pin, arch, source, check, None)
}

/// `ready`, with the other versions' folders removed once one is ready only when `keep` names the folder that stays.
fn made_ready(runtime: &Path, pin: &Pin, arch: Arch, source: Option<(&dyn Source, &str)>, check: &Check, keep: Option<&str>) -> Ready {
    let mut refused = Vec::new();
    if !is_version(pin.version) {
        return Ready { component: Err(Refusal::Place), refused };
    }
    let folder = runtime.join(pin.version);
    let path = folder.join(PROGRAM);
    let digest = pin.digest(arch);
    if fs::symlink_metadata(&path).is_ok() {
        match verify(&path, runtime, pin.version, &digest, arch, check) {
            Ok(verified) => return Ready { component: Ok(verified), refused },
            Err(refusal) => {
                refused.push(refusal);
                let _ = fs::remove_file(&path);
            }
        }
    }
    let Some((source, key)) = source else {
        return Ready { component: Err(refused.last().copied().unwrap_or(Refusal::NoSource)), refused };
    };
    let component = fetch(source, pin, arch, key, &folder).and_then(|path| verify(&path, runtime, pin.version, &digest, arch, check));
    match &component {
        Ok(_) => {
            if let Some(keep) = keep {
                prune(runtime, &[pin.version, keep]);
            }
        }
        Err(refusal) => {
            refused.push(*refusal);
            let _ = fs::remove_file(&path);
        }
    }
    Ready { component, refused }
}

/// Removes every entry of `runtime` but the folders named in `keep`: older components, and anything else left there.
pub fn prune(runtime: &Path, keep: &[&str]) {
    let Ok(entries) = fs::read_dir(runtime) else { return };
    for entry in entries.flatten() {
        if keep.iter().any(|kept| entry.file_name() == *kept) {
            continue;
        }
        let path = entry.path();
        let _ = if entry.file_type().is_ok_and(|kind| kind.is_dir()) { fs::remove_dir_all(&path) } else { fs::remove_file(&path) };
    }
}

/// The channel's link Worker, serving each version's files under `/download/home/<version>/`.
pub struct Link {
    base: String,
}

impl Link {
    /// This build's channel's, and its key; `None` for a build with no channel, or one whose channel has no key yet.
    pub fn of_this_build(identifier: &str, version: &str) -> Option<(Self, &'static str)> {
        let (channel, key) = updates::channel::of_this_build(identifier).ok()?;
        let origin = channel.feed.strip_suffix("/download/desktop/latest.json")?;
        is_version(version).then(|| (Self { base: format!("{origin}/download/home/{version}/") }, key))
    }
}

impl Source for Link {
    fn get(&self, name: &str) -> Result<Vec<u8>, Refusal> {
        download(&format!("{}{name}", self.base), MAX_DOWNLOAD, DOWNLOAD_TIMEOUT)
    }
}

#[cfg(test)]
mod tests {
    use super::{Refusal, prune};
    use crate::hands::testing::TempDir;

    #[test]
    fn each_refusal_has_its_own_number() {
        let all = [
            Refusal::Place,
            Refusal::Digest,
            Refusal::Unsigned,
            Refusal::Team,
            Refusal::Identifier,
            Refusal::Runtime,
            Refusal::Entitlements,
            Refusal::Requirement,
            Refusal::AppUnsigned,
            Refusal::Signature,
            Refusal::Download,
            Refusal::TooLarge,
            Refusal::Unpack,
            Refusal::Write,
            Refusal::NoSource,
            Refusal::Publisher,
        ];
        let numbers: Vec<u64> = all.iter().map(|refusal| refusal.number()).collect();
        assert_eq!(numbers, (1..=16).collect::<Vec<u64>>(), "the log's numbers never move");
        assert_eq!(all.iter().filter(|refusal| refusal.is_download()).count(), 1, "only a download that didn't complete is tried again as one");
    }

    #[test]
    fn pruning_keeps_only_the_folders_named() {
        let dir = TempDir::new("home-prune");
        for folder in ["1.2.3", "1.2.4", "fixture"] {
            std::fs::create_dir_all(dir.path().join(folder)).expect("a folder");
        }
        std::fs::write(dir.path().join("stray"), b"x").expect("a file");
        prune(dir.path(), &["1.2.4", "fixture"]);
        let mut left: Vec<String> =
            std::fs::read_dir(dir.path()).expect("the folder").flatten().map(|entry| entry.file_name().to_string_lossy().into_owned()).collect();
        left.sort();
        assert_eq!(left, ["1.2.4", "fixture"]);
    }
}
