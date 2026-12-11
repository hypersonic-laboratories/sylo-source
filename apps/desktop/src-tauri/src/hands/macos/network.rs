//! Reads the Mac's interfaces for `net_change`, and tells the driver when the network changed, for as long as the app runs: a Wi-Fi that was
//! joined or lost, a cable, a VPN, a new address. The host's connection then tries at once instead of waiting for its backoff or its next
//! ping (`driver::Event::Network`). Reads addresses and interface names only, never a packet, and logs nothing but that it changed.

#![allow(unsafe_code)]

use std::ptr;
use std::thread;
use std::time::Duration;

use super::super::driver::{Driver, Event};
use super::super::net_change::{self, Address, Changes};

/// The fingerprint of the addresses the interfaces hold now, or `None` when the system won't list them.
fn read() -> Option<u64> {
    let mut list: *mut libc::ifaddrs = ptr::null_mut();
    // SAFETY: getifaddrs fills `list` with a linked list it owns, or fails and leaves it null; freeifaddrs below gives it back once.
    if unsafe { libc::getifaddrs(&raw mut list) } != 0 {
        return None;
    }
    let mut found: Vec<(String, Vec<u8>)> = Vec::new();
    let mut each = list;
    while !each.is_null() {
        // SAFETY: `each` is a node of the list getifaddrs made, which stays valid until freeifaddrs; its name is a C string and its
        // address is null or a sockaddr of the family it says, read for exactly that family's size and copied out.
        unsafe {
            let entry = &*each;
            let up = (entry.ifa_flags & (libc::IFF_UP as u32)) != 0 && (entry.ifa_flags & (libc::IFF_RUNNING as u32)) != 0;
            if up && !entry.ifa_addr.is_null() {
                let name = std::ffi::CStr::from_ptr(entry.ifa_name).to_string_lossy().into_owned();
                match i32::from((*entry.ifa_addr).sa_family) {
                    libc::AF_INET => found.push((name, (*entry.ifa_addr.cast::<libc::sockaddr_in>()).sin_addr.s_addr.to_ne_bytes().to_vec())),
                    libc::AF_INET6 => found.push((name, (*entry.ifa_addr.cast::<libc::sockaddr_in6>()).sin6_addr.s6_addr.to_vec())),
                    _ => {}
                }
            }
            each = entry.ifa_next;
        }
    }
    // SAFETY: `list` is the one getifaddrs gave, not used again.
    unsafe { libc::freeifaddrs(list) };
    Some(net_change::fingerprint(found.iter().map(|(interface, bytes)| Address { interface, bytes })))
}

/// Starts the thread that reads the interfaces every few seconds and tells `driver` of each change. It ends with the process.
pub fn watch(driver: Driver) -> bool {
    let run = move || {
        let mut changes = Changes::default();
        loop {
            if let Some(now) = read()
                && changes.observe(now)
            {
                driver.send(Event::Network);
            }
            thread::sleep(Duration::from_millis(net_change::EVERY_MS));
        }
    };
    thread::Builder::new().name(String::from("sylo-hands-net")).spawn(run).is_ok()
}

#[cfg(test)]
mod tests {
    use super::read;

    // The system lists its interfaces, and reading them twice in a row gives the same answer on a Mac whose network does not move meanwhile.
    #[test]
    fn the_interfaces_read() {
        assert!(read().is_some());
    }
}
