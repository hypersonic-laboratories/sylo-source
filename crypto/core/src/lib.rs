//! Sylo's crypto core: one pure library that does every key operation, on every platform.
//! It is `no_std`, so it can't reach a file, socket, clock, environment variable or thread; the platform bindings bring those.

#![no_std]
#![forbid(unsafe_code)]
#![deny(clippy::float_arithmetic, clippy::integer_division, clippy::modulo_arithmetic)]

extern crate alloc;

pub mod alert;
pub mod alert_keys;
pub mod allow;
pub mod app_seal;
pub mod b64u;
pub mod backup;
pub mod bip39;
pub mod call;
pub mod card;
pub mod cbor;
pub mod chain;
pub mod chat;
pub mod chat_log;
pub mod chat_message;
pub mod check;
pub mod code;
pub mod contact;
pub mod dev;
pub mod ed25519;
pub mod envelope;
pub mod error;
pub mod es256;
pub mod fill;
pub mod form;
pub mod group;
pub mod hash;
pub mod held;
pub mod home;
pub mod host;
pub mod hub;
pub mod import;
pub mod invite;
pub mod item_body;
pub mod json;
pub mod kem;
pub mod keyrelease;
pub mod keyring;
pub mod keys;
pub mod line;
pub mod link;
pub mod lock;
pub mod make;
pub mod nfc;
mod nfc_tables;
pub mod notice_keys;
pub mod object;
pub mod otp;
pub mod pair;
pub mod passkey;
pub mod peers;
pub mod photo;
pub mod place;
pub mod platform;
pub mod pod;
pub mod preapproval;
pub mod processor;
pub mod random;
pub mod recogniser;
pub mod recording;
pub mod remote;
pub mod restore;
pub mod root;
pub mod rotate;
pub mod routine;
pub mod secret;
pub mod server;
pub mod service;
pub mod sign;
pub mod sso;
pub mod suffix;
pub mod talk;
pub mod talk_handle;
pub mod trace;
mod unassigned;
pub mod unlock_log;
pub mod vault;
pub mod vault_items;
#[cfg(feature = "test-inputs")]
pub mod vectors;
pub mod verify;
pub mod version;
pub mod view;
pub mod web_device;
pub mod web_rest;
pub mod web_talk;
pub mod web_unlock;

#[cfg(test)]
mod alert_keys_tests;
#[cfg(test)]
mod allow_tests;
#[cfg(test)]
mod api_tests;
#[cfg(test)]
mod app_seal_tests;
#[cfg(test)]
mod backup_tests;
#[cfg(test)]
mod call_tests;
#[cfg(test)]
mod card_tests;
#[cfg(test)]
mod chain_tests;
#[cfg(test)]
mod chat_tests;
#[cfg(test)]
mod code_tests;
#[cfg(test)]
mod contact_tests;
#[cfg(test)]
mod decode_tests;
#[cfg(test)]
mod envelope_tests;
#[cfg(test)]
mod file_list_tests;
#[cfg(test)]
mod flow_tests;
#[cfg(test)]
mod group_tests;
#[cfg(test)]
mod held_tests;
#[cfg(test)]
mod home_tests;
#[cfg(test)]
mod host_tests;
#[cfg(test)]
mod hub_tests;
#[cfg(test)]
mod import_tests;
#[cfg(test)]
mod invite_tests;
#[cfg(test)]
mod item_body_tests;
#[cfg(test)]
mod keyring_tests;
#[cfg(test)]
mod link_tests;
#[cfg(test)]
mod lock_tests;
#[cfg(test)]
mod notice_keys_tests;
#[cfg(test)]
mod otp_tests;
#[cfg(test)]
mod pair_tests;
#[cfg(test)]
mod peers_tests;
#[cfg(test)]
mod photo_tests;
#[cfg(test)]
mod platform_tests;
#[cfg(test)]
mod pod_tests;
#[cfg(test)]
mod remote_tests;
#[cfg(test)]
mod rotate_tests;
#[cfg(test)]
mod server_tests;
#[cfg(test)]
mod sso_tests;
#[cfg(test)]
mod suffix_tests;
#[cfg(test)]
mod talk_handle_tests;
#[cfg(test)]
mod talk_tests;
#[cfg(test)]
mod test_support;
#[cfg(test)]
mod trace_tests;
#[cfg(test)]
mod vault_tests;
#[cfg(test)]
mod web_device_tests;
#[cfg(test)]
mod web_rest_tests;
#[cfg(test)]
mod web_talk_tests;
#[cfg(test)]
mod web_unlock_tests;

pub use error::{Code, Result};
