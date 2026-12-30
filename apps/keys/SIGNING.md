# Signing the key page

Every release of the key page is described by a manifest signed with a release key kept offline, which the page's service worker checks
before it runs the release (backend API rule 147). The key is held by the code owner and nowhere else: never in CI, a Worker, the backend, a
container or this repository. `keygen` and `sign` refuse to run when `CI` or `GITHUB_ACTIONS` is set.

## What is signed

`build.mjs` writes `release.json`: the deployment (`environment`, `keyPage`, `app`) and every file's path and SHA-256 (`/`, the page's
script, the crypto core's module, `/sw.js`). `sign` hashes every file again, adds `v: 1` and a `seq`, and writes:

- `manifest.json`: one line of JSON, `{ v, environment, keyPage, app, seq, files: [{ path, sha256 }] }`;
- `manifest.sig`: `{ "generation": n, "signature": "<128 hex digits>" }`, Ed25519 over `sylo/v1/keys-release`, a zero byte, and the
  manifest's exact bytes.

The Worker serves both, never cached. The service worker (src/sw/) takes a release only when:

- the signature is the pinned key's of that generation;
- the manifest names this deployment, with one file at each path;
- its `seq` is higher than the release it holds (no rollback), is at most 1,000,000, and is at most 1,000 above the one it holds;
- every file matches its hash.

It keeps `manifest.sig` (so the generation too) beside the release, and **checks the release against the keys it pins every time it
chooses or serves one**, not only when it takes it. A release that fails, such as one written into Cache Storage by a script on the origin or
signed by a generation this service worker no longer pins, is dropped and never served. It checks each file's hash again every time it serves
it. It keeps the release before the newest, so the page that was answered from it a moment ago can still load its own script; the next release
taken drops it.

Every request to the key page's own origin is answered from the release it holds, or with a 404 (a path the release doesn't name) or a 405
(any method but GET and HEAD). None reaches the network, so the Worker, or whoever deploys it, can't put a page at another path and have it run
beside a held release. Its own fetches of `/manifest.json`, `/manifest.sig` and the release's files are the only requests it makes.

**When it holds nothing** (it was just installed, or the browser dropped its storage), it asks for a release before it answers, and takes one
only on the same conditions. If none can be had it answers 503 and passes nothing through. A service worker is only installed once it holds a
signed release: **install fails otherwise**, so a first update that is refused or unreachable, or a browser whose WebCrypto has no Ed25519,
ends with no service worker rather than a transparent one. The page then runs from the network, as on any first load, and registers again at
its next load.

A build pins the keys of its environment from `keys/<env>.json`, as `{ "keys": [{ "generation": n, "publicKey": "<64 hex digits>" }] }`.
It pins at most two: the one in use and the next. Production's file also names its environment (step 3 below). Staging and production each
pin a key; a build that pins none (a preview or local one) has no service worker.

## The key ceremony (once per environment; the code owner, under a security review)

1. **Make the key, on the offline machine,** from a checkout of `main`:

   ```
   node apps/keys/src/release/cli.ts keygen --env staging --generation 1
   ```

   This writes `~/.config/sylo-app/keys-release/staging-1.key` (mode 600, never overwritten) and prints only the public half. Back the key
   file up where the Linux release key's primary is kept (`docs/ops/secrets.md`): the password manager or offline media.
2. **Pin it in a pull request:** `apps/keys/keys/staging.json` with the printed line. Pinning a key is trusting it, so the pull request is
   reviewed like code, with a security review. From the merge on, every staging build has the service worker.
3. **Production is the same,** with `--env production`, and only when the code owner says so. Its generation 1 is pinned in
   `keys/production.json`; without that file a production build is refused. The file names its environment beside the key,
   `{ "environment": "production", "keys": [{ "generation": 1, "publicKey": "<the printed key>" }] }`, and pins a key of its own: the build takes
   production's pins from that committed file alone (never `--release-keys`), and refuses one that doesn't say `production` or that pins a key
   `keys/staging.json` pins, so a production page can't be built to take releases signed for staging.
4. **A new key:** make generation 2 and pin it beside generation 1. Sign with it once a build that pins it has been deployed long enough for
   browsers to have its service worker. Then drop generation 1 in a later build: a service worker that no longer pins it drops any release it
   signed the next time it checks, so a release signed by a leaked generation 1 key is evicted by that build, whatever its `seq`.
5. **A key that leaked:** do step 4 at once, with generation 2 made on a clean machine and generation 1 dropped in the same build. Browsers
   that take the new `/sw.js` evict the leaked key's releases and take generation 2's release at any `seq` up to the ceiling. Browsers that
   don't take it (offline, or a server that withholds it) keep what they hold. Which `seq` rules a rotation should carry is open (the PR body).

## Signing a release (each deploy of the key page)

The signature is the only thing between a compromised CI or deploy and every browser that holds the key page. So **the offline machine signs
what it built itself from the merged commit, never a folder it was handed**.

**One script does these steps:** `apps/keys/sign-release.sh`, run by a person at the offline machine's terminal, never in CI (it refuses
when `CI` or `GITHUB_ACTIONS` is set). The numbered steps below stay as the reference of what it does, and can still be done by hand.

```
apps/keys/sign-release.sh --env production [--commit <sha>] [--same-as <CI's artifact>]
apps/keys/sign-release.sh --env staging --api <the origin the app's staging build uses> [--commit <sha>] [--same-as <CI's artifact>]
apps/keys/sign-release.sh --check --env production [--commit <sha>]
```

- It refuses a checkout with changes, fetches, and checks out the commit (by default `origin/main`'s tip, or `--commit <hex id>`; it
  must be on `origin/main` or `origin/production`, each read by its full name, `refs/remotes/origin/...`), then installs with the
  lockfile.
- It prints the pinned image (`tools/ci/module.sh reference`) and compares it with this machine's own record of the image it last signed
  that environment in (step 3). When they differ, or the machine has no record yet, it stops, since another image is another compiler,
  until the signer has made the check of step 1 and passes `--image-reviewed`. The repository's history is printed only as a hint, and
  never trusted: one merged commit can change the pin and touch the last signature together.
- It builds the module (`tools/ci/module.sh build`, into a temporary folder it deletes) and the page, and first checks the committed
  signature against that build with `verify`: when it passes, no new signature is needed, nothing is signed and no `seq` is spent.
- Otherwise it lists every file's path with the SHA-256 the committed manifest names and the one just built, the module's SHA-256 and the
  line `commit <sha>, image <reference>`, and signs only after the person types the commit's first 9 characters back; with nobody at a
  terminal it signs nothing.
- It signs with `cli.ts sign` (step 2's `--same-as` when given) and checks the result with `verify`. It never reads, copies or prints the
  key: it hands `sign` the key's path, by default `~/.config/sylo-app/keys-release/<env>-<generation>.key` for the generation that signed
  the committed release (`--generation` or `--key` name another).
- It commits `manifest.json` and `manifest.sig` under `releases/<env>/` on a new branch, `keys-release/<env>-<the commit's first 9
  characters>`, with a message that quotes the module's SHA-256 and the `commit <sha>, image <reference>` line, prints the commands that
  push it and the lines its pull request quotes, and returns the checkout to where it was. It pushes nothing.

**What running it trusts.** Like the manual steps, the script runs the target commit's own code on the signing machine with the signer's
rights: the install scripts the lockfile allows, `tools/ci/module.sh`, `build.mjs` and `cli.ts`, which is handed the key's path. That is
why it takes only a commit on `main` or `production`, and why what merges there is read before it is signed. The typed confirmation
covers the commit: it says "this is the commit I mean to sign", not a judgement of the hashes shown above it.

**Before a release is tagged, `--check` says whether one is due.** The page bundles the protocol package and the crypto core's module, so
a change to either makes a new signature necessary without a word. `--check` makes the same builds and the same `verify`, takes no key,
asks nothing and signs nothing, and prints which files differ: it exits 0 when the committed signature covers the commit and 1 when a new
one is needed (2 for anything it refuses). A production tag on a commit that needs one deploys the servers and stops before the key page
and the web app until the signature is merged and the commit that carries it is tagged ([`docs/ops/ci.md`](../../docs/ops/ci.md)).

1. The release's pull request merges. **On the offline machine,** from a clean checkout of the merged commit on `main`, first check which
   image the module will be built in, then build the crypto core's module in it, then the page with the module ("The crypto core's module"
   below says why, and what the machine needs):

   ```
   tools/ci/module.sh reference
   tools/ci/module.sh build <a folder for the module> --key-page
   node apps/keys/build.mjs --env staging --api <the origin the app's staging build uses> --wasm <that folder>/sylo_crypto_key_page.wasm
   ```

   `reference` prints the pinned image, `<repository>@sha256:<digest>`. **Before building, confirm it is the image the last signed release
   was built in,** or one whose change was reviewed and that the signer checked by another channel than the repository: a changed digest is
   another compiler. A release records its image by its commit, which holds the pin it was built under
   (`git show <the commit of the last signature's pull request>:tools/ci/module-image.json`), and its pull request quotes the last line
   `module.sh build` printed, `commit <sha>, image <reference>`, with the module's SHA-256 from the line before. `build` refuses a commit
   that is on neither `origin/main` nor `origin/production`, uncommitted changes, and an environment that names another pin, lock or Docker.
   `sign` refuses a folder whose files aren't the ones `release.json` names.
2. **If CI built it too** (the deploy uses CI's artifact), download CI's artifact into a folder of its own and have `sign` compare, byte for
   byte, `release.json` and the four files of the release. It refuses on any difference, and so on a CI or deploy that built something other
   than the merged commit:

   ```
   node apps/keys/src/release/cli.ts sign --env staging --dist <the offline build> --same-as <CI's artifact> --key ~/.config/sylo-app/keys-release/staging-1.key
   ```

   If it refuses, don't sign. Rebuild once more to rule out the offline build, then raise the difference: either machine can be the wrong one.
   A build that isn't the same on the two can't be signed this way, and is a finding. This comparison, at every release, is what holds the
   signer's build and CI's equal, and it fails closed; no check in CI stands in for it.
3. **`sign` keeps its own record of the last `seq` it signed** (`~/.config/sylo-app/keys-release/<env>.seq`, mode 600, on this machine,
   never read from the server, whose copy of the live `seq` is the one thing the signature exists to distrust). Without `--seq` it signs the
   next one. It refuses a `seq` that isn't above the last or that is more than 1,000 above it, and a `seq` above 1,000,000 is never signed.
   Pass `--seq <n>` only to skip numbers on purpose. For an environment that already has releases signed before this ledger existed, start
   the record once with `--last <the live seq>`, read from the deploy log rather than from the server. It prints the manifest's SHA-256.

   **`sign-release.sh` keeps a second record beside it,** `~/.config/sylo-app/keys-release/<env>.image` (mode 600, one line: the image
   the last release was signed in, `<repository>@sha256:<digest>`). It is what the pinned image is compared with before a build, for
   the same reason the ledger is local: the repository's own account of the last image is what a forged commit would rewrite. The
   script writes it only after a release was signed, verified and committed, and `--check` never writes it. So the first signature
   made with the script on a machine has no record to compare with and needs `--image-reviewed` once, after the check of step 1; a
   record that is not one such line stops the script until the signer has found out why.
4. The deploy serves exactly those files with that `manifest.json` and `manifest.sig`. Before it uploads anything, it runs, with no key:

   ```
   node apps/keys/src/release/cli.ts verify --env staging --dist <the build>
   ```

The signature reaches the deploy as **(a) a committed signature**: `manifest.json` and `manifest.sig` under `apps/keys/releases/staging/`. The
deploy job (`deploy.yml`, the web app's job) builds the page, copies them in, and deploys it only if `cli.ts verify` passes with no key; a build
that was not signed (any change to the page, the protocol package or the crypto core's module since) is not deployed and the live page stays the
last signed release.

Production's signature is committed under `apps/keys/releases/production/` and read by `deploy.yml`'s `production` job, which verifies it
the same way against the tagged commit's build, with the pins of `keys/production.json` alone. Where staging's job skips a page nobody
signed and deploys the rest, production's stops before the key page and the web app ([`docs/ops/ci.md`](../../docs/ops/ci.md), "What each
tag of a first production reaches").

### The crypto core's module

**The key page's module is its own build.** The page runs `sylo_crypto_key_page.wasm`, the crate built without its `workers` feature: the
release module with the calls a key page makes with a web device's talk handle and its store of chats (the client protocol's rule 1176). The
Workers' release module, `sylo_crypto.wasm`, is the same crate with the feature, which leaves those out; no step here signs it or builds the
page with it. `module.sh build --key-page` builds both in the image and copies out and hashes the key page's. CI's deploy builds the page
from `crypto/wasm/dist/wasm`, where its build of the commit put both: `build.mjs` takes the key page's module there, the one with the key page's
calls, even when it is handed the Workers' file beside it, and says so; given a module without those calls whose neighbour lacks them too, it
refuses. When the module split in two, the key page's module was the same file the one module had been, so the split alone asked for no new
signature.

**The module is built on the offline machine from the merged commit too,** never taken from CI, the hand-off bucket or the live app: it is
the code that holds the device's keys, so a module the signer was handed would put the signature behind whatever CI or the deploy gave it.
The deploy job builds the page with the module CI built, so `verify` passes there only when the signer's module and CI's are the same file;
when they aren't, the deploy fails closed (no deploy, a warning), which is a finding to raise, never a reason to sign CI's module. The
signature's pull request deploys the page it signed.

**Where the same file comes from.** The module's bytes depend on the system the compiler runs on; on Linux x86_64 nothing else of the
machine was found to change them (measured, below). So there is one way to build the module a signer signs, and every machine with Docker
can take it: `tools/ci/module.sh build`, which

- pulls the toolchain image **by its digest** (`tools/ci/module-image.json`), for Linux x86_64 on any machine, an Apple Silicon Mac
  included, where Docker runs it emulated, and creates the container only from the image the machine then holds;
- copies the commit's own tracked files to a fixed path in a new container, with nothing built before: `git archive`, reading no
  attributes from outside the commit, and refused unless the archive lists exactly what `git ls-tree` lists for the commit;
- checks that the image holds the toolchain the commit's lock pins, and runs the crate gates there, with the network (Node for them is
  downloaded and checked against the pin's hash; the crates are fetched as `Cargo.lock` pins them);
- cuts the container's network, and only then compiles (`tools/ci/rust.sh wasm release`: the release guard, then the build): no build
  script, proc macro or compiler can reach anything while our graph builds;
- copies the module out (the key page's with `--key-page`), checks it is the file the container hashed, and prints `sha256 <hash>`, then
  `commit <sha>, image <reference>`.

CI builds the module with the same script on a Linux x86_64 runner whose toolchain is the same lock's: staging's deploy with
`rust.sh wasm shipped`, production's with `rust.sh wasm release`. The two run one cargo command and differ only in the release guard, which
`release` runs first; at one commit both made the same file (measured, below).

**What CI checks, and what it does not.** CI's rust job builds the release module a second time, from a clean copy of its inputs at another
path, and fails when the two hashes differ, printing the hash. That proves, at every run, that the module does not depend on the checkout's
path, on a cache or on what the target already held, on that one host. It does not prove a runner's module equal to the image's: that was
measured once (below), and is checked at each release by `--same-as` and by the deploy's `verify`, which fail closed. A nightly job that
builds in the pinned image and compares with the runner's module is not built yet ([`production-keys.md`](../../docs/ops/production-keys.md),
"Not written anywhere yet").

**What the machine needs:** Docker, a checkout of the merged commit, bash 4.4, Python 3.11, and the release key. It is a maintainer's own
machine that CI and automation cannot reach; signing never runs in CI, as the signature is the control against a compromised CI. It needs
the network for the image, Node and the crates, and none while it compiles. The registry asks for a login to pull the image
(`docker login ghcr.io`, with a token that reads packages); the digest, not the registry, decides what is run.

**What the signature then proves, and what it trusts.** That the files CI built from the merged commit are, byte for byte, the files the
signer built from the same commit on a machine CI cannot reach: a CI or deploy that built anything else is refused by `--same-as`. It
trusts, beyond the commit: the image the digest names (its base system, rustup's release of the compiler, cargo-deny and cargo-vet), the
pull request that pinned the digest, and Docker on the signer's machine. It no longer vouches that two different systems' compilers agree,
which they do not (below).

**The pin is the compiler.** A change to `tools/ci/module-image.json` moves the compiler every later release is built and compared with,
on the signer's machine and nowhere else, so nothing in CI would notice a wrong one. Its pull request gets the security review a pinned
key gets ([`docs/OWNERSHIP.md`](../../docs/OWNERSHIP.md) lists the file as deep-gated), and the signer's check in step 1 is the second
look.

**Checking the image (optional).** A signer who would rather not take the published image on trust builds one from the same files and
builds the module in it; the image's own digest will differ (its build installs system packages as they are that day), the module must not:

```
docker build --platform linux/amd64 --file tools/ci/toolchain/Containerfile --tag sylo-rust:own .
tools/ci/module.sh build <another folder> --key-page --image sylo-rust:own
```

The SHA-256 it prints must be the one the pinned image's build printed. `--image` is for this check alone: it takes only an image the
machine already holds, writes the module as `sylo_crypto_key_page.UNPINNED.wasm`, which no step above names, and ends by saying it is not the pinned
build. Sign the build of the pinned image.

**Pinning the image.** `toolchain.yml` builds the image from `tools/ci/toolchain/` on the trusted runner and prints
`TOOLCHAIN_IMAGE=<repository>@sha256:<digest>` in its run summary. A pull request writes that digest, and the SHA-256 of
`tools/ci/toolchain/lock.json` (`tools/ci/toolchain.sh digest`), into `tools/ci/module-image.json`. `module.sh` refuses while no digest is
pinned, and when the pin was made for another lock than the checkout's, so a toolchain bump clears the pin (both values `null`) and the
image built from the new lock is pinned after it. A later run of `toolchain.yml` for the same lock publishes another image under the same
tag, with another digest: the pin stays on the digest that was reviewed, which the registry must keep.

**Measured (2026-11-24, at one commit, with the compiler the lock pins).** On Linux x86_64 the release module was the same file from: two
clean builds at one path; clean builds at three different checkout paths; a build after the test build, and after touching the sources, in
a target that already held output; the toolchain's folders in another place; another user with another home; an image built from the
Containerfile on a developer's machine; `module.sh` at its fixed path with the network cut, by `wasm shipped` and by `wasm release`; and
the rust job of a pull request on a runner. A build in that image of the commit staging then served was, byte for byte, the module staging
served, which a runner had built. The same compiler run natively on Windows made another module (40 bytes shorter, one function fewer,
other code order, backslashes in the panic paths), as the signer's Mac did on 2026-11-07 (about 16 bytes longer, different code
throughout): the compiler's host is the input, and the image fixes it. Not measured here: the image run emulated on an Apple Silicon Mac,
which the first release signed this way proves or refutes.

**Staging's exception (as of 2026-11-25).** An image is pinned, so the strict route above can be taken, but no release has been signed
from it: the pinned image itself has built no module a signer compared with CI's, and has not run emulated on an Apple Silicon Mac. Until
one has, a staging release may still be signed as before, over CI's module, and its pull request must name that as an exception. So
the exception remains in force for staging only, until the first release signed from a pinned `module.sh` build, and ends with it.
Production never takes it: a production release is signed only this way.

Step 1 and step 2 above come first.

## What the service worker can and can't refuse

It can refuse:

- a page, script or module on the server that no pinned key signed, from the second load on;
- a page at any other path on the key page's origin: the service worker answers every path itself, so a deploy that serves `/x` doesn't get
  it run;
- an older signed release offered again, and a `seq` that leaps or passes the ceiling;
- a signed release with a file off its hash, or whose signature is another key's;
- a release in Cache Storage that no pinned key signed, whoever wrote it there (it is dropped), and a release signed by a generation it no
  longer pins.

All of these are measured in a real browser (`e2e/release.mjs`) and in unit tests (`src/sw/`).

It can't refuse:

- **The first load.** It runs from the network: trust on first use, as decided. This lasts until the first release is taken, and **a server
  can keep one person there**: while it withholds a valid manifest or serves a bad one, the service worker never installs (it fails closed)
  and the page runs from the network on every load. The same is true of a browser whose WebCrypto has no Ed25519. In both the page has no way
  to tell the app it isn't pinned; whether it should refuse to register keys until it is served by the service worker from a signed release is
  open (the PR body).
- **A new `/sw.js`.** The browser installs whatever script the server serves at `/sw.js` when its bytes change. It checks at least every 24
  hours and at navigations, and no service worker can stop it. So whoever can deploy the Worker can replace the pinning.
- **`Clear-Site-Data`** from the server. It wipes the service worker and also the sealed keys, so the browser has to join again. That shows,
  but it isn't refused.
- **A script already running on the origin** (key-page XSS, or a malicious first load) can still delete the Cache Storage entries and put an
  older signed release back, which is a rollback to something a pinned key signed. It can't make the service worker serve anything unsigned.
  Nothing in the service worker stops that rollback, and the monitor below can't see a browser's cache; a floor on `seq` in each `/sw.js`'s
  pinned config would bound it, and is open (the PR body).
- **A browser more than 1,000 releases behind.** A service worker refuses a signed release whose `seq` is more than 1,000 above the one it holds
  (`MAX_SEQ_JUMP`), so a browser that holds `seq` 5 while the live release is 1,006 refuses the update for good and serves its old release,
  security fixes and all. Nothing in the code recovers it: only clearing the site's storage, or a new `/sw.js` the server serves (which the
  browser installs by itself), gets it out. The signer's own ledger (`sign` refuses a `seq` more than 1,000 above the last) already stops a
  mistyped `seq`, and the ceiling of 1,000,000 stops a leaked key's huge `seq`, so the service worker's own limit adds little against that
  cost. **Recommendation: drop `MAX_SEQ_JUMP` from the service worker and keep the ledger and the ceiling.** If it stays, a deploy cadence
  that could put a person 1,000 behind (one release a day is nearly three years) needs a way to recover them. This is question 4 in the PR
  body.

`/sw.js` is in the signed manifest, so a monitor can compare the served `/sw.js`, page, script and module with the live signed manifest, check
that every other path on the key page's origin is a 404 (except `/manifest.json` and `/manifest.sig`), and
alarm on any difference. That could be a scheduled job, or the phone app now and then. This is detection, not refusal. It is the weak point
the design names, and the gap from native, whose code arrives signed through the store or the updater.
