# A view is its window's own, and control is held per window

- **PR:** #2348
- **Rules:** 49 to 52, 55, 124 to 127 and 159 (amended in place; no new rule number, op or code; `hello.minor` 36, `WINDOW_VIEWS_MINOR`; deep-gated)

From minor 36 `view_open` takes `screencast`, `true`, with `window` or without: with none the view is of the home window (the first window is not always `w1`; window numbers keep counting across Chrome's restarts), `not_found` when there is none. `view_open` answers `{"view", "window"}` for a window view, and for a neko view opened on a window, naming the window it is on; the edge holds the view's control in that window's record. Such a **window view** is served by the
broker itself, never by neko, and needs no relay (`no_relay` is never its answer; `relay_set` is not asked for it). On the view's connection the
broker speaks the events of a view of pictures (rule 126): `system/init` with the view's session, the picture's size and the window's holder,
`screen/updated` when the picture's size changes, `control/host` when the window's holder changes, `sylo/focus` (rule 127) for the held window.
On `sylo/pictures` it starts the DevTools screencast (`Page.startScreencast`, JPEG) of the window's current tab through that tab's own session,
moving to the window's new current tab when it changes, with one fresh capture a second while the page stands still; each picture is one binary
message of at most 900 KiB, the newest sent, none kept or logged. The screencast stops when no view of the window asks.

The window view's input (`control/move`, `control/buttondown`, `control/buttonup`, `control/scroll`, `control/keydown`, `control/keyup`,
`control/touchbegin`, `control/touchupdate`, `control/touchend`) is taken only from the view that holds the window, scaled from the picture's
pixels to the page's, and sent with `Input.dispatchMouseEvent`, `Input.dispatchKeyEvent`, `Input.insertText` or `Input.dispatchTouchEvent`
into the window's current tab alone. Keys outside the box's keysym list are dropped. `clipboard/set` is kept, and Control or Meta with V
inserts it; the page's copy is not sent to the device. `sylo/viewport` from the holder sizes the held window's tabs alone
(`Emulation.setDeviceMetricsOverride`, the nearest of rule 129's modes at the box's scale), cleared when the hold ends.

**Control is per window.** `view_control` `person` gives the view's person the view's window and no other: a hold of another window is
untouched. A take of a window another view holds takes it from that view first, which is told by `control/host` at once. No window view
moves a window between desktops. While a window is held, rule 51's refusals apply in it and to its tabs in pop-up windows; every other window
runs as with nobody watching, except that a call that acts in the page of a window whose current tab is in a pop-up is
refused while any window is held (Chrome opens a pop-up's links in its last active tabbed window, which may be the held one). A neko view (one opened without `screencast`) keeps rules 48 to 55 and is box-wide: its take first takes back
every window hold, and a window view's take first takes back a neko view's hold, so a box has one neko hold or any number of window holds.
`view_control` and `view_close` answer `holders`, `{<window>: <view>}`, every window held after the call, beside `holder`, the holder of the
call's view's window (`null` for none). `view_show` is not asked for a window view; asked, it answers `shown` and changes nothing.
