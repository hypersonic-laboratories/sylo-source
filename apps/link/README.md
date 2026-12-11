# Link Worker

The link host's Worker ([`docs/specs/pairing-code/v1.md`](../../docs/specs/pairing-code/v1.md), rules 12 to 14): a pairing QR holds
`https://<link host>/p#<code>`, and this Worker serves that host, `link.staging.sylo.im` on staging and `link.sylo.im` in production. It's
small and public, apart from the web app and the marketing site, and it holds nothing.

- **`/.well-known/apple-app-site-association`:** the iOS app (the Apple team's ID and `im.sylo.app`) handles `/p`, so a phone with the app
  opens a pairing link in it, fragment included (universal links).
- **`/.well-known/assetlinks.json`:** the Android app `im.sylo.app`, signed with one of the configured certificates, handles this host's links
  (verified app links). The app's own intent filter asks for `/p`, `/i` and `/g` (from the build that handles invite links on).
  On the staging host alone, both files also name the staging app (`im.sylo.app.staging`, what a staging build is) and Sylo Dev
  (`im.sylo.app.dev`), which both talk to staging, with the same team and certificates, after `im.sylo.app`, which stays: the staging builds made
  before staging had its own id are still installed and still open its links (`appIdsOn`, `src/config.ts`). The fingerprints are one list for
  every package of the host, so staging's `ANDROID_CERT_SHA256` holds the upload key's and Play's app signing key's for `im.sylo.app` and, beside
  them, the ones `im.sylo.app.staging` is signed with (its own Play app has an app signing key of its own).
  For an Android Sylo Dev to verify, its signing certificate's fingerprint is one of the configured ones. A configured fingerprint verifies every package of the host, so list only keys the team or its Play account holds, never one every machine shares. Sylo Dev builds are signed today with the stock React Native debug key, which every prebuild carries: it must never be listed, so until Sylo Dev has a signing key of its own, Android does not verify its links (they open the link page). An iOS Sylo Dev carries the Associated Domains entitlement for the host, so its App ID (`im.sylo.app.dev`) needs that capability to sign.
- **`/p`, the link page,** for a phone or computer without the app: an iPhone or iPad is sent to the iOS store and an Android phone to Play,
  each with a `Location` ending in an empty fragment (`#`), so the browser carries no code on to the store; any other browser gets a page with
  the downloads and the line that a code works for under a minute. It runs no script (its `Content-Security-Policy` allows none) and reads no
  fragment, which a browser never sends anyway.
- **`/i` and `/g`, an invite link's page** (the people spec, rules 21 and 22): every browser, a phone's included, gets a page with the
  downloads and "open this link again", never a redirect, since a store would drop the link and the invite is its fragment. A group's link
  (`/g`) says so. No script, the same `Content-Security-Policy` as `/p`'s, no fragment read. Apple's file doesn't name these paths yet: it
  does once the app build that handles them is the oldest a store offers.
- **`/download` and below, the desktop downloads** ([Downloads](#downloads)): the same Worker, on the link host and, below the public
  site's own page, on `sylo.im/download/*`, a route made on the zone by hand
  ([`docs/ops/cloudflare.md`](../../docs/ops/cloudflare.md#the-public-sites-download-routes-made-on-the-zone-by-hand)).
- **`/voices/<voice>.mp3`, the call voices' samples** ([Voice samples](#voice-samples)): from the same bucket, for Settings › Phone calls.
- **`/c.js` and `/c`, the public site's page views** ([Page views](#page-views)).
- **Everything else** is 404, and a method other than `GET` or `HEAD` on a route is 405.
- **Logs:** one line per request, `{"event":"link","route":…,"status":…,"redirected":…}`, the route a fixed name: never a path, a query or a
  `User-Agent`. A download route's 503 adds `"failure"`: `store` (the bucket failed) or `unreadable` (it holds what the layout can't read). No invocation logs, and query strings are dropped from what Cloudflare keeps beside a line.

The phone builds claim the host: `apps/app/app.config.ts` gives each its own environment's host alone (`LINK_HOSTS`), as an Associated Domain
on iOS and a verified app-link intent filter for `/p`, `/i` and `/g` on Android.

## Configuration

Every value is public (the files and redirects publish them) and none is in the repository: the deploy passes each environment's as vars
(`wrangler deploy --var`), from the GitHub environment's `LINK_*` variables ([`docs/ops/cloudflare.md`](../../docs/ops/cloudflare.md)). A
value unset or unreadable is left out: its file isn't served (404), a phone without its store gets the page, and the page lists only the
downloads that are set. A changed variable reaches the Worker only with a deploy: on staging, a run of the `deploy` workflow started by hand
always deploys it, while a push deploys it only when its files changed; production's deploy (a `prod-*` tag) deploys it every time.

| Var | GitHub variable | What |
|---|---|---|
| `APPLE_TEAM_ID` | `LINK_APPLE_TEAM_ID` | The iOS App ID's prefix, the Apple team's ID: ten capitals and digits |
| `ANDROID_CERT_SHA256` | `LINK_ANDROID_CERT_SHA256` | The SHA-256 fingerprints of the certificates installed Android builds are signed with (`AB:CD:…`, 32 bytes), separated by commas or spaces. All or none: one that can't be read leaves the file out |
| `IOS_STORE_URL` | `LINK_IOS_STORE_URL` | Where an iPhone or iPad without the app goes: a testers' route until the app is listed, then its App Store page. `https`, no fragment |
| `ANDROID_STORE_URL` | `LINK_ANDROID_STORE_URL` | Where an Android phone without the app goes: Play's internal testing route until the app is listed, then its Play page |
| `DESKTOP_DOWNLOAD_URL` | `LINK_DESKTOP_DOWNLOAD_URL` | The desktop app's downloads, this host's own `/download`: set only once a signed release is on offer there |

One more variable is a switch, not a var: `LINK_DOWNLOADS` = `on` deploys the environment with its downloads' bucket bound, once the bucket
exists ([Downloads](#downloads)).

## Downloads

The desktop app's downloads, from the environment's R2 bucket (`DESKTOP_DOWNLOADS`: `sylo-desktop-staging`, `sylo-desktop`), which the
release workflow writes and this Worker only reads, through `get` and `head` ([`src/download.ts`](src/download.ts)). An environment has the
binding only once its bucket exists ([`docs/ops/cloudflare.md`](../../docs/ops/cloudflare.md#the-desktop-downloads)); without it, or with
no release promoted, the page says "Coming soon" and the rest is 404.

| Address | What | Cache |
|---|---|---|
| `/download` | The page: the installer for the computer asking first (Chrome's `Sec-CH-UA-Platform`, else the `User-Agent`), with version, system requirements, size and SHA-256; the other systems under "Other systems"; a phone or an unknown computer gets them all. Each system says how it updates (Mac and Windows update themselves, the Linux AppImage does, the .deb tells you when a new version is ready and takes you to the page to download it), Windows gets one line on SmartScreen, Linux the GPG key and a verify command once the release's sums are signed, and a staging build's version (`X.Y.Z-staging.N`) is called a test build in one line. No script, `Content-Security-Policy` as `/p`'s, `noindex` except on `sylo.im` | `no-cache`, varies by both headers |
| `/download/mac`, `/download/windows`, `/download/linux` (the AppImage), `/download/linux/appimage`, `/download/linux/deb` | 302 to that installer in the release on offer; 404 when it has none. Either answer is readable from any page (`Access-Control-Allow-Origin: *`): the site's download page asks, from its own origin, which systems have one | `no-store` |
| `/download/desktop/latest.json` | The Tauri updater's feed for this channel, passed on as the bucket holds it once it reads as one (a version and at least one system); `ETag` and `304` | a minute, then revalidated |
| `/download/desktop/releases/<version>/<file>` | A release's file, only for a name the layout has; `Range` (one range) and conditional requests; installers and signatures as attachments | a year, `immutable` |
| `/download/home/<version>/<file>` | Your Sylo's runtime component, which the desktop app downloads on a Mac or a PC that hosts your Sylo, in two groups: the Mac's `workerd-darwin-arm64.gz` and `workerd-darwin-x64.gz`, each with its `.sig`, and `SHA256SUMS`; Windows' `workerd-windows-x64.gz` with its `.sig`, and `SHA256SUMS-windows`; only those names. `Range` and conditional requests as a release's files | a year, `immutable` |
| `/download/keys/sylo-release.asc` | The Linux release key, from [`src/release-key.ts`](src/release-key.ts); 404 while none is committed | an hour |

**The bucket's layout,** as the release workflow writes it ([`src/release.ts`](src/release.ts) holds the names):

```
desktop/current.json                 the release on offer: a copy of its release.json, written by promote
desktop/latest.json                  the updater's feed (Tauri's static JSON, a "platforms" entry per system)
desktop/releases/<version>/          <version> is X.Y.Z, or X.Y.Z-staging.N on staging
  Sylo_<version>_universal.dmg            Sylo_<version>_universal.app.tar.gz(.sig)   the Mac's, and its updater's
  Sylo_<version>_x64-setup.exe(.sig)      Windows's, which the updater also installs
  Sylo_<version>_amd64.AppImage(.sig)(.asc)   Sylo_<version>_amd64.deb(.asc)   Linux's
  SHA256SUMS  SHA256SUMS.asc  release.json
home/<version>/                      your Sylo's runtime component, <version> workerd's (1.20260926.1), each group published once
  workerd-darwin-arm64.gz(.sig)   workerd-darwin-x64.gz(.sig)   SHA256SUMS     the Mac's
  workerd-windows-x64.gz(.sig)    SHA256SUMS-windows                           Windows'
```

Whatever the bundler names them, they're uploaded under these names. `release.json` (and so `current.json`) is
`{"version":"1.4.0","downloads":{"mac":{"size":<bytes>,"sha256":"<hex>"},"windows":…,"linux-appimage":…,"linux-deb":…}}`, listing only the
downloads the release has; other members are left alone (the release workflow adds `"windowsSigned":false` when Windows' setup carries no
Authenticode signature, which the page doesn't read). A manifest any part of which can't be read makes the page 503 rather than show a
wrong sum. Production's releases have no Linux files for now ([`docs/ops/desktop-release.md`](../../docs/ops/desktop-release.md#linux-on-production)):
its page tells a Linux machine Linux is coming soon, links no Linux file, and `/download/linux` answers 404.

**The Linux key.** The owner makes it offline and hands over the public half (`gpg --armor --export <fingerprint> > sylo-release.asc`).
Paste that file's text into `RELEASE_KEY_ARMORED` in [`src/release-key.ts`](src/release-key.ts), whole; the page then names the
fingerprint, computed from the key itself, and its test fails if the text isn't one v4 public key block. The key is in the repository, not
the bucket, so whoever can write to the bucket can't swap it.

## Voice samples

One short MP3 for each of your Sylo's twelve call voices (`aster`, `hazel`, `linden`, `rowan`, `robin`, `finch`, `sage`, `cedar`, `moss`,
`wren`, `alder`, `heron`), the call's opening said in that voice, which the app plays as you choose a voice in Settings › Phone calls. They
live in the downloads' bucket at `voices/<voice>.mp3` and are served at `/voices/<voice>.mp3` ([`src/voices.ts`](src/voices.ts)), read-only
like the downloads: only a name on the fixed list reaches the bucket, and anything else under `/voices` is 404.

| Address | What | Cache |
|---|---|---|
| `/voices/<voice>.mp3` | The sample, `audio/mpeg`, with its `ETag` and `304`; readable from any page (`Access-Control-Allow-Origin: *`), as the web app fetches it; 404 for a voice the bucket has none of | an hour |

**Making them:** `pnpm voices:samples` (or `pnpm voices:samples hazel` for one) asks Telnyx's text-to-speech for each sample in the exact
voice staging's calls speak in (`apps/edge/wrangler.jsonc`, `CALL_VOICES`), checks it's an MP3 of the opening, and uploads it to staging's
bucket with wrangler; `--no-upload` keeps them on this machine instead. Staging only: production's bucket holds none.

## Page views

The public site counts its visitors here, first party and with no cookie, storage or third party. A page includes one line, which loads from
the host that serves it (`sylo.im` in production through the routes `sylo.im/c` and `sylo.im/c.js`, made on the zone by hand when the
counts are wanted, `link.staging.sylo.im` on staging):

```html
<script defer src="https://sylo.im/c.js"></script>
```

The snippet ([`src/collect-script.ts`](src/collect-script.ts), about 500 bytes, cached a day) posts one small JSON body to the `/c` beside it.
The Worker ([`src/views.ts`](src/views.ts), the only code that writes the dataset) validates every member again and writes one Workers
Analytics Engine data point: `indexes: [visitor]`, `blobs: [page, referrer domain, utm_source, utm_medium, utm_campaign, screen bucket]`,
`doubles: [1]`, to the binding `VIEWS` (dataset `sylo_views` in production, `sylo_views_staging` on staging).

- **Counted:** the page, only if it is on the fixed list in [`src/paths.ts`](src/paths.ts) (any blog post is `/blog/*`, anything else `other`);
  the referring site's hostname; each campaign tag lowercased, up to 32 characters of `a-z 0-9 . _ -`, else `other`; the width as `<600`,
  `600-1024`, `1024-1600` or `1600+`; and a visitor hash.
- **Never counted or kept:** the query or fragment of a page, a referrer's path, the address, the User-Agent, a cookie, a language or any id. The
  visitor is the first 32 hex digits of SHA-256 over the day's salt, the address and the User-Agent, and is the dataset's one index. The salt is
  random, made by the day's first view in a Durable Object named for the UTC date ([`src/day-salt.ts`](src/day-salt.ts)) and deleted by its
  alarm when the day ends, so a visitor cannot be followed from one day to the next, even by us. Unique visitors are therefore per day.
- **Not counted at all:** Do Not Track (`DNT: 1`), Global Privacy Control (`Sec-GPC: 1`), a User-Agent containing `bot`, `crawl`, `spider`,
  `headless` or `preview`, and a beacon whose `Origin` is not the Worker's own host or `sylo.im`. The beacon always answers 204 and sets no cookie.
- **Logs** hold the route and status only (`views-script`, `views-beacon`).

## Run it locally

`pnpm --filter @sylo/link dev` serves it at `http://localhost:8787`, with no configuration: both files 404, the page lists nothing and
`/download` says "Coming soon". The downloads read a bucket wrangler simulates on this machine (`sylo-desktop-local`): fill it with
`pnpm --filter @sylo/link exec wrangler r2 object put sylo-desktop-local/desktop/current.json --file <manifest> --local`, and the files the
manifest names the same way. Pass
values as the deploy does, for example `pnpm --filter @sylo/link exec wrangler dev --var IOS_STORE_URL:https://apps.example.com/app`, and ask
as a phone with `curl -i -A "iPhone" http://localhost:8787/p`.

## Tests

`pnpm exec vitest run --project "link (workerd)"`: the Worker in workerd, configured as `vitest.config.ts` says, and without a value or with
one it can't read; the downloads on the simulated bucket, filled as the release workflow would, empty, unbound, unreadable and failing. `tools/src/link-config.test.ts` holds its config and the phone builds' claims to the hosts, and `tools/src/deploy/link.ts`
checks the deployed host after each deploy.
