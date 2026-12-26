//! The iOS notification extension's way to open a chat's alert (crypto objects spec, rule 382): three C functions over
//! `sylo_crypto_native::alert`, beside those that open a notice (`notice`) and under the same rules. What crosses: the sealed item and the point
//! to ask the extension's Secure Enclave key about, the key's ECDH answer, the alert as the push brought it, and JSON of what it says with the
//! name the person knows its sender by. The alert secret never crosses. `sylo_alert_open` takes the opener whatever happens, and
//! `sylo_alert_free` drops one the extension won't open.
//!
//! The functions check every pointer and length they are given and never write past what they were told.
#![expect(unsafe_code, reason = "a C interface: the extension's Swift passes raw pointers and lengths, which only unsafe code reads")]

use core::ptr;

use sylo_crypto_native::alert::{self, Opener};

use crate::notice::slice;

/// The alert opened: its JSON is in `out`, `out_len` bytes.
pub const SYLO_ALERT_OPENED: i32 = 0;
/// The item or the alert didn't open, or rule 382 refuses it: the extension shows the fixed words.
pub const SYLO_ALERT_REFUSED: i32 = 1;
/// The call broke the contract: a null pointer, or an `out` too small for the JSON. 4096 bytes hold any.
pub const SYLO_ALERT_MISUSE: i32 = 2;
/// The length of the point `sylo_alert_request` writes: an uncompressed P-256 point.
pub const SYLO_ALERT_POINT_LEN: usize = 65;

/// Begins opening an alert with the sealed item `sealed` (`sealed_len` bytes): writes the point to ask the extension's key about to `point`
/// (65 bytes) and answers the opener, or null when the item isn't one or a pointer is null.
///
/// # Safety
/// `sealed` points to `sealed_len` readable bytes and `point` to 65 writable ones, or either is null (then nothing is read or written).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn sylo_alert_request(sealed: *const u8, sealed_len: usize, point: *mut u8) -> *mut Opener {
    // SAFETY: the caller's promise for `sealed` and `sealed_len`.
    let Some(sealed) = (unsafe { slice(sealed, sealed_len) }) else {
        return ptr::null_mut();
    };
    if point.is_null() {
        return ptr::null_mut();
    }
    let Ok((opener, asked)) = alert::request(sealed) else {
        return ptr::null_mut();
    };
    // SAFETY: `point` is not null and the caller promises 65 writable bytes there; `asked` is 65 bytes of this function's own.
    unsafe { ptr::copy_nonoverlapping(asked.as_ptr(), point, SYLO_ALERT_POINT_LEN) };
    Box::into_raw(Box::new(opener))
}

/// Opens the alert `alert` at `now` (ms since the epoch), with the item the extension key's answer `shared` opens: [`SYLO_ALERT_OPENED`] with the
/// JSON written to `out` and its length to `out_len`, or [`SYLO_ALERT_REFUSED`] or [`SYLO_ALERT_MISUSE`] with nothing written. Takes `opener` in
/// every case, a null one included: it is never used again.
///
/// # Safety
/// `opener` is null or one `sylo_alert_request` answered and nothing has taken yet; each of `shared` and `alert` points to its length's readable
/// bytes or is null; `out` points to `out_cap` writable bytes and `out_len` to one writable `size_t`, or either is null.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn sylo_alert_open(
    opener: *mut Opener,
    shared: *const u8,
    shared_len: usize,
    alert: *const u8,
    alert_len: usize,
    now: u64,
    out: *mut u8,
    out_cap: usize,
    out_len: *mut usize,
) -> i32 {
    if opener.is_null() {
        return SYLO_ALERT_MISUSE;
    }
    // SAFETY: not null, made by `Box::into_raw` in `sylo_alert_request`, and the caller promises nothing has taken it yet.
    let opener = unsafe { Box::from_raw(opener) };
    // SAFETY: the caller's promise for `shared` and `shared_len`.
    let shared = unsafe { slice(shared, shared_len) };
    // SAFETY: the caller's promise for `alert` and `alert_len`.
    let alert = unsafe { slice(alert, alert_len) };
    let (Some(shared), Some(alert)) = (shared, alert) else {
        return SYLO_ALERT_MISUSE;
    };
    if out.is_null() || out_len.is_null() {
        return SYLO_ALERT_MISUSE;
    }
    let Ok(shown) = opener.open(shared, alert, now) else {
        return SYLO_ALERT_REFUSED;
    };
    if shown.len() > out_cap {
        return SYLO_ALERT_MISUSE;
    }
    // SAFETY: `out` is not null, the caller promises `out_cap` writable bytes there, and `shown` is no longer than that.
    unsafe { ptr::copy_nonoverlapping(shown.as_ptr(), out, shown.len()) };
    // SAFETY: `out_len` is not null and the caller promises one writable `size_t` there.
    unsafe { out_len.write(shown.len()) };
    SYLO_ALERT_OPENED
}

/// Drops an opener the extension won't open (its key didn't answer, its time ran out). Null is nothing to drop.
///
/// # Safety
/// `opener` is null or one `sylo_alert_request` answered and nothing has taken yet.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn sylo_alert_free(opener: *mut Opener) {
    if !opener.is_null() {
        // SAFETY: not null, made by `Box::into_raw` in `sylo_alert_request`, and the caller promises nothing has taken it yet.
        drop(unsafe { Box::from_raw(opener) });
    }
}
