# crypto

The Rust crypto core (`core`, the `sylo-crypto-core` crate) and its bindings: WebAssembly for the Workers and Node (`wasm`, the `@sylo/crypto`
package; its `README.md` has the surface), and natively one instance of the core (`native`, `sylo-crypto-native`) for the platforms that run
it outside a WebAssembly engine: uniffi wraps it for iOS and Android (`mobile`), and the desktop app links it as a path crate. `vectors`
(`sylo-vectors`) loads and runs the shared test vectors in `docs/specs`, and checks that every case of them runs somewhere.

`native` is the WebAssembly module's calls without the module: the same tapes through the same dispatcher (`wasm/src/ops.rs`), held by an
`Instance` that keeps its objects behind handles, refuses the calls that would hand key material to the caller's side (`REFUSED`), draws
randomness from the operating system, sends a card from the card store with an HTTPS client of its own, and reads an export file by its path.
It has no binding of its own and no `uniffi`, so a platform adds only its foreign-function layer: `mobile` is uniffi's over it and nothing
more. A device's keys stay the platform's on every one of them (the phones' Secure Enclave, StrongBox or TEE; the desktop's Secure Enclave, TPM or software keys):
the core builds what a key signs and takes the platform's signature back, through the same `device.*` calls. Where a computer has no secure
hardware for them (Linux, and a development build of the Mac app), `native`'s `soft` makes and uses the keys the desktop app keeps in
software: P-256 keys from the operating system's generator, DER signatures and ECDH as the hardware gives them, and its device is marked
`soft` or `dev` in its bundle entry (crypto objects spec, rules 244 and 245).

## The workspace

This folder is one Cargo workspace. `Cargo.toml` lists the members and holds what they share: package settings, exact dependency pins and the lint
set every member inherits with `[lints] workspace = true`. `Cargo.lock`, `rustfmt.toml`, `clippy.toml` and `rust-toolchain.toml` sit beside it.

Run cargo from this folder. rustup reads `rust-toolchain.toml` from the current directory upwards, so from the repository root cargo would run
another toolchain. Cargo reads `.cargo/config.toml` from every folder upwards too, and from `CARGO_HOME`. None may shape these builds, so
`tools/ci/rust.sh` refuses to run while one exists here, above this folder or in `CARGO_HOME`.

- `pnpm test:rust`: the tests.
- `pnpm check:rust`: everything CI's `rust` job runs, through `tools/ci/rust.sh`: the dependency gates below, the release guard's own test,
  the shipped build's and the refusals' (below), rustfmt, the Clippy bans' escapes, Clippy, Clippy as the module ships, the tests,
  the docs with rustdoc's warnings denied, Clippy for `wasm32-unknown-unknown`, then the WebAssembly module: its two builds, that neither
  release build turns on the test-only inputs or holds a path of the machine that built it, and its tests in Node and workerd. It needs
  Node and Python 3.11 or later. Run it before a PR that touches this folder.
- The Clippy bans (`clippy.toml`'s `disallowed-methods` and `disallowed-types`) hold in `core`, `mobile`, `native` and `wasm` whatever their
  code says:
  - Every Clippy run forbids the bans' lints (`-F`), so rustc refuses any allow or expect of them, or of a group holding them, however a
    macro or another file spells it.
  - `rust.sh` reads every Rust source and manifest under this folder, as a module can sit anywhere. It refuses an allow or expect of the
    bans, or of a group holding them, in any spelling it can read, and an attribute a macro builds whole from a fragment (`#[$attribute]`,
    `#$attribute`, or one `cfg_attr` applies).
  - It refuses what would hide code from Clippy: the `clippy` cfg in any `cfg`, `cfg_attr` or `cfg!` (only Clippy's runs set it),
    `include!` and `#[path]` (each brings in a file of its choosing; `include_str!` and `include_bytes!` read data), a link, a member's
    build script (which can set a cfg only when no Clippy runs), and any Clippy config under this folder but `clippy.toml`, which Clippy
    would read in its place.
  - Clippy over the workspace must report nothing but one call to each ban in `core/examples/clippy_bans_core.rs`,
    `mobile/examples/clippy_bans_mobile.rs`, `native/examples/clippy_bans_native.rs` and `wasm/examples/clippy_bans_wasm.rs`, so a setting
    that switched a ban off for any of those packages, wherever it came from, leaves a call there unflagged and fails the run.
  - Clippy runs over the module as it ships too: for `wasm32-unknown-unknown`, under the `wasm` profile and with its default features, so
    code only the release build compiles (under `cfg(not(debug_assertions))`, say) is linted, the core's included. It must report nothing
    but one call to each ban in `wasm/examples/clippy_bans_shipped.rs`, which compiles them only under those settings.

  The examples never ship: no release build compiles them. Clippy lints a build of its own, which leaves MIR unoptimised, so a module built
  through it isn't the one that ships; these refusals and the run under the shipped settings stand in for linting that build itself.
- `pnpm build:wasm` builds the module alone, once the gates have passed here, and `pnpm test:wasm` runs its tests.
- `tools/ci/rust.sh mobile <android|ios> <release|vectors|tests>` builds the mobile binding's static libraries, or its tests for an emulator
  or a simulator, once the gates have passed here; `mobile/README.md` says where each goes.
- `pnpm vet:rust [<cargo-vet arguments>]` and `pnpm deny:rust [<cargo-deny arguments>]`: cargo-vet and cargo-deny at the versions CI pins, run here.

Before it reads anything else, every run of `rust.sh` also refuses:

- an environment that would change what its checks see or what its builds make: any of `RUSTUP_TOOLCHAIN`, `RUSTC`, `RUSTC_WRAPPER`,
  `RUSTC_WORKSPACE_WRAPPER`, `RUSTC_BOOTSTRAP`, `RUSTDOC`, `RUSTFLAGS`, `RUSTDOCFLAGS`, `CARGO_ENCODED_RUSTFLAGS`,
  `CARGO_ENCODED_RUSTDOCFLAGS`, `CARGO_BUILD_*`, `CARGO_PROFILE_*`, `CARGO_TARGET_*`, `CARGO_ALIAS_*` or `CLIPPY_CONF_DIR` set, in any case.
  It sets what it needs itself, on the commands that need it;
- a `rust-toolchain.toml` in any form but the pinned one: a release's number as `channel`, with this profile, these components and this
  target, and no `path`. A bump changes the channel alone;
- a `rust-toolchain` file beside it, which rustup would take over `rust-toolchain.toml`, and a `rustup override` set for this folder, which
  beats both: rustup must run the release the file pins, because the file pins it;
- a workspace above this one: cargo's workspace must be this folder's, whose `Cargo.lock` the gates read.

## The dependency gates

Five gates hold every crate in `Cargo.lock`, direct or not, and each one fails CI. `tools/ci/rust.sh` runs them in this order, and nothing is
fetched until the first two pass, nor compiled until all five do:

- **The dependency allowlist.** `node tools/src/deps-check.ts cargo` (and `pnpm deps:check`, which runs it with the npm checks) refuses a crate
  missing from the `"cargo"` section of `tools/deps.allowlist.json`, one from any source but crates.io, and a path crate that isn't one of the
  workspace's `members`. It reads `Cargo.lock` only in the exact form cargo writes it and refuses any other spelling, valid TOML or not, so no
  entry can be hidden from it. `rust.sh` also refuses `[patch]` or `[replace]` in `Cargo.toml`, and any `.cargo/config` here: each could build
  other code under a crates.io crate's name. After the fetch, and before anything compiles, it checks `cargo metadata` against the same reading:
  cargo may resolve no crate the check didn't see, and no path crate outside the workspace.
- **The 7-day release age.** The same check reads each crate version's publish time from crates.io's sparse index, and refuses one published
  less than pnpm's `minimumReleaseAge` ago, or yanked. An advisory fix can come in sooner only by an exact `name@version` entry under
  `"cargoReleaseAgeExclude"` in the allowlist, with why, which a maintainer approves and which is removed once the version has aged (the
  desktop app's workspace has its own, `"cargoDesktopReleaseAgeExclude"`). The check fails closed: offline, or when the index doesn't vouch
  for the lockfile's checksum, it fails rather than passing.
- **Reviewed proc macros.** A proc macro runs inside the compiler with the build's rights, as a build script does. `rust.sh` lists the ones the
  graph may build, each with its reason, and refuses any other package with a `proc-macro` target that `cargo metadata` finds.
- **cargo-deny** (`deny.toml`): RustSec advisories (vulnerable, unsound, unmaintained and yanked versions all fail), permissive licences only,
  banned crates, a single version of each crate, crates.io as the only source, and a build script, ours included, only for the crate versions
  `deny.toml` lists. `deny.toml` is the only policy it reads: `rust.sh` names it with `--config`, and refuses a `deny.exceptions.toml`,
  `.deny.exceptions.toml` or `.cargo/deny.exceptions.toml` here or in any folder above, whose licence exceptions cargo-deny would add.
- **cargo-vet**: an audit for every crate version, below, under a policy that asks `safe-to-deploy` of every crate the core and the module
  build from. `tools/ci/rust.sh` reads the store with a TOML parser and fails if the policy asks less of any of them, or lets a criterion of
  ours stand in for `safe-to-deploy`, or if the store vets a crate any other way than the ones listed below (the store's shape, below).
  Every cargo-vet run it makes names `supply-chain/` as the store, which wins over one a manifest names, and the gates refuse a manifest
  naming one (`[workspace.metadata.vet]` or `[package.metadata.vet]`, as `cargo metadata` reads them): cargo-vet vets the store the checks
  read, and no other.

A pass of the gates is kept in `target/gates.sha256`: the sha256 of each file they read, `Cargo.lock` first, every `Cargo.toml` at any depth,
`rust-toolchain.toml`, the release guard's list, and the scripts that ran them (`tools/ci/rust.sh`, `tools/ci/rust_checks.py`,
`tools/src/deps-check.ts`). Every build
of the module checks it and refuses if any of those files changed since, or one was added, so no build compiles crates the gates haven't
passed in the same place, or with checks other than those that passed them. What isn't in a file, the environment and rustup's overrides,
every run refuses as above. The full run writes the stamp, and `tools/ci/rust.sh gates` runs the gates alone and writes it.

## Dependencies and cargo-vet

Every crate version in `Cargo.lock` needs a cargo-vet audit, or for now an exemption standing in for one (below). CI runs `cargo vet --locked`,
then vets a copy of the store against the audit sets as published, so neither a crate nobody has vetted nor an `imports.lock` entry the sets
don't hold gets through; if either fails, nothing is compiled. The second asks crates.io's API for each crate's publisher, whose limit the jobs of
a CI run share, so only the full run, `guard` and the desktop app's full run make it (a refusal for rate is waited out, four tries at most);
`tools/ci/rust.sh gates`, which every job that builds the module runs, leaves it to them. The second asks crates.io's API for each crate's publisher, whose limit the jobs of
a CI run share, so only the full run, `guard` and the desktop app's full run make it (a refusal for rate is waited out, four tries at most);
`tools/ci/rust.sh gates`, which every job that builds the module runs, leaves it to them. The core's and the module's dependencies need `safe-to-deploy`, as each
package's own policy says. The vector loader runs only in tests, so its dependencies need only `safe-to-run`. An audit comes from:

- an audit set we import, pinned in `supply-chain/imports.lock`: Mozilla's, Google's, the Bytecode Alliance's, Zcash's and ISRG's. Each is
  imported from the one `https` URL `tools/ci/rust_checks.py` pins for it, with nothing that changes what it counts (`criteria-map`,
  `exclude`): a set vets every crate it says it audited, so a new one, or another URL for one, is a reviewed change to that file, as a new
  proc macro is to `rust.sh`;
- our own audit, recorded by `cargo vet certify` in `supply-chain/audits.toml`, saying in its notes what was read;
- a trust entry a maintainer approved, recorded by `cargo vet trust` in `supply-chain/audits.toml`: a crate's versions that one crates.io
  account published between two dates, the second at most a year from the day it's checked, as `cargo vet trust` writes it, each entry
  saying why that account. syn, proc-macro2, unicode-ident and libc are trusted so, and the vector loader's dependencies at `safe-to-run`.
  `imports.lock` keeps who published each version, which the run against the published sets takes from crates.io again;
- an exemption in `supply-chain/config.toml`: a version accepted without an audit. Most of the core's crates are exempt (`safe-to-deploy`): the
  algorithm crates, their internals and their build-time crates, since the imported sets hardly cover them yet. Those stand in for audits only
  until the security pass before real user data: each is cleared by an imported audit, a trust entry a maintainer approves, or our own audit.
  Until then a release ships on an exemption only while `supply-chain/accepted-exemptions.toml` lists it (the release guard, below).

Nothing else may vet a crate (the store's shape): `rust_checks.py` refuses any other kind of entry cargo-vet reads. Among them a wildcard
audit of our own, which trusts an account's every release as a trust entry does, under another name; an `unpublished` entry in
`imports.lock`, which counts a version as audited when an earlier one is, under every criterion, and which a run against the published sets
keeps (none of our crates is unpublished); `default-criteria`; exemptions under their old name, `unaudited`; and a policy's
`audit-as-crates-io`.

A dependency change is a PR of its own:

1. Pin the crate exactly in `[workspace.dependencies]`, with `default-features = false` and the features it needs, at a release at least 7 days
   old. Members take it with `<name>.workspace = true`.
2. Add every crate it brings into `Cargo.lock` to the allowlist's `"cargo"` section, saying why, and run `pnpm deps:check` and
   `pnpm deny:rust check`. A licence outside `deny.toml`'s `allow` list goes in as an exception for that crate, and a build script in
   `allow-build-scripts` at its exact version, each for a maintainer to review. A new proc macro goes on the reviewed list in
   `tools/ci/rust.sh`, with its reason: CI refuses any other.
3. Run `pnpm vet:rust`. Without `--locked`, cargo-vet refreshes `imports.lock` with the imported audits for the new versions; then
   `pnpm vet:rust prune` drops each exemption they now cover, and its entry leaves `supply-chain/accepted-exemptions.toml` with it.
4. If it still fails, `pnpm vet:rust suggest` names the audits that would cover it. Audit with `pnpm vet:rust inspect` or `diff`, then
   `pnpm vet:rust certify`, or ask the maintainers about an exemption. An exemption of a crate that ships is accepted only by an entry in
   `supply-chain/accepted-exemptions.toml`, for the code owner to review: without it the release guard, and so CI's `rust` job, fails.

cargo-vet rewrites the files in `supply-chain/` in its own format, without comments, and `--locked` refuses any other formatting. Use the
version `tools/ci/rust.sh` pins: a newer one can write audits the pinned one can't read. That version has no prebuilt binaries, so `rust.sh`
builds it from its crates.io source, pinned by sha256, with the dependencies its own `Cargo.lock` pins: the first `pnpm vet:rust` takes a few
minutes, then the binary stays in `node_modules/.cache` for that version. CI builds it in every run.

## Shipping the module

A build the release guard has passed ships on no exemption but the ones `supply-chain/accepted-exemptions.toml` lists. Each entry there
names a crate version `config.toml` exempts, its criterion (`safe-to-deploy`), why the crate is in the graph, and when its audit is due: at
the security pass, before real user data. None of them is audited; the list is what a release is known to stand on until then, and
cargo-vet doesn't read it.

The release guard reads cargo-vet's own verdict (`cargo vet --locked --output-format json`) for every crate the core, the module, the
native instance or the mobile binding builds from (normal and build dependencies, for every target), and fails unless the exemptions those
crates stand on, under whatever criterion, are exactly the list's, by crate name and version:

- an exemption in `config.toml` of a version they build from that the list doesn't hold, at that criterion, fails it: a new unaudited crate
  ships only once its entry is added, which is a reviewed change;
- an entry that isn't an exemption in `config.toml`, or whose version no longer stands on its exemption because an audit now covers it,
  fails it too: `pnpm vet:rust prune` drops the exemption and the entry goes with it, so the list can't outlive what it accepts;
- a version that audits vet only from an exempted earlier one is held to an entry that names both: the exempted version as `version` and
  the shipped one as `ships`. The verdict names the shipped version and not what it stands on, so the guard takes the crate's exemptions
  at versions no build uses, and fails unless there is exactly one (cargo-vet prunes any other) and the entry names both versions as they
  are; an entry for any other version of that crate fails as the rest do;
- an entry under any criterion but `safe-to-deploy`, without a reason, or due at another time fails it, and so does the policy check above.

An exemption of a version only the tests build is none of the guard's, even when another version of that crate ships: no release ships it,
and the list refuses an entry for one.

What the guard doesn't cover:

- **The phones' builds.** `tools/ci/rust.sh mobile <android|ios> release` runs after `gates` alone and never runs the release guard. The
  guard's graph includes the mobile binding, so a guard run on the same commit speaks for it, but nothing in a phone build makes one.
- **The desktop app.** It builds this core under its own store, `apps/desktop/src-tauri/supply-chain/`, which has exemptions of its own, no
  list and no release guard: `tools/ci/rust.sh desktop` runs that workspace's gates and stops there.
- **What a reviewer accepts.** A crate, its exemption and its list entry in one change pass the guard by design, and so does an audit or a
  trust entry of our own in `audits.toml`. The guard keeps the list exact; a person reads what went into it (below).

### What runs where

| Check | The backend's image build | CI's `rust` job (the full run) | `tools/ci/rust.sh guard` |
| --- | --- | --- | --- |
| The crate gates with `cargo vet --locked`, which trusts `imports.lock` as committed | yes (`gates`) | yes | yes |
| The store against the audit sets as published now, which refuses an `imports.lock` entry no set holds | no | yes | yes |
| The release guard on the real store | yes, for any build but staging's (`wasm release`) | yes, inside its own test | yes |

`imports.lock` is a file a change can edit: an audit written into it by hand for a new crate passes `cargo vet --locked`, the store's shape
and the release guard with no entry in the list. Only the check against the published sets refuses it, so the image build alone doesn't
stop it. The `rust` job runs on the batch into `main`, on the nightly and by hand, not on a pull request into `dev`.

**A production deploy runs `tools/ci/rust.sh guard` first.** `deploy.yml`'s `production-crates` job runs it on the tagged commit, with the
network, in a job of its own without the deploy's secrets, and the `production` job needs that job: when the guard exits non-zero nothing
of production's is built, no image included ([`docs/ops/ci.md`](../docs/ops/ci.md), "What the production job does").

- It exits 0 only when every gate and the guard passed, and 1 otherwise, naming what failed on stderr; it asks nothing and reads no terminal.
- It needs a checkout of the commit (no `.git` folder), bash 4.4 or later, Python 3.11 or later, the Node `.nvmrc` names (no
  `node_modules`: the one script it runs has no dependency), git (cargo-deny fetches the advisory database with it), curl, tar and
  sha256sum. `tools/ci/toolchain.sh ensure`, which it runs first, installs rustup and the pinned toolchain when the runner lacks them.
- It builds cargo-vet from its pinned source unless `SYLO_TOOLS_DIR` holds the toolchain image's binary, which takes a C compiler and
  linker and a few minutes; it keeps that binary and cargo-deny's archive under `RUNNER_TEMP` (or `node_modules/.cache` without it).
- It reaches crates.io (the index, the crates and the API, whose rate limit it waits out four times at most), the five audit sets on
  `raw.githubusercontent.com`, GitHub's release downloads (cargo-deny) and the RustSec advisory database.
- It compiles none of our crates and writes only `crypto/target/gates.sha256` and its caches.

The image build could make the same check: it already reaches the network for the gates (`gates` fetches the crates and the advisory
database), and `tools/ci/rust.sh guard` in place of `gates` would run it. It doesn't, because every production image build would then depend
on crates.io's rate-limited API and on the audit sets' hosts, which is the reason `gates` leaves that check to one job per run.

### What a person reads at a production release

The guard can't judge an entry, only hold the list to what ships. So each production release comes with a read of what changed in these
files since the last production tag:

- `crypto/supply-chain/accepted-exemptions.toml`: every entry added, and why;
- `crypto/supply-chain/config.toml`: exemptions, policies and imports;
- `crypto/supply-chain/audits.toml`: our own audits and trust entries, each of which vets a crate on our word;
- `crypto/supply-chain/imports.lock`: every audit added, against the set it claims to come from;
- `crypto/Cargo.lock`, and `apps/desktop/src-tauri/Cargo.lock` with `apps/desktop/src-tauri/supply-chain/`: the crates themselves.

CI's full run tests the guard on the real store, which it must pass, and on stores made from it. Two leave the store as it is and make the
list inexact (an entry taken out, and an entry that is no exemption): the guard must refuse each, saying which. Two got past an earlier,
line-counting guard (a criterion of our own implying
`safe-to-deploy`, and policies lowered to `safe-to-run`): each must pass cargo-vet and fail the guard. Two more got past when a manifest
named them as cargo-vet's store (every exemption an imported audit nobody published, or a `safe-to-run` audit under `safe-to-run` policies):
named so in a copy of the workspace, each must still pass cargo-vet run alone, while the gates, run in that copy, refuse the manifest and
every cargo-vet run of `rust.sh` gives the real store's verdict. Five more were each made with cargo-vet's own commands, and in each
`cargo vet --locked` vets every shipped crate fully: every exemption an audit by nobody in a set imported from a URL of the attacker's, or
from a second URL for a set we import; an `unpublished` entry over an audit of an earlier version; a wildcard audit, or a trust entry until
the year 9999, of an account `imports.lock` says published them. The store's shape alone refuses each, with no network.

A build that ships the module, such as a Dockerfile's, runs the gates first, in the same place, then one of:

- `tools/ci/rust.sh wasm shipped`: the two release modules alone (`sylo_crypto.wasm`, the Workers', with the `workers` feature, and
  `sylo_crypto_key_page.wasm`, the key page's, without it), into `wasm/dist/wasm/`, for staging. It refuses unless the gates passed on these
  inputs, checks that the build turns on no test-only input, and fails if the module holds a path under the repository, `CARGO_HOME`,
  `RUSTUP_HOME` or `HOME`: its builds pass `--remap-path-prefix` for the first three, as panic locations name source files.
- `tools/ci/rust.sh wasm release`: the release guard on the store as it is (no network: it trusts `imports.lock` as committed), then
  the same, for production. It is not the whole guard: "What runs where", above, says what a production deploy must run first.

The full run tests the shipped build: it runs `wasm shipped` from a copy of the stamped files, which must refuse with no pass of the gates,
then after any stamped file changes or a `Cargo.toml` is added, and then, with the gates' pass written for it, a build turning on the
test-only inputs. It must refuse too, saying why, with each setting of the environment above, a `rust-toolchain` file, a `rust-toolchain.toml`
naming a path, a channel naming no release or another target list, rustup saying a `rustup override` chose the toolchain (a stand-in for
rustup says so, so the test changes none of rustup's settings), and with `crypto/` a member of a workspace above it. CI's `rust` job then
runs `wasm shipped` itself, from the full run's pass, and fails unless it builds the module the tests ran.

## The public suffix list

The core finds a host's registrable domain (crypto objects spec, rule 180) in one pinned copy of the Public Suffix List, carried in
`core/src/psl/`: `public_suffix_list.dat`, the list's text at the commit `source.txt` names with its URL and SHA-256, and `rules.txt`, the
rules the core compiles in (both sections, in A-labels, sorted, about 150 KB). The core's tests check the text against `source.txt` and
`rules.txt` against the text, with no network. Moving the list on is a change of its own, run by hand and never in CI:
`python3 -I core/src/psl/refresh.py <commit>`, then the tests and the vectors, which use only rules that have stood for years.

## Test-only inputs

Some inputs only a test may choose: an envelope's file key, HPKE's ephemeral seed and ES256's deterministic nonce, which the vectors fix so a
run reproduces each case byte for byte. The core takes them only with its `test-inputs` feature, which also builds the vector dispatcher
(`core/src/vectors.rs`). The vector tests and the WebAssembly test build turn it on; a release build never does, and `rust.sh` checks the
feature graph of every release build for it, as rule 17 of the crypto objects spec requires. Without it, the core draws every such input from
its randomness, and its ES256 nonce is RFC 6979's hedged with fresh randomness. The native instance's and the mobile binding's test builds
(their `vectors` feature, which their own tests turn on as a dev-dependency) take them the same way. The mobile binding's release libraries
are checked like the module's, and the native instance's feature graph is checked for macOS, Windows and Linux.

## Vector coverage

Every case of every spec's vector file runs in at least one runner. Each side says what its runners run: `vectors/coverage.json` for the
Rust runners (the core natively, and the WebAssembly module in Node and workerd), `packages/vectors/coverage.json` for every TypeScript runner,
wherever it lives (a backend or edge test that runs cases through the real code claims there too). A claim names the runner after the code that
runs the cases, where it lives, a spec and the operations it runs, and lists case ids in `cases` only when it runs some of their cases. Each
runner has a test that its claims are exactly what it runs (in TypeScript, `claimedCases` from `@sylo/vectors/vectors` against
`@sylo/vectors/coverage.json`), and `vectors/tests/coverage.rs` fails when a case is claimed by no runner and isn't on a `pending` list, which
names the operation, the package that will run it, and why it can't yet; or when a claim names an operation or case the file doesn't have. Its
table shows which cases run where (`cargo test -p sylo-vectors --test coverage -- --nocapture`).
