//! The computer's sleep, as the agent hears it (home spec, rule 47; key release spec, rule 67): before it sleeps the agent tells the runtime `sleep`, and
//! when it woke, or a sleep it was told of didn't come, it tells it `wake`. How the system says so, and how long a sleep waits for the answer, is each
//! system's own (`macos`, `windows`). Neither ever keeps a computer awake for a runtime that doesn't answer.

#[cfg(target_os = "macos")]
mod macos;
#[cfg(target_os = "windows")]
mod windows;

#[cfg(target_os = "macos")]
pub use macos::watch;
#[cfg(all(test, target_os = "windows"))]
pub(crate) use windows::hear_as_the_system_says;
#[cfg(target_os = "windows")]
pub use windows::watch;

/// What the computer's power says.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Power {
    /// It is about to sleep: answered once the runtime has heard, or after the wait.
    WillSleep,
    /// It woke, or a sleep it was told of didn't come.
    Awake,
}
