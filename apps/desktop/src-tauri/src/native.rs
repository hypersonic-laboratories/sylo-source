//! The window's way to the crypto core and the keys in native code, for what the page's device code calls synchronously, as it calls the
//! WebAssembly core in a browser: a synchronous `XMLHttpRequest` (opened with `async` false) to the app's own URI scheme, `sylo://localhost/`
//! (`https://sylo.localhost/` on Windows, where WebView2 serves custom schemes so). Tauri hands each request here off the window's main
//! thread wait, and it is answered on a worker thread, so only the page waits on its call and the app's own thread never blocks.
//!
//! What it answers:
//! - `crypto/make`, `crypto/call/<n>`, `crypto/end/<n>`: one native instance of the core (`crypto/native`'s, the phones' own) per
//!   `SyloCrypto` the page makes, its calls' tapes in and out, and its end. A call's answer is its status (0 done, 1 refused, 2 misuse) and its
//!   output tape in base64url, as text, since a synchronous request can't take bytes back. The instances' refusals of every call that would
//!   move key material to the page stand: a dev device's file, a service key's and the key-release Worker's secrets.
//!   The page's instances prepare, finish and sign no home or move statement, no host proof, and none of the home keeper's tickets, tunnel
//!   proofs, home receipts or manifests (`page_may_call`; `keys::native_kinds`): only this app's own native code does. Nor do they seal a
//!   phone's alert keys or open a chat's alert ([`ALERT_OPERATIONS`]): that is a phone's notification code's alone, and nothing here calls it.
//! - `crypto/import/<n>/<t>`: a call to instance `n`, the import of the export file the person picked (`device.import_logins`), which the
//!   core reads itself from the path the app holds for pick `t`: the page never names a path, only which of its own picks, so no password in
//!   the file passes through the page (crypto objects spec, rule 194). The picks are made by the system's own chooser (`device`'s
//!   `crypto_import_pick`).
//! - `keys/<op>`: the keys' calls that answer at once and ask no one (`keys::Keys`), with a JSON body and a JSON answer.
//! - `home/facts`: whether this computer and build can hold a Sylo (`home::facts`), read once at the first ask: its system's version, whether its
//!   keys are made in secure hardware and whether the build is a release channel's. Nothing of the person's.
//! - `shelf/open/<shelf>`, `shelf/get/<shelf>/<key>`, `shelf/set/<shelf>/<key>`, `shelf/remove/<shelf>/<key>`, `shelf/clear/<shelf>`: the store of
//!   the person's chats with people (`chats::shelf`, the chats spec, rule 54.1), bytes the page has already sealed under the device's chats scope.
//!   A shelf and a key are names of `chats::shelf`'s safe set, read from the path and refused there otherwise, so no request names a file. A
//!   read answers `0` for nothing kept or `1` and the value in base64url; a set takes the value as its body. Nothing else of this app's reaches
//!   the store (`chats`'s own test).
//!
//! Who may ask: the window `main` alone, a `POST` alone, from the app's own origin alone (`tauri://localhost`, or `https://tauri.localhost` on
//! Windows), checked before anything runs, so a frame of another origin (the phone check's reCAPTCHA) reaches nothing even though WebKit lets it
//! send a request; anything else is refused with no work done. A body past [`MAX_BODY`] is refused. A page that loads again ends every
//! instance the last one made, so its keys and handles go with it. Nothing here logs a body, an answer or a key.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use serde_json::{Value, json};
use sylo_crypto_native::{Instance, Outcome};
use sylo_crypto_wasm::tape::{self, Tape};
use tauri::http::{Method, Request, Response, StatusCode, header};

use crate::chats::shelf::{self, Shelf};
use crate::hands::b64u;
use crate::keys::{self, Keys};

/// The scheme the app registers for the window.
pub const SCHEME: &str = "sylo";
/// The largest body: the largest call the page's `@sylo/crypto` sends, a Hub index's check (its 4 MiB index and the call's framing).
pub const MAX_BODY: usize = 4_194_304 + 65_536;
/// Instances one page may hold at once; it makes one per device or pairing it opens, a handful, so more is a page gone wrong.
pub const MAX_INSTANCES: usize = 256;
/// Export files the person picked that the app holds a path for at once; a new pick drops the oldest.
pub const MAX_PICKS: usize = 4;
/// The window that may ask.
const WINDOW: &str = "main";
/// The origins the window's page has, as each system serves the app.
const ORIGINS: [&str; 2] = ["tauri://localhost", "https://tauri.localhost"];

/// The synchronous requests the window may make: each one's path under the scheme, which a test checks against `route`'s.
pub const ROUTES: [&str; 23] = [
    "crypto/make",
    "crypto/call",
    "crypto/import",
    "crypto/end",
    "keys/public",
    "keys/sign_now",
    "keys/remove",
    "keys/store",
    "keys/load",
    "keys/erase",
    "keys/biometrics",
    "keys/software_fallback",
    "keys/legacy",
    "keys/asks_person",
    "keys/user_verified",
    "keys/hold_begin",
    "keys/hold_end",
    "home/facts",
    "shelf/open",
    "shelf/get",
    "shelf/set",
    "shelf/remove",
    "shelf/clear",
];

/// What the system's chooser gave for an export file (`device`'s `crypto_import_pick`).
#[derive(Debug, PartialEq, Eq)]
pub enum ExportPick {
    /// The file the person chose.
    File(std::path::PathBuf),
    /// The person closed the chooser.
    Cancelled,
    /// The choice has no path this app can read.
    Unreadable,
}

/// What `home/facts` answers, made at the first ask.
type HomeFacts = Box<dyn Fn() -> Value + Send + Sync>;

/// The instances the page holds, by number, this computer's keys, and whether it can hold a Sylo.
pub struct Native {
    instances: Mutex<(u64, HashMap<u64, Arc<Instance>>)>,
    keys: Option<keys::Shared>,
    home: Option<HomeFacts>,
    home_answer: std::sync::OnceLock<Value>,
    picks: Mutex<Picks>,
    chats: Option<Shelf>,
}

/// The export files the person picked, by token: the system's chooser made each pick, and a token stands for its path. Oldest first.
#[derive(Default)]
struct Picks {
    next: u64,
    held: Vec<(u64, std::path::PathBuf)>,
}

impl std::fmt::Debug for Native {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.debug_struct("Native").finish_non_exhaustive()
    }
}

/// One request, as the scheme's handler reads it.
#[derive(Debug, PartialEq, Eq)]
pub enum Route {
    Make,
    Call(u64),
    /// The import of pick `.1` in instance `.0`.
    Import(u64, u64),
    End(u64),
    Keys(&'static str),
    HomeFacts,
    /// A request to the store of the chats: what it does, on which shelf, and the key where it names one.
    Shelf(ShelfAct, String, Option<String>),
}

/// What a request to the store of the chats does.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ShelfAct {
    Open,
    Get,
    Set,
    Remove,
    Clear,
}

/// Why a request got nothing: an HTTP status the page reads, with no body that says more.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Refused {
    /// Not the window, not its origin, or not a POST: 403.
    Forbidden,
    /// No such route: 404.
    NotFound,
    /// A body past the limit: 413.
    TooLarge,
    /// A body that doesn't read, an instance that isn't there, or no more instances: 400.
    Bad,
    /// No keys on this computer (no folder for them): 503.
    Unavailable,
}

impl Refused {
    const fn status(self) -> StatusCode {
        match self {
            Self::Forbidden => StatusCode::FORBIDDEN,
            Self::NotFound => StatusCode::NOT_FOUND,
            Self::TooLarge => StatusCode::PAYLOAD_TOO_LARGE,
            Self::Bad => StatusCode::BAD_REQUEST,
            Self::Unavailable => StatusCode::SERVICE_UNAVAILABLE,
        }
    }
}

/// Whether `origin` is the app's own page.
pub fn is_own_origin(origin: Option<&str>) -> bool {
    origin.is_some_and(|origin| ORIGINS.contains(&origin))
}

/// The route a request's URI names: `sylo://localhost/<route>` (as Tauri gives it on every system, Windows' `https://sylo.localhost` turned
/// back), with nothing else in it.
pub fn route(uri: &str) -> Result<Route, Refused> {
    let path = uri.strip_prefix("sylo://localhost/").ok_or(Refused::NotFound)?;
    if path.contains(['?', '#']) {
        return Err(Refused::NotFound);
    }
    let instance =
        |rest: &str| rest.parse::<u64>().ok().filter(|number| *number > 0 && rest.bytes().all(|byte| byte.is_ascii_digit())).ok_or(Refused::NotFound);
    if path == "crypto/make" {
        return Ok(Route::Make);
    }
    if let Some(rest) = path.strip_prefix("crypto/call/") {
        return instance(rest).map(Route::Call);
    }
    if let Some(rest) = path.strip_prefix("crypto/import/") {
        let (number, token) = rest.split_once('/').ok_or(Refused::NotFound)?;
        return Ok(Route::Import(instance(number)?, instance(token)?));
    }
    if let Some(rest) = path.strip_prefix("crypto/end/") {
        return instance(rest).map(Route::End);
    }
    if path == "home/facts" {
        return Ok(Route::HomeFacts);
    }
    if let Some(rest) = path.strip_prefix("shelf/") {
        return shelf_route(rest);
    }
    ROUTES.iter().copied().filter(|known| known.starts_with("keys/")).find(|known| *known == path).map(Route::Keys).ok_or(Refused::NotFound)
}

/// A route to the store of the chats, from what follows `shelf/`: an act, a shelf of the safe set and, for a value's act, a key of it.
fn shelf_route(rest: &str) -> Result<Route, Refused> {
    let mut parts = rest.split('/');
    let (Some(act), Some(name)) = (parts.next(), parts.next()) else { return Err(Refused::NotFound) };
    let (key, more) = (parts.next(), parts.next());
    if more.is_some() || !shelf::is_shelf(name) || key.is_some_and(|key| !shelf::is_key(key)) {
        return Err(Refused::NotFound);
    }
    let act = match (act, key.is_some()) {
        ("open", false) => ShelfAct::Open,
        ("clear", false) => ShelfAct::Clear,
        ("get", true) => ShelfAct::Get,
        ("set", true) => ShelfAct::Set,
        ("remove", true) => ShelfAct::Remove,
        _ => return Err(Refused::NotFound),
    };
    Ok(Route::Shelf(act, name.to_owned(), key.map(str::to_owned)))
}

/// An answer, readable by the app's own page alone: `origin` is echoed only once it was checked to be the app's.
fn text(status: StatusCode, body: String, origin: Option<&str>) -> Response<Vec<u8>> {
    let mut built = Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, "text/plain; charset=us-ascii")
        .header(header::CACHE_CONTROL, "no-store")
        .header("X-Content-Type-Options", "nosniff");
    if let Some(origin) = origin {
        built = built.header(header::ACCESS_CONTROL_ALLOW_ORIGIN, origin);
    }
    built.body(body.into_bytes()).unwrap_or_else(|_| Response::new(Vec::new()))
}

fn refused(refusal: Refused, origin: Option<&str>) -> Response<Vec<u8>> {
    text(refusal.status(), String::new(), origin)
}

/// A call's answer: its status digit, then its output tape in base64url.
pub fn outcome_text(outcome: &Outcome) -> String {
    format!("{}{}", outcome.status, b64u::encode(&outcome.output))
}

impl Native {
    pub fn new(keys: Option<Keys>) -> Self {
        Self {
            instances: Mutex::new((0, HashMap::new())),
            keys: keys.map(Arc::new),
            home: None,
            home_answer: std::sync::OnceLock::new(),
            picks: Mutex::new(Picks::default()),
            chats: None,
        }
    }

    /// With `store` as the store of the chats the `shelf/` routes reach; without, they answer that this computer has none (503).
    #[must_use]
    pub fn with_chats(mut self, store: Shelf) -> Self {
        self.chats = Some(store);
        self
    }

    /// With `facts` as what `home/facts` answers; without, it answers that this computer holds no Sylo.
    #[must_use]
    pub fn with_home(mut self, facts: impl Fn() -> Value + Send + Sync + 'static) -> Self {
        self.home = Some(Box::new(facts));
        self
    }

    fn instances(&self) -> MutexGuard<'_, (u64, HashMap<u64, Arc<Instance>>)> {
        self.instances.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn picks(&self) -> MutexGuard<'_, Picks> {
        self.picks.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Holds the path of an export file the person just picked in the system's chooser, and gives the token the page names it by. Only the
    /// chooser's own result comes here, never a path from the page.
    pub fn hold_pick(&self, path: std::path::PathBuf) -> Option<u64> {
        let mut picks = self.picks();
        picks.next = picks.next.checked_add(1)?;
        let token = picks.next;
        picks.held.push((token, path));
        let excess = picks.held.len().saturating_sub(MAX_PICKS);
        picks.held.drain(..excess);
        Some(token)
    }

    /// The path pick `token` stands for, while it is held.
    fn picked(&self, token: u64) -> Option<std::path::PathBuf> {
        self.picks().held.iter().find(|(held, _)| *held == token).map(|(_, path)| path.clone())
    }

    /// Forgets pick `token`, and deletes the file it stood for when `delete`. False when there is no such pick or the file couldn't be removed.
    pub fn drop_pick(&self, token: u64, delete: bool) -> bool {
        let found = {
            let mut picks = self.picks();
            picks.held.iter().position(|(held, _)| *held == token).map(|at| picks.held.remove(at).1)
        };
        match found {
            Some(path) if delete => std::fs::remove_file(path).is_ok(),
            Some(_) => true,
            None => false,
        }
    }

    /// This computer's keys, for the window's commands.
    pub fn keys(&self) -> Option<keys::Shared> {
        self.keys.clone()
    }

    /// A new instance, by its number; `None` when the page holds the most already.
    pub fn make(&self) -> Option<u64> {
        let mut held = self.instances();
        let (next, open) = &mut *held;
        if open.len() >= MAX_INSTANCES {
            return None;
        }
        *next = next.checked_add(1)?;
        open.insert(*next, Arc::new(Instance::new()));
        Some(*next)
    }

    /// The instance numbered `number`, while it lives.
    pub fn instance(&self, number: u64) -> Option<Arc<Instance>> {
        self.instances().1.get(&number).cloned()
    }

    /// Ends the instance numbered `number`: every object it held is dropped, wiping its keys.
    pub fn end(&self, number: u64) {
        if let Some(instance) = self.instances().1.remove(&number) {
            instance.end();
        }
    }

    /// Ends every instance and every held check, when the page loads again: nothing a page made outlives it.
    pub fn end_all(&self) {
        let ended: Vec<Arc<Instance>> = self.instances().1.drain().map(|(_, instance)| instance).collect();
        for instance in ended {
            instance.end();
        }
        self.picks().held.clear();
        if let Some(keys) = &self.keys {
            keys.end_holds();
        }
    }

    /// Answers one request to the scheme from the window `label`, after the checks the module's header lists. The body is taken whole and
    /// wiped once used: a call's tape inside the instance, anything else here.
    pub fn answer(&self, label: &str, request: Request<Vec<u8>>) -> Response<Vec<u8>> {
        let (parts, body) = request.into_parts();
        let mut body = zeroize::Zeroizing::new(body);
        let origin = parts.headers.get(header::ORIGIN).and_then(|origin| origin.to_str().ok()).filter(|origin| is_own_origin(Some(origin)));
        let Some(origin) = origin.filter(|_| label == WINDOW && parts.method == Method::POST) else {
            // No origin is echoed to a page that isn't the app's, so it can't read even the refusal.
            return refused(Refused::Forbidden, None);
        };
        let origin = Some(origin);
        if body.len() > MAX_BODY {
            return refused(Refused::TooLarge, origin);
        }
        let routed = match route(&parts.uri.to_string()) {
            Ok(routed) => routed,
            Err(refusal) => return refused(refusal, origin),
        };
        if matches!(routed, Route::Call(_) | Route::Import(..))
            && let Some(words) = not_the_pages(&body)
        {
            return text(StatusCode::OK, misuse(words), origin);
        }
        match routed {
            Route::Make => match self.make() {
                Some(number) => text(StatusCode::OK, json!({"instance": number}).to_string(), origin),
                None => refused(Refused::Bad, origin),
            },
            Route::Call(number) => match self.instance(number) {
                Some(instance) => text(StatusCode::OK, outcome_text(&instance.call(std::mem::take(&mut *body))), origin),
                None => refused(Refused::Bad, origin),
            },
            Route::Import(number, token) => match (self.instance(number), self.picked(token)) {
                (Some(instance), Some(path)) => {
                    let outcome = instance.import_logins(path.to_string_lossy().into_owned(), std::mem::take(&mut *body));
                    text(StatusCode::OK, outcome_text(&outcome), origin)
                }
                _ => refused(Refused::Bad, origin),
            },
            Route::End(number) => {
                self.end(number);
                text(StatusCode::OK, json!({"ok": true}).to_string(), origin)
            }
            Route::HomeFacts => {
                let answer = self.home_answer.get_or_init(|| self.home.as_ref().map_or_else(|| json!({"mac": false}), |facts| facts()));
                text(StatusCode::OK, answer.to_string(), origin)
            }
            Route::Keys(op) => {
                let Some(keys) = self.keys.as_deref() else {
                    return refused(Refused::Unavailable, origin);
                };
                match keys_answer(keys, op, &body) {
                    Some(answer) => text(StatusCode::OK, answer.to_string(), origin),
                    None => refused(Refused::Bad, origin),
                }
            }
            Route::Shelf(act, name, key) => {
                let Some(store) = self.chats.as_ref() else {
                    return refused(Refused::Unavailable, origin);
                };
                match shelf_answer(store, act, &name, key.as_deref().unwrap_or_default(), &body) {
                    Ok(answer) => text(StatusCode::OK, answer, origin),
                    Err(refusal) => refused(refusal, origin),
                }
            }
        }
    }
}

/// What the store of the chats answers a request: `1`, or for a read `0` (nothing kept) or `1` and the value in base64url. A name the route let
/// through is checked again by the store itself.
fn shelf_answer(store: &Shelf, act: ShelfAct, name: &str, key: &str, body: &[u8]) -> Result<String, Refused> {
    let done = match act {
        ShelfAct::Open => store.open(name),
        ShelfAct::Get => {
            return store
                .get(name, key)
                .map(|found| found.map_or_else(|| String::from("0"), |value| format!("1{}", b64u::encode(&value))))
                .map_err(shelf_refusal);
        }
        ShelfAct::Set => store.set(name, key, body),
        ShelfAct::Remove => store.remove(name, key),
        ShelfAct::Clear => store.clear(name),
    };
    done.map(|()| String::from("1")).map_err(shelf_refusal)
}

const fn shelf_refusal(failed: shelf::Failed) -> Refused {
    match failed {
        shelf::Failed::Name => Refused::Bad,
        shelf::Failed::TooLarge => Refused::TooLarge,
        shelf::Failed::Disk => Refused::Unavailable,
    }
}

/// The operations by which a device's instance prepares, finishes or signs an object of a `type` it is given, with the whole device or with
/// its background key alone.
const SIGNING_OPERATIONS: [&str; 5] = ["device.prepare", "device.finish", "dev.sign", "background.prepare", "background.finish"];

/// The operations a phone alone has a use for (crypto objects spec, rule 382): the way out of the core for the secret that opens a person's
/// chat alerts, sealed to a key the caller names, and the calls that open what it makes. This app's core is the phones' own and has them. A
/// computer has no notification code to keep them for, so here they would only be a compromised page's way to that secret.
const ALERT_OPERATIONS: [&str; 3] = ["talk.seal_alert_keys", "alert.request", "alert.open"];

/// What the page is told when it asks for one.
const PHONES_ONLY: &str = "a chat's alert keys are sealed, and an alert is opened, on a phone alone";

/// Whether the page may make the call `request` (a call's tape) in its instance.
pub fn page_may_call(request: &[u8]) -> bool {
    not_the_pages(request).is_none()
}

/// What the page is told when it may not make the call `request` (a call's tape) in its instance: the preparation, finishing or signing of a
/// home or move statement, a host proof, or one of the home keeper's objects, which only this app's own native code makes
/// (`keys::native_kinds`), and the [`ALERT_OPERATIONS`]. A request that doesn't read is the instance's to refuse.
fn not_the_pages(request: &[u8]) -> Option<&'static str> {
    let call = tape::read(request).ok()?;
    let Tape::Array(items) = &call else { return None };
    let [Tape::Text(operation), Tape::Map(args)] = items.as_slice() else { return None };
    if ALERT_OPERATIONS.contains(&operation.as_str()) {
        return Some(PHONES_ONLY);
    }
    let of_native = matches!(args.get("type"), Some(Tape::Text(kind)) if keys::native_kinds::NATIVE_ONLY.contains(&kind.as_str()));
    (of_native && SIGNING_OPERATIONS.contains(&operation.as_str())).then_some(keys::native_kinds::REFUSED)
}

/// The answer to a call the page may not make: the core's status for a misuse (2) and `words`, as an instance answers one.
fn misuse(words: &str) -> String {
    let mut output = Vec::new();
    let _ = tape::write(&Tape::text(words), &mut output);
    format!("2{}", b64u::encode(&output))
}

/// A body's member as text.
fn member<'a>(body: &'a Value, name: &str) -> Option<&'a str> {
    body.get(name).and_then(Value::as_str)
}

/// A body's member as bytes, sent as base64url.
fn bytes(body: &Value, name: &str) -> Option<zeroize::Zeroizing<Vec<u8>>> {
    member(body, name).and_then(|text| b64u::decode(text).ok()).map(zeroize::Zeroizing::new)
}

/// The keys' synchronous calls, by name, from a JSON body: `None` when the body doesn't hold what the call takes.
pub fn keys_answer(keys: &Keys, op: &str, body: &[u8]) -> Option<Value> {
    let body: Value = if body.is_empty() { json!({}) } else { serde_json::from_slice(body).ok()? };
    if !body.is_object() {
        return None;
    }
    Some(match op {
        "keys/public" => keys.public(member(&body, "alias")?),
        "keys/sign_now" => keys.sign_now(member(&body, "alias")?, &bytes(&body, "message")?),
        "keys/remove" => keys.remove(member(&body, "alias")?),
        "keys/store" => keys.store(member(&body, "name")?, &bytes(&body, "bytes")?),
        "keys/load" => keys.load(member(&body, "name")?),
        "keys/erase" => keys.erase(member(&body, "name")?),
        "keys/biometrics" => keys.biometrics(),
        "keys/software_fallback" => keys.software_fallback(),
        "keys/legacy" => keys.legacy(),
        "keys/asks_person" => keys.asks_person(member(&body, "alias")?),
        "keys/user_verified" => keys.user_verified(member(&body, "alias")?),
        "keys/hold_begin" => keys.hold_begin_for(member(&body, "prompt")?, member(&body, "purpose"), std::time::Instant::now()),
        "keys/hold_end" => keys.hold_end(body.get("handle").and_then(Value::as_u64)?),
        _ => return None,
    })
}

#[cfg(test)]
mod tests;
