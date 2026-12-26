//! The iOS notification extension's way into the core: three C functions over `sylo_crypto_native::notice`, which the extension's Swift calls
//! through its bridging header (`apps/app/modules/sylo-keys/notice-extension/SyloNotice-Bridging-Header.h`). The extension is a process of its
//! own and links this static library as the app does, but it runs no instance, no JavaScript and no uniffi: it opens one notice and exits.
//!
//! What crosses: the sealed item and the point to ask the extension's Secure Enclave key about (public), the key's ECDH answer (the blinded
//! x-coordinate, from which nothing follows without the blind this side keeps), the notice's id and envelope, and the opened notice's JSON.
//! The notice keys themselves never cross. The opener lives in Rust behind a pointer the extension passes back once: `sylo_notice_open` takes
//! it whatever happens, and `sylo_notice_free` drops one the extension won't open.
//!
//! The functions check every pointer and length they are given and never write past what they were told.
#![expect(unsafe_code, reason = "a C interface: the extension's Swift passes raw pointers and lengths, which only unsafe code reads")]

use core::ptr;

use sylo_crypto_native::notice::{self, Opener};

/// The notice opened: its JSON is in `out`, `out_len` bytes.
pub const SYLO_NOTICE_OPENED: i32 = 0;
/// The item or the notice didn't open (another key, tampered with, an epoch past its end): the extension shows the fixed words.
pub const SYLO_NOTICE_REFUSED: i32 = 1;
/// The call broke the contract: a null pointer, an id that isn't UTF-8, or an `out` too small for the notice.
pub const SYLO_NOTICE_MISUSE: i32 = 2;
/// The length of the point `sylo_notice_request` writes: an uncompressed P-256 point.
pub const SYLO_NOTICE_POINT_LEN: usize = 65;

/// The bytes at `data`, `len` of them; empty for a zero length, and `None` for a null pointer with a length.
///
/// # Safety
/// `data` is null, or points to `len` bytes that stay valid and unchanged for the returned slice's life.
pub(crate) unsafe fn slice<'a>(data: *const u8, len: usize) -> Option<&'a [u8]> {
    if len == 0 {
        return Some(&[]);
    }
    if data.is_null() {
        return None;
    }
    // SAFETY: not null, and the caller promises `len` readable bytes at `data` for the slice's life.
    Some(unsafe { core::slice::from_raw_parts(data, len) })
}

/// Begins opening a notice with the sealed item `sealed` (`sealed_len` bytes): writes the point to ask the extension's key about to `point`
/// (65 bytes) and answers the opener, or null when the item isn't one or a pointer is null.
///
/// # Safety
/// `sealed` points to `sealed_len` readable bytes and `point` to 65 writable ones, or either is null (then nothing is read or written).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn sylo_notice_request(sealed: *const u8, sealed_len: usize, point: *mut u8) -> *mut Opener {
    // SAFETY: the caller's promise for `sealed` and `sealed_len`.
    let Some(sealed) = (unsafe { slice(sealed, sealed_len) }) else {
        return ptr::null_mut();
    };
    if point.is_null() {
        return ptr::null_mut();
    }
    let Ok((opener, asked)) = notice::request(sealed) else {
        return ptr::null_mut();
    };
    // SAFETY: `point` is not null and the caller promises 65 writable bytes there; `asked` is 65 bytes of this function's own.
    unsafe { ptr::copy_nonoverlapping(asked.as_ptr(), point, SYLO_NOTICE_POINT_LEN) };
    Box::into_raw(Box::new(opener))
}

/// Opens the notice `envelope` sent with the id `id` at `now` (ms since the epoch), with the item the extension key's answer `shared` opens:
/// [`SYLO_NOTICE_OPENED`] with the notice's JSON written to `out` and its length to `out_len`, or [`SYLO_NOTICE_REFUSED`] or
/// [`SYLO_NOTICE_MISUSE`] with nothing written. Takes `opener` in every case, a null one included: it is never used again.
///
/// # Safety
/// `opener` is null or one `sylo_notice_request` answered and nothing has taken yet; each of `shared`, `id`, `envelope` points to its length's
/// readable bytes or is null; `out` points to `out_cap` writable bytes and `out_len` to one writable `size_t`, or either is null.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn sylo_notice_open(
    opener: *mut Opener,
    shared: *const u8,
    shared_len: usize,
    id: *const u8,
    id_len: usize,
    envelope: *const u8,
    envelope_len: usize,
    now: u64,
    out: *mut u8,
    out_cap: usize,
    out_len: *mut usize,
) -> i32 {
    if opener.is_null() {
        return SYLO_NOTICE_MISUSE;
    }
    // SAFETY: not null, made by `Box::into_raw` in `sylo_notice_request`, and the caller promises nothing has taken it yet.
    let opener = unsafe { Box::from_raw(opener) };
    // SAFETY: the caller's promise for `shared` and `shared_len`.
    let shared = unsafe { slice(shared, shared_len) };
    // SAFETY: the caller's promise for `id` and `id_len`.
    let id = unsafe { slice(id, id_len) };
    // SAFETY: the caller's promise for `envelope` and `envelope_len`.
    let envelope = unsafe { slice(envelope, envelope_len) };
    let (Some(shared), Some(Ok(id)), Some(envelope)) = (shared, id.map(core::str::from_utf8), envelope) else {
        return SYLO_NOTICE_MISUSE;
    };
    if out.is_null() || out_len.is_null() {
        return SYLO_NOTICE_MISUSE;
    }
    let Ok(notice) = opener.open(shared, id, envelope, now) else {
        return SYLO_NOTICE_REFUSED;
    };
    if notice.len() > out_cap {
        return SYLO_NOTICE_MISUSE;
    }
    // SAFETY: `out` is not null, the caller promises `out_cap` writable bytes there, and `notice` is no longer than that.
    unsafe { ptr::copy_nonoverlapping(notice.as_ptr(), out, notice.len()) };
    // SAFETY: `out_len` is not null and the caller promises one writable `size_t` there.
    unsafe { out_len.write(notice.len()) };
    SYLO_NOTICE_OPENED
}

/// Drops an opener the extension won't open (its key didn't answer, its time ran out). Null is nothing to drop.
///
/// # Safety
/// `opener` is null or one `sylo_notice_request` answered and nothing has taken yet.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn sylo_notice_free(opener: *mut Opener) {
    if !opener.is_null() {
        // SAFETY: not null, made by `Box::into_raw` in `sylo_notice_request`, and the caller promises nothing has taken it yet.
        drop(unsafe { Box::from_raw(opener) });
    }
}
