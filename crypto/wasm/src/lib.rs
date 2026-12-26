//! The crypto core as WebAssembly, for Workers and Node. Each `WebAssembly.Instance` of this module has its own linear memory, and every key
//! it holds lives there, behind a handle; a caller that holds one person's keys makes an instance of its own, so nothing of one person's
//! shares a memory with another's. JavaScript calls in through a small ABI of numbers and a byte buffer, which `@sylo/crypto` wraps. The
//! calls themselves (`ops`, `tape`) are the mobile binding's too (`crypto/mobile`), which takes them natively on iOS and Android.
//!
//! What only a full device does is a native instance's alone, and the release module leaves those calls out. The test build (the `vectors`
//! feature) has them too, so the app's own tests run a phone's part on this code and not on a stand-in for it; no production instance takes it.

pub mod ops;
pub mod tape;

#[cfg(feature = "vectors")]
mod vectors;

#[cfg(target_arch = "wasm32")]
pub mod abi;
