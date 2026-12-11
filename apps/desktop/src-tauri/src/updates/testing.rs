//! What the update tests share: base64 as minisign and Tauri write it, a throwaway minisign key made in the test (Ed25519 through ring, which
//! the app already links for TLS), and a feed served from this machine over plain http, so the updater plugin's own checks run on files the
//! test made and signed; and on a Mac or a PC, a home as the window finds it beside the agent (`Home`). Nothing here is in the app.

use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::net::TcpListener;
#[cfg(any(target_os = "macos", target_os = "windows"))]
use std::process::Stdio;
use std::sync::{Arc, Mutex, PoisonError};

use ring::rand::{SecureRandom, SystemRandom};
use ring::signature::{Ed25519KeyPair, KeyPair};
use tauri::Url;

pub(crate) use super::base64_decode;
use super::{BASE64 as ALPHABET, InstallError, Ops, Phase, Source, Updates, feed};

/// Standard base64, padded.
pub fn base64_encode(bytes: &[u8]) -> String {
    let mut text = String::new();
    for chunk in bytes.chunks(3) {
        let joined = chunk.iter().enumerate().fold(0_u32, |joined, (at, byte)| joined | (u32::from(*byte) << (16 - 8 * at)));
        for at in 0..4 {
            if at <= chunk.len() {
                text.push(char::from(ALPHABET[usize::try_from((joined >> (18 - 6 * at)) & 63).unwrap_or_default()]));
            } else {
                text.push('=');
            }
        }
    }
    text
}

/// A minisign key made for one test and forgotten after it.
pub struct TestKey {
    pair: Ed25519KeyPair,
    id: [u8; 8],
}

impl TestKey {
    pub fn new() -> Self {
        let random = SystemRandom::new();
        let mut seed = [0_u8; 32];
        let mut id = [0_u8; 8];
        random.fill(&mut seed).expect("the system's random numbers");
        random.fill(&mut id).expect("the system's random numbers");
        Self { pair: Ed25519KeyPair::from_seed_unchecked(&seed).expect("a key from 32 random bytes"), id }
    }

    /// The public key as the updater takes it: base64 of the `.key.pub` file.
    pub fn public(&self) -> String {
        let mut line = b"Ed".to_vec();
        line.extend_from_slice(&self.id);
        line.extend_from_slice(self.pair.public_key().as_ref());
        base64_encode(format!("untrusted comment: minisign public key\n{}\n", base64_encode(&line)).as_bytes())
    }

    /// A signature of `data` as the feed carries it (base64 of the `.sig` file), its trusted comment naming `version` as `tauri signer sign
    /// --app-version` does.
    pub fn sign(&self, data: &[u8], version: &str) -> String {
        let signature = self.pair.sign(data);
        let mut line = b"Ed".to_vec();
        line.extend_from_slice(&self.id);
        line.extend_from_slice(signature.as_ref());
        let trusted = format!("timestamp:1700000000\tfile:Sylo_{version}_test\tversion:{version}");
        let mut global = signature.as_ref().to_vec();
        global.extend_from_slice(trusted.as_bytes());
        let global = self.pair.sign(&global);
        let file = format!(
            "untrusted comment: signature from tauri secret key\n{}\ntrusted comment: {trusted}\n{}\n",
            base64_encode(&line),
            base64_encode(global.as_ref())
        );
        base64_encode(file.as_bytes())
    }
}

/// Files served over http on this machine, by path, for as long as the test runs: the feed and the archives it names.
#[derive(Clone)]
pub struct Served {
    files: Arc<Mutex<HashMap<String, Vec<u8>>>>,
    /// `http://127.0.0.1:<port>`.
    pub origin: String,
}

impl Served {
    pub fn start() -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").expect("a port on this machine");
        let origin = format!("http://{}", listener.local_addr().expect("its address"));
        let files: Arc<Mutex<HashMap<String, Vec<u8>>>> = Arc::default();
        let serving = Arc::clone(&files);
        std::thread::spawn(move || {
            for stream in listener.incoming().flatten() {
                let mut reader = BufReader::new(stream);
                let mut first = String::new();
                if reader.read_line(&mut first).is_err() {
                    continue;
                }
                // The rest of the request's head, which nothing here reads.
                let mut line = String::new();
                while reader.read_line(&mut line).is_ok_and(|read| read > 2) {
                    line.clear();
                }
                let path = first.split_whitespace().nth(1).unwrap_or_default().to_owned();
                let body = serving.lock().unwrap_or_else(PoisonError::into_inner).get(&path).cloned();
                let mut stream = reader.into_inner();
                let head = match &body {
                    Some(body) => format!("HTTP/1.1 200 OK\r\ncontent-length: {}\r\nconnection: close\r\n\r\n", body.len()),
                    None => String::from("HTTP/1.1 404 Not Found\r\ncontent-length: 0\r\nconnection: close\r\n\r\n"),
                };
                let _ = stream.write_all(head.as_bytes());
                let _ = stream.write_all(body.as_deref().unwrap_or_default());
            }
        });
        Self { files, origin }
    }

    pub fn put(&self, path: &str, body: impl Into<Vec<u8>>) {
        self.files.lock().unwrap_or_else(PoisonError::into_inner).insert(String::from(path), body.into());
    }
}

/// An app's side that is never busy, does nothing it is asked, and is on no computer that hosts.
struct Still;

impl Ops for Still {
    fn busy(&self) -> bool {
        false
    }

    fn in_use(&self) -> bool {
        false
    }

    fn install(&self, _: &tauri_plugin_updater::Update, _: &[u8]) -> Result<(), InstallError> {
        Ok(())
    }

    fn restart(&self) {}

    fn install_on_quit(&self, _: &tauri_plugin_updater::Update, _: &[u8]) -> Result<(), InstallError> {
        Ok(())
    }

    fn restart_quietly(&self) {}

    fn idle(&self) -> std::time::Duration {
        std::time::Duration::ZERO
    }

    fn move_to_applications(&self) -> bool {
        false
    }

    fn agent_installs(&self) -> bool {
        false
    }
}

/// Updates that know of nothing newer and can read no feed: a check fails, and nothing is fetched.
pub fn idle() -> Arc<Updates> {
    let feed = Url::parse("https://link.example/download/desktop/latest.json").expect("a test feed");
    let source = Source { feed, updater: Box::new(|| None), package: None, vouch: |_| Ok(()), files: feed::release_file };
    Arc::new(Updates::new(source, Arc::new(Still)))
}

/// Updates of a `.deb` that knows a newer package, whose download page is `page`.
pub fn offering(version: &str, page: Url) -> Arc<Updates> {
    let updates = idle();
    updates.set(Phase::Available { version: String::from(version), page });
    updates
}

/// A home in a test's own folder, as the window finds it beside the agent (`host`): the device's record where the computer hosts, the agent's
/// `status.json` and its record.
#[cfg(any(target_os = "macos", target_os = "windows"))]
pub struct Home {
    _dir: crate::hands::testing::TempDir,
    pub places: crate::home::Places,
    files: crate::home::update::record::Files,
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
impl Home {
    /// A computer that hosts, where the agent has written nothing yet.
    pub fn hosting(name: &str) -> Self {
        let home = Self::hosted_once(name);
        std::fs::write(home.places.device(), b"{}").expect("the device's record");
        home
    }

    /// A computer that no longer hosts, with the agent's files left from when it did.
    pub fn hosted_once(name: &str) -> Self {
        let dir = crate::hands::testing::TempDir::new(name);
        let places = crate::home::Places::under(dir.path());
        let files = crate::home::update::record::Files::under(places.root());
        files.make().expect("the update folder");
        Self { _dir: dir, places, files }
    }

    /// The agent's `status.json`, as the process `pid` writes it: it updates the app, or `code` says why not.
    pub fn shown(&self, pid: u32, code: Option<crate::home::update::record::Code>) -> &Self {
        use crate::home::update::record::{Phase, Shown};
        self.files.show(&Shown { phase: Phase::Current, version: None, code, checks: 0, pid });
        self
    }

    /// The agent's own update from `from` to `to`, as its record holds one from before its setup or swap until its next start.
    pub fn pending(&self, from: &str, to: &str) -> &Self {
        use crate::home::update::record::{Pending, Record};
        let (root, folder) = (self.places.root(), self.files.folder());
        let pending = Pending {
            from: String::from(from),
            to: String::from(to),
            installed: root.join("app"),
            previous: folder.join("bundle").join("previous"),
            snapshot: folder.join("snapshot"),
            at: 1,
            starts: 0,
            pressed: false,
        };
        self.files.put_record(&Record { pending: Some(pending), ..Record::default() }).expect("the record");
        self
    }

    /// The agent's next start committed the update: nothing pending any more.
    pub fn committed(&self) -> &Self {
        self.files.put_record(&crate::home::update::record::Record::default()).expect("the record");
        self
    }

    /// The same, from Restart the person pressed: what a Mac's window follows at once, and what a PC's page reads as restarting.
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    pub fn pressed(&self, from: &str, to: &str) -> &Self {
        self.pending(from, to);
        let mut record = self.files.record();
        if let Some(pending) = record.pending.as_mut() {
            pending.pressed = true;
        }
        self.files.put_record(&record).expect("the record");
        self
    }
}

/// The number of a process that has ended, as the agent's has once its own update ended it. The child is kept: Windows gives a number out again
/// only once nothing holds its process.
#[cfg(any(target_os = "macos", target_os = "windows"))]
pub fn ended() -> (std::process::Child, u32) {
    #[cfg(windows)]
    let mut command = std::process::Command::new("cmd");
    #[cfg(windows)]
    command.args(["/C", "exit"]);
    #[cfg(target_os = "macos")]
    let mut command = std::process::Command::new("/usr/bin/true");
    let mut child = command.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn().expect("started");
    child.wait().expect("ended");
    let pid = child.id();
    (child, pid)
}

#[cfg(test)]
mod tests {
    use super::{base64_decode, base64_encode};

    #[test]
    fn base64_goes_both_ways() {
        for (bytes, text) in [(&b""[..], ""), (b"f", "Zg=="), (b"fo", "Zm8="), (b"foo", "Zm9v"), (b"foobar", "Zm9vYmFy")] {
            assert_eq!(base64_encode(bytes), text);
            assert_eq!(base64_decode(text).as_deref(), Some(bytes));
        }
        assert_eq!(base64_decode("Zm9v!"), None);
    }
}
