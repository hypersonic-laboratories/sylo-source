//! Installing what a task needs (rules 49 to 54 of the device-host spec): a Homebrew formula or cask or an npm package by name, or a disk image
//! or installer package the person put in a folder they chose. Every install is asked about first by the single entry, so this module only
//! carries out what a yes allowed. Pure Rust over the system's own tools, no unsafe code, and tested on unix with scripts standing in for them. Windows has no `Software` and refuses these calls.
//!
//! What this module holds to:
//!
//! - **Fixed programs, fixed arguments.** `brew` and `npm` are found only where Homebrew puts them and are trusted only if
//!   they are owned by the person or the system and writable by no one else. The arguments are built here from a manager and a
//!   name that `ops` already checked, so no name carries a flag, a tap, a URL, a path or a version.
//! - **A built environment**, as `child_env` builds one: nothing is inherited, so no token or proxy setting of the app reaches a package's
//!   own scripts. Homebrew is told not to update itself, send analytics or ask.
//! - **A process group of its own, no input**, ended whole by a stop, a Pause or the budget, and again when the install returns.
//! - **No `sudo`, no script, no download.** What needs the administrator's password is left to macOS's own installer, which asks for it.

#[cfg(unix)]
use std::fs::{self, File, OpenOptions};
#[cfg(unix)]
use std::io::{Read, Seek, SeekFrom};
#[cfg(unix)]
use std::os::unix::fs::{MetadataExt, OpenOptionsExt};
#[cfg(unix)]
use std::os::unix::process::CommandExt;
#[cfg(unix)]
use std::path::{Path, PathBuf};
use std::process::{Child, ExitStatus};
#[cfg(unix)]
use std::process::{Command, Stdio};
#[cfg(unix)]
use std::sync::atomic::{AtomicU64, Ordering};
#[cfg(unix)]
use std::time::{Duration, Instant};

#[cfg(unix)]
use super::paths;
use super::queue::Stop;
#[cfg(unix)]
use super::redact::one_line;
#[cfg(unix)]
use super::trusted::{child_env, owner_of, trusted};

/// How a program the install runs is waited for: it ends when the program does, or at once when the call is stopped or out of time.
pub type Wait<'a> = &'a dyn Fn(&mut Child) -> Result<ExitStatus, Stop>;

#[cfg(unix)]
/// The most of a program's last output an answer keeps.
const TAIL: u64 = 1500;
#[cfg(unix)]
/// How many times an attach is tried when the system says it is busy for a moment.
const ATTACH_TRIES: u32 = 5;

// Whether hdiutil's error output names the image itself (a password, a licence, damage, nothing to mount): those answers stand at once.
fn about_the_image(said: &str) -> bool {
    ["authentication", "password", "passphrase", "license", "licence", "agreement", "corrupt", "not recognized", "no mountable", "damaged", "checksum"]
        .iter()
        .any(|word| said.contains(word))
}
/// The biggest installer file that is read, in bytes (rule 52).
pub const MAX_FILE: u64 = 4 * 1024 * 1024 * 1024;
#[cfg(unix)]
/// The biggest file whose checksum the Ask shows; reading a bigger one would hold the Ask up.
const MAX_SUMMED: u64 = 256 * 1024 * 1024;
#[cfg(unix)]
pub(super) const BREW: [&str; 2] = ["/opt/homebrew/bin/brew", "/usr/local/bin/brew"];
#[cfg(unix)]
pub(super) const NPM: [&str; 2] = ["/opt/homebrew/bin/npm", "/usr/local/bin/npm"];
/// The `node` that `npm` and an npm-installed `codex` (both `#!/usr/bin/env node`) run: the host puts these folders after the program's own on `PATH`.
#[cfg(unix)]
pub(super) const NODE: [&str; 2] = ["/opt/homebrew/bin/node", "/usr/local/bin/node"];
#[cfg(unix)]
const KILL: &str = "/bin/kill";
#[cfg(unix)]
const OPEN: &str = "/usr/bin/open";
#[cfg(unix)]
const INSTALLER_APP: &str = "/System/Library/CoreServices/Installer.app";
#[cfg(unix)]
static NEXT: AtomicU64 = AtomicU64::new(0);

/// The package managers an install may use (rule 49).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Manager {
    Brew,
    BrewCask,
    Npm,
}

impl Manager {
    pub fn of(name: &str) -> Option<Self> {
        match name {
            "brew" => Some(Self::Brew),
            "brew-cask" => Some(Self::BrewCask),
            "npm" => Some(Self::Npm),
            _ => None,
        }
    }

    /// The program the manager is run as.
    pub const fn program(self) -> &'static str {
        match self {
            Self::Brew | Self::BrewCask => "brew",
            Self::Npm => "npm",
        }
    }

    /// What a package of the manager is called, for the host's own words.
    pub const fn kind(self) -> &'static str {
        match self {
            Self::Brew => "Homebrew formula",
            Self::BrewCask => "Homebrew cask",
            Self::Npm => "npm package",
        }
    }
}

/// Why an install, or a look at what is installed, didn't end well.
#[derive(Debug, PartialEq, Eq)]
pub enum Failure {
    /// The manager isn't on this Mac where Homebrew puts it, or isn't one the host trusts.
    NoTool(Manager),
    /// The program ended with an error, or the package isn't there after it. The last of what it printed.
    Failed(String),
    /// The call was stopped, or ran out of time.
    Stopped(Stop),
    /// A file that isn't an installer the host will open, with the reason as a short word of the spec's list: `not_there`, `not_a_file`,
    /// `too_big`, `not_installer`, `image_asks`, `image_apps`, `name_taken` or `changed`.
    NotAnInstaller(&'static str),
}

/// What an install found or did.
#[derive(Debug, PartialEq, Eq)]
pub enum Installed {
    /// It was there already, at this version; nothing changed.
    Already(String),
    Done(String),
}

/// What the host reads of an installer file, for the Ask to name it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct InstallerFile {
    pub name: String,
    pub kind: Kind,
    pub size: u64,
    /// Who signed a package, as the system reports it; `None` for an image, or a package nobody signed.
    pub signer: Option<String>,
    /// The host of the address macOS recorded the file was downloaded from, when it recorded one.
    pub from: Option<String>,
    /// The first 16 hexadecimal digits of its SHA-256, when the file is small enough to read for the Ask.
    pub sum: Option<String>,
    /// The one app a disk image holds, read from the image itself for the Ask to name; `None` for a package.
    pub app: Option<ImageApp>,
    /// What the file was when it was read: a run installs only a file that still is.
    pub fingerprint: (u64, u64, i64, i64, u64),
}

/// The app inside a disk image, as the host read it (rule 53). The name is one line of 64 characters or fewer; the bundle id and the signing
/// Team ID are `None` when the app has none.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ImageApp {
    pub name: String,
    pub id: Option<String>,
    pub team: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    DiskImage,
    Package,
}

#[cfg(unix)]
/// The managers' programs and where an app goes, as this host finds them.
pub struct Software {
    dir: PathBuf,
    home: PathBuf,
    brew: Vec<PathBuf>,
    npm: Vec<PathBuf>,
    /// What opens a package in the system's Installer; a test puts a stand-in here so no window opens.
    open: PathBuf,
}

#[cfg(unix)]
impl Software {
    /// The installs of this host: their scratch space is `dir` (the host's private folder), and the person's home folder is `home`.
    pub fn new(dir: PathBuf, home: PathBuf) -> Self {
        let places = |places: [&str; 2]| if cfg!(test) { Vec::new() } else { places.iter().map(PathBuf::from).collect() };
        Self { dir, home, brew: places(BREW), npm: places(NPM), open: PathBuf::from(OPEN) }
    }

    #[cfg(test)]
    pub fn with_tools(dir: PathBuf, home: PathBuf, brew: Vec<PathBuf>, npm: Vec<PathBuf>) -> Self {
        Self { dir, home, brew, npm, open: PathBuf::from("/usr/bin/true") }
    }

    #[cfg(test)]
    pub fn opening_with(self, open: PathBuf) -> Self {
        Self { open, ..self }
    }

    /// The manager's program, if it is on this Mac and trusted.
    pub fn tool(&self, manager: Manager) -> Option<PathBuf> {
        let person = owner_of(&self.home)?;
        let places = if manager == Manager::Npm { &self.npm } else { &self.brew };
        places.iter().filter_map(|place| fs::canonicalize(place).ok()).find(|path| trusted(path, person))
    }

    /// The version of `name` that is installed, or `None` when it isn't (rule 49).
    pub fn check(&self, manager: Manager, name: &str, wait: Wait<'_>) -> Result<Option<String>, Failure> {
        let tool = self.tool(manager).ok_or(Failure::NoTool(manager))?;
        let arguments: Vec<&str> = match manager {
            Manager::Brew => vec!["list", "--versions", "--formula", name],
            Manager::BrewCask => vec!["list", "--versions", "--cask", name],
            Manager::Npm => vec!["ls", "--global", "--depth=0", "--json", name],
        };
        let (status, printed) = self.run(&tool, &arguments, manager, wait)?;
        if !status.success() {
            return Ok(None);
        }
        Ok(version_in(manager, name, &printed))
    }

    /// Installs `name` with `manager` (rule 51), once the person said yes. It is checked first, so nothing installed is installed again, and
    /// again after, so a program that printed an error and still exited well is not told as done.
    pub fn install(&self, manager: Manager, name: &str, wait: Wait<'_>) -> Result<Installed, Failure> {
        if let Some(version) = self.check(manager, name, wait)? {
            return Ok(Installed::Already(version));
        }
        let tool = self.tool(manager).ok_or(Failure::NoTool(manager))?;
        // Named with its tap, so a third-party tap cannot stand in for the list the Ask names.
        let qualified = match manager {
            Manager::Brew => format!("homebrew/core/{name}"),
            Manager::BrewCask => format!("homebrew/cask/{name}"),
            Manager::Npm => name.to_owned(),
        };
        let arguments: Vec<&str> = match manager {
            Manager::Brew => vec!["install", "--formula", &qualified],
            Manager::BrewCask => vec!["install", "--cask", &qualified],
            Manager::Npm => vec!["install", "--global", &qualified],
        };
        let (status, printed) = self.run(&tool, &arguments, manager, wait)?;
        if !status.success() {
            return Err(Failure::Failed(printed));
        }
        match self.check(manager, name, wait)? {
            Some(version) => Ok(Installed::Done(version)),
            None => Err(Failure::Failed(printed)),
        }
    }

    // One program of a manager, in a process group of its own with its output in a file only the person can read. The group is ended whole
    // however the program ended, so nothing it started stays behind.
    fn run(&self, tool: &Path, arguments: &[&str], manager: Manager, wait: Wait<'_>) -> Result<(ExitStatus, String), Failure> {
        let mut extra: Vec<(&str, String)> = Vec::new();
        match manager {
            Manager::Brew | Manager::BrewCask => {
                // Homebrew reads the person's own `brew.env` from its config folder; an empty one keeps that file from changing where packages
                // come from.
                let quiet = self.empty_folder().ok_or_else(|| Failure::Failed(String::new()))?;
                extra.extend(
                    [
                        ("HOMEBREW_NO_AUTO_UPDATE", "1"),
                        ("HOMEBREW_NO_ANALYTICS", "1"),
                        ("HOMEBREW_NO_ENV_HINTS", "1"),
                        ("HOMEBREW_NO_INSTALL_CLEANUP", "1"),
                        ("NONINTERACTIVE", "1"),
                        ("HOMEBREW_FORBID_PACKAGES_FROM_PATHS", "1"),
                    ]
                    .map(|(name, value)| (name, value.to_owned())),
                );
                extra.push(("XDG_CONFIG_HOME", quiet.to_string_lossy().into_owned()));
            }
            Manager::Npm => {
                // The registry the Ask names, whatever a config file of the person's says; their global folder (`prefix`) is kept, read on its own.
                extra.extend(
                    [
                        ("npm_config_update_notifier", "false"),
                        ("npm_config_fund", "false"),
                        ("npm_config_audit", "false"),
                        ("npm_config_registry", "https://registry.npmjs.org/"),
                        ("npm_config_userconfig", "/dev/null"),
                        ("npm_config_globalconfig", "/dev/null"),
                    ]
                    .map(|(name, value)| (name, value.to_owned())),
                );
                if let Some(prefix) = self.npm_prefix(tool, wait)? {
                    extra.push(("npm_config_prefix", prefix));
                }
            }
        }
        self.spawn_in(tool, arguments, &extra, wait)
    }

    // The folder npm installs global packages into, as the person's own configuration says; none when it says nothing usable.
    fn npm_prefix(&self, tool: &Path, wait: Wait<'_>) -> Result<Option<String>, Failure> {
        let (status, printed) = self.spawn_in(tool, &["config", "get", "prefix"], &[("npm_config_update_notifier", String::from("false"))], wait)?;
        let line = printed.lines().map(str::trim).rfind(|line| !line.is_empty()).unwrap_or_default();
        let home = self.home.to_string_lossy();
        // Only a folder Homebrew or the person keeps things in: never one macOS guards with a pop-up of its own, nor the home folder's Library.
        let place = paths::is_canonical(line)
            && (paths::within(line, "/opt/homebrew")
                || paths::within(line, "/usr/local")
                || (paths::within(line, &home) && !paths::guarded_by_macos(line, &home) && !paths::in_library(line, &home)));
        let usable = status.success() && line.len() <= 256 && !line.chars().any(char::is_control) && place;
        Ok(usable.then(|| line.to_owned()))
    }

    fn spawn_in(&self, tool: &Path, arguments: &[&str], extra: &[(&str, String)], wait: Wait<'_>) -> Result<(ExitStatus, String), Failure> {
        let spool = self.spool().ok_or_else(|| Failure::Failed(String::new()))?;
        let (out, err) = spool.file.try_clone().and_then(|out| spool.file.try_clone().map(|err| (out, err))).map_err(|_| Failure::Failed(String::new()))?;
        let work = self.empty_folder().ok_or_else(|| Failure::Failed(String::new()))?;
        let mut command = Command::new(tool);
        command.args(arguments).current_dir(work).env_clear().envs(child_env(&self.home.to_string_lossy(), tool, &|name| std::env::var(name).ok()));
        command.envs(extra.iter().map(|(name, value)| (*name, value.as_str())));
        command.stdin(Stdio::null()).stdout(out).stderr(err).process_group(0);
        let mut child = command.spawn().map_err(|_| Failure::Failed(String::new()))?;
        let group = child.id();
        let waited = wait(&mut child);
        end_group(group);
        match waited {
            Ok(status) => Ok((status, spool.tail())),
            Err(stop) => Err(Failure::Stopped(stop)),
        }
    }

    // A folder of the host's own with nothing in it, real and for the person alone: a program started in it has no name to read as a path, and
    // it is the config folder of programs that read one. Made again when anything else is found in its place.
    fn empty_folder(&self) -> Option<PathBuf> {
        use std::os::unix::fs::{DirBuilderExt, PermissionsExt};
        let folder = self.dir.with_file_name(format!("{}-empty", self.dir.file_name().and_then(|name| name.to_str()).unwrap_or("software")));
        let sound = |folder: &Path| {
            fs::symlink_metadata(folder).is_ok_and(|metadata| {
                metadata.file_type().is_dir()
                    && metadata.permissions().mode() & 0o777 == 0o700
                    && fs::read_dir(folder).is_ok_and(|mut entries| entries.next().is_none())
            })
        };
        if sound(&folder) {
            return Some(folder);
        }
        match fs::symlink_metadata(&folder) {
            Ok(metadata) if metadata.file_type().is_dir() => fs::remove_dir_all(&folder).ok()?,
            Ok(_) => fs::remove_file(&folder).ok()?,
            Err(_) => {}
        }
        let mut dir = fs::DirBuilder::new();
        dir.recursive(true).mode(0o700);
        dir.create(&folder).ok()?;
        sound(&folder).then_some(folder)
    }

    fn spool(&self) -> Option<Spool> {
        let mut dir = fs::DirBuilder::new();
        dir.recursive(true);
        std::os::unix::fs::DirBuilderExt::mode(&mut dir, 0o700);
        dir.create(&self.dir).ok()?;
        let path = self.dir.join(format!("out-{}-{}.log", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed)));
        let file = OpenOptions::new().create_new(true).read(true).write(true).mode(0o600).open(&path).ok()?;
        Some(Spool { path, file })
    }

    /// What the host reads of the installer file at `path` (a canonical path in a chosen folder), for the Ask to name it (rules 52 and 53). A file
    /// that is not a regular `.dmg` or `.pkg` of a size the host opens is refused here, before anyone is asked.
    pub fn read_file(&self, path: &str, wait: Wait<'_>) -> Result<InstallerFile, Failure> {
        let location = Path::new(path);
        let metadata = fs::symlink_metadata(location).map_err(|_| Failure::NotAnInstaller("not_there"))?;
        if !metadata.is_file() {
            return Err(Failure::NotAnInstaller("not_a_file"));
        }
        if metadata.len() > MAX_FILE {
            return Err(Failure::NotAnInstaller("too_big"));
        }
        let extension = location.extension().and_then(|extension| extension.to_str()).map(str::to_ascii_lowercase);
        let kind = match extension.as_deref() {
            Some("dmg") => Kind::DiskImage,
            Some("pkg") => Kind::Package,
            _ => return Err(Failure::NotAnInstaller("not_installer")),
        };
        let name = location.file_name().and_then(|name| name.to_str()).unwrap_or_default().to_owned();
        let sum = (metadata.len() <= MAX_SUMMED).then(|| self.sum(location, wait)).flatten();
        let signer = if kind == Kind::Package { self.signer(location, wait) } else { None };
        let from = self.downloaded_from(location, wait);
        // An image is looked into before anyone is asked, so the Ask names the app it holds; one that cannot be opened is refused here.
        let app = if kind == Kind::DiskImage { Some(self.look_in_image(path, wait)?) } else { None };
        Ok(InstallerFile { name, kind, size: metadata.len(), signer, from, sum, app, fingerprint: fingerprint(&metadata) })
    }

    /// Opens a package in macOS's own Installer, which asks the person for their password itself (rule 52). The file is checked again first.
    pub fn open_package(&self, path: &str, read: &InstallerFile, wait: Wait<'_>) -> Result<(), Failure> {
        self.still(path, read)?;
        let status = self.quick(Command::new(&self.open).args(["-a", INSTALLER_APP]).arg(path), wait)?;
        if status.success() { Ok(()) } else { Err(Failure::Failed(String::new())) }
    }

    /// Copies the one app of a disk image into the person's Applications folder (rule 52), never replacing one that is there, and says
    /// whether the copy's signature verified. The image is attached read-only and out of sight, and detached however this ends.
    pub fn install_image(&self, path: &str, read: &InstallerFile, wait: Wait<'_>) -> Result<(String, bool), Failure> {
        self.still(path, read)?;
        self.with_image(path, wait, |mounts| self.copy_app(mounts, path, read, wait))
    }

    // What an image holds, for the Ask: its one app, by name, bundle id and signing Team ID. Refused when the app is one that can never be
    // opened or is installed already under that bundle id, so no one is asked about an install that would be refused or would stand in for
    // an app they chose.
    fn look_in_image(&self, path: &str, wait: Wait<'_>) -> Result<ImageApp, Failure> {
        self.with_image(path, wait, |mounts| self.judge_image(mounts, wait))
    }

    // The judgement of `look_in_image` on the folder of an image's mounts, which is all it reads of the image.
    fn judge_image(&self, mounts: &Path, wait: Wait<'_>) -> Result<ImageApp, Failure> {
        let (_, app) = self.the_app(mounts, wait)?;
        if app.id.as_deref().is_some_and(super::sensitive::is_protected_app) {
            return Err(Failure::NotAnInstaller("image_apps"));
        }
        if app.id.as_deref().is_some_and(|id| self.installed_elsewhere(id, wait)) {
            return Err(Failure::NotAnInstaller("name_taken"));
        }
        Ok(app)
    }

    // Attaches the image read-only, out of sight and without verifying, runs `inside` on the folder of its mounts, and detaches whatever
    // happened. A detach has its own few seconds and is forced after them, so a hung one holds up neither the queue nor a Pause.
    fn with_image<T>(&self, path: &str, wait: Wait<'_>, inside: impl FnOnce(&Path) -> Result<T, Failure>) -> Result<T, Failure> {
        let mounts = self.dir.join(format!("mounts-{}-{}", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed)));
        let mut dir = fs::DirBuilder::new();
        std::os::unix::fs::DirBuilderExt::mode(&mut dir, 0o700);
        dir.recursive(true).create(&mounts).map_err(|_| Failure::Failed(String::new()))?;
        // `-stdinpass` with an empty input, so an encrypted image fails here instead of raising the system's password panel before anyone is
        // asked; `-plist` so the devices it made are known and can be detached by device, mounted or not.
        let attached = self.printed_attach(
            Command::new("/usr/bin/hdiutil")
                .args(["attach", "-plist", "-stdinpass", "-nobrowse", "-readonly", "-noautoopen", "-noverify", "-mountrandom"])
                .arg(&mounts)
                .arg(path),
            wait,
        );
        let devices = attached.as_ref().ok().map(|printed| disk_devices(printed)).unwrap_or_default();
        let result = match attached {
            Ok(_) => inside(&mounts),
            Err(failure) => Err(failure),
        };
        let mut mounted = fs::read_dir(&mounts).map(|entries| entries.filter_map(Result::ok).map(|entry| entry.path()).collect::<Vec<_>>()).unwrap_or_default();
        mounted.sort();
        for mount in &mounted {
            if !detach(mount, false) {
                detach(mount, true);
            }
        }
        // Whatever the mounts did not show, such as an image with no volume to mount, is detached by its device.
        for device in devices.iter().filter(|device| Path::new(device).exists()) {
            if !detach(Path::new(device), false) {
                detach(Path::new(device), true);
            }
        }
        let _ = fs::remove_dir(&mounts);
        result
    }

    // The one app of an attached image, with what the host reads of it. A link, a second app, a hidden name and a name that is not one short
    // line are refused: the name is the image's own, and reaches the person and the model in the host's words.
    fn the_app(&self, mounts: &Path, wait: Wait<'_>) -> Result<(PathBuf, ImageApp), Failure> {
        let volume = fs::read_dir(mounts).ok().and_then(|entries| entries.filter_map(Result::ok).map(|entry| entry.path()).next());
        let Some(volume) = volume else { return Err(Failure::Failed(String::new())) };
        let apps: Vec<PathBuf> = fs::read_dir(&volume)
            .map(|entries| {
                entries.filter_map(Result::ok).map(|entry| entry.path()).filter(|path| path.extension().is_some_and(|extension| extension == "app")).collect()
            })
            .unwrap_or_default();
        let [app] = apps.as_slice() else {
            return Err(Failure::NotAnInstaller("image_apps"));
        };
        // A link that is named like an app would be copied for what it points at, anywhere on the Mac.
        let real = |path: &Path| fs::symlink_metadata(path).is_ok_and(|metadata| metadata.file_type().is_dir());
        if !real(app) || !real(&volume) {
            return Err(Failure::NotAnInstaller("image_apps"));
        }
        let name = app.file_name().and_then(|name| name.to_str()).unwrap_or_default().to_owned();
        if name.is_empty() || name.starts_with('.') || one_line(&name, 64) != name {
            return Err(Failure::NotAnInstaller("image_apps"));
        }
        // Nothing inside the app may be a link: the tools below follow links, and one could lead into a folder macOS guards.
        if !bundle_is_plain(app) {
            return Err(Failure::NotAnInstaller("image_apps"));
        }
        let plist = app.join("Contents/Info.plist");
        let id = self
            .printed(Command::new("/usr/bin/plutil").args(["-extract", "CFBundleIdentifier", "raw", "-o", "-"]).arg(&plist), wait)
            .map(|printed| printed.trim().to_owned())
            .filter(|id| !id.is_empty() && id.len() <= 100 && id.bytes().all(|byte| byte.is_ascii_alphanumeric() || b".-_".contains(&byte)));
        let team = self
            .printed_with_errors(Command::new("/usr/bin/codesign").arg("-dvv").arg(app), wait)
            .and_then(|printed| printed.lines().find_map(|line| line.trim().strip_prefix("TeamIdentifier=").map(str::to_owned)))
            .filter(|team| team.len() == 10 && team.bytes().all(|byte| byte.is_ascii_alphanumeric()))
            // The signature only says which team it claims: the team is named only when the certificate chains to Apple and carries that team.
            .filter(|team| {
                let requirement = format!("-R=anchor apple generic and certificate leaf[subject.OU] = \"{team}\"");
                self.quick(Command::new("/usr/bin/codesign").args(["--verify", "--strict", &requirement]).arg(app), wait).is_ok_and(|status| status.success())
            });
        Ok((app.clone(), ImageApp { name, id, team }))
    }

    // Whether an app with this bundle id is on this Mac already. The id was checked to hold only letters, digits, dots, dashes and underscores.
    // Spotlight's answer is not trusted to be complete, so the apps of the two Applications folders are read as well, ignoring case.
    fn installed_elsewhere(&self, id: &str, wait: Wait<'_>) -> bool {
        if self
            .printed(Command::new("/usr/bin/mdfind").arg(format!("kMDItemCFBundleIdentifier == '{id}'")), wait)
            .is_some_and(|printed| !printed.trim().is_empty())
        {
            return true;
        }
        let folders = [PathBuf::from("/Applications"), self.home.join("Applications")];
        folders.iter().filter_map(|folder| fs::read_dir(folder).ok()).flat_map(|entries| entries.filter_map(Result::ok).take(500)).any(|entry| {
            let app = entry.path();
            app.extension().is_some_and(|extension| extension == "app")
                && self
                    .printed(
                        Command::new("/usr/bin/plutil").args(["-extract", "CFBundleIdentifier", "raw", "-o", "-"]).arg(app.join("Contents/Info.plist")),
                        wait,
                    )
                    .is_some_and(|found| found.trim().eq_ignore_ascii_case(id))
        })
    }

    fn copy_app(&self, mounts: &Path, image: &str, read: &InstallerFile, wait: Wait<'_>) -> Result<(String, bool), Failure> {
        let (app, found) = self.the_app(mounts, wait)?;
        // The app is the one the Ask named, by name, bundle id and signer.
        if read.app.as_ref() != Some(&found) {
            return Err(Failure::NotAnInstaller("changed"));
        }
        let name = found.name.clone();
        let app = app.as_path();
        let applications = self.home.join("Applications");
        fs::create_dir_all(&applications).map_err(|_| Failure::Failed(String::new()))?;
        let target = applications.join(&name);
        if fs::symlink_metadata(&target).is_ok() {
            return Err(Failure::NotAnInstaller("name_taken"));
        }
        let copied = self.quick(Command::new("/usr/bin/ditto").arg(app).arg(&target), wait)?;
        if !copied.success() {
            let _ = fs::remove_dir_all(&target);
            return Err(Failure::Failed(String::new()));
        }
        // The app is quarantined whether or not the image was, so Gatekeeper judges it at its first opening; what macOS recorded about where the
        // image came from carries on when it recorded something.
        let quarantine = self
            .read_attribute(Path::new(image), "com.apple.quarantine", wait)
            .and_then(|value| unapproved(&value))
            .unwrap_or_else(|| String::from("0083;00000000;Sylo;"));
        if !self.quick(Command::new("/usr/bin/xattr").args(["-w", "com.apple.quarantine", &quarantine]).arg(&target), wait)?.success() {
            let _ = fs::remove_dir_all(&target);
            return Err(Failure::Failed(String::new()));
        }
        let verified = self.quick(Command::new("/usr/bin/codesign").args(["--verify", "--deep", "--strict"]).arg(&target), wait)?.success();
        Ok((name, verified))
    }

    // The file is still the one the Ask named.
    fn still(&self, path: &str, read: &InstallerFile) -> Result<(), Failure> {
        let metadata = fs::symlink_metadata(path).map_err(|_| Failure::NotAnInstaller("not_there"))?;
        if metadata.is_file() && fingerprint(&metadata) == read.fingerprint { Ok(()) } else { Err(Failure::NotAnInstaller("changed")) }
    }

    fn sum(&self, path: &Path, wait: Wait<'_>) -> Option<String> {
        let printed = self.printed(Command::new("/usr/bin/shasum").args(["-a", "256", "--"]).arg(path), wait)?;
        let sum = printed.split_whitespace().next()?;
        (sum.len() == 64 && sum.bytes().all(|byte| byte.is_ascii_hexdigit())).then(|| sum[..16].to_ascii_lowercase())
    }

    // `pkgutil --check-signature` prints the signing certificate's name on the line after "Certificate Chain:", numbered 1.
    fn signer(&self, path: &Path, wait: Wait<'_>) -> Option<String> {
        let printed = self.printed(Command::new("/usr/sbin/pkgutil").arg("--check-signature").arg(path), wait)?;
        // Only a certificate macOS trusts names who made it; any other can carry any name.
        const TRUSTED: [&str; 3] = [
            "Status: signed by a developer certificate issued by Apple for distribution",
            "Status: signed Apple Software",
            "Status: signed by a certificate trusted by macOS",
        ];
        if !printed.lines().map(str::trim).any(|line| TRUSTED.contains(&line)) {
            return None;
        }
        let line = printed.lines().map(str::trim).find_map(|line| line.strip_prefix("1. "))?;
        let name = line.trim();
        (!name.is_empty() && name.len() <= 120 && !name.chars().any(char::is_control)).then(|| name.to_owned())
    }

    // The first address in the attribute macOS gives a downloaded file (`kMDItemWhereFroms`), as its host only.
    fn downloaded_from(&self, path: &Path, wait: Wait<'_>) -> Option<String> {
        let printed = self.printed(Command::new("/usr/bin/mdls").args(["-raw", "-name", "kMDItemWhereFroms"]).arg(path), wait)?;
        let address = printed.split('"').nth(1)?;
        let rest = address.strip_prefix("https://").or_else(|| address.strip_prefix("http://"))?;
        let host: String = rest.chars().take_while(|c| c.is_ascii_alphanumeric() || *c == '.' || *c == '-').collect();
        (!host.is_empty() && host.len() <= 100).then_some(host)
    }

    fn read_attribute(&self, path: &Path, name: &str, wait: Wait<'_>) -> Option<String> {
        let printed = self.printed(Command::new("/usr/bin/xattr").args(["-p", name]).arg(path), wait)?;
        let value = printed.trim();
        (!value.is_empty() && value.len() <= 200 && value.bytes().all(|byte| byte.is_ascii_graphic() || byte == b' ')).then(|| value.to_owned())
    }

    // A system tool that ends at once: its input is empty, its output small, and it ends with the call.
    fn quick(&self, command: &mut Command, wait: Wait<'_>) -> Result<ExitStatus, Failure> {
        self.plain(command);
        let mut child =
            command.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).process_group(0).spawn().map_err(|_| Failure::Failed(String::new()))?;
        let group = child.id();
        let waited = wait(&mut child);
        end_group(group);
        waited.map_err(Failure::Stopped)
    }

    // The system's own tools get the home folder and the system's folders and nothing else of this app's environment.
    fn plain(&self, command: &mut Command) {
        command.env_clear().env("HOME", &self.home).env("PATH", "/usr/bin:/bin:/usr/sbin:/sbin").current_dir("/");
    }

    fn printed(&self, command: &mut Command, wait: Wait<'_>) -> Option<String> {
        self.capture(command, wait, false)
    }

    // As `printed`, for a tool that reports on its error output (codesign's details are there).
    fn printed_with_errors(&self, command: &mut Command, wait: Wait<'_>) -> Option<String> {
        self.capture(command, wait, true)
    }

    // `hdiutil attach`, with its answer: `image_asks` when it ends with an error (a password, a licence, a damaged image), and a stop as it is. Under load
    // the system fails an attach in ways that say nothing of the image ("Resource busy", "temporarily unavailable", a bare exit): any failure that does
    // not name the image (see `about_the_image`) is tried again a few times before it is read as one.
    fn printed_attach(&self, command: &mut Command, wait: Wait<'_>) -> Result<String, Failure> {
        let failed = || Failure::Failed(String::new());
        for attempt in 1..=ATTACH_TRIES {
            let (spool, errors) = (self.spool().ok_or_else(failed)?, self.spool().ok_or_else(failed)?);
            let (out, err) = (spool.file.try_clone().map_err(|_| failed())?, errors.file.try_clone().map_err(|_| failed())?);
            self.plain(command);
            let mut child = command.stdin(Stdio::null()).stdout(out).stderr(err).process_group(0).spawn().map_err(|_| failed())?;
            let group = child.id();
            let waited = wait(&mut child);
            end_group(group);
            let said = errors.all(TAIL).to_ascii_lowercase();
            match waited {
                Ok(status) if status.success() => return Ok(spool.all(64 * 1024)),
                Ok(_) if attempt < ATTACH_TRIES && !about_the_image(&said) => {
                    std::thread::sleep(Duration::from_millis(500 * u64::from(attempt)));
                }
                Ok(_) => return Err(Failure::NotAnInstaller("image_asks")),
                Err(stop) => return Err(Failure::Stopped(stop)),
            }
        }
        Err(Failure::NotAnInstaller("image_asks"))
    }

    fn capture(&self, command: &mut Command, wait: Wait<'_>, errors: bool) -> Option<String> {
        let spool = self.spool()?;
        let out = spool.file.try_clone().ok()?;
        let err = if errors { spool.file.try_clone().ok()? } else { File::open("/dev/null").ok()? };
        self.plain(command);
        let mut child = command.stdin(Stdio::null()).stdout(out).stderr(err).process_group(0).spawn().ok()?;
        let group = child.id();
        let waited = wait(&mut child);
        end_group(group);
        let status = waited.ok()?;
        status.success().then(|| spool.all(64 * 1024))
    }
}

#[cfg(unix)]
// An app of an image holds no link in the places the host's tools read: its `Contents`, its property list, its executables.
fn bundle_is_plain(app: &Path) -> bool {
    let plain = |path: &Path, directory: bool| {
        fs::symlink_metadata(path).is_ok_and(|metadata| !metadata.file_type().is_symlink() && if directory { metadata.is_dir() } else { metadata.is_file() })
    };
    let contents = app.join("Contents");
    let macos = contents.join("MacOS");
    plain(&contents, true)
        && plain(&contents.join("Info.plist"), false)
        && plain(&macos, true)
        && fs::read_dir(&macos).is_ok_and(|entries| entries.filter_map(Result::ok).all(|entry| plain(&entry.path(), false)))
}

#[cfg(unix)]
// A quarantine value as it is copied to the app: the same agent, time and id, but never the "user approved" bit (0x0040) Finder sets when the
// person opens the image, which would let the copied app skip Gatekeeper's check at its first opening. `None` when it isn't a value of the
// four-part form.
fn unapproved(value: &str) -> Option<String> {
    let (flags, rest) = value.split_once(';')?;
    let flags = u32::from_str_radix(flags, 16).ok()?;
    Some(format!("{:04x};{rest}", flags & !0x0040))
}

#[cfg(unix)]
// The whole-disk devices (`/dev/disk4`, not `/dev/disk4s1`) an attach's property list names, each once.
fn disk_devices(printed: &str) -> Vec<String> {
    let mut found: Vec<String> = Vec::new();
    for part in printed.split("/dev/disk").skip(1) {
        let digits: String = part.chars().take_while(char::is_ascii_digit).collect();
        let whole = !digits.is_empty() && !part[digits.len()..].starts_with('s');
        if whole {
            let device = format!("/dev/disk{digits}");
            if !found.contains(&device) {
                found.push(device);
            }
        }
    }
    found
}

#[cfg(unix)]
// Ends an attached image: a detach given a few seconds of its own, since the call's own time may be out already. True when it ended well.
fn detach(mount: &Path, force: bool) -> bool {
    let mut command = Command::new("/usr/bin/hdiutil");
    command.arg("detach");
    if force {
        command.arg("-force");
    }
    let Ok(mut child) = command.arg(mount).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).process_group(0).spawn() else { return false };
    let group = child.id();
    let until = Instant::now() + Duration::from_secs(8);
    loop {
        match child.try_wait() {
            Ok(Some(status)) => return status.success(),
            Ok(None) if Instant::now() < until => std::thread::sleep(Duration::from_millis(50)),
            _ => {
                end_group(group);
                let _ = child.wait();
                return false;
            }
        }
    }
}

#[cfg(unix)]
// The inode change time moves with every write and cannot be set back, so a file rewritten to the same size and modified time still differs.
fn fingerprint(metadata: &fs::Metadata) -> (u64, u64, i64, i64, u64) {
    let nanos = |seconds: i64, part: i64| seconds.saturating_mul(1_000_000_000).saturating_add(part);
    (metadata.dev(), metadata.ino(), nanos(metadata.mtime(), metadata.mtime_nsec()), nanos(metadata.ctime(), metadata.ctime_nsec()), metadata.size())
}

#[cfg(unix)]
// Ends every process of a group this host made, whatever its leader did. A group that has none left is not found, which is no error.
fn end_group(group: u32) {
    let _ = Command::new(KILL).args(["-KILL", "--"]).arg(format!("-{group}")).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).status();
}

#[cfg(unix)]
// The version a manager's list printed: Homebrew's `name 1.2.3`, npm's JSON `dependencies`.
fn version_in(manager: Manager, name: &str, printed: &str) -> Option<String> {
    let clean = |version: &str| {
        (!version.is_empty() && version.len() <= 60 && version.bytes().all(|byte| byte.is_ascii_alphanumeric() || b"._+-~".contains(&byte)))
            .then(|| version.to_owned())
    };
    match manager {
        Manager::Brew | Manager::BrewCask => {
            let mut words = printed.lines().next()?.split_whitespace();
            (words.next()? == name).then(|| words.next().and_then(clean)).flatten()
        }
        Manager::Npm => {
            let found: serde_json::Value = serde_json::from_str(printed).ok()?;
            clean(found.get("dependencies")?.get(name)?.get("version")?.as_str()?)
        }
    }
}

#[cfg(unix)]
// A program's output, in a file only the person can read; removed when the answer is made.
struct Spool {
    path: PathBuf,
    file: File,
}

#[cfg(unix)]
impl Spool {
    // The last of what it printed, as text: the output of a package's own scripts is content, never the host's words.
    fn tail(&self) -> String {
        let Ok(mut file) = self.file.try_clone() else { return String::new() };
        let length = file.metadata().map_or(0, |metadata| metadata.len());
        if file.seek(SeekFrom::Start(length.saturating_sub(TAIL))).is_err() {
            return String::new();
        }
        let mut bytes = Vec::new();
        let _ = file.take(TAIL).read_to_end(&mut bytes);
        let text = String::from_utf8_lossy(&bytes);
        text.chars().filter(|c| !c.is_control() || *c == '\n').collect::<String>().trim().to_owned()
    }

    fn all(&self, most: u64) -> String {
        let Ok(mut file) = self.file.try_clone() else { return String::new() };
        let mut bytes = Vec::new();
        let _ = file.seek(SeekFrom::Start(0));
        let _ = file.take(most).read_to_end(&mut bytes);
        String::from_utf8_lossy(&bytes).into_owned()
    }
}

#[cfg(unix)]
impl Drop for Spool {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.path);
    }
}

// Installing is the Mac's (and the other Unix systems compile it for their tests): Homebrew where it puts itself, macOS's own Installer and disk
// images. Windows has no `Software`, so the single entry answers "unsupported" before it gets here; this stand-in only lets the executors
// compile, and every method of it says no.
#[cfg(not(unix))]
pub struct Software;

#[cfg(not(unix))]
impl Software {
    pub fn check(&self, manager: Manager, _: &str, _: Wait<'_>) -> Result<Option<String>, Failure> {
        Err(Failure::NoTool(manager))
    }

    pub fn install(&self, manager: Manager, _: &str, _: Wait<'_>) -> Result<Installed, Failure> {
        Err(Failure::NoTool(manager))
    }

    pub fn read_file(&self, _: &str, _: Wait<'_>) -> Result<InstallerFile, Failure> {
        Err(Failure::NotAnInstaller("not_installer"))
    }

    pub fn open_package(&self, _: &str, _: &InstallerFile, _: Wait<'_>) -> Result<(), Failure> {
        Err(Failure::NotAnInstaller("not_installer"))
    }

    pub fn install_image(&self, _: &str, _: &InstallerFile, _: Wait<'_>) -> Result<(String, bool), Failure> {
        Err(Failure::NotAnInstaller("not_installer"))
    }
}

#[cfg(unix)]
#[cfg(test)]
mod tests {
    use std::os::unix::fs::PermissionsExt;
    use std::time::{Duration, Instant};

    #[cfg(target_os = "macos")]
    use super::ImageApp;
    #[cfg(target_os = "macos")]
    use super::Installed;
    use super::{Failure, Kind, Manager, Software, disk_devices, unapproved, version_in};
    use crate::hands::queue::Stop;
    use crate::hands::testing::TempDir;

    fn wait_for(limit: Duration) -> impl Fn(&mut std::process::Child) -> Result<std::process::ExitStatus, Stop> {
        move |child| {
            let started = Instant::now();
            loop {
                if let Some(status) = child.try_wait().expect("a status") {
                    return Ok(status);
                }
                if started.elapsed() > limit {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err(Stop::Budget);
                }
                std::thread::sleep(Duration::from_millis(20));
            }
        }
    }

    // A stand-in `brew`: `list` knows one package once `install` was run, `install` writes a marker and prints what a real one might.
    fn brew(dir: &TempDir) -> std::path::PathBuf {
        let marker = dir.canonical();
        let script = format!(
            "#!/bin/sh\ncase \"$1\" in\n  list) if [ -f \"{marker}/installed-$4\" ]; then echo \"$4 1.2.3\"; exit 0; else exit 1; fi ;;\n  install) echo \"env: HOME=$HOME ANTHROPIC=${{ANTHROPIC_API_KEY:-none}} NOINT=$NONINTERACTIVE auto=$HOMEBREW_NO_AUTO_UPDATE args=$*\" > \"{marker}/args\"; n=${{3##*/}}; [ \"$n\" = fail ] && {{ echo boom; exit 1; }}; touch \"{marker}/installed-$n\"; echo installed; exit 0 ;;\nesac\nexit 2\n"
        );
        dir.write("bin/brew", &script);
        let path = dir.path().join("bin/brew");
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).expect("executable");
        path
    }

    fn software(dir: &TempDir, home: &TempDir) -> Software {
        dir.make_dir("bin");
        let brew = brew(dir);
        Software::with_tools(dir.path().join("spool"), home.path().to_path_buf(), vec![brew], Vec::new())
    }

    // the stand-in tools need a trusted folder tree: /tmp is world-writable on Linux, so this runs on macOS
    #[cfg(target_os = "macos")]
    #[test]
    fn a_formula_is_installed_once_with_a_built_environment() {
        let (dir, home) = (TempDir::new("software"), TempDir::new("software-home"));
        let software = software(&dir, &home);
        let wait = wait_for(Duration::from_secs(20));
        assert_eq!(software.check(Manager::Brew, "ripgrep", &wait), Ok(None));
        assert_eq!(software.install(Manager::Brew, "ripgrep", &wait), Ok(Installed::Done(String::from("1.2.3"))));
        assert_eq!(software.install(Manager::Brew, "ripgrep", &wait), Ok(Installed::Already(String::from("1.2.3"))));
        let args = std::fs::read_to_string(dir.path().join("args")).expect("the install ran");
        assert!(args.contains("args=install --formula homebrew/core/ripgrep"), "{args}");
        assert!(args.contains("auto=1") && args.contains("NOINT=1"), "{args}");
        assert!(args.contains("ANTHROPIC=none"), "nothing inherited: {args}");
        assert!(std::fs::read_dir(dir.path().join("spool")).expect("the spool").next().is_none(), "no output file is left");
    }

    // A stand-in `npm`: it reports the person's global folder, and an install records what it was given.
    // the stand-in tools need a trusted folder tree: /tmp is world-writable on Linux, so this runs on macOS
    #[cfg(target_os = "macos")]
    #[test]
    fn npm_keeps_the_persons_global_folder_and_the_registry_the_ask_names() {
        // The folder npm says it installs into is kept when it is Homebrew's or in the person's home folder outside every place macOS guards; any
        // other is not used, so a prefix cannot send a write into Documents, the Library or anywhere else.
        for (index, (prefix, kept)) in [
            ("/opt/homebrew/persons-prefix", true),
            ("HOME/.npm-global", true),
            ("HOME/Documents/npm", false),
            ("HOME/Library/npm", false),
            ("/etc/npm", false),
        ]
        .into_iter()
        .enumerate()
        {
            let (dir, home) = (TempDir::new(&format!("software-npm-{index}")), TempDir::new(&format!("software-npm-home-{index}")));
            dir.make_dir("bin");
            let marker = dir.canonical();
            let prefix = prefix.replace("HOME", &home.canonical());
            let script = format!(
                "#!/bin/sh\ncase \"$1\" in\n  config) echo {prefix} ;;\n  ls) if [ -f \"{marker}/done\" ]; then echo '{{\"dependencies\":{{\"left-pad\":{{\"version\":\"1.3.0\"}}}}}}'; else echo '{{}}'; exit 1; fi ;;\n  install) echo \"prefix=$npm_config_prefix registry=$npm_config_registry user=$npm_config_userconfig cwd=$PWD\" > \"{marker}/args\"; touch \"{marker}/done\" ;;\nesac\n"
            );
            dir.write("bin/npm", &script);
            let npm = dir.path().join("bin/npm");
            std::fs::set_permissions(&npm, std::fs::Permissions::from_mode(0o755)).expect("executable");
            let software = Software::with_tools(dir.path().join("spool"), std::path::PathBuf::from(home.canonical()), Vec::new(), vec![npm]);
            let wait = wait_for(Duration::from_secs(20));
            assert_eq!(software.install(Manager::Npm, "left-pad", &wait), Ok(Installed::Done(String::from("1.3.0"))));
            let args = std::fs::read_to_string(dir.path().join("args")).expect("the install ran");
            assert!(args.contains("registry=https://registry.npmjs.org/ user=/dev/null"), "{args}");
            assert_eq!(args.contains(&format!("prefix={prefix} ")), kept, "{prefix}: {args}");
            assert!(!args.contains(&format!("cwd={}", home.canonical())), "not run in the home folder: {args}");
        }
    }

    // the stand-in tools need a trusted folder tree: /tmp is world-writable on Linux, so this runs on macOS
    #[cfg(target_os = "macos")]
    #[test]
    fn a_cask_uses_its_own_flag_and_a_failure_carries_what_the_program_said() {
        let (dir, home) = (TempDir::new("software-cask"), TempDir::new("software-cask-home"));
        let software = software(&dir, &home);
        let wait = wait_for(Duration::from_secs(20));
        assert_eq!(software.install(Manager::BrewCask, "fail", &wait), Err(Failure::Failed(String::from("boom"))));
        let args = std::fs::read_to_string(dir.path().join("args")).expect("the install ran");
        assert!(args.contains("args=install --cask homebrew/cask/fail"), "{args}");
    }

    #[test]
    fn a_missing_or_untrusted_manager_is_no_tool() {
        let (dir, home) = (TempDir::new("software-none"), TempDir::new("software-none-home"));
        let software = Software::with_tools(dir.path().join("spool"), home.path().to_path_buf(), Vec::new(), Vec::new());
        let wait = wait_for(Duration::from_secs(5));
        assert_eq!(software.install(Manager::Npm, "left-pad", &wait), Err(Failure::NoTool(Manager::Npm)));
        // A program anyone can write is not trusted.
        dir.make_dir("bin");
        let path = brew(&dir);
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o777)).expect("writable by all");
        let software = Software::with_tools(dir.path().join("spool"), home.path().to_path_buf(), vec![path], Vec::new());
        assert_eq!(software.check(Manager::Brew, "ripgrep", &wait), Err(Failure::NoTool(Manager::Brew)));
    }

    // the stand-in tools need a trusted folder tree: /tmp is world-writable on Linux, so this runs on macOS
    #[cfg(target_os = "macos")]
    #[test]
    fn a_stop_ends_the_whole_group() {
        let (dir, home) = (TempDir::new("software-stop"), TempDir::new("software-stop-home"));
        dir.make_dir("bin");
        let marker = dir.canonical();
        dir.write("bin/brew", &format!("#!/bin/sh\ncase \"$1\" in list) exit 1 ;; esac\n(sleep 30; touch \"{marker}/survivor\") &\nsleep 30\n"));
        let path = dir.path().join("bin/brew");
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).expect("executable");
        let software = Software::with_tools(dir.path().join("spool"), home.path().to_path_buf(), vec![path], Vec::new());
        let started = Instant::now();
        let ended = software.install(Manager::Brew, "slow", &wait_for(Duration::from_millis(600)));
        assert_eq!(ended, Err(Failure::Stopped(Stop::Budget)));
        assert!(started.elapsed() < Duration::from_secs(10));
        std::thread::sleep(Duration::from_millis(300));
        let left = std::process::Command::new("/bin/ps").args(["-ax", "-o", "command="]).output().expect("ps");
        assert!(!String::from_utf8_lossy(&left.stdout).contains(&format!("{marker}/survivor")), "nothing the install started is left");
    }

    #[test]
    fn versions_are_read_from_each_managers_own_list() {
        assert_eq!(version_in(Manager::Brew, "ripgrep", "ripgrep 14.1.0 14.0.0\n"), Some(String::from("14.1.0")));
        assert_eq!(version_in(Manager::Brew, "ripgrep", "fd 9.0\n"), None);
        assert_eq!(version_in(Manager::Npm, "@openai/codex", r#"{"dependencies":{"@openai/codex":{"version":"0.5.1"}}}"#), Some(String::from("0.5.1")));
        assert_eq!(version_in(Manager::Npm, "left-pad", r#"{}"#), None);
        assert_eq!(version_in(Manager::Brew, "x", "x 1.0;rm\n"), None, "a version with anything odd in it is not one");
    }

    #[test]
    fn only_a_plain_dmg_or_pkg_is_read() {
        let (dir, home) = (TempDir::new("software-file"), TempDir::new("software-file-home"));
        let software = Software::with_tools(dir.path().join("spool"), home.path().to_path_buf(), Vec::new(), Vec::new());
        let wait = wait_for(Duration::from_secs(10));
        dir.write("notes.txt", "x");
        dir.write("tool.pkg", "not a real package");
        let read = |name: &str| software.read_file(&format!("{}/{name}", dir.canonical()), &wait);
        assert!(matches!(read("notes.txt"), Err(Failure::NotAnInstaller(_))));
        assert!(matches!(read("missing.pkg"), Err(Failure::NotAnInstaller(_))));
        let file = read("tool.pkg").expect("a package");
        assert_eq!((file.kind, file.name.as_str(), file.size), (Kind::Package, "tool.pkg", 18));
        assert_eq!(file.signer, None, "an unsigned package has no signer");
        assert!(file.sum.as_deref().is_some_and(|sum| sum.len() == 16));
        std::os::unix::fs::symlink(dir.path().join("tool.pkg"), dir.path().join("link.pkg")).expect("a link");
        assert!(matches!(read("link.pkg"), Err(Failure::NotAnInstaller(_))), "a link is not a file");
        dir.write("tool.pkg", "changed");
        assert!(
            matches!(software.open_package(&format!("{}/tool.pkg", dir.canonical()), &file, &wait), Err(Failure::NotAnInstaller(_))),
            "a changed file is not opened"
        );
    }

    // A disk image of `source`'s files. `hdiutil create` builds it on a volume of its own that it mounts as /Volumes/<volume>, and that mount
    // can outlast the command: until it is gone, an attach of the image can fail as busy and the volume looks like one the host left behind.
    #[cfg(target_os = "macos")]
    fn make_image(source: &std::path::Path, volume: &str, image: &std::path::Path) {
        let made = std::process::Command::new("/usr/bin/hdiutil")
            .args(["create", "-quiet", "-srcfolder"])
            .arg(source)
            .arg("-volname")
            .arg(volume)
            .arg(image)
            .status()
            .expect("hdiutil");
        assert!(made.success());
        let building = std::path::Path::new("/Volumes").join(volume);
        let until = std::time::Instant::now() + Duration::from_secs(60);
        while building.exists() {
            assert!(std::time::Instant::now() < until, "hdiutil create left {} mounted", building.display());
            std::thread::sleep(Duration::from_millis(100));
        }
    }

    // A call that must attach a test's image to show the copy, asked again while the system answers its attach as busy (`image_asks` for an
    // image that asks nothing): under a test run's load the system has answered an attach of a just-made image with "Resource temporarily
    // unavailable" for more than 30 seconds, past the retries the host gives it.
    #[cfg(target_os = "macos")]
    fn once_attached<T>(call: impl Fn() -> Result<T, Failure>) -> Result<T, Failure> {
        let until = std::time::Instant::now() + Duration::from_secs(120);
        loop {
            match call() {
                Err(Failure::NotAnInstaller("image_asks")) if std::time::Instant::now() < until => std::thread::sleep(Duration::from_secs(2)),
                answer => return answer,
            }
        }
    }

    // A real image that must be refused before anyone is asked. Its reason (`image_apps`) is the host's reading of the attached image, which
    // `judge_image` is held to on a fixture every run; here the system's attach comes into it, and an attach the system keeps answering as busy
    // ends in `image_asks`, which refuses the image too. Either way nothing is copied and nothing stays attached.
    #[cfg(target_os = "macos")]
    fn refused_before_the_ask(read: Result<super::InstallerFile, Failure>) {
        match read.map(|_| ()) {
            Err(Failure::NotAnInstaller("image_apps")) => {}
            Err(Failure::NotAnInstaller("image_asks")) => eprintln!("the system kept the attach busy: refused, and the reason is the fixture's to check"),
            other => panic!("not refused before the ask: {other:?}"),
        }
    }

    // What an image's mounts hold, as the folder `judge_image` reads, made without the system's disk images: the refusals are the host's
    // own reading of that folder, so they are checked on every run whatever the system's attach does; the image tests below add the attach.
    #[cfg(target_os = "macos")]
    fn judged(build: impl FnOnce(&std::path::Path, &std::path::Path)) -> Result<ImageApp, Failure> {
        let (dir, home) = (TempDir::new("software-mounts"), TempDir::new("software-mounts-home"));
        let volume = dir.path().join("mounts/Volume");
        std::fs::create_dir_all(&volume).expect("a volume");
        build(&volume, home.path());
        let software = Software::with_tools(dir.path().join("spool"), home.path().to_path_buf(), Vec::new(), Vec::new());
        software.judge_image(&dir.path().join("mounts"), &wait_for(Duration::from_secs(60)))
    }

    #[cfg(target_os = "macos")]
    fn an_app(at: &std::path::Path, plist: &str) {
        std::fs::create_dir_all(at.join("Contents/MacOS")).expect("an app");
        std::fs::write(at.join("Contents/MacOS/run"), "#!/bin/sh\n").expect("an executable");
        std::fs::write(at.join("Contents/Info.plist"), format!("<?xml version=\"1.0\"?><plist version=\"1.0\"><dict>{plist}</dict></plist>")).expect("a plist");
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn an_images_one_plain_app_is_read_and_every_other_holding_is_refused() {
        let named = judged(|volume, _| an_app(&volume.join("Demo.app"), "<key>CFBundleExecutable</key><string>run</string>"));
        assert_eq!(named, Ok(ImageApp { name: String::from("Demo.app"), id: None, team: None }));
        let refused = |build: &dyn Fn(&std::path::Path, &std::path::Path)| judged(|volume, home| build(volume, home));
        let linked_app = refused(&|volume, home| std::os::unix::fs::symlink(home, volume.join("Trap.app")).expect("a link"));
        assert_eq!(linked_app, Err(Failure::NotAnInstaller("image_apps")), "an app that is a link");
        let protected = refused(&|volume, _| an_app(&volume.join("Pretend.app"), "<key>CFBundleIdentifier</key><string>com.apple.keychainaccess</string>"));
        assert_eq!(protected, Err(Failure::NotAnInstaller("image_apps")), "an app that can never be opened");
        let inner_link = refused(&|volume, home| {
            an_app(&volume.join("Inner.app"), "");
            std::fs::remove_file(volume.join("Inner.app/Contents/Info.plist")).expect("removed");
            std::os::unix::fs::symlink(home.join("Documents/x.plist"), volume.join("Inner.app/Contents/Info.plist")).expect("a link");
        });
        assert_eq!(inner_link, Err(Failure::NotAnInstaller("image_apps")), "an app holding a link");
        let two = refused(&|volume, _| {
            an_app(&volume.join("One.app"), "");
            an_app(&volume.join("Two.app"), "");
        });
        assert_eq!(two, Err(Failure::NotAnInstaller("image_apps")), "two apps");
        assert_eq!(refused(&|_, _| ()), Err(Failure::NotAnInstaller("image_apps")), "no app");
    }

    // A real disk image, attached out of sight: its one app is copied into the home's Applications, and the image is gone from the system after.
    #[cfg(target_os = "macos")]
    #[test]
    fn a_disk_images_one_app_is_copied_and_the_image_detached() {
        let _one_at_a_time = crate::hands::disk_images_turn();
        let (dir, home, source) = (TempDir::new("software-dmg"), TempDir::new("software-dmg-home"), TempDir::new("software-dmg-source"));
        source.make_dir("Demo.app/Contents/MacOS");
        source.write("Demo.app/Contents/MacOS/demo", "#!/bin/sh\n");
        source.write(
            "Demo.app/Contents/Info.plist",
            "<?xml version=\"1.0\"?><plist version=\"1.0\"><dict><key>CFBundleExecutable</key><string>demo</string></dict></plist>",
        );
        let image = dir.path().join("demo.dmg");
        make_image(source.path(), "DemoVolume", &image);
        let software = Software::with_tools(dir.path().join("spool"), home.path().to_path_buf(), Vec::new(), Vec::new());
        let wait = wait_for(Duration::from_secs(60));
        let path = image.to_str().expect("a path").to_owned();
        let file = once_attached(|| software.read_file(&path, &wait)).expect("an image");
        assert_eq!(file.kind, Kind::DiskImage);
        assert_eq!(file.app, Some(ImageApp { name: String::from("Demo.app"), id: None, team: None }), "the Ask names the app inside, read from the image");
        let (app, verified) = once_attached(|| software.install_image(&path, &file, &wait)).expect("installed");
        assert_eq!((app.as_str(), verified), ("Demo.app", false), "an unsigned app is copied and said not to verify");
        assert!(home.path().join("Applications/Demo.app/Contents/MacOS/demo").exists());
        assert!(!std::path::Path::new("/Volumes/DemoVolume").exists(), "the image is detached");
        // Nothing is replaced.
        assert_eq!(once_attached(|| software.install_image(&path, &file, &wait)), Err(Failure::NotAnInstaller("name_taken")));
        assert!(!std::path::Path::new("/Volumes/DemoVolume").exists(), "and detached again");
    }
    // An image whose only "app" is a link would be copied for what it points at: it is refused and the image detached.
    #[cfg(target_os = "macos")]
    #[test]
    fn a_linked_app_in_a_disk_image_is_refused() {
        let _one_at_a_time = crate::hands::disk_images_turn();
        let (dir, home, source) = (TempDir::new("software-dmg-link"), TempDir::new("software-dmg-link-home"), TempDir::new("software-dmg-link-source"));
        std::os::unix::fs::symlink(home.path(), source.path().join("Trap.app")).expect("a link");
        let image = dir.path().join("trap.dmg");
        make_image(source.path(), "TrapVolume", &image);
        let software = Software::with_tools(dir.path().join("spool"), home.path().to_path_buf(), Vec::new(), Vec::new());
        let wait = wait_for(Duration::from_secs(60));
        let path = image.to_str().expect("a path").to_owned();
        assert_eq!(
            once_attached(|| software.read_file(&path, &wait)).map(|_| ()),
            Err(Failure::NotAnInstaller("image_apps")),
            "refused before anyone is asked"
        );
        assert!(!home.path().join("Applications/Trap.app").exists());
        assert!(!std::path::Path::new("/Volumes/TrapVolume").exists(), "the image is detached");
    }

    // The system's busy answer to an attach is no answer about the image: it is tried again, and any other failure is read at once.
    #[cfg(unix)]
    #[test]
    fn an_attach_the_system_says_is_busy_is_tried_again_and_any_other_failure_is_not() {
        let (dir, home) = (TempDir::new("software-attach-busy"), TempDir::new("software-attach-busy-home"));
        let software = Software::with_tools(dir.path().join("spool"), home.path().to_path_buf(), Vec::new(), Vec::new());
        let wait = wait_for(Duration::from_secs(60));
        let count = dir.path().join("count");
        let script = |said: &str, busy_for: u32| {
            format!(
                "n=$(cat '{0}' 2>/dev/null || echo 0); n=$((n+1)); echo $n > '{0}'; if [ $n -le {busy_for} ]; then echo '{said}' >&2; exit 1; fi; echo attached",
                count.display()
            )
        };
        let tried = || std::fs::read_to_string(&count).map(|text| text.trim().to_owned()).unwrap_or_default();
        let busy = "hdiutil: attach failed - Resource temporarily unavailable";
        assert_eq!(
            software.printed_attach(std::process::Command::new("/bin/sh").args(["-c", &script(busy, 2)]), &wait).map(|printed| printed.trim().to_owned()),
            Ok("attached".to_owned())
        );
        assert_eq!(tried(), "3");
        std::fs::remove_file(&count).expect("reset");
        let refused =
            software.printed_attach(std::process::Command::new("/bin/sh").args(["-c", &script("hdiutil: attach failed - Authentication error", 9)]), &wait);
        assert!(matches!(refused, Err(Failure::NotAnInstaller("image_asks"))), "{refused:?}");
        assert_eq!(tried(), "1", "an answer about the image is not tried again");
        std::fs::remove_file(&count).expect("reset");
        let given_up = software.printed_attach(std::process::Command::new("/bin/sh").args(["-c", &script(busy, 99)]), &wait);
        assert!(matches!(given_up, Err(Failure::NotAnInstaller("image_asks"))), "{given_up:?}");
        assert_eq!(tried(), super::ATTACH_TRIES.to_string());
    }

    // An image whose app has the bundle id of an app that can never be opened is refused when read, before anyone is asked.
    #[cfg(target_os = "macos")]
    #[test]
    fn an_image_holding_a_protected_app_is_refused_before_the_ask() {
        let _one_at_a_time = crate::hands::disk_images_turn();
        let (dir, home, source) = (TempDir::new("software-dmg-prot"), TempDir::new("software-dmg-prot-home"), TempDir::new("software-dmg-prot-source"));
        source.make_dir("Pretend.app/Contents/MacOS");
        source.write("Pretend.app/Contents/MacOS/pretend", "#!/bin/sh\n");
        source.write(
            "Pretend.app/Contents/Info.plist",
            "<?xml version=\"1.0\"?><plist version=\"1.0\"><dict><key>CFBundleIdentifier</key><string>com.apple.keychainaccess</string></dict></plist>",
        );
        let image = dir.path().join("pretend.dmg");
        make_image(source.path(), "PretendVolume", &image);
        let software = Software::with_tools(dir.path().join("spool"), home.path().to_path_buf(), Vec::new(), Vec::new());
        let wait = wait_for(Duration::from_secs(60));
        let path = image.to_str().expect("a path").to_owned();
        refused_before_the_ask(software.read_file(&path, &wait));
        assert!(!std::path::Path::new("/Volumes/PretendVolume").exists(), "the image is detached");
    }

    // A link inside an app of an image could lead into a folder macOS guards, for the tools that read it: refused at the look.
    #[cfg(target_os = "macos")]
    #[test]
    fn an_image_whose_app_holds_a_link_is_refused_before_the_ask() {
        let _one_at_a_time = crate::hands::disk_images_turn();
        let (dir, home, source) = (TempDir::new("software-dmg-inner"), TempDir::new("software-dmg-inner-home"), TempDir::new("software-dmg-inner-source"));
        source.make_dir("Inner.app/Contents/MacOS");
        source.write("Inner.app/Contents/MacOS/inner", "#!/bin/sh\n");
        std::os::unix::fs::symlink(home.path().join("Documents/x.plist"), source.path().join("Inner.app/Contents/Info.plist")).expect("a link");
        let image = dir.path().join("inner.dmg");
        make_image(source.path(), "InnerVolume", &image);
        let software = Software::with_tools(dir.path().join("spool"), home.path().to_path_buf(), Vec::new(), Vec::new());
        let wait = wait_for(Duration::from_secs(60));
        let path = image.to_str().expect("a path").to_owned();
        refused_before_the_ask(software.read_file(&path, &wait));
        assert!(!std::path::Path::new("/Volumes/InnerVolume").exists(), "the image is detached");
    }

    #[test]
    fn the_devices_of_an_attach_are_the_whole_disks() {
        let printed =
            "<string>/dev/disk4</string><string>/dev/disk4s1</string><string>/dev/disk4s2</string><string>/dev/disk5</string><string>/dev/disk4</string>";
        assert_eq!(disk_devices(printed), ["/dev/disk4", "/dev/disk5"]);
        assert!(disk_devices("no devices").is_empty());
    }

    #[test]
    fn a_copied_quarantine_never_carries_the_approved_bit() {
        assert_eq!(unapproved("00c3;5f3e1a2b;Safari;1A2B").as_deref(), Some("0083;5f3e1a2b;Safari;1A2B"));
        assert_eq!(unapproved("0083;5f3e1a2b;Safari;").as_deref(), Some("0083;5f3e1a2b;Safari;"));
        assert_eq!(unapproved("0040;0;x;").as_deref(), Some("0000;0;x;"));
        assert_eq!(unapproved("not a value"), None);
        assert_eq!(unapproved("zz;1;a;"), None);
    }
}
