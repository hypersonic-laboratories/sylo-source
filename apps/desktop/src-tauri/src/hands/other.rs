//! Hands where this app has none: on Windows and Linux, and on a Mac whose host couldn't start. Every one of the page's commands answers that
//! hands aren't supported, and touches nothing: no settings, no log, no system call.

use serde_json::{Value, json};

use super::commands::Request;

/// The answer to any of the page's commands, whatever it asks.
pub fn answer(_: &Request) -> Value {
    json!({"supported": false})
}

#[cfg(test)]
mod tests {
    use serde_json::{Value, json};

    use crate::hands::commands::{COMMANDS, ELSEWHERE, NamedDevice, Offered, Request, answer};

    #[test]
    fn other_systems_unsupported() {
        let requests = [
            Request::State,
            Request::Wait { after: 0, timeout_ms: 25_000 },
            Request::Activity { before: None, limit: 100 },
            Request::RequestPermission { kind: String::from("accessibility") },
            Request::OpenSettings { pane: String::from("accessibility") },
            Request::SetPolicy { changes: json!([{"kind": "removeFolder", "folder": "~/Sylo"}]) },
            Request::Pause { paused: false },
            Request::Choose { kind: String::from("folder") },
            Request::Token { token: Offered::new(String::from("a token")), device: None },
            Request::Unlink,
            Request::LoginItem,
            Request::SetLoginItem { enabled: true },
            Request::Relaunch,
            Request::SetKeepAwake { enabled: true },
            Request::UpdateState,
            Request::UpdateInstall,
            Request::UpdateCheck,
            Request::UpdateOpenDownload,
            Request::TakeJoin,
            Request::ResetPermission { pane: String::from("accessibility") },
            Request::SetRemote { on: true },
            Request::Relink {
                token: Offered::new(String::from("a token")),
                device: NamedDevice { tag: String::from("Tag"), head: String::new(), heads: Vec::new() },
                replaces: None,
                machine: None,
            },
            Request::Place { device: String::from("AAAAAAAAAAAAAAAAAAAAAA"), name: String::from("Beast") },
            Request::SetSlackCode { on: true },
            Request::Session { session: Offered::new(String::from("a session")) },
            Request::SessionForget,
        ];
        let requested: Vec<&str> = COMMANDS.into_iter().filter(|command| !ELSEWHERE.contains(command)).collect();
        assert_eq!(requests.iter().map(Request::command).collect::<Vec<_>>(), requested, "one request for each of the host's commands");
        for request in requests {
            let command = request.command();
            assert_eq!(answer(None, request), json!({"supported": false}), "{command}");
        }
        let unsupported: Value = answer(None, Request::State);
        assert_eq!(unsupported.as_object().map(|members| members.len()), Some(1), "nothing but that it isn't supported");
    }
}
