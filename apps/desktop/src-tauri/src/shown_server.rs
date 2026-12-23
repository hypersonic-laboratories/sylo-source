//! The server of the person's own the window is on, shown where the page can't paint over it: the window's title (the taskbar and Alt-Tab, the
//! system's own bar where it draws one, and a Mac's window lists, as its bar hides the title) and the tray's menu and tooltip (`tray`). The page
//! says which, through `device`'s `window_server`, once its pin is known and at each change. What it sends is untrusted text painted here, so only
//! an `https` origin's host and port, in ASCII, and the first group of the server's code are taken; anything else shows as a server with no name,
//! never as none. Held in memory alone for the life of the process, and back to none whenever the page loads again: until the page has spoken,
//! the window and the tray show what they show with no server of the person's own.

use std::sync::{Mutex, PoisonError};

use serde_json::Value;
use tauri::{AppHandle, Manager, Runtime};

use crate::hands::copy;

/// The longest address shown, its port included: a longer one shows as a server with no name, so the tooltip always has room for it whole.
pub const ADDRESS_MAX: usize = 80;
/// The longest origin read at all, as the page's own check of a pin caps it.
const ORIGIN_MAX: usize = 255;
/// One group of the server's code, as the app's own code gives it: five of the pairing code's characters (no 0, 1, I or O).
const GROUP_LEN: usize = 5;
const GROUP_ALPHABET: &[u8] = b"23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
/// What Windows shows of a tray icon's tooltip, in UTF-16 units: NOTIFYICONDATAW's 128, less the terminator.
pub const TOOLTIP_MAX: usize = 127;
/// Between the tray's label and the server's line in its tooltip.
const JOIN: &str = " · ";
/// The only window whose page may say it.
const WINDOW: &str = "main";

/// The server the window is on, as this side shows it.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub enum Server {
    /// No server of the person's own, or the page hasn't said: the title and the tray as they always were.
    #[default]
    None,
    /// A server the page named in words this side takes: its address and its code's first group.
    Named { address: String, group: String },
    /// A server the page said the window is on, in words this side won't paint.
    Unnamed,
}

/// What the page said: nothing or `null` for no server of the person's own; otherwise a server, named only when the word is exactly
/// `{"origin": <an https origin>, "group": <the code's first group>}` and both pass `address` and `group`.
pub fn read(said: Option<&Value>) -> Server {
    match said {
        None | Some(Value::Null) => Server::None,
        Some(said) => named(said).unwrap_or(Server::Unnamed),
    }
}

fn named(said: &Value) -> Option<Server> {
    let fields = said.as_object().filter(|fields| fields.len() == 2)?;
    let address = address(fields.get("origin")?.as_str()?)?;
    let group = group(fields.get("group")?.as_str()?)?;
    Some(Server::Named { address, group })
}

/// The address an `https` origin is shown by: its host in ASCII, so an internationalised name shows as its punycode and a look-alike as what it is,
/// and its port unless it is 443. None for anything else: another scheme, a path, a query, a fragment, a user, a percent sign, a control, a space,
/// a bidirectional or invisible character, or past `ADDRESS_MAX`.
pub fn address(origin: &str) -> Option<String> {
    if origin.len() > ORIGIN_MAX || origin.chars().any(unpaintable) {
        return None;
    }
    let authority = origin.strip_prefix("https://")?;
    if authority.is_empty() || authority.contains(['/', '?', '#', '@', '\\', '%']) {
        return None;
    }
    // The URL standard's own reading, as the web view's: the host it would reach, its name mapped and put in punycode.
    let url = tauri::Url::parse(origin).ok()?;
    if url.scheme() != "https" || !url.username().is_empty() || url.password().is_some() || url.path() != "/" || url.query().is_some() {
        return None;
    }
    let host = url.host_str()?;
    let shown = url.port().map_or_else(|| host.to_owned(), |port| format!("{host}:{port}"));
    let plain = shown.bytes().all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || b".-:[]".contains(&byte));
    (plain && shown.len() <= ADDRESS_MAX && host.bytes().any(|byte| byte.is_ascii_alphanumeric())).then_some(shown)
}

/// A character that changes how the words around it are drawn, or draws nothing: a control, a space, a bidirectional mark, embedding or isolate,
/// a joiner, a variation selector, a tag or another invisible format character.
fn unpaintable(c: char) -> bool {
    c.is_control()
        || c.is_whitespace()
        || matches!(
            c,
            '\u{00AD}'
                | '\u{034F}'
                | '\u{061C}'
                | '\u{115F}'
                | '\u{1160}'
                | '\u{17B4}'
                | '\u{17B5}'
                | '\u{180B}'..='\u{180F}'
                | '\u{200B}'..='\u{200F}'
                | '\u{202A}'..='\u{202E}'
                | '\u{2060}'..='\u{206F}'
                | '\u{3164}'
                | '\u{FE00}'..='\u{FE0F}'
                | '\u{FEFF}'
                | '\u{FFA0}'
                | '\u{FFF0}'..='\u{FFFB}'
                | '\u{E0000}'..='\u{E0FFF}'
        )
}

/// The first group of the server's code, only in the shape the app's own code gives it.
pub fn group(said: &str) -> Option<String> {
    (said.len() == GROUP_LEN && said.bytes().all(|byte| GROUP_ALPHABET.contains(&byte))).then(|| said.to_owned())
}

/// The window's title for the build named `product`: that name alone with no server of the person's own, as it always was.
pub fn title(product: &str, server: &Server) -> String {
    match server {
        Server::None => product.to_owned(),
        Server::Named { address, group } => copy::fill("server.title", &[("app", product), ("address", address), ("group", group)]),
        Server::Unnamed => copy::fill("server.title_unnamed", &[("app", product)]),
    }
}

/// The tray's line for the server, with its status lines; none with no server of the person's own.
pub fn line(server: &Server) -> Option<String> {
    match server {
        Server::None => None,
        Server::Named { address, group } => Some(copy::fill("server.line", &[("address", address), ("group", group)])),
        Server::Unnamed => Some(String::from(copy::template("server.line_unnamed"))),
    }
}

/// The tray's label (Windows' tooltip, which Narrator reads, and what VoiceOver reads on a Mac) with the server's `line` after it. Where both would
/// pass what Windows shows of a tooltip, the label is cut short and the line kept whole, so the address is never what is cut. With no line, the
/// label exactly as it was.
pub fn labelled(label: &str, line: Option<&str>) -> String {
    let Some(line) = line else {
        return label.to_owned();
    };
    let tail = format!("{JOIN}{line}");
    let room = TOOLTIP_MAX.saturating_sub(units(&tail));
    if units(label) <= room {
        return format!("{label}{tail}");
    }
    let mut cut = String::new();
    for character in label.chars() {
        // The ellipsis takes one unit of the room.
        if units(&cut) + character.len_utf16() + 1 > room {
            break;
        }
        cut.push(character);
    }
    format!("{}…{tail}", cut.trim_end())
}

fn units(text: &str) -> usize {
    text.encode_utf16().count()
}

/// Whether the webview `label` may say the server: the window `main`'s page alone, never a tab of the built-in browser.
pub fn may_tell(label: &str) -> bool {
    label == WINDOW
}

/// The server shown now, which the app holds from its start, before the page can speak, with the build's name that titles the window: main.rs
/// hands it in, as it titles the window with it.
#[derive(Debug)]
pub struct Shown {
    product: String,
    server: Mutex<Server>,
}

impl Shown {
    pub fn new(product: String) -> Self {
        Self { product, server: Mutex::new(Server::None) }
    }

    pub fn now(&self) -> Server {
        self.server.lock().unwrap_or_else(PoisonError::into_inner).clone()
    }

    /// Holds `next`; false when it is what is shown already, so nothing is drawn again.
    pub fn hold(&self, next: Server) -> bool {
        let mut now = self.server.lock().unwrap_or_else(PoisonError::into_inner);
        if *now == next {
            return false;
        }
        *now = next;
        true
    }

    /// The window's title for the server held now.
    pub fn title(&self) -> String {
        title(&self.product, &self.now())
    }
}

/// The server the app shows now; none before its state is made.
pub fn now<R: Runtime>(handle: &AppHandle<R>) -> Server {
    handle.try_state::<Shown>().map_or_else(Server::default, |shown| shown.now())
}

/// Shows `next` in the window `main`'s title and in the tray, from any thread. Each draws the server as it is when it runs, so the last word wins
/// whatever thread said it; nothing is touched when `next` is what is shown, which keeps an install with no server of its own exactly as it was.
pub fn show<R: Runtime>(handle: &AppHandle<R>, next: Server) {
    let Some(shown) = handle.try_state::<Shown>() else {
        return;
    };
    if !shown.hold(next) {
        return;
    }
    let titled = handle.clone();
    let _ = handle.run_on_main_thread(move || {
        if let (Some(window), Some(shown)) = (titled.get_webview_window(WINDOW), titled.try_state::<Shown>()) {
            let _ = window.set_title(&shown.title());
        }
    });
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    crate::tray::server_moved(handle);
}

/// What the window `main` does as a page starts loading in it (main.rs `on_page_load`): the new page hasn't said its server, so none is shown
/// until it does.
pub fn page_started<R: Runtime>(handle: &AppHandle<R>) {
    show(handle, Server::None);
}

/// The copy keys this module shows, with the placeholders it fills in each.
#[cfg(test)]
pub(crate) fn copy_keys() -> Vec<(String, Vec<&'static str>)> {
    vec![
        (String::from("server.line"), vec!["address", "group"]),
        (String::from("server.line_unnamed"), Vec::new()),
        (String::from("server.title"), vec!["app", "address", "group"]),
        (String::from("server.title_unnamed"), vec!["app"]),
    ]
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use tauri::Manager;

    use super::{ADDRESS_MAX, Server, Shown, TOOLTIP_MAX, address, group, labelled, line, may_tell, now, page_started, read, show, title, units};

    fn named(address: &str, group: &str) -> Server {
        Server::Named { address: address.to_owned(), group: group.to_owned() }
    }

    #[test]
    fn an_origin_is_shown_by_its_host_and_port_alone() {
        for (origin, shown) in [
            ("https://example.com", "example.com"),
            ("https://sylo.example.com:8443", "sylo.example.com:8443"),
            ("https://example.com:443", "example.com"),
            ("https://Example.COM", "example.com"),
            ("https://192.0.2.7:8443", "192.0.2.7:8443"),
            ("https://[2001:db8::1]:8443", "[2001:db8::1]:8443"),
            ("https://example.com.", "example.com."),
        ] {
            assert_eq!(address(origin).as_deref(), Some(shown), "{origin}");
        }
    }

    #[test]
    fn an_internationalised_name_is_shown_in_ascii_so_a_look_alike_shows_as_what_it_is() {
        assert_eq!(address("https://bücher.example").as_deref(), Some("xn--bcher-kva.example"));
        // A Cyrillic "а" in place of the Latin one.
        let looks_like = address("https://\u{0430}pple.example").expect("a name");
        assert!(looks_like.starts_with("xn--") && looks_like != "apple.example", "{looks_like}");
        assert_eq!(address("https://xn--bcher-kva.example").as_deref(), Some("xn--bcher-kva.example"), "the page's own form, as its pin keeps it");
    }

    #[test]
    fn anything_but_an_https_origin_is_refused() {
        for origin in [
            "",
            "example.com",
            "http://example.com",
            "wss://example.com",
            "javascript:alert(1)",
            "https://",
            "https:example.com",
            "HTTPS://example.com",
            "https://example.com/",
            "https://example.com/connect",
            "https://example.com?x=1",
            "https://example.com#x",
            "https://someone@example.com",
            "https://someone:secret@example.com",
            "https://exa%6Dple.com",
            "https://example.com\\evil.example",
            "https://example.com:99999",
            "https://example.com:http",
            "https://.",
            "https://[]",
        ] {
            assert_eq!(address(origin), None, "{origin:?}");
        }
    }

    #[test]
    fn a_control_space_bidirectional_or_invisible_character_is_refused() {
        // Controls, spaces, a soft hyphen, the bidirectional marks, embeddings and isolates, joiners, a variation selector, the byte order mark, a tag.
        const ODD: &str =
            "\0\u{7}\t\n\r \u{85}\u{A0}\u{AD}\u{61C}\u{200B}\u{200D}\u{200E}\u{200F}\u{202A}\u{202E}\u{2066}\u{2069}\u{2060}\u{3000}\u{FE0F}\u{FEFF}\u{E0041}";
        for odd in ODD.chars() {
            let origin = format!("https://exa{odd}mple.com");
            assert_eq!(address(&origin), None, "{odd:?}");
            assert_eq!(address(&format!("https://example.com{odd}")), None, "{odd:?} at the end");
        }
    }

    #[test]
    fn an_address_past_the_cap_is_refused() {
        // A name of `length` in labels of ten characters at most, as a DNS name's are under its own limit.
        let name = |length: usize| {
            let mut name = String::new();
            while name.len() + 10 < length {
                name.push_str("abcdefghi.");
            }
            name.push_str(&"z".repeat(length - name.len()));
            name
        };
        assert_eq!(address(&format!("https://{}", name(ADDRESS_MAX))), Some(name(ADDRESS_MAX)));
        assert_eq!(address(&format!("https://{}", name(ADDRESS_MAX + 1))), None);
        assert_eq!(address(&format!("https://{}:8443", name(ADDRESS_MAX - 5))), Some(format!("{}:8443", name(ADDRESS_MAX - 5))));
        assert_eq!(address(&format!("https://{}:8443", name(ADDRESS_MAX - 4))), None, "the port counts");
        assert_eq!(address(&format!("https://{}", "a.".repeat(200))), None, "an origin past what the page keeps is not read");
    }

    #[test]
    fn a_group_is_five_of_the_codes_characters_and_nothing_else() {
        assert_eq!(group("K7MPQ").as_deref(), Some("K7MPQ"));
        assert_eq!(group("23456").as_deref(), Some("23456"));
        for bad in ["", "K7MP", "K7MPQ9", "k7mpq", "K7MPO", "K7MP1", "K7MPI", "K7MP0", "K7MPQ-9WX4J", "K7MP ", "K7MP\u{200E}", "ＫＭＰＱ７", "K7-PQ"] {
            assert_eq!(group(bad), None, "{bad:?}");
        }
    }

    #[test]
    fn the_page_names_a_server_or_none_and_anything_malformed_is_a_server_with_no_name() {
        assert_eq!(read(None), Server::None);
        assert_eq!(read(Some(&json!(null))), Server::None);
        assert_eq!(read(Some(&json!({"origin": "https://example.com:8443", "group": "K7MPQ"}))), named("example.com:8443", "K7MPQ"));
        for bad in [
            json!({"origin": "http://example.com", "group": "K7MPQ"}),
            json!({"origin": "https://example.com/", "group": "K7MPQ"}),
            json!({"origin": "https://example.com", "group": "k7mpq"}),
            json!({"origin": "https://example.com"}),
            json!({"group": "K7MPQ"}),
            json!({"origin": "https://example.com", "group": "K7MPQ", "title": "Sylo · your bank"}),
            json!({"origin": 7, "group": "K7MPQ"}),
            json!({"origin": "https://example.com", "group": ["K7MPQ"]}),
            json!({}),
            json!("https://example.com"),
            json!(["https://example.com", "K7MPQ"]),
            json!(true),
            json!(0),
        ] {
            assert_eq!(read(Some(&bad)), Server::Unnamed, "{bad}");
        }
    }

    #[test]
    fn no_server_shows_todays_title_and_tray_exactly() {
        for product in ["Sylo", "Sylo Staging", "Sylo Dev"] {
            assert_eq!(title(product, &Server::None), product);
        }
        assert_eq!(line(&Server::None), None);
        let long = format!("Sylo, Working in {}…", "A very long app name ".repeat(10));
        for label in ["Sylo", "Sylo, Ready", "Sylo, Working in Mail", long.as_str(), ""] {
            assert_eq!(labelled(label, None), label, "not even a long label is cut");
        }
        assert_eq!(Server::default(), Server::None, "what the app shows before the page speaks");
    }

    #[test]
    fn a_server_is_shown_in_these_words() {
        let server = named("sylo.example.com", "K7MPQ");
        assert_eq!(title("Sylo", &server), "Sylo · sylo.example.com · K7MPQ");
        assert_eq!(title("Sylo Staging", &server), "Sylo Staging · sylo.example.com · K7MPQ");
        assert_eq!(line(&server).as_deref(), Some("Your server: sylo.example.com · K7MPQ"));
        assert_eq!(labelled("Sylo, Ready", line(&server).as_deref()), "Sylo, Ready · Your server: sylo.example.com · K7MPQ");
        assert_eq!(title("Sylo", &Server::Unnamed), "Sylo · your server");
        assert_eq!(line(&Server::Unnamed).as_deref(), Some("Your server: its address can't be shown"));
    }

    #[test]
    fn a_tooltip_too_long_cuts_the_label_and_never_the_address() {
        let address = format!("{}.example", "a".repeat(ADDRESS_MAX - ".example".len()));
        let server = named(&address, "ZZZZZ");
        let shown = line(&server).expect("a line");
        for app in
            ["Mail", "Microsoft Outlook (new) for Windows, the one with the long name", "日本語のアプリの名前がとても長い場合でも切れる 🦔🦔🦔🦔🦔🦔🦔🦔"]
        {
            let label = format!("Sylo, Working in {app}");
            let tooltip = labelled(&label, Some(&shown));
            assert!(units(&tooltip) <= TOOLTIP_MAX, "{tooltip}: {}", units(&tooltip));
            assert!(tooltip.ends_with(&format!(" · {shown}")), "{tooltip}");
            assert!(tooltip.starts_with("Sylo, Work"), "{tooltip}");
            if units(&label) + units(&shown) + 3 > TOOLTIP_MAX {
                assert!(tooltip.contains("… · Your server: "), "cut where it had to be: {tooltip}");
            } else {
                assert_eq!(tooltip, format!("{label} · {shown}"));
            }
        }
    }

    #[test]
    fn the_shown_server_is_set_changed_and_cleared_and_only_a_change_draws() {
        let shown = Shown::new(String::from("Sylo"));
        assert_eq!(shown.now(), Server::None);
        assert_eq!(shown.title(), "Sylo", "the title as it always was, before the page speaks");
        assert!(!shown.hold(Server::None), "no server, said again: nothing to draw");
        assert!(shown.hold(named("example.com", "K7MPQ")), "set");
        assert!(!shown.hold(named("example.com", "K7MPQ")), "the same server again, as the gate's newer release is");
        assert!(shown.hold(named("moved.example.com", "K7MPQ")), "changed");
        assert_eq!(shown.now(), named("moved.example.com", "K7MPQ"));
        assert!(shown.hold(Server::Unnamed), "a word it won't paint");
        assert_eq!(shown.title(), "Sylo · your server");
        assert!(shown.hold(Server::None), "cleared, as a leave does");
        assert_eq!(shown.now(), Server::None);
        assert_eq!(shown.title(), "Sylo");
        let staging = Shown::new(String::from("Sylo Staging"));
        assert!(staging.hold(named("example.com", "K7MPQ")));
        assert_eq!(staging.title(), "Sylo Staging · example.com · K7MPQ", "titled with the name it was handed");
    }

    #[test]
    fn a_page_that_starts_loading_shows_none_until_it_says_its_server() {
        let app = tauri::test::mock_builder().build(tauri::test::mock_context(tauri::test::noop_assets())).expect("a test app");
        let handle = app.handle();
        page_started(handle);
        assert_eq!(now(handle), Server::None, "before the app holds its state, nothing");
        handle.manage(Shown::new(String::from("Sylo")));
        show(handle, named("example.com", "K7MPQ"));
        assert_eq!(now(handle), named("example.com", "K7MPQ"), "what the page said");
        page_started(handle);
        assert_eq!(now(handle), Server::None, "a page that loads again has said nothing yet");
        show(handle, Server::Unnamed);
        page_started(handle);
        assert_eq!(now(handle), Server::None, "nor a word with no name");
        page_started(handle);
        assert_eq!(now(handle), Server::None);
    }

    #[test]
    fn only_the_main_windows_page_may_say_it() {
        assert!(may_tell("main"));
        for label in ["", "Main", "main ", "browser-1", "tab", "home"] {
            assert!(!may_tell(label), "{label:?}");
        }
        // The command reads the webview's own label, which a tab of the built-in browser has as its own (browser.rs `label`).
        let device = include_str!("device.rs");
        assert!(device.contains("async fn window_server(handle: AppHandle, webview: tauri::Webview, server: Option<Value>) -> Value {"));
        assert!(device.contains("if !crate::shown_server::may_tell(webview.label()) {"));
    }

    #[test]
    fn nothing_of_it_is_written_anywhere() {
        let code = include_str!("shown_server.rs").split("#[cfg(test)]").next().unwrap_or_default();
        for call in ["std::fs", "File::", "write(", "local_data", "app_data_dir", "app_local_data_dir", "store("] {
            assert!(!code.contains(call), "{call}");
        }
    }

    // main.rs wires the reset, and is compiled into no test (window.rs's tests hold the name it hands the state).
    #[test]
    fn each_page_that_starts_in_the_window_resets_it() {
        let main = include_str!("main.rs");
        let handler = main.split(".on_page_load(").nth(1).and_then(|rest| rest.split(".on_new_window(").next()).expect("the page-load handler");
        let started = handler.split("if payload.event() == PageLoadEvent::Started {").nth(1).expect("the start of a load");
        assert!(started.contains("sylo_desktop::shown_server::page_started(shown.app_handle());"), "{started}");
    }
}
