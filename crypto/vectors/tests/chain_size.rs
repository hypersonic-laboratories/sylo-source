//! A held chain's size as the core counts it (`Chain::bytes`) against what holding it takes from the allocator. The backend weighs the chains
//! it caches by that count, so the count must follow real memory as a chain grows, up to rule 65's bounds.

use std::alloc::{GlobalAlloc, Layout, System};
use std::error::Error;
use std::sync::atomic::{AtomicUsize, Ordering};

use sylo_crypto_core::chain::{Chain, Verifier};
use sylo_vectors::{Value, VectorFile, load};

/// The system allocator, counting the bytes its live blocks hold. This test binary has one test, so nothing else allocates while it measures.
struct Counting;

static LIVE: AtomicUsize = AtomicUsize::new(0);

#[expect(unsafe_code, reason = "an allocator is an unsafe trait; this one forwards to the system's and only counts")]
// SAFETY: `alloc` and `dealloc` forward the caller's layout and block to `System`, whose guarantees then hold; the count touches no memory.
// The provided `alloc_zeroed` and `realloc` go through these two, so they're counted too.
unsafe impl GlobalAlloc for Counting {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        LIVE.fetch_add(layout.size(), Ordering::SeqCst);
        // SAFETY: the caller keeps `alloc`'s contract, which is `System`'s.
        unsafe { System.alloc(layout) }
    }

    unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
        LIVE.fetch_sub(layout.size(), Ordering::SeqCst);
        // SAFETY: the caller keeps `dealloc`'s contract, which is `System`'s.
        unsafe { System.dealloc(ptr, layout) }
    }
}

#[global_allocator]
static ALLOCATOR: Counting = Counting;

/// What holding the chain of a crypto objects case's heads takes from the allocator, boxed as the WebAssembly package holds one, and what the
/// chain counts.
fn held(file: &VectorFile, id: &str) -> Result<(usize, usize), Box<dyn Error>> {
    let case = file.cases.iter().find(|case| case.id == id).ok_or_else(|| format!("the vectors have no {id}"))?;
    let Value::Array(items) = case.inputs.get("heads")? else { return Err(format!("{id}'s heads aren't a list").into()) };
    let heads = items
        .iter()
        .map(|head| if let Value::Bytes(bytes) = head { Ok(bytes.clone()) } else { Err(format!("{id} has a head that isn't bytes")) })
        .collect::<Result<Vec<_>, _>>()?;
    let before = LIVE.load(Ordering::SeqCst);
    let chain = Box::new(Chain::verify(&heads, Verifier::Development, None).map_err(|code| format!("{id}: {code:?}"))?);
    let taken = LIVE.load(Ordering::SeqCst).checked_sub(before).ok_or("holding a chain gave memory back")?;
    Ok((taken, chain.bytes()))
}

/// Whether `counted` is within `percent` of `taken`, either way.
fn within(counted: usize, taken: usize, percent: usize) -> bool {
    let (counted, taken) = (counted.saturating_mul(100), taken.saturating_mul(100));
    let margin = taken.saturating_div(100).saturating_mul(percent);
    counted >= taken.saturating_sub(margin) && counted <= taken.saturating_add(margin)
}

#[test]
fn a_chains_count_follows_the_memory_holding_it_takes() {
    let file = load("crypto-objects", 1).expect("the crypto objects vectors load");
    let [small, scopes, keys] = ["chain-genesis", "chain-bound-scopes-256", "chain-bound-keys-256"].map(|id| held(&file, id).expect("the chain is held"));
    // Natively the count was 78% of what a genesis-only chain took and 92% to 96% at the bounds: it leaves out vectors' spare capacity and
    // prices a map entry at 48 bytes.
    for (id, (taken, counted)) in [("chain-genesis", small), ("chain-bound-scopes-256", scopes), ("chain-bound-keys-256", keys)] {
        assert!(within(counted, taken, 25), "{id}: {counted} counted, {taken} taken");
    }
    // What a chain at either bound adds over a genesis-only one, counted against taken: what a cache weighing by the count sees grow.
    for (id, (taken, counted)) in [("chain-bound-scopes-256", scopes), ("chain-bound-keys-256", keys)] {
        let (grown, counted_grown) = (taken.saturating_sub(small.0), counted.saturating_sub(small.1));
        assert!(grown > small.0.saturating_mul(4), "{id} takes {taken}, the genesis chain {}", small.0);
        assert!(within(counted_grown, grown, 10), "{id}: {counted_grown} counted, {grown} taken over the genesis chain");
    }
}
