//! The Mac's side of an update. A downloaded build must satisfy this app's own designated requirement (the same team and the same
//! identifier, as the system derives it from the running app's signature) before it may replace this one: the second check, after the
//! channel key's, so a leaked update key alone can't ship code. The archive is unpacked into a private folder for that, by plain names only,
//! and the folder is removed after.
//!
//! An app the Mac runs from a read-only place (the DMG it came in, or App Translocation, which runs an app opened from Downloads from a
//! read-only copy) can't replace itself. It offers to move itself to Applications instead: copied with `ditto` without the quarantine flag
//! (this run already passed Gatekeeper, and a flagged copy would be translocated again), checked against the same requirement, and opened
//! there. A Sylo already in Applications is replaced only if it is this app's own (it satisfies the requirement), and goes to the Trash.

#![allow(unsafe_code)]

use std::ffi::{CString, OsString, c_void};
use std::fs;
use std::os::unix::ffi::OsStrExt;
use std::os::unix::fs::DirBuilderExt;
use std::path::{Component, Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use core_foundation::base::{CFType, CFTypeRef, TCFType};
use core_foundation::boolean::CFBoolean;
use core_foundation::dictionary::{CFDictionary, CFDictionaryRef};
use core_foundation::number::CFNumber;
use core_foundation::string::{CFString, CFStringRef};
use core_foundation::url::{CFURL, CFURLRef};
use objc2_foundation::{NSFileManager, NSString, NSURL};
use tauri::{AppHandle, Manager};

use super::Failure;

type OsStatus = i32;
type SecRef = *const c_void;

// SAFETY: Security's declarations, as its SecCode.h, SecStaticCode.h and SecRequirement.h give them. Every `Sec*Copy*` and `Sec*Create*`
// gives a reference the caller owns.
#[link(name = "Security", kind = "framework")]
unsafe extern "C" {
    static kSecCodeInfoTeamIdentifier: CFStringRef;
    static kSecCodeInfoIdentifier: CFStringRef;
    static kSecCodeInfoFlags: CFStringRef;
    static kSecCodeInfoEntitlementsDict: CFStringRef;
    fn SecRequirementCreateWithString(text: CFStringRef, flags: u32, requirement: *mut SecRef) -> OsStatus;
    fn SecCodeCopySelf(flags: u32, code: *mut SecRef) -> OsStatus;
    fn SecCodeCopyStaticCode(code: SecRef, flags: u32, static_code: *mut SecRef) -> OsStatus;
    fn SecCodeCopyDesignatedRequirement(static_code: SecRef, flags: u32, requirement: *mut SecRef) -> OsStatus;
    fn SecCodeCopySigningInformation(static_code: SecRef, flags: u32, information: *mut CFDictionaryRef) -> OsStatus;
    fn SecStaticCodeCreateWithPath(path: CFURLRef, flags: u32, static_code: *mut SecRef) -> OsStatus;
    fn SecStaticCodeCheckValidity(static_code: SecRef, flags: u32, requirement: SecRef) -> OsStatus;
}

/// `kSecCSSigningInformation`: the signing details, the team among them.
const SIGNING_INFORMATION: u32 = 1 << 1;
/// `kSecCSRequirementInformation`: the requirements and entitlements the code was signed with.
const REQUIREMENT_INFORMATION: u32 = 1 << 2;
/// `kSecCodeSignatureRuntime`: the code runs under the hardened runtime.
const HARDENED_RUNTIME: u32 = 0x0001_0000;
/// How a build from elsewhere is checked: every architecture (`kSecCSCheckAllArchitectures`), its nested code (`kSecCSCheckNestedCode`),
/// strictly (`kSecCSStrictValidate`), and with no symlink out of the bundle (`kSecCSRestrictSymlinks`).
const STRICT: u32 = (1 << 0) | (1 << 3) | (1 << 4) | (1 << 7);
/// The most an archive may unpack to: the app is a few files and well under a gigabyte.
const MAX_ENTRIES: usize = 20_000;
const MAX_BYTES: u64 = 2 << 30;

// What a call that makes a reference gives, owned so that it is released: `None` for a call that failed or gave nothing.
fn made(call: impl FnOnce(*mut SecRef) -> OsStatus) -> Option<CFType> {
    let mut made: SecRef = std::ptr::null();
    let status = call(&mut made);
    // SAFETY: a `Copy` or `Create` function that succeeded gives a reference the caller owns (the create rule), and it is wrapped once.
    (status == 0 && !made.is_null()).then(|| unsafe { CFType::wrap_under_create_rule(made as CFTypeRef) })
}

/// This app's code as it is on disk.
fn this_code() -> Option<CFType> {
    let running = made(|out| {
        // SAFETY: `out` is a place for one reference, and 0 is the default flags.
        unsafe { SecCodeCopySelf(0, out) }
    })?;
    made(|out| {
        // SAFETY: `running` is a live code reference, and `out` is a place for one reference.
        unsafe { SecCodeCopyStaticCode(running.as_CFTypeRef(), 0, out) }
    })
}

/// The requirement this app's code is held to: for a Developer ID or Apple Development build, its team and identifier; for one signed ad hoc,
/// exactly this build. `None` when it has no signature to derive one from.
fn own_requirement() -> Option<CFType> {
    let code = this_code()?;
    made(|out| {
        // SAFETY: `code` is a live static code reference, and `out` is a place for one reference.
        unsafe { SecCodeCopyDesignatedRequirement(code.as_CFTypeRef(), 0, out) }
    })
}

/// Whether this app is signed by a team (Developer ID or Apple Development): only then can a newer build meet its requirement. An ad hoc or
/// linker signature names no team.
pub fn signed_by_a_team() -> bool {
    team().is_some()
}

/// The team this app is signed by, as its signature names it: `None` for an ad hoc or linker signature, or none at all.
pub fn team() -> Option<String> {
    // SAFETY: the key is a constant Security exports, read once.
    let key = unsafe { kSecCodeInfoTeamIdentifier };
    this_code().and_then(|code| information(&code, SIGNING_INFORMATION)).and_then(|found| text_of(&found, key))
}

/// What a static code's signature says, as Security reads it with `flags`: `None` when it can't be read.
fn information(code: &CFType, flags: u32) -> Option<CFDictionary<CFString, CFType>> {
    let mut information: CFDictionaryRef = std::ptr::null();
    // SAFETY: `code` is a live static code reference, and `information` is a place for one dictionary reference.
    let status = unsafe { SecCodeCopySigningInformation(code.as_CFTypeRef(), flags, &mut information) };
    // SAFETY: a `Copy` function that succeeded gives a dictionary the caller owns, wrapped once.
    (status == 0 && !information.is_null()).then(|| unsafe { CFDictionary::<CFString, CFType>::wrap_under_create_rule(information) })
}

/// The text `information` holds under `key`, a constant Security exports; `None` when it holds none, or an empty one.
fn text_of(information: &CFDictionary<CFString, CFType>, key: CFStringRef) -> Option<String> {
    // SAFETY: the key is a constant Security exports, valid for the life of the program.
    let key = unsafe { CFString::wrap_under_get_rule(key) };
    information.find(&key).and_then(|value| value.downcast::<CFString>()).map(|value| value.to_string()).filter(|value| !value.is_empty())
}

/// What the signature of a helper this app runs says, for its own check (`home::component`): read only from code that is intact, strictly
/// (every architecture, nested code, no symlink out of it), whoever signed it.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Signed {
    /// The team its certificate names; `None` for an ad hoc or linker signature.
    pub team: Option<String>,
    /// The identifier it was signed with.
    pub identifier: Option<String>,
    /// Whether it runs under the hardened runtime.
    pub hardened: bool,
    /// Each entitlement it was signed with, and whether its value is the boolean `true` (anything else is `false`), sorted by name.
    pub entitlements: Vec<(String, bool)>,
}

/// The signature of the program at `path`, once Security found the code intact; `None` for code that isn't, or has no signature at all.
pub fn signed(path: &Path) -> Option<Signed> {
    let url = CFURL::from_path(path, false)?;
    let code = made(|out| {
        // SAFETY: `url` is a live file URL, 0 is the default flags, and `out` is a place for one reference.
        unsafe { SecStaticCodeCreateWithPath(url.as_concrete_TypeRef(), 0, out) }
    })?;
    // SAFETY: `code` is a live static code reference; a null requirement asks only that the code be intact.
    if unsafe { SecStaticCodeCheckValidity(code.as_CFTypeRef(), STRICT, std::ptr::null()) } != 0 {
        return None;
    }
    let found = information(&code, SIGNING_INFORMATION | REQUIREMENT_INFORMATION)?;
    // SAFETY: the keys are constants Security exports, valid for the life of the program.
    let (flags_key, entitlements_key) =
        unsafe { (CFString::wrap_under_get_rule(kSecCodeInfoFlags), CFString::wrap_under_get_rule(kSecCodeInfoEntitlementsDict)) };
    let flags = found.find(&flags_key).and_then(|value| value.downcast::<CFNumber>()).and_then(|value| value.to_i64()).unwrap_or_default();
    let mut entitlements: Vec<(String, bool)> = found
        .find(&entitlements_key)
        .and_then(|value| value.downcast::<CFDictionary>())
        .map(|dictionary| {
            let (keys, values) = dictionary.get_keys_and_values();
            keys.into_iter()
                .zip(values)
                .map(|(key, value)| {
                    // SAFETY: an entitlements dictionary's keys and values are live CF objects it holds, retained here for as long as they're read.
                    let (key, value) = unsafe { (CFType::wrap_under_get_rule(key.cast()), CFType::wrap_under_get_rule(value.cast())) };
                    let name = key.downcast::<CFString>().map(|name| name.to_string()).unwrap_or_default();
                    (name, value.downcast::<CFBoolean>().is_some_and(bool::from))
                })
                .collect()
        })
        .unwrap_or_default();
    entitlements.sort();
    // SAFETY: the keys are constants Security exports, read once.
    let (team_key, identifier_key) = unsafe { (kSecCodeInfoTeamIdentifier, kSecCodeInfoIdentifier) };
    Some(Signed {
        team: text_of(&found, team_key),
        identifier: text_of(&found, identifier_key),
        hardened: u32::try_from(flags).is_ok_and(|flags| flags & HARDENED_RUNTIME != 0),
        entitlements,
    })
}

/// Whether the program at `path` is intact, strictly, and satisfies the requirement written as `requirement` (Security's own language).
pub fn meets(path: &Path, requirement: &str) -> bool {
    let text = CFString::new(requirement);
    let Some(requirement) = made(|out| {
        // SAFETY: `text` is a live string, 0 is the default flags, and `out` is a place for one reference.
        unsafe { SecRequirementCreateWithString(text.as_concrete_TypeRef(), 0, out) }
    }) else {
        return false;
    };
    satisfies(path, &requirement)
}

/// Whether the code at `path` (a bundle or an executable) is intact and satisfies `requirement`.
fn satisfies(path: &Path, requirement: &CFType) -> bool {
    let Some(url) = CFURL::from_path(path, path.is_dir()) else {
        return false;
    };
    let Some(code) = made(|out| {
        // SAFETY: `url` is a live file URL, 0 is the default flags, and `out` is a place for one reference.
        unsafe { SecStaticCodeCreateWithPath(url.as_concrete_TypeRef(), 0, out) }
    }) else {
        return false;
    };
    // SAFETY: `code` and `requirement` are live references of the kinds the call takes.
    unsafe { SecStaticCodeCheckValidity(code.as_CFTypeRef(), STRICT, requirement.as_CFTypeRef()) == 0 }
}

/// A private folder in the person's temporary folder, removed with what it holds when dropped.
struct Scratch(PathBuf);

/// Folders made so far in this process: the clock alone ticks in microseconds on a Mac, so two made at once (the tests run side by side) named the
/// same folder and the second found it taken.
static SCRATCHES: AtomicU64 = AtomicU64::new(0);

impl Scratch {
    fn new() -> Option<Self> {
        let nanos = SystemTime::now().duration_since(UNIX_EPOCH).map(|since| since.as_nanos()).unwrap_or_default();
        let made = SCRATCHES.fetch_add(1, Ordering::Relaxed);
        let path = std::env::temp_dir().join(format!("sylo-update-{}-{nanos}-{made}", std::process::id()));
        fs::DirBuilder::new().mode(0o700).create(&path).ok()?;
        Some(Self(path))
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

/// Whether the bundle at `bundle` is this app's own: intact, checked strictly (every architecture, nested code, no symlink out of it), and
/// satisfying this running app's designated requirement (the same team and identifier). False for an app that has no requirement to hold
/// it to.
pub fn this_apps(bundle: &Path) -> bool {
    own_requirement().is_some_and(|requirement| satisfies(bundle, &requirement))
}

/// A bundle's version as the channel names it, from its Info.plist (`CFBundleShortVersionString` and `CFBundleVersion`, which the release stamps
/// from the crate's version and the run's number: `super::channel_version`), so a staging bundle reads `0.0.0-staging.1452`, which is what the
/// app and the feed call it, and not `0.0.0`. Read from the file itself each time (the system's bundle cache would answer for whatever was at
/// that path before); `None` when it can't be read.
pub fn bundle_version(bundle: &Path) -> Option<String> {
    use core_foundation::data::CFData;
    use core_foundation::propertylist::{CFPropertyList, create_with_data, kCFPropertyListImmutable};
    use std::io::Read;
    let mut bytes = Vec::new();
    fs::File::open(bundle.join("Contents/Info.plist")).ok()?.take(1 << 20).read_to_end(&mut bytes).ok()?;
    let (list, _) = create_with_data(CFData::from_buffer(&bytes), kCFPropertyListImmutable).ok()?;
    // SAFETY: `create_with_data` gives a property list the caller owns (the create rule), wrapped once.
    let list = unsafe { CFPropertyList::wrap_under_create_rule(list.cast()) };
    let dictionary = list.downcast_into::<CFDictionary>()?;
    let text = |name: &'static str| {
        let key = CFString::from_static_string(name);
        let value = dictionary.find(key.as_CFTypeRef().cast())?;
        // SAFETY: a value the dictionary holds is a live CF object for as long as the dictionary is, retained here while it is read.
        let value = unsafe { CFType::wrap_under_get_rule(value.cast()) };
        value.downcast::<CFString>().map(|text| text.to_string()).filter(|text| !text.is_empty())
    };
    let short = text("CFBundleShortVersionString")?;
    Some(super::channel_version(&short, text("CFBundleVersion").as_deref()))
}

/// Unpacks the updater's `.app.tar.gz` into `into` (a private folder of the caller's) as `vouch` does, and gives the bundle it held.
pub fn unpack_bundle(archive: &[u8], into: &Path) -> Option<PathBuf> {
    unpack(archive, into)
}

/// The second check of a downloaded build: unpacked privately, its bundle must satisfy this app's own designated requirement.
pub fn vouch(archive: &[u8]) -> Result<(), Failure> {
    let requirement = own_requirement().ok_or(Failure::Publisher)?;
    let scratch = Scratch::new().ok_or(Failure::Publisher)?;
    let bundle = unpack(archive, &scratch.0).ok_or(Failure::Publisher)?;
    if satisfies(&bundle, &requirement) { Ok(()) } else { Err(Failure::Publisher) }
}

/// Unpacks the updater's `.app.tar.gz` into `into`, and gives the bundle it held: one top folder named `<name>.app`, every entry under it by
/// plain names (no `..`, no absolute path), only files, folders and symlinks with relative targets, and within the size limits. `None` for
/// anything else.
fn unpack(archive: &[u8], into: &Path) -> Option<PathBuf> {
    let mut tar = tar::Archive::new(flate2::read::GzDecoder::new(archive));
    let mut top: Option<OsString> = None;
    let mut bytes: u64 = 0;
    for (count, entry) in tar.entries().ok()?.enumerate() {
        let mut entry = entry.ok()?;
        let kind = entry.header().entry_type();
        bytes = bytes.saturating_add(entry.size());
        if count >= MAX_ENTRIES || bytes > MAX_BYTES || !(kind.is_file() || kind.is_dir() || kind.is_symlink()) {
            return None;
        }
        let path = entry.path().ok()?.into_owned();
        let mut parts = path.components();
        let Some(Component::Normal(first)) = parts.next() else {
            return None;
        };
        if !parts.all(|part| matches!(part, Component::Normal(_))) {
            return None;
        }
        if kind.is_symlink() && entry.link_name().ok()??.is_absolute() {
            return None;
        }
        match &top {
            None => top = Some(first.to_owned()),
            Some(top) if top != first => return None,
            Some(_) => {}
        }
        // `unpack_in` refuses to write outside `into`, through a symlink an earlier entry made included.
        if !entry.unpack_in(into).ok()? {
            return None;
        }
    }
    let top = top?;
    Path::new(&top).extension().is_some_and(|extension| extension == "app").then(|| into.join(top))
}

/// The bundle this app runs from, or `None` outside one (a developer's run of the bare program).
pub fn this_bundle() -> Option<PathBuf> {
    std::env::current_exe().ok().and_then(|exe| fs::canonicalize(exe).ok()).and_then(|exe| crate::hands::login::bundle_of(&exe))
}

/// Whether `path` is on a volume mounted read-only.
fn read_only(path: &Path) -> bool {
    let Ok(path) = CString::new(path.as_os_str().as_bytes()) else {
        return false;
    };
    // SAFETY: an all-zero `statfs` is a valid value of the plain C struct the call fills.
    let mut found: libc::statfs = unsafe { std::mem::zeroed() };
    // SAFETY: `path` is a NUL-terminated string and `found` is writable memory of the struct's size, both outliving the call.
    let status = unsafe { libc::statfs(path.as_ptr(), &mut found) };
    status == 0 && u32::try_from(libc::MNT_RDONLY).is_ok_and(|read_only| found.f_flags & read_only != 0)
}

/// Whether this app runs from a read-only place (the DMG, or a translocated copy) and so can't replace itself.
pub fn on_a_read_only_volume() -> bool {
    this_bundle().is_some_and(|bundle| read_only(&bundle))
}

/// Whether `bundle` is a copy macOS runs from a place that goes away: a mounted DMG, or the translocated copy of a downloaded app, whose path
/// changes with each launch.
fn temporary_copy(bundle: &Path) -> bool {
    read_only(bundle) || bundle.components().any(|part| part.as_os_str() == "AppTranslocation")
}

/// Whether this run is such a copy. A permission the system's prompt is answered for there is filed under that copy's path, which is gone once
/// the copy is: System Settings lists it as "Sylo Staging.app" with a blank icon. So no prompt is shown from one (see `hands::macos::tcc`).
pub fn runs_from_a_temporary_copy() -> bool {
    this_bundle().is_some_and(|bundle| temporary_copy(&bundle))
}

/// Whether the person may add a file to `folder`.
fn writable(folder: &Path) -> bool {
    let Ok(folder) = CString::new(folder.as_os_str().as_bytes()) else {
        return false;
    };
    // SAFETY: `folder` is a NUL-terminated string that outlives the call.
    unsafe { libc::access(folder.as_ptr(), libc::W_OK) == 0 }
}

/// Puts `path` in the Trash, the person's to empty: never a delete for good.
fn trash(path: &Path) -> bool {
    let Some(path) = path.to_str() else {
        return false;
    };
    let url = NSURL::fileURLWithPath(&NSString::from_str(path));
    NSFileManager::defaultManager().trashItemAtURL_resultingItemURL_error(&url, None).is_ok()
}

/// The Applications folder Sylo goes in: the Mac's own when the person may add to it, else their own `~/Applications` (made if missing).
fn applications(home: Option<&Path>) -> Option<PathBuf> {
    let shared = PathBuf::from("/Applications");
    if writable(&shared) {
        return Some(shared);
    }
    let own = home?.join("Applications");
    let _ = fs::DirBuilder::new().mode(0o755).create(&own);
    writable(&own).then_some(own)
}

/// Copies this app into Applications and opens the copy, then ends this run. False, with nothing changed that matters, when it couldn't.
pub fn move_to_applications(handle: &AppHandle) -> bool {
    let (Some(bundle), Some(requirement)) = (this_bundle(), own_requirement()) else {
        return false;
    };
    let home = handle.path().home_dir().ok();
    let (Some(name), Some(folder)) = (bundle.file_name(), applications(home.as_deref())) else {
        return false;
    };
    let target = folder.join(name);
    if target == bundle {
        return false;
    }
    if fs::symlink_metadata(&target).is_ok() && !(satisfies(&target, &requirement) && trash(&target)) {
        return false;
    }
    let copied = Command::new("/usr/bin/ditto")
        .arg("--noqtn")
        .arg(&bundle)
        .arg(&target)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .is_ok_and(|status| status.success());
    if !copied || !satisfies(&target, &requirement) {
        // What a failed copy left goes to the Trash, like the app it replaced.
        let _ = trash(&target);
        return false;
    }
    // The copy starts before this run has gone: this run's marker goes first, so the copy doesn't take it for a crash.
    crate::diagnostics::leaving(handle);
    let opened = Command::new("/usr/bin/open").arg("-n").arg(&target).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).status();
    if !opened.is_ok_and(|status| status.success()) {
        crate::diagnostics::staying(handle);
        return false;
    }
    handle.exit(0);
    true
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::path::Path;

    use super::{Scratch, own_requirement, read_only, satisfies, signed_by_a_team, temporary_copy, unpack, vouch};
    use crate::updates::Failure;

    /// A gzipped tar of `entries`: (path, kind, contents or link target).
    fn archive(entries: &[(&str, tar::EntryType, &[u8])]) -> Vec<u8> {
        let mut builder = tar::Builder::new(flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast()));
        for (path, kind, body) in entries {
            let mut header = tar::Header::new_gnu();
            header.set_entry_type(*kind);
            header.set_mode(0o755);
            if kind.is_symlink() {
                header.set_size(0);
                header.set_link_name(Path::new(std::str::from_utf8(body).expect("a link target"))).expect("a link target fits");
                // `set_path` refuses `..`, which these archives must be able to hold to be refused: the name is written as raw bytes.
                write_name(&mut header, path);
                header.set_cksum();
                builder.append(&header, &[][..]).expect("an entry");
            } else {
                header.set_size(u64::try_from(body.len()).expect("a size"));
                write_name(&mut header, path);
                header.set_cksum();
                builder.append(&header, *body).expect("an entry");
            }
        }
        builder.into_inner().expect("the archive").finish().expect("gzipped")
    }

    fn write_name(header: &mut tar::Header, path: &str) {
        let name = &mut header.as_old_mut().name;
        name.fill(0);
        name[..path.len()].copy_from_slice(path.as_bytes());
    }

    const FILE: tar::EntryType = tar::EntryType::Regular;
    const DIR: tar::EntryType = tar::EntryType::Directory;

    #[test]
    fn an_archive_unpacks_to_its_one_bundle() {
        let scratch = Scratch::new().expect("a private folder");
        let made = archive(&[("Sylo Staging.app/", DIR, b""), ("Sylo Staging.app/Contents/MacOS/sylo-desktop", FILE, b"program")]);
        let bundle = unpack(&made, &scratch.0).expect("it unpacks");
        assert_eq!(bundle, scratch.0.join("Sylo Staging.app"));
        assert_eq!(fs::read(bundle.join("Contents/MacOS/sylo-desktop")).expect("the program"), b"program");
    }

    #[test]
    fn an_archive_that_could_write_elsewhere_or_hold_anything_but_one_bundle_is_refused() {
        for entries in [
            vec![("Sylo.app/../escape", FILE, &b"x"[..])],
            vec![("/tmp/escape", FILE, b"x")],
            vec![("./Sylo.app/Contents/x", FILE, b"x")],
            vec![("Sylo.app/Contents/x", FILE, b"x"), ("Other.app/Contents/x", FILE, b"x")],
            vec![("Sylo/Contents/x", FILE, b"x")],
            vec![("Sylo.app/Contents/link", tar::EntryType::Symlink, b"/etc")],
            vec![("Sylo.app/Contents/dev", tar::EntryType::Char, b"")],
            vec![("Sylo.app/Contents/hard", tar::EntryType::Link, b"")],
            vec![],
        ] {
            let scratch = Scratch::new().expect("a private folder");
            assert!(unpack(&archive(&entries), &scratch.0).is_none(), "{entries:?}");
        }
        let scratch = Scratch::new().expect("a private folder");
        assert!(unpack(b"not an archive", &scratch.0).is_none());
    }

    #[test]
    fn a_bundle_this_app_did_not_sign_is_refused() {
        // Unsigned, it meets no requirement, whatever this test program's own is.
        let made = archive(&[("Sylo.app/Contents/MacOS/sylo-desktop", FILE, b"#!/bin/sh\n"), ("Sylo.app/Contents/Info.plist", FILE, b"<plist/>")]);
        assert_eq!(vouch(&made), Err(Failure::Publisher));
        assert_eq!(vouch(b"not an archive"), Err(Failure::Publisher));
    }

    #[test]
    fn code_meets_this_apps_requirement_only_when_it_is_this_apps_code() {
        let Some(requirement) = own_requirement() else {
            // A test program with no signature at all (an Intel Mac's linker signs none) has no requirement: nothing can be vouched for.
            assert_eq!(vouch(b""), Err(Failure::Publisher));
            return;
        };
        // The linker signs a test program ad hoc, so its requirement is this exact program: a copy of it meets it, the system's `true` doesn't.
        let scratch = Scratch::new().expect("a private folder");
        let copy = scratch.0.join("copy");
        fs::copy(std::env::current_exe().expect("this test program"), &copy).expect("a copy");
        assert!(satisfies(&copy, &requirement));
        assert!(!satisfies(Path::new("/usr/bin/true"), &requirement));
        // One byte changed in the middle of the program, which its signature's page hashes cover.
        let mut program = fs::read(&copy).expect("the copy");
        let middle = program.len() / 2;
        program[middle] ^= 0xff;
        fs::write(&copy, &program).expect("written");
        assert!(!satisfies(&copy, &requirement), "a changed copy is no longer the same code");
        assert!(!signed_by_a_team(), "a test program is signed by no team");
    }

    #[test]
    fn the_sealed_system_volume_is_read_only_and_the_temporary_folder_is_not() {
        assert!(read_only(Path::new("/System")));
        assert!(!read_only(&std::env::temp_dir()));
    }

    #[test]
    fn a_dmg_or_a_translocated_copy_is_temporary_and_the_applications_folder_is_not() {
        assert!(temporary_copy(Path::new("/System")), "a read-only volume");
        assert!(temporary_copy(Path::new("/private/var/folders/x/T/AppTranslocation/4F7A/d/Sylo Staging.app")));
        let installed = std::env::temp_dir().join("Sylo Staging.app");
        assert!(!temporary_copy(&installed));
        assert!(!temporary_copy(Path::new("/Applications/Sylo Staging.app")));
        // Only a whole folder named so counts, not a name that merely contains it.
        assert!(!temporary_copy(&std::env::temp_dir().join("NotAppTranslocation/Sylo.app")));
    }

    #[test]
    fn the_move_hands_over_the_run_marker_so_the_copy_takes_no_crash() {
        // `move_to_applications` needs the running app; its code says the marker goes before the copy starts and comes back if it didn't.
        let code = include_str!("macos.rs").split("#[cfg(test)]\nmod tests").next().unwrap_or_default();
        let moved =
            code.split("pub fn move_to_applications(handle: &AppHandle) -> bool {").nth(1).and_then(|rest| rest.split("\n}\n").next()).expect("it is there");
        let (leaving, opening) = (moved.find("crate::diagnostics::leaving(handle);"), moved.find("Command::new(\"/usr/bin/open\")"));
        assert!(leaving.is_some() && leaving < opening, "the marker goes before `open` starts the copy");
        let failed = &moved[opening.unwrap_or_default()..];
        let (staying, refused) = (failed.find("crate::diagnostics::staying(handle);"), failed.find("return false;"));
        assert!(staying.is_some() && staying < refused, "and comes back when `open` couldn't");
    }
}
