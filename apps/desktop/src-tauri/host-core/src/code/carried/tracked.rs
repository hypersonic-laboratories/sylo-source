//! A test allocator that says how much memory a piece of work held at its most: the tests of the hostile files in [`super::bombs`] measure what a file
//! makes the host allocate, which is what a decompression bomb is about, and no count of bytes read says it. The count is per thread, so tests that run
//! side by side do not see each other's memory. It is the tests' global allocator, and calls [`Capped`] for the memory, so the worker a test starts of this
//! very program (see [`super::isolate`]) holds the limit the shipped one does.

use std::alloc::{GlobalAlloc, Layout};
use std::cell::Cell;

use super::cap::Capped;

pub struct Tracked;

thread_local! {
    // Plain integers in a thread's own storage, which take no allocation and no destructor to make.
    static LIVE: Cell<isize> = const { Cell::new(0) };
    static PEAK: Cell<isize> = const { Cell::new(0) };
}

fn note(change: isize) {
    let _ = LIVE.try_with(|live| {
        let now = live.get() + change;
        live.set(now);
        let _ = PEAK.try_with(|peak| {
            if now > peak.get() {
                peak.set(now);
            }
        });
    });
}

// SAFETY: every call is the allocator's own (`cap::Capped`, the system's with the process's limit beside it), with the counts kept beside it.
#[allow(unsafe_code)]
unsafe impl GlobalAlloc for Tracked {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        // SAFETY: the caller's own layout and pointer, passed on unchanged.
        let made = unsafe { Capped.alloc(layout) };
        if !made.is_null() {
            note(layout.size() as isize);
        }
        made
    }

    unsafe fn alloc_zeroed(&self, layout: Layout) -> *mut u8 {
        // SAFETY: the caller's own layout and pointer, passed on unchanged.
        let made = unsafe { Capped.alloc_zeroed(layout) };
        if !made.is_null() {
            note(layout.size() as isize);
        }
        made
    }

    unsafe fn dealloc(&self, at: *mut u8, layout: Layout) {
        // SAFETY: the caller's own layout and pointer, passed on unchanged.
        unsafe { Capped.dealloc(at, layout) };
        note(-(layout.size() as isize));
    }

    unsafe fn realloc(&self, at: *mut u8, layout: Layout, size: usize) -> *mut u8 {
        // SAFETY: the caller's own layout and pointer, passed on unchanged.
        let made = unsafe { Capped.realloc(at, layout, size) };
        if !made.is_null() {
            note(size as isize - layout.size() as isize);
        }
        made
    }
}

#[global_allocator]
static ALLOCATOR: Tracked = Tracked;

/// What `work` returns and the most bytes it held beyond what was held when it began, on this thread.
pub fn peak<R>(work: impl FnOnce() -> R) -> (R, usize) {
    let before = LIVE.with(Cell::get);
    PEAK.with(|peak| peak.set(before));
    let out = work();
    let most = PEAK.with(Cell::get) - before;
    (out, usize::try_from(most).unwrap_or(0))
}

#[test]
fn the_peak_is_what_was_held_at_the_most_and_not_what_is_held_after() {
    let (_, held) = peak(|| {
        let big = vec![1u8; 10 << 20];
        std::hint::black_box(&big);
    });
    assert!((10 << 20..12 << 20).contains(&held), "{held}");
    let (kept, held) = peak(|| vec![1u8; 1 << 20]);
    assert!((1 << 20..2 << 20).contains(&held) && kept.len() == 1 << 20, "{held}");
}
