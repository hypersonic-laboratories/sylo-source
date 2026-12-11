//! The system's own chooser on Windows, `IFileOpenDialog`, for a folder (where a person's Sylo lives, the home's `place_dialog`) or a file (the export
//! a Vault imports, `crypto_import_pick`): owned by the window, on a thread of its own in a COM apartment, and giving only a path of the file system.
//!
//! Every call below is the `windows` crate's binding of the Win32 function of that name, with the arguments its declaration takes.

#![allow(unsafe_code)]

use std::ffi::{OsString, c_void};
use std::os::windows::ffi::OsStringExt;
use std::path::PathBuf;

use windows::Win32::Foundation::HWND;
use windows::Win32::System::Com::{
    CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE, CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize,
};
use windows::Win32::UI::Shell::{
    FILEOPENDIALOGOPTIONS, FOS_DONTADDTORECENT, FOS_FILEMUSTEXIST, FOS_FORCEFILESYSTEM, FOS_NOCHANGEDIR, FOS_PATHMUSTEXIST, FOS_PICKFOLDERS, FileOpenDialog,
    IFileOpenDialog, SIGDN_FILESYSPATH,
};
use windows::core::HSTRING;

/// What the chooser is for.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Wanted {
    Folder,
    File,
}

/// What came of it.
#[derive(Debug, PartialEq, Eq)]
pub enum Chosen {
    /// The path of what the person chose, as the system wrote it.
    Path(PathBuf),
    /// They closed it, or it never showed.
    Nothing,
    /// They chose something the system gives no path of the file system for.
    Unreadable,
}

/// Shows the chooser for `wanted`, titled `title` and owned by the window `owner`, and waits for the person. On a thread of its own, as the chooser
/// needs one in a COM apartment and the caller's belongs to the app's pool.
pub fn choose(owner: Option<usize>, wanted: Wanted, title: &str) -> Chosen {
    let title = HSTRING::from(title);
    std::thread::spawn(move || in_apartment(owner, wanted, &title)).join().unwrap_or(Chosen::Nothing)
}

fn in_apartment(owner: Option<usize>, wanted: Wanted, title: &HSTRING) -> Chosen {
    // SAFETY: no reserved pointer, on this thread that has no apartment yet.
    if unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE) }.is_err() {
        return Chosen::Nothing;
    }
    let chosen = match shown(owner, wanted, title) {
        Ok(dialog) => read(path_of(&dialog)),
        Err(_) => Chosen::Nothing,
    };
    // SAFETY: the one balancing call, with the chooser's interfaces released by now.
    unsafe { CoUninitialize() };
    chosen
}

/// What the chooser adds to the system's own options: only items of the file system, the process's current folder left alone, and a path that
/// exists. A file chosen stays off the system's recent list, as the one file asked for is an export that holds every password it lists.
fn options(wanted: Wanted) -> FILEOPENDIALOGOPTIONS {
    match wanted {
        Wanted::Folder => FOS_PICKFOLDERS | FOS_FORCEFILESYSTEM | FOS_PATHMUSTEXIST | FOS_NOCHANGEDIR,
        Wanted::File => FOS_FORCEFILESYSTEM | FOS_NOCHANGEDIR | FOS_FILEMUSTEXIST | FOS_PATHMUSTEXIST | FOS_DONTADDTORECENT,
    }
}

/// The chooser once the person chose something: an error when they closed it (the system's `ERROR_CANCELLED`) or it couldn't show.
fn shown(owner: Option<usize>, wanted: Wanted, title: &HSTRING) -> windows::core::Result<IFileOpenDialog> {
    // SAFETY: the system's own class, in this thread's apartment.
    let dialog: IFileOpenDialog = unsafe { CoCreateInstance(&FileOpenDialog, None, CLSCTX_INPROC_SERVER) }?;
    // SAFETY: the interface just made, a plain value of flags, a string the call copies, and an owner that's a window or nothing. It runs its own loop.
    unsafe {
        dialog.SetOptions(dialog.GetOptions()? | options(wanted))?;
        dialog.SetTitle(title)?;
        dialog.Show(owner.map(|owner| HWND(owner as *mut c_void)))?;
    }
    Ok(dialog)
}

/// The file system's path of what `dialog` ended with, as wide text without its end.
fn path_of(dialog: &IFileOpenDialog) -> windows::core::Result<Vec<u16>> {
    // SAFETY: the chooser, which ended with a choice.
    let item = unsafe { dialog.GetResult() }?;
    // SAFETY: the item the chooser gave.
    let name = unsafe { item.GetDisplayName(SIGDN_FILESYSPATH) }?;
    // SAFETY: the name just given, nul-terminated, copied here, then freed once as the call's contract says.
    let wide = unsafe {
        let wide = name.as_wide().to_vec();
        CoTaskMemFree(Some(name.0.cast_const().cast::<c_void>()));
        wide
    };
    Ok(wide)
}

/// What a choice is to the app: the path the system gave, or unreadable when it gave none.
pub(super) fn read(path: windows::core::Result<Vec<u16>>) -> Chosen {
    match path {
        Ok(wide) if !wide.is_empty() => Chosen::Path(PathBuf::from(OsString::from_wide(&wide))),
        _ => Chosen::Unreadable,
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use std::os::windows::ffi::OsStrExt;
    use std::path::Path;

    use windows::Win32::Foundation::E_FAIL;
    use windows::Win32::UI::Shell::{
        FOS_ALLOWMULTISELECT, FOS_DONTADDTORECENT, FOS_FILEMUSTEXIST, FOS_FORCEFILESYSTEM, FOS_NOCHANGEDIR, FOS_PATHMUSTEXIST, FOS_PICKFOLDERS,
    };

    use super::{Chosen, Wanted, choose, options, read};

    /// `path` as the chooser gives it: wide text without its end.
    pub(crate) fn given(path: &Path) -> Vec<u16> {
        path.as_os_str().encode_wide().collect()
    }

    #[test]
    fn a_folder_or_one_file_that_exists_and_only_of_the_file_system() {
        let folder = options(Wanted::Folder);
        assert_eq!(folder, FOS_PICKFOLDERS | FOS_FORCEFILESYSTEM | FOS_PATHMUSTEXIST | FOS_NOCHANGEDIR, "the folder picker is as it was");
        let file = options(Wanted::File);
        assert_eq!(file, FOS_FORCEFILESYSTEM | FOS_NOCHANGEDIR | FOS_FILEMUSTEXIST | FOS_PATHMUSTEXIST | FOS_DONTADDTORECENT);
        assert_eq!(file.0 & FOS_PICKFOLDERS.0, 0, "a file, not a folder");
        assert_eq!((file | folder).0 & FOS_ALLOWMULTISELECT.0, 0, "one at a time");
    }

    #[test]
    fn a_choice_is_its_path_as_the_system_wrote_it_or_unreadable() {
        let path = Path::new(r"C:\Users\Zoë\Mis documentos\書類\export (1).csv");
        assert_eq!(read(Ok(given(path))), Chosen::Path(path.to_path_buf()));
        // An unpaired surrogate is a name Windows takes, and it stays as written: whether the app can use it is the caller's to say.
        let odd: Vec<u16> = r"C:\x".encode_utf16().chain([0xD800]).collect();
        let Chosen::Path(kept) = read(Ok(odd)) else { panic!("a path") };
        assert!(kept.to_str().is_none());
        assert_eq!(read(Ok(Vec::new())), Chosen::Unreadable, "an empty name");
        assert_eq!(read(Err(E_FAIL.into())), Chosen::Unreadable, "no path of the file system");
    }

    #[test]
    #[ignore = "shows the system's chooser on the desktop: run by hand, pick a file, then a folder, then press Cancel"]
    fn the_real_chooser_gives_what_the_person_picks() {
        let Chosen::Path(file) = choose(None, Wanted::File, "Pick any file") else { panic!("a file") };
        assert!(file.is_file(), "{}", file.display());
        let Chosen::Path(folder) = choose(None, Wanted::Folder, "Pick any folder") else { panic!("a folder") };
        assert!(folder.is_dir(), "{}", folder.display());
        assert_eq!(choose(None, Wanted::File, "Press Cancel"), Chosen::Nothing);
    }
}
