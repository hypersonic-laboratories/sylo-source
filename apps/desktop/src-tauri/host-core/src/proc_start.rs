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
    let mut info = std::mem::MaybeUninit::<libc::proc_bsdinfo>::zeroed();
    let size = std::mem::size_of::<libc::proc_bsdinfo>() as libc::c_int;
    // SAFETY: `info` is a buffer of exactly `size` bytes, which the call fills for the one pid and flavor asked.
    let got = unsafe { libc::proc_pidinfo(pid as libc::c_int, libc::PROC_PIDTBSDINFO, 0, info.as_mut_ptr().cast(), size) };
    if got != size {
        return None;
    }
    // SAFETY: the call wrote the whole structure (`got == size`).
    let info = unsafe { info.assume_init() };
    if info.pbi_pid != pid {
        return None;
    }
    Some(Row { pid, parent: info.pbi_ppid, over: info.pbi_status == libc::SZOMB, started: lstart(info.pbi_start_tvsec) })
}

/// Every process now.
pub fn all() -> Vec<Row> {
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
    pids.into_iter().filter(|pid| *pid > 0).filter_map(|pid| read(pid as u32)).collect()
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
    use super::lstart;

    #[test]
    fn formats_as_ps_does() {
        assert_eq!(lstart(0), "Thu Jan 1 00:00:00 1970");
        assert_eq!(lstart(1_800_000_000), "Fri Jan 15 08:00:00 2027");
        assert_eq!(lstart(951_782_400), "Tue Feb 29 00:00:00 2000");
    }
}
