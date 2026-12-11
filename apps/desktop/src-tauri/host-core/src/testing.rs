//! What the tests share: folders of their own under the system's temporary folder, removed when a test ends, so no test reads or writes the
//! person's home folder, and a PC's disk held in memory (`FakeDisk`).

use std::collections::VecDeque;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use crate::pc_files::{Disk, Facts, Held, Identity, New, Open, Record, Replace, Unrecycled};
use crate::pc_paths;

static NEXT: AtomicU64 = AtomicU64::new(0);

/// A folder no other test or run uses, removed with everything in it when dropped.
pub struct TempDir {
    path: PathBuf,
}

impl TempDir {
    pub fn new(name: &str) -> Self {
        let path = std::env::temp_dir().join(format!("sylo-hands-{name}-{}-{}", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed)));
        // A folder left by an earlier run with the same process id would hold its files.
        let _ = fs::remove_dir_all(&path);
        fs::create_dir_all(&path).expect("a temporary folder");
        Self { path }
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    /// The folder's canonical path as text: on macOS the temporary folder is reached through a link. This and the two below serve the tests of
    /// `/`-separated paths, which run on Unix only.
    #[cfg(unix)]
    pub fn canonical(&self) -> String {
        fs::canonicalize(&self.path).expect("a canonical path").to_str().expect("a Unicode path").to_owned()
    }

    #[cfg(unix)]
    pub fn make_dir(&self, relative: &str) {
        fs::create_dir_all(self.path.join(relative)).expect("a folder");
    }

    #[cfg(unix)]
    pub fn write(&self, relative: &str, text: &str) {
        fs::write(self.path.join(relative), text).expect("a file");
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        // A test that ends, passes or panics, owns what it started: the runs of a harness over this folder and the disk images made in it.
        end_runs_under(&self.path);
        detach_images_under(&self.path);
        let _ = fs::remove_dir_all(&self.path);
    }
}

/// The folders at most `depth` below `root` that hold a `meta.json`, which is what a harness run leaves; links are not followed.
#[cfg(unix)]
fn run_folders(root: &Path, depth: u32, found: &mut Vec<PathBuf>) {
    if root.join("meta.json").is_file() {
        found.push(root.to_path_buf());
        return;
    }
    if depth == 0 {
        return;
    }
    let Ok(entries) = fs::read_dir(root) else { return };
    for entry in entries.filter_map(Result::ok) {
        if entry.file_type().is_ok_and(|kind| kind.is_dir()) {
            run_folders(&entry.path(), depth - 1, found);
        }
    }
}

/// Ends what a test started under `root` and left running. A run a harness started is its own process group, led by the wrapper shell, and a
/// fake program that reads its input never sees the end of it while its wrapper holds the pipe, so a test that does not stop its runs would
/// leave them behind for good: each live run's group goes, once its leader is seen to be that run's own wrapper. A program a test started
/// itself, from a script kept under `root`, is found by that path in its command line and ends with what it started.
#[cfg(unix)]
pub fn end_runs_under(root: &Path) {
    let kill = |target: &str| {
        let _ = std::process::Command::new("/bin/kill")
            .args(["-s", "KILL", "--", target])
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status();
    };
    let listed = |args: &[&str]| std::process::Command::new("/bin/ps").args(args).output().map(|out| String::from_utf8_lossy(&out.stdout).into_owned());
    let mut folders = Vec::new();
    run_folders(root, 4, &mut folders);
    for folder in &folders {
        let Some(pid) = fs::read_to_string(folder.join("meta.json"))
            .ok()
            .and_then(|text| serde_json::from_str::<serde_json::Value>(&text).ok())
            .and_then(|meta| meta["pid"].as_u64())
        else {
            continue;
        };
        let Some(id) = folder.file_name().and_then(|name| name.to_str()) else { continue };
        let ours = listed(&["-ww", "-o", "command=", "-p", &pid.to_string()]).is_ok_and(|text| text.contains("sylo-code") && text.contains(id));
        if ours {
            kill(&format!("-{pid}"));
        }
    }
    if folders.is_empty() && !root.join(".local/bin/claude").exists() {
        return;
    }
    let Ok(table) = listed(&["-axww", "-o", "pid=,ppid=,command="]) else { return };
    let here = format!("{}/", root.to_string_lossy());
    let me = std::process::id().to_string();
    let rows: Vec<(&str, &str, &str)> = table
        .lines()
        .filter_map(|line| {
            let mut words = line.trim_start().splitn(3, char::is_whitespace);
            Some((words.next()?, words.next()?.trim(), words.next()?.trim_start()))
        })
        .collect();
    for (pid, _, command) in &rows {
        if *pid != me && command.contains(&here) {
            for (child, parent, _) in &rows {
                if parent == pid {
                    kill(child);
                }
            }
            kill(pid);
        }
    }
}

#[cfg(not(unix))]
pub fn end_runs_under(_root: &Path) {}

/// The whole-disk devices of the images that `hdiutil info` lists as backed by a file under `root` (named as it is, or by its canonical path).
#[cfg(target_os = "macos")]
pub fn images_under(info: &str, root: &Path) -> Vec<String> {
    let mut roots = vec![root.to_string_lossy().into_owned()];
    if let Ok(real) = fs::canonicalize(root) {
        let real = real.to_string_lossy().into_owned();
        roots.push(real.strip_prefix("/private").map_or_else(|| real.clone(), str::to_owned));
        roots.push(real);
    }
    let mut devices = Vec::new();
    for image in info.split("================================================") {
        let backed = image.lines().any(|line| {
            line.split_once(':').is_some_and(|(key, value)| key.trim() == "image-path" && roots.iter().any(|root| value.trim().starts_with(root.as_str())))
        });
        if !backed {
            continue;
        }
        for device in image.lines().filter_map(|line| line.split_whitespace().next()).filter(|word| word.starts_with("/dev/disk")) {
            let digits = &device["/dev/disk".len()..];
            if !digits.is_empty() && digits.bytes().all(|byte| byte.is_ascii_digit()) {
                devices.push(device.to_owned());
            }
        }
    }
    devices
}

/// Detaches every disk image backed by a file under `root`, forced, so a test that fails half way, or whose folder goes before its image does,
/// leaves nothing attached with its file gone. Only a folder that holds a disk image costs the call to `hdiutil`.
#[cfg(target_os = "macos")]
pub fn detach_images_under(root: &Path) {
    fn holds_image(root: &Path, depth: u32) -> bool {
        let Ok(entries) = fs::read_dir(root) else { return false };
        entries.filter_map(Result::ok).any(|entry| {
            let path = entry.path();
            let kind = entry.file_type();
            if kind.as_ref().is_ok_and(|kind| kind.is_file()) {
                path.extension().is_some_and(|extension| extension == "dmg" || extension == "sparseimage")
            } else {
                depth > 0 && kind.is_ok_and(|kind| kind.is_dir()) && holds_image(&path, depth - 1)
            }
        })
    }
    if !holds_image(root, 3) {
        return;
    }
    let Ok(info) = std::process::Command::new("/usr/bin/hdiutil").arg("info").output() else { return };
    for device in images_under(&String::from_utf8_lossy(&info.stdout), root) {
        let _ = std::process::Command::new("/usr/bin/hdiutil")
            .args(["detach", "-force", "-quiet", &device])
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status();
    }
}

#[cfg(not(target_os = "macos"))]
pub fn detach_images_under(_root: &Path) {}

/// A made-up private key block for the masking and refusal tests: the markers of a PKCS8 key around a few made-up characters, with no key in
/// them. The markers are assembled here, from halves, so no source file holds a block that a secret scanner (tools/ci/gitleaks.sh) would take
/// for a real key; `after` follows the block, to show what comes after a masked key is kept.
pub fn fake_pem(after: &str) -> String {
    let begin = ["-----BEGIN PRI", "VATE KEY-----"].concat();
    let end = ["-----END PRI", "VATE KEY-----"].concat();
    format!("{begin}\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7\n{end}\n{after}")
}

/// A PC's disk held in memory, for the tests of the file ops' sequences (`pc_files`) on any system: folders, files and links (each link's target
/// as Windows reports it), short names, the hidden, system, away and read-only marks, files another program holds open, other volumes, what
/// the Recycle Bin would delete for good and folders whose files the system refuses to write; a change made just before a given open, create
/// or recycle; and a log of every place opened, every file read, every discard and what went to the bin. Names are matched ignoring case, as
/// the disk does, and a link before a path's last name is followed, as Win32 follows it. A place held open acts on the disk by the ids of its
/// nodes, as a handle acts on its file wherever that was moved since. It may be shared between threads, as a host's disk is.
/// As NTFS does, it moves no folder, nor sends one to the bin, while a handle on anything inside it is open, one of the caller's own too. It can
/// also refuse a folder's entries, as a listing that fails.
pub struct FakeDisk {
    state: Arc<FakeState>,
}

// What the disk holds, shared with each place held open on it.
struct FakeState {
    home: String,
    nodes: Mutex<Vec<FakeNode>>,
    next: Mutex<u128>,
    log: Mutex<FakeLog>,
    before: Mutex<Vec<((Open, String), FakeChange)>>,
    before_create: Mutex<Vec<(String, FakeChange)>>,
    before_recycle: Mutex<Vec<(String, FakeChange)>>,
    // Changes to make inside the next `read_at` on the node with the id.
    while_reading: Mutex<Vec<(u128, FakeChange)>>,
    refuse_writes: Mutex<Vec<String>>,
    refuse_listing: Mutex<Vec<String>>,
    // The node of each handle open now, once for each.
    handles: Mutex<Vec<u128>>,
}

// A change the fake disk makes just before an open, a create or a recycle.
type FakeChange = Box<dyn FnOnce(&FakeDisk) + Send>;

#[derive(Default)]
struct FakeLog {
    opened: Vec<(String, Open)>,
    read: Vec<String>,
    binned: Vec<String>,
    discarded: Vec<(String, bool)>,
}

#[derive(Clone)]
struct FakeNode {
    path: String,
    short: Option<String>,
    kind: FakeKind,
    hidden: bool,
    system: bool,
    away: bool,
    read_only: bool,
    // Another program holds it open without sharing its deletion.
    held: bool,
    // The Recycle Bin would delete it for good.
    unbinned: bool,
    // Another program holds it open without sharing reading: its data cannot be opened, its facts can.
    locked: bool,
    // How many names (hard links) it has.
    names: u32,
    // A link Windows reports as no folder, as a symbolic link made to a file is.
    to_file: bool,
    // When its contents last changed, in the fake's own ticks.
    written: u64,
    // `Held::create` made it.
    made: bool,
    volume: u64,
    id: u128,
}

#[derive(Clone)]
enum FakeKind {
    Folder,
    File(Arc<Vec<u8>>),
    Link(String),
}

/// A place the fake disk holds open: its facts and its place as the node is now, as a handle reads them, and its entries and bytes as they were
/// when it was opened.
#[derive(Debug)]
pub struct FakeHeld {
    path: String,
    facts: Facts,
    identity: Identity,
    target: Option<String>,
    records: Option<VecDeque<Record>>,
    bytes: Option<Arc<Vec<u8>>>,
    at: usize,
    // How it was opened; `None` for what `create` made, which this handle alone may write and discard.
    how: Option<Open>,
    // The node a create or a rename through it acts on, by its id: for a link held any way but for its facts, what the link led to when opened.
    through: Option<u128>,
    disk: FakeDisk,
}

impl std::fmt::Debug for FakeDisk {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.debug_struct("FakeDisk").field("home", &self.state.home).finish_non_exhaustive()
    }
}

impl FakeDisk {
    /// A disk with the drive `C:` and the folders down to `home`, a canonical path on it.
    pub fn new(home: &str) -> Self {
        let state = FakeState {
            home: home.to_owned(),
            nodes: Mutex::default(),
            next: Mutex::new(1),
            log: Mutex::default(),
            before: Mutex::default(),
            before_create: Mutex::default(),
            before_recycle: Mutex::default(),
            while_reading: Mutex::default(),
            refuse_writes: Mutex::default(),
            refuse_listing: Mutex::default(),
            handles: Mutex::default(),
        };
        let disk = Self { state: Arc::new(state) };
        disk.folder(home);
        disk
    }

    /// The canonical path of `path`: itself when it starts with `/`, else a path in the home.
    pub fn at(&self, path: &str) -> String {
        if path.starts_with('/') { path.to_owned() } else { format!("{}/{path}", self.state.home) }
    }

    /// Makes the folder at `path` and the folders it is in.
    pub fn folder(&self, path: &str) {
        let path = self.at(path);
        let mut made = String::new();
        for segment in path.split('/').skip(1) {
            made = format!("{made}/{segment}");
            if self.find(&made).is_none() {
                self.put(&made, FakeKind::Folder);
            }
        }
    }

    /// Puts a file holding `bytes` at `path`, a new file in the place of anything there.
    pub fn file(&self, path: &str, bytes: &[u8]) {
        self.put(&self.at(path), FakeKind::File(Arc::new(bytes.to_vec())));
    }

    /// Puts a link at `path` to `target`, as Windows would report the target, in the place of anything there.
    pub fn link(&self, path: &str, target: &str) {
        self.put(&self.at(path), FakeKind::Link(target.to_owned()));
    }

    /// Puts a link at `path` to `target`, as [`FakeDisk::link`] does, that its facts and its folder's listing give as no folder, as Windows gives
    /// a symbolic link made to a file.
    pub fn file_link(&self, path: &str, target: &str) {
        self.link(path, target);
        self.mark(path, |node| node.to_file = true);
    }

    /// Takes away what is at `path`, and everything in it.
    pub fn remove(&self, path: &str) {
        let path = fold(&self.at(path));
        lock(&self.state.nodes).retain(|node| !is_at_or_in(&fold(&node.path), &path));
    }

    /// Moves what is at `from`, and everything in it, to `to`: the same files and folders under another name.
    pub fn rename(&self, from: &str, to: &str) {
        let (from, to) = (fold(&self.at(from)), self.at(to));
        if let Some((parent, _)) = to.rsplit_once('/') {
            self.folder(parent);
        }
        for node in lock(&self.state.nodes).iter_mut() {
            let own = fold(&node.path);
            if is_at_or_in(&own, &from) {
                node.path = format!("{to}{}", node.path.get(from.len()..).unwrap_or_default());
            }
        }
    }

    pub fn hide(&self, path: &str) {
        self.mark(path, |node| node.hidden = true);
    }

    pub fn mark_system(&self, path: &str) {
        self.mark(path, |node| node.system = true);
    }

    /// Marks the file at `path` as one whose bytes are kept in the cloud and not on this disk.
    pub fn keep_away(&self, path: &str) {
        self.mark(path, |node| node.away = true);
    }

    pub fn mark_read_only(&self, path: &str) {
        self.mark(path, |node| node.read_only = true);
    }

    /// Gives the place at `path` a short name as well, by which it can be opened too.
    pub fn short_name(&self, path: &str, short: &str) {
        self.mark(path, |node| node.short = Some(short.to_owned()));
    }

    /// Has another program hold what is at `path` open without sharing its deletion, as an editor or a virus scan may: opening it to move it
    /// fails as a sharing violation, and so do moving, replacing and recycling it or a folder holding it. It is still opened and read.
    pub fn held_open(&self, path: &str) {
        self.mark(path, |node| node.held = true);
    }

    /// Gives the file at `path` a second name elsewhere, as a hard link does: its `names` is 2.
    pub fn hard_link(&self, path: &str) {
        self.mark(path, |node| node.names = 2);
    }

    /// Has another program hold the file at `path` open without sharing reading: opening it for `Open::Data` is a sharing violation, while
    /// `Open::Facts` still opens.
    pub fn lock_reading(&self, path: &str) {
        self.mark(path, |node| node.locked = true);
    }

    /// Replaces the bytes of the file at `path`, which keeps its identity, and changes its last-write time.
    pub fn rewrite(&self, path: &str, bytes: &[u8]) {
        self.mark(path, |node| {
            assert!(matches!(node.kind, FakeKind::File(_)), "a file on the fake disk");
            node.kind = FakeKind::File(Arc::new(bytes.to_vec()));
            node.written += 1;
        });
    }

    /// Changes the last-write time of the file at `path` and nothing else.
    pub fn touch(&self, path: &str) {
        self.mark(path, |node| node.written += 1);
    }

    /// Makes `change` inside the next `read_at` on a handle to the file at `path`, before that read copies anything.
    pub fn while_reading(&self, path: &str, change: impl FnOnce(&Self) + Send + 'static) {
        let id = self.find(&self.at(path)).expect("a place on the fake disk").id;
        lock(&self.state.while_reading).push((id, Box::new(change)));
    }

    /// Puts what is at `path`, everything in it and what is made in it later on a volume of its own, as a drive mounted in a folder is: their
    /// identities name that volume, and a rename between it and the rest crosses devices.
    pub fn other_volume(&self, path: &str) {
        let path = fold(&self.at(path));
        let mut nodes = lock(&self.state.nodes);
        assert!(nodes.iter().any(|node| fold(&node.path) == path), "a place on the fake disk");
        let volume = nodes.iter().map(|node| node.volume).max().unwrap_or(1) + 1;
        for node in nodes.iter_mut().filter(|node| is_at_or_in(&fold(&node.path), &path)) {
            node.volume = volume;
        }
    }

    /// Makes the Recycle Bin refuse what is at `path`, as one too large for it or on a drive whose bin is off: recycling it would delete it for
    /// good.
    pub fn bin_refuses(&self, path: &str) {
        self.mark(path, |node| node.unbinned = true);
    }

    /// Has the system refuse the bytes of a file in the folder at `path`, in any letter case, as a full disk or a folder it guards against
    /// ransomware does: `Held::write` there fails, and the file stays as it was.
    pub fn refuse_writes(&self, path: &str) {
        lock(&self.state.refuse_writes).push(fold(&self.at(path)));
    }

    /// Has the system refuse the entries of the folder at `path`, in any letter case, as a listing that fails: it still opens, and `Held::more`
    /// on it fails.
    pub fn refuse_listing(&self, path: &str) {
        lock(&self.state.refuse_listing).push(fold(&self.at(path)));
    }

    /// Makes `change` just before the next open of the text `path` as `how`.
    pub fn before(&self, how: Open, path: &str, change: impl FnOnce(&Self) + Send + 'static) {
        lock(&self.state.before).push(((how, self.at(path)), Box::new(change)));
    }

    /// Makes `change` just before the next create through a folder held open at `folder`, by where it was when it was opened, in any letter case.
    pub fn before_create(&self, folder: &str, change: impl FnOnce(&Self) + Send + 'static) {
        lock(&self.state.before_create).push((fold(&self.at(folder)), Box::new(change)));
    }

    /// Makes `change` just before the next recycle of the text `path`, in any letter case.
    pub fn before_recycle(&self, path: &str, change: impl FnOnce(&Self) + Send + 'static) {
        lock(&self.state.before_recycle).push((fold(&self.at(path)), Box::new(change)));
    }

    /// Every place opened so far, by the text it was asked for, and how.
    pub fn opened(&self) -> Vec<(String, Open)> {
        lock(&self.state.log).opened.clone()
    }

    /// Every file whose bytes were read so far, by the path it was opened by.
    pub fn read(&self) -> Vec<String> {
        lock(&self.state.log).read.clone()
    }

    pub fn forget_opened(&self) {
        lock(&self.state.log).opened.clear();
    }

    /// Every place that went to the Recycle Bin so far, by where it was.
    pub fn binned(&self) -> Vec<String> {
        lock(&self.state.log).binned.clone()
    }

    /// Every discard asked for so far, by where the item was, and whether it took the item away.
    pub fn discarded(&self) -> Vec<(String, bool)> {
        lock(&self.state.log).discarded.clone()
    }

    /// Where each item `create` made that is still on the disk is now.
    pub fn made(&self) -> Vec<String> {
        lock(&self.state.nodes).iter().filter(|node| node.made).map(|node| node.path.clone()).collect()
    }

    fn share(&self) -> Self {
        Self { state: Arc::clone(&self.state) }
    }

    fn put(&self, path: &str, kind: FakeKind) {
        if let Some((parent, _)) = path.rsplit_once('/').filter(|(parent, _)| !parent.is_empty()) {
            self.folder(parent);
        }
        self.remove(path);
        let volume = path.rsplit_once('/').and_then(|(parent, _)| self.find(parent)).map_or(1, |parent| parent.volume);
        self.push(path, kind, volume, false);
    }

    // A new node at `path`, nothing around it changed, and its id.
    fn push(&self, path: &str, kind: FakeKind, volume: u64, made: bool) -> u128 {
        let id = {
            let mut next = lock(&self.state.next);
            *next += 1;
            *next - 1
        };
        let node = FakeNode {
            path: path.to_owned(),
            short: None,
            kind,
            hidden: false,
            system: false,
            away: false,
            read_only: false,
            held: false,
            unbinned: false,
            locked: false,
            names: 1,
            to_file: false,
            written: 1,
            made,
            volume,
            id,
        };
        lock(&self.state.nodes).push(node);
        id
    }

    fn mark(&self, path: &str, change: impl FnOnce(&mut FakeNode)) {
        let path = fold(&self.at(path));
        let mut nodes = lock(&self.state.nodes);
        let node = nodes.iter_mut().find(|node| fold(&node.path) == path).expect("a place on the fake disk");
        change(node);
    }

    fn node(&self, id: u128) -> Option<FakeNode> {
        lock(&self.state.nodes).iter().find(|node| node.id == id).cloned()
    }

    fn change<R>(&self, id: u128, change: impl FnOnce(&mut FakeNode) -> R) -> Option<R> {
        lock(&self.state.nodes).iter_mut().find(|node| node.id == id).map(change)
    }

    // Gives the node at `from`, by the disk's names, and everything in it the place `to`. The disk gives the renamed one no short name of its old one.
    fn relocate(&self, from: &str, to: &str) {
        for node in lock(&self.state.nodes).iter_mut() {
            let Some(rest) = node.path.strip_prefix(from).filter(|rest| rest.is_empty() || rest.starts_with('/')) else { continue };
            if rest.is_empty() {
                node.short = None;
            }
            node.path = format!("{to}{rest}");
        }
    }

    // Whether another program holds what is at `path`, by the disk's names, or anything in it, open.
    fn holding(&self, path: &str) -> bool {
        lock(&self.state.nodes).iter().any(|node| node.held && is_at_or_in(&node.path, path))
    }

    // Whether a handle open now is on something inside what is at `path`, by the disk's names: a handle on the item itself doesn't count.
    fn open_inside(&self, path: &str) -> bool {
        let handles = lock(&self.state.handles).clone();
        lock(&self.state.nodes).iter().any(|node| handles.contains(&node.id) && node.path.strip_prefix(path).is_some_and(|rest| rest.starts_with('/')))
    }

    fn find(&self, path: &str) -> Option<FakeNode> {
        let path = fold(path);
        lock(&self.state.nodes).iter().find(|node| fold(&node.path) == path).cloned()
    }

    fn child(&self, folder: &str, name: &str) -> Option<FakeNode> {
        let name = fold(name);
        self.children(folder).into_iter().find(|node| fold(leaf(&node.path)) == name || node.short.as_deref().is_some_and(|short| fold(short) == name))
    }

    fn children(&self, folder: &str) -> Vec<FakeNode> {
        let mut children: Vec<FakeNode> =
            lock(&self.state.nodes).iter().filter(|node| node.path.rsplit_once('/').is_some_and(|(parent, _)| parent == folder)).cloned().collect();
        children.sort_by(|a, b| a.path.cmp(&b.path));
        children
    }

    // The node a path names, by the disk's names: each link before the last name followed, the last one followed only when `follow` says so.
    fn resolve(&self, path: &str, follow: bool, depth: usize) -> io::Result<FakeNode> {
        let missing = || io::Error::from(io::ErrorKind::NotFound);
        if depth > 63 {
            return Err(io::Error::other("too many links"));
        }
        let mut segments = path.split('/').skip(1);
        let drive = segments.next().ok_or_else(missing)?;
        let mut node = self.find(&format!("/{drive}")).ok_or_else(missing)?;
        let rest: Vec<&str> = segments.collect();
        for (at, name) in rest.iter().enumerate() {
            if !matches!(node.kind, FakeKind::Folder) {
                return Err(missing());
            }
            node = self.child(&node.path, name).ok_or_else(missing)?;
            if let FakeKind::Link(target) = &node.kind
                && (at + 1 < rest.len() || follow)
            {
                let target = pc_paths::of_target(target, &node.path).ok_or_else(missing)?;
                node = self.resolve(&target, true, depth + 1)?;
            }
        }
        Ok(node)
    }

    fn facts_of(node: &FakeNode) -> Facts {
        let (folder, link, size) = match &node.kind {
            FakeKind::Folder => (true, false, 0),
            FakeKind::File(bytes) => (false, false, bytes.len() as u64),
            FakeKind::Link(_) => (!node.to_file, true, 0),
        };
        Facts {
            folder,
            link,
            hidden: node.hidden,
            system: node.system,
            away: node.away,
            read_only: node.read_only,
            names: node.names,
            size,
            changed: Some(1_800_000_000),
            written: node.written,
        }
    }

    const fn identity_of(node: &FakeNode) -> Identity {
        Identity { volume: node.volume, file: node.id }
    }
}

impl Disk for FakeDisk {
    type Held = FakeHeld;

    fn open(&self, path: &str, how: Open) -> io::Result<FakeHeld> {
        for change in due(&self.state.before, &(how, path.to_owned())) {
            change(self);
        }
        lock(&self.state.log).opened.push((path.to_owned(), how));
        if !pc_paths::is_canonical(path) {
            return Err(io::Error::from(io::ErrorKind::InvalidInput));
        }
        let node = self.resolve(path, false, 0)?;
        if (how == Open::Move && node.held) || (how == Open::Data && node.locked) {
            return Err(sharing_violation());
        }
        // A link held any way but for its facts lists, reads, makes in and moves what it leads to, the worst a system could do, so only the
        // code's own checks keep it out.
        let through = if matches!(node.kind, FakeKind::Link(_)) && how != Open::Facts { self.resolve(path, true, 0).ok() } else { Some(node.clone()) };
        let records = through.as_ref().filter(|through| how == Open::Contents && matches!(through.kind, FakeKind::Folder)).map(|through| {
            let dots = [".", ".."].map(|name| Record {
                name: name.to_owned(),
                folder: true,
                link: false,
                hidden: false,
                system: false,
                away: false,
                size: 0,
                changed: None,
            });
            let listed = self.children(&through.path).into_iter().map(|child| {
                let facts = Self::facts_of(&child);
                let name = leaf(&child.path).to_owned();
                Record {
                    name,
                    folder: facts.folder,
                    link: facts.link,
                    hidden: facts.hidden,
                    system: facts.system,
                    away: facts.away,
                    size: facts.size,
                    changed: facts.changed,
                }
            });
            dots.into_iter().chain(listed).collect()
        });
        let bytes = match (through.as_ref().map(|through| &through.kind), how) {
            (Some(FakeKind::File(bytes)), Open::Data) => Some(Arc::clone(bytes)),
            _ => None,
        };
        let target = match &node.kind {
            FakeKind::Link(target) => Some(target.clone()),
            _ => None,
        };
        lock(&self.state.handles).push(node.id);
        Ok(FakeHeld {
            path: node.path.clone(),
            facts: Self::facts_of(&node),
            identity: Self::identity_of(&node),
            target,
            records,
            bytes,
            at: 0,
            how: Some(how),
            through: through.map(|through| through.id),
            disk: self.share(),
        })
    }

    // What the shell's delete with the bin does, as the host asks it: the item at the path, never a link in its last name followed, goes only
    // when it is the one judged and the bin would keep it; another program holding it or anything in it keeps it where it is.
    fn recycle(&self, path: &str, judged: Identity) -> Result<(), Unrecycled> {
        for change in due(&self.state.before_recycle, &fold(path)) {
            change(self);
        }
        if !pc_paths::is_canonical(path) {
            return Err(Unrecycled::Failed);
        }
        let node = self.resolve(path, false, 0).map_err(|_| Unrecycled::Failed)?;
        if Self::identity_of(&node) != judged || matches!(node.kind, FakeKind::Link(_)) {
            return Err(Unrecycled::Changed);
        }
        if self.holding(&node.path) || self.open_inside(&node.path) {
            return Err(Unrecycled::Failed);
        }
        if node.unbinned {
            return Err(Unrecycled::WouldDelete);
        }
        lock(&self.state.log).binned.push(node.path.clone());
        lock(&self.state.nodes).retain(|other| !is_at_or_in(&other.path, &node.path));
        Ok(())
    }
}

impl Held for FakeHeld {
    // As the file is now; one taken away since answers as it was when opened, as a handle on a deleted file does.
    fn facts(&self) -> io::Result<Facts> {
        Ok(self.disk.node(self.identity.file).map_or(self.facts, |node| FakeDisk::facts_of(&node)))
    }

    fn identity(&self) -> io::Result<Identity> {
        Ok(self.identity)
    }

    // Where the file is now, wherever it was moved since it was opened; one taken away since is nowhere.
    fn canonical(&self) -> io::Result<String> {
        self.disk.node(self.identity.file).map(|node| node.path).ok_or_else(|| io::Error::from(io::ErrorKind::NotFound))
    }

    fn leads_to(&self) -> io::Result<String> {
        self.target.clone().ok_or_else(|| io::Error::from(io::ErrorKind::InvalidInput))
    }

    // Two at a time, so a listing is read in more than one go.
    fn more(&mut self) -> io::Result<Option<Vec<Record>>> {
        let folder = self.disk.node(self.identity.file).map(|node| fold(&node.path));
        if folder.is_some_and(|folder| lock(&self.disk.state.refuse_listing).contains(&folder)) {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
        let records = self.records.as_mut().ok_or_else(|| io::Error::from(io::ErrorKind::PermissionDenied))?;
        let some: Vec<Record> = records.drain(..records.len().min(2)).collect();
        Ok((!some.is_empty()).then_some(some))
    }

    fn read(&mut self, into: &mut [u8]) -> io::Result<usize> {
        let bytes = self.bytes.as_ref().ok_or_else(|| io::Error::from(io::ErrorKind::PermissionDenied))?;
        if self.at == 0 {
            lock(&self.disk.state.log).read.push(self.path.clone());
        }
        let rest = bytes.get(self.at..).unwrap_or_default();
        let count = rest.len().min(into.len());
        into.get_mut(..count).unwrap_or_default().copy_from_slice(rest.get(..count).unwrap_or_default());
        self.at += count;
        Ok(count)
    }

    // The file's bytes as they are now, by its id, so a change made since the open shows; one taken away since reads as it was when opened.
    fn read_at(&mut self, offset: u64, into: &mut [u8]) -> io::Result<usize> {
        let opened = self.bytes.as_ref().ok_or_else(|| io::Error::from(io::ErrorKind::PermissionDenied))?;
        for change in due(&self.disk.state.while_reading, &self.identity.file) {
            change(&self.disk);
        }
        lock(&self.disk.state.log).read.push(self.path.clone());
        let now = self.disk.node(self.identity.file).and_then(|node| match node.kind {
            FakeKind::File(bytes) => Some(bytes),
            _ => None,
        });
        let bytes = now.as_ref().unwrap_or(opened);
        let rest = usize::try_from(offset).ok().and_then(|at| bytes.get(at..)).unwrap_or_default();
        let count = rest.len().min(into.len());
        into.get_mut(..count).unwrap_or_default().copy_from_slice(rest.get(..count).unwrap_or_default());
        Ok(count)
    }

    // In the folder the handle acts on now, by its id: one moved since it was opened still gets the new item.
    fn create(&self, name: &str, new: New) -> io::Result<Self> {
        for change in due(&self.disk.state.before_create, &fold(&self.path)) {
            change(&self.disk);
        }
        if self.how != Some(Open::Into) {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
        if !pc_paths::segment_ok(name) {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        let folder = self.through.and_then(|id| self.disk.node(id)).ok_or(io::ErrorKind::NotFound)?;
        if !matches!(folder.kind, FakeKind::Folder) {
            return Err(io::ErrorKind::NotADirectory.into());
        }
        if self.disk.child(&folder.path, name).is_some() {
            return Err(io::ErrorKind::AlreadyExists.into());
        }
        let path = format!("{}/{name}", folder.path);
        let kind = match new {
            New::File => FakeKind::File(Arc::default()),
            New::Folder => FakeKind::Folder,
        };
        let id = self.disk.push(&path, kind, folder.volume, true);
        let node = self.disk.node(id).ok_or(io::ErrorKind::NotFound)?;
        lock(&self.disk.state.handles).push(id);
        Ok(Self {
            path,
            facts: FakeDisk::facts_of(&node),
            identity: FakeDisk::identity_of(&node),
            target: None,
            records: None,
            bytes: None,
            at: 0,
            how: None,
            through: Some(id),
            disk: self.disk.share(),
        })
    }

    fn write(&mut self, bytes: &[u8]) -> io::Result<()> {
        if self.how.is_some() {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
        let folder = self.disk.node(self.identity.file).and_then(|node| node.path.rsplit_once('/').map(|(folder, _)| fold(folder)));
        if folder.is_some_and(|folder| lock(&self.disk.state.refuse_writes).contains(&folder)) {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
        let written = self.disk.change(self.identity.file, |node| {
            let file = matches!(node.kind, FakeKind::File(_));
            if file {
                node.kind = FakeKind::File(Arc::new(bytes.to_vec()));
                node.written += 1;
            }
            file
        });
        match written {
            Some(true) => Ok(()),
            Some(false) => Err(io::ErrorKind::IsADirectory.into()),
            None => Err(io::ErrorKind::NotFound.into()),
        }
    }

    // By the two nodes' ids. As NT does, a replace takes the place of a plain file only: a folder, a link or a file marked read-only is access denied.
    fn rename(&self, into: &Self, name: &str, replace: Replace) -> io::Result<()> {
        if !matches!(self.how, None | Some(Open::Move)) || into.how != Some(Open::Into) {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
        if !pc_paths::segment_ok(name) {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        let disk = &self.disk;
        let item = self.through.and_then(|id| disk.node(id)).ok_or(io::ErrorKind::NotFound)?;
        let folder = into.through.and_then(|id| disk.node(id)).ok_or(io::ErrorKind::NotFound)?;
        if !matches!(folder.kind, FakeKind::Folder) {
            return Err(io::ErrorKind::NotADirectory.into());
        }
        if is_at_or_in(&folder.path, &item.path) {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        if item.volume != folder.volume {
            return Err(io::ErrorKind::CrossesDevices.into());
        }
        if disk.holding(&item.path) {
            return Err(sharing_violation());
        }
        if disk.open_inside(&item.path) {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
        // A name the item itself has, in another letter case, is the item: the rename changes its case.
        if let Some(taken) = disk.child(&folder.path, name).filter(|taken| taken.id != item.id) {
            match replace {
                Replace::Never => return Err(io::ErrorKind::AlreadyExists.into()),
                Replace::File if !matches!(taken.kind, FakeKind::File(_)) || taken.read_only => return Err(io::ErrorKind::PermissionDenied.into()),
                Replace::File if taken.held => return Err(sharing_violation()),
                Replace::File => disk.remove(&taken.path),
            }
        }
        disk.relocate(&item.path, &format!("{}/{name}", folder.path));
        Ok(())
    }

    // Only through the handle `create` gave, and a folder only while it is empty, as NT deletes by a handle's disposition.
    fn discard(self) -> io::Result<()> {
        let node = self.disk.node(self.identity.file);
        let refused = match &node {
            _ if self.how.is_some() => Some(io::ErrorKind::PermissionDenied),
            None => Some(io::ErrorKind::NotFound),
            Some(node) if matches!(node.kind, FakeKind::Folder) && !self.disk.children(&node.path).is_empty() => Some(io::ErrorKind::DirectoryNotEmpty),
            Some(_) => None,
        };
        let at = node.map_or_else(|| self.path.clone(), |node| node.path);
        lock(&self.disk.state.log).discarded.push((at, refused.is_none()));
        if let Some(refused) = refused {
            return Err(refused.into());
        }
        lock(&self.disk.state.nodes).retain(|node| node.id != self.identity.file);
        Ok(())
    }
}

// Closed, as a handle is when it is dropped.
impl Drop for FakeHeld {
    fn drop(&mut self) {
        let mut handles = lock(&self.disk.state.handles);
        if let Some(at) = handles.iter().position(|id| *id == self.identity.file) {
            handles.swap_remove(at);
        }
    }
}

// The changes waiting under `key`, taken off the list, so each is made once.
fn due<K: PartialEq>(waiting: &Mutex<Vec<(K, FakeChange)>>, key: &K) -> Vec<FakeChange> {
    let mut waiting = lock(waiting);
    let (now, later): (Vec<_>, Vec<_>) = waiting.drain(..).partition(|(at, _)| at == key);
    *waiting = later;
    now.into_iter().map(|(_, change)| change).collect()
}

// What Windows answers a handle another program's share mode refuses, as the kind the standard library has for it on every system.
fn sharing_violation() -> io::Error {
    io::Error::new(io::ErrorKind::ResourceBusy, "a sharing violation")
}

// A test that panicked while it held one left what it changed whole: each change is made under one hold.
fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

fn leaf(path: &str) -> &str {
    path.rsplit_once('/').map_or(path, |(_, name)| name)
}

fn fold(text: &str) -> String {
    text.to_lowercase()
}

// Whether `path` is `place` or inside it, both written alike.
fn is_at_or_in(path: &str, place: &str) -> bool {
    path.strip_prefix(place).is_some_and(|rest| rest.is_empty() || rest.starts_with('/'))
}

#[cfg(test)]
mod tests {
    use std::io::ErrorKind;

    use super::*;

    const HOME: &str = "/C:/Users/ana";

    fn kind<T>(result: io::Result<T>) -> Result<(), ErrorKind> {
        result.map(|_| ()).map_err(|error| error.kind())
    }

    fn there(disk: &FakeDisk, path: &str) -> bool {
        disk.open(&disk.at(path), Open::Facts).is_ok()
    }

    fn bytes_at(disk: &FakeDisk, path: &str) -> Option<Vec<u8>> {
        let mut held = disk.open(&disk.at(path), Open::Data).ok()?;
        let mut bytes = vec![0_u8; 64];
        let read = held.read(&mut bytes).ok()?;
        bytes.truncate(read);
        Some(bytes)
    }

    fn identity(disk: &FakeDisk, path: &str) -> Identity {
        disk.open(&disk.at(path), Open::Facts).and_then(|held| held.identity()).expect("its identity")
    }

    fn read_at(held: &mut FakeHeld, offset: u64, length: usize) -> Vec<u8> {
        let mut into = vec![0_u8; length];
        let count = held.read_at(offset, &mut into).expect("a read");
        into.truncate(count);
        into
    }

    fn facts(disk: &FakeDisk, path: &str) -> Facts {
        disk.open(&disk.at(path), Open::Facts).and_then(|held| held.facts()).expect("its facts")
    }

    #[test]
    fn read_at_reads_from_any_offset_and_again_from_the_same_one() {
        let disk = FakeDisk::new(HOME);
        disk.file("a.bin", b"0123456789");
        let mut held = disk.open(&disk.at("a.bin"), Open::Data).expect("opened");
        assert_eq!(read_at(&mut held, 6, 3), b"678");
        assert_eq!(read_at(&mut held, 2, 4), b"2345", "an earlier part again");
        assert_eq!(read_at(&mut held, 6, 3), b"678", "the same offset again");
        assert_eq!(read_at(&mut held, 8, 9), b"89", "short at the end");
        assert!(read_at(&mut held, 10, 4).is_empty() && read_at(&mut held, 99, 4).is_empty(), "nothing past the end");
        let mut facts_only = disk.open(&disk.at("a.bin"), Open::Facts).expect("opened");
        assert_eq!(kind(facts_only.read_at(0, &mut [0_u8; 2])), Err(ErrorKind::PermissionDenied));
    }

    #[test]
    fn read_at_reads_the_file_as_it_is_now_and_a_removed_one_as_it_was_opened() {
        let disk = FakeDisk::new(HOME);
        disk.file("a.bin", b"0123456789");
        let mut held = disk.open(&disk.at("a.bin"), Open::Data).expect("opened");
        disk.rewrite("a.bin", b"abc");
        assert_eq!(read_at(&mut held, 0, 10), b"abc");
        disk.file("b.bin", b"xyz");
        let mut gone = disk.open(&disk.at("b.bin"), Open::Data).expect("opened");
        disk.remove("b.bin");
        assert_eq!(read_at(&mut gone, 1, 5), b"yz");
    }

    #[test]
    fn a_rewrite_keeps_the_identity_and_changes_the_size_and_the_written_time() {
        let disk = FakeDisk::new(HOME);
        disk.file("a.bin", b"0123456789");
        let (before, id) = (facts(&disk, "a.bin"), identity(&disk, "a.bin"));
        disk.rewrite("a.bin", b"abc");
        let after = facts(&disk, "a.bin");
        assert_eq!(identity(&disk, "a.bin"), id);
        assert_eq!((before.size, after.size), (10, 3));
        assert_ne!(before.written, after.written);
    }

    #[test]
    fn a_touch_changes_the_written_time_alone() {
        let disk = FakeDisk::new(HOME);
        disk.file("a.bin", b"0123456789");
        let (before, id) = (facts(&disk, "a.bin"), identity(&disk, "a.bin"));
        disk.touch("a.bin");
        let after = facts(&disk, "a.bin");
        assert_ne!(before.written, after.written);
        assert_eq!(Facts { written: before.written, ..after }, before, "nothing else");
        assert_eq!(identity(&disk, "a.bin"), id);
    }

    #[test]
    fn a_write_through_a_held_file_changes_the_written_time() {
        let disk = FakeDisk::new(HOME);
        let into = disk.open(HOME, Open::Into).expect("the folder");
        let mut made = into.create("a.txt", New::File).expect("made");
        let before = made.facts().expect("facts").written;
        made.write(b"hello").expect("written");
        assert_ne!(made.facts().expect("facts").written, before);
    }

    #[test]
    fn a_change_set_for_a_read_is_made_inside_it_before_the_copy_and_once() {
        let disk = FakeDisk::new(HOME);
        disk.file("a.bin", b"0123456789");
        let mut held = disk.open(&disk.at("a.bin"), Open::Data).expect("opened");
        disk.while_reading("a.bin", |disk| disk.rewrite("a.bin", b"abcdef"));
        assert_eq!(read_at(&mut held, 0, 4), b"abcd", "the copy is of the file as the change left it");
        disk.rewrite("a.bin", b"zzzzzz");
        assert_eq!(read_at(&mut held, 0, 4), b"zzzz", "made once");
    }

    #[test]
    fn a_file_locked_for_reading_opens_for_its_facts_and_not_for_its_data() {
        let disk = FakeDisk::new(HOME);
        disk.file("a.bin", b"0123456789");
        disk.lock_reading("a.bin");
        assert_eq!(kind(disk.open(&disk.at("a.bin"), Open::Data)), Err(ErrorKind::ResourceBusy));
        assert_eq!(kind(disk.open(&disk.at("a.bin"), Open::Facts)), Ok(()));
    }

    #[test]
    fn a_hard_link_gives_a_file_two_names() {
        let disk = FakeDisk::new(HOME);
        disk.file("a.bin", b"0123456789");
        assert_eq!(facts(&disk, "a.bin").names, 1);
        disk.hard_link("a.bin");
        assert_eq!(facts(&disk, "a.bin").names, 2);
    }

    // NT's create is relative to the folder's handle: the folder moved after it was opened, by a test or just before the create, still gets the item.
    #[test]
    fn a_create_lands_in_the_folder_the_handle_holds_wherever_it_was_moved() {
        let disk = FakeDisk::new(HOME);
        disk.folder("Sylo/Notes");
        let into = disk.open(&disk.at("Sylo/Notes"), Open::Into).expect("the folder, to make names in");
        disk.rename("Sylo/Notes", "Documents/Notes");
        let made = into.create("plan.txt", New::File).expect("made");
        assert_eq!(made.canonical().ok(), Some(disk.at("Documents/Notes/plan.txt")));
        assert!(made.facts().is_ok_and(|facts| !facts.folder && !facts.link && facts.size == 0));
        assert!(!there(&disk, "Sylo/Notes/plan.txt") && there(&disk, "Documents/Notes/plan.txt"));
        assert_eq!(disk.made(), [disk.at("Documents/Notes/plan.txt")]);
        disk.folder("Sylo/Drafts");
        let into = disk.open(&disk.at("Sylo/Drafts"), Open::Into).expect("the folder");
        disk.before_create("sylo/DRAFTS", |disk| disk.rename("Sylo/Drafts", "Documents/Drafts"));
        let folder = into.create("Old", New::Folder).expect("made");
        assert_eq!(folder.canonical().ok(), Some(disk.at("Documents/Drafts/Old")));
        assert!(folder.facts().is_ok_and(|facts| facts.folder && !facts.link));
        into.create("New", New::Folder).expect("made, the change made once");
        assert!(there(&disk, "Documents/Drafts/New") && !there(&disk, "Sylo/Drafts"));
    }

    #[test]
    fn a_create_takes_no_name_taken_in_any_case_or_as_a_short_name_nor_one_windows_would_read_another_way() {
        let disk = FakeDisk::new(HOME);
        disk.file("Sylo/Plan.txt", b"ours");
        disk.folder("Sylo/A folder with a long name");
        disk.short_name("Sylo/A folder with a long name", "AFOLDE~1");
        let into = disk.open(&disk.at("Sylo"), Open::Into).expect("the folder");
        for name in ["plan.TXT", "PLAN.txt", "afolde~1", "AFOLDE~1", "a FOLDER with a long name"] {
            assert_eq!(kind(into.create(name, New::File)), Err(ErrorKind::AlreadyExists), "{name}");
            assert_eq!(kind(into.create(name, New::Folder)), Err(ErrorKind::AlreadyExists), "{name}");
        }
        for name in ["a.", "a ", "nul.txt", r"a\b", "a/b", "a:b", "..", ""] {
            assert_eq!(kind(into.create(name, New::File)), Err(ErrorKind::InvalidInput), "{name:?}");
        }
        assert_eq!(bytes_at(&disk, "Sylo/Plan.txt").as_deref(), Some(&b"ours"[..]));
        assert_eq!(disk.made(), Vec::<String>::new());
    }

    // Only a folder held to make names in makes them; a link held so makes them where it leads, the worst a system could do, so only the code's
    // own checks keep it out.
    #[test]
    fn a_create_goes_only_through_a_folder_held_to_make_names_in() {
        let disk = FakeDisk::new(HOME);
        disk.file("Sylo/plan.txt", b"ours");
        for how in [Open::Facts, Open::Contents, Open::Data, Open::Move] {
            let other = disk.open(&disk.at("Sylo"), how).expect("the folder");
            assert_eq!(kind(other.create("x.txt", New::File)), Err(ErrorKind::PermissionDenied), "{how:?}");
        }
        let file = disk.open(&disk.at("Sylo/plan.txt"), Open::Into).expect("a file, opened as a folder may be");
        assert_eq!(kind(file.create("x.txt", New::File)), Err(ErrorKind::NotADirectory));
        disk.folder("Gone");
        let gone = disk.open(&disk.at("Gone"), Open::Into).expect("the folder");
        disk.remove("Gone");
        assert_eq!(kind(gone.create("x.txt", New::File)), Err(ErrorKind::NotFound));
        assert_eq!(disk.made(), Vec::<String>::new());
        disk.folder("AppData/Roaming");
        disk.link("Sylo/door", r"C:\Users\ana\AppData\Roaming");
        let door = disk.open(&disk.at("Sylo/door"), Open::Into).expect("the link");
        assert!(door.facts().is_ok_and(|facts| facts.link));
        door.create("x.txt", New::File).expect("made where it leads");
        assert_eq!(disk.made(), [disk.at("AppData/Roaming/x.txt")]);
    }

    #[test]
    fn a_write_sets_the_bytes_of_a_file_create_made_and_of_nothing_else() {
        let disk = FakeDisk::new(HOME);
        disk.file("Sylo/plan.txt", b"ours");
        let into = disk.open(&disk.at("Sylo"), Open::Into).expect("the folder");
        let mut made = into.create("new.txt", New::File).expect("made");
        made.write(b"eggs").expect("written");
        assert_eq!(bytes_at(&disk, "Sylo/new.txt").as_deref(), Some(&b"eggs"[..]));
        assert_eq!(made.facts().map(|facts| facts.size).ok(), Some(4));
        made.write(b"oat milk").expect("written again");
        assert_eq!(bytes_at(&disk, "Sylo/new.txt").as_deref(), Some(&b"oat milk"[..]), "set, not added to");
        for how in [Open::Facts, Open::Contents, Open::Data, Open::Into, Open::Move] {
            let mut other = disk.open(&disk.at("Sylo/plan.txt"), how).expect("opened");
            assert_eq!(kind(other.write(b"theirs")), Err(ErrorKind::PermissionDenied), "{how:?}");
        }
        assert_eq!(bytes_at(&disk, "Sylo/plan.txt").as_deref(), Some(&b"ours"[..]));
        let mut folder = into.create("Folder", New::Folder).expect("made");
        assert_eq!(kind(folder.write(b"x")), Err(ErrorKind::IsADirectory));
        disk.remove("Sylo/new.txt");
        assert_eq!(kind(made.write(b"x")), Err(ErrorKind::NotFound));
    }

    #[test]
    fn a_write_the_system_refuses_leaves_the_file_as_it_was_made() {
        let disk = FakeDisk::new(HOME);
        disk.folder("Sylo/Guarded");
        disk.refuse_writes("sylo/GUARDED");
        let mut made = disk.open(&disk.at("Sylo/Guarded"), Open::Into).expect("the folder").create("new.txt", New::File).expect("made");
        assert_eq!(kind(made.write(b"eggs")), Err(ErrorKind::PermissionDenied));
        assert_eq!(bytes_at(&disk, "Sylo/Guarded/new.txt").as_deref(), Some(&b""[..]));
        let mut beside = disk.open(&disk.at("Sylo"), Open::Into).expect("its folder").create("new.txt", New::File).expect("made");
        beside.write(b"eggs").expect("written outside it");
        assert_eq!(bytes_at(&disk, "Sylo/new.txt").as_deref(), Some(&b"eggs"[..]));
    }

    // NT's rename by handle: it replaces nothing unless told, and told, it replaces only a plain file, never a folder, a link or a file marked
    // read-only.
    #[test]
    fn a_rename_never_replaces_unless_told_and_then_only_a_plain_file() {
        let disk = FakeDisk::new(HOME);
        disk.file("Sylo/a.txt", b"new");
        disk.file("Sylo/b.txt", b"old");
        disk.file("Sylo/ro.txt", b"kept");
        disk.mark_read_only("Sylo/ro.txt");
        disk.folder("Sylo/Folder");
        disk.folder("Documents");
        disk.link("Sylo/link", r"C:\Users\ana\Documents");
        let open = |path: &str, how: Open| disk.open(&disk.at(path), how).expect("opened");
        let (item, into) = (open("Sylo/a.txt", Open::Move), open("Sylo", Open::Into));
        let moved = item.identity().expect("its identity");
        assert_eq!(kind(item.rename(&into, "B.TXT", Replace::Never)), Err(ErrorKind::AlreadyExists));
        for taken in ["folder", "ro.txt", "LINK"] {
            assert_eq!(kind(item.rename(&into, taken, Replace::Never)), Err(ErrorKind::AlreadyExists), "{taken}");
            assert_eq!(kind(item.rename(&into, taken, Replace::File)), Err(ErrorKind::PermissionDenied), "{taken}");
        }
        assert_eq!(bytes_at(&disk, "Sylo/b.txt").as_deref(), Some(&b"old"[..]), "nothing moved");
        assert_eq!(bytes_at(&disk, "Sylo/ro.txt").as_deref(), Some(&b"kept"[..]));
        assert!(there(&disk, "Sylo/a.txt") && there(&disk, "Sylo/Folder") && there(&disk, "Sylo/link") && there(&disk, "Documents"));
        item.rename(&into, "b.txt", Replace::File).expect("a plain file replaced");
        assert_eq!(identity(&disk, "Sylo/b.txt"), moved);
        assert_eq!(bytes_at(&disk, "Sylo/b.txt").as_deref(), Some(&b"new"[..]));
        assert!(!there(&disk, "Sylo/a.txt"));
        assert_eq!(item.canonical().ok(), Some(disk.at("Sylo/b.txt")), "the handle is the file where it is now");
        item.rename(&into, "c.txt", Replace::File).expect("a name not taken, told to replace");
        assert!(there(&disk, "Sylo/c.txt") && !there(&disk, "Sylo/b.txt"));
    }

    // By ids: the item and the folder are renamed as they are now, wherever they were moved since they were opened.
    #[test]
    fn a_rename_acts_on_the_item_and_folder_the_handles_hold_and_only_through_handles_held_for_it() {
        let disk = FakeDisk::new(HOME);
        disk.file("Sylo/c.txt", b"c");
        disk.folder("Documents");
        let open = |path: &str, how: Open| disk.open(&disk.at(path), how).expect("opened");
        let (item, into) = (open("Sylo/c.txt", Open::Move), open("Documents", Open::Into));
        disk.rename("Sylo/c.txt", "Sylo/Folder/c.txt");
        disk.rename("Documents", "Archive");
        item.rename(&into, "c.txt", Replace::Never).expect("renamed");
        assert!(there(&disk, "Archive/c.txt") && !there(&disk, "Sylo/Folder/c.txt"));
        assert_eq!(kind(open("Archive/c.txt", Open::Facts).rename(&into, "d.txt", Replace::Never)), Err(ErrorKind::PermissionDenied));
        assert_eq!(kind(open("Archive/c.txt", Open::Data).rename(&into, "d.txt", Replace::Never)), Err(ErrorKind::PermissionDenied));
        assert_eq!(kind(open("Archive/c.txt", Open::Move).rename(&open("Archive", Open::Contents), "d.txt", Replace::Never)), Err(ErrorKind::PermissionDenied));
        assert_eq!(kind(item.rename(&into, "d.", Replace::Never)), Err(ErrorKind::InvalidInput));
        assert_eq!(kind(item.rename(&open("Archive/c.txt", Open::Into), "d.txt", Replace::Never)), Err(ErrorKind::NotADirectory));
        // A folder never goes into itself, nor into a folder in it.
        disk.folder("Archive/Inner");
        let archive = open("Archive", Open::Move);
        for folder in ["Archive", "Archive/Inner"] {
            assert_eq!(kind(archive.rename(&open(folder, Open::Into), "Archive", Replace::Never)), Err(ErrorKind::InvalidInput), "{folder}");
        }
        // Only the letter case changed is the item itself, not a name taken; its short name went with its old name.
        disk.short_name("Archive/c.txt", "C~1.TXT");
        open("Archive/C~1.TXT", Open::Move).rename(&into, "C.TXT", Replace::Never).expect("renamed");
        assert_eq!(open("Archive/c.txt", Open::Facts).canonical().ok(), Some(disk.at("Archive/C.TXT")));
        assert!(!there(&disk, "Archive/C~1.TXT"));
        disk.remove("Archive/C.TXT");
        assert_eq!(kind(item.rename(&into, "e.txt", Replace::Never)), Err(ErrorKind::NotFound));
    }

    // NT deletes by a handle only what that handle may delete: here only what `create` gave, a file or a folder still empty. Each discard asked
    // for is recorded, with whether it took the item away.
    #[test]
    fn a_discard_takes_away_only_what_create_made_through_that_handle() {
        let disk = FakeDisk::new(HOME);
        disk.file("Sylo/plan.txt", b"ours");
        let into = disk.open(&disk.at("Sylo"), Open::Into).expect("the folder");
        into.create(".partial", New::File).expect("made").discard().expect("discarded");
        assert!(!there(&disk, "Sylo/.partial"));
        let every = [Open::Facts, Open::Contents, Open::Data, Open::Into, Open::Move];
        for how in every {
            assert_eq!(kind(disk.open(&disk.at("Sylo/plan.txt"), how).expect("opened").discard()), Err(ErrorKind::PermissionDenied), "{how:?}");
        }
        assert_eq!(bytes_at(&disk, "Sylo/plan.txt").as_deref(), Some(&b"ours"[..]));
        let kept = into.create("kept.txt", New::File).expect("made");
        assert_eq!(kind(disk.open(&disk.at("Sylo/kept.txt"), Open::Move).expect("opened").discard()), Err(ErrorKind::PermissionDenied), "not that handle");
        let folder = into.create("Folder", New::Folder).expect("made");
        disk.file("Sylo/Folder/inside.txt", b"x");
        assert_eq!(kind(folder.discard()), Err(ErrorKind::DirectoryNotEmpty));
        assert!(there(&disk, "Sylo/Folder/inside.txt"));
        disk.remove("Sylo/kept.txt");
        assert_eq!(kind(kept.discard()), Err(ErrorKind::NotFound));
        let plan = (disk.at("Sylo/plan.txt"), false);
        let (kept, folder) = ((disk.at("Sylo/kept.txt"), false), (disk.at("Sylo/Folder"), false));
        assert_eq!(disk.discarded(), [vec![(disk.at("Sylo/.partial"), true)], vec![plan; every.len()], vec![kept.clone(), folder, kept]].concat());
    }

    // Another program holding a file open without sharing its deletion keeps it from being moved, by its own handle or its folder's, replaced
    // or recycled; it is still opened and read.
    #[test]
    fn a_file_another_program_holds_open_is_read_but_never_moved() {
        let disk = FakeDisk::new(HOME);
        disk.file("Sylo/Notes/draft.txt", b"draft");
        disk.file("Sylo/old.txt", b"old");
        disk.held_open("Sylo/Notes/draft.txt");
        disk.held_open("Sylo/old.txt");
        let draft = disk.at("Sylo/Notes/draft.txt");
        assert_eq!(kind(disk.open(&draft, Open::Move)), Err(ErrorKind::ResourceBusy));
        assert_eq!(disk.opened().last(), Some(&(draft.clone(), Open::Move)), "asked for, and refused");
        for how in [Open::Facts, Open::Data, Open::Into] {
            assert!(disk.open(&draft, how).is_ok(), "{how:?}");
        }
        assert_eq!(bytes_at(&disk, "Sylo/Notes/draft.txt").as_deref(), Some(&b"draft"[..]));
        let into = disk.open(&disk.at("Sylo"), Open::Into).expect("the folder");
        let notes = disk.open(&disk.at("Sylo/Notes"), Open::Move).expect("its folder, which no one holds");
        assert_eq!(kind(notes.rename(&into, "Moved", Replace::Never)), Err(ErrorKind::ResourceBusy));
        let mut made = into.create("new.txt", New::File).expect("made");
        made.write(b"new").expect("written");
        assert_eq!(kind(made.rename(&into, "old.txt", Replace::File)), Err(ErrorKind::ResourceBusy));
        assert_eq!(disk.recycle(&draft, identity(&disk, "Sylo/Notes/draft.txt")), Err(Unrecycled::Failed));
        assert_eq!(disk.recycle(&disk.at("Sylo/Notes"), identity(&disk, "Sylo/Notes")), Err(Unrecycled::Failed));
        assert!(there(&disk, "Sylo/Notes/draft.txt") && there(&disk, "Sylo/new.txt"));
        assert_eq!(bytes_at(&disk, "Sylo/old.txt").as_deref(), Some(&b"old"[..]));
        assert_eq!(disk.binned(), Vec::<String>::new());
    }

    // NTFS moves no folder while a handle on anything inside it is open, the mover's own too, even one held for its entries alone; a handle on the
    // folder itself, or on its own folder, is no matter. Once that handle is closed, the folder goes.
    #[test]
    fn a_folder_with_a_handle_open_inside_it_is_neither_moved_nor_recycled() {
        let disk = FakeDisk::new(HOME);
        disk.folder("Sylo/Notes/Inner");
        disk.folder("Documents");
        let open = |path: &str, how: Open| disk.open(&disk.at(path), how).expect("opened");
        let (notes, documents, facts, sylo) =
            (open("Sylo/Notes", Open::Move), open("Documents", Open::Into), open("Sylo/Notes", Open::Facts), open("Sylo", Open::Contents));
        for how in [Open::Facts, Open::Contents] {
            let inner = open("Sylo/Notes/Inner", how);
            assert_eq!(kind(notes.rename(&documents, "Notes", Replace::Never)), Err(ErrorKind::PermissionDenied), "{how:?}");
            assert_eq!(disk.recycle(&disk.at("Sylo/Notes"), identity(&disk, "Sylo/Notes")), Err(Unrecycled::Failed), "{how:?}");
            drop(inner);
        }
        assert!(there(&disk, "Sylo/Notes/Inner") && disk.binned().is_empty());
        notes.rename(&documents, "Notes", Replace::Never).expect("moved, with nothing inside it held");
        assert!(there(&disk, "Documents/Notes/Inner") && facts.canonical().is_ok_and(|place| place == disk.at("Documents/Notes")));
        assert!(sylo.facts().is_ok_and(|facts| facts.folder), "its old folder, still held");
        disk.recycle(&disk.at("Documents/Notes"), identity(&disk, "Documents/Notes")).expect("to the bin");
        assert_eq!(disk.binned(), [disk.at("Documents/Notes")]);
    }

    #[test]
    fn a_folder_whose_entries_are_refused_opens_but_gives_none() {
        let disk = FakeDisk::new(HOME);
        disk.file("Sylo/Locked/a.txt", b"x");
        disk.refuse_listing("sylo/LOCKED");
        let mut locked = disk.open(&disk.at("Sylo/Locked"), Open::Contents).expect("opened");
        assert_eq!(kind(locked.more()), Err(ErrorKind::PermissionDenied));
        let mut sylo = disk.open(&disk.at("Sylo"), Open::Contents).expect("opened");
        assert!(sylo.more().is_ok_and(|records| records.is_some()), "its folder lists as before");
    }

    #[test]
    fn a_rename_onto_another_volume_crosses_devices_and_the_identities_say_which() {
        let disk = FakeDisk::new(HOME);
        disk.file("Sylo/a.txt", b"x");
        disk.folder("Sylo/Drive/Inside");
        disk.other_volume("Sylo/Drive");
        disk.file("Sylo/Drive/later.txt", b"y");
        let volume = |path: &str| identity(&disk, path).volume;
        assert_ne!(volume("Sylo/a.txt"), volume("Sylo/Drive"));
        assert_eq!(volume("Sylo/Drive"), volume("Sylo/Drive/Inside"));
        assert_eq!(volume("Sylo/Drive"), volume("Sylo/Drive/later.txt"), "made in it later");
        let into = |path: &str| disk.open(&disk.at(path), Open::Into).expect("the folder");
        let item = disk.open(&disk.at("Sylo/a.txt"), Open::Move).expect("the file");
        assert_eq!(kind(item.rename(&into("Sylo/Drive"), "a.txt", Replace::Never)), Err(ErrorKind::CrossesDevices));
        assert!(there(&disk, "Sylo/a.txt") && !there(&disk, "Sylo/Drive/a.txt"));
        let made = into("Sylo/Drive/Inside").create("new.txt", New::File).expect("made");
        assert_eq!(made.identity().map(|made| made.volume).ok(), Some(volume("Sylo/Drive")));
        let later = disk.open(&disk.at("Sylo/Drive/later.txt"), Open::Move).expect("the file");
        later.rename(&into("Sylo/Drive/Inside"), "later.txt", Replace::Never).expect("on one volume");
        assert!(there(&disk, "Sylo/Drive/Inside/later.txt"));
    }

    // The bin takes what is at the path only when it is the place judged and no link, never what it would delete for good, and its folder's
    // contents with it.
    #[test]
    fn the_bin_takes_only_the_judged_item_and_never_one_it_would_delete_for_good() {
        let disk = FakeDisk::new(HOME);
        disk.file("Sylo/Notes/a.txt", b"x");
        disk.file("Sylo/b.txt", b"ours");
        disk.file("Sylo/huge.bin", b"x");
        disk.folder("Documents");
        disk.link("Sylo/docs", r"C:\Users\ana\Documents");
        let notes = identity(&disk, "Sylo/Notes");
        assert_eq!(disk.recycle(&disk.at("Sylo/b.txt"), notes), Err(Unrecycled::Changed), "another file than the one judged");
        assert_eq!(disk.recycle(&disk.at("Sylo/docs"), identity(&disk, "Sylo/docs")), Err(Unrecycled::Changed), "a link");
        assert_eq!(disk.recycle(&disk.at("Sylo/none.txt"), notes), Err(Unrecycled::Failed));
        assert_eq!(disk.recycle("/C:/Users/ana/Sylo/", notes), Err(Unrecycled::Failed));
        disk.bin_refuses("Sylo/huge.bin");
        assert_eq!(disk.recycle(&disk.at("Sylo/huge.bin"), identity(&disk, "Sylo/huge.bin")), Err(Unrecycled::WouldDelete));
        assert!(there(&disk, "Sylo/b.txt") && there(&disk, "Sylo/docs") && there(&disk, "Documents") && there(&disk, "Sylo/huge.bin"));
        assert_eq!(disk.binned(), Vec::<String>::new());
        disk.recycle(&disk.at("sylo/NOTES"), notes).expect("to the bin");
        assert!(!there(&disk, "Sylo/Notes") && !there(&disk, "Sylo/Notes/a.txt"));
        assert_eq!(disk.binned(), [disk.at("Sylo/Notes")]);
        let judged = identity(&disk, "Sylo/b.txt");
        disk.before_recycle("sylo/B.txt", |disk| disk.file("Sylo/b.txt", b"theirs"));
        assert_eq!(disk.recycle(&disk.at("Sylo/b.txt"), judged), Err(Unrecycled::Changed), "swapped just before it went");
        assert_eq!(bytes_at(&disk, "Sylo/b.txt").as_deref(), Some(&b"theirs"[..]));
        disk.recycle(&disk.at("Sylo/b.txt"), identity(&disk, "Sylo/b.txt")).expect("to the bin, the change made once");
        assert_eq!(disk.binned(), [disk.at("Sylo/Notes"), disk.at("Sylo/b.txt")]);
    }

    // A handle reads its file's marks as they are now, read-only among them; one taken away answers as it was when opened, and is nowhere.
    #[test]
    fn a_handle_reads_the_marks_as_they_are_now_read_only_among_them() {
        let disk = FakeDisk::new(HOME);
        disk.file("Sylo/a.txt", b"x");
        let held = disk.open(&disk.at("Sylo/a.txt"), Open::Facts).expect("the file");
        assert!(held.facts().is_ok_and(|facts| !facts.read_only));
        disk.mark_read_only("Sylo/a.txt");
        assert!(held.facts().is_ok_and(|facts| facts.read_only));
        assert!(disk.open(&disk.at("Sylo/a.txt"), Open::Facts).and_then(|held| held.facts()).is_ok_and(|facts| facts.read_only && !facts.folder));
        disk.remove("Sylo/a.txt");
        assert!(held.facts().is_ok_and(|facts| !facts.read_only && facts.size == 1));
        assert_eq!(kind(held.canonical()), Err(ErrorKind::NotFound));
    }

    // An open to make names in or to move is logged and changed just before as any open; held to move, a link moves what it leads to, the worst a
    // system could do.
    #[test]
    fn opens_to_make_names_in_and_to_move_are_logged_and_changed_before_as_any_open() {
        let disk = FakeDisk::new(HOME);
        disk.file("Sylo/a.txt", b"x");
        disk.file("Projects/b.txt", b"x");
        disk.before(Open::Into, "Sylo", |disk| disk.rename("Sylo", "Moved"));
        assert_eq!(kind(disk.open(&disk.at("Sylo"), Open::Into)), Err(ErrorKind::NotFound));
        disk.before(Open::Move, "Moved/a.txt", |disk| disk.link("Moved/a.txt", r"C:\Users\ana\Projects\b.txt"));
        let item = disk.open(&disk.at("Moved/a.txt"), Open::Move).expect("the link put in its place");
        assert!(item.facts().is_ok_and(|facts| facts.link));
        assert_eq!(disk.opened(), [(disk.at("Sylo"), Open::Into), (disk.at("Moved/a.txt"), Open::Move)]);
        let into = disk.open(&disk.at("Moved"), Open::Into).expect("the folder");
        item.rename(&into, "c.txt", Replace::Never).expect("renamed");
        assert!(there(&disk, "Moved/c.txt") && !there(&disk, "Projects/b.txt") && there(&disk, "Moved/a.txt"));
    }

    // A test that attaches an image and ends, by passing, failing or being cut short, must not leave the image attached once its folder is gone.
    #[cfg(target_os = "macos")]
    #[test]
    fn a_folder_that_is_dropped_detaches_the_images_made_in_it() {
        // The system answers an image made or attached while another is under way as busy: the tests that do it take turns across every test run on the machine, by
        // the same lock file as the desktop app's own (`hands::disk_images_turn`). It goes with the process that holds it.
        let turn = std::fs::OpenOptions::new()
            .create(true)
            .truncate(false)
            .write(true)
            .open(std::env::temp_dir().join("sylo-desktop-test-disk-images.lock"))
            .expect("lock file");
        let waited = std::time::Instant::now();
        while let Err(error) = turn.try_lock() {
            assert!(
                matches!(error, std::fs::TryLockError::WouldBlock) && waited.elapsed() < std::time::Duration::from_secs(30 * 60),
                "no turn at the disk images: {error}"
            );
            std::thread::sleep(std::time::Duration::from_millis(250));
        }
        let dir = TempDir::new("image-guard");
        let name = dir.path().file_name().and_then(|name| name.to_str()).expect("a name").to_owned();
        let image = dir.path().join("guard.dmg");
        let made = std::process::Command::new("/usr/bin/hdiutil")
            .args(["create", "-quiet", "-size", "1m", "-fs", "HFS+", "-volname", "ImageGuard"])
            .arg(&image)
            .status();
        assert!(made.is_ok_and(|status| status.success()), "an image is made");
        let attached = std::process::Command::new("/usr/bin/hdiutil").args(["attach", "-quiet", "-nobrowse", "-noverify", "-noautoopen"]).arg(&image).status();
        assert!(attached.is_ok_and(|status| status.success()), "the image is attached");
        let listed = |name: &str| {
            let info = std::process::Command::new("/usr/bin/hdiutil").arg("info").output().expect("hdiutil info");
            String::from_utf8_lossy(&info.stdout).contains(name)
        };
        assert!(listed(&name), "attached before the folder goes");
        drop(dir);
        assert!(!listed(&name), "detached after");
    }
}
