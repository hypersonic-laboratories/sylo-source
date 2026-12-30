# Key page

A web device's keys, on an origin of their own (crypto objects spec rules 247 to 259, backend API rule 147, client protocol rules 916 to
918). The app embeds this page as a cross-origin frame and asks it things over `postMessage`; the page holds the device's secrets, sealed at
rest under the person's passkey, and gives the app states and public keys, never a secret. A script on the app's origin can't read them, and
can't make a presence signature a verifier accepts, since the passkey's assertions name this origin.

| Environment | Key page | Relying party id | App that may frame it |
|---|---|---|---|
| production | `https://keys.sylo.im` | `keys.sylo.im` | `https://app.sylo.im` |
| staging | `https://keys.staging.sylo.im` | `keys.staging.sylo.im` | `https://app.staging.sylo.im` |
| preview, local | the build's `KEY_PAGE_ORIGIN` | its host | the build's `APP_ORIGIN` |

On production and staging the page's `frame-ancestors` also names HQ (`https://admin.sylo.im`, the team's dashboard behind Access), which frames
the app: a browser checks every ancestor. HQ can't read the page or talk to it; the page answers only the app. Inside HQ every ceremony
runs in the page's own window (below), since a framed assertion counts only under the app's top origin.

The page calls the backend and the edge itself (the join's pairing, the device's registration, its scope wraps, a retire), so nothing it
sends or receives (the pairing code, its shares, ticket and boxes, the session) ever passes through the app's origin. Its policy's
`connect-src` names exactly those two origins beside its own: production's are fixed by the spec, staging's edge is, and staging's backend
comes in at build time (`--api`, the same address the app's own staging build is given); a preview or local build names both.

## What is here

- **The Worker** (`src/main.ts`): serves the page at `/`, the build's two files by their hashed names, and `/sw.js`, `/manifest.json`
  and `/manifest.sig` (GET and HEAD), from its assets binding, and nothing else, with the headers of `src/headers.ts`: a policy that runs
  only the page's own script and the crypto core's WebAssembly, requires Trusted Types (one policy, `keys-sw`, for registering `/sw.js`),
  fetches only from its own origin (the module, the manifest), the backend and the edge, and lets only the app frame it (alone, or inside HQ); COOP `same-origin`,
  CORP `same-site`, `no-referrer`, and a Permissions-Policy that grants the passkey alone. The page is never cached; a hashed file is kept
  for a year, since its content can't change under its name. Without its origins configured it answers 503, and without a build 503 too.
  One log line a request: the route's fixed name and the status.
- **The build** (`build.mjs`): bundles the page's script (`src/page/boot.ts`, which hands the browser's globals to `src/page/start.ts`) and writes `dist/`: `index.html`, which names the script with its SRI hash; `page.<hash>.js`, which carries the deployment's origins and the page's styles (`src/page/page.css`, adopted as a constructed stylesheet: the policy allows no inline style, and the signed release stays four files) and fetches `core.<hash>.wasm` checked against its own SRI hash;
  `sw.js`, the service worker, when the build pins release keys (`keys/<env>.json` or `--release-keys`); and `release.json`, every file's
  path and SHA-256, which the release tool signs (SIGNING.md). Deterministic: the same sources and module make the
  same bytes. `--env production` takes the spec's origins; `--env staging` takes them and `--api <backend origin>`; `--env preview|local` takes
  `--key-page`, `--app`, `--api` and `--edge`. The bundler is
  this package's own: `esbuild` is a devDependency at an exact version the lockfile pins, imported by name (nothing in the environment swaps
  it), and the module is the package's release build unless `--wasm` names one.
- **The script** (`src/page/start.ts`, run whole by `start.test.ts` against stand-ins for the browser): runs only on the key page's own
  origin: in the app's frame, and, at the top level, only at `/ceremony` with a 32-hex nonce in its address (the ceremony window below).
  It listens from its first moment; requests that come while the module loads wait for it, and are `damaged` if it never does (a module off
  its hash fails the fetch itself; `start.test.ts` holds that the fetch carries the build's hash). `freeze` is listened for on the document,
  where Chrome fires it (it doesn't bubble to the window); `pagehide` on the window. The bundle keeps `@sylo/protocol/jitless` (build.mjs
  marks it as having side effects), so the route schemas parse without the compiler the page's policy forbids.
- **The signed release** (`src/release/`, `src/sw/`, SIGNING.md): the manifest, Ed25519 under a release key kept offline, and the service
  worker that serves the page only from a release a pinned key signed, newer than the one it holds, every file matching its hash. The tool
  `src/release/cli.ts` makes a key (`keygen`) and signs a build (`sign`) offline, and checks a signed build anywhere (`verify`). A build with
  no pinned key has no service worker, and the page refuses a vault-holding device (`unsigned`); SIGNING.md has the ceremony that makes a key, and
  what the service worker can't refuse.
- **The store** (`src/page/store.ts`): the origin's IndexedDB, database `sylo-keys` (version 2), one object store by name, holding byte
  strings and, for the background key, one non-extractable WebCrypto key. A join's names are written in one add-only transaction, so a join
  is stored whole or not at all, and a late write of an old join can't replace a newer one; only the head, the sealed session and scopes and
  the like (`REPLACEABLE`) are rewritten in place. Every open, read and write has a deadline (10 s) and fails with its own `StoreError` (never
  a browser's `AbortError`, which the page would take for the person's cancel). When the database is deleted or upgraded by another tab, or
  closed by the browser (site data cleared, evicted), the store says so and the page locks; a late connection from an open that was given up
  on is closed. A sign-out wipe deletes the whole database. `store.test.ts` runs it against a fake IndexedDB (`indexeddb.fixture.ts`).
- **The messages** (`src/page/protocol.ts`, `src/page/frame.ts`): version 1, `{ v: 1, id, op }` with `op` one of `status`, `join` (with the
  `label` the phone will show for this computer), `unlock`, `lock`, `touch`, `retire` and `cancel`, each carrying exactly its own members and
  no others; the answer `{ v: 1, id, ok: true, result: { state, device? } }` (`state` one of `empty`, `joining`, `locked`, `unlocked`) or
  `{ v: 1, id, ok: false, code }`. The page also pushes `{ v: 1, event: "state", state }` when its state changes, and asks the app
  `{ v: 1, id, ask: "holds_run", run }`, which the app answers with a `holds_run` request carrying `held` (no answer in 2 seconds is "not
  held"). A message from any origin but the app's, or any window but the page's parent, is ignored and never answered. An answer is built
  from those members alone, so nothing else a result might carry is cloned across.
- **A browser's chats** (`src/page/chats-protocol.ts`, `src/page/chats.ts`; client protocol rule 1176, crypto objects rules 389 and 390, the
  chats spec's rule 55): the closed list of chat ops, each read member by member and answered only while the page is unlocked and holds talk
  secrets (`locked`, or `no_chats`): `talk_numbers` (each held number's `rotations`, `n`, `pk` and `spk`), `talk_open` (up to 100 opens under
  one number: a key set, a message, a group's invite, its names and a member's name, each answered on its own), `talk_make` (a key set, a
  message, an alert, a group's alert, a removal and a card entry that brings the other person's card, under the account's newest card, which
  the page checks on its own chain), `chats_seal` and `chats_open` (a device-cache envelope of the app's store of chats, crypto objects rule 199, sealed and
  opened by the core under the current `vault` epoch for this device's own id and the slot the app names; `unsupported` on a module without
  that seal), and `chat_proof` (a request proof for one of the four routes of the account's own object, and no
  other target). Nothing else is made: no `own` card entry, no chat's first entries, no member entry. An answer carries what was opened or made,
  as base64url, and crosses as plain values only; never `t`, a chat's secret or any key (`chats.test.ts` looks for `t`'s bytes in every message).
- **The join** (`src/page/join.ts`, `src/page/relay.ts`): the person's click turns the passkey on (a fresh random user handle; the PRF over
  the `unlock` salt alone), the sheet shows the pairing code and the person types it on their phone, the phone approves, and a second click
  confirms with the passkey. The page makes every call to the backend and the edge itself (D4); the code, lookup, share, ticket and boxes
  never cross to the app (`code_never_crosses_to_app`). Nothing is written until the phone's transfer has opened and been checked, then the
  whole join is stored in one transaction (`join_writes_nothing_before_transfer`). A staging build that pins no release keys
  is `unsigned` and makes no passkey; a production build that pins none is refused by the build.
- **Ceremonies** (`src/page/ceremony.ts`, `visible.ts`, `sheet.ts`): a passkey ceremony runs in the frame only on a trusted click on the
  sheet's own button after IntersectionObserver version 2 has reported it visible and unobscured for 500 ms, and only while the frame is
  directly under the app with the app as the top-level page (`location.ancestorOrigins` is the app's origin alone, `start.ts`); otherwise (an
  overlay, a browser without the observer or without `ancestorOrigins`, the app inside HQ) it runs in a top-level window of this origin, `/ceremony#<nonce>`, opened on that click, with its own
  button that waits 500 ms of being seen and focused. The two share the origin's storage and a `BroadcastChannel`; the window answers
  only a request that carries its nonce, and the channel carries the credential's raw fields back. A script on the app's origin can open
  neither.
- **Retire** (`src/page/retire.ts`): on sign-out the page signs the device's own retire statement with the background key (while locked or
  unlocked), wipes everything but a `pending-retire` row, and posts the statement to the edge; a post that failed is sent again at the
  next boot.
- **Keys at rest** (`src/page/key-page.ts`, `device.ts`): the device's id in the clear; the credential id, the recipient secret and the scope
  secrets sealed with the crypto core's `RestKey`s (ChaCha20-Poly1305 under HKDF of the PRF output and the entry's id: the `vault` scope's
  secrets under the `vault` purpose, the rest under `unlock`). On a module of core 7 the same output makes a third key, of the purpose `talk`:
  at the unlock the page opens the talk secrets it kept (`sealed-talk`), reads its talk wraps (`get_talk_wraps`), opens each one it doesn't
  hold and keeps it sealed the same way. Once it has held talk secrets, an answer with no wrap at all wipes them and writes `talk-refused`, the
  device's id, after which it takes no wrap for that id again (rule 389); a browser never given chats takes the first wraps it is served, and
  the same browser paired again is a new device, whose id no refusal names. An answer that isn't one (the network, production's `closed`)
  changes nothing. `talk-newest` keeps the highest number of any own talk card that passed `verify_own_talk_card` on the page's chain: no make
  goes under a lower one, after any lock or reload, and only a checked card raises it. At the unlock and before each make the page also reads
  the account's newest talk card itself (`get_person` for its own account, backend API rules 148 and 237; a read stands for 10 seconds),
  checks it the same way and refuses any card older than it; a read that fails, or a card that doesn't pass, leaves the mark alone to refuse, as before. The PRF output is wiped as soon as the keys are derived; they stay in the core
  behind handles and are dropped at lock, the talk handles and every chat secret they opened among them. The background key is a WebCrypto key the page made, not extractable. A key just derived is held only at the end of a ceremony no lock overtook: on a refusal,
  a throw (the store's) or a lock (`locked`), it is dropped. A lock drops it where it stands, even mid-ceremony: the ceremony checks the lock
  after each await and opens nothing after one, and the page is free for the next ceremony at once, however long the store takes. A key is
  held only while the store still names the device it was derived for: the page locks when the store says it is lost, and whenever the
  stored device is missing, unreadable or another's while a key is held (checked at every `status`, `unlock` and `join`), so a store put
  back after a wipe is `locked` and needs the passkey.
- **The idle lock** (`src/page/lock.ts`): 15 minutes without the person's input (1 to 60 by choice), on closing the tab, when the browser
  freezes the page, and on `lock`. The deadline is kept on the wall clock and the monotonic one and checked before every use of the key and
  every touch, so a frozen tab or a computer that slept locks at once on waking; the timer only locks sooner. An unlock lasts 12 hours at
  most whatever the input, since the input is the app's word. The 12 hours is the design's bound for a shared computer ("short unlock"),
  not the longest a browser stays signed in (a "My computer" browser stays signed in for 30 days). `msUntilLock` is the time left to the
  nearer of the idle deadline and that cap, on both clocks, for the step that bounds a session intent by it (rule 917).

## Still to come

1. The page's fill engine (`connection.ts`, `fill.ts`, `records.ts`, `caps.ts`: PR8), and the app's side: the frame, the Devices screen and
   sign-out (PR9b).
2. The web device's operations in the crypto core (`sealRest`, `openRest`, `openScopeWrap`, `prepareWebRequestProof` and the retire
   statement; PR7w, #2248). `core.ts` adapts them; a module without them makes a join `unsupported`.

## In a real browser

`e2e/virtual-authenticator.mjs` runs the page in headless Chrome for Testing with a virtual platform authenticator (the DevTools protocol's
WebAuthn domain, with the PRF): built for local, served by this Worker under `wrangler dev` on a free port it picks (or `SYLO_KEYS_PORT`,
`SYLO_APP_PORT`, `SYLO_API_PORT`, `SYLO_EDGE_PORT`, `SYLO_INSPECTOR_PORT`), framed by a stand-in for the app on another; it checks that what
answers on the key page's port is the build it just made. `e2e/stand-in.mjs` is the backend and the edge (one process, two ports): the
unit tests' relay and scripted phone over HTTP, the phone reading the code the sheet shows and approving it with the real crypto core
(it loads the repository's TypeScript, so Node 22.18 or newer, or any Node that strips types, with `--conditions=@sylo/source`, which the run
passes). The run joins through the sheet (two clicks, each in its own words, the stand-in backend getting `put_device` with platform `web`),
reloads and unlocks with exactly one assertion and one salt, idle-locks on a fake clock, locks on a `freeze` fired at the document as Chrome
fires it and on a persisted `pagehide`, locks when another tab deletes its database or the site's data is cleared (and stays locked when the
old rows are put back), refuses a module or script off its hash, takes the `/ceremony` window when an overlay covers the frame and shows the
same rows to the frame and the window, retires (the edge gets a statement the core verifies as a device's retire, and the storage is empty),
gives `no_prf` to an authenticator without one, does nothing as a top-level page, and holds to its content policy (a fetch to another origin
and a string into a DOM sink are each refused and reported). It needs a module with PR7w's operations. A run that hangs fails at its
deadline (`SYLO_DEADLINE_S`, 300) and cleans up. It isn't in CI, which has no browser; run it by hand:

```sh
SYLO_CHROME=<Chrome for Testing> SYLO_PLAYWRIGHT=<playwright-core's index.mjs> \
  SYLO_WRANGLER=<wrangler's bin/wrangler.js> node apps/keys/e2e/virtual-authenticator.mjs [--out result.json]
```

`e2e/release.mjs` does the same with a test release key pinned (one made from a label, which no staging or production build pins): the first
load takes signed release 1, the next is served by the service worker, an unsigned change on the server isn't run, a newer signed release is
taken, an older one is refused, and a signed release with a module off its hash is refused. Same variables, same ports.

## To deploy

Staging deploys from `.github/workflows/deploy.yml`, in the job that deploys the web app (the app frames this page, so they ship together,
the page first). The job builds with the module CI's rust job handed on and the backend the app's own staging build uses
(`node build.mjs --env staging --api "$API_ORIGIN" --wasm <module>`; the host is a repository variable, in no file), checks that
`dist/release.json`'s `environment`, `keyPage` and `app` are those of the Worker's `ENVIRONMENT`, and runs
`wrangler deploy --config apps/keys/wrangler.jsonc --env staging --var API_ORIGIN:<the backend>`. Once a release key is pinned
(`keys/staging.json`), it deploys only a build whose signature is committed under `releases/staging/` and verifies with no key
(`cli.ts verify`): a build nobody signed is not deployed and the live page stays the last signed release (SIGNING.md, "Signing a release").

Done once by whoever holds the Cloudflare account (no change here does it):

- the Worker `sylo-cloud-keys-staging` with the custom domain `keys.staging.sylo.im` (Cloudflare makes the DNS record for a custom domain;
  `wrangler.jsonc`'s `env.staging` declares both, so the first deploy creates them) and `ENVIRONMENT=staging` as its var;
- the deploy token's scope widened to that Worker (docs/ops/cloudflare.md);
- the staging backend's `APP_ORIGINS` gaining `https://keys.staging.sylo.im`: the page calls the backend itself, and CORS answers only
  `APP_ORIGINS`;
- the app's `frame-src` (apps/app/public/_headers) names `https://keys.staging.sylo.im` already.

Production is the same with `sylo-cloud-keys`, `keys.sylo.im` and `ENVIRONMENT=production` (`wrangler.jsonc`'s `env.production`), and takes no
`API_ORIGIN`: its backend and edge are the spec's own. Its release key is pinned in `keys/production.json`; without that file
`node build.mjs --env production` stops with exit 2 and writes nothing, rather than make an unsigned page that deploys and joins nothing.
The build takes production's pins from that committed file alone (`--release-keys` is refused), and only when it names `production` and
shares no key with staging's (SIGNING.md). Production deploys only a build whose signature is committed (under `releases/production/`),
and only after checking that `dist/release.json` is production's: `wrangler deploy` uploads whatever `dist/` holds, an earlier
staging build included. Where staging's job skips a page nobody signed and deploys the rest, production's job
(`deploy.yml`'s `production`) deploys the backend, the key-release Worker, the edge and the link Worker, then stops before the key page:
neither the page nor the web app that frames it goes out until the commit's build is signed. A pin that is there and wrong, or a build whose
`release.json` is not production's, stops it before anything is deployed.
