# app

The Expo app for iOS, Android and the web build. The native projects are generated from `app.json` (continuous native generation), so
`android/` and `ios/` are never committed.

## Run

From this folder, with the workspace installed (`pnpm install --frozen-lockfile` at the root):

```
pnpm web                 the web build, on http://localhost:8081
pnpm build:web           the web build, exported to dist/web
pnpm android             a debug build on a connected device or emulator (needs the Android SDK and a JDK)
pnpm ios                 a debug build on a simulator or connected device (needs macOS and Xcode)
pnpm prebuild            android/ and ios/ generated again from app.json, from scratch
pnpm test                the tests
```

A phone's debug build (`pnpm android`, `pnpm ios`) links the crypto core's native libraries, which aren't committed: build them first, at the
root, with the toolchain `crypto/rust-toolchain.toml` pins and the platform's targets: `tools/ci/rust.sh gates`, then
`tools/ci/rust.sh mobile android release` (or `ios`, on macOS); [`crypto/mobile/README.md`](../../crypto/mobile/README.md) has the
details. Without them Android's build stops at CMake, and iOS's at the pod's missing xcframework.

Set `EXPO_NO_TELEMETRY=1` in the shell: the Expo CLI sends usage data otherwise. For `eas-cli`, also set `DISABLE_EAS_ANALYTICS=1`, and run
it as `npx --yes eas-cli@<the version in .github/workflows/app.yml>`: it stays out of the workspace, whose dependency check refuses some of
its dependencies.

**Against your own computer** (the default, `local`): the app talks to the edge `pnpm dev` runs (`ws://127.0.0.1:8787`) and a backend on
`http://127.0.0.1:8080`; on the Android emulator both become `10.0.2.2`, its address for the computer it runs on. Sign in with "Use a dev
token" and your dev user's token from `~/.sylo/dev-tokens-local.json` (`pnpm --filter @sylo/chat dev-users`:
[`tools/chat/README.md`](../../tools/chat/README.md)). For the web build to enroll as a device, build the crypto core's module first
(`pnpm build:wasm` at the root); `pnpm web` copies it in. Email sign-in needs a backend that can send email (`CLOUDFLARE_EMAIL_TOKEN`:
[`apps/api/README.md`](../api/README.md)).

A phone's store is marked with the environment that keeps it (`src/core/platform/environment-store.ts`). A local build takes what a phone kept
before the marker existed and marks it `local`, so a local build and a staging build with the same app id don't share a phone: the staging
build put back on it opens signed out, beside the local build's state, which it leaves alone. Give the local build an id of its own
(`SYLO_APP_VARIANT=dev`) to keep both.

**Against staging:** build with `EXPO_PUBLIC_SYLO_ENV=staging` and `EXPO_PUBLIC_API_URL` set to staging's backend, whose address the
repository variable `STAGING_API_URL` holds. Staging takes no dev tokens. A phone build signs in by email, then the phone check. A staging web
build holds no keys: the browser logs in through a phone, which approves the code or QR it shows (`/web-login`), unless it was built with
`EXPO_PUBLIC_SYLO_WEB_COMPANION=0`, which keeps the interim web device: that one signs in by email, then, with `EXPO_PUBLIC_FIREBASE_API_KEY`
(the repository variable `APP_FIREBASE_API_KEY`), the phone check. A web build served from `localhost` reaches staging's backend only if the
backend's `APP_ORIGINS` lists that origin.
`main`'s web build is hosted for staging at `https://app.staging.sylo.im`, open to anyone, where a browser logs in through a phone
([`docs/ops/cloudflare.md`](../../docs/ops/cloudflare.md)).

## Build settings

Each is read when the app is bundled, and ships in it.

| Variable | What |
|---|---|
| `EXPO_PUBLIC_SYLO_ENV` | `local` (default), `staging` or `production`. A production build takes production's own edge, backend, link host and web host from the deployment table, and takes no dev token |
| `EXPO_PUBLIC_EDGE_URL` | Connect to this edge instead (`ws://` or `wss://`). A production build takes only production's own, and doesn't start with another |
| `EXPO_PUBLIC_API_URL` | The backend to sign in at (`https://`, or `http://` on this machine); local defaults to `http://127.0.0.1:8080`, production to its own, and a production build doesn't start with another |
| `EXPO_PUBLIC_GLITCHTIP_DSN` | Our GlitchTip's DSN for the app's project; without it, nothing is reported. Production takes only `errors.sylo.im`, other builds also the address Railway generates for it |
| `EXPO_PUBLIC_SYLO_RELEASE` | The commit the build is from, for error events and the developer screen |
| `EXPO_PUBLIC_SYLO_BUILD_PROFILE` | The EAS build profile (`staging`, `testflight`, `play`, `review`, or `production`), which `scripts/eas-ship.sh` writes for a native build alone: an update doesn't name one, so the developer screen remembers what the build's own launch said |
| `EXPO_PUBLIC_SYLO_STORE` | `1` in the `testflight`, `play` and `review` profiles of `eas.json`, in production's (`eas.production.json`) and nowhere else: a build for a store shows no Hub (`RELEASE.hub`). The three profiles of `eas.json` take staging's environment, whose seed is signed by a key held on a maintainer's Mac; production's takes production's environment and leaves the Hub out all the same, with the rest of what a store build's first version leaves out. An update is made under the settings of the store build it is for, so it carries the marker too; one published without it goes by the remembered build profile (`src/features/hub/store-build.ts`) |
| `EXPO_PUBLIC_FIREBASE_API_KEY` | The Firebase project's web API key, for the phone check after email sign-in. Public, but the secret scan refuses Google API keys in the repository; without it there's no phone step |
| `EXPO_PUBLIC_PHONE_STEP` | `on` or `off` over the environment's phone check: on for staging and production, off locally (`src/core/config/firebase.ts`) |
| `EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN`, `EXPO_PUBLIC_FIREBASE_PROJECT_ID`, `EXPO_PUBLIC_FIREBASE_APP_ID` | A production build's own Firebase web app, with `EXPO_PUBLIC_FIREBASE_API_KEY`: all public. Production's project is written nowhere in the repository, and a production web build with one of the four missing doesn't start (it says which), unless `EXPO_PUBLIC_PHONE_STEP=off`; it never uses staging's project. No other build reads them |
| `EXPO_PUBLIC_SYLO_WEB_COMPANION` | `1` has a browser log in through a phone and hold no keys: it makes no device, drops the one it kept before, and lands on its sign-in page (`/web-login`); `0` keeps the interim web device. Unset, the environment decides: on for those `COMPANION_ENVIRONMENTS` lists (staging). The desktop app's window and the phones keep their devices either way (`src/core/companion/web-login.ts`) |

Metro caches what it inlined: after changing one of these, build with `--clear`.

Staging's phone builds and updates (`.github/workflows/app.yml`) take `EXPO_PUBLIC_API_URL` from the repository variable `STAGING_API_URL`,
`EXPO_PUBLIC_GLITCHTIP_DSN` from `APP_GLITCHTIP_DSN` and the release from the commit. EAS's servers see none of CI's environment, so before a
native build `scripts/eas-ship.sh` writes them to `.env` in this folder, which Expo reads as it bundles; git ignores that file, and EAS's
upload keeps it (the root's `.easignore`).

## Languages

English and Korean (a trial: onboarding, Settings and the Settings words are translated, the rest reads English until it is). The app shows the device's language
(`ko*` is Korean, anything else English), or the one chosen in Settings → Appearance → Language, kept on this device and applied at once. English text is written inline
with Lingui's macros and is its own message id; `pnpm --filter @sylo/app i18n:extract` reads every macro out of `src` into `src/locales/<language>/messages.po` and compiles
them to `messages.ts` beside it (commit both). Translate in the `.po` file. `src/i18n/i18n.test.ts` fails when Korean lacks a line a translated screen uses, and when a
catalog was not compiled after an edit. Korean text falls to the system font (the web build's Inter has no Hangul).

## Screen orientation

A phone stays in portrait; a tablet or an unfolded foldable (smallest width 600dp or more) turns to any side and uses the full width.

- **Android:** the manifest names no orientation, and `src/core/platform/orientation.android.ts` locks portrait or unlocks it by the screen's
  size, again whenever the size changes (a fold opening or closing; the activity isn't restarted). A manifest `portrait` would pillarbox an
  unfolded foldable into a narrow column on Android 15 and older; Android 16 ignores it on large screens for an app targeting 36.
- **iOS:** `ios.infoPlist` in `app.json` lists portrait alone for iPhone, and all four sides for iPad. `app.json` carries no top-level
  `orientation`, which Expo applies to iPhone and iPad alike.
- **Web:** the browser's own.

## Builds that update themselves

Sylo Dev (the side-by-side development build, `im.sylo.app.dev`) installs its own newer builds on Android. It reads a small manifest
(`versionCode`, `versionName`, `url`, `sha256`, `size`) at every launch and, when the app comes to the front, at most every ten minutes; Settings →
About → Updates has Check for updates. When the manifest names a higher `versionCode`, a glass card under the status bar says "New version ready" the moment it is found, on any screen, and again each time the app comes to the
front until it is installed ("Later" hides it only until then), and one notification is posted when the build is first seen; Install
hands the download to Android's own DownloadManager, which carries it on with the app switched away from or closed (its progress notification
shows it, and it resumes by itself when the connection returns), checks its SHA-256 natively against the manifest, and offers Install: a
notification says so when the build landed while the app was away, and the card is there with Install the next time the app is in front. Android
asks once to allow installs from the app (the card says so and opens that Settings page). A build installed before background downloads existed
downloads inside the app as it always did, and stops when the app does. The new build has the same signing key, so it installs over the old
one and the person stays signed in. The "Update Sylo Dev" screen, shown when a build is too old for the JavaScript Metro serves, uses the same
steps instead of sending the person to a download page.

- **JavaScript:** `src/core/self-update` (`manifest.ts` the rules, `updater-core.ts` the state machine, `updater.ts` the device's side) and the
  card, `src/features/update`. Where the manifest is: `EXPO_PUBLIC_SYLO_DEV_UPDATE_URL`, which the preview's Metro script sets, else `/update` on
  the https host that served the JavaScript.
- **Native:** `modules/sylo-updater` (Kotlin: `canInstallPackages`, `openInstallSettings`, `sha256`, `installApk`, and the download: `startDownload`, `downloadStatus`, `currentDownload`, `cancelDownload`, `cleanDownloads`, `dismissNotice`, with `UpdateDownloadReceiver` hearing the system finish with the app closed), which carries
  `REQUEST_INSTALL_PACKAGES` in its own manifest. `SELF_UPDATING_VARIANTS` in `app.config.ts` names the variants that get it; for every other build
  the plugin leaves the module out of the Android project (`expoAutolinking.exclude`), so the module and the permission are in no store build
  (`tools/src/app-sylo-updater.test.ts`). iOS and the web have no such module, and the code does nothing there: iOS builds take their JavaScript
  over the air only (no APK to install), and the desktop app has its own updater (`src/features/update/DesktopUpdateFrame.tsx`).
- **New JavaScript (expo-updates)** has no download that outlives the app, but it keeps every asset it finished. `src/core/self-update/js-updates-core.ts`
  asks again at the first return to the front when the launch's own check ended in an error or never finished, gives up on an attempt that
  never answered (the app was frozen mid-download) and starts a fresh one, and retries a failed attempt twice while the app is in front.
- **What production can and can't do:** JavaScript reaches the store builds over the air (expo-updates), on both stores. A Play build may not
  update its own APK (Play's policy on apps that update themselves, and `REQUEST_INSTALL_PACKAGES` is a restricted permission), so store builds
  take native changes from the store. A build installed by direct download (sideloaded) can use this updater: add its variant to
  `SELF_UPDATING_VARIANTS` and give it a manifest address. iOS cannot sideload.

### Sylo Dev on iOS (ad hoc, outside TestFlight)

Sylo Dev installs on an iPhone outside TestFlight as an ad-hoc build from the `sylo-dev` EAS profile (eas.json): `im.sylo.app.dev`, the
"staging Sylo Dev" app, signed for the devices it names. An ad-hoc build installs only on a device whose UDID is registered on the Apple account,
which EAS keeps in the profile's provisioning, so one command registers the device and the next build is installable from its link:

```sh
cd apps/app
eas device:create          # register the iPhone: paste its UDID when prompted  ← the UDID goes here
eas build --platform ios --profile sylo-dev --no-wait
```

`eas device:create` is the UDID insertion point and is the one command to run once the UDID is at hand; the build's page (and its email) then
holds an install link for that device. The build follows the `staging` channel like every non-review build, but staging's updates are made for
the TestFlight and Play builds, whose fingerprint it doesn't have, so it takes none: any change needs a new `sylo-dev` build (which `eas
device:create` already covers for this device).

## Notifications

Notifications reach the phones straight from our backend through APNs and FCM (`src/core/notifications`, backend API spec rules
105 to 111), and say what happened without Apple or Google reading it: your Sylo seals the words to the account's conversation scope (to its core scope when only a routine's release is open, which holds no
key of the conversation), the push carries only that envelope, and the phone opens it, trying those two scopes and no other. On Android a push with a sealed notice wakes a headless task (`notice-task-run.ts`, registered
from `index.ts`) that reopens this device, opens the envelope with the crypto core and has `modules/sylo-notify` draw it: the messages as one
conversation per chat (a new message is added to the one on screen), a line for a card or a finished task, a tap opening the chat at that message
(`notice-link.ts`); one the phone can't open, or sealed more than 75 minutes from the phone's clock (a replay), shows the fixed words for its
kind. Previews are always on (no setting; `previews.ts` puts a device an earlier version left off back on): the notice's words are opened and drawn.
`modules/sylo-notify` still keeps the value on the phone alone, and when it is off the push's handler draws the fixed words without opening anything. A push to a device that doesn't open notices (iOS, until its
notification extension exists, or an older build) is the fixed alert. The app reads the OS's own device token with `expo-notifications` (never an
Expo push token, which would go through Expo's push service), registers it with the device's request proof, saying whether it opens notices, and
opens the conversation on a tap. It never asks the permission by itself, on a timer or at start: the system's prompt shows when the person signs a routine, when they press
Turn on on the one card the first task or question brings (`features/chat/notice/NotifyDock.tsx`, shown once), or when they press Notifications in
Settings; the web build gets none. The app lets go of its
connection while it's in the background, so your Sylo knows no one is looking. A phone build is signed for APNs's production environment
(`expo-notifications`' plugin in `app.config.ts`); Android builds take the Firebase project's `google-services.json` from EAS's secret file
variable `GOOGLE_SERVICES_JSON` (a production build from `PRODUCTION_GOOGLE_SERVICES_JSON` alone, its own project's), and without it get no token. The fingerprint leaves that file out (`fingerprint.config.js`), as CI, which
resolves the fingerprint EAS checks the build against, never has a copy. Setting both up: [`docs/ops/secrets.md`](../../docs/ops/secrets.md#apns-key).

## Errors

Error events go only to our own GlitchTip, and only as content-free events: the app's own sender (`src/core/errors/client.ts`) builds one
event from an error's class names and stack frames and posts it as an envelope with `fetch`, and `src/core/errors/options.ts` copies every
field from the allowlist in `@sylo/diagnostics` before it leaves, so messages, breadcrumbs and device data never leave. There is no error SDK
in the bundle: breadcrumbs, sessions, tracing, replays, screenshots and native crash reporting were all off, and the SDK's weight bought
nothing they sent for. `@sentry/react-native` stays a dev dependency for the build alone: the debug ids Metro writes into each bundle
(`metro.config.js`) and the source-map upload (`scripts/sourcemaps.mts`). A screen that throws while rendering is caught by the router's error
boundary, which the root layout exports (`src/core/errors/route-boundary.tsx`), and a frame from your Sylo the app can't read is reported as
its refusal code and the type it named (site `chat.frame`).

## The web build's first load

The web build sends the chat and its shell first and everything else after, so the composer takes input without waiting for screens nobody has
opened. `pnpm build:web` makes two scripts: the app (Chat, the shell, the first onboarding step, the browser sign-in) and one
**late** chunk (`src/lazy/late.ts`) holding the screens of every other route (`src/screens/`, the route files' real modules, in the table
`src/lazy/screens.ts`) and the panels and layers that start closed (Your Sylo's panel, the call, the celebration, the tasks sheet, the document
reader). A route file there is a stub, `export default lateScreen("<its path under src/app>")`; to add a screen, put it in `src/screens/<same path>`,
add it to the table and make the route file that stub (`src/lazy/screens.test.ts` fails otherwise). One chunk on purpose: Expo sends a module two
chunks share up front, so several chunks would put the shared code back in the first download. The one exception is Remote: its screens (`src/lazy/screens-remote.ts`)
share almost nothing with the rest, so they are a chunk of their own (about 200 KB, a visit to Remote does not wait for the late chunk's several MB). Measure a split before
making one (`EXPO_ATLAS=true expo export` writes the module graph to `.expo/atlas.jsonl`): the code two chunks share is what it costs. The web build also swaps zod's
`z.locales` (all 60 translations, 285 KB, read by nothing) for an empty module (`metro.config.js`, `src/stubs/zod-locales-web.ts`). The late chunk is requested once the page has
settled, so a first visit to a screen finds it already there. A page opened by address on one of those routes asks for it first thing instead
(`src/lazy/prefetch.web.ts`, required by `index.ts`; its list of first segments is held to the routes by `screens.test.ts`), and until it arrives
a route draws its first frame from `src/lazy/fallback.tsx` (a tab's title row and bones, a card of bones for any other route), kept in the first
chunk. Phones read the same files as ordinary imports.

The phones' source maps go to the same GlitchTip, and nowhere else, so a stack names the file and line rather than the bundle: each update's
from the `app` workflow, a native build's from EAS's `eas-build-on-success` hook (`scripts/sourcemaps.mts`). An event names its bundle by the
debug id Metro writes into it (`metro.config.js`), and GlitchTip looks up the map uploaded under that id
([`docs/ops/glitchtip.md`](../../docs/ops/glitchtip.md#the-phones-source-maps)).

## The developer screen

Settings, General, Account: ten quick taps on the "Account" title (each within 700 ms of the last) open a screen nothing else links to
(`/settings/developer`, `src/core/diagnostics`), in every build. It says what this app is (platform, native version and build number, the
EAS build profile with the update channel beside it, the commit, the update it runs and when it was published, the runtime version, the client protocol
minor, the server's host, whether errors are reported), the connection to your Sylo (since when, the minors each side named, a warning when
your Sylo is newer than the app), this device's keys (`src/core/device/custody-state.ts`), notifications, and two logs, newest first: the
app's own, the newest 500 entries kept in the app's storage across launches, and your Sylo's. Copy all copies the whole screen as text.

Everything on it is content-free, by the field rule of `@sylo/diagnostics`: ids, codes, counts, times and flags, never a message, a card's
words, a name, a token or a key. The app's log holds sockets opened and closed with their close codes, `hello` and `welcome` minors, frames
the app refused, cards received, shown, answered and settled, approval and routine signatures, custody changes and key moves, push
permission and registration, update checks and downloads, every error reported, the screens the person reaches (`nav`, the route's pattern, never an
id), a JavaScript stall of 250 ms or more (`frame.slow`, at most one entry in 10 seconds, with a count), a backend request that failed
(`net.failed`: its route's pattern, the status, the time), the steps of a paste import (codes and counts), a browser view the person drives, every 10 seconds
(`view.drive`: whether control is held, frames decoded, input sent or dropped), a status that said "Needs you" with no ask behind it (`needs.unfound`: a count of rows), and the device's model and OS on
`app.launch`. Each entry has a level and a number that never goes back, and may carry a `detail` (an error's message, with anything shaped like a
secret masked) only while "Include error text" is on in Settings, Data controls, on this device (off until turned on; turning it off removes the
words not yet sent). The log goes to the person's own Sylo over the chat's connection (`log-upload.ts`, client protocol rules 809 to 814), sealed
there, so any of their full devices reads it: after the sync, each minute while anything is new, soon after an error and when the app goes to the
background, 25 entries to a frame, nothing older than 3 days. A tester can still copy it by hand.

An update is one bundle for every build profile, so only a native build's own JavaScript knows its profile (`EXPO_PUBLIC_SYLO_BUILD_PROFILE`):
the app remembers it from that build's first launch, under its build number, for the launches that run an update.

## Phones

`.github/workflows/app.yml` ships the app to phones from `main`; a push to another branch ships nothing, and the web build runs locally
(`pnpm web`). EAS Build makes the native apps and EAS Update ships new JavaScript to them. Every build profile (`eas.json`) talks to staging,
and all but `review` follow the `staging` update channel:

| Profile | Distribution |
|---|---|
| `staging` | Internal (installable from a link); an APK on Android |
| `testflight` | The App Store, submitted to TestFlight |
| `play` | Google Play: an App Bundle (`.aab`) for internal testing, submitted there only while the repository variable `APP_PLAY_SUBMIT` is `true` |
| `review` | Made only for a store submission, on the `review` update channel: both platforms, submitted as `testflight` and `play` builds are ([Review builds](#review-builds-for-a-store-submission)) |

Production's store build is not one of these: its one profile, `production`, is in `eas.production.json`, talks to production alone and takes
no update ([Production's store build](#productions-store-build)).

A push to `main` that changes the app publishes an update to `staging`, and starts no native build. Each platform's is made under the settings of
its store build in `eas.json` (`testflight`, `play`), as `EXPO_PUBLIC_SYLO_STORE` changes the fingerprint: a staging build installed from a link has
another one and takes no update. An update reaches only the builds with its fingerprint (everything native: dependencies, config, plugins, and
the crypto core's Rust sources and the media below, which `fingerprint.config.js` adds), so after a native change it reaches no installed build until a new one is made. When no TestFlight or Play
build has the fingerprint, the push's run ends with a warning saying so: that's the cue to start one. Updates are free to publish; EAS
charges for each native build, so native builds start by hand ([Start a native build](#start-a-native-build)), and each night for TestFlight
and Play, each only when no build of its kind has `main`'s fingerprint, so a night after no native change builds nothing. iOS takes part in
updates and staging builds only while the repository variable `APP_IOS` is `true`, once EAS holds the iOS credentials.

EAS takes at most 1,000 assets in one update, so updates leave out the creatures, stickers and empty-state art (`assets/creatures`,
`assets/stickers`, `assets/art/empty`, about 1,300 files) and run with the native build's own copies; everything else goes in each update
(`updates.assetPatternsToBeBundled` in `app.config.ts`). Those folders are in the fingerprint, so changing them needs a native build.

Every update also downloads the whole Hermes bundle (there is no diff), so `tools/bundle-budget.json` holds what one platform's bundle may weigh
(28.9 MB: the staging bundle measured 28.0 MB android and 27.9 MB ios). Measure it, and check it, with the environment the update job exports
(`SYLO_APP_PROFILE=staging EXPO_PUBLIC_SYLO_ENV=staging`, plus `EXPO_PUBLIC_API_URL`): the app's release gates read `EXPO_PUBLIC_SYLO_ENV`, and an
export without it leaves out Hub, computer use and homes and comes to about 20 MB, which isn't what ships. Export with `--source-maps`, as `eas update`
does: given a map to write, hermesc leaves its debug info out of the bundle, and without one the bundle is about 5 MB heavier than what ships. From
`apps/app`, once per platform (`expo export` empties its output folder, so each platform gets its own):

```sh
SYLO_APP_PROFILE=staging EXPO_PUBLIC_SYLO_ENV=staging EXPO_PUBLIC_API_URL=https://app.staging.sylo.im \
  npx expo export --platform android --source-maps --output-dir /tmp/dist-android
node ../../tools/src/bundle-budget.ts check /tmp/dist-android --platform android
```

`check` fails over the budget, when an expected platform has no bundle (it expects android and ios unless `--platform` names them), and for a
bundle under 1 MB. In the update job (`eas-ship.sh`) it runs after each platform is published, because `eas update` exports and publishes in one step: an
over-budget bundle is already out, both platforms are published and their source maps uploaded first, and the run then fails with the message. `pnpm bundle:budget top <dist>` lists what the bundle is made of, from an export made with the same environment and
`--no-bytecode --source-maps`. Raise the budget in the change that needs the weight, and say why in its description.

A staging build is an app of its own, beside production's: its own id, name and URL scheme, set in `app.config.ts` (`STAGING_IDENTITY`) for every
build under `SYLO_APP_PROFILE=staging`, so both install on one phone and neither takes the other's links, notifications or returns. `app.json`
holds production's identity (`im.sylo.app`, "Sylo", `sylo`), which a build with no profile has too.

| Platform | App ID | Name, scheme | Where builds go |
|---|---|---|---|
| iOS | Bundle ID `im.sylo.app.staging` | "Sylo Staging", `sylo-staging` | Installed from a link (`staging`), or the App Store Connect app with that bundle ID, whose Apple ID is the `testflight` submit profile's `ascAppId` |
| Android | Package `im.sylo.app.staging` | "Sylo Staging", `sylo-staging` | Installed from a link (`staging`), or the Play app with that package, on its internal testing track (`play`) |

Sylo Dev (`im.sylo.app.dev`) and a person's own build (`im.sylo.app.<owner>`) keep their identities under the same profile. Staging's servers
still serve the staging builds made before this, which are `im.sylo.app`: its link host names both ids (`apps/link`), its backend sends each
device's notifications under the app that device said it is (`APNS_TOPICS`), and its returns from Stripe and from connecting an account come
back in the scheme of the build that asked (`BILLING_RETURN_SCHEMES`, `CONNECT_RETURN_SCHEMES`).

Both are version `1.0.0` (`app.json`). Build numbers (iOS) and version codes (Android) are EAS's remote versions (`appVersionSource: remote`),
which EAS keeps per bundle ID or package: a `testflight`, `play` or `review` build takes the next one, a `staging` build reuses the current one. App
Store Connect refuses a build number already uploaded for the version, and Play any version code it has had, so after uploads EAS didn't
make, a maintainer sets the current one by hand: `eas build:version:set --platform ios --profile testflight`, or
`eas build:version:set --platform android --profile play`, which asks for the number. It needs `--profile`: without one it looks for a
`production` build profile, which `eas.json` doesn't have ([`docs/ops/secrets.md`](../../docs/ops/secrets.md#ios-signing)).

A TestFlight build needs, in EAS and for `im.sylo.app.staging` (and its notice extension, `im.sylo.app.staging.NoticeService`): the `testflight` profile's build credentials (the distribution certificate and an App
Store provisioning profile) and the App Store Connect API key assigned to EAS Submit. A build from CI can't assign either, so a maintainer
sets them up once with `eas credentials --platform ios` ([`docs/ops/secrets.md`](../../docs/ops/secrets.md#ios-signing)). The first
submission to an App Store Connect app with no TestFlight group makes an internal group, `Team (Expo)`, open to every build, and invites the
Apple team's Admins to it; an app that already has a group is left as it is. A staging build answers Apple's export compliance question
itself: its Info.plist carries `ITSAppUsesNonExemptEncryption` as `false` (`exportCompliance` in `app.config.ts`), the answer a maintainer gave
by hand for this app, so it reaches its testers once Apple has processed it. Production's store build (`SYLO_APP_PROFILE=production` with
`EXPO_PUBLIC_SYLO_STORE=1`) carries it too, for its own app; Sylo Dev, a person's own build and any other build carry no answer, and a build of
theirs uploaded to App Store Connect waits there for it.

A Play build needs, in EAS and for `im.sylo.app.staging`, an upload key as the package's default keystore, and the package listed in the
Firebase file the build reads (`GOOGLE_SERVICES_JSON`), which Google's build plugin fails without: Play takes an App Bundle only when the
upload key it knows signed it, and signs what phones install from Play with the app signing key Google holds (Play App Signing). Staging's
APKs are signed with the upload key and install as they are, so a phone moving between a staging build and Play's uninstalls first: Android
installs neither over the other. A maintainer loads the key once with `eas credentials --platform android`
([`docs/ops/secrets.md`](../../docs/ops/secrets.md#android-upload-key)), before the package's first build: a build from CI that finds no
keystore has EAS make one of its own, which Play refuses. Submitting uses a Play service account's key in EAS, which may only release to
testing tracks ([`docs/ops/secrets.md`](../../docs/ops/secrets.md#play-service-account)). The key is there and `APP_PLAY_SUBMIT` is `true`,
so a `play` run submits its build to internal testing by itself; with the variable anything else, each `.aab` is uploaded by hand.

**Staging builds from before staging had an id of its own** are `im.sylo.app`, named "Sylo": a separate app from "Sylo Staging", which
replaces neither it nor its data. They keep working against staging (links, notifications, sign-in and returns), but get no further updates
over the air: an update reaches only builds of its own fingerprint, and the id is part of it. Nothing moves by itself, as the keys of the old
app stay in the old app. To move: write down the recovery words, from that app or any other device on the account (Settings, General,
Recovery words), unless you have them; install "Sylo Staging" from its link, TestFlight or Play; sign in by email, and give the words when it
asks, which brings back the same Sylo and conversation. Then remove the old app's device from Settings, Devices, and uninstall the old app: on
an iPhone that also frees `im.sylo.app` for production's build from the App Store, which is the same app to the phone.

**Staging builds from before Android moved to `im.sylo.app`** are a separate app, `im.sylo.cloud`, which no longer gets updates. To move:
write down the recovery words, from that app or any other device on the account (Settings, General, Recovery words), unless you have them;
uninstall it; install a new staging build from its link, or Play's; sign in by email, and give the words when it asks, which brings back the
same Sylo and conversation.

### Start a native build

Native builds start by hand, from `main`; any maintainer can start one. No deploy starts one. The nightly run (08:00 UTC) builds TestFlight's and
Play's when due, so a native change reaches testers the next night without one; start one by hand to have it sooner. Staging's link-installed
builds and review builds start by hand alone. Start one after a change that needs it: the push's run warned
that no TestFlight or Play build has the commit's native fingerprint, or the change is native (a dependency, the app's config or plugins,
the creatures, stickers or empty-state art, the crypto core). A change to JavaScript alone needs none: its update reaches every TestFlight and Play
build with the same fingerprint within minutes.

In GitHub, **Actions → app → Run workflow**, branch `main`, tick what you need, then **Run workflow**. Each box builds its own kind alone:

| Box | Builds | From a terminal |
|---|---|---|
| **From main: build iOS for the App Store and submit it to TestFlight** | iOS for TestFlight ([Ship a TestFlight build](#ship-a-testflight-build)) | `gh workflow run app.yml --ref main -f testflight=true` |
| **From main: build Android for Google Play (an .aab), …** | Android for Play's internal testing ([Ship a Play build](#ship-a-play-build)) | `gh workflow run app.yml --ref main -f play=true` |
| **From main: staging builds, installed from a link, …** | Staging builds: Android, and iOS while `APP_IOS` is `true` | `gh workflow run app.yml --ref main -f staging=true` |
| **Build what's ticked even if a build of its kind already has this commit's native fingerprint** | Nothing alone: the ticked builds start even when not due | add `-f force=true` |

A ticked build starts only when no build of its kind has this commit's native fingerprint: one that has it already takes this commit by
update, so another would only cost a build. The summary of the run's **builds** job says what it started and what it skipped, and why.
Tick **force** too only to rebuild anyway, for example when an installed build is broken or has expired (TestFlight's expire after 90
days). Each build first builds the crypto core's libraries for its platform (iOS's on macOS), then starts on EAS.

### Sylo Dev on an iPhone, built on this Mac

The owner's dev environment ([`docs/ops/dev-environment.md`](../../docs/ops/dev-environment.md)) on an iPhone without an EAS build: Xcode builds the owner's
variant (`im.sylo.app.<owner>`, "Sylo <Owner>") signed with an Apple Development profile it makes through the team's App Store Connect API key
(`~/.config/sylo-app/asc-api.env`, on the maintainer's machine alone), and `devicectl` installs it. Once per phone: register its UDID (`xcrun devicectl list
devices`) in the Apple developer account (App Store Connect API, `POST /v1/devices`, or Xcode with the phone attached and Developer Mode on), switch **Developer
Mode** on (Settings, Privacy & Security; the phone restarts), and after the first install trust the profile (Settings, General, VPN & Device Management).

From a worktree of the commit, with Node, pnpm, CocoaPods and rustup on `PATH` (Homebrew's, and `/opt/homebrew/opt/rustup/bin`); `<owner>` and the endpoints
come from `~/.sylo/dev-env.json`:

```sh
cd crypto && for t in aarch64-apple-ios aarch64-apple-ios-sim; do cargo rustc --locked -p sylo-crypto-mobile --target $t --release --lib --crate-type staticlib; done
mkdir -p mobile/build && xcodebuild -create-xcframework -output mobile/build/SyloCryptoMobile.xcframework \
  -library target/aarch64-apple-ios/release/libsylo_crypto_mobile.a -library target/aarch64-apple-ios-sim/release/libsylo_crypto_mobile.a && cd ..
SYLO_DEV_KEY_SET="$(jq -r .keySet ~/.sylo/dev-env.json)" node tools/src/dev-env/key-set.ts "$PWD"   # swaps the owner's key set in; undo with `git checkout packages/protocol`
cd apps/app
export SYLO_APP_VARIANT=owner SYLO_APP_OWNER=<owner> EXPO_PUBLIC_SYLO_ENV=staging EXPO_PUBLIC_EDGE_URL=wss://edge.<owner>.sylo.im/connect \
  EXPO_PUBLIC_API_URL="$(jq -r .api ~/.sylo/dev-env.json)" CI=1
pnpm exec expo prebuild --platform ios --no-install --clean && (cd ios && pod install)
source ~/.config/sylo-app/asc-api.env
(cd ios && xcodebuild -workspace Sylo<Owner>.xcworkspace -scheme Sylo<Owner> -configuration Release -destination generic/platform=iOS -derivedDataPath /tmp/sylo-ios \
  -allowProvisioningUpdates -authenticationKeyPath "$ASC_KEY_PATH" -authenticationKeyID "$ASC_KEY_ID" -authenticationKeyIssuerID "$ASC_ISSUER_ID" \
  DEVELOPMENT_TEAM=5V4W4866B6 CODE_SIGN_STYLE=Automatic build)
xcrun devicectl device install app --device <CoreDevice id> /tmp/sylo-ios/Build/Products/Release-iphoneos/Sylo<Owner>.app
```

This is a local-only path for a dev phone: it skips `tools/ci/rust.sh`'s gates (which the stamped `mobile ios` build requires, and which cannot run on macOS
as the script stands), so the library is not the one CI builds, and nothing it makes ships. Restore the key set afterwards, and check the bundle: its
`main.jsbundle` holds `edge.<owner>.sylo.im` and no other owner's address.

### Ship a TestFlight build

Any maintainer can start one; answering Apple's questions takes an App Store Connect user with access to the app.

1. Start the run from `main`: in GitHub, **Actions → app → Run workflow**, branch `main`, tick **"From main: build iOS for the App Store
   and submit it to TestFlight"**, then **Run workflow**. From a terminal: `gh workflow run app.yml --ref main -f testflight=true`.
   It builds only when no TestFlight build has this commit's native fingerprint ([Start a native build](#start-a-native-build)); each
   build takes the next build number.
2. Wait for EAS: the build takes about 20 minutes and is then submitted to App Store Connect by itself. Expo's dashboard shows both
   (the project's **Builds** and **Submissions**); a failed submission says why there.
3. In App Store Connect, the app's **TestFlight** tab shows the build once Apple has processed it (usually 10 to 15 minutes more), as
   **Ready to Submit**, which for internal testers means ready: the build's Info.plist answers the export compliance question. A build made
   before it carried the answer, and production's build, is marked **Missing Compliance** instead. Answer its export compliance questions:
   **"Standard encryption algorithms instead of, or in addition to, using or accessing the encryption within Apple's operating system"**, and
   **No** to availability on the App Store in France. The declaration in staging's Info.plist is that same answer, and must change with it.
4. The internal testing group distributes new builds automatically. A tester accepts Apple's email invitation once, on the phone, then
   installs from the **TestFlight** app with the Apple account the invitation went to. Internal testers must be App Store Connect users;
   external testing (anyone, by email or link) needs Apple's beta review, which needs a way for the reviewer to sign in, and isn't set up.

### Ship a Play build

Any maintainer can start one, and it reaches internal testing by itself: `APP_PLAY_SUBMIT` is `true`, so EAS submits each `play` build
through the Play service account. Adding testers, or uploading a build by hand, takes a Play Console user with release rights for the app's
testing tracks.

1. Start the run from `main`: in GitHub, **Actions → app → Run workflow**, branch `main`, tick **"From main: build Android for Google Play
   (an .aab), submitted to internal testing only while APP_PLAY_SUBMIT is true"**, then **Run workflow**. From a terminal:
   `gh workflow run app.yml --ref main -f play=true`. It builds only when no Play build has this commit's native fingerprint
   ([Start a native build](#start-a-native-build)); each build takes the next version code.
2. Wait for EAS: the project's **Builds** on Expo's dashboard shows the build, profile `play`. EAS then submits it to Play's internal
   testing by itself (**Submissions**; a failed submission says why there), and it shows on Play Console's **Internal testing** page: step 3
   is done for you.
3. Only if the submission failed, or `APP_PLAY_SUBMIT` isn't `true`: submit the build from `apps/app` with
   `eas submit --platform android --profile play`, choosing it from EAS's builds, or upload it by hand. By hand, download the `.aab` from the
   build's page on Expo's dashboard, then in Play Console, in the app, **Test and release → Testing → Internal testing → Create new
   release**: upload it under **App bundles**, keep the release name Play fills in, add release notes, then **Next**, check **Preview and
   confirm** for errors, and roll it out (**Save and publish**, or **Start rollout**, as the page names it). Managed publishing doesn't hold
   internal testing releases, which take no review: testers get it within minutes.
4. Testers: the track has a tester list. On the same page's **Testers** tab, add their Google accounts to the email list the track uses; a
   change to a list's members goes out at once. Choosing another list for the track, or any other change to how the track picks its testers,
   waits under managed publishing in **Publishing overview**, where publishing sends out everything ready at once: never publish there while
   something else is waiting, such as a production release. A tester opens the track's link (**Copy link**) signed in with that Google
   account, accepts, and installs Sylo from Play. Internal testing takes up to 100 testers.

### Review builds, for a store submission

A store reviews a build over days, and every merge to `main` that changes the app publishes an update to `staging`, so a build on that
channel would change under its reviewer, half-finished work included. A review build is made only for a submission, from `main`, and takes
updates from the `review` channel alone, which gets one only when a maintainer publishes one on purpose. It talks to staging like every
build: the channel and the environment are separate things. The `testflight` and `play` builds stay on `staging`, so the team keeps getting
the latest app. On a review build, the developer screen's **Build profile** row reads `review, on the review channel`.

A review run is a run of its own: it neither ships to staging nor starts any other build. A review build signs and submits with the
credentials `testflight` and `play` builds use (EAS keeps iOS's per bundle ID and kind of distribution, Android's keystore per package, and
the submission keys per app, never per profile), so it needs no setup of its own. It lands where those builds land too: TestFlight's internal
group, which takes every new build, and Play's internal testing track. A tester who installs it stays on the `review` channel until a newer
`testflight` or `play` build replaces it.

**Make review builds.** Any maintainer can start the run; submitting takes an App Store Connect user with access to the app, and a Play
Console user with release rights for the app.

1. In GitHub, **Actions → app → Run workflow**, branch `main`, tick only **"Review run from main: review builds of both platforms for a store
   submission, on the review channel"**, then **Run workflow**. From a terminal: `gh workflow run app.yml --ref main -f review_build=true`.
   A run from any other branch builds nothing. Each run makes new builds, so start one only for a submission.
2. The run's summary names each build, for example `Review build for ios: version 1.0.0, build 12, submitted to TestFlight once it's built`
   and `Review build for android: version 1.0.0, version code 9, ...`, with its page on Expo's dashboard. The numbers come from the counter
   `testflight` and `play` builds take, so no other build has them. The first build makes the `review` channel and its branch on EAS by
   itself, as `eas build` does for a profile's channel that doesn't exist yet.
3. **iOS:** EAS submits the build to App Store Connect once it's built. A review build is staging's app, so its Info.plist answers the export
   compliance question as a TestFlight build's does (step 3 of [Ship a TestFlight build](#ship-a-testflight-build)). Then, in the app's **App Store** tab,
   on the version being submitted, under **Build**, add the build with the number the summary named, and submit the version for review.
4. **Android:** while `APP_PLAY_SUBMIT` is `true`, EAS submits the build to Play's internal testing once it's built; otherwise upload its
   `.aab` there by hand (step 3 of [Ship a Play build](#ship-a-play-build)). In Play Console, **Test and release → Testing → Internal
   testing**, the release with the version code the summary named: **Promote release** to the track Google reviews (closed testing, or
   **Production**), finish that release's page, and send the change for review from **Publishing overview**, where managed publishing holds
   it.

**Update review builds, only on purpose.**

1. **Actions → app → Run workflow**, branch `main`, tick only **"Review run from main: publish this commit's update to the review channel,
   which only review builds take"**. From a terminal: `gh workflow run app.yml --ref main -f review_update=true`. A new review build already
   carries `main`'s JavaScript, so a run asks for one or the other.
2. The run first checks that a review build of each platform has the update's fingerprint, then publishes `main`'s update to the `review`
   channel for both platforms and uploads its source maps, as staging's are. Review builds with the update's fingerprint take it on their
   next launch. When either platform has none, the run fails at **Publish the review update** and publishes nothing: **No review build for
   \<platform\> has fingerprint ...**, then **no review build has this fingerprint: make new review builds instead**. Something native
   changed since the review builds were made, so the update would reach no phone, and only new review builds (above) carry the change.
3. Nothing else publishes to `review`: no push to `main` and no other input. Tests over the workflow and `scripts/eas-ship.sh` hold that.

**EAS caps an update at 1,000 assets.** A review update leaves the same media to the native build as a staging update does (the creatures,
stickers and empty-state art, above): both are exported under the staging config, and a review build, like every build, carries that media
and has it in its fingerprint. Should an update ever hold more than the cap again, no update publishes, to `review` or to `staging`: the
review update's run fails at **Publish the review update**, and review builds keep running what they have, their own bundle or the last
review update. Review builds themselves aren't held up: a build carries its own bundle and its assets, whatever their number.

The web phone check doesn't run in phone builds, and TestFlight, Play and review builds talk to staging like every other build.

A native build first builds the crypto core's libraries for its platform (`tools/ci/rust.sh mobile <platform> release`, after the crate
gates): Android's on the job's Linux runner, iOS's xcframework on a macOS runner holding no secret, whose build then starts from Linux, where
the `builds` job resolved its fingerprint and where updates are published, so all compute the same one. EAS links them and compiles no Rust:
the root's `.easignore`, which EAS reads in place of every `.gitignore`, keeps them in the upload, and the fingerprint leaves them out, so a
build and the updates published without them carry the same one.

**Updates aren't signed yet:** any workflow holding the Expo token can publish to any channel, `staging` and `review` alike. Signing waits
for the security pass: the certificate is in `certs/staging.pem` and the private key in the `staging` GitHub environment
(`EAS_UPDATE_PRIVATE_KEY`), unused until then. Signed updates need EAS's Production plan; the other way to keep everything else off staging is a staging Expo project of its own,
with a token only the `staging` environment holds.

### Production's store build

The build people get from the App Store and Google Play: the app itself (`im.sylo.app`, "Sylo", with its own App Store Connect app and Play
app, which are not staging's), built for production. Its profile is `production`, alone in `eas.production.json`, and `scripts/eas-ship.sh build <ios|android> production`
starts it. What it has that the `testflight` and `play` builds don't:

| | `testflight`, `play` (`eas.json`) | `production` (`eas.production.json`) |
|---|---|---|
| Environment (`EXPO_PUBLIC_SYLO_ENV`, `SYLO_APP_PROFILE`) | `staging` | `production`: production's edge, backend, link host and key page, from the deployment table; the app doesn't start with another's |
| Backend address | `EXPO_PUBLIC_API_URL` from CI | none given: the script refuses one, the app has its own |
| Updates | EAS Update, channel `staging` | off: no channel, no update server, no runtime version (`app.config.ts`) |
| Links it opens | `link.staging.sylo.im` | `link.sylo.im` |
| Android's Firebase file | `GOOGLE_SERVICES_JSON` | `PRODUCTION_GOOGLE_SERVICES_JSON`, and never the other |
| Source map upload token (EAS) | `GLITCHTIP_UPLOAD_TOKEN` | `PRODUCTION_GLITCHTIP_UPLOAD_TOKEN`, and never the other |
| Error reports | staging's GlitchTip | `errors.sylo.im` alone, or none |
| Android emulator's software keys | taken | refused (`softwareFallback` off) |
| Play submit | internal testing, rolled out (`completed`) | internal testing, as a `draft` nobody is offered |
| App id, name, scheme | `im.sylo.app.staging`, "Sylo Staging", `sylo-staging://` | `im.sylo.app`, "Sylo", `sylo://` |
| Where it is submitted | staging's App Store Connect app and Play app | production's own (`eas.production.json`'s `ascAppId`) |
| Build numbers | EAS's counter for `im.sylo.app.staging` | EAS's counter for `im.sylo.app`, which the staging builds made before staging had its own id also took from |
| Store marker, APNs environment | the same in both: `EXPO_PUBLIC_SYLO_STORE=1`, APNs production | |

**Why a file of its own.** `eas.json` is one of the files the native fingerprint is made from, so a profile added to it would change the
fingerprint of every staging, TestFlight, Play and review build, and updates would reach no installed build until new ones were made.
`eas.production.json` is in no fingerprint. EAS's CLI reads `eas.json` alone and uploads the folder as it stands, so the script puts
production's file in its place while the build starts and puts `eas.json` back when it ends. A test holds `eas.json` to its bytes
(`tools/src/app-production-build.test.ts`): change it only when new staging builds are meant, and the digest with it.

**What the swap asks of the checkout.** The script starts a production build only from a clean tree at exactly the commit it is given
(`EXPO_PUBLIC_SYLO_RELEASE` is `HEAD`'s full id), with `eas.json` the committed one, and holds a lock while it runs
(`sylo-eas-ship.lock` in the checkout's git folder), so a second build in the same checkout is refused. Three things to know:

- **Other env files.** Expo reads `.env.local`, `.env.production` and `.env.production.local` over `.env` as it bundles, and EAS's upload
  would carry them. The script refuses to start while any `apps/app/.env.*` exists; remove them, never rename them into place.
- **A killed run.** A run that ends, however it ends, puts `eas.json` back. One killed outright (the runner stopped, `kill -9`) cannot: it
  leaves production's config as `eas.json` and the lock behind. The next production build there refuses and says so, but a staging command
  (`update`, `due`, `build`) does **not** notice the swapped file: it would resolve a fingerprint with production's config in it, or fail on a
  profile that is not there. So before anything else in that checkout, once no build is running there: from `apps/app`,
  `git checkout -- eas.json`, then remove the lock folder (`sylo-eas-ship.lock` in the checkout's git folder).
- **One command at a time in a checkout.** Never run a staging command in a checkout while a production build starts in it: for those
  seconds `eas.json` and `.env` are production's, only the production build takes the lock, and staging's commands check neither.

**No updates.** A production build runs the JavaScript it was built with until its store brings a newer build: `expo-updates` is linked but
switched off in the native config, so it contacts no server and `Updates.isEnabled` is false (the developer screen then shows no update, channel
or runtime version). Every change to the app therefore reaches production's phones as a new store build, native or not. Turning updates on
later is a native change, and so a new build too.

**What the build shows.** It is a store build of the production environment, so the release table (`src/release.ts`) leaves out: the Hub, pod
apps, phone calls and the voice clone, the list of plans and prices, "Remove and lock out" and the numbers your Sylo may call. What belongs
to a linked computer it shows as staging's build does (Remote, computer use, your Mac, a Sylo on a computer, the Chrome extension): production's
edge takes a device host that proves itself. It takes no dev token and no sign-in but the backend's own.

**Before the first build,** a maintainer has in place, each by name:

- **Apple.** The app ids `im.sylo.app` and `im.sylo.app.NoticeService` with Push Notifications and Associated Domains, and `link.sylo.im`
  serving the Apple file for them. The distribution certificate, the App Store provisioning profiles and the App Store Connect API key are the
  ones EAS already keeps for `im.sylo.app` ([`docs/ops/secrets.md`](../../docs/ops/secrets.md#ios-signing)): EAS keeps them per app id, not
  per profile. **TestFlight's automatic distribution:** the staging builds made before staging had an id of its own went to this same App
  Store Connect app, so a group of it that takes new builds automatically hands a production
  build to those testers as soon as Apple has processed it. Nothing in the script or in `eas.production.json` can turn that off or check
  it: it is a setting of each group in App Store Connect, and with it off staging's TestFlight builds are added to a group by hand too.
  **Its own counter:** a production build takes its version (`app.json`) and its build number from EAS's counter for `im.sylo.app`, which
  the staging builds made before staging had its own id took from too, so it goes on from their last number; staging's builds now count for
  `im.sylo.app.staging`, from 1.
- **Google Play.** The upload key as the package's keystore in EAS, and the Play service account for EAS Submit, both as for `play` builds; a
  draft on internal testing needs no production-track right, promoting it does.
- **Firebase.** Production's own project with an Android app for `im.sylo.app`, and no test phone numbers. iOS needs no Firebase file: its
  notifications come through APNs.
- **EAS** (project `sylo-cloud`, environment `production`, which staging's builds read too, so every name here is production's own and
  staging's variables stay as they are): `PRODUCTION_GOOGLE_SERVICES_JSON`, a file variable with secret visibility, holding production's
  `google-services.json`; and `PRODUCTION_GLITCHTIP_UPLOAD_TOKEN`, secret, a `project:releases` token of production's GlitchTip. And no
  `EXPO_PUBLIC_*` variable in that environment: EAS hands an environment's variables to every build that names it, and the script cannot see
  them. Three the app still reads stop a production build as its config resolves (`PRODUCTION_REFUSED_SETTINGS` in `app.config.ts`:
  `EXPO_PUBLIC_SYLO_API_URL`, `EXPO_PUBLIC_SYLO_PROBE`, `EXPO_PUBLIC_SYLO_PERF_BUSY`); for any other, the list of names is the check.

  ```sh
  eas env:set --name PRODUCTION_GOOGLE_SERVICES_JSON --type file --value <path to the file> --visibility secret --environment production
  eas env:list --environment production
  ```

- **Where the script runs.** `EXPO_TOKEN` (an Expo access token for the project), `EAS_CLI_VERSION`, `EXPO_PUBLIC_SYLO_RELEASE` (the full
  commit id), `EXPO_PUBLIC_GLITCHTIP_DSN` (the DSN of production's GlitchTip project for the app, or empty), and `PLAY_SUBMIT` (`true` to have
  EAS upload Android's). Nothing else of the app's build settings: the script refuses every other `EXPO_PUBLIC_*`, `SYLO_APP_*` and `SYLO_DEV_*`
  value, a backend or edge address among them.

**Build and submit.** One workflow starts this build, `app-production.yml`, and only by hand from a `prod-*` tag: **Actions →
app-production → Run workflow**, the tag as the ref, and the platform (`ios`, `android` or `both`). Its job holds production's Expo token,
which makes it a way into the `production` environment, the second of two; what it refuses, what it reads and who may start it are in
[`docs/ops/ci.md`](../../docs/ops/ci.md#productions-phone-builds). It does steps 1 and 2 for the tagged commit; 3 and 4 stay a
maintainer's:

1. The crypto core's libraries for the platform, after the crate gates: `tools/ci/rust.sh gates`, then `tools/ci/rust.sh mobile android
   release` or, on a Mac, `tools/ci/rust.sh mobile ios release`.
2. From `apps/app`: `scripts/eas-ship.sh build ios production`, or `scripts/eas-ship.sh build android production`. The summary names the
   build's version and number, as a review build's does.
3. **iOS.** EAS uploads the build to App Store Connect once it's built. Answer its export compliance questions (step 3 of
   [Ship a TestFlight build](#ship-a-testflight-build)), add testers to it by hand if it is to be tried first, then on the **App Store** tab add
   the build with that number to the version and submit it for review, with manual release chosen.
4. **Android.** With `PLAY_SUBMIT=true` EAS uploads the bundle to Play's internal testing as a draft; otherwise upload the `.aab` from the
   build's page there by hand. In Play Console, roll the draft out to internal testing to try it, then **Promote release** to the track
   Google reviews and send it for review from **Publishing overview**, with managed publishing on so approval releases nothing.

## Signing in, and this device

- **Email:** the backend emails a six-digit code; the session's secret is kept on the device (the Keychain or Keystore, the browser's local
  storage on the web), and its short-lived tokens stay in memory, renewed from it. The connection offers the edge token alone.
- **Dev tokens:** where the edge takes them (local), "Use a dev token" stands in for sign-in.
- **The phone check:** on the web, in staging builds given the project's key, a user the backend has no verified phone for
  goes on from the email code to a code texted to their phone, through Firebase's Identity Toolkit REST API with Google's reCAPTCHA v2 (no
  Firebase SDK). The ID token it ends with goes straight to the backend (`POST /auth/phone`); Firebase's refresh token is dropped. Google's
  phone check doesn't run on `localhost` except with the project's test numbers, and each web host must be one of the project's authorized
  domains. Phone builds skip the step: Firebase's check on a phone needs its native SDK, and the backend lets an account through without a
  verified number, so a phone signs in by email alone.
- **This device:** a user has no account, and so no Sylo to reach, until a device enrolls. The app enrolls itself through the crypto core:
  as WebAssembly in the page on the web (`/sylo_crypto.wasm`, which an export also serves named by its contents under `/assets/crypto/`, the
  name its page fetches, in `<meta name="sylo-crypto">`; `pnpm build:web` and `pnpm web` copy it from `crypto/wasm/dist/wasm`, built
  by `tools/ci/rust.sh wasm shipped`), natively on phones (`@sylo/crypto-mobile`). `src/core/device/crypto.ts` and `crypto.native.ts` are
  the seam; Metro takes the second for iOS and Android. It makes a device, names its identity in the sign-in, posts its genesis and
  registers it as `web`, `android` or `ios`.
  - **On phones** the device's keys are the phone's own (`modules/sylo-keys`, Swift and Kotlin, reached through
    `src/core/device/platform-keys.native.ts`): a background key that signs sessions, request proofs, renewals and cancels without a prompt,
    a biometric key bound to the current biometric set and a passcode key that approvals and routines are signed with after Face ID or the
    fingerprint sheet (the passcode key when biometrics aren't set up or changed), all P-256 keys in the Secure Enclave, StrongBox or the
    TEE, used by an alias. What the device keeps between launches (the account's root key, its id, its keys' public halves) the core seals to
    a fourth key, the vault key, and the phone keeps the sealed bytes this device only (the Keychain, or Android's no-backup files); the
    device store holds only the keys' tag and the account's heads. No key reaches JavaScript: the core prepares what each key signs and
    checks what comes back. A simulator's keys, and an Android emulator's in a staging or local build, are software keys; a production
    build takes none. A phone that kept a dev device's file before this moves to its own keys the next time it reaches the backend: the
    core makes a new device of the same account, a head adds it, and the file is deleted.
  - **The Emergency Kit saved for the person** (`modules/sylo-kit-store`, Swift and Kotlin, reached through `src/core/device/platform-kit.native.ts`
    and `src/core/recovery/kit-store.ts`): one item per account (the account's id, never the email) holding the 24 recovery words, in iCloud
    Keychain on iOS (a synchronizable generic-password item, while the phone is unlocked) and Google Block Store with cloud backup on Android. A
    `Recovery` carries it as `kit` where the phone has a store (the web and the desktop app have none, so no "Save it for me" there). The
    Kit screen saves to the account first and to it after (so it never holds words the account may not have taken: a failed or refused save
    writes nothing to it, a lost answer is checked against the wrap the account serves, words already taken are not sent again on a retry, and a store that can't be read or backed up is never written: any saved Kit is removed instead), the join screen offers it when it holds one for the session's account, new words the person keeps again replace it
    (a plain "I've saved it" never writes to it; saying no removes it once the new words are saved), and deleting the account deletes it (removing a device does not: the item is synced to the person's other phones). The module also sets Android's
    `FLAG_SECURE` while words or the offer are on screen.
  - **On the web** it's the core's dev device: its file, keys in the clear, is kept in the browser's local storage, and production refuses
    dev devices.
  A build that can't run the core (a browser without WebAssembly, a phone build without the native modules, a phone with no passcode or
  biometrics set up) signs in without enrolling.
- **Recovery words, and more devices on one account** (`src/core/recovery`; backend API spec, rules 95 to 98): a device on the account makes
  24 words, offered once after consent where the account has none and from Settings, General, Recovery words any time; it shows them once and
  saves only their wrap, sealed by the core, once the person says they wrote them down. New words replace the old ones. A device that signs in
  to an account another device started isn't on it (`standing.ts` compares its chain's account with the one its edge token names): it asks for
  the words (`/join`), fetches the chain and the wrap, has the core open the wrap and sign a head adding it (on a phone, with keys the phone
  makes for it), keeps the account's heads, and goes on to the same Sylo and conversation. The words are kept nowhere: not in a store, a log, an error event or a request.
- **The Unlock Log** (`src/core/unlock-log`; backend API spec, rules 64 to 78; key release spec, rule 37): each intent the device signs is
  appended as an `intent` entry, and the `seq` and hash the backend answers are kept. `useUnlockLog` reads the whole log the first time a
  screen shows it, then what's new every half minute and whenever your Sylo lists a new receipt head. The core checks each page with
  `verify_log` against the device's log pin and the hashes it kept (a failing log is shown as its failure alone), opens each entry with a
  `core` secret, judges carried pins, and checks the key-release Worker's receipts with the build's key set; the hook says each entry's
  event, device, routine and scopes, marks the suspect ones (rule 78), and compares the receipts with the head and storage start `routines`
  lists: not yet logged, missing after ten minutes, a restarted chain, or uncheckable in a build without the key set. A read that fails says
  why (the backend not reached, this device's store, or the crypto core), and a refused one keeps nothing of the checks before it; `refresh`
  settles once the read it asked for is done. A fork names its entry and two hashes and, when a device's checkpoint showed it, whose key
  signed that and when a head stopped listing it; the person can set a key no head lists any more aside on this device (`setAside`), and
  the rest of the log is checked. Entries sealed to a `core` epoch since dropped still open. It keeps only hashes, key ids, counts and
  times. Settings, General, Unlock Log
  is the screen (`src/features/unlock-log`): the checks first, then the entries by day, each opening in place to every field the core gave,
  with what is suspect marked by colour, a glyph and the core's words. A fork is drawn with the checks, never folded: what was found, the two
  hashes, and the control that sets the key aside where the core allows it, for good; the checks say from then on that it was. Its sentences are the core's (`words.ts`), its own few words are in
  `copy.ts`, and entries the half-minute read brings wait behind a count so the list never moves while it is read. A signed-in build feeds it
  from `useUnlockLog` (`live.ts`), the sample-data build from `sample.ts` (`/settings/unlock-log?log=` for each state).
- **Data controls, and Download your data** (`src/features/settings/data`, `src/core/export`): the rows over Mepedia (Import memory, What
  Sylo keeps, Export your notes, Forget everything, each only where Mepedia draws the page it opens), Delete account, and "Download your
  data": the whole account as one ZIP made on this device. The device lists every kind of record the backend keeps, a page at a time (backend
  API spec, rule 45), opens each with its own keys, and writes the files as it reads, never holding the account whole: the conversation (each
  side chat in its own file, in reading order, with the reactions and titles your Sylo shows), the notes as Mepedia's export writes them,
  the setting for what your Sylo keeps, its name and look, connections as labels only, routines and runs as your Sylo shows them, the devices,
  the Unlock Log as the device checked it, JSON lines of each, and a manifest. An erased side chat is never in it (client protocol, rules 63,
  64 and 68), nor any key, wrap, deposit, intent or token. `src/core/export/record-map.ts` names every record kind the edge seals and what
  the export does with it; its test reads the edge's sources and fails on one it doesn't name. The row counts records read of about how many,
  with Cancel, then hands the file to the share sheet (a download on the web); the cache folder it was written to is emptied on every way out,
  and when a session starts or ends. The sample-data build hands over its samples through the same row.
- **Reactions** (client protocol, rules 69 to 73): the ones the person puts on their Sylo's messages from the hold menu go to their Sylo,
  which keeps them as it keeps the conversation (sealed, for an account) and shows them on every device. This device shows one at once and
  sends it again after each sync that doesn't show it back. Ones earlier builds kept only on this device (MMKV's `sylo.reactions`) go up once
  a sync is over, then leave the device. Your Sylo's own reaction to one of the person's messages (rules 121 to 124) reaches the thread
  beside theirs, never as theirs (`syloReaction` on the person's item in `core/chat/thread.ts`), and shows as a chip on the person's bubble:
  only shown, never theirs to change, said in the bubble's label, and told to a screen reader when it lands on their latest message. The
  sample chat's Sylo (`EXPO_PUBLIC_SYLO_MOCK=1`) reacts to a short thanks or "ok" in place of a reply.
- **A reaction's chip** (`features/chat/reactions.tsx`; its numbers and rules in `reaction-chip.ts`) is one small thought bubble for both:
  on the bubble's top corner away from whoever sent it, standing mostly above the bubble, with two dots trailing off. The person's own is
  in their bubbles' colour and takes a tap to take it back; your Sylo's is in its bubbles' grey. It is drawn over the row above, in the free
  space beside that row's last bubble, and nothing moves. Only when it would touch what is above (a time, the words a reply answers, a
  card, a bubble that reaches under it) does its own bubble move down to make room, in one move. Each row says what ends it
  (`row-foot.ts`) so the row under it can tell, before it first paints; a row not measured yet counts as in the way. On the web the list
  clips a row's painting to its box, so a row showing a chip is let out of that (`cell-overflow.web.ts`).
- **New messages, read out:** each message of your Sylo's that lands, and its reaction, is said to a screen reader as it arrives. On the
  phones through AccessibilityInfo; on the web, the desktop app's window included, where React Native's announcement does nothing, through
  a visually hidden live region (`src/core/platform/live-announcer.ts`: polite for news, an alert for what must be heard now, lines let go after ten
  seconds), which VoiceOver, Narrator and Orca read in the Mac's, Windows' and Linux's web views.
