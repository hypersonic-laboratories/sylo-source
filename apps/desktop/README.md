# desktop

Sylo for macOS, Windows and Linux: a Tauri 2 app wrapping the app's web build (`apps/app`) in the system's own web view (WebKit on macOS,
WebView2 on Windows, WebKitGTK on Linux). Screens, transitions and animations live in `apps/app` and reach every platform from there; this
folder holds only what's the desktop's own.

On a Mac, the app will also let your Sylo work in the Mac's own apps when the person asks, with every folder setting, floor and Ask enforced in this
folder's native code: [`docs/architecture/mac-hands.md`](../../docs/architecture/mac-hands.md) has the design.

It holds the Rust workspace, `src-tauri/`: one window showing the app's web build, which is compiled into the program, the checks that gate
its crates, the [installers](#installers) for each system, and the [releases and updates](#releases-and-updates) of all three. Windows' setup is
signed for the updater only, with no Authenticode certificate yet (see [What it doesn't do yet](#what-it-doesnt-do-yet)).

## Building and running it

The build needs what `crypto/`'s checks need (bash, Node, Python 3.11 or later, rustup), and on Linux the system's web view and its headers
(`libwebkit2gtk-4.1-dev` on Ubuntu). From the repository's root:

1. `tools/ci/rust.sh desktop`: the crate gates, whose pass on these exact files is what the build requires.
2. `pnpm --filter @sylo/app build:web`: the web build, into `apps/app/dist/web`, where Tauri reads it. With no settings it's a local build,
   talking to the edge and backend on this machine; `EXPO_PUBLIC_SYLO_ENV=staging` and the other values `.github/workflows/deploy.yml`'s
   staging-web job sets make staging's.
3. `tools/ci/rust.sh desktop build`: rustfmt, Clippy, the tests, then the app, `src-tauri/target/release/sylo-desktop` (`.exe` on Windows),
   checked to hold no path of the machine that built it. Run it from there.
4. On a Mac, `tools/ci/rust.sh desktop bundle`: that app as `src-tauri/target/release/Sylo.app`, signed ad hoc, or with your own Apple
   Development certificate so macOS keeps its permissions from build to build (see [Signing your own builds](#signing-your-own-builds)).

On a Mac, the build also fixes where the app's own connection to your Sylo goes: `SYLO_EDGE_URL` in the environment of step 3, either
`ws://127.0.0.1:8787/connect` for the edge on this machine or `wss://edge.staging.sylo.im/connect`, which is what CI's Mac build gets (the dev
build, `tauri.dev.json`'s identity, takes `wss://edge.dev.sylo.im/connect` in staging's place). Built without it, or with any other address, the
app links to nothing (see [The Mac's own connection](#the-macs-own-connection)).

The Tauri CLI that makes the installers is `apps/desktop/package.json`'s one dev dependency (`@tauri-apps/cli`, exact in the workspace
catalog, on the `tauri` crate's minor line); `pnpm install` brings its prebuilt binary for this system alone. Nothing of it ships in the
app.

Screens are worked on in the browser (`pnpm --filter @sylo/app web`) at desktop size, as for the web app; the desktop build shows the same
pages. CI builds the app on macOS (Apple Silicon), Windows and Linux (x86_64) when a pull request changes what it's built from, as the
staging channel's build (Sylo Staging, `0.0.0-staging.<run>`) with staging's web build, and keeps each for a week in the CI bucket as
`kept/<run id>/sylo-desktop-<system>` (`.exe` on Windows; how to fetch one:
[`docs/ops/ci.md`](../../docs/ops/ci.md#runners-and-how-jobs-hand-files-on)), with its installers beside it (below). They aren't signed yet, so
a download needs `chmod +x` on macOS and Linux (a download loses the bit), and on macOS `xattr -d com.apple.quarantine sylo-desktop-macos`
before it opens. The Mac's is kept as Sylo Staging.app too, `sylo-desktop-macos-app.zip`.

### Chats with people in the window

Chats with people are on in the window in staging's builds (`RELEASE.chatsDesktop` in `apps/app/src/release.ts`), so `pnpm dev:desktop` and
CI's staging release have them, and off in production's. On a Mac the window has them only from macOS 26, where programs the device host runs
can't take a picture of the screen (`chatsDesktopHolds`). To try them against a local stack (the edge and backend on this machine), make step 2
a local build that asks for them, then steps 3 and 4 with the local edge:

```sh
EXPO_PUBLIC_SYLO_ENV=local EXPO_PUBLIC_SYLO_CHATS_DESKTOP=on pnpm --filter @sylo/app build:web
SYLO_EDGE_URL=ws://127.0.0.1:8787/connect tools/ci/rust.sh desktop build
```

The switch takes both: the environment `local`, named (a build with none named talks to this machine too, but has no chats), and the word
`on`. Any other environment leaves it off, whatever the second says. In the window, People shows in the sidebar over the side chats, and a chat
opens in Chat's main column (`apps/app/src/features/people-chats/desk-pane.ts`).

## Installers

Design sections 4 and 6 of the desktop plan: one installer per system, from the same `rust.sh` build, for a release channel.

**Channels.** `--channel staging|production --run <n>` after `version`, `build`, `bundle`, `dmg`, `updater-tarball` or `installers` names a
release channel's build. Each channel is its own app, so a tester can keep both and their permissions, keychain items, web data and install
folders stay apart:

| | production | staging |
|---|---|---|
| Identifier | `im.sylo.desktop` | `im.sylo.desktop.staging` |
| Name, window title, Mac bundle | Sylo, `Sylo.app` | Sylo Staging, `Sylo Staging.app` |
| Windows: setup's name, install folder, uninstall entry, shortcuts | Sylo, `%LOCALAPPDATA%\Sylo` | Sylo Staging, `%LOCALAPPDATA%\Sylo Staging` |
| Linux: .deb package, menu entry's name | `sylo`, Sylo | `sylo-staging`, Sylo Staging |
| Binary (Windows, Linux) | `sylo-desktop` | `sylo-desktop-staging` |
| Icon | the logo (`icons/`) | the logo with the staging phone app's amber STAGING band (`icons/staging/`) |

The name is what a person sees and what an installer files the app under, and a channel's is the same on every system: an installed app
carries it (the Mac bundle, Windows' install folder, uninstall entry and shortcuts, the .deb's package), so a build named otherwise on one
system would install a second copy beside the one there. Nothing the app keeps follows it: its data, caches, logs and web data, its keys,
its single-instance lock, its login entries and its update feed are all the identifier's. The home's login task and the open-at-login value
name the program by its path, in the install folder. Neither channel's .deb says it replaces another package, so each installs beside the
other and neither can take the other's files.

The identity is `src-tauri/tauri.<channel>.json`, which may set only the identifier, name, binary name and icons over `tauri.conf.json`; the
build compiles it in with the version (Tauri's `TAURI_CONFIG`), the Mac bundle stamps it into `Info.plist`, and the bundler takes it with
`--config`. Without a channel a build is a developer's, as before: `im.sylo.desktop`, `Sylo.app`, the crate's version. The Mac's open-at-login
agent is named after the identifier too (`<identifier>.login`), and each channel's app is a protected app for the other's hands.

**Versions.** The crate's version (`src-tauri/Cargo.toml`, `X.Y.Z`, the one source) and the run's number make every string;
`tools/ci/rust.sh desktop version --channel <c> --run <n>` prints them:

| Channel | Semver (updater) | macOS short / build | Windows file and product | .deb |
|---|---|---|---|---|
| production | `1.4.0` | `1.4.0` / `1.4.0` | `1.4.0.0` | `1.4.0` |
| staging | `1.4.0-staging.57` | `1.4.0` / `57` | `1.4.0.57` | `1.4.0~staging.57` |

Windows' fourth part comes from the run as semver build metadata (`1.4.0-staging.57+57`, which Tauri writes into the exe and the setup).

**macOS.** `desktop build --target aarch64-apple-darwin` and `--target x86_64-apple-darwin` (the targets are added with `rustup target add`,
not in `rust-toolchain.toml`), then `desktop bundle --universal` joins them with `lipo` and checks the executable holds exactly `arm64` and
`x86_64`. `desktop dmg` makes `target/installers/<Name>_<semver>_<arch>.dmg` with `hdiutil` alone (the app and a link to `/Applications`, APFS,
compressed), runs `hdiutil verify`, mounts it read-only to check it holds those two in sight, the window's two hidden files behind them and
the app's signature intact, and always detaches. It opens as an install window, 660 x 400 with no toolbar: the app's icon on the left, the
`Applications` link on the right and an arrow between them (`src-tauri/macos/dmg/background.svg`, whose 2x PNG `background.png` is tagged
144 dpi; edit the SVG and render it again at 1320 x 800). Finder keeps the window's size, toolbar, picture and icon places in the volume's
`.DS_Store`, which `tools/ci/rust_checks.py dmg-layout` writes from the standard library (no Finder script, which is flaky on a build machine
with nobody logged in) and `rust_checks.py dmg` reads back from the mount; `tools/src/dmg-layout.test.ts` covers both. Finder takes the
names' colour from the window's colour: it is set white, and the names draw black on a Mac in dark mode as on one in light mode.
`desktop updater-tarball` makes `<Name>_<semver>_<arch>.app.tar.gz` for the updater with macOS's `tar`, with no AppleDouble `._` file and no extended attribute (both would break the bundle's seal when unpacked). Signing, notarizing and stapling the app and the DMG
are the release workflow's.

**Windows.** A per-user NSIS setup, `target/installers/<Name>_<semver>_x64-setup.exe`: installs to `%LOCALAPPDATA%\<Name>` with no
administrator (and so updates with no UAC prompt), embeds the WebView2 bootstrapper for the rare Windows without WebView2, adds a Start menu
entry whose AppUserModelID is the identifier (the app gives it its toast activator as it starts, [Notifications](#notifications)), and leaves
"Create desktop shortcut" unticked; a silent (`/S`) or passive (`/P`) setup, which shows no finish page, makes none (an update keeps one the
person has). Downgrades over an installed newer version are refused, and so is Windows before Windows 11 (build 22000, a home's floor too,
`home::hosting::MIN_SYSTEM`): the setup says "Sylo needs Windows 11 or later." before its first page, or a silent one exits with 1150
(`ERROR_OLD_WIN_VERSION`), installing nothing.
Uninstalling (never an update) closes the app, asking first, then runs `sylo-desktop.exe --unregister`, which takes away what would start a
program that is gone, whatever the person keeps: the home's login task (stopping its agent), the `Run` value that opens the window at login,
the toasts' activator class when it names this program, and the native messaging host in the person's Chrome, its manifest and the registry
value that names it, when they are this program's (`src/local_data.rs`; another Sylo app's are left, [Sylo in Chrome on a PC](#sylo-in-chrome-on-a-pc)). Their
data and keys stay unless they tick "Also remove Sylo's data on this PC"; then the setup runs `sylo-desktop.exe --remove-local-data` too,
which also removes the TPM keys and a folder they chose for their Sylo, and removes the same folders itself (`src-tauri/windows/hooks.nsh`,
`english.nsh` for the words). A Sylo kept on the PC through an uninstall starts again at the window's next start once the app is installed again
([Your Sylo on this Mac: the agent](#your-sylo-on-this-mac-the-agent), on Windows).

**Linux.** An AppImage and a .deb, x86_64. The .deb, a package named after the app (`sylo`, `sylo-staging`) that replaces no other,
installs `/usr/bin/<binary>`, its menu entry `<identifier>.desktop` and its icon,
depends on `libwebkit2gtk-4.1-0, libgtk-3-0, libpam0g` exactly, and runs no maintainer script; it never updates itself (the feed names no file for it).
The AppImage updates itself, in place ([Releases and updates](#releases-and-updates)), and carries
WebKitGTK and the static type-2 runtime (pinned; linuxdeploy's built-in AppImage plugin takes it through `LDAI_RUNTIME_FILE`), so it needs no libfuse2 (Ubuntu 24.04 has none). It carries GStreamer too: the libraries WebKit links and the plugins of Ubuntu's `libgstreamer1.0-0` (the core elements), `gstreamer1.0-plugins-base` and `-good`, and from `-bad` only the AAC decoder `libgstfaad.so` with `libfaad2` (the phone records voice messages as AAC in m4a) (`bundleMediaFramework`, linuxdeploy's GStreamer plugin script, which the bundler embeds, so nothing more is downloaded), with the plugin scanner and an AppRun hook that points `GST_PLUGIN_SYSTEM_PATH_1_0` and `GST_PLUGIN_PATH_1_0` at them. That keeps libgstreamer and its plugins one version on every host: WebKit's web process aborts when the page first uses audio if it finds no plugins, or only plugins of another GStreamer (a host's, newer than the AppImage's 1.24, is refused), and the window stays on its splash. `desktop installers` takes the plugins and the scanner from the build machine's packages, and stops early, naming the apt line, if the machine lacks `libgstreamer1.0-0`, `gstreamer1.0-plugins-base`, `gstreamer1.0-plugins-good`, `gstreamer1.0-plugins-bad`, `patchelf` or `file` (GitHub's runner image has patchelf, and the workflows get base and good as dependencies of `libwebkit2gtk-4.1-dev` and install `gstreamer1.0-plugins-bad` themselves; they install `file` themselves); it takes only a regular file of those packages that `dpkg --verify` reports unchanged and no `dpkg-divert` names, at exactly `/usr/lib/<architecture>/gstreamer-1.0/libgst*.so` (the scanner at `/usr/lib/<architecture>/gstreamer1.0/gstreamer-1.0/gst-plugin-scanner`), and runs the bundler (linuxdeploy and its plugins) in an empty environment holding only `PATH`, `HOME`, `TMPDIR`, `LC_ALL=C`, the closed-network proxy settings and the run's own settings (`run_bundler`), so none of the caller's `LD_*`, `LINUXDEPLOY_*`, `LDAI_*`, `UPDATE_INFORMATION`/`UPD_INFO`, `SIGN*`, `VERSION`, `ARCH`, `PKG_CONFIG*` and the like reaches it. The AppImage check requires at least 80 plugins, the scanner as the only file in `usr/lib/gstreamer1.0/gstreamer-1.0/`, the hook with its three `export` lines (the two plugin folders and `GST_PLUGIN_SCANNER_1_0` at the bundled scanner), an AppRun that sources that hook (`source "$this_dir"/apprun-hooks/"linuxdeploy-plugin-gstreamer.sh"`, not just any hook), and no setuid or setgid file or `gst-ptp-helper` anywhere in the image. Anyone can remove what the app keeps with
`<binary> --remove-local-data`.

**How `desktop installers` makes them.** On Windows and Linux, from the app `desktop build` made for the same channel and run (it refuses
another): it downloads the tools Tauri's bundler would download (NSIS and its plugin, the WebView2 bootstrapper; linuxdeploy, AppRun and the
AppImage runtime), each pinned in `rust.sh`'s `DESKTOP_BUNDLE_TOOLS` by URL, version and SHA-256, into the bundler's tools folder; checks the
network is closed to the bundler (its proxy variables point at a port where nothing listens, `NO_PROXY` and mirrors unset); runs the pinned
Tauri CLI's `tauri bundle` (`--bundles nsis`, or `appimage,deb`), which builds nothing; and refuses everything if the bundler changed a file
the crate gates read. Then the checks: the setup's script (per user, `RequestExecutionLevel user`, the channel's identity and version, our
hooks and every string it shows in our English file) and its manifest (`asInvoker`); the .deb, remade with its channel's version, exact
dependencies and menu entry name, by `dpkg-deb --info` and `--contents` against an exact list; the AppImage's runtime (static) and what
`--appimage-extract` unpacks; no path of the build machine in any of them. On Linux it needs `dpkg-deb` and `libayatana-appindicator3-dev`
(the bundler looks it up for Tauri's tray feature; the .deb doesn't depend on it), and on both `pnpm install --filter @sylo/desktop` for the
CLI. A bump of the CLI re-checks the tools' places and versions against its bundler's source. desktop-release.yml makes every system's installers
by hand, and keeps a rehearsal's a week.

## Sylo.app, on macOS

**Why a bundle.** macOS gives its permissions (Accessibility, Screen Recording, Full Disk Access, control of Mail or Notes, Calendars, Contacts, the Desktop,
Documents and Downloads folders) to an app, known by its identifier and its signature, and asks with the reasons its `Info.plist` gives. A
bare executable has neither: run from a terminal, its grants would go to the terminal. So anything that works in the Mac's own apps needs
`Sylo.app`, which `tools/ci/rust.sh desktop bundle` assembles from the build:

- **`Contents/MacOS/sylo-desktop`,** the app as built.
- **`Contents/Info.plist`,** from its template `src-tauri/macos/Info.plist`, with the build's identifier, name and versions stamped in
  (`im.sylo.desktop`, `tauri.conf.json`'s, for a developer's build; a channel's otherwise, [above](#installers)), macOS 14 or later, the
  reasons macOS shows when it asks, in your Sylo's voice, and no URL types, so no custom scheme can reach the app.
- **`Contents/Resources/Sylo.icns`,** the build's own (`icons/icon.icns`, the channel's, or dev's for an owner's build), copied as it is.
- **A signature** under the hardened runtime: ad hoc, or with the identity `SYLO_MAC_SIGNING_IDENTITY` names (an Apple Development or a
  Developer ID Application one; [below](#signing-your-own-builds)). It carries two entitlements (`src-tauri/macos/Sylo.entitlements`):
  `com.apple.security.automation.apple-events`, to send Apple events to the apps Sylo scripts (Notes, Calendar, Mail, Messages, Contacts; nothing
  sends Chrome one), and `com.apple.security.device.audio-input`, so the window can record a voice message under the hardened runtime. There's no App Sandbox, as Accessibility and
  other apps' events can't run in one, so the app is a direct download, never the Mac App Store's; no JIT, no disabled library validation,
  and no `get-task-allow`.

Then it checks the property lists (`plutil -lint`), the signature (`codesign --verify --strict`), that the signature is the kind asked for
under the hardened runtime (ad hoc; or naming that identity's certificate and team, and for a Developer ID with a secure timestamp) with
exactly that entitlement, that the `Info.plist` names the build's identifier, name and versions and the crate's executable with no URL
types, and that no file holds a path of the machine that built it. A bundle that fails is removed. The copy lint reads the `Info.plist`'s
strings like any other copy.

### Signing your own builds

**Ad hoc, grants reset with each build.** An ad-hoc signature names no developer, so macOS ties each grant to that one build. A new build is
a stranger to it: its permissions are asked for again, and a row for Sylo in System Settings that still looks on no longer applies. Remove it
with the minus button, or clear every grant Sylo has with `tccutil reset All im.sylo.desktop`.

**With your Apple Development certificate, they carry over.** Signed with a developer's own certificate, each of their builds has the same
designated requirement (Sylo's identifier and that certificate), so macOS keeps the grants they gave the last one. Once per Mac:

1. If `security find-identity -v -p codesigning` lists no `Apple Development: <your name> (...)`, make one in Xcode: **Settings → Accounts
   →** your Apple ID **→** the team **→ Manage Certificates → + → Apple Development**. Any member of the Apple team can make their own.
2. Name it when you bundle, by its SHA-1 or its name as that list shows it; any part of the name that matches it alone will do:

   ```sh
   export SYLO_MAC_SIGNING_IDENTITY="Apple Development"
   tools/ci/rust.sh desktop bundle
   ```

   The bundle signs with that certificate under the hardened runtime, with no timestamp, so it needs no network, and checks the signature
   names it. With the variable unset it signs ad hoc, as before.
3. The first time after ad-hoc builds, clear the grants they left: `tccutil reset All im.sylo.desktop`. Grant them once more, and later
   builds keep them.

Grants carry over only for the bundled, signed app launched from one place (**Into /Applications**, below). `tauri dev` signs nothing: it
runs a bare executable, whose grants go to the terminal.

**Each developer's builds are their own identity.** On a shared Mac, macOS takes one developer's build and another's for different apps,
each with its own grants, and the Developer ID build from CI for a third: switching between them asks again.

**Into /Applications.** Keep one copy there and replace it with each build, so the Sylo macOS finds by its identifier is the one you gave
permissions to, not an older copy in a build folder or Downloads. A local build:

```sh
rm -rf /Applications/Sylo.app && cp -R apps/desktop/src-tauri/target/release/Sylo.app /Applications/ && open /Applications/Sylo.app
```

From CI, download `sylo-desktop-macos-app.zip` from the CI bucket, unzip it, and take the quarantine off before the app opens (a staging
channel's build, so `Sylo Staging.app`), as the ad-hoc signature isn't one Gatekeeper accepts:

```sh
xattr -dr com.apple.quarantine "Sylo Staging.app"
rm -rf "/Applications/Sylo Staging.app" && mv "Sylo Staging.app" /Applications/ && open "/Applications/Sylo Staging.app"
```

**For people outside the team.** Once the code owner has switched Mac signing on
([`docs/ops/secrets.md`](../../docs/ops/secrets.md#mac-signing)), a `deploy` run on `main` that rebuilt the desktop app keeps
`sylo-desktop-macos-signed.zip` in the CI bucket: Sylo Staging.app signed with the company's Developer ID, notarized by Apple with the ticket stapled
(`tools/ci/rust.sh desktop notarize`). Unzipped, it opens after macOS's one "downloaded from the internet" prompt, with no `xattr`. That's the
build to hand to anyone else; the run's summary gives its SHA-256 to check the download against.

## Releases and updates

On staging the Mac, Windows and the Linux AppImage update themselves, and a person without the repository can download each at
`https://link.staging.sylo.im/download` (and `https://sylo.im/download`, [`docs/ops/cloudflare.md`](../../docs/ops/cloudflare.md#the-public-sites-download-routes-made-on-the-zone-by-hand)).
A staging promote (deploy.yml, nightly or by hand) that changed the desktop app runs the release workflow for the staging channel (deploy.yml's
`desktop-release` job, which calls desktop-release.yml, while
`MAC_SIGNING` is on and unless the off-switch `DESKTOP_PUBLISH_STAGING` is `off`; [`docs/ops/desktop-release.md`](../../docs/ops/desktop-release.md) is the runbook,
production's included):

1. It builds the web build and each system's app for the staging channel with the run's number (`rust.sh desktop build --channel staging
   --run <n>`, both Macs' joined by `bundle --universal`), and the installers: the Mac's DMG and updater archive, Windows' per-user setup, the
   AppImage and the .deb.
2. Each system is signed as its switch allows: the Mac's app and DMG with the Developer ID certificate, notarized and stapled (`MAC_SIGNING`,
   [`docs/ops/secrets.md`](../../docs/ops/secrets.md#mac-signing)); Windows' app, uninstaller and setup by Azure Artifact Signing
   (`WIN_SIGNING`, [`secrets.md`](../../docs/ops/secrets.md#windows-signing)); the AppImage, the .deb and `SHA256SUMS` with GPG when the
   channel's environment holds the release key ([`secrets.md`](../../docs/ops/secrets.md#linux-release-key)).
3. The publish job takes each system's files as their jobs' digests say, signs the archive, the setup and the AppImage with the updater's key,
   bound to the build's version (the crate's with the run's number, `0.0.0-staging.57`), and checks every signature against the key the app
   trusts (`tools/ci/desktop-release.sh assemble`). A system whose build failed is left out of a staging release (its download is absent from
   the page and its entry from the feed); the Mac's is never held back by it.
4. It puts the release's files, `SHA256SUMS` and `release.json` in the staging bucket under `desktop/releases/<version>/`, then
   `desktop/current.json` and the feed `desktop/latest.json`, which the link Worker serves at `/download/desktop/latest.json`
   ([`apps/link/README.md`](../link/README.md#downloads), `tools/src/desktop-release.ts` writes them). The feed goes last, and only if this version
   is newer than the one live, so a re-run of an older push can't take it back.

A production release is the same workflow started by hand from its tag; it publishes the files alone, and a separate promote run puts them on
offer once the team has tried them. It builds the Mac's and Windows' alone for now: Linux stays staging's until its app has been tried on a
real machine ([`docs/ops/desktop-release.md`](../../docs/ops/desktop-release.md#linux-on-production)).

**The owner's dev app** (`pnpm dev:desktop`, "Sylo Dev", `im.sylo.desktop.<owner>`) is no channel: it stays a developer's build in every gate. It updates only when the
deployer builds it with `--run <n> --feed <https address of .../desktop/latest.json> --archive <folder>` (`rust.sh desktop build --owner <name> --run <n>
--owner-feed <address>` sets `SYLO_OWNER_UPDATE_FEED`, which the tool refuses from the environment and which only an owner's build takes): version
`X.Y.Z-dev.<n>`, the feed compiled in, and the dev update key (`of_owner_build`; its own minisign key, held in `~/.config/sylo-app`, shared by no channel). The archive is
signed with that key bound to the version, and the same checks hold: https on the feed's host, only the next `dev.<n>`, files at `releases/<version>/Sylo_<version>_<kind>`, and
the Mac's signature requirement. The build is signed with an Apple Development certificate, not a Developer ID, so it is not notarized; Gatekeeper asks for a first open by
right click.

**Which builds update** (`src-tauri/src/updates/channel.rs`). The channel, its feed and its minisign public key are compiled in from a fixed
table, chosen by `SYLO_UPDATE_CHANNEL` at build time, which `rust.sh desktop build --channel <c>` sets (and refuses from the environment, as it
does `TAURI_CONFIG`): staging reads `https://link.staging.sylo.im/download/desktop/latest.json`, production `https://sylo.im/download/desktop/latest.json`,
each with a key of its own. The overlays set no plugin, and `tauri.conf.json`'s `plugins.updater.pubkey` is empty: the plugin is registered
from Rust with the channel's key, or not at all. A build checks for nothing, and says why once on standard error, when it was made with no
channel (a developer's: `update.off.no_channel`), its channel has no key yet (`update.off.channel_has_no_key`: a channel added to the table before
its key), it carries another identity than its channel's (`update.off.identifier_is_not_the_channels`), or, on a Mac, it isn't
signed by a team (`update.off.not_signed_by_a_team`: an ad hoc build's designated requirement is that one build, which no update could meet;
CI's per-PR builds are these). A channel build's own tests refuse a channel with no key (`a_channel_build_carries_its_channels_key`), so no
production release can be built before its key is in the table.

**What the app does** (`src-tauri/src/updates/`, on every system, in a bundle): about 30 seconds after it starts, every half hour, when the window comes to the front and the last ask is ten minutes old, and when the
person asks (Settings → About → Check for updates, and Check for Updates… under About in the Mac's app menu, which shows the window and opens
About checking), it asks the feed. A newer version is downloaded in the background and checked twice, and the window shows **A new version is
ready · Restart** in a line over the app (it never names the build, whose name on staging is a run number; Settings → About, where **Update
ready** is, says the version). The press is for whoever wants it now; a ready build also goes in without it, in two ways
(`update.installed_on_quit`, `update.installed_idle`: [below](#installing-without-a-press)). On a Mac
or a PC that hosts your Sylo alone, the agent updates it at a quiet hour: [below](#releases-and-updates). On Windows each launch also removes the setups
earlier updates left in the person's temporary folder (`updates/leftovers.rs`, about 30 MB each). A newer build that comes out while one is held
is fetched beside it, and the line stays. A press
while the Mac's hands are in the middle of something (a call running, its Ask, or one of the host's sheets or pickers open) waits: the line
says it restarts when the Mac is done, and it does, once they are. **Restart installs the newest build the feed has**, not the one downloaded
when the app opened (staging puts out a build every few minutes, so the one held is often behind): it reads the feed once more, fetches a newer
build if there is one (a minute or so at most), and installs the held one if it can't. On the Mac, Restart unpacks the build over the one running
and opens it again through Launch Services, as the permissions' restart does. If the build can't be put in place, the line says why in words (the
system won't let Sylo change itself where it is, no room on the disk, Sylo was moved while it ran, or another reason) and offers the download page
or another Restart, and the app's own update events (`update.*`: a press, the install's reason as a number, the relaunch) are kept in
`update.log` in the app's log folder (`~/Library/Logs/<identifier>/` on a Mac), content-free like the rest of the host's log. On Windows it runs the downloaded per-user setup in passive mode (a progress
bar, no administrator prompt), which ends the app and opens the new one. On Linux it replaces the AppImage in place and starts it again; an
AppImage in a folder the person can't write to says it can't update itself there. The feed names a file for each under the key the updater
looks up first for the running program's own kind: `darwin-aarch64` and `darwin-x86_64`, `windows-x86_64-nsis` (and plain `windows-x86_64`,
which Windows has only the one kind of setup for) and `linux-x86_64-appimage`. The update commands are the updater's on every system, with
a device host or without, and the window reaches them through the `device` capability ([The window](#the-window)).

#### Installing without a press

Left to the banner alone, a build waited for a Restart nobody pressed: on one Mac it was ready 16 times in 5 days and never went in. So a ready
build goes in by itself, in two ways, and by neither while the Mac's hands are in the middle of something (a call, its Ask, a sheet or picker of
the host's: the same `busy` as a Restart's wait).

- **When the app quits** (⌘Q, Quit in the menu bar item, closing the last window on Windows and Linux, which ends the app): the held build is put
  in place as the app ends (`RunEvent::Exit`), and **nothing opens**; the next start is the new build. It takes the held build as it is (no
  further read of the feed, which a quit shouldn't wait on), and it goes in even if a Restart was waiting for the Mac's hands, as the quit ends
  them anyway. On the Mac the bundle is replaced under the quitting app; on Linux the AppImage is replaced; on Windows the passive setup is run
  with the plugin's `restart_after_install(false)`, so it shows its progress bar, installs after the app has gone and does not start Sylo again
  (`/R` is left off). The log says `update.installing_on_quit`, then `update.installed_on_quit` where the install returns (not on Windows, whose setup
  ends the app from inside the call; the next start's version is the proof there) or `update.failed.install` with the reason. A `.deb`, an
  app that can't replace itself and a build already put in place by a Restart do nothing here.
- **When the app is idle**: a build that has been ready for **an hour** (`READY_FOR`; a newer build that takes the held one's place keeps the first
  one's time, or staging's builds every few minutes would restart it) goes in while **no input has gone to the app for ten minutes**
  (`IDLE_FOR`), and Sylo opens again unseen. The app knows its own window: while the window is the one in front it is idle only as long as the system says no key or mouse
  has been touched (a Mac and Windows; on Linux, where it can't say, a window in front is never idle), and otherwise the ten minutes count from when it stopped being (another window in front, minimized, hidden in the
  menu bar). It looks every 30 seconds, and gives way to anything that starts meanwhile (the hands busy, the person back at the window while
  the newest build is being fetched) instead of waiting for it. It also never restarts a Mac that is serving the person: a coding run whose program goes (a
  Remote or code session, until its own idle end of 15 minutes takes it) or a call answered in the last 15 minutes (`Hands::in_use`) holds it off, as it
  holds back the restart that follows an install (a session that began meanwhile; a run left going with a server keeps holding it off until its idle end); the person's own Restart is not held by either. A Mac opens the new bundle in the background (`open -g`) and, if the window was
  hidden, with `--login`, so only the menu bar item shows; Windows and Linux start the app as for any restart. A build that failed to go in is left to the
  person's Restart (the banner then says why), not retried at every look. The log says `update.installing_idle`, then `update.installed_idle` (or
  `update.failed.install`).

A Mac or a PC whose agent installs updates (below) is touched by neither: the window's updater asks no feed there and installs nothing, Restart
included, and a build it downloaded before the computer hosted is dropped at the idle install's next look, as the app quits or at a Restart
(`update.stood_aside.idle`, `.quit`, `.restart`). That holds while the agent's own update replaces the build the window runs too (its record names
that build, from before the setup or the swap until the next agent starts), though the agent that wrote `status.json` has ended by then: a PC's
setup ends the window through Restart Manager, and a second setup of the window's would find the app held open by the window the new agent reopens.
Where the agent can't replace the app, or isn't running with no update of its own under way, the window updates as on any other computer.

**A Mac or a PC that hosts your Sylo updates itself** (`src-tauri/src/home/update/`, `src-tauri/src/updates/host.rs`; the home spec, rule 49). This is
the one exception to "nothing installs without the person's press", and it holds on that computer alone: a phone, a Linux computer, and every
Mac or PC that doesn't host keep the press. A Mac that hosts may be a Mac mini nobody sits at, and it holds everything of your Sylo, so its
security fixes can't wait for someone to come by. There the background agent, not the window, owns the update:

- **When.** At a quiet moment (any hour), unless the person turns **Update automatically** off (Settings → About, a row that shows in that Mac's own
  window alone; on by default, no sheet, since off only delays an update): no keyboard or mouse input
  for 15 minutes, no other device connected to your Sylo and nothing it is working on (the runtime's `/activity`). At once when the relay
  refuses the runtime as too old (`update_needed`), or the window is refused as too old (`home_update_needed`, `unsupported_version`): as
  soon as the run in flight ends, ten minutes at most. And at once on Restart, which the window passes to the agent.
- **What it takes.** The agent reads the same feed under the same rules as the window (`updates::feed`), and takes only a strictly newer
  build of its channel, never below the highest it ever installed and never one it went back from. The archive must carry the channel's
  minisign signature, checked against the key compiled into the running app (never one from the feed), for exactly the version the feed
  names; it is unpacked into the agent's own 0700 folder on the app's volume, and that bundle itself must satisfy the running app's
  designated requirement, checked strictly by Security. Only then is it run, once, as `--home-prefetch`, with `HOME` and `TMPDIR` alone in
  its environment: it makes its own pinned workerd ready beside the running one, deletes nothing, and prints its version, which must be the
  one signed for.
- **How.** The runtime is drained (runs in flight up to 60 s, the `update` notice up to 10 s, then
  SIGTERM and SIGKILL after 10 s), its storage `do/` is cloned with `clonefile` (APFS, instant), the bundles are swapped in one step
  (`renamex_np`, `RENAME_SWAP`), and the agent ends so launchd starts the new one.
- **Health, and going back.** The new agent is on probation until its runtime's object starts (it answers `/activity`), 3 minutes and 3
  starts at most. If it doesn't, the agent puts back the storage's copy and the replaced bundle (only that bundle, only at the version it
  replaced, and only if it is still this app's code) and ends, so the version the person had runs again on the storage it had; the version
  gone back from is never taken again. Once the object starts, the update is committed: the copy, the replaced bundle and the older
  component go. Its record (`home/update/record.json`, 0600) is the agent's alone.
- **The window follows.** On that Mac the window's own updater asks no feed and installs nothing ([above](#installing-without-a-press)); its
  Restart, Check and state are the agent's. Once the bundle on disk is another version than the one it runs, the window opens it again without a
  press, but only when nothing is cut short: the Mac's hands idle (no call, no Ask, none of their sheets or pickers), none of the home's sheets
  open, and no keyboard or mouse input for two minutes, so nobody is typing or answering an approval; otherwise it waits for the next such moment.
  It opens it unseen, as its own quiet restart does: in the background (`open -g`), and with `--login` when its window was closed.
  When the person pressed Restart for that version (the agent's record says so, or said so while this window looked, before the agent's next start
  cleared it), they're at the Mac waiting for it: the window looks every two seconds and opens it as soon as it is in place, with no wait for idle.
  A press the agent never took on changes nothing for a later quiet install.
- **A press reads as under way until the window goes.** From the ask the agent hasn't taken yet (`home/update/ask.json`; a Check or a refusal
  never overwrites it), through the agent's check, drain (`waiting` while your Sylo finishes a run first) and swap, to the new build on disk, the
  page is told `restarting`, shows no Restart, and a second press asks nothing more; while the agent restarts the commands stay its, so a press then
  never lands on the window's updater. The agent shows `Installing` before it takes the ask, so the window never reads the press as gone, and a
  Check meanwhile is answered at once. The page keeps one store for the banner, Settings and About, and a download the press started reads as
  restarting there. A press that comes to nothing reads as the agent says it: up to date (`home.update.press_nothing reached=1`), or failed and
  why, kept across the agent's restart after an install that couldn't go in, and Restart comes back. The window logs the press
  (`update.pressed side=1`, `under_way=1` when it found one), the agent its take (`home.update.asked ask=2`), then `home.update.installing why=1`
  or `home.update.press_nothing`, and the window `update.follow why=1` as it opens the new build.
- **Where it can't.** An app the person can't replace (an administrator put it where they can't write) is never installed by the agent:
  the window updates there as on any other Mac, on the person's Restart.

**On a PC that hosts** (`src-tauri/src/home/update/setup.rs`) it is the same agent, the same feed and the same rules, but for how a build goes in, as a
PC's build is a setup and no bundle to swap:

- **What it takes.** The feed's `windows-x86_64` entry, the setup itself, checked by the channel's key for exactly the version the feed names, and in
  an app built with `SYLO_WIN_PUBLISHER` by that publisher's Authenticode signature, as the window's updater checks one; staged in the agent's own folder
  (`home\update\bundle\setup.exe`). Nothing of it runs before the runtime has stopped, so there is no prefetch: the new build downloads its own
  component at its first start, within its 3 minutes of probation.
- **How.** The runtime is drained as a Mac's, its storage `do\` is copied file by file (NTFS has no
  `clonefile`; `do\` holds the objects' SQLite files), and the app's own folder is copied to `home\update\bundle\previous\`. Then the setup runs
  passive, as an update (`/P /UPDATE /R /ARGS --home`): it ends the agent and any open window through the Restart Manager (the window runs no setup of
  its own as it ends: [above](#installing-without-a-press)), installs, and starts the new agent. An agent the login task starts while the setup runs ends
  at once (`home.update.setup_running`), holding the app's files for no longer than its start; after a press of Restart, the new agent opens the window again.
- **Going back.** The setup refuses an older version over a newer one, so going back is the storage's copy and the kept files put back: the running
  program, which Windows won't overwrite, renamed aside (removed at the next start), and the rest copied over the new build's, which nothing of is left.
  Settings → Apps names the newer version until the next update installs over it.

**Run from the DMG or Downloads.** A Mac app opened from its DMG, or from Downloads (App Translocation runs it from a read-only copy), can't
replace itself. Such a run asks no feed; the line over the window says **Move Sylo to Applications to update it · Move**. Move copies
the app with `ditto --noqtn` into `/Applications` (or `~/Applications` when the person can't add to the Mac's own), checks the copy against
this app's designated requirement, opens it there and quits. A Sylo already in Applications is replaced only when it satisfies the same
requirement, and goes to the Trash. The copy carries no quarantine flag: this run already passed Gatekeeper, and a flagged copy would be
translocated again.

**The .deb** belongs to the system's package manager, so the feed names no file for it and the app never downloads or installs anything there.
It still asks the same feed, over the same https, timeout and channel rule (`offered`: newer only, the same pre-release channel), through the
plugin's own check on the AppImage's entry (`updates::PACKAGE_TARGET`, which the feed always has; nothing it names is fetched), and keeps only
the version it answers with: when that is a newer build of its channel, `update_state` answers `available` with the version, and Settings shows
**A new version is ready** with one **Download** button and a line that the AppImage updates itself. The button calls `update_open_download`,
which takes no argument and opens one address in the system's browser: `https://<the feed's host>/download`, Sylo's download page, which lists
the current release's files with their SHA-256 and how to verify them (`apps/link/src/download-page.ts`). The app builds that address itself
from the feed it was made with (`updates::feed::download_page`: https only, the feed's host and port, the fixed path, no query, fragment or
credentials) and keeps it, so the page holds no address and can name none. The build is told apart by Tauri's bundle type
(`tauri::utils::platform::bundle_type`, which the bundler writes into the binary it puts in the .deb): the same value the updater plugin picks a
feed entry by. The opener is `opener::open_in_browser`, the one
that opens a link the page opens in a new window: `xdg-open` with the address as its one argument, through no shell. In an AppImage run (`APPIMAGE`
and `APPDIR` set) it starts `xdg-open` without the image's environment, which is for the image's own programs and can break or confuse the
person's browser or opener: `APPDIR`, `APPIMAGE`, `ARGV0`, `OWD`, `GTK_THEME`, `APPIMAGE_GTK_THEME` and every `GST_*` variable are unset, and from any other variable (`LD_LIBRARY_PATH`,
`LD_PRELOAD`, `PATH`, `XDG_DATA_DIRS`, `GIO_EXTRA_MODULES`, `GTK_PATH`, `GSETTINGS_SCHEMA_DIR`, and whatever else AppRun's hooks pointed there) the
entries under `$APPDIR` are taken out (the variable is unset when none is left), so the person's own entries stay (`opener::appimage_env_changes`, a
pure function with its tests). Elsewhere (the .deb, macOS, Windows) the opener's environment is the app's own, as before.

**What it trusts**, for the security pass:

- **The updater's keys.** One minisign key per channel, the public halves in `src/updates/channel.rs`. Staging's private key and its password
  are the `TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` secrets of the `mac-signing` environment, read by one step of
  the release workflow's publish job ([`docs/ops/secrets.md`](../../docs/ops/secrets.md#desktop-releases)), and a 0600 copy in the code owner's
  `~/.config/sylo-app/updater/`. Production's was made by the code owner with `pnpm exec tauri signer generate`; its public half is in the
  table, and its private half and password are secrets of the `desktop-production` environment. The release checks every signature it makes against the channel's key in that table
  (`node tools/src/desktop-release.ts pubkey <channel>`) before anything is published. Losing a key means shipping a new app by hand, since
  installed apps trust only their channel's; a leak lets its holder offer that channel an update, which the system's own check below still
  refuses.
- **The feed's integrity.** The feed is read over https from the address the build was made with, and isn't itself signed: the archive is. The
  app checks the archive's signature against the channel's key before it keeps it and again before it installs it, and takes each file only
  from its own release folder on the feed's own host, over https, with no credentials, query or fragment: `<the feed's folder>/releases/<the
  version>/Sylo_<the version>_<kind>` (`updates::feed::release_file`), the layout `tools/src/desktop-release.ts` writes and the link Worker
  serves. So a feed alone can only offer an archive the company signed, from the place that release lives.
- **The system's own check, second** (`updates::vouch`). On the Mac the downloaded bundle is unpacked into a private folder (plain names only,
  one `<name>.app`, no absolute or `..` paths, within a size limit) and must satisfy this running app's own designated requirement (the same
  team and identifier, every architecture, nested code, strictly, no symlink out of the bundle) before it is held (`updates::macos::vouch`). On
  Windows the setup must carry Authenticode that `WinVerifyTrust` finds valid, from a certificate issued to the publisher compiled in from
  `SYLO_WIN_PUBLISHER` at build time (`updates::authenticode`). A Windows build made without a publisher (every one before the signing
  certificate exists) checks the minisign signature alone and logs `update.publisher_check_off` at launch; the release workflow sets the
  variable from the `WIN_PUBLISHER` variable once Windows signing is on. An AppImage carries no signature the system checks: the key is its
  one. Each refusal is logged by name only (`update.failed.signature`, `update.failed.publisher`, `update.refused.address`, …).
- **Downgrade protection.** The signature carries the version it was made for (`tauri signer sign --app-version`), and `requireSignedVersion` makes
  the app refuse an archive whose signed version differs from the feed's, so a feed can't pair a new number with an older signed archive; and an
  update is offered only if its version is newer than the running one and in its channel's own form (`staging.N` for a staging build, no
  pre-release for a release, and no build metadata either way: `updates::feed::offered`), so a feed can't take the app back or move it to the
  other channel; the release refuses to publish anything signed with a key the channel's app doesn't trust.
- **What the page can do.** Read the state, ask for a check now (answered from the last check for 10 seconds, so a looping page reads the feed
  once), press Restart or Move, and on a `.deb` open the download page the app made. It names no address, file or version, and no capability
  grants it any of the updater plugin's own commands (a test reads every capability file).
- **A pulled release.** An app that downloaded a build asks the feed again every few hours, and drops the download once the feed no longer
  offers it; publishing a newer fixed release replaces it. An app that already installed a bad build only ever goes forward, so the fix is
  a newer release, never an older feed.
- **The proof feed, which releases don't have.** To show an update end to end before a channel's feed is live, `tools/ci/rust.sh desktop build
  --dev-feed --channel staging` compiles in the `dev-feed` feature: with `SYLO_DEV_UPDATE_FEED` set to an https address on this machine
  (`127.0.0.1` or `[::1]`) the app reads its feed there and trusts that machine's self-signed certificate; the archive is still checked against the channel's key, taken
  only from its release folder beside that feed, and checked against this app's designated requirement (so both builds of the proof are signed
  with the same Apple Development identity). The feature is in no default; the flag refuses CI; and every other build is checked to hold
  no trace of the variable (`rust.sh`, after the build), as is every workflow (`tools/src/ci/workflows.test.ts`).

## The window

`src-tauri/tauri.conf.json` describes it, and `src-tauri/src/main.rs` opens it:

- **Twenty-eight commands, and none of Tauri's.** The page reaches the app's own commands alone (`src-tauri/src/hands/commands.rs`): the device
  host's `hands_state`, `hands_wait`, `hands_activity`, `hands_request_permission`, `hands_open_settings`, `hands_set_policy`, `hands_pause`,
  `hands_choose`, `hands_token` and `hands_unlink`, the app's own settings `login_item_get`, `login_item_set`, `app_relaunch`, `window_tint`,
  `hands_set_keep_awake`, `hands_place` (the name of the computer the Sylo lives on, for the menu bar's line only; the host shows it only when the head it checked names that computer), `hands_take_join` and `hands_reset_permission` (forgets this app's own Accessibility, Screen Recording or Full Disk Access entry, so macOS asks again), and this computer's own as a device: `update_state`, `update_install` (Restart, or Move from a
  read-only place), `update_check` (asks the feed now and answers what it found) and `update_open_download` (a .deb's button), the system's
  notifications `notify_show`, `notify_previews_get` and `notify_previews_set` ([Notifications](#notifications)), and `diagnostics_take`
  ([Error reports](#error-reports)). The four update commands take no argument: the feed, the files and the download page are the updater's,
  never the page's.
    `window_tint` takes one `#rrggbb` colour, or the empty string for the system's own, and refuses anything else as invalid. It is the
    window's own command (`src-tauri/src/window.rs`), answered with or without a device host. On a Mac it sets the window's colour, which the
    transparent title bar shows, so a screen with a backdrop of its own (the egg's) has no darker strip above it. On Windows it sets the
    window's colour as well, and draws the frame in the app's own light or dark, whatever Windows' own is (`DWMWA_USE_IMMERSIVE_DARK_MODE`): a
    colour's own light or dark, with Windows 11's caption in that colour (`DWMWA_CAPTION_COLOR`), or, for the empty string, the opposite of
    Windows' own, under Windows' own caption for it. The page sends the empty string only when its colour is on the other side of the system's
    light or dark (the Mac's bar draws the system's words), and the light or dark it reads as the system's is the web view's, which Tauri keeps
    at the window's theme. tao sets the frame back to Windows' own at every change of a system setting (any `WM_SETTINGCHANGE`), so the window
    keeps its frame in a subclass of its own and puts it back just after, where that changed it. On Linux it answers that it isn't supported,
    and colours nothing.
  - `build.rs` declares them in the app's manifest, so Tauri answers one only where a capability grants it.
  - Two capability files grant them to the window `main` alone, with no `remote` member, so the reCAPTCHA frames and any other address get
    none: `src-tauri/capabilities/hands.json` the host's and the app's settings, `src-tauri/capabilities/device.json` this computer's own:
    the updates, notifications and error reports, and the device's own (below).
  - `tauri.conf.json` names those two capabilities (an empty list would take every capability file), `withGlobalTauri` is off, and its one
    plugin, the updater, is registered from Rust with the channel's key ([Releases and updates](#releases-and-updates)) and granted to no
    window, so none of Tauri's own commands, and none of the plugin's, reaches the page.
  - A test holds the handler, the manifest and the two capabilities to one list, another that no other capability file exists, and another
    that no capability names an `updater:` permission.
- **Twelve more for this computer as a device** (`src-tauri/src/device.rs`, granted by `src-tauri/capabilities/device.json` beside the
  update commands): `keys_generate`, `keys_sign`, `keys_hold_sign`, `keys_agree`, `lock_keep`, `lock_open`, `lock_forget` (the Locked folder's copy, kept and opened only after the presence key's check), `crypto_card_pay`, `crypto_import_pick` and
  `crypto_import_erase`, the calls of [Keys](#keys) and the crypto core that wait on the person or the system, and `link_open`, which hands one
  of the page's links to the system (a web, mail or phone address, nothing else) and waits for the system's opener, so the page learns whether
  the browser opened. The window itself loads only the app's own pages, and WebKit refuses a link's new window by that same check, so every
  link the page opens goes through this command (the app's `core/links`); `on_new_window` stays as the fallback for a window opened anyway. What the page's device code calls synchronously goes through the app's scheme
  instead ([The crypto core](#the-crypto-core)).
  - `window_server` is the server of the person's own the window is on, which the page sends once its pin is known and at each change
    (`{origin, group}`, or `null` for none; the app's `core/desktop/shown-server.ts`, told by the one pin state in `core/platform/storage.ts`).
    The native side shows it where the page can't paint (`src-tauri/src/shown_server.rs`): the window's title becomes
    `Sylo · sylo.example.com · K7MPQ` (the build's name, the address, the first group of the server's code), and the tray's menu gains
    `Your server: sylo.example.com · K7MPQ` under its status lines, which the tooltip and the label VoiceOver reads carry after their own words.
    The page's word is untrusted text: only an `https` origin's host and port are taken, in ASCII (an internationalised name as its
    punycode), 80 characters at most, with no path, query, user, percent sign, control, space, bidirectional or invisible character, and the
    group only as five of the code's characters. Anything else shows `Sylo · your server` and `Your server: its address can't be shown`,
    never the title and tray of a window with no server. It is held in memory only, set back to none whenever the page loads again, and
    answered for the window `main`'s own page alone. A window that was never pinned sends nothing, and its title and tray stay as they were.
    The page is what names the server, so a script running in the page can report a false address, or none, and these show it. They show the
    server; they stop nothing: a pin written by someone else still opens the window on their server, where only the person's noticing helps.
    A word the native side doesn't answer (no native side yet, or a refusal) counts as not told, and goes again with the page's next pin.
- **The first click counts.** `acceptFirstMouse` lets the click that brings the window forward reach the page as well, so a press on the egg or a
  button isn't spent on activating the window. `titleBarStyle` is Transparent, so the title bar shows the window's colour (`window_tint`); a
  PC's title bar is Windows' own, drawn in the app's light or dark.
- **What they can do.** Read the status, which holds no content: the permissions, the folders set apart in `~` form, never anything an op read. Wait for it to change, read the activity log, show the system's own permission
  prompts, open fixed panes of System Settings, and change the settings:
  - A change that tightens them applies at once.
  - One that loosens them (a folder's verdict towards Allow, resuming) waits for the person's own yes, in a sheet the
    app draws natively on the window. Its words come from `src-tauri/copy/en.json` and the names macOS gives apps, never from the page, and
    name everything that loosens. Its default is "Don't Allow": Return answers it, and only a click reaches "Allow", which no key or
    keyboard focus does. One sheet shows at a time, and three declines in 10 minutes turn loosening away for the next 10.
  - What the person chooses in the system's own picker is their yes, for an ordinary folder. There is no app to choose: any app that isn't protected can be used once macOS allows it. A broad folder (the home
    folder, a folder that holds it, `/Volumes`, or a volume's root) is added only on the sheet's yes as well: the picker's own button
    answers to Return and can choose the folder it opened on, so the sheet says how much the folder covers ("All of your home folder",
    "The whole disk Archive") before anything is added.
  - The page chooses the moment a sheet or a picker shows, so a yes counts only once it has been up for a second ("Allow" is greyed until
    then): a click or a key the person was already making for something else can't answer it.
  - `hands_token` takes one thing, the edge token of whoever is signed in, for the host's own connection, and `hands_unlink` takes
    nothing ([The Mac's own connection](#the-macs-own-connection)). In a build made for no edge both answer `unsupported`. On Windows the
    host answers them as a Mac's does, and lists its own ops ([Computer use on a PC](#computer-use-on-a-pc)); while Sylo itself runs elevated
    it lists none, and `hands_state` carries `noHands: "host_elevated"` for the page to say why. On Linux every command answers that hands
    aren't supported.
  - `hands_session` takes the signed-in session's secret (base64url of 32 bytes), once the host is linked, so the host asks the backend for its own
    edge tokens and its link recovers with no page behind it; `hands_session_forget` takes nothing and ends it at sign-out. The secret goes to this
    build's own backend alone (`SYLO_API_URL`, at `/auth/token`; a build given none takes no session), is kept sealed by the system once its first
    token names the linked account (the login Keychain of a team-signed Mac build, DPAPI on Windows; an ad-hoc Mac build holds it in memory only),
    and is never in a log, a frame, the page's state or a command's answer. `hands_state` says `session`: `none`, `held` or `signed_out`.
  - `login_item_get` and `login_item_set` read and change whether the app opens at login ([In the background](#in-the-background-on-macos));
    turning it on is a loosening, asked in the same sheet, under the same limits. `app_relaunch` quits the app and opens it again, window
    showing, as macOS applies a Screen Recording grant only to an app opened after it. Outside Sylo.app all three answer `unavailable`; on
    Windows the first two answer `unavailable` outside a channel's build ([In the background, on Windows](#in-the-background-on-windows)).

  The Mac's side of them, `src-tauri/src/hands/macos/`, is the one place the app calls the system's C and Objective-C (Accessibility,
  Apple events, EventKit, Contacts, AppKit's sheets and pickers); each module there that does allows unsafe code for itself alone, with a
  reason for every block. A prompt whose reason isn't in the app's `Info.plist` would end the app, so outside Sylo.app those prompts don't
  show.
- **It never leaves the app.** It loads the app's own pages (`tauri://localhost` on macOS and Linux, `https://tauri.localhost` on Windows),
  a frame's blank start, and the phone check's reCAPTCHA frames, and nothing else (`may_load`, with its tests). A link the app opens in a
  new window opens in the system's browser instead, and only an https one; no second window ever opens.
- **Windows' address is https.** `useHttpsScheme` gives Windows `https://tauri.localhost`. Changing it later would move where the web view
  keeps the app's stored data, so it stays.
- **The page keeps running with the window hidden.** `backgroundThrottling` is `disabled` (macOS 14 and later), so the page still hands
  the host a fresh token when it asks for one.
- **On macOS it keeps running in the background,** in the menu bar ([In the background](#in-the-background-on-macos)), and on Windows in the
  tray while the PC's host is linked ([In the background, on Windows](#in-the-background-on-windows)). On Linux, and on a PC that isn't linked,
  closing the window still quits the app.
- **Drag and drop as in a browser.** `dragDropEnabled` is off, so the page gets dropped files itself, as the web app does; Tauri's own drop
  events would reach no command anyway.
- **The Content Security Policy:** scripts only from the app itself, with WebAssembly compiled for the crypto core (`'wasm-unsafe-eval'`)
  and reCAPTCHA's scripts and frames from the addresses Google documents; no `eval`, no plugins, no forms, no `<base>`. Styles allow
  inline ones, as React Native Web writes the app's styles at run time; `dangerousDisableAssetCspModification` keeps Tauri from adding
  hashes to `style-src`, which would switch that off. Connections go to the app itself, any `https:` or `wss:` address, and this machine
  (a local build's edge and backend): staging's backend address lives in a repository variable, not in the repository, so the policy names
  hosts once production's are fixed. They also go to the app's own scheme, exactly its two spellings (`sylo://localhost`, and
  `https://sylo.localhost`, which `https:` covers, on Windows).

The icons are the brand's logo (`assets/brand/sylo-logo.svg`, the mark of the phone apps' icon) and `tools/make-logo.py` draws every one, with
every other copy of the logo in the repository (`assets/brand/LOGO-MAP.md` lists them): `python3 -I tools/make-logo.py`, which needs Pillow and
numpy, and iconutil for the Mac's. The window's icon,
`icons/icon.png` (256 px), the Windows executable's, `icons/icon.ico` (16 to 256 px), and the Linux menu entry's are the mark on a white
rounded square that fills its canvas, the mark 76% of the tile's height. The Mac's, `icons/icon.icns`, follows Apple's grid: an 824 pt squircle on a 1024 pt canvas with a
soft shadow, the mark 76% of the body's height, drawn natively at each size from 16 to 1024 px, so the Dock and Finder show it at the size of
the apps beside it. The staging and dev channels' three (`icons/staging/`, and `icons/dev/` for `tauri.dev.json` and an owner's build) are the
same pictures with the phone apps' channel band across the body's foot, amber with STAGING and violet with DEV, so builds installed side by side
are told apart in the Dock and on the taskbar. At 16 to 32 px the word is too small to read and the band shows as its colour. Every channel's
Windows setup and uninstaller keep the app's icon: they are `tauri.conf.json`'s nsis settings, which a channel's overlay doesn't set.

## In the background, on macOS

- **The menu bar item** (`src-tauri/src/tray.rs`) is the brand's logo, drawn in code as raw RGBA (`hands/menu_bar.rs`, its numbers written by `tools/make-logo.py`, no image
  crate) and shown as a template image, so macOS draws it light or dark to suit the menu bar: its outline when idle, the filled mark while your Sylo
  acts, with a dot while an Ask waits for the person, slashed while paused. Its menu holds the status line (Ready, Working in Mail…,
  Waiting for your OK, Paused, Offline, Not linked), a line for where the person's Sylo lives (On Cloud, On This Computer, or On and the computer's name; none while unknown), the server the window is on when it is a server of the person's own (Your server: and its address, [The window](#the-window)), Open Sylo, Computer use settings… and Quit Sylo. Pause and Resume are on the window only. It
  follows the host's state as it moves. Pausing applies at once; resuming shows the window, where the host asks the person first. Computer
  use settings… shows the window and tells the page so with a fixed `sylo:menu` event, the one thing the native side ever tells it. Where
  the host couldn't start, the menu holds Open Sylo and Quit Sylo alone, after the server's line and a separator when the window is on a server
  of the person's own. The glyph has no words, so VoiceOver reads the item's label, its
  name and state in one line ("Sylo, Working in Mail"), kept to the state as the glyph is.
- **Closing the window hides it** (`src-tauri/src/window.rs`, with its tests): the app leaves the Dock (the Accessory activation policy)
  while the window is hidden, and comes back to it (Regular) when the window shows, from the menu bar item, a click on the Dock icon, or
  opening Sylo again from Finder or Spotlight. Only Quit Sylo or ⌘Q ends the app. Without a menu bar item the window closes as before.
- **Open at login** (`hands/login.rs`) is the system's own login item for a build signed with a Developer ID, and a LaunchAgent for any other
  build. Turning it on waits for the person's yes in the host's sheet either way; turning it off applies at once. It's offered only in
  Sylo.app, as the system opens an app by its bundle id only then. A fresh install turns it on by itself at its first launch only in a build that
  has Computer use (`login::default_applies`); every desktop build has the switch in general Settings, so it can always be turned off in the app.
  - **A Developer ID build** registers `SMAppService.mainApp` (`hands/macos/login_service.rs`, ServiceManagement through the Objective-C
    runtime), which the person sees in System Settings → General → Login Items. When the system wants the person's approval first
    (`requiresApproval`, after they switched Sylo off there), turning it on opens that pane, and the setting reads on once they approve. The
    system launches the app itself at login, which the app tells from the launch's Apple event (`keyAELaunchedAsLogInItem`, read while it
    finishes launching) and starts with its window hidden. The build is told from the app's own signature (`SecCodeCheckValidity` against
    Apple's Developer ID requirement), at run time.
  - **Any other build** (ad hoc, Apple Development, for which `SMAppService` is unreliable) writes a LaunchAgent,
    `~/Library/LaunchAgents/im.sylo.desktop.login.plist` (mode 0644), which runs `open -g -j -b im.sylo.desktop --args --login` once, at
    login, in the person's graphical session. Launched that way, the app starts with its window hidden.
  - **Moving over.** At each launch of a Developer ID build, a LaunchAgent an earlier build left is moved to the login item: the login item
    is registered first, and the agent removed only once the login item is on, so the choice the person made (behind the same sheet) is
    never lost on the way. One the system wants approved is taken back and the agent kept, to try again at the next launch.

## In the background, on Windows

- **The tray icon** (`src-tauri/src/tray.rs`) is the same shield as the Mac's menu bar item, in its same four forms. Windows draws a tray icon as it
  is, so it is black on a light taskbar and white on a dark one (`menu_bar::draw_for_taskbar`), as the system's own icons are, from the person's
  colour for Windows (`SystemUsesLightTheme`), read again whenever the icon is, at least every 30 seconds. Its menu, on a right click, holds
  the Mac's items and Check for Updates… before Quit Sylo, as a Windows app has no menu of its own to hold it: it shows the window and sends the page
  the same `sylo:menu` event (`updates`) the Mac's app menu item does. A left click opens the window. Its tooltip is the item's label ("Sylo, Ready"),
  which Narrator reads, with the server's line after it when the window is on a server of the person's own, the label cut short where both
  would pass what Windows shows of a tooltip (127 UTF-16 units), never the address. Where the host couldn't start, it holds Open Sylo, Check for Updates… and Quit
  Sylo, and that server's line first, with a separator under it.
- **Closing the window hides it while the PC's host is linked** (`window::on`), as nothing else needs the app in the background there: only
  Quit Sylo then ends it. On a PC that isn't linked, closing the window quits the app as before. A second launch shows the window ([One instance](#one-instance)).
- **Open at login** (`hands/windows/login.rs`) is a value named after the identifier under the person's own
  `HKCU\Software\Microsoft\Windows\CurrentVersion\Run`, holding `"<the app>" --login`; launched that way, the app starts with its window hidden and only
  the tray icon shows. The value being there is the setting, unless the person turned the app off in Task Manager's Startup apps, which Windows keeps
  under `Explorer\StartupApproved\Run` and which then reads as off; turning it on in Sylo clears that. Both apply at once, with no question, as on a Mac.
  It is offered only in a channel's build (a developer's would point Windows at a build folder), and never turned on by itself. An uninstall takes
  both values away, whether or not the person keeps their data (`--unregister`); an update keeps them.

## Your Sylo on this Mac: the agent

The same executable, run by launchd as `sylo-desktop --home`, hosts your Sylo's runtime (workerd running `apps/home`'s bundle) whether the
window is open or not (`src-tauri/src/home/`). It builds no window, tray or web view, holds no key, and listens on no network address.

- **Registered with the system** (`home/register.rs`): a Developer ID build registers the bundle's own
  `Contents/Library/LaunchAgents/<identifier>.home.plist` with `SMAppService.agent` (the person sees it under Sylo in Login Items); any
  other build writes the same agent to `~/Library/LaunchAgents/` and loads it with `launchctl`. `macos/im.sylo.desktop.home.plist` is its
  template, which `tools/ci/rust.sh desktop bundle` stamps with the build's identifier and checks. launchd starts it at login and again after
  an unclean exit; a clean exit (nothing to host) stays down until the next login.
- **Runs only the vouched runtime** (`home/component.rs`, pinned in `home/pin.rs`): workerd at the version `apps/home` runs and tests on,
  downloaded on demand from the channel's link host (`/download/home/<version>/`), checked against the channel's minisign key and the
  SHA-256 of the code the build pins, and before every start against its place on disk, that digest and its code signature (this app's
  team, `im.sylo.workerd`, hardened runtime, exactly its architecture's entitlements: JIT, and on Intel unsigned executable memory). A
  channel's build that pins none doesn't compile; the release
  workflow signs, notarizes and publishes the component ([`docs/ops/desktop-release.md`](../../docs/ops/desktop-release.md#the-runtime-component)).
- **Supervises it** (`home/supervise.rs`): started as `apps/home`'s `homeArgs` starts it, health-checked on its loopback port, restarted with
  a backoff (1 s doubling to 60 s), `failing` after five ends in ten minutes, stopped with SIGTERM and then SIGKILL after 10 s.
- **Answers it alone** (`home/bridge.rs`): a 0600 unix socket in a 0700 folder of the person's temporary folder (the 104-byte socket path
  rules out `Application Support` with long user names), taking only the runtime's own process and a fixed list of operations.
- **Updates the app itself** (`home/update/`), the one place the desktop app installs without a press: at a quiet hour, on a refusal as too
  old, or on Restart, with the runtime drained first and the version the person had put back if the new one's runtime doesn't start
  ([Releases and updates](#releases-and-updates)).
- **Keeps a plugged-in Mac awake while hosting** (`home/power/macos.rs`, the host's `caffeinate -s` hold), writes `home/state.json`, which the
  page reads with `home_status` (`capabilities/home.json`, read-only), and logs content-free lines to `home/logs/` (seven days, 10 MB).

Its files live in the app's data folder under `home/` (0700): `do/` and `blobs/` (the runtime's storage), `runtime/` (the component and its
configuration), `logs/`, `state.json`, `update/` (the agent's update record, the window's switch and asks, a staged build and the storage's
copy while an update is under way) and `agent.lock`, which keeps one agent per person.

**On Windows** the same run loop works. A channel's build runs the component it pins (`home/component/windows.rs`): Windows' `workerd.exe` (x64; a PC on
ARM runs it emulated), downloaded from the channel's `/download/home/<version>/workerd-windows-x64.gz`, checked against the channel's minisign key and
the SHA-256 of its code as Authenticode hashes it, and before every start against its place (the person's own, no reparse point, no one else in its DACL,
no second name), that digest, and in a build made with `SYLO_WIN_PUBLISHER` its Authenticode signature by that publisher. It runs on the home's bundle the
setup put beside the app (`home\config.capnp`; the fixture without one). A developer's build may instead be told the `workerd.exe` it runs by
`SYLO_DEV_HOME_PROGRAM`, and by `SYLO_DEV_HOME_BUNDLE` the folder of `apps/home`'s build it runs on (the fixture without one, which it says in
`state.json`); with neither a channel nor a program it hosts nothing. Its files are under `%LOCALAPPDATA%\<identifier>\home`. What it has that a Mac's doesn't is one window that is never shown
(`home/agent/windows.rs`), since a sign-out or a shutdown reaches a process like this no other way; Ctrl+C, Ctrl+Break, a plain `taskkill` and a named event for
the window to ask with stop it too. It holds a power request while it hosts and the PC is on mains power (`home/power/windows.rs`), and tells the runtime of a
suspend and a resume (`home/sleep/windows.rs`), which Windows gives far less time to answer than a Mac: about two seconds. A take-in registers it as a Scheduled Task of the person's
(`home/login_task.rs`): started at once, at each login, and within a minute of ending (within seconds while the window that registered it is open, as it asks),
unelevated, and left alone while it runs. Unlike launchd that starts it after any exit, so one that should stay gone takes the task away first, as an
uninstall does whether or not the person keeps their data (`--unregister`, [Installers](#installers)). So a reinstall by hand, whose setup by default runs the
installed version's uninstaller ("Uninstall before installing"), leaves a Sylo on the PC with no task, and the window's next start registers it again
(`login_task::register_again`, on a thread of its own, as it runs `schtasks`). Only for a build that hosts and a Sylo that lives here (`take_in::lives_here`):
a take-in that finished, its `device.json` naming a device whose keys are on this PC, and never one under way (which registers its own), a home the agent
stopped as `not_home` (which took its task away on purpose), or one with a move back under way, past its head or whose `leave.json` can't be read. A task that
is there is left as it is; one found gone is logged as `home.login_task.missing` with `registered` 1 or 0 in the window's log. The task runs it with the
user's own variables and none of the window's, so a developer sets `SYLO_DEV_HOME_PROGRAM` and `SYLO_DEV_HOME_BUNDLE` once with `setx`, or the agent says
`home.agent.no_component` each minute. Its logs are then only under `home\logs`, and a developer's build shows a console window while it runs.
A computer keeps no backups; updates are below, and moving back to the cloud. Its exit says what should happen next as
on a Mac, so a run by hand starts it again on 1, as a finished take-in ends it to come back as the home's keeper, and a move in to come back as the take-in's keeper
first:
`do { & .\sylo-desktop.exe --home; Start-Sleep 2 } while ($LASTEXITCODE -eq 1)`. A developer's build hands the runtime's logs and errors on to the agent's own
output, which a console never shows, as the runtime has no window of its own. To read them, send the agent's output to a file:
`cmd /c "sylo-desktop.exe --home >> home-run.log 2>&1"`.

**Taking your Sylo in** (`home/take_in.rs`, the window's `home_take_in`, `home_cancel` and `home_status`; a new person's, with nothing to
move): the window registers the agent and waits for its runtime (`space`); shows a native sheet, "Keep your Sylo on this Mac?", whose
default is Not Now, then one presence check (Touch ID or the Mac's password) under which the Mac's presence key signs the move and home
statements, and its root key the head naming the Mac as the home (`keys`); under the move statement, as host requests, reads the newest
chain and checks the account has nothing to move (`moving`); then hands the head to its page, which posts it as it posts any head of its
device, and reads it back from the backend (`checking`). Only then is `home/device.json` written (0600), and the agent starts again as the
home's keeper; the agent finishes a take-in whose head is stored even with the window quit. The window and the agent often finish at once, the window
asking again the moment its page posted the head: both finish under `move.json`'s lock, the second finding it done, and a window's run that stops while
`device.json` names its device with its keys here is home all the same (`take_in::settled`). Every step is written to `home/take-in.json`
before it acts, so a kill resumes where it was; before the head is stored, `home_cancel` unregisters the agent and removes what the take-in
made (a restored Time Machine folder's storage stays). One account per person on a Mac: another account's take-in is refused. The agent
stops its runtime for good once the account's chain no longer names this Mac (`not_home`). The page learns whether this Mac can hold a Sylo
at all from the app's scheme (`home/facts`: macOS 14 or later, keys in the Secure Enclave, a release channel's build); everywhere else the
choice stays Coming soon. A channel's build names its backend with `SYLO_API_URL`, as it names its edge with `SYLO_EDGE_URL`.

**Taking it in on Windows** is a channel's build's, as on a Mac: one that pins the component and can fetch it, was given its channel's `SYLO_API_URL`, and
whose setup carries the home's bundle (`hosting`). A channel's debug build doesn't compile, and `hosting` takes a debug build with no channel as the stand-in
for one when it was built with `SYLO_EDGE_URL=wss://edge.staging.sylo.im/connect` and an https `SYLO_API_URL`, and `SYLO_DEV_HOME_PROGRAM` and
`SYLO_DEV_HOME_BUNDLE` name a program and a bundle in the window's environment as well as the agent's.
Then `home/facts` says `{"mac": false, "windows": <build>, "hardware": …, "channel": true}`, from Windows 11's first build, with the keys in the TPM. The steps
are the same code. The sheet is a task dialog owned by the window (`home/commands/dialog.rs`), "Keep your Sylo on this PC?", with Keep It Here greyed for its first
second and Not Now the default, which Return answers; the presence check is one Windows Hello. `space` registers the agent's task (`home/commands/taking/windows.rs`), waits two minutes for it, saying
`home.take_in.waiting` on the window's standard error, and then stops with `no_agent`, which Try again resumes; an agent running the fixture is refused
(`no_bundle`), before anything is asked of the person or signed. `home_cancel` takes the task away and asks the agent to stop before it removes what the take-in made.

**Moving it in from the cloud** (`home/move_in.rs`, `home/agent/watch.rs`; home spec, rules 50 to 53) is the path every real sign-up takes, as a cloud Sylo seeds
its starter notes and pages with its first keys, and it is the same code on a Mac and on Windows. The page begins the cloud's move with the statement the keys step
signed; with the cloud's package ready the take-in writes `move.json` and waits, and the agent, which started as nothing, ends with its start-again exit to come
back as the take-in's keeper (`home.agent.moving_in`). Under the statement alone it signs the runtime one session intent for `core` for each activation, logged
first; the runtime takes the package and copies the backend's records and blobs (`POST /move`); and the agent writes what it took into `take-in.json`. Then the head
goes up as a new person's does, `move.json` turns to its tail, and the agent ends again to come back as the home's keeper, which the relay hands the tail to over the
tunnel. Every change of `move.json` is read, checked and written under `move.lock`, across the window, the agent and either's keeper.

On both systems an agent that doesn't come back for two minutes stops the import (`IMPORT_AGENT_WAIT`: `no_agent` on Windows, `no_start` on a Mac), as nothing
else would start it again: the login task may have been taken away, and launchd starts a Mac's again only after an exit that isn't clean. Under 1 GB free on the
store's volume refuses the import `disk_full` (`free_bytes`), as nothing tells workerd what's free. After the tail the agent marks the move settled and makes no
package of it: a computer keeps no backups, the backend's copies and the cloud's go all the same, and the home's one copy is on the computer.

**Moving it back to the cloud** (`home/leave.rs`, the window's `home_leave` in `home/commands/leaving.rs`, the agent's part in `home/agent/leaving.rs`, the
same on both; home spec, rules 65 to 67) is the same state machine on a Mac and on Windows, each step written to `home/leave.json` before it
acts, so a kill resumes there: the native sheet, "Move your Sylo to the cloud?", then one presence check (Touch ID or the Mac's password; on a PC Windows Hello)
under which the computer signs the move statement, the home statement leaving it and the head without the home (`keys`); the runtime held (`POST /move`
`leave`); the move's package (`home/backup.rs`), its files uploaded with it, stored, a package past the plan's storage stopping the leave with the runtime let go; the
head, which the page posts and the agent goes on from only once its keeper verified it; and, once the window passes on the cloud's word that it took this
leave's own package with nothing left to put back or set aside (no clock, and never on a leave record it can't read), the wipe of the whole home folder and the
agent's registration, the device's keys kept; until then a take-in on that computer is refused `putting_back`, and the agent's decisions are kept in `leave.log`
beside the app's own log. A computer keeps no backups, and all it keeps of the package is the count
of manifests signed. The wipe deletes the device's, the keeper's and the leave's records last, so a kill or a file held open resumes it at the next start (an
exit of 1, which launchd and the login task both start again), on a PC removes a chosen folder's note before the folder, and takes the agent's registration
(launchd's agent, or the login task) away last. The window waits two minutes at most for an agent that isn't running (`AGENT_GONE`). On another Mac or PC of the account, `home_leave` signs the head that brings the Sylo back without its computer.

**A move back that waits, for maintainers.** Two states hold a computer's copy with no way out for the person yet: the Pod page says so in plain words
(the computer keeps its copy, nothing is lost), with no action of its own. Neither loses anything: the folder stays, nothing is wiped, and the cloud
keeps every row it couldn't put back. While a leave packages, `leave-upload.json` beside `leave.json` holds the counts of what its package sent
(the window's `home_status` shows them); it is read by nothing else, and a stay removes it.
- **The cloud still has records left or set aside** (`aside` never reaches 0): the window logs `home.leave.told takes=0 ... aside=<n>` in
  `app-<date>.log`, the agent `home.leave.kept why=2` in `leave.log`, and the edge `home.back step=record_set_aside` or `blob_set_aside` with the
  backend's code, then `aside_again` at each retry. A move home to any computer is refused `putting_back` meanwhile. What clears it safely is the
  backend taking them: fix what refuses them (an edge or backend deploy) and the person's next session puts them back within the hour (at once in a
  new instance of the object), the counts reach 0, devices are told again, and the computer deletes its copy. Never delete those rows by hand: the
  computer would then be told the move back is whole and delete the last copy of what they held.
- **A `leave.json` the agent can't read** (`home.leave.kept why=1` in `leave.log`; the file in the home's folder): no wipe and no take-in
  (`putting_back`) while it stays. A mode or owner gone wrong is put back (`chmod 600`, the person's own) and it reads again; a record of a newer
  build, after the app went back from an update, reads again once that build is installed. One that is damaged: copy the whole home folder aside
  first (it opens only with the account's keys), make sure the cloud has the Sylo whole (Pod on any device says it is back in the cloud and is
  bringing nothing more over), then remove `leave.json`; the agent then takes the computer for one moved back without it and deletes the folder,
  and a take-in can begin.

## One instance

Opening Sylo while it runs shows the window it already has, and the second launch ends before it starts anything (`src-tauri/src/instance/`):

- **macOS** does this for every app (Launch Services brings the running one forward, which shows the window).
- **Windows:** a named mutex in the person's own session, `Local\<identifier>`, says one runs; a second launch lets it take the foreground
  (`AllowSetForegroundWindow`), sets the event `Local\<identifier>.show`, on which the first waits on a thread of its own, and ends. Both are
  kernel objects that go with the process holding them.
- **Linux:** an abstract socket, `\0<identifier>.<uid>`, which the kernel removes with its process. A second launch writes `show`, the first
  answers `here` and shows its window. Each side takes the other only when the kernel says it runs as the same user (`SO_PEERCRED`): any user
  can take an abstract name, so one held by another user's process is never obeyed, and that launch runs on as if alone.
- **A launch at login asks nothing.** A launch with `--login` (the system's at sign-in, or a wake from the person's Chrome on a PC) that finds
  the app running ends without asking it to show its window (`instance::claim_quietly`; `main.rs` reads `--login` before it claims the place):
  an app that already runs keeps its window as it was, and nothing takes the foreground. On macOS such a launch is Launch Services' own.
- **A restart** (the AppImage starting its new build) gives up the place first, so the new run isn't sent away by the one ending: on Linux
  the ending run answers no launch, and the new one takes the name once it has gone; on Windows the ending run closes its mutex.

Each channel's build has its own identifier, so a tester runs staging and production side by side. Closing the window on Linux, and on a PC
that isn't linked, still quits the app: nothing there would bring a hidden window back.

## Notifications

What your Sylo says while the person isn't looking at the window is told by the system's own notifications (`src-tauri/src/notify/`). Your
Sylo notifies the phones only while no client connection of the person's is open (backend API spec, rule 111), and the window keeps its
connection while it shows behind other windows, so this is how such a message is heard at all. The page sees your Sylo's messages and its
approval cards arrive on its connection, after its sync, while the window isn't focused, and asks once a two-second burst is over
(`apps/app/src/features/notify/desktop-link.ts`): `notify_show({kind, title, body, chat})`.

- **The words follow the notification-previews value**, the phone's own (no longer a switch in Settings; `apps/app/src/core/notifications/previews.ts` puts it back on if an earlier version left it off), which the app keeps in
  `notifications.json` in its data folder and reads itself as each notification shows: on, it is titled with the Sylo's name and says what it
  wrote (at most 240 characters, a card's or a task's line 160, on one line); off, it says only "Your Sylo" and the fixed words for its kind
  ("Your Sylo has a message", "Your Sylo needs you", "Your Sylo finished a task"), whatever the page sent. It is on unless the person turns it
  off, as on the phone, and never leaves the computer.
- **Nothing shows while the window shows and has the focus**, which the app checks again itself; nothing else holds one back, however many come.
- **A message from a person or a group** (kind `chat`, chats spec rule 54.4), where the window has chats (`RELEASE.chatsDesktop`): no push
  reaches a computer, so while the app runs, window shown or not, the page keeps its list's sockets open, reads the new message with no socket
  (so the chat counts open on no device and the phone still rings), and asks for one (`apps/app/src/features/people-chats/desk-alerts.ts`),
  as the chat's mute and a group's All, Mentions or Off say, none for a blocked sender, none for the chat open in front, folded to one in five
  seconds a chat. On, it is titled with the person's own name for the contact (a group's: its name, the sender in front of the words); off,
  or with no name or words, it says "Sylo" and "New message" and names nobody. It shows while the window has the focus too, as a phone shows
  a chat's alert in front for any other chat. Its `chat` is a number the page gave the chat for this run, never the chat's name or id, and a
  click brings back only the kind: the page opens the one chat it told of, or the chats when several wait. The words go from the page to the
  system's notification and nowhere else here: never kept, never logged (a test reads the log's lines).
- **macOS:** `UNUserNotificationCenter`, in Sylo.app alone (a bare build has no notification center). The system asks the person the first
  time one is about to show, and keeps their answer in System Settings → Notifications. A chat's notifications are grouped as its thread.
- **Windows:** a toast under the app's AppUserModelID, which is its identifier and which the Start menu shortcut the setup makes carries (a
  build run without it shows none). The words are text in the toast's XML, every character escaped. A chat's newest replaces the one before.
  Its `launch` is the notification's kind, which is all a click brings back (below).
- **Linux:** `notify-send`, when the system has it (else none), through no shell, outside the AppImage's environment, with the words after
  `--`, the body's markup escaped, and the app's menu entry named so the desktop shows Sylo's name and icon.
- **A click** shows the window and tells the page the notification's kind with a fixed `sylo:notify` event; the page opens the conversation
  as a phone's tap does. On macOS while the app runs; on Windows whether it runs or quit, through the toast activator below; on Linux where
  `notify-send` takes an action (libnotify 0.7.10 and later), with at most three waiting for a click at once, each for ten minutes.
- **Windows' toast activator** (`src-tauri/src/notify/windows/activator.rs`): the Start menu shortcut names a COM class
  (`System.AppUserModel.ToastActivatorCLSID`), registered for the person alone (`HKCU\Software\Classes\CLSID\{class}\LocalServer32`, the
  program quoted, no administrator), which Windows calls for a click: the class object a running app registered, or, after a quit, the
  program it starts (`-Embedding`, which the app runs as any launch, its one instance included) and then calls. The class is a name-based UUID
  of the identifier, so staging, production and a developer's build each have their own and none takes another's clicks. As it starts, the
  app registers the class object on a thread of its own in COM's multithreaded apartment, then, where a shortcut at the top of the person's
  Start menu programs carries its identifier, points the class at itself and gives each such shortcut the class, writing only what says
  something else (a build with no shortcut writes nothing). A click held while the page loads is told once the page first asks a notification
  command, which it does as its listener for clicks comes up. Only a click on this build's own toasts whose `launch` is one of the four kinds
  is taken, read no further than a kind's length; nothing it carries reaches an address, a file or a command. Where the activator isn't in
  place (no shortcut names the class), a click while the app runs reaches the toast itself, of which the latest 20 are kept alive. An
  uninstall takes the class's key away when it names the program being removed (`--unregister`, `notify::forget_activator`); an update keeps it.

## Error reports

The native side keeps what it has to report, content-free, and the page sends it to our GlitchTip at its next start as events tagged
`component: desktop-native`, through the same scrubbed path as its own (`src-tauri/src/diagnostics.rs`, `apps/app/src/core/desktop/native-errors.ts`):

- **A panic** writes `last-panic.json` in the app's data folder from a hook installed before anything of the app runs: the file and line,
  from the crate's own folder on (the build remaps the machine's paths too), a fixed category from where the file lives (`hands`, `updates`,
  `notify`, `app`, `host_core`, `crypto`, `std`, `dependency`), the version, the time and the run's count. **Never the panic's message**,
  which can quote what the code held; a test panics with a card number and a code in its message and reads the file. The hook replaces
  Rust's own, which would print the message on standard error (a debug build still does), and logs `app.panic` with the line alone.
- **A crash** the hook can't see (a fault in the system's code, a kill) leaves the running marker, `running` beside it, which a clean exit
  removes (and the app removes before it restarts itself or an installer ends it). Found at the next start naming another process, it is
  one count-only event, `desktop.unclean_exit`. No crash dump leaves the computer; macOS's own reports stay where it keeps them.
- `diagnostics_take` gives both once and removes the record. **An update** that stopped short is reported by its code
  (`update.download_failed`, `update.signature_refused`, `update.publisher_mismatch`, …), once a run for each version and reason.

**The app's own log** is content-free by type (`src-tauri/src/hands/log.rs`): a name fixed in the program and named numbers. It goes to standard error,
which on Windows a release build, a GUI app, doesn't have, and which nobody reads for a Mac app the system opens; so on both the window's process also keeps
every event in the app's log folder, `%LOCALAPPDATA%\<identifier>\logs\` on Windows and `~/Library/Logs/<identifier>/` on a Mac (beside `update.log`), as
`app-<UTC date>.log`, one line each with the time in milliseconds, by the home agent's rules: files older than a week removed, the oldest removed while
all of them hold more than 10 MB, and a day's file taking its share and then one `app.log.full`. Each file is the person's alone. The setup's "Also
remove … data on this PC" and `--remove-local-data` remove it with the rest of that folder. A take-in logs each step it shows (`home.take_in.step`), why
the wait for the agent's import ended (`home.take_in.import_ended`) and why a run stopped (`home.take_in.stopped`, its kind and reason numbered by
`take_in::REASONS`); a leave logs why it stopped and at which step (`home.leave.stopped`) and why its wait for the agent ended (`home.leave.wait_ended`).

## The device host's core

`src-tauri/src/hands/` is what lets your Sylo work in the Mac's apps and the folders the person chooses, once the rest of it lands: the ops it
may ask for and their arguments, the person's settings and how a call is decided against them (allowed, asked or refused), the floors (a payment, and a send or delete after outside content,
ask; installs always ask, and a replace or the Trash outside the Sylo folder ask once the work has read from outside), the protected apps and paths, the rates, the Ask's own rules and words, the activity log, and the masking of card numbers,
codes and secrets in what leaves the device. Everything in it outside `hands/macos/` is plain Rust with no unsafe code, built and tested on
all three systems; `cargo test` runs the device-host spec's vectors (`docs/specs/device-host/`) against it. It lives in the crate's
library, so its doc tests run too. Its portable part (the ops and their arguments, the settings and how a call is decided, the protected
lists, the masking, the frames of the host's connection, and the coding runs of `code/` and `harness.rs`) is a crate of its own,
`src-tauri/host-core/` (`sylo-host-core`), which other hosts build too: `hands` names its modules as before, and its tests run with the app's.
The code host in the person's box, `src-tauri/code-host/` (`sylo-code-host`), is the other: a Linux program on that core, which the browser
box's image builds (`apps/browser/README.md`, "Coding in the box"). Its one unsafe module is `system.rs`, the calls that drop to the box's
user and check a helper's peer.

**Where the unsafe code is.** `Cargo.toml` denies unsafe code for the whole crate. In the host, only modules under `hands/macos/`, which
build on a Mac alone, allow it, each for itself and with a reason on every block: `tcc.rs` (the permissions), `picker.rs` and `icons.rs` (bundles and
icons), `status.rs` (whether the screen is locked), `ask.rs` (the Ask's panel), `socket.rs` (the WebSocket), `power.rs` (sleep, wake and
the lock's notifications), `name.rs` (the Mac's name), `apps.rs` (which app runs), `ax.rs` (a window's elements, through accessibility),
`windows.rs` (the window server's list), `login_service.rs` (the login item, the app's own signature and its launch's Apple event) and two
functions of `mod.rs` (the window's own `NSWindow`, and the system's random numbers). Tests check the messages `ask.rs` and `socket.rs` send
by hand against what AppKit and Foundation declare for them. Outside the host, the update's checks (`updates/macos.rs`, `updates/authenticode.rs`),
the Mac's notifications (`notify/macos.rs`), Windows' toast activator (`notify/windows/activator.rs`: its COM objects, the registry and the
shortcut's properties), the one-instance guard's system calls (`instance/linux.rs`, `instance/windows.rs`) and a hosting
Mac's own updates (`home/update/install.rs`: the storage's clone, the bundles' swap, whether the person may write; `home/update/quiet.rs`: the
Mac's local time) allow it in the same way.

## Calls, the Ask and Pause

Every call your Sylo makes of this Mac comes in through one function, `hands::exec::run`, and nothing else reaches the code that carries
an op out. The compiler holds that: those functions and what they return are private to `exec.rs`, the file denies the lint that would let
one into any interface, and what one is handed can be made in one place only, after the pipeline; doc tests and a test pin it. It runs one
call at a time, through the device-host spec's pipeline in its order, and ends each as one result and one entry of the activity log,
refused calls included. A bug that panics around a call, in its Ask or its op, fails that call and leaves the next to run. The ops it
runs are `status`, which says how the host stands (permissions, which files it reaches, the folders set apart with their settings, paused, locked) and
nothing an app holds, `look`, the hands' own ops (click, type, key, scroll, open, menu), the Notes ops and the Calendar ops (below), the
coding runs and software installs; any other op is answered `unsupported` until its code lands. The one caller of `run` is the Mac's own connection (below).

- **The Ask** (`hands/macos/ask.rs`, with its rules in `hands/gate.rs`) is the person's yes to one call. It is a panel of its own that
  floats over every app and Space, whether or not Sylo's window shows, and takes neither the keyboard nor the front when it appears.
  - Its words come from `copy/en.json`, the call's own arguments (its summary, one line a field, then the message or text exactly as it
    goes) and the names macOS gives. There is nowhere in it for text your Sylo or the model wrote about the call.
  - Return reaches no button and Escape answers No. The button that says yes has no key, never holds the keyboard's focus, and takes a
    click only a second after the panel appeared; a yes that comes sooner doesn't count.
  - It waits two minutes in a conversation and ten in a task, never past the call's budget. A cancel or Pause takes it away.
  - The person's settings are read again after a yes: one tightened while the Ask was open wins over it.
  - A floor never offers "for the rest of this task" (a payment, a send, a delete, an install); an Ask that came from a folder's setting alone does.
  - Three Noes in ten minutes turn new Asks away for the next ten.
  - No screen capture shows it, it drops any event that carries the mark of the host's own input, and while it is open, or a
    confirmation or a picker is, the host posts no input at all.
- **Pause** is kept across restarts, and kept first: from the page, from the Ask's own "Pause Sylo", or from another device, the
  settings say paused before anything else is done. It then refuses the calls that wait, takes an open Ask away, stops the call in
  flight before its next commit point, and ends any process that call started. Resuming is still the confirmation's alone.
- **The activity log** (`activity.jsonl` in the host's folder) gets its entries here. A label is built from a short list of each op's
  arguments, never from what a call carried or read, and the page reads it through `hands_activity` alone.
  - Nothing runs, and nobody is asked, while an entry couldn't be written: such a call is refused as `failed`. If the log breaks while
    an op runs, what a read found doesn't leave the Mac, a change that was made is still told as it was, and the next call is refused.
  - It is kept in two files of at most 5 MB each: when `activity.jsonl` is full, or its first entry is 30 days old, it becomes
    `activity.1.jsonl` in place of the one before. An entry is never shown once it is 30 days old. It can stay on disk longer, up to
    about 60 days, or until the next call when none comes: the older file is removed at the first call after its last entry turns 30
    days old.

## Click, type, keys, scroll, open and menus

`click`, `type`, `key`, `scroll`, `open` and `menu` work in the window of an app the person chose (`hands/input.rs` holds what is decided
and worded on every system; `hands/macos/input.rs` does it on a Mac).

- **Accessibility first.** A click on an element is an `AXPress`, typing puts the text where the caret is (`AXSelectedText`), and a menu
  item is pressed where it sits in the app's menu bar: none of them moves the pointer or takes the keyboard. Events are the fallback, and
  how keys and scrolling go. Typing by events goes in chunks of 20 UTF-16 units, never splitting a character.
- **Events** come from a private event source, carry this launch's random tag in their user data, and are posted to the target app's
  process (`CGEventPostToPid`), never into the system's event stream, so no system shortcut fires. A click or a scroll at a point goes
  only where the window in front at that point is the target app's: never Sylo's, never a protected app's, never one covering it; and a
  point clicks only while the window is where its look saw it (`obscured` otherwise).
- **What the floors read inside the app** (the element a click lands on or a key would press, whether the field is a password field,
  whether a menu is the Apple menu or Services) is read only once the call can get that far
  (`policy::reaches_facts`). A label holding a payment word always asks; a password field, the Apple menu and Services are refused. The host keeps no record of
  what the work has read, and `readOutside` on a call (client protocol 1.128) is accepted and ignored: reading a page, a mail or a file never holds a later call.
  The Ask of a click shows the part of the window around it with a ring on the spot, when Screen Recording is granted: a picture of that
  window alone, read into the panel and deleted before it shows.
- **Every event is a commit point.** Before each one the single entry checks for a stop, a pause, the budget, an open Ask or
  confirmation, and the input rate (10 a second, 600 a minute), and waits for the rate rather than posting faster.
- **Take-over.** The person's own mouse and keyboard always win: an NSEvent global monitor (and a local one for Sylo's own window) hears
  their input, drops the host's own tagged events, and input stops with `person_active` when they used either in the last 1.5 seconds. The
  HID system's idle time, which only hardware moves, says the same when the monitors hear nothing. Stopped before its first event the call
  is refused; after it, failed, as it may have changed something.
- **The stop chord.** ⌃⌥⌘. (Control-Option-Command-period) pauses everything at once, from whichever app is in front, as the menu bar's
  Pause does. No `key` call can press it.
- **The overlay.** While an op works in a window, a border in the person's accent colour runs around it with a small pill at its top
  saying Sylo is working there and that ⌃⌥⌘. stops it. Every click goes through it, it never takes the keyboard, and no capture of the
  screen shows it. VoiceOver is told the pill's words once as acting starts, not again for each op of the same work (10 seconds hidden
  makes a new start).
- **Open** brings an app the person chose to the front, or opens an https page in Safari or Chrome (the default browser when it is one of
  the two, else Safari) with `open -b`; nothing else opens.

## VoiceOver, Switch Control and the native parts

The page is the app's own web build, which WebKit, WebView2 and WebKitGTK read to VoiceOver, Narrator and Orca as they read any page
(`apps/app` keeps its labels, focus and live regions). What the desktop draws itself is labelled here (`hands/macos/a11y.rs`):

- **The Ask** reads in the order it shows (the title, the picture of the window, the exact text, what raised it, the task grant, the
  buttons), names itself by its title, and is announced as it shows ("Your Sylo asks: Send this message?"). While VoiceOver or Switch
  Control runs it takes the keyboard as it shows, so their cursor lands on it; Return still reaches no button and no key reaches yes.
- **Its yes button and VoiceOver.** VoiceOver, Switch Control and Voice Control press a button through accessibility (AXPress) or with clicks
  of their own. The yes button takes an AXPress only while the person's settings say an assistive feature is on (`NSWorkspace`'s
  `isVoiceOverEnabled` and `isSwitchControlEnabled`, and the flags of Voice Control, Dwell Control and Mouse Keys, `a11y::SETTINGS`, read at the
  press; never a running process, since any program can start the system's assistive apps), and only once it is armed, a second after the
  panel showed, as a click. Those settings can be written by a program of the same user, and an AXPress carries no sender, so a program that
  holds Accessibility can still press yes. Its own cell (the element assistive apps see) and the button answer every accessibility press
  themselves, and the button's action counts only a click it tracked from a mouse-down that doesn't carry the host's tag and whose source is
  the HID system or one of the system's assistive apps that was already running when the Ask showed (the accessibility daemon's only while a
  setting is on; read then, so a program that posts a click and then runs a helper's binary is not taken for one): whatever else fires the
  button is refused (`gate::Reached`). The host posts no input and presses no element while an Ask is
  open, so none of this is the host's own.
- **The confirmation sheets** (a loosening, a resume, or a link to another account) are AppKit's alerts, read as alerts are (title, text, buttons); their yes is greyed for a second.
- **The menu bar item** and **the overlay**: above.

## Look, Notes and Calendar

The first ops that reach into an app. Each is a function in `exec.rs`, which decides and words everything on every system; what it needs
of the Mac it asks through `commands::Native`, and each of those questions takes a `Started`, which only the single entry makes for an op
it let through. So no command of the page's, and nothing else in the app, can read a window, take a picture or run a script.

- **The app a call works in** (`hands/macos/apps.rs`) is the installed app whose bundle id an `app` argument gives, or else the only
  one in the Applications folders whose name, as Finder shows it, is that argument ignoring case; Notes and Calendar are fixed. It is
  resolved first, and nothing is read inside a protected app (System Settings and the system's prompts, password managers). This app itself is never
  one, whatever id a build has.
- **`look`** (`hands/outline.rs`, `hands/macos/ax.rs`) lists the target app's front window as accessibility gives it: the window's size,
  then a line for each element, `e13 text field "To:" = "Ana"`, at most 400 of them and 12 deep, within a second and a half.
  - Only the target app's own process is asked, so no other app's window, none of Sylo's and never the Ask is in a look.
  - A password field is known by its role, and nothing else of it is asked for: no value, no title, no children. The same goes for an
    element whose role can't be read.
  - An element's number names it for two minutes, or until the next look of that app.
  - An Electron app is told that something reads its elements, and a Chromium browser too for the time of the look; these apps build
    none until told. The browser's switch is put back as it was. An Electron app's is left on: it can't be read, so the host can't tell
    whether a screen reader or another tool set it first, and turning it off would take the app's elements away from them. Left on, that
    app keeps its elements built until it quits, which costs it some memory and work.
  - No element is asked for more children than a look could list, so an app that claims a million gets no more kept.
  - It needs Accessibility; without it the call answers `needs_permission`.
- **`look` with `ocr`** (`hands/macos/windows.rs`, `capture.rs`, `scripts/ocr.js`) adds the text in a picture of that window, each line
  with the middle of its place in the window's points.
  - The system's `screencapture` takes that one window, by the window server's own number for it, found among the target process's
    windows by the place accessibility gave.
  - The picture is a file in a folder of the app's cache that only the person's account can open, for as long as the system's text
    recognition takes to read it on this Mac. A guard deletes it however the look ends, and the folder is emptied before each picture
    and when the app starts, which removes one a crash left behind. It is never part of a result or a log.
  - A picture shows what the window shows. A password field shows dots, so nothing of it is read; text the window shows in clear is
    read like any other, and only card numbers, one-time codes and secret-like strings in it are masked.
  - It needs Screen Recording as well.
- **Notes** (`scripts/notes.js`, through Notes' own scripting) finds notes by text (ids, titles, folders and when each changed, never
  their text), reads one, adds one, adds text to the end of one, and deletes one.
  - A locked note, and a note in Recently Deleted, count as not there for every one of these. Recently Deleted is known by its name
    in each language Notes ships in, read from Notes' own strings; when those can't be read, no Notes op runs.
  - Deleting moves a note to Recently Deleted, and asks first once the work has read something from outside. A note already there is never deleted, as that would be for good.
  - A new note's title and text reach Notes as HTML the app writes itself, with every character of them escaped, so none is read as
    markup.
  - Adding to a note writes the whole note back, as Notes' scripting gives no other way, and Notes takes back less than it gives: a
    checklist would come back as a plain list. So text is added only to a note of plain paragraphs and line breaks under its title
    (`scripted::writes_back`). A note with anything else (a checklist, a list, a table, a heading, bold or other styles, a link, a tag,
    an attachment, a drawing), or one the host can't tell is plain, is refused (`not_allowed`, `formatted`) and stays as it was. The
    note is written only while it still holds exactly the text that was read.
  - It needs Automation of Notes. Setup's Apps row has macOS ask for it (and for Mail and Messages) while the person
    is at the Mac; one they skipped is asked by macOS itself at the first Apple event, and a script it refuses is answered `needs_permission`.
- **Calendar** (`scripts/calendar.js`, through the system's event store) lists the events of some days, each occurrence of one that
  repeats on its own line, adds an event, changes one and removes one.
  - An event's id is its start, in seconds since 1970, then the store's own id for it, so a call names one occurrence. A change or a
    removal applies to that occurrence alone, never to the series.
  - An event in a calendar that takes no changes (a subscription, birthdays) is refused (`not_allowed`, `read_only`). Two occurrences
    with the same id and start can't be told apart, and name nothing.
  - It needs full access to Calendars. A call that finds it never asked for raises macOS's own question on the Mac and ends at once as
    `needs_permission` (`calendars_asked`), without waiting for the answer; after a No it ends as `calendars`, which says no question is showing, and only System Settings changes it.
- **The scripts** (`hands/scripted.rs`, `hands/macos/osascript.rs`) are seven files compiled into the app, each one function. The
  runner takes the script's id and nothing else that could name one.
  - A call's arguments reach a script as JSON on its standard input, never on a command line and never as script text.
  - A script runs with an empty environment, may print at most 1 MB, and is ended with its call: on a cancel, a pause or the op's time.
  - What it prints is read strictly: one JSON object that says what it found or why not. Anything else fails the call.
  - A test refuses any script that could run a command, build code from text or load code from elsewhere, and `cargo deny` pins each
    script's sum in `deny.toml`, so a changed script fails the gates until its new sum is written there.
- **A change looks first.** An op that changes something first runs its script to find what the call names; a note, an event, a folder
  or a calendar that isn't there is refused with nothing changed. Then comes its one commit point, and the script runs again to change.
  A cancel or a pause before that point changes nothing.
- **An Ask names the note or the event.** Adding to a note, deleting one, and changing or removing an event name an item by an id, which
  tells the person nothing. So when such a call is left to be asked, its look runs before the Ask, and the Ask shows the note's title
  and folder, or the event's title, when it is and its calendar, as the app has them.
  - The look runs only once the call is left to be asked: never for a protected app, for unattended
    work, during the cooldown, while paused, or when the call's entry in the activity log couldn't be kept. It takes at most ten seconds
    and can't pass a commit point.
  - Nobody is asked blind: when the item can't be read, the call is refused (`not_found`, `needs_permission`, `not_allowed`, or
    `failed` with `unnamed`) and no Ask shows. `AskSpec` has no form for such a call without its item.
  - The title is shown as plain text on one line, cut at 120 characters, in the Ask's details and never in its own words. It is in the
    Ask and nowhere else: not in the activity log, a log or a frame. A result names the item only once the call ran.
  - After a yes the script changes only the item the Ask showed: a note whose title changed, or an event whose title or times did,
    is left alone and the call fails.
- **Results.** What a script printed, or accessibility gave, is what an app holds: card numbers, one-time codes and secret-like strings
  in it are masked before a result leaves the Mac. A list is masked as one text, so a code on one line is found with the word on the line
  before it. Ids, element numbers, times and places are the host's own, checked for their shape, and go out whole.
- **Rates.** Each script a call runs counts against 60 a minute, and each picture against 30 a minute, taken with the call's own rate
  before any Ask; a call that would pass one is refused whole.
- **Every op is offered, whatever permission it still lacks.** Your Sylo is told which permission a call needs, which an op that was
  simply missing couldn't say. Messages history is the one exception: it is offered only with Full Disk Access (below).

## Files

The seven `files_` ops (`hands/files.rs`, the executors in `exec.rs`, and `hands/macos/trash.rs`) work in the home folder, like any app with Full
Disk Access, and nowhere else. The person adds no folder to reach their files (`policy::reaches_home`: the home folder counts as a folder:
see, change and delete Allow, and not reached by work that outside content started); the Sylo folder, `~/Sylo`, and any folder they set apart with the system's own picker keep settings of their
own inside it, all Allow by default. Without Full Disk Access the ops reach what macOS lets the app reach, and say `needs_permission` with the detail `full_disk_access`
for the rest. Only these ops reach the home folder unchosen: Obsidian vaults, coding runs and installer files still need a chosen folder.

- **Where.** Every path is resolved to a canonical path before the person's settings are read (`files::paths_of`): `~` becomes the home
  folder, `..` never passes the spec's own check, and links are followed, so a link that leads out of the home folder, or into a secret store,
  is refused as outside the folders. The denylist holds with or without Full Disk Access and whatever the setting says (device-host rule 23):
  a hidden file or folder (`~/.ssh`, `~/.gnupg`, `~/.aws`, `~/.config/gcloud`, `~/.kube` and `.env` files), the home folder's Library
  (keychains, other apps' data and this app's own settings, log and spool among it), and anywhere outside the home folder and `/Volumes`. Without Full Disk Access, Desktop, Documents, Downloads, Movies, Music, Pictures and other disks
  are refused by the text of the path and never touched (rule 54), so macOS never shows its own prompt. `files_list` and `files_find`
  without a folder look in the Sylo folder, or in the home folder when there is none.
- **List** gives a folder's entries, folders first, each with its kind, a file's size and when it changed; hidden entries and Library
  are left out, and a guarded place, without Full Disk Access, is named and never looked inside.
- **Find** asks Spotlight (`/usr/bin/mdfind -0 -onlyin <folder>`) with the query after a space, so no word of it is read as an option,
  and keeps only paths in that folder that may be read: not hidden, not in Library, not guarded now, and not in a folder inside it set
  to Deny. At most 50. Spotlight may not have indexed a file saved a moment ago. When it finds nothing it can show (it is off, not indexed yet, or
  fails) the host looks through names instead (`Files::find_by_name`): in the folder, or in Desktop, Documents and Downloads for the home
  folder, at most 6 folders deep, 20000 entries and 5 seconds, never in a hidden folder, a link, an app, Library or (without Full Disk Access) a
  guarded place, and its call's own stop ends it (device-host 1.18).
- **Read** takes a file of at most 1 MiB (`too_large` otherwise). A text file is read as UTF-8, and only the file that was looked at; a
  rich file (`rtf`, `doc`, `docx`, `odt`, `html`, `webarchive`, `wordml`) goes through `/usr/bin/textutil`, and a PDF through PDFKit in
  the host's own script (`scripts/pdf.js`, its path on standard input). A picture or another file that isn't text, and a locked PDF, are
  `not_allowed`. The text is masked like anything read from an app.
- **Write** is text, written atomically: a hidden `.sylo-write-…partial` file beside the target is written and flushed, then renamed onto
  it at the op's one commit point, so a write leaves the old file or the new one, never part of either. Without `replace`, a file there
  is `exists`, and the rename is macOS's `renamex_np` with `RENAME_EXCL`, so even a file made in between is never replaced. With it, only
  a regular file is replaced, keeping its permissions. Replacing a file outside the Sylo folder asks only once the work has read from outside
  (rule 26.7), and never in the Sylo folder.
- **Move** renames within one disk, never onto something there, never into itself. A move to another disk is refused: it would be a copy
  and a delete. **Make a folder** makes one, inside a folder that is there.
- **The Trash** is `-[NSFileManager trashItemAtURL:resultingItemURL:error:]`, where the person can put the item back. It asks only
  once the work has read from outside and never in the Sylo folder (a dynamic floor, rule 26.7); a folder the person set to Ask still asks. A yes covers that one call: no grant for the rest of a task covers a delete. A disk without a Trash
  fails, and nothing else is done instead. At most 20 an hour.
- **Nothing is deleted for good.** No op deletes, and the only removal in `files.rs` takes away the hidden file of a write that didn't go
  through; a test reads the module, the Mac's part and the executors for any other.
- **What takes no changes.** The inside of an app (any path with a segment ending in `.app`, this app included wherever it is installed)
  is never written, moved or trashed, and neither is the home folder, a folder the person chose, or one holding one: all are `not_allowed`.
- **Results.** A path is the host's id for a file (rule 13): it goes out whole, written from `~` as a JSON string, so a name with a quote
  or a line break stays one name and the model can name it back. What a file holds is read text, masked.

## Mail, Messages, Contacts and WhatsApp

The `mail_`, `messages_`, `contacts_find` and `whatsapp_` ops (the executors in `exec.rs`, `scripts/mail.js`, `scripts/messages.js`,
`scripts/contacts.js`, `hands/chats.rs`, `hands/whatsapp.rs`, and `hands/macos/chatdb.rs` and `hands/macos/whatsapp.rs`).

- **A send runs as the person's words asked** (`mail_send`, `messages_send`, `whatsapp_send`): nothing in what the work read holds it. The
  Ask, when the person's settings make one, shows who it goes to (the recipients, and an email's copies and subject) and the exact text, from the call's own arguments. What goes is
  built from those same arguments. Right before the send's commit point the person's Pause is read again: a pause since the yes sends nothing.
  At most 10 an hour in each app.
- **Mail** searches a mailbox over the last days by subject and sender (no message's text), reads one message by Mail's own number for it,
  saves a draft to Drafts in its own window, and sends. A draft or a send first checks that Mail has an account that can send. It needs
  Automation of Mail.
- **Messages** lists the chats by name and handle, shows one through an `sms:` link naming its handles (which the system opens in Messages
  and nowhere else, never through a command line; a chat with a business or a short code has none), and sends to one handle through
  iMessage, or text messages where the Mac has no iMessage, tried once. It needs Automation of Messages.
- **Messages history** (`messages_read`) reads Messages' own store, `~/Library/Messages/chat.db`, which needs Full Disk Access: the op is
  listed to your Sylo only while the host has it. The system's `sqlite3` runs with `-readonly -safe` on a `mode=ro` URI, one fixed query
  whose only inputs are numbers on its standard input; a chat is named by its row in the store, so Messages' own ids name nothing there.
  No chat opens, so nothing shows as read. A message's words come from its text, or out of its archived string (`attributedBody`) through
  a pure reader tested on every system. With Full Disk Access, `messages_chats` reads the store too, by those numbers.
- **Contacts** finds up to 10 people by name, with their numbers and email addresses, through the system's contact store. It needs
  Contacts, asked for the same way as Calendars.
- **WhatsApp** has no scripting, so it is driven through accessibility, in WhatsApp's own process. A chat opens by a phone number, through
  WhatsApp's own link, or by its exact title, through WhatsApp's search, and only when one chat has that title. Before a send's Ask the text
  is put in the chat's compose field and read back: only exactly the text lets the person be asked. After the yes the field is read again,
  Send is pressed, and the field must be empty within 3 seconds, or the call fails as one that may have gone. Each step waits for the
  single entry's yes and stops when the person uses the Mac. It needs Accessibility. WhatsApp's terms may not allow messages sent this way.
- **Results** are masked like anything read from an app: a one-time code in a text message comes out as `[code]`. The ids and times in a
  list are the host's own and go out whole.

## The Mac's own connection

A linked Mac holds a second connection to your Sylo beside the window's, made by the app itself and not by the page: calls and their
results travel on it, and nothing else (the client protocol's "Device hosts"). `hands/connection.rs` decides what it says and when,
`hands/driver.rs` runs it on one thread, and `hands/macos/socket.rs` is the socket.

- **Where it goes is fixed by the build,** never by the page, a file or a frame: `SYLO_EDGE_URL`, read when the app is compiled
  (`hands/edge.rs`). It takes `wss://` to staging's edge, or `ws://127.0.0.1` for an edge on this machine, and with it the environment
  a token must name. The dev build (identifier `im.sylo.desktop.dev`) takes the dev environment's edge, `edge.dev.sylo.im`, in staging's place,
  and no other build takes it. A production channel's build takes production's edge, `edge.sylo.im`, and nothing else, this machine's
  included, with `production` as the environment its tokens must name; no other build takes production's. Production's edge takes a
  device host only with its proof, and production's page has Computer use as staging's does, so such a build links as a staging one does.
- **Linking asks nothing, and only links to the account this Mac is signed in to.** The page hands over the signed-in session's edge token
  (`hands_token`) with this Mac's own device (the tag its keys were made under) and the account's chain of bundle heads. The app reads the
  token's claims itself and takes it only for this build's edge, valid now. For a Mac not linked yet it then opens that device from the vault
  the system keeps and links only when the chain is signed by the identity key the vault's root key makes, lists the device, and names the
  token's account (`hands/sign.rs`, `anchor`); any other token, a missing device or a chain that doesn't read is refused outright, with no
  sheet. The link makes the Mac's id and secret from the system's random numbers and pins the account: from then on only that account's tokens
  are taken. The Mac can't check who signed a token (the edge does, on connecting), which is why the account comes from the Mac's own device
  and never from the page. A page can make a vault and an account of its own, so the first account a Mac links to is also kept in the app's
  folder (`linked-account`, which an unlink leaves): a link to any other account is the person's yes in a native sheet, "Link this Mac to a
  different account?", with "Don't Link" as the default and the same limits as every loosening (one at a time, none for ten minutes after
  three declines). The record is kept per environment, in a file of its own renamed into place; a file that can't be read asks too. A Mac linked
  before the record existed keeps its link's account as the record the next time it starts or is handed a token.
- **It proves which device it runs on** (client protocol 1.121, rules 972 to 977; `hands/sign.rs`). With each token the page names the
  window's own device: the tag its keys were made under and the newest head it verified. The host takes neither on the page's word: it opens
  the device itself from its vault in an instance of the crypto core of its own, made for that use and ended right after, and checks the
  head is the linked account's, lists that device, and is no older than the last one named; anything else refuses the token too
  (`hands.device_refused`). For each connection whose `welcome` names an activation, it signs a host proof with the device's background key,
  with no prompt. A send or a delete then comes as a prepare: the host checks the action object is exactly the call's, shows its Ask, and on
  the yes the system's own check of the person follows (Touch ID or the Mac's password, "Sylo is trying to send this message"), after which
  the device's passcode key signs an approval of that object for one use. The prepared call is held in memory for two minutes, and its commit
  runs only when it names that approval with the same op, arguments, work and origin, once. A dev device (keys in the page) or a build with no
  keys signs nothing: such a host links on trust where the deployment allows it, local and staging, and is refused where it doesn't. The page itself can't
  have a host proof signed: its key calls (`keys_sign`, `keys_hold_sign`, `keys/sign_now`) refuse a message that reads as a host proof's
  signing input or as a signing input whose body can't be read, and its crypto calls refuse to prepare, finish or sign one
  (`keys/native_kinds.rs`, the one list of what only native code signs, and `page_may_call` in `native.rs`); only the host's own signer,
  which reaches the system's store directly, signs one.
- **What is kept:** `link.json` in the host's own folder, beside `policy.json` and never in it, readable by the person alone: the
  account pin, the id and the secret. A file that isn't exactly a link reads as no link. On a build signed by a team (Apple Development
  or Developer ID) the secret is in the login Keychain instead, and the file says so ([Keys](#keys)): such builds share one designated
  requirement, so each reads what the last kept with no prompt. An ad-hoc build has a signature of its own, which the Keychain would
  ask the login password for, so it keeps the secret in the file. Like the rest of the folder, the file goes where a backup or a migration
  takes it: a Mac set up from another's files comes up as the same host (on a team-signed build, once the Keychain came with it). No
  token is kept at all. A write of the link that a crash or a power cut stopped leaves a temporary file beside it (`.link.json.*.tmp`,
  `.link-device.*.tmp`), which can hold the secret: the next start removes them before it reads the link, and so does unlinking.
- **Unlinking** (`hands_unlink`, or signing out in the window) is immediate: your Sylo hears `host_leave`, the calls in flight stop, and
  the file goes (emptied, where it can't be removed). Linking again asks again and makes a new id and secret. A Mac your Sylo refuses
  (removed from another device) forgets its link the same way and stays away, but only once the refusal is confirmed: the first stops every
  call and run at once and keeps only the link, which is tried again after a minute, and a server that is merely restarting or not ready answers with a try-later close that never unlinks.
- **The socket** offers `sylo`, `sylo.host` and the token as a third subprotocol, and is used only if the edge answers `sylo.host`. It
  keeps no cookies, cache or credentials, and follows no redirect, so the token goes to the build's address and nowhere an answer
  points. It pings every 30 seconds, reconnects after 0.5 to 30 seconds, asks the page for a fresh token when the edge refuses one, and
  after each reconnect sends again every result of the last ten minutes, so no call runs twice. A network change (an address appearing or
  going away) and waking from sleep both skip the wait and try at once, and a session the server ended gets a fresh token from the page
  and a new connection with no setup step.
- **Sleep, wake and lock.** Before the Mac sleeps, every call is told to stop (one past its commit point finishes) and the socket closes,
  so your Sylo lists the Mac as offline at once; on waking it connects again. A locked screen is said as `locked`, a pause as `paused`.
  While a call runs, `caffeinate -i` keeps the Mac from falling asleep idle, and while the Mac is linked the app isn't put to rest in
  the background.
- **Keep awake while plugged in.** The person's own setting (Computer use, This Mac; `hands_set_keep_awake`), kept in
  `keep-awake.json` in the host's folder. Turning it on or off applies at once, as the person's own press with no native
  confirmation; unlinking turns it off. It holds one `caffeinate -s -w <the app>` only while it is on, the Mac is linked and hands
  aren't paused; the system honours `-s` only on AC power, so on battery the Mac sleeps as it always does, and the screen still locks.

**Which computer this is, and the Sylo extension** (client protocol rule 825; `hands/machine.rs`, `native_host.rs`, `browser_manifest.rs`).
The app asks for `hello` minor 84 and takes a welcome of any minor from 1 to 84, so an edge that is older answers at its own minor and
the Mac says what it said before. To an edge that speaks 84 it adds `machine` to `host_hello`: an id of 16 random bytes made the first
time anything asks for one, made by the app when it links and kept per account in `machine/<the account's bytes in hex>` in the host's own folder (mode 0600, in a folder of mode 0700), so
two people on one Mac carry unrelated ids. The Sylo extension in Chrome says the same id in its own admission, which lets Computers show
the Mac and its browsers as one computer. The extension reaches the id through Chrome's native messaging: Chrome starts this program
(`sylo-desktop`, with the extension's origin as its only argument, `native_host::called`) and the program, which reads (the app makes the ids), answers `{"v":1,"type":"machine","account":"..."}`
with `{"v":1,"machine":"..."}` (and two more questions, below), then ends without starting the app. Chrome starts a native
host only for an origin its manifest names, with no wildcard, and an unpacked extension has an id of its own, so while the Mac is
linked the app keeps `NativeMessagingHosts/im.sylo.machine.json` in Chrome's user data folder (at the start and every 15 seconds):
it names the program and the ids of the extensions found in the profiles' `Preferences` and `Secure Preferences` that are called "Sylo",
"Sylo Staging" or "Sylo Dev", ask for `debugger` and `nativeMessaging` (an unpacked one is found through its folder's `manifest.json`) **and
are on the pinned list** in `hands/browser_manifest.rs`: the id of the staging copy's folder on a maintainer's Mac (an unpacked extension's id
is derived from its folder, as the manifest has no `key`; `docs/ops/extension-release.md`, "The staging copy"), the Web Store item's id of the
release channel the app was built for (staging's own, `ibjjkpklpgadghnpbgffdbbhclipigfl`, for a staging and a developer's build; production's,
the public item `jlbpfmfleabadilfbkchjbcnpmpmikco`, for a production build, which never names staging's: `docs/ops/extension-release.md`), and
the ids in `SYLO_EXTENSION_IDS` (comma separated, 32 letters from `a` to
`p` each; for a development build in another folder). A test fails for an empty list, a wildcard or a repeat. An extension that is called "Sylo" under any other id is not named, however it looks. It reads nothing else of a
profile, names nothing when none is found (and then removes its manifest), and does nothing for a program that macOS runs translocated.
`SYLO_CHROME_DIR` names another Chrome user data folder, for a development or staging build tried beside the person's own browser. Shipping
the extension through the Web Store adds a permission warning: an update that adds `nativeMessaging` disables the extension for
existing users until they approve it, and their pairing stays but goes offline meanwhile. The id outlives an unlink and a link again, by
design: it names the computer for that account, not the host.

**The extension joins this Mac without typing** (client protocol rule 825; `hands/native_host.rs`, `hands/join.rs`, `hands_take_join` in `hands/commands.rs`).
Beside `machine`, the program answers two more questions, each with exactly its members, and `{"v":1,"error":"unavailable"}` for anything
else. `{"v":1,"type":"computer"}` is answered `{"v":1,"name":"<the Mac's name>"}`: the name from System Settings
(`SCDynamicStoreCopyComputerName`), read from the system at each ask, trimmed, 1 to 64 characters with no control character and no U+2028 or
U+2029, else `unavailable` (so does any system but macOS); it needs no account and no running app. `{"v":1,"type":"join","code":"K7MPQ9WX4J"}`
carries a pairing's code from the extension to the app: the code is the pairing code spec's 10 capitals, written with no hyphen, and its check
must hold (anything else is `unavailable` and writes nothing). The host answers `{"v":1,"app":"running"}` after writing the code to
`join/<16 hex digits>` in the host's own folder (the folder is mode 0700 and the file 0600, made whole and then linked into place, holding
`{"code":"…","at":<unix ms>}`; at most four wait), or `{"v":1,"app":"closed"}` and no file at all when the app is not running, so the extension
shows its other route. The app is running when `join/alive` was touched within 10 seconds: the page calls `hands_take_join` every few seconds,
and each call touches it first, and keeps in it the environment this build connects to (`staging`, `local`; nothing for a build that connects to none).
The browser names one host for the computer, whichever Sylo app wrote its manifest first, and each channel's app (`im.sylo.desktop`,
`im.sylo.desktop.staging`) has a `join` folder of its own, so the host looks for a running app in its own channel's folder and then in the other's.
From extension 0.1.5 the join also carries `"env":"<environment>"` (the one the extension pairs with, a word of lowercase letters): the host gives the
code to a running app that connects to that environment, or names none (an older build; any extension without `env` fits any app), and answers
`{"v":1,"app":"elsewhere"}` and writes nothing when apps run and none fits, which the popup says in words instead of showing a phone's QR. A wake
finds a running app of either channel the same way. An extension asked this way by an app that does not know `env` hears `unavailable` and asks as it did before. The call then reads and deletes the oldest file younger than 90 seconds (older files, and files that hold
anything but a code and a time, are deleted and never given), so a code is given once; it answers `{"supported":true,"ok":true,"code":"…"}`,
or `ok` with no `code` when none waits, and when it gives one it brings the window to the front by the same path the menu bar item's Open uses,
so the person sees the sheet the page opens. Only the page at the app's own address can call it (`allow-hands-take-join`, the one capability).
Why this is safe: the code is the pairing's secret, and the backend must not see it, so it travels only on this machine, from a program Chrome
starts for a listed extension to the person's own app. It lives under a minute, works once (the CPace handshake needs the extension too), sits
for at most 90 seconds in a file only the person's own account can read, is read once, and is never logged or put in an answer or an error: the
host prints nothing, and the app's log takes names fixed in the program. A process that could read that file could read the app's own storage as
well, which is outside the model. Taking a code approves nothing: the page opens the same sheet as for a scanned link's code, and the person
approves with their presence key, so what the grant allows (at most 7 days, no data, no key) is as it was.

Setup also asks whether the extension is in the person's Chrome, so it can say "Sylo is in your Chrome" without the person's word and wait for the extension's own ask: `hands_state` carries `chromeExtension` (`browser_manifest::extension_found`), a yes or no from the same read of the profiles' `Preferences` and `Secure Preferences` that names the extension to Chrome (so only an extension on the pinned list counts), kept for 3 seconds; an extension Chrome has turned off (`disable_reasons`, or `state` 0) does not count, though it is still named to Chrome. When one is found while the device is linked, the manifest is written at once (`named_at_once`) instead of at the next 15 second look. `chromeInstalled` says whether Google Chrome is on the computer, so setup can ask for Chrome first where it isn't: on a Mac its app is in Applications (the system's or the person's own); on a PC App Paths names a `chrome.exe` that is there (the program "Add to Chrome" starts), or one is in the stable channel's folder under Program Files or the person's local app data. Other channels and other browsers are not looked for. Nothing is written, kept or sent, and a Chrome that is not at its default folder (or `SYLO_CHROME_DIR`) reads no extension.

**Against an edge on this machine, with no window:** `live_against_a_local_edge` in `hands/macos/socket.rs` runs the whole connection
(link, `host_hello`, status, leave, and the refusal of a host that left). It is never run by CI, and its own comment says how to run it.

## A PC's own connection

A Windows PC links as a Mac does, from the same portable code (`hands/connection.rs`, `driver.rs`, `commands.rs`), with what is the system's in
`hands/windows/`: the host's folder, the `driver::System` and its events (`link.rs`), and the socket (`socket.rs`).

- **It links only when the person chooses it in setup,** as a Mac does: the page hands the host a token before it is linked only from setup's Set up,
  never at sign-in. The link's checks are the Mac's (`first_link`): the device the page names is opened from the vault the system keeps for it
  (the CNG store, `keys/cng.rs`), its chain must be signed by the identity key its root key makes, and a different account is the person's yes in
  the host's own dialog. The signer is the Mac's (`sign::DeviceSigner`) over the PC's keys: a host proof for each connection and each approval with
  the background key, with no prompt.
- **It says what it is:** `hello.client` is `sylo-windows/<version>+host-unpaced` and `caps` is `["windows_host"]`, never `data_plane` (Remote, which
  the plane carries, isn't on Windows); `host_hello.platform` is `windows`, its label the computer's name: the one the person typed under
  Settings, System, About ("Rename this PC"), which is the PC's DNS host name, in their letters and at its full length (`hands/windows/name.rs`),
  not `COMPUTERNAME`, its NetBIOS form in capitals cut to 15 characters. The host's connection, its hands and the Sylo extension's native host
  all read that one name, so the sheet that asks about this computer's Chrome compares like with like; where the system gives none it is
  `COMPUTERNAME`, else "PC". The name is content, as a Mac's is: it goes through the label's fences and is never logged.
- **It lists its own ops** (`exec::Executors::of`, [below](#computer-use-on-a-pc)) and none of a Mac's apps, so your Sylo never sees Notes or Mail
  offered by a PC. Its link brings no Sylo folder and no Remote, and writes neither's marker, so a build that turns them on makes them once at its start.
- **What is kept:** the host's folder is `%LOCALAPPDATA%\<identifier>\hands`, this person's alone (`home::private::folder`), never the roaming
  folder: the link and the computer's id name this PC, and a roaming profile would carry them to another. The link is `link.json` there, as on
  a Mac, and its secret is kept apart from it ([Keys](#keys)): sealed with DPAPI for this user in `link-secret` beside it, while `link.json`
  (version 2) says `"secretIn": "dpapi"` in the secret's place. A link an earlier build kept with its secret in the file is read, sealed, and
  written again without it at the next start. A sealed secret that can't be read back (the file missing, changed, not this user's alone, sealed
  for another host or build, or Windows no longer able to open it) is no link: nothing falls back to a secret in a file, the PC comes up not
  linked, and the person sets Computer use up again. An older build can't read a sealed link, so a PC whose app is rolled back links again.
  The Sylo extension's native host reads the same folder, and never the link.
- **The confirmation** is the home's task dialog (`home/commands/dialog.rs`), owned by the window: "Don't Allow" (or "Don't Link") the default, which
  Return answers, and the yes greyed for its first second. The picker chooses an Obsidian vault and no other folder yet; the Ask is the PC's own
  ([below](#computer-use-on-a-pc)).
- **The socket** is WinHTTP's own WebSocket, with the system's proxy settings, TLS and certificate store: it offers `sylo`, `sylo.host` and the
  token, is used only if the edge answers 101 with `sylo.host`, follows no redirect (a 3xx is a refusal), keeps no cookie and offers no Windows
  credentials to a login asked for. Plain `ws://` goes only to this machine's loopback address. Each attempt has a thread that opens and then
  receives (messages whole, text as text and binary by its size; past 128 KiB, not UTF-8, or parts of two kinds, it closes with 1009, 1007 or
  1002) and a thread that writes in order, the close last. The host's close is `WinHttpWebSocketClose`, which cancels the waiting receive and waits
  for the edge's answer up to WinHTTP's close timeout (10 seconds): WinHTTP's receive timeout doesn't reach a WebSocket's receive, so that close,
  which the connection makes of a socket that answers no ping, is what ends a dead one. WinHTTP's own keepalive runs at the ping's interval.
- **Sleep, wake, lock and the network.** Sleep and wake come from the power callback the home's agent hears too (`home::sleep`); a lock or
  unlock, or a switch of person, from a window that only takes messages (`WTSRegisterSessionNotification`); a change of the PC's addresses from IP
  Helper's callback (`hands/windows/network.rs`), loopback and link-local ones aside, told once a burst settles (a second). While a call runs the PC
  is kept from sleeping idle (`SetThreadExecutionState`), and "Keep awake while plugged in" holds a power request on mains power alone.
- **Where it goes** is the build's `SYLO_EDGE_URL`, as on a Mac: a release's Windows build is given its channel's edge, and a build with none links to nothing.
- **Where the person's Sylo lives on the PC** (the device host spec, rule 89) it goes to the runtime's door instead, never to the edge: the
  port and secret from `local.json` in the home's folder (found again before every attempt, as the person may choose the folder after linking),
  read only as the person's own private file, its DACL this user alone (`hands/local.rs`, `home::private::read_private`). As a program can listen
  beside workerd on Windows, the secret goes only to the runtime the agent started (`hands/windows/runtime.rs`): its number from `runtime.pid`,
  read the same way, its process held open for the attempt and taken only if it runs the runtime's program from the home's `runtime` folder (a
  developer's build: the program `SYLO_DEV_HOME_PROGRAM` names) and was made no later than a second after that file was last written, as a
  file's time is the clock's coarse tick; nothing is sent while the TCP table names anyone else listening at the door's address
  (`home::loopback::listening_alone`), and in WinHTTP's callback, before the request is written, `Sylo-Local` is added once the table names the
  runtime at the other end of that very connection, and on any other connection the request is stopped with nothing written (`socket.rs`,
  `Gate`). A check that fails, or a lookup that does, is an unreachable door: tried again later, never sent elsewhere. Everything after the
  socket opens is the shared driver's.

### Computer use on a PC

What the Windows hands carry out (`hands/windows/`: UI Automation, `SendInput`, `PrintWindow`, Windows' own text recognition), under the same
single entry, policy and Ask as a Mac's, with the person kept in charge as on a Mac.

- **The ops:** `status` (paused, and whether the screen is locked, which is the session locked or a secure desktop taking the input, as the
  lock screen stands on the person's own desktop: Windows asks no permission of the system's, so it says nothing of one, nor of
  folders), `look`, `click`, `type`, `key`, `scroll`, `open`, `menu` and `app_launch`, and the files ops: `files_list`, `files_find` and
  `files_read`, `files_read_bytes`, and `files_write`, `files_move`, `files_folder` and `files_trash` (below), and in the Obsidian vaults the person
  chose, `obsidian_vaults`, `obsidian_search`, `obsidian_read` and `obsidian_write`. Nothing of a Mac's own apps (Notes, Calendar, Mail, Messages,
  Contacts, WhatsApp), coding runs or installs: a call of one is `unsupported` before anyone is asked.
- **`look --ocr`** (`recognize`, over `hands/windows/capture.rs` and `ocr.rs`) adds the text in a picture of the window, read on the PC by Windows'
  own text recognition, in the same words, order, limits and masks as a Mac's, each line placed in the look's window points. The picture is of the
  window the look just read, where the look saw it both before its pixels are asked for and once they came, and is that window's own drawing
  (`PrintWindow`), held in memory alone and gone before the answer leaves: no file, and never a copy of the screen, so nothing of another window
  is in it, whether the window is in front or under others. None is taken while the screen is locked, nor of a window of Sylo's own, of a
  protected program or of one Sylo's input may not reach (an elevated one among them). Each password field the look listed is painted over, a few
  pixels past its edges, before the text is read; only those are, so a field past the look's limits, which it doesn't list, isn't, and a look
  with a password field it can't place takes no picture (`failed`). The language is the first of the person's languages Windows reads text in,
  else the first it reads at all. A window minimized by the time it is pictured, one that keeps itself out of captures or whose drawing comes
  back with nothing drawn, and a PC with no such language installed leave the look `done` with its elements and one line saying which; a drawing
  the system fails (a hung or closing window's) is `failed`, a stop answers as the stop (`cancelled`, `paused`, `budget`), and anything else is
  `failed`, as on a Mac. One picture and one recognition at a time, each within a time limit, and none of a window over 36 million pixels or
  16384 on a side; a stop ends either wait at once. A picture left running, or a recognition past its limit or stopped, is let go, never
  cancelled (a cancel would end the recognition's status at once while its work runs on), and keeps the next one `failed` until its work ends.
  One log line (`hands.picture`) says how each ended, in fixed words and numbers alone.
- **Files** reach the person's user folder and nothing else on the PC, and need neither the mouse nor the keyboard, so they run while the person
  works. The rules a path is judged by are text (`host-core/src/pc_paths.rs`: a path is `/C:/Users/ana/a.txt`; outside the user folder, a dot
  segment and `AppData` are protected), and the judging code takes them for a home that is a drive path (`paths.rs`), so the policy is the Mac's,
  unedited. What only the disk knows is read in a walk from the user folder, one name at a time (`host-core/src/pc_files.rs`, `place_of`): each
  place is opened by itself without following a link in its name, what is marked hidden or system and the folders Sylo keeps its own data or the
  person's Sylo in are never gone into, a link is followed only once where it leads has been judged, and the name the disk gives (its own case,
  the long name for `APPDAT~1`) is judged again. A list or a read then goes through a handle checked to be the very place that was judged, and
  a file a sync client keeps off the disk is listed and found but never opened for its bytes (`not_downloaded`). The sequences run over a small
  disk trait, so their tests run on every system against a disk held in memory (`testing::FakeDisk`); `hands/windows/files.rs` gives the Win32
  calls. Linking makes `Sylo` in the user folder where nothing is at that name, never while Sylo runs elevated: the next start that isn't makes it.
  `files_find` on the user folder looks in Desktop, Documents and Downloads where Windows says they are, as OneDrive's backup moves them.
  `files_write`, `files_move`, `files_folder` and `files_trash` change things only past the commit point, through handles on the judged places:
  a file is written beside its name and renamed into place, taking the place of a plain file only with `replace`; nothing else is made or moved
  onto a name the disk holds, in any case; nothing is added to an Obsidian vault (`in_a_vault`); and `files_trash` goes to the drive's Recycle
  Bin or nowhere (`no_recycle_bin`). The user folder, the Sylo folder, the person's Desktop, Documents, Downloads, Music, Pictures and Videos, a
  chosen folder and a folder holding one are never moved or trashed (`hands/exec.rs`, `never_moved_on_a_pc`), each compared name by name as NTFS
  compares names. `files_read_bytes` is judged by the same walk (`pc_files::bytes_of`) and is stricter than a Mac: a file with a second name
  (`hard_link`), `_netrc`, `.pst` and `.ost` never leave. The one handle held for a file's parts (`hands/upload_bytes.rs`) recalls nothing and
  keeps no program from saving the file, so its size and last-write time are checked at each part; while it is held, NTFS moves and bins no
  folder holding it. The Obsidian ops take a vault the person picked in the system's own folder picker (`hands/windows/picker.rs`) and walk it
  as `files_find` walks (`pc_vaults::notes`), never through a link or into a dot, hidden or system folder, nor opening a note kept off the
  disk; of its `.obsidian` they read Dataview's settings alone, for the guard against text a plugin would run, one name at a time and through
  no link (`pc_vaults::settings`).
- **No hands while Sylo runs elevated.** A Sylo started as administrator, or at High integrity, lists no op and runs none (`Native::no_hands`,
  `host_elevated`, read once at start); it still links and says how it stands. A call of one of its ops is refused `unsupported` with the detail
  `host_elevated`, so your Sylo can tell why and that waiting won't help; an op it never runs has no detail. Whatever Sylo's standing, no elevated
  window is ever driven.
- **The Ask** (`hands/windows/ask.rs`) is a window of its own, above every app, that never takes the front or the keyboard and that no capture of
  the screen shows. Its buttons are drawn, not controls, so nothing presses them through UI Automation or a message: a low-level mouse hook, there
  only while it shows, takes a press and release of the left button that both land on one part, with the Ask the window there and neither marked
  injected by the system, so no click Sylo's own input made, nor another program's, answers it. The yes takes such a click once it is armed and
  the Ask has been up a second. No key reaches it, and a screen reader can read it but not press it. A click's Ask shows the part of the window
  around where the click lands between its title and its details, with a ring on the spot in the system's highlight colour, cut from a picture of
  the window's own drawing taken as `look --ocr` takes one, held by the Ask until it goes and written nowhere. The part shows only while the Ask is
  kept out of captures (`hands.ask_capturable` in the log where it can't be), as it can hold what the screen doesn't show (the window may be under
  others); with no picture, for any reason, the Ask shows without one.
- **The overlay** (`overlay.rs`): from an op's first event to its end, a border in the system's accent colour around the window and a pill at its
  top saying Sylo is working there and that Ctrl+Alt+Win+. stops it. Every click goes through it, it never takes the front, and no capture shows it.
- **Take-over** (`monitor.rs`): while a call runs, and for ten seconds after the last, low-level mouse and keyboard hooks hear the session's input.
  An event the system marks injected (the host's own, or another program's) is passed over; any other is the person's, and input stops with
  `person_active` when they used either in the last 1.5 seconds, as the idle time also says when the hooks hear nothing. No key's character is read.
  Windows drops a low-level hook it timed out on without a word, so they are placed anew with each call, and whenever input reached the system
  that they never heard (`hands.monitor_replaced` in the log).
- **The stop chord** is Ctrl+Alt+Win+period, heard by the same hooks: it pauses everything, as the page's Stop does, and only a period the
  system didn't mark injected makes it (no `key` call can hold the Windows key either). That period reaches no app and not the shell, and a key
  bound to nothing goes down in its place, so letting go of the Windows key opens no Start menu. With no call run in the last ten seconds there
  are no hooks, and the page's Stop, which shows while your Sylo works, is the way: the tray's menu has no Pause.
- **Finding and opening an app** (`open`, `app_launch`; the device host spec's Windows entry, "Its apps", has the rules, `hands/windows/apps.rs` and
  `host-core/src/pc_apps.rs` the code). An app is found among those that run and those Windows lists: the Start menu's shortcuts (the person's and
  every user's), the programs registered under App Paths (both machine views and the person's), the packaged apps in the shell's Apps folder, and
  File Explorer, which Start lists as a shell folder. `System32` and the Windows folder are no source of their own, so `logoff` and its kind are no
  app. A name matches (`pc_apps::resolve`) the app that runs by its program's file name, description or listed name; else the program Start shows
  under that name; else the listed program whose file name it is. The first step that finds anything decides, and two programs found are none: `app_missing`.
  A listed target is no app when it is no `.exe` file, an installer's advertised shortcut, an uninstaller, off the fixed drives, in the user folder
  outside `AppData`, in `AppData\Local\Temp` or in Sylo's own folders; and a shortcut whose arguments make the app (`cmd`, `powershell`, `msiexec`,
  `explorer`, `rundll32`, a script host and the like) names none. A packaged app drawn in `applicationframehost`'s frame (Calculator) is known to
  the policy as that frame and is `protected_app` as the frame is; one that draws its own windows (Windows Terminal) is its own app, opened and driven.
  A program starts as the person (`CreateProcessW`) by its full path with no argument and no handle of the host's, in the environment Windows builds
  for the person's sign-in, never elevated; a packaged app starts by the system's own activation of it. The order is `launched`: the name found
  again as the call was decided; a window of the app already showing is brought and nothing starts; an app found only because it runs, and not listed, is
  `failed`; the program's manifest read as data, where one that asks to run as administrator is `protected_app` with the detail `elevated` and nothing
  started (so is a start the system refuses to make without raising it); the call's commit point and the one before an event; the start; up to ten seconds
  for a window, stopping at once on a stop; and the bring. Up to the start a refusal started nothing. After it, an app with no window but still running
  or ended with exit code 0 (it handed over to itself running, or keeps to the notification area) is done and nothing is brought; any other end,
  or a window that can't be brought, is `failed`. The catalogue is read at most once a minute, and again, once, when a name finds nothing in one
  older than five seconds, so an app installed a moment ago is found.
- **Bringing an app to the front** (`open`, `app_launch`) takes the front from the person's window and may tap a key, so it waits on the same
  commit point as each event: not while they used the mouse or keyboard in the last 1.5 seconds, not while the screen is locked, and never for
  a window input may not reach. A running app's window that input may not reach (`elevated`, `higher`, `unreadable`) is refused `protected_app` with
  that detail and nothing is started. After a start, a bring that is refused fails with its code (`person_active`, `locked`, `protected_app`), as the
  app has started (`Native::launch`; a PC has no `open_app`). The desktop (`Progman`, `WorkerW`) is no app's window, so no op targets or brings it.

## Sylo in Chrome on a PC

The extension's native messaging host is the app's own program on a PC, as on a Mac (`hands/native_host.rs`, `hands/browser_manifest.rs`):
Chrome starts it for the Sylo extension, it answers on its standard input and output, and ends, with no window.

- **Which Chrome.** Google Chrome's stable channel, installed for the machine or for the person (`chrome_installed`): the program App Paths
  names (`HKCU`, then `HKLM`), which is the one "Add to Chrome" starts, else a `chrome.exe` in `Google\Chrome\Application` under Program Files
  or the person's local application data. Beta, Dev, Canary and other browsers are not looked for, and their profiles are not read.
- **How Chrome finds the host.** Not by a folder: by the default value of `HKCU\Software\Google\Chrome\NativeMessagingHosts\im.sylo.machine`,
  which holds the manifest's path. The manifest is where a Mac's is, in `NativeMessagingHosts` of Chrome's user data folder, and names the
  app's own program and the pinned extensions found in the profiles. While the PC is linked the app looks at start, every 15 seconds, and at
  once when an extension first turns up: it writes the manifest when its bytes differ and sets the value only when it names another path
  (compared as Windows compares paths). Nothing is written for the machine, and nothing asks for an administrator.
- **Two Sylo apps on one PC** share the one manifest and the one value. An app leaves another Sylo app's manifest alone while that program
  is there, whether or not it finds an extension of its own, and takes the name only from a program that is gone; the developer's build takes
  it from a channel's. The host serves the running app of either channel.
- **The wake.** With the app closed, the extension's `wake` starts the host's own program again with `--login` (`windows::open_at_login_hidden`,
  `apps::start_own`): by its own path and never one from the message, as the person, never elevated, with the person's environment and no
  handle of the host's, at most once in 30 seconds. The app comes up in the notification area with its window closed, and a launch that
  finds it running ends and shows nothing. A PC whose app never ran has no host folder; the host makes none (the folder's access list is the
  app's to set) and answers `unavailable`.
- **`SYLO_CHROME_DIR`** moves where the manifest goes and which profiles are read, but Chrome has one value for the person whatever user
  data folder it was started with: the last app to look holds it for every Chrome of that person.
- **A managed PC** may turn per-user hosts off or list the hosts it allows by Chrome's policies. The extension then hears that there is no
  host and shows its code to type, as with no app; nothing is written for the machine to get around it.
- **Uninstall.** `--unregister` removes the manifest when it names this program, and the value once the manifest it names is gone; another
  Sylo app's manifest and its value stay. The setup's own hooks delete nothing of Chrome's.

## The Chrome extension, kept current for a Chrome that loads it from a folder

Chrome updates the copy it installs from the Web Store itself and never touches that route here. A Chrome that has the extension **loaded
unpacked** (Developer mode, Load unpacked) reads the files from where they are and updates nothing, so on a Mac the app keeps one such
folder current (`hands/extension_folder.rs`), as Sylo 3 did for `own-browser/extension`:

- **The folder is `<the app's data folder>/chrome-extension`** (`~/Library/Application Support/im.sylo.desktop/chrome-extension`, `.staging` for
  the staging app): stable, inside the data the app already owns, and removed with it by `--remove-local-data`. It is made at every start of the
  app (a new app is what carries a new extension), and the setup page names it once, only on the by-hand route (`hands_state`'s
  `extensionFolder`, in `~` form, present once the folder is there).
- **The extension is in the app.** `tools/ci/rust.sh desktop bundle` copies `apps/extension/dist/app` into `Contents/Resources/chrome-extension`
  when it exists (sealed by the app's signature like the rest), built for the channel's environment:
  `node apps/extension/build.mjs --env staging --api <the backend> --wasm apps/app/dist/web/sylo_crypto.wasm --self-reload --out apps/extension/dist/app`.
  Only a `--self-reload` build is carried: the worker reloads when its `build.json` changes, and one without it would never update.
- **A newer version, or another build of the same, replaces the folder whole and never an older one.** The copy is written beside the folder
  (`.chrome-extension.new.*`), then exchanged with it in one step (`renamex_np` with `RENAME_SWAP`, `hands/macos/trash.rs`; elsewhere the old
  folder is moved aside and the new one moved in), then the old one is removed, so Chrome never reads a half-written folder. A crash leaves only
  those two names, cleared at the next start. A file missing from the folder makes it again. A folder of that name the app did not make (it has a manifest but not the app's key) is left as it is, and logged (`hands.extension_folder_foreign`). The manifest gets a fixed `key`, so the extension has
  one id (`mlobjimopleodeckhchchpnmgekgkpgi`) wherever the folder is, which the native host's manifest names (`hands/browser_manifest.rs`); the
  private half of the key was thrown away, and nothing is signed with it.
- **The running extension is told by the file it already watches.** The new folder carries a new `build.json`; the worker looks at it every
  minute (`apps/extension/src/self-reload.ts`) and calls `chrome.runtime.reload()` when its id is not its own, once Sylo is not working in a tab,
  and at the latest ten minutes after it first found a new build. The app sends it nothing and never waits on it. What the pairing keeps
  (`chrome.storage.local`) survives a reload.
- **The Web Store copy is left alone:** the app never reads or writes a store copy's files, and an extension with an update address in its
  manifest never reloads from this file (`isUnpacked`).

## What it doesn't do yet

- **Stop and Activity… in the menu bar item.** Stop (cancel the call in flight without pausing) and the activity panel come with the app's
  activity panel; Pause stops everything meanwhile.
- **Run in the background on Linux.** No tray is made there (it would need an app indicator library at run time) and there are no hands to
  keep running for, so closing the window quits and open at login isn't offered. A second launch shows the window of the one running
  ([One instance](#one-instance)).
- **The rest of computer use on Windows.** A PC runs its own ops ([Computer use on a PC](#computer-use-on-a-pc)); the picker for a folder that
  is no Obsidian vault comes later. A PC that hosts your Sylo reaches its runtime's door
  ([A PC's own connection](#a-pcs-own-connection)), not yet tried on a real PC hosting one.
- **Live view of a cloud browser on Linux.** WebKitGTK as Ubuntu ships it has no `RTCPeerConnection`, so the window says it can't show the live view
  (watch on a phone or at sylo.im). Windows and the Mac are fine. See [`docs/architecture/windows-linux-hands.md`](../../docs/architecture/windows-linux-hands.md).
- **Name a note or an event in its Ask.** The Ask of a delete shows the id the call gave, not yet the title it stands for.
- **Browser tabs.** Their ops are answered `unsupported` until their code lands.
- **Sign in, until staging lists the window.** The backend answers only the origins `APP_ORIGINS` lists, and it takes the window's,
  `tauri://localhost` on macOS and Linux and `https://tauri.localhost` on Windows (`DESKTOP_ORIGINS` in `apps/api/src/cors.ts`); staging's
  variable lists them once set as [`docs/ops/cloudflare.md`](../../docs/ops/cloudflare.md) says. The edge, which the chat connects to,
  doesn't check origins. The phone check is left out in the window: Google's reCAPTCHA can't run at `tauri://localhost` (tried on staging's
  build: the step answers "We couldn't confirm you're a person"), so the window, like the phones, signs up with the email code alone.
- **Sign the other systems' installers.** Windows' setup and executable wait on Trusted Signing (Windows shows "Unknown publisher" and
  SmartScreen's "Windows protected your PC" on a downloaded setup; the in-app update isn't affected, as the app fetches it itself and checks
  the updater's signature, and checks the setup's publisher only once a build carries `SYLO_WIN_PUBLISHER`), and the Linux files on a GPG
  key; there's no `compression`. All three update themselves on staging ([Releases and updates](#releases-and-updates)), the Mac's signed and
  notarized; none is on production until the desktop sign-up has a proof that the app is genuine (the phone check can't run in the window),
  and a production build updates only once production's update key is in `src/updates/channel.rs`.

## The crypto core

The app links the crypto core natively, as the phones do: `crypto/native`'s `Instance` (and through it the dispatcher, `crypto/wasm`, and the
core, `crypto/core`) is a path dependency in `src-tauri/Cargo.toml`. It's the phones' code unchanged: the WebAssembly module's calls and
tapes, objects held behind handles, randomness from the system, and the same refusals of every call that would move key material to the
window's page (`REFUSED`: a dev device's file, a service key's and the key-release Worker's secrets). No feature is on, so neither the
vector runner nor the test-only inputs are in any build of the app; `tools/ci/rust.sh desktop build` checks Cargo's features say so for
every target. The core's crates keep their own workspace's overflow checks in the app's release profile.

`src/crypto_core_tests.rs` runs it in the app's own build: the ABI and release build, keys from the system's randomness, each refusal by
name, and an ended instance. Its own tests and the shared vectors run in `crypto/`'s workspace (`pnpm check:rust`). The refusals' words name
no platform: a phone and the window get the same.

**How the window reaches it** (`src/native.rs`). `@sylo/crypto`'s surface is synchronous, as the WebAssembly instance in a browser is, and
Tauri's commands are not: the page awaits every `invoke`. So the window calls the native instance through a synchronous request to a URI
scheme the app registers, `sylo://localhost/` (`https://sylo.localhost/` on Windows): an `XMLHttpRequest` opened with `async` false, the
tape as its body, and the status and the output tape (in base64url, as a synchronous request takes back only text) as its answer. Tauri hands
each request to an asynchronous scheme handler, which answers it on a worker thread, so the page waits on its call and the app's own thread
never does. One instance is made per `SyloCrypto` the page holds (`crypto/make`, `crypto/call/<n>`, `crypto/import/<n>/<pick>`, `crypto/end/<n>`; 256 at most), and a
page that loads again ends every one the last page made. A card's send, which `@sylo/crypto` already awaits, is a command
(`crypto_card_pay`).

Importing another password manager's export (crypto objects spec, rule 194) follows the phone's rule that no password sits in the page's
JavaScript. `crypto_import_pick` shows the system's own chooser over the window (a sheet on a Mac; on Windows a dialog the window owns,
which keeps the file off the system's recent list), and the app keeps the path of what the person picks, answering the page with a number
(at most four held, all dropped when the page loads again). The page then asks its instance
to import that pick (`crypto/import/<instance>/<pick>`), and the crypto core reads the file itself: the page never names a path, and only
sealed records and counts come back. The file is the person's own and stays where it is; `crypto_import_erase` deletes it only when they
ask. On either system a choice made in the chooser's first second counts as none, as a key on its way when the page raised it could have
made it. Linux has no chooser yet, and the Vault says so.

The scheme answers the window `main` alone, a `POST` alone, from the app's own origin alone (`tauri://localhost`, or
`https://tauri.localhost` on Windows), before anything runs, so a frame of another origin (the phone check's reCAPTCHA) reaches nothing; it
echoes the origin to the app's page alone, and refuses a body past 4 MiB and 64 KiB (the largest call the page sends, a Hub index's check).
Nothing it handles is logged.

That this works was proven on each system's web view before the code was built on it, with each system's own scheme handler answering
from another thread as Tauri's does: WKWebView on macOS 26 and WebKitGTK 2.50 and 2.52 (Ubuntu 22.04 and 24.04): bodies of 0 bytes to
1 MiB intact, a two-second answer the page waited on while the app's main loop kept running, 500 calls in a row, and the page's origin on
every request. WebView2 answers a custom scheme from the browser process through `WebResourceRequested`, with the app's thread free, so a
synchronous request there blocks only the page; the release checks confirm it on Windows ([`docs/ops/desktop-release.md`](../../docs/ops/desktop-release.md)).

## Keys

This computer's keys for the crypto core (`src/keys/`), what a phone's key module does: P-256 keys made and kept by the system, by alias,
whose private halves never leave it, and small blobs kept on this computer only. The page passes aliases, messages, prompts and public points
and gets back public keys, DER signatures and x-coordinates; no answer holds a private key and nothing exports one (a test runs every call
and finds no key's bytes in any answer). A background key signs with no prompt; a presence key signs only after a fresh check of the person,
whose words the page supplies, as on a phone; one check may cover an approval's two signatures for ten seconds (a hold); a vault key only
answers ECDH. A key's purpose is kept with it, so a presence key never signs without its check and a vault key never signs.

| System | Where the keys are | The check | Blobs | Its device |
|---|---|---|---|---|
| macOS, with a provisioning profile | The Secure Enclave, in the data-protection Keychain under the build's own access group, this Mac only | Touch ID (a biometric key, bound to the current fingerprints) or the Mac's password (a passcode key): the system's own sheet, through an `LAContext` whose reason is the page's prompt; the passcode key's check is of the presence class `passkey`, so a Mac with no fingerprint enrolled still answers the Vault (saved logins, `signin_answers`) with its password, and never a card or a lease | Generic-password items, this Mac only, never synchronized | As a phone's |
| macOS without a Secure Enclave | Software keys in the same Keychain | The Mac's password | As above | Marked `soft` |
| macOS without the profile (ad hoc, Apple Development, CI) | Software keys in 0600 files in the app's folder | Touch ID or the password, the system's sheet | Files | Marked `dev`, which production refuses |
| Windows | The TPM (CNG's Microsoft Platform Crypto Provider), named `Sylo/<identifier>/<alias>`, never exportable | Windows Hello (face, fingerprint or PIN) over the window, through `UserConsentVerifier`; every presence key is a passcode key, none made until Hello is set up | DPAPI, this user, in files in the local (never roaming) data folder | As a phone's, its approvals passcode ones |
| Windows without a TPM | The Microsoft Software Key Storage Provider, non-exportable, DPAPI at rest | Windows Hello | As above | Marked `soft` |
| Linux | Software keys in 0600 files, in a 0700 folder under `$XDG_DATA_HOME/<identifier>/keys/` | The account's password, in Sylo's own GTK dialog, checked by PAM (`login`), three tries | Files | Marked `soft` |

The vault key on Windows answers ECDH through the raw-secret KDF; where a TPM refuses it, the vault key alone is made in the software
provider (tried when it is made), and the signing keys stay in the TPM.

**The limits, said plainly.** On Linux, Sylo's keys are kept by the person's Linux account, not a security chip: any program they run could
copy them. On Windows, any program running as the person could use the TPM's keys (never copy them), since the key itself doesn't ask for
Hello. The marker in a device's bundle entry (crypto objects spec, rules 244 and 245) tells the person's other devices which is which.

A build without the provisioning profile can't keep items in the data-protection Keychain at all, so the app looks once at launch and takes
the software path. A channel's Developer ID build carries its channel's profile (`src-tauri/macos/profiles/<identifier>.provisionprofile`, embedded by
`tools/ci/rust.sh desktop bundle`) and signs with `Sylo.<channel>.entitlements`, which adds the Keychain group. An owner's build (`pnpm dev:desktop`) does the
same, signed with an Apple Development identity, when this Mac keeps a development profile for the build's identifier (`SYLO_MAC_OWNER_PROFILE`, else
`~/.config/sylo-app/mac-signing/Sylo_Desktop_Dev.provisionprofile`; it names the Mac, so it is never committed) and signs with `Sylo.owner.entitlements`; its
device is then not marked `dev`. Every other build signs with `Sylo.entitlements` alone and carries no profile. Staging's and production's profiles are both committed, each for its own identifier alone; were one missing, `desktop bundle` would refuse to
sign that channel's build with the Developer ID ([`docs/ops/desktop-release.md`](../../docs/ops/desktop-release.md#the-macs-provisioning-profiles)). A Mac whose device kept its keys in files reads them as a fallback and moves to Secure Enclave keys once (`keys/moving.rs`). The
Secure Enclave, TPM, Hello and PAM paths have on-device tests, `#[ignore]`d in CI; the release's manual checks run them.

**The device host's link secret** goes into the login Keychain on a build signed by a team (whose builds share one designated requirement,
so each reads what the last kept, with no prompt); `link.json` then says so instead of holding it, and an older file moves its secret there
when read. An ad-hoc build keeps it in the file, as before. `--remove-local-data` removes the system's keys too: the Keychain's items, the
TPM's and the software provider's keys.

On a PC it is sealed with DPAPI for the user Sylo runs as (`CryptProtectData`, which never shows anything, and never for the whole machine),
bound to its use, the build's identifier and the host's id, so a blob sealed for another host, by another channel's build or for another
purpose doesn't open (`hands/sealed.rs`, `hands/windows/secret.rs`). It is kept in `link-secret` in the host's folder: one small file that
names its host, made with this user as its owner and only entry and nothing inherited, written whole and opened again before it counts as
kept, and read only as that (a regular file, no reparse point, owned by this user, its DACL this user alone, checked on the handle it is read
through). It is not in the TPM, whose keys never leave it, because the host sends this secret; and not in Credential Manager, which every
program of the person's can list and which can roam. The seal makes the file useless to another account on the PC, to the disk read from
outside Windows and to a copy of the folder (a backup, a profile moved to another PC); it does not stop a program running as the person, as
the Keychain does not stop another build of the same team. When the seal can't be made the link is still kept, with its secret in the file
as before, the log says `hands.link_secret_plain` (nothing else), and every start tries the seal again. `--remove-local-data` removes the
file with the folder; nothing of it is kept elsewhere.

## The store of the chats

The person's chats with people keep what they keep on this computer as a phone does (chats spec, rule 54.1): envelopes the page has already
sealed under the device's chats scope (`vault`), the shelf's owner word, and the word that a wipe the app refused is still owed (the key `wipe`,
which goes with the rest at that wipe). The app adds a store for them (`src/chats/shelf.rs`), in `chats/`
of its local data folder: `~/Library/Application Support/<identifier>/chats` on a Mac, `%LOCALAPPDATA%\<identifier>\chats` on Windows (never
the roaming part), `$XDG_DATA_HOME/<identifier>/chats` on Linux. Folders and files go through `home::private` (0700 and 0600, or a DACL of this
user alone), each value is written whole and renamed into place, and a value is read only as this user's own private file, never through a
link. On a Mac the folder carries Time Machine's own exclusion (`NSURLIsExcludedFromBackupKey`, set through Core Foundation before any value
goes in, and a value is never kept there unmarked). Other backup tools aren't told. A wipe renames the shelf's folder away and then removes it;
what a crash or a refused removal left is removed at the run's first `shelf/open`, which the page asks before anything else, so sealed bytes a
wipe renamed away don't wait for the next value kept. Nothing here seals, opens or logs anything, and the folder is made by the first value
kept, never by a read or an open.

The page reaches it through the scheme alone, with the same rule as every other route: `shelf/open/<shelf>`, `shelf/get/<shelf>/<key>`,
`shelf/set/<shelf>/<key>`, `shelf/remove/<shelf>/<key>` and `shelf/clear/<shelf>`. The one shelf is `sylo-chats`, and a key is one or two parts
of lower-case letters, digits and `-`, kept as the file `v.<key>` with `.` for `:`. A request with any other name is no route, so no request
names a file. `src/chats/tests.rs` checks that only `native.rs` and `main.rs` name the module or its routes: nothing in `hands`, `home`,
`notify` or the error reports does. The device host's own tests name the folder for every channel: rule 23 protects it from every files op,
and both sandbox profiles of rule 104 refuse it to every program (`host-core`'s `own_config::chats_stores`). `--remove-local-data` takes it
with the rest of the local data folder. Chats are on in the window only in a local build that asks for them
([Chats with people in the window](#chats-with-people-in-the-window)).

## Tests, and where the releases run them

`tools/ci/rust.sh desktop build` runs the workspace's tests on the machine that builds each release, and `desktop lint` runs the crates' unit
tests for a pull request and in `scripts/prepush.sh`. The Mac and Windows release runners are background services of a standard account: nobody
is signed in. A test that passes at a desk can fail there, and then no release is published, so a test is written for both:

- **No desktop session.** On a Mac the process is outside the window server's session: there is no clipboard service
  (`com.apple.pasteboard.1` is unknown to it), no Dock, no window. On Windows it is in session 0: no desktop, no toast, and COM refuses to
  activate a local server (`0x80070005`). The Keychain and anything that asks the person are out of reach on both.
- **A test that needs what a runner lacks skips, and says so.** It prints `SKIPPED <what>: <why>` and proves nothing; it never passes as if
  it had run. Skip on the exact condition and the exact answer (that service, that code, session 0), so any other failure still fails, and
  skip the one probe that needs the desktop, not the test around it. What the skipped part held must still be held some other way: a direct
  call that needs no desktop, or the test's other probes. `host-core/src/code/carried/isolate_mac_tests.rs` (`reach`) and
  `src/notify/windows/activator.rs` (`com_reaches_the_class_this_process_registered`) are the pattern. A test only a person at the machine can
  run is `#[ignore = "<why>"]` instead.
- **The temporary folder may be anywhere:** on another drive than the home folder, behind a link, or, on Windows, written in the short form
  (`C:\Users\LONGNA~1\...`). Make test folders with the crates' `TempDir`, and compare a path the code gives back with the canonical form of
  the path the test made, never with the text it was made from.
- **A wall-clock bound runs in the timed step.** A test that asserts something happened within a tight time on the real clock (a file event
  told within 30 ms, a lookup in 25 ms) misses its bound beside two thousand tests in parallel on a loaded runner. Give its name the prefix
  `timed_` (`fn timed_the_median_append_is_told_within_30_ms`), and nothing else: `rust.sh` leaves those names out of the suite and then runs
  exactly them, one at a time, and fails if one fails or if none ran. Keep the bound as measured; don't widen it, and don't return early
  where it can't be held, which would pass without measuring. A bound with seconds to spare, or a test that only checks a wait ended, stays in
  the suite.

To run both as the releases do, from `src-tauri/`: `cargo test --release -- --skip ::timed_` for the suite, then
`cargo test --release -- --test-threads=1 ::timed_` for the timed tests; or `tools/ci/rust.sh desktop lint` from the repository's root, which
runs rustfmt, Clippy and both steps over the unit tests.

## The workspace and its gates

`src-tauri/` is a Cargo workspace of its own, apart from `crypto/`'s, so Tauri's crates and the exceptions they need stay out of the crypto
core's graph and policy. Its members are the app, `host-core` and `code-host`, all among its default members, so `cargo test` and Clippy
run over each. Its crates are held to the same gates as the core's, which `tools/ci/rust.sh desktop` runs (CI's rust job runs it on every change
here) before anything is fetched or built:

- **The allowlist and release age:** every crate in `src-tauri/Cargo.lock`, direct or not, is under `"cargoDesktop"` in
  `tools/deps.allowlist.json`, saying what it is, where it's built and what uses it, and is at least 7 days old (`deps-check.ts cargo
  apps/desktop/src-tauri`). The only path crates outside the workspace it may build are the crypto core's three, each from its own folder
  (`DESKTOP_WORKSPACE.linked` in `tools/src/deps-check.ts`); `crypto/`'s gates check those. A crate on the core's `"cargo"` list isn't on this one, and the reverse. An advisory fix younger than that
  comes in only by an exact `name@version` under `"cargoDesktopReleaseAgeExclude"`, checked against this workspace's `Cargo.lock` alone;
  the core's `"cargoReleaseAgeExclude"` doesn't apply here.
- **cargo-deny,** under `src-tauri/deny.toml`: crypto/'s policy, with what Tauri needs added there alone, each with its reason. It reads the
  targets the app is built for: Apple Silicon and Intel Macs, and Windows (MSVC) and Linux (GNU) on x86_64 and ARM64.
- **cargo-vet,** under `src-tauri/supply-chain/`: the same five audit sets the core imports, `safe-to-deploy` for everything the app builds
  from, and an exemption for each crate no imported audit covers yet. As for the core, the exemptions are cleared before real user data.
- **The reviewed proc macros** (`DESKTOP_PROC_MACROS` in `tools/ci/rust.sh`), the toolchain (`src-tauri/rust-toolchain.toml`, the same
  release as crypto/'s), and the refusals of Cargo config, patches and environment that would change what the gates see.

A pass writes `src-tauri/target/gates.sha256`, the sha256 of every file the gates read, with the sources of the crypto core's crates the app
links (`rust_checks.py linked`: their manifests and `src/`, `crypto/Cargo.toml` and `crypto/rustfmt.toml`), and `tools/ci/rust.sh desktop
build` refuses unless those files are still what passed, so nothing builds from crates the gates haven't seen, and a change under `crypto/`
runs the desktop's gates again. CI builds the app again for such a change too, on all three systems. Run cargo-vet or cargo-deny at the versions CI pins
with `tools/ci/rust.sh desktop vet …` or `tools/ci/rust.sh desktop deny check`.

## Adding or bumping a crate

As `crypto/README.md` says for the core, in `src-tauri/` instead:

1. Change `src-tauri/Cargo.toml` (exact pins, features stated) and let cargo update `Cargo.lock`; a version younger than 7 days needs an
   older one (`cargo update -p <crate> --precise <version>`).
2. Add each crate new to `Cargo.lock` under `"cargoDesktop"` in `tools/deps.allowlist.json`, with what it is and why it's here.
3. Run `tools/ci/rust.sh desktop`. A new build script, proc macro, duplicate version or flagged file in a build-time crate fails it until
   `deny.toml` or `DESKTOP_PROC_MACROS` lists it with its reason; a new crate fails cargo-vet until an imported audit covers it, or until
   `tools/ci/rust.sh desktop vet regenerate exemptions` adds its exemption for review.

## What Tauri's features leave out

`tauri` is taken without its default features, with `wry` (the web view), `x11` (Linux windows under X11 as well as Wayland),
`common-controls-v6` (Windows' current controls), `custom-protocol` (serving the web build compiled into the program, where a dev build
would load a dev server's address), `tray-icon` (the menu bar item on macOS, the tray icon on Windows) and `unstable` (a window holding more
than one web view, which the built-in browser's tabs are: `src-tauri/src/browser.rs`; it brings no crate, only Tauri's multi-webview API) on. `tray-icon` is compiled on every
system, but no tray is made on Linux, so the app indicator library it would open there is never loaded. Tauri's tray commands
are compiled in too, and no capability grants the page any of them. Left out: `compression`, which brotli-compresses the bundled web build
into the binary; `dynamic-acl`, which reads permission files at run time instead of compiling them in; and `dbus`, which brings libdbus to
Linux for little the app uses. On Windows those controls need the application manifest that names Common Controls 6
(`src-tauri/windows/app.manifest`). `build.rs` has the linker embed it in every program the package makes, the library's test harness
included, which builds a Tauri app for the update tests and otherwise doesn't start (`STATUS_ENTRYPOINT_NOT_FOUND`). Tauri's own resource then
carries no manifest, so no program has two.

`tauri-plugin-updater` is registered on every system whose build has a channel with its key, and no capability grants the page its
commands: the app asks its own feed (`src/updates/`). It's taken without its default features, with `rustls-tls` alone on: reqwest, which Tauri already locks, gets
rustls with ring as its TLS, and checks certificates with each system's own verifier (Security.framework on macOS, CryptoAPI on Windows,
the distribution's roots on Linux), so no root store is compiled in. Left out: `zip`, which unpacks Windows' zipped installers and Linux's
tarred AppImages (the feed serves the installers themselves; macOS's `Sylo.app.tar.gz` unpacks with `tar` and `flate2`, which the plugin
always takes there, and which the app takes too, at the same versions and features, to unpack a download privately for its signature check), and `system-proxy`, which reads the system's proxy settings. Its page script is compiled in only with
`app.withGlobalTauri`, which `tauri.conf.json` leaves off. On macOS, when the app sits where the person can't write, the plugin swaps in the
new app through an AppleScript run with administrator privileges (`osakit`), which asks for an administrator's password.

The keys ([Keys](#keys)) take only crates the lockfile already held, so it gains none: on Windows the `windows` crate (0.62.2, Tauri's)
with `Security_Credentials_UI`, `Win32_Foundation`, `Win32_Security_Cryptography` and `Win32_System_WinRT` (CNG, DPAPI and Windows Hello's
interop) and `windows-future` to wait on Hello's answer; on Linux `gtk` (0.18.2, Tauri's) for the password dialog and `libc` to load PAM at
run time; and `zeroize` (the crypto core's pin) everywhere.

`serde` and `serde_json` are taken with `std` (and `serde`'s `derive`) alone: the device host reads its settings and activity log with
`serde_json`, by hand and strictly. `icu_normalizer` and `icu_properties` are taken with `compiled_data` alone, the Unicode data compiled in
that url's `idna` already ships at the same versions, so `Cargo.lock` gains no crate: before the device host looks for sensitive words in a
label, it normalizes the label to NFKC and removes the code points that show nothing (Default_Ignorable_Code_Point).

`hayro-interpret` (exactly 0.8.0, with `embed-fonts` and `embed-cmaps`, no logging) is the PDF engine the device host reads a file through before it
hands it to the person's phone or browser (`host-core/src/code/carried/engine.rs`; the device-host spec, rule 116, item 3). The check used to read a PDF
as bytes, and a viewer reads it as an engine, so each round found one more place where the two disagreed; it now asks the engine what a page draws, glyph
by glyph, and a file is handed out as itself only when every glyph had a Unicode and no secret stands in any reading of them. It is pure Rust, MIT or
Apache-2.0, 24 new crates in the lock (the `hayro-*` crates, `kurbo`, `skrifa` and `read-fonts` for fonts and geometry, `moxcms` for colour, `zune-jpeg`
and `brotli` for what a PDF may hold, and their small helpers), all on the allowlist and in `supply-chain/config.toml` as exemptions like every other, and
it adds about 4 MB to the host (its standard fonts and the 61 predefined CMaps are compiled in, since without them the glyphs of a standard font are not
reported). It brings `flate2`'s `zlib-rs` backend into the graph (`hayro-syntax` takes it), the one Rust-with-`unsafe` inflater here beside `miniz_oxide`.
It is 0.8.0 and not 0.9.0 because 0.9.0 is younger than the release age the allowlist holds (0.8.0 lacks the writing mode of a font, so a vertical font is
read as the columns it draws, which the host reads in every order a reader may). `kurbo` is named beside it only because the engine's callbacks take its
types. `bytemuck_derive` is a proc macro in the lock now (reviewed in `tools/ci/rust.sh`). The crates' own maintainer scripts (`*.py`) that cargo-deny's
build scan finds are pinned by checksum in `deny.toml`.
