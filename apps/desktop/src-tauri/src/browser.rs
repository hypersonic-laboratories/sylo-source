//! The built-in browser: web pages the person opens beside a coding session, each tab a webview of its own inside the app's window (the page's
//! Browser panel draws the tabs, the address bar and the frame; this module puts the pages in it). Desktop only; a browser tab has its own.
//!
//! A page here is the web, never the app. It loads only `http` and `https` addresses on the internet (`may_browse`): not the app's own
//! addresses, any other scheme, an address with credentials, or a host on this computer or its local network, so a page can't reach the app's
//! commands (Tauri grants them to the app's own address alone, and no capability names a remote one) or anything the network behind the
//! computer serves. A window a page opens loads in the same tab. Nothing of the page reaches the app but its address, its title and whether it
//! is loading, which the panel asks for (`browser_state`). A page gets no microphone or camera: the tab refuses a request for either
//! (`page_permission`), which wry would otherwise grant to any page whenever the system allows the app the device. Nor the screen: the tab's web
//! view refuses it natively before any picker, for every frame (`capture`), or the tab doesn't open.
//!
//! Commands, each answering `{"ok": bool, ...}`:
//!
//! | command           | does                                                                                                   |
//! |-------------------|--------------------------------------------------------------------------------------------------------|
//! | `browser_open`    | a new tab at `url` in the frame `x, y, w, h` (the window's logical points), shown in front of the others |
//! | `browser_show`    | tab `tab` in front, in the frame given; the others hidden                                               |
//! | `browser_hide`    | every tab hidden (the panel closed, or a menu of the page over the frame)                              |
//! | `browser_go`      | tab `tab` goes `back`, `forward`, `reload`, or to an address (`to`)                                     |
//! | `browser_close`   | tab `tab` closed                                                                                       |
//! | `browser_state`   | every tab's address, title and whether it is loading                                                   |
//! | `browser_picture` | a picture of tab `tab`'s page, for the panel to show while a menu covers it (macOS; `browser_picture.rs`) |
//! | `browser_zoom`    | tab `tab`'s page drawn at `scale`, 0.3 to 3                                                            |
//! | `browser_clear`   | the built-in browser's cookies and site data cleared (every tab shares them)                            |

use std::collections::BTreeMap;
use std::net::{IpAddr, Ipv4Addr};
use std::sync::{Arc, Mutex, PoisonError};

use serde_json::{Value, json};
use tauri::webview::{NewWindowResponse, PageLoadEvent, PermissionKind, PermissionResponse, WebviewBuilder};
use tauri::{AppHandle, LogicalPosition, LogicalSize, Manager, Url, Webview, WebviewUrl};

/// The commands this module answers, which `capabilities/browser.json` grants to the window `main` at the app's own address alone.
pub const COMMANDS: &[&str] =
    &["browser_open", "browser_show", "browser_hide", "browser_go", "browser_close", "browser_state", "browser_picture", "browser_zoom", "browser_clear"];

/// The most tabs at once: each is a web view with its own process.
const MAX_TABS: usize = 12;
/// How small and how large a page may be drawn (Zoom in and out in the panel's ⋯).
const ZOOM: (f64, f64) = (0.3, 3.0);
/// What a page is told the browser is, on a Mac: Safari's own words. WebKit's default names no browser, and some sites (Google's search among them) then
/// serve a page made for old browsers.
#[cfg(target_os = "macos")]
const USER_AGENT: &str = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15";

/// What the panel reads of a tab.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
struct Page {
    url: String,
    title: String,
    loading: bool,
    /// The page's icon as an image's data address (`icon_from`), empty until the page has told it.
    icon: String,
    /// The icon changed since the panel last read the tabs: sent once, not with every read (the panel keeps it).
    icon_new: bool,
}

/// The tabs, by their number, in the order they were opened.
#[derive(Default)]
pub struct Tabs {
    next: Mutex<u32>,
    pages: Arc<Mutex<BTreeMap<u32, Page>>>,
}

impl Tabs {
    fn number(&self) -> u32 {
        let mut next = self.next.lock().unwrap_or_else(PoisonError::into_inner);
        *next += 1;
        *next
    }
}

fn label(tab: u32) -> String {
    format!("browser-{tab}")
}

/// Whether a tab may load `url`: the web on the internet, never the app, another scheme, credentials, or this computer and its network.
pub fn may_browse(url: &Url) -> bool {
    if !matches!(url.scheme(), "http" | "https") || !url.username().is_empty() || url.password().is_some() {
        return false;
    }
    let Some(host) = url.host_str() else {
        return false;
    };
    // an IPv6 host is written in brackets; an IP is judged by its network, a name by what it names
    match host.trim_start_matches('[').trim_end_matches(']').parse::<IpAddr>() {
        Ok(ip) => public(ip),
        Err(_) => !local_name(host),
    }
}

/// The scheme a tab's page reports its icon through: a navigation to it is the message, refused before it goes anywhere (`ICON_JS`).
const ICON_SCHEME: &str = "sylo-icon";

/// The largest icon kept (bytes of its data address): a tab's icon is drawn at 14 points.
const ICON_MAX: usize = 96 * 1024;

/// Run in a tab's page once it has loaded: it fetches the page's own icon (the one its head names, else `/favicon.ico`) as the page would, and hands it over as
/// an image's data address by asking to open `sylo-icon:<it>`, which `on_navigation` reads and refuses. The app's own pages never load an address of the web
/// (their policy allows images of the app and data addresses alone), so the icon comes as data the page fetched, not as a request the app makes.
const ICON_JS: &str = r#"(async()=>{try{const l=[...document.querySelectorAll('link[rel~="icon"],link[rel="shortcut icon"],link[rel="apple-touch-icon"]')].find(x=>x.href);const h=l?l.href:location.origin+'/favicon.ico';const r=await fetch(h,{credentials:'omit'});if(!r.ok)return;const b=await r.blob();if(b.size>65536||!/^image\//.test(b.type))return;const d=await new Promise((ok,no)=>{const f=new FileReader();f.onload=()=>ok(f.result);f.onerror=no;f.readAsDataURL(b)});location.href='sylo-icon:'+encodeURIComponent(d)}catch(e){}})()"#;

/// The icon a page reported (`ICON_JS`), when it is one: an image's base64 data address, small enough to keep. Anything else the page sends this way is dropped.
fn icon_from(url: &Url) -> Option<String> {
    if url.scheme() != ICON_SCHEME {
        return None;
    }
    let raw = url.as_str().strip_prefix("sylo-icon:")?;
    if raw.len() > ICON_MAX * 3 {
        return None;
    }
    let data = percent_decode(raw)?;
    let (head, body) = data.split_once(',')?;
    let kind = head.strip_prefix("data:image/")?.strip_suffix(";base64")?;
    let known = matches!(kind, "png" | "x-icon" | "vnd.microsoft.icon" | "svg+xml" | "gif" | "jpeg" | "webp" | "avif");
    let base64 = body.bytes().all(|c| c.is_ascii_alphanumeric() || matches!(c, b'+' | b'/' | b'='));
    (known && base64 && data.len() <= ICON_MAX).then_some(data)
}

/// `%XX` escapes undone (what `encodeURIComponent` wrote); None for a broken escape or text that is not UTF-8.
fn percent_decode(text: &str) -> Option<String> {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            let hex = text.get(i + 1..i + 3)?;
            out.push(u8::from_str_radix(hex, 16).ok()?);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

/// A name that is this computer, the app's own addresses, or a name only a local network answers.
fn local_name(name: &str) -> bool {
    let name = name.trim_end_matches('.').to_ascii_lowercase();
    name == "localhost"
        || name.ends_with(".localhost")
        || name.ends_with(".local")
        || name.ends_with(".internal")
        || name.ends_with(".lan")
        || name.ends_with(".home.arpa")
        || !name.contains('.')
}

/// An address on the internet: not this computer, a private or link-local network, or one no host has.
fn public(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => public_v4(v4),
        IpAddr::V6(v6) => {
            if let Some(v4) = v6.to_ipv4_mapped() {
                return public_v4(v4);
            }
            let first = v6.segments()[0];
            !(v6.is_loopback() || v6.is_unspecified() || v6.is_multicast() || (first & 0xfe00) == 0xfc00 || (first & 0xffc0) == 0xfe80)
        }
    }
}

fn public_v4(ip: Ipv4Addr) -> bool {
    let [a, b, ..] = ip.octets();
    !(ip.is_loopback()
        || ip.is_private()
        || ip.is_link_local()
        || ip.is_unspecified()
        || ip.is_broadcast()
        || ip.is_multicast()
        || ip.is_documentation()
        // the shared address space carriers use (100.64.0.0/10), which a tailnet reaches computers on
        || (a == 100 && (64..128).contains(&b))
        || a == 0)
}

/// The address the person typed or the page asked for, as a tab may load it, or `None`.
fn address(text: &str) -> Option<Url> {
    Url::parse(text.trim()).ok().filter(may_browse)
}

fn tabs(handle: &AppHandle) -> Option<tauri::State<'_, Tabs>> {
    handle.try_state::<Tabs>()
}

fn webview(handle: &AppHandle, tab: u32) -> Option<Webview> {
    handle.get_webview(&label(tab))
}

/// Puts tab `front` in the frame and in front, and hides every other tab.
fn arrange(handle: &AppHandle, front: Option<u32>, frame: (f64, f64, f64, f64)) {
    let Some(state) = tabs(handle) else { return };
    let numbers: Vec<u32> = state.pages.lock().unwrap_or_else(PoisonError::into_inner).keys().copied().collect();
    for tab in numbers {
        let Some(view) = webview(handle, tab) else { continue };
        if Some(tab) == front {
            let (x, y, w, h) = frame;
            let _ = view.set_position(LogicalPosition::new(x, y));
            let _ = view.set_size(LogicalSize::new(w.max(1.0), h.max(1.0)));
            let _ = view.show();
        } else {
            let _ = view.hide();
        }
    }
}

#[tauri::command]
async fn browser_open(handle: AppHandle, url: String, x: f64, y: f64, w: f64, h: f64) -> Value {
    let Some(start) = address(&url) else {
        return json!({"ok": false, "code": "ERR_INVALID"});
    };
    let Some(state) = tabs(&handle) else {
        return json!({"ok": false, "code": "ERR_UNAVAILABLE"});
    };
    if state.pages.lock().unwrap_or_else(PoisonError::into_inner).len() >= MAX_TABS {
        return json!({"ok": false, "code": "ERR_FULL"});
    }
    let Some(window) = handle.get_window("main") else {
        return json!({"ok": false, "code": "ERR_UNAVAILABLE", "detail": "no window"});
    };
    let tab = state.number();
    state
        .pages
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .insert(tab, Page { url: start.to_string(), title: String::new(), loading: true, icon: String::new(), icon_new: false });
    let (loads, titles, icons) = (Arc::clone(&state.pages), Arc::clone(&state.pages), Arc::clone(&state.pages));
    let opens = handle.clone();
    let builder = WebviewBuilder::new(label(tab), WebviewUrl::External(start));
    #[cfg(target_os = "macos")]
    let builder = builder.user_agent(USER_AGENT);
    let builder = builder
        .on_permission_request(|_, kind| page_permission(kind))
        // the page's icon arrives as a navigation to `sylo-icon:` (`ICON_JS`): kept, and refused like every address that is not the web
        .on_navigation(move |url| {
            if let Some(icon) = icon_from(url) {
                if let Some(page) = icons.lock().unwrap_or_else(PoisonError::into_inner).get_mut(&tab)
                    && page.icon != icon
                {
                    page.icon = icon;
                    page.icon_new = true;
                }
                return false;
            }
            may_browse(url)
        })
        .on_page_load(move |view, payload| {
            let started = payload.event() == PageLoadEvent::Started;
            {
                let mut pages = loads.lock().unwrap_or_else(PoisonError::into_inner);
                if let Some(page) = pages.get_mut(&tab) {
                    page.loading = started;
                    if let Ok(now) = view.url() {
                        // another site's page keeps no icon of the last one's
                        if started && Url::parse(&page.url).is_ok_and(|before| !same_site(&now, &before)) {
                            page.icon.clear();
                            page.icon_new = true;
                        }
                        page.url = now.to_string();
                    }
                }
            }
            if !started {
                let _ = view.eval(ICON_JS);
            }
        })
        .on_document_title_changed(move |_, title| {
            if let Some(page) = titles.lock().unwrap_or_else(PoisonError::into_inner).get_mut(&tab) {
                page.title = title.chars().take(200).collect();
            }
        })
        // a window the page opens loads in this tab, when it is the web; anything else is refused. Never Allow: wry makes that window's web view
        // with no UI delegate, which shows the system's screen picker (`capture`).
        .on_new_window(move |url, _| {
            if may_browse(&url)
                && let Some(view) = webview(&opens, tab)
            {
                let _ = view.navigate(url);
            }
            NewWindowResponse::Deny
        });
    match window.add_child(builder, LogicalPosition::new(x, y), LogicalSize::new(w.max(1.0), h.max(1.0))) {
        // A web view that can't refuse the page the screen (a WebView2 runtime from before 1.0.2903) is not kept: the tab doesn't open.
        #[cfg(any(target_os = "macos", target_os = "windows"))]
        Ok(view) if !refuses_capture(&view) => {
            let _ = view.close();
            state.pages.lock().unwrap_or_else(PoisonError::into_inner).remove(&tab);
            let detail = if cfg!(windows) {
                "this computer's web view can't refuse a page the screen; update Microsoft Edge WebView2"
            } else {
                "the web view didn't answer in time"
            };
            json!({"ok": false, "code": "ERR_UNOPENED", "detail": detail})
        }
        Ok(_) => {
            arrange(&handle, Some(tab), (x, y, w, h));
            json!({"ok": true, "tab": tab})
        }
        Err(error) => {
            state.pages.lock().unwrap_or_else(PoisonError::into_inner).remove(&tab);
            // the system's own reason, for the panel to report: it names no address or page
            json!({"ok": false, "code": "ERR_UNOPENED", "detail": error.to_string()})
        }
    }
}

/// Whether the tab's web view now refuses every screen capture (`capture::refuse`, on the main thread). A page needs a click of its own before it can
/// ask, so no ask comes before the answer is in place.
#[cfg(any(target_os = "macos", target_os = "windows"))]
fn refuses_capture(view: &tauri::Webview) -> bool {
    let (send, receive) = std::sync::mpsc::channel();
    if view
        .with_webview(move |platform| {
            let _ = send.send(crate::capture::refuse(&platform));
        })
        .is_err()
    {
        return false;
    }
    receive.recv_timeout(std::time::Duration::from_secs(5)).unwrap_or(false)
}

/// A page's ask for a device: the microphone and the camera are refused (a Mac's and WebView2's ask), and the screen where the web view asks this
/// way (WebKitGTK); anything else is left to the web view's own way.
fn page_permission(kind: PermissionKind) -> PermissionResponse {
    match kind {
        PermissionKind::Microphone | PermissionKind::Camera | PermissionKind::DisplayCapture => PermissionResponse::Deny,
        _ => PermissionResponse::Default,
    }
}

#[tauri::command]
async fn browser_show(handle: AppHandle, tab: u32, x: f64, y: f64, w: f64, h: f64) -> Value {
    if webview(&handle, tab).is_none() {
        return json!({"ok": false, "code": "ERR_NOT_FOUND"});
    }
    arrange(&handle, Some(tab), (x, y, w, h));
    json!({"ok": true})
}

#[tauri::command]
async fn browser_hide(handle: AppHandle) -> Value {
    arrange(&handle, None, (0.0, 0.0, 0.0, 0.0));
    json!({"ok": true})
}

#[tauri::command]
async fn browser_go(handle: AppHandle, tab: u32, to: String) -> Value {
    let Some(view) = webview(&handle, tab) else {
        return json!({"ok": false, "code": "ERR_NOT_FOUND"});
    };
    let done = match to.as_str() {
        "back" => view.eval("history.back()"),
        "forward" => view.eval("history.forward()"),
        "reload" => view.reload(),
        other => match address(other) {
            Some(url) => view.navigate(url),
            None => return json!({"ok": false, "code": "ERR_INVALID"}),
        },
    };
    json!({"ok": done.is_ok()})
}

#[tauri::command]
async fn browser_close(handle: AppHandle, tab: u32) -> Value {
    if let Some(state) = tabs(&handle) {
        state.pages.lock().unwrap_or_else(PoisonError::into_inner).remove(&tab);
    }
    match webview(&handle, tab) {
        Some(view) => json!({"ok": view.close().is_ok()}),
        None => json!({"ok": false, "code": "ERR_NOT_FOUND"}),
    }
}

#[tauri::command]
async fn browser_state(handle: AppHandle) -> Value {
    let Some(state) = tabs(&handle) else {
        return json!({"ok": true, "tabs": []});
    };
    let mut pages = state.pages.lock().unwrap_or_else(PoisonError::into_inner);
    // an icon goes with the read after it changes, once: the panel keeps it, so a read every half second carries no images
    let list: Vec<Value> = pages
        .iter_mut()
        .map(|(tab, page)| {
            let mut one = json!({"tab": tab, "url": page.url, "title": page.title, "loading": page.loading});
            if std::mem::take(&mut page.icon_new) {
                one["icon"] = json!(page.icon);
            }
            one
        })
        .collect();
    json!({"ok": true, "tabs": list})
}

#[tauri::command]
async fn browser_picture(handle: AppHandle, tab: u32) -> Value {
    let Some(view) = webview(&handle, tab) else {
        return json!({"ok": false, "code": "ERR_NOT_FOUND"});
    };
    match crate::browser_picture::take(&view).await {
        Some(data) => json!({"ok": true, "data": data}),
        None => json!({"ok": false, "code": "ERR_UNSUPPORTED"}),
    }
}

#[tauri::command]
async fn browser_zoom(handle: AppHandle, tab: u32, scale: f64) -> Value {
    let Some(view) = webview(&handle, tab) else {
        return json!({"ok": false, "code": "ERR_NOT_FOUND"});
    };
    if !scale.is_finite() {
        return json!({"ok": false, "code": "ERR_INVALID"});
    }
    json!({"ok": view.set_zoom(scale.clamp(ZOOM.0, ZOOM.1)).is_ok()})
}

#[tauri::command]
async fn browser_clear(handle: AppHandle) -> Value {
    // every tab's web view shares one store of cookies and site data: clearing through any clears it for all
    let Some(state) = tabs(&handle) else {
        return json!({"ok": false, "code": "ERR_NOT_FOUND"});
    };
    let first = state.pages.lock().unwrap_or_else(PoisonError::into_inner).keys().next().copied();
    match first.and_then(|tab| webview(&handle, tab)) {
        Some(view) => json!({"ok": view.clear_all_browsing_data().is_ok()}),
        // no web view open to clear through: nothing was cleared, and the panel says so
        None => json!({"ok": false, "code": "ERR_NOT_FOUND"}),
    }
}

/// The commands' handler: exactly `COMMANDS`.
pub fn handler() -> impl Fn(tauri::ipc::Invoke) -> bool + Send + Sync + 'static {
    tauri::generate_handler![browser_open, browser_show, browser_hide, browser_go, browser_close, browser_state, browser_picture, browser_zoom, browser_clear]
}

/// Same scheme, host and port, compared directly: `Url::origin` overflows the stack on nested `blob:` URLs, so a page URL never reaches it.
/// An opaque URL (`blob:`, `data:`, no host) is the same site as nothing.
fn same_site(a: &Url, b: &Url) -> bool {
    matches!(a.scheme(), "http" | "https")
        && a.scheme() == b.scheme()
        && a.host_str().is_some()
        && a.host_str() == b.host_str()
        && a.port_or_known_default() == b.port_or_known_default()
}

#[cfg(test)]
mod tests {
    use super::{address, icon_from, may_browse, page_permission, same_site};
    use tauri::Url;
    use tauri::webview::{PermissionKind, PermissionResponse};

    fn browses(text: &str) -> bool {
        may_browse(&Url::parse(text).expect("a test address parses"))
    }

    #[test]
    fn loads_the_web() {
        assert!(browses("https://www.youtube.com/"));
        assert!(browses("http://example.com/a?b=c#d"));
        assert!(browses("https://8.8.8.8/"));
        assert!(browses("https://[2606:4700::1111]/"));
    }

    #[test]
    fn never_loads_the_app_or_another_scheme() {
        assert!(!browses("tauri://localhost/"));
        assert!(!browses("https://tauri.localhost/"));
        assert!(!browses("http://ipc.localhost/"));
        assert!(!browses("file:///etc/passwd"));
        assert!(!browses("javascript:alert(1)"));
        assert!(!browses("data:text/html,hi"));
        assert!(!browses("about:blank"));
    }

    #[test]
    fn never_loads_this_computer_or_its_network() {
        for text in [
            "http://localhost:3000/",
            "http://127.0.0.1/",
            "http://[::1]/",
            "http://10.0.0.1/",
            "http://192.168.1.1/",
            "http://172.16.0.1/",
            "http://169.254.169.254/latest/meta-data/",
            "http://100.100.1.1/",
            "http://0.0.0.0/",
            "http://printer.local/",
            "http://router/",
            "http://nas.lan/",
            "http://[fd00::1]/",
            "http://[fe80::1]/",
            "http://[::ffff:192.168.0.1]/",
        ] {
            assert!(!browses(text), "{text}");
        }
    }

    #[test]
    fn never_loads_an_address_with_credentials() {
        assert!(!browses("https://user:secret@example.com/"));
        assert!(!browses("https://user@example.com/"));
    }

    #[test]
    fn takes_only_an_address_it_may_load() {
        assert!(address(" https://example.com ").is_some());
        assert!(address("example.com").is_none());
        assert!(address("http://localhost").is_none());
    }

    #[test]
    fn keeps_an_icon_a_page_reports_and_nothing_else() {
        let url = |text: &str| Url::parse(text).expect("a test address parses");
        assert_eq!(icon_from(&url("sylo-icon:data%3Aimage%2Fpng%3Bbase64%2CiVBORw0KGgo%3D")).as_deref(), Some("data:image/png;base64,iVBORw0KGgo="));
        assert!(icon_from(&url("sylo-icon:data%3Atext%2Fhtml%3Bbase64%2CPGgxPg%3D%3D")).is_none(), "not an image");
        assert!(icon_from(&url("sylo-icon:data%3Aimage%2Fpng%2C%3Cscript%3E")).is_none(), "not base64");
        assert!(icon_from(&url("sylo-icon:javascript%3Aalert(1)")).is_none());
        assert!(icon_from(&url("sylo-icon:%ZZ")).is_none(), "a broken escape");
        assert!(icon_from(&url("https://example.com/favicon.ico")).is_none(), "the web is browsed, not kept");
        assert!(!may_browse(&url("sylo-icon:data%3Aimage%2Fpng%3Bbase64%2CAA%3D%3D")), "and it never loads");
    }

    #[test]
    fn same_site_compares_scheme_host_and_port() {
        let u = |t: &str| Url::parse(t).unwrap();
        assert!(same_site(&u("https://a.example.com/x"), &u("https://a.example.com/y")));
        assert!(same_site(&u("https://a.example.com/x"), &u("https://a.example.com:443/y")));
        assert!(!same_site(&u("https://a.example.com/x"), &u("https://b.example.com/x")));
        assert!(!same_site(&u("https://a.example.com/x"), &u("http://a.example.com/x")));
        assert!(!same_site(&u("https://a.example.com/x"), &u("https://a.example.com:8443/x")));
    }

    #[test]
    fn nested_blob_urls_are_another_site_without_recursing() {
        let mut nested = String::from("https://a.example.com/x");
        for _ in 0..100_000 {
            nested = format!("blob:{nested}");
        }
        let blob = Url::parse(&nested).unwrap();
        let page = Url::parse("https://a.example.com/x").unwrap();
        assert!(!same_site(&blob, &page));
        assert!(!same_site(&page, &blob));
        assert!(!same_site(&blob, &blob));
    }

    // breaks if a tab's web view is built with no permission handler: wry then grants any page the microphone and camera the system allows the app
    #[test]
    fn a_tab_answers_a_page_asking_for_a_device() {
        let source = include_str!("browser.rs");
        let start = source.find("WebviewBuilder::new(label(tab)").expect("the tab's builder");
        let end = start + source[start..].find("window.add_child(builder").expect("the tab added to the window");
        let tab = &source[start..end];
        assert!(tab.contains(".on_permission_request(") && tab.contains("page_permission"), "a browser tab must answer a page's device request itself");
    }

    // breaks if a tab is kept without its web view refusing the screen natively: the Mac's and WebView2's screen requests never reach
    // `page_permission`, so a page could show the system's picker under Sylo's name. Only the code is read, not these tests.
    #[test]
    fn a_tab_is_kept_only_once_its_web_view_refuses_the_screen() {
        let source = include_str!("browser.rs");
        let code = source.split("#[cfg(test)]\nmod tests").next().unwrap_or_default();
        let opened = &code[code.find("window.add_child(builder").expect("the tab added to the window")..];
        let refused = opened.find("Ok(view) if !refuses_capture(&view) => {").expect("a tab whose web view doesn't refuse the screen is answered first");
        let kept = opened.find("Ok(_) => {").expect("the kept tab");
        assert!(refused < kept, "the refusal is decided before the tab is kept");
        let not_kept = &opened[refused..kept];
        assert!(not_kept.contains("view.close()") && not_kept.contains(".remove(&tab)") && not_kept.contains("\"ok\": false"), "{not_kept}");
        assert!(code.contains("let _ = send.send(crate::capture::refuse(&platform));"), "the answer is the capture module's");
        // fail closed: no answer, a lost round trip or a web view that can't refuse keeps no tab
        let asks = &code[code.find("fn refuses_capture(").expect("the ask")..];
        let asks = &asks[..asks.find("\n}\n").expect("its end")];
        assert!(asks.contains(".is_err()\n    {\n        return false;\n    }") && asks.ends_with(".unwrap_or(false)"), "{asks}");
        let capture = include_str!("capture.rs");
        assert!(capture.contains("let Ok(core) = core.cast::<ICoreWebView2_27>() else {\n        return false;\n    };"), "an old WebView2 refuses nothing");
        assert!(capture.contains("let Ok(core) = (unsafe { platform.controller().CoreWebView2() }) else {\n        return false;\n    };"));
        let main = include_str!("main.rs");
        let built = main.find("let main = window.build()?;").expect("the window built");
        assert!(main[built..].contains("let _ = sylo_desktop::capture::refuse(&platform);"), "the window's web view refuses it too");
        // a window a page opens is never let through: wry would make its web view with no UI delegate, which shows the picker
        assert!(!code.contains("NewWindowResponse::Allow") && !main.contains("NewWindowResponse::Allow"), "a new window is always denied");
    }

    // breaks if a page may have the microphone or the camera the app was allowed (the screen: only WebKitGTK asks the handler for it)
    #[test]
    fn a_tab_refuses_a_page_the_microphone_and_camera() {
        for kind in [PermissionKind::Microphone, PermissionKind::Camera, PermissionKind::DisplayCapture] {
            assert_eq!(page_permission(kind), PermissionResponse::Deny, "{kind}");
        }
        assert_eq!(page_permission(PermissionKind::Notifications), PermissionResponse::Default);
    }
}
