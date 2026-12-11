# A Windows PC is a device host

- **PR:** #3427
- **Rules:** none added; 887 and the `platform` rows of the `hosts` and `host_hello` tables amended in place; capability `windows_host` (`CAPS`), no new minor
- **Deep-gated:** yes

The desktop app on a Windows PC links as a device host, as the Mac's does (rules 74 to 88): the same `hello` and `host_hello`, the same identity, trust on first use or host proof (rules 78 and 972), the same calls, results, budgets, asks, pauses and grants. Linux is not a device host.

**The capability.** On a connection whose `hello` said `windows_host`, a host's `platform` may be `windows`. A host's `host_hello` that names `windows` on a connection that did not say it is `invalid_frame` (rule 7), which closes the connection before anything about the link is read (rule 76). The capability gates the value alone: a `host_hello` naming `macos` is taken with it or without it.

**The `hosts` frame.** A client that said `windows_host` is sent every linked host, a Windows PC with `platform` `windows`. A client that did not say it is sent `hosts` without the Windows PCs, as a connection below minor 94 is sent it without the box's code host (rule 888): an older build refuses a platform it doesn't know, and with it the whole frame. Such a client may still be sent a PC's `hostId` in other frames (a coding session's host, a run's), which it shows as a computer it can't name, as rule 888 says.

**A link keeps its platform.** A `hostId` linked as `windows` never passes as `macos`, `chrome` or `cloud`, and one linked as any of those never passes as `windows`, with its right secret or not: the server closes such a connection with 1008, as for a wrong secret (rule 78).

**One of the person's computers.** Your Sylo treats a host of `windows` as it treats one of `macos`: both are the person's computers, and the hosts `sylo mac`'s calls go to (a call that names none goes to the one computer online, and the box's code host and the person's Chrome are never among them, rule 887). What the desktop app says of the computer it runs on (`machine`, rule 825; the `+m.` mark of `hello.client`, rule 824) names a Windows PC as it names a Mac. The edge Worker tells the desktop app on Windows from a browser on Windows by the connection's `Origin`, which is the desktop app's own (`http://tauri.localhost` or `https://tauri.localhost`), never by its `User-Agent`, which WebView2 shares with Edge; it reads the `User-Agent` only to say which of the two computers a desktop app runs on. A Windows PC's desktop app is never taken to run on a Mac, or a Mac's on a Windows PC.

What a Windows PC can carry out is the ops it lists in `ops` (the device-host spec), which need not be a Mac's: your Sylo sends a host only an op it listed, and answers any other `unsupported` before any host is asked (rule 80).

**Vectors.** Four cases are added (`round-trip-hosts-windows`, `round-trip-hosts-windows-without-capability`, `receive-host-hello-windows`, `receive-host-hello-windows-without-capability`), and `round-trip-hosts-unknown-platform` names `linux`, a platform no version knows, where it named `windows`.
