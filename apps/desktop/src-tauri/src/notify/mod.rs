//! The system's own notifications, for what your Sylo says while the person isn't looking at the window: the page sees a message, a card or
//! a finished task arrive on its connection while the window isn't focused, and asks for one (`notify_show`). On macOS through
//! `UNUserNotificationCenter` (`macos`), on Windows as a toast under the app's AppUserModelID, which the Start menu shortcut sets (`windows`),
//! and on Linux through `notify-send` when the system has it, else none (`linux`).
//!
//! What a notification says follows the notification-previews value, the phone's own (always on now: Settings has no switch for it, and
//! `apps/app/src/core/notifications/previews.ts` puts it back on if an earlier version left it off;
//! backend API spec rule 109), kept here on this computer and never sent anywhere: on, the notification is titled with their Sylo's name and
//! says what it wrote; off, it says only "Your Sylo" and the fixed words for its kind ("Your Sylo has a message"), whatever the page sent. The
//! setting is read here, at the moment one shows, so no page code decides it. It is on unless the person turns it off, as on the phone.
//!
//! Clicking one shows the window and tells the page its kind with a fixed `sylo:notify` event, so the page opens the conversation (or the
//! person's Tasks) as the phone's tap does. Nothing else of the native side reaches the page, and no notification text is ever logged. On
//! Windows a toast clicked after the app quit starts it first, through its toast activator (`windows`), and the page is told once it listens.
//!
//! A `chat` is a message from a person or a group in the chats with people, which the page decrypted itself (chats spec, rule 54): no push
//! reaches a computer, so while the app runs the page asks for one. It is titled with the person's own name for the contact, or the group's,
//! and says the words only with previews on; off, or with no name or words, it says "New message" and names nobody, as a phone does. It
//! shows whether or not the window is looked at: the page leaves out the chat that is open in front, as a phone shows a chat's alert in front
//! for any other chat. Its `chat` is a number the page made up for the chat in this run, never the chat's name or id, so the system's own store
//! of notifications holds no more than the words previews let through, and a click tells the page only the kind: the page keeps which chat it
//! was. The words pass through here to the system and nowhere else: they are neither kept nor logged.

#[cfg(target_os = "linux")]
mod linux;
#[cfg(target_os = "macos")]
mod macos;
#[cfg(target_os = "windows")]
mod windows;

/// For an uninstaller on Windows: the toast activator's class of a build, removed when it names this program.
#[cfg(target_os = "windows")]
pub use self::windows::forget_activator;

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, PoisonError};

use serde_json::{Value, json};
use tauri::{AppHandle, Manager};

use crate::hands::{copy, log};

/// The setting's file, in the app's data folder.
pub const SETTINGS_FILE: &str = "notifications.json";
/// The longest title: a Sylo's name is 1 to 40 code points (backend API spec, rule 111).
const MAX_TITLE: usize = 40;
/// The longest text: a message notice's item holds up to 240 code points, a card's or a task's line 160.
const MAX_MESSAGE: usize = 240;
const MAX_LINE: usize = 160;
/// The longest chat id: a side chat's id, as the client protocol makes them.
const MAX_CHAT: usize = 64;

/// What a notification is about, as the phone's are (backend API spec, rule 109).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    Message,
    Card,
    Task,
    /// A message in a chat with a person or a group (chats spec, rule 54).
    Chat,
}

impl Kind {
    pub fn read(kind: &str) -> Option<Self> {
        match kind {
            "message" => Some(Self::Message),
            "card" => Some(Self::Card),
            "task" => Some(Self::Task),
            "chat" => Some(Self::Chat),
            _ => None,
        }
    }

    pub const fn name(self) -> &'static str {
        match self {
            Self::Message => "message",
            Self::Card => "card",
            Self::Task => "task",
            Self::Chat => "chat",
        }
    }

    /// The fixed words for the kind, the phone's.
    pub fn words(self) -> &'static str {
        copy::template(match self {
            Self::Message => "notify.message",
            Self::Card => "notify.card",
            Self::Task => "notify.task",
            Self::Chat => "notify.chat",
        })
    }

    /// The fixed title for the kind: "Your Sylo" for what your Sylo says, the app's name for a person's message, which names nobody.
    fn fixed_title(self) -> &'static str {
        copy::template(match self {
            Self::Message | Self::Card | Self::Task => "notify.title",
            Self::Chat => "notify.chat_title",
        })
    }

    const fn longest(self) -> usize {
        match self {
            Self::Message | Self::Chat => MAX_MESSAGE,
            Self::Card | Self::Task => MAX_LINE,
        }
    }

    /// What the page hears when the person clicks one: a fixed event per kind, never text of the native side's.
    const fn event(self) -> &'static str {
        match self {
            Self::Message => r#"window.dispatchEvent(new CustomEvent("sylo:notify", { detail: "message" }));"#,
            Self::Card => r#"window.dispatchEvent(new CustomEvent("sylo:notify", { detail: "card" }));"#,
            Self::Task => r#"window.dispatchEvent(new CustomEvent("sylo:notify", { detail: "task" }));"#,
            Self::Chat => r#"window.dispatchEvent(new CustomEvent("sylo:notify", { detail: "chat" }));"#,
        }
    }
}

/// `text` as one notification shows it: control characters (a line break, a tab, a bidirectional override) as spaces, runs of spaces as
/// one, trimmed, and cut to `longest` code points with an ellipsis.
fn clipped(text: &str, longest: usize) -> String {
    let spaced: String = text.chars().map(|c| if c.is_control() || is_bidi_control(c) { ' ' } else { c }).collect();
    let words: Vec<&str> = spaced.split(' ').filter(|word| !word.is_empty()).collect();
    let joined = words.join(" ");
    if joined.chars().count() <= longest {
        return joined;
    }
    let mut cut: String = joined.chars().take(longest.saturating_sub(1)).collect();
    cut.truncate(cut.trim_end().len());
    cut.push('…');
    cut
}

// The characters that reorder the text around them, which could make a notification read as something else.
const fn is_bidi_control(c: char) -> bool {
    matches!(c, '\u{200e}' | '\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
}

/// The chat a notification belongs to: `main`, or a side chat's id as the client protocol makes them; for a `chat`, the number the page gave
/// the chat for this run. Anything else is no chat.
pub fn chat_of(chat: &str) -> Option<String> {
    let fine = !chat.is_empty() && chat.len() <= MAX_CHAT && chat.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_');
    fine.then(|| chat.to_owned())
}

/// What the page asks to show: read strictly, clipped to the phone's limits.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Notice {
    pub kind: Kind,
    /// The Sylo's name.
    pub title: String,
    /// What it wrote, or a card's or a task's line.
    pub body: String,
    pub chat: String,
}

impl Notice {
    pub fn read(kind: &str, title: &str, body: &str, chat: &str) -> Option<Self> {
        let kind = Kind::read(kind)?;
        Some(Self { kind, title: clipped(title, MAX_TITLE), body: clipped(body, kind.longest()), chat: chat_of(chat)? })
    }
}

/// What a notification shows: the words, under the person's setting.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Shown {
    pub kind: Kind,
    pub title: String,
    pub body: String,
    pub chat: String,
}

/// What `notice` shows when previews are `previews`: the name and the words, or only "Your Sylo" (for a `chat`, the app's name) and the fixed
/// words for its kind. A notice with no name or no words shows the fixed ones in their place.
pub fn shown(notice: &Notice, previews: bool) -> Shown {
    let fixed_title = notice.kind.fixed_title();
    let (title, body) = if previews {
        (
            if notice.title.is_empty() { fixed_title.to_owned() } else { notice.title.clone() },
            if notice.body.is_empty() { notice.kind.words().to_owned() } else { notice.body.clone() },
        )
    } else {
        (fixed_title.to_owned(), notice.kind.words().to_owned())
    };
    Shown { kind: notice.kind, title, body, chat: notice.chat.clone() }
}

/// The notification-previews value, kept in the app's data folder. On unless they turned it off; a file that doesn't read counts as never set.
pub struct Settings {
    path: Option<PathBuf>,
    previews: Mutex<bool>,
}

impl Settings {
    pub fn open(dir: Option<&Path>) -> Self {
        let path = dir.map(|dir| dir.join(SETTINGS_FILE));
        let read = path.as_deref().and_then(|path| fs::read_to_string(path).ok()).and_then(|text| serde_json::from_str::<Value>(&text).ok());
        let previews = read.and_then(|value| value.get("previews").and_then(Value::as_bool)).unwrap_or(true);
        Self { path, previews: Mutex::new(previews) }
    }

    pub fn previews(&self) -> bool {
        *self.previews.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Keeps `on`; false when it couldn't be written, and then nothing changed.
    pub fn set_previews(&self, on: bool) -> bool {
        let mut previews = self.previews.lock().unwrap_or_else(PoisonError::into_inner);
        let Some(path) = self.path.as_deref() else { return false };
        let written = path.parent().map_or(Ok(()), fs::create_dir_all).and_then(|()| {
            let temp = path.with_extension(format!("json.{}.tmp", std::process::id()));
            let written = fs::write(&temp, json!({ "previews": on }).to_string()).and_then(|()| fs::rename(&temp, path));
            if written.is_err() {
                let _ = fs::remove_file(&temp);
            }
            written
        });
        if written.is_ok() {
            *previews = on;
        }
        written.is_ok()
    }
}

/// One system's way of showing a notification. `id` is new for each.
trait System: Send + Sync {
    fn show(&self, shown: &Shown, id: u64) -> bool;
}

/// What the commands reach: the setting, the system's notifications, and the limit on how many.
pub struct Notifications {
    settings: Settings,
    system: Option<Box<dyn System>>,
    next: AtomicU64,
}

impl Notifications {
    /// `notify_show`'s answer for `notice`, while the window is `looked_at` (focused and showing, so the person sees the chat already).
    fn answer(&self, notice: Option<Notice>, looked_at: bool) -> Value {
        let Some(notice) = notice else {
            return json!({"supported": true, "ok": false, "code": "invalid"});
        };
        // a person's message shows in front too: the page left out the chat open there
        if looked_at && notice.kind != Kind::Chat {
            return json!({"supported": true, "ok": true, "shown": false});
        }
        let Some(system) = self.system.as_deref() else {
            return json!({"supported": true, "ok": false, "code": "unavailable"});
        };
        let shown = shown(&notice, self.settings.previews());
        let id = self.next.fetch_add(1, Ordering::Relaxed);
        if system.show(&shown, id) {
            json!({"supported": true, "ok": true, "shown": true})
        } else {
            log::event("notify.failed", &[]);
            json!({"supported": true, "ok": false, "code": "unavailable"})
        }
    }
}

/// Starts the system's notifications for the app, with the setting from its data folder.
pub fn start(handle: &AppHandle) {
    let dir = handle.path().app_data_dir().ok();
    let system = system(handle);
    if system.is_none() {
        log::event("notify.unavailable", &[]);
    }
    handle.manage(Arc::new(Notifications { settings: Settings::open(dir.as_deref()), system, next: AtomicU64::new(0) }));
}

#[cfg(target_os = "macos")]
fn system(handle: &AppHandle) -> Option<Box<dyn System>> {
    macos::Center::start(handle).map(|center| Box::new(center) as Box<dyn System>)
}

#[cfg(target_os = "windows")]
fn system(handle: &AppHandle) -> Option<Box<dyn System>> {
    Some(Box::new(self::windows::Toasts::new(handle)))
}

#[cfg(target_os = "linux")]
fn system(handle: &AppHandle) -> Option<Box<dyn System>> {
    linux::Sender::find(handle).map(|sender| Box::new(sender) as Box<dyn System>)
}

/// The person clicked a notification of `kind`: the window shows, and the page opens its place.
fn opened(handle: &AppHandle, kind: Kind) {
    let shown = handle.clone();
    let _ = handle.run_on_main_thread(move || {
        crate::window::on(&shown, crate::window::Event::Open);
        if let Some(window) = shown.get_webview_window("main") {
            let _ = window.eval(kind.event());
        }
    });
}

/// Whether the person is looking at the window: it shows and has the focus.
fn looked_at(handle: &AppHandle) -> bool {
    handle.get_webview_window("main").is_some_and(|window| window.is_visible().unwrap_or(false) && window.is_focused().unwrap_or(false))
}

fn notifications(handle: &AppHandle) -> Option<Arc<Notifications>> {
    handle.try_state::<Arc<Notifications>>().map(|notifications| Arc::clone(notifications.inner()))
}

fn unavailable() -> Value {
    json!({"supported": true, "ok": false, "code": "unavailable"})
}

/// `notify_show`: shows a notification unless the person is looking at the window (a `chat` shows either way). Its words follow the previews
/// value, read here.
#[tauri::command]
pub async fn notify_show(handle: AppHandle, kind: String, title: String, body: String, chat: String) -> Value {
    #[cfg(target_os = "windows")]
    self::windows::page_asked(&handle);
    let answered = tauri::async_runtime::spawn_blocking(move || {
        let Some(notifications) = notifications(&handle) else { return unavailable() };
        notifications.answer(Notice::read(&kind, &title, &body, &chat), looked_at(&handle))
    })
    .await;
    answered.unwrap_or_else(|_| unavailable())
}

/// `notify_previews_get`: whether notifications say what your Sylo wrote.
#[tauri::command]
pub async fn notify_previews_get(handle: AppHandle) -> Value {
    // The page's first ask, from the mount that puts its listener for clicks up (apps/app/src/session/SessionBridge.tsx): a held click is told.
    #[cfg(target_os = "windows")]
    self::windows::page_asked(&handle);
    match notifications(&handle) {
        Some(notifications) => json!({"supported": true, "ok": true, "previews": notifications.settings.previews()}),
        None => unavailable(),
    }
}

/// `notify_previews_set`: turns it on or off. Either way is the person's own choice about their own screen, so it applies at once.
#[tauri::command]
pub async fn notify_previews_set(handle: AppHandle, previews: bool) -> Value {
    #[cfg(target_os = "windows")]
    self::windows::page_asked(&handle);
    let answered = tauri::async_runtime::spawn_blocking(move || {
        let Some(notifications) = notifications(&handle) else { return unavailable() };
        if notifications.settings.set_previews(previews) {
            log::event("notify.previews", &[("on", u64::from(previews))]);
            json!({"supported": true, "ok": true, "previews": previews})
        } else {
            json!({"supported": true, "ok": false, "code": "not_saved"})
        }
    })
    .await;
    answered.unwrap_or_else(|_| unavailable())
}

/// A toast's XML (Windows): the two lines of the generic template, every character of the words escaped, so none is read as markup.
#[cfg(any(target_os = "windows", test))]
pub fn toast_xml(shown: &Shown) -> String {
    let escaped = |text: &str| {
        text.chars().fold(String::new(), |mut out, c| {
            match c {
                '&' => out.push_str("&amp;"),
                '<' => out.push_str("&lt;"),
                '>' => out.push_str("&gt;"),
                '"' => out.push_str("&quot;"),
                '\'' => out.push_str("&apos;"),
                c => out.push(c),
            }
            out
        })
    };
    format!(
        r#"<toast launch="{kind}"><visual><binding template="ToastGeneric"><text hint-maxLines="1">{title}</text><text>{body}</text></binding></visual></toast>"#,
        kind = shown.kind.name(),
        title = escaped(&shown.title),
        body = escaped(&shown.body),
    )
}

/// A notification body as the freedesktop servers read it (Linux): most take a little markup in it, so `&`, `<` and `>` are escaped and show
/// as themselves.
#[cfg(any(target_os = "linux", test))]
pub fn markup_escaped(text: &str) -> String {
    text.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;")
}

/// `notify-send`'s arguments for `shown` (Linux): the app's name and its menu entry, a default action when it waits for a click, and the
/// words after `--`, so a title that starts with a dash is never read as an option.
#[cfg(any(target_os = "linux", test))]
pub fn notify_send_args(shown: &Shown, app_name: &str, identifier: &str, waits: bool) -> Vec<String> {
    let mut args = vec![format!("--app-name={app_name}"), format!("--hint=string:desktop-entry:{identifier}")];
    if waits {
        args.push(format!("--action=default={}", copy::template("notify.open")));
        args.push(String::from("--wait"));
    }
    args.extend([String::from("--"), shown.title.clone(), markup_escaped(&shown.body)]);
    args
}

/// The copy keys this module shows.
#[cfg(test)]
pub(crate) fn copy_keys() -> Vec<(String, Vec<&'static str>)> {
    ["notify.title", "notify.message", "notify.card", "notify.task", "notify.open", "notify.chat_title", "notify.chat"]
        .into_iter()
        .map(|key| (String::from(key), Vec::new()))
        .collect()
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::sync::atomic::AtomicU64;
    use std::sync::{Arc, Mutex, PoisonError};

    use serde_json::json;

    use super::{Kind, Notice, Notifications, SETTINGS_FILE, Settings, Shown, System, chat_of, clipped, markup_escaped, notify_send_args, shown, toast_xml};
    use crate::hands::log;
    use crate::hands::testing::TempDir;

    fn notice(kind: &str, body: &str) -> Notice {
        Notice::read(kind, "Hedgie", body, "main").expect("a notice")
    }

    #[test]
    fn with_previews_on_it_says_what_your_sylo_wrote() {
        let on = shown(&notice("message", "Your table at Nopi is booked for 8."), true);
        assert_eq!((on.title.as_str(), on.body.as_str()), ("Hedgie", "Your table at Nopi is booked for 8."));
        let card = shown(&notice("card", "Pay £42 to Thames Water?"), true);
        assert_eq!(card.body, "Pay £42 to Thames Water?");
    }

    #[test]
    fn with_previews_off_it_says_only_the_fixed_words() {
        for (kind, words) in [("message", "Your Sylo has a message"), ("card", "Your Sylo needs you"), ("task", "Your Sylo finished a task")] {
            let off = shown(&notice(kind, "Your table at Nopi is booked for 8."), false);
            assert_eq!(off.title, "Your Sylo", "not even the name");
            assert_eq!(off.body, words);
            assert!(!format!("{off:?}").contains("Nopi"));
            assert!(!format!("{off:?}").contains("Hedgie"));
        }
    }

    #[test]
    fn a_notice_without_words_shows_the_fixed_ones() {
        let empty = shown(&Notice::read("task", "", "   ", "main").expect("a notice"), true);
        assert_eq!((empty.title.as_str(), empty.body.as_str()), ("Your Sylo", "Your Sylo finished a task"));
    }

    #[test]
    fn a_notice_is_read_strictly_and_clipped() {
        assert_eq!(Notice::read("email", "Hedgie", "Hi", "main"), None, "only the four kinds");
        assert_eq!(Notice::read("message", "Hedgie", "Hi", "../etc"), None, "a chat is an id");
        assert_eq!(Notice::read("message", "Hedgie", "Hi", ""), None);
        assert_eq!(chat_of("side_7f3a-2"), Some(String::from("side_7f3a-2")));
        assert_eq!(chat_of(&"a".repeat(65)), None);
        let long = Notice::read("message", &"N".repeat(80), &"word ".repeat(100), "main").expect("a notice");
        assert_eq!(long.title.chars().count(), 40);
        assert_eq!(long.body.chars().count(), 240);
        assert!(long.body.ends_with('…'));
        assert_eq!(notice("card", &"x".repeat(400)).body.chars().count(), 160);
        assert_eq!(clipped("line one\nline\ttwo\u{202e}evil  ", 240), "line one line two evil");
    }

    #[test]
    fn a_toast_escapes_every_word() {
        let toast = toast_xml(&Shown {
            kind: Kind::Message,
            title: String::from("Hedgie"),
            body: String::from(r#"</text><image src="https://example.com/x.png"/> & "you" 'me'"#),
            chat: String::from("main"),
        });
        assert_eq!(
            toast,
            concat!(
                r#"<toast launch="message"><visual><binding template="ToastGeneric"><text hint-maxLines="1">Hedgie</text>"#,
                r#"<text>&lt;/text&gt;&lt;image src=&quot;https://example.com/x.png&quot;/&gt; &amp; &quot;you&quot; &apos;me&apos;</text>"#,
                "</binding></visual></toast>"
            )
        );
        assert_eq!(markup_escaped("<b>5 & 6</b>"), "&lt;b&gt;5 &amp; 6&lt;/b&gt;");
    }

    #[test]
    fn notify_send_reads_every_word_as_words() {
        let shown = Shown { kind: Kind::Card, title: String::from("--help"), body: String::from("<b>Pay</b> & go"), chat: String::from("main") };
        assert_eq!(
            notify_send_args(&shown, "Sylo", "im.sylo.desktop", true),
            [
                "--app-name=Sylo",
                "--hint=string:desktop-entry:im.sylo.desktop",
                "--action=default=Open",
                "--wait",
                "--",
                "--help",
                "&lt;b&gt;Pay&lt;/b&gt; &amp; go"
            ]
        );
        assert_eq!(notify_send_args(&shown, "Sylo Staging", "im.sylo.desktop.staging", false)[2], "--", "no action when it doesn't wait");
    }

    #[test]
    fn the_setting_is_on_until_turned_off_and_kept() {
        let dir = TempDir::new("notify-settings");
        let settings = Settings::open(Some(dir.path()));
        assert!(settings.previews(), "on unless the person turns it off, as on the phone");
        assert!(settings.set_previews(false));
        assert!(!Settings::open(Some(dir.path())).previews(), "kept across launches");
        fs::write(dir.path().join(SETTINGS_FILE), "not json").expect("written");
        assert!(Settings::open(Some(dir.path())).previews(), "a file that doesn't read counts as never set");
        let nowhere = Settings::open(None);
        assert!(!nowhere.set_previews(false), "nowhere to keep it: nothing changes");
        assert!(nowhere.previews());
    }

    #[derive(Default)]
    struct Recorded(Mutex<Vec<Shown>>);

    impl System for Arc<Recorded> {
        fn show(&self, shown: &Shown, _: u64) -> bool {
            self.0.lock().unwrap_or_else(PoisonError::into_inner).push(shown.clone());
            true
        }
    }

    fn notifications(dir: &TempDir, recorded: &Arc<Recorded>) -> Notifications {
        Notifications { settings: Settings::open(Some(dir.path())), system: Some(Box::new(Arc::clone(recorded))), next: AtomicU64::new(0) }
    }

    #[test]
    fn the_setting_is_read_as_each_one_shows() {
        let dir = TempDir::new("notify-answer");
        let recorded = Arc::new(Recorded::default());
        let notifications = notifications(&dir, &recorded);
        assert_eq!(notifications.answer(Some(notice("message", "The code is 4821")), false), json!({"supported": true, "ok": true, "shown": true}));
        assert!(notifications.settings.set_previews(false));
        notifications.answer(Some(notice("message", "The code is 4821")), false);
        let shown = recorded.0.lock().unwrap_or_else(PoisonError::into_inner).clone();
        assert_eq!(shown[0].body, "The code is 4821");
        assert_eq!(shown[1].body, "Your Sylo has a message", "turned off: the words stay off the screen");
    }

    #[test]
    fn nothing_shows_while_the_person_looks_at_the_window() {
        let dir = TempDir::new("notify-looked");
        let recorded = Arc::new(Recorded::default());
        let notifications = notifications(&dir, &recorded);
        assert_eq!(notifications.answer(Some(notice("message", "Hi")), true), json!({"supported": true, "ok": true, "shown": false}));
        assert!(recorded.0.lock().unwrap_or_else(PoisonError::into_inner).is_empty());
        assert_eq!(notifications.answer(None, false), json!({"supported": true, "ok": false, "code": "invalid"}));
        let without = Notifications { system: None, ..self::notifications(&dir, &recorded) };
        assert_eq!(without.answer(Some(notice("message", "Hi")), false)["code"], json!("unavailable"));
    }

    fn chat(title: &str, body: &str) -> Notice {
        Notice::read("chat", title, body, "people-3").expect("a chat's notice")
    }

    #[test]
    fn a_chat_is_titled_by_the_person_and_says_the_words_only_with_previews_on() {
        let on = shown(&chat("Kim Ortega", "The door code is 4821"), true);
        assert_eq!((on.kind, on.title.as_str(), on.body.as_str()), (Kind::Chat, "Kim Ortega", "The door code is 4821"));
        let off = shown(&chat("Kim Ortega", "The door code is 4821"), false);
        assert_eq!((off.title.as_str(), off.body.as_str()), ("Sylo", "New message"), "off: names nobody, as a phone");
        assert!(!format!("{off:?}").contains("4821"));
        assert!(!format!("{off:?}").contains("Kim"));
        let nameless = shown(&chat("", ""), true);
        assert_eq!((nameless.title.as_str(), nameless.body.as_str()), ("Sylo", "New message"), "no name and no words: the fixed ones");
        let wordless = shown(&chat("Kim Ortega", ""), true);
        assert_eq!((wordless.title.as_str(), wordless.body.as_str()), ("Kim Ortega", "New message"));
        assert_eq!(chat("Kim", &"word ".repeat(1000)).body.chars().count(), 240, "a long message is clipped as your Sylo's are");
        assert_eq!(Notice::read("chat", "Kim", "Hi", "g.abc/../x"), None, "a chat's number is an id like any");
        assert_eq!(Kind::Chat.event(), r#"window.dispatchEvent(new CustomEvent("sylo:notify", { detail: "chat" }));"#);
        assert!(toast_xml(&on).starts_with(r#"<toast launch="chat">"#), "a click names only the kind");
    }

    #[test]
    fn a_chat_shows_while_the_window_is_looked_at_as_the_page_left_out_the_chat_in_front() {
        let dir = TempDir::new("notify-chat-front");
        let recorded = Arc::new(Recorded::default());
        let notifications = notifications(&dir, &recorded);
        assert_eq!(notifications.answer(Some(chat("Kim", "Hi")), true), json!({"supported": true, "ok": true, "shown": true}));
        assert_eq!(notifications.answer(Some(notice("message", "Hi")), true)["shown"], json!(false), "your Sylo's still don't");
        assert_eq!(recorded.0.lock().unwrap_or_else(PoisonError::into_inner).len(), 1);
    }

    struct Refused;

    impl System for Refused {
        fn show(&self, _: &Shown, _: u64) -> bool {
            false
        }
    }

    #[test]
    fn a_chat_s_words_and_name_reach_the_system_and_never_the_log() {
        let dir = TempDir::new("notify-chat-log");
        let recorded = Arc::new(Recorded::default());
        let notifications = notifications(&dir, &recorded);
        let before = log::written().len();
        assert_eq!(notifications.answer(Some(chat("Kim Ortega", "The door code is 4821")), false)["shown"], json!(true));
        let refused = Notifications { system: Some(Box::new(Refused)), ..self::notifications(&dir, &recorded) };
        assert_eq!(refused.answer(Some(chat("Kim Ortega", "The door code is 4821")), false)["code"], json!("unavailable"));
        let shown = recorded.0.lock().unwrap_or_else(PoisonError::into_inner).clone();
        assert_eq!((shown[0].title.as_str(), shown[0].body.as_str()), ("Kim Ortega", "The door code is 4821"), "the system gets them");
        let lines = log::written()[before..].to_vec();
        assert_eq!(lines, ["notify.failed"], "a failure is logged, by its name alone");
        for line in &lines {
            assert!(!line.contains("4821") && !line.contains("Kim") && !line.contains("people-3"), "{line}");
        }
    }

    // Change `host-unpaced`: no count of notifications in a minute. Far past the old twenty, every one shows.
    #[test]
    fn a_flood_is_not_held_back() {
        let dir = TempDir::new("notify-flood");
        let recorded = Arc::new(Recorded::default());
        let notifications = notifications(&dir, &recorded);
        for number in 0..500 {
            assert_eq!(notifications.answer(Some(notice("message", "Hi")), false)["shown"], json!(true), "notification {number}");
        }
    }
}
