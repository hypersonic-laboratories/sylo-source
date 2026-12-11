//! Who is on the other end of the permission socket (device-host spec, rule 58): a peer is taken only if its code signature satisfies the
//! designated requirement of this very app. The helper is this app's own executable, started by the program, so it always does; any other
//! program of the person's, whatever token it found, does not.
//!
//! The peer is named by its audit token (the system's own record of the process at the other end of the connection), not by a process
//! number a process that ended could have handed on. A program with no signature at all, or this app with none, is not ours: the answer
//! is no whenever it cannot be yes.

#![allow(unsafe_code)]

use std::ffi::c_void;
use std::os::fd::AsRawFd;
use std::os::unix::net::UnixStream;

use core_foundation::base::{CFType, CFTypeRef, TCFType};
use core_foundation::data::CFData;
use core_foundation::dictionary::{CFDictionary, CFDictionaryRef};
use core_foundation::string::{CFString, CFStringRef};

type OsStatus = i32;
type SecRef = *const c_void;

// SAFETY: Security's declarations, as its SecCode.h and SecRequirement.h give them. Every `Sec*Copy*` gives a reference the caller owns.
#[link(name = "Security", kind = "framework")]
unsafe extern "C" {
    static kSecGuestAttributeAudit: CFStringRef;
    fn SecCodeCopySelf(flags: u32, code: *mut SecRef) -> OsStatus;
    fn SecCodeCopyStaticCode(code: SecRef, flags: u32, static_code: *mut SecRef) -> OsStatus;
    fn SecCodeCopyDesignatedRequirement(static_code: SecRef, flags: u32, requirement: *mut SecRef) -> OsStatus;
    fn SecCodeCopyGuestWithAttributes(host: SecRef, attributes: CFDictionaryRef, flags: u32, guest: *mut SecRef) -> OsStatus;
    fn SecCodeCheckValidity(code: SecRef, flags: u32, requirement: SecRef) -> OsStatus;
}

// The socket option level and name for the peer's audit token (`<sys/un.h>`): LOCAL_PEERTOKEN, the size of an `audit_token_t`.
const SOL_LOCAL: i32 = 0;
const LOCAL_PEERTOKEN: i32 = 0x006;
const TOKEN_LENGTH: usize = 32;

// What a call that makes a reference gives, owned so that it is released: `None` for a call that failed or gave nothing.
fn made(call: impl FnOnce(*mut SecRef) -> OsStatus) -> Option<CFType> {
    let mut made: SecRef = std::ptr::null();
    let status = call(&mut made);
    // SAFETY: a `Copy` function that succeeded gives a reference the caller owns (the create rule), and it is wrapped once.
    (status == 0 && !made.is_null()).then(|| unsafe { CFType::wrap_under_create_rule(made as CFTypeRef) })
}

fn token_of(stream: &UnixStream) -> Option<[u8; TOKEN_LENGTH]> {
    let mut token = [0_u8; TOKEN_LENGTH];
    let mut length = libc::socklen_t::try_from(TOKEN_LENGTH).ok()?;
    // SAFETY: `token` is `length` bytes of writable memory that outlives the call, and the descriptor is the stream's own, open for it.
    let status = unsafe { libc::getsockopt(stream.as_raw_fd(), SOL_LOCAL, LOCAL_PEERTOKEN, token.as_mut_ptr().cast(), &mut length) };
    (status == 0 && usize::try_from(length) == Ok(TOKEN_LENGTH)).then_some(token)
}

/// The requirement this app's own code is held to, as the system derives it: for an app signed by the person's developer, its team; for one
/// signed ad hoc, exactly this build. `None` when this app has no signature to derive one from.
fn own_requirement() -> Option<CFType> {
    let me = made(|out| {
        // SAFETY: `out` is a place for one reference, and 0 is the default flags.
        unsafe { SecCodeCopySelf(0, out) }
    })?;
    let on_disk = made(|out| {
        // SAFETY: `me` is a live code reference, and `out` is a place for one reference.
        unsafe { SecCodeCopyStaticCode(me.as_CFTypeRef(), 0, out) }
    })?;
    made(|out| {
        // SAFETY: `on_disk` is a live static code reference, and `out` is a place for one reference.
        unsafe { SecCodeCopyDesignatedRequirement(on_disk.as_CFTypeRef(), 0, out) }
    })
}

/// Whether this app is signed in a way that lets it tell its own helper from another program: if not, no peer can be taken.
#[cfg(test)]
pub fn can_tell() -> bool {
    own_requirement().is_some()
}

/// Whether the process at the other end of `stream` is this app's own code, by its signature (rule 58).
pub fn is_ours(stream: &UnixStream) -> bool {
    let (Some(token), Some(requirement)) = (token_of(stream), own_requirement()) else { return false };
    // SAFETY: the name is a constant Security exports, read once and kept by the system.
    let audit = unsafe { CFString::wrap_under_get_rule(kSecGuestAttributeAudit) };
    let attributes: CFDictionary<CFType, CFType> = CFDictionary::from_CFType_pairs(&[(audit.as_CFType(), CFData::from_buffer(&token).as_CFType())]);
    let Some(guest) = made(|out| {
        // SAFETY: a null host asks the system's own, `attributes` is a live dictionary, and `out` is a place for one reference.
        unsafe { SecCodeCopyGuestWithAttributes(std::ptr::null(), attributes.as_concrete_TypeRef(), 0, out) }
    }) else {
        return false;
    };
    // SAFETY: `guest` and `requirement` are live references of the kinds the call takes.
    unsafe { SecCodeCheckValidity(guest.as_CFTypeRef(), 0, requirement.as_CFTypeRef()) == 0 }
}

#[cfg(test)]
mod tests {
    use std::os::unix::net::{UnixListener, UnixStream};
    use std::process::{Command, Stdio};
    use std::time::{Duration, Instant};

    use super::{can_tell, is_ours};
    use crate::hands::testing::TempDir;

    #[test]
    fn a_peer_that_is_this_apps_own_code_is_ours() {
        if !can_tell() {
            // A build with no signature at all (not even the linker's) has nothing to compare with: the answer is no, which the next test shows.
            let (here, there) = UnixStream::pair().expect("a pair of sockets");
            assert!(!is_ours(&here) && !is_ours(&there));
            return;
        }
        let (here, there) = UnixStream::pair().expect("a pair of sockets");
        assert!(is_ours(&here) && is_ours(&there), "this very process is on the other end");
    }

    #[test]
    fn another_program_is_not_ours_whatever_it_says() {
        let dir = TempDir::new("peer");
        let socket = dir.path().join("p.sock");
        let listener = UnixListener::bind(&socket).expect("a socket");
        // The system's own `nc`, signed by Apple: its requirement is not this app's.
        let mut other = Command::new("/usr/bin/nc")
            .arg("-U")
            .arg(&socket)
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .expect("another program connects");
        listener.set_nonblocking(true).expect("non-blocking");
        let started = Instant::now();
        let stream = loop {
            match listener.accept() {
                Ok((stream, _)) => break stream,
                Err(_) if started.elapsed() < Duration::from_secs(10) => std::thread::sleep(Duration::from_millis(20)),
                Err(error) => panic!("no connection: {error}"),
            }
        };
        assert!(!is_ours(&stream));
        let _ = other.kill();
        let _ = other.wait();
    }
}
