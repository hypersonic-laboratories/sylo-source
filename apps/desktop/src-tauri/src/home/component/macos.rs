//! The Mac's side of the runtime component (`component`): the program for this Mac's architecture, named `workerd` in its version's folder, its
//! code's digest (the Mach-O up to its code signature, with the three sizes signing sets read as zero), its place (0500, in 0700 folders of the
//! person's own, no link and no second name), and its code signature, read by Security from intact code (`updates::signed`): this app's team's,
//! signed as `im.sylo.workerd`, under the hardened runtime, with exactly its architecture's entitlements (`entitlements`): JIT, which V8 needs and
//! Sylo.app itself doesn't have, and on an Intel Mac unsigned executable memory too. Last, it must satisfy the requirement Security checks itself:
//! an Apple-issued certificate whose team is this app's, and that identifier (`updates::meets`). An app with no team of its own vouches for
//! nothing. Downloads go through the system's own TLS (`download`).

#![allow(unsafe_code)]

use std::fs::{self, OpenOptions};
use std::io::{Read, Write};
use std::os::unix::fs::{MetadataExt, OpenOptionsExt, PermissionsExt};
use std::path::{Component, Path, PathBuf};
use std::sync::mpsc;
use std::time::Duration;

use block2::RcBlock;
use objc2::msg_send;
use objc2::rc::Retained;
use objc2::runtime::{AnyClass, AnyObject};
use objc2_foundation::{NSData, NSError, NSString, NSURL, NSURLSession, NSURLSessionConfiguration, NSURLSessionTask};

use super::{Pin, Refusal, Verified};
use crate::updates::{self, Signed};

/// The identifier the component is signed with.
pub const IDENTIFIER: &str = "im.sylo.workerd";
/// The entitlement it is signed with on every Mac: V8 compiles JavaScript and WebAssembly as it runs.
pub const JIT: &str = "com.apple.security.cs.allow-jit";
/// The one more an Intel Mac's is signed with: V8 there makes its code pages executable with `mprotect`, not in `MAP_JIT` memory, which the
/// hardened runtime refuses without it.
pub const UNSIGNED_EXECUTABLE_MEMORY: &str = "com.apple.security.cs.allow-unsigned-executable-memory";

/// Exactly the entitlements the component for `arch` is signed with, in Security's order (`updates::signed` sorts them): JIT alone on Apple
/// Silicon; JIT and unsigned executable memory on Intel (`macos/workerd-<arm64|x64>.entitlements`, which the release signs with).
pub const fn entitlements(arch: Arch) -> &'static [&'static str] {
    match arch {
        Arch::Arm64 => &[JIT],
        Arch::X64 => &[JIT, UNSIGNED_EXECUTABLE_MEMORY],
    }
}
/// The program's name in its version's folder.
pub const PROGRAM: &str = "workerd";

/// A Mac's architecture, as the component's file names it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Arch {
    Arm64,
    X64,
}

impl Arch {
    /// This Mac's: the architecture this program was built for, which a universal app runs natively.
    pub const fn this() -> Self {
        if cfg!(target_arch = "aarch64") { Self::Arm64 } else { Self::X64 }
    }

    pub const fn name(self) -> &'static str {
        match self {
            Self::Arm64 => "arm64",
            Self::X64 => "x64",
        }
    }
}

impl Pin {
    /// The program's digest on `arch`.
    pub const fn digest(&self, arch: Arch) -> [u8; 32] {
        match arch {
            Arch::Arm64 => self.arm64,
            Arch::X64 => self.x64,
        }
    }

    /// The download's file name on `arch`.
    pub fn file(arch: Arch) -> String {
        format!("workerd-darwin-{}.gz", arch.name())
    }
}

/// How a signature is read and judged: Security's own in the app, a test's in the tests.
pub struct Check {
    /// This app's team; `None` when it is signed by none.
    pub team: Option<String>,
    pub read: fn(&Path) -> Option<Signed>,
    pub meets: fn(&Path, &str) -> bool,
}

impl Check {
    /// Security's, against this app's own team.
    pub fn this_app() -> Self {
        Self { team: updates::team(), read: updates::signed, meets: updates::meets }
    }
}

/// Whether a team id is one a requirement can name as it is: ten capital letters and digits, as Apple's are.
fn is_team(team: &str) -> bool {
    team.len() == 10 && team.bytes().all(|byte| byte.is_ascii_uppercase() || byte.is_ascii_digit())
}

/// The requirement Security checks the component against: Apple's chain, this app's team, the runtime's identifier.
pub fn requirement(team: &str) -> Option<String> {
    is_team(team).then(|| format!("anchor apple generic and certificate leaf[subject.OU] = \"{team}\" and identifier \"{IDENTIFIER}\""))
}

/// Judges what the signature of the component for `arch` says against this app's `team`: the team, the identifier, the hardened runtime,
/// and exactly that architecture's entitlements, each granted.
pub fn judge(signed: &Signed, team: &str, arch: Arch) -> Result<(), Refusal> {
    if signed.team.as_deref() != Some(team) {
        return Err(Refusal::Team);
    }
    if signed.identifier.as_deref() != Some(IDENTIFIER) {
        return Err(Refusal::Identifier);
    }
    if !signed.hardened {
        return Err(Refusal::Runtime);
    }
    let expected = entitlements(arch);
    let exact =
        signed.entitlements.len() == expected.len() && signed.entitlements.iter().zip(expected).all(|((key, granted), wanted)| *granted && key == wanted);
    if !exact {
        return Err(Refusal::Entitlements);
    }
    Ok(())
}

/// Whether `found` is one of this person's, writable by no one else.
fn private(found: &fs::Metadata) -> bool {
    found.uid() == crate::home::own_uid() && found.mode() & 0o022 == 0
}

/// Checks the component's place: `path` lies under `root` by plain names, and `root`, every folder after it and the file itself are no
/// link, the person's own and writable by no one else; the file is a plain one with no other name.
pub fn safe_place(path: &Path, root: &Path) -> Result<(), Refusal> {
    let rest = path.strip_prefix(root).map_err(|_| Refusal::Place)?;
    if !rest.components().all(|part| matches!(part, Component::Normal(_))) || rest.as_os_str().is_empty() {
        return Err(Refusal::Place);
    }
    let mut at = root.to_path_buf();
    let folder = fs::symlink_metadata(&at).map_err(|_| Refusal::Place)?;
    if !folder.file_type().is_dir() || !private(&folder) {
        return Err(Refusal::Place);
    }
    let mut parts = rest.components().peekable();
    while let Some(part) = parts.next() {
        at.push(part);
        let found = fs::symlink_metadata(&at).map_err(|_| Refusal::Place)?;
        let fits = if parts.peek().is_some() { found.file_type().is_dir() } else { found.file_type().is_file() && found.nlink() == 1 };
        if !fits || !private(&found) {
            return Err(Refusal::Place);
        }
    }
    Ok(())
}

/// A 64-bit Mach-O's magic, little-endian, and the two load commands its code digest reads.
const MH_MAGIC_64: u32 = 0xfeed_facf;
const LC_SEGMENT_64: u32 = 0x19;
const LC_CODE_SIGNATURE: u32 = 0x1d;
const HEADER: usize = 32;
/// The most a program's load commands may be (workerd's are under 4 KiB), and its code signature (about 1 MiB with 4 KiB pages).
const MAX_COMMANDS: usize = 1024 * 1024;
const MAX_SIGNATURE: u64 = 16 * 1024 * 1024;

fn u32_at(bytes: &[u8], at: usize) -> Option<u32> {
    Some(u32::from_le_bytes(bytes.get(at..at.checked_add(4)?)?.try_into().ok()?))
}

fn u64_at(bytes: &[u8], at: usize) -> Option<u64> {
    Some(u64::from_le_bytes(bytes.get(at..at.checked_add(8)?)?.try_into().ok()?))
}

fn zero(bytes: &mut [u8], at: usize, width: usize) -> Option<()> {
    bytes.get_mut(at..at.checked_add(width)?)?.fill(0);
    Some(())
}

/// Where a program's code ends (its signature's offset), with its header and load commands as the digest reads them: the signature's size
/// and `__LINKEDIT`'s sizes in the file and in memory set to zero, the three numbers signing changes. `None` for anything but one thin
/// 64-bit Mach-O with one code signature at its very end, inside `__LINKEDIT`, which ends with the file.
fn code_extent(head: &mut [u8], len: u64) -> Option<u64> {
    if u32_at(head, 0)? != MH_MAGIC_64 {
        return None;
    }
    let commands = usize::try_from(u32_at(head, 16)?).ok()?;
    let end = HEADER.checked_add(usize::try_from(u32_at(head, 20)?).ok()?)?;
    if head.len() != end {
        return None;
    }
    let (mut at, mut signature, mut linkedit) = (HEADER, None, None);
    for _ in 0..commands {
        let (command, size) = (u32_at(head, at)?, usize::try_from(u32_at(head, at + 4)?).ok()?);
        let next = at.checked_add(size).filter(|next| size >= 8 && size % 8 == 0 && *next <= end)?;
        if command == LC_CODE_SIGNATURE {
            (signature.is_none() && size == 16).then_some(())?;
            signature = Some((at, u64::from(u32_at(head, at + 8)?), u64::from(u32_at(head, at + 12)?)));
        } else if command == LC_SEGMENT_64 && head.get(at + 8..at + 24)? == b"__LINKEDIT\0\0\0\0\0\0" {
            (linkedit.is_none() && size >= 72).then_some(())?;
            linkedit = Some((at, u64_at(head, at + 40)?, u64_at(head, at + 48)?));
        }
        at = next;
    }
    let ((sign_at, offset, size), (segment_at, file_offset, file_size)) = (signature?, linkedit?);
    let fits = offset >= u64::try_from(end).ok()?
        && size <= MAX_SIGNATURE
        && offset.checked_add(size)? == len
        && file_offset <= offset
        && file_offset.checked_add(file_size)? == len;
    fits.then_some(())?;
    zero(head, sign_at + 12, 4)?;
    zero(head, segment_at + 32, 8)?;
    zero(head, segment_at + 48, 8)?;
    Some(offset)
}

/// The SHA-256 of a program's code, as `reader` holds it whole (`len` bytes): the Mach-O up to its code signature, with the sizes signing
/// sets read as zero (`code_extent`). Signing it again, by anyone, with any options, leaves this as it is; changing any byte of its code,
/// its load commands or where its signature starts doesn't. `None` for anything that isn't such a program.
pub fn code_digest(mut reader: impl Read, len: u64) -> Option<[u8; 32]> {
    let mut head = vec![0_u8; HEADER];
    reader.read_exact(&mut head).ok()?;
    let commands = usize::try_from(u32_at(&head, 20)?).ok().filter(|size| *size <= MAX_COMMANDS)?;
    head.resize(HEADER + commands, 0);
    reader.read_exact(&mut head[HEADER..]).ok()?;
    let offset = code_extent(&mut head, len)?;
    let mut context = ring::digest::Context::new(&ring::digest::SHA256);
    context.update(&head);
    let mut rest = offset.checked_sub(u64::try_from(head.len()).ok()?)?;
    let mut buffer = vec![0_u8; 1 << 20];
    while rest > 0 {
        let take = usize::try_from(rest.min(buffer.len() as u64)).ok()?;
        reader.read_exact(&mut buffer[..take]).ok()?;
        context.update(&buffer[..take]);
        rest -= take as u64;
    }
    let mut digest = [0_u8; 32];
    digest.copy_from_slice(context.finish().as_ref());
    Some(digest)
}

/// Checks the component for `arch` at `path` (under `root`) for running now: its place, its code's digest against `digest`, and its signature
/// by `check`.
pub fn verify(path: &Path, root: &Path, version: &str, digest: &[u8; 32], arch: Arch, check: &Check) -> Result<Verified, Refusal> {
    safe_place(path, root)?;
    let file = fs::File::open(path).map_err(|_| Refusal::Place)?;
    let len = file.metadata().map_err(|_| Refusal::Place)?.len();
    if code_digest(file, len) != Some(*digest) {
        return Err(Refusal::Digest);
    }
    let signed = (check.read)(path).ok_or(Refusal::Unsigned)?;
    let team = check.team.as_deref().ok_or(Refusal::AppUnsigned)?;
    let requirement = requirement(team).ok_or(Refusal::AppUnsigned)?;
    judge(&signed, team, arch)?;
    if !(check.meets)(path, &requirement) {
        return Err(Refusal::Requirement);
    }
    Ok(Verified { path: path.to_path_buf(), version: String::from(version) })
}

/// Writes `program` as `folder/workerd`, 0500: a new file beside it, flushed, renamed into place.
pub(super) fn put(folder: &Path, program: &[u8]) -> Result<PathBuf, Refusal> {
    crate::home::private_folder(folder).map_err(|_| Refusal::Write)?;
    let path = folder.join(PROGRAM);
    let temp = folder.join(format!(".{PROGRAM}.{}.tmp", std::process::id()));
    let _ = fs::remove_file(&temp);
    let written = (|| {
        let mut file = OpenOptions::new().write(true).create_new(true).mode(0o700).open(&temp)?;
        file.write_all(program)?;
        file.sync_all()?;
        fs::set_permissions(&temp, fs::Permissions::from_mode(0o500))?;
        fs::rename(&temp, &path)
    })();
    if written.is_err() {
        let _ = fs::remove_file(&temp);
        return Err(Refusal::Write);
    }
    Ok(path)
}

/// What a download's completion handler hands back.
type Answer = Result<Vec<u8>, Refusal>;

/// Downloads `url` whole with the system's own TLS, in a session that keeps nothing on disk, within `timeout`: only a 200 of at most `max`
/// bytes counts. The app's own updates on a Mac that hosts read their feed and archive with it too (`home::update`).
pub(crate) fn download(url: &str, max: usize, timeout: Duration) -> Answer {
    let url = NSURL::URLWithString(&NSString::from_str(url)).ok_or(Refusal::Download)?;
    let configuration = NSURLSessionConfiguration::ephemeralSessionConfiguration();
    configuration.setTimeoutIntervalForResource(timeout.as_secs_f64());
    let session = NSURLSession::sessionWithConfiguration(&configuration);
    let (sender, answered) = mpsc::sync_channel::<Answer>(1);
    let done = RcBlock::new(move |data: *mut NSData, response: *mut AnyObject, error: *mut NSError| {
        // SAFETY: the session hands the handler its data, response and error as objects it holds for the call (each null when absent);
        // only their class, status and bytes are read here, within the call.
        let answer = unsafe {
            if !error.is_null() || response.is_null() || data.is_null() {
                Err(Refusal::Download)
            } else {
                let http = AnyClass::get(c"NSHTTPURLResponse");
                let is_http: bool = http.is_some_and(|http| msg_send![&*response, isKindOfClass: http]);
                let status: isize = if is_http { msg_send![&*response, statusCode] } else { 0 };
                let data = &*data;
                if status != 200 {
                    Err(Refusal::Download)
                } else if data.len() > max {
                    Err(Refusal::TooLarge)
                } else {
                    Ok(data.to_vec())
                }
            }
        };
        let _ = sender.try_send(answer);
    });
    // SAFETY: `dataTaskWithURL:completionHandler:` takes the URL and a block of (NSData *, NSURLResponse *, NSError *), which `done` is, and
    // gives the task, which the session keeps until it completes.
    let task: Retained<NSURLSessionTask> = unsafe { msg_send![&*session, dataTaskWithURL: &*url, completionHandler: &*done] };
    task.resume();
    let answer = answered.recv_timeout(timeout + Duration::from_secs(30)).unwrap_or(Err(Refusal::Download));
    session.invalidateAndCancel();
    answer
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;
    use std::fs;
    use std::io::Write;
    use std::os::unix::fs::PermissionsExt;
    use std::path::{Path, PathBuf};

    use super::{Arch, Check, IDENTIFIER, JIT, Pin, Refusal, UNSIGNED_EXECUTABLE_MEMORY, code_digest, entitlements, judge, requirement, safe_place, verify};
    use crate::hands::testing::TempDir;
    use crate::home::component::{Source, fetch, ready};
    use crate::updates::Signed;
    use crate::updates::testing::TestKey;

    const TEAM: &str = "AB12CD34EF";

    fn good() -> Signed {
        Signed { team: Some(String::from(TEAM)), identifier: Some(String::from(IDENTIFIER)), hardened: true, entitlements: vec![(String::from(JIT), true)] }
    }

    // A check that takes whatever `signed` says the signature is, and Security's own requirement as `meets` says.
    fn check(team: Option<&str>) -> Check {
        Check { team: team.map(String::from), read: |_| Some(good()), meets: |_, requirement| requirement.contains(TEAM) }
    }

    /// What a test's programs end with: a signature as signing puts it, which the code's digest never reads.
    const SIGNATURE: &[u8] = b"our signature";

    /// A program as signing leaves one: a 64-bit Mach-O whose `__LINKEDIT` holds `code` and then `signature`, at the very end.
    fn macho(code: &[u8], signature: &[u8]) -> Vec<u8> {
        let start: usize = 32 + 72 + 16;
        let linkedit = (code.len() + signature.len()) as u64;
        let mut out = Vec::new();
        for word in [0xfeed_facf_u32, 0x0100_000c, 0, 2, 2, 72 + 16, 0, 0] {
            out.extend(word.to_le_bytes());
        }
        out.extend(0x19_u32.to_le_bytes());
        out.extend(72_u32.to_le_bytes());
        out.extend(b"__LINKEDIT\0\0\0\0\0\0");
        for value in [0x4000_u64, linkedit.div_ceil(0x4000) * 0x4000, start as u64, linkedit] {
            out.extend(value.to_le_bytes());
        }
        for word in [1_u32, 1, 0, 0] {
            out.extend(word.to_le_bytes());
        }
        for word in [0x1d_u32, 16, u32::try_from(start + code.len()).expect("small"), u32::try_from(signature.len()).expect("small")] {
            out.extend(word.to_le_bytes());
        }
        out.extend(code);
        out.extend(signature);
        out
    }

    /// A private `runtime/` folder with a program of `code` in its version's folder.
    fn runtime_with(dir: &TempDir, code: &[u8]) -> (PathBuf, PathBuf) {
        let runtime = dir.path().join("runtime");
        crate::home::private_folder(&runtime).expect("a private folder");
        crate::home::private_folder(&runtime.join("1.2.3")).expect("a private folder");
        let path = runtime.join("1.2.3").join("workerd");
        fs::write(&path, macho(code, SIGNATURE)).expect("a program");
        fs::set_permissions(&path, fs::Permissions::from_mode(0o500)).expect("its mode");
        (runtime, path)
    }

    /// The digest of a program of `code`, however it is signed.
    fn digest(code: &[u8]) -> [u8; 32] {
        let program = macho(code, b"any signature at all");
        code_digest(program.as_slice(), program.len() as u64).expect("a digest")
    }

    #[test]
    fn a_components_files_are_named_by_architecture() {
        assert_eq!(Pin::file(Arch::Arm64), "workerd-darwin-arm64.gz");
        assert_eq!(Pin::file(Arch::X64), "workerd-darwin-x64.gz");
        assert_eq!(Arch::this(), if cfg!(target_arch = "aarch64") { Arch::Arm64 } else { Arch::X64 });
    }

    #[test]
    fn each_architectures_entitlements_are_exact() {
        let granted = |keys: &[&str]| keys.iter().map(|key| (String::from(*key), true)).collect::<Vec<_>>();
        let intel = Signed { entitlements: granted(&[JIT, UNSIGNED_EXECUTABLE_MEMORY]), ..good() };
        assert_eq!(entitlements(Arch::Arm64), [JIT]);
        assert_eq!(entitlements(Arch::X64), [JIT, UNSIGNED_EXECUTABLE_MEMORY]);
        assert_eq!(judge(&good(), TEAM, Arch::Arm64), Ok(()), "Apple Silicon: JIT alone");
        assert_eq!(judge(&intel, TEAM, Arch::X64), Ok(()), "Intel: JIT and unsigned executable memory");
        assert_eq!(judge(&good(), TEAM, Arch::X64), Err(Refusal::Entitlements), "Intel's without the second");
        assert_eq!(judge(&intel, TEAM, Arch::Arm64), Err(Refusal::Entitlements), "Apple Silicon's never takes Intel's second");
        let mut withdrawn = intel.clone();
        withdrawn.entitlements[1].1 = false;
        assert_eq!(judge(&withdrawn, TEAM, Arch::X64), Err(Refusal::Entitlements), "one set to false");
        let more = Signed { entitlements: granted(&[JIT, UNSIGNED_EXECUTABLE_MEMORY, "com.apple.security.cs.disable-library-validation"]), ..good() };
        assert_eq!(judge(&more, TEAM, Arch::X64), Err(Refusal::Entitlements), "one more");
        // The files the release signs with hold exactly these.
        for (arch, plist) in
            [(Arch::Arm64, include_str!("../../../macos/workerd-arm64.entitlements")), (Arch::X64, include_str!("../../../macos/workerd-x64.entitlements"))]
        {
            let keys: Vec<&str> = plist.split("<key>").skip(1).filter_map(|rest| rest.split("</key>").next()).collect();
            assert_eq!(keys, entitlements(arch), "{arch:?}");
            assert_eq!(plist.matches("<true/>").count(), keys.len(), "{arch:?}: each granted");
        }
    }

    #[test]
    fn only_this_apps_team_its_identifier_the_hardened_runtime_and_jit_alone_are_vouched_for() {
        assert_eq!(judge(&good(), TEAM, Arch::Arm64), Ok(()));
        assert_eq!(judge(&Signed { team: Some(String::from("ZZ99ZZ99ZZ")), ..good() }, TEAM, Arch::Arm64), Err(Refusal::Team), "another team");
        assert_eq!(judge(&Signed { team: None, ..good() }, TEAM, Arch::Arm64), Err(Refusal::Team), "ad hoc");
        assert_eq!(
            judge(&Signed { identifier: Some(String::from("workerd")), ..good() }, TEAM, Arch::Arm64),
            Err(Refusal::Identifier),
            "Cloudflare's own build"
        );
        assert_eq!(
            judge(&Signed { identifier: Some(String::from("im.sylo.desktop")), ..good() }, TEAM, Arch::Arm64),
            Err(Refusal::Identifier),
            "the app itself"
        );
        assert_eq!(judge(&Signed { hardened: false, ..good() }, TEAM, Arch::Arm64), Err(Refusal::Runtime));
        for entitlements in [
            vec![],
            vec![(String::from(JIT), false)],
            vec![(String::from("com.apple.security.cs.disable-library-validation"), true)],
            vec![(String::from("com.apple.security.cs.allow-unsigned-executable-memory"), true), (String::from(JIT), true)],
            vec![(String::from(JIT), true), (String::from("com.apple.security.get-task-allow"), true)],
        ] {
            assert_eq!(judge(&Signed { entitlements: entitlements.clone(), ..good() }, TEAM, Arch::Arm64), Err(Refusal::Entitlements), "{entitlements:?}");
        }
        assert_eq!(
            requirement(TEAM).as_deref(),
            Some(r#"anchor apple generic and certificate leaf[subject.OU] = "AB12CD34EF" and identifier "im.sylo.workerd""#)
        );
        for team in ["", "ab12cd34ef", "AB12CD34E", "AB12\" or 1", "AB12CD34EF0"] {
            assert_eq!(requirement(team), None, "{team}");
        }
    }

    #[test]
    fn a_component_is_vouched_for_only_in_its_private_place_with_the_pinned_digest() {
        let dir = TempDir::new("home-component");
        let (runtime, path) = runtime_with(&dir, b"the runtime");
        let pinned = digest(b"the runtime");
        let verified = verify(&path, &runtime, "1.2.3", &pinned, Arch::Arm64, &check(Some(TEAM))).expect("vouched for");
        assert_eq!((verified.path(), verified.version()), (path.as_path(), "1.2.3"));
        assert_eq!(verify(&path, &runtime, "1.2.3", &digest(b"another"), Arch::Arm64, &check(Some(TEAM))), Err(Refusal::Digest));
        assert_eq!(verify(&path, &runtime, "1.2.3", &pinned, Arch::Arm64, &check(None)), Err(Refusal::AppUnsigned), "an app with no team vouches for nothing");
        // Anything after the signature, which Security's check of the signature wouldn't cover.
        let mut longer = fs::read(&path).expect("the program");
        longer.extend(b"more");
        let appended = runtime.join("1.2.3").join("appended");
        fs::write(&appended, &longer).expect("written");
        assert_eq!(verify(&appended, &runtime, "1.2.3", &pinned, Arch::Arm64, &check(Some(TEAM))), Err(Refusal::Digest));
        let refuses = Check { meets: |_, _| false, ..check(Some(TEAM)) };
        assert_eq!(verify(&path, &runtime, "1.2.3", &pinned, Arch::Arm64, &refuses), Err(Refusal::Requirement), "Security's own check has the last word");
        let unsigned = Check { read: |_| None, ..check(Some(TEAM)) };
        assert_eq!(verify(&path, &runtime, "1.2.3", &pinned, Arch::Arm64, &unsigned), Err(Refusal::Unsigned));
        let wrong = Check { read: |_| Some(Signed { team: Some(String::from("ZZ99ZZ99ZZ")), ..good() }), ..check(Some(TEAM)) };
        assert_eq!(verify(&path, &runtime, "1.2.3", &pinned, Arch::Arm64, &wrong), Err(Refusal::Team));
        // Writable by others, the file or its folder.
        fs::set_permissions(&path, fs::Permissions::from_mode(0o722)).expect("opened up");
        assert_eq!(verify(&path, &runtime, "1.2.3", &pinned, Arch::Arm64, &check(Some(TEAM))), Err(Refusal::Place));
        fs::set_permissions(&path, fs::Permissions::from_mode(0o500)).expect("closed");
        fs::set_permissions(path.parent().expect("its folder"), fs::Permissions::from_mode(0o777)).expect("opened up");
        assert_eq!(verify(&path, &runtime, "1.2.3", &pinned, Arch::Arm64, &check(Some(TEAM))), Err(Refusal::Place));
    }

    #[test]
    fn a_link_in_the_components_place_is_refused_wherever_it_is() {
        let dir = TempDir::new("home-component-link");
        let (runtime, path) = runtime_with(&dir, b"the runtime");
        let pinned = digest(b"the runtime");
        let elsewhere = dir.path().join("elsewhere");
        fs::write(&elsewhere, macho(b"the runtime", SIGNATURE)).expect("a copy");
        // The program a link.
        let linked = runtime.join("1.2.3").join("linked");
        std::os::unix::fs::symlink(&elsewhere, &linked).expect("a link");
        assert_eq!(verify(&linked, &runtime, "1.2.3", &pinned, Arch::Arm64, &check(Some(TEAM))), Err(Refusal::Place));
        // Its version's folder a link.
        let version = runtime.join("9.9.9");
        std::os::unix::fs::symlink(path.parent().expect("its folder"), &version).expect("a link");
        assert_eq!(verify(&version.join("workerd"), &runtime, "9.9.9", &pinned, Arch::Arm64, &check(Some(TEAM))), Err(Refusal::Place));
        // A second name for it, which a hard link gives.
        let hard = runtime.join("1.2.3").join("hard");
        fs::hard_link(&path, &hard).expect("a hard link");
        assert_eq!(verify(&path, &runtime, "1.2.3", &pinned, Arch::Arm64, &check(Some(TEAM))), Err(Refusal::Place));
        fs::remove_file(&hard).expect("removed");
        // Outside the runtime's folder, or reached through `..`.
        assert_eq!(safe_place(&elsewhere, &runtime), Err(Refusal::Place));
        assert_eq!(safe_place(&runtime.join("1.2.3/../1.2.3/workerd"), &runtime), Err(Refusal::Place));
        assert_eq!(safe_place(&path, &runtime), Ok(()));
    }

    // Security itself, on programs this Mac has: Apple's own `true`, which is signed by no team of ours, and a copy of this test program,
    // signed ad hoc by the linker. Neither is vouched for, by what their signatures say.
    #[test]
    fn security_reads_a_real_signature_and_it_is_not_ours() {
        let signed = crate::updates::signed(Path::new("/usr/bin/true")).expect("Apple's own program is intact");
        assert_eq!(signed.identifier.as_deref(), Some("com.apple.true"));
        assert_eq!(judge(&signed, TEAM, Arch::Arm64), Err(Refusal::Team));
        assert!(!crate::updates::meets(Path::new("/usr/bin/true"), &requirement(TEAM).expect("a requirement")));
        let dir = TempDir::new("home-component-real");
        let copy = dir.path().join("copy");
        fs::copy(std::env::current_exe().expect("this test program"), &copy).expect("a copy");
        if let Some(signed) = crate::updates::signed(&copy) {
            assert_eq!(signed.team, None, "a test program is signed by no team");
            assert!(signed.entitlements.is_empty());
            assert_eq!(judge(&signed, TEAM, Arch::Arm64), Err(Refusal::Team));
        }
        let mut program = fs::read(&copy).expect("the copy");
        let middle = program.len() / 2;
        program[middle] ^= 0xff;
        fs::write(&copy, &program).expect("changed");
        assert_eq!(crate::updates::signed(&copy), None, "a changed program has no intact signature to read");
        assert_eq!(crate::updates::team(), None, "and a test program vouches for nothing");
    }

    /// Files served by a test, by name.
    #[derive(Default)]
    struct Served(HashMap<String, Vec<u8>>);

    impl Source for Served {
        fn get(&self, name: &str) -> Result<Vec<u8>, Refusal> {
            self.0.get(name).cloned().ok_or(Refusal::Download)
        }
    }

    fn gzip(bytes: &[u8]) -> Vec<u8> {
        let mut encoder = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast());
        encoder.write_all(bytes).expect("written");
        encoder.finish().expect("gzipped")
    }

    fn served(key: &TestKey, code: &[u8]) -> Served {
        let archive = gzip(&macho(code, SIGNATURE));
        let signature = key.sign(&archive, "1.2.3");
        Served(HashMap::from([(String::from("workerd-darwin-arm64.gz"), archive), (String::from("workerd-darwin-arm64.gz.sig"), signature.into_bytes())]))
    }

    fn pin(program: &[u8]) -> Pin {
        Pin { version: "1.2.3", arm64: digest(program), x64: [0; 32], windows_x64: [0; 32] }
    }

    #[test]
    fn a_download_is_put_in_place_only_signed_by_the_channel_and_with_the_pinned_digest() {
        let dir = TempDir::new("home-fetch");
        let folder = dir.path().join("runtime").join("1.2.3");
        crate::home::private_folder(&dir.path().join("runtime")).expect("a private folder");
        let key = TestKey::new();
        let program = b"the runtime, as published";
        let path = fetch(&served(&key, program), &pin(program), Arch::Arm64, &key.public(), &folder).expect("fetched");
        assert_eq!(path, folder.join("workerd"));
        assert_eq!(fs::read(&path).expect("the program"), macho(program, SIGNATURE));
        assert_eq!(fs::metadata(&path).expect("there").permissions().mode() & 0o777, 0o500);
        assert_eq!(fs::read_dir(&folder).expect("the folder").count(), 1, "no temporary file left behind");
        // Another key's signature, a changed archive, another digest, nothing at all.
        let other = TestKey::new();
        assert_eq!(fetch(&served(&key, program), &pin(program), Arch::Arm64, &other.public(), &folder), Err(Refusal::Signature));
        let mut changed = served(&key, program);
        if let Some(archive) = changed.0.get_mut("workerd-darwin-arm64.gz") {
            let last = archive.len() - 1;
            archive[last] ^= 1;
        }
        assert_eq!(fetch(&changed, &pin(program), Arch::Arm64, &key.public(), &folder), Err(Refusal::Signature));
        assert_eq!(fetch(&served(&key, program), &pin(b"another runtime"), Arch::Arm64, &key.public(), &folder), Err(Refusal::Digest));
        assert_eq!(fetch(&Served::default(), &pin(program), Arch::Arm64, &key.public(), &folder), Err(Refusal::Download));
        let mut not_gzip = Served::default();
        not_gzip.0.insert(String::from("workerd-darwin-arm64.gz"), b"plain".to_vec());
        not_gzip.0.insert(String::from("workerd-darwin-arm64.gz.sig"), key.sign(b"plain", "1.2.3").into_bytes());
        assert_eq!(fetch(&not_gzip, &pin(program), Arch::Arm64, &key.public(), &folder), Err(Refusal::Unpack));
    }

    #[test]
    fn a_refused_component_is_removed_and_downloaded_once_again() {
        let dir = TempDir::new("home-ready");
        let program = b"the runtime, as published";
        let (runtime, path) = runtime_with(&dir, b"tampered");
        crate::home::private_folder(&runtime.join("0.9.0")).expect("an older version");
        crate::home::private_folder(&runtime.join("fixture")).expect("the configuration's folder");
        let key = TestKey::new();
        let source = served(&key, program);
        let done = ready(&runtime, &pin(program), Arch::Arm64, Some((&source, &key.public())), &check(Some(TEAM)), "fixture");
        assert_eq!(done.refused, [Refusal::Digest], "the tampered one was refused");
        assert_eq!(done.component.as_ref().map(|verified| verified.path().to_path_buf()), Ok(path.clone()));
        assert_eq!(fs::read(&path).expect("the program"), macho(program, SIGNATURE), "and replaced");
        assert!(!runtime.join("0.9.0").exists() && runtime.join("fixture").exists(), "older versions go; the configuration stays");
        // Ready as it is now: nothing downloaded.
        let again = ready(&runtime, &pin(program), Arch::Arm64, None, &check(Some(TEAM)), "fixture");
        assert!(again.component.is_ok() && again.refused.is_empty());
        // Refused, and the download refused too: nothing is left to run.
        let wrong_team = Check { read: |_| Some(Signed { team: Some(String::from("ZZ99ZZ99ZZ")), ..good() }), ..check(Some(TEAM)) };
        let refused = ready(&runtime, &pin(program), Arch::Arm64, Some((&source, &key.public())), &wrong_team, "fixture");
        assert_eq!(refused.component, Err(Refusal::Team));
        assert_eq!(refused.refused, [Refusal::Team, Refusal::Team]);
        assert!(!path.exists(), "a component that failed its check is never left to run");
        // No source (a build with no channel), nothing on disk.
        assert_eq!(ready(&runtime, &pin(program), Arch::Arm64, None, &check(Some(TEAM)), "fixture").component, Err(Refusal::NoSource));
    }

    /// The digest of `program`, whole.
    fn code_of(program: &[u8]) -> Option<[u8; 32]> {
        code_digest(program, program.len() as u64)
    }

    fn hex(digest: [u8; 32]) -> String {
        digest.iter().map(|byte| format!("{byte:02x}")).collect()
    }

    #[test]
    fn a_programs_code_digest_is_the_same_however_it_is_signed() {
        let code = b"the runtime";
        let ours = code_of(&macho(code, b"our signature")).expect("a digest");
        // The same vector tools/src/home-component.test.ts checks its digest against: the two must agree.
        assert_eq!(hex(ours), "5ffc3cdf9eb08123bb5277ee34db71d2b872f57d6b563514cee40119868025d8");
        assert_eq!(code_of(&macho(code, b"another, much longer signature, with a certificate chain")), Some(ours), "signed again");
        assert_eq!(code_of(&macho(code, b"")), Some(ours), "an empty signature");
        assert_ne!(code_of(&macho(b"the runtime!", b"our signature")), Some(ours), "other code");
        assert_ne!(code_of(&macho(b"the runtimf", b"our signature")), Some(ours), "a byte of the code changed");
        // A program read from a file the same as from memory.
        let dir = TempDir::new("home-code-digest");
        let path = dir.path().join("program");
        fs::write(&path, macho(code, SIGNATURE)).expect("written");
        let file = fs::File::open(&path).expect("opened");
        assert_eq!(code_digest(file, fs::metadata(&path).expect("there").len()), Some(ours));
    }

    #[test]
    fn a_program_whose_code_cant_be_read_has_no_digest() {
        let program = macho(b"the runtime", SIGNATURE);
        let changed = |at: usize, value: u32| {
            let mut copy = program.clone();
            copy[at..at + 4].copy_from_slice(&value.to_le_bytes());
            copy
        };
        let mut appended = program.clone();
        appended.push(0);
        assert_eq!(code_of(&appended), None, "a byte after the signature");
        assert_eq!(code_of(&program[..program.len() - 1]), None, "cut short");
        assert_eq!(code_of(&program[..40]), None, "a header alone");
        assert_eq!(code_of(b""), None, "nothing");
        assert_eq!(code_of(&changed(0, 0xcafe_babe)), None, "a universal program, not one architecture's");
        assert_eq!(code_of(&changed(0, 0xfeed_face)), None, "32-bit");
        assert_eq!(code_of(&changed(16, 1)), None, "the signature's command left out");
        assert_eq!(code_of(&changed(20, 0x7fff_ffff)), None, "load commands larger than any program's");
        assert_eq!(code_of(&changed(20, 72 + 16 + 16)), None, "load commands reaching past where the signature starts");
        assert_eq!(code_of(&changed(104, 0x19)), None, "the signature's command made another segment");
        assert_eq!(code_of(&changed(32 + 72 + 8, 32 + 72 + 16 + 2)), None, "a signature that doesn't start where the code ends");
        assert_eq!(code_of(&changed(32 + 72 + 12, 3)), None, "a signature that doesn't reach the end");
        let mut renamed = program.clone();
        renamed[40..50].copy_from_slice(b"__TEXTXXXX");
        assert_eq!(code_of(&renamed), None, "no __LINKEDIT");
    }

    // A real program, signed again: this test program's copy, as the linker signed it (or signed ad hoc first, where the linker doesn't sign),
    // then signed again ad hoc as the component is, with a Developer ID's options; its code's digest stays, and its file's doesn't.
    #[test]
    fn a_real_program_signed_again_keeps_its_code_digest() {
        let dir = TempDir::new("home-code-digest-real");
        let copy = dir.path().join("program");
        fs::copy(std::env::current_exe().expect("this test program"), &copy).expect("a copy");
        let sign = |args: &[&str]| {
            let status = std::process::Command::new("codesign").args(["--force", "--sign", "-"]).args(args).arg(&copy).output().expect("codesign runs");
            assert!(status.status.success(), "codesign: {}", String::from_utf8_lossy(&status.stderr));
        };
        if code_of(&fs::read(&copy).expect("the copy")).is_none() {
            sign(&[]);
        }
        let before = fs::read(&copy).expect("the copy");
        let digest = code_of(&before).expect("a signed program's code");
        let entitlements = dir.path().join("jit.plist");
        let plist = if cfg!(target_arch = "aarch64") {
            include_str!("../../../macos/workerd-arm64.entitlements")
        } else {
            include_str!("../../../macos/workerd-x64.entitlements")
        };
        fs::write(&entitlements, plist).expect("the entitlements");
        let entitlements = entitlements.to_string_lossy().into_owned();
        sign(&["--options", "runtime", "--identifier", IDENTIFIER, "--entitlements", &entitlements, "--pagesize", "4096"]);
        let after = fs::read(&copy).expect("signed again");
        assert_ne!(before, after, "signing changed the file");
        assert_eq!(code_of(&after), Some(digest), "and not its code");
        let file = fs::File::open(&copy).expect("opened");
        assert_eq!(code_digest(file, after.len() as u64), Some(digest));
    }
}
