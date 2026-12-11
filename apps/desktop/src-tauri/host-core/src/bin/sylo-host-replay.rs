//! `sylo-host-replay`: the host's data plane over a fixture folder, for the parity harness (behind the `rig` feature).
//!
//! `sylo-host-replay <claude-folder> [cursor-file]` treats the folder as the program's own (`sessions/*.json`, `projects/<folder>/<id>.jsonl`) and
//! reads `data_open`, `data_credit` and `data_close` frames from stdin, one JSON object a line, exactly as the server sends them. Every frame the
//! plane makes goes to stdout, one line each; a binary part is the line `{"binary":{"chan","part","last","bytes","sha256"}}` (its bytes are the
//! harness's to know from the fixture). Appending to a transcript in the folder is pushed as it would be on a linked host. The link is always up;
//! stdin closing ends the run. It opens no socket: the harness carries the lines to wherever it needs a host.

use std::io::{BufRead, Write};
use std::sync::{Arc, Mutex};

use sylo_host_core::code::now_ms;
use sylo_host_core::code::sha256;
use sylo_host_core::code::stream::registry::Registry;
use sylo_host_core::code::stream::streams::{Config, Plane, Port, RegistryGate};
use sylo_host_core::wire::{Message, ToHost};

struct Stdout(Mutex<std::io::Stdout>);

impl Port for Stdout {
    fn up(&self) -> bool {
        true
    }

    fn text(&self, frame: String) {
        let mut out = self.0.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        let _ = writeln!(out, "{frame}");
        let _ = out.flush();
    }

    fn binary(&self, message: Vec<u8>) {
        let chan = u32::from_be_bytes(message[4..8].try_into().unwrap_or([0; 4]));
        let part = u32::from_be_bytes(message[8..12].try_into().unwrap_or([0; 4]));
        let line = format!(
            r#"{{"binary":{{"chan":{chan},"part":{part},"last":{},"bytes":{},"sha256":"{}"}}}}"#,
            message[1] & 1 == 1,
            message.len() - 12,
            sha256::hex(&message[12..])
        );
        self.text(line);
    }
}

fn main() {
    let mut args = std::env::args().skip(1);
    let Some(folder) = args.next() else {
        eprintln!("usage: sylo-host-replay <claude-folder> [cursor-file]");
        std::process::exit(2);
    };
    let registry = Arc::new(Registry::new(folder.into()));
    let gate = Arc::new(RegistryGate { registry: Arc::clone(&registry), holds: Box::new(|_| true) });
    let plane = Plane::new(Config {
        port: Arc::new(Stdout(Mutex::new(std::io::stdout()))),
        gate,
        registry,
        keys: None,

        cursors: args.next().map(Into::into),
        tick_ms: 250,
        timer: true,
    });
    for line in std::io::stdin().lock().lines().map_while(Result::ok) {
        match ToHost::decode(Message::Text(&line)) {
            Ok(ToHost::DataOpen(open)) => {
                plane.open(&open, now_ms());
            }
            Ok(ToHost::DataCredit(credit)) => plane.credit(&credit, now_ms()),
            Ok(ToHost::DataClose(close)) => plane.close(&close),
            _ => eprintln!("not a data frame"),
        }
    }
    plane.close_all();
}
