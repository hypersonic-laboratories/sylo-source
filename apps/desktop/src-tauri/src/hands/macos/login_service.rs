//! The system's own login items on macOS: `SMAppService.mainApp` (ServiceManagement, through the Objective-C runtime, as no crate in the
//! app's graph wraps it), used by a build signed with a Developer ID (`developer_id`, from the app's own signature). Also how a launch the
//! system made at login is told apart: its launch Apple event says so (`launched_at_login`).

#![allow(unsafe_code)]

use std::ffi::c_void;
use std::sync::OnceLock;

use core_foundation::base::{CFType, CFTypeRef, TCFType};
use core_foundation::string::{CFString, CFStringRef};
use objc2::msg_send;
use objc2::rc::Retained;
use objc2::runtime::{AnyClass, AnyObject};
use objc2_foundation::NSError;

use super::super::login::{LoginService, ServiceStatus};

type OsStatus = i32;
type SecRef = *const c_void;

// SAFETY: linking the framework `SMAppService` lives in; the class is looked up at run time.
#[link(name = "ServiceManagement", kind = "framework")]
unsafe extern "C" {}

// SAFETY: Security's declarations, as its SecCode.h and SecRequirement.h give them. Every `Sec*Copy*` and `Sec*Create*` gives a reference
// the caller owns.
#[link(name = "Security", kind = "framework")]
unsafe extern "C" {
    fn SecCodeCopySelf(flags: u32, code: *mut SecRef) -> OsStatus;
    fn SecRequirementCreateWithString(text: CFStringRef, flags: u32, requirement: *mut SecRef) -> OsStatus;
    fn SecCodeCheckValidity(code: SecRef, flags: u32, requirement: SecRef) -> OsStatus;
}

/// A Developer ID Application signature: Apple's root, the Developer ID intermediate, and a Developer ID Application leaf (Apple's own
/// marker extensions, as Gatekeeper's Developer ID rule names them).
const DEVELOPER_ID: &str =
    "anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] exists and certificate leaf[field.1.2.840.113635.100.6.1.13] exists";

// What a call that makes a reference gives, owned so that it is released: `None` for a call that failed or gave nothing.
fn made(call: impl FnOnce(*mut SecRef) -> OsStatus) -> Option<CFType> {
    let mut made: SecRef = std::ptr::null();
    let status = call(&mut made);
    // SAFETY: a `Copy` or `Create` function that succeeded gives a reference the caller owns (the create rule), and it is wrapped once.
    (status == 0 && !made.is_null()).then(|| unsafe { CFType::wrap_under_create_rule(made as CFTypeRef) })
}

/// Whether this app is signed with a Developer ID Application certificate, as the running code's signature says. Ad hoc and Apple
/// Development builds aren't; read once a run.
pub fn developer_id() -> bool {
    static SIGNED: OnceLock<bool> = OnceLock::new();
    *SIGNED.get_or_init(|| {
        let text = CFString::new(DEVELOPER_ID);
        let Some(requirement) = made(|out| {
            // SAFETY: `text` is a live string, 0 is the default flags, and `out` is a place for one reference.
            unsafe { SecRequirementCreateWithString(text.as_concrete_TypeRef(), 0, out) }
        }) else {
            return false;
        };
        let Some(code) = made(|out| {
            // SAFETY: `out` is a place for one reference, and 0 is the default flags.
            unsafe { SecCodeCopySelf(0, out) }
        }) else {
            return false;
        };
        // SAFETY: `code` and `requirement` are live references of the kinds the call takes; 0 is the default flags.
        unsafe { SecCodeCheckValidity(code.as_CFTypeRef(), 0, requirement.as_CFTypeRef()) == 0 }
    })
}

/// `SMAppService.mainApp`: this app as a login item. Looked up for each use, as the system's object stays on the thread that asked.
pub struct MainApp(Retained<AnyObject>);

impl MainApp {
    pub fn get() -> Option<Self> {
        let class = AnyClass::get(c"SMAppService")?;
        // SAFETY: the class method takes nothing and gives the app's own service object.
        let service: Option<Retained<AnyObject>> = unsafe { msg_send![class, mainAppService] };
        service.map(Self)
    }
}

impl LoginService for MainApp {
    fn status(&self) -> ServiceStatus {
        // SAFETY: `status` takes nothing and gives an `SMAppServiceStatus`, an NSInteger.
        let raw: isize = unsafe { msg_send![&*self.0, status] };
        ServiceStatus::of(raw)
    }

    fn register(&self) -> bool {
        // SAFETY: `registerAndReturnError:` gives a BOOL and fills the error on failure, which objc2 hands back as the result's error.
        let registered: Result<(), Retained<NSError>> = unsafe { msg_send![&*self.0, registerAndReturnError: _] };
        registered.is_ok()
    }

    fn unregister(&self) -> bool {
        // SAFETY: as `register`, for `unregisterAndReturnError:`.
        let unregistered: Result<(), Retained<NSError>> = unsafe { msg_send![&*self.0, unregisterAndReturnError: _] };
        unregistered.is_ok()
    }

    fn open_settings(&self) {
        if let Some(class) = AnyClass::get(c"SMAppService") {
            // SAFETY: the class method takes nothing and opens System Settings at Login Items.
            let () = unsafe { msg_send![class, openSystemSettingsLoginItems] };
        }
    }
}

/// `kAEOpenApplication`, `keyAEPropData` and `keyAELaunchedAsLogInItem`, the four-character codes of AppleEvents.h.
const OPEN_APPLICATION: u32 = u32::from_be_bytes(*b"oapp");
const PROP_DATA: u32 = u32::from_be_bytes(*b"prdt");
const LAUNCHED_AS_LOGIN_ITEM: u32 = u32::from_be_bytes(*b"lgit");

/// Whether the system launched the app as a login item: the Apple event the launch is handled in (the app's "open application") says so.
/// Read while the app finishes launching, on the main thread, where that event is the current one; any other time it says no.
pub fn launched_at_login() -> bool {
    let Some(class) = AnyClass::get(c"NSAppleEventManager") else { return false };
    // SAFETY: each message is one Foundation declares with these types: the shared manager, its current event (nil outside one), the
    // event's ID (an AEEventID, four bytes), its parameter for a keyword (an AEKeyword; nil when absent) and that descriptor's enumerated
    // value (an OSType).
    unsafe {
        let manager: Option<Retained<AnyObject>> = msg_send![class, sharedAppleEventManager];
        let Some(manager) = manager else { return false };
        let event: Option<Retained<AnyObject>> = msg_send![&*manager, currentAppleEvent];
        let Some(event) = event else { return false };
        let id: u32 = msg_send![&*event, eventID];
        if id != OPEN_APPLICATION {
            return false;
        }
        let property: Option<Retained<AnyObject>> = msg_send![&*event, paramDescriptorForKeyword: PROP_DATA];
        let Some(property) = property else { return false };
        let value: u32 = msg_send![&*property, enumCodeValue];
        value == LAUNCHED_AS_LOGIN_ITEM
    }
}

#[cfg(test)]
mod tests {
    use super::{LAUNCHED_AS_LOGIN_ITEM, OPEN_APPLICATION, PROP_DATA, developer_id};

    #[test]
    fn the_four_character_codes_are_apples() {
        assert_eq!(OPEN_APPLICATION, 0x6F61_7070);
        assert_eq!(PROP_DATA, 0x7072_6474);
        assert_eq!(LAUNCHED_AS_LOGIN_ITEM, 0x6C67_6974);
    }

    // The test binary is signed ad hoc by the linker, or not at all: never with a Developer ID.
    #[test]
    fn a_test_build_is_no_developer_id_build() {
        assert!(!developer_id());
    }
}
