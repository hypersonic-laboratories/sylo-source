//! Sylo for macOS, Windows and Linux: one window showing the app's web build, which `frontendDist` in tauri.conf.json compiles into the
//! binary. The page reaches the app's own commands alone (`hands::commands`, `device` and `home::commands`, which capabilities/hands.json,
//! capabilities/device.json and capabilities/home.json grant to this window at the app's own address) and none of Tauri's, plus the app's
//! scheme for what its device code calls synchronously (`native`: the crypto core and the keys), and the window never leaves the app: it
//! loads only the app's own pages and the phone check's reCAPTCHA frames, and a link the app opens in a new window opens in the system's
//! browser instead.
//!
//! On macOS the app keeps running with the window closed, in the menu bar (`tray`): closing the window hides it (`window`), and only Quit or
//! ⌘Q ends the app. Launched at login (`--login`, from the LaunchAgent `hands::login` writes, or by the system as a Developer ID build's
//! login item), it starts with the window hidden. On Windows the tray icon does the same while the PC's host is linked, and a launch at login
//! (`--login`, from the `Run` value `hands::windows::login` writes) starts hidden in the tray. Started by Chrome for the Sylo extension
//! (`hands::native_host`), it only answers which computer this is, and starts nothing of the app. Run with `--unregister` or `--remove-local-data` (an
//! uninstaller does), it removes what starts it from outside, or what it keeps on this computer, and exits instead (`local_data`). Run with `--home`,
//! by launchd on a Mac and by the person's Scheduled Task on Windows, it is your Sylo's background agent (`home::agent`), and opens no window either.
//!
//! Started by the host itself to read a PDF or an Office file for a preview, in a process of its own with a hard limit on its memory and time, it answers
//! on its standard output and nothing more (`sylo_host_core::code::carried`).
//!
//! Before anything of the app runs, a panic hook keeps a content-free record of any panic (`diagnostics`); a second launch while the app
//! runs shows the first one's window and ends (`instance`); and this run leaves a marker that a clean exit removes, so a crash is counted. On Windows and
//! macOS the app's log goes to files of its own as well (`hands::log::keep_all`), as an app the system opens there has no standard error anyone reads.

// A release build on Windows is a GUI app, with no console window beside it.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::sync::Arc;

use sylo_desktop::diagnostics::{self, Diagnostics};
use sylo_desktop::instance::{self, Claim};
use sylo_desktop::native::{self, Native};
use sylo_desktop::opener::open_new_window;
use sylo_desktop::saved_download::{self, Saved};
use sylo_desktop::window::{self, Event, Kept, Window};
use sylo_desktop::zoom::{self, Zoom};
use sylo_desktop::{browser, changes, device, hands, home, keys, local_data, local_model, notify, terminal};
use tauri::webview::{NewWindowResponse, PageLoadEvent, WebviewWindowBuilder};
use tauri::{AppHandle, Manager, RunEvent, Url, WindowEvent};

fn main() {
    // The helper modes the host starts this program in (`sylo_desktop::helper_if_asked`) come before anything of the app is made.
    if let Some(code) = sylo_desktop::helper_if_asked(&std::env::args_os().collect::<Vec<_>>()) {
        std::process::exit(code);
    }
    let context = tauri::generate_context!();
    // Run once by the agent of a Mac that hosts, from a newer build it fetched and checked, before it installs it (`home::update`): this
    // build's runtime component made ready, its version printed, and nothing else.
    #[cfg(target_os = "macos")]
    if sylo_desktop::home::update::prefetch_asked(std::env::args_os()) {
        std::process::exit(sylo_desktop::home::update::prefetch_main(&context.config().identifier, &context.package_info().version.to_string()));
    }
    // Your Sylo's background agent (`home`): it builds no window anyone sees, tray or web view, and hosts your Sylo's runtime until it is stopped. A Mac and a
    // PC host; anywhere else `--home` says so, to whoever can read it, and ends.
    if sylo_desktop::home::asked(std::env::args_os()) {
        #[cfg(any(target_os = "macos", target_os = "windows"))]
        std::process::exit(sylo_desktop::home::agent::run(&context.config().identifier, &context.package_info().version.to_string()));
        #[cfg(not(any(target_os = "macos", target_os = "windows")))]
        {
            let _ = std::io::Write::write_all(&mut std::io::stderr(), format!("{}\n", sylo_desktop::home::UNSUPPORTED).as_bytes());
            std::process::exit(2);
        }
    }
    // Chrome starts the program for the Sylo extension with the extension's origin as its argument: it answers, for this build's own
    // identifier's ids, and ends, with no app.
    if hands::native_host::called(std::env::args_os()) {
        std::process::exit(hands::native_host::run(&context.config().identifier));
    }
    // An uninstaller's `--unregister` takes away what would start the program once it's gone, whatever else is kept.
    if local_data::unregister_asked(std::env::args_os()) {
        std::process::exit(local_data::run_unregister(&context.config().identifier));
    }
    // An uninstaller's `--remove-local-data` runs in place of the app, with no window, for this build's identifier.
    if local_data::asked(std::env::args_os()) {
        std::process::exit(local_data::run(&context.config().identifier));
    }
    let identifier = context.config().identifier.clone();
    // The panic hook first, so a panic anywhere in the app leaves its record.
    diagnostics::install(&identifier, &context.package_info().version.to_string());
    // One instance for each person: a second launch asks the first to show its window, and ends here. A launch at login (the system's, or a
    // wake from the browser) asks nothing: an app that already runs keeps its window as it was.
    let at_login = hands::login::at_login(std::env::args_os());
    let held = match if at_login { instance::claim_quietly(&identifier) } else { instance::claim(&identifier) } {
        Claim::First(held) => held,
        Claim::Second => std::process::exit(0),
    };
    // This run's marker, now that it is the one instance; a marker another run left says that run crashed.
    let diagnostics = diagnostics::folder(&identifier).map(|dir| Arc::new(Diagnostics::begin(dir, std::process::id())));
    let builder = tauri::Builder::default();
    // In-app updates (`updates`), on every system, where this build's channel has its key; the plugin's own commands are granted to no window,
    // and the app asks its channel's feed itself.
    let builder = match sylo_desktop::updates::plugin(&context.config().identifier) {
        Some(plugin) => builder.plugin(plugin),
        None => builder,
    };
    // One handler for every capability's commands: the device's and the home's by name, the host's for the rest (each answers only what its
    // own list names).
    let (host_commands, device_commands, home_commands, model_commands, bucket_commands) =
        (hands::commands::handler(), device::handler(), home::commands::handler(), local_model::handler(), home::bucket::commands::handler());
    let saved_commands = saved_download::handler();
    let browser_commands = browser::handler();
    let terminal_commands = terminal::handler();
    let changes_commands = changes::handler();
    let zoom_commands = zoom::handler();
    let local_commands = hands::code_local::handler();
    let app = builder
        .invoke_handler(move |invoke| {
            let command = invoke.message.command();
            if device::COMMANDS.contains(&command) {
                device_commands(invoke)
            } else if home::commands::COMMANDS.contains(&command) {
                home_commands(invoke)
            } else if local_model::COMMANDS.contains(&command) {
                model_commands(invoke)
            } else if home::bucket::commands::COMMANDS.contains(&command) {
                bucket_commands(invoke)
            } else if saved_download::COMMANDS.contains(&command) {
                saved_commands(invoke)
            } else if browser::COMMANDS.contains(&command) {
                browser_commands(invoke)
            } else if terminal::COMMANDS.contains(&command) {
                terminal_commands(invoke)
            } else if changes::COMMANDS.contains(&command) {
                changes_commands(invoke)
            } else if zoom::COMMANDS.contains(&command) {
                zoom_commands(invoke)
            } else if hands::code_local::COMMANDS.contains(&command) {
                local_commands(invoke)
            } else {
                host_commands(invoke)
            }
        })
        // The window's synchronous requests: answered on a worker thread, never the main one (`native`).
        .register_asynchronous_uri_scheme_protocol(native::SCHEME, |context, request, responder| {
            let label = context.webview_label().to_owned();
            let Some(native) = context.app_handle().try_state::<Arc<Native>>().map(|state| Arc::clone(&state)) else {
                responder.respond(tauri::http::Response::builder().status(503).body(Vec::new()).unwrap_or_default());
                return;
            };
            tauri::async_runtime::spawn_blocking(move || responder.respond(native.answer(&label, request)));
        })
        .on_menu_event(|handle, event| {
            let action = match event.id().as_ref() {
                "zoom-in" | "zoom-in-equals" => Zoom::In,
                "zoom-out" => Zoom::Out,
                "zoom-reset" => Zoom::Reset,
                _ => return,
            };
            zoom::change(handle, action);
        })
        .on_window_event(|shown, event| {
            sylo_desktop::updates::window_event(shown.app_handle(), event);
            sylo_desktop::window_state::watch(shown.app_handle(), shown.label(), event);
            if let WindowEvent::CloseRequested { api, .. } = event
                && window::on(shown.app_handle(), Event::Close)
            {
                api.prevent_close();
            }
        })
        .setup(move |app| {
            // A Windows or Mac build has no standard error anyone reads: from here on its events are kept in the app's log folder too (`hands::log`).
            #[cfg(any(target_os = "windows", target_os = "macos"))]
            if let Ok(folder) = app.path().app_log_dir() {
                hands::log::keep_all(&folder);
            }
            if let Some(diagnostics) = diagnostics {
                app.manage(diagnostics);
            }
            // No server of the person's own is shown until the page says one: held before the menu bar item and the window are made.
            app.manage(sylo_desktop::shown_server::Shown::new(app.package_info().name.clone()));
            // The host starts before the page loads, so its first command finds it, and before the menu bar item, which shows its state.
            hands::commands::start(app.handle());
            // This computer's keys and the crypto core's instances, before the page can ask for them.
            let identifier = app.config().identifier.clone();
            // The store of the person's chats with people in the app's local data folder (`chats::shelf`): made by the page's first value, not here.
            let native = Native::new(keys::open(app.handle())).with_home(move || home::facts(&identifier));
            let native = match app.path().app_local_data_dir() {
                Ok(data) => native.with_chats(sylo_desktop::chats::shelf::Shelf::in_app_data(&data)),
                Err(_) => native,
            };
            app.manage(Arc::new(native));
            notify::start(app.handle());
            #[cfg(target_os = "windows")]
            home::commands::watch_away(app.config().identifier.clone());
            // An uninstall that kept the person's Sylo took its login task away; nothing else registers it outside a take-in.
            #[cfg(target_os = "windows")]
            home::commands::register_again(app.config().identifier.clone());
            sylo_desktop::updates::begin(app.handle());
            let (state, first) = Window::start(at_login || launched_at_login(), menu_bar(app.handle()));
            let starts_open = state.is_open();
            window::began(starts_open);
            app.manage(Kept::new(state));
            app.manage(Arc::new(Saved::default()));
            app.manage(browser::Tabs::default());
            app.manage(terminal::Terminals::default());
            // tauri.conf.json describes the window and sets `create` false, so it opens here, where its handlers are set.
            let described = app.config().app.windows.first().cloned().ok_or("tauri.conf.json describes no window")?;
            let config = window::titled(described, &app.package_info().name);
            // The size and screen state it was closed with (`window_state`); the place follows once it exists, still hidden.
            let placement = sylo_desktop::window_state::saved(app.handle());
            let window = WebviewWindowBuilder::from_config(app.handle(), &config)?
                // Hidden until it has the page's canvas (`window::open`), so it never opens in the web view's own white.
                .visible(false)
                // A window that starts hidden (a launch at login, a wake from the browser) must not be made the active one: built focused, it
                // takes the keyboard from whatever the person is in, unseen. One that starts open is focused as it is shown (`window::open`).
                .focused(starts_open)
                .on_navigation(may_load)
                // Where an export file is saved, for the page to say (`saved_download`); every download goes ahead as it would have.
                .on_download({
                    let handle = app.handle().clone();
                    move |_, event| saved_download::on_download(&handle, event)
                })
                // A page that loads again starts with no instance of the core: every key and handle the last one held goes with it. Nor has it
                // said its server yet, so the title and the tray show none until it does.
                .on_page_load(|shown, payload| {
                    // The web view may drop its zoom as a page loads: the kept level goes on at the start of each load and again once it has.
                    zoom::reapply(shown.app_handle());
                    if payload.event() == PageLoadEvent::Started {
                        if let Some(native) = shown.app_handle().try_state::<Arc<Native>>() {
                            native.end_all();
                        }
                        sylo_desktop::shown_server::page_started(shown.app_handle());
                    }
                })
                // The page opens its links through `link_open` (device.rs). A window it opens anyway never leaves the app: its address, when it is a
                // web, mail or phone address, goes to the system, and a blank one (a popup the page fills later) is refused, so the page's own `window.open`
                // answers null and its caller takes another way.
                .on_new_window(|url, _| {
                    open_new_window(&url);
                    NewWindowResponse::Deny
                })
                ;
            let window = sylo_desktop::window_state::sized(window, placement);
            // A Mac zooms from its View menu; Windows and Linux have no menu bar, so the page sends them the keys.
            #[cfg(not(target_os = "macos"))]
            let window = window.initialization_script(zoom::SCRIPT);
            let main = window.build()?;
            // The window holds only the app's own page, which never asks for the screen: refused anyway, as every tab's is (`capture`).
            #[cfg(any(target_os = "macos", target_os = "windows"))]
            let _ = main.with_webview(|platform| {
                let _ = sylo_desktop::capture::refuse(&platform);
            });
            sylo_desktop::window_state::put(&main, placement);
            #[cfg(target_os = "macos")]
            app.set_menu(zoom_menu(app.handle())?)?;
            zoom::start(app.handle());
            window::apply(app.handle(), &first);
            window::open(&main, state.is_open());
            zoom::reapply(app.handle());
            // A later launch shows this window, as opening the app again from the Dock does on a Mac.
            let shows = app.handle().clone();
            held.serve(move || {
                let shown = shows.clone();
                let _ = shows.run_on_main_thread(move || {
                    window::on(&shown, Event::Open);
                });
            });
            Ok(())
        })
        .build(context);
    match app {
        Ok(app) => app.run(ran),
        Err(error) => {
            eprintln!("sylo-desktop: {error}");
            std::process::exit(1);
        }
    }
}

/// The menu bar item on macOS, the tray icon on Windows. With it, closing the window hides it and the app keeps running (on Windows, while the
/// host is linked: `window::on`).
#[cfg(any(target_os = "macos", target_os = "windows"))]
fn menu_bar(handle: &AppHandle) -> bool {
    sylo_desktop::tray::make(handle)
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
const fn menu_bar(_: &AppHandle) -> bool {
    false
}

/// Whether the system launched the app as its login item (a Developer ID build's, on macOS), read while the app finishes launching.
#[cfg(target_os = "macos")]
fn launched_at_login() -> bool {
    hands::launched_at_login()
}

#[cfg(not(target_os = "macos"))]
const fn launched_at_login() -> bool {
    false
}

/// The app opened again while it runs (its Dock icon clicked, or opened from Finder or Spotlight) shows the window; the app's clean exit
/// removes this run's marker.
fn ran(handle: &AppHandle, event: RunEvent) {
    #[cfg(target_os = "macos")]
    if let RunEvent::Reopen { .. } = event {
        window::on(handle, Event::Reopen);
    }
    if let RunEvent::Exit = event {
        // A ready update goes in as the app ends (Windows' setup ends this run itself, after taking its marker away).
        sylo_desktop::window_state::save_now(handle);
        sylo_desktop::updates::quit(handle);
        diagnostics::leaving(handle);
        // the Terminal pane's shells end with the app
        terminal::close_all(handle);
    }
}

/// Whether the window may load `url`, as its page or in a frame (WebKit, on macOS and Linux, asks for frames too; WebView2 for the page
/// alone). Only the app, as Tauri serves it (`tauri://localhost` on macOS and Linux, `https://tauri.localhost` on Windows), a frame's blank
/// start, and the frames of Google's reCAPTCHA, which the phone check runs before Firebase texts a code.
fn may_load(url: &Url) -> bool {
    if !url.username().is_empty() || url.password().is_some() || url.port().is_some() {
        return false;
    }
    match (url.scheme(), url.host_str()) {
        ("tauri", Some("localhost")) | ("https", Some("tauri.localhost")) => true,
        ("about", None) => matches!(url.path(), "blank" | "srcdoc"),
        ("https", Some("www.google.com" | "recaptcha.google.com")) => url.path().starts_with("/recaptcha/"),
        _ => false,
    }
}

/// The standard menu with Zoom In, Zoom Out and Actual Size under View, so the shortcuts show; the second Zoom In is Cmd = (no shift).
#[cfg(target_os = "macos")]
fn zoom_menu(handle: &AppHandle) -> tauri::Result<tauri::menu::Menu<tauri::Wry>> {
    use tauri::menu::{Menu, MenuItem, MenuItemKind, PredefinedMenuItem};
    let menu = Menu::default(handle)?;
    for item in menu.items()? {
        if let MenuItemKind::Submenu(view) = item
            && view.text()? == "View"
        {
            view.append(&PredefinedMenuItem::separator(handle)?)?;
            view.append(&MenuItem::with_id(handle, "zoom-reset", "Actual Size", true, Some("CmdOrCtrl+0"))?)?;
            view.append(&MenuItem::with_id(handle, "zoom-in", "Zoom In", true, Some("CmdOrCtrl+Plus"))?)?;
            view.append(&MenuItem::with_id(handle, "zoom-in-equals", "Zoom In", true, Some("CmdOrCtrl+="))?)?;
            view.append(&MenuItem::with_id(handle, "zoom-out", "Zoom Out", true, Some("CmdOrCtrl+-"))?)?;
        }
    }
    Ok(menu)
}

#[cfg(test)]
mod tests {
    use super::may_load;
    use tauri::Url;

    fn loads(text: &str) -> bool {
        may_load(&Url::parse(text).expect("a test address parses"))
    }

    #[test]
    fn loads_the_app_as_each_system_serves_it() {
        assert!(loads("tauri://localhost/"));
        assert!(loads("tauri://localhost/chat?thread=main"));
        assert!(loads("https://tauri.localhost/"));
        assert!(loads("https://tauri.localhost/sylo_crypto.wasm"));
    }

    #[test]
    fn loads_blank_frames_and_recaptcha_frames() {
        assert!(loads("about:blank"));
        assert!(loads("about:srcdoc"));
        assert!(loads("https://www.google.com/recaptcha/api2/anchor?k=key"));
        assert!(loads("https://www.google.com/recaptcha/enterprise/bframe"));
        assert!(loads("https://recaptcha.google.com/recaptcha/api2/anchor"));
    }

    #[test]
    fn loads_nothing_else() {
        for address in [
            "https://sylo.im/privacy",
            "https://app.staging.sylo.im/",
            "http://tauri.localhost/",
            "tauri://elsewhere/",
            "tauri://localhost:8080/",
            "https://tauri.localhost:8443/",
            "https://someone@tauri.localhost/",
            "https://www.google.com/search?q=sylo",
            "http://www.google.com/recaptcha/api2/anchor",
            "https://www.google.com.evil.example/recaptcha/",
            "about:config",
            "file:///etc/passwd",
            "data:text/html,hello",
            "javascript:alert(1)",
        ] {
            assert!(!loads(address), "{address} loaded");
        }
    }
}
