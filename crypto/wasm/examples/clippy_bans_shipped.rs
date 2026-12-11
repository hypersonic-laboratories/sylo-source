//! Not an example: a call to each method and type `crypto/clippy.toml` bans that this package can name, compiled only as the release
//! module is, under its profile and without the test build's feature. `tools/ci/rust.sh` fails unless its Clippy run for the module as it
//! ships flags every one, and nothing else: a run under another profile or feature set would compile none of them, and wouldn't see
//! code that only the release build compiles either. No release build compiles it.

fn main() {
    #[cfg(all(not(debug_assertions), not(feature = "vectors")))]
    shipped();
}

#[cfg(all(not(debug_assertions), not(feature = "vectors")))]
fn shipped() {
    use std::collections::{HashMap, HashSet};
    use std::hint::black_box;

    black_box(std::time::SystemTime::now());
    black_box(std::env::var("SYLO").is_ok());
    black_box(std::env::var_os("SYLO"));
    black_box(HashMap::<u8, u8>::new());
    black_box(HashSet::<u8>::new());
}
