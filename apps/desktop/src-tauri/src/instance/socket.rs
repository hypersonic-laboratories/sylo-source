//! The handshake over a Unix socket, apart from where the socket lives: Linux's abstract name in the app, a path in a temporary folder in the
//! tests, which run it on every Unix. A second launch connects and writes `show`; the first reads exactly that, from a peer it accepts,
//! answers `here` and shows its window. A first that is on its way out (restarting into a new build) answers nothing, so the new run isn't
//! sent away by the one ending. Nothing else is said either way.

use std::io::{self, Read, Write};
use std::os::unix::net::{UnixListener, UnixStream};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use crate::hands::log;

/// The one thing a second launch says, and the first's answer.
pub const SHOW: &[u8] = b"show\n";
pub const HERE: &[u8] = b"here\n";
/// How long either side waits on the other: the handshake is one short write.
const WAIT: Duration = Duration::from_secs(2);

/// What taking the socket came to.
#[derive(Debug)]
pub enum Bound {
    /// This is the first instance, listening.
    Listening(UnixListener),
    /// Another instance of this person's holds it and was asked to show its window.
    Told,
    /// Another instance of this person's holds it and was left as it is: nothing was said to it.
    Left,
    /// Neither: the socket couldn't be taken, or the one holding it isn't this person's or didn't hear. This launch runs on alone.
    Alone,
}

/// Takes the socket with `bind`. When another process holds it, connects with `connect` and, if `ours` says the peer is this person's,
/// asks it to show its window.
pub fn bind_or_tell(
    bind: impl FnOnce() -> io::Result<UnixListener>,
    connect: impl FnOnce() -> io::Result<UnixStream>,
    ours: impl Fn(&UnixStream) -> bool,
) -> Bound {
    bind_or(bind, connect, ours, |stream| {
        if tell(stream).is_ok() {
            Bound::Told
        } else {
            log::event("instance.not_heard", &[]);
            Bound::Alone
        }
    })
}

/// As `bind_or_tell`, for a launch nobody opened (at login, a wake): an instance of this person's is left as it is, its window where it was.
pub fn bind_or_leave(
    bind: impl FnOnce() -> io::Result<UnixListener>,
    connect: impl FnOnce() -> io::Result<UnixStream>,
    ours: impl Fn(&UnixStream) -> bool,
) -> Bound {
    bind_or(bind, connect, ours, |_| Bound::Left)
}

fn bind_or(
    bind: impl FnOnce() -> io::Result<UnixListener>,
    connect: impl FnOnce() -> io::Result<UnixStream>,
    ours: impl Fn(&UnixStream) -> bool,
    found: impl FnOnce(UnixStream) -> Bound,
) -> Bound {
    match bind() {
        Ok(listener) => Bound::Listening(listener),
        Err(error) if error.kind() == io::ErrorKind::AddrInUse => match connect() {
            Ok(stream) if ours(&stream) => found(stream),
            Ok(_) => {
                log::event("instance.held_by_another_user", &[]);
                Bound::Alone
            }
            Err(_) => {
                log::event("instance.unreachable", &[]);
                Bound::Alone
            }
        },
        Err(_) => {
            log::event("instance.unbound", &[]);
            Bound::Alone
        }
    }
}

// Says `show` and waits for `here`: an instance that doesn't answer is ending, or stuck, and this launch runs on.
fn tell(mut stream: UnixStream) -> io::Result<()> {
    stream.set_write_timeout(Some(WAIT))?;
    stream.set_read_timeout(Some(WAIT))?;
    stream.write_all(SHOW)?;
    stream.flush()?;
    if says(&mut stream, HERE) { Ok(()) } else { Err(io::Error::new(io::ErrorKind::TimedOut, "no answer")) }
}

/// Whether `stream` says exactly `words` next, within its read timeout.
fn says(stream: &mut UnixStream, words: &[u8]) -> bool {
    let mut heard = vec![0_u8; words.len()];
    stream.read_exact(&mut heard).is_ok() && heard == words
}

/// Answers each connection to `listener` from a peer `ours` accepts that says `show` by calling `show`, one at a time, on a thread of its own,
/// until `leaving` is set.
pub fn serve(listener: UnixListener, ours: impl Fn(&UnixStream) -> bool + Send + 'static, leaving: &'static AtomicBool, show: impl Fn() + Send + 'static) {
    let started = std::thread::Builder::new().name(String::from("sylo-instance")).spawn(move || {
        for stream in listener.incoming() {
            let Ok(mut stream) = stream else { continue };
            if !ours(&stream) || stream.set_read_timeout(Some(WAIT)).is_err() || stream.set_write_timeout(Some(WAIT)).is_err() || !says(&mut stream, SHOW) {
                continue;
            }
            if leaving.load(Ordering::SeqCst) {
                continue;
            }
            // An asker that went before the answer runs on alone; the window shows all the same, as the person asked.
            let _ = stream.write_all(HERE);
            show();
        }
    });
    if started.is_err() {
        log::event("instance.unserved", &[]);
    }
}

#[cfg(test)]
mod tests {
    use std::io::Write;
    use std::os::unix::net::{UnixListener, UnixStream};
    use std::path::Path;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::mpsc;
    use std::time::Duration;

    use super::{Bound, bind_or_leave, bind_or_tell, serve};
    use crate::hands::testing::TempDir;

    static STAYING: AtomicBool = AtomicBool::new(false);

    fn claim(path: &Path, ours: bool) -> Bound {
        bind_or_tell(|| UnixListener::bind(path), || UnixStream::connect(path), move |_| ours)
    }

    #[test]
    fn a_second_launch_asks_the_first_to_show_its_window() {
        let dir = TempDir::new("instance");
        let path = dir.path().join("s");
        let Bound::Listening(listener) = claim(&path, true) else { panic!("the first launch listens") };
        let (shown, heard) = mpsc::channel();
        serve(
            listener,
            |_| true,
            &STAYING,
            move || {
                let _ = shown.send(());
            },
        );
        assert!(matches!(claim(&path, true), Bound::Told), "the second is told another runs");
        assert_eq!(heard.recv_timeout(Duration::from_secs(5)), Ok(()), "and the first shows its window");
        assert!(matches!(claim(&path, true), Bound::Told), "again, every time");
        assert_eq!(heard.recv_timeout(Duration::from_secs(5)), Ok(()));
    }

    #[test]
    fn a_launch_nobody_opened_leaves_the_first_as_it_is() {
        let dir = TempDir::new("instance-quiet");
        let path = dir.path().join("s");
        let Bound::Listening(listener) = claim(&path, true) else { panic!("the first launch listens") };
        let (shown, heard) = mpsc::channel();
        serve(
            listener,
            |_| true,
            &STAYING,
            move || {
                let _ = shown.send(());
            },
        );
        let quiet = |ours: bool| bind_or_leave(|| UnixListener::bind(&path), || UnixStream::connect(&path), move |_| ours);
        assert!(matches!(quiet(true), Bound::Left), "another runs, and this launch ends");
        assert!(heard.recv_timeout(Duration::from_millis(500)).is_err(), "and the first was asked nothing");
        assert!(matches!(quiet(false), Bound::Alone), "another user's is never obeyed, quietly or not");
        assert!(matches!(claim(&path, true), Bound::Told), "a launch the person made still asks");
        assert_eq!(heard.recv_timeout(Duration::from_secs(5)), Ok(()));
    }

    #[test]
    fn a_socket_another_user_holds_is_never_obeyed() {
        let dir = TempDir::new("instance-other");
        let path = dir.path().join("s");
        let Bound::Listening(_listener) = claim(&path, true) else { panic!("held") };
        assert!(matches!(claim(&path, false), Bound::Alone), "a peer that isn't this person's: the launch runs on alone");
    }

    #[test]
    fn the_first_answers_only_its_own_and_only_show() {
        let dir = TempDir::new("instance-strict");
        let path = dir.path().join("s");
        let Bound::Listening(listener) = claim(&path, true) else { panic!("held") };
        let (shown, heard) = mpsc::channel();
        let (asked, refusals) = mpsc::channel::<()>();
        // The first stream is from a peer it refuses; the second says something else; neither shows the window. A refused peer's stream is
        // closed the moment `ours` says no, so `ours` waits for the test's peer to finish writing before it answers: otherwise a peer that
        // writes after that close gets a broken pipe, which is the test racing the server, not the server misbehaving.
        let (written, wrote) = mpsc::channel::<()>();
        let peers = std::sync::Mutex::new((0_u32, wrote));
        serve(
            listener,
            move |_| {
                let mut seen = peers.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
                seen.0 += 1;
                let _ = asked.send(());
                let refused = seen.0 == 1;
                // Only the two odd peers are held back; the real second launch at the end writes on its own.
                if seen.0 <= 2 {
                    seen.1.recv_timeout(Duration::from_secs(5)).expect("the odd peer finished writing");
                }
                !refused
            },
            &STAYING,
            move || {
                let _ = shown.send(());
            },
        );
        let mut first = UnixStream::connect(&path).expect("connects");
        first.write_all(b"show\n").expect("written");
        written.send(()).expect("the first peer's write is reported");
        refusals.recv_timeout(Duration::from_secs(5)).expect("the first peer was looked at");
        let mut second = UnixStream::connect(&path).expect("connects");
        second.write_all(b"open /etc/passwd\n").expect("written");
        written.send(()).expect("the second peer's write is reported");
        refusals.recv_timeout(Duration::from_secs(5)).expect("the second peer was looked at");
        assert!(heard.recv_timeout(Duration::from_millis(300)).is_err(), "nothing shown");
        assert!(matches!(claim(&path, true), Bound::Told));
        assert_eq!(heard.recv_timeout(Duration::from_secs(5)), Ok(()));
    }

    #[test]
    fn an_instance_on_its_way_out_lets_the_new_run_start() {
        static LEAVING: AtomicBool = AtomicBool::new(false);
        let dir = TempDir::new("instance-leaving");
        let path = dir.path().join("s");
        let Bound::Listening(listener) = claim(&path, true) else { panic!("held") };
        let (shown, heard) = mpsc::channel();
        serve(
            listener,
            |_| true,
            &LEAVING,
            move || {
                let _ = shown.send(());
            },
        );
        LEAVING.store(true, Ordering::SeqCst);
        assert!(matches!(claim(&path, true), Bound::Alone), "a restart's new run isn't sent away by the run ending");
        assert!(heard.recv_timeout(Duration::from_millis(300)).is_err(), "and the ending run shows nothing");
    }

    #[test]
    fn a_socket_nobody_answers_on_leaves_the_launch_alone() {
        let dir = TempDir::new("instance-stale");
        let path = dir.path().join("s");
        // A path left by a process that ended: taken, but nobody listens behind it.
        drop(UnixListener::bind(&path).expect("bound"));
        assert!(matches!(claim(&path, true), Bound::Alone));
    }
}
