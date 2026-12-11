//! Windows' time zone database for a routine's schedule: the ICU the system ships (`icuin.dll`, `icuuc.dll`, Windows 10 1703 and later), kept current by
//! Windows Update, as Core Foundation's is by macOS. ICU is also what `Intl.DateTimeFormat` asks in the key-release Worker and on the person's devices,
//! so a zone it knows names the same instants. Every call below is the `windows` crate's binding of the C function of that name, with the arguments its
//! declaration takes.

use windows::Win32::Globalization::{
    U_ZERO_ERROR, UCAL_DST_OFFSET, UCAL_GREGORIAN, UCAL_ZONE_OFFSET, UErrorCode, ucal_close, ucal_get, ucal_getCanonicalTimeZoneID, ucal_open,
    ucal_openTimeZones, ucal_setMillis, uenum_close, uenum_unext,
};
use windows::core::s;

/// What ICU answers for a name it doesn't know, which `ucal_open` would otherwise run as UTC.
const UNKNOWN: &str = "Etc/Unknown";

const fn failed(status: UErrorCode) -> bool {
    status.0 > 0
}

/// A zone ICU knows, by its name as UTF-16, opened for each question.
#[derive(Clone, Debug)]
pub struct Zone(Vec<u16>);

impl Zone {
    /// The zone's UTC offset at `instant`, in milliseconds: 0 where ICU can't say, which only a failure to allocate gets to.
    pub fn offset(&self, instant: i64) -> i64 {
        let length = i32::try_from(self.0.len()).unwrap_or(0);
        let mut status = U_ZERO_ERROR;
        // SAFETY: the name is alive for the call, which copies it, and `length` is its length; the locale is a constant string. A calendar it gives is
        // closed below.
        let calendar = unsafe { ucal_open(self.0.as_ptr(), length, s!("en_US"), UCAL_GREGORIAN, &raw mut status) };
        if failed(status) || calendar.is_null() {
            return 0;
        }
        #[allow(clippy::cast_precision_loss, reason = "a time in milliseconds fits a double exactly for a quarter of a million years")]
        let at = instant as f64;
        // SAFETY: the calendar opened above, alive until it is closed here, once; `ucal_get` reads through the same pointer.
        let (zone, daylight) = unsafe {
            ucal_setMillis(calendar, at, &raw mut status);
            let zone = ucal_get(calendar.cast::<*const core::ffi::c_void>().cast_const(), UCAL_ZONE_OFFSET, &raw mut status);
            let daylight = ucal_get(calendar.cast::<*const core::ffi::c_void>().cast_const(), UCAL_DST_OFFSET, &raw mut status);
            ucal_close(calendar);
            (zone, daylight)
        };
        if failed(status) { 0 } else { i64::from(zone) + i64::from(daylight) }
    }
}

/// Whether ICU knows `name` as a zone's or a link's: not a custom offset (`GMT+5`), which it would accept as a zone but not a system one.
fn known(name: &[u16]) -> bool {
    let Ok(length) = i32::try_from(name.len()) else { return false };
    let mut canonical = [0_u16; 128];
    let (mut system, mut status) = (0_i8, U_ZERO_ERROR);
    // SAFETY: the name and its length, room for the 128 units asked for, and places for the two answers, all alive for the call.
    let written = unsafe { ucal_getCanonicalTimeZoneID(name.as_ptr(), length, canonical.as_mut_ptr(), 128, &raw mut system, &raw mut status) };
    if failed(status) || system == 0 {
        return false;
    }
    usize::try_from(written).is_ok_and(|written| canonical.get(..written).is_some_and(|canonical| String::from_utf16_lossy(canonical) != UNKNOWN))
}

/// The zone a name names, a zone's or a link's, its letters matched without regard to case, as ECMA-402 matches them; never an abbreviation of no zone's
/// or an offset.
pub fn zone(name: &str) -> Option<Zone> {
    let wanted: Vec<u16> = name.encode_utf16().collect();
    if known(&wanted) {
        return Some(Zone(wanted));
    }
    let mut status = U_ZERO_ERROR;
    // SAFETY: a place for the status; the enumeration it gives is closed below.
    let names = unsafe { ucal_openTimeZones(&raw mut status) };
    if failed(status) || names.is_null() {
        return None;
    }
    let mut found = None;
    while found.is_none() {
        let mut length = 0_i32;
        // SAFETY: the enumeration opened above and places for the two answers. The name it gives stays valid until the next call on the enumeration.
        let next = unsafe { uenum_unext(names, &raw mut length, &raw mut status) };
        let Ok(length) = usize::try_from(length) else { break };
        if failed(status) || next.is_null() {
            break;
        }
        // SAFETY: as above, `length` units at `next`, read before the enumeration moves on.
        let known = unsafe { std::slice::from_raw_parts(next, length) };
        let same = known.len() == wanted.len() && known.iter().zip(&wanted).all(|(one, other)| lower(*one) == lower(*other));
        if same {
            found = Some(Zone(known.to_vec()));
        }
    }
    // SAFETY: the enumeration opened above, closed once.
    unsafe { uenum_close(names) };
    found
}

/// A UTF-16 unit with ASCII's capitals made small: a zone's name is ASCII.
const fn lower(unit: u16) -> u16 {
    if unit >= 0x41 && unit <= 0x5A { unit + 0x20 } else { unit }
}

#[cfg(test)]
mod tests {
    use super::zone;

    #[test]
    fn a_zone_is_a_name_the_database_holds_in_any_case_and_never_an_offset() {
        for name in ["Europe/Madrid", "europe/madrid", "AMERICA/NEW_YORK", "Asia/Calcutta", "Etc/UTC", "UTC"] {
            assert!(zone(name).is_some(), "{name}");
        }
        for name in ["Mars/Olympus_Mons", "GMT+5", "UTC+1", "Etc/Unknown", "America/New"] {
            assert!(zone(name).is_none(), "{name}");
        }
    }

    #[test]
    fn a_zones_offset_is_its_standard_time_and_its_summer_time() {
        let madrid = zone("Europe/Madrid").expect("a zone");
        assert_eq!(madrid.offset(1_767_225_600_000), 3_600_000, "2026-01-01");
        assert_eq!(madrid.offset(1_782_864_000_000), 7_200_000, "2026-07-01");
        assert_eq!(zone("Asia/Kolkata").expect("a zone").offset(1_767_225_600_000), 19_800_000);
    }
}
