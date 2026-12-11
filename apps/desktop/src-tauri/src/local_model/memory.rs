//! How much memory this computer has, in bytes, as the system says (0 when it can't be told, which the probe treats as fitting).

#![allow(unsafe_code)]

#[cfg(target_os = "macos")]
pub fn physical() -> u64 {
    let mut bytes: u64 = 0;
    let mut length = std::mem::size_of::<u64>();
    // SAFETY: the name is a NUL-terminated string, and `bytes` is `length` bytes of writable memory that outlives the call; no new value is set.
    let status = unsafe { libc::sysctlbyname(c"hw.memsize".as_ptr(), (&raw mut bytes).cast(), &raw mut length, std::ptr::null_mut(), 0) };
    if status == 0 { bytes } else { 0 }
}

#[cfg(target_os = "windows")]
pub fn physical() -> u64 {
    use windows::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};

    let mut status = MEMORYSTATUSEX { dwLength: u32::try_from(std::mem::size_of::<MEMORYSTATUSEX>()).unwrap_or(0), ..Default::default() };
    // SAFETY: `status` is a MEMORYSTATUSEX with its length set, alive for the call.
    if unsafe { GlobalMemoryStatusEx(&raw mut status) }.is_ok() { status.ullTotalPhys } else { 0 }
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
pub fn physical() -> u64 {
    let Ok(info) = std::fs::read_to_string("/proc/meminfo") else { return 0 };
    let kilobytes = info.lines().find_map(|line| line.strip_prefix("MemTotal:")).and_then(|rest| rest.trim().trim_end_matches("kB").trim().parse::<u64>().ok());
    kilobytes.map_or(0, |kilobytes| kilobytes.saturating_mul(1024))
}

#[cfg(test)]
mod tests {
    #[test]
    fn the_system_tells_its_memory() {
        assert!(super::physical() >= 1 << 30, "at least a gibibyte");
    }
}
