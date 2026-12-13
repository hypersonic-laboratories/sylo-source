//! A process's start time and state read from the kernel (macOS), with no `ps` started: what `harness::start_token` and `ProcessTable` print, as `ps` prints it.
//! A `ps` takes seconds on a loaded computer, and the coding calls ask for it on every call.
#![allow(unsafe_code)]

pub struct Row {
    pub pid: u32,
    pub parent: u32,
    pub over: bool,
    pub started: String,
}

/// The row of one process, or None when there is no such process (or the kernel would not say).
pub fn read(pid: u32) -> Option<Row> {
    let info = read_info(pid)?;
    Some(Row { pid, parent: info.pbi_ppid, over: info.pbi_status == libc::SZOMB, started: lstart(info.pbi_start_tvsec) })
}

fn read_info(pid: u32) -> Option<libc::proc_bsdinfo> {
    let mut info = std::mem::MaybeUninit::<libc::proc_bsdinfo>::zeroed();
    let size = std::mem::size_of::<libc::proc_bsdinfo>() as libc::c_int;
    // SAFETY: `info` is a buffer of exactly `size` bytes, which the call fills for the one pid and flavor asked.
    let got = unsafe { libc::proc_pidinfo(pid as libc::c_int, libc::PROC_PIDTBSDINFO, 0, info.as_mut_ptr().cast(), size) };
    if got != size {
        return None;
    }
    // SAFETY: the call wrote the whole structure (`got == size`).
    let info = unsafe { info.assume_init() };
    (info.pbi_pid == pid).then_some(info)
}

/// Every process now.
pub fn all() -> Vec<Row> {
    pids().into_iter().filter_map(read).collect()
}

fn pids() -> Vec<u32> {
    // SAFETY: a null buffer asks only for the size the list needs.
    let wanted = unsafe { libc::proc_listallpids(std::ptr::null_mut(), 0) };
    if wanted <= 0 {
        return Vec::new();
    }
    // Room for processes that start between the two calls.
    let mut pids = vec![0 as libc::pid_t; wanted as usize + 64];
    let bytes = (pids.len() * std::mem::size_of::<libc::pid_t>()) as libc::c_int;
    // SAFETY: `pids` is a buffer of `bytes` bytes, which the call fills with pids.
    let got = unsafe { libc::proc_listallpids(pids.as_mut_ptr().cast(), bytes) };
    if got <= 0 {
        return Vec::new();
    }
    pids.truncate(got as usize);
    pids.into_iter().filter(|pid| *pid > 0).map(|pid| pid as u32).collect()
}

/// A process tree with executable paths for naming the app that owns a live session.
/// A protected process can still link the ancestry even if macOS won't reveal its path.
pub fn paths() -> Vec<(u32, u32, String)> {
    let mut path = [0_u8; libc::PROC_PIDPATHINFO_MAXSIZE as usize];
    pids()
        .into_iter()
        .filter_map(|pid| {
            let before = read_info(pid)?;
            // SAFETY: the writable buffer is exactly the capacity supplied; proc_pidpath reads only the executable path, not arguments.
            let got = unsafe { libc::proc_pidpath(pid as libc::c_int, path.as_mut_ptr().cast(), path.len() as u32) };
            let after = read_info(pid)?;
            if (before.pbi_start_tvsec, before.pbi_start_tvusec) != (after.pbi_start_tvsec, after.pbi_start_tvusec) {
                return None;
            }
            let named = usize::try_from(got)
                .ok()
                .and_then(|len| path.get(..len))
                .map(|bytes| String::from_utf8_lossy(bytes.split(|byte| *byte == 0).next().unwrap_or_default()).into_owned())
                .unwrap_or_default();
            Some((pid, after.pbi_ppid, named))
        })
        .collect()
}

/// `ps -o lstart=` in UTC and the C locale, its spaces joined to one: `Thu Nov 27 12:34:56 2026`.
pub fn lstart(seconds: u64) -> String {
    const DAYS: [&str; 7] = ["Thu", "Fri", "Sat", "Sun", "Mon", "Tue", "Wed"];
    const MONTHS: [&str; 12] = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    let (days, rest) = ((seconds / 86_400) as i64, seconds % 86_400);
    // Civil date from days since 1970-01-01 (proleptic Gregorian).
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    format!(
        "{} {} {} {:02}:{:02}:{:02} {}",
        DAYS[(days.rem_euclid(7)) as usize],
        MONTHS[(month - 1) as usize],
        day,
        rest / 3_600,
        rest % 3_600 / 60,
        rest % 60,
        year
    )
}

#[cfg(test)]
mod tests {
    use super::{lstart, paths};

    #[test]
    fn lists_a_real_child_with_its_parent_and_executable() {
        // A bare binary, so the child stays a direct child and does not require a shell or PATH.
        let mut child = std::process::Command::new("/bin/sleep").arg("20").spawn().expect("start fixture child");
        let row = paths().into_iter().find(|(pid, _, _)| *pid == child.id());
        child.kill().expect("end fixture child");
        child.wait().expect("reap fixture child");
        assert_eq!(row, Some((child.id(), std::process::id(), String::from("/bin/sleep"))));
    }

    #[test]
    fn formats_as_ps_does() {
        assert_eq!(lstart(0), "Thu Jan 1 00:00:00 1970");
        assert_eq!(lstart(1_800_000_000), "Fri Jan 15 08:00:00 2027");
        assert_eq!(lstart(951_782_400), "Tue Feb 29 00:00:00 2000");
    }
}
