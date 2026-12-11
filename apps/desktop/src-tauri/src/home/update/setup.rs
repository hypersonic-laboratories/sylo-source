//! Putting a staged build in place on a PC that hosts, and taking it back, with the runtime stopped. A Mac swaps its bundles (`install`); a PC's build is
//! put in place by its own setup, as the window's updater installs one (`updates`):
//!
//! - **What is staged** (`stage`): the setup the feed names, checked as the window's updater checks it, by the channel's key for the version the feed
//!   names, and by the publisher this build names where it names one (Authenticode, as Windows checks it), then written to the agent's own folder
//!   (`update\bundle\setup.exe`). Nothing of it runs before the runtime has stopped.
//! - **The runtime's storage is copied first** (`snapshot`): `do\` file by file into `update\snapshot\`. NTFS has no `clonefile`, and `do\` holds the
//!   objects' SQLite files, a copy of which takes a moment. The new runtime's start-up migrations then run on `do\` alone, and going back puts the copy back,
//!   so the old runtime never opens storage a newer one changed.
//! - **The app's own files are kept** (`keep`): the folder it runs from, copied to `update\bundle\previous\`, the version they are written beside them. The
//!   setup refuses to install an older version over a newer one, so going back is these files put back (`put_back`): a file Windows won't overwrite, the
//!   running program, is renamed aside and removed at the next start (`clear_replaced`), and the rest copied over the new build's.
//! - **The setup runs** (`start`) once the runtime has stopped: passive, as an update (`/P /UPDATE`), and once it is done it starts the new agent itself
//!   (`/R /ARGS --home`). It ends this agent first (Restart Manager), and a window that is open; when the person pressed Restart, the new agent opens the
//!   window again (`reopen_window`).
//! - **Nothing of the old build runs meanwhile** (`installing`): an agent the login task starts while the setup runs ends at once, holding no file of the
//!   app's open for more than its start.
//! - **Where the agent can replace the app** (`writable`): a folder of the person's own, as the setup installs one for them alone. An app an administrator
//!   put where the person can't write is never installed by the agent: the window's Restart does it, as on any other PC.

use std::ffi::OsString;
use std::fs;
use std::io;
use std::os::windows::fs::MetadataExt as _;
use std::os::windows::process::CommandExt as _;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use windows::Win32::Foundation::{ERROR_ACCESS_DENIED, ERROR_SHARING_VIOLATION};
use windows::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;
use windows::Win32::System::Threading::{CREATE_BREAKAWAY_FROM_JOB, CREATE_NEW_PROCESS_GROUP, DETACHED_PROCESS};

use super::feed::{self, Offer, Unsigned};
use super::record::{Code, Files, Pending};
use super::{Judge, Why, now_ms};
use crate::home::backup::{read_private, write_private};
use crate::home::logs::Sink;
use crate::home::private;

/// The staged setup's name in the agent's staging folder, and the folder the app's own files are kept in beside it.
const SETUP: &str = "setup.exe";
const PREVIOUS: &str = "previous";
/// What the setup is told: passive, an update, and to start the agent once it is done. `/ARGS` is the rest of its command line.
const SETUP_ARGS: [&str; 5] = ["/P", "/UPDATE", "/R", "/ARGS", crate::home::ARG];
/// The file the old agent leaves when the person pressed Restart, for the new one to open the window again.
const REOPEN: &str = "reopen.json";
/// What a file Windows wouldn't overwrite is renamed to as the app's own files go back, for the next start to remove.
const REPLACED: &str = "replaced";

/// A newer build, checked: its version and its setup, in the agent's staging folder (`update\bundle\`), which also holds the app's files it replaces once it
/// is installed.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Staged {
    pub version: String,
    pub bundle: PathBuf,
}

/// The checks, which the tests stand in for.
pub struct Checks<'a> {
    /// The channel's key compiled into the running app.
    pub key: &'a str,
    /// The publisher this build names, whose Authenticode signature the setup must carry; `None` where it names none.
    pub publisher: Option<&'a str>,
    /// The organization of a file's Authenticode signer, when Windows finds its signature valid.
    pub signer: &'a dyn Fn(&Path) -> Option<String>,
}

/// Checks `archive` (the setup the feed names) for `offer` and stages it in `folder` (made fresh, private): the channel's key for the version, a Windows
/// program, and the publisher's signature where this build names one.
pub fn stage(archive: &[u8], offer: &Offer, checks: &Checks<'_>, folder: &Path) -> Result<Staged, Code> {
    feed::signed_for(archive, &offer.signature, checks.key, &offer.version).map_err(|unsigned| match unsigned {
        Unsigned::Unreadable | Unsigned::Wrong | Unsigned::OtherVersion => Code::Signature,
    })?;
    if !archive.starts_with(b"MZ") {
        return Err(Code::Publisher);
    }
    if fs::symlink_metadata(folder).is_ok() {
        fs::remove_dir_all(folder).map_err(|_| Code::Install)?;
    }
    private::folder(folder).map_err(|_| Code::Install)?;
    let setup = folder.join(SETUP);
    private::write_whole(&folder.join(".setup.exe.new"), &setup, archive).map_err(|_| Code::Install)?;
    if let Some(publisher) = checks.publisher
        && !(checks.signer)(&setup).is_some_and(|signer| crate::updates::ours(publisher, &signer))
    {
        return Err(Code::Publisher);
    }
    Ok(Staged { version: offer.version.clone(), bundle: setup })
}

/// The folder this app runs from: where the setup installed it.
pub fn this_install() -> Option<PathBuf> {
    std::env::current_exe().ok()?.parent().map(Path::to_path_buf)
}

/// Whether `path` is a plain folder, no reparse point.
fn plain_folder(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok_and(|found| found.is_dir() && found.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT.0 == 0)
}

/// Whether the agent can replace the app in `installed`: a plain folder, no link, that takes a new file of this person's and lets it go again.
pub fn writable(installed: &Path) -> bool {
    if !plain_folder(installed) {
        return false;
    }
    let probe = installed.join(format!(".sylo-update-probe-{}", std::process::id()));
    let made = private::new_file(&probe).is_ok();
    made && fs::remove_file(&probe).is_ok()
}

/// Copies the folder `from` to `into`, which must not be there yet: folders and plain files, never through a reparse point, which is refused. What
/// lands in `into` takes its folder's DACL, the person's alone in the agent's folders; `skip` names files left behind.
fn copy_tree(from: &Path, into: &Path, skip: &dyn Fn(&Path) -> bool) -> io::Result<()> {
    fs::create_dir(into)?;
    for entry in fs::read_dir(from)? {
        let entry = entry?;
        let (path, target) = (entry.path(), into.join(entry.file_name()));
        let found = fs::symlink_metadata(&path)?;
        if found.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT.0 != 0 {
            return Err(io::Error::new(io::ErrorKind::InvalidData, "a reparse point"));
        }
        if found.is_dir() {
            copy_tree(&path, &target, skip)?;
        } else if !skip(&path) {
            fs::copy(&path, &target)?;
        }
    }
    Ok(())
}

/// Copies the runtime's storage `objects` to `into` (removing what was there): `do\` as it is now, the runtime stopped.
pub fn snapshot(objects: &Path, into: &Path) -> io::Result<()> {
    if fs::symlink_metadata(into).is_ok() {
        fs::remove_dir_all(into)?;
    }
    let copied = copy_tree(objects, into, &|_| false);
    if copied.is_err() {
        let _ = fs::remove_dir_all(into);
    }
    copied
}

/// Puts the copy at `snapshot` back as `objects`: what the newer runtime left is set aside and removed once the copy is in place.
pub fn restore(objects: &Path, snapshot: &Path) -> io::Result<()> {
    let aside = objects.with_file_name("do.replaced");
    if fs::symlink_metadata(&aside).is_ok() {
        fs::remove_dir_all(&aside)?;
    }
    fs::rename(objects, &aside)?;
    if let Err(error) = fs::rename(snapshot, objects) {
        let _ = fs::rename(&aside, objects);
        return Err(error);
    }
    fs::remove_dir_all(&aside)
}

/// What the agent writes beside the app's kept files: the version they are.
#[derive(Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Kept {
    version: String,
}

/// Where the version of the files kept in `previous` is written.
fn kept_record(previous: &Path) -> PathBuf {
    previous.with_extension("json")
}

/// A file this module renamed aside, by its name.
fn is_replaced(path: &Path) -> bool {
    path.extension().is_some_and(|extension| extension == REPLACED)
}

/// Keeps the app's own files: the folder `installed` copied to `previous` (fresh), and `version` written beside them. A file renamed aside by an earlier
/// rollback isn't kept.
pub fn keep(installed: &Path, previous: &Path, version: &str) -> io::Result<()> {
    if fs::symlink_metadata(previous).is_ok() {
        fs::remove_dir_all(previous)?;
    }
    copy_tree(installed, previous, &is_replaced)?;
    write_private(&kept_record(previous), &serde_json::to_vec(&Kept { version: String::from(version) }).unwrap_or_default())
}

/// The version of the app's files kept in `previous`, as the agent wrote it when it kept them.
pub fn version_of(previous: &Path) -> Option<String> {
    read_private::<Kept>(&kept_record(previous)).map(|kept| kept.version)
}

/// Whether the files kept in `previous` hold this app: its program by this program's own name, and where this build names a publisher, signed by it.
pub fn this_apps(previous: &Path) -> bool {
    let Some(program) = std::env::current_exe().ok().and_then(|exe| exe.file_name().map(OsString::from)) else { return false };
    let path = previous.join(program);
    let plain = fs::symlink_metadata(&path).is_ok_and(|found| found.is_file() && found.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT.0 == 0);
    let signed = |publisher: &str| crate::updates::signer_organization(&path).is_some_and(|signer| crate::updates::ours(publisher, &signer));
    plain && crate::updates::publisher().is_none_or(signed)
}

/// Whether `error` is Windows refusing to change a file something holds open, as a running program's own is.
fn held(error: &io::Error) -> bool {
    error.raw_os_error().is_some_and(|code| [ERROR_SHARING_VIOLATION.0, ERROR_ACCESS_DENIED.0].contains(&code.cast_unsigned()))
}

/// How long a file Windows says is held is waited for, and how often it is tried again. What else has a file, a scan of it that just began or a program that
/// is just closing, lets go in moments; a rollback that gave up at the first refusal would leave the person on the build that did not start.
const HELD_FOR: Duration = Duration::from_secs(2);
const HELD_EVERY: Duration = Duration::from_millis(50);

/// `step`, tried again for as long as `HELD_FOR` while Windows refuses it as held; its last answer after that.
fn until_free<T>(mut step: impl FnMut() -> io::Result<T>) -> io::Result<T> {
    let until = Instant::now() + HELD_FOR;
    loop {
        match step() {
            Err(error) if held(&error) && Instant::now() < until => std::thread::sleep(HELD_EVERY),
            done => return done,
        }
    }
}

/// Copies `from` over `to`; a `to` Windows won't overwrite as something runs it is renamed aside first, which Windows allows unless something else has the
/// file open without sharing it for a moment, as a scan of a program that just began does: that is waited out.
fn copy_over(from: &Path, to: &Path) -> io::Result<()> {
    match fs::copy(from, to) {
        Err(error) if held(&error) => {
            let aside = to.with_extension(format!("{}.{REPLACED}", std::process::id()));
            until_free(|| fs::rename(to, &aside))?;
            until_free(|| fs::copy(from, to)).map(|_| ())
        }
        done => done.map(|_| ()),
    }
}

/// Puts the files kept in `previous` back in `installed`, over the build gone back from: each copied over its own, and what that build added and the kept one
/// hadn't removed, but for a file renamed aside.
fn put_back_into(previous: &Path, installed: &Path) -> io::Result<()> {
    for entry in fs::read_dir(previous)? {
        let entry = entry?;
        let (path, target) = (entry.path(), installed.join(entry.file_name()));
        if fs::symlink_metadata(&path)?.is_dir() {
            if !plain_folder(&target) {
                let _ = fs::remove_file(&target);
                fs::create_dir(&target)?;
            }
            put_back_into(&path, &target)?;
        } else {
            copy_over(&path, &target)?;
        }
    }
    // What the newer build added is the old one's to do without: its going is tidiness, so one that won't go is left.
    for entry in fs::read_dir(installed)?.flatten() {
        let path = entry.path();
        if fs::symlink_metadata(previous.join(entry.file_name())).is_err() && !is_replaced(&path) {
            let _ = if plain_folder(&path) { fs::remove_dir_all(&path) } else { fs::remove_file(&path) };
        }
    }
    Ok(())
}

/// Goes back to the app's files kept in `previous`, in `installed`, where the running build is the one gone back from: only between two folders that each
/// hold this program by its own name, so nothing else is ever written over.
pub fn put_back(previous: &Path, installed: &Path) -> io::Result<()> {
    let program = std::env::current_exe()?.file_name().map(OsString::from).ok_or_else(|| io::Error::from(io::ErrorKind::NotFound))?;
    let holds = |folder: &Path| plain_folder(folder) && fs::symlink_metadata(folder.join(&program)).is_ok_and(|found| found.is_file());
    if !holds(previous) || !holds(installed) {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "not the app's folder"));
    }
    put_back_into(previous, installed)
}

/// Removes what an earlier rollback renamed aside in `installed`, once nothing runs it.
pub fn clear_replaced(installed: &Path) {
    let Ok(entries) = fs::read_dir(installed) else { return };
    for entry in entries.flatten() {
        if is_replaced(&entry.path()) && entry.file_type().is_ok_and(|kind| kind.is_file()) {
            let _ = fs::remove_file(entry.path());
        }
    }
}

/// Starts the setup at `setup` as an update, apart from this agent, which it ends: its own process group, no console, and out of any job the agent runs in
/// (the scheduler's), so its end doesn't take the setup with it. Where a job allows no way out, it starts in it.
pub fn start(setup: &Path) -> io::Result<()> {
    let spawn =
        |flags: u32| Command::new(setup).args(SETUP_ARGS).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).creation_flags(flags).spawn();
    let apart = DETACHED_PROCESS.0 | CREATE_NEW_PROCESS_GROUP.0;
    spawn(apart | CREATE_BREAKAWAY_FROM_JOB.0).or_else(|_| spawn(apart)).map(|_| ())
}

/// Whether a file is held open by a running program, as a setup that runs holds its own: it can't be opened to write.
fn running(path: &Path) -> bool {
    fs::OpenOptions::new().write(true).open(path).is_err_and(|error| held(&error))
}

/// Whether an update's setup is installing over this build now: the record's pending update is from `running` (without its build metadata, as it was
/// recorded), and its setup runs. The agent the login task starts meanwhile ends at once, so it holds the app's files no longer than its start.
pub fn installing(files: &Files, running_version: &str) -> bool {
    let running_version = super::version::without_build(running_version);
    let pending = files.record().pending.filter(|pending| pending.from == running_version);
    pending.is_some_and(|pending| pending.previous.parent().is_some_and(|staging| running(&staging.join(SETUP))))
}

/// What the old agent leaves for the new one when the person pressed Restart.
#[derive(Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Reopen {
    at: u64,
}

/// The window opened again for the person who pressed Restart, once: the setup ended it, and starts the agent alone. Nothing for any other update.
pub fn reopen_window(files: &Files, open: &dyn Fn() -> io::Result<()>) -> bool {
    let path = files.folder().join(REOPEN);
    let asked = read_private::<Reopen>(&path).is_some();
    let _ = fs::remove_file(&path);
    asked && open().is_ok()
}

/// This app's window, started apart from the agent, as the person would start it.
pub fn open_window() -> io::Result<()> {
    let program = std::env::current_exe()?;
    Command::new(program).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).creation_flags(DETACHED_PROCESS.0).spawn().map(|_| ())
}

/// The live judge of the kept files a rollback puts back: this app's program, at the version they were kept as.
pub fn judge() -> Judge<'static> {
    Judge { this_apps: &this_apps, version_of: &version_of }
}

/// Installs `staged` in place of the app in `installed`, with the runtime stopped: the storage copied, the app's own files kept, the record written so the
/// new agent knows it is on probation, and the setup started (`start`), which ends this agent. A press of Restart (`why`) leaves the window to open again.
#[expect(clippy::too_many_arguments, reason = "the Mac's install's own, and what a PC's adds: why it installs, and how its setup starts")]
pub fn install_staged(
    files: &Files,
    objects: &Path,
    staged: &Staged,
    installed: &Path,
    from: &str,
    why: Why,
    log: &dyn Sink,
    start: &dyn Fn(&Path) -> io::Result<()>,
) -> bool {
    let Some(staging) = staged.bundle.parent() else { return false };
    let (snapshot, previous) = (files.folder().join("snapshot"), staging.join(PREVIOUS));
    if self::snapshot(objects, &snapshot).is_err() {
        log.event("home.update.snapshot_failed", &[]);
        return false;
    }
    let undo = || {
        let _ = fs::remove_dir_all(&snapshot);
        let _ = fs::remove_dir_all(&previous);
        let _ = fs::remove_file(kept_record(&previous));
        let _ = fs::remove_file(files.folder().join(REOPEN));
    };
    if keep(installed, &previous, from).is_err() {
        undo();
        log.event("home.update.keep_failed", &[]);
        return false;
    }
    let mut record = files.record();
    record.pending = Some(Pending {
        from: String::from(from),
        to: staged.version.clone(),
        installed: installed.to_path_buf(),
        previous: previous.clone(),
        snapshot: snapshot.clone(),
        at: now_ms(),
        starts: 0,
        pressed: why == Why::Pressed,
    });
    // Written before the setup runs: an agent that finds it with the old version running finishes it as gone back.
    if files.put_record(&record).is_err() {
        undo();
        return false;
    }
    if why == Why::Pressed {
        let _ = write_private(&files.folder().join(REOPEN), &serde_json::to_vec(&Reopen { at: now_ms() }).unwrap_or_default());
    }
    if start(&staged.bundle).is_err() {
        record.pending = None;
        let _ = files.put_record(&record);
        undo();
        log.event("home.update.install_failed", &[]);
        return false;
    }
    log.event("home.update.installed", &[]);
    true
}

#[cfg(test)]
mod tests;
