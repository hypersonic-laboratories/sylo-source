# The browser box

Your Sylo's browser is a full Google Chrome, not headless, in a container of its own: the box. One person, one box. neko streams the
box's X display over WebRTC, so the person can watch Chrome work and take it over from the app; the broker in the box takes your Sylo's
connection and drives the same Chrome over the DevTools protocol, on a pipe only the broker holds. On Cloudflare the box is a Container that the
person's own Durable Object owns; on a developer's machine, Docker stands in for it.

The image is neko's Google Chrome image with the broker, our launcher, Chrome policies and preferences, neko's settings, screen modes of a desktop's and a phone's shapes and touch input, and the crypto core's WebAssembly module for the broker's filler and the home's backups. It is also your Sylo's computer: git, a C
toolchain, Python 3, Claude Code and Codex, and a terminal the person signs in to them from ([below](#coding-in-the-box)), where the broker
runs the code of `sylo computer run` in `~/Sylo`. The box holds no model, none of the
person's keys and no policy of its own: every decision is made in your Sylo's Durable Object, and the box carries out what it's asked
([the browser-box spec](../../docs/specs/browser-box/v1.md)), but for its own rules for the fields only the person fills and for a fill.

## What's here

| File | What it does |
|---|---|
| `image/Dockerfile` | The image: the broker and what it imports installed from the lockfile on the Node image, then neko's Google Chrome image, pinned by digest, with the coding tools, Node, the broker, the crypto core's release module (built in the checkout first: `pnpm gates:rust`, then `pnpm build:wasm`) and the files below in their places |
| `image/Dockerfile.dockerignore` | Keeps everything out of the build but the workspace's manifests and lockfile, the broker, the image's files and `@sylo/protocol`'s sources, where the build reads it: Wrangler's doesn't, so the install stage runs with `CI` set and the image takes only named paths from it |
| `image/box-start.sh` | The box's entry: takes the start's id and secret out of the environment into a file only root reads, makes `~/Sylo`, then starts supervisord |
| `image/chrome-launch.sh` | Starts Chrome as a person runs it: a maximized window, its profile at `/home/neko/profile`, DevTools on the broker's pipe and no port, scale 1.5, smooth scrolling off, every window's pages run as the front one's (no timer throttling or backgrounding of a window another covers, as up to four tasks share the display), its own sandbox unless `CHROME_SANDBOX=0`; it refuses more switches that would open DevTools, or that would carry a second `--disable-features`; it tells Chrome not to fetch the optimization guide's models, which would land in the box's downloads folder. That drops Safe Browsing's client-side phishing model, Translate's language-detection model and two models of no security use (page visibility, omnibox tail suggestions); Safe Browsing's lists, the component updates and the dictionaries stay on |
| `image/supervisord.conf` | Replaces the base image's supervisord settings: the X server, PulseAudio, the window manager (which waits for the X server's socket) and the broker, which runs Chrome and neko itself, side by side |
| `image/policies.json` | Chrome's managed policies: no password manager, autofill, sync, sign-in, extensions or file pickers; downloads only into the box's own folder, where the broker keeps those of a few types (the browser-box spec, rules 136 to 141), none Chrome finds dangerous; a PDF a page opens downloaded rather than shown in Chrome's viewer, and no printing, so a page's print stops nothing and the broker makes its PDF (rule 137); no leaked-password warning, which covers the page and blocks the task's clicks after a sign-in with a known password; a blank new tab at start, not the last session; notifications and pages' clipboard reads refused; no translate bar, default-browser prompt, promotion tab or ad-privacy prompt over a page, while a site may still ask for its location; the URL policy (below) |
| `image/pip.conf` | pip's global settings (`/etc/pip.conf`): installs go past Debian's guard on its own Python; the box's user, with no sudo, gets them in `~/.local` by pip's own fallback, and a venv keeps its own |
| `image/npmrc` | Node's global npm settings (`/usr/local/etc/npmrc`): the box's user's `npm install -g` and `npx` go to `~/.local`, kept with the home folder |
| `image/user-tools.sh` | The terminal's login shell (`/etc/profile.d`): `~/.local/bin` on its `PATH`, after the system's own directories |
| `image/local-addresses.pac` | The proxy script `policies.json` carries as a data URL: an address that is, or whose name resolves to, a loopback, private, link-local or unspecified address goes to a proxy nothing listens on, so Chrome refuses it; everything else goes direct |
| `image/preferences.json` | The profile's first preferences: the window maximized; geolocation, camera, microphone and notifications refused |
| `image/neko.yaml` | neko's settings: the 1920x1200 desktop screen, its touchscreen driver, H.264 from x264 (superfast, 4 Mbps, `qp-max` 30), no UDP port of its own; no chat, file transfer, open-in-app or runtime plugins, no metrics or profiling page (the broker sets the same in neko's environment) |
| `image/xorg.conf` | The base image's dummy X server, with phone and desktop shaped modes added |
| `image/claude-managed-settings.json` | Claude Code's managed settings: its telemetry, error reports, feedback and updates off ([below](#coding-in-the-box)) |
| `image/codex-managed-config.toml`, `image/codex-requirements.toml` | Codex's managed defaults and requirements: its analytics, feedback and update check off, its sign-in in a file of the home folder |
| `image/box-menu.xml`, `image/box-terminal.sh` | The window manager's one menu, and the terminal its one entry opens in `~/Sylo` |
| `image/box-open.sh` | What a program a run started opens a page with (its `BROWSER`): the address goes to the box's own Chrome |
| `apparmor.profile` | The AppArmor profile a box runs under on a Docker host with AppArmor: Docker's default with the mounts bubblewrap makes allowed (below) |
| `seccomp.json` | The seccomp profile a local box runs under: Docker's default with one rule added for Chrome's sandbox (below) |
| `src/broker/` | The broker (below) |
| `src/box.ts` | The local runner's functions: build the image, start a box, stop it, report its state |
| `src/main.ts` | The runner's command line |
| `src/image.test.ts`, `src/box.test.ts` | What must stay in step (below), and the runner's arguments |

## The broker

TypeScript run by Node 26 in the box (Node strips the types; the image carries the workspace's layout so `@sylo/protocol` and its `zod`,
and `@sylo/crypto`, resolve, about 160 MB more than the base image, nearly all of it Node itself). It is the box's side of the browser-box
spec:

| File | What it does |
|---|---|
| `src/broker/main.ts` | The entry: reads the start's id and secret from `/run/sylo-box/start.env`, drops from root to the box's user, starts Chrome and neko, listens on port 8790 |
| `src/broker/server.ts`, `websocket.ts` | The port: your Sylo's connection at `/sylo` and the views' at `/sylo/view/<id>`, the upgrade checked in rule 7's order (`Origin` refused, the secret compared in constant time, `sylo.box`), and a small WebSocket of its own for what passes after |
| `src/broker/calls.ts` | `hello` and `welcome`, one connection at a time, calls one at a time in the order they arrive, results kept 10 minutes by `callId` and sent again after the next connection's `welcome`, budgets, cancels by commit point |
| `src/broker/runtime.ts` | The ops, in rule 62's order after the first two steps: the person in control, then what the call names, then the op |
| `src/broker/browser.ts`, `ax.ts`, `keys.ts`, `cdp.ts` | The browser ops over the DevTools protocol, on Chrome's pipe (NUL-delimited JSON on its descriptors 3 and 4): tabs `t1` onwards, the accessibility tree read into the observation with refs, input events as a person's hands make them, a page that settles before it's observed; no `Runtime.enable`, and the few scripts are the broker's own |
| `src/broker/read.ts` | A read's result: `sylo web read`'s page read in a browser context of its own, never a tab, its rendered text masked and cut to one result |
| `src/broker/observation.ts`, `mask.ts` | The observation as rules 33 to 35 write it, every word a site wrote masked (card numbers, codes, secrets, as the desktop host masks them) and quoted |
| `src/broker/logins.ts` | The logins' archive (`chrome-logins-1`): cookies through the DevTools protocol, so a save leaves the page as it is, and Local Storage and IndexedDB from the profile, in a gzipped tar; a load stops Chrome, replaces them and starts it again on one blank tab |
| `src/broker/core.ts` | The crypto core's one instance in the box, from its WebAssembly binding, which the filler and the home share: the one place the broker reaches the core |
| `src/broker/filler.ts`, `filler-core.ts` | The filler (rules 74 to 83): each browser task's one-time fill key and its pending fill, the key made and each seal opened by the crypto core through its WebAssembly binding, so the broker runs no keyed operation; `browser.ts` checks the field's frame and the top-level page before and after it types, by their own sessions, and types each field in one insert |
| `src/broker/local-pages.ts` | The box's own pages (rule 73): which addresses they are, and a tab's address without what follows such a page's path, where a sign-in's return holds its code |
| `src/broker/secret.ts`, `wipe.ts` | The fields your Sylo never reads (rules 67 to 72) and what a field is for; every password or code a fill typed, wiped from every page's text a result takes, until the box stops |
| `src/broker/print.ts` | A page that asks to print (rule 137): the page's `window.print` replaced, from each document's start, by one that tells a world of the broker's, read after each action settles; the broker then makes the page's PDF with the checks of a look and keeps it as a download of the tab's window |
| `src/broker/hold.ts` | A payment's hold (rules 92 to 102): `Fetch` enabled, from the press that pays, only on the payment's tab and its frames and only for the recogniser's exact host and path; the first payment request held back and never sent, a later one failed, the processor's answer given to it, and the pattern taken away at every end; `browser.ts` types the recogniser's public test card into the processor's fields |

| `src/broker/home.ts`, `home-core.ts`, `home-archive.ts` | The home folder kept between starts (rules 171 to 180): `home_backup` streams GNU tar's pax archive of the home, but for the list below, through zstd and the core's backup sealer to the edge's route in parts of 8 MiB; `home_key` and `home_restore` read a backup back through the core's opener into a folder of the restore's own, swapped in only once the core finds it whole; `home_status` says how far either got, with the count of the coding programs' sign-in files' changes. A fourth line of calls, so neither ever holds up Chrome, a view or a run |
| `src/broker/neko.ts`, `views.ts` | neko started with credentials the broker makes and the relay your Sylo sets; a view's session made through neko's own API, control given or taken back, and its connection joined to neko's signalling, passed on unread |
| `src/broker/relay-bridge.ts`, `relay-probe.ts` | The relay's TLS or TCP addresses given to neko as a TURN server over UDP on the loopback, each of neko's ports carried over a TLS (or TCP) connection of its own (only a port neko holds, by Linux's `/proc`, looked at again at every sweep while the connection is open), since neko's ICE agent makes no usable candidate of a TURN server it reaches over a stream; `relay_set`'s `reach`, how the box reached the relay over UDP and over TLS; and the bridge's counts, by TURN message type alone, which `view_close` answers with for your Sylo's log |
| `src/broker/window-views.ts`, `window-stream.ts`, `window-input.ts` | Window views (change `window-views`, `view_open` with `screencast`, from minor 36): a view of one window that the broker serves itself, never neko and with no relay. On the view's connection it sends what neko would to a view of pictures (`system/init`, `screen/updated`, `control/host`, `sylo/focus`); the stream is the DevTools screencast of the window's current tab through that tab's own session (moved when the window's current tab changes, frames acknowledged at most about ten a second, one capture a second while the page stands still), fed through the same `PictureFeed`; the input of the view that holds the window (`control/*`, `clipboard/set`, `sylo/viewport`) is turned into `Input.dispatchMouseEvent`, `dispatchKeyEvent`, `insertText` and `dispatchTouchEvent` for that tab alone, and the shape into `Emulation.setDeviceMetricsOverride` on that window's tabs. Control is held per window (`holders`); a take moves a window from the view that held it and tells that view's connection at once; no desktop moves |
| `src/broker/desktops.ts` | The person's own desktop (rule 51), for a neko view's hold (a window view's moves nothing): while a view's person holds a window, `xdotool` moves it to the window manager's second desktop and shows that one alone, so no other window can take their keys or come in front; the Dockerfile gives openbox two desktops and opens every new Chrome window on the first |
| `src/broker/chrome.ts` | Chrome's process: started on a blank tab with its DevTools on a pipe of the broker's, stopped as a person closes it, its sandbox read from its renderers' seccomp status |
| `src/broker/e2e.ts`, `*.e2e.test.ts` | The tests against Chrome in a real box (below): every op, the secret-class fields, a read, and the lockdown |

The broker starts Chrome and neko rather than supervisord: a load stops Chrome while the archive goes in and starts it again, Chrome's
and neko's environments are the broker's to set (neither ever gets the start's secret), neko starts again with each relay, and a
DevTools pipe goes only to Chrome's own parent.

## The settings, and what must stay in step

They were chosen on a phone and stand together; `src/image.test.ts` fails when one moves without the others.

- **The screen.** neko's `desktop.screen` (`neko.yaml`) must be a mode the X server has: a `Modeline` in `xorg.conf` and a name in its
  `Modes` list.
- **The width pages see.** Chrome's `--force-device-scale-factor` (`chrome-launch.sh`) divides the screen's width to CSS pixels: 1280 on the desktop screen the box starts with (1920 pixels at scale 1.5), and 512 on a phone's shape (768 pixels), the width near Chrome's narrowest window.
- **The profile.** `/home/neko/profile` in the launcher (`--user-data-dir`), in the Dockerfile (where the preferences go and who owns
  them) and in the broker. Chrome refuses a DevTools port on its default profile path, hence a path of our own.
- **DevTools on a pipe.** The launcher starts Chrome with `--remote-debugging-pipe` and no port, and refuses `CHROME_EXTRA_FLAGS` that
  would open one; the broker spawns it with descriptors 3 and 4 as pipes and is the only one holding them. The image exposes no port, nothing
  forwards one, and the runner publishes only neko's page, its video port and the broker's port. The policies must not set
  `DeveloperToolsAvailability` to 2: it refuses every DevTools client's attach to a page, the broker's over the pipe too. The person is
  kept from DevTools by `devtools://*` in `URLBlocklist`, which Chrome checks before it opens a DevTools window.
- **The URL policy.** `URLBlocklist` refuses `file:`, `chrome:`, `chrome-untrusted:`, `chrome-extension:`, `devtools:`, `view-source:`
  and `javascript:` pages, and the metadata host, which Chrome never asks a proxy script about. It leaves out `localhost`, `127.0.0.1` and `[::1]`, so a
  tab may load what a program on the box serves (rule 73): that's how a program finishes a sign-in that returns to it, and how a dev server is looked at.
  A page's own requests there stay refused, by the local-network policies. `URLAllowlist` lets through the PDF
  viewer and the parts of Chrome's own window that are pages (under `.top-chrome`, such as the address bar's suggestions), which the broker
  never counts as tabs. `ProxySettings` runs `local-addresses.pac`, mandatory, so a script that fails refuses everything rather than going
  direct: it carries the script as a base64 data URL, which `src/image.test.ts` holds to the file, so a change to the script means
  re-encoding it there. The local-network policies refuse a page's own requests to more private addresses without asking. New tabs open
  `about:blank`, as `chrome://newtab` is refused.
- **The start's secret.** `box-start.sh` writes it where the broker reads it (`/run/sylo-box/start.env`) and unsets it before
  supervisord starts; only root controls supervisord.
- **The base image,** pinned by digest. neko rebuilds its tags with each Chrome release, so the digest fixes Chrome's version as well.
  To move it: `docker buildx imagetools inspect ghcr.io/m1k1o/neko/google-chrome:<tag>`, put the index digest it prints in the `FROM`
  line, build, and run a box. Node's image is the backend's (`apps/api/Dockerfile`), Debian trixie like neko's.
- **What a page sees of the browser.** Chrome is the full Google Chrome on a display, and the launcher only takes away what marks it as driven:
  `--disable-blink-features=AutomationControlled` clears `navigator.webdriver`, which Chrome sets whenever it has a DevTools pipe or port.
  WebGL stays off, as it is with no GPU. The software renderer (SwiftShader) is not turned on: untrusted pages' shaders would run in it in
  the GPU process, and measured on a CPU-only host with the launcher's switches (Chrome for Testing 154, 16 cores, one run each) `--use-angle=swiftshader`
  is what turns it on (`--enable-unsafe-swiftshader` alone does not), at no idle cost (about 940 MB for the whole Chrome either way, 0 to 1% CPU,
  17 MB more for a page that makes a context, 13 to 28 ms to make one) but with a page that draws 3,000 triangles a frame holding 190% to 410% of a
  core (the box has two) at 19 to 32 frames a second. A page then reads `ANGLE (Google, Vulkan ... SwiftShader Device ...)` as its renderer, a name
  fingerprinting scripts list as a virtual machine's, and CreepJS's "like headless" went from 44% to 50%, so it does not look more like a person's
  browser either. Earlier, from another machine's own address (20 sites, 3 loads each), the one switch alone met 2 checks and 3 refusals in 60 loads, against 4
  and 3 with the renderer on as well; before either, 7 and 2 in 40. The time zone and language come from the person (`TZ`, `LANG`, `LANGUAGE` in the box's
  environment), so the zone, `Accept-Language` and `navigator.languages` agree. The user agent is Chrome's own (no "Headless", client hints that
  match it).

## Coding in the box

The box is also the computer your Sylo works on code and files in. The image carries what that needs; nothing in the box starts any of it
but the broker's computer calls and the code host's coding runs, and Chrome, its launch, policies and proxy script and neko are as they were.

- **The programs.** Claude Code (`claude`) and Codex (`codex`), each at an exact version (`CLAUDE_CODE_VERSION`, `CODEX_VERSION` in the
  Dockerfile), in `/usr/local/bin`: the vendors' own Linux builds, Claude Code's from where its own installer downloads it and Codex's from
  its GitHub release, each checked against the SHA-256 the Dockerfile pins for amd64 and arm64 before it goes in. Not the npm packages:
  a checked download keeps the hash in this repository and runs no vendor script at build time (Claude Code's package copies the same
  build into place from an install script; Codex's carries copies of tools besides, 430 MB unpacked against the build's 297 MB), and an
  installer would put each in the home folder and update it there. To move one, take a release at least 7 days old (the repository's
  release age), its version and its two hashes: Claude Code's from `https://downloads.claude.ai/claude-code-releases/<version>/manifest.json`
  (`linux-x64`, `linux-arm64`), Codex's from its release's assets (`codex-x86_64-unknown-linux-musl.tar.gz`,
  `codex-aarch64-unknown-linux-musl.tar.gz`). `pnpm deps:check:box` (`BOX_PROGRAMS` in `tools/src/deps-check.ts`) holds them to it, as it does
  the crates: each version by when npm's registry says its vendor published it, and each file the image downloads by when its host says it
  last changed, so a file replaced under an old version is young again. It fails when it can't read a time, after some
  four minutes of tries, and takes no exception. CI makes it when the Dockerfile, the check or the release age changed, and in every full run.
- **Codex's bubblewrap.** The sandbox Codex keeps its commands in on Linux is bubblewrap, and the box's is Codex's own build, the `bwrap`
  its release ships (bubblewrap 0.11.2), from the same release as `codex` (`CODEX_BWRAP_SHA256_AMD64` and `_ARM64`, the hashes of
  `bwrap-x86_64-unknown-linux-musl.tar.gz` and `bwrap-aarch64-unknown-linux-musl.tar.gz`; moving Codex moves these too, and the
  same check holds them to the release age). It goes in as `/usr/local/bin/bwrap`, root's, beside `codex`: the first `bwrap` on every `PATH` in the box, which is
  where Codex looks first, and where its fallback to a bundled copy looks too; the build fails if the image holds Debian's package or any
  other `bwrap`, and the code host checks this one file. Why not Debian's: Cloudflare's container won't mount a fresh `/proc`, and Codex
  then runs without one only when bubblewrap words the refusal as bubblewrap before 0.12 does (`Can't mount proc on /newroot/proc`).
  Debian trixie's 0.12 words it `on /proc`, so Codex kept the mount and every sandboxed command failed; Codex's own build words it the old
  way, so its fallback works. The cost, until Codex reads the newer words and the box can go back to Debian's maintained package: without a
  fresh `/proc`, a Codex command sees the box's own process list and command lines (other processes' root, folders, environment and memory
  stay closed to it), and the box runs OpenAI's build of bubblewrap.
- **The tools.** git, `build-essential`, Python 3 with `venv`, numpy, pandas and matplotlib, ripgrep (which both programs search with; Codex's build
  carries none) and xterm, from the base image's Debian, with nothing they only recommend. They come at the versions Debian has when the image is built: the
  base's digest fixes its own packages, not these. `libexpat1` and `libbrotli1` are named in the same install so the base's copies, which
  its digest leaves at the versions it was built with, are raised to Debian's security releases.
- **Quiet.** Each program's own opt-outs, in root's files that the box's user can't write and whose settings their own don't override:
  - `claude-managed-settings.json` is Claude Code's managed settings (`/etc/claude-code/managed-settings.json`), above every settings file
    of the user's, its `env` overwriting the shell's: no telemetry, error reports, feedback or its surveys, no install of the official
    plugin marketplace, none of the rest of its non-essential traffic (release notes, feature flags, update checks), and no update at all,
    so the version stays the image's (`DISABLE_UPDATES`); `DISABLE_INSTALLATION_CHECKS`, as it's installed outside its installer's place.
  - `codex-managed-config.toml` is Codex's managed defaults (`/etc/codex/managed_config.toml`), applied over the user's `config.toml`
    and command line at every start: no analytics or metrics (`analytics.enabled`, `otel.metrics_exporter`), feedback or update check.
  - `codex-requirements.toml` is what no setting may change in Codex (`/etc/codex/requirements.toml`): no update check, no feedback, and
    its sign-in kept in `~/.codex/auth.json` (`cli_auth_credentials_store`).

  What neither turns off is the person's own use of the vendor: the model's requests, which carry the code and whatever the program
  read, and the sign-in and account checks, under the person's own account and its data settings. Claude Code also sends the host of each
  page its web fetch reads to Anthropic, to check it against a blocklist.
- **The terminal.** `box-terminal.sh` runs xterm in `~/Sylo`, maximized, with what's selected put on the clipboard neko passes to the
  person's device. The window manager's one menu (`box-menu.xml`) opens it, by Ctrl+Alt+T or a right click on the desktop, on the desktop
  on show: the person, in a view they hold, opens it and signs in with the vendors' own flows (`claude`, which asks at its first start;
  `codex login --device-auth`). `BROWSER` is a no-op there, so a sign-in prints its address for the person's own device instead of opening it in the
  box's Chrome, the browser your Sylo drives. Nothing of a sign-in passes through the broker, your Sylo or the model, and no call opens the
  terminal: your Sylo's input reaches Chrome over the DevTools protocol, never through the X server. The menu replaces the base's, whose
  entries changed desktops (the browser-box spec, rule 51), and supervisord runs no program for it.
- **`sylo computer`** (`src/broker/computer.ts`, the browser-box spec's rules 160 to 166): the broker writes the code your Sylo sends to a
  folder of its own under `/tmp` and runs it with `python3`, `node` or `bash`, as the box's user, in `~/Sylo`, with only `BROWSER` (what a program opens a page with: `image/box-open.sh`, the box's own Chrome), `PATH`, `HOME` and
  `LANG` in its environment, in a session and process group of its own that gets `SIGKILL` whole at its limit and again as it ends. The
  `PATH` ends with `~/.local/bin`, after the system's own directories, so what the box's user installed is found by its name (an order of
  convenience, not a boundary: the user's own shell files can change their `PATH`). It installs with no sudo: npm and npx (Node's global
  prefix is `~/.local`, `image/npmrc`), pip and pipx (`image/pip.conf`), GitHub's CLI `gh` (which the person signs in to in the terminal,
  as they do Claude Code and Codex; its sign-in in `~/.config/gh`, kept like theirs), and any program's Linux release put in
  `~/.local/bin`; all of it is kept with the home folder. Root's programs, the broker, Chrome and the code host stay root's to change, and
  the code host takes `claude` and `codex` only from `/usr/local/bin` (the device-host spec, rule 79), never from the home folder. What a run
  printed never shows a sign-in token of a usual shape (the commands spec, rule 123): it hides one printed by mistake, and keeps out nothing
  code is written to get. Its
  output (its first MiB) and a file it takes from `~/Sylo` stay in the broker's memory for the parts your Sylo takes next. Its calls are a
  line of their own, so a run never holds up Chrome or a view. A run has the box's network and everything the box's user holds: nothing
  here keeps it from the profile, the downloads or the programs' sign-ins.
- **The code host** (`sylo-code-host`, built from `apps/desktop/src-tauri/code-host/` in the Dockerfile's Rust stage, from the desktop
  workspace's manifest and lockfile; the device-host spec's rules 76 to 85, the browser-box spec's rules 167 to 170) carries out your Sylo's
  coding ops in the box, as the Mac's code host does on a Mac: the same crate, `sylo-host-core`, runs Claude Code and Codex as the box's
  user in `~/Sylo` and reads their sign-in as `claude auth status` and `codex login status` say it, never a credential file. supervisord
  starts it as root; it reads its id and secret from `/run/sylo-box/code-host.env`, which `box-start.sh` writes for root alone, drops to
  `neko` for good, makes itself not dumpable, and takes your Sylo's connection on port 8791 (`/sylo/host`, subprotocol `sylo.host`, the
  secret as a bearer token), which your Sylo opens itself through the container. A box this runner starts gets no code host secret, so the
  host takes the start's own and the id `box`; the runner publishes the broker's port alone, so a local edge doesn't reach the host (the
  end-to-end test does, on the box's own network). Its own folder is `~/.sylo-code-host` (the runs' spool, the helper's keys, its count of
  reports); a run's environment holds `BROWSER=true`, as the terminal's does, and no `DISPLAY`. Codex's runs are refused (`codex_sandbox`)
  where the box's bubblewrap, Codex's own build (`/usr/local/bin/bwrap`), can't make Codex's sandbox as Codex makes it (the code host's
  `sandbox.rs`): with a fresh `/proc`, or without one where mounting it is refused in words Codex knows, as Codex then runs. On Cloudflare a
  fresh `/proc` is refused, in the words Codex knows, so Codex's runs there go without one. The host tries once; the end-to-end test prints
  which it is. Its log is
  `/var/log/neko/code-host.log`: events and results alone. It runs a program only from folders root or `neko` owns, all the way up, and
  the runtime's container hands the box a root folder owned by an id of its own, so `box-start.sh` gives `/` back to root first.
- **The home folder** is `/home/neko`, the box's one user's. `box-start.sh` makes `~/Sylo`, the folder for work, at each start, the user's
  own. It is kept between starts (`src/broker/home.ts`, the browser-box spec's rules 171 to 180): when your Sylo asks, the broker archives
  it with GNU tar, compresses it with zstd and has the crypto core seal it, with no secret, to the `workspace` public key your Sylo names,
  and sends it in parts to `http://home.sylo.internal`, a name the runtime hands to the edge, which keeps it; the backup's bytes never
  cross your Sylo's connection. At a later start your Sylo wraps that one backup's key again to a restore key the box's core made, and the
  broker reads the backup back, opens it and extracts it into a folder of its own, `~/.sylo-home-<n>`, swapped in only once the core
  finds it whole; a backup cut short or changed leaves the home as it was. The broker also looks at the coding programs' sign-in files
  every 5 seconds and counts their changes, so your Sylo backs the home up soon after a sign-in. A backup holds at most 8 GiB. It keeps
  all of the home but these:

  | Left out | Why |
  |---|---|
  | `~/profile` | Chrome's profile: its logins travel in their own archive (`logins.ts`), which your Sylo seals |
  | `~/box-downloads`, `~/box-downloads-reads`, `~/box-uploads` | The broker's downloads (a read's in a folder of their own) and uploads, which last one start (the browser-box spec, rules 136 to 142) |
  | `~/.pki` | Chrome's certificate store |
  | `~/.cache` | Every cache, pip's (`~/.cache/pip`) among them |
  | `~/.npm` | npm's cache and its logs |
  | `~/.sylo-code-host` | The code host's runs, keys and count, which last one start (the device-host spec, rule 83) |
  | `~/.config/pulse`, `~/.local/share/xorg`, `~/.Xresources`, `~/.icons` | The base image's own, which every start lays down again |

  It keeps, above all, `~/Sylo` and the programs' own folders with their sign-ins: `~/.claude/` and `~/.claude.json`, Claude Code's, and
  `~/.codex/`, Codex's.

## The box's environment

| Variable | What it sets |
|---|---|
| `SYLO_BOX_START`, `SYLO_BOX_SECRET` | The start's id and secret your Sylo made (the spec's rule 4); the broker alone reads them |
| `NEKO_MEMBER_MULTIUSER_ADMIN_PASSWORD` | Locally only: neko's password with control, for a developer to watch on neko's own page. Without it the broker makes one nobody is given; viewers' sessions are always the broker's own |
| `NEKO_WEBRTC_ICESERVERS_BACKEND`, `NEKO_WEBRTC_ICESERVERS_FRONTEND` | Locally only, until your Sylo sets a relay: TURN and STUN servers, as JSON. Once set, the relay is the box's TURN and viewers get none from neko |
| `NEKO_WEBRTC_UDPMUX`, `NEKO_WEBRTC_NAT1TO1` | Locally: one UDP port for the video, and the address neko advertises for it |
| `TZ` | The box's time zone, which pages see |
| `CHROME_SANDBOX` | `0` runs Chrome without its own sandbox; anything else, or nothing, keeps it on |
| `CHROME_EXTRA_FLAGS` | More Chrome switches, space-separated; none that opens DevTools |

## A box on your machine

Docker with Linux containers, and the repository's Node:

```sh
pnpm --filter @sylo/browser box start     # builds the image, starts a box, waits until the broker, neko's page and Chrome answer
pnpm --filter @sylo/browser box status    # its state, neko's address and Chrome's version
pnpm --filter @sylo/browser box stop      # stops and removes it, with its password and start
pnpm --filter @sylo/browser box --help    # the options: name, ports, --lan, --no-sandbox, time zone, more switches
```

`start` runs the box as a Cloudflare Container would, as far as Docker can copy one: no `/dev/shm`, 2 vCPU, 6 GiB, not privileged. It
publishes neko's page (port 8780), its video (UDP 52000) and the broker (port 8790) on this machine only; `--lan` publishes neko's on the
local network for a phone, never the broker's. Each start makes a new neko password and a new start, and writes them to
`.local/<box name>/password.txt` and `start.json` (gitignored); the runner prints where, never what. The image is tagged
`sylo-browser:local`.

**Chrome's sandbox runs locally too.** It puts Chrome's renderers in new user, PID and network namespaces, which Docker's default
seccomp profile refuses to a container without `CAP_SYS_ADMIN`. A Cloudflare Container is a microVM with its own kernel and allows them.
So the runner starts the box under `seccomp.json`: Docker's default profile from
[moby/profiles](https://github.com/moby/profiles) (`seccomp/v0.2.4`), with one rule added that allows `clone` and `unshare` with
namespace flags, and one that allows `mount`, `umount2`, `pivot_root` and `sethostname` for bubblewrap, which every run of your Sylo's code starts under; nothing else is loosened and no capability is added. `--no-sandbox` instead runs Chrome without its sandbox under
Docker's default profile, for a Docker that refuses the profile; the runner then says the sandbox is off.

**The jail runs locally too.** Every run of your Sylo's code is built by bubblewrap, which mounts inside a user namespace of its own. A Docker host
with AppArmor (Ubuntu, the CI host) refuses those mounts under its default profile, so every run was refused (`no_jail`) and the box's tests failed. On such
a host the runner starts the box under `apparmor.profile` (`sylo-box`): Docker's default with `deny mount` removed and `mount`, `pivot_root` and `userns`
allowed, nothing else loosened. The host loads it once: `sudo apparmor_parser -r apps/browser/apparmor.profile`, and a copy at `/etc/apparmor.d/sylo-box`
keeps it over a reboot; a start without it fails with Docker's own "profile not found". A Cloudflare Container has no AppArmor, and a Docker without it
(Docker Desktop) runs the box without the profile.

Other code starts boxes through the same functions, from `@sylo/browser/box`, with a start of its own (the spec's rule 10):

```ts
import { buildImage, boxStatus, startBox, stopBox } from "@sylo/browser/box";

await buildImage();
const box = await startBox({ name: "dev-me", port: 8781, udpPort: 52010, brokerPort: 8791, start, secret });
// { brokerUrl, start, secret, url, password, chrome, sandbox, ... }
await boxStatus("dev-me"); // { state, health, url, chrome, sandbox }
await stopBox("dev-me");
```

## Your Sylo and a local box

On Cloudflare your Sylo's Durable Object starts the box itself. Locally `wrangler dev` runs no container, so the edge's dev adapter
([`apps/edge/README.md`](../edge/README.md#the-browser-box)) attaches to a box this runner started, as the browser-box spec's rule 10 says:
the box started with `SYLO_BOX_START` and `SYLO_BOX_SECRET` in its environment, and the broker's port 8790 published on `127.0.0.1`.
`box start` makes the two and writes them, with the broker's port, to `.local/<box name>/start.json`; the edge reads the same two and that
address from `apps/edge/.dev.vars`:

```
BOX_DEV_URL=http://127.0.0.1:8790
BOX_DEV_START=<start from start.json>
BOX_DEV_SECRET=<secret from start.json>
```

With `pnpm dev` running and a box up, `POST /dev/box/start` with a dev token attaches to it and waits for its health, `GET /dev/box`
checks it, and `POST /dev/box/stop` lets go of it; `box stop` here stops the box. A box started again has a new start and secret, which
`.dev.vars` then needs. `BOX_DEV_NEKO_URL` names neko's page when it's published elsewhere (`--port`).

## The tests against a real box

The broker's tests against Chrome in a box each start a box of their own, on a Docker network of their own (a /28 of `192.0.2.0/24`), with
test pages served inside it at `shop.example.com` and `pay.example.net`, names the box resolves to its own address there. The URL policy
refuses private addresses and names resolving to the loopback, so the pages can't be served on the box's loopback as a site; a documentation range is public to
it. They run only when asked, after a build, and CI's `browser` job runs them all:

```sh
pnpm --filter @sylo/browser box build
SYLO_BOX_TEST=1 pnpm --filter @sylo/browser exec vitest run e2e --maxWorkers 1
```

- `box.e2e.test.ts`: every op on a test page, the observation, the logins' round trip, the views, and a dropped connection that gets its
  result again by `callId`.
- `secret.e2e.test.ts`: the canary for the fields your Sylo never reads (the browser-box spec, rules 67 to 72): the person's typing in a
  sign-in form and a card form, its card fields in a cross-site frame, sent as keys over a view as neko takes them from the live view, and
  no planted value in any result.
- `read.e2e.test.ts`: a page its scripts draw, read in a context of its own.
- `lockdown.e2e.test.ts`: no DevTools port and nothing in the box that answers as DevTools, Chrome's sandbox reported on at its start,
  neko's plugins off, private and metadata addresses and names resolving to the loopback refused, and the files, Chrome's own pages,
  DevTools and page sources a person types in the address bar refused.
- `local-pages.e2e.test.ts`: the box's own pages. A tab loads what a program serves, a provider's redirect comes back to it with no code in what the model
  reads, Claude Code's own MCP login reaches a connected server (only while its sign-in file doesn't exist yet: a run is not shown
  it once it does), and a run's `BROWSER` opens Chrome; a page's own requests there stay refused, and a read brings back nothing
  local, by a redirect included.
- `fill.e2e.test.ts`: a login and a code sealed as a phone seals them, with the crypto core's binding, to the fill key the box's filler
  made, typed into pages whose certificate Chrome takes with no error (the box trusts the test pages' key alone), then every way a call
  reads the page holds neither, the page's echo of them wiped; and the frames a fill never types in, sandboxed and of srcdoc.
- `pay.e2e.test.ts`: a checkout whose card fields sit in a frame served as `js.stripe.com`, with the processor's API beside it: Stripe's
  recogniser offered, the test card typed, the one confirm held back and never sent, a request to the processor before the purchase not
  paused, the answer given to the page, and a frame of a processor no recogniser knows named by its host.
- `shopify.e2e.test.ts`: a checkout of Shopify's shape, each card field a frame served as `checkout.pci.shopifyinc.com` with a hidden decoy
  ahead of it, and the card vault beside it: Shopify's token recogniser offered, the test card and a placeholder name typed past the
  decoys, the card session held, and the second session the page asks for held too and handed out with `pay_again`.
- `tab-crash.e2e.test.ts`: a tab whose renderer is killed with a signal (the browser-box spec, rule 32): Chrome shows "Aw, Snap!", the box loads
  the tab again at its address, the next observation says so once, and a click on the page works. `tab-crash.chrome.test.ts` is the same against a
  headless Chrome for Testing (`SYLO_CHROME`, no Docker), with `Page.crash` and the third crash in five minutes left as it is.
- `window-views.chrome.test.ts`: two windows of a headless Chrome for Testing (`SYLO_CHROME`, no Docker) streamed at once through window views, the one
  behind the front window delivering its own pictures, which differ from the front window's, and the holder's clicks and keys, in the picture's pixels,
  landing in its page alone (`window-views.test.ts` is the same against a scripted Chrome: per-window holds, `control/host` to the displaced view,
  the stream following the window's current tab, and no relay).
- `takeover.e2e.test.ts`: the person's own desktop (the browser-box spec, rule 51): while the person types through neko into the window
  they hold, your Sylo's calls in another window click, type, press, drop down a select and open a pop-up, a tab and a window; every key
  lands in the person's field and none in another page, the display shows their window throughout, and the held window's own calls wait.
- `tokens.e2e.test.ts`: checkouts of Braintree's Hosted Fields and Mercado Pago's Secure Fields shapes, each card field a frame served as
  the processor's own host, with its API beside it: each token recogniser offered, the tokenisation held, Mercado Pago's with its public
  key in the address, and `pay_again` ending with no second request.
- `workspace.e2e.test.ts`: Claude Code and Codex at the versions the Dockerfile pins, as the box's user; both signed out, having read their
  system-wide settings, which that user can't write; git, the C toolchain, Python's `venv` and ripgrep; `~/Sylo`, the user's own; the
  terminal its menu opens by Ctrl+Alt+T, in `~/Sylo` with no browser for a sign-in; and the image's size, printed with its layers, against
  the box's 16 GB disk.
- `home.e2e.test.ts`: the home folder kept between starts, in two boxes, each with a stand-in for the edge's route on its own loopback:
  a backup of `~/Sylo` and a sign-in in `~/.claude` sent out in sealed parts while a browser call made during it answers at once; a fresh
  box restoring it, finding both and none of the names a backup leaves out; and a backup that comes back cut short or with a byte changed
  leaving that home as it was. The test plays your Sylo, with the crypto core in its own process.

`stripe.check.test.ts`, `shopify.check.test.ts`, `braintree.check.test.ts` and `mercado-pago.check.test.ts` are the recurring checks
against each processor's test mode (the browser-box spec, rule 102): each needs a test account and runs only on CI, from its workflow in
`.github/workflows/` (`stripe-check.yml`, `shopify-check.yml`, `braintree-check.yml`, `mercado-pago-check.yml`), never on a maintainer's
machine. Braintree's sandbox answers on another host than its live one, so its check starts the box with the recognisers' sandbox twins
(`sandboxRecognisers`), which no device or your Sylo has.

## Licenses

neko and its images are Apache-2.0 ([m1k1o/neko](https://github.com/m1k1o/neko)); `image/xorg.conf` is the base image's, with our
modes added. `seccomp.json` is Docker's default profile (Apache-2.0) with the rule above added. Google Chrome comes under Google's own
terms, inside the base image. Node is MIT, from its official image. Claude Code comes under Anthropic's own terms and Codex under
Apache-2.0 ([openai/codex](https://github.com/openai/codex)), each downloaded from its vendor when the image is built; git, the toolchain,
Python, ripgrep and xterm come from Debian, each under its own license.
