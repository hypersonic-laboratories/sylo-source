//! Paths on a PC, held in the shape `paths` reads a Mac's in, so the same judging code can read them: the real path `C:\Users\ana\a.txt` is
//! `/C:/Users/ana/a.txt`, a leading `/`, the drive as its own segment and `/` between names. Read from the text alone; nothing here asks the disk.

/// The DOS device names, which Win32 reads as a device in any folder and with any extension.
const DEVICES: [&str; 26] = [
    "CON", "PRN", "AUX", "NUL", "COM0", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8", "COM9", "LPT0", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5",
    "LPT6", "LPT7", "LPT8", "LPT9", "CONIN$", "CONOUT$",
];

/// The prefix of an extended-length path, which Win32 hands to the file system as it is: no name in it is trimmed, made a device or read as `..`.
const EXTENDED: &str = r"\\?\";

/// The most UTF-16 units one name may hold on NTFS and the other file systems Windows mounts.
const LONGEST_NAME: usize = 255;

/// Whether `path` is a canonical path on a PC: `/`, a drive segment of one upper-case ASCII letter and `:`, then any number of segments that each
/// pass [`segment_ok`], joined by `/`, with none after a trailing `/`. `/C:` is the drive's root.
pub fn is_canonical(path: &str) -> bool {
    let Some(rest) = path.strip_prefix('/') else { return false };
    let mut segments = rest.split('/');
    segments.next().is_some_and(|drive| matches!(drive.as_bytes(), [letter, b':'] if letter.is_ascii_uppercase())) && segments.all(segment_ok)
}

/// Whether `segment` may be one name in a path on a PC. Refused: an empty name, `.` and `..`; one holding `\ / : * ? " < > |` or a control
/// character (`:` would name an alternate data stream, or a drive); one ending in `.` or a space, which Win32 trims, so it would reach another
/// name; one longer than 255 UTF-16 units; and a DOS device name, before its first `.` and with trailing spaces removed, in any case (`nul.txt`).
pub fn segment_ok(segment: &str) -> bool {
    const RESERVED: [char; 9] = ['\\', '/', ':', '*', '?', '"', '<', '>', '|'];
    !segment.is_empty()
        && segment != "."
        && segment != ".."
        && !segment.chars().any(|character| RESERVED.contains(&character) || character.is_ascii_control())
        && !segment.ends_with(['.', ' '])
        && segment.encode_utf16().count() <= LONGEST_NAME
        && !is_device(segment)
}

fn is_device(segment: &str) -> bool {
    let stem = segment.split('.').next().unwrap_or_default().trim_end_matches(' ');
    DEVICES.iter().any(|device| device.eq_ignore_ascii_case(stem))
}

/// The canonical text a call's path argument names, before the disk is asked: `~` is `home` (itself canonical), `~/a/b` is `home` and `/a/b`,
/// and `/c:/a/b` or `/C:/a/b` is `/C:/a/b`, the drive letter raised. `None` for anything else, or when a segment fails [`segment_ok`]: a path
/// with no drive (`/a/b`), a Windows path (`C:\a`), `~x`, an empty segment or a trailing `/`.
pub fn of_argument(argument: &str, home: &str) -> Option<String> {
    let path = if argument == "~" {
        home.to_owned()
    } else if let Some(rest) = argument.strip_prefix("~/") {
        format!("{home}/{rest}")
    } else {
        let rest = argument.strip_prefix('/')?;
        let (drive, tail) = rest.split_once('/').map_or((rest, None), |(drive, tail)| (drive, Some(tail)));
        if !matches!(drive.as_bytes(), [letter, b':'] if letter.is_ascii_alphabetic()) {
            return None;
        }
        let drive = drive.to_ascii_uppercase();
        tail.map_or_else(|| format!("/{drive}"), |tail| format!("/{drive}/{tail}"))
    };
    (is_canonical(home) && is_canonical(&path)).then_some(path)
}

/// The canonical path of what `GetFinalPathNameByHandleW` answers with `VOLUME_NAME_DOS`: `\\?\C:\Users\ana` is `/C:/Users/ana`, `\\?\C:\` is
/// `/C:`. `None` for a place on no drive letter (`\\?\UNC\server\share\x`, `\\?\Volume{…}\x`, `\\?\GLOBALROOT\…`), for a path without the
/// `\\?\` prefix, and when a name in it fails [`segment_ok`].
pub fn of_final(final_path: &str) -> Option<String> {
    let (drive, tail) = final_path.strip_prefix(EXTENDED)?.split_once('\\')?;
    if !matches!(drive.as_bytes(), [letter, b':'] if letter.is_ascii_alphabetic()) {
        return None;
    }
    let mut path = format!("/{}", drive.to_ascii_uppercase());
    if !tail.is_empty() {
        for segment in tail.split('\\') {
            if !segment_ok(segment) {
                return None;
            }
            path.push('/');
            path.push_str(segment);
        }
    }
    Some(path)
}

/// The path Win32 is given for a canonical path, in the extended-length form so no name in it is read another way: `/C:/Users/ana` is
/// `\\?\C:\Users\ana`, `/C:` is `\\?\C:\`. `None` unless [`is_canonical`].
pub fn on_disk(canonical: &str) -> Option<String> {
    if !is_canonical(canonical) {
        return None;
    }
    let rest = canonical.strip_prefix('/')?;
    let (drive, tail) = rest.split_once('/').unwrap_or((rest, ""));
    Some(format!("{EXTENDED}{drive}\\{}", tail.replace('/', "\\")))
}

/// The folder in the user folder where Windows keeps every app's settings and data, browsers' profiles and stored sign-ins among them.
const APP_DATA: &str = "AppData";

/// Whether a canonical path is protected on a PC: anywhere but the user folder `home` and inside it, a segment below the home starting with `.`,
/// and the home's `AppData` (in any letter case) and anything in it. The home is compared exactly, as written, so a path in another case is
/// outside it until [`under_home`] has given it the home's own text; a path or a home that isn't canonical protects everything. Read from the
/// text alone: what is marked hidden or system, and the host's own folders, are read on the device.
pub fn is_protected(path: &str, home: &str) -> bool {
    if !is_canonical(path) || !is_canonical(home) {
        return true;
    }
    if path == home {
        return false;
    }
    let Some(rest) = path.strip_prefix(home).and_then(|rest| rest.strip_prefix('/')) else { return true };
    rest.split('/').any(|segment| segment.starts_with('.')) || is_closed(path, home)
}

/// As [`is_protected`], but a hidden segment is no reason: the places the person's own sessions are not reached in (`paths::unread_by_person`).
pub fn is_closed(path: &str, home: &str) -> bool {
    if !is_canonical(path) || !is_canonical(home) {
        return true;
    }
    if path == home {
        return false;
    }
    let Some(rest) = path.strip_prefix(home).and_then(|rest| rest.strip_prefix('/')) else { return true };
    rest.split('/').next().is_some_and(|first| same_name(first, APP_DATA))
}

/// The canonical text `text` with the home's own text in place of its first segments, when those name the home ignoring letter case as the disk
/// does (`/C:/USERS/ANA/a.txt` is `/C:/Users/ana/a.txt` for the home `/C:/Users/ana`); the rest stays as written. `None` for a path outside the
/// home, and when either isn't canonical.
pub fn under_home(text: &str, home: &str) -> Option<String> {
    if !is_canonical(text) || !is_canonical(home) {
        return None;
    }
    let mut segments = text.split('/');
    if !home.split('/').all(|own| segments.next().is_some_and(|written| same_name(written, own))) {
        return None;
    }
    let rest: Vec<&str> = segments.collect();
    Some(if rest.is_empty() { home.to_owned() } else { format!("{home}/{}", rest.join("/")) })
}

/// The canonical path a link at the canonical `link` leads to, from its target as Windows reports a symbolic link's or a junction's: a path on a
/// drive letter (`C:\Users\ana\x`, or with the `\??\` or `\\?\` prefix, a trailing `\` allowed), or a path relative to the link's own folder, whose
/// `.` and `..` are taken as the system takes them, by the text. `None` for a network place, a volume with no drive letter, a path rooted on no
/// drive (`\x`), a drive-relative one (`C:x`), one climbing above its drive, a name [`segment_ok`] refuses, and anything else.
pub fn of_target(target: &str, link: &str) -> Option<String> {
    if !is_canonical(link) {
        return None;
    }
    let prefixed = target.strip_prefix(r"\??\").or_else(|| target.strip_prefix(EXTENDED));
    let bytes = prefixed.unwrap_or(target).as_bytes();
    let path = if let [letter, b':', b'\\', ..] = bytes
        && letter.is_ascii_alphabetic()
    {
        let tail = prefixed.unwrap_or(target).get(3..)?;
        let tail = tail.strip_suffix('\\').unwrap_or(tail);
        let mut path = format!("/{}:", char::from(letter.to_ascii_uppercase()));
        if !tail.is_empty() {
            for segment in tail.split('\\') {
                if !segment_ok(segment) {
                    return None;
                }
                path.push('/');
                path.push_str(segment);
            }
        }
        path
    } else if prefixed.is_some() || target.is_empty() || target.starts_with('\\') || bytes.get(1) == Some(&b':') {
        return None;
    } else {
        let (folder, _) = link.rsplit_once('/').filter(|(folder, _)| !folder.is_empty())?;
        let mut segments: Vec<&str> = folder.split('/').skip(1).collect();
        let relative = target.strip_suffix('\\').unwrap_or(target);
        for segment in relative.split('\\') {
            match segment {
                "." => {}
                // The drive stays: a target that climbs above it names no place on the disk.
                ".." if segments.len() > 1 => {
                    segments.pop();
                }
                ".." => return None,
                name if segment_ok(name) => segments.push(name),
                _ => return None,
            }
        }
        format!("/{}", segments.join("/"))
    };
    is_canonical(&path).then_some(path)
}

/// The extensions Windows runs, installs, mounts or follows when the file is opened, lower case, without the `.`, sorted: the list Microsoft's page
/// "Blocked attachments in Outlook" gives, read 2026-11-23, and `dll ocx sys drv` (loaded by a program run beside them), the MSIX packages and
/// installer file, `searchconnector-ms`, and `iqy ppkg rdp slk` (a web query, a provisioning package, a remote session that shares drives, a
/// spreadsheet that can run commands), which act on opening and that list leaves out.
const RUNNABLE: [&str; 146] = [
    "ade",
    "adp",
    "apk",
    "app",
    "appcontent-ms",
    "appinstaller",
    "application",
    "appref-ms",
    "appx",
    "appxbundle",
    "asp",
    "aspx",
    "asx",
    "bas",
    "bat",
    "bgi",
    "cab",
    "cdxml",
    "cer",
    "chm",
    "cmd",
    "cnt",
    "com",
    "cpl",
    "crt",
    "csh",
    "der",
    "diagcab",
    "dll",
    "drv",
    "exe",
    "fxp",
    "gadget",
    "grp",
    "hlp",
    "hpj",
    "hta",
    "htc",
    "img",
    "inf",
    "ins",
    "iqy",
    "iso",
    "isp",
    "its",
    "jar",
    "jnlp",
    "js",
    "jse",
    "ksh",
    "library-ms",
    "lnk",
    "mad",
    "maf",
    "mag",
    "mam",
    "maq",
    "mar",
    "mas",
    "mat",
    "mau",
    "mav",
    "maw",
    "mcf",
    "mda",
    "mdb",
    "mde",
    "mdt",
    "mdw",
    "mdz",
    "mht",
    "mhtml",
    "msc",
    "msh",
    "msh1",
    "msh1xml",
    "msh2",
    "msh2xml",
    "mshxml",
    "msi",
    "msix",
    "msixbundle",
    "msp",
    "mst",
    "msu",
    "ocx",
    "ops",
    "osd",
    "pcd",
    "pif",
    "pl",
    "plg",
    "ppkg",
    "prf",
    "prg",
    "printerexport",
    "ps1",
    "ps1xml",
    "ps2",
    "ps2xml",
    "psc1",
    "psc2",
    "psd1",
    "psdm1",
    "pssc",
    "pst",
    "py",
    "pyc",
    "pyo",
    "pyw",
    "pyz",
    "pyzw",
    "rdp",
    "reg",
    "scf",
    "scr",
    "sct",
    "search-ms",
    "searchconnector-ms",
    "settingcontent-ms",
    "shb",
    "shs",
    "slk",
    "sys",
    "theme",
    "tmp",
    "udl",
    "url",
    "vb",
    "vbe",
    "vbp",
    "vbs",
    "vhd",
    "vhdx",
    "vsmacros",
    "vsw",
    "webpnp",
    "website",
    "ws",
    "wsb",
    "wsc",
    "wsf",
    "wsh",
    "xbap",
    "xll",
    "xnk",
];

/// The listed extensions an 8.3 alias may not end in, fewer than all: those Windows runs as a program by the name alone, with no question asked, as the
/// shell reads the long one's (`.reg` asks first, `.inf` opens as text, `.url` in a browser, so `x.regex`, `x.info` and `x.urls` are made).
const RUN_BY_NAME: [&str; 15] = ["bat", "cmd", "com", "cpl", "exe", "hta", "lnk", "msi", "msp", "pif", "scr", "vbe", "vbs", "wsf", "wsh"];

/// Whether opening an item named `name` (one segment) could run something or lead elsewhere, so a files op neither makes nor names one: the name
/// `desktop.ini`, which Explorer reads whenever its folder is shown; an extension (the text after the last `.`) that is listed, or starts with `{`,
/// a class id the shell opens the item with; or one whose first three characters, spaces removed, are an extension Windows runs by the name alone,
/// as the 8.3 alias Windows makes beside a long name ends in them (`x.batch` is also `X~1.BAT`). Letter case as the disk compares names.
pub fn runs_when_opened(name: &str) -> bool {
    if same_name(name, "desktop.ini") {
        return true;
    }
    let Some((_, extension)) = name.rsplit_once('.') else { return false };
    let alias: String = extension.chars().filter(|&character| character != ' ').take(3).collect();
    extension.starts_with('{') || RUNNABLE.iter().any(|listed| same_name(extension, listed)) || RUN_BY_NAME.iter().any(|listed| same_name(&alias, listed))
}

// What a PC keeps a file's bytes back for by name: `.env` at either end (rule 98), `_netrc` (where curl reads its logins on Windows), and the
// extensions of Outlook's mail stores, which sit in the user's Documents where a Mac's are in `Library`.
const KEPT_ENV: &str = ".env";
const KEPT_NETRC: &str = "_netrc";
const KEPT_EXTENSIONS: [&str; 2] = [".pst", ".ost"];

/// Whether a PC keeps the bytes of the file named `name` (the last segment of a canonical path, as the disk gives it) to itself: a name that starts or
/// ends with `.env`, is `_netrc`, or ends in `.pst` or `.ost`. Letter case as the disk compares names; `environment.txt`, `x.env.txt` and `netrc` are not.
pub fn kept_by_name(name: &str) -> bool {
    let count = |kept: &str| kept.chars().count();
    let starts = |kept: &str| same_name(&name.chars().take(count(kept)).collect::<String>(), kept);
    let ends = |kept: &str| {
        let tail: Vec<char> = name.chars().rev().take(count(kept)).collect();
        same_name(&tail.into_iter().rev().collect::<String>(), kept)
    };
    starts(KEPT_ENV) || ends(KEPT_ENV) || same_name(name, KEPT_NETRC) || KEPT_EXTENSIONS.iter().any(|extension| ends(extension))
}

/// Whether two names are one on the disk, letter case compared as the disk compares names: each character by its one upper-case form, where it
/// has one (`ſ` is `S`), and by itself where it has none or several.
pub fn same_name(a: &str, b: &str) -> bool {
    fn upper(character: char) -> char {
        let mut upper = character.to_uppercase();
        match (upper.next(), upper.next()) {
            (Some(one), None) => one,
            _ => character,
        }
    }
    a.chars().map(upper).eq(b.chars().map(upper))
}

#[cfg(test)]
mod tests {
    use super::{
        KEPT_ENV, KEPT_EXTENSIONS, KEPT_NETRC, RUN_BY_NAME, RUNNABLE, is_canonical, is_protected, kept_by_name, of_argument, of_final, of_target, on_disk,
        runs_when_opened, segment_ok, under_home,
    };

    const HOME: &str = "/C:/Users/ana";

    #[test]
    fn a_canonical_path_is_a_drive_and_good_names() {
        for path in ["/C:", "/C:/Users", "/C:/Users/ana/Documents/a.txt", "/Z:/x y/.hidden", "/D:/Ünïcode/名前.txt"] {
            assert!(is_canonical(path), "{path}");
        }
        for path in [
            "",
            "/",
            "C:",
            "C:/Users",
            "/c:/Users",
            "/C:/",
            "/C:/Users/",
            "/C:/Users//ana",
            "/C/Users",
            "/CC:/Users",
            "/1:/Users",
            "/Users/ana",
            "/C:/Users/ana/../ana",
            "/C:/Users/ana/./ana",
            "/C:/a.txt:stream",
            "/C:/a/C:",
            "/C:/nul.txt",
            "/C:/name.",
            "/C:\\Users",
            "~/a",
        ] {
            assert!(!is_canonical(path), "{path}");
        }
    }

    #[test]
    fn a_name_is_refused_for_what_windows_would_read_another_way() {
        for segment in ["a.txt", "Documents", ".git", "a b", "CONSOLE", "COM10", "LPT", "nul_", "x.nul", "COM1x.txt", "e\u{301}", "😀"] {
            assert!(segment_ok(segment), "{segment}");
        }
        for segment in ["", ".", "..", "a\\b", "a/b", "a:b", "a*", "a?", "a\"b", "a<b", "a>b", "a|b", "a\0b", "a\u{1f}b", "a\u{7f}b", "a\tb", "a.", "a "] {
            assert!(!segment_ok(segment), "{segment:?}");
        }
        for device in
            ["CON", "con", "Prn", "AUX", "NUL", "nul.txt", "NUL.tar.gz", "nul .txt", "NUL  ", "COM0", "com9", "LPT0", "lpt9.log", "CONIN$", "conout$.x"]
        {
            assert!(!segment_ok(device), "{device}");
        }
        assert!(segment_ok(&"a".repeat(255)));
        assert!(!segment_ok(&"a".repeat(256)));
        // Counted in UTF-16 units: a character outside the basic plane is two.
        assert!(segment_ok(&"😀".repeat(127)) && !segment_ok(&"😀".repeat(128)));
    }

    #[test]
    fn an_argument_names_the_home_folder_or_a_drive() {
        assert_eq!(of_argument("~", HOME).as_deref(), Some(HOME));
        assert_eq!(of_argument("~/Documents/a.txt", HOME).as_deref(), Some("/C:/Users/ana/Documents/a.txt"));
        assert_eq!(of_argument("/c:/a/b", HOME).as_deref(), Some("/C:/a/b"));
        assert_eq!(of_argument("/C:/a/b", HOME).as_deref(), Some("/C:/a/b"));
        assert_eq!(of_argument("/d:", HOME).as_deref(), Some("/D:"));
        for argument in [
            "",
            "/",
            "/a/b",
            "C:\\a",
            "C:/a",
            "~x",
            "~ana/a",
            "~/",
            "~/a//b",
            "~/a/",
            "/C:/",
            "/C:/a/",
            "/C:/a//b",
            "/C:/a/../b",
            "/1:/a",
            "/é:/a",
            "~/a.txt:secret",
            "~/con",
            "~/notes.",
            "a/b",
        ] {
            assert_eq!(of_argument(argument, HOME), None, "{argument}");
        }
        assert_eq!(of_argument("~", "/C:/Users/ana/"), None, "a home folder that isn't canonical names nothing");
        assert_eq!(of_argument("~/a", "/Users/ana"), None);
        assert_eq!(of_argument("/C:/a", "C:\\Users\\ana"), None);
    }

    #[test]
    fn a_final_path_on_a_drive_letter_is_canonical() {
        assert_eq!(of_final(r"\\?\C:\Users\ana").as_deref(), Some("/C:/Users/ana"));
        assert_eq!(of_final(r"\\?\C:\").as_deref(), Some("/C:"));
        assert_eq!(of_final(r"\\?\d:\Data\a.txt").as_deref(), Some("/D:/Data/a.txt"));
        for answer in [
            r"\\?\UNC\server\share\x",
            r"\\?\Volume{0c2a6b43-0000-0000-0000-100000000000}\x",
            r"\\?\GLOBALROOT\Device\HarddiskVolume3\x",
            r"\\?\C:",
            r"\\?\C:\Users\",
            r"\\?\C:\Users\\ana",
            r"\\?\C:\a.txt:stream",
            r"\\?\C:\nul",
            r"\\?\C:\a.",
            r"\\?\C:\a\..\b",
            r"\\?\C:\a/b",
            r"\\.\C:\Users",
            r"C:\Users\ana",
            r"\??\C:\Users",
            "/C:/Users",
            "",
        ] {
            assert_eq!(of_final(answer), None, "{answer}");
        }
    }

    #[test]
    fn a_canonical_path_is_given_to_win32_in_the_extended_form() {
        assert_eq!(on_disk("/C:/Users/ana").as_deref(), Some(r"\\?\C:\Users\ana"));
        assert_eq!(on_disk("/C:").as_deref(), Some(r"\\?\C:\"));
        for path in ["/C:/", "/c:/a", "/a/b", "C:\\a", "/C:/nul", "/C:/a/../b", ""] {
            assert_eq!(on_disk(path), None, "{path}");
        }
    }

    #[test]
    fn a_path_goes_to_the_disk_and_comes_back_as_it_was() {
        for path in ["/C:", "/C:/Users", "/C:/Users/ana/Documents/a b.txt", "/Z:/.hidden/名前"] {
            let disk = on_disk(path).expect("canonical");
            assert_eq!(of_final(&disk).as_deref(), Some(path), "{disk}");
        }
        for answer in [r"\\?\C:\", r"\\?\C:\Users\ana", r"\\?\E:\x y\z.txt"] {
            let canonical = of_final(answer).expect("on a drive letter");
            assert!(is_canonical(&canonical), "{canonical}");
            assert_eq!(on_disk(&canonical).as_deref(), Some(answer));
        }
    }

    #[test]
    fn only_the_user_folder_is_reached_and_in_it_neither_appdata_nor_a_dot_segment() {
        for path in [
            HOME,
            "/C:/Users/ana/Documents/a.txt",
            "/C:/Users/ana/Desktop",
            "/C:/Users/ana/AppDataBackup/a.txt",
            "/C:/Users/ana/Documents/AppData/a.txt",
            "/C:/Users/ana/Library/a.txt",
            "/C:/Users/ana/Sylo/notes.txt",
            "/C:/Users/ana/a.b/c",
        ] {
            assert!(!is_protected(path, HOME), "{path}");
        }
        for path in [
            "/C:/Users/ana/AppData",
            "/C:/Users/ana/AppData/Roaming/x",
            "/C:/Users/ana/appdata/Local/x",
            "/C:/Users/ana/APPDATA",
            "/C:/Users/ana/.ssh/id_ed25519",
            "/C:/Users/ana/Projects/site/.env",
            "/C:/Users/ana/Sylo/.git/config",
            "/C:/Users",
            "/C:",
            "/C:/Windows/System32/config/SAM",
            "/C:/Users/bob/a.txt",
            "/C:/Users/anabel/a.txt",
            "/D:/Users/ana/a.txt",
            "/D:/a.txt",
            "/C:/users/ana/a.txt",
            "/C:/Users/ana/a/../b",
            "/C:/Users/ana/nul.txt",
            "C:\\Users\\ana\\a.txt",
            "~/a.txt",
        ] {
            assert!(is_protected(path, HOME), "{path}");
        }
        assert!(is_protected("/C:/Users/ana/a.txt", "/C:/Users/ana/"), "a home that isn't canonical protects everything");
        assert!(is_protected("/C:/Users/ana/a.txt", "/Users/ana"));
        assert!(is_protected("/C:/Users/ana", "C:\\Users\\ana"));
    }

    #[test]
    fn a_path_under_the_home_in_another_case_takes_the_homes_own_text() {
        assert_eq!(under_home("/C:/USERS/ANA/Documents/a.txt", HOME).as_deref(), Some("/C:/Users/ana/Documents/a.txt"));
        assert_eq!(under_home("/C:/users/Ana", HOME).as_deref(), Some(HOME));
        assert_eq!(under_home(HOME, HOME).as_deref(), Some(HOME));
        assert_eq!(under_home("/C:/Users/ana/documents/A.TXT", HOME).as_deref(), Some("/C:/Users/ana/documents/A.TXT"), "the rest stays as written");
        assert_eq!(under_home("/C:/Users/élan/x", "/C:/Users/Élan").as_deref(), Some("/C:/Users/Élan/x"));
        for text in
            ["/C:/Users/anabel/x", "/C:/Users/an", "/C:/Users", "/C:", "/D:/Users/ana/x", "/C:/Users/bob/ana", "/C:/Users/ana/", "~/x", "C:\\Users\\ana"]
        {
            assert_eq!(under_home(text, HOME), None, "{text}");
        }
        assert_eq!(under_home("/C:/Users/ana/x", "/C:/Users/ana/"), None);
        // A character with no one-letter upper case is compared as it is: `ß` is not `SS`.
        assert_eq!(under_home("/C:/Users/straße/x", "/C:/Users/STRASSE"), None);
    }

    #[test]
    fn a_link_leads_to_a_drive_path_or_one_beside_it_and_never_to_a_network_place() {
        let link = "/C:/Users/ana/Documents/link";
        for (target, expected) in [
            (r"C:\Users\ana\Projects", "/C:/Users/ana/Projects"),
            (r"\??\C:\Users\ana\Projects", "/C:/Users/ana/Projects"),
            (r"\\?\C:\Users\ana\Projects", "/C:/Users/ana/Projects"),
            (r"\??\c:\Users\ana\Projects\", "/C:/Users/ana/Projects"),
            (r"d:\Data", "/D:/Data"),
            (r"C:\", "/C:"),
            (r"\??\E:\", "/E:"),
            ("Projects", "/C:/Users/ana/Documents/Projects"),
            (r"Projects\site", "/C:/Users/ana/Documents/Projects/site"),
            (r".\Projects", "/C:/Users/ana/Documents/Projects"),
            (r"..\AppData\Roaming", "/C:/Users/ana/AppData/Roaming"),
            (r"..\..\..", "/C:"),
            (r"a\..\b\", "/C:/Users/ana/Documents/b"),
            ("名前", "/C:/Users/ana/Documents/名前"),
        ] {
            assert_eq!(of_target(target, link).as_deref(), Some(expected), "{target}");
        }
        for target in [
            r"\\server\share\x",
            r"\??\UNC\server\share\x",
            r"\\?\UNC\server\share\x",
            r"\??\Volume{0c2a6b43-0000-0000-0000-100000000000}\",
            r"\\?\Volume{0c2a6b43-0000-0000-0000-100000000000}\x",
            r"\\?\GLOBALROOT\Device\HarddiskVolume3\x",
            r"\\.\C:\x",
            r"\x",
            r"\",
            "C:",
            "C:x",
            r"\??\C:",
            r"\??\x",
            r"1:\x",
            r"C:\a\..\b",
            r"C:\a\\b",
            r"C:\Users\\",
            r"C:\nul",
            r"C:\a.txt:stream",
            r"C:\a.",
            "C:/Users/ana",
            r"..\..\..\..",
            r"a\\b",
            "a/b",
            "nul.txt",
            "",
        ] {
            assert_eq!(of_target(target, link), None, "{target}");
        }
        // A link at a drive's root has no folder for a relative target to be in; a link that isn't canonical leads nowhere.
        assert_eq!(of_target("x", "/C:"), None);
        assert_eq!(of_target("x", "/C:/link").as_deref(), Some("/C:/x"));
        assert_eq!(of_target(r"C:\x", "C:\\link"), None);
        assert_eq!(of_target(r"C:\x", "/C:/Users/ana/"), None);
    }

    #[test]
    fn every_listed_extension_runs_in_any_letter_case() {
        for listed in RUNNABLE {
            let mixed: String =
                listed.chars().enumerate().map(|(at, character)| if at % 2 == 0 { character.to_ascii_uppercase() } else { character }).collect();
            for name in [format!("x.{listed}"), format!("Report.{}", listed.to_ascii_uppercase()), format!("a b.{mixed}")] {
                assert!(runs_when_opened(&name), "{name}");
            }
        }
    }

    #[test]
    fn the_lists_are_sorted_once_each_in_lower_case_and_the_aliases_are_listed() {
        assert!(RUNNABLE.is_sorted_by(|a, b| a < b) && RUN_BY_NAME.is_sorted_by(|a, b| a < b));
        for listed in RUNNABLE {
            assert!(!listed.is_empty() && listed.bytes().all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-'), "{listed}");
        }
        for short in RUN_BY_NAME {
            assert!(RUNNABLE.contains(&short) && short.len() == 3, "{short}");
        }
    }

    #[test]
    fn desktop_ini_runs_by_its_whole_name() {
        for name in ["desktop.ini", "DESKTOP.INI", "Desktop.ini"] {
            assert!(runs_when_opened(name), "{name}");
        }
        for name in ["settings.ini", "desktop.ini.txt", "my desktop.ini", "desktop"] {
            assert!(!runs_when_opened(name), "{name}");
        }
    }

    #[test]
    fn a_listed_extension_too_long_for_the_alias_rule_runs_by_the_list() {
        for name in ["x.website", "x.library-ms", "x.settingcontent-ms", "x.searchconnector-ms", "Setup.Gadget", "x.tar.jnlp"] {
            assert!(runs_when_opened(name), "{name}");
        }
    }

    // Each acts on opening and is missing from the page the list was read from: a remote session that shares drives, a provisioning package,
    // a web query, a spreadsheet link that can run commands.
    #[test]
    fn what_acts_on_opening_beyond_that_page_runs() {
        for name in ["office.rdp", "setup.ppkg", "prices.iqy", "sheet.SLK"] {
            assert!(runs_when_opened(name), "{name}");
        }
    }

    #[test]
    fn a_class_id_extension_runs() {
        for name in ["x.{20D04FE0-3AEA-1069-A2D8-08002B30309D}", "Tools.{ed7ba470-8e54-465e-825c-99712043e01c}", "x.{"] {
            assert!(runs_when_opened(name), "{name}");
        }
    }

    #[test]
    fn a_long_extension_runs_when_its_short_alias_is_one_windows_runs_by_name() {
        for name in ["x.batch", "x.b a t", "x. exe", "x.exe1", "x.comx"] {
            assert!(runs_when_opened(name), "{name}");
        }
        // Their aliases end in a listed extension (`.MAR`, `.INS`, `.CER`, `.MAS`, `.CSH`, `.JS`) that only the long name's own extension opens.
        for name in ["notes.markdown", "x.install", "x.cert", "x.master", "x.cshtml", "x.j s"] {
            assert!(!runs_when_opened(name), "{name}");
        }
        // Theirs end in one Windows asks about or opens as text or in a browser (`.REG`, `.INF`, `.URL`, `.SCF`), never runs by the name alone.
        for name in ["x.regex", "x.info", "x.urls", "x.scfg"] {
            assert!(!runs_when_opened(name), "{name}");
        }
        for name in ["a.jsx", "x.html", "photo.jpeg", "x.jsonc", "x.psd", "x.b a"] {
            assert!(!runs_when_opened(name), "{name}");
        }
    }

    #[test]
    fn the_device_host_spec_names_these_lists() {
        const SPEC: &str = include_str!("../../../../../docs/specs/device-host/v1.md");
        let paragraph = SPEC.split("\n\n").find(|paragraph| paragraph.contains("with the detail `runnable`")).expect("the paragraph on names Windows runs");
        let ticked = |after: &str, before: &str| -> Vec<&str> {
            let start = paragraph.find(after).expect(after) + after.len();
            let end = start + paragraph[start..].find(before).expect(before);
            paragraph[start..end].split('`').skip(1).step_by(2).collect()
        };
        assert_eq!(ticked("when its extension is one of", "; or when"), RUNNABLE);
        assert_eq!(ticked("the first three characters", "as the short name"), RUN_BY_NAME);
    }

    #[test]
    fn a_name_that_starts_or_ends_with_env_or_is_a_login_or_mail_store_is_kept() {
        for name in
            [".env", "prod.env", "PROD.ENV", ".ENV.local", ".env.production", "a.Env", "_netrc", "_NETRC", "_NetRc", "mail.pst", "x.OST", ".pst", "a b.Pst"]
        {
            assert!(kept_by_name(name), "{name}");
        }
        for name in [
            "environment.txt",
            "x.env.txt",
            "notes.envelope",
            "netrc",
            ".netrc",
            "x_netrc",
            "_netrc.txt",
            "x.psts",
            "x.ost.bak",
            "pst",
            "env",
            "e",
            "",
            "a.txt",
        ] {
            assert!(!kept_by_name(name), "{name}");
        }
    }

    #[test]
    fn the_device_host_spec_names_what_a_pc_keeps_by_name() {
        const SPEC: &str = include_str!("../../../../../docs/specs/device-host/v1.md");
        let paragraph = SPEC
            .split(
                "

",
            )
            .find(|paragraph| paragraph.contains("with the detail `hard_link`"))
            .expect("the paragraph on a file's bytes");
        let sentence = &paragraph[paragraph.find("A file whose name starts or ends").expect("the sentence on names")..];
        let sentence = &sentence[..sentence.find(", in any letter case").expect("its end")];
        let ticked: Vec<&str> = sentence.split('`').skip(1).step_by(2).collect();
        assert_eq!(ticked, [KEPT_ENV, KEPT_NETRC, KEPT_EXTENSIONS[0], KEPT_EXTENSIONS[1]]);
    }

    #[test]
    fn letter_case_is_the_disks_so_a_long_s_is_an_s() {
        for name in ["x.ſcr", "X.ſCR", "x.ınf", "x.ſcript"] {
            assert!(runs_when_opened(name), "{name}");
        }
    }

    #[test]
    fn a_document_and_a_name_without_an_extension_dont_run() {
        for name in ["notes.txt", "a.jsx", "x.html", "report.pdf", "photo.jpeg", "no_extension", "archive.tar.gz", "setup.exe.txt", "x"] {
            assert!(!runs_when_opened(name), "{name}");
        }
        // A name ending in `.` has no extension here; Win32 would trim it to `x.bat`, so `segment_ok` is what refuses it.
        assert!(!runs_when_opened("x.bat.") && !segment_ok("x.bat."));
    }
}
