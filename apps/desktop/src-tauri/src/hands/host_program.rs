//! Which program the native messaging host manifest may name on Linux. Chrome starts that program as the person whenever the Sylo extension
//! connects, and hands it the extension's pairing codes, so the path must be one only the person (or root) can change.
//!
//! An AppImage runs from a mount under `/tmp` (`/tmp/.mount_SyloXXXXXX/usr/bin/sylo-desktop`, or `/tmp/appimage_extracted_<hash>/` with no FUSE):
//! a path that vanishes when the app closes and sits in a folder anyone can write to, so another user could put a program there. For an AppImage the
//! manifest names a symlink in the app's own data folder (0700, the person's) to the image file itself, which is self-contained and starts the host
//! from where the person keeps it. Whatever the manifest names, the file and every folder above it must belong to the person or root and be
//! writable by neither group nor others; where that is not so, no manifest is written.

use std::fs;
use std::os::unix::fs::{DirBuilderExt, MetadataExt, PermissionsExt, symlink};
use std::path::{Path, PathBuf};

/// The symlink's name in the data folder.
const LINK: &str = "sylo-desktop";

/// The person: their user id and group id, as the owner of this process's own `/proc` entry, and whether their group is a private one. Debian, Ubuntu and
/// Fedora give each person a group of their own with their own number and make their folders group-writable (umask 002), so a folder writable by that group
/// is writable by the person alone; with any other primary group, a group write bit is somebody else's.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Person {
    uid: u32,
    gid: u32,
    private_group: bool,
}

fn person() -> Option<Person> {
    let meta = fs::metadata("/proc/self").ok()?;
    Some(Person { uid: meta.uid(), gid: meta.gid(), private_group: meta.uid() == meta.gid() })
}

impl Person {
    /// Whether a file or folder with this owner, group and mode can be changed by no one but this person and root.
    fn alone_on(self, owner: u32, group: u32, mode: u32) -> bool {
        let group_ok = mode & 0o020 == 0 || (self.private_group && group == self.gid);
        (owner == self.uid || owner == 0) && mode & 0o002 == 0 && group_ok
    }
}

/// Whether `path` is changeable by nobody but `me` and root: it and each folder above it down to `floor` (the root of the checked chain, below
/// which nothing is looked at) belongs to `me` or root and has no write bit for others, nor for a group that is not `me`'s own private one. A sticky
/// world-writable folder such as `/tmp` is not.
fn only_theirs(path: &Path, me: Person, floor: &Path) -> bool {
    path.ancestors()
        .take_while(|folder| folder.starts_with(floor))
        .all(|folder| fs::metadata(folder).is_ok_and(|meta| me.alone_on(meta.uid(), meta.gid(), meta.permissions().mode())))
}

/// Why no program is named, for the log (as the number of each).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Why {
    /// The person could not be told from `/proc`.
    NoPerson = 1,
    /// An AppImage run that names no image, or a path that is not absolute.
    NoImage = 2,
    /// The file is not there, or not a file.
    NotAFile = 3,
    /// The file or a folder above it can be changed by somebody else.
    NotTheirs = 4,
    /// The app's data folder is not known, or cannot hold a private folder of the person's.
    NoFolder = 5,
    /// The link could not be made.
    NoLink = 6,
}

/// A private folder of the person's, made as needed and held to 0700, or None when it cannot be one.
fn private_folder(folder: &Path, me: Person, floor: &Path) -> Option<()> {
    fs::DirBuilder::new().recursive(true).mode(0o700).create(folder).ok()?;
    let meta = fs::metadata(folder).ok()?;
    if meta.uid() != me.uid {
        return None;
    }
    if meta.permissions().mode() & 0o077 != 0 {
        fs::set_permissions(folder, fs::Permissions::from_mode(0o700)).ok()?;
    }
    only_theirs(folder, me, floor).then_some(())
}

/// Points `link` at `target` through a new symlink renamed over the old one, and leaves it alone when it already does.
fn point(link: &Path, target: &Path) -> Option<()> {
    if fs::read_link(link).is_ok_and(|have| have == target) {
        return Some(());
    }
    let temp = link.with_extension(format!("{}.tmp", std::process::id()));
    let _ = fs::remove_file(&temp);
    symlink(target, &temp).ok()?;
    if fs::rename(&temp, link).is_err() {
        let _ = fs::remove_file(&temp);
        return None;
    }
    Some(())
}

/// The program the manifest may name for the app running as `exe`, or why there is no safe one. `image` and `appdir` are the AppImage's
/// `APPIMAGE` and `APPDIR`; `folder` is where the symlink for an AppImage goes; `floor` is the top of the chain the ownership check reads (`/`).
pub fn program(exe: &Path, image: Option<&Path>, appdir: Option<&Path>, folder: Option<&Path>, floor: &Path) -> Result<PathBuf, Why> {
    program_as(person().ok_or(Why::NoPerson)?, exe, image, appdir, folder, floor)
}

fn program_as(me: Person, exe: &Path, image: Option<&Path>, appdir: Option<&Path>, folder: Option<&Path>, floor: &Path) -> Result<PathBuf, Why> {
    let in_image = appdir.is_some_and(|dir| exe.starts_with(dir));
    let target = match (in_image, image) {
        (true, Some(image)) if image.is_absolute() => fs::canonicalize(image).map_err(|_| Why::NotAFile)?,
        (true, _) => return Err(Why::NoImage),
        (false, _) => fs::canonicalize(exe).map_err(|_| Why::NotAFile)?,
    };
    if !fs::metadata(&target).is_ok_and(|meta| meta.is_file()) {
        return Err(Why::NotAFile);
    }
    if !only_theirs(&target, me, floor) {
        return Err(Why::NotTheirs);
    }
    if !in_image {
        return Ok(target);
    }
    let folder = folder.ok_or(Why::NoFolder)?;
    private_folder(folder, me, floor).ok_or(Why::NoFolder)?;
    let link = folder.join(LINK);
    point(&link, &target).ok_or(Why::NoLink)?;
    Ok(link)
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::os::unix::fs::{MetadataExt, PermissionsExt, symlink};
    use std::path::Path;

    use super::{Person, Why, program, program_as};

    fn program_ok(exe: &Path, image: Option<&Path>, appdir: Option<&Path>, folder: Option<&Path>, floor: &Path) -> Option<std::path::PathBuf> {
        program(exe, image, appdir, folder, floor).ok()
    }

    fn program_as_ok(me: Person, exe: &Path, image: Option<&Path>, appdir: Option<&Path>, folder: Option<&Path>, floor: &Path) -> Option<std::path::PathBuf> {
        program_as(me, exe, image, appdir, folder, floor).ok()
    }
    use crate::hands::testing::TempDir;

    fn dir(path: &Path, mode: u32) {
        fs::create_dir_all(path).unwrap();
        fs::set_permissions(path, fs::Permissions::from_mode(mode)).unwrap();
    }

    fn file(path: &Path) {
        fs::write(path, b"program").unwrap();
        fs::set_permissions(path, fs::Permissions::from_mode(0o755)).unwrap();
    }

    #[test]
    fn an_appimage_is_named_through_a_private_link_to_the_image_never_its_mount() {
        let temp = TempDir::new("host-program");
        let root = temp.path();
        fs::set_permissions(root, fs::Permissions::from_mode(0o755)).unwrap();
        dir(&root.join("apps"), 0o755);
        let image = root.join("apps").join("Sylo.AppImage");
        file(&image);
        let mount = Path::new("/tmp/.mount_SyloAB12");
        let exe = mount.join("usr/bin/sylo-desktop");
        let folder = root.join("data").join("im.sylo.desktop").join("host");
        let named = program_ok(&exe, Some(&image), Some(mount), Some(&folder), root).expect("a safe image");
        assert_eq!(named, folder.join("sylo-desktop"));
        assert_eq!(fs::read_link(&named).unwrap(), fs::canonicalize(&image).unwrap());
        assert!(!named.starts_with("/tmp/.mount_"));
        assert_eq!(fs::metadata(&folder).unwrap().permissions().mode() & 0o777, 0o700);
        assert_eq!(program_ok(&exe, Some(&image), Some(mount), Some(&folder), root), Some(named), "named again as it is");
    }

    #[test]
    fn a_moved_image_is_followed_by_the_link() {
        let temp = TempDir::new("host-moved");
        let root = temp.path();
        fs::set_permissions(root, fs::Permissions::from_mode(0o755)).unwrap();
        dir(&root.join("apps"), 0o755);
        let (first, second) = (root.join("apps").join("One.AppImage"), root.join("apps").join("Two.AppImage"));
        file(&first);
        file(&second);
        let mount = Path::new("/tmp/.mount_SyloAB12");
        let exe = mount.join("usr/bin/sylo-desktop");
        let folder = root.join("host");
        let named = program_ok(&exe, Some(&first), Some(mount), Some(&folder), root).unwrap();
        assert_eq!(program_ok(&exe, Some(&second), Some(mount), Some(&folder), root), Some(named.clone()));
        assert_eq!(fs::read_link(&named).unwrap(), fs::canonicalize(&second).unwrap());
    }

    #[test]
    fn an_image_in_a_folder_others_can_write_is_not_named() {
        let temp = TempDir::new("host-open");
        let root = temp.path();
        fs::set_permissions(root, fs::Permissions::from_mode(0o755)).unwrap();
        dir(&root.join("apps"), 0o777);
        let image = root.join("apps").join("Sylo.AppImage");
        file(&image);
        let mount = Path::new("/tmp/.mount_SyloAB12");
        let exe = mount.join("usr/bin/sylo-desktop");
        assert_eq!(program_ok(&exe, Some(&image), Some(mount), Some(&root.join("host")), root), None);
        // Group-writable is the person's own only where their group is a private one that this folder belongs to.
        fs::set_permissions(root.join("apps"), fs::Permissions::from_mode(0o775)).unwrap();
        let meta = fs::metadata(root.join("apps")).unwrap();
        let shared = Person { uid: meta.uid(), gid: meta.gid(), private_group: false };
        let private = Person { uid: meta.uid(), gid: meta.gid(), private_group: true };
        let host = root.join("host");
        assert_eq!(program_as_ok(shared, &exe, Some(&image), Some(mount), Some(&host), root), None, "group-writable, a group that is not theirs");
        assert!(program_as_ok(private, &exe, Some(&image), Some(mount), Some(&host), root).is_some(), "group-writable, their private group");
        let other_group = Person { gid: meta.gid().wrapping_add(1), ..private };
        assert_eq!(program_as_ok(other_group, &exe, Some(&image), Some(mount), Some(&host), root), None, "a private group, but not this folder's");
    }

    #[test]
    fn a_program_that_is_not_the_apps_own_to_name_is_not_named() {
        let temp = TempDir::new("host-refused");
        let root = temp.path();
        fs::set_permissions(root, fs::Permissions::from_mode(0o755)).unwrap();
        dir(&root.join("apps"), 0o755);
        let image = root.join("apps").join("Sylo.AppImage");
        file(&image);
        let mount = Path::new("/tmp/.mount_SyloAB12");
        let exe = mount.join("usr/bin/sylo-desktop");
        let folder = root.join("host");
        assert_eq!(program_ok(&exe, None, Some(mount), Some(&folder), root), None, "an AppImage run that names no image");
        assert_eq!(program_ok(&exe, Some(Path::new("Sylo.AppImage")), Some(mount), Some(&folder), root), None, "a relative image");
        assert_eq!(program_ok(&exe, Some(&image), Some(mount), None, root), None, "nowhere to keep the link");
        assert_eq!(program_ok(&root.join("apps").join("missing"), None, None, None, root), None, "no file");
        assert_eq!(program_ok(&root.join("apps"), None, None, None, root), None, "a folder");
    }

    #[test]
    fn it_says_why_there_is_no_program() {
        let temp = TempDir::new("host-why");
        let root = temp.path();
        fs::set_permissions(root, fs::Permissions::from_mode(0o755)).unwrap();
        dir(&root.join("apps"), 0o777);
        let image = root.join("apps").join("Sylo.AppImage");
        file(&image);
        let mount = Path::new("/tmp/.mount_SyloAB12");
        let exe = mount.join("usr/bin/sylo-desktop");
        assert_eq!(program(&exe, None, Some(mount), None, root), Err(Why::NoImage));
        assert_eq!(program(&root.join("none"), None, None, None, root), Err(Why::NotAFile));
        assert_eq!(program(&exe, Some(&image), Some(mount), None, root), Err(Why::NotTheirs));
        fs::set_permissions(root.join("apps"), fs::Permissions::from_mode(0o755)).unwrap();
        assert_eq!(program(&exe, Some(&image), Some(mount), None, root), Err(Why::NoFolder));
    }

    #[test]
    fn a_program_the_person_installed_is_named_as_it_is() {
        let temp = TempDir::new("host-plain");
        let root = temp.path();
        fs::set_permissions(root, fs::Permissions::from_mode(0o755)).unwrap();
        dir(&root.join("bin"), 0o755);
        let exe = root.join("bin").join("sylo-desktop");
        file(&exe);
        assert_eq!(program_ok(&exe, None, None, None, root), Some(fs::canonicalize(&exe).unwrap()));
        // A symlink in is followed to the file it is, which is the one that is checked.
        symlink(&exe, root.join("bin").join("other")).unwrap();
        assert_eq!(program_ok(&root.join("bin").join("other"), None, None, None, root), Some(fs::canonicalize(&exe).unwrap()));
        fs::set_permissions(&exe, fs::Permissions::from_mode(0o757)).unwrap();
        assert_eq!(program_ok(&exe, None, None, None, root), None, "writable by others");
    }

    #[test]
    fn the_tmp_folder_is_never_a_safe_place() {
        // A real chain up to `/`: `/tmp` is writable by everyone, whatever is made inside it.
        let temp = TempDir::new("host-tmp");
        let exe = temp.path().join("sylo-desktop");
        file(&exe);
        if temp.path().starts_with("/tmp") {
            assert_eq!(program_ok(&exe, None, None, None, Path::new("/")), None);
        }
    }
}
