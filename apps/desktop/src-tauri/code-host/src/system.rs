//! What the box's code host asks of Linux itself, and the one module of it that calls the system's C: the drop from root to the box's user,
//! keeping the host's memory from the user's other processes, and the peer check on the permission socket (the device-host spec, rule 80).

#![allow(unsafe_code)]

use std::ffi::CString;
use std::fs;
use std::io;
use std::os::fd::AsRawFd;
use std::os::unix::fs::MetadataExt;
use std::os::unix::net::UnixStream;

/// Whether this process runs as root: supervisord starts the host so, to read the start's secret from a file only root reads.
pub fn is_root() -> bool {
    // SAFETY: geteuid takes nothing and cannot fail.
    unsafe { libc::geteuid() == 0 }
}

/// Drops from root to `user` for good: its groups, then its group, then its id, each checked. From then on the host is not dumpable, so no
/// other process of the box's user (a coding run's tools, a page that took Chrome over) can read its memory, where the secret is, or attach
/// to it. Gives the user's id.
pub fn drop_to(user: &str) -> io::Result<u32> {
    let name = CString::new(user).map_err(|_| io::Error::new(io::ErrorKind::InvalidInput, "a user's name holds no NUL"))?;
    // SAFETY: `name` is a valid C string for the call; the entry getpwnam gives is static storage, read here at once and copied.
    let (uid, gid) = unsafe {
        let entry = libc::getpwnam(name.as_ptr());
        if entry.is_null() {
            return Err(io::Error::new(io::ErrorKind::NotFound, "no such user"));
        }
        ((*entry).pw_uid, (*entry).pw_gid)
    };
    // SAFETY: `name` is a valid C string, and the group is the user's own.
    if unsafe { libc::initgroups(name.as_ptr(), gid) } != 0 {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: plain calls on numbers, each checked.
    if unsafe { libc::setgid(gid) } != 0 {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: as above; the group is dropped first, as a process that is no longer root could not change it after.
    if unsafe { libc::setuid(uid) } != 0 {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: a plain call with numbers. The kernel resets the flag at the change of id already; this says so outright.
    if unsafe { libc::prctl(libc::PR_SET_DUMPABLE, 0, 0, 0, 0) } != 0 {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: getuid takes nothing and cannot fail.
    if unsafe { libc::getuid() } != uid || is_root() {
        return Err(io::Error::new(io::ErrorKind::PermissionDenied, "the drop did not hold"));
    }
    Ok(uid)
}

/// Whether the process on the other end of the permission socket is this very program, run as this host's user (rule 80): the kernel names
/// the peer (`SO_PEERCRED`, the process that connected), and it is taken only when its user is the host's and its executable is the same
/// file as the host's own, by device and inode. The helper and Codex's bridge are this program, started by the run's program or wrapper, so
/// they always are; any other program of the box's user, whatever token it found, is not.
pub fn is_ours(stream: &UnixStream) -> bool {
    let mut credentials = libc::ucred { pid: 0, uid: 0, gid: 0 };
    let Ok(mut length) = libc::socklen_t::try_from(std::mem::size_of::<libc::ucred>()) else { return false };
    let expected = length;
    // SAFETY: `credentials` is `length` bytes of writable memory that outlives the call, and the descriptor is the stream's own, open for it.
    let status = unsafe { libc::getsockopt(stream.as_raw_fd(), libc::SOL_SOCKET, libc::SO_PEERCRED, std::ptr::from_mut(&mut credentials).cast(), &mut length) };
    // SAFETY: geteuid takes nothing and cannot fail.
    let own = unsafe { libc::geteuid() };
    if status != 0 || length != expected || credentials.pid <= 0 || credentials.uid != own {
        return false;
    }
    same_file(&format!("/proc/{}/exe", credentials.pid), "/proc/self/exe")
}

// Two paths that lead to one file, by its device and inode once their links are followed.
fn same_file(one: &str, other: &str) -> bool {
    match (fs::metadata(one), fs::metadata(other)) {
        (Ok(one), Ok(other)) => one.dev() == other.dev() && one.ino() == other.ino(),
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use std::os::unix::net::UnixStream;

    use super::{is_ours, same_file};

    #[test]
    fn this_process_is_its_own_peer_and_a_file_is_itself() {
        // Both ends are this test process: the same user and the same executable.
        let (one, _other) = UnixStream::pair().expect("a pair");
        assert!(is_ours(&one));
        assert!(same_file("/proc/self/exe", "/proc/self/exe"));
        assert!(!same_file("/proc/self/exe", "/bin/sh"));
        assert!(!same_file("/proc/0/exe", "/proc/self/exe"), "no such process");
    }

    #[test]
    fn another_program_on_the_socket_is_not_ours() {
        use std::io::Read;
        use std::os::unix::net::UnixListener;
        use std::process::Command;
        let dir = std::env::temp_dir().join(format!("sylo-box-peer-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("a folder");
        let path = dir.join("peer.sock");
        let listener = UnixListener::bind(&path).expect("a socket");
        // A shell's own program connects (Python, as the shell can't), holding the connection until it is read.
        let script = format!("import socket,time; s=socket.socket(socket.AF_UNIX); s.connect('{}'); time.sleep(2)", path.display());
        let child = Command::new("python3").args(["-c", &script]).spawn();
        if let Ok(mut child) = child {
            let (mut stream, _) = listener.accept().expect("a connection");
            assert!(!is_ours(&stream), "python3 is another program, of the same user");
            let mut nothing = [0_u8; 1];
            let _ = stream.set_read_timeout(Some(std::time::Duration::from_millis(10)));
            let _ = stream.read(&mut nothing);
            let _ = child.wait();
        }
        let _ = std::fs::remove_dir_all(&dir);
    }
}
