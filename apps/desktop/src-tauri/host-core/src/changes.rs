//! What a program the host runs that `changes` things may touch on this Mac (rules 104 and 105 of the device-host spec), as rules in order,
//! the way `policy::program_reads` says what a program that only looks may read. A program that changes things writes, so it needs the places
//! tools keep their own state (`.git`, `~/.npm`, `~/Library/Caches`), which rule 23 refuses the files ops. It is held to the person's settings
//! instead, and to a short list of its own:
//!
//! - **The settings.** A folder set to see Deny or see Ask is neither read nor written, a folder whose change is not Allow is not written,
//!   one whose delete is not Allow has nothing removed from it, and the innermost chosen folder around a place decides it, as for the files
//!   ops. The home folder is a folder with every setting Allow unless the person chose it themselves.
//! - **Secrets.** The places `SECRETS` names (keys, credentials, the Keychains, browsers' profiles, Mail and Messages, and what the caller
//!   gives as Sylo's own settings and data) are neither read nor written, whatever folder holds them.
//! - **Persistence.** The places `UNWRITABLE` names (shell startup files, launch items (`LaunchAgents`, `LaunchDaemons`), login items, cron and at, Sylo's app) are
//!   not written, so a program cannot plant what runs later outside the sandbox.
//! - **Moving it away.** The folders above a refused place cannot be renamed or removed, since the place would then be reached by a name no
//!   rule speaks of.
//!
//! Each rule is about one touch: a read, a write (which includes making, renaming over and removing) or a removal alone. The last rule that
//! covers a path and speaks of the touch decides it, and a path no rule covers is allowed. Pure and portable; the host turns the rules into
//! the system's sandbox profile.

use crate::paths;
use crate::policy::{FolderSetting, Policy, SHARED, Verdict, home_unless_chosen};
use crate::sandbox::Way;

/// What a rule is about.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Touch {
    /// Reading a file or listing a folder.
    Read,
    /// Writing, making, renaming over and removing.
    Write,
    /// Removing or renaming away, and nothing else.
    Remove,
}

/// Where a rule applies.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Place {
    /// The folder or file at this path, and everything in it.
    Under(String),
    /// This path alone, and nothing in it.
    Only(String),
    /// Every entry of `folder` named `stem` or `stem` and a character that is no letter or digit (`own_config::named`), in any case, and everything
    /// in it: the entries that are there and the ones that are made later.
    Family { folder: String, stem: String },
}

/// One rule of `program_changes`: whether a touch of a place is allowed.
///
/// A refusal carries what the one look at its path found (`Way`), so that turning rules into profile text (`sandbox::change_rules`) reads no file: the
/// real path the system will match, and whether nothing is at the name yet. Every rule of a place is made from the same look (`Looks`).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ChangeRule {
    pub place: Place,
    pub touch: Touch,
    pub allow: bool,
    /// The real path of the place when it was looked at, links resolved, where it is not the path itself (a refusal is named by both, since the system
    /// matches the real path): none for a permission, a loop of links, or a path that is its own real path.
    pub real: Option<String>,
    /// Nothing was at the place's name when it was looked at (a link is something): a name above a refused place that the host could not make, so
    /// that a program cannot make it either, or move or link a folder of its own into place there.
    pub absent: bool,
}

impl ChangeRule {
    /// A refusal of `touch` of `place`, with the look it is made from.
    pub fn deny_by(touch: Touch, place: Place, way: &Way) -> Self {
        let (Place::Under(path) | Place::Only(path) | Place::Family { folder: path, .. }) = &place;
        let real = way.real.clone().filter(|real| real != path);
        Self { place, touch, allow: false, real, absent: way.absent }
    }

    /// A refusal that looks at its path itself (`Looks` shares one look between the rules of a place).
    pub fn deny(touch: Touch, place: Place) -> Self {
        let (Place::Under(path) | Place::Only(path) | Place::Family { folder: path, .. }) = &place;
        let way = crate::sandbox::way(path);
        Self::deny_by(touch, place, &way)
    }

    /// A permission of `touch` of `place`: named by its path alone.
    pub fn allow(touch: Touch, place: Place) -> Self {
        Self { place, touch, allow: true, real: None, absent: false }
    }

    /// Whether the rule speaks of the canonical `path`.
    pub fn covers(&self, path: &str) -> bool {
        match &self.place {
            Place::Under(root) => paths::within(path, root),
            Place::Only(only) => path == only,
            Place::Family { folder, stem } => path
                .strip_prefix(folder.as_str())
                .and_then(|rest| rest.strip_prefix('/'))
                .is_some_and(|rest| crate::own_config::named(rest.split('/').next().unwrap_or_default(), stem)),
        }
    }

    /// Whether the rule decides a `touch`: a write rule decides a removal too, since a removal is a write, and a removal rule does not decide a write.
    pub fn speaks_of(&self, touch: Touch) -> bool {
        self.touch == touch || (touch == Touch::Remove && self.touch == Touch::Write)
    }
}

/// Whether the rules let a program do `touch` to the canonical `path`: the last rule that covers it and speaks of the touch decides, and none lets it.
pub fn permits(rules: &[ChangeRule], touch: Touch, path: &str) -> bool {
    rules.iter().rev().find(|rule| rule.covers(path) && rule.speaks_of(touch)).is_none_or(|rule| rule.allow)
}

/// What the caller adds to the named places: the app's own, which only it can say (where Sylo keeps its settings and data and where it is installed).
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Reserved {
    /// Places neither read nor written: Sylo's settings and data, in the home folder and anywhere else the app keeps them. Canonical paths.
    pub refused: Vec<String>,
    /// Places not written: Sylo's own app. Canonical paths.
    pub unwritable: Vec<String>,
    /// Preference domains not written: Sylo's own (`im.sylo.desktop`). The system's preferences service writes a domain's file for a program once
    /// the program's own side has checked that it may, and that check refuses only a domain named as such and a file named as a place.
    pub domains: Vec<String>,
}

/// What a program that changes things may touch: the rules for files, in order, and the preference domains it may not write.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Changes {
    pub files: Vec<ChangeRule>,
    pub domains: Vec<String>,
    /// The folders the host makes, shallowest first, when a run starts (`sandbox::prepare_home`), so that they are there to be kept: each is on the
    /// way to a refused place **as that place is named** (`~/.config`, `~/.local/state`), so a folder the person's own account would make.
    /// Never one that is only where a link leads: that is the person's or their sync's to make, and the rules refuse the program making it.
    pub folders: Vec<String>,
}

/// Neither read nor written, as names under the home folder: the keys and credentials tools and people keep there, the system's stores of
/// secrets and the data of the apps that hold the most private things. A name here is refused as a path, so a file of that name is refused
/// as the folder is. Sylo's own state in the home folder (`own_config`) is refused besides, whatever the caller lists.
pub const SECRETS: &[&str] = &[
    ".ssh",
    ".aws",
    ".gnupg",
    ".netrc",
    ".git-credentials",
    ".config/gh",
    ".config/gcloud",
    ".config/op",
    ".azure",
    ".kube",
    ".codex/auth.json",
    ".claude/.credentials.json",
    ".zsh_history",
    ".bash_history",
    "Library/Keychains",
    "Library/Cookies",
    "Library/HTTPStorages",
    "Library/Messages",
    "Library/Mail",
    "Library/Safari",
    "Library/Containers/com.apple.Safari",
    "Library/Calendars",
    "Library/Application Support/AddressBook",
    "Library/Application Support/CallHistoryDB",
    "Library/Application Support/Google/Chrome",
    "Library/Application Support/Chromium",
    "Library/Application Support/BraveSoftware",
    "Library/Application Support/Microsoft Edge",
    "Library/Application Support/Arc",
    "Library/Application Support/Vivaldi",
    "Library/Application Support/com.operasoftware.Opera",
    "Library/Application Support/Firefox",
    "Library/Application Support/zen",
    "Library/Application Support/1Password",
    "Library/Application Support/Bitwarden",
];

/// Not written, as names under the home folder: what runs by itself later, outside any sandbox. The shells' startup files, the launch items,
/// the login items (the file lists and the settings the login window reads), the places a launch item or a login item may be registered, and the
/// coding tools' folders (`.claude`, `.codex`) whole, since the host runs the person's coding tools with their user hooks and enabled plugins'
/// hooks (settings, `hooks/`, `plugins/`). Their two sign-ins stay in `SECRETS`, so they are not read either.
pub const UNWRITABLE: &[&str] = &[
    ".zshenv",
    ".zprofile",
    ".zshrc",
    ".zlogin",
    ".zlogout",
    ".bash_profile",
    ".bash_login",
    ".bashrc",
    ".bash_logout",
    ".profile",
    ".config/fish",
    ".claude",
    ".claude.json",
    ".codex",
    "Library/LaunchAgents",
    "Library/StartupItems",
    "Library/Application Support/com.apple.backgroundtaskmanagementagent",
    "Library/Application Support/com.apple.sharedfilelist",
    "Library/Preferences/com.apple.loginitems.plist",
    "Library/Preferences/com.apple.loginwindow.plist",
];

/// Preference domains not written, whatever the person's settings say: the login window's and the login items', which the system reads at the
/// next sign-in. A domain is refused together with its file (`UNWRITABLE` names both), since the preferences service writes for a program that
/// neither side has refused alone.
pub const UNWRITABLE_DOMAINS: &[&str] = &["com.apple.loginwindow", "com.apple.loginitems"];

/// Not written, outside the home folder, by their real paths: the launch items of every account, the cron and at spools and tables
/// (`/var/at`, `/usr/lib/cron`), and the shell startup files of every account.
pub const UNWRITABLE_SYSTEM: &[&str] = &[
    "/Library/LaunchAgents",
    "/Library/LaunchDaemons",
    "/Library/StartupItems",
    "/private/var/at",
    "/private/etc/crontab",
    "/private/etc/cron.d",
    "/private/etc/periodic",
    "/private/etc/zshenv",
    "/private/etc/zprofile",
    "/private/etc/zshrc",
    "/private/etc/zlogin",
    "/private/etc/bashrc",
    "/private/etc/profile",
];

/// The one look at each path that the rules of a run are made from: how it leads to its real place (`sandbox::way`), taken the first time the path is
/// asked for and kept, so that the refusals of a place, the names kept on the way to it and the rules' text all come from the same reading of the file
/// system, and a link retargeted between two of them cannot make them disagree.
#[derive(Default)]
struct Looks(std::collections::HashMap<String, Way>);

impl Looks {
    fn of(&mut self, path: &str) -> Way {
        self.0.entry(String::from(path)).or_insert_with(|| crate::sandbox::way(path)).clone()
    }

    /// A refusal of `touch` of `place`, from the look at its path.
    fn deny(&mut self, touch: Touch, place: Place) -> ChangeRule {
        let (Place::Under(path) | Place::Only(path) | Place::Family { folder: path, .. }) = &place;
        let way = self.of(path);
        ChangeRule::deny_by(touch, place, &way)
    }
}

/// What a program that changes things may touch, as rules in order (see the module): the last that covers a path and speaks of the touch decides
/// it. `home` is canonical. With no Full Disk Access it also touches nothing in the places macOS guards with a pop-up of its own (rule 16), so
/// that no program raises one.
pub fn program_changes(policy: &Policy, home: &str, full_disk: bool, reserved: &Reserved) -> Changes {
    use Place::Under;
    use Touch::{Read, Remove, Write};
    let mut looks = Looks::default();
    let mut domains = reserved.domains.clone();
    domains.extend(UNWRITABLE_DOMAINS.iter().map(|domain| String::from(*domain)));
    if !paths::is_canonical(home) {
        return Changes {
            files: vec![ChangeRule::deny(Read, Under(String::from(home))), ChangeRule::deny(Write, Under(String::from(home)))],
            domains,
            folders: Vec::new(),
        };
    }
    let guarded = |path: &str| !full_disk && paths::guarded_by_macos(path, home);
    let home_folder = home_unless_chosen(&policy.folders, home);
    // Shallowest first, and where one folder is listed twice the stricter last, so that the innermost folder's setting is the last to speak.
    let mut folders: Vec<&FolderSetting> = policy.folders.iter().chain(&home_folder).filter(|folder| paths::is_canonical(&folder.root)).collect();
    folders.sort_by_key(|folder| (folder.root.len(), folder.see != Verdict::Allow, folder.change != Verdict::Allow, folder.delete != Verdict::Allow));
    let reachable = |root: &str| paths::within(root, home) || paths::within(root, "/Volumes");
    // Other disks and the folder the Mac's accounts share are outside the home folder, so the files ops refuse them, and no program touches them
    // but in a folder the person chose on a disk.
    let mut rules: Vec<ChangeRule> = Vec::new();
    for outside in ["/Volumes", SHARED] {
        rules.push(looks.deny(Read, Under(String::from(outside))));
        rules.push(looks.deny(Write, Under(String::from(outside))));
    }
    for folder in &folders {
        let root = &folder.root;
        if folder.see != Verdict::Allow {
            rules.push(looks.deny(Read, Under(root.clone())));
            rules.push(looks.deny(Write, Under(root.clone())));
            continue;
        }
        if reachable(root) {
            rules.push(ChangeRule::allow(Read, Under(root.clone())));
        }
        if folder.change != Verdict::Allow {
            rules.push(looks.deny(Write, Under(root.clone())));
        } else if reachable(root) {
            rules.push(ChangeRule::allow(Write, Under(root.clone())));
            rules.push(if folder.delete == Verdict::Allow { ChangeRule::allow(Remove, Under(root.clone())) } else { looks.deny(Remove, Under(root.clone())) });
        }
    }
    // The places macOS guards stay guarded after every folder, a chosen one in them too.
    let mut guarded_places: Vec<String> = paths::GUARDED_HOME_FOLDERS.iter().map(|name| format!("{home}/{name}")).collect();
    guarded_places.extend(paths::GUARDED_LIBRARY_FOLDERS.iter().map(|name| format!("{home}/Library/{name}")));
    guarded_places.extend(folders.iter().filter(|folder| folder.see == Verdict::Allow).map(|folder| folder.root.clone()));
    let mut refused: Vec<String> = Vec::new();
    for place in guarded_places.into_iter().filter(|place| guarded(place)) {
        rules.push(looks.deny(Read, Under(place.clone())));
        rules.push(looks.deny(Write, Under(place.clone())));
        refused.push(place);
    }
    // The secrets and what the app keeps are neither read nor written, whatever folder holds them.
    let secrets = SECRETS.iter().map(|name| format!("{home}/{name}")).chain(reserved.refused.iter().cloned());
    forbid(&mut looks, &mut rules, &mut refused, secrets, &[Read, Write]);
    forbid_own(&mut looks, &mut rules, &mut refused, home);
    // What runs later is not written.
    let persistence = UNWRITABLE
        .iter()
        .map(|name| format!("{home}/{name}"))
        .chain(UNWRITABLE_SYSTEM.iter().map(|path| String::from(*path)))
        .chain(reserved.unwritable.iter().cloned());
    forbid(&mut looks, &mut rules, &mut refused, persistence, &[Write]);
    // A folder cannot be moved or removed with a refused place in it, whatever the refusal is about: the place would be reached by a new name.
    refused.extend(folders.iter().filter(|folder| folder.see != Verdict::Allow || folder.change != Verdict::Allow).map(|folder| folder.root.clone()));
    let (kept, folders) = keep_in_place(&mut looks, home, &refused);
    rules.extend(kept);
    Changes { files: rules, domains, folders }
}

/// Refuses each `touch` of each of `places` and notes the place as refused (`keep_in_place` then guards the way to it).
fn forbid(looks: &mut Looks, rules: &mut Vec<ChangeRule>, refused: &mut Vec<String>, places: impl IntoIterator<Item = String>, touches: &[Touch]) {
    for place in places {
        rules.extend(touches.iter().map(|touch| looks.deny(*touch, Place::Under(place.clone()))));
        refused.push(place);
    }
}

/// Sylo's own state in the home folder (`own_config`), neither read nor written, whatever the caller lists: the places that are there or named
/// (`own_config::places`, each with the folders a link may lead to and the ones above), and the family of `~/.config/sylo-<name>` as a pattern, so
/// that a name made while the run goes on is refused as the ones that were there.
fn forbid_own(looks: &mut Looks, rules: &mut Vec<ChangeRule>, refused: &mut Vec<String>, home: &str) {
    for (folder, stem) in crate::own_config::families(home) {
        for touch in [Touch::Read, Touch::Write] {
            rules.push(looks.deny(touch, Place::Family { folder: folder.clone(), stem: stem.to_owned() }));
        }
    }
    forbid(looks, rules, refused, crate::own_config::places(std::path::Path::new(home)), &[Touch::Read, Touch::Write]);
}

/// The rules that keep each folder and link on the way to a refused place from being moved or removed, and the folders of those that the host makes: the
/// place would be reached by a new name that no rule speaks of. The system matches the real path, so the way to a place is every folder above it
/// as it is named (in the home folder), **every name the system touches to get to it** (`sandbox::Way::passed`: `~/.config` kept in a dotfiles folder, which
/// is itself a link into a synced one: a program that swapped an inner link for a folder of its own would be handed the place, and so would one that
/// broke a loop of links into a folder; and each name the walk steps into and leaves by `..`, as `install` in `~/dotfiles/install/../config` or
/// `missing` in `missing/../cfg`: made a link of the program's own, `name/..` is the folder above wherever the name leads now), and the folders above
/// where it really is, even when a link has no target yet. Each name is kept the same way, itself and the folders above it, and a name that is not
/// there cannot be made (`ChangeRule::absent`). A loop needs no case of its own: it is the links of the loop, kept, and no place. The second part is
/// the folders of the named way in the home folder that no link is in (see `Changes::folders`): none of the rest is ever made by the host.
fn keep_in_place(looks: &mut Looks, home: &str, refused: &[String]) -> (Vec<ChangeRule>, Vec<String>) {
    // The folders above `path` (and `path` itself when `itself`) that are kept, but for the home folder and what holds it, and the folders of the
    // system's top (the ones that hold a volume or the system, which a program cannot move).
    fn keep(kept: &mut Vec<String>, home_real: &str, path: &str, itself: bool) {
        let mut way = String::new();
        let mut segments = path.trim_start_matches('/').split('/').peekable();
        while let Some(segment) = segments.next() {
            if segments.peek().is_none() && !itself {
                break;
            }
            way.push('/');
            way.push_str(segment);
            let top = way.matches('/').count() == 1;
            if !top && !paths::within(home_real, &way) && !kept.contains(&way) {
                kept.push(way.clone());
            }
        }
    }
    let mut kept: Vec<String> = Vec::new();
    let mut folders: Vec<String> = Vec::new();
    let home_way = looks.of(home);
    let home_real = home_way.real.clone().unwrap_or_else(|| String::from(home));
    for place in refused {
        // As named: each folder between the home folder and the place.
        if let Some(rest) = place.strip_prefix(home).and_then(|rest| rest.strip_prefix('/')) {
            let mut way = String::from(home);
            let mut segments = rest.split('/').peekable();
            while let Some(segment) = segments.next() {
                if segments.peek().is_none() {
                    break;
                }
                way.push('/');
                way.push_str(segment);
                if !kept.contains(&way) {
                    kept.push(way.clone());
                }
                // Made only where nothing but the home folder's own way is touched: a folder reached through a link is on a link's target path.
                let by_link = looks.of(&way).passed.iter().any(|name| !home_way.passed.contains(name));
                if !by_link && !folders.contains(&way) {
                    folders.push(way.clone());
                }
            }
        }
        // As the system reaches it: each name it touches on the way, and the folders above where it comes to.
        let way = looks.of(place);
        for name in &way.passed {
            keep(&mut kept, &home_real, name, true);
        }
        if let Some(real) = way.real.filter(|real| real != place) {
            keep(&mut kept, &home_real, &real, false);
        }
    }
    (kept.into_iter().map(|name| looks.deny(Touch::Remove, Place::Only(name))).collect(), folders)
}

/// What a run that asks nothing may not touch, and nothing besides (rule 43): Sylo's own places and the preference domains they hold, from the
/// same `Reserved` that `program_changes` refuses a program that changes things, made by the same rules. Everything else is the person's own,
/// as it is for the program at a terminal. `home` is canonical.
pub fn own_places(reserved: &Reserved, home: &str) -> Changes {
    let mut looks = Looks::default();
    let mut rules = Vec::new();
    let mut refused = Vec::new();
    forbid(&mut looks, &mut rules, &mut refused, reserved.refused.iter().cloned(), &[Touch::Read, Touch::Write]);
    forbid_own(&mut looks, &mut rules, &mut refused, home);
    forbid(&mut looks, &mut rules, &mut refused, reserved.unwritable.iter().cloned(), &[Touch::Write]);
    let (kept, folders) = keep_in_place(&mut looks, home, &refused);
    rules.extend(kept);
    Changes { files: rules, domains: reserved.domains.clone(), folders }
}

#[cfg(test)]
mod tests {
    use super::{Place, Reserved, Touch, UNWRITABLE, UNWRITABLE_SYSTEM, own_places, permits, program_changes};
    use crate::policy::{FolderSetting, Policy, Verdict};

    const HOME: &str = "/Users/ana";

    fn folder(root: &str, see: Verdict, change: Verdict, delete: Verdict) -> FolderSetting {
        FolderSetting { root: String::from(root), sylo: false, see, change, delete }
    }

    fn sylo() -> Reserved {
        Reserved {
            refused: vec![
                String::from("/Users/ana/Library/Application Support/im.sylo.desktop"),
                String::from("/Users/ana/Library/Preferences/im.sylo.desktop.plist"),
            ],
            unwritable: vec![String::from("/Applications/Sylo.app")],
            domains: vec![String::from("im.sylo.desktop")],
        }
    }

    fn can(policy: &Policy, full_disk: bool, touch: Touch, path: &str) -> bool {
        permits(&program_changes(policy, HOME, full_disk, &sylo()).files, touch, path)
    }

    fn open() -> Policy {
        Policy::default()
    }

    #[test]
    fn a_program_reads_and_writes_where_the_tools_keep_their_state() {
        for path in [
            "/Users/ana/Sylo/a.txt",
            "/Users/ana/Projects/app/.git/config",
            "/Users/ana/Projects/app/.git/index.lock",
            "/Users/ana/.gitconfig",
            "/Users/ana/.npm/_cacache/index",
            "/Users/ana/.cargo/registry/x",
            "/Users/ana/Library/Caches/pip/x",
            "/Users/ana/Library/Caches/Homebrew/x",
            "/Users/ana/.cache/x",
            "/tmp/x",
            "/private/var/folders/xx/yy/T/x",
            "/opt/homebrew/Cellar/x",
        ] {
            for touch in [Touch::Read, Touch::Write, Touch::Remove] {
                assert!(can(&open(), true, touch, path), "{touch:?} {path}");
            }
        }
    }

    #[test]
    fn the_secrets_are_neither_read_nor_written() {
        for path in [
            "/Users/ana/.ssh",
            "/Users/ana/.ssh/id_ed25519",
            "/Users/ana/.aws/credentials",
            "/Users/ana/.gnupg/private-keys-v1.d/k",
            "/Users/ana/.netrc",
            "/Users/ana/.config/gh/hosts.yml",
            "/Users/ana/Library/Keychains/login.keychain-db",
            "/Users/ana/Library/Application Support/Google/Chrome/Default/Cookies",
            "/Users/ana/Library/Application Support/Firefox/Profiles/x/logins.json",
            "/Users/ana/Library/Safari/History.db",
            "/Users/ana/Library/Messages/chat.db",
            "/Users/ana/Library/Mail/V10/x",
            "/Users/ana/Library/Application Support/im.sylo.desktop/hands/policy.json",
            "/Users/ana/Library/Preferences/im.sylo.desktop.plist",
        ] {
            for touch in [Touch::Read, Touch::Write, Touch::Remove] {
                assert!(!can(&open(), true, touch, path), "{touch:?} {path}");
            }
        }
        // Not a secret: the next name over, and the folders around.
        for path in ["/Users/ana/.sshx/a", "/Users/ana/.config/other", "/Users/ana/Library/Application Support/Other/a"] {
            assert!(can(&open(), true, Touch::Write, path), "{path}");
        }
    }

    #[test]
    fn what_runs_later_is_read_but_not_written() {
        for path in [
            "/Users/ana/.zshrc",
            "/Users/ana/.zprofile",
            "/Users/ana/.zshenv",
            "/Users/ana/.bashrc",
            "/Users/ana/.bash_profile",
            "/Users/ana/.profile",
            "/Users/ana/.config/fish/config.fish",
            "/Users/ana/Library/LaunchAgents/x.plist",
            "/Users/ana/Library/Application Support/com.apple.backgroundtaskmanagementagent/backgrounditems.btm",
            "/Library/LaunchDaemons/x.plist",
            "/Library/LaunchAgents/x.plist",
            "/private/var/at/tabs/ana",
            "/private/etc/crontab",
            "/Applications/Sylo.app/Contents/MacOS/Sylo",
        ] {
            assert!(can(&open(), true, Touch::Read, path), "read {path}");
            assert!(!can(&open(), true, Touch::Write, path), "write {path}");
            assert!(!can(&open(), true, Touch::Remove, path), "remove {path}");
        }
        for name in UNWRITABLE {
            assert!(!can(&open(), true, Touch::Write, &format!("{HOME}/{name}")), "{name}");
        }
        for path in UNWRITABLE_SYSTEM {
            assert!(!can(&open(), true, Touch::Write, path), "{path}");
        }
    }

    #[test]
    fn a_folder_cannot_be_moved_away_with_a_refused_place_in_it() {
        for path in ["/Users/ana/Library", "/Users/ana/.config", "/Users/ana/Library/Application Support", "/Users/ana/Library/Application Support/Google"] {
            assert!(!can(&open(), true, Touch::Remove, path), "remove {path}");
            // Only the folder itself: what is in it is its own.
            assert!(can(&open(), true, Touch::Write, path), "write {path}");
        }
        assert!(can(&open(), true, Touch::Remove, "/Users/ana/Library/Caches/x"));
        assert!(can(&open(), true, Touch::Remove, "/Users/ana/Sylo"));
        assert!(can(&open(), true, Touch::Remove, "/Users/ana"), "the home folder is not above anything in it");
        let policy =
            Policy { remote: false, paused: false, folders: vec![folder("/Users/ana/Documents/Private", Verdict::Deny, Verdict::Deny, Verdict::Deny)] };
        assert!(!can(&policy, true, Touch::Remove, "/Users/ana/Documents"));
        assert!(can(&policy, true, Touch::Remove, "/Users/ana/Documents/Open"));
    }

    #[test]
    fn a_folder_set_to_see_deny_or_ask_is_neither_read_nor_written() {
        let policy = Policy {
            remote: false,
            paused: false,
            folders: vec![
                folder("/Users/ana/Documents/Private", Verdict::Deny, Verdict::Allow, Verdict::Allow),
                folder("/Users/ana/Work", Verdict::Ask, Verdict::Allow, Verdict::Allow),
                folder("/Users/ana/Documents/Private/Open", Verdict::Allow, Verdict::Allow, Verdict::Allow),
            ],
        };
        for path in ["/Users/ana/Documents/Private/tax.pdf", "/Users/ana/Documents/Private/2025/tax.pdf", "/Users/ana/Work/plan.txt"] {
            for touch in [Touch::Read, Touch::Write, Touch::Remove] {
                assert!(!can(&policy, true, touch, path), "{touch:?} {path}");
            }
        }
        // A folder the person chose inside a denied one is its own.
        for touch in [Touch::Read, Touch::Write, Touch::Remove] {
            assert!(can(&policy, true, touch, "/Users/ana/Documents/Private/Open/a.txt"), "{touch:?}");
            assert!(can(&policy, true, touch, "/Users/ana/Documents/lease.pdf"), "{touch:?}");
        }
    }

    #[test]
    fn a_folder_whose_change_is_not_allow_is_read_but_not_written_and_one_whose_delete_is_not_allow_keeps_what_is_in_it() {
        let policy = Policy {
            remote: false,
            paused: false,
            folders: vec![
                folder("/Users/ana/Archive", Verdict::Allow, Verdict::Ask, Verdict::Allow),
                folder("/Users/ana/Ledger", Verdict::Allow, Verdict::Deny, Verdict::Deny),
                folder("/Users/ana/Notes", Verdict::Allow, Verdict::Allow, Verdict::Ask),
                folder("/Users/ana/Archive/Today", Verdict::Allow, Verdict::Allow, Verdict::Allow),
            ],
        };
        for path in ["/Users/ana/Archive/a.txt", "/Users/ana/Ledger/a.txt", "/Users/ana/Ledger/deep/b.txt"] {
            assert!(can(&policy, true, Touch::Read, path), "read {path}");
            assert!(!can(&policy, true, Touch::Write, path), "write {path}");
            assert!(!can(&policy, true, Touch::Remove, path), "remove {path}");
        }
        assert!(can(&policy, true, Touch::Write, "/Users/ana/Notes/a.txt"));
        assert!(!can(&policy, true, Touch::Remove, "/Users/ana/Notes/a.txt"));
        assert!(can(&policy, true, Touch::Write, "/Users/ana/Archive/Today/a.txt"), "the folder inside is its own");
        assert!(can(&policy, true, Touch::Remove, "/Users/ana/Archive/Today/a.txt"));
        assert!(can(&policy, true, Touch::Write, "/Users/ana/Elsewhere/a.txt"), "the home folder allows");
    }

    #[test]
    fn the_places_the_files_ops_refuse_outside_the_home_folder_are_not_touched_but_in_a_folder_chosen_on_a_disk() {
        let policy = Policy { remote: false, paused: false, folders: vec![folder("/Volumes/Backup/Work", Verdict::Allow, Verdict::Allow, Verdict::Allow)] };
        for path in ["/Volumes/Backup/a.txt", "/Volumes/Other/a.txt", "/Users/Shared/a.txt"] {
            assert!(!can(&policy, true, Touch::Read, path) && !can(&policy, true, Touch::Write, path), "{path}");
        }
        assert!(can(&policy, true, Touch::Read, "/Volumes/Backup/Work/a.txt") && can(&policy, true, Touch::Write, "/Volumes/Backup/Work/a.txt"));
        // Nor in a folder the person chose in the folder the accounts share.
        let shared = Policy { remote: false, paused: false, folders: vec![folder("/Users/Shared/Team", Verdict::Allow, Verdict::Allow, Verdict::Allow)] };
        assert!(!can(&shared, true, Touch::Write, "/Users/Shared/Team/a.txt"));
    }

    #[test]
    fn without_full_disk_access_nothing_macos_guards_is_touched() {
        for path in [
            "/Users/ana/Downloads/a.pdf",
            "/Users/ana/Desktop",
            "/Users/ana/Documents/lease.pdf",
            "/Users/ana/Pictures/a.jpg",
            "/Users/ana/Library/Containers/com.x/Data/a",
            "/Users/ana/Library/Group Containers/group.x/a",
            "/Users/ana/Library/Mobile Documents/com~apple~CloudDocs/a",
        ] {
            for touch in [Touch::Read, Touch::Write] {
                assert!(!can(&open(), false, touch, path), "{touch:?} {path}");
                assert!(can(&open(), true, touch, path), "{touch:?} {path} with Full Disk Access");
            }
        }
        // A folder the person chose in a guarded place stays guarded, and the rest of the home folder is as before.
        let policy =
            Policy { remote: false, paused: false, folders: vec![folder("/Users/ana/Documents/Chosen", Verdict::Allow, Verdict::Allow, Verdict::Allow)] };
        assert!(!can(&policy, false, Touch::Write, "/Users/ana/Documents/Chosen/a.txt"));
        assert!(can(&open(), false, Touch::Write, "/Users/ana/Sylo/a.txt"));
    }

    #[test]
    fn no_setting_lets_a_secret_or_a_startup_file_through() {
        let policy = Policy {
            remote: false,
            paused: false,
            folders: vec![
                folder("/Users/ana", Verdict::Allow, Verdict::Allow, Verdict::Allow),
                folder("/Users/ana/.ssh", Verdict::Allow, Verdict::Allow, Verdict::Allow),
                folder("/Users/ana/.zshrc", Verdict::Allow, Verdict::Allow, Verdict::Allow),
                folder("/Users/ana/Library/LaunchAgents", Verdict::Allow, Verdict::Allow, Verdict::Allow),
            ],
        };
        assert!(!can(&policy, true, Touch::Read, "/Users/ana/.ssh/id_ed25519"));
        assert!(!can(&policy, true, Touch::Write, "/Users/ana/.ssh/authorized_keys"));
        assert!(!can(&policy, true, Touch::Write, "/Users/ana/.zshrc"));
        assert!(!can(&policy, true, Touch::Write, "/Users/ana/Library/LaunchAgents/x.plist"));
    }

    #[test]
    fn the_preference_domains_the_app_names_and_the_login_ones_are_passed_on_for_the_host_to_refuse() {
        let login = ["com.apple.loginwindow", "com.apple.loginitems"];
        assert_eq!(program_changes(&open(), HOME, true, &sylo()).domains, ["im.sylo.desktop", login[0], login[1]]);
        assert_eq!(program_changes(&open(), HOME, true, &Reserved::default()).domains, login);
        assert_eq!(
            program_changes(&open(), "/Users/ana/../bob", true, &sylo()).domains,
            ["im.sylo.desktop", login[0], login[1]],
            "also when the home folder is refused whole"
        );
    }

    // Sylo's own state in the home folder (`own_config`) is on the list of both kinds of run whatever the caller's `Reserved` names, so no list of a
    // caller can leave it out: the family of `~/.config/sylo` and `~/.config/sylo-<name>`, whatever its case and whether a name is there yet, and the
    // folders (`~/.sylo`, the real-Vault state, the development Pod's data). A name that only looks like Sylo's, and the rest of the account, are open.
    #[test]
    fn sylos_own_state_in_the_home_folder_is_refused_to_both_kinds_of_run_whatever_the_caller_lists() {
        let fenced = [
            "/Users/ana/.config/sylo/secrets/openai",
            "/Users/ana/.config/sylo/mcp.json",
            "/Users/ana/.config/sylo",
            "/Users/ana/.config/sylo-app/hub/dev-1.key",
            "/Users/ana/.config/SYLO-late/k",
            "/Users/ana/.config/Sylo",
            "/Users/ana/.config/\u{17f}ylo-x/k",
            "/Users/ana/.sylo/dev-tokens-local.json",
            "/Users/ana/.local/state/sylo-vault-real/lock",
            "/Users/ana/.sylo3-development/pod-data/k",
        ];
        let beside = [
            "/Users/ana/.config/gh-not-listed/x",
            "/Users/ana/.config/sylophone/x",
            "/Users/ana/.config/sylo2",
            "/Users/ana/.config/mysylo/x",
            "/Users/ana/.local/state/other/x",
            "/Users/ana/.sylo-not-ours/x",
            "/Users/ana/Notes.txt",
        ];
        for reserved in [sylo(), Reserved::default()] {
            let own = own_places(&reserved, HOME).files;
            let changing = program_changes(&open(), HOME, true, &reserved).files;
            for (kind, rules) in [("asks nothing", &own), ("changes things", &changing)] {
                for path in fenced {
                    for touch in [Touch::Read, Touch::Write, Touch::Remove] {
                        assert!(!permits(rules, touch, path), "{kind}: {path} {touch:?}");
                    }
                }
                for path in beside {
                    for touch in [Touch::Read, Touch::Write] {
                        assert!(permits(rules, touch, path), "{kind}: {path} {touch:?}");
                    }
                }
                assert!(!permits(rules, Touch::Remove, "/Users/ana/.config"), "{kind}: the folder above it cannot be moved away");
            }
        }
    }

    // Each name is checked here by its own literal path, so that a name taken out of a list turns this red and not only a test that loops over the list.
    #[test]
    fn every_secret_is_named_once_with_its_path() {
        for name in [
            ".ssh/id_ed25519",
            ".aws/credentials",
            ".gnupg/pubring.kbx",
            ".netrc",
            ".git-credentials",
            ".config/gh/hosts.yml",
            ".config/gcloud/credentials.db",
            ".config/op/config",
            ".azure/accessTokens.json",
            ".kube/config",
            ".codex/auth.json",
            ".claude/.credentials.json",
            ".zsh_history",
            ".bash_history",
            "Library/Keychains/login.keychain-db",
            "Library/Cookies/Cookies.binarycookies",
            "Library/HTTPStorages/x",
            "Library/Messages/chat.db",
            "Library/Mail/V10/x",
            "Library/Safari/History.db",
            "Library/Containers/com.apple.Safari/Data/x",
            "Library/Calendars/x",
            "Library/Application Support/AddressBook/x",
            "Library/Application Support/CallHistoryDB/x",
            "Library/Application Support/Google/Chrome/Default/Cookies",
            "Library/Application Support/Chromium/Default/Cookies",
            "Library/Application Support/BraveSoftware/x",
            "Library/Application Support/Microsoft Edge/x",
            "Library/Application Support/Arc/x",
            "Library/Application Support/Vivaldi/x",
            "Library/Application Support/com.operasoftware.Opera/x",
            "Library/Application Support/Firefox/Profiles/x/logins.json",
            "Library/Application Support/zen/x",
            "Library/Application Support/1Password/x",
            "Library/Application Support/Bitwarden/x",
        ] {
            let path = format!("{HOME}/{name}");
            assert!(!can(&open(), true, Touch::Read, &path), "{name} is read");
            assert!(!can(&open(), true, Touch::Write, &path), "{name} is written");
        }
        assert_eq!(super::SECRETS.len(), 35, "a name was added to the list: name it above too");
    }

    #[test]
    fn every_place_that_runs_later_is_named_once_with_its_path() {
        for name in [
            ".zshenv",
            ".zprofile",
            ".zshrc",
            ".zlogin",
            ".zlogout",
            ".bash_profile",
            ".bash_login",
            ".bashrc",
            ".bash_logout",
            ".profile",
            ".config/fish/config.fish",
            ".claude/settings.json",
            ".claude/settings.local.json",
            ".claude/hooks/pre.sh",
            ".claude/plugins/cache/m/p/hooks/hooks.json",
            ".claude.json",
            ".codex/config.toml",
            ".codex/hooks.json",
            "Library/LaunchAgents/x.plist",
            "Library/StartupItems/x",
            "Library/Application Support/com.apple.backgroundtaskmanagementagent/backgrounditems.btm",
            "Library/Application Support/com.apple.sharedfilelist/x",
            "Library/Preferences/com.apple.loginitems.plist",
            "Library/Preferences/com.apple.loginwindow.plist",
        ] {
            let path = format!("{HOME}/{name}");
            assert!(!can(&open(), true, Touch::Write, &path), "{name} is written");
            assert!(!can(&open(), true, Touch::Remove, &path), "{name} is removed");
            assert!(can(&open(), true, Touch::Read, &path), "{name} is not read");
        }
        for path in [
            "/Library/LaunchAgents/x.plist",
            "/Library/LaunchDaemons/x.plist",
            "/Library/StartupItems/x",
            "/private/var/at/tabs/ana",
            "/private/etc/crontab",
            "/private/etc/cron.d/x",
            "/private/etc/periodic/daily/x",
            "/private/etc/zshenv",
            "/private/etc/zprofile",
            "/private/etc/zshrc",
            "/private/etc/zlogin",
            "/private/etc/bashrc",
            "/private/etc/profile",
        ] {
            assert!(!can(&open(), true, Touch::Write, path), "{path} is written");
        }
        assert_eq!(UNWRITABLE.len(), 20, "a name was added to the list: name it above too");
        assert_eq!(UNWRITABLE_SYSTEM.len(), 13, "a path was added to the list: name it above too");
    }

    #[test]
    fn the_programs_the_host_runs_itself_and_their_places_are_not_written_when_the_caller_names_them() {
        let reserved = Reserved {
            unwritable: vec![
                String::from("/Users/ana/.local/bin/claude"),
                String::from("/Users/ana/.local/share/claude"),
                String::from("/opt/homebrew/bin/brew"),
            ],
            ..Reserved::default()
        };
        let rules = program_changes(&open(), HOME, true, &reserved).files;
        for path in ["/Users/ana/.local/bin/claude", "/Users/ana/.local/share/claude/versions/2.1.0", "/opt/homebrew/bin/brew"] {
            assert!(!permits(&rules, Touch::Write, path), "{path} is written");
            assert!(permits(&rules, Touch::Read, path), "{path} is not read");
        }
        assert!(permits(&rules, Touch::Write, "/Users/ana/.local/bin/other"), "a program of the person's own is theirs to change");
    }

    #[test]
    fn the_coding_tools_folders_are_read_but_not_written_whole_and_their_sign_ins_are_neither() {
        // The host runs the person's Claude Code and Codex with their user hooks and the hooks of the plugins enabled there, so a file written
        // under either folder is run later outside the sandbox.
        for path in [
            "/Users/ana/.claude/hooks/pre.sh",
            "/Users/ana/.claude/plugins/cache/m/p/hooks/hooks.json",
            "/Users/ana/.claude/agents/x.md",
            "/Users/ana/.codex/hooks.json",
            "/Users/ana/.codex/prompts/x.md",
        ] {
            assert!(!can(&open(), true, Touch::Write, path), "{path} is written");
            assert!(!can(&open(), true, Touch::Remove, path), "{path} is removed");
            assert!(can(&open(), true, Touch::Read, path), "{path} is not read");
        }
        for path in ["/Users/ana/.claude/.credentials.json", "/Users/ana/.codex/auth.json"] {
            assert!(!can(&open(), true, Touch::Read, path), "{path} is read");
            assert!(!can(&open(), true, Touch::Write, path), "{path} is written");
        }
        // A hook may name a script anywhere, and that script is the person's: a folder next to them is theirs to change.
        assert!(can(&open(), true, Touch::Write, "/Users/ana/.claude.d/x"));
        assert!(can(&open(), true, Touch::Write, "/Users/ana/Projects/hooks/pre.sh"));
    }

    #[test]
    fn a_home_folder_that_is_not_canonical_is_refused_whole() {
        let rules = program_changes(&open(), "/Users/ana/../bob", true, &Reserved::default()).files;
        assert!(!permits(&rules, Touch::Read, "/Users/ana/../bob/a"));
        assert!(!permits(&rules, Touch::Write, "/Users/ana/../bob/a"));
        assert!(rules.iter().all(|rule| matches!(rule.place, Place::Under(_)) && !rule.allow));
    }

    // A refused place kept somewhere else and reached by a link (`~/.config` in a dotfiles folder, `~/.ssh` the same, a folder of keys in a synced
    // folder outside the home folder) is reached by a new name if the folder it really is in is moved away, so every folder above where it really is
    // cannot be moved or removed either, for both kinds of run and for every refused place, not only the ones the person named by a link.
    #[cfg(unix)]
    #[test]
    fn a_folder_above_where_a_refused_place_really_is_cannot_be_moved_away_either() {
        use std::os::unix::fs::symlink;
        let person = crate::testing::TempDir::new("keep-real");
        let outside = crate::testing::TempDir::new("keep-real-outside");
        let (home, away) = (person.canonical(), outside.canonical());
        for folder in ["dotfiles/config/sylo/secrets", "dotfiles/config/sylo-app", "dotfiles/ssh", "dotfiles/more"] {
            person.make_dir(folder);
        }
        outside.make_dir("sync/keys");
        symlink(format!("{home}/dotfiles/config"), format!("{home}/.config")).expect("a link");
        symlink(format!("{home}/dotfiles/ssh"), format!("{home}/.ssh")).expect("a link");
        symlink(format!("{away}/sync/keys"), format!("{home}/.sylo")).expect("a link");
        let reserved = Reserved { refused: vec![format!("{home}/Library/Application Support/im.sylo.desktop")], ..Reserved::default() };
        let asks_nothing = own_places(&reserved, &home).files;
        let changes = program_changes(&open(), &home, true, &reserved).files;
        for (kind, rules) in [("asks nothing", &asks_nothing), ("changes things", &changes)] {
            for way in [format!("{home}/.config"), format!("{home}/dotfiles"), format!("{home}/dotfiles/config"), format!("{away}/sync")] {
                assert!(!permits(rules, Touch::Remove, &way), "{kind}: {way} is moved away");
            }
            // what is beside them is the person's own, and so are the system's folders at the top
            for way in [format!("{home}/dotfiles/more"), format!("{home}/Notes"), String::from("/Users"), String::from("/private"), home.clone()] {
                assert!(permits(rules, Touch::Remove, &way), "{kind}: {way} is held");
            }
        }
    }
}
