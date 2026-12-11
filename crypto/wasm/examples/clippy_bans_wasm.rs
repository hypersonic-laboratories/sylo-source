//! Not an example: a call to each method and type `crypto/clippy.toml` bans that this package can name. `tools/ci/rust.sh` fails unless
//! Clippy flags every one, and nothing else: a setting that switched a ban off for this package (its own Clippy config, a lint level in
//! its manifest or rustflags) would leave a call unflagged. No release build compiles it.

use std::collections::{HashMap, HashSet};
use std::hint::black_box;

fn main() {
    black_box(std::time::SystemTime::now());
    black_box(std::env::var("SYLO").is_ok());
    black_box(std::env::var_os("SYLO"));
    black_box(HashMap::<u8, u8>::new());
    black_box(HashSet::<u8>::new());
}
