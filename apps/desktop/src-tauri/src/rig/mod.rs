//! The code rig: a headless Mac host for a dev test account, built from the shipping host (`hands::macos`) with a home, keys and session of its own, so
//! Code's whole path (real `claude`, the data plane, Code's ops) can be tried on the dev environment with nothing of the person's in it. A developer's tool
//! behind the `code-rig` feature, on a Mac only, run and stopped by `pnpm dev:code-host`.
//!
//! What it is not: it never reads the Keychain, `~/.claude`, the app's own data or the person's shell (`root`: a home of its own and a closed environment;
//! `keys`: software keys in files; `session`: a gateway for `claude` and a settings folder in the rig's home), it links to the dev edge alone (`root`), and
//! it can't compile into a build made for an update channel (below). Its consent (`consent`) answers yes to the rig's own scratch folder and
//! `dev-bench`'s throwaway device only, because only this module can build it.

// A build made for an update channel names it at compile time (`updates::channel`): a release is never built with the rig in it.
const _: () =
    assert!(option_env!("SYLO_UPDATE_CHANNEL").is_none(), "the code rig is a developer's tool: it does not compile into a build made for an update channel");

pub mod consent;
pub mod door;
pub mod keys;
pub mod root;
pub mod session;

mod run;
pub use run::run;
