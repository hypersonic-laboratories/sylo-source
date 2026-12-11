//! Linux's one instance: the abstract socket `\0<identifier>.<uid>` (`super::socket` holds the handshake), and the peer check that keeps
//! another user's process from answering for this person's app or asking it to show its window.

#![allow(unsafe_code)]

use std::os::fd::AsRawFd;
use std::os::linux::net::SocketAddrExt;
use std::os::unix::net::{SocketAddr, UnixListener, UnixStream};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use super::socket::{self, Bound};
use super::{Claim, Held};
use crate::hands::log;

/// Set once this run is ending to start again: it answers no launch from then on.
static LEAVING: AtomicBool = AtomicBool::new(false);
/// How long a run that couldn't take the name (the run before it was ending) keeps trying to, and how often.
const RETRY_FOR: u32 = 40;
const RETRY_EVERY: Duration = Duration::from_millis(250);

/// The name this run holds, or the one it tries to take once the run that holds it has gone.
pub enum Place {
    Held(UnixListener),
    Waiting(SocketAddr),
    None,
}

impl Place {
    pub fn serve(self, show: impl Fn() + Send + 'static) {
        match self {
            Self::Held(listener) => socket::serve(listener, is_this_persons, &LEAVING, show),
            // A name held by a run on its way out frees when it ends; one held by another user's process never does, and the tries stop.
            Self::Waiting(address) => {
                let started = std::thread::Builder::new().name(String::from("sylo-instance")).spawn(move || {
                    for _ in 0..RETRY_FOR {
                        std::thread::sleep(RETRY_EVERY);
                        if let Ok(listener) = UnixListener::bind_addr(&address) {
                            socket::serve(listener, is_this_persons, &LEAVING, show);
                            return;
                        }
                    }
                    log::event("instance.not_held", &[]);
                });
                if started.is_err() {
                    log::event("instance.unserved", &[]);
                }
            }
            Self::None => {}
        }
    }
}

pub fn leaving() {
    LEAVING.store(true, Ordering::SeqCst);
}

/// This process's user.
fn user() -> libc::uid_t {
    // SAFETY: geteuid takes nothing and cannot fail.
    unsafe { libc::geteuid() }
}

/// Whether the process on the other end of `stream` runs as this process's user, as the kernel names it (`SO_PEERCRED`).
pub fn is_this_persons(stream: &UnixStream) -> bool {
    let mut credentials = libc::ucred { pid: 0, uid: 0, gid: 0 };
    let Ok(mut length) = libc::socklen_t::try_from(std::mem::size_of::<libc::ucred>()) else { return false };
    let expected = length;
    // SAFETY: `credentials` is `length` bytes of writable memory that outlives the call, and the descriptor is the stream's own, open for it.
    let status = unsafe { libc::getsockopt(stream.as_raw_fd(), libc::SOL_SOCKET, libc::SO_PEERCRED, std::ptr::from_mut(&mut credentials).cast(), &mut length) };
    status == 0 && length == expected && credentials.pid > 0 && credentials.uid == user()
}

pub fn claim(identifier: &str) -> Claim {
    claimed(identifier, |address| socket::bind_or_tell(|| UnixListener::bind_addr(address), || UnixStream::connect_addr(address), is_this_persons))
}

/// As `claim`, for a launch nobody opened: an instance that runs is not asked to show its window.
pub fn claim_quietly(identifier: &str) -> Claim {
    claimed(identifier, |address| socket::bind_or_leave(|| UnixListener::bind_addr(address), || UnixStream::connect_addr(address), is_this_persons))
}

fn claimed(identifier: &str, bind: impl FnOnce(&SocketAddr) -> Bound) -> Claim {
    let Ok(address) = SocketAddr::from_abstract_name(format!("{identifier}.{}", user()).as_bytes()) else {
        return Claim::First(Held { place: Place::None });
    };
    match bind(&address) {
        Bound::Listening(listener) => Claim::First(Held { place: Place::Held(listener) }),
        Bound::Told | Bound::Left => Claim::Second,
        Bound::Alone => Claim::First(Held { place: Place::Waiting(address) }),
    }
}

#[cfg(test)]
mod tests {
    use std::os::unix::net::UnixStream;

    use super::is_this_persons;

    #[test]
    fn a_peer_of_this_user_is_this_persons() {
        let (one, other) = UnixStream::pair().expect("a pair");
        assert!(is_this_persons(&one));
        assert!(is_this_persons(&other));
    }
}
