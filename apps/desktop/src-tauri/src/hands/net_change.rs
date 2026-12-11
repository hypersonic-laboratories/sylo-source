//! Telling that the Mac's network changed, from what the system lists of its interfaces: a fingerprint of the addresses that matter, taken
//! now and again, and compared with the last. A change makes the host's connection try at once (`driver::Event::Network`) rather than wait out
//! its backoff or its next ping. Pure: the system's reading is `macos/network.rs`, so what counts as a change is tested here.

use std::collections::BTreeSet;
use std::hash::{DefaultHasher, Hash, Hasher};

/// How often the interfaces are read.
pub const EVERY_MS: u64 = 4_000;

/// The interfaces that carry the person's traffic: Ethernet, Wi-Fi and Thunderbolt bridges (`en0`, `en5`), and VPN tunnels (`utun3`, `ppp0`,
/// `ipsec0`). Peer-to-peer and system-internal ones (`awdl0`, `llw0`, `anpi0`, `ap1`) come and go with AirDrop and are no change of the network.
const CARRIERS: [&str; 4] = ["en", "utun", "ppp", "ipsec"];

/// One address an interface holds, as the system lists it: the interface's name and the address's bytes (4 for IPv4, 16 for IPv6).
pub struct Address<'a> {
    pub interface: &'a str,
    pub bytes: &'a [u8],
}

/// Whether an address counts: on a carrying interface, and one that matters.
fn counts(address: &Address<'_>) -> bool {
    CARRIERS.iter().any(|carrier| address.interface.starts_with(carrier)) && matters(address.bytes)
}

/// Whether an address (4 bytes for IPv4, 16 for IPv6) can carry a connection: not loopback, not IPv6's unspecified and not link-local (IPv4
/// 169.254/16, IPv6 fe80::/10), which every interface gets and loses with no meaning for one. A PC, whose system names no interface the way a Mac's
/// does, reads its changes by this alone (`windows::network`).
pub fn matters(bytes: &[u8]) -> bool {
    match *bytes {
        [127, ..] | [169, 254, ..] => false,
        [first, second, ..] if bytes.len() == 16 => !(first == 0xfe && second & 0xc0 == 0x80) && bytes != [0; 16] && bytes != LOOPBACK6,
        [_, _, _, _] => true,
        _ => false,
    }
}

const LOOPBACK6: [u8; 16] = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1];

/// A number that is the same for the same set of counted addresses, whatever order the system lists them in.
pub fn fingerprint<'a>(addresses: impl IntoIterator<Item = Address<'a>>) -> u64 {
    let counted: BTreeSet<(&str, &[u8])> = addresses.into_iter().filter(counts).map(|address| (address.interface, address.bytes)).collect();
    let mut hasher = DefaultHasher::new();
    counted.hash(&mut hasher);
    hasher.finish()
}

/// What the last reading was, and whether the next differs from it. The first reading is no change: there was nothing before it.
#[derive(Default)]
pub struct Changes {
    last: Option<u64>,
}

impl Changes {
    pub fn observe(&mut self, now: u64) -> bool {
        let changed = self.last.is_some_and(|last| last != now);
        self.last = Some(now);
        changed
    }
}

#[cfg(test)]
mod tests {
    use super::{Address, Changes, fingerprint};

    fn at<'a>(interface: &'a str, bytes: &'a [u8]) -> Address<'a> {
        Address { interface, bytes }
    }

    const WIFI: [u8; 4] = [192, 0, 2, 10];
    const OTHER: [u8; 4] = [198, 51, 100, 7];
    const V6: [u8; 16] = [0x20, 0x01, 0x0d, 0xb8, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 5];
    const LINK_LOCAL: [u8; 16] = [0xfe, 0x80, 0, 0, 0, 0, 0, 0, 0x1c, 0, 0, 0, 0, 0, 0, 9];

    #[test]
    fn the_same_addresses_are_the_same_fingerprint_in_any_order() {
        assert_eq!(fingerprint([at("en0", &WIFI), at("en0", &V6)]), fingerprint([at("en0", &V6), at("en0", &WIFI)]));
    }

    #[test]
    fn a_new_address_a_lost_one_or_another_interface_is_a_change() {
        let before = fingerprint([at("en0", &WIFI)]);
        assert_ne!(before, fingerprint([at("en0", &OTHER)]), "joined another network");
        assert_ne!(before, fingerprint([]), "the network went");
        assert_ne!(before, fingerprint([at("en0", &WIFI), at("utun4", &OTHER)]), "a VPN came up");
        assert_ne!(before, fingerprint([at("en1", &WIFI)]), "the same address on another interface");
    }

    #[test]
    fn what_comes_and_goes_with_no_meaning_for_a_connection_is_none() {
        let before = fingerprint([at("en0", &WIFI)]);
        assert_eq!(before, fingerprint([at("en0", &WIFI), at("lo0", &[127, 0, 0, 1]), at("awdl0", &LINK_LOCAL), at("llw0", &OTHER)]));
        assert_eq!(before, fingerprint([at("en0", &WIFI), at("en0", &LINK_LOCAL), at("en0", &[169, 254, 3, 4])]));
        assert_eq!(before, fingerprint([at("en0", &WIFI), at("en0", &[0; 16]), at("utun1", &[127, 0, 0, 1])]));
        assert_eq!(before, fingerprint([at("en0", &WIFI), at("en0", &[1, 2, 3])]), "an address that is neither 4 nor 16 bytes is nothing");
    }

    #[test]
    fn an_address_matters_unless_it_is_loopback_unspecified_or_link_local() {
        assert!(super::matters(&WIFI) && super::matters(&OTHER) && super::matters(&V6));
        for none in [&[127, 0, 0, 1][..], &[169, 254, 3, 4], &LINK_LOCAL, &[0; 16], &[0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1], &[1, 2, 3], &[]] {
            assert!(!super::matters(none), "{none:?}");
        }
    }

    #[test]
    fn the_first_reading_is_no_change_and_each_later_one_is_a_change_only_when_it_differs() {
        let mut changes = Changes::default();
        assert!(!changes.observe(1));
        assert!(!changes.observe(1));
        assert!(changes.observe(2));
        assert!(!changes.observe(2));
        assert!(changes.observe(1));
    }
}
