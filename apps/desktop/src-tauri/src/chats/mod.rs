//! The person's chats with people on this computer (the chats spec, rule 54). For now their store alone (`shelf`): the bytes the window's page has
//! already sealed under the device's chats scope, kept in `chats/` of the app's own data folder, out of Time Machine on a Mac (`backups`), and
//! reached only by the window's own page through the app's scheme (`native`, its `shelf/` routes). Nothing here seals or opens anything, and
//! nothing turns chats on for the desktop: the page's `chatsHere` still makes them on a phone alone.
//!
//! What else may reach it is fenced, and tested, where each way in lives: the device host's ops and the programs it runs (device-host rules 23 and
//! 104 (iii); `sylo_host_core::own_config::chats_stores`), and here, that no part of the host, the home runtime, the notifications or the error
//! reports names this module or its routes.

#[cfg(target_os = "macos")]
mod backups;
pub mod shelf;

#[cfg(test)]
mod tests;
