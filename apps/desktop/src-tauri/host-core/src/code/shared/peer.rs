//! The three questions the endpoint asks the system that no safe call answers: who is on the other end of a unix socket, when a process started and who the person is. The
//! only unsafe code of the shared folder; each call is a plain read of the kernel's own answer.
#![allow(unsafe_code)]

use std::os::fd::AsRawFd;
use std::os::unix::net::UnixStream;

/// The person's own user id.
pub fn uid() -> u32 {
    // SAFETY: `getuid` has no preconditions and cannot fail.
    unsafe { libc::getuid() }
}

/// Who is on the other end of a unix socket, as the kernel says: its process id and user id.
pub fn peer_cred(connection: &UnixStream) -> Option<(i32, u32)> {
    let fd = connection.as_raw_fd();
    #[cfg(target_os = "macos")]
    {
        let mut pid: libc::pid_t = 0;
        let mut size = std::mem::size_of::<libc::pid_t>() as libc::socklen_t;
        // SAFETY: `pid` and `size` are valid for the call's length, and `fd` is open.
        if unsafe { libc::getsockopt(fd, libc::SOL_LOCAL, libc::LOCAL_PEERPID, (&raw mut pid).cast(), &raw mut size) } != 0 {
            return None;
        }
        // SAFETY: an all-zero `xucred` is a valid value, and the call writes at most its size.
        let mut cred: libc::xucred = unsafe { std::mem::zeroed() };
        let mut size = std::mem::size_of::<libc::xucred>() as libc::socklen_t;
        // SAFETY: as above.
        if unsafe { libc::getsockopt(fd, libc::SOL_LOCAL, libc::LOCAL_PEERCRED, (&raw mut cred).cast(), &raw mut size) } != 0 {
            return None;
        }
        Some((pid, cred.cr_uid))
    }
    #[cfg(not(target_os = "macos"))]
    {
        // SAFETY: an all-zero `ucred` is a valid value, and the call writes at most its size.
        let mut cred: libc::ucred = unsafe { std::mem::zeroed() };
        let mut size = std::mem::size_of::<libc::ucred>() as libc::socklen_t;
        // SAFETY: `cred` and `size` are valid for the call's length, and `fd` is open.
        if unsafe { libc::getsockopt(fd, libc::SOL_SOCKET, libc::SO_PEERCRED, (&raw mut cred).cast(), &raw mut size) } != 0 {
            return None;
        }
        Some((cred.pid, cred.uid))
    }
}

/// When a process started, as the kernel keeps it (seconds on macOS, clock ticks since boot on Linux): the same number Sylo RS writes in its own record.
pub fn proc_start(pid: i32) -> Option<i64> {
    if pid <= 0 {
        return None;
    }
    #[cfg(target_os = "macos")]
    {
        // SAFETY: an all-zero `proc_bsdinfo` is a valid value, and the call writes at most the size it is given.
        let mut info: libc::proc_bsdinfo = unsafe { std::mem::zeroed() };
        let size = std::mem::size_of::<libc::proc_bsdinfo>() as libc::c_int;
        // SAFETY: `info` is valid for `size` bytes.
        let got = unsafe { libc::proc_pidinfo(pid, libc::PROC_PIDTBSDINFO, 0, (&raw mut info).cast(), size) };
        (got == size && info.pbi_start_tvsec != 0).then(|| i64::try_from(info.pbi_start_tvsec).ok()).flatten()
    }
    #[cfg(not(target_os = "macos"))]
    {
        let stat = std::fs::read_to_string(format!("/proc/{pid}/stat")).ok()?;
        // The name is in parentheses and may hold spaces: the fields count from the last ")".
        let rest = &stat[stat.rfind(')')? + 1..];
        rest.split_whitespace().nth(19)?.parse().ok()
    }
}
