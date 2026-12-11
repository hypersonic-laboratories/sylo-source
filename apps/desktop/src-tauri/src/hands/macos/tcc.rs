//! The system's permissions (macOS's TCC), read and asked for: Accessibility through ApplicationServices, Screen Recording through
//! core-graphics, Calendars and Contacts through their own frameworks, control of a few common apps through Apple events (asked at setup, never
//! read), and Full Disk Access by trying to open the system's own permissions database. Whatever can't be read counts as not granted, and nothing here grants anything:
//! only the person does, in the system's own prompts and panes.

#![allow(unsafe_code)]

use std::ffi::{CStr, c_void};
use std::fs::File;
use std::path::Path;
use std::process::{Command, Stdio};
use std::sync::{Arc, Condvar, Mutex, mpsc};
use std::thread;
use std::time::{Duration, Instant};

use block2::RcBlock;
use core_foundation::base::TCFType;
use core_foundation::boolean::CFBoolean;
use core_foundation::dictionary::{CFDictionary, CFDictionaryRef};
use core_foundation::string::{CFString, CFStringRef};
use core_graphics::access::ScreenCaptureAccess;
use objc2::msg_send;
use objc2::rc::{Retained, autoreleasepool};
use objc2::runtime::{AnyClass, AnyObject, Bool};
use objc2_app_kit::NSRunningApplication;
use objc2_foundation::{NSError, NSString};

use super::super::commands::{Pane, Permissions, Prompt, Status};

// SAFETY: ApplicationServices' declarations, as its HIServices headers give them (`Boolean` is an unsigned char).
#[link(name = "ApplicationServices", kind = "framework")]
unsafe extern "C" {
    fn AXIsProcessTrustedWithOptions(options: CFDictionaryRef) -> u8;
    static kAXTrustedCheckOptionPrompt: CFStringRef;
}

// An AEDesc is 12 bytes aligned to 2 (AE's headers pack it to 2: a four-character type, then a handle), so it's held as six u16s that only
// the Apple event functions read or write.
type AeDesc = [u16; 6];

// SAFETY: the AE framework's declarations, as AEDataModel.h and AppleEvents.h give them (`Size` is a long, `Boolean` an unsigned char).
#[link(name = "CoreServices", kind = "framework")]
unsafe extern "C" {
    fn AECreateDesc(type_code: u32, data: *const c_void, size: isize, result: *mut AeDesc) -> i16;
    fn AEDisposeDesc(desc: *mut AeDesc) -> i16;
    fn AEDeterminePermissionToAutomateTarget(target: *const AeDesc, event_class: u32, event_id: u32, ask: u8) -> i32;
}

const TYPE_APPLICATION_BUNDLE_ID: u32 = u32::from_be_bytes(*b"bund");
const TYPE_WILDCARD: u32 = u32::from_be_bytes(*b"****");

// How long a request waits for the person to answer the system's prompt, and for an app to start so the system can ask about it.
const PROMPT_WAIT: Duration = Duration::from_secs(10 * 60);
const LAUNCH_WAIT: Duration = Duration::from_secs(10);

/// The apps setup has macOS ask about together, while the person is at the Mac: the apps the host's scripts drive through Apple events
/// (`hands/scripts/*.js` call `Application("Notes")`, `("Mail")` and `("Messages")`; a test holds this list to them). Calendar and Contacts go
/// through their frameworks and have their own questions. The page names none of these apps; any other is asked about by macOS itself the
/// first time a script works in it.
const COMMON_APPS: [&str; 3] = ["com.apple.Notes", "com.apple.mail", "com.apple.MobileSMS"];

/// How long a caller waits on a permission probe. Each probe can end up in the system's permission service (tccd), which a flood of checks
/// from another process can leave unanswering for minutes: a caller on the main thread would hang the app at launch, so the wait is bounded
/// and a probe that doesn't answer reads as `Unknown`, which is neither granted nor denied.
const PROBE_WAIT: Duration = Duration::from_secs(3);

/// One probe, run on its own thread, answered within a bound. At most one probe is in flight per gate: while one hangs, callers take its answer
/// if it comes within what is left of their bound, and otherwise the gate answers `None` at once, so a hang costs one thread, not one per call.
struct Gate<T> {
    flight: Mutex<Option<(Instant, Arc<Slot<T>>)>>,
}

struct Slot<T> {
    answer: Mutex<Option<T>>,
    ready: Condvar,
}

impl<T> Gate<T> {
    const fn new() -> Self {
        Self { flight: Mutex::new(None) }
    }
}

impl<T: Clone + Send + 'static> Gate<T> {
    /// What `probe` answers, or `None` when it hasn't answered within `wait` of its start.
    fn ask(&self, wait: Duration, probe: impl FnOnce() -> T + Send + 'static) -> Option<T> {
        let (started, slot) = {
            let mut flight = self.flight.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
            match flight.as_ref() {
                Some((started, slot)) if slot.answer.lock().unwrap_or_else(|p| p.into_inner()).is_none() => (*started, Arc::clone(slot)),
                _ => {
                    let slot = Arc::new(Slot { answer: Mutex::new(None), ready: Condvar::new() });
                    let (started, worker) = (Instant::now(), Arc::clone(&slot));
                    let spawned = thread::Builder::new().name("permission-probe".into()).spawn(move || {
                        let answer = probe();
                        *worker.answer.lock().unwrap_or_else(|p| p.into_inner()) = Some(answer);
                        worker.ready.notify_all();
                    });
                    if spawned.is_err() {
                        return None;
                    }
                    *flight = Some((started, Arc::clone(&slot)));
                    (started, slot)
                }
            }
        };
        let left = wait.saturating_sub(started.elapsed());
        let held = slot.answer.lock().unwrap_or_else(|p| p.into_inner());
        let (held, _) = slot.ready.wait_timeout_while(held, left, |answer| answer.is_none()).unwrap_or_else(|p| p.into_inner());
        held.clone()
    }
}

static FULL_DISK_GATE: Gate<Status> = Gate::new();
static ALL_GATE: Gate<Permissions> = Gate::new();

fn timed_out(probe: &'static str) {
    super::super::log::event_words("permissions.probe_timeout", &[("probe", probe)], &[]);
}

/// Every permission's status, read now, within `PROBE_WAIT`; all `Unknown` when the system doesn't answer in time.
pub fn permissions(home: Option<&str>) -> Permissions {
    let home = home.map(String::from);
    ALL_GATE.ask(PROBE_WAIT, move || read_permissions(home.as_deref())).unwrap_or_else(|| {
        timed_out("all");
        Permissions::default()
    })
}

fn read_permissions(home: Option<&str>) -> Permissions {
    autoreleasepool(|_| Permissions {
        accessibility: if accessibility(false) { Status::Granted } else { Status::NotGranted },
        screen_recording: if ScreenCaptureAccess.preflight() { Status::Granted } else { Status::NotGranted },
        full_disk_access: home.map_or(Status::Unknown, probe_full_disk_access),
        calendars: calendars(),
        contacts: contacts(),
    })
}

/// Shows the system's own prompt for `prompt`, and waits for the person where the system lets it. False when the system can't ask here: a
/// prompt whose reason isn't in the app's Info.plist (a bare build, outside Sylo.app) would end the app, so it isn't shown, and neither is one
/// from a copy run off the DMG or translocated, whose answer the system files under a path that is gone once that copy is (System Settings then
/// lists "Sylo Staging.app" with a blank icon, for good). Moved to Applications, the app asks under its identifier like any other.
pub fn request(prompt: &Prompt) -> bool {
    if !can_ask(prompt) {
        return false;
    }
    autoreleasepool(|_| match prompt {
        Prompt::Accessibility => {
            let _ = accessibility(true);
            true
        }
        Prompt::ScreenRecording => {
            let _ = ScreenCaptureAccess.request();
            true
        }
        Prompt::Calendars => ask_calendars(),
        Prompt::Contacts => ask_contacts(),
        Prompt::Apps => ask_apps(),
    })
}

/// Whether the system can show `prompt` here, checked without asking: the app's Info.plist holds the reason the system shows with it, and
/// the copy isn't run off the DMG or translocated. `request` shows nothing when this is false, so a caller that tells the person a question is
/// showing asks this first. (Whether the permission was never asked is the permission's own status.)
pub fn can_ask(prompt: &Prompt) -> bool {
    if crate::updates::runs_from_a_temporary_copy() {
        return false;
    }
    match prompt {
        Prompt::Accessibility | Prompt::ScreenRecording => true,
        Prompt::Calendars => has_reason("NSCalendarsFullAccessUsageDescription"),
        Prompt::Contacts => has_reason("NSContactsUsageDescription"),
        Prompt::Apps => has_reason("NSAppleEventsUsageDescription"),
    }
}

/// The service name `tccutil` knows a pane's permission by; only the three that can hold an entry of this app's own.
const fn service(pane: Pane) -> Option<&'static str> {
    match pane {
        Pane::Accessibility => Some("Accessibility"),
        Pane::ScreenRecording => Some("ScreenCapture"),
        Pane::FullDiskAccess => Some("SystemPolicyAllFiles"),
        Pane::Calendars | Pane::Contacts | Pane::FilesAndFolders => None,
    }
}

/// Whether `text` is a bundle id `tccutil` may be given: letters, digits, dots and dashes, and not empty. An empty id is never passed on:
/// `tccutil reset <service>` with no id forgets the service's entry for every app.
fn valid_bundle_id(text: &str) -> bool {
    !text.is_empty() && text.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'.' || byte == b'-')
}

/// The arguments `tccutil` is run with to forget `bundle_id`'s entry under that pane's permission; `None` for a pane with no such entry or an
/// id that isn't one, so nothing is run.
fn reset_args(pane: Pane, bundle_id: &str) -> Option<[&str; 3]> {
    let service = service(pane)?;
    valid_bundle_id(bundle_id).then_some(["reset", service, bundle_id])
}

/// Forgets the system's entry for `bundle_id` under that pane's permission, with the system's own `tccutil`: the entries of every copy of
/// the app that carries this id, which is the point, since a switch that shows on and is refused belongs to another copy's signature. It
/// only removes: nothing is granted, and no other app's entry is touched. False when the pane has no such entry or `tccutil` failed.
pub fn reset(pane: Pane, bundle_id: &str) -> bool {
    let Some(args) = reset_args(pane, bundle_id) else { return false };
    Command::new("/usr/bin/tccutil").args(args).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).status().is_ok_and(|status| status.success())
}

fn accessibility(prompt: bool) -> bool {
    // SAFETY: the key is ApplicationServices' own constant string, which lives as long as the process, read under the get rule.
    let key = unsafe { CFString::wrap_under_get_rule(kAXTrustedCheckOptionPrompt) };
    let options = CFDictionary::from_CFType_pairs(&[(key, if prompt { CFBoolean::true_value() } else { CFBoolean::false_value() })]);
    // SAFETY: a valid dictionary, which the call only reads while `options` holds it.
    unsafe { AXIsProcessTrustedWithOptions(options.as_concrete_TypeRef()) != 0 }
}

// The full-disk probe, bounded: `Unknown` when the open doesn't return in time.
fn probe_full_disk_access(home: &str) -> Status {
    let home = home.to_owned();
    FULL_DISK_GATE.ask(PROBE_WAIT, move || full_disk_access(&home)).unwrap_or_else(|| {
        timed_out("full_disk_access");
        Status::Unknown
    })
}

// The system's permissions database opens only for a process with Full Disk Access; without it, the system refuses with EPERM. The person's
// own account folder is asked first, since the app may run with another home folder than theirs (a test rig), then the home it was given.
fn full_disk_access(home: &str) -> Status {
    let account = account_home();
    for base in account.iter().map(String::as_str).chain([home]) {
        match File::open(Path::new(base).join("Library/Application Support/com.apple.TCC/TCC.db")) {
            Ok(_) => return Status::Granted,
            Err(error) if matches!(error.raw_os_error(), Some(libc::EPERM | libc::EACCES)) => return Status::NotGranted,
            Err(_) => {}
        }
    }
    Status::Unknown
}

// The home folder the account database names for this user, not the HOME the process was started with.
pub fn account_home() -> Option<String> {
    let mut entry = std::mem::MaybeUninit::<libc::passwd>::uninit();
    let mut found: *mut libc::passwd = std::ptr::null_mut();
    let mut buffer = vec![0_u8; 4096];
    // SAFETY: getpwuid_r fills `entry` from `buffer` for this process's user id and sets `found` to it or to null; `buffer` outlives both reads below.
    let status = unsafe { libc::getpwuid_r(libc::getuid(), entry.as_mut_ptr(), buffer.as_mut_ptr().cast(), buffer.len(), &mut found) };
    if status != 0 || found.is_null() {
        return None;
    }
    // SAFETY: `found` is non-null, so `entry` was initialised, and pw_dir points into `buffer` as a NUL-terminated string.
    let dir = unsafe { CStr::from_ptr((*entry.as_ptr()).pw_dir) };
    dir.to_str().ok().map(String::from)
}

/// Whether this process has Full Disk Access now: the host reads no guarded place until it does.
pub fn has_full_disk_access(home: Option<&str>) -> bool {
    home.is_some_and(|home| probe_full_disk_access(home) == Status::Granted)
}

// A class of one of the system's frameworks, loaded on first use: EventKit and Contacts aren't linked into the app.
fn framework_class(framework: &str, name: &CStr) -> Option<&'static AnyClass> {
    if let Some(class) = AnyClass::get(name) {
        return Some(class);
    }
    let bundles = AnyClass::get(c"NSBundle")?;
    let path = NSString::from_str(&format!("/System/Library/Frameworks/{framework}.framework"));
    // SAFETY: +[NSBundle bundleWithPath:] takes a string and gives a bundle or nil; -load gives a BOOL.
    let loaded = unsafe {
        let bundle: Option<Retained<AnyObject>> = msg_send![bundles, bundleWithPath: &*path];
        bundle.is_some_and(|bundle| {
            let loaded: bool = msg_send![&bundle, load];
            loaded
        })
    };
    if loaded { AnyClass::get(name) } else { None }
}

fn calendars() -> Status {
    let Some(class) = framework_class("EventKit", c"EKEventStore") else {
        return Status::Unknown;
    };
    // SAFETY: +authorizationStatusForEntityType: takes an EKEntityType (NSUInteger; 0 is events) and gives an EKAuthorizationStatus (NSInteger).
    let status: isize = unsafe { msg_send![class, authorizationStatusForEntityType: 0usize] };
    // 0 not determined, 1 restricted, 2 denied, 3 full access, 4 write-only, which can't read an event.
    match status {
        0 => Status::NotAsked,
        1 | 2 | 4 => Status::Denied,
        3 => Status::Granted,
        _ => Status::Unknown,
    }
}

fn contacts() -> Status {
    let Some(class) = framework_class("Contacts", c"CNContactStore") else {
        return Status::Unknown;
    };
    // SAFETY: +authorizationStatusForEntityType: takes a CNEntityType (NSInteger; 0 is contacts) and gives a CNAuthorizationStatus (NSInteger).
    let status: isize = unsafe { msg_send![class, authorizationStatusForEntityType: 0isize] };
    // 0 not determined, 1 restricted, 2 denied, 3 authorized, 4 limited to some contacts.
    match status {
        0 => Status::NotAsked,
        1 | 2 | 4 => Status::Denied,
        3 => Status::Granted,
        _ => Status::Unknown,
    }
}

// Whether the app's Info.plist gives the reason the system shows with a prompt.
fn has_reason(key: &str) -> bool {
    let Some(bundles) = AnyClass::get(c"NSBundle") else {
        return false;
    };
    let key = NSString::from_str(key);
    // SAFETY: +[NSBundle mainBundle] gives the app's bundle; -objectForInfoDictionaryKey: takes a string and gives an object or nil.
    unsafe {
        let bundle: Option<Retained<AnyObject>> = msg_send![bundles, mainBundle];
        bundle.is_some_and(|bundle| {
            let reason: Option<Retained<AnyObject>> = msg_send![&bundle, objectForInfoDictionaryKey: &*key];
            reason.is_some()
        })
    }
}

// The stores a question is open for. The system shows one prompt per permission, so a second ask while it stands (a call and the page both
// asking) only returns: the first is still waiting for the person.
static OPEN: std::sync::Mutex<Vec<String>> = std::sync::Mutex::new(Vec::new());

// Asks through a new store of `class`, whose request takes a completion handler of (BOOL granted, NSError *error), and waits for the answer.
fn ask_with(class: &AnyClass, ask: impl FnOnce(&AnyObject, &block2::DynBlock<dyn Fn(Bool, *mut NSError)>)) -> bool {
    let name = class.name().to_string_lossy().into_owned();
    {
        let mut open = OPEN.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        if open.contains(&name) {
            return true;
        }
        open.push(name.clone());
    }
    let asked = ask_once(class, ask);
    OPEN.lock().unwrap_or_else(std::sync::PoisonError::into_inner).retain(|open| *open != name);
    asked
}

fn ask_once(class: &AnyClass, ask: impl FnOnce(&AnyObject, &block2::DynBlock<dyn Fn(Bool, *mut NSError)>)) -> bool {
    let (sender, receiver) = mpsc::channel();
    let answered = RcBlock::new(move |granted: Bool, _: *mut NSError| {
        let _ = sender.send(granted.as_bool());
    });
    // SAFETY: +new gives a new store, or nil.
    let store: Option<Retained<AnyObject>> = unsafe { msg_send![class, new] };
    let Some(store) = store else {
        return false;
    };
    ask(&store, &answered);
    // The store stays alive until the person answers, or the wait ends: either way the prompt was shown.
    let _ = receiver.recv_timeout(PROMPT_WAIT);
    drop(store);
    true
}

fn ask_calendars() -> bool {
    let Some(class) = framework_class("EventKit", c"EKEventStore") else {
        return false;
    };
    ask_with(class, |store, answered| {
        // SAFETY: -requestFullAccessToEventsWithCompletion: (macOS 14) takes a block of (BOOL, NSError *), which it copies.
        let _: () = unsafe { msg_send![store, requestFullAccessToEventsWithCompletion: answered] };
    })
}

fn ask_contacts() -> bool {
    let Some(class) = framework_class("Contacts", c"CNContactStore") else {
        return false;
    };
    ask_with(class, |store, answered| {
        // SAFETY: -requestAccessForEntityType:completionHandler: takes a CNEntityType (NSInteger; 0 is contacts) and a block of
        // (BOOL, NSError *), which it copies.
        let _: () = unsafe { msg_send![store, requestAccessForEntityType: 0isize, completionHandler: answered] };
    })
}

fn running(app: &str) -> bool {
    autoreleasepool(|_| !NSRunningApplication::runningApplicationsWithBundleIdentifier(&NSString::from_str(app)).is_empty())
}

// The system asks about an app only while it runs: it starts hidden and in the background first, so the question lands now and no app comes
// to the front. Waits for the person's answer, and says whether the app was there to ask about.
fn ask_automation(app: &str) -> bool {
    // An app this call started is quit again once the question is answered; one that was already running is left as it was.
    let launched = !running(app);
    if launched {
        let started = Command::new("/usr/bin/open").args(["-g", "-j", "-b", app]).status().is_ok_and(|status| status.success());
        let until = Instant::now() + LAUNCH_WAIT;
        while started && !running(app) && Instant::now() < until {
            thread::sleep(Duration::from_millis(100));
        }
        if !running(app) {
            return false;
        }
    }
    let Ok(size) = isize::try_from(app.len()) else { return false };
    let mut target: AeDesc = [0; 6];
    // SAFETY: the bundle id's bytes, `size` long, copied into a new descriptor in `target`, which is an AEDesc's size and alignment.
    if unsafe { AECreateDesc(TYPE_APPLICATION_BUNDLE_ID, app.as_ptr().cast(), size, &raw mut target) } != 0 {
        return false;
    }
    // SAFETY: `target` holds the descriptor just made, which the call only reads; it waits for the person's answer. The status is not read:
    // whether they allowed it is theirs, and each use of the app finds out for itself.
    let _ = unsafe { AEDeterminePermissionToAutomateTarget(&raw const target, TYPE_WILDCARD, TYPE_WILDCARD, 1) };
    // SAFETY: disposes of the descriptor made above, once.
    unsafe { AEDisposeDesc(&raw mut target) };
    if launched {
        quit(app);
    }
    true
}

// Asks the app to quit, as a person would with Command-Q: it asks about nothing it has no open document for, and a task opens it again when it
// needs it. Only called for an app this host started itself.
fn quit(app: &str) {
    autoreleasepool(|_| {
        for running in NSRunningApplication::runningApplicationsWithBundleIdentifier(&NSString::from_str(app)) {
            let _ = running.terminate();
        }
    });
}

// Each of the common apps in turn, so one question shows at a time; true when at least one was asked about.
fn ask_apps() -> bool {
    let mut asked = false;
    for app in COMMON_APPS {
        // Every app is asked about, so no short-circuit: one that was not asked does not stop the others.
        asked |= ask_automation(app);
    }
    asked
}

#[cfg(test)]
mod tests {
    use super::{COMMON_APPS, Gate, calendars, contacts, full_disk_access, permissions, request, reset_args, service, valid_bundle_id};
    use crate::hands::commands::{Pane, Prompt, Status};

    // Nothing here runs `tccutil`: only what would be handed to it is looked at, so a test run never touches this Mac's permissions.
    #[test]
    fn only_three_panes_have_an_entry_to_reset() {
        let named: Vec<_> = Pane::ALL.into_iter().filter_map(service).collect();
        assert_eq!(named, ["Accessibility", "ScreenCapture", "SystemPolicyAllFiles"]);
        assert_eq!(reset_args(Pane::Accessibility, "im.sylo.desktop"), Some(["reset", "Accessibility", "im.sylo.desktop"]));
        assert_eq!(reset_args(Pane::FullDiskAccess, "im.sylo.desktop.staging"), Some(["reset", "SystemPolicyAllFiles", "im.sylo.desktop.staging"]));
        for pane in [Pane::Calendars, Pane::Contacts, Pane::FilesAndFolders] {
            assert_eq!(reset_args(pane, "im.sylo.desktop"), None, "{pane:?}");
        }
    }

    #[test]
    fn a_bundle_id_is_never_passed_on_unchecked() {
        for good in ["im.sylo.desktop", "im.sylo.desktop.staging", "com.example.App-2"] {
            assert!(valid_bundle_id(good), "{good:?}");
            assert!(reset_args(Pane::Accessibility, good).is_some(), "{good:?}");
        }
        // The empty id first: `tccutil reset <service>` alone forgets every app's entry.
        for bad in ["", "im.sylo desktop", "im.sylo;ls", "../im.sylo", "--help\n", "im.sylo\0", "im.sylo\n", "im/sylo", "im.sylo$(ls)", "\u{e9}.app"] {
            assert!(!valid_bundle_id(bad), "{bad:?}");
            assert_eq!(reset_args(Pane::Accessibility, bad), None, "{bad:?}");
        }
    }

    #[test]
    fn reading_asks_nothing() {
        // Each read answers without a prompt, whatever this Mac has granted the test.
        let _ = permissions(None);
        assert_ne!(calendars(), Status::Unknown, "EventKit loads");
        assert_ne!(contacts(), Status::Unknown, "Contacts loads");
        // The answer is about the account's own folder, not the home it is given, and a home with no database is no answer.
        let _ = full_disk_access("/nonexistent-home");
    }

    // A probe stuck in the system (tccd flooded, 2026-12-01) must cost its caller the bound and no more, answer unknown, and not pile up threads.
    #[test]
    fn a_probe_that_blocks_returns_unknown_within_the_bound_and_runs_once() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        use std::sync::mpsc;
        use std::time::{Duration, Instant};
        static STARTS: AtomicUsize = AtomicUsize::new(0);
        static GATE: Gate<Status> = Gate::new();
        let (release, held) = mpsc::channel::<()>();
        let held = std::sync::Mutex::new(held);
        let begun = Instant::now();
        let first = GATE.ask(Duration::from_millis(200), move || {
            STARTS.fetch_add(1, Ordering::SeqCst);
            let _ = held.lock().unwrap().recv();
            Status::Granted
        });
        assert_eq!(first.unwrap_or(Status::Unknown), Status::Unknown);
        assert!(begun.elapsed() < Duration::from_secs(2), "returned in {:?}", begun.elapsed());
        // While it hangs, further callers get no answer at once and start no second probe.
        let again = Instant::now();
        for _ in 0..5 {
            assert!(
                GATE.ask(Duration::from_millis(200), || {
                    STARTS.fetch_add(1, Ordering::SeqCst);
                    Status::Granted
                })
                .is_none()
            );
        }
        assert!(again.elapsed() < Duration::from_secs(1));
        assert_eq!(STARTS.load(Ordering::SeqCst), 1);
        // Once it answers, the next ask starts afresh and gets a real answer.
        drop(release);
        std::thread::sleep(Duration::from_millis(100));
        assert_eq!(GATE.ask(Duration::from_secs(2), || Status::NotGranted), Some(Status::NotGranted));
    }

    #[test]
    fn prompts_need_their_reason_in_info_plist() {
        // A test binary has no Info.plist, as a bare build outside Sylo.app hasn't: the system would end the app for asking, so it doesn't.
        assert!(!request(&Prompt::Calendars));
        assert!(!request(&Prompt::Contacts));
        assert!(!request(&Prompt::Apps));
    }

    // Every app a script of the host's drives by Apple events is one setup asks about, and setup asks about no other: a question nothing needs
    // is one more thing for the person to answer.
    #[test]
    fn the_apps_setup_asks_about_are_the_apps_the_scripts_control() {
        let scripts = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src/hands/scripts");
        let mut driven = std::collections::BTreeSet::new();
        for entry in std::fs::read_dir(&scripts).expect("the scripts folder is there") {
            let text = std::fs::read_to_string(entry.expect("an entry").path()).expect("a script is text");
            for call in text.split("Application(\"").skip(1) {
                let name = call.split('"').next().unwrap_or_default();
                // `Application("System Events")` and the like would need a bundle id of their own here, and so a line below.
                let bundle = match name {
                    "Notes" => "com.apple.Notes",
                    "Mail" => "com.apple.mail",
                    "Messages" => "com.apple.MobileSMS",
                    other => panic!("a script drives {other}, which setup does not know how to ask about"),
                };
                driven.insert(bundle);
            }
        }
        let asked: std::collections::BTreeSet<&str> = COMMON_APPS.into_iter().collect();
        assert_eq!(asked, driven, "setup asks about exactly the apps the scripts drive");
    }

    #[test]
    fn the_common_apps_are_named_by_bundle_id_and_protected_none() {
        for app in COMMON_APPS {
            assert!(valid_bundle_id(app), "{app}");
        }
        let mut sorted = COMMON_APPS;
        sorted.sort_unstable();
        assert!(sorted.windows(2).all(|pair| pair[0] != pair[1]), "none twice");
    }
}
