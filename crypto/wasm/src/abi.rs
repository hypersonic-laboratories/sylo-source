//! The ABI between an instance and `@sylo/crypto`. JavaScript asks for an input buffer of a length and writes a call's tape into it, calls,
//! then reads the output buffer and clears it, and wipes the stack. The buffers are this instance's own vectors, and JavaScript reaches them
//! through the addresses these functions give it. The unsafe items are the export names, the import of `crypto.getRandomValues`, which the
//! module's own JavaScript provides, and the allocator, which wipes every block it frees.
//!
//! What stays in an instance's memory between calls is what its handles hold, and nothing else: a freed block is wiped before the system
//! allocator takes it back, and JavaScript wipes the whole stack after every call, when no frame is live on it. So once `dropAll` returns,
//! no key and no plaintext is left anywhere in the memory, whatever copies the crypto libraries made on the way.

use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::RefCell;

use sylo_crypto_core::Code;
use sylo_crypto_core::random::Random;
use zeroize::Zeroize;

use crate::ops::{self, State, Status};

#[expect(unsafe_code, reason = "declaring the import is unsafe; calling it isn't, as it only writes `len` bytes at `ptr` in this instance's memory")]
#[link(wasm_import_module = "sylo")]
unsafe extern "C" {
    /// Fills `len` bytes of this instance's memory, from `ptr`, with `crypto.getRandomValues`.
    safe fn random(ptr: u32, len: u32);
}

/// The system allocator, wiping each block before it frees it. `GlobalAlloc`'s provided `realloc` moves a block through `alloc` and
/// `dealloc`, so a block a vector outgrew is wiped too.
struct Wiping;

#[expect(unsafe_code, reason = "an allocator is an unsafe trait; this one forwards to the system's and only writes zeros into a block it frees")]
// SAFETY: `alloc` and `alloc_zeroed` forward the caller's layout to `System`, whose guarantees then hold. `dealloc` writes zeros into the
// `layout.size()` bytes at `ptr`, a block this allocator gave out for `layout` that the caller now gives up, then frees it through `System`.
unsafe impl GlobalAlloc for Wiping {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        // SAFETY: the caller keeps `alloc`'s contract, which is `System`'s.
        unsafe { System.alloc(layout) }
    }

    unsafe fn alloc_zeroed(&self, layout: Layout) -> *mut u8 {
        // SAFETY: as for `alloc`.
        unsafe { System.alloc_zeroed(layout) }
    }

    unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
        // SAFETY: `ptr` is a live block of `layout.size()` bytes from this allocator, which no one else reads or writes from here on.
        let block = unsafe { std::slice::from_raw_parts_mut(ptr, layout.size()) };
        // SAFETY: every bit pattern is a valid u64; this only splits the block where u64 alignment starts and ends, to wipe by words.
        let (head, words, tail) = unsafe { block.align_to_mut::<u64>() };
        head.zeroize();
        words.zeroize();
        tail.zeroize();
        // SAFETY: the caller keeps `dealloc`'s contract, which is `System`'s.
        unsafe { System.dealloc(ptr, layout) }
    }
}

#[global_allocator]
static ALLOCATOR: Wiping = Wiping;

#[expect(unsafe_code, reason = "declaring a linker symbol is unsafe; only their addresses are taken, which is safe")]
unsafe extern "C" {
    /// The stack's lowest address, which wasm-ld defines.
    #[link_name = "__stack_low"]
    static STACK_LOW: u8;
    /// One past the stack's highest address, which wasm-ld defines.
    #[link_name = "__stack_high"]
    static STACK_HIGH: u8;
}

/// What one instance holds: its state and the two buffers calls cross through.
struct Instance {
    state: State,
    input: Vec<u8>,
    output: Vec<u8>,
}

thread_local! {
    // An instance's module state lives in its own linear memory, so each instance has one of these, and no other instance can reach it.
    static INSTANCE: RefCell<Instance> = RefCell::new(Instance { state: State::default(), input: Vec::new(), output: Vec::new() });
}

/// `crypto.getRandomValues`, through the import.
struct Crypto;

impl Random for Crypto {
    fn fill(&mut self, out: &mut [u8]) -> Result<(), Code> {
        let ptr = u32::try_from(out.as_mut_ptr().expose_provenance()).map_err(|_| Code::Internal)?;
        let len = u32::try_from(out.len()).map_err(|_| Code::Internal)?;
        random(ptr, len);
        Ok(())
    }
}

fn address(bytes: &[u8]) -> u32 {
    u32::try_from(bytes.as_ptr().expose_provenance()).unwrap_or(0)
}

/// Makes the input buffer `len` zero bytes and gives its address, where JavaScript writes the call's tape. Whatever it held is wiped first.
#[expect(unsafe_code, reason = "exporting a function under its own name is an unsafe attribute; the function itself is safe")]
#[unsafe(export_name = "input")]
pub extern "C" fn sylo_input(len: u32) -> u32 {
    INSTANCE.with_borrow_mut(|instance| {
        instance.input.zeroize();
        instance.input.resize(usize::try_from(len).unwrap_or(0), 0);
        address(&instance.input)
    })
}

/// Runs the call in the input buffer, wipes it, and leaves the result in the output buffer. Gives the status: 0 done, 1 refused, 2 misuse.
#[expect(unsafe_code, reason = "exporting a function under its own name is an unsafe attribute; the function itself is safe")]
#[unsafe(export_name = "call")]
pub extern "C" fn sylo_call() -> u32 {
    INSTANCE.with_borrow_mut(|instance| {
        let mut request = std::mem::take(&mut instance.input);
        let (status, output) = ops::call(&request, &mut instance.state, &mut Crypto);
        request.zeroize();
        instance.output.zeroize();
        instance.output = output;
        match status {
            Status::Done => 0,
            Status::Refused => 1,
            Status::Misuse => 2,
        }
    })
}

/// The output buffer's address.
#[expect(unsafe_code, reason = "exporting a function under its own name is an unsafe attribute; the function itself is safe")]
#[unsafe(export_name = "output")]
pub extern "C" fn sylo_output() -> u32 {
    INSTANCE.with_borrow(|instance| address(&instance.output))
}

/// The output buffer's length.
#[expect(unsafe_code, reason = "exporting a function under its own name is an unsafe attribute; the function itself is safe")]
#[unsafe(export_name = "outputLength")]
pub extern "C" fn sylo_output_len() -> u32 {
    INSTANCE.with_borrow(|instance| u32::try_from(instance.output.len()).unwrap_or(0))
}

/// Wipes the output buffer, once JavaScript has copied what it needs.
#[expect(unsafe_code, reason = "exporting a function under its own name is an unsafe attribute; the function itself is safe")]
#[unsafe(export_name = "clear")]
pub extern "C" fn sylo_clear() {
    INSTANCE.with_borrow_mut(|instance| instance.output.zeroize());
}

/// Where the stack starts. JavaScript wipes from here to `stackHigh` after every call, when no frame is live on it.
#[expect(unsafe_code, reason = "exporting a function under its own name is an unsafe attribute; the function itself is safe")]
#[unsafe(export_name = "stackLow")]
pub extern "C" fn sylo_stack_low() -> u32 {
    u32::try_from((&raw const STACK_LOW).expose_provenance()).unwrap_or(0)
}

/// Where the stack ends.
#[expect(unsafe_code, reason = "exporting a function under its own name is an unsafe attribute; the function itself is safe")]
#[unsafe(export_name = "stackHigh")]
pub extern "C" fn sylo_stack_high() -> u32 {
    u32::try_from((&raw const STACK_HIGH).expose_provenance()).unwrap_or(0)
}

/// Drops every object this instance holds and wipes both buffers: every key it held is gone.
#[expect(unsafe_code, reason = "exporting a function under its own name is an unsafe attribute; the function itself is safe")]
#[unsafe(export_name = "dropAll")]
pub extern "C" fn sylo_drop_all() {
    INSTANCE.with_borrow_mut(|instance| {
        instance.state.drop_all();
        instance.input.zeroize();
        instance.output.zeroize();
    });
}
