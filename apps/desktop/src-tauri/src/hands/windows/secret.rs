//! The seal a PC keeps its link's secret under (`sealed::Seal`): Windows' data protection for this user, DPAPI. It never shows anything, and never
//! seals for the whole machine, which every account on the PC could open. What it seals opens only for this user on this PC and only with the
//! same entropy, so the file it is kept in is useless to another account, to the disk read from outside Windows and to any copy of the folder
//! that travels. A program running as this person can open it, as it can anything of theirs.

#![allow(unsafe_code)]

use std::ffi::c_void;
use std::path::Path;
use std::sync::Arc;

use windows::Win32::Foundation::{HLOCAL, LocalFree};
use windows::Win32::Security::Cryptography::{CRYPT_INTEGER_BLOB, CRYPTPROTECT_UI_FORBIDDEN, CryptProtectData, CryptUnprotectData};
use windows::core::PCWSTR;
use zeroize::Zeroizing;

use super::super::kept::Secrets;
use super::super::sealed::{Seal, Sealed};

/// DPAPI for this user, with no prompt.
pub struct Dpapi;

/// Where the host whose folder is `dir`, in the build `identifier` names, keeps its link's secret: sealed, in a file there.
pub fn store(dir: &Path, identifier: &str) -> Arc<dyn Secrets> {
    Arc::new(Sealed::new(Dpapi, dir, identifier))
}

/// The file the session's secret is sealed in, beside the link's, and what its seal is told it is for: a blob sealed as the link's secret never
/// opens as a session, nor the reverse.
const SESSION_FILE: &str = "session-secret";
const SESSION_USE: &[u8] = b"sylo.hands.session.v1";

/// Where the same host keeps its session's secret once it proved itself: sealed, in a file of its own there.
pub fn session_store(dir: &Path, identifier: &str) -> Arc<dyn Secrets> {
    Arc::new(Sealed::for_use(Dpapi, dir, identifier, SESSION_FILE, SESSION_USE))
}

/// `bytes` as DPAPI takes them, which it only reads; `None` for more than it can be told the length of.
fn blob(bytes: &[u8]) -> Option<CRYPT_INTEGER_BLOB> {
    Some(CRYPT_INTEGER_BLOB { cbData: u32::try_from(bytes.len()).ok()?, pbData: bytes.as_ptr().cast_mut() })
}

/// What DPAPI gave in `output`, copied out, then wiped where it was and freed.
///
/// # Safety
/// `output` is a blob a DPAPI call that succeeded just filled, which nothing else frees.
unsafe fn taken(output: &CRYPT_INTEGER_BLOB) -> Zeroizing<Vec<u8>> {
    let length = usize::try_from(output.cbData).unwrap_or(0);
    if output.pbData.is_null() {
        return Zeroizing::new(Vec::new());
    }
    // SAFETY: DPAPI gave `cbData` bytes at `pbData` from LocalAlloc, copied out, wiped and freed once.
    unsafe {
        let copied = Zeroizing::new(std::slice::from_raw_parts(output.pbData, length).to_vec());
        std::ptr::write_bytes(output.pbData, 0, length);
        let _ = LocalFree(Some(HLOCAL(output.pbData.cast::<c_void>())));
        copied
    }
}

impl Seal for Dpapi {
    fn word(&self) -> &'static str {
        "dpapi"
    }

    fn seal(&self, plain: &[u8], entropy: &[u8]) -> Option<Vec<u8>> {
        let (input, bound) = (blob(plain)?, blob(entropy)?);
        let mut output = CRYPT_INTEGER_BLOB::default();
        // SAFETY: both blobs point at slices that outlive the call and are only read; the output is a blob DPAPI fills, which `taken` frees.
        let sealed = unsafe {
            CryptProtectData(&raw const input, PCWSTR::null(), Some(&raw const bound), None, None, CRYPTPROTECT_UI_FORBIDDEN, &raw mut output).ok()?;
            taken(&output)
        };
        Some(sealed.to_vec())
    }

    fn open(&self, sealed: &[u8], entropy: &[u8]) -> Option<Zeroizing<Vec<u8>>> {
        let (input, bound) = (blob(sealed)?, blob(entropy)?);
        let mut output = CRYPT_INTEGER_BLOB::default();
        // SAFETY: both blobs point at slices that outlive the call and are only read; the output is a blob DPAPI fills, which `taken` frees.
        unsafe {
            CryptUnprotectData(&raw const input, None, Some(&raw const bound), None, None, CRYPTPROTECT_UI_FORBIDDEN, &raw mut output).ok()?;
            Some(taken(&output))
        }
    }
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::path::Path;

    use serde_json::json;

    use super::{Dpapi, store};
    use crate::hands::commands::Native;
    use crate::hands::kept::{Found, LINK_FILE, read, read_with, write};
    use crate::hands::link::Link;
    use crate::hands::link::tests::ENV;
    use crate::hands::sealed::tests::{linked, somewhere_in};
    use crate::hands::sealed::{SECRET_FILE, Seal};
    use crate::hands::testing::TempDir;
    use crate::hands::windows::Windows;
    use crate::home::private;

    const IDENTIFIER: &str = "im.example.app";
    const PLAIN: &[u8] = b"a made-up secret of forty-three characters.";

    #[test]
    fn what_is_sealed_opens_again_whole_and_only_with_the_same_entropy() {
        let sealed = Dpapi.seal(PLAIN, b"one use").expect("sealed");
        assert!(!sealed.windows(PLAIN.len()).any(|window| window == PLAIN), "the blob doesn't hold the bytes as they were");
        assert!(!sealed.windows(8).any(|window| window == &PLAIN[..8]));
        assert_eq!(Dpapi.open(&sealed, b"one use").expect("opened").as_slice(), PLAIN);
        assert!(Dpapi.open(&sealed, b"another use").is_none(), "other entropy");
        assert!(Dpapi.open(&sealed, b"").is_none(), "no entropy");
        assert!(Dpapi.open(&[], b"one use").is_none(), "an empty blob");
        assert!(Dpapi.open(&sealed[..sealed.len() - 1], b"one use").is_none(), "cut short");
        for at in [sealed.len() - 1, sealed.len() / 2, sealed.len() - 40] {
            let mut changed = sealed.clone();
            changed[at] ^= 1;
            assert!(Dpapi.open(&changed, b"one use").is_none(), "one bit changed at {at}");
        }
        // Sealed with no entropy, as a key file's blob is, it is no secret of this use.
        let unbound = Dpapi.seal(PLAIN, b"").expect("sealed");
        assert!(Dpapi.open(&unbound, b"one use").is_none());
        assert_eq!(Dpapi.word(), "dpapi");
    }

    /// Each call asks the system to show nothing and binds the entropy, and nothing here seals for the whole machine.
    #[test]
    fn every_call_is_silent_bound_and_for_this_user_alone() {
        let code = include_str!("secret.rs").split("#[cfg(test)]").next().expect("the code");
        for call in ["CryptProtectData(", "CryptUnprotectData("] {
            assert_eq!(code.matches(call).count(), 1, "{call}");
            let line = code[code.find(call).expect(call)..].lines().next().expect("the call's line");
            assert!(line.contains("CRYPTPROTECT_UI_FORBIDDEN") && line.contains("Some(&raw const bound)"), "{line}");
        }
        assert!(!code.contains("LOCAL_MACHINE") && !code.contains("CRYPTPROTECT_AUDIT") && !code.contains("PROMPTSTRUCT"));
    }

    fn link_file(dir: &Path) -> serde_json::Value {
        serde_json::from_slice(&fs::read(dir.join(LINK_FILE)).expect("the link's file")).expect("JSON")
    }

    #[test]
    fn a_pcs_link_moves_its_secret_under_the_seal_into_a_file_of_this_users_alone() {
        let dir = TempDir::new("secret-moved");
        let path = dir.path().join(LINK_FILE);
        let (link, ()) = linked(1);
        let secret = String::from(link.identity().expect("an identity").secret());
        write(&path, ENV, &link).expect("kept with its secret, as the build before kept it");
        let secrets = store(dir.path(), IDENTIFIER);
        assert_eq!(read_with(&path, ENV, Some(&*secrets)), (link.clone(), Found::Linked));
        let file = link_file(dir.path());
        assert_eq!((&file["version"], &file["link"]["secretIn"]), (&json!(2), &json!("dpapi")));
        assert!(file["link"].get("secret").is_none());
        assert!(!somewhere_in(dir.path(), &secret), "the secret is in no file of the folder as it was");
        // The folder here is the temporary folder's, which hands the file nothing private: the file's own DACL is what makes it so.
        let found = private::look(&dir.path().join(SECRET_FILE)).expect("the record");
        assert!(found.file && found.own && found.private && found.len < 4096, "{found:?}");
        let before = (fs::read(&path).expect("the file"), fs::read(dir.path().join(SECRET_FILE)).expect("the record"));
        assert_eq!(read_with(&path, ENV, Some(&*secrets)), (link.clone(), Found::Linked));
        assert_eq!((fs::read(&path).expect("the file"), fs::read(dir.path().join(SECRET_FILE)).expect("the record")), before);
        // Another build's store, and a build with none, find no link in it.
        assert_eq!(read_with(&path, ENV, Some(&*store(dir.path(), "im.example.other"))), (Link::Unlinked, Found::Unreadable));
        assert_eq!(read(&path, ENV), (Link::Unlinked, Found::Unreadable));
        assert_eq!(read_with(&path, ENV, Some(&*secrets)), (link, Found::Linked));
    }

    /// A junction at `link` to the folder `target`: no privilege needed, unlike a symbolic link.
    fn junction(target: &Path, link: &Path) {
        let made = std::process::Command::new("cmd").arg("/C").arg("mklink").arg("/J").arg(link).arg(target).output().expect("cmd runs");
        assert!(made.status.success(), "{}", String::from_utf8_lossy(&made.stderr));
    }

    #[test]
    fn a_record_others_can_reach_or_a_link_in_its_place_is_not_read() {
        let dir = TempDir::new("secret-not-private");
        let path = dir.path().join(LINK_FILE);
        let record = dir.path().join(SECRET_FILE);
        let (link, ()) = linked(1);
        let host = String::from(link.identity().expect("an identity").host_id());
        let secrets = store(dir.path(), IDENTIFIER);
        write(&path, ENV, &link).expect("kept");
        assert_eq!(read_with(&path, ENV, Some(&*secrets)), (link.clone(), Found::Linked));
        let whole = fs::read(&record).expect("the record");
        private::tests::opened_up(&record);
        assert_eq!(fs::read(&record).expect("still there"), whole);
        assert_eq!(secrets.read(&host), None, "opened up to everyone");
        assert_eq!(read_with(&path, ENV, Some(&*secrets)), (Link::Unlinked, Found::Unreadable));
        // The same bytes in a plain file the folder's permissions reach, as a copy put back by hand is.
        fs::remove_file(&record).expect("removed");
        fs::write(&record, &whole).expect("a plain file");
        assert_eq!(secrets.read(&host), None, "a file with what its folder hands down");
        // The record itself elsewhere, and a junction to its folder where it was.
        fs::remove_file(&record).expect("removed");
        let elsewhere = dir.path().join("elsewhere");
        fs::create_dir(&elsewhere).expect("a folder");
        junction(&elsewhere, &record);
        assert_eq!(secrets.read(&host), None, "a junction");
        assert_eq!(read_with(&path, ENV, Some(&*secrets)), (Link::Unlinked, Found::Unreadable));
        fs::remove_dir(&record).expect("the junction removed");
        // Kept again, it is private again and read.
        assert!(secrets.keep(&host, link.identity().expect("an identity").secret()));
        assert_eq!(read_with(&path, ENV, Some(&*secrets)), (link, Found::Linked));
    }

    #[test]
    fn the_hands_alone_keep_no_secret() {
        assert!(Windows::new().secrets().is_none());
    }
}
