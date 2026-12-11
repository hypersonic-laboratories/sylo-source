//! What the host reads of the person's session for a call: whether the screen is locked, which refuses the ops that drive the screen
//! (rule 10) and which `status` says. Read from the window server's own description of the session, never from anything a call says.

#![allow(unsafe_code)]

use core_foundation::base::{CFType, TCFType};
use core_foundation::boolean::CFBoolean;
use core_foundation::dictionary::{CFDictionary, CFDictionaryRef};
use core_foundation::number::CFNumber;
use core_foundation::string::CFString;

// SAFETY: CoreGraphics' declaration, as CGSession.h gives it: no argument, and a dictionary the caller owns, or null outside a session.
#[link(name = "CoreGraphics", kind = "framework")]
unsafe extern "C" {
    fn CGSessionCopyCurrentDictionary() -> CFDictionaryRef;
}

// SAFETY: Security's declaration, as AuthSession.h gives it: a session's id (a UInt32; all ones for the caller's own), and where to put its
// id and its attribute bits (both UInt32), either of which may be null; an OSStatus back, 0 on success.
#[link(name = "Security", kind = "framework")]
unsafe extern "C" {
    fn SessionGetInfo(session: u32, id: *mut u32, attributes: *mut u32) -> i32;
}

/// `callerSecuritySession`: the session of the process asking.
const CALLER_SECURITY_SESSION: u32 = u32::MAX;
/// `sessionHasGraphicAccess`: the session may talk to the window server.
const HAS_GRAPHIC_ACCESS: u32 = 0x10;
/// The session's own key for a locked screen, present only while it is locked.
const SCREEN_IS_LOCKED: &str = "CGSSessionScreenIsLocked";
/// The audit session the window server's description is of.
const AUDIT_ID: &str = "kCGSSessionAuditIDKey";

/// The window server's description of the console's login session, or `None` when it gives none.
fn session() -> Option<CFDictionary<CFString, CFType>> {
    // SAFETY: the call takes nothing and gives a dictionary to release, or null.
    let session = unsafe { CGSessionCopyCurrentDictionary() };
    // SAFETY: a dictionary this code owns (the Copy rule), checked not to be null, released when the value drops.
    (!session.is_null()).then(|| unsafe { CFDictionary::wrap_under_create_rule(session) })
}

/// Whether this process runs in the login session the window server describes, so that a call needing that session answers. A launchd
/// daemon (a build runner) is given the console's description too, though it is in another session, and a CoreGraphics call made there for
/// the session's input waits for ever; so the process's own session must have graphic access and be the one described.
pub fn in_session() -> bool {
    let (mut id, mut attributes) = (0u32, 0u32);
    // SAFETY: the caller's own session, and two u32s this frame owns for the answer.
    let status = unsafe { SessionGetInfo(CALLER_SECURITY_SESSION, &mut id, &mut attributes) };
    if status != 0 || attributes & HAS_GRAPHIC_ACCESS == 0 {
        return false;
    }
    let described = session().and_then(|session| session.find(CFString::from_static_string(AUDIT_ID)).and_then(|value| value.downcast::<CFNumber>()));
    described.and_then(|number| number.to_i64()) == Some(i64::from(id))
}

/// Whether the screen is locked, or `None` when the system gives no session to read, which the caller counts as locked.
pub fn locked() -> Option<bool> {
    let session = session()?;
    let Some(value) = session.find(CFString::from_static_string(SCREEN_IS_LOCKED)) else {
        return Some(false);
    };
    let unlocked =
        value.downcast::<CFBoolean>().map(|flag| flag != CFBoolean::true_value()).or_else(|| value.downcast::<CFNumber>().map(|n| n.to_i64() == Some(0)));
    // A value that is neither a flag nor a number says something this code can't read: locked.
    Some(!unlocked.unwrap_or(false))
}

#[cfg(test)]
mod tests {
    use super::{in_session, locked};

    // With a session or without one (a build machine with no screen), reading the lock answers, and answers the same when asked again.
    #[test]
    fn the_lock_reads_with_or_without_a_session() {
        assert_eq!(locked(), locked());
    }

    // Being in the session needs the window server to describe one; a daemon is given a description while not being in it.
    #[test]
    fn a_process_in_the_session_has_the_session_described() {
        eprintln!("in the login session: {}, the session described: {}", in_session(), locked().is_some());
        assert!(!in_session() || locked().is_some());
        assert_eq!(in_session(), in_session());
    }
}
