//! A Mac's backups told to leave a folder out: Time Machine's own mark (`NSURLIsExcludedFromBackupKey`, through Core Foundation's
//! `kCFURLIsExcludedFromBackupKey`, declared here: the `core-foundation` crate as pinned declares it only behind a feature this app leaves off, so
//! no crate or feature is added for one constant), set on the folder itself, so it holds for everything in it and stays with the folder wherever it is. It is the
//! system's sticky exclusion (no list of `tmutil`'s, nothing that needs an administrator). Another backup tool reads no such mark, and the chats
//! spec promises it nothing (What doesn't hold).
#![allow(unsafe_code)]

use std::io;
use std::path::Path;

use core_foundation::base::TCFType;
use core_foundation::boolean::CFBoolean;
use core_foundation::string::CFStringRef;
use core_foundation::url::{CFURL, CFURLSetResourcePropertyForKey};

// SAFETY: Core Foundation's declaration, as CFURL.h gives it (macOS 10.8 and later, far below what this app needs): a constant string the framework
// owns for the life of the program. The framework is linked already (`core-foundation`'s `link`).
#[link(name = "CoreFoundation", kind = "framework")]
unsafe extern "C" {
    static kCFURLIsExcludedFromBackupKey: CFStringRef;
}

/// Marks the folder `folder` (which is there) as one Time Machine leaves out.
///
/// # Errors
/// When the folder has no file URL, or the system refused the mark.
pub fn leave_out(folder: &Path) -> io::Result<()> {
    let url = CFURL::from_path(folder, true).ok_or_else(|| io::Error::other("no file URL for the folder"))?;
    let yes = CFBoolean::true_value();
    // SAFETY: `url` and `yes` are live references for the call; the key is a constant Core Foundation exports for the life of the program; a null
    // error pointer asks for no error object, as the call allows.
    let set = unsafe { CFURLSetResourcePropertyForKey(url.as_concrete_TypeRef(), kCFURLIsExcludedFromBackupKey, yes.as_CFTypeRef(), std::ptr::null_mut()) };
    if set == 0 { Err(io::Error::other("the system refused to leave the folder out of backups")) } else { Ok(()) }
}

/// Whether Time Machine leaves `path` out: the extended attribute its mark writes. For the tests.
#[cfg(test)]
pub fn left_out(path: &Path) -> bool {
    use std::os::unix::ffi::OsStrExt as _;
    let Ok(name) = std::ffi::CString::new(path.as_os_str().as_bytes()) else { return false };
    // SAFETY: two NUL-terminated strings alive for the call, no buffer (a size query), position 0 and no options.
    let size = unsafe { libc::getxattr(name.as_ptr(), c"com.apple.metadata:com_apple_backup_excludeItem".as_ptr(), std::ptr::null_mut(), 0, 0, 0) };
    size > 0
}
