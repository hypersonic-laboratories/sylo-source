//! The code host in the person's box (the device-host spec, rules 76 to 85): the Mac's own coding runs (`sylo-host-core`), on Linux, as the
//! box's one user, in `~/Sylo`, with the platform `cloud`. Your Sylo's Durable Object connects to it through the container's port with the
//! secret it made for the box's start, and lists it among the person's hosts; Remote and `sylo remote` reach it as they reach a Mac. It is
//! also the permission helper a Claude Code run starts and the bridge a Codex run runs through, as the Mac's app is, so the peer check on its
//! socket knows them as this very program.
//!
//! It runs only on Linux; built anywhere else, it says so and ends. Its pure parts (the port's WebSocket, the protocol's state, the ops'
//! pipeline) build and are tested everywhere.

// Off Linux the parts that only the running host calls are built for their tests alone.
#![cfg_attr(not(target_os = "linux"), allow(dead_code))]

#[cfg(target_os = "linux")]
mod host;
mod link;
mod ops;
mod sha1;
#[cfg(target_os = "linux")]
mod system;
mod ws;

fn main() {
    // Started by the host itself to read a PDF or an Office file in a process of its own, with a hard limit on its memory and its time (`carried`).
    if let Some(code) = sylo_host_core::code::carried::run_if_asked(std::env::args_os()) {
        std::process::exit(code);
    }
    // Started by a Codex run's wrapper as its bridge: that, and nothing else.
    if let Some(code) = sylo_host_core::code::codex::run_if_asked(std::env::args_os()) {
        std::process::exit(code);
    }
    #[cfg(target_os = "linux")]
    std::process::exit(host::run());
    #[cfg(not(target_os = "linux"))]
    {
        eprintln!("sylo-code-host runs in the person's box, on Linux");
        std::process::exit(2);
    }
}
