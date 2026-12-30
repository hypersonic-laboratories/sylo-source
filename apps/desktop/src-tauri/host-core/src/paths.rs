//! Paths (rules 16, 23 and 24): resolving a path argument to a canonical path, whether a canonical path is protected, and which chosen folder
//! holds one. Canonical paths are absolute and `/`-separated, as on macOS, and the rules read them as text.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use crate::pc_paths;

// A PC's home is a drive path (`/C:/Users/ana`), which no Mac's is, so its paths are judged by the PC's rules. The host sets the home once, from
// the system, never from a path the model wrote; a build for a Mac holds no such branch.
fn of_a_pc(home: &str) -> bool {
    cfg!(any(windows, test, feature = "test-support")) && pc_paths::is_canonical(home)
}

/// Whether `path` is a canonical path as the rules read one: `/` followed by segments joined by `/`, none of them empty, `.` or `..`.
pub fn is_canonical(path: &str) -> bool {
    path.strip_prefix('/')
        .is_some_and(|rest| rest.split('/').all(|segment| !segment.is_empty() && segment != "." && segment != ".." && !segment.contains('\0')))
}

/// Whether `path` is `root` or inside it (rule 24): equal to it, or starting with it followed by `/`. Compared exactly: a folder written in
/// another case holds nothing, which refuses rather than allows.
pub fn within(path: &str, root: &str) -> bool {
    path == root || path.strip_prefix(root).is_some_and(|rest| rest.starts_with('/'))
}

/// The one place in the home folder's `Library` that rule 23 lets through: the folder Obsidian's own iCloud sync keeps its vaults in. A vault
/// is a folder directly in it.
const OBSIDIAN_ICLOUD: [&str; 4] = ["Library", "Mobile Documents", "iCloud~md~obsidian", "Documents"];

/// The folder a vault of Obsidian's iCloud container is directly in (rule 23), for a home folder.
pub fn obsidian_icloud_root(home: &str) -> String {
    format!("{home}/{}", OBSIDIAN_ICLOUD.join("/"))
}

/// Whether a canonical path is a vault of Obsidian's iCloud container, or inside one (rule 23): `~/Library/Mobile Documents/iCloud~md~obsidian/Documents/<vault>`
/// and below. The names are matched exactly, as the system writes them, so a path in another case, in a sibling container (`iCloud~com~other`)
/// or in `Documents` itself is not one, and nor is a hidden folder or file in a vault (`.obsidian`, `.trash`), which rule 23 still protects.
pub fn in_obsidian_icloud(path: &str, home: &str) -> bool {
    if !is_canonical(path) || !is_canonical(home) {
        return false;
    }
    let Some(rest) = path.strip_prefix(home).and_then(|rest| rest.strip_prefix('/')) else { return false };
    let mut parts = rest.split('/');
    OBSIDIAN_ICLOUD.iter().all(|name| parts.next() == Some(*name)) && parts.next().is_some() && !path.split('/').any(|segment| segment.starts_with('.'))
}

/// Whether a canonical path is one of the places on the way to Obsidian's iCloud vaults (`Library` down to `Documents`), which resolving a
/// path has to look at to reach a vault. Nothing is listed or read in them.
pub fn on_the_way_to_obsidian_icloud(path: &str, home: &str) -> bool {
    if !is_canonical(path) || !is_canonical(home) {
        return false;
    }
    let Some(rest) = path.strip_prefix(home).and_then(|rest| rest.strip_prefix('/')) else { return false };
    let parts: Vec<&str> = rest.split('/').collect();
    parts.len() <= OBSIDIAN_ICLOUD.len() && parts.iter().zip(OBSIDIAN_ICLOUD).all(|(part, name)| *part == name)
}

/// Whether a canonical path is protected (rule 23): a segment starting with `.`, the home folder's `Library` or anything in it (but for a vault
/// of Obsidian's iCloud container, `in_obsidian_icloud`), or anywhere outside both the home folder and `/Volumes`. `Library` is matched ignoring
/// case, as the Mac's disks do; a path that isn't canonical, or a home folder that isn't, protects everything.
pub fn is_protected(path: &str, home: &str) -> bool {
    is_protected_but(path, home, &[])
}

/// As [`is_protected`], but a hidden segment named in `allowed` (compared ignoring case) is not a reason: nothing else about rule 23 is let go. Only the
/// judge of a picture a session's transcript names asks for it (device-host rule 45, change `host-transcript-pictures`), with the two hidden folders of
/// the shapes it serves.
pub fn is_protected_but(path: &str, home: &str, allowed: &[&str]) -> bool {
    if of_a_pc(home) {
        return pc_paths::is_protected(path, home);
    }
    if !is_canonical(path) || !is_canonical(home) {
        return true;
    }
    let hidden = path.split('/').any(|segment| segment.starts_with('.') && !allowed.iter().any(|name| fold(name) == fold(segment)));
    let library =
        path.strip_prefix(home).and_then(|rest| rest.strip_prefix('/')).and_then(|rest| rest.split('/').next()).is_some_and(|first| fold(first) == "library");
    hidden || (library && !in_obsidian_icloud(path, home)) || !(within(path, home) || within(path, "/Volumes"))
}

/// Whether a canonical path is strictly inside `/private/tmp` (never `/private/tmp` itself) and behind no dot segment: where a coding session
/// may be read and steered though rule 23 protects every place outside the home folder (rule 62). Read from the text alone, as every path rule is.
pub fn in_temp(path: &str) -> bool {
    is_canonical(path) && path.strip_prefix("/private/tmp/").is_some_and(|rest| !rest.is_empty()) && !path.split('/').any(|segment| segment.starts_with('.'))
}

/// The home folder's folders macOS guards with a consent pop-up of its own (`guarded_by_macos`), by their names on disk.
pub const GUARDED_HOME_FOLDERS: [&str; 6] = ["Desktop", "Documents", "Downloads", "Movies", "Music", "Pictures"];

/// The folders of the home folder's `Library` macOS guards with a consent pop-up of its own (`guarded_by_macos`), by their names on disk.
pub const GUARDED_LIBRARY_FOLDERS: [&str; 3] = ["Containers", "Group Containers", "Mobile Documents"];

/// Whether a canonical path is in a place macOS guards with a consent pop-up of its own: the home folder's Desktop, Documents, Downloads,
/// Movies, Music and Pictures, and anything on a volume other than the one the home folder is on. Full Disk Access is the one grant that ends
/// those pop-ups, so a host without it reads nothing here, not even a name. Compared ignoring case, as the Mac's disks do.
pub fn guarded_by_macos(path: &str, home: &str) -> bool {
    if of_a_pc(home) {
        return false;
    }
    let (lower, home_lower) = (fold(path), fold(home));
    if aliased_disk(&lower) {
        return true;
    }
    // A place the home folder is under is never guarded: the home folder on another volume has to be found through it.
    if within(&lower, "/volumes") && !within(&lower, &home_lower) && !within(&home_lower, &lower) {
        return true;
    }
    let rest = lower.strip_prefix(&home_lower).and_then(|rest| rest.strip_prefix('/'));
    let mut parts = rest.unwrap_or_default().split('/');
    let first = parts.next().unwrap_or_default();
    // Other apps' data and iCloud Drive raise a pop-up of their own, so nothing there is looked at even to be refused.
    let library = first == "library" && parts.next().is_some_and(|second| GUARDED_LIBRARY_FOLDERS.iter().any(|name| fold(name) == second));
    GUARDED_HOME_FOLDERS.iter().any(|name| fold(name) == first) || library
}

/// The place macOS guards that a canonical path is in, by the word a remote call refuses with (`folder_access`, rule 62): `desktop`,
/// `documents` or `downloads`, the places the person can open to the host by granting Full Disk Access. `None` for any other place: the guarded
/// Movies, Music, Pictures and other volumes stay as they were, and so does anything in the home folder's `Library` (iCloud Drive's `Mobile
/// Documents` among it), which is never read with or without that grant (`unread`), so no grant is ever asked for it. Read from the text alone,
/// compared ignoring case as the Mac's disks do.
pub fn guarded_place(path: &str, home: &str) -> Option<&'static str> {
    let (lower, home_lower) = (fold(path), fold(home));
    let rest = lower.strip_prefix(&home_lower).and_then(|rest| rest.strip_prefix('/'))?;
    match rest.split('/').next()? {
        "desktop" => Some("desktop"),
        "documents" => Some("documents"),
        "downloads" => Some("downloads"),
        _ => None,
    }
}

/// Whether a path is the home folder's `Library` or inside it, compared ignoring case as the Mac's disks do.
pub fn in_library(path: &str, home: &str) -> bool {
    let (lower, home_lower) = (fold(path), fold(home));
    lower.strip_prefix(&home_lower).and_then(|rest| rest.strip_prefix('/')).and_then(|rest| rest.split('/').next()).is_some_and(|first| first == "library")
}

/// Whether resolving a path may not read the place (rule 16): a place no op can ever use, so it is never asked about even to be refused. That
/// is anything in the home folder's `Library` (a link into it, such as a sync client's folder, would raise the File Provider, Contacts or
/// Calendars pop-up) and any dot segment, with or without Full Disk Access; and, without it, every place macOS guards on its own. The path is
/// refused outside the folders (rule 23) from its text alone.
pub fn unread(path: &str, home: &str, full_disk: bool) -> bool {
    if of_a_pc(home) {
        return pc_paths::is_protected(path, home);
    }
    (in_library(path, home) && !in_obsidian_icloud(path, home))
        || path.split('/').any(|segment| segment.starts_with('.'))
        || aliased_disk(&fold(path))
        || (!full_disk && guarded_by_macos(path, home))
}

/// As `unread`, for the working folder of a session the person themselves lists, opens or types to (rule 62, change `host-every-session`): a hidden
/// segment is no reason to leave it out, since the program that runs there is the person's own and already works in it. The `Library`, a disk by
/// another name and, without Full Disk Access, what macOS guards stay unread, so no prompt of the system's is raised.
pub fn unread_by_person(path: &str, home: &str, full_disk: bool) -> bool {
    if of_a_pc(home) {
        return pc_paths::is_closed(path, home);
    }
    (in_library(path, home) && !in_obsidian_icloud(path, home)) || aliased_disk(&fold(path)) || (!full_disk && guarded_by_macos(path, home))
}

/// `unread_by_person` for a call the person makes on a session of their own (`own`, `Op::on_own_session`), `unread` for every other.
pub fn unread_session(own: bool, path: &str, home: &str, full_disk: bool) -> bool {
    if own { unread_by_person(path, home, full_disk) } else { unread(path, home, full_disk) }
}

/// The canonical path of a folder, or of where it was when it has been removed: the links of the part that is still there are followed and the rest is
/// as written. `None` when a link on the way leads nowhere, or the disk will not say.
pub fn real_or_removed(path: &str) -> Option<String> {
    canonical(Path::new(path)).ok()?.to_str().filter(|real| is_canonical(real)).map(str::to_owned)
}

/// As `unread`, for the parts of a path being resolved (rule 16): the places on the way to Obsidian's iCloud vaults are looked at, to reach a
/// vault, unless macOS guards them and Full Disk Access is not held. So a vault is reached with Full Disk Access, and without it the
/// resolution stops at `Mobile Documents` before anything there is asked.
pub fn unread_on_the_way(path: &str, home: &str, full_disk: bool) -> bool {
    unread(path, home, full_disk) && !(on_the_way_to_obsidian_icloud(path, home) && (full_disk || !guarded_by_macos(path, home)))
}

// The same disk reached by the system's other names (`/System/Volumes/**`, a top-level dot folder such as `/.vol`), which the text of a path
// cannot tell from any other place. `lower` is folded already.
fn aliased_disk(lower: &str) -> bool {
    within(lower, "/system/volumes") || lower.strip_prefix('/').is_some_and(|rest| rest.starts_with('.'))
}

// The disks fold case by Unicode's rules, so `Documentſ` is `Documents` to them; folding up and down again reaches the same letters.
fn fold(text: &str) -> String {
    text.to_uppercase().to_lowercase()
}

/// How a folder is broad (rule 32): one that takes in far more than a folder the person keeps things in.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Broad {
    /// The home folder itself.
    Home,
    /// A folder that holds the home folder.
    HoldsHome,
    /// `/Volumes`, which holds every volume.
    Disks,
    /// The root of one volume.
    Disk,
}

/// Whether a canonical path is a broad folder (rule 32), and how: the home folder, a folder that holds it, `/Volumes`, or `/Volumes` and one
/// segment. Compared ignoring case, as the Mac's disks do, so a folder written in another case is still broad, which asks rather than adds.
pub fn broad(path: &str, home: &str) -> Option<Broad> {
    let (path, home) = (path.to_lowercase(), home.to_lowercase());
    if path == home {
        Some(Broad::Home)
    } else if path == "/" || within(&home, &path) {
        Some(Broad::HoldsHome)
    } else if path == "/volumes" {
        Some(Broad::Disks)
    } else if path.strip_prefix("/volumes/").is_some_and(|name| !name.is_empty() && !name.contains('/')) {
        Some(Broad::Disk)
    } else {
        None
    }
}

/// Why a path argument doesn't resolve.
#[derive(Debug)]
pub enum Unresolved {
    /// Not a path the grammar allows: relative, or with an empty, `.` or `..` segment.
    NotAPath,
    /// The system couldn't follow it: a link that leads nowhere, a file where a folder should be, or no permission.
    Unreadable(io::Error),
    /// It resolved to something the rules can't read as a canonical path, such as a name that isn't Unicode.
    NotCanonical,
    /// Following it would have meant reading inside a place the caller guards, so nothing there was read: the path reached, with the rest
    /// of the argument as written.
    Guarded(String),
}

/// Resolves a path argument (rule 16): `~` becomes `home`, and symbolic links are followed through the deepest part of the path that exists.
/// The rest, which doesn't exist yet, is appended as written. A link at the end that leads nowhere is refused, since what it points at could
/// be made later, anywhere. `..` is refused before the disk is read, so a path names one place however its links resolve.
pub fn resolve(arg: &str, home: &Path) -> Result<String, Unresolved> {
    resolve_unless(arg, home, None)
}

/// As `resolve`, but never reads inside a path `guarded` names: it stops there with `Guarded`, before the disk is asked anything about it,
/// which is how a host that lacks Full Disk Access keeps off the places macOS asks about.
pub fn resolve_unless(arg: &str, home: &Path, guarded: Option<&dyn Fn(&str) -> bool>) -> Result<String, Unresolved> {
    let path = written(arg, home)?;
    let resolved = match guarded {
        None => canonical(&path).map_err(Unresolved::Unreadable)?,
        Some(guarded) => walk(&path, guarded)?,
    };
    resolved.to_str().filter(|text| is_canonical(text)).map(String::from).ok_or(Unresolved::NotCanonical)
}

/// The absolute path an argument writes, with `~` made the home folder and nothing read from the disk: the place a refusal can be judged from when
/// the disk will not say where a path leads (a folder one may not enter, a file where a folder should be), so what lies outside the folders a caller
/// may look in is refused the same whether or not it is there.
pub fn written(arg: &str, home: &Path) -> Result<PathBuf, Unresolved> {
    if arg == "~" {
        Ok(home.to_path_buf())
    } else if let Some(rest) = arg.strip_prefix("~/") {
        Ok(home.join(segments(rest)?))
    } else if let Some(rest) = arg.strip_prefix('/') {
        Ok(Path::new("/").join(segments(rest)?))
    } else {
        Err(Unresolved::NotAPath)
    }
}

/// As `resolve_unless`, for a path that is already absolute and canonical but for the links in it, or is itself a link: a vault's link,
/// followed to where it leads, one part at a time so that nothing `guarded` names is read. A link that leads nowhere is an error.
pub fn resolve_path_unless(path: &Path, guarded: &dyn Fn(&str) -> bool) -> Result<String, Unresolved> {
    let resolved = walk(path, guarded)?;
    resolved.to_str().filter(|text| is_canonical(text)).map(String::from).ok_or(Unresolved::NotCanonical)
}

// The same resolution as the system's, one part at a time so that nothing guarded is read: a part that does not exist yet is appended as
// written along with the rest, and a link that leads nowhere is refused.
fn walk(path: &Path, guarded: &dyn Fn(&str) -> bool) -> Result<PathBuf, Unresolved> {
    match follow(path, guarded) {
        (reached, None) => Ok(reached),
        (_, Some(why)) => Err(why),
    }
}

/// How far the disk lets a path written as `arg` be followed, link by link, as `resolve_unless` follows it: the place it got to with what is left of the
/// argument after it, as written, whether or not it got all the way. A caller that is refused the path by the disk (a link to nothing, a folder it
/// may not enter) can judge where the path was going from this: the place a link on the way led out to is outside whatever the link lies in.
pub fn reached_unless(arg: &str, home: &Path, guarded: &dyn Fn(&str) -> bool) -> Option<String> {
    let (reached, _) = follow(&written(arg, home).ok()?, guarded);
    reached.to_str().map(String::from)
}

// The furthest a path can be followed, and why it stopped before the end if it did.
fn follow(path: &Path, guarded: &dyn Fn(&str) -> bool) -> (PathBuf, Option<Unresolved>) {
    use std::collections::VecDeque;
    use std::path::Component;

    const LINKS: usize = 40;
    // Each part is marked with whether it came from the argument or from a link's target.
    let mut pending: VecDeque<(std::ffi::OsString, bool)> = path
        .components()
        .filter_map(|part| match part {
            Component::Normal(name) => Some((name.to_os_string(), false)),
            _ => None,
        })
        .collect();
    let mut done = PathBuf::from("/");
    let mut links = 0;
    while let Some((part, from_link)) = pending.pop_front() {
        if part == ".." {
            done.pop();
            continue;
        }
        let next = done.join(&part);
        // Where it got to, with the rest as written.
        let stopped = |next: PathBuf, pending: &VecDeque<(std::ffi::OsString, bool)>| pending.iter().fold(next, |reached, (name, _)| reached.join(name));
        if next.to_str().is_none_or(guarded) {
            // `join` of nothing would end the path with a `/`, which no canonical path does: the guarded place itself is given as it is.
            let reached = stopped(next, &pending);
            return (reached.clone(), Some(Unresolved::Guarded(reached.to_string_lossy().into_owned())));
        }
        match fs::symlink_metadata(&next) {
            Ok(meta) if meta.file_type().is_symlink() => {
                links += 1;
                if links > LINKS {
                    return (stopped(next, &pending), Some(Unresolved::Unreadable(io::Error::other("too many links"))));
                }
                let target = match fs::read_link(&next) {
                    Ok(target) => target,
                    Err(error) => return (stopped(next, &pending), Some(Unresolved::Unreadable(error))),
                };
                if target.is_absolute() {
                    done = PathBuf::from("/");
                }
                for step in target.components().rev() {
                    match step {
                        Component::Normal(name) => pending.push_front((name.to_os_string(), true)),
                        Component::ParentDir => pending.push_front((std::ffi::OsString::from(".."), true)),
                        _ => {}
                    }
                }
            }
            Ok(_) => done = next,
            Err(error) if error.kind() == io::ErrorKind::NotFound && !from_link => {
                done = next;
                done.extend(pending.iter().map(|(name, _)| name));
                return (done, None);
            }
            Err(error) => return (stopped(next, &pending), Some(Unresolved::Unreadable(error))),
        }
    }
    (done, None)
}

fn segments(rest: &str) -> Result<PathBuf, Unresolved> {
    if rest.split('/').all(|segment| !segment.is_empty() && segment != "." && segment != "..") { Ok(PathBuf::from(rest)) } else { Err(Unresolved::NotAPath) }
}

fn canonical(path: &Path) -> io::Result<PathBuf> {
    match fs::symlink_metadata(path) {
        // It exists, perhaps as a link: follow every link in it. A link to nothing fails here.
        Ok(_) => fs::canonicalize(path),
        Err(error) if error.kind() == io::ErrorKind::NotFound => match (path.parent(), path.file_name()) {
            (Some(parent), Some(name)) => Ok(canonical(parent)?.join(name)),
            _ => Err(error),
        },
        Err(error) => Err(error),
    }
}

#[cfg(test)]
mod tests {
    use super::{
        Broad, Unresolved, broad, guarded_by_macos, in_obsidian_icloud, is_canonical, is_protected, is_protected_but, resolve, unread, unread_by_person,
        unread_on_the_way, within,
    };
    #[cfg(unix)]
    use super::{resolve_path_unless, resolve_unless};
    use crate::testing::TempDir;

    #[test]
    fn dotdot_refused() {
        let home = TempDir::new("dotdot");
        for arg in ["~/Sylo/../.ssh/id_ed25519", "~/./Sylo", "~/Sylo//a.txt", "~/Sylo/", "/..", "Sylo/a.txt", "~ana/a.txt", "", "/"] {
            assert!(matches!(resolve(arg, home.path()), Err(Unresolved::NotAPath)), "{arg}");
        }
        assert!(!is_canonical("/Users/ana/../x") && !is_canonical("/Users/ana/./x") && !is_canonical("/Users/ana/") && !is_canonical("Users/ana"));
        assert!(!is_canonical("/"));
    }

    #[test]
    fn library_and_ssh_refused() {
        let home = "/Users/ana";
        for path in [
            "/Users/ana/Library",
            "/Users/ana/Library/Keychains/login.keychain-db",
            "/Users/ana/library/Keychains/login.keychain-db",
            "/Users/ana/LIBRARY/Application Support/im.sylo.desktop/hands/policy.json",
            "/Users/ana/.ssh/id_ed25519",
            "/Users/ana/.gnupg/secring.gpg",
            "/Users/ana/Sylo/.env",
            "/Users/ana/Projects/.git/config",
            "/etc/passwd",
            "/private/var/db",
            "/Users/bob/Documents/a.txt",
            "/Users/anabelle/a.txt",
            "/Volumes/Backup/.Trashes/a",
            "/volumes/Backup/a.txt",
            "/Users/ana/../ana/.ssh",
            "relative/a.txt",
        ] {
            assert!(is_protected(path, home), "{path}");
        }
        for path in ["/Users/ana", "/Users/ana/Documents/a.txt", "/Users/ana/Libraryish/a.txt", "/Users/ana/Documents/Library/a.txt", "/Volumes/Backup/a.txt"] {
            assert!(!is_protected(path, home), "{path}");
        }
        assert!(is_protected("/Users/ana/a.txt", "/Users/ana/"), "a home folder that isn't canonical protects everything");
    }

    // Rule 23 names the store of the person's chats with people outright: protected, never read even to be refused, with or without Full Disk Access,
    // and not in the session-read allowance either, for every channel, whatever the case it is written in; and on a PC in the local `AppData`.
    #[test]
    fn the_store_of_the_chats_with_people_is_protected_and_never_read() {
        let home = "/Users/ana";
        let stores = crate::own_config::chats_stores(home);
        assert!(stores.contains(&String::from("/Users/ana/Library/Application Support/im.sylo.desktop/chats")), "{stores:?}");
        for store in &stores {
            for path in [store.clone(), format!("{store}/sylo-chats/v.s.17"), store.replace("/Library/", "/library/")] {
                assert!(is_protected(&path, home) && is_protected_but(&path, home, &[".claude", ".codex"]), "{path}");
                for full_disk in [true, false] {
                    assert!(unread(&path, home, full_disk) && unread_by_person(&path, home, full_disk), "{path} {full_disk}");
                }
            }
        }
        for id in crate::own_config::APP_IDS {
            let store = format!("/C:/Users/ana/AppData/Local/{id}/{}", crate::own_config::CHATS_STORE);
            for path in [store.clone(), format!("{store}/sylo-chats/v.owner")] {
                assert!(is_protected(&path, "/C:/Users/ana") && unread(&path, "/C:/Users/ana", true), "{path}");
            }
        }
    }

    #[test]
    fn a_folder_holds_paths_under_it_not_paths_that_only_start_with_its_name() {
        assert!(within("/Users/ana/Documents", "/Users/ana/Documents"));
        assert!(within("/Users/ana/Documents/a.txt", "/Users/ana/Documents"));
        assert!(!within("/Users/ana/Documents2/a.txt", "/Users/ana/Documents"));
        assert!(!within("/Users/ana/documents/a.txt", "/Users/ana/Documents"));
    }

    #[cfg(unix)]
    #[test]
    fn a_new_file_resolves_under_its_existing_folder() {
        let home = TempDir::new("new-file");
        home.make_dir("Sylo");
        let resolved = resolve("~/Sylo/plan.txt", home.path()).expect("a path that resolves");
        assert_eq!(resolved, format!("{}/Sylo/plan.txt", home.canonical()));
        assert_eq!(resolve("~/Sylo/new/deeper.txt", home.path()).expect("a path that resolves"), format!("{}/Sylo/new/deeper.txt", home.canonical()));
        assert_eq!(resolve("~", home.path()).expect("the home folder"), home.canonical());
    }

    #[cfg(unix)]
    #[test]
    fn symlink_escape_refused() {
        use std::os::unix::fs::symlink;

        let home = TempDir::new("symlink-home");
        let elsewhere = TempDir::new("symlink-elsewhere");
        home.make_dir("Sylo");
        home.make_dir(".ssh");
        home.write(".ssh/id_ed25519", "");
        let root = home.canonical();
        symlink(format!("{root}/.ssh/id_ed25519"), home.path().join("Sylo/key.txt")).expect("a link");
        symlink(elsewhere.path(), home.path().join("Sylo/out")).expect("a link");
        symlink(format!("{root}/Library/nowhere"), home.path().join("Sylo/later")).expect("a link");

        let key = resolve("~/Sylo/key.txt", home.path()).expect("a link that resolves");
        assert_eq!(key, format!("{root}/.ssh/id_ed25519"));
        assert!(is_protected(&key, &root));
        let out = resolve("~/Sylo/out/new.txt", home.path()).expect("a path through a link that resolves");
        assert_eq!(out, format!("{}/new.txt", elsewhere.canonical()));
        assert!(is_protected(&out, &root));
        assert!(matches!(resolve("~/Sylo/later", home.path()), Err(Unresolved::Unreadable(_))), "a link to nothing could be made to point anywhere");
        assert!(!is_protected(&resolve("~/Sylo/plain.txt", home.path()).expect("a new file"), &root));
    }

    #[test]
    fn places_macos_guards() {
        let home = "/Users/ana";
        for guarded in [
            "/Users/ana/Documents",
            "/Users/ana/Documents/a.txt",
            "/Users/ana/documents/a.txt",
            "/Users/ana/Desktop/x/y",
            "/Users/ana/Downloads/tool.dmg",
            "/Users/ana/Movies",
            "/Users/ana/Music/a",
            "/Users/ana/Pictures/Photos Library.photoslibrary",
            "/Volumes/Backup/a.txt",
            "/Volumes/Backup",
            "/Users/ana/Documentſ/a.txt",
            "/Volumeſ/Backup/a",
            "/System/Volumes/Data/Users/ana/Documents/a",
            "/.vol/1/2",
            "/.resolve/1/Users",
            "/.nofollow/Users/ana/Documents",
            "/Users/ana/Library/Containers/com.apple.mail/Data",
            "/Users/ana/Library/Mobile Documents/com~apple~CloudDocs",
        ] {
            assert!(guarded_by_macos(guarded, home), "{guarded}");
        }
        for open in
            ["/Users/ana", "/Users/ana/Sylo/Documents", "/Users/ana/Projects/Downloads", "/Users/ana/Documents2/a", "/Users/bob/Documents/a", "/Applications"]
        {
            assert!(!guarded_by_macos(open, home), "{open}");
        }
        // A home folder on another volume is found through that volume, and its own Documents is still guarded.
        let away = "/Volumes/Data/Users/ana";
        for open in ["/Volumes", "/Volumes/Data", "/Volumes/Data/Users", away, "/Volumes/Data/Users/ana/Sylo/a.txt"] {
            assert!(!guarded_by_macos(open, away), "{open}");
        }
        assert!(guarded_by_macos("/Volumes/Data/Users/ana/Documents/a", away));
        assert!(guarded_by_macos("/Volumes/Other/a", away));
    }

    #[test]
    fn library_and_dot_places_are_never_read_with_or_without_full_disk_access() {
        let home = "/Users/ana";
        for path in
            ["/Users/ana/Library", "/Users/ana/library/CloudStorage/Dropbox", "/Users/ana/Library/Calendars/x", "/Users/ana/.ssh", "/Users/ana/Sylo/.git/x"]
        {
            assert!(unread(path, home, true), "{path}");
            assert!(unread(path, home, false), "{path}");
        }
        // The same disk by another name is no way round: `/System/Volumes/Data/...` reaches the Library as well.
        assert!(unread("/System/Volumes/Data/Users/ana/Library/CloudStorage/Dropbox", home, true));
        assert!(unread("/.vol/1/2", home, true));
        assert!(!unread("/Users/ana/Documents/a", home, true));
        assert!(unread("/Users/ana/Documents/a", home, false));
        assert!(!unread("/Users/ana/Sylo/Library/a", home, false), "only the home folder's own Library");
    }

    const VAULT: &str = "/Users/ana/Library/Mobile Documents/iCloud~md~obsidian/Documents/Notes";

    #[test]
    fn an_obsidian_icloud_vault_is_the_one_place_in_the_library_that_is_let_through() {
        let home = "/Users/ana";
        for path in [VAULT, &format!("{VAULT}/Daily/2026-10-27.md"), "/Users/ana/Library/Mobile Documents/iCloud~md~obsidian/Documents/My Vault/a.md"] {
            assert!(in_obsidian_icloud(path, home), "{path}");
            assert!(!is_protected(path, home), "{path}");
            assert!(!unread(path, home, true), "{path}");
        }
        // Everything else in the Library, the rest of the container and its neighbours stay protected and unread.
        for path in [
            "/Users/ana/Library",
            "/Users/ana/Library/Mobile Documents",
            "/Users/ana/Library/Mobile Documents/iCloud~md~obsidian",
            "/Users/ana/Library/Mobile Documents/iCloud~md~obsidian/Documents",
            "/Users/ana/Library/Mobile Documents/iCloud~md~obsidian/Data/Notes",
            "/Users/ana/Library/Mobile Documents/iCloud~md~obsidian/Documents/.hidden/a.md",
            "/Users/ana/Library/Mobile Documents/iCloud~com~other/Documents/Notes",
            "/Users/ana/Library/Mobile Documents/iCloud~md~obsidiana/Documents/Notes",
            "/Users/ana/Library/Mobile Documents/com~apple~CloudDocs/Notes",
            "/Users/ana/Library/Mobile Documents/iCloud~md~obsidian/Documents/Notes/.obsidian/app.json",
            "/Users/ana/Library/Mobile Documents/iCloud~md~obsidian/Documents/Notes/.trash/a.md",
            "/Users/ana/Library/Application Support/iCloud~md~obsidian/Documents/Notes",
            "/Users/ana/library/mobile documents/icloud~md~obsidian/documents/Notes",
            "/Users/ana/Library/Containers/md.obsidian/Data/Documents/Notes",
            "/Users/bob/Library/Mobile Documents/iCloud~md~obsidian/Documents/Notes",
        ] {
            assert!(!in_obsidian_icloud(path, home), "{path}");
            assert!(is_protected(path, home), "{path}");
        }
        // Another volume's Library is no carve-out: only the home folder's own container is.
        assert!(!in_obsidian_icloud("/Volumes/Data/Users/ana/Library/Mobile Documents/iCloud~md~obsidian/Documents/Notes", home));
        assert!(unread("/Users/ana/Library/Mobile Documents/iCloud~com~other/Documents/Notes", home, true));
        assert!(unread("/Users/ana/Library/Mobile Documents/iCloud~md~obsidian/Documents", home, true));
        // The vault is a place macOS guards: without Full Disk Access nothing in it is read, as in Documents.
        assert!(guarded_by_macos(VAULT, home) && unread(VAULT, home, false));
        // A home folder or a path that isn't canonical lets nothing through.
        assert!(!in_obsidian_icloud(VAULT, "/Users/ana/") && !in_obsidian_icloud(&format!("{VAULT}/"), home));
    }

    #[test]
    fn the_way_to_a_vault_is_looked_at_only_with_full_disk_access_past_the_guarded_place() {
        let home = "/Users/ana";
        let way = [
            "/Users/ana/Library",
            "/Users/ana/Library/Mobile Documents",
            "/Users/ana/Library/Mobile Documents/iCloud~md~obsidian",
            "/Users/ana/Library/Mobile Documents/iCloud~md~obsidian/Documents",
        ];
        for path in way {
            assert!(!unread_on_the_way(path, home, true), "{path}");
        }
        // Without Full Disk Access the Library is looked at (macOS asks nothing for it) and `Mobile Documents` is not.
        assert!(!unread_on_the_way(way[0], home, false));
        for path in &way[1..] {
            assert!(unread_on_the_way(path, home, false), "{path}");
        }
        // No other way into the Library is opened, with or without it.
        for path in [
            "/Users/ana/Library/Keychains",
            "/Users/ana/Library/Mobile Documents/iCloud~com~other",
            "/Users/ana/Library/Mobile Documents/com~apple~CloudDocs",
            "/Users/ana/Library/Mobile Documents/iCloud~md~obsidian/Data",
            "/Users/ana/Library/Mobile Documents/iCloud~md~obsidian/Documents/.hidden",
        ] {
            assert!(unread_on_the_way(path, home, true) && unread_on_the_way(path, home, false), "{path}");
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_vault_is_reached_through_the_container_and_a_link_out_of_it_is_not_followed() {
        use std::os::unix::fs::symlink;

        let home = TempDir::new("icloud-home");
        home.make_dir("Library/Mobile Documents/iCloud~md~obsidian/Documents/Notes/.obsidian");
        home.make_dir("Library/Mobile Documents/iCloud~com~other/Documents/Notes");
        home.make_dir("Library/Keychains");
        home.write("Library/Mobile Documents/iCloud~md~obsidian/Documents/Notes/a.md", "x");
        let root = home.canonical();
        let vault = format!("{root}/Library/Mobile Documents/iCloud~md~obsidian/Documents/Notes");
        symlink(format!("{root}/Library/Keychains"), format!("{vault}/keys")).expect("a link out of the vault");
        let at = |arg: &str, full_disk: bool| resolve_unless(arg, home.path(), Some(&|path: &str| unread_on_the_way(path, &root, full_disk)));
        let note = "~/Library/Mobile Documents/iCloud~md~obsidian/Documents/Notes/a.md";
        let reached = at(note, true).expect("with Full Disk Access the vault is reached");
        assert_eq!(reached, format!("{vault}/a.md"));
        assert!(!is_protected(&reached, &root));
        // A link out of the vault leads to a place that is not read, and the path stops there.
        match at("~/Library/Mobile Documents/iCloud~md~obsidian/Documents/Notes/keys/login.keychain-db", true) {
            Err(Unresolved::Guarded(reached)) => assert!(is_protected(&reached, &root), "{reached}"),
            other => panic!("a link out of the vault was followed: {other:?}"),
        }
        // A sibling container is guarded on its own account, and so is the whole of it without Full Disk Access.
        assert!(matches!(at("~/Library/Mobile Documents/iCloud~com~other/Documents/Notes", true), Err(Unresolved::Guarded(_))));
        assert!(
            matches!(at(note, false), Err(Unresolved::Guarded(reached)) if reached.ends_with("/Library/Mobile Documents/iCloud~md~obsidian/Documents/Notes/a.md"))
        );
    }

    #[cfg(unix)]
    #[test]
    fn a_guarded_place_is_never_read_while_resolving() {
        use std::os::unix::fs::symlink;

        let home = TempDir::new("guarded-home");
        home.make_dir("Sylo");
        home.make_dir("Documents/secret");
        home.write("Documents/secret/a.txt", "x");
        let root = home.canonical();
        symlink(format!("{root}/Documents"), home.path().join("Sylo/docs")).expect("a link");
        let touched = std::cell::RefCell::new(Vec::<String>::new());
        let guarded = |path: &str| {
            touched.borrow_mut().push(path.to_owned());
            guarded_by_macos(path, &root)
        };
        // Straight into a guarded folder: stopped at the folder, with the rest as written, and the folder itself not read.
        match resolve_unless("~/Documents/secret/a.txt", home.path(), Some(&guarded)) {
            Err(Unresolved::Guarded(reached)) => assert_eq!(reached, format!("{root}/Documents/secret/a.txt")),
            other => panic!("{other:?}"),
        }
        // The guarded folder itself: given as its canonical path, with no `/` after it.
        match resolve_unless("~/Documents", home.path(), Some(&guarded)) {
            Err(Unresolved::Guarded(reached)) => assert_eq!(reached, format!("{root}/Documents")),
            other => panic!("{other:?}"),
        }
        // Through a link in an ordinary folder that leads there: followed as far as the link, then stopped at the target.
        match resolve_unless("~/Sylo/docs/secret/a.txt", home.path(), Some(&guarded)) {
            Err(Unresolved::Guarded(reached)) => assert_eq!(reached, format!("{root}/Documents/secret/a.txt")),
            other => panic!("{other:?}"),
        }
        // Ordinary paths resolve as `resolve` does, an existing one and one not made yet.
        assert_eq!(resolve_unless("~/Sylo", home.path(), Some(&guarded)).expect("resolves"), format!("{root}/Sylo"));
        assert_eq!(resolve_unless("~/Sylo/new/deeper.txt", home.path(), Some(&guarded)).expect("resolves"), format!("{root}/Sylo/new/deeper.txt"));
        assert_eq!(
            resolve_unless("~/Sylo/new/deeper.txt", home.path(), None).expect("resolves"),
            resolve("~/Sylo/new/deeper.txt", home.path()).expect("the same")
        );
        // A link that leads nowhere is refused, as `resolve` refuses it.
        symlink(format!("{root}/Sylo/missing"), home.path().join("Sylo/dangling")).expect("a link");
        assert!(matches!(resolve_unless("~/Sylo/dangling", home.path(), Some(&guarded)), Err(Unresolved::Unreadable(_))));
        assert!(matches!(resolve("~/Sylo/dangling", home.path()), Err(Unresolved::Unreadable(_))));
        // No part of ~/Documents was ever handed to the disk: the guard saw it first and said no.
        assert!(touched.borrow().iter().filter(|path| path.contains("/Documents")).all(|path| guarded_by_macos(path, &root)));
    }

    // A link is followed to where it leads one part at a time, with nothing guarded read on the way.
    #[cfg(unix)]
    #[test]
    fn a_link_is_followed_without_reading_a_guarded_place() {
        use std::os::unix::fs::symlink;

        let home = TempDir::new("guarded-link");
        home.make_dir("Sylo/Ext");
        home.make_dir("Documents/secret");
        let root = home.canonical();
        symlink(format!("{root}/Sylo/Ext"), home.path().join("Sylo/ext-link")).expect("a link");
        symlink(format!("{root}/Documents/secret"), home.path().join("Sylo/docs-link")).expect("a link");
        symlink("Ext", home.path().join("Sylo/relative-link")).expect("a link");
        let touched = std::cell::RefCell::new(Vec::<String>::new());
        let guarded = |path: &str| {
            touched.borrow_mut().push(path.to_owned());
            guarded_by_macos(path, &root)
        };
        let at = |name: &str| resolve_path_unless(&home.path().join("Sylo").join(name), &guarded);
        assert_eq!(at("ext-link").expect("resolves"), format!("{root}/Sylo/Ext"));
        assert_eq!(at("relative-link").expect("resolves"), format!("{root}/Sylo/Ext"));
        assert!(matches!(at("docs-link"), Err(Unresolved::Guarded(reached)) if reached == format!("{root}/Documents/secret")));
        assert!(touched.borrow().iter().filter(|path| path.contains("/Documents")).all(|path| guarded_by_macos(path, &root)));
    }

    #[test]
    fn broad_folders() {
        let home = "/Users/ana";
        assert_eq!(broad("/Users/ana", home), Some(Broad::Home));
        assert_eq!(broad("/users/Ana", home), Some(Broad::Home), "in another case it is still the home folder");
        for holds in ["/Users", "/", "/USERS"] {
            assert_eq!(broad(holds, home), Some(Broad::HoldsHome), "{holds}");
        }
        assert_eq!(broad("/Volumes", home), Some(Broad::Disks));
        for disk in ["/Volumes/Archive", "/Volumes/Macintosh HD", "/volumes/archive"] {
            assert_eq!(broad(disk, home), Some(Broad::Disk), "{disk}");
        }
        for ordinary in ["/Users/ana/Documents", "/Users/ana/Sylo", "/Users/anabel", "/Users/an", "/Volumes/Archive/Photos", "/Volumesque", "/Applications"] {
            assert_eq!(broad(ordinary, home), None, "{ordinary}");
        }
        // A home folder on another volume: everything above it holds it, the volume's root and `/Volumes` included.
        let away = "/Volumes/Data/Users/ana";
        assert_eq!(broad(away, away), Some(Broad::Home));
        for holds in ["/Volumes/Data/Users", "/Volumes/Data", "/Volumes"] {
            assert_eq!(broad(holds, away), Some(Broad::HoldsHome), "{holds}");
        }
        assert_eq!(broad("/Volumes/Archive", away), Some(Broad::Disk));
        assert_eq!(broad("/Volumes/Data/Users/ana/Documents", away), None);
        // The home folder holds its Library, the one protected place with a fixed path: no other folder that can be chosen holds it.
        assert!(is_protected("/Users/ana/Library", home) && within("/Users/ana/Library", home));
    }

    #[test]
    fn a_pc_home_is_judged_by_the_rules_of_a_pc() {
        let home = "/C:/Users/ana";
        for path in [home, "/C:/Users/ana/Documents/a.txt", "/C:/Users/ana/Desktop", "/C:/Users/ana/Downloads/x", "/C:/Users/ana/Library/a.txt"] {
            assert!(!is_protected(path, home), "{path}");
            assert!(!guarded_by_macos(path, home), "{path}");
            assert!(!unread(path, home, false) && !unread_on_the_way(path, home, false), "{path}");
        }
        for path in [
            "/C:/Users/ana/AppData/Roaming/x",
            "/C:/Users/ana/appdata",
            "/C:/Users/ana/.ssh/id_ed25519",
            "/C:/Users/ana/Projects/.git/config",
            "/D:/a.txt",
            "/C:/Windows/win.ini",
            "/C:/Users/bob/a.txt",
        ] {
            assert!(is_protected(path, home), "{path}");
            assert!(unread(path, home, true) && unread_on_the_way(path, home, true), "{path}");
        }
        // No hidden name is let through on a PC, whoever asks.
        assert!(is_protected_but("/C:/Users/ana/.claude/projects/a.png", home, &[".claude"]));
        // A Mac's home keeps its own rules.
        assert!(is_protected("/Users/ana/Library/a.txt", "/Users/ana") && guarded_by_macos("/Users/ana/Documents/a.txt", "/Users/ana"));
        assert!(!is_protected_but("/Users/ana/.claude/projects/a.png", "/Users/ana", &[".claude"]));
    }
}
