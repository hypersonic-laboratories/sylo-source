//! A bucket the person brings, as a storage place for the files of the Sylo on this computer (home spec, rule 76).
//!
//! The company that runs the bucket (any S3 compatible one: Wasabi, Backblaze B2, Cloudflare R2, MinIO, AWS) sees the size and time of objects that are
//! already sealed on the way in, never what is in them. What each part does:
//! - `endpoint`: the one parser of the address a person types, and the rule for where this computer sends a request;
//! - `sigv4`: AWS Signature Version 4, with the system's hash and nothing else;
//! - `store`: the places file and the keychain entry, the one place a key is read or written; what leaves it signs a request and shows no key;
//! - `s3`: one object put, got, measured or deleted, and what the bucket's answers mean;
//! - `routes`: the bridge's `/places` and `/place/...` (the runtime's side), at most two calls at a time;
//! - `check`: the round trip the window runs before it keeps a bucket;
//! - `commands`: the window's `drive_bucket_add`, `drive_bucket_list` and `drive_bucket_remove`.

pub mod commands;

#[cfg(any(target_os = "macos", target_os = "windows"))]
pub mod check;
#[cfg(any(target_os = "macos", target_os = "windows"))]
pub mod endpoint;
#[cfg(any(target_os = "macos", target_os = "windows"))]
pub mod routes;
#[cfg(any(target_os = "macos", target_os = "windows"))]
pub mod s3;
#[cfg(any(target_os = "macos", target_os = "windows"))]
pub mod sigv4;
#[cfg(any(target_os = "macos", target_os = "windows"))]
pub mod store;

#[cfg(any(target_os = "macos", target_os = "windows"))]
pub use store::Buckets;

#[cfg(all(test, any(target_os = "macos", target_os = "windows")))]
pub(crate) mod standin;
