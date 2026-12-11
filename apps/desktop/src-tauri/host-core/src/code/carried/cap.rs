//! The memory a file's reading may hold, as a rule of the process that reads it and not as a property of any parser: a global allocator that counts the
//! bytes this process holds and, once a limit has been set, ends the process the moment an allocation would take it past the limit.
//!
//! The reading of a hostile PDF or Office file is done by code nobody here wrote (a PDF engine, its font, picture and filter crates), and a file under the
//! preview's 4 MiB can ask any of it for gigabytes: a flate stream that unpacks a thousandfold, a picture codec that sizes its output from a header, a
//! font program a thousand times over. Four rounds of review each found one more such place, and each fix bounded one decode path of one engine. This is
//! the bound that does not depend on knowing the place: whatever the engine does, it does it in [`isolate`](super::isolate)'s worker, and the worker has
//! set the limit ([`limit`]) before it reads a byte. Nothing in the process, however it allocates (`Vec`, `Box`, a codec's own buffers, a font's `Arc`),
//! gets past it. When it would, the process leaves with [`EXIT`] at once, without running anything more, and the host that started it reads that as a
//! file that cannot be read.
//!
//! Until a limit is set (the app, the code host, every test that does not ask for one) the allocator only passes each call to the system's: one load of
//! a flag, and no counting.

use std::alloc::{GlobalAlloc, Layout, System};
use std::sync::atomic::{AtomicBool, AtomicIsize, Ordering::Relaxed};

/// The exit code of a process that was ended for reaching its limit. Nothing else in the worker exits with it.
pub const EXIT: i32 = 87;

static ARMED: AtomicBool = AtomicBool::new(false);
// The bytes held since the limit was set. A signed count, because what was allocated before the limit was set and is freed after is taken off it: it
// may dip a little below zero (what the runtime held at start), which only gives the limit that much more room.
static LIVE: AtomicIsize = AtomicIsize::new(0);
static PEAK: AtomicIsize = AtomicIsize::new(0);
static LIMIT: AtomicIsize = AtomicIsize::new(isize::MAX);

/// Sets this process's limit: from now on it holds no more than `bytes` at once, or it ends (see the module's words). It is set once, first thing, by the
/// worker.
pub fn limit(bytes: usize) {
    LIVE.store(0, Relaxed);
    PEAK.store(0, Relaxed);
    LIMIT.store(isize::try_from(bytes).unwrap_or(isize::MAX), Relaxed);
    ARMED.store(true, Relaxed);
}

/// The most this process has held at once since the limit was set (0 when none was).
pub fn peak() -> usize {
    usize::try_from(PEAK.load(Relaxed)).unwrap_or(0)
}

// The system's call that ends a process at once, with nothing run (Windows has no `_exit`): `std::process::abort` would end it too, but with a code that says
// nothing of why, and `exit` runs what is registered, which may allocate.
#[cfg(windows)]
mod terminate {
    #![allow(unsafe_code)]

    use std::ffi::c_void;

    unsafe extern "system" {
        pub safe fn GetCurrentProcess() -> *mut c_void;
        pub unsafe fn TerminateProcess(process: *mut c_void, exit_code: u32) -> i32;
    }
}

fn end() -> ! {
    #[cfg(unix)]
    {
        // SAFETY: `_exit` takes no pointer and runs nothing (no destructor, no handler, no allocation), which is what a process that is out of memory needs.
        #[allow(unsafe_code)]
        unsafe {
            libc::_exit(EXIT)
        }
    }
    #[cfg(windows)]
    {
        // SAFETY: `TerminateProcess` of the process's own pseudo handle takes no pointer of ours and runs nothing in this process.
        #[allow(unsafe_code)]
        unsafe {
            terminate::TerminateProcess(terminate::GetCurrentProcess(), EXIT.unsigned_abs());
        }
        std::process::abort()
    }
    #[cfg(not(any(unix, windows)))]
    {
        std::process::abort()
    }
}

// Takes `size` bytes onto the count, and ends the process instead if that is more than the limit.
fn take(size: usize) {
    let size = isize::try_from(size).unwrap_or(isize::MAX);
    let now = LIVE.fetch_add(size, Relaxed).saturating_add(size);
    if now > LIMIT.load(Relaxed) {
        end();
    }
    PEAK.fetch_max(now, Relaxed);
}

fn give(size: usize) {
    LIVE.fetch_sub(isize::try_from(size).unwrap_or(isize::MAX), Relaxed);
}

/// The system's allocator with the count and the limit beside it.
pub struct Capped;

// SAFETY: every call is the system allocator's own with the same layout and pointers, and the count kept beside it never touches the memory.
#[allow(unsafe_code)]
unsafe impl GlobalAlloc for Capped {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        if !ARMED.load(Relaxed) {
            // SAFETY: the caller's own layout, passed on unchanged.
            return unsafe { System.alloc(layout) };
        }
        take(layout.size());
        // SAFETY: the caller's own layout, passed on unchanged.
        let made = unsafe { System.alloc(layout) };
        if made.is_null() {
            give(layout.size());
        }
        made
    }

    unsafe fn alloc_zeroed(&self, layout: Layout) -> *mut u8 {
        if !ARMED.load(Relaxed) {
            // SAFETY: the caller's own layout, passed on unchanged.
            return unsafe { System.alloc_zeroed(layout) };
        }
        take(layout.size());
        // SAFETY: the caller's own layout, passed on unchanged.
        let made = unsafe { System.alloc_zeroed(layout) };
        if made.is_null() {
            give(layout.size());
        }
        made
    }

    unsafe fn dealloc(&self, at: *mut u8, layout: Layout) {
        if ARMED.load(Relaxed) {
            give(layout.size());
        }
        // SAFETY: the caller's own pointer and layout, passed on unchanged.
        unsafe { System.dealloc(at, layout) };
    }

    unsafe fn realloc(&self, at: *mut u8, layout: Layout, size: usize) -> *mut u8 {
        if !ARMED.load(Relaxed) {
            // SAFETY: the caller's own pointer, layout and size, passed on unchanged.
            return unsafe { System.realloc(at, layout, size) };
        }
        let old = layout.size();
        if size > old {
            take(size - old);
        } else {
            give(old - size);
        }
        // SAFETY: the caller's own pointer, layout and size, passed on unchanged.
        let made = unsafe { System.realloc(at, layout, size) };
        if made.is_null() {
            // The block is as it was.
            if size > old {
                give(size - old);
            } else {
                take(old - size);
            }
        }
        made
    }
}

// Every program that links this core holds it as its allocator; the tests' own allocator (`tracked`) wraps it, so a test of the worker has the same
// limit as the worker.
#[cfg(not(test))]
#[global_allocator]
static ALLOCATOR: Capped = Capped;
