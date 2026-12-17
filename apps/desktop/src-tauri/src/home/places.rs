//! Where one person's home lives on this computer, under the app's data folder, and how its folders are made: each the person's alone
//! (`private`), their own, never a link. On Windows that is the local data folder, never the roaming one, which a domain copies between PCs, unless the
//! person chose another (`place`). A chosen folder that's missing is a drive that's away (`Places::away`), never a home to make again.

use std::path::{Path, PathBuf};

/// The folder in the app's data folder that holds everything of your Sylo on this computer.
pub const FOLDER: &str = "home";
/// The most UTF-16 units a home's folder may hold on Windows. SQLite refused files at about 250, and the longest path the runtime makes under this
/// folder, `\do\sylo-home-objects-v1\<64 hex>.sqlite-wal`, takes 100: past this no database would open, so nothing starts.
#[cfg(target_os = "windows")]
const MAX_ROOT: usize = 140;

/// Where one person's home keeps what it keeps, under the app's data folder: the runtime's storage, its component and configuration, the
/// agent's log, its state and its lock. Every folder is the person's alone (`make`).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Places {
    root: PathBuf,
    /// The app's data folder, which keeps the keys' folder and a chosen place's note wherever the home is.
    data: PathBuf,
    chosen: bool,
}

impl Places {
    /// The home under the app's data folder `data`.
    pub fn under(data: &Path) -> Self {
        Self { root: data.join(FOLDER), data: data.to_path_buf(), chosen: false }
    }

    /// The home of the app whose data folder is `data`, in the folder `root` the person chose.
    #[cfg(target_os = "windows")]
    pub(super) fn chosen(data: &Path, root: PathBuf) -> Self {
        Self { root, data: data.to_path_buf(), chosen: true }
    }

    /// The home of the app `identifier` on this computer, from the environment (`~/Library/Application Support/<identifier>/home`).
    #[cfg(target_os = "macos")]
    pub fn of(identifier: &str) -> Option<Self> {
        crate::diagnostics::folder(identifier).map(|data| Self::under(&data))
    }

    /// The home of the app `identifier` on this computer, from the environment (`%LOCALAPPDATA%\<identifier>\home`), beside the keys' folder, or the folder the
    /// person chose. `None` too for a note of that choice that doesn't read, which is never the usual folder.
    #[cfg(target_os = "windows")]
    pub fn of(identifier: &str) -> Option<Self> {
        Self::in_local(identifier, |name| std::env::var_os(name))
    }

    #[cfg(target_os = "windows")]
    fn in_local(identifier: &str, env: impl Fn(&str) -> Option<std::ffi::OsString>) -> Option<Self> {
        let local = env("LOCALAPPDATA").map(PathBuf::from).filter(|path| path.is_absolute())?;
        if !crate::local_data::is_identifier(identifier) {
            return None;
        }
        let data = local.join(identifier);
        Some(super::place::read(&data).ok()?.map_or_else(|| Self::under(&data), |root| Self::chosen(&data, root)))
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    /// The app's data folder.
    pub fn data(&self) -> &Path {
        &self.data
    }

    /// Whether the person chose where this home lives.
    pub const fn is_chosen(&self) -> bool {
        self.chosen
    }

    /// Whether this home's folder isn't there because its drive isn't. Only for a chosen folder: the usual one is made as needed.
    pub fn away(&self) -> bool {
        self.chosen && !self.root.is_dir()
    }

    /// Whether `root` is a folder the runtime can be given, on this system.
    pub fn fits(root: &Path) -> bool {
        // The raw bytes on Unix; on Windows an encoding that leaves ASCII as it is.
        if root.as_os_str().as_encoded_bytes().iter().any(|byte| matches!(byte, b'\n' | b'\r' | b'\0' | b'=')) || !root.is_absolute() {
            return false;
        }
        #[cfg(target_os = "windows")]
        if std::os::windows::ffi::OsStrExt::encode_wide(root.as_os_str()).count() > MAX_ROOT {
            return false;
        }
        true
    }

    /// The runtime's objects (workerd's `localDisk` for your Sylo's SQLite).
    pub fn objects(&self) -> PathBuf {
        self.root.join("do")
    }

    /// The runtime's blobs, a folder only its Worker reaches.
    pub fn blobs(&self) -> PathBuf {
        self.root.join("blobs")
    }

    pub fn logs(&self) -> PathBuf {
        self.root.join("logs")
    }

    /// The vouched components, one folder for each version, and the configuration the runtime starts with.
    pub fn runtime(&self) -> PathBuf {
        self.root.join("runtime")
    }

    /// Where the runtime's SQLite makes its temporary files on Windows (`supervise::temp_env`).
    #[cfg(windows)]
    pub fn temp(&self) -> PathBuf {
        self.root.join("temp")
    }

    /// What `home_status` reads.
    pub fn state(&self) -> PathBuf {
        self.root.join(super::state::FILE)
    }

    /// What the running agent carries (`state::Carries`), which `home_status` reads beside the state.
    pub fn carries(&self) -> PathBuf {
        self.root.join(super::state::CARRIES_FILE)
    }

    /// The lock one agent holds for as long as it runs.
    pub fn lock(&self) -> PathBuf {
        self.root.join("agent.lock")
    }

    /// The runtime process the agent started last, so a new agent ends one an agent that was killed left behind.
    pub fn started(&self) -> PathBuf {
        self.root.join("runtime.pid")
    }

    /// The count of the move's manifests signed (`backup`).
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    pub fn backup(&self) -> PathBuf {
        self.root.join(super::backup::FILE)
    }

    /// Which device hosts, as the take-in wrote it (`keeper::device`).
    pub fn device(&self) -> PathBuf {
        self.root.join(super::keeper::device::FILE)
    }

    /// A move in's record (`move_in`), which outlives the take-in and the agent's starts.
    pub fn moving(&self) -> PathBuf {
        self.root.join(super::move_in::FILE)
    }

    /// The keeper's storage while the take-in moves a Sylo in, before this computer is the home: apart from the home's own `keeper.json`.
    pub fn move_keeper(&self) -> PathBuf {
        self.root.join("move-keeper")
    }

    /// The app's own keys folder, where a development build keeps its software keys (`keys::open`'s folder on a Mac).
    pub fn keys(&self) -> Option<PathBuf> {
        Some(self.data.join("keys"))
    }

    /// The folders, each made the person's alone if missing: every one must be a folder of this person's own, never a link, and is closed again if it
    /// was opened up. Refuses a path holding a character workerd's command line can't carry, which a drive's `C:\` doesn't, and a chosen folder that's away:
    /// made again, it would be a new, empty home in the place of the person's Sylo.
    pub fn make(&self) -> std::io::Result<()> {
        if !Self::fits(&self.root) {
            return Err(std::io::Error::new(std::io::ErrorKind::InvalidInput, "a home's folder is an absolute path workerd can be given"));
        }
        if self.away() {
            return Err(std::io::Error::new(std::io::ErrorKind::NotFound, "a chosen folder isn't there"));
        }
        for folder in [self.root.clone(), self.objects(), self.blobs(), self.logs(), self.runtime()] {
            super::private::folder(&folder)?;
        }
        #[cfg(windows)]
        super::private::folder(&self.temp())?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use std::fs;
    #[cfg(unix)]
    use std::os::unix::fs::PermissionsExt;
    use std::path::Path;

    use super::Places;
    use crate::hands::testing::TempDir;
    #[cfg(unix)]
    use crate::home::private_folder;

    #[test]
    fn a_home_keeps_everything_under_one_folder_of_the_apps_data() {
        let places = Places::under(Path::new("/Users/ana/Library/Application Support/im.sylo.desktop"));
        let root = "/Users/ana/Library/Application Support/im.sylo.desktop/home";
        assert_eq!(places.root(), Path::new(root));
        for (place, name) in [
            (places.objects(), "do"),
            (places.blobs(), "blobs"),
            (places.logs(), "logs"),
            (places.runtime(), "runtime"),
            (places.state(), "state.json"),
            (places.lock(), "agent.lock"),
            (places.started(), "runtime.pid"),
        ] {
            assert_eq!(place, Path::new(root).join(name));
        }
    }

    #[cfg(unix)]
    #[test]
    fn its_folders_are_made_private_and_a_link_is_refused() {
        let dir = TempDir::new("home-places");
        let places = Places::under(dir.path());
        places.make().expect("made");
        for folder in [places.root().to_path_buf(), places.objects(), places.blobs(), places.logs(), places.runtime()] {
            assert_eq!(fs::metadata(&folder).expect("there").permissions().mode() & 0o777, 0o700, "{}", folder.display());
        }
        fs::set_permissions(places.logs(), fs::Permissions::from_mode(0o755)).expect("opened up");
        places.make().expect("made again");
        assert_eq!(fs::metadata(places.logs()).expect("there").permissions().mode() & 0o777, 0o700, "closed again");
        let elsewhere = dir.path().join("elsewhere");
        fs::create_dir(&elsewhere).expect("a folder");
        fs::remove_dir(places.blobs()).expect("removed");
        std::os::unix::fs::symlink(&elsewhere, places.blobs()).expect("a link");
        assert!(places.make().is_err(), "a link in the home's place is never followed");
        assert!(private_folder(&dir.path().join("file")).is_ok());
        fs::remove_dir(dir.path().join("file")).expect("removed");
        fs::write(dir.path().join("file"), b"x").expect("a file");
        assert!(private_folder(&dir.path().join("file")).is_err(), "a file is no folder");
    }

    #[test]
    fn a_path_workerd_cant_be_given_is_refused() {
        for data in ["/Users/ana\nx", "/Users/a=b", "relative"] {
            assert!(Places::under(Path::new(data)).make().is_err(), "{data:?}");
        }
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn a_windows_home_is_on_a_drive_in_the_local_folder_and_short() {
        let local = |name: &str| (name == "LOCALAPPDATA").then(|| std::ffi::OsString::from(r"C:\Users\ana\AppData\Local"));
        let places = Places::in_local("im.sylo.desktop", local).expect("a home");
        assert_eq!(places.root(), Path::new(r"C:\Users\ana\AppData\Local\im.sylo.desktop\home"));
        assert_eq!(places.keys().as_deref(), Some(Path::new(r"C:\Users\ana\AppData\Local\im.sylo.desktop\keys")));
        assert_eq!(Places::in_local("not an identifier", local), None);
        assert_eq!(Places::in_local("im.sylo.desktop", |_| None), None);
        assert_eq!(Places::in_local("im.sylo.desktop", |_| Some(std::ffi::OsString::from("relative"))), None);
        for data in [r"C:\Users\a=b", "C:\\Users\\ana\nx", "C:\\Users\\ana\rx", "C:\\Users\\ana\0x", r"\Users\ana"] {
            assert!(Places::under(Path::new(data)).make().is_err(), "{data:?}");
        }
        let dir = TempDir::new("home-places-long");
        let room = 200_usize.saturating_sub(dir.path().as_os_str().len());
        assert!(Places::under(&dir.path().join("x".repeat(room))).make().is_err(), "a path no database would open under");
        let places = Places::under(dir.path());
        places.make().expect("a drive's path takes the same rules");
        places.make().expect("and again");
        let elsewhere = dir.path().join("elsewhere");
        fs::create_dir(&elsewhere).expect("a folder");
        fs::remove_dir(places.blobs()).expect("removed");
        let made = std::process::Command::new("cmd").arg("/C").arg("mklink").arg("/J").arg(places.blobs()).arg(&elsewhere).output().expect("cmd runs");
        assert!(made.status.success());
        assert!(places.make().is_err(), "a link in the home's place is never followed");
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn a_chosen_folder_is_followed_and_its_note_is_never_ignored() {
        let dir = TempDir::new("home-places-note");
        let identifier = "im.sylo.desktop";
        let (local, picked) = (dir.path().join("local"), dir.path().join("D").join("Sylo").join("home"));
        let data = local.join(identifier);
        fs::create_dir_all(&data).expect("made");
        let env = |name: &str| (name == "LOCALAPPDATA").then(|| local.clone().into_os_string());
        assert_eq!(Places::in_local(identifier, env).as_ref().map(Places::root), Some(data.join("home").as_path()), "no note: the usual folder");

        let text = serde_json::json!({ "root": picked }).to_string();
        fs::write(data.join(crate::home::place::FILE), text).expect("written");
        let places = Places::in_local(identifier, env).expect("a home");
        assert_eq!((places.root(), places.is_chosen()), (picked.as_path(), true));
        assert_eq!(places.keys(), Some(data.join("keys")), "the keys' folder stays with the app");
        assert_eq!(places.data(), data);

        fs::write(data.join(crate::home::place::FILE), b"not a note").expect("written");
        assert_eq!(Places::in_local(identifier, env), None, "never the usual folder");
    }

    /// The agent makes its folders first of all at each start, so this is what keeps it from a new, empty home.
    #[cfg(target_os = "windows")]
    #[test]
    fn a_chosen_folder_thats_away_is_never_made_again() {
        let dir = TempDir::new("home-places-away");
        let root = dir.path().join("D").join("Sylo").join("home");
        let places = Places::chosen(&dir.path().join("data"), root.clone());
        assert!(places.away());
        assert_eq!(places.make().map_err(|error| error.kind()), Err(std::io::ErrorKind::NotFound));
        assert!(!dir.path().join("D").exists(), "nothing made, its parents neither");

        fs::create_dir_all(&root).expect("the drive is back");
        assert!(!places.away());
        places.make().expect("made");
        assert!(places.objects().is_dir());

        assert!(!Places::under(&dir.path().join("usual")).away(), "the usual folder is made as needed");
    }
}
