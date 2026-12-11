//! Keeping a plugged-in computer awake while it hosts your Sylo, and only that: on battery it sleeps as it always does (and your Sylo with it). The display
//! may still sleep and the screen may still lock. Released when the agent stops hosting, and by itself if the agent ends. How it is held is each
//! system's own (`macos`, `windows`).

#[cfg(target_os = "macos")]
mod macos;
#[cfg(target_os = "windows")]
mod windows;

#[cfg(target_os = "macos")]
pub use macos::Hosting;
#[cfg(target_os = "windows")]
pub use windows::Hosting;
