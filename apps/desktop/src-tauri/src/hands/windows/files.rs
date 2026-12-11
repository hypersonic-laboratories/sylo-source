//! Files and folders on a PC as the host's file ops read them: a place held open for its facts alone, where it really is, which file it is and
//! what it is. A place is named by its canonical text (`pc_paths`) and asked for by its extended-length path, so no name is read another way, and
//! where it is comes from the open handle, so another letter case, a short 8.3 name or a link leads to the one name the disk holds. `Local` is
//! that disk as `pc_files` walks it; beside it, the user folder (`home`), where the system keeps its Desktop, Documents and Downloads
//! (`name_folders`) and the folders never moved or trashed (`kept_folders`), and the Sylo folder made in it (`new_sylo_folder`) and taken away
//! while still empty (`unmake_sylo_folder`). What a files op changes is changed through held places alone: a name made or brought into a folder
//! relative to its handle, and nothing deleted but what the same op made (`discard`), the Recycle Bin being the system's own.
//!
//! Every call below is the `windows` crate's binding of the Win32 or NT function of that name, with the arguments its declaration takes.

#![allow(unsafe_code)]

use std::ffi::c_void;
use std::fs::File;
use std::io::{self, Read as _, Seek as _, SeekFrom, Write as _};
use std::mem::offset_of;
use std::os::windows::fs::FileExt as _;
use std::os::windows::io::{AsRawHandle as _, FromRawHandle as _, OwnedHandle};
use std::thread;
use std::time::Duration;

use sylo_host_core::pc_files::{self, Facts, Held as _, Identity, New, Open, Record, Replace};
use sylo_host_core::pc_paths;
use windows::Wdk::Foundation::OBJECT_ATTRIBUTES;
use windows::Wdk::Storage::FileSystem::{
    FILE_CREATE, FILE_DIRECTORY_FILE, FILE_INFORMATION_CLASS, FILE_NON_DIRECTORY_FILE, FILE_OPEN_REPARSE_POINT, FILE_RENAME_INFORMATION,
    FILE_RENAME_POSIX_SEMANTICS, FILE_RENAME_REPLACE_IF_EXISTS, FILE_SYNCHRONOUS_IO_NONALERT, FileRenameInformation, FileRenameInformationEx,
    NTCREATEFILE_CREATE_OPTIONS, NtCreateFile, NtSetInformationFile,
};
use windows::Win32::Foundation::{
    ERROR_ALREADY_EXISTS, ERROR_FILE_EXISTS, ERROR_INVALID_FUNCTION, ERROR_INVALID_PARAMETER, ERROR_NO_MORE_FILES, ERROR_NOT_SAME_DEVICE, ERROR_NOT_SUPPORTED,
    ERROR_SHARING_VIOLATION, FILETIME, HANDLE, NTSTATUS, OBJ_CASE_INSENSITIVE, RtlNtStatusToDosError, STATUS_FILE_IS_A_DIRECTORY, UNICODE_STRING, WIN32_ERROR,
};
use windows::Win32::Security::TOKEN_QUERY;
use windows::Win32::Storage::FileSystem::{
    BY_HANDLE_FILE_INFORMATION, CreateDirectoryW, CreateFileW, DELETE, FILE_ACCESS_RIGHTS, FILE_ADD_FILE, FILE_ADD_SUBDIRECTORY, FILE_ATTRIBUTE_DIRECTORY,
    FILE_ATTRIBUTE_HIDDEN, FILE_ATTRIBUTE_NORMAL, FILE_ATTRIBUTE_OFFLINE, FILE_ATTRIBUTE_READONLY, FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS,
    FILE_ATTRIBUTE_RECALL_ON_OPEN, FILE_ATTRIBUTE_REPARSE_POINT, FILE_ATTRIBUTE_SYSTEM, FILE_ATTRIBUTE_TAG_INFO, FILE_FLAG_BACKUP_SEMANTICS,
    FILE_FLAG_OPEN_NO_RECALL, FILE_FLAG_OPEN_REPARSE_POINT, FILE_FLAGS_AND_ATTRIBUTES, FILE_FULL_DIR_INFO, FILE_GENERIC_READ, FILE_ID_INFO,
    FILE_LIST_DIRECTORY, FILE_NAME_NORMALIZED, FILE_READ_ATTRIBUTES, FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE, FILE_TRAVERSE, FILE_WRITE_DATA,
    FileAttributeTagInfo, FileFullDirectoryInfo, FileIdInfo, GETFINALPATHNAMEBYHANDLE_FLAGS, GetFileInformationByHandle, GetFileInformationByHandleEx,
    GetFinalPathNameByHandleW, OPEN_EXISTING, SYNCHRONIZE, SetFileInformationByHandle, VOLUME_NAME_DOS,
};
use windows::Win32::System::Com::CoTaskMemFree;
use windows::Win32::System::IO::{DeviceIoControl, IO_STATUS_BLOCK};
use windows::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};
use windows::Win32::UI::Shell::{
    FOLDERID_Desktop, FOLDERID_Documents, FOLDERID_Downloads, FOLDERID_Music, FOLDERID_Pictures, FOLDERID_Videos, GetUserProfileDirectoryW,
    KF_FLAG_DONT_VERIFY, SHGetKnownFolderPath,
};
use windows::core::{GUID, HSTRING, PWSTR};

/// The longest path Win32 answers, in UTF-16 units, the NUL after it included.
const LONGEST_PATH: usize = 32_768;
/// FILETIME counts 100-nanosecond ticks from 1601; the Unix epoch is this many seconds after that.
const TICKS_PER_SECOND: u64 = 10_000_000;
const EPOCH_AFTER_1601: u64 = 11_644_473_600;
/// The bit Windows sets in the tag of a reparse point that stands for another place: a symbolic link, a junction, a mount point.
const NAME_SURROGATE: u32 = 0x2000_0000;
/// The control code that reads a reparse point's data (winioctl.h), defined here as the crate's `Win32_System_Ioctl` isn't built.
const FSCTL_GET_REPARSE_POINT: u32 = 0x0009_00A8;
/// The most a reparse point's data holds (`MAXIMUM_REPARSE_DATA_BUFFER_SIZE`).
const REPARSE_DATA: usize = 16 * 1024;
/// The tags of a junction or mount point and of a symbolic link, the two links whose target Windows names as a path.
const MOUNT_POINT: u32 = 0xA000_0003;
const SYMLINK: u32 = 0xA000_000C;
/// How many bytes of a folder's entries one read of its listing takes.
const LISTING: usize = 64 * 1024;
/// A place opened as `pc_files` opens one: never following a link in its last name, a folder too.
const STAY: FILE_FLAGS_AND_ATTRIBUTES = FILE_FLAGS_AND_ATTRIBUTES(FILE_FLAG_BACKUP_SEMANTICS.0 | FILE_FLAG_OPEN_REPARSE_POINT.0);
/// The attributes of a file whose bytes are not all on this disk: opening or reading it would bring them down.
const AWAY: u32 = FILE_ATTRIBUTE_OFFLINE.0 | FILE_ATTRIBUTE_RECALL_ON_OPEN.0 | FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS.0;
/// How many more times a rename another program's hold refused is tried, and how long apart: a scanner holds a new file for a moment.
const RENAME_RETRIES: u32 = 3;
const RENAME_PAUSE: Duration = Duration::from_millis(50);

/// Whether a reparse point with `tag` leads to another place. A file a sync client keeps, or one the system stores compressed, is a reparse
/// point too, and is the file itself: taking it for a link would refuse every file in a synced folder.
const fn names_another_place(tag: u32) -> bool {
    tag & NAME_SURROGATE != 0
}

/// Whether a link in the last place of a path is followed when it is opened. Links before the last place are always followed.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Links {
    Follow,
    Stay,
}

/// A file or folder held open: for its facts alone (the handle has no data access, so a file kept in the cloud is not brought down by opening
/// it), a folder for its entries, or a file for its bytes, as it was opened.
#[derive(Debug)]
pub struct Held {
    file: File,
    origin: Origin,
}

/// How a place came to be held: opened as `pc_files` asks, or made by `create`, which that handle alone may write and discard.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Origin {
    Opened(Open),
    Made(New),
}

/// A failure from a call that gives an HRESULT, as the Win32 error inside it, so `io::Error::kind` reads it.
fn os_error(error: &windows::core::Error) -> io::Error {
    io::Error::from_raw_os_error(error.code().0 & 0xFFFF)
}

/// A failed NT call's status as the Win32 error it stands for, so `io::Error::kind` reads it: a name taken is `ERROR_ALREADY_EXISTS`.
fn nt_error(status: NTSTATUS) -> io::Error {
    // SAFETY: a conversion of a status code, which reads nothing else.
    let code = unsafe { RtlNtStatusToDosError(status) };
    io::Error::from_raw_os_error(code.cast_signed())
}

/// The Win32 error a failure carries, for a call that answers in those codes.
fn code_of(error: &io::Error) -> Option<WIN32_ERROR> {
    error.raw_os_error().map(|code| WIN32_ERROR(code.cast_unsigned()))
}

/// A rename's failure in the kinds `pc_files` reads, by its code: a name taken (`ERROR_FILE_EXISTS` from some file systems) and a folder on
/// another volume. Any other keeps its code.
fn of_rename(error: io::Error) -> io::Error {
    match code_of(&error) {
        Some(ERROR_ALREADY_EXISTS | ERROR_FILE_EXISTS) => io::Error::new(io::ErrorKind::AlreadyExists, error),
        Some(ERROR_NOT_SAME_DEVICE) => io::Error::new(io::ErrorKind::CrossesDevices, error),
        _ => error,
    }
}

/// Whether a call of an extended information class failed for the class alone: a file system without it (FAT, an older NTFS) answers one of
/// these, which the standard library reads the same way, and the classic class is asked instead.
fn no_such_class(error: &io::Error) -> bool {
    matches!(code_of(error), Some(ERROR_INVALID_PARAMETER | ERROR_NOT_SUPPORTED | ERROR_INVALID_FUNCTION))
}

/// Whether `name` may be made or given by an NT call, which takes a name as written with none of Win32's rules: what `segment_ok` refuses
/// would reach another name, a device or a data stream, and a `\` would make a path of it.
fn nameable(name: &str) -> bool {
    !name.contains('\\') && pc_paths::segment_ok(name)
}

/// Opens the place `canonical` names as `pc_files` asks, never following a link in its last name and sharing it with every other opener, so
/// reading never keeps another app from a file: for its facts alone, a folder for its entries, a file for its bytes, a folder to make names in
/// or bring them into, or an item to move. None of them recalls a file's bytes from the cloud, as a file can take the place of a folder at any
/// time, and on a file `FILE_LIST_DIRECTORY` is read access and `FILE_ADD_FILE` and `FILE_ADD_SUBDIRECTORY` are write and append access.
///
/// # Errors
/// `InvalidInput` for a path that is not canonical, or the system's (`NotFound` for a place, or a folder on the way, that is not there; a
/// sharing violation for an item to move that another program holds open without sharing its deletion).
pub fn open_as(canonical: &str, how: Open) -> io::Result<Held> {
    let access = match how {
        Open::Facts => FILE_READ_ATTRIBUTES,
        Open::Contents => FILE_ACCESS_RIGHTS(FILE_LIST_DIRECTORY.0 | FILE_READ_ATTRIBUTES.0),
        Open::Data => FILE_GENERIC_READ,
        Open::Into => FILE_ACCESS_RIGHTS(FILE_ADD_FILE.0 | FILE_ADD_SUBDIRECTORY.0 | FILE_TRAVERSE.0 | FILE_READ_ATTRIBUTES.0 | SYNCHRONIZE.0),
        // A rename is a change of the item's name entry, which takes `DELETE` on the item itself.
        Open::Move => FILE_ACCESS_RIGHTS(DELETE.0 | FILE_READ_ATTRIBUTES.0 | SYNCHRONIZE.0),
    };
    Held::open_with(canonical, access, FILE_FLAGS_AND_ATTRIBUTES(STAY.0 | FILE_FLAG_OPEN_NO_RECALL.0), how)
}

impl Held {
    /// Opens the place `canonical` names for its facts alone, sharing it with every other opener, a folder too.
    ///
    /// # Errors
    /// `InvalidInput` for a path that is not canonical, or the system's (`NotFound` for a place that is not there).
    pub fn open(canonical: &str, links: Links) -> io::Result<Self> {
        let flags = match links {
            Links::Follow => FILE_FLAG_BACKUP_SEMANTICS,
            Links::Stay => STAY,
        };
        Self::open_with(canonical, FILE_READ_ATTRIBUTES, flags, Open::Facts)
    }

    fn open_with(canonical: &str, access: FILE_ACCESS_RIGHTS, flags: FILE_FLAGS_AND_ATTRIBUTES, how: Open) -> io::Result<Self> {
        let path = pc_paths::on_disk(canonical).ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "not a canonical path"))?;
        // SAFETY: a wide path alive for the call, which holds no NUL (a canonical path has no control character); no security attributes and no
        // template.
        let handle =
            unsafe { CreateFileW(&HSTRING::from(path), access.0, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, None, OPEN_EXISTING, flags, None) }
                .map_err(|error| os_error(&error))?;
        // SAFETY: the handle CreateFileW just gave, which nothing else owns; the `File` closes it.
        Ok(Self { file: unsafe { File::from_raw_handle(handle.0) }, origin: Origin::Opened(how) })
    }

    fn handle(&self) -> HANDLE {
        HANDLE(self.file.as_raw_handle())
    }

    // Deletes the held place through its handle, which holds `DELETE`: at once, with POSIX semantics, where the file system has them, else as
    // the last handle on it closes. The system refuses a folder that holds anything. The one deletion here: only `discard` and
    // `unmake_sylo_folder` call it, which a test reads the source for.
    fn dispose(&self) -> io::Result<()> {
        use windows::Win32::Storage::FileSystem::{
            FILE_DISPOSITION_FLAG_DELETE, FILE_DISPOSITION_FLAG_POSIX_SEMANTICS, FILE_DISPOSITION_INFO, FILE_DISPOSITION_INFO_EX,
            FILE_DISPOSITION_INFO_EX_FLAGS, FileDispositionInfo, FileDispositionInfoEx,
        };

        let posix =
            FILE_DISPOSITION_INFO_EX { Flags: FILE_DISPOSITION_INFO_EX_FLAGS(FILE_DISPOSITION_FLAG_DELETE.0 | FILE_DISPOSITION_FLAG_POSIX_SEMANTICS.0) };
        let size = size_of::<FILE_DISPOSITION_INFO_EX>() as u32;
        // SAFETY: an open handle and the structure this class reads, of the size the call is told.
        let disposed = unsafe { SetFileInformationByHandle(self.handle(), FileDispositionInfoEx, (&raw const posix).cast::<c_void>(), size) };
        match disposed.map_err(|error| os_error(&error)) {
            Err(error) if no_such_class(&error) => {
                let classic = FILE_DISPOSITION_INFO { DeleteFile: true };
                let size = size_of::<FILE_DISPOSITION_INFO>() as u32;
                // SAFETY: an open handle and the structure this class reads, of the size the call is told.
                unsafe { SetFileInformationByHandle(self.handle(), FileDispositionInfo, (&raw const classic).cast::<c_void>(), size) }
                    .map_err(|error| os_error(&error))
            }
            other => other,
        }
    }

    // One try of NT's rename of the held item to `name` in the folder `into` holds, by `class` with `flags`. Not `SetFileInformationByHandle`'s
    // `FileRenameInfo`, the same structure: it refuses a root beside a bare name (`ERROR_INVALID_PARAMETER`), and a whole path is resolved again.
    fn renamed(&self, class: FILE_INFORMATION_CLASS, into: &Self, name: &str, flags: u32) -> io::Result<()> {
        let (information, size) = rename_information(into.handle(), name, flags);
        let mut status = IO_STATUS_BLOCK::default();
        // SAFETY: an open handle, room for the I/O status, and a buffer aligned for the structure the class reads, of the size the call is
        // told, which holds the name and its NUL; the folder's handle in it is open for the call.
        let renamed = unsafe { NtSetInformationFile(self.handle(), &raw mut status, information.as_ptr().cast::<c_void>(), size, class) };
        if renamed.is_err() {
            return Err(nt_error(renamed));
        }
        Ok(())
    }

    // The tag of the held place's reparse point, which says what kind it is.
    fn reparse_tag(&self) -> io::Result<u32> {
        let mut tag = FILE_ATTRIBUTE_TAG_INFO::default();
        // SAFETY: an open handle with FILE_READ_ATTRIBUTES and room for the structure this class writes, of the size the call is told.
        unsafe {
            GetFileInformationByHandleEx(self.handle(), FileAttributeTagInfo, (&raw mut tag).cast::<c_void>(), size_of::<FILE_ATTRIBUTE_TAG_INFO>() as u32)
        }
        .map_err(|error| os_error(&error))?;
        Ok(tag.ReparseTag)
    }

    fn information(&self) -> io::Result<BY_HANDLE_FILE_INFORMATION> {
        let mut information = BY_HANDLE_FILE_INFORMATION::default();
        // SAFETY: an open handle with FILE_READ_ATTRIBUTES and a place for the structure it fills.
        unsafe { GetFileInformationByHandle(self.handle(), &raw mut information) }.map_err(|error| os_error(&error))?;
        Ok(information)
    }
}

impl pc_files::Held for Held {
    /// Where the held place is, by the names the disk holds: its letter case, its long names, with every link on the way followed.
    ///
    /// # Errors
    /// The system's, or `Unsupported` for a place on no drive letter (a network share, a volume mounted nowhere) or a name `pc_paths` refuses.
    fn canonical(&self) -> io::Result<String> {
        let flags = GETFINALPATHNAMEBYHANDLE_FLAGS(FILE_NAME_NORMALIZED.0 | VOLUME_NAME_DOS.0);
        let mut buffer = vec![0_u16; 512];
        loop {
            // SAFETY: an open handle and a buffer the call is told the length of, which it writes no further than.
            let length = unsafe { GetFinalPathNameByHandleW(self.handle(), &mut buffer, flags) } as usize;
            if length == 0 {
                return Err(io::Error::last_os_error());
            }
            // Too small, the answer is the length needed with its NUL; otherwise the length written without it.
            if length >= buffer.len() {
                if length > LONGEST_PATH || buffer.len() >= LONGEST_PATH {
                    return Err(io::Error::other("a path longer than Win32 answers"));
                }
                buffer.resize(length, 0);
                continue;
            }
            let answer = String::from_utf16(buffer.get(..length).unwrap_or_default()).map_err(|_| unsupported("a name that isn't Unicode"))?;
            return pc_paths::of_final(&answer).ok_or_else(|| unsupported("a place on no drive letter"));
        }
    }

    /// Which file the held place is. The 128-bit ID where the file system gives one (ReFS's do not fit in 64 bits), else the volume serial and
    /// the 64-bit index; a volume answers one way always, so two names of a file compare equal either way.
    ///
    /// # Errors
    /// The system's.
    fn identity(&self) -> io::Result<Identity> {
        let mut id = FILE_ID_INFO::default();
        // SAFETY: an open handle with FILE_READ_ATTRIBUTES and room for the structure this class writes, of the size the call is told.
        let read = unsafe { GetFileInformationByHandleEx(self.handle(), FileIdInfo, (&raw mut id).cast::<c_void>(), size_of::<FILE_ID_INFO>() as u32) };
        if read.is_ok() && id.FileId.Identifier != [0; 16] {
            return Ok(Identity { volume: id.VolumeSerialNumber, file: u128::from_le_bytes(id.FileId.Identifier) });
        }
        let information = self.information()?;
        let index = (u64::from(information.nFileIndexHigh) << 32) | u64::from(information.nFileIndexLow);
        Ok(Identity { volume: u64::from(information.dwVolumeSerialNumber), file: u128::from(index) })
    }

    /// What the held place is.
    ///
    /// # Errors
    /// The system's.
    fn facts(&self) -> io::Result<Facts> {
        let information = self.information()?;
        let attributes = information.dwFileAttributes;
        Ok(Facts {
            folder: attributes & FILE_ATTRIBUTE_DIRECTORY.0 != 0,
            link: attributes & FILE_ATTRIBUTE_REPARSE_POINT.0 != 0 && names_another_place(self.reparse_tag()?),
            hidden: attributes & FILE_ATTRIBUTE_HIDDEN.0 != 0,
            system: attributes & FILE_ATTRIBUTE_SYSTEM.0 != 0,
            away: attributes & AWAY != 0,
            read_only: attributes & FILE_ATTRIBUTE_READONLY.0 != 0,
            names: information.nNumberOfLinks,
            size: (u64::from(information.nFileSizeHigh) << 32) | u64::from(information.nFileSizeLow),
            changed: unix_seconds(information.ftLastWriteTime),
            written: (u64::from(information.ftLastWriteTime.dwHighDateTime) << 32) | u64::from(information.ftLastWriteTime.dwLowDateTime),
        })
    }

    /// The target the held link's own reparse point names, read through this handle, never by its path again.
    ///
    /// # Errors
    /// The system's (a place that is no reparse point), or `Unsupported` for a reparse point that is no junction or symbolic link.
    fn leads_to(&self) -> io::Result<String> {
        let mut data = vec![0_u8; REPARSE_DATA];
        let mut written = 0_u32;
        // SAFETY: an open handle, no input, and an output buffer of the size the call is told, which it writes no further than.
        unsafe {
            DeviceIoControl(
                self.handle(),
                FSCTL_GET_REPARSE_POINT,
                None,
                0,
                Some(data.as_mut_ptr().cast::<c_void>()),
                REPARSE_DATA as u32,
                Some(&raw mut written),
                None,
            )
        }
        .map_err(|error| os_error(&error))?;
        target_of(data.get(..written as usize).unwrap_or_default())
    }

    /// The next entries of a folder held for its contents, read through this handle: no entry is opened, and each says itself whether it is
    /// a link, as a reparse point's tag comes in its record.
    ///
    /// # Errors
    /// The system's, or one for a place not held for its contents.
    fn more(&mut self) -> io::Result<Option<Vec<Record>>> {
        // Eight-byte words, as the records are aligned to them.
        let mut words = vec![0_u64; LISTING / 8];
        // SAFETY: an open handle and a buffer of the size the call is told, aligned for the records it writes.
        let read = unsafe { GetFileInformationByHandleEx(self.handle(), FileFullDirectoryInfo, words.as_mut_ptr().cast::<c_void>(), LISTING as u32) };
        match read {
            Ok(()) => {
                let bytes: Vec<u8> = words.iter().flat_map(|word| word.to_ne_bytes()).collect();
                Ok(Some(records_of(&bytes)))
            }
            Err(error) if error.code() == ERROR_NO_MORE_FILES.to_hresult() => Ok(None),
            Err(error) => Err(os_error(&error)),
        }
    }

    /// Reads the bytes of a file held for its data.
    ///
    /// # Errors
    /// The system's, or one for a place not held for its data.
    fn read(&mut self, into: &mut [u8]) -> io::Result<usize> {
        self.file.read(into)
    }

    /// Reads bytes of a file held for its data from `offset`, wherever any earlier read left off (`seek_read`, `ReadFile` with an offset).
    ///
    /// # Errors
    /// `PermissionDenied` for a place not held for its data, before the system is asked; the system's.
    fn read_at(&mut self, offset: u64, into: &mut [u8]) -> io::Result<usize> {
        if self.origin != Origin::Opened(Open::Data) {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
        self.file.seek_read(into, offset)
    }

    /// Makes `name` in the folder held to bring names in, by `NtCreateFile` relative to this handle, so a folder moved or swapped for a link
    /// since it was held still gets it: only where the disk has nothing by that name, in any letter case the folder ignores or as a short name
    /// (`FILE_CREATE` opens and overwrites nothing), never through a link at it, with the permissions the folder hands down. What it gives is
    /// held for writing, renaming and deleting, and shared for reading alone, so nothing else changes it before the op hands it over.
    ///
    /// # Errors
    /// `PermissionDenied` for a place not held to bring names in and `InvalidInput` for a name refused, both before the system is asked;
    /// `AlreadyExists` for a name taken; the system's otherwise.
    fn create(&self, name: &str, new: New) -> io::Result<Self> {
        if self.origin != Origin::Opened(Open::Into) {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
        if !nameable(name) {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        let (data, kind) = match new {
            New::File => (FILE_WRITE_DATA.0, FILE_NON_DIRECTORY_FILE),
            New::Folder => (0, FILE_DIRECTORY_FILE),
        };
        let access = FILE_ACCESS_RIGHTS(data | DELETE.0 | FILE_READ_ATTRIBUTES.0 | SYNCHRONIZE.0);
        // Synchronous, as the standard library's writes through the handle expect.
        let options = NTCREATEFILE_CREATE_OPTIONS(kind.0 | FILE_OPEN_REPARSE_POINT.0 | FILE_SYNCHRONOUS_IO_NONALERT.0);
        let mut units: Vec<u16> = name.encode_utf16().collect();
        // At most 255 units, so 510 bytes, as `segment_ok` allows.
        let bytes = u16::try_from(units.len() * 2).map_err(|_| io::Error::from(io::ErrorKind::InvalidInput))?;
        let text = UNICODE_STRING { Length: bytes, MaximumLength: bytes, Buffer: PWSTR(units.as_mut_ptr()) };
        let attributes = OBJECT_ATTRIBUTES {
            Length: size_of::<OBJECT_ATTRIBUTES>() as u32,
            RootDirectory: self.handle(),
            ObjectName: &raw const text,
            Attributes: OBJ_CASE_INSENSITIVE,
            ..OBJECT_ATTRIBUTES::default()
        };
        let (mut handle, mut status) = (HANDLE::default(), IO_STATUS_BLOCK::default());
        // SAFETY: room for the handle and the I/O status, and attributes naming this open folder and a counted name, which with `units` lives
        // through the call; no security descriptor (the folder's are inherited), no allocation size and no extended attributes.
        let created = unsafe {
            NtCreateFile(
                &raw mut handle,
                access,
                &raw const attributes,
                &raw mut status,
                None,
                FILE_ATTRIBUTE_NORMAL,
                FILE_SHARE_READ,
                FILE_CREATE,
                options,
                None,
                0,
            )
        };
        // A file asked for where a folder has the name is that status, not a collision: with `FILE_CREATE` it means only that, a name taken.
        if created == STATUS_FILE_IS_A_DIRECTORY {
            return Err(io::Error::new(io::ErrorKind::AlreadyExists, nt_error(created)));
        }
        if created.is_err() {
            return Err(nt_error(created));
        }
        // SAFETY: the handle NtCreateFile just gave, which nothing else owns; the `File` closes it.
        Ok(Self { file: unsafe { File::from_raw_handle(handle.0) }, origin: Origin::Made(new) })
    }

    /// Sets the bytes of a file `create` made through this handle to `bytes`: written whole from its start (the standard library's `write_all`,
    /// `WriteFile`'s own call under it), cut to their length, then flushed to the disk (`sync_all`, `FlushFileBuffers`) before it is renamed.
    ///
    /// # Errors
    /// `PermissionDenied` for a place opened any other way and `IsADirectory` for a folder made, both before the system is asked; the system's.
    fn write(&mut self, bytes: &[u8]) -> io::Result<()> {
        match self.origin {
            Origin::Made(New::File) => {}
            Origin::Made(New::Folder) => return Err(io::ErrorKind::IsADirectory.into()),
            Origin::Opened(_) => return Err(io::ErrorKind::PermissionDenied.into()),
        }
        self.file.seek(SeekFrom::Start(0))?;
        self.file.write_all(bytes)?;
        self.file.set_len(bytes.len() as u64)?;
        self.file.sync_all()
    }

    /// Gives what this handle holds the bare `name` in the folder `into` holds, by NT's rename with that folder's handle as its root, so
    /// neither is found by its path again: what has the name already is taken the place of only for `Replace::File`, and then the system
    /// refuses a folder or a file marked read-only. A file another program holds open sharing its deletion is replaced as on a Mac (POSIX
    /// semantics, where the file system has them), and one it holds without is a sharing violation, tried again briefly.
    ///
    /// # Errors
    /// `PermissionDenied` for an item not held to move or made, or a folder not held to bring names in, and `InvalidInput` for a name refused,
    /// both before the system is asked; `AlreadyExists` for a name taken, `CrossesDevices` for another volume; the system's otherwise.
    fn rename(&self, into: &Self, name: &str, replace: Replace) -> io::Result<()> {
        if !matches!(self.origin, Origin::Opened(Open::Move) | Origin::Made(_)) || into.origin != Origin::Opened(Open::Into) {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
        if !nameable(name) {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        let mut retries = 0;
        loop {
            let renamed = match replace {
                // The classic class, which takes the item's own name in another case for the item; POSIX semantics take it for a name taken.
                Replace::Never => self.renamed(FileRenameInformation, into, name, 0),
                Replace::File => match self.renamed(FileRenameInformationEx, into, name, FILE_RENAME_REPLACE_IF_EXISTS | FILE_RENAME_POSIX_SEMANTICS) {
                    Err(error) if no_such_class(&error) => self.renamed(FileRenameInformation, into, name, FILE_RENAME_REPLACE_IF_EXISTS),
                    renamed => renamed,
                },
            };
            match renamed {
                Ok(()) => return Ok(()),
                // Keyed on the code itself: the standard library reads no kind into it.
                Err(error) if code_of(&error) == Some(ERROR_SHARING_VIOLATION) && retries < RENAME_RETRIES => {
                    retries += 1;
                    thread::sleep(RENAME_PAUSE);
                }
                Err(error) => return Err(of_rename(error)),
            }
        }
    }

    /// Deletes what `create` made through this handle, a file or a folder still empty (`dispose`).
    ///
    /// # Errors
    /// `PermissionDenied` for a place opened any other way, before the system is asked; the system's (`DirectoryNotEmpty` for a folder that
    /// holds anything).
    fn discard(self) -> io::Result<()> {
        if !matches!(self.origin, Origin::Made(_)) {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
        self.dispose()
    }
}

/// A `FILE_RENAME_INFORMATION` giving the bare `name` in the folder `root` holds, with its NUL after it, as the eight-byte words the structure
/// is aligned to, and the size the call is told. `flags` is the extended class's `Flags`; the classic class reads the union's first byte alone,
/// as its `ReplaceIfExists`, so it is given `FILE_RENAME_REPLACE_IF_EXISTS` or nothing.
fn rename_information(root: HANDLE, name: &str, flags: u32) -> (Vec<u64>, u32) {
    let name: Vec<u8> = name.encode_utf16().chain([0]).flat_map(u16::to_ne_bytes).collect();
    let at = offset_of!(FILE_RENAME_INFORMATION, FileName);
    let size = (at + name.len()).max(size_of::<FILE_RENAME_INFORMATION>());
    let mut bytes = vec![0_u8; size.next_multiple_of(8)];
    let mut put = |offset: usize, value: &[u8]| {
        if let Some(place) = bytes.get_mut(offset..offset + value.len()) {
            place.copy_from_slice(value);
        }
    };
    put(offset_of!(FILE_RENAME_INFORMATION, Anonymous), &flags.to_ne_bytes());
    put(offset_of!(FILE_RENAME_INFORMATION, RootDirectory), &root.0.addr().to_ne_bytes());
    // The name's length in bytes, without its NUL.
    put(offset_of!(FILE_RENAME_INFORMATION, FileNameLength), &((name.len() - 2) as u32).to_ne_bytes());
    put(at, &name);
    let words = bytes.as_chunks::<8>().0.iter().map(|word| u64::from_ne_bytes(*word)).collect();
    (words, size as u32)
}

/// The PC's own disk, as `pc_files` walks it: each place opened by `open_as`.
#[derive(Clone, Copy, Debug, Default)]
pub struct Local;

impl pc_files::Disk for Local {
    type Held = Held;

    fn open(&self, path: &str, how: Open) -> io::Result<Held> {
        open_as(path, how)
    }

    /// By the system's own file operation, stopped before anything would go for good (`recycle`).
    fn recycle(&self, path: &str, judged: Identity) -> Result<(), pc_files::Unrecycled> {
        super::recycle::recycle(path, judged)
    }
}

fn unsupported(why: &'static str) -> io::Error {
    io::Error::new(io::ErrorKind::Unsupported, why)
}

/// A FILETIME as seconds since the Unix epoch; `None` for one before it, which includes the zero a file system with no such time gives.
fn unix_seconds(time: FILETIME) -> Option<u64> {
    seconds_since_epoch((u64::from(time.dwHighDateTime) << 32) | u64::from(time.dwLowDateTime))
}

fn seconds_since_epoch(ticks: u64) -> Option<u64> {
    (ticks / TICKS_PER_SECOND).checked_sub(EPOCH_AFTER_1601)
}

fn u16_at(bytes: &[u8], at: usize) -> Option<u16> {
    Some(u16::from_le_bytes(bytes.get(at..at.checked_add(2)?)?.try_into().ok()?))
}

fn u32_at(bytes: &[u8], at: usize) -> Option<u32> {
    Some(u32::from_le_bytes(bytes.get(at..at.checked_add(4)?)?.try_into().ok()?))
}

fn i64_at(bytes: &[u8], at: usize) -> Option<i64> {
    Some(i64::from_le_bytes(bytes.get(at..at.checked_add(8)?)?.try_into().ok()?))
}

fn utf16_at(bytes: &[u8], at: usize, length: usize) -> Option<String> {
    let units = bytes.get(at..at.checked_add(length)?)?;
    if !units.len().is_multiple_of(2) {
        return None;
    }
    let units: Vec<u16> = units.as_chunks::<2>().0.iter().map(|pair| u16::from_le_bytes(*pair)).collect();
    String::from_utf16(&units).ok()
}

/// The target a reparse point's data (`REPARSE_DATA_BUFFER`) names: a junction's or mount point's substitute name (`\??\C:\x`, or a volume's
/// `\??\Volume{…}\`), or a symbolic link's, which is relative to the link's folder when the link says so. Every offset is checked against the
/// data the call gave.
///
/// # Errors
/// `Unsupported` for any other kind of reparse point, `InvalidData` for data that does not hold what its header says.
fn target_of(data: &[u8]) -> io::Result<String> {
    let invalid = || io::Error::new(io::ErrorKind::InvalidData, "reparse data that doesn't hold its name");
    // After the tag (4 bytes), the data's length and a reserved word (2 each): the names' offsets and lengths, then a symbolic link's flags.
    let names = match u32_at(data, 0).ok_or_else(invalid)? {
        MOUNT_POINT => 16,
        SYMLINK => 20,
        _ => return Err(unsupported("a reparse point that names no path")),
    };
    let offset = usize::from(u16_at(data, 8).ok_or_else(invalid)?);
    let length = usize::from(u16_at(data, 10).ok_or_else(invalid)?);
    utf16_at(data, names + offset, length).filter(|name| !name.is_empty()).ok_or_else(invalid)
}

/// The entries of one read of a folder's listing (`FILE_FULL_DIR_INFO` records, each at its offset from the one before), as far as they lie
/// inside `bytes`. A name that isn't Unicode is left out; `.` and `..` are kept, as the listing gives them. For an entry that is a reparse
/// point, the record's `EaSize` holds its tag.
fn records_of(bytes: &[u8]) -> Vec<Record> {
    let mut records = Vec::new();
    let mut at = 0_usize;
    loop {
        let field = |offset: usize| at.saturating_add(offset);
        let (Some(next), Some(written), Some(end), Some(attributes), Some(length), Some(tag)) = (
            u32_at(bytes, field(offset_of!(FILE_FULL_DIR_INFO, NextEntryOffset))),
            i64_at(bytes, field(offset_of!(FILE_FULL_DIR_INFO, LastWriteTime))),
            i64_at(bytes, field(offset_of!(FILE_FULL_DIR_INFO, EndOfFile))),
            u32_at(bytes, field(offset_of!(FILE_FULL_DIR_INFO, FileAttributes))),
            u32_at(bytes, field(offset_of!(FILE_FULL_DIR_INFO, FileNameLength))),
            u32_at(bytes, field(offset_of!(FILE_FULL_DIR_INFO, EaSize))),
        ) else {
            break;
        };
        if let Some(name) = utf16_at(bytes, field(offset_of!(FILE_FULL_DIR_INFO, FileName)), length as usize) {
            let reparse = attributes & FILE_ATTRIBUTE_REPARSE_POINT.0 != 0;
            records.push(Record {
                name,
                folder: attributes & FILE_ATTRIBUTE_DIRECTORY.0 != 0,
                link: reparse && names_another_place(tag),
                hidden: attributes & FILE_ATTRIBUTE_HIDDEN.0 != 0,
                system: attributes & FILE_ATTRIBUTE_SYSTEM.0 != 0,
                away: attributes & AWAY != 0,
                size: u64::try_from(end).unwrap_or(0),
                changed: u64::try_from(written).ok().and_then(seconds_since_epoch),
            });
        }
        if next == 0 {
            break;
        }
        at = field(next as usize);
    }
    records
}

/// Where the canonical text `text` really is: opened following links, by the name the disk holds. When its last segments are not there yet,
/// the deepest part that is gives the place, and the rest follows as written (each already a name `pc_paths` allows), so a path about to be
/// made is judged where it would land.
///
/// # Errors
/// `InvalidInput` for a path that is not canonical; `NotADirectory` for a part that is there but is no folder, with more segments after it; an
/// error for a link that leads nowhere, whose target could be made later, anywhere; the system's otherwise.
pub fn resolve(text: &str) -> io::Result<String> {
    if !pc_paths::is_canonical(text) {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "not a canonical path"));
    }
    // The first two are the empty text before the leading `/` and the drive, which is always opened.
    let segments: Vec<&str> = text.split('/').collect();
    let mut there = segments.len();
    loop {
        let (part, rest) = segments.split_at(there);
        let part = part.join("/");
        match Held::open(&part, Links::Follow) {
            Ok(held) => {
                if !rest.is_empty() && !held.facts()?.folder {
                    return Err(io::Error::new(io::ErrorKind::NotADirectory, "a file where a folder should be"));
                }
                let mut path = held.canonical()?;
                for segment in rest {
                    path.push('/');
                    path.push_str(segment);
                }
                return Ok(path);
            }
            Err(error) if error.kind() == io::ErrorKind::NotFound && there > 2 => {
                if Held::open(&part, Links::Stay).is_ok() {
                    return Err(io::Error::other("a link that leads nowhere"));
                }
                there -= 1;
            }
            Err(error) => return Err(error),
        }
    }
}

/// The canonical text of a path on a drive letter as the system writes one (`C:\Users\ana`, a trailing `\` or the `\\?\` prefix allowed), as
/// written: nothing is asked of the disk. `None` for a network place, a volume with no letter, a relative path or a name `pc_paths` refuses.
pub fn text_of_system(path: &str) -> Option<String> {
    let extended = match path.as_bytes() {
        _ if path.starts_with(r"\\?\") => path.to_owned(),
        [letter, b':', b'\\', ..] if letter.is_ascii_alphabetic() => format!(r"\\?\{path}"),
        _ => return None,
    };
    // A drive's root keeps its `\`; any other folder's is not a name.
    let trimmed = extended.strip_suffix('\\').filter(|rest| !rest.ends_with(':')).unwrap_or(&extended);
    pc_paths::of_final(trimmed)
}

/// The user folder of the account this process runs as: the profile folder its own token names, never `USERPROFILE` or anything else in the
/// environment, which whatever started Sylo could have set. Canonical, with the links on its way followed once, and a folder that is there.
/// `None` for a profile on a network place or on no drive letter, or one at a drive's root, which would open the whole drive.
pub fn home() -> Option<String> {
    let home = resolve(&text_of_system(&profile_folder()?)?).ok()?;
    let held = Held::open(&home, Links::Stay).ok()?;
    let facts = held.facts().ok()?;
    let below_a_drive = home.matches('/').count() >= 2;
    (below_a_drive && facts.folder && !facts.link && held.canonical().ok()? == home).then_some(home)
}

// The profile folder `GetUserProfileDirectoryW` gives for this process's own token, as the system writes it.
fn profile_folder() -> Option<String> {
    let mut token = HANDLE::default();
    // SAFETY: this process's pseudo-handle, a constant access and room for the token handle, which the `OwnedHandle` below closes.
    unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &raw mut token) }.ok()?;
    // SAFETY: the token handle just opened, which nothing else owns.
    let token = unsafe { OwnedHandle::from_raw_handle(token.0) };
    let mut size = 0_u32;
    // SAFETY: an open token and no buffer, so the call only says the size it needs, with its NUL.
    let _ = unsafe { GetUserProfileDirectoryW(HANDLE(token.as_raw_handle()), None, &raw mut size) };
    if size == 0 || size as usize > LONGEST_PATH {
        return None;
    }
    let mut buffer = vec![0_u16; size as usize];
    // SAFETY: an open token and a buffer of the size the call is told, which it writes no further than.
    unsafe { GetUserProfileDirectoryW(HANDLE(token.as_raw_handle()), Some(PWSTR(buffer.as_mut_ptr())), &raw mut size) }.ok()?;
    let end = buffer.iter().position(|unit| *unit == 0).unwrap_or(buffer.len());
    String::from_utf16(buffer.get(..end)?).ok()
}

/// Where `files_find` looks for the user folder `home`: the person's Desktop, Documents and Downloads where Windows keeps them (OneDrive's backup
/// moves them into its own folder and leaves nothing at the old names), as canonical text the way the system writes them, for `pc_files` to walk.
/// One the system can't say is the usual name in `home`; one it keeps on no drive letter is left out.
pub fn name_folders(home: &str) -> Vec<String> {
    [(FOLDERID_Desktop, "Desktop"), (FOLDERID_Documents, "Documents"), (FOLDERID_Downloads, "Downloads")]
        .iter()
        .filter_map(|(id, usual)| known_folder(id).map_or_else(|| Some(format!("{home}/{usual}")), |path| text_of_system(&path)))
        .collect()
}

/// The person's Desktop, Documents, Downloads, Music, Pictures and Videos where Windows keeps them, which no files op moves or trashes (a Mac's
/// system keeps its own from being removed; a PC's host keeps these itself): canonical text the way the system writes them, for `pc_files` to
/// walk to the disk's names. One the system can't say, or keeps on no drive letter, is left out.
pub fn kept_folders() -> Vec<String> {
    [FOLDERID_Desktop, FOLDERID_Documents, FOLDERID_Downloads, FOLDERID_Music, FOLDERID_Pictures, FOLDERID_Videos]
        .iter()
        .filter_map(known_folder)
        .filter_map(|path| text_of_system(&path))
        .collect()
}

// The path the system gives for a known folder of this process's account, as it is set, whether or not it is there: nothing is made or checked.
fn known_folder(id: &GUID) -> Option<String> {
    // SAFETY: a known folder's id that lives through the call, and no token, which is this process's own.
    let path = unsafe { SHGetKnownFolderPath(id, KF_FLAG_DONT_VERIFY, None) }.ok()?;
    // SAFETY: the NUL-terminated text the call just gave, read before it is freed.
    let text = unsafe { path.to_string() }.ok();
    // SAFETY: the text the call allocated, freed once as its documentation says.
    unsafe { CoTaskMemFree(Some(path.0.cast_const().cast::<c_void>())) };
    text
}

/// Makes `Sylo` in the canonical user folder `home` and gives its canonical path, only where nothing at all has that name: no file, no link and no
/// folder, hidden or not, so a folder the person made, or one anything else put there, is never taken over. It is made with no permissions of its
/// own, so it takes what the user folder hands down, as any folder the person makes there does. `None` when anything is there, the user folder
/// is not that folder now, or what was made is not a plain folder at that path.
pub fn new_sylo_folder(home: &str) -> Option<String> {
    let path = format!("{home}/Sylo");
    let held = Held::open(home, Links::Stay).ok()?;
    if !held.facts().is_ok_and(|facts| facts.folder && !facts.link) || held.canonical().ok()? != home || pc_paths::is_protected(&path, home) {
        return None;
    }
    if !Held::open(&path, Links::Stay).is_err_and(|error| error.kind() == io::ErrorKind::NotFound) {
        return None;
    }
    // CreateDirectoryW makes the folder only where no name is, so one that came since is not taken either.
    // SAFETY: a wide path alive for the call, and no security attributes, so the folder takes the ones its folder hands down.
    unsafe { CreateDirectoryW(&HSTRING::from(pc_paths::on_disk(&path)?), None) }.ok()?;
    let made = Held::open(&path, Links::Stay).ok()?;
    let facts = made.facts().ok()?;
    (facts.folder && !facts.link && !facts.hidden && !facts.system && made.canonical().ok()? == path).then_some(path)
}

/// Takes away the Sylo folder at the canonical `root` while it is empty: held to delete it without following a link in its name, and deleted
/// through that handle (`dispose`) only when it is a folder, no link, and at `root` by the disk's own names. The system refuses a folder that
/// holds anything, so nothing in one is ever deleted, and a junction there is never taken away, nor what it leads to.
///
/// # Errors
/// `InvalidInput` for a path that is not canonical, `NotADirectory` for a file, an error for a link or a folder not at `root`, and the
/// system's (`NotFound`, `DirectoryNotEmpty`).
pub fn unmake_sylo_folder(root: &str) -> io::Result<()> {
    let held = open_as(root, Open::Move)?;
    let facts = held.facts()?;
    if facts.link {
        return Err(io::Error::other("a link, which is never taken away"));
    }
    if !facts.folder {
        return Err(io::ErrorKind::NotADirectory.into());
    }
    if held.canonical()? != root {
        return Err(io::Error::other("a folder that is not at that path"));
    }
    held.dispose()
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::io::{self, ErrorKind};
    use std::path::Path;
    use std::process::Command;
    use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

    use sylo_host_core::pc_files::{self, Disk as _, Held as _, Limits, New, No, Open, Place, Reach, Record, Replace};
    use sylo_host_core::pc_paths;
    use sylo_host_core::pc_vaults::{self, Settings};

    use super::{
        Held, LONGEST_PATH, Links, Local, home, kept_folders, name_folders, names_another_place, new_sylo_folder, nt_error, of_rename, open_as, records_of,
        rename_information, resolve, target_of, text_of_system, unmake_sylo_folder,
    };
    use crate::hands::obsidian::MAX_SETTINGS;
    use crate::hands::testing::TempDir;

    /// The canonical path of `path` as the standard library finds it, apart from the code under test.
    fn canonical_of(path: &Path) -> String {
        let found = fs::canonicalize(path).expect("there");
        pc_paths::of_final(found.to_str().expect("a Unicode path")).expect("on a drive letter")
    }

    /// A junction at `link` to the folder `target`: no privilege needed, unlike a symbolic link.
    fn junction(target: &Path, link: &Path) {
        let made = Command::new("cmd").arg("/C").arg("mklink").arg("/J").arg(link).arg(target).output().expect("cmd runs");
        assert!(made.status.success(), "{}", String::from_utf8_lossy(&made.stderr));
    }

    #[test]
    fn a_file_opened_in_another_case_is_named_as_the_disk_holds_it() {
        let dir = TempDir::new("pc-files-case");
        fs::create_dir(dir.path().join("Notes")).expect("a folder");
        fs::write(dir.path().join("Notes").join("Plan.txt"), b"x").expect("a file");
        let (notes, real) = (canonical_of(&dir.path().join("Notes")), canonical_of(&dir.path().join("Notes").join("Plan.txt")));
        let lower = |path: &str| pc_paths::of_argument(&path.to_lowercase(), "/C:").expect("canonical in lower case");
        let other = lower(&real);
        assert_ne!(other, real);
        assert_eq!(Held::open(&other, Links::Follow).expect("opened").canonical().expect("its place"), real);
        assert_eq!(resolve(&other).expect("resolved"), real);
        // What is not there yet keeps the case it was written in; the folder it lands in takes the disk's.
        assert_eq!(resolve(&format!("{}/New/File.txt", lower(&notes))).expect("resolved"), format!("{notes}/New/File.txt"));
    }

    #[test]
    fn a_junction_is_resolved_to_its_target_and_seen_as_a_link_only_when_not_followed() {
        let dir = TempDir::new("pc-files-junction");
        let (target, link) = (dir.path().join("Target"), dir.path().join("link"));
        fs::create_dir(&target).expect("a folder");
        fs::write(target.join("a.txt"), b"x").expect("a file");
        junction(&target, &link);
        let base = canonical_of(dir.path());
        assert_eq!(resolve(&format!("{base}/link")).expect("resolved"), format!("{base}/Target"));
        assert_eq!(resolve(&format!("{base}/link/a.txt")).expect("resolved"), format!("{base}/Target/a.txt"));
        assert_eq!(resolve(&format!("{base}/link/new/b.txt")).expect("resolved"), format!("{base}/Target/new/b.txt"));
        let stayed = Held::open(&format!("{base}/link"), Links::Stay).expect("the junction itself").facts().expect("its facts");
        assert!(stayed.link && stayed.folder, "{stayed:?}");
        let followed = Held::open(&format!("{base}/link"), Links::Follow).expect("its target").facts().expect("its facts");
        assert!(!followed.link && followed.folder, "{followed:?}");
        assert_eq!(Held::open(&format!("{base}/link"), Links::Stay).expect("the junction").canonical().expect("its place"), format!("{base}/link"));
    }

    #[test]
    fn a_junction_that_leads_nowhere_is_refused_rather_than_resolved_as_written() {
        let dir = TempDir::new("pc-files-dangling");
        let (target, link) = (dir.path().join("Target"), dir.path().join("link"));
        fs::create_dir(&target).expect("a folder");
        junction(&target, &link);
        fs::remove_dir(&target).expect("the target gone");
        let base = canonical_of(dir.path());
        assert!(resolve(&format!("{base}/link")).is_err());
        assert!(resolve(&format!("{base}/link/new.txt")).is_err());
        assert_eq!(resolve(&format!("{base}/new.txt")).expect("a new file"), format!("{base}/new.txt"));
    }

    #[test]
    fn two_names_of_one_file_are_one_identity_and_two_files_are_two() {
        let dir = TempDir::new("pc-files-identity");
        fs::write(dir.path().join("a.txt"), b"x").expect("a file");
        fs::hard_link(dir.path().join("a.txt"), dir.path().join("b.txt")).expect("a second name");
        fs::write(dir.path().join("c.txt"), b"x").expect("another file");
        let base = canonical_of(dir.path());
        let held = |name: &str| Held::open(&format!("{base}/{name}"), Links::Stay).expect("opened");
        let (a, b, c) = (held("a.txt"), held("b.txt"), held("c.txt"));
        assert_eq!(a.identity().expect("its identity"), b.identity().expect("its identity"));
        assert_ne!(a.identity().expect("its identity"), c.identity().expect("its identity"));
        assert_eq!(a.facts().expect("its facts").names, 2);
        assert_eq!(b.facts().expect("its facts").names, 2);
        assert_eq!(c.facts().expect("its facts").names, 1);
        // Each name still answers as itself: the handle's name is the one it was opened by.
        assert_eq!(b.canonical().expect("its place"), format!("{base}/b.txt"));
    }

    #[test]
    fn a_new_path_resolves_under_its_folder_and_a_path_through_a_file_does_not() {
        let dir = TempDir::new("pc-files-new");
        fs::create_dir(dir.path().join("Folder")).expect("a folder");
        fs::write(dir.path().join("file.txt"), b"x").expect("a file");
        let base = canonical_of(dir.path());
        assert_eq!(resolve(&format!("{base}/Folder/new/file.txt")).expect("resolved"), format!("{base}/Folder/new/file.txt"));
        assert_eq!(resolve(&format!("{base}/file.txt/x")).map_err(|error| error.kind()), Err(ErrorKind::NotADirectory));
        assert_eq!(resolve(&format!("{base}/file.txt/x/y")).map_err(|error| error.kind()), Err(ErrorKind::NotADirectory));
        assert_eq!(resolve(&format!("{base}/Folder/")).map_err(|error| error.kind()), Err(ErrorKind::InvalidInput));
    }

    #[test]
    fn a_files_facts_are_read_from_its_handle() {
        let dir = TempDir::new("pc-files-facts");
        fs::write(dir.path().join("hidden.txt"), b"hello").expect("a file");
        fs::write(dir.path().join("plain.txt"), b"hi").expect("a file");
        let hidden = Command::new("attrib").arg("+h").arg(dir.path().join("hidden.txt")).output().expect("attrib runs");
        assert!(hidden.status.success(), "{}", String::from_utf8_lossy(&hidden.stdout));
        let base = canonical_of(dir.path());
        let facts = |name: &str| Held::open(&format!("{base}/{name}"), Links::Stay).expect("opened").facts().expect("its facts");
        let found = facts("hidden.txt");
        assert!(found.hidden && !found.system && !found.folder && !found.link && !found.away, "{found:?}");
        assert_eq!(found.size, 5);
        let plain = facts("plain.txt");
        assert!(!plain.hidden, "{plain:?}");
        let now = SystemTime::now().duration_since(UNIX_EPOCH).expect("after 1970").as_secs();
        assert!(plain.changed.is_some_and(|changed| changed.abs_diff(now) < 600), "{plain:?}");
        assert!(Held::open(&base, Links::Follow).expect("the folder").facts().expect("its facts").folder);
    }

    #[test]
    fn only_a_reparse_point_that_stands_for_another_place_is_a_link() {
        // A symbolic link's tag and a junction's; then a synced file's, a later sync provider's, a compressed system file's and an app alias's.
        for tag in [0xA000_000C_u32, 0xA000_0003] {
            assert!(names_another_place(tag), "{tag:#x}");
        }
        for tag in [0x9000_001A_u32, 0x9000_701A, 0x8000_0017, 0x8000_001B] {
            assert!(!names_another_place(tag), "{tag:#x}");
        }
    }

    #[test]
    fn a_place_that_is_not_there_is_not_found_and_a_path_that_is_not_canonical_is_refused() {
        let dir = TempDir::new("pc-files-missing");
        let base = canonical_of(dir.path());
        for links in [Links::Follow, Links::Stay] {
            assert_eq!(Held::open(&format!("{base}/missing.txt"), links).map(|_| ()).map_err(|error| error.kind()), Err(ErrorKind::NotFound));
            assert_eq!(Held::open(&format!("{base}/missing/a.txt"), links).map(|_| ()).map_err(|error| error.kind()), Err(ErrorKind::NotFound));
        }
        for path in ["C:\\Windows", "/c:/Windows", "/C:/", "/Windows", "/C:/nul"] {
            assert_eq!(Held::open(path, Links::Follow).map(|_| ()).map_err(|error| error.kind()), Err(ErrorKind::InvalidInput), "{path}");
            assert_eq!(resolve(path).map_err(|error| error.kind()), Err(ErrorKind::InvalidInput), "{path}");
        }
    }

    const LIMITS: Limits = Limits { read: 1024, prefix: 64, scanned: 100_000, found: 500, depth: 12, entries: 200_000, time: Duration::from_secs(60) };

    fn never() -> Option<()> {
        None
    }

    /// A folder of the test's, as the user folder of the files ops: canonical, with the person's Sylo kept in its `Sylo/home`.
    fn as_home(dir: &TempDir) -> (String, Reach) {
        let home = canonical_of(dir.path());
        let reach = Reach::new(home.clone(), vec![format!("{home}/Sylo/home")]);
        (home, reach)
    }

    fn attrib(flag: &str, path: &Path) {
        let set = Command::new("attrib").arg(flag).arg(path).output().expect("attrib runs");
        assert!(set.status.success(), "{}", String::from_utf8_lossy(&set.stdout));
    }

    /// Every entry of the folder at `path`, read through a handle on its contents.
    fn listed(path: &str) -> Vec<Record> {
        let mut held = open_as(path, Open::Contents).expect("opened for its contents");
        let mut all = Vec::new();
        while let Some(records) = held.more().expect("its entries") {
            all.extend(records);
        }
        all
    }

    #[test]
    fn a_file_and_a_folder_are_opened_each_way_and_a_handle_does_only_what_it_was_opened_for() {
        let dir = TempDir::new("pc-files-ways");
        fs::create_dir(dir.path().join("Notes")).expect("a folder");
        fs::write(dir.path().join("Notes").join("plan.txt"), b"eggs").expect("a file");
        let base = canonical_of(dir.path());
        let (notes, plan) = (format!("{base}/Notes"), format!("{base}/Notes/plan.txt"));
        let identity = open_as(&plan, Open::Facts).expect("for its facts").identity().expect("its identity");
        for how in [Open::Facts, Open::Data] {
            let held = open_as(&plan, how).expect("opened");
            let facts = held.facts().expect("its facts");
            assert!(!facts.folder && !facts.link && !facts.away && facts.size == 4, "{how:?} {facts:?}");
            assert_eq!((held.canonical().expect("its place"), held.identity().expect("its identity")), (plan.clone(), identity), "{how:?}");
        }
        let mut bytes = [0_u8; 16];
        let mut data = open_as(&plan, Open::Data).expect("for its data");
        let read = data.read(&mut bytes).expect("read");
        assert_eq!(bytes.get(..read), Some(&b"eggs"[..]));
        // A handle held for its facts has no access to the bytes, and a file has no entries to list.
        assert!(open_as(&plan, Open::Facts).expect("for its facts").read(&mut bytes).is_err());
        assert!(open_as(&plan, Open::Contents).and_then(|mut held| held.more()).is_err());
        for how in [Open::Facts, Open::Contents] {
            let held = open_as(&notes, how).expect("the folder");
            assert!(held.facts().expect("its facts").folder, "{how:?}");
            assert_eq!(held.canonical().expect("its place"), notes);
        }
        assert!(open_as(&notes, Open::Facts).expect("for its facts").more().is_err(), "a handle held for its facts lists nothing");
        // A folder opened for data is opened, and says it is a folder, which is how a read refuses it; its bytes are none.
        let mut folder = open_as(&notes, Open::Data).expect("the folder");
        assert!(folder.facts().expect("its facts").folder && folder.read(&mut bytes).is_err());
        let names: Vec<String> = listed(&notes).into_iter().map(|record| record.name).collect();
        assert_eq!(names, [".", "..", "plan.txt"], "the listing gives the dot entries, which the walk leaves out");
    }

    /// The short 8.3 path of `path`, as the system gives it.
    fn short_path(path: &Path) -> Option<String> {
        use std::os::windows::process::CommandExt as _;
        let shown = Command::new("cmd").arg("/C").raw_arg(format!("for %I in (\"{}\") do @echo %~sI", path.display())).output().ok()?;
        Some(String::from_utf8(shown.stdout).ok()?.trim().to_owned()).filter(|short| !short.is_empty())
    }

    // A place named by its short name, where the volume makes them, or in another letter case, is named by the long one the disk holds.
    #[test]
    fn a_place_named_by_its_short_name_or_in_another_case_is_named_as_the_disk_holds_it() {
        let dir = TempDir::new("pc-files-short");
        let long = dir.path().join("A folder with a long name");
        fs::create_dir(&long).expect("a folder");
        fs::write(long.join("Report for the year.txt"), b"x").expect("a file");
        let real = canonical_of(&long.join("Report for the year.txt"));
        let other_case = pc_paths::of_argument(&real.to_uppercase(), "/C:").expect("canonical in upper case");
        assert_eq!(open_as(&other_case, Open::Facts).expect("opened").canonical().expect("its place"), real);
        let short = short_path(&long.join("Report for the year.txt")).filter(|short| !short.contains("long name"));
        let Some(short) = short else {
            println!("this volume makes no short names: nothing to check");
            return;
        };
        let text = text_of_system(&short).expect("a drive path");
        assert!(text.contains('~') && text != real, "{text}");
        for how in [Open::Facts, Open::Data] {
            assert_eq!(open_as(&text, how).expect("opened by its short name").canonical().expect("its place"), real, "{how:?}");
        }
    }

    // A junction is held as itself, its target read from that handle, and its folder's listing says it is a link without its being opened: the
    // record of a reparse point carries its tag.
    #[test]
    fn a_junction_is_held_without_being_followed_and_its_folder_lists_it_as_a_link() {
        let dir = TempDir::new("pc-files-junction-held");
        let (target, link) = (dir.path().join("Target"), dir.path().join("link"));
        fs::create_dir(&target).expect("a folder");
        fs::write(target.join("a.txt"), b"x").expect("a file");
        junction(&target, &link);
        let base = canonical_of(dir.path());
        for how in [Open::Facts, Open::Contents, Open::Data] {
            let held = open_as(&format!("{base}/link"), how).expect("the junction");
            assert!(held.facts().expect("its facts").link, "{how:?}");
            assert_eq!(held.canonical().expect("its place"), format!("{base}/link"), "{how:?}");
        }
        let leads = open_as(&format!("{base}/link"), Open::Facts).expect("the junction").leads_to().expect("its target");
        assert!(leads.starts_with(r"\??\"), "{leads}");
        assert_eq!(pc_paths::of_target(&leads, &format!("{base}/link")), Some(format!("{base}/Target")));
        // What the junction's own handle lists is never its target's.
        let through = open_as(&format!("{base}/link"), Open::Contents).and_then(|mut held| held.more());
        assert!(through.as_ref().map_or(true, |records| records.iter().flatten().all(|record| record.name != "a.txt")), "{through:?}");
        let records = listed(&base);
        let named = |name: &str| records.iter().find(|record| record.name == name).cloned().unwrap_or_else(|| panic!("{name} listed"));
        assert!(named("link").link && named("link").folder);
        assert!(!named("Target").link && named("Target").folder);
        assert!(open_as(&format!("{base}/Target"), Open::Facts).expect("a folder").leads_to().is_err(), "a folder that is no link leads nowhere");
    }

    #[test]
    fn a_listing_says_which_entries_are_hidden_or_system_and_the_walk_leaves_them_out() {
        let dir = TempDir::new("pc-files-marks");
        for name in ["hidden.txt", "system.txt", "plain.txt"] {
            fs::write(dir.path().join(name), b"hello").expect("a file");
        }
        fs::create_dir(dir.path().join("Private")).expect("a folder");
        attrib("+h", &dir.path().join("hidden.txt"));
        attrib("+s", &dir.path().join("system.txt"));
        attrib("+h", &dir.path().join("Private"));
        let (home, reach) = as_home(&dir);
        let records = listed(&home);
        let named = |name: &str| records.iter().find(|record| record.name == name).cloned().unwrap_or_else(|| panic!("{name} listed"));
        assert!(named("hidden.txt").hidden && !named("hidden.txt").system);
        assert!(named("system.txt").system && !named("system.txt").hidden);
        assert!(named("Private").hidden && named("Private").folder);
        let plain = named("plain.txt");
        assert!(!plain.hidden && !plain.system && !plain.folder && !plain.link && !plain.away && plain.size == 5, "{plain:?}");
        let now = SystemTime::now().duration_since(UNIX_EPOCH).expect("after 1970").as_secs();
        assert!(plain.changed.is_some_and(|changed| changed.abs_diff(now) < 600), "{plain:?}");
        let listing = pc_files::list(&Local, &reach, &home, 10, &LIMITS, &never).expect("a listing");
        let names: Vec<&str> = listing.entries.iter().map(|entry| entry.name.as_str()).collect();
        assert_eq!(names, ["plain.txt"]);
    }

    // The files ops' sequences over this PC's own disk, in a folder of the test's used as the user folder: names by the disk's, a link in it
    // followed, one out of it kept out, and nothing hidden, in AppData or of the host's own reached.
    #[test]
    fn the_files_ops_walk_list_find_and_read_a_real_folder_used_as_the_home() {
        let dir = TempDir::new("pc-files-home");
        let outside = TempDir::new("pc-files-outside");
        let (home, reach) = as_home(&dir);
        let at = |relative: &str| relative.split('/').fold(dir.path().to_path_buf(), |path, name| path.join(name));
        for folder in ["Documents/QA", "Documents/Hidden", "AppData/Local", "Sylo/home"] {
            fs::create_dir_all(at(folder)).expect("a folder");
        }
        for (file, text) in [
            ("Documents/QA/Falcon-notes.txt", "notes"),
            ("Documents/falcon.md", "# Falcon"),
            ("Documents/Hidden/falcon-hidden.txt", "x"),
            ("AppData/Local/falcon-key.txt", "secret"),
            ("Sylo/home/runtime.pid", "1"),
        ] {
            fs::write(at(file), text).expect("a file");
        }
        attrib("+h", &at("Documents/Hidden"));
        fs::write(outside.path().join("falcon-out.txt"), b"x").expect("a file");
        junction(outside.path(), &at("Documents/out"));
        junction(&at("Documents/QA"), &at("Sylo/qa"));
        let notes = format!("{home}/Documents/QA/Falcon-notes.txt");
        let Place::There(path, held) = pc_files::place_of(&Local, &reach, &format!("{home}/documents/qa/FALCON-NOTES.TXT")) else { panic!("there") };
        assert_eq!(path, notes);
        assert!(held.facts().is_ok_and(|facts| !facts.folder && facts.size == 5));
        assert_eq!(pc_files::place_of(&Local, &reach, &format!("{home}/Sylo/qa/Falcon-notes.txt")).into_path(), Some(notes.clone()), "a link in the home");
        for kept in
            ["Documents/out", "Documents/out/falcon-out.txt", "AppData/Local/falcon-key.txt", "Sylo/home/runtime.pid", "Documents/Hidden/falcon-hidden.txt"]
        {
            assert!(matches!(pc_files::place_of(&Local, &reach, &format!("{home}/{kept}")), Place::KeptOut), "{kept}");
        }
        let new = format!("{home}/Documents/New/b.txt");
        assert!(matches!(pc_files::place_of(&Local, &reach, &format!("{home}/documents/New/b.txt")), Place::Missing(path) if path == new));
        let listing = pc_files::list(&Local, &reach, &format!("{home}/Documents"), 10, &LIMITS, &never).expect("a listing");
        let entries: Vec<(&str, pc_files::Kind)> = listing.entries.iter().map(|entry| (entry.name.as_str(), entry.kind)).collect();
        assert_eq!(entries, [("QA", pc_files::Kind::Folder), ("falcon.md", pc_files::Kind::File), ("out", pc_files::Kind::Link)]);
        let roots = pc_files::name_roots(&Local, &reach, &home, &pc_files::usual_name_roots(&home));
        assert_eq!(roots, [format!("{home}/Documents")]);
        let found = pc_files::find_by_name(&Local, &reach, &roots, "falcon", &LIMITS, &|_: &str| false, &never).expect("a walk");
        assert_eq!(found, [format!("{home}/Documents/falcon.md"), notes.clone()], "never behind a link, in a hidden folder or out of the home");
        assert_eq!(pc_files::read(&Local, &reach, &notes, &LIMITS), Ok(String::from("notes")));
        assert_eq!(pc_files::read(&Local, &reach, &format!("{home}/Documents/QA"), &LIMITS), Err(No::Unchangeable));
        assert_eq!(pc_files::read(&Local, &reach, &format!("{home}/Documents/none.txt"), &LIMITS), Err(No::NotFound));
        assert_eq!(pc_files::read(&Local, &reach, &format!("{home}/Documents/out/falcon-out.txt"), &LIMITS), Err(No::Failed));
    }

    #[test]
    fn a_place_that_is_not_there_is_not_found_however_it_is_opened() {
        let dir = TempDir::new("pc-files-not-found");
        let base = canonical_of(dir.path());
        for how in [Open::Facts, Open::Contents, Open::Data] {
            for missing in ["missing.txt", "missing/a.txt"] {
                let opened = Local.open(&format!("{base}/{missing}"), how);
                assert_eq!(opened.map(|_| ()).map_err(|error| error.kind()), Err(ErrorKind::NotFound), "{how:?} {missing}");
            }
            assert_eq!(Local.open("/C:/nul", how).map(|_| ()).map_err(|error| error.kind()), Err(ErrorKind::InvalidInput));
        }
    }

    // Another app holding a file open, to write it too, doesn't keep Sylo from reading it, and Sylo holding it keeps no app from writing or
    // renaming it.
    #[test]
    fn a_file_another_app_holds_open_is_still_read_and_holding_it_keeps_no_app_out() {
        use std::os::windows::fs::OpenOptionsExt as _;

        use windows::Win32::Storage::FileSystem::{FILE_SHARE_READ, FILE_SHARE_WRITE};

        let dir = TempDir::new("pc-files-shared");
        let (home, reach) = as_home(&dir);
        let file = dir.path().join("draft.txt");
        fs::write(&file, b"draft").expect("a file");
        let draft = format!("{home}/draft.txt");
        for share in [FILE_SHARE_READ.0 | FILE_SHARE_WRITE.0, FILE_SHARE_READ.0] {
            let editor = fs::OpenOptions::new().read(true).write(true).share_mode(share).open(&file).expect("held by another app");
            assert_eq!(pc_files::read(&Local, &reach, &draft, &LIMITS), Ok(String::from("draft")), "{share:#x}");
            drop(editor);
        }
        let held = open_as(&draft, Open::Data).expect("held for its data");
        fs::write(&file, b"changed").expect("another app writes it");
        fs::rename(&file, dir.path().join("renamed.txt")).expect("and renames it");
        drop(held);
    }

    // A folder held to make names in and an item held to move are the place itself, a junction too; an item another program holds open without
    // sharing its deletion can't be held to move, and is still read.
    #[test]
    fn a_folder_is_held_to_make_names_in_and_an_item_to_move_unless_another_program_keeps_it() {
        use std::os::windows::fs::OpenOptionsExt as _;

        use windows::Win32::Foundation::ERROR_SHARING_VIOLATION;
        use windows::Win32::Storage::FileSystem::{FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE};

        let dir = TempDir::new("pc-files-into-move");
        let (target, link) = (dir.path().join("Target"), dir.path().join("link"));
        fs::create_dir(&target).expect("a folder");
        fs::write(target.join("a.txt"), b"x").expect("a file");
        junction(&target, &link);
        let base = canonical_of(dir.path());
        let (folder, file) = (format!("{base}/Target"), format!("{base}/Target/a.txt"));
        let identity = |path: &str| open_as(path, Open::Facts).expect("opened").identity().expect("its identity");
        for (path, how) in [(&folder, Open::Into), (&folder, Open::Move), (&file, Open::Move)] {
            let held = open_as(path, how).expect("opened");
            assert!(!held.facts().expect("its facts").link, "{how:?}");
            assert_eq!((held.canonical().expect("its place"), held.identity().expect("its identity")), (path.clone(), identity(path)), "{how:?}");
        }
        for how in [Open::Into, Open::Move] {
            let held = open_as(&format!("{base}/link"), how).expect("the junction itself");
            assert!(held.facts().expect("its facts").link, "{how:?}");
            assert_eq!(held.canonical().expect("its place"), format!("{base}/link"), "{how:?}");
        }
        let holder = fs::OpenOptions::new().read(true).share_mode(FILE_SHARE_READ.0 | FILE_SHARE_WRITE.0).open(target.join("a.txt")).expect("held");
        let refused = open_as(&file, Open::Move).map(|_| ()).map_err(|error| error.raw_os_error());
        assert_eq!(refused, Err(i32::try_from(ERROR_SHARING_VIOLATION.0).ok()));
        assert!(open_as(&file, Open::Facts).is_ok() && open_as(&file, Open::Data).is_ok(), "still read");
        drop(holder);
        let sharing = FILE_SHARE_READ.0 | FILE_SHARE_WRITE.0 | FILE_SHARE_DELETE.0;
        let holder = fs::OpenOptions::new().read(true).share_mode(sharing).open(target.join("a.txt")).expect("held, sharing its deletion");
        assert!(open_as(&file, Open::Move).is_ok());
        drop(holder);
    }

    // Read-only is read from the handle, of a folder too, where Windows means a folder the shell shows its own way.
    #[test]
    fn a_read_only_mark_is_read_from_the_handle() {
        let dir = TempDir::new("pc-files-read-only");
        for name in ["kept.txt", "plain.txt"] {
            fs::write(dir.path().join(name), b"x").expect("a file");
        }
        fs::create_dir(dir.path().join("Folder")).expect("a folder");
        attrib("+r", &dir.path().join("kept.txt"));
        attrib("+r", &dir.path().join("Folder"));
        let base = canonical_of(dir.path());
        let facts = |name: &str| open_as(&format!("{base}/{name}"), Open::Facts).expect("opened").facts().expect("its facts");
        assert!(facts("kept.txt").read_only && !facts("plain.txt").read_only);
        assert!(facts("Folder").read_only && facts("Folder").folder);
        // Cleared, so the temporary folder's removal at the end meets no mark.
        attrib("-r", &dir.path().join("kept.txt"));
        attrib("-r", &dir.path().join("Folder"));
    }

    // What `std::fs::read_link` answers for each kind of link, kept as a record of it: the host reads a link's target through the link's own
    // handle instead (`leads_to`), so a link swapped after it was opened is never read by its path. No mount point of a whole volume is made
    // here: one left behind by a run that was stopped would lead to the drive's root from the temporary folder.
    #[test]
    fn what_read_link_answers_for_a_junction_and_a_symbolic_link() {
        let dir = TempDir::new("pc-files-read-link");
        let target = dir.path().join("Target");
        fs::create_dir(&target).expect("a folder");
        fs::write(target.join("a.txt"), b"x").expect("a file");
        let base = canonical_of(dir.path());
        let leads = |name: &str| open_as(&format!("{base}/{name}"), Open::Facts).expect("the link").leads_to().expect("its target");
        junction(&target, &dir.path().join("junction"));
        let read = fs::read_link(dir.path().join("junction")).expect("a junction is read");
        println!("junction: read_link {read:?}, leads_to {:?}", leads("junction"));
        // The target as a plain drive path, its `\??\` taken off, where the link's own data holds it with that prefix.
        assert_eq!(read.to_str().and_then(text_of_system), Some(format!("{base}/Target")));
        assert_eq!(leads("junction").strip_prefix(r"\??\").map(str::to_owned), read.to_str().map(str::to_owned));
        for (name, linked) in [("absolute", target.clone()), ("relative", std::path::PathBuf::from("Target"))] {
            match std::os::windows::fs::symlink_dir(&linked, dir.path().join(name)) {
                Ok(()) => println!("{name} symbolic link: read_link {:?}, leads_to {:?}", fs::read_link(dir.path().join(name)), leads(name)),
                Err(error) => println!("{name} symbolic link not made here ({error}): nothing to check"),
            }
        }
    }

    fn reparse_data(tag: u32, flags: Option<u32>, name: &str, print: &str) -> Vec<u8> {
        let name: Vec<u8> = name.encode_utf16().flat_map(u16::to_le_bytes).collect();
        let print: Vec<u8> = print.encode_utf16().flat_map(u16::to_le_bytes).collect();
        let short = |length: usize| u16::try_from(length).expect("short").to_le_bytes();
        let mut data = Vec::new();
        data.extend(tag.to_le_bytes());
        data.extend([0, 0, 0, 0]);
        data.extend(short(0));
        data.extend(short(name.len()));
        data.extend(short(name.len()));
        data.extend(short(print.len()));
        if let Some(flags) = flags {
            data.extend(flags.to_le_bytes());
        }
        data.extend(name);
        data.extend(print);
        data
    }

    // The data a link's handle gives is read only as far as its header says and the call wrote: a cut anywhere before the name's end fails.
    #[test]
    fn a_reparse_points_data_gives_its_substitute_name_and_nothing_past_what_was_written() {
        let (junction_name, relative_name) = (r"\??\C:\Users\ana\Projects", r"..\Projects");
        let junction = reparse_data(0xA000_0003, None, junction_name, r"C:\Users\ana\Projects");
        assert_eq!(target_of(&junction).ok().as_deref(), Some(junction_name));
        let relative = reparse_data(0xA000_000C, Some(1), relative_name, relative_name);
        assert_eq!(target_of(&relative).ok().as_deref(), Some(relative_name));
        let absolute = reparse_data(0xA000_000C, Some(0), r"\??\D:\Data", r"D:\Data");
        assert_eq!(target_of(&absolute).ok().as_deref(), Some(r"\??\D:\Data"));
        for (data, names, name) in [(&junction, 16, junction_name), (&relative, 20, relative_name)] {
            for cut in 0..names + name.encode_utf16().count() * 2 {
                assert!(target_of(data.get(..cut).unwrap_or_default()).is_err(), "{cut}");
            }
        }
        // A synced file's reparse point, a WSL link's and an app alias's name no path the host reads.
        for tag in [0x9000_001A_u32, 0xA000_001D, 0x8000_001B] {
            assert_eq!(target_of(&reparse_data(tag, None, r"\??\C:\x", "x")).map_err(|error| error.kind()).err(), Some(ErrorKind::Unsupported), "{tag:#x}");
        }
        assert!(target_of(&reparse_data(0xA000_0003, None, "", "")).is_err());
    }

    fn record(name: &str, attributes: u32, tag: u32, last: bool) -> Vec<u8> {
        use std::mem::offset_of;

        use windows::Win32::Storage::FileSystem::FILE_FULL_DIR_INFO;

        let name: Vec<u8> = name.encode_utf16().flat_map(u16::to_le_bytes).collect();
        let at = offset_of!(FILE_FULL_DIR_INFO, FileName);
        let length = if last { at + name.len() } else { (at + name.len()).div_ceil(8) * 8 };
        let mut bytes = vec![0_u8; length];
        let mut put = |offset: usize, value: &[u8]| bytes.get_mut(offset..offset + value.len()).expect("inside").copy_from_slice(value);
        put(offset_of!(FILE_FULL_DIR_INFO, NextEntryOffset), &(if last { 0 } else { u32::try_from(length).expect("short") }).to_le_bytes());
        put(offset_of!(FILE_FULL_DIR_INFO, LastWriteTime), &133_000_000_000_000_000_i64.to_le_bytes());
        put(offset_of!(FILE_FULL_DIR_INFO, EndOfFile), &42_i64.to_le_bytes());
        put(offset_of!(FILE_FULL_DIR_INFO, FileAttributes), &attributes.to_le_bytes());
        put(offset_of!(FILE_FULL_DIR_INFO, FileNameLength), &u32::try_from(name.len()).expect("short").to_le_bytes());
        put(offset_of!(FILE_FULL_DIR_INFO, EaSize), &tag.to_le_bytes());
        put(at, &name);
        bytes
    }

    // Only a reparse point whose tag stands for another place is a link: a synced file is a reparse point too, and the file itself.
    #[test]
    fn a_listings_records_say_what_each_entry_is_and_are_read_only_as_far_as_they_go() {
        let (folder, reparse, hidden, offline) = (0x10, 0x400, 0x2, 0x1000);
        let mut bytes = record("Notes", folder, 0, false);
        bytes.extend(record("synced.txt", reparse | offline, 0x9000_001A, false));
        bytes.extend(record("link", folder | reparse, 0xA000_0003, false));
        bytes.extend(record("desktop.ini", hidden, 0, true));
        let records = records_of(&bytes);
        let seen: Vec<(&str, bool, bool, bool, bool)> =
            records.iter().map(|record| (record.name.as_str(), record.folder, record.link, record.hidden, record.away)).collect();
        assert_eq!(
            seen,
            [
                ("Notes", true, false, false, false),
                ("synced.txt", false, false, false, true),
                ("link", true, true, false, false),
                ("desktop.ini", false, false, true, false)
            ]
        );
        assert!(records.iter().all(|record| record.size == 42 && record.changed == Some(1_655_526_400)), "{records:?}");
        for cut in 0..bytes.len() {
            assert!(records_of(bytes.get(..cut).unwrap_or_default()).len() < 4, "{cut}");
        }
        // A name that isn't Unicode is left out, and the records after it are still read.
        let mut odd = record("x", 0, 0, false);
        let at = std::mem::offset_of!(windows::Win32::Storage::FileSystem::FILE_FULL_DIR_INFO, FileName);
        odd.get_mut(at..at + 2).expect("its name").copy_from_slice(&0xD800_u16.to_le_bytes());
        odd.extend(record("after.txt", 0, 0, true));
        assert_eq!(records_of(&odd).into_iter().map(|record| record.name).collect::<Vec<_>>(), ["after.txt"]);
    }

    #[test]
    fn a_path_the_system_gives_on_a_drive_letter_is_canonical_text_and_any_other_is_none() {
        for (path, text) in [
            (r"C:\Users\ana", "/C:/Users/ana"),
            (r"c:\Users\ana\", "/C:/Users/ana"),
            (r"\\?\C:\Users\ana", "/C:/Users/ana"),
            (r"C:\", "/C:"),
            (r"D:\Data\OneDrive\Documents", "/D:/Data/OneDrive/Documents"),
        ] {
            assert_eq!(text_of_system(path).as_deref(), Some(text), "{path}");
        }
        for path in [
            r"\\server\share\ana",
            r"\\?\UNC\server\share\ana",
            r"\\?\Volume{0c2a6b43-0000-0000-0000-100000000000}\x",
            r"Users\ana",
            "C:Users",
            r"C:\a\\b",
            r"C:\nul",
            "",
        ] {
            assert_eq!(text_of_system(path), None, "{path}");
        }
    }

    /// Set in the run of this test binary that the test below starts, which then says the user folder it finds and nothing else.
    const HOME_CHILD: &str = "SYLO_TEST_HOME_FROM_TOKEN";

    // The user folder is the token's profile folder: a run whose environment names another user folder finds the same one.
    #[test]
    fn the_user_folder_is_the_tokens_whatever_the_environment_says() {
        if std::env::var_os(HOME_CHILD).is_some() {
            println!("home: {:?}", home());
            return;
        }
        let found = home().expect("a user folder");
        assert!(pc_paths::is_canonical(&found) && found.matches('/').count() >= 2, "{found}");
        let elsewhere = TempDir::new("pc-files-elsewhere");
        let child = Command::new(std::env::current_exe().expect("this test binary"))
            .args(["hands::windows::files::tests::the_user_folder_is_the_tokens_whatever_the_environment_says", "--exact", "--nocapture", "--test-threads=1"])
            .env(HOME_CHILD, "1")
            .env("USERPROFILE", elsewhere.path())
            .env("HOMEDRIVE", "Z:")
            .env("HOMEPATH", r"\Elsewhere")
            .output()
            .expect("the test binary runs");
        let said = String::from_utf8_lossy(&child.stdout);
        assert!(said.contains(&format!("home: {:?}", Some(&found))), "{said}");
    }

    #[test]
    fn the_folders_find_looks_in_are_canonical_text_from_the_system() {
        let folders = name_folders("/C:/Users/ana");
        assert!(!folders.is_empty() && folders.len() <= 3, "{folders:?}");
        assert!(folders.iter().all(|folder| pc_paths::is_canonical(folder)), "{folders:?}");
    }

    // The Sylo folder is made only where nothing has its name, and given only when what was made is a plain folder at that path.
    #[test]
    fn the_sylo_folder_is_made_only_where_nothing_is_in_the_way() {
        let dir = TempDir::new("pc-files-sylo");
        let home = canonical_of(dir.path());
        assert_eq!(new_sylo_folder(&home), Some(format!("{home}/Sylo")));
        let made = open_as(&format!("{home}/Sylo"), Open::Facts).expect("there").facts().expect("its facts");
        assert!(made.folder && !made.link && !made.hidden && !made.system, "{made:?}");
        assert_eq!(new_sylo_folder(&home), None, "one there is never taken over, the one made here included");
        let file = |path: &Path| fs::write(path.join("Sylo"), b"x").expect("a file");
        let link = |path: &Path| junction(path, &path.join("Sylo"));
        let hidden = |path: &Path| {
            fs::create_dir(path.join("Sylo")).expect("a folder");
            attrib("+h", &path.join("Sylo"));
        };
        for (name, put) in [("file", &file as &dyn Fn(&Path)), ("junction", &link), ("hidden", &hidden)] {
            let other = TempDir::new("pc-files-sylo-taken");
            put(other.path());
            assert_eq!(new_sylo_folder(&canonical_of(other.path())), None, "{name}");
        }
        // A user folder that is not that folder by the disk's own names, or isn't there, gets none.
        let other = TempDir::new("pc-files-sylo-case");
        let upper = pc_paths::of_argument(&canonical_of(other.path()).to_uppercase(), "/C:").expect("canonical");
        assert_eq!(new_sylo_folder(&upper), None);
        assert!(!other.path().join("Sylo").exists());
        assert_eq!(new_sylo_folder(&format!("{home}/Nowhere")), None);
    }

    fn kind<T>(result: io::Result<T>) -> Result<(), ErrorKind> {
        result.map(|_| ()).map_err(|error| error.kind())
    }

    /// The names in the folder at `path` as the standard library lists them, apart from the code under test, in order.
    fn names_in(path: &Path) -> Vec<String> {
        let mut names: Vec<String> =
            fs::read_dir(path).expect("a folder").map(|entry| entry.expect("an entry").file_name().to_string_lossy().into_owned()).collect();
        names.sort();
        names
    }

    // The rename's root is taken: by a bare name, the item lands in the folder `into` holds, wherever that folder went after it was held, and
    // never in the item's own folder or the process's working folder, as a name read against a path would.
    #[test]
    fn a_rename_by_a_bare_name_lands_in_the_folder_held_for_it() {
        let dir = TempDir::new("pc-files-rename-root");
        for folder in ["From", "To"] {
            fs::create_dir(dir.path().join(folder)).expect("a folder");
        }
        fs::write(dir.path().join("From").join("a.txt"), b"eggs").expect("a file");
        fs::write(dir.path().join("From").join("b.txt"), b"milk").expect("a file");
        let base = canonical_of(dir.path());
        let into = open_as(&format!("{base}/To"), Open::Into).expect("held to bring names in");
        let item = open_as(&format!("{base}/From/a.txt"), Open::Move).expect("held to move");
        item.rename(&into, "plan.txt", Replace::Never).expect("renamed");
        assert_eq!(fs::read(dir.path().join("To").join("plan.txt")).ok().as_deref(), Some(&b"eggs"[..]));
        assert_eq!(names_in(&dir.path().join("From")), ["b.txt"]);
        assert_eq!(item.canonical().expect("its place"), format!("{base}/To/plan.txt"));
        assert!(!std::env::current_dir().expect("a working folder").join("plan.txt").exists());
        // NTFS moves no folder while a file in it is open.
        drop(item);
        fs::rename(dir.path().join("To"), dir.path().join("Moved")).expect("the folder moved while it is held");
        open_as(&format!("{base}/From/b.txt"), Open::Move).expect("held to move").rename(&into, "list.txt", Replace::Never).expect("renamed");
        assert_eq!(names_in(&dir.path().join("Moved")), ["list.txt", "plan.txt"]);
        assert!(!dir.path().join("To").exists() && names_in(&dir.path().join("From")).is_empty());
    }

    // What `SetFileInformationByHandle`'s `FileRenameInfo` answers for the structure NT's rename takes, a root and a bare name, kept as the
    // record of why the host calls NT's rename itself: it is refused, and whatever it answers, the item is never put anywhere else.
    #[test]
    fn what_set_file_information_by_handle_answers_for_a_rename_by_a_root() {
        use windows::Win32::Storage::FileSystem::{FileRenameInfo, SetFileInformationByHandle};

        let dir = TempDir::new("pc-files-rename-kernel32");
        fs::create_dir(dir.path().join("To")).expect("a folder");
        fs::write(dir.path().join("a.txt"), b"a").expect("a file");
        let base = canonical_of(dir.path());
        let into = open_as(&format!("{base}/To"), Open::Into).expect("held to bring names in");
        let item = open_as(&format!("{base}/a.txt"), Open::Move).expect("held to move");
        let (information, size) = rename_information(into.handle(), "b.txt", 0);
        // SAFETY: an open handle and a buffer aligned for the structure this class reads, of the size the call is told.
        let answered = unsafe { SetFileInformationByHandle(item.handle(), FileRenameInfo, information.as_ptr().cast(), size) };
        let place = item.canonical().expect("its place");
        println!("FileRenameInfo with a root: {answered:?}, the item at {place}");
        assert!(place == format!("{base}/a.txt") || place == format!("{base}/To/b.txt"), "{place}");
        assert!(!std::env::current_dir().expect("a working folder").join("b.txt").exists());
    }

    // A file and a folder are made relative to the folder's handle, so one moved since it was held still gets them, and only through a folder
    // held to bring names in.
    #[test]
    fn a_file_and_a_folder_are_made_in_the_folder_held_for_them_wherever_it_went() {
        let dir = TempDir::new("pc-files-create");
        fs::create_dir(dir.path().join("Notes")).expect("a folder");
        let base = canonical_of(dir.path());
        let into = open_as(&format!("{base}/Notes"), Open::Into).expect("held to bring names in");
        fs::rename(dir.path().join("Notes"), dir.path().join("Moved")).expect("the folder moved while it is held");
        let file = into.create("plan.txt", New::File).expect("a file made");
        let folder = into.create("Trips", New::Folder).expect("a folder made");
        assert_eq!(file.canonical().expect("its place"), format!("{base}/Moved/plan.txt"));
        assert_eq!(folder.canonical().expect("its place"), format!("{base}/Moved/Trips"));
        let (made, trips) = (file.facts().expect("its facts"), folder.facts().expect("its facts"));
        assert!(!made.folder && !made.link && !made.hidden && !made.read_only && made.size == 0, "{made:?}");
        assert!(trips.folder && !trips.link && !trips.hidden, "{trips:?}");
        assert_eq!(names_in(&dir.path().join("Moved")), ["Trips", "plan.txt"]);
        assert!(!dir.path().join("Notes").exists());
        for how in [Open::Facts, Open::Contents, Open::Data, Open::Move] {
            let held = open_as(&format!("{base}/Moved"), how).expect("opened");
            assert_eq!(kind(held.create("other.txt", New::File)), Err(ErrorKind::PermissionDenied), "{how:?}");
        }
        assert_eq!(kind(folder.create("other.txt", New::File)), Err(ErrorKind::PermissionDenied), "a folder made is not held to bring names in");
        assert_eq!(names_in(&dir.path().join("Moved")), ["Trips", "plan.txt"]);
    }

    /// The short 8.3 name the disk holds for the item at `path` (`GetShortPathNameW`), when it holds one other than the long name.
    fn short_name(path: &Path) -> Option<String> {
        use windows::Win32::Storage::FileSystem::GetShortPathNameW;
        use windows::core::HSTRING;

        let mut buffer = vec![0_u16; LONGEST_PATH];
        // SAFETY: a wide path alive for the call and a buffer the call is told the length of, which it writes no further than.
        let length = unsafe { GetShortPathNameW(&HSTRING::from(path), Some(&mut buffer)) } as usize;
        let short = String::from_utf16(buffer.get(..length).filter(|_| length > 0)?).ok()?;
        let name = short.rsplit('\\').next()?.to_owned();
        (name != path.file_name()?.to_str()?).then_some(name)
    }

    // A name is made only where the disk has nothing by it: in another letter case, or as the short name the disk gave a long one, it is taken,
    // for a file and a folder alike, and so it is for a rename.
    #[test]
    fn a_name_taken_in_another_case_or_as_a_short_name_is_never_made_again() {
        let dir = TempDir::new("pc-files-taken");
        fs::write(dir.path().join("Report for the year.txt"), b"kept").expect("a file");
        fs::create_dir(dir.path().join("Folder")).expect("a folder");
        fs::create_dir(dir.path().join("Inbox")).expect("a folder");
        fs::write(dir.path().join("Inbox").join("a.txt"), b"a").expect("a file");
        let base = canonical_of(dir.path());
        let into = open_as(&base, Open::Into).expect("held to bring names in");
        let item = open_as(&format!("{base}/Inbox/a.txt"), Open::Move).expect("held to move");
        let mut taken = vec![String::from("REPORT FOR THE YEAR.TXT"), String::from("report for the year.txt"), String::from("folder")];
        match short_name(&dir.path().join("Report for the year.txt")) {
            Some(short) => {
                println!("the disk's short name for the long one: {short}");
                assert!(short.contains('~'), "{short}");
                taken.push(short);
            }
            None => println!("this volume makes no short names: the short-name case is not checked here"),
        }
        for name in &taken {
            for new in [New::File, New::Folder] {
                assert_eq!(kind(into.create(name, new)), Err(ErrorKind::AlreadyExists), "{name} {new:?}");
            }
            assert_eq!(kind(item.rename(&into, name, Replace::Never)), Err(ErrorKind::AlreadyExists), "{name}");
        }
        assert_eq!(fs::read(dir.path().join("Report for the year.txt")).ok().as_deref(), Some(&b"kept"[..]));
        assert_eq!(names_in(dir.path()), ["Folder", "Inbox", "Report for the year.txt"]);
        assert_eq!(names_in(&dir.path().join("Inbox")), ["a.txt"]);
    }

    // NT takes a name as written: `a:b` would make `a` with a stream named `b`, `x.` and `x ` names Win32 never reaches, a `\` a path and
    // `nul.txt` the device's name, so each is refused before the system is asked, and nothing at all is made.
    #[test]
    fn a_name_windows_reads_another_way_is_refused_before_the_system_is_asked() {
        let dir = TempDir::new("pc-files-names");
        fs::write(dir.path().join("a.txt"), b"a").expect("a file");
        let base = canonical_of(dir.path());
        let into = open_as(&base, Open::Into).expect("held to bring names in");
        let item = open_as(&format!("{base}/a.txt"), Open::Move).expect("held to move");
        for name in ["nul.txt", "a:b", "x.", "x ", r"a\b", r"..\b", "", ".", "..", "CON", "aux.log", "a*b"] {
            for new in [New::File, New::Folder] {
                assert_eq!(kind(into.create(name, new)), Err(ErrorKind::InvalidInput), "{name:?} {new:?}");
            }
            assert_eq!(kind(item.rename(&into, name, Replace::Never)), Err(ErrorKind::InvalidInput), "{name:?}");
        }
        assert_eq!(names_in(dir.path()), ["a.txt"]);
    }

    // A write sets the bytes of a file `create` made, whole and flushed, and no other handle writes.
    #[test]
    fn a_write_sets_the_bytes_of_a_file_create_made_and_of_nothing_else() {
        let dir = TempDir::new("pc-files-write");
        fs::write(dir.path().join("plan.txt"), b"ours").expect("a file");
        let base = canonical_of(dir.path());
        let into = open_as(&base, Open::Into).expect("held to bring names in");
        let mut made = into.create("new.txt", New::File).expect("made");
        made.write("eggs, oat milk and tea ☕".as_bytes()).expect("written");
        let mut bytes = [0_u8; 64];
        let mut back = open_as(&format!("{base}/new.txt"), Open::Data).expect("read back while it is held");
        let read = back.read(&mut bytes).expect("read");
        assert_eq!(bytes.get(..read), Some("eggs, oat milk and tea ☕".as_bytes()));
        made.write(b"tea").expect("written again");
        assert_eq!(fs::read(dir.path().join("new.txt")).ok().as_deref(), Some(&b"tea"[..]), "set, not added to");
        assert_eq!(made.facts().map(|facts| facts.size).ok(), Some(3));
        for how in [Open::Facts, Open::Contents, Open::Data, Open::Into, Open::Move] {
            let mut other = open_as(&format!("{base}/plan.txt"), how).expect("opened");
            assert_eq!(kind(other.write(b"theirs")), Err(ErrorKind::PermissionDenied), "{how:?}");
        }
        assert_eq!(fs::read(dir.path().join("plan.txt")).ok().as_deref(), Some(&b"ours"[..]));
        let mut folder = into.create("Folder", New::Folder).expect("made");
        assert_eq!(kind(folder.write(b"x")), Err(ErrorKind::IsADirectory));
    }

    // A rename replaces nothing unless told, and told, the system takes the place of a plain file alone: never a folder or a file marked
    // read-only. Only an item held to move, or made, is renamed, into a folder held to bring names in.
    #[test]
    fn a_rename_never_replaces_unless_told_and_then_only_a_plain_file() {
        let dir = TempDir::new("pc-files-replace");
        for (name, text) in [("a.txt", "new"), ("b.txt", "old"), ("ro.txt", "kept")] {
            fs::write(dir.path().join(name), text).expect("a file");
        }
        fs::create_dir(dir.path().join("Folder")).expect("a folder");
        attrib("+r", &dir.path().join("ro.txt"));
        let base = canonical_of(dir.path());
        let into = open_as(&base, Open::Into).expect("held to bring names in");
        let item = open_as(&format!("{base}/a.txt"), Open::Move).expect("held to move");
        let moved = item.identity().expect("its identity");
        for taken in ["B.TXT", "folder", "ro.txt"] {
            assert_eq!(kind(item.rename(&into, taken, Replace::Never)), Err(ErrorKind::AlreadyExists), "{taken}");
        }
        for (taken, replaced) in [("Folder", item.rename(&into, "Folder", Replace::File)), ("ro.txt", item.rename(&into, "ro.txt", Replace::File))] {
            println!("a replace of {taken}: {replaced:?}");
            assert_eq!(kind(replaced), Err(ErrorKind::PermissionDenied), "{taken}");
        }
        assert_eq!(fs::read(dir.path().join("b.txt")).ok().as_deref(), Some(&b"old"[..]), "nothing replaced");
        assert_eq!(fs::read(dir.path().join("ro.txt")).ok().as_deref(), Some(&b"kept"[..]));
        assert!(dir.path().join("Folder").is_dir() && dir.path().join("a.txt").is_file());
        for (held, folder) in
            [(Open::Facts, Open::Into), (Open::Data, Open::Into), (Open::Into, Open::Into), (Open::Move, Open::Contents), (Open::Move, Open::Move)]
        {
            let (other, there) = (open_as(&format!("{base}/b.txt"), held).expect("opened"), open_as(&base, folder).expect("opened"));
            assert_eq!(kind(other.rename(&there, "c.txt", Replace::Never)), Err(ErrorKind::PermissionDenied), "{held:?} {folder:?}");
        }
        item.rename(&into, "A.TXT", Replace::Never).expect("its own name in another case is the item, not a name taken");
        item.rename(&into, "b.txt", Replace::File).expect("a plain file replaced");
        assert_eq!(open_as(&format!("{base}/b.txt"), Open::Facts).and_then(|held| held.identity()).ok(), Some(moved));
        assert_eq!(fs::read(dir.path().join("b.txt")).ok().as_deref(), Some(&b"new"[..]));
        assert_eq!(item.canonical().expect("its place"), format!("{base}/b.txt"));
        assert_eq!(names_in(dir.path()), ["Folder", "b.txt", "ro.txt"]);
        attrib("-r", &dir.path().join("ro.txt"));
    }

    // NTFS moves no folder while anything in it is held open, by another program or by the host and whatever it shares, a folder held for its
    // entries too: the walk of a folder to move has closed every handle in it before the rename.
    #[test]
    fn a_folder_is_not_moved_while_anything_in_it_is_held_open() {
        use std::os::windows::fs::OpenOptionsExt as _;

        use windows::Win32::Storage::FileSystem::{FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE};

        let dir = TempDir::new("pc-files-move-folder");
        fs::create_dir_all(dir.path().join("Box").join("Inner")).expect("folders");
        fs::create_dir(dir.path().join("To")).expect("a folder");
        fs::write(dir.path().join("Box").join("in.txt"), b"x").expect("a file");
        let base = canonical_of(dir.path());
        let into = open_as(&format!("{base}/To"), Open::Into).expect("held to bring names in");
        let folder = open_as(&format!("{base}/Box"), Open::Move).expect("held to move");
        let all = FILE_SHARE_READ.0 | FILE_SHARE_WRITE.0 | FILE_SHARE_DELETE.0;
        let other = fs::OpenOptions::new().read(true).share_mode(all).open(dir.path().join("Box").join("in.txt")).expect("held by another program");
        assert_eq!(kind(folder.rename(&into, "Box", Replace::Never)), Err(ErrorKind::PermissionDenied));
        drop(other);
        let data = open_as(&format!("{base}/Box/in.txt"), Open::Data).expect("held by the host");
        assert_eq!(kind(folder.rename(&into, "Box", Replace::Never)), Err(ErrorKind::PermissionDenied));
        drop(data);
        let inner = open_as(&format!("{base}/Box/Inner"), Open::Contents).expect("a folder in it held for its entries");
        assert_eq!(kind(folder.rename(&into, "Box", Replace::Never)), Err(ErrorKind::PermissionDenied));
        drop(inner);
        assert_eq!(names_in(dir.path()), ["Box", "To"]);
        folder.rename(&into, "Box", Replace::Never).expect("moved once nothing in it is held");
        assert_eq!(names_in(&dir.path().join("To")), ["Box"]);
        assert_eq!(names_in(&dir.path().join("To").join("Box")), ["Inner", "in.txt"]);
    }

    // A discard takes away what `create` made through that handle, a file or a folder still empty, and refuses an item opened any other way
    // without asking the system.
    #[test]
    fn a_discard_takes_away_only_what_create_made_through_that_handle() {
        let dir = TempDir::new("pc-files-discard");
        fs::write(dir.path().join("plan.txt"), b"ours").expect("a file");
        let base = canonical_of(dir.path());
        let into = open_as(&base, Open::Into).expect("held to bring names in");
        let mut made = into.create(".sylo-write-1.partial", New::File).expect("made");
        made.write(b"draft").expect("written");
        made.discard().expect("discarded");
        into.create("Trips", New::Folder).expect("made").discard().expect("discarded");
        assert_eq!(names_in(dir.path()), ["plan.txt"]);
        let full = into.create("Full", New::Folder).expect("made");
        fs::write(dir.path().join("Full").join("inside.txt"), b"x").expect("a file in it");
        assert_eq!(kind(full.discard()), Err(ErrorKind::DirectoryNotEmpty), "the system refuses a folder that holds anything");
        assert_eq!(names_in(&dir.path().join("Full")), ["inside.txt"]);
        for how in [Open::Facts, Open::Contents, Open::Data, Open::Into, Open::Move] {
            for path in [format!("{base}/plan.txt"), format!("{base}/Full")] {
                assert_eq!(kind(open_as(&path, how).expect("opened").discard()), Err(ErrorKind::PermissionDenied), "{how:?} {path}");
            }
        }
        assert_eq!(kind(Held::open(&format!("{base}/plan.txt"), Links::Stay).expect("opened").discard()), Err(ErrorKind::PermissionDenied));
        assert_eq!(fs::read(dir.path().join("plan.txt")).ok().as_deref(), Some(&b"ours"[..]));
        assert_eq!(names_in(dir.path()), ["Full", "plan.txt"]);
    }

    // A folder held, then moved and a junction put at its name: what is made or renamed into it still lands in the folder held, and the
    // junction's target is left as it was. `canonical` names where it went, which the op checks before it hands it over.
    #[test]
    fn a_folder_swapped_for_a_junction_after_it_was_held_still_gets_what_is_made() {
        let dir = TempDir::new("pc-files-swap");
        let (notes, elsewhere) = (dir.path().join("Notes"), dir.path().join("Elsewhere"));
        fs::create_dir(&notes).expect("a folder");
        fs::create_dir(&elsewhere).expect("a folder");
        fs::write(dir.path().join("a.txt"), b"a").expect("a file");
        let base = canonical_of(dir.path());
        let into = open_as(&format!("{base}/Notes"), Open::Into).expect("held to bring names in");
        fs::rename(&notes, dir.path().join("Held")).expect("moved while it is held");
        junction(&elsewhere, &notes);
        let made = into.create("plan.txt", New::File).expect("made");
        assert_eq!(made.canonical().expect("its place"), format!("{base}/Held/plan.txt"));
        open_as(&format!("{base}/a.txt"), Open::Move).expect("held to move").rename(&into, "a.txt", Replace::Never).expect("renamed");
        assert_eq!(names_in(&dir.path().join("Held")), ["a.txt", "plan.txt"]);
        assert!(names_in(&elsewhere).is_empty(), "the junction's target is untouched");
        // The junction held as itself makes nothing, in it or where it leads: the system resolves no name relative to a link's own handle.
        let door = open_as(&format!("{base}/Notes"), Open::Into).expect("the junction itself");
        let through = door.create("x.txt", New::File).map(|_| ());
        println!("made relative to a junction's own handle: {through:?}");
        assert!(through.is_err() && names_in(&elsewhere).is_empty());
        drop((made, door));
        fs::remove_dir(&notes).expect("the junction itself taken away, its target kept");
        assert!(elsewhere.is_dir());
    }

    // The empty Sylo folder alone is taken away: never one that holds anything, a junction at its path (nor what it leads to), a file, or a
    // folder named in another case than the disk's.
    #[test]
    fn the_sylo_folder_is_taken_away_only_while_it_is_an_empty_folder_at_its_path() {
        let dir = TempDir::new("pc-files-unmake");
        let base = canonical_of(dir.path());
        fs::create_dir(dir.path().join("Sylo")).expect("a folder");
        unmake_sylo_folder(&format!("{base}/Sylo")).expect("taken away");
        assert!(!dir.path().join("Sylo").exists());
        fs::create_dir(dir.path().join("Sylo")).expect("a folder");
        fs::write(dir.path().join("Sylo").join("note.txt"), b"x").expect("a file");
        assert_eq!(kind(unmake_sylo_folder(&format!("{base}/Sylo"))), Err(ErrorKind::DirectoryNotEmpty));
        assert_eq!(names_in(&dir.path().join("Sylo")), ["note.txt"]);
        fs::create_dir(dir.path().join("Target")).expect("a folder");
        junction(&dir.path().join("Target"), &dir.path().join("Linked"));
        assert!(unmake_sylo_folder(&format!("{base}/Linked")).is_err());
        assert!(fs::symlink_metadata(dir.path().join("Linked")).is_ok_and(|link| link.is_symlink()) && dir.path().join("Target").is_dir());
        fs::create_dir(dir.path().join("Case")).expect("a folder");
        let upper = pc_paths::of_argument(&format!("{base}/CASE"), "/C:").expect("canonical");
        assert!(unmake_sylo_folder(&upper).is_err());
        assert!(dir.path().join("Case").is_dir());
        fs::write(dir.path().join("file"), b"x").expect("a file");
        assert_eq!(kind(unmake_sylo_folder(&format!("{base}/file"))), Err(ErrorKind::NotADirectory));
        assert_eq!(kind(unmake_sylo_folder(&format!("{base}/Missing"))), Err(ErrorKind::NotFound));
        assert_eq!(kind(unmake_sylo_folder(r"C:\Users\ana\Sylo")), Err(ErrorKind::InvalidInput));
        fs::remove_dir(dir.path().join("Linked")).expect("the junction itself taken away, its target kept");
    }

    // The folders never moved or trashed are where the system keeps them, as canonical text; on a PC set up as Windows sets one up, all six
    // are in the user folder.
    #[test]
    fn the_folders_never_moved_are_where_the_system_keeps_them() {
        let (kept, home) = (kept_folders(), home().expect("a user folder"));
        for folder in &kept {
            println!("kept: {folder}{}", if folder.starts_with(&format!("{home}/")) { "" } else { " (outside the user folder)" });
        }
        assert!(!kept.is_empty() && kept.len() <= 6, "{kept:?}");
        assert!(kept.iter().all(|folder| pc_paths::is_canonical(folder)), "{kept:?}");
        assert!(kept.iter().enumerate().all(|(at, folder)| !kept.iter().skip(at + 1).any(|other| other == folder)), "{kept:?}");
    }

    // A failure is read by its code: a name taken, from NT or Win32, and another volume, in the kinds `pc_files` reads, and any other as it came;
    // a file system without an extended class is told apart from a refusal. The rename's structure holds the flags, the folder's handle and the
    // name's length in bytes at their offsets, then the name and its NUL.
    #[test]
    fn a_failure_is_read_by_its_code_and_a_rename_is_laid_out_as_the_system_reads_it() {
        use windows::Win32::Foundation::{HANDLE, STATUS_INVALID_INFO_CLASS, STATUS_NOT_SAME_DEVICE, STATUS_OBJECT_NAME_COLLISION, STATUS_SHARING_VIOLATION};

        use super::no_such_class;

        for (code, kind) in [(183, ErrorKind::AlreadyExists), (80, ErrorKind::AlreadyExists), (17, ErrorKind::CrossesDevices)] {
            assert_eq!(of_rename(io::Error::from_raw_os_error(code)).kind(), kind, "{code}");
        }
        assert_eq!(of_rename(io::Error::from_raw_os_error(32)).raw_os_error(), Some(32));
        let taken = nt_error(STATUS_OBJECT_NAME_COLLISION);
        assert_eq!((taken.kind(), taken.raw_os_error()), (ErrorKind::AlreadyExists, Some(183)));
        assert_eq!(nt_error(STATUS_SHARING_VIOLATION).raw_os_error(), Some(32));
        assert_eq!(of_rename(nt_error(STATUS_NOT_SAME_DEVICE)).kind(), ErrorKind::CrossesDevices);
        assert!(no_such_class(&nt_error(STATUS_INVALID_INFO_CLASS)) && !no_such_class(&taken) && !no_such_class(&io::Error::from_raw_os_error(5)));
        let (words, size) = rename_information(HANDLE(std::ptr::without_provenance_mut(0x1234)), "ab", 3);
        let bytes: Vec<u8> = words.iter().flat_map(|word| word.to_ne_bytes()).collect();
        assert_eq!(size, 26);
        assert_eq!(bytes.get(..26), Some(&[3, 0, 0, 0, 0, 0, 0, 0, 0x34, 0x12, 0, 0, 0, 0, 0, 0, 4, 0, 0, 0, b'a', 0, b'b', 0, 0, 0][..]));
        let (words, size) = rename_information(HANDLE::default(), "b", 0);
        assert_eq!((words.first().copied(), size), (Some(0), 24), "no smaller than the structure");
    }

    // A replace onto a file another program holds open without sharing its deletion is tried again, 50 ms apart, then refused with nothing
    // changed; one it holds sharing its deletion is replaced, as on a Mac, and that program reads on in the old text. An item to move that
    // another program holds sharing its deletion is moved.
    #[test]
    fn a_replace_onto_a_file_held_open_is_tried_again_briefly_and_one_held_sharing_its_deletion_is_replaced() {
        use std::io::Read as _;
        use std::os::windows::fs::OpenOptionsExt as _;

        use windows::Win32::Storage::FileSystem::{FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE};

        let dir = TempDir::new("pc-files-held-open");
        for (name, text) in [("a.txt", "new"), ("b.txt", "old")] {
            fs::write(dir.path().join(name), text).expect("a file");
        }
        let base = canonical_of(dir.path());
        let into = open_as(&base, Open::Into).expect("held to bring names in");
        let item = open_as(&format!("{base}/a.txt"), Open::Move).expect("held to move");
        let open = |share: u32| fs::OpenOptions::new().read(true).share_mode(share).open(dir.path().join("b.txt")).expect("held by another program");
        let holder = open(FILE_SHARE_READ.0 | FILE_SHARE_WRITE.0);
        let started = Instant::now();
        let refused = item.rename(&into, "b.txt", Replace::File);
        let took = started.elapsed();
        println!("a replace onto a file held without sharing its deletion: {refused:?}, after {took:?}");
        assert_eq!(refused.map_err(|error| error.raw_os_error()), Err(Some(32)));
        assert!(took >= Duration::from_millis(150) && took < Duration::from_secs(1), "three tries again, 50 ms apart: {took:?}");
        assert_eq!(kind(item.rename(&into, "b.txt", Replace::Never)), Err(ErrorKind::AlreadyExists), "and never replacing, a name taken");
        assert_eq!(names_in(dir.path()), ["a.txt", "b.txt"]);
        assert_eq!(fs::read(dir.path().join("b.txt")).ok().as_deref(), Some(&b"old"[..]));
        drop(holder);
        let mut holder = open(FILE_SHARE_READ.0 | FILE_SHARE_WRITE.0 | FILE_SHARE_DELETE.0);
        item.rename(&into, "b.txt", Replace::File).expect("replaced while it is held, sharing its deletion");
        assert_eq!(fs::read(dir.path().join("b.txt")).ok().as_deref(), Some(&b"new"[..]));
        assert_eq!(names_in(dir.path()), ["b.txt"]);
        let mut old = String::new();
        holder.read_to_string(&mut old).expect("read on");
        assert_eq!(old, "old");
        drop(holder);
        fs::write(dir.path().join("c.txt"), b"c").expect("a file");
        let other = fs::OpenOptions::new().read(true).share_mode(FILE_SHARE_READ.0 | FILE_SHARE_DELETE.0).open(dir.path().join("c.txt")).expect("held");
        open_as(&format!("{base}/c.txt"), Open::Move).expect("held to move").rename(&into, "d.txt", Replace::Never).expect("moved while it is held");
        drop(other);
        assert_eq!(names_in(dir.path()), ["b.txt", "d.txt"]);
    }

    // Nothing a PC's files ops run deletes for good: no call removes a file or a folder, and the one disposition, set in `dispose`, is set only
    // for `discard` and `unmake_sylo_folder`. The Recycle Bin is the system's own.
    #[test]
    fn nothing_deletes_for_good() {
        const REMOVALS: [&str; 10] = [
            "remove_file",
            "remove_dir",
            "DeleteFile",
            "RemoveDirectory",
            "FILE_DELETE_ON_CLOSE",
            "FileDisposition",
            "FILE_DISPOSITION",
            "NtDeleteFile",
            "SHFileOperation",
            "MOVEFILE_DELAY_UNTIL_REBOOT",
        ];
        let code = |source: &'static str| source.split("#[cfg(test)]\nmod tests").next().expect("the module's code");
        let own = code(include_str!("files.rs"));
        let (before, rest) = own.split_once("    fn dispose(&self)").expect("dispose");
        let (dispose, after) = rest.split_once("\n    }\n").expect("dispose's end");
        assert!(dispose.contains("FileDispositionInfoEx") && dispose.contains("FileDispositionInfo,"), "dispose deletes through its handle");
        let outside = format!("{before}{after}");
        let body = |start: &str, end: &str| outside.split_once(start).and_then(|(_, rest)| rest.split_once(end)).map(|(body, _)| body.to_owned());
        let callers = [body("    fn discard(self)", "\n    }\n"), body("pub fn unmake_sylo_folder(", "\n}\n")];
        assert!(callers.iter().all(|caller| caller.as_ref().is_some_and(|caller| caller.matches(".dispose()").count() == 1)), "{callers:?}");
        assert_eq!(outside.matches("dispose()").count(), 2, "and nothing else calls it");
        let sequences = code(include_str!("../../../host-core/src/pc_files.rs"));
        let vaults = code(include_str!("../../../host-core/src/pc_vaults.rs"));
        let exec = include_str!("../exec.rs");
        let executors =
            exec.split("// The files ops on a PC (`pc_files`)").nth(1).and_then(|rest| rest.split("\nstruct Pending").next()).expect("a PC's executors");
        for removal in REMOVALS {
            assert!(!outside.contains(removal), "{removal} in windows/files.rs outside dispose");
            assert!(!sequences.contains(removal), "{removal} in pc_files.rs");
            assert!(!vaults.contains(removal), "{removal} in pc_vaults.rs");
            assert!(!executors.contains(removal), "{removal} in a PC's files executors");
        }
    }

    // On this PC's own disk a vault is told from its folder's listing: a real `.obsidian` folder makes one, a hidden one too, and a junction of that
    // name, which Obsidian would follow, doesn't, as rule 86 asks for a folder and no link.
    #[test]
    fn a_real_obsidian_folder_makes_a_vault_and_a_junction_of_that_name_does_not() {
        let dir = TempDir::new("pc-vaults-is");
        let (home, reach) = as_home(&dir);
        let at = |relative: &str| relative.split('/').fold(dir.path().to_path_buf(), |path, name| path.join(name));
        for folder in ["Notes/.obsidian", "Hidden/.obsidian", "Linked", "Settings", "Plain"] {
            fs::create_dir_all(at(folder)).expect("a folder");
        }
        attrib("+h", &at("Hidden/.obsidian"));
        junction(&at("Settings"), &at("Linked/.obsidian"));
        let vault = |name: &str| pc_vaults::is_vault(&Local, &reach, &format!("{home}/{name}"));
        assert_eq!(vault("Notes"), Some(true));
        assert_eq!(vault("Hidden"), Some(true), "a hidden one");
        assert_eq!(vault("Linked"), Some(false), "a junction");
        assert_eq!(vault("Plain"), Some(false));
        assert_eq!(vault("None"), Some(false));
    }

    // The guard's one file is read from a real vault one name at a time, through no link: a junction at `dataview` leaves the words unknown, and so
    // does a hidden `.obsidian`.
    #[test]
    fn the_settings_file_is_read_in_a_real_vault_and_a_junction_or_a_hidden_folder_on_the_way_leaves_it_unknown() {
        let dir = TempDir::new("pc-vaults-settings");
        let (home, reach) = as_home(&dir);
        let at = |relative: &str| relative.split('/').fold(dir.path().to_path_buf(), |path, name| path.join(name));
        let words = br#"{"inlineJsQueryPrefix":"$>"}"#;
        for folder in ["Notes/.obsidian/plugins/dataview", "Hidden/.obsidian/plugins/dataview", "Linked/.obsidian/plugins", "Elsewhere"] {
            fs::create_dir_all(at(folder)).expect("a folder");
        }
        for file in ["Notes/.obsidian/plugins/dataview/data.json", "Hidden/.obsidian/plugins/dataview/data.json", "Elsewhere/data.json"] {
            fs::write(at(file), words).expect("a file");
        }
        attrib("+h", &at("Hidden/.obsidian"));
        junction(&at("Elsewhere"), &at("Linked/.obsidian/plugins/dataview"));
        let read = |vault: &str| pc_vaults::settings(&Local, &reach, &format!("{home}/{vault}"), MAX_SETTINGS);
        assert_eq!(read("Notes"), Settings::Read(words.to_vec()));
        assert_eq!(read("Linked"), Settings::Unknown, "a junction at `dataview`");
        assert_eq!(read("Hidden"), Settings::Unknown, "a hidden `.obsidian`");
        fs::remove_file(at("Notes/.obsidian/plugins/dataview/data.json")).expect("the file taken away");
        assert_eq!(read("Notes"), Settings::Absent);
    }

    /// A file of `bytes` made in a temporary folder `name` and held for its data, with the canonical path it is at.
    fn held_data(name: &str, bytes: &[u8]) -> (TempDir, std::path::PathBuf, String, Held) {
        let dir = TempDir::new(name);
        let path = dir.path().join("a.bin");
        fs::write(&path, bytes).expect("a file");
        let canonical = canonical_of(&path);
        let held = open_as(&canonical, Open::Data).expect("held for its data");
        (dir, path, canonical, held)
    }

    fn read_all_at(held: &mut Held, offset: u64, length: usize) -> Vec<u8> {
        let mut into = vec![0_u8; length];
        let mut done = 0;
        while done < length {
            let read = held.read_at(offset + done as u64, &mut into[done..]).expect("read");
            if read == 0 {
                break;
            }
            done += read;
        }
        into.truncate(done);
        into
    }

    #[test]
    fn another_handles_same_size_write_shows_in_the_held_handles_last_write_time_at_once() {
        let (_dir, path, _, held) = held_data("pc-files-other-write", b"0123456789");
        let before = held.facts().expect("facts");
        std::thread::sleep(Duration::from_millis(50));
        let mut other = fs::OpenOptions::new().write(true).open(&path).expect("another handle");
        io::Write::write_all(&mut other, b"abcdefghij").expect("overwritten at the same size");
        let after = held.facts().expect("facts");
        assert_eq!(after.size, before.size);
        assert_ne!(after.written, before.written, "the write shows while the other handle is still open");
        drop(other);
    }

    #[test]
    fn a_file_compressed_by_the_system_reads_as_its_real_bytes() {
        let dir = TempDir::new("pc-files-wof");
        let path = dir.path().join("a.bin");
        let bytes: Vec<u8> = (0..65_536_u32).map(|n| (n / 64 % 251) as u8).collect();
        fs::write(&path, &bytes).expect("a file");
        let packed = Command::new("compact").arg("/c").arg("/exe:xpress4k").arg(&path).output().expect("compact runs");
        assert!(packed.status.success(), "{}", String::from_utf8_lossy(&packed.stdout));
        let canonical = canonical_of(&path);
        let facts = open_as(&canonical, Open::Facts).expect("facts").facts().expect("facts");
        assert!(!facts.link && !facts.away, "{facts:?}");
        let mut held = open_as(&canonical, Open::Data).expect("held for its data");
        // Measured: the filter hides its reparse point from a handle opened on it (no tag), and serves the real bytes.
        assert_eq!(read_all_at(&mut held, 0, bytes.len()), bytes);
        assert_eq!(read_all_at(&mut held, 4_096, 100), bytes[4_096..4_196]);
    }

    #[test]
    fn any_part_is_read_at_any_offset_and_again() {
        let bytes: Vec<u8> = (0..1_000_u32).map(|n| (n % 251) as u8).collect();
        let (_dir, _, _, mut held) = held_data("pc-files-read-at", &bytes);
        assert_eq!(read_all_at(&mut held, 600, 100), bytes[600..700]);
        assert_eq!(read_all_at(&mut held, 0, 100), bytes[..100]);
        assert_eq!(read_all_at(&mut held, 600, 100), bytes[600..700]);
        assert_eq!(read_all_at(&mut held, 950, 100), bytes[950..]);
        assert_eq!(held.read_at(1_000, &mut [0_u8; 4]).expect("at the end"), 0);
    }

    #[test]
    fn an_append_changes_the_size_and_the_rest_still_reads() {
        let (_dir, path, _, mut held) = held_data("pc-files-append", b"0123456789");
        let before = held.facts().expect("facts");
        fs::OpenOptions::new().append(true).open(&path).and_then(|mut file| io::Write::write_all(&mut file, b"abc")).expect("appended");
        let after = held.facts().expect("facts");
        assert_eq!((before.size, after.size), (10, 13));
        assert_eq!(read_all_at(&mut held, 8, 10), b"89abc");
    }

    #[test]
    fn a_file_renamed_or_deleted_under_the_handle_still_reads() {
        let (dir, path, _, mut held) = held_data("pc-files-gone", b"0123456789");
        let moved = dir.path().join("b.bin");
        fs::rename(&path, &moved).expect("renamed under the handle");
        assert_eq!(read_all_at(&mut held, 2, 4), b"2345");
        fs::remove_file(&moved).expect("deleted under the handle");
        assert_eq!(read_all_at(&mut held, 5, 5), b"56789");
        assert_eq!(held.facts().expect("facts").size, 10);
    }

    #[test]
    fn a_folder_holding_a_held_file_refuses_a_rename_while_it_is_held() {
        let dir = TempDir::new("pc-files-folder-held");
        let folder = dir.path().join("Docs");
        fs::create_dir(&folder).expect("a folder");
        fs::write(folder.join("a.bin"), b"x").expect("a file");
        let held = open_as(&canonical_of(&folder.join("a.bin")), Open::Data).expect("held for its data");
        assert!(fs::rename(&folder, dir.path().join("Moved")).is_err(), "NTFS moves no folder with a handle open inside it");
        drop(held);
        fs::rename(&folder, dir.path().join("Moved")).expect("moved once it is let go");
    }

    #[test]
    fn a_file_another_program_holds_without_sharing_reading_is_held_for_its_facts_alone() {
        use std::os::windows::fs::OpenOptionsExt as _;

        let dir = TempDir::new("pc-files-no-share");
        let path = dir.path().join("a.bin");
        fs::write(&path, b"secret").expect("a file");
        let exclusive = fs::OpenOptions::new().read(true).write(true).share_mode(0).open(&path).expect("opened without sharing");
        let canonical = canonical_of(&path);
        assert!(open_as(&canonical, Open::Data).is_err(), "a data open is a sharing violation");
        assert_eq!(open_as(&canonical, Open::Facts).expect("attribute-only opens are exempt from share checks").facts().expect("facts").size, 6);
        drop(exclusive);
        assert!(open_as(&canonical, Open::Data).is_ok());
    }

    #[test]
    fn read_at_on_a_handle_not_held_for_data_is_permission_denied() {
        let (dir, _, canonical, _) = held_data("pc-files-read-at-facts", b"0123456789");
        let folder = canonical_of(dir.path());
        for (path, how) in [(&canonical, Open::Facts), (&canonical, Open::Contents), (&folder, Open::Contents), (&folder, Open::Into), (&canonical, Open::Move)]
        {
            let mut held = open_as(path, how).expect("held");
            assert_eq!(held.read_at(0, &mut [0_u8; 4]).expect_err("refused").kind(), ErrorKind::PermissionDenied, "{how:?}");
        }
    }

    #[test]
    fn a_unix_socket_file_is_no_link_and_has_no_bytes() {
        use windows::Win32::Networking::WinSock::{
            ADDRESS_FAMILY, AF_UNIX, SOCK_STREAM, SOCKADDR, SOCKADDR_UN, WSADATA, WSAStartup, bind, closesocket, socket,
        };

        let dir = TempDir::new("pc-files-socket");
        let path = dir.path().join("s.sock");
        let text = path.to_str().expect("a Unicode path");
        assert!(text.len() < 108, "{text}");
        let mut address = SOCKADDR_UN { sun_family: ADDRESS_FAMILY(AF_UNIX), sun_path: [0; 108] };
        for (slot, byte) in address.sun_path.iter_mut().zip(text.bytes()) {
            *slot = byte.cast_signed();
        }
        let mut data = WSADATA::default();
        // SAFETY: room for the structure the call fills; version 2.2 as the system documents.
        assert_eq!(unsafe { WSAStartup(0x0202, &raw mut data) }, 0);
        // SAFETY: plain arguments; the socket is closed below.
        let made = unsafe { socket(i32::from(AF_UNIX), SOCK_STREAM, 0) }.expect("a socket");
        // SAFETY: an open socket and an address of the size the call is told, which lives through it.
        let bound = unsafe { bind(made, (&raw const address).cast::<SOCKADDR>(), size_of::<SOCKADDR_UN>() as i32) };
        // SAFETY: the socket just made, closed once.
        unsafe { closesocket(made) };
        assert_eq!(bound, 0, "bound");
        let facts = open_as(&format!("{}/s.sock", canonical_of(dir.path())), Open::Facts).expect("opens").facts().expect("facts");
        assert!(!facts.link && !facts.folder && facts.size == 0, "{facts:?}");
    }

    // How long the Obsidian ops' walks take on this PC's own disk, through handles, at a Mac's limits: a search of a vault of 5000 notes, every one
    // read, and the links walk of a vault of 40000 entries, each within its op's budget (a search's, and a write's, which walks the links). By hand,
    // as making the vault takes a while: `cargo test -p sylo-desktop --release --lib obsidian_walks_take -- --ignored --nocapture`.
    #[test]
    #[ignore = "a timing on this PC's own disk, run by hand"]
    fn the_obsidian_walks_take_seconds_on_this_pcs_own_disk() {
        use crate::hands::obsidian::{self, MAX_DEPTH, MAX_ENTRIES, MAX_HITS, MAX_NOTES, MAX_SEARCH_NOTE};
        use crate::hands::ops;
        use crate::hands::queue::Stop;
        const FOLDERS: usize = 200;
        let dir = TempDir::new("pc-obsidian-timing");
        let (home, reach) = as_home(&dir);
        let vault = dir.path().join("Notes");
        fs::create_dir_all(vault.join(".obsidian")).expect("a vault");
        for folder in 0..FOLDERS {
            fs::create_dir(vault.join(format!("{folder:03}"))).expect("a folder");
        }
        // With `.obsidian` and the folders, 40000 entries in all, the walks' most, of which 5000 notes of about 2 KB that each hold the word sought.
        let note = format!("{}tomatoes\n", "# Day\nWatered the garden, then planned the week: seeds, soil and the shed.\n".repeat(26));
        for file in 0..MAX_ENTRIES - 1 - FOLDERS {
            let folder = vault.join(format!("{:03}", file % FOLDERS));
            let (name, text) = if file < MAX_NOTES { (format!("Day {file}.md"), note.as_str()) } else { (format!("scan {file}.png"), "") };
            fs::write(folder.join(name), text).expect("a file");
        }
        let root = format!("{home}/Notes");
        let walk = pc_vaults::NoteLimits { entries: MAX_ENTRIES, notes: MAX_NOTES, depth: MAX_DEPTH };
        let not_stopped = || None::<Stop>;
        let started = Instant::now();
        let walked = pc_vaults::notes(&Local, &reach, &root, &walk, &|_| true, &never).expect("the vault walked");
        let notes = walked.notes.into_iter().map(|note| obsidian::Note { path: note.path, rel: note.rel, size: note.size, changed: note.changed }).collect();
        let walked = obsidian::Walk { notes, cut: walked.cut, waiting: walked.waiting, waiting_folders: walked.waiting_folders };
        let read = |path: &str| pc_vaults::note_text(&Local, &reach, path, MAX_SEARCH_NOTE);
        let found = obsidian::search_in(walked, &read, &obsidian::Query::of("tomatoes"), MAX_HITS, &not_stopped).expect("searched");
        let searched = started.elapsed();
        assert_eq!((found.hits.len() + found.more, found.cut), (MAX_NOTES, false), "every note walked and read");
        let started = Instant::now();
        let links = pc_vaults::vault_links(&Local, &reach, std::slice::from_ref(&root), &LIMITS, &walk);
        let linked = started.elapsed();
        assert!(links.cut_vaults().is_empty(), "every entry walked");
        println!("a search of {MAX_NOTES} notes: {searched:?}; the links walk of {MAX_ENTRIES} entries: {linked:?}");
        let budget = |op: &str| Duration::from_millis(ops::find(op).expect("an op").budget_ms);
        assert!(searched < budget("obsidian_search") && linked < budget("obsidian_write"), "{searched:?} {linked:?}");
    }
}
