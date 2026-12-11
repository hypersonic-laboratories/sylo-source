//! Windows' side of the bridge: a port of 127.0.0.1 the system picks, bound before the runtime starts and held for as long as the agent runs, with
//! `SO_EXCLUSIVEADDRUSE` so that no other program can bind that address and take the runtime's calls (`loopback::exclusive`).
//!
//! **Who:** for each connection the owner of its other end is read from the TCP table, by its exact four numbers, and only the runtime's process the
//! supervisor started is answered; anything else is closed unread, and so is a connection the table has no row for. The number can't have gone to another
//! process since, because the supervisor holds the process's handle until it has cleared `runtime`. A process of another user is refused the same way,
//! since it can't be the runtime, which is why there is no check of the user here as there is on a Mac.
//!
//! A row is there before `accept` can answer: a connect's own socket is in the table from its first SYN, and `accept` only answers once its last ACK came
//! back, so the row is established by then. It goes only when that program has closed it, in which case the caller isn't there to answer.

use std::io;
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicUsize, Ordering};
use std::time::Duration;

use super::super::logs::Sink;
use super::super::loopback;
use super::{Answerer, Connection, Refused, answer};

/// How often, in milliseconds, the bridge looks at `leaving` when nothing connects.
const LOOK_EVERY_MS: i32 = 1000;

/// The owner of `stream`'s other end, as the system says.
pub fn peer_of(stream: &TcpStream) -> Option<u32> {
    let (SocketAddr::V4(near), SocketAddr::V4(far)) = (stream.local_addr().ok()?, stream.peer_addr().ok()?) else { return None };
    loopback::owner(far, near)
}

/// Whether `peer` is taken: the runtime (`runtime`, 0 while none runs).
pub fn admits(peer: Option<u32>, runtime: u32) -> Result<(), Refused> {
    let peer = peer.ok_or(Refused::Unknown)?;
    if runtime == 0 || peer != runtime {
        return Err(Refused::Pid);
    }
    Ok(())
}

/// The bridge's port, bound.
pub struct Bridge {
    listener: TcpListener,
    port: u16,
    peer: fn(&TcpStream) -> Option<u32>,
    /// The longest one call of the person's own model may take.
    total: Duration,
}

impl Bridge {
    /// Binds a port of the system's choosing, which `port` says, for the runtime's command line.
    pub fn bind() -> io::Result<Self> {
        Self::bind_with(peer_of)
    }

    fn bind_with(peer: fn(&TcpStream) -> Option<u32>) -> io::Result<Self> {
        let listener = loopback::exclusive()?;
        let port = listener.local_addr()?.port();
        Ok(Self { listener, port, peer, total: super::super::model::TOTAL })
    }

    pub const fn port(&self) -> u16 {
        self.port
    }

    /// Answers connections on a thread of its own until `leaving` is set, from the runtime `runtime` names alone, with `answers` for every
    /// operation but the health check; then lets its port go.
    pub fn serve(
        self,
        runtime: Arc<AtomicU32>,
        answers: Arc<dyn Answerer>,
        log: Arc<dyn Sink>,
        leaving: Arc<AtomicBool>,
    ) -> io::Result<std::thread::JoinHandle<()>> {
        let open = Arc::new(AtomicUsize::new(0));
        let models = Arc::new(super::Models::new(self.total));
        std::thread::Builder::new().name(String::from("sylo-home-bridge")).spawn(move || {
            while !leaving.load(Ordering::SeqCst) {
                if !loopback::connection_waits(&self.listener, LOOK_EVERY_MS) {
                    continue;
                }
                let Ok((stream, _)) = self.listener.accept() else { continue };
                if let Err(refused) = admits((self.peer)(&stream), runtime.load(Ordering::SeqCst)) {
                    log.event("home.bridge.refused", &[("reason", refused.number())]);
                    continue;
                }
                // A request and its answer are one exchange of a few small writes, which Nagle's algorithm would hold for an ACK that waits in turn.
                let _ = stream.set_nodelay(true);
                answer(stream, &open, &models, &answers, &log);
            }
        })
    }
}

impl Connection for TcpStream {
    fn set_waits(&self, wait: Duration) -> io::Result<()> {
        self.set_read_timeout(Some(wait))?;
        self.set_write_timeout(Some(wait))
    }

    fn watch_hangup(&self) -> io::Result<Box<dyn Fn() -> bool + Send>> {
        // The request is read by now and the connection is only written to, so a short read wait on this clone (the option is the socket's) is looked at, never
        // waited on: a peek that finds nothing times out, one that finds the end of the stream is the other end gone.
        let copy = self.try_clone()?;
        copy.set_read_timeout(Some(Duration::from_millis(1)))?;
        Ok(Box::new(move || {
            let mut byte = [0_u8; 1];
            match copy.peek(&mut byte) {
                Ok(0) => true,
                Ok(_) => false,
                Err(error) => !matches!(error.kind(), io::ErrorKind::WouldBlock | io::ErrorKind::TimedOut | io::ErrorKind::Interrupted),
            }
        }))
    }
}

#[cfg(test)]
mod tests {
    use std::io::{BufRead, BufReader, Read, Write};
    use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr, TcpStream};
    use std::process::{Command, Stdio};
    use std::sync::Arc;
    use std::sync::atomic::{AtomicBool, AtomicU32, AtomicUsize, Ordering};
    use std::time::{Duration, Instant};

    use windows::Win32::Networking::WinSock::SO_REUSEADDR;

    use super::{Bridge, Refused, admits, peer_of};
    use crate::home::bridge::tests::Echo;
    use crate::home::bridge::{Answerer, Call, Operation, Reply};
    use crate::home::logs::{Recorded, Sink};
    use crate::home::loopback::tests::{bound_with, listening, listening_beside};

    /// What a test's bridge answers with, counting what it was handed: a connection closed unread never reaches it.
    #[derive(Default)]
    struct Counting(AtomicUsize);

    impl Answerer for Counting {
        fn answer(&self, operation: Operation, call: &Call<'_>) -> Reply {
            self.0.fetch_add(1, Ordering::SeqCst);
            Echo.answer(operation, call)
        }
    }

    struct Serving {
        port: u16,
        runtime: Arc<AtomicU32>,
        log: Arc<Recorded>,
        answers: Arc<Counting>,
        leaving: Arc<AtomicBool>,
    }

    impl Drop for Serving {
        fn drop(&mut self) {
            self.leaving.store(true, Ordering::SeqCst);
        }
    }

    fn serving(peer: fn(&TcpStream) -> Option<u32>) -> Serving {
        let bridge = Bridge::bind_with(peer).expect("bound");
        let port = bridge.port();
        let (runtime, log, leaving) = (Arc::new(AtomicU32::new(std::process::id())), Arc::new(Recorded::default()), Arc::new(AtomicBool::new(false)));
        let answers = Arc::new(Counting::default());
        let sink: Arc<dyn Sink> = Arc::clone(&log) as Arc<dyn Sink>;
        let answerer: Arc<dyn Answerer> = Arc::clone(&answers) as Arc<dyn Answerer>;
        bridge.serve(Arc::clone(&runtime), answerer, sink, Arc::clone(&leaving)).expect("serving");
        Serving { port, runtime, log, answers, leaving }
    }

    fn ask(port: u16, request: &[u8]) -> String {
        let mut stream = TcpStream::connect((Ipv4Addr::LOCALHOST, port)).expect("connected");
        stream.set_read_timeout(Some(Duration::from_secs(5))).expect("a timeout");
        let _ = stream.write_all(request);
        let mut answer = String::new();
        let _ = stream.read_to_string(&mut answer);
        answer
    }

    /// Waits for a line the bridge's thread logs: a refused connection's close can reach the client before the line is written.
    fn logged(serving: &Serving, line: &str, count: usize) {
        let until = Instant::now() + Duration::from_secs(5);
        while serving.log.lines().iter().filter(|seen| *seen == line).count() < count {
            assert!(Instant::now() < until, "{line} x{count}: {:?}", serving.log.lines());
            std::thread::sleep(Duration::from_millis(5));
        }
    }

    const HELPER: &str = "SYLO_TEST_BRIDGE_HELPER";

    /// A separate process of this test program, which does as `SYLO_TEST_BRIDGE_HELPER` says and prints the outcome. Run as an ordinary test, nothing.
    #[test]
    fn helper() {
        let Some(asked) = std::env::var_os(HELPER) else { return };
        let asked = asked.to_string_lossy().into_owned();
        let (what, port) = asked.split_once(':').expect("what and a port");
        let port: u16 = port.parse().expect("a port");
        match what {
            // Waits for the test's word, once it has named this process the runtime, then asks the bridge's health.
            "ask" => {
                let mut word = String::new();
                std::io::stdin().read_line(&mut word).expect("the test's word");
                let answer = ask(port, b"GET /health HTTP/1.1\r\nhost: keeper\r\n\r\n");
                println!("answer:{}", answer.lines().next().unwrap_or("closed"));
            }
            // The ways another program might try to bind the port, each said as bound or refused, and held listening until the test has asked the port.
            "bind" | "bind-wildcards" => {
                let mut held = Vec::new();
                for (name, address, option) in if what == "bind" { tries(port) } else { wildcards(port) } {
                    match bound_with(address, option) {
                        Ok(socket) => {
                            println!("{name}:bound");
                            held.push(listening(socket));
                        }
                        Err(error) => println!("{name}:refused {error}"),
                    }
                }
                println!("done:");
                let mut word = String::new();
                let _ = std::io::stdin().read_line(&mut word);
                drop(held);
            }
            _ => panic!("no such helper"),
        }
    }

    /// Binding the port on the loopback addresses alone, which asks nothing of the firewall.
    fn tries(port: u16) -> [(&'static str, SocketAddr, Option<i32>); 3] {
        let loopback = SocketAddr::from((Ipv4Addr::LOCALHOST, port));
        [
            ("plain", loopback, None),
            ("reuse", loopback, Some(SO_REUSEADDR)),
            ("v6-loopback-reuse", SocketAddr::from((Ipv6Addr::LOCALHOST, port)), Some(SO_REUSEADDR)),
        ]
    }

    /// Binding the port on every address, which raises the firewall's prompt on a person's screen, for each path this test program is built at.
    fn wildcards(port: u16) -> [(&'static str, SocketAddr, Option<i32>); 3] {
        let any = SocketAddr::from((Ipv4Addr::UNSPECIFIED, port));
        [
            ("any-plain", any, None),
            ("any-reuse", any, Some(SO_REUSEADDR)),
            ("v6-any-reuse", SocketAddr::from((Ipv6Addr::UNSPECIFIED, port)), Some(SO_REUSEADDR)),
        ]
    }

    /// This test program started again as the helper.
    fn helper_command(what: &str, port: u16) -> Command {
        let mut command = Command::new(std::env::current_exe().expect("this test program"));
        command
            .args(["--exact", "home::bridge::windows::tests::helper", "--nocapture", "--test-threads=1", "-q"])
            .env(HELPER, format!("{what}:{port}"))
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        command
    }

    /// What the helper, doing `what`, made of the ways to bind `port`; `asked` runs with the helper holding all it could bind.
    fn binding(what: &str, port: u16, asked: impl FnOnce()) -> Vec<(String, String)> {
        let mut helper = helper_command(what, port).spawn().expect("the helper runs");
        let mut lines = BufReader::new(helper.stdout.take().expect("its output")).lines();
        let mut found = Vec::new();
        for line in lines.by_ref() {
            let line = line.expect("its line");
            let Some((name, outcome)) = line.split_once(':') else { continue };
            if name == "done" {
                break;
            }
            found.push((String::from(name), String::from(outcome)));
        }
        asked();
        drop(helper.stdin.take());
        let _ = helper.wait();
        found
    }

    #[test]
    fn only_the_runtime_is_admitted() {
        assert_eq!(admits(Some(77), 77), Ok(()));
        assert_eq!(admits(Some(78), 77), Err(Refused::Pid), "another program");
        assert_eq!(admits(Some(77), 0), Err(Refused::Pid), "no runtime runs");
        assert_eq!(admits(Some(0), 0), Err(Refused::Pid), "nor does the system's own row stand for no runtime");
        assert_eq!(admits(None, 77), Err(Refused::Unknown), "a lookup that failed");
    }

    #[test]
    fn the_runtime_is_answered_and_its_requests_read_whole() {
        let bridge = serving(peer_of);
        let port = bridge.port;
        let health = ask(port, b"GET /health HTTP/1.1\r\nhost: keeper\r\n\r\n");
        assert!(health.starts_with("HTTP/1.1 200 OK\r\n") && health.ends_with("\r\n\r\n{\"ok\":true}"), "{health}");
        let backend = ask(port, b"POST /backend/v1/changesets HTTP/1.1\r\nhost: keeper\r\ncontent-length: 5\r\n\r\nhello");
        assert!(backend.starts_with("HTTP/1.1 503 ") && backend.ends_with(r#"{"error":"unavailable"}"#), "{backend}");
        let unknown = ask(port, b"GET /release HTTP/1.1\r\nhost: keeper\r\n\r\n");
        assert!(unknown.starts_with("HTTP/1.1 404 ") && unknown.ends_with(r#"{"error":"unknown_operation"}"#), "{unknown}");
        let chunked = ask(port, b"POST /backend/v1/x HTTP/1.1\r\ntransfer-encoding: chunked\r\n\r\n");
        assert!(chunked.starts_with("HTTP/1.1 411 "), "{chunked}");
        let huge = ask(port, b"POST /backend/v1/x HTTP/1.1\r\ncontent-length: 99999999\r\n\r\n");
        assert!(huge.starts_with("HTTP/1.1 413 ") && huge.ends_with(r#"{"error":"too_large"}"#), "a body past any route's is refused unread: {huge}");
        let redeem = ask(port, b"POST /release/v1/redeem/a HTTP/1.1\r\ncontent-length: 16385\r\n\r\n");
        assert!(redeem.starts_with("HTTP/1.1 413 "), "each operation has its route's limit: {redeem}");
        let report = ask(port, b"POST /report HTTP/1.1\r\ncontent-length: 65537\r\n\r\n");
        assert!(report.starts_with("HTTP/1.1 413 ") && report.ends_with(r#"{"error":"too_large"}"#), "{report}");
        let mut whole = b"POST /report HTTP/1.1\r\ncontent-length: 65536\r\n\r\n".to_vec();
        whole.extend(std::iter::repeat_n(b'x', 65_536));
        let report = ask(port, &whole);
        assert!(
            report.starts_with("HTTP/1.1 200 ") && report.ends_with(r#"{"body":65536,"headers":1,"op":14}"#),
            "a report at its limit is read whole: {report}"
        );
        let ticket = ask(port, b"POST /ticket HTTP/1.1\r\nhost: keeper\r\ncontent-length: 2\r\n\r\n{}");
        assert!(ticket.starts_with("HTTP/1.1 200 ") && ticket.ends_with(r#"{"body":2,"headers":2,"op":8}"#), "handed to the keeper whole: {ticket}");
        let bad = ask(port, b"GET /health HTTP/1.0\r\n\r\n");
        assert!(bad.starts_with("HTTP/1.1 400 "), "{bad}");
        assert!(bridge.log.lines().contains(&String::from("home.bridge.call op=1")));
        assert!(bridge.log.lines().contains(&String::from("home.bridge.call op=8")));
    }

    #[test]
    fn a_read_that_never_comes_ends_within_its_wait_and_a_short_body_is_not_answered() {
        let bridge = serving(peer_of);
        let mut short = TcpStream::connect((Ipv4Addr::LOCALHOST, bridge.port)).expect("connected");
        short.write_all(b"POST /ticket HTTP/1.1\r\ncontent-length: 9\r\n\r\nabc").expect("sent");
        short.shutdown(std::net::Shutdown::Write).expect("no more");
        let mut answer = String::new();
        let _ = short.read_to_string(&mut answer);
        assert_eq!(answer, "");
        assert_eq!(bridge.answers.0.load(Ordering::SeqCst), 0);
        let silent = TcpStream::connect((Ipv4Addr::LOCALHOST, bridge.port)).expect("connected");
        silent.set_read_timeout(Some(Duration::from_secs(10))).expect("a timeout");
        let started = Instant::now();
        let mut answer = Vec::new();
        let _ = (&silent).read_to_end(&mut answer);
        assert!(started.elapsed() < Duration::from_secs(9), "closed at the bridge's five seconds");
    }

    #[test]
    fn a_failed_owner_lookup_refuses() {
        let bridge = serving(|_| None);
        assert_eq!(ask(bridge.port, b"GET /health HTTP/1.1\r\nhost: secret-host\r\n\r\n"), "");
        logged(&bridge, "home.bridge.refused reason=1", 1);
        assert_eq!(bridge.log.lines(), ["home.bridge.refused reason=1"], "numbers alone");
        assert_eq!(bridge.answers.0.load(Ordering::SeqCst), 0);
    }

    #[test]
    fn this_program_is_closed_unread_when_it_isnt_the_runtime() {
        let bridge = serving(peer_of);
        bridge.runtime.store(std::process::id().wrapping_add(4), Ordering::SeqCst);
        assert_eq!(ask(bridge.port, b"POST /ticket HTTP/1.1\r\nhost: secret-host\r\ncontent-length: 2\r\n\r\n{}"), "");
        bridge.runtime.store(0, Ordering::SeqCst);
        assert_eq!(ask(bridge.port, b"GET /health HTTP/1.1\r\n\r\n"), "", "nor anyone while no runtime runs");
        logged(&bridge, "home.bridge.refused reason=3", 2);
        assert_eq!(bridge.log.lines(), ["home.bridge.refused reason=3", "home.bridge.refused reason=3"], "numbers alone, nothing of what it sent");
        assert_eq!(bridge.answers.0.load(Ordering::SeqCst), 0);
    }

    #[test]
    fn a_separate_program_is_closed_unread_and_the_same_program_as_the_runtime_is_answered() {
        let bridge = serving(peer_of);
        // The system's own curl, which this test didn't write: no answer at all, and exit 52 (an empty reply) or 56 (a reset).
        let system = std::env::var_os("SystemRoot").expect("the system's folder");
        let curl = std::path::Path::new(&system).join("System32").join("curl.exe");
        let url = format!("http://127.0.0.1:{}/health", bridge.port);
        let out = Command::new(&curl).args(["--silent", "--max-time", "5", "-H", "x-note: secret-note", &url]).output().expect("curl runs");
        assert!(out.stdout.is_empty(), "{}", String::from_utf8_lossy(&out.stdout));
        assert!(matches!(out.status.code(), Some(52 | 56)), "{:?}", out.status);
        logged(&bridge, "home.bridge.refused reason=3", 1);
        assert_eq!(bridge.log.lines().len(), 1, "numbers alone: {:?}", bridge.log.lines());
        assert_eq!(bridge.answers.0.load(Ordering::SeqCst), 0);
        // The same check lets a separate process through once it is the runtime, so what closed curl was the owner and not anything of its request.
        let mut helper = helper_command("ask", bridge.port).spawn().expect("the helper runs");
        bridge.runtime.store(helper.id(), Ordering::SeqCst);
        helper.stdin.take().expect("its input").write_all(b"go\n").expect("the word");
        let mut lines = BufReader::new(helper.stdout.take().expect("its output")).lines();
        let answer = lines.find_map(|line| line.ok().filter(|line| line.starts_with("answer:"))).expect("its answer");
        assert_eq!(answer, "answer:HTTP/1.1 200 OK");
        let _ = helper.wait();
        logged(&bridge, "home.bridge.call op=1", 1);
    }

    #[test]
    fn no_other_program_can_bind_its_port_and_one_could_without_the_option() {
        let bridge = serving(peer_of);
        let port = bridge.port;
        let found = binding("bind", port, || {
            let answer = ask(port, b"GET /health HTTP/1.1\r\nhost: keeper\r\n\r\n");
            assert!(answer.starts_with("HTTP/1.1 200 "), "still the bridge's, with all of that held listening: {answer}");
        });
        assert_eq!(found.len(), 3, "{found:?}");
        let outcome = |wanted: &str| found.iter().find(|(name, _)| name == wanted).map(|(_, outcome)| outcome.as_str()).expect("tried");
        assert!(outcome("plain").starts_with("refused"), "{found:?}");
        assert!(outcome("reuse").starts_with("refused"), "the option's whole point: {found:?}");
        // That helper does take an address where it is let: beside a listener that asked for it, as workerd's own does.
        let open = listening_beside(0);
        let taken = binding("bind", open.local_addr().expect("its address").port(), || {});
        assert!(taken.iter().any(|(name, outcome)| name == "reuse" && outcome == "bound"), "{taken:?}");
    }

    /// Windows lets a wildcard bind beside a specific address whatever that one set, and what's addressed to 127.0.0.1 still goes to the socket bound to exactly
    /// that.
    #[test]
    #[ignore = "binds 0.0.0.0 and [::], which raises the firewall's prompt on a person's screen: run by hand"]
    fn a_wildcard_bound_beside_its_port_gets_nothing() {
        let bridge = serving(peer_of);
        let port = bridge.port;
        let found = binding("bind-wildcards", port, || {
            let answer = ask(port, b"GET /health HTTP/1.1\r\nhost: keeper\r\n\r\n");
            assert!(answer.starts_with("HTTP/1.1 200 "), "still the bridge's, with those held listening: {answer}");
        });
        assert_eq!(found.len(), 3, "{found:?}");
        logged(&bridge, "home.bridge.call op=1", 1);
    }

    #[test]
    fn a_bridge_that_leaves_lets_its_port_go() {
        let bridge = serving(peer_of);
        let port = bridge.port;
        drop(bridge);
        let until = Instant::now() + Duration::from_secs(5);
        while bound_with(SocketAddr::from((IpAddr::V4(Ipv4Addr::LOCALHOST), port)), None).is_err() {
            assert!(Instant::now() < until, "still bound");
            std::thread::sleep(Duration::from_millis(50));
        }
    }

    /// What another Windows user finds, which no test can log in to try. In an administrator's terminal, `net user sylotest * /add`. In your own, run this test
    /// with `--ignored --nocapture`: it prints its port and holds the bridge for five minutes. Then `runas /user:sylotest powershell`, and in that window:
    ///
    /// - `curl.exe -v http://127.0.0.1:<port>/health` must end with an empty reply or a reset;
    /// - `$s = [Net.Sockets.Socket]::new('InterNetwork','Stream','Tcp'); $s.SetSocketOption('Socket','ReuseAddress',$true)`, then
    ///   `$s.Bind([Net.IPEndPoint]::new([Net.IPAddress]::Loopback,<port>))` must throw, forbidden by its access permissions.
    ///
    /// Your terminal then shows one `home.bridge.refused reason=3` for each curl and nothing of what it sent. `net user sylotest /delete` afterwards.
    #[test]
    #[ignore = "run by hand, with a second Windows account"]
    fn held_open_for_another_windows_user() {
        let bridge = serving(peer_of);
        bridge.runtime.store(std::process::id().wrapping_add(4), Ordering::SeqCst);
        println!("the bridge is on 127.0.0.1:{}", bridge.port);
        std::thread::sleep(Duration::from_secs(300));
        println!("its log: {:?}", bridge.log.lines());
        assert!(bridge.log.lines().iter().all(|line| line == "home.bridge.refused reason=3"));
    }

    #[test]
    fn the_process_at_the_far_end_of_a_connection_is_the_one_named() {
        let bridge = Bridge::bind().expect("bound");
        let _client = TcpStream::connect((Ipv4Addr::LOCALHOST, bridge.port())).expect("connected");
        let (accepted, _) = bridge.listener.accept().expect("accepted");
        assert_eq!(peer_of(&accepted), Some(std::process::id()));
    }
}
