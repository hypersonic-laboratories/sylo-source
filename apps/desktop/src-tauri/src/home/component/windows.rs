//! Windows' side of the runtime component (`component`): Cloudflare's x64 program (it makes none for Windows on ARM, where an x64 app and its
//! runtime run emulated), named `workerd.exe` in its version's folder, and how it is vouched for before every start:
//!
//! - **Its place** (`safe_place`): the file and every folder above it in `runtime/` are the person's own, no reparse point (a link, a junction),
//!   with a DACL that lets no one else in (`private`), and the file has no second name.
//! - **Its code** (`code_digest`): the SHA-256 of the PE as Authenticode hashes one, which signing doesn't change: every byte up to the end of its
//!   last section but the checksum and the certificate table's entry in the headers, which signing writes, with nothing after the code but the
//!   certificate table itself and up to seven bytes of zeros signtool puts before it. So the program Cloudflare published, ours once signed and
//!   the same signed again next year all have one digest, and a byte added anywhere has another.
//! - **Its signature** (`Check`): where this build names a publisher (`SYLO_WIN_PUBLISHER`, as its updates must be signed by it,
//!   `updates::authenticode`), a valid Authenticode signature by that publisher, as Windows checks it. A build that names none (every build while
//!   Windows signing is off) vouches for the component by its pinned digest and the channel's key alone, as it checks its own updates by that key
//!   alone.
//!
//! A developer's build may run a program it is told instead (`given`), which no channel's build can hold. Downloads go through WinHTTP, the
//! system's own TLS (`download`, the keeper's `net`).
//!
//! Every call below is the `windows` crate's binding of the Win32 function of that name, with the arguments its declaration takes.

#![allow(unsafe_code)]

use std::fs;
use std::io::Read;
use std::os::windows::fs::MetadataExt as _;
use std::os::windows::io::AsRawHandle as _;
use std::path::{Component, Path, PathBuf};
use std::time::Duration;

use windows::Win32::Foundation::HANDLE;
use windows::Win32::Storage::FileSystem::{BY_HANDLE_FILE_INFORMATION, FILE_ATTRIBUTE_REPARSE_POINT, GetFileInformationByHandle};

use super::{Pin, Refusal, Verified};
use crate::home::private;

/// The program's name in its version's folder.
pub const PROGRAM: &str = "workerd.exe";

/// The architecture of Windows' program, as the component's file names it: x64 alone.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Arch {
    X64,
}

impl Arch {
    /// The one there is: an ARM PC runs the x64 app, and its runtime, emulated.
    pub const fn this() -> Self {
        Self::X64
    }

    pub const fn name(self) -> &'static str {
        match self {
            Self::X64 => "x64",
        }
    }
}

impl Pin {
    /// The program's digest on `arch`.
    pub const fn digest(&self, arch: Arch) -> [u8; 32] {
        match arch {
            Arch::X64 => self.windows_x64,
        }
    }

    /// The download's file name on `arch`.
    pub fn file(arch: Arch) -> String {
        format!("workerd-windows-{}.gz", arch.name())
    }
}

/// How a signature is judged: by the publisher this build names, if it names one, as Windows reads the signer; a test's in the tests.
pub struct Check {
    /// The publisher the component must be signed by; `None` for a build that names none, which checks no signature.
    pub publisher: Option<&'static str>,
    /// The organization of the file's Authenticode signer, when Windows finds its signature valid.
    pub signer: fn(&Path) -> Option<String>,
}

impl Check {
    /// This build's publisher, and Windows' own check of a signature.
    pub fn this_app() -> Self {
        Self { publisher: crate::updates::publisher(), signer: crate::updates::signer_organization }
    }
}

/// Whether `path` is a folder of this person's alone: no reparse point, and nobody else in its DACL.
fn private_folder(path: &Path) -> bool {
    let plain = fs::symlink_metadata(path).is_ok_and(|found| found.is_dir() && found.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT.0 == 0);
    plain && private::look(path).is_ok_and(|found| found.own && found.private)
}

/// How many names the file at `path` has, read without following a link.
fn names(path: &Path) -> Option<u32> {
    let file = private::read_file(path).ok()?;
    let mut information = BY_HANDLE_FILE_INFORMATION::default();
    // SAFETY: an open handle this function holds for the call, and a place for the structure it fills.
    unsafe { GetFileInformationByHandle(HANDLE(file.as_raw_handle()), &raw mut information) }.ok()?;
    Some(information.nNumberOfLinks)
}

/// Checks the component's place: `path` lies under `root` by plain names, and `root`, every folder after it and the file itself are no reparse
/// point, the person's own and reachable by no one else; the file is a plain one with no other name.
pub fn safe_place(path: &Path, root: &Path) -> Result<(), Refusal> {
    let rest = path.strip_prefix(root).map_err(|_| Refusal::Place)?;
    if !rest.components().all(|part| matches!(part, Component::Normal(_))) || rest.as_os_str().is_empty() {
        return Err(Refusal::Place);
    }
    if !private_folder(root) {
        return Err(Refusal::Place);
    }
    let mut at = root.to_path_buf();
    let mut parts = rest.components().peekable();
    while let Some(part) = parts.next() {
        at.push(part);
        let fits = if parts.peek().is_some() {
            private_folder(&at)
        } else {
            private::look(&at).is_ok_and(|found| found.file && found.own && found.private) && names(&at) == Some(1)
        };
        if !fits {
            return Err(Refusal::Place);
        }
    }
    Ok(())
}

/// A PE's magic, and the one kind of program the digest reads: an x64 PE32+.
const MZ: &[u8] = b"MZ";
const PE: &[u8] = b"PE\0\0";
const AMD64: u16 = 0x8664;
const PE32_PLUS: u16 = 0x20b;
/// Where the fields signing writes sit in a PE32+ optional header: its checksum, and data directory 4, the certificate table's place and size.
const CHECKSUM: usize = 64;
const CERTIFICATES: usize = 144;
/// The most its headers may be (workerd's are 1 KiB), its sections, and its certificate table.
const MAX_HEADERS: u64 = 64 * 1024;
const MAX_SECTIONS: usize = 96;
const MAX_CERTIFICATES: u64 = 16 * 1024 * 1024;
/// The most zeros signtool puts between a program's code and its certificate table, which starts on 8 bytes.
const MAX_PADDING: u64 = 7;

fn u16_at(bytes: &[u8], at: usize) -> Option<u16> {
    Some(u16::from_le_bytes(bytes.get(at..at.checked_add(2)?)?.try_into().ok()?))
}

fn u32_at(bytes: &[u8], at: usize) -> Option<u32> {
    Some(u32::from_le_bytes(bytes.get(at..at.checked_add(4)?)?.try_into().ok()?))
}

/// What the digest reads of a program `len` bytes long: where the two fields signing writes are in its headers, where its code ends (the end of
/// its last section), and where what follows the code ends (the certificate table's start, or the file's end with none).
struct Layout {
    checksum: usize,
    certificates: usize,
    code_end: u64,
    end: u64,
}

/// The layout of the program whose first bytes are `head` (all of its headers), or `None` for anything but one x64 PE32+ whose sections lie in
/// the file, with nothing after them but up to seven zeros and then, if it is signed, the certificate table up to the very end.
fn layout(head: &[u8], len: u64) -> Option<Layout> {
    (head.get(..2)? == MZ).then_some(())?;
    let pe = usize::try_from(u32_at(head, 0x3c)?).ok()?;
    (head.get(pe..pe.checked_add(4)?)? == PE && u16_at(head, pe + 4)? == AMD64).then_some(())?;
    let sections = usize::from(u16_at(head, pe + 6)?);
    let optional = usize::from(u16_at(head, pe + 20)?);
    let header = pe.checked_add(24)?;
    (u16_at(head, header)? == PE32_PLUS && (1..=MAX_SECTIONS).contains(&sections)).then_some(())?;
    let directories = usize::try_from(u32_at(head, header + 108)?).ok()?;
    (directories >= 5 && directories.checked_mul(8)?.checked_add(112)? <= optional).then_some(())?;
    let headers = u64::from(u32_at(head, header + 60)?);
    let table = header.checked_add(optional)?;
    let table_end = u64::try_from(table.checked_add(sections.checked_mul(40)?)?).ok()?;
    (table_end <= headers && headers <= len && headers <= u64::try_from(head.len()).ok()?).then_some(())?;
    let mut code_end = headers;
    for section in 0..sections {
        let at = table + 40 * section;
        let (size, start) = (u64::from(u32_at(head, at + 16)?), u64::from(u32_at(head, at + 20)?));
        if size == 0 {
            continue;
        }
        let end = start.checked_add(size)?;
        (start >= headers && end <= len).then_some(())?;
        code_end = code_end.max(end);
    }
    let certificates = header + CERTIFICATES;
    let (offset, size) = (u64::from(u32_at(head, certificates)?), u64::from(u32_at(head, certificates + 4)?));
    let end = if size == 0 {
        (offset == 0).then_some(len)?
    } else {
        (offset % 8 == 0 && offset >= code_end && offset.checked_add(size)? == len && size <= MAX_CERTIFICATES).then_some(offset)?
    };
    (end.checked_sub(code_end)? <= MAX_PADDING).then_some(())?;
    Some(Layout { checksum: header + CHECKSUM, certificates, code_end, end })
}

/// The SHA-256 of a program's code, as `reader` holds it whole (`len` bytes): the PE up to the end of its code, but its checksum and its
/// certificate table's entry, which signing writes (`layout`). Signing it, by anyone, or again, leaves this as it is; changing any byte of its
/// code or its headers, or adding one after it, doesn't. `None` for anything that isn't such a program.
pub fn code_digest(mut reader: impl Read, len: u64) -> Option<[u8; 32]> {
    let mut head = vec![0_u8; usize::try_from(len.min(MAX_HEADERS)).ok()?];
    reader.read_exact(&mut head).ok()?;
    let read = u64::try_from(head.len()).ok()?;
    let layout = layout(&head, len)?;
    let in_head = usize::try_from(layout.code_end.min(read)).ok()?;
    let mut context = ring::digest::Context::new(&ring::digest::SHA256);
    context.update(head.get(..layout.checksum)?);
    context.update(head.get(layout.checksum + 4..layout.certificates)?);
    context.update(head.get(layout.certificates + 8..in_head)?);
    let mut rest = layout.code_end.saturating_sub(read);
    let mut buffer = vec![0_u8; 1 << 20];
    while rest > 0 {
        let take = usize::try_from(rest.min(buffer.len() as u64)).ok()?;
        reader.read_exact(&mut buffer[..take]).ok()?;
        context.update(&buffer[..take]);
        rest -= take as u64;
    }
    // What lies between the code and the certificate table, some of it read with the headers in a small program: zeros alone.
    let mut padding = head.get(in_head..usize::try_from(layout.end.min(read)).ok()?).unwrap_or_default().to_vec();
    let mut unread = vec![0_u8; usize::try_from(layout.end.saturating_sub(read.max(layout.code_end))).ok()?];
    reader.read_exact(&mut unread).ok()?;
    padding.extend(unread);
    padding.iter().all(|byte| *byte == 0).then_some(())?;
    let mut digest = [0_u8; 32];
    digest.copy_from_slice(context.finish().as_ref());
    Some(digest)
}

/// Checks the component at `path` (under `root`) for running now: its place, its code's digest against `digest`, and its signature by `check`.
pub fn verify(path: &Path, root: &Path, version: &str, digest: &[u8; 32], _: Arch, check: &Check) -> Result<Verified, Refusal> {
    safe_place(path, root)?;
    let file = private::read_file(path).map_err(|_| Refusal::Place)?;
    let len = file.metadata().map_err(|_| Refusal::Place)?.len();
    if code_digest(file, len) != Some(*digest) {
        return Err(Refusal::Digest);
    }
    if let Some(publisher) = check.publisher {
        match (check.signer)(path) {
            None => return Err(Refusal::Unsigned),
            Some(signer) if !crate::updates::ours(publisher, &signer) => return Err(Refusal::Publisher),
            Some(_) => {}
        }
    }
    Ok(Verified { path: path.to_path_buf(), version: String::from(version) })
}

/// Writes `program` as `folder\workerd.exe`, this person's alone: a new file beside it, flushed, renamed into place.
pub(super) fn put(folder: &Path, program: &[u8]) -> Result<PathBuf, Refusal> {
    private::folder(folder).map_err(|_| Refusal::Write)?;
    let path = folder.join(PROGRAM);
    let fresh = folder.join(format!(".{PROGRAM}.{}.tmp", std::process::id()));
    let _ = fs::remove_file(&fresh);
    if private::write_whole(&fresh, &path, program).is_err() {
        let _ = fs::remove_file(&fresh);
        return Err(Refusal::Write);
    }
    Ok(path)
}

/// Downloads `url` whole over HTTPS with WinHTTP, within `timeout`: only a 200 of at most `max` bytes counts. The app's own updates on a PC that
/// hosts read their feed and setup with it too (`home::update`).
pub(crate) fn download(url: &str, max: usize, timeout: Duration) -> Result<Vec<u8>, Refusal> {
    match crate::home::keeper::net::get(url, max, timeout) {
        Ok((200, body)) => Ok(body),
        _ => Err(Refusal::Download),
    }
}

// A build made for a channel holds no way to run a program nobody vouched for, whatever its profile.
#[cfg(debug_assertions)]
const _: () = assert!(crate::updates::channel::compiled().is_none(), "a channel's build runs only the vouched runtime");

/// The program at `path` as a developer's build's runtime, vouched for by nobody: what `SYLO_DEV_HOME_PROGRAM` names (`agent::windows`).
/// Compiled with debug assertions alone, which no channel's build holds (`tools/ci/rust.sh` builds every one `--release`).
#[cfg(debug_assertions)]
pub fn given(path: &Path, version: &str) -> Verified {
    Verified { path: path.to_path_buf(), version: String::from(version) }
}

#[cfg(test)]
mod tests;
