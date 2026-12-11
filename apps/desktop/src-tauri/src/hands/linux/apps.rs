//! The apps of a Linux desktop: the installed ones from their desktop entries (freedesktop's `.desktop` files), which of them a window or a
//! process belongs to, and which are never reached. Standard library only, and the matching is pure, so it is tested on every system.
//!
//! An app's id is its desktop entry's id (`org.gnome.Calculator`), the nearest Linux has to a bundle id. A window of an app that has no
//! entry is known by its window class or its program's name, lowercased.

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};

/// The id the policy knows Sylo's own windows by (`sensitive::OWN_APP`): nothing the hands post can answer Sylo's own Ask.
pub const OWN_APP: &str = "im.sylo.desktop";
/// What a Linux app that must never be reached is known by, so the portable policy refuses it: an id from `sensitive::PROTECTED_APPS`.
const PROTECTED_AS: &str = "com.apple.SecurityAgent";
const SETTINGS_AS: &str = "com.apple.systempreferences";
const PASSWORDS_AS: &str = "com.apple.Passwords";
const LOGIN_AS: &str = "com.apple.loginwindow";

/// Desktop entry ids (lowercase, without `.desktop`), program names and window classes of Linux apps that play the role of a protected app,
/// and the portable id that stands for the role. Until `sensitive::PROTECTED_APPS` and `TERMINAL_APPS` list Linux ids, this is what keeps the
/// hands out of the places that take the person's password or run their commands.
const PROTECTED: &[(&str, &str)] = &[
    ("polkit-gnome-authentication-agent-1", PROTECTED_AS),
    ("polkit-kde-authentication-agent-1", PROTECTED_AS),
    ("lxqt-policykit-agent", PROTECTED_AS),
    ("mate-polkit", PROTECTED_AS),
    ("gcr-prompter", PROTECTED_AS),
    ("pinentry", PROTECTED_AS),
    ("pinentry-gtk-2", PROTECTED_AS),
    ("pinentry-gnome3", PROTECTED_AS),
    ("pinentry-qt", PROTECTED_AS),
    ("ssh-askpass", PROTECTED_AS),
    ("gnome-control-center", SETTINGS_AS),
    ("org.gnome.settings", SETTINGS_AS),
    ("systemsettings", SETTINGS_AS),
    ("org.kde.systemsettings", SETTINGS_AS),
    ("xfce4-settings-manager", SETTINGS_AS),
    ("org.gnome.seahorse.application", PASSWORDS_AS),
    ("seahorse", PASSWORDS_AS),
    ("org.gnome.keyring", PASSWORDS_AS),
    ("kwalletmanager5", PASSWORDS_AS),
    ("org.kde.kwalletmanager5", PASSWORDS_AS),
    ("1password", PASSWORDS_AS),
    ("bitwarden", PASSWORDS_AS),
    ("keepassxc", PASSWORDS_AS),
    ("keepass2", PASSWORDS_AS),
    ("enpass", PASSWORDS_AS),
    ("proton pass", PASSWORDS_AS),
    ("gdm", LOGIN_AS),
    ("gnome-shell", LOGIN_AS),
    ("org.gnome.shell", LOGIN_AS),
    ("sddm-greeter", LOGIN_AS),
    ("lightdm-gtk-greeter", LOGIN_AS),
    ("xscreensaver", LOGIN_AS),
    ("i3lock", LOGIN_AS),
    ("swaylock", LOGIN_AS),
    // Terminals: a command typed into one runs it, and the portable policy's terminal floors know the Mac's ids only.
    ("org.gnome.terminal", LOGIN_AS),
    ("gnome-terminal", LOGIN_AS),
    ("gnome-terminal-server", LOGIN_AS),
    ("org.gnome.console", LOGIN_AS),
    ("org.gnome.ptyxis", LOGIN_AS),
    ("org.kde.konsole", LOGIN_AS),
    ("konsole", LOGIN_AS),
    ("xterm", LOGIN_AS),
    ("uxterm", LOGIN_AS),
    ("xfce4-terminal", LOGIN_AS),
    ("mate-terminal", LOGIN_AS),
    ("lxterminal", LOGIN_AS),
    ("tilix", LOGIN_AS),
    ("terminator", LOGIN_AS),
    ("alacritty", LOGIN_AS),
    ("kitty", LOGIN_AS),
    ("wezterm", LOGIN_AS),
    ("org.wezfurlong.wezterm", LOGIN_AS),
    ("foot", LOGIN_AS),
    ("st", LOGIN_AS),
    ("urxvt", LOGIN_AS),
    ("rxvt", LOGIN_AS),
    ("com.mitchellh.ghostty", LOGIN_AS),
    ("ghostty", LOGIN_AS),
    ("guake", LOGIN_AS),
    ("yakuake", LOGIN_AS),
];

/// What an app is known by to the policy: the portable id of the protected role it plays, if any of its names is listed, otherwise its own id.
pub fn policy_id(id: &str, names: &[&str]) -> String {
    let lower = |text: &str| text.trim().trim_end_matches(".desktop").to_lowercase();
    let wanted: Vec<String> = std::iter::once(id).chain(names.iter().copied()).map(lower).collect();
    PROTECTED.iter().find(|(listed, _)| wanted.iter().any(|name| name == listed)).map_or_else(|| String::from(id), |(_, role)| String::from(*role))
}

/// What a desktop entry says of an app.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Entry {
    /// The file's name without `.desktop`.
    pub id: String,
    pub name: String,
    /// The program the Exec line starts: its base name.
    pub program: String,
    pub wm_class: String,
    pub hidden: bool,
}

/// Reads the `[Desktop Entry]` group of a `.desktop` file's text. `None` when it has none or names no program.
pub fn parse_entry(id: &str, text: &str) -> Option<Entry> {
    let mut entry = Entry { id: String::from(id.trim_end_matches(".desktop")), ..Entry::default() };
    let mut inside = false;
    let mut program = None;
    for line in text.lines().map(str::trim) {
        if line.starts_with('[') {
            inside = line == "[Desktop Entry]";
            continue;
        }
        if !inside || line.starts_with('#') {
            continue;
        }
        let Some((key, value)) = line.split_once('=') else { continue };
        match key.trim() {
            "Name" => entry.name = String::from(value.trim()),
            "Exec" => program = value.split_whitespace().find(|word| !word.starts_with('%') && !word.contains('=') && *word != "env").map(String::from),
            "StartupWMClass" => entry.wm_class = String::from(value.trim()),
            "NoDisplay" | "Hidden" => entry.hidden |= value.trim() == "true",
            _ => {}
        }
    }
    let program = program?;
    // `env FOO=1 app`: the first word that isn't the launcher or an assignment is the program.
    entry.program = Path::new(&program).file_name()?.to_string_lossy().into_owned();
    Some(entry)
}

/// The folders desktop entries live in, from the environment's data directories: `data_home` (`XDG_DATA_HOME`, or `~/.local/share`) and
/// `data_dirs` (`XDG_DATA_DIRS`, or the two system ones), then the Flatpak and Snap exports.
pub fn folders(data_home: Option<&str>, data_dirs: Option<&str>, home: Option<&str>) -> Vec<PathBuf> {
    let mut roots: Vec<PathBuf> = Vec::new();
    roots.extend(data_home.filter(|path| !path.is_empty()).map(PathBuf::from).or_else(|| home.map(|home| Path::new(home).join(".local/share"))));
    let dirs = data_dirs.filter(|dirs| !dirs.is_empty()).unwrap_or("/usr/local/share:/usr/share");
    roots.extend(dirs.split(':').filter(|path| !path.is_empty()).map(PathBuf::from));
    roots.push(PathBuf::from("/var/lib/flatpak/exports/share"));
    roots.extend(home.map(|home| Path::new(home).join(".local/share/flatpak/exports/share")));
    roots.push(PathBuf::from("/var/lib/snapd/desktop"));
    let mut found: Vec<PathBuf> = Vec::new();
    for path in roots.into_iter().map(|root| root.join("applications")) {
        if path.is_dir() && !found.contains(&path) {
            found.push(path);
        }
    }
    found
}

/// The installed apps by id, from the desktop entries in `folders` (an earlier folder wins, as the person's own do over the system's).
pub fn installed(folders: &[PathBuf]) -> HashMap<String, Entry> {
    let mut found: HashMap<String, Entry> = HashMap::new();
    for folder in folders {
        let Ok(files) = fs::read_dir(folder) else { continue };
        for path in files.filter_map(Result::ok).map(|file| file.path()).filter(|path| path.extension().is_some_and(|extension| extension == "desktop")) {
            let Some(id) = path.file_stem().and_then(|stem| stem.to_str()) else { continue };
            if found.contains_key(id) {
                continue;
            }
            if let Some(entry) = fs::read_to_string(&path).ok().and_then(|text| parse_entry(id, &text)) {
                found.insert(String::from(id), entry);
            }
        }
    }
    found
}

/// The desktop entry of the app `id`, read from the first folder that has `<id>.desktop`.
pub fn entry(folders: &[PathBuf], id: &str) -> Option<Entry> {
    // An id is a file name: one that names a path is no app.
    if id.is_empty() || id.contains('/') || id.contains('\0') || id.starts_with('.') {
        return None;
    }
    let file = format!("{}.desktop", id.trim_end_matches(".desktop"));
    folders.iter().find_map(|folder| fs::read_to_string(folder.join(&file)).ok().and_then(|text| parse_entry(&file, &text)))
}

/// What a running window or process says of itself.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Running<'a> {
    /// WM_CLASS's two names.
    pub instance: &'a str,
    pub class: &'a str,
    /// The base name of the process's program (`/proc/<pid>/exe`), when it could be read.
    pub program: Option<&'a str>,
}

/// Whether a window or process belongs to the app `id`, whose desktop entry is `entry` when it has one: by the entry's id, its
/// StartupWMClass or its program, or, with no entry, by the id itself. Ignores case, as policy ids are matched.
pub fn belongs(id: &str, entry: Option<&Entry>, running: &Running<'_>) -> bool {
    let lower = |text: &str| text.trim().trim_end_matches(".desktop").to_lowercase();
    let names = [lower(running.instance), lower(running.class), running.program.map(lower).unwrap_or_default()];
    let mut wanted = vec![lower(id)];
    if let Some(entry) = entry {
        wanted.extend([lower(&entry.id), lower(&entry.wm_class), lower(&entry.program)]);
    }
    wanted.iter().filter(|wanted| !wanted.is_empty()).any(|wanted| names.iter().any(|name| name == wanted))
}

/// The id a window with no known entry is called by: its class (or program), lowercased, which `belongs` matches back to it.
pub fn id_of_unlisted(running: &Running<'_>) -> Option<String> {
    let name = [running.class, running.instance].into_iter().chain(running.program).find(|name| !name.trim().is_empty())?;
    Some(name.trim().to_lowercase())
}

#[cfg(test)]
mod tests {
    use super::{Entry, Running, belongs, folders, id_of_unlisted, installed, parse_entry, policy_id};

    const CALCULATOR: &str = "[Desktop Entry]\nName=Calculator\nName[de]=Rechner\nExec=gnome-calculator %U\nStartupWMClass=gnome-calculator\nNoDisplay=false\n\n[Desktop Action new]\nName=New\nExec=other\n";

    #[test]
    fn a_desktop_entry_is_read_from_its_main_group_only() {
        let entry = parse_entry("org.gnome.Calculator.desktop", CALCULATOR).expect("entry");
        assert_eq!(
            entry,
            Entry {
                id: String::from("org.gnome.Calculator"),
                name: String::from("Calculator"),
                program: String::from("gnome-calculator"),
                wm_class: String::from("gnome-calculator"),
                hidden: false
            }
        );
        assert_eq!(parse_entry("x", "[Desktop Entry]\nName=No exec\n"), None);
        let wrapped = parse_entry("w", "[Desktop Entry]\nName=W\nExec=env FOO=1 /opt/app/bin/wrapped --flag %f\n").expect("entry");
        assert_eq!(wrapped.program, "wrapped", "env and its assignments are not the program");
        assert!(parse_entry("h", "[Desktop Entry]\nName=H\nExec=h\nNoDisplay=true\n").is_some_and(|entry| entry.hidden));
    }

    #[test]
    fn a_window_belongs_to_its_app_by_id_class_or_program() {
        let entry = parse_entry("org.gnome.Calculator", CALCULATOR);
        let window = Running { instance: "gnome-calculator", class: "Gnome-calculator", program: None };
        assert!(belongs("org.gnome.Calculator", entry.as_ref(), &window));
        assert!(
            belongs("org.gnome.calculator", entry.as_ref(), &Running { program: Some("gnome-calculator"), ..Running::default() }),
            "ignoring case, by program"
        );
        assert!(!belongs("org.gnome.Calculator", entry.as_ref(), &Running { instance: "firefox", class: "Firefox", program: Some("firefox") }));
        assert!(!belongs("", None, &Running::default()), "an empty id matches nothing");
        assert!(belongs("xclock", None, &Running { class: "XClock", instance: "xclock", program: None }));
        assert_eq!(id_of_unlisted(&Running { class: "XClock", instance: "xclock", program: None }).as_deref(), Some("xclock"));
        assert_eq!(id_of_unlisted(&Running::default()), None);
    }

    #[test]
    fn protected_roles_and_terminals_are_known_by_a_protected_portable_id() {
        assert_eq!(policy_id("org.gnome.Terminal", &[]), "com.apple.loginwindow");
        assert_eq!(policy_id("whatever", &["XTerm"]), "com.apple.loginwindow", "by window class too");
        assert_eq!(policy_id("polkit-gnome-authentication-agent-1", &[]), "com.apple.SecurityAgent");
        assert_eq!(policy_id("org.keepassxc.KeePassXC", &["keepassxc"]), "com.apple.Passwords");
        assert_eq!(policy_id("org.gnome.Calculator", &["gnome-calculator"]), "org.gnome.Calculator");
        assert_eq!(policy_id("gnome-control-center.desktop", &[]), "com.apple.systempreferences");
    }

    #[test]
    fn folders_follow_the_xdg_variables_and_installed_apps_come_from_them() {
        let dir = std::env::temp_dir().join(format!("sylo-apps-test-{}", std::process::id()));
        let first = dir.join("home/applications");
        let second = dir.join("sys/applications");
        std::fs::create_dir_all(&first).expect("dir");
        std::fs::create_dir_all(&second).expect("dir");
        std::fs::write(first.join("a.desktop"), "[Desktop Entry]\nName=Mine\nExec=a\n").expect("file");
        std::fs::write(second.join("a.desktop"), "[Desktop Entry]\nName=System\nExec=a\n").expect("file");
        std::fs::write(second.join("b.desktop"), "[Desktop Entry]\nName=Other\nExec=b\n").expect("file");
        std::fs::write(second.join("notes.txt"), "no").expect("file");
        let listed = folders(dir.join("home").to_str(), dir.join("sys").to_str(), None);
        assert_eq!(listed[..2], [first.clone(), second.clone()], "the person's own folder first");
        let found = installed(&listed[..2]);
        assert_eq!(found.len(), 2);
        assert_eq!(found["a"].name, "Mine", "the person's own entry wins");
        assert_eq!(found["b"].name, "Other");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
