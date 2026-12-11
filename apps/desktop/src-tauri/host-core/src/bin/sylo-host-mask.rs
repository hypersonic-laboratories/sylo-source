//! `sylo-host-mask`: the host's chat masking (`redact::mask_chat`) over stdin, for the dev QA host (behind the `rig` feature).
//!
//! Reads one JSON string a line and writes one JSON string a line: the text with what the host masks in the Remote chat replaced. It is the host's own
//! function, so a scripted host that sends its transcript through it shows what a real host would.

use std::io::{BufRead, Write};

use sylo_host_core::redact::mask_chat;

fn main() {
    let stdin = std::io::stdin();
    let mut out = std::io::stdout().lock();
    for line in stdin.lock().lines() {
        let Ok(line) = line else { break };
        let Ok(text) = serde_json::from_str::<String>(&line) else {
            eprintln!("sylo-host-mask: a line that is not a JSON string");
            std::process::exit(2);
        };
        let masked = serde_json::to_string(&mask_chat(&text)).unwrap_or_default();
        if writeln!(out, "{masked}").and_then(|()| out.flush()).is_err() {
            break;
        }
    }
}
