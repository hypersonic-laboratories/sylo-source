//! The Mac's name as the person gave it in System Settings ("Ana's MacBook Air"), which their other devices show for this host. Read
//! from the system each time it is said, never from the page or a frame.

#![allow(unsafe_code)]

use std::ffi::c_void;
use std::ptr;

use core_foundation::base::TCFType;
use core_foundation::string::{CFString, CFStringRef};

// SAFETY: SystemConfiguration's declaration, as SCDynamicStoreCopySpecific.h gives it: a store or null for a temporary one, a place for
// the name's encoding or null, and a string the caller owns, or null when no name is set.
#[link(name = "SystemConfiguration", kind = "framework")]
unsafe extern "C" {
    fn SCDynamicStoreCopyComputerName(store: *const c_void, encoding: *mut u32) -> CFStringRef;
}

// The code rig's own name for its computer (`--computer`): several rigs of one test account run on one Mac, and each is told apart by it.
static RIG_NAME: std::sync::OnceLock<String> = std::sync::OnceLock::new();

/// Names this computer as the code rig is told to, for the rest of the process.
#[cfg(feature = "code-rig")]
pub fn named_as(name: &str) {
    let _ = RIG_NAME.set(name.to_owned());
}

/// The computer's name, or `None` when the system gives none.
pub fn computer() -> Option<String> {
    if let Some(name) = RIG_NAME.get() {
        return Some(name.clone());
    }
    // SAFETY: both arguments may be null, and the call gives a string to release, or null.
    let name = unsafe { SCDynamicStoreCopyComputerName(ptr::null(), ptr::null_mut()) };
    if name.is_null() {
        return None;
    }
    // SAFETY: a string this code owns (the Copy rule), checked not to be null, released when `name` drops.
    let name = unsafe { CFString::wrap_under_create_rule(name) };
    Some(name.to_string())
}

#[cfg(test)]
mod tests {
    use super::computer;
    use crate::hands::wire::Label;

    // With a name or without one (a build machine may have none), reading it answers, the same when asked again, and what it gives fits a
    // label or is left for the plain one.
    #[test]
    fn the_name_reads_and_fits_a_label_when_there_is_one() {
        assert_eq!(computer(), computer());
        if let Some(label) = computer().as_deref().and_then(Label::from_name) {
            assert!((1..=40).contains(&label.as_str().chars().count()));
        }
    }
}
