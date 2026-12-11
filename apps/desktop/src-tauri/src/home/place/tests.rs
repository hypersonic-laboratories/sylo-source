use std::fs;
use std::path::{Path, PathBuf};

use super::{Disks, FILE, Refused, System, Volume, check, forget, may_choose, on_a_drive, read, remove_empty, root_in, settle};
use crate::hands::testing::TempDir;
use crate::home::Places;

/// Any drive a test asks for.
struct Drive {
    volume: Option<Volume>,
    links: Vec<PathBuf>,
}

impl Disks for Drive {
    fn volume(&self, _: &Path) -> Option<Volume> {
        self.volume.clone()
    }

    fn is_link(&self, path: &Path) -> bool {
        self.links.iter().any(|link| link == path)
    }
}

fn drive(format: &str, local: bool, free: u64) -> Drive {
    Drive { volume: Some(Volume { local, format: String::from(format), free }), links: Vec::new() }
}

fn ntfs() -> Drive {
    drive("NTFS", true, 50_000_000_000)
}

/// A folder on no real drive of this test's, for what is refused before anything is looked at on it.
const PICKED: &str = r"Z:\Picked";

#[test]
fn the_home_goes_in_a_folder_of_its_own_unless_the_person_picked_one_called_that() {
    assert_eq!(root_in(Path::new(r"D:\")), Path::new(r"D:\Sylo\home"));
    assert_eq!(root_in(Path::new(r"D:\Stuff")), Path::new(r"D:\Stuff\Sylo\home"));
    assert_eq!(root_in(Path::new(r"D:\sylo")), Path::new(r"D:\sylo\home"));
}

#[test]
fn ntfs_and_refs_hold_a_sylo_and_no_other_format_does() {
    let root = Path::new(r"Z:\Picked\Sylo\home");
    assert_eq!(check(Path::new(PICKED), &ntfs(), &[]).as_deref(), Ok(root));
    assert_eq!(check(Path::new(PICKED), &drive("ReFS", true, 50_000_000_000), &[]).as_deref(), Ok(root));
    for format in ["exFAT", "FAT32", "FAT", "", "ntfs-3g"] {
        assert_eq!(check(Path::new(PICKED), &drive(format, true, 50_000_000_000), &[]), Err(Refused::NoPermissions), "{format}");
    }
}

#[test]
fn only_a_drive_of_this_pc_holds_a_sylo() {
    assert_eq!(check(Path::new(PICKED), &drive("NTFS", false, 50_000_000_000), &[]), Err(Refused::NotLocal), "a network drive");
    assert_eq!(check(Path::new(PICKED), &Drive { volume: None, links: Vec::new() }, &[]), Err(Refused::NotLocal), "a drive that isn't there");
    for path in [r"\\server\share\Sylo", r"\\?\D:\Sylo", r"\\.\D:\Sylo", "Sylo", r"D:Sylo", r"\Sylo"] {
        assert!(!on_a_drive(Path::new(path)), "{path}");
        assert_eq!(check(Path::new(path), &ntfs(), &[]), Err(Refused::NotLocal), "{path}");
    }
}

#[test]
fn a_folder_a_sync_client_copies_is_refused() {
    let onedrive = PathBuf::from(r"C:\Users\ana\Work Files");
    assert_eq!(check(Path::new(r"C:\Users\ana\work files\Stuff"), &ntfs(), std::slice::from_ref(&onedrive)), Err(Refused::Synced), "a variable's folder");
    for path in [r"C:\Users\ana\OneDrive\Stuff", r"D:\OneDrive - Example\Stuff", r"D:\Dropbox", r"D:\Google Drive\Stuff", r"C:\Users\ana\iCloudDrive"] {
        assert_eq!(check(Path::new(path), &ntfs(), &[]), Err(Refused::Synced), "{path}");
    }
    assert!(check(Path::new(r"D:\Work Files"), &ntfs(), std::slice::from_ref(&onedrive)).is_ok(), "the same name elsewhere");
}

#[test]
fn a_link_anywhere_on_the_way_is_refused() {
    for link in [r"Z:\Picked", r"Z:\Picked\Sylo", r"Z:\Picked\Sylo\home"] {
        let linked = Drive { links: vec![PathBuf::from(link)], ..ntfs() };
        assert_eq!(check(Path::new(PICKED), &linked, &[]), Err(Refused::Link), "{link}");
    }
}

#[test]
fn a_path_the_runtime_cant_use_is_refused() {
    let long = format!(r"Z:\{}", "x".repeat(140));
    assert_eq!(check(Path::new(&long), &ntfs(), &[]), Err(Refused::Odd), "too long for its databases");
    assert_eq!(check(Path::new(r"Z:\a=b"), &ntfs(), &[]), Err(Refused::Odd), "workerd's command line can't carry it");
}

#[test]
fn a_drive_needs_the_margin_free() {
    let margin = 1_073_741_824;
    assert_eq!(check(Path::new(PICKED), &drive("NTFS", true, margin - 1), &[]), Err(Refused::NoRoom));
    assert!(check(Path::new(PICKED), &drive("NTFS", true, margin), &[]).is_ok());
}

#[test]
fn a_folder_that_holds_a_home_is_taken_and_an_empty_one_isnt() {
    let dir = TempDir::new("home-place");
    let root = dir.path().join("Sylo").join("home");
    fs::create_dir_all(&root).expect("made");
    assert_eq!(check(dir.path(), &ntfs(), &[]).as_deref(), Ok(root.as_path()), "empty");
    fs::write(root.join("device.json"), b"{}").expect("written");
    assert_eq!(check(dir.path(), &ntfs(), &[]), Err(Refused::Taken));
}

#[test]
fn settling_makes_the_folder_and_the_note_and_the_home_follows_them() {
    let dir = TempDir::new("home-place");
    let (data, picked) = (dir.path().join("data"), dir.path().join("picked"));
    fs::create_dir_all(&picked).expect("made");
    let places = settle(&data, &picked, &ntfs()).expect("settled");
    let root = picked.join("Sylo").join("home");
    assert_eq!(places.root(), root);
    assert!(root.is_dir());
    assert!(places.is_chosen());
    assert!(!places.away());
    assert_eq!(places.keys(), Some(data.join("keys")), "the keys' folder stays with the app");
    assert_eq!(read(&data).expect("read"), Some(root.clone()));
    assert!(private_to_this_person(&root), "the folder is the person's alone");
}

fn private_to_this_person(folder: &Path) -> bool {
    crate::home::private::look(folder).is_ok_and(|found| found.own && found.private)
}

#[test]
fn nothing_is_left_of_a_place_it_refused() {
    let dir = TempDir::new("home-place");
    let (data, picked) = (dir.path().join("data"), dir.path().join("picked"));
    fs::create_dir_all(&picked).expect("made");
    assert_eq!(settle(&data, &picked, &drive("exFAT", true, 50_000_000_000)).err(), Some(Refused::NoPermissions));
    assert!(!data.join(FILE).exists());
    assert_eq!(fs::read_dir(&picked).expect("there").count(), 0);
}

#[test]
fn no_note_is_the_usual_folder_and_a_bad_one_is_never_taken_for_none() {
    let dir = TempDir::new("home-place");
    assert_eq!(read(dir.path()).expect("no note"), None);
    for bad in [
        &b"not json"[..],
        br#"{"root":"\\\\server\\share\\home"}"#,
        br#"{"root":"\\\\?\\D:\\Sylo\\home"}"#,
        br#"{"root":"D:\\Documents"}"#,
        br#"{"root":"home"}"#,
        br#"{"root":"D:\\Sylo\\home","other":1}"#,
    ] {
        fs::write(dir.path().join(FILE), bad).expect("written");
        assert!(read(dir.path()).is_err(), "{}", String::from_utf8_lossy(bad));
    }
    fs::write(dir.path().join(FILE), vec![b' '; 5000]).expect("written");
    assert!(read(dir.path()).is_err(), "too long");
}

#[test]
fn a_take_in_asks_only_while_nothing_of_a_home_is_here() {
    let dir = TempDir::new("home-place");
    let places = Places::under(dir.path());
    assert!(may_choose(&places), "nothing here");
    fs::create_dir_all(places.root()).expect("made");
    assert!(may_choose(&places), "a folder left by a cancel");
    for found in [places.device(), places.root().join(crate::home::take_in::FILE)] {
        fs::write(&found, b"{}").expect("written");
        assert!(!may_choose(&places), "{}", found.display());
        fs::remove_file(&found).expect("removed");
    }
    fs::create_dir_all(places.objects()).expect("made");
    assert!(!may_choose(&places), "a runtime's storage");
    assert!(!may_choose(&Places::chosen(dir.path(), dir.path().join("elsewhere").join("home"))), "already chosen");
}

#[test]
fn a_cancel_forgets_the_place_and_never_removes_what_it_didnt_make() {
    let dir = TempDir::new("home-place");
    let (data, picked) = (dir.path().join("data"), dir.path().join("picked"));
    fs::create_dir_all(&picked).expect("made");
    let places = settle(&data, &picked, &ntfs()).expect("settled");
    fs::write(picked.join("theirs.txt"), b"a person's own").expect("written");
    forget(&places);
    assert!(!data.join(FILE).exists(), "the note is gone");
    assert!(!picked.join("Sylo").exists(), "the empty folders made for it are gone");
    assert!(picked.join("theirs.txt").exists(), "the folder the person picked stays");

    let places = settle(&data, &picked, &ntfs()).expect("settled again");
    fs::write(places.root().join("left.txt"), b"left").expect("written");
    forget(&places);
    assert!(!data.join(FILE).exists());
    assert!(places.root().join("left.txt").exists(), "a folder with something in it stays");
    remove_empty(Path::new(r"Z:\no\such\folder"));
}

#[test]
fn the_usual_folder_has_nothing_to_forget() {
    let dir = TempDir::new("home-place");
    let places = Places::under(dir.path());
    fs::create_dir_all(places.root()).expect("made");
    forget(&places);
    assert!(places.root().is_dir());
}

/// What no fake can say: the system's own answers on the drive this test runs on, which is a local one holding permissions, as every PC's and runner's is.
#[test]
fn the_real_system_reads_a_real_drive_and_a_real_link() {
    let dir = TempDir::new("home-place-real");
    let volume = System.volume(dir.path()).expect("the drive a temporary folder is on");
    assert!(volume.local);
    assert!(matches!(volume.format.as_str(), "NTFS" | "ReFS"), "{}", volume.format);
    assert!(volume.free > 0);
    assert_eq!(System.volume(&dir.path().join("not").join("made")).map(|found| found.format), Some(volume.format), "a folder yet to be made is on its drive");

    let (real, link) = (dir.path().join("real"), dir.path().join("link"));
    fs::create_dir(&real).expect("a folder");
    let made = std::process::Command::new("cmd").arg("/C").arg("mklink").arg("/J").arg(&link).arg(&real).output().expect("cmd runs");
    assert!(made.status.success());
    assert!(System.is_link(&link));
    assert!(!System.is_link(&real));
    assert!(!System.is_link(&dir.path().join("not").join("made")));
    assert_eq!(settle(&dir.path().join("data"), &link, &System).err(), Some(Refused::Link), "a junction, through the real calls");
    assert!(settle(&dir.path().join("data"), &real, &System).is_ok_and(|places| places.root().starts_with(&real)), "the folder it points at");
}
