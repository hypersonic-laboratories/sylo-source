# Your Linux computer's hands: X11 built and measured, Wayland designed

- **Status:** the X11 side is built (`apps/desktop/src-tauri/src/hands/linux/`) and was run on a real Ubuntu 24.04 machine on 2026-10-29. Wayland is a
  design with a plan; nothing of it is written and no Wayland desktop was available to run it on.
- **Specs it touches:** none. It fills the same seams as the Mac (`commands::Native`) and leaves the policy and the take-over rules to the
  portable core. See `windows-linux-hands.md` for what the desktop app does on Linux today and `mac-hands.md` for the behavior this mirrors.
- **What it still needs from the rest of the app:** the host's connection to your Sylo (`driver::System`, the web socket, link and sign-in) and the
  hands policy, which a separate lane is redesigning so that it asks nothing per action. The connection is not wired for Linux, so the hands exist and are tested but nothing calls them yet (see "What is not wired").

## What exists

`hands/linux/` has two layers. The primitives use the standard library's types only, so they compile and are tested in a scratch crate on a machine
with no GTK headers. The adapter (`mod.rs`) turns them into the host's portable types.

| File | What it does |
|---|---|
| `session.rs` | Reads `XDG_SESSION_TYPE`, `WAYLAND_DISPLAY` and `DISPLAY`: X11, Wayland with XWayland, Wayland alone, or no screen. Says what the hands can reach and, when nothing, why. |
| `x11.rs` | libX11, libXtst and libXss through `x11-dl` (opened at run time). Top-level windows (`_NET_CLIENT_LIST_STACKING`, falling back to a scan of the root's children when there is no window manager), `_NET_WM_NAME`, `_NET_WM_PID`, `WM_CLASS`; XTEST pointer, buttons, wheel (buttons 4 to 7) and keys; any character typed through the layout's own key or a spare keycode that is remapped for the one key press and given back; `XGetImage` pictures; idle time. Every request that can fail on a window that has since closed runs under an X error handler of ours that passes other connections' errors on. |
| `atspi.rs` | libatspi opened at run time (`dlopen`, the way `keys::linux` loads PAM). Desktop, application, window, then the tree walk: role, name, description, text, bounds in screen coordinates, states, actions; `do_action`, insert and set text, focus, element at a point. Plus the one-step helper that turns the session's accessibility flag on. |
| `tree.rs` | Plain tree nodes, the bounded walk (depth 12, 400 nodes, 401 children, a stop check), the password flags, the Mac-style role names, and `flatten`, which skips layout-only containers. |
| `keymap.rs`, `idle.rs`, `png.rs`, `proc.rs`, `apps.rs` | Keysyms for the key grammar and for typed characters and the key-map lookup; idle time and telling the person's input from the hands' own; a stored-block PNG encoder (no JPEG or PNG encoder was added); a run-with-timeout helper; desktop entries, which window belongs to which app, and the protected-app mapping. |
| `mod.rs` | `impl Native for Linux`: `outline`, `inside`, `input`, `apps`, `facts`, `permissions`, `open_app`, `computer`, `now`. |

`Cargo.toml` gains `x11-dl = "=2.21.0"` under the Linux target. The crate was already in `Cargo.lock` through Tauri's window toolkit, so the lockfile
gains the edge `sylo-desktop -> x11-dl` and no crate. `README.md`'s account of the Linux dependencies should name it.

## What was measured (Ubuntu 24.04.5, kernel 7.0, an owned Linux runner, 2026-10-29)

A private D-Bus session, our own `Xvfb :93`, GNOME Calculator (GTK4), a small GTK3 fixture app, and the staging Sylo AppImage (Tauri and WebKitGTK).
The probe is a throwaway binary that calls the same primitives the adapter does.

- **Tree.** The fixture window: frame, then `AXStaticText "Pressed 0 times"`, `AXButton "Press me"` (action `click`), `AXTextField "Name field"`
  (editable), `AXSecureTextField` flagged `PASSWORD`, `AXButton "Pay now"`, each with screen bounds that matched where `XGetImage` showed them. Walk
  time 1 to 2 ms for 7 nodes, 84 to 124 ms for the 66 to 70 nodes of GNOME Calculator's window.
- **The real Sylo window** (staging AppImage under Xvfb): `document web "Sylo"`, `heading "Welcome to Sylo"`, `entry "Email address"` (editable),
  `push button "Continue"` (action `press`), `link "Terms"`, `link "Privacy Policy"` (action `jump`), 13 nodes in 24 to 28 ms, bounds in screen
  coordinates.
- **Press by action.** `do_action` on `Press me` twice moved the label to "Pressed 2 times"; GNOME Calculator `7`, `x`, `6`, `=` by `do_action` and the
  display read back through AT-SPI as `42`.
- **Click by coordinates.** An XTEST click at the centre AT-SPI gave for `Press me` moved the label to "Pressed 3 times".
- **Typing.** After focusing `Name field` through AT-SPI, XTEST typed `Hello, Sylo! e<e acute><euro sign><n tilde>` and the field's text read back identically
  (the euro sign and the two accented letters went through a spare keycode). `ctrl+a` then `Replaced` gave `Replaced`. AT-SPI `insert_text` and
  `set_text_contents` also worked.
- **Password field.** Role `password text` (number 40) maps to `AXSecureTextField`, which the portable look reads nothing of. No value is read and no
  children are asked for. Typing into one is refused in `inside` (`secure_field`), and again at the moment of typing in `input`.
- **Picture.** `XGetImage` of the fixture window, GNOME Calculator and the Sylo window gave non-black pixels and the right text. The probe wrote
  stored-block PNGs (378 KB for 420 x 300, 3 MB for 1280 x 800). Pictures show what is on the screen: two windows that overlap, as with no window
  manager here, cover each other, exactly as a person would see it.
- **Idle.** XScreenSaver's idle counter read 0 ms at first and 700 ms after 700 ms, and 0 ms right after an XTEST pointer move. XTEST input is
  indistinguishable from the person's at the X server, so `idle::person_active` compares the idle time with the time the hands last posted.
- **Unit tests, clippy and the real crate.** 22 tests pass in the scratch crate under `cargo test`, and `cargo clippy --all-targets -- -D warnings` is
  clean with the crate's own lint settings (`unsafe_code` and `undocumented_unsafe_blocks` denied, an `allow` only in `x11.rs` and `atspi.rs`). In the
  whole `sylo-desktop` crate on the same machine (WebKitGTK and GTK dev packages unpacked into a private prefix), `cargo check --lib --tests` and
  `cargo clippy --lib --tests -- -D warnings` are clean, `cargo fmt` changes nothing further, the 26 `hands::linux` tests pass, and the crate's
  full lib suite passes (680 tests, plus 187 in `host-core`).

### What the measurements said that the earlier notes did not

- **The accessibility flag was already on in every run here.** GTK3, GTK4 and WebKitGTK apps turned it on themselves as they started (the flag read
  `true` before our first call, and again after we set it `false` and launched a new app), and a new GTK3 app showed its whole tree with the flag
  forced off. The earlier note that the Sylo window showed only its frame until the flag was set came from a bare session started without the
  toolkit's hints, and could not be reproduced. So the flag step stays as a safety net (read it, set it only if it is off, never switch it off), not
  as the thing the tree depends on.
- **GTK4 gives unusable bounds.** GNOME Calculator's buttons report `x = 0, y = 0` and their own size: GTK4 extents are not in screen coordinates.
  Elements are pressed by action (which worked), and a click at a point comes from the window picture's coordinates, as on the Mac. The adapter
  does not try to correct them.
- **GTK4 nests a layout container between a window and each button**, so the walk's depth limit of 12 stopped before the buttons and used its
  element count on empty groups. `flatten` skips containers with no name, description, action or focus, and a look of Calculator reaches the keys.
- **GTK4 reports `SENSITIVE`, not `ENABLED`.** `enabled` is either.
- **An `Atspi` call returning no object must not be wrapped.** A first version built a handle around the null and unreferenced it, which libgobject
  reported four times per window. `then_some` evaluates its argument; the handle is built lazily now. The latest run prints no GLib warning.

## How the adapter differs from the Mac's

- **Protected apps.** `sensitive::PROTECTED_APPS` and the terminal and browser lists name macOS bundle ids. Until they list Linux ids, the adapter maps
  Linux apps that play those roles (authentication prompts, settings, password managers, the screen locker, terminals) onto the Mac id that
  stands for the role (`apps::policy_id`), and Sylo's own windows onto `im.sylo.desktop`, so the portable floors refuse them. The proper fix is
  a Linux section in `sensitive.rs` (outside this lane).
- **`menu`.** The Mac presses a menu item through its menu bar. AT-SPI menus work the same way but GTK4 apps draw them as popovers that are not in the
  tree until opened, so `menu` answers `unsupported` here. A click on the menu bar item and on the item by reference works.
- **Permissions.** Nothing is asked of the person on X11. `permissions()` reports Accessibility and Screen Recording as granted when a session lets
  the hands in, and the Mac's other permissions as unknown. On a session with no X display they read not granted and every op answers
  `unsupported` with the reason (below).
- **No Ask.** Sylo shows no confirmation of its own before a click or typing: the rule is no device prompts except payments and the Vault. `ask` returns
  `None` and `confirm` answers closed, so a call the policy would hold for a yes is refused, never let through, until the policy lane settles it.
- **Reading the screen's text.** `recognize` (text recognition on a picture) is not filled; the tree is the primary read.
- **Locked screen.** Read from `loginctl show-session -p LockedHint` and the GNOME screen saver's `GetActive`. A session with neither (a plain X
  server) reads as unlocked, and a locker that sets neither is caught by the window-at-the-point check.

## The session check, and what a person on Wayland sees

`Session::detect` reads the environment. `reach()` answers:

| Session | Reach |
|---|---|
| X11 (`DISPLAY`, no Wayland) | Everything. |
| Wayland with XWayland (`WAYLAND_DISPLAY` and `DISPLAY`) | Only windows the X server lists. A native Wayland app is not in that list, so `find` does not see it and the call answers that the app has no window. Nothing is clicked "near" it. |
| Wayland alone | `Unavailable`: "This is a Wayland session with no X display, and Wayland lets no program press or read another program's windows without the screen sharing portal." |
| Neither | `Unavailable`: "There is no screen here: no X display and no Wayland session." |

Under XWayland, XTEST events reach only X clients, and the compositor may not let an X client read other windows' pixels. `XGetImage` of the root can
return black. The adapter does not know which, so a look on XWayland returns the AT-SPI tree (which works) and the picture path says what it saw.
This is the least tested part and is listed under unverified.

## Wayland design

### Why portals

A Wayland client cannot see, move or inject into another client's windows, by design. Two portals cover what the hands need, and both go through the
person's desktop, which asks them:

- `org.freedesktop.portal.ScreenCast` for pictures: a PipeWire stream of a monitor or a window.
- `org.freedesktop.portal.RemoteDesktop` for input: pointer motion, buttons, wheel and keys, absolute to a ScreenCast stream.

AT-SPI is unchanged: it is D-Bus and does not go through the compositor, so the tree, text, `do_action` and focus work as on X11. Element
bounds on Wayland are window-relative for native Wayland windows (the compositor does not tell clients where windows sit), so a click by
reference is an `do_action` and a click at a point is in the stream's coordinates.

On this Ubuntu 24.04 machine the portal frontend is xdg-desktop-portal 1.18.4 with `xdg-desktop-portal-gnome` 46.2, `pipewire` 1.0.5 and `libei1`
installed. On a private session bus with no desktop session the frontend exposed Camera, Trash and the other portals but **neither ScreenCast nor
RemoteDesktop** (`introspect` listed no such interface, and a `CreateSession` call answered "No such interface"). So the first check is an
introspection of `/org/freedesktop/portal/desktop`: absent means `Unavailable`, with the reason "This desktop doesn't offer screen sharing."

### The flow

1. **Create one session for both.** `RemoteDesktop.CreateSession`, then `SelectDevices(types = keyboard | pointer, persist_mode = 2, restore_token = <kept>)`,
   then `ScreenCast.SelectSources(session, types = monitor | window, multiple = false, cursor_mode = embedded, persist_mode = 2, restore_token = <kept>)` on
   the same session handle, then `RemoteDesktop.Start`. One prompt covers both.
2. **Where the prompt shows.** The compositor's own portal backend draws it (GNOME's "Share your screen and allow control" dialog from
   xdg-desktop-portal-gnome, Plasma's from xdg-desktop-portal-kde). Sylo does not draw it and cannot answer it. The person picks the screen or
   window to share and says yes.
3. **Pictures.** `Start` returns `streams` with a PipeWire node id and size. `OpenPipeWireRemote` returns a file descriptor. Frames are read from that
   node (see "Frames" below).
4. **Input.** `NotifyPointerMotionAbsolute(stream, x, y)`, `NotifyPointerButton(evdev_code, state)` (`BTN_LEFT` 0x110, `BTN_RIGHT` 0x111,
   `BTN_MIDDLE` 0x112), `NotifyPointerAxisDiscrete(axis, steps)` for the wheel, `NotifyKeyboardKeysym(keysym, state)` for typing (the portal
   resolves it through the layout, so any character types, with no spare-keycode trick) and `NotifyKeyboardKeycode` for chords. Where the portal is
   version 2 or later, `ConnectToEIS` hands back a libei socket for lower latency; the plan starts with the D-Bus calls.
5. **The restore token.** `Start`'s response carries `restore_token`. Kept in the app's own folder (not in the person's settings file), a later
   `SelectDevices` and `SelectSources` pass it back and the desktop re-shares the same screen with no dialog. `persist_mode = 2` keeps it until the
   person revokes it in the desktop's settings (GNOME: Settings, Privacy, Screen Sharing). A revoked or stale token falls back to the dialog, and
   that is the one place Sylo asks again.
6. **Closing.** `Session.Close` ends it. The desktop shows its own "sharing" indicator for as long as a session is open, so the session is opened
   for a call (or a short run of calls) and closed after, not held all day.

### What setup says

Setup tells the person what is coming, once, in its own words; it is a step of setup and never a question before an action. On a Wayland session
the Computer use step says, in the same plain language the Mac's step uses: that Sylo needs the desktop's permission to see and use the screen, that the desktop will show its own
sharing dialog once (and says "remember" if the person chooses it), where to turn it off later, and that Sylo can't see or press other apps until
they say yes. It never says the dialog "is Sylo's". If the portal answers cancel, the line says the person said no and nothing was shared. The desktop's own
portal dialog is the only prompt.

### Frames

PipeWire gives a DMA-BUF or shared-memory video stream, not a picture. Three ways to get one frame, in order of preference:

1. `libpipewire-0.3` opened at run time like libatspi and a small `pw_stream` consumer (connect to the node on the portal's fd, take one buffer in
   `SPA_VIDEO_FORMAT_BGRx` or RGBx, copy it, disconnect). No new crate. The hardest part of the plan.
2. GStreamer's `pipewiresrc fd=<fd> path=<node> num-buffers=1 ! videoconvert ! pngenc`, run as a child process, when GStreamer's pipewire plugin
   exists on the machine. The AppImage carries GStreamer's core, base and good plugins, which do not include `pipewiresrc`, so this depends on the
   host.
3. The Screenshot portal, which needs a prompt every time unless the desktop says otherwise. A last resort for one picture, not for a look.

### Compositors

- **GNOME (Mutter) on Wayland:** ScreenCast and RemoteDesktop both implemented, with restore tokens since GNOME 43. The design's primary target.
- **KDE Plasma (KWin) on Wayland:** both implemented, with restore tokens. The same flow.
- **wlroots (sway, Hyprland):** `xdg-desktop-portal-wlr` implements ScreenCast only. Input would need the compositor's virtual-pointer and
  virtual-keyboard protocols, which a client may use without a prompt on some compositors and not on others. Out of the first plan.
- **Not tested:** none of these was run. This machine has no desktop session (the login screen only), and the portal frontend there lacks the two
  interfaces, which is the only portal fact measured.

### The stop chord and taking over

- **No global key grab.** A Wayland client cannot listen for keys while another window has focus, so the Mac's Control, Option and Command and period chord
  cannot be heard anywhere in the desktop. Sylo's own window can hear it when it is focused. The `GlobalShortcuts` portal (xdg-desktop-portal 1.17
  and later, supported by GNOME 48 and Plasma) can bind a shortcut, but the person assigns the keys in the desktop's dialog and Sylo cannot
  choose them. The plan registers a stop shortcut through it where it exists and shows the person how to set it.
- **The other stops stay.** Pause in Sylo's window and on the phone, and the call's time budget. The take-over limits that
  need the person's real input (stopping when they touch the mouse) are weaker on Wayland: the portal's own input counts as activity to the idle
  monitor on at least some compositors, so the idle comparison used on X11 may not tell the person from the hands. Until measured on a real
  desktop, the Wayland path asks the person to leave the computer alone during a run and says so in setup.
- **Idle time on Wayland:** `org.gnome.Mutter.IdleMonitor.GetIdletime` on GNOME, `ext-idle-notify-v1` where the compositor has it. Unverified.

## Numbered plan, with estimates

1. **Wire X11 into the host (about 1 day, in this lane's follow-up).** Build `driver::System` for Linux (the web socket, link and sign-in, as
   `macos::socket` does) and call `hands::linux::Linux` from `hands::open`; replace `other.rs`'s answer on Linux.
2. **The folder picker on Linux (under a day).** `Native::pick` through GTK's file chooser, for the person's own choice of a folder. There is no
   Ask window: nothing asks before a click or typing.
3. **Take-over and the stop chord on X11 (1 day).** Poll `idle::person_active` before every event (done in the adapter), add an X key grab for
   the stop chord in `x11.rs` on a thread of its own with `XGrabKey`, and a visible overlay while an op runs (a click-through window around the
   target's frame; `XShape` input region).
4. **Linux ids in the protected-app lists (half a day).** Add the desktop ids and the terminal names to `sensitive.rs`, retire `apps::policy_id`'s
   mapping. Needs the host-core owner.
5. **Settings and setup (1 day).** The Computer use page on Linux with the rows that exist (nothing to grant on X11, the desktop's sharing dialog on
   Wayland), the setup step, and the copy.
6. **The portal client (2 days).** `org.freedesktop.portal.ScreenCast` and `RemoteDesktop` through `gtk::gio` (`gio-sys` is already in the graph, so
   no D-Bus crate is added): session, devices, sources, start, the Request and Response signals, the restore token kept in the app's folder.
7. **Frames from PipeWire (2 to 3 days).** A `libpipewire-0.3` `dlopen` consumer, one buffer per picture, with a fallback to GStreamer's `pipewiresrc`.
8. **Input through the portal (1 day).** `NotifyPointer*` and `NotifyKeyboard*` behind the same `Native::input` as X11; the adapter picks the portal
   on Wayland and XTEST on X11.
9. **Run it on real desktops (2 days, needs machines).** GNOME on Wayland (Ubuntu 24.04), Plasma on Wayland (Kubuntu or Fedora KDE), and GNOME on X11,
   each with the person's real input present, to settle the idle, the overlay and the restore-token behavior listed as unverified.
10. **The stop shortcut through `GlobalShortcuts` (1 day, after 9).**

The X11 path is steps 1 to 5 and is about a week of work after this lane. The Wayland path is steps 6 to 10 and is about a week more, and
the second week depends on step 9's findings.

## What is not wired

- The host's connection to your Sylo: `hands/linux` has no `driver::System`, so `hands::open` still answers through `other.rs` and the page sees
  `supported: false` on Linux.
- The native folder picker (`Native::pick` answers cancelled). `ask` and `confirm` stay closed: no prompt is planned.
- The Computer use page and setup step for Linux.
- `README.md`'s dependency account, which should name `x11-dl`.

## Unverified

- Everything on a real Wayland desktop: the portals, restore tokens, frames, input, idle, `GlobalShortcuts`.
- XWayland behavior of `XGetImage` and XTEST.
- Any desktop other than a bare X server: a window manager's stacking and activation (`_NET_ACTIVE_WINDOW`) was not exercised, only the
  no-window-manager path, so `activate` through the window manager is untested.
- A toolkit other than GTK3, GTK4 and WebKitGTK (Qt, Electron) and the case where the accessibility flag really is off at start.
- The adapter's `Native` methods run end to end through the host: the primitives were run on Linux (the probe calls the same code), and the adapter
  was compiled, clippy-checked and unit-tested in the real crate, but no call went through `exec`, so `find`, `target`, `facts`, `outline` and
  `input` have not been run against a live window.
