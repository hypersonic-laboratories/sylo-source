//! The move's package end to end with a real keeper and crypto core and a fake backend: a fake runtime that writes its parts and file list through
//! the keeper as the real one does, holding no key, and keeps its blobs' files in the home's folder.

use std::sync::Mutex;
use std::sync::atomic::Ordering;

use serde_json::{Value, json};
use sylo_crypto_wasm::tape::Tape;

use super::{Outcome, Packages, Runtime, Unanswered, Upload, read, read_private};
use crate::hands::b64u;
use crate::home::bridge::{Call, Operation};
use crate::home::keeper::core::{self, Core, int, map};
use crate::home::keeper::tests::{Home, home};

fn sha256(bytes: &[u8]) -> [u8; 32] {
    ring::digest::digest(&ring::digest::SHA256, bytes).as_ref().try_into().expect("32 bytes")
}

/// The runtime as the agent sees it: its storage's parts and blobs, and a lie to tell when a test asks for one (`agent::leaving`'s tests too).
pub(crate) struct Fake<'a> {
    home: &'a Home,
    blobs: std::path::PathBuf,
    /// Each kept blob: its id and its envelope's bytes.
    kept: Mutex<Vec<(String, Vec<u8>)>>,
    lie: Mutex<bool>,
    pub(crate) stored: Mutex<Vec<Vec<u8>>>,
    made: Mutex<u64>,
    /// The count's file, which the fake reads once its parts are sent and before it answers, as the window would while it waits: what it read.
    watched: Mutex<Option<(std::path::PathBuf, Option<Upload>)>>,
}

impl<'a> Fake<'a> {
    pub(crate) fn new(home: &'a Home) -> Self {
        let blobs = home.dir.path().join("blobs");
        std::fs::create_dir_all(&blobs).expect("the blobs' folder");
        Self {
            home,
            blobs,
            kept: Mutex::new(Vec::new()),
            lie: Mutex::new(false),
            stored: Mutex::new(Vec::new()),
            made: Mutex::new(0),
            watched: Mutex::new(None),
        }
    }

    /// A blob written to the store, its file in the folder as the runtime writes one.
    pub(crate) fn keep(&self, id: &str, text: &str) {
        let folder = self.blobs.join(&id[..2]);
        std::fs::create_dir_all(&folder).expect("its folder");
        std::fs::write(folder.join(id), text.as_bytes()).expect("its file");
        self.kept.lock().expect("kept").push((String::from(id), text.as_bytes().to_vec()));
    }

    /// One blob through the keeper as the runtime sends one (home spec, rule 34): its status.
    fn send(&self, id: &str, body: &[u8]) -> u16 {
        let now = self.home.clock.load(Ordering::SeqCst);
        let mut nonce = [0_u8; 16];
        crate::home::keeper::fill_random(&mut nonce).expect("a nonce");
        let headers = vec![
            (String::from("sylo-account"), b64u::encode(&self.home.hosted.account)),
            (String::from("sylo-time"), now.to_string()),
            (String::from("sylo-nonce"), b64u::encode(&nonce)),
        ];
        let target = format!("/backend/v1/blobs/{id}");
        self.home.keeper.answer(Operation::Backend, &Call { method: "PUT", target: &target, headers: &headers, body }).status
    }
}

impl Fake<'_> {
    /// While the runtime still writes, the agent's count of its sent parts reaches the file within a few seconds: the window's read of it then.
    fn watch(&self, parts: u64) {
        let mut watched = self.watched.lock().expect("watched");
        let Some((path, seen)) = watched.as_mut() else { return };
        let until = std::time::Instant::now() + std::time::Duration::from_secs(5);
        while std::time::Instant::now() < until {
            *seen = read_private::<Upload>(path);
            if seen.as_ref().is_some_and(|upload| upload.parts == parts) {
                return;
            }
            std::thread::sleep(std::time::Duration::from_millis(50));
        }
    }
}

impl Runtime for Fake<'_> {
    fn package_move(&self, account: &str, _statement: &[u8; 32]) -> Result<(u16, Vec<u8>), Unanswered> {
        assert_eq!(account, b64u::encode(&self.home.hosted.account));
        let made = {
            let mut made = self.made.lock().expect("made");
            *made += 1;
            *made
        };
        let mut package = [0_u8; 16];
        crate::home::keeper::fill_random(&mut package).expect("an id");
        let pkg = b64u::encode(&package);
        // Stand-ins for sealed parts: the agent never opens one, it lists what its keeper sent.
        let parts: Vec<Vec<u8>> = (0..2).map(|i| format!("sealed part {i} of package {made}").into_bytes()).collect();
        for (i, part) in parts.iter().enumerate() {
            match self.send(&format!("pkg-{pkg}-{i}"), part) {
                200 => {}
                403 => return Ok((507, json!({ "error": "quota_exceeded" }).to_string().into_bytes())),
                _ => return Ok((503, json!({ "error": "unavailable" }).to_string().into_bytes())),
            }
        }
        self.watch(parts.len() as u64);
        let kept = self.kept.lock().expect("kept").clone();
        let mut draft = json!({
            "package": pkg,
            "storage": 2,
            "bundle": b64u::encode(&self.home.hosted.pin.1),
            "parts": parts.iter().map(|part| {
                let hash = if *self.lie.lock().expect("lie") { [9; 32] } else { sha256(part) };
                json!({ "size": part.len(), "hash": b64u::encode(&hash) })
            }).collect::<Vec<_>>(),
        });
        if !kept.is_empty() {
            let core = Core::open("local").expect("a core");
            let files = kept.iter().map(|(_, bytes)| map(vec![("hash", Tape::bytes(&sha256(bytes))), ("size", int(bytes.len() as u64))])).collect();
            let list = core.call("package.file_list", vec![("files", Tape::Array(files))]).expect("a list");
            let bytes = core::bytes(&list, "bytes").expect("its bytes");
            if self.send(&format!("pkg-{pkg}-f"), &bytes) != 200 {
                return Ok((507, json!({ "error": "quota_exceeded" }).to_string().into_bytes()));
            }
            draft["files"] = json!({
                "count": core::uint(&list, "count").expect("count"),
                "size": core::uint(&list, "size").expect("size"),
                "hash": b64u::encode(&core::bytes(&list, "hash").expect("hash")),
            });
            draft["blobs"] =
                Value::from(kept.iter().map(|(id, bytes)| json!({ "id": id, "hash": b64u::encode(&sha256(bytes)), "size": bytes.len() })).collect::<Vec<_>>());
        }
        Ok((200, draft.to_string().into_bytes()))
    }

    fn stored(&self, _: &str, manifest: &[u8]) -> Result<u16, Unanswered> {
        self.stored.lock().expect("stored").push(manifest.to_vec());
        Ok(200)
    }
}

fn packages<'a>(home: &'a Home, runtime: &'a Fake<'_>) -> Packages<'a> {
    Packages {
        host: &home.keeper,
        runtime,
        blobs: runtime.blobs.clone(),
        record: home.dir.path().join(super::FILE),
        upload: Some(home.dir.path().join(UPLOAD_FILE)),
        log: home.log.as_ref(),
    }
}

/// Where the tests' packages keep their count.
const UPLOAD_FILE: &str = "upload.json";

fn ids(home: &Home, prefix: &str) -> Vec<String> {
    home.backend.package_ids().into_iter().filter(|id| id.starts_with(prefix)).collect()
}

fn manifests(home: &Home) -> Vec<String> {
    ids(home, "pkg-").into_iter().filter(|id| id.ends_with("-m")).collect()
}

fn later(home: &Home, ms: u64) -> u64 {
    home.clock.fetch_add(ms, Ordering::SeqCst) + ms
}

fn puts_of(home: &Home, id: &str) -> usize {
    home.backend.sent.lock().expect("sent").iter().filter(|asked| asked.method == "PUT" && asked.url.ends_with(&format!("/v1/blobs/{id}"))).count()
}

/// The statement a move's package is made under, as far as anything here reads it.
const STATEMENT: [u8; 32] = [7; 32];

/// The manifest checks with no key against the account's chain: signed by the home device's background key, a move's under `STATEMENT` (rule 283).
fn checked(home: &Home, manifest: &[u8]) -> Tape {
    let core = Core::open("local").expect("a core");
    let opened = core.call("chain.open", vec![("heads", core::byte_list(&home.heads)), ("pinned", Tape::Null)]).expect("the chain");
    let chain = core::member(&opened, "handle").cloned().expect("a chain");
    core.call(
        "home_manifest.check",
        vec![("chain", chain), ("manifest", Tape::bytes(manifest)), ("signer", Tape::Null), ("purpose", Tape::text("move")), ("move", Tape::bytes(&STATEMENT))],
    )
    .expect("a home's move manifest")
}

#[test]
fn a_moves_package_is_made_holding_no_key_its_files_uploaded_once_and_none_deleted_for_it() {
    let home = home("package-move");
    let runtime = Fake::new(&home);
    runtime.keep("photo-1", "a sealed photo");
    runtime.keep("voice-2", "a sealed voice note");
    let packages = packages(&home, &runtime);
    assert!(matches!(packages.package_move(home.clock.load(Ordering::SeqCst), &STATEMENT), Outcome::Stored { .. }));
    let first = runtime.stored.lock().expect("stored")[0].clone();
    assert_eq!(core::uint(&checked(&home, &first), "seq").expect("seq"), 1);
    assert_eq!(manifests(&home).len(), 1);
    assert_eq!(ids(&home, "pkf-").len(), 2, "each kept blob's file");
    assert_eq!(core::open_now(), 0, "every instance of the core the agent opened is ended");
    // A second move's package (a stay, then a leave again): newer than the first, and a file the backend holds isn't uploaded again.
    runtime.keep("scan-3", "a sealed scan");
    assert!(matches!(packages.package_move(later(&home, 60_000), &STATEMENT), Outcome::Stored { .. }));
    let photo = format!("pkf-{}", b64u::encode(&sha256(b"a sealed photo")));
    assert_eq!(puts_of(&home, &photo), 1);
    assert_eq!(manifests(&home).len(), 2, "nothing deleted for it: a stay deletes its own");
    let second = runtime.stored.lock().expect("stored")[1].clone();
    assert_eq!(core::uint(&checked(&home, &second), "seq").expect("seq"), 2);
    assert_eq!(read(&home.dir.path().join(super::FILE)).seq, 2);
    assert!(home.log.has("home.backup.move_stored"));
}

#[test]
fn an_upload_cut_short_fails_and_the_next_try_sends_only_the_files_the_backend_lacks() {
    let home = home("package-retry");
    let runtime = Fake::new(&home);
    runtime.keep("photo-1", "a sealed photo");
    runtime.keep("scan-2", "a sealed scan, large on a slow link");
    // Files go up in the order the runtime lists its blobs: the photo, then the scan, which is cut short.
    let first = format!("pkf-{}", b64u::encode(&sha256(b"a sealed photo")));
    let second = format!("pkf-{}", b64u::encode(&sha256(b"a sealed scan, large on a slow link")));
    *home.backend.fail_put_once.lock().expect("fail") = Some(second.clone());
    let packages = packages(&home, &runtime);
    assert!(matches!(packages.package_move(home.clock.load(Ordering::SeqCst), &STATEMENT), Outcome::Failed(10)));
    assert!(manifests(&home).is_empty());
    assert!(matches!(packages.package_move(later(&home, 2_000), &STATEMENT), Outcome::Stored { .. }));
    assert_eq!(puts_of(&home, &first), 1, "a file the backend holds isn't sent again");
    assert_eq!(puts_of(&home, &second), 2);
    // Each upload of a package's blob is given time for its size; the listing keeps the usual time.
    let sent = home.backend.sent.lock().expect("sent").clone();
    for asked in &sent {
        let target = asked.url.trim_start_matches("http://127.0.0.1:1");
        assert_eq!(asked.timeout, crate::home::keeper::net::timeout_of(&asked.method, target, asked.body.len()), "{target}");
    }
    let file = sent.iter().find(|asked| asked.url.ends_with(&first)).expect("the file's upload");
    assert_eq!(file.timeout, crate::home::keeper::net::upload_timeout(file.body.len()));
    assert!(sent.iter().any(|asked| asked.url.contains("/v1/packages") && asked.timeout == crate::home::keeper::net::TIMEOUT));
}

#[test]
fn the_manifest_lists_what_the_keeper_sent_and_nothing_the_runtime_merely_says() {
    let home = home("package-lie");
    let runtime = Fake::new(&home);
    *runtime.lie.lock().expect("lie") = true;
    let packages = packages(&home, &runtime);
    assert_eq!(packages.package_move(home.clock.load(Ordering::SeqCst), &STATEMENT), Outcome::Failed(5));
    assert!(manifests(&home).is_empty(), "nothing signed");
}

#[test]
fn at_the_plans_storage_it_says_full_and_leaves_nothing_of_the_refused_package() {
    let home = home("package-full");
    let runtime = Fake::new(&home);
    runtime.keep("photo-1", "a sealed photo");
    let packages = packages(&home, &runtime);
    assert!(matches!(packages.package_move(home.clock.load(Ordering::SeqCst), &STATEMENT), Outcome::Stored { .. }));
    let kept = home.backend.package_ids();
    let used: u64 = home.backend.packages.lock().expect("packages").values().map(|(bytes, _)| bytes.len() as u64).sum();
    *home.backend.quota.lock().expect("quota") = Some(used + 40);
    runtime.keep("scan-2", "a sealed scan, larger than the room left for it");
    assert_eq!(packages.package_move(later(&home, 60_000), &STATEMENT), Outcome::Full);
    assert_eq!(home.backend.package_ids(), kept, "the whole package before it is kept, and nothing of the refused one is left");
    assert!(home.log.has("home.backup.move_full"));
}

/// A Mac that kept backups under an earlier build has a record of them: it reads as the count of manifests it signed, so the next package is newer
/// than every one before it, and the record keeps that count alone from then on.
#[test]
fn an_earlier_builds_record_of_backups_reads_as_its_count_alone() {
    let home = home("package-old-record");
    let runtime = Fake::new(&home);
    let path = home.dir.path().join(super::FILE);
    let old = json!({ "phase": "on", "last_at": 1_700_000_000_000_u64, "tried_at": 1_700_000_000_000_u64, "last_bytes": 4096, "seq": 7, "owed": false });
    super::write_private(&path, old.to_string().as_bytes()).expect("written");
    assert_eq!(read(&path).seq, 7);
    assert!(matches!(packages(&home, &runtime).package_move(home.clock.load(Ordering::SeqCst), &STATEMENT), Outcome::Stored { .. }));
    let manifest = runtime.stored.lock().expect("stored")[0].clone();
    assert_eq!(core::uint(&checked(&home, &manifest), "seq").expect("seq"), 8);
    let written: Value = serde_json::from_slice(&std::fs::read(&path).expect("the record")).expect("JSON");
    assert_eq!(written, json!({ "seq": 8 }));
}

#[test]
fn the_moves_package_counts_what_it_sent_for_the_window_as_it_goes() {
    let home = home("package-upload");
    let runtime = Fake::new(&home);
    runtime.keep("photo-1", "a sealed photo");
    runtime.keep("voice-2", "a sealed voice note");
    let path = home.dir.path().join(UPLOAD_FILE);
    *runtime.watched.lock().expect("watched") = Some((path.clone(), None));
    let packages = packages(&home, &runtime);
    assert!(matches!(packages.package_move(home.clock.load(Ordering::SeqCst), &STATEMENT), Outcome::Stored { .. }));
    let parts: u64 = (0..2).map(|i| format!("sealed part {i} of package 1").len() as u64).sum();
    // While the runtime still wrote: its two parts, read from the keeper, before anyone knew how much there was.
    let seen = runtime.watched.lock().expect("watched").as_ref().and_then(|(_, seen)| seen.clone()).expect("a count while it wrote");
    assert_eq!((seen.parts, seen.files, seen.of, seen.size), (2, 0, None, None));
    assert_eq!(seen.sent, parts, "the parts' bytes; the file list's came after");
    assert_eq!(seen.statement, b64u::encode(&STATEMENT));
    // Once sent: both files of both, every byte of all there was to send.
    let done = read_private::<Upload>(&path).expect("the count");
    assert_eq!((done.parts, done.files, done.of), (2, 2, Some(2)));
    assert_eq!(Some(done.sent), done.size);
    let files = (b"a sealed photo".len() + b"a sealed voice note".len()) as u64;
    assert!(done.sent > parts + files, "with the file list's bytes");
    assert!(home.log.has("home.backup.move_to_send"), "what there is to send, counted in the agent's log");
    // The next leave's package counts only the file the backend lacks.
    runtime.keep("scan-3", "a sealed scan");
    *runtime.watched.lock().expect("watched") = None;
    assert!(matches!(packages.package_move(later(&home, 60_000), &STATEMENT), Outcome::Stored { .. }));
    let next = read_private::<Upload>(&path).expect("the count");
    assert_eq!((next.files, next.of), (1, Some(1)));
}

#[test]
fn the_count_says_nothing_of_the_person_and_an_upload_cut_short_leaves_it_where_it_stopped() {
    let home = home("package-upload-short");
    let runtime = Fake::new(&home);
    runtime.keep("photo-1", "a sealed photo");
    runtime.keep("scan-2", "a sealed scan, large on a slow link");
    let second = format!("pkf-{}", b64u::encode(&sha256(b"a sealed scan, large on a slow link")));
    *home.backend.fail_put_once.lock().expect("fail") = Some(second);
    let packages = packages(&home, &runtime);
    assert!(matches!(packages.package_move(home.clock.load(Ordering::SeqCst), &STATEMENT), Outcome::Failed(10)));
    let path = home.dir.path().join(UPLOAD_FILE);
    let stopped = read_private::<Upload>(&path).expect("the count");
    assert_eq!((stopped.files, stopped.of), (1, Some(2)), "one file of two, where it stopped");
    let text = String::from_utf8(std::fs::read(&path).expect("the file")).expect("text");
    let members: Value = serde_json::from_str(&text).expect("JSON");
    for name in members.as_object().expect("an object").keys() {
        assert!(["statement", "parts", "files", "of", "sent", "size"].contains(&name.as_str()), "only counts and the statement's id: {name}");
    }
    for word in ["photo", "scan", "sealed", "photo-1", "scan-2"] {
        assert!(!text.contains(word), "{word}");
    }
}
