//! Telling the driver that the PC's network changed, as `macos/network.rs` does a Mac's: IP Helper calls back on a thread of the system's whenever one
//! of the PC's addresses comes, goes or changes (`NotifyUnicastIpAddressChange`), and an address that matters (`net_change::matters`) makes the host's
//! connection try at once (`driver::Event::Network`) rather than wait out its backoff or its next ping. A burst of them, as one network gives way to
//! another, is told once, after it settles. Reads the address alone, never a packet, and logs nothing.

#![allow(unsafe_code)]

use std::ffi::c_void;
use std::sync::mpsc::{self, Sender};
use std::time::Duration;

use windows::Win32::Foundation::{HANDLE, NO_ERROR};
use windows::Win32::NetworkManagement::IpHelper::{MIB_NOTIFICATION_TYPE, MIB_UNICASTIPADDRESS_ROW, NotifyUnicastIpAddressChange};
use windows::Win32::Networking::WinSock::{AF_INET, AF_INET6, AF_UNSPEC};

use super::super::driver::{Driver, Event};
use super::super::net_change;

/// How long a change waits for the rest of its burst before it is told. Provisional: the Mac reads its interfaces every 4 seconds, so a change there is
/// told within that, and one of a burst here within a second.
const SETTLE: Duration = Duration::from_secs(1);

/// The address a row names, as its bytes: 4 for IPv4, 16 for IPv6, none for another family.
fn bytes_of(row: &MIB_UNICASTIPADDRESS_ROW) -> Option<Vec<u8>> {
    // SAFETY: every member of the union starts with the family, which says which member the system filled.
    let family = unsafe { row.Address.si_family };
    if family == AF_INET {
        // SAFETY: an IPv4 address, as its family says; the address is in network order, the bytes as they go on the wire.
        Some(unsafe { row.Address.Ipv4.sin_addr.S_un.S_addr }.to_ne_bytes().to_vec())
    } else if family == AF_INET6 {
        // SAFETY: an IPv6 address, as its family says.
        Some(unsafe { row.Address.Ipv6.sin6_addr.u.Byte }.to_vec())
    } else {
        None
    }
}

/// Whether the row's change can matter for a connection: a row the system gave none for, or an address of either family that matters.
fn matters(row: Option<&MIB_UNICASTIPADDRESS_ROW>) -> bool {
    row.is_none_or(|row| bytes_of(row).is_some_and(|bytes| net_change::matters(&bytes)))
}

unsafe extern "system" fn changed(context: *const c_void, row: *const MIB_UNICASTIPADDRESS_ROW, _kind: MIB_NOTIFICATION_TYPE) {
    // SAFETY: the row the system passes for this call, or null, read only while the call lasts.
    if !matters(unsafe { row.as_ref() }) {
        return;
    }
    // SAFETY: `watch` gave the address of a sender it leaked, which lives as long as the process, and a sender may be used from any thread.
    let told = unsafe { &*context.cast::<Sender<()>>() };
    let _ = told.send(());
}

/// Starts telling `driver` of each change of the PC's addresses, for as long as the app runs: the registration and its thread end with the process.
/// False when the system took no registration.
pub fn watch(driver: Driver) -> bool {
    let (told, changes) = mpsc::channel::<()>();
    let settle = move || {
        while changes.recv().is_ok() {
            std::thread::sleep(SETTLE);
            while changes.try_recv().is_ok() {}
            driver.send(Event::Network);
        }
    };
    if std::thread::Builder::new().name(String::from("sylo-hands-net")).spawn(settle).is_err() {
        return false;
    }
    // Kept for good: the system calls back with this address for as long as the registration lasts, which is the process's life.
    let context: &'static Sender<()> = Box::leak(Box::new(told));
    let mut registration = HANDLE::default();
    // SAFETY: a callback of the type the system calls, a context that outlives every call of it, no first call for the addresses already there, and a
    // place for the handle, which is never given back.
    let status =
        unsafe { NotifyUnicastIpAddressChange(AF_UNSPEC, Some(changed), Some(std::ptr::from_ref(context).cast::<c_void>()), false, &raw mut registration) };
    status == NO_ERROR
}

#[cfg(test)]
mod tests {
    use windows::Win32::NetworkManagement::IpHelper::MIB_UNICASTIPADDRESS_ROW;
    use windows::Win32::Networking::WinSock::{AF_INET, AF_INET6, IN_ADDR, IN_ADDR_0, IN6_ADDR, IN6_ADDR_0, SOCKADDR_IN, SOCKADDR_IN6, SOCKADDR_INET};

    use super::{bytes_of, matters};

    fn v4(bytes: [u8; 4]) -> MIB_UNICASTIPADDRESS_ROW {
        let address = SOCKADDR_IN { sin_family: AF_INET, sin_addr: IN_ADDR { S_un: IN_ADDR_0 { S_addr: u32::from_ne_bytes(bytes) } }, ..Default::default() };
        MIB_UNICASTIPADDRESS_ROW { Address: SOCKADDR_INET { Ipv4: address }, ..Default::default() }
    }

    fn v6(bytes: [u8; 16]) -> MIB_UNICASTIPADDRESS_ROW {
        let address = SOCKADDR_IN6 { sin6_family: AF_INET6, sin6_addr: IN6_ADDR { u: IN6_ADDR_0 { Byte: bytes } }, ..Default::default() };
        MIB_UNICASTIPADDRESS_ROW { Address: SOCKADDR_INET { Ipv6: address }, ..Default::default() }
    }

    #[test]
    fn a_row_is_read_as_the_address_its_family_says() {
        assert_eq!(bytes_of(&v4([192, 0, 2, 10])), Some(vec![192, 0, 2, 10]));
        let documentation = [0x20, 0x01, 0x0d, 0xb8, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 5];
        assert_eq!(bytes_of(&v6(documentation)), Some(documentation.to_vec()));
        assert_eq!(bytes_of(&MIB_UNICASTIPADDRESS_ROW::default()), None, "no family");
    }

    #[test]
    fn a_change_matters_unless_its_address_never_carries_a_connection() {
        assert!(matters(Some(&v4([192, 0, 2, 10]))));
        assert!(matters(None), "a change the system names no row for");
        for none in [v4([127, 0, 0, 1]), v4([169, 254, 1, 2]), v6([0xfe, 0x80, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1]), MIB_UNICASTIPADDRESS_ROW::default()]
        {
            assert!(!matters(Some(&none)));
        }
    }
}
