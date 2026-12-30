//! The system's own sandbox (`sandbox-exec`, a seatbelt profile) as the host uses it, on a Mac: one place that turns `changes` rules into profile
//! text, for the programs the host runs on the person's behalf and for the coding run that asks nothing (rule 43).
//!
//! A profile holds the process it is applied to and every process that one starts, however a command is phrased (a loop, a script it wrote, a
//! name it built at run time), which a list of paths handed to the program being held cannot. So that is where the line is drawn, once:
//!
//! - **A program that changes things** (`code_exec`, rules 104 and 105) runs under `changing_profile` with the rules of `changes::program_changes`.
//! - **A coding run that asks nothing** (`code_run` in `bypassPermissions`, rule 43) runs under `unasked_profile` with the rules of
//!   `changes::own_places`: Sylo's own places and nothing else, the same `Reserved` list. It is the person's own account otherwise, as at a terminal.
//!
//! Both refuse what starts something outside the sandbox with the grants a child of Sylo inherits, and a picture of the screen on macOS 26 and later (the barred services). Paths are passed as `-D` parameters and
//! never written into the profile text, so no name can end a string or a pattern. Last match wins, so each part's order is its meaning.
//!
//! The profile text is portable and tested everywhere; applying it needs `/usr/bin/sandbox-exec`, which only a Mac has (`available`).

use std::path::{Path, PathBuf};

use crate::changes::{ChangeRule, Changes, Place, Reserved, Touch, own_places, permits};

/// The sandbox program of the system.
pub const SANDBOX: &str = "/usr/bin/sandbox-exec";

/// What a program under the sandbox may not start or drive: Launch Services (`open` of an app the program wrote runs it with no sandbox), every Apple
/// event (Terminal's `do script`, a login item through System Events), posting keys and the mouse, and the Accessibility interface itself (the
/// service `com.apple.axserver`, through which another app's elements are read and pressed). The last three are the ways a child of Sylo could use
/// the Accessibility and Automation grants it inherits to act in the person's other apps; a coding run needs none of them.
///
/// And every change to what is mounted. A refused place is refused by the path the system resolves it to, and a mount changes what a path leads to
/// without touching a name: a run that ejects the volume a refused place's way crosses and attaches one of its own at the same name, or attaches one
/// over a plain folder above the place (`hdiutil attach -mountpoint ~/.config`), is handed the place, with every name on the way kept in place. The
/// mount is made outside the sandbox (`diskarbitrationd` and the disk-image helpers), where no path rule reaches, so the profile refuses the way to
/// it: the `file-mount` and `file-unmount` operations (`umount`, `mount_nfs`, the unmount `hdiutil detach` makes itself) and the Disk Arbitration
/// service (`hdiutil attach`, `diskutil mount`, `unmount` and `eject`). Measured: with all three, each of those fails; `file-mount` alone leaves
/// a default `hdiutil attach` (at `/Volumes`), and the service alone leaves `umount` and the unmount of `hdiutil detach`. Reading a volume already mounted, by its path, is not
/// touched.
///
/// And a picture of the screen (rule 104 (vii), change `no-screen-pictures`). A child of Sylo inherits the Screen Recording grant the person gives
/// for `look`, so without this a program could take a picture of Sylo's own window while it shows a chat with a person or a Vault item the person
/// revealed. The system hands a program what the screen shows through `replayd` (the service `com.apple.replayd`): `screencapture`, ScreenCaptureKit
/// and `CGDisplayCreateImage` go through it. Measured on macOS 26.5.1, unlocked, with the real `sandbox-exec`: with it refused, `screencapture` of
/// the screen or of a window exits 1 and writes no file, `CGDisplayCreateImage` and `CGWindowListCreateImage` of one window give nothing, and
/// `CGWindowListCreateImage` of the whole screen never returns (it was killed at 25 s, with no picture), where outside the sandbox it gave the
/// screen as it was. So a program the Sylo runs that makes that call stalls there instead of getting pixels, until its run's limit ends it. WindowServer's own
/// services (`com.apple.windowserver.active`) stay reachable: a program still opens and draws its own windows (a headed browser, Electron, the
/// simulators), and refusing them would break every one. The refusal is promised on macOS 26 and later alone: 14 and 15 are not measured, and there the
/// frameworks' capture calls may be served by WindowServer directly, which nothing here refuses. Every profile begins with these.
macro_rules! barred {
    () => {
        concat!(
            "(deny lsopen)\n(deny appleevent-send)\n(deny hid-control)\n(deny mach-lookup (local-name \"com.apple.axserver\"))\n",
            "(deny file-mount)\n(deny file-unmount)\n(deny mach-lookup (global-name \"com.apple.DiskArbitration.diskarbitrationd\"))\n",
            "(deny mach-lookup (global-name \"com.apple.replayd\"))\n"
        )
    };
}

/// The sandbox of a program that changes things. It runs as the person does, with the network, signals and system services of any program of
/// theirs, and the files `changes::program_changes` says it may touch. What it refuses besides is the barred services and the two services that search the
/// Keychain (`security`, the credential helpers of `git` and `gh` read a token through them and can raise a dialog on the person's screen).
/// Last match wins, so the rules for files follow it.
pub const CHANGING_PROFILE: &str =
    concat!("(version 1)\n(allow default)\n", barred!(), "(deny mach-lookup (global-name \"com.apple.SecurityServer\" \"com.apple.securityd.xpc\"))\n");

/// The sandbox of a coding run that asks nothing: the person's account as at a terminal, but for the barred services and Sylo's own places. The Keychain stays
/// reachable, since the program signs in through it (`security` reads its own item), and so does everything the person's account can reach.
pub const UNASKED_PROFILE: &str = concat!("(version 1)\n(allow default)\n", barred!());

/// Whether `program` is a sandbox program this Mac can use: a file the system owns and no one else can write, that can be run. Where it is not, or
/// where this is not a Mac, nothing that needs the sandbox runs.
#[cfg(unix)]
pub fn available_at(program: &Path) -> bool {
    use std::os::unix::fs::MetadataExt;
    std::fs::metadata(program).is_ok_and(|metadata| metadata.is_file() && metadata.uid() == 0 && metadata.mode() & 0o111 != 0 && metadata.mode() & 0o022 == 0)
        && cfg!(target_os = "macos")
}

#[cfg(not(unix))]
pub fn available_at(_: &Path) -> bool {
    false
}

/// How many links `way` follows before it gives up: a bound so that a loop ends. The system gives up at 32 (`MAXSYMLINKS`), counting links alone
/// as this does, so a few more is allowed here: no path that the system can open is ever called a loop.
const MAX_LINKS: usize = 40;

/// How a path leads to where it is: every name the system touches on the way that is not a folder above the place, and the place it comes to.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Way {
    /// Each name the walk touched that the place does not stand on: every symbolic link followed, and every name the walk stepped into and then
    /// left by `..` (what a link led to, a folder, or a name that is not there yet), in the order met, as the system names it (the real folder
    /// it is in and the name it has there). A loop is the links of the loop. Each is a part of the way to the place, whatever it is now: one a
    /// program replaced would lead the same name somewhere else (a link swapped for another, a folder moved away and a link of the program's in
    /// its name: `name/..` is then the folder above the link's target).
    pub passed: Vec<String>,
    /// The real path, links resolved all the way; `None` for a loop of links, or a path that is not absolute.
    pub real: Option<String>,
    /// Nothing is at the path's own name when it was looked at (not even a link), the one look the rules are made from: a name that is not
    /// there yet cannot be made by a program either (`ChangeRule::absent`).
    pub absent: bool,
}

/// The real path of `path`, symbolic links resolved all the way: the system matches a profile's paths against the real path of what a program opens, so
/// a rule named by a path that goes through a link would never be met. See `way`.
pub fn real_path(path: &str) -> Option<String> {
    way(path).real
}

/// How `path` leads to its real place, one name at a time, as the system reads a path: a name that is a link is replaced by what the link says
/// (from the folder it is in, or from the root for an absolute target), `..` is the folder above the one reached so far, and the rest goes on from
/// there. Links met in a path that exists and links met in one that does not are the same thing: a link whose target is not there yet (dotfiles not
/// restored, a synced folder not synced) leads on to that target, so what a rule says is about the place the link will lead to, and not only the
/// name of the link, and what is not there yet is named by the folder that is there, resolved, and the rest. **Every name the walk touches is kept**
/// (`Way::passed`), the ones that are links and the ones it leaves by `..` alike, with no case of its own for either: a program that swaps an inner
/// link (`~/dotfiles` in `~/.config -> ~/dotfiles/config`) hands its place to a folder of its own just as one that moves the final folder does, and
/// so does one that replaces `install` in `~/dotfiles/install/../config` by a link, or links a name that is not there yet (`missing/../cfg`): the
/// system reads `name/..` as the folder above wherever the name leads. A loop of links is those links and no place.
pub fn way(path: &str) -> Way {
    use std::ffi::OsString;
    use std::path::Component;
    fn names_of(path: &Path, todo: &mut Vec<OsString>) {
        // The first to be met goes last, so that `pop` gives it.
        todo.extend(path.components().rev().filter_map(|part| match part {
            Component::Normal(name) => Some(name.to_owned()),
            Component::ParentDir => Some(OsString::from("..")),
            _ => None,
        }));
    }
    let given = Path::new(path);
    if !given.is_absolute() {
        return Way::default();
    }
    let absent = std::fs::symlink_metadata(given).is_err();
    let mut todo: Vec<OsString> = Vec::new();
    names_of(given, &mut todo);
    let mut here = PathBuf::from("/");
    let mut passed: Vec<String> = Vec::new();
    let mut followed = 0;
    while let Some(name) = todo.pop() {
        if name == ".." {
            // The name left behind decided where the walk is as much as a link: it is kept like one (the root has no name).
            if let Some(above) = here.parent() {
                let named = as_the_system_names(above, &here);
                if !passed.contains(&named) {
                    passed.push(named);
                }
            }
            here.pop();
            continue;
        }
        let next = here.join(&name);
        // Not there, or not a link: the name is a folder, a file or nothing yet, and the path goes on from it.
        if !std::fs::symlink_metadata(&next).is_ok_and(|found| found.file_type().is_symlink()) {
            here = next;
            continue;
        }
        let named = as_the_system_names(&here, &next);
        if !passed.contains(&named) {
            passed.push(named);
        }
        followed += 1;
        let Some(target) = (followed <= MAX_LINKS).then(|| std::fs::read_link(&next).ok()).flatten() else {
            return Way { passed, real: None, absent };
        };
        if target.is_absolute() {
            here = PathBuf::from("/");
        }
        names_of(&target, &mut todo);
    }
    Way { real: normalized(&here).to_str().map(str::to_owned), passed, absent }
}

/// `path` with the case the file system keeps for what is there: the nearest folder that is there, canonical, and the rest as it is written.
fn normalized(path: &Path) -> PathBuf {
    let mut rest: Vec<&std::ffi::OsStr> = Vec::new();
    let mut here = path;
    loop {
        if let Ok(real) = std::fs::canonicalize(here) {
            return rest.iter().rev().fold(real, |whole, name| whole.join(name));
        }
        let (Some(name), Some(above)) = (here.file_name(), here.parent()) else { return path.to_path_buf() };
        rest.push(name);
        here = above;
    }
}

/// The path of the link `next`, which is in the folder `here` (reached by following links, so named as it was written and not as the file system keeps
/// it), by the real folder and the name the entry has there: a rule is matched against that, and a case of a name that a link was written in is
/// the person's own.
fn as_the_system_names(here: &Path, next: &Path) -> String {
    let folder = normalized(here);
    let own = next.file_name().map(std::ffi::OsStr::to_owned);
    #[cfg(unix)]
    let name = {
        use std::os::unix::fs::MetadataExt;
        let id = std::fs::symlink_metadata(next).ok().map(|found| found.ino());
        std::fs::read_dir(&folder).ok().and_then(|entries| {
            entries
                .flatten()
                .find(|entry| {
                    entry.metadata().ok().map(|found| found.ino()) == id && entry.file_name().eq_ignore_ascii_case(own.as_deref().unwrap_or_default())
                })
                .map(|entry| entry.file_name())
        })
    };
    #[cfg(not(unix))]
    let name: Option<std::ffi::OsString> = None;
    folder.join(name.or(own).unwrap_or_default()).to_string_lossy().into_owned()
}

/// Prepares the home folder for the rules of a run that is about to start: makes each folder of `changes.folders` that is not there, the folders on the
/// way to a refused place **as that place is named** (`~/.config` on a Mac that has none, above `gh`'s and the family of `~/.config/sylo*`, and
/// `~/.local/state` above the Vault's). Done by the host, as the person's own account would have it, before the profile is built, so that a program
/// under the profile makes `~/.config/gh` or `~/.config/configstore` as it does anywhere, and only the removal of the folder, its being renamed away
/// or over, and a link or a folder of the program's own put in its place stay refused: the folder is there, so nothing can be put in its place.
///
/// What is made is never more than that, and never a folder that a link leads to: where a link leads a refused place away (`~/.config` into a
/// dotfiles folder, a key folder into a synced one) and the target is not there yet, the host makes nothing, not the target nor a folder above it.
/// Making it would write outside the home folder (a folder shared by the accounts, another volume), break a restore that expects an empty place
/// (`git clone` of the dotfiles into `~/dotfiles`) and decide something that is the person's or their sync's: through the link the person's own
/// account fails to make `~/.config/gh` too. The rules refuse the program the same making (`change_rules` denies creating each folder of the way
/// that is not there), so a run cannot make the target, or a link to a folder of its own, and be handed the place.
///
/// This is a step of its own, taken once where a run starts and nowhere else (`code_exec::run`, `harness`'s start of a run that asks nothing, through
/// `prepare_unasked`): rendering a profile (`change_rules`, `changing_profile`, `unasked_profile`) is text alone and makes nothing, so a check
/// that only asks whether a profile can be said, or a test, touches no folder. The rules of the run are made after it, from what is there.
pub fn prepare_home(changes: &Changes) {
    for path in &changes.folders {
        if permits(&changes.files, Touch::Write, path) {
            make_folder(path);
        }
    }
}

/// `prepare_home` for a run that asks nothing (rule 43), for the rules `own_places` makes of `reserved` and `home`. Nothing is made when the
/// profile cannot be said (`unasked_profile`).
pub fn prepare_unasked(reserved: &Reserved, home: &str) {
    if let Some(own) = own_rules(reserved, home) {
        prepare_home(&own);
    }
}

/// `path` as a folder if nothing is there, with the mode a folder of the person's has (`0755`, less their umask).
#[cfg(unix)]
fn make_folder(path: &str) {
    use std::os::unix::fs::DirBuilderExt;
    if std::fs::symlink_metadata(path).is_err() {
        let _ = std::fs::DirBuilder::new().mode(0o755).create(path);
    }
}

#[cfg(not(unix))]
fn make_folder(_: &str) {}

/// A regular expression (the system's, which is a POSIX extended one) that matches `text` and nothing else.
fn quoted(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for letter in text.chars() {
        if "\\.[]()*+?{}|^$".contains(letter) {
            out.push('\\');
        }
        out.push(letter);
    }
    out
}

/// The pattern for the names of `folder` that are `stem` or `stem` and a character that is no letter or digit, and everything in them
/// (`own_config::named`): each letter in both cases, and the long s with the `s`, which a file system that does not tell cases apart folds to it.
fn family_pattern(folder: &str, stem: &str) -> String {
    let mut pattern = format!("^{}/", quoted(folder));
    for letter in stem.chars() {
        let (lower, upper) = (letter.to_ascii_lowercase(), letter.to_ascii_uppercase());
        if lower == 's' {
            pattern.push_str(&format!("([{lower}{upper}]|{})", '\u{17f}'));
        } else {
            pattern.push_str(&format!("[{lower}{upper}]"));
        }
    }
    pattern.push_str("([^A-Za-z0-9]|$)");
    pattern
}

/// The rules that keep a program to what `rules` (`changes`) lets it touch, as profile text and the `-D` parameters it names, numbered from
/// `from`: a refusal is made for the path and for its real path, a permission for the path alone, and a rule is about a read (`file-read*`), a write
/// (`file-write*` and `file-write-unlink`, since a write includes making, renaming over and removing) or a removal alone (`file-write-unlink`).
/// Pure text: no folder is made (`prepare_home` does that, before) and no file is read: what a refusal needs of the file system (the real path, whether
/// the name is there) is in the rule, from the one look it was made from (`ChangeRule`). A family is a pattern, which is a parameter
/// as the paths are (the folder it is in escaped as part of it), for the folder and for its real path.
pub fn change_rules(rules: &[ChangeRule]) -> (String, Vec<(String, String)>) {
    let mut text = String::new();
    let mut params: Vec<(String, String)> = Vec::new();
    for rule in rules {
        let (Place::Under(path) | Place::Only(path) | Place::Family { folder: path, .. }) = &rule.place;
        // A folder above a refused place that could not be made (`prepare_home`) cannot be made by the program either, or moved or linked
        // into place: a link to a folder of the program's own would put the refused place where no rule names it. `file-write-create` for a name
        // that is not there is refused whatever the kind of thing made.
        if !rule.allow && rule.touch == Touch::Remove && matches!(rule.place, Place::Only(_)) && rule.absent {
            let param = format!("R{}", params.len());
            text.push_str(&format!("(deny file-write-create (literal (param \"{param}\")))\n"));
            params.push((param, path.clone()));
        }
        let mut names = vec![path.clone()];
        if !rule.allow {
            names.extend(rule.real.iter().filter(|real| *real != path).cloned());
        }
        let verb = if rule.allow { "allow" } else { "deny" };
        // The system decides a removal by the rules about removals when any covers it, and by those about writes only when none does, whatever
        // their order, so a rule about writes is made for removals too, and the order of the rules means the same for both.
        let operations: &[&str] = match rule.touch {
            Touch::Read => &["file-read*"],
            Touch::Write => &["file-write*", "file-write-unlink"],
            Touch::Remove => &["file-write-unlink"],
        };
        for name in names {
            let param = format!("R{}", params.len());
            let (filter, value) = match &rule.place {
                Place::Under(_) => ("subpath", name),
                Place::Only(_) => ("literal", name),
                Place::Family { stem, .. } => ("regex", family_pattern(&name, stem)),
            };
            for operation in operations {
                text.push_str(&format!("({verb} {operation} ({filter} (param \"{param}\")))\n"));
            }
            params.push((param, value));
        }
    }
    (text, params)
}

/// The whole profile of a program that changes things for these rules: `CHANGING_PROFILE`, the rules for its files, and a refusal to write each of the
/// preference domains named. The system's preferences service writes a domain's file for a program once the program's own side has checked that it
/// may, and that check is met by a domain named as such and the file named as a place, neither alone.
pub fn changing_profile(changes: &Changes) -> (String, Vec<(String, String)>) {
    let (rules, mut params) = change_rules(&changes.files);
    let mut domains = String::new();
    for domain in &changes.domains {
        let param = format!("R{}", params.len());
        domains.push_str(&format!("(deny user-preference-write (preference-domain (param \"{param}\")))\n"));
        params.push((param, domain.clone()));
    }
    (format!("{CHANGING_PROFILE}{rules}{domains}"), params)
}

/// Sylo's own places as the rules of a run that asks nothing, when each can be said as a profile does: none when a place is not an absolute path, when
/// `home` is not canonical, or when no place of Sylo's is named at all.
fn own_rules(reserved: &Reserved, home: &str) -> Option<Changes> {
    let absolute = |place: &String| place.starts_with('/') && !place.contains('\0');
    if !crate::paths::is_canonical(home) || reserved.refused.is_empty() || !reserved.refused.iter().chain(&reserved.unwritable).all(absolute) {
        return None;
    }
    if reserved.domains.iter().any(|domain| domain.is_empty() || domain.contains('\0')) {
        return None;
    }
    Some(own_places(reserved, home))
}

/// The whole profile of a coding run that asks nothing, for `reserved` (Sylo's own places, from the one list the host keeps) in the home folder
/// `home`, and the few files of the run's own folder that the run's helper reads (`readable`, each by its path): the helper is the program's
/// permission and `sylo` server, and it reaches the host over a socket that needs no file rule (a connection is no read of its path), with the
/// run's token, which is in one of these. None when a place cannot be said as a profile does (not an absolute path, or `home` not canonical), so
/// that the run is not started.
pub fn unasked_profile(reserved: &Reserved, home: &str, readable: &[&Path]) -> Option<(String, Vec<(String, String)>)> {
    let own = own_rules(reserved, home)?;
    let (rules, mut params) = change_rules(&own.files);
    let mut text = String::from(UNASKED_PROFILE);
    text.push_str(&rules);
    for domain in &own.domains {
        let param = format!("R{}", params.len());
        text.push_str(&format!("(deny user-preference-write (preference-domain (param \"{param}\")))\n"));
        params.push((param, domain.clone()));
    }
    // Last, so that they outrank the refusals: each file is allowed for a read by its real path, which is what the system matches.
    for file in readable {
        let named = file.to_str().filter(|path| path.starts_with('/'))?;
        let real = real_path(named)?;
        let param = format!("R{}", params.len());
        text.push_str(&format!("(allow file-read* (literal (param \"{param}\")))\n"));
        params.push((param, real));
    }
    Some((text, params))
}

/// `program` and its `arguments` as run under `profile` by the sandbox program `sandbox`: it, the profile's parameters and text, and then the
/// program. The program is the one that was checked, by its path; it runs in the folder and the environment of whoever starts this.
pub fn wrap(sandbox: &Path, profile: &str, params: &[(String, String)], program: &Path, arguments: &[String]) -> (PathBuf, Vec<String>) {
    let mut all: Vec<String> = Vec::new();
    for (name, path) in params {
        all.push("-D".to_owned());
        all.push(format!("{name}={path}"));
    }
    all.extend(["-p".to_owned(), profile.to_owned(), program.to_string_lossy().into_owned()]);
    all.extend(arguments.iter().cloned());
    (sandbox.to_path_buf(), all)
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    fn sylo() -> Reserved {
        Reserved {
            refused: vec![String::from("/Users/ana/Library/Application Support/im.sylo.desktop")],
            unwritable: vec![String::from("/Applications/Sylo.app")],
            domains: vec![String::from("im.sylo.desktop")],
        }
    }

    // The profile of a run that asks nothing refuses Sylo's own places and what starts something outside the sandbox, and nothing else: the person's
    // account is theirs, as at a terminal, so no folder, secret or startup file of the lists a program that changes things is kept from is in it.
    #[test]
    fn the_profile_of_a_run_that_asks_nothing_refuses_sylos_own_places_and_the_barred_services_alone() {
        let (text, params) = unasked_profile(&sylo(), "/Users/ana", &[]).expect("a profile");
        assert!(text.starts_with(UNASKED_PROFILE));
        for barred in ["(deny lsopen)", "(deny appleevent-send)", "(deny hid-control)", "(deny mach-lookup (local-name \"com.apple.axserver\"))"] {
            assert!(text.contains(barred), "{barred}");
        }
        assert!(!text.contains("SecurityServer"), "the program signs in through the Keychain");
        assert!(text.contains("(deny file-read* (subpath (param") && text.contains("(deny file-write* (subpath (param"));
        assert!(text.contains("(deny user-preference-write (preference-domain"));
        let values: Vec<&str> = params.iter().map(|(_, value)| value.as_str()).collect();
        assert!(
            values.contains(&"/Users/ana/Library/Application Support/im.sylo.desktop")
                && values.contains(&"/Applications/Sylo.app")
                && values.contains(&"im.sylo.desktop")
        );
        // no name of the lists a program that changes things is kept from
        assert!(!values.iter().any(|value| value.contains(".ssh") || value.contains(".zshrc") || value.contains(".claude")), "{values:?}");
        // paths are parameters, never profile text
        assert!(!text.contains("/Users/ana") && !text.contains("im.sylo.desktop") && !text.contains("Sylo.app"), "{text}");
    }

    // A mount changes what a path leads to without touching a name, so every profile refuses the mounting itself, each line alone (the operations
    // and the Disk Arbitration service are different ways to it), and nothing else about volumes: reading a mounted volume is by its path.
    #[test]
    fn every_profile_refuses_every_way_to_change_what_is_mounted() {
        let (changing, _) = changing_profile(&Changes::default());
        let (unasked, _) = unasked_profile(&sylo(), "/Users/ana", &[]).expect("a profile");
        for (kind, text) in [("a program that changes things", &changing), ("a run that asks nothing", &unasked)] {
            for line in ["(deny file-mount)", "(deny file-unmount)", "(deny mach-lookup (global-name \"com.apple.DiskArbitration.diskarbitrationd\"))"] {
                assert!(text.lines().any(|found| found == line), "{kind}: {line} is not in the profile: {text}");
            }
            assert!(!text.contains("/Volumes"), "{kind}: a volume is named in the profile");
        }
    }

    // A child of Sylo inherits its Screen Recording grant, so every profile refuses the service through which the system hands a program what the
    // screen shows (rule 104 (vii)), and none refuses WindowServer itself, which every program that draws a window needs.
    #[test]
    fn every_profile_refuses_a_picture_of_the_screen_and_leaves_windows_alone() {
        let (changing, _) = changing_profile(&Changes::default());
        let (unasked, _) = unasked_profile(&sylo(), "/Users/ana", &[]).expect("a profile");
        for (kind, text) in [("a program that changes things", &changing), ("a run that asks nothing", &unasked)] {
            let line = "(deny mach-lookup (global-name \"com.apple.replayd\"))";
            assert!(text.lines().any(|found| found == line), "{kind}: {line} is not in the profile: {text}");
            assert!(!text.contains("windowserver"), "{kind}: WindowServer is refused, so no program could draw a window: {text}");
        }
    }

    // What the line above holds, through the real `sandbox-exec`: `screencapture` under either profile exits with an error and writes no picture,
    // while the same program writes a file at the same place (so the place is not what refused it), and the person's own `screencapture`, outside the
    // sandbox, writes one. Each run asks for one pixel (`-R0,0,1,1`), so no picture of the developer's screen is ever written, even if the refusal
    // went away, and the folder is removed at the end. It runs only when `SYLO_SCREEN_TEST=1` is set, so that a plain `cargo test` neither takes a
    // picture nor raises the Screen Recording prompt on a Mac that has not given it. With the screen locked the pixel is black, so only that it was
    // written is checked. A session with no screen (a runner with no one signed in) or no Screen Recording grant gets no picture outside either, and
    // the test says so and checks nothing. Measured on macOS 26 alone; the refusal is promised from 26 on.
    #[cfg(target_os = "macos")]
    #[test]
    fn screencapture_under_either_profile_writes_no_picture_and_the_persons_own_does() {
        use std::process::{Command, Stdio};
        use std::time::{Duration, Instant};

        // Runs `program` to its end, or ends it after 20 s (a capture refused by the system can wait on a service that never answers): its exit
        // code, None when it was ended.
        fn run(program: &Path, arguments: &[String]) -> Option<i32> {
            let mut child = Command::new(program).args(arguments).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn().expect("starts");
            let limit = Instant::now() + Duration::from_secs(20);
            loop {
                if let Some(status) = child.try_wait().expect("waits") {
                    return status.code();
                }
                if Instant::now() >= limit {
                    let _ = child.kill();
                    let _ = child.wait();
                    return None;
                }
                std::thread::sleep(Duration::from_millis(50));
            }
        }
        if std::env::var_os("SYLO_SCREEN_TEST").is_none_or(|value| value != "1") {
            eprintln!("skipped: set SYLO_SCREEN_TEST=1 to run screencapture under the profiles (it asks for one pixel of the screen)");
            return;
        }
        let written = |path: &Path| std::fs::metadata(path).is_ok_and(|metadata| metadata.len() > 0);
        let screencapture = Path::new("/usr/sbin/screencapture");
        if !available_at(Path::new(SANDBOX)) || !screencapture.exists() {
            eprintln!("skipped: this Mac has no sandbox-exec or screencapture");
            return;
        }
        let one_pixel = |picture: &Path| vec!["-x".to_owned(), "-R0,0,1,1".to_owned(), picture.to_string_lossy().into_owned()];
        let scratch = crate::testing::TempDir::new("sandbox-screen");
        let own = scratch.path().join("own.png");
        let code = run(screencapture, &one_pixel(&own));
        if code != Some(0) || !written(&own) {
            eprintln!("skipped: this session gives no picture of the screen outside the sandbox either (exit {code:?})");
            return;
        }
        let (changing, changing_params) = changing_profile(&Changes::default());
        let (unasked, unasked_params) = unasked_profile(&sylo(), "/Users/ana", &[]).expect("a profile");
        for (kind, text, params) in [("changes", &changing, &changing_params), ("unasked", &unasked, &unasked_params)] {
            let picture = scratch.path().join(format!("{kind}.png"));
            let (sandbox, all) = wrap(Path::new(SANDBOX), text, params, screencapture, &one_pixel(&picture));
            let code = run(&sandbox, &all);
            assert_ne!(code, Some(0), "{kind}: screencapture succeeded under the profile");
            assert!(!written(&picture), "{kind}: a picture of the screen was written under the profile");
            // the twin: the same place is writable under the same profile
            let marker = scratch.path().join(format!("{kind}.mark"));
            let (sandbox, all) = wrap(Path::new(SANDBOX), text, params, Path::new("/bin/sh"), &["-c".to_owned(), format!("echo x > '{}'", marker.display())]);
            assert_eq!(run(&sandbox, &all), Some(0), "{kind}: the program could not run under the profile");
            assert!(written(&marker), "{kind}: the place was refused, so the test shows nothing about the screen");
        }
    }

    // The files the run's helper reads come last, so that they outrank the refusal of the folder that holds them, by real path and as literals alone.
    #[test]
    fn the_files_the_helper_reads_are_allowed_after_the_refusals_each_alone() {
        let scratch = crate::testing::TempDir::new("sandbox-readable");
        let file = scratch.path().join("helper.json");
        std::fs::write(&file, "{}").expect("a file");
        let reserved = Reserved { refused: vec![scratch.canonical().trim_end_matches('/').to_owned()], ..sylo() };
        let (text, params) = unasked_profile(&reserved, "/Users/ana", &[&file]).expect("a profile");
        let allow = text.rfind("(allow file-read* (literal").expect("an allowance");
        assert!(allow > text.rfind("(deny file-read*").expect("a refusal"), "{text}");
        assert!(text[allow..].lines().count() == 1);
        let (name, value) = params.last().expect("a parameter");
        assert!(text.ends_with(&format!("(allow file-read* (literal (param \"{name}\")))\n")));
        assert!(value.ends_with("/helper.json"), "{value}");
        // a relative path for either is no profile
        assert!(unasked_profile(&reserved, "/Users/ana", &[Path::new("helper.json")]).is_none());
    }

    // A place the host cannot say, or none named at all, is no profile: the run is not started without one.
    #[test]
    fn what_cannot_be_said_as_a_profile_is_no_profile() {
        assert!(unasked_profile(&Reserved::default(), "/Users/ana", &[]).is_none(), "no place of Sylo's named");
        assert!(unasked_profile(&Reserved { refused: vec![String::from("Library/x")], ..sylo() }, "/Users/ana", &[]).is_none());
        assert!(unasked_profile(&Reserved { unwritable: vec![String::from("x")], ..sylo() }, "/Users/ana", &[]).is_none());
        assert!(unasked_profile(&Reserved { domains: vec![String::new()], ..sylo() }, "/Users/ana", &[]).is_none());
        assert!(unasked_profile(&sylo(), "Users/ana", &[]).is_none() && unasked_profile(&sylo(), "/Users/ana/../bob", &[]).is_none());
    }

    // A folder above a refused place is made by the host as a run starts (`prepare_home`, `prepare_unasked`), before the profile is built as the person's
    // own would be, and by nothing else: building a profile makes no folder, so a check that only asks whether one can be said makes none. A folder
    // that the program could write nothing in whatever it is (a coding tool's whole folder) and a refused place itself are not made, and the one that
    // cannot be made is refused to the program instead.
    #[test]
    fn a_folder_above_a_refused_place_is_made_by_the_start_of_a_run_alone_not_the_place_nor_a_folder_nothing_can_be_written_in() {
        use crate::changes::program_changes;
        for asks_nothing in [false, true] {
            let person = crate::testing::TempDir::new("sandbox-make");
            let home = person.canonical();
            let reserved = Reserved { refused: vec![format!("{home}/Library/Application Support/im.sylo.desktop")], ..Reserved::default() };
            person.make_dir("Library/Application Support");
            let changes = program_changes(&crate::policy::Policy::default(), &home, true, &reserved);
            let made = |path: &str| person.path().join(path).is_dir();
            // Rendering makes nothing, as often as it is asked.
            for _ in 0..2 {
                if asks_nothing {
                    unasked_profile(&reserved, &home, &[]).expect("a profile");
                } else {
                    changing_profile(&changes);
                }
            }
            for path in [".config", ".local", ".local/state", "Library/Application Support/Google"] {
                assert!(!made(path), "{asks_nothing}: rendering a profile made {path}");
            }
            if asks_nothing {
                prepare_unasked(&reserved, &home);
            } else {
                prepare_home(&changes);
            }
            assert!(made(".config"), "{asks_nothing}: the folder above the family of `.config/sylo*` is made");
            assert!(!made(".config/sylo") && !made(".sylo") && !made(".local/state/sylo-vault-real"), "{asks_nothing}: a refused place is not");
            assert!(made(".local/state"), "{asks_nothing}: the folder above the Vault's state is made, whatever tool is on the Mac");
            assert!(!person.path().join(".config").is_symlink());
            if !asks_nothing {
                assert!(made("Library/Application Support/Google"), "the folder above Chrome's");
                for place in [".codex", ".claude", ".ssh", ".config/gh"] {
                    assert!(!made(place), "{place} is not made");
                }
            }
        }
    }

    // A refused place kept behind a link whose target is not there yet is named by where the link will lead, the rest of a path is kept below it,
    // and every link passed on the way is a link of the way (a loop is those links and no place).
    #[test]
    fn a_link_with_no_target_yet_is_followed_to_where_it_will_lead_and_every_link_on_the_way_is_kept() {
        let person = crate::testing::TempDir::new("sandbox-dangling");
        let home = person.canonical();
        let home = home.trim_end_matches('/').to_owned();
        let away = crate::testing::TempDir::new("sandbox-dangling-away");
        let away_real = away.canonical().trim_end_matches('/').to_owned();
        person.make_dir("Library/Application Support");
        let target = format!("{away_real}/synced/config");
        std::os::unix::fs::symlink(&target, person.path().join(".config")).expect("a link");
        // a relative target, a link in a link, and `..` through what is not there, all lead to the same place
        std::os::unix::fs::symlink(".config", person.path().join("by-name")).expect("a link");
        std::os::unix::fs::symlink(format!("{target}/../config"), person.path().join("by-dots")).expect("a link");
        std::os::unix::fs::symlink("nowhere/..", person.path().join("up")).expect("a link");
        for named in [".config", "by-name", "by-dots"] {
            assert_eq!(real_path(&format!("{home}/{named}/sylo/secrets")).as_deref(), Some(format!("{target}/sylo/secrets").as_str()), "{named}");
        }
        assert_eq!(way(&format!("{home}/by-name/x")).passed, [format!("{home}/by-name"), format!("{home}/.config")], "each link is met in order");
        assert_eq!(real_path(&format!("{home}/up/x")).as_deref(), Some(format!("{home}/x").as_str()), "a link to `nowhere/..` is the folder it is in");
        assert_eq!(real_path(&home).as_deref(), Some(home.as_str()), "what is there is as before");
        assert_eq!(way(&home), Way { passed: Vec::new(), real: Some(home.clone()), absent: false });
        assert_eq!(way("Library/x"), Way::default(), "a path that is not absolute leads nowhere");
        // links that are there, one inside the folder another leads to: the inner link is on the way though the final place is there
        person.make_dir("Dropbox/dotfiles/config/sylo-app");
        std::os::unix::fs::symlink("Dropbox/dotfiles", person.path().join("dotfiles")).expect("a link");
        std::os::unix::fs::symlink(format!("{home}/dotfiles/config"), person.path().join("cfg")).expect("a link");
        let inner = way(&format!("{home}/cfg/sylo-app"));
        assert_eq!(inner.passed, [format!("{home}/cfg"), format!("{home}/dotfiles")]);
        assert_eq!(inner.real.as_deref(), Some(format!("{home}/Dropbox/dotfiles/config/sylo-app").as_str()));
        // a loop of links is no place, and its links are what is left of the way (a trailing step through the loop leads nowhere either)
        std::os::unix::fs::symlink("loop-b", person.path().join("loop-a")).expect("a link");
        std::os::unix::fs::symlink("loop-a", person.path().join("loop-b")).expect("a link");
        let looped = way(&format!("{home}/loop-a/x/.."));
        assert_eq!(looped.real, None);
        assert_eq!(looped.passed, [format!("{home}/loop-a"), format!("{home}/loop-b")]);
        assert_eq!(real_path(&format!("{home}/loop-a/x")), None);
        // a chain longer than the system follows is a loop for the same reason
        for n in 0..=MAX_LINKS {
            std::os::unix::fs::symlink(format!("chain-{}", n + 1), person.path().join(format!("chain-{n}"))).expect("a link");
        }
        assert_eq!(real_path(&format!("{home}/chain-0")), None);
        std::fs::remove_file(person.path().join(format!("chain-{MAX_LINKS}"))).expect("a link");
        std::fs::create_dir(person.path().join(format!("chain-{MAX_LINKS}"))).expect("a folder");
        assert_eq!(real_path(&format!("{home}/chain-0")).as_deref(), Some(format!("{home}/chain-{MAX_LINKS}").as_str()), "the longest the bound lets through");
    }

    // Every name the walk touches is a part of the way, the ones it leaves by `..` as the links: a name that is a folder now, or is not there yet, is
    // swapped for a link by a program that is not kept from it, and the system then reads `name/..` as the folder above wherever the link leads.
    #[test]
    fn a_name_the_walk_leaves_by_dotdot_is_a_part_of_the_way_whether_it_is_there_or_not() {
        let person = crate::testing::TempDir::new("sandbox-dotdot");
        let home = person.canonical().trim_end_matches('/').to_owned();
        person.make_dir("dotfiles/install");
        person.make_dir("dotfiles/config");
        person.make_dir("sub");
        person.make_dir("cfg");
        // what an install script writes (`$(dirname "$0")/../config`), the relative form, and a name that is not there yet
        let installed = way(&format!("{home}/dotfiles/install/../config"));
        assert_eq!(installed.passed, [format!("{home}/dotfiles/install")], "a folder that is there");
        assert_eq!(installed.real.as_deref(), Some(format!("{home}/dotfiles/config").as_str()));
        assert!(!installed.absent);
        std::os::unix::fs::symlink(format!("{home}/dotfiles/install/../config"), person.path().join(".config")).expect("a link");
        std::os::unix::fs::symlink("sub/../cfg", person.path().join("rel")).expect("a link");
        std::os::unix::fs::symlink("missing/../cfg", person.path().join("gone")).expect("a link");
        assert_eq!(way(&format!("{home}/.config")).passed, [format!("{home}/.config"), format!("{home}/dotfiles/install")]);
        assert_eq!(way(&format!("{home}/rel")).passed, [format!("{home}/rel"), format!("{home}/sub")], "relative to the folder the link is in");
        let missing = way(&format!("{home}/gone"));
        assert_eq!(missing.passed, [format!("{home}/gone"), format!("{home}/missing")], "a name that is not there is a part of the way too");
        assert_eq!(missing.real.as_deref(), Some(format!("{home}/cfg").as_str()));
        assert_eq!(way(&format!("{home}/missing/../cfg")).passed, [format!("{home}/missing")]);
        assert!(way(&format!("{home}/missing")).absent && !way(&format!("{home}/dotfiles/install")).absent, "absent is about the path's own name");
        // each name left, one by one, and the folder a link's target is in when `..` leaves the target
        assert_eq!(way(&format!("{home}/dotfiles/install/x/../..")).passed, [format!("{home}/dotfiles/install/x"), format!("{home}/dotfiles/install")]);
        std::os::unix::fs::symlink(format!("{home}/dotfiles/config"), person.path().join("to-config")).expect("a link");
        assert_eq!(
            way(&format!("{home}/to-config/../cfg")).passed,
            [format!("{home}/to-config"), format!("{home}/dotfiles/config")],
            "`..` after a link leaves the link's target, which is as much a part of the way"
        );
        // the root has no name, and no name is listed twice
        assert!(way("/../..").passed.is_empty());
        assert_eq!(way(&format!("{home}/sub/../sub/../cfg")).passed, [format!("{home}/sub")]);
    }

    // A refusal carries the one look it is made from, so the text is made without reading a file: the real path the system matches, and a name that is
    // not there yet cannot be made. Changing the file system after the rules are made changes nothing in the text.
    #[test]
    fn the_text_of_the_rules_is_made_from_the_look_they_carry_and_reads_no_file() {
        use crate::changes::{ChangeRule, Place, Touch};
        let person = crate::testing::TempDir::new("sandbox-look");
        let home = person.canonical().trim_end_matches('/').to_owned();
        person.make_dir("real");
        std::os::unix::fs::symlink(format!("{home}/real"), person.path().join("by-link")).expect("a link");
        let rules =
            [ChangeRule::deny(Touch::Write, Place::Under(format!("{home}/by-link"))), ChangeRule::deny(Touch::Remove, Place::Only(format!("{home}/not-yet")))];
        assert_eq!(rules[0].real.as_deref(), Some(format!("{home}/real").as_str()));
        assert!(rules[1].absent && rules[1].real.is_none());
        let (before, params_before) = change_rules(&rules);
        // the link is retargeted and the missing name made: the text is the same
        std::fs::remove_file(person.path().join("by-link")).expect("a link");
        std::os::unix::fs::symlink("/private/tmp", person.path().join("by-link")).expect("a link");
        person.make_dir("not-yet");
        assert_eq!((before.clone(), params_before.clone()), change_rules(&rules));
        assert!(before.contains("(deny file-write-create (literal (param \"R2\")))"), "{before}");
        assert!(params_before.contains(&(String::from("R1"), format!("{home}/real"))), "{params_before:?}");
        assert!(!params_before.iter().any(|(_, path)| path.starts_with("/private/tmp")), "{params_before:?}");
    }

    // A link whose target is not there yet is kept like any place the link leads, and the host makes nothing for it: the folders above where it
    // leads are not made (they are outside the home folder, or on another volume, or the person's dotfiles that a restore expects to find empty),
    // and each is refused to the program (`file-write-create`), by the real path, so the program cannot make the target or a link on to a folder of
    // its own. What the host does make is the folders of the way as the place is named, whether or not they are on the way of a link.
    #[test]
    fn a_link_with_no_target_yet_makes_nothing_and_each_folder_of_where_it_leads_is_refused_to_the_program() {
        use crate::changes::program_changes;
        let person = crate::testing::TempDir::new("sandbox-dangling-make");
        let home = person.canonical().trim_end_matches('/').to_owned();
        let away = crate::testing::TempDir::new("sandbox-dangling-make-away");
        let away_real = away.canonical().trim_end_matches('/').to_owned();
        person.make_dir("Library/Application Support");
        let target = format!("{away_real}/synced/config");
        std::os::unix::fs::symlink(&target, person.path().join(".config")).expect("a link");
        // `.local` leads to a folder that is there, so `.local/state` is on a link's way and is not made either
        std::os::unix::fs::symlink(&away_real, person.path().join(".local")).expect("a link");
        let reserved = Reserved { refused: vec![format!("{home}/Library/Application Support/im.sylo.desktop")], ..Reserved::default() };
        let changing = program_changes(&crate::policy::Policy::default(), &home, true, &reserved);
        let unasked = crate::changes::own_places(&reserved, &home);
        for (asks_nothing, changes) in [(false, changing), (true, unasked)] {
            let _ = std::fs::remove_dir_all(away.path().join("synced"));
            assert!(!std::path::Path::new(&target).exists());
            prepare_home(&changes);
            assert!(!std::path::Path::new(&format!("{away_real}/synced")).exists(), "{asks_nothing}: a folder above where the link leads was made");
            assert!(!std::path::Path::new(&target).exists() && !std::path::Path::new(&format!("{away_real}/state")).exists());
            assert!(person.path().join("Library/Application Support").is_dir() && std::fs::read_dir(&away_real).expect("a folder").count() == 0);
            let (text, params) = change_rules(&changes.files);
            let value = |name: &str| params.iter().find(|(param, _)| param == name).map(|(_, value)| value.clone());
            let refused_to_make: Vec<String> = text
                .lines()
                .filter_map(|line| line.strip_prefix("(deny file-write-create (literal (param \""))
                .filter_map(|rest| rest.strip_suffix("\")))"))
                .filter_map(value)
                .collect();
            for folder in [format!("{away_real}/synced"), target.clone(), format!("{away_real}/state")] {
                assert!(refused_to_make.contains(&folder), "{asks_nothing}: {folder} is not refused to the program: {refused_to_make:?}");
            }
            let values: Vec<&str> = params.iter().map(|(_, value)| value.as_str()).collect();
            assert!(
                values.iter().any(|value| value.starts_with(&format!("^{}/", quoted(&target)))),
                "{asks_nothing}: the family is refused where the link leads: {values:?}\n{text}"
            );
        }
    }

    // A link on the way is kept like a folder above a refused place, whether or not the place is there: the inner link of two (`~/.config` in a
    // dotfiles folder that is a link into a synced one), a link in a loop, and a link of a link, each with the folders above it, outside the home
    // folder too. Nothing is kept for a place with no link on the way beyond the folders above it.
    #[test]
    fn every_link_on_the_way_to_a_refused_place_is_kept_from_removal_with_the_folders_above_it() {
        use crate::changes::program_changes;
        let person = crate::testing::TempDir::new("sandbox-way-kept");
        let home = person.canonical().trim_end_matches('/').to_owned();
        let away = crate::testing::TempDir::new("sandbox-way-kept-away");
        let away_real = away.canonical().trim_end_matches('/').to_owned();
        person.make_dir("Library/Application Support");
        std::fs::create_dir_all(format!("{away_real}/sync/dotfiles/config")).expect("a folder");
        std::os::unix::fs::symlink(format!("{away_real}/sync/dotfiles"), person.path().join("dotfiles")).expect("a link");
        std::os::unix::fs::symlink(format!("{home}/dotfiles/config"), person.path().join(".config")).expect("a link");
        // `.sylo` and `b` lead to one another
        std::os::unix::fs::symlink("b", person.path().join(".sylo")).expect("a link");
        std::os::unix::fs::symlink(".sylo", person.path().join("b")).expect("a link");
        let reserved = Reserved { refused: vec![format!("{home}/Library/Application Support/im.sylo.desktop")], ..Reserved::default() };
        for changes in [program_changes(&crate::policy::Policy::default(), &home, true, &reserved), crate::changes::own_places(&reserved, &home)] {
            let kept = |path: &str| !permits(&changes.files, Touch::Remove, path);
            for link in [format!("{home}/.config"), format!("{home}/dotfiles"), format!("{home}/.sylo"), format!("{home}/b")] {
                assert!(kept(&link), "{link} is a link on the way and is not kept");
            }
            for folder in [format!("{away_real}/sync"), format!("{away_real}/sync/dotfiles"), format!("{away_real}/sync/dotfiles/config")] {
                assert!(kept(&folder), "{folder} is above where the place really is and is not kept");
            }
            assert!(!kept(&format!("{home}/Documents")) && !kept(&format!("{home}/other")), "a folder beside is not kept");
        }
    }

    /// What the profile `text` with `params` says of `touch` (`file-read*` or `file-write*`) at the canonical `path`, as the system reads it: the last
    /// rule about that operation whose path or folder covers it decides, and none means `(allow default)`. A family's pattern never covers a place
    /// outside `.config`, so it is read as not covering.
    fn says(text: &str, params: &[(String, String)], touch: &str, path: &str) -> bool {
        let mut allowed = true;
        for line in text.lines() {
            let Some((verb, rest)) = line.strip_prefix('(').and_then(|line| line.split_once(' ')) else { continue };
            let Some((operation, rest)) = rest.split_once(' ') else { continue };
            if operation != touch || !matches!(verb, "allow" | "deny") {
                continue;
            }
            let Some(name) = rest.split("(param \"").nth(1).and_then(|rest| rest.split('"').next()) else { continue };
            let Some((_, value)) = params.iter().find(|(param, _)| param == name) else { continue };
            let covers = if rest.starts_with("(subpath") { crate::paths::within(path, value) } else { rest.starts_with("(literal") && path == value };
            if covers {
                allowed = verb == "allow";
            }
        }
        allowed
    }

    // The store of the person's chats with people (the chats spec, rule 54.2) is refused to read and to write under both profiles, by the profile text
    // the sandbox is given, for every channel: rule 104 (iii) names it among Sylo's data, and the host's list of that data is each channel's app data
    // folder (`reserved` in the app, which this mirrors). Named here path by path, after the barred services every profile begins with.
    #[test]
    fn neither_profile_lets_a_program_read_or_write_the_store_of_the_chats_with_people() {
        use crate::changes::program_changes;
        use crate::own_config::{APP_IDS, chats_stores};
        use crate::policy::Policy;
        let home = "/Users/ana";
        let reserved = Reserved {
            refused: APP_IDS.iter().map(|id| format!("{home}/Library/Application Support/{id}")).collect(),
            unwritable: vec![String::from("/Applications/Sylo.app")],
            domains: APP_IDS.iter().map(|id| String::from(*id)).collect(),
        };
        let (changing, changing_params) = changing_profile(&program_changes(&Policy::default(), home, true, &reserved));
        let (unasked, unasked_params) = unasked_profile(&reserved, home, &[]).expect("a profile");
        for (kind, text, params) in [("changes things", &changing, &changing_params), ("asks nothing", &unasked, &unasked_params)] {
            assert!(text.contains(barred!()), "{kind}: the barred services come first");
            for store in chats_stores(home) {
                for path in [store.clone(), format!("{store}/sylo-chats/v.index")] {
                    for touch in ["file-read*", "file-write*", "file-write-unlink"] {
                        assert!(!says(text, params, touch, &path), "{kind}: {touch} of {path}");
                    }
                }
            }
            // and the reading of the profile can tell: the person's own folder is theirs
            assert!(says(text, params, "file-read*", "/Users/ana/Notes/a.txt") && says(text, params, "file-write*", "/Users/ana/Notes/a.txt"), "{kind}");
        }
    }

    #[test]
    fn the_program_is_run_by_the_sandbox_with_its_parameters_first() {
        let (program, arguments) =
            wrap(Path::new(SANDBOX), "(version 1)", &[("R0".to_owned(), "/a b".to_owned())], Path::new("/usr/bin/true"), &["x".to_owned()]);
        assert_eq!(program, Path::new(SANDBOX));
        assert_eq!(arguments, ["-D", "R0=/a b", "-p", "(version 1)", "/usr/bin/true", "x"]);
    }
}
