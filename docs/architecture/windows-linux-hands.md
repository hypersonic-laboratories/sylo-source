# Windows and Linux: what the desktop app does today, and what hands there would ask for

- **Status:** measured on 2026-10-29 with the staging build (`0.0.0-staging.1475`) on a Windows 11 PC and an Ubuntu 24.04 PC, then written down.
  Since then (the parity lane): the Linux live view and take-over have a picture path that needs no WebRTC (browser-box 1.42), the native messaging
  host is registered on both systems, and the OS-level hands (`src-tauri/src/hands/windows`, `hands/linux`) are built and proven on the real
  systems as primitives and as `commands::Native` adapters. Since then too, Windows' host has its connection to the edge (WinHTTP's WebSocket,
  `hands/windows/socket.rs`), and to the runtime's door where the person's Sylo lives on the PC, links from setup as a Mac does, and lists the
  computer-use ops its hands carry out, with the Ask, the overlay, take-over and the stop chord (`apps/desktop/README.md`, "Computer use on a PC");
  Linux's still has none. See "What is left" at the end.
- **Specs it touches:** browser-box 1.42 (`sylo/pictures`). The device host spec (`docs/specs/device-host/v1.md`) already says the policy core "builds and is tested on macOS,
  Windows and Linux"; what is missing is the native side (`src-tauri/src/hands/other.rs` answers `supported: false` to every command). The Windows
  host's own lists (protected programs, roles, refused keys) are under its "Other platforms" extension point (change `host-windows-lists`).

## What runs today

| | Windows (WebView2) | Linux (AppImage, WebKitGTK) |
|---|---|---|
| Install | Per-user NSIS setup, no administrator prompt, no UAC. Runs as the person, normal integrity | One AppImage, `chmod +x`, no libfuse needed |
| Setup screens | Sign in with an emailed code, meet your Sylo, where it lives, hatch, name, chat. Nothing about permissions | Same |
| Settings | General, Connectors, Wallet, Logins, Personal Info, Autonomy (levels only), Phone calls, Devices, Data controls, Help, Legal. No Computer use page | Same |
| Devices | "Sylo on Windows", this device | "Sylo on Linux", this device |
| Live view and Take control of a cloud browser | Works (WebRTC in WebView2): live picture, a click lands, Hand back, Stop | A window without `RTCPeerConnection` asks the box for pictures on the same connection (browser-box 1.42, see below); the staging box serves them once the broker is deployed |
| Take control | Raises WebView2's clipboard prompt ("wants to see text and images copied to the clipboard") | Not reachable |
| Chrome extension in the person's Chrome | Pairs by code, shows as "Chrome on Windows", a phone watches it live, takes control, scrolls it and hands it back | Same, measured in Chrome for Testing: shows as "Chrome on Linux", the same watch, take control, swipe and hand back |
| Native messaging host for the extension | Registered while the PC is linked (as on a Mac) and a Sylo extension is in Chrome: the manifest in Chrome's user data folder and its path in `HKCU\Software\Google\Chrome\NativeMessagingHosts\im.sylo.machine` (`browser_manifest`); answers the computer's name, takes a pairing code for the running app, and wakes a closed app hidden in the notification area | Registered the same way, in `~/.config/google-chrome/NativeMessagingHosts/`; answers the computer's name |
| Open at login, keep awake | Since the host's connection: the person's `Run` value, starting hidden in the tray; a power request while plugged in | Not offered |

### Linux: no WebRTC in the web view, and the picture path

The cloud browser's live view is a WebRTC stream. WebKitGTK as Ubuntu 24.04 ships it (2.52) has no `RTCPeerConnection`: a page loaded with
`enable-webrtc` on still reports it undefined, and the AppImage carries GStreamer's core, base and good plugins only (no `webrtcbin`, no libnice).
Other distributions build WebKitGTK differently, so the fix is not per distribution: a window that has no `RTCPeerConnection` (`canStream`) does
not wait for a peer. After `system/init` it sends the broker's own event `sylo/pictures` `{"on":true}` on the view connection it already has, and
the broker answers with the box's screen as JPEG pictures, one binary message each, taken from neko's own screencast (`/api/room/screen/cast.jpg`,
8 pictures a second at most, 1280 wide at most, one in flight, a picture identical to the last is not sent). The app draws them with the picture
view of the person's own Chrome, and sends the person's input as neko's JSON `control/*` events on the same connection, only while that view holds
control. The edge passes the connection unread, as it passes the signalling. A window with WebRTC never asks, and an older box ignores the event: the
stage then says what it said before ("This window can't show the live view...") after ten seconds with no picture.

Measured on an owned Linux runner with real Chrome on Xvfb (the pipeline alone; no neko container was available): 283 to 355 KB a picture for a text page, 161 to 246 KB
for a photo page, 8.0 fps while the page changes. Not yet seen end to end in the Linux app: the staging box takes the broker only when this lands.

### Take control raises a clipboard prompt on Windows and on the web

`TakeoverScreen` asked `expo-clipboard`'s `hasStringAsync` every 2 seconds, which on the web is `navigator.clipboard.read()`: a permission prompt
in WebView2, Chrome and Edge. The screen now looks at the clipboard only on a phone and reads it when the person presses Paste.

## How accessibility works on each system (what the person is asked, measured)

**Windows.** UI Automation needs no setup and asks nothing. A same-integrity process (no administrator) can walk any window's tree: the Sylo
window answers `Window > WRY_WEBVIEW > Chrome_WidgetWin_1 > Document` with every button's name and bounds, after Chromium sees a UIA client and
turns its tree on. `SendInput` and `mouse_event` from a normal process click into the person's windows; a window of a higher integrity level (an
elevated app, the secure desktop that UAC and the lock screen use) ignores them (UIPI). Screen pictures by `CopyFromScreen` and by
`Windows.Graphics.Capture` need no prompt, though the latter draws a yellow border around what it captures. So Windows has no OS grant to walk the
person through: the only consent is Sylo's own (which apps, what asks), and the honest limits are elevated windows and a locked screen.

**Linux, X11.** AT-SPI is the tree. A GTK or Qt app exposes it only after the session's accessibility flag is on: on a bare session the Sylo
window showed only its frame until `org.a11y.Status.IsEnabled` was set to true on the accessibility bus, and then the whole page appeared
(`document web > heading, entry, push button`, with bounds and actions, including `do_action` for a press). On GNOME that flag is the
"Accessibility" switch or any screen reader starting. Input and pictures go through XTEST and XGetImage with no prompt; any X client may do
both, which is also why Sylo's consent is the only gate.

**Linux, Wayland.** There is no global input or capture for a normal client. Pictures need the xdg-desktop-portal ScreenCast portal (PipeWire) and
input the RemoteDesktop portal, each with the compositor's own prompt, once per session unless the portal keeps a restore token. AT-SPI works
as on X11. A person on Wayland would be asked by their desktop, and Sylo would show which prompt to expect.

## What building them takes

1. **Native side:** `hands/windows` (UI Automation for the tree and presses, `SendInput`, capture) and `hands/linux` (AT-SPI over D-Bus, XTEST,
   the portals), each behind the existing `commands::Native` and `driver::System` seams that `hands/macos` fills. The ops, policy and
   take-over rules are already portable.
2. **Take-over of the person's own input**: Windows `GetLastInputInfo` and low-level hooks (built: the hooks hear the stop chord too, and are
   there only while a call runs), X11 `XScreenSaverQueryInfo`; the stop chord needs an X11 key grab, and has no equivalent on Wayland.
3. **Setup and Computer use pages** in the app for each system, in place of the Mac's four permission rows.
4. **The extension's native host** is built for Chrome on both (the registry value on Windows, the `NativeMessagingHosts/` folder on Linux), so
   the extension and the app say one computer, and on a PC the pairing code goes to the app without a QR and a closed app is woken. Other
   browsers are not registered with.
5. **Streaming the computer itself** to a phone or the web is not built for the Mac either; it would reuse the sealed picture path.

## What is left (after the parity lane)

- **The join heartbeat on Linux.** Nothing on Linux beats the heartbeat the host reads for a running app yet (a PC's page does, through its host), so a
  well-formed pairing code is answered `closed` there even while the app is open. Nothing leaks (no code is written or echoed), but the extension tells a person whose app is open that it is
  closed, until the app takes codes there.

- **Windows' connection and computer use are built.** `hands::commands::start` opens `Hands` with `windows::Windows` as its `Native` and a
  `driver::System` over WinHTTP's own WebSocket (`hands/windows/socket.rs`, `link.rs`): a PC links when the person chooses it in setup, as a Mac
  does, signs its host proofs with the CNG keys, says `windows_host` and the platform `windows`, and lists the ops its hands carry out (`status`,
  `look`, `click`, `type`, `key`, `scroll`, `open`, `menu`, `app_launch`, and `files_list`, `files_find`, `files_read`, `files_read_bytes`,
  `files_write`, `files_move`, `files_folder` and `files_trash` in the person's user folder, the last to the Recycle Bin, and `obsidian_vaults`,
  `obsidian_search`, `obsidian_read` and `obsidian_write` in the Obsidian vaults the person picked in the system's folder picker; none of a Mac's
  own apps), none while Sylo itself runs elevated. An app that isn't running is started, for `open` and `app_launch`, as the person, from what
  Windows lists (the Start menu, App Paths, the packaged apps; never `System32` or the Windows folder as such: `hands/windows/apps.rs`). The Ask
  (a window of its own that only a click the system didn't mark injected answers), the overlay, take-over by low-level hooks while a call runs and
  the stop chord Ctrl+Alt+Win+period are in `hands/windows/`, as are `look --ocr`, which reads the text in a picture of the window's own drawing
  with Windows' own text recognition, in memory (`capture.rs`, `ocr.rs`), and the part of the window around a click that a click's Ask shows.
  Left: the picker for a folder that is no vault, and a screen reader's press of the Ask. A release's Windows build is given its channel's edge
  (`SYLO_EDGE_URL`), as a Mac's is. The link's secret is kept as a Mac's team-signed build keeps its own, apart from the link's file: sealed with
  DPAPI for this user in a private file beside it (`hands/sealed.rs`, `hands/windows/secret.rs`; `apps/desktop/README.md`, "Keys"), and a link
  whose sealed secret can't be read is no link. The name a PC says is the one the person typed in Settings (its DNS host name,
  `hands/windows/name.rs`), read in one place by the connection, the hands and the extension's native host.
- **Hands at a home on a PC are built, not yet tried on one.** Where the person's Sylo lives on the PC, its host goes to the runtime's loopback
  door as a Mac's does (the device host spec, rule 89, change `host-windows-home-door`): `local.json` read only as the person's own private file
  (`hands/local.rs`), and the secret sent only to the runtime the agent started, known by `runtime.pid` and by its program in the runtime's
  folder, its process held open and checked against the TCP table before anything is sent and again, on the very connection, before
  `Sylo-Local` is added in WinHTTP's callback, which stops the request on any other connection (`hands/windows/runtime.rs`, `socket.rs`).
  Browser tasks at a home need none of it: they go to the person's own Chrome through the relay's channel (the home spec, rules 70 and 71), the
  same on either system. Left: the try on a PC that hosts its Sylo, and a PC's setup, which has
  no Sylo in Chrome page (only Settings has it).
- **The host's connection to the edge on Linux.** A `driver::System` for Linux (a WebSocket client over rustls, both in the lockfile, or the
  system's own), and `linux::Linux` as its `Native`.
- **Windows' pages say PC but keep two Mac words:** setup and Computer use say this PC, the system tray and the home folder, and leave out macOS's
  permission rows and Remote (`apps/app/src/features/hands/here.ts`); left are "Move to the Trash" where a PC has the Recycle Bin, and Remote once a PC runs Code sessions.
- **The stop chord and take-over of the person's own input on Linux** (an X11 key grab and the idle time); Windows' are built.
- **Wayland** (design in `linux-wayland-hands.md`, not run).
- **The Computer use page and setup step** for Linux, once its host is live; Windows' show, in a PC's words.
- Pairing a code through the host (`join`) needs `Hands` on Linux too; until then the extension still gets the computer's name from the host there.

## Must be closed before the hands are wired to a task

Found in review of the parity lane. The hands are gated (nothing outside `hands/windows` and `hands/linux` calls them), so none blocks that merge, but each blocks wiring them.

1. **An elevated Sylo can drive elevated apps (Windows).** Closed: `model::unreachable` refuses an elevated target, or one at High integrity or above, whatever Sylo's own standing, and refuses every target while Sylo's own token is elevated or High; `system::host_refusal` (`model::refused_host`) says the hands must not run at all then, with the reason `host_elevated`, and the host then lists no op and runs none (`Native::no_hands`), its page told why (`hands_state`'s `noHands`) and each call of its ops too (`unsupported` with the detail `host_elevated`); your Sylo sends no op a host didn't list, so it refuses a call to an online PC that lists none itself, with the detail `no_hands` (the wire doesn't say whether Sylo runs elevated there or its app predates a PC's hands), and `sylo mac` says both causes.
2. **The capture fallback can copy a window that covers the target (Windows, and the Linux root-window capture).** Closed on Windows: `capture::pixels` takes the screen only while the window is the foreground window and is the top-level window at every point of a grid across it (32 pixels apart, at most 64 a side), checked before the copy and again after it, and only of its visible frame (the compositor's, without the invisible borders that show what is behind); otherwise `Failed::Covered` and no picture. The Linux root-window capture is still open.
3. **Missing protected apps (Windows).** Closed: KeePass 2, Keeper, NordPass, RoboForm, LastPass, Windows Security (`sechealthui`, with `securityhealthui`), `useraccountcontrolsettings`, `credwiz`, `rundll32` (Credential Manager, so every `rundll32` window), SmartScreen's prompt, Windows 11's `shellhost`, the packaged apps' frame `applicationframehost` (Settings and Windows Security draw inside it, so their top-level window is never their own) and every Sylo program of any channel (`sylo-desktop`, `sylo-desktop-*`) are protected through twins the policy protects; the device host spec lists them under "Other platforms". A click or scroll point is also refused where the deepest window there, not only the top-level one, is a protected program's (`model::reach_at`). `refused_chord` refuses Ctrl+Esc, any chord with the Windows key (the stop chord, Ctrl+Alt+Win+Period, among them), Print Screen, Ctrl+Alt+End, and the left and right modifier keys as the either-side ones.
4. **Focus can move into a password field partway through typing.** Closed on Windows: before each chunk `Input::Type` reads the focused element again and stops if it is no longer the element typing began in (`obscured`) or it or that element is a password field (`secure_field`). A field of a native framework (Win32, WinForms, WPF, XAML) is first typed into by setting its value through UI Automation where that leaves what typing would (empty, all selected, or the caret at the end), read back, so nothing is posted at all; a web page's field (Chromium, Firefox) is always typed key by key, as a rich editor would miss a set value. Linux `ensure_active` still runs once, so a polkit, pinentry or gcr dialog that takes focus gets the rest there.
5. **Linux has no refusal for other users' windows or lockers.** Refuse a target whose `/proc/<pid>` owner is not this user, one with no pid, and one whose `WM_CLIENT_MACHINE` is not this host (a `pkexec` or `sudo` GUI is drivable now). Override-redirect lockers (i3lock, xsecurelock, xscreensaver, slock) are not in the client list and AT-SPI acts through them: probe `XGrabKeyboard` (AlreadyGrabbed means refuse) and `XScreenSaverQueryInfo`.
6. **A lost X connection kills the app (Linux).** `x11.rs` swaps the X error handler per call, a process-wide race with GDK's thread, and leaves the IO error handler at Xlib's default, which exits the process. Install chaining handlers once, when the display is opened.

Also done with these: the hands' own work is per-monitor-v2 aware on its thread (`system::PerMonitor`, held by each primitive that reads or posts a point), whatever the process's awareness, without the app's manifest changing; and an app is shown in an Ask, a result and the activity log by its program's own description (`Google Chrome`), never by the Mac twin the policy knows it by. The activity panel still names an entry's app from its `target`, which is the twin's id (`com.microsoft.edgemac` reads `Edgemac` to a screen reader).

Found while closing them, and still open:

7. **The shell's own windows (Windows).** File Explorer (`explorer`) is an ordinary app, as the Finder is, but it also draws the desktop and its Shut Down dialog, and Control Panel pages (Credential Manager, User Accounts) open in its windows. The desktop (`Progman`, `WorkerW`) is now no app's window (`system::top_windows` leaves it out), so no op targets or brings it, and File Explorer runs, for `open` and `app_launch`, only while it shows a folder window. Still open: a key goes where the foreground window is the target's process, so Alt+F4 sent twice to the last folder window can reach the desktop with the second press and open Shut Down, whose default button a Return then presses: refuse keys while the desktop or a window it owns is in front. And the program list can't tell a Credential Manager page from a folder: know a Control Panel page by its shell location.
8. **Packaged apps drawn in the system's frame are refused (Windows).** Protecting `applicationframehost` keeps Settings and Windows Security out, and Calculator, the Store and every other app drawn in that frame with them. A packaged app that draws its own windows (Windows Terminal: a desktop program's entry point or runtime behaviour in its manifest) is its own app, opened and driven. Knowing a frame by the app it holds (its `Windows.UI.Core.CoreWindow` child's process) would let the others through and keep the protected ones refused.
