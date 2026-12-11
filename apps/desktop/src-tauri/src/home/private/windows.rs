//! Windows' side of `private`. A file or folder is made with its security descriptor in the call that makes it, so there is no moment it holds what
//! it would inherit: this user as the owner (an elevated process would otherwise leave the Administrators group as owner), and a protected DACL
//! (inheritance off) with one ACE allowing this user everything. A folder's ACE is inheritable, so what is made inside it gets the same DACL
//! even from a program that sets none, as workerd does. A handle is opened with `FILE_FLAG_OPEN_REPARSE_POINT`, so a link is looked at and
//! never followed, and what it finds is checked on that same handle.
//!
//! Every call below is the `windows` crate's binding of the Win32 function of that name, with the arguments its declaration takes.

#![allow(unsafe_code)]

use std::ffi::c_void;
use std::fs::{self, File, OpenOptions};
use std::io;
use std::os::windows::fs::{MetadataExt as _, OpenOptionsExt as _};
use std::os::windows::io::{AsRawHandle as _, FromRawHandle as _, OwnedHandle};
use std::path::Path;
use std::time::Duration;

use windows::Win32::Foundation::{
    CloseHandle, ERROR_ACCESS_DENIED, ERROR_ALREADY_EXISTS, ERROR_SHARING_VIOLATION, ERROR_SUCCESS, GetLastError, HANDLE, HLOCAL, LocalFree,
};
use windows::Win32::Security::Authorization::{
    ConvertSidToStringSidW, ConvertStringSecurityDescriptorToSecurityDescriptorW, GetSecurityInfo, SDDL_REVISION_1, SE_FILE_OBJECT, SE_KERNEL_OBJECT,
    SE_OBJECT_TYPE, SetSecurityInfo,
};
use windows::Win32::Security::{
    ACCESS_ALLOWED_ACE, ACE_HEADER, ACL, ACL_SIZE_INFORMATION, AclSizeInformation, CONTAINER_INHERIT_ACE, DACL_SECURITY_INFORMATION, EqualSid, GetAce,
    GetAclInformation, GetLengthSid, GetSecurityDescriptorControl, GetSecurityDescriptorDacl, GetTokenInformation, LookupAccountSidW, OBJECT_INHERIT_ACE,
    OWNER_SECURITY_INFORMATION, PROTECTED_DACL_SECURITY_INFORMATION, PSECURITY_DESCRIPTOR, PSID, SE_DACL_PROTECTED, SECURITY_ATTRIBUTES, TOKEN_QUERY,
    TOKEN_USER, TokenUser,
};
use windows::Win32::Storage::FileSystem::{
    CREATE_NEW, CreateDirectoryW, CreateFileW, FILE_ALL_ACCESS, FILE_APPEND_DATA, FILE_ATTRIBUTE_DIRECTORY, FILE_ATTRIBUTE_NORMAL,
    FILE_ATTRIBUTE_REPARSE_POINT, FILE_CREATION_DISPOSITION, FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT, FILE_GENERIC_READ, FILE_GENERIC_WRITE,
    FILE_READ_ATTRIBUTES, FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE, LOCKFILE_EXCLUSIVE_LOCK, LOCKFILE_FAIL_IMMEDIATELY, LockFileEx, OPEN_ALWAYS,
    READ_CONTROL, SYNCHRONIZE, UnlockFileEx, WRITE_DAC,
};
use windows::Win32::System::IO::OVERLAPPED;
use windows::Win32::System::Threading::{CreateEventW, GetCurrentProcess, OpenProcessToken};
use windows::core::{HSTRING, PCWSTR, PWSTR};

use super::Found;

/// winnt.h's ACCESS_ALLOWED_ACE_TYPE.
const ACCESS_ALLOWED: u8 = 0;
/// How many times a rename over a file is tried, and how far apart: a virus scanner or the indexer may hold a new file for a moment without
/// sharing its deletion, which Unix has no equivalent of.
const REPLACE_TRIES: u32 = 5;
const REPLACE_WAIT: Duration = Duration::from_millis(20);

/// A failure from a call that gives an HRESULT, as the Win32 error inside it, so `io::Error::kind` reads it.
fn os_error(error: &windows::core::Error) -> io::Error {
    io::Error::from_raw_os_error(error.code().0 & 0xFFFF)
}

/// `path` for a call that takes a wide string. Win32 would stop at a NUL, so one that holds one names nothing.
fn wide(path: &Path) -> io::Result<HSTRING> {
    if path.as_os_str().as_encoded_bytes().contains(&0) {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "a path holding a NUL"));
    }
    Ok(HSTRING::from(path.as_os_str()))
}

/// A SID, in memory of its own: a SID wants four-byte alignment.
#[derive(Clone, Debug, PartialEq, Eq)]
struct Sid(Vec<u32>);

impl Sid {
    /// This process's user, as its token says.
    fn own() -> io::Result<Self> {
        let mut token = HANDLE::default();
        // SAFETY: this process's pseudo-handle, a constant access and room for the token handle, closed below.
        unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &raw mut token) }.map_err(|error| os_error(&error))?;
        let mut size = 0_u32;
        // SAFETY: a live token; this first call only asks how large the answer is, with no buffer, and is expected to fail for that.
        let _ = unsafe { GetTokenInformation(token, TokenUser, None, 0, &raw mut size) };
        // Eight-byte units, so the answer's pointer is aligned.
        let mut buffer = vec![0_u64; (size as usize).div_ceil(8)];
        // SAFETY: a live token and a buffer of at least `size` bytes.
        let read = unsafe { GetTokenInformation(token, TokenUser, Some(buffer.as_mut_ptr().cast::<c_void>()), size, &raw mut size) };
        // SAFETY: the token handle opened above, closed once.
        let _ = unsafe { CloseHandle(token) };
        read.map_err(|error| os_error(&error))?;
        // SAFETY: the buffer holds the TOKEN_USER the call wrote, at an aligned address, with a SID that points inside the buffer.
        let user = unsafe { &*buffer.as_ptr().cast::<TOKEN_USER>() };
        // SAFETY: that SID, valid while the buffer is; its length is what GetLengthSid says, and the copy is as long as that.
        Ok(unsafe {
            let bytes = GetLengthSid(user.User.Sid) as usize;
            let mut words = vec![0_u32; bytes.div_ceil(4)];
            std::ptr::copy_nonoverlapping(user.User.Sid.0.cast::<u8>(), words.as_mut_ptr().cast::<u8>(), bytes);
            Self(words)
        })
    }

    fn pointer(&self) -> PSID {
        PSID(self.0.as_ptr().cast_mut().cast())
    }

    /// The SID as SDDL names one.
    fn text(&self) -> io::Result<String> {
        let mut text = PWSTR::null();
        // SAFETY: a live SID and a place for the string, which LocalAlloc's memory holds, freed below.
        unsafe { ConvertSidToStringSidW(self.pointer(), &raw mut text) }.map_err(|error| os_error(&error))?;
        // SAFETY: the NUL-terminated string the call gave, read once and freed once.
        let read = unsafe {
            let read = text.to_string();
            let _ = LocalFree(Some(HLOCAL(text.0.cast::<c_void>())));
            read
        };
        read.map_err(io::Error::other)
    }

    fn is(&self, other: PSID) -> bool {
        // SAFETY: both SIDs are live for the call, which only reads them.
        unsafe { EqualSid(self.pointer(), other) }.is_ok()
    }
}

/// A security descriptor made from SDDL, freed when dropped.
struct Descriptor(PSECURITY_DESCRIPTOR);

impl Descriptor {
    /// `person` as the owner and the only one in a protected DACL (`P`), allowed all file access (`FA`); `inherited` is `OICI` for a folder, which
    /// hands the ACE to the files and folders made inside it.
    fn alone(person: &Sid, inherited: &str) -> io::Result<Self> {
        let sid = person.text()?;
        Self::of(&format!("O:{sid}D:P(A;{inherited};FA;;;{sid})"))
    }

    fn of(sddl: &str) -> io::Result<Self> {
        let mut descriptor = PSECURITY_DESCRIPTOR::default();
        // SAFETY: the string outlives the call, and the descriptor it gives is LocalAlloc's memory, freed by the drop below.
        unsafe { ConvertStringSecurityDescriptorToSecurityDescriptorW(&HSTRING::from(sddl), SDDL_REVISION_1, &raw mut descriptor, None) }
            .map_err(|error| os_error(&error))?;
        Ok(Self(descriptor))
    }

    fn attributes(&self) -> SECURITY_ATTRIBUTES {
        SECURITY_ATTRIBUTES { nLength: size_of::<SECURITY_ATTRIBUTES>() as u32, lpSecurityDescriptor: self.0.0, bInheritHandle: false.into() }
    }

    fn dacl(&self) -> io::Result<*mut ACL> {
        let (mut present, mut defaulted) = (false.into(), false.into());
        let mut dacl = std::ptr::null_mut();
        // SAFETY: a live descriptor and places for the three answers; the DACL it names lives inside the descriptor.
        unsafe { GetSecurityDescriptorDacl(self.0, &raw mut present, &raw mut dacl, &raw mut defaulted) }.map_err(|error| os_error(&error))?;
        Ok(dacl)
    }

    /// Sets this descriptor's DACL on the open `file`, protected so nothing inherits into it. On a folder the system hands its inheritable ACE down
    /// to what is inside.
    fn set_dacl_on(&self, file: &File) -> io::Result<()> {
        let dacl = self.dacl()?;
        let information = DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION;
        // SAFETY: an open handle with WRITE_DAC, and a DACL alive for the call inside this descriptor; no owner, group or SACL is touched.
        let set = unsafe { SetSecurityInfo(HANDLE(file.as_raw_handle()), SE_FILE_OBJECT, information, None, None, Some(dacl.cast_const()), None) };
        if set == ERROR_SUCCESS { Ok(()) } else { Err(io::Error::from_raw_os_error(set.0.cast_signed())) }
    }
}

impl Drop for Descriptor {
    fn drop(&mut self) {
        // SAFETY: LocalAlloc's memory the conversion gave, freed once.
        let _ = unsafe { LocalFree(Some(HLOCAL(self.0.0))) };
    }
}

/// One ACE of a DACL, as far as this file reads one.
struct Ace {
    allowed: bool,
    flags: u8,
    mask: u32,
    sid: PSID,
}

/// The owner and DACL of an open file, as the system says now.
struct Security {
    descriptor: PSECURITY_DESCRIPTOR,
    owner: PSID,
    dacl: *mut ACL,
}

impl Security {
    fn of(file: &File) -> io::Result<Self> {
        Self::of_object(HANDLE(file.as_raw_handle()), SE_FILE_OBJECT)
    }

    fn of_object(object: HANDLE, kind: SE_OBJECT_TYPE) -> io::Result<Self> {
        let (mut owner, mut dacl, mut descriptor) = (PSID::default(), std::ptr::null_mut(), PSECURITY_DESCRIPTOR::default());
        // SAFETY: an open handle with READ_CONTROL and places for the answers. The owner and DACL point inside the descriptor, LocalAlloc's memory,
        // freed by the drop below.
        let read = unsafe {
            GetSecurityInfo(
                object,
                kind,
                OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION,
                Some(&raw mut owner),
                None,
                Some(&raw mut dacl),
                None,
                Some(&raw mut descriptor),
            )
        };
        if read != ERROR_SUCCESS {
            return Err(io::Error::from_raw_os_error(read.0.cast_signed()));
        }
        Ok(Self { descriptor, owner, dacl })
    }

    fn owned_by(&self, person: &Sid) -> bool {
        person.is(self.owner)
    }

    /// The DACL's ACEs: `None` for no DACL at all, which lets everyone in.
    fn aces(&self) -> Option<Vec<Ace>> {
        if self.dacl.is_null() {
            return None;
        }
        let mut size = ACL_SIZE_INFORMATION::default();
        // SAFETY: a live DACL and room for the size information it writes.
        unsafe { GetAclInformation(self.dacl, (&raw mut size).cast::<c_void>(), size_of::<ACL_SIZE_INFORMATION>() as u32, AclSizeInformation) }.ok()?;
        (0..size.AceCount)
            .map(|index| {
                let mut found: *mut c_void = std::ptr::null_mut();
                // SAFETY: an index below the DACL's count; the pointer it gives is into the DACL.
                unsafe { GetAce(self.dacl, index, &raw mut found) }.ok()?;
                // SAFETY: every ACE starts with its header. Only an allowed ACE is read past it, whose layout is ACCESS_ALLOWED_ACE: its mask, then its SID
                // from `SidStart` on, alive with the DACL.
                Some(unsafe {
                    let header = *found.cast::<ACE_HEADER>();
                    if header.AceType == ACCESS_ALLOWED {
                        let ace = found.cast::<ACCESS_ALLOWED_ACE>();
                        Ace { allowed: true, flags: header.AceFlags, mask: (*ace).Mask, sid: PSID((&raw mut (*ace).SidStart).cast::<c_void>()) }
                    } else {
                        Ace { allowed: false, flags: header.AceFlags, mask: 0, sid: PSID::default() }
                    }
                })
            })
            .collect()
    }

    /// Whether nobody but `person` is in the DACL. Refusing every other ACE also refuses a deny that names them, which nothing here writes.
    fn holds_only(&self, person: &Sid) -> bool {
        self.aces().is_some_and(|aces| aces.iter().all(|ace| ace.allowed && person.is(ace.sid)))
    }

    /// Whether the DACL takes nothing from the folder above.
    fn protected(&self) -> bool {
        let (mut control, mut revision) = (0_u16, 0_u32);
        // SAFETY: a live descriptor and places for the two answers.
        unsafe { GetSecurityDescriptorControl(self.descriptor, &raw mut control, &raw mut revision) }.is_ok() && control & SE_DACL_PROTECTED.0 != 0
    }

    /// Whether the DACL is the one a private folder is made with: protected, this person alone, everything allowed and handed down to what's inside.
    fn is_private_folder(&self, person: &Sid) -> bool {
        let inherits = (OBJECT_INHERIT_ACE.0 | CONTAINER_INHERIT_ACE.0) as u8;
        self.protected()
            && self.holds_only(person)
            && self.aces().is_some_and(|aces| aces.iter().any(|ace| ace.flags & inherits == inherits && ace.mask == FILE_ALL_ACCESS.0))
    }
}

impl Drop for Security {
    fn drop(&mut self) {
        // SAFETY: LocalAlloc's memory GetSecurityInfo gave, freed once; the owner and DACL point inside it and go with it.
        let _ = unsafe { LocalFree(Some(HLOCAL(self.descriptor.0))) };
    }
}

/// `path` itself, a link or folder too, with the access asked, for what `Security` and the metadata read.
fn opened(path: &Path, access: u32) -> io::Result<File> {
    OpenOptions::new()
        .access_mode(access)
        .share_mode((FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE).0)
        .custom_flags((FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT).0)
        .open(path)
}

fn is_reparse(file: &File) -> io::Result<bool> {
    Ok(file.metadata()?.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT.0 != 0)
}

fn not_own() -> io::Error {
    io::Error::new(io::ErrorKind::PermissionDenied, "not a folder of this person's own")
}

/// As [`folder`], for `person`.
fn folder_of(folder: &Path, person: &Sid) -> io::Result<()> {
    if let Some(parent) = folder.parent() {
        fs::create_dir_all(parent)?;
    }
    let wanted = Descriptor::alone(person, "OICI")?;
    let attributes = wanted.attributes();
    // SAFETY: a wide path and security attributes alive for the call, whose descriptor the system copies.
    let made = unsafe { CreateDirectoryW(&wide(folder)?, Some(&raw const attributes)) };
    if let Err(error) = made {
        let error = os_error(&error);
        if error.kind() != io::ErrorKind::AlreadyExists {
            return Err(error);
        }
    }
    let file = opened(folder, READ_CONTROL.0 | WRITE_DAC.0 | FILE_READ_ATTRIBUTES.0)
        .map_err(|error| if error.kind() == io::ErrorKind::PermissionDenied { not_own() } else { error })?;
    let attributes = file.metadata()?.file_attributes();
    let security = Security::of(&file)?;
    if attributes & FILE_ATTRIBUTE_DIRECTORY.0 == 0 || attributes & FILE_ATTRIBUTE_REPARSE_POINT.0 != 0 || !security.owned_by(person) {
        return Err(not_own());
    }
    if !security.is_private_folder(person) {
        wanted.set_dacl_on(&file)?;
    }
    Ok(())
}

/// Makes `folder` (its parents as the system makes them) this user's alone, or checks the one there: a folder, no reparse point, owned by this
/// user, and its DACL set back if anyone else is in it or it isn't protected.
///
/// # Errors
/// The system's, or `PermissionDenied` for something that isn't a folder of this person's own.
pub fn folder(folder: &Path) -> io::Result<()> {
    folder_of(folder, &Sid::own()?)
}

/// As [`look`], for `person`.
fn look_as(path: &Path, person: &Sid) -> io::Result<Found> {
    let file = match opened(path, READ_CONTROL.0 | FILE_READ_ATTRIBUTES.0) {
        Ok(file) => file,
        // Its DACL doesn't let this person even ask: whatever it is, it isn't theirs.
        Err(error) if error.kind() == io::ErrorKind::PermissionDenied => return Ok(Found { file: false, own: false, private: false, len: 0 }),
        Err(error) => return Err(error),
    };
    let found = file.metadata()?;
    let plain = found.file_attributes() & (FILE_ATTRIBUTE_DIRECTORY.0 | FILE_ATTRIBUTE_REPARSE_POINT.0) == 0;
    let security = Security::of(&file)?;
    Ok(Found { file: plain, own: security.owned_by(person), private: security.holds_only(person), len: found.len() })
}

/// What `path` is, a link itself rather than what it points at.
///
/// # Errors
/// The system's, when it can't say. A path this person may not even ask about is found, and is not theirs.
pub fn look(path: &Path) -> io::Result<Found> {
    look_as(path, &Sid::own()?)
}

/// Opens or makes the file at `path` with a DACL of this user alone, on a handle this process alone holds. The flag means a reparse point is
/// opened itself, for the caller to refuse, and no child process inherits the handle.
fn made(path: &Path, access: u32, disposition: FILE_CREATION_DISPOSITION) -> io::Result<File> {
    let wanted = Descriptor::alone(&Sid::own()?, "")?;
    let attributes = wanted.attributes();
    // SAFETY: a wide path and security attributes alive for the call, whose descriptor the system copies; no template.
    let handle = unsafe {
        CreateFileW(
            &wide(path)?,
            access,
            FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
            Some(&raw const attributes),
            disposition,
            FILE_ATTRIBUTE_NORMAL | FILE_FLAG_OPEN_REPARSE_POINT,
            None,
        )
    }
    .map_err(|error| os_error(&error))?;
    // SAFETY: the handle CreateFileW just gave, which nothing else owns; the `File` closes it.
    Ok(unsafe { File::from_raw_handle(handle.0) })
}

/// `file`, refused when it is a reparse point or not this person's.
fn kept(file: File) -> io::Result<File> {
    if is_reparse(&file)? || !Security::of(&file)?.owned_by(&Sid::own()?) {
        return Err(io::Error::new(io::ErrorKind::PermissionDenied, "not a file of this person's own"));
    }
    Ok(file)
}

/// A new file at `path` of this user's alone, refusing anything already there, a link included.
///
/// # Errors
/// The system's.
pub fn new_file(path: &Path) -> io::Result<File> {
    made(path, FILE_GENERIC_READ.0 | FILE_GENERIC_WRITE.0, CREATE_NEW)
}

/// The file at `path`, of this user's alone if it is made now, written at its end. A reparse point or someone else's file is refused rather than
/// written.
///
/// # Errors
/// The system's, or `PermissionDenied`.
pub fn append_file(path: &Path) -> io::Result<File> {
    kept(made(path, FILE_APPEND_DATA.0 | FILE_READ_ATTRIBUTES.0 | READ_CONTROL.0 | SYNCHRONIZE.0, OPEN_ALWAYS)?)
}

/// The file at `path`, to read, never through a link.
///
/// # Errors
/// The system's, or `PermissionDenied` for a reparse point.
pub fn read_file(path: &Path) -> io::Result<File> {
    let file = OpenOptions::new().read(true).custom_flags(FILE_FLAG_OPEN_REPARSE_POINT.0).open(path)?;
    if is_reparse(&file)? {
        return Err(io::Error::new(io::ErrorKind::PermissionDenied, "a link"));
    }
    Ok(file)
}

/// As [`read_private`], for `person`.
fn read_private_as(path: &Path, person: &Sid) -> io::Result<File> {
    let file = opened(path, FILE_GENERIC_READ.0)?;
    let attributes = file.metadata()?.file_attributes();
    let security = Security::of(&file)?;
    if attributes & (FILE_ATTRIBUTE_DIRECTORY.0 | FILE_ATTRIBUTE_REPARSE_POINT.0) != 0 || !security.owned_by(person) || !security.holds_only(person) {
        return Err(io::Error::new(io::ErrorKind::PermissionDenied, "not a private file of this person's own"));
    }
    Ok(file)
}

/// The file at `path`, to read, only as this person's own private file: a regular file, no folder or reparse point, owned by this user, its DACL this
/// user alone. Each is looked at on the handle it is then read through, so nothing can be swapped in between.
///
/// # Errors
/// The system's, or `PermissionDenied` for anything else.
pub fn read_private(path: &Path) -> io::Result<File> {
    read_private_as(path, &Sid::own()?)
}

/// Renames `fresh` over `path`, a few times over for a moment's hold of either by a scanner.
///
/// # Errors
/// The system's.
pub fn replace(fresh: &Path, path: &Path) -> io::Result<()> {
    let busy = [ERROR_ACCESS_DENIED.0, ERROR_SHARING_VIOLATION.0];
    let mut tries = REPLACE_TRIES;
    loop {
        match fs::rename(fresh, path) {
            Err(error) if tries > 1 && error.raw_os_error().is_some_and(|code| busy.contains(&code.cast_unsigned())) => {
                tries -= 1;
                std::thread::sleep(REPLACE_WAIT);
            }
            done => return done,
        }
    }
}

/// An exclusive lock, held until this is dropped. Closing the handle lets it go, and so does the process's end, however it ends.
#[derive(Debug)]
pub struct Lock {
    held: File,
}

impl Lock {
    /// A second handle on the locked file, to look at from elsewhere. It holds no lock of its own: dropping this `Lock` still lets go.
    ///
    /// # Errors
    /// The system's.
    pub fn handle(&self) -> io::Result<File> {
        self.held.try_clone()
    }
}

impl Drop for Lock {
    /// At once: a handle's close leaves the system to let its locks go when it has the time, and whoever waits for this one should wait for nothing else.
    fn drop(&mut self) {
        let mut overlapped = OVERLAPPED::default();
        // SAFETY: the range this value's own handle locked, and that handle, synchronous, so the call doesn't keep `overlapped`.
        let _ = unsafe { UnlockFileEx(HANDLE(self.held.as_raw_handle()), None, u32::MAX, u32::MAX, &raw mut overlapped) };
    }
}

/// The file a lock is taken on, of this user's alone, never through a link.
fn lock_file(path: &Path) -> io::Result<File> {
    kept(made(path, FILE_GENERIC_READ.0 | FILE_GENERIC_WRITE.0, OPEN_ALWAYS)?)
}

/// Takes the lock on the file at `path`, of this user's alone, never through a link, with no wait: `None` when another holds it or it can't be taken.
pub fn lock(path: &Path) -> Option<Lock> {
    let file = lock_file(path).ok()?;
    let mut overlapped = OVERLAPPED::default();
    // SAFETY: the handle this function just opened, synchronous, so with `LOCKFILE_FAIL_IMMEDIATELY` the call answers before it returns and doesn't
    // keep `overlapped`; the whole file's range. A second handle is refused even in this process.
    unsafe { LockFileEx(HANDLE(file.as_raw_handle()), LOCKFILE_EXCLUSIVE_LOCK | LOCKFILE_FAIL_IMMEDIATELY, None, u32::MAX, u32::MAX, &raw mut overlapped) }
        .ok()?;
    Some(Lock { held: file })
}

/// Waits for the lock on the file at `path`, of this user's alone, never through a link, on a handle of its own: another handle, in this process or another,
/// holds it until that one lets it go.
///
/// # Errors
/// The system's, or `PermissionDenied` for a reparse point or someone else's file.
pub fn wait_for_lock(path: &Path) -> io::Result<Lock> {
    let file = lock_file(path)?;
    let mut overlapped = OVERLAPPED::default();
    // SAFETY: the handle this function just opened, synchronous, so the call returns only once it holds the lock, or failed, and doesn't keep `overlapped`; the
    // whole file's range. A byte-range lock belongs to the handle, so a second handle waits even in this process.
    unsafe { LockFileEx(HANDLE(file.as_raw_handle()), LOCKFILE_EXCLUSIVE_LOCK, None, u32::MAX, u32::MAX, &raw mut overlapped) }
        .map_err(|error| os_error(&error))?;
    Ok(Lock { held: file })
}

/// This user's SID as text, for a kernel object's name to say whose it is.
///
/// # Errors
/// The system's.
pub fn own_sid() -> io::Result<String> {
    Sid::own()?.text()
}

/// This user's account as `DOMAIN\name`, as a Scheduled Task's logon trigger names one.
///
/// # Errors
/// The system's.
pub fn own_account() -> io::Result<String> {
    let sid = Sid::own()?;
    let (mut name_length, mut domain_length) = (0_u32, 0_u32);
    let mut kind = windows::Win32::Security::SID_NAME_USE::default();
    // SAFETY: a live SID; this first call only asks how long the answers are, with no buffers, and is expected to fail.
    let _ = unsafe { LookupAccountSidW(PCWSTR::null(), sid.pointer(), None, &raw mut name_length, None, &raw mut domain_length, &raw mut kind) };
    let (mut name, mut domain) = (vec![0_u16; name_length as usize], vec![0_u16; domain_length as usize]);
    // SAFETY: a live SID and two buffers of the lengths the call is told.
    unsafe {
        LookupAccountSidW(
            PCWSTR::null(),
            sid.pointer(),
            Some(PWSTR(name.as_mut_ptr())),
            &raw mut name_length,
            Some(PWSTR(domain.as_mut_ptr())),
            &raw mut domain_length,
            &raw mut kind,
        )
    }
    .map_err(|error| os_error(&error))?;
    // Now the lengths leave out the NUL each answer ends with.
    let text = |units: &[u16], length: u32| String::from_utf16_lossy(units.get(..length as usize).unwrap_or_default());
    Ok(format!("{}\\{}", text(&domain, domain_length), text(&name, name_length)))
}

/// The auto-reset event called `name`, not set if it is made now, reachable by this user alone: this user its owner and the only one in a protected DACL. It
/// has no parent to inherit from, so without that DACL it would take the token's default, which lets in more than this user. A name is free for anyone in the
/// session to take first, so one already there is taken only if it holds the same, and refused otherwise.
///
/// # Errors
/// The system's, or `PermissionDenied` for an event someone else can reach.
pub fn own_event(name: &str) -> io::Result<OwnedHandle> {
    let person = Sid::own()?;
    let sid = person.text()?;
    let wanted = Descriptor::of(&format!("O:{sid}D:P(A;;GA;;;{sid})"))?;
    let attributes = wanted.attributes();
    // SAFETY: security attributes and a name alive for the call, whose descriptor the system copies. The last error is read at once, with nothing called in
    // between: an event that already exists is opened, and only the last error says so.
    let (event, already) = unsafe {
        let event = CreateEventW(Some(&raw const attributes), false, false, &HSTRING::from(name));
        (event, GetLastError() == ERROR_ALREADY_EXISTS)
    };
    let event = event.map_err(|error| os_error(&error))?;
    // SAFETY: the handle CreateEventW just gave, which nothing else owns.
    let event = unsafe { OwnedHandle::from_raw_handle(event.0) };
    if already {
        let found = Security::of_object(HANDLE(event.as_raw_handle()), SE_KERNEL_OBJECT)?;
        if !found.owned_by(&person) || !found.holds_only(&person) {
            return Err(io::Error::new(io::ErrorKind::PermissionDenied, "an event someone else can reach"));
        }
    }
    Ok(event)
}

#[cfg(test)]
pub(super) mod tests {
    use std::fs;
    use std::os::windows::io::{AsRawHandle as _, FromRawHandle as _, OwnedHandle};
    use std::path::Path;
    use std::process::Command;

    use windows::Win32::Foundation::{ERROR_SUCCESS, HANDLE};
    use windows::Win32::Security::Authorization::{SE_FILE_OBJECT, SE_KERNEL_OBJECT, SetSecurityInfo};
    use windows::Win32::Security::{DACL_SECURITY_INFORMATION, UNPROTECTED_DACL_SECURITY_INFORMATION};
    use windows::Win32::Storage::FileSystem::{READ_CONTROL, WRITE_DAC};
    use windows::Win32::System::Threading::CreateEventW;
    use windows::core::HSTRING;

    use super::{Descriptor, Found, Security, Sid, folder, look, look_as, new_file, opened, own_account, own_event, own_sid, read_private, read_private_as};
    use crate::hands::testing::TempDir;
    use crate::home::Places;

    /// A name no other test or run has, in this session.
    fn event_name(what: &str) -> String {
        format!("Local\\example.private-{what}.{}", std::process::id())
    }

    #[test]
    fn an_event_made_is_this_users_alone_and_one_of_theirs_is_opened_again() {
        let name = event_name("own");
        let event = own_event(&name).expect("made");
        let own = Sid::own().expect("this process's user");
        let security = Security::of_object(HANDLE(event.as_raw_handle()), SE_KERNEL_OBJECT).expect("its security");
        assert!(security.owned_by(&own));
        assert!(security.holds_only(&own), "nobody else, the system and administrators included");
        assert!(security.protected());
        let again = own_event(&name).expect("the same one, while it stands");
        drop((event, again));
        own_event(&name).expect("and made anew once its last handle went");
    }

    #[test]
    fn an_event_someone_else_can_reach_is_refused() {
        let name = event_name("open");
        let open = Descriptor::of("D:(A;;GA;;;WD)").expect("everyone in");
        let attributes = open.attributes();
        // SAFETY: security attributes and a name alive for the call; the handle is closed by the `OwnedHandle`.
        let _theirs = unsafe {
            OwnedHandle::from_raw_handle(CreateEventW(Some(&raw const attributes), false, false, &HSTRING::from(name.as_str())).expect("an event").0)
        };
        assert_eq!(own_event(&name).map(|_| ()).map_err(|error| error.kind()), Err(std::io::ErrorKind::PermissionDenied));
    }

    /// What a Scheduled Task's logon trigger names: the account's own name after its domain or computer, whatever those are called.
    #[test]
    fn this_users_account_is_their_name_after_its_domain() {
        let account = own_account().expect("the account");
        let (domain, name) = account.split_once('\\').expect("a domain, a backslash and a name");
        assert!(!domain.is_empty() && !name.is_empty() && !name.contains('\\'), "{account}");
        assert!(!account.contains('\0'), "the buffers' NULs are left out");
    }

    #[test]
    fn this_users_sid_names_them() {
        assert_eq!(own_sid().expect("its text"), Sid::own().expect("this process's user").text().expect("as text"));
    }

    /// LocalSystem, S-1-5-18, as its bytes in four-byte words: revision 1 with one sub-authority, authority 5, sub-authority 18.
    fn system() -> Sid {
        Sid(vec![0x0000_0101, 0x0500_0000, 18])
    }

    /// Gives `path` a DACL that lets everyone in (`WD`) and takes the protection off, as a person's `icacls` might.
    pub(in crate::home::private) fn opened_up(path: &Path) {
        let file = opened(path, READ_CONTROL.0 | WRITE_DAC.0).expect("open");
        let open = Descriptor::of("D:(A;OICI;FA;;;WD)").expect("a DACL");
        let dacl = open.dacl().expect("its DACL");
        let information = DACL_SECURITY_INFORMATION | UNPROTECTED_DACL_SECURITY_INFORMATION;
        let handle = HANDLE(std::os::windows::io::AsRawHandle::as_raw_handle(&file));
        // SAFETY: an open handle with WRITE_DAC and a DACL alive for the call; only the DACL changes.
        let set = unsafe { SetSecurityInfo(handle, SE_FILE_OBJECT, information, None, None, Some(dacl.cast_const()), None) };
        assert_eq!(set, ERROR_SUCCESS);
    }

    pub(in crate::home::private) fn look_as_someone_else(path: &Path) -> Found {
        look_as(path, &system()).expect("there")
    }

    /// A junction at `link` to the folder `target`: no privilege needed, unlike a symbolic link.
    fn junction(target: &Path, link: &Path) {
        let made = Command::new("cmd").arg("/C").arg("mklink").arg("/J").arg(link).arg(target).output().expect("cmd runs");
        assert!(made.status.success(), "{}", String::from_utf8_lossy(&made.stderr));
    }

    #[test]
    fn this_processes_user_is_a_sid_sddl_can_name_and_not_system_unless_it_is() {
        let own = Sid::own().expect("this process's user");
        assert!(own.text().expect("as text").starts_with("S-1-"));
        assert_eq!(system().text().expect("as text"), "S-1-5-18");
        assert!(own.is(own.pointer()));
        assert_eq!(own.is(system().pointer()), own == system());
    }

    #[test]
    fn a_new_files_dacl_holds_this_user_alone_with_inheritance_off() {
        let dir = TempDir::new("private-dacl");
        let path = dir.path().join("record.json");
        new_file(&path).expect("made");
        let own = Sid::own().expect("this process's user");
        let security = Security::of(&opened(&path, READ_CONTROL.0).expect("open")).expect("its security");
        let aces = security.aces().expect("a DACL");
        assert_eq!(aces.len(), 1, "the user's ACE and no inherited one");
        assert!(aces[0].allowed && own.is(aces[0].sid) && aces[0].flags == 0);
        assert!(security.owned_by(&own));
        assert!(security.protected(), "and nothing the folder above hands down later reaches it");
        assert!(!security.holds_only(&system()), "someone else isn't in it");
    }

    #[test]
    fn a_folder_hands_its_dacl_down_and_is_protected_from_the_folder_above() {
        let dir = TempDir::new("private-down");
        let home = dir.path().join("home");
        folder(&home).expect("made");
        let own = Sid::own().expect("this process's user");
        let security = Security::of(&opened(&home, READ_CONTROL.0).expect("open")).expect("its security");
        assert!(security.is_private_folder(&own));
        let aces = security.aces().expect("a DACL");
        assert_eq!(aces.len(), 1, "nothing of the folder above");
        // Made by a program that sets no DACL, as workerd makes its files, and still this user's alone.
        let inside = home.join("do");
        fs::create_dir(&inside).expect("a folder inside");
        fs::write(inside.join("object.sqlite"), b"x").expect("a file inside");
        assert!(look(&inside.join("object.sqlite")).expect("there").private);
        assert!(look(&inside).expect("there").private);
    }

    #[test]
    fn a_folder_opened_up_is_closed_again_for_what_is_inside_it_too() {
        let dir = TempDir::new("private-closed");
        let home = dir.path().join("home");
        folder(&home).expect("made");
        fs::write(home.join("inside"), b"x").expect("a file");
        opened_up(&home);
        assert!(!look(&home.join("inside")).expect("there").private, "open through what it inherits");
        folder(&home).expect("checked");
        let own = Sid::own().expect("this process's user");
        assert!(Security::of(&opened(&home, READ_CONTROL.0).expect("open")).expect("its security").is_private_folder(&own));
        assert!(look(&home.join("inside")).expect("there").private, "and what is inside goes with it");
    }

    #[test]
    fn a_junction_is_refused_as_a_folder_and_nothing_is_made_through_it() {
        let dir = TempDir::new("private-junction");
        let (target, link) = (dir.path().join("elsewhere"), dir.path().join("home"));
        fs::create_dir(&target).expect("a folder");
        junction(&target, &link);
        assert_eq!(folder(&link).map_err(|error| error.kind()), Err(std::io::ErrorKind::PermissionDenied), "a link in the home's place is never followed");
        let found = look(&link).expect("the junction itself");
        assert!(!found.file, "{found:?}");
        assert!(fs::read_dir(&target).expect("the folder").next().is_none());
    }

    #[test]
    fn a_file_is_read_as_private_only_when_it_is_this_persons_own_plain_file_that_nobody_else_can_reach() {
        use std::io::{ErrorKind, Read as _, Write as _};
        let dir = TempDir::new("private-read");
        let path = dir.path().join("local.json");
        new_file(&path).expect("made").write_all(b"door").expect("written");
        let mut text = String::new();
        read_private(&path).expect("this person's own").read_to_string(&mut text).expect("read");
        assert_eq!(text, "door");
        let refused = |read: std::io::Result<fs::File>| read.map(|_| ()).map_err(|error| error.kind());
        assert_eq!(refused(read_private_as(&path, &system())), Err(ErrorKind::PermissionDenied), "someone else's");
        opened_up(&path);
        assert_eq!(refused(read_private(&path)), Err(ErrorKind::PermissionDenied), "a DACL that lets others in");
        let home = dir.path().join("home");
        folder(&home).expect("made");
        assert_eq!(refused(read_private(&home)), Err(ErrorKind::PermissionDenied), "a folder");
        let (target, link) = (dir.path().join("elsewhere"), dir.path().join("linked"));
        fs::create_dir(&target).expect("a folder");
        junction(&target, &link);
        assert_eq!(refused(read_private(&link)), Err(ErrorKind::PermissionDenied), "a link, never followed");
        assert_eq!(refused(read_private(&dir.path().join("missing.json"))), Err(ErrorKind::NotFound));
    }

    #[test]
    fn a_folder_someone_else_owns_is_refused_and_left_as_it_is() {
        let dir = TempDir::new("private-theirs");
        let home = dir.path().join("home");
        folder(&home).expect("made");
        opened_up(&home);
        // The same folder, as the person it doesn't belong to would find it.
        assert_eq!(super::folder_of(&home, &system()).map_err(|error| error.kind()), Err(std::io::ErrorKind::PermissionDenied));
        assert!(!look(&home).expect("there").private, "its DACL wasn't touched");
    }

    #[test]
    fn a_homes_folders_each_get_a_dacl_of_their_own() {
        let dir = TempDir::new("private-places");
        let places = Places::under(dir.path());
        places.make().expect("made");
        let own = Sid::own().expect("this process's user");
        for place in [places.root().to_path_buf(), places.objects(), places.blobs(), places.logs(), places.runtime(), places.temp()] {
            let security = Security::of(&opened(&place, READ_CONTROL.0).expect("open")).expect("its security");
            assert!(security.is_private_folder(&own), "{}", place.display());
        }
    }
}
