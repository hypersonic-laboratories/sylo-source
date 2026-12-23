//! The rig's door: what the desktop window's own page reaches the native side through, as an HTTP server on the loopback address, for a page run in a
//! headless browser (`tools/dev-qa/code-host.ts`). `POST /scheme/<path>` is what the window's `sylo://localhost/<path>` requests are, answered by the same
//! `Native::answer` (its checks included), and `POST /invoke/<command>` is each of the window's commands, answered by the call its command makes. Every request
//! needs `Authorization: Bearer <the run's secret>`; the browser's preflight, which can't carry one, is answered for the one origin the page is served at.

use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::{Arc, OnceLock};
use std::time::Duration;

use serde_json::{Value, json};
use tauri::http::{Method, Request, header};

use crate::hands::commands::{Hands, NamedDevice, Offered, Request as Ask};
use crate::native::Native;

/// The only origin that may call the door: the page as the desktop window serves it on Windows, which the dev web app takes for the desktop window.
pub const PAGE_ORIGIN: &str = "https://tauri.localhost";

/// The most a request's headers and body may be.
const MAX_HEAD: usize = 16 * 1024;
const MAX_BODY: usize = crate::native::MAX_BODY;

/// The window's commands the rig answers with the call each makes: the host's and the keys'.
pub const ROUTED: &[&str] = &[
    "hands_state",
    "hands_wait",
    "hands_activity",
    "hands_set_policy",
    "hands_pause",
    "hands_choose",
    "hands_token",
    "hands_unlink",
    "hands_set_keep_awake",
    "hands_take_join",
    "hands_set_remote",
    "hands_relink",
    "hands_place",
    "keys_generate",
    "keys_sign",
    "keys_hold_sign",
    "keys_agree",
    "lock_keep",
    "lock_open",
    "lock_forget",
];

/// The window's commands a headless rig answers `{"supported": false}`: a permission, a System Settings pane, the app's own relaunch, its login item and
/// updates, notifications and error reports, and what needs a window (a card's send, an export's chooser, a link opened in the system's browser, the
/// server shown in its title).
pub const REFUSED: &[&str] = &[
    "hands_request_permission",
    "hands_open_settings",
    "hands_reset_permission",
    "app_relaunch",
    "login_item_get",
    "login_item_set",
    "window_tint",
    "update_state",
    "update_install",
    "update_check",
    "update_open_download",
    "notify_show",
    "notify_previews_get",
    "notify_previews_set",
    "diagnostics_take",
    "hands_set_slack_code",
    "hands_session",
    "hands_session_forget",
    "crypto_card_pay",
    "crypto_import_pick",
    "crypto_import_erase",
    "link_open",
    "window_server",
];

pub struct Door {
    secret: String,
    native: Arc<Native>,
    hands: OnceLock<Arc<Hands>>,
}

/// A request as the door reads it.
pub struct Asked {
    pub method: String,
    pub path: String,
    pub authorization: Option<String>,
    pub origin: Option<String>,
    pub body: Vec<u8>,
}

/// What the door answers.
pub struct Reply {
    pub status: u16,
    pub body: Vec<u8>,
}

impl Reply {
    fn status(status: u16) -> Self {
        Self { status, body: Vec::new() }
    }

    fn json(value: &Value) -> Self {
        Self { status: 200, body: value.to_string().into_bytes() }
    }
}

// Equal when both are, taking as long either way, so a wrong secret says nothing of how much of it was right.
fn same(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.iter().zip(b).fold(0u8, |difference, (x, y)| difference | (x ^ y)) == 0
}

fn text<'a>(args: &'a Value, name: &str) -> Option<&'a str> {
    args.get(name)?.as_str()
}

fn bytes(args: &Value, name: &str) -> Option<Vec<u8>> {
    args.get(name)?.as_array()?.iter().map(|each| each.as_u64().and_then(|number| u8::try_from(number).ok())).collect()
}

fn number(args: &Value, name: &str) -> Option<u64> {
    args.get(name)?.as_u64()
}

fn flag(args: &Value, name: &str) -> Option<bool> {
    args.get(name)?.as_bool()
}

fn device(args: &Value) -> Option<NamedDevice> {
    serde_json::from_value(args.get("device")?.clone()).ok()
}

impl Door {
    pub fn new(secret: String, native: Arc<Native>) -> Self {
        Self { secret, native, hands: OnceLock::new() }
    }

    /// Gives the door the host, once it is made.
    pub fn serve(&self, hands: Arc<Hands>) {
        let _ = self.hands.set(hands);
    }

    /// Answers one request.
    pub fn answer(&self, asked: &Asked) -> Reply {
        let origin_ok = asked.origin.as_deref() == Some(PAGE_ORIGIN);
        if asked.method == "OPTIONS" {
            return Reply::status(if origin_ok { 204 } else { 403 });
        }
        let bearer = asked.authorization.as_deref().and_then(|value| value.strip_prefix("Bearer "));
        if !bearer.is_some_and(|given| same(given.as_bytes(), self.secret.as_bytes())) {
            return Reply::status(401);
        }
        // A browser's page names its origin; one that names another is not the page the door is for. A caller with no origin (curl, the driver) is the secret's.
        if asked.origin.is_some() && !origin_ok {
            return Reply::status(403);
        }
        if asked.method != "POST" || asked.body.len() > MAX_BODY {
            return Reply::status(400);
        }
        if let Some(path) = asked.path.strip_prefix("/scheme/") {
            return self.scheme(path, &asked.body);
        }
        if let Some(command) = asked.path.strip_prefix("/invoke/") {
            let args: Value = if asked.body.is_empty() { json!({}) } else { serde_json::from_slice(&asked.body).unwrap_or(Value::Null) };
            if !args.is_object() {
                return Reply::status(400);
            }
            if REFUSED.contains(&command) {
                return Reply::json(&json!({"supported": false}));
            }
            return self.invoke(command, &args).map_or_else(|| Reply::status(404), |value| Reply::json(&value));
        }
        Reply::status(404)
    }

    // What the window's `sylo://localhost/<path>` is, through the same function and its same checks, as the window's page (the origin and the window are the
    // ones the scheme's handler is given for it).
    fn scheme(&self, path: &str, body: &[u8]) -> Reply {
        let built =
            Request::builder().method(Method::POST).uri(format!("sylo://localhost/{path}")).header(header::ORIGIN, "tauri://localhost").body(body.to_vec());
        let Ok(request) = built else { return Reply::status(400) };
        let answered = self.native.answer("main", request);
        Reply { status: answered.status().as_u16(), body: answered.into_body() }
    }

    fn host(&self, request: Ask) -> Option<Value> {
        let hands = self.hands.get()?;
        Some(crate::hands::commands::answer(Some(hands), request))
    }

    /// One command of the window, by name, with the call its command makes; `None` for a name or arguments it doesn't take.
    pub fn invoke(&self, command: &str, args: &Value) -> Option<Value> {
        let keys = || self.native.keys();
        Some(match command {
            "hands_state" => self.host(Ask::State)?,
            "hands_wait" => self.host(Ask::Wait { after: number(args, "after")?, timeout_ms: number(args, "timeoutMs")? })?,
            "hands_activity" => self.host(Ask::Activity { before: number(args, "before"), limit: number(args, "limit")? })?,
            "hands_set_policy" => self.host(Ask::SetPolicy { changes: args.get("changes")?.clone() })?,
            "hands_pause" => self.host(Ask::Pause { paused: flag(args, "paused")? })?,
            "hands_choose" => self.host(Ask::Choose { kind: text(args, "kind")?.to_owned() })?,
            "hands_token" => {
                let named = args.get("device").map(|_| device(args)).unwrap_or(None);
                if args.get("device").is_some() && named.is_none() {
                    return None;
                }
                self.host(Ask::Token { token: Offered::new(text(args, "token")?.to_owned()), device: named })?
            }
            "hands_unlink" => self.host(Ask::Unlink)?,
            "hands_session" => self.host(Ask::Session { session: Offered::new(text(args, "session")?.to_owned()) })?,
            "hands_session_forget" => self.host(Ask::SessionForget)?,
            "hands_set_keep_awake" => self.host(Ask::SetKeepAwake { enabled: flag(args, "enabled")? })?,
            "hands_set_slack_code" => self.host(Ask::SetSlackCode { on: flag(args, "on")? })?,
            "hands_take_join" => self.host(Ask::TakeJoin)?,
            "hands_set_remote" => self.host(Ask::SetRemote { on: flag(args, "on")? })?,
            "hands_relink" => self.host(Ask::Relink {
                token: Offered::new(text(args, "token")?.to_owned()),
                device: device(args)?,
                replaces: text(args, "replaces").map(String::from),
                machine: text(args, "machine").map(String::from),
            })?,
            "hands_place" => self.host(Ask::Place { device: text(args, "device")?.to_owned(), name: text(args, "name")?.to_owned() })?,
            "keys_generate" => keys()?.generate(text(args, "alias")?, text(args, "purpose")?),
            "keys_sign" => keys()?.sign(text(args, "alias")?, &bytes(args, "message")?, text(args, "prompt")?),
            "keys_hold_sign" => {
                keys()?.hold_sign(number(args, "hold")?, text(args, "alias")?, &bytes(args, "message")?, text(args, "prompt")?, std::time::Instant::now)
            }
            "keys_agree" => keys()?.agree(text(args, "alias")?, &bytes(args, "point")?),
            "lock_keep" => keys()?.lock_keep(text(args, "alias")?, text(args, "prompt")?, &bytes(args, "bytes")?),
            "lock_forget" => keys()?.lock_forget(),
            "lock_open" => keys()?.lock_open(text(args, "alias")?, text(args, "prompt")?, number(args, "hold"), std::time::Instant::now),
            _ => return None,
        })
    }
}

// One request off the stream: its first line, its headers and its body, within the limits.
fn read(stream: &TcpStream) -> Option<Asked> {
    stream.set_read_timeout(Some(Duration::from_secs(30))).ok()?;
    let mut reader = BufReader::new(stream.take(MAX_HEAD as u64));
    let mut line = String::new();
    reader.read_line(&mut line).ok()?;
    let mut parts = line.split_whitespace();
    let (method, path) = (parts.next()?.to_owned(), parts.next()?.to_owned());
    let (mut authorization, mut origin, mut length) = (None, None, 0usize);
    loop {
        let mut header = String::new();
        reader.read_line(&mut header).ok()?;
        let header = header.trim_end();
        if header.is_empty() {
            break;
        }
        let (name, value) = header.split_once(':')?;
        match name.to_ascii_lowercase().as_str() {
            "authorization" => authorization = Some(value.trim().to_owned()),
            "origin" => origin = Some(value.trim().to_owned()),
            "content-length" => length = value.trim().parse().ok()?,
            _ => {}
        }
    }
    if length > MAX_BODY {
        return Some(Asked { method, path, authorization, origin, body: vec![0; MAX_BODY + 1] });
    }
    let mut body = vec![0; length];
    // The head's limit was on the reader that took it; the body is read through the rest of the stream's buffer and then the stream.
    let buffered = reader.buffer().len().min(length);
    body[..buffered].copy_from_slice(&reader.buffer()[..buffered]);
    drop(reader);
    (&mut &*stream).read_exact(&mut body[buffered..]).ok()?;
    Some(Asked { method, path, authorization, origin, body })
}

fn write(mut stream: &TcpStream, asked: &Asked, reply: &Reply) {
    let reason = match reply.status {
        200 => "OK",
        204 => "No Content",
        400 => "Bad Request",
        401 => "Unauthorized",
        403 => "Forbidden",
        404 => "Not Found",
        _ => "Error",
    };
    let mut head = format!(
        "HTTP/1.1 {} {reason}\r\nContent-Length: {}\r\nContent-Type: text/plain; charset=us-ascii\r\nCache-Control: no-store\r\nConnection: close\r\n",
        reply.status,
        reply.body.len()
    );
    if asked.origin.as_deref() == Some(PAGE_ORIGIN) {
        head.push_str(&format!(
            "Access-Control-Allow-Origin: {PAGE_ORIGIN}\r\nAccess-Control-Allow-Headers: authorization, content-type\r\nAccess-Control-Allow-Methods: POST, OPTIONS\r\nAccess-Control-Allow-Private-Network: true\r\nVary: Origin\r\n"
        ));
    }
    head.push_str("\r\n");
    let _ = stream.write_all(head.as_bytes());
    let _ = stream.write_all(&reply.body);
}

/// Serves the door on `127.0.0.1:port`, a thread to a request (one may wait on the host for as long as `hands_wait` does).
///
/// # Errors
/// When the address can't be bound.
pub fn listen(door: &Arc<Door>, port: u16) -> std::io::Result<()> {
    let listener = TcpListener::bind(("127.0.0.1", port))?;
    let door = Arc::clone(door);
    std::thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            let door = Arc::clone(&door);
            std::thread::spawn(move || {
                let Some(asked) = read(&stream) else { return };
                let reply = door.answer(&asked);
                write(&stream, &asked, &reply);
            });
        }
    });
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use super::{Asked, Door, PAGE_ORIGIN, REFUSED, ROUTED};
    use crate::native::Native;

    fn door() -> Door {
        Door::new(String::from("a-run-secret"), Arc::new(Native::new(None)))
    }

    fn post(path: &str, bearer: Option<&str>) -> Asked {
        Asked { method: String::from("POST"), path: path.to_owned(), authorization: bearer.map(String::from), origin: None, body: b"{}".to_vec() }
    }

    #[test]
    fn door_refuses_without_the_secret() {
        let door = door();
        assert_eq!(door.answer(&post("/invoke/hands_state", None)).status, 401, "no bearer");
        assert_eq!(door.answer(&post("/invoke/hands_state", Some("Bearer wrong"))).status, 401, "a wrong one");
        assert_eq!(door.answer(&post("/invoke/hands_state", Some("a-run-secret"))).status, 401, "not a bearer");
        assert_eq!(door.answer(&post("/scheme/crypto/make", Some("Bearer a-run-secret-"))).status, 401, "one that is longer");
        // with the secret the scheme answers: a call to a path it knows makes an instance, through the same checks as the window's
        let made = door.answer(&post("/scheme/crypto/make", Some("Bearer a-run-secret")));
        assert_eq!(made.status, 200);
        assert!(String::from_utf8(made.body).expect("text").contains("instance"));
        assert_eq!(door.answer(&post("/scheme/crypto/nowhere", Some("Bearer a-run-secret"))).status, 404);
    }

    #[test]
    fn the_door_takes_one_origin_and_only_the_secrets_holder_from_it() {
        let door = door();
        let mut page = post("/invoke/keys_generate", Some("Bearer a-run-secret"));
        page.origin = Some(String::from("https://evil.example"));
        assert_eq!(door.answer(&page).status, 403);
        let preflight = |origin: &str| {
            door.answer(&Asked {
                method: String::from("OPTIONS"),
                path: String::from("/scheme/x"),
                authorization: None,
                origin: Some(origin.to_owned()),
                body: Vec::new(),
            })
            .status
        };
        assert_eq!(preflight(PAGE_ORIGIN), 204);
        assert_eq!(preflight("https://evil.example"), 403);
        // a host that isn't up: the host's commands have no answer
        assert_eq!(door.answer(&post("/invoke/hands_state", Some("Bearer a-run-secret"))).status, 404);
        assert_eq!(door.answer(&post("/invoke/not_a_command", Some("Bearer a-run-secret"))).status, 404);
    }

    // Every command the page sends is routed to the call it makes or refused as unsupported, so a command added to the page without the rig fails here.
    #[test]
    fn every_page_command_is_mapped_or_refused() {
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../app/src/core/desktop");
        let quoted = |file: &str, after: &str| -> Vec<String> {
            let source = std::fs::read_to_string(root.join(file)).unwrap_or_else(|error| panic!("{file}: {error}"));
            let from = source.find(after).unwrap_or_else(|| panic!("{after} is in {file}"));
            let list = &source[from..];
            let list = &list[list.find('[').expect("a list")..];
            list[..list.find("] as const").expect("its end")].split('"').skip(1).step_by(2).map(String::from).collect()
        };
        let mut names = quoted("hands-commands.ts", "export const HANDS_COMMANDS");
        names.extend(quoted("native-door.ts", "export const DEVICE_COMMANDS"));
        assert!(names.len() > 30, "the page's commands were read: {}", names.len());
        for name in &names {
            assert!(ROUTED.contains(&name.as_str()) || REFUSED.contains(&name.as_str()), "{name} is neither routed nor refused by the rig's door");
        }
        // and every routed name is one the door answers with a call (a refused one with none)
        for name in ROUTED {
            assert!(!REFUSED.contains(name), "{name} is both");
        }
    }
}
