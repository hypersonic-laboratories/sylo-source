//! The device host's portable core (docs/specs/device-host/v1.md), built by the desktop app and by any other host that runs the same code: the
//! ops and their arguments, the person's settings and how a call is decided against them, the protected apps and paths, the masking of what
//! leaves the device, the frames of the host's connection, and the coding runs of the person's own Claude Code and Codex (`code`, `harness`).
//! Pure Rust with no unsafe code and no system call beyond the files and processes the coding runs need, built and tested on macOS, Windows
//! and Linux. What reaches a system's own APIs (the Ask, accessibility, the socket) stays with each host.

pub mod b64u;
pub mod build_gates;
pub mod changes;
pub mod channel;
pub mod claude_env;
// Steering, phone approvals and self-started sessions of the person's own Claude Code (rules 56 and on); built everywhere, run on unix.
#[cfg_attr(not(unix), allow(dead_code, unused_imports))]
pub mod code;
// Off unix there is no supervisor to run a coding task, so its machinery is built but not called.
#[cfg_attr(not(unix), allow(dead_code))]
pub mod harness;
pub mod keys;
pub mod ops;
pub mod own_config;
pub mod paths;
pub mod pc_apps;
pub mod pc_files;
pub mod pc_paths;
pub mod pc_vaults;
pub mod policy;
#[cfg(target_os = "macos")]
mod proc_start;
pub mod redact;
pub mod sandbox;
pub mod sensitive;
pub mod wire;

// What the tests share, given to a host's own tests by the `test-support` feature, which no build that ships turns on.
#[cfg(any(test, feature = "test-support"))]
pub mod testing;
#[cfg(any(test, feature = "test-support"))]
#[cfg_attr(not(test), allow(dead_code, unused_imports))]
pub mod vectors;
